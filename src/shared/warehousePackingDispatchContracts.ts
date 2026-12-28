/**
 * P7.11 — Packing, Staging, Dispatch Readiness & Controlled Handover Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.2, P3.3, P3.4,
 * P3.5, P6, and P7.03–P7.10 identities without creating any competing inventory,
 * reservation, or sales fulfilment authority.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE fulfilment & delivery demand authority.
 * - Package/carton/handling-unit metadata NEVER implies stock exists inside it.
 * - Picked, packed, staged, and handed-over quantities follow a strict subset
 *   hierarchy (`picked >= packed >= staged >= handedOver >= 0`) — never added together.
 * - Dispatch readiness is NOT dispatch authorization and NEVER executes dispatch
 *   or marks deliveries completed.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId, BatchLifecycleStatus } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { PackagingId, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { ReservationId } from './inventoryReservation.ts';
import type { SalesOrderId, SalesOrderLineId, SalesOrderStatus } from './salesOrderContracts.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { DeliveryRefId } from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { WarehouseLocationId, WarehouseLocationRecord } from './warehouseLocationContracts.ts';
import type {
  SourceCompletenessStatus,
  SourceFreshnessStatus,
} from './warehouseLocationVisibilityContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type { HandlingUnitId, HandlingUnitStatus, HandlingUnitType } from './warehouseStockDimensions.ts';
import type {
  PackStagingWorkflowId,
  PackStagingWorkflowStatus,
  PickWorkflowId,
  PickWorkflowStatus,
} from './warehouseWorkflowContracts.ts';

export const WAREHOUSE_PACKING_DISPATCH_CONTRACT_VERSION = 'p7.11.v1' as const;
export const WAREHOUSE_PACKING_DISPATCH_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_PACKAGES_PER_ORDER = 500 as const;
export const MAX_PACK_EXCEPTION_COUNT = 200 as const;
export const MAX_PACK_REASON_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers
// ---------------------------------------------------------------------------

declare const packingPackageIdBrand: unique symbol;
declare const handoverRefIdBrand: unique symbol;

export type PackingPackageId = string & { readonly [packingPackageIdBrand]: true };
export type HandoverRefId = string & { readonly [handoverRefIdBrand]: true };

export function asPackingPackageId(value: string): PackingPackageId {
  return value as PackingPackageId;
}

export function asHandoverRefId(value: string): HandoverRefId {
  return value as HandoverRefId;
}

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policies
// ---------------------------------------------------------------------------

export const WAREHOUSE_PACKING_DISPATCH_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false as const,
  isInventoryLedger: false as const,
  isReservationAuthority: false as const,
  isFulfilmentDemandAuthority: false as const,
  packageMetadataImpliesStock: false as const,
  doubleCountsPickedAndStaged: false as const,
  readinessIsDispatchAuthorization: false as const,
  executesDispatch: false as const,
  marksDeliveryCompleted: false as const,
  modifiesStockLedger: false as const,
  invokesStockLedgerService: false as const,
  mutatesReservations: false as const,
  isPersisted: false as const,
  liveDeliveryIntegrationVerified: false as const,
  productionHandoverGuaranteed: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_PACKING_DISPATCH_POLICY_DECISIONS = Object.freeze([
  'P6-OD-01_stock_deduction_timing',
  'P6-OD-06_short_pick_and_partial_fulfilment',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
  'partial_packing_and_staging_policy',
  'handover_acceptance_sod_policy',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum PackingDispatchErrorCode {
  MalformedInput = 'WH_PSD_MALFORMED_INPUT',
  HostileInput = 'WH_PSD_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_PSD_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_PSD_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_PSD_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_PSD_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_PSD_WAREHOUSE_ACCESS_DENIED',
  DestinationUnauthorized = 'WH_PSD_DESTINATION_UNAUTHORIZED',
  PermissionDenied = 'WH_PSD_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_PSD_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_PSD_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_PSD_MISSING_APPROVAL_EVIDENCE',
  InvalidPickEvidence = 'WH_PSD_INVALID_PICK_EVIDENCE',
  DuplicatePackageRef = 'WH_PSD_DUPLICATE_PACKAGE_REF',
  ProductMismatch = 'WH_PSD_PRODUCT_MISMATCH',
  BatchMismatch = 'WH_PSD_BATCH_MISMATCH',
  ExpiryMismatch = 'WH_PSD_EXPIRY_MISMATCH',
  QuantityMismatch = 'WH_PSD_QUANTITY_MISMATCH',
  DoubleCountViolation = 'WH_PSD_DOUBLE_COUNT_VIOLATION',
  StagingLocationIneligible = 'WH_PSD_STAGING_LOCATION_INELIGIBLE',
  StagingSourceStaleOrIncomplete = 'WH_PSD_STAGING_SOURCE_STALE_OR_INCOMPLETE',
  PackageExceptionOpen = 'WH_PSD_PACKAGE_EXCEPTION_OPEN',
  IncompleteFulfilmentEvidence = 'WH_PSD_INCOMPLETE_FULFILMENT_EVIDENCE',
  IllegalTransition = 'WH_PSD_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'WH_PSD_TERMINAL_STATE_LOCKED',
  PolicyGateBlocked = 'WH_PSD_POLICY_GATE_BLOCKED',
  IdempotencyBlocked = 'WH_PSD_IDEMPOTENCY_BLOCKED',
  PersistenceUnavailable = 'WH_PSD_PERSISTENCE_UNAVAILABLE',
  HandoverRejected = 'WH_PSD_HANDOVER_REJECTED',
  ReconciliationRequired = 'WH_PSD_RECONCILIATION_REQUIRED',
}

// ---------------------------------------------------------------------------
// Anti-Double-Counting Quantity Subset Contract
// ---------------------------------------------------------------------------

/**
 * Strict nested subset hierarchy (`QUANTITY_SCALE = 1000`):
 * `pickedQtyScaled >= packedQtyScaled >= stagedQtyScaled >= handedOverQtyScaled >= 0`.
 * Never sum these stages together.
 */
export interface PickPackStageQuantityRef {
  readonly pickedQtyScaled: string;
  readonly packedQtyScaled: string;
  readonly stagedQtyScaled: string;
  readonly handedOverQtyScaled: string;
}

// ---------------------------------------------------------------------------
// Shared Package Exception Reference
// ---------------------------------------------------------------------------

export type PackageConditionStatus = 'intact' | 'damaged' | 'missing' | 'mismatched';

export interface PackageExceptionRecord {
  readonly exceptionRefId: string;
  readonly packageId: PackingPackageId;
  readonly kind: 'damaged' | 'missing' | 'mismatched' | 'shortage';
  readonly reason: string;
  readonly resolved: boolean;
}

// ---------------------------------------------------------------------------
// 1. Packing Workflow Contracts
// ---------------------------------------------------------------------------

export interface VerifiedPickLineEvidence {
  readonly pickId: PickWorkflowId;
  readonly pickLineId: string;
  readonly pickStatus: PickWorkflowStatus;
  readonly pickVerified: boolean;
  readonly scanVerificationRef: string | null;
  readonly batchCheckRef: string | null;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly reservationId: ReservationId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly batchId: BatchId | null;
  readonly batchLifecycleStatus: BatchLifecycleStatus | null;
  /** Strict Gregorian `YYYY-MM-DD` or null if unknown. */
  readonly expiryDate: string | null;
  readonly expectedQtyScaled: string;
  readonly verifiedPickedQtyScaled: string;
}

export interface PackedPackageLineInput {
  readonly packageId: PackingPackageId;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly handlingUnitType: HandlingUnitType;
  readonly handlingUnitStatus: HandlingUnitStatus;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly batchId: BatchId | null;
  readonly expiryDate: string | null;
  readonly packedQtyScaled: string;
  readonly condition: PackageConditionStatus;
  readonly damageReason: string | null;
}

export interface PackingEvaluationRequest {
  readonly packStagingId: PackStagingWorkflowId;
  readonly currentWorkflowStatus: PackStagingWorkflowStatus;
  readonly currentWorkflowVersion: number;
  readonly expectedWorkflowVersion: number;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly pickEvidence: VerifiedPickLineEvidence;
  readonly packages: readonly PackedPackageLineInput[];
  readonly allowPartialPackingPolicy: boolean;
  readonly shortageReason: string | null;
  readonly exceptions: readonly PackageExceptionRecord[];
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly requireSod: boolean;
  readonly packageCountEvidenceRef: string;
}

export interface PackingEvaluationDecision {
  readonly allowed: boolean;
  readonly code: PackingDispatchErrorCode | null;
  readonly reason: string;
  readonly packStagingId: PackStagingWorkflowId;
  readonly packageIds: readonly PackingPackageId[];
  readonly packageCount: number;
  readonly totalPackedQtyScaled: string;
  readonly expectedQtyScaled: string | null;
  readonly shortageQtyScaled: string;
  readonly isPartialPacking: boolean;
  readonly openExceptionCount: number;
  readonly nextWorkflowStatus: PackStagingWorkflowStatus | null;
  readonly nextWorkflowVersion: number | null;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly impliesStockExistsInPackage: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly executesDispatch: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 2. Staging Workflow Contracts
// ---------------------------------------------------------------------------

export interface StagingPackageAssociationInput {
  readonly packageId: PackingPackageId;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly salesOrderId: SalesOrderId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly stagedQtyScaled: string;
  readonly condition: PackageConditionStatus;
  readonly scanRef: string;
}

export interface StagingEvaluationRequest {
  readonly packStagingId: PackStagingWorkflowId;
  readonly currentWorkflowStatus: PackStagingWorkflowStatus;
  readonly currentWorkflowVersion: number;
  readonly expectedWorkflowVersion: number;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly salesOrderId: SalesOrderId;
  readonly reservationId: ReservationId;
  readonly stagingLocation: WarehouseLocationRecord;
  readonly expectedPackageIds: readonly PackingPackageId[];
  readonly expectedProductId: ProductId;
  readonly expectedBaseUnitId: UnitId;
  readonly expectedBatchId: BatchId | null;
  readonly quantityCheck: PickPackStageQuantityRef;
  readonly stagedPackages: readonly StagingPackageAssociationInput[];
  readonly allowPartialStagingPolicy: boolean;
  readonly snapshotCompleteness: SourceCompletenessStatus;
  readonly snapshotFreshness: SourceFreshnessStatus;
  readonly reconciliationRef: string | null;
  readonly exceptions: readonly PackageExceptionRecord[];
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly requireSod: boolean;
}

export interface StagingEvaluationDecision {
  readonly allowed: boolean;
  readonly code: PackingDispatchErrorCode | null;
  readonly reason: string;
  readonly packStagingId: PackStagingWorkflowId;
  readonly stagingLocationId: WarehouseLocationId | null;
  readonly stagedPackageIds: readonly PackingPackageId[];
  readonly missingPackageIds: readonly PackingPackageId[];
  readonly totalStagedQtyScaled: string;
  readonly isPartialStaging: boolean;
  readonly openExceptionCount: number;
  readonly nextWorkflowStatus: PackStagingWorkflowStatus | null;
  readonly nextWorkflowVersion: number | null;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly doubleCountsPickedAndStaged: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly executesDispatch: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 3. Dispatch-Readiness Evaluator Contracts (NOT Dispatch Authorization)
// ---------------------------------------------------------------------------

export interface FulfilmentReadinessEvidence {
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderStatus: SalesOrderStatus;
  readonly fulfilmentAuthorizedByP6: boolean;
  readonly fulfilmentAuthRefId: string | null;
  readonly destinationRefId: string;
  readonly authorizedDestinationIds: readonly string[];
  readonly deliveryRefId: DeliveryRefId | null;
  readonly orderedQtyScaled: string;
  readonly reservedQtyScaled: string;
  readonly stageQuantities: PickPackStageQuantityRef;
  readonly pickVerified: boolean;
  readonly packingCompleted: boolean;
  readonly stagingCompleted: boolean;
  readonly stagingFreshness: SourceFreshnessStatus;
  readonly stagingCompleteness: SourceCompletenessStatus;
  readonly openExceptions: readonly PackageExceptionRecord[];
  readonly approvalRefId: string | null;
  readonly initiatorActorId: ActorId;
  readonly reviewerActorId: ActorId | null;
  readonly requireSod: boolean;
}

export interface DispatchReadinessRequest {
  readonly packStagingId: PackStagingWorkflowId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly fulfilment: FulfilmentReadinessEvidence;
}

export interface DispatchReadinessResult {
  readonly readinessStatus: 'ready_pending_authorization' | 'blocked';
  readonly readyForAuthorizedReview: boolean;
  readonly blockingCodes: readonly PackingDispatchErrorCode[];
  readonly blockingReasons: readonly string[];
  readonly packStagingId: PackStagingWorkflowId;
  readonly salesOrderId: SalesOrderId | null;
  readonly requestHashSha256: string | null;
  readonly duplicateOrReplayed: boolean;
  readonly reconciliationRequired: boolean;
  readonly isDispatchAuthorization: false;
  readonly executesDispatch: false;
  readonly marksDeliveryCompleted: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// 4. Controlled Handover Contracts (Warehouse -> Authorized Delivery Workflow)
// ---------------------------------------------------------------------------

export type HandoverOutcomeKind =
  | 'accepted'
  | 'rejected'
  | 'partial_exception'
  | 'ambiguous_pending_reconciliation';

export interface HandoverPackageRef {
  readonly packageId: PackingPackageId;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly expectedQtyScaled: string;
  readonly handedOverQtyScaled: string;
  readonly condition: PackageConditionStatus;
}

export interface HandoverRequest {
  readonly handoverRefId: HandoverRefId;
  readonly packStagingId: PackStagingWorkflowId;
  readonly currentWorkflowStatus: PackStagingWorkflowStatus;
  readonly currentWorkflowVersion: number;
  readonly expectedWorkflowVersion: number;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly destinationRefId: string;
  readonly authorizedDestinationIds: readonly string[];
  readonly salesOrderId: SalesOrderId;
  readonly reservationId: ReservationId;
  readonly deliveryRefId: DeliveryRefId | null;
  readonly receivingDeliveryActorId: ActorId;
  readonly warehouseInitiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly requireSod: boolean;
  readonly handoverChecklistRef: string | null;
  readonly acceptanceEvidenceRef: string | null;
  readonly rejectionOrExceptionReason: string | null;
  readonly requestedOutcome: HandoverOutcomeKind;
  readonly stageQuantities: PickPackStageQuantityRef;
  readonly packages: readonly HandoverPackageRef[];
}

export interface HandoverDecision {
  readonly allowed: boolean;
  readonly code: PackingDispatchErrorCode | null;
  readonly reason: string;
  readonly handoverRefId: HandoverRefId;
  readonly outcome: HandoverOutcomeKind;
  readonly expectedTotalQtyScaled: string;
  readonly handedOverTotalQtyScaled: string;
  readonly nextWorkflowStatus: PackStagingWorkflowStatus | null;
  readonly nextWorkflowVersion: number | null;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly isFulfilmentAuthority: false;
  readonly executesDispatch: false;
  readonly marksDeliveryCompleted: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly liveDeliveryIntegrationVerified: false;
  readonly productionHandoverGuaranteed: false;
  readonly warehousePostingEnabled: false;
}

export interface PackingDispatchReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_PACKING_DISPATCH_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_PACKING_DISPATCH_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_PACKING_DISPATCH_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
