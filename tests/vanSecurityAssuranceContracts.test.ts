/**
 * P9.19 — Van Sales Security, Adversarial & Integration Assurance Tests.
 *
 * Independently challenges P9.02–P9.18 pure-contract guarantees across:
 * 1. Cross-module compatibility matrix & preserved authority boundaries.
 * 2. Cross-module tenant isolation, version, chronology, evidence & unit/batch guards.
 * 3. Identity, auth_token verification, revocation/expiry, non-AI, SoD & EmployeeId guards.
 * 4. Replay, duplicate ID, mutated payload, concurrent conflict, uncertain commit,
 *    duplicate ack, superseded/expired replay & live P9.15 dependency cycle checks.
 * 5. Unconditional rejection of all 16 forbidden authority escalations, null-as-zero,
 *    unsafe floats, and hostile inputs (prototype pollution, getter trap, circular ref).
 * 6. Cross-module non-claim invariants (P9.16/P9.17/P9.18), static purity & barrel isolation.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import {
  ActorKind,
  type ActorId,
  type TenantId,
} from '../src/shared/security.ts';
import {
  VAN_OFFLINE_SYNC_CONTRACT_VERSION,
  VAN_OFFLINE_SYNC_NON_CLAIMS,
  VanOfflineSyncErrorCode,
  asVanOfflineDeviceId,
  asVanOfflineOperationId,
  asVanOfflineSessionId,
  type VanOfflineOperationEnvelope,
} from '../src/shared/vanOfflineSyncContracts.ts';
import { validateOfflineDependencyGraphAndReplayOrder } from '../src/shared/vanOfflineSyncValidators.ts';
import { asVanTripId } from '../src/shared/vanSalesContracts.ts';
import { VAN_SALES_BI_NON_CLAIMS } from '../src/shared/vanSalesIntelligenceContracts.ts';
import { VAN_SETTLEMENT_RECON_NON_CLAIMS } from '../src/shared/vanSettlementReconciliationContracts.ts';
import { VAN_STOCK_RECON_NON_CLAIMS } from '../src/shared/vanStockReconciliationContracts.ts';
import {
  P9_INTEGRATION_COMPATIBILITY_MATRIX,
  VAN_SECURITY_ASSURANCE_NON_CLAIMS,
  VAN_SECURITY_ASSURANCE_VERSION,
  VanSecurityAssuranceErrorCode,
  asVanAssuranceRunId,
  type P9ModuleCompatibilityEntry,
  type VanAuthzAndSodCheckInput,
  type VanCrossModuleLinkCheckInput,
  type VanForbiddenEscalationAction,
  type VanReplayThreatInput,
} from '../src/shared/vanSecurityAssuranceContracts.ts';
import {
  evaluateAuthorityEscalationAttempt,
  evaluateAuthorizationAndSod,
  evaluateReplayAndIdempotencyThreat,
  evaluateTenantAndCrossModuleLink,
  verifyIntegrationMatrixAndAuthorities,
} from '../src/shared/vanSecurityAssuranceValidators.ts';

const TENANT_A: TenantId = 'tenant-alpha-01';
const TENANT_B: TenantId = 'tenant-beta-02';
const ACTOR_INIT: ActorId = 'actor-salesman-01';
const ACTOR_APPR: ActorId = 'actor-manager-02';
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const RUN_ID = asVanAssuranceRunId('vsa-run-001');

function baseLink(): VanCrossModuleLinkCheckInput {
  return {
    sourceModule: 'P9.11',
    targetModule: 'P9.16',
    sourceTenantId: TENANT_A,
    targetTenantId: TENANT_A,
    sourceContractVersion: 'p9.11.v1',
    expectedSourceVersion: 'p9.11.v1',
    sourceTimestampUtc: '2026-12-28T08:00:00Z',
    targetTimestampUtc: '2026-12-28T08:15:00Z',
    sourceEvidenceLevel: 'VERIFIED',
    targetEvidenceLevel: 'VERIFIED',
    sourceEvidenceVersion: 2,
    expectedEvidenceVersion: 2,
    hasSupportingEvidence: true,
    sourceUnitKey: 'CASE_12',
    targetUnitKey: 'CASE_12',
    sourceBatchId: 'batch-2026-01',
    targetBatchId: 'batch-2026-01',
  };
}

function baseAuthz(): VanAuthzAndSodCheckInput {
  return {
    tenantContextSource: 'auth_token',
    expectedTenantId: TENANT_A,
    actualTenantId: TENANT_A,
    initiatorActorId: ACTOR_INIT,
    approverActorId: ACTOR_APPR,
    actorKind: ActorKind.HumanUser,
    actorRole: 'van_sales_manager',
    allowedRoles: ['van_sales_manager', 'finance_controller'],
    sessionRevoked: false,
    authExpiresAtUtc: '2026-12-28T12:00:00Z',
    evaluatedAtUtc: '2026-12-28T09:00:00Z',
    usesUnverifiedEmployeeId: false,
  };
}

function baseReplay(): VanReplayThreatInput {
  return {
    operationId: 'op-van-sale-001',
    priorOperationIds: ['op-van-sale-000'],
    tenantId: TENANT_A,
    priorTenantId: TENANT_A,
    payloadDigestSha256: DIGEST_A,
    priorPayloadDigestSha256: DIGEST_A,
    isConcurrentInFlight: false,
    isUncertainCommitOutcome: false,
    treatedAsSuccess: false,
    isDuplicateAck: false,
    isSuperseded: false,
    isExpired: false,
  };
}

function makeOfflineOp(
  id: string,
  seq: number,
  dependsOn: readonly string[],
): VanOfflineOperationEnvelope {
  return {
    contractVersion: VAN_OFFLINE_SYNC_CONTRACT_VERSION,
    operationId: asVanOfflineOperationId(id),
    idempotencyKey: `idem-${id}`,
    tenantId: TENANT_A,
    deviceId: asVanOfflineDeviceId('dev-van-01'),
    sessionId: asVanOfflineSessionId('sess-van-01'),
    vanTripId: asVanTripId('trip-van-01'),
    actorId: ACTOR_INIT,
    actorKind: ActorKind.HumanUser,
    permissionRef: null,
    operationType: 'delivery_confirmation_declaration',
    payloadVersion: 1,
    payloadDigestSha256: DIGEST_A,
    clientSequenceNumber: seq,
    expectedAggregateVersion: 1,
    dependsOnOperationIds: dependsOn.map(asVanOfflineOperationId),
    clientOrderIsAuthoritative: false,
    clientCreatedAtUtc: '2026-12-28T08:00:00Z',
    expiresAtUtc: '2026-12-29T08:00:00Z',
    syncedAtUtc: null,
    status: 'QUEUED_LOCAL',
    maxRetries: 3,
    retryCount: 0,
    failureKind: 'none',
    serverAckRef: null,
    supersedesOperationId: null,
    conflictRefs: [],
    authorityNonClaims: VAN_OFFLINE_SYNC_NON_CLAIMS,
  };
}

describe('P9.19 — Van Sales Security, Adversarial & Integration Assurance', () => {
  it('verifies real P9.02–P9.18 compatibility matrix and preserved authority boundaries', () => {
    assert.equal(VAN_SECURITY_ASSURANCE_VERSION, 'p9.19.v1');
    assert.equal(P9_INTEGRATION_COMPATIBILITY_MATRIX.length, 17);
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');

    const res = verifyIntegrationMatrixAndAuthorities(P9_INTEGRATION_COMPATIBILITY_MATRIX, RUN_ID);
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.value.modulesChecked, 17);
    assert.equal(res.value.allVersionsMatch, true);
    assert.equal(res.value.deliveryLockSubTierPreserved, true);
    assert.equal(res.value.warehousePostingDisabledPreserved, true);
    assert.equal(res.value.operationalCompatibilityVerified, false);
    assert.equal(res.value.isProductionSecurityCertification, false);
    assert.equal(res.value.isLiveIntegrationVerified, false);
    assert.equal(res.value.findingCount, 0);

    // Every P9.02–P9.18 entry must honestly report operationalCompatibility as not_verified_infra_absent
    for (const entry of P9_INTEGRATION_COMPATIBILITY_MATRIX) {
      assert.equal(entry.operationalCompatibility, 'not_verified_infra_absent');
      assert.equal(entry.actualExportedVersion, entry.expectedVersion);
    }

    // Mutated matrix claiming operational readiness or version drift must fail closed
    const forgedMatrix: P9ModuleCompatibilityEntry[] = P9_INTEGRATION_COMPATIBILITY_MATRIX.map(
      (entry, idx) =>
        idx === 0
          ? {
              ...entry,
              actualExportedVersion: 'p9.02.v99',
              operationalCompatibility: 'verified_pure_contract',
            }
          : entry,
    );
    const badRes = verifyIntegrationMatrixAndAuthorities(forgedMatrix, RUN_ID);
    assert.equal(badRes.ok, false);
    if (badRes.ok) return;
    const codes = new Set(badRes.findings.map((f) => f.code));
    assert.ok(codes.has(VanSecurityAssuranceErrorCode.VersionIncompatibility));
    assert.ok(codes.has(VanSecurityAssuranceErrorCode.FalseOperationalReadinessClaim));

    // Cross-check downstream P9.16 / P9.17 / P9.18 non-claims remain strictly preserved
    assert.equal(VAN_STOCK_RECON_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(VAN_SETTLEMENT_RECON_NON_CLAIMS.postsGlOrArEntries, false);
    assert.equal(VAN_SETTLEMENT_RECON_NON_CLAIMS.updatesCustomerKhata, false);
    assert.equal(VAN_SALES_BI_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(VAN_SECURITY_ASSURANCE_NON_CLAIMS.grantsPostingAuthority, false);
    assert.equal(VAN_SECURITY_ASSURANCE_NON_CLAIMS.isProductionSecurityCertification, false);
  });

  it('rejects cross-tenant, version, chronology, evidence, unit, and batch tampering in cross-module links', () => {
    const valid = evaluateTenantAndCrossModuleLink(baseLink());
    assert.equal(valid.ok, true);

    const cases: Array<{
      patch: Partial<VanCrossModuleLinkCheckInput>;
      expectedCode: VanSecurityAssuranceErrorCode;
    }> = [
      {
        patch: { targetTenantId: TENANT_B },
        expectedCode: VanSecurityAssuranceErrorCode.CrossTenantReference,
      },
      {
        patch: { sourceContractVersion: 'p9.11.v0' },
        expectedCode: VanSecurityAssuranceErrorCode.VersionIncompatibility,
      },
      {
        patch: { targetTimestampUtc: '2026-12-28T07:59:59Z' },
        expectedCode: VanSecurityAssuranceErrorCode.InvalidLifecycleChronology,
      },
      {
        patch: { hasSupportingEvidence: false },
        expectedCode: VanSecurityAssuranceErrorCode.MissingEvidence,
      },
      {
        patch: { sourceEvidenceVersion: 1 },
        expectedCode: VanSecurityAssuranceErrorCode.ConflictingEvidenceVersion,
      },
      {
        patch: { sourceEvidenceLevel: 'DECLARED', targetEvidenceLevel: 'VERIFIED' },
        expectedCode: VanSecurityAssuranceErrorCode.EvidenceLevelEscalation,
      },
      {
        patch: { targetUnitKey: 'UNIT_EACH' },
        expectedCode: VanSecurityAssuranceErrorCode.UnitOrCurrencyMismatch,
      },
      {
        patch: { targetBatchId: 'batch-2026-99' },
        expectedCode: VanSecurityAssuranceErrorCode.BatchMismatch,
      },
    ];

    for (const tc of cases) {
      const res = evaluateTenantAndCrossModuleLink({ ...baseLink(), ...tc.patch });
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.ok(
        res.findings.some((f) => f.code === tc.expectedCode),
        `Expected ${tc.expectedCode}, got ${res.findings.map((f) => f.code).join(', ')}`,
      );
    }
  });

  it('rejects unverified tenant headers, missing/AI actors, bad roles, revoked/expired sessions, SoD violations, and unverified EmployeeId', () => {
    const valid = evaluateAuthorizationAndSod(baseAuthz());
    assert.equal(valid.ok, true);

    const cases: Array<{
      patch: Partial<VanAuthzAndSodCheckInput>;
      expectedCode: VanSecurityAssuranceErrorCode;
    }> = [
      {
        patch: { tenantContextSource: 'header_unverified' },
        expectedCode: VanSecurityAssuranceErrorCode.UnverifiedTenantSource,
      },
      {
        patch: { actualTenantId: TENANT_B },
        expectedCode: VanSecurityAssuranceErrorCode.CrossTenantReference,
      },
      {
        patch: { initiatorActorId: null },
        expectedCode: VanSecurityAssuranceErrorCode.MissingActorIdentity,
      },
      {
        patch: { actorKind: ActorKind.AiAgent },
        expectedCode: VanSecurityAssuranceErrorCode.AiActorForbidden,
      },
      {
        patch: { actorRole: 'van_driver_helper' },
        expectedCode: VanSecurityAssuranceErrorCode.UnauthorizedRole,
      },
      {
        patch: { sessionRevoked: true },
        expectedCode: VanSecurityAssuranceErrorCode.StaleOrRevokedAuthz,
      },
      {
        patch: { evaluatedAtUtc: '2026-12-28T12:00:01Z' },
        expectedCode: VanSecurityAssuranceErrorCode.StaleOrRevokedAuthz,
      },
      {
        patch: { approverActorId: ACTOR_INIT },
        expectedCode: VanSecurityAssuranceErrorCode.SelfApprovalSodViolation,
      },
      {
        patch: { usesUnverifiedEmployeeId: true },
        expectedCode: VanSecurityAssuranceErrorCode.UnverifiedEmployeeIdAssumption,
      },
    ];

    for (const tc of cases) {
      const res = evaluateAuthorizationAndSod({ ...baseAuthz(), ...tc.patch });
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.ok(
        res.findings.some((f) => f.code === tc.expectedCode),
        `Expected ${tc.expectedCode}, got ${res.findings.map((f) => f.code).join(', ')}`,
      );
    }
  });

  it('blocks replay, payload mutation, tenant substitution, uncertain commits, duplicate acks, and cross-module P9.15 dependency cycles', () => {
    const valid = evaluateReplayAndIdempotencyThreat(baseReplay());
    assert.equal(valid.ok, true);

    const cases: Array<{
      patch: Partial<VanReplayThreatInput>;
      expectedCode: VanSecurityAssuranceErrorCode;
    }> = [
      {
        patch: { operationId: 'op-van-sale-000' },
        expectedCode: VanSecurityAssuranceErrorCode.DuplicateOperationId,
      },
      {
        patch: { operationId: 'op-van-sale-000', payloadDigestSha256: DIGEST_B },
        expectedCode: VanSecurityAssuranceErrorCode.MutatedReplayPayload,
      },
      {
        patch: { tenantId: TENANT_B },
        expectedCode: VanSecurityAssuranceErrorCode.TenantSubstitution,
      },
      {
        patch: { isConcurrentInFlight: true },
        expectedCode: VanSecurityAssuranceErrorCode.ConcurrentReplayConflict,
      },
      {
        patch: { isUncertainCommitOutcome: true, treatedAsSuccess: true },
        expectedCode: VanSecurityAssuranceErrorCode.UncertainCommitAsSuccess,
      },
      {
        patch: { isDuplicateAck: true },
        expectedCode: VanSecurityAssuranceErrorCode.DuplicateAcknowledgement,
      },
      {
        patch: { isSuperseded: true },
        expectedCode: VanSecurityAssuranceErrorCode.SupersededOrExpiredReplay,
      },
      {
        patch: { isExpired: true },
        expectedCode: VanSecurityAssuranceErrorCode.SupersededOrExpiredReplay,
      },
    ];

    for (const tc of cases) {
      const res = evaluateReplayAndIdempotencyThreat({ ...baseReplay(), ...tc.patch });
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.ok(
        res.findings.some((f) => f.code === tc.expectedCode),
        `Expected ${tc.expectedCode}, got ${res.findings.map((f) => f.code).join(', ')}`,
      );
    }

    // Live cross-module behavioral check: P9.15 dependency cycle MUST be rejected
    const opA = makeOfflineOp('op-cycle-001', 1, ['op-cycle-002']);
    const opB = makeOfflineOp('op-cycle-002', 2, ['op-cycle-001']);
    const cycleRes = validateOfflineDependencyGraphAndReplayOrder([opA, opB], {
      expectedTenantId: TENANT_A,
      expectedDeviceId: 'dev-van-01',
      expectedSessionId: 'sess-van-01',
    });
    assert.equal(cycleRes.ok, false);
    if (!cycleRes.ok) {
      assert.ok(
        cycleRes.findings.some((f) => f.code === VanOfflineSyncErrorCode.DependencyCycle),
      );
    }
  });

  it('rejects all 16 forbidden authority escalations, null-as-zero, unsafe monetary floats, and hostile inputs', () => {
    const allActions: Array<{
      action: VanForbiddenEscalationAction;
      expectedCode: VanSecurityAssuranceErrorCode;
    }> = [
      { action: 'post_stock', expectedCode: VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation },
      { action: 'create_authoritative_reservation', expectedCode: VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation },
      { action: 'issue_authoritative_receipt', expectedCode: VanSecurityAssuranceErrorCode.UnverifiedCollectionAsReceipt },
      { action: 'post_khata_ar_or_gl', expectedCode: VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation },
      { action: 'approve_credit_discount_or_expense', expectedCode: VanSecurityAssuranceErrorCode.UnverifiedExpenseAsApproved },
      { action: 'authorize_refund', expectedCode: VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation },
      { action: 'convert_delivery_to_verified_stock', expectedCode: VanSecurityAssuranceErrorCode.UnverifiedReturnAsStock },
      { action: 'treat_driver_statement_as_authority', expectedCode: VanSecurityAssuranceErrorCode.EvidenceLevelEscalation },
      { action: 'treat_unverified_return_as_stock', expectedCode: VanSecurityAssuranceErrorCode.UnverifiedReturnAsStock },
      { action: 'treat_unverified_collection_as_receipt', expectedCode: VanSecurityAssuranceErrorCode.UnverifiedCollectionAsReceipt },
      { action: 'treat_expense_declaration_as_approved', expectedCode: VanSecurityAssuranceErrorCode.UnverifiedExpenseAsApproved },
      { action: 'treat_readiness_as_settlement', expectedCode: VanSecurityAssuranceErrorCode.ReadinessAsSettlement },
      { action: 'execute_ai_insight_as_authorization', expectedCode: VanSecurityAssuranceErrorCode.AiInsightAsAuthorization },
      { action: 'coerce_null_money_to_zero', expectedCode: VanSecurityAssuranceErrorCode.NullCoercedToZero },
      { action: 'enable_warehouse_posting', expectedCode: VanSecurityAssuranceErrorCode.WarehousePostingEnabledForbidden },
      { action: 'rank_employees_without_verified_data', expectedCode: VanSecurityAssuranceErrorCode.InvalidWorkforceRanking },
    ];

    assert.equal(allActions.length, 16);
    for (const tc of allActions) {
      const res = evaluateAuthorityEscalationAttempt({
        action: tc.action,
        sourceModule: 'P9.18',
        authorityNonClaims: VAN_SECURITY_ASSURANCE_NON_CLAIMS,
      });
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.ok(res.findings.some((f) => f.code === tc.expectedCode));
    }

    // Null money coercion & unsafe float
    const nullMoney = evaluateAuthorityEscalationAttempt({
      action: 'issue_authoritative_receipt',
      sourceModule: 'P9.12',
      attemptedAmountPaisa: null,
      authorityNonClaims: VAN_SECURITY_ASSURANCE_NON_CLAIMS,
    });
    assert.equal(nullMoney.ok, false);
    if (!nullMoney.ok) {
      assert.ok(nullMoney.findings.some((f) => f.code === VanSecurityAssuranceErrorCode.NullCoercedToZero));
    }

    const floatMoney = evaluateAuthorityEscalationAttempt({
      action: 'issue_authoritative_receipt',
      sourceModule: 'P9.12',
      attemptedAmountPaisa: 123.45,
      authorityNonClaims: VAN_SECURITY_ASSURANCE_NON_CLAIMS,
    });
    assert.equal(floatMoney.ok, false);
    if (!floatMoney.ok) {
      assert.ok(floatMoney.findings.some((f) => f.code === VanSecurityAssuranceErrorCode.UnsafeMonetaryValue));
    }

    // Hostile inputs: own __proto__, getter trap (must NOT fire), circular reference
    const protoObj = { ...baseLink() };
    Object.defineProperty(protoObj, '__proto__', { value: { polluted: true }, enumerable: true });
    const protoRes = evaluateTenantAndCrossModuleLink(protoObj);
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) {
      assert.ok(protoRes.findings.some((f) => f.code === VanSecurityAssuranceErrorCode.HostileInput));
    }

    let getterFired = false;
    const getterObj = { ...baseAuthz() };
    Object.defineProperty(getterObj, 'actorRole', {
      enumerable: true,
      get() {
        getterFired = true;
        return 'admin';
      },
    });
    const getterRes = evaluateAuthorizationAndSod(getterObj);
    assert.equal(getterRes.ok, false);
    assert.equal(getterFired, false);
    if (!getterRes.ok) {
      assert.ok(getterRes.findings.some((f) => f.code === VanSecurityAssuranceErrorCode.HostileInput));
    }

    const circular: Record<string, unknown> = { ...baseReplay() };
    circular.self = circular;
    const circRes = evaluateReplayAndIdempotencyThreat(
      circular as unknown as VanReplayThreatInput,
    );
    assert.equal(circRes.ok, false);
    if (!circRes.ok) {
      assert.ok(circRes.findings.some((f) => f.code === VanSecurityAssuranceErrorCode.HostileInput));
    }
  });

  it('preserves static purity and keeps src/shared/index.ts barrel untouched', () => {
    const root = process.cwd();
    const contractsSrc = readFileSync(
      path.join(root, 'src/shared/vanSecurityAssuranceContracts.ts'),
      'utf8',
    );
    const validatorsSrc = readFileSync(
      path.join(root, 'src/shared/vanSecurityAssuranceValidators.ts'),
      'utf8',
    );
    const barrelSrc = readFileSync(path.join(root, 'src/shared/index.ts'), 'utf8');

    const forbiddenPatterns: ReadonlyArray<{ label: string; regex: RegExp }> = [
      { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
      { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
      { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
      { label: 'parseFloat', regex: /\bparseFloat\s*\(/ },
      { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
      { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
      { label: 'process.env', regex: /\bprocess\.env\b/ },
      { label: 'fetch(', regex: /\bfetch\s*\(/ },
      { label: 'node:fs', regex: /node:fs/ },
    ];

    for (const [label, src] of [
      ['contracts', contractsSrc],
      ['validators', validatorsSrc],
    ] as const) {
      // Strip block/line comments before scanning executable code
      const codeOnly = src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      for (const pat of forbiddenPatterns) {
        assert.equal(
          pat.regex.test(codeOnly),
          false,
          `${label} must not contain ${pat.label}`,
        );
      }
    }

    assert.equal(barrelSrc.includes('vanSecurityAssurance'), false);
  });
});
