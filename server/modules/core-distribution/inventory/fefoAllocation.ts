/**
 * Pure, Deterministic FEFO (First-Expired-First-Out) Allocation Planner (P3.4.5).
 *
 * STRICT SCOPE BOUNDARIES:
 * - Pure read-only planning ONLY.
 * - NEVER posts inventory movements, reserves stock, acquires locks, or mutates
 *   authoritative ledger records, batch records, or projection balances.
 * - NEVER converts expiry dates through UTC or host local time.
 * - NEVER invents near-expiry thresholds or manual EXPIRED lifecycle statuses.
 * - NEVER authorizes expired-stock exceptions or partial-issue execution:
 *   partial plans carry `isPartialPlan: true` and `partialIssueAuthorized: false`.
 * - Zero floating-point arithmetic: all quantities use exact BigInt scaled
 *   integers (`QUANTITY_SCALE = 1000`).
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import {
  BatchLifecycleStatus,
  compareIsoDateOnly,
  diffIsoDateDays,
  ExpiryBoundaryPolicy,
  resolveBusinessDateForTimezone,
  UNVERIFIED_BATCH_PROJECTION_COMPLETENESS,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
  type BatchProjectionCompleteness,
  type ProductBatchRecord,
} from '../../../../src/shared/batchInventory.ts';
import {
  InventoryError,
  InventoryErrorCode,
  parseInventoryScaledQuantity,
  validatePositiveMovementQuantity,
} from '../../../../src/shared/inventory.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import {
  BATCH_PROJECTION_SCHEMA_VERSION,
  type ProjectedBatchBalanceRecord,
} from './batchProjectionRepository.ts';

export type FefoExclusionReasonCode =
  | 'BATCH_QUARANTINED'
  | 'BATCH_BLOCKED'
  | 'BATCH_ARCHIVED'
  | 'BATCH_EXPIRED'
  | 'MISSING_EXPIRY_DATE'
  | 'UNAVAILABLE_ONLY_STOCK'
  | 'ZERO_AVAILABLE_STOCK';

export type FefoAllocationStatus = 'allocated' | 'insufficient_stock';

export interface FefoAllocationPolicy {
  /** Explicit inclusive/exclusive boundary rule (`on_or_after` vs `after`). */
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  /** When true, batches with `expiryDate === null` are excluded as non-allocatable. */
  readonly expiryTrackingRequired: boolean;
}

export interface FefoBatchCandidate {
  readonly batch: ProductBatchRecord;
  readonly balance: ProjectedBatchBalanceRecord;
  /**
   * Authoritative positive BigInt sequence string of the verified receipt/inflow
   * used strictly as the deterministic tie-breaker for equal expiry dates.
   * Must be present & valid for all eligible batches with available stock.
   */
  readonly verifiedReceiptSequence: string | null;
}

export interface FefoAllocationRequest {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId?: UnitId;
  /** Strictly positive scaled integer string (QUANTITY_SCALE = 1000). */
  readonly requestedQuantity: string;
  /** Explicit date-only business date (`YYYY-MM-DD`). */
  readonly businessDate?: string;
  /** Optional explicit instant + IANA timezone alternative to `businessDate`. */
  readonly businessTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  };
  readonly policy: FefoAllocationPolicy;
  readonly candidates: readonly FefoBatchCandidate[];
  /** Authoritative ledger-vs-projection completeness summary; defaults to `unverified` when omitted. */
  readonly projectionCompleteness?: BatchProjectionCompleteness;
}

export interface FefoBatchAllocationLine {
  readonly rank: number;
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly baseUnitId: UnitId;
  readonly expiryDate: string | null;
  readonly verifiedReceiptSequence: string;
  readonly availableBeforeQty: string;
  readonly allocatedQty: string;
  /** Projected remaining quantity if caller later chooses to execute this plan. */
  readonly availableAfterPlannedQty: string;
}

export interface FefoExcludedBatch {
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly expiryDate: string | null;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly reasons: readonly FefoExclusionReasonCode[];
}

export interface FefoAllocationPlan {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId | null;
  readonly businessDate: string;
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  readonly expiryTrackingRequired: boolean;
  readonly requestedQty: string;
  readonly totalAllocatedQty: string;
  readonly remainingUnallocatedQty: string;
  readonly status: FefoAllocationStatus;
  readonly isPartialPlan: boolean;
  /**
   * Explicitly false: a planning result never grants permission to execute a
   * partial issue or override expired/insufficient-stock policy.
   */
  readonly partialIssueAuthorized: false;
  /** True only when stock is insufficient; planning never posts or reserves. */
  readonly hasShortfall: boolean;
  readonly allocations: readonly FefoBatchAllocationLine[];
  readonly excludedBatches: readonly FefoExcludedBatch[];
  readonly projectionCompleteness: BatchProjectionCompleteness;
}

const VALID_LIFECYCLE_STATUSES = new Set<string>(Object.values(BatchLifecycleStatus));
const POSITIVE_INT_PATTERN = /^\d+$/;

function resolveAuthoritativeBusinessDate(request: FefoAllocationRequest): string {
  const hasExplicitDate = request.businessDate !== undefined;
  const hasBusinessTime = request.businessTime !== undefined;

  if (!hasExplicitDate && !hasBusinessTime) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'An explicit businessDate (YYYY-MM-DD) or businessTime ({ instantIso, timezone }) is required (no UTC/local machine clock fallback is permitted).',
    );
  }

  let explicitDate: string | null = null;
  if (hasExplicitDate) {
    const dateRes = validateIsoDateOnly(request.businessDate, 'businessDate');
    if (!dateRes.valid) {
      throw new InventoryError(InventoryErrorCode.ValidationError, dateRes.message, dateRes.details);
    }
    explicitDate = dateRes.value;
  }

  let derivedDate: string | null = null;
  if (hasBusinessTime) {
    const tzRes = resolveBusinessDateForTimezone(
      request.businessTime!.instantIso,
      request.businessTime!.timezone,
    );
    if (!tzRes.valid) {
      throw new InventoryError(InventoryErrorCode.ValidationError, tzRes.message, tzRes.details);
    }
    derivedDate = tzRes.value;
  }

  if (explicitDate !== null && derivedDate !== null && explicitDate !== derivedDate) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `Supplied businessDate (${explicitDate}) conflicts with timezone-derived business date (${derivedDate}).`,
      { businessDate: explicitDate, derivedBusinessDate: derivedDate },
    );
  }

  return (explicitDate ?? derivedDate)!;
}

function validatePolicy(policy: FefoAllocationPolicy | null | undefined): FefoAllocationPolicy {
  if (!policy || typeof policy !== 'object') {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'Explicit FEFO allocation policy configuration is required.',
    );
  }
  if (
    policy.expiryBoundaryPolicy !== ExpiryBoundaryPolicy.OnOrAfter &&
    policy.expiryBoundaryPolicy !== ExpiryBoundaryPolicy.After
  ) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `Invalid expiryBoundaryPolicy "${String(policy.expiryBoundaryPolicy)}".`,
    );
  }
  if (typeof policy.expiryTrackingRequired !== 'boolean') {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'policy.expiryTrackingRequired must be an explicit boolean.',
    );
  }
  return policy;
}

function parsePositiveReceiptSeq(raw: string | null, batchId: BatchId): bigint {
  if (typeof raw !== 'string' || !POSITIVE_INT_PATTERN.test(raw)) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Batch "${batchId}" is missing a valid positive integer verifiedReceiptSequence required for deterministic FEFO tie-breaking.`,
      { batchId, verifiedReceiptSequence: raw },
    );
  }
  const value = BigInt(raw);
  if (value <= 0n) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Batch "${batchId}" verifiedReceiptSequence must be strictly positive (got "${raw}").`,
      { batchId, verifiedReceiptSequence: raw },
    );
  }
  return value;
}

interface VerifiedEligibleCandidate {
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly baseUnitId: UnitId;
  readonly expiryDate: string | null;
  readonly receiptSequence: bigint;
  readonly receiptSequenceStr: string;
  readonly availableQty: bigint;
}

function compareEligibleCandidates(
  a: VerifiedEligibleCandidate,
  b: VerifiedEligibleCandidate,
): number {
  // 1. Earliest valid expiry date first (`null` strictly after all dated batches).
  if (a.expiryDate !== null && b.expiryDate !== null) {
    const expCmp = compareIsoDateOnly(a.expiryDate, b.expiryDate);
    if (expCmp !== 0) return expCmp;
  } else if (a.expiryDate !== null && b.expiryDate === null) {
    return -1;
  } else if (a.expiryDate === null && b.expiryDate !== null) {
    return 1;
  }

  // 2. Verified receipt sequence (BigInt ascending).
  if (a.receiptSequence !== b.receiptSequence) {
    return a.receiptSequence < b.receiptSequence ? -1 : 1;
  }

  // 3. Stable batchId tie-breaker.
  return a.batchId < b.batchId ? -1 : a.batchId > b.batchId ? 1 : 0;
}

/**
 * Compute a deterministic, non-mutating FEFO allocation plan from verified
 * P3.4.4 batch projections and P3.4.2 batch identity/lifecycle records.
 */
export function planFefoAllocation(request: FefoAllocationRequest): FefoAllocationPlan {
  if (!request || typeof request !== 'object') {
    throw new InventoryError(InventoryErrorCode.ValidationError, 'Allocation request is required.');
  }

  const tenantRes = validateBatchIdentifierStrict(request.tenantId, 'tenantId');
  if (!tenantRes.valid) {
    throw new InventoryError(InventoryErrorCode.ValidationError, tenantRes.message, tenantRes.details);
  }
  const productRes = validateBatchIdentifierStrict(request.productId, 'productId');
  if (!productRes.valid) {
    throw new InventoryError(InventoryErrorCode.ValidationError, productRes.message, productRes.details);
  }

  const reqQtyRes = validatePositiveMovementQuantity(request.requestedQuantity, 'requestedQuantity');
  if (!reqQtyRes.valid) {
    throw new InventoryError(reqQtyRes.code, reqQtyRes.message, reqQtyRes.details);
  }
  const requestedQtyBigInt = reqQtyRes.value;

  const businessDate = resolveAuthoritativeBusinessDate(request);
  const policy = validatePolicy(request.policy);

  if (!Array.isArray(request.candidates)) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'candidates must be an array of batch balance entries.',
    );
  }

  const seenBatchIds = new Set<BatchId>();
  let resolvedBaseUnitId: UnitId | null = request.baseUnitId ?? null;
  const eligible: VerifiedEligibleCandidate[] = [];
  const excluded: FefoExcludedBatch[] = [];

  for (const candidate of request.candidates) {
    if (!candidate || !candidate.batch || !candidate.balance) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'Each FEFO candidate must include batch identity/lifecycle and balance projection records.',
      );
    }

    const { batch, balance } = candidate;
    const batchId = batch.identity.id;

    if (seenBatchIds.has(batchId)) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Duplicate batchId "${batchId}" supplied in FEFO allocation candidates.`,
        { batchId },
      );
    }
    seenBatchIds.add(batchId);

    // Tenant & product ownership checks (fail closed).
    if (batch.identity.tenantId !== request.tenantId || balance.tenantId !== request.tenantId) {
      throw new InventoryError(
        InventoryErrorCode.TenantMismatch,
        `Batch "${batchId}" tenantId does not match allocation request tenantId.`,
        { batchId },
      );
    }
    if (batch.identity.productId !== request.productId || balance.productId !== request.productId) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        `Batch "${batchId}" productId does not match allocation request productId.`,
        { batchId },
      );
    }
    if (balance.batchId !== batchId) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Batch projection balance.batchId "${balance.batchId}" does not match batch.identity.id "${batchId}".`,
      );
    }
    if (batch.identity.baseUnitId !== balance.baseUnitId) {
      throw new InventoryError(
        InventoryErrorCode.BaseUnitMismatch,
        `Batch "${batchId}" identity baseUnitId "${batch.identity.baseUnitId}" does not match projected balance baseUnitId "${balance.baseUnitId}".`,
        { batchId },
      );
    }
    if (resolvedBaseUnitId === null) {
      resolvedBaseUnitId = balance.baseUnitId;
    } else if (balance.baseUnitId !== resolvedBaseUnitId) {
      throw new InventoryError(
        InventoryErrorCode.BaseUnitMismatch,
        `Batch "${batchId}" baseUnitId "${balance.baseUnitId}" conflicts with expected baseUnitId "${resolvedBaseUnitId}".`,
        { batchId },
      );
    }

    if (balance.projectionSchemaVersion !== BATCH_PROJECTION_SCHEMA_VERSION) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Batch "${batchId}" projection schema version ${balance.projectionSchemaVersion} does not match expected ${BATCH_PROJECTION_SCHEMA_VERSION}.`,
        { batchId },
      );
    }

    // Exact BigInt balance integrity checks (never clamp or silently repair).
    const availRes = parseInventoryScaledQuantity(balance.availableQty, { allowNegative: true });
    const unavailRes = parseInventoryScaledQuantity(balance.unavailableQty, { allowNegative: true });
    const onHandRes = parseInventoryScaledQuantity(balance.onHandQty, { allowNegative: true });
    if (!availRes.valid || !unavailRes.valid || !onHandRes.valid) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Batch "${batchId}" projection contains unparseable quantity string.`,
        { batchId },
      );
    }
    if (availRes.value < 0n || unavailRes.value < 0n || onHandRes.value < 0n) {
      throw new InventoryError(
        InventoryErrorCode.NegativeStockForbidden,
        `Batch "${batchId}" projection contains negative stock balance.`,
        { batchId },
      );
    }
    if (onHandRes.value !== availRes.value + unavailRes.value) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Batch "${batchId}" projection violates onHandQty = availableQty + unavailableQty.`,
        { batchId },
      );
    }

    // Strict lifecycle status validation (rejects manual 'expired' or unknown status).
    if (!VALID_LIFECYCLE_STATUSES.has(batch.lifecycle.status)) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        `Batch "${batchId}" has invalid lifecycle status "${String(batch.lifecycle.status)}". Expiry must be derived from expiryDate, not stored as a manual lifecycle status.`,
        { batchId },
      );
    }

    // Strict date-only validation on expiry & manufacturing dates.
    if (batch.identity.manufacturingDate !== null) {
      const mfgRes = validateIsoDateOnly(batch.identity.manufacturingDate, 'manufacturingDate');
      if (!mfgRes.valid) {
        throw new InventoryError(InventoryErrorCode.ValidationError, mfgRes.message, mfgRes.details);
      }
    }
    if (batch.identity.expiryDate !== null) {
      const expRes = validateIsoDateOnly(batch.identity.expiryDate, 'expiryDate');
      if (!expRes.valid) {
        throw new InventoryError(InventoryErrorCode.ValidationError, expRes.message, expRes.details);
      }
      if (
        batch.identity.manufacturingDate !== null &&
        compareIsoDateOnly(batch.identity.manufacturingDate, expRes.value) > 0
      ) {
        throw new InventoryError(
          InventoryErrorCode.ValidationError,
          `Batch "${batchId}" manufacturingDate (${batch.identity.manufacturingDate}) is after expiryDate (${expRes.value}).`,
          { batchId },
        );
      }
    }

    // Collect all deterministic exclusion reasons without short-circuiting so audits stay complete.
    const reasons: FefoExclusionReasonCode[] = [];
    if (batch.lifecycle.status === BatchLifecycleStatus.Quarantined) {
      reasons.push('BATCH_QUARANTINED');
    } else if (batch.lifecycle.status === BatchLifecycleStatus.Blocked) {
      reasons.push('BATCH_BLOCKED');
    } else if (batch.lifecycle.status === BatchLifecycleStatus.Archived) {
      reasons.push('BATCH_ARCHIVED');
    }

    if (batch.identity.expiryDate === null) {
      if (policy.expiryTrackingRequired) {
        reasons.push('MISSING_EXPIRY_DATE');
      }
    } else {
      const daysUntilExpiry = diffIsoDateDays(businessDate, batch.identity.expiryDate);
      const isExpired =
        policy.expiryBoundaryPolicy === ExpiryBoundaryPolicy.OnOrAfter
          ? daysUntilExpiry <= 0
          : daysUntilExpiry < 0;
      if (isExpired) {
        reasons.push('BATCH_EXPIRED');
      }
    }

    if (availRes.value === 0n) {
      reasons.push(unavailRes.value > 0n ? 'UNAVAILABLE_ONLY_STOCK' : 'ZERO_AVAILABLE_STOCK');
    }

    if (reasons.length > 0) {
      excluded.push(
        Object.freeze({
          batchId,
          batchNumber: batch.identity.batchNumber,
          expiryDate: batch.identity.expiryDate,
          lifecycleStatus: batch.lifecycle.status,
          availableQty: balance.availableQty,
          unavailableQty: balance.unavailableQty,
          reasons: Object.freeze(reasons),
        }),
      );
      continue;
    }

    // Validate ordering metadata strictly for eligible allocatable batches.
    const receiptSequence = parsePositiveReceiptSeq(candidate.verifiedReceiptSequence, batchId);
    eligible.push({
      batchId,
      batchNumber: batch.identity.batchNumber,
      baseUnitId: balance.baseUnitId,
      expiryDate: batch.identity.expiryDate,
      receiptSequence,
      receiptSequenceStr: candidate.verifiedReceiptSequence!,
      availableQty: availRes.value,
    });
  }

  // Deterministic sort: expiryDate ASC (null last) -> verifiedReceiptSequence ASC -> batchId ASC.
  eligible.sort(compareEligibleCandidates);
  excluded.sort((a, b) => (a.batchId < b.batchId ? -1 : a.batchId > b.batchId ? 1 : 0));

  let remaining: bigint = requestedQtyBigInt;
  let totalAllocated = 0n;
  const allocations: FefoBatchAllocationLine[] = [];
  const allocatedBatchIds = new Set<BatchId>();

  for (const item of eligible) {
    if (remaining === 0n) break;
    if (allocatedBatchIds.has(item.batchId)) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Invariant violation: batch "${item.batchId}" selected twice in FEFO plan.`,
      );
    }
    const take = remaining <= item.availableQty ? remaining : item.availableQty;
    allocatedBatchIds.add(item.batchId);
    totalAllocated += take;
    remaining -= take;

    allocations.push(
      Object.freeze({
        rank: allocations.length + 1,
        batchId: item.batchId,
        batchNumber: item.batchNumber,
        baseUnitId: item.baseUnitId,
        expiryDate: item.expiryDate,
        verifiedReceiptSequence: item.receiptSequenceStr,
        availableBeforeQty: item.availableQty.toString(),
        allocatedQty: take.toString(),
        availableAfterPlannedQty: (item.availableQty - take).toString(),
      }),
    );
  }

  if (totalAllocated + remaining !== requestedQtyBigInt) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      'FEFO allocation invariant violation: totalAllocated + remaining !== requestedQuantity.',
    );
  }

  const isInsufficient = remaining > 0n;

  return Object.freeze({
    tenantId: request.tenantId,
    productId: request.productId,
    baseUnitId: resolvedBaseUnitId,
    businessDate,
    expiryBoundaryPolicy: policy.expiryBoundaryPolicy,
    expiryTrackingRequired: policy.expiryTrackingRequired,
    requestedQty: requestedQtyBigInt.toString(),
    totalAllocatedQty: totalAllocated.toString(),
    remainingUnallocatedQty: remaining.toString(),
    status: isInsufficient ? 'insufficient_stock' : 'allocated',
    isPartialPlan: isInsufficient && totalAllocated > 0n,
    partialIssueAuthorized: false,
    hasShortfall: isInsufficient,
    allocations: Object.freeze(allocations),
    excludedBatches: Object.freeze(excluded),
    projectionCompleteness: request.projectionCompleteness ?? UNVERIFIED_BATCH_PROJECTION_COMPLETENESS,
  });
}
