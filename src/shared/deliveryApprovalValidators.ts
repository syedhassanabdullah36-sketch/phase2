/**
 * P8.18 — Pure, Fail-Closed Delivery Approval Workflow & SoD Validators.
 *
 * Deterministic, zero-mutation governance evaluator enforcing:
 * - Auth resolver and durable approval store availability (fail closed)
 * - NO_AI across proposer, executor, and all decision actors
 * - Strict tenant isolation and rejection of untrusted client claims
 * - Never treating an approval proposal as an authorized action
 * - Proposer/approver separation, executor/verifier separation, no self-approval
 * - Dual control (2 distinct authorized approvers) for high-risk workflows
 * - Optimistic concurrency version checks and immutable decision history
 * - Idempotent duplicate handling & conflicting decision rejection
 * - Explicit rejection, expiry, cancellation, and escalation states
 *
 * Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, `new Function`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_APPROVAL_CONTRACT_VERSION,
  DELIVERY_APPROVAL_POLICIES,
  DeliveryApprovalErrorCode,
  MAX_APPROVAL_DECISION_HISTORY,
  MAX_APPROVAL_REASON_LENGTH,
  TERMINAL_APPROVAL_STATUSES,
  type DeliveryApprovalDecisionRecord,
  type DeliveryApprovalEvaluationResult,
  type DeliveryApprovalIssue,
  type DeliveryApprovalStatus,
  type EvaluateDeliveryApprovalInput,
} from './deliveryApprovalContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { ActorKind, type ActorId } from './security.ts';

const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function parseStrictUtcMs(iso: string | null | undefined): number | null {
  if (typeof iso !== 'string' || !STRICT_ISO_UTC_RE.test(iso)) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function makeIssue(
  code: DeliveryApprovalErrorCode,
  field: string,
  message: string,
  severity: 'error' | 'warning' = 'error',
): DeliveryApprovalIssue {
  return Object.freeze({ code, severity, field, message });
}

function sameDecisionPayload(
  a: DeliveryApprovalDecisionRecord,
  b: DeliveryApprovalDecisionRecord,
): boolean {
  return (
    a.decisionId === b.decisionId &&
    a.approvalRequestId === b.approvalRequestId &&
    a.tenantId === b.tenantId &&
    a.expectedProposalVersion === b.expectedProposalVersion &&
    a.actorId === b.actorId &&
    a.actorKind === b.actorKind &&
    a.actorRole === b.actorRole &&
    a.decision === b.decision &&
    a.reason === b.reason &&
    a.decidedAtUtc === b.decidedAtUtc &&
    a.evidenceRefs.length === b.evidenceRefs.length &&
    a.evidenceRefs.every((ref, idx) => ref === b.evidenceRefs[idx])
  );
}

function finalize(params: {
  accepted: boolean;
  resultingStatus: DeliveryApprovalStatus;
  resultingVersion: number;
  distinctApprovedBy: ActorId[];
  requiredDistinctApprovers: 1 | 2;
  idempotentReplay: boolean;
  decisionHistory: readonly DeliveryApprovalDecisionRecord[];
  issues: DeliveryApprovalIssue[];
  input: EvaluateDeliveryApprovalInput;
}): DeliveryApprovalEvaluationResult {
  const {
    accepted,
    resultingStatus,
    resultingVersion,
    distinctApprovedBy,
    requiredDistinctApprovers,
    idempotentReplay,
    decisionHistory,
    issues,
    input,
  } = params;

  const sortedApprovers = [...distinctApprovedBy].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const authorizedToExecuteProposal =
    accepted &&
    resultingStatus === 'approved' &&
    sortedApprovers.length >= requiredDistinctApprovers;

  return Object.freeze({
    contractVersion: DELIVERY_APPROVAL_CONTRACT_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
    accepted,
    resultingStatus,
    resultingVersion,
    distinctApprovedBy: Object.freeze(sortedApprovers),
    requiredDistinctApprovers,
    idempotentReplay,
    authorizedToExecuteProposal,
    decisionHistory: Object.freeze(
      decisionHistory.map((d) => Object.freeze({ ...d, evidenceRefs: Object.freeze([...d.evidenceRefs]) })),
    ),
    auditEvidenceRef: accepted
      ? `audit:apr:${input.tenantId}:${input.proposal.approvalRequestId}:${input.evaluationId}`
      : null,
    auditDurablyRecorded: false as const,
    issues: Object.freeze(issues),
    proposalIsAuthorizedAction: false as const,
    durableApprovalStoreVerified: false as const,
    isLiveAuthBacked: false as const,
    isPersisted: false as const,
    authorizesP3StockMovement: false as const,
    authorizesP6FinancialPosting: false as const,
    authorizesReceiptRefundOrKhata: false as const,
    enablesWarehousePosting: false as const,
    mutatesP3P5P6P7Authority: false as const,
  });
}

/**
 * Pure, deterministic, fail-closed delivery approval & SoD evaluator.
 */
export function evaluateDeliveryApprovalWorkflow(
  input: EvaluateDeliveryApprovalInput,
): DeliveryApprovalEvaluationResult {
  const issues: DeliveryApprovalIssue[] = [];
  const policy = DELIVERY_APPROVAL_POLICIES[input.proposal.workflowKind];
  const baseStatus = input.proposal.status;
  const baseVersion = input.proposal.version;
  const baseHistory = input.existingDecisions;

  const fail = (status: DeliveryApprovalStatus = baseStatus, approvers: ActorId[] = []) =>
    finalize({
      accepted: false,
      resultingStatus: status,
      resultingVersion: baseVersion,
      distinctApprovedBy: approvers,
      requiredDistinctApprovers: policy.requiredDistinctApprovers,
      idempotentReplay: false,
      decisionHistory: baseHistory,
      issues,
      input,
    });

  // 1. Auth resolver & durable approval store availability gates.
  if (!input.authResolverAvailable || input.tenantContext.source !== 'auth_token') {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.AuthUnavailable,
        'authResolverAvailable',
        'Authentication resolver unavailable or tenantContext unverified.',
      ),
    );
    return fail();
  }
  if (!input.approvalStoreAvailable) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.ApprovalStoreUnavailable,
        'approvalStoreAvailable',
        'Durable approval authority store is unavailable; failing closed.',
      ),
    );
    return fail();
  }

  // 2. Implicit approval & proposal-as-authority guards.
  if (input.allowImplicitOnTimeout === true) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.ImplicitApprovalForbidden,
        'allowImplicitOnTimeout',
        'Implicit approval on timeout or replay is permanently forbidden.',
      ),
    );
    return fail();
  }
  if (input.attemptExecuteFromProposalOnly === true && baseStatus !== 'approved') {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.ProposalNotAuthorized,
        'proposal.status',
        `Approval proposal in status '${baseStatus}' is not an authorized action.`,
      ),
    );
    return fail();
  }

  // 3. Reject untrusted client claims.
  if (input.untrustedClientClaims) {
    const c = input.untrustedClientClaims;
    if (
      c.bypassAuth === true ||
      c.assertedApproved === true ||
      (typeof c.assertedTenantId === 'string' && c.assertedTenantId !== input.tenantId) ||
      (typeof c.assertedEmployeeId === 'string' && c.assertedEmployeeId.length > 0) ||
      (Array.isArray(c.assertedRoleIds) && c.assertedRoleIds.length > 0)
    ) {
      issues.push(
        makeIssue(
          DeliveryApprovalErrorCode.UntrustedClientClaim,
          'untrustedClientClaims',
          'Client-provided identity, tenant, role, employee, or approval claims are rejected.',
        ),
      );
      return fail();
    }
  }

  // 4. NO_AI across proposer, executor, existing decisions, and new decision.
  if (
    input.proposal.proposerActorKind === ActorKind.AiAgent ||
    input.proposal.executorActorKind === ActorKind.AiAgent ||
    input.existingDecisions.some((d) => d.actorKind === ActorKind.AiAgent) ||
    (input.newDecision && input.newDecision.actorKind === ActorKind.AiAgent)
  ) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.AiActorForbidden,
        'actorKind',
        'AI actors cannot propose, execute, or approve consequential delivery decisions (NO_AI).',
      ),
    );
    return fail();
  }

  // 5. Strict tenant isolation.
  if (
    input.tenantContext.tenantId !== input.tenantId ||
    input.proposal.tenantId !== input.tenantId ||
    input.existingDecisions.some(
      (d) => d.tenantId !== input.tenantId || d.approvalRequestId !== input.proposal.approvalRequestId,
    ) ||
    (input.newDecision &&
      (input.newDecision.tenantId !== input.tenantId ||
        input.newDecision.approvalRequestId !== input.proposal.approvalRequestId))
  ) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.CrossTenantDenied,
        'tenantId',
        'Cross-tenant or cross-request reference detected in approval evaluation.',
      ),
    );
    return fail();
  }

  // 6. Decision history cap & proposal evidence check.
  if (input.existingDecisions.length >= MAX_APPROVAL_DECISION_HISTORY) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.HistoryLimitExceeded,
        'existingDecisions',
        `Decision history exceeds limit (${MAX_APPROVAL_DECISION_HISTORY}).`,
      ),
    );
    return fail();
  }
  if (input.proposal.evidenceRefs.length === 0 || !input.proposal.reason.trim()) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.MissingEvidence,
        'proposal.evidenceRefs',
        'Approval proposal requires non-empty evidence references and reason.',
      ),
    );
    return fail();
  }

  // 7. Strict ISO UTC timestamp & expiry evaluation.
  const evaluatedMs = parseStrictUtcMs(input.evaluatedAtUtc);
  const createdMs = parseStrictUtcMs(input.proposal.createdAtUtc);
  const expiresMs = parseStrictUtcMs(input.proposal.expiresAtUtc);
  if (evaluatedMs === null || createdMs === null || expiresMs === null || createdMs > expiresMs) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.InvalidTimestamp,
        'proposal',
        'Invalid strict ISO-8601 UTC timestamps on approval proposal or evaluation.',
      ),
    );
    return fail();
  }

  // Re-validate historical approve decisions against role & SoD rules (P8.19-F01).
  const priorApproverSet = new Set<ActorId>();
  for (const d of input.existingDecisions) {
    if (d.decision === 'approve') {
      if (!policy.allowedApproverRoles.includes(d.actorRole)) {
        issues.push(
          makeIssue(
            DeliveryApprovalErrorCode.ApproverRoleDenied,
            'existingDecisions',
            `Historical approval '${d.decisionId}' holds ineligible role '${d.actorRole}'.`,
          ),
        );
        return fail();
      }
      if (d.actorId === input.proposal.proposerActorId) {
        issues.push(
          makeIssue(
            DeliveryApprovalErrorCode.SelfApprovalForbidden,
            'existingDecisions',
            `Historical approval '${d.decisionId}' violates proposer/approver separation.`,
          ),
        );
        return fail();
      }
      if (
        policy.requiresExecutorSeparation &&
        input.proposal.executorActorId !== null &&
        d.actorId === input.proposal.executorActorId
      ) {
        issues.push(
          makeIssue(
            DeliveryApprovalErrorCode.ExecutorVerifierCollision,
            'existingDecisions',
            `Historical approval '${d.decisionId}' violates executor/verifier separation.`,
          ),
        );
        return fail();
      }
      priorApproverSet.add(d.actorId);
    }
  }

  // 8. Check optimistic version match BEFORE applying any new decision.
  if (input.expectedVersion !== input.proposal.version) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.StaleVersion,
        'expectedVersion',
        `Expected version ${input.expectedVersion} does not match current proposal version ${input.proposal.version}.`,
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  // If no new decision is submitted, validate current state read-only (proposal is NOT an approved action).
  if (!input.newDecision) {
    const expiredNow = baseStatus !== 'approved' && baseStatus !== 'rejected' && baseStatus !== 'cancelled' && evaluatedMs > expiresMs;
    const effectiveStatus: DeliveryApprovalStatus = expiredNow ? 'expired' : baseStatus;
    if (expiredNow) {
      issues.push(
        makeIssue(
          DeliveryApprovalErrorCode.Expired,
          'proposal.expiresAtUtc',
          'Approval proposal has expired.',
        ),
      );
      return fail('expired', [...priorApproverSet]);
    }
    return finalize({
      accepted: true,
      resultingStatus: effectiveStatus,
      resultingVersion: baseVersion,
      distinctApprovedBy: [...priorApproverSet],
      requiredDistinctApprovers: policy.requiredDistinctApprovers,
      idempotentReplay: false,
      decisionHistory: baseHistory,
      issues,
      input,
    });
  }

  // 9. New decision validation: duplicate/idempotency check first.
  const nd = input.newDecision;
  const dup = input.existingDecisions.find((d) => d.decisionId === nd.decisionId);
  if (dup) {
    if (sameDecisionPayload(dup, nd)) {
      issues.push(
        makeIssue(
          DeliveryApprovalErrorCode.DuplicateDecision,
          'newDecision.decisionId',
          `Decision '${nd.decisionId}' already recorded with identical payload (idempotent replay).`,
          'warning',
        ),
      );
      return finalize({
        accepted: true,
        resultingStatus: baseStatus,
        resultingVersion: baseVersion,
        distinctApprovedBy: [...priorApproverSet],
        requiredDistinctApprovers: policy.requiredDistinctApprovers,
        idempotentReplay: true,
        decisionHistory: baseHistory,
        issues,
        input,
      });
    }
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.ConflictingDecision,
        'newDecision.decisionId',
        `Decision '${nd.decisionId}' conflicts with an existing immutable decision record.`,
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  // 10. Proposal version match on decision record.
  if (nd.expectedProposalVersion !== input.proposal.version) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.StaleVersion,
        'newDecision.expectedProposalVersion',
        `Decision targets stale proposal version ${nd.expectedProposalVersion} (current=${input.proposal.version}).`,
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  // 11. Decision timestamp & expiry check.
  const decidedMs = parseStrictUtcMs(nd.decidedAtUtc);
  if (decidedMs === null || decidedMs < createdMs) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.InvalidTimestamp,
        'newDecision.decidedAtUtc',
        'Decision timestamp is invalid or precedes proposal creation.',
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  // 12. Terminal status conflict guard.
  if (TERMINAL_APPROVAL_STATUSES.has(baseStatus)) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.ConflictingDecision,
        'proposal.status',
        `Cannot apply decision '${nd.decision}' to terminal approval status '${baseStatus}'.`,
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  // 13. Expired proposal rejects new approvals/escalations.
  if (evaluatedMs > expiresMs || decidedMs > expiresMs) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.Expired,
        'proposal.expiresAtUtc',
        'Approval proposal has expired and cannot accept new decisions.',
      ),
    );
    return fail('expired', [...priorApproverSet]);
  }

  // 14. Required reason & evidence on every decision.
  if (!nd.reason.trim() || nd.reason.length > MAX_APPROVAL_REASON_LENGTH || nd.evidenceRefs.length === 0) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.MissingEvidence,
        'newDecision',
        'Decision requires a bounded non-empty reason and evidence references.',
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  // 15. Cancellation rules (proposer or allowed approver role may cancel before terminal state).
  if (nd.decision === 'cancel') {
    const canCancel =
      nd.actorId === input.proposal.proposerActorId ||
      policy.allowedApproverRoles.includes(nd.actorRole);
    if (!canCancel) {
      issues.push(
        makeIssue(
          DeliveryApprovalErrorCode.ApproverRoleDenied,
          'newDecision.actorRole',
          `Actor role '${nd.actorRole}' cannot cancel this approval proposal.`,
        ),
      );
      return fail(baseStatus, [...priorApproverSet]);
    }
    return finalize({
      accepted: true,
      resultingStatus: 'cancelled',
      resultingVersion: baseVersion + 1,
      distinctApprovedBy: [...priorApproverSet],
      requiredDistinctApprovers: policy.requiredDistinctApprovers,
      idempotentReplay: false,
      decisionHistory: [...baseHistory, nd],
      issues,
      input,
    });
  }

  // 16. Role eligibility for approve/reject/escalate.
  if (!policy.allowedApproverRoles.includes(nd.actorRole)) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.ApproverRoleDenied,
        'newDecision.actorRole',
        `Role '${nd.actorRole}' is not permitted to decide '${input.proposal.workflowKind}'.`,
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  // 17. SoD checks: proposer/approver separation, no self-approval, executor/verifier separation.
  if (nd.actorId === input.proposal.proposerActorId) {
    issues.push(
      makeIssue(
        nd.decision === 'approve'
          ? DeliveryApprovalErrorCode.SelfApprovalForbidden
          : DeliveryApprovalErrorCode.ProposerApproverCollision,
        'newDecision.actorId',
        'Proposer cannot approve, reject, or escalate their own proposal (SoD violation).',
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  if (
    policy.requiresExecutorSeparation &&
    input.proposal.executorActorId !== null &&
    nd.actorId === input.proposal.executorActorId
  ) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.ExecutorVerifierCollision,
        'newDecision.actorId',
        'Execution actor cannot verify or approve the same workflow (executor/verifier separation).',
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  // 18. Apply explicit reject / escalate / approve (with dual-control enforcement).
  if (nd.decision === 'reject') {
    return finalize({
      accepted: true,
      resultingStatus: 'rejected',
      resultingVersion: baseVersion + 1,
      distinctApprovedBy: [...priorApproverSet],
      requiredDistinctApprovers: policy.requiredDistinctApprovers,
      idempotentReplay: false,
      decisionHistory: [...baseHistory, nd],
      issues,
      input,
    });
  }

  if (nd.decision === 'escalate') {
    return finalize({
      accepted: true,
      resultingStatus: 'escalated',
      resultingVersion: baseVersion + 1,
      distinctApprovedBy: [...priorApproverSet],
      requiredDistinctApprovers: policy.requiredDistinctApprovers,
      idempotentReplay: false,
      decisionHistory: [...baseHistory, nd],
      issues,
      input,
    });
  }

  // nd.decision === 'approve'
  if (priorApproverSet.has(nd.actorId)) {
    issues.push(
      makeIssue(
        DeliveryApprovalErrorCode.DualControlRequired,
        'newDecision.actorId',
        'Same approver cannot satisfy dual control twice; a distinct approver is required.',
      ),
    );
    return fail(baseStatus, [...priorApproverSet]);
  }

  const nextApprovers = new Set<ActorId>(priorApproverSet);
  nextApprovers.add(nd.actorId);
  const nextStatus: DeliveryApprovalStatus =
    nextApprovers.size >= policy.requiredDistinctApprovers ? 'approved' : 'partially_approved';

  return finalize({
    accepted: true,
    resultingStatus: nextStatus,
    resultingVersion: baseVersion + 1,
    distinctApprovedBy: [...nextApprovers],
    requiredDistinctApprovers: policy.requiredDistinctApprovers,
    idempotentReplay: false,
    decisionHistory: [...baseHistory, nd],
    issues,
    input,
  });
}
