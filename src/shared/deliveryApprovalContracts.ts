/**
 * P8.18 — Delivery Approval Workflow & Segregation-of-Duties Contracts.
 *
 * Pure, DB-agnostic, immutable, versioned contracts for operational approval
 * proposals, decision records, dual control, immutable decision history,
 * expiry/rejection/cancellation/escalation states, and audit evidence refs.
 *
 * REPOSITORY TRUTH & STRICT NON-CLAIMS:
 * - NO durable approval store, persistent audit sink, or live server-side
 *   authentication exists (`RC-DB-01`, `MW-GAP-10`, `NO_PERSISTED_AUDIT_SINK`).
 * - An approval proposal NEVER represents an authorized or executed action.
 * - `NO_AI` enforced unconditionally for all approvals and consequential decisions.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import type {
  DeliveryWorkforceRole,
  UntrustedWorkforceClientClaims,
} from './deliveryWorkforceAccessContracts.ts';
import type {
  ActorId,
  ActorKind,
  TenantContext,
  TenantId,
} from './security.ts';

export const DELIVERY_APPROVAL_CONTRACT_VERSION = 'p8.18.v1' as const;
export const MAX_APPROVAL_REASON_LENGTH = 512 as const;
export const MAX_APPROVAL_DECISION_HISTORY = 64 as const;

export const DELIVERY_APPROVAL_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  proposalIsAuthorizedAction: false as const,
  durableApprovalStoreVerified: false as const,
  durableAuditSinkVerified: false as const,
  isLiveAuthBacked: false as const,
  isPersisted: false as const,
  allowsSelfApproval: false as const,
  allowsImplicitApproval: false as const,
  allowsAiApproval: false as const,
  authorizesP3StockMovement: false as const,
  authorizesP6FinancialPosting: false as const,
  authorizesReceiptRefundOrKhata: false as const,
  enablesWarehousePosting: false as const,
  mutatesP3P5P6P7Authority: false as const,
});

// ---------------------------------------------------------------------------
// Workflow Kinds & Risk Policy (Single Control vs. Dual Control)
// ---------------------------------------------------------------------------

export type DeliveryApprovalWorkflowKind =
  | 'assignment_approval'
  | 'trip_reassignment'
  | 'reschedule_approval'
  | 'delivery_exception_resolution'
  | 'return_discrepancy_review'
  | 'collection_variance_review'
  | 'reconciliation_closure_proposal'
  | 'temporary_access_request';

export interface ApprovalWorkflowPolicy {
  readonly workflowKind: DeliveryApprovalWorkflowKind;
  readonly highRisk: boolean;
  readonly requiredDistinctApprovers: 1 | 2;
  readonly requiresExecutorSeparation: boolean;
  readonly allowedApproverRoles: readonly DeliveryWorkforceRole[];
}

export const DELIVERY_APPROVAL_POLICIES: Readonly<
  Record<DeliveryApprovalWorkflowKind, ApprovalWorkflowPolicy>
> = Object.freeze({
  assignment_approval: Object.freeze({
    workflowKind: 'assignment_approval',
    highRisk: false,
    requiredDistinctApprovers: 1,
    requiresExecutorSeparation: false,
    allowedApproverRoles: Object.freeze(['supervisor'] as const),
  }),
  trip_reassignment: Object.freeze({
    workflowKind: 'trip_reassignment',
    highRisk: false,
    requiredDistinctApprovers: 1,
    requiresExecutorSeparation: true,
    allowedApproverRoles: Object.freeze(['supervisor'] as const),
  }),
  reschedule_approval: Object.freeze({
    workflowKind: 'reschedule_approval',
    highRisk: false,
    requiredDistinctApprovers: 1,
    requiresExecutorSeparation: true,
    allowedApproverRoles: Object.freeze(['supervisor'] as const),
  }),
  delivery_exception_resolution: Object.freeze({
    workflowKind: 'delivery_exception_resolution',
    highRisk: false,
    requiredDistinctApprovers: 1,
    requiresExecutorSeparation: true,
    allowedApproverRoles: Object.freeze(['supervisor'] as const),
  }),
  return_discrepancy_review: Object.freeze({
    workflowKind: 'return_discrepancy_review',
    highRisk: true,
    requiredDistinctApprovers: 2,
    requiresExecutorSeparation: true,
    allowedApproverRoles: Object.freeze(['verifier', 'supervisor'] as const),
  }),
  collection_variance_review: Object.freeze({
    workflowKind: 'collection_variance_review',
    highRisk: true,
    requiredDistinctApprovers: 2,
    requiresExecutorSeparation: true,
    allowedApproverRoles: Object.freeze(['verifier', 'supervisor'] as const),
  }),
  reconciliation_closure_proposal: Object.freeze({
    workflowKind: 'reconciliation_closure_proposal',
    highRisk: true,
    requiredDistinctApprovers: 2,
    requiresExecutorSeparation: true,
    allowedApproverRoles: Object.freeze(['verifier', 'supervisor'] as const),
  }),
  temporary_access_request: Object.freeze({
    workflowKind: 'temporary_access_request',
    highRisk: true,
    requiredDistinctApprovers: 2,
    requiresExecutorSeparation: false,
    allowedApproverRoles: Object.freeze(['supervisor'] as const),
  }),
});

// ---------------------------------------------------------------------------
// Lifecycle States & Decision Records
// ---------------------------------------------------------------------------

export type DeliveryApprovalStatus =
  | 'proposed'
  | 'pending_review'
  | 'partially_approved'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'cancelled'
  | 'escalated';

export type DeliveryApprovalDecisionKind = 'approve' | 'reject' | 'escalate' | 'cancel';

export const TERMINAL_APPROVAL_STATUSES: ReadonlySet<DeliveryApprovalStatus> = new Set([
  'approved',
  'rejected',
  'expired',
  'cancelled',
]);

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryApprovalErrorCode {
  ApprovalStoreUnavailable = 'DLV_APR_STORE_UNAVAILABLE',
  AuthUnavailable = 'DLV_APR_AUTH_UNAVAILABLE',
  AiActorForbidden = 'DLV_APR_AI_ACTOR_FORBIDDEN',
  UntrustedClientClaim = 'DLV_APR_UNTRUSTED_CLIENT_CLAIM',
  CrossTenantDenied = 'DLV_APR_CROSS_TENANT_DENIED',
  SelfApprovalForbidden = 'DLV_APR_SELF_APPROVAL_FORBIDDEN',
  ProposerApproverCollision = 'DLV_APR_PROPOSER_APPROVER_COLLISION',
  ExecutorVerifierCollision = 'DLV_APR_EXECUTOR_VERIFIER_COLLISION',
  DualControlRequired = 'DLV_APR_DUAL_CONTROL_REQUIRED',
  ApproverRoleDenied = 'DLV_APR_APPROVER_ROLE_DENIED',
  StaleVersion = 'DLV_APR_STALE_VERSION',
  DuplicateDecision = 'DLV_APR_DUPLICATE_DECISION',
  ConflictingDecision = 'DLV_APR_CONFLICTING_DECISION',
  MissingEvidence = 'DLV_APR_MISSING_EVIDENCE',
  Expired = 'DLV_APR_EXPIRED',
  InvalidTimestamp = 'DLV_APR_INVALID_TIMESTAMP',
  InvalidTransition = 'DLV_APR_INVALID_TRANSITION',
  ImplicitApprovalForbidden = 'DLV_APR_IMPLICIT_APPROVAL_FORBIDDEN',
  ProposalNotAuthorized = 'DLV_APR_PROPOSAL_NOT_AUTHORIZED',
  HistoryLimitExceeded = 'DLV_APR_HISTORY_LIMIT_EXCEEDED',
}

export interface DeliveryApprovalIssue {
  readonly code: DeliveryApprovalErrorCode;
  readonly severity: 'error' | 'warning';
  readonly field: string;
  readonly message: string;
}

export interface DeliveryApprovalProposal {
  readonly approvalRequestId: string;
  readonly tenantId: TenantId;
  readonly workflowKind: DeliveryApprovalWorkflowKind;
  readonly targetRefId: string;
  readonly version: number;
  readonly status: DeliveryApprovalStatus;
  readonly proposerActorId: ActorId;
  readonly proposerActorKind: ActorKind;
  readonly executorActorId: ActorId | null;
  readonly executorActorKind: ActorKind | null;
  readonly evidenceRefs: readonly string[];
  readonly reason: string;
  readonly createdAtUtc: string;
  readonly expiresAtUtc: string;
}

export interface DeliveryApprovalDecisionRecord {
  readonly decisionId: string;
  readonly approvalRequestId: string;
  readonly tenantId: TenantId;
  readonly expectedProposalVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly actorRole: DeliveryWorkforceRole;
  readonly decision: DeliveryApprovalDecisionKind;
  readonly reason: string;
  readonly evidenceRefs: readonly string[];
  readonly decidedAtUtc: string;
}

export interface EvaluateDeliveryApprovalInput {
  readonly evaluationId: string;
  readonly tenantId: TenantId;
  readonly evaluatedAtUtc: string;
  readonly expectedVersion: number;
  readonly authResolverAvailable: boolean;
  readonly approvalStoreAvailable: boolean;
  readonly auditSinkAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly proposal: DeliveryApprovalProposal;
  readonly existingDecisions: readonly DeliveryApprovalDecisionRecord[];
  readonly newDecision?: DeliveryApprovalDecisionRecord | null;
  readonly attemptExecuteFromProposalOnly?: boolean;
  readonly allowImplicitOnTimeout?: boolean;
  readonly untrustedClientClaims?: UntrustedWorkforceClientClaims | null;
}

export interface DeliveryApprovalEvaluationResult {
  readonly contractVersion: typeof DELIVERY_APPROVAL_CONTRACT_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly accepted: boolean;
  readonly resultingStatus: DeliveryApprovalStatus;
  readonly resultingVersion: number;
  readonly distinctApprovedBy: readonly ActorId[];
  readonly requiredDistinctApprovers: 1 | 2;
  readonly idempotentReplay: boolean;
  readonly authorizedToExecuteProposal: boolean;
  readonly decisionHistory: readonly DeliveryApprovalDecisionRecord[];
  readonly auditEvidenceRef: string | null;
  readonly auditDurablyRecorded: false;
  readonly issues: readonly DeliveryApprovalIssue[];
  readonly proposalIsAuthorizedAction: false;
  readonly durableApprovalStoreVerified: false;
  readonly isLiveAuthBacked: false;
  readonly isPersisted: false;
  readonly authorizesP3StockMovement: false;
  readonly authorizesP6FinancialPosting: false;
  readonly authorizesReceiptRefundOrKhata: false;
  readonly enablesWarehousePosting: false;
  readonly mutatesP3P5P6P7Authority: false;
}

export const UNAVAILABLE_DELIVERY_APPROVAL_STORE = Object.freeze({
  adapterKind: 'unavailable_fail_closed',
  available: false as const,
  durable: false as const,
});
