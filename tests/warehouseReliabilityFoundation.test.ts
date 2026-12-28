/**
 * P7.05 — Focused Adversarial & Contract Tests for Shared Transactions,
 * Security, Tenant Isolation, SoD, Durable Idempotency, Immutable Audit,
 * Transactional Outbox, Lock Ordering & Failure Recovery Foundation.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createBlockedPostgresUnitOfWork, type UowFailureResult } from '../server/db/unitOfWork.ts';
import type { LedgerLockKey } from '../server/modules/core-distribution/inventory/repository.ts';
import {
  UnavailableAuditSinkAdapter,
  UnavailableDurableIdempotencyAdapter,
  UnavailableTransactionalOutboxAdapter,
  WarehouseReliabilityCoordinator,
  buildWarehouseAuditEvent,
  buildWarehouseCanonicalLockPlan,
  classifyTransactionFailureForRecovery,
  computeCanonicalRequestFingerprintSha256,
  evaluateIdempotencyDecision,
  evaluateOptimisticVersionCheck,
  evaluateWarehouseCommandAuthAndSoD,
  scanUntrustedInput,
  validateOutboxTransition,
} from '../server/warehouse/reliabilityFoundation.ts';
import { ActorKind, type AuthPrincipal, type TenantContext } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { WAREHOUSE_PERMISSIONS, asWarehouseId } from '../src/shared/warehouse.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WAREHOUSE_RELIABILITY_NON_CLAIMS,
  WarehouseReliabilityErrorCode,
  WarehouseSodOperation,
  type DurableIdempotencyRecord,
  type IdempotencyPersistencePort,
  type TransactionalOutboxRecord,
} from '../src/shared/warehouseReliabilityContracts.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const UNVERIFIED_TENANT: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'header_unverified',
});

const HUMAN_MANAGER: AuthPrincipal = Object.freeze({
  actorId: 'user-mgr-1',
  actorKind: ActorKind.HumanUser,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['warehouse_manager']),
  permissions: Object.freeze([WAREHOUSE_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.UPDATE]),
});

const AI_PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'ai-agent-1',
  actorKind: ActorKind.AiAgent,
  tenantId: 'tenant-alpha',
  roleIds: Object.freeze(['assistant']),
  permissions: Object.freeze([WAREHOUSE_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.UPDATE]),
});

const WH_1 = asWarehouseId('wh-main');
const WH_2 = asWarehouseId('wh-north');
const WH_3 = asWarehouseId('wh-denied');

const GRANT_1_2: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: 'tenant-alpha',
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_1, WH_2]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

function makeIdemRecord(overrides: Partial<DurableIdempotencyRecord> = {}): DurableIdempotencyRecord {
  const fp = computeCanonicalRequestFingerprintSha256('warehouse.receive', { qty: '1000', sku: 'A' });
  assert.equal(fp.ok, true);
  return {
    tenantId: 'tenant-alpha',
    operationType: 'warehouse.receive',
    idempotencyKey: 'idem-001',
    requestHashSha256: fp.digestSha256,
    status: 'completed',
    operationId: 'op-001',
    responseSummaryJson: '{"ok":true}',
    createdAtUtc: '2026-12-26T10:00:00Z',
    updatedAtUtc: '2026-12-26T10:00:01Z',
    expiresAtUtc: '2026-12-27T10:00:00Z',
    ...overrides,
  };
}

function makeFakeIdemPort(
  lookupResult: Awaited<ReturnType<IdempotencyPersistencePort['lookup']>>,
): IdempotencyPersistencePort {
  return {
    adapterKind: 'controlled_test_double',
    durable: false,
    crossProcessSafe: false,
    realPostgresVerified: false,
    async lookup() {
      return lookupResult;
    },
  };
}

function makeOutboxRecord(overrides: Partial<TransactionalOutboxRecord> = {}): TransactionalOutboxRecord {
  return {
    outboxId: 'outbox-1',
    tenantId: 'tenant-alpha',
    eventType: 'warehouse.receiving.drafted',
    schemaVersion: 1,
    correlationId: 'corr-1',
    idempotencyKey: 'idem-1',
    payloadDigestSha256: 'a'.repeat(64),
    status: 'pending',
    attemptCount: 0,
    maxAttempts: 3,
    nextAttemptAtUtc: null,
    createdAtUtc: '2026-12-26T10:00:00Z',
    requiresSameTxAsDomainWrite: true,
    durablyRecorded: false,
    ...overrides,
  };
}

describe('P7.05 — Shared Transactions, Security, Audit, Idempotency & Reliability', () => {
  describe('Canonical authority map, non-claims & blockers', () => {
    it('preserves sole P3.3/P3.5/P6 authorities and honest non-claims', () => {
      assert.equal(WAREHOUSE_AUTHORITY_MAP.soleStockAuthority, 'P3.3_StockLedgerService');
      assert.equal(WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority, 'P3.5_ReservationLifecycleService');
      assert.equal(WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority, 'P6_SalesOrderManagement');
      assert.equal(WAREHOUSE_AUTHORITY_MAP.sharedTransactionCoordinator, 'P6.07_TransactionalUnitOfWork');
      assert.equal(WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');

      assert.equal(WAREHOUSE_RELIABILITY_NON_CLAIMS.realPostgresVerified, false);
      assert.equal(WAREHOUSE_RELIABILITY_NON_CLAIMS.durableIdempotencyVerified, false);
      assert.equal(WAREHOUSE_RELIABILITY_NON_CLAIMS.crossProcessIdempotencyVerified, false);
      assert.equal(WAREHOUSE_RELIABILITY_NON_CLAIMS.durableAuditVerified, false);
      assert.equal(WAREHOUSE_RELIABILITY_NON_CLAIMS.durableOutboxVerified, false);
      assert.equal(WAREHOUSE_RELIABILITY_NON_CLAIMS.productionAuthVerified, false);
      assert.equal(WAREHOUSE_RELIABILITY_NON_CLAIMS.rbacMatrixRatified, false);
      assert.equal(WAREHOUSE_RELIABILITY_NON_CLAIMS.warehousePostingEnabled, false);
      assert.equal(Object.isFrozen(WAREHOUSE_RELIABILITY_BLOCKERS), true);
      assert.equal(WAREHOUSE_RELIABILITY_BLOCKERS.length >= 10, true);
    });
  });

  describe('Security, Tenant Isolation, Warehouse Scope & SoD', () => {
    it('authorizes valid human principal within tenant, allowlist, and dual-warehouse transfer scope', () => {
      const res = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: TENANT_A,
        principal: HUMAN_MANAGER,
        targetTenantId: 'tenant-alpha',
        warehouseId: WH_1,
        secondaryWarehouseId: WH_2,
        warehouseAccessGrant: GRANT_1_2,
        requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
        isStateMutating: true,
        sodOperation: WarehouseSodOperation.CycleCountAdjustment,
        initiatorActorId: 'user-counter-9',
        approvalRefId: 'appr-001',
        clientPayload: { countId: 'cc-1', countedQtyScaled: '5000' },
      });
      assert.equal(res.allowed, true);
      assert.equal(res.sodChecked, true);
      assert.deepEqual(res.authorizedWarehouseIds, [WH_1, WH_2]);
      assert.equal(res.productionAuthVerified, false);
      assert.equal(res.rbacMatrixRatified, false);
      assert.equal(Object.isFrozen(res), true);
    });

    it('denies header_unverified tenant context and cross-tenant principal/target/grant', () => {
      const unverified = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: UNVERIFIED_TENANT,
        principal: HUMAN_MANAGER,
        targetTenantId: 'tenant-alpha',
        warehouseId: WH_1,
        warehouseAccessGrant: GRANT_1_2,
        requiredPermission: WAREHOUSE_PERMISSIONS.READ,
        isStateMutating: false,
      });
      assert.equal(unverified.allowed, false);
      assert.equal(unverified.code, WarehouseReliabilityErrorCode.UnverifiedTenantContext);

      const crossTenant = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: TENANT_A,
        principal: HUMAN_MANAGER,
        targetTenantId: 'tenant-beta',
        warehouseId: WH_1,
        warehouseAccessGrant: GRANT_1_2,
        requiredPermission: WAREHOUSE_PERMISSIONS.READ,
        isStateMutating: false,
      });
      assert.equal(crossTenant.allowed, false);
      assert.equal(crossTenant.code, WarehouseReliabilityErrorCode.CrossTenantDenied);

      const crossGrant = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: TENANT_A,
        principal: HUMAN_MANAGER,
        targetTenantId: 'tenant-alpha',
        warehouseId: WH_1,
        warehouseAccessGrant: { ...GRANT_1_2, tenantId: 'tenant-beta' },
        requiredPermission: WAREHOUSE_PERMISSIONS.READ,
        isStateMutating: false,
      });
      assert.equal(crossGrant.allowed, false);
      assert.equal(crossGrant.code, WarehouseReliabilityErrorCode.CrossTenantDenied);
    });

    it('rejects client-forged tenant, actor, role, permission, and bypass claims in nested payloads', () => {
      for (const forged of [
        { tenantId: 'tenant-beta' },
        { nested: { actorId: 'admin-root' } },
        { nested: { roleIds: ['owner'] } },
        { nested: { permissions: ['core-distribution:warehouse:update'] } },
        { bypassSod: true },
        { isApproved: true },
        { overrideAiGuard: true },
        { enableWarehousePosting: true },
      ]) {
        const res = evaluateWarehouseCommandAuthAndSoD({
          tenantContext: TENANT_A,
          principal: HUMAN_MANAGER,
          targetTenantId: 'tenant-alpha',
          warehouseId: WH_1,
          warehouseAccessGrant: GRANT_1_2,
          requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
          isStateMutating: true,
          clientPayload: forged,
        });
        assert.equal(res.allowed, false, `Expected forged claim ${JSON.stringify(forged)} to fail`);
        assert.equal(res.code, WarehouseReliabilityErrorCode.ForgedClientClaim);
      }
    });

    it('blocks AI agent mutations even when carrying permissions, and denies missing/unauthorized warehouse grant', () => {
      const aiMut = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: TENANT_A,
        principal: AI_PRINCIPAL,
        targetTenantId: 'tenant-alpha',
        warehouseId: WH_1,
        warehouseAccessGrant: GRANT_1_2,
        requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
        isStateMutating: true,
      });
      assert.equal(aiMut.allowed, false);
      assert.equal(aiMut.code, WarehouseReliabilityErrorCode.AiMutationForbidden);

      const noGrant = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: TENANT_A,
        principal: HUMAN_MANAGER,
        targetTenantId: 'tenant-alpha',
        warehouseId: WH_1,
        warehouseAccessGrant: null,
        requiredPermission: WAREHOUSE_PERMISSIONS.READ,
        isStateMutating: false,
      });
      assert.equal(noGrant.allowed, false);
      assert.equal(noGrant.code, WarehouseReliabilityErrorCode.WarehouseAccessUnavailable);

      const deniedSecondary = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: TENANT_A,
        principal: HUMAN_MANAGER,
        targetTenantId: 'tenant-alpha',
        warehouseId: WH_1,
        secondaryWarehouseId: WH_3,
        warehouseAccessGrant: GRANT_1_2,
        requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
        isStateMutating: true,
      });
      assert.equal(deniedSecondary.allowed, false);
      assert.equal(deniedSecondary.code, WarehouseReliabilityErrorCode.WarehouseAccessDenied);
    });

    it('enforces Separation of Duties (no self-approval) and requires approvalRefId', () => {
      const selfApprove = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: TENANT_A,
        principal: HUMAN_MANAGER,
        targetTenantId: 'tenant-alpha',
        warehouseId: WH_1,
        warehouseAccessGrant: GRANT_1_2,
        requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
        isStateMutating: true,
        sodOperation: WarehouseSodOperation.QuarantineRelease,
        initiatorActorId: HUMAN_MANAGER.actorId,
        approvalRefId: 'appr-1',
      });
      assert.equal(selfApprove.allowed, false);
      assert.equal(selfApprove.code, WarehouseReliabilityErrorCode.SodViolation);

      const missingApproval = evaluateWarehouseCommandAuthAndSoD({
        tenantContext: TENANT_A,
        principal: HUMAN_MANAGER,
        targetTenantId: 'tenant-alpha',
        warehouseId: WH_1,
        warehouseAccessGrant: GRANT_1_2,
        requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
        isStateMutating: true,
        sodOperation: WarehouseSodOperation.FefoOverride,
        initiatorActorId: 'user-picker-2',
        approvalRefId: null,
      });
      assert.equal(missingApproval.allowed, false);
      assert.equal(missingApproval.code, WarehouseReliabilityErrorCode.MissingApprovalEvidence);
    });
  });

  describe('SHA-256 request fingerprinting & durable idempotency semantics', () => {
    it('computes identical SHA-256 digests regardless of object key order and rejects hostile inputs', () => {
      const a = computeCanonicalRequestFingerprintSha256('warehouse.receive', { b: 2, a: 1, z: { y: 1, x: 2 } });
      const b = computeCanonicalRequestFingerprintSha256('warehouse.receive', { z: { x: 2, y: 1 }, a: 1, b: 2 });
      assert.equal(a.ok, true);
      assert.equal(b.ok, true);
      assert.equal(a.digestSha256, b.digestSha256);
      assert.match(a.digestSha256, /^[a-f0-9]{64}$/);

      const c = computeCanonicalRequestFingerprintSha256('warehouse.receive', { a: 1, b: 3, z: { x: 2, y: 1 } });
      assert.equal(c.ok, true);
      assert.notEqual(a.digestSha256, c.digestSha256);

      const badFloat = computeCanonicalRequestFingerprintSha256('warehouse.receive', { x: Number.NaN });
      assert.equal(badFloat.ok, false);

      const polluted = JSON.parse('{"a":1,"__proto__":{"polluted":true}}');
      const scanRes = scanUntrustedInput(polluted);
      assert.equal(scanRes.ok, false);
      assert.equal(scanRes.code, WarehouseReliabilityErrorCode.HostileInput);
    });

    it('handles new, replay, payload mismatch, in-progress, commit_ambiguous, cross-tenant, and unavailable', async () => {
      const fp = computeCanonicalRequestFingerprintSha256('warehouse.receive', { qty: '1000', sku: 'A' });
      assert.equal(fp.ok, true);
      const id = {
        tenantId: 'tenant-alpha',
        operationType: 'warehouse.receive',
        idempotencyKey: 'idem-001',
        requestHashSha256: fp.digestSha256,
      };

      const unavail = await evaluateIdempotencyDecision(new UnavailableDurableIdempotencyAdapter(), id);
      assert.equal(unavail.kind, 'persistence_unavailable');
      assert.equal(unavail.allowExecution, false);

      const fresh = await evaluateIdempotencyDecision(makeFakeIdemPort({ status: 'not_found' }), id);
      assert.equal(fresh.kind, 'new_execution');
      assert.equal(fresh.allowExecution, true);

      const replay = await evaluateIdempotencyDecision(
        makeFakeIdemPort({ status: 'found', record: makeIdemRecord({ status: 'completed' }) }),
        id,
      );
      assert.equal(replay.kind, 'replay_completed');
      assert.equal(replay.allowExecution, false);

      const mismatch = await evaluateIdempotencyDecision(
        makeFakeIdemPort({ status: 'found', record: makeIdemRecord({ requestHashSha256: 'f'.repeat(64) }) }),
        id,
      );
      assert.equal(mismatch.kind, 'conflict_payload_mismatch');
      assert.equal(mismatch.allowExecution, false);
      assert.equal(mismatch.code, WarehouseReliabilityErrorCode.IdempotencyPayloadConflict);

      const inProg = await evaluateIdempotencyDecision(
        makeFakeIdemPort({ status: 'found', record: makeIdemRecord({ status: 'in_progress' }) }),
        id,
      );
      assert.equal(inProg.kind, 'in_progress_concurrent');
      assert.equal(inProg.allowExecution, false);

      const ambiguous = await evaluateIdempotencyDecision(
        makeFakeIdemPort({ status: 'found', record: makeIdemRecord({ status: 'commit_ambiguous' }) }),
        id,
      );
      assert.equal(ambiguous.kind, 'ambiguous_outcome_reconciliation_required');
      assert.equal(ambiguous.allowExecution, false);
      assert.equal(ambiguous.autoRetryAllowed, false);
      assert.equal(ambiguous.reconciliationRequired, true);

      const crossTenant = await evaluateIdempotencyDecision(
        makeFakeIdemPort({ status: 'found', record: makeIdemRecord({ tenantId: 'tenant-beta' }) }),
        id,
      );
      assert.equal(crossTenant.kind, 'cross_tenant_denied');
      assert.equal(crossTenant.allowExecution, false);
    });
  });

  describe('Immutable audit events & transactional outbox transitions', () => {
    it('builds frozen audit event with durablyRecorded=false and blocks secret/PII leakage', () => {
      const okEv = buildWarehouseAuditEvent({
        auditEventId: 'aud-1',
        tenantId: 'tenant-alpha',
        warehouseId: WH_1,
        actorId: HUMAN_MANAGER.actorId,
        actorKind: ActorKind.HumanUser,
        operationType: 'warehouse.receive',
        operationId: 'op-1',
        idempotencyKey: 'idem-1',
        correlationId: 'corr-1',
        subjectType: 'receiving_session',
        subjectId: 'grn-1',
        outcome: 'blocked_mutation',
        rejectionCode: 'WAREHOUSE_POSTING_DISABLED',
        approvalRefId: null,
        ledgerTransactionId: null,
        occurredAtUtc: '2026-12-26T10:00:00Z',
        sanitizedSummary: 'Blocked mutation while WAREHOUSE_POSTING_DISABLED active.',
        metadata: { warehouseCode: 'MAIN', lineCount: 2 },
      });
      assert.equal(okEv.ok, true);
      assert.equal(okEv.event.durablyRecorded, false);
      assert.equal(okEv.event.isTamperEvidentDbBacked, false);
      assert.equal(okEv.event.secretRedactionApplied, true);
      assert.equal(Object.isFrozen(okEv.event), true);

      const leakKey = buildWarehouseAuditEvent({
        auditEventId: 'aud-2',
        tenantId: 'tenant-alpha',
        warehouseId: WH_1,
        actorId: HUMAN_MANAGER.actorId,
        actorKind: ActorKind.HumanUser,
        operationType: 'warehouse.receive',
        operationId: 'op-2',
        idempotencyKey: 'idem-2',
        correlationId: 'corr-2',
        subjectType: 'receiving_session',
        subjectId: 'grn-2',
        outcome: 'denied',
        rejectionCode: 'DENIED',
        approvalRefId: null,
        ledgerTransactionId: null,
        occurredAtUtc: '2026-12-26T10:00:00Z',
        sanitizedSummary: 'Denied attempt.',
        metadata: { Authorization: 'something' },
      });
      assert.equal(leakKey.ok, false);
      assert.equal(leakKey.code, WarehouseReliabilityErrorCode.SensitiveDataLeakBlocked);

      const leakBearer = buildWarehouseAuditEvent({
        auditEventId: 'aud-3',
        tenantId: 'tenant-alpha',
        warehouseId: WH_1,
        actorId: HUMAN_MANAGER.actorId,
        actorKind: ActorKind.HumanUser,
        operationType: 'warehouse.receive',
        operationId: 'op-3',
        idempotencyKey: 'idem-3',
        correlationId: 'corr-3',
        subjectType: 'receiving_session',
        subjectId: 'grn-3',
        outcome: 'denied',
        rejectionCode: 'DENIED',
        approvalRefId: null,
        ledgerTransactionId: null,
        occurredAtUtc: '2026-12-26T10:00:00Z',
        sanitizedSummary: 'Failed with Bearer abcdefghijklmnopqrstuvwxyz',
      });
      assert.equal(leakBearer.ok, false);
      assert.equal(leakBearer.code, WarehouseReliabilityErrorCode.SensitiveDataLeakBlocked);
    });

    it('enforces legal outbox delivery transitions and unavailable adapters report durable=false', async () => {
      const pending = makeOutboxRecord();
      const leased = validateOutboxTransition(pending, 'leased', null);
      assert.equal(leased.ok, true);
      assert.equal(leased.record.attemptCount, 1);

      const retry = validateOutboxTransition(leased.record, 'retry_scheduled', '2026-12-26T10:05:00Z');
      assert.equal(retry.ok, true);

      const published = validateOutboxTransition(leased.record, 'published', null);
      assert.equal(published.ok, true);
      assert.equal(published.record.nextAttemptAtUtc, null);

      const illegalFromPublished = validateOutboxTransition(published.record, 'leased', null);
      assert.equal(illegalFromPublished.ok, false);
      assert.equal(illegalFromPublished.code, WarehouseReliabilityErrorCode.InvalidOutboxTransition);

      const exceeded = validateOutboxTransition(
        makeOutboxRecord({ status: 'retry_scheduled', attemptCount: 3, maxAttempts: 3 }),
        'leased',
        null,
      );
      assert.equal(exceeded.ok, false);

      const auditUnavailable = await new UnavailableAuditSinkAdapter().append();
      assert.equal(auditUnavailable.ok, false);
      assert.equal(auditUnavailable.durablyRecorded, false);

      const outboxUnavailable = await new UnavailableTransactionalOutboxAdapter().enqueueInSameTransaction();
      assert.equal(outboxUnavailable.ok, false);
      assert.equal(outboxUnavailable.durablyRecorded, false);
    });
  });

  describe('Canonical lock order, optimistic versioning, recovery & coordinator gate', () => {
    it('places P7 operational locks strictly between P6.07 tier 5 and P3.3/P6.07 tier 6', () => {
      const ledgerLocks: LedgerLockKey[] = [
        { scope: 'batch', tenantId: 'tenant-alpha', resourceId: 'b-1' },
        { scope: 'product', tenantId: 'tenant-alpha', resourceId: 'p-1' },
        { scope: 'idempotency', tenantId: 'tenant-alpha', resourceId: 'idem-1' },
      ];
      const res = buildWarehouseCanonicalLockPlan({
        tenantId: 'tenant-alpha',
        canonicalLocks: [
          { scope: 'reservation', resourceId: 'res-1' },
          { scope: 'approval', resourceId: 'appr-1' },
        ],
        ledgerLocks,
        operationalLocks: [
          { scope: 'warehouse_task', tenantId: 'tenant-alpha', resourceId: 'task-1' },
          { scope: 'warehouse_document', tenantId: 'tenant-alpha', resourceId: 'doc-1' },
          { scope: 'warehouse_document', tenantId: 'tenant-alpha', resourceId: 'doc-1' },
        ],
      });
      assert.equal(res.ok, true);
      assert.deepEqual(
        res.plan.preOperationalCanonicalLocks.map((l) => l.scope),
        ['idempotency', 'approval', 'reservation'],
      );
      assert.deepEqual(
        res.plan.operationalLocks.map((l) => l.scope),
        ['warehouse_document', 'warehouse_task'],
      );
      assert.deepEqual(
        res.plan.ledgerTierCanonicalLocks.map((l) => l.scope),
        ['product', 'batch'],
      );

      const crossTenantLock = buildWarehouseCanonicalLockPlan({
        tenantId: 'tenant-alpha',
        operationalLocks: [{ scope: 'cycle_count', tenantId: 'tenant-beta', resourceId: 'cc-1' }],
      });
      assert.equal(crossTenantLock.ok, false);
      assert.equal(crossTenantLock.code, WarehouseReliabilityErrorCode.CrossTenantDenied);
    });

    it('enforces optimistic version checks and forbids auto-retry on ambiguous commits', () => {
      assert.equal(evaluateOptimisticVersionCheck(3, 3).valid, true);
      const stale = evaluateOptimisticVersionCheck(2, 3);
      assert.equal(stale.valid, false);
      assert.equal(stale.code, WarehouseReliabilityErrorCode.VersionConflict);

      const baseFail: UowFailureResult = {
        ok: false,
        code: 'COMMIT_FAILED',
        message: 'socket dropped during commit',
        retryable: false,
        rolledBack: false,
        connectionDiscarded: true,
        attempts: 1,
        driverKind: 'controlled_test_double',
        atomicityClaim: 'controlled_test_double_only',
        realPostgresVerified: false,
        cause: new Error('ECONNRESET'),
      };
      const ambiguousPlan = classifyTransactionFailureForRecovery(baseFail);
      assert.equal(ambiguousPlan.directive, 'reconcile_before_resend');
      assert.equal(ambiguousPlan.autoRetryAllowed, false);
      assert.equal(ambiguousPlan.reconciliationRequired, true);
      assert.equal(ambiguousPlan.code, WarehouseReliabilityErrorCode.CommitAmbiguous);

      const retryablePlan = classifyTransactionFailureForRecovery({
        ...baseFail,
        code: 'LOCK_ACQUISITION_FAILED',
        retryable: true,
        rolledBack: true,
        connectionDiscarded: false,
      });
      assert.equal(retryablePlan.directive, 'retry_safe_with_fresh_read');
      assert.equal(retryablePlan.autoRetryAllowed, true);
      assert.equal(retryablePlan.reconciliationRequired, false);

      const noDbPlan = classifyTransactionFailureForRecovery({
        ...baseFail,
        code: 'NO_AUTHORITATIVE_DATABASE',
        rolledBack: false,
        connectionDiscarded: false,
      });
      assert.equal(noDbPlan.directive, 'fail_closed_no_retry');
      assert.equal(noDbPlan.autoRetryAllowed, false);
      assert.equal(noDbPlan.code, WarehouseReliabilityErrorCode.PersistenceUnavailable);
    });

    it('coordinator reports honest readiness and blocks mutations while WAREHOUSE_POSTING_DISABLED holds', async () => {
      const coord = new WarehouseReliabilityCoordinator({
        unitOfWork: createBlockedPostgresUnitOfWork(),
      });
      const readiness = coord.inspectReadiness();
      assert.equal(readiness.unitOfWorkDriverKind, 'unconfigured_postgres');
      assert.equal(readiness.unitOfWorkAtomicityClaim, 'none_no_database');
      assert.equal(readiness.idempotencyDurable, false);
      assert.equal(readiness.idempotencyCrossProcessSafe, false);
      assert.equal(readiness.auditDurable, false);
      assert.equal(readiness.outboxDurable, false);
      assert.equal(readiness.realPostgresVerified, false);
      assert.equal(readiness.readyForProductionWrites, false);
      assert.equal(readiness.warehousePostingEnabled, false);

      const gate = await coord.evaluateGuardedMutationGate({
        auth: {
          tenantContext: TENANT_A,
          principal: HUMAN_MANAGER,
          targetTenantId: 'tenant-alpha',
          warehouseId: WH_1,
          warehouseAccessGrant: GRANT_1_2,
          requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
          isStateMutating: true,
        },
        operationId: 'op-100',
        operationType: 'warehouse.receive',
        idempotencyKey: 'idem-100',
        correlationId: 'corr-100',
        subjectType: 'receiving_session',
        subjectId: 'grn-100',
        occurredAtUtc: '2026-12-26T10:00:00Z',
        auditEventId: 'aud-100',
        payload: { qtyScaled: '1000', productId: 'prod-1' },
      });
      assert.equal(gate.allowed, false);
      assert.equal(gate.code, WarehouseReliabilityErrorCode.PostingDisabled);
      assert.match(gate.requestHashSha256 ?? '', /^[a-f0-9]{64}$/);
      assert.equal(gate.auditDurablyRecorded, false);
      assert.equal(gate.auditEvent?.durablyRecorded, false);
      assert.equal(gate.warehousePostingEnabled, false);
      assert.equal(gate.realPostgresVerified, false);
    });
  });

  describe('Static security & purity hygiene scan', () => {
    it('contains zero forbidden runtime APIs in executable lines of P7.05 modules', () => {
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
      for (const rel of [
        'src/shared/warehouseReliabilityContracts.ts',
        'server/warehouse/reliabilityFoundation.ts',
      ]) {
        const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
        const executable = content
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .split('\n')
          .filter((line) => !line.trimStart().startsWith('//'))
          .join('\n');
        for (const token of forbidden) {
          assert.equal(
            executable.includes(token),
            false,
            `Forbidden runtime token "${token}" found in executable code of ${rel}`,
          );
        }
      }
    });
  });
});
