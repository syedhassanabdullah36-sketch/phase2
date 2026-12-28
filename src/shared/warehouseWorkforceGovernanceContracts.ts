/**
 * P7.18 — Warehouse Task Assignment, Workforce Workload & Operational Access
 * Governance Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.3/P3.5/P6/P7.05/P7.06
 * identities and boundaries without inventing live HR directories, persistent
 * audit sinks, production IdP/RBAC, or approval services.
 *
 * REPOSITORY TRUTH & STRICT NON-CLAIMS:
 * - NO live employee directory, PostgreSQL store, durable audit sink, or approval
 *   authority service exists in this repository (`RC-DB-01`, `MW-GAP-10`,
 *   `NO_PERSISTED_AUDIT_SINK`).
 * - P3.3 remains SOLE stock movement authority.
 * - P3.5 remains SOLE reservation authority.
 * - P6 remains SOLE sales/fulfilment demand authority.
 * - P7 owns warehouse task assignment governance only.
 * - Assignment NEVER changes stock, reservations, demand, or financial state.
 * - AI actors are permanently prohibited from consequential assignment or approval.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WarehouseSodOperation,
  type WarehouseAuditEvent,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type {
  WarehouseTaskId,
  WarehouseTaskKind,
  WarehouseTaskStatus,
} from './warehouseWorkflowContracts.ts';

export const WAREHOUSE_WORKFORCE_CONTRACT_VERSION = 'p7.18.v1' as const;
export const MAX_WORKFORCE_REASON_LENGTH = 512 as const;
export const MAX_WORKLOAD_RECORDS = 2_000 as const;

/**
 * Provisional permission codes pending P6-OD-09 RBAC ratification.
 * AI actors remain permanently denied on all mutating governance actions.
 */
export const WAREHOUSE_WORKFORCE_PERMISSIONS = {
  ASSIGN: `${DomainId.CoreDistribution}:warehouse:task:assign` as PermissionCode,
  REASSIGN: `${DomainId.CoreDistribution}:warehouse:task:reassign` as PermissionCode,
  SUPERVISE_APPROVE: `${DomainId.CoreDistribution}:warehouse:task:approve` as PermissionCode,
  WORKLOAD_READ: `${DomainId.CoreDistribution}:warehouse:workload:read` as PermissionCode,
} as const;

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policy Decisions
// ---------------------------------------------------------------------------

export const WAREHOUSE_WORKFORCE_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  liveEmployeeDirectoryVerified: false as const,
  productionAuthVerified: false as const,
  rbacMatrixRatified: false as const,
  durableAuditSinkVerified: false as const,
  durableApprovalServiceVerified: false as const,
  mutatesStockLedger: false as const,
  mutatesReservations: false as const,
  mutatesDemand: false as const,
  executesFinancialAction: false as const,
  allowsImplicitApproval: false as const,
  allowsAiAssignmentOrApproval: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  soleWarehouseTaskGovernanceAuthority: 'P7_WarehouseOperations' as const,
});

export const UNRESOLVED_WORKFORCE_POLICY_DECISIONS = Object.freeze([
  'P6-OD-09_rbac_and_sod_thresholds',
  'MW_GAP_10_unwired_server_auth_and_warehouse_access_resolver',
  'worker_max_active_task_capacity_policy',
  'supervisor_escalation_threshold_policy',
  'approval_decision_ttl_seconds_policy',
  'NO_PERSISTED_AUDIT_SINK_and_approval_authority_store',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum WorkforceGovernanceErrorCode {
  MalformedInput = 'WH_WFG_MALFORMED_INPUT',
  HostileInput = 'WH_WFG_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_WFG_FORGED_CLIENT_CLAIM',
  AuthorityBypassForbidden = 'WH_WFG_AUTHORITY_BYPASS_FORBIDDEN',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  UnverifiedTenantContext = 'WH_WFG_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_WFG_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_WFG_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_WFG_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_WFG_PERMISSION_DENIED',
  AiGovernanceForbidden = 'WH_WFG_AI_GOVERNANCE_FORBIDDEN',
  IdentityAdapterUnavailable = 'WH_WFG_IDENTITY_ADAPTER_UNAVAILABLE',
  AuthorizationAdapterUnavailable = 'WH_WFG_AUTHORIZATION_ADAPTER_UNAVAILABLE',
  ApprovalAuthorityUnavailable = 'WH_WFG_APPROVAL_AUTHORITY_UNAVAILABLE',
  WorkerNotFound = 'WH_WFG_WORKER_NOT_FOUND',
  WorkerInactive = 'WH_WFG_WORKER_INACTIVE',
  WorkerUnauthorized = 'WH_WFG_WORKER_UNAUTHORIZED',
  WorkerIneligibleTaskKind = 'WH_WFG_WORKER_INELIGIBLE_TASK_KIND',
  TaskIneligibleStatus = 'WH_WFG_TASK_INELIGIBLE_STATUS',
  DuplicateAssignment = 'WH_WFG_DUPLICATE_ASSIGNMENT',
  ReassignmentReasonRequired = 'WH_WFG_REASSIGNMENT_REASON_REQUIRED',
  VersionConflict = 'WH_WFG_VERSION_CONFLICT',
  SodSelfApprovalDenied = 'WH_WFG_SOD_SELF_APPROVAL_DENIED',
  ApprovalDecisionRequired = 'WH_WFG_APPROVAL_DECISION_REQUIRED',
  ApprovalExpired = 'WH_WFG_APPROVAL_EXPIRED',
  ApprovalRejected = 'WH_WFG_APPROVAL_REJECTED',
  ImplicitApprovalForbidden = 'WH_WFG_IMPLICIT_APPROVAL_FORBIDDEN',
  SupervisorEscalationDenied = 'WH_WFG_SUPERVISOR_ESCALATION_DENIED',
  CapacityExceeded = 'WH_WFG_CAPACITY_EXCEEDED',
  WorkloadDataUnavailable = 'WH_WFG_WORKLOAD_DATA_UNAVAILABLE',
  DuplicateWorkloadRecord = 'WH_WFG_DUPLICATE_WORKLOAD_RECORD',
  AuditSanitizationBlocked = 'WH_WFG_AUDIT_SANITIZATION_BLOCKED',
}

// ---------------------------------------------------------------------------
// Explicit Infrastructure Adapter Boundaries (Fail Closed When Missing)
// ---------------------------------------------------------------------------

export type WorkerEmploymentStatus = 'active' | 'inactive' | 'suspended';

export interface WorkerDirectoryProfile {
  readonly workerId: ActorId;
  readonly tenantId: TenantId;
  readonly actorKind: ActorKind;
  readonly status: WorkerEmploymentStatus;
  readonly authorizedWarehouseIds: readonly WarehouseId[];
  readonly eligibleTaskKinds: readonly WarehouseTaskKind[];
  readonly roleIds: readonly string[];
  readonly isLiveHrBacked: false;
}

export interface WorkforceIdentityPort {
  readonly adapterKind: string;
  readonly available: boolean;
  readonly liveDirectoryVerified: false;
  getWorkerProfile(
    tenantId: TenantId,
    workerId: ActorId,
  ): Promise<
    | { readonly status: 'found'; readonly profile: WorkerDirectoryProfile }
    | { readonly status: 'not_found' }
    | { readonly status: 'unavailable'; readonly reason: string }
  >;
}

export interface WorkforceAuthorizationPort {
  readonly adapterKind: string;
  readonly available: boolean;
  readonly liveAuthVerified: false;
  verifyExecutionAuthorization(input: {
    readonly tenantId: TenantId;
    readonly actorId: ActorId;
    readonly warehouseId: WarehouseId;
    readonly requiredPermission: PermissionCode;
    readonly atUtc: string;
  }): Promise<
    | { readonly status: 'allowed' }
    | { readonly status: 'revoked'; readonly reason: string }
    | { readonly status: 'unavailable'; readonly reason: string }
  >;
}

export type ApprovalDecisionStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface TaskApprovalDecisionRecord {
  readonly approvalRequestId: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly taskId: WarehouseTaskId;
  readonly requiredRoleId: string;
  readonly requestedByActorId: ActorId;
  readonly decidedByActorId: ActorId | null;
  readonly decidedByActorKind: ActorKind | null;
  readonly decidedByRoleIds: readonly string[];
  readonly status: ApprovalDecisionStatus;
  readonly decisionReason: string | null;
  readonly decidedAtUtc: string | null;
  readonly expiresAtUtc: string | null;
  readonly implicitApprovalAttempted: boolean;
  readonly sodOperation: WarehouseSodOperation | null;
}

export interface ApprovalAuthorityPort {
  readonly adapterKind: string;
  readonly available: boolean;
  readonly durable: false;
  lookupDecision(
    tenantId: TenantId,
    approvalRequestId: string,
  ): Promise<
    | { readonly status: 'found'; readonly record: TaskApprovalDecisionRecord }
    | { readonly status: 'not_found' }
    | { readonly status: 'unavailable'; readonly reason: string }
  >;
}

// ---------------------------------------------------------------------------
// Workforce Workload & Configurable Capacity Contracts
// ---------------------------------------------------------------------------

export interface WorkerWorkloadTaskEntry {
  readonly taskId: WarehouseTaskId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly workerId: ActorId;
  readonly status: WarehouseTaskStatus;
}

export interface WorkerWorkloadInput {
  readonly availability: 'available' | 'unavailable';
  readonly sourceId: string;
  /** `null` when unavailable; `[]` ONLY when worker genuinely has zero tasks. */
  readonly records: readonly WorkerWorkloadTaskEntry[] | null;
}

/**
 * Configurable workload limit without inventing default employee capacity.
 * `maxActiveTasks: null` leaves capacity policy explicitly unspecified.
 */
export interface WorkerCapacityPolicy {
  readonly maxActiveTasks: number | null;
  readonly mode: 'reject' | 'flag';
}

export interface WorkerWorkloadCounts {
  readonly assigned: number;
  readonly pending: number;
  readonly active: number;
  readonly blocked: number;
  readonly completed: number;
}

export type WorkerCapacityStatus =
  | 'within_limit'
  | 'exceeded_flagged'
  | 'exceeded_rejected'
  | 'capacity_policy_unspecified'
  | 'workload_unavailable';

export interface WorkerWorkloadAssessment {
  readonly status: 'verified' | 'unavailable';
  readonly workerId: ActorId;
  readonly counts: WorkerWorkloadCounts | null;
  readonly projectedActiveCount: number | null;
  readonly configuredMaxActiveTasks: number | null;
  readonly capacityStatus: WorkerCapacityStatus;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Task Assignment & Approval Evaluation Contracts
// ---------------------------------------------------------------------------

export interface AssignableTaskSnapshot {
  readonly taskId: WarehouseTaskId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly taskKind: WarehouseTaskKind;
  readonly status: WarehouseTaskStatus;
  readonly currentAssigneeId: ActorId | null;
  readonly version: number;
}

export interface TaskAssignmentRequest {
  readonly operationType: 'assign' | 'reassign';
  readonly operationId: string;
  readonly correlationId: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly task: AssignableTaskSnapshot;
  readonly expectedTaskVersion: number;
  readonly targetWorkerId: ActorId;
  readonly reason: string | null;
  readonly requiredSupervisorApproval: boolean;
  readonly expectedSupervisorRoleId: string | null;
  readonly approvalRequestId: string | null;
  readonly capacityPolicy: WorkerCapacityPolicy | null;
  readonly workloadSnapshot: WorkerWorkloadInput;
  readonly occurredAtUtc: string;
  readonly auditEventId: string;
  readonly idempotencyKey: string | null;
  readonly clientMetadata?: Readonly<Record<string, unknown>>;
}

export interface TaskAssignmentDecision {
  readonly allowed: boolean;
  readonly code: WorkforceGovernanceErrorCode | null;
  readonly reason: string;
  readonly operationType: 'assign' | 'reassign';
  readonly taskId: WarehouseTaskId;
  readonly warehouseId: WarehouseId;
  readonly previousAssigneeId: ActorId | null;
  readonly nextAssigneeId: ActorId | null;
  readonly expectedTaskVersion: number;
  readonly nextTaskVersion: number | null;
  readonly workloadAssessment: WorkerWorkloadAssessment | null;
  readonly approvalStatus: ApprovalDecisionStatus | null;
  readonly auditEvent: WarehouseAuditEvent | null;
  readonly auditDurablyRecorded: boolean;
  readonly stockMutated: false;
  readonly reservationMutated: false;
  readonly demandMutated: false;
  readonly financialMutated: false;
  readonly warehousePostingEnabled: false;
}

export interface ApprovalEvaluationRequest {
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly warehouseId: WarehouseId;
  readonly approvalRequestId: string;
  readonly evaluationTimeUtc: string;
  readonly expectedRoleId: string;
  readonly requiresIndependentSod: boolean;
  readonly allowImplicitOnTimeoutOrReplay: boolean;
  readonly isOfflineReplay: boolean;
  readonly auditEventId: string;
  readonly correlationId: string;
  readonly clientMetadata?: Readonly<Record<string, unknown>>;
}

export interface ApprovalEvaluationDecision {
  readonly approved: boolean;
  readonly code: WorkforceGovernanceErrorCode | null;
  readonly reason: string;
  readonly approvalRequestId: string;
  readonly status: ApprovalDecisionStatus | null;
  readonly decidedByActorId: ActorId | null;
  readonly implicitApprovalBlocked: boolean;
  readonly auditEvent: WarehouseAuditEvent | null;
  readonly auditDurablyRecorded: boolean;
  readonly stockMutated: false;
  readonly financialMutated: false;
  readonly warehousePostingEnabled: false;
}

export interface WorkforceGovernanceReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_WORKFORCE_CONTRACT_VERSION;
  readonly identityAdapterAvailable: boolean;
  readonly identityDirectoryLiveVerified: false;
  readonly authorizationAdapterAvailable: boolean;
  readonly authorizationLiveVerified: false;
  readonly approvalAuthorityAvailable: boolean;
  readonly approvalAuthorityDurable: false;
  readonly auditSinkDurable: boolean;
  readonly nonClaims: typeof WAREHOUSE_WORKFORCE_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_WORKFORCE_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
