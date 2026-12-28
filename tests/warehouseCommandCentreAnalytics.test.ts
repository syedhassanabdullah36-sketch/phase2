import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { BatchLifecycleStatus, ExpiryClassification } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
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
  CommandCentreErrorCode,
  UNRESOLVED_COMMAND_CENTRE_POLICY_DECISIONS,
  WAREHOUSE_COMMAND_CENTRE_NON_CLAIMS,
  type AnalyticsSourceEnvelope,
  type CommandCentreBucketProjectionRecord,
  type CommandCentreExceptionRecord,
  type CommandCentreQueryRequest,
  type CommandCentreTaskRecord,
} from '../src/shared/warehouseCommandCentreContracts.ts';
import {
  CountInspectionWorkflowStatus,
  PackStagingWorkflowStatus,
  PickWorkflowStatus,
  PutawayWorkflowStatus,
  ReceivingWorkflowStatus,
  TransferWorkflowStatus,
  WarehouseTaskKind,
  WarehouseTaskStatus,
  asWarehouseTaskId,
} from '../src/shared/warehouseWorkflowContracts.ts';
import {
  computeWarehouseCommandCentreSnapshot,
  inspectCommandCentreReadiness,
} from '../server/warehouse/commandCentreAnalytics.ts';

const TENANT_A: TenantId = 'tenant-a';
const TENANT_B: TenantId = 'tenant-b';
const WH_A = asWarehouseId('wh-alpha');
const WH_B = asWarehouseId('wh-beta');
const WH_UNAUTH = asWarehouseId('wh-gamma');
const PROD_1 = 'prod-001' as ProductId;
const PROD_2 = 'prod-002' as ProductId;
const ACTOR_READER: ActorId = 'actor-reader-1';
const ACTOR_NO_PERM: ActorId = 'actor-noperm-1';
const EVAL_TIME = '2026-12-27T12:00:00Z';

function makeTc(
  tenantId: TenantId = TENANT_A,
  source: TenantContext['source'] = 'auth_token',
): TenantContext {
  return { tenantId, source, isolationMode: 'strict_row_scoped' };
}

function makePrincipal(
  actorId: ActorId = ACTOR_READER,
  permissions: AuthPrincipal['permissions'] = [WAREHOUSE_PERMISSIONS.READ],
  actorKind: ActorKind = ActorKind.HumanUser,
  tenantId: TenantId = TENANT_A,
): AuthPrincipal {
  return { tenantId, actorId, actorKind, roleIds: ['wh-viewer'], permissions };
}

function makeGrant(
  allowedWarehouseIds = [WH_A, WH_B],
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

function makeEnv<T>(
  sourceId: string,
  records: readonly T[] | null,
  overrides?: Partial<AnalyticsSourceEnvelope<T>>,
): AnalyticsSourceEnvelope<T> {
  return {
    sourceId,
    tenantId: TENANT_A,
    availability: records === null ? 'unavailable' : 'available',
    snapshotId: 'snap-001',
    snapshotVersion: 1,
    lastVerifiedUpdatedAtUtc: '2026-12-27T11:55:00Z',
    conflictingSnapshotDetected: false,
    isAuthoritativeLiveDb: false,
    records,
    ...overrides,
  };
}

function makeTask(overrides?: Partial<CommandCentreTaskRecord>): CommandCentreTaskRecord {
  return {
    taskId: asWarehouseTaskId('task-001'),
    tenantId: TENANT_A,
    warehouseId: WH_A,
    taskKind: WarehouseTaskKind.Pick,
    status: WarehouseTaskStatus.Open,
    workflowState: PickWorkflowStatus.Planned,
    createdAtUtc: '2026-12-27T10:00:00Z',
    startedAtUtc: null,
    completedAtUtc: null,
    dueAtUtc: '2026-12-27T14:00:00Z',
    isConflicted: false,
    offlineSyncStatus: null,
    ...overrides,
  };
}

function makeException(
  overrides?: Partial<CommandCentreExceptionRecord>,
): CommandCentreExceptionRecord {
  return {
    exceptionId: 'exc-001',
    tenantId: TENANT_A,
    warehouseId: WH_A,
    category: 'batch_expiry_alert',
    expiryClassification: ExpiryClassification.NearExpiry,
    batchLifecycleStatus: BatchLifecycleStatus.Active,
    varianceKind: null,
    quantityScaled: '5000',
    resolved: false,
    createdAtUtc: '2026-12-27T09:00:00Z',
    overlapFlagDetected: false,
    ...overrides,
  };
}

function makeBucket(
  overrides?: Partial<CommandCentreBucketProjectionRecord>,
): CommandCentreBucketProjectionRecord {
  return {
    projectionId: 'proj-001',
    tenantId: TENANT_A,
    warehouseId: WH_A,
    productId: PROD_1,
    reservedQtyScaled: '10000',
    allocatedQtyScaled: '8000',
    pickedQtyScaled: '5000',
    stagedQtyScaled: '3000',
    inTransitQtyScaled: '2000',
    quarantinedQtyScaled: '1000',
    damagedQtyScaled: '500',
    overlapFlagDetected: false,
    ...overrides,
  };
}

function makeRequest(overrides?: Partial<CommandCentreQueryRequest>): CommandCentreQueryRequest {
  return {
    tenantContext: makeTc(),
    principal: makePrincipal(),
    warehouseAccessGrant: makeGrant(),
    targetTenantId: TENANT_A,
    requestedWarehouseIds: [WH_B, WH_A],
    evaluationTimeUtc: EVAL_TIME,
    maxFreshnessAgeSecondsPolicy: 600,
    tasksSource: makeEnv('src-tasks', []),
    exceptionsSource: makeEnv('src-exceptions', []),
    quantitiesSource: makeEnv('src-quantities', []),
    ...overrides,
  };
}

describe('P7.17 — Read-Only Warehouse Command Centre & Operational Analytics', () => {
  it('1. distinguishes genuinely empty sources (0) from unavailable sources (null) and verifies read-only flags', () => {
    const emptySnap = computeWarehouseCommandCentreSnapshot(makeRequest());
    assert.equal(emptySnap.ok, true);
    assert.equal(emptySnap.isReadOnly, true);
    assert.equal(emptySnap.derivesAuthoritativeStockBalances, false);
    assert.equal(emptySnap.mutatesStockLedger, false);
    assert.equal(emptySnap.mutatesReservations, false);
    assert.equal(emptySnap.mutatesDemand, false);
    assert.equal(emptySnap.mutatesWorkflowState, false);
    assert.equal(emptySnap.liveDatabaseBacked, false);
    assert.equal(emptySnap.warehousePostingEnabled, false);
    assert.deepEqual(emptySnap.authorizedWarehouseIds, [WH_A, WH_B]);
    assert.equal(Object.isFrozen(emptySnap), true);

    assert.equal(emptySnap.dataQuality[0].availability, 'empty');
    assert.equal(emptySnap.dataQuality[0].recordCount, 0);
    assert.equal(emptySnap.dataQuality[0].isEmpty, true);
    assert.equal(emptySnap.dataQuality[0].freshness, 'fresh');
    assert.equal(emptySnap.dataQuality[0].ageSeconds, 300);

    assert.equal(emptySnap.overview?.pendingCount.status, 'verified');
    assert.equal(emptySnap.overview?.pendingCount.value, 0);
    assert.equal(emptySnap.performance?.completedTaskCount.value, 0);
    // 0/0 completion rate is undefined (not fabricated 0% or 100%)
    assert.equal(emptySnap.performance?.completionRateBasisPoints.value, null);
    assert.equal(emptySnap.exceptions?.reservedQtyScaled.value, '0');

    const unavailSnap = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        tasksSource: makeEnv<CommandCentreTaskRecord>('src-tasks', null, {
          availability: 'unavailable',
          lastVerifiedUpdatedAtUtc: null,
        }),
        quantitiesSource: makeEnv<CommandCentreBucketProjectionRecord>('src-quantities', null, {
          availability: 'unavailable',
          lastVerifiedUpdatedAtUtc: null,
        }),
      }),
    );
    assert.equal(unavailSnap.ok, true);
    assert.equal(unavailSnap.dataQuality[0].availability, 'unavailable');
    assert.equal(unavailSnap.dataQuality[0].freshness, 'unavailable');
    assert.equal(unavailSnap.dataQuality[0].recordCount, null);
    assert.equal(unavailSnap.dataQuality[0].isEmpty, null);
    assert.equal(unavailSnap.overview?.pendingCount.status, 'unavailable');
    assert.equal(unavailSnap.overview?.pendingCount.value, null);
    assert.equal(unavailSnap.exceptions?.reservedQtyScaled.status, 'unavailable');
    assert.equal(unavailSnap.exceptions?.reservedQtyScaled.value, null);
    // Unrelated healthy source stays verified
    assert.equal(unavailSnap.exceptions?.expiryAlertsCount.status, 'verified');
    assert.equal(unavailSnap.exceptions?.expiryAlertsCount.value, 0);

    // Unavailable source masquerading with [] records fails closed
    const badUnavail = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        tasksSource: makeEnv<CommandCentreTaskRecord>('src-tasks', [], {
          availability: 'unavailable',
        }),
      }),
    );
    assert.equal(badUnavail.ok, false);
    assert.equal(badUnavail.code, CommandCentreErrorCode.MalformedInput);
  });

  it('2. reports stale sources, unknown freshness policy, and partial sources without presenting verified totals', () => {
    const staleAndPartial = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        maxFreshnessAgeSecondsPolicy: 60,
        tasksSource: makeEnv('src-tasks', [makeTask()], {
          lastVerifiedUpdatedAtUtc: '2026-12-27T11:55:00Z', // age = 300s > 60s
        }),
        exceptionsSource: makeEnv('src-exceptions', [makeException()], {
          availability: 'partial',
          lastVerifiedUpdatedAtUtc: '2026-12-27T11:59:30Z', // fresh = 30s
        }),
      }),
    );
    assert.equal(staleAndPartial.ok, true);
    assert.equal(staleAndPartial.dataQuality[0].availability, 'stale');
    assert.equal(staleAndPartial.dataQuality[0].freshness, 'stale');
    assert.equal(staleAndPartial.overview?.pendingCount.status, 'stale');
    assert.equal(staleAndPartial.overview?.pendingCount.value, null);

    assert.equal(staleAndPartial.dataQuality[1].availability, 'partial');
    assert.equal(staleAndPartial.dataQuality[1].recordCount, 1);
    assert.equal(staleAndPartial.exceptions?.expiryAlertsCount.status, 'partial');
    assert.equal(staleAndPartial.exceptions?.expiryAlertsCount.value, null);

    // Null policy leaves freshness explicitly 'unknown' (never guessed)
    const unknownPolicy = computeWarehouseCommandCentreSnapshot(
      makeRequest({ maxFreshnessAgeSecondsPolicy: null }),
    );
    assert.equal(unknownPolicy.ok, true);
    assert.equal(unknownPolicy.dataQuality[0].freshness, 'unknown');
  });

  it('3. rejects duplicate task, exception, and bucket projection IDs', () => {
    const dupTask = computeWarehouseCommandCentreSnapshot(
      makeRequest({ tasksSource: makeEnv('src-tasks', [makeTask(), makeTask()]) }),
    );
    assert.equal(dupTask.ok, false);
    assert.equal(dupTask.code, CommandCentreErrorCode.DuplicateRecord);

    const dupExc = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        exceptionsSource: makeEnv('src-exceptions', [makeException(), makeException()]),
      }),
    );
    assert.equal(dupExc.ok, false);
    assert.equal(dupExc.code, CommandCentreErrorCode.DuplicateRecord);

    const dupProj = computeWarehouseCommandCentreSnapshot(
      makeRequest({ quantitiesSource: makeEnv('src-quantities', [makeBucket(), makeBucket()]) }),
    );
    assert.equal(dupProj.ok, false);
    assert.equal(dupProj.code, CommandCentreErrorCode.DuplicateRecord);
  });

  it('4. enforces strict tenant isolation and warehouse allowlist at both query and record levels', () => {
    const crossTenantQuery = computeWarehouseCommandCentreSnapshot(
      makeRequest({ targetTenantId: TENANT_B }),
    );
    assert.equal(crossTenantQuery.ok, false);
    assert.equal(crossTenantQuery.code, CommandCentreErrorCode.CrossTenantDenied);

    const crossTenantEnv = computeWarehouseCommandCentreSnapshot(
      makeRequest({ tasksSource: makeEnv('src-tasks', [], { tenantId: TENANT_B }) }),
    );
    assert.equal(crossTenantEnv.ok, false);
    assert.equal(crossTenantEnv.code, CommandCentreErrorCode.CrossTenantDenied);

    const crossTenantRec = computeWarehouseCommandCentreSnapshot(
      makeRequest({ tasksSource: makeEnv('src-tasks', [makeTask({ tenantId: TENANT_B })]) }),
    );
    assert.equal(crossTenantRec.ok, false);
    assert.equal(crossTenantRec.code, CommandCentreErrorCode.CrossTenantDenied);

    const unauthWhQuery = computeWarehouseCommandCentreSnapshot(
      makeRequest({ requestedWarehouseIds: [WH_A, WH_UNAUTH] }),
    );
    assert.equal(unauthWhQuery.ok, false);
    assert.equal(unauthWhQuery.code, CommandCentreErrorCode.WarehouseAccessDenied);

    const unauthWhRec = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        requestedWarehouseIds: [WH_A],
        tasksSource: makeEnv('src-tasks', [makeTask({ warehouseId: WH_B })]),
      }),
    );
    assert.equal(unauthWhRec.ok, false);
    assert.equal(unauthWhRec.code, CommandCentreErrorCode.WarehouseAccessDenied);

    const noGrant = computeWarehouseCommandCentreSnapshot(
      makeRequest({ warehouseAccessGrant: null }),
    );
    assert.equal(noGrant.ok, false);
    assert.equal(noGrant.code, CommandCentreErrorCode.WarehouseAccessUnavailable);
  });

  it('5. rejects invalid workflow states mismatched against canonical P7.06 enums', () => {
    const wrongState = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        tasksSource: makeEnv('src-tasks', [
          makeTask({
            taskKind: WarehouseTaskKind.Pick,
            workflowState: TransferWorkflowStatus.InTransit,
          }),
        ]),
      }),
    );
    assert.equal(wrongState.ok, false);
    assert.equal(wrongState.code, CommandCentreErrorCode.InvalidWorkflowState);

    const unknownKind = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        tasksSource: makeEnv('src-tasks', [
          makeTask({ workflowState: 'totally_fabricated_state' }),
        ]),
      }),
    );
    assert.equal(unknownKind.ok, false);
    assert.equal(unknownKind.code, CommandCentreErrorCode.InvalidWorkflowState);
  });

  it('6. prevents double-counting via overlap flags and fulfilment bucket subset inversions', () => {
    const overlapExc = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        exceptionsSource: makeEnv('src-exceptions', [makeException({ overlapFlagDetected: true })]),
      }),
    );
    assert.equal(overlapExc.ok, false);
    assert.equal(overlapExc.code, CommandCentreErrorCode.BucketDoubleCount);

    const overlapQty = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        quantitiesSource: makeEnv('src-quantities', [makeBucket({ overlapFlagDetected: true })]),
      }),
    );
    assert.equal(overlapQty.ok, false);
    assert.equal(overlapQty.code, CommandCentreErrorCode.BucketDoubleCount);

    const allocExceedsRes = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        quantitiesSource: makeEnv('src-quantities', [
          makeBucket({ reservedQtyScaled: '100', allocatedQtyScaled: '101' }),
        ]),
      }),
    );
    assert.equal(allocExceedsRes.ok, false);
    assert.equal(allocExceedsRes.code, CommandCentreErrorCode.BucketDoubleCount);

    const pickExceedsAlloc = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        quantitiesSource: makeEnv('src-quantities', [
          makeBucket({ allocatedQtyScaled: '500', pickedQtyScaled: '501' }),
        ]),
      }),
    );
    assert.equal(pickExceedsAlloc.ok, false);
    assert.equal(pickExceedsAlloc.code, CommandCentreErrorCode.BucketDoubleCount);

    const stageExceedsPick = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        quantitiesSource: makeEnv('src-quantities', [
          makeBucket({ pickedQtyScaled: '200', stagedQtyScaled: '201' }),
        ]),
      }),
    );
    assert.equal(stageExceedsPick.ok, false);
    assert.equal(stageExceedsPick.code, CommandCentreErrorCode.BucketDoubleCount);
  });

  it('7. excludes missing, malformed, future, and inverted timestamps from averages and counts them explicitly', () => {
    const snap = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        tasksSource: makeEnv('src-tasks', [
          // Valid open overdue task: age = 2h (7200s)
          makeTask({
            taskId: asWarehouseTaskId('t-open-valid'),
            taskKind: WarehouseTaskKind.Putaway,
            status: WarehouseTaskStatus.Assigned,
            workflowState: PutawayWorkflowStatus.Assigned,
            createdAtUtc: '2026-12-27T10:00:00Z',
            dueAtUtc: '2026-12-27T11:00:00Z', // overdue
          }),
          // Open task with future createdAt (excluded) and valid non-overdue dueAt
          makeTask({
            taskId: asWarehouseTaskId('t-open-future'),
            taskKind: WarehouseTaskKind.Inspection,
            status: WarehouseTaskStatus.Open,
            workflowState: ReceivingWorkflowStatus.Inspecting,
            createdAtUtc: '2026-12-27T13:00:00Z', // future -> excluded
            dueAtUtc: '2026-12-27T15:00:00Z',
          }),
          // Open blocked task with missing createdAt (excluded) and invalid calendar dueAt (excluded)
          makeTask({
            taskId: asWarehouseTaskId('t-open-bad-due'),
            warehouseId: WH_B,
            taskKind: WarehouseTaskKind.Pack,
            status: WarehouseTaskStatus.Blocked,
            workflowState: PackStagingWorkflowStatus.Open,
            createdAtUtc: null, // missing -> excluded
            dueAtUtc: '2026-02-30T10:00:00Z', // invalid leap/day -> excluded
            isConflicted: true,
          }),
          // Valid completed task: duration = 1800s
          makeTask({
            taskId: asWarehouseTaskId('t-done-valid'),
            taskKind: WarehouseTaskKind.CycleCount,
            status: WarehouseTaskStatus.Completed,
            workflowState: CountInspectionWorkflowStatus.ApprovedPendingAdjustment,
            startedAtUtc: '2026-12-27T10:00:00Z',
            completedAtUtc: '2026-12-27T10:30:00Z',
          }),
          // Completed task with inverted duration (excluded)
          makeTask({
            taskId: asWarehouseTaskId('t-done-inverted'),
            taskKind: WarehouseTaskKind.TransferMove,
            status: WarehouseTaskStatus.Completed,
            workflowState: TransferWorkflowStatus.ClosedReconciled,
            startedAtUtc: '2026-12-27T11:00:00Z',
            completedAtUtc: '2026-12-27T10:00:00Z', // inverted -> excluded
            offlineSyncStatus: 'conflicted',
          }),
        ]),
      }),
    );

    assert.equal(snap.ok, true);
    assert.equal(snap.overview?.putawayWorkloadCount.value, 1);
    assert.equal(snap.overview?.receivingWorkloadCount.value, 1);
    assert.equal(snap.overview?.packingDispatchWorkloadCount.value, 1);
    assert.equal(snap.overview?.cycleCountWorkloadCount.value, 0);
    assert.equal(snap.overview?.transferWorkloadCount.value, 0);
    assert.equal(snap.overview?.pendingCount.value, 2);
    assert.equal(snap.overview?.blockedCount.value, 1);
    assert.equal(snap.overview?.conflictedCount.value, 2);
    assert.equal(snap.overview?.overdueCount.value, 1);

    assert.equal(snap.performance?.completedTaskCount.value, 2);
    assert.equal(snap.performance?.backlogTaskCount.value, 3);
    // 2 / 5 = 4000 bps (exact integer)
    assert.equal(snap.performance?.completionRateBasisPoints.value, 4000);
    assert.equal(snap.performance?.averageOpenTaskAgeSeconds.value, 7200);
    assert.equal(snap.performance?.averageProcessingDurationSeconds.value, 1800);
    // 4 invalid/missing timestamp slots: t-open-future.created, t-open-bad-due.created,
    // t-open-bad-due.due, t-done-inverted.(start>completed)
    assert.equal(snap.performance?.excludedInvalidTimestampCount, 4);
    assert.deepEqual(snap.performance?.workloadByWarehouse.value, {
      [WH_A]: 2,
      [WH_B]: 1,
    });
  });

  it('8. aggregates exact BigInt bucket quantities beyond Number.MAX_SAFE_INTEGER with zero floats', () => {
    const snap = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        principal: makePrincipal(ACTOR_READER, [INVENTORY_PERMISSIONS.READ]),
        quantitiesSource: makeEnv('src-quantities', [
          makeBucket({
            projectionId: 'p-1',
            productId: PROD_1,
            reservedQtyScaled: '9007199254740993', // 2^53 + 1
            allocatedQtyScaled: '9007199254740992',
            pickedQtyScaled: '100',
            stagedQtyScaled: '50',
            inTransitQtyScaled: '20',
            quarantinedQtyScaled: '10',
            damagedQtyScaled: '5',
          }),
          makeBucket({
            projectionId: 'p-2',
            productId: PROD_2,
            reservedQtyScaled: '9007199254740995',
            allocatedQtyScaled: '9007199254740992',
            pickedQtyScaled: '200',
            stagedQtyScaled: '75',
            inTransitQtyScaled: '30',
            quarantinedQtyScaled: '15',
            damagedQtyScaled: '7',
          }),
        ]),
      }),
    );
    assert.equal(snap.ok, true);
    assert.equal(snap.exceptions?.reservedQtyScaled.value, '18014398509481988');
    assert.equal(snap.exceptions?.allocatedQtyScaled.value, '18014398509481984');
    assert.equal(snap.exceptions?.pickedQtyScaled.value, '300');
    assert.equal(snap.exceptions?.stagedQtyScaled.value, '125');
    assert.equal(snap.exceptions?.inTransitQtyScaled.value, '50');
    assert.equal(snap.exceptions?.quarantinedQtyScaled.value, '25');
    assert.equal(snap.exceptions?.damagedQtyScaled.value, '12');

    // Out-of-range BigInt overflow rejected
    const overflow = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        quantitiesSource: makeEnv('src-quantities', [
          makeBucket({ reservedQtyScaled: '9223372036854775808' }), // BIGINT max + 1
        ]),
      }),
    );
    assert.equal(overflow.ok, false);
    assert.equal(overflow.code, CommandCentreErrorCode.QuantityOutOfRange);
  });

  it('9. classifies unresolved expiry, quarantine, damage, recall, variance, and reconciliation exceptions', () => {
    const snap = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        exceptionsSource: makeEnv('src-exceptions', [
          makeException({ exceptionId: 'e-1', category: 'batch_expiry_alert' }),
          makeException({ exceptionId: 'e-2', category: 'batch_expiry_alert', resolved: true }),
          makeException({
            exceptionId: 'e-3',
            category: 'quarantined_stock',
            batchLifecycleStatus: BatchLifecycleStatus.Quarantined,
          }),
          makeException({ exceptionId: 'e-4', category: 'damaged_stock' }),
          makeException({ exceptionId: 'e-5', category: 'recall_exception' }),
          makeException({ exceptionId: 'e-6', category: 'cycle_count_discrepancy' }),
          makeException({ exceptionId: 'e-7', category: 'reconciliation_unresolved' }),
        ]),
      }),
    );
    assert.equal(snap.ok, true);
    assert.equal(snap.exceptions?.expiryAlertsCount.value, 1);
    assert.equal(snap.exceptions?.quarantinedExceptionsCount.value, 1);
    assert.equal(snap.exceptions?.damagedExceptionsCount.value, 1);
    assert.equal(snap.exceptions?.recallExceptionsCount.value, 1);
    assert.equal(snap.exceptions?.cycleCountDiscrepanciesCount.value, 1);
    assert.equal(snap.exceptions?.unresolvedReconciliationCount.value, 1);
  });

  it('10. flags conflicting source snapshots (both explicit flag and cross-source version mismatch)', () => {
    const explicitConflict = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        tasksSource: makeEnv('src-tasks', [makeTask()], {
          conflictingSnapshotDetected: true,
        }),
      }),
    );
    assert.equal(explicitConflict.ok, true);
    assert.equal(explicitConflict.dataQuality[0].availability, 'conflicting');
    assert.equal(explicitConflict.dataQuality[0].conflictsDetected, true);
    assert.equal(explicitConflict.overview?.pendingCount.status, 'conflicting');
    assert.equal(explicitConflict.overview?.pendingCount.value, null);

    const versionMismatch = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        tasksSource: makeEnv('src-tasks', [makeTask()], { snapshotId: 'shared-s1', snapshotVersion: 1 }),
        quantitiesSource: makeEnv('src-quantities', [makeBucket()], {
          snapshotId: 'shared-s1',
          snapshotVersion: 2,
        }),
      }),
    );
    assert.equal(versionMismatch.ok, true);
    assert.equal(versionMismatch.dataQuality[0].availability, 'conflicting');
    assert.equal(versionMismatch.dataQuality[2].availability, 'conflicting');
    assert.equal(versionMismatch.overview?.pendingCount.value, null);
    assert.equal(versionMismatch.exceptions?.reservedQtyScaled.value, null);
    // Unaffected source remains verified
    assert.equal(versionMismatch.dataQuality[1].availability, 'empty');
    assert.equal(versionMismatch.exceptions?.expiryAlertsCount.status, 'verified');
  });

  it('11. rejects unauthorized mutations, missing read permission, and unverified TenantContext', () => {
    const unverifiedTc = computeWarehouseCommandCentreSnapshot(
      makeRequest({ tenantContext: makeTc(TENANT_A, 'header_unverified') }),
    );
    assert.equal(unverifiedTc.ok, false);
    assert.equal(unverifiedTc.code, CommandCentreErrorCode.UnverifiedTenantContext);

    const noPerm = computeWarehouseCommandCentreSnapshot(
      makeRequest({ principal: makePrincipal(ACTOR_NO_PERM, []) }),
    );
    assert.equal(noPerm.ok, false);
    assert.equal(noPerm.code, CommandCentreErrorCode.PermissionDenied);

    const mutationAttempt = computeWarehouseCommandCentreSnapshot({
      ...makeRequest(),
      ...({ attemptedMutation: true } as Record<string, unknown>),
    });
    assert.equal(mutationAttempt.ok, false);
    assert.equal(mutationAttempt.code, CommandCentreErrorCode.MutationForbidden);
  });

  it('12. rejects posting/authority bypass attempts, forged live-DB claims, and exposes honest readiness snapshot', () => {
    const postingAttempt = computeWarehouseCommandCentreSnapshot({
      ...makeRequest(),
      ...({ enableWarehousePosting: true } as Record<string, unknown>),
    });
    assert.equal(postingAttempt.ok, false);
    assert.equal(postingAttempt.code, CommandCentreErrorCode.PostingDisabled);

    const deriveAttempt = computeWarehouseCommandCentreSnapshot({
      ...makeRequest(),
      ...({ deriveAuthoritativeBalance: true } as Record<string, unknown>),
    });
    assert.equal(deriveAttempt.ok, false);
    assert.equal(deriveAttempt.code, CommandCentreErrorCode.ForgedClientClaim);

    const fakeLiveDb = computeWarehouseCommandCentreSnapshot(
      makeRequest({
        tasksSource: {
          ...makeEnv('src-tasks', []),
          isAuthoritativeLiveDb: true as unknown as false,
        },
      }),
    );
    assert.equal(fakeLiveDb.ok, false);
    assert.equal(fakeLiveDb.code, CommandCentreErrorCode.ForgedClientClaim);

    const readiness = inspectCommandCentreReadiness();
    assert.equal(readiness.nonClaims.isReadOnlyAnalytics, true);
    assert.equal(readiness.nonClaims.liveDatabaseBacked, false);
    assert.equal(readiness.nonClaims.realTimeVerified, false);
    assert.equal(readiness.nonClaims.enablesWarehousePosting, false);
    assert.equal(readiness.nonClaims.derivesAuthoritativeStockBalances, false);
    assert.equal(
      readiness.nonClaims.soleStockAuthority,
      WAREHOUSE_COMMAND_CENTRE_NON_CLAIMS.soleStockAuthority,
    );
    assert.equal(
      readiness.unresolvedPolicies.length,
      UNRESOLVED_COMMAND_CENTRE_POLICY_DECISIONS.length,
    );
    assert.equal(Object.isFrozen(readiness), true);
  });

  it('passes static security & purity hygiene scan with zero forbidden tokens', () => {
    const files = [
      resolve(process.cwd(), 'src/shared/warehouseCommandCentreContracts.ts'),
      resolve(process.cwd(), 'server/warehouse/commandCentreAnalytics.ts'),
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
