/**
 * Pure, Deterministic Advisory Inter-Warehouse Transfer Quantity Planning
 * for DISTROVA Phase 2 (P3.7.4-C).
 *
 * DB-agnostic, isomorphic, strictly read-only, deterministic, and non-mutating.
 *
 * Reuses existing canonical P3.1–P3.7.4-B authorities without duplication:
 * - P3.7.4-A (`replenishmentPlanningContracts.ts`):
 *   `ADVISORY_PLANNING_NON_CLAIMS`, `buildPendingTransferIdentityKey`,
 *   `validateBatchAwarePendingTransferInput`, `validateDonorProtectionPolicyInput`,
 *   types
 * - P3.7.2-C1 (`planningContracts.ts`):
 *   `EvidenceCondition`, `PlanningOutcome`, `PlanningPolicyDomain`,
 *   `PolicyResolutionStatus`, `validatePlanningBatchPositionRef`,
 *   `validatePlanningEvaluationContext`, `validatePlanningEvidenceRecord`,
 *   `validatePolicyReference`, types
 * - P3.7.2-A (`transferContracts.ts`):
 *   `TransferAllocationId`, `TransferId`, `TransferTrackingMode`
 * - P3.4 (`batchInventory.ts`):
 *   `BatchId`, `BatchLifecycleStatus`, `ExpiryBoundaryPolicy`,
 *   `ExpiryClassification`, `deriveExpiryClassification`,
 *   `validateBatchIdentifierStrict`, `validateIsoDateOnly`
 * - P3.6 (`warehouse.ts`):
 *   `WarehouseAttributionRef`, `validateWarehouseAttributionRef`
 * - P3.3 (`inventory.ts`):
 *   `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.4-C):
 * - Pure deterministic advisory transfer-quantity evaluation ONLY.
 * - Does NOT reimplement FEFO: preserves caller-supplied `preOrderedFefoRank`
 *   from P3.4/P3.6.6 and delegates date-based expiry classification directly
 *   to P3.4 `deriveExpiryClassification`.
 * - NO transfer creation, dispatch authorization, reservation creation,
 *   stock posting, DB schemas, migrations, APIs, UI, or persisted policies.
 * - NO invented owner-policy defaults or silent null-to-zero coercion.
 * - NEVER calls `Date.now()`, `Math.random()`, `localeCompare()`, or reads
 *   host timezone. All quantities use exact `BigInt` scaled integer math
 *   (`QUANTITY_SCALE = 1000`).
 * - Preserves `WAREHOUSE_POSTING_DISABLED` and all upstream findings/blockers.
 */

import {
  BatchLifecycleStatus,
  deriveExpiryClassification,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import {
  EvidenceCondition,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  validatePlanningBatchPositionRef,
  validatePlanningEvaluationContext,
  validatePlanningEvidenceRecord,
  validatePolicyReference,
  type PlanningBatchPositionRef,
  type PlanningEvaluationContext,
  type PlanningEvidenceId,
  type PlanningEvidenceRecord,
  type PolicyId,
  type PolicyReference,
  type TransferPlanId,
} from './planningContracts.ts';
import {
  ADVISORY_PLANNING_NON_CLAIMS,
  buildPendingTransferIdentityKey,
  validateBatchAwarePendingTransferInput,
  validateDonorProtectionPolicyInput,
  type AdvisoryPlanningNonClaims,
  type AttributionScope,
  type BatchAwarePendingTransferInput,
  type DonorProtectionPolicyInput,
} from './replenishmentPlanningContracts.ts';
import type {
  TransferAllocationId,
  TransferId,
} from './transferContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Error / Reason Codes & Contracts
// ---------------------------------------------------------------------------

export enum TransferQuantityPlanCode {
  MalformedInput = 'TRF_PLAN_MALFORMED_INPUT',
  UnknownField = 'TRF_PLAN_UNKNOWN_FIELD',
  InvalidIdentity = 'TRF_PLAN_INVALID_IDENTITY',
  InvalidQuantity = 'TRF_PLAN_INVALID_QUANTITY',
  InvalidTimestamp = 'TRF_PLAN_INVALID_TIMESTAMP',
  TenantMismatch = 'TRF_PLAN_TENANT_MISMATCH',
  SameWarehouse = 'TRF_PLAN_SAME_WAREHOUSE',
  UnitMismatch = 'TRF_PLAN_UNIT_MISMATCH',
  ProductMismatch = 'TRF_PLAN_PRODUCT_MISMATCH',
  TrackingModeMismatch = 'TRF_PLAN_TRACKING_MODE_MISMATCH',
  LegacyAttributionBlocked = 'TRF_PLAN_LEGACY_ATTRIBUTION_BLOCKED',
  ReservationBasisViolation = 'TRF_PLAN_RESERVATION_BASIS_VIOLATION',
  OverReserved = 'TRF_PLAN_SOURCE_OVER_RESERVED',
  MissingNeed = 'TRF_PLAN_MISSING_DESTINATION_NEED',
  NeedNettingBasisUnspecified = 'TRF_PLAN_NEED_NETTING_BASIS_UNSPECIFIED',
  MissingSourceAvailability = 'TRF_PLAN_MISSING_SOURCE_AVAILABILITY',
  PolicyPending = 'TRF_PLAN_POLICY_PENDING',
  StaleEvidence = 'TRF_PLAN_STALE_EVIDENCE',
  InsufficientEvidence = 'TRF_PLAN_INSUFFICIENT_EVIDENCE',
  ConflictingEvidence = 'TRF_PLAN_CONFLICTING_EVIDENCE',
  DuplicatePendingTransfer = 'TRF_PLAN_DUPLICATE_PENDING_TRANSFER',
  DuplicateClaim = 'TRF_PLAN_DUPLICATE_CLAIM',
  ClaimScopeInvalid = 'TRF_PLAN_CLAIM_SCOPE_INVALID',
  DuplicateBatchCandidate = 'TRF_PLAN_DUPLICATE_BATCH_CANDIDATE',
  BatchEvidenceMissing = 'TRF_PLAN_BATCH_EVIDENCE_MISSING',
  BatchLifecycleIneligible = 'TRF_PLAN_BATCH_LIFECYCLE_INELIGIBLE',
  BatchExpiredExcluded = 'TRF_PLAN_BATCH_EXPIRED_EXCLUDED',
  BatchNearExpiryReviewRequired = 'TRF_PLAN_BATCH_NEAR_EXPIRY_REVIEW',
  BatchNearExpiryExcluded = 'TRF_PLAN_BATCH_NEAR_EXPIRY_EXCLUDED',
  BatchExpiryPolicyMissing = 'TRF_PLAN_BATCH_EXPIRY_POLICY_MISSING',
  FefoOrderPreserved = 'TRF_PLAN_FEFO_ORDER_PRESERVED',
  InboundPendingNetted = 'TRF_PLAN_INBOUND_PENDING_NETTED',
  SourceSurplusLimited = 'TRF_PLAN_SOURCE_SURPLUS_LIMITED',
  DestinationNeedLimited = 'TRF_PLAN_DESTINATION_NEED_LIMITED',
  RequestedCapLimited = 'TRF_PLAN_REQUESTED_CAP_LIMITED',
  BatchEligibilityLimited = 'TRF_PLAN_BATCH_ELIGIBILITY_LIMITED',
  ExistingClaimsLimited = 'TRF_PLAN_EXISTING_CLAIMS_LIMITED',
  NoTransferRequired = 'TRF_PLAN_NO_TRANSFER_REQUIRED',
  RecommendedTransfer = 'TRF_PLAN_RECOMMENDED_TRANSFER',
  OverflowGuard = 'TRF_PLAN_QUANTITY_OVERFLOW',
}

export type TransferLimitingConstraint =
  | 'SOURCE_SURPLUS'
  | 'DESTINATION_NEED'
  | 'REQUESTED_CAP'
  | 'BATCH_ELIGIBILITY'
  | 'EXISTING_CLAIMS'
  | 'NONE';

export interface TransferSourceEvidenceInput {
  readonly physicalAvailableQty: string | null;
  readonly activeReservedQty: string | null;
  readonly reservationSubtractedOnce: true;
  readonly attributionScope: AttributionScope;
  readonly availabilityEvidence: PlanningEvidenceRecord;
  readonly reservationEvidence: PlanningEvidenceRecord;
  readonly protectionPolicy: DonorProtectionPolicyInput;
}

export interface TransferDestinationEvidenceInput {
  readonly attributionScope: AttributionScope;
  readonly availabilityEvidence: PlanningEvidenceRecord;
}

export interface SourceBatchEligibilityEvidence {
  readonly batchId: BatchId;
  readonly allocationId: TransferAllocationId;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiryDate: string | null;
  readonly eligibleAvailableQty: string;
  readonly evidence: PlanningEvidenceRecord;
  /** Caller-supplied P3.4/P3.6.6 FEFO rank (never reimplemented here). */
  readonly preOrderedFefoRank: number | null;
}

export interface TransferExpiryEvaluationPolicy {
  readonly businessDate: string;
  readonly boundaryPolicy: ExpiryBoundaryPolicy;
  readonly nearExpiryThresholdDays: number | null;
  /** Explicitly null when owner policy on near-expiry transfers is unresolved. */
  readonly allowNearExpiryTransfer: boolean | null;
}

export interface ExclusiveTransferClaimInput {
  readonly claimId: string;
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly claimedQty: string;
  readonly evidenceId: PlanningEvidenceId;
}

export interface TransferQuantityPlanInput {
  readonly planId: TransferPlanId;
  readonly evaluationContext: PlanningEvaluationContext;
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly destinationWarehouse: WarehouseAttributionRef;
  readonly position: PlanningBatchPositionRef;
  readonly requestedTransferQty: string | null;
  readonly destinationNeedQty: string | null;
  /**
   * Explicitly states whether `destinationNeedQty` already accounts for
   * destination inbound pending transfers. Required (`true | false`) whenever
   * destination inbound pending transfers are supplied.
   */
  readonly destinationNeedAlreadyNetOfInboundPending: boolean | null;
  readonly sourceEvidence: TransferSourceEvidenceInput;
  readonly destinationEvidence: TransferDestinationEvidenceInput;
  readonly pendingTransfers: readonly BatchAwarePendingTransferInput[];
  readonly sourceBatchEligibility: readonly SourceBatchEligibilityEvidence[];
  readonly expiryEvaluationPolicy: TransferExpiryEvaluationPolicy | null;
  readonly existingClaims: readonly ExclusiveTransferClaimInput[];
  readonly transferPolicyRef: PolicyReference;
  readonly batchEligibilityPolicyRef: PolicyReference;
}

export interface AdvisoryTransferBatchAllocation {
  readonly allocationId: TransferAllocationId;
  readonly batchId: BatchId;
  readonly expiryDate: string | null;
  readonly preOrderedFefoRank: number | null;
  readonly expiryClassification: ExpiryClassification;
  readonly proposedQty: string;
  readonly evidenceId: PlanningEvidenceId;
  readonly isReservation: false;
  readonly isApprovedAllocation: false;
  readonly isDispatchAuthorized: false;
}

export interface ExcludedTransferBatchRef {
  readonly batchId: BatchId;
  readonly allocationId: TransferAllocationId;
  readonly quantity: string;
  readonly reason: TransferQuantityPlanCode;
}

export interface TransferQuantityBreakdown {
  readonly requestedTransferQty: string | null;
  readonly destinationNeedQty: string | null;
  readonly destinationInboundPendingQty: string | null;
  readonly effectiveDestinationNeedQty: string | null;
  readonly sourceNetAvailableQty: string | null;
  readonly sourceOutboundPendingQty: string | null;
  readonly sourceProtectedBufferQty: string | null;
  readonly sourceExistingClaimedQty: string | null;
  readonly eligibleSourceSurplusQty: string | null;
  readonly batchEligibleQty: string | null;
  readonly recommendedTransferQty: string | null;
  readonly rejectedShortfallQty: string | null;
  readonly reviewRequiredQty: string | null;
}

export interface TransferQuantityPlanReason {
  readonly code: TransferQuantityPlanCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly message: string;
  readonly evidenceIds: readonly PlanningEvidenceId[];
  readonly policyId: PolicyId | null;
}

export interface TransferQuantityPlanResult {
  readonly planId: TransferPlanId | null;
  readonly outcome: PlanningOutcome;
  readonly limitingConstraint: TransferLimitingConstraint | null;
  readonly sourceWarehouse: WarehouseAttributionRef | null;
  readonly destinationWarehouse: WarehouseAttributionRef | null;
  readonly position: PlanningBatchPositionRef | null;
  readonly quantities: TransferQuantityBreakdown;
  readonly proposedBatchAllocations: readonly AdvisoryTransferBatchAllocation[];
  readonly excludedBatches: readonly ExcludedTransferBatchRef[];
  readonly includedPendingTransferRefs: readonly TransferId[];
  readonly policyRefs: readonly PolicyReference[];
  readonly reasons: readonly TransferQuantityPlanReason[];
  readonly nonClaims: AdvisoryPlanningNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date.now(), Zero localeCompare(), Zero Floats)
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const STRICT_PRINTABLE_ASCII_NO_EDGE_WS = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const ISO_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

const VALID_BATCH_STATUSES = new Set<string>(Object.values(BatchLifecycleStatus));
const ALLOWED_TRANSFER_POLICY_DOMAINS = new Set<PlanningPolicyDomain>([
  PlanningPolicyDomain.TransferPriority,
  PlanningPolicyDomain.TransferApproval,
]);

const ALLOWED_INPUT_KEYS = new Set([
  'planId',
  'evaluationContext',
  'sourceWarehouse',
  'destinationWarehouse',
  'position',
  'requestedTransferQty',
  'destinationNeedQty',
  'destinationNeedAlreadyNetOfInboundPending',
  'sourceEvidence',
  'destinationEvidence',
  'pendingTransfers',
  'sourceBatchEligibility',
  'expiryEvaluationPolicy',
  'existingClaims',
  'transferPolicyRef',
  'batchEligibilityPolicyRef',
]);
const ALLOWED_SOURCE_EV_KEYS = new Set([
  'physicalAvailableQty',
  'activeReservedQty',
  'reservationSubtractedOnce',
  'attributionScope',
  'availabilityEvidence',
  'reservationEvidence',
  'protectionPolicy',
]);
const ALLOWED_DEST_EV_KEYS = new Set(['attributionScope', 'availabilityEvidence']);
const ALLOWED_BATCH_ELIG_KEYS = new Set([
  'batchId',
  'allocationId',
  'lifecycleStatus',
  'expiryDate',
  'eligibleAvailableQty',
  'evidence',
  'preOrderedFefoRank',
]);
const ALLOWED_EXPIRY_POLICY_KEYS = new Set([
  'businessDate',
  'boundaryPolicy',
  'nearExpiryThresholdDays',
  'allowNearExpiryTransfer',
]);
const ALLOWED_CLAIM_KEYS = new Set([
  'claimId',
  'sourceWarehouse',
  'productId',
  'batchId',
  'claimedQty',
  'evidenceId',
]);

const OUTCOME_PRIORITY: Readonly<Record<PlanningOutcome, number>> = {
  [PlanningOutcome.Blocked]: 6,
  [PlanningOutcome.ConflictingEvidence]: 5,
  [PlanningOutcome.StaleEvidence]: 4,
  [PlanningOutcome.InsufficientEvidence]: 3,
  [PlanningOutcome.PolicyPending]: 2,
  [PlanningOutcome.ReadyForReview]: 1,
};

const EMPTY_QUANTITIES: TransferQuantityBreakdown = Object.freeze({
  requestedTransferQty: null,
  destinationNeedQty: null,
  destinationInboundPendingQty: null,
  effectiveDestinationNeedQty: null,
  sourceNetAvailableQty: null,
  sourceOutboundPendingQty: null,
  sourceProtectedBufferQty: null,
  sourceExistingClaimedQty: null,
  eligibleSourceSurplusQty: null,
  batchEligibleQty: null,
  recommendedTransferQty: null,
  rejectedShortfallQty: null,
  reviewRequiredQty: null,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function utf16Compare(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isStrictId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 128 &&
    !CONTROL_CHAR_PATTERN.test(raw) &&
    STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)
  );
}

function isStrictIsoDatetime(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const m = ISO_DATETIME_PATTERN.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const s = Number(m[6]);
  const tz = m[8];
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return false;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== mo - 1 ||
    probe.getUTCDate() !== d
  ) {
    return false;
  }
  if (tz !== 'Z') {
    const tzh = Number(tz.slice(1, 3));
    const tzm = Number(tz.slice(4, 6));
    if (tzh > 23 || tzm > 59) return false;
  }
  return true;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function pushReason(
  reasons: TransferQuantityPlanReason[],
  code: TransferQuantityPlanCode,
  severity: 'blocking' | 'warning' | 'info',
  message: string,
  options?: {
    readonly evidenceIds?: readonly PlanningEvidenceId[];
    readonly policyId?: PolicyId | null;
  },
): void {
  const uniqueIds = options?.evidenceIds
    ? Array.from(new Set(options.evidenceIds)).sort(utf16Compare)
    : [];
  reasons.push({
    code,
    severity,
    message,
    evidenceIds: uniqueIds,
    policyId: options?.policyId ?? null,
  });
}

function sortReasons(
  reasons: readonly TransferQuantityPlanReason[],
): readonly TransferQuantityPlanReason[] {
  return [...reasons].sort((a, b) => {
    const c = utf16Compare(a.code, b.code);
    if (c !== 0) return c;
    return utf16Compare(a.message, b.message);
  });
}

function escalate(current: PlanningOutcome, next: PlanningOutcome): PlanningOutcome {
  return OUTCOME_PRIORITY[next] > OUTCOME_PRIORITY[current] ? next : current;
}

function collectUniquePolicies(refs: readonly (PolicyReference | null)[]): readonly PolicyReference[] {
  const byKey = new Map<string, PolicyReference>();
  for (const ref of refs) {
    if (ref === null) continue;
    const key = `${ref.policyId.length}:${ref.policyId}|${ref.policyDomain.length}:${ref.policyDomain}`;
    if (!byKey.has(key)) byKey.set(key, ref);
  }
  return Array.from(byKey.entries())
    .sort((a, b) => utf16Compare(a[0], b[0]))
    .map((e) => e[1]);
}

function checkUnknownKeys(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  reasons: TransferQuantityPlanReason[],
): boolean {
  let bad = false;
  for (const key of Object.keys(raw).sort(utf16Compare)) {
    if (!allowed.has(key)) {
      bad = true;
      pushReason(
        reasons,
        TransferQuantityPlanCode.UnknownField,
        'blocking',
        `Unexpected field "${prefix ? `${prefix}.${key}` : key}" is not allowed.`,
      );
    }
  }
  return bad;
}

function parseNonNegScaled(
  raw: unknown,
  field: string,
  reasons: TransferQuantityPlanReason[],
): bigint | null {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName: field });
  if (!res.valid) {
    pushReason(reasons, TransferQuantityPlanCode.InvalidQuantity, 'blocking', res.message);
    return null;
  }
  const bi = BigInt(res.value);
  if (bi > MAX_INVENTORY_SCALED_QUANTITY) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.OverflowGuard,
      'blocking',
      `${field} exceeds MAX_INVENTORY_SCALED_QUANTITY.`,
    );
    return null;
  }
  return bi;
}

function inspectEvidence(
  raw: unknown,
  field: string,
  expectedEvaluatedAt: string | null,
  allowedSourceTypes: readonly PlanningEvidenceRecord['sourceType'][],
  reasons: TransferQuantityPlanReason[],
): { readonly record: PlanningEvidenceRecord | null; readonly worst: PlanningOutcome } {
  const res = validatePlanningEvidenceRecord(
    raw,
    expectedEvaluatedAt ?? undefined,
    allowedSourceTypes,
  );
  if (!res.valid) {
    const code =
      res.code === 'PLANNING_STALE_EVIDENCE'
        ? TransferQuantityPlanCode.StaleEvidence
        : res.code === 'PLANNING_CONFLICTING_EVIDENCE'
          ? TransferQuantityPlanCode.ConflictingEvidence
          : res.code === 'PLANNING_INVALID_TIMESTAMP'
            ? TransferQuantityPlanCode.InvalidTimestamp
            : TransferQuantityPlanCode.InsufficientEvidence;
    const outcome =
      code === TransferQuantityPlanCode.StaleEvidence
        ? PlanningOutcome.StaleEvidence
        : code === TransferQuantityPlanCode.ConflictingEvidence
          ? PlanningOutcome.ConflictingEvidence
          : code === TransferQuantityPlanCode.InvalidTimestamp
            ? PlanningOutcome.Blocked
            : PlanningOutcome.InsufficientEvidence;
    pushReason(reasons, code, 'blocking', `${field}: ${res.message}`);
    return { record: null, worst: outcome };
  }
  const rec = res.value;
  let worst = PlanningOutcome.ReadyForReview;
  if (
    rec.completeness === EvidenceCondition.Conflicting ||
    rec.freshness === EvidenceCondition.Conflicting ||
    rec.conflictsWithEvidenceIds.length > 0
  ) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.ConflictingEvidence,
      'blocking',
      `${field} ("${rec.evidenceId}") reports conflicting evidence.`,
      { evidenceIds: [rec.evidenceId, ...rec.conflictsWithEvidenceIds] },
    );
    worst = escalate(worst, PlanningOutcome.ConflictingEvidence);
  }
  if (rec.freshness === EvidenceCondition.Stale) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.StaleEvidence,
      'blocking',
      `${field} ("${rec.evidenceId}") is stale.`,
      { evidenceIds: [rec.evidenceId] },
    );
    worst = escalate(worst, PlanningOutcome.StaleEvidence);
  } else if (rec.freshness !== EvidenceCondition.Verified) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.InsufficientEvidence,
      'blocking',
      `${field} ("${rec.evidenceId}") freshness is "${rec.freshness}" (requires VERIFIED).`,
      { evidenceIds: [rec.evidenceId] },
    );
    worst = escalate(worst, PlanningOutcome.InsufficientEvidence);
  }
  if (rec.completeness !== EvidenceCondition.Verified && rec.completeness !== EvidenceCondition.Conflicting) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.InsufficientEvidence,
      'blocking',
      `${field} ("${rec.evidenceId}") completeness is "${rec.completeness}" (requires VERIFIED).`,
      { evidenceIds: [rec.evidenceId] },
    );
    worst = escalate(worst, PlanningOutcome.InsufficientEvidence);
  }
  return { record: rec, worst };
}

function finalizeBlocked(
  planId: TransferPlanId | null,
  outcome: PlanningOutcome,
  sourceWarehouse: WarehouseAttributionRef | null,
  destinationWarehouse: WarehouseAttributionRef | null,
  position: PlanningBatchPositionRef | null,
  policyRefs: readonly PolicyReference[],
  reasons: readonly TransferQuantityPlanReason[],
  quantities: TransferQuantityBreakdown = EMPTY_QUANTITIES,
  excludedBatches: readonly ExcludedTransferBatchRef[] = [],
  includedPendingTransferRefs: readonly TransferId[] = [],
): TransferQuantityPlanResult {
  return deepFreeze({
    planId,
    outcome,
    limitingConstraint: null,
    sourceWarehouse,
    destinationWarehouse,
    position,
    quantities,
    proposedBatchAllocations: [],
    excludedBatches,
    includedPendingTransferRefs,
    policyRefs,
    reasons: sortReasons(reasons),
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// Public Pure Deterministic Planner
// ---------------------------------------------------------------------------

/**
 * Evaluates an advisory inter-warehouse transfer quantity plan reusing P3.7.4-A
 * validators, P3.7.2-C1 evidence/policy contracts, and P3.4
 * `deriveExpiryClassification` (never reimplements FEFO or mutates state).
 */
export function planInterWarehouseTransferQuantity(rawInput: unknown): TransferQuantityPlanResult {
  const reasons: TransferQuantityPlanReason[] = [];
  if (!isPlainObject(rawInput)) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.MalformedInput,
      'blocking',
      'TransferQuantityPlanInput must be a plain object.',
    );
    return finalizeBlocked(null, PlanningOutcome.Blocked, null, null, null, [], reasons);
  }

  let outcome = PlanningOutcome.ReadyForReview;
  if (checkUnknownKeys(rawInput, ALLOWED_INPUT_KEYS, '', reasons)) {
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }

  const planId = isStrictId(rawInput.planId) ? (rawInput.planId as TransferPlanId) : null;
  if (planId === null) {
    pushReason(reasons, TransferQuantityPlanCode.InvalidIdentity, 'blocking', 'planId is invalid.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }

  let ctx: PlanningEvaluationContext | null = null;
  const ctxRes = validatePlanningEvaluationContext(rawInput.evaluationContext);
  if (!ctxRes.valid) {
    pushReason(reasons, TransferQuantityPlanCode.InvalidTimestamp, 'blocking', ctxRes.message);
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else if (!isStrictIsoDatetime(ctxRes.value.evaluatedAt)) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.InvalidTimestamp,
      'blocking',
      'evaluationContext.evaluatedAt must be a strict calendar-valid ISO-8601 timestamp.',
    );
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else {
    ctx = ctxRes.value;
  }

  const srcWhRes = validateWarehouseAttributionRef(rawInput.sourceWarehouse);
  const dstWhRes = validateWarehouseAttributionRef(rawInput.destinationWarehouse);
  const srcWh = srcWhRes.valid ? srcWhRes.value : null;
  const dstWh = dstWhRes.valid ? dstWhRes.value : null;
  if (!srcWhRes.valid) {
    pushReason(reasons, TransferQuantityPlanCode.InvalidIdentity, 'blocking', srcWhRes.message);
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }
  if (!dstWhRes.valid) {
    pushReason(reasons, TransferQuantityPlanCode.InvalidIdentity, 'blocking', dstWhRes.message);
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }
  if (ctx !== null && srcWh !== null && srcWh.tenantId !== ctx.tenantId) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.TenantMismatch,
      'blocking',
      `sourceWarehouse tenantId "${srcWh.tenantId}" does not match context tenantId "${ctx.tenantId}".`,
    );
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }
  if (ctx !== null && dstWh !== null && dstWh.tenantId !== ctx.tenantId) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.TenantMismatch,
      'blocking',
      `destinationWarehouse tenantId "${dstWh.tenantId}" does not match context tenantId "${ctx.tenantId}".`,
    );
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }
  if (srcWh !== null && dstWh !== null && srcWh.warehouseId === dstWh.warehouseId && srcWh.tenantId === dstWh.tenantId) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.SameWarehouse,
      'blocking',
      `sourceWarehouse and destinationWarehouse cannot both be "${srcWh.warehouseId}".`,
    );
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }

  const posRes = validatePlanningBatchPositionRef(rawInput.position);
  const pos = posRes.valid ? posRes.value : null;
  if (!posRes.valid) {
    pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', posRes.message);
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }

  // Policy references (transfer + batch eligibility)
  const trfPolRes = validatePolicyReference(rawInput.transferPolicyRef);
  const batchPolRes = validatePolicyReference(rawInput.batchEligibilityPolicyRef);
  const trfPol = trfPolRes.valid ? trfPolRes.value : null;
  const batchPol = batchPolRes.valid ? batchPolRes.value : null;
  if (!trfPolRes.valid) {
    pushReason(reasons, TransferQuantityPlanCode.PolicyPending, 'blocking', trfPolRes.message);
    outcome = escalate(outcome, PlanningOutcome.PolicyPending);
  } else {
    if (!ALLOWED_TRANSFER_POLICY_DOMAINS.has(trfPolRes.value.policyDomain)) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.InvalidIdentity,
        'blocking',
        `Unsupported transferPolicyRef.policyDomain "${trfPolRes.value.policyDomain}".`,
        { policyId: trfPolRes.value.policyId },
      );
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    }
    if (trfPolRes.value.status !== PolicyResolutionStatus.Resolved) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.PolicyPending,
        'blocking',
        `transferPolicyRef "${trfPolRes.value.policyId}" is "${trfPolRes.value.status}".`,
        { policyId: trfPolRes.value.policyId },
      );
      outcome = escalate(outcome, PlanningOutcome.PolicyPending);
    }
  }
  if (!batchPolRes.valid) {
    pushReason(reasons, TransferQuantityPlanCode.PolicyPending, 'blocking', batchPolRes.message);
    outcome = escalate(outcome, PlanningOutcome.PolicyPending);
  } else {
    if (batchPolRes.value.policyDomain !== PlanningPolicyDomain.BatchEligibility) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.InvalidIdentity,
        'blocking',
        `batchEligibilityPolicyRef.policyDomain must be "batch_eligibility_policy".`,
        { policyId: batchPolRes.value.policyId },
      );
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    }
    if (batchPolRes.value.status !== PolicyResolutionStatus.Resolved) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.PolicyPending,
        'blocking',
        `batchEligibilityPolicyRef "${batchPolRes.value.policyId}" is "${batchPolRes.value.status}".`,
        { policyId: batchPolRes.value.policyId },
      );
      outcome = escalate(outcome, PlanningOutcome.PolicyPending);
    }
  }

  // Optional requested cap & explicit destination need
  let requestedCap: bigint | null = null;
  if (rawInput.requestedTransferQty !== null) {
    requestedCap = parseNonNegScaled(rawInput.requestedTransferQty, 'requestedTransferQty', reasons);
    if (requestedCap === null) outcome = escalate(outcome, PlanningOutcome.Blocked);
  }
  let destNeed: bigint | null = null;
  if (rawInput.destinationNeedQty === null) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.MissingNeed,
      'blocking',
      'destinationNeedQty is null; transfer quantity cannot be planned without explicit destination need.',
    );
    outcome = escalate(outcome, PlanningOutcome.InsufficientEvidence);
  } else {
    destNeed = parseNonNegScaled(rawInput.destinationNeedQty, 'destinationNeedQty', reasons);
    if (destNeed === null) outcome = escalate(outcome, PlanningOutcome.Blocked);
  }
  if (
    rawInput.destinationNeedAlreadyNetOfInboundPending !== null &&
    typeof rawInput.destinationNeedAlreadyNetOfInboundPending !== 'boolean'
  ) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.MalformedInput,
      'blocking',
      'destinationNeedAlreadyNetOfInboundPending must be boolean or null.',
    );
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }

  // Source evidence validation (reuses P3.7.4-A DonorProtectionPolicyInput validator)
  let sourcePhysAvail: bigint | null = null;
  let sourceActiveResv: bigint | null = null;
  let sourceNetAvail: bigint | null = null;
  let sourceBuffer: bigint | null = null;
  let sourceProtPol: PolicyReference | null = null;
  const expectedEvalAt = ctx?.evaluatedAt ?? null;

  if (!isPlainObject(rawInput.sourceEvidence)) {
    pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', 'sourceEvidence must be a plain object.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else {
    const se = rawInput.sourceEvidence;
    if (checkUnknownKeys(se, ALLOWED_SOURCE_EV_KEYS, 'sourceEvidence', reasons)) {
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    }
    if (se.reservationSubtractedOnce !== true) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.ReservationBasisViolation,
        'blocking',
        'sourceEvidence.reservationSubtractedOnce must literally be true.',
      );
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    }
    if (se.attributionScope === 'legacy_unassigned') {
      pushReason(
        reasons,
        TransferQuantityPlanCode.LegacyAttributionBlocked,
        'blocking',
        'legacy_unassigned source stock cannot be used for inter-warehouse transfer planning.',
      );
      outcome = escalate(outcome, PlanningOutcome.InsufficientEvidence);
    } else if (se.attributionScope !== 'attributed') {
      pushReason(
        reasons,
        TransferQuantityPlanCode.MalformedInput,
        'blocking',
        'sourceEvidence.attributionScope must be "attributed" or "legacy_unassigned".',
      );
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    }
    const sa = inspectEvidence(se.availabilityEvidence, 'sourceEvidence.availabilityEvidence', expectedEvalAt, ['stock_projection'], reasons);
    const sr = inspectEvidence(se.reservationEvidence, 'sourceEvidence.reservationEvidence', expectedEvalAt, ['reservation_snapshot'], reasons);
    outcome = escalate(outcome, sa.worst);
    outcome = escalate(outcome, sr.worst);

    if (se.physicalAvailableQty === null || se.activeReservedQty === null) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.MissingSourceAvailability,
        'blocking',
        'sourceEvidence.physicalAvailableQty and activeReservedQty must both be non-null.',
      );
      outcome = escalate(outcome, PlanningOutcome.InsufficientEvidence);
    } else {
      sourcePhysAvail = parseNonNegScaled(se.physicalAvailableQty, 'sourceEvidence.physicalAvailableQty', reasons);
      sourceActiveResv = parseNonNegScaled(se.activeReservedQty, 'sourceEvidence.activeReservedQty', reasons);
      if (sourcePhysAvail === null || sourceActiveResv === null) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      } else if (sourceActiveResv > sourcePhysAvail) {
        pushReason(
          reasons,
          TransferQuantityPlanCode.OverReserved,
          'blocking',
          `Source activeReservedQty (${sourceActiveResv.toString()}) exceeds physicalAvailableQty (${sourcePhysAvail.toString()}).`,
          { evidenceIds: sa.record ? [sa.record.evidenceId] : [] },
        );
        outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
      } else {
        sourceNetAvail = sourcePhysAvail - sourceActiveResv;
      }
    }

    const protRes = validateDonorProtectionPolicyInput(se.protectionPolicy);
    if (!protRes.valid) {
      const nextOut =
        protRes.outcome === 'POLICY_PENDING' ? PlanningOutcome.PolicyPending : PlanningOutcome.Blocked;
      outcome = escalate(outcome, nextOut);
      pushReason(
        reasons,
        protRes.outcome === 'POLICY_PENDING'
          ? TransferQuantityPlanCode.PolicyPending
          : TransferQuantityPlanCode.MalformedInput,
        'blocking',
        `sourceEvidence.protectionPolicy: ${protRes.issues[0]?.message ?? protRes.outcome}`,
      );
    } else {
      sourceProtPol = protRes.value.policyRef;
      if (pos !== null && protRes.value.baseUnitId !== pos.baseUnitId) {
        pushReason(
          reasons,
          TransferQuantityPlanCode.UnitMismatch,
          'blocking',
          `sourceEvidence.protectionPolicy.baseUnitId "${protRes.value.baseUnitId}" does not match position.baseUnitId "${pos.baseUnitId}".`,
        );
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      }
      sourceBuffer = BigInt(protRes.value.protectedBufferQty!);
    }
  }

  // Destination evidence validation
  if (!isPlainObject(rawInput.destinationEvidence)) {
    pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', 'destinationEvidence must be a plain object.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else {
    const de = rawInput.destinationEvidence;
    if (checkUnknownKeys(de, ALLOWED_DEST_EV_KEYS, 'destinationEvidence', reasons)) {
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    }
    if (de.attributionScope === 'legacy_unassigned') {
      pushReason(
        reasons,
        TransferQuantityPlanCode.LegacyAttributionBlocked,
        'blocking',
        'legacy_unassigned destination attribution cannot be used for inter-warehouse transfer planning.',
      );
      outcome = escalate(outcome, PlanningOutcome.InsufficientEvidence);
    } else if (de.attributionScope !== 'attributed') {
      pushReason(
        reasons,
        TransferQuantityPlanCode.MalformedInput,
        'blocking',
        'destinationEvidence.attributionScope must be "attributed" or "legacy_unassigned".',
      );
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    }
    const da = inspectEvidence(de.availabilityEvidence, 'destinationEvidence.availabilityEvidence', expectedEvalAt, ['stock_projection'], reasons);
    outcome = escalate(outcome, da.worst);
  }

  // Pending transfers (reuses P3.7.4-A validator + collision-free composite key)
  let sourceOutboundPending = 0n;
  let destInboundPending = 0n;
  const includedPendingIds: TransferId[] = [];
  if (!Array.isArray(rawInput.pendingTransfers)) {
    pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', 'pendingTransfers must be an array.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else {
    const seenTransferKeys = new Set<string>();
    for (let i = 0; i < rawInput.pendingTransfers.length; i += 1) {
      const ptRes = validateBatchAwarePendingTransferInput(
        rawInput.pendingTransfers[i],
        expectedEvalAt ?? undefined,
      );
      if (!ptRes.valid) {
        const mapped =
          ptRes.outcome === 'STALE_EVIDENCE'
            ? PlanningOutcome.StaleEvidence
            : ptRes.outcome === 'CONFLICTING_EVIDENCE'
              ? PlanningOutcome.ConflictingEvidence
              : ptRes.outcome === 'INSUFFICIENT_EVIDENCE'
                ? PlanningOutcome.InsufficientEvidence
                : PlanningOutcome.Blocked;
        outcome = escalate(outcome, mapped);
        pushReason(
          reasons,
          mapped === PlanningOutcome.StaleEvidence
            ? TransferQuantityPlanCode.StaleEvidence
            : mapped === PlanningOutcome.ConflictingEvidence
              ? TransferQuantityPlanCode.ConflictingEvidence
              : TransferQuantityPlanCode.InsufficientEvidence,
          'blocking',
          `pendingTransfers[${i}]: ${ptRes.issues[0]?.message ?? ptRes.outcome}`,
        );
        continue;
      }
      const pt = ptRes.value;
      if (ctx !== null && pt.ref.warehouse.tenantId !== ctx.tenantId) {
        pushReason(
          reasons,
          TransferQuantityPlanCode.TenantMismatch,
          'blocking',
          `pendingTransfers[${i}] tenantId "${pt.ref.warehouse.tenantId}" does not match context tenantId "${ctx.tenantId}".`,
        );
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (pos !== null) {
        if (pt.ref.productId !== pos.productId) {
          pushReason(reasons, TransferQuantityPlanCode.ProductMismatch, 'blocking', `pendingTransfers[${i}] productId mismatch.`);
          outcome = escalate(outcome, PlanningOutcome.Blocked);
          continue;
        }
        if (pt.baseUnitId !== pos.baseUnitId) {
          pushReason(reasons, TransferQuantityPlanCode.UnitMismatch, 'blocking', `pendingTransfers[${i}] baseUnitId mismatch.`);
          outcome = escalate(outcome, PlanningOutcome.Blocked);
          continue;
        }
        if (pt.trackingMode !== pos.trackingMode) {
          pushReason(reasons, TransferQuantityPlanCode.TrackingModeMismatch, 'blocking', `pendingTransfers[${i}] trackingMode mismatch.`);
          outcome = escalate(outcome, PlanningOutcome.Blocked);
          continue;
        }
      }
      const key = buildPendingTransferIdentityKey({
        transferId: pt.ref.transferId,
        direction: pt.ref.direction,
        warehouseId: pt.ref.warehouse.warehouseId,
        productId: pt.ref.productId,
        batchId: pt.batchId,
      });
      if (seenTransferKeys.has(key)) {
        pushReason(
          reasons,
          TransferQuantityPlanCode.DuplicatePendingTransfer,
          'blocking',
          `Duplicate pending transfer entry for "${pt.ref.transferId}".`,
        );
        outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
        continue;
      }
      seenTransferKeys.add(key);

      const batchMatches =
        pos === null || pos.trackingMode === 'non_batch' || pt.batchId === pos.batchId;
      if (!batchMatches) continue;

      const qty = BigInt(pt.ref.quantity);
      if (srcWh !== null && pt.ref.direction === 'outbound' && pt.ref.warehouse.warehouseId === srcWh.warehouseId) {
        sourceOutboundPending += qty;
        includedPendingIds.push(pt.ref.transferId);
      } else if (dstWh !== null && pt.ref.direction === 'inbound' && pt.ref.warehouse.warehouseId === dstWh.warehouseId) {
        destInboundPending += qty;
        includedPendingIds.push(pt.ref.transferId);
      }
    }
  }
  includedPendingIds.sort(utf16Compare);

  // Existing claims duplicate & source-deduction check
  let sourceExistingClaimed = 0n;
  if (!Array.isArray(rawInput.existingClaims)) {
    pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', 'existingClaims must be an array.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else {
    const seenClaims = new Set<string>();
    for (let i = 0; i < rawInput.existingClaims.length; i += 1) {
      const c = rawInput.existingClaims[i];
      if (!isPlainObject(c)) {
        pushReason(reasons, TransferQuantityPlanCode.ClaimScopeInvalid, 'blocking', `existingClaims[${i}] must be a plain object.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (checkUnknownKeys(c, ALLOWED_CLAIM_KEYS, `existingClaims[${i}]`, reasons)) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      }
      if (!isStrictId(c.claimId) || !isStrictId(c.evidenceId)) {
        pushReason(reasons, TransferQuantityPlanCode.ClaimScopeInvalid, 'blocking', `existingClaims[${i}] has invalid claimId or evidenceId.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (seenClaims.has(c.claimId)) {
        pushReason(
          reasons,
          TransferQuantityPlanCode.DuplicateClaim,
          'blocking',
          `Duplicate transfer claim "${c.claimId}".`,
          { evidenceIds: [c.evidenceId as PlanningEvidenceId] },
        );
        outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
        continue;
      }
      seenClaims.add(c.claimId);
      const cWhRes = validateWarehouseAttributionRef(c.sourceWarehouse);
      if (!cWhRes.valid) {
        pushReason(reasons, TransferQuantityPlanCode.ClaimScopeInvalid, 'blocking', cWhRes.message);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (ctx !== null && cWhRes.value.tenantId !== ctx.tenantId) {
        pushReason(
          reasons,
          TransferQuantityPlanCode.TenantMismatch,
          'blocking',
          `existingClaims[${i}] tenantId "${cWhRes.value.tenantId}" does not match context tenantId "${ctx.tenantId}".`,
        );
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      const cQty = parseNonNegScaled(c.claimedQty, `existingClaims[${i}].claimedQty`, reasons);
      if (cQty === null) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (
        srcWh !== null &&
        pos !== null &&
        cWhRes.value.warehouseId === srcWh.warehouseId &&
        c.productId === pos.productId &&
        (pos.trackingMode === 'non_batch' || c.batchId === null || c.batchId === pos.batchId)
      ) {
        sourceExistingClaimed += cQty;
      }
    }
  }

  // Inbound pending netting rule (explicit boolean required when inbound exists)
  let effectiveDestNeed: bigint | null = null;
  if (destNeed !== null) {
    if (destInboundPending > 0n && rawInput.destinationNeedAlreadyNetOfInboundPending === null) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.NeedNettingBasisUnspecified,
        'blocking',
        'destinationNeedAlreadyNetOfInboundPending must be explicitly true or false when inbound pending transfers exist.',
      );
      outcome = escalate(outcome, PlanningOutcome.InsufficientEvidence);
    } else if (destInboundPending > 0n && rawInput.destinationNeedAlreadyNetOfInboundPending === false) {
      effectiveDestNeed = destNeed > destInboundPending ? destNeed - destInboundPending : 0n;
      pushReason(
        reasons,
        TransferQuantityPlanCode.InboundPendingNetted,
        'info',
        `Netted destination inbound pending (${destInboundPending.toString()}) against destination need (${destNeed.toString()}) -> ${effectiveDestNeed.toString()}.`,
      );
    } else {
      effectiveDestNeed = destNeed;
    }
  }

  // Validate expiry evaluation policy (if provided)
  let expPolicy: TransferExpiryEvaluationPolicy | null = null;
  if (rawInput.expiryEvaluationPolicy !== null) {
    if (!isPlainObject(rawInput.expiryEvaluationPolicy)) {
      pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', 'expiryEvaluationPolicy must be a plain object or null.');
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    } else {
      const ep = rawInput.expiryEvaluationPolicy;
      if (checkUnknownKeys(ep, ALLOWED_EXPIRY_POLICY_KEYS, 'expiryEvaluationPolicy', reasons)) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      }
      const bDateRes = validateIsoDateOnly(ep.businessDate, 'expiryEvaluationPolicy.businessDate');
      if (!bDateRes.valid) {
        pushReason(reasons, TransferQuantityPlanCode.InvalidTimestamp, 'blocking', bDateRes.message);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      } else if (
        ep.boundaryPolicy !== ExpiryBoundaryPolicy.OnOrAfter &&
        ep.boundaryPolicy !== ExpiryBoundaryPolicy.After
      ) {
        pushReason(reasons, TransferQuantityPlanCode.BatchExpiryPolicyMissing, 'blocking', 'expiryEvaluationPolicy.boundaryPolicy is invalid.');
        outcome = escalate(outcome, PlanningOutcome.PolicyPending);
      } else if (
        ep.nearExpiryThresholdDays !== null &&
        (typeof ep.nearExpiryThresholdDays !== 'number' ||
          !Number.isInteger(ep.nearExpiryThresholdDays) ||
          ep.nearExpiryThresholdDays < 0)
      ) {
        pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', 'nearExpiryThresholdDays must be null or a non-negative integer.');
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      } else if (
        ep.allowNearExpiryTransfer !== null &&
        typeof ep.allowNearExpiryTransfer !== 'boolean'
      ) {
        pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', 'allowNearExpiryTransfer must be boolean or null.');
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      } else {
        expPolicy = {
          businessDate: bDateRes.value,
          boundaryPolicy: ep.boundaryPolicy,
          nearExpiryThresholdDays: ep.nearExpiryThresholdDays,
          allowNearExpiryTransfer: ep.allowNearExpiryTransfer,
        };
      }
    }
  }

  const policyRefs = collectUniquePolicies([trfPol, batchPol, sourceProtPol]);

  if (outcome !== PlanningOutcome.ReadyForReview) {
    return finalizeBlocked(
      planId,
      outcome,
      srcWh,
      dstWh,
      pos,
      policyRefs,
      reasons,
      {
        ...EMPTY_QUANTITIES,
        requestedTransferQty: requestedCap !== null ? requestedCap.toString() : null,
        destinationNeedQty: destNeed !== null ? destNeed.toString() : null,
        destinationInboundPendingQty: destInboundPending.toString(),
        effectiveDestinationNeedQty: effectiveDestNeed !== null ? effectiveDestNeed.toString() : null,
        sourceNetAvailableQty: sourceNetAvail !== null ? sourceNetAvail.toString() : null,
        sourceOutboundPendingQty: sourceOutboundPending.toString(),
        sourceProtectedBufferQty: sourceBuffer !== null ? sourceBuffer.toString() : null,
        sourceExistingClaimedQty: sourceExistingClaimed.toString(),
      },
      [],
      includedPendingIds,
    );
  }

  // Overflow guard on sums
  if (
    sourceOutboundPending > MAX_INVENTORY_SCALED_QUANTITY ||
    destInboundPending > MAX_INVENTORY_SCALED_QUANTITY ||
    sourceExistingClaimed > MAX_INVENTORY_SCALED_QUANTITY
  ) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.OverflowGuard,
      'blocking',
      'Pending transfer or existing claim totals exceed MAX_INVENTORY_SCALED_QUANTITY.',
    );
    return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
  }

  const rawSurplus = sourceNetAvail! - sourceOutboundPending - sourceBuffer! - sourceExistingClaimed;
  const eligibleSourceSurplus = rawSurplus > 0n ? rawSurplus : 0n;

  // Batch eligibility (delegates expiry strictly to P3.4 deriveExpiryClassification; never reimplements FEFO)
  const excludedBatches: ExcludedTransferBatchRef[] = [];
  interface EligibleBatch {
    readonly batchId: BatchId;
    readonly allocationId: TransferAllocationId;
    readonly expiryDate: string | null;
    readonly preOrderedFefoRank: number | null;
    readonly expiryClassification: ExpiryClassification;
    readonly qty: bigint;
    readonly evidenceId: PlanningEvidenceId;
  }
  const eligibleBatches: EligibleBatch[] = [];
  let batchEligibleTotal = 0n;
  let reviewRequiredTotal = 0n;

  if (!Array.isArray(rawInput.sourceBatchEligibility)) {
    pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', 'sourceBatchEligibility must be an array.');
    return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
  }

  if (pos!.trackingMode === 'batch_tracked') {
    if (rawInput.sourceBatchEligibility.length === 0) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.BatchEvidenceMissing,
        'blocking',
        'batch_tracked transfer planning requires explicit sourceBatchEligibility evidence.',
      );
      return finalizeBlocked(planId, PlanningOutcome.InsufficientEvidence, srcWh, dstWh, pos, policyRefs, reasons);
    }
    const seenBatches = new Set<string>();
    for (let i = 0; i < rawInput.sourceBatchEligibility.length; i += 1) {
      const b = rawInput.sourceBatchEligibility[i];
      if (!isPlainObject(b)) {
        pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', `sourceBatchEligibility[${i}] must be a plain object.`);
        return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
      }
      if (checkUnknownKeys(b, ALLOWED_BATCH_ELIG_KEYS, `sourceBatchEligibility[${i}]`, reasons)) {
        return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
      }
      const bIdRes = validateBatchIdentifierStrict(b.batchId, `sourceBatchEligibility[${i}].batchId`);
      if (!bIdRes.valid || !isStrictId(b.allocationId)) {
        pushReason(reasons, TransferQuantityPlanCode.InvalidIdentity, 'blocking', `sourceBatchEligibility[${i}] has invalid batchId or allocationId.`);
        return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
      }
      const batchId = bIdRes.value as BatchId;
      const allocationId = b.allocationId as TransferAllocationId;
      if (seenBatches.has(batchId)) {
        pushReason(reasons, TransferQuantityPlanCode.DuplicateBatchCandidate, 'blocking', `Duplicate batch candidate "${batchId}".`);
        return finalizeBlocked(planId, PlanningOutcome.ConflictingEvidence, srcWh, dstWh, pos, policyRefs, reasons);
      }
      seenBatches.add(batchId);

      const evCheck = inspectEvidence(
        b.evidence,
        `sourceBatchEligibility[${i}].evidence`,
        expectedEvalAt,
        ['batch_expiry_snapshot', 'batch_projection'],
        reasons,
      );
      if (evCheck.worst !== PlanningOutcome.ReadyForReview || evCheck.record === null) {
        return finalizeBlocked(planId, evCheck.worst, srcWh, dstWh, pos, policyRefs, reasons);
      }
      const qty = parseNonNegScaled(b.eligibleAvailableQty, `sourceBatchEligibility[${i}].eligibleAvailableQty`, reasons);
      if (qty === null) {
        return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
      }
      if (typeof b.lifecycleStatus !== 'string' || !VALID_BATCH_STATUSES.has(b.lifecycleStatus)) {
        pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', `Invalid lifecycleStatus on batch "${batchId}".`);
        return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
      }
      if (
        b.preOrderedFefoRank !== null &&
        (typeof b.preOrderedFefoRank !== 'number' || !Number.isInteger(b.preOrderedFefoRank) || b.preOrderedFefoRank < 0)
      ) {
        pushReason(reasons, TransferQuantityPlanCode.MalformedInput, 'blocking', `preOrderedFefoRank must be null or a non-negative integer on batch "${batchId}".`);
        return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
      }
      if (b.expiryDate !== null) {
        const expDateRes = validateIsoDateOnly(b.expiryDate, `sourceBatchEligibility[${i}].expiryDate`);
        if (!expDateRes.valid) {
          pushReason(reasons, TransferQuantityPlanCode.InvalidTimestamp, 'blocking', expDateRes.message);
          return finalizeBlocked(planId, PlanningOutcome.Blocked, srcWh, dstWh, pos, policyRefs, reasons);
        }
      }

      if (b.lifecycleStatus !== BatchLifecycleStatus.Active) {
        excludedBatches.push({
          batchId,
          allocationId,
          quantity: qty.toString(),
          reason: TransferQuantityPlanCode.BatchLifecycleIneligible,
        });
        pushReason(
          reasons,
          TransferQuantityPlanCode.BatchLifecycleIneligible,
          'info',
          `Excluded batch "${batchId}" with non-active lifecycle status "${b.lifecycleStatus}".`,
          { evidenceIds: [evCheck.record.evidenceId] },
        );
        continue;
      }

      let classification = ExpiryClassification.NoExpiry;
      if (b.expiryDate !== null) {
        if (expPolicy === null) {
          pushReason(
            reasons,
            TransferQuantityPlanCode.BatchExpiryPolicyMissing,
            'blocking',
            `expiryEvaluationPolicy is required to classify expiring batch "${batchId}".`,
            { evidenceIds: [evCheck.record.evidenceId] },
          );
          return finalizeBlocked(planId, PlanningOutcome.PolicyPending, srcWh, dstWh, pos, policyRefs, reasons, EMPTY_QUANTITIES, excludedBatches, includedPendingIds);
        }
        const expRes = deriveExpiryClassification({
          expiryDate: b.expiryDate as string,
          businessDate: expPolicy.businessDate,
          boundaryPolicy: expPolicy.boundaryPolicy,
          nearExpiryThresholdDays: expPolicy.nearExpiryThresholdDays,
        });
        if (!expRes.valid) {
          pushReason(
            reasons,
            TransferQuantityPlanCode.BatchExpiryPolicyMissing,
            'blocking',
            `deriveExpiryClassification failed for batch "${batchId}": ${expRes.message}`,
            { evidenceIds: [evCheck.record.evidenceId] },
          );
          return finalizeBlocked(planId, PlanningOutcome.PolicyPending, srcWh, dstWh, pos, policyRefs, reasons, EMPTY_QUANTITIES, excludedBatches, includedPendingIds);
        }
        classification = expRes.value.classification;
        if (classification === ExpiryClassification.Expired) {
          excludedBatches.push({
            batchId,
            allocationId,
            quantity: qty.toString(),
            reason: TransferQuantityPlanCode.BatchExpiredExcluded,
          });
          pushReason(
            reasons,
            TransferQuantityPlanCode.BatchExpiredExcluded,
            'info',
            `Excluded expired batch "${batchId}" (expiryDate ${b.expiryDate}).`,
            { evidenceIds: [evCheck.record.evidenceId] },
          );
          continue;
        }
        if (classification === ExpiryClassification.NearExpiry) {
          if (expPolicy.allowNearExpiryTransfer === false) {
            excludedBatches.push({
              batchId,
              allocationId,
              quantity: qty.toString(),
              reason: TransferQuantityPlanCode.BatchNearExpiryExcluded,
            });
            pushReason(
              reasons,
              TransferQuantityPlanCode.BatchNearExpiryExcluded,
              'info',
              `Excluded near-expiry batch "${batchId}" per explicit allowNearExpiryTransfer=false policy.`,
              { evidenceIds: [evCheck.record.evidenceId] },
            );
            continue;
          }
          if (expPolicy.allowNearExpiryTransfer === null) {
            reviewRequiredTotal += qty;
            excludedBatches.push({
              batchId,
              allocationId,
              quantity: qty.toString(),
              reason: TransferQuantityPlanCode.BatchNearExpiryReviewRequired,
            });
            pushReason(
              reasons,
              TransferQuantityPlanCode.BatchNearExpiryReviewRequired,
              'warning',
              `Held near-expiry batch "${batchId}" for human review (allowNearExpiryTransfer is null).`,
              { evidenceIds: [evCheck.record.evidenceId] },
            );
            continue;
          }
        }
      }

      if (qty > 0n) {
        batchEligibleTotal += qty;
        eligibleBatches.push({
          batchId,
          allocationId,
          expiryDate: b.expiryDate as string | null,
          preOrderedFefoRank: b.preOrderedFefoRank as number | null,
          expiryClassification: classification,
          qty,
          evidenceId: evCheck.record.evidenceId,
        });
      }
    }

    // Preserve caller-supplied P3.4 FEFO rank; fall back to deterministic UTF-16 batchId order
    eligibleBatches.sort((a, b) => {
      if (a.preOrderedFefoRank !== null && b.preOrderedFefoRank !== null) {
        if (a.preOrderedFefoRank !== b.preOrderedFefoRank) {
          return a.preOrderedFefoRank - b.preOrderedFefoRank;
        }
      } else if (a.preOrderedFefoRank !== null) {
        return -1;
      } else if (b.preOrderedFefoRank !== null) {
        return 1;
      }
      return utf16Compare(a.batchId, b.batchId);
    });
    if (eligibleBatches.some((b) => b.preOrderedFefoRank !== null)) {
      pushReason(
        reasons,
        TransferQuantityPlanCode.FefoOrderPreserved,
        'info',
        'Preserved caller-supplied preOrderedFefoRank ordering without reimplementing FEFO.',
      );
    }
  }

  // Compute recommended quantity strictly bounded by all constraints
  let recommended = effectiveDestNeed!;
  let limitingConstraint: TransferLimitingConstraint =
    effectiveDestNeed! === 0n ? 'NONE' : 'DESTINATION_NEED';

  if (eligibleSourceSurplus < recommended) {
    recommended = eligibleSourceSurplus;
    limitingConstraint =
      sourceExistingClaimed > 0n &&
      sourceNetAvail! - sourceOutboundPending - sourceBuffer! > eligibleSourceSurplus
        ? 'EXISTING_CLAIMS'
        : 'SOURCE_SURPLUS';
  }
  if (pos!.trackingMode === 'batch_tracked' && batchEligibleTotal < recommended) {
    recommended = batchEligibleTotal;
    limitingConstraint = 'BATCH_ELIGIBILITY';
  }
  if (requestedCap !== null && requestedCap < recommended) {
    recommended = requestedCap;
    limitingConstraint = 'REQUESTED_CAP';
  }

  // Allocate proposed advisory batch slices in preserved order
  const proposedAllocations: AdvisoryTransferBatchAllocation[] = [];
  if (pos!.trackingMode === 'batch_tracked' && recommended > 0n) {
    let remaining = recommended;
    for (const eb of eligibleBatches) {
      if (remaining === 0n) break;
      const take = eb.qty <= remaining ? eb.qty : remaining;
      proposedAllocations.push({
        allocationId: eb.allocationId,
        batchId: eb.batchId,
        expiryDate: eb.expiryDate,
        preOrderedFefoRank: eb.preOrderedFefoRank,
        expiryClassification: eb.expiryClassification,
        proposedQty: take.toString(),
        evidenceId: eb.evidenceId,
        isReservation: false,
        isApprovedAllocation: false,
        isDispatchAuthorized: false,
      });
      remaining -= take;
    }
  }

  const baseTarget = requestedCap !== null ? requestedCap : effectiveDestNeed!;
  const rawRejected = baseTarget > recommended ? baseTarget - recommended : 0n;
  const boundedReview =
    reviewRequiredTotal <= rawRejected ? reviewRequiredTotal : rawRejected;
  const rejectedShortfall = rawRejected - boundedReview;

  if (recommended === 0n) {
    pushReason(
      reasons,
      TransferQuantityPlanCode.NoTransferRequired,
      'info',
      `Recommended transfer quantity is 0 (limiting constraint: ${limitingConstraint}).`,
      { policyId: trfPol?.policyId ?? null },
    );
  } else {
    pushReason(
      reasons,
      TransferQuantityPlanCode.RecommendedTransfer,
      'info',
      `Recommended advisory transfer quantity is ${recommended.toString()} (limiting constraint: ${limitingConstraint}).`,
      { policyId: trfPol?.policyId ?? null },
    );
  }
  if (limitingConstraint === 'SOURCE_SURPLUS') {
    pushReason(
      reasons,
      TransferQuantityPlanCode.SourceSurplusLimited,
      'warning',
      `Transfer quantity capped by eligible source surplus (${eligibleSourceSurplus.toString()}).`,
    );
  } else if (limitingConstraint === 'EXISTING_CLAIMS') {
    pushReason(
      reasons,
      TransferQuantityPlanCode.ExistingClaimsLimited,
      'warning',
      `Transfer quantity capped after deducting existing source claims (${sourceExistingClaimed.toString()}).`,
    );
  } else if (limitingConstraint === 'BATCH_ELIGIBILITY') {
    pushReason(
      reasons,
      TransferQuantityPlanCode.BatchEligibilityLimited,
      'warning',
      `Transfer quantity capped by eligible source batch quantity (${batchEligibleTotal.toString()}).`,
    );
  } else if (limitingConstraint === 'REQUESTED_CAP') {
    pushReason(
      reasons,
      TransferQuantityPlanCode.RequestedCapLimited,
      'info',
      `Transfer quantity capped by explicit requestedTransferQty (${requestedCap!.toString()}).`,
    );
  } else if (limitingConstraint === 'DESTINATION_NEED') {
    pushReason(
      reasons,
      TransferQuantityPlanCode.DestinationNeedLimited,
      'info',
      `Transfer quantity equals effective destination need (${effectiveDestNeed!.toString()}).`,
    );
  }

  excludedBatches.sort((a, b) => utf16Compare(a.batchId, b.batchId));

  return deepFreeze({
    planId,
    outcome: PlanningOutcome.ReadyForReview,
    limitingConstraint,
    sourceWarehouse: srcWh,
    destinationWarehouse: dstWh,
    position: pos,
    quantities: {
      requestedTransferQty: requestedCap !== null ? requestedCap.toString() : null,
      destinationNeedQty: destNeed!.toString(),
      destinationInboundPendingQty: destInboundPending.toString(),
      effectiveDestinationNeedQty: effectiveDestNeed!.toString(),
      sourceNetAvailableQty: sourceNetAvail!.toString(),
      sourceOutboundPendingQty: sourceOutboundPending.toString(),
      sourceProtectedBufferQty: sourceBuffer!.toString(),
      sourceExistingClaimedQty: sourceExistingClaimed.toString(),
      eligibleSourceSurplusQty: eligibleSourceSurplus.toString(),
      batchEligibleQty: pos!.trackingMode === 'batch_tracked' ? batchEligibleTotal.toString() : null,
      recommendedTransferQty: recommended.toString(),
      rejectedShortfallQty: rejectedShortfall.toString(),
      reviewRequiredQty: boundedReview.toString(),
    },
    proposedBatchAllocations: proposedAllocations,
    excludedBatches,
    includedPendingTransferRefs: includedPendingIds,
    policyRefs,
    reasons: sortReasons(reasons),
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  });
}
