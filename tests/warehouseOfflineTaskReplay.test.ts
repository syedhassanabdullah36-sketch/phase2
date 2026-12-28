import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { SyncConflictPolicy, SyncOperationState } from '../src/shared/events.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import {
  OfflineReplayErrorCode,
  UNRESOLVED_OFFLINE_POLICY_DECISIONS,
  WAREHOUSE_OFFLINE_NON_CLAIMS,
  asOfflineOperationId,
  asOfflineQueueItemId,
  type OfflineOperationQueueItem,
  type OfflineQueuePersistencePort,
  type OfflineQueueTaskCursor,
  type OfflineTaskOperationKind,
} from '../src/shared/warehouseOfflineSyncContracts.ts';
import {
  WarehouseSodOperation,
  type DurableIdempotencyRecord,
  type IdempotencyPersistencePort,
} from '../src/shared/warehouseReliabilityContracts.ts';
import {
  WarehouseTaskKind,
  WarehouseTaskStatus,
  asWarehouseTaskId,
} from '../src/shared/warehouseWorkflowContracts.ts';
import {
  UnavailableOfflineQueueAdapter,
  evaluateOfflineOperationReplay,
  evaluateOfflineSyncTransition,
  inspectOfflineReplayReadiness,
} from '../server/warehouse/offlineTaskReplayGovernance.ts';
import {
  UnavailableDurableIdempotencyAdapter,
  computeCanonicalRequestFingerprintSha256,
} from '../server/warehouse/reliabilityFoundation.ts';

const TENANT_A: TenantId = 'tenant-a';
const TENANT_B: TenantId = 'tenant-b';
const WH_1 = asWarehouseId('wh-main');
const WH_2 = asWarehouseId('wh-east');
const TASK_1 = asWarehouseTaskId('task-wh-001');
const OP_1 = asOfflineOperationId('off-op-001');
const QITEM_1 = asOfflineQueueItemId('qi-001');
const ACTOR_OP: ActorId = 'actor-op-1';
const ACTOR_OTHER: ActorId = 'actor-op-2';
const ACTOR_AI: ActorId = 'actor-ai-1';

function makeTc(tenantId: TenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return { tenantId, source, isolationMode: 'strict_row_scoped' };
}

function makePrincipal(
  actorId: ActorId,
  permissions: AuthPrincipal['permissions'] = [WAREHOUSE_PERMISSIONS.UPDATE],
  actorKind: ActorKind = ActorKind.HumanUser,
  tenantId: TenantId = TENANT_A,
): AuthPrincipal {
  return { tenantId, actorId, actorKind, roleIds: ['wh-operator'], permissions };
}

function makeGrant(allowedWarehouseIds = [WH_1], tenantId: TenantId = TENANT_A): WarehouseAccessGrant {
  return {
    tenantId,
    status: 'explicit_allowlist',
    source: 'server_verified_allowlist',
    allowedWarehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function hashFor(item: Omit<OfflineOperationQueueItem, 'payloadHashSha256'>): string {
  const fp = computeCanonicalRequestFingerprintSha256(`warehouse.offline.${item.operationKind}`, {
    operationId: item.operationId,
    taskId: item.taskId,
    operationKind: item.operationKind,
    targetTaskStatus: item.targetTaskStatus,
    sequenceNumber: item.sequenceNumber,
    expectedTaskVersion: item.expectedTaskVersion,
    payload: item.payload,
  });
  assert.equal(fp.ok, true);
  return fp.ok ? fp.digestSha256 : '';
}

function makeItem(overrides?: Partial<OfflineOperationQueueItem>): OfflineOperationQueueItem {
  const base: Omit<OfflineOperationQueueItem, 'payloadHashSha256'> = {
    queueItemId: QITEM_1,
    operationId: OP_1,
    idempotencyKey: 'idem-off-001',
    taskId: TASK_1,
    taskKind: WarehouseTaskKind.Pick,
    operationKind: 'task_start',
    conflictPolicy: SyncConflictPolicy.ServerAuthoritativeReject,
    tenantId: TENANT_A,
    warehouseId: WH_1,
    capturedByActorId: ACTOR_OP,
    capturedAtUtc: '2026-12-27T05:50:00Z',
    sequenceNumber: 1,
    expectedTaskVersion: 2,
    targetTaskStatus: WarehouseTaskStatus.InProgress,
    payload: { startedMarker: 'scan-001' },
    attemptCount: 0,
    maxAttempts: 3,
    status: 'pending',
    priorSyncInterrupted: false,
    priorOutcomeAmbiguous: false,
    sodOperation: null,
    initiatorActorId: null,
    approvalRefId: null,
    ...overrides,
  };
  return {
    ...base,
    payloadHashSha256: overrides?.payloadHashSha256 ?? hashFor(base),
  };
}

class FakeDurableIdempotencyPort implements IdempotencyPersistencePort {
  public readonly adapterKind = 'test_double_idempotency';
  public readonly durable = true;
  public readonly crossProcessSafe = true;
  public readonly realPostgresVerified = false;
  public readonly records = new Map<string, DurableIdempotencyRecord>();
  public forceUnavailable = false;

  public async lookup(tenantId: string, operationType: string, idempotencyKey: string) {
    if (this.forceUnavailable) {
      return { status: 'unavailable' as const, reason: 'Simulated outage.' };
    }
    const rec = this.records.get(`${tenantId}::${operationType}::${idempotencyKey}`);
    return rec ? ({ status: 'found' as const, record: rec }) : ({ status: 'not_found' as const });
  }

  public seed(rec: DurableIdempotencyRecord) {
    this.records.set(`${rec.tenantId}::${rec.operationType}::${rec.idempotencyKey}`, rec);
  }
}

class FakeDurableQueuePort implements OfflineQueuePersistencePort {
  public readonly adapterKind = 'test_double_offline_queue';
  public readonly durable = true;
  public readonly crossProcessSafe = true;
  public readonly realLocalStorageVerified = false as const;
  public readonly cursors = new Map<string, OfflineQueueTaskCursor>();
  public readonly records = new Map<string, OfflineOperationQueueItem>();
  public forceUnavailable = false;

  public async loadTaskSequenceCursor(tenantId: TenantId, taskId: OfflineOperationQueueItem['taskId']) {
    if (this.forceUnavailable) return { status: 'unavailable' as const, reason: 'Queue unavailable.' };
    const cursor = this.cursors.get(`${tenantId}::${taskId}`);
    return cursor ? ({ status: 'found' as const, cursor }) : ({ status: 'not_found' as const });
  }

  public async loadOperationRecord(tenantId: TenantId, operationId: OfflineOperationQueueItem['operationId']) {
    if (this.forceUnavailable) return { status: 'unavailable' as const, reason: 'Queue unavailable.' };
    const record = this.records.get(`${tenantId}::${operationId}`);
    return record ? ({ status: 'found' as const, record }) : ({ status: 'not_found' as const });
  }
}

describe('P7.16 — Offline Warehouse Tasks, Durable Replay & Recovery', () => {
  it('enforces offline sync state machine transitions, terminal locks, and SyncOperationState mapping', () => {
    const t1 = evaluateOfflineSyncTransition({
      operationId: OP_1,
      from: 'pending',
      to: 'syncing',
      hasReconciliationEvidence: false,
      reason: 'Starting replay.',
    });
    assert.equal(t1.allowed, true);
    assert.equal(t1.mappedSyncOperationState, SyncOperationState.InFlight);

    // Cannot leave reconciliation_required without reconciliation evidence
    const blockedRecon = evaluateOfflineSyncTransition({
      operationId: OP_1,
      from: 'reconciliation_required',
      to: 'acknowledged',
      hasReconciliationEvidence: false,
      reason: 'Attempt blind ack.',
    });
    assert.equal(blockedRecon.allowed, false);
    assert.equal(blockedRecon.code, OfflineReplayErrorCode.ReconciliationRequired);

    // Terminal locks
    assert.equal(
      evaluateOfflineSyncTransition({
        operationId: OP_1,
        from: 'acknowledged',
        to: 'pending',
        hasReconciliationEvidence: true,
        reason: 'Re-open ack.',
      }).code,
      OfflineReplayErrorCode.TerminalStateLocked,
    );
    assert.equal(
      evaluateOfflineSyncTransition({
        operationId: OP_1,
        from: 'rejected',
        to: 'retryable',
        hasReconciliationEvidence: true,
        reason: 'Retry rejected.',
      }).code,
      OfflineReplayErrorCode.TerminalStateLocked,
    );
  });

  it('handles valid replay, duplicate replay safely, and same operationId with different payload', async () => {
    const idem = new FakeDurableIdempotencyPort();
    const queue = new FakeDurableQueuePort();
    const item = makeItem();

    // Valid fresh replay envelope (non-posting, non-authoritative)
    const ok = await evaluateOfflineOperationReplay(
      {
        item,
        tenantContext: makeTc(),
        principal: makePrincipal(ACTOR_OP),
        warehouseAccessGrant: makeGrant(),
        currentServerTaskStatus: WarehouseTaskStatus.Assigned,
        currentServerTaskVersion: 2,
        replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
      },
      idem,
      queue,
    );
    assert.equal(ok.allowed, true);
    assert.equal(ok.resultingStatus, 'acknowledged');
    assert.equal(ok.duplicateReplayedSafely, false);
    assert.equal(ok.sideEffectsApplied, false);
    assert.equal(ok.isAuthoritativeDecision, false);
    assert.equal(ok.postsToStockLedger, false);
    assert.equal(ok.mutatesReservations, false);
    assert.equal(ok.executesFinancialAction, false);
    assert.equal(ok.warehousePostingEnabled, false);

    // Duplicate completed replay via idempotency store -> safe zero-side-effect ack
    idem.seed({
      tenantId: TENANT_A,
      operationType: 'warehouse.offline.task_start',
      idempotencyKey: item.idempotencyKey,
      requestHashSha256: item.payloadHashSha256,
      status: 'completed',
      operationId: item.operationId,
      responseSummaryJson: null,
      createdAtUtc: '2026-12-27T05:51:00Z',
      updatedAtUtc: '2026-12-27T05:51:00Z',
      expiresAtUtc: '2026-12-28T05:51:00Z',
    });
    const dup = await evaluateOfflineOperationReplay(
      {
        item,
        tenantContext: makeTc(),
        principal: makePrincipal(ACTOR_OP),
        warehouseAccessGrant: makeGrant(),
        currentServerTaskStatus: WarehouseTaskStatus.InProgress,
        currentServerTaskVersion: 3,
        replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
      },
      idem,
      queue,
    );
    assert.equal(dup.allowed, true);
    assert.equal(dup.duplicateReplayedSafely, true);
    assert.equal(dup.sideEffectsApplied, false);
    assert.equal(dup.resultingStatus, 'acknowledged');

    // Same operationId with different payload -> conflicted
    const tamperedPayload = makeItem({
      idempotencyKey: 'idem-diff-key',
      payload: { startedMarker: 'tampered-999' },
    });
    queue.records.set(`${TENANT_A}::${OP_1}`, item);
    const conflict = await evaluateOfflineOperationReplay(
      {
        item: tamperedPayload,
        tenantContext: makeTc(),
        principal: makePrincipal(ACTOR_OP),
        warehouseAccessGrant: makeGrant(),
        currentServerTaskStatus: WarehouseTaskStatus.Assigned,
        currentServerTaskVersion: 2,
        replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
      },
      idem,
      queue,
    );
    assert.equal(conflict.allowed, false);
    assert.equal(conflict.code, OfflineReplayErrorCode.PayloadConflict);
    assert.equal(conflict.resultingStatus, 'conflicted');
  });

  it('detects stale task version, invalid task transition, terminal lock, and out-of-order sequences', async () => {
    const idem = new FakeDurableIdempotencyPort();
    const queue = new FakeDurableQueuePort();

    // Out-of-order gap (seq 3 when lastApplied is 0) -> retryable
    const gap = await evaluateOfflineOperationReplay(
      {
        item: makeItem({ sequenceNumber: 3 }),
        tenantContext: makeTc(),
        principal: makePrincipal(ACTOR_OP),
        warehouseAccessGrant: makeGrant(),
        currentServerTaskStatus: WarehouseTaskStatus.Assigned,
        currentServerTaskVersion: 2,
        replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
      },
      idem,
      queue,
    );
    assert.equal(gap.allowed, false);
    assert.equal(gap.code, OfflineReplayErrorCode.OutOfOrderOperation);
    assert.equal(gap.resultingStatus, 'retryable');

    // Out-of-order behind cursor (seq 1 when lastApplied is 2) -> conflicted
    queue.cursors.set(`${TENANT_A}::${TASK_1}`, {
      tenantId: TENANT_A,
      taskId: TASK_1,
      lastAppliedSequence: 2,
      lastAppliedOperationId: asOfflineOperationId('prev-op'),
      lastAppliedTaskVersion: 4,
    });
    const behind = await evaluateOfflineOperationReplay(
      {
        item: makeItem({ sequenceNumber: 1 }),
        tenantContext: makeTc(),
        principal: makePrincipal(ACTOR_OP),
        warehouseAccessGrant: makeGrant(),
        currentServerTaskStatus: WarehouseTaskStatus.Assigned,
        currentServerTaskVersion: 2,
        replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
      },
      idem,
      queue,
    );
    assert.equal(behind.allowed, false);
    assert.equal(behind.code, OfflineReplayErrorCode.OutOfOrderOperation);
    assert.equal(behind.resultingStatus, 'conflicted');

    // Stale task version
    queue.cursors.clear();
    const stale = await evaluateOfflineOperationReplay(
      {
        item: makeItem({ expectedTaskVersion: 2 }),
        tenantContext: makeTc(),
        principal: makePrincipal(ACTOR_OP),
        warehouseAccessGrant: makeGrant(),
        currentServerTaskStatus: WarehouseTaskStatus.Assigned,
        currentServerTaskVersion: 5,
        replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
      },
      idem,
      queue,
    );
    assert.equal(stale.allowed, false);
    assert.equal(stale.code, OfflineReplayErrorCode.StaleTaskVersion);
    assert.equal(stale.resultingStatus, 'conflicted');

    // Invalid transition (Open -> Completed is illegal)
    const badEdge = await evaluateOfflineOperationReplay(
      {
        item: makeItem({ operationKind: 'task_complete', targetTaskStatus: WarehouseTaskStatus.Completed }),
        tenantContext: makeTc(),
        principal: makePrincipal(ACTOR_OP),
        warehouseAccessGrant: makeGrant(),
        currentServerTaskStatus: WarehouseTaskStatus.Open,
        currentServerTaskVersion: 2,
        replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
      },
      idem,
      queue,
    );
    assert.equal(badEdge.allowed, false);
    assert.equal(badEdge.code, OfflineReplayErrorCode.InvalidTaskTransition);

    // Terminal task state locked
    const term = await evaluateOfflineOperationReplay(
      {
        item: makeItem(),
        tenantContext: makeTc(),
        principal: makePrincipal(ACTOR_OP),
        warehouseAccessGrant: makeGrant(),
        currentServerTaskStatus: WarehouseTaskStatus.Completed,
        currentServerTaskVersion: 2,
        replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
      },
      idem,
      queue,
    );
    assert.equal(term.allowed, false);
    assert.equal(term.code, OfflineReplayErrorCode.TerminalStateLocked);
  });

  it('rejects tenant/warehouse/actor mismatch, revoked permissions, AI actors, and SoD violations', async () => {
    const idem = new FakeDurableIdempotencyPort();
    const queue = new FakeDurableQueuePort();
    const base = {
      tenantContext: makeTc(),
      principal: makePrincipal(ACTOR_OP),
      warehouseAccessGrant: makeGrant(),
      currentServerTaskStatus: WarehouseTaskStatus.Assigned,
      currentServerTaskVersion: 2,
      replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
    };

    // Tenant mismatch
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, item: makeItem({ tenantId: TENANT_B }) }, idem, queue)).code,
      OfflineReplayErrorCode.TenantMismatch,
    );
    // Warehouse denied (revoked)
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, warehouseAccessGrant: makeGrant([WH_2]), item: makeItem() }, idem, queue)).code,
      OfflineReplayErrorCode.WarehouseAccessDenied,
    );
    // Actor mismatch
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, principal: makePrincipal(ACTOR_OTHER), item: makeItem() }, idem, queue)).code,
      OfflineReplayErrorCode.ActorMismatch,
    );
    // Permission revoked between capture and replay
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, principal: makePrincipal(ACTOR_OP, []), item: makeItem() }, idem, queue)).code,
      OfflineReplayErrorCode.PermissionDenied,
    );
    // AI actor permanently denied
    assert.equal(
      (
        await evaluateOfflineOperationReplay(
          {
            ...base,
            item: makeItem({ capturedByActorId: ACTOR_AI }),
            principal: makePrincipal(ACTOR_AI, [WAREHOUSE_PERMISSIONS.UPDATE], ActorKind.AiAgent),
          },
          idem,
          queue,
        )
      ).code,
      OfflineReplayErrorCode.AiMutationForbidden,
    );
    // SoD self-approval denied
    assert.equal(
      (
        await evaluateOfflineOperationReplay(
          {
            ...base,
            item: makeItem({
              sodOperation: WarehouseSodOperation.CycleCountAdjustment,
              initiatorActorId: ACTOR_OP,
              approvalRefId: 'appr-1',
            }),
          },
          idem,
          queue,
        )
      ).code,
      OfflineReplayErrorCode.SodViolation,
    );
  });

  it('handles interrupted sync, ambiguous commit, retry after reject/ack, missing adapters, and posting bypasses', async () => {
    const idem = new FakeDurableIdempotencyPort();
    const queue = new FakeDurableQueuePort();
    const base = {
      tenantContext: makeTc(),
      principal: makePrincipal(ACTOR_OP),
      warehouseAccessGrant: makeGrant(),
      currentServerTaskStatus: WarehouseTaskStatus.Assigned,
      currentServerTaskVersion: 2,
      replayAttemptedAtUtc: '2026-12-27T05:55:00Z',
    };

    // Interrupted sync never converts to success
    const interrupted = await evaluateOfflineOperationReplay(
      { ...base, item: makeItem({ priorSyncInterrupted: true }) },
      idem,
      queue,
    );
    assert.equal(interrupted.allowed, false);
    assert.equal(interrupted.code, OfflineReplayErrorCode.ReconciliationRequired);
    assert.equal(interrupted.resultingStatus, 'reconciliation_required');
    assert.equal(interrupted.convertedToSuccess, false);
    assert.equal(interrupted.autoRetryAllowed, false);

    // Ambiguous commit in idempotency store
    const ambItem = makeItem({ idempotencyKey: 'idem-amb' });
    idem.seed({
      tenantId: TENANT_A,
      operationType: 'warehouse.offline.task_start',
      idempotencyKey: 'idem-amb',
      requestHashSha256: ambItem.payloadHashSha256,
      status: 'commit_ambiguous',
      operationId: ambItem.operationId,
      responseSummaryJson: null,
      createdAtUtc: '2026-12-27T05:51:00Z',
      updatedAtUtc: '2026-12-27T05:51:00Z',
      expiresAtUtc: '2026-12-28T05:51:00Z',
    });
    const ambig = await evaluateOfflineOperationReplay({ ...base, item: ambItem }, idem, queue);
    assert.equal(ambig.allowed, false);
    assert.equal(ambig.code, OfflineReplayErrorCode.ReconciliationRequired);
    assert.equal(ambig.reconciliationRequired, true);
    assert.equal(ambig.convertedToSuccess, false);

    // Retry after rejection and after acknowledgement
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, item: makeItem({ status: 'rejected' }) }, idem, queue)).code,
      OfflineReplayErrorCode.RetryAfterRejection,
    );
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, item: makeItem({ status: 'acknowledged' }) }, idem, queue)).code,
      OfflineReplayErrorCode.RetryAfterAcknowledgement,
    );
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, item: makeItem({ attemptCount: 3, maxAttempts: 3 }) }, idem, queue)).code,
      OfflineReplayErrorCode.MaxAttemptsExceeded,
    );

    // Missing durable queue / idempotency adapters fail closed
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, item: makeItem() }, idem, new UnavailableOfflineQueueAdapter())).code,
      OfflineReplayErrorCode.PersistenceUnavailable,
    );
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, item: makeItem() }, new UnavailableDurableIdempotencyAdapter(), queue)).code,
      OfflineReplayErrorCode.PersistenceUnavailable,
    );

    // Unverifiable replay result (simulated outage)
    idem.forceUnavailable = true;
    assert.equal(
      (await evaluateOfflineOperationReplay({ ...base, item: makeItem() }, idem, queue)).code,
      OfflineReplayErrorCode.PersistenceUnavailable,
    );
    idem.forceUnavailable = false;

    // Attempt to bypass stock/financial posting restrictions
    assert.equal(
      (
        await evaluateOfflineOperationReplay(
          {
            ...base,
            item: makeItem({ operationKind: 'post_stock_movement' as OfflineTaskOperationKind }),
          },
          idem,
          queue,
        )
      ).code,
      OfflineReplayErrorCode.PostingBypassForbidden,
    );
    assert.equal(
      (
        await evaluateOfflineOperationReplay(
          {
            ...base,
            item: makeItem(),
            ...({ offlineAuthorized: true, enableWarehousePosting: true } as Record<string, unknown>),
          },
          idem,
          queue,
        )
      ).code,
      OfflineReplayErrorCode.ForgedOfflineClaim,
    );

    // Readiness snapshot honestly reports missing durability
    const readiness = inspectOfflineReplayReadiness();
    assert.equal(readiness.queueDurable, false);
    assert.equal(readiness.idempotencyDurable, false);
    assert.equal(readiness.nonClaims.durableLocalQueueImplemented, false);
    assert.equal(readiness.nonClaims.readyForLiveOfflineExecution, false);
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    assert.equal(readiness.nonClaims.soleStockAuthority, WAREHOUSE_OFFLINE_NON_CLAIMS.soleStockAuthority);
    assert.equal(readiness.unresolvedPolicies.length, UNRESOLVED_OFFLINE_POLICY_DECISIONS.length);
  });

  it('passes static security & purity hygiene scan with zero forbidden tokens', () => {
    const files = [
      resolve(process.cwd(), 'src/shared/warehouseOfflineSyncContracts.ts'),
      resolve(process.cwd(), 'server/warehouse/offlineTaskReplayGovernance.ts'),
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
