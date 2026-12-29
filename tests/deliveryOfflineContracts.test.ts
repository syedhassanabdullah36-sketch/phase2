import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  asDeliveryAttemptId,
  asDeliveryOfflineOpId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import {
  createUnavailableDeliveryOfflinePersistencePort,
  DELIVERY_OFFLINE_GOVERNANCE_VERSION,
  DELIVERY_OFFLINE_NON_CLAIMS,
  DELIVERY_OFFLINE_RECOVERY_PLAYBOOKS,
  DeliveryOfflineErrorCode,
  FORBIDDEN_OFFLINE_AUTHORITY_ACTIONS,
  getDeliveryOfflineRecoveryPlaybook,
  type DeliveryOfflineInfrastructureCapabilities,
  type DeliveryOfflineOperationEnvelope,
  type DeliveryOfflineRecoveryScenario,
  type EvaluateDeliveryOfflineReplayInput,
} from '../src/shared/deliveryOfflineContracts.ts';
import { evaluateDeliveryOfflineReplayBatch } from '../src/shared/deliveryOfflineValidators.ts';
import { SyncOperationState } from '../src/shared/events.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const TRIP_1 = asDeliveryTripId('trip-101');
const STOP_1 = asDeliveryTripStopId('stop-201');
const ATT_1 = asDeliveryAttemptId('att-301');
const OP_1 = asDeliveryOfflineOpId('off-op-1');
const OP_2 = asDeliveryOfflineOpId('off-op-2');
const OP_3 = asDeliveryOfflineOpId('off-op-3');
const OP_PARENT = asDeliveryOfflineOpId('off-op-parent');
const DRIVER = 'actor-driver' as ActorId;

const DIGEST_1 = '1'.repeat(64);
const DIGEST_2 = '2'.repeat(64);
const DIGEST_3 = '3'.repeat(64);
const TS = '2026-12-27T14:00:00.000Z';

const ALL_DURABLE_TEST_CAPS: DeliveryOfflineInfrastructureCapabilities = {
  durableClientQueue: true,
  atomicOperationInsert: true,
  crashSafeReplayCheckpoints: true,
  serverUniqueIdempotencyConstraint: true,
  tenantScopedReplayTransactions: true,
  durableAuditOutbox: true,
  authenticatedSyncTransport: true,
};

const UNAVAILABLE_CAPS: DeliveryOfflineInfrastructureCapabilities = {
  durableClientQueue: false,
  atomicOperationInsert: false,
  crashSafeReplayCheckpoints: false,
  serverUniqueIdempotencyConstraint: false,
  tenantScopedReplayTransactions: false,
  durableAuditOutbox: false,
  authenticatedSyncTransport: false,
};

function makeOp(
  overrides: Partial<DeliveryOfflineOperationEnvelope> = {},
): DeliveryOfflineOperationEnvelope {
  return {
    operationId: OP_1,
    idempotencyKey: 'idem-off-1',
    tenantId: TENANT,
    tripId: TRIP_1,
    stopId: STOP_1,
    attemptId: ATT_1,
    operationType: 'stop_execution_attempt',
    schemaVersion: 'delivery.offline.v1',
    clientSequenceNumber: 1,
    expectedAggregateVersion: 2,
    capturedAtUtc: TS,
    dependsOnOperationIds: [],
    payloadDigest: DIGEST_1,
    digestAlgorithm: 'sha256',
    originalEvidenceRefs: ['ev://stop-201/1'],
    replayStatus: 'pending_local',
    recoveryRef: null,
    attemptCount: 1,
    outcomeFingerprint: 'delivered:8000',
    ...overrides,
  };
}

function makeBaseInput(
  overrides: Partial<EvaluateDeliveryOfflineReplayInput> = {},
): EvaluateDeliveryOfflineReplayInput {
  return {
    batchId: 'batch-001',
    tenantId: TENANT,
    tripId: TRIP_1,
    currentTripVersion: 2,
    currentStopVersions: new Map([[STOP_1, 2]]),
    startingExpectedSequence: 1,
    maxRetryAttempts: 5,
    operations: [makeOp()],
    priorProcessedOperations: [],
    interruptedAtOperationId: null,
    infrastructure: UNAVAILABLE_CAPS,
    auth: {
      serverAvailable: true,
      authResolverAvailable: true,
      tenantContext: {
        tenantId: TENANT,
        isolationMode: 'strict_row_scoped',
        source: 'auth_token',
      },
      principal: {
        actorId: DRIVER,
        actorKind: ActorKind.HumanUser,
        tenantId: TENANT,
        roleIds: ['delivery_driver'],
        permissions: [DELIVERY_PROVISIONAL_PERMISSIONS.STOP_RECORD_OUTCOME],
      },
    },
    ...overrides,
  };
}

function hasCode(
  res: ReturnType<typeof evaluateDeliveryOfflineReplayBatch>,
  code: DeliveryOfflineErrorCode,
): boolean {
  return res.issues.some((i) => i.code === code);
}

describe('P8.16 Offline Delivery, Durable Replay & Recovery', () => {
  it('fails closed when durable persistence infrastructure is unavailable and exposes honest non-claims', () => {
    const res = evaluateDeliveryOfflineReplayBatch(makeBaseInput());
    assert.equal(res.allowed, false);
    assert.equal(res.persistenceUnavailable, true);
    assert.equal(res.allDurableCapabilitiesVerified, false);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.PersistenceUnavailable), true);
    assert.equal(res.governanceVersion, DELIVERY_OFFLINE_GOVERNANCE_VERSION);
    assert.equal(res.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(res.lockSubTier, '5.75');
    assert.equal(res.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');

    // Explicit non-claims.
    assert.equal(res.durableLocalQueueImplemented, false);
    assert.equal(res.durableServerIdempotencyImplemented, false);
    assert.equal(res.crashSafeCheckpointsImplemented, false);
    assert.equal(res.liveAuthenticatedSyncImplemented, false);
    assert.equal(res.inMemorySimulationIsDurable, false);
    assert.equal(res.realPostgresVerified, false);
    assert.equal(res.realSqliteVerified, false);
    assert.equal(res.clientAuthTrusted, false);
    assert.equal(res.allowsAiOfflineDecisions, false);
    assert.equal(res.mutatesInventoryOrReservations, false);
    assert.equal(res.issuesReceiptOrKhata, false);
    assert.equal(res.approvesFinancialPostings, false);
    assert.equal(res.overridesServerLifecycle, false);
    assert.equal(res.enablesWarehousePosting, false);
    assert.equal(res.isLiveAuthorization, false);
    assert.equal(res.isPersisted, false);
    assert.equal(DELIVERY_OFFLINE_NON_CLAIMS.durableLocalQueueImplemented, false);

    // Fail-closed persistence port never fakes durability.
    const port = createUnavailableDeliveryOfflinePersistencePort();
    assert.equal(port.isDurable, false);
    assert.equal(port.enqueue(makeOp()).ok, false);
    assert.equal(port.loadCheckpoint(TENANT, TRIP_1).code, DeliveryOfflineErrorCode.PersistenceUnavailable);
    assert.equal(port.checkIdempotency(TENANT, 'idem-1').durable, false);
    assert.equal(port.recordReplayResult(res.orderedOperationResults[0]).ok, false);
  });

  it('handles duplicate operations and exact idempotent replay while rejecting conflicts', () => {
    const replay = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        priorProcessedOperations: [
          {
            operationId: OP_1,
            idempotencyKey: 'idem-off-1',
            tenantId: TENANT,
            payloadDigest: DIGEST_1,
            digestAlgorithm: 'sha256',
            clientSequenceNumber: 1,
            stopId: STOP_1,
            attemptId: ATT_1,
            outcomeFingerprint: 'delivered:8000',
          },
        ],
      }),
    );
    assert.equal(replay.allowed, true);
    assert.equal(replay.orderedOperationResults[0].idempotentReplay, true);
    assert.equal(replay.orderedOperationResults[0].nextReplayStatus, 'idempotent_replay');
    assert.equal(
      replay.orderedOperationResults[0].canonicalSyncState,
      SyncOperationState.AppliedAuthoritative,
    );

    const conflict = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        priorProcessedOperations: [
          {
            operationId: OP_1,
            idempotencyKey: 'idem-off-1',
            tenantId: TENANT,
            payloadDigest: DIGEST_2,
            digestAlgorithm: 'sha256',
            clientSequenceNumber: 1,
            stopId: STOP_1,
            attemptId: ATT_1,
            outcomeFingerprint: 'failed:0',
          },
        ],
      }),
    );
    assert.equal(conflict.allowed, false);
    assert.equal(hasCode(conflict, DeliveryOfflineErrorCode.IdempotencyPayloadConflict), true);
    assert.equal(conflict.orderedOperationResults[0].nextReplayStatus, 'conflicted');
  });

  it('detects sequence gaps and out-of-order sequences without silently reordering', () => {
    const res = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        operations: [
          makeOp({ operationId: OP_1, idempotencyKey: 'i1', clientSequenceNumber: 1 }),
          makeOp({
            operationId: OP_3,
            idempotencyKey: 'i3',
            clientSequenceNumber: 3, // Gap: missing seq 2!
            attemptId: asDeliveryAttemptId('att-303'),
            payloadDigest: DIGEST_3,
          }),
          makeOp({
            operationId: OP_2,
            idempotencyKey: 'i2',
            clientSequenceNumber: 1, // Out-of-order!
            attemptId: asDeliveryAttemptId('att-302'),
            payloadDigest: DIGEST_2,
          }),
        ],
      }),
    );
    assert.equal(res.allowed, false);
    assert.deepEqual(res.preservedOperationOrderIds, [OP_1, OP_3, OP_2]);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.SequenceGap), true);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.OutOfOrderSequence), true);
    assert.equal(res.orderedOperationResults[1].nextReplayStatus, 'sequence_gap_held');
  });

  it('detects stale trip/stop versions, missing parent deps, and dependency cycles', () => {
    const stale = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        currentTripVersion: 5,
        currentStopVersions: new Map([[STOP_1, 4]]),
        operations: [
          makeOp({
            operationId: OP_1,
            idempotencyKey: 'i1',
            expectedAggregateVersion: 2,
          }),
          makeOp({
            operationId: OP_2,
            idempotencyKey: 'i2',
            clientSequenceNumber: 2,
            stopId: null,
            attemptId: null,
            expectedAggregateVersion: 2,
            dependsOnOperationIds: [OP_PARENT],
          }),
        ],
      }),
    );
    assert.equal(stale.allowed, false);
    assert.equal(hasCode(stale, DeliveryOfflineErrorCode.StaleStopVersion), true);
    assert.equal(hasCode(stale, DeliveryOfflineErrorCode.StaleTripVersion), true);
    assert.equal(hasCode(stale, DeliveryOfflineErrorCode.MissingParentOperation), true);

    const cycle = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        operations: [
          makeOp({
            operationId: OP_1,
            idempotencyKey: 'i1',
            clientSequenceNumber: 1,
            dependsOnOperationIds: [OP_2],
          }),
          makeOp({
            operationId: OP_2,
            idempotencyKey: 'i2',
            clientSequenceNumber: 2,
            attemptId: asDeliveryAttemptId('att-302'),
            payloadDigest: DIGEST_2,
            dependsOnOperationIds: [OP_1],
          }),
        ],
      }),
    );
    assert.equal(cycle.allowed, false);
    assert.equal(hasCode(cycle, DeliveryOfflineErrorCode.DependencyCycle), true);
    assert.equal(cycle.orderedOperationResults[0].nextReplayStatus, 'conflicted');
    assert.equal(cycle.orderedOperationResults[1].nextReplayStatus, 'conflicted');
  });

  it('rejects cross-tenant ops, invalid digest/schema, untrusted claims, forbidden authority actions, and NO_AI', () => {
    const res = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        auth: {
          ...makeBaseInput().auth,
          principal: { ...makeBaseInput().auth.principal, actorKind: ActorKind.AiAgent },
        },
        operations: [
          makeOp({
            tenantId: OTHER_TENANT,
            schemaVersion: 'delivery.offline.v99',
            digestAlgorithm: 'md5',
            payloadDigest: 'not-a-sha256',
            operationType: FORBIDDEN_OFFLINE_AUTHORITY_ACTIONS[0],
            untrustedClientClaims: {
              assertedRoleIds: ['admin'],
              bypassAuth: true,
              assertedApproved: true,
            },
          }),
        ],
        requestedAuthorityClaims: { postsInventory: true, postsPaymentReceipt: true },
      }),
    );
    assert.equal(res.allowed, false);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.CrossTenantMismatch), true);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.UnsupportedSchemaVersion), true);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.InvalidDigest), true);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.ForbiddenOfflineAction), true);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.UntrustedClientClaim), true);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.AiActorForbidden), true);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.NonClaimBoundaryBreach), true);

    // Server-verified digest mismatch check.
    const mismatch = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        serverVerifiedDigests: new Map([[OP_1, DIGEST_2]]),
      }),
    );
    assert.equal(mismatch.allowed, false);
    assert.equal(hasCode(mismatch, DeliveryOfflineErrorCode.DigestMismatch), true);
  });

  it('handles conflicting attempts, interrupted replay, retry exhaustion, and server/auth unavailable', () => {
    const res = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        operations: [
          makeOp({
            operationId: OP_1,
            idempotencyKey: 'i1',
            clientSequenceNumber: 1,
            payloadDigest: DIGEST_1,
            outcomeFingerprint: 'delivered:8000',
          }),
          makeOp({
            operationId: OP_2,
            idempotencyKey: 'i2',
            clientSequenceNumber: 2,
            attemptCount: 99,
            payloadDigest: DIGEST_2,
            outcomeFingerprint: 'failed:0', // Conflicts with OP_1 on same stop/attempt!
          }),
        ],
      }),
    );
    assert.equal(res.allowed, false);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.ConflictingDeliveryAttempt), true);
    assert.equal(hasCode(res, DeliveryOfflineErrorCode.RetryExhausted), true);

    const interrupted = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        interruptedAtOperationId: OP_1,
        operations: [
          makeOp({ operationId: OP_1, idempotencyKey: 'i1', clientSequenceNumber: 1 }),
          makeOp({
            operationId: OP_2,
            idempotencyKey: 'i2',
            clientSequenceNumber: 2,
            attemptId: asDeliveryAttemptId('att-302'),
            payloadDigest: DIGEST_2,
          }),
        ],
      }),
    );
    assert.equal(interrupted.allowed, false);
    assert.equal(interrupted.orderedOperationResults[0].nextReplayStatus, 'unresolved_interrupted');
    assert.equal(interrupted.orderedOperationResults[1].nextReplayStatus, 'unresolved_interrupted');

    const offline = evaluateDeliveryOfflineReplayBatch(
      makeBaseInput({
        infrastructure: ALL_DURABLE_TEST_CAPS,
        auth: {
          serverAvailable: false,
          authResolverAvailable: false,
          tenantContext: {
            tenantId: TENANT,
            isolationMode: 'strict_row_scoped',
            source: 'header_unverified',
          },
          principal: makeBaseInput().auth.principal,
        },
      }),
    );
    assert.equal(offline.allowed, false);
    assert.equal(hasCode(offline, DeliveryOfflineErrorCode.ServerUnavailable), true);
    assert.equal(hasCode(offline, DeliveryOfflineErrorCode.AuthUnavailable), true);
    assert.equal(offline.orderedOperationResults[0].nextReplayStatus, 'queued_for_upload');
  });

  it('provides all 14 history-preserving playbooks, evaluates deterministically, and preserves purity', () => {
    const scenarios: readonly DeliveryOfflineRecoveryScenario[] = [
      'duplicate_replay',
      'sequence_gap',
      'stale_trip_version',
      'stale_stop_version',
      'missing_parent_operation',
      'dependency_cycle',
      'unsupported_schema',
      'cross_tenant_operation',
      'digest_mismatch',
      'conflicting_delivery_attempts',
      'partial_replay_interruption',
      'server_unavailable',
      'authorization_unavailable',
      'retry_exhausted',
    ];
    assert.equal(Object.keys(DELIVERY_OFFLINE_RECOVERY_PLAYBOOKS).length, 14);
    for (const s of scenarios) {
      const pb = getDeliveryOfflineRecoveryPlaybook(s);
      assert.equal(pb.preservesOriginalOrderAndHistory, true);
      assert.equal(pb.silentlyDiscardsOrReorders, false);
      assert.equal(pb.convertsUnknownOutcomeToSuccess, false);
    }

    const r1 = evaluateDeliveryOfflineReplayBatch(makeBaseInput());
    const r2 = evaluateDeliveryOfflineReplayBatch(makeBaseInput());
    assert.deepEqual(r1, r2);

    const src = fs.readFileSync(
      new URL('../src/shared/deliveryOfflineValidators.ts', import.meta.url),
      'utf8',
    );
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    for (const forbidden of [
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
      assert.equal(codeOnly.includes(forbidden), false, `Forbidden token: ${forbidden}`);
    }
  });
});
