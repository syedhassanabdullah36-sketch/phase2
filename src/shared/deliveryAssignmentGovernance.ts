/**
 * P8.08 — Driver, Vehicle & Assignment Governance Contracts.
 *
 * Pure, DB-agnostic, fail-closed contracts integrating P8.03–P8.07 without
 * inventing a canonical P5 `EmployeeId`, live employee directory, vehicle
 * registry, or live authorization infrastructure.
 *
 * VERIFIED REPOSITORY BASELINE:
 * - NO canonical P5 `EmployeeId` exists (`P8.02` audit finding preserved).
 *   Driver identity references existing `ActorId` + `ResponsibleCustodian`
 *   plus optional scoped unresolved external reference.
 * - NO live HR/employee directory, vehicle registry, or `resolvePrincipal`
 *   wiring (`MW-GAP-10`). Missing evidence yields explicit unavailable/unknown.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type {
  ResponsibleCustodian,
  VehicleCustodyReference,
  VehicleRefId,
} from './custodyContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAssignment,
  type DeliveryAssignmentStatus,
  type DeliveryTripId,
  type DeliveryTripStatus,
} from './deliveryContracts.ts';
import type { UntrustedClientClaims } from './deliveryWorkflowEngine.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import type {
  DriverAssignmentRefId,
  NormalizedCapacityMeasurement,
  VehicleCapacitySpec,
} from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';

export const DELIVERY_ASSIGNMENT_GOVERNANCE_VERSION = 'p8.08.v1' as const;

export const ASSIGNMENT_NON_CLAIMS = Object.freeze({
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  hasCanonicalP5EmployeeId: false as const,
  isLiveHrDirectoryBacked: false as const,
  isLiveVehicleRegistryBacked: false as const,
  isLiveAuthorization: false as const,
  executesAssignment: false as const,
  authorizesDispatch: false as const,
  enablesWarehousePosting: false as const,
  reservesInventory: false as const,
  postsFinancialReceipt: false as const,
});

// ---------------------------------------------------------------------------
// Operations, Error Codes & Dependency Availability
// ---------------------------------------------------------------------------

export type DeliveryAssignmentOperation =
  | 'propose_assign'
  | 'replace_reassign'
  | 'cancel_revoke'
  | 'check_handover_readiness';

export type EvidenceAvailabilityState = 'verified_available' | 'unavailable' | 'unverified';

export enum DeliveryAssignmentErrorCode {
  DriverIdentityUnavailable = 'DLV_ASN_DRIVER_IDENTITY_UNAVAILABLE',
  DriverIneligible = 'DLV_ASN_DRIVER_INELIGIBLE',
  VehicleRegistryUnavailable = 'DLV_ASN_VEHICLE_REGISTRY_UNAVAILABLE',
  VehicleIneligible = 'DLV_ASN_VEHICLE_INELIGIBLE',
  DriverVehicleIncompatible = 'DLV_ASN_DRIVER_VEHICLE_INCOMPATIBLE',
  VehicleAsCustodian = 'DLV_ASN_VEHICLE_AS_CUSTODIAN',
  CapacityUnknown = 'DLV_ASN_CAPACITY_UNKNOWN',
  CapacityExceeded = 'DLV_ASN_CAPACITY_EXCEEDED',
  UnitIncompatible = 'DLV_ASN_UNIT_INCOMPATIBLE',
  AssignmentConflict = 'DLV_ASN_CONFLICT',
  DuplicateOperation = 'DLV_ASN_DUPLICATE_OPERATION',
  IdempotencyPayloadConflict = 'DLV_ASN_IDEMPOTENCY_CONFLICT',
  StaleVersion = 'DLV_ASN_STALE_VERSION',
  TerminalTripForbidden = 'DLV_ASN_TERMINAL_TRIP_FORBIDDEN',
  TripStateInvalid = 'DLV_ASN_TRIP_STATE_INVALID',
  InvalidValidityPeriod = 'DLV_ASN_INVALID_VALIDITY_PERIOD',
  CrossTenantMismatch = 'DLV_ASN_CROSS_TENANT_MISMATCH',
  AuthUnavailable = 'DLV_ASN_AUTH_UNAVAILABLE',
  WarehouseAccessUnavailable = 'DLV_ASN_WAREHOUSE_ACCESS_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_ASN_UNTRUSTED_AUTH_CLAIM',
  ApprovalUnavailableOrInvalid = 'DLV_ASN_APPROVAL_INVALID',
  SodViolation = 'DLV_ASN_SOD_VIOLATION',
  AiActorForbidden = 'DLV_ASN_AI_ACTOR_FORBIDDEN',
  HistoryOverwriteForbidden = 'DLV_ASN_HISTORY_OVERWRITE_FORBIDDEN',
  ReassignmentReasonRequired = 'DLV_ASN_REASSIGNMENT_REASON_REQUIRED',
  NonClaimBoundaryBreach = 'DLV_ASN_NON_CLAIM_BREACH',
}

export interface AssignmentGovernanceIssue {
  readonly code: DeliveryAssignmentErrorCode;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Driver & Vehicle Evidence (NO Invented P5 EmployeeId)
// ---------------------------------------------------------------------------

export interface DriverEligibilityEvidence {
  readonly tenantId: TenantId;
  /** Canonical existing security ActorId (NO invented P5 EmployeeId). */
  readonly driverActorId: ActorId;
  readonly driverActorKind: ActorKind;
  /** Separate P3.7.2-B responsible custodian reference (must never equal vehicleRefId). */
  readonly custodianRef: ResponsibleCustodian;
  /** Optional unresolved external HR/payroll reference pending P8-OD-04. */
  readonly externalUnresolvedDriverRef: string | null;
  readonly directoryAvailability: EvidenceAvailabilityState;
  readonly employmentStatus: 'active' | 'inactive' | 'suspended' | 'unknown';
  readonly authorizedWarehouseIds: readonly WarehouseId[];
  readonly qualifiedVehicleClasses: readonly string[];
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrDirectoryBacked: false;
}

export interface VehicleCapabilityEvidence {
  readonly tenantId: TenantId;
  readonly vehicleRef: VehicleCustodyReference;
  readonly registryAvailability: EvidenceAvailabilityState;
  readonly operationalStatus: 'active' | 'maintenance' | 'retired' | 'unknown';
  readonly vehicleClass: string | null;
  readonly capacitySpec: VehicleCapacitySpec | null;
  readonly isLiveVehicleRegistryBacked: false;
}

export interface ExistingAssignmentSnapshot {
  readonly assignmentRefId: DriverAssignmentRefId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly driverActorId: ActorId;
  readonly vehicleRefId: VehicleRefId;
  readonly status: DeliveryAssignmentStatus;
  readonly version: number;
  readonly validFromUtc: string;
  readonly validUntilUtc: string;
}

export interface AssignmentApprovalEvidence {
  readonly approvalAuthorityAvailability: EvidenceAvailabilityState;
  readonly approvalRefId: string | null;
  readonly status: 'approved' | 'rejected' | 'pending' | 'expired' | 'not_provided';
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
  readonly reason: string | null;
}

export interface AssignmentAuthContext {
  readonly authResolverAvailable: boolean;
  readonly warehouseAccessVerified: boolean | null;
  readonly proposerActorId: ActorId;
  readonly proposerActorKind: ActorKind;
  readonly handoverIssuerActorId?: ActorId | null;
  readonly handoverIssuerActorKind?: ActorKind | null;
  readonly untrustedClientClaims?: UntrustedClientClaims | null;
}

export interface EvaluateAssignmentInput {
  readonly operation: DeliveryAssignmentOperation;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly warehouseId: WarehouseId;
  readonly tripStatus: DeliveryTripStatus;
  readonly assignmentRefId: DriverAssignmentRefId;
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly expectedVersion: number;
  readonly currentVersion: number;
  readonly validFromUtc: string;
  readonly validUntilUtc: string;
  readonly driver: DriverEligibilityEvidence;
  readonly vehicle: VehicleCapabilityEvidence;
  readonly auth: AssignmentAuthContext;
  readonly approval: AssignmentApprovalEvidence | null;
  readonly plannedLoadMeasurements?: readonly NormalizedCapacityMeasurement[];
  readonly currentActiveTripAssignment?: ExistingAssignmentSnapshot | null;
  readonly otherActiveAssignments?: readonly ExistingAssignmentSnapshot[];
  readonly historicalAssignmentIds?: readonly DriverAssignmentRefId[];
  readonly supersedesAssignmentRefId?: DriverAssignmentRefId | null;
  readonly reason?: string | null;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

export interface AssignmentGovernanceOutcome {
  readonly governanceVersion: typeof DELIVERY_ASSIGNMENT_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly operation: DeliveryAssignmentOperation;
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly nextVersion: number | null;
  readonly requiresServerSideAuthorization: true;
  readonly handoverReady: boolean;
  readonly capacityStatus: 'within_limit' | 'exceeded' | 'unknown_or_missing' | 'incompatible_unit';
  readonly preservedHistoryRefIds: readonly DriverAssignmentRefId[];
  readonly proposedAssignmentPreview: DeliveryAssignment | null;
  readonly issues: readonly AssignmentGovernanceIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly isPurePolicyEvaluationOnly: true;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrDirectoryBacked: false;
  readonly isLiveVehicleRegistryBacked: false;
  readonly isLiveAuthorization: false;
  readonly executesAssignment: false;
  readonly authorizesDispatch: false;
  readonly enablesWarehousePosting: false;
  readonly reservesInventory: false;
}

// ---------------------------------------------------------------------------
// Reassignment & Recovery Playbooks (8+ Explicit Correction Paths)
// ---------------------------------------------------------------------------

export type AssignmentRecoveryScenario =
  | 'wrong_driver'
  | 'wrong_vehicle'
  | 'driver_unavailable'
  | 'vehicle_unavailable'
  | 'trip_modified_after_assignment'
  | 'assignment_conflict'
  | 'approval_rejected'
  | 'stale_or_duplicate'
  | 'interrupted_reassignment';

export interface AssignmentRecoveryPlaybook {
  readonly scenario: AssignmentRecoveryScenario;
  readonly preservesHistory: true;
  readonly requiresNewVersionedAssignment: boolean;
  readonly requiresExplicitReason: boolean;
  readonly requiresIndependentApproval: boolean;
  readonly autoAuthorizesDispatch: false;
  readonly recommendedAction: string;
}

export const ASSIGNMENT_RECOVERY_PLAYBOOKS: Readonly<
  Record<AssignmentRecoveryScenario, AssignmentRecoveryPlaybook>
> = Object.freeze({
  wrong_driver: Object.freeze({
    scenario: 'wrong_driver',
    preservesHistory: true,
    requiresNewVersionedAssignment: true,
    requiresExplicitReason: true,
    requiresIndependentApproval: true,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Supersede existing active assignment with a new DriverAssignmentRefId referencing supersedesAssignmentRefId and explicit reason; retain prior record immutably.',
  }),
  wrong_vehicle: Object.freeze({
    scenario: 'wrong_vehicle',
    preservesHistory: true,
    requiresNewVersionedAssignment: true,
    requiresExplicitReason: true,
    requiresIndependentApproval: true,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Supersede existing active assignment with verified replacement VehicleCustodyReference and re-run capacity/class checks before handover.',
  }),
  driver_unavailable: Object.freeze({
    scenario: 'driver_unavailable',
    preservesHistory: true,
    requiresNewVersionedAssignment: true,
    requiresExplicitReason: true,
    requiresIndependentApproval: true,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Revoke or supersede unavailable driver assignment immediately, halt dispatch handover, and assign an active eligible replacement driver.',
  }),
  vehicle_unavailable: Object.freeze({
    scenario: 'vehicle_unavailable',
    preservesHistory: true,
    requiresNewVersionedAssignment: true,
    requiresExplicitReason: true,
    requiresIndependentApproval: true,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Revoke or supersede assignment referencing unavailable/maintenance vehicle, halt dispatch handover, and re-verify capacity with replacement vehicle.',
  }),
  trip_modified_after_assignment: Object.freeze({
    scenario: 'trip_modified_after_assignment',
    preservesHistory: true,
    requiresNewVersionedAssignment: false,
    requiresExplicitReason: true,
    requiresIndependentApproval: false,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Re-evaluate check_handover_readiness against updated trip load/stops; supersede assignment only if driver/vehicle compatibility or capacity changed.',
  }),
  assignment_conflict: Object.freeze({
    scenario: 'assignment_conflict',
    preservesHistory: true,
    requiresNewVersionedAssignment: true,
    requiresExplicitReason: true,
    requiresIndependentApproval: true,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Block conflicting overlap; resolve competing trip assignment first using explicit revocation/supersession before proposing new assignment.',
  }),
  approval_rejected: Object.freeze({
    scenario: 'approval_rejected',
    preservesHistory: true,
    requiresNewVersionedAssignment: false,
    requiresExplicitReason: true,
    requiresIndependentApproval: true,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Leave trip in planned/prior state with no active override; submit revised assignment proposal with fresh approval request.',
  }),
  stale_or_duplicate: Object.freeze({
    scenario: 'stale_or_duplicate',
    preservesHistory: true,
    requiresNewVersionedAssignment: false,
    requiresExplicitReason: false,
    requiresIndependentApproval: false,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Reload current aggregate version; return idempotent ack only if operationId and SHA-256 payload digest match identically.',
  }),
  interrupted_reassignment: Object.freeze({
    scenario: 'interrupted_reassignment',
    preservesHistory: true,
    requiresNewVersionedAssignment: false,
    requiresExplicitReason: true,
    requiresIndependentApproval: true,
    autoAuthorizesDispatch: false,
    recommendedAction:
      'Halt blind retry (reconcile_before_resend); verify whether prior assignment is still active before issuing a new replacement assignment.',
  }),
});

export function getAssignmentRecoveryPlaybook(
  scenario: AssignmentRecoveryScenario,
): AssignmentRecoveryPlaybook {
  return ASSIGNMENT_RECOVERY_PLAYBOOKS[scenario];
}
