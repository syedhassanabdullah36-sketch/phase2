/**
 * Deterministic, tenant-scoped Immutable Stock Ledger & Transactional Posting
 * Engine for DISTROVA Phase 2 (P3.3.3).
 *
 * STRICT SCOPE BOUNDARIES:
 * - Single authoritative posting boundary for:
 *     Receipt, Issue, Adjustment (in/out), Opening Stock (explicit opt-in
 *     lifecycle policy), and Full Exact Reversal.
 * - Explicit lifecycle progression: Draft -> Validated -> Posted.
 *   Draft and failed transactions NEVER enter the posted ledger.
 * - Reuses P3.3.2 contracts/validators verbatim without duplicating quantity,
 *   rounding, or authorization logic.
 * - Authorization stays cleanly separated via `evaluateGovernanceGuard`; AI
 *   actors are strictly blocked from ALL authoritative stock mutations.
 * - No independent StockBalanceRecord projection store (P3.3.4 owns balances).
 *   Bucket totals required for non-negative enforcement are derived strictly
 *   from committed immutable ledger movements inside the locked transaction.
 * - Explicitly excludes: availability_transfer, multi-warehouse, reservations,
 *   batch/FEFO, expiry, valuation/COGS, intelligence, HTTP routes, and UI.
 *
 * NOTE ON EVENT PUBLICATION:
 * - Optional post-commit emission to the in-process `DomainEventBus` is
 *   explicitly NON-TRANSACTIONAL / NON-DURABLE. A failure after ledger commit
 *   does NOT roll back the posted transaction and is returned via
 *   `eventPublishError` for transparent observability. Production systems MUST
 *   use a PostgreSQL transactional outbox inside the same ACID transaction.
 */

import crypto from 'node:crypto';
import {
  ProductLifecycleStatus,
  validateIdentifier,
  type ProductId,
} from '../../../../src/shared/catalogue.ts';
import { DomainId } from '../../../../src/shared/constants.ts';
import type { DomainEventEnvelope } from '../../../../src/shared/events.ts';
import {
  applyMovementToBalance,
  asInventoryPostingId,
  asInventoryTransactionId,
  asStockMovementId,
  buildInventoryIdempotencyKey,
  buildOpeningStockScopeKey,
  DEFAULT_NEGATIVE_STOCK_POLICY,
  INVENTORY_EVENT_TYPES,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  NegativeStockPolicy,
  reconcileBalanceFromMovements,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  validateMovementRecord,
  validateMovementWarehouseAttribution,
  validateOpeningStockEligibility,
  validatePackagingSnapshotForMovement,
  validatePositiveMovementQuantity,
  validateReversalRequest,
  validateTransactionRecord,
  validateTransactionWithMovements,
  validateTrustedProductBaseUnit,
  resolveMovementWarehouseAttribution,
  type InventoryEventType,
  type InventoryPostingId,
  type InventoryTransactionId,
  type MovementPackagingTrace,
  type MovementWarehouseAttribution,
  type StockMovementId,
  type StockMovementRecord,
  type StockTransactionRecord,
  type TrustedProductBaseUnitRef,
} from '../../../../src/shared/inventory.ts';
import { asScaledQuantity, serializeScaledQuantity } from '../../../../src/shared/quantity.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  BatchLifecycleStatus,
  validateBatchIdentifierStrict,
  validateBatchLinkedMovementCompat,
  type BatchId,
  type BatchLinkedMovementRef,
  type ProductBatchPolicy,
  type ProductBatchRecord,
} from '../../../../src/shared/batchInventory.ts';
import type { DomainEventBus } from '../../../events/eventBus.ts';
import type { ProductRepository } from '../catalogue/repository.ts';
import type { ProductBatchRepository } from './batchRepository.ts';
import type {
  LedgerLockKey,
  LedgerMovementFilter,
  LedgerPagedResult,
  LedgerTransactionFilter,
  StockLedgerRepository,
} from './repository.ts';

export type PostingLifecycleStage = 'draft' | 'validated' | 'posted';

export interface LedgerRequestContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly targetTenantId?: TenantId;
  readonly idempotencyKey?: string;
  readonly correlationId?: string;
  readonly occurredAt?: string;
}

export interface BatchLegAllocationInput {
  readonly batchId: BatchId;
  /** Strictly positive scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantity: string;
}

export interface LedgerMovementLineInput {
  readonly productId: ProductId;
  readonly baseUnitId: string;
  /** Strictly positive scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantity: string;
  readonly bucket?: StockBucket;
  readonly packagingTrace?: MovementPackagingTrace | null;
  /** Optional batch allocations whose exact BigInt sum must equal `quantity`. */
  readonly batchAllocations?: readonly BatchLegAllocationInput[];
  /**
   * Optional future-facing warehouse attribution (P3.6.4).
   * Attributed stock posting is currently disabled (`WAREHOUSE_POSTING_DISABLED`).
   */
  readonly warehouseAttribution?: MovementWarehouseAttribution;
}

export interface LedgerAdjustmentLineInput extends LedgerMovementLineInput {
  readonly direction: StockMovementDirection;
}

export interface PostReceiptInput {
  readonly referenceType?: InventoryReferenceType;
  readonly referenceId?: string | null;
  readonly reason?: string | null;
  readonly lines: readonly LedgerMovementLineInput[];
}

export interface PostIssueInput {
  readonly referenceType?: InventoryReferenceType;
  readonly referenceId?: string | null;
  readonly reason?: string | null;
  readonly lines: readonly LedgerMovementLineInput[];
}

export interface PostAdjustmentInput {
  readonly referenceType?: InventoryReferenceType;
  readonly referenceId?: string | null;
  readonly reason: string;
  readonly lines: readonly LedgerAdjustmentLineInput[];
}

export interface PostOpeningStockInput {
  readonly referenceId?: string | null;
  readonly reason: string;
  readonly lines: readonly LedgerMovementLineInput[];
}

export interface PostReversalInput {
  readonly originalTransactionId: InventoryTransactionId;
  readonly reason: string;
  readonly referenceId?: string | null;
  /** Optional explicit warehouse attribution; must match original movement exactly (P3.6.4). */
  readonly warehouseAttribution?: MovementWarehouseAttribution;
}

export interface LedgerPostingResult {
  readonly lifecycleStage: 'posted';
  readonly replayed: boolean;
  readonly transaction: StockTransactionRecord;
  readonly movements: readonly StockMovementRecord[];
  /** Batch-linked movement legs committed atomically with parent movements (empty for unbatched posts). */
  readonly batchLegs?: readonly BatchLinkedMovementRef[];
  readonly eventPublishError: string | null;
}

export interface DerivedProductBucketTotals {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
  readonly movementCount: number;
  readonly ok: boolean;
  readonly discrepancies: readonly string[];
}

/**
 * Resolves a trusted product -> baseUnitId binding without mutating P3.1
 * `ProductRecord`. Returns `null` when unresolved (service fails closed with
 * `BASE_UNIT_UNRESOLVED`).
 */
export interface LedgerBaseUnitResolver {
  resolveProductBaseUnit(
    tenantId: TenantId,
    productId: ProductId,
    requestedBaseUnitId: string,
    transactionType: InventoryTransactionType,
  ): Promise<TrustedProductBaseUnitRef | null>;
}

/**
 * Explicit policy configuration preserving unresolved P3.3.1 business decisions
 * as fail-closed defaults rather than inventing hidden rules.
 */
export interface StockLedgerPolicy {
  /**
   * Unresolved P3.3.1 decision #3: opening stock eligibility (`draft`+`active`
   * vs `active`-only). Defaults to `[]` (fail-closed: blocked until explicitly
   * configured).
   */
  readonly openingStockAllowedStatuses?: readonly ProductLifecycleStatus[];
  /**
   * Unresolved P3.3.1 decision #1: whether `issue` is permitted for
   * `discontinued` products. Defaults to `false` (strictly `active` only).
   */
  readonly allowDiscontinuedIssues?: boolean;
}

/**
 * Optional resolver declaring whether a product requires batch tracking.
 * When `batchTrackingEnabled` is `true`, unbatched lines fail closed.
 */
export interface LedgerBatchPolicyResolver {
  resolveBatchPolicy(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<Pick<ProductBatchPolicy, 'batchTrackingEnabled' | 'expiryTrackingRequired'> | null>;
}

export interface StockLedgerServiceOptions {
  readonly repository: StockLedgerRepository;
  readonly baseUnitResolver: LedgerBaseUnitResolver;
  readonly productRepository?: Pick<ProductRepository, 'getById'>;
  readonly batchRepository?: ProductBatchRepository;
  readonly batchPolicyResolver?: LedgerBatchPolicyResolver;
  readonly eventBus?: DomainEventBus;
  readonly policy?: StockLedgerPolicy;
  readonly clock?: () => string;
  readonly generateTransactionId?: () => InventoryTransactionId;
  readonly generateMovementId?: () => StockMovementId;
  readonly generatePostingId?: () => InventoryPostingId;
  readonly onLifecycleStage?: (stage: PostingLifecycleStage, transactionId: InventoryTransactionId) => void;
}

interface VerifiedAuth {
  readonly tenantId: TenantId;
  readonly actorId: string;
  readonly correlationId: string;
  readonly idempotencyKey: string | null;
  readonly occurredAt: string;
}

interface PlannedLeg {
  readonly lineIndex: number;
  readonly productId: ProductId;
  readonly baseUnitId: string;
  readonly movementType: StockMovementType;
  readonly direction: StockMovementDirection;
  readonly bucket: StockBucket;
  readonly quantity: string;
  readonly packagingTrace: MovementPackagingTrace | null;
  readonly batchAllocations?: readonly BatchLegAllocationInput[];
  readonly warehouseAttribution?: MovementWarehouseAttribution;
}

interface VerifiedBatchAllocation {
  readonly batch: ProductBatchRecord;
  readonly batchId: BatchId;
  readonly quantity: string;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalizeValue(v);
      }
    }
    return out;
  }
  return value;
}

function hashCanonicalPayload(
  tenantId: TenantId,
  operation: string,
  payload: unknown,
): string {
  const canonical = JSON.stringify(canonicalizeValue({ tenantId, operation, payload }));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function safeValidateId(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `${fieldName} must be a non-empty identifier without surrounding whitespace.`,
    );
  }
  try {
    return validateIdentifier(raw, fieldName);
  } catch {
    throw new InventoryError(InventoryErrorCode.ValidationError, `Invalid ${fieldName} format.`);
  }
}

function isNonEmptyPrincipal(principal: AuthPrincipal | null | undefined): principal is AuthPrincipal {
  return Boolean(
    principal &&
      typeof principal.actorId === 'string' &&
      principal.actorId.trim().length > 0 &&
      typeof principal.tenantId === 'string' &&
      principal.tenantId.trim().length > 0 &&
      Array.isArray(principal.permissions),
  );
}

function deriveBucketTotals(
  movements: readonly StockMovementRecord[],
): Map<string, { available: bigint; unavailable: bigint }> {
  const byProduct = new Map<string, { available: bigint; unavailable: bigint }>();
  const ordered = [...movements].sort((a, b) => {
    const sa = a.sequence ? BigInt(a.sequence) : 0n;
    const sb = b.sequence ? BigInt(b.sequence) : 0n;
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });

  for (const mv of ordered) {
    let totals = byProduct.get(mv.productId);
    if (!totals) {
      totals = { available: 0n, unavailable: 0n };
      byProduct.set(mv.productId, totals);
    }
    const qty = BigInt(mv.quantity);
    if (mv.bucket === StockBucket.Available) {
      totals.available += mv.direction === StockMovementDirection.In ? qty : -qty;
    } else {
      totals.unavailable += mv.direction === StockMovementDirection.In ? qty : -qty;
    }
  }
  return byProduct;
}

function deriveBatchBucketTotals(
  batchLegs: readonly BatchLinkedMovementRef[],
): Map<string, { available: bigint; unavailable: bigint }> {
  const byBatch = new Map<string, { available: bigint; unavailable: bigint }>();
  for (const leg of batchLegs) {
    let totals = byBatch.get(leg.batchId);
    if (!totals) {
      totals = { available: 0n, unavailable: 0n };
      byBatch.set(leg.batchId, totals);
    }
    const qty = BigInt(leg.quantity);
    if (leg.bucket === StockBucket.Available) {
      totals.available += leg.direction === StockMovementDirection.In ? qty : -qty;
    } else {
      totals.unavailable += leg.direction === StockMovementDirection.In ? qty : -qty;
    }
  }
  return byBatch;
}

export class StockLedgerService {
  private readonly repository: StockLedgerRepository;
  private readonly baseUnitResolver: LedgerBaseUnitResolver;
  private readonly productRepository?: Pick<ProductRepository, 'getById'>;
  private readonly batchRepository?: ProductBatchRepository;
  private readonly batchPolicyResolver?: LedgerBatchPolicyResolver;
  private readonly eventBus?: DomainEventBus;
  private readonly openingStockAllowedStatuses: readonly ProductLifecycleStatus[];
  private readonly allowDiscontinuedIssues: boolean;
  private readonly clock: () => string;
  private readonly generateTransactionId: () => InventoryTransactionId;
  private readonly generateMovementId: () => StockMovementId;
  private readonly generatePostingId: () => InventoryPostingId;
  private readonly onLifecycleStage?: (
    stage: PostingLifecycleStage,
    transactionId: InventoryTransactionId,
  ) => void;

  constructor(options: StockLedgerServiceOptions) {
    this.repository = options.repository;
    this.baseUnitResolver = options.baseUnitResolver;
    this.productRepository = options.productRepository;
    this.batchRepository = options.batchRepository;
    this.batchPolicyResolver = options.batchPolicyResolver;
    this.eventBus = options.eventBus;
    // Fail-closed defaults preserving unresolved P3.3.1 business decisions.
    this.openingStockAllowedStatuses = options.policy?.openingStockAllowedStatuses ?? [];
    this.allowDiscontinuedIssues = options.policy?.allowDiscontinuedIssues ?? false;
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.generateTransactionId =
      options.generateTransactionId ??
      (() => asInventoryTransactionId(`itx-${crypto.randomUUID()}`));
    this.generateMovementId =
      options.generateMovementId ?? (() => asStockMovementId(`smv-${crypto.randomUUID()}`));
    this.generatePostingId =
      options.generatePostingId ?? (() => asInventoryPostingId(`ipost-${crypto.randomUUID()}`));
    this.onLifecycleStage = options.onLifecycleStage;
  }

  private authorize(
    ctx: LedgerRequestContext,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ): VerifiedAuth {
    if (!isNonEmptyPrincipal(ctx.principal)) {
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

    const tenantId = safeValidateId(ctx.principal.tenantId, 'tenantId');
    const actorId = safeValidateId(ctx.principal.actorId, 'actorId');
    const correlationId = ctx.correlationId
      ? safeValidateId(ctx.correlationId, 'correlationId')
      : `corr-${crypto.randomUUID()}`;
    const idempotencyKey = isStateMutating
      ? safeValidateId(ctx.idempotencyKey, 'idempotencyKey')
      : null;
    const occurredAt = ctx.occurredAt ?? this.clock();

    return { tenantId, actorId, correlationId, idempotencyKey, occurredAt };
  }

  private async verifyProductMaster(
    tenantId: TenantId,
    productId: ProductId,
    txType: InventoryTransactionType,
  ): Promise<ProductLifecycleStatus | null> {
    if (!this.productRepository) {
      return null;
    }
    const product = await this.productRepository.getById(tenantId, productId);
    if (!product) {
      throw new InventoryError(
        InventoryErrorCode.NotFound,
        `Product "${productId}" was not found for tenant.`,
        { productId },
      );
    }
    if (product.tenantId !== tenantId) {
      throw new InventoryError(
        InventoryErrorCode.TenantMismatch,
        'Product belongs to a different tenant.',
      );
    }
    if (product.lifecycleStatus === ProductLifecycleStatus.Archived) {
      throw new InventoryError(
        InventoryErrorCode.ProductNotEligible,
        `Archived product "${productId}" cannot accept inventory movements.`,
        { productId, lifecycleStatus: product.lifecycleStatus },
      );
    }
    if (txType === InventoryTransactionType.Receipt) {
      if (product.lifecycleStatus !== ProductLifecycleStatus.Active) {
        throw new InventoryError(
          InventoryErrorCode.ProductNotEligible,
          `Receipts require an active product (got "${product.lifecycleStatus}").`,
        );
      }
    } else if (txType === InventoryTransactionType.Issue) {
      const allowed = this.allowDiscontinuedIssues
        ? [ProductLifecycleStatus.Active, ProductLifecycleStatus.Discontinued]
        : [ProductLifecycleStatus.Active];
      if (!allowed.includes(product.lifecycleStatus)) {
        throw new InventoryError(
          InventoryErrorCode.ProductNotEligible,
          `Issues are not permitted for product status "${product.lifecycleStatus}".`,
        );
      }
    } else if (txType === InventoryTransactionType.Adjustment) {
      if (
        product.lifecycleStatus !== ProductLifecycleStatus.Active &&
        product.lifecycleStatus !== ProductLifecycleStatus.Discontinued
      ) {
        throw new InventoryError(
          InventoryErrorCode.ProductNotEligible,
          `Adjustments are not permitted for product status "${product.lifecycleStatus}".`,
        );
      }
    }
    return product.lifecycleStatus;
  }

  private async publishPostCommitEvent(
    eventType: InventoryEventType,
    tx: StockTransactionRecord,
    movements: readonly StockMovementRecord[],
  ): Promise<string | null> {
    if (!this.eventBus) {
      return null;
    }
    const envelope: DomainEventEnvelope<
      InventoryEventType,
      {
        readonly transactionId: InventoryTransactionId;
        readonly postingId: InventoryPostingId | null;
        readonly transactionType: InventoryTransactionType;
        readonly movementIds: readonly StockMovementId[];
        readonly movementCount: number;
      }
    > = {
      eventId: `evt-${crypto.randomUUID()}`,
      eventType,
      schemaVersion: 1,
      sourceDomain: DomainId.CoreDistribution,
      tenantId: tx.tenantId,
      actorId: tx.actorId,
      correlationId: tx.correlationId,
      idempotencyKey: tx.idempotencyKey,
      occurredAt: tx.postedAt ?? tx.occurredAt,
      payload: {
        transactionId: tx.id,
        postingId: tx.postingId,
        transactionType: tx.transactionType,
        movementIds: tx.movementIds,
        movementCount: movements.length,
      },
    };
    try {
      await this.eventBus.publish(envelope);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Post-commit event publication failed.';
    }
  }

  private parseReplayResult(
    transaction: StockTransactionRecord,
    movements: readonly StockMovementRecord[],
    batchLegs: readonly BatchLinkedMovementRef[] = [],
  ): LedgerPostingResult {
    return {
      lifecycleStage: 'posted',
      replayed: true,
      transaction,
      movements,
      batchLegs,
      eventPublishError: null,
    };
  }

  private validateLinesNotEmpty(lines: readonly unknown[]): void {
    if (!Array.isArray(lines) || lines.length === 0) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Transaction must contain at least one movement line.',
      );
    }
  }

  private async postStandardTransaction(params: {
    readonly ctx: LedgerRequestContext;
    readonly operation: string;
    readonly requiredPermission: PermissionCode;
    readonly transactionType: InventoryTransactionType;
    readonly eventType: InventoryEventType;
    readonly referenceType: InventoryReferenceType;
    readonly referenceId: string | null;
    readonly reason: string | null;
    readonly rawPayloadForHash: unknown;
    readonly plannedLines: readonly PlannedLeg[];
  }): Promise<LedgerPostingResult> {
    if (params.transactionType === InventoryTransactionType.AvailabilityTransfer) {
      throw new InventoryError(
        InventoryErrorCode.InvalidMovementSemantics,
        'Availability transfers are explicitly excluded from P3.3.3.',
      );
    }

    const auth = this.authorize(params.ctx, params.requiredPermission, true);
    this.validateLinesNotEmpty(params.plannedLines);

    // P3.6.4 Critical Posting Restriction: validate optional warehouse attribution
    // and strictly block warehouse-attributed stock posting until warehouse-level
    // balance, projection, and availability safeguards exist.
    for (let i = 0; i < params.plannedLines.length; i += 1) {
      const whAttr = params.plannedLines[i].warehouseAttribution;
      if (whAttr !== undefined) {
        const whRes = validateMovementWarehouseAttribution(
          whAttr,
          auth.tenantId,
          `lines[${i}].warehouseAttribution`,
        );
        if (!whRes.valid) {
          throw new InventoryError(whRes.code, whRes.message, whRes.details);
        }
        if (whRes.value.mode === 'attributed') {
          throw new InventoryError(
            InventoryErrorCode.WarehousePostingDisabled,
            'Warehouse-attributed stock posting is disabled until warehouse-specific balance, projection, and availability safeguards are implemented.',
            {
              lineIndex: i,
              warehouseId: whRes.value.warehouseRef.warehouseId,
            },
          );
        }
      }
    }

    const scopedIdemKey = buildInventoryIdempotencyKey(
      auth.tenantId,
      params.operation,
      auth.idempotencyKey!,
    );
    const requestHash = hashCanonicalPayload(
      auth.tenantId,
      params.operation,
      params.rawPayloadForHash,
    );

    const lockKeys: LedgerLockKey[] = [
      { scope: 'idempotency', tenantId: auth.tenantId, resourceId: scopedIdemKey },
      ...params.plannedLines.flatMap((line) => [
        {
          scope: 'product' as const,
          tenantId: auth.tenantId,
          resourceId: line.productId,
        },
        ...(Array.isArray(line.batchAllocations)
          ? line.batchAllocations
              .filter(
                (alloc) =>
                  alloc !== null &&
                  typeof alloc === 'object' &&
                  typeof alloc.batchId === 'string' &&
                  alloc.batchId.length > 0,
              )
              .map((alloc) => ({
                scope: 'batch' as const,
                tenantId: auth.tenantId,
                resourceId: alloc.batchId,
              }))
          : []),
      ]),
    ];

    const result = await this.repository.runInTransaction(lockKeys, async (session) => {
      // 1. Idempotency check inside the locked transaction boundary.
      const existingIdem = await session.getIdempotencyRecord(auth.tenantId, scopedIdemKey);
      if (existingIdem) {
        if (existingIdem.requestHash !== requestHash) {
          throw new InventoryError(
            InventoryErrorCode.IdempotencyConflict,
            'Idempotency key was already used with a different request payload.',
            { operation: params.operation },
          );
        }
        const origTx = await session.getPostedTransactionById(
          auth.tenantId,
          existingIdem.transactionId,
        );
        const origMvs = await session.getPostedMovementsByTransactionId(
          auth.tenantId,
          existingIdem.transactionId,
        );
        const origBatchLegs = await session.getBatchLegsByTransactionId(
          auth.tenantId,
          existingIdem.transactionId,
        );
        if (!origTx) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            'Committed idempotency record references missing posted transaction.',
          );
        }
        return this.parseReplayResult(origTx, origMvs, origBatchLegs);
      }

      // 2. Stage DRAFT transaction & movements (never persisted or exposed).
      const transactionId = this.generateTransactionId();
      const movementIds = params.plannedLines.map(() => this.generateMovementId());
      this.onLifecycleStage?.('draft', transactionId);

      const openingScopeKeysToMark: string[] = [];
      const seenOpeningProductsInTx = new Set<string>();
      const draftMovements: StockMovementRecord[] = [];
      const verifiedBaseUnits = new Map<number, string>();
      const verifiedLineBatchAllocations = new Map<number, readonly VerifiedBatchAllocation[]>();

      for (let i = 0; i < params.plannedLines.length; i += 1) {
        const line = params.plannedLines[i];
        const qtyRes = validatePositiveMovementQuantity(line.quantity, `lines[${i}].quantity`);
        if (!qtyRes.valid) {
          throw new InventoryError(qtyRes.code, qtyRes.message, qtyRes.details);
        }

        const lifecycleStatus = await this.verifyProductMaster(
          auth.tenantId,
          line.productId,
          params.transactionType,
        );

        const trustedRef = await this.baseUnitResolver.resolveProductBaseUnit(
          auth.tenantId,
          line.productId,
          line.baseUnitId,
          params.transactionType,
        );
        const unitRes = validateTrustedProductBaseUnit({
          targetTenantId: auth.tenantId,
          productId: line.productId,
          requestedBaseUnitId: line.baseUnitId,
          trustedRef,
        });
        if (!unitRes.valid) {
          throw new InventoryError(unitRes.code, unitRes.message, unitRes.details);
        }
        verifiedBaseUnits.set(i, unitRes.value);

        if (line.packagingTrace !== null) {
          const pkgRes = validatePackagingSnapshotForMovement({
            targetTenantId: auth.tenantId,
            productId: line.productId,
            baseUnitId: unitRes.value,
            trace: line.packagingTrace,
          });
          if (!pkgRes.valid) {
            throw new InventoryError(pkgRes.code, pkgRes.message, pkgRes.details);
          }
        }

        if (line.batchAllocations !== undefined) {
          if (!this.batchRepository) {
            throw new InventoryError(
              InventoryErrorCode.ValidationError,
              'Batch repository is required to post batch-linked inventory movements.',
            );
          }
          if (!Array.isArray(line.batchAllocations) || line.batchAllocations.length === 0) {
            throw new InventoryError(
              InventoryErrorCode.ValidationError,
              `lines[${i}].batchAllocations must be a non-empty array when provided.`,
            );
          }
          const seenBatchIdsInLine = new Set<string>();
          const verifiedAllocs: VerifiedBatchAllocation[] = [];
          let allocSum = 0n;

          for (let j = 0; j < line.batchAllocations.length; j += 1) {
            const alloc = line.batchAllocations[j];
            if (!alloc || typeof alloc !== 'object') {
              throw new InventoryError(
                InventoryErrorCode.ValidationError,
                `lines[${i}].batchAllocations[${j}] must be an object.`,
              );
            }
            const batchIdRes = validateBatchIdentifierStrict(
              alloc.batchId,
              `lines[${i}].batchAllocations[${j}].batchId`,
            );
            if (!batchIdRes.valid) {
              throw new InventoryError(
                InventoryErrorCode.ValidationError,
                batchIdRes.message,
                batchIdRes.details,
              );
            }
            const batchId = batchIdRes.value as BatchId;
            if (seenBatchIdsInLine.has(batchId)) {
              throw new InventoryError(
                InventoryErrorCode.ValidationError,
                `Duplicate batchId "${batchId}" in lines[${i}].batchAllocations.`,
                { batchId },
              );
            }
            seenBatchIdsInLine.add(batchId);

            const legQtyRes = validatePositiveMovementQuantity(
              alloc.quantity,
              `lines[${i}].batchAllocations[${j}].quantity`,
            );
            if (!legQtyRes.valid) {
              throw new InventoryError(legQtyRes.code, legQtyRes.message, legQtyRes.details);
            }
            allocSum += BigInt(alloc.quantity);

            const batch = await this.batchRepository.getBatchById(auth.tenantId, batchId);
            if (!batch) {
              throw new InventoryError(
                InventoryErrorCode.NotFound,
                `Batch "${batchId}" was not found for tenant.`,
                { batchId },
              );
            }
            if (batch.identity.tenantId !== auth.tenantId) {
              throw new InventoryError(
                InventoryErrorCode.TenantMismatch,
                `Batch "${batchId}" belongs to a different tenant.`,
                { batchId },
              );
            }
            if (batch.identity.productId !== line.productId) {
              throw new InventoryError(
                InventoryErrorCode.ValidationError,
                `Batch "${batchId}" belongs to product "${batch.identity.productId}", not "${line.productId}".`,
                {
                  batchId,
                  batchProductId: batch.identity.productId,
                  lineProductId: line.productId,
                },
              );
            }
            if (batch.identity.baseUnitId !== unitRes.value) {
              throw new InventoryError(
                InventoryErrorCode.BaseUnitMismatch,
                `Batch "${batchId}" baseUnitId "${batch.identity.baseUnitId}" does not match movement baseUnitId "${unitRes.value}".`,
                {
                  batchId,
                  batchBaseUnitId: batch.identity.baseUnitId,
                  lineBaseUnitId: unitRes.value,
                },
              );
            }
            if (batch.lifecycle.status === BatchLifecycleStatus.Archived) {
              throw new InventoryError(
                InventoryErrorCode.LifecycleBlocked,
                `Archived batch "${batchId}" cannot accept new inventory movements.`,
                { batchId, status: batch.lifecycle.status },
              );
            }
            if (
              params.transactionType === InventoryTransactionType.Issue &&
              (batch.lifecycle.status === BatchLifecycleStatus.Quarantined ||
                batch.lifecycle.status === BatchLifecycleStatus.Blocked)
            ) {
              throw new InventoryError(
                InventoryErrorCode.LifecycleBlocked,
                `Issues are blocked for ${batch.lifecycle.status} batch "${batchId}".`,
                { batchId, status: batch.lifecycle.status },
              );
            }

            verifiedAllocs.push({ batch, batchId, quantity: alloc.quantity });
          }

          if (allocSum !== BigInt(line.quantity)) {
            throw new InventoryError(
              InventoryErrorCode.ValidationError,
              `Sum of batch allocation quantities (${allocSum.toString()}) must equal parent movement quantity (${line.quantity}).`,
              {
                expectedQuantity: line.quantity,
                allocatedQuantity: allocSum.toString(),
              },
            );
          }

          verifiedLineBatchAllocations.set(i, verifiedAllocs);
        } else if (this.batchPolicyResolver) {
          const batchPolicy = await this.batchPolicyResolver.resolveBatchPolicy(
            auth.tenantId,
            line.productId,
          );
          if (batchPolicy?.batchTrackingEnabled) {
            throw new InventoryError(
              InventoryErrorCode.ValidationError,
              `Batch allocations are required for batch-tracked product "${line.productId}".`,
              { productId: line.productId },
            );
          }
        }

        if (params.transactionType === InventoryTransactionType.OpeningStock) {
          if (!this.productRepository) {
            throw new InventoryError(
              InventoryErrorCode.ProductNotEligible,
              'Product repository is required to verify opening-stock lifecycle policy.',
            );
          }
          const scopeKey = buildOpeningStockScopeKey({
            tenantId: auth.tenantId,
            productId: line.productId,
            baseUnitId: unitRes.value,
          });
          const alreadyOpening = await session.hasOpeningStockPosted(auth.tenantId, scopeKey);
          const priorMvs = await session.getPostedMovementsByProduct(auth.tenantId, line.productId);
          const existingSet = new Set<string>(alreadyOpening ? [scopeKey] : []);
          if (seenOpeningProductsInTx.has(scopeKey)) {
            existingSet.add(scopeKey);
          }
          const eligRes = validateOpeningStockEligibility({
            scope: {
              tenantId: auth.tenantId,
              productId: line.productId,
              baseUnitId: unitRes.value,
            },
            targetTenantId: auth.tenantId,
            existingOpeningScopeKeys: existingSet,
            productHasPriorMovements: priorMvs.length > 0,
            productLifecycleStatus: lifecycleStatus!,
            allowedStatuses: this.openingStockAllowedStatuses,
          });
          if (!eligRes.valid) {
            throw new InventoryError(eligRes.code, eligRes.message, eligRes.details);
          }
          seenOpeningProductsInTx.add(scopeKey);
          openingScopeKeysToMark.push(scopeKey);
        }

        draftMovements.push({
          id: movementIds[i],
          tenantId: auth.tenantId,
          transactionId,
          sequence: null,
          productId: line.productId,
          baseUnitId: unitRes.value,
          movementType: line.movementType,
          direction: line.direction,
          quantity: line.quantity,
          bucket: line.bucket,
          balanceBefore: null,
          balanceAfter: null,
          packagingTrace: line.packagingTrace,
          reversesMovementId: null,
          reason: params.reason,
          referenceType: params.referenceType,
          referenceId: params.referenceId,
          actorId: auth.actorId,
          occurredAt: auth.occurredAt,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
        });
      }

      const draftTx: StockTransactionRecord = {
        id: transactionId,
        tenantId: auth.tenantId,
        transactionType: params.transactionType,
        status: InventoryTransactionStatus.Draft,
        referenceType: params.referenceType,
        referenceId: params.referenceId,
        reason: params.reason,
        actorId: auth.actorId,
        idempotencyKey: auth.idempotencyKey!,
        correlationId: auth.correlationId,
        postingId: null,
        occurredAt: auth.occurredAt,
        postedAt: null,
        reversesTransactionId: null,
        reversedByTransactionId: null,
        movementIds,
      };

      // 3. Validate DRAFT invariants using P3.3.2 validators.
      if (draftMovements.length === 1) {
        const res = validateTransactionWithMovements(draftTx, draftMovements, auth.tenantId);
        if (!res.valid) throw new InventoryError(res.code, res.message, res.details);
      } else {
        const txRes = validateTransactionRecord(draftTx, auth.tenantId);
        if (!txRes.valid) throw new InventoryError(txRes.code, txRes.message, txRes.details);
        for (const mv of draftMovements) {
          const mvRes = validateMovementRecord(mv, draftTx, auth.tenantId);
          if (!mvRes.valid) throw new InventoryError(mvRes.code, mvRes.message, mvRes.details);
        }
      }

      // Derive current bucket totals strictly from immutable committed movements.
      const productTotalsCache = new Map<string, { available: bigint; unavailable: bigint }>();
      const productNextSeqCache = new Map<string, bigint>();
      const batchTotalsCache = new Map<string, { available: bigint; unavailable: bigint }>();
      const postedMovements: StockMovementRecord[] = [];
      const postedBatchLegs: BatchLinkedMovementRef[] = [];
      const postingId = this.generatePostingId();
      const postedAt = this.clock();

      for (let i = 0; i < draftMovements.length; i += 1) {
        const draftMv = draftMovements[i];
        let totals = productTotalsCache.get(draftMv.productId);
        if (!totals) {
          const history = await session.getPostedMovementsByProduct(
            auth.tenantId,
            draftMv.productId,
          );
          const derivedMap = deriveBucketTotals(history);
          totals = derivedMap.get(draftMv.productId) ?? { available: 0n, unavailable: 0n };
          productTotalsCache.set(draftMv.productId, totals);
        }
        let nextSeq = productNextSeqCache.get(draftMv.productId);
        if (nextSeq === undefined) {
          nextSeq = await session.getNextProductSequence(auth.tenantId, draftMv.productId);
        }

        const applied = applyMovementToBalance({
          availableQty: asScaledQuantity(totals.available),
          unavailableQty: asScaledQuantity(totals.unavailable),
          bucket: draftMv.bucket,
          direction: draftMv.direction,
          quantity: asScaledQuantity(BigInt(draftMv.quantity)),
          negativeStockPolicy: DEFAULT_NEGATIVE_STOCK_POLICY,
        });
        if (!applied.valid) {
          throw new InventoryError(applied.code, applied.message, applied.details);
        }

        totals.available = applied.value.availableAfter;
        totals.unavailable = applied.value.unavailableAfter;
        productNextSeqCache.set(draftMv.productId, nextSeq + 1n);

        const postedMv: StockMovementRecord = {
          ...draftMv,
          sequence: nextSeq.toString(),
          balanceBefore: serializeScaledQuantity(applied.value.bucketBefore),
          balanceAfter: serializeScaledQuantity(applied.value.bucketAfter),
        };
        postedMovements.push(postedMv);

        const verifiedAllocs = verifiedLineBatchAllocations.get(i);
        if (verifiedAllocs) {
          for (const alloc of verifiedAllocs) {
            let batchTotals = batchTotalsCache.get(alloc.batchId);
            if (!batchTotals) {
              const batchHistory = await session.getBatchLegsByBatchId(
                auth.tenantId,
                alloc.batchId,
              );
              const derivedBatchMap = deriveBatchBucketTotals(batchHistory);
              batchTotals = derivedBatchMap.get(alloc.batchId) ?? {
                available: 0n,
                unavailable: 0n,
              };
              batchTotalsCache.set(alloc.batchId, batchTotals);
            }

            const batchApplied = applyMovementToBalance({
              availableQty: asScaledQuantity(batchTotals.available),
              unavailableQty: asScaledQuantity(batchTotals.unavailable),
              bucket: postedMv.bucket,
              direction: postedMv.direction,
              quantity: asScaledQuantity(BigInt(alloc.quantity)),
              negativeStockPolicy: DEFAULT_NEGATIVE_STOCK_POLICY,
            });
            if (!batchApplied.valid) {
              throw new InventoryError(batchApplied.code, batchApplied.message, {
                ...batchApplied.details,
                batchId: alloc.batchId,
              });
            }

            batchTotals.available = batchApplied.value.availableAfter;
            batchTotals.unavailable = batchApplied.value.unavailableAfter;

            const leg: BatchLinkedMovementRef = {
              tenantId: auth.tenantId,
              transactionId,
              movementId: postedMv.id,
              productId: postedMv.productId,
              baseUnitId: alloc.batch.identity.baseUnitId,
              batchId: alloc.batchId,
              quantity: alloc.quantity,
              direction: postedMv.direction,
              bucket: postedMv.bucket,
              reversesMovementId: null,
              reversesBatchId: null,
            };
            const compatRes = validateBatchLinkedMovementCompat(
              { ...postedMv, quantity: leg.quantity },
              alloc.batch.identity,
              leg,
              auth.tenantId,
            );
            if (!compatRes.valid) {
              throw new InventoryError(
                InventoryErrorCode.InvariantViolation,
                compatRes.message,
                compatRes.details,
              );
            }
            postedBatchLegs.push(leg);
          }
        }
      }

      this.onLifecycleStage?.('validated', transactionId);

      // 4. Construct POSTED records and verify invariants prior to atomic commit.
      const postedTx: StockTransactionRecord = {
        ...draftTx,
        status: InventoryTransactionStatus.Posted,
        postingId,
        postedAt,
      };
      if (postedMovements.length === 1) {
        const res = validateTransactionWithMovements(postedTx, postedMovements, auth.tenantId);
        if (!res.valid) throw new InventoryError(res.code, res.message, res.details);
      } else {
        const txRes = validateTransactionRecord(postedTx, auth.tenantId);
        if (!txRes.valid) throw new InventoryError(txRes.code, txRes.message, txRes.details);
        for (const mv of postedMovements) {
          const mvRes = validateMovementRecord(mv, postedTx, auth.tenantId);
          if (!mvRes.valid) throw new InventoryError(mvRes.code, mvRes.message, mvRes.details);
        }
      }

      // 5. Commit transaction, movements, batch legs, uniqueness markers, and idempotency atomically.
      await session.commitPostedBundle({
        transaction: postedTx,
        movements: postedMovements,
        batchLegs: postedBatchLegs,
        openingStockScopeKeys: openingScopeKeysToMark,
        idempotencyRecord: {
          tenantId: auth.tenantId,
          operation: params.operation,
          idempotencyKey: auth.idempotencyKey!,
          scopedKey: scopedIdemKey,
          requestHash,
          transactionId: postedTx.id,
          postingId,
          responsePayloadJson: JSON.stringify({
            transaction: postedTx,
            movements: postedMovements,
            batchLegs: postedBatchLegs,
          }),
          createdAt: postedAt,
        },
      });

      this.onLifecycleStage?.('posted', transactionId);

      return {
        lifecycleStage: 'posted' as const,
        replayed: false,
        transaction: postedTx,
        movements: postedMovements,
        batchLegs: postedBatchLegs,
        eventPublishError: null,
      };
    });

    if (result.replayed) {
      return result;
    }
    const eventPublishError = await this.publishPostCommitEvent(
      params.eventType,
      result.transaction,
      result.movements,
    );
    return eventPublishError === null ? result : { ...result, eventPublishError };
  }

  async postReceipt(
    ctx: LedgerRequestContext,
    input: PostReceiptInput,
  ): Promise<LedgerPostingResult> {
    this.validateLinesNotEmpty(input.lines);
    const plannedLines: PlannedLeg[] = input.lines.map((line, i) => ({
      lineIndex: i,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      movementType: StockMovementType.Receipt,
      direction: StockMovementDirection.In,
      bucket: line.bucket ?? StockBucket.Available,
      quantity: line.quantity,
      packagingTrace: line.packagingTrace ?? null,
      batchAllocations: line.batchAllocations,
      warehouseAttribution: line.warehouseAttribution,
    }));
    return this.postStandardTransaction({
      ctx,
      operation: 'post_receipt',
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      transactionType: InventoryTransactionType.Receipt,
      eventType: INVENTORY_EVENT_TYPES.RECEIPT_POSTED,
      referenceType: input.referenceType ?? InventoryReferenceType.Grn,
      referenceId: input.referenceId ?? null,
      reason: input.reason ?? null,
      rawPayloadForHash: input,
      plannedLines,
    });
  }

  async postIssue(
    ctx: LedgerRequestContext,
    input: PostIssueInput,
  ): Promise<LedgerPostingResult> {
    this.validateLinesNotEmpty(input.lines);
    const plannedLines: PlannedLeg[] = input.lines.map((line, i) => ({
      lineIndex: i,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      movementType: StockMovementType.Issue,
      direction: StockMovementDirection.Out,
      // Explicitly preserve caller bucket so invalid `unavailable` issues fail closed.
      bucket: line.bucket ?? StockBucket.Available,
      quantity: line.quantity,
      packagingTrace: line.packagingTrace ?? null,
      batchAllocations: line.batchAllocations,
      warehouseAttribution: line.warehouseAttribution,
    }));
    return this.postStandardTransaction({
      ctx,
      operation: 'post_issue',
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      transactionType: InventoryTransactionType.Issue,
      eventType: INVENTORY_EVENT_TYPES.ISSUE_POSTED,
      referenceType: input.referenceType ?? InventoryReferenceType.Order,
      referenceId: input.referenceId ?? null,
      reason: input.reason ?? null,
      rawPayloadForHash: input,
      plannedLines,
    });
  }

  async postAdjustment(
    ctx: LedgerRequestContext,
    input: PostAdjustmentInput,
  ): Promise<LedgerPostingResult> {
    this.validateLinesNotEmpty(input.lines);
    const plannedLines: PlannedLeg[] = input.lines.map((line, i) => ({
      lineIndex: i,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      movementType:
        line.direction === StockMovementDirection.In
          ? StockMovementType.AdjustmentIn
          : StockMovementType.AdjustmentOut,
      direction: line.direction,
      bucket: line.bucket ?? StockBucket.Available,
      quantity: line.quantity,
      packagingTrace: line.packagingTrace ?? null,
      batchAllocations: line.batchAllocations,
      warehouseAttribution: line.warehouseAttribution,
    }));
    return this.postStandardTransaction({
      ctx,
      operation: 'post_adjustment',
      requiredPermission: INVENTORY_PERMISSIONS.ADJUST,
      transactionType: InventoryTransactionType.Adjustment,
      eventType: INVENTORY_EVENT_TYPES.ADJUSTMENT_POSTED,
      referenceType: input.referenceType ?? InventoryReferenceType.Count,
      referenceId: input.referenceId ?? null,
      reason: input.reason,
      rawPayloadForHash: input,
      plannedLines,
    });
  }

  async postOpeningStock(
    ctx: LedgerRequestContext,
    input: PostOpeningStockInput,
  ): Promise<LedgerPostingResult> {
    this.validateLinesNotEmpty(input.lines);
    const plannedLines: PlannedLeg[] = input.lines.map((line, i) => ({
      lineIndex: i,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      movementType: StockMovementType.OpeningStock,
      direction: StockMovementDirection.In,
      bucket: line.bucket ?? StockBucket.Available,
      quantity: line.quantity,
      packagingTrace: line.packagingTrace ?? null,
      batchAllocations: line.batchAllocations,
      warehouseAttribution: line.warehouseAttribution,
    }));
    return this.postStandardTransaction({
      ctx,
      operation: 'post_opening_stock',
      requiredPermission: INVENTORY_PERMISSIONS.OPENING,
      transactionType: InventoryTransactionType.OpeningStock,
      eventType: INVENTORY_EVENT_TYPES.OPENING_STOCK_POSTED,
      referenceType: InventoryReferenceType.Opening,
      referenceId: input.referenceId ?? null,
      reason: input.reason,
      rawPayloadForHash: input,
      plannedLines,
    });
  }

  /**
   * Full exact non-destructive reversal.
   * Preserves original posted records completely untouched; tracks duplicate
   * reversal prevention via a separate immutable reversal index.
   */
  async postReversal(
    ctx: LedgerRequestContext,
    input: PostReversalInput,
  ): Promise<LedgerPostingResult> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.REVERSE, true);
    const originalTxId = safeValidateId(
      input.originalTransactionId,
      'originalTransactionId',
    ) as InventoryTransactionId;

    const scopedIdemKey = buildInventoryIdempotencyKey(
      auth.tenantId,
      'post_reversal',
      auth.idempotencyKey!,
    );
    const requestHash = hashCanonicalPayload(auth.tenantId, 'post_reversal', input);

    // Pre-read immutable original movements and batch legs strictly to collect lock keys
    // in deadlock-free sorted order. All state checks are re-verified inside the lock.
    const preOriginalMovements = await this.repository.getPostedMovementsByTransactionId(
      auth.tenantId,
      originalTxId,
    );
    const preOriginalBatchLegs = await this.repository.getBatchLegsByTransactionId(
      auth.tenantId,
      originalTxId,
    );

    const lockKeys: LedgerLockKey[] = [
      { scope: 'idempotency', tenantId: auth.tenantId, resourceId: scopedIdemKey },
      { scope: 'reversal', tenantId: auth.tenantId, resourceId: originalTxId },
      ...preOriginalMovements.map((mv) => ({
        scope: 'product' as const,
        tenantId: auth.tenantId,
        resourceId: mv.productId,
      })),
      ...preOriginalBatchLegs.map((leg) => ({
        scope: 'batch' as const,
        tenantId: auth.tenantId,
        resourceId: leg.batchId,
      })),
    ];

    const result = await this.repository.runInTransaction(lockKeys, async (session) => {
      const existingIdem = await session.getIdempotencyRecord(auth.tenantId, scopedIdemKey);
      if (existingIdem) {
        if (existingIdem.requestHash !== requestHash) {
          throw new InventoryError(
            InventoryErrorCode.IdempotencyConflict,
            'Idempotency key was already used with a different reversal payload.',
          );
        }
        const revTx = await session.getPostedTransactionById(
          auth.tenantId,
          existingIdem.transactionId,
        );
        const revMvs = await session.getPostedMovementsByTransactionId(
          auth.tenantId,
          existingIdem.transactionId,
        );
        const revBatchLegs = await session.getBatchLegsByTransactionId(
          auth.tenantId,
          existingIdem.transactionId,
        );
        if (!revTx) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            'Committed reversal idempotency record references missing transaction.',
          );
        }
        return this.parseReplayResult(revTx, revMvs, revBatchLegs);
      }

      const originalTx = await session.getPostedTransactionById(auth.tenantId, originalTxId);
      const originalMovements = await session.getPostedMovementsByTransactionId(
        auth.tenantId,
        originalTxId,
      );
      if (!originalTx || originalMovements.length === 0) {
        throw new InventoryError(
          InventoryErrorCode.NotFound,
          `Posted transaction "${originalTxId}" was not found for reversal.`,
        );
      }

      const existingReversalTxId = await session.findReversalTransactionId(
        auth.tenantId,
        originalTxId,
      );

      const reversalTxId = this.generateTransactionId();
      const reversalMovementIds = originalMovements.map(() => this.generateMovementId());
      this.onLifecycleStage?.('draft', reversalTxId);

      const draftMovements: StockMovementRecord[] = [];
      for (let i = 0; i < originalMovements.length; i += 1) {
        const origMv = originalMovements[i];
        const mirrorDirection =
          origMv.direction === StockMovementDirection.In
            ? StockMovementDirection.Out
            : StockMovementDirection.In;

        const revCheck = validateReversalRequest({
          targetTenantId: auth.tenantId,
          originalTransaction: originalTx,
          originalMovement: origMv,
          existingReversalTransactionId: existingReversalTxId,
          reversalTransactionId: reversalTxId,
          reversalMovementId: reversalMovementIds[i],
          reversalQuantity: origMv.quantity,
          reversalDirection: mirrorDirection,
          reversalBucket: origMv.bucket,
          productId: origMv.productId,
          baseUnitId: origMv.baseUnitId,
          reason: input.reason,
          warehouseAttribution:
            input.warehouseAttribution !== undefined
              ? input.warehouseAttribution
              : origMv.warehouseAttribution,
        });
        if (!revCheck.valid) {
          throw new InventoryError(revCheck.code, revCheck.message, revCheck.details);
        }

        // P3.6.4 Critical Posting Restriction: do not execute reversals of
        // warehouse-attributed movements against global product balances.
        const origAttr = resolveMovementWarehouseAttribution(origMv);
        if (origAttr.mode === 'attributed') {
          throw new InventoryError(
            InventoryErrorCode.WarehousePostingDisabled,
            'Reversing warehouse-attributed movements is disabled until warehouse-specific balance safeguards are implemented.',
            {
              originalMovementId: origMv.id,
              warehouseId: origAttr.warehouseRef.warehouseId,
            },
          );
        }

        draftMovements.push({
          id: reversalMovementIds[i],
          tenantId: auth.tenantId,
          transactionId: reversalTxId,
          sequence: null,
          productId: origMv.productId,
          baseUnitId: origMv.baseUnitId,
          movementType: StockMovementType.Reversal,
          direction: mirrorDirection,
          quantity: origMv.quantity,
          bucket: origMv.bucket,
          balanceBefore: null,
          balanceAfter: null,
          packagingTrace: origMv.packagingTrace,
          reversesMovementId: origMv.id,
          reason: input.reason.trim(),
          referenceType: InventoryReferenceType.Reversal,
          referenceId: input.referenceId ?? originalTx.id,
          actorId: auth.actorId,
          occurredAt: auth.occurredAt,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          ...(origMv.warehouseAttribution !== undefined
            ? { warehouseAttribution: origMv.warehouseAttribution }
            : {}),
        });
      }

      const draftTx: StockTransactionRecord = {
        id: reversalTxId,
        tenantId: auth.tenantId,
        transactionType: InventoryTransactionType.Reversal,
        status: InventoryTransactionStatus.Draft,
        referenceType: InventoryReferenceType.Reversal,
        referenceId: input.referenceId ?? originalTx.id,
        reason: input.reason.trim(),
        actorId: auth.actorId,
        idempotencyKey: auth.idempotencyKey!,
        correlationId: auth.correlationId,
        postingId: null,
        occurredAt: auth.occurredAt,
        postedAt: null,
        reversesTransactionId: originalTx.id,
        reversedByTransactionId: null,
        movementIds: reversalMovementIds,
      };

      const txDraftRes = validateTransactionRecord(draftTx, auth.tenantId);
      if (!txDraftRes.valid) {
        throw new InventoryError(txDraftRes.code, txDraftRes.message, txDraftRes.details);
      }
      for (const mv of draftMovements) {
        const mvDraftRes = validateMovementRecord(mv, draftTx, auth.tenantId);
        if (!mvDraftRes.valid) {
          throw new InventoryError(mvDraftRes.code, mvDraftRes.message, mvDraftRes.details);
        }
      }

      // Compute exact post-reversal bucket snapshots from immutable ledger history.
      const productTotalsCache = new Map<string, { available: bigint; unavailable: bigint }>();
      const productNextSeqCache = new Map<string, bigint>();
      const postedMovements: StockMovementRecord[] = [];
      const postingId = this.generatePostingId();
      const postedAt = this.clock();

      for (const draftMv of draftMovements) {
        let totals = productTotalsCache.get(draftMv.productId);
        if (!totals) {
          const history = await session.getPostedMovementsByProduct(
            auth.tenantId,
            draftMv.productId,
          );
          const derivedMap = deriveBucketTotals(history);
          totals = derivedMap.get(draftMv.productId) ?? { available: 0n, unavailable: 0n };
          productTotalsCache.set(draftMv.productId, totals);
        }
        let nextSeq = productNextSeqCache.get(draftMv.productId);
        if (nextSeq === undefined) {
          nextSeq = await session.getNextProductSequence(auth.tenantId, draftMv.productId);
        }

        const applied = applyMovementToBalance({
          availableQty: asScaledQuantity(totals.available),
          unavailableQty: asScaledQuantity(totals.unavailable),
          bucket: draftMv.bucket,
          direction: draftMv.direction,
          quantity: asScaledQuantity(BigInt(draftMv.quantity)),
          negativeStockPolicy: NegativeStockPolicy.Deny,
        });
        if (!applied.valid) {
          throw new InventoryError(applied.code, applied.message, applied.details);
        }

        totals.available = applied.value.availableAfter;
        totals.unavailable = applied.value.unavailableAfter;
        productNextSeqCache.set(draftMv.productId, nextSeq + 1n);

        postedMovements.push({
          ...draftMv,
          sequence: nextSeq.toString(),
          balanceBefore: serializeScaledQuantity(applied.value.bucketBefore),
          balanceAfter: serializeScaledQuantity(applied.value.bucketAfter),
        });
      }

      const originalBatchLegs = await session.getBatchLegsByTransactionId(
        auth.tenantId,
        originalTxId,
      );
      const postedReversalBatchLegs: BatchLinkedMovementRef[] = [];
      if (originalBatchLegs.length > 0) {
        const revMvByOrigMvId = new Map<StockMovementId, StockMovementRecord>();
        for (const revMv of postedMovements) {
          if (revMv.reversesMovementId) {
            revMvByOrigMvId.set(revMv.reversesMovementId, revMv);
          }
        }
        const batchTotalsCache = new Map<string, { available: bigint; unavailable: bigint }>();

        for (const origLeg of originalBatchLegs) {
          const revMv = revMvByOrigMvId.get(origLeg.movementId);
          if (!revMv) {
            throw new InventoryError(
              InventoryErrorCode.InvariantViolation,
              `Original batch leg references missing reversed movement "${origLeg.movementId}".`,
            );
          }
          const revLeg: BatchLinkedMovementRef = {
            tenantId: auth.tenantId,
            transactionId: reversalTxId,
            movementId: revMv.id,
            productId: origLeg.productId,
            baseUnitId: origLeg.baseUnitId,
            batchId: origLeg.batchId,
            quantity: origLeg.quantity,
            direction: revMv.direction,
            bucket: origLeg.bucket,
            reversesMovementId: origLeg.movementId,
            reversesBatchId: origLeg.batchId,
          };

          if (this.batchRepository) {
            const batch = await this.batchRepository.getBatchById(auth.tenantId, origLeg.batchId);
            if (!batch) {
              throw new InventoryError(
                InventoryErrorCode.InvariantViolation,
                `Original batch "${origLeg.batchId}" could not be resolved during reversal.`,
              );
            }
            const compatRes = validateBatchLinkedMovementCompat(
              { ...revMv, quantity: revLeg.quantity },
              batch.identity,
              revLeg,
              auth.tenantId,
            );
            if (!compatRes.valid) {
              throw new InventoryError(
                InventoryErrorCode.InvariantViolation,
                compatRes.message,
                compatRes.details,
              );
            }
          }

          let batchTotals = batchTotalsCache.get(origLeg.batchId);
          if (!batchTotals) {
            const batchHistory = await session.getBatchLegsByBatchId(
              auth.tenantId,
              origLeg.batchId,
            );
            const derivedBatchMap = deriveBatchBucketTotals(batchHistory);
            batchTotals = derivedBatchMap.get(origLeg.batchId) ?? {
              available: 0n,
              unavailable: 0n,
            };
            batchTotalsCache.set(origLeg.batchId, batchTotals);
          }

          const batchApplied = applyMovementToBalance({
            availableQty: asScaledQuantity(batchTotals.available),
            unavailableQty: asScaledQuantity(batchTotals.unavailable),
            bucket: revLeg.bucket,
            direction: revLeg.direction,
            quantity: asScaledQuantity(BigInt(revLeg.quantity)),
            negativeStockPolicy: NegativeStockPolicy.Deny,
          });
          if (!batchApplied.valid) {
            throw new InventoryError(batchApplied.code, batchApplied.message, {
              ...batchApplied.details,
              batchId: origLeg.batchId,
            });
          }

          batchTotals.available = batchApplied.value.availableAfter;
          batchTotals.unavailable = batchApplied.value.unavailableAfter;
          postedReversalBatchLegs.push(revLeg);
        }
      }

      this.onLifecycleStage?.('validated', reversalTxId);

      const postedTx: StockTransactionRecord = {
        ...draftTx,
        status: InventoryTransactionStatus.Posted,
        postingId,
        postedAt,
      };
      const txPostedRes = validateTransactionRecord(postedTx, auth.tenantId);
      if (!txPostedRes.valid) {
        throw new InventoryError(txPostedRes.code, txPostedRes.message, txPostedRes.details);
      }
      for (const mv of postedMovements) {
        const mvPostedRes = validateMovementRecord(mv, postedTx, auth.tenantId);
        if (!mvPostedRes.valid) {
          throw new InventoryError(mvPostedRes.code, mvPostedRes.message, mvPostedRes.details);
        }
      }

      await session.commitPostedBundle({
        transaction: postedTx,
        movements: postedMovements,
        batchLegs: postedReversalBatchLegs,
        openingStockScopeKeys: [],
        idempotencyRecord: {
          tenantId: auth.tenantId,
          operation: 'post_reversal',
          idempotencyKey: auth.idempotencyKey!,
          scopedKey: scopedIdemKey,
          requestHash,
          transactionId: postedTx.id,
          postingId,
          responsePayloadJson: JSON.stringify({
            transaction: postedTx,
            movements: postedMovements,
            batchLegs: postedReversalBatchLegs,
          }),
          createdAt: postedAt,
        },
      });

      this.onLifecycleStage?.('posted', reversalTxId);

      return {
        lifecycleStage: 'posted' as const,
        replayed: false,
        transaction: postedTx,
        movements: postedMovements,
        batchLegs: postedReversalBatchLegs,
        eventPublishError: null,
      };
    });

    if (result.replayed) {
      return result;
    }
    const eventPublishError = await this.publishPostCommitEvent(
      INVENTORY_EVENT_TYPES.TRANSACTION_REVERSED,
      result.transaction,
      result.movements,
    );
    return eventPublishError === null ? result : { ...result, eventPublishError };
  }

  // ---------------------------------------------------------------------------
  // Read-Only Queries (Posted Records Only — NEVER exposes draft/failed state)
  // ---------------------------------------------------------------------------

  async getPostedTransaction(
    ctx: LedgerRequestContext,
    id: InventoryTransactionId,
  ): Promise<StockTransactionRecord | null> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.repository.getPostedTransactionById(auth.tenantId, id);
  }

  async getPostedMovement(
    ctx: LedgerRequestContext,
    id: StockMovementId,
  ): Promise<StockMovementRecord | null> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.repository.getPostedMovementById(auth.tenantId, id);
  }

  async listPostedTransactions(
    ctx: LedgerRequestContext,
    filter?: LedgerTransactionFilter,
  ): Promise<LedgerPagedResult<StockTransactionRecord>> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.repository.listPostedTransactions(auth.tenantId, filter);
  }

  async listPostedMovements(
    ctx: LedgerRequestContext,
    filter?: LedgerMovementFilter,
  ): Promise<LedgerPagedResult<StockMovementRecord>> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.repository.listPostedMovements(auth.tenantId, filter);
  }

  async getBatchLegsByTransactionId(
    ctx: LedgerRequestContext,
    transactionId: InventoryTransactionId,
  ): Promise<readonly BatchLinkedMovementRef[]> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.repository.getBatchLegsByTransactionId(auth.tenantId, transactionId);
  }

  async getBatchLegsByMovementId(
    ctx: LedgerRequestContext,
    movementId: StockMovementId,
  ): Promise<readonly BatchLinkedMovementRef[]> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.repository.getBatchLegsByMovementId(auth.tenantId, movementId);
  }

  async getBatchLegsByBatchId(
    ctx: LedgerRequestContext,
    batchId: BatchId,
  ): Promise<readonly BatchLinkedMovementRef[]> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    return this.repository.getBatchLegsByBatchId(auth.tenantId, batchId);
  }

  /**
   * Diagnostic read-only ledger replay deriving bucket totals on demand.
   * This is NOT a persisted balance projection engine (P3.3.4 owns projections).
   */
  async deriveProductBucketTotals(
    ctx: LedgerRequestContext,
    productId: ProductId,
  ): Promise<DerivedProductBucketTotals> {
    const auth = this.authorize(ctx, INVENTORY_PERMISSIONS.READ, false);
    const movements = await this.repository.getPostedMovementsByProduct(auth.tenantId, productId);
    const reconciled = reconcileBalanceFromMovements(
      movements,
      undefined,
      NegativeStockPolicy.Deny,
    );
    return {
      tenantId: auth.tenantId,
      productId,
      availableQty: reconciled.availableQty,
      unavailableQty: reconciled.unavailableQty,
      onHandQty: reconciled.onHandQty,
      movementCount: reconciled.movementCount,
      ok: reconciled.ok,
      discrepancies: reconciled.discrepancies,
    };
  }
}
