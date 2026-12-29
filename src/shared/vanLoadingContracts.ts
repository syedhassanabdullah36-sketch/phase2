/**
 * P9.06 — Warehouse-to-Van Loading Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts for the DISTROVA P9
 * warehouse-to-van loading request, loading task, loading lines, discrepancy
 * classification, and dispatch-readiness validation workflow.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Catalogue & Units: `ProductId` (`./catalogue.ts`), `UnitId`, `UnitDimension` (`./catalogueTaxonomy.ts`)
 * - Batch & Date: `BatchId` (`./batchInventory.ts`)
 * - Quantity & Constants: `ScaledQuantity` (`./quantity.ts`), `QUANTITY_SCALE`,
 *   `AiAuthorityLevel`, `DomainId` (`./constants.ts`)
 * - P3.3 / P3.5 Stock & Reservation Refs: `InventoryTransactionId` (`./inventory.ts`),
 *   `ReservationId` (`./inventoryReservation.ts`)
 * - P3.6 / P3.7 Custody & Load Plan Refs: `WarehouseId` (`./warehouse.ts`),
 *   `VehicleRefId` (`./custodyContracts.ts`), `DispatchManifestId` (`./transferContracts.ts`),
 *   `CapacityDimension`, `VanLoadPlanId` (`./vanLoadPlanningContracts.ts`)
 * - P7 Warehouse Execution Refs: `PackStagingWorkflowId` (`./warehouseWorkflowContracts.ts`),
 *   `HandoverRefId`, `PackingPackageId` (`./warehousePackingDispatchContracts.ts`),
 *   `HandlingUnitId` (`./warehouseStockDimensions.ts`), `WAREHOUSE_AUTHORITY_MAP`
 *   (`./warehouseReliabilityContracts.ts`)
 * - P8 Delivery Lock Metadata: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`) (`./deliveryContracts.ts`)
 * - P9.02 Van Sales: `VanLoadOrderId`, `VanLoadLineId`, `VanTripId`, `RouteVersionId`,
 *   `SalesTerritoryId`, `AdapterAvailabilityState`, `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`)
 * - P9.03 Vehicle Fleet: `FleetActorCategory`, `FleetIdentityVerificationState`
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Zero DB tables, migrations, persistence adapters, APIs, UI, or scanner integration.
 * - Zero stock ledger posting, reservation mutation, or warehouse execution.
 * - Dispatch readiness is a PURE VALIDATION RESULT — never dispatch authorization.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import type { InventoryTransactionId } from './inventory.ts';
import type { ReservationId } from './inventoryReservation.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { DispatchManifestId } from './transferContracts.ts';
import type { CapacityDimension, VanLoadPlanId } from './vanLoadPlanningContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type RouteVersionId,
  type SalesTerritoryId,
  type VanLoadLineId,
  type VanLoadOrderId,
  type VanTripId,
} from './vanSalesContracts.ts';
import type { FleetActorCategory, FleetIdentityVerificationState } from './vehicleFleetContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { HandoverRefId, PackingPackageId } from './warehousePackingDispatchContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';
import type { HandlingUnitId } from './warehouseStockDimensions.ts';
import type { PackStagingWorkflowId } from './warehouseWorkflowContracts.ts';

// ---------------------------------------------------------------------------
// Version, Caps & Governance Non-Claims
// ---------------------------------------------------------------------------

export const VAN_LOADING_CONTRACT_VERSION = 'p9.06.v1' as const;
export const VAN_LOADING_QUANTITY_SCALE = QUANTITY_SCALE;
export const VAN_LOADING_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VAN_LOADING_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_LOADING_LINES = 1_000 as const;
export const MAX_LOADING_EVIDENCE_ITEMS = 50 as const;
export const MAX_LOADING_CAPACITY_MEASURES_PER_LINE = 8 as const;
export const MAX_LOADING_TEXT_LENGTH = 512 as const;
export const MAX_LOADING_REASON_LENGTH = 256 as const;

export const VAN_LOADING_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.06 validators enforce structural, exact BigInt quantity, batch/expiry, capacity, tenant, lifecycle, and supplied-context rules ONLY. Durable persistence, stock issue, reservation mutation, and cross-process idempotency require future PostgreSQL, P3.3/P3.5 transactional integration, and lifting WAREHOUSE_POSTING_DISABLED (blocked by IR-01 / RC-DB-01 / RC-IDEM-01 / P3_5_HIGH_01).' as const;

export const VAN_LOADING_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleWarehouseOperationsAuthority: 'P7_WarehouseOperations' as const,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  ownsStockLedger: false as const,
  ownsReservations: false as const,
  ownsWarehouseOperations: false as const,
  ownsVehicleOrFleetRegistry: false as const,
  ownsRouteOrTerritoryRegistry: false as const,
  hasCanonicalP5EmployeeId: false as const,
  stockPosted: false as const,
  enablesWarehousePosting: false as const,
  readinessIsDispatchAuthorization: false as const,
  executesPhysicalLoadingOrDispatch: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const VAN_LOADING_PERMISSIONS = Object.freeze({
  LOADING_READ: `${DomainId.CoreDistribution}:van:loading:read` as PermissionCode,
  LOADING_REQUEST: `${DomainId.CoreDistribution}:van:loading:request` as PermissionCode,
  LOADING_APPROVE: `${DomainId.CoreDistribution}:van:loading:approve` as PermissionCode,
  LOADING_EXECUTE: `${DomainId.CoreDistribution}:van:loading:execute` as PermissionCode,
  LOADING_VERIFY: `${DomainId.CoreDistribution}:van:loading:verify` as PermissionCode,
  LOADING_CANCEL: `${DomainId.CoreDistribution}:van:loading:cancel` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.06-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const loadingTaskIdBrand: unique symbol;
declare const loadingEvidenceIdBrand: unique symbol;
declare const loadingOperationIdBrand: unique symbol;
declare const loadingApprovalRefIdBrand: unique symbol;

export type LoadingTaskId = string & { readonly [loadingTaskIdBrand]: true };
export type LoadingEvidenceId = string & { readonly [loadingEvidenceIdBrand]: true };
export type LoadingOperationId = string & { readonly [loadingOperationIdBrand]: true };
export type LoadingApprovalRefId = string & { readonly [loadingApprovalRefIdBrand]: true };

export const asLoadingTaskId = (v: string): LoadingTaskId => v as LoadingTaskId;
export const asLoadingEvidenceId = (v: string): LoadingEvidenceId => v as LoadingEvidenceId;
export const asLoadingOperationId = (v: string): LoadingOperationId => v as LoadingOperationId;
export const asLoadingApprovalRefId = (v: string): LoadingApprovalRefId => v as LoadingApprovalRefId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum VanLoadingErrorCode {
  MalformedInput = 'VLD_MALFORMED_INPUT',
  HostileInput = 'VLD_HOSTILE_INPUT',
  PayloadOversized = 'VLD_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VLD_INVALID_IDENTIFIER',
  CrossTenantReference = 'VLD_CROSS_TENANT_REFERENCE',
  UnknownWarehouse = 'VLD_UNKNOWN_WAREHOUSE',
  UnknownVehicle = 'VLD_UNKNOWN_VEHICLE',
  UnknownRoute = 'VLD_UNKNOWN_ROUTE',
  UnknownProduct = 'VLD_UNKNOWN_PRODUCT',
  UnknownUnit = 'VLD_UNKNOWN_UNIT',
  VehicleUnavailable = 'VLD_VEHICLE_UNAVAILABLE',
  RouteVehicleIncompatible = 'VLD_ROUTE_VEHICLE_INCOMPATIBLE',
  InvalidDate = 'VLD_INVALID_DATE',
  InvalidTimestamp = 'VLD_INVALID_TIMESTAMP',
  InvalidLoadingWindow = 'VLD_INVALID_LOADING_WINDOW',
  InvalidChronology = 'VLD_INVALID_CHRONOLOGY',
  InvalidQuantity = 'VLD_INVALID_QUANTITY',
  QuantityOverflow = 'VLD_QUANTITY_OVERFLOW',
  QuantityMismatch = 'VLD_QUANTITY_MISMATCH',
  SilentQuantitySubstitution = 'VLD_SILENT_QUANTITY_SUBSTITUTION',
  DuplicateLine = 'VLD_DUPLICATE_LINE',
  DuplicateOperationId = 'VLD_DUPLICATE_OPERATION_ID',
  IdempotencyPayloadConflict = 'VLD_IDEMPOTENCY_PAYLOAD_CONFLICT',
  BatchExpiryInvalid = 'VLD_BATCH_EXPIRY_INVALID',
  UnverifiedBatchOrExpiry = 'VLD_UNVERIFIED_BATCH_OR_EXPIRY',
  ExpiredBatchBlocked = 'VLD_EXPIRED_BATCH_BLOCKED',
  DiscrepancyClassificationInvalid = 'VLD_DISCREPANCY_CLASSIFICATION_INVALID',
  UnresolvedDiscrepancy = 'VLD_UNRESOLVED_DISCREPANCY',
  CapacityUnitMismatch = 'VLD_CAPACITY_UNIT_MISMATCH',
  CapacityDimensionMissing = 'VLD_CAPACITY_DIMENSION_MISSING',
  CapacityExceeded = 'VLD_CAPACITY_EXCEEDED',
  InvalidStatus = 'VLD_INVALID_STATUS',
  InvalidTransition = 'VLD_INVALID_TRANSITION',
  TerminalStateLocked = 'VLD_TERMINAL_STATE_LOCKED',
  ImmutableFieldViolation = 'VLD_IMMUTABLE_FIELD_VIOLATION',
  InvalidVersion = 'VLD_INVALID_VERSION',
  InvalidOperator = 'VLD_INVALID_OPERATOR',
  SodViolation = 'VLD_SOD_VIOLATION',
  InvalidCancellation = 'VLD_INVALID_CANCELLATION',
  IncompleteVerification = 'VLD_INCOMPLETE_VERIFICATION',
  MissingEvidence = 'VLD_MISSING_EVIDENCE',
  InvalidAuthorityRef = 'VLD_INVALID_AUTHORITY_REF',
  AuthorityUnavailable = 'VLD_AUTHORITY_UNAVAILABLE',
  StockPostingForbidden = 'VLD_STOCK_POSTING_FORBIDDEN',
  DispatchAuthorizationForbidden = 'VLD_DISPATCH_AUTHORIZATION_FORBIDDEN',
  UnauthorizedActorCategory = 'VLD_UNAUTHORIZED_ACTOR_CATEGORY',
  ClientAuthClaimForbidden = 'VLD_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'VLD_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'VLD_NON_CLAIM_BOUNDARY_VIOLATION',
}

/**
 * Granular P9.06 warehouse-to-van loading lifecycle.
 * Note: Maps conceptually onto P9.02 `VanLoadOrderStatus` without replacing it.
 */
export type VanLoadingStatus =
  | 'DRAFT'
  | 'REQUESTED'
  | 'APPROVED_REFERENCE_PENDING'
  | 'LOADING'
  | 'LOADED'
  | 'VERIFIED'
  | 'DISCREPANCY_REVIEW'
  | 'READY_FOR_DISPATCH'
  | 'CANCELLED'
  | 'REJECTED';

export const VAN_LOADING_TERMINAL_STATUSES: ReadonlySet<VanLoadingStatus> = new Set([
  'READY_FOR_DISPATCH',
  'CANCELLED',
  'REJECTED',
]);

export type BatchVerificationStatus =
  | 'not_applicable'
  | 'verified_ref'
  | 'unverified'
  | 'unavailable';

export type ExpiryVerificationStatus =
  | 'not_applicable'
  | 'verified_ref'
  | 'unverified'
  | 'unavailable'
  | 'expired_blocked';

export type LoadingDiscrepancyKind =
  | 'none'
  | 'shortage'
  | 'excess'
  | 'damaged'
  | 'substituted';

export type LoadingEvidencePhase = 'planned' | 'actual' | 'verification' | 'cancellation';

export type LoadingActorCategory =
  | FleetActorCategory
  | 'warehouse_operator'
  | 'warehouse_manager'
  | 'inventory_verifier';

export type LoadingStockAuthoritySource =
  | 'P3.3_StockLedgerService'
  | 'P3.5_ReservationLifecycleService';

export interface LoadingTransitionRuleSpec {
  readonly fromStatus: VanLoadingStatus;
  readonly toStatus: VanLoadingStatus;
  readonly authorizedActorCategories: readonly LoadingActorCategory[];
  readonly requiresSodWithActor: boolean;
  readonly requiresReason: boolean;
  readonly requiresApprovalRef: boolean;
  readonly requiresCompleteVerification: boolean;
  readonly isTerminalTarget: boolean;
}

export const VAN_LOADING_TRANSITION_RULES: readonly LoadingTransitionRuleSpec[] = Object.freeze([
  {
    fromStatus: 'DRAFT',
    toStatus: 'REQUESTED',
    authorizedActorCategories: ['dispatcher', 'supervisor', 'warehouse_manager'],
    requiresSodWithActor: false,
    requiresReason: false,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DRAFT',
    toStatus: 'CANCELLED',
    authorizedActorCategories: ['dispatcher', 'supervisor', 'warehouse_manager'],
    requiresSodWithActor: false,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'REQUESTED',
    toStatus: 'APPROVED_REFERENCE_PENDING',
    authorizedActorCategories: ['supervisor', 'warehouse_manager'],
    requiresSodWithActor: true,
    requiresReason: false,
    requiresApprovalRef: true,
    requiresCompleteVerification: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'REQUESTED',
    toStatus: 'REJECTED',
    authorizedActorCategories: ['supervisor', 'warehouse_manager'],
    requiresSodWithActor: true,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'REQUESTED',
    toStatus: 'CANCELLED',
    authorizedActorCategories: ['dispatcher', 'supervisor', 'warehouse_manager'],
    requiresSodWithActor: false,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'APPROVED_REFERENCE_PENDING',
    toStatus: 'LOADING',
    authorizedActorCategories: ['warehouse_operator', 'warehouse_manager', 'supervisor'],
    requiresSodWithActor: false,
    requiresReason: false,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'APPROVED_REFERENCE_PENDING',
    toStatus: 'REJECTED',
    authorizedActorCategories: ['supervisor', 'warehouse_manager'],
    requiresSodWithActor: true,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'APPROVED_REFERENCE_PENDING',
    toStatus: 'CANCELLED',
    authorizedActorCategories: ['dispatcher', 'supervisor', 'warehouse_manager'],
    requiresSodWithActor: false,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'LOADING',
    toStatus: 'LOADED',
    authorizedActorCategories: ['warehouse_operator', 'warehouse_manager', 'supervisor'],
    requiresSodWithActor: false,
    requiresReason: false,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'LOADING',
    toStatus: 'DISCREPANCY_REVIEW',
    authorizedActorCategories: [
      'warehouse_operator',
      'inventory_verifier',
      'warehouse_manager',
      'supervisor',
    ],
    requiresSodWithActor: false,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'LOADING',
    toStatus: 'CANCELLED',
    authorizedActorCategories: ['supervisor', 'warehouse_manager'],
    requiresSodWithActor: true,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'LOADED',
    toStatus: 'VERIFIED',
    authorizedActorCategories: ['inventory_verifier', 'warehouse_manager', 'supervisor'],
    requiresSodWithActor: true,
    requiresReason: false,
    requiresApprovalRef: false,
    requiresCompleteVerification: true,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'LOADED',
    toStatus: 'DISCREPANCY_REVIEW',
    authorizedActorCategories: ['inventory_verifier', 'warehouse_manager', 'supervisor'],
    requiresSodWithActor: false,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DISCREPANCY_REVIEW',
    toStatus: 'VERIFIED',
    authorizedActorCategories: ['supervisor', 'warehouse_manager'],
    requiresSodWithActor: true,
    requiresReason: true,
    requiresApprovalRef: true,
    requiresCompleteVerification: true,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DISCREPANCY_REVIEW',
    toStatus: 'REJECTED',
    authorizedActorCategories: ['supervisor', 'warehouse_manager'],
    requiresSodWithActor: true,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'VERIFIED',
    toStatus: 'READY_FOR_DISPATCH',
    authorizedActorCategories: ['dispatcher', 'supervisor', 'warehouse_manager'],
    requiresSodWithActor: false,
    requiresReason: false,
    requiresApprovalRef: false,
    requiresCompleteVerification: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'VERIFIED',
    toStatus: 'DISCREPANCY_REVIEW',
    authorizedActorCategories: ['inventory_verifier', 'supervisor', 'warehouse_manager'],
    requiresSodWithActor: false,
    requiresReason: true,
    requiresApprovalRef: false,
    requiresCompleteVerification: false,
    isTerminalTarget: false,
  },
]);

// ---------------------------------------------------------------------------
// Supporting Authority, Evidence, Operator & Measurement Contracts
// ---------------------------------------------------------------------------

export interface LoadingWindow {
  readonly startUtc: string;
  readonly endUtc: string;
}

export interface LoadingEvidenceRef {
  readonly evidenceId: LoadingEvidenceId;
  readonly tenantId: TenantId;
  readonly phase: LoadingEvidencePhase;
  readonly referenceCode: string;
  readonly digestSha256: string;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  readonly storageAvailability: AdapterAvailabilityState;
  readonly isCryptographicallyAnchored: false;
}

export interface LoadingOperatorRef {
  readonly actorId: ActorId;
  readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly actorCategory: LoadingActorCategory;
  readonly tenantId: TenantId;
  readonly verificationState: FleetIdentityVerificationState;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrDirectoryBacked: false;
}

/** Reference-only pointer to an existing P3.3 or P3.5 stock/reservation authority. */
export interface StockMovementAuthorityRef {
  readonly sourceAuthority: LoadingStockAuthoritySource;
  readonly tenantId: TenantId;
  readonly inventoryTransactionId: InventoryTransactionId | null;
  readonly reservationId: ReservationId | null;
  readonly verificationState: AdapterAvailabilityState;
  readonly impliesStockPosted: false;
}

/** Reference-only pointer to P7 warehouse execution metadata. */
export interface WarehouseExecutionRef {
  readonly sourceAuthority: 'P7_WarehouseOperations';
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly packStagingId: PackStagingWorkflowId | null;
  readonly handoverRefId: HandoverRefId | null;
  readonly packageId: PackingPackageId | null;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly manifestId: DispatchManifestId | null;
  readonly vanLoadPlanId: VanLoadPlanId | null;
  readonly enablesWarehousePosting: false;
}

export interface LoadingLineCapacityMeasure {
  readonly dimension: CapacityDimension;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  /** Exact `BigInt` total measurement for `loadedQty` at `QUANTITY_SCALE = 1000`. */
  readonly measuredTotal: ScaledQuantity;
}

// ---------------------------------------------------------------------------
// Core Loading Lines, Request & Task Contracts
// ---------------------------------------------------------------------------

export interface VanLoadingLine {
  readonly loadLineId: VanLoadLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  /** Strictly positive exact `BigInt` scaled requested quantity. */
  readonly requestedQty: ScaledQuantity;
  /** Exact `BigInt` scaled physically loaded quantity (`>= 0n`). */
  readonly loadedQty: ScaledQuantity;
  /** Exact `BigInt` scaled damaged subset of `loadedQty` (`0n <= damagedQty <= loadedQty`). */
  readonly damagedQty: ScaledQuantity;
  /** Exact `BigInt` scaled substituted subset of `loadedQty` (`0n <= substitutedQty <= loadedQty`). */
  readonly substitutedQty: ScaledQuantity;
  readonly substitutedProductId: ProductId | null;
  readonly discrepancyKind: LoadingDiscrepancyKind;
  readonly discrepancyReason: string | null;
  readonly batchId: BatchId | null;
  readonly batchVerificationStatus: BatchVerificationStatus;
  readonly expiryDateIso: string | null;
  readonly expiryVerificationStatus: ExpiryVerificationStatus;
  readonly capacityMeasures: readonly LoadingLineCapacityMeasure[];
  readonly stockMovementRef: StockMovementAuthorityRef | null;
}

export interface VanLoadingRequest {
  readonly contractVersion: typeof VAN_LOADING_CONTRACT_VERSION;
  readonly loadRequestId: VanLoadOrderId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId | null;
  readonly warehouseId: WarehouseId;
  readonly vehicleRefId: VehicleRefId;
  readonly routeVersionId: RouteVersionId;
  readonly territoryId: SalesTerritoryId;
  readonly loadingWindow: LoadingWindow;
  readonly lines: readonly VanLoadingLine[];
  readonly status: VanLoadingStatus;
  readonly statusReason: string | null;
  readonly approvalRefId: LoadingApprovalRefId | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly approvedByActorId: ActorId | null;
  readonly verifiedByActorId: ActorId | null;
  readonly evidenceRefs: readonly LoadingEvidenceRef[];
  readonly warehouseExecutionRef: WarehouseExecutionRef | null;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly stockPosted: false;
  readonly enablesWarehousePosting: false;
  readonly isDispatchAuthorization: false;
  readonly providesDurableUniqueness: false;
}

export interface VanLoadingTask {
  readonly contractVersion: typeof VAN_LOADING_CONTRACT_VERSION;
  readonly taskId: LoadingTaskId;
  readonly loadRequestId: VanLoadOrderId;
  readonly tenantId: TenantId;
  readonly warehouseExecutionRef: WarehouseExecutionRef;
  readonly assignedOperator: LoadingOperatorRef | null;
  readonly status: VanLoadingStatus;
  readonly plannedEvidenceRefs: readonly LoadingEvidenceRef[];
  readonly actualEvidenceRefs: readonly LoadingEvidenceRef[];
  readonly hasCompletedPhysicalEvidence: boolean;
  readonly cancellationReason: string | null;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly stockPosted: false;
  readonly enablesWarehousePosting: false;
}

export interface TransitionVanLoadingRequest {
  readonly contractVersion: typeof VAN_LOADING_CONTRACT_VERSION;
  readonly operationId: LoadingOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly loadRequestId: VanLoadOrderId;
  readonly expectedVersion: number;
  readonly targetStatus: VanLoadingStatus;
  readonly reason: string | null;
  readonly approvalRefId: LoadingApprovalRefId | null;
  readonly updatedLines: readonly VanLoadingLine[] | null;
  readonly evidenceRefs: readonly LoadingEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: LoadingActorCategory;
  readonly requestedAtUtc: string;
}

// ---------------------------------------------------------------------------
// Verification, Discrepancy Summary, Capacity & Dispatch Readiness Contracts
// ---------------------------------------------------------------------------

export interface VanLoadingLineDiscrepancySummary {
  readonly loadLineId: VanLoadLineId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly batchId: BatchId | null;
  readonly requestedQty: ScaledQuantity;
  readonly loadedQty: ScaledQuantity;
  readonly varianceQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly substitutedQty: ScaledQuantity;
  readonly discrepancyKind: LoadingDiscrepancyKind;
  readonly batchVerified: boolean;
  readonly expiryVerified: boolean;
}

export interface VanLoadingCapacityCheckEntry {
  readonly dimension: CapacityDimension;
  readonly unitId: UnitId;
  readonly maxCapacity: ScaledQuantity;
  readonly totalMeasuredLoad: ScaledQuantity;
  readonly exceeded: boolean;
}

export interface VanLoadingAuthorityAvailability {
  readonly identityAuthority: AdapterAvailabilityState;
  readonly warehouseRegistryAuthority: AdapterAvailabilityState;
  readonly vehicleRegistryAuthority: AdapterAvailabilityState;
  readonly routeRegistryAuthority: AdapterAvailabilityState;
  readonly catalogueAuthority: AdapterAvailabilityState;
  readonly stockLedgerAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
}

export interface VanLoadingIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operationId: LoadingOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
}
