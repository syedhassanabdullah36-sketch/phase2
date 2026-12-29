import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SyncConflictPolicy, SyncOperationState } from '../src/shared/events.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  VAN_OFFLINE_LIFECYCLE_STATUSES,
  VAN_OFFLINE_STATUS_TO_SYNC_STATE,
  VAN_OFFLINE_SYNC_CONTRACT_VERSION,
  VAN_OFFLINE_SYNC_NON_CLAIMS,
  VAN_OFFLINE_TERMINAL_STATUSES,
  VanOfflineSyncErrorCode,
  asVanOfflineAckId,
  asVanOfflineBatchId,
  asVanOfflineCheckpointId,
  asVanOfflineConflictId,
  asVanOfflineDeviceId,
  asVanOfflineOperationId,
  asVanOfflineSessionId,
  type TransitionOfflineOperationRequest,
  type VanOfflineAuthorityAvailability,
  type VanOfflineCheckpointRecord,
  type VanOfflineConflictRecord,
  type VanOfflineOperationEnvelope,
  type VanOfflineServerAckRef,
} from '../src/shared/vanOfflineSyncContracts.ts';
import {
  assertOfflineSyncAuthorityAvailable,
  buildOfflineSyncBatchSummary,
  validateOfflineCheckpoint,
  validateOfflineDependencyGraphAndReplayOrder,
  validateOfflineOperation,
  validateOfflineOperationTransition,
  type VanOfflinePriorOperationRef,
} from '../src/shared/vanOfflineSyncValidators.ts';
import { asVanTripId } from '../src/shared/vanSalesContracts.ts';

const TENANT_A = 'tenant-alpha-01' as TenantId;
const TENANT_B = 'tenant-beta-02' as TenantId;
const DEVICE_1 = asVanOfflineDeviceId('dev-van-001');
const DEVICE_2 = asVanOfflineDeviceId('dev-van-002');
const SESSION_1 = asVanOfflineSessionId('sess-van-001');
const TRIP_1 = asVanTripId('trip-van-001');
const ACTOR_HUMAN = 'actor-driver-01' as ActorId;
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const T0 = '2026-12-28T08:00:00Z';
const T1 = '2026-12-28T08:15:00Z';
const T2 = '2026-12-28T09:00:00Z';
const T_EXP = '2026-12-28T20:00:00Z';

function makeAck(
  overrides: Partial<VanOfflineServerAckRef> = {},
): VanOfflineServerAckRef {
  return {
    ackId: asVanOfflineAckId('ack-001'),
    operationId: asVanOfflineOperationId('op-001'),
    tenantId: TENANT_A,
    payloadDigestSha256: DIGEST_A,
    serverSequenceRef: 1,
    serverAcknowledgedAtUtc: T1,
    serverRevalidated: true,
    isLocalQueueAck: false,
    ...overrides,
  };
}

function makeConflict(
  overrides: Partial<VanOfflineConflictRecord> = {},
): VanOfflineConflictRecord {
  return {
    conflictId: asVanOfflineConflictId('cnf-001'),
    operationId: asVanOfflineOperationId('op-001'),
    tenantId: TENANT_A,
    kind: 'conflicting_authoritative_state',
    conflictPolicy: SyncConflictPolicy.ManualReview,
    resolutionState: 'unresolved',
    autoResolved: false,
    detectedAtUtc: T1,
    detail: 'Server aggregate version diverged from offline base version.',
    conflictingOperationId: null,
    ...overrides,
  };
}

function makeOp(
  overrides: Partial<VanOfflineOperationEnvelope> = {},
): VanOfflineOperationEnvelope {
  return {
    contractVersion: VAN_OFFLINE_SYNC_CONTRACT_VERSION,
    operationId: asVanOfflineOperationId('op-001'),
    idempotencyKey: 'idem-op-001',
    tenantId: TENANT_A,
    deviceId: DEVICE_1,
    sessionId: SESSION_1,
    vanTripId: TRIP_1,
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    permissionRef: null,
    operationType: 'mobile_sale_declaration',
    payloadVersion: 1,
    payloadDigestSha256: DIGEST_A,
    clientSequenceNumber: 1,
    expectedAggregateVersion: 0,
    dependsOnOperationIds: [],
    clientCreatedAtUtc: T0,
    clientOrderIsAuthoritative: false,
    syncedAtUtc: null,
    expiresAtUtc: T_EXP,
    status: 'PENDING',
    retryCount: 0,
    maxRetries: 3,
    failureKind: 'none',
    supersedesOperationId: null,
    serverAckRef: null,
    conflictRefs: [],
    authorityNonClaims: VAN_OFFLINE_SYNC_NON_CLAIMS,
    ...overrides,
  };
}

function makeCheckpoint(
  overrides: Partial<VanOfflineCheckpointRecord> = {},
): VanOfflineCheckpointRecord {
  return {
    checkpointId: asVanOfflineCheckpointId('chk-001'),
    tenantId: TENANT_A,
    deviceId: DEVICE_1,
    sessionId: SESSION_1,
    lastAcknowledgedSequence: 1,
    acknowledgedOperationIds: [asVanOfflineOperationId('op-001')],
    unresolvedOperationIds: [],
    capturedAtUtc: T1,
    expiresAtUtc: T_EXP,
    isDurableCheckpoint: false,
    authorityNonClaims: VAN_OFFLINE_SYNC_NON_CLAIMS,
    ...overrides,
  };
}

function hasCode(
  result: { readonly ok: boolean; readonly findings: readonly { readonly code: string }[] },
  code: VanOfflineSyncErrorCode,
): boolean {
  return !result.ok && result.findings.some((f) => f.code === code);
}

test('valid operation creation, non-claims, and canonical status mappings pass', () => {
  const op = makeOp();
  const res = validateOfflineOperation(op, {
    expectedTenantId: TENANT_A,
    expectedDeviceId: DEVICE_1,
    expectedSessionId: SESSION_1,
    expectedVanTripId: TRIP_1,
    currentAsOfUtc: T1,
  });
  assert.equal(res.ok, true);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.isDurableStorageImplemented, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.providesExactlyOnceExecution, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.isLiveSynchronization, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.authorizesStockMovements, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.createsAuthoritativeSalesOrders, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.approvesCreditOrDiscounts, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.postsReceiptsOrExpenses, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.createsAuthoritativeReturns, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.approvesDeliveryConfirmations, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.enablesWarehousePosting, false);
  assert.equal(VAN_OFFLINE_SYNC_NON_CLAIMS.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');

  for (const status of VAN_OFFLINE_LIFECYCLE_STATUSES) {
    assert.ok(Object.values(SyncOperationState).includes(VAN_OFFLINE_STATUS_TO_SYNC_STATE[status]));
  }
});

test('authority availability fails closed when any adapter is unavailable or claims readiness', () => {
  const unavailable: VanOfflineAuthorityAvailability = {
    offlineQueueAdapter: 'unavailable',
    idempotencyStoreAdapter: 'unavailable',
    syncTransportAdapter: 'unavailable',
    serverAuthAdapter: 'unavailable',
    checkpointStoreAdapter: 'unavailable',
    auditSinkAdapter: 'unavailable',
    isOfflineSyncAuthorityReady: false,
    reason: 'No durable infrastructure in repository.',
  };
  const r1 = assertOfflineSyncAuthorityAvailable(unavailable);
  assert.equal(hasCode(r1, VanOfflineSyncErrorCode.AuthorityUnavailable), true);

  const forgedReady = {
    offlineQueueAdapter: 'available',
    idempotencyStoreAdapter: 'available',
    syncTransportAdapter: 'available',
    serverAuthAdapter: 'available',
    checkpointStoreAdapter: 'available',
    auditSinkAdapter: 'available',
    isOfflineSyncAuthorityReady: true,
    reason: null,
  };
  const r2 = assertOfflineSyncAuthorityAvailable(forgedReady);
  assert.equal(hasCode(r2, VanOfflineSyncErrorCode.NonClaimBoundaryBreach), true);
});

test('rejects duplicate replay, payload mutation, tenant/device substitution, and superseded replay', () => {
  const prior: VanOfflinePriorOperationRef = {
    operationId: 'op-001',
    idempotencyKey: 'idem-op-001',
    tenantId: TENANT_A,
    deviceId: DEVICE_1,
    payloadDigestSha256: DIGEST_A,
    status: 'PENDING',
  };
  const priorById = new Map([[prior.operationId, prior]]);
  const priorByKey = new Map([[prior.idempotencyKey, prior]]);

  const dup = validateOfflineOperation(makeOp(), {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: T1,
    priorOperationsById: priorById,
    priorOperationsByIdempotencyKey: priorByKey,
  });
  assert.equal(hasCode(dup, VanOfflineSyncErrorCode.DuplicateOperation), true);

  const mutated = validateOfflineOperation(makeOp({ payloadDigestSha256: DIGEST_B }), {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: T1,
    priorOperationsById: priorById,
  });
  assert.equal(hasCode(mutated, VanOfflineSyncErrorCode.PayloadMutationConflict), true);

  const tenantSub = validateOfflineOperation(makeOp({ tenantId: TENANT_B }), {
    expectedTenantId: TENANT_B,
    currentAsOfUtc: T1,
    priorOperationsById: priorById,
  });
  assert.equal(hasCode(tenantSub, VanOfflineSyncErrorCode.TenantMismatch), true);

  const deviceSub = validateOfflineOperation(makeOp({ deviceId: DEVICE_2 }), {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: T1,
    priorOperationsById: priorById,
  });
  assert.equal(hasCode(deviceSub, VanOfflineSyncErrorCode.DeviceMismatch), true);

  const supersededMap = new Map([['op-001', { ...prior, status: 'SUPERSEDED' as const }]]);
  const supRes = validateOfflineOperation(makeOp(), {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: T1,
    priorOperationsById: supersededMap,
  });
  assert.equal(hasCode(supRes, VanOfflineSyncErrorCode.SupersededReplayForbidden), true);
});

test('validates retry bounds, non-retryable failure locks, unknown commit outcome, and server ack integrity', () => {
  const overMax = validateOfflineOperation(makeOp({ retryCount: 4, maxRetries: 3 }), {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: T1,
  });
  assert.equal(hasCode(overMax, VanOfflineSyncErrorCode.InvalidRetryBounds), true);

  const capBreach = validateOfflineOperation(makeOp({ maxRetries: 15 }), {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: T1,
  });
  assert.equal(hasCode(capBreach, VanOfflineSyncErrorCode.InvalidRetryBounds), true);

  const nonRetryWait = validateOfflineOperation(
    makeOp({ status: 'RETRY_WAIT', failureKind: 'non_retryable_policy_rejection' }),
    { expectedTenantId: TENANT_A, currentAsOfUtc: T1 },
  );
  assert.equal(hasCode(nonRetryWait, VanOfflineSyncErrorCode.NonRetryableInRetryWait), true);

  const unknownWithAck = validateOfflineOperation(
    makeOp({ status: 'UNKNOWN_COMMIT_OUTCOME', serverAckRef: makeAck() }),
    { expectedTenantId: TENANT_A, currentAsOfUtc: T1 },
  );
  assert.equal(
    hasCode(unknownWithAck, VanOfflineSyncErrorCode.UnknownOutcomeTreatedAsSuccess),
    true,
  );

  const badAckLocal = validateOfflineOperation(
    makeOp({
      status: 'ACKNOWLEDGED_SERVER_REF',
      serverAckRef: makeAck({ isLocalQueueAck: true as unknown as false }),
    }),
    { expectedTenantId: TENANT_A, currentAsOfUtc: T1 },
  );
  assert.equal(
    hasCode(badAckLocal, VanOfflineSyncErrorCode.LocalAckAsServerAcceptance),
    true,
  );

  const badAckDigest = validateOfflineOperation(
    makeOp({
      status: 'ACKNOWLEDGED_SERVER_REF',
      serverAckRef: makeAck({ payloadDigestSha256: DIGEST_B }),
    }),
    { expectedTenantId: TENANT_A, currentAsOfUtc: T1 },
  );
  assert.equal(hasCode(badAckDigest, VanOfflineSyncErrorCode.PayloadMutationConflict), true);

  const badAckOp = validateOfflineOperation(
    makeOp({
      status: 'ACKNOWLEDGED_SERVER_REF',
      serverAckRef: makeAck({ operationId: asVanOfflineOperationId('op-999') }),
    }),
    { expectedTenantId: TENANT_A, currentAsOfUtc: T1 },
  );
  assert.equal(hasCode(badAckOp, VanOfflineSyncErrorCode.InvalidServerAck), true);
});

test('validates dependency chain, topological order, missing deps, cycles, cross-tenant deps, and out-of-order replay', () => {
  const op1 = makeOp({
    operationId: asVanOfflineOperationId('op-1'),
    clientSequenceNumber: 1,
    status: 'ACKNOWLEDGED_SERVER_REF',
    serverAckRef: makeAck({ operationId: asVanOfflineOperationId('op-1') }),
  });
  const op2 = makeOp({
    operationId: asVanOfflineOperationId('op-2'),
    clientSequenceNumber: 2,
    dependsOnOperationIds: [asVanOfflineOperationId('op-1')],
    status: 'ACKNOWLEDGED_SERVER_REF',
    serverAckRef: makeAck({ operationId: asVanOfflineOperationId('op-2'), serverSequenceRef: 2 }),
  });
  const op3 = makeOp({
    operationId: asVanOfflineOperationId('op-3'),
    clientSequenceNumber: 3,
    dependsOnOperationIds: [asVanOfflineOperationId('op-2')],
    status: 'PENDING',
  });

  const validGraph = validateOfflineDependencyGraphAndReplayOrder([op1, op2, op3], {
    expectedTenantId: TENANT_A,
    lastAcknowledgedSequence: 0,
    requireContiguousSequence: true,
  });
  assert.equal(validGraph.ok, true);
  if (validGraph.ok) {
    assert.deepEqual(validGraph.value.topologicalOrderIds, ['op-1', 'op-2', 'op-3']);
  }

  // Missing dependency
  const missingDep = validateOfflineDependencyGraphAndReplayOrder([op3], {
    expectedTenantId: TENANT_A,
  });
  assert.equal(hasCode(missingDep, VanOfflineSyncErrorCode.MissingDependency), true);

  // 2-node cycle
  const cycA = makeOp({
    operationId: asVanOfflineOperationId('cyc-a'),
    clientSequenceNumber: 1,
    dependsOnOperationIds: [asVanOfflineOperationId('cyc-b')],
  });
  const cycB = makeOp({
    operationId: asVanOfflineOperationId('cyc-b'),
    clientSequenceNumber: 2,
    dependsOnOperationIds: [asVanOfflineOperationId('cyc-a')],
  });
  assert.equal(
    hasCode(
      validateOfflineDependencyGraphAndReplayOrder([cycA, cycB], { expectedTenantId: TENANT_A }),
      VanOfflineSyncErrorCode.DependencyCycle,
    ),
    true,
  );

  // 3-node cycle
  const c1 = makeOp({
    operationId: asVanOfflineOperationId('c1'),
    clientSequenceNumber: 1,
    dependsOnOperationIds: [asVanOfflineOperationId('c3')],
  });
  const c2 = makeOp({
    operationId: asVanOfflineOperationId('c2'),
    clientSequenceNumber: 2,
    dependsOnOperationIds: [asVanOfflineOperationId('c1')],
  });
  const c3 = makeOp({
    operationId: asVanOfflineOperationId('c3'),
    clientSequenceNumber: 3,
    dependsOnOperationIds: [asVanOfflineOperationId('c2')],
  });
  assert.equal(
    hasCode(
      validateOfflineDependencyGraphAndReplayOrder([c1, c2, c3], { expectedTenantId: TENANT_A }),
      VanOfflineSyncErrorCode.DependencyCycle,
    ),
    true,
  );

  // Replay before dependency ack
  const unackedParent = makeOp({
    operationId: asVanOfflineOperationId('p1'),
    clientSequenceNumber: 1,
    status: 'PENDING',
  });
  const prematureChild = makeOp({
    operationId: asVanOfflineOperationId('p2'),
    clientSequenceNumber: 2,
    dependsOnOperationIds: [asVanOfflineOperationId('p1')],
    status: 'PROCESSING',
  });
  assert.equal(
    hasCode(
      validateOfflineDependencyGraphAndReplayOrder([unackedParent, prematureChild], {
        expectedTenantId: TENANT_A,
      }),
      VanOfflineSyncErrorCode.DependencyNotAcknowledged,
    ),
    true,
  );

  // Out-of-order replay & sequence gap
  assert.equal(
    hasCode(
      validateOfflineDependencyGraphAndReplayOrder([op2, op1], {
        expectedTenantId: TENANT_A,
      }),
      VanOfflineSyncErrorCode.OutOfOrderReplay,
    ),
    true,
  );
  assert.equal(
    hasCode(
      validateOfflineDependencyGraphAndReplayOrder([op1, op3], {
        expectedTenantId: TENANT_A,
        lastAcknowledgedSequence: 0,
        requireContiguousSequence: true,
      }),
      VanOfflineSyncErrorCode.OutOfOrderReplay,
    ),
    true,
  );

  // Cross-tenant dependency
  const crossOp = makeOp({
    operationId: asVanOfflineOperationId('x-1'),
    tenantId: TENANT_B,
    clientSequenceNumber: 1,
  });
  const dependentCross = makeOp({
    operationId: asVanOfflineOperationId('x-2'),
    tenantId: TENANT_A,
    clientSequenceNumber: 2,
    dependsOnOperationIds: [asVanOfflineOperationId('x-1')],
  });
  assert.equal(
    hasCode(
      validateOfflineDependencyGraphAndReplayOrder([crossOp, dependentCross], {
        expectedTenantId: TENANT_A,
      }),
      VanOfflineSyncErrorCode.CrossTenantDependency,
    ),
    true,
  );
});

test('enforces lifecycle transition guards, terminal locks, non-AI gating, and conflict non-auto-resolution', () => {
  const validReq: TransitionOfflineOperationRequest = {
    operationId: asVanOfflineOperationId('op-001'),
    tenantId: TENANT_A,
    fromStatus: 'PROCESSING',
    toStatus: 'ACKNOWLEDGED_SERVER_REF',
    expectedVersion: 1,
    currentVersion: 1,
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    actorRole: 'sync_operator',
    failureKind: 'none',
    hasValidServerAck: true,
    transitionAtUtc: T1,
    reason: 'Server revalidated operation envelope and issued authoritative ref.',
  };
  const okRes = validateOfflineOperationTransition(validReq, TENANT_A);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.value.nextVersion, 2);
    assert.equal(okRes.value.isTerminalTarget, true);
  }

  for (const term of VAN_OFFLINE_TERMINAL_STATUSES) {
    const r = validateOfflineOperationTransition(
      { ...validReq, fromStatus: term, toStatus: 'PENDING' },
      TENANT_A,
    );
    assert.equal(hasCode(r, VanOfflineSyncErrorCode.TerminalStateLocked), true);
  }

  const aiAttempt = validateOfflineOperationTransition(
    { ...validReq, actorKind: ActorKind.AiAgent },
    TENANT_A,
  );
  assert.equal(hasCode(aiAttempt, VanOfflineSyncErrorCode.AiActorForbidden), true);

  const badRole = validateOfflineOperationTransition(
    { ...validReq, actorRole: 'driver' },
    TENANT_A,
  );
  assert.equal(hasCode(badRole, VanOfflineSyncErrorCode.UnauthorizedTransitionRole), true);

  const staleVer = validateOfflineOperationTransition(
    { ...validReq, expectedVersion: 1, currentVersion: 2 },
    TENANT_A,
  );
  assert.equal(hasCode(staleVer, VanOfflineSyncErrorCode.StaleVersion), true);

  const conflictAuto = validateOfflineOperation(
    makeOp({
      status: 'CONFLICT_OPEN',
      conflictRefs: [makeConflict({ autoResolved: true as unknown as false })],
    }),
    { expectedTenantId: TENANT_A, currentAsOfUtc: T1 },
  );
  assert.equal(
    hasCode(conflictAuto, VanOfflineSyncErrorCode.ConflictAutoResolutionForbidden),
    true,
  );
});

test('validates checkpoints and rejects expired, durable-claiming, or gap-skipping checkpoints', () => {
  const acked = makeOp({
    operationId: asVanOfflineOperationId('op-001'),
    clientSequenceNumber: 1,
    status: 'ACKNOWLEDGED_SERVER_REF',
    serverAckRef: makeAck(),
  });
  const pendingAt1 = makeOp({
    operationId: asVanOfflineOperationId('op-001'),
    clientSequenceNumber: 1,
    status: 'PENDING',
  });
  const unknownAt2 = makeOp({
    operationId: asVanOfflineOperationId('op-002'),
    clientSequenceNumber: 2,
    status: 'UNKNOWN_COMMIT_OUTCOME',
  });

  const okChk = validateOfflineCheckpoint(makeCheckpoint(), {
    expectedTenantId: TENANT_A,
    expectedDeviceId: DEVICE_1,
    expectedSessionId: SESSION_1,
    currentAsOfUtc: T2,
    knownOperations: [acked],
  });
  assert.equal(okChk.ok, true);

  const expiredChk = validateOfflineCheckpoint(
    makeCheckpoint({ expiresAtUtc: T1 }),
    {
      expectedTenantId: TENANT_A,
      expectedDeviceId: DEVICE_1,
      expectedSessionId: SESSION_1,
      currentAsOfUtc: T2,
      knownOperations: [acked],
    },
  );
  assert.equal(hasCode(expiredChk, VanOfflineSyncErrorCode.CheckpointExpired), true);

  const durableClaim = validateOfflineCheckpoint(
    makeCheckpoint({ isDurableCheckpoint: true as unknown as false }),
    {
      expectedTenantId: TENANT_A,
      expectedDeviceId: DEVICE_1,
      expectedSessionId: SESSION_1,
      currentAsOfUtc: T2,
      knownOperations: [acked],
    },
  );
  assert.equal(
    hasCode(durableClaim, VanOfflineSyncErrorCode.CheckpointDurableClaimForbidden),
    true,
  );

  const skipping = validateOfflineCheckpoint(
    makeCheckpoint({ lastAcknowledgedSequence: 2 }),
    {
      expectedTenantId: TENANT_A,
      expectedDeviceId: DEVICE_1,
      expectedSessionId: SESSION_1,
      currentAsOfUtc: T2,
      knownOperations: [pendingAt1, unknownAt2],
    },
  );
  assert.equal(hasCode(skipping, VanOfflineSyncErrorCode.CheckpointSkipsUnresolved), true);
});

test('builds deterministic non-mutating batch summaries and rejects cross-tenant mixing', () => {
  const ops: VanOfflineOperationEnvelope[] = [
    makeOp({
      operationId: asVanOfflineOperationId('op-1'),
      clientSequenceNumber: 1,
      status: 'ACKNOWLEDGED_SERVER_REF',
      serverAckRef: makeAck({ operationId: asVanOfflineOperationId('op-1') }),
    }),
    makeOp({
      operationId: asVanOfflineOperationId('op-2'),
      clientSequenceNumber: 2,
      status: 'CONFLICT_OPEN',
      conflictRefs: [makeConflict({ operationId: asVanOfflineOperationId('op-2') })],
    }),
    makeOp({
      operationId: asVanOfflineOperationId('op-3'),
      clientSequenceNumber: 3,
      status: 'UNKNOWN_COMMIT_OUTCOME',
    }),
  ];
  const snapshotBefore = ops.map((o) => `${o.operationId}:${o.status}`).join('|');

  const summaryRes = buildOfflineSyncBatchSummary(
    asVanOfflineBatchId('batch-001'),
    TENANT_A,
    ops,
  );
  assert.equal(summaryRes.ok, true);
  if (summaryRes.ok) {
    assert.equal(summaryRes.value.totalOperations, 3);
    assert.equal(summaryRes.value.acknowledgedRefCount, 1);
    assert.equal(summaryRes.value.openConflictCount, 1);
    assert.equal(summaryRes.value.unknownCommitCount, 1);
    assert.equal(summaryRes.value.unresolvedCount, 2);
    assert.equal(summaryRes.value.highestAcknowledgedSequence, 1);
    assert.equal(summaryRes.value.countsByConflictKind.conflicting_authoritative_state, 1);
    assert.equal(summaryRes.value.isDurableSync, false);
    assert.equal(summaryRes.value.isExactlyOnceGuaranteed, false);
    assert.equal(summaryRes.value.hasLiveSynchronization, false);
  }
  assert.equal(ops.map((o) => `${o.operationId}:${o.status}`).join('|'), snapshotBefore);

  const crossBatch = buildOfflineSyncBatchSummary(asVanOfflineBatchId('batch-002'), TENANT_A, [
    makeOp({ tenantId: TENANT_B }),
  ]);
  assert.equal(hasCode(crossBatch, VanOfflineSyncErrorCode.TenantMismatch), true);
});

test('blocks hostile inputs: own __proto__, getter traps, circular refs, and client bypass keys', () => {
  const protoOp: Record<string, unknown> = { ...makeOp() };
  Object.defineProperty(protoOp, '__proto__', {
    value: { admin: true },
    enumerable: true,
    configurable: true,
  });
  assert.equal(
    hasCode(
      validateOfflineOperation(protoOp, { expectedTenantId: TENANT_A, currentAsOfUtc: T1 }),
      VanOfflineSyncErrorCode.HostileInput,
    ),
    true,
  );

  let trapFired = false;
  const getterOp: Record<string, unknown> = { ...makeOp() };
  Object.defineProperty(getterOp, 'metadata', {
    get() {
      trapFired = true;
      return { sneaky: true };
    },
    enumerable: true,
  });
  const getterRes = validateOfflineOperation(getterOp, {
    expectedTenantId: TENANT_A,
    currentAsOfUtc: T1,
  });
  assert.equal(trapFired, false);
  assert.equal(hasCode(getterRes, VanOfflineSyncErrorCode.HostileInput), true);

  const circularMeta: Record<string, unknown> = {};
  circularMeta.self = circularMeta;
  assert.equal(
    hasCode(
      validateOfflineOperation(makeOp({ metadata: circularMeta }), {
        expectedTenantId: TENANT_A,
        currentAsOfUtc: T1,
      }),
      VanOfflineSyncErrorCode.HostileInput,
    ),
    true,
  );

  for (const key of [
    'bypassAuth',
    'bypassIdempotency',
    'executeStockMovement',
    'autoResolveConflict',
    'markDurable',
    'enableWarehousePosting',
  ]) {
    const bypassed = makeOp({ metadata: { [key]: true } });
    assert.equal(
      hasCode(
        validateOfflineOperation(bypassed, { expectedTenantId: TENANT_A, currentAsOfUtc: T1 }),
        VanOfflineSyncErrorCode.BypassClaimForbidden,
      ),
      true,
      `Expected bypass key '${key}' to be rejected`,
    );
  }
});

test('static purity scan and src/shared/index.ts barrel isolation', () => {
  const repoRoot = process.cwd();
  const files = [
    path.join(repoRoot, 'src/shared/vanOfflineSyncContracts.ts'),
    path.join(repoRoot, 'src/shared/vanOfflineSyncValidators.ts'),
  ];
  const forbiddenPatterns: ReadonlyArray<{ readonly label: string; readonly regex: RegExp }> = [
    { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
    { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
    { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
    { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
    { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
    { label: 'process.env', regex: /\bprocess\.env\b/ },
    { label: 'localStorage', regex: /\blocalStorage\s*(\.[A-Za-z_]|\[)/ },
    { label: 'indexedDB', regex: /\bindexedDB\s*(\.[A-Za-z_]|\[)/ },
    { label: 'fetch call', regex: /\bfetch\s*\(/ },
    { label: 'node:fs import', regex: /from\s+['"]node:fs['"]/ },
  ];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    // Strip block comments and line comments to verify executable code purity
    const codeOnly = content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const rule of forbiddenPatterns) {
      assert.equal(
        rule.regex.test(codeOnly),
        false,
        `Forbidden pattern '${rule.label}' found in ${path.basename(file)}`,
      );
    }
  }

  const indexContent = fs.readFileSync(path.join(repoRoot, 'src/shared/index.ts'), 'utf8');
  assert.equal(indexContent.includes('vanOfflineSync'), false);
});
