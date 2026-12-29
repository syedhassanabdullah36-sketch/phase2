/**
 * P9.04 — Van Sales Route & Territory Management Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts for `p9.route`
 * grounded in P9.01 and following P9.02/P9.03 conventions.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - P3.6 Warehouse: `WarehouseId` (`./warehouse.ts`)
 * - P3.7.2-B Custody: `VehicleRefId` (`./custodyContracts.ts`)
 * - P5 Party / Customer / Outlet: `PartyId`, `CustomerId` (`./partyIdentityContracts.ts`),
 *   `OutletId` (`./outletIdentityContracts.ts`)
 * - P8 Delivery: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`), `DeliveryRouteId` (`./deliveryContracts.ts`)
 * - P9.02 Van Sales: `SalesTerritoryId`, `RouteVersionId`, `RouteStopTemplateId`,
 *   `VanCrewAssignmentId`, `AdapterAvailabilityState`, `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`)
 * - P9.03 Vehicle Fleet: `AssignmentEffectivePeriod`, `DriverAssignmentRef`,
 *   `SalesmanAssignmentRef`, `FleetActorCategory` (`./vehicleFleetContracts.ts`)
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Zero DB tables, migrations, persistence, durable uniqueness, concurrency safety,
 *   APIs, UI, GPS/geofencing, external maps, route optimization, or live trip execution.
 * - Zero invented `EmployeeId`, customer, vehicle, territory, or GPS records.
 * - `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`) remains documentation metadata ONLY.
 * - `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED` remain untouched.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER, type DeliveryRouteId } from './deliveryContracts.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type RouteStopTemplateId,
  type RouteVersionId,
  type SalesTerritoryId,
  type VanCrewAssignmentId,
} from './vanSalesContracts.ts';
import type {
  AssignmentEffectivePeriod,
  DriverAssignmentRef,
  FleetActorCategory,
  SalesmanAssignmentRef,
} from './vehicleFleetContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Version, Limits & Non-Claim Constants
// ---------------------------------------------------------------------------

export const ROUTE_TERRITORY_CONTRACT_VERSION = 'p9.04.v1' as const;
export const ROUTE_TERRITORY_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const ROUTE_TERRITORY_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_RT_TEXT_LENGTH = 512 as const;
export const MAX_RT_CODE_LENGTH = 64 as const;
export const MAX_RT_STOPS = 500 as const;
export const MAX_RT_EVIDENCE_REFS = 32 as const;
export const MINUTES_PER_UTC_DAY = 1440 as const;

export const ROUTE_TERRITORY_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.04 validators check structure, tenant isolation, lifecycle rules, and supplied-context conflicts ONLY. Durable uniqueness (territory codes, route codes, stop sequences, active customer mappings, non-overlapping route assignments) and concurrency protection require future PostgreSQL persistence, constraints, and locking (blocked by IR-01 / RC-DB-01).' as const;

export const ROUTE_TERRITORY_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  ownsPartyOrCustomerIdentity: false as const,
  ownsVehicleOrFleetRegistry: false as const,
  ownsDeliveryExecution: false as const,
  ownsStockOrReservations: false as const,
  ownsSalesOrPricing: false as const,
  hasCanonicalP5EmployeeId: false as const,
  isLiveCustomerDirectoryVerified: false as const,
  isLiveGpsOrMapBacked: false as const,
  providesRouteOptimization: false as const,
  providesDurableUniqueness: false as const,
  providesConcurrencySafety: false as const,
  executesLiveTrip: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
});

export const ROUTE_TERRITORY_PERMISSIONS = Object.freeze({
  TERRITORY_READ: `${DomainId.CoreDistribution}:van:territory:read` as PermissionCode,
  TERRITORY_MANAGE: `${DomainId.CoreDistribution}:van:territory:manage` as PermissionCode,
  ROUTE_READ: `${DomainId.CoreDistribution}:van:route:read` as PermissionCode,
  ROUTE_MANAGE: `${DomainId.CoreDistribution}:van:route:manage` as PermissionCode,
  ROUTE_ACTIVATE: `${DomainId.CoreDistribution}:van:route:activate` as PermissionCode,
  ROUTE_ASSIGN: `${DomainId.CoreDistribution}:van:route:assign` as PermissionCode,
  ROUTE_REASSIGN: `${DomainId.CoreDistribution}:van:route:reassign` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.04-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const customerTerritoryMappingIdBrand: unique symbol;
declare const customerRouteMappingIdBrand: unique symbol;
declare const routeAssignmentIdBrand: unique symbol;
declare const routeTerritoryOperationIdBrand: unique symbol;
declare const routeTerritoryEvidenceIdBrand: unique symbol;

export type CustomerTerritoryMappingId = string & {
  readonly [customerTerritoryMappingIdBrand]: true;
};
export type CustomerRouteMappingId = string & { readonly [customerRouteMappingIdBrand]: true };
export type RouteAssignmentId = string & { readonly [routeAssignmentIdBrand]: true };
export type RouteTerritoryOperationId = string & {
  readonly [routeTerritoryOperationIdBrand]: true;
};
export type RouteTerritoryEvidenceId = string & { readonly [routeTerritoryEvidenceIdBrand]: true };

export const asCustomerTerritoryMappingId = (v: string): CustomerTerritoryMappingId =>
  v as CustomerTerritoryMappingId;
export const asCustomerRouteMappingId = (v: string): CustomerRouteMappingId =>
  v as CustomerRouteMappingId;
export const asRouteAssignmentId = (v: string): RouteAssignmentId => v as RouteAssignmentId;
export const asRouteTerritoryOperationId = (v: string): RouteTerritoryOperationId =>
  v as RouteTerritoryOperationId;
export const asRouteTerritoryEvidenceId = (v: string): RouteTerritoryEvidenceId =>
  v as RouteTerritoryEvidenceId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Enumerations
// ---------------------------------------------------------------------------

export enum RouteTerritoryErrorCode {
  MalformedInput = 'RT_MALFORMED_INPUT',
  HostileInput = 'RT_HOSTILE_INPUT',
  InvalidIdentifier = 'RT_INVALID_IDENTIFIER',
  InvalidCode = 'RT_INVALID_CODE',
  CrossTenantReference = 'RT_CROSS_TENANT_REFERENCE',
  DuplicateTerritoryCode = 'RT_DUPLICATE_TERRITORY_CODE',
  DuplicateRouteCode = 'RT_DUPLICATE_ROUTE_CODE',
  DuplicateStopSequence = 'RT_DUPLICATE_STOP_SEQUENCE',
  DuplicateStopId = 'RT_DUPLICATE_STOP_ID',
  DuplicateCustomerInRoute = 'RT_DUPLICATE_CUSTOMER_IN_ROUTE',
  DuplicateMapping = 'RT_DUPLICATE_MAPPING',
  DuplicateAssignmentId = 'RT_DUPLICATE_ASSIGNMENT_ID',
  DuplicateOperationId = 'RT_DUPLICATE_OPERATION_ID',
  IdempotencyPayloadConflict = 'RT_IDEMPOTENCY_PAYLOAD_CONFLICT',
  InvalidStatus = 'RT_INVALID_STATUS',
  InvalidTransition = 'RT_INVALID_TRANSITION',
  TerminalStateLocked = 'RT_TERMINAL_STATE_LOCKED',
  ImmutableFieldViolation = 'RT_IMMUTABLE_FIELD_VIOLATION',
  InvalidVersion = 'RT_INVALID_VERSION',
  InvalidTerritoryReference = 'RT_INVALID_TERRITORY_REFERENCE',
  TerritoryNotActive = 'RT_TERRITORY_NOT_ACTIVE',
  RouteActivationBlocked = 'RT_ROUTE_ACTIVATION_BLOCKED',
  InvalidStopDefinition = 'RT_INVALID_STOP_DEFINITION',
  InvalidCustomerReference = 'RT_INVALID_CUSTOMER_REFERENCE',
  CustomerIdentityUnverified = 'RT_CUSTOMER_IDENTITY_UNVERIFIED',
  CustomerAuthorityUnavailable = 'RT_CUSTOMER_AUTHORITY_UNAVAILABLE',
  VehicleReferenceInvalid = 'RT_VEHICLE_REFERENCE_INVALID',
  VehicleRetired = 'RT_VEHICLE_RETIRED',
  VehicleUnavailable = 'RT_VEHICLE_UNAVAILABLE',
  InvalidEffectivePeriod = 'RT_INVALID_EFFECTIVE_PERIOD',
  InvalidVisitWindow = 'RT_INVALID_VISIT_WINDOW',
  InvalidDate = 'RT_INVALID_DATE',
  InvalidTimestamp = 'RT_INVALID_TIMESTAMP',
  OverlappingAssignment = 'RT_OVERLAPPING_ASSIGNMENT',
  InvalidReassignment = 'RT_INVALID_REASSIGNMENT',
  SilentTransferForbidden = 'RT_SILENT_TRANSFER_FORBIDDEN',
  InvalidCancellation = 'RT_INVALID_CANCELLATION',
  PolicyBoundaryBlocked = 'RT_POLICY_BOUNDARY_BLOCKED',
  MissingEvidence = 'RT_MISSING_EVIDENCE',
  PersistenceUnavailable = 'RT_PERSISTENCE_UNAVAILABLE',
  IdentityUnavailable = 'RT_IDENTITY_UNAVAILABLE',
  VehicleRegistryUnavailable = 'RT_VEHICLE_REGISTRY_UNAVAILABLE',
  UnauthorizedActorCategory = 'RT_UNAUTHORIZED_ACTOR_CATEGORY',
  ClientAuthClaimForbidden = 'RT_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'RT_AI_ACTOR_FORBIDDEN',
  SodViolation = 'RT_SOD_VIOLATION',
  NonClaimBoundaryViolation = 'RT_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type TerritoryStatus = 'draft' | 'active' | 'suspended' | 'retired';
export type ManagedRouteStatus = 'draft' | 'active' | 'suspended' | 'retired';
export type MappingStatus = 'active' | 'inactive' | 'retired';
export type RouteAssignmentStatus =
  | 'proposed'
  | 'active'
  | 'cancelled'
  | 'superseded'
  | 'completed';
export type CustomerRefVerificationState = 'verified_p5_ref' | 'unverified' | 'unavailable';
export type RouteTransitionDomain = 'territory' | 'route' | 'route_assignment';
export type RouteEvidenceKind =
  | 'territory_approval'
  | 'route_activation_approval'
  | 'mapping_authorization'
  | 'suspension_notice'
  | 'retirement_notice'
  | 'assignment_approval'
  | 'reassignment_authorization'
  | 'cancellation_notice';

export interface RouteTerritoryEvidenceRef {
  readonly evidenceId: RouteTerritoryEvidenceId;
  readonly tenantId: TenantId;
  readonly evidenceKind: RouteEvidenceKind;
  readonly referenceCode: string;
  readonly digestSha256: string;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  readonly storageAvailability: AdapterAvailabilityState;
  readonly isCryptographicallyAnchored: false;
}

export interface RouteTransitionRuleSpec {
  readonly domain: RouteTransitionDomain;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly authorizedActorCategories: readonly FleetActorCategory[];
  readonly requiredEvidenceKinds: readonly RouteEvidenceKind[];
  readonly requiresSod: boolean;
  readonly isTerminalTarget: boolean;
}

export const TERRITORY_TRANSITION_RULES: readonly RouteTransitionRuleSpec[] = Object.freeze([
  {
    domain: 'territory',
    fromStatus: 'draft',
    toStatus: 'active',
    authorizedActorCategories: ['supervisor', 'fleet_manager'],
    requiredEvidenceKinds: ['territory_approval'],
    requiresSod: true,
    isTerminalTarget: false,
  },
  {
    domain: 'territory',
    fromStatus: 'active',
    toStatus: 'suspended',
    authorizedActorCategories: ['supervisor', 'fleet_manager'],
    requiredEvidenceKinds: ['suspension_notice'],
    requiresSod: false,
    isTerminalTarget: false,
  },
  {
    domain: 'territory',
    fromStatus: 'suspended',
    toStatus: 'active',
    authorizedActorCategories: ['supervisor', 'fleet_manager'],
    requiredEvidenceKinds: ['territory_approval'],
    requiresSod: true,
    isTerminalTarget: false,
  },
  {
    domain: 'territory',
    fromStatus: 'draft',
    toStatus: 'retired',
    authorizedActorCategories: ['supervisor', 'fleet_manager'],
    requiredEvidenceKinds: ['retirement_notice'],
    requiresSod: true,
    isTerminalTarget: true,
  },
  {
    domain: 'territory',
    fromStatus: 'active',
    toStatus: 'retired',
    authorizedActorCategories: ['supervisor', 'fleet_manager'],
    requiredEvidenceKinds: ['retirement_notice'],
    requiresSod: true,
    isTerminalTarget: true,
  },
  {
    domain: 'territory',
    fromStatus: 'suspended',
    toStatus: 'retired',
    authorizedActorCategories: ['supervisor', 'fleet_manager'],
    requiredEvidenceKinds: ['retirement_notice'],
    requiresSod: true,
    isTerminalTarget: true,
  },
]);

export const ROUTE_TRANSITION_RULES: readonly RouteTransitionRuleSpec[] = Object.freeze([
  {
    domain: 'route',
    fromStatus: 'draft',
    toStatus: 'active',
    authorizedActorCategories: ['supervisor', 'dispatcher'],
    requiredEvidenceKinds: ['route_activation_approval'],
    requiresSod: true,
    isTerminalTarget: false,
  },
  {
    domain: 'route',
    fromStatus: 'active',
    toStatus: 'suspended',
    authorizedActorCategories: ['supervisor', 'dispatcher'],
    requiredEvidenceKinds: ['suspension_notice'],
    requiresSod: false,
    isTerminalTarget: false,
  },
  {
    domain: 'route',
    fromStatus: 'suspended',
    toStatus: 'active',
    authorizedActorCategories: ['supervisor', 'dispatcher'],
    requiredEvidenceKinds: ['route_activation_approval'],
    requiresSod: true,
    isTerminalTarget: false,
  },
  {
    domain: 'route',
    fromStatus: 'draft',
    toStatus: 'retired',
    authorizedActorCategories: ['supervisor'],
    requiredEvidenceKinds: ['retirement_notice'],
    requiresSod: true,
    isTerminalTarget: true,
  },
  {
    domain: 'route',
    fromStatus: 'active',
    toStatus: 'retired',
    authorizedActorCategories: ['supervisor'],
    requiredEvidenceKinds: ['retirement_notice'],
    requiresSod: true,
    isTerminalTarget: true,
  },
  {
    domain: 'route',
    fromStatus: 'suspended',
    toStatus: 'retired',
    authorizedActorCategories: ['supervisor'],
    requiredEvidenceKinds: ['retirement_notice'],
    requiresSod: true,
    isTerminalTarget: true,
  },
]);

export const ROUTE_ASSIGNMENT_TRANSITION_RULES: readonly RouteTransitionRuleSpec[] = Object.freeze([
  {
    domain: 'route_assignment',
    fromStatus: 'proposed',
    toStatus: 'active',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiredEvidenceKinds: ['assignment_approval'],
    requiresSod: true,
    isTerminalTarget: false,
  },
  {
    domain: 'route_assignment',
    fromStatus: 'proposed',
    toStatus: 'cancelled',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiredEvidenceKinds: ['cancellation_notice'],
    requiresSod: false,
    isTerminalTarget: true,
  },
  {
    domain: 'route_assignment',
    fromStatus: 'active',
    toStatus: 'completed',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiredEvidenceKinds: [],
    requiresSod: false,
    isTerminalTarget: true,
  },
  {
    domain: 'route_assignment',
    fromStatus: 'active',
    toStatus: 'superseded',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiredEvidenceKinds: ['reassignment_authorization'],
    requiresSod: true,
    isTerminalTarget: true,
  },
  {
    domain: 'route_assignment',
    fromStatus: 'active',
    toStatus: 'cancelled',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiredEvidenceKinds: ['cancellation_notice'],
    requiresSod: true,
    isTerminalTarget: true,
  },
]);

// ---------------------------------------------------------------------------
// 1. Territory Management Contracts
// ---------------------------------------------------------------------------

export interface TerritoryRecord {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly territoryId: SalesTerritoryId;
  readonly tenantId: TenantId;
  readonly territoryCode: string;
  readonly normalizedTerritoryCode: string;
  readonly name: string;
  readonly description: string | null;
  readonly warehouseId: WarehouseId;
  readonly status: TerritoryStatus;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly retiredAtUtc: string | null;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly providesDurableUniqueness: false;
}

export interface CreateTerritoryRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly territoryId: SalesTerritoryId;
  readonly territoryCode: string;
  readonly name: string;
  readonly description: string | null;
  readonly warehouseId: WarehouseId;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface UpdateTerritoryRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly territoryId: SalesTerritoryId;
  readonly expectedVersion: number;
  readonly territoryCode?: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly warehouseId?: WarehouseId;
  readonly reason: string;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface TransitionTerritoryRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly territoryId: SalesTerritoryId;
  readonly expectedVersion: number;
  readonly targetStatus: TerritoryStatus;
  readonly reason: string;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly approverActorId: ActorId | null;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

// ---------------------------------------------------------------------------
// 2. Route Management Contracts
// ---------------------------------------------------------------------------

export interface PlannedVisitWindow {
  /** Integer UTC minute-of-day in [0, 1439] (inclusive). */
  readonly startMinuteUtc: number;
  /** Integer UTC minute-of-day in [1, 1440] (exclusive, strictly > start). */
  readonly endMinuteUtc: number;
}

export interface RouteStopDefinition {
  readonly stopId: RouteStopTemplateId;
  readonly tenantId: TenantId;
  readonly sequenceNumber: number;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly plannedWindow: PlannedVisitWindow | null;
  readonly visitPurposeNote: string | null;
}

export interface ManagedRouteRecord {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly routeVersionId: RouteVersionId;
  readonly deliveryRouteId: DeliveryRouteId;
  readonly tenantId: TenantId;
  readonly territoryId: SalesTerritoryId;
  readonly routeCode: string;
  readonly normalizedRouteCode: string;
  readonly name: string;
  readonly description: string | null;
  readonly versionNumber: number;
  readonly status: ManagedRouteStatus;
  readonly supersedesRouteVersionId: RouteVersionId | null;
  readonly stops: readonly RouteStopDefinition[];
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly retiredAtUtc: string | null;
  readonly isLiveGpsOrMapBacked: false;
  readonly providesRouteOptimization: false;
  readonly providesDurableUniqueness: false;
}

export interface CreateRouteRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly routeVersionId: RouteVersionId;
  readonly deliveryRouteId: DeliveryRouteId;
  readonly territoryId: SalesTerritoryId;
  readonly routeCode: string;
  readonly name: string;
  readonly description: string | null;
  readonly stops: readonly RouteStopDefinition[];
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface UpdateRouteRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly routeVersionId: RouteVersionId;
  readonly expectedVersionNumber: number;
  readonly territoryId?: SalesTerritoryId;
  readonly routeCode?: string;
  readonly name?: string;
  readonly description?: string | null;
  readonly stops?: readonly RouteStopDefinition[];
  readonly reason: string;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface TransitionRouteRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly routeVersionId: RouteVersionId;
  readonly expectedVersionNumber: number;
  readonly targetStatus: ManagedRouteStatus;
  readonly reason: string;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly requestedByActorId: ActorId;
  readonly approverActorId: ActorId | null;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

// ---------------------------------------------------------------------------
// 3. Customer-to-Territory & Customer-to-Route Mapping Contracts
// ---------------------------------------------------------------------------

export interface CustomerTerritoryMapping {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly mappingId: CustomerTerritoryMappingId;
  readonly tenantId: TenantId;
  readonly territoryId: SalesTerritoryId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly effectivePeriod: AssignmentEffectivePeriod;
  readonly status: MappingStatus;
  readonly version: number;
  readonly isLiveCustomerDirectoryVerified: false;
}

export interface CustomerRouteMapping {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly mappingId: CustomerRouteMappingId;
  readonly tenantId: TenantId;
  readonly routeVersionId: RouteVersionId;
  readonly territoryId: SalesTerritoryId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly plannedSequenceNumber: number;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly effectivePeriod: AssignmentEffectivePeriod;
  readonly status: MappingStatus;
  readonly version: number;
  readonly isLiveCustomerDirectoryVerified: false;
}

// ---------------------------------------------------------------------------
// 4. Route Assignment Contracts (Reusing P9.03 Fleet References)
// ---------------------------------------------------------------------------

export interface RouteAssignmentRecord {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly routeAssignmentId: RouteAssignmentId;
  readonly tenantId: TenantId;
  readonly routeVersionId: RouteVersionId;
  readonly territoryId: SalesTerritoryId;
  readonly vehicleRefId: VehicleRefId;
  readonly linkedFleetAssignmentId: VanCrewAssignmentId | null;
  readonly driverRef: DriverAssignmentRef | null;
  readonly salesmanRef: SalesmanAssignmentRef | null;
  readonly effectivePeriod: AssignmentEffectivePeriod;
  readonly status: RouteAssignmentStatus;
  readonly isHistorical: boolean;
  readonly supersedesRouteAssignmentId: RouteAssignmentId | null;
  readonly supersededByRouteAssignmentId: RouteAssignmentId | null;
  readonly proposedByActorId: ActorId;
  readonly approvedByActorId: ActorId | null;
  readonly cancelledByActorId: ActorId | null;
  readonly cancellationReason: string | null;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly version: number;
  readonly authorizesLiveTrip: false;
  readonly providesConcurrencySafety: false;
}

export interface CreateRouteAssignmentRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly assignment: RouteAssignmentRecord;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface ReassignRouteRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly previousRouteAssignmentId: RouteAssignmentId;
  readonly previousRouteVersionId: RouteVersionId;
  readonly previousExpectedVersion: number;
  readonly replacementAssignment: RouteAssignmentRecord;
  readonly reassignmentReason: string;
  readonly requestedByActorId: ActorId;
  readonly approverActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly requestedAtUtc: string;
}

export interface CancelRouteAssignmentRequest {
  readonly contractVersion: typeof ROUTE_TERRITORY_CONTRACT_VERSION;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly routeAssignmentId: RouteAssignmentId;
  readonly routeVersionId: RouteVersionId;
  readonly expectedVersion: number;
  readonly cancellationReason: string;
  readonly requestedByActorId: ActorId;
  readonly approverActorId: ActorId | null;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly requestedAtUtc: string;
}

// ---------------------------------------------------------------------------
// Authority Availability & Idempotency Records
// ---------------------------------------------------------------------------

export interface RouteTerritoryAuthorityAvailability {
  readonly identityAuthority: AdapterAvailabilityState;
  readonly customerIdentityAuthority: AdapterAvailabilityState;
  readonly vehicleRegistryAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
}

export interface RouteTerritoryIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operationId: RouteTerritoryOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
}
