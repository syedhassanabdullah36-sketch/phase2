/**
 * P8.18 — Delivery Workforce Access & Operational Permission Contracts.
 *
 * Pure, DB-agnostic, immutable, versioned contracts for delivery workforce
 * actor references, least-privilege capabilities, role responsibilities,
 * trip/stop/vehicle access scopes, delegation proposals, expiry/revocation,
 * and authorization evaluation evidence.
 *
 * REPOSITORY TRUTH & STRICT NON-CLAIMS:
 * - NO canonical P5 `EmployeeId` exists; reuses existing security `ActorId`
 *   plus optional unresolved external HR reference (`P8-OD-04`).
 * - NO live employee directory, production IdP, wired server auth resolver
 *   (`MW-GAP-10`), durable audit sink (`NO_PERSISTED_AUDIT_SINK`), or durable
 *   approval store exists.
 * - Client-provided identity, role, tenant, employee, or approval claims NEVER
 *   establish authority.
 * - Zero delivery permission may authorize P3 stock movements, P6 financial
 *   postings, receipts, refunds, or Khata changes.
 * - `NO_AI` enforced for all consequential access, delegation, and governance.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { ResponsibleCustodian, VehicleRefId } from './custodyContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
  type DeliveryTripId,
  type DeliveryTripStopId,
} from './deliveryContracts.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import type { DriverAssignmentRefId } from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';

export const DELIVERY_WORKFORCE_ACCESS_VERSION = 'p8.18.v1' as const;
export const MAX_WORKFORCE_REASON_LENGTH = 512 as const;

/**
 * Additional provisional P8.18 permission codes pending P6-OD-09 ratification.
 * Reuses all existing P8.03 `DELIVERY_PROVISIONAL_PERMISSIONS` without duplication.
 */
export const DELIVERY_P818_EXTRA_PERMISSIONS = Object.freeze({
  DISCREPANCY_REVIEW: `${DomainId.CoreDistribution}:delivery:discrepancy:review` as PermissionCode,
  RESCHEDULE_PROPOSE: `${DomainId.CoreDistribution}:delivery:reschedule:propose` as PermissionCode,
});

export const DELIVERY_WORKFORCE_ACCESS_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  hasCanonicalP5EmployeeId: false as const,
  isLiveEmployeeDirectoryBacked: false as const,
  isLiveAuthBacked: false as const,
  isPersisted: false as const,
  rbacMatrixRatified: false as const,
  durableAuditSinkVerified: false as const,
  durableApprovalStoreVerified: false as const,
  allowsAiGovernanceOrApproval: false as const,
  authorizesP3StockMovement: false as const,
  authorizesP6FinancialPosting: false as const,
  authorizesReceiptRefundOrKhata: false as const,
  enablesWarehousePosting: false as const,
  mutatesP3P5P6P7Authority: false as const,
});

export const DELIVERY_WORKFORCE_OPEN_BLOCKERS = Object.freeze([
  'RC-DB-01_no_live_postgresql_driver_or_schema',
  'MW_GAP_10_unwired_server_auth_and_warehouse_access_resolver',
  'NO_LIVE_EMPLOYEE_DIRECTORY_OR_CANONICAL_P5_EMPLOYEE_ID',
  'NO_PERSISTED_AUDIT_SINK',
  'NO_DURABLE_APPROVAL_STORE',
  'P6-OD-09_delivery_rbac_and_sod_thresholds',
  'P8-OD-04_driver_identity_source_of_truth',
  'WAREHOUSE_POSTING_DISABLED',
] as const);

// ---------------------------------------------------------------------------
// Capabilities & Governance Phases (Proposal / Execution / Verify / Approve)
// ---------------------------------------------------------------------------

export type GovernancePhase = 'read' | 'propose' | 'execute' | 'verify' | 'approve';

export type DeliveryCapability =
  | 'view_assigned_trips'
  | 'prepare_trip_proposal'
  | 'propose_driver_vehicle_assignment'
  | 'record_delivery_execution_evidence'
  | 'record_pod_metadata'
  | 'declare_return_and_collection'
  | 'review_discrepancy'
  | 'propose_reschedule'
  | 'verify_physical_return_handover'
  | 'review_reconciliation'
  | 'approve_operational_exception';

/** Explicitly forbidden cross-domain capabilities that delivery permissions can NEVER grant. */
export type ForbiddenCrossDomainCapability =
  | 'p3_stock_movement'
  | 'p6_financial_posting'
  | 'issue_receipt_refund_or_khata';

export type RequestedDeliveryCapability = DeliveryCapability | ForbiddenCrossDomainCapability;

export const FORBIDDEN_CROSS_DOMAIN_CAPABILITIES: ReadonlySet<string> = new Set<ForbiddenCrossDomainCapability>([
  'p3_stock_movement',
  'p6_financial_posting',
  'issue_receipt_refund_or_khata',
]);

export interface CapabilityDescriptor {
  readonly capability: DeliveryCapability;
  readonly phase: GovernancePhase;
  readonly requiredPermissions: readonly PermissionCode[];
  readonly delegatable: boolean;
}

export const DELIVERY_CAPABILITY_REGISTRY: Readonly<Record<DeliveryCapability, CapabilityDescriptor>> =
  Object.freeze({
    view_assigned_trips: Object.freeze({
      capability: 'view_assigned_trips',
      phase: 'read',
      requiredPermissions: Object.freeze([DELIVERY_PROVISIONAL_PERMISSIONS.TRIP_READ]),
      delegatable: true,
    }),
    prepare_trip_proposal: Object.freeze({
      capability: 'prepare_trip_proposal',
      phase: 'propose',
      requiredPermissions: Object.freeze([DELIVERY_PROVISIONAL_PERMISSIONS.TRIP_PLAN]),
      delegatable: true,
    }),
    propose_driver_vehicle_assignment: Object.freeze({
      capability: 'propose_driver_vehicle_assignment',
      phase: 'propose',
      requiredPermissions: Object.freeze([DELIVERY_PROVISIONAL_PERMISSIONS.TRIP_ASSIGN]),
      delegatable: false,
    }),
    record_delivery_execution_evidence: Object.freeze({
      capability: 'record_delivery_execution_evidence',
      phase: 'execute',
      requiredPermissions: Object.freeze([DELIVERY_PROVISIONAL_PERMISSIONS.STOP_RECORD_OUTCOME]),
      delegatable: true,
    }),
    record_pod_metadata: Object.freeze({
      capability: 'record_pod_metadata',
      phase: 'execute',
      requiredPermissions: Object.freeze([DELIVERY_PROVISIONAL_PERMISSIONS.POD_UPLOAD]),
      delegatable: true,
    }),
    declare_return_and_collection: Object.freeze({
      capability: 'declare_return_and_collection',
      phase: 'execute',
      requiredPermissions: Object.freeze([
        DELIVERY_PROVISIONAL_PERMISSIONS.RETURN_DECLARE,
        DELIVERY_PROVISIONAL_PERMISSIONS.COLLECTION_DECLARE,
      ]),
      delegatable: false,
    }),
    review_discrepancy: Object.freeze({
      capability: 'review_discrepancy',
      phase: 'verify',
      requiredPermissions: Object.freeze([DELIVERY_P818_EXTRA_PERMISSIONS.DISCREPANCY_REVIEW]),
      delegatable: false,
    }),
    propose_reschedule: Object.freeze({
      capability: 'propose_reschedule',
      phase: 'propose',
      requiredPermissions: Object.freeze([DELIVERY_P818_EXTRA_PERMISSIONS.RESCHEDULE_PROPOSE]),
      delegatable: true,
    }),
    verify_physical_return_handover: Object.freeze({
      capability: 'verify_physical_return_handover',
      phase: 'verify',
      requiredPermissions: Object.freeze([DELIVERY_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_HANDOVER]),
      delegatable: false,
    }),
    review_reconciliation: Object.freeze({
      capability: 'review_reconciliation',
      phase: 'verify',
      requiredPermissions: Object.freeze([DELIVERY_PROVISIONAL_PERMISSIONS.RECONCILIATION_READ]),
      delegatable: false,
    }),
    approve_operational_exception: Object.freeze({
      capability: 'approve_operational_exception',
      phase: 'approve',
      requiredPermissions: Object.freeze([DELIVERY_PROVISIONAL_PERMISSIONS.EXCEPTION_RESOLVE]),
      delegatable: false,
    }),
  });

// ---------------------------------------------------------------------------
// Least-Privilege Role Responsibilities
// ---------------------------------------------------------------------------

export type DeliveryWorkforceRole = 'driver' | 'dispatcher' | 'verifier' | 'supervisor';

export interface RoleResponsibilityProfile {
  readonly role: DeliveryWorkforceRole;
  readonly allowedCapabilities: readonly DeliveryCapability[];
  readonly visibilityMode: 'assigned_only' | 'warehouse_scoped';
}

export const DELIVERY_ROLE_RESPONSIBILITIES: Readonly<Record<DeliveryWorkforceRole, RoleResponsibilityProfile>> =
  Object.freeze({
    driver: Object.freeze({
      role: 'driver',
      allowedCapabilities: Object.freeze([
        'view_assigned_trips',
        'record_delivery_execution_evidence',
        'record_pod_metadata',
        'declare_return_and_collection',
        'propose_reschedule',
      ] as const),
      visibilityMode: 'assigned_only',
    }),
    dispatcher: Object.freeze({
      role: 'dispatcher',
      allowedCapabilities: Object.freeze([
        'view_assigned_trips',
        'prepare_trip_proposal',
        'propose_driver_vehicle_assignment',
        'propose_reschedule',
      ] as const),
      visibilityMode: 'warehouse_scoped',
    }),
    verifier: Object.freeze({
      role: 'verifier',
      allowedCapabilities: Object.freeze([
        'view_assigned_trips',
        'review_discrepancy',
        'verify_physical_return_handover',
        'review_reconciliation',
      ] as const),
      visibilityMode: 'warehouse_scoped',
    }),
    supervisor: Object.freeze({
      role: 'supervisor',
      allowedCapabilities: Object.freeze([
        'view_assigned_trips',
        'prepare_trip_proposal',
        'propose_driver_vehicle_assignment',
        'review_discrepancy',
        'propose_reschedule',
        'review_reconciliation',
        'approve_operational_exception',
      ] as const),
      visibilityMode: 'warehouse_scoped',
    }),
  });

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryWorkforceAccessErrorCode {
  AuthUnavailable = 'DLV_WFA_AUTH_UNAVAILABLE',
  EmployeeIdentityUnavailable = 'DLV_WFA_EMPLOYEE_IDENTITY_UNAVAILABLE',
  ActorInactive = 'DLV_WFA_ACTOR_INACTIVE',
  AiActorForbidden = 'DLV_WFA_AI_ACTOR_FORBIDDEN',
  UntrustedClientClaim = 'DLV_WFA_UNTRUSTED_CLIENT_CLAIM',
  CrossTenantDenied = 'DLV_WFA_CROSS_TENANT_DENIED',
  CrossDomainAuthorityForbidden = 'DLV_WFA_CROSS_DOMAIN_AUTHORITY_FORBIDDEN',
  PermissionDenied = 'DLV_WFA_PERMISSION_DENIED',
  RoleResponsibilityDenied = 'DLV_WFA_ROLE_RESPONSIBILITY_DENIED',
  ScopeDenied = 'DLV_WFA_SCOPE_DENIED',
  AccessRevoked = 'DLV_WFA_ACCESS_REVOKED',
  AccessExpired = 'DLV_WFA_ACCESS_EXPIRED',
  DelegationDenied = 'DLV_WFA_DELEGATION_DENIED',
  InvalidTimestamp = 'DLV_WFA_INVALID_TIMESTAMP',
  InvalidInput = 'DLV_WFA_INVALID_INPUT',
  StaleAccessVersion = 'DLV_WFA_STALE_ACCESS_VERSION',
}

export interface WorkforceAccessIssue {
  readonly code: DeliveryWorkforceAccessErrorCode;
  readonly severity: 'error' | 'warning';
  readonly field: string;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Immutable Workforce Actor, Scope & Delegation Contracts
// ---------------------------------------------------------------------------

export type WorkforceActorStatus = 'active' | 'inactive' | 'suspended' | 'unknown';

export interface WorkforceActorRef {
  readonly tenantId: TenantId;
  /** Canonical security ActorId (NO invented P5 EmployeeId). */
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly role: DeliveryWorkforceRole;
  readonly custodianRef: ResponsibleCustodian | null;
  /** Optional unresolved external HR reference pending P8-OD-04. */
  readonly externalUnresolvedEmployeeRef: string | null;
  readonly employmentStatus: WorkforceActorStatus;
  readonly accessVersion: number;
  readonly accessExpiresAtUtc: string | null;
  readonly accessRevokedAtUtc: string | null;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveHrBacked: false;
}

export interface DeliveryAccessScope {
  readonly tenantId: TenantId;
  readonly warehouseIds: readonly WarehouseId[];
  readonly assignedTripIds: readonly DeliveryTripId[];
  readonly assignedStopIds: readonly DeliveryTripStopId[];
  readonly assignedVehicleRefIds: readonly VehicleRefId[];
  readonly assignmentRefIds: readonly DriverAssignmentRefId[];
}

export interface RequestedResourceTarget {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId | null;
  readonly tripId: DeliveryTripId | null;
  readonly stopId: DeliveryTripStopId | null;
  readonly vehicleRefId: VehicleRefId | null;
  readonly assignmentRefId: DriverAssignmentRefId | null;
}

export type DelegationProposalStatus =
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'revoked'
  | 'expired';

export interface TemporaryAccessDelegationProposal {
  readonly delegationId: string;
  readonly tenantId: TenantId;
  readonly grantorActorId: ActorId;
  readonly grantorActorKind: ActorKind;
  readonly grantorHeldCapabilities: readonly DeliveryCapability[];
  readonly granteeActorId: ActorId;
  readonly delegatedCapabilities: readonly DeliveryCapability[];
  readonly scope: DeliveryAccessScope;
  readonly startsAtUtc: string;
  readonly expiresAtUtc: string;
  readonly status: DelegationProposalStatus;
  readonly approvalRefId: string | null;
  readonly revokedAtUtc: string | null;
  readonly revokedByActorId: ActorId | null;
  readonly reason: string;
}

export interface UntrustedWorkforceClientClaims {
  readonly bypassAuth?: boolean;
  readonly assertedTenantId?: string;
  readonly assertedRoleIds?: readonly string[];
  readonly assertedEmployeeId?: string;
  readonly assertedApproved?: boolean;
  readonly assertedActorId?: string;
}

export interface EvaluateDeliveryWorkforceAccessInput {
  readonly evaluationId: string;
  readonly tenantId: TenantId;
  readonly evaluatedAtUtc: string;
  readonly requestedCapability: RequestedDeliveryCapability;
  readonly target: RequestedResourceTarget;
  readonly expectedAccessVersion: number;
  readonly authResolverAvailable: boolean;
  readonly employeeDirectoryAvailable: boolean;
  readonly auditSinkAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly actorRef: WorkforceActorRef;
  readonly grantedScope: DeliveryAccessScope;
  readonly delegation?: TemporaryAccessDelegationProposal | null;
  readonly revalidationAtExecutionBoundary: boolean;
  readonly untrustedClientClaims?: UntrustedWorkforceClientClaims | null;
}

export interface AuthorizationEvaluationEvidence {
  readonly evaluationId: string;
  readonly tenantId: TenantId;
  readonly actorId: ActorId;
  readonly role: DeliveryWorkforceRole;
  readonly requestedCapability: RequestedDeliveryCapability;
  readonly governancePhase: GovernancePhase | 'forbidden';
  readonly usedDelegationId: string | null;
  readonly evaluatedAtUtc: string;
  readonly accessVersion: number;
  readonly revalidatedAtExecutionBoundary: boolean;
  readonly auditEvidenceRef: string;
  readonly auditDurablyRecorded: false;
}

export interface DeliveryWorkforceAccessResult {
  readonly contractVersion: typeof DELIVERY_WORKFORCE_ACCESS_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly allowed: boolean;
  readonly evidence: AuthorizationEvaluationEvidence | null;
  readonly issues: readonly WorkforceAccessIssue[];
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveEmployeeDirectoryBacked: false;
  readonly isLiveAuthBacked: false;
  readonly isPersisted: false;
  readonly authorizesP3StockMovement: false;
  readonly authorizesP6FinancialPosting: false;
  readonly authorizesReceiptRefundOrKhata: false;
  readonly enablesWarehousePosting: false;
  readonly mutatesP3P5P6P7Authority: false;
}

// ---------------------------------------------------------------------------
// Explicit Fail-Closed Unavailable Adapter Descriptors
// ---------------------------------------------------------------------------

export const UNAVAILABLE_DELIVERY_EMPLOYEE_DIRECTORY = Object.freeze({
  adapterKind: 'unavailable_fail_closed',
  available: false as const,
  hasCanonicalP5EmployeeId: false as const,
  isLiveEmployeeDirectoryBacked: false as const,
});

export const UNAVAILABLE_DELIVERY_AUTH_RESOLVER = Object.freeze({
  adapterKind: 'unavailable_fail_closed',
  available: false as const,
  isLiveAuthBacked: false as const,
});

export const UNAVAILABLE_DELIVERY_AUDIT_SINK = Object.freeze({
  adapterKind: 'unavailable_fail_closed',
  available: false as const,
  durable: false as const,
});
