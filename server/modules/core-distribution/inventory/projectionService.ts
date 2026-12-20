/**
 * Deterministic Stock Balance & Availability Projection Engine (P3.3.4).
 *
 * The P3.3.3 stock ledger remains the SOLE authoritative source of stock history.
 * This service provides:
 * - Single deterministic movement-to-balance effect mapping (explicit direction,
 *   positive BigInt magnitude, QUANTITY_SCALE = 1000, zero floats).
 * - Incremental idempotent movement projection with strict sequence checkpointing.
 * - Clean full rebuild engine (never mutates ledger, never accumulates prior state).
 * - Read-only reconciliation engine classifying discrepancies with exact BigInt diffs.
 * - Separate, explicitly authorized & traceable repair operation.
 * - Read-only tenant-scoped availability queries (no fabricated defaults, no reservations).
 *
 * VERIFIED SEMANTIC NOTE (P3.3.2 vs P3.3.3):
 * - P3.3.2 defines `AvailabilityOut`/`AvailabilityIn` paired-leg bucket transfers.
 * - P3.3.3's `StockLedgerService` currently EXCLUDES executing `AvailabilityTransfer`
 *   transactions. This projection mapper supports `AvailabilityOut`/`AvailabilityIn`
 *   legs deterministically (preserving `onHandQty` when paired) without modifying P3.3.3.
 *
 * NON-PRODUCTION SNAPSHOT & CONCURRENCY LIMITATION:
 * - Without PostgreSQL MVCC `REPEATABLE READ` snapshots and distributed locks,
 *   single-process async mutexes serialize calls per (tenantId, productId) ONLY
 *   within one Node.js process. A rebuild records its exact `sourceMaxSequence`
 *   boundary so subsequent incremental catch-up advances deterministically without
 *   double-counting.
 */

import crypto from 'node:crypto';
import type { ProductId } from '../../../../src/shared/catalogue.ts';
import {
  applyMovementToBalance,
  computeOnHandQuantity,
  DEFAULT_NEGATIVE_STOCK_POLICY,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryTransactionStatus,
  InventoryTransactionType,
  parseInventoryScaledQuantity,
  StockBucket,
  StockMovementDirection,
  validateMovementSemantics,
  validatePositiveMovementQuantity,
  validateStockBalanceRecord,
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
import {
  PROJECTION_NAME,
  PROJECTION_SCHEMA_VERSION,
  type ProcessedMovementMarker,
  type ProjectedStockBalanceRecord,
  type ProjectionRebuildRecord,
  type StockBalanceProjectionRepository,
} from './projectionRepository.ts';
import type { StockLedgerRepository } from './repository.ts';

export interface ProjectionRequestContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly targetTenantId?: TenantId;
}

export interface MovementBalanceEffect {
  readonly productId: ProductId;
  readonly baseUnitId: string;
  readonly bucket: StockBucket;
  readonly direction: StockMovementDirection;
  readonly quantity: bigint;
  /** Signed delta applied to the affected bucket (derived strictly from explicit direction). */
  readonly bucketDelta: bigint;
  /** Signed delta applied to total onHandQty (same as bucketDelta for single-leg effects). */
  readonly onHandDelta: bigint;
}

/**
 * Authoritative deterministic mapping from a posted `StockMovementRecord` to its
 * exact balance bucket effect.
 *
 * Never infers direction from quantity sign; strictly validates explicit
 * `movementType`, `direction`, `bucket`, positive magnitude, and sequence.
 */
export function computeMovementBalanceEffect(
  movement: StockMovementRecord,
  parentTransactionType: InventoryTransactionType,
): MovementBalanceEffect {
  if (movement.sequence === null || !/^\d+$/.test(movement.sequence) || BigInt(movement.sequence) <= 0n) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Posted movement "${movement.id}" is missing a valid positive integer sequence.`,
    );
  }

  const qtyRes = validatePositiveMovementQuantity(movement.quantity, `movement(${movement.id}).quantity`);
  if (!qtyRes.valid) {
    throw new InventoryError(qtyRes.code, qtyRes.message, qtyRes.details);
  }

  const semRes = validateMovementSemantics(
    parentTransactionType,
    movement.movementType,
    movement.direction,
    movement.bucket,
  );
  if (!semRes.valid) {
    throw new InventoryError(semRes.code, semRes.message, semRes.details);
  }

  const signedDelta =
    movement.direction === StockMovementDirection.In ? qtyRes.value : -qtyRes.value;

  return {
    productId: movement.productId,
    baseUnitId: movement.baseUnitId,
    bucket: movement.bucket,
    direction: movement.direction,
    quantity: qtyRes.value,
    bucketDelta: signedDelta,
    onHandDelta: signedDelta,
  };
}

export interface IncrementalApplyResult {
  readonly status: 'applied' | 'duplicate_skipped';
  readonly movementId: StockMovementId;
  readonly balance: ProjectedStockBalanceRecord;
}

export interface CatchUpResult {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly appliedCount: number;
  readonly skippedDuplicateCount: number;
  readonly lastProcessedSequence: string | null;
  readonly balance: ProjectedStockBalanceRecord | null;
}

export interface RebuildResult {
  readonly rebuildRecord: ProjectionRebuildRecord;
  readonly balance: ProjectedStockBalanceRecord | null;
}

export type ReconciliationDiscrepancyCode =
  | 'MISSING_PROJECTION'
  | 'MISSING_MOVEMENTS'
  | 'DUPLICATE_PROCESSING'
  | 'UNEXPECTED_MOVEMENT'
  | 'BUCKET_MISMATCH_AVAILABLE'
  | 'BUCKET_MISMATCH_UNAVAILABLE'
  | 'ON_HAND_MISMATCH'
  | 'INVALID_NEGATIVE_QUANTITY'
  | 'STALE_CHECKPOINT'
  | 'PROJECTION_VERSION_MISMATCH';

export interface ReconciliationDiscrepancy {
  readonly code: ReconciliationDiscrepancyCode;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly message: string;
  readonly expected: string | null;
  readonly actual: string | null;
  /** Exact BigInt difference string (`actual - expected`) when numeric. */
  readonly difference: string | null;
}

export interface ProductReconciliationReport {
  readonly ok: boolean;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly checkedAt: string;
  readonly projectionSchemaVersion: number | null;
  readonly ledgerMovementCount: number;
  readonly ledgerMaxSequence: string | null;
  readonly ledgerAvailableQty: string;
  readonly ledgerUnavailableQty: string;
  readonly ledgerOnHandQty: string;
  readonly projectionMovementCount: number | null;
  readonly projectionLastSequence: string | null;
  readonly projectionAvailableQty: string | null;
  readonly projectionUnavailableQty: string | null;
  readonly projectionOnHandQty: string | null;
  readonly discrepancies: readonly ReconciliationDiscrepancy[];
}

export interface RepairResult {
  readonly reconciliationBefore: ProductReconciliationReport;
  readonly rebuild: RebuildResult;
  readonly reconciliationAfter: ProductReconciliationReport;
}

export interface ProductAvailabilityResult {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly exists: boolean;
  readonly baseUnitId: string | null;
  readonly availableQty: string | null;
  readonly unavailableQty: string | null;
  readonly onHandQty: string | null;
  readonly isZeroBalance: boolean | null;
  readonly requestedQty: string | null;
  readonly hasSufficientAvailability: boolean | null;
  readonly shortfallQty: string | null;
  readonly asOfSequence: string | null;
  readonly projectionSchemaVersion: number | null;
}

export interface StockBalanceProjectionServiceOptions {
  readonly ledgerRepository: StockLedgerRepository;
  readonly projectionRepository: StockBalanceProjectionRepository;
  readonly clock?: () => string;
  readonly generateRebuildId?: () => string;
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

function sortMovementsBySequence(
  movements: readonly StockMovementRecord[],
): readonly StockMovementRecord[] {
  return [...movements].sort((a, b) => {
    const sa = a.sequence ? BigInt(a.sequence) : 0n;
    const sb = b.sequence ? BigInt(b.sequence) : 0n;
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });
}

function validateAvailabilityTransferNetZero(
  tx: StockTransactionRecord,
  txMovements: readonly StockMovementRecord[],
): void {
  if (tx.transactionType !== InventoryTransactionType.AvailabilityTransfer) {
    return;
  }
  if (txMovements.length !== 2) {
    throw new InventoryError(
      InventoryErrorCode.InvalidMovementSemantics,
      `Availability transfer "${tx.id}" must have exactly 2 paired legs.`,
    );
  }
  const [a, b] = txMovements;
  if (a.productId !== b.productId || a.baseUnitId !== b.baseUnitId) {
    throw new InventoryError(
      InventoryErrorCode.BaseUnitMismatch,
      `Availability transfer "${tx.id}" legs must share productId and baseUnitId.`,
    );
  }
  if (a.direction === b.direction || a.bucket === b.bucket || BigInt(a.quantity) !== BigInt(b.quantity)) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Availability transfer "${tx.id}" legs must be opposite directions across distinct buckets with equal magnitude (net onHand delta = 0).`,
    );
  }
}

export class StockBalanceProjectionService {
  private readonly ledgerRepository: StockLedgerRepository;
  private readonly projectionRepository: StockBalanceProjectionRepository;
  private readonly clock: () => string;
  private readonly generateRebuildId: () => string;

  constructor(options: StockBalanceProjectionServiceOptions) {
    this.ledgerRepository = options.ledgerRepository;
    this.projectionRepository = options.projectionRepository;
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.generateRebuildId =
      options.generateRebuildId ?? (() => `reb-${crypto.randomUUID()}`);
  }

  private authorize(
    ctx: ProjectionRequestContext,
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

  private async verifyPostedParentTransaction(
    tenantId: TenantId,
    movement: StockMovementRecord,
  ): Promise<StockTransactionRecord> {
    if (movement.tenantId !== tenantId) {
      throw new InventoryError(
        InventoryErrorCode.TenantMismatch,
        'Movement tenantId does not match authorized tenant.',
      );
    }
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
    return tx;
  }

  /**
   * Apply a single posted ledger movement incrementally and idempotently.
   * Rejects draft/unposted/failed movements, duplicates return `duplicate_skipped`,
   * and out-of-order sequences fail closed so checkpoints never skip missing entries.
   */
  async processPostedMovement(
    ctx: ProjectionRequestContext,
    movement: StockMovementRecord,
  ): Promise<IncrementalApplyResult> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.WRITE, true);
    const parentTx = await this.verifyPostedParentTransaction(auth.tenantId, movement);
    const effect = computeMovementBalanceEffect(movement, parentTx.transactionType);

    return this.projectionRepository.runInProjectionTransaction(
      auth.tenantId,
      effect.productId,
      async (session) => {
        const current = await session.getBalance(auth.tenantId, effect.productId);
        if (current && current.projectionSchemaVersion !== PROJECTION_SCHEMA_VERSION) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Incompatible projection schema version ${current.projectionSchemaVersion} (expected ${PROJECTION_SCHEMA_VERSION}).`,
          );
        }

        // Idempotent duplicate check scoped by (tenantId, projectionName, movementId).
        const alreadyProcessed = await session.hasProcessedMovement(
          auth.tenantId,
          effect.productId,
          movement.id,
        );
        if (alreadyProcessed) {
          if (!current) {
            throw new InventoryError(
              InventoryErrorCode.InvariantViolation,
              `Processed movement marker exists for "${movement.id}" without balance record.`,
            );
          }
          return { status: 'duplicate_skipped', movementId: movement.id, balance: current };
        }

        if (current && current.baseUnitId !== effect.baseUnitId) {
          throw new InventoryError(
            InventoryErrorCode.BaseUnitMismatch,
            'Movement baseUnitId does not match projected product baseUnitId.',
          );
        }

        // Strict sequence ordering: do not silently skip ahead or apply stale lower sequence.
        const movementSeq = BigInt(movement.sequence!);
        const currentSeq = current?.lastProcessedSequence
          ? BigInt(current.lastProcessedSequence)
          : 0n;
        if (movementSeq <= currentSeq) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Out-of-order movement sequence ${movement.sequence} <= checkpoint ${currentSeq.toString()}.`,
          );
        }
        if (movementSeq !== currentSeq + 1n) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Sequence gap detected: expected ${(currentSeq + 1n).toString()}, received ${movement.sequence}.`,
          );
        }

        const availBefore = current ? asScaledQuantity(BigInt(current.availableQty)) : asScaledQuantity(0n);
        const unavailBefore = current ? asScaledQuantity(BigInt(current.unavailableQty)) : asScaledQuantity(0n);

        const applied = applyMovementToBalance({
          availableQty: availBefore,
          unavailableQty: unavailBefore,
          bucket: effect.bucket,
          direction: effect.direction,
          quantity: asScaledQuantity(effect.quantity),
          negativeStockPolicy: DEFAULT_NEGATIVE_STOCK_POLICY,
        });
        if (!applied.valid) {
          throw new InventoryError(applied.code, applied.message, applied.details);
        }

        const now = this.clock();
        const isOpening = parentTx.transactionType === InventoryTransactionType.OpeningStock;
        const nextBalance: ProjectedStockBalanceRecord = {
          tenantId: auth.tenantId,
          productId: effect.productId,
          baseUnitId: effect.baseUnitId as ProjectedStockBalanceRecord['baseUnitId'],
          availableQty: serializeScaledQuantity(applied.value.availableAfter),
          unavailableQty: serializeScaledQuantity(applied.value.unavailableAfter),
          onHandQty: serializeScaledQuantity(applied.value.onHandAfter),
          openingStockPosted: current ? current.openingStockPosted || isOpening : isOpening,
          openingStockTransactionId: isOpening
            ? parentTx.id
            : (current?.openingStockTransactionId ?? null),
          lastLedgerSequence: movement.sequence,
          lastTransactionId: parentTx.id,
          version: current ? current.version + 1 : 1,
          updatedAt: now,
          updatedBy: auth.actorId,
          projectionName: PROJECTION_NAME,
          projectionSchemaVersion: PROJECTION_SCHEMA_VERSION,
          lastProcessedMovementId: movement.id,
          lastProcessedSequence: movement.sequence,
          processedMovementCount: current ? current.processedMovementCount + 1 : 1,
          lastRebuildId: current?.lastRebuildId ?? null,
          lastRebuildSourceMaxSequence: current?.lastRebuildSourceMaxSequence ?? null,
          lastRepairReason: current?.lastRepairReason ?? null,
        };

        const checkRes = validateStockBalanceRecord(nextBalance, auth.tenantId);
        if (!checkRes.valid) {
          throw new InventoryError(checkRes.code, checkRes.message, checkRes.details);
        }

        const marker: ProcessedMovementMarker = {
          tenantId: auth.tenantId,
          projectionName: PROJECTION_NAME,
          productId: effect.productId,
          movementId: movement.id,
          transactionId: parentTx.id,
          sequence: movement.sequence!,
          processedAt: now,
        };

        await session.commitIncremental({
          balance: nextBalance,
          processedMarkers: [marker],
        });

        return { status: 'applied', movementId: movement.id, balance: nextBalance };
      },
    );
  }

  /**
   * Incrementally advance a product's projection from the authoritative ledger,
   * optionally bounded by `upToSequence`. Safely skips already-processed movements.
   */
  async catchUpProductFromLedger(
    ctx: ProjectionRequestContext,
    productId: ProductId,
    options: { readonly upToSequence?: bigint } = {},
  ): Promise<CatchUpResult> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.WRITE, true);
    if (!productId || typeof productId !== 'string') {
      throw new InventoryError(InventoryErrorCode.ValidationError, 'productId is required.');
    }

    const allMovements = sortMovementsBySequence(
      await this.ledgerRepository.getPostedMovementsByProduct(auth.tenantId, productId),
    );
    const bounded =
      options.upToSequence !== undefined
        ? allMovements.filter((m) => m.sequence !== null && BigInt(m.sequence) <= options.upToSequence!)
        : allMovements;

    let appliedCount = 0;
    let skippedDuplicateCount = 0;
    let lastBalance: ProjectedStockBalanceRecord | null =
      await this.projectionRepository.getBalance(auth.tenantId, productId);

    for (const mv of bounded) {
      const res = await this.processPostedMovement(ctx, mv);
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
      appliedCount,
      skippedDuplicateCount,
      lastProcessedSequence: lastBalance?.lastProcessedSequence ?? null,
      balance: lastBalance,
    };
  }

  /**
   * Deterministically rebuild a product's projection from a clean zero state
   * using ONLY committed posted ledger movements (never mutating the ledger).
   */
  async rebuildProductBalance(
    ctx: ProjectionRequestContext,
    productId: ProductId,
    options: {
      readonly upToSequence?: bigint;
      readonly repairedFromDiscrepancies?: readonly string[];
      readonly repairReason?: string | null;
    } = {},
  ): Promise<RebuildResult> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.ADJUST, true);
    if (!productId || typeof productId !== 'string') {
      throw new InventoryError(InventoryErrorCode.ValidationError, 'productId is required.');
    }

    const rawMovements = sortMovementsBySequence(
      await this.ledgerRepository.getPostedMovementsByProduct(auth.tenantId, productId),
    );
    const bounded =
      options.upToSequence !== undefined
        ? rawMovements.filter(
            (m) => m.sequence !== null && BigInt(m.sequence) <= options.upToSequence!,
          )
        : rawMovements;

    // Cache parent transactions for posted verification and paired transfer checks.
    const txCache = new Map<string, StockTransactionRecord>();
    const txMovementsMap = new Map<string, StockMovementRecord[]>();
    for (const mv of bounded) {
      if (!txCache.has(mv.transactionId)) {
        const tx = await this.verifyPostedParentTransaction(auth.tenantId, mv);
        txCache.set(mv.transactionId, tx);
      }
      const list = txMovementsMap.get(mv.transactionId) ?? [];
      list.push(mv);
      txMovementsMap.set(mv.transactionId, list);
    }
    for (const [txId, txMvs] of txMovementsMap.entries()) {
      const tx = txCache.get(txId)!;
      if (tx.transactionType === InventoryTransactionType.AvailabilityTransfer) {
        if (txMvs.length !== 2) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Rebuild boundary excludes one leg of paired availability transfer "${tx.id}"; refusing partial transfer.`,
          );
        }
        const fullTxMvs = await this.ledgerRepository.getPostedMovementsByTransactionId(
          auth.tenantId,
          tx.id,
        );
        validateAvailabilityTransferNetZero(tx, fullTxMvs.length >= txMvs.length ? fullTxMvs : txMvs);
      }
    }

    return this.projectionRepository.runInProjectionTransaction(
      auth.tenantId,
      productId,
      async (session) => {
        const prev = await session.getBalance(auth.tenantId, productId);
        const now = this.clock();
        const rebuildId = this.generateRebuildId();

        if (bounded.length === 0) {
          const rebuildRecord: ProjectionRebuildRecord = {
            rebuildId,
            tenantId: auth.tenantId,
            productId,
            projectionName: PROJECTION_NAME,
            projectionSchemaVersion: PROJECTION_SCHEMA_VERSION,
            sourceMaxSequence: null,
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
        let baseUnitId: string | null = null;
        let openingPosted = false;
        let openingTxId: StockTransactionRecord['id'] | null = null;
        let lastMv: StockMovementRecord | null = null;
        let lastTx: StockTransactionRecord | null = null;
        const markers: ProcessedMovementMarker[] = [];

        for (const mv of bounded) {
          const tx = txCache.get(mv.transactionId)!;
          const effect = computeMovementBalanceEffect(mv, tx.transactionType);

          if (baseUnitId === null) {
            baseUnitId = effect.baseUnitId;
          } else if (baseUnitId !== effect.baseUnitId) {
            throw new InventoryError(
              InventoryErrorCode.BaseUnitMismatch,
              `Ledger history contains conflicting baseUnitId for product "${productId}".`,
            );
          }

          const applied = applyMovementToBalance({
            availableQty: available,
            unavailableQty: unavailable,
            bucket: effect.bucket,
            direction: effect.direction,
            quantity: asScaledQuantity(effect.quantity),
            negativeStockPolicy: DEFAULT_NEGATIVE_STOCK_POLICY,
          });
          if (!applied.valid) {
            throw new InventoryError(applied.code, applied.message, applied.details);
          }

          available = applied.value.availableAfter;
          unavailable = applied.value.unavailableAfter;
          if (tx.transactionType === InventoryTransactionType.OpeningStock) {
            openingPosted = true;
            openingTxId = tx.id;
          }
          lastMv = mv;
          lastTx = tx;

          markers.push({
            tenantId: auth.tenantId,
            projectionName: PROJECTION_NAME,
            productId,
            movementId: mv.id,
            transactionId: tx.id,
            sequence: mv.sequence!,
            processedAt: now,
          });
        }

        const onHandRes = computeOnHandQuantity(available, unavailable);
        if (!onHandRes.valid) {
          throw new InventoryError(onHandRes.code, onHandRes.message, onHandRes.details);
        }

        const rebuiltBalance: ProjectedStockBalanceRecord = {
          tenantId: auth.tenantId,
          productId,
          baseUnitId: baseUnitId as ProjectedStockBalanceRecord['baseUnitId'],
          availableQty: serializeScaledQuantity(available),
          unavailableQty: serializeScaledQuantity(unavailable),
          onHandQty: serializeScaledQuantity(onHandRes.value),
          openingStockPosted: openingPosted,
          openingStockTransactionId: openingTxId,
          lastLedgerSequence: lastMv!.sequence,
          lastTransactionId: lastTx!.id,
          version: prev ? prev.version + 1 : 1,
          updatedAt: now,
          updatedBy: auth.actorId,
          projectionName: PROJECTION_NAME,
          projectionSchemaVersion: PROJECTION_SCHEMA_VERSION,
          lastProcessedMovementId: lastMv!.id,
          lastProcessedSequence: lastMv!.sequence,
          processedMovementCount: markers.length,
          lastRebuildId: rebuildId,
          lastRebuildSourceMaxSequence: lastMv!.sequence,
          lastRepairReason: options.repairReason ?? null,
        };

        const checkRes = validateStockBalanceRecord(rebuiltBalance, auth.tenantId);
        if (!checkRes.valid) {
          throw new InventoryError(checkRes.code, checkRes.message, checkRes.details);
        }

        const rebuildRecord: ProjectionRebuildRecord = {
          rebuildId,
          tenantId: auth.tenantId,
          productId,
          projectionName: PROJECTION_NAME,
          projectionSchemaVersion: PROJECTION_SCHEMA_VERSION,
          sourceMaxSequence: lastMv!.sequence,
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
   * Read-only reconciliation comparing independently computed ledger totals
   * against stored projection state, checkpoint, version, and processed markers.
   * NEVER mutates the ledger or projection.
   */
  async reconcileProductBalance(
    ctx: ProjectionRequestContext,
    productId: ProductId,
  ): Promise<ProductReconciliationReport> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    const checkedAt = this.clock();

    const ledgerMovements = sortMovementsBySequence(
      await this.ledgerRepository.getPostedMovementsByProduct(auth.tenantId, productId),
    );
    const stored = await this.projectionRepository.getBalance(auth.tenantId, productId);
    const markerIds = await this.projectionRepository.getProcessedMovementIds(
      auth.tenantId,
      productId,
    );

    const discrepancies: ReconciliationDiscrepancy[] = [];
    let ledgerAvail = 0n;
    let ledgerUnavail = 0n;
    let ledgerMaxSeq: string | null = null;
    const ledgerIdSet = new Set<StockMovementId>();

    for (const mv of ledgerMovements) {
      const tx = await this.verifyPostedParentTransaction(auth.tenantId, mv);
      const effect = computeMovementBalanceEffect(mv, tx.transactionType);
      ledgerIdSet.add(mv.id);
      if (effect.bucket === StockBucket.Available) {
        ledgerAvail += effect.bucketDelta;
      } else {
        ledgerUnavail += effect.bucketDelta;
      }
      ledgerMaxSeq = mv.sequence;
    }
    const ledgerOnHand = ledgerAvail + ledgerUnavail;

    // Duplicate & missing/unexpected marker analysis
    const markerCounts = new Map<StockMovementId, number>();
    for (const id of markerIds) {
      markerCounts.set(id, (markerCounts.get(id) ?? 0) + 1);
    }
    for (const [mvId, count] of markerCounts.entries()) {
      if (count > 1) {
        discrepancies.push({
          code: 'DUPLICATE_PROCESSING',
          tenantId: auth.tenantId,
          productId,
          message: `Movement "${mvId}" was recorded ${count} times in projection markers.`,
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
          message: `Projection processed movement "${mvId}" which is absent from posted ledger.`,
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
        message: `${missingIds.length} posted ledger movement(s) missing from projection: ${missingIds.join(', ')}.`,
        expected: String(ledgerIdSet.size),
        actual: String(ledgerIdSet.size - missingIds.length),
        difference: String(-missingIds.length),
      });
    }

    if (!stored) {
      if (ledgerMovements.length > 0) {
        discrepancies.push({
          code: 'MISSING_PROJECTION',
          tenantId: auth.tenantId,
          productId,
          message: `Posted ledger has ${ledgerMovements.length} movement(s) but no projection record exists.`,
          expected: ledgerOnHand.toString(),
          actual: null,
          difference: null,
        });
      }
      return {
        ok: discrepancies.length === 0,
        tenantId: auth.tenantId,
        productId,
        checkedAt,
        projectionSchemaVersion: null,
        ledgerMovementCount: ledgerMovements.length,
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

    if (stored.projectionSchemaVersion !== PROJECTION_SCHEMA_VERSION) {
      discrepancies.push({
        code: 'PROJECTION_VERSION_MISMATCH',
        tenantId: auth.tenantId,
        productId,
        message: `Projection schema version ${stored.projectionSchemaVersion} does not match expected ${PROJECTION_SCHEMA_VERSION}.`,
        expected: String(PROJECTION_SCHEMA_VERSION),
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
        message: `Projection availableQty is negative (${stored.availableQty}).`,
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
        message: `Projection unavailableQty is negative (${stored.unavailableQty}).`,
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
        message: 'Projected availableQty does not match ledger-derived availableQty.',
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
        message: 'Projected unavailableQty does not match ledger-derived unavailableQty.',
        expected: ledgerUnavail.toString(),
        actual: unavailParsed.value.toString(),
        difference: (unavailParsed.value - ledgerUnavail).toString(),
      });
    }
    if (
      onHandParsed.valid &&
      ((availParsed.valid && unavailParsed.valid && onHandParsed.value !== availParsed.value + unavailParsed.value) ||
        onHandParsed.value !== ledgerOnHand)
    ) {
      discrepancies.push({
        code: 'ON_HAND_MISMATCH',
        tenantId: auth.tenantId,
        productId,
        message: 'Projected onHandQty violates onHandQty = availableQty + unavailableQty or differs from ledger.',
        expected: ledgerOnHand.toString(),
        actual: onHandParsed.value.toString(),
        difference: (onHandParsed.value - ledgerOnHand).toString(),
      });
    }

    if (stored.lastProcessedSequence !== ledgerMaxSeq) {
      discrepancies.push({
        code: 'STALE_CHECKPOINT',
        tenantId: auth.tenantId,
        productId,
        message: 'Projection checkpoint sequence does not match latest posted ledger sequence.',
        expected: ledgerMaxSeq,
        actual: stored.lastProcessedSequence,
        difference:
          ledgerMaxSeq !== null && stored.lastProcessedSequence !== null
            ? (BigInt(stored.lastProcessedSequence) - BigInt(ledgerMaxSeq)).toString()
            : null,
      });
    }

    return {
      ok: discrepancies.length === 0,
      tenantId: auth.tenantId,
      productId,
      checkedAt,
      projectionSchemaVersion: stored.projectionSchemaVersion,
      ledgerMovementCount: ledgerMovements.length,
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
   * Explicitly controlled, auditable repair operation.
   * Reconciles first, records detected discrepancies, then rebuilds cleanly from
   * the authoritative ledger. Never modifies ledger history.
   */
  async repairProductBalance(
    ctx: ProjectionRequestContext,
    productId: ProductId,
    reason: string,
  ): Promise<RepairResult> {
    this.authorize(ctx, INVENTORY_PERMISSIONS.ADJUST, true);
    if (typeof reason !== 'string' || reason.trim().length === 0) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Explicit repair reason is required.',
      );
    }

    const before = await this.reconcileProductBalance(ctx, productId);
    const rebuild = await this.rebuildProductBalance(ctx, productId, {
      repairedFromDiscrepancies: before.discrepancies.map((d) => d.code),
      repairReason: reason.trim(),
    });
    const after = await this.reconcileProductBalance(ctx, productId);
    return { reconciliationBefore: before, rebuild, reconciliationAfter: after };
  }

  // ---------------------------------------------------------------------------
  // Read-Only Availability Queries (no fabricated defaults, no reservations)
  // ---------------------------------------------------------------------------

  async getProductBalance(
    ctx: ProjectionRequestContext,
    productId: ProductId,
  ): Promise<ProjectedStockBalanceRecord | null> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    if (!productId || typeof productId !== 'string') {
      throw new InventoryError(InventoryErrorCode.ValidationError, 'productId is required.');
    }
    return this.projectionRepository.getBalance(auth.tenantId, productId);
  }

  async getProductAvailability(
    ctx: ProjectionRequestContext,
    productId: ProductId,
    requestedQtyScaled?: string,
  ): Promise<ProductAvailabilityResult> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    if (!productId || typeof productId !== 'string') {
      throw new InventoryError(InventoryErrorCode.ValidationError, 'productId is required.');
    }

    let requestedBigInt: bigint | null = null;
    if (requestedQtyScaled !== undefined) {
      const parsed = validatePositiveMovementQuantity(requestedQtyScaled, 'requestedQty');
      if (!parsed.valid) {
        throw new InventoryError(parsed.code, parsed.message, parsed.details);
      }
      requestedBigInt = parsed.value;
    }

    const balance = await this.projectionRepository.getBalance(auth.tenantId, productId);
    if (!balance) {
      return {
        tenantId: auth.tenantId,
        productId,
        exists: false,
        baseUnitId: null,
        availableQty: null,
        unavailableQty: null,
        onHandQty: null,
        isZeroBalance: null,
        requestedQty: requestedQtyScaled ?? null,
        hasSufficientAvailability: null,
        shortfallQty: null,
        asOfSequence: null,
        projectionSchemaVersion: null,
      };
    }

    const avail = BigInt(balance.availableQty);
    const onHand = BigInt(balance.onHandQty);
    const sufficient = requestedBigInt !== null ? avail >= requestedBigInt : null;
    const shortfall =
      requestedBigInt !== null && avail < requestedBigInt
        ? (requestedBigInt - avail).toString()
        : requestedBigInt !== null
          ? '0'
          : null;

    return {
      tenantId: auth.tenantId,
      productId,
      exists: true,
      baseUnitId: balance.baseUnitId,
      availableQty: balance.availableQty,
      unavailableQty: balance.unavailableQty,
      onHandQty: balance.onHandQty,
      isZeroBalance: onHand === 0n,
      requestedQty: requestedQtyScaled ?? null,
      hasSufficientAvailability: sufficient,
      shortfallQty: shortfall,
      asOfSequence: balance.lastProcessedSequence,
      projectionSchemaVersion: balance.projectionSchemaVersion,
    };
  }
}
