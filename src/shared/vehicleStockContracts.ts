/**
 * P9.07 — Vehicle Stock Visibility & Batch Traceability Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts for DISTROVA P9 vehicle
 * stock visibility (projection/reference ONLY), batch/expiry traceability,
 * stock classification, and expected-vs-observed reconciliation.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Catalogue & Units: `ProductId` (`./catalogue.ts`), `UnitId`, `UnitDimension` (`./catalogueTaxonomy.ts`)
 * - P3.4 Batch & Expiry: `BatchId`, `BatchLifecycleStatus`, `ExpiryBoundaryPolicy` (`./batchInventory.ts`)
 * - P3.3 / P3.5 Stock & Reservations: `InventoryTransactionId` (`./inventory.ts`),
 *   `ReservationId` (`./inventoryReservation.ts`), `ScaledQuantity` (`./quantity.ts`)
 * - P3.6 / P3.7 Custody & Unit-Dimension Rules: `WarehouseId` (`./warehouse.ts`),
 *   `VehicleRefId` (`./custodyContracts.ts`), `CapacityDimension` (`./vanLoadPlanningContracts.ts`)
 * - P7 Quality & Authority Map: `QualityInspectionId`, `QuarantineCaseId`, `RecallCaseId`
 *   (`./warehouseQualityContracts.ts`), `WAREHOUSE_AUTHORITY_MAP` (`./warehouseReliabilityContracts.ts`)
 * - P8 Delivery Lock Metadata: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`) (`./deliveryContracts.ts`)
 * - P9.02 / P9.06 Van Sales: `VanLoadOrderId`, `VanLoadLineId`, `VanTripId`, `VanStockSnapshotId`,
 *   `AdapterAvailabilityState`, `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`)
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Visibility is a PROJECTION / REFERENCE MODEL — NEVER an authoritative stock ledger.
 * - Visibility (`available_to_view`) NEVER equals sellable or allocatable stock.
 * - Unknown expiry is NEVER treated as valid.
 * - Zero stock adjustments, movements, postings, reservations, DB tables, APIs, UI, or scanners.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId, BatchLifecycleStatus, ExpiryBoundaryPolicy } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import type { InventoryTransactionId } from './inventory.ts';
import type { ReservationId } from './inventoryReservation.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { CapacityDimension } from './vanLoadPlanningContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type VanLoadLineId,
  type VanLoadOrderId,
  type VanStockSnapshotId,
  type VanTripId,
} from './vanSalesContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type {
  QualityInspectionId,
  QuarantineCaseId,
  RecallCaseId,
} from './warehouseQualityContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

// ---------------------------------------------------------------------------
// Version, Caps & Governance Non-Claims
// ---------------------------------------------------------------------------

export const VEHICLE_STOCK_CONTRACT_VERSION = 'p9.07.v1' as const;
export const VEHICLE_STOCK_QUANTITY_SCALE = QUANTITY_SCALE;
export const VEHICLE_STOCK_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VEHICLE_STOCK_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_VEHICLE_STOCK_LINES = 1_000 as const;
export const MAX_VEHICLE_STOCK_REASON_LENGTH = 256 as const;
export const MAX_VEHICLE_STOCK_TEXT_LENGTH = 512 as const;
export const MAX_NEAR_EXPIRY_DAYS = 3_650 as const;

export const VEHICLE_STOCK_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.07 validators enforce visibility, batch/expiry traceability, exact BigInt quantity, unit-dimension, tenant, and reconciliation rules ONLY. Authoritative stock balances, adjustments, and cross-process consistency remain owned by P3.3/P3.4/P3.5/P7 and blocked by IR-01 / RC-DB-01 / RC-IDEM-01 / P3_5_HIGH_01 / WAREHOUSE_POSTING_DISABLED.' as const;

export const VEHICLE_STOCK_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleBatchAuthority: 'P3.4_BatchFefo' as const,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleWarehouseOperationsAuthority: 'P7_WarehouseOperations' as const,
  soleSalesAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  isAuthoritativeStockLedger: false as const,
  visibilityEqualsSellableStock: false as const,
  assumesUnknownExpiryValid: false as const,
  ownsStockAdjustmentsOrPosting: false as const,
  ownsReservations: false as const,
  ownsBatchCreation: false as const,
  stockPosted: false as const,
  enablesWarehousePosting: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const VEHICLE_STOCK_PERMISSIONS = Object.freeze({
  STOCK_VIEW: `${DomainId.CoreDistribution}:van:stock:view` as PermissionCode,
  STOCK_TRACE_READ: `${DomainId.CoreDistribution}:van:stock:trace_read` as PermissionCode,
  STOCK_RECON_REVIEW: `${DomainId.CoreDistribution}:van:stock:recon_review` as PermissionCode,
  STOCK_RECON_ESCALATE: `${DomainId.CoreDistribution}:van:stock:recon_escalate` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.07-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const vehicleStockObservationIdBrand: unique symbol;
declare const vehicleStockReconciliationRunIdBrand: unique symbol;
declare const vehicleStockOperationIdBrand: unique symbol;
declare const vehicleStockBatchTraceIdBrand: unique symbol;

export type VehicleStockObservationId = string & {
  readonly [vehicleStockObservationIdBrand]: true;
};
export type VehicleStockReconciliationRunId = string & {
  readonly [vehicleStockReconciliationRunIdBrand]: true;
};
export type VehicleStockOperationId = string & {
  readonly [vehicleStockOperationIdBrand]: true;
};
export type VehicleStockBatchTraceId = string & {
  readonly [vehicleStockBatchTraceIdBrand]: true;
};

export const asVehicleStockObservationId = (v: string): VehicleStockObservationId =>
  v as VehicleStockObservationId;
export const asVehicleStockReconciliationRunId = (v: string): VehicleStockReconciliationRunId =>
  v as VehicleStockReconciliationRunId;
export const asVehicleStockOperationId = (v: string): VehicleStockOperationId =>
  v as VehicleStockOperationId;
export const asVehicleStockBatchTraceId = (v: string): VehicleStockBatchTraceId =>
  v as VehicleStockBatchTraceId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum VehicleStockErrorCode {
  MalformedInput = 'VSTCK_MALFORMED_INPUT',
  HostileInput = 'VSTCK_HOSTILE_INPUT',
  PayloadOversized = 'VSTCK_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VSTCK_INVALID_IDENTIFIER',
  CrossTenantReference = 'VSTCK_CROSS_TENANT_REFERENCE',
  VehicleMismatch = 'VSTCK_VEHICLE_MISMATCH',
  UnknownVehicle = 'VSTCK_UNKNOWN_VEHICLE',
  UnknownProduct = 'VSTCK_UNKNOWN_PRODUCT',
  UnknownUnit = 'VSTCK_UNKNOWN_UNIT',
  BatchProductMismatch = 'VSTCK_BATCH_PRODUCT_MISMATCH',
  InvalidUnitDimension = 'VSTCK_INVALID_UNIT_DIMENSION',
  InvalidQuantity = 'VSTCK_INVALID_QUANTITY',
  QuantityOverflow = 'VSTCK_QUANTITY_OVERFLOW',
  QuantityAggregationInvalid = 'VSTCK_QUANTITY_AGGREGATION_INVALID',
  MissingProvenance = 'VSTCK_MISSING_PROVENANCE',
  InvalidAuthorityRef = 'VSTCK_INVALID_AUTHORITY_REF',
  InvalidDate = 'VSTCK_INVALID_DATE',
  InvalidTimestamp = 'VSTCK_INVALID_TIMESTAMP',
  BatchExpiryInvalid = 'VSTCK_BATCH_EXPIRY_INVALID',
  UnknownExpiryTreatedAsValid = 'VSTCK_UNKNOWN_EXPIRY_AS_VALID',
  ExpiredStockAsAvailable = 'VSTCK_EXPIRED_AS_AVAILABLE',
  QuarantinedStockAsAvailable = 'VSTCK_QUARANTINED_AS_AVAILABLE',
  InvalidClassification = 'VSTCK_INVALID_CLASSIFICATION',
  DuplicateBatchLine = 'VSTCK_DUPLICATE_BATCH_LINE',
  ConflictingObservation = 'VSTCK_CONFLICTING_OBSERVATION',
  InvalidReconciliation = 'VSTCK_INVALID_RECONCILIATION',
  InvalidStatus = 'VSTCK_INVALID_STATUS',
  InvalidTransition = 'VSTCK_INVALID_TRANSITION',
  TerminalStateLocked = 'VSTCK_TERMINAL_STATE_LOCKED',
  ImmutableFieldViolation = 'VSTCK_IMMUTABLE_FIELD_VIOLATION',
  InvalidVersion = 'VSTCK_INVALID_VERSION',
  DuplicateOperationId = 'VSTCK_DUPLICATE_OPERATION_ID',
  IdempotencyPayloadConflict = 'VSTCK_IDEMPOTENCY_PAYLOAD_CONFLICT',
  SodViolation = 'VSTCK_SOD_VIOLATION',
  AuthorityUnavailable = 'VSTCK_AUTHORITY_UNAVAILABLE',
  StockPostingForbidden = 'VSTCK_STOCK_POSTING_FORBIDDEN',
  ClientAuthClaimForbidden = 'VSTCK_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'VSTCK_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'VSTCK_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type VehicleStockClassification =
  | 'available_to_view'
  | 'reserved_reference_held'
  | 'damaged'
  | 'quarantined'
  | 'expired'
  | 'under_verification'
  | 'discrepancy_pending';

export type VehicleExpiryStatus = 'valid' | 'nearing_expiry' | 'expired' | 'unknown';

export type StockObservationSourceAuthority =
  | 'P3.3_StockLedgerService'
  | 'P3.4_BatchFefo'
  | 'P3.5_ReservationLifecycleService'
  | 'P7_WarehouseOperations'
  | 'P9.06_VanLoading';

export type StockVerificationStatus = 'verified_ref' | 'unverified' | 'unavailable' | 'conflicting';

export type StockObservationFreshness =
  | 'fresh'
  | 'stale'
  | 'partial'
  | 'conflicting'
  | 'unavailable';

export type VehicleStockDifferenceKind =
  | 'matched'
  | 'shortage'
  | 'overage'
  | 'missing_batch'
  | 'unexpected_batch'
  | 'conflicting_observation';

export type VehicleStockReconStatus =
  | 'DRAFT'
  | 'UNDER_REVIEW'
  | 'DISCREPANCY_OPEN'
  | 'ESCALATED'
  | 'RECONCILED_VIEW';

export const VEHICLE_STOCK_RECON_TERMINAL_STATUSES: ReadonlySet<VehicleStockReconStatus> = new Set([
  'ESCALATED',
  'RECONCILED_VIEW',
]);

export type VehicleStockReconActorRole =
  | 'stock_observer'
  | 'inventory_verifier'
  | 'supervisor'
  | 'warehouse_manager';

export interface VehicleStockReconTransitionRule {
  readonly fromStatus: VehicleStockReconStatus;
  readonly toStatus: VehicleStockReconStatus;
  readonly authorizedRoles: readonly VehicleStockReconActorRole[];
  readonly requiresSodWithPreparer: boolean;
  readonly requiresReason: boolean;
  readonly requiresZeroUnresolvedDiscrepancy: boolean;
  readonly isTerminalTarget: boolean;
}

export const VEHICLE_STOCK_RECON_TRANSITION_RULES: readonly VehicleStockReconTransitionRule[] =
  Object.freeze([
    {
      fromStatus: 'DRAFT',
      toStatus: 'UNDER_REVIEW',
      authorizedRoles: ['stock_observer', 'inventory_verifier', 'supervisor', 'warehouse_manager'],
      requiresSodWithPreparer: false,
      requiresReason: false,
      requiresZeroUnresolvedDiscrepancy: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DRAFT',
      toStatus: 'DISCREPANCY_OPEN',
      authorizedRoles: ['stock_observer', 'inventory_verifier', 'supervisor', 'warehouse_manager'],
      requiresSodWithPreparer: false,
      requiresReason: true,
      requiresZeroUnresolvedDiscrepancy: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'UNDER_REVIEW',
      toStatus: 'DISCREPANCY_OPEN',
      authorizedRoles: ['inventory_verifier', 'supervisor', 'warehouse_manager'],
      requiresSodWithPreparer: false,
      requiresReason: true,
      requiresZeroUnresolvedDiscrepancy: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'UNDER_REVIEW',
      toStatus: 'ESCALATED',
      authorizedRoles: ['inventory_verifier', 'supervisor', 'warehouse_manager'],
      requiresSodWithPreparer: true,
      requiresReason: true,
      requiresZeroUnresolvedDiscrepancy: false,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'UNDER_REVIEW',
      toStatus: 'RECONCILED_VIEW',
      authorizedRoles: ['inventory_verifier', 'supervisor', 'warehouse_manager'],
      requiresSodWithPreparer: true,
      requiresReason: false,
      requiresZeroUnresolvedDiscrepancy: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DISCREPANCY_OPEN',
      toStatus: 'UNDER_REVIEW',
      authorizedRoles: ['inventory_verifier', 'supervisor', 'warehouse_manager'],
      requiresSodWithPreparer: false,
      requiresReason: true,
      requiresZeroUnresolvedDiscrepancy: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DISCREPANCY_OPEN',
      toStatus: 'ESCALATED',
      authorizedRoles: ['supervisor', 'warehouse_manager'],
      requiresSodWithPreparer: true,
      requiresReason: true,
      requiresZeroUnresolvedDiscrepancy: false,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// Provenance, Batch/Expiry Traceability & Visibility Contracts
// ---------------------------------------------------------------------------

export interface VehicleStockProvenanceRef {
  readonly sourceAuthority: StockObservationSourceAuthority;
  readonly tenantId: TenantId;
  readonly inventoryTransactionId: InventoryTransactionId | null;
  readonly reservationId: ReservationId | null;
  readonly vanLoadOrderId: VanLoadOrderId | null;
  readonly vanLoadLineId: VanLoadLineId | null;
  readonly warehouseId: WarehouseId | null;
  readonly quarantineCaseId: QuarantineCaseId | null;
  readonly referenceCode: string;
  readonly observedAtUtc: string;
  readonly impliesStockPosted: false;
  readonly enablesStockAdjustment: false;
}

export interface VehicleBatchTraceRef {
  readonly traceId: VehicleStockBatchTraceId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly manufacturingDateIso: string | null;
  readonly expiryDateIso: string | null;
  readonly expiryStatus: VehicleExpiryStatus;
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy | null;
  readonly batchLifecycleStatus: BatchLifecycleStatus | null;
  readonly quarantineCaseId: QuarantineCaseId | null;
  readonly qualityInspectionId: QualityInspectionId | null;
  readonly recallCaseId: RecallCaseId | null;
  readonly provenanceSource: StockObservationSourceAuthority;
  readonly provenanceRefId: string;
  readonly verificationStatus: StockVerificationStatus;
  readonly isInventedBatchRecord: false;
}

export interface VehicleStockObservationLine {
  readonly observationId: VehicleStockObservationId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly capacityDimension: CapacityDimension | null;
  /** Exact `BigInt` scaled quantity (`>= 0n`, never float). */
  readonly quantity: ScaledQuantity;
  readonly classification: VehicleStockClassification;
  readonly verificationStatus: StockVerificationStatus;
  readonly sourceAuthority: StockObservationSourceAuthority;
  readonly observedAtUtc: string;
  readonly batchTrace: VehicleBatchTraceRef | null;
  readonly provenance: VehicleStockProvenanceRef;
  readonly isAuthoritativeStockLedger: false;
  readonly isSellableOrAllocatable: false;
  readonly impliesStockPosted: false;
}

export interface VehicleStockVisibilitySnapshot {
  readonly contractVersion: typeof VEHICLE_STOCK_CONTRACT_VERSION;
  readonly snapshotId: VanStockSnapshotId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly vanTripId: VanTripId | null;
  readonly asOfUtc: string;
  readonly asOfBusinessDateIso: string | null;
  readonly sourceFreshness: StockObservationFreshness;
  readonly lines: readonly VehicleStockObservationLine[];
  readonly isAuthoritativeStockLedger: false;
  readonly isSellableOrAllocatable: false;
  readonly stockPosted: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
}

// ---------------------------------------------------------------------------
// Expected-vs-Observed Reconciliation Contracts (Read/Review Only)
// ---------------------------------------------------------------------------

export interface VehicleStockReconLine {
  readonly lineKey: string;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly batchId: BatchId | null;
  readonly expectedQty: ScaledQuantity;
  readonly observedQty: ScaledQuantity;
  /** Exact `BigInt`: `observedQty - expectedQty`. */
  readonly varianceQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly expiredQty: ScaledQuantity;
  readonly quarantinedQty: ScaledQuantity;
  readonly differenceKind: VehicleStockDifferenceKind;
  readonly reason: string | null;
  readonly provenanceRefs: readonly VehicleStockProvenanceRef[];
}

export interface VehicleStockReconciliationRecord {
  readonly contractVersion: typeof VEHICLE_STOCK_CONTRACT_VERSION;
  readonly reconciliationRunId: VehicleStockReconciliationRunId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly vanTripId: VanTripId | null;
  readonly status: VehicleStockReconStatus;
  readonly statusReason: string | null;
  readonly preparedByActorId: ActorId;
  readonly preparedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly reviewedByActorId: ActorId | null;
  readonly asOfUtc: string;
  readonly asOfBusinessDateIso: string | null;
  readonly lines: readonly VehicleStockReconLine[];
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly stockAdjustmentPosted: false;
  readonly enablesStockAdjustment: false;
  readonly enablesWarehousePosting: false;
  readonly isAuthoritativeStockLedger: false;
}

export interface TransitionVehicleStockReconRequest {
  readonly contractVersion: typeof VEHICLE_STOCK_CONTRACT_VERSION;
  readonly operationId: VehicleStockOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly reconciliationRunId: VehicleStockReconciliationRunId;
  readonly expectedVersion: number;
  readonly targetStatus: VehicleStockReconStatus;
  readonly reason: string | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorRole: VehicleStockReconActorRole;
  readonly requestedAtUtc: string;
}

export interface VehicleStockAuthorityAvailability {
  readonly identityAuthority: AdapterAvailabilityState;
  readonly vehicleRegistryAuthority: AdapterAvailabilityState;
  readonly catalogueAuthority: AdapterAvailabilityState;
  readonly stockLedgerAuthority: AdapterAvailabilityState;
  readonly batchRegistryAuthority: AdapterAvailabilityState;
  readonly reservationAuthority: AdapterAvailabilityState;
  readonly warehouseAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
}

export interface VehicleStockIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operationId: VehicleStockOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
}
