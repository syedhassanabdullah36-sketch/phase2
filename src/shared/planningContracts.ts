/**
 * Evidence-Aware Replenishment & Transfer Planning Contracts and Pure
 * Deterministic Validators for DISTROVA Phase 2 (P3.7.2-C1).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Reuses P3.1–P3.6 and P3.7.2-A/B canonical authorities without duplication:
 * - `WarehouseAttributionRef`, `validateWarehouseAttributionRef` (`warehouse.ts`)
 * - `ProductId` (`catalogue.ts`)
 * - `UnitId` (`catalogueTaxonomy.ts`)
 * - `BatchId`, `validateBatchIdentifierStrict`, `validateIsoDateOnly` (`batchInventory.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity` (`inventory.ts`)
 * - `ScaledQuantity`, `addQuantity`, `asScaledQuantity`, `serializeScaledQuantity` (`quantity.ts`)
 * - `TransferId`, `TransferLineId`, `TransferAllocationId`, `TransferPriority`,
 *   `TransferTrackingMode` (`transferContracts.ts`)
 * - `TenantId`, `ActorId`, `PermissionCode` (`security.ts`)
 * - `DomainId` (`constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P3.7.2-C1):
 * - Pure advisory planning contracts, shared evidence/provenance models,
 *   versioned policy references, typed planning outcomes, and deterministic
 *   structural/domain validators ONLY.
 * - NO forecasting, optimization, reorder/surplus/availability calculation,
 *   FEFO execution, reservation creation, database schemas, repositories,
 *   API routes, UI, van-load planning (P3.7.2-C2), offline sync, or stock
 *   ledger posting (`WAREHOUSE_POSTING_DISABLED` remains intact and untouched).
 * - NEVER calls `Date.now()` or relies on implicit system time.
 * - Planning proposal ≠ Stock reservation ≠ Approved allocation ≠ Dispatch authorization.
 * - Client-supplied tenant/business IDs and evidence refs are NEVER trusted
 *   authorization evidence or proof that underlying records were queried.
 */

import {
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { DomainId } from './constants.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  type ScaledQuantity,
} from './quantity.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import {
  TransferPriority,
  type TransferAllocationId,
  type TransferId,
  type TransferLineId,
  type TransferTrackingMode,
} from './transferContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Branded Identifiers (New Planning Concepts Only)
// ---------------------------------------------------------------------------

declare const planningEvidenceIdBrand: unique symbol;
declare const policyIdBrand: unique symbol;
declare const replenishmentPlanIdBrand: unique symbol;
declare const transferPlanIdBrand: unique symbol;
declare const demandObservationRefIdBrand: unique symbol;

export type PlanningEvidenceId = string & { readonly [planningEvidenceIdBrand]: true };
export type PolicyId = string & { readonly [policyIdBrand]: true };
export type ReplenishmentPlanId = string & { readonly [replenishmentPlanIdBrand]: true };
export type TransferPlanId = string & { readonly [transferPlanIdBrand]: true };
export type DemandObservationRefId = string & { readonly [demandObservationRefIdBrand]: true };

export function asPlanningEvidenceId(value: string): PlanningEvidenceId {
  return value as PlanningEvidenceId;
}

export function asPolicyId(value: string): PolicyId {
  return value as PolicyId;
}

export function asReplenishmentPlanId(value: string): ReplenishmentPlanId {
  return value as ReplenishmentPlanId;
}

export function asTransferPlanId(value: string): TransferPlanId {
  return value as TransferPlanId;
}

export function asDemandObservationRefId(value: string): DemandObservationRefId {
  return value as DemandObservationRefId;
}

// ---------------------------------------------------------------------------
// Provisional RBAC Permissions (Advisory Only — No Enforcement Here)
// ---------------------------------------------------------------------------

export const PLANNING_PERMISSIONS = {
  READ_REPLENISHMENT: `${DomainId.OperationalIntelligence}:replenishment_plan:read` as PermissionCode,
  EVALUATE_REPLENISHMENT: `${DomainId.OperationalIntelligence}:replenishment_plan:evaluate` as PermissionCode,
  READ_TRANSFER_PLAN: `${DomainId.OperationalIntelligence}:transfer_plan:read` as PermissionCode,
  EVALUATE_TRANSFER_PLAN: `${DomainId.OperationalIntelligence}:transfer_plan:evaluate` as PermissionCode,
} as const;

// ---------------------------------------------------------------------------
// Stable Error Codes & Validation Envelopes
// ---------------------------------------------------------------------------

export enum PlanningErrorCode {
  ValidationError = 'PLANNING_VALIDATION_ERROR',
  UnknownField = 'PLANNING_UNKNOWN_FIELD',
  TenantMismatch = 'PLANNING_TENANT_MISMATCH',
  MissingWarehouseRef = 'PLANNING_MISSING_WAREHOUSE_REF',
  SameWarehouse = 'PLANNING_SAME_WAREHOUSE',
  QuantityInvalid = 'PLANNING_QUANTITY_INVALID',
  QuantityOverflow = 'PLANNING_QUANTITY_OVERFLOW',
  MissingEvidence = 'PLANNING_MISSING_EVIDENCE',
  IncompleteEvidence = 'PLANNING_INCOMPLETE_EVIDENCE',
  StaleEvidence = 'PLANNING_STALE_EVIDENCE',
  ConflictingEvidence = 'PLANNING_CONFLICTING_EVIDENCE',
  UnknownSourceRevision = 'PLANNING_UNKNOWN_SOURCE_REVISION',
  InvalidTimestamp = 'PLANNING_INVALID_TIMESTAMP',
  PolicyPending = 'PLANNING_POLICY_PENDING',
  PolicyIncompatible = 'PLANNING_POLICY_INCOMPATIBLE',
  PolicyVersionMissing = 'PLANNING_POLICY_VERSION_MISSING',
  MissingDemandContext = 'PLANNING_MISSING_DEMAND_CONTEXT',
  IncompleteBatchEvidence = 'PLANNING_INCOMPLETE_BATCH_EVIDENCE',
  ConflictingPendingTransfers = 'PLANNING_CONFLICTING_PENDING_TRANSFERS',
  QuantitySemanticsViolation = 'PLANNING_QUANTITY_SEMANTICS_VIOLATION',
  OutcomeInconsistency = 'PLANNING_OUTCOME_INCONSISTENCY',
  AuthorityViolation = 'PLANNING_AUTHORITY_VIOLATION',
}

export class PlanningError extends Error {
  readonly code: PlanningErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: PlanningErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'PlanningError';
    this.code = code;
    this.details = details;
  }
}

export interface PlanningValidationFailure {
  readonly valid: false;
  readonly code: PlanningErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type PlanningValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | PlanningValidationFailure;

// ---------------------------------------------------------------------------
// Unresolved P3.7.1 Section 10 Policy Register (No Defaults Invented)
// ---------------------------------------------------------------------------

export const UNRESOLVED_PLANNING_POLICY_DECISIONS = Object.freeze([
  'minimum_stock_thresholds',
  'safety_stock_thresholds',
  'demand_observation_window',
  'freshness_max_age_thresholds',
  'transfer_approval_matrix',
  'adjacent_site_transit_policy',
  'expiry_boundary_alignment',
  'cross_warehouse_splitting',
  'baseline_kpi_figures',
] as const);

export type UnresolvedPlanningPolicyDecision =
  (typeof UNRESOLVED_PLANNING_POLICY_DECISIONS)[number];

// ---------------------------------------------------------------------------
// A. Shared Planning Evidence Model & Business Policy Versioning
// ---------------------------------------------------------------------------

export enum EvidenceCondition {
  Verified = 'VERIFIED',
  Incomplete = 'INCOMPLETE',
  Missing = 'MISSING',
  Stale = 'STALE',
  Conflicting = 'CONFLICTING',
  Unknown = 'UNKNOWN',
}

export type PlanningEvidenceSourceType =
  | 'stock_projection'
  | 'batch_projection'
  | 'reservation_snapshot'
  | 'pending_transfer'
  | 'demand_history'
  | 'candidate_surplus'
  | 'batch_expiry_snapshot';

export enum PlanningPolicyDomain {
  MinimumStock = 'minimum_stock_policy',
  SafetyStock = 'safety_stock_policy',
  ReplenishmentReview = 'replenishment_review_policy',
  TransferPriority = 'transfer_priority_policy',
  TransferApproval = 'transfer_approval_policy',
  BatchEligibility = 'batch_eligibility_policy',
  EvidenceFreshness = 'evidence_freshness_policy',
}

export enum PolicyResolutionStatus {
  Resolved = 'POLICY_RESOLVED',
  Pending = 'POLICY_PENDING',
  Incompatible = 'POLICY_INCOMPATIBLE',
  VersionMissing = 'POLICY_VERSION_MISSING',
}

export interface PolicyReference {
  readonly policyId: PolicyId;
  readonly policyDomain: PlanningPolicyDomain;
  readonly version: string | null;
  readonly status: PolicyResolutionStatus;
  readonly compatibilityTag: string | null;
  readonly ownerApprovalRef: string | null;
  readonly unresolvedReason: string | null;
}

/**
 * Explicit freshness policy configuration reference.
 * `maxAgeSeconds: null` means the freshness threshold is unconfigured —
 * zero invented thresholds or fallback durations are permitted.
 */
export interface FreshnessPolicyRef {
  readonly policyRef: PolicyReference;
  readonly maxAgeSeconds: number | null;
}

export interface PlanningEvidenceRecord {
  readonly evidenceId: PlanningEvidenceId;
  readonly sourceType: PlanningEvidenceSourceType;
  readonly sourceEntityRef: string;
  readonly sourceRevision: string | null;
  readonly revisionStatus: 'KNOWN' | 'UNKNOWN';
  readonly observedAt: string | null;
  /** Explicit caller-supplied ISO-8601 evaluation timestamp (never Date.now()). */
  readonly evaluatedAt: string;
  readonly completeness: EvidenceCondition;
  readonly freshness: EvidenceCondition;
  readonly freshnessPolicyRef: FreshnessPolicyRef | null;
  readonly provenanceRefs: readonly string[];
  readonly policyRef: PolicyReference | null;
  readonly schemaVersion: string;
  readonly conflictsWithEvidenceIds: readonly PlanningEvidenceId[];
  /** Explicit non-claims: references never prove DB queries or verification. */
  readonly underlyingRecordQueried: false;
  readonly independentlyVerified: false;
}

export interface PlanningEvaluationContext {
  /** Client-supplied tenantId is NEVER trusted authorization evidence. */
  readonly tenantId: TenantId;
  readonly requestedBy: ActorId;
  /** Explicit ISO-8601 evaluation timestamp with timezone offset or Z. */
  readonly evaluatedAt: string;
  readonly schemaVersion: string;
  readonly clientTenantTrusted: false;
}

// ---------------------------------------------------------------------------
// B. Standard Planning Outcomes & Reason Model
// ---------------------------------------------------------------------------

export enum PlanningOutcome {
  ReadyForReview = 'READY_FOR_REVIEW',
  Blocked = 'BLOCKED',
  StaleEvidence = 'STALE_EVIDENCE',
  InsufficientEvidence = 'INSUFFICIENT_EVIDENCE',
  ConflictingEvidence = 'CONFLICTING_EVIDENCE',
  PolicyPending = 'POLICY_PENDING',
}

export type PlanningReasonSeverity = 'blocking' | 'warning' | 'info';

export interface PlanningReasonEntry {
  readonly code: PlanningErrorCode;
  readonly severity: PlanningReasonSeverity;
  readonly message: string;
  readonly evidenceIds: readonly PlanningEvidenceId[];
  readonly policyId: PolicyId | null;
}

// ---------------------------------------------------------------------------
// C. Shared Position, Demand, Pending Transfer & Candidate Source Contracts
// ---------------------------------------------------------------------------

export interface BatchTrackedPlanningPositionRef {
  readonly trackingMode: 'batch_tracked';
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly expiryDate: string | null;
  readonly batchEvidenceRef: PlanningEvidenceId | null;
}

export interface NonBatchPlanningPositionRef {
  readonly trackingMode: 'non_batch';
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: null;
  readonly expiryDate: null;
  readonly batchEvidenceRef: null;
}

export type PlanningBatchPositionRef =
  | BatchTrackedPlanningPositionRef
  | NonBatchPlanningPositionRef;

export interface DemandObservationContext {
  readonly observationRefId: DemandObservationRefId;
  readonly windowStartDate: string;
  readonly windowEndDate: string;
  /** Explicit IANA timezone string or null — never defaulted to UTC or host TZ. */
  readonly timezone: string | null;
  readonly evidence: PlanningEvidenceRecord;
}

export interface PendingTransferEvidenceRef {
  readonly transferId: TransferId;
  readonly direction: 'inbound' | 'outbound';
  readonly warehouse: WarehouseAttributionRef;
  readonly productId: ProductId;
  /** Non-negative base-10 scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly quantity: string;
  readonly sourceRevision: string | null;
  readonly evidenceId: PlanningEvidenceId;
}

export interface CandidateSourceEvidence {
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly surplusEvidence: PlanningEvidenceRecord;
  readonly batchEvidence: readonly PlanningEvidenceRecord[];
  /** Explicit null when surplus evidence is unavailable/stale (never coerced to '0'). */
  readonly claimedSurplusQty: string | null;
}

// ---------------------------------------------------------------------------
// D. Replenishment Planning DTOs (Advisory Only)
// ---------------------------------------------------------------------------

export interface ReplenishmentPolicyBundle {
  readonly minimumStock: PolicyReference;
  readonly safetyStock: PolicyReference;
  readonly replenishmentReview: PolicyReference;
  readonly batchEligibility: PolicyReference;
}

export interface ReplenishmentQuantityBreakdown {
  readonly requestedQty: string;
  readonly proposedQty: string;
  readonly eligibleQty: string;
  readonly blockedQty: string;
}

export interface ReplenishmentPlanRequestDto {
  readonly planId: ReplenishmentPlanId;
  readonly context: PlanningEvaluationContext;
  readonly destinationWarehouse: WarehouseAttributionRef;
  readonly position: PlanningBatchPositionRef;
  readonly stockEvidence: PlanningEvidenceRecord;
  readonly reservationEvidence: PlanningEvidenceRecord;
  readonly pendingTransfers: readonly PendingTransferEvidenceRef[];
  readonly pendingTransferEvidence: PlanningEvidenceRecord;
  readonly demandContext: DemandObservationContext | null;
  readonly policies: ReplenishmentPolicyBundle;
  readonly candidateSources: readonly CandidateSourceEvidence[];
}

export interface ReplenishmentPlanResponseDto {
  readonly planId: ReplenishmentPlanId;
  readonly context: PlanningEvaluationContext;
  readonly outcome: PlanningOutcome;
  readonly destinationWarehouse: WarehouseAttributionRef;
  readonly position: PlanningBatchPositionRef;
  /** Explicitly null when evidence/policy prevents determining a requirement. */
  readonly replenishmentRequired: boolean | null;
  readonly destinationStockEvidence: PlanningEvidenceRecord;
  readonly candidateSources: readonly CandidateSourceEvidence[];
  readonly quantities: ReplenishmentQuantityBreakdown;
  readonly proposedTransferRefs: readonly TransferId[];
  readonly batchExpiryEvidenceRefs: readonly PlanningEvidenceId[];
  readonly evidenceSummary: {
    readonly completeness: EvidenceCondition;
    readonly freshness: EvidenceCondition;
  };
  readonly reasons: readonly PlanningReasonEntry[];
  readonly requiresHumanReview: true;
  /** Planning proposal ≠ Reservation ≠ Approved allocation ≠ Dispatch auth. */
  readonly isReservation: false;
  readonly isApprovedAllocation: false;
  readonly isDispatchAuthorized: false;
  readonly isInventoryPosted: false;
  readonly mutatesTransferState: false;
  readonly mutatesCustodyState: false;
}

// ---------------------------------------------------------------------------
// E. Transfer Planning DTOs (Advisory Only)
// ---------------------------------------------------------------------------

export interface TransferPolicyBundle {
  readonly transferPriority: PolicyReference;
  readonly transferApproval: PolicyReference;
  readonly batchEligibility: PolicyReference;
}

export interface ProposedBatchAllocationRef {
  readonly trackingMode: TransferTrackingMode;
  readonly allocationId: TransferAllocationId;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly expiryDate: string | null;
  readonly batchEvidenceRef: PlanningEvidenceId | null;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly proposedQty: string;
  readonly isReservation: false;
  readonly isApprovedAllocation: false;
  readonly isDispatchAuthorized: false;
}

export interface TransferPlanLineRequest {
  readonly lineId: TransferLineId;
  readonly position: PlanningBatchPositionRef;
  /** Strictly positive scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly requestedQty: string;
  readonly proposedBatchAllocations: readonly ProposedBatchAllocationRef[];
}

export interface TransferPlanQuantityBreakdown {
  readonly requestedQty: string;
  readonly proposedQty: string;
  readonly eligibleQty: string;
  readonly blockedQty: string;
  readonly reviewRequiredQty: string;
}

export interface TransferPlanLineResponse {
  readonly lineId: TransferLineId;
  readonly position: PlanningBatchPositionRef;
  readonly quantities: TransferPlanQuantityBreakdown;
  readonly proposedBatchAllocations: readonly ProposedBatchAllocationRef[];
  readonly batchExpiryEvidenceRefs: readonly PlanningEvidenceId[];
}

export interface TransferPlanRequestDto {
  readonly planId: TransferPlanId;
  readonly context: PlanningEvaluationContext;
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly destinationWarehouse: WarehouseAttributionRef;
  readonly lines: readonly TransferPlanLineRequest[];
  readonly availabilityEvidence: PlanningEvidenceRecord;
  readonly reservationEvidence: PlanningEvidenceRecord;
  readonly pendingTransfers: readonly PendingTransferEvidenceRef[];
  readonly pendingTransferEvidence: PlanningEvidenceRecord;
  readonly requiredDeliveryWindow: {
    readonly startDate: string;
    readonly endDate: string;
  };
  readonly businessReason: string;
  readonly priority: TransferPriority;
  readonly policies: TransferPolicyBundle;
}

export interface TransferPlanResponseDto {
  readonly planId: TransferPlanId;
  readonly context: PlanningEvaluationContext;
  readonly outcome: PlanningOutcome;
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly destinationWarehouse: WarehouseAttributionRef;
  readonly lines: readonly TransferPlanLineResponse[];
  readonly evidenceSummary: {
    readonly completeness: EvidenceCondition;
    readonly freshness: EvidenceCondition;
  };
  readonly reasons: readonly PlanningReasonEntry[];
  readonly policyRefs: readonly PolicyReference[];
  readonly requiresHumanReview: true;
  /** Planning proposal ≠ Reservation ≠ Approved allocation ≠ Dispatch auth. */
  readonly isReservation: false;
  readonly isApprovedAllocation: false;
  readonly isDispatchAuthorized: false;
  readonly isInventoryPosted: false;
  readonly mutatesTransferState: false;
  readonly mutatesCustodyState: false;
}

// ---------------------------------------------------------------------------
// Internal Strict Helpers (Zero Date.now(), Zero Floating-Point Quantity Math)
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const STRICT_PRINTABLE_ASCII_NO_EDGE_WS = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const MAX_CODE_LENGTH = 64;
const MAX_TEXT_LENGTH = 500;

const VALID_EVIDENCE_CONDITIONS = new Set<string>(Object.values(EvidenceCondition));
const VALID_SOURCE_TYPES = new Set<string>([
  'stock_projection',
  'batch_projection',
  'reservation_snapshot',
  'pending_transfer',
  'demand_history',
  'candidate_surplus',
  'batch_expiry_snapshot',
]);
const VALID_POLICY_DOMAINS = new Set<string>(Object.values(PlanningPolicyDomain));
const VALID_POLICY_STATUSES = new Set<string>(Object.values(PolicyResolutionStatus));
const VALID_OUTCOMES = new Set<string>(Object.values(PlanningOutcome));
const VALID_PRIORITIES = new Set<string>(Object.values(TransferPriority));
const VALID_SEVERITIES = new Set<string>(['blocking', 'warning', 'info']);
const VALID_ERROR_CODES = new Set<string>(Object.values(PlanningErrorCode));

const ALLOWED_POLICY_KEYS = new Set([
  'policyId',
  'policyDomain',
  'version',
  'status',
  'compatibilityTag',
  'ownerApprovalRef',
  'unresolvedReason',
]);
const ALLOWED_FRESHNESS_POLICY_KEYS = new Set(['policyRef', 'maxAgeSeconds']);
const ALLOWED_EVIDENCE_KEYS = new Set([
  'evidenceId',
  'sourceType',
  'sourceEntityRef',
  'sourceRevision',
  'revisionStatus',
  'observedAt',
  'evaluatedAt',
  'completeness',
  'freshness',
  'freshnessPolicyRef',
  'provenanceRefs',
  'policyRef',
  'schemaVersion',
  'conflictsWithEvidenceIds',
  'underlyingRecordQueried',
  'independentlyVerified',
]);
const ALLOWED_CONTEXT_KEYS = new Set([
  'tenantId',
  'requestedBy',
  'evaluatedAt',
  'schemaVersion',
  'clientTenantTrusted',
]);
const ALLOWED_POSITION_KEYS = new Set([
  'trackingMode',
  'productId',
  'baseUnitId',
  'batchId',
  'expiryDate',
  'batchEvidenceRef',
]);
const ALLOWED_DEMAND_KEYS = new Set([
  'observationRefId',
  'windowStartDate',
  'windowEndDate',
  'timezone',
  'evidence',
]);
const ALLOWED_PENDING_TRANSFER_KEYS = new Set([
  'transferId',
  'direction',
  'warehouse',
  'productId',
  'quantity',
  'sourceRevision',
  'evidenceId',
]);
const ALLOWED_CANDIDATE_KEYS = new Set([
  'sourceWarehouse',
  'surplusEvidence',
  'batchEvidence',
  'claimedSurplusQty',
]);
const ALLOWED_REASON_KEYS = new Set(['code', 'severity', 'message', 'evidenceIds', 'policyId']);
const ALLOWED_REPLENISH_REQ_KEYS = new Set([
  'planId',
  'context',
  'destinationWarehouse',
  'position',
  'stockEvidence',
  'reservationEvidence',
  'pendingTransfers',
  'pendingTransferEvidence',
  'demandContext',
  'policies',
  'candidateSources',
]);
const ALLOWED_REPLENISH_RES_KEYS = new Set([
  'planId',
  'context',
  'outcome',
  'destinationWarehouse',
  'position',
  'replenishmentRequired',
  'destinationStockEvidence',
  'candidateSources',
  'quantities',
  'proposedTransferRefs',
  'batchExpiryEvidenceRefs',
  'evidenceSummary',
  'reasons',
  'requiresHumanReview',
  'isReservation',
  'isApprovedAllocation',
  'isDispatchAuthorized',
  'isInventoryPosted',
  'mutatesTransferState',
  'mutatesCustodyState',
]);
const ALLOWED_ALLOC_REF_KEYS = new Set([
  'trackingMode',
  'allocationId',
  'productId',
  'batchId',
  'expiryDate',
  'batchEvidenceRef',
  'proposedQty',
  'isReservation',
  'isApprovedAllocation',
  'isDispatchAuthorized',
]);
const ALLOWED_TRANSFER_REQ_KEYS = new Set([
  'planId',
  'context',
  'sourceWarehouse',
  'destinationWarehouse',
  'lines',
  'availabilityEvidence',
  'reservationEvidence',
  'pendingTransfers',
  'pendingTransferEvidence',
  'requiredDeliveryWindow',
  'businessReason',
  'priority',
  'policies',
]);
const ALLOWED_TRANSFER_RES_KEYS = new Set([
  'planId',
  'context',
  'outcome',
  'sourceWarehouse',
  'destinationWarehouse',
  'lines',
  'evidenceSummary',
  'reasons',
  'policyRefs',
  'requiresHumanReview',
  'isReservation',
  'isApprovedAllocation',
  'isDispatchAuthorized',
  'isInventoryPosted',
  'mutatesTransferState',
  'mutatesCustodyState',
]);

function fail(
  code: PlanningErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): PlanningValidationFailure {
  return { valid: false, code, message, ...(details ? { details } : {}) };
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): PlanningValidationFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        PlanningErrorCode.UnknownField,
        `Unexpected field "${key}" in ${context}.`,
        { field: key, context },
      );
    }
  }
  return null;
}

function validateStrictId(raw: unknown, fieldName: string): PlanningValidationResult<string> {
  const res = validateBatchIdentifierStrict(raw, fieldName);
  if (!res.valid) {
    return fail(PlanningErrorCode.ValidationError, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function validateCode(raw: unknown, fieldName: string): PlanningValidationResult<string> {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_CODE_LENGTH ||
    !STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)
  ) {
    return fail(
      PlanningErrorCode.ValidationError,
      `${fieldName} must be 1–${MAX_CODE_LENGTH} printable ASCII characters without leading/trailing whitespace.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateText(raw: unknown, fieldName: string): PlanningValidationResult<string> {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw !== raw.trim() ||
    CONTROL_CHAR_PATTERN.test(raw) ||
    raw.length > MAX_TEXT_LENGTH
  ) {
    return fail(
      PlanningErrorCode.ValidationError,
      `${fieldName} must be a non-empty string (<= ${MAX_TEXT_LENGTH} chars, no control chars or edge whitespace).`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateTimestamp(raw: unknown, fieldName: string): PlanningValidationResult<string> {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw) || Number.isNaN(Date.parse(raw))) {
    return fail(
      PlanningErrorCode.InvalidTimestamp,
      `${fieldName} must be a valid ISO-8601 timestamp with explicit timezone offset or Z.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateDateOnlyField(raw: unknown, fieldName: string): PlanningValidationResult<string> {
  const res = validateIsoDateOnly(raw, fieldName);
  if (!res.valid) {
    return fail(PlanningErrorCode.InvalidTimestamp, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function validatePositiveScaledQty(
  raw: unknown,
  fieldName: string,
): PlanningValidationResult<ScaledQuantity> {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName });
  if (!res.valid) {
    return fail(
      res.code === 'QUANTITY_OVERFLOW'
        ? PlanningErrorCode.QuantityOverflow
        : PlanningErrorCode.QuantityInvalid,
      res.message,
      { field: fieldName },
    );
  }
  if (res.value <= 0n) {
    return fail(
      PlanningErrorCode.QuantityInvalid,
      `${fieldName} must be strictly positive (> 0).`,
      { field: fieldName },
    );
  }
  return { valid: true, value: res.value };
}

function validateNonNegativeScaledQty(
  raw: unknown,
  fieldName: string,
): PlanningValidationResult<ScaledQuantity> {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName });
  if (!res.valid) {
    return fail(
      res.code === 'QUANTITY_OVERFLOW'
        ? PlanningErrorCode.QuantityOverflow
        : PlanningErrorCode.QuantityInvalid,
      res.message,
      { field: fieldName },
    );
  }
  return { valid: true, value: res.value };
}

function checkedAddQty(
  a: ScaledQuantity,
  b: ScaledQuantity,
  context: string,
): PlanningValidationResult<ScaledQuantity> {
  const sum = addQuantity(a, b);
  if (sum > MAX_INVENTORY_SCALED_QUANTITY || sum < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      PlanningErrorCode.QuantityOverflow,
      `${context} exceeds supported 64-bit scaled quantity range.`,
      { context },
    );
  }
  return { valid: true, value: sum };
}

function validateNonAuthorityFlags(obj: Record<string, unknown>, context: string): PlanningValidationFailure | null {
  if (obj.requiresHumanReview !== true) {
    return fail(
      PlanningErrorCode.AuthorityViolation,
      `${context}.requiresHumanReview must be explicitly true (advisory planning only).`,
    );
  }
  if (
    obj.isReservation !== false ||
    obj.isApprovedAllocation !== false ||
    obj.isDispatchAuthorized !== false ||
    obj.isInventoryPosted !== false ||
    obj.mutatesTransferState !== false ||
    obj.mutatesCustodyState !== false
  ) {
    return fail(
      PlanningErrorCode.AuthorityViolation,
      `${context} cannot imply reservation, approved allocation, dispatch authorization, stock posting, or state mutation.`,
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public Structural Validators: Policy, Evidence & Context
// ---------------------------------------------------------------------------

export function validatePolicyReference(
  raw: unknown,
  expectedDomain?: PlanningPolicyDomain,
): PlanningValidationResult<PolicyReference> {
  if (!isPlainObject(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'PolicyReference must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_POLICY_KEYS, 'PolicyReference');
  if (unknownErr) return unknownErr;

  const idRes = validateStrictId(raw.policyId, 'policy.policyId');
  if (!idRes.valid) return idRes;
  if (typeof raw.policyDomain !== 'string' || !VALID_POLICY_DOMAINS.has(raw.policyDomain)) {
    return fail(PlanningErrorCode.ValidationError, 'Invalid policyDomain.');
  }
  if (expectedDomain && raw.policyDomain !== expectedDomain) {
    return fail(
      PlanningErrorCode.PolicyIncompatible,
      `Expected policyDomain "${expectedDomain}", got "${raw.policyDomain}".`,
    );
  }
  if (typeof raw.status !== 'string' || !VALID_POLICY_STATUSES.has(raw.status)) {
    return fail(PlanningErrorCode.ValidationError, 'Invalid policy resolution status.');
  }
  const status = raw.status as PolicyResolutionStatus;

  let version: string | null = null;
  if (raw.version !== null) {
    const verRes = validateCode(raw.version, 'policy.version');
    if (!verRes.valid) return fail(PlanningErrorCode.PolicyVersionMissing, verRes.message);
    version = verRes.value;
  }

  let compatibilityTag: string | null = null;
  if (raw.compatibilityTag !== null) {
    const tagRes = validateCode(raw.compatibilityTag, 'policy.compatibilityTag');
    if (!tagRes.valid) return tagRes;
    compatibilityTag = tagRes.value;
  }

  let ownerApprovalRef: string | null = null;
  if (raw.ownerApprovalRef !== null) {
    const aprRes = validateStrictId(raw.ownerApprovalRef, 'policy.ownerApprovalRef');
    if (!aprRes.valid) return aprRes;
    ownerApprovalRef = aprRes.value;
  }

  let unresolvedReason: string | null = null;
  if (raw.unresolvedReason !== null) {
    const rsnRes = validateText(raw.unresolvedReason, 'policy.unresolvedReason');
    if (!rsnRes.valid) return rsnRes;
    unresolvedReason = rsnRes.value;
  }

  if (status === PolicyResolutionStatus.Resolved) {
    if (version === null) {
      return fail(
        PlanningErrorCode.PolicyVersionMissing,
        'POLICY_RESOLVED requires a non-null policy version.',
      );
    }
    if (ownerApprovalRef === null) {
      return fail(
        PlanningErrorCode.PolicyPending,
        'POLICY_RESOLVED requires a non-null ownerApprovalRef.',
      );
    }
  } else if (status === PolicyResolutionStatus.VersionMissing && version !== null) {
    return fail(
      PlanningErrorCode.PolicyVersionMissing,
      'POLICY_VERSION_MISSING requires version to be null.',
    );
  } else if (status === PolicyResolutionStatus.Pending && unresolvedReason === null) {
    return fail(
      PlanningErrorCode.PolicyPending,
      'POLICY_PENDING requires a non-null unresolvedReason.',
    );
  } else if (
    status === PolicyResolutionStatus.Incompatible &&
    (unresolvedReason === null || compatibilityTag === null)
  ) {
    return fail(
      PlanningErrorCode.PolicyIncompatible,
      'POLICY_INCOMPATIBLE requires both compatibilityTag and unresolvedReason.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      policyId: asPolicyId(idRes.value),
      policyDomain: raw.policyDomain as PlanningPolicyDomain,
      version,
      status,
      compatibilityTag,
      ownerApprovalRef,
      unresolvedReason,
    }),
  };
}

export function validateFreshnessPolicyRef(
  raw: unknown,
): PlanningValidationResult<FreshnessPolicyRef> {
  if (!isPlainObject(raw)) {
    return fail(
      PlanningErrorCode.PolicyVersionMissing,
      'FreshnessPolicyRef must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_FRESHNESS_POLICY_KEYS, 'FreshnessPolicyRef');
  if (unknownErr) return unknownErr;

  const polRes = validatePolicyReference(raw.policyRef, PlanningPolicyDomain.EvidenceFreshness);
  if (!polRes.valid) return polRes;

  let maxAgeSeconds: number | null = null;
  if (raw.maxAgeSeconds !== null) {
    if (
      typeof raw.maxAgeSeconds !== 'number' ||
      !Number.isSafeInteger(raw.maxAgeSeconds) ||
      raw.maxAgeSeconds < 0
    ) {
      return fail(
        PlanningErrorCode.ValidationError,
        'freshnessPolicyRef.maxAgeSeconds must be a non-negative safe integer or null.',
      );
    }
    maxAgeSeconds = raw.maxAgeSeconds;
  }

  return {
    valid: true,
    value: Object.freeze({ policyRef: polRes.value, maxAgeSeconds }),
  };
}

export function validatePlanningEvidenceRecord(
  raw: unknown,
  expectedEvaluatedAt?: string,
  allowedSourceTypes?: readonly PlanningEvidenceSourceType[],
): PlanningValidationResult<PlanningEvidenceRecord> {
  if (!isPlainObject(raw)) {
    return fail(PlanningErrorCode.MissingEvidence, 'PlanningEvidenceRecord must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_EVIDENCE_KEYS, 'PlanningEvidenceRecord');
  if (unknownErr) return unknownErr;

  if (raw.underlyingRecordQueried !== false || raw.independentlyVerified !== false) {
    return fail(
      PlanningErrorCode.AuthorityViolation,
      'Planning evidence contracts cannot claim underlyingRecordQueried: true or independentlyVerified: true.',
    );
  }

  const idRes = validateStrictId(raw.evidenceId, 'evidence.evidenceId');
  if (!idRes.valid) return fail(PlanningErrorCode.MissingEvidence, idRes.message);

  if (typeof raw.sourceType !== 'string' || !VALID_SOURCE_TYPES.has(raw.sourceType)) {
    return fail(
      PlanningErrorCode.ValidationError,
      `Unsupported evidence sourceType "${String(raw.sourceType)}".`,
    );
  }
  if (
    allowedSourceTypes &&
    !allowedSourceTypes.includes(raw.sourceType as PlanningEvidenceSourceType)
  ) {
    return fail(
      PlanningErrorCode.ValidationError,
      `Unexpected evidence sourceType "${raw.sourceType}"; expected one of: ${allowedSourceTypes.join(', ')}.`,
    );
  }

  const srcEntityRes = validateStrictId(raw.sourceEntityRef, 'evidence.sourceEntityRef');
  if (!srcEntityRes.valid) return srcEntityRes;

  const evalAtRes = validateTimestamp(raw.evaluatedAt, 'evidence.evaluatedAt');
  if (!evalAtRes.valid) return evalAtRes;
  if (expectedEvaluatedAt && evalAtRes.value !== expectedEvaluatedAt) {
    return fail(
      PlanningErrorCode.InvalidTimestamp,
      'Evidence evaluatedAt must match planning context evaluatedAt.',
    );
  }

  if (
    typeof raw.completeness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.completeness) ||
    typeof raw.freshness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.freshness)
  ) {
    return fail(PlanningErrorCode.ValidationError, 'Invalid evidence completeness or freshness condition.');
  }
  const completeness = raw.completeness as EvidenceCondition;
  const freshness = raw.freshness as EvidenceCondition;

  let sourceRevision: string | null = null;
  if (raw.sourceRevision !== null) {
    const revRes = validateCode(raw.sourceRevision, 'evidence.sourceRevision');
    if (!revRes.valid) return revRes;
    sourceRevision = revRes.value;
  }
  if (raw.revisionStatus !== 'KNOWN' && raw.revisionStatus !== 'UNKNOWN') {
    return fail(
      PlanningErrorCode.UnknownSourceRevision,
      'evidence.revisionStatus must be "KNOWN" or "UNKNOWN".',
    );
  }
  if (sourceRevision === null && raw.revisionStatus !== 'UNKNOWN') {
    return fail(
      PlanningErrorCode.UnknownSourceRevision,
      'Missing sourceRevision must keep revisionStatus as "UNKNOWN".',
    );
  }
  if (sourceRevision !== null && raw.revisionStatus !== 'KNOWN') {
    return fail(
      PlanningErrorCode.UnknownSourceRevision,
      'Non-null sourceRevision requires revisionStatus to be "KNOWN".',
    );
  }

  let observedAt: string | null = null;
  if (raw.observedAt !== null) {
    const obsRes = validateTimestamp(raw.observedAt, 'evidence.observedAt');
    if (!obsRes.valid) return obsRes;
    observedAt = obsRes.value;
    if (Date.parse(observedAt) > Date.parse(evalAtRes.value)) {
      return fail(
        PlanningErrorCode.InvalidTimestamp,
        'evidence.observedAt cannot be later than explicit evaluatedAt.',
      );
    }
  } else if (completeness === EvidenceCondition.Verified || freshness === EvidenceCondition.Verified) {
    return fail(
      PlanningErrorCode.InvalidTimestamp,
      'VERIFIED evidence requires a non-null observedAt timestamp.',
    );
  }

  let freshnessPolicyRef: FreshnessPolicyRef | null = null;
  if (raw.freshnessPolicyRef !== null) {
    const fpRes = validateFreshnessPolicyRef(raw.freshnessPolicyRef);
    if (!fpRes.valid) return fpRes;
    freshnessPolicyRef = fpRes.value;
  }

  // Never invent freshness thresholds: VERIFIED/STALE requires explicit policy configuration.
  if (freshness === EvidenceCondition.Verified || freshness === EvidenceCondition.Stale) {
    if (freshnessPolicyRef === null) {
      return fail(
        PlanningErrorCode.PolicyVersionMissing,
        `freshness "${freshness}" requires an explicit freshnessPolicyRef (no invented thresholds).`,
      );
    }
    if (freshness === EvidenceCondition.Verified) {
      if (freshnessPolicyRef.policyRef.status !== PolicyResolutionStatus.Resolved) {
        return fail(
          PlanningErrorCode.PolicyPending,
          'VERIFIED freshness requires a POLICY_RESOLVED freshness policy.',
        );
      }
      if (freshnessPolicyRef.maxAgeSeconds === null) {
        return fail(
          PlanningErrorCode.PolicyPending,
          'VERIFIED freshness requires an explicit configured maxAgeSeconds (cannot be null).',
        );
      }
    }
    if (freshnessPolicyRef.maxAgeSeconds !== null && observedAt !== null) {
      const ageMs = Date.parse(evalAtRes.value) - Date.parse(observedAt);
      const maxAgeMs = freshnessPolicyRef.maxAgeSeconds * 1000;
      if (freshness === EvidenceCondition.Verified && ageMs > maxAgeMs) {
        return fail(
          PlanningErrorCode.StaleEvidence,
          `Evidence age (${ageMs}ms) exceeds configured maxAgeMs (${maxAgeMs}ms) at evaluatedAt.`,
        );
      }
      if (freshness === EvidenceCondition.Stale && ageMs <= maxAgeMs) {
        return fail(
          PlanningErrorCode.StaleEvidence,
          `Evidence age (${ageMs}ms) is within maxAgeMs (${maxAgeMs}ms) and contradicts STALE classification.`,
        );
      }
    }
  }

  if (!Array.isArray(raw.provenanceRefs)) {
    return fail(PlanningErrorCode.ValidationError, 'provenanceRefs must be an array.');
  }
  const provenanceRefs: string[] = [];
  for (let i = 0; i < raw.provenanceRefs.length; i += 1) {
    const pRes = validateStrictId(raw.provenanceRefs[i], `evidence.provenanceRefs[${i}]`);
    if (!pRes.valid) return pRes;
    provenanceRefs.push(pRes.value);
  }

  let policyRef: PolicyReference | null = null;
  if (raw.policyRef !== null) {
    const polRes = validatePolicyReference(raw.policyRef);
    if (!polRes.valid) return polRes;
    policyRef = polRes.value;
  }

  const schemaRes = validateCode(raw.schemaVersion, 'evidence.schemaVersion');
  if (!schemaRes.valid) return schemaRes;

  if (!Array.isArray(raw.conflictsWithEvidenceIds)) {
    return fail(PlanningErrorCode.ValidationError, 'conflictsWithEvidenceIds must be an array.');
  }
  const conflicts: PlanningEvidenceId[] = [];
  for (let i = 0; i < raw.conflictsWithEvidenceIds.length; i += 1) {
    const cRes = validateStrictId(
      raw.conflictsWithEvidenceIds[i],
      `evidence.conflictsWithEvidenceIds[${i}]`,
    );
    if (!cRes.valid) return cRes;
    conflicts.push(asPlanningEvidenceId(cRes.value));
  }
  if (
    (completeness === EvidenceCondition.Conflicting || freshness === EvidenceCondition.Conflicting) &&
    conflicts.length === 0
  ) {
    return fail(
      PlanningErrorCode.ConflictingEvidence,
      'CONFLICTING evidence must reference at least one conflicting evidenceId.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      evidenceId: asPlanningEvidenceId(idRes.value),
      sourceType: raw.sourceType as PlanningEvidenceSourceType,
      sourceEntityRef: srcEntityRes.value,
      sourceRevision,
      revisionStatus: raw.revisionStatus,
      observedAt,
      evaluatedAt: evalAtRes.value,
      completeness,
      freshness,
      freshnessPolicyRef,
      provenanceRefs: Object.freeze(provenanceRefs),
      policyRef,
      schemaVersion: schemaRes.value,
      conflictsWithEvidenceIds: Object.freeze(conflicts),
      underlyingRecordQueried: false,
      independentlyVerified: false,
    }),
  };
}

export function validatePlanningEvaluationContext(
  raw: unknown,
): PlanningValidationResult<PlanningEvaluationContext> {
  if (!isPlainObject(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'PlanningEvaluationContext must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_CONTEXT_KEYS, 'PlanningEvaluationContext');
  if (unknownErr) return unknownErr;

  if (raw.clientTenantTrusted !== false) {
    return fail(
      PlanningErrorCode.AuthorityViolation,
      'clientTenantTrusted must be explicitly false; client-supplied tenantId is never trusted authorization evidence.',
    );
  }
  const tenantRes = validateStrictId(raw.tenantId, 'context.tenantId');
  if (!tenantRes.valid) return tenantRes;
  const actorRes = validateStrictId(raw.requestedBy, 'context.requestedBy');
  if (!actorRes.valid) return actorRes;
  const evalAtRes = validateTimestamp(raw.evaluatedAt, 'context.evaluatedAt');
  if (!evalAtRes.valid) return evalAtRes;
  const schemaRes = validateCode(raw.schemaVersion, 'context.schemaVersion');
  if (!schemaRes.valid) return schemaRes;

  return {
    valid: true,
    value: Object.freeze({
      tenantId: tenantRes.value as TenantId,
      requestedBy: actorRes.value as ActorId,
      evaluatedAt: evalAtRes.value,
      schemaVersion: schemaRes.value,
      clientTenantTrusted: false,
    }),
  };
}

export function validatePlanningBatchPositionRef(
  raw: unknown,
): PlanningValidationResult<PlanningBatchPositionRef> {
  if (!isPlainObject(raw)) {
    return fail(
      PlanningErrorCode.IncompleteBatchEvidence,
      'PlanningBatchPositionRef must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_POSITION_KEYS, 'PlanningBatchPositionRef');
  if (unknownErr) return unknownErr;

  const prodRes = validateStrictId(raw.productId, 'position.productId');
  if (!prodRes.valid) return prodRes;
  const unitRes = validateStrictId(raw.baseUnitId, 'position.baseUnitId');
  if (!unitRes.valid) return unitRes;

  if (raw.trackingMode === 'batch_tracked') {
    const batchRes = validateStrictId(raw.batchId, 'position.batchId');
    if (!batchRes.valid) {
      return fail(
        PlanningErrorCode.IncompleteBatchEvidence,
        'batch_tracked planning position requires an explicit valid batchId.',
      );
    }
    let expiryDate: string | null = null;
    if (raw.expiryDate !== null) {
      const expRes = validateDateOnlyField(raw.expiryDate, 'position.expiryDate');
      if (!expRes.valid) return fail(PlanningErrorCode.IncompleteBatchEvidence, expRes.message);
      expiryDate = expRes.value;
    }
    let batchEvidenceRef: PlanningEvidenceId | null = null;
    if (raw.batchEvidenceRef !== null) {
      const evRes = validateStrictId(raw.batchEvidenceRef, 'position.batchEvidenceRef');
      if (!evRes.valid) return fail(PlanningErrorCode.IncompleteBatchEvidence, evRes.message);
      batchEvidenceRef = asPlanningEvidenceId(evRes.value);
    }
    return {
      valid: true,
      value: Object.freeze({
        trackingMode: 'batch_tracked',
        productId: prodRes.value as ProductId,
        baseUnitId: unitRes.value as UnitId,
        batchId: batchRes.value as BatchId,
        expiryDate,
        batchEvidenceRef,
      }),
    };
  }

  if (raw.trackingMode === 'non_batch') {
    if (raw.batchId !== null || raw.expiryDate !== null || raw.batchEvidenceRef !== null) {
      return fail(
        PlanningErrorCode.IncompleteBatchEvidence,
        'non_batch planning position requires batchId, expiryDate, and batchEvidenceRef to be null.',
      );
    }
    return {
      valid: true,
      value: Object.freeze({
        trackingMode: 'non_batch',
        productId: prodRes.value as ProductId,
        baseUnitId: unitRes.value as UnitId,
        batchId: null,
        expiryDate: null,
        batchEvidenceRef: null,
      }),
    };
  }

  return fail(
    PlanningErrorCode.IncompleteBatchEvidence,
    'position.trackingMode must be "batch_tracked" or "non_batch".',
  );
}

function validatePendingTransfers(
  raw: unknown,
  expectedTenantId: TenantId,
): PlanningValidationResult<readonly PendingTransferEvidenceRef[]> {
  if (!Array.isArray(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'pendingTransfers must be an array.');
  }
  const seenDirections = new Map<string, { direction: string; qty: string; rev: string | null }>();
  const out: PendingTransferEvidenceRef[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return fail(PlanningErrorCode.ValidationError, `pendingTransfers[${i}] must be a plain object.`);
    }
    const unknownErr = assertAllowedKeys(
      item,
      ALLOWED_PENDING_TRANSFER_KEYS,
      `pendingTransfers[${i}]`,
    );
    if (unknownErr) return unknownErr;

    const trfRes = validateStrictId(item.transferId, `pendingTransfers[${i}].transferId`);
    if (!trfRes.valid) return trfRes;
    if (item.direction !== 'inbound' && item.direction !== 'outbound') {
      return fail(
        PlanningErrorCode.ValidationError,
        `pendingTransfers[${i}].direction must be "inbound" or "outbound".`,
      );
    }
    const whRes = validateWarehouseAttributionRef(item.warehouse);
    if (!whRes.valid) {
      return fail(PlanningErrorCode.MissingWarehouseRef, `pendingTransfers[${i}].warehouse: ${whRes.message}`);
    }
    if (whRes.value.tenantId !== expectedTenantId) {
      return fail(PlanningErrorCode.TenantMismatch, 'Pending transfer warehouse tenantId mismatch.');
    }
    const prodRes = validateStrictId(item.productId, `pendingTransfers[${i}].productId`);
    if (!prodRes.valid) return prodRes;
    const qtyRes = validateNonNegativeScaledQty(item.quantity, `pendingTransfers[${i}].quantity`);
    if (!qtyRes.valid) return qtyRes;

    let sourceRevision: string | null = null;
    if (item.sourceRevision !== null) {
      const revRes = validateCode(item.sourceRevision, `pendingTransfers[${i}].sourceRevision`);
      if (!revRes.valid) return revRes;
      sourceRevision = revRes.value;
    }
    const evIdRes = validateStrictId(item.evidenceId, `pendingTransfers[${i}].evidenceId`);
    if (!evIdRes.valid) return evIdRes;

    const conflictKey = JSON.stringify([trfRes.value, whRes.value.warehouseId, prodRes.value]);
    const prev = seenDirections.get(conflictKey);
    if (prev) {
      if (
        prev.direction !== item.direction ||
        prev.qty !== serializeScaledQuantity(qtyRes.value) ||
        prev.rev !== sourceRevision
      ) {
        return fail(
          PlanningErrorCode.ConflictingPendingTransfers,
          `Contradictory pending transfer evidence for transfer "${trfRes.value}" at warehouse "${whRes.value.warehouseId}".`,
        );
      }
    } else {
      seenDirections.set(conflictKey, {
        direction: item.direction,
        qty: serializeScaledQuantity(qtyRes.value),
        rev: sourceRevision,
      });
    }

    out.push(
      Object.freeze({
        transferId: trfRes.value as TransferId,
        direction: item.direction,
        warehouse: whRes.value,
        productId: prodRes.value as ProductId,
        quantity: serializeScaledQuantity(qtyRes.value),
        sourceRevision,
        evidenceId: asPlanningEvidenceId(evIdRes.value),
      }),
    );
  }

  return { valid: true, value: Object.freeze(out) };
}

function validateDemandObservationContext(
  raw: unknown,
  evaluatedAt: string,
): PlanningValidationResult<DemandObservationContext> {
  if (!isPlainObject(raw)) {
    return fail(
      PlanningErrorCode.MissingDemandContext,
      'DemandObservationContext must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_DEMAND_KEYS, 'DemandObservationContext');
  if (unknownErr) return unknownErr;

  const idRes = validateStrictId(raw.observationRefId, 'demandContext.observationRefId');
  if (!idRes.valid) return idRes;
  const startRes = validateDateOnlyField(raw.windowStartDate, 'demandContext.windowStartDate');
  if (!startRes.valid) return startRes;
  const endRes = validateDateOnlyField(raw.windowEndDate, 'demandContext.windowEndDate');
  if (!endRes.valid) return endRes;
  if (endRes.value < startRes.value) {
    return fail(
      PlanningErrorCode.InvalidTimestamp,
      'demandContext.windowEndDate cannot precede windowStartDate.',
    );
  }

  let timezone: string | null = null;
  if (raw.timezone !== null) {
    const tzRes = validateCode(raw.timezone, 'demandContext.timezone');
    if (!tzRes.valid) return tzRes;
    timezone = tzRes.value;
  }

  const evRes = validatePlanningEvidenceRecord(raw.evidence, evaluatedAt, ['demand_history']);
  if (!evRes.valid) return evRes;

  return {
    valid: true,
    value: Object.freeze({
      observationRefId: asDemandObservationRefId(idRes.value),
      windowStartDate: startRes.value,
      windowEndDate: endRes.value,
      timezone,
      evidence: evRes.value,
    }),
  };
}

function validateCandidateSources(
  raw: unknown,
  expectedTenantId: TenantId,
  destinationWarehouseId: string,
  evaluatedAt: string,
): PlanningValidationResult<readonly CandidateSourceEvidence[]> {
  if (!Array.isArray(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'candidateSources must be an array.');
  }
  const out: CandidateSourceEvidence[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (!isPlainObject(c)) {
      return fail(PlanningErrorCode.ValidationError, `candidateSources[${i}] must be a plain object.`);
    }
    const unknownErr = assertAllowedKeys(c, ALLOWED_CANDIDATE_KEYS, `candidateSources[${i}]`);
    if (unknownErr) return unknownErr;

    const whRes = validateWarehouseAttributionRef(c.sourceWarehouse);
    if (!whRes.valid) {
      return fail(
        PlanningErrorCode.MissingWarehouseRef,
        `candidateSources[${i}].sourceWarehouse: ${whRes.message}`,
      );
    }
    if (whRes.value.tenantId !== expectedTenantId) {
      return fail(PlanningErrorCode.TenantMismatch, 'Candidate source warehouse tenantId mismatch.');
    }
    if (whRes.value.warehouseId === destinationWarehouseId) {
      return fail(
        PlanningErrorCode.SameWarehouse,
        'Candidate source warehouse cannot equal destination warehouse.',
      );
    }

    const evRes = validatePlanningEvidenceRecord(c.surplusEvidence, evaluatedAt, [
      'candidate_surplus',
    ]);
    if (!evRes.valid) return evRes;

    if (!Array.isArray(c.batchEvidence)) {
      return fail(PlanningErrorCode.ValidationError, `candidateSources[${i}].batchEvidence must be an array.`);
    }
    const batchEvidence: PlanningEvidenceRecord[] = [];
    for (let j = 0; j < c.batchEvidence.length; j += 1) {
      const beRes = validatePlanningEvidenceRecord(c.batchEvidence[j], evaluatedAt, [
        'batch_expiry_snapshot',
        'batch_projection',
      ]);
      if (!beRes.valid) return beRes;
      batchEvidence.push(beRes.value);
    }

    let claimedSurplusQty: string | null = null;
    if (c.claimedSurplusQty !== null) {
      const qRes = validateNonNegativeScaledQty(
        c.claimedSurplusQty,
        `candidateSources[${i}].claimedSurplusQty`,
      );
      if (!qRes.valid) return qRes;
      if (
        evRes.value.completeness !== EvidenceCondition.Verified ||
        evRes.value.freshness !== EvidenceCondition.Verified
      ) {
        return fail(
          PlanningErrorCode.StaleEvidence,
          'Candidate source claimedSurplusQty must be null when surplusEvidence is not VERIFIED and fresh.',
        );
      }
      claimedSurplusQty = serializeScaledQuantity(qRes.value);
    }

    out.push(
      Object.freeze({
        sourceWarehouse: whRes.value,
        surplusEvidence: evRes.value,
        batchEvidence: Object.freeze(batchEvidence),
        claimedSurplusQty,
      }),
    );
  }

  return { valid: true, value: Object.freeze(out) };
}

function validateReasonEntries(
  raw: unknown,
): PlanningValidationResult<readonly PlanningReasonEntry[]> {
  if (!Array.isArray(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'reasons must be an array.');
  }
  const out: PlanningReasonEntry[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const r = raw[i];
    if (!isPlainObject(r)) {
      return fail(PlanningErrorCode.ValidationError, `reasons[${i}] must be a plain object.`);
    }
    const unknownErr = assertAllowedKeys(r, ALLOWED_REASON_KEYS, `reasons[${i}]`);
    if (unknownErr) return unknownErr;

    if (typeof r.code !== 'string' || !VALID_ERROR_CODES.has(r.code)) {
      return fail(PlanningErrorCode.ValidationError, `Invalid reason code "${String(r.code)}".`);
    }
    if (typeof r.severity !== 'string' || !VALID_SEVERITIES.has(r.severity)) {
      return fail(PlanningErrorCode.ValidationError, `Invalid reason severity "${String(r.severity)}".`);
    }
    const msgRes = validateText(r.message, `reasons[${i}].message`);
    if (!msgRes.valid) return msgRes;

    if (!Array.isArray(r.evidenceIds)) {
      return fail(PlanningErrorCode.ValidationError, `reasons[${i}].evidenceIds must be an array.`);
    }
    const evIds: PlanningEvidenceId[] = [];
    for (const id of r.evidenceIds) {
      const idRes = validateStrictId(id, `reasons[${i}].evidenceIds[]`);
      if (!idRes.valid) return idRes;
      evIds.push(asPlanningEvidenceId(idRes.value));
    }

    let policyId: PolicyId | null = null;
    if (r.policyId !== null) {
      const pRes = validateStrictId(r.policyId, `reasons[${i}].policyId`);
      if (!pRes.valid) return pRes;
      policyId = asPolicyId(pRes.value);
    }

    out.push(
      Object.freeze({
        code: r.code as PlanningErrorCode,
        severity: r.severity as PlanningReasonSeverity,
        message: msgRes.value,
        evidenceIds: Object.freeze(evIds),
        policyId,
      }),
    );
  }
  return { valid: true, value: Object.freeze(out) };
}

function validateOutcomeConsistency(
  outcome: PlanningOutcome,
  summary: { readonly completeness: EvidenceCondition; readonly freshness: EvidenceCondition },
  reasons: readonly PlanningReasonEntry[],
  hasPositiveProposal: boolean,
): PlanningValidationFailure | null {
  const blocking = reasons.filter((r) => r.severity === 'blocking');

  if (outcome === PlanningOutcome.ReadyForReview) {
    if (blocking.length > 0) {
      return fail(
        PlanningErrorCode.OutcomeInconsistency,
        'READY_FOR_REVIEW cannot contain blocking reasons.',
      );
    }
    if (
      summary.completeness !== EvidenceCondition.Verified ||
      summary.freshness !== EvidenceCondition.Verified
    ) {
      return fail(
        PlanningErrorCode.OutcomeInconsistency,
        'READY_FOR_REVIEW requires VERIFIED completeness and freshness.',
      );
    }
    return null;
  }

  // Non-ready outcomes must NEVER silently emit a positive proposal.
  if (hasPositiveProposal) {
    return fail(
      PlanningErrorCode.QuantitySemanticsViolation,
      `Outcome "${outcome}" cannot carry a positive proposedQty.`,
    );
  }
  if (blocking.length === 0) {
    return fail(
      PlanningErrorCode.OutcomeInconsistency,
      `Outcome "${outcome}" requires at least one blocking reason.`,
    );
  }

  if (
    outcome === PlanningOutcome.StaleEvidence &&
    !blocking.some((r) => r.code === PlanningErrorCode.StaleEvidence)
  ) {
    return fail(
      PlanningErrorCode.OutcomeInconsistency,
      'STALE_EVIDENCE outcome requires a blocking PLANNING_STALE_EVIDENCE reason.',
    );
  }
  if (
    outcome === PlanningOutcome.InsufficientEvidence &&
    !blocking.some(
      (r) =>
        r.code === PlanningErrorCode.MissingEvidence ||
        r.code === PlanningErrorCode.IncompleteEvidence ||
        r.code === PlanningErrorCode.UnknownSourceRevision ||
        r.code === PlanningErrorCode.MissingDemandContext ||
        r.code === PlanningErrorCode.IncompleteBatchEvidence,
    )
  ) {
    return fail(
      PlanningErrorCode.OutcomeInconsistency,
      'INSUFFICIENT_EVIDENCE outcome requires a corresponding blocking evidence reason.',
    );
  }
  if (
    outcome === PlanningOutcome.ConflictingEvidence &&
    !blocking.some(
      (r) =>
        r.code === PlanningErrorCode.ConflictingEvidence ||
        r.code === PlanningErrorCode.ConflictingPendingTransfers,
    )
  ) {
    return fail(
      PlanningErrorCode.OutcomeInconsistency,
      'CONFLICTING_EVIDENCE outcome requires a blocking conflict reason.',
    );
  }
  if (
    outcome === PlanningOutcome.PolicyPending &&
    !blocking.some(
      (r) =>
        r.code === PlanningErrorCode.PolicyPending ||
        r.code === PlanningErrorCode.PolicyIncompatible ||
        r.code === PlanningErrorCode.PolicyVersionMissing,
    )
  ) {
    return fail(
      PlanningErrorCode.OutcomeInconsistency,
      'POLICY_PENDING outcome requires a blocking policy reason.',
    );
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public Validators: Replenishment Planning Request & Response
// ---------------------------------------------------------------------------

export function validateReplenishmentPlanRequest(
  raw: unknown,
): PlanningValidationResult<ReplenishmentPlanRequestDto> {
  if (!isPlainObject(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'ReplenishmentPlanRequestDto must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_REPLENISH_REQ_KEYS, 'ReplenishmentPlanRequestDto');
  if (unknownErr) return unknownErr;

  const planIdRes = validateStrictId(raw.planId, 'planId');
  if (!planIdRes.valid) return planIdRes;

  const ctxRes = validatePlanningEvaluationContext(raw.context);
  if (!ctxRes.valid) return ctxRes;
  const { tenantId, evaluatedAt } = ctxRes.value;

  const dstRes = validateWarehouseAttributionRef(raw.destinationWarehouse);
  if (!dstRes.valid) {
    return fail(PlanningErrorCode.MissingWarehouseRef, `destinationWarehouse: ${dstRes.message}`);
  }
  if (dstRes.value.tenantId !== tenantId) {
    return fail(PlanningErrorCode.TenantMismatch, 'destinationWarehouse tenantId mismatch.');
  }

  const posRes = validatePlanningBatchPositionRef(raw.position);
  if (!posRes.valid) return posRes;

  const stockEvRes = validatePlanningEvidenceRecord(raw.stockEvidence, evaluatedAt, [
    'stock_projection',
    'batch_projection',
  ]);
  if (!stockEvRes.valid) return stockEvRes;

  const rsvEvRes = validatePlanningEvidenceRecord(raw.reservationEvidence, evaluatedAt, [
    'reservation_snapshot',
  ]);
  if (!rsvEvRes.valid) return rsvEvRes;

  const ptRes = validatePendingTransfers(raw.pendingTransfers, tenantId);
  if (!ptRes.valid) return ptRes;

  const ptEvRes = validatePlanningEvidenceRecord(raw.pendingTransferEvidence, evaluatedAt, [
    'pending_transfer',
  ]);
  if (!ptEvRes.valid) return ptEvRes;

  let demandContext: DemandObservationContext | null = null;
  if (raw.demandContext !== null) {
    const dRes = validateDemandObservationContext(raw.demandContext, evaluatedAt);
    if (!dRes.valid) return dRes;
    demandContext = dRes.value;
  }

  if (!isPlainObject(raw.policies)) {
    return fail(PlanningErrorCode.PolicyPending, 'policies bundle must be a plain object.');
  }
  const pUnknown = assertAllowedKeys(
    raw.policies,
    new Set(['minimumStock', 'safetyStock', 'replenishmentReview', 'batchEligibility']),
    'ReplenishmentPolicyBundle',
  );
  if (pUnknown) return pUnknown;

  const minPol = validatePolicyReference(raw.policies.minimumStock, PlanningPolicyDomain.MinimumStock);
  if (!minPol.valid) return minPol;
  const safePol = validatePolicyReference(raw.policies.safetyStock, PlanningPolicyDomain.SafetyStock);
  if (!safePol.valid) return safePol;
  const revPol = validatePolicyReference(
    raw.policies.replenishmentReview,
    PlanningPolicyDomain.ReplenishmentReview,
  );
  if (!revPol.valid) return revPol;
  const batchPol = validatePolicyReference(
    raw.policies.batchEligibility,
    PlanningPolicyDomain.BatchEligibility,
  );
  if (!batchPol.valid) return batchPol;

  const candRes = validateCandidateSources(
    raw.candidateSources,
    tenantId,
    dstRes.value.warehouseId,
    evaluatedAt,
  );
  if (!candRes.valid) return candRes;

  return {
    valid: true,
    value: Object.freeze({
      planId: asReplenishmentPlanId(planIdRes.value),
      context: ctxRes.value,
      destinationWarehouse: dstRes.value,
      position: posRes.value,
      stockEvidence: stockEvRes.value,
      reservationEvidence: rsvEvRes.value,
      pendingTransfers: ptRes.value,
      pendingTransferEvidence: ptEvRes.value,
      demandContext,
      policies: Object.freeze({
        minimumStock: minPol.value,
        safetyStock: safePol.value,
        replenishmentReview: revPol.value,
        batchEligibility: batchPol.value,
      }),
      candidateSources: candRes.value,
    }),
  };
}

export function validateReplenishmentPlanResponse(
  raw: unknown,
): PlanningValidationResult<ReplenishmentPlanResponseDto> {
  if (!isPlainObject(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'ReplenishmentPlanResponseDto must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_REPLENISH_RES_KEYS, 'ReplenishmentPlanResponseDto');
  if (unknownErr) return unknownErr;

  const authErr = validateNonAuthorityFlags(raw, 'ReplenishmentPlanResponseDto');
  if (authErr) return authErr;

  const planIdRes = validateStrictId(raw.planId, 'planId');
  if (!planIdRes.valid) return planIdRes;
  const ctxRes = validatePlanningEvaluationContext(raw.context);
  if (!ctxRes.valid) return ctxRes;

  if (typeof raw.outcome !== 'string' || !VALID_OUTCOMES.has(raw.outcome)) {
    return fail(PlanningErrorCode.ValidationError, `Invalid planning outcome "${String(raw.outcome)}".`);
  }
  const outcome = raw.outcome as PlanningOutcome;

  const dstRes = validateWarehouseAttributionRef(raw.destinationWarehouse);
  if (!dstRes.valid) return fail(PlanningErrorCode.MissingWarehouseRef, dstRes.message);
  if (dstRes.value.tenantId !== ctxRes.value.tenantId) {
    return fail(PlanningErrorCode.TenantMismatch, 'destinationWarehouse tenantId mismatch.');
  }

  const posRes = validatePlanningBatchPositionRef(raw.position);
  if (!posRes.valid) return posRes;

  if (raw.replenishmentRequired !== null && typeof raw.replenishmentRequired !== 'boolean') {
    return fail(PlanningErrorCode.ValidationError, 'replenishmentRequired must be boolean or null.');
  }

  const stockEvRes = validatePlanningEvidenceRecord(
    raw.destinationStockEvidence,
    ctxRes.value.evaluatedAt,
    ['stock_projection', 'batch_projection'],
  );
  if (!stockEvRes.valid) return stockEvRes;

  const candRes = validateCandidateSources(
    raw.candidateSources,
    ctxRes.value.tenantId,
    dstRes.value.warehouseId,
    ctxRes.value.evaluatedAt,
  );
  if (!candRes.valid) return candRes;

  if (!isPlainObject(raw.quantities)) {
    return fail(PlanningErrorCode.QuantityInvalid, 'quantities must be a plain object.');
  }
  const qUnknown = assertAllowedKeys(
    raw.quantities,
    new Set(['requestedQty', 'proposedQty', 'eligibleQty', 'blockedQty']),
    'ReplenishmentQuantityBreakdown',
  );
  if (qUnknown) return qUnknown;

  const reqQ = validatePositiveScaledQty(raw.quantities.requestedQty, 'quantities.requestedQty');
  if (!reqQ.valid) return reqQ;
  const propQ = validateNonNegativeScaledQty(raw.quantities.proposedQty, 'quantities.proposedQty');
  if (!propQ.valid) return propQ;
  const eligQ = validateNonNegativeScaledQty(raw.quantities.eligibleQty, 'quantities.eligibleQty');
  if (!eligQ.valid) return eligQ;
  const blkQ = validateNonNegativeScaledQty(raw.quantities.blockedQty, 'quantities.blockedQty');
  if (!blkQ.valid) return blkQ;

  if (propQ.value > eligQ.value) {
    return fail(
      PlanningErrorCode.QuantitySemanticsViolation,
      'proposedQty cannot exceed evidence-supported eligibleQty.',
    );
  }
  const sumEligBlk = checkedAddQty(eligQ.value, blkQ.value, 'eligibleQty + blockedQty');
  if (!sumEligBlk.valid) return sumEligBlk;
  if (sumEligBlk.value > reqQ.value) {
    return fail(
      PlanningErrorCode.QuantitySemanticsViolation,
      'eligibleQty + blockedQty cannot exceed requestedQty.',
    );
  }

  if (!Array.isArray(raw.proposedTransferRefs)) {
    return fail(PlanningErrorCode.ValidationError, 'proposedTransferRefs must be an array.');
  }
  const transferRefs: TransferId[] = [];
  for (const tId of raw.proposedTransferRefs) {
    const tRes = validateStrictId(tId, 'proposedTransferRefs[]');
    if (!tRes.valid) return tRes;
    transferRefs.push(tRes.value as TransferId);
  }

  if (!Array.isArray(raw.batchExpiryEvidenceRefs)) {
    return fail(PlanningErrorCode.ValidationError, 'batchExpiryEvidenceRefs must be an array.');
  }
  const batchEvRefs: PlanningEvidenceId[] = [];
  for (const eId of raw.batchExpiryEvidenceRefs) {
    const eRes = validateStrictId(eId, 'batchExpiryEvidenceRefs[]');
    if (!eRes.valid) return eRes;
    batchEvRefs.push(asPlanningEvidenceId(eRes.value));
  }

  if (!isPlainObject(raw.evidenceSummary)) {
    return fail(PlanningErrorCode.ValidationError, 'evidenceSummary must be a plain object.');
  }
  const sumUnknown = assertAllowedKeys(
    raw.evidenceSummary,
    new Set(['completeness', 'freshness']),
    'evidenceSummary',
  );
  if (sumUnknown) return sumUnknown;
  if (
    typeof raw.evidenceSummary.completeness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.evidenceSummary.completeness) ||
    typeof raw.evidenceSummary.freshness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.evidenceSummary.freshness)
  ) {
    return fail(PlanningErrorCode.ValidationError, 'Invalid evidenceSummary conditions.');
  }
  const summary = {
    completeness: raw.evidenceSummary.completeness as EvidenceCondition,
    freshness: raw.evidenceSummary.freshness as EvidenceCondition,
  };

  const reasonsRes = validateReasonEntries(raw.reasons);
  if (!reasonsRes.valid) return reasonsRes;

  const outcomeErr = validateOutcomeConsistency(
    outcome,
    summary,
    reasonsRes.value,
    propQ.value > 0n,
  );
  if (outcomeErr) return outcomeErr;

  return {
    valid: true,
    value: Object.freeze({
      planId: asReplenishmentPlanId(planIdRes.value),
      context: ctxRes.value,
      outcome,
      destinationWarehouse: dstRes.value,
      position: posRes.value,
      replenishmentRequired: raw.replenishmentRequired,
      destinationStockEvidence: stockEvRes.value,
      candidateSources: candRes.value,
      quantities: Object.freeze({
        requestedQty: serializeScaledQuantity(reqQ.value),
        proposedQty: serializeScaledQuantity(propQ.value),
        eligibleQty: serializeScaledQuantity(eligQ.value),
        blockedQty: serializeScaledQuantity(blkQ.value),
      }),
      proposedTransferRefs: Object.freeze(transferRefs),
      batchExpiryEvidenceRefs: Object.freeze(batchEvRefs),
      evidenceSummary: Object.freeze(summary),
      reasons: reasonsRes.value,
      requiresHumanReview: true,
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchAuthorized: false,
      isInventoryPosted: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    }),
  };
}

// ---------------------------------------------------------------------------
// Public Validators: Transfer Planning Request & Response
// ---------------------------------------------------------------------------

function validateProposedBatchAllocations(
  raw: unknown,
  expectedPosition: PlanningBatchPositionRef,
): PlanningValidationResult<readonly ProposedBatchAllocationRef[]> {
  if (!Array.isArray(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'proposedBatchAllocations must be an array.');
  }
  const seenIds = new Set<string>();
  const out: ProposedBatchAllocationRef[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const a = raw[i];
    if (!isPlainObject(a)) {
      return fail(PlanningErrorCode.ValidationError, `proposedBatchAllocations[${i}] must be a plain object.`);
    }
    const unknownErr = assertAllowedKeys(a, ALLOWED_ALLOC_REF_KEYS, `proposedBatchAllocations[${i}]`);
    if (unknownErr) return unknownErr;

    if (
      a.isReservation !== false ||
      a.isApprovedAllocation !== false ||
      a.isDispatchAuthorized !== false
    ) {
      return fail(
        PlanningErrorCode.AuthorityViolation,
        'Proposed batch allocation cannot imply reservation, approved allocation, or dispatch authorization.',
      );
    }

    const allocIdRes = validateStrictId(a.allocationId, `proposedBatchAllocations[${i}].allocationId`);
    if (!allocIdRes.valid) return allocIdRes;
    if (seenIds.has(allocIdRes.value)) {
      return fail(
        PlanningErrorCode.ValidationError,
        `Duplicate allocationId "${allocIdRes.value}".`,
      );
    }
    seenIds.add(allocIdRes.value);

    const prodRes = validateStrictId(a.productId, `proposedBatchAllocations[${i}].productId`);
    if (!prodRes.valid) return prodRes;
    if (prodRes.value !== expectedPosition.productId) {
      return fail(
        PlanningErrorCode.IncompleteBatchEvidence,
        'Proposed allocation productId does not match transfer line productId.',
      );
    }
    if (a.trackingMode !== expectedPosition.trackingMode) {
      return fail(
        PlanningErrorCode.IncompleteBatchEvidence,
        'Proposed allocation trackingMode must match transfer line trackingMode.',
      );
    }

    const qtyRes = validatePositiveScaledQty(a.proposedQty, `proposedBatchAllocations[${i}].proposedQty`);
    if (!qtyRes.valid) return qtyRes;

    if (a.trackingMode === 'batch_tracked') {
      const batchRes = validateStrictId(a.batchId, `proposedBatchAllocations[${i}].batchId`);
      if (!batchRes.valid) {
        return fail(
          PlanningErrorCode.IncompleteBatchEvidence,
          'batch_tracked allocation requires an explicit valid batchId.',
        );
      }
      let expiryDate: string | null = null;
      if (a.expiryDate !== null) {
        const expRes = validateDateOnlyField(a.expiryDate, `proposedBatchAllocations[${i}].expiryDate`);
        if (!expRes.valid) return fail(PlanningErrorCode.IncompleteBatchEvidence, expRes.message);
        expiryDate = expRes.value;
      }
      let batchEvidenceRef: PlanningEvidenceId | null = null;
      if (a.batchEvidenceRef !== null) {
        const evRes = validateStrictId(
          a.batchEvidenceRef,
          `proposedBatchAllocations[${i}].batchEvidenceRef`,
        );
        if (!evRes.valid) return fail(PlanningErrorCode.IncompleteBatchEvidence, evRes.message);
        batchEvidenceRef = asPlanningEvidenceId(evRes.value);
      }
      out.push(
        Object.freeze({
          trackingMode: 'batch_tracked',
          allocationId: allocIdRes.value as TransferAllocationId,
          productId: prodRes.value as ProductId,
          batchId: batchRes.value as BatchId,
          expiryDate,
          batchEvidenceRef,
          proposedQty: serializeScaledQuantity(qtyRes.value),
          isReservation: false,
          isApprovedAllocation: false,
          isDispatchAuthorized: false,
        }),
      );
    } else {
      if (a.batchId !== null || a.expiryDate !== null || a.batchEvidenceRef !== null) {
        return fail(
          PlanningErrorCode.IncompleteBatchEvidence,
          'non_batch allocation requires batchId, expiryDate, and batchEvidenceRef to be null.',
        );
      }
      out.push(
        Object.freeze({
          trackingMode: 'non_batch',
          allocationId: allocIdRes.value as TransferAllocationId,
          productId: prodRes.value as ProductId,
          batchId: null,
          expiryDate: null,
          batchEvidenceRef: null,
          proposedQty: serializeScaledQuantity(qtyRes.value),
          isReservation: false,
          isApprovedAllocation: false,
          isDispatchAuthorized: false,
        }),
      );
    }
  }

  return { valid: true, value: Object.freeze(out) };
}

export function validateTransferPlanRequest(
  raw: unknown,
): PlanningValidationResult<TransferPlanRequestDto> {
  if (!isPlainObject(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'TransferPlanRequestDto must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_TRANSFER_REQ_KEYS, 'TransferPlanRequestDto');
  if (unknownErr) return unknownErr;

  const planIdRes = validateStrictId(raw.planId, 'planId');
  if (!planIdRes.valid) return planIdRes;

  const ctxRes = validatePlanningEvaluationContext(raw.context);
  if (!ctxRes.valid) return ctxRes;
  const { tenantId, evaluatedAt } = ctxRes.value;

  const srcRes = validateWarehouseAttributionRef(raw.sourceWarehouse);
  if (!srcRes.valid) return fail(PlanningErrorCode.MissingWarehouseRef, `sourceWarehouse: ${srcRes.message}`);
  const dstRes = validateWarehouseAttributionRef(raw.destinationWarehouse);
  if (!dstRes.valid) return fail(PlanningErrorCode.MissingWarehouseRef, `destinationWarehouse: ${dstRes.message}`);

  if (srcRes.value.tenantId !== tenantId || dstRes.value.tenantId !== tenantId) {
    return fail(PlanningErrorCode.TenantMismatch, 'Source and destination warehouses must match tenantId.');
  }
  if (srcRes.value.warehouseId === dstRes.value.warehouseId) {
    return fail(PlanningErrorCode.SameWarehouse, 'Source and destination warehouses must be distinct.');
  }

  if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
    return fail(PlanningErrorCode.ValidationError, 'TransferPlanRequestDto requires at least one line.');
  }
  const seenLines = new Set<string>();
  const lines: TransferPlanLineRequest[] = [];
  for (let i = 0; i < raw.lines.length; i += 1) {
    const l = raw.lines[i];
    if (!isPlainObject(l)) {
      return fail(PlanningErrorCode.ValidationError, `lines[${i}] must be a plain object.`);
    }
    const lUnknown = assertAllowedKeys(
      l,
      new Set(['lineId', 'position', 'requestedQty', 'proposedBatchAllocations']),
      `lines[${i}]`,
    );
    if (lUnknown) return lUnknown;
    const lineIdRes = validateStrictId(l.lineId, `lines[${i}].lineId`);
    if (!lineIdRes.valid) return lineIdRes;
    if (seenLines.has(lineIdRes.value)) {
      return fail(PlanningErrorCode.ValidationError, `Duplicate transfer plan lineId "${lineIdRes.value}".`);
    }
    seenLines.add(lineIdRes.value);
    const posRes = validatePlanningBatchPositionRef(l.position);
    if (!posRes.valid) return posRes;
    const reqQ = validatePositiveScaledQty(l.requestedQty, `lines[${i}].requestedQty`);
    if (!reqQ.valid) return reqQ;
    const allocRes = validateProposedBatchAllocations(l.proposedBatchAllocations, posRes.value);
    if (!allocRes.valid) return allocRes;

    lines.push(
      Object.freeze({
        lineId: lineIdRes.value as TransferLineId,
        position: posRes.value,
        requestedQty: serializeScaledQuantity(reqQ.value),
        proposedBatchAllocations: allocRes.value,
      }),
    );
  }

  const availEvRes = validatePlanningEvidenceRecord(raw.availabilityEvidence, evaluatedAt, [
    'stock_projection',
    'batch_projection',
  ]);
  if (!availEvRes.valid) return availEvRes;
  const rsvEvRes = validatePlanningEvidenceRecord(raw.reservationEvidence, evaluatedAt, [
    'reservation_snapshot',
  ]);
  if (!rsvEvRes.valid) return rsvEvRes;
  const ptRes = validatePendingTransfers(raw.pendingTransfers, tenantId);
  if (!ptRes.valid) return ptRes;
  const ptEvRes = validatePlanningEvidenceRecord(raw.pendingTransferEvidence, evaluatedAt, [
    'pending_transfer',
  ]);
  if (!ptEvRes.valid) return ptEvRes;

  if (!isPlainObject(raw.requiredDeliveryWindow)) {
    return fail(PlanningErrorCode.InvalidTimestamp, 'requiredDeliveryWindow must be a plain object.');
  }
  const wUnknown = assertAllowedKeys(
    raw.requiredDeliveryWindow,
    new Set(['startDate', 'endDate']),
    'requiredDeliveryWindow',
  );
  if (wUnknown) return wUnknown;
  const wsRes = validateDateOnlyField(raw.requiredDeliveryWindow.startDate, 'requiredDeliveryWindow.startDate');
  if (!wsRes.valid) return wsRes;
  const weRes = validateDateOnlyField(raw.requiredDeliveryWindow.endDate, 'requiredDeliveryWindow.endDate');
  if (!weRes.valid) return weRes;
  if (weRes.value < wsRes.value) {
    return fail(
      PlanningErrorCode.InvalidTimestamp,
      'requiredDeliveryWindow.endDate cannot precede startDate.',
    );
  }

  const reasonRes = validateText(raw.businessReason, 'businessReason');
  if (!reasonRes.valid) return reasonRes;
  if (typeof raw.priority !== 'string' || !VALID_PRIORITIES.has(raw.priority)) {
    return fail(PlanningErrorCode.ValidationError, 'Invalid transfer priority.');
  }

  if (!isPlainObject(raw.policies)) {
    return fail(PlanningErrorCode.PolicyPending, 'policies bundle must be a plain object.');
  }
  const pUnknown = assertAllowedKeys(
    raw.policies,
    new Set(['transferPriority', 'transferApproval', 'batchEligibility']),
    'TransferPolicyBundle',
  );
  if (pUnknown) return pUnknown;
  const priPol = validatePolicyReference(
    raw.policies.transferPriority,
    PlanningPolicyDomain.TransferPriority,
  );
  if (!priPol.valid) return priPol;
  const appPol = validatePolicyReference(
    raw.policies.transferApproval,
    PlanningPolicyDomain.TransferApproval,
  );
  if (!appPol.valid) return appPol;
  const batchPol = validatePolicyReference(
    raw.policies.batchEligibility,
    PlanningPolicyDomain.BatchEligibility,
  );
  if (!batchPol.valid) return batchPol;

  return {
    valid: true,
    value: Object.freeze({
      planId: asTransferPlanId(planIdRes.value),
      context: ctxRes.value,
      sourceWarehouse: srcRes.value,
      destinationWarehouse: dstRes.value,
      lines: Object.freeze(lines),
      availabilityEvidence: availEvRes.value,
      reservationEvidence: rsvEvRes.value,
      pendingTransfers: ptRes.value,
      pendingTransferEvidence: ptEvRes.value,
      requiredDeliveryWindow: Object.freeze({ startDate: wsRes.value, endDate: weRes.value }),
      businessReason: reasonRes.value,
      priority: raw.priority as TransferPriority,
      policies: Object.freeze({
        transferPriority: priPol.value,
        transferApproval: appPol.value,
        batchEligibility: batchPol.value,
      }),
    }),
  };
}

export function validateTransferPlanResponse(
  raw: unknown,
): PlanningValidationResult<TransferPlanResponseDto> {
  if (!isPlainObject(raw)) {
    return fail(PlanningErrorCode.ValidationError, 'TransferPlanResponseDto must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_TRANSFER_RES_KEYS, 'TransferPlanResponseDto');
  if (unknownErr) return unknownErr;

  const authErr = validateNonAuthorityFlags(raw, 'TransferPlanResponseDto');
  if (authErr) return authErr;

  const planIdRes = validateStrictId(raw.planId, 'planId');
  if (!planIdRes.valid) return planIdRes;
  const ctxRes = validatePlanningEvaluationContext(raw.context);
  if (!ctxRes.valid) return ctxRes;

  if (typeof raw.outcome !== 'string' || !VALID_OUTCOMES.has(raw.outcome)) {
    return fail(PlanningErrorCode.ValidationError, `Invalid planning outcome "${String(raw.outcome)}".`);
  }
  const outcome = raw.outcome as PlanningOutcome;

  const srcRes = validateWarehouseAttributionRef(raw.sourceWarehouse);
  if (!srcRes.valid) return fail(PlanningErrorCode.MissingWarehouseRef, `sourceWarehouse: ${srcRes.message}`);
  const dstRes = validateWarehouseAttributionRef(raw.destinationWarehouse);
  if (!dstRes.valid) return fail(PlanningErrorCode.MissingWarehouseRef, `destinationWarehouse: ${dstRes.message}`);
  if (srcRes.value.tenantId !== ctxRes.value.tenantId || dstRes.value.tenantId !== ctxRes.value.tenantId) {
    return fail(PlanningErrorCode.TenantMismatch, 'Source and destination warehouses must match tenantId.');
  }
  if (srcRes.value.warehouseId === dstRes.value.warehouseId) {
    return fail(PlanningErrorCode.SameWarehouse, 'Source and destination warehouses must be distinct.');
  }

  if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
    return fail(PlanningErrorCode.ValidationError, 'TransferPlanResponseDto requires at least one line.');
  }

  let anyPositiveProposed = false;
  const lines: TransferPlanLineResponse[] = [];
  for (let i = 0; i < raw.lines.length; i += 1) {
    const l = raw.lines[i];
    if (!isPlainObject(l)) {
      return fail(PlanningErrorCode.ValidationError, `lines[${i}] must be a plain object.`);
    }
    const lUnknown = assertAllowedKeys(
      l,
      new Set(['lineId', 'position', 'quantities', 'proposedBatchAllocations', 'batchExpiryEvidenceRefs']),
      `lines[${i}]`,
    );
    if (lUnknown) return lUnknown;
    const lineIdRes = validateStrictId(l.lineId, `lines[${i}].lineId`);
    if (!lineIdRes.valid) return lineIdRes;
    const posRes = validatePlanningBatchPositionRef(l.position);
    if (!posRes.valid) return posRes;

    if (!isPlainObject(l.quantities)) {
      return fail(PlanningErrorCode.QuantityInvalid, `lines[${i}].quantities must be a plain object.`);
    }
    const qUnknown = assertAllowedKeys(
      l.quantities,
      new Set(['requestedQty', 'proposedQty', 'eligibleQty', 'blockedQty', 'reviewRequiredQty']),
      `lines[${i}].quantities`,
    );
    if (qUnknown) return qUnknown;

    const reqQ = validatePositiveScaledQty(l.quantities.requestedQty, `lines[${i}].quantities.requestedQty`);
    if (!reqQ.valid) return reqQ;
    const propQ = validateNonNegativeScaledQty(l.quantities.proposedQty, `lines[${i}].quantities.proposedQty`);
    if (!propQ.valid) return propQ;
    const eligQ = validateNonNegativeScaledQty(l.quantities.eligibleQty, `lines[${i}].quantities.eligibleQty`);
    if (!eligQ.valid) return eligQ;
    const blkQ = validateNonNegativeScaledQty(l.quantities.blockedQty, `lines[${i}].quantities.blockedQty`);
    if (!blkQ.valid) return blkQ;
    const revQ = validateNonNegativeScaledQty(l.quantities.reviewRequiredQty, `lines[${i}].quantities.reviewRequiredQty`);
    if (!revQ.valid) return revQ;

    if (propQ.value > eligQ.value) {
      return fail(
        PlanningErrorCode.QuantitySemanticsViolation,
        `lines[${i}]: proposedQty cannot exceed evidence-supported eligibleQty.`,
      );
    }
    const sumEB = checkedAddQty(eligQ.value, blkQ.value, `lines[${i}] eligible+blocked`);
    if (!sumEB.valid) return sumEB;
    if (sumEB.value > reqQ.value) {
      return fail(
        PlanningErrorCode.QuantitySemanticsViolation,
        `lines[${i}]: eligibleQty + blockedQty cannot exceed requestedQty.`,
      );
    }
    if (revQ.value > reqQ.value) {
      return fail(
        PlanningErrorCode.QuantitySemanticsViolation,
        `lines[${i}]: reviewRequiredQty cannot exceed requestedQty.`,
      );
    }
    if (propQ.value > 0n) anyPositiveProposed = true;

    const allocRes = validateProposedBatchAllocations(l.proposedBatchAllocations, posRes.value);
    if (!allocRes.valid) return allocRes;

    // Ensure summed proposed batch allocations never exceed line proposedQty.
    let allocSum = asScaledQuantity(0n);
    for (const alloc of allocRes.value) {
      const aq = parseInventoryScaledQuantity(alloc.proposedQty, { allowNegative: false });
      if (aq.valid) {
        const s = checkedAddQty(allocSum, aq.value, `lines[${i}] proposedBatchAllocations`);
        if (!s.valid) return s;
        allocSum = s.value;
      }
    }
    if (allocSum > propQ.value) {
      return fail(
        PlanningErrorCode.QuantitySemanticsViolation,
        `lines[${i}]: sum of proposedBatchAllocations exceeds line proposedQty.`,
      );
    }

    if (!Array.isArray(l.batchExpiryEvidenceRefs)) {
      return fail(PlanningErrorCode.ValidationError, `lines[${i}].batchExpiryEvidenceRefs must be an array.`);
    }
    const batchEvRefs: PlanningEvidenceId[] = [];
    for (const eId of l.batchExpiryEvidenceRefs) {
      const eRes = validateStrictId(eId, `lines[${i}].batchExpiryEvidenceRefs[]`);
      if (!eRes.valid) return eRes;
      batchEvRefs.push(asPlanningEvidenceId(eRes.value));
    }

    lines.push(
      Object.freeze({
        lineId: lineIdRes.value as TransferLineId,
        position: posRes.value,
        quantities: Object.freeze({
          requestedQty: serializeScaledQuantity(reqQ.value),
          proposedQty: serializeScaledQuantity(propQ.value),
          eligibleQty: serializeScaledQuantity(eligQ.value),
          blockedQty: serializeScaledQuantity(blkQ.value),
          reviewRequiredQty: serializeScaledQuantity(revQ.value),
        }),
        proposedBatchAllocations: allocRes.value,
        batchExpiryEvidenceRefs: Object.freeze(batchEvRefs),
      }),
    );
  }

  if (!isPlainObject(raw.evidenceSummary)) {
    return fail(PlanningErrorCode.ValidationError, 'evidenceSummary must be a plain object.');
  }
  const sumUnknown = assertAllowedKeys(
    raw.evidenceSummary,
    new Set(['completeness', 'freshness']),
    'evidenceSummary',
  );
  if (sumUnknown) return sumUnknown;
  if (
    typeof raw.evidenceSummary.completeness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.evidenceSummary.completeness) ||
    typeof raw.evidenceSummary.freshness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.evidenceSummary.freshness)
  ) {
    return fail(PlanningErrorCode.ValidationError, 'Invalid evidenceSummary conditions.');
  }
  const summary = {
    completeness: raw.evidenceSummary.completeness as EvidenceCondition,
    freshness: raw.evidenceSummary.freshness as EvidenceCondition,
  };

  const reasonsRes = validateReasonEntries(raw.reasons);
  if (!reasonsRes.valid) return reasonsRes;

  const outcomeErr = validateOutcomeConsistency(
    outcome,
    summary,
    reasonsRes.value,
    anyPositiveProposed,
  );
  if (outcomeErr) return outcomeErr;

  if (!Array.isArray(raw.policyRefs)) {
    return fail(PlanningErrorCode.ValidationError, 'policyRefs must be an array.');
  }
  const policyRefs: PolicyReference[] = [];
  for (const p of raw.policyRefs) {
    const pRes = validatePolicyReference(p);
    if (!pRes.valid) return pRes;
    policyRefs.push(pRes.value);
  }

  return {
    valid: true,
    value: Object.freeze({
      planId: asTransferPlanId(planIdRes.value),
      context: ctxRes.value,
      outcome,
      sourceWarehouse: srcRes.value,
      destinationWarehouse: dstRes.value,
      lines: Object.freeze(lines),
      evidenceSummary: Object.freeze(summary),
      reasons: reasonsRes.value,
      policyRefs: Object.freeze(policyRefs),
      requiresHumanReview: true,
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchAuthorized: false,
      isInventoryPosted: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    }),
  };
}
