/**
 * Pure, Deterministic Advisory Replenishment & Transfer Planning Input
 * Contracts and Validators for DISTROVA Phase 2 (P3.7.4-A).
 *
 * DB-agnostic, isomorphic, strictly read-only, deterministic, and non-mutating.
 *
 * Reuses existing canonical P3.1–P3.7.3 authorities without duplication:
 * - P3.7.2-C1 (`planningContracts.ts`):
 *   `CandidateSourceEvidence`, `DemandObservationContext`, `EvidenceCondition`,
 *   `PendingTransferEvidenceRef`, `PlanningBatchPositionRef`,
 *   `PlanningEvaluationContext`, `PlanningEvidenceId`, `PlanningEvidenceRecord`,
 *   `PlanningOutcome`, `PlanningPolicyDomain`, `PolicyId`, `PolicyReference`,
 *   `PolicyResolutionStatus`, `ReplenishmentPlanId`, `UNRESOLVED_PLANNING_POLICY_DECISIONS`,
 *   `validatePlanningBatchPositionRef`, `validatePlanningEvaluationContext`,
 *   `validatePlanningEvidenceRecord`, `validatePolicyReference`
 * - P3.7.2-A (`transferContracts.ts`):
 *   `TransferId`, `TransferLifecycleStatus`, `TransferTrackingMode`
 * - P3.6 (`warehouse.ts`):
 *   `WarehouseAttributionRef`, `validateWarehouseAttributionRef`
 * - P3.4 (`batchInventory.ts`):
 *   `BatchId`, `validateBatchIdentifierStrict`, `validateIsoDateOnly`
 * - P3.3 (`inventory.ts`):
 *   `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity`
 * - Foundation (`catalogue.ts`, `catalogueTaxonomy.ts`, `security.ts`):
 *   `ProductId`, `UnitId`, `TenantId`
 *
 * STRICT SCOPE BOUNDARIES (P3.7.4-A):
 * - Pure caller-parameterized input/output contracts and validators ONLY.
 * - NO replenishment calculation engine, donor ranking, or transfer planner
 *   (deferred to later P3.7.4 sessions).
 * - NO automated demand forecasting, invented safety-stock/min/target/buffer
 *   defaults, invented lead times, or invented freshness TTLs.
 * - NO database, schema, migrations, repositories, API routes, UI, stock
 *   ledger posting, transfer creation, or reservation mutation.
 * - NEVER calls `Date.now()`, `Math.random()`, `localeCompare()`, or reads
 *   host timezone. All quantities use exact `BigInt` scaled integer math
 *   (`QUANTITY_SCALE = 1000`).
 * - Preserves `WAREHOUSE_POSTING_DISABLED` and all upstream findings/blockers.
 */

import {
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
  EvidenceCondition,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  UNRESOLVED_PLANNING_POLICY_DECISIONS,
  validatePlanningBatchPositionRef,
  validatePlanningEvaluationContext,
  validatePlanningEvidenceRecord,
  validatePolicyReference,
  type CandidateSourceEvidence,
  type DemandObservationContext,
  type PendingTransferEvidenceRef,
  type PlanningBatchPositionRef,
  type PlanningEvaluationContext,
  type PlanningEvidenceId,
  type PlanningEvidenceRecord,
  type PolicyId,
  type PolicyReference,
  type ReplenishmentPlanId,
} from './planningContracts.ts';
import type { TenantId } from './security.ts';
import {
  TransferLifecycleStatus,
  type TransferId,
  type TransferTrackingMode,
} from './transferContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Preserved Unresolved Policies & Upstream Findings Register
// ---------------------------------------------------------------------------

/**
 * Additional P3.7.4-specific owner policy decisions that remain explicitly
 * unresolved alongside C1 `UNRESOLVED_PLANNING_POLICY_DECISIONS`.
 * Zero defaults are invented here.
 */
export const UNRESOLVED_REPLENISHMENT_PLANNING_POLICIES = Object.freeze([
  ...UNRESOLVED_PLANNING_POLICY_DECISIONS,
  'target_stock_formula',
  'donor_protected_buffer_rule',
  'lead_time_and_review_period_defaults',
  'moq_and_pack_size_rounding',
  'demand_aggregation_method',
  'pending_transfer_batch_netting_level',
  'donor_ranking_preference',
] as const);

export type UnresolvedReplenishmentPlanningPolicy =
  (typeof UNRESOLVED_REPLENISHMENT_PLANNING_POLICIES)[number];

/**
 * Read-only reference register preserving inherited upstream observations and
 * blockers without silently closing any of them.
 */
export const TRACKED_P374A_UPSTREAM_FINDINGS = Object.freeze({
  p373CombinedOpen: Object.freeze(['OBS-FR-01', 'OBS-GR-01', 'OBS-GR-02'] as const),
  p373CdeOpen: Object.freeze([
    'OBS-CR-01',
    'OBS-CR-02',
    'OBS-CR-03',
    'OBS-CR-04',
    'OBS-DR-01',
    'OBS-DR-02',
    'OBS-DR-03',
    'OBS-DR-04',
    'OBS-ER-05',
  ] as const),
  p372AndAbOpen: Object.freeze([
    'NOTE-EFR-01',
    'OBS-AR-02',
    'OBS-AR-03',
    'OBS-AR-04',
    'NOTE-AFR-01',
    'OBS-BR-01',
    'OBS-BR-02',
    'OBS-BR-03',
    'OBS-BR-04',
    'OBS-BR-05',
    'OBS-BR-06',
    'NOTE-BR-01',
    'RES-01',
    'RES-02',
    'RES-03',
  ] as const),
  productionBlockers: Object.freeze([
    'WAREHOUSE_POSTING_DISABLED',
    'WAREHOUSE_ACCESS_UNAVAILABLE',
    'INITIAL_WAREHOUSE_STATUS_UNCONFIGURED',
    'HIGH-01',
    'BLOCKER_A_NO_DB_ORM',
    'BLOCKER_B_SESSION_IDEMPOTENCY',
    'MW-GAP-10',
    'P2.4',
    'I1_I14_HOLD',
  ] as const),
} as const);

// ---------------------------------------------------------------------------
// Advisory Non-Claims & Outcomes
// ---------------------------------------------------------------------------

export interface AdvisoryPlanningNonClaims {
  readonly requiresHumanReview: true;
  readonly isReservation: false;
  readonly isApprovedAllocation: false;
  readonly isDispatchAuthorized: false;
  readonly isInventoryPosted: false;
  readonly mutatesTransferState: false;
  readonly mutatesCustodyState: false;
  readonly isDemandForecast: false;
  readonly autonomousExecutionAuthorized: false;
}

export const ADVISORY_PLANNING_NON_CLAIMS: AdvisoryPlanningNonClaims = Object.freeze({
  requiresHumanReview: true,
  isReservation: false,
  isApprovedAllocation: false,
  isDispatchAuthorized: false,
  isInventoryPosted: false,
  mutatesTransferState: false,
  mutatesCustodyState: false,
  isDemandForecast: false,
  autonomousExecutionAuthorized: false,
});

export type ReplenishmentInputValidationOutcome =
  | 'VALID'
  | 'INVALID_INPUT'
  | 'INSUFFICIENT_EVIDENCE'
  | 'STALE_EVIDENCE'
  | 'CONFLICTING_EVIDENCE'
  | 'POLICY_PENDING'
  | 'SCOPE_VIOLATION';

export enum ReplenishmentInputErrorCode {
  MalformedInput = 'REPLEN_INPUT_MALFORMED',
  UnknownField = 'REPLEN_INPUT_UNKNOWN_FIELD',
  InvalidIdentity = 'REPLEN_INPUT_INVALID_IDENTITY',
  InvalidQuantity = 'REPLEN_INPUT_INVALID_QUANTITY',
  InvalidIntegerParam = 'REPLEN_INPUT_INVALID_INTEGER_PARAM',
  InvalidTimestamp = 'REPLEN_INPUT_INVALID_TIMESTAMP',
  InvalidDateWindow = 'REPLEN_INPUT_INVALID_DATE_WINDOW',
  InvalidLifecycleStatus = 'REPLEN_INPUT_INVALID_LIFECYCLE_STATUS',
  NonClaimViolation = 'REPLEN_INPUT_NON_CLAIM_VIOLATION',
  TenantMismatch = 'REPLEN_INPUT_TENANT_MISMATCH',
  SelfDonor = 'REPLEN_INPUT_SELF_DONOR',
  ProductMismatch = 'REPLEN_INPUT_PRODUCT_MISMATCH',
  UnitMismatch = 'REPLEN_INPUT_UNIT_MISMATCH',
  TrackingModeMismatch = 'REPLEN_INPUT_TRACKING_MODE_MISMATCH',
  BatchIdentityRequired = 'REPLEN_INPUT_BATCH_IDENTITY_REQUIRED',
  BatchIdentityForbidden = 'REPLEN_INPUT_BATCH_IDENTITY_FORBIDDEN',
  DuplicatePendingTransfer = 'REPLEN_INPUT_DUPLICATE_PENDING_TRANSFER',
  ConflictingPendingTransfer = 'REPLEN_INPUT_CONFLICTING_PENDING_TRANSFER',
  DuplicateCandidateDonor = 'REPLEN_INPUT_DUPLICATE_CANDIDATE_DONOR',
  DuplicatePolicyRef = 'REPLEN_INPUT_DUPLICATE_POLICY_REF',
  PolicyPlanMismatch = 'REPLEN_INPUT_POLICY_PLAN_MISMATCH',
  PolicyPending = 'REPLEN_INPUT_POLICY_PENDING',
  PolicyThresholdConflict = 'REPLEN_INPUT_POLICY_THRESHOLD_CONFLICT',
  LegacyAttributionBlocked = 'REPLEN_INPUT_LEGACY_ATTRIBUTION_BLOCKED',
  ReservationBasisViolation = 'REPLEN_INPUT_RESERVATION_BASIS_VIOLATION',
  MissingEvidence = 'REPLEN_INPUT_MISSING_EVIDENCE',
  IncompleteEvidence = 'REPLEN_INPUT_INCOMPLETE_EVIDENCE',
  StaleEvidence = 'REPLEN_INPUT_STALE_EVIDENCE',
  ConflictingEvidence = 'REPLEN_INPUT_CONFLICTING_EVIDENCE',
  EvidenceSourceMismatch = 'REPLEN_INPUT_EVIDENCE_SOURCE_MISMATCH',
  EvidenceRevisionMismatch = 'REPLEN_INPUT_EVIDENCE_REVISION_MISMATCH',
  EvidenceEvaluationMismatch = 'REPLEN_INPUT_EVIDENCE_EVALUATION_MISMATCH',
  ForecastForbidden = 'REPLEN_INPUT_FORECAST_FORBIDDEN',
}

export interface ReplenishmentInputIssue {
  readonly code: ReplenishmentInputErrorCode;
  readonly outcome: Exclude<ReplenishmentInputValidationOutcome, 'VALID'>;
  readonly field: string;
  readonly message: string;
  readonly evidenceIds: readonly PlanningEvidenceId[];
  readonly policyId: PolicyId | null;
}

export type ReplenishmentInputValidationResult<TValue> =
  | {
      readonly valid: true;
      readonly outcome: 'VALID';
      readonly value: TValue;
      readonly issues: readonly [];
      readonly nonClaims: AdvisoryPlanningNonClaims;
    }
  | {
      readonly valid: false;
      readonly outcome: Exclude<ReplenishmentInputValidationOutcome, 'VALID'>;
      readonly value: null;
      readonly issues: readonly ReplenishmentInputIssue[];
      readonly nonClaims: AdvisoryPlanningNonClaims;
    };

/**
 * Deterministic mapping from P3.7.4-A input validation outcome to canonical
 * C1 `PlanningOutcome`.
 */
export function mapInputOutcomeToPlanningOutcome(
  outcome: ReplenishmentInputValidationOutcome,
): PlanningOutcome {
  switch (outcome) {
    case 'VALID':
      return PlanningOutcome.ReadyForReview;
    case 'POLICY_PENDING':
      return PlanningOutcome.PolicyPending;
    case 'STALE_EVIDENCE':
      return PlanningOutcome.StaleEvidence;
    case 'INSUFFICIENT_EVIDENCE':
      return PlanningOutcome.InsufficientEvidence;
    case 'CONFLICTING_EVIDENCE':
      return PlanningOutcome.ConflictingEvidence;
    case 'INVALID_INPUT':
    case 'SCOPE_VIOLATION':
      return PlanningOutcome.Blocked;
  }
}

// ---------------------------------------------------------------------------
// Missing Caller-Parameterized Input Contracts (Additive Over P3.7.2-C1)
// ---------------------------------------------------------------------------

/**
 * Explicit caller-supplied numeric policy parameters for replenishment
 * threshold evaluation. Null values mean unconfigured (never defaulted).
 */
export interface ReplenishmentThresholdPolicyInput {
  readonly policyRef: PolicyReference;
  readonly baseUnitId: UnitId;
  readonly minimumStockQty: string | null;
  readonly safetyStockQty: string | null;
  readonly targetStockQty: string | null;
  readonly reorderPointQty: string | null;
  readonly leadTimeDays: number | null;
  readonly reviewPeriodDays: number | null;
  readonly allowCrossWarehouseSplitting: boolean | null;
  readonly minimumOrderMultipleQty: string | null;
}

/**
 * Explicit caller-supplied donor protection rule. `protectedBufferQty: null`
 * means unconfigured (donor surplus cannot be established without it).
 */
export interface DonorProtectionPolicyInput {
  readonly policyRef: PolicyReference;
  readonly baseUnitId: UnitId;
  readonly protectedBufferQty: string | null;
  readonly allowBatchSplitting: boolean | null;
}

/**
 * Unit-bound, non-forecast demand observation input composing C1
 * `DemandObservationContext` without duplicating its fields.
 */
export interface DemandObservationInput {
  readonly context: DemandObservationContext;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Non-negative scaled integer string (`QUANTITY_SCALE = 1000`), or null. */
  readonly observedDemandQty: string | null;
  /** Caller-declared aggregation method provenance, or null. */
  readonly aggregationMethod: string | null;
  /** Hard boundary: P3.7.4-A rejects demand forecasts. */
  readonly isForecast: false;
}

/**
 * Batch- and unit-aware pending transfer input composing C1
 * `PendingTransferEvidenceRef` without mutating or duplicating C1.
 */
export interface BatchAwarePendingTransferInput {
  readonly ref: PendingTransferEvidenceRef;
  readonly trackingMode: TransferTrackingMode;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly expiryDate: string | null;
  readonly lifecycleStatus: TransferLifecycleStatus;
  readonly evidence: PlanningEvidenceRecord;
}

export type AttributionScope = 'attributed' | 'legacy_unassigned';

/**
 * Candidate donor warehouse input composing C1 `CandidateSourceEvidence`
 * with explicit availability figures and donor protection policy.
 */
export interface CandidateDonorWarehouseInput {
  readonly candidate: CandidateSourceEvidence;
  readonly baseUnitId: UnitId;
  /** Non-negative scaled integer string, or null when unverified/unavailable. */
  readonly donorAvailableUnreservedQty: string | null;
  readonly donorOutboundPendingQty: string | null;
  /** Must literally be `true`: reservations are subtracted strictly once. */
  readonly reservationSubtractedOnce: true;
  readonly attributionScope: AttributionScope;
  readonly protectionPolicy: DonorProtectionPolicyInput;
}

/**
 * Additive `RES-02` alignment envelope supplying `policyRefs` for a
 * replenishment plan without modifying C1 `ReplenishmentPlanResponseDto`.
 */
export interface ReplenishmentPolicyRefEnvelope {
  readonly planId: ReplenishmentPlanId;
  readonly policyRefs: readonly PolicyReference[];
  readonly res02EnvelopeNote: 'additive_non_breaking_c1_alignment';
}

/**
 * Full caller-parameterized advisory replenishment planning input envelope.
 * Structural validity proves input consistency ONLY — never authorization,
 * DB persistence, transfer creation, reservation, or posting.
 */
export interface AdvisoryReplenishmentPlanningInput {
  readonly planId: ReplenishmentPlanId;
  readonly evaluationContext: PlanningEvaluationContext;
  readonly destinationWarehouse: WarehouseAttributionRef;
  readonly position: PlanningBatchPositionRef;
  /** Non-negative scaled integer string, or null when unverified/unavailable. */
  readonly destinationAvailableUnreservedQty: string | null;
  /** Must literally be `true`: reservations are subtracted strictly once. */
  readonly reservationSubtractedOnce: true;
  readonly attributionScope: AttributionScope;
  readonly stockEvidence: PlanningEvidenceRecord;
  readonly reservationEvidence: PlanningEvidenceRecord;
  readonly thresholdPolicy: ReplenishmentThresholdPolicyInput;
  readonly demandObservation: DemandObservationInput | null;
  readonly pendingTransfers: readonly BatchAwarePendingTransferInput[];
  readonly candidateDonors: readonly CandidateDonorWarehouseInput[];
  readonly policyEnvelope: ReplenishmentPolicyRefEnvelope | null;
}

/**
 * Deterministic canonical composite identity key for pending transfer
 * deduplication (length-prefixed to eliminate delimiter collision).
 */
export interface PendingTransferIdentityKey {
  readonly transferId: TransferId;
  readonly direction: 'inbound' | 'outbound';
  readonly warehouseId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date.now(), Zero localeCompare(), Zero Floats)
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const STRICT_PRINTABLE_ASCII_NO_EDGE_WS = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const ISO_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
const MAX_ID_LENGTH = 128;
const MAX_TEXT_LENGTH = 200;
const MAX_INTEGER_DAYS = 36500;

const VALID_LIFECYCLE_STATUSES = new Set<string>(Object.values(TransferLifecycleStatus));
const TERMINAL_TRANSFER_STATUSES = new Set<string>([
  TransferLifecycleStatus.Received,
  TransferLifecycleStatus.Rejected,
  TransferLifecycleStatus.Cancelled,
]);
const ALLOWED_THRESHOLD_POLICY_DOMAINS = new Set<PlanningPolicyDomain>([
  PlanningPolicyDomain.MinimumStock,
  PlanningPolicyDomain.SafetyStock,
  PlanningPolicyDomain.ReplenishmentReview,
]);
const ALLOWED_DONOR_POLICY_DOMAINS = new Set<PlanningPolicyDomain>([
  PlanningPolicyDomain.SafetyStock,
  PlanningPolicyDomain.ReplenishmentReview,
]);

const ALLOWED_THRESHOLD_POLICY_KEYS = new Set([
  'policyRef',
  'baseUnitId',
  'minimumStockQty',
  'safetyStockQty',
  'targetStockQty',
  'reorderPointQty',
  'leadTimeDays',
  'reviewPeriodDays',
  'allowCrossWarehouseSplitting',
  'minimumOrderMultipleQty',
]);
const ALLOWED_DONOR_POLICY_KEYS = new Set([
  'policyRef',
  'baseUnitId',
  'protectedBufferQty',
  'allowBatchSplitting',
]);
const ALLOWED_DEMAND_CONTEXT_KEYS = new Set([
  'observationRefId',
  'windowStartDate',
  'windowEndDate',
  'timezone',
  'evidence',
]);
const ALLOWED_DEMAND_INPUT_KEYS = new Set([
  'context',
  'productId',
  'baseUnitId',
  'observedDemandQty',
  'aggregationMethod',
  'isForecast',
]);
const ALLOWED_PENDING_TRANSFER_REF_KEYS = new Set([
  'transferId',
  'direction',
  'warehouse',
  'productId',
  'quantity',
  'sourceRevision',
  'evidenceId',
]);
const ALLOWED_BATCH_PENDING_TRANSFER_KEYS = new Set([
  'ref',
  'trackingMode',
  'baseUnitId',
  'batchId',
  'expiryDate',
  'lifecycleStatus',
  'evidence',
]);
const ALLOWED_CANDIDATE_SOURCE_KEYS = new Set([
  'sourceWarehouse',
  'surplusEvidence',
  'batchEvidence',
  'claimedSurplusQty',
]);
const ALLOWED_CANDIDATE_DONOR_KEYS = new Set([
  'candidate',
  'baseUnitId',
  'donorAvailableUnreservedQty',
  'donorOutboundPendingQty',
  'reservationSubtractedOnce',
  'attributionScope',
  'protectionPolicy',
]);
const ALLOWED_POLICY_ENVELOPE_KEYS = new Set([
  'planId',
  'policyRefs',
  'res02EnvelopeNote',
]);
const ALLOWED_ADVISORY_INPUT_KEYS = new Set([
  'planId',
  'evaluationContext',
  'destinationWarehouse',
  'position',
  'destinationAvailableUnreservedQty',
  'reservationSubtractedOnce',
  'attributionScope',
  'stockEvidence',
  'reservationEvidence',
  'thresholdPolicy',
  'demandObservation',
  'pendingTransfers',
  'candidateDonors',
  'policyEnvelope',
]);

const OUTCOME_PRIORITY: Readonly<Record<Exclude<ReplenishmentInputValidationOutcome, 'VALID'>, number>> = {
  SCOPE_VIOLATION: 6,
  INVALID_INPUT: 5,
  CONFLICTING_EVIDENCE: 4,
  STALE_EVIDENCE: 3,
  INSUFFICIENT_EVIDENCE: 2,
  POLICY_PENDING: 1,
};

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

function encodePart(value: string): string {
  return `${value.length}:${value}`;
}

export function buildPendingTransferIdentityKey(parts: PendingTransferIdentityKey): string {
  return [
    encodePart(parts.transferId),
    encodePart(parts.direction),
    encodePart(parts.warehouseId),
    encodePart(parts.productId),
    parts.batchId === null ? 'null' : `id:${encodePart(parts.batchId)}`,
  ].join('|');
}

function buildDonorWarehouseKey(tenantId: string, warehouseId: string): string {
  return `${encodePart(tenantId)}|${encodePart(warehouseId)}`;
}

function buildPolicyPairKey(policyId: string, policyDomain: string): string {
  return `${encodePart(policyId)}|${encodePart(policyDomain)}`;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function cloneJsonLike<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonLike(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    out[key] = cloneJsonLike((value as Record<string, unknown>)[key]);
  }
  return out as T;
}

function isStrictNonEmptyId(raw: unknown, maxLength = MAX_ID_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLength &&
    !CONTROL_CHAR_PATTERN.test(raw) &&
    STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)
  );
}

function isStrictPrintableText(raw: unknown, maxLength = MAX_TEXT_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLength &&
    raw.trim() === raw &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function isStrictIsoDatetime(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const match = ISO_DATETIME_PATTERN.exec(raw);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tz = match[8];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return false;
  }
  if (tz !== 'Z') {
    const tzHour = Number(tz.slice(1, 3));
    const tzMin = Number(tz.slice(4, 6));
    if (tzHour > 23 || tzMin > 59) return false;
  }
  return true;
}

function pushIssue(
  issues: ReplenishmentInputIssue[],
  code: ReplenishmentInputErrorCode,
  outcome: Exclude<ReplenishmentInputValidationOutcome, 'VALID'>,
  field: string,
  message: string,
  options?: {
    readonly evidenceIds?: readonly PlanningEvidenceId[];
    readonly policyId?: PolicyId | null;
  },
): void {
  const uniqueIds = options?.evidenceIds
    ? Array.from(new Set(options.evidenceIds)).sort(utf16Compare)
    : [];
  issues.push(
    Object.freeze({
      code,
      outcome,
      field,
      message,
      evidenceIds: Object.freeze(uniqueIds),
      policyId: options?.policyId ?? null,
    }),
  );
}

function checkUnknownKeys(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  fieldPrefix: string,
  issues: ReplenishmentInputIssue[],
): void {
  const keys = Object.keys(raw).sort(utf16Compare);
  for (const key of keys) {
    if (!allowed.has(key)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.UnknownField,
        'INVALID_INPUT',
        fieldPrefix ? `${fieldPrefix}.${key}` : key,
        `Unexpected field "${key}" is not allowed.`,
      );
    }
  }
}

function finalizeResult<TValue>(
  value: TValue,
  issues: ReplenishmentInputIssue[],
): ReplenishmentInputValidationResult<TValue> {
  if (issues.length === 0) {
    return Object.freeze({
      valid: true as const,
      outcome: 'VALID' as const,
      value: deepFreeze(cloneJsonLike(value)),
      issues: Object.freeze([] as const),
      nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
    });
  }
  const sorted = [...issues].sort((a, b) => {
    const codeCmp = utf16Compare(a.code, b.code);
    if (codeCmp !== 0) return codeCmp;
    const fieldCmp = utf16Compare(a.field, b.field);
    if (fieldCmp !== 0) return fieldCmp;
    return utf16Compare(a.message, b.message);
  });
  let worst: Exclude<ReplenishmentInputValidationOutcome, 'VALID'> = sorted[0].outcome;
  for (let i = 1; i < sorted.length; i += 1) {
    if (OUTCOME_PRIORITY[sorted[i].outcome] > OUTCOME_PRIORITY[worst]) {
      worst = sorted[i].outcome;
    }
  }
  return Object.freeze({
    valid: false as const,
    outcome: worst,
    value: null,
    issues: Object.freeze(sorted),
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  });
}

function parseNonNegativeScaledOrNull(
  raw: unknown,
  field: string,
  issues: ReplenishmentInputIssue[],
  options?: { readonly strictlyPositive?: boolean; readonly policyId?: PolicyId | null },
): bigint | null {
  if (raw === null) {
    return null;
  }
  const parsed = parseInventoryScaledQuantity(raw, {
    allowNegative: false,
    fieldName: field,
  });
  if (!parsed.valid) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidQuantity,
      'INVALID_INPUT',
      field,
      parsed.message,
      { policyId: options?.policyId ?? null },
    );
    return null;
  }
  const asBigInt = BigInt(parsed.value);
  if (asBigInt > MAX_INVENTORY_SCALED_QUANTITY) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidQuantity,
      'INVALID_INPUT',
      field,
      `${field} exceeds MAX_INVENTORY_SCALED_QUANTITY.`,
      { policyId: options?.policyId ?? null },
    );
    return null;
  }
  if (options?.strictlyPositive && asBigInt <= 0n) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidQuantity,
      'INVALID_INPUT',
      field,
      `${field} must be strictly positive when configured.`,
      { policyId: options?.policyId ?? null },
    );
    return null;
  }
  return asBigInt;
}

function parseNonNegativeIntOrNull(
  raw: unknown,
  field: string,
  issues: ReplenishmentInputIssue[],
  policyId: PolicyId | null,
): number | null {
  if (raw === null) return null;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > MAX_INTEGER_DAYS) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIntegerParam,
      'INVALID_INPUT',
      field,
      `${field} must be null or an integer between 0 and ${MAX_INTEGER_DAYS}.`,
      { policyId },
    );
    return null;
  }
  return raw;
}

function inspectEvidenceRecord(
  raw: unknown,
  field: string,
  expectedSourceType: PlanningEvidenceRecord['sourceType'],
  expectedEvaluatedAt: string | null,
  issues: ReplenishmentInputIssue[],
): PlanningEvidenceRecord | null {
  const res = validatePlanningEvidenceRecord(
    raw,
    expectedEvaluatedAt ?? undefined,
    [expectedSourceType],
  );
  if (!res.valid) {
    const rawRec = isPlainObject(raw) ? raw : null;
    const rawId =
      rawRec && isStrictNonEmptyId(rawRec.evidenceId)
        ? (rawRec.evidenceId as PlanningEvidenceId)
        : null;
    const evIds = rawId ? [rawId] : [];
    const mappedCode =
      res.code === 'PLANNING_STALE_EVIDENCE'
        ? ReplenishmentInputErrorCode.StaleEvidence
        : res.code === 'PLANNING_CONFLICTING_EVIDENCE'
          ? ReplenishmentInputErrorCode.ConflictingEvidence
          : res.code === 'PLANNING_INCOMPLETE_EVIDENCE'
            ? ReplenishmentInputErrorCode.IncompleteEvidence
            : res.code === 'PLANNING_INVALID_TIMESTAMP'
              ? ReplenishmentInputErrorCode.InvalidTimestamp
              : res.code === 'PLANNING_MISSING_EVIDENCE'
                ? ReplenishmentInputErrorCode.MissingEvidence
                : ReplenishmentInputErrorCode.MalformedInput;
    const mappedOutcome: Exclude<ReplenishmentInputValidationOutcome, 'VALID'> =
      mappedCode === ReplenishmentInputErrorCode.StaleEvidence
        ? 'STALE_EVIDENCE'
        : mappedCode === ReplenishmentInputErrorCode.ConflictingEvidence
          ? 'CONFLICTING_EVIDENCE'
          : mappedCode === ReplenishmentInputErrorCode.IncompleteEvidence ||
              mappedCode === ReplenishmentInputErrorCode.MissingEvidence
            ? 'INSUFFICIENT_EVIDENCE'
            : 'INVALID_INPUT';
    pushIssue(issues, mappedCode, mappedOutcome, field, res.message, { evidenceIds: evIds });
    return null;
  }

  const record = res.value;
  if (record.sourceType !== expectedSourceType) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.EvidenceSourceMismatch,
      'INVALID_INPUT',
      `${field}.sourceType`,
      `Expected sourceType "${expectedSourceType}" but received "${record.sourceType}".`,
      { evidenceIds: [record.evidenceId] },
    );
  }
  if (expectedEvaluatedAt !== null && record.evaluatedAt !== expectedEvaluatedAt) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.EvidenceEvaluationMismatch,
      'CONFLICTING_EVIDENCE',
      `${field}.evaluatedAt`,
      `Evidence evaluatedAt "${record.evaluatedAt}" does not match context evaluatedAt "${expectedEvaluatedAt}".`,
      { evidenceIds: [record.evidenceId] },
    );
  }
  if (
    record.completeness === EvidenceCondition.Conflicting ||
    record.freshness === EvidenceCondition.Conflicting ||
    record.conflictsWithEvidenceIds.length > 0
  ) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.ConflictingEvidence,
      'CONFLICTING_EVIDENCE',
      field,
      `Evidence record "${record.evidenceId}" reports conflicting state.`,
      { evidenceIds: [record.evidenceId, ...record.conflictsWithEvidenceIds] },
    );
  }
  if (record.freshness === EvidenceCondition.Stale) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.StaleEvidence,
      'STALE_EVIDENCE',
      `${field}.freshness`,
      `Evidence record "${record.evidenceId}" is stale.`,
      { evidenceIds: [record.evidenceId] },
    );
  } else if (record.freshness !== EvidenceCondition.Verified) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.IncompleteEvidence,
      'INSUFFICIENT_EVIDENCE',
      `${field}.freshness`,
      `Evidence record "${record.evidenceId}" freshness is "${record.freshness}" (requires VERIFIED).`,
      { evidenceIds: [record.evidenceId] },
    );
  }
  if (record.completeness === EvidenceCondition.Missing) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MissingEvidence,
      'INSUFFICIENT_EVIDENCE',
      `${field}.completeness`,
      `Evidence record "${record.evidenceId}" completeness is MISSING.`,
      { evidenceIds: [record.evidenceId] },
    );
  } else if (
    record.completeness !== EvidenceCondition.Verified &&
    record.completeness !== EvidenceCondition.Conflicting
  ) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.IncompleteEvidence,
      'INSUFFICIENT_EVIDENCE',
      `${field}.completeness`,
      `Evidence record "${record.evidenceId}" completeness is "${record.completeness}" (requires VERIFIED).`,
      { evidenceIds: [record.evidenceId] },
    );
  }
  return record;
}

// ---------------------------------------------------------------------------
// Public Validators
// ---------------------------------------------------------------------------

function collectThresholdPolicyIssues(
  raw: unknown,
  field: string,
  issues: ReplenishmentInputIssue[],
): ReplenishmentThresholdPolicyInput | null {
  if (!isPlainObject(raw)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      field,
      `${field} must be a plain object.`,
    );
    return null;
  }
  checkUnknownKeys(raw, ALLOWED_THRESHOLD_POLICY_KEYS, field, issues);

  const policyRes = validatePolicyReference(raw.policyRef);
  let policyId: PolicyId | null = null;
  let policyResolved = false;
  if (!policyRes.valid) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyPending,
      'POLICY_PENDING',
      `${field}.policyRef`,
      policyRes.message,
    );
  } else {
    policyId = policyRes.value.policyId;
    if (!ALLOWED_THRESHOLD_POLICY_DOMAINS.has(policyRes.value.policyDomain)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidIdentity,
        'INVALID_INPUT',
        `${field}.policyRef.policyDomain`,
        `Unsupported threshold policyDomain "${policyRes.value.policyDomain}".`,
        { policyId },
      );
    }
    if (policyRes.value.status !== PolicyResolutionStatus.Resolved) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.PolicyPending,
        'POLICY_PENDING',
        `${field}.policyRef.status`,
        `Threshold policy "${policyId}" is "${policyRes.value.status}" (requires POLICY_RESOLVED).`,
        { policyId },
      );
    } else {
      policyResolved = true;
    }
  }

  if (!isStrictNonEmptyId(raw.baseUnitId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      `${field}.baseUnitId`,
      'baseUnitId must be a valid non-empty printable ASCII identifier.',
      { policyId },
    );
  }

  const minQty = parseNonNegativeScaledOrNull(raw.minimumStockQty, `${field}.minimumStockQty`, issues, {
    policyId,
  });
  const safetyQty = parseNonNegativeScaledOrNull(raw.safetyStockQty, `${field}.safetyStockQty`, issues, {
    policyId,
  });
  const targetQty = parseNonNegativeScaledOrNull(raw.targetStockQty, `${field}.targetStockQty`, issues, {
    policyId,
  });
  const reorderQty = parseNonNegativeScaledOrNull(raw.reorderPointQty, `${field}.reorderPointQty`, issues, {
    policyId,
  });
  const moqQty = parseNonNegativeScaledOrNull(
    raw.minimumOrderMultipleQty,
    `${field}.minimumOrderMultipleQty`,
    issues,
    { strictlyPositive: true, policyId },
  );

  parseNonNegativeIntOrNull(raw.leadTimeDays, `${field}.leadTimeDays`, issues, policyId);
  parseNonNegativeIntOrNull(raw.reviewPeriodDays, `${field}.reviewPeriodDays`, issues, policyId);

  if (
    raw.allowCrossWarehouseSplitting !== null &&
    typeof raw.allowCrossWarehouseSplitting !== 'boolean'
  ) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      `${field}.allowCrossWarehouseSplitting`,
      'allowCrossWarehouseSplitting must be boolean or null.',
      { policyId },
    );
  }

  if (policyResolved && minQty === null && reorderQty === null && targetQty === null) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyPending,
      'POLICY_PENDING',
      field,
      'Threshold policy is resolved but supplies no minimumStockQty, reorderPointQty, or targetStockQty.',
      { policyId },
    );
  }

  if (targetQty !== null && minQty !== null && targetQty < minQty) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyThresholdConflict,
      'INVALID_INPUT',
      `${field}.targetStockQty`,
      'targetStockQty cannot be less than minimumStockQty.',
      { policyId },
    );
  }
  if (targetQty !== null && safetyQty !== null && targetQty < safetyQty) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyThresholdConflict,
      'INVALID_INPUT',
      `${field}.targetStockQty`,
      'targetStockQty cannot be less than safetyStockQty.',
      { policyId },
    );
  }
  if (targetQty !== null && reorderQty !== null && targetQty < reorderQty) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyThresholdConflict,
      'INVALID_INPUT',
      `${field}.targetStockQty`,
      'targetStockQty cannot be less than reorderPointQty.',
      { policyId },
    );
  }
  if (minQty !== null && safetyQty !== null && minQty < safetyQty) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyThresholdConflict,
      'INVALID_INPUT',
      `${field}.minimumStockQty`,
      'minimumStockQty cannot be less than safetyStockQty.',
      { policyId },
    );
  }

  // Silence unused variable warning while keeping moq validation explicit
  void moqQty;

  return raw as unknown as ReplenishmentThresholdPolicyInput;
}

export function validateReplenishmentThresholdPolicyInput(
  raw: unknown,
): ReplenishmentInputValidationResult<ReplenishmentThresholdPolicyInput> {
  const issues: ReplenishmentInputIssue[] = [];
  const parsed = collectThresholdPolicyIssues(raw, 'thresholdPolicy', issues);
  return finalizeResult(parsed as ReplenishmentThresholdPolicyInput, issues);
}

function collectDonorProtectionPolicyIssues(
  raw: unknown,
  field: string,
  issues: ReplenishmentInputIssue[],
): DonorProtectionPolicyInput | null {
  if (!isPlainObject(raw)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      field,
      `${field} must be a plain object.`,
    );
    return null;
  }
  checkUnknownKeys(raw, ALLOWED_DONOR_POLICY_KEYS, field, issues);

  const policyRes = validatePolicyReference(raw.policyRef);
  let policyId: PolicyId | null = null;
  let policyResolved = false;
  if (!policyRes.valid) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyPending,
      'POLICY_PENDING',
      `${field}.policyRef`,
      policyRes.message,
    );
  } else {
    policyId = policyRes.value.policyId;
    if (!ALLOWED_DONOR_POLICY_DOMAINS.has(policyRes.value.policyDomain)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidIdentity,
        'INVALID_INPUT',
        `${field}.policyRef.policyDomain`,
        `Unsupported donor protection policyDomain "${policyRes.value.policyDomain}".`,
        { policyId },
      );
    }
    if (policyRes.value.status !== PolicyResolutionStatus.Resolved) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.PolicyPending,
        'POLICY_PENDING',
        `${field}.policyRef.status`,
        `Donor protection policy "${policyId}" is "${policyRes.value.status}" (requires POLICY_RESOLVED).`,
        { policyId },
      );
    } else {
      policyResolved = true;
    }
  }

  if (!isStrictNonEmptyId(raw.baseUnitId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      `${field}.baseUnitId`,
      'baseUnitId must be a valid non-empty printable ASCII identifier.',
      { policyId },
    );
  }

  const bufferQty = parseNonNegativeScaledOrNull(
    raw.protectedBufferQty,
    `${field}.protectedBufferQty`,
    issues,
    { policyId },
  );

  if (raw.allowBatchSplitting !== null && typeof raw.allowBatchSplitting !== 'boolean') {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      `${field}.allowBatchSplitting`,
      'allowBatchSplitting must be boolean or null.',
      { policyId },
    );
  }

  if (policyResolved && bufferQty === null && raw.protectedBufferQty === null) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyPending,
      'POLICY_PENDING',
      `${field}.protectedBufferQty`,
      'protectedBufferQty is null; donor surplus cannot be derived without an explicit buffer policy value.',
      { policyId },
    );
  }

  return raw as unknown as DonorProtectionPolicyInput;
}

export function validateDonorProtectionPolicyInput(
  raw: unknown,
): ReplenishmentInputValidationResult<DonorProtectionPolicyInput> {
  const issues: ReplenishmentInputIssue[] = [];
  const parsed = collectDonorProtectionPolicyIssues(raw, 'protectionPolicy', issues);
  return finalizeResult(parsed as DonorProtectionPolicyInput, issues);
}

function collectDemandObservationIssues(
  raw: unknown,
  field: string,
  expectedEvaluatedAt: string | null,
  issues: ReplenishmentInputIssue[],
): DemandObservationInput | null {
  if (!isPlainObject(raw)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      field,
      `${field} must be a plain object.`,
    );
    return null;
  }
  checkUnknownKeys(raw, ALLOWED_DEMAND_INPUT_KEYS, field, issues);

  if (raw.isForecast !== false) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.ForecastForbidden,
      'INVALID_INPUT',
      `${field}.isForecast`,
      'isForecast must strictly be false; automated demand forecasting is excluded in P3.7.4-A.',
    );
  }
  if (!isStrictNonEmptyId(raw.productId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      `${field}.productId`,
      'productId must be a valid non-empty printable ASCII identifier.',
    );
  }
  if (!isStrictNonEmptyId(raw.baseUnitId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      `${field}.baseUnitId`,
      'baseUnitId must be a valid non-empty printable ASCII identifier.',
    );
  }
  if (raw.aggregationMethod !== null && !isStrictPrintableText(raw.aggregationMethod, 128)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      `${field}.aggregationMethod`,
      'aggregationMethod must be null or a valid non-empty printable string.',
    );
  }

  parseNonNegativeScaledOrNull(raw.observedDemandQty, `${field}.observedDemandQty`, issues);

  if (!isPlainObject(raw.context)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      `${field}.context`,
      'context must be a plain object.',
    );
    return null;
  }
  checkUnknownKeys(raw.context, ALLOWED_DEMAND_CONTEXT_KEYS, `${field}.context`, issues);

  if (!isStrictNonEmptyId(raw.context.observationRefId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      `${field}.context.observationRefId`,
      'observationRefId must be a valid non-empty printable ASCII identifier.',
    );
  }

  const startRes = validateIsoDateOnly(raw.context.windowStartDate, `${field}.context.windowStartDate`);
  const endRes = validateIsoDateOnly(raw.context.windowEndDate, `${field}.context.windowEndDate`);
  if (!startRes.valid) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidDateWindow,
      'INVALID_INPUT',
      `${field}.context.windowStartDate`,
      startRes.message,
    );
  }
  if (!endRes.valid) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidDateWindow,
      'INVALID_INPUT',
      `${field}.context.windowEndDate`,
      endRes.message,
    );
  }
  if (startRes.valid && endRes.valid && utf16Compare(startRes.value, endRes.value) > 0) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidDateWindow,
      'INVALID_INPUT',
      `${field}.context`,
      'windowStartDate must not be after windowEndDate.',
    );
  }
  if (raw.context.timezone !== null && !isStrictPrintableText(raw.context.timezone, 100)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidTimestamp,
      'INVALID_INPUT',
      `${field}.context.timezone`,
      'timezone must be null or a valid non-empty printable string.',
    );
  } else if (raw.context.timezone === null) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.IncompleteEvidence,
      'INSUFFICIENT_EVIDENCE',
      `${field}.context.timezone`,
      'Demand observation window timezone is null (never defaulted to UTC or host timezone).',
    );
  }

  const evidence = inspectEvidenceRecord(
    raw.context.evidence,
    `${field}.context.evidence`,
    'demand_history',
    expectedEvaluatedAt,
    issues,
  );
  if (raw.observedDemandQty === null && evidence !== null) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.IncompleteEvidence,
      'INSUFFICIENT_EVIDENCE',
      `${field}.observedDemandQty`,
      'observedDemandQty is null; demand volume is unavailable.',
      { evidenceIds: [evidence.evidenceId] },
    );
  }

  return raw as unknown as DemandObservationInput;
}

export function validateDemandObservationInput(
  raw: unknown,
  expectedEvaluatedAt?: string,
): ReplenishmentInputValidationResult<DemandObservationInput> {
  const issues: ReplenishmentInputIssue[] = [];
  if (expectedEvaluatedAt !== undefined && !isStrictIsoDatetime(expectedEvaluatedAt)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidTimestamp,
      'INVALID_INPUT',
      'expectedEvaluatedAt',
      'expectedEvaluatedAt must be a strict ISO-8601 timestamp with timezone offset or Z.',
    );
  }
  const parsed = collectDemandObservationIssues(
    raw,
    'demandObservation',
    expectedEvaluatedAt ?? null,
    issues,
  );
  return finalizeResult(parsed as DemandObservationInput, issues);
}

function collectBatchAwarePendingTransferIssues(
  raw: unknown,
  field: string,
  expectedEvaluatedAt: string | null,
  issues: ReplenishmentInputIssue[],
): BatchAwarePendingTransferInput | null {
  if (!isPlainObject(raw)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      field,
      `${field} must be a plain object.`,
    );
    return null;
  }
  checkUnknownKeys(raw, ALLOWED_BATCH_PENDING_TRANSFER_KEYS, field, issues);

  if (raw.trackingMode !== 'batch_tracked' && raw.trackingMode !== 'non_batch') {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      `${field}.trackingMode`,
      'trackingMode must be "batch_tracked" or "non_batch".',
    );
  }
  if (!isStrictNonEmptyId(raw.baseUnitId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      `${field}.baseUnitId`,
      'baseUnitId must be a valid non-empty printable ASCII identifier.',
    );
  }

  if (raw.trackingMode === 'batch_tracked') {
    const batchRes = validateBatchIdentifierStrict(raw.batchId, `${field}.batchId`);
    if (!batchRes.valid) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.BatchIdentityRequired,
        'INVALID_INPUT',
        `${field}.batchId`,
        batchRes.message,
      );
    }
    if (raw.expiryDate !== null) {
      const expRes = validateIsoDateOnly(raw.expiryDate, `${field}.expiryDate`);
      if (!expRes.valid) {
        pushIssue(
          issues,
          ReplenishmentInputErrorCode.InvalidDateWindow,
          'INVALID_INPUT',
          `${field}.expiryDate`,
          expRes.message,
        );
      }
    }
  } else if (raw.trackingMode === 'non_batch') {
    if (raw.batchId !== null) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.BatchIdentityForbidden,
        'INVALID_INPUT',
        `${field}.batchId`,
        'non_batch pending transfer must have batchId: null.',
      );
    }
    if (raw.expiryDate !== null) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.BatchIdentityForbidden,
        'INVALID_INPUT',
        `${field}.expiryDate`,
        'non_batch pending transfer must have expiryDate: null.',
      );
    }
  }

  if (typeof raw.lifecycleStatus !== 'string' || !VALID_LIFECYCLE_STATUSES.has(raw.lifecycleStatus)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidLifecycleStatus,
      'INVALID_INPUT',
      `${field}.lifecycleStatus`,
      'lifecycleStatus must be a valid TransferLifecycleStatus value.',
    );
  } else if (TERMINAL_TRANSFER_STATUSES.has(raw.lifecycleStatus)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidLifecycleStatus,
      'INVALID_INPUT',
      `${field}.lifecycleStatus`,
      `Terminal transfer status "${raw.lifecycleStatus}" cannot be treated as a pending transfer.`,
    );
  }

  if (!isPlainObject(raw.ref)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      `${field}.ref`,
      'ref must be a plain object.',
    );
  } else {
    checkUnknownKeys(raw.ref, ALLOWED_PENDING_TRANSFER_REF_KEYS, `${field}.ref`, issues);
    if (!isStrictNonEmptyId(raw.ref.transferId)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidIdentity,
        'INVALID_INPUT',
        `${field}.ref.transferId`,
        'transferId must be a valid non-empty printable ASCII identifier.',
      );
    }
    if (raw.ref.direction !== 'inbound' && raw.ref.direction !== 'outbound') {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.MalformedInput,
        'INVALID_INPUT',
        `${field}.ref.direction`,
        'direction must be "inbound" or "outbound".',
      );
    }
    const whRes = validateWarehouseAttributionRef(raw.ref.warehouse);
    if (!whRes.valid) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidIdentity,
        'INVALID_INPUT',
        `${field}.ref.warehouse`,
        whRes.message,
      );
    }
    if (!isStrictNonEmptyId(raw.ref.productId)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidIdentity,
        'INVALID_INPUT',
        `${field}.ref.productId`,
        'productId must be a valid non-empty printable ASCII identifier.',
      );
    }
    parseNonNegativeScaledOrNull(raw.ref.quantity, `${field}.ref.quantity`, issues, {
      strictlyPositive: true,
    });
    if (raw.ref.sourceRevision !== null && !isStrictNonEmptyId(raw.ref.sourceRevision)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidIdentity,
        'INVALID_INPUT',
        `${field}.ref.sourceRevision`,
        'sourceRevision must be null or a valid non-empty printable ASCII identifier.',
      );
    }
    if (!isStrictNonEmptyId(raw.ref.evidenceId)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidIdentity,
        'INVALID_INPUT',
        `${field}.ref.evidenceId`,
        'evidenceId must be a valid non-empty printable ASCII identifier.',
      );
    }
  }

  const evidence = inspectEvidenceRecord(
    raw.evidence,
    `${field}.evidence`,
    'pending_transfer',
    expectedEvaluatedAt,
    issues,
  );
  if (evidence !== null && isPlainObject(raw.ref)) {
    if (raw.ref.evidenceId !== evidence.evidenceId) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.EvidenceSourceMismatch,
        'CONFLICTING_EVIDENCE',
        `${field}.ref.evidenceId`,
        `ref.evidenceId "${String(raw.ref.evidenceId)}" does not match evidence.evidenceId "${evidence.evidenceId}".`,
        { evidenceIds: [evidence.evidenceId] },
      );
    }
    if (raw.ref.sourceRevision !== evidence.sourceRevision) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.EvidenceRevisionMismatch,
        'CONFLICTING_EVIDENCE',
        `${field}.ref.sourceRevision`,
        `ref.sourceRevision "${String(raw.ref.sourceRevision)}" does not match evidence.sourceRevision "${String(evidence.sourceRevision)}".`,
        { evidenceIds: [evidence.evidenceId] },
      );
    }
  }

  return raw as unknown as BatchAwarePendingTransferInput;
}

export function validateBatchAwarePendingTransferInput(
  raw: unknown,
  expectedEvaluatedAt?: string,
): ReplenishmentInputValidationResult<BatchAwarePendingTransferInput> {
  const issues: ReplenishmentInputIssue[] = [];
  if (expectedEvaluatedAt !== undefined && !isStrictIsoDatetime(expectedEvaluatedAt)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidTimestamp,
      'INVALID_INPUT',
      'expectedEvaluatedAt',
      'expectedEvaluatedAt must be a strict ISO-8601 timestamp with timezone offset or Z.',
    );
  }
  const parsed = collectBatchAwarePendingTransferIssues(
    raw,
    'pendingTransfer',
    expectedEvaluatedAt ?? null,
    issues,
  );
  return finalizeResult(parsed as BatchAwarePendingTransferInput, issues);
}

function collectCandidateDonorIssues(
  raw: unknown,
  field: string,
  expectedEvaluatedAt: string | null,
  issues: ReplenishmentInputIssue[],
): CandidateDonorWarehouseInput | null {
  if (!isPlainObject(raw)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      field,
      `${field} must be a plain object.`,
    );
    return null;
  }
  checkUnknownKeys(raw, ALLOWED_CANDIDATE_DONOR_KEYS, field, issues);

  if (!isStrictNonEmptyId(raw.baseUnitId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      `${field}.baseUnitId`,
      'baseUnitId must be a valid non-empty printable ASCII identifier.',
    );
  }
  if (raw.reservationSubtractedOnce !== true) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.ReservationBasisViolation,
      'INVALID_INPUT',
      `${field}.reservationSubtractedOnce`,
      'reservationSubtractedOnce must literally be true.',
    );
  }
  if (raw.attributionScope !== 'attributed' && raw.attributionScope !== 'legacy_unassigned') {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      `${field}.attributionScope`,
      'attributionScope must be "attributed" or "legacy_unassigned".',
    );
  } else if (raw.attributionScope === 'legacy_unassigned') {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.LegacyAttributionBlocked,
      'INSUFFICIENT_EVIDENCE',
      `${field}.attributionScope`,
      'legacy_unassigned donor stock cannot be used for warehouse-level planning.',
    );
  }

  const donorAvail = parseNonNegativeScaledOrNull(
    raw.donorAvailableUnreservedQty,
    `${field}.donorAvailableUnreservedQty`,
    issues,
  );
  parseNonNegativeScaledOrNull(
    raw.donorOutboundPendingQty,
    `${field}.donorOutboundPendingQty`,
    issues,
  );

  if (!isPlainObject(raw.candidate)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      `${field}.candidate`,
      'candidate must be a plain object.',
    );
  } else {
    checkUnknownKeys(raw.candidate, ALLOWED_CANDIDATE_SOURCE_KEYS, `${field}.candidate`, issues);
    const whRes = validateWarehouseAttributionRef(raw.candidate.sourceWarehouse);
    if (!whRes.valid) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidIdentity,
        'INVALID_INPUT',
        `${field}.candidate.sourceWarehouse`,
        whRes.message,
      );
    }
    const surplusEv = inspectEvidenceRecord(
      raw.candidate.surplusEvidence,
      `${field}.candidate.surplusEvidence`,
      'candidate_surplus',
      expectedEvaluatedAt,
      issues,
    );
    parseNonNegativeScaledOrNull(
      raw.candidate.claimedSurplusQty,
      `${field}.candidate.claimedSurplusQty`,
      issues,
    );
    if (donorAvail === null && raw.donorAvailableUnreservedQty === null) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.IncompleteEvidence,
        'INSUFFICIENT_EVIDENCE',
        `${field}.donorAvailableUnreservedQty`,
        'donorAvailableUnreservedQty is null; donor surplus cannot be verified.',
        { evidenceIds: surplusEv ? [surplusEv.evidenceId] : [] },
      );
    }
    if (!Array.isArray(raw.candidate.batchEvidence)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.MalformedInput,
        'INVALID_INPUT',
        `${field}.candidate.batchEvidence`,
        'batchEvidence must be an array.',
      );
    } else {
      for (let i = 0; i < raw.candidate.batchEvidence.length; i += 1) {
        inspectEvidenceRecord(
          raw.candidate.batchEvidence[i],
          `${field}.candidate.batchEvidence[${i}]`,
          'batch_projection',
          expectedEvaluatedAt,
          issues,
        );
      }
    }
  }

  const prot = collectDonorProtectionPolicyIssues(
    raw.protectionPolicy,
    `${field}.protectionPolicy`,
    issues,
  );
  if (
    prot !== null &&
    isStrictNonEmptyId(raw.baseUnitId) &&
    isStrictNonEmptyId(prot.baseUnitId) &&
    prot.baseUnitId !== raw.baseUnitId
  ) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.UnitMismatch,
      'INVALID_INPUT',
      `${field}.protectionPolicy.baseUnitId`,
      `Donor protection policy baseUnitId "${prot.baseUnitId}" does not match donor baseUnitId "${raw.baseUnitId}".`,
    );
  }

  return raw as unknown as CandidateDonorWarehouseInput;
}

export function validateCandidateDonorWarehouseInput(
  raw: unknown,
  expectedEvaluatedAt?: string,
): ReplenishmentInputValidationResult<CandidateDonorWarehouseInput> {
  const issues: ReplenishmentInputIssue[] = [];
  if (expectedEvaluatedAt !== undefined && !isStrictIsoDatetime(expectedEvaluatedAt)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidTimestamp,
      'INVALID_INPUT',
      'expectedEvaluatedAt',
      'expectedEvaluatedAt must be a strict ISO-8601 timestamp with timezone offset or Z.',
    );
  }
  const parsed = collectCandidateDonorIssues(
    raw,
    'candidateDonor',
    expectedEvaluatedAt ?? null,
    issues,
  );
  return finalizeResult(parsed as CandidateDonorWarehouseInput, issues);
}

function collectPolicyEnvelopeIssues(
  raw: unknown,
  field: string,
  issues: ReplenishmentInputIssue[],
): ReplenishmentPolicyRefEnvelope | null {
  if (!isPlainObject(raw)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      field,
      `${field} must be a plain object.`,
    );
    return null;
  }
  checkUnknownKeys(raw, ALLOWED_POLICY_ENVELOPE_KEYS, field, issues);

  if (!isStrictNonEmptyId(raw.planId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      `${field}.planId`,
      'planId must be a valid non-empty printable ASCII identifier.',
    );
  }
  if (raw.res02EnvelopeNote !== 'additive_non_breaking_c1_alignment') {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.NonClaimViolation,
      'INVALID_INPUT',
      `${field}.res02EnvelopeNote`,
      'res02EnvelopeNote must equal "additive_non_breaking_c1_alignment".',
    );
  }
  if (!Array.isArray(raw.policyRefs) || raw.policyRefs.length === 0) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.PolicyPending,
      'POLICY_PENDING',
      `${field}.policyRefs`,
      'policyRefs must be a non-empty array of PolicyReference objects.',
    );
    return raw as unknown as ReplenishmentPolicyRefEnvelope;
  }
  const seenPairs = new Set<string>();
  for (let i = 0; i < raw.policyRefs.length; i += 1) {
    const pRes = validatePolicyReference(raw.policyRefs[i]);
    if (!pRes.valid) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.PolicyPending,
        'POLICY_PENDING',
        `${field}.policyRefs[${i}]`,
        pRes.message,
      );
      continue;
    }
    const pairKey = buildPolicyPairKey(pRes.value.policyId, pRes.value.policyDomain);
    if (seenPairs.has(pairKey)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.DuplicatePolicyRef,
        'CONFLICTING_EVIDENCE',
        `${field}.policyRefs[${i}]`,
        `Duplicate policy reference for (${pRes.value.policyId}, ${pRes.value.policyDomain}).`,
        { policyId: pRes.value.policyId },
      );
    } else {
      seenPairs.add(pairKey);
    }
  }
  return raw as unknown as ReplenishmentPolicyRefEnvelope;
}

export function validateReplenishmentPolicyRefEnvelope(
  raw: unknown,
): ReplenishmentInputValidationResult<ReplenishmentPolicyRefEnvelope> {
  const issues: ReplenishmentInputIssue[] = [];
  const parsed = collectPolicyEnvelopeIssues(raw, 'policyEnvelope', issues);
  return finalizeResult(parsed as ReplenishmentPolicyRefEnvelope, issues);
}

/**
 * Validates the complete caller-parameterized advisory replenishment planning
 * input envelope with strict tenant/warehouse, unit, batch, duplicate,
 * freshness, conflict, attribution-scope, and non-claim checks.
 */
export function validateAdvisoryReplenishmentPlanningInput(
  raw: unknown,
): ReplenishmentInputValidationResult<AdvisoryReplenishmentPlanningInput> {
  const issues: ReplenishmentInputIssue[] = [];
  if (!isPlainObject(raw)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      'input',
      'AdvisoryReplenishmentPlanningInput must be a plain object.',
    );
    return finalizeResult(null as unknown as AdvisoryReplenishmentPlanningInput, issues);
  }
  checkUnknownKeys(raw, ALLOWED_ADVISORY_INPUT_KEYS, '', issues);

  if (!isStrictNonEmptyId(raw.planId)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      'planId',
      'planId must be a valid non-empty printable ASCII identifier.',
    );
  }

  let expectedTenantId: TenantId | null = null;
  let expectedEvaluatedAt: string | null = null;
  const ctxRes = validatePlanningEvaluationContext(raw.evaluationContext);
  if (!ctxRes.valid) {
    pushIssue(
      issues,
      ctxRes.code === 'PLANNING_INVALID_TIMESTAMP'
        ? ReplenishmentInputErrorCode.InvalidTimestamp
        : ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      'evaluationContext',
      ctxRes.message,
    );
  } else {
    expectedTenantId = ctxRes.value.tenantId;
    if (!isStrictIsoDatetime(ctxRes.value.evaluatedAt)) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.InvalidTimestamp,
        'INVALID_INPUT',
        'evaluationContext.evaluatedAt',
        'evaluationContext.evaluatedAt must be a strict calendar-valid ISO-8601 timestamp.',
      );
    } else {
      expectedEvaluatedAt = ctxRes.value.evaluatedAt;
    }
  }

  const destWhRes = validateWarehouseAttributionRef(raw.destinationWarehouse);
  let destWh: WarehouseAttributionRef | null = null;
  if (!destWhRes.valid) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.InvalidIdentity,
      'INVALID_INPUT',
      'destinationWarehouse',
      destWhRes.message,
    );
  } else {
    destWh = destWhRes.value;
    if (expectedTenantId !== null && destWh.tenantId !== expectedTenantId) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.TenantMismatch,
        'SCOPE_VIOLATION',
        'destinationWarehouse.tenantId',
        `destinationWarehouse tenantId "${destWh.tenantId}" does not match context tenantId "${expectedTenantId}".`,
      );
    }
  }

  const posRes = validatePlanningBatchPositionRef(raw.position);
  let pos: PlanningBatchPositionRef | null = null;
  if (!posRes.valid) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      'position',
      posRes.message,
    );
  } else {
    pos = posRes.value;
  }

  if (raw.reservationSubtractedOnce !== true) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.ReservationBasisViolation,
      'INVALID_INPUT',
      'reservationSubtractedOnce',
      'reservationSubtractedOnce must literally be true.',
    );
  }

  if (raw.attributionScope !== 'attributed' && raw.attributionScope !== 'legacy_unassigned') {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      'attributionScope',
      'attributionScope must be "attributed" or "legacy_unassigned".',
    );
  } else if (raw.attributionScope === 'legacy_unassigned') {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.LegacyAttributionBlocked,
      'INSUFFICIENT_EVIDENCE',
      'attributionScope',
      'legacy_unassigned destination stock/reservations cannot produce warehouse-scoped replenishment plans.',
    );
  }

  const stockEv = inspectEvidenceRecord(
    raw.stockEvidence,
    'stockEvidence',
    'stock_projection',
    expectedEvaluatedAt,
    issues,
  );
  inspectEvidenceRecord(
    raw.reservationEvidence,
    'reservationEvidence',
    'reservation_snapshot',
    expectedEvaluatedAt,
    issues,
  );

  const destQty = parseNonNegativeScaledOrNull(
    raw.destinationAvailableUnreservedQty,
    'destinationAvailableUnreservedQty',
    issues,
  );
  if (destQty === null && raw.destinationAvailableUnreservedQty === null) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.IncompleteEvidence,
      'INSUFFICIENT_EVIDENCE',
      'destinationAvailableUnreservedQty',
      'destinationAvailableUnreservedQty is null; net position cannot be computed.',
      { evidenceIds: stockEv ? [stockEv.evidenceId] : [] },
    );
  }

  const thresholdPolicy = collectThresholdPolicyIssues(
    raw.thresholdPolicy,
    'thresholdPolicy',
    issues,
  );
  if (
    thresholdPolicy !== null &&
    pos !== null &&
    isStrictNonEmptyId(thresholdPolicy.baseUnitId) &&
    thresholdPolicy.baseUnitId !== pos.baseUnitId
  ) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.UnitMismatch,
      'INVALID_INPUT',
      'thresholdPolicy.baseUnitId',
      `thresholdPolicy.baseUnitId "${thresholdPolicy.baseUnitId}" does not match position.baseUnitId "${pos.baseUnitId}".`,
    );
  }

  if (raw.demandObservation !== null) {
    const demand = collectDemandObservationIssues(
      raw.demandObservation,
      'demandObservation',
      expectedEvaluatedAt,
      issues,
    );
    if (demand !== null && pos !== null) {
      if (isStrictNonEmptyId(demand.productId) && demand.productId !== pos.productId) {
        pushIssue(
          issues,
          ReplenishmentInputErrorCode.ProductMismatch,
          'INVALID_INPUT',
          'demandObservation.productId',
          `demandObservation.productId "${demand.productId}" does not match position.productId "${pos.productId}".`,
        );
      }
      if (isStrictNonEmptyId(demand.baseUnitId) && demand.baseUnitId !== pos.baseUnitId) {
        pushIssue(
          issues,
          ReplenishmentInputErrorCode.UnitMismatch,
          'INVALID_INPUT',
          'demandObservation.baseUnitId',
          `demandObservation.baseUnitId "${demand.baseUnitId}" does not match position.baseUnitId "${pos.baseUnitId}".`,
        );
      }
    }
  }

  // Pending transfers: structural + scope + unambiguous duplicate/conflict checks
  if (!Array.isArray(raw.pendingTransfers)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      'pendingTransfers',
      'pendingTransfers must be an array.',
    );
  } else {
    const seenTransferKeys = new Map<
      string,
      {
        readonly sourceRevision: string | null;
        readonly quantity: string;
        readonly lifecycleStatus: string;
      }
    >();
    const seenTransferScope = new Map<
      string,
      {
        readonly direction: string;
        readonly warehouseId: string;
        readonly productId: string;
        readonly baseUnitId: string;
        readonly lifecycleStatus: string;
        readonly sourceRevision: string | null;
      }
    >();

    for (let i = 0; i < raw.pendingTransfers.length; i += 1) {
      const entry = collectBatchAwarePendingTransferIssues(
        raw.pendingTransfers[i],
        `pendingTransfers[${i}]`,
        expectedEvaluatedAt,
        issues,
      );
      if (entry === null || !isPlainObject(entry.ref)) continue;

      const refWh = isPlainObject(entry.ref.warehouse) ? entry.ref.warehouse : null;
      if (
        expectedTenantId !== null &&
        refWh !== null &&
        isStrictNonEmptyId(refWh.tenantId) &&
        refWh.tenantId !== expectedTenantId
      ) {
        pushIssue(
          issues,
          ReplenishmentInputErrorCode.TenantMismatch,
          'SCOPE_VIOLATION',
          `pendingTransfers[${i}].ref.warehouse.tenantId`,
          `Pending transfer tenantId "${refWh.tenantId}" does not match context tenantId "${expectedTenantId}".`,
        );
      }

      if (pos !== null) {
        if (isStrictNonEmptyId(entry.ref.productId) && entry.ref.productId !== pos.productId) {
          pushIssue(
            issues,
            ReplenishmentInputErrorCode.ProductMismatch,
            'INVALID_INPUT',
            `pendingTransfers[${i}].ref.productId`,
            `Pending transfer productId "${entry.ref.productId}" does not match position.productId "${pos.productId}".`,
          );
        }
        if (isStrictNonEmptyId(entry.baseUnitId) && entry.baseUnitId !== pos.baseUnitId) {
          pushIssue(
            issues,
            ReplenishmentInputErrorCode.UnitMismatch,
            'INVALID_INPUT',
            `pendingTransfers[${i}].baseUnitId`,
            `Pending transfer baseUnitId "${entry.baseUnitId}" does not match position.baseUnitId "${pos.baseUnitId}".`,
          );
        }
        if (
          (entry.trackingMode === 'batch_tracked' || entry.trackingMode === 'non_batch') &&
          entry.trackingMode !== pos.trackingMode
        ) {
          pushIssue(
            issues,
            ReplenishmentInputErrorCode.TrackingModeMismatch,
            'INVALID_INPUT',
            `pendingTransfers[${i}].trackingMode`,
            `Pending transfer trackingMode "${entry.trackingMode}" does not match position.trackingMode "${pos.trackingMode}".`,
          );
        }
      }

      if (
        refWh !== null &&
        isStrictNonEmptyId(entry.ref.transferId) &&
        (entry.ref.direction === 'inbound' || entry.ref.direction === 'outbound') &&
        isStrictNonEmptyId(refWh.warehouseId) &&
        isStrictNonEmptyId(entry.ref.productId)
      ) {
        const key = buildPendingTransferIdentityKey({
          transferId: entry.ref.transferId as TransferId,
          direction: entry.ref.direction,
          warehouseId: refWh.warehouseId,
          productId: entry.ref.productId as ProductId,
          batchId: typeof entry.batchId === 'string' ? (entry.batchId as BatchId) : null,
        });
        const prev = seenTransferKeys.get(key);
        if (prev) {
          pushIssue(
            issues,
            prev.sourceRevision !== entry.ref.sourceRevision ||
              prev.quantity !== entry.ref.quantity ||
              prev.lifecycleStatus !== entry.lifecycleStatus
              ? ReplenishmentInputErrorCode.ConflictingPendingTransfer
              : ReplenishmentInputErrorCode.DuplicatePendingTransfer,
            'CONFLICTING_EVIDENCE',
            `pendingTransfers[${i}]`,
            `Duplicate or conflicting pending transfer entry for transferId "${entry.ref.transferId}".`,
          );
        } else {
          seenTransferKeys.set(key, {
            sourceRevision: entry.ref.sourceRevision,
            quantity: entry.ref.quantity,
            lifecycleStatus: entry.lifecycleStatus,
          });
        }

        const priorById = seenTransferScope.get(entry.ref.transferId);
        if (priorById) {
          if (
            priorById.lifecycleStatus !== entry.lifecycleStatus ||
            priorById.sourceRevision !== entry.ref.sourceRevision ||
            priorById.baseUnitId !== entry.baseUnitId
          ) {
            pushIssue(
              issues,
              ReplenishmentInputErrorCode.ConflictingPendingTransfer,
              'CONFLICTING_EVIDENCE',
              `pendingTransfers[${i}]`,
              `Conflicting metadata across entries sharing transferId "${entry.ref.transferId}".`,
            );
          }
        } else {
          seenTransferScope.set(entry.ref.transferId, {
            direction: entry.ref.direction,
            warehouseId: refWh.warehouseId,
            productId: entry.ref.productId,
            baseUnitId: entry.baseUnitId,
            lifecycleStatus: entry.lifecycleStatus,
            sourceRevision: entry.ref.sourceRevision,
          });
        }
      }
    }
  }

  // Candidate donors: structural + scope + self-donor + duplicate checks
  if (!Array.isArray(raw.candidateDonors)) {
    pushIssue(
      issues,
      ReplenishmentInputErrorCode.MalformedInput,
      'INVALID_INPUT',
      'candidateDonors',
      'candidateDonors must be an array.',
    );
  } else {
    const seenDonors = new Set<string>();
    for (let i = 0; i < raw.candidateDonors.length; i += 1) {
      const donor = collectCandidateDonorIssues(
        raw.candidateDonors[i],
        `candidateDonors[${i}]`,
        expectedEvaluatedAt,
        issues,
      );
      if (donor === null) continue;

      if (pos !== null && isStrictNonEmptyId(donor.baseUnitId) && donor.baseUnitId !== pos.baseUnitId) {
        pushIssue(
          issues,
          ReplenishmentInputErrorCode.UnitMismatch,
          'INVALID_INPUT',
          `candidateDonors[${i}].baseUnitId`,
          `Donor baseUnitId "${donor.baseUnitId}" does not match position.baseUnitId "${pos.baseUnitId}".`,
        );
      }

      if (isPlainObject(donor.candidate) && isPlainObject(donor.candidate.sourceWarehouse)) {
        const sWh = donor.candidate.sourceWarehouse;
        if (
          expectedTenantId !== null &&
          isStrictNonEmptyId(sWh.tenantId) &&
          sWh.tenantId !== expectedTenantId
        ) {
          pushIssue(
            issues,
            ReplenishmentInputErrorCode.TenantMismatch,
            'SCOPE_VIOLATION',
            `candidateDonors[${i}].candidate.sourceWarehouse.tenantId`,
            `Donor tenantId "${sWh.tenantId}" does not match context tenantId "${expectedTenantId}".`,
          );
        }
        if (
          destWh !== null &&
          isStrictNonEmptyId(sWh.warehouseId) &&
          sWh.warehouseId === destWh.warehouseId &&
          sWh.tenantId === destWh.tenantId
        ) {
          pushIssue(
            issues,
            ReplenishmentInputErrorCode.SelfDonor,
            'INVALID_INPUT',
            `candidateDonors[${i}].candidate.sourceWarehouse.warehouseId`,
            `Destination warehouse "${destWh.warehouseId}" cannot be listed as its own donor.`,
          );
        }
        if (isStrictNonEmptyId(sWh.tenantId) && isStrictNonEmptyId(sWh.warehouseId)) {
          const donorKey = buildDonorWarehouseKey(sWh.tenantId, sWh.warehouseId);
          if (seenDonors.has(donorKey)) {
            pushIssue(
              issues,
              ReplenishmentInputErrorCode.DuplicateCandidateDonor,
              'CONFLICTING_EVIDENCE',
              `candidateDonors[${i}].candidate.sourceWarehouse`,
              `Duplicate candidate donor warehouse "${sWh.warehouseId}".`,
            );
          } else {
            seenDonors.add(donorKey);
          }
        }
      }
    }
  }

  // Optional additive RES-02 policy envelope
  if (raw.policyEnvelope !== null) {
    const env = collectPolicyEnvelopeIssues(raw.policyEnvelope, 'policyEnvelope', issues);
    if (
      env !== null &&
      isStrictNonEmptyId(raw.planId) &&
      isStrictNonEmptyId(env.planId) &&
      env.planId !== raw.planId
    ) {
      pushIssue(
        issues,
        ReplenishmentInputErrorCode.PolicyPlanMismatch,
        'CONFLICTING_EVIDENCE',
        'policyEnvelope.planId',
        `policyEnvelope.planId "${env.planId}" does not match planId "${raw.planId}".`,
      );
    }
  }

  return finalizeResult(raw as unknown as AdvisoryReplenishmentPlanningInput, issues);
}
