import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import type { AuditSinkPort, WarehouseAuditEvent } from '../src/shared/warehouseReliabilityContracts.ts';
import {
  WAREHOUSE_WORKFORCE_NON_CLAIMS,
  WAREHOUSE_WORKFORCE_PERMISSIONS,
  WorkforceGovernanceErrorCode,
  type ApprovalAuthorityPort,
  type ApprovalEvaluationRequest,
  type TaskApprovalDecisionRecord,
  type TaskAssignmentRequest,
  type WorkerDirectoryProfile,
  type WorkforceAuthorizationPort,
  type WorkforceIdentityPort,
} from '../src/shared/warehouseWorkforceGovernanceContracts.ts';
import {
  WarehouseTaskKind,
  WarehouseTaskStatus,
  asWarehouseTaskId,
} from '../src/shared/warehouseWorkflowContracts.ts';
import {
  UnavailableApprovalAuthorityAdapter,
  UnavailableWorkforceAuthorizationAdapter,
  UnavailableWorkforceIdentityAdapter,
  evaluateApprovalDecisionGovernance,
  evaluateTaskAssignmentGovernance,
  evaluateWorkerWorkload,
  inspectWorkforceGovernanceReadiness,
} from '../server/warehouse/workforceAccessGovernance.ts';

const TENANT_A: TenantId = 'tenant-a';
const TENANT_B: TenantId = 'tenant-b';
const WH_A = asWarehouseId('wh-alpha');
const WH_B = asWarehouseId('wh-beta');
const TASK_1 = asWarehouseTaskId('task-wfg-001');
const TASK_2 = asWarehouseTaskId('task-wfg-002');
const ACTOR_LEAD: ActorId = 'actor-lead-1';
const ACTOR_SUPERVISOR: ActorId = 'actor-sup-1';
const ACTOR_WORKER: ActorId = 'actor-worker-1';
const ACTOR_WORKER_2: ActorId = 'actor-worker-2';
const ACTOR_AI: ActorId = 'actor-ai-1';
const EVAL_TIME = '2026-12-27T12:00:00Z';

function makeTc(
  tenantId: TenantId = TENANT_A,
  source: TenantContext['source'] = 'auth_token',
): TenantContext {
  return { tenantId, source, isolationMode: 'strict_row_scoped' };
}

function makePrincipal(
  actorId: ActorId = ACTOR_LEAD,
  permissions: AuthPrincipal['permissions'] = [
    WAREHOUSE_WORKFORCE_PERMISSIONS.ASSIGN,
    WAREHOUSE_WORKFORCE_PERMISSIONS.REASSIGN,
    WAREHOUSE_WORKFORCE_PERMISSIONS.SUPERVISE_APPROVE,
  ],
  actorKind: ActorKind = ActorKind.HumanUser,
  tenantId: TenantId = TENANT_A,
): AuthPrincipal {
  return { tenantId, actorId, actorKind, roleIds: ['wh-lead'], permissions };
}

function makeGrant(
  allowedWarehouseIds = [WH_A],
  tenantId: TenantId = TENANT_A,
): WarehouseAccessGrant {
  return {
    tenantId,
    status: 'explicit_allowlist',
    source: 'server_verified_allowlist',
    allowedWarehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makeWorkerProfile(
  overrides?: Partial<WorkerDirectoryProfile>,
): WorkerDirectoryProfile {
  return {
    workerId: ACTOR_WORKER,
    tenantId: TENANT_A,
    actorKind: ActorKind.HumanUser,
    status: 'active',
    authorizedWarehouseIds: [WH_A],
    eligibleTaskKinds: [WarehouseTaskKind.Pick, WarehouseTaskKind.Putaway],
    roleIds: ['wh-operator'],
    isLiveHrBacked: false,
    ...overrides,
  };
}

class FakeIdentityPort implements WorkforceIdentityPort {
  public readonly adapterKind = 'test_fake_identity_port';
  public readonly available = true;
  public readonly liveDirectoryVerified = false as const;
  private readonly profiles: Map<string, WorkerDirectoryProfile>;

  constructor(profiles: WorkerDirectoryProfile[]) {
    this.profiles = new Map(profiles.map((p) => [`${p.tenantId}:${p.workerId}`, p]));
  }

  public async getWorkerProfile(tenantId: TenantId, workerId: ActorId) {
    const profile = this.profiles.get(`${tenantId}:${workerId}`);
    if (!profile) return { status: 'not_found' as const };
    return { status: 'found' as const, profile };
  }
}

class FakeAuthPort implements WorkforceAuthorizationPort {
  public readonly adapterKind = 'test_fake_auth_port';
  public readonly available = true;
  public readonly liveAuthVerified = false as const;
  constructor(private readonly revokedReason: string | null = null) {}

  public async verifyExecutionAuthorization() {
    if (this.revokedReason !== null) {
      return { status: 'revoked' as const, reason: this.revokedReason };
    }
    return { status: 'allowed' as const };
  }
}

class FakeApprovalPort implements ApprovalAuthorityPort {
  public readonly adapterKind = 'test_fake_approval_port';
  public readonly available = true;
  public readonly durable = false as const;
  private readonly records: Map<string, TaskApprovalDecisionRecord>;

  constructor(records: TaskApprovalDecisionRecord[]) {
    this.records = new Map(records.map((r) => [`${r.tenantId}:${r.approvalRequestId}`, r]));
  }

  public async lookupDecision(tenantId: TenantId, approvalRequestId: string) {
    const record = this.records.get(`${tenantId}:${approvalRequestId}`);
    if (!record) return { status: 'not_found' as const };
    return { status: 'found' as const, record };
  }
}

class NonDurableAuditSink implements AuditSinkPort {
  public readonly adapterKind = 'test_non_durable_sink';
  public readonly durable = false;
  public readonly realPostgresVerified = false as const;
  public readonly events: WarehouseAuditEvent[] = [];

  public async append(event: WarehouseAuditEvent) {
    this.events.push(event);
    return { ok: true as const, durablyRecorded: false as const };
  }
}

function makeApprovalRecord(
  overrides?: Partial<TaskApprovalDecisionRecord>,
): TaskApprovalDecisionRecord {
  return {
    approvalRequestId: 'apr-001',
    tenantId: TENANT_A,
    warehouseId: WH_A,
    taskId: TASK_1,
    requiredRoleId: 'wh-supervisor',
    requestedByActorId: ACTOR_LEAD,
    decidedByActorId: ACTOR_SUPERVISOR,
    decidedByActorKind: ActorKind.HumanUser,
    decidedByRoleIds: ['wh-supervisor'],
    status: 'approved',
    decisionReason: 'Approved shift reassignment due to surge',
    decidedAtUtc: '2026-12-27T11:50:00Z',
    expiresAtUtc: '2026-12-27T14:00:00Z',
    implicitApprovalAttempted: false,
    sodOperation: null,
    ...overrides,
  };
}

function makeAssignReq(overrides?: Partial<TaskAssignmentRequest>): TaskAssignmentRequest {
  return {
    operationType: 'assign',
    operationId: 'op-wfg-001',
    correlationId: 'corr-wfg-001',
    tenantContext: makeTc(),
    principal: makePrincipal(),
    targetTenantId: TENANT_A,
    warehouseAccessGrant: makeGrant(),
    task: {
      taskId: TASK_1,
      tenantId: TENANT_A,
      warehouseId: WH_A,
      taskKind: WarehouseTaskKind.Pick,
      status: WarehouseTaskStatus.Open,
      currentAssigneeId: null,
      version: 3,
    },
    expectedTaskVersion: 3,
    targetWorkerId: ACTOR_WORKER,
    reason: null,
    requiredSupervisorApproval: false,
    expectedSupervisorRoleId: null,
    approvalRequestId: null,
    capacityPolicy: { maxActiveTasks: 5, mode: 'reject' },
    workloadSnapshot: { availability: 'available', sourceId: 'wl-src-1', records: [] },
    occurredAtUtc: EVAL_TIME,
    auditEventId: 'aud-wfg-001',
    idempotencyKey: 'idem-wfg-001',
    ...overrides,
  };
}

function makeApprovalReq(
  overrides?: Partial<ApprovalEvaluationRequest>,
): ApprovalEvaluationRequest {
  return {
    tenantContext: makeTc(),
    principal: makePrincipal(ACTOR_SUPERVISOR),
    targetTenantId: TENANT_A,
    warehouseAccessGrant: makeGrant(),
    warehouseId: WH_A,
    approvalRequestId: 'apr-001',
    evaluationTimeUtc: EVAL_TIME,
    expectedRoleId: 'wh-supervisor',
    requiresIndependentSod: true,
    allowImplicitOnTimeoutOrReplay: false,
    isOfflineReplay: false,
    auditEventId: 'aud-apr-001',
    correlationId: 'corr-apr-001',
    ...overrides,
  };
}

function makeHealthyDeps(extraProfiles: WorkerDirectoryProfile[] = []) {
  return {
    identityPort: new FakeIdentityPort([makeWorkerProfile(), ...extraProfiles]),
    authPort: new FakeAuthPort(),
    approvalPort: new FakeApprovalPort([makeApprovalRecord()]),
    auditSink: new NonDurableAuditSink(),
  };
}

describe('P7.18 — Task Assignment, Workforce & Operational Access Governance', () => {
  it('1. approves valid task assignment with sanitized non-durable audit event and zero authority mutations', async () => {
    const deps = makeHealthyDeps();
    const res = await evaluateTaskAssignmentGovernance(makeAssignReq(), deps);
    assert.equal(res.allowed, true);
    assert.equal(res.code, null);
    assert.equal(res.previousAssigneeId, null);
    assert.equal(res.nextAssigneeId, ACTOR_WORKER);
    assert.equal(res.nextTaskVersion, 4);
    assert.equal(res.stockMutated, false);
    assert.equal(res.reservationMutated, false);
    assert.equal(res.demandMutated, false);
    assert.equal(res.financialMutated, false);
    assert.equal(res.warehousePostingEnabled, false);
    assert.equal(res.auditEvent?.durablyRecorded, false);
    assert.equal(res.auditDurablyRecorded, false);
    assert.equal(res.auditEvent?.secretRedactionApplied, true);
    assert.equal(Object.isFrozen(res), true);
  });

  it('2. blocks cross-tenant and cross-warehouse assignment at query, task, and worker levels', async () => {
    const deps = makeHealthyDeps([
      makeWorkerProfile({ workerId: 'w-other-tenant' as ActorId, tenantId: TENANT_B }),
    ]);

    const crossTenantTarget = await evaluateTaskAssignmentGovernance(
      makeAssignReq({ targetTenantId: TENANT_B }),
      deps,
    );
    assert.equal(crossTenantTarget.allowed, false);
    assert.equal(crossTenantTarget.code, WorkforceGovernanceErrorCode.CrossTenantDenied);

    const crossTenantTask = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        task: { ...makeAssignReq().task, tenantId: TENANT_B },
      }),
      deps,
    );
    assert.equal(crossTenantTask.allowed, false);
    assert.equal(crossTenantTask.code, WorkforceGovernanceErrorCode.CrossTenantDenied);

    const crossWhTask = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        task: { ...makeAssignReq().task, warehouseId: WH_B },
      }),
      deps,
    );
    assert.equal(crossWhTask.allowed, false);
    assert.equal(crossWhTask.code, WorkforceGovernanceErrorCode.WarehouseAccessDenied);
  });

  it('3. rejects inactive, unauthorized, ineligible-kind, missing, and AI workers', async () => {
    const deps = makeHealthyDeps([
      makeWorkerProfile({ workerId: 'w-inactive' as ActorId, status: 'inactive' }),
      makeWorkerProfile({ workerId: 'w-wrong-wh' as ActorId, authorizedWarehouseIds: [WH_B] }),
      makeWorkerProfile({
        workerId: 'w-wrong-kind' as ActorId,
        eligibleTaskKinds: [WarehouseTaskKind.CycleCount],
      }),
      makeWorkerProfile({ workerId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    ]);

    assert.equal(
      (await evaluateTaskAssignmentGovernance(makeAssignReq({ targetWorkerId: 'w-inactive' }), deps)).code,
      WorkforceGovernanceErrorCode.WorkerInactive,
    );
    assert.equal(
      (await evaluateTaskAssignmentGovernance(makeAssignReq({ targetWorkerId: 'w-wrong-wh' }), deps)).code,
      WorkforceGovernanceErrorCode.WorkerUnauthorized,
    );
    assert.equal(
      (await evaluateTaskAssignmentGovernance(makeAssignReq({ targetWorkerId: 'w-wrong-kind' }), deps)).code,
      WorkforceGovernanceErrorCode.WorkerIneligibleTaskKind,
    );
    assert.equal(
      (await evaluateTaskAssignmentGovernance(makeAssignReq({ targetWorkerId: 'w-missing' }), deps)).code,
      WorkforceGovernanceErrorCode.WorkerNotFound,
    );
    assert.equal(
      (await evaluateTaskAssignmentGovernance(makeAssignReq({ targetWorkerId: ACTOR_AI }), deps)).code,
      WorkforceGovernanceErrorCode.AiGovernanceForbidden,
    );
    // AI caller rejected
    assert.equal(
      (
        await evaluateTaskAssignmentGovernance(
          makeAssignReq({
            principal: makePrincipal(ACTOR_AI, [WAREHOUSE_WORKFORCE_PERMISSIONS.ASSIGN], ActorKind.AiAgent),
          }),
          deps,
        )
      ).code,
      WorkforceGovernanceErrorCode.AiGovernanceForbidden,
    );
  });

  it('4. blocks duplicate assignment, missing reassignment reason, stale versions, and terminal tasks', async () => {
    const deps = makeHealthyDeps([makeWorkerProfile({ workerId: ACTOR_WORKER_2 })]);

    const dupAssign = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        task: { ...makeAssignReq().task, currentAssigneeId: ACTOR_WORKER_2, status: WarehouseTaskStatus.Assigned },
      }),
      deps,
    );
    assert.equal(dupAssign.code, WorkforceGovernanceErrorCode.DuplicateAssignment);

    const noReasonReassign = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        operationType: 'reassign',
        reason: null,
        task: { ...makeAssignReq().task, currentAssigneeId: ACTOR_WORKER_2, status: WarehouseTaskStatus.Assigned },
      }),
      deps,
    );
    assert.equal(noReasonReassign.code, WorkforceGovernanceErrorCode.ReassignmentReasonRequired);

    const sameWorkerReassign = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        operationType: 'reassign',
        reason: 'Load balancing',
        task: { ...makeAssignReq().task, currentAssigneeId: ACTOR_WORKER, status: WarehouseTaskStatus.Assigned },
      }),
      deps,
    );
    assert.equal(sameWorkerReassign.code, WorkforceGovernanceErrorCode.DuplicateAssignment);

    const staleVersion = await evaluateTaskAssignmentGovernance(
      makeAssignReq({ expectedTaskVersion: 2 }),
      deps,
    );
    assert.equal(staleVersion.code, WorkforceGovernanceErrorCode.VersionConflict);

    const terminalTask = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        task: { ...makeAssignReq().task, status: WarehouseTaskStatus.Completed },
      }),
      deps,
    );
    assert.equal(terminalTask.code, WorkforceGovernanceErrorCode.TaskIneligibleStatus);

    const validReassign = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        operationType: 'reassign',
        reason: 'Worker shift handover',
        task: { ...makeAssignReq().task, currentAssigneeId: ACTOR_WORKER_2, status: WarehouseTaskStatus.Assigned },
      }),
      deps,
    );
    assert.equal(validReassign.allowed, true);
    assert.equal(validReassign.previousAssigneeId, ACTOR_WORKER_2);
    assert.equal(validReassign.nextAssigneeId, ACTOR_WORKER);
  });

  it('5. blocks self-approval, SoD violations, supervisor escalation, expiry, rejection, and implicit approval', async () => {
    const authPort = new FakeAuthPort();

    const selfApprove = await evaluateApprovalDecisionGovernance(makeApprovalReq(), {
      authPort,
      approvalPort: new FakeApprovalPort([
        makeApprovalRecord({ decidedByActorId: ACTOR_LEAD }),
      ]),
    });
    assert.equal(selfApprove.code, WorkforceGovernanceErrorCode.SodSelfApprovalDenied);

    const wrongRole = await evaluateApprovalDecisionGovernance(makeApprovalReq(), {
      authPort,
      approvalPort: new FakeApprovalPort([
        makeApprovalRecord({ decidedByRoleIds: ['wh-operator'] }),
      ]),
    });
    assert.equal(wrongRole.code, WorkforceGovernanceErrorCode.SupervisorEscalationDenied);

    const expired = await evaluateApprovalDecisionGovernance(makeApprovalReq(), {
      authPort,
      approvalPort: new FakeApprovalPort([
        makeApprovalRecord({ expiresAtUtc: '2026-12-27T11:59:59Z' }),
      ]),
    });
    assert.equal(expired.code, WorkforceGovernanceErrorCode.ApprovalExpired);

    const rejected = await evaluateApprovalDecisionGovernance(makeApprovalReq(), {
      authPort,
      approvalPort: new FakeApprovalPort([makeApprovalRecord({ status: 'rejected' })]),
    });
    assert.equal(rejected.code, WorkforceGovernanceErrorCode.ApprovalRejected);

    const pending = await evaluateApprovalDecisionGovernance(makeApprovalReq(), {
      authPort,
      approvalPort: new FakeApprovalPort([makeApprovalRecord({ status: 'pending' })]),
    });
    assert.equal(pending.code, WorkforceGovernanceErrorCode.ApprovalDecisionRequired);

    const implicitFlag = await evaluateApprovalDecisionGovernance(
      makeApprovalReq({ allowImplicitOnTimeoutOrReplay: true }),
      { authPort, approvalPort: new FakeApprovalPort([makeApprovalRecord()]) },
    );
    assert.equal(implicitFlag.code, WorkforceGovernanceErrorCode.ImplicitApprovalForbidden);
    assert.equal(implicitFlag.implicitApprovalBlocked, true);

    const offlineReplay = await evaluateApprovalDecisionGovernance(
      makeApprovalReq({ isOfflineReplay: true }),
      { authPort, approvalPort: new FakeApprovalPort([makeApprovalRecord()]) },
    );
    assert.equal(offlineReplay.code, WorkforceGovernanceErrorCode.ImplicitApprovalForbidden);

    const validApproval = await evaluateApprovalDecisionGovernance(makeApprovalReq(), {
      authPort,
      approvalPort: new FakeApprovalPort([makeApprovalRecord()]),
    });
    assert.equal(validApproval.approved, true);
    assert.equal(validApproval.auditDurablyRecorded, false);
  });

  it('6. revalidates authorization at execution time and catches permission revocation', async () => {
    const res = await evaluateTaskAssignmentGovernance(makeAssignReq(), {
      identityPort: new FakeIdentityPort([makeWorkerProfile()]),
      authPort: new FakeAuthPort('Permission revoked by admin'),
    });
    assert.equal(res.allowed, false);
    assert.equal(res.code, WorkforceGovernanceErrorCode.PermissionDenied);
  });

  it('7. fails closed when identity, authorization, or approval adapters are missing/unavailable', async () => {
    const noAuth = await evaluateTaskAssignmentGovernance(makeAssignReq(), {
      identityPort: new FakeIdentityPort([makeWorkerProfile()]),
      authPort: new UnavailableWorkforceAuthorizationAdapter(),
    });
    assert.equal(noAuth.code, WorkforceGovernanceErrorCode.AuthorizationAdapterUnavailable);

    const noIdentity = await evaluateTaskAssignmentGovernance(makeAssignReq(), {
      identityPort: new UnavailableWorkforceIdentityAdapter(),
      authPort: new FakeAuthPort(),
    });
    assert.equal(noIdentity.code, WorkforceGovernanceErrorCode.IdentityAdapterUnavailable);

    const noApproval = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        requiredSupervisorApproval: true,
        expectedSupervisorRoleId: 'wh-supervisor',
        approvalRequestId: 'apr-001',
      }),
      {
        identityPort: new FakeIdentityPort([makeWorkerProfile()]),
        authPort: new FakeAuthPort(),
        approvalPort: new UnavailableApprovalAuthorityAdapter(),
      },
    );
    assert.equal(noApproval.code, WorkforceGovernanceErrorCode.ApprovalAuthorityUnavailable);
  });

  it('8. handles missing workload data, capacity exceeded (reject vs flag), and duplicate workload counting', async () => {
    const deps = makeHealthyDeps();

    // Unavailable workload never coerced to 0; fails closed in reject mode with maxActiveTasks
    const unavailReject = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        workloadSnapshot: { availability: 'unavailable', sourceId: 'wl-1', records: null },
        capacityPolicy: { maxActiveTasks: 3, mode: 'reject' },
      }),
      deps,
    );
    assert.equal(unavailReject.code, WorkforceGovernanceErrorCode.WorkloadDataUnavailable);
    assert.equal(unavailReject.workloadAssessment?.counts, null);
    assert.equal(unavailReject.workloadAssessment?.status, 'unavailable');

    // Capacity exceeded in reject mode vs flag mode
    const activeEntries = [
      { taskId: TASK_2, tenantId: TENANT_A, warehouseId: WH_A, workerId: ACTOR_WORKER, status: WarehouseTaskStatus.InProgress },
      { taskId: asWarehouseTaskId('t-w-3'), tenantId: TENANT_A, warehouseId: WH_A, workerId: ACTOR_WORKER, status: WarehouseTaskStatus.Assigned },
    ];
    const capReject = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        workloadSnapshot: { availability: 'available', sourceId: 'wl-1', records: activeEntries },
        capacityPolicy: { maxActiveTasks: 2, mode: 'reject' },
      }),
      deps,
    );
    assert.equal(capReject.code, WorkforceGovernanceErrorCode.CapacityExceeded);

    const capFlag = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        workloadSnapshot: { availability: 'available', sourceId: 'wl-1', records: activeEntries },
        capacityPolicy: { maxActiveTasks: 2, mode: 'flag' },
      }),
      deps,
    );
    assert.equal(capFlag.allowed, true);
    assert.equal(capFlag.workloadAssessment?.capacityStatus, 'exceeded_flagged');
    assert.equal(capFlag.workloadAssessment?.counts?.assigned, 1);
    assert.equal(capFlag.workloadAssessment?.counts?.active, 2);
    assert.equal(capFlag.workloadAssessment?.projectedActiveCount, 3);

    // Duplicate workload record rejected
    const dupWl = evaluateWorkerWorkload(
      { availability: 'available', sourceId: 'wl-1', records: [activeEntries[0], activeEntries[0]] },
      TENANT_A,
      WH_A,
      ACTOR_WORKER,
      null,
      true,
    );
    assert.equal(dupWl.ok, false);
    if (!dupWl.ok) {
      assert.equal(dupWl.code, WorkforceGovernanceErrorCode.DuplicateWorkloadRecord);
    }
  });

  it('9. blocks sensitive secrets from audit metadata and never claims persisted audit without durable sink', async () => {
    const deps = makeHealthyDeps();
    const leaked = await evaluateTaskAssignmentGovernance(
      makeAssignReq({
        clientMetadata: { accessToken: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123def456' },
      }),
      deps,
    );
    assert.equal(leaked.allowed, false);
    assert.equal(leaked.code, WorkforceGovernanceErrorCode.AuditSanitizationBlocked);
    assert.equal(leaked.auditEvent, null);
    assert.equal(leaked.auditDurablyRecorded, false);
  });

  it('10. rejects stock/reservation/financial mutation bypasses and posting overrides, and reports honest readiness', async () => {
    const deps = makeHealthyDeps();
    assert.equal(
      (
        await evaluateTaskAssignmentGovernance(
          { ...makeAssignReq(), ...({ mutateStock: true } as Record<string, unknown>) },
          deps,
        )
      ).code,
      WorkforceGovernanceErrorCode.AuthorityBypassForbidden,
    );
    assert.equal(
      (
        await evaluateTaskAssignmentGovernance(
          { ...makeAssignReq(), ...({ issueRefund: true } as Record<string, unknown>) },
          deps,
        )
      ).code,
      WorkforceGovernanceErrorCode.AuthorityBypassForbidden,
    );
    assert.equal(
      (
        await evaluateTaskAssignmentGovernance(
          { ...makeAssignReq(), ...({ enableWarehousePosting: true } as Record<string, unknown>) },
          deps,
        )
      ).code,
      WorkforceGovernanceErrorCode.PostingDisabled,
    );
    assert.equal(
      (
        await evaluateTaskAssignmentGovernance(
          { ...makeAssignReq(), ...({ selfApprove: true } as Record<string, unknown>) },
          deps,
        )
      ).code,
      WorkforceGovernanceErrorCode.ForgedClientClaim,
    );

    const readiness = inspectWorkforceGovernanceReadiness();
    assert.equal(readiness.identityAdapterAvailable, false);
    assert.equal(readiness.identityDirectoryLiveVerified, false);
    assert.equal(readiness.authorizationAdapterAvailable, false);
    assert.equal(readiness.authorizationLiveVerified, false);
    assert.equal(readiness.approvalAuthorityAvailable, false);
    assert.equal(readiness.approvalAuthorityDurable, false);
    assert.equal(readiness.auditSinkDurable, false);
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    assert.equal(
      readiness.nonClaims.soleStockAuthority,
      WAREHOUSE_WORKFORCE_NON_CLAIMS.soleStockAuthority,
    );
    assert.equal(Object.isFrozen(readiness), true);
  });

  it('passes static security & purity hygiene scan with zero forbidden tokens', () => {
    const files = [
      resolve(process.cwd(), 'src/shared/warehouseWorkforceGovernanceContracts.ts'),
      resolve(process.cwd(), 'server/warehouse/workforceAccessGovernance.ts'),
    ];
    const forbidden = [
      'process.env',
      'localStorage',
      'sessionStorage',
      'eval(',
      'new Function',
      'Date.now',
      'new Date',
      'Math.random',
      '.localeCompare',
      'parseFloat',
      '.toFixed',
    ];
    for (const filePath of files) {
      const content = readFileSync(filePath, 'utf8');
      const executableLines = content
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim();
          return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
        })
        .join('\n');
      for (const token of forbidden) {
        assert.equal(
          executableLines.includes(token),
          false,
          `Forbidden token "${token}" found in executable code of ${filePath}`,
        );
      }
    }
  });
});
