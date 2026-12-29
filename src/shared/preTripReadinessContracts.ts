/**
 * P9.08 — Pre-Trip Readiness & Vehicle Dispatch Check Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts for DISTROVA P9 pre-trip
 * readiness assessment across vehicle, personnel, route, and stock/loading domains.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - P3.7.2-B Custody: `VehicleRefId` (`./custodyContracts.ts`)
 * - P8 Delivery Lock Metadata: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`) (`./deliveryContracts.ts`)
 * - P9.02 Van Sales: `VanTripId`, `VehicleReadinessCheckId`, `RouteVersionId`, `SalesTerritoryId`,
 *   `CustomerVisitId`, `VanLoadOrderId`, `VanStockSnapshotId`, `AdapterAvailabilityState`,
 *   `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`)
 * - P9.03 Vehicle Fleet: `DriverAssignmentRef`, `SalesmanAssignmentRef`, `FleetActorCategory`,
 *   `FleetIdentityVerificationState`, `VehicleAvailabilityState`, `VehicleRegistryStatus`
 * - P9.06 Van Loading: `VanLoadingStatus`
 * - P9.07 Vehicle Stock: `VehicleStockReconciliationRunId`
 * - P7 Authority Map: `WAREHOUSE_AUTHORITY_MAP`
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - `READY_ASSESSMENT` means ONLY that supplied requirements passed validation.
 * - NEVER authorizes dispatch, creates stock authority, determines sellable inventory,
 *   performs live inspections, verifies HR/licences/GPS, or posts stock/financials.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { VanLoadingStatus } from './vanLoadingContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type CustomerVisitId,
  type RouteVersionId,
  type SalesTerritoryId,
  type VanLoadOrderId,
  type VanStockSnapshotId,
  type VanTripId,
  type VehicleReadinessCheckId,
} from './vanSalesContracts.ts';
import type {
  DriverAssignmentRef,
  FleetActorCategory,
  FleetIdentityVerificationState,
  SalesmanAssignmentRef,
  VehicleAvailabilityState,
  VehicleRegistryStatus,
} from './vehicleFleetContracts.ts';
import type { VehicleStockReconciliationRunId } from './vehicleStockContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

// ---------------------------------------------------------------------------
// Version, Caps & Governance Non-Claims
// ---------------------------------------------------------------------------

export const PRE_TRIP_READINESS_CONTRACT_VERSION = 'p9.08.v1' as const;
export const PRE_TRIP_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const PRE_TRIP_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_READINESS_ITEMS = 64 as const;
export const MAX_READINESS_VISITS = 500 as const;
export const MAX_READINESS_EVIDENCE_REFS = 50 as const;
export const MAX_READINESS_REASON_LENGTH = 256 as const;
export const MAX_READINESS_DEFECTS = 50 as const;
export const MAX_READINESS_HISTORY_ENTRIES = 50 as const;
export const MAX_EVIDENCE_AGE_MINUTES_CAP = 10_080 as const; // 7 days

export const PRE_TRIP_READINESS_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.08 validators assess pre-trip readiness over supplied evidence ONLY. READY_ASSESSMENT never authorizes dispatch, and live inspections, HR/document verification, persistence, and concurrency safety remain blocked by IR-01 / RC-DB-01 / RC-IDEM-01 / MW-GAP-10 / NO_LIVE_EMPLOYEE_DIRECTORY / NO_TELEMATICS_GPS_PROVIDER / WAREHOUSE_POSTING_DISABLED.' as const;

export const PRE_TRIP_READINESS_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  authorizesDispatch: false as const,
  isLiveInspection: false as const,
  hasCanonicalP5EmployeeId: false as const,
  isLiveHrOrLicenceVerified: false as const,
  isLiveGpsOrTelematicsBacked: false as const,
  createsStockAuthority: false as const,
  determinesSellableInventory: false as const,
  stockPosted: false as const,
  enablesWarehousePosting: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const PRE_TRIP_READINESS_PERMISSIONS = Object.freeze({
  READINESS_READ: `${DomainId.CoreDistribution}:van:readiness:read` as PermissionCode,
  READINESS_ASSESS: `${DomainId.CoreDistribution}:van:readiness:assess` as PermissionCode,
  READINESS_REVIEW: `${DomainId.CoreDistribution}:van:readiness:review` as PermissionCode,
  READINESS_REASSESS: `${DomainId.CoreDistribution}:van:readiness:reassess` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.08-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const preTripReadinessAssessmentIdBrand: unique symbol;
declare const readinessEvidenceRefIdBrand: unique symbol;
declare const readinessOperationIdBrand: unique symbol;
declare const readinessPolicyRefIdBrand: unique symbol;

export type PreTripReadinessAssessmentId = string & {
  readonly [preTripReadinessAssessmentIdBrand]: true;
};
export type ReadinessEvidenceRefId = string & { readonly [readinessEvidenceRefIdBrand]: true };
export type ReadinessOperationId = string & { readonly [readinessOperationIdBrand]: true };
export type ReadinessPolicyRefId = string & { readonly [readinessPolicyRefIdBrand]: true };

export const asPreTripReadinessAssessmentId = (v: string): PreTripReadinessAssessmentId =>
  v as PreTripReadinessAssessmentId;
export const asReadinessEvidenceRefId = (v: string): ReadinessEvidenceRefId =>
  v as ReadinessEvidenceRefId;
export const asReadinessOperationId = (v: string): ReadinessOperationId => v as ReadinessOperationId;
export const asReadinessPolicyRefId = (v: string): ReadinessPolicyRefId => v as ReadinessPolicyRefId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum PreTripReadinessErrorCode {
  MalformedInput = 'PTR_MALFORMED_INPUT',
  HostileInput = 'PTR_HOSTILE_INPUT',
  PayloadOversized = 'PTR_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'PTR_INVALID_IDENTIFIER',
  CrossTenantReference = 'PTR_CROSS_TENANT_REFERENCE',
  MissingPolicyContext = 'PTR_MISSING_POLICY_CONTEXT',
  UnknownChecklistRequirement = 'PTR_UNKNOWN_CHECKLIST_REQUIREMENT',
  MissingMandatoryEvidence = 'PTR_MISSING_MANDATORY_EVIDENCE',
  StaleEvidence = 'PTR_STALE_EVIDENCE',
  DocumentExpired = 'PTR_DOCUMENT_EXPIRED',
  DocumentInvalid = 'PTR_DOCUMENT_INVALID',
  VehicleUnavailable = 'PTR_VEHICLE_UNAVAILABLE',
  VehicleDefectBlocked = 'PTR_VEHICLE_DEFECT_BLOCKED',
  SafetyCheckFailed = 'PTR_SAFETY_CHECK_FAILED',
  CapacityIncompatible = 'PTR_CAPACITY_INCOMPATIBLE',
  InvalidPersonnelAssignment = 'PTR_INVALID_PERSONNEL_ASSIGNMENT',
  InvalidRouteReference = 'PTR_INVALID_ROUTE_REFERENCE',
  RouteVehicleIncompatible = 'PTR_ROUTE_VEHICLE_INCOMPATIBLE',
  IncompleteLoadingVerification = 'PTR_INCOMPLETE_LOADING_VERIFICATION',
  UnresolvedStockDiscrepancy = 'PTR_UNRESOLVED_STOCK_DISCREPANCY',
  InvalidDate = 'PTR_INVALID_DATE',
  InvalidTimestamp = 'PTR_INVALID_TIMESTAMP',
  InvalidChronology = 'PTR_INVALID_CHRONOLOGY',
  InvalidStatus = 'PTR_INVALID_STATUS',
  InvalidTransition = 'PTR_INVALID_TRANSITION',
  TerminalStateLocked = 'PTR_TERMINAL_STATE_LOCKED',
  InvalidReassessment = 'PTR_INVALID_REASSESSMENT',
  ImmutableFieldViolation = 'PTR_IMMUTABLE_FIELD_VIOLATION',
  InvalidVersion = 'PTR_INVALID_VERSION',
  DuplicateOperationId = 'PTR_DUPLICATE_OPERATION_ID',
  IdempotencyPayloadConflict = 'PTR_IDEMPOTENCY_PAYLOAD_CONFLICT',
  SodViolation = 'PTR_SOD_VIOLATION',
  AuthorityUnavailable = 'PTR_AUTHORITY_UNAVAILABLE',
  DispatchAuthorizationForbidden = 'PTR_DISPATCH_AUTHORIZATION_FORBIDDEN',
  StockAuthorityForbidden = 'PTR_STOCK_AUTHORITY_FORBIDDEN',
  ClientAuthClaimForbidden = 'PTR_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'PTR_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'PTR_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type PreTripReadinessStatus =
  | 'NOT_ASSESSED'
  | 'INCOMPLETE'
  | 'BLOCKED'
  | 'READY_FOR_REVIEW'
  | 'READY_ASSESSMENT';

export const PRE_TRIP_READINESS_TERMINAL_STATUSES: ReadonlySet<PreTripReadinessStatus> = new Set([
  'READY_ASSESSMENT',
]);

export type SafetyChecklistItemCode =
  | 'brakes'
  | 'lights'
  | 'tires'
  | 'fire_extinguisher'
  | 'first_aid_kit'
  | 'mirrors_visibility'
  | 'seatbelts'
  | 'cargo_restraint';

export type ChecklistOutcome = 'pass' | 'fail' | 'not_checked' | 'unknown';

export type ReadinessIssueSeverity = 'blocking' | 'warning';

export type ReadinessDomain = 'vehicle' | 'personnel' | 'route' | 'stock_loading' | 'policy';

export type ReadinessActorCategory =
  | FleetActorCategory
  | 'warehouse_manager'
  | 'inventory_verifier';

export interface ReadinessTransitionRuleSpec {
  readonly fromStatus: PreTripReadinessStatus;
  readonly toStatus: PreTripReadinessStatus;
  readonly authorizedActorCategories: readonly ReadinessActorCategory[];
  readonly requiresSodWithAssessor: boolean;
  readonly requiresReason: boolean;
  readonly requiresZeroBlockingIssues: boolean;
  readonly isTerminalTarget: boolean;
}

export const PRE_TRIP_READINESS_TRANSITION_RULES: readonly ReadinessTransitionRuleSpec[] =
  Object.freeze([
    {
      fromStatus: 'NOT_ASSESSED',
      toStatus: 'INCOMPLETE',
      authorizedActorCategories: ['inspector', 'dispatcher', 'supervisor', 'fleet_manager'],
      requiresSodWithAssessor: false,
      requiresReason: false,
      requiresZeroBlockingIssues: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'NOT_ASSESSED',
      toStatus: 'BLOCKED',
      authorizedActorCategories: ['inspector', 'dispatcher', 'supervisor', 'fleet_manager'],
      requiresSodWithAssessor: false,
      requiresReason: true,
      requiresZeroBlockingIssues: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'NOT_ASSESSED',
      toStatus: 'READY_FOR_REVIEW',
      authorizedActorCategories: ['inspector', 'dispatcher', 'supervisor', 'fleet_manager'],
      requiresSodWithAssessor: false,
      requiresReason: false,
      requiresZeroBlockingIssues: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'INCOMPLETE',
      toStatus: 'INCOMPLETE',
      authorizedActorCategories: ['inspector', 'dispatcher', 'supervisor', 'fleet_manager'],
      requiresSodWithAssessor: false,
      requiresReason: false,
      requiresZeroBlockingIssues: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'INCOMPLETE',
      toStatus: 'BLOCKED',
      authorizedActorCategories: ['inspector', 'dispatcher', 'supervisor', 'fleet_manager'],
      requiresSodWithAssessor: false,
      requiresReason: true,
      requiresZeroBlockingIssues: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'INCOMPLETE',
      toStatus: 'READY_FOR_REVIEW',
      authorizedActorCategories: ['inspector', 'dispatcher', 'supervisor', 'fleet_manager'],
      requiresSodWithAssessor: false,
      requiresReason: false,
      requiresZeroBlockingIssues: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'BLOCKED',
      toStatus: 'INCOMPLETE',
      authorizedActorCategories: ['inspector', 'supervisor', 'fleet_manager'],
      requiresSodWithAssessor: false,
      requiresReason: true,
      requiresZeroBlockingIssues: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'BLOCKED',
      toStatus: 'READY_FOR_REVIEW',
      authorizedActorCategories: ['inspector', 'supervisor', 'fleet_manager'],
      requiresSodWithAssessor: false,
      requiresReason: true,
      requiresZeroBlockingIssues: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'READY_FOR_REVIEW',
      toStatus: 'READY_ASSESSMENT',
      authorizedActorCategories: ['supervisor', 'dispatcher', 'fleet_manager'],
      requiresSodWithAssessor: true,
      requiresReason: false,
      requiresZeroBlockingIssues: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'READY_FOR_REVIEW',
      toStatus: 'BLOCKED',
      authorizedActorCategories: ['supervisor', 'dispatcher', 'fleet_manager', 'inspector'],
      requiresSodWithAssessor: false,
      requiresReason: true,
      requiresZeroBlockingIssues: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'READY_FOR_REVIEW',
      toStatus: 'INCOMPLETE',
      authorizedActorCategories: ['supervisor', 'dispatcher', 'fleet_manager', 'inspector'],
      requiresSodWithAssessor: false,
      requiresReason: true,
      requiresZeroBlockingIssues: false,
      isTerminalTarget: false,
    },
  ]);

// ---------------------------------------------------------------------------
// Evidence, Document & Policy Contracts
// ---------------------------------------------------------------------------

export interface ReadinessDocumentRef {
  readonly evidenceRefId: ReadinessEvidenceRefId;
  readonly tenantId: TenantId;
  readonly documentKind: string;
  readonly referenceCode: string;
  readonly digestSha256: string;
  readonly capturedAtUtc: string;
  readonly validUntilDateIso: string | null;
  readonly verificationState: FleetIdentityVerificationState;
  readonly storageAvailability: AdapterAvailabilityState;
  readonly isLiveVerified: false;
}

export interface SafetyChecklistItem {
  readonly itemCode: SafetyChecklistItemCode;
  readonly mandatory: boolean;
  readonly outcome: ChecklistOutcome;
  readonly evidenceRefId: ReadinessEvidenceRefId | null;
  readonly note: string | null;
}

export interface ReadinessPolicyContext {
  readonly policyRefId: ReadinessPolicyRefId;
  readonly tenantId: TenantId;
  readonly maxEvidenceAgeMinutes: number;
  readonly requiredSafetyItems: readonly SafetyChecklistItemCode[];
  readonly requireQualificationDocs: boolean;
  readonly allowReadyWithWarnings: boolean;
  readonly policyRatified: boolean;
}

// ---------------------------------------------------------------------------
// Four Readiness Domain Sections
// ---------------------------------------------------------------------------

export interface VehicleReadinessSection {
  readonly vehicleRefId: VehicleRefId;
  readonly readinessCheckId: VehicleReadinessCheckId | null;
  readonly registryStatus: VehicleRegistryStatus;
  readonly availabilityState: VehicleAvailabilityState;
  readonly registrationDoc: ReadinessDocumentRef | null;
  readonly maintenanceInspectionDoc: ReadinessDocumentRef | null;
  readonly capacityCompatible: boolean;
  readonly safetyChecklist: readonly SafetyChecklistItem[];
  readonly activeBlockingDefects: readonly string[];
}

export interface PersonnelReadinessSection {
  readonly driverRef: DriverAssignmentRef | null;
  readonly salesmanRef: SalesmanAssignmentRef | null;
  readonly requireSalesmanAssignment: boolean;
  readonly assignmentValidFromUtc: string;
  readonly assignmentValidUntilUtc: string;
  readonly qualificationDocs: readonly ReadinessDocumentRef[];
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrDirectoryBacked: false;
}

export interface RouteReadinessSection {
  readonly territoryId: SalesTerritoryId;
  readonly routeVersionId: RouteVersionId;
  readonly plannedVisitIds: readonly CustomerVisitId[];
  readonly routeVehicleCompatible: boolean;
  readonly routeInformationComplete: boolean;
  readonly routeStatusVerified: boolean;
}

export interface StockAndLoadingReadinessSection {
  readonly loadRequestId: VanLoadOrderId | null;
  readonly loadingStatus: VanLoadingStatus | null;
  readonly loadingVerificationComplete: boolean;
  readonly stockSnapshotId: VanStockSnapshotId | null;
  readonly stockReconRunId: VehicleStockReconciliationRunId | null;
  readonly unresolvedMandatoryDiscrepancies: number;
  readonly missingStockWarning: boolean;
  readonly damagedStockWarning: boolean;
  readonly expiredStockWarning: boolean;
  readonly quarantinedStockWarning: boolean;
  readonly createsStockAuthority: false;
  readonly determinesSellableInventory: false;
}

// ---------------------------------------------------------------------------
// Assessment Record, History, Transitions & Authorities
// ---------------------------------------------------------------------------

export interface ReassessmentHistoryEntry {
  readonly priorAssessmentId: PreTripReadinessAssessmentId;
  readonly priorStatus: PreTripReadinessStatus;
  readonly supersededAtUtc: string;
  readonly reason: string;
}

export interface PreTripReadinessAssessment {
  readonly contractVersion: typeof PRE_TRIP_READINESS_CONTRACT_VERSION;
  readonly assessmentId: PreTripReadinessAssessmentId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly plannedTripStartUtc: string;
  readonly plannedTripEndUtc: string;
  readonly assessedAtUtc: string;
  readonly assessedByActorId: ActorId;
  readonly assessedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly reviewedByActorId: ActorId | null;
  readonly status: PreTripReadinessStatus;
  readonly statusReason: string | null;
  readonly supersedesAssessmentId: PreTripReadinessAssessmentId | null;
  readonly reassessmentHistory: readonly ReassessmentHistoryEntry[];
  readonly vehicle: VehicleReadinessSection;
  readonly personnel: PersonnelReadinessSection;
  readonly route: RouteReadinessSection;
  readonly stockAndLoading: StockAndLoadingReadinessSection;
  readonly evidenceRefs: readonly ReadinessDocumentRef[];
  readonly version: number;
  readonly authorizesDispatch: false;
  readonly isLiveInspection: false;
  readonly stockPosted: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
}

export interface TransitionPreTripReadinessRequest {
  readonly contractVersion: typeof PRE_TRIP_READINESS_CONTRACT_VERSION;
  readonly operationId: ReadinessOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly assessmentId: PreTripReadinessAssessmentId;
  readonly expectedVersion: number;
  readonly targetStatus: PreTripReadinessStatus;
  readonly reason: string | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: ReadinessActorCategory;
  readonly requestedAtUtc: string;
}

export interface PreTripReadinessAuthorityAvailability {
  readonly identityAuthority: AdapterAvailabilityState;
  readonly vehicleRegistryAuthority: AdapterAvailabilityState;
  readonly routeRegistryAuthority: AdapterAvailabilityState;
  readonly loadingWorkflowAuthority: AdapterAvailabilityState;
  readonly stockVisibilityAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
}

export interface PreTripReadinessIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operationId: ReadinessOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
}
