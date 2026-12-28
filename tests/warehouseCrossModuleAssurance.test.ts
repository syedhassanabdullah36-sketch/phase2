import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

import { BatchLifecycleStatus } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import { SyncConflictPolicy } from '../src/shared/events.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import { CommandCentreErrorCode } from '../src/shared/warehouseCommandCentreContracts.ts';
import {
  OfflineReplayErrorCode,
  asOfflineOperationId,
  asOfflineQueueItemId,
  type OfflineOperationQueueItem,
  type OfflineQueuePersistencePort,
} from '../src/shared/warehouseOfflineSyncContracts.ts';
import {
  WarehouseReliabilityErrorCode,
  WarehouseSodOperation,
  type DurableIdempotencyRecord,
  type IdempotencyPersistencePort,
} from '../src/shared/warehouseReliabilityContracts.ts';
import { ReturnGovErrorCode } from '../src/shared/warehouseReturnContracts.ts';
import { TransferGovErrorCode } from '../src/shared/warehouseTransferGovernanceContracts.ts';
import {
  WarehouseTaskKind,
  WarehouseTaskStatus,
  asWarehouseTaskId,
} from '../src/shared/warehouseWorkflowContracts.ts';
import {
  WAREHOUSE_WORKFORCE_PERMISSIONS,
  WorkforceGovernanceErrorCode,
} from '../src/shared/warehouseWorkforceGovernanceContracts.ts';
import {
  evaluateFefoBatchEligibility,
  inspectQualityGovernanceReadiness,
} from '../server/warehouse/batchQualityGovernance.ts';
import {
  computeWarehouseCommandCentreSnapshot,
  inspectCommandCentreReadiness,
} from '../server/warehouse/commandCentreAnalytics.ts';
import { inspectCycleCountGovernanceReadiness } from '../server/warehouse/cycleCountGovernance.ts';
import { inspectPickingReadiness } from '../server/warehouse/fefoPickingGovernance.ts';
import { inspectLocationVisibilityReadiness } from '../server/warehouse/locationInventoryVisibility.ts';
import {
  evaluateOfflineOperationReplay,
  inspectOfflineReplayReadiness,
} from '../server/warehouse/offlineTaskReplayGovernance.ts';
import { inspectPackingDispatchReadiness } from '../server/warehouse/packingStagingDispatchGovernance.ts';
import { inspectPutawayReadiness } from '../server/warehouse/putawayGovernance.ts';
import { inspectReceivingReadiness } from '../server/warehouse/receivingGovernance.ts';
import {
  classifyTransactionFailureForRecovery,
  computeCanonicalRequestFingerprintSha256,
  evaluateIdempotencyDecision,
  evaluateOptimisticVersionCheck,
  evaluateWarehouseCommandAuthAndSoD,
} from '../server/warehouse/reliabilityFoundation.ts';
import {
  evaluateReturnedStockPickability,
  inspectReturnGovernanceReadiness,
  rejectFinancialMutationInWarehouse,
} from '../server/warehouse/reverseLogisticsGovernance.ts';
import {
  inspectTransferGovernanceReadiness,
  validateInTransitNoDoubleCount,
} from '../server/warehouse/transferGovernance.ts';
import {
  evaluateTaskAssignmentGovernance,
  inspectWorkforceGovernanceReadiness,
} from '../server/warehouse/workforceAccessGovernance.ts';

const TENANT_A: TenantId = 'tenant-assurance-a';
const TENANT_B: TenantId = 'tenant-assurance-b';
const WH_A = asWarehouseId('wh-main');
const WH_B = asWarehouseId('wh-secondary');
const PROD_1 = 'prod-assurance-1' as ProductId;
const TASK_1 = asWarehouseTaskId('task-assurance-1');
const ACTOR_1: ActorId = 'actor-human-1';
const ACTOR_AI: ActorId = 'actor-ai-1';

function makeTc(tenantId: TenantId = TENANT_A): TenantContext {
  return { tenantId, source: 'auth_token', isolationMode: 'strict_row_scoped' };
}

function makePrincipal(
  actorId: ActorId = ACTOR_1,
  permissions: AuthPrincipal['permissions'] = [
    WAREHOUSE_PERMISSIONS.READ,
    WAREHOUSE_PERMISSIONS.UPDATE,
    WAREHOUSE_WORKFORCE_PERMISSIONS.ASSIGN,
  ],
  actorKind: ActorKind = ActorKind.HumanUser,
  tenantId: TenantId = TENANT_A,
): AuthPrincipal {
  return { tenantId, actorId, actorKind, roleIds: ['wh-ops'], permissions };
}

function makeGrant(allowedWarehouseIds = [WH_A], tenantId: TenantId = TENANT_A): WarehouseAccessGrant {
  return {
    tenantId,
    status: 'explicit_allowlist',
    source: 'server_verified_allowlist',
    allowedWarehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

describe('P7.19 — Cross-Module Reliability, Security & Adversarial Integration Assurance', () => {
  it('1. remediated defect: evaluateIdempotencyDecision rejects mismatched operationType/idempotencyKey from adapter', async () => {
    const hash = 'a'.repeat(64);
    const mismatchedPort: IdempotencyPersistencePort = {
      adapterKind: 'test_buggy_adapter',
      durable: true,
      crossProcessSafe: true,
      realPostgresVerified: false,
      async lookup() {
        const record: DurableIdempotencyRecord = {
          tenantId: TENANT_A,
          operationType: 'warehouse.different_op',
          idempotencyKey: 'idem-other-key',
          requestHashSha256: hash,
          status: 'completed',
          operationId: 'op-other',
          responseSummaryJson: '{}',
          createdAtUtc: '2026-12-27T10:00:00Z',
          updatedAtUtc: '2026-12-27T10:00:00Z',
          expiresAtUtc: '2026-12-28T10:00:00Z',
        };
        return { status: 'found', record };
      },
    };

    const res = await evaluateIdempotencyDecision(mismatchedPort, {
      tenantId: TENANT_A,
      operationType: 'warehouse.expected_op',
      idempotencyKey: 'idem-expected-key',
      requestHashSha256: hash,
    });
    assert.equal(res.allowExecution, false);
    assert.equal(res.kind, 'conflict_payload_mismatch');
    assert.equal(res.code, WarehouseReliabilityErrorCode.IdempotencyPayloadConflict);
    assert.equal(res.existingRecord, null);
  });

  it('2. remediated defect: evaluateOfflineOperationReplay rejects cross-tenant and mismatched-task queue records', async () => {
    const baseItem: Omit<OfflineOperationQueueItem, 'payloadHashSha256'> = {
      queueItemId: asOfflineQueueItemId('qi-assure-1'),
      operationId: asOfflineOperationId('off-assure-1'),
      idempotencyKey: 'idem-assure-1',
      taskId: TASK_1,
      taskKind: WarehouseTaskKind.Pick,
      operationKind: 'task_start',
      conflictPolicy: SyncConflictPolicy.ServerAuthoritativeReject,
      tenantId: TENANT_A,
      warehouseId: WH_A,
      capturedByActorId: ACTOR_1,
      capturedAtUtc: '2026-12-27T10:00:00Z',
      sequenceNumber: 1,
      expectedTaskVersion: 2,
      targetTaskStatus: WarehouseTaskStatus.InProgress,
      payload: { startedMarker: 'scan-assure' },
      attemptCount: 0,
      maxAttempts: 3,
      status: 'pending',
      priorSyncInterrupted: false,
      priorOutcomeAmbiguous: false,
      sodOperation: null,
      initiatorActorId: null,
      approvalRefId: null,
    };
    const fp = computeCanonicalRequestFingerprintSha256(`warehouse.offline.${baseItem.operationKind}`, {
      operationId: baseItem.operationId,
      taskId: baseItem.taskId,
      operationKind: baseItem.operationKind,
      targetTaskStatus: baseItem.targetTaskStatus,
      sequenceNumber: baseItem.sequenceNumber,
      expectedTaskVersion: baseItem.expectedTaskVersion,
      payload: baseItem.payload,
    });
    assert.equal(fp.ok, true);
    const item: OfflineOperationQueueItem = {
      ...baseItem,
      payloadHashSha256: fp.ok ? fp.digestSha256 : '',
    };

    const newIdemPort: IdempotencyPersistencePort = {
      adapterKind: 'test_durable_idem',
      durable: true,
      crossProcessSafe: true,
      realPostgresVerified: false,
      async lookup() {
        return { status: 'not_found' };
      },
    };

    const crossTenantQueuePort: OfflineQueuePersistencePort = {
      adapterKind: 'test_buggy_queue',
      durable: true,
      crossProcessSafe: true,
      realLocalStorageVerified: false,
      async loadTaskSequenceCursor() {
        return { status: 'not_found' };
      },
      async loadOperationRecord() {
        return { status: 'found', record: { ...item, tenantId: TENANT_B, status: 'acknowledged' } };
      },
    };

    const crossTenantRes = await evaluateOfflineOperationReplay(
      {
        tenantContext: makeTc(),
        principal: makePrincipal(),
        warehouseAccessGrant: makeGrant(),
        item,
        currentServerTaskVersion: 2,
        currentServerTaskStatus: WarehouseTaskStatus.Assigned,
        replayAttemptedAtUtc: '2026-12-27T10:05:00Z',
        reconciliationEvidenceRefId: null,
      },
      newIdemPort,
      crossTenantQueuePort,
    );
    assert.equal(crossTenantRes.allowed, false);
    assert.equal(crossTenantRes.code, OfflineReplayErrorCode.TenantMismatch);

    const mismatchedTaskQueuePort: OfflineQueuePersistencePort = {
      ...crossTenantQueuePort,
      async loadOperationRecord() {
        return {
          status: 'found',
          record: { ...item, taskId: asWarehouseTaskId('task-different'), status: 'acknowledged' },
        };
      },
    };

    const mismatchRes = await evaluateOfflineOperationReplay(
      {
        tenantContext: makeTc(),
        principal: makePrincipal(),
        warehouseAccessGrant: makeGrant(),
        item,
        currentServerTaskVersion: 2,
        currentServerTaskStatus: WarehouseTaskStatus.Assigned,
        replayAttemptedAtUtc: '2026-12-27T10:05:00Z',
        reconciliationEvidenceRefId: null,
      },
      newIdemPort,
      mismatchedTaskQueuePort,
    );
    assert.equal(mismatchRes.allowed, false);
    assert.equal(mismatchRes.code, OfflineReplayErrorCode.PayloadConflict);
  });

  it('3. enforces P7.05 cross-tenant, SoD self-approval, NO_AI, stale version, and ambiguous commit recovery', () => {
    const selfSod = evaluateWarehouseCommandAuthAndSoD({
      tenantContext: makeTc(),
      principal: makePrincipal(),
      targetTenantId: TENANT_A,
      warehouseId: WH_A,
      warehouseAccessGrant: makeGrant(),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      isStateMutating: true,
      sodOperation: WarehouseSodOperation.CycleCountAdjustment,
      initiatorActorId: ACTOR_1,
      approvalRefId: 'apr-1',
    });
    assert.equal(selfSod.allowed, false);
    assert.equal(selfSod.code, WarehouseReliabilityErrorCode.SodViolation);

    const aiMutate = evaluateWarehouseCommandAuthAndSoD({
      tenantContext: makeTc(),
      principal: makePrincipal(ACTOR_AI, [WAREHOUSE_PERMISSIONS.UPDATE], ActorKind.AiAgent),
      targetTenantId: TENANT_A,
      warehouseId: WH_A,
      warehouseAccessGrant: makeGrant(),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      isStateMutating: true,
    });
    assert.equal(aiMutate.allowed, false);
    assert.equal(aiMutate.code, WarehouseReliabilityErrorCode.AiMutationForbidden);

    const stale = evaluateOptimisticVersionCheck(1, 2);
    assert.equal(stale.valid, false);
    assert.equal(stale.code, WarehouseReliabilityErrorCode.VersionConflict);

    const ambiguous = classifyTransactionFailureForRecovery({
      ok: false,
      code: 'COMMIT_FAILED',
      message: 'Connection dropped during commit',
      rolledBack: false,
      connectionDiscarded: true,
      retryable: true,
      attempts: 1,
      driverKind: 'controlled_test_double',
      atomicityClaim: 'controlled_test_double_only',
      realPostgresVerified: false,
      cause: new Error('socket closed'),
    });
    assert.equal(ambiguous.directive, 'reconcile_before_resend');
    assert.equal(ambiguous.autoRetryAllowed, false);
    assert.equal(ambiguous.reconciliationRequired, true);
    assert.equal(ambiguous.code, WarehouseReliabilityErrorCode.CommitAmbiguous);
  });

  it('4. blocks transfer in-transit double-counting and returned/quarantined/expired/damaged stock pickability + financial actions', () => {
    const inTransitDoubleCount = validateInTransitNoDoubleCount({
      totalSystemOnHandQtyScaled: '1000',
      sourceAvailableQtyScaled: '700',
      destinationAvailableQtyScaled: '200',
      inTransitQtyScaled: '300',
      atpQtyScaled: '900',
      inTransitIncludedInSourceAvailable: false,
      inTransitIncludedInDestinationAvailable: false,
      inTransitIncludedInAtp: false,
    });
    assert.equal(inTransitDoubleCount.valid, false);
    assert.equal(inTransitDoubleCount.code, TransferGovErrorCode.InTransitDoubleCount);

    const inTransitInAtp = validateInTransitNoDoubleCount({
      totalSystemOnHandQtyScaled: '1000',
      sourceAvailableQtyScaled: '500',
      destinationAvailableQtyScaled: '200',
      inTransitQtyScaled: '300',
      atpQtyScaled: '700',
      inTransitIncludedInSourceAvailable: false,
      inTransitIncludedInDestinationAvailable: false,
      inTransitIncludedInAtp: true,
    });
    assert.equal(inTransitInAtp.valid, false);
    assert.equal(inTransitInAtp.code, TransferGovErrorCode.InTransitDoubleCount);

    assert.equal(
      evaluateFefoBatchEligibility({
        batchLifecycleStatus: BatchLifecycleStatus.Quarantined,
        condition: 'saleable_active',
        referenceBusinessDateIso: '2026-12-27',
        expiryDate: '2027-06-01',
      }).pickable,
      false,
    );
    assert.equal(
      evaluateFefoBatchEligibility({
        batchLifecycleStatus: BatchLifecycleStatus.Active,
        condition: 'saleable_active',
        referenceBusinessDateIso: '2026-12-27',
        expiryDate: '2026-12-20',
      }).pickable,
      false,
    );

    // Even inspected saleable returns stay blocked pending P6-OD-07 & posting gate
    const inspectedReturn = evaluateReturnedStockPickability({
      classification: 'saleable',
      uninspectedQtyScaled: '0',
      batchLifecycleStatus: BatchLifecycleStatus.Active,
      referenceBusinessDateIso: '2026-12-27',
      expiryDate: '2027-06-01',
    });
    assert.equal(inspectedReturn.pickable, false);
    assert.equal(inspectedReturn.code, ReturnGovErrorCode.PolicyGateBlocked);

    const quarantinedReturn = evaluateReturnedStockPickability({
      classification: 'quarantine',
      uninspectedQtyScaled: '0',
      batchLifecycleStatus: BatchLifecycleStatus.Quarantined,
      referenceBusinessDateIso: '2026-12-27',
      expiryDate: '2027-06-01',
    });
    assert.equal(quarantinedReturn.pickable, false);
    assert.equal(quarantinedReturn.code, ReturnGovErrorCode.QuarantinedPickableForbidden);

    // Financial actions permanently forbidden in warehouse
    for (const action of ['refund', 'credit_note', 'supplier_settlement'] as const) {
      const fin = rejectFinancialMutationInWarehouse(action);
      assert.equal(fin.allowed, false);
      assert.equal(fin.code, ReturnGovErrorCode.FinancialMutationForbidden);
    }
  });

  it('5. preserves P7.17 bucket anti-double-counting and P7.18 posting-gate/fail-closed defaults', async () => {
    const inverted = computeWarehouseCommandCentreSnapshot({
      tenantContext: makeTc(),
      principal: makePrincipal(),
      warehouseAccessGrant: makeGrant([WH_A]),
      targetTenantId: TENANT_A,
      requestedWarehouseIds: [WH_A],
      evaluationTimeUtc: '2026-12-27T12:00:00Z',
      maxFreshnessAgeSecondsPolicy: 300,
      tasksSource: {
        sourceId: 't-src',
        tenantId: TENANT_A,
        availability: 'unavailable',
        snapshotId: null,
        snapshotVersion: null,
        lastVerifiedUpdatedAtUtc: null,
        conflictingSnapshotDetected: false,
        isAuthoritativeLiveDb: false,
        records: null,
      },
      exceptionsSource: {
        sourceId: 'e-src',
        tenantId: TENANT_A,
        availability: 'available',
        snapshotId: 's-1',
        snapshotVersion: 1,
        lastVerifiedUpdatedAtUtc: '2026-12-27T11:58:00Z',
        conflictingSnapshotDetected: false,
        isAuthoritativeLiveDb: false,
        records: [],
      },
      quantitiesSource: {
        sourceId: 'q-src',
        tenantId: TENANT_A,
        availability: 'available',
        snapshotId: 's-1',
        snapshotVersion: 1,
        lastVerifiedUpdatedAtUtc: '2026-12-27T11:58:00Z',
        conflictingSnapshotDetected: false,
        isAuthoritativeLiveDb: false,
        records: [
          {
            projectionId: 'p-1',
            tenantId: TENANT_A,
            warehouseId: WH_A,
            productId: PROD_1,
            reservedQtyScaled: '100',
            allocatedQtyScaled: '150', // violates allocated <= reserved
            pickedQtyScaled: '50',
            stagedQtyScaled: '10',
            inTransitQtyScaled: '0',
            quarantinedQtyScaled: '0',
            damagedQtyScaled: '0',
            overlapFlagDetected: false,
          },
        ],
      },
    });
    assert.equal(inverted.ok, false);
    assert.equal(inverted.code, CommandCentreErrorCode.BucketDoubleCount);

    const wfgDefault = await evaluateTaskAssignmentGovernance({
      operationType: 'assign',
      operationId: 'op-1',
      correlationId: 'c-1',
      tenantContext: makeTc(),
      principal: makePrincipal(),
      targetTenantId: TENANT_A,
      warehouseAccessGrant: makeGrant([WH_A]),
      task: {
        taskId: TASK_1,
        tenantId: TENANT_A,
        warehouseId: WH_A,
        taskKind: WarehouseTaskKind.Pick,
        status: WarehouseTaskStatus.Open,
        currentAssigneeId: null,
        version: 1,
      },
      expectedTaskVersion: 1,
      targetWorkerId: 'w-1',
      reason: null,
      requiredSupervisorApproval: false,
      expectedSupervisorRoleId: null,
      approvalRequestId: null,
      capacityPolicy: null,
      workloadSnapshot: { availability: 'unavailable', sourceId: 'wl-1', records: null },
      occurredAtUtc: '2026-12-27T12:00:00Z',
      auditEventId: 'aud-1',
      idempotencyKey: null,
    });
    assert.equal(wfgDefault.allowed, false);
    assert.equal(wfgDefault.code, WorkforceGovernanceErrorCode.AuthorizationAdapterUnavailable);
    assert.equal(wfgDefault.warehousePostingEnabled, false);
    assert.equal(wfgDefault.stockMutated, false);
    assert.equal(wfgDefault.auditDurablyRecorded, false);
  });

  it('6. verifies honest readiness and posting-gate preservation across all P7.07–P7.18 modules', () => {
    const receiving = inspectReceivingReadiness();
    const putaway = inspectPutawayReadiness();
    const visibility = inspectLocationVisibilityReadiness();
    const picking = inspectPickingReadiness();
    const packing = inspectPackingDispatchReadiness();
    const transfer = inspectTransferGovernanceReadiness();
    const quality = inspectQualityGovernanceReadiness();
    const cycleCount = inspectCycleCountGovernanceReadiness();
    const returns = inspectReturnGovernanceReadiness();
    const offline = inspectOfflineReplayReadiness();
    const commandCentre = inspectCommandCentreReadiness();
    const workforce = inspectWorkforceGovernanceReadiness();

    assert.equal(receiving.nonClaims.enablesWarehousePosting, false);
    assert.equal(putaway.nonClaims.enablesWarehousePosting, false);
    assert.equal(visibility.nonClaims.enablesWarehousePosting, false);
    assert.equal(picking.nonClaims.enablesWarehousePosting, false);
    assert.equal(packing.nonClaims.enablesWarehousePosting, false);
    assert.equal(transfer.nonClaims.enablesWarehousePosting, false);
    assert.equal(quality.nonClaims.enablesWarehousePosting, false);
    assert.equal(cycleCount.nonClaims.enablesWarehousePosting, false);
    assert.equal(returns.nonClaims.enablesWarehousePosting, false);
    assert.equal(offline.queueDurable, false);
    assert.equal(offline.nonClaims.enablesWarehousePosting, false);
    assert.equal(commandCentre.nonClaims.liveDatabaseBacked, false);
    assert.equal(commandCentre.nonClaims.enablesWarehousePosting, false);
    assert.equal(workforce.auditSinkDurable, false);
    assert.equal(workforce.nonClaims.enablesWarehousePosting, false);
    // Keep WH_B referenced intentionally
    assert.notEqual(WH_A, WH_B);
  });

  it('7. passes global static purity & authority hygiene scan across all 34 P7 modules', () => {
    const root = process.cwd();
    const serverFiles = readdirSync(join(root, 'server/warehouse'))
      .filter((f) => f.endsWith('.ts'))
      .map((f) => resolve(root, 'server/warehouse', f));
    const sharedFiles = readdirSync(join(root, 'src/shared'))
      .filter((f) => f.startsWith('warehouse') && f.endsWith('.ts'))
      .map((f) => resolve(root, 'src/shared', f));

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
      'console.log',
      'enablesWarehousePosting: true',
      'warehousePostingEnabled: true',
      'stockMutated: true',
      'reservationMutated: true',
      'demandMutated: true',
      'financialMutated: true',
      'mutatesStockLedger: true',
      'derivesAuthoritativeStockBalances: true',
    ];

    for (const filePath of [...serverFiles, ...sharedFiles]) {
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
