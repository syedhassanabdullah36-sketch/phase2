/**
 * P7.14 — Cycle Counting, Variance Investigation & Adjustment Governance Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.2, P3.3, P3.4,
 * P3.5, P6, and P7.03–P7.13 identities without creating any competing stock
 * ledger, reservation authority, or demand authority.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger and adjustment authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE demand/fulfilment authority.
 * - P7 owns cycle-count workflows, blind-count sheets, physical evidence,
 *   variance classification, and non-posting adjustment proposals ONLY.
 * - Physical counts NEVER mutate inventory directly.
 * - `WAREHOUSE_POSTING_DISABLED` and unresolved owner policies fail closed.
 * - Zero AI-authorized adjustments (`NO_AI`).
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import { InventoryReferenceType } from './inventory.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { WarehouseLocationId, WarehouseLocationRecord } from './warehouseLocationContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type { HandlingUnitId } from './warehouseStockDimensions.ts';
import type {
  CountInspectionWorkflowStatus,
  CountWorkflowId,
} from './warehouseWorkflowContracts.ts';

export const WAREHOUSE_CYCLE_COUNT_CONTRACT_VERSION = 'p7.14.v1' as const;
export const WAREHOUSE_CYCLE_COUNT_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_COUNT_LINES = 500 as const;
export const MAX_COUNT_EVIDENCE_ITEMS = 1_000 as const;
export const MAX_CYCLE_COUNT_REASON_LENGTH = 512 as const;
export const MAX_RECOUNT_ROUNDS_CAP = 5 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers
// ---------------------------------------------------------------------------

declare const cycleCountPlanIdBrand: unique symbol;
declare const cycleCountSessionIdBrand: unique symbol;
declare const countEvidenceIdBrand: unique symbol;
declare const offlineCountSubmissionIdBrand: unique symbol;
declare const varianceCaseIdBrand: unique symbol;
declare const adjustmentProposalIdBrand: unique symbol;

export type CycleCountPlanId = string & { readonly [cycleCountPlanIdBrand]: true };
export type CycleCountSessionId = string & { readonly [cycleCountSessionIdBrand]: true };
export type CountEvidenceId = string & { readonly [countEvidenceIdBrand]: true };
export type OfflineCountSubmissionId = string & { readonly [offlineCountSubmissionIdBrand]: true };
export type VarianceCaseId = string & { readonly [varianceCaseIdBrand]: true };
export type AdjustmentProposalId = string & { readonly [adjustmentProposalIdBrand]: true };

export function asCycleCountPlanId(v: string): CycleCountPlanId {
  return v as CycleCountPlanId;
}

export function asCycleCountSessionId(v: string): CycleCountSessionId {
  return v as CycleCountSessionId;
}

export function asCountEvidenceId(v: string): CountEvidenceId {
  return v as CountEvidenceId;
}

export function asOfflineCountSubmissionId(v: string): OfflineCountSubmissionId {
  return v as OfflineCountSubmissionId;
}

export function asVarianceCaseId(v: string): VarianceCaseId {
  return v as VarianceCaseId;
}

export function asAdjustmentProposalId(v: string): AdjustmentProposalId {
  return v as AdjustmentProposalId;
}

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policy Decisions
// ---------------------------------------------------------------------------

export const WAREHOUSE_CYCLE_COUNT_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false as const,
  isInventoryLedger: false as const,
  isReservationAuthority: false as const,
  isSalesDemandAuthority: false as const,
  mutatesInventoryDirectly: false as const,
  postsStockAdjustment: false as const,
  mutatesReservations: false as const,
  allowsAiAdjustments: false as const,
  exposesExpectedQtyOnBlindCount: false as const,
  doubleCountsBuckets: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_CYCLE_COUNT_POLICY_DECISIONS = Object.freeze([
  'P6-OD-01_stock_deduction_timing',
  'P6-OD-06_short_pick_and_partial_fulfilment',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P6-OD-10_offline_staleness_sla',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
  'P7-OD-03_cycle_count_variance_approval_thresholds',
  'cycle_count_blind_count_policy',
  'cycle_count_recount_mandatory_threshold_policy',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum CycleCountErrorCode {
  MalformedInput = 'WH_CC_MALFORMED_INPUT',
  HostileInput = 'WH_CC_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_CC_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_CC_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_CC_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_CC_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_CC_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_CC_PERMISSION_DENIED',
  AiAdjustmentForbidden = 'WH_CC_AI_ADJUSTMENT_FORBIDDEN',
  SodViolation = 'WH_CC_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_CC_MISSING_APPROVAL_EVIDENCE',
  MissingInvestigationEvidence = 'WH_CC_MISSING_INVESTIGATION_EVIDENCE',
  ScopeMismatch = 'WH_CC_SCOPE_MISMATCH',
  LocationIneligible = 'WH_CC_LOCATION_INELIGIBLE',
  BlindCountExposureForbidden = 'WH_CC_BLIND_COUNT_EXPOSURE_FORBIDDEN',
  DuplicateCountSubmission = 'WH_CC_DUPLICATE_COUNT_SUBMISSION',
  ConflictingCountSubmission = 'WH_CC_CONFLICTING_COUNT_SUBMISSION',
  UnauthorizedRecountOverride = 'WH_CC_UNAUTHORIZED_RECOUNT_OVERRIDE',
  StaleSnapshot = 'WH_CC_STALE_SNAPSHOT',
  ConcurrentInventoryChange = 'WH_CC_CONCURRENT_INVENTORY_CHANGE',
  BucketDoubleCount = 'WH_CC_BUCKET_DOUBLE_COUNT',
  QuantityOutOfRange = 'WH_CC_QUANTITY_OUT_OF_RANGE',
  UnresolvedDiscrepancyBlocked = 'WH_CC_UNRESOLVED_DISCREPANCY_BLOCKED',
  PolicyGateBlocked = 'WH_CC_POLICY_GATE_BLOCKED',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  IdempotencyBlocked = 'WH_CC_IDEMPOTENCY_BLOCKED',
  PersistenceUnavailable = 'WH_CC_PERSISTENCE_UNAVAILABLE',
  ReconciliationRequired = 'WH_CC_RECONCILIATION_REQUIRED',
}

// ---------------------------------------------------------------------------
// Scope, Variance & Bucket Contracts
// ---------------------------------------------------------------------------

export type CycleCountScopeLevel = 'warehouse' | 'location' | 'product' | 'batch';

export type CycleCountVarianceKind =
  | 'exact_match'
  | 'shortage'
  | 'surplus'
  | 'mismatch'
  | 'missing_batch'
  | 'unexpected_batch'
  | 'unresolved_discrepancy';

/**
 * Exact non-negative scaled integer strings (`QUANTITY_SCALE = 1000`). Zero floats.
 * Anti-double-counting invariants:
 * - Disjoint on-hand partition: `available + reserved + quarantined + damaged === totalOnHand`
 * - Subset hierarchy within `reserved`: `reserved >= allocated >= picked >= staged >= 0`
 * - `inTransit` is tracked separately and NEVER overlapped into `totalOnHand` or `available`.
 */
export interface CycleCountBucketSnapshotRef {
  readonly totalOnHandQtyScaled: string;
  readonly availableQtyScaled: string;
  readonly reservedQtyScaled: string;
  readonly allocatedQtyScaled: string;
  readonly pickedQtyScaled: string;
  readonly stagedQtyScaled: string;
  readonly inTransitQtyScaled: string;
  readonly quarantinedQtyScaled: string;
  readonly damagedQtyScaled: string;
  readonly overlapFlagDetected: boolean;
}

export interface CycleCountPlanRef {
  readonly planId: CycleCountPlanId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly scopeLevel: CycleCountScopeLevel;
  readonly targetLocationId: WarehouseLocationId | null;
  readonly targetProductId: ProductId | null;
  readonly targetBatchId: BatchId | null;
  readonly blindCountRequired: boolean;
  readonly maxRecountRounds: number;
  readonly snapshotId: string;
  readonly snapshotVersion: number;
  readonly snapshotAsOfUtc: string;
}

export interface CycleCountSessionRef {
  readonly sessionId: CycleCountSessionId;
  readonly planId: CycleCountPlanId;
  readonly countWorkflowId: CountWorkflowId;
  readonly status: CountInspectionWorkflowStatus;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly scopeLevel: CycleCountScopeLevel;
  readonly targetLocationId: WarehouseLocationId | null;
  readonly targetProductId: ProductId | null;
  readonly targetBatchId: BatchId | null;
  readonly blindCount: boolean;
  readonly expectedSnapshotId: string;
  readonly expectedSnapshotVersion: number;
  readonly expectedSnapshotAsOfUtc: string;
  readonly requireRecountSod: boolean;
}

export interface CycleCountExpectedLineRef {
  readonly lineKey: string;
  readonly warehouseId: WarehouseId;
  readonly locationId: WarehouseLocationId | null;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly baseUnitId: UnitId;
  readonly expectedQtyScaled: string;
  readonly bucketSnapshot: CycleCountBucketSnapshotRef;
}

export interface CountSheetLineView {
  readonly lineKey: string;
  readonly warehouseId: WarehouseId;
  readonly locationId: WarehouseLocationId | null;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly baseUnitId: UnitId;
  /** Strictly `null` when `blindCount === true` so expected quantities are never exposed. */
  readonly expectedQtyScaled: string | null;
}

export interface BlindCountSheetViewResult {
  readonly ok: boolean;
  readonly code: CycleCountErrorCode | null;
  readonly reason: string;
  readonly sessionId: CycleCountSessionId;
  readonly blindCount: boolean;
  readonly expectedQtyExposed: boolean;
  readonly lines: readonly CountSheetLineView[];
}

// ---------------------------------------------------------------------------
// Physical Count Evidence Submission & Offline Replay Governance
// ---------------------------------------------------------------------------

export interface CountEvidenceSubmission {
  readonly evidenceId: CountEvidenceId;
  readonly offlineSubmissionId: OfflineCountSubmissionId | null;
  readonly sessionId: CycleCountSessionId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly countRound: number;
  readonly lineKey: string;
  readonly warehouseId: WarehouseId;
  readonly locationId: WarehouseLocationId | null;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly baseUnitId: UnitId;
  readonly countedQtyScaled: string;
  readonly countedByActorId: ActorId;
  readonly countedAtUtc: string;
  readonly isRecount: boolean;
  readonly isOfflineCaptured: boolean;
  readonly priorRoundEvidenceId: CountEvidenceId | null;
  readonly overridePreviousRound: boolean;
  readonly overrideApprovalRefId: string | null;
  readonly notes: string | null;
}

export interface CountEvidenceSubmissionRequest {
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly session: CycleCountSessionRef;
  readonly location: WarehouseLocationRecord | null;
  readonly submission: CountEvidenceSubmission;
  readonly existingSubmissions: readonly CountEvidenceSubmission[];
  readonly maxRecountRounds: number;
  readonly priorAttemptAmbiguous?: boolean;
}

export interface CountEvidenceSubmissionDecision {
  readonly allowed: boolean;
  readonly code: CycleCountErrorCode | null;
  readonly reason: string;
  readonly evidenceId: CountEvidenceId;
  readonly sessionId: CycleCountSessionId;
  readonly countRound: number;
  readonly isRecount: boolean;
  readonly offlineSubmissionId: OfflineCountSubmissionId | null;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly blindRetryPermitted: false;
  readonly mutatesInventoryDirectly: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// Variance Classification (Snapshot-Versioned, Exact BigInt)
// ---------------------------------------------------------------------------

export interface ClassifyCycleCountVarianceRequest {
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly session: CycleCountSessionRef;
  readonly currentInventorySnapshotId: string;
  readonly currentInventoryVersion: number;
  readonly concurrentMovementDetected: boolean;
  readonly snapshotStale: boolean;
  readonly expectedLines: readonly CycleCountExpectedLineRef[];
  readonly submissions: readonly CountEvidenceSubmission[];
}

export interface CycleCountVarianceLineResult {
  readonly lineKey: string;
  readonly productId: ProductId;
  readonly locationId: WarehouseLocationId | null;
  readonly batchId: BatchId | null;
  readonly baseUnitId: UnitId;
  readonly expectedQtyScaled: string;
  readonly countedQtyScaled: string | null;
  /** Signed exact scaled integer string (`counted - expected`); `null` if uncounted/ambiguous. */
  readonly varianceQtyScaled: string | null;
  readonly varianceAbsQtyScaled: string | null;
  readonly varianceKind: CycleCountVarianceKind;
  readonly selectedEvidenceId: CountEvidenceId | null;
  readonly selectedCountRound: number | null;
  readonly detail: string;
}

export interface ClassifyCycleCountVarianceResult {
  readonly ok: boolean;
  readonly code: CycleCountErrorCode | null;
  readonly reason: string;
  readonly sessionId: CycleCountSessionId;
  readonly expectedSnapshotId: string;
  readonly expectedSnapshotVersion: number;
  readonly currentInventoryVersion: number;
  readonly staleSnapshotDetected: boolean;
  readonly concurrentChangeDetected: boolean;
  readonly lines: readonly CycleCountVarianceLineResult[];
  readonly summary: {
    readonly totalLines: number;
    readonly exactMatchCount: number;
    readonly shortageCount: number;
    readonly surplusCount: number;
    readonly mismatchCount: number;
    readonly missingBatchCount: number;
    readonly unexpectedBatchCount: number;
    readonly unresolvedDiscrepancyCount: number;
  };
  readonly mutatesInventoryDirectly: false;
  readonly postsStockAdjustment: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// Investigation Evidence & Non-Posting Adjustment Proposal Governance
// ---------------------------------------------------------------------------

export interface VarianceInvestigationEvidenceRecord {
  readonly investigationId: string;
  readonly varianceCaseId: VarianceCaseId;
  readonly sessionId: CycleCountSessionId;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly investigatedByActorId: ActorId;
  readonly investigatedAtUtc: string;
  readonly rootCauseCode: string;
  readonly findingsSummary: string;
  readonly evidenceRefId: string;
}

export interface CycleCountAdjustmentProposalRequest {
  readonly proposalId: AdjustmentProposalId;
  readonly varianceCaseId: VarianceCaseId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly session: CycleCountSessionRef;
  readonly currentInventorySnapshotId: string;
  readonly currentInventoryVersion: number;
  readonly concurrentMovementDetected: boolean;
  readonly snapshotStale: boolean;
  readonly productId: ProductId;
  readonly locationId: WarehouseLocationId | null;
  readonly batchId: BatchId | null;
  readonly baseUnitId: UnitId;
  readonly varianceKind: CycleCountVarianceKind;
  /** Signed exact scaled integer string (`counted - expected`). */
  readonly varianceQtyScaled: string;
  readonly bucketSnapshot: CycleCountBucketSnapshotRef;
  readonly investigation: VarianceInvestigationEvidenceRecord;
  readonly countedByActorId: ActorId;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly ownerVarianceThresholdPolicyApproved: boolean;
  readonly reason: string;
  readonly priorAttemptAmbiguous?: boolean;
}

export interface CycleCountAdjustmentProposalDecision {
  readonly allowed: boolean;
  readonly code: CycleCountErrorCode | null;
  readonly reason: string;
  readonly proposalId: AdjustmentProposalId;
  readonly varianceCaseId: VarianceCaseId;
  readonly authorityTarget: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly referenceType: InventoryReferenceType.Count;
  readonly adjustmentDirection: 'adjustment_in' | 'adjustment_out' | 'none';
  readonly absoluteQtyScaled: string;
  readonly postingStatus: 'blocked_warehouse_posting_disabled' | 'rejected';
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly blindRetryPermitted: false;
  readonly postsStockAdjustment: false;
  readonly mutatesInventoryDirectly: false;
  readonly mutatesReservations: false;
  readonly allowsAiAdjustments: false;
  readonly warehousePostingEnabled: false;
}

export interface CycleCountGovReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_CYCLE_COUNT_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_CYCLE_COUNT_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_CYCLE_COUNT_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
