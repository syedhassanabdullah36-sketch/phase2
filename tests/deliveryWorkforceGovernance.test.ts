import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  DELIVERY_APPROVAL_NON_CLAIMS,
  DELIVERY_APPROVAL_POLICIES,
  DeliveryApprovalErrorCode,
  UNAVAILABLE_DELIVERY_APPROVAL_STORE,
  type DeliveryApprovalDecisionRecord,
  type DeliveryApprovalProposal,
  type EvaluateDeliveryApprovalInput,
} from '../src/shared/deliveryApprovalContracts.ts';
import { evaluateDeliveryApprovalWorkflow } from '../src/shared/deliveryApprovalValidators.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
  type DeliveryTripId,
  type DeliveryTripStopId,
} from '../src/shared/deliveryContracts.ts';
import {
  DELIVERY_P818_EXTRA_PERMISSIONS,
  DELIVERY_WORKFORCE_ACCESS_NON_CLAIMS,
  DeliveryWorkforceAccessErrorCode,
  UNAVAILABLE_DELIVERY_AUDIT_SINK,
  UNAVAILABLE_DELIVERY_AUTH_RESOLVER,
  UNAVAILABLE_DELIVERY_EMPLOYEE_DIRECTORY,
  type EvaluateDeliveryWorkforceAccessInput,
  type TemporaryAccessDelegationProposal,
} from '../src/shared/deliveryWorkforceAccessContracts.ts';
import {
  evaluateDeliveryWorkforceAccess,
  revalidateAccessAtExecutionBoundary,
} from '../src/shared/deliveryWorkforceAccessValidators.ts';
import type { VehicleRefId } from '../src/shared/custodyContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { DriverAssignmentRefId } from '../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_1 = 'wh-karachi-1' as WarehouseId;
const WH_2 = 'wh-lahore-2' as WarehouseId;
const TRIP_1 = 'trip-101' as DeliveryTripId;
const TRIP_2 = 'trip-202' as DeliveryTripId;
const STOP_1 = 'stop-101-a' as DeliveryTripStopId;
const STOP_2 = 'stop-202-a' as DeliveryTripStopId;
const VEH_1 = 'veh-van-1' as VehicleRefId;
const ASGN_1 = 'asgn-101' as DriverAssignmentRefId;
const DRV_1 = 'actor-driver-1' as ActorId;
const DISP_1 = 'actor-dispatcher-1' as ActorId;
const VER_1 = 'actor-verifier-1' as ActorId;
const SUP_1 = 'actor-supervisor-1' as ActorId;
const SUP_2 = 'actor-supervisor-2' as ActorId;
const NOW = '2026-12-10T10:00:00Z';
const EXPIRES = '2026-12-10T18:00:00Z';

function makeAccessInput(
  overrides: Partial<EvaluateDeliveryWorkforceAccessInput> = {},
): EvaluateDeliveryWorkforceAccessInput {
  return {
    evaluationId: 'eval-wfa-1',
    tenantId: TENANT_A,
    evaluatedAtUtc: NOW,
    requestedCapability: 'record_delivery_execution_evidence',
    target: {
      tenantId: TENANT_A,
      warehouseId: WH_1,
      tripId: TRIP_1,
      stopId: STOP_1,
      vehicleRefId: VEH_1,
      assignmentRefId: ASGN_1,
    },
    expectedAccessVersion: 1,
    authResolverAvailable: true,
    employeeDirectoryAvailable: true,
    auditSinkAvailable: false,
    tenantContext: {
      tenantId: TENANT_A,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    },
    principal: {
      actorId: DRV_1,
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT_A,
      roleIds: ['driver'],
      permissions: [
        DELIVERY_PROVISIONAL_PERMISSIONS.TRIP_READ,
        DELIVERY_PROVISIONAL_PERMISSIONS.STOP_RECORD_OUTCOME,
        DELIVERY_PROVISIONAL_PERMISSIONS.POD_UPLOAD,
        DELIVERY_PROVISIONAL_PERMISSIONS.RETURN_DECLARE,
        DELIVERY_PROVISIONAL_PERMISSIONS.COLLECTION_DECLARE,
        DELIVERY_P818_EXTRA_PERMISSIONS.RESCHEDULE_PROPOSE,
      ],
    },
    actorRef: {
      tenantId: TENANT_A,
      actorId: DRV_1,
      actorKind: ActorKind.HumanUser,
      role: 'driver',
      custodianRef: null,
      externalUnresolvedEmployeeRef: 'ext-hr-001',
      employmentStatus: 'active',
      accessVersion: 1,
      accessExpiresAtUtc: EXPIRES,
      accessRevokedAtUtc: null,
      hasCanonicalP5EmployeeId: false,
      isLiveHrBacked: false,
    },
    grantedScope: {
      tenantId: TENANT_A,
      warehouseIds: [WH_1],
      assignedTripIds: [TRIP_1],
      assignedStopIds: [STOP_1],
      assignedVehicleRefIds: [VEH_1],
      assignmentRefIds: [ASGN_1],
    },
    delegation: null,
    revalidationAtExecutionBoundary: false,
    untrustedClientClaims: null,
    ...overrides,
  };
}

function makeProposal(overrides: Partial<DeliveryApprovalProposal> = {}): DeliveryApprovalProposal {
  return {
    approvalRequestId: 'apr-001',
    tenantId: TENANT_A,
    workflowKind: 'return_discrepancy_review', // high-risk: requires 2 distinct approvers + executor separation
    targetRefId: 'ret-disc-001',
    version: 1,
    status: 'pending_review',
    proposerActorId: DISP_1,
    proposerActorKind: ActorKind.HumanUser,
    executorActorId: DRV_1,
    executorActorKind: ActorKind.HumanUser,
    evidenceRefs: ['ev-return-001'],
    reason: 'Warehouse received 2 fewer cartons than driver declared.',
    createdAtUtc: '2026-12-10T09:00:00Z',
    expiresAtUtc: EXPIRES,
    ...overrides,
  };
}

function makeApprovalInput(
  overrides: Partial<EvaluateDeliveryApprovalInput> = {},
): EvaluateDeliveryApprovalInput {
  return {
    evaluationId: 'eval-apr-1',
    tenantId: TENANT_A,
    evaluatedAtUtc: NOW,
    expectedVersion: 1,
    authResolverAvailable: true,
    approvalStoreAvailable: true,
    auditSinkAvailable: false,
    tenantContext: {
      tenantId: TENANT_A,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    },
    proposal: makeProposal(),
    existingDecisions: [],
    newDecision: null,
    attemptExecuteFromProposalOnly: false,
    allowImplicitOnTimeout: false,
    untrustedClientClaims: null,
    ...overrides,
  };
}

function makeDecision(
  overrides: Partial<DeliveryApprovalDecisionRecord> = {},
): DeliveryApprovalDecisionRecord {
  return {
    decisionId: 'dec-1',
    approvalRequestId: 'apr-001',
    tenantId: TENANT_A,
    expectedProposalVersion: 1,
    actorId: VER_1,
    actorKind: ActorKind.HumanUser,
    actorRole: 'verifier',
    decision: 'approve',
    reason: 'Verified physical handover count matches warehouse tally.',
    evidenceRefs: ['ev-wh-tally-001'],
    decidedAtUtc: NOW,
    ...overrides,
  };
}

test('P8.18 workforce access allows valid driver execution and preserves strict non-claims', () => {
  const res = revalidateAccessAtExecutionBoundary(makeAccessInput());
  assert.equal(res.allowed, true);
  assert.equal(res.lockSubTier, DELIVERY_LOCK_SUB_TIER);
  assert.equal(res.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');
  assert.equal(res.hasCanonicalP5EmployeeId, false);
  assert.equal(res.isLiveEmployeeDirectoryBacked, false);
  assert.equal(res.isLiveAuthBacked, false);
  assert.equal(res.isPersisted, false);
  assert.equal(res.authorizesP3StockMovement, false);
  assert.equal(res.authorizesP6FinancialPosting, false);
  assert.equal(res.authorizesReceiptRefundOrKhata, false);
  assert.equal(res.enablesWarehousePosting, false);
  assert.equal(res.mutatesP3P5P6P7Authority, false);
  assert.equal(res.evidence?.revalidatedAtExecutionBoundary, true);
  assert.equal(res.evidence?.auditDurablyRecorded, false);
  assert.equal(DELIVERY_WORKFORCE_ACCESS_NON_CLAIMS.lockSubTier, '5.75');
  assert.equal(UNAVAILABLE_DELIVERY_EMPLOYEE_DIRECTORY.available, false);
  assert.equal(UNAVAILABLE_DELIVERY_AUTH_RESOLVER.available, false);
  assert.equal(UNAVAILABLE_DELIVERY_AUDIT_SINK.durable, false);
  assert.equal(UNAVAILABLE_DELIVERY_APPROVAL_STORE.available, false);
});

test('P8.18 blocks cross-tenant, forged claims, AI actors, missing auth/directory, and cross-domain authority', () => {
  const base = makeAccessInput();

  // Cross-domain posting authority forbidden unconditionally.
  for (const cap of ['p3_stock_movement', 'p6_financial_posting', 'issue_receipt_refund_or_khata'] as const) {
    const r = evaluateDeliveryWorkforceAccess({ ...base, requestedCapability: cap });
    assert.equal(r.allowed, false);
    assert.equal(r.issues[0]?.code, DeliveryWorkforceAccessErrorCode.CrossDomainAuthorityForbidden);
  }

  // Auth unavailable / unverified header context.
  assert.equal(
    evaluateDeliveryWorkforceAccess({ ...base, authResolverAvailable: false }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.AuthUnavailable,
  );
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      tenantContext: { ...base.tenantContext, source: 'header_unverified' },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.AuthUnavailable,
  );

  // Missing employee directory & unknown status (no invented P5 EmployeeId).
  assert.equal(
    evaluateDeliveryWorkforceAccess({ ...base, employeeDirectoryAvailable: false }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.EmployeeIdentityUnavailable,
  );
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      actorRef: { ...base.actorRef, employmentStatus: 'inactive' },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.ActorInactive,
  );

  // AI actor forbidden (NO_AI).
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      principal: { ...base.principal, actorKind: ActorKind.AiAgent },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.AiActorForbidden,
  );

  // Forged client claims.
  for (const claims of [
    { bypassAuth: true },
    { assertedTenantId: TENANT_B },
    { assertedRoleIds: ['supervisor'] },
    { assertedEmployeeId: 'EMP-FORGED' },
    { assertedApproved: true },
  ]) {
    assert.equal(
      evaluateDeliveryWorkforceAccess({ ...base, untrustedClientClaims: claims }).issues[0]?.code,
      DeliveryWorkforceAccessErrorCode.UntrustedClientClaim,
    );
  }

  // Cross-tenant target denied.
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      target: { ...base.target, tenantId: TENANT_B },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.CrossTenantDenied,
  );
});

test('P8.18 enforces least-privilege permissions, scope, revocation, expiry, version, and delegation rules', () => {
  const base = makeAccessInput();

  // Driver cannot approve exceptions (role/phase separation).
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      requestedCapability: 'approve_operational_exception',
      principal: {
        ...base.principal,
        permissions: [DELIVERY_PROVISIONAL_PERMISSIONS.EXCEPTION_RESOLVE],
      },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.RoleResponsibilityDenied,
  );

  // Missing required permission.
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      principal: { ...base.principal, permissions: [] },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.PermissionDenied,
  );

  // Unassigned trip/stop/warehouse denied.
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      target: { ...base.target, tripId: TRIP_2, stopId: STOP_2 },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.ScopeDenied,
  );
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      target: { ...base.target, warehouseId: WH_2 },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.ScopeDenied,
  );

  // Stale access version, revoked, and expired access.
  assert.equal(
    evaluateDeliveryWorkforceAccess({ ...base, expectedAccessVersion: 2 }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.StaleAccessVersion,
  );
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      actorRef: { ...base.actorRef, accessRevokedAtUtc: '2026-12-10T09:59:59Z' },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.AccessRevoked,
  );
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      actorRef: { ...base.actorRef, accessExpiresAtUtc: '2026-12-10T09:59:59Z' },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.AccessExpired,
  );

  // Valid approved delegation extends scope to TRIP_2 for a delegatable capability.
  const validDel: TemporaryAccessDelegationProposal = {
    delegationId: 'del-1',
    tenantId: TENANT_A,
    grantorActorId: SUP_1,
    grantorActorKind: ActorKind.HumanUser,
    grantorHeldCapabilities: ['record_delivery_execution_evidence'],
    granteeActorId: DRV_1,
    delegatedCapabilities: ['record_delivery_execution_evidence'],
    scope: {
      tenantId: TENANT_A,
      warehouseIds: [WH_1],
      assignedTripIds: [TRIP_2],
      assignedStopIds: [STOP_2],
      assignedVehicleRefIds: [VEH_1],
      assignmentRefIds: [ASGN_1],
    },
    startsAtUtc: '2026-12-10T09:00:00Z',
    expiresAtUtc: '2026-12-10T12:00:00Z',
    status: 'approved',
    approvalRefId: 'apr-del-1',
    revokedAtUtc: null,
    revokedByActorId: null,
    reason: 'Temporary coverage for sick driver on trip 202.',
  };
  const delOk = evaluateDeliveryWorkforceAccess({
    ...base,
    target: { ...base.target, tripId: TRIP_2, stopId: STOP_2 },
    delegation: validDel,
  });
  assert.equal(delOk.allowed, true);
  assert.equal(delOk.evidence?.usedDelegationId, 'del-1');

  // Unapproved, self-delegated, revoked, expired, or non-delegatable delegations rejected.
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      target: { ...base.target, tripId: TRIP_2, stopId: STOP_2 },
      delegation: { ...validDel, status: 'pending_approval', approvalRefId: null },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.DelegationDenied,
  );
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      target: { ...base.target, tripId: TRIP_2, stopId: STOP_2 },
      delegation: { ...validDel, grantorActorId: DRV_1 },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.DelegationDenied,
  );
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      target: { ...base.target, tripId: TRIP_2, stopId: STOP_2 },
      delegation: { ...validDel, revokedAtUtc: '2026-12-10T09:30:00Z' },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.AccessRevoked,
  );
  assert.equal(
    evaluateDeliveryWorkforceAccess({
      ...base,
      requestedCapability: 'approve_operational_exception',
      delegation: {
        ...validDel,
        grantorHeldCapabilities: ['approve_operational_exception'],
        delegatedCapabilities: ['approve_operational_exception'],
      },
    }).issues[0]?.code,
    DeliveryWorkforceAccessErrorCode.DelegationDenied,
  );
});

test('P8.18 approval workflows enforce dual control, SoD, proposer/executor separation, and non-claims', () => {
  assert.equal(DELIVERY_APPROVAL_NON_CLAIMS.proposalIsAuthorizedAction, false);
  assert.equal(DELIVERY_APPROVAL_POLICIES.return_discrepancy_review.requiredDistinctApprovers, 2);

  // Proposal alone is NOT an authorized action.
  const propExec = evaluateDeliveryApprovalWorkflow(
    makeApprovalInput({ attemptExecuteFromProposalOnly: true }),
  );
  assert.equal(propExec.accepted, false);
  assert.equal(propExec.authorizedToExecuteProposal, false);
  assert.equal(propExec.issues[0]?.code, DeliveryApprovalErrorCode.ProposalNotAuthorized);

  // Approval store unavailable fails closed.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(makeApprovalInput({ approvalStoreAvailable: false })).issues[0]?.code,
    DeliveryApprovalErrorCode.ApprovalStoreUnavailable,
  );

  // Implicit approval on timeout forbidden.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(makeApprovalInput({ allowImplicitOnTimeout: true })).issues[0]?.code,
    DeliveryApprovalErrorCode.ImplicitApprovalForbidden,
  );

  // Self-approval / proposer-approver collision.
  const selfApr = evaluateDeliveryApprovalWorkflow(
    makeApprovalInput({
      newDecision: makeDecision({ actorId: DISP_1, actorRole: 'supervisor' }),
    }),
  );
  assert.equal(selfApr.accepted, false);
  assert.equal(selfApr.issues[0]?.code, DeliveryApprovalErrorCode.SelfApprovalForbidden);

  // Proposer cannot reject/escalate own proposal.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({
        newDecision: makeDecision({ actorId: DISP_1, actorRole: 'supervisor', decision: 'reject' }),
      }),
    ).issues[0]?.code,
    DeliveryApprovalErrorCode.ProposerApproverCollision,
  );

  // Executor/verifier collision.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({
        newDecision: makeDecision({ actorId: DRV_1, actorRole: 'verifier' }),
      }),
    ).issues[0]?.code,
    DeliveryApprovalErrorCode.ExecutorVerifierCollision,
  );

  // First valid distinct approver -> partially_approved (NOT approved yet under dual control!).
  const dec1 = makeDecision({ decisionId: 'dec-1', actorId: VER_1, actorRole: 'verifier' });
  const step1 = evaluateDeliveryApprovalWorkflow(makeApprovalInput({ newDecision: dec1 }));
  assert.equal(step1.accepted, true);
  assert.equal(step1.resultingStatus, 'partially_approved');
  assert.equal(step1.resultingVersion, 2);
  assert.equal(step1.authorizedToExecuteProposal, false);
  assert.deepEqual(step1.distinctApprovedBy, [VER_1]);

  // Same approver trying to approve a second time -> DualControlRequired!
  const dupApprover = evaluateDeliveryApprovalWorkflow(
    makeApprovalInput({
      proposal: makeProposal({ status: 'partially_approved', version: 2 }),
      expectedVersion: 2,
      existingDecisions: [dec1],
      newDecision: makeDecision({
        decisionId: 'dec-2-same',
        expectedProposalVersion: 2,
        actorId: VER_1,
        actorRole: 'verifier',
      }),
    }),
  );
  assert.equal(dupApprover.accepted, false);
  assert.equal(dupApprover.issues[0]?.code, DeliveryApprovalErrorCode.DualControlRequired);

  // Second distinct approver -> approved & authorizedToExecuteProposal: true (still NO posting authority).
  const dec2 = makeDecision({
    decisionId: 'dec-2',
    expectedProposalVersion: 2,
    actorId: SUP_1,
    actorRole: 'supervisor',
  });
  const step2 = evaluateDeliveryApprovalWorkflow(
    makeApprovalInput({
      proposal: makeProposal({ status: 'partially_approved', version: 2 }),
      expectedVersion: 2,
      existingDecisions: [dec1],
      newDecision: dec2,
    }),
  );
  assert.equal(step2.accepted, true);
  assert.equal(step2.resultingStatus, 'approved');
  assert.equal(step2.resultingVersion, 3);
  assert.equal(step2.authorizedToExecuteProposal, true);
  assert.equal(step2.authorizesP3StockMovement, false);
  assert.equal(step2.authorizesP6FinancialPosting, false);
  assert.equal(step2.enablesWarehousePosting, false);
  assert.equal(step2.auditDurablyRecorded, false);
  assert.deepEqual(step2.distinctApprovedBy, [SUP_1, VER_1]);
});

test('P8.18 approval handles stale versions, duplicates, conflicts, expiry, missing evidence, reject/escalate/cancel, and purity', () => {
  const dec1 = makeDecision({ decisionId: 'dec-1', actorId: VER_1, actorRole: 'verifier' });

  // Stale version.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(makeApprovalInput({ expectedVersion: 99, newDecision: dec1 })).issues[0]?.code,
    DeliveryApprovalErrorCode.StaleVersion,
  );

  // Exact duplicate decision -> idempotent replay.
  const replay = evaluateDeliveryApprovalWorkflow(
    makeApprovalInput({
      proposal: makeProposal({ status: 'partially_approved', version: 1 }),
      existingDecisions: [dec1],
      newDecision: dec1,
    }),
  );
  assert.equal(replay.accepted, true);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.issues[0]?.code, DeliveryApprovalErrorCode.DuplicateDecision);

  // Conflicting payload with same decisionId.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({
        existingDecisions: [dec1],
        newDecision: { ...dec1, decision: 'reject' },
      }),
    ).issues[0]?.code,
    DeliveryApprovalErrorCode.ConflictingDecision,
  );

  // Decision after terminal status.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({
        proposal: makeProposal({ status: 'rejected' }),
        newDecision: makeDecision({ decisionId: 'dec-after' }),
      }),
    ).issues[0]?.code,
    DeliveryApprovalErrorCode.ConflictingDecision,
  );

  // Expired proposal.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({
        evaluatedAtUtc: '2026-12-11T00:00:00Z',
        newDecision: dec1,
      }),
    ).issues[0]?.code,
    DeliveryApprovalErrorCode.Expired,
  );

  // Missing evidence on decision.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({
        newDecision: makeDecision({ evidenceRefs: [] }),
      }),
    ).issues[0]?.code,
    DeliveryApprovalErrorCode.MissingEvidence,
  );

  // Explicit reject, escalate, and proposer cancel.
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({ newDecision: makeDecision({ decision: 'reject', actorId: SUP_2, actorRole: 'supervisor' }) }),
    ).resultingStatus,
    'rejected',
  );
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({ newDecision: makeDecision({ decision: 'escalate', actorId: SUP_2, actorRole: 'supervisor' }) }),
    ).resultingStatus,
    'escalated',
  );
  assert.equal(
    evaluateDeliveryApprovalWorkflow(
      makeApprovalInput({ newDecision: makeDecision({ decision: 'cancel', actorId: DISP_1, actorRole: 'dispatcher' }) }),
    ).resultingStatus,
    'cancelled',
  );

  // Deterministic repeated evaluation + non-mutation + static purity scan.
  const input = makeApprovalInput({ newDecision: dec1 });
  const before = JSON.stringify(input);
  assert.deepEqual(evaluateDeliveryApprovalWorkflow(input), evaluateDeliveryApprovalWorkflow(input));
  assert.equal(JSON.stringify(input), before);

  for (const filePath of [
    'src/shared/deliveryWorkforceAccessValidators.ts',
    'src/shared/deliveryApprovalValidators.ts',
  ]) {
    const codeOnly = readFileSync(filePath, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    for (const token of [
      'Date.now',
      'new Date',
      'Math.random',
      '.localeCompare',
      'parseFloat',
      '.toFixed',
      'process.env',
      'localStorage',
      'sessionStorage',
      'console.log',
      'eval(',
      'new Function',
    ]) {
      assert.equal(codeOnly.includes(token), false, `Forbidden token '${token}' in ${filePath}`);
    }
  }
});

test('P8.19-F01 regression: forged historical approvals violating SoD or role eligibility fail closed', () => {
  const validSecond = makeDecision({
    decisionId: 'dec-2',
    expectedProposalVersion: 2,
    actorId: SUP_1,
    actorRole: 'supervisor',
  });

  // Historical proposer self-approval must fail closed.
  const histProposer = evaluateDeliveryApprovalWorkflow(
    makeApprovalInput({
      proposal: makeProposal({ status: 'partially_approved', version: 2 }),
      expectedVersion: 2,
      existingDecisions: [makeDecision({ decisionId: 'dec-forged-1', actorId: DISP_1, actorRole: 'supervisor' })],
      newDecision: validSecond,
    }),
  );
  assert.equal(histProposer.accepted, false);
  assert.equal(histProposer.authorizedToExecuteProposal, false);
  assert.equal(histProposer.issues[0]?.code, DeliveryApprovalErrorCode.SelfApprovalForbidden);

  // Historical executor approval must fail closed.
  const histExecutor = evaluateDeliveryApprovalWorkflow(
    makeApprovalInput({
      proposal: makeProposal({ status: 'partially_approved', version: 2 }),
      expectedVersion: 2,
      existingDecisions: [makeDecision({ decisionId: 'dec-forged-2', actorId: DRV_1, actorRole: 'verifier' })],
      newDecision: validSecond,
    }),
  );
  assert.equal(histExecutor.accepted, false);
  assert.equal(histExecutor.authorizedToExecuteProposal, false);
  assert.equal(histExecutor.issues[0]?.code, DeliveryApprovalErrorCode.ExecutorVerifierCollision);

  // Historical ineligible role (driver) must fail closed.
  const histBadRole = evaluateDeliveryApprovalWorkflow(
    makeApprovalInput({
      proposal: makeProposal({ status: 'partially_approved', version: 2 }),
      expectedVersion: 2,
      existingDecisions: [makeDecision({ decisionId: 'dec-forged-3', actorId: SUP_2, actorRole: 'driver' })],
      newDecision: validSecond,
    }),
  );
  assert.equal(histBadRole.accepted, false);
  assert.equal(histBadRole.authorizedToExecuteProposal, false);
  assert.equal(histBadRole.issues[0]?.code, DeliveryApprovalErrorCode.ApproverRoleDenied);
});

test('P8.19-F03 regression: actorRef.role must be granted in server-verified principal.roleIds', () => {
  const base = makeAccessInput();
  const mismatch = evaluateDeliveryWorkforceAccess({
    ...base,
    requestedCapability: 'approve_operational_exception',
    principal: {
      ...base.principal,
      roleIds: ['driver'],
      permissions: [DELIVERY_PROVISIONAL_PERMISSIONS.EXCEPTION_RESOLVE],
    },
    actorRef: {
      ...base.actorRef,
      role: 'supervisor',
    },
  });
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.issues[0]?.code, DeliveryWorkforceAccessErrorCode.RoleResponsibilityDenied);
});

