/**
 * Deterministic Batch Balance Projection & Reconciliation Engine (P3.4.4).
 *
 * The P3.3/P3.4.3 immutable stock ledger remains the SOLE authoritative source
 * of stock history and batch-linked movement legs.
 *
 * Provides:
 * - Incremental, idempotent, sequence-checked batch-leg projection updates.
 * - Validated checkpoints (corrupted or gapped checkpoints fail closed).
 * - Deterministic full rebuild with explicit `upToSequence` cutoff boundary.
 * - Read-only single-batch and aggregate batch-to-product reconciliation
 *   against P3.3 `StockBalanceProjectionRepository` and authoritative ledger.
 * - Separate, explicitly authorized & traceable `repairBatchBalance` operation.
 *
 * NON-PRODUCTION SNAPSHOT & CONCURRENCY LIMITATION:
 * - Reuses P3.4.3 canonical lock ordering (`sortAndDedupeLedgerLocks`) inside
 *   `InMemoryBatchBalanceProjectionRepository`. Serializes calls inside ONE
 *   Node.js process only — NOT distributed locking or PostgreSQL MVCC
 *   `REPEATABLE READ` snapshots across separate ledger and projection stores.
 * - Does NOT claim exactly-once delivery across process crashes; relies on
 *   at-least-once safe idempotent replay keyed by `(tenantId, projectionName,
 *   batchId, movementId)` inside one logical atomic commit per batch.
 */

import crypto from 'node:crypto';
import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import {
  validateBatchLinkedMovementCompat,
  type BatchId,
  type BatchLinkedMovementRef,
} from '../../../../src/shared/batchInventory.ts';
import {
  applyMovementToBalance,
  computeOnHandQuantity,
  DEFAULT_NEGATIVE_STOCK_POLICY,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryTransactionStatus,
  parseInventoryScaledQuantity,
  StockBucket,
  StockMovementDirection,
  validateMovementSemantics,
  validatePositiveMovementQuantity,
  type StockMovementId,
  type StockMovementRecord,
  type StockTransactionRecord,
} from '../../../../src/shared/inventory.ts';
import { asScaledQuantity, serializeScaledQuantity } from '../../../../src/shared/quantity.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../src/shared/security.ts';
import type { ProductBatchRepository } from './batchRepository.ts';
import {
  BATCH_PROJECTION_NAME,
  BATCH_PROJECTION_SCHEMA_VERSION,
  type BatchBalanceProjectionRepository,
  type BatchProcessedMovementMarker,
  type BatchProjectionRebuildRecord,
  type ProjectedBatchBalanceRecord,
} from './batchProjectionRepository.ts';
import type { StockBalanceProjectionRepository } from './projectionRepository.ts';
import type { StockLedgerRepository } from './repository.ts';

export interface BatchProjectionRequestContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly targetTenantId?: TenantId;
}

export interface BatchIncrementalApplyResult {
  readonly status: 'applied' | 'duplicate_skipped';
  readonly movementId: StockMovementId;
  readonly batchId: BatchId;
  readonly balance: ProjectedBatchBalanceRecord;
}

export interface BatchCatchUpResult {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly appliedCount: number;
  readonly skippedDuplicateCount: number;
  readonly lastProcessedSequence: string | null;
  readonly balance: ProjectedBatchBalanceRecord | null;
}

export interface BatchRebuildResult {
  readonly rebuildRecord: BatchProjectionRebuildRecord;
  readonly balance: ProjectedBatchBalanceRecord | null;
}

export type BatchReconciliationDiscrepancyCode =
  | 'MISSING_BATCH_PROJECTION'
  | 'UNEXPECTED_BATCH_PROJECTION'
  | 'MISSING_MOVEMENTS'
  | 'DUPLICATE_PROCESSING'
  | 'UNEXPECTED_MOVEMENT'
  | 'BUCKET_MISMATCH_AVAILABLE'
  | 'BUCKET_MISMATCH_UNAVAILABLE'
  | 'ON_HAND_MISMATCH'
  | 'INVALID_NEGATIVE_QUANTITY'
  | 'INVALID_CHECKPOINT'
  | 'STALE_CHECKPOINT'
  | 'SEQUENCE_GAP'
  | 'IDENTITY_MISMATCH'
  | 'PROJECTION_VERSION_MISMATCH'
  | 'PRODUCT_PROJECTION_MISSING'
  | 'AGGREGATE_AVAILABLE_MISMATCH'
  | 'AGGREGATE_UNAVAILABLE_MISMATCH'
  | 'AGGREGATE_ON_HAND_MISMATCH'
  | 'UNBATCHED_MOVEMENT_VARIANCE';

export interface BatchReconciliationDiscrepancy {
  readonly code: BatchReconciliationDiscrepancyCode;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly movementId: StockMovementId | null;
  readonly message: string;
  readonly expected: string | null;
  readonly actual: string | null;
  /** Exact BigInt difference string (`actual - expected`) when numeric. */
  readonly difference: string | null;
}

export interface BatchReconciliationReport {
  readonly ok: boolean;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly checkedAt: string;
  readonly projectionSchemaVersion: number | null;
  readonly ledgerLegCount: number;
  readonly ledgerMaxSequence: string | null;
  readonly ledgerAvailableQty: string;
  readonly ledgerUnavailableQty: string;
  readonly ledgerOnHandQty: string;
  readonly projectionMovementCount: number | null;
  readonly projectionLastSequence: string | null;
  readonly projectionAvailableQty: string | null;
  readonly projectionUnavailableQty: string | null;
  readonly projectionOnHandQty: string | null;
  readonly discrepancies: readonly BatchReconciliationDiscrepancy[];
}

export interface AggregateProductBatchReconciliationReport {
  readonly ok: boolean;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly checkedAt: string;
  readonly batchCount: number;
  readonly unbatchedMovementCount: number;
  readonly batchSumAvailableQty: string;
  readonly batchSumUnavailableQty: string;
  readonly batchSumOnHandQty: string;
  readonly ledgerProductAvailableQty: string;
  readonly ledgerProductUnavailableQty: string;
  readonly ledgerProductOnHandQty: string;
  readonly productProjectionAvailableQty: string | null;
  readonly productProjectionUnavailableQty: string | null;
  readonly productProjectionOnHandQty: string | null;
  readonly batchReports: readonly BatchReconciliationReport[];
  readonly discrepancies: readonly BatchReconciliationDiscrepancy[];
}

export interface BatchRepairResult {
  readonly reconciliationBefore: BatchReconciliationReport;
  readonly rebuild: BatchRebuildResult;
  readonly reconciliationAfter: BatchReconciliationReport;
}

export interface BatchBalanceProjectionServiceOptions {
  readonly ledgerRepository: StockLedgerRepository;
  readonly projectionRepository: BatchBalanceProjectionRepository;
  readonly batchRepository?: ProductBatchRepository;
  readonly productProjectionRepository?: StockBalanceProjectionRepository;
  readonly clock?: () => string;
  readonly generateRebuildId?: () => string;
}

interface VerifiedLegWithParent {
  readonly parentTx: StockTransactionRecord;
  readonly parentMovement: StockMovementRecord;
  readonly leg: BatchLinkedMovementRef;
  readonly sequence: bigint;
}

function isValidPrincipal(principal: AuthPrincipal | null | undefined): principal is AuthPrincipal {
  return Boolean(
    principal &&
      typeof principal.actorId === 'string' &&
      principal.actorId.trim().length > 0 &&
      typeof principal.tenantId === 'string' &&
      principal.tenantId.trim().length > 0 &&
      Array.isArray(principal.permissions),
  );
}

function parsePositiveSequence(raw: string | null, context: string): bigint {
  if (raw === null || !/^\d+$/.test(raw)) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `${context} has missing or non-numeric sequence "${String(raw)}".`,
    );
  }
  const value = BigInt(raw);
  if (value <= 0n) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `${context} must have a strictly positive sequence (got "${raw}").`,
    );
  }
  return value;
}

function sortMovementsBySequence(
  movements: readonly StockMovementRecord[],
): readonly StockMovementRecord[] {
  return [...movements].sort((a, b) => {
    const sa = parsePositiveSequence(a.sequence, `movement(${a.id})`);
    const sb = parsePositiveSequence(b.sequence, `movement(${b.id})`);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });
}

function findSequenceGaps(orderedMovements: readonly StockMovementRecord[]): readonly {
  readonly expected: string;
  readonly actual: string;
  readonly movementId: StockMovementId;
}[] {
  const gaps: Array<{ expected: string; actual: string; movementId: StockMovementId }> = [];
  let expectedSeq = 1n;
  for (const mv of orderedMovements) {
    const seq = parsePositiveSequence(mv.sequence, `movement(${mv.id})`);
    if (seq !== expectedSeq) {
      gaps.push({
        expected: expectedSeq.toString(),
        actual: seq.toString(),
        movementId: mv.id,
      });
    }
    expectedSeq = seq + 1n;
  }
  return gaps;
}

function isPositiveSequenceString(raw: string | null): boolean {
  if (raw === null || !/^\d+$/.test(raw)) return false;
  return BigInt(raw) > 0n;
}

export class BatchBalanceProjectionService {
  private readonly ledgerRepository: StockLedgerRepository;
  private readonly projectionRepository: BatchBalanceProjectionRepository;
  private readonly batchRepository?: ProductBatchRepository;
  private readonly productProjectionRepository?: StockBalanceProjectionRepository;
  private readonly clock: () => string;
  private readonly generateRebuildId: () => string;

  constructor(options: BatchBalanceProjectionServiceOptions) {
    this.ledgerRepository = options.ledgerRepository;
    this.projectionRepository = options.projectionRepository;
    this.batchRepository = options.batchRepository;
    this.productProjectionRepository = options.productProjectionRepository;
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.generateRebuildId =
      options.generateRebuildId ?? (() => `breb-${crypto.randomUUID()}`);
  }

  private authorize(
    ctx: BatchProjectionRequestContext,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ): { readonly tenantId: TenantId; readonly actorId: string } {
    if (!isValidPrincipal(ctx.principal)) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Verified authenticated principal is required.',
      );
    }
    const targetTenantId = ctx.targetTenantId ?? ctx.principal.tenantId;
    if (ctx.principal.tenantId !== targetTenantId) {
      throw new InventoryError(
        InventoryErrorCode.TenantMismatch,
        'Cross-tenant access denied by tenant-isolation policy.',
      );
    }
    const decision = evaluateGovernanceGuard({
      principal: ctx.principal,
      targetTenantId,
      requiredPermission,
      isStateMutating,
    });
    if (!decision.allowed) {
      throw new InventoryError(InventoryErrorCode.LifecycleBlocked, decision.reason, {
        requiredPermission,
        isStateMutating,
      });
    }
    return { tenantId: targetTenantId, actorId: ctx.principal.actorId };
  }

  private async verifyParentTransactionAndMovement(
    tenantId: TenantId,
    movementId: StockMovementId,
  ): Promise<{ readonly tx: StockTransactionRecord; readonly movement: StockMovementRecord }> {
    const movement = await this.ledgerRepository.getPostedMovementById(tenantId, movementId);
    if (!movement) {
      throw new InventoryError(
        InventoryErrorCode.NotFound,
        `Posted parent movement "${movementId}" was not found for tenant.`,
      );
    }
    if (movement.tenantId !== tenantId) {
      throw new InventoryError(
        InventoryErrorCode.TenantMismatch,
        'Parent movement tenantId does not match authorized tenant.',
      );
    }
    parsePositiveSequence(movement.sequence, `movement(${movement.id})`);

    const tx = await this.ledgerRepository.getPostedTransactionById(
      tenantId,
      movement.transactionId,
    );
    if (!tx || tx.status !== InventoryTransactionStatus.Posted) {
      throw new InventoryError(
        InventoryErrorCode.InvalidTransactionState,
        `Movement "${movement.id}" does not belong to a committed posted transaction.`,
      );
    }
    if (tx.tenantId !== tenantId) {
      throw new InventoryError(
        InventoryErrorCode.TenantMismatch,
        'Parent transaction tenantId does not match authorized tenant.',
      );
    }
    return { tx, movement };
  }

  private async verifyLegAgainstParentAndLedger(
    tenantId: TenantId,
    candidateLeg: BatchLinkedMovementRef,
  ): Promise<VerifiedLegWithParent> {
    if (candidateLeg.tenantId !== tenantId) {
      throw new InventoryError(
        InventoryErrorCode.TenantMismatch,
        'Batch leg tenantId does not match authorized tenant.',
      );
    }

    const { tx, movement } = await this.verifyParentTransactionAndMovement(
      tenantId,
      candidateLeg.movementId,
    );

    if (candidateLeg.transactionId !== movement.transactionId) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Batch leg transactionId "${candidateLeg.transactionId}" does not match parent movement transactionId "${movement.transactionId}".`,
      );
    }
    if (candidateLeg.productId !== movement.productId) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Batch leg productId "${candidateLeg.productId}" does not match parent movement productId "${movement.productId}".`,
      );
    }
    if (candidateLeg.baseUnitId !== movement.baseUnitId) {
      throw new InventoryError(
        InventoryErrorCode.BaseUnitMismatch,
        `Batch leg baseUnitId "${candidateLeg.baseUnitId}" does not match parent movement baseUnitId "${movement.baseUnitId}".`,
      );
    }
    if (candidateLeg.direction !== movement.direction || candidateLeg.bucket !== movement.bucket) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        'Batch leg direction/bucket does not match parent movement.',
      );
    }

    const legQtyRes = validatePositiveMovementQuantity(
      candidateLeg.quantity,
      `batchLeg(${candidateLeg.movementId},${candidateLeg.batchId}).quantity`,
    );
    if (!legQtyRes.valid) {
      throw new InventoryError(legQtyRes.code, legQtyRes.message, legQtyRes.details);
    }

    const semRes = validateMovementSemantics(
      tx.transactionType,
      movement.movementType,
      movement.direction,
      movement.bucket,
    );
    if (!semRes.valid) {
      throw new InventoryError(semRes.code, semRes.message, semRes.details);
    }

    // Verify leg actually exists in committed immutable ledger batch legs & sum matches parent.
    const committedLegs = await this.ledgerRepository.getBatchLegsByMovementId(
      tenantId,
      movement.id,
    );
    if (committedLegs.length === 0) {
      throw new InventoryError(
        InventoryErrorCode.NotFound,
        `No committed batch legs exist for parent movement "${movement.id}".`,
      );
    }
    let totalLegQty = 0n;
    let exactMatch: BatchLinkedMovementRef | null = null;
    for (const committed of committedLegs) {
      const cq = validatePositiveMovementQuantity(committed.quantity, 'committedLeg.quantity');
      if (!cq.valid) {
        throw new InventoryError(cq.code, cq.message, cq.details);
      }
      totalLegQty += cq.value;
      if (
        committed.batchId === candidateLeg.batchId &&
        committed.quantity === candidateLeg.quantity &&
        committed.direction === candidateLeg.direction &&
        committed.bucket === candidateLeg.bucket &&
        committed.reversesMovementId === candidateLeg.reversesMovementId &&
        committed.reversesBatchId === candidateLeg.reversesBatchId
      ) {
        exactMatch = committed;
      }
    }
    if (totalLegQty !== BigInt(movement.quantity)) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Committed batch leg sum (${totalLegQty.toString()}) does not equal parent movement quantity (${movement.quantity}).`,
      );
    }
    if (!exactMatch) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Provided batch leg for movement "${movement.id}" and batch "${candidateLeg.batchId}" does not match authoritative committed ledger leg.`,
      );
    }

    if (this.batchRepository) {
      const batch = await this.batchRepository.getBatchById(tenantId, exactMatch.batchId);
      if (!batch) {
        throw new InventoryError(
          InventoryErrorCode.InvariantViolation,
          `Batch "${exactMatch.batchId}" could not be resolved in batch repository.`,
        );
      }
      const compat = validateBatchLinkedMovementCompat(
        { ...movement, quantity: exactMatch.quantity },
        batch.identity,
        exactMatch,
        tenantId,
      );
      if (!compat.valid) {
        throw new InventoryError(InventoryErrorCode.InvariantViolation, compat.message, compat.details);
      }
    }

    return {
      parentTx: tx,
      parentMovement: movement,
      leg: exactMatch,
      sequence: parsePositiveSequence(movement.sequence, `movement(${movement.id})`),
    };
  }

  private assertExistingCheckpointValid(
    current: ProjectedBatchBalanceRecord,
    markers: readonly BatchProcessedMovementMarker[],
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): bigint {
    if (
      current.tenantId !== tenantId ||
      current.productId !== productId ||
      current.batchId !== batchId
    ) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        'Stored batch projection identity does not match requested (tenantId, productId, batchId).',
      );
    }
    if (current.projectionSchemaVersion !== BATCH_PROJECTION_SCHEMA_VERSION) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Incompatible batch projection schema version ${current.projectionSchemaVersion} (expected ${BATCH_PROJECTION_SCHEMA_VERSION}).`,
      );
    }
    if (!isPositiveSequenceString(current.lastProcessedSequence)) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Corrupted batch projection checkpoint sequence "${String(current.lastProcessedSequence)}".`,
      );
    }
    if (current.processedMovementCount !== markers.length) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Corrupted batch projection checkpoint: processedMovementCount (${current.processedMovementCount}) !== marker count (${markers.length}).`,
      );
    }
    const maxMarkerSeq = markers.reduce<bigint>((max, m) => {
      const s = parsePositiveSequence(m.sequence, `marker(${m.movementId})`);
      return s > max ? s : max;
    }, 0n);
    const checkpointSeq = BigInt(current.lastProcessedSequence!);
    if (markers.length > 0 && checkpointSeq !== maxMarkerSeq) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Corrupted batch projection checkpoint: lastProcessedSequence (${checkpointSeq.toString()}) !== max marker sequence (${maxMarkerSeq.toString()}).`,
      );
    }
    const avail = parseInventoryScaledQuantity(current.availableQty, { allowNegative: true });
    const unavail = parseInventoryScaledQuantity(current.unavailableQty, { allowNegative: true });
    const onHand = parseInventoryScaledQuantity(current.onHandQty, { allowNegative: true });
    if (!avail.valid || !unavail.valid || !onHand.valid) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        'Corrupted batch projection balance contains unparseable quantity strings.',
      );
    }
    if (avail.value < 0n || unavail.value < 0n || onHand.value < 0n) {
      throw new InventoryError(
        InventoryErrorCode.NegativeStockForbidden,
        'Corrupted batch projection contains negative balance quantity.',
      );
    }
    if (onHand.value !== avail.value + unavail.value) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        'Corrupted batch projection violates onHandQty = availableQty + unavailableQty.',
      );
    }
    return checkpointSeq;
  }

  /**
   * Apply a single committed batch-linked movement leg incrementally and idempotently.
   * Rejects unverified/unposted legs, duplicates return `duplicate_skipped`,
   * corrupted checkpoints fail closed, and out-of-order / skipped intermediate
   * batch movement sequences fail closed without advancing the checkpoint.
   */
  async processPostedBatchLeg(
    ctx: BatchProjectionRequestContext,
    leg: BatchLinkedMovementRef,
  ): Promise<BatchIncrementalApplyResult> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.WRITE, true);
    const verified = await this.verifyLegAgainstParentAndLedger(auth.tenantId, leg);

    // Inspect product movements strictly to detect missing earlier batch legs between checkpoint and leg.
    const productMovements = sortMovementsBySequence(
      await this.ledgerRepository.getPostedMovementsByProduct(
        auth.tenantId,
        verified.leg.productId,
      ),
    );
    const batchSeqs: Array<{ readonly seq: bigint; readonly movementId: StockMovementId }> = [];
    for (const mv of productMovements) {
      const mvLegs = await this.ledgerRepository.getBatchLegsByMovementId(auth.tenantId, mv.id);
      if (mvLegs.some((l) => l.batchId === verified.leg.batchId)) {
        batchSeqs.push({ seq: parsePositiveSequence(mv.sequence, `movement(${mv.id})`), movementId: mv.id });
      }
    }

    return this.projectionRepository.runInBatchProjectionTransaction(
      auth.tenantId,
      verified.leg.productId,
      verified.leg.batchId,
      async (session) => {
        const current = await session.getBalance(
          auth.tenantId,
          verified.leg.productId,
          verified.leg.batchId,
        );
        const markers = await session.getProcessedMarkers(
          auth.tenantId,
          verified.leg.productId,
          verified.leg.batchId,
        );

        const alreadyProcessed = markers.some((m) => m.movementId === verified.leg.movementId);
        if (alreadyProcessed) {
          if (!current) {
            throw new InventoryError(
              InventoryErrorCode.InvariantViolation,
              `Processed marker exists for movement "${verified.leg.movementId}" on batch "${verified.leg.batchId}" without balance record.`,
            );
          }
          // Still validate stored checkpoint integrity on replay so corruption is surfaced.
          this.assertExistingCheckpointValid(
            current,
            markers,
            auth.tenantId,
            verified.leg.productId,
            verified.leg.batchId,
          );
          return {
            status: 'duplicate_skipped',
            movementId: verified.leg.movementId,
            batchId: verified.leg.batchId,
            balance: current,
          };
        }

        let currentSeq = 0n;
        if (current) {
          currentSeq = this.assertExistingCheckpointValid(
            current,
            markers,
            auth.tenantId,
            verified.leg.productId,
            verified.leg.batchId,
          );
          if (current.baseUnitId !== verified.leg.baseUnitId) {
            throw new InventoryError(
              InventoryErrorCode.BaseUnitMismatch,
              'Batch leg baseUnitId does not match projected batch baseUnitId.',
            );
          }
        } else if (markers.length > 0) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Corrupted batch projection: markers exist for batch "${verified.leg.batchId}" without balance record.`,
          );
        }

        // Strict ordering: never silently apply lower/equal sequence or jump over earlier batch legs.
        if (verified.sequence <= currentSeq) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Out-of-order batch movement sequence ${verified.sequence.toString()} <= checkpoint ${currentSeq.toString()}.`,
          );
        }
        const skippedEarlier = batchSeqs.find(
          (entry) => entry.seq > currentSeq && entry.seq < verified.sequence,
        );
        if (skippedEarlier) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Sequence gap detected for batch "${verified.leg.batchId}": expected movement "${skippedEarlier.movementId}" at sequence ${skippedEarlier.seq.toString()} before ${verified.sequence.toString()}.`,
          );
        }

        const availBefore = current
          ? asScaledQuantity(BigInt(current.availableQty))
          : asScaledQuantity(0n);
        const unavailBefore = current
          ? asScaledQuantity(BigInt(current.unavailableQty))
          : asScaledQuantity(0n);

        const applied = applyMovementToBalance({
          availableQty: availBefore,
          unavailableQty: unavailBefore,
          bucket: verified.leg.bucket,
          direction: verified.leg.direction,
          quantity: asScaledQuantity(BigInt(verified.leg.quantity)),
          negativeStockPolicy: DEFAULT_NEGATIVE_STOCK_POLICY,
        });
        if (!applied.valid) {
          throw new InventoryError(applied.code, applied.message, {
            ...applied.details,
            batchId: verified.leg.batchId,
          });
        }

        const now = this.clock();
        const nextBalance: ProjectedBatchBalanceRecord = {
          tenantId: auth.tenantId,
          productId: verified.leg.productId,
          batchId: verified.leg.batchId,
          baseUnitId: verified.leg.baseUnitId,
          availableQty: serializeScaledQuantity(applied.value.availableAfter),
          unavailableQty: serializeScaledQuantity(applied.value.unavailableAfter),
          onHandQty: serializeScaledQuantity(applied.value.onHandAfter),
          projectionName: BATCH_PROJECTION_NAME,
          projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
          lastProcessedMovementId: verified.leg.movementId,
          lastProcessedSequence: verified.sequence.toString(),
          lastTransactionId: verified.parentTx.id,
          processedMovementCount: markers.length + 1,
          lastRebuildId: current?.lastRebuildId ?? null,
          lastRebuildSourceMaxSequence: current?.lastRebuildSourceMaxSequence ?? null,
          lastRepairReason: current?.lastRepairReason ?? null,
          version: current ? current.version + 1 : 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const marker: BatchProcessedMovementMarker = {
          tenantId: auth.tenantId,
          projectionName: BATCH_PROJECTION_NAME,
          productId: verified.leg.productId,
          batchId: verified.leg.batchId,
          movementId: verified.leg.movementId,
          transactionId: verified.parentTx.id,
          sequence: verified.sequence.toString(),
          processedAt: now,
        };

        await session.commitIncremental({
          balance: nextBalance,
          processedMarkers: [marker],
        });

        return {
          status: 'applied',
          movementId: verified.leg.movementId,
          batchId: verified.leg.batchId,
          balance: nextBalance,
        };
      },
    );
  }

  /**
   * Incrementally advance a batch projection from the authoritative ledger,
   * optionally bounded by `upToSequence`. Fails closed on product sequence gaps.
   */
  async catchUpBatchFromLedger(
    ctx: BatchProjectionRequestContext,
    productId: ProductId,
    batchId: BatchId,
    options: { readonly upToSequence?: bigint } = {},
  ): Promise<BatchCatchUpResult> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.WRITE, true);
    if (options.upToSequence !== undefined && options.upToSequence <= 0n) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'upToSequence cutoff must be a strictly positive BigInt.',
      );
    }

    const allMovements = sortMovementsBySequence(
      await this.ledgerRepository.getPostedMovementsByProduct(auth.tenantId, productId),
    );
    const bounded =
      options.upToSequence !== undefined
        ? allMovements.filter(
            (m) => parsePositiveSequence(m.sequence, `movement(${m.id})`) <= options.upToSequence!,
          )
        : allMovements;

    const gaps = findSequenceGaps(bounded);
    if (gaps.length > 0) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Authoritative ledger sequence gap detected for product "${productId}": expected ${gaps[0].expected}, found ${gaps[0].actual}.`,
      );
    }

    let appliedCount = 0;
    let skippedDuplicateCount = 0;
    let lastBalance = await this.projectionRepository.getBalance(auth.tenantId, productId, batchId);

    for (const mv of bounded) {
      const mvLegs = await this.ledgerRepository.getBatchLegsByMovementId(auth.tenantId, mv.id);
      const leg = mvLegs.find((l) => l.batchId === batchId);
      if (!leg) continue;

      const res = await this.processPostedBatchLeg(ctx, leg);
      lastBalance = res.balance;
      if (res.status === 'applied') {
        appliedCount += 1;
      } else {
        skippedDuplicateCount += 1;
      }
    }

    return {
      tenantId: auth.tenantId,
      productId,
      batchId,
      appliedCount,
      skippedDuplicateCount,
      lastProcessedSequence: lastBalance?.lastProcessedSequence ?? null,
      balance: lastBalance,
    };
  }

  /**
   * Deterministic full rebuild for one `(tenantId, productId, batchId)` from
   * clean zero state up to an explicit sequence cutoff (`upToSequence` or
   * current max committed product sequence). Failed rebuilds NEVER overwrite
   * the last verified projection.
   */
  async rebuildBatchBalance(
    ctx: BatchProjectionRequestContext,
    productId: ProductId,
    batchId: BatchId,
    options: {
      readonly upToSequence?: bigint;
      readonly repairedFromDiscrepancies?: readonly string[];
      readonly repairReason?: string | null;
    } = {},
  ): Promise<BatchRebuildResult> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.ADJUST, true);
    if (options.upToSequence !== undefined && options.upToSequence <= 0n) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'upToSequence cutoff must be a strictly positive BigInt.',
      );
    }

    const allMovements = sortMovementsBySequence(
      await this.ledgerRepository.getPostedMovementsByProduct(auth.tenantId, productId),
    );
    const bounded =
      options.upToSequence !== undefined
        ? allMovements.filter(
            (m) => parsePositiveSequence(m.sequence, `movement(${m.id})`) <= options.upToSequence!,
          )
        : allMovements;

    const gaps = findSequenceGaps(bounded);
    if (gaps.length > 0) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Cannot rebuild batch "${batchId}": ledger sequence gap detected (expected ${gaps[0].expected}, found ${gaps[0].actual}).`,
      );
    }

    // Validate all parent movements & legs inside the cutoff boundary BEFORE acquiring projection write lock.
    const verifiedBatchEntries: VerifiedLegWithParent[] = [];
    for (const mv of bounded) {
      const mvLegs = await this.ledgerRepository.getBatchLegsByMovementId(auth.tenantId, mv.id);
      if (mvLegs.length === 0) continue;

      let legSum = 0n;
      for (const leg of mvLegs) {
        const q = validatePositiveMovementQuantity(leg.quantity, 'batchLeg.quantity');
        if (!q.valid) throw new InventoryError(q.code, q.message, q.details);
        legSum += q.value;
      }
      if (legSum !== BigInt(mv.quantity)) {
        throw new InventoryError(
          InventoryErrorCode.InvariantViolation,
          `Cannot rebuild batch "${batchId}": movement "${mv.id}" batch leg sum (${legSum.toString()}) !== parent quantity (${mv.quantity}).`,
        );
      }

      const batchLeg = mvLegs.find((l) => l.batchId === batchId);
      if (!batchLeg) continue;

      const verified = await this.verifyLegAgainstParentAndLedger(auth.tenantId, batchLeg);
      verifiedBatchEntries.push(verified);
    }

    const requestedCutoff = options.upToSequence !== undefined ? options.upToSequence.toString() : null;

    return this.projectionRepository.runInBatchProjectionTransaction(
      auth.tenantId,
      productId,
      batchId,
      async (session) => {
        const prev = await session.getBalance(auth.tenantId, productId, batchId);
        const now = this.clock();
        const rebuildId = this.generateRebuildId();

        if (verifiedBatchEntries.length === 0) {
          const rebuildRecord: BatchProjectionRebuildRecord = {
            rebuildId,
            tenantId: auth.tenantId,
            productId,
            batchId,
            projectionName: BATCH_PROJECTION_NAME,
            projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
            sourceMaxSequence: null,
            requestedUpToSequence: requestedCutoff,
            processedMovementCount: 0,
            previousBalanceVersion: prev?.version ?? null,
            repairedFromDiscrepancies: options.repairedFromDiscrepancies ?? [],
            repairReason: options.repairReason ?? null,
            rebuiltAt: now,
            rebuiltBy: auth.actorId,
          };
          await session.replaceForRebuild({ balance: null, processedMarkers: [], rebuildRecord });
          return { rebuildRecord, balance: null };
        }

        let available = asScaledQuantity(0n);
        let unavailable = asScaledQuantity(0n);
        let baseUnitId: UnitId | null = null;
        let lastEntry: VerifiedLegWithParent | null = null;
        const markers: BatchProcessedMovementMarker[] = [];

        for (const entry of verifiedBatchEntries) {
          if (baseUnitId === null) {
            baseUnitId = entry.leg.baseUnitId;
          } else if (baseUnitId !== entry.leg.baseUnitId) {
            throw new InventoryError(
              InventoryErrorCode.BaseUnitMismatch,
              `Ledger history contains conflicting baseUnitId for batch "${batchId}".`,
            );
          }

          const applied = applyMovementToBalance({
            availableQty: available,
            unavailableQty: unavailable,
            bucket: entry.leg.bucket,
            direction: entry.leg.direction,
            quantity: asScaledQuantity(BigInt(entry.leg.quantity)),
            negativeStockPolicy: DEFAULT_NEGATIVE_STOCK_POLICY,
          });
          if (!applied.valid) {
            throw new InventoryError(applied.code, applied.message, {
              ...applied.details,
              batchId,
            });
          }

          available = applied.value.availableAfter;
          unavailable = applied.value.unavailableAfter;
          lastEntry = entry;

          markers.push({
            tenantId: auth.tenantId,
            projectionName: BATCH_PROJECTION_NAME,
            productId,
            batchId,
            movementId: entry.leg.movementId,
            transactionId: entry.parentTx.id,
            sequence: entry.sequence.toString(),
            processedAt: now,
          });
        }

        const onHandRes = computeOnHandQuantity(available, unavailable);
        if (!onHandRes.valid) {
          throw new InventoryError(onHandRes.code, onHandRes.message, onHandRes.details);
        }

        const rebuiltBalance: ProjectedBatchBalanceRecord = {
          tenantId: auth.tenantId,
          productId,
          batchId,
          baseUnitId: baseUnitId!,
          availableQty: serializeScaledQuantity(available),
          unavailableQty: serializeScaledQuantity(unavailable),
          onHandQty: serializeScaledQuantity(onHandRes.value),
          projectionName: BATCH_PROJECTION_NAME,
          projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
          lastProcessedMovementId: lastEntry!.leg.movementId,
          lastProcessedSequence: lastEntry!.sequence.toString(),
          lastTransactionId: lastEntry!.parentTx.id,
          processedMovementCount: markers.length,
          lastRebuildId: rebuildId,
          lastRebuildSourceMaxSequence: lastEntry!.sequence.toString(),
          lastRepairReason: options.repairReason ?? null,
          version: prev ? prev.version + 1 : 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const rebuildRecord: BatchProjectionRebuildRecord = {
          rebuildId,
          tenantId: auth.tenantId,
          productId,
          batchId,
          projectionName: BATCH_PROJECTION_NAME,
          projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
          sourceMaxSequence: lastEntry!.sequence.toString(),
          requestedUpToSequence: requestedCutoff,
          processedMovementCount: markers.length,
          previousBalanceVersion: prev?.version ?? null,
          repairedFromDiscrepancies: options.repairedFromDiscrepancies ?? [],
          repairReason: options.repairReason ?? null,
          rebuiltAt: now,
          rebuiltBy: auth.actorId,
        };

        await session.replaceForRebuild({
          balance: rebuiltBalance,
          processedMarkers: markers,
          rebuildRecord,
        });

        return { rebuildRecord, balance: rebuiltBalance };
      },
    );
  }

  /**
   * Read-only reconciliation of a single batch projection against authoritative
   * committed ledger batch legs. Never mutates ledger or projection state.
   */
  async reconcileBatchBalance(
    ctx: BatchProjectionRequestContext,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<BatchReconciliationReport> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    const checkedAt = this.clock();

    const productMovements = sortMovementsBySequence(
      await this.ledgerRepository.getPostedMovementsByProduct(auth.tenantId, productId),
    );
    const discrepancies: BatchReconciliationDiscrepancy[] = [];

    for (const gap of findSequenceGaps(productMovements)) {
      discrepancies.push({
        code: 'SEQUENCE_GAP',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: gap.movementId,
        message: `Authoritative ledger sequence gap on product "${productId}": expected ${gap.expected}, found ${gap.actual}.`,
        expected: gap.expected,
        actual: gap.actual,
        difference: (BigInt(gap.actual) - BigInt(gap.expected)).toString(),
      });
    }

    const ledgerEntries: VerifiedLegWithParent[] = [];
    for (const mv of productMovements) {
      const mvLegs = await this.ledgerRepository.getBatchLegsByMovementId(auth.tenantId, mv.id);
      const leg = mvLegs.find((l) => l.batchId === batchId);
      if (!leg) continue;
      if (leg.tenantId !== auth.tenantId || leg.productId !== productId) {
        discrepancies.push({
          code: 'IDENTITY_MISMATCH',
          tenantId: auth.tenantId,
          productId,
          batchId,
          movementId: mv.id,
          message: `Batch leg identity (${leg.tenantId}/${leg.productId}) disagrees with parent movement scope.`,
          expected: `${auth.tenantId}/${productId}`,
          actual: `${leg.tenantId}/${leg.productId}`,
          difference: null,
        });
        continue;
      }
      const tx = await this.ledgerRepository.getPostedTransactionById(
        auth.tenantId,
        mv.transactionId,
      );
      if (!tx || tx.status !== InventoryTransactionStatus.Posted) {
        discrepancies.push({
          code: 'IDENTITY_MISMATCH',
          tenantId: auth.tenantId,
          productId,
          batchId,
          movementId: mv.id,
          message: `Batch leg references unposted or missing parent transaction "${mv.transactionId}".`,
          expected: InventoryTransactionStatus.Posted,
          actual: tx?.status ?? 'missing',
          difference: null,
        });
        continue;
      }
      ledgerEntries.push({
        parentTx: tx,
        parentMovement: mv,
        leg,
        sequence: parsePositiveSequence(mv.sequence, `movement(${mv.id})`),
      });
    }

    let ledgerAvail = 0n;
    let ledgerUnavail = 0n;
    let ledgerMaxSeq: string | null = null;
    let expectedBaseUnitId: UnitId | null = null;
    const ledgerIdSet = new Set<StockMovementId>();

    for (const entry of ledgerEntries) {
      ledgerIdSet.add(entry.leg.movementId);
      expectedBaseUnitId = entry.leg.baseUnitId;
      const qty = BigInt(entry.leg.quantity);
      const signed = entry.leg.direction === StockMovementDirection.In ? qty : -qty;
      if (entry.leg.bucket === StockBucket.Available) {
        ledgerAvail += signed;
      } else {
        ledgerUnavail += signed;
      }
      ledgerMaxSeq = entry.sequence.toString();
    }
    const ledgerOnHand = ledgerAvail + ledgerUnavail;

    const stored = await this.projectionRepository.getBalance(auth.tenantId, productId, batchId);
    const markers = await this.projectionRepository.getProcessedMarkers(
      auth.tenantId,
      productId,
      batchId,
    );

    // Marker-level duplicate, missing & unexpected checks
    const markerCounts = new Map<StockMovementId, number>();
    let maxMarkerSeq: bigint | null = null;
    for (const marker of markers) {
      if (
        marker.tenantId !== auth.tenantId ||
        marker.productId !== productId ||
        marker.batchId !== batchId
      ) {
        discrepancies.push({
          code: 'IDENTITY_MISMATCH',
          tenantId: auth.tenantId,
          productId,
          batchId,
          movementId: marker.movementId,
          message: `Processed marker scope (${marker.tenantId}/${marker.productId}/${marker.batchId}) mismatches batch projection scope.`,
          expected: `${auth.tenantId}/${productId}/${batchId}`,
          actual: `${marker.tenantId}/${marker.productId}/${marker.batchId}`,
          difference: null,
        });
      }
      markerCounts.set(marker.movementId, (markerCounts.get(marker.movementId) ?? 0) + 1);
      if (isPositiveSequenceString(marker.sequence)) {
        const s = BigInt(marker.sequence);
        if (maxMarkerSeq === null || s > maxMarkerSeq) maxMarkerSeq = s;
      } else {
        discrepancies.push({
          code: 'INVALID_CHECKPOINT',
          tenantId: auth.tenantId,
          productId,
          batchId,
          movementId: marker.movementId,
          message: `Processed marker contains invalid sequence "${String(marker.sequence)}".`,
          expected: '> 0 integer',
          actual: String(marker.sequence),
          difference: null,
        });
      }
    }

    for (const [mvId, count] of markerCounts.entries()) {
      if (count > 1) {
        discrepancies.push({
          code: 'DUPLICATE_PROCESSING',
          tenantId: auth.tenantId,
          productId,
          batchId,
          movementId: mvId,
          message: `Movement "${mvId}" was recorded ${count} times in batch projection markers.`,
          expected: '1',
          actual: String(count),
          difference: String(count - 1),
        });
      }
      if (!ledgerIdSet.has(mvId)) {
        discrepancies.push({
          code: 'UNEXPECTED_MOVEMENT',
          tenantId: auth.tenantId,
          productId,
          batchId,
          movementId: mvId,
          message: `Batch projection processed movement "${mvId}" which has no committed leg for batch "${batchId}".`,
          expected: 'absent',
          actual: 'present',
          difference: null,
        });
      }
    }

    const missingIds = [...ledgerIdSet].filter((id) => !markerCounts.has(id));
    if (missingIds.length > 0 && stored !== null) {
      discrepancies.push({
        code: 'MISSING_MOVEMENTS',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: missingIds[0],
        message: `${missingIds.length} committed batch leg(s) missing from projection: ${missingIds.join(', ')}.`,
        expected: String(ledgerIdSet.size),
        actual: String(ledgerIdSet.size - missingIds.length),
        difference: String(-missingIds.length),
      });
    }

    if (!stored) {
      if (ledgerEntries.length > 0) {
        discrepancies.push({
          code: 'MISSING_BATCH_PROJECTION',
          tenantId: auth.tenantId,
          productId,
          batchId,
          movementId: null,
          message: `Committed ledger has ${ledgerEntries.length} leg(s) for batch "${batchId}" but no projection exists.`,
          expected: ledgerOnHand.toString(),
          actual: null,
          difference: null,
        });
      }
      return {
        ok: discrepancies.length === 0,
        tenantId: auth.tenantId,
        productId,
        batchId,
        checkedAt,
        projectionSchemaVersion: null,
        ledgerLegCount: ledgerEntries.length,
        ledgerMaxSequence: ledgerMaxSeq,
        ledgerAvailableQty: ledgerAvail.toString(),
        ledgerUnavailableQty: ledgerUnavail.toString(),
        ledgerOnHandQty: ledgerOnHand.toString(),
        projectionMovementCount: null,
        projectionLastSequence: null,
        projectionAvailableQty: null,
        projectionUnavailableQty: null,
        projectionOnHandQty: null,
        discrepancies,
      };
    }

    if (ledgerEntries.length === 0) {
      discrepancies.push({
        code: 'UNEXPECTED_BATCH_PROJECTION',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: `Batch projection exists for "${batchId}" with zero committed ledger legs.`,
        expected: 'absent',
        actual: stored.onHandQty,
        difference: null,
      });
    }

    if (
      stored.tenantId !== auth.tenantId ||
      stored.productId !== productId ||
      stored.batchId !== batchId ||
      (expectedBaseUnitId !== null && stored.baseUnitId !== expectedBaseUnitId)
    ) {
      discrepancies.push({
        code: 'IDENTITY_MISMATCH',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: `Stored batch projection identity disagrees with expected scope or baseUnitId.`,
        expected: `${auth.tenantId}/${productId}/${batchId}/${expectedBaseUnitId ?? stored.baseUnitId}`,
        actual: `${stored.tenantId}/${stored.productId}/${stored.batchId}/${stored.baseUnitId}`,
        difference: null,
      });
    }

    if (stored.projectionSchemaVersion !== BATCH_PROJECTION_SCHEMA_VERSION) {
      discrepancies.push({
        code: 'PROJECTION_VERSION_MISMATCH',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: `Batch projection schema version ${stored.projectionSchemaVersion} !== expected ${BATCH_PROJECTION_SCHEMA_VERSION}.`,
        expected: String(BATCH_PROJECTION_SCHEMA_VERSION),
        actual: String(stored.projectionSchemaVersion),
        difference: null,
      });
    }

    const availParsed = parseInventoryScaledQuantity(stored.availableQty, { allowNegative: true });
    const unavailParsed = parseInventoryScaledQuantity(stored.unavailableQty, { allowNegative: true });
    const onHandParsed = parseInventoryScaledQuantity(stored.onHandQty, { allowNegative: true });

    if (availParsed.valid && availParsed.value < 0n) {
      discrepancies.push({
        code: 'INVALID_NEGATIVE_QUANTITY',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: `Batch projection availableQty is negative (${stored.availableQty}).`,
        expected: '>= 0',
        actual: stored.availableQty,
        difference: stored.availableQty,
      });
    }
    if (unavailParsed.valid && unavailParsed.value < 0n) {
      discrepancies.push({
        code: 'INVALID_NEGATIVE_QUANTITY',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: `Batch projection unavailableQty is negative (${stored.unavailableQty}).`,
        expected: '>= 0',
        actual: stored.unavailableQty,
        difference: stored.unavailableQty,
      });
    }
    if (availParsed.valid && availParsed.value !== ledgerAvail) {
      discrepancies.push({
        code: 'BUCKET_MISMATCH_AVAILABLE',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: 'Projected batch availableQty does not match ledger-derived batch availableQty.',
        expected: ledgerAvail.toString(),
        actual: availParsed.value.toString(),
        difference: (availParsed.value - ledgerAvail).toString(),
      });
    }
    if (unavailParsed.valid && unavailParsed.value !== ledgerUnavail) {
      discrepancies.push({
        code: 'BUCKET_MISMATCH_UNAVAILABLE',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: 'Projected batch unavailableQty does not match ledger-derived batch unavailableQty.',
        expected: ledgerUnavail.toString(),
        actual: unavailParsed.value.toString(),
        difference: (unavailParsed.value - ledgerUnavail).toString(),
      });
    }
    if (
      onHandParsed.valid &&
      ((availParsed.valid &&
        unavailParsed.valid &&
        onHandParsed.value !== availParsed.value + unavailParsed.value) ||
        onHandParsed.value !== ledgerOnHand)
    ) {
      discrepancies.push({
        code: 'ON_HAND_MISMATCH',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: 'Projected batch onHandQty violates onHandQty = availableQty + unavailableQty or differs from ledger.',
        expected: ledgerOnHand.toString(),
        actual: onHandParsed.value.toString(),
        difference: (onHandParsed.value - ledgerOnHand).toString(),
      });
    }

    if (!isPositiveSequenceString(stored.lastProcessedSequence) && ledgerEntries.length > 0) {
      discrepancies.push({
        code: 'INVALID_CHECKPOINT',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: `Batch projection checkpoint sequence is missing or malformed (${String(stored.lastProcessedSequence)}).`,
        expected: ledgerMaxSeq,
        actual: stored.lastProcessedSequence,
        difference: null,
      });
    } else if (
      stored.processedMovementCount !== markers.length ||
      (maxMarkerSeq !== null &&
        isPositiveSequenceString(stored.lastProcessedSequence) &&
        BigInt(stored.lastProcessedSequence!) !== maxMarkerSeq)
    ) {
      discrepancies.push({
        code: 'INVALID_CHECKPOINT',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: 'Batch projection checkpoint disagrees with stored processed movement markers.',
        expected: `count=${markers.length},seq=${maxMarkerSeq?.toString() ?? 'null'}`,
        actual: `count=${stored.processedMovementCount},seq=${String(stored.lastProcessedSequence)}`,
        difference: null,
      });
    } else if (stored.lastProcessedSequence !== ledgerMaxSeq) {
      discrepancies.push({
        code: 'STALE_CHECKPOINT',
        tenantId: auth.tenantId,
        productId,
        batchId,
        movementId: null,
        message: 'Batch projection checkpoint sequence does not match latest committed batch leg sequence.',
        expected: ledgerMaxSeq,
        actual: stored.lastProcessedSequence,
        difference:
          ledgerMaxSeq !== null && isPositiveSequenceString(stored.lastProcessedSequence)
            ? (BigInt(stored.lastProcessedSequence!) - BigInt(ledgerMaxSeq)).toString()
            : null,
      });
    }

    return {
      ok: discrepancies.length === 0,
      tenantId: auth.tenantId,
      productId,
      batchId,
      checkedAt,
      projectionSchemaVersion: stored.projectionSchemaVersion,
      ledgerLegCount: ledgerEntries.length,
      ledgerMaxSequence: ledgerMaxSeq,
      ledgerAvailableQty: ledgerAvail.toString(),
      ledgerUnavailableQty: ledgerUnavail.toString(),
      ledgerOnHandQty: ledgerOnHand.toString(),
      projectionMovementCount: stored.processedMovementCount,
      projectionLastSequence: stored.lastProcessedSequence,
      projectionAvailableQty: stored.availableQty,
      projectionUnavailableQty: stored.unavailableQty,
      projectionOnHandQty: stored.onHandQty,
      discrepancies,
    };
  }

  /**
   * Read-only aggregate reconciliation comparing all batch projections for a
   * product against both the authoritative ledger and (when supplied) the P3.3
   * `StockBalanceProjectionRepository`. Never mutates any store.
   */
  async reconcileProductBatches(
    ctx: BatchProjectionRequestContext,
    productId: ProductId,
  ): Promise<AggregateProductBatchReconciliationReport> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    const checkedAt = this.clock();

    const productMovements = sortMovementsBySequence(
      await this.ledgerRepository.getPostedMovementsByProduct(auth.tenantId, productId),
    );
    const batchIds = new Set<BatchId>();
    let ledgerProductAvail = 0n;
    let ledgerProductUnavail = 0n;
    let unbatchedCount = 0;
    let unbatchedAvail = 0n;
    let unbatchedUnavail = 0n;

    for (const mv of productMovements) {
      const qty = BigInt(mv.quantity);
      const signed = mv.direction === StockMovementDirection.In ? qty : -qty;
      if (mv.bucket === StockBucket.Available) {
        ledgerProductAvail += signed;
      } else {
        ledgerProductUnavail += signed;
      }

      const mvLegs = await this.ledgerRepository.getBatchLegsByMovementId(auth.tenantId, mv.id);
      if (mvLegs.length === 0) {
        unbatchedCount += 1;
        if (mv.bucket === StockBucket.Available) {
          unbatchedAvail += signed;
        } else {
          unbatchedUnavail += signed;
        }
      } else {
        for (const leg of mvLegs) {
          batchIds.add(leg.batchId);
        }
      }
    }
    const ledgerProductOnHand = ledgerProductAvail + ledgerProductUnavail;

    const storedBatchBalances = await this.projectionRepository.listBalancesByProduct(
      auth.tenantId,
      productId,
    );
    for (const bal of storedBatchBalances) {
      batchIds.add(bal.batchId);
    }

    const sortedBatchIds = [...batchIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const batchReports: BatchReconciliationReport[] = [];
    const aggregateDiscrepancies: BatchReconciliationDiscrepancy[] = [];

    for (const batchId of sortedBatchIds) {
      const report = await this.reconcileBatchBalance(ctx, productId, batchId);
      batchReports.push(report);
      for (const d of report.discrepancies) {
        aggregateDiscrepancies.push(d);
      }
    }

    if (unbatchedCount > 0) {
      const unbatchedOnHand = unbatchedAvail + unbatchedUnavail;
      aggregateDiscrepancies.push({
        code: 'UNBATCHED_MOVEMENT_VARIANCE',
        tenantId: auth.tenantId,
        productId,
        batchId: null,
        movementId: null,
        message: `${unbatchedCount} posted movement(s) have no batch legs (available=${unbatchedAvail.toString()}, unavailable=${unbatchedUnavail.toString()}, onHand=${unbatchedOnHand.toString()}).`,
        expected: '0',
        actual: String(unbatchedCount),
        difference: unbatchedOnHand.toString(),
      });
    }

    let sumBatchAvail = 0n;
    let sumBatchUnavail = 0n;
    let sumBatchOnHand = 0n;
    for (const bal of storedBatchBalances) {
      const a = parseInventoryScaledQuantity(bal.availableQty, { allowNegative: true });
      const u = parseInventoryScaledQuantity(bal.unavailableQty, { allowNegative: true });
      const o = parseInventoryScaledQuantity(bal.onHandQty, { allowNegative: true });
      if (a.valid) sumBatchAvail += a.value;
      if (u.valid) sumBatchUnavail += u.value;
      if (o.valid) sumBatchOnHand += o.value;
    }

    let prodProjAvail: string | null = null;
    let prodProjUnavail: string | null = null;
    let prodProjOnHand: string | null = null;
    let targetAvail = ledgerProductAvail;
    let targetUnavail = ledgerProductUnavail;
    let targetOnHand = ledgerProductOnHand;

    if (this.productProjectionRepository) {
      const prodProj = await this.productProjectionRepository.getBalance(auth.tenantId, productId);
      if (!prodProj) {
        if (productMovements.length > 0) {
          aggregateDiscrepancies.push({
            code: 'PRODUCT_PROJECTION_MISSING',
            tenantId: auth.tenantId,
            productId,
            batchId: null,
            movementId: null,
            message: `P3.3 product balance projection is missing for product "${productId}".`,
            expected: ledgerProductOnHand.toString(),
            actual: null,
            difference: null,
          });
        }
      } else {
        prodProjAvail = prodProj.availableQty;
        prodProjUnavail = prodProj.unavailableQty;
        prodProjOnHand = prodProj.onHandQty;
        const pa = parseInventoryScaledQuantity(prodProj.availableQty, { allowNegative: true });
        const pu = parseInventoryScaledQuantity(prodProj.unavailableQty, { allowNegative: true });
        const po = parseInventoryScaledQuantity(prodProj.onHandQty, { allowNegative: true });
        if (pa.valid) targetAvail = pa.value;
        if (pu.valid) targetUnavail = pu.value;
        if (po.valid) targetOnHand = po.value;
      }
    }

    if (sumBatchAvail !== targetAvail) {
      aggregateDiscrepancies.push({
        code: 'AGGREGATE_AVAILABLE_MISMATCH',
        tenantId: auth.tenantId,
        productId,
        batchId: null,
        movementId: null,
        message: 'Sum of batch projected availableQty does not equal product availableQty.',
        expected: targetAvail.toString(),
        actual: sumBatchAvail.toString(),
        difference: (sumBatchAvail - targetAvail).toString(),
      });
    }
    if (sumBatchUnavail !== targetUnavail) {
      aggregateDiscrepancies.push({
        code: 'AGGREGATE_UNAVAILABLE_MISMATCH',
        tenantId: auth.tenantId,
        productId,
        batchId: null,
        movementId: null,
        message: 'Sum of batch projected unavailableQty does not equal product unavailableQty.',
        expected: targetUnavail.toString(),
        actual: sumBatchUnavail.toString(),
        difference: (sumBatchUnavail - targetUnavail).toString(),
      });
    }
    if (sumBatchOnHand !== targetOnHand) {
      aggregateDiscrepancies.push({
        code: 'AGGREGATE_ON_HAND_MISMATCH',
        tenantId: auth.tenantId,
        productId,
        batchId: null,
        movementId: null,
        message: 'Sum of batch projected onHandQty does not equal product onHandQty.',
        expected: targetOnHand.toString(),
        actual: sumBatchOnHand.toString(),
        difference: (sumBatchOnHand - targetOnHand).toString(),
      });
    }

    return {
      ok: aggregateDiscrepancies.length === 0,
      tenantId: auth.tenantId,
      productId,
      checkedAt,
      batchCount: sortedBatchIds.length,
      unbatchedMovementCount: unbatchedCount,
      batchSumAvailableQty: sumBatchAvail.toString(),
      batchSumUnavailableQty: sumBatchUnavail.toString(),
      batchSumOnHandQty: sumBatchOnHand.toString(),
      ledgerProductAvailableQty: ledgerProductAvail.toString(),
      ledgerProductUnavailableQty: ledgerProductUnavail.toString(),
      ledgerProductOnHandQty: ledgerProductOnHand.toString(),
      productProjectionAvailableQty: prodProjAvail,
      productProjectionUnavailableQty: prodProjUnavail,
      productProjectionOnHandQty: prodProjOnHand,
      batchReports,
      discrepancies: aggregateDiscrepancies,
    };
  }

  /**
   * Explicitly controlled, authorized, auditable repair for one batch projection.
   * Reconciles before, rebuilds from the authoritative ledger recording detected
   * discrepancy codes and reason, then reconciles after. Never touches the ledger.
   */
  async repairBatchBalance(
    ctx: BatchProjectionRequestContext,
    productId: ProductId,
    batchId: BatchId,
    reason: string,
  ): Promise<BatchRepairResult> {
    this.authorize(ctx, INVENTORY_PERMISSIONS.ADJUST, true);
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Explicit repair reason is required.',
      );
    }

    const before = await this.reconcileBatchBalance(ctx, productId, batchId);
    const rebuild = await this.rebuildBatchBalance(ctx, productId, batchId, {
      repairedFromDiscrepancies: before.discrepancies.map((d) => d.code),
      repairReason: reason.trim(),
    });
    const after = await this.reconcileBatchBalance(ctx, productId, batchId);
    return { reconciliationBefore: before, rebuild, reconciliationAfter: after };
  }

  // ---------------------------------------------------------------------------
  // Read-Only Queries
  // ---------------------------------------------------------------------------

  async getBatchBalance(
    ctx: BatchProjectionRequestContext,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<ProjectedBatchBalanceRecord | null> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.projectionRepository.getBalance(auth.tenantId, productId, batchId);
  }

  async listBatchBalancesByProduct(
    ctx: BatchProjectionRequestContext,
    productId: ProductId,
  ): Promise<readonly ProjectedBatchBalanceRecord[]> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.projectionRepository.listBalancesByProduct(auth.tenantId, productId);
  }

  async listBatchBalancesByTenant(
    ctx: BatchProjectionRequestContext,
  ): Promise<readonly ProjectedBatchBalanceRecord[]> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.projectionRepository.listBalancesByTenant(auth.tenantId);
  }
}
