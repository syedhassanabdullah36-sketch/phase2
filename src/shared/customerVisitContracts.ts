/**
 * P9.05 — Customer Visit Management Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts for the DISTROVA Van Sales
 * customer visit lifecycle, execution evidence, outcome categories, and
 * untrusted offline visit synchronization proposals.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - P3.1 / P3.2 / P3.x: `ProductId` (`./catalogue.ts`), `UnitId` (`./catalogueTaxonomy.ts`),
 *   `ScaledQuantity` (`./quantity.ts`)
 * - P3.7.2-B Custody: `VehicleRefId` (`./custodyContracts.ts`)
 * - P5 Canonical Identity: `PartyId`, `CustomerId` (`./partyIdentityContracts.ts`),
 *   `OutletId` (`./outletIdentityContracts.ts`)
 * - P6 Sales Reference: `SalesOrderId` (`./salesOrderContracts.ts`, reference-only)
 * - P8 Delivery: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`), `DeliveryOfflineOpId` (`./deliveryContracts.ts`)
 * - P9.02 Van Sales: `CustomerVisitId`, `RouteVersionId`, `RouteStopTemplateId`,
 *   `SalesTerritoryId`, `VanTripId`, `VanCrewAssignmentId`, `AdapterAvailabilityState`,
 *   `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`, doc-only)
 * - P9.03 Vehicle Fleet: `DriverAssignmentRef`, `SalesmanAssignmentRef`, `FleetActorCategory`
 * - P9.04 Route & Territory: `CustomerRefVerificationState`, `PlannedVisitWindow`
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Zero DB tables, migrations, durable offline queues, APIs, UI, GPS/geofencing,
 *   attendance verification, or sales/order/stock/financial posting.
 * - Offline records are UNTRUSTED PROPOSALS requiring server-side revalidation.
 * - Zero fabricated `EmployeeId`, customer, GPS location, order, receipt, or delivery.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER, type DeliveryOfflineOpId } from './deliveryContracts.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { CustomerRefVerificationState, PlannedVisitWindow } from './routeTerritoryContracts.ts';
import type { SalesOrderId } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type CustomerVisitId,
  type RouteStopTemplateId,
  type RouteVersionId,
  type SalesTerritoryId,
  type VanCrewAssignmentId,
  type VanTripId,
} from './vanSalesContracts.ts';
import type {
  DriverAssignmentRef,
  FleetActorCategory,
  SalesmanAssignmentRef,
} from './vehicleFleetContracts.ts';

// ---------------------------------------------------------------------------
// Version, Size Caps & Governance Non-Claims
// ---------------------------------------------------------------------------

export const CUSTOMER_VISIT_CONTRACT_VERSION = 'p9.05.v1' as const;
export const CUSTOMER_VISIT_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const CUSTOMER_VISIT_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_VISIT_TEXT_LENGTH = 512 as const;
export const MAX_VISIT_SUMMARY_LENGTH = 1_000 as const;
export const MAX_VISIT_REASON_LENGTH = 256 as const;
export const MAX_VISIT_FOLLOW_UPS = 10 as const;
export const MAX_VISIT_PRODUCT_INTERESTS = 50 as const;
export const MAX_VISIT_EVIDENCE_ITEMS = 20 as const;
export const MINUTES_PER_UTC_DAY = 1440 as const;

export const CUSTOMER_VISIT_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.05 validators enforce structural, chronological, tenant, lifecycle, and supplied-context rules ONLY. Durable offline persistence, cross-process replay idempotency, attendance proof, and concurrent visit protection require future PostgreSQL and durable device queue infrastructure (blocked by IR-01 / RC-DB-01 / RC-IDEM-01 / NO_DURABLE_OFFLINE_QUEUE).' as const;

export const CUSTOMER_VISIT_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  ownsCustomerIdentity: false as const,
  ownsRouteOrStopDefinitions: false as const,
  ownsFleetOrVehicleAssignments: false as const,
  ownsSalesOrOrderAuthority: false as const,
  ownsDeliveryOrReverseLogistics: false as const,
  hasCanonicalP5EmployeeId: false as const,
  verifiesGpsOrPhysicalPresence: false as const,
  verifiesCustomerSignature: false as const,
  durableOfflinePersistenceImplemented: false as const,
  durableReplayIdempotencyImplemented: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
});

export const CUSTOMER_VISIT_PERMISSIONS = Object.freeze({
  VISIT_READ: `${DomainId.CoreDistribution}:van:visit:read` as PermissionCode,
  VISIT_PLAN: `${DomainId.CoreDistribution}:van:visit:plan` as PermissionCode,
  VISIT_ASSIGN: `${DomainId.CoreDistribution}:van:visit:assign` as PermissionCode,
  VISIT_EXECUTE: `${DomainId.CoreDistribution}:van:visit:execute` as PermissionCode,
  VISIT_RESCHEDULE: `${DomainId.CoreDistribution}:van:visit:reschedule` as PermissionCode,
  VISIT_CANCEL: `${DomainId.CoreDistribution}:van:visit:cancel` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.05-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const visitEvidenceIdBrand: unique symbol;
declare const visitOperationIdBrand: unique symbol;
declare const visitFollowUpIdBrand: unique symbol;
declare const visitProductInterestIdBrand: unique symbol;

export type VisitEvidenceId = string & { readonly [visitEvidenceIdBrand]: true };
export type VisitOperationId = string & { readonly [visitOperationIdBrand]: true };
export type VisitFollowUpId = string & { readonly [visitFollowUpIdBrand]: true };
export type VisitProductInterestId = string & { readonly [visitProductInterestIdBrand]: true };

export const asVisitEvidenceId = (v: string): VisitEvidenceId => v as VisitEvidenceId;
export const asVisitOperationId = (v: string): VisitOperationId => v as VisitOperationId;
export const asVisitFollowUpId = (v: string): VisitFollowUpId => v as VisitFollowUpId;
export const asVisitProductInterestId = (v: string): VisitProductInterestId =>
  v as VisitProductInterestId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum CustomerVisitErrorCode {
  MalformedInput = 'VST_MALFORMED_INPUT',
  HostileInput = 'VST_HOSTILE_INPUT',
  PayloadOversized = 'VST_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VST_INVALID_IDENTIFIER',
  CrossTenantReference = 'VST_CROSS_TENANT_REFERENCE',
  CustomerMismatch = 'VST_CUSTOMER_MISMATCH',
  CustomerIdentityUnverified = 'VST_CUSTOMER_IDENTITY_UNVERIFIED',
  CustomerAuthorityUnavailable = 'VST_CUSTOMER_AUTHORITY_UNAVAILABLE',
  RouteMismatch = 'VST_ROUTE_MISMATCH',
  RouteStopInvalid = 'VST_ROUTE_STOP_INVALID',
  MissingRequiredContext = 'VST_MISSING_REQUIRED_CONTEXT',
  InvalidDate = 'VST_INVALID_DATE',
  InvalidTimestamp = 'VST_INVALID_TIMESTAMP',
  InvalidVisitWindow = 'VST_INVALID_VISIT_WINDOW',
  InvalidChronology = 'VST_INVALID_CHRONOLOGY',
  InvalidStatus = 'VST_INVALID_STATUS',
  InvalidTransition = 'VST_INVALID_TRANSITION',
  TerminalStateLocked = 'VST_TERMINAL_STATE_LOCKED',
  ImmutableFieldViolation = 'VST_IMMUTABLE_FIELD_VIOLATION',
  InvalidVersion = 'VST_INVALID_VERSION',
  DuplicateVisit = 'VST_DUPLICATE_VISIT',
  DuplicateOperationId = 'VST_DUPLICATE_OPERATION_ID',
  IdempotencyPayloadConflict = 'VST_IDEMPOTENCY_PAYLOAD_CONFLICT',
  InvalidAssignment = 'VST_INVALID_ASSIGNMENT',
  InvalidOutcome = 'VST_INVALID_OUTCOME',
  MissingCompletionEvidence = 'VST_MISSING_COMPLETION_EVIDENCE',
  InvalidReschedule = 'VST_INVALID_RESCHEDULE',
  InvalidCancellation = 'VST_INVALID_CANCELLATION',
  InvalidQuantity = 'VST_INVALID_QUANTITY',
  OfflineProposalViolation = 'VST_OFFLINE_PROPOSAL_VIOLATION',
  UnverifiedEvidenceClaim = 'VST_UNVERIFIED_EVIDENCE_CLAIM',
  AuthorityUnavailable = 'VST_AUTHORITY_UNAVAILABLE',
  UnauthorizedActorCategory = 'VST_UNAUTHORIZED_ACTOR_CATEGORY',
  ClientAuthClaimForbidden = 'VST_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'VST_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'VST_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type VisitLifecycleStatus =
  | 'PLANNED'
  | 'ASSIGNED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'MISSED'
  | 'SKIPPED'
  | 'RESCHEDULED'
  | 'CANCELLED';

export type VisitPriority = 'low' | 'normal' | 'high' | 'urgent';

export type VisitPurpose =
  | 'sales_order'
  | 'delivery_followup'
  | 'collection_followup'
  | 'merchandising'
  | 'relationship_check'
  | 'return_intake'
  | 'other';

export type VisitOutcomeCode =
  | 'ORDER_PLACED'
  | 'NO_ORDER'
  | 'CUSTOMER_UNAVAILABLE'
  | 'CUSTOMER_REFUSED'
  | 'SHOP_CLOSED'
  | 'CREDIT_OR_COMMERCIAL_ISSUE'
  | 'RESCHEDULED'
  | 'OTHER';

export type VisitEvidenceCaptureMethod =
  | 'manual_entry'
  | 'device_camera_unverified'
  | 'client_location_unverified'
  | 'paper_scan_unverified';

export type OfflineSyncState =
  | 'PENDING_SYNC'
  | 'UNDER_SERVER_REVALIDATION'
  | 'ACCEPTED_PROPOSAL'
  | 'CONFLICT_DETECTED'
  | 'REJECTED';

export type OfflineVisitAction =
  | 'CHECK_IN'
  | 'CHECK_OUT'
  | 'COMPLETE_VISIT'
  | 'MARK_MISSED'
  | 'SKIP_VISIT'
  | 'PROPOSE_RESCHEDULE';

export interface VisitTransitionRuleSpec {
  readonly fromStatus: VisitLifecycleStatus;
  readonly toStatus: VisitLifecycleStatus;
  readonly authorizedActorCategories: readonly FleetActorCategory[];
  readonly requiresOutcomeEvidence: boolean;
  readonly requiresRescheduleWindow: boolean;
  readonly requiresReason: boolean;
  readonly isTerminalTarget: boolean;
}

export const VISIT_TERMINAL_STATUSES: ReadonlySet<VisitLifecycleStatus> = new Set([
  'COMPLETED',
  'MISSED',
  'SKIPPED',
  'RESCHEDULED',
  'CANCELLED',
]);

export const CUSTOMER_VISIT_TRANSITION_RULES: readonly VisitTransitionRuleSpec[] = Object.freeze([
  {
    fromStatus: 'PLANNED',
    toStatus: 'ASSIGNED',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'PLANNED',
    toStatus: 'RESCHEDULED',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: true,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'PLANNED',
    toStatus: 'CANCELLED',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'ASSIGNED',
    toStatus: 'IN_PROGRESS',
    authorizedActorCategories: ['driver', 'salesman', 'dispatcher', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'ASSIGNED',
    toStatus: 'MISSED',
    authorizedActorCategories: ['driver', 'salesman', 'dispatcher', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'ASSIGNED',
    toStatus: 'SKIPPED',
    authorizedActorCategories: ['driver', 'salesman', 'dispatcher', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'ASSIGNED',
    toStatus: 'RESCHEDULED',
    authorizedActorCategories: ['dispatcher', 'supervisor', 'salesman'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: true,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'ASSIGNED',
    toStatus: 'CANCELLED',
    authorizedActorCategories: ['dispatcher', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'IN_PROGRESS',
    toStatus: 'COMPLETED',
    authorizedActorCategories: ['driver', 'salesman', 'supervisor'],
    requiresOutcomeEvidence: true,
    requiresRescheduleWindow: false,
    requiresReason: false,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'IN_PROGRESS',
    toStatus: 'MISSED',
    authorizedActorCategories: ['driver', 'salesman', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'IN_PROGRESS',
    toStatus: 'SKIPPED',
    authorizedActorCategories: ['driver', 'salesman', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'IN_PROGRESS',
    toStatus: 'RESCHEDULED',
    authorizedActorCategories: ['driver', 'salesman', 'dispatcher', 'supervisor'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: true,
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'IN_PROGRESS',
    toStatus: 'CANCELLED',
    authorizedActorCategories: ['supervisor', 'dispatcher'],
    requiresOutcomeEvidence: false,
    requiresRescheduleWindow: false,
    requiresReason: true,
    isTerminalTarget: true,
  },
]);

// ---------------------------------------------------------------------------
// Evidence, Follow-Up & Product Interest Contracts
// ---------------------------------------------------------------------------

export interface VisitFollowUpRequirement {
  readonly followUpId: VisitFollowUpId;
  readonly summary: string;
  readonly dueDateIso: string;
  readonly assignedRole: FleetActorCategory;
}

export interface VisitProductInterestRef {
  readonly interestId: VisitProductInterestId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  /** Optional exact `BigInt` scaled quantity (`QUANTITY_SCALE = 1000`). */
  readonly indicatedQty: ScaledQuantity | null;
  readonly note: string | null;
}

export interface VisitEvidenceArtifactRef {
  readonly evidenceId: VisitEvidenceId;
  readonly tenantId: TenantId;
  readonly captureMethod: VisitEvidenceCaptureMethod;
  readonly referenceCode: string;
  readonly digestSha256: string;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  readonly storageAvailability: AdapterAvailabilityState;
}

export interface VisitExecutionEvidence {
  readonly checkInAtUtc: string | null;
  readonly checkOutAtUtc: string | null;
  readonly outcomeCode: VisitOutcomeCode | null;
  readonly outcomeReasonCode: string | null;
  readonly otherOutcomeExplanation: string | null;
  readonly interactionSummary: string | null;
  readonly followUps: readonly VisitFollowUpRequirement[];
  readonly productInterests: readonly VisitProductInterestRef[];
  /** Reference-only pointer to a P6 SalesOrder; NEVER establishes an accepted sale. */
  readonly orderIntentRefId: SalesOrderId | null;
  readonly artifacts: readonly VisitEvidenceArtifactRef[];
  readonly captureMethod: VisitEvidenceCaptureMethod;
  readonly provenanceNote: string;
  readonly gpsVerified: false;
  readonly physicalPresenceVerified: false;
  readonly customerSignatureVerified: false;
  readonly authorizesOrderOrSale: false;
}

// ---------------------------------------------------------------------------
// Core Customer Visit Record & Requests
// ---------------------------------------------------------------------------

export interface CustomerVisitRecord {
  readonly contractVersion: typeof CUSTOMER_VISIT_CONTRACT_VERSION;
  readonly visitId: CustomerVisitId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly territoryId: SalesTerritoryId;
  readonly routeVersionId: RouteVersionId;
  readonly routeStopId: RouteStopTemplateId;
  readonly plannedDateIso: string;
  readonly plannedWindow: PlannedVisitWindow;
  readonly priority: VisitPriority;
  readonly purpose: VisitPurpose;
  readonly vanTripId: VanTripId | null;
  readonly vehicleRefId: VehicleRefId | null;
  readonly linkedFleetAssignmentId: VanCrewAssignmentId | null;
  readonly driverRef: DriverAssignmentRef | null;
  readonly salesmanRef: SalesmanAssignmentRef | null;
  readonly status: VisitLifecycleStatus;
  readonly statusReason: string | null;
  readonly rescheduledFromVisitId: CustomerVisitId | null;
  readonly rescheduledToVisitId: CustomerVisitId | null;
  readonly nextPlannedDateIso: string | null;
  readonly nextPlannedWindow: PlannedVisitWindow | null;
  readonly evidence: VisitExecutionEvidence | null;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly hasCanonicalP5EmployeeId: false;
  readonly ownsOrderOrSalesAuthority: false;
  readonly authorizesAttendanceOrPresence: false;
  readonly providesDurableUniqueness: false;
}

export interface CreateCustomerVisitRequest {
  readonly contractVersion: typeof CUSTOMER_VISIT_CONTRACT_VERSION;
  readonly operationId: VisitOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly visit: CustomerVisitRecord;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

export interface TransitionCustomerVisitRequest {
  readonly contractVersion: typeof CUSTOMER_VISIT_CONTRACT_VERSION;
  readonly operationId: VisitOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly visitId: CustomerVisitId;
  readonly expectedVersion: number;
  readonly targetStatus: VisitLifecycleStatus;
  readonly reason: string | null;
  readonly evidence: VisitExecutionEvidence | null;
  readonly nextPlannedDateIso: string | null;
  readonly nextPlannedWindow: PlannedVisitWindow | null;
  readonly rescheduledToVisitId: CustomerVisitId | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: FleetActorCategory;
  readonly requestedAtUtc: string;
}

// ---------------------------------------------------------------------------
// Untrusted Offline Visit Synchronization Proposal Contracts
// ---------------------------------------------------------------------------

export interface OfflineServerRevalidationChecks {
  readonly identityVerified: boolean;
  readonly tenantMatched: boolean;
  readonly routeAndStopMatched: boolean;
  readonly lifecycleTransitionLegal: boolean;
  readonly idempotencyChecked: boolean;
  readonly chronologyValid: boolean;
}

export interface OfflineVisitOperationEnvelope {
  readonly contractVersion: typeof CUSTOMER_VISIT_CONTRACT_VERSION;
  readonly clientOperationId: DeliveryOfflineOpId;
  readonly visitOperationId: VisitOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly visitId: CustomerVisitId;
  readonly deviceId: string;
  readonly capturedAtDeviceUtc: string;
  readonly captureMethod: VisitEvidenceCaptureMethod;
  readonly proposedAction: OfflineVisitAction;
  readonly syncState: OfflineSyncState;
  readonly proposedByActorId: ActorId;
  readonly proposedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly proposedEvidence: VisitExecutionEvidence | null;
  readonly proposedNextDateIso: string | null;
  readonly proposedNextWindow: PlannedVisitWindow | null;
  readonly proposedReason: string | null;
  readonly revalidationChecks: OfflineServerRevalidationChecks;
  readonly revalidationRequired: true;
  readonly untrustedProposal: true;
  readonly authorizesIdentity: false;
  readonly authorizesAttendance: false;
  readonly authorizesSales: false;
  readonly authorizesStock: false;
  readonly authorizesFinancialAction: false;
  readonly durableOfflineQueueAvailable: false;
}

export interface OfflineVisitOutcomeResult {
  readonly clientOperationId: DeliveryOfflineOpId;
  readonly outcome: 'ACCEPTED_PROPOSAL' | 'CONFLICT_DETECTED' | 'REJECTED';
  readonly reasonCodes: readonly CustomerVisitErrorCode[];
  readonly serverRevalidationRequired: true;
  readonly durablePersistConfirmed: false;
}

export interface CustomerVisitAuthorityAvailability {
  readonly identityAuthority: AdapterAvailabilityState;
  readonly customerIdentityAuthority: AdapterAvailabilityState;
  readonly routeRegistryAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
  readonly offlineQueueAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
}

export interface CustomerVisitIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operationId: VisitOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
}
