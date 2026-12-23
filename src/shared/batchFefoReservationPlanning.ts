/**
 * Pure, Deterministic Batch, FEFO & Reservation-Aware Planning Composition
 * for DISTROVA Phase 2 (P3.7.4-D).
 *
 * DB-agnostic, isomorphic, strictly read-only, deterministic, and non-mutating.
 *
 * Reuses existing canonical P3.1–P3.7.4-C authorities without duplication:
 * - P3.4 (`batchInventory.ts`):
 *   `BatchId`, `BatchLifecycleStatus`, `ExpiryBoundaryPolicy`,
 *   `ExpiryClassification`, `compareIsoDateOnly`, `deriveExpiryClassification`,
 *   `validateBatchIdentifierStrict`, `validateIsoDateOnly`
 * - P3.5 (`inventoryReservation.ts`):
 *   `ReservationAllocationId`, `ReservationAllocationStatus`,
 *   `ReservationStatus`
 * - P3.6 (`warehouse.ts`):
 *   `WarehouseAttributionRef`, `validateWarehouseAttributionRef`
 * - P3.7.2-C1 (`planningContracts.ts`):
 *   `EvidenceCondition`, `PlanningEvaluationContext`, `PlanningEvidenceId`,
 *   `PlanningEvidenceRecord`, `PlanningOutcome`, `PlanningPolicyDomain`,
 *   `PolicyId`, `PolicyReference`, `PolicyResolutionStatus`,
 *   `validatePlanningEvaluationContext`, `validatePlanningEvidenceRecord`,
 *   `validatePolicyReference`
 * - P3.7.2-A (`transferContracts.ts`): `TransferAllocationId`
 * - P3.7.4-A (`replenishmentPlanningContracts.ts`):
 *   `ADVISORY_PLANNING_NON_CLAIMS`, `AdvisoryPlanningNonClaims`,
 *   `AttributionScope`
 * - P3.7.4-C (`transferQuantityPlanning.ts`):
 *   `SourceBatchEligibilityEvidence`, `TransferExpiryEvaluationPolicy`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.4-D):
 * - Advisory planning evaluation & batch/reservation netting composition ONLY.
 * - Does NOT implement a competing FEFO engine: strictly preserves caller
 *   `preOrderedFefoRank`, validates rank uniqueness and expiry-date monotonicity
 *   via P3.4 `compareIsoDateOnly`, and delegates expiry classification directly
 *   to P3.4 `deriveExpiryClassification`.
 * - NO inventory posting, reservation mutation, transfer creation, DB schemas,
 *   migrations, APIs, UI, or persisted policies.
 * - Preserves `HIGH-01`, `WAREHOUSE_POSTING_DISABLED`, and all inherited
 *   findings and production blockers.
 * - NEVER calls `Date.now()`, `Math.random()`, `localeCompare()`, or reads
 *   host timezone. Exact `BigInt` scaled-integer math (`QUANTITY_SCALE = 1000`).
 */

import {
  BatchLifecycleStatus,
  compareIsoDateOnly,
  deriveExpiryClassification,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import {
  ReservationAllocationStatus,
  ReservationStatus,
  type ReservationAllocationId,
} from './inventoryReservation.ts';
import {
  EvidenceCondition,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  validatePlanningEvaluationContext,
  validatePlanningEvidenceRecord,
  validatePolicyReference,
  type PlanningEvaluationContext,
  type PlanningEvidenceId,
  type PlanningEvidenceRecord,
  type PolicyId,
  type PolicyReference,
} from './planningContracts.ts';
import {
  ADVISORY_PLANNING_NON_CLAIMS,
  type AdvisoryPlanningNonClaims,
  type AttributionScope,
} from './replenishmentPlanningContracts.ts';
import type { TransferAllocationId } from './transferContracts.ts';
import type {
  SourceBatchEligibilityEvidence,
  TransferExpiryEvaluationPolicy,
} from './transferQuantityPlanning.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Codes & Contracts
// ---------------------------------------------------------------------------

export enum BatchFefoReservationCode {
  MalformedInput = 'BFR_MALFORMED_INPUT',
  UnknownField = 'BFR_UNKNOWN_FIELD',
  InvalidIdentity = 'BFR_INVALID_IDENTITY',
  InvalidQuantity = 'BFR_INVALID_QUANTITY',
  InvalidTimestamp = 'BFR_INVALID_TIMESTAMP',
  TenantMismatch = 'BFR_TENANT_MISMATCH',
  ProductMismatch = 'BFR_PRODUCT_MISMATCH',
  PreNettedBasisForbidden = 'BFR_PRE_NETTED_BASIS_FORBIDDEN',
  StaleEvidence = 'BFR_STALE_EVIDENCE',
  InsufficientEvidence = 'BFR_INSUFFICIENT_EVIDENCE',
  ConflictingEvidence = 'BFR_CONFLICTING_EVIDENCE',
  PolicyPending = 'BFR_POLICY_PENDING',
  DuplicateBatch = 'BFR_DUPLICATE_BATCH',
  DuplicateReservationAllocation = 'BFR_DUPLICATE_RESERVATION_ALLOCATION',
  DuplicateBatchClaim = 'BFR_DUPLICATE_BATCH_CLAIM',
  LegacyReservationBlocked = 'BFR_LEGACY_RESERVATION_BLOCKED',
  UnattributedBatchReservation = 'BFR_UNATTRIBUTED_BATCH_RESERVATION',
  OrphanBatchReservation = 'BFR_ORPHAN_BATCH_RESERVATION',
  OrphanBatchClaim = 'BFR_ORPHAN_BATCH_CLAIM',
  BatchOverReserved = 'BFR_BATCH_OVER_RESERVED',
  BatchClaimExceedsAvailable = 'BFR_BATCH_CLAIM_EXCEEDS_AVAILABLE',
  DuplicateFefoRank = 'BFR_DUPLICATE_FEFO_RANK',
  FefoOrderContradiction = 'BFR_FEFO_ORDER_CONTRADICTION',
  BatchLifecycleExcluded = 'BFR_BATCH_LIFECYCLE_EXCLUDED',
  BatchExpiredExcluded = 'BFR_BATCH_EXPIRED_EXCLUDED',
  BatchNearExpiryExcluded = 'BFR_BATCH_NEAR_EXPIRY_EXCLUDED',
  BatchNearExpiryReview = 'BFR_BATCH_NEAR_EXPIRY_REVIEW',
  ExpiryPolicyMissing = 'BFR_EXPIRY_POLICY_MISSING',
  TerminalReservationExcluded = 'BFR_TERMINAL_RESERVATION_EXCLUDED',
  OtherWarehouseReservationExcluded = 'BFR_OTHER_WAREHOUSE_RESERVATION_EXCLUDED',
  FefoOrderPreserved = 'BFR_FEFO_ORDER_PRESERVED',
  UnrankedBatchOrder = 'BFR_UNRANKED_BATCH_ORDER',
  OverflowGuard = 'BFR_QUANTITY_OVERFLOW',
  ConservationVerified = 'BFR_CONSERVATION_VERIFIED',
}

export interface BatchStockReservationInput {
  readonly batchId: BatchId;
  readonly allocationId: TransferAllocationId;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiryDate: string | null;
  /** Physical available quantity — MUST NOT be pre-netted against reservations. */
  readonly physicalAvailableQty: string;
  readonly preNettedFlag: false;
  readonly preOrderedFefoRank: number | null;
  readonly evidence: PlanningEvidenceRecord;
}

export interface BatchReservationAllocationInput {
  readonly reservationAllocationId: ReservationAllocationId;
  readonly reservationId: string;
  readonly batchId: BatchId | null;
  readonly warehouse: WarehouseAttributionRef;
  readonly productId: ProductId;
  readonly reservationStatus: ReservationStatus;
  readonly allocationStatus: ReservationAllocationStatus;
  readonly remainingQty: string;
  readonly attributionScope: AttributionScope;
  readonly evidenceId: PlanningEvidenceId;
}

export interface BatchExclusiveClaimInput {
  readonly claimId: string;
  readonly warehouse: WarehouseAttributionRef;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly claimedQty: string;
  readonly evidenceId: PlanningEvidenceId;
}

export interface BatchFefoReservationPlanningInput {
  readonly evaluationContext: PlanningEvaluationContext;
  readonly warehouse: WarehouseAttributionRef;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batches: readonly BatchStockReservationInput[];
  readonly reservationAllocations: readonly BatchReservationAllocationInput[];
  readonly reservationEvidence: PlanningEvidenceRecord;
  readonly exclusiveClaims: readonly BatchExclusiveClaimInput[];
  readonly expiryEvaluationPolicy: TransferExpiryEvaluationPolicy | null;
  readonly batchEligibilityPolicyRef: PolicyReference;
}

export type BatchDisposition =
  | 'ELIGIBLE'
  | 'EXCLUDED_LIFECYCLE'
  | 'EXCLUDED_EXPIRED'
  | 'EXCLUDED_NEAR_EXPIRY'
  | 'REVIEW_REQUIRED_NEAR_EXPIRY';

export interface EvaluatedBatchPosition {
  readonly batchId: BatchId;
  readonly allocationId: TransferAllocationId;
  readonly expiryDate: string | null;
  readonly preOrderedFefoRank: number | null;
  readonly expiryClassification: ExpiryClassification;
  readonly disposition: BatchDisposition;
  readonly physicalAvailableQty: string;
  readonly activeReservedQty: string;
  readonly existingClaimedQty: string;
  readonly eligibleTransferQty: string;
  readonly excludedIneligibleQty: string;
  readonly reviewRequiredQty: string;
  readonly reservationSubtractedOnce: true;
  readonly evidenceId: PlanningEvidenceId;
}

export interface BatchFefoReservationTotals {
  readonly totalPhysicalAvailableQty: string;
  readonly totalActiveReservedQty: string;
  readonly totalExistingClaimedQty: string;
  readonly totalEligibleQty: string;
  readonly totalExcludedIneligibleQty: string;
  readonly totalReviewRequiredQty: string;
  readonly conservationExact: boolean;
  readonly excludedTerminalReservationCount: number;
  readonly excludedOtherWarehouseReservationCount: number;
}

export interface BatchFefoReservationReason {
  readonly code: BatchFefoReservationCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly message: string;
  readonly evidenceIds: readonly PlanningEvidenceId[];
  readonly policyId: PolicyId | null;
}

export type FefoOrderSource =
  | 'caller_pre_ordered_fefo_rank'
  | 'caller_unranked_utf16_batch_id'
  | 'mixed_rank_and_unranked';

export interface BatchFefoReservationPlanningResult {
  readonly outcome: PlanningOutcome;
  readonly warehouse: WarehouseAttributionRef | null;
  readonly productId: ProductId | null;
  readonly baseUnitId: UnitId | null;
  readonly fefoOrderSource: FefoOrderSource | null;
  readonly reservationSubtractedOnce: true;
  readonly batchPositions: readonly EvaluatedBatchPosition[];
  /** Ready to feed directly into P3.7.4-C `sourceBatchEligibility` (eligible batches only). */
  readonly eligibleBatchEvidence: readonly SourceBatchEligibilityEvidence[];
  readonly totals: BatchFefoReservationTotals | null;
  readonly policyRefs: readonly PolicyReference[];
  readonly reasons: readonly BatchFefoReservationReason[];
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
const VALID_RESV_STATUSES = new Set<string>(Object.values(ReservationStatus));
const VALID_ALLOC_STATUSES = new Set<string>(Object.values(ReservationAllocationStatus));
const ACTIVE_RESV_STATUSES = new Set<string>([
  ReservationStatus.Active,
  ReservationStatus.PartiallyConsumed,
]);

const ALLOWED_INPUT_KEYS = new Set([
  'evaluationContext',
  'warehouse',
  'productId',
  'baseUnitId',
  'batches',
  'reservationAllocations',
  'reservationEvidence',
  'exclusiveClaims',
  'expiryEvaluationPolicy',
  'batchEligibilityPolicyRef',
]);
const ALLOWED_BATCH_KEYS = new Set([
  'batchId',
  'allocationId',
  'lifecycleStatus',
  'expiryDate',
  'physicalAvailableQty',
  'preNettedFlag',
  'preOrderedFefoRank',
  'evidence',
]);
const ALLOWED_RESV_KEYS = new Set([
  'reservationAllocationId',
  'reservationId',
  'batchId',
  'warehouse',
  'productId',
  'reservationStatus',
  'allocationStatus',
  'remainingQty',
  'attributionScope',
  'evidenceId',
]);
const ALLOWED_CLAIM_KEYS = new Set([
  'claimId',
  'warehouse',
  'productId',
  'batchId',
  'claimedQty',
  'evidenceId',
]);
const ALLOWED_EXP_KEYS = new Set([
  'businessDate',
  'boundaryPolicy',
  'nearExpiryThresholdDays',
  'allowNearExpiryTransfer',
]);

const OUTCOME_PRIORITY: Readonly<Record<PlanningOutcome, number>> = {
  [PlanningOutcome.Blocked]: 6,
  [PlanningOutcome.ConflictingEvidence]: 5,
  [PlanningOutcome.StaleEvidence]: 4,
  [PlanningOutcome.InsufficientEvidence]: 3,
  [PlanningOutcome.PolicyPending]: 2,
  [PlanningOutcome.ReadyForReview]: 1,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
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
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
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

function escalate(current: PlanningOutcome, next: PlanningOutcome): PlanningOutcome {
  return OUTCOME_PRIORITY[next] > OUTCOME_PRIORITY[current] ? next : current;
}

function pushReason(
  reasons: BatchFefoReservationReason[],
  code: BatchFefoReservationCode,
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
  reasons.push({ code, severity, message, evidenceIds: uniqueIds, policyId: options?.policyId ?? null });
}

function sortReasons(
  reasons: readonly BatchFefoReservationReason[],
): readonly BatchFefoReservationReason[] {
  return [...reasons].sort((a, b) => {
    const c = utf16Compare(a.code, b.code);
    if (c !== 0) return c;
    return utf16Compare(a.message, b.message);
  });
}

function checkUnknownKeys(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  reasons: BatchFefoReservationReason[],
): boolean {
  let bad = false;
  for (const key of Object.keys(raw).sort(utf16Compare)) {
    if (!allowed.has(key)) {
      bad = true;
      pushReason(
        reasons,
        BatchFefoReservationCode.UnknownField,
        'blocking',
        `Unexpected field "${prefix ? `${prefix}.${key}` : key}".`,
      );
    }
  }
  return bad;
}

function parseNonNegScaled(
  raw: unknown,
  field: string,
  reasons: BatchFefoReservationReason[],
): bigint | null {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName: field });
  if (!res.valid) {
    pushReason(reasons, BatchFefoReservationCode.InvalidQuantity, 'blocking', res.message);
    return null;
  }
  const bi = BigInt(res.value);
  if (bi > MAX_INVENTORY_SCALED_QUANTITY) {
    pushReason(reasons, BatchFefoReservationCode.OverflowGuard, 'blocking', `${field} exceeds MAX_INVENTORY_SCALED_QUANTITY.`);
    return null;
  }
  return bi;
}

function inspectEvidence(
  raw: unknown,
  field: string,
  expectedEvalAt: string | null,
  allowedTypes: readonly PlanningEvidenceRecord['sourceType'][],
  reasons: BatchFefoReservationReason[],
): { readonly record: PlanningEvidenceRecord | null; readonly worst: PlanningOutcome } {
  const res = validatePlanningEvidenceRecord(raw, expectedEvalAt ?? undefined, allowedTypes);
  if (!res.valid) {
    const code =
      res.code === 'PLANNING_STALE_EVIDENCE'
        ? BatchFefoReservationCode.StaleEvidence
        : res.code === 'PLANNING_CONFLICTING_EVIDENCE'
          ? BatchFefoReservationCode.ConflictingEvidence
          : res.code === 'PLANNING_INVALID_TIMESTAMP'
            ? BatchFefoReservationCode.InvalidTimestamp
            : BatchFefoReservationCode.InsufficientEvidence;
    const worst =
      code === BatchFefoReservationCode.StaleEvidence
        ? PlanningOutcome.StaleEvidence
        : code === BatchFefoReservationCode.ConflictingEvidence
          ? PlanningOutcome.ConflictingEvidence
          : code === BatchFefoReservationCode.InvalidTimestamp
            ? PlanningOutcome.Blocked
            : PlanningOutcome.InsufficientEvidence;
    pushReason(reasons, code, 'blocking', `${field}: ${res.message}`);
    return { record: null, worst };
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
      BatchFefoReservationCode.ConflictingEvidence,
      'blocking',
      `${field} ("${rec.evidenceId}") reports conflicting state.`,
      { evidenceIds: [rec.evidenceId, ...rec.conflictsWithEvidenceIds] },
    );
    worst = escalate(worst, PlanningOutcome.ConflictingEvidence);
  }
  if (rec.freshness === EvidenceCondition.Stale) {
    pushReason(reasons, BatchFefoReservationCode.StaleEvidence, 'blocking', `${field} ("${rec.evidenceId}") is stale.`, {
      evidenceIds: [rec.evidenceId],
    });
    worst = escalate(worst, PlanningOutcome.StaleEvidence);
  } else if (rec.freshness !== EvidenceCondition.Verified) {
    pushReason(
      reasons,
      BatchFefoReservationCode.InsufficientEvidence,
      'blocking',
      `${field} ("${rec.evidenceId}") freshness is "${rec.freshness}".`,
      { evidenceIds: [rec.evidenceId] },
    );
    worst = escalate(worst, PlanningOutcome.InsufficientEvidence);
  }
  if (rec.completeness !== EvidenceCondition.Verified && rec.completeness !== EvidenceCondition.Conflicting) {
    pushReason(
      reasons,
      BatchFefoReservationCode.InsufficientEvidence,
      'blocking',
      `${field} ("${rec.evidenceId}") completeness is "${rec.completeness}".`,
      { evidenceIds: [rec.evidenceId] },
    );
    worst = escalate(worst, PlanningOutcome.InsufficientEvidence);
  }
  return { record: rec, worst };
}

function finalizeBlocked(
  outcome: PlanningOutcome,
  warehouse: WarehouseAttributionRef | null,
  productId: ProductId | null,
  baseUnitId: UnitId | null,
  policyRefs: readonly PolicyReference[],
  reasons: readonly BatchFefoReservationReason[],
): BatchFefoReservationPlanningResult {
  return deepFreeze({
    outcome,
    warehouse,
    productId,
    baseUnitId,
    fefoOrderSource: null,
    reservationSubtractedOnce: true,
    batchPositions: [],
    eligibleBatchEvidence: [],
    totals: null,
    policyRefs,
    reasons: sortReasons(reasons),
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// Public Pure Deterministic Evaluator
// ---------------------------------------------------------------------------

/**
 * Evaluates batch eligibility, expiry classification (via P3.4
 * `deriveExpiryClassification`), caller FEFO-order integrity (without
 * reimplementing FEFO), single-pass reservation netting, exclusive claim
 * checks, and exact BigInt conservation across all batches.
 */
export function evaluateBatchFefoReservationEligibility(
  rawInput: unknown,
): BatchFefoReservationPlanningResult {
  const reasons: BatchFefoReservationReason[] = [];
  if (!isPlainObject(rawInput)) {
    pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', 'Input must be a plain object.');
    return finalizeBlocked(PlanningOutcome.Blocked, null, null, null, [], reasons);
  }

  let outcome = PlanningOutcome.ReadyForReview;
  if (checkUnknownKeys(rawInput, ALLOWED_INPUT_KEYS, '', reasons)) {
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }

  let ctx: PlanningEvaluationContext | null = null;
  const ctxRes = validatePlanningEvaluationContext(rawInput.evaluationContext);
  if (!ctxRes.valid) {
    pushReason(reasons, BatchFefoReservationCode.InvalidTimestamp, 'blocking', ctxRes.message);
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else if (!isStrictIsoDatetime(ctxRes.value.evaluatedAt)) {
    pushReason(reasons, BatchFefoReservationCode.InvalidTimestamp, 'blocking', 'evaluationContext.evaluatedAt must be calendar-valid ISO-8601.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else {
    ctx = ctxRes.value;
  }

  const whRes = validateWarehouseAttributionRef(rawInput.warehouse);
  const wh = whRes.valid ? whRes.value : null;
  if (!whRes.valid) {
    pushReason(reasons, BatchFefoReservationCode.InvalidIdentity, 'blocking', whRes.message);
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else if (ctx !== null && wh!.tenantId !== ctx.tenantId) {
    pushReason(reasons, BatchFefoReservationCode.TenantMismatch, 'blocking', `Warehouse tenantId "${wh!.tenantId}" does not match context tenantId "${ctx.tenantId}".`);
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }

  const productId = isStrictId(rawInput.productId) ? (rawInput.productId as ProductId) : null;
  const baseUnitId = isStrictId(rawInput.baseUnitId) ? (rawInput.baseUnitId as UnitId) : null;
  if (productId === null || baseUnitId === null) {
    pushReason(reasons, BatchFefoReservationCode.InvalidIdentity, 'blocking', 'productId and baseUnitId must be valid identifiers.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  }

  const polRes = validatePolicyReference(rawInput.batchEligibilityPolicyRef);
  const policyRefs: PolicyReference[] = [];
  if (!polRes.valid) {
    pushReason(reasons, BatchFefoReservationCode.PolicyPending, 'blocking', polRes.message);
    outcome = escalate(outcome, PlanningOutcome.PolicyPending);
  } else {
    policyRefs.push(polRes.value);
    if (polRes.value.policyDomain !== PlanningPolicyDomain.BatchEligibility) {
      pushReason(reasons, BatchFefoReservationCode.InvalidIdentity, 'blocking', 'batchEligibilityPolicyRef must use batch_eligibility_policy domain.', { policyId: polRes.value.policyId });
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    }
    if (polRes.value.status !== PolicyResolutionStatus.Resolved) {
      pushReason(reasons, BatchFefoReservationCode.PolicyPending, 'blocking', `batchEligibilityPolicyRef "${polRes.value.policyId}" is "${polRes.value.status}".`, { policyId: polRes.value.policyId });
      outcome = escalate(outcome, PlanningOutcome.PolicyPending);
    }
  }

  const expectedEvalAt = ctx?.evaluatedAt ?? null;
  const resvEv = inspectEvidence(rawInput.reservationEvidence, 'reservationEvidence', expectedEvalAt, ['reservation_snapshot'], reasons);
  outcome = escalate(outcome, resvEv.worst);

  // Expiry policy validation (zero invented defaults)
  let expPolicy: TransferExpiryEvaluationPolicy | null = null;
  if (rawInput.expiryEvaluationPolicy !== null) {
    if (!isPlainObject(rawInput.expiryEvaluationPolicy)) {
      pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', 'expiryEvaluationPolicy must be a plain object or null.');
      outcome = escalate(outcome, PlanningOutcome.Blocked);
    } else {
      const ep = rawInput.expiryEvaluationPolicy;
      if (checkUnknownKeys(ep, ALLOWED_EXP_KEYS, 'expiryEvaluationPolicy', reasons)) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      }
      const bDateRes = validateIsoDateOnly(ep.businessDate, 'expiryEvaluationPolicy.businessDate');
      if (!bDateRes.valid) {
        pushReason(reasons, BatchFefoReservationCode.InvalidTimestamp, 'blocking', bDateRes.message);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      } else if (
        ep.boundaryPolicy !== ExpiryBoundaryPolicy.OnOrAfter &&
        ep.boundaryPolicy !== ExpiryBoundaryPolicy.After
      ) {
        pushReason(reasons, BatchFefoReservationCode.ExpiryPolicyMissing, 'blocking', 'Invalid expiryEvaluationPolicy.boundaryPolicy.');
        outcome = escalate(outcome, PlanningOutcome.PolicyPending);
      } else if (
        ep.nearExpiryThresholdDays !== null &&
        (typeof ep.nearExpiryThresholdDays !== 'number' || !Number.isInteger(ep.nearExpiryThresholdDays) || ep.nearExpiryThresholdDays < 0)
      ) {
        pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', 'nearExpiryThresholdDays must be null or a non-negative integer.');
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      } else if (ep.allowNearExpiryTransfer !== null && typeof ep.allowNearExpiryTransfer !== 'boolean') {
        pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', 'allowNearExpiryTransfer must be boolean or null.');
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

  // Validate batches
  interface ValidatedBatch {
    readonly batchId: BatchId;
    readonly allocationId: TransferAllocationId;
    readonly lifecycleStatus: BatchLifecycleStatus;
    readonly expiryDate: string | null;
    readonly physicalAvailable: bigint;
    readonly preOrderedFefoRank: number | null;
    readonly evidence: PlanningEvidenceRecord;
  }
  const batchesById = new Map<string, ValidatedBatch>();
  const seenRanks = new Map<number, string>();

  if (!Array.isArray(rawInput.batches) || rawInput.batches.length === 0) {
    pushReason(reasons, BatchFefoReservationCode.InsufficientEvidence, 'blocking', 'batches must be a non-empty array.');
    outcome = escalate(outcome, PlanningOutcome.InsufficientEvidence);
  } else {
    for (let i = 0; i < rawInput.batches.length; i += 1) {
      const b = rawInput.batches[i];
      if (!isPlainObject(b)) {
        pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', `batches[${i}] must be a plain object.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (checkUnknownKeys(b, ALLOWED_BATCH_KEYS, `batches[${i}]`, reasons)) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      }
      if (b.preNettedFlag !== false) {
        pushReason(reasons, BatchFefoReservationCode.PreNettedBasisForbidden, 'blocking', `batches[${i}].preNettedFlag must literally be false (pass physical available, never pre-netted).`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      }
      const bIdRes = validateBatchIdentifierStrict(b.batchId, `batches[${i}].batchId`);
      if (!bIdRes.valid || !isStrictId(b.allocationId)) {
        pushReason(reasons, BatchFefoReservationCode.InvalidIdentity, 'blocking', `batches[${i}] has invalid batchId or allocationId.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      const batchId = bIdRes.value as BatchId;
      if (batchesById.has(batchId)) {
        pushReason(reasons, BatchFefoReservationCode.DuplicateBatch, 'blocking', `Duplicate batch "${batchId}".`);
        outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
        continue;
      }
      if (typeof b.lifecycleStatus !== 'string' || !VALID_BATCH_STATUSES.has(b.lifecycleStatus)) {
        pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', `Invalid lifecycleStatus on batch "${batchId}".`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      let expDate: string | null = null;
      if (b.expiryDate !== null) {
        const expRes = validateIsoDateOnly(b.expiryDate, `batches[${i}].expiryDate`);
        if (!expRes.valid) {
          pushReason(reasons, BatchFefoReservationCode.InvalidTimestamp, 'blocking', expRes.message);
          outcome = escalate(outcome, PlanningOutcome.Blocked);
          continue;
        }
        expDate = expRes.value;
      }
      const phys = parseNonNegScaled(b.physicalAvailableQty, `batches[${i}].physicalAvailableQty`, reasons);
      if (phys === null) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      let rank: number | null = null;
      if (b.preOrderedFefoRank !== null) {
        if (typeof b.preOrderedFefoRank !== 'number' || !Number.isInteger(b.preOrderedFefoRank) || b.preOrderedFefoRank < 0) {
          pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', `preOrderedFefoRank must be null or non-negative integer on batch "${batchId}".`);
          outcome = escalate(outcome, PlanningOutcome.Blocked);
          continue;
        }
        if (seenRanks.has(b.preOrderedFefoRank)) {
          pushReason(
            reasons,
            BatchFefoReservationCode.DuplicateFefoRank,
            'blocking',
            `Duplicate preOrderedFefoRank ${b.preOrderedFefoRank} across batches "${seenRanks.get(b.preOrderedFefoRank)}" and "${batchId}".`,
          );
          outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
        } else {
          seenRanks.set(b.preOrderedFefoRank, batchId);
        }
        rank = b.preOrderedFefoRank;
      }
      const evCheck = inspectEvidence(b.evidence, `batches[${i}].evidence`, expectedEvalAt, ['batch_expiry_snapshot', 'batch_projection'], reasons);
      outcome = escalate(outcome, evCheck.worst);
      if (evCheck.record === null) continue;

      batchesById.set(batchId, {
        batchId,
        allocationId: b.allocationId as TransferAllocationId,
        lifecycleStatus: b.lifecycleStatus as BatchLifecycleStatus,
        expiryDate: expDate,
        physicalAvailable: phys,
        preOrderedFefoRank: rank,
        evidence: evCheck.record,
      });
    }
  }

  // Validate caller FEFO monotonicity (never reimplements FEFO; only detects contradictions)
  const rankedBatches = Array.from(batchesById.values())
    .filter((b) => b.preOrderedFefoRank !== null && b.expiryDate !== null)
    .sort((a, b) => a.preOrderedFefoRank! - b.preOrderedFefoRank!);
  for (let i = 1; i < rankedBatches.length; i += 1) {
    const prev = rankedBatches[i - 1];
    const curr = rankedBatches[i];
    if (compareIsoDateOnly(prev.expiryDate!, curr.expiryDate!) > 0) {
      pushReason(
        reasons,
        BatchFefoReservationCode.FefoOrderContradiction,
        'blocking',
        `Caller FEFO rank contradiction: batch "${prev.batchId}" (${prev.expiryDate}, rank ${prev.preOrderedFefoRank}) expires after batch "${curr.batchId}" (${curr.expiryDate}, rank ${curr.preOrderedFefoRank}).`,
        { evidenceIds: [prev.evidence.evidenceId, curr.evidence.evidenceId] },
      );
      outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
    }
  }

  // Validate & aggregate reservation allocations (single pass, strict scope)
  const reservedByBatch = new Map<string, bigint>();
  let excludedTerminalResvCount = 0;
  let excludedOtherWhResvCount = 0;
  if (!Array.isArray(rawInput.reservationAllocations)) {
    pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', 'reservationAllocations must be an array.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else {
    const seenAllocIds = new Set<string>();
    for (let i = 0; i < rawInput.reservationAllocations.length; i += 1) {
      const r = rawInput.reservationAllocations[i];
      if (!isPlainObject(r)) {
        pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', `reservationAllocations[${i}] must be a plain object.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (checkUnknownKeys(r, ALLOWED_RESV_KEYS, `reservationAllocations[${i}]`, reasons)) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      }
      if (!isStrictId(r.reservationAllocationId) || !isStrictId(r.reservationId) || !isStrictId(r.evidenceId)) {
        pushReason(reasons, BatchFefoReservationCode.InvalidIdentity, 'blocking', `reservationAllocations[${i}] has invalid IDs.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (seenAllocIds.has(r.reservationAllocationId)) {
        pushReason(
          reasons,
          BatchFefoReservationCode.DuplicateReservationAllocation,
          'blocking',
          `Duplicate reservationAllocationId "${r.reservationAllocationId}".`,
          { evidenceIds: [r.evidenceId as PlanningEvidenceId] },
        );
        outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
        continue;
      }
      seenAllocIds.add(r.reservationAllocationId);

      const rWhRes = validateWarehouseAttributionRef(r.warehouse);
      if (!rWhRes.valid) {
        pushReason(reasons, BatchFefoReservationCode.InvalidIdentity, 'blocking', rWhRes.message);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (ctx !== null && rWhRes.value.tenantId !== ctx.tenantId) {
        pushReason(reasons, BatchFefoReservationCode.TenantMismatch, 'blocking', `Reservation "${r.reservationAllocationId}" tenantId mismatch.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (productId !== null && r.productId !== productId) {
        pushReason(reasons, BatchFefoReservationCode.ProductMismatch, 'blocking', `Reservation "${r.reservationAllocationId}" productId mismatch.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (
        typeof r.reservationStatus !== 'string' ||
        !VALID_RESV_STATUSES.has(r.reservationStatus) ||
        typeof r.allocationStatus !== 'string' ||
        !VALID_ALLOC_STATUSES.has(r.allocationStatus)
      ) {
        pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', `Reservation "${r.reservationAllocationId}" has invalid status.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      const remQty = parseNonNegScaled(r.remainingQty, `reservationAllocations[${i}].remainingQty`, reasons);
      if (remQty === null) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }

      const isActive =
        r.allocationStatus === ReservationAllocationStatus.Active &&
        ACTIVE_RESV_STATUSES.has(r.reservationStatus);
      if (!isActive) {
        excludedTerminalResvCount += 1;
        continue;
      }
      if (r.attributionScope === 'legacy_unassigned') {
        pushReason(
          reasons,
          BatchFefoReservationCode.LegacyReservationBlocked,
          'blocking',
          `Active reservation "${r.reservationAllocationId}" is legacy_unassigned and cannot be safely netted.`,
          { evidenceIds: [r.evidenceId as PlanningEvidenceId] },
        );
        outcome = escalate(outcome, PlanningOutcome.InsufficientEvidence);
        continue;
      }
      if (r.attributionScope !== 'attributed') {
        pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', `Invalid attributionScope on reservation "${r.reservationAllocationId}".`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (wh !== null && rWhRes.value.warehouseId !== wh.warehouseId) {
        excludedOtherWhResvCount += 1;
        continue;
      }
      if (r.batchId === null) {
        pushReason(
          reasons,
          BatchFefoReservationCode.UnattributedBatchReservation,
          'blocking',
          `Active reservation "${r.reservationAllocationId}" lacks batchId for batch-tracked evaluation.`,
          { evidenceIds: [r.evidenceId as PlanningEvidenceId] },
        );
        outcome = escalate(outcome, PlanningOutcome.InsufficientEvidence);
        continue;
      }
      if (typeof r.batchId !== 'string' || !batchesById.has(r.batchId)) {
        pushReason(
          reasons,
          BatchFefoReservationCode.OrphanBatchReservation,
          'blocking',
          `Active reservation "${r.reservationAllocationId}" references unknown batch "${String(r.batchId)}".`,
          { evidenceIds: [r.evidenceId as PlanningEvidenceId] },
        );
        outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
        continue;
      }
      reservedByBatch.set(r.batchId, (reservedByBatch.get(r.batchId) ?? 0n) + remQty);
    }
  }

  // Validate & aggregate exclusive batch claims
  const claimedByBatch = new Map<string, bigint>();
  if (!Array.isArray(rawInput.exclusiveClaims)) {
    pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', 'exclusiveClaims must be an array.');
    outcome = escalate(outcome, PlanningOutcome.Blocked);
  } else {
    const seenClaims = new Set<string>();
    for (let i = 0; i < rawInput.exclusiveClaims.length; i += 1) {
      const c = rawInput.exclusiveClaims[i];
      if (!isPlainObject(c)) {
        pushReason(reasons, BatchFefoReservationCode.MalformedInput, 'blocking', `exclusiveClaims[${i}] must be a plain object.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (checkUnknownKeys(c, ALLOWED_CLAIM_KEYS, `exclusiveClaims[${i}]`, reasons)) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
      }
      if (!isStrictId(c.claimId) || !isStrictId(c.evidenceId)) {
        pushReason(reasons, BatchFefoReservationCode.InvalidIdentity, 'blocking', `exclusiveClaims[${i}] has invalid IDs.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (seenClaims.has(c.claimId)) {
        pushReason(reasons, BatchFefoReservationCode.DuplicateBatchClaim, 'blocking', `Duplicate batch claim "${c.claimId}".`, {
          evidenceIds: [c.evidenceId as PlanningEvidenceId],
        });
        outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
        continue;
      }
      seenClaims.add(c.claimId);
      const cWhRes = validateWarehouseAttributionRef(c.warehouse);
      if (!cWhRes.valid) {
        pushReason(reasons, BatchFefoReservationCode.InvalidIdentity, 'blocking', cWhRes.message);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (ctx !== null && cWhRes.value.tenantId !== ctx.tenantId) {
        pushReason(reasons, BatchFefoReservationCode.TenantMismatch, 'blocking', `Claim "${c.claimId}" tenantId mismatch.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (productId !== null && c.productId !== productId) {
        pushReason(reasons, BatchFefoReservationCode.ProductMismatch, 'blocking', `Claim "${c.claimId}" productId mismatch.`);
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      const cQty = parseNonNegScaled(c.claimedQty, `exclusiveClaims[${i}].claimedQty`, reasons);
      if (cQty === null) {
        outcome = escalate(outcome, PlanningOutcome.Blocked);
        continue;
      }
      if (wh !== null && cWhRes.value.warehouseId !== wh.warehouseId) continue;
      if (typeof c.batchId !== 'string' || !batchesById.has(c.batchId)) {
        pushReason(reasons, BatchFefoReservationCode.OrphanBatchClaim, 'blocking', `Claim "${c.claimId}" references unknown batch "${String(c.batchId)}".`, {
          evidenceIds: [c.evidenceId as PlanningEvidenceId],
        });
        outcome = escalate(outcome, PlanningOutcome.ConflictingEvidence);
        continue;
      }
      claimedByBatch.set(c.batchId, (claimedByBatch.get(c.batchId) ?? 0n) + cQty);
    }
  }

  if (outcome !== PlanningOutcome.ReadyForReview) {
    return finalizeBlocked(outcome, wh, productId, baseUnitId, policyRefs, reasons);
  }

  // Order batches deterministically preserving caller FEFO rank
  const orderedBatches = Array.from(batchesById.values()).sort((a, b) => {
    if (a.preOrderedFefoRank !== null && b.preOrderedFefoRank !== null) {
      return a.preOrderedFefoRank - b.preOrderedFefoRank;
    }
    if (a.preOrderedFefoRank !== null) return -1;
    if (b.preOrderedFefoRank !== null) return 1;
    return utf16Compare(a.batchId, b.batchId);
  });

  const rankedCount = orderedBatches.filter((b) => b.preOrderedFefoRank !== null).length;
  const fefoOrderSource: FefoOrderSource =
    rankedCount === orderedBatches.length
      ? 'caller_pre_ordered_fefo_rank'
      : rankedCount === 0
        ? 'caller_unranked_utf16_batch_id'
        : 'mixed_rank_and_unranked';
  pushReason(
    reasons,
    rankedCount > 0 ? BatchFefoReservationCode.FefoOrderPreserved : BatchFefoReservationCode.UnrankedBatchOrder,
    'info',
    rankedCount > 0
      ? `Preserved caller FEFO ordering (${fefoOrderSource}).`
      : 'No caller preOrderedFefoRank supplied; ordered deterministically by UTF-16 batchId.',
  );

  // Per-batch netting, P3.4 expiry classification, and exact conservation
  const positions: EvaluatedBatchPosition[] = [];
  const eligibleEvidence: SourceBatchEligibilityEvidence[] = [];
  let totalPhys = 0n;
  let totalResv = 0n;
  let totalClaimed = 0n;
  let totalEligible = 0n;
  let totalExcluded = 0n;
  let totalReview = 0n;

  for (const b of orderedBatches) {
    const resv = reservedByBatch.get(b.batchId) ?? 0n;
    const claimed = claimedByBatch.get(b.batchId) ?? 0n;

    if (resv > b.physicalAvailable) {
      pushReason(
        reasons,
        BatchFefoReservationCode.BatchOverReserved,
        'blocking',
        `Batch "${b.batchId}" active reservations (${resv.toString()}) exceed physical available (${b.physicalAvailable.toString()}).`,
        { evidenceIds: [b.evidence.evidenceId] },
      );
      return finalizeBlocked(PlanningOutcome.ConflictingEvidence, wh, productId, baseUnitId, policyRefs, reasons);
    }
    const netAfterResv = b.physicalAvailable - resv;
    if (claimed > netAfterResv) {
      pushReason(
        reasons,
        BatchFefoReservationCode.BatchClaimExceedsAvailable,
        'blocking',
        `Batch "${b.batchId}" exclusive claims (${claimed.toString()}) exceed unreserved available (${netAfterResv.toString()}).`,
        { evidenceIds: [b.evidence.evidenceId] },
      );
      return finalizeBlocked(PlanningOutcome.ConflictingEvidence, wh, productId, baseUnitId, policyRefs, reasons);
    }
    const remaining = netAfterResv - claimed;

    let classification = ExpiryClassification.NoExpiry;
    let disposition: BatchDisposition = 'ELIGIBLE';

    if (b.lifecycleStatus !== BatchLifecycleStatus.Active) {
      disposition = 'EXCLUDED_LIFECYCLE';
      pushReason(reasons, BatchFefoReservationCode.BatchLifecycleExcluded, 'info', `Excluded batch "${b.batchId}" (${b.lifecycleStatus}).`, {
        evidenceIds: [b.evidence.evidenceId],
      });
    } else if (b.expiryDate !== null) {
      if (expPolicy === null) {
        pushReason(reasons, BatchFefoReservationCode.ExpiryPolicyMissing, 'blocking', `expiryEvaluationPolicy required for expiring batch "${b.batchId}".`, {
          evidenceIds: [b.evidence.evidenceId],
        });
        return finalizeBlocked(PlanningOutcome.PolicyPending, wh, productId, baseUnitId, policyRefs, reasons);
      }
      const expRes = deriveExpiryClassification({
        expiryDate: b.expiryDate,
        businessDate: expPolicy.businessDate,
        boundaryPolicy: expPolicy.boundaryPolicy,
        nearExpiryThresholdDays: expPolicy.nearExpiryThresholdDays,
      });
      if (!expRes.valid) {
        pushReason(reasons, BatchFefoReservationCode.ExpiryPolicyMissing, 'blocking', `Batch "${b.batchId}": ${expRes.message}`, {
          evidenceIds: [b.evidence.evidenceId],
        });
        return finalizeBlocked(PlanningOutcome.PolicyPending, wh, productId, baseUnitId, policyRefs, reasons);
      }
      classification = expRes.value.classification;
      if (classification === ExpiryClassification.Expired) {
        disposition = 'EXCLUDED_EXPIRED';
        pushReason(reasons, BatchFefoReservationCode.BatchExpiredExcluded, 'info', `Excluded expired batch "${b.batchId}" (${b.expiryDate}).`, {
          evidenceIds: [b.evidence.evidenceId],
        });
      } else if (classification === ExpiryClassification.NearExpiry) {
        if (expPolicy.allowNearExpiryTransfer === false) {
          disposition = 'EXCLUDED_NEAR_EXPIRY';
          pushReason(reasons, BatchFefoReservationCode.BatchNearExpiryExcluded, 'info', `Excluded near-expiry batch "${b.batchId}".`, {
            evidenceIds: [b.evidence.evidenceId],
          });
        } else if (expPolicy.allowNearExpiryTransfer === null) {
          disposition = 'REVIEW_REQUIRED_NEAR_EXPIRY';
          pushReason(reasons, BatchFefoReservationCode.BatchNearExpiryReview, 'warning', `Held near-expiry batch "${b.batchId}" for human review.`, {
            evidenceIds: [b.evidence.evidenceId],
          });
        }
      }
    }

    const eligible = disposition === 'ELIGIBLE' ? remaining : 0n;
    const review = disposition === 'REVIEW_REQUIRED_NEAR_EXPIRY' ? remaining : 0n;
    const excluded =
      disposition === 'EXCLUDED_LIFECYCLE' ||
      disposition === 'EXCLUDED_EXPIRED' ||
      disposition === 'EXCLUDED_NEAR_EXPIRY'
        ? remaining
        : 0n;

    totalPhys += b.physicalAvailable;
    totalResv += resv;
    totalClaimed += claimed;
    totalEligible += eligible;
    totalExcluded += excluded;
    totalReview += review;

    positions.push({
      batchId: b.batchId,
      allocationId: b.allocationId,
      expiryDate: b.expiryDate,
      preOrderedFefoRank: b.preOrderedFefoRank,
      expiryClassification: classification,
      disposition,
      physicalAvailableQty: b.physicalAvailable.toString(),
      activeReservedQty: resv.toString(),
      existingClaimedQty: claimed.toString(),
      eligibleTransferQty: eligible.toString(),
      excludedIneligibleQty: excluded.toString(),
      reviewRequiredQty: review.toString(),
      reservationSubtractedOnce: true,
      evidenceId: b.evidence.evidenceId,
    });

    if (disposition === 'ELIGIBLE') {
      eligibleEvidence.push({
        batchId: b.batchId,
        allocationId: b.allocationId,
        lifecycleStatus: b.lifecycleStatus,
        expiryDate: b.expiryDate,
        eligibleAvailableQty: eligible.toString(),
        evidence: b.evidence,
        preOrderedFefoRank: b.preOrderedFefoRank,
      });
    }
  }

  if (excludedTerminalResvCount > 0) {
    pushReason(reasons, BatchFefoReservationCode.TerminalReservationExcluded, 'info', `Excluded ${excludedTerminalResvCount} terminal/closed reservation allocation(s).`);
  }
  if (excludedOtherWhResvCount > 0) {
    pushReason(reasons, BatchFefoReservationCode.OtherWarehouseReservationExcluded, 'info', `Excluded ${excludedOtherWhResvCount} reservation allocation(s) targeting other warehouse(s).`);
  }

  const conservationExact = totalPhys === totalResv + totalClaimed + totalEligible + totalExcluded + totalReview;
  pushReason(
    reasons,
    BatchFefoReservationCode.ConservationVerified,
    'info',
    `Batch conservation exact=${conservationExact}: physical=${totalPhys} === reserved=${totalResv} + claimed=${totalClaimed} + eligible=${totalEligible} + excluded=${totalExcluded} + review=${totalReview}.`,
  );

  return deepFreeze({
    outcome: PlanningOutcome.ReadyForReview,
    warehouse: wh,
    productId,
    baseUnitId,
    fefoOrderSource,
    reservationSubtractedOnce: true,
    batchPositions: positions,
    eligibleBatchEvidence: eligibleEvidence,
    totals: {
      totalPhysicalAvailableQty: totalPhys.toString(),
      totalActiveReservedQty: totalResv.toString(),
      totalExistingClaimedQty: totalClaimed.toString(),
      totalEligibleQty: totalEligible.toString(),
      totalExcludedIneligibleQty: totalExcluded.toString(),
      totalReviewRequiredQty: totalReview.toString(),
      conservationExact,
      excludedTerminalReservationCount: excludedTerminalResvCount,
      excludedOtherWarehouseReservationCount: excludedOtherWhResvCount,
    },
    policyRefs,
    reasons: sortReasons(reasons),
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  });
}
