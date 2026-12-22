/**
 * Canonical Demand-Aware Van Load Planning Contracts & Cross-Domain
 * Consistency Validators for DISTROVA Phase 2 (P3.7.2-C2).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Reuses P3.1–P3.6 and P3.7.2-A/B/C1 canonical authorities without duplication:
 * - `WarehouseAttributionRef`, `validateWarehouseAttributionRef` (`warehouse.ts`)
 * - `ProductId` (`catalogue.ts`)
 * - `UnitId`, `UnitDimension` (`catalogueTaxonomy.ts`)
 * - `BatchId`, `validateBatchIdentifierStrict`, `validateIsoDateOnly` (`batchInventory.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity` (`inventory.ts`)
 * - `ScaledQuantity`, `addQuantity`, `asScaledQuantity`, `subtractQuantity`,
 *   `serializeScaledQuantity` (`quantity.ts`)
 * - `OrderReferenceId` (`inventoryReservation.ts`)
 * - `TenantId`, `ActorId`, `PermissionCode` (`security.ts`)
 * - `DomainId` (`constants.ts`)
 * - `TransferId`, `TransferLineId`, `TransferAllocationId`, `TransferAggregate`,
 *   `TransferLifecycleStatus`, `isPreDispatchTransferStatus`, `CustodianRefId`
 *   (`transferContracts.ts`)
 * - `VehicleRefId`, `VehicleCustodyReference`, `CustodyChainSnapshot`,
 *   `CustodyStage`, `ResponsibleCustodian`, `validateVehicleCustodyReference`,
 *   `validateResponsibleCustodian` (`custodyContracts.ts`)
 * - `PlanningEvidenceId`, `PolicyId`, `EvidenceCondition`,
 *   `PlanningEvidenceRecord`, `PlanningEvaluationContext`,
 *   `PlanningPolicyDomain`, `PolicyResolutionStatus`, `PolicyReference`,
 *   `FreshnessPolicyRef`, `PlanningOutcome`, `PlanningBatchPositionRef`,
 *   `PendingTransferEvidenceRef`, `ReplenishmentPlanResponseDto`,
 *   `TransferPlanResponseDto`, `validatePlanningEvidenceRecord`,
 *   `validatePolicyReference`, `validatePlanningEvaluationContext`,
 *   `validatePlanningBatchPositionRef`, `validateReplenishmentPlanResponse`,
 *   `validateTransferPlanResponse` (`planningContracts.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P3.7.2-C2):
 * - Advisory van load planning contracts, capacity/demand/offline/return DTOs,
 *   and pure deterministic cross-domain consistency validators ONLY.
 * - NO vehicle loading/unloading, dispatch manifests, stock allocation,
 *   reservation creation/subtraction, availability calculation, unit conversion
 *   engine, FEFO execution, delivery execution, custody mutation, offline sync
 *   execution, GPS/routing/fleet optimization, DB schemas, API routes, UI, or
 *   stock ledger posting (`WAREHOUSE_POSTING_DISABLED` remains intact).
 * - NEVER calls `Date.now()` or relies on implicit system time.
 * - Van load plan ≠ Reservation ≠ Approved allocation ≠ Dispatch manifest ≠
 *   Physical vehicle custody ≠ Delivery confirmation ≠ Stock movement.
 * - Client-supplied tenant/order/evidence IDs and device timestamps are NEVER
 *   trusted authorization or freshness evidence.
 */

import {
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import { UnitDimension, type UnitId } from './catalogueTaxonomy.ts';
import { DomainId } from './constants.ts';
import {
  CustodyStage,
  validateResponsibleCustodian,
  validateVehicleCustodyReference,
  type CustodyChainSnapshot,
  type ResponsibleCustodian,
  type VehicleCustodyReference,
  type VehicleRefId,
} from './custodyContracts.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import type { OrderReferenceId } from './inventoryReservation.ts';
import {
  EvidenceCondition,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  validateFreshnessPolicyRef,
  validatePlanningBatchPositionRef,
  validatePlanningEvaluationContext,
  validatePlanningEvidenceRecord,
  validatePolicyReference,
  validateReplenishmentPlanResponse,
  validateTransferPlanResponse,
  type FreshnessPolicyRef,
  type PendingTransferEvidenceRef,
  type PlanningBatchPositionRef,
  type PlanningEvaluationContext,
  type PlanningEvidenceId,
  type PlanningEvidenceRecord,
  type PolicyId,
  type PolicyReference,
  type ReplenishmentPlanResponseDto,
  type TransferPlanResponseDto,
} from './planningContracts.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from './quantity.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import {
  isPreDispatchTransferStatus,
  type TransferAggregate,
  type TransferAllocationId,
  type TransferId,
  type TransferLineId,
} from './transferContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Branded Identifiers (New Van-Load Concepts Only; Reuses OrderReferenceId etc.)
// ---------------------------------------------------------------------------

declare const vanLoadPlanIdBrand: unique symbol;
declare const vanLoadLineIdBrand: unique symbol;
declare const orderLineRefIdBrand: unique symbol;
declare const deliveryRefIdBrand: unique symbol;
declare const driverAssignmentRefIdBrand: unique symbol;
declare const capacitySpecIdBrand: unique symbol;
declare const offlinePlanClientIdBrand: unique symbol;
declare const vanLoadEvidenceIdBrand: unique symbol;
declare const vanLoadPolicyIdBrand: unique symbol;

export type VanLoadPlanId = string & { readonly [vanLoadPlanIdBrand]: true };
export type VanLoadLineId = string & { readonly [vanLoadLineIdBrand]: true };
export type OrderLineRefId = string & { readonly [orderLineRefIdBrand]: true };
export type DeliveryRefId = string & { readonly [deliveryRefIdBrand]: true };
export type DriverAssignmentRefId = string & { readonly [driverAssignmentRefIdBrand]: true };
export type CapacitySpecId = string & { readonly [capacitySpecIdBrand]: true };
export type OfflinePlanClientId = string & { readonly [offlinePlanClientIdBrand]: true };
export type VanLoadEvidenceId = string & { readonly [vanLoadEvidenceIdBrand]: true };
export type VanLoadPolicyId = string & { readonly [vanLoadPolicyIdBrand]: true };

export function asVanLoadPlanId(value: string): VanLoadPlanId {
  return value as VanLoadPlanId;
}

export function asVanLoadLineId(value: string): VanLoadLineId {
  return value as VanLoadLineId;
}

export function asOrderLineRefId(value: string): OrderLineRefId {
  return value as OrderLineRefId;
}

export function asDeliveryRefId(value: string): DeliveryRefId {
  return value as DeliveryRefId;
}

export function asDriverAssignmentRefId(value: string): DriverAssignmentRefId {
  return value as DriverAssignmentRefId;
}

export function asCapacitySpecId(value: string): CapacitySpecId {
  return value as CapacitySpecId;
}

export function asOfflinePlanClientId(value: string): OfflinePlanClientId {
  return value as OfflinePlanClientId;
}

export function asVanLoadEvidenceId(value: string): VanLoadEvidenceId {
  return value as VanLoadEvidenceId;
}

export function asVanLoadPolicyId(value: string): VanLoadPolicyId {
  return value as VanLoadPolicyId;
}

// ---------------------------------------------------------------------------
// Provisional RBAC Permissions (Advisory Only — No Enforcement Here)
// ---------------------------------------------------------------------------

export const VAN_LOAD_PERMISSIONS = {
  READ_VAN_LOAD_PLAN: `${DomainId.OperationalIntelligence}:van_load_plan:read` as PermissionCode,
  EVALUATE_VAN_LOAD_PLAN: `${DomainId.OperationalIntelligence}:van_load_plan:evaluate` as PermissionCode,
} as const;

// ---------------------------------------------------------------------------
// Unresolved Van Load Policy Register (No Defaults Invented)
// ---------------------------------------------------------------------------

export const UNRESOLVED_VAN_LOAD_POLICY_DECISIONS = Object.freeze([
  'vehicle_capacity_tolerances',
  'vehicle_restriction_rules',
  'partial_order_load_priority',
  'driver_assignment_validity_rules',
  'offline_plan_max_age_thresholds',
  'return_verification_workflow',
  'route_cutoff_and_timezone_policy',
] as const);

export type UnresolvedVanLoadPolicyDecision =
  (typeof UNRESOLVED_VAN_LOAD_POLICY_DECISIONS)[number];

// ---------------------------------------------------------------------------
// Stable Reason Codes & Validation Envelopes (Reuses C1 PlanningOutcome)
// ---------------------------------------------------------------------------

export enum VanLoadErrorCode {
  ValidationError = 'VAN_LOAD_VALIDATION_ERROR',
  UnknownField = 'VAN_LOAD_UNKNOWN_FIELD',
  TenantMismatch = 'VAN_LOAD_TENANT_MISMATCH',
  WarehouseMismatch = 'VAN_LOAD_WAREHOUSE_MISMATCH',
  InvalidTimestamp = 'VAN_LOAD_INVALID_TIMESTAMP',
  QuantityInvalid = 'VAN_LOAD_QUANTITY_INVALID',
  QuantityOverflow = 'VAN_LOAD_QUANTITY_OVERFLOW',
  AuthorityViolation = 'VAN_LOAD_AUTHORITY_VIOLATION',
  OutcomeInconsistency = 'VAN_LOAD_OUTCOME_INCONSISTENCY',

  // Vehicle & Driver Assignment
  VehicleInvalid = 'VAN_LOAD_VEHICLE_INVALID',
  VehicleIdentityConfusion = 'VAN_LOAD_VEHICLE_IDENTITY_CONFUSION',
  VehicleUnavailable = 'VAN_LOAD_VEHICLE_UNAVAILABLE',
  DriverAssignmentInvalid = 'VAN_LOAD_DRIVER_ASSIGNMENT_INVALID',
  DriverAssignmentInactive = 'VAN_LOAD_DRIVER_ASSIGNMENT_INACTIVE',
  DriverCustodyConfusion = 'VAN_LOAD_DRIVER_CUSTODY_CONFUSION',

  // Capacity
  CapacityDimensionMismatch = 'VAN_LOAD_CAPACITY_DIMENSION_MISMATCH',
  CapacityUnitMismatch = 'VAN_LOAD_CAPACITY_UNIT_MISMATCH',
  CapacityLimitMissing = 'VAN_LOAD_CAPACITY_LIMIT_MISSING',
  CapacityMeasurementMissing = 'VAN_LOAD_CAPACITY_MEASUREMENT_MISSING',
  CapacityExceeded = 'VAN_LOAD_CAPACITY_EXCEEDED',
  CapacityRestrictionViolated = 'VAN_LOAD_CAPACITY_RESTRICTION_VIOLATED',

  // Demand & Order Coverage
  OrderDemandInvalid = 'VAN_LOAD_ORDER_DEMAND_INVALID',
  OrderIneligible = 'VAN_LOAD_ORDER_INELIGIBLE',
  DuplicateOrderLine = 'VAN_LOAD_DUPLICATE_ORDER_LINE',
  DuplicateLoadLine = 'VAN_LOAD_DUPLICATE_LOAD_LINE',
  DemandQuantityMismatch = 'VAN_LOAD_DEMAND_QUANTITY_MISMATCH',
  DemandExceeded = 'VAN_LOAD_DEMAND_EXCEEDED',
  StaleEvidence = 'VAN_LOAD_STALE_EVIDENCE',
  MissingEvidence = 'VAN_LOAD_MISSING_EVIDENCE',
  ConflictingEvidence = 'VAN_LOAD_CONFLICTING_EVIDENCE',
  PolicyPending = 'VAN_LOAD_POLICY_PENDING',

  // Batch / Stock / Transfer / Custody Cross-Domain
  BatchIdentityMismatch = 'VAN_LOAD_BATCH_IDENTITY_MISMATCH',
  DoubleCountingDetected = 'VAN_LOAD_DOUBLE_COUNTING_DETECTED',
  TransferIntegrationMismatch = 'VAN_LOAD_TRANSFER_INTEGRATION_MISMATCH',
  CustodyMismatch = 'VAN_LOAD_CUSTODY_MISMATCH',

  // Offline Context
  OfflineRevalidationRequired = 'VAN_LOAD_OFFLINE_REVALIDATION_REQUIRED',
  OfflineConflictMissing = 'VAN_LOAD_OFFLINE_CONFLICT_MISSING',

  // Delivery & Returns
  DeliveryReconciliationInvalid = 'VAN_LOAD_DELIVERY_RECONCILIATION_INVALID',
  UnverifiedReturnBlocked = 'VAN_LOAD_UNVERIFIED_RETURN_BLOCKED',
  ReturnStatusConfusion = 'VAN_LOAD_RETURN_STATUS_CONFUSION',
}

export class VanLoadError extends Error {
  readonly code: VanLoadErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: VanLoadErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'VanLoadError';
    this.code = code;
    this.details = details;
  }
}

export interface VanLoadValidationFailure {
  readonly valid: false;
  readonly code: VanLoadErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type VanLoadValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | VanLoadValidationFailure;

export interface VanLoadReasonEntry {
  readonly code: VanLoadErrorCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly message: string;
  readonly evidenceIds: readonly string[];
  readonly policyId: string | null;
}

// ---------------------------------------------------------------------------
// A. Van-Load Evidence & Policy Reference (Composes C1 Without Altering C1)
// ---------------------------------------------------------------------------

export type VanLoadEvidenceSourceType =
  | 'order_demand_snapshot'
  | 'vehicle_status_snapshot'
  | 'driver_assignment_snapshot'
  | 'capacity_spec_snapshot'
  | 'delivery_status_snapshot'
  | 'return_verification_snapshot';

export interface VanLoadDomainEvidenceRef {
  readonly evidenceId: VanLoadEvidenceId;
  readonly sourceType: VanLoadEvidenceSourceType;
  readonly sourceEntityRef: string;
  readonly sourceRevision: string | null;
  readonly revisionStatus: 'KNOWN' | 'UNKNOWN';
  readonly observedAt: string | null;
  readonly evaluatedAt: string;
  readonly completeness: EvidenceCondition;
  readonly freshness: EvidenceCondition;
  readonly freshnessPolicyRef: FreshnessPolicyRef | null;
  readonly schemaVersion: string;
  readonly conflictsWithEvidenceIds: readonly string[];
  readonly underlyingRecordQueried: false;
  readonly independentlyVerified: false;
}

export type VanLoadPolicyDomain =
  | 'vehicle_capacity_policy'
  | 'vehicle_restriction_policy'
  | 'driver_assignment_policy'
  | 'partial_load_policy'
  | 'offline_plan_policy'
  | 'return_verification_policy';

export interface VanLoadPolicyRef {
  readonly policyId: VanLoadPolicyId;
  readonly policyDomain: VanLoadPolicyDomain;
  readonly version: string | null;
  readonly status: PolicyResolutionStatus;
  readonly compatibilityTag: string | null;
  readonly ownerApprovalRef: string | null;
  readonly unresolvedReason: string | null;
}

// ---------------------------------------------------------------------------
// B. Vehicle Reference & Driver Assignment (Strictly Distinct From Custody)
// ---------------------------------------------------------------------------

export type VehicleOperationalStatus = 'active' | 'maintenance' | 'inactive' | 'unknown';

export interface VehicleReference {
  /** Reuses P3.7.2-B `VehicleCustodyReference` (vehicle ≠ driver ≠ custodian). */
  readonly vehicleRef: VehicleCustodyReference;
  readonly vehicleType: string;
  readonly vehicleCategory: string;
  readonly operationalStatus: VehicleOperationalStatus;
  readonly operationalStatusEvidence: VanLoadDomainEvidenceRef;
  readonly capacitySpecId: CapacitySpecId;
  readonly capacityPolicyRef: VanLoadPolicyRef;
}

export type DriverAssignmentStatus = 'assigned' | 'pending' | 'expired' | 'revoked' | 'unknown';

export interface DriverAssignmentReference {
  readonly assignmentRefId: DriverAssignmentRefId;
  readonly tenantId: TenantId;
  readonly driverActorId: ActorId;
  readonly vehicleRefId: VehicleRefId;
  readonly assignmentStatus: DriverAssignmentStatus;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
  readonly assignmentEvidence: VanLoadDomainEvidenceRef;
  /** Separate P3.7.2-B responsible custodian reference (validated independently). */
  readonly custodianRef: ResponsibleCustodian;
  /** Driver assignment NEVER establishes physical receipt or vehicle custody. */
  readonly establishesPhysicalCustody: false;
}

// ---------------------------------------------------------------------------
// C. Vehicle Capacity Contracts (Normalized Units Only — Zero Unit Conversion)
// ---------------------------------------------------------------------------

export type CapacityDimension =
  | 'gross_weight'
  | 'cargo_volume'
  | 'pallet_positions'
  | 'custom_limit';

export const CAPACITY_DIMENSION_TO_UNIT_DIMENSION: Readonly<
  Record<CapacityDimension, readonly UnitDimension[]>
> = Object.freeze({
  gross_weight: Object.freeze([UnitDimension.Mass] as const),
  cargo_volume: Object.freeze([UnitDimension.Volume] as const),
  pallet_positions: Object.freeze([UnitDimension.Count] as const),
  custom_limit: Object.freeze([
    UnitDimension.Count,
    UnitDimension.Mass,
    UnitDimension.Volume,
    UnitDimension.Length,
    UnitDimension.Area,
  ] as const),
});

export interface NormalizedCapacityMeasurement {
  readonly dimension: CapacityDimension;
  readonly unitId: UnitId;
  readonly unitCode: string;
  readonly unitDimension: UnitDimension;
  /**
   * Scaled-integer BigInt string (`QUANTITY_SCALE = 1000`) in the already-
   * normalized unit, or explicit `null` when unknown (NEVER coerced to `'0'`).
   */
  readonly value: string | null;
  readonly isNormalized: true;
  readonly measurementSourceRef: string | null;
}

export interface CapacityDimensionLimit {
  readonly dimension: CapacityDimension;
  readonly unitId: UnitId;
  readonly unitCode: string;
  readonly unitDimension: UnitDimension;
  /** Scaled-integer BigInt string or explicit `null` when missing/unknown. */
  readonly maxLimit: string | null;
  readonly limitStatus: 'VERIFIED' | 'MISSING' | 'UNKNOWN';
}

export interface CapacityRestriction {
  readonly restrictionCode: string;
  readonly description: string;
  readonly blocking: boolean;
  readonly satisfied: boolean;
}

export interface VehicleCapacitySpec {
  readonly capacitySpecId: CapacitySpecId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly policyRef: VanLoadPolicyRef;
  readonly limits: readonly CapacityDimensionLimit[];
  readonly restrictions: readonly CapacityRestriction[];
  readonly specEvidence: VanLoadDomainEvidenceRef;
}

export interface CapacityUtilizationSummary {
  readonly dimension: CapacityDimension;
  readonly unitId: UnitId;
  readonly unitCode: string;
  readonly unitDimension: UnitDimension;
  readonly totalLoadValue: string | null;
  readonly maxLimit: string | null;
  readonly remainingCapacity: string | null;
  readonly exceeded: boolean | null;
  readonly status: 'WITHIN_LIMIT' | 'EXCEEDED' | 'MISSING_LIMIT' | 'MISSING_MEASUREMENT';
}

// ---------------------------------------------------------------------------
// D. Demand & Order Coverage Reconciliation (Reuses OrderReferenceId)
// ---------------------------------------------------------------------------

export type OrderDemandStatus = 'active' | 'cancelled' | 'fulfilled' | 'ineligible';

export interface OrderDemandLineRef {
  readonly orderId: OrderReferenceId;
  readonly orderLineId: OrderLineRefId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly orderStatus: OrderDemandStatus;
  /** Strictly positive scaled-integer BigInt string (`QUANTITY_SCALE = 1000`). */
  readonly requestedQty: string;
  readonly requiredDeliveryDate: string | null;
  readonly demandEvidence: VanLoadDomainEvidenceRef;
  readonly clientOrderTrusted: false;
}

export interface OrderCoverageLineSummary {
  readonly orderId: OrderReferenceId;
  readonly orderLineId: OrderLineRefId;
  readonly productId: ProductId;
  readonly requestedQty: string;
  readonly proposedLoadQty: string;
  readonly eligibleQty: string;
  readonly blockedQty: string;
  readonly remainingUnfulfilledQty: string;
  readonly isPartialLoad: boolean;
}

// ---------------------------------------------------------------------------
// E. Load Proposal Lines (Traceable to C1 / A / B / P3.4 / P3.5 / P3.6)
// ---------------------------------------------------------------------------

export interface C1PlanReferenceLink {
  readonly planKind: 'replenishment' | 'transfer';
  readonly planId: string;
  readonly outcome: PlanningOutcome;
}

export interface TransferProposalLink {
  readonly transferId: TransferId;
  readonly transferLineId: TransferLineId;
  readonly transferAllocationId: TransferAllocationId | null;
}

export interface BatchLoadProposalLine {
  readonly loadLineId: VanLoadLineId;
  readonly orderId: OrderReferenceId;
  readonly orderLineId: OrderLineRefId;
  readonly position: PlanningBatchPositionRef;
  /** Non-negative scaled-integer BigInt string (`QUANTITY_SCALE = 1000`). */
  readonly proposedLoadQty: string;
  readonly eligibleQty: string;
  readonly blockedQty: string;
  /** Evidence references — C2 never computes stock availability or FEFO. */
  readonly availabilityEvidenceRef: PlanningEvidenceId;
  readonly reservationEvidenceRef: PlanningEvidenceId | null;
  readonly pendingTransferEvidenceRef: PlanningEvidenceId | null;
  readonly c1PlanRef: C1PlanReferenceLink | null;
  readonly transferRef: TransferProposalLink | null;
  readonly capacityMeasurements: readonly NormalizedCapacityMeasurement[];
  /** Explicit non-authority / non-mutation flags. */
  readonly isReservation: false;
  readonly isApprovedAllocation: false;
  readonly isDispatchAuthorized: false;
  readonly establishesVehicleCustody: false;
  readonly mutatesTransferState: false;
  readonly mutatesCustodyState: false;
}

// ---------------------------------------------------------------------------
// F. Offline Planning & Stale Evidence Context (No Sync Execution)
// ---------------------------------------------------------------------------

export interface SourceEvidenceRevisionRef {
  readonly evidenceId: string;
  readonly sourceRevision: string | null;
  readonly revisionStatus: 'KNOWN' | 'UNKNOWN';
}

export interface OfflinePlanningContext {
  readonly isOfflineProposal: boolean;
  readonly clientPlanId: OfflinePlanClientId;
  /** Client-generated plan ID is NEVER authoritative server idempotency. */
  readonly idempotencyEnforced: false;
  readonly sourceEvidenceRevisions: readonly SourceEvidenceRevisionRef[];
  /** Explicit ISO-8601 server/reference evaluation timestamp. */
  readonly originalEvaluatedAt: string;
  /** Device-reported timestamp — explicitly untrusted for freshness/ordering. */
  readonly clientPlannedAt: string | null;
  readonly clientTimestampTrusted: false;
  readonly freshness: EvidenceCondition;
  readonly revalidationRequired: boolean;
  readonly conflictRefs: readonly string[];
}

// ---------------------------------------------------------------------------
// G. Delivery, Returns & Remaining-Stock Reconciliation (No Execution)
// ---------------------------------------------------------------------------

export type DeliveryReconciliationStatus =
  | 'planned'
  | 'dispatched'
  | 'partially_delivered'
  | 'delivered'
  | 'failed'
  | 'returned_pending_verification'
  | 'returned_verified';

export interface DeliveryAndReturnReconciliationRef {
  readonly deliveryRefId: DeliveryRefId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly orderId: OrderReferenceId;
  readonly orderLineId: OrderLineRefId;
  readonly position: PlanningBatchPositionRef;
  readonly plannedLoadQty: string;
  readonly deliveredQty: string;
  readonly undeliveredQty: string;
  readonly pendingReturnQty: string;
  readonly verifiedReturnedQty: string;
  readonly deliveryStatus: DeliveryReconciliationStatus;
  readonly deliveryStatusEvidence: VanLoadDomainEvidenceRef;
  readonly returnVerificationEvidenceRef: string | null;
  /** Order/delivery status NEVER infers closing stock or proves physical return. */
  readonly closingStockInferredFromOrderStatus: false;
  readonly deliveryStatusProvesPhysicalReturn: false;
}

// ---------------------------------------------------------------------------
// H. Van Load Plan Request & Response DTOs (Advisory Proposal Only)
// ---------------------------------------------------------------------------

export interface VanLoadPolicyBundle {
  readonly vehicleCapacity: VanLoadPolicyRef;
  readonly vehicleRestriction: VanLoadPolicyRef;
  readonly driverAssignment: VanLoadPolicyRef;
  readonly partialLoad: VanLoadPolicyRef;
  readonly offlinePlan: VanLoadPolicyRef;
  readonly returnVerification: VanLoadPolicyRef;
  readonly batchEligibility: PolicyReference;
}

export interface VanLoadPlanRequestDto {
  readonly planId: VanLoadPlanId;
  readonly context: PlanningEvaluationContext;
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly vehicle: VehicleReference;
  readonly driverAssignment: DriverAssignmentReference;
  readonly capacitySpec: VehicleCapacitySpec;
  readonly orderDemandLines: readonly OrderDemandLineRef[];
  readonly proposedLines: readonly BatchLoadProposalLine[];
  readonly availabilityEvidence: PlanningEvidenceRecord;
  readonly reservationEvidence: PlanningEvidenceRecord;
  readonly pendingTransfers: readonly PendingTransferEvidenceRef[];
  readonly pendingTransferEvidence: PlanningEvidenceRecord;
  readonly offlineContext: OfflinePlanningContext | null;
  readonly policies: VanLoadPolicyBundle;
}

export interface VanLoadPlanResponseDto {
  readonly planId: VanLoadPlanId;
  readonly context: PlanningEvaluationContext;
  /** Reuses C1 `PlanningOutcome` verbatim. */
  readonly outcome: PlanningOutcome;
  readonly sourceWarehouse: WarehouseAttributionRef;
  readonly vehicle: VehicleReference;
  readonly driverAssignment: DriverAssignmentReference;
  readonly proposedLines: readonly BatchLoadProposalLine[];
  readonly orderCoverage: readonly OrderCoverageLineSummary[];
  readonly capacityUtilization: readonly CapacityUtilizationSummary[];
  readonly offlineContext: OfflinePlanningContext | null;
  readonly deliveryReconciliations: readonly DeliveryAndReturnReconciliationRef[];
  readonly evidenceSummary: {
    readonly completeness: EvidenceCondition;
    readonly freshness: EvidenceCondition;
  };
  readonly reasons: readonly VanLoadReasonEntry[];
  readonly requiresHumanReview: true;
  /** Non-authority / non-execution guarantees. */
  readonly isReservation: false;
  readonly isApprovedAllocation: false;
  readonly isDispatchManifest: false;
  readonly isDispatchAuthorized: false;
  readonly establishesVehicleCustody: false;
  readonly isInventoryPosted: false;
  readonly mutatesTransferState: false;
  readonly mutatesCustodyState: false;
}

// ---------------------------------------------------------------------------
// I. Cross-Domain Consistency Input & Report
// ---------------------------------------------------------------------------

export interface VanLoadCrossDomainInput {
  readonly plan: VanLoadPlanResponseDto;
  readonly orderDemandLines: readonly OrderDemandLineRef[];
  readonly capacitySpec: VehicleCapacitySpec;
  readonly availabilityEvidence: PlanningEvidenceRecord;
  readonly reservationEvidence: PlanningEvidenceRecord;
  readonly pendingTransfers: readonly PendingTransferEvidenceRef[];
  readonly pendingTransferEvidence: PlanningEvidenceRecord;
  readonly transferPlans?: readonly TransferPlanResponseDto[];
  readonly replenishmentPlans?: readonly ReplenishmentPlanResponseDto[];
  readonly transfers?: readonly TransferAggregate[];
  readonly custodySnapshots?: readonly CustodyChainSnapshot[];
  /** Optional C2-side BatchEligibility policy reference for cross-module version checks vs C1 (D-03). */
  readonly batchEligibilityPolicy?: PolicyReference;
}

export type VanLoadCrossDomainRelation =
  | 'order_demand_and_load'
  | 'stock_availability_and_batch_evidence'
  | 'vehicle_capacity_and_load'
  | 'vehicle_and_custody'
  | 'transfer_and_replenishment_integration'
  | 'delivery_and_returns';

export interface VanLoadCrossDomainViolation {
  readonly relation: VanLoadCrossDomainRelation;
  readonly code: VanLoadErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface VanLoadCrossDomainReport {
  readonly valid: boolean;
  readonly violations: readonly VanLoadCrossDomainViolation[];
}

// ---------------------------------------------------------------------------
// Internal Strict Helpers (Zero Date.now(), Zero Floating-Point Math)
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const STRICT_PRINTABLE_ASCII_NO_EDGE_WS = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const MAX_CODE_LENGTH = 64;
const MAX_TEXT_LENGTH = 500;

const VALID_EVIDENCE_CONDITIONS = new Set<string>(Object.values(EvidenceCondition));
const VALID_VAN_LOAD_SOURCE_TYPES = new Set<string>([
  'order_demand_snapshot',
  'vehicle_status_snapshot',
  'driver_assignment_snapshot',
  'capacity_spec_snapshot',
  'delivery_status_snapshot',
  'return_verification_snapshot',
]);
const VALID_VAN_LOAD_POLICY_DOMAINS = new Set<string>([
  'vehicle_capacity_policy',
  'vehicle_restriction_policy',
  'driver_assignment_policy',
  'partial_load_policy',
  'offline_plan_policy',
  'return_verification_policy',
]);
const VALID_POLICY_STATUSES = new Set<string>(Object.values(PolicyResolutionStatus));
const VALID_OUTCOMES = new Set<string>(Object.values(PlanningOutcome));
const VALID_CAPACITY_DIMENSIONS = new Set<string>([
  'gross_weight',
  'cargo_volume',
  'pallet_positions',
  'custom_limit',
]);
const VALID_UNIT_DIMENSIONS = new Set<string>(Object.values(UnitDimension));
const VALID_VEHICLE_STATUSES = new Set<string>(['active', 'maintenance', 'inactive', 'unknown']);
const VALID_DRIVER_STATUSES = new Set<string>(['assigned', 'pending', 'expired', 'revoked', 'unknown']);
const VALID_ORDER_STATUSES = new Set<string>(['active', 'cancelled', 'fulfilled', 'ineligible']);
const VALID_DELIVERY_STATUSES = new Set<string>([
  'planned',
  'dispatched',
  'partially_delivered',
  'delivered',
  'failed',
  'returned_pending_verification',
  'returned_verified',
]);
const VALID_SEVERITIES = new Set<string>(['blocking', 'warning', 'info']);
const VALID_ERROR_CODES = new Set<string>(Object.values(VanLoadErrorCode));

const ALLOWED_VAN_LOAD_POLICY_KEYS = new Set([
  'policyId',
  'policyDomain',
  'version',
  'status',
  'compatibilityTag',
  'ownerApprovalRef',
  'unresolvedReason',
]);
const ALLOWED_VAN_LOAD_EVIDENCE_KEYS = new Set([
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
  'schemaVersion',
  'conflictsWithEvidenceIds',
  'underlyingRecordQueried',
  'independentlyVerified',
]);
const ALLOWED_VEHICLE_KEYS = new Set([
  'vehicleRef',
  'vehicleType',
  'vehicleCategory',
  'operationalStatus',
  'operationalStatusEvidence',
  'capacitySpecId',
  'capacityPolicyRef',
]);
const ALLOWED_DRIVER_KEYS = new Set([
  'assignmentRefId',
  'tenantId',
  'driverActorId',
  'vehicleRefId',
  'assignmentStatus',
  'validFrom',
  'validUntil',
  'assignmentEvidence',
  'custodianRef',
  'establishesPhysicalCustody',
]);
const ALLOWED_CAPACITY_MEASUREMENT_KEYS = new Set([
  'dimension',
  'unitId',
  'unitCode',
  'unitDimension',
  'value',
  'isNormalized',
  'measurementSourceRef',
]);
const ALLOWED_CAPACITY_LIMIT_KEYS = new Set([
  'dimension',
  'unitId',
  'unitCode',
  'unitDimension',
  'maxLimit',
  'limitStatus',
]);
const ALLOWED_CAPACITY_RESTRICTION_KEYS = new Set([
  'restrictionCode',
  'description',
  'blocking',
  'satisfied',
]);
const ALLOWED_CAPACITY_SPEC_KEYS = new Set([
  'capacitySpecId',
  'tenantId',
  'vehicleRefId',
  'policyRef',
  'limits',
  'restrictions',
  'specEvidence',
]);
const ALLOWED_ORDER_LINE_KEYS = new Set([
  'orderId',
  'orderLineId',
  'tenantId',
  'productId',
  'baseUnitId',
  'orderStatus',
  'requestedQty',
  'requiredDeliveryDate',
  'demandEvidence',
  'clientOrderTrusted',
]);
const ALLOWED_COVERAGE_KEYS = new Set([
  'orderId',
  'orderLineId',
  'productId',
  'requestedQty',
  'proposedLoadQty',
  'eligibleQty',
  'blockedQty',
  'remainingUnfulfilledQty',
  'isPartialLoad',
]);
const ALLOWED_LOAD_LINE_KEYS = new Set([
  'loadLineId',
  'orderId',
  'orderLineId',
  'position',
  'proposedLoadQty',
  'eligibleQty',
  'blockedQty',
  'availabilityEvidenceRef',
  'reservationEvidenceRef',
  'pendingTransferEvidenceRef',
  'c1PlanRef',
  'transferRef',
  'capacityMeasurements',
  'isReservation',
  'isApprovedAllocation',
  'isDispatchAuthorized',
  'establishesVehicleCustody',
  'mutatesTransferState',
  'mutatesCustodyState',
]);
const ALLOWED_OFFLINE_KEYS = new Set([
  'isOfflineProposal',
  'clientPlanId',
  'idempotencyEnforced',
  'sourceEvidenceRevisions',
  'originalEvaluatedAt',
  'clientPlannedAt',
  'clientTimestampTrusted',
  'freshness',
  'revalidationRequired',
  'conflictRefs',
]);
const ALLOWED_DELIVERY_KEYS = new Set([
  'deliveryRefId',
  'tenantId',
  'vehicleRefId',
  'orderId',
  'orderLineId',
  'position',
  'plannedLoadQty',
  'deliveredQty',
  'undeliveredQty',
  'pendingReturnQty',
  'verifiedReturnedQty',
  'deliveryStatus',
  'deliveryStatusEvidence',
  'returnVerificationEvidenceRef',
  'closingStockInferredFromOrderStatus',
  'deliveryStatusProvesPhysicalReturn',
]);
const ALLOWED_VAN_LOAD_REQ_KEYS = new Set([
  'planId',
  'context',
  'sourceWarehouse',
  'vehicle',
  'driverAssignment',
  'capacitySpec',
  'orderDemandLines',
  'proposedLines',
  'availabilityEvidence',
  'reservationEvidence',
  'pendingTransfers',
  'pendingTransferEvidence',
  'offlineContext',
  'policies',
]);
const ALLOWED_VAN_LOAD_RES_KEYS = new Set([
  'planId',
  'context',
  'outcome',
  'sourceWarehouse',
  'vehicle',
  'driverAssignment',
  'proposedLines',
  'orderCoverage',
  'capacityUtilization',
  'offlineContext',
  'deliveryReconciliations',
  'evidenceSummary',
  'reasons',
  'requiresHumanReview',
  'isReservation',
  'isApprovedAllocation',
  'isDispatchManifest',
  'isDispatchAuthorized',
  'establishesVehicleCustody',
  'isInventoryPosted',
  'mutatesTransferState',
  'mutatesCustodyState',
]);

function fail(
  code: VanLoadErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): VanLoadValidationFailure {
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
): VanLoadValidationFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        VanLoadErrorCode.UnknownField,
        `Unexpected field "${key}" in ${context}.`,
        { field: key, context },
      );
    }
  }
  return null;
}

function validateStrictId(raw: unknown, fieldName: string): VanLoadValidationResult<string> {
  const res = validateBatchIdentifierStrict(raw, fieldName);
  if (!res.valid) {
    return fail(VanLoadErrorCode.ValidationError, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function validateCode(raw: unknown, fieldName: string): VanLoadValidationResult<string> {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_CODE_LENGTH ||
    !STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)
  ) {
    return fail(
      VanLoadErrorCode.ValidationError,
      `${fieldName} must be 1–${MAX_CODE_LENGTH} printable ASCII characters without edge whitespace.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateText(raw: unknown, fieldName: string): VanLoadValidationResult<string> {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw !== raw.trim() ||
    CONTROL_CHAR_PATTERN.test(raw) ||
    raw.length > MAX_TEXT_LENGTH
  ) {
    return fail(
      VanLoadErrorCode.ValidationError,
      `${fieldName} must be a non-empty string (<= ${MAX_TEXT_LENGTH} chars, no control chars or edge whitespace).`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateTimestamp(raw: unknown, fieldName: string): VanLoadValidationResult<string> {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw) || Number.isNaN(Date.parse(raw))) {
    return fail(
      VanLoadErrorCode.InvalidTimestamp,
      `${fieldName} must be a valid ISO-8601 timestamp with explicit timezone offset or Z.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateNonNegativeQty(
  raw: unknown,
  fieldName: string,
): VanLoadValidationResult<ScaledQuantity> {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName });
  if (!res.valid) {
    return fail(
      res.code === 'QUANTITY_OVERFLOW'
        ? VanLoadErrorCode.QuantityOverflow
        : VanLoadErrorCode.QuantityInvalid,
      res.message,
      { field: fieldName },
    );
  }
  return { valid: true, value: res.value };
}

function validatePositiveQty(
  raw: unknown,
  fieldName: string,
): VanLoadValidationResult<ScaledQuantity> {
  const res = validateNonNegativeQty(raw, fieldName);
  if (!res.valid) return res;
  if (res.value <= 0n) {
    return fail(
      VanLoadErrorCode.QuantityInvalid,
      `${fieldName} must be strictly positive (> 0).`,
      { field: fieldName },
    );
  }
  return res;
}

function checkedAdd(
  a: ScaledQuantity,
  b: ScaledQuantity,
  context: string,
): VanLoadValidationResult<ScaledQuantity> {
  const sum = addQuantity(a, b);
  if (sum > MAX_INVENTORY_SCALED_QUANTITY || sum < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      VanLoadErrorCode.QuantityOverflow,
      `${context} exceeds supported 64-bit scaled quantity range.`,
      { context },
    );
  }
  return { valid: true, value: sum };
}

function positionKey(pos: PlanningBatchPositionRef): string {
  return [
    pos.trackingMode,
    pos.productId as string,
    pos.baseUnitId as string,
    pos.batchId ? (pos.batchId as string) : '',
    pos.expiryDate ?? '',
  ].join('|');
}

function validateDimensionUnitCompatibility(
  dimension: CapacityDimension,
  unitDimension: UnitDimension,
  context: string,
): VanLoadValidationFailure | null {
  const allowed = CAPACITY_DIMENSION_TO_UNIT_DIMENSION[dimension];
  if (!allowed.includes(unitDimension)) {
    return fail(
      VanLoadErrorCode.CapacityDimensionMismatch,
      `${context}: unitDimension "${unitDimension}" is incompatible with capacity dimension "${dimension}".`,
    );
  }
  return null;
}

function validateVanLoadNonAuthorityFlags(
  obj: Record<string, unknown>,
  context: string,
): VanLoadValidationFailure | null {
  if (obj.requiresHumanReview !== true) {
    return fail(
      VanLoadErrorCode.AuthorityViolation,
      `${context}.requiresHumanReview must be explicitly true.`,
    );
  }
  if (
    obj.isReservation !== false ||
    obj.isApprovedAllocation !== false ||
    obj.isDispatchManifest !== false ||
    obj.isDispatchAuthorized !== false ||
    obj.establishesVehicleCustody !== false ||
    obj.isInventoryPosted !== false ||
    obj.mutatesTransferState !== false ||
    obj.mutatesCustodyState !== false
  ) {
    return fail(
      VanLoadErrorCode.AuthorityViolation,
      `${context} cannot imply reservation, approved allocation, dispatch manifest/authorization, vehicle custody, stock posting, or state mutation.`,
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Public Structural Validators: Policy & Evidence
// ---------------------------------------------------------------------------

export function validateVanLoadPolicyRef(
  raw: unknown,
  expectedDomain?: VanLoadPolicyDomain,
): VanLoadValidationResult<VanLoadPolicyRef> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.ValidationError, 'VanLoadPolicyRef must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_VAN_LOAD_POLICY_KEYS, 'VanLoadPolicyRef');
  if (unknownErr) return unknownErr;

  const idRes = validateStrictId(raw.policyId, 'policy.policyId');
  if (!idRes.valid) return idRes;
  if (typeof raw.policyDomain !== 'string' || !VALID_VAN_LOAD_POLICY_DOMAINS.has(raw.policyDomain)) {
    return fail(VanLoadErrorCode.ValidationError, 'Invalid van-load policyDomain.');
  }
  if (expectedDomain && raw.policyDomain !== expectedDomain) {
    return fail(
      VanLoadErrorCode.PolicyPending,
      `Expected policyDomain "${expectedDomain}", got "${raw.policyDomain}".`,
    );
  }
  if (typeof raw.status !== 'string' || !VALID_POLICY_STATUSES.has(raw.status)) {
    return fail(VanLoadErrorCode.ValidationError, 'Invalid policy resolution status.');
  }
  const status = raw.status as PolicyResolutionStatus;

  let version: string | null = null;
  if (raw.version !== null) {
    const verRes = validateCode(raw.version, 'policy.version');
    if (!verRes.valid) return verRes;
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
    if (version === null || ownerApprovalRef === null) {
      return fail(
        VanLoadErrorCode.PolicyPending,
        'POLICY_RESOLVED requires both non-null version and ownerApprovalRef.',
      );
    }
  } else if (status === PolicyResolutionStatus.Pending && unresolvedReason === null) {
    return fail(
      VanLoadErrorCode.PolicyPending,
      'POLICY_PENDING requires a non-null unresolvedReason.',
    );
  } else if (status === PolicyResolutionStatus.VersionMissing && version !== null) {
    return fail(
      VanLoadErrorCode.PolicyPending,
      'POLICY_VERSION_MISSING requires version to be null.',
    );
  } else if (
    status === PolicyResolutionStatus.Incompatible &&
    (compatibilityTag === null || unresolvedReason === null)
  ) {
    return fail(
      VanLoadErrorCode.PolicyPending,
      'POLICY_INCOMPATIBLE requires both compatibilityTag and unresolvedReason.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      policyId: asVanLoadPolicyId(idRes.value),
      policyDomain: raw.policyDomain as VanLoadPolicyDomain,
      version,
      status,
      compatibilityTag,
      ownerApprovalRef,
      unresolvedReason,
    }),
  };
}

export function validateVanLoadDomainEvidenceRef(
  raw: unknown,
  expectedEvaluatedAt?: string,
  allowedSourceTypes?: readonly VanLoadEvidenceSourceType[],
): VanLoadValidationResult<VanLoadDomainEvidenceRef> {
  if (!isPlainObject(raw)) {
    return fail(
      VanLoadErrorCode.MissingEvidence,
      'VanLoadDomainEvidenceRef must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_VAN_LOAD_EVIDENCE_KEYS, 'VanLoadDomainEvidenceRef');
  if (unknownErr) return unknownErr;

  if (raw.underlyingRecordQueried !== false || raw.independentlyVerified !== false) {
    return fail(
      VanLoadErrorCode.AuthorityViolation,
      'Evidence refs cannot claim underlyingRecordQueried: true or independentlyVerified: true.',
    );
  }

  const idRes = validateStrictId(raw.evidenceId, 'evidence.evidenceId');
  if (!idRes.valid) return fail(VanLoadErrorCode.MissingEvidence, idRes.message);

  if (typeof raw.sourceType !== 'string' || !VALID_VAN_LOAD_SOURCE_TYPES.has(raw.sourceType)) {
    return fail(
      VanLoadErrorCode.ValidationError,
      `Unsupported van-load evidence sourceType "${String(raw.sourceType)}".`,
    );
  }
  if (
    allowedSourceTypes &&
    !allowedSourceTypes.includes(raw.sourceType as VanLoadEvidenceSourceType)
  ) {
    return fail(
      VanLoadErrorCode.ValidationError,
      `Unexpected evidence sourceType "${raw.sourceType}".`,
    );
  }

  const srcEntityRes = validateStrictId(raw.sourceEntityRef, 'evidence.sourceEntityRef');
  if (!srcEntityRes.valid) return srcEntityRes;

  const evalAtRes = validateTimestamp(raw.evaluatedAt, 'evidence.evaluatedAt');
  if (!evalAtRes.valid) return evalAtRes;
  if (expectedEvaluatedAt && evalAtRes.value !== expectedEvaluatedAt) {
    return fail(
      VanLoadErrorCode.InvalidTimestamp,
      'Evidence evaluatedAt must match planning context evaluatedAt.',
    );
  }

  if (
    typeof raw.completeness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.completeness) ||
    typeof raw.freshness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.freshness)
  ) {
    return fail(VanLoadErrorCode.ValidationError, 'Invalid evidence completeness or freshness.');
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
    return fail(VanLoadErrorCode.ValidationError, 'revisionStatus must be "KNOWN" or "UNKNOWN".');
  }
  if (
    (sourceRevision === null && raw.revisionStatus !== 'UNKNOWN') ||
    (sourceRevision !== null && raw.revisionStatus !== 'KNOWN')
  ) {
    return fail(
      VanLoadErrorCode.ValidationError,
      'sourceRevision nullness must match revisionStatus.',
    );
  }

  let observedAt: string | null = null;
  if (raw.observedAt !== null) {
    const obsRes = validateTimestamp(raw.observedAt, 'evidence.observedAt');
    if (!obsRes.valid) return obsRes;
    observedAt = obsRes.value;
    if (Date.parse(observedAt) > Date.parse(evalAtRes.value)) {
      return fail(
        VanLoadErrorCode.InvalidTimestamp,
        'evidence.observedAt cannot be later than evaluatedAt.',
      );
    }
  } else if (completeness === EvidenceCondition.Verified || freshness === EvidenceCondition.Verified) {
    return fail(
      VanLoadErrorCode.InvalidTimestamp,
      'VERIFIED evidence requires a non-null observedAt timestamp.',
    );
  }

  let freshnessPolicyRef: FreshnessPolicyRef | null = null;
  if (raw.freshnessPolicyRef !== null) {
    const fpRes = validateFreshnessPolicyRef(raw.freshnessPolicyRef);
    if (!fpRes.valid) {
      return fail(VanLoadErrorCode.PolicyPending, fpRes.message);
    }
    freshnessPolicyRef = fpRes.value;
  }

  if (freshness === EvidenceCondition.Verified || freshness === EvidenceCondition.Stale) {
    if (freshnessPolicyRef === null) {
      return fail(
        VanLoadErrorCode.PolicyPending,
        `freshness "${freshness}" requires an explicit freshnessPolicyRef.`,
      );
    }
    if (freshness === EvidenceCondition.Verified) {
      if (
        freshnessPolicyRef.policyRef.status !== PolicyResolutionStatus.Resolved ||
        freshnessPolicyRef.maxAgeSeconds === null
      ) {
        return fail(
          VanLoadErrorCode.PolicyPending,
          'VERIFIED freshness requires a resolved freshness policy with explicit maxAgeSeconds.',
        );
      }
    }
    if (freshnessPolicyRef.maxAgeSeconds !== null && observedAt !== null) {
      const ageMs = Date.parse(evalAtRes.value) - Date.parse(observedAt);
      const maxAgeMs = freshnessPolicyRef.maxAgeSeconds * 1000;
      if (freshness === EvidenceCondition.Verified && ageMs > maxAgeMs) {
        return fail(
          VanLoadErrorCode.StaleEvidence,
          `Evidence age (${ageMs}ms) exceeds maxAgeMs (${maxAgeMs}ms).`,
        );
      }
      if (freshness === EvidenceCondition.Stale && ageMs <= maxAgeMs) {
        return fail(
          VanLoadErrorCode.StaleEvidence,
          `Evidence age (${ageMs}ms) is within maxAgeMs (${maxAgeMs}ms) and contradicts STALE.`,
        );
      }
    }
  }

  const schemaRes = validateCode(raw.schemaVersion, 'evidence.schemaVersion');
  if (!schemaRes.valid) return schemaRes;

  if (!Array.isArray(raw.conflictsWithEvidenceIds)) {
    return fail(VanLoadErrorCode.ValidationError, 'conflictsWithEvidenceIds must be an array.');
  }
  const conflicts: string[] = [];
  for (let i = 0; i < raw.conflictsWithEvidenceIds.length; i += 1) {
    const cRes = validateStrictId(raw.conflictsWithEvidenceIds[i], `conflictsWithEvidenceIds[${i}]`);
    if (!cRes.valid) return cRes;
    conflicts.push(cRes.value);
  }
  if (
    (completeness === EvidenceCondition.Conflicting || freshness === EvidenceCondition.Conflicting) &&
    conflicts.length === 0
  ) {
    return fail(
      VanLoadErrorCode.ConflictingEvidence,
      'CONFLICTING evidence must reference at least one conflicting evidenceId.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      evidenceId: asVanLoadEvidenceId(idRes.value),
      sourceType: raw.sourceType as VanLoadEvidenceSourceType,
      sourceEntityRef: srcEntityRes.value,
      sourceRevision,
      revisionStatus: raw.revisionStatus,
      observedAt,
      evaluatedAt: evalAtRes.value,
      completeness,
      freshness,
      freshnessPolicyRef,
      schemaVersion: schemaRes.value,
      conflictsWithEvidenceIds: Object.freeze(conflicts),
      underlyingRecordQueried: false,
      independentlyVerified: false,
    }),
  };
}

// ---------------------------------------------------------------------------
// Public Validators: Vehicle Reference & Driver Assignment
// ---------------------------------------------------------------------------

export function validateVehicleReference(
  raw: unknown,
  expectedTenantId?: TenantId,
  expectedEvaluatedAt?: string,
): VanLoadValidationResult<VehicleReference> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.VehicleInvalid, 'VehicleReference must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_VEHICLE_KEYS, 'VehicleReference');
  if (unknownErr) return unknownErr;

  const vRefRes = validateVehicleCustodyReference(raw.vehicleRef);
  if (!vRefRes.valid) {
    return fail(VanLoadErrorCode.VehicleInvalid, vRefRes.message);
  }
  if (expectedTenantId && (vRefRes.value.tenantId as string) !== (expectedTenantId as string)) {
    return fail(
      VanLoadErrorCode.TenantMismatch,
      'VehicleReference tenantId does not match planning context tenantId.',
    );
  }

  const typeRes = validateCode(raw.vehicleType, 'vehicle.vehicleType');
  if (!typeRes.valid) return fail(VanLoadErrorCode.VehicleInvalid, typeRes.message);
  const catRes = validateCode(raw.vehicleCategory, 'vehicle.vehicleCategory');
  if (!catRes.valid) return fail(VanLoadErrorCode.VehicleInvalid, catRes.message);

  if (typeof raw.operationalStatus !== 'string' || !VALID_VEHICLE_STATUSES.has(raw.operationalStatus)) {
    return fail(VanLoadErrorCode.VehicleInvalid, 'Invalid vehicle operationalStatus.');
  }
  const evRes = validateVanLoadDomainEvidenceRef(
    raw.operationalStatusEvidence,
    expectedEvaluatedAt,
    ['vehicle_status_snapshot'],
  );
  if (!evRes.valid) return evRes;

  const specIdRes = validateStrictId(raw.capacitySpecId, 'vehicle.capacitySpecId');
  if (!specIdRes.valid) return fail(VanLoadErrorCode.VehicleInvalid, specIdRes.message);

  const polRes = validateVanLoadPolicyRef(raw.capacityPolicyRef, 'vehicle_capacity_policy');
  if (!polRes.valid) return polRes;

  return {
    valid: true,
    value: Object.freeze({
      vehicleRef: vRefRes.value,
      vehicleType: typeRes.value,
      vehicleCategory: catRes.value,
      operationalStatus: raw.operationalStatus as VehicleOperationalStatus,
      operationalStatusEvidence: evRes.value,
      capacitySpecId: asCapacitySpecId(specIdRes.value),
      capacityPolicyRef: polRes.value,
    }),
  };
}

export function validateDriverAssignmentReference(
  raw: unknown,
  expectedTenantId?: TenantId,
  expectedVehicleRefId?: VehicleRefId,
  expectedEvaluatedAt?: string,
): VanLoadValidationResult<DriverAssignmentReference> {
  if (!isPlainObject(raw)) {
    return fail(
      VanLoadErrorCode.DriverAssignmentInvalid,
      'DriverAssignmentReference must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_DRIVER_KEYS, 'DriverAssignmentReference');
  if (unknownErr) return unknownErr;

  if (raw.establishesPhysicalCustody !== false) {
    return fail(
      VanLoadErrorCode.DriverCustodyConfusion,
      'Driver assignment alone NEVER establishes physical receipt or vehicle custody.',
    );
  }

  const refRes = validateStrictId(raw.assignmentRefId, 'driverAssignment.assignmentRefId');
  if (!refRes.valid) return fail(VanLoadErrorCode.DriverAssignmentInvalid, refRes.message);

  const tenantRes = validateStrictId(raw.tenantId, 'driverAssignment.tenantId');
  if (!tenantRes.valid) return fail(VanLoadErrorCode.DriverAssignmentInvalid, tenantRes.message);
  if (expectedTenantId && tenantRes.value !== (expectedTenantId as string)) {
    return fail(
      VanLoadErrorCode.TenantMismatch,
      'DriverAssignmentReference tenantId does not match planning context tenantId.',
    );
  }

  const actorRes = validateStrictId(raw.driverActorId, 'driverAssignment.driverActorId');
  if (!actorRes.valid) return fail(VanLoadErrorCode.DriverAssignmentInvalid, actorRes.message);

  const vehicleRes = validateStrictId(raw.vehicleRefId, 'driverAssignment.vehicleRefId');
  if (!vehicleRes.valid) return fail(VanLoadErrorCode.DriverAssignmentInvalid, vehicleRes.message);
  if (expectedVehicleRefId && vehicleRes.value !== (expectedVehicleRefId as string)) {
    return fail(
      VanLoadErrorCode.VehicleIdentityConfusion,
      'DriverAssignmentReference vehicleRefId does not match planned vehicleRefId.',
    );
  }

  const custRes = validateResponsibleCustodian(raw.custodianRef);
  if (!custRes.valid) {
    return fail(VanLoadErrorCode.DriverCustodyConfusion, custRes.message);
  }
  if ((custRes.value.tenantId as string) !== tenantRes.value) {
    return fail(
      VanLoadErrorCode.TenantMismatch,
      'DriverAssignmentReference custodianRef tenantId must match assignment tenantId.',
    );
  }

  // Strictly reject vehicle identity aliased as driver actor or custodian.
  if (
    vehicleRes.value === actorRes.value ||
    vehicleRes.value === (custRes.value.custodianRefId as string) ||
    vehicleRes.value === (custRes.value.actorId as string)
  ) {
    return fail(
      VanLoadErrorCode.VehicleIdentityConfusion,
      'Vehicle ID cannot be reused as driverActorId or responsible custodian identifier.',
    );
  }

  if (typeof raw.assignmentStatus !== 'string' || !VALID_DRIVER_STATUSES.has(raw.assignmentStatus)) {
    return fail(VanLoadErrorCode.DriverAssignmentInvalid, 'Invalid driver assignmentStatus.');
  }

  let validFrom: string | null = null;
  if (raw.validFrom !== null) {
    const vfRes = validateTimestamp(raw.validFrom, 'driverAssignment.validFrom');
    if (!vfRes.valid) return vfRes;
    validFrom = vfRes.value;
  }
  let validUntil: string | null = null;
  if (raw.validUntil !== null) {
    const vuRes = validateTimestamp(raw.validUntil, 'driverAssignment.validUntil');
    if (!vuRes.valid) return vuRes;
    validUntil = vuRes.value;
  }
  if (validFrom !== null && validUntil !== null && Date.parse(validUntil) < Date.parse(validFrom)) {
    return fail(
      VanLoadErrorCode.InvalidTimestamp,
      'driverAssignment.validUntil cannot precede validFrom.',
    );
  }

  const evRes = validateVanLoadDomainEvidenceRef(
    raw.assignmentEvidence,
    expectedEvaluatedAt,
    ['driver_assignment_snapshot'],
  );
  if (!evRes.valid) return evRes;

  return {
    valid: true,
    value: Object.freeze({
      assignmentRefId: asDriverAssignmentRefId(refRes.value),
      tenantId: tenantRes.value as TenantId,
      driverActorId: actorRes.value as ActorId,
      vehicleRefId: vehicleRes.value as VehicleRefId,
      assignmentStatus: raw.assignmentStatus as DriverAssignmentStatus,
      validFrom,
      validUntil,
      assignmentEvidence: evRes.value,
      custodianRef: custRes.value,
      establishesPhysicalCustody: false,
    }),
  };
}

// ---------------------------------------------------------------------------
// Public Validators: Capacity Spec & Exact BigInt Utilization
// ---------------------------------------------------------------------------

export function validateNormalizedCapacityMeasurement(
  raw: unknown,
): VanLoadValidationResult<NormalizedCapacityMeasurement> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.ValidationError, 'NormalizedCapacityMeasurement must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_CAPACITY_MEASUREMENT_KEYS,
    'NormalizedCapacityMeasurement',
  );
  if (unknownErr) return unknownErr;

  if (raw.isNormalized !== true) {
    return fail(
      VanLoadErrorCode.CapacityUnitMismatch,
      'Van-load capacity measurements must already be normalized (isNormalized: true); no unit conversion engine exists in C2.',
    );
  }
  if (typeof raw.dimension !== 'string' || !VALID_CAPACITY_DIMENSIONS.has(raw.dimension)) {
    return fail(VanLoadErrorCode.CapacityDimensionMismatch, 'Invalid capacity dimension.');
  }
  const dimension = raw.dimension as CapacityDimension;
  if (typeof raw.unitDimension !== 'string' || !VALID_UNIT_DIMENSIONS.has(raw.unitDimension)) {
    return fail(VanLoadErrorCode.CapacityDimensionMismatch, 'Invalid unitDimension.');
  }
  const unitDimension = raw.unitDimension as UnitDimension;
  const compatErr = validateDimensionUnitCompatibility(dimension, unitDimension, 'CapacityMeasurement');
  if (compatErr) return compatErr;

  const unitIdRes = validateStrictId(raw.unitId, 'measurement.unitId');
  if (!unitIdRes.valid) return unitIdRes;
  const unitCodeRes = validateCode(raw.unitCode, 'measurement.unitCode');
  if (!unitCodeRes.valid) return unitCodeRes;

  let value: string | null = null;
  if (raw.value !== null) {
    const qtyRes = validateNonNegativeQty(raw.value, 'measurement.value');
    if (!qtyRes.valid) return qtyRes;
    value = serializeScaledQuantity(qtyRes.value);
  }

  let measurementSourceRef: string | null = null;
  if (raw.measurementSourceRef !== null) {
    const srcRes = validateStrictId(raw.measurementSourceRef, 'measurement.measurementSourceRef');
    if (!srcRes.valid) return srcRes;
    measurementSourceRef = srcRes.value;
  }

  return {
    valid: true,
    value: Object.freeze({
      dimension,
      unitId: unitIdRes.value as UnitId,
      unitCode: unitCodeRes.value,
      unitDimension,
      value,
      isNormalized: true,
      measurementSourceRef,
    }),
  };
}

export function validateVehicleCapacitySpec(
  raw: unknown,
  expectedTenantId?: TenantId,
  expectedVehicleRefId?: VehicleRefId,
  expectedEvaluatedAt?: string,
): VanLoadValidationResult<VehicleCapacitySpec> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.ValidationError, 'VehicleCapacitySpec must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_CAPACITY_SPEC_KEYS, 'VehicleCapacitySpec');
  if (unknownErr) return unknownErr;

  const specIdRes = validateStrictId(raw.capacitySpecId, 'capacitySpec.capacitySpecId');
  if (!specIdRes.valid) return specIdRes;
  const tenantRes = validateStrictId(raw.tenantId, 'capacitySpec.tenantId');
  if (!tenantRes.valid) return tenantRes;
  if (expectedTenantId && tenantRes.value !== (expectedTenantId as string)) {
    return fail(VanLoadErrorCode.TenantMismatch, 'VehicleCapacitySpec tenantId mismatch.');
  }
  const vehicleRes = validateStrictId(raw.vehicleRefId, 'capacitySpec.vehicleRefId');
  if (!vehicleRes.valid) return vehicleRes;
  if (expectedVehicleRefId && vehicleRes.value !== (expectedVehicleRefId as string)) {
    return fail(
      VanLoadErrorCode.VehicleIdentityConfusion,
      'VehicleCapacitySpec vehicleRefId mismatch.',
    );
  }

  const polRes = validateVanLoadPolicyRef(raw.policyRef, 'vehicle_capacity_policy');
  if (!polRes.valid) return polRes;

  const evRes = validateVanLoadDomainEvidenceRef(
    raw.specEvidence,
    expectedEvaluatedAt,
    ['capacity_spec_snapshot'],
  );
  if (!evRes.valid) return evRes;

  if (!Array.isArray(raw.limits)) {
    return fail(VanLoadErrorCode.ValidationError, 'capacitySpec.limits must be an array.');
  }
  const seenDimensions = new Set<string>();
  const limits: CapacityDimensionLimit[] = [];
  for (let i = 0; i < raw.limits.length; i += 1) {
    const item = raw.limits[i];
    if (!isPlainObject(item)) {
      return fail(VanLoadErrorCode.ValidationError, `capacitySpec.limits[${i}] must be a plain object.`);
    }
    const itemUnknown = assertAllowedKeys(item, ALLOWED_CAPACITY_LIMIT_KEYS, `limits[${i}]`);
    if (itemUnknown) return itemUnknown;

    if (typeof item.dimension !== 'string' || !VALID_CAPACITY_DIMENSIONS.has(item.dimension)) {
      return fail(VanLoadErrorCode.CapacityDimensionMismatch, `Invalid dimension at limits[${i}].`);
    }
    const dimension = item.dimension as CapacityDimension;
    if (seenDimensions.has(dimension)) {
      return fail(
        VanLoadErrorCode.CapacityDimensionMismatch,
        `Duplicate capacity limit dimension "${dimension}".`,
      );
    }
    seenDimensions.add(dimension);

    if (typeof item.unitDimension !== 'string' || !VALID_UNIT_DIMENSIONS.has(item.unitDimension)) {
      return fail(VanLoadErrorCode.CapacityDimensionMismatch, `Invalid unitDimension at limits[${i}].`);
    }
    const unitDimension = item.unitDimension as UnitDimension;
    const compatErr = validateDimensionUnitCompatibility(dimension, unitDimension, `limits[${i}]`);
    if (compatErr) return compatErr;

    const unitIdRes = validateStrictId(item.unitId, `limits[${i}].unitId`);
    if (!unitIdRes.valid) return unitIdRes;
    const unitCodeRes = validateCode(item.unitCode, `limits[${i}].unitCode`);
    if (!unitCodeRes.valid) return unitCodeRes;

    if (
      item.limitStatus !== 'VERIFIED' &&
      item.limitStatus !== 'MISSING' &&
      item.limitStatus !== 'UNKNOWN'
    ) {
      return fail(VanLoadErrorCode.ValidationError, `Invalid limitStatus at limits[${i}].`);
    }

    let maxLimit: string | null = null;
    if (item.maxLimit !== null) {
      const limRes = validateNonNegativeQty(item.maxLimit, `limits[${i}].maxLimit`);
      if (!limRes.valid) return limRes;
      maxLimit = serializeScaledQuantity(limRes.value);
    }
    if (item.limitStatus === 'VERIFIED' && maxLimit === null) {
      return fail(
        VanLoadErrorCode.CapacityLimitMissing,
        `VERIFIED capacity limit for "${dimension}" requires a non-null maxLimit.`,
      );
    }
    if (item.limitStatus !== 'VERIFIED' && maxLimit !== null) {
      return fail(
        VanLoadErrorCode.CapacityLimitMissing,
        `Non-VERIFIED capacity limit for "${dimension}" must keep maxLimit as null.`,
      );
    }

    limits.push(
      Object.freeze({
        dimension,
        unitId: unitIdRes.value as UnitId,
        unitCode: unitCodeRes.value,
        unitDimension,
        maxLimit,
        limitStatus: item.limitStatus,
      }),
    );
  }

  if (!Array.isArray(raw.restrictions)) {
    return fail(VanLoadErrorCode.ValidationError, 'capacitySpec.restrictions must be an array.');
  }
  const restrictions: CapacityRestriction[] = [];
  for (let i = 0; i < raw.restrictions.length; i += 1) {
    const r = raw.restrictions[i];
    if (!isPlainObject(r)) {
      return fail(VanLoadErrorCode.ValidationError, `restrictions[${i}] must be a plain object.`);
    }
    const rUnknown = assertAllowedKeys(r, ALLOWED_CAPACITY_RESTRICTION_KEYS, `restrictions[${i}]`);
    if (rUnknown) return rUnknown;
    const codeRes = validateCode(r.restrictionCode, `restrictions[${i}].restrictionCode`);
    if (!codeRes.valid) return codeRes;
    const descRes = validateText(r.description, `restrictions[${i}].description`);
    if (!descRes.valid) return descRes;
    if (typeof r.blocking !== 'boolean' || typeof r.satisfied !== 'boolean') {
      return fail(VanLoadErrorCode.ValidationError, `restrictions[${i}] flags must be booleans.`);
    }
    restrictions.push(
      Object.freeze({
        restrictionCode: codeRes.value,
        description: descRes.value,
        blocking: r.blocking,
        satisfied: r.satisfied,
      }),
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      capacitySpecId: asCapacitySpecId(specIdRes.value),
      tenantId: tenantRes.value as TenantId,
      vehicleRefId: vehicleRes.value as VehicleRefId,
      policyRef: polRes.value,
      limits: Object.freeze(limits),
      restrictions: Object.freeze(restrictions),
      specEvidence: evRes.value,
    }),
  };
}

/**
 * Pure exact-BigInt capacity evaluation over already-normalized compatible units.
 * NEVER converts units, NEVER treats unknown measurements/limits as zero,
 * NEVER performs bin-packing or routing optimization.
 */
export function evaluateCapacityUtilization(
  spec: VehicleCapacitySpec,
  proposedLines: readonly BatchLoadProposalLine[],
): VanLoadValidationResult<readonly CapacityUtilizationSummary[]> {
  const summaries: CapacityUtilizationSummary[] = [];
  const limitByDim = new Map<CapacityDimension, CapacityDimensionLimit>();
  for (const limit of spec.limits) {
    limitByDim.set(limit.dimension, limit);
  }

  for (const restriction of spec.restrictions) {
    if (restriction.blocking && !restriction.satisfied) {
      return fail(
        VanLoadErrorCode.CapacityRestrictionViolated,
        `Blocking vehicle restriction "${restriction.restrictionCode}" is not satisfied.`,
      );
    }
  }

  // Reject any measurement referencing an unconfigured dimension or mismatched unit.
  for (const line of proposedLines) {
    for (const m of line.capacityMeasurements) {
      const limit = limitByDim.get(m.dimension);
      if (!limit) {
        return fail(
          VanLoadErrorCode.CapacityLimitMissing,
          `Load line "${line.loadLineId}" provides dimension "${m.dimension}" with no vehicle limit defined.`,
        );
      }
      if (limit.unitDimension !== m.unitDimension) {
        return fail(
          VanLoadErrorCode.CapacityDimensionMismatch,
          `Load line "${line.loadLineId}" unitDimension "${m.unitDimension}" mismatches vehicle limit "${limit.unitDimension}" for "${m.dimension}".`,
        );
      }
      if ((limit.unitId as string) !== (m.unitId as string) || limit.unitCode !== m.unitCode) {
        return fail(
          VanLoadErrorCode.CapacityUnitMismatch,
          `Load line "${line.loadLineId}" unit "${m.unitCode}" mismatches vehicle limit unit "${limit.unitCode}" for "${m.dimension}".`,
        );
      }
    }
  }

  for (const limit of spec.limits) {
    let total: ScaledQuantity = asScaledQuantity(0n);
    let missingMeasurement = false;

    for (const line of proposedLines) {
      const matching = line.capacityMeasurements.filter((m) => m.dimension === limit.dimension);
      if (matching.length === 0) {
        missingMeasurement = true;
        continue;
      }
      if (matching.length > 1) {
        return fail(
          VanLoadErrorCode.CapacityDimensionMismatch,
          `Duplicate capacity measurement for dimension "${limit.dimension}" on line "${line.loadLineId}".`,
        );
      }
      const m = matching[0];
      if (m.value === null) {
        missingMeasurement = true;
        continue;
      }
      const qtyRes = validateNonNegativeQty(m.value, `line[${line.loadLineId}].${limit.dimension}`);
      if (!qtyRes.valid) return qtyRes;
      const sumRes = checkedAdd(total, qtyRes.value, `capacity.${limit.dimension}`);
      if (!sumRes.valid) return sumRes;
      total = sumRes.value;
    }

    if (missingMeasurement) {
      summaries.push(
        Object.freeze({
          dimension: limit.dimension,
          unitId: limit.unitId,
          unitCode: limit.unitCode,
          unitDimension: limit.unitDimension,
          totalLoadValue: null,
          maxLimit: limit.maxLimit,
          remainingCapacity: null,
          exceeded: null,
          status: 'MISSING_MEASUREMENT',
        }),
      );
      continue;
    }

    if (limit.limitStatus !== 'VERIFIED' || limit.maxLimit === null) {
      summaries.push(
        Object.freeze({
          dimension: limit.dimension,
          unitId: limit.unitId,
          unitCode: limit.unitCode,
          unitDimension: limit.unitDimension,
          totalLoadValue: serializeScaledQuantity(total),
          maxLimit: null,
          remainingCapacity: null,
          exceeded: null,
          status: 'MISSING_LIMIT',
        }),
      );
      continue;
    }

    const limRes = validateNonNegativeQty(limit.maxLimit, `limit.${limit.dimension}`);
    if (!limRes.valid) return limRes;
    const exceeded = total > limRes.value;
    const remaining = exceeded ? null : serializeScaledQuantity(subtractQuantity(limRes.value, total));

    summaries.push(
      Object.freeze({
        dimension: limit.dimension,
        unitId: limit.unitId,
        unitCode: limit.unitCode,
        unitDimension: limit.unitDimension,
        totalLoadValue: serializeScaledQuantity(total),
        maxLimit: serializeScaledQuantity(limRes.value),
        remainingCapacity: remaining,
        exceeded,
        status: exceeded ? 'EXCEEDED' : 'WITHIN_LIMIT',
      }),
    );
  }

  return { valid: true, value: Object.freeze(summaries) };
}

// ---------------------------------------------------------------------------
// Public Validators: Order Demand & Coverage Reconciliation
// ---------------------------------------------------------------------------

export function validateOrderDemandLineRef(
  raw: unknown,
  expectedTenantId?: TenantId,
  expectedEvaluatedAt?: string,
): VanLoadValidationResult<OrderDemandLineRef> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.OrderDemandInvalid, 'OrderDemandLineRef must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_ORDER_LINE_KEYS, 'OrderDemandLineRef');
  if (unknownErr) return unknownErr;

  if (raw.clientOrderTrusted !== false) {
    return fail(
      VanLoadErrorCode.AuthorityViolation,
      'OrderDemandLineRef.clientOrderTrusted must be false.',
    );
  }
  const orderIdRes = validateStrictId(raw.orderId, 'orderDemand.orderId');
  if (!orderIdRes.valid) return fail(VanLoadErrorCode.OrderDemandInvalid, orderIdRes.message);
  const lineIdRes = validateStrictId(raw.orderLineId, 'orderDemand.orderLineId');
  if (!lineIdRes.valid) return fail(VanLoadErrorCode.OrderDemandInvalid, lineIdRes.message);
  const tenantRes = validateStrictId(raw.tenantId, 'orderDemand.tenantId');
  if (!tenantRes.valid) return fail(VanLoadErrorCode.OrderDemandInvalid, tenantRes.message);
  if (expectedTenantId && tenantRes.value !== (expectedTenantId as string)) {
    return fail(VanLoadErrorCode.TenantMismatch, 'OrderDemandLineRef tenantId mismatch.');
  }
  const prodRes = validateStrictId(raw.productId, 'orderDemand.productId');
  if (!prodRes.valid) return prodRes;
  const unitRes = validateStrictId(raw.baseUnitId, 'orderDemand.baseUnitId');
  if (!unitRes.valid) return unitRes;

  if (typeof raw.orderStatus !== 'string' || !VALID_ORDER_STATUSES.has(raw.orderStatus)) {
    return fail(VanLoadErrorCode.OrderDemandInvalid, 'Invalid orderStatus.');
  }

  const reqQtyRes = validatePositiveQty(raw.requestedQty, 'orderDemand.requestedQty');
  if (!reqQtyRes.valid) return reqQtyRes;

  let requiredDeliveryDate: string | null = null;
  if (raw.requiredDeliveryDate !== null) {
    const dateRes = validateIsoDateOnly(raw.requiredDeliveryDate, 'orderDemand.requiredDeliveryDate');
    if (!dateRes.valid) return fail(VanLoadErrorCode.InvalidTimestamp, dateRes.message);
    requiredDeliveryDate = dateRes.value;
  }

  const evRes = validateVanLoadDomainEvidenceRef(
    raw.demandEvidence,
    expectedEvaluatedAt,
    ['order_demand_snapshot'],
  );
  if (!evRes.valid) return evRes;

  return {
    valid: true,
    value: Object.freeze({
      orderId: orderIdRes.value as OrderReferenceId,
      orderLineId: asOrderLineRefId(lineIdRes.value),
      tenantId: tenantRes.value as TenantId,
      productId: prodRes.value as ProductId,
      baseUnitId: unitRes.value as UnitId,
      orderStatus: raw.orderStatus as OrderDemandStatus,
      requestedQty: serializeScaledQuantity(reqQtyRes.value),
      requiredDeliveryDate,
      demandEvidence: evRes.value,
      clientOrderTrusted: false,
    }),
  };
}

export function validateOrderDemandCoverage(
  orderDemandLines: readonly OrderDemandLineRef[],
  proposedLines: readonly BatchLoadProposalLine[],
): VanLoadValidationResult<readonly OrderCoverageLineSummary[]> {
  const demandByKey = new Map<string, OrderDemandLineRef>();
  for (const d of orderDemandLines) {
    const key = `${d.orderId as string}|${d.orderLineId as string}`;
    if (demandByKey.has(key)) {
      return fail(
        VanLoadErrorCode.DuplicateOrderLine,
        `Duplicate order demand line "${d.orderId}/${d.orderLineId}".`,
      );
    }
    demandByKey.set(key, d);
  }

  const proposedAgg = new Map<
    string,
    { proposed: ScaledQuantity; eligible: ScaledQuantity; blocked: ScaledQuantity }
  >();
  const seenLoadLineIds = new Set<string>();

  for (const line of proposedLines) {
    if (seenLoadLineIds.has(line.loadLineId as string)) {
      return fail(
        VanLoadErrorCode.DuplicateLoadLine,
        `Duplicate loadLineId "${line.loadLineId}".`,
      );
    }
    seenLoadLineIds.add(line.loadLineId as string);

    const key = `${line.orderId as string}|${line.orderLineId as string}`;
    const demand = demandByKey.get(key);
    if (!demand) {
      return fail(
        VanLoadErrorCode.OrderDemandInvalid,
        `Load line "${line.loadLineId}" references unknown order demand "${line.orderId}/${line.orderLineId}".`,
      );
    }
    if (demand.orderStatus !== 'active') {
      return fail(
        VanLoadErrorCode.OrderIneligible,
        `Load line "${line.loadLineId}" cannot propose stock for "${demand.orderStatus}" order line "${line.orderId}/${line.orderLineId}".`,
      );
    }
    if ((demand.productId as string) !== (line.position.productId as string)) {
      return fail(
        VanLoadErrorCode.BatchIdentityMismatch,
        `Load line "${line.loadLineId}" productId mismatches order demand line.`,
      );
    }
    if ((demand.baseUnitId as string) !== (line.position.baseUnitId as string)) {
      return fail(
        VanLoadErrorCode.CapacityUnitMismatch,
        `Load line "${line.loadLineId}" baseUnitId mismatches order demand line.`,
      );
    }

    const pRes = validateNonNegativeQty(line.proposedLoadQty, `line[${line.loadLineId}].proposedLoadQty`);
    if (!pRes.valid) return pRes;
    const eRes = validateNonNegativeQty(line.eligibleQty, `line[${line.loadLineId}].eligibleQty`);
    if (!eRes.valid) return eRes;
    const bRes = validateNonNegativeQty(line.blockedQty, `line[${line.loadLineId}].blockedQty`);
    if (!bRes.valid) return bRes;
    const ebSum = checkedAdd(eRes.value, bRes.value, `line[${line.loadLineId}].eligible+blocked`);
    if (!ebSum.valid) return ebSum;
    if (pRes.value > eRes.value) {
      return fail(
        VanLoadErrorCode.DemandQuantityMismatch,
        `Load line "${line.loadLineId}": proposedLoadQty cannot exceed evidence-supported eligibleQty.`,
      );
    }

    const prev = proposedAgg.get(key) ?? {
      proposed: asScaledQuantity(0n),
      eligible: asScaledQuantity(0n),
      blocked: asScaledQuantity(0n),
    };
    const nextProp = checkedAdd(prev.proposed, pRes.value, `coverage[${key}].proposed`);
    if (!nextProp.valid) return nextProp;
    const nextElig = checkedAdd(prev.eligible, eRes.value, `coverage[${key}].eligible`);
    if (!nextElig.valid) return nextElig;
    const nextBlock = checkedAdd(prev.blocked, bRes.value, `coverage[${key}].blocked`);
    if (!nextBlock.valid) return nextBlock;

    proposedAgg.set(key, {
      proposed: nextProp.value,
      eligible: nextElig.value,
      blocked: nextBlock.value,
    });
  }

  const summaries: OrderCoverageLineSummary[] = [];
  for (const d of orderDemandLines) {
    const key = `${d.orderId as string}|${d.orderLineId as string}`;
    const reqRes = validatePositiveQty(d.requestedQty, `orderDemand[${key}].requestedQty`);
    if (!reqRes.valid) return reqRes;
    const agg = proposedAgg.get(key) ?? {
      proposed: asScaledQuantity(0n),
      eligible: asScaledQuantity(0n),
      blocked: asScaledQuantity(0n),
    };
    if (agg.proposed > reqRes.value) {
      return fail(
        VanLoadErrorCode.DemandExceeded,
        `Proposed load quantity for "${key}" exceeds requested order quantity.`,
      );
    }
    const eligBlkSum = checkedAdd(agg.eligible, agg.blocked, `coverage[${key}].eligible+blocked`);
    if (!eligBlkSum.valid) return eligBlkSum;
    if (eligBlkSum.value > reqRes.value) {
      return fail(
        VanLoadErrorCode.DemandQuantityMismatch,
        `Order line "${key}": eligibleQty + blockedQty cannot exceed requestedQty.`,
      );
    }
    const remaining = subtractQuantity(reqRes.value, agg.proposed);
    summaries.push(
      Object.freeze({
        orderId: d.orderId,
        orderLineId: d.orderLineId,
        productId: d.productId,
        requestedQty: serializeScaledQuantity(reqRes.value),
        proposedLoadQty: serializeScaledQuantity(agg.proposed),
        eligibleQty: serializeScaledQuantity(agg.eligible),
        blockedQty: serializeScaledQuantity(agg.blocked),
        remainingUnfulfilledQty: serializeScaledQuantity(remaining),
        isPartialLoad: agg.proposed > 0n && agg.proposed < reqRes.value,
      }),
    );
  }

  return { valid: true, value: Object.freeze(summaries) };
}

// ---------------------------------------------------------------------------
// Public Validators: Load Line, Offline Context & Delivery/Return Reconciliation
// ---------------------------------------------------------------------------

export function validateBatchLoadProposalLine(
  raw: unknown,
): VanLoadValidationResult<BatchLoadProposalLine> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.ValidationError, 'BatchLoadProposalLine must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_LOAD_LINE_KEYS, 'BatchLoadProposalLine');
  if (unknownErr) return unknownErr;

  if (
    raw.isReservation !== false ||
    raw.isApprovedAllocation !== false ||
    raw.isDispatchAuthorized !== false ||
    raw.establishesVehicleCustody !== false ||
    raw.mutatesTransferState !== false ||
    raw.mutatesCustodyState !== false
  ) {
    return fail(
      VanLoadErrorCode.AuthorityViolation,
      'BatchLoadProposalLine cannot imply reservation, allocation, dispatch, custody, or state mutation.',
    );
  }

  const lineIdRes = validateStrictId(raw.loadLineId, 'loadLine.loadLineId');
  if (!lineIdRes.valid) return lineIdRes;
  const orderIdRes = validateStrictId(raw.orderId, 'loadLine.orderId');
  if (!orderIdRes.valid) return orderIdRes;
  const orderLineIdRes = validateStrictId(raw.orderLineId, 'loadLine.orderLineId');
  if (!orderLineIdRes.valid) return orderLineIdRes;

  const posRes = validatePlanningBatchPositionRef(raw.position);
  if (!posRes.valid) {
    return fail(VanLoadErrorCode.BatchIdentityMismatch, posRes.message);
  }

  const pRes = validateNonNegativeQty(raw.proposedLoadQty, 'loadLine.proposedLoadQty');
  if (!pRes.valid) return pRes;
  const eRes = validateNonNegativeQty(raw.eligibleQty, 'loadLine.eligibleQty');
  if (!eRes.valid) return eRes;
  const bRes = validateNonNegativeQty(raw.blockedQty, 'loadLine.blockedQty');
  if (!bRes.valid) return bRes;
  const sumRes = checkedAdd(eRes.value, bRes.value, 'loadLine.eligible+blocked');
  if (!sumRes.valid) return sumRes;
  if (pRes.value > eRes.value) {
    return fail(
      VanLoadErrorCode.DemandQuantityMismatch,
      'BatchLoadProposalLine: proposedLoadQty cannot exceed evidence-supported eligibleQty.',
    );
  }

  const availRefRes = validateStrictId(raw.availabilityEvidenceRef, 'loadLine.availabilityEvidenceRef');
  if (!availRefRes.valid) return fail(VanLoadErrorCode.MissingEvidence, availRefRes.message);

  let reservationEvidenceRef: PlanningEvidenceId | null = null;
  if (raw.reservationEvidenceRef !== null) {
    const resRefRes = validateStrictId(raw.reservationEvidenceRef, 'loadLine.reservationEvidenceRef');
    if (!resRefRes.valid) return resRefRes;
    reservationEvidenceRef = resRefRes.value as PlanningEvidenceId;
  }

  let pendingTransferEvidenceRef: PlanningEvidenceId | null = null;
  if (raw.pendingTransferEvidenceRef !== null) {
    const ptRefRes = validateStrictId(raw.pendingTransferEvidenceRef, 'loadLine.pendingTransferEvidenceRef');
    if (!ptRefRes.valid) return ptRefRes;
    pendingTransferEvidenceRef = ptRefRes.value as PlanningEvidenceId;
  }

  let c1PlanRef: C1PlanReferenceLink | null = null;
  if (raw.c1PlanRef !== null) {
    if (!isPlainObject(raw.c1PlanRef)) {
      return fail(VanLoadErrorCode.TransferIntegrationMismatch, 'c1PlanRef must be a plain object or null.');
    }
    const c1Unknown = assertAllowedKeys(
      raw.c1PlanRef,
      new Set(['planKind', 'planId', 'outcome']),
      'c1PlanRef',
    );
    if (c1Unknown) return c1Unknown;
    if (raw.c1PlanRef.planKind !== 'replenishment' && raw.c1PlanRef.planKind !== 'transfer') {
      return fail(VanLoadErrorCode.TransferIntegrationMismatch, 'Invalid c1PlanRef.planKind.');
    }
    const planIdRes = validateStrictId(raw.c1PlanRef.planId, 'c1PlanRef.planId');
    if (!planIdRes.valid) return planIdRes;
    if (typeof raw.c1PlanRef.outcome !== 'string' || !VALID_OUTCOMES.has(raw.c1PlanRef.outcome)) {
      return fail(VanLoadErrorCode.TransferIntegrationMismatch, 'Invalid c1PlanRef.outcome.');
    }
    c1PlanRef = Object.freeze({
      planKind: raw.c1PlanRef.planKind,
      planId: planIdRes.value,
      outcome: raw.c1PlanRef.outcome as PlanningOutcome,
    });
  }

  let transferRef: TransferProposalLink | null = null;
  if (raw.transferRef !== null) {
    if (!isPlainObject(raw.transferRef)) {
      return fail(VanLoadErrorCode.TransferIntegrationMismatch, 'transferRef must be a plain object or null.');
    }
    const trUnknown = assertAllowedKeys(
      raw.transferRef,
      new Set(['transferId', 'transferLineId', 'transferAllocationId']),
      'transferRef',
    );
    if (trUnknown) return trUnknown;
    const trIdRes = validateStrictId(raw.transferRef.transferId, 'transferRef.transferId');
    if (!trIdRes.valid) return trIdRes;
    const trLineRes = validateStrictId(raw.transferRef.transferLineId, 'transferRef.transferLineId');
    if (!trLineRes.valid) return trLineRes;
    let allocId: TransferAllocationId | null = null;
    if (raw.transferRef.transferAllocationId !== null) {
      const aRes = validateStrictId(raw.transferRef.transferAllocationId, 'transferRef.transferAllocationId');
      if (!aRes.valid) return aRes;
      allocId = aRes.value as TransferAllocationId;
    }
    transferRef = Object.freeze({
      transferId: trIdRes.value as TransferId,
      transferLineId: trLineRes.value as TransferLineId,
      transferAllocationId: allocId,
    });
  }

  if (!Array.isArray(raw.capacityMeasurements)) {
    return fail(VanLoadErrorCode.ValidationError, 'capacityMeasurements must be an array.');
  }
  const measurements: NormalizedCapacityMeasurement[] = [];
  for (let i = 0; i < raw.capacityMeasurements.length; i += 1) {
    const mRes = validateNormalizedCapacityMeasurement(raw.capacityMeasurements[i]);
    if (!mRes.valid) return mRes;
    measurements.push(mRes.value);
  }

  return {
    valid: true,
    value: Object.freeze({
      loadLineId: asVanLoadLineId(lineIdRes.value),
      orderId: orderIdRes.value as OrderReferenceId,
      orderLineId: asOrderLineRefId(orderLineIdRes.value),
      position: posRes.value,
      proposedLoadQty: serializeScaledQuantity(pRes.value),
      eligibleQty: serializeScaledQuantity(eRes.value),
      blockedQty: serializeScaledQuantity(bRes.value),
      availabilityEvidenceRef: availRefRes.value as PlanningEvidenceId,
      reservationEvidenceRef,
      pendingTransferEvidenceRef,
      c1PlanRef,
      transferRef,
      capacityMeasurements: Object.freeze(measurements),
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchAuthorized: false,
      establishesVehicleCustody: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    }),
  };
}

export function validateOfflinePlanningContext(
  raw: unknown,
): VanLoadValidationResult<OfflinePlanningContext> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.ValidationError, 'OfflinePlanningContext must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_OFFLINE_KEYS, 'OfflinePlanningContext');
  if (unknownErr) return unknownErr;

  if (typeof raw.isOfflineProposal !== 'boolean' || typeof raw.revalidationRequired !== 'boolean') {
    return fail(VanLoadErrorCode.ValidationError, 'OfflinePlanningContext boolean flags invalid.');
  }
  if (raw.idempotencyEnforced !== false) {
    return fail(
      VanLoadErrorCode.AuthorityViolation,
      'Client-generated offline plan IDs NEVER enforce server idempotency (idempotencyEnforced must be false).',
    );
  }
  if (raw.clientTimestampTrusted !== false) {
    return fail(
      VanLoadErrorCode.AuthorityViolation,
      'Device-reported clientPlannedAt is NEVER trusted (clientTimestampTrusted must be false).',
    );
  }

  const clientIdRes = validateStrictId(raw.clientPlanId, 'offlineContext.clientPlanId');
  if (!clientIdRes.valid) return clientIdRes;

  const origEvalRes = validateTimestamp(raw.originalEvaluatedAt, 'offlineContext.originalEvaluatedAt');
  if (!origEvalRes.valid) return origEvalRes;

  let clientPlannedAt: string | null = null;
  if (raw.clientPlannedAt !== null) {
    const cpRes = validateTimestamp(raw.clientPlannedAt, 'offlineContext.clientPlannedAt');
    if (!cpRes.valid) return cpRes;
    clientPlannedAt = cpRes.value;
  }

  if (typeof raw.freshness !== 'string' || !VALID_EVIDENCE_CONDITIONS.has(raw.freshness)) {
    return fail(VanLoadErrorCode.ValidationError, 'Invalid offlineContext.freshness.');
  }
  const freshness = raw.freshness as EvidenceCondition;

  if (!Array.isArray(raw.sourceEvidenceRevisions)) {
    return fail(VanLoadErrorCode.ValidationError, 'sourceEvidenceRevisions must be an array.');
  }
  const revs: SourceEvidenceRevisionRef[] = [];
  for (let i = 0; i < raw.sourceEvidenceRevisions.length; i += 1) {
    const rev = raw.sourceEvidenceRevisions[i];
    if (!isPlainObject(rev)) {
      return fail(VanLoadErrorCode.ValidationError, `sourceEvidenceRevisions[${i}] must be a plain object.`);
    }
    const rUnknown = assertAllowedKeys(
      rev,
      new Set(['evidenceId', 'sourceRevision', 'revisionStatus']),
      `sourceEvidenceRevisions[${i}]`,
    );
    if (rUnknown) return rUnknown;
    const eRes = validateStrictId(rev.evidenceId, `sourceEvidenceRevisions[${i}].evidenceId`);
    if (!eRes.valid) return eRes;
    let sourceRevision: string | null = null;
    if (rev.sourceRevision !== null) {
      const srRes = validateCode(rev.sourceRevision, `sourceEvidenceRevisions[${i}].sourceRevision`);
      if (!srRes.valid) return srRes;
      sourceRevision = srRes.value;
    }
    if (rev.revisionStatus !== 'KNOWN' && rev.revisionStatus !== 'UNKNOWN') {
      return fail(VanLoadErrorCode.ValidationError, `Invalid revisionStatus at sourceEvidenceRevisions[${i}].`);
    }
    if (
      (sourceRevision === null && rev.revisionStatus !== 'UNKNOWN') ||
      (sourceRevision !== null && rev.revisionStatus !== 'KNOWN')
    ) {
      return fail(
        VanLoadErrorCode.ValidationError,
        `sourceEvidenceRevisions[${i}]: sourceRevision nullness must match revisionStatus.`,
      );
    }
    revs.push(
      Object.freeze({
        evidenceId: eRes.value,
        sourceRevision,
        revisionStatus: rev.revisionStatus,
      }),
    );
  }

  if (!Array.isArray(raw.conflictRefs)) {
    return fail(VanLoadErrorCode.ValidationError, 'conflictRefs must be an array.');
  }
  const conflictRefs: string[] = [];
  for (let i = 0; i < raw.conflictRefs.length; i += 1) {
    const cRes = validateStrictId(raw.conflictRefs[i], `conflictRefs[${i}]`);
    if (!cRes.valid) return cRes;
    conflictRefs.push(cRes.value);
  }

  if (
    (raw.isOfflineProposal || freshness !== EvidenceCondition.Verified) &&
    !raw.revalidationRequired
  ) {
    return fail(
      VanLoadErrorCode.OfflineRevalidationRequired,
      'Offline proposals or non-VERIFIED freshness MUST keep revalidationRequired: true.',
    );
  }
  if (freshness === EvidenceCondition.Conflicting && conflictRefs.length === 0) {
    return fail(
      VanLoadErrorCode.OfflineConflictMissing,
      'CONFLICTING offline context must reference at least one conflictRef.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      isOfflineProposal: raw.isOfflineProposal,
      clientPlanId: asOfflinePlanClientId(clientIdRes.value),
      idempotencyEnforced: false,
      sourceEvidenceRevisions: Object.freeze(revs),
      originalEvaluatedAt: origEvalRes.value,
      clientPlannedAt,
      clientTimestampTrusted: false,
      freshness,
      revalidationRequired: raw.revalidationRequired,
      conflictRefs: Object.freeze(conflictRefs),
    }),
  };
}

export function validateDeliveryReturnReconciliation(
  raw: unknown,
  expectedTenantId?: TenantId,
  expectedVehicleRefId?: VehicleRefId,
  expectedEvaluatedAt?: string,
): VanLoadValidationResult<DeliveryAndReturnReconciliationRef> {
  if (!isPlainObject(raw)) {
    return fail(
      VanLoadErrorCode.DeliveryReconciliationInvalid,
      'DeliveryAndReturnReconciliationRef must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(
    raw,
    ALLOWED_DELIVERY_KEYS,
    'DeliveryAndReturnReconciliationRef',
  );
  if (unknownErr) return unknownErr;

  if (
    raw.closingStockInferredFromOrderStatus !== false ||
    raw.deliveryStatusProvesPhysicalReturn !== false
  ) {
    return fail(
      VanLoadErrorCode.ReturnStatusConfusion,
      'Delivery/order status NEVER infers closing stock or proves physical stock return.',
    );
  }

  const delivRes = validateStrictId(raw.deliveryRefId, 'delivery.deliveryRefId');
  if (!delivRes.valid) return fail(VanLoadErrorCode.DeliveryReconciliationInvalid, delivRes.message);
  const tenantRes = validateStrictId(raw.tenantId, 'delivery.tenantId');
  if (!tenantRes.valid) return fail(VanLoadErrorCode.DeliveryReconciliationInvalid, tenantRes.message);
  if (expectedTenantId && tenantRes.value !== (expectedTenantId as string)) {
    return fail(VanLoadErrorCode.TenantMismatch, 'Delivery reconciliation tenantId mismatch.');
  }
  const vehRes = validateStrictId(raw.vehicleRefId, 'delivery.vehicleRefId');
  if (!vehRes.valid) return fail(VanLoadErrorCode.DeliveryReconciliationInvalid, vehRes.message);
  if (expectedVehicleRefId && vehRes.value !== (expectedVehicleRefId as string)) {
    return fail(VanLoadErrorCode.VehicleIdentityConfusion, 'Delivery reconciliation vehicleRefId mismatch.');
  }
  const orderIdRes = validateStrictId(raw.orderId, 'delivery.orderId');
  if (!orderIdRes.valid) return fail(VanLoadErrorCode.DeliveryReconciliationInvalid, orderIdRes.message);
  const orderLineRes = validateStrictId(raw.orderLineId, 'delivery.orderLineId');
  if (!orderLineRes.valid) return fail(VanLoadErrorCode.DeliveryReconciliationInvalid, orderLineRes.message);

  const posRes = validatePlanningBatchPositionRef(raw.position);
  if (!posRes.valid) return fail(VanLoadErrorCode.BatchIdentityMismatch, posRes.message);

  const plannedRes = validateNonNegativeQty(raw.plannedLoadQty, 'delivery.plannedLoadQty');
  if (!plannedRes.valid) return plannedRes;
  const deliveredRes = validateNonNegativeQty(raw.deliveredQty, 'delivery.deliveredQty');
  if (!deliveredRes.valid) return deliveredRes;
  const undeliveredRes = validateNonNegativeQty(raw.undeliveredQty, 'delivery.undeliveredQty');
  if (!undeliveredRes.valid) return undeliveredRes;
  const pendingRetRes = validateNonNegativeQty(raw.pendingReturnQty, 'delivery.pendingReturnQty');
  if (!pendingRetRes.valid) return pendingRetRes;
  const verifiedRetRes = validateNonNegativeQty(raw.verifiedReturnedQty, 'delivery.verifiedReturnedQty');
  if (!verifiedRetRes.valid) return verifiedRetRes;

  const totalRes = checkedAdd(deliveredRes.value, undeliveredRes.value, 'delivery.delivered+undelivered');
  if (!totalRes.valid) return totalRes;
  if (totalRes.value !== plannedRes.value) {
    return fail(
      VanLoadErrorCode.DeliveryReconciliationInvalid,
      'deliveredQty + undeliveredQty must equal plannedLoadQty.',
    );
  }
  const retSumRes = checkedAdd(pendingRetRes.value, verifiedRetRes.value, 'delivery.pending+verifiedReturn');
  if (!retSumRes.valid) return retSumRes;
  if (retSumRes.value > undeliveredRes.value) {
    return fail(
      VanLoadErrorCode.DeliveryReconciliationInvalid,
      'pendingReturnQty + verifiedReturnedQty cannot exceed undeliveredQty.',
    );
  }

  if (typeof raw.deliveryStatus !== 'string' || !VALID_DELIVERY_STATUSES.has(raw.deliveryStatus)) {
    return fail(VanLoadErrorCode.DeliveryReconciliationInvalid, 'Invalid deliveryStatus.');
  }
  const status = raw.deliveryStatus as DeliveryReconciliationStatus;

  const evRes = validateVanLoadDomainEvidenceRef(
    raw.deliveryStatusEvidence,
    expectedEvaluatedAt,
    ['delivery_status_snapshot', 'return_verification_snapshot'],
  );
  if (!evRes.valid) return evRes;

  let returnVerificationEvidenceRef: string | null = null;
  if (raw.returnVerificationEvidenceRef !== null) {
    const rvRes = validateStrictId(raw.returnVerificationEvidenceRef, 'delivery.returnVerificationEvidenceRef');
    if (!rvRes.valid) return rvRes;
    returnVerificationEvidenceRef = rvRes.value;
  }

  if (verifiedRetRes.value > 0n && returnVerificationEvidenceRef === null) {
    return fail(
      VanLoadErrorCode.UnverifiedReturnBlocked,
      'verifiedReturnedQty > 0 requires an explicit returnVerificationEvidenceRef.',
    );
  }
  if (status === 'returned_verified') {
    if (verifiedRetRes.value <= 0n || returnVerificationEvidenceRef === null) {
      return fail(
        VanLoadErrorCode.UnverifiedReturnBlocked,
        'returned_verified status requires verifiedReturnedQty > 0 and returnVerificationEvidenceRef.',
      );
    }
    if (pendingRetRes.value > 0n) {
      return fail(
        VanLoadErrorCode.ReturnStatusConfusion,
        'returned_verified status cannot have pendingReturnQty > 0.',
      );
    }
  }
  if (status === 'planned' && deliveredRes.value > 0n) {
    return fail(
      VanLoadErrorCode.ReturnStatusConfusion,
      'planned status cannot claim deliveredQty > 0 (planned ≠ delivered).',
    );
  }
  if (status === 'delivered' && undeliveredRes.value > 0n) {
    return fail(
      VanLoadErrorCode.ReturnStatusConfusion,
      'delivered status cannot have undeliveredQty > 0.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      deliveryRefId: asDeliveryRefId(delivRes.value),
      tenantId: tenantRes.value as TenantId,
      vehicleRefId: vehRes.value as VehicleRefId,
      orderId: orderIdRes.value as OrderReferenceId,
      orderLineId: asOrderLineRefId(orderLineRes.value),
      position: posRes.value,
      plannedLoadQty: serializeScaledQuantity(plannedRes.value),
      deliveredQty: serializeScaledQuantity(deliveredRes.value),
      undeliveredQty: serializeScaledQuantity(undeliveredRes.value),
      pendingReturnQty: serializeScaledQuantity(pendingRetRes.value),
      verifiedReturnedQty: serializeScaledQuantity(verifiedRetRes.value),
      deliveryStatus: status,
      deliveryStatusEvidence: evRes.value,
      returnVerificationEvidenceRef,
      closingStockInferredFromOrderStatus: false,
      deliveryStatusProvesPhysicalReturn: false,
    }),
  };
}

// ---------------------------------------------------------------------------
// Public Validators: Request & Response DTOs
// ---------------------------------------------------------------------------

function validateVanLoadPolicyBundle(raw: unknown): VanLoadValidationResult<VanLoadPolicyBundle> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.PolicyPending, 'VanLoadPolicyBundle must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(
    raw,
    new Set([
      'vehicleCapacity',
      'vehicleRestriction',
      'driverAssignment',
      'partialLoad',
      'offlinePlan',
      'returnVerification',
      'batchEligibility',
    ]),
    'VanLoadPolicyBundle',
  );
  if (unknownErr) return unknownErr;

  const vc = validateVanLoadPolicyRef(raw.vehicleCapacity, 'vehicle_capacity_policy');
  if (!vc.valid) return vc;
  const vr = validateVanLoadPolicyRef(raw.vehicleRestriction, 'vehicle_restriction_policy');
  if (!vr.valid) return vr;
  const da = validateVanLoadPolicyRef(raw.driverAssignment, 'driver_assignment_policy');
  if (!da.valid) return da;
  const pl = validateVanLoadPolicyRef(raw.partialLoad, 'partial_load_policy');
  if (!pl.valid) return pl;
  const op = validateVanLoadPolicyRef(raw.offlinePlan, 'offline_plan_policy');
  if (!op.valid) return op;
  const rv = validateVanLoadPolicyRef(raw.returnVerification, 'return_verification_policy');
  if (!rv.valid) return rv;
  const be = validatePolicyReference(raw.batchEligibility, PlanningPolicyDomain.BatchEligibility);
  if (!be.valid) return fail(VanLoadErrorCode.PolicyPending, be.message);

  return {
    valid: true,
    value: Object.freeze({
      vehicleCapacity: vc.value,
      vehicleRestriction: vr.value,
      driverAssignment: da.value,
      partialLoad: pl.value,
      offlinePlan: op.value,
      returnVerification: rv.value,
      batchEligibility: be.value,
    }),
  };
}

function validatePendingTransfersNoDoubleCount(
  transfers: readonly PendingTransferEvidenceRef[],
  expectedTenantId: TenantId,
): VanLoadValidationFailure | null {
  const seenKeys = new Set<string>();
  const seenEvidenceIds = new Set<string>();
  for (const pt of transfers) {
    if ((pt.warehouse.tenantId as string) !== (expectedTenantId as string)) {
      return fail(VanLoadErrorCode.TenantMismatch, 'Pending transfer tenantId mismatch.');
    }
    const key = [
      pt.transferId as string,
      pt.direction,
      pt.warehouse.warehouseId as string,
      pt.productId as string,
    ].join('|');
    if (seenKeys.has(key)) {
      return fail(
        VanLoadErrorCode.DoubleCountingDetected,
        `Duplicate pending transfer evidence detected for "${key}".`,
      );
    }
    seenKeys.add(key);
    if (seenEvidenceIds.has(pt.evidenceId as string)) {
      return fail(
        VanLoadErrorCode.DoubleCountingDetected,
        `Duplicate pending transfer evidenceId "${pt.evidenceId}".`,
      );
    }
    seenEvidenceIds.add(pt.evidenceId as string);
  }
  return null;
}

export function validateVanLoadPlanRequest(
  raw: unknown,
): VanLoadValidationResult<VanLoadPlanRequestDto> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.ValidationError, 'VanLoadPlanRequestDto must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_VAN_LOAD_REQ_KEYS, 'VanLoadPlanRequestDto');
  if (unknownErr) return unknownErr;

  const planIdRes = validateStrictId(raw.planId, 'request.planId');
  if (!planIdRes.valid) return planIdRes;

  const ctxRes = validatePlanningEvaluationContext(raw.context);
  if (!ctxRes.valid) return fail(VanLoadErrorCode.ValidationError, ctxRes.message);
  const ctx = ctxRes.value;

  const whRes = validateWarehouseAttributionRef(raw.sourceWarehouse);
  if (!whRes.valid) return fail(VanLoadErrorCode.WarehouseMismatch, whRes.message);
  if ((whRes.value.tenantId as string) !== (ctx.tenantId as string)) {
    return fail(VanLoadErrorCode.TenantMismatch, 'sourceWarehouse tenantId mismatches context.');
  }

  const vehRes = validateVehicleReference(raw.vehicle, ctx.tenantId, ctx.evaluatedAt);
  if (!vehRes.valid) return vehRes;

  const drvRes = validateDriverAssignmentReference(
    raw.driverAssignment,
    ctx.tenantId,
    vehRes.value.vehicleRef.vehicleRefId,
    ctx.evaluatedAt,
  );
  if (!drvRes.valid) return drvRes;

  const specRes = validateVehicleCapacitySpec(
    raw.capacitySpec,
    ctx.tenantId,
    vehRes.value.vehicleRef.vehicleRefId,
    ctx.evaluatedAt,
  );
  if (!specRes.valid) return specRes;
  if ((specRes.value.capacitySpecId as string) !== (vehRes.value.capacitySpecId as string)) {
    return fail(
      VanLoadErrorCode.VehicleInvalid,
      'capacitySpec.capacitySpecId does not match vehicle.capacitySpecId.',
    );
  }

  if (!Array.isArray(raw.orderDemandLines) || raw.orderDemandLines.length === 0) {
    return fail(VanLoadErrorCode.OrderDemandInvalid, 'orderDemandLines must be a non-empty array.');
  }
  const orderDemandLines: OrderDemandLineRef[] = [];
  for (let i = 0; i < raw.orderDemandLines.length; i += 1) {
    const dRes = validateOrderDemandLineRef(raw.orderDemandLines[i], ctx.tenantId, ctx.evaluatedAt);
    if (!dRes.valid) return dRes;
    orderDemandLines.push(dRes.value);
  }

  if (!Array.isArray(raw.proposedLines)) {
    return fail(VanLoadErrorCode.ValidationError, 'proposedLines must be an array.');
  }
  const proposedLines: BatchLoadProposalLine[] = [];
  for (let i = 0; i < raw.proposedLines.length; i += 1) {
    const lRes = validateBatchLoadProposalLine(raw.proposedLines[i]);
    if (!lRes.valid) return lRes;
    proposedLines.push(lRes.value);
  }

  const availRes = validatePlanningEvidenceRecord(raw.availabilityEvidence, ctx.evaluatedAt, [
    'stock_projection',
    'batch_projection',
  ]);
  if (!availRes.valid) return fail(VanLoadErrorCode.MissingEvidence, availRes.message);
  const resEvRes = validatePlanningEvidenceRecord(raw.reservationEvidence, ctx.evaluatedAt, [
    'reservation_snapshot',
  ]);
  if (!resEvRes.valid) return fail(VanLoadErrorCode.MissingEvidence, resEvRes.message);
  const ptEvRes = validatePlanningEvidenceRecord(raw.pendingTransferEvidence, ctx.evaluatedAt, [
    'pending_transfer',
  ]);
  if (!ptEvRes.valid) return fail(VanLoadErrorCode.MissingEvidence, ptEvRes.message);

  if (!Array.isArray(raw.pendingTransfers)) {
    return fail(VanLoadErrorCode.ValidationError, 'pendingTransfers must be an array.');
  }
  const ptErr = validatePendingTransfersNoDoubleCount(
    raw.pendingTransfers as readonly PendingTransferEvidenceRef[],
    ctx.tenantId,
  );
  if (ptErr) return ptErr;

  let offlineContext: OfflinePlanningContext | null = null;
  if (raw.offlineContext !== null) {
    const offRes = validateOfflinePlanningContext(raw.offlineContext);
    if (!offRes.valid) return offRes;
    offlineContext = offRes.value;
  }

  const policiesRes = validateVanLoadPolicyBundle(raw.policies);
  if (!policiesRes.valid) return policiesRes;

  return {
    valid: true,
    value: Object.freeze({
      planId: asVanLoadPlanId(planIdRes.value),
      context: ctx,
      sourceWarehouse: whRes.value,
      vehicle: vehRes.value,
      driverAssignment: drvRes.value,
      capacitySpec: specRes.value,
      orderDemandLines: Object.freeze(orderDemandLines),
      proposedLines: Object.freeze(proposedLines),
      availabilityEvidence: availRes.value,
      reservationEvidence: resEvRes.value,
      pendingTransfers: Object.freeze([...(raw.pendingTransfers as readonly PendingTransferEvidenceRef[])]),
      pendingTransferEvidence: ptEvRes.value,
      offlineContext,
      policies: policiesRes.value,
    }),
  };
}

export function validateVanLoadPlanResponse(
  raw: unknown,
): VanLoadValidationResult<VanLoadPlanResponseDto> {
  if (!isPlainObject(raw)) {
    return fail(VanLoadErrorCode.ValidationError, 'VanLoadPlanResponseDto must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_VAN_LOAD_RES_KEYS, 'VanLoadPlanResponseDto');
  if (unknownErr) return unknownErr;

  const flagErr = validateVanLoadNonAuthorityFlags(raw, 'VanLoadPlanResponseDto');
  if (flagErr) return flagErr;

  const planIdRes = validateStrictId(raw.planId, 'response.planId');
  if (!planIdRes.valid) return planIdRes;

  const ctxRes = validatePlanningEvaluationContext(raw.context);
  if (!ctxRes.valid) return fail(VanLoadErrorCode.ValidationError, ctxRes.message);
  const ctx = ctxRes.value;

  if (typeof raw.outcome !== 'string' || !VALID_OUTCOMES.has(raw.outcome)) {
    return fail(VanLoadErrorCode.OutcomeInconsistency, 'Invalid response outcome.');
  }
  const outcome = raw.outcome as PlanningOutcome;

  const whRes = validateWarehouseAttributionRef(raw.sourceWarehouse);
  if (!whRes.valid) return fail(VanLoadErrorCode.WarehouseMismatch, whRes.message);
  if ((whRes.value.tenantId as string) !== (ctx.tenantId as string)) {
    return fail(VanLoadErrorCode.TenantMismatch, 'sourceWarehouse tenantId mismatches context.');
  }

  const vehRes = validateVehicleReference(raw.vehicle, ctx.tenantId, ctx.evaluatedAt);
  if (!vehRes.valid) return vehRes;

  const drvRes = validateDriverAssignmentReference(
    raw.driverAssignment,
    ctx.tenantId,
    vehRes.value.vehicleRef.vehicleRefId,
    ctx.evaluatedAt,
  );
  if (!drvRes.valid) return drvRes;

  if (!Array.isArray(raw.proposedLines)) {
    return fail(VanLoadErrorCode.ValidationError, 'proposedLines must be an array.');
  }
  const proposedLines: BatchLoadProposalLine[] = [];
  for (let i = 0; i < raw.proposedLines.length; i += 1) {
    const lRes = validateBatchLoadProposalLine(raw.proposedLines[i]);
    if (!lRes.valid) return lRes;
    proposedLines.push(lRes.value);
  }

  if (!Array.isArray(raw.orderCoverage)) {
    return fail(VanLoadErrorCode.ValidationError, 'orderCoverage must be an array.');
  }
  const orderCoverage: OrderCoverageLineSummary[] = [];
  for (let i = 0; i < raw.orderCoverage.length; i += 1) {
    const c = raw.orderCoverage[i];
    if (!isPlainObject(c)) {
      return fail(VanLoadErrorCode.ValidationError, `orderCoverage[${i}] must be a plain object.`);
    }
    const cUnknown = assertAllowedKeys(c, ALLOWED_COVERAGE_KEYS, `orderCoverage[${i}]`);
    if (cUnknown) return cUnknown;
    const oId = validateStrictId(c.orderId, `orderCoverage[${i}].orderId`);
    if (!oId.valid) return oId;
    const olId = validateStrictId(c.orderLineId, `orderCoverage[${i}].orderLineId`);
    if (!olId.valid) return olId;
    const pId = validateStrictId(c.productId, `orderCoverage[${i}].productId`);
    if (!pId.valid) return pId;
    const req = validatePositiveQty(c.requestedQty, `orderCoverage[${i}].requestedQty`);
    if (!req.valid) return req;
    const prop = validateNonNegativeQty(c.proposedLoadQty, `orderCoverage[${i}].proposedLoadQty`);
    if (!prop.valid) return prop;
    const elig = validateNonNegativeQty(c.eligibleQty, `orderCoverage[${i}].eligibleQty`);
    if (!elig.valid) return elig;
    const blk = validateNonNegativeQty(c.blockedQty, `orderCoverage[${i}].blockedQty`);
    if (!blk.valid) return blk;
    const rem = validateNonNegativeQty(
      c.remainingUnfulfilledQty,
      `orderCoverage[${i}].remainingUnfulfilledQty`,
    );
    if (!rem.valid) return rem;
    if (typeof c.isPartialLoad !== 'boolean') {
      return fail(VanLoadErrorCode.ValidationError, `orderCoverage[${i}].isPartialLoad must be boolean.`);
    }
    if (prop.value > elig.value) {
      return fail(
        VanLoadErrorCode.DemandQuantityMismatch,
        `orderCoverage[${i}]: proposedLoadQty cannot exceed evidence-supported eligibleQty.`,
      );
    }
    if (addQuantity(elig.value, blk.value) > req.value) {
      return fail(
        VanLoadErrorCode.DemandQuantityMismatch,
        `orderCoverage[${i}]: eligibleQty + blockedQty cannot exceed requestedQty.`,
      );
    }
    if (addQuantity(prop.value, rem.value) !== req.value) {
      return fail(VanLoadErrorCode.DemandQuantityMismatch, `orderCoverage[${i}]: proposed + remaining !== requested.`);
    }
    orderCoverage.push(
      Object.freeze({
        orderId: oId.value as OrderReferenceId,
        orderLineId: asOrderLineRefId(olId.value),
        productId: pId.value as ProductId,
        requestedQty: serializeScaledQuantity(req.value),
        proposedLoadQty: serializeScaledQuantity(prop.value),
        eligibleQty: serializeScaledQuantity(elig.value),
        blockedQty: serializeScaledQuantity(blk.value),
        remainingUnfulfilledQty: serializeScaledQuantity(rem.value),
        isPartialLoad: c.isPartialLoad,
      }),
    );
  }

  if (!Array.isArray(raw.capacityUtilization)) {
    return fail(VanLoadErrorCode.ValidationError, 'capacityUtilization must be an array.');
  }
  const capacityUtilization: CapacityUtilizationSummary[] = [];
  const allowedCapUtilKeys = new Set([
    'dimension',
    'unitId',
    'unitCode',
    'unitDimension',
    'totalLoadValue',
    'maxLimit',
    'remainingCapacity',
    'exceeded',
    'status',
  ]);
  const validCapUtilStatuses = new Set<string>([
    'WITHIN_LIMIT',
    'EXCEEDED',
    'MISSING_LIMIT',
    'MISSING_MEASUREMENT',
  ]);
  for (let i = 0; i < raw.capacityUtilization.length; i += 1) {
    const item = raw.capacityUtilization[i];
    if (!isPlainObject(item)) {
      return fail(
        VanLoadErrorCode.ValidationError,
        `capacityUtilization[${i}] must be a plain object.`,
      );
    }
    const itemUnknown = assertAllowedKeys(
      item,
      allowedCapUtilKeys,
      `capacityUtilization[${i}]`,
    );
    if (itemUnknown) return itemUnknown;
    if (typeof item.dimension !== 'string' || !VALID_CAPACITY_DIMENSIONS.has(item.dimension)) {
      return fail(
        VanLoadErrorCode.CapacityDimensionMismatch,
        `Invalid dimension at capacityUtilization[${i}].`,
      );
    }
    const dimension = item.dimension as CapacityDimension;
    if (typeof item.unitDimension !== 'string' || !VALID_UNIT_DIMENSIONS.has(item.unitDimension)) {
      return fail(
        VanLoadErrorCode.CapacityDimensionMismatch,
        `Invalid unitDimension at capacityUtilization[${i}].`,
      );
    }
    const unitDimension = item.unitDimension as UnitDimension;
    const dimErr = validateDimensionUnitCompatibility(
      dimension,
      unitDimension,
      `capacityUtilization[${i}]`,
    );
    if (dimErr) return dimErr;
    const unitIdRes = validateStrictId(item.unitId, `capacityUtilization[${i}].unitId`);
    if (!unitIdRes.valid) return unitIdRes;
    const unitCodeRes = validateCode(item.unitCode, `capacityUtilization[${i}].unitCode`);
    if (!unitCodeRes.valid) return unitCodeRes;
    if (typeof item.status !== 'string' || !validCapUtilStatuses.has(item.status)) {
      return fail(
        VanLoadErrorCode.ValidationError,
        `Invalid status at capacityUtilization[${i}].`,
      );
    }
    const status = item.status as CapacityUtilizationSummary['status'];

    let totalLoadValue: string | null = null;
    if (item.totalLoadValue !== null) {
      const tRes = validateNonNegativeQty(item.totalLoadValue, `capacityUtilization[${i}].totalLoadValue`);
      if (!tRes.valid) return tRes;
      totalLoadValue = serializeScaledQuantity(tRes.value);
    }
    let maxLimit: string | null = null;
    if (item.maxLimit !== null) {
      const mRes = validateNonNegativeQty(item.maxLimit, `capacityUtilization[${i}].maxLimit`);
      if (!mRes.valid) return mRes;
      maxLimit = serializeScaledQuantity(mRes.value);
    }
    let remainingCapacity: string | null = null;
    if (item.remainingCapacity !== null) {
      const rRes = validateNonNegativeQty(item.remainingCapacity, `capacityUtilization[${i}].remainingCapacity`);
      if (!rRes.valid) return rRes;
      remainingCapacity = serializeScaledQuantity(rRes.value);
    }
    if (item.exceeded !== null && typeof item.exceeded !== 'boolean') {
      return fail(
        VanLoadErrorCode.ValidationError,
        `capacityUtilization[${i}].exceeded must be boolean or null.`,
      );
    }
    const exceeded = item.exceeded;
    if (status === 'WITHIN_LIMIT') {
      if (totalLoadValue === null || maxLimit === null || remainingCapacity === null || exceeded !== false) {
        return fail(
          VanLoadErrorCode.ValidationError,
          `capacityUtilization[${i}]: WITHIN_LIMIT requires non-null quantities and exceeded: false.`,
        );
      }
      if (BigInt(totalLoadValue) > BigInt(maxLimit)) {
        return fail(
          VanLoadErrorCode.CapacityExceeded,
          `capacityUtilization[${i}]: WITHIN_LIMIT contradicts totalLoadValue > maxLimit.`,
        );
      }
    } else if (status === 'EXCEEDED') {
      if (totalLoadValue === null || maxLimit === null || remainingCapacity !== null || exceeded !== true) {
        return fail(
          VanLoadErrorCode.ValidationError,
          `capacityUtilization[${i}]: EXCEEDED requires totalLoadValue/maxLimit, remainingCapacity: null, and exceeded: true.`,
        );
      }
      if (BigInt(totalLoadValue) <= BigInt(maxLimit)) {
        return fail(
          VanLoadErrorCode.ValidationError,
          `capacityUtilization[${i}]: EXCEEDED contradicts totalLoadValue <= maxLimit.`,
        );
      }
    } else if (status === 'MISSING_LIMIT') {
      if (maxLimit !== null || remainingCapacity !== null || exceeded !== null) {
        return fail(
          VanLoadErrorCode.CapacityLimitMissing,
          `capacityUtilization[${i}]: MISSING_LIMIT requires maxLimit, remainingCapacity, and exceeded to be null.`,
        );
      }
    } else if (status === 'MISSING_MEASUREMENT') {
      if (totalLoadValue !== null || remainingCapacity !== null || exceeded !== null) {
        return fail(
          VanLoadErrorCode.CapacityMeasurementMissing,
          `capacityUtilization[${i}]: MISSING_MEASUREMENT requires totalLoadValue, remainingCapacity, and exceeded to be null.`,
        );
      }
    }
    capacityUtilization.push(
      Object.freeze({
        dimension,
        unitId: unitIdRes.value as UnitId,
        unitCode: unitCodeRes.value,
        unitDimension,
        totalLoadValue,
        maxLimit,
        remainingCapacity,
        exceeded,
        status,
      }),
    );
  }

  let offlineContext: OfflinePlanningContext | null = null;
  if (raw.offlineContext !== null) {
    const offRes = validateOfflinePlanningContext(raw.offlineContext);
    if (!offRes.valid) return offRes;
    offlineContext = offRes.value;
  }

  if (!Array.isArray(raw.deliveryReconciliations)) {
    return fail(VanLoadErrorCode.ValidationError, 'deliveryReconciliations must be an array.');
  }
  const deliveryReconciliations: DeliveryAndReturnReconciliationRef[] = [];
  for (let i = 0; i < raw.deliveryReconciliations.length; i += 1) {
    const drRes = validateDeliveryReturnReconciliation(
      raw.deliveryReconciliations[i],
      ctx.tenantId,
      vehRes.value.vehicleRef.vehicleRefId,
      ctx.evaluatedAt,
    );
    if (!drRes.valid) return drRes;
    deliveryReconciliations.push(drRes.value);
  }

  if (!isPlainObject(raw.evidenceSummary)) {
    return fail(VanLoadErrorCode.ValidationError, 'evidenceSummary must be a plain object.');
  }
  if (
    typeof raw.evidenceSummary.completeness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.evidenceSummary.completeness) ||
    typeof raw.evidenceSummary.freshness !== 'string' ||
    !VALID_EVIDENCE_CONDITIONS.has(raw.evidenceSummary.freshness)
  ) {
    return fail(VanLoadErrorCode.ValidationError, 'Invalid evidenceSummary conditions.');
  }
  const completeness = raw.evidenceSummary.completeness as EvidenceCondition;
  const freshness = raw.evidenceSummary.freshness as EvidenceCondition;

  if (!Array.isArray(raw.reasons)) {
    return fail(VanLoadErrorCode.ValidationError, 'reasons must be an array.');
  }
  const reasons: VanLoadReasonEntry[] = [];
  for (let i = 0; i < raw.reasons.length; i += 1) {
    const r = raw.reasons[i];
    if (!isPlainObject(r)) {
      return fail(VanLoadErrorCode.ValidationError, `reasons[${i}] must be a plain object.`);
    }
    if (typeof r.code !== 'string' || !VALID_ERROR_CODES.has(r.code)) {
      return fail(VanLoadErrorCode.ValidationError, `Invalid reason code at reasons[${i}].`);
    }
    if (typeof r.severity !== 'string' || !VALID_SEVERITIES.has(r.severity)) {
      return fail(VanLoadErrorCode.ValidationError, `Invalid severity at reasons[${i}].`);
    }
    const msgRes = validateText(r.message, `reasons[${i}].message`);
    if (!msgRes.valid) return msgRes;
    if (!Array.isArray(r.evidenceIds)) {
      return fail(VanLoadErrorCode.ValidationError, `reasons[${i}].evidenceIds must be an array.`);
    }
    const evidenceIds: string[] = [];
    for (const eid of r.evidenceIds) {
      const eidRes = validateStrictId(eid, `reasons[${i}].evidenceId`);
      if (!eidRes.valid) return eidRes;
      evidenceIds.push(eidRes.value);
    }
    let policyId: string | null = null;
    if (r.policyId !== null) {
      const pRes = validateStrictId(r.policyId, `reasons[${i}].policyId`);
      if (!pRes.valid) return pRes;
      policyId = pRes.value;
    }
    reasons.push(
      Object.freeze({
        code: r.code as VanLoadErrorCode,
        severity: r.severity as 'blocking' | 'warning' | 'info',
        message: msgRes.value,
        evidenceIds: Object.freeze(evidenceIds),
        policyId,
      }),
    );
  }

  // Outcome truthfulness guards (never claim READY_FOR_REVIEW when unsafe!).
  if (outcome === PlanningOutcome.ReadyForReview) {
    if (vehRes.value.operationalStatus !== 'active') {
      return fail(
        VanLoadErrorCode.OutcomeInconsistency,
        'READY_FOR_REVIEW cannot be returned when vehicle operationalStatus is not active.',
      );
    }
    if (drvRes.value.assignmentStatus !== 'assigned') {
      return fail(
        VanLoadErrorCode.OutcomeInconsistency,
        'READY_FOR_REVIEW cannot be returned when driver assignmentStatus is not assigned.',
      );
    }
    if (
      completeness !== EvidenceCondition.Verified ||
      freshness !== EvidenceCondition.Verified
    ) {
      return fail(
        VanLoadErrorCode.OutcomeInconsistency,
        'READY_FOR_REVIEW requires VERIFIED evidence completeness and freshness.',
      );
    }
    if (offlineContext && (offlineContext.isOfflineProposal || offlineContext.revalidationRequired)) {
      return fail(
        VanLoadErrorCode.OfflineRevalidationRequired,
        'Offline proposal requiring revalidation cannot claim READY_FOR_REVIEW.',
      );
    }
    if (capacityUtilization.some((u) => u.status !== 'WITHIN_LIMIT')) {
      return fail(
        VanLoadErrorCode.OutcomeInconsistency,
        'READY_FOR_REVIEW cannot be returned with exceeded or missing capacity checks.',
      );
    }
    if (reasons.some((r) => r.severity === 'blocking')) {
      return fail(
        VanLoadErrorCode.OutcomeInconsistency,
        'READY_FOR_REVIEW cannot contain blocking reasons.',
      );
    }
  } else {
    if (reasons.length === 0) {
      return fail(
        VanLoadErrorCode.OutcomeInconsistency,
        `Non-ready outcome "${outcome}" must include at least one reason entry.`,
      );
    }
    for (const line of proposedLines) {
      if (line.proposedLoadQty !== '0') {
        return fail(
          VanLoadErrorCode.OutcomeInconsistency,
          `Non-ready outcome "${outcome}" cannot carry positive proposedLoadQty on line "${line.loadLineId}".`,
        );
      }
    }
    for (const cov of orderCoverage) {
      if (cov.proposedLoadQty !== '0') {
        return fail(
          VanLoadErrorCode.OutcomeInconsistency,
          `Non-ready outcome "${outcome}" cannot carry positive proposedLoadQty in orderCoverage for "${cov.orderId}/${cov.orderLineId}".`,
        );
      }
    }
  }

  return {
    valid: true,
    value: Object.freeze({
      planId: asVanLoadPlanId(planIdRes.value),
      context: ctx,
      outcome,
      sourceWarehouse: whRes.value,
      vehicle: vehRes.value,
      driverAssignment: drvRes.value,
      proposedLines: Object.freeze(proposedLines),
      orderCoverage: Object.freeze(orderCoverage),
      capacityUtilization: Object.freeze([...capacityUtilization]),
      offlineContext,
      deliveryReconciliations: Object.freeze(deliveryReconciliations),
      evidenceSummary: Object.freeze({ completeness, freshness }),
      reasons: Object.freeze(reasons),
      requiresHumanReview: true,
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchManifest: false,
      isDispatchAuthorized: false,
      establishesVehicleCustody: false,
      isInventoryPosted: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    }),
  };
}

// ---------------------------------------------------------------------------
// Public Cross-Domain Consistency Validator (All 6 Relationships A–F)
// ---------------------------------------------------------------------------

export function validateVanLoadCrossDomainConsistency(
  input: VanLoadCrossDomainInput,
): VanLoadCrossDomainReport {
  const violations: VanLoadCrossDomainViolation[] = [];
  const push = (
    relation: VanLoadCrossDomainRelation,
    code: VanLoadErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ): void => {
    violations.push(Object.freeze({ relation, code, message, ...(details ? { details } : {}) }));
  };

  const { plan, orderDemandLines, capacitySpec } = input;
  const tenantId = plan.context.tenantId;

  // --- (A) Order Demand & Load ---
  if (plan.vehicle.operationalStatus !== 'active' && plan.outcome === PlanningOutcome.ReadyForReview) {
    push(
      'order_demand_and_load',
      VanLoadErrorCode.VehicleUnavailable,
      `Vehicle is "${plan.vehicle.operationalStatus}" and cannot be ready for load review.`,
    );
  }
  if (
    plan.driverAssignment.assignmentStatus !== 'assigned' &&
    plan.outcome === PlanningOutcome.ReadyForReview
  ) {
    push(
      'order_demand_and_load',
      VanLoadErrorCode.DriverAssignmentInactive,
      `Driver assignment is "${plan.driverAssignment.assignmentStatus}".`,
    );
  }
  for (const d of orderDemandLines) {
    if ((d.tenantId as string) !== (tenantId as string)) {
      push('order_demand_and_load', VanLoadErrorCode.TenantMismatch, `Order line "${d.orderLineId}" tenant mismatch.`);
    }
    if (d.demandEvidence.freshness === EvidenceCondition.Stale && plan.outcome === PlanningOutcome.ReadyForReview) {
      push('order_demand_and_load', VanLoadErrorCode.StaleEvidence, `Order demand "${d.orderId}/${d.orderLineId}" evidence is STALE.`);
    }
  }
  const covRes = validateOrderDemandCoverage(orderDemandLines, plan.proposedLines);
  if (!covRes.valid) {
    push('order_demand_and_load', covRes.code, covRes.message);
  }

  // --- (B) Stock Availability & Batch Evidence ---
  const ptErr = validatePendingTransfersNoDoubleCount(input.pendingTransfers, tenantId);
  if (ptErr) {
    push('stock_availability_and_batch_evidence', ptErr.code, ptErr.message);
  }
  if (
    plan.outcome === PlanningOutcome.ReadyForReview &&
    (input.availabilityEvidence.completeness !== EvidenceCondition.Verified ||
      input.availabilityEvidence.freshness !== EvidenceCondition.Verified ||
      input.reservationEvidence.completeness !== EvidenceCondition.Verified ||
      input.reservationEvidence.freshness !== EvidenceCondition.Verified ||
      input.pendingTransferEvidence.completeness !== EvidenceCondition.Verified ||
      input.pendingTransferEvidence.freshness !== EvidenceCondition.Verified)
  ) {
    push(
      'stock_availability_and_batch_evidence',
      VanLoadErrorCode.StaleEvidence,
      'READY_FOR_REVIEW requires VERIFIED availability, reservation, and pending-transfer evidence.',
    );
  }
  const seenLinePos = new Set<string>();
  for (const line of plan.proposedLines) {
    if (line.availabilityEvidenceRef !== input.availabilityEvidence.evidenceId) {
      push(
        'stock_availability_and_batch_evidence',
        VanLoadErrorCode.MissingEvidence,
        `Load line "${line.loadLineId}" availabilityEvidenceRef does not match supplied availabilityEvidence.`,
      );
    }
    if (
      line.reservationEvidenceRef !== null &&
      line.reservationEvidenceRef !== input.reservationEvidence.evidenceId
    ) {
      push(
        'stock_availability_and_batch_evidence',
        VanLoadErrorCode.MissingEvidence,
        `Load line "${line.loadLineId}" reservationEvidenceRef does not match supplied reservationEvidence.`,
      );
    }
    if (
      line.pendingTransferEvidenceRef !== null &&
      line.pendingTransferEvidenceRef !== input.pendingTransferEvidence.evidenceId
    ) {
      push(
        'stock_availability_and_batch_evidence',
        VanLoadErrorCode.MissingEvidence,
        `Load line "${line.loadLineId}" pendingTransferEvidenceRef does not match supplied pendingTransferEvidence.`,
      );
    }
    const lineAllocKey = `${line.orderId}|${line.orderLineId}|${positionKey(line.position)}`;
    if (seenLinePos.has(lineAllocKey)) {
      push(
        'stock_availability_and_batch_evidence',
        VanLoadErrorCode.DoubleCountingDetected,
        `Duplicate proposal for same order line and batch position "${lineAllocKey}".`,
      );
    }
    seenLinePos.add(lineAllocKey);
  }

  // --- (C) Vehicle Capacity & Load ---
  if ((capacitySpec.tenantId as string) !== (tenantId as string)) {
    push('vehicle_capacity_and_load', VanLoadErrorCode.TenantMismatch, 'capacitySpec tenant mismatch.');
  }
  if ((capacitySpec.vehicleRefId as string) !== (plan.vehicle.vehicleRef.vehicleRefId as string)) {
    push('vehicle_capacity_and_load', VanLoadErrorCode.VehicleIdentityConfusion, 'capacitySpec vehicleRefId mismatch.');
  }
  if ((capacitySpec.capacitySpecId as string) !== (plan.vehicle.capacitySpecId as string)) {
    push('vehicle_capacity_and_load', VanLoadErrorCode.VehicleInvalid, 'capacitySpec ID mismatch.');
  }
  const capRes = evaluateCapacityUtilization(capacitySpec, plan.proposedLines);
  if (!capRes.valid) {
    push('vehicle_capacity_and_load', capRes.code, capRes.message);
  } else {
    for (const u of capRes.value) {
      if (u.status === 'EXCEEDED') {
        push(
          'vehicle_capacity_and_load',
          VanLoadErrorCode.CapacityExceeded,
          `Vehicle capacity exceeded for dimension "${u.dimension}" (${u.totalLoadValue} > ${u.maxLimit} ${u.unitCode}).`,
        );
      } else if (u.status === 'MISSING_LIMIT') {
        push(
          'vehicle_capacity_and_load',
          VanLoadErrorCode.CapacityLimitMissing,
          `Vehicle capacity limit missing/unknown for dimension "${u.dimension}".`,
        );
      } else if (u.status === 'MISSING_MEASUREMENT') {
        push(
          'vehicle_capacity_and_load',
          VanLoadErrorCode.CapacityMeasurementMissing,
          `Load measurement missing/unknown for dimension "${u.dimension}".`,
        );
      }
    }
  }

  if ((capacitySpec.policyRef.policyId as string) !== (plan.vehicle.capacityPolicyRef.policyId as string) || capacitySpec.policyRef.version !== plan.vehicle.capacityPolicyRef.version) {
    push(
      'vehicle_capacity_and_load',
      VanLoadErrorCode.PolicyPending,
      'capacitySpec.policyRef does not match vehicle.capacityPolicyRef ID/version.',
    );
  }

  // --- (D) Vehicle & Custody (Referencing P3.7.2-B Without Reimplementing) ---
  if (
    (plan.driverAssignment.vehicleRefId as string) === (plan.driverAssignment.driverActorId as string) ||
    (plan.driverAssignment.vehicleRefId as string) ===
      (plan.driverAssignment.custodianRef.custodianRefId as string)
  ) {
    push(
      'vehicle_and_custody',
      VanLoadErrorCode.VehicleIdentityConfusion,
      'Vehicle reference cannot be conflated with driver or custodian identity.',
    );
  }
  if (input.custodySnapshots) {
    for (const snap of input.custodySnapshots) {
      if ((snap.tenantId as string) !== (tenantId as string)) {
        push('vehicle_and_custody', VanLoadErrorCode.TenantMismatch, `Custody snapshot "${snap.chainId}" tenant mismatch.`);
      }
      if (
        snap.currentStage === CustodyStage.InVehicleCustody &&
        !snap.physicalHandoverProven
      ) {
        push(
          'vehicle_and_custody',
          VanLoadErrorCode.CustodyMismatch,
          `Custody snapshot "${snap.chainId}" claims IN_VEHICLE_CUSTODY without physicalHandoverProven.`,
        );
      }
      if (
        snap.currentVehicleRef !== null &&
        (snap.currentVehicleRef.vehicleRefId as string) !==
          (plan.vehicle.vehicleRef.vehicleRefId as string)
      ) {
        push(
          'vehicle_and_custody',
          VanLoadErrorCode.VehicleIdentityConfusion,
          `Custody snapshot "${snap.chainId}" references a different vehicleRefId.`,
        );
      }
      if (
        snap.currentVehicleRef !== null &&
        (snap.currentVehicleRef.vehicleRefId as string) ===
          (snap.currentCustodian.custodianRefId as string)
      ) {
        push(
          'vehicle_and_custody',
          VanLoadErrorCode.VehicleIdentityConfusion,
          `Custody snapshot "${snap.chainId}" conflates vehicleRefId with currentCustodian.`,
        );
      }
      // D-02: Preserve batch, trackingMode, baseUnitId, and expiryDate consistency vs linked load lines.
      const linkedLines = plan.proposedLines.filter((line) => {
        if (line.transferRef !== null) {
          const sameTransferLine =
            (line.transferRef.transferId as string) === (snap.transferId as string) &&
            (line.transferRef.transferLineId as string) === (snap.position.transferLineId as string);
          if (!sameTransferLine) return false;
          if (
            line.transferRef.transferAllocationId !== null &&
            (line.transferRef.transferAllocationId as string) !== (snap.position.allocationId as string)
          ) {
            return false;
          }
          return true;
        }
        return (line.position.productId as string) === (snap.position.productId as string);
      });
      for (const line of linkedLines) {
        if (
          line.position.trackingMode !== snap.position.trackingMode ||
          (line.position.productId as string) !== (snap.position.productId as string) ||
          (line.position.baseUnitId as string) !== (snap.position.baseUnitId as string) ||
          (line.position.batchId as string | null) !== (snap.position.batchId as string | null) ||
          line.position.expiryDate !== snap.position.expiryDate
        ) {
          push(
            'vehicle_and_custody',
            VanLoadErrorCode.BatchIdentityMismatch,
            `Custody snapshot "${snap.chainId}" position/batch/expiry mismatches load line "${line.loadLineId}".`,
          );
        }
      }
    }
  }

  // --- (E) Transfer & Replenishment Integration (Referencing C1 & A) ---
  const tPlanMap = new Map<string, TransferPlanResponseDto>();
  if (input.transferPlans) {
    for (const tp of input.transferPlans) {
      const v = validateTransferPlanResponse(tp);
      if (!v.valid) {
        push('transfer_and_replenishment_integration', VanLoadErrorCode.TransferIntegrationMismatch, v.message);
        continue;
      }
      if ((tp.context.tenantId as string) !== (tenantId as string)) {
        push('transfer_and_replenishment_integration', VanLoadErrorCode.TenantMismatch, `TransferPlan "${tp.planId}" tenant mismatch.`);
      }
      tPlanMap.set(tp.planId as string, tp);
    }
  }

  const rPlanMap = new Map<string, ReplenishmentPlanResponseDto>();
  if (input.replenishmentPlans) {
    for (const rp of input.replenishmentPlans) {
      const v = validateReplenishmentPlanResponse(rp);
      if (!v.valid) {
        push('transfer_and_replenishment_integration', VanLoadErrorCode.TransferIntegrationMismatch, v.message);
        continue;
      }
      if ((rp.context.tenantId as string) !== (tenantId as string)) {
        push('transfer_and_replenishment_integration', VanLoadErrorCode.TenantMismatch, `ReplenishmentPlan "${rp.planId}" tenant mismatch.`);
      }
      rPlanMap.set(rp.planId as string, rp);
    }
  }

  const transferMap = new Map<string, TransferAggregate>();
  if (input.transfers) {
    for (const tr of input.transfers) {
      if ((tr.identity.tenantId as string) !== (tenantId as string)) {
        push('transfer_and_replenishment_integration', VanLoadErrorCode.TenantMismatch, `Transfer "${tr.identity.transferId}" tenant mismatch.`);
      }
      transferMap.set(tr.identity.transferId as string, tr);
    }
  }

  for (const line of plan.proposedLines) {
    if (line.c1PlanRef !== null) {
      if (line.c1PlanRef.planKind === 'transfer') {
        const tp = tPlanMap.get(line.c1PlanRef.planId);
        if (tp && tp.outcome !== line.c1PlanRef.outcome) {
          push(
            'transfer_and_replenishment_integration',
            VanLoadErrorCode.TransferIntegrationMismatch,
            `Load line "${line.loadLineId}" c1PlanRef outcome mismatches TransferPlan "${tp.planId}".`,
          );
        }
        if (tp && tp.outcome !== PlanningOutcome.ReadyForReview && plan.outcome === PlanningOutcome.ReadyForReview) {
          push(
            'transfer_and_replenishment_integration',
            VanLoadErrorCode.TransferIntegrationMismatch,
            `Load line "${line.loadLineId}" depends on non-ready TransferPlan "${tp.planId}" (${tp.outcome}).`,
          );
        }
        // D-03: Compare BatchEligibility policy ID/version when C2 policy reference is provided.
        if (tp && input.batchEligibilityPolicy) {
          const tpBatchPol = tp.policyRefs.find(
            (p) => p.policyDomain === PlanningPolicyDomain.BatchEligibility,
          );
          if (
            tpBatchPol &&
            ((tpBatchPol.policyId as string) !== (input.batchEligibilityPolicy.policyId as string) ||
              tpBatchPol.version !== input.batchEligibilityPolicy.version)
          ) {
            push(
              'transfer_and_replenishment_integration',
              VanLoadErrorCode.PolicyPending,
              `TransferPlan "${tp.planId}" batchEligibility policy (${tpBatchPol.policyId}@${String(tpBatchPol.version)}) conflicts with C2 policy (${input.batchEligibilityPolicy.policyId}@${String(input.batchEligibilityPolicy.version)}).`,
            );
          }
        }
      } else {
        const rp = rPlanMap.get(line.c1PlanRef.planId);
        if (rp && rp.outcome !== line.c1PlanRef.outcome) {
          push(
            'transfer_and_replenishment_integration',
            VanLoadErrorCode.TransferIntegrationMismatch,
            `Load line "${line.loadLineId}" c1PlanRef outcome mismatches ReplenishmentPlan "${rp.planId}".`,
          );
        }
        // D-04: Mirror TransferPlan non-ready guard for ReplenishmentPlan.
        if (rp && rp.outcome !== PlanningOutcome.ReadyForReview && plan.outcome === PlanningOutcome.ReadyForReview) {
          push(
            'transfer_and_replenishment_integration',
            VanLoadErrorCode.TransferIntegrationMismatch,
            `Load line "${line.loadLineId}" depends on non-ready ReplenishmentPlan "${rp.planId}" (${rp.outcome}).`,
          );
        }
      }
    }
    if (line.transferRef !== null) {
      const tr = transferMap.get(line.transferRef.transferId as string);
      if (tr) {
        if (isPreDispatchTransferStatus(tr.status) && plan.outcome === PlanningOutcome.ReadyForReview) {
          push(
            'transfer_and_replenishment_integration',
            VanLoadErrorCode.TransferIntegrationMismatch,
            `Load line "${line.loadLineId}" treats pre-dispatch transfer "${tr.identity.transferId}" (${tr.status}) as load-ready.`,
          );
        }
        const trLine = tr.lines.find((l) => (l.lineId as string) === (line.transferRef!.transferLineId as string));
        if (!trLine) {
          push(
            'transfer_and_replenishment_integration',
            VanLoadErrorCode.TransferIntegrationMismatch,
            `Load line "${line.loadLineId}" references unknown transferLineId "${line.transferRef.transferLineId}".`,
          );
        } else if ((trLine.productId as string) !== (line.position.productId as string)) {
          push(
            'transfer_and_replenishment_integration',
            VanLoadErrorCode.BatchIdentityMismatch,
            `Load line "${line.loadLineId}" productId mismatches transfer line "${trLine.lineId}".`,
          );
        }
      }
    }
  }

  // --- (F) Delivery & Returns ---
  const proposedByOrderLinePos = new Map<string, ScaledQuantity>();
  for (const line of plan.proposedLines) {
    const key = `${line.orderId}|${line.orderLineId}|${positionKey(line.position)}`;
    const prev = proposedByOrderLinePos.get(key) ?? asScaledQuantity(0n);
    const pRes = validateNonNegativeQty(line.proposedLoadQty, `line[${line.loadLineId}].proposedLoadQty`);
    if (pRes.valid) {
      proposedByOrderLinePos.set(key, addQuantity(prev, pRes.value));
    }
  }

  for (const dr of plan.deliveryReconciliations) {
    const key = `${dr.orderId}|${dr.orderLineId}|${positionKey(dr.position)}`;
    const proposed = proposedByOrderLinePos.get(key);
    const plannedRes = validateNonNegativeQty(dr.plannedLoadQty, `delivery[${dr.deliveryRefId}].plannedLoadQty`);
    if (proposed === undefined) {
      push(
        'delivery_and_returns',
        VanLoadErrorCode.DeliveryReconciliationInvalid,
        `Delivery reconciliation "${dr.deliveryRefId}" does not match any proposed load line.`,
      );
    } else if (plannedRes.valid && plannedRes.value !== proposed) {
      push(
        'delivery_and_returns',
        VanLoadErrorCode.DeliveryReconciliationInvalid,
        `Delivery reconciliation "${dr.deliveryRefId}" plannedLoadQty mismatches proposed load quantity.`,
      );
    }
  }

  return Object.freeze({
    valid: violations.length === 0,
    violations: Object.freeze(violations),
  });
}

// Re-export convenient type aliases so consumers import C2 cleanly
export type { BatchId, OrderReferenceId, PendingTransferEvidenceRef, PlanningEvidenceId, PolicyId, VehicleRefId };
