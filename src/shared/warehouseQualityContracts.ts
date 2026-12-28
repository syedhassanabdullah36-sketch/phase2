/**
 * P7.13 — Batch, Expiry, Quarantine, Damage & Disposition Governance Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.2, P3.3, P3.4,
 * P3.5, P4/P6, and P7.03–P7.12 identities without creating any competing stock
 * ledger, reservation authority, or demand authority.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger and movement authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE demand/fulfilment authority.
 * - P7 owns warehouse workflow, inspection evidence, and location metadata ONLY.
 * - Never adjusts, quarantine-posts, writes off, or mutates stock/reservations.
 * - `WAREHOUSE_POSTING_DISABLED` and unresolved owner policies fail closed.
 * - Zero AI-authorized stock disposition (`NO_AI`).
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId, BatchLifecycleStatus, ExpiryClassification } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { ReservationId } from './inventoryReservation.ts';
import type { SalesOrderId } from './salesOrderContracts.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { TransferId } from './transferContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { WarehouseLocationId, WarehouseLocationRecord } from './warehouseLocationContracts.ts';
import type { StockPlacementId } from './warehousePutawayContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type { HandlingUnitId } from './warehouseStockDimensions.ts';

export const WAREHOUSE_QUALITY_CONTRACT_VERSION = 'p7.13.v1' as const;
export const WAREHOUSE_QUALITY_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_TRACEABILITY_RECORDS = 500 as const;
export const MAX_QUALITY_REASON_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers
// ---------------------------------------------------------------------------

declare const qualityInspectionIdBrand: unique symbol;
declare const quarantineCaseIdBrand: unique symbol;
declare const dispositionRecIdBrand: unique symbol;
declare const recallCaseIdBrand: unique symbol;

export type QualityInspectionId = string & { readonly [qualityInspectionIdBrand]: true };
export type QuarantineCaseId = string & { readonly [quarantineCaseIdBrand]: true };
export type DispositionRecommendationId = string & { readonly [dispositionRecIdBrand]: true };
export type RecallCaseId = string & { readonly [recallCaseIdBrand]: true };

export function asQualityInspectionId(v: string): QualityInspectionId {
  return v as QualityInspectionId;
}

export function asQuarantineCaseId(v: string): QuarantineCaseId {
  return v as QuarantineCaseId;
}

export function asDispositionRecommendationId(v: string): DispositionRecommendationId {
  return v as DispositionRecommendationId;
}

export function asRecallCaseId(v: string): RecallCaseId {
  return v as RecallCaseId;
}

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policies
// ---------------------------------------------------------------------------

export const WAREHOUSE_QUALITY_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false as const,
  isInventoryLedger: false as const,
  isReservationAuthority: false as const,
  isSalesDemandAuthority: false as const,
  postsQuarantineMovement: false as const,
  executesWriteOff: false as const,
  releasesQuarantineWithoutPolicy: false as const,
  allowsAiStockDisposition: false as const,
  assumesUnknownExpirySafe: false as const,
  doubleCountsBucketProjections: false as const,
  modifiesStockLedger: false as const,
  invokesStockLedgerService: false as const,
  mutatesReservations: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_QUALITY_POLICY_DECISIONS = Object.freeze([
  'P6-OD-01_stock_deduction_timing',
  'P6-OD-06_short_pick_and_partial_fulfilment',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
  'near_expiry_threshold_days_policy',
  'unknown_expiry_disposition_policy',
  'damage_writeoff_approval_threshold_policy',
  'recall_customer_notification_policy',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum QualityGovErrorCode {
  MalformedInput = 'WH_QUAL_MALFORMED_INPUT',
  HostileInput = 'WH_QUAL_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_QUAL_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_QUAL_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_QUAL_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_QUAL_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_QUAL_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_QUAL_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_QUAL_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_QUAL_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_QUAL_MISSING_APPROVAL_EVIDENCE',
  MissingInspectionEvidence = 'WH_QUAL_MISSING_INSPECTION_EVIDENCE',
  InvalidExpiryDate = 'WH_QUAL_INVALID_EXPIRY_DATE',
  LocationIneligible = 'WH_QUAL_LOCATION_INELIGIBLE',
  BucketDoubleCount = 'WH_QUAL_BUCKET_DOUBLE_COUNT',
  QuantityConservationViolation = 'WH_QUAL_QUANTITY_CONSERVATION_VIOLATION',
  PolicyGateBlocked = 'WH_QUAL_POLICY_GATE_BLOCKED',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  BatchNotPickable = 'WH_QUAL_BATCH_NOT_PICKABLE',
  DuplicateTraceabilityRef = 'WH_QUAL_DUPLICATE_TRACEABILITY_REF',
  IdempotencyBlocked = 'WH_QUAL_IDEMPOTENCY_BLOCKED',
  PersistenceUnavailable = 'WH_QUAL_PERSISTENCE_UNAVAILABLE',
  ReconciliationRequired = 'WH_QUAL_RECONCILIATION_REQUIRED',
}

// ---------------------------------------------------------------------------
// Batch Conditions, Inspection Evidence & Dispositions
// ---------------------------------------------------------------------------

export type BatchConditionKind =
  | 'saleable_active'
  | 'inspection_pending'
  | 'near_expiry'
  | 'expired'
  | 'damaged'
  | 'quarantined'
  | 'recalled';

export type DispositionActionKind =
  | 'release_to_saleable'
  | 'hold_quarantine'
  | 'return_to_supplier'
  | 'rework_repack'
  | 'destroy_write_off';

export interface InspectionEvidenceRecord {
  readonly inspectionId: QualityInspectionId;
  readonly batchId: BatchId;
  readonly productId: ProductId;
  readonly inspectedByActorId: ActorId;
  readonly inspectedAtUtc: string;
  readonly condition: BatchConditionKind;
  readonly findingsSummary: string;
  readonly evidenceRefId: string;
}

/**
 * Exact scaled integer strings (`QUANTITY_SCALE = 1000`). Zero floats.
 * Anti-double-counting bucket invariant:
 * - `available + reserved + quarantined + damaged === totalOnHand`
 * - `inTransit` is tracked separately and NEVER overlapped into on-hand buckets.
 */
export interface BatchBucketProjectionRef {
  readonly totalOnHandQtyScaled: string;
  readonly availableQtyScaled: string;
  readonly reservedQtyScaled: string;
  readonly inTransitQtyScaled: string;
  readonly quarantinedQtyScaled: string;
  readonly damagedQtyScaled: string;
  readonly overlapFlagDetected: boolean;
}

// ---------------------------------------------------------------------------
// 1. Timezone-Safe Deterministic Expiry Classification
// ---------------------------------------------------------------------------

export interface ExpiryClassificationRequest {
  readonly referenceBusinessDateIso: string;
  readonly expiryDate: string | null;
  /** Explicit owner-approved threshold in days; `null` means unresolved policy (never invented). */
  readonly nearExpiryThresholdDaysPolicy: number | null;
  readonly policyApprovedByOwner: boolean;
}

export type DerivedExpiryStatus =
  | ExpiryClassification
  | 'unknown_expiry'
  | 'invalid_date';

export interface ExpiryClassificationResult {
  readonly ok: boolean;
  readonly code: QualityGovErrorCode | null;
  readonly reason: string;
  readonly status: DerivedExpiryStatus;
  readonly remainingDays: number | null;
  readonly nearExpiryPolicyUnresolved: boolean;
  readonly assumedSafe: false;
  readonly isPickableByExpiry: boolean;
}

// ---------------------------------------------------------------------------
// 2. Quarantine Placement & Release Governance
// ---------------------------------------------------------------------------

export interface QuarantinePlacementRequest {
  readonly quarantineCaseId: QuarantineCaseId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly batchId: BatchId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly quarantineLocation: WarehouseLocationRecord;
  readonly affectedQtyScaled: string;
  readonly bucketProjection: BatchBucketProjectionRef;
  readonly inspection: InspectionEvidenceRecord;
  readonly reason: string;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly requireSod: boolean;
}

export interface QuarantinePlacementDecision {
  readonly allowed: boolean;
  readonly code: QualityGovErrorCode | null;
  readonly reason: string;
  readonly quarantineCaseId: QuarantineCaseId;
  readonly quarantineLocationId: WarehouseLocationId | null;
  readonly affectedQtyScaled: string;
  readonly fefoEligibleAfterQuarantine: false;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly postsQuarantineMovement: false;
  readonly modifiesStockLedger: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

export interface QuarantineReleaseRequest {
  readonly quarantineCaseId: QuarantineCaseId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly batchId: BatchId;
  readonly productId: ProductId;
  readonly destinationLocation: WarehouseLocationRecord;
  readonly releaseQtyScaled: string;
  readonly bucketProjection: BatchBucketProjectionRef;
  readonly inspection: InspectionEvidenceRecord;
  readonly reason: string;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
}

export interface QuarantineReleaseDecision {
  readonly allowed: boolean;
  readonly code: QualityGovErrorCode | null;
  readonly reason: string;
  readonly quarantineCaseId: QuarantineCaseId;
  readonly destinationLocationId: WarehouseLocationId | null;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly releasesQuarantineWithoutPolicy: false;
  readonly modifiesStockLedger: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 3. Disposition Recommendation Governance (Zero Auto-Write-Off / NO_AI)
// ---------------------------------------------------------------------------

export interface DispositionRecommendationRequest {
  readonly recommendationId: DispositionRecommendationId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly batchId: BatchId;
  readonly productId: ProductId;
  readonly condition: BatchConditionKind;
  readonly recommendedAction: DispositionActionKind;
  readonly quantityScaled: string;
  readonly bucketProjection: BatchBucketProjectionRef;
  readonly inspection: InspectionEvidenceRecord;
  readonly reason: string;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly ownerWriteOffPolicyApproved: boolean;
}

export interface DispositionRecommendationDecision {
  readonly allowed: boolean;
  readonly code: QualityGovErrorCode | null;
  readonly reason: string;
  readonly recommendationId: DispositionRecommendationId;
  readonly recommendedAction: DispositionActionKind;
  readonly quantityScaled: string;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly executesWriteOff: false;
  readonly modifiesStockLedger: false;
  readonly mutatesReservations: false;
  readonly allowsAiStockDisposition: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 4. Affected-Batch Recall Traceability & FEFO Eligibility
// ---------------------------------------------------------------------------

export interface BatchTraceabilityLinkRecord {
  readonly traceRefId: string;
  readonly warehouseId: WarehouseId;
  readonly locationId: WarehouseLocationId | null;
  readonly placementId: StockPlacementId | null;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly salesOrderId: SalesOrderId | null;
  readonly reservationId: ReservationId | null;
  readonly transferId: TransferId | null;
  readonly supplierId: SupplierId | null;
  readonly quantityScaled: string;
  readonly isInTransit: boolean;
}

export interface BatchRecallTraceabilityRequest {
  readonly recallCaseId: RecallCaseId;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly authorizedWarehouseIds: readonly WarehouseId[];
  readonly batchId: BatchId;
  readonly productId: ProductId;
  readonly referenceBusinessDateIso: string;
  readonly batchLifecycleStatus: BatchLifecycleStatus;
  readonly condition: BatchConditionKind;
  readonly expiryDate: string | null;
  readonly records: readonly BatchTraceabilityLinkRecord[];
}

export interface BatchRecallTraceabilityResult {
  readonly ok: boolean;
  readonly code: QualityGovErrorCode | null;
  readonly reason: string;
  readonly recallCaseId: RecallCaseId;
  readonly batchId: BatchId;
  readonly affectedWarehouseIds: readonly WarehouseId[];
  readonly affectedLocationIds: readonly WarehouseLocationId[];
  readonly affectedSalesOrderIds: readonly SalesOrderId[];
  readonly affectedReservationIds: readonly ReservationId[];
  readonly affectedTransferIds: readonly TransferId[];
  readonly affectedSupplierIds: readonly SupplierId[];
  readonly totalAffectedOnHandQtyScaled: string;
  readonly totalAffectedInTransitQtyScaled: string;
  readonly fefoPickable: boolean;
  readonly modifiesStockLedger: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

export interface QualityGovReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_QUALITY_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_QUALITY_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_QUALITY_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
