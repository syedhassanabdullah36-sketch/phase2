/**
 * Deterministic, Read-Only Batch Expiry Lifecycle Evaluation & Expiry
 * Intelligence Service (P3.4.6).
 *
 * STRICT SCOPE BOUNDARIES:
 * - Pure read-only evaluation and reporting ONLY.
 * - NEVER mutates authoritative ledger records, batch identity/lifecycle, or
 *   projection balances.
 * - NEVER relies on uncontrolled system clocks or implicit UTC/local timezone
 *   conversion: callers MUST supply an explicit `businessDate` (`YYYY-MM-DD`)
 *   or `{ instantIso, timezone }` plus an explicit versioned `policy`.
 * - Keeps factual expiry data strictly SEPARATE from business risk
 *   classification (`nearExpiryThresholdDays` is NEVER invented/defaulted).
 * - Uses the exact same expiry-boundary rules as P3.4.5 (`planFefoAllocation`).
 * - Does NOT execute `AvailabilityTransfer`, quarantine, or release mutations
 *   (remains explicitly BLOCKED pending ledger activation & owner approval).
 * - Reproducibility digest is a deterministic SHA-256 hash — NOT a claim of
 *   durable immutable database audit persistence.
 */

import crypto from 'node:crypto';
import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import {
  BatchLifecycleStatus,
  compareIsoDateOnly,
  deriveExpiryClassification,
  diffIsoDateDays,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  resolveBusinessDateForTimezone,
  UNVERIFIED_BATCH_PROJECTION_COMPLETENESS,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
  type BatchProjectionCompleteness,
  type ProductBatchRecord,
} from '../../../../src/shared/batchInventory.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  parseInventoryScaledQuantity,
} from '../../../../src/shared/inventory.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  BATCH_PROJECTION_SCHEMA_VERSION,
  type ProjectedBatchBalanceRecord,
} from './batchProjectionRepository.ts';

export type ExpiryEvaluationReasonCode =
  | 'BATCH_EXPIRED'
  | 'BATCH_QUARANTINED'
  | 'BATCH_BLOCKED'
  | 'BATCH_ARCHIVED'
  | 'MISSING_EXPIRY_DATE'
  | 'UNAVAILABLE_ONLY_STOCK'
  | 'ZERO_AVAILABLE_STOCK';

export type ExpiryDataQualityReasonCode =
  | 'MISSING_EXPIRY_DATE'
  | 'STALE_PROJECTION_SEQUENCE'
  | 'MISSING_PROJECTION_CHECKPOINT';

export interface ExpiryEvaluationPolicy {
  /** Explicit policy version/identifier for reproducibility and auditability. */
  readonly policyVersion: string;
  /** Explicit inclusive/exclusive rule matching P3.4.5 (`on_or_after` | `after`). */
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  /** Explicit flag indicating whether expiryDate is required for eligibility. */
  readonly expiryTrackingRequired: boolean;
  /**
   * Optional explicit near-expiry warning threshold in integer calendar days.
   * Must be `null` when unconfigured — NO magic default threshold is invented.
   */
  readonly nearExpiryThresholdDays: number | null;
}

export interface ExpiryEvaluationCandidate {
  readonly batch: ProductBatchRecord;
  readonly balance: ProjectedBatchBalanceRecord;
  /**
   * Optional latest committed authoritative movement sequence specifically for
   * THIS `(tenantId, productId, batchId)` (including reversals), never a
   * product-wide tail sequence across sibling batches.
   */
  readonly latestAuthoritativeBatchSequence?: string | null;
}

export interface ExpiryEvaluationRequest {
  readonly principal?: AuthPrincipal | null;
  readonly tenantId: TenantId;
  /** Explicit date-only `YYYY-MM-DD` evaluation date. */
  readonly businessDate?: string;
  /** Alternative explicit instant + IANA timezone (zero implicit UTC/local fallback). */
  readonly businessTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  };
  readonly policy: ExpiryEvaluationPolicy;
  readonly candidate: ExpiryEvaluationCandidate;
}

export interface ExpiryProjectionReference {
  readonly projectionName: string;
  readonly projectionSchemaVersion: number;
  readonly version: number;
  readonly lastProcessedSequence: string | null;
  readonly lastProcessedMovementId: string | null;
  readonly lastRebuildId: string | null;
  readonly isStaleProjection: boolean | null;
  readonly latestAuthoritativeBatchSequence: string | null;
}

export interface FactualBatchExpiryState {
  readonly expiryDate: string | null;
  readonly manufacturingDate: string | null;
  readonly businessDate: string;
  readonly daysUntilExpiry: number | null;
  readonly isExpired: boolean;
  readonly missingExpiry: boolean;
  readonly expiryTrackingRequired: boolean;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
  /** True iff active, unexpired, valid expiry per policy, and `availableQty > 0n`. */
  readonly isFefoEligibleByExpiryAndStatus: boolean;
  readonly exclusionReasons: readonly ExpiryEvaluationReasonCode[];
  readonly dataQualityReasons: readonly ExpiryDataQualityReasonCode[];
}

export interface BusinessExpiryRiskClassification {
  readonly status: 'configured' | 'threshold_not_configured' | 'not_applicable';
  /** Derived strictly when policy configures `nearExpiryThresholdDays` (or expired/no_expiry). */
  readonly classification: ExpiryClassification | null;
  readonly nearExpiryThresholdDays: number | null;
  readonly note: string;
}

export interface BatchExpiryEvaluation {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly baseUnitId: UnitId;
  readonly businessDate: string;
  readonly policySnapshot: ExpiryEvaluationPolicy;
  readonly projectionReference: ExpiryProjectionReference;
  readonly factual: FactualBatchExpiryState;
  readonly riskClassification: BusinessExpiryRiskClassification;
  /** Deterministic SHA-256 hash of canonical inputs + factual output (NOT durable audit storage). */
  readonly evaluationDigest: string;
}

export interface ExpiryQuantityBucketSummary {
  readonly batchCount: number;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
}

export interface UpcomingExpiryBucket {
  readonly expiryDate: string;
  readonly daysUntilExpiry: number;
  readonly batchCount: number;
  readonly availableQty: string;
  readonly unavailableQty: string;
  readonly onHandQty: string;
}

export interface ExpiryIntelligenceReport {
  readonly tenantId: TenantId;
  readonly businessDate: string;
  readonly policySnapshot: ExpiryEvaluationPolicy;
  readonly totals: {
    readonly evaluatedBatchCount: number;
    readonly totalAvailableQty: string;
    readonly totalUnavailableQty: string;
    readonly totalOnHandQty: string;
    readonly staleProjectionCount: number;
    readonly fefoEligibleBatchCount: number;
    readonly fefoEligibleAvailableQty: string;
  };
  readonly expired: ExpiryQuantityBucketSummary;
  readonly missingExpiry: ExpiryQuantityBucketSummary;
  /** Factually ordered upcoming (unexpired) expiry dates — zero invented warning windows. */
  readonly upcomingByExpiryDate: readonly UpcomingExpiryBucket[];
  /** Null whenever `policy.nearExpiryThresholdDays` is unconfigured (`null`). */
  readonly nearExpirySummary: ExpiryQuantityBucketSummary | null;
  readonly evaluations: readonly BatchExpiryEvaluation[];
  readonly projectionCompleteness: BatchProjectionCompleteness;
}

export interface QuarantineReleaseSafetyAssessment {
  readonly mutationSupported: false;
  readonly status: 'blocked';
  readonly blockers: readonly string[];
  readonly requiredApprovals: readonly string[];
  readonly alternativeWorkaroundPermitted: false;
}

const VALID_LIFECYCLE_STATUSES = new Set<string>(Object.values(BatchLifecycleStatus));
const POSITIVE_INT_PATTERN = /^\d+$/;

function resolveBusinessDate(params: {
  readonly businessDate?: string;
  readonly businessTime?: { readonly instantIso: string; readonly timezone: string };
}): string {
  const hasDate = params.businessDate !== undefined;
  const hasTime = params.businessTime !== undefined;
  if (!hasDate && !hasTime) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'An explicit businessDate (YYYY-MM-DD) or businessTime ({ instantIso, timezone }) is required (no implicit UTC/local clock fallback).',
    );
  }

  let explicitDate: string | null = null;
  if (hasDate) {
    const res = validateIsoDateOnly(params.businessDate, 'businessDate');
    if (!res.valid) {
      throw new InventoryError(InventoryErrorCode.ValidationError, res.message, res.details);
    }
    explicitDate = res.value;
  }

  let derivedDate: string | null = null;
  if (hasTime) {
    const res = resolveBusinessDateForTimezone(
      params.businessTime!.instantIso,
      params.businessTime!.timezone,
    );
    if (!res.valid) {
      throw new InventoryError(InventoryErrorCode.ValidationError, res.message, res.details);
    }
    derivedDate = res.value;
  }

  if (explicitDate !== null && derivedDate !== null && explicitDate !== derivedDate) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `Supplied businessDate (${explicitDate}) conflicts with timezone-derived date (${derivedDate}).`,
    );
  }
  return (explicitDate ?? derivedDate)!;
}

function validatePolicy(policy: ExpiryEvaluationPolicy | null | undefined): ExpiryEvaluationPolicy {
  if (!policy || typeof policy !== 'object') {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'Explicit expiry evaluation policy is required.',
    );
  }
  if (typeof policy.policyVersion !== 'string' || policy.policyVersion.trim().length === 0) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'policy.policyVersion must be a non-empty string for evaluation reproducibility.',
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
  if (policy.nearExpiryThresholdDays !== null) {
    if (
      typeof policy.nearExpiryThresholdDays !== 'number' ||
      !Number.isInteger(policy.nearExpiryThresholdDays) ||
      policy.nearExpiryThresholdDays < 0
    ) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        'policy.nearExpiryThresholdDays must be null or a non-negative integer.',
      );
    }
  }
  return Object.freeze({
    policyVersion: policy.policyVersion,
    expiryBoundaryPolicy: policy.expiryBoundaryPolicy,
    expiryTrackingRequired: policy.expiryTrackingRequired,
    nearExpiryThresholdDays: policy.nearExpiryThresholdDays,
  });
}

function authorizeReadIfPrincipalProvided(
  principal: AuthPrincipal | null | undefined,
  tenantId: TenantId,
): void {
  if (principal === undefined) return;
  if (principal === null) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'Authenticated principal is required when authorization context is supplied.',
    );
  }
  if (principal.tenantId !== tenantId) {
    throw new InventoryError(
      InventoryErrorCode.TenantMismatch,
      'Cross-tenant expiry evaluation denied.',
    );
  }
  const decision = evaluateGovernanceGuard({
    principal,
    targetTenantId: tenantId,
    requiredPermission: INVENTORY_PERMISSIONS.READ,
    isStateMutating: false,
  });
  if (!decision.allowed) {
    throw new InventoryError(InventoryErrorCode.LifecycleBlocked, decision.reason);
  }
}

function computeEvaluationDigest(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * Pure, deterministic, read-only evaluation of one batch's expiry lifecycle,
 * data quality, FEFO eligibility alignment, and optional risk classification.
 */
export function evaluateBatchExpiry(request: ExpiryEvaluationRequest): BatchExpiryEvaluation {
  if (!request || typeof request !== 'object') {
    throw new InventoryError(InventoryErrorCode.ValidationError, 'Evaluation request is required.');
  }
  const tenantRes = validateBatchIdentifierStrict(request.tenantId, 'tenantId');
  if (!tenantRes.valid) {
    throw new InventoryError(InventoryErrorCode.ValidationError, tenantRes.message, tenantRes.details);
  }
  authorizeReadIfPrincipalProvided(request.principal, request.tenantId);

  const businessDate = resolveBusinessDate(request);
  const policySnapshot = validatePolicy(request.policy);

  const { batch, balance } = request.candidate;
  if (!batch || !balance) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      'Candidate must include both batch and balance projection records.',
    );
  }

  const batchId = batch.identity.id;
  if (batch.identity.tenantId !== request.tenantId || balance.tenantId !== request.tenantId) {
    throw new InventoryError(
      InventoryErrorCode.TenantMismatch,
      `Batch "${batchId}" tenantId does not match evaluation tenantId.`,
    );
  }
  if (batch.identity.productId !== balance.productId || balance.batchId !== batchId) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Batch "${batchId}" projection identity disagrees with BatchIdentity.`,
    );
  }
  if (batch.identity.baseUnitId !== balance.baseUnitId) {
    throw new InventoryError(
      InventoryErrorCode.BaseUnitMismatch,
      `Batch "${batchId}" baseUnitId disagrees with projection baseUnitId.`,
    );
  }
  if (balance.projectionSchemaVersion !== BATCH_PROJECTION_SCHEMA_VERSION) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Batch "${batchId}" projection schema version ${balance.projectionSchemaVersion} !== expected ${BATCH_PROJECTION_SCHEMA_VERSION}.`,
    );
  }

  const availRes = parseInventoryScaledQuantity(balance.availableQty, { allowNegative: true });
  const unavailRes = parseInventoryScaledQuantity(balance.unavailableQty, { allowNegative: true });
  const onHandRes = parseInventoryScaledQuantity(balance.onHandQty, { allowNegative: true });
  if (!availRes.valid || !unavailRes.valid || !onHandRes.valid) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Batch "${batchId}" projection contains unparseable quantity string.`,
    );
  }
  if (availRes.value < 0n || unavailRes.value < 0n || onHandRes.value < 0n) {
    throw new InventoryError(
      InventoryErrorCode.NegativeStockForbidden,
      `Batch "${batchId}" projection contains negative balance quantity.`,
    );
  }
  if (onHandRes.value !== availRes.value + unavailRes.value) {
    throw new InventoryError(
      InventoryErrorCode.InvariantViolation,
      `Batch "${batchId}" projection violates onHandQty = availableQty + unavailableQty.`,
    );
  }

  if (!VALID_LIFECYCLE_STATUSES.has(batch.lifecycle.status)) {
    throw new InventoryError(
      InventoryErrorCode.ValidationError,
      `Batch "${batchId}" has invalid lifecycle status "${String(batch.lifecycle.status)}". Expiry is derived from expiryDate, never manually stored.`,
    );
  }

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
      );
    }
  }

  // Staleness & data quality checks (never silently ignored)
  const dataQualityReasons: ExpiryDataQualityReasonCode[] = [];
  if (batch.identity.expiryDate === null) {
    dataQualityReasons.push('MISSING_EXPIRY_DATE');
  }
  let isStaleProjection: boolean | null = null;
  const authoritativeBatchSeq = request.candidate.latestAuthoritativeBatchSequence;
  if (authoritativeBatchSeq !== undefined && authoritativeBatchSeq !== null) {
    if (!POSITIVE_INT_PATTERN.test(authoritativeBatchSeq) || BigInt(authoritativeBatchSeq) <= 0n) {
      throw new InventoryError(
        InventoryErrorCode.ValidationError,
        `Invalid latestAuthoritativeBatchSequence "${authoritativeBatchSeq}".`,
      );
    }
    if (
      balance.lastProcessedSequence === null ||
      !POSITIVE_INT_PATTERN.test(balance.lastProcessedSequence) ||
      BigInt(balance.lastProcessedSequence) <= 0n
    ) {
      dataQualityReasons.push('MISSING_PROJECTION_CHECKPOINT');
      isStaleProjection = true;
    } else if (BigInt(balance.lastProcessedSequence) !== BigInt(authoritativeBatchSeq)) {
      // Flags both lagging (checkpoint < committed) and ahead/corrupt (checkpoint > committed).
      dataQualityReasons.push('STALE_PROJECTION_SEQUENCE');
      isStaleProjection = true;
    } else {
      isStaleProjection = false;
    }
  }

  // Exact expiry boundary calculation matching P3.4.5 planFefoAllocation
  const exclusionReasons: ExpiryEvaluationReasonCode[] = [];
  if (batch.lifecycle.status === BatchLifecycleStatus.Quarantined) {
    exclusionReasons.push('BATCH_QUARANTINED');
  } else if (batch.lifecycle.status === BatchLifecycleStatus.Blocked) {
    exclusionReasons.push('BATCH_BLOCKED');
  } else if (batch.lifecycle.status === BatchLifecycleStatus.Archived) {
    exclusionReasons.push('BATCH_ARCHIVED');
  }

  let daysUntilExpiry: number | null = null;
  let isExpired = false;
  if (batch.identity.expiryDate === null) {
    if (policySnapshot.expiryTrackingRequired) {
      exclusionReasons.push('MISSING_EXPIRY_DATE');
    }
  } else {
    daysUntilExpiry = diffIsoDateDays(businessDate, batch.identity.expiryDate);
    isExpired =
      policySnapshot.expiryBoundaryPolicy === ExpiryBoundaryPolicy.OnOrAfter
        ? daysUntilExpiry <= 0
        : daysUntilExpiry < 0;
    if (isExpired) {
      exclusionReasons.push('BATCH_EXPIRED');
    }
  }

  if (availRes.value === 0n) {
    exclusionReasons.push(unavailRes.value > 0n ? 'UNAVAILABLE_ONLY_STOCK' : 'ZERO_AVAILABLE_STOCK');
  }

  // Separate business risk classification (never invents near-expiry thresholds!)
  let riskClassification: BusinessExpiryRiskClassification;
  if (batch.identity.expiryDate === null) {
    riskClassification = Object.freeze({
      status: 'not_applicable',
      classification: ExpiryClassification.NoExpiry,
      nearExpiryThresholdDays: policySnapshot.nearExpiryThresholdDays,
      note: 'Batch has no expiryDate.',
    });
  } else if (isExpired) {
    riskClassification = Object.freeze({
      status: policySnapshot.nearExpiryThresholdDays !== null ? 'configured' : 'threshold_not_configured',
      classification: ExpiryClassification.Expired,
      nearExpiryThresholdDays: policySnapshot.nearExpiryThresholdDays,
      note: 'Derived factually from expiryDate and businessDate under explicit boundary policy.',
    });
  } else if (policySnapshot.nearExpiryThresholdDays === null) {
    riskClassification = Object.freeze({
      status: 'threshold_not_configured',
      classification: null,
      nearExpiryThresholdDays: null,
      note: 'Near-expiry risk threshold is unconfigured; no warning window or risk score was invented.',
    });
  } else {
    const derived = deriveExpiryClassification({
      expiryDate: batch.identity.expiryDate,
      businessDate,
      boundaryPolicy: policySnapshot.expiryBoundaryPolicy,
      nearExpiryThresholdDays: policySnapshot.nearExpiryThresholdDays,
    });
    if (!derived.valid) {
      throw new InventoryError(InventoryErrorCode.ValidationError, derived.message, derived.details);
    }
    riskClassification = Object.freeze({
      status: 'configured',
      classification: derived.value.classification,
      nearExpiryThresholdDays: policySnapshot.nearExpiryThresholdDays,
      note: 'Derived from explicit caller-configured nearExpiryThresholdDays.',
    });
  }

  const projectionReference: ExpiryProjectionReference = Object.freeze({
    projectionName: balance.projectionName,
    projectionSchemaVersion: balance.projectionSchemaVersion,
    version: balance.version,
    lastProcessedSequence: balance.lastProcessedSequence,
    lastProcessedMovementId: balance.lastProcessedMovementId,
    lastRebuildId: balance.lastRebuildId,
    isStaleProjection,
    latestAuthoritativeBatchSequence: authoritativeBatchSeq ?? null,
  });

  const factual: FactualBatchExpiryState = Object.freeze({
    expiryDate: batch.identity.expiryDate,
    manufacturingDate: batch.identity.manufacturingDate,
    businessDate,
    daysUntilExpiry,
    isExpired,
    missingExpiry: batch.identity.expiryDate === null,
    expiryTrackingRequired: policySnapshot.expiryTrackingRequired,
    lifecycleStatus: batch.lifecycle.status,
    availableQty: balance.availableQty,
    unavailableQty: balance.unavailableQty,
    onHandQty: balance.onHandQty,
    isFefoEligibleByExpiryAndStatus: exclusionReasons.length === 0,
    exclusionReasons: Object.freeze(exclusionReasons),
    dataQualityReasons: Object.freeze(dataQualityReasons),
  });

  const evaluationDigest = computeEvaluationDigest({
    tenantId: request.tenantId,
    productId: batch.identity.productId,
    batchId,
    baseUnitId: balance.baseUnitId,
    businessDate,
    policySnapshot,
    projectionReference,
    factual,
    riskClassification,
  });

  return Object.freeze({
    tenantId: request.tenantId,
    productId: batch.identity.productId,
    batchId,
    batchNumber: batch.identity.batchNumber,
    baseUnitId: balance.baseUnitId,
    businessDate,
    policySnapshot,
    projectionReference,
    factual,
    riskClassification,
    evaluationDigest,
  });
}

/**
 * Deterministic, read-only expiry intelligence report aggregating factual
 * expired quantities, upcoming expiry dates, missing expiry quantities, and
 * (only when configured) near-expiry summaries using exact BigInt arithmetic.
 */
export function buildExpiryIntelligenceReport(params: {
  readonly principal?: AuthPrincipal | null;
  readonly tenantId: TenantId;
  readonly businessDate?: string;
  readonly businessTime?: { readonly instantIso: string; readonly timezone: string };
  readonly policy: ExpiryEvaluationPolicy;
  readonly candidates: readonly ExpiryEvaluationCandidate[];
  /** Authoritative ledger-vs-projection completeness summary; defaults to `unverified` when omitted. */
  readonly projectionCompleteness?: BatchProjectionCompleteness;
}): ExpiryIntelligenceReport {
  authorizeReadIfPrincipalProvided(params.principal, params.tenantId);
  const businessDate = resolveBusinessDate(params);
  const policySnapshot = validatePolicy(params.policy);

  const evaluations = params.candidates.map((candidate) =>
    evaluateBatchExpiry({
      tenantId: params.tenantId,
      businessDate,
      policy: policySnapshot,
      candidate,
    }),
  );

  // Deterministic ordering: productId ASC -> batchId ASC.
  evaluations.sort((a, b) => {
    if (a.productId !== b.productId) return a.productId < b.productId ? -1 : 1;
    return a.batchId < b.batchId ? -1 : a.batchId > b.batchId ? 1 : 0;
  });

  let totalAvail = 0n;
  let totalUnavail = 0n;
  let totalOnHand = 0n;
  let staleCount = 0;
  let fefoEligibleCount = 0;
  let fefoEligibleAvail = 0n;

  let expCount = 0;
  let expAvail = 0n;
  let expUnavail = 0n;
  let expOnHand = 0n;

  let missCount = 0;
  let missAvail = 0n;
  let missUnavail = 0n;
  let missOnHand = 0n;

  let nearCount = 0;
  let nearAvail = 0n;
  let nearUnavail = 0n;
  let nearOnHand = 0n;

  const upcomingMap = new Map<
    string,
    { daysUntilExpiry: number; count: number; avail: bigint; unavail: bigint; onHand: bigint }
  >();

  for (const ev of evaluations) {
    const a = BigInt(ev.factual.availableQty);
    const u = BigInt(ev.factual.unavailableQty);
    const o = BigInt(ev.factual.onHandQty);

    totalAvail += a;
    totalUnavail += u;
    totalOnHand += o;
    if (ev.projectionReference.isStaleProjection === true) staleCount += 1;
    if (ev.factual.isFefoEligibleByExpiryAndStatus) {
      fefoEligibleCount += 1;
      fefoEligibleAvail += a;
    }

    if (ev.factual.missingExpiry) {
      missCount += 1;
      missAvail += a;
      missUnavail += u;
      missOnHand += o;
    } else if (ev.factual.isExpired) {
      expCount += 1;
      expAvail += a;
      expUnavail += u;
      expOnHand += o;
    } else {
      const date = ev.factual.expiryDate!;
      const bucket = upcomingMap.get(date) ?? {
        daysUntilExpiry: ev.factual.daysUntilExpiry!,
        count: 0,
        avail: 0n,
        unavail: 0n,
        onHand: 0n,
      };
      bucket.count += 1;
      bucket.avail += a;
      bucket.unavail += u;
      bucket.onHand += o;
      upcomingMap.set(date, bucket);
    }

    if (
      policySnapshot.nearExpiryThresholdDays !== null &&
      ev.riskClassification.classification === ExpiryClassification.NearExpiry
    ) {
      nearCount += 1;
      nearAvail += a;
      nearUnavail += u;
      nearOnHand += o;
    }
  }

  const upcomingByExpiryDate: readonly UpcomingExpiryBucket[] = Object.freeze(
    [...upcomingMap.entries()]
      .sort(([d1], [d2]) => compareIsoDateOnly(d1, d2))
      .map(([expiryDate, b]) =>
        Object.freeze({
          expiryDate,
          daysUntilExpiry: b.daysUntilExpiry,
          batchCount: b.count,
          availableQty: b.avail.toString(),
          unavailableQty: b.unavail.toString(),
          onHandQty: b.onHand.toString(),
        }),
      ),
  );

  return Object.freeze({
    tenantId: params.tenantId,
    businessDate,
    policySnapshot,
    totals: Object.freeze({
      evaluatedBatchCount: evaluations.length,
      totalAvailableQty: totalAvail.toString(),
      totalUnavailableQty: totalUnavail.toString(),
      totalOnHandQty: totalOnHand.toString(),
      staleProjectionCount: staleCount,
      fefoEligibleBatchCount: fefoEligibleCount,
      fefoEligibleAvailableQty: fefoEligibleAvail.toString(),
    }),
    expired: Object.freeze({
      batchCount: expCount,
      availableQty: expAvail.toString(),
      unavailableQty: expUnavail.toString(),
      onHandQty: expOnHand.toString(),
    }),
    missingExpiry: Object.freeze({
      batchCount: missCount,
      availableQty: missAvail.toString(),
      unavailableQty: missUnavail.toString(),
      onHandQty: missOnHand.toString(),
    }),
    upcomingByExpiryDate,
    nearExpirySummary:
      policySnapshot.nearExpiryThresholdDays !== null
        ? Object.freeze({
            batchCount: nearCount,
            availableQty: nearAvail.toString(),
            unavailableQty: nearUnavail.toString(),
            onHandQty: nearOnHand.toString(),
          })
        : null,
    evaluations: Object.freeze(evaluations),
    projectionCompleteness: params.projectionCompleteness ?? UNVERIFIED_BATCH_PROJECTION_COMPLETENESS,
  });
}

/**
 * Evidence-based read-only assessment of quarantine/release mutations.
 * Confirms `AvailabilityTransfer` remains blocked — zero alternative posting
 * or status-only workarounds are implemented.
 */
export function assessQuarantineReleaseSafety(): QuarantineReleaseSafetyAssessment {
  return Object.freeze({
    mutationSupported: false,
    status: 'blocked',
    blockers: Object.freeze([
      'server/modules/core-distribution/inventory/service.ts:591 explicitly rejects InventoryTransactionType.AvailabilityTransfer with INVALID_MOVEMENT_SEMANTICS.',
      'server/modules/core-distribution/inventory/router.ts:629 returns HTTP 501 NOT_IMPLEMENTED for POST /api/inventory/availability-transfers.',
      'Quarantine/release authorization model (batch:quarantine vs batch:release_quarantine dual-control) is unresolved pending explicit owner approval.',
    ]),
    requiredApprovals: Object.freeze([
      'Owner approval to enable paired AvailabilityOut/AvailabilityIn AvailabilityTransfer posting in StockLedgerService.',
      'Owner approval of quarantine/release RBAC & dual-control policy.',
      'Owner approval of expired-stock reversal disposition policy (Policy #6).',
    ]),
    alternativeWorkaroundPermitted: false,
  });
}
