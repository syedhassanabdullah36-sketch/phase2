import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  TransactionalUnitOfWork,
  createBlockedPostgresUnitOfWork,
  type UnitOfWorkConnection,
  type UnitOfWorkDriverAdapter,
} from '../server/db/unitOfWork.ts';
import {
  ROLE_PERMISSION_MATRIX,
  SALESMAN_WORKFLOW_NON_CLAIMS,
  SALESMAN_WORKFLOW_PERMISSIONS,
  SalesmanWorkflowCoordinator,
  authorizeCustomerAccess,
  authorizeWorkflowAction,
  buildSalesmanOrderSummary,
  createWorkflowApprovalRecord,
  createWorkflowExceptionRecord,
  evaluateAndVerifyApproval,
  evaluateOrderReassignment,
  transitionWorkflowException,
  verifyWorkflowApprovalRecord,
  verifyWorkflowExceptionRecord,
  type CustomerAssignment,
  type TerritoryAssignment,
  type WorkflowApprovalPort,
} from '../server/sales/salesmanWorkflow.ts';
import { ApprovalLifecycleStatus } from '../src/shared/procurementContracts.ts';
import type { PartyApprovalEvidenceRecord, PartyApprovalId } from '../src/shared/partyIdentityContracts.ts';
import type { SalesOrderId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const NOW_ISO = '2026-12-26T10:00:00.000Z';
const LATER_ISO = '2026-12-26T12:00:00.000Z';
const PAST_ISO = '2026-12-25T10:00:00.000Z';

function makeTenantCtx(tenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return {
    tenantId,
    isolationMode: 'strict_row_scoped',
    source,
  };
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: 'actor-salesman-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['salesman'],
    permissions: ROLE_PERMISSION_MATRIX.salesman.allowedPermissions,
    ...overrides,
  };
}

function makeOwner(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return makePrincipal({
    actorId: 'actor-owner-1',
    roleIds: ['distributor_owner'],
    permissions: ROLE_PERMISSION_MATRIX.distributor_owner.allowedPermissions,
    ...overrides,
  });
}

function makeManager(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return makePrincipal({
    actorId: 'actor-manager-1',
    roleIds: ['manager'],
    permissions: ROLE_PERMISSION_MATRIX.manager.allowedPermissions,
    ...overrides,
  });
}

function makeDeliveryPerson(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return makePrincipal({
    actorId: 'actor-delivery-1',
    roleIds: ['delivery_person'],
    permissions: ROLE_PERMISSION_MATRIX.delivery_person.allowedPermissions,
    ...overrides,
  });
}

function makePartyEvidence(overrides: Partial<PartyApprovalEvidenceRecord> = {}): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'p5-app-1' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType: 'customer_relationship_lifecycle',
    subjectId: 'order-1001',
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: 'actor-owner-1',
    submitterActorId: 'actor-salesman-1',
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Verified exception review.',
    decidedAtIso: NOW_ISO,
    expiresAtIso: LATER_ISO,
    payloadHash: 'sha256_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makeValidApproval(overrides: Partial<Parameters<typeof createWorkflowApprovalRecord>[0]> = {}) {
  return createWorkflowApprovalRecord({
    tenantId: TENANT_A,
    approvalId: 'wf-app-1001',
    subjectType: 'credit_limit_override',
    subjectId: 'order-1001',
    requestingActorId: 'actor-salesman-1',
    requestingActorKind: ActorKind.HumanUser,
    approvingActorId: 'actor-owner-1',
    approvingActorKind: ActorKind.HumanUser,
    requestedAction: 'credit_override_apply',
    policyContext: 'P6-OD-02:provisional',
    decisionStatus: 'approved',
    decidedAtIso: NOW_ISO,
    expiresAtIso: LATER_ISO,
    reason: 'Approved short-term credit override for verified retailer.',
    evidenceRefs: ['ev-doc-1'],
    partyApprovalEvidence: makePartyEvidence(),
    ...overrides,
  });
}

function createInMemoryTestHarness() {
  let connCounter = 0;
  const consumed = new Set<string>();
  const driver: UnitOfWorkDriverAdapter = {
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection() {
      connCounter += 1;
      const conn: UnitOfWorkConnection = {
        connectionId: `test-conn-${connCounter}`,
        async begin() {},
        async setLocalTenantId() {},
        async acquireLocks() {},
        async query() {
          return { rows: [], rowCount: 0 };
        },
        async commit() {},
        async rollback() {},
        async release() {},
      };
      return conn;
    },
  };
  const approvalPort: WorkflowApprovalPort = {
    isAvailable: true,
    atomicityClaim: 'controlled_test_double_only',
    async isApprovalConsumed(_tx, tenantId, approvalId) {
      return consumed.has(`${tenantId}:${approvalId}`);
    },
    async claimApprovalOnce(_tx, tenantId, approvalId) {
      const key = `${tenantId}:${approvalId}`;
      if (consumed.has(key)) return false;
      consumed.add(key);
      return true;
    },
  };
  return {
    uow: new TransactionalUnitOfWork(driver),
    approvalPort,
    consumed,
  };
}

// ---------------------------------------------------------------------------
// 22 Adversarial Tests
// ---------------------------------------------------------------------------

test('P6.18-01: denies cross-tenant authorization across principal, tenantContext, and targetTenantId', () => {
  const res = authorizeWorkflowAction({
    principal: makePrincipal({ tenantId: TENANT_A }),
    tenantContext: makeTenantCtx(TENANT_A),
    targetTenantId: TENANT_B,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
  });
  assert.equal(res.allowed, false);
  assert.equal(res.code, 'TENANT_MISMATCH');
  assert.equal(res.rolePermissionMatrixVerified, false);
});

test('P6.18-02: rejects forged client role and permission claims', () => {
  const roleRes = authorizeWorkflowAction({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
    clientClaims: { claimedRole: 'distributor_owner' },
  });
  assert.equal(roleRes.allowed, false);
  assert.equal(roleRes.code, 'FORGED_ROLE_CLAIM');

  const permRes = authorizeWorkflowAction({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
    clientClaims: { claimedPermissions: [SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE] },
  });
  assert.equal(permRes.allowed, false);
  assert.equal(permRes.code, 'FORGED_PERMISSION_CLAIM');
});

test('P6.18-03: rejects forged client actor identity claim', () => {
  const res = authorizeWorkflowAction({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
    clientClaims: { claimedActorId: 'actor-owner-1' },
  });
  assert.equal(res.allowed, false);
  assert.equal(res.code, 'FORGED_ACTOR_CLAIM');
});

test('P6.18-04: denies unauthorized customer access for unassigned or unverified territory', () => {
  const territoryAssignments: TerritoryAssignment[] = [
    {
      tenantId: TENANT_A,
      territoryId: 'terr-north',
      salesmanActorId: 'actor-salesman-1',
      active: true,
      verifiedFromServer: false, // unverified
      effectiveFromIso: PAST_ISO,
      effectiveUntilIso: LATER_ISO,
    },
  ];
  const customerAssignments: CustomerAssignment[] = [
    {
      tenantId: TENANT_A,
      customerRelationshipId: 'cust-1',
      territoryId: 'terr-north',
      assignedSalesmanActorId: 'actor-salesman-1',
      active: true,
      verifiedFromServer: true,
    },
  ];

  const unverifiedTerr = authorizeCustomerAccess({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    customerRelationshipId: 'cust-1',
    evaluatedAtIso: NOW_ISO,
    territoryAssignments,
    customerAssignments,
  });
  assert.equal(unverifiedTerr.allowed, false);
  assert.equal(unverifiedTerr.code, 'TERRITORY_NOT_VERIFIED');

  const unassignedCust = authorizeCustomerAccess({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    customerRelationshipId: 'cust-other',
    evaluatedAtIso: NOW_ISO,
    territoryAssignments: [{ ...territoryAssignments[0], verifiedFromServer: true }],
    customerAssignments,
  });
  assert.equal(unassignedCust.allowed, false);
  assert.equal(unassignedCust.code, 'CUSTOMER_NOT_ASSIGNED');

  const valid = authorizeCustomerAccess({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    customerRelationshipId: 'cust-1',
    evaluatedAtIso: NOW_ISO,
    territoryAssignments: [{ ...territoryAssignments[0], verifiedFromServer: true }],
    customerAssignments,
  });
  assert.equal(valid.allowed, true);
  assert.equal(valid.matchedTerritoryId, 'terr-north');
});

test('P6.18-05: denies unauthorized order reassignment by salesman and allows verified manager plan', () => {
  const targetTerritory: TerritoryAssignment[] = [
    {
      tenantId: TENANT_A,
      territoryId: 'terr-south',
      salesmanActorId: 'actor-salesman-2',
      active: true,
      verifiedFromServer: true,
      effectiveFromIso: PAST_ISO,
      effectiveUntilIso: LATER_ISO,
    },
  ];

  const salesmanAttempt = evaluateOrderReassignment({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    orderId: 'order-1001' as SalesOrderId,
    customerRelationshipId: 'cust-1',
    fromSalesmanActorId: 'actor-salesman-1',
    toSalesmanActorId: 'actor-salesman-2',
    territoryId: 'terr-south',
    reason: 'Territory transfer',
    evaluatedAtIso: NOW_ISO,
    targetTerritoryAssignments: targetTerritory,
  });
  assert.equal(salesmanAttempt.allowed, false);
  assert.equal(salesmanAttempt.code, 'ORDER_REASSIGNMENT_DENIED');

  const managerAttempt = evaluateOrderReassignment({
    principal: makeManager(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    orderId: 'order-1001' as SalesOrderId,
    customerRelationshipId: 'cust-1',
    fromSalesmanActorId: 'actor-salesman-1',
    toSalesmanActorId: 'actor-salesman-2',
    territoryId: 'terr-south',
    reason: 'Territory transfer approved',
    evaluatedAtIso: NOW_ISO,
    targetTerritoryAssignments: targetTerritory,
  });
  assert.equal(managerAttempt.allowed, true);
  assert.equal(managerAttempt.mutationsPerformed, false);
  assert.ok(managerAttempt.auditDigest);
});

test('P6.18-06: enforces salesman and delivery_person permission boundaries and PII-free summary', () => {
  const salesmanBook = authorizeWorkflowAction({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_BOOK,
    actionName: 'order_book',
    isStateMutating: true,
  });
  assert.equal(salesmanBook.allowed, true);

  const salesmanConfirm = authorizeWorkflowAction({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_CONFIRM,
    actionName: 'order_confirm',
    isStateMutating: true,
  });
  assert.equal(salesmanConfirm.allowed, false);
  assert.equal(salesmanConfirm.code, 'PERMISSION_DENIED');

  const deliveryApprove = authorizeWorkflowAction({
    principal: makeDeliveryPerson(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_CANCEL,
    actionName: 'order_cancel',
    isStateMutating: true,
  });
  assert.equal(deliveryApprove.allowed, false);

  const summary = buildSalesmanOrderSummary({
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    orders: [
      {
        tenantId: TENANT_A,
        orderId: 'ord-1' as SalesOrderId,
        customerRelationshipId: 'cust-1',
        assignedSalesmanActorId: 'actor-salesman-1',
        status: 'pending_approval',
        totalAmountPaisa: 125000n,
        totalQuantityScaled: 5000n,
        exceptionIds: ['exc-1'],
        isBlocked: false,
        lines: [{ productId: 'prod-1', quantityScaled: 5000n, netAmountPaisa: 125000n }],
      },
      {
        tenantId: TENANT_A,
        orderId: 'ord-2' as SalesOrderId,
        customerRelationshipId: 'cust-2',
        assignedSalesmanActorId: 'actor-salesman-2', // other salesman -> excluded
        status: 'confirmed',
        totalAmountPaisa: 999999n,
        totalQuantityScaled: 9000n,
        exceptionIds: ['exc-secret'],
        isBlocked: false,
        lines: [],
      },
    ],
  });
  assert.equal(summary.ok, true);
  if (summary.ok) {
    assert.deepEqual(summary.summary.visibleOrderIds, ['ord-1']);
    assert.equal(summary.summary.totalVisibleOrderValuePaisa, 125000n);
    assert.equal(summary.summary.totalVisibleQuantityScaled, 5000n);
    assert.equal(summary.summary.piiStripped, true);
  }
});

test('P6.18-07: enforces manager boundaries (allows review/reassign, denies owner-only credit override)', () => {
  const managerReview = authorizeWorkflowAction({
    principal: makeManager(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.EXCEPTION_REVIEW,
    actionName: 'exception_under_review',
    isStateMutating: true,
  });
  assert.equal(managerReview.allowed, true);

  const managerCreditOverride = authorizeWorkflowAction({
    principal: makeManager(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
    actionName: 'credit_override_approve',
    isStateMutating: true,
  });
  assert.equal(managerCreditOverride.allowed, false);
  assert.equal(managerCreditOverride.code, 'OWNER_ROLE_REQUIRED');
});

test('P6.18-08: blocks owner policy ratification while P6-OD-09 remains unresolved even with caller claim', () => {
  const ownerOverride = authorizeWorkflowAction({
    principal: makeOwner(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
    actionName: 'credit_override_approve',
    isStateMutating: true,
  });
  assert.equal(ownerOverride.allowed, true);

  const ratifyAttempt = authorizeWorkflowAction({
    principal: makeOwner(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.OWNER_POLICY_RATIFY,
    actionName: 'owner_policy_ratify',
    isStateMutating: true,
    ownerRatificationClaim: true,
  });
  assert.equal(ratifyAttempt.allowed, false);
  assert.equal(ratifyAttempt.code, 'OWNER_ROLE_REQUIRED');
});

test('P6.18-09: rejects requester self-approval (SoD violation)', () => {
  const selfApproval = makeValidApproval({
    requestingActorId: 'actor-owner-1',
    approvingActorId: 'actor-owner-1',
    partyApprovalEvidence: makePartyEvidence({
      submitterActorId: 'actor-owner-1',
      approverActorId: 'actor-owner-1',
    }),
  });
  assert.equal(selfApproval.sodResult, 'failed_self_approval');
  const res = evaluateAndVerifyApproval({
    record: selfApproval,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-1001',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-owner-1',
    evaluatedAtIso: NOW_ISO,
    consumedApprovalIds: new Set(),
  });
  assert.equal(res.valid, false);
  assert.equal(res.code, 'SOD_SELF_APPROVAL_FORBIDDEN');
});

test('P6.18-10: rejects wrong approval subjectType or subjectId', () => {
  const approval = makeValidApproval();
  const wrongSubject = evaluateAndVerifyApproval({
    record: approval,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'price_override',
    expectedSubjectId: 'order-1001',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-manager-1',
    evaluatedAtIso: NOW_ISO,
    consumedApprovalIds: new Set(),
  });
  assert.equal(wrongSubject.valid, false);
  assert.equal(wrongSubject.code, 'APPROVAL_SUBJECT_MISMATCH');

  const wrongId = evaluateAndVerifyApproval({
    record: approval,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-9999',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-manager-1',
    evaluatedAtIso: NOW_ISO,
    consumedApprovalIds: new Set(),
  });
  assert.equal(wrongId.valid, false);
  assert.equal(wrongId.code, 'APPROVAL_SUBJECT_MISMATCH');
});

test('P6.18-11: rejects approval from wrong tenant', () => {
  const approval = makeValidApproval({ tenantId: TENANT_B, partyApprovalEvidence: null });
  const res = evaluateAndVerifyApproval({
    record: approval,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-1001',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-manager-1',
    evaluatedAtIso: NOW_ISO,
    consumedApprovalIds: new Set(),
  });
  assert.equal(res.valid, false);
  assert.equal(res.code, 'APPROVAL_TENANT_MISMATCH');
});

test('P6.18-12: rejects expired approval', () => {
  const approval = makeValidApproval({ expiresAtIso: NOW_ISO });
  const res = evaluateAndVerifyApproval({
    record: approval,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-1001',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-manager-1',
    evaluatedAtIso: LATER_ISO,
    consumedApprovalIds: new Set(),
  });
  assert.equal(res.valid, false);
  assert.equal(res.code, 'APPROVAL_EXPIRED');
});

test('P6.18-13: rejects revoked approval', () => {
  const approval = makeValidApproval({ decisionStatus: 'revoked' });
  const res = evaluateAndVerifyApproval({
    record: approval,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-1001',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-manager-1',
    evaluatedAtIso: NOW_ISO,
    consumedApprovalIds: new Set(),
  });
  assert.equal(res.valid, false);
  assert.equal(res.code, 'APPROVAL_STATUS_NOT_APPROVED');
});

test('P6.18-14: rejects pending and rejected approvals', () => {
  for (const status of ['pending', 'rejected'] as const) {
    const approval = makeValidApproval({ decisionStatus: status });
    const res = evaluateAndVerifyApproval({
      record: approval,
      expectedTenantId: TENANT_A,
      expectedSubjectType: 'credit_limit_override',
      expectedSubjectId: 'order-1001',
      expectedAction: 'credit_override_apply',
      executingActorId: 'actor-manager-1',
      evaluatedAtIso: NOW_ISO,
      consumedApprovalIds: new Set(),
    });
    assert.equal(res.valid, false);
    assert.equal(res.code, 'APPROVAL_STATUS_NOT_APPROVED');
  }
});

test('P6.18-15: prevents approval replay via single-use consumed tracking', () => {
  const approval = makeValidApproval();
  const res = evaluateAndVerifyApproval({
    record: approval,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-1001',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-manager-1',
    evaluatedAtIso: NOW_ISO,
    consumedApprovalIds: new Set([approval.approvalId]),
  });
  assert.equal(res.valid, false);
  assert.equal(res.code, 'APPROVAL_ALREADY_CONSUMED');
});

test('P6.18-16: detects approval evidence tampering via integrity digest', () => {
  const approval = makeValidApproval();
  assert.equal(verifyWorkflowApprovalRecord(approval), true);
  const tampered = { ...approval, reason: 'Tampered reason text' };
  assert.equal(verifyWorkflowApprovalRecord(tampered), false);

  const res = evaluateAndVerifyApproval({
    record: tampered,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-1001',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-manager-1',
    evaluatedAtIso: NOW_ISO,
    consumedApprovalIds: new Set(),
  });
  assert.equal(res.valid, false);
  assert.equal(res.code, 'APPROVAL_EVIDENCE_TAMPERED');
});

test('P6.18-17: enforces exception closure guards including submission-never-closes rule', () => {
  const opened = createWorkflowExceptionRecord({
    tenantId: TENANT_A,
    exceptionId: 'exc-1001',
    affectedEntityType: 'sales_order',
    affectedEntityId: 'order-1001',
    reasonCode: 'CREDIT_LIMIT_EXCEEDED',
    severity: 'high',
    openedByActorId: 'actor-salesman-1',
    requiredAction: 'owner_review',
    sourceEvidenceRefs: ['snap-credit-1'],
    openedAtIso: NOW_ISO,
  });
  assert.equal(verifyWorkflowExceptionRecord(opened), true);

  // Move to under_review by manager
  const reviewing = transitionWorkflowException({
    exception: opened,
    targetStatus: 'under_review',
    principal: makeManager(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    transitionedAtIso: NOW_ISO,
  });
  assert.equal(reviewing.ok, true);
  if (!reviewing.ok) return;

  // Salesman cannot resolve
  const salesmanClose = transitionWorkflowException({
    exception: reviewing.exception,
    targetStatus: 'resolved',
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    transitionedAtIso: LATER_ISO,
    resolutionEvidenceRefs: ['ev-res-1'],
    resolutionNote: 'Attempted unauthorized close',
  });
  assert.equal(salesmanClose.ok, false);
  assert.equal(salesmanClose.code, 'EXCEPTION_UNAUTHORIZED_ACTION');

  // Auto-close merely because a request was submitted is blocked
  const submissionOnly = transitionWorkflowException({
    exception: reviewing.exception,
    targetStatus: 'resolved',
    principal: makeManager(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    transitionedAtIso: LATER_ISO,
    resolutionEvidenceRefs: ['ev-res-1'],
    resolutionNote: 'Request submitted',
    triggeredByRequestSubmissionOnly: true,
  });
  assert.equal(submissionOnly.ok, false);
  assert.equal(submissionOnly.code, 'REQUEST_SUBMISSION_CANNOT_CLOSE_EXCEPTION');

  // Missing evidence blocked
  const missingEvidence = transitionWorkflowException({
    exception: reviewing.exception,
    targetStatus: 'resolved',
    principal: makeManager(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    transitionedAtIso: LATER_ISO,
    resolutionEvidenceRefs: [],
    resolutionNote: 'No evidence attached',
  });
  assert.equal(missingEvidence.ok, false);
  assert.equal(missingEvidence.code, 'EXCEPTION_MISSING_EVIDENCE');

  // Valid closure succeeds
  const resolved = transitionWorkflowException({
    exception: reviewing.exception,
    targetStatus: 'resolved',
    principal: makeManager(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    transitionedAtIso: LATER_ISO,
    resolutionEvidenceRefs: ['ev-res-1'],
    resolutionNote: 'Verified owner approval evidence and settled exception.',
  });
  assert.equal(resolved.ok, true);
  if (resolved.ok) {
    assert.equal(resolved.exception.status, 'resolved');
    assert.equal(resolved.isAuditPersisted, false);
  }
});

test('P6.18-18: blocks unauthorized exception reassignment and escalation', () => {
  const opened = createWorkflowExceptionRecord({
    tenantId: TENANT_A,
    exceptionId: 'exc-1002',
    affectedEntityType: 'sales_order',
    affectedEntityId: 'order-1002',
    reasonCode: 'PRICE_DISPUTE',
    severity: 'medium',
    openedByActorId: 'actor-salesman-1',
    requiredAction: 'manager_review',
    sourceEvidenceRefs: ['ev-price-1'],
    openedAtIso: NOW_ISO,
  });

  const assignAttempt = transitionWorkflowException({
    exception: opened,
    targetStatus: 'assigned',
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    transitionedAtIso: NOW_ISO,
    assignedActorId: 'actor-manager-1',
  });
  assert.equal(assignAttempt.ok, false);
  assert.equal(assignAttempt.code, 'EXCEPTION_UNAUTHORIZED_ACTION');

  const escalateAttempt = transitionWorkflowException({
    exception: opened,
    targetStatus: 'escalated',
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    transitionedAtIso: NOW_ISO,
  });
  assert.equal(escalateAttempt.ok, false);
  assert.equal(escalateAttempt.code, 'EXCEPTION_UNAUTHORIZED_ACTION');
});

test('P6.18-19: blocks AI-originated authorization and approval (NO_AI)', () => {
  const aiPrincipal = makeOwner({ actorId: 'ai-agent-1', actorKind: ActorKind.AiAgent });
  const auth = authorizeWorkflowAction({
    principal: aiPrincipal,
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
  });
  assert.equal(auth.allowed, false);
  assert.equal(auth.code, 'AI_ACTOR_FORBIDDEN');

  const aiApproval = makeValidApproval({ approvingActorKind: ActorKind.AiAgent });
  const approvalRes = evaluateAndVerifyApproval({
    record: aiApproval,
    expectedTenantId: TENANT_A,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-1001',
    expectedAction: 'credit_override_apply',
    executingActorId: 'actor-owner-1',
    evaluatedAtIso: NOW_ISO,
    consumedApprovalIds: new Set(),
  });
  assert.equal(approvalRes.valid, false);
  assert.equal(approvalRes.code, 'AI_ACTOR_FORBIDDEN');
});

test('P6.18-20: fails closed on missing/unverified auth or unavailable persistence', async () => {
  const unverifiedAuth = authorizeWorkflowAction({
    principal: makeOwner(),
    tenantContext: makeTenantCtx(TENANT_A, 'header_unverified'),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
  });
  assert.equal(unverifiedAuth.allowed, false);
  assert.equal(unverifiedAuth.code, 'UNVERIFIED_TENANT_CONTEXT');

  const nullAuth = authorizeWorkflowAction({
    principal: null,
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
  });
  assert.equal(nullAuth.allowed, false);
  assert.equal(nullAuth.code, 'UNAUTHENTICATED');

  const blockedCoord = new SalesmanWorkflowCoordinator(createBlockedPostgresUnitOfWork());
  const res = await blockedCoord.executeApprovedAction({
    principal: makeOwner(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    idempotencyKey: 'idem-blocked-1',
    correlationId: 'corr-blocked-1',
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
    actionName: 'credit_override_apply',
    approval: makeValidApproval(),
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: 'order-1001',
    evaluatedAtIso: NOW_ISO,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'PERSISTENCE_UNAVAILABLE');
  assert.equal(res.realPostgresVerified, false);
  assert.equal(res.isProductionReady, false);
});

test('P6.18-21: handles concurrent approval consumption attempts deterministically (exactly 1 wins)', async () => {
  const { uow, approvalPort } = createInMemoryTestHarness();
  const coordinator = new SalesmanWorkflowCoordinator(uow, approvalPort);
  const approval = makeValidApproval();

  const [r1, r2] = await Promise.all([
    coordinator.executeApprovedAction({
      principal: makeOwner(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      idempotencyKey: 'idem-conc-1',
      correlationId: 'corr-conc-1',
      requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
      actionName: 'credit_override_apply',
      approval,
      expectedSubjectType: 'credit_limit_override',
      expectedSubjectId: 'order-1001',
      evaluatedAtIso: NOW_ISO,
    }),
    coordinator.executeApprovedAction({
      principal: makeOwner(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      idempotencyKey: 'idem-conc-2',
      correlationId: 'corr-conc-2',
      requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
      actionName: 'credit_override_apply',
      approval,
      expectedSubjectType: 'credit_limit_override',
      expectedSubjectId: 'order-1001',
      evaluatedAtIso: NOW_ISO,
    }),
  ]);

  const wins = [r1, r2].filter((r) => r.ok);
  const losses = [r1, r2].filter((r) => !r.ok);
  assert.equal(wins.length, 1);
  assert.equal(losses.length, 1);
  assert.equal(wins[0].code, 'EXECUTION_ELIGIBLE_NOT_POSTED');
  assert.equal(wins[0].mutationsPerformed, false);
  assert.equal(wins[0].directFinancialMutation, false);
  assert.equal(wins[0].directInventoryMutation, false);
  assert.equal(wins[0].realPostgresVerified, false);
  assert.equal(losses[0].code, 'APPROVAL_ALREADY_CONSUMED');
  assert.deepEqual(
    wins[0].orderedLocks.map((l) => l.scope),
    ['idempotency', 'approval', 'sales_order'],
  );
});

test('P6.18-22: blocks direct financial/inventory mutations and passes static purity hygiene scan', () => {
  for (const actionName of [
    'direct_stock_adjust',
    'direct_stock_deduct',
    'direct_invoice_issue',
    'direct_tax_mutate',
    'direct_credit_ledger_write',
    'direct_payment_post',
    'direct_payment_reverse',
  ]) {
    const res = authorizeWorkflowAction({
      principal: makeOwner(),
      tenantContext: makeTenantCtx(),
      targetTenantId: TENANT_A,
      requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
      actionName,
      isStateMutating: true,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.code, 'DIRECT_MUTATION_FORBIDDEN');
  }

  assert.equal(SALESMAN_WORKFLOW_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(SALESMAN_WORKFLOW_NON_CLAIMS.isProductionReady, false);

  const source = readFileSync('server/sales/salesmanWorkflow.ts', 'utf8');
  const banned = [
    'process.env',
    'localStorage',
    'sessionStorage',
    'eval(',
    'new Function',
    'Date.now',
    'new Date',
    'Math.random',
    'localeCompare',
  ];
  for (const token of banned) {
    assert.equal(source.includes(token), false, `Found banned runtime token: ${token}`);
  }
});
