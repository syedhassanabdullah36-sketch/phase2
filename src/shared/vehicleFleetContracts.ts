/**
 * P9.03 — Deterministic Vehicle Registry & Fleet Assignment Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts implementing the
 * `p9.fleet` and `p9.assignment` domains grounded in P9.01 and following
 * P9.02 conventions (`src/shared/vanSalesContracts.ts`).
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - P3.2 Catalogue Taxonomy: `UnitId`, `UnitDimension` (`./catalogueTaxonomy.ts`)
 * - P3.6 Warehouse: `WarehouseId` (`./warehouse.ts`)
 * - P3.7.2-B Custody: `VehicleRefId`, `VehicleCustodyReference`, `ResponsibleCustodian` (`./custodyContracts.ts`)
 * - P3.7.2-C2 Van Load Planning: `DriverAssignmentRefId`, `CapacityDimension`,
 *   `CAPACITY_DIMENSION_TO_UNIT_DIMENSION` (`./vanLoadPlanningContracts.ts`)
 * - P3.x Quantity: `ScaledQuantity`, `QUANTITY_SCALE` (`./quantity.ts`, `./constants.ts`)
 * - P8 / P9.02: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`), `AdapterAvailabilityState`,
 *   `VanCrewAssignmentId`, `VanCrewRole`, `VanTripId`, `VehicleReadinessCheckId`,
 *   `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`, documentation metadata ONLY)
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Zero DB tables, migrations, persistence adapters, APIs, UI, or GPS/telematics.
 * - NO canonical P5 `EmployeeId`, NO live employee directory, NO live vehicle registry,
 *   NO live auth resolver (`MW-GAP-10`).
 * - In-memory validation NEVER provides durable uniqueness or concurrency safety;
 *   concurrent assignment prevention requires future persistence-level locking.
 * - Assignment acceptance NEVER equals an authorized live trip.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type {
  ResponsibleCustodian,
  VehicleCustodyReference,
  VehicleRefId,
} from './custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type {
  CapacityDimension,
  DriverAssignmentRefId,
} from './vanLoadPlanningContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type VanCrewAssignmentId,
  type VanCrewRole,
  type VanTripId,
  type VanTripStatus,
  type VehicleReadinessCheckId,
} from './vanSalesContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Version, Limits & Non-Claim Governance Constants
// ---------------------------------------------------------------------------

export const VEHICLE_FLEET_CONTRACT_VERSION = 'p9.03.v1' as const;
export const VEHICLE_FLEET_QUANTITY_SCALE = QUANTITY_SCALE;
export const VEHICLE_FLEET_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VEHICLE_FLEET_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_FLEET_TEXT_LENGTH = 512 as const;
export const MAX_VEHICLE_REG_LENGTH = 64 as const;
export const MAX_CAPACITY_ENTRIES = 16 as const;
export const MAX_FLEET_EVIDENCE_REFS = 32 as const;

export const VEHICLE_FLEET_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.03 validators are pure structural and conflict checks ONLY. Durable uniqueness (e.g., active registration per tenant, non-overlapping assignment intervals, single active primary trip per vehicle) and concurrency safety require future PostgreSQL persistence, unique/exclusion constraints, and transactional locking (blocked by IR-01 / RC-DB-01).' as const;

export const VEHICLE_FLEET_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  hasCanonicalP5EmployeeId: false as const,
  isLiveHrDirectoryBacked: false as const,
  isLiveVehicleRegistryBacked: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
  providesDurableUniqueness: false as const,
  providesConcurrencySafety: false as const,
  executesLiveTrip: false as const,
  liveTelematicsGpsVerified: false as const,
  enablesWarehousePosting: false as const,
  ownsStockLedger: false as const,
  ownsPartyIdentity: false as const,
});

export const VEHICLE_FLEET_PERMISSIONS = Object.freeze({
  VEHICLE_READ: `${DomainId.CoreDistribution}:van:fleet:read` as PermissionCode,
  VEHICLE_CREATE: `${DomainId.CoreDistribution}:van:fleet:create` as PermissionCode,
  VEHICLE_UPDATE: `${DomainId.CoreDistribution}:van:fleet:update` as PermissionCode,
  VEHICLE_DEACTIVATE: `${DomainId.CoreDistribution}:van:fleet:deactivate` as PermissionCode,
  VEHICLE_RETIRE: `${DomainId.CoreDistribution}:van:fleet:retire` as PermissionCode,
  ASSIGNMENT_READ: `${DomainId.CoreDistribution}:van:assignment:read` as PermissionCode,
  ASSIGNMENT_CREATE: `${DomainId.CoreDistribution}:van:assignment:create` as PermissionCode,
  ASSIGNMENT_REASSIGN: `${DomainId.CoreDistribution}:van:assignment:reassign` as PermissionCode,
  ASSIGNMENT_CANCEL: `${DomainId.CoreDistribution}:van:assignment:cancel` as PermissionCode,
  ASSIGNMENT_APPROVE: `${DomainId.CoreDistribution}:van:assignment:approve` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.03-Only Branded Identifiers (No Duplicate P3/P5/P8/P9.02 IDs)
// ---------------------------------------------------------------------------

declare const vehicleRegistrationRefIdBrand: unique symbol;
declare const vehicleRegistryRecordIdBrand: unique symbol;
declare const vehicleFleetEvidenceIdBrand: unique symbol;
declare const salesmanAssignmentRefIdBrand: unique symbol;
declare const fleetOperationIdBrand: unique symbol;
declare const vehicleLifecycleEventIdBrand: unique symbol;

export type VehicleRegistrationRefId = string & { readonly [vehicleRegistrationRefIdBrand]: true };
export type VehicleRegistryRecordId = string & { readonly [vehicleRegistryRecordIdBrand]: true };
export type VehicleFleetEvidenceId = string & { readonly [vehicleFleetEvidenceIdBrand]: true };
export type SalesmanAssignmentRefId = string & { readonly [salesmanAssignmentRefIdBrand]: true };
export type FleetOperationId = string & { readonly [fleetOperationIdBrand]: true };
export type VehicleLifecycleEventId = string & { readonly [vehicleLifecycleEventIdBrand]: true };

export const asVehicleRegistrationRefId = (v: string): VehicleRegistrationRefId =>
  v as VehicleRegistrationRefId;
export const asVehicleRegistryRecordId = (v: string): VehicleRegistryRecordId =>
  v as VehicleRegistryRecordId;
export const asVehicleFleetEvidenceId = (v: string): VehicleFleetEvidenceId =>
  v as VehicleFleetEvidenceId;
export const asSalesmanAssignmentRefId = (v: string): SalesmanAssignmentRefId =>
  v as SalesmanAssignmentRefId;
export const asFleetOperationId = (v: string): FleetOperationId => v as FleetOperationId;
export const asVehicleLifecycleEventId = (v: string): VehicleLifecycleEventId =>
  v as VehicleLifecycleEventId;

// ---------------------------------------------------------------------------
// Stable Structured Validation Error Codes
// ---------------------------------------------------------------------------

export enum VehicleFleetErrorCode {
  MalformedInput = 'FLT_MALFORMED_INPUT',
  HostileInput = 'FLT_HOSTILE_INPUT',
  InputMutationAttempt = 'FLT_INPUT_MUTATION_ATTEMPT',
  InvalidIdentifier = 'FLT_INVALID_IDENTIFIER',
  InvalidRegistration = 'FLT_INVALID_REGISTRATION',
  DuplicateRegistration = 'FLT_DUPLICATE_REGISTRATION',
  CrossTenantReference = 'FLT_CROSS_TENANT_REFERENCE',
  InvalidCapacityValue = 'FLT_INVALID_CAPACITY_VALUE',
  InvalidCapacityUnit = 'FLT_INVALID_CAPACITY_UNIT',
  DuplicateCapacityDimension = 'FLT_DUPLICATE_CAPACITY_DIMENSION',
  InvalidDate = 'FLT_INVALID_DATE',
  InvalidTimestamp = 'FLT_INVALID_TIMESTAMP',
  InvalidEffectivePeriod = 'FLT_INVALID_EFFECTIVE_PERIOD',
  InvalidStatus = 'FLT_INVALID_STATUS',
  InvalidTransition = 'FLT_INVALID_TRANSITION',
  TerminalStateLocked = 'FLT_TERMINAL_STATE_LOCKED',
  InvalidVersion = 'FLT_INVALID_VERSION',
  VehicleRetired = 'FLT_VEHICLE_RETIRED',
  VehicleUnavailable = 'FLT_VEHICLE_UNAVAILABLE',
  VehicleAsCustodianForbidden = 'FLT_VEHICLE_AS_CUSTODIAN_FORBIDDEN',
  IdentityInvalid = 'FLT_IDENTITY_INVALID',
  IdentityUnverified = 'FLT_IDENTITY_UNVERIFIED',
  IdentityAuthorityUnavailable = 'FLT_IDENTITY_AUTHORITY_UNAVAILABLE',
  PersistenceAuthorityUnavailable = 'FLT_PERSISTENCE_AUTHORITY_UNAVAILABLE',
  RegistryAuthorityUnavailable = 'FLT_REGISTRY_AUTHORITY_UNAVAILABLE',
  RoleResponsibilityMismatch = 'FLT_ROLE_RESPONSIBILITY_MISMATCH',
  PolicyBoundaryBlocked = 'FLT_POLICY_BOUNDARY_BLOCKED',
  DuplicateAssignmentId = 'FLT_DUPLICATE_ASSIGNMENT_ID',
  DuplicateActiveAssignment = 'FLT_DUPLICATE_ACTIVE_ASSIGNMENT',
  OverlappingAssignmentInterval = 'FLT_OVERLAPPING_ASSIGNMENT_INTERVAL',
  ConflictingActiveTrip = 'FLT_CONFLICTING_ACTIVE_TRIP',
  InvalidReassignment = 'FLT_INVALID_REASSIGNMENT',
  SilentVehicleTransferForbidden = 'FLT_SILENT_VEHICLE_TRANSFER_FORBIDDEN',
  InvalidCancellation = 'FLT_INVALID_CANCELLATION',
  HistoricalRecordImmutable = 'FLT_HISTORICAL_RECORD_IMMUTABLE',
  MissingEvidence = 'FLT_MISSING_EVIDENCE',
  DuplicateOperationId = 'FLT_DUPLICATE_OPERATION_ID',
  IdempotencyPayloadConflict = 'FLT_IDEMPOTENCY_PAYLOAD_CONFLICT',
  UnauthorizedActorCategory = 'FLT_UNAUTHORIZED_ACTOR_CATEGORY',
  ClientAuthClaimForbidden = 'FLT_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'FLT_AI_ACTOR_FORBIDDEN',
  SodViolation = 'FLT_SOD_VIOLATION',
  NonClaimBoundaryViolation = 'FLT_NON_CLAIM_BOUNDARY_VIOLATION',
}

// ---------------------------------------------------------------------------
// Closed Status Unions & Domain Enumerations
// ---------------------------------------------------------------------------

export type VehicleCategory =
  | 'van_cargo'
  | 'van_chilled'
  | 'pickup_light'
  | 'truck_medium'
  | 'motorbike_courier'
  | 'three_wheeler'
  | 'other';

export type VehicleRegistryStatus = 'draft' | 'active' | 'maintenance' | 'inactive' | 'retired';

export type VehicleAvailabilityState =
  | 'available'
  | 'assigned'
  | 'in_trip'
  | 'maintenance_hold'
  | 'readiness_blocked'
  | 'inactive_hold'
  | 'retired_permanent'
  | 'unknown';

export type FleetIdentityVerificationState = 'verified_actor_ref' | 'unverified' | 'unavailable';

export type FleetAssignmentStatus =
  | 'proposed'
  | 'active'
  | 'completed'
  | 'superseded'
  | 'cancelled'
  | 'revoked';

export type FleetEvidenceKind =
  | 'registration_document'
  | 'inspection_certificate'
  | 'capacity_specification'
  | 'maintenance_work_order'
  | 'deactivation_notice'
  | 'retirement_certificate'
  | 'assignment_approval'
  | 'reassignment_authorization'
  | 'cancellation_notice';

export type FleetActorCategory =
  | 'fleet_manager'
  | 'dispatcher'
  | 'supervisor'
  | 'inspector'
  | 'driver'
  | 'salesman'
  | 'helper';

export type FleetTransitionDomain = 'vehicle_registry' | 'fleet_assignment';

export type FleetIdempotencyExpectation =
  | 'replay_returns_prior_outcome_mismatch_conflicts'
  | 'single_execution_terminal_immutable';

// ---------------------------------------------------------------------------
// Shared Evidence & Lifecycle Transition Rule Contracts
// ---------------------------------------------------------------------------

export interface VehicleFleetEvidenceRef {
  readonly evidenceId: VehicleFleetEvidenceId;
  readonly tenantId: TenantId;
  readonly evidenceKind: FleetEvidenceKind;
  readonly referenceCode: string;
  readonly digestSha256: string;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  readonly storageAvailability: AdapterAvailabilityState;
  readonly isCryptographicallyAnchored: false;
}

export interface FleetTransitionRuleSpec {
  readonly domain: FleetTransitionDomain;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly preconditions: readonly string[];
  readonly requiredEvidenceKinds: readonly FleetEvidenceKind[];
  readonly authorizedActorCategories: readonly FleetActorCategory[];
  readonly requiresSod: boolean;
  readonly failureCode: VehicleFleetErrorCode;
  readonly idempotencyExpectation: FleetIdempotencyExpectation;
  readonly isTerminalTarget: boolean;
}

export const VEHICLE_REGISTRY_TRANSITION_RULES: readonly FleetTransitionRuleSpec[] = Object.freeze([
  {
    domain: 'vehicle_registry',
    fromStatus: 'draft',
    toStatus: 'active',
    preconditions: ['valid_registration_ref', 'no_duplicate_active_registration', 'valid_capacity_entries'],
    requiredEvidenceKinds: ['registration_document', 'capacity_specification'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'replay_returns_prior_outcome_mismatch_conflicts',
    isTerminalTarget: false,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'active',
    toStatus: 'maintenance',
    preconditions: ['no_in_progress_trip_override', 'explicit_maintenance_reason'],
    requiredEvidenceKinds: ['maintenance_work_order'],
    authorizedActorCategories: ['fleet_manager', 'dispatcher', 'supervisor'],
    requiresSod: false,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'replay_returns_prior_outcome_mismatch_conflicts',
    isTerminalTarget: false,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'maintenance',
    toStatus: 'active',
    preconditions: ['inspection_cleared', 'no_duplicate_active_registration'],
    requiredEvidenceKinds: ['inspection_certificate'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'replay_returns_prior_outcome_mismatch_conflicts',
    isTerminalTarget: false,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'active',
    toStatus: 'inactive',
    preconditions: ['no_active_trip', 'explicit_deactivation_reason'],
    requiredEvidenceKinds: ['deactivation_notice'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: false,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'replay_returns_prior_outcome_mismatch_conflicts',
    isTerminalTarget: false,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'maintenance',
    toStatus: 'inactive',
    preconditions: ['no_active_trip', 'explicit_deactivation_reason'],
    requiredEvidenceKinds: ['deactivation_notice'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: false,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'replay_returns_prior_outcome_mismatch_conflicts',
    isTerminalTarget: false,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'inactive',
    toStatus: 'active',
    preconditions: ['no_duplicate_active_registration', 'valid_capacity_entries'],
    requiredEvidenceKinds: ['inspection_certificate'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'replay_returns_prior_outcome_mismatch_conflicts',
    isTerminalTarget: false,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'draft',
    toStatus: 'retired',
    preconditions: ['explicit_retirement_reason'],
    requiredEvidenceKinds: ['retirement_certificate'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'active',
    toStatus: 'retired',
    preconditions: ['no_active_assignments', 'no_active_trip', 'explicit_retirement_reason'],
    requiredEvidenceKinds: ['retirement_certificate'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'maintenance',
    toStatus: 'retired',
    preconditions: ['no_active_assignments', 'no_active_trip', 'explicit_retirement_reason'],
    requiredEvidenceKinds: ['retirement_certificate'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
  {
    domain: 'vehicle_registry',
    fromStatus: 'inactive',
    toStatus: 'retired',
    preconditions: ['no_active_assignments', 'no_active_trip', 'explicit_retirement_reason'],
    requiredEvidenceKinds: ['retirement_certificate'],
    authorizedActorCategories: ['fleet_manager', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
]);

export const FLEET_ASSIGNMENT_TRANSITION_RULES: readonly FleetTransitionRuleSpec[] = Object.freeze([
  {
    domain: 'fleet_assignment',
    fromStatus: 'proposed',
    toStatus: 'active',
    preconditions: [
      'vehicle_active_and_available',
      'identity_verified_non_ai',
      'no_overlapping_active_interval',
      'no_conflicting_active_trip',
    ],
    requiredEvidenceKinds: ['assignment_approval'],
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'replay_returns_prior_outcome_mismatch_conflicts',
    isTerminalTarget: false,
  },
  {
    domain: 'fleet_assignment',
    fromStatus: 'proposed',
    toStatus: 'cancelled',
    preconditions: ['explicit_cancellation_reason'],
    requiredEvidenceKinds: ['cancellation_notice'],
    authorizedActorCategories: ['dispatcher', 'supervisor', 'fleet_manager'],
    requiresSod: false,
    failureCode: VehicleFleetErrorCode.InvalidCancellation,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
  {
    domain: 'fleet_assignment',
    fromStatus: 'active',
    toStatus: 'completed',
    preconditions: ['effective_period_finished_or_trip_closed'],
    requiredEvidenceKinds: [],
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiresSod: false,
    failureCode: VehicleFleetErrorCode.InvalidTransition,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
  {
    domain: 'fleet_assignment',
    fromStatus: 'active',
    toStatus: 'superseded',
    preconditions: ['replacement_assignment_id_present', 'explicit_reassignment_reason'],
    requiredEvidenceKinds: ['reassignment_authorization'],
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidReassignment,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
  {
    domain: 'fleet_assignment',
    fromStatus: 'active',
    toStatus: 'cancelled',
    preconditions: ['explicit_cancellation_reason', 'no_active_trip_custody'],
    requiredEvidenceKinds: ['cancellation_notice'],
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidCancellation,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
  {
    domain: 'fleet_assignment',
    fromStatus: 'active',
    toStatus: 'revoked',
    preconditions: ['explicit_cancellation_reason'],
    requiredEvidenceKinds: ['cancellation_notice'],
    authorizedActorCategories: ['supervisor', 'fleet_manager'],
    requiresSod: true,
    failureCode: VehicleFleetErrorCode.InvalidCancellation,
    idempotencyExpectation: 'single_execution_terminal_immutable',
    isTerminalTarget: true,
  },
]);

// ---------------------------------------------------------------------------
// Vehicle Registry Contracts (`p9.fleet`)
// ---------------------------------------------------------------------------

export interface VehicleRegistrationReference {
  readonly registrationRefId: VehicleRegistrationRefId;
  readonly tenantId: TenantId;
  readonly rawRegistrationNumber: string;
  readonly normalizedRegistrationNumber: string;
  readonly issuingJurisdiction: string;
  readonly validUntilDateIso: string | null;
  readonly isLiveRegistryVerified: false;
}

export interface VehicleCapacityEntry {
  readonly dimension: CapacityDimension;
  readonly unitId: UnitId;
  readonly unitCode: string;
  readonly unitDimension: UnitDimension;
  /** Strictly positive exact `BigInt` scaled at `QUANTITY_SCALE = 1000`. */
  readonly maxCapacity: ScaledQuantity;
}

export interface VehicleRegistryRecord {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly registryRecordId: VehicleRegistryRecordId;
  readonly tenantId: TenantId;
  readonly vehicleRef: VehicleCustodyReference;
  readonly registrationRef: VehicleRegistrationReference;
  readonly category: VehicleCategory;
  readonly homeWarehouseId: WarehouseId;
  readonly capacityEntries: readonly VehicleCapacityEntry[];
  readonly status: VehicleRegistryStatus;
  readonly availability: VehicleAvailabilityState;
  readonly activeReadinessCheckId: VehicleReadinessCheckId | null;
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly historicalAssignmentCount: number;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly retiredAtUtc: string | null;
  readonly isLiveVehicleRegistryBacked: false;
  readonly providesDurableUniqueness: false;
}

export interface CreateVehicleRequest {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly operationId: FleetOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly vehicleRef: VehicleCustodyReference;
  readonly registrationRef: VehicleRegistrationReference;
  readonly category: VehicleCategory;
  readonly homeWarehouseId: WarehouseId;
  readonly capacityEntries: readonly VehicleCapacityEntry[];
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface UpdateVehicleRequest {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly operationId: FleetOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly registryRecordId: VehicleRegistryRecordId;
  readonly vehicleRefId: VehicleRefId;
  readonly expectedVersion: number;
  readonly registrationRef?: VehicleRegistrationReference;
  readonly category?: VehicleCategory;
  readonly homeWarehouseId?: WarehouseId;
  readonly capacityEntries?: readonly VehicleCapacityEntry[];
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly reason: string;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface DeactivateVehicleRequest {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly operationId: FleetOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly registryRecordId: VehicleRegistryRecordId;
  readonly vehicleRefId: VehicleRefId;
  readonly expectedVersion: number;
  readonly targetStatus: 'maintenance' | 'inactive';
  readonly reason: string;
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface RetireVehicleRequest {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly operationId: FleetOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly registryRecordId: VehicleRegistryRecordId;
  readonly vehicleRefId: VehicleRefId;
  readonly expectedVersion: number;
  readonly reason: string;
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly approverActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

// ---------------------------------------------------------------------------
// Driver & Salesman Assignment Contracts (`p9.assignment`)
// ---------------------------------------------------------------------------

export interface DriverAssignmentRef {
  readonly driverAssignmentRefId: DriverAssignmentRefId;
  readonly tenantId: TenantId;
  /** Reuses canonical security `ActorId` (NO invented P5 `EmployeeId`). */
  readonly driverActorId: ActorId;
  readonly driverActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  /** Distinct P3.7.2-B human custodian reference (`vehicleRefId` forbidden). */
  readonly custodianRef: ResponsibleCustodian;
  readonly externalUnresolvedHrRef: string | null;
  readonly identityVerificationState: FleetIdentityVerificationState;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrDirectoryBacked: false;
}

export interface SalesmanAssignmentRef {
  readonly salesmanAssignmentRefId: SalesmanAssignmentRefId;
  readonly tenantId: TenantId;
  /** Reuses canonical security `ActorId` (NO invented P5 `EmployeeId`). */
  readonly salesmanActorId: ActorId;
  readonly salesmanActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  /** Distinct P3.7.2-B human custodian reference (`vehicleRefId` forbidden). */
  readonly custodianRef: ResponsibleCustodian;
  readonly externalUnresolvedHrRef: string | null;
  readonly identityVerificationState: FleetIdentityVerificationState;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrDirectoryBacked: false;
}

export interface AssignmentEffectivePeriod {
  readonly validFromUtc: string;
  readonly validUntilUtc: string;
}

export interface FleetVehicleAssignment {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly assignmentId: VanCrewAssignmentId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly vanTripId: VanTripId | null;
  readonly role: VanCrewRole;
  readonly isPrimaryCustodian: boolean;
  readonly driverRef: DriverAssignmentRef | null;
  readonly salesmanRef: SalesmanAssignmentRef | null;
  readonly helperActorId: ActorId | null;
  readonly helperActorKind: Exclude<ActorKind, ActorKind.AiAgent> | null;
  readonly helperCustodianRef: ResponsibleCustodian | null;
  readonly effectivePeriod: AssignmentEffectivePeriod;
  readonly status: FleetAssignmentStatus;
  readonly isHistorical: boolean;
  readonly supersedesAssignmentId: VanCrewAssignmentId | null;
  readonly supersededByAssignmentId: VanCrewAssignmentId | null;
  readonly proposedByActorId: ActorId;
  readonly approvedByActorId: ActorId | null;
  readonly cancelledByActorId: ActorId | null;
  readonly cancellationReason: string | null;
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly version: number;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrDirectoryBacked: false;
  readonly authorizesLiveTrip: false;
  readonly providesConcurrencySafety: false;
}

export interface CreateFleetAssignmentRequest {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly operationId: FleetOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly assignment: FleetVehicleAssignment;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface ReassignVehicleRequest {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly operationId: FleetOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly previousAssignmentId: VanCrewAssignmentId;
  readonly previousVehicleRefId: VehicleRefId;
  readonly previousExpectedVersion: number;
  readonly replacementAssignment: FleetVehicleAssignment;
  readonly reassignmentReason: string;
  readonly requestedByActorId: ActorId;
  readonly approverActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly requestedAtUtc: string;
}

export interface CancelFleetAssignmentRequest {
  readonly contractVersion: typeof VEHICLE_FLEET_CONTRACT_VERSION;
  readonly operationId: FleetOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly assignmentId: VanCrewAssignmentId;
  readonly vehicleRefId: VehicleRefId;
  readonly expectedVersion: number;
  readonly targetStatus: 'cancelled' | 'revoked';
  readonly cancellationReason: string;
  readonly requestedByActorId: ActorId;
  readonly approverActorId: ActorId | null;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly requestedAtUtc: string;
}

export interface FleetAssignmentHistoryEntry {
  readonly eventId: VehicleLifecycleEventId;
  readonly tenantId: TenantId;
  readonly assignmentId: VanCrewAssignmentId;
  readonly vehicleRefId: VehicleRefId;
  readonly role: VanCrewRole;
  readonly actorId: ActorId;
  readonly fromStatus: FleetAssignmentStatus | null;
  readonly toStatus: FleetAssignmentStatus;
  readonly isHistoricalSnapshot: true;
  readonly supersedesAssignmentId: VanCrewAssignmentId | null;
  readonly supersededByAssignmentId: VanCrewAssignmentId | null;
  readonly effectivePeriod: AssignmentEffectivePeriod;
  readonly recordedByActorId: ActorId;
  readonly recordedAtUtc: string;
  readonly reason: string | null;
}

export interface FleetActiveTripSnapshot {
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly vehicleRefId: VehicleRefId;
  readonly plannedDateIso: string;
  readonly windowStartUtc: string;
  readonly windowEndUtc: string;
  readonly status: VanTripStatus;
}

export interface FleetAuthorityAvailability {
  readonly identityAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
  readonly vehicleRegistryAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
}

export interface FleetIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operationId: FleetOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
}
