import assert from 'node:assert/strict';
import test from 'node:test';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import {
  classifyInsightEvidenceUpdate,
  createInitialInsightRecord,
  deriveInsightIdentity,
  deriveInsightSourceFromRecommendation,
  evaluateInsightExpiration,
  evaluateInsightLookup,
  evaluateInsightTransition,
  INSIGHT_LIFECYCLE_NON_CLAIMS,
  INSIGHT_LIFECYCLE_PERSISTENCE_REQUIREMENTS,
  INSIGHT_LIFECYCLE_SCHEMA_VERSION,
  INSIGHT_TRANSITION_MATRIX,
  InsightLifecycleReasonCode,
  InsightLifecycleState,
  InsightTransitionAction,
  MAX_BATCH_IDS,
  MAX_HISTORY_EVENTS,
  serializeInsightLifecycleRecordForJson,
  type InsightAuthorizationContext,
  type InsightExpirationPolicy,
  type InsightSourceInput,
} from '../src/shared/insightLifecycle.ts';
import {
  RECOMMENDATION_NON_CLAIMS,
  type InventoryRecommendation,
} from '../src/shared/recommendationEngine.ts';
import {
  ActorKind,
  type PermissionCode,
  type TenantContext,
} from '../src/shared/security.ts';
import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const WH_1 = 'wh-north' as WarehouseId;
const WH_2 = 'wh-south' as WarehouseId;
const PROD_1 = 'prod-rice-5kg' as ProductId;
const PROD_2 = 'prod-oil-1l' as ProductId;
const BATCH_A = 'BATCH-2026-A' as BatchId;
const BATCH_B = 'BATCH-2026-B' as BatchId;

const T0 = '2026-06-01T10:00:00.000Z';
const T1 = '2026-06-01T11:00:00.000Z';
const T2 = '2026-06-01T12:00:00.000Z';
const T3 = '2026-06-01T13:00:00.000Z';

const TEST_PERM = `${DomainId.OperationalIntelligence}:replenishment_plan:evaluate` as PermissionCode;

function tenantCtx(tenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return {
    tenantId,
    isolationMode: 'strict_row_scoped',
    source,
  };
}

function whGrant(
  tenantId = TENANT_A,
  allowedWarehouseIds: readonly WarehouseId[] = [WH_1],
): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId,
    source: 'server_verified_allowlist',
    allowedWarehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function humanAuth(tenantId = TENANT_A, permissions: PermissionCode[] = [TEST_PERM]): InsightAuthorizationContext {
  return {
    principal: {
      actorId: 'user-ops-1',
      actorKind: ActorKind.HumanUser,
      tenantId,
      roleIds: ['ops_reviewer'],
      permissions,
    },
    requiredPermission: TEST_PERM,
  };
}

function serviceAuth(tenantId = TENANT_A): InsightAuthorizationContext {
  return {
    principal: {
      actorId: 'svc-evidence-sync',
      actorKind: ActorKind.ServiceAccount,
      tenantId,
      roleIds: ['evidence_sync'],
      permissions: [TEST_PERM],
    },
    requiredPermission: TEST_PERM,
  };
}

function aiAuth(tenantId = TENANT_A): InsightAuthorizationContext {
  return {
    principal: {
      actorId: 'ai-advisor-1',
      actorKind: ActorKind.AiAgent,
      tenantId,
      roleIds: ['ai_advisory'],
      permissions: [TEST_PERM],
    },
    requiredPermission: TEST_PERM,
  };
}

function baseSource(overrides: Partial<InsightSourceInput> = {}): InsightSourceInput {
  return {
    sourceDomain: 'p384_stock_health',
    sourceAssessmentId: 'sh-assess-001',
    sourceSchemaVersion: 'p3.8.4.v1',
    sourceAlgorithmVersion: 'stock-health-risk-v1',
    actionType: 'REVIEW_STOCKOUT_RISK',
    category: 'stock_health',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    batchIds: [BATCH_A],
    severity: 'HIGH',
    priority: 'P2_HIGH',
    dataQualityStatus: 'VALID',
    evidenceConfidence: 'HIGH',
    isForecastBased: false,
    isForecastCalibrated: false,
    title: 'Initial title text',
    rationale: 'Initial rationale text',
    evidenceRefs: [
      {
        sourceDomain: 'p384_stock_health',
        sourceAssessmentId: 'sh-assess-001',
        sourceSchemaVersion: 'p3.8.4.v1',
        sourceAlgorithmVersion: 'stock-health-risk-v1',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        batchId: BATCH_A,
        sourceFindingCodes: ['LOW_COVERAGE'],
        sourceRefIds: ['snap-001'],
        dataQualityStatus: 'VALID',
        evidenceConfidence: 'HIGH',
        isForecastBased: false,
        isForecastCalibrated: false,
        observedAt: T0,
      },
    ],
    ...overrides,
  };
}

function createActiveRecord(
  overrides: Partial<InsightSourceInput> = {},
  expirationPolicy: InsightExpirationPolicy | null = null,
) {
  const res = createInitialInsightRecord(baseSource(overrides), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: T0,
    evaluationTime: T0,
    idempotencyKey: 'create-key-1',
    expirationPolicy,
  });
  assert.equal(res.ok, true, `Expected createActiveRecord to succeed: ${res.reasonCode}`);
  assert.ok(res.record);
  return res.record;
}

const VALID_POLICY: InsightExpirationPolicy = {
  policyId: 'pol-life-1',
  policyVersion: 'v1',
  maxValidityDurationMs: 60 * 60 * 1000, // 1 hour
  validityBasis: 'from_creation',
  maxResolutionEvidenceAgeMs: 2 * 60 * 60 * 1000,
  supersedeOnMaterialChange: true,
  allowExplicitReissueFromTerminal: false,
};

test('P3.8.9 (1): identity, canonicalization, mutable-text exclusion, and collision safety', () => {
  const id1 = deriveInsightIdentity(baseSource({ title: 'Title A', rationale: 'Why A' }), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    evaluationTime: T0,
  });
  const id2 = deriveInsightIdentity(baseSource({ title: 'Completely different title', rationale: 'Why B' }), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    evaluationTime: T0,
  });
  assert.equal(id1.ok, true);
  assert.equal(id2.ok, true);
  assert.equal(id1.insightId, id2.insightId);
  assert.equal(id1.canonicalIdentityKey, id2.canonicalIdentityKey);
  assert.match(id1.insightId!, /^ins-[0-9a-f]{32}$/);

  // Batch ID order invariance
  const bOrder1 = deriveInsightIdentity(baseSource({ batchIds: [BATCH_B, BATCH_A] }), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    evaluationTime: T0,
  });
  const bOrder2 = deriveInsightIdentity(baseSource({ batchIds: [BATCH_A, BATCH_B, BATCH_A] }), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    evaluationTime: T0,
  });
  assert.equal(bOrder1.insightId, bOrder2.insightId);

  // Strict identifier validation rejects disallowed delimiter "|" inside productId
  const badDelimProd = deriveInsightIdentity(
    baseSource({
      productId: 'prod|a' as ProductId,
      warehouseId: WH_1,
      logicalIssueKey: 'x',
      evidenceRefs: [{ ...baseSource().evidenceRefs[0], productId: 'prod|a' as ProductId }],
    }),
    { trustedTenantContext: tenantCtx(), warehouseAccessGrant: whGrant(), evaluationTime: T0 },
  );
  assert.equal(badDelimProd.ok, false);
  assert.equal(badDelimProd.reasonCode, InsightLifecycleReasonCode.InvalidIdentifier);

  // Length-prefixed canonicalization prevents delimiter collision attacks across valid identifiers & keys
  const col1 = deriveInsightIdentity(
    baseSource({
      productId: 'prod-a' as ProductId,
      warehouseId: WH_1,
      logicalIssueKey: 'S6:x;y;z',
      evidenceRefs: [{ ...baseSource().evidenceRefs[0], productId: 'prod-a' as ProductId }],
    }),
    { trustedTenantContext: tenantCtx(), warehouseAccessGrant: whGrant(), evaluationTime: T0 },
  );
  const col2 = deriveInsightIdentity(
    baseSource({
      productId: 'prod-a' as ProductId,
      warehouseId: WH_1,
      logicalIssueKey: 'x;y;S1:z',
      evidenceRefs: [{ ...baseSource().evidenceRefs[0], productId: 'prod-a' as ProductId }],
    }),
    { trustedTenantContext: tenantCtx(), warehouseAccessGrant: whGrant(), evaluationTime: T0 },
  );
  assert.equal(col1.ok, true);
  assert.equal(col2.ok, true);
  assert.notEqual(col1.insightId, col2.insightId);
  assert.notEqual(col1.canonicalIdentityKey, col2.canonicalIdentityKey);

  // Insufficient identity when no object identifier or logicalIssueKey is provided
  const noScope = deriveInsightIdentity(
    baseSource({
      productId: null,
      warehouseId: null,
      batchIds: [],
      logicalIssueKey: null,
      evidenceRefs: [
        {
          sourceDomain: 'p384_stock_health',
          sourceAssessmentId: 'sh-1',
          sourceSchemaVersion: 'p3.8.4.v1',
          tenantId: TENANT_A,
          sourceRefIds: ['r-1'],
          dataQualityStatus: 'VALID',
          evidenceConfidence: 'HIGH',
          observedAt: T0,
        },
      ],
    }),
    { trustedTenantContext: tenantCtx(), evaluationTime: T0 },
  );
  assert.equal(noScope.ok, false);
  assert.equal(noScope.reasonCode, InsightLifecycleReasonCode.IdentityInsufficient);

  // Cross-tenant same object scope never produces the same insightId
  const tA = deriveInsightIdentity(baseSource(), {
    trustedTenantContext: tenantCtx(TENANT_A),
    warehouseAccessGrant: whGrant(TENANT_A, [WH_1]),
    evaluationTime: T0,
  });
  const tB = deriveInsightIdentity(
    baseSource({
      tenantId: TENANT_B,
      evidenceRefs: [
        {
          sourceDomain: 'p384_stock_health',
          sourceAssessmentId: 'sh-assess-001',
          sourceSchemaVersion: 'p3.8.4.v1',
          sourceAlgorithmVersion: 'stock-health-risk-v1',
          tenantId: TENANT_B,
          productId: PROD_1,
          warehouseId: WH_1,
          batchId: BATCH_A,
          sourceFindingCodes: ['LOW_COVERAGE'],
          sourceRefIds: ['snap-001'],
          dataQualityStatus: 'VALID',
          evidenceConfidence: 'HIGH',
          isForecastBased: false,
          isForecastCalibrated: false,
          observedAt: T0,
        },
      ],
    }),
    {
      trustedTenantContext: tenantCtx(TENANT_B),
      warehouseAccessGrant: whGrant(TENANT_B, [WH_1]),
      evaluationTime: T0,
    },
  );
  assert.equal(tA.ok, true);
  assert.equal(tB.ok, true);
  assert.notEqual(tA.insightId, tB.insightId);
});

test('P3.8.9 (2): tenant isolation, MW-GAP-10 warehouse grant, scope mismatch, and blind lookup', () => {
  // Missing tenant context
  const missingTenant = createInitialInsightRecord(baseSource(), {
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(missingTenant.ok, false);
  assert.equal(missingTenant.reasonCode, InsightLifecycleReasonCode.UntrustedTenantContext);

  // Untrusted header_unverified tenant context
  const headerTenant = createInitialInsightRecord(baseSource(), {
    trustedTenantContext: tenantCtx(TENANT_A, 'header_unverified'),
    warehouseAccessGrant: whGrant(),
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(headerTenant.ok, false);
  assert.equal(headerTenant.reasonCode, InsightLifecycleReasonCode.UntrustedTenantContext);

  // Payload tenant mismatch against trusted context
  const crossTenant = createInitialInsightRecord(baseSource({ tenantId: TENANT_B }), {
    trustedTenantContext: tenantCtx(TENANT_A),
    warehouseAccessGrant: whGrant(TENANT_A),
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(crossTenant.ok, false);
  assert.equal(crossTenant.reasonCode, InsightLifecycleReasonCode.CrossTenantScope);

  // Missing WarehouseAccessGrant fails closed (MW-GAP-10)
  const noGrant = createInitialInsightRecord(baseSource(), {
    trustedTenantContext: tenantCtx(TENANT_A),
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(noGrant.ok, false);
  assert.equal(noGrant.reasonCode, InsightLifecycleReasonCode.UnverifiableWarehouseReference);

  // Unauthorized warehouse
  const badWh = createInitialInsightRecord(baseSource({ warehouseId: WH_2 }), {
    trustedTenantContext: tenantCtx(TENANT_A),
    warehouseAccessGrant: whGrant(TENANT_A, [WH_1]),
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(badWh.ok, false);
  assert.equal(badWh.reasonCode, InsightLifecycleReasonCode.UnauthorizedWarehouseReference);

  // Scope mismatch between source and evidenceRef (product/warehouse/batch)
  const mismatchProd = createInitialInsightRecord(
    baseSource({
      evidenceRefs: [
        {
          ...baseSource().evidenceRefs[0],
          productId: PROD_2,
        },
      ],
    }),
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      eventTime: T0,
      evaluationTime: T0,
    },
  );
  assert.equal(mismatchProd.ok, false);
  assert.equal(mismatchProd.reasonCode, InsightLifecycleReasonCode.ScopeMismatch);

  const mismatchBatch = createInitialInsightRecord(
    baseSource({
      evidenceRefs: [
        {
          ...baseSource().evidenceRefs[0],
          batchId: BATCH_B,
        },
      ],
    }),
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      eventTime: T0,
      evaluationTime: T0,
    },
  );
  assert.equal(mismatchBatch.ok, false);
  assert.equal(mismatchBatch.reasonCode, InsightLifecycleReasonCode.ScopeMismatch);

  // Tenant-isolated lookup never reveals existence of Tenant A insight to Tenant B
  const recA = createActiveRecord();
  const lookupMissing = evaluateInsightLookup([recA], 'ins-nonexistent', {
    trustedTenantContext: tenantCtx(TENANT_B),
    warehouseAccessGrant: whGrant(TENANT_B, [WH_1]),
  });
  const lookupCrossTenant = evaluateInsightLookup([recA], recA.insightId, {
    trustedTenantContext: tenantCtx(TENANT_B),
    warehouseAccessGrant: whGrant(TENANT_B, [WH_1]),
  });
  assert.equal(lookupMissing.found, false);
  assert.equal(lookupCrossTenant.found, false);
  assert.equal(lookupCrossTenant.reasonCode, lookupMissing.reasonCode);
  assert.equal(lookupCrossTenant.record, null);

  const lookupOwn = evaluateInsightLookup([recA], recA.insightId, {
    trustedTenantContext: tenantCtx(TENANT_A),
    warehouseAccessGrant: whGrant(TENANT_A, [WH_1]),
  });
  assert.equal(lookupOwn.found, true);
  assert.equal(lookupOwn.record?.insightId, recA.insightId);
});

test('P3.8.9 (3): state machine permitted/prohibited transitions & semantic distinctions', () => {
  const active = createActiveRecord({}, VALID_POLICY);
  assert.equal(active.state, InsightLifecycleState.Active);
  assert.equal(active.lifecycleVersion, 1);

  // Missing authorizationContext fails closed (no invented RBAC matrix)
  const noAuth = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Acknowledge,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'ack-no-auth',
      eventTime: T1,
      evaluationTime: T1,
    },
    { trustedTenantContext: tenantCtx(), warehouseAccessGrant: whGrant() },
  );
  assert.equal(noAuth.ok, false);
  assert.equal(noAuth.reasonCode, InsightLifecycleReasonCode.AuthorizationContextUnavailable);

  // AI agent denied state-mutating transition via evaluateGovernanceGuard
  const aiAck = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Acknowledge,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'ack-ai',
      eventTime: T1,
      evaluationTime: T1,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: aiAuth(),
    },
  );
  assert.equal(aiAck.ok, false);
  assert.equal(aiAck.reasonCode, InsightLifecycleReasonCode.ActorNotAuthorizedAiAgent);

  // Service account denied human-gated ACKNOWLEDGE
  const svcAck = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Acknowledge,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'ack-svc',
      eventTime: T1,
      evaluationTime: T1,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: serviceAuth(),
    },
  );
  assert.equal(svcAck.ok, false);
  assert.equal(svcAck.reasonCode, InsightLifecycleReasonCode.PermissionDenied);

  // Valid ACTIVE -> ACKNOWLEDGED (does NOT imply resolution)
  const ackRes = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Acknowledge,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'ack-1',
      eventTime: T1,
      evaluationTime: T1,
      reason: 'Reviewed by ops supervisor',
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(ackRes.ok, true);
  assert.equal(ackRes.outcome, 'ACCEPTED');
  const acked = ackRes.nextRecord!;
  assert.equal(acked.state, InsightLifecycleState.Acknowledged);
  assert.equal(acked.resolvedAtUtc, null);
  assert.equal(acked.dismissedAtUtc, null);
  assert.ok(acked.acknowledgedAtUtc);
  assert.equal(acked.lifecycleVersion, 2);
  assert.equal(acked.history.length, 2);

  // Prohibited ACKNOWLEDGED -> ACKNOWLEDGED
  const doubleAck = evaluateInsightTransition(
    acked,
    {
      action: InsightTransitionAction.Acknowledge,
      expectedVersion: 2,
      expectedState: InsightLifecycleState.Acknowledged,
      idempotencyKey: 'ack-2',
      eventTime: T2,
      evaluationTime: T2,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(doubleAck.ok, false);
  assert.equal(doubleAck.reasonCode, InsightLifecycleReasonCode.InvalidTransition);

  // DISMISS without reason rejected
  const dismissNoReason = evaluateInsightTransition(
    acked,
    {
      action: InsightTransitionAction.Dismiss,
      expectedVersion: 2,
      expectedState: InsightLifecycleState.Acknowledged,
      idempotencyKey: 'dismiss-no-reason',
      eventTime: T2,
      evaluationTime: T2,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(dismissNoReason.ok, false);
  assert.equal(dismissNoReason.reasonCode, InsightLifecycleReasonCode.MissingDismissReason);

  // DISMISS distinct from RESOLVED
  const dismissRes = evaluateInsightTransition(
    acked,
    {
      action: InsightTransitionAction.Dismiss,
      expectedVersion: 2,
      expectedState: InsightLifecycleState.Acknowledged,
      idempotencyKey: 'dismiss-1',
      eventTime: T2,
      evaluationTime: T2,
      reason: 'Accepted operational variance',
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(dismissRes.ok, true);
  const dismissed = dismissRes.nextRecord!;
  assert.equal(dismissed.state, InsightLifecycleState.Dismissed);
  assert.equal(dismissed.resolvedAtUtc, null);
  assert.ok(dismissed.dismissedAtUtc);

  // Terminal state immutability: no transition allowed out of DISMISSED
  for (const action of Object.keys(INSIGHT_TRANSITION_MATRIX) as Exclude<
    InsightTransitionAction,
    InsightTransitionAction.Create
  >[]) {
    const blocked = evaluateInsightTransition(
      dismissed,
      {
        action,
        expectedVersion: 3,
        expectedState: InsightLifecycleState.Dismissed,
        idempotencyKey: `from-terminal-${action}`,
        eventTime: T3,
        evaluationTime: T3,
        reason: 'Attempted reactivation',
      },
      {
        trustedTenantContext: tenantCtx(),
        warehouseAccessGrant: whGrant(),
        authorizationContext: humanAuth(),
        expirationPolicy: VALID_POLICY,
      },
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reasonCode, InsightLifecycleReasonCode.TerminalStateImmutable);
  }

  // Explicit reissue from terminal state blocked unless policy allows it
  const reissueBlocked = createInitialInsightRecord(baseSource({ logicalIssueKey: 'reissue-1' }), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: T3,
    evaluationTime: T3,
    reissuedFromRecord: dismissed,
    expirationPolicy: VALID_POLICY,
  });
  assert.equal(reissueBlocked.ok, false);
  assert.equal(reissueBlocked.reasonCode, InsightLifecycleReasonCode.TerminalStateImmutable);

  const reissueAllowed = createInitialInsightRecord(baseSource({ logicalIssueKey: 'reissue-1' }), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: T3,
    evaluationTime: T3,
    reissuedFromRecord: dismissed,
    expirationPolicy: { ...VALID_POLICY, allowExplicitReissueFromTerminal: true },
  });
  assert.equal(reissueAllowed.ok, true);
  assert.equal(reissueAllowed.record?.reissuedFromInsightId, dismissed.insightId);
});

test('P3.8.9 (4): resolution evidence strictness and supersession lineage', () => {
  const active = createActiveRecord({}, VALID_POLICY);

  // Missing resolution evidence rejected
  const missingEv = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Resolve,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'res-missing',
      eventTime: T1,
      evaluationTime: T1,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(missingEv.ok, false);
  assert.equal(missingEv.reasonCode, InsightLifecycleReasonCode.MissingResolutionEvidence);

  // Conflicting resolution evidence rejected
  const conflictEv = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Resolve,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'res-conflict',
      eventTime: T1,
      evaluationTime: T1,
      resolutionEvidence: {
        sourceDomain: 'p384_stock_health',
        sourceAssessmentId: 'sh-res-1',
        sourceSchemaVersion: 'p3.8.4.v1',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        batchIds: [BATCH_A],
        sourceRefIds: ['snap-res-1'],
        dataQualityStatus: 'VALID',
        evidenceConfidence: 'HIGH',
        observedAt: T1,
        supportsResolution: true,
        hasConflictingEvidence: true,
      },
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: serviceAuth(),
      expirationPolicy: VALID_POLICY,
    },
  );
  assert.equal(conflictEv.ok, false);
  assert.equal(conflictEv.reasonCode, InsightLifecycleReasonCode.ConflictingResolutionEvidence);

  // Insufficient evidence rejected
  const insuffEv = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Resolve,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'res-insuff',
      eventTime: T1,
      evaluationTime: T1,
      resolutionEvidence: {
        sourceDomain: 'p384_stock_health',
        sourceAssessmentId: 'sh-res-2',
        sourceSchemaVersion: 'p3.8.4.v1',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        batchIds: [BATCH_A],
        sourceRefIds: ['snap-res-2'],
        dataQualityStatus: 'INSUFFICIENT_DATA',
        evidenceConfidence: 'LOW',
        observedAt: T1,
        supportsResolution: true,
        hasConflictingEvidence: false,
      },
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: serviceAuth(),
    },
  );
  assert.equal(insuffEv.ok, false);
  assert.equal(insuffEv.reasonCode, InsightLifecycleReasonCode.InsufficientResolutionEvidence);

  // supportsResolution: false rejected
  const notSupported = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Resolve,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'res-nosup',
      eventTime: T1,
      evaluationTime: T1,
      resolutionEvidence: {
        sourceDomain: 'p384_stock_health',
        sourceAssessmentId: 'sh-res-3',
        sourceSchemaVersion: 'p3.8.4.v1',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        batchIds: [BATCH_A],
        sourceRefIds: ['snap-res-3'],
        dataQualityStatus: 'VALID',
        evidenceConfidence: 'HIGH',
        observedAt: T1,
        supportsResolution: false,
        hasConflictingEvidence: false,
      },
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: serviceAuth(),
    },
  );
  assert.equal(notSupported.ok, false);
  assert.equal(notSupported.reasonCode, InsightLifecycleReasonCode.ResolutionNotSupportedByEvidence);

  // Valid fresh sufficient evidence resolves cleanly
  const validResolve = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Resolve,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'res-ok',
      eventTime: T1,
      evaluationTime: T1,
      resolutionEvidence: {
        sourceDomain: 'p384_stock_health',
        sourceAssessmentId: 'sh-res-4',
        sourceSchemaVersion: 'p3.8.4.v1',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        batchIds: [BATCH_A],
        sourceRefIds: ['snap-res-4'],
        dataQualityStatus: 'VALID',
        evidenceConfidence: 'HIGH',
        observedAt: T1,
        supportsResolution: true,
        hasConflictingEvidence: false,
      },
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: serviceAuth(),
      expirationPolicy: VALID_POLICY,
    },
  );
  assert.equal(validResolve.ok, true);
  assert.equal(validResolve.nextRecord?.state, InsightLifecycleState.Resolved);

  // Supersession preserves prior insight identity and links replacement insight
  const replacementSource = baseSource({
    sourceAssessmentId: 'sh-assess-002',
    actionType: 'REQUEST_REPLENISHMENT_PLAN_EVALUATION',
    severity: 'CRITICAL',
    priority: 'P1_CRITICAL',
    evidenceRefs: [
      {
        ...baseSource().evidenceRefs[0],
        sourceAssessmentId: 'sh-assess-002',
        sourceRefIds: ['snap-002'],
        observedAt: T1,
      },
    ],
  });
  const replacementId = deriveInsightIdentity(replacementSource, {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    evaluationTime: T1,
  }).insightId!;
  assert.notEqual(replacementId, active.insightId);

  // Self-supersession rejected
  const selfSup = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Supersede,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'sup-self',
      eventTime: T1,
      evaluationTime: T1,
      reason: 'Self supersede attempt',
      supersededByInsightId: active.insightId,
      replacementSource: baseSource(),
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: serviceAuth(),
    },
  );
  assert.equal(selfSup.ok, false);
  assert.equal(selfSup.reasonCode, InsightLifecycleReasonCode.InvalidSupersessionTarget);

  const supRes = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Supersede,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'sup-ok',
      eventTime: T1,
      evaluationTime: T1,
      reason: 'Escalated to replenishment plan evaluation',
      supersededByInsightId: replacementId,
      replacementSource,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: serviceAuth(),
    },
  );
  assert.equal(supRes.ok, true);
  assert.equal(supRes.nextRecord?.state, InsightLifecycleState.Superseded);
  assert.equal(supRes.nextRecord?.supersededByInsightId, replacementId);
  assert.equal(supRes.nextRecord?.insightId, active.insightId);
});

test('P3.8.9 (5): idempotency replay, conflicting duplicate, and concurrency conflicts', () => {
  const active = createActiveRecord();
  const ackRequest = {
    action: InsightTransitionAction.Acknowledge as const,
    expectedVersion: 1,
    expectedState: InsightLifecycleState.Active,
    idempotencyKey: 'idem-ack-1',
    eventTime: T1,
    evaluationTime: T1,
    reason: 'Reviewed',
  };
  const first = evaluateInsightTransition(active, ackRequest, {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    authorizationContext: humanAuth(),
  });
  assert.equal(first.ok, true);
  assert.equal(first.outcome, 'ACCEPTED');
  const acked = first.nextRecord!;

  // Exact replay returns REPLAYED without incrementing version or duplicating history
  const replay = evaluateInsightTransition(acked, ackRequest, {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    authorizationContext: humanAuth(),
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.outcome, 'REPLAYED');
  assert.equal(replay.reasonCode, InsightLifecycleReasonCode.EventReplayed);
  assert.equal(replay.nextRecord?.lifecycleVersion, 2);
  assert.equal(replay.nextRecord?.history.length, 2);
  assert.equal(replay.event?.eventId, first.event?.eventId);

  // Conflicting duplicate event (same idempotencyKey, altered reason)
  const conflictKey = evaluateInsightTransition(
    acked,
    { ...ackRequest, reason: 'Tampered reason' },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(conflictKey.ok, false);
  assert.equal(conflictKey.outcome, 'CONFLICT');
  assert.equal(conflictKey.reasonCode, InsightLifecycleReasonCode.IdempotencyKeyConflict);

  // Stale expectedVersion (simulated concurrent caller conflict)
  const staleVersion = evaluateInsightTransition(
    acked,
    {
      action: InsightTransitionAction.Dismiss,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'concurrent-loser',
      eventTime: T2,
      evaluationTime: T2,
      reason: 'Stale caller dismiss',
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(staleVersion.ok, false);
  assert.equal(staleVersion.outcome, 'CONFLICT');
  assert.equal(staleVersion.reasonCode, InsightLifecycleReasonCode.StaleExpectedVersion);

  // Stale expectedState with matching version
  const staleState = evaluateInsightTransition(
    acked,
    {
      action: InsightTransitionAction.Dismiss,
      expectedVersion: 2,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'stale-state-key',
      eventTime: T2,
      evaluationTime: T2,
      reason: 'Wrong expected state',
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(staleState.ok, false);
  assert.equal(staleState.outcome, 'CONFLICT');
  assert.equal(staleState.reasonCode, InsightLifecycleReasonCode.StaleExpectedState);
});

test('P3.8.9 (6): time, UTC normalization, expiration exact boundaries, and evidence refresh', () => {
  // Timezone offset normalization (+05:00 equals Z)
  const withOffset = createInitialInsightRecord(
    baseSource({
      evidenceRefs: [
        {
          ...baseSource().evidenceRefs[0],
          observedAt: '2026-06-01T15:00:00+05:00',
        },
      ],
    }),
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      eventTime: '2026-06-01T15:00:00+05:00',
      evaluationTime: '2026-06-01T10:00:00.000Z',
    },
  );
  assert.equal(withOffset.ok, true);
  assert.equal(withOffset.record?.createdAtUtc, T0);
  assert.equal(withOffset.record?.latestSource.latestObservedAtUtc, T0);

  // Implicit timezone rejected
  const badTz = createInitialInsightRecord(baseSource(), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: '2026-06-01T10:00:00',
    evaluationTime: T0,
  });
  assert.equal(badTz.ok, false);
  assert.equal(badTz.reasonCode, InsightLifecycleReasonCode.InvalidTimestamp);

  // Future-dated eventTime rejected
  const futureEv = createInitialInsightRecord(baseSource(), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: T1,
    evaluationTime: T0,
  });
  assert.equal(futureEv.ok, false);
  assert.equal(futureEv.reasonCode, InsightLifecycleReasonCode.FutureDatedTimestamp);

  // Missing policy yields UNCONFIGURED_POLICY (never infers expiry from missing evidence)
  const active = createActiveRecord({}, VALID_POLICY);
  const unconfigExp = evaluateInsightExpiration(active, null, {
    trustedTenantContext: tenantCtx(),
    evaluationTime: T3,
  });
  assert.equal(unconfigExp.status, 'UNCONFIGURED_POLICY');
  assert.equal(unconfigExp.reasonCode, InsightLifecycleReasonCode.ExpirationPolicyUnconfigured);

  // Exact expiration boundary tests (createdAt T0 = 10:00:00.000Z, TTL = 1h => expiresAt 11:00:00.000Z)
  const minus1ms = evaluateInsightExpiration(active, VALID_POLICY, {
    trustedTenantContext: tenantCtx(),
    evaluationTime: '2026-06-01T10:59:59.999Z',
  });
  assert.equal(minus1ms.status, 'ACTIVE_NOT_EXPIRED');
  assert.equal(minus1ms.remainingMs, 1);

  const exact = evaluateInsightExpiration(active, VALID_POLICY, {
    trustedTenantContext: tenantCtx(),
    evaluationTime: '2026-06-01T11:00:00.000Z',
  });
  assert.equal(exact.status, 'EXPIRED_ELIGIBLE');
  assert.equal(exact.remainingMs, 0);

  const expireRes = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Expire,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'exp-exact',
      eventTime: T1,
      evaluationTime: T1,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      expirationPolicy: VALID_POLICY,
    },
  );
  assert.equal(expireRes.ok, true);
  assert.equal(expireRes.nextRecord?.state, InsightLifecycleState.Expired);

  // Deduplication: identical evidence => NO_CHANGE_DUPLICATE
  const dup = classifyInsightEvidenceUpdate(active, baseSource(), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    evaluationTime: T1,
    expirationPolicy: VALID_POLICY,
  });
  assert.equal(dup.decision, 'NO_CHANGE_DUPLICATE');

  // Stale incoming evidence rejected
  const stale = classifyInsightEvidenceUpdate(
    active,
    baseSource({
      evidenceRefs: [
        { ...baseSource().evidenceRefs[0], sourceRefIds: ['snap-old'], observedAt: '2026-06-01T09:00:00.000Z' },
      ],
    }),
    { trustedTenantContext: tenantCtx(), warehouseAccessGrant: whGrant(), evaluationTime: T1 },
  );
  assert.equal(stale.decision, 'STALE_EVIDENCE_REJECTED');

  // Material change recommends supersession under explicit policy
  const material = classifyInsightEvidenceUpdate(
    active,
    baseSource({
      severity: 'CRITICAL',
      priority: 'P1_CRITICAL',
      evidenceRefs: [
        { ...baseSource().evidenceRefs[0], sourceRefIds: ['snap-new'], observedAt: T1 },
      ],
    }),
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      evaluationTime: T1,
      expirationPolicy: VALID_POLICY,
    },
  );
  assert.equal(material.decision, 'MATERIAL_CHANGE_SUPERSEDE_RECOMMENDED');
  assert.ok(material.materialChangeReasons.length > 0);

  // Non-material refresh keeps original createdAtUtc and initialSource intact
  const refreshSource = baseSource({
    sourceAssessmentId: 'sh-assess-refresh',
    evidenceRefs: [
      { ...baseSource().evidenceRefs[0], sourceAssessmentId: 'sh-assess-refresh', sourceRefIds: ['snap-refresh'], observedAt: T1 },
    ],
  });
  const refreshRes = evaluateInsightTransition(
    active,
    {
      action: InsightTransitionAction.Refresh,
      expectedVersion: 1,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'ref-1',
      eventTime: T1,
      evaluationTime: T1,
      replacementSource: refreshSource,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: serviceAuth(),
      expirationPolicy: VALID_POLICY,
    },
  );
  assert.equal(refreshRes.ok, true);
  assert.equal(refreshRes.nextRecord?.state, InsightLifecycleState.Active);
  assert.equal(refreshRes.nextRecord?.createdAtUtc, T0);
  assert.equal(refreshRes.nextRecord?.initialSource.sourceAssessmentId, 'sh-assess-001');
  assert.equal(refreshRes.nextRecord?.latestSource.sourceAssessmentId, 'sh-assess-refresh');

  // Chronology violation (backdated eventTime before lastTransitionAtUtc)
  const backdated = evaluateInsightTransition(
    refreshRes.nextRecord!,
    {
      action: InsightTransitionAction.Acknowledge,
      expectedVersion: 2,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'backdated-1',
      eventTime: T0,
      evaluationTime: T2,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(backdated.ok, false);
  assert.equal(backdated.reasonCode, InsightLifecycleReasonCode.ChronologyViolation);
});

test('P3.8.9 (7): P3.8.8 adapter, immutability, prototype safety, getter traps, bounds, and JSON safety', () => {
  // Adapter from P3.8.8 InventoryRecommendation preserves non-calibrated forecast flag
  const mockRec: InventoryRecommendation = {
    recommendationId: 'rec-0123456789abcdef',
    actionType: 'REVIEW_STOCKOUT_RISK',
    status: 'QUALIFIED_NON_ACTIONABLE',
    priority: 'QUALIFIED_REVIEW_ONLY',
    priorityScore: null,
    priorityRank: 1,
    severity: 'MEDIUM',
    confidence: 'UNVERIFIED',
    dataQualityStatus: 'QUALIFIED',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    batchIds: [BATCH_A],
    title: 'Review projected risk',
    rationale: 'Based on non-calibrated forecast',
    evidence: [
      {
        sourceDomain: 'p383_demand_forecast',
        sourceAssessmentId: 'fc-001',
        sourceSchemaVersion: 'p3.8.3.v1',
        sourceAlgorithmVersion: 'sma-v1',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        batchId: BATCH_A,
        sourceFindingCodes: ['NOT_BACKTESTED'],
        sourceRefIds: ['dem-001'],
        dataQualityStatus: 'QUALIFIED',
        evidenceConfidence: 'UNVERIFIED',
        isForecastBased: true,
        isForecastCalibrated: false,
        observedAtUtc: T0,
      },
    ],
    impact: {
      status: 'OPERATIONAL_ONLY_NO_VALUATION',
      operationalImpact: {
        quantityAtRisk: null,
        unitId: null,
        affectedWarehouseCount: 1,
        affectedBatchCount: 1,
        estimatedDaysOfCoverage: null,
        isEstimateOnly: true,
        basisDescription: 'test',
      },
      financialImpact: {
        status: 'NOT_ASSESSABLE_MISSING_VALUATION',
        currency: null,
        exposureBasis: 'unavailable',
        unitCostPaisa: null,
        amountPaisa: null,
        amountDecimalString: null,
        roundingMode: null,
        valuationSourceRefId: null,
        valuationSourceSystem: null,
        isVerifiedCostBasis: false,
        isProjectedSavingsOrMargin: false,
        disclaimer: 'no cost',
      },
      assumptions: [],
      limitations: [],
    },
    planningHandoff: {
      authority: null,
      planId: null,
      outcome: null,
      recommendedQty: null,
      requiresHumanReview: true,
      isExecuted: false,
      isDuplicatedCalculation: false,
    },
    constraints: [],
    dependencies: [],
    missingEvidence: [],
    conflictingRecommendationIds: [],
    isForecastBased: true,
    isForecastCalibrated: false,
    requiresHumanApproval: true,
    isExecutable: false,
    nonClaims: RECOMMENDATION_NON_CLAIMS,
  };
  const adapted = deriveInsightSourceFromRecommendation(mockRec, 'rec-assess-001');
  assert.ok(adapted);
  assert.equal(adapted.isForecastBased, true);
  assert.equal(adapted.isForecastCalibrated, false);
  const recRecord = createInitialInsightRecord(adapted, {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(recRecord.ok, true);
  assert.equal(recRecord.record?.initialSource.isForecastCalibrated, false);
  assert.equal(recRecord.record?.schemaVersion, INSIGHT_LIFECYCLE_SCHEMA_VERSION);

  // Explicit non-claims & persistence BLOCKED status
  assert.equal(INSIGHT_LIFECYCLE_NON_CLAIMS.isPersisted, false);
  assert.equal(INSIGHT_LIFECYCLE_NON_CLAIMS.durablePersistenceStatus, 'BLOCKED');
  assert.equal(INSIGHT_LIFECYCLE_NON_CLAIMS.isDurableIdempotencyGuaranteed, false);
  assert.equal(INSIGHT_LIFECYCLE_NON_CLAIMS.isConcurrencySafeAcrossCallers, false);
  assert.equal(INSIGHT_LIFECYCLE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(INSIGHT_LIFECYCLE_PERSISTENCE_REQUIREMENTS.status, 'BLOCKED');

  // Deep freeze & immutability
  const active = recRecord.record!;
  assert.equal(Object.isFrozen(active), true);
  assert.equal(Object.isFrozen(active.history), true);
  assert.equal(Object.isFrozen(active.history[0]), true);

  // Prototype pollution key rejected
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  const protoRes = createInitialInsightRecord(
    { ...baseSource(), ...polluted },
    { trustedTenantContext: tenantCtx(), warehouseAccessGrant: whGrant(), eventTime: T0, evaluationTime: T0 },
  );
  assert.equal(protoRes.ok, false);
  assert.equal(protoRes.reasonCode, InsightLifecycleReasonCode.PrototypePollutionKey);

  // Getter trap rejected without invocation
  let getterCalled = false;
  const trapped = baseSource() as unknown as Record<string, unknown>;
  Object.defineProperty(trapped, 'extraTrap', {
    get() {
      getterCalled = true;
      return 'boom';
    },
    enumerable: true,
  });
  const trapRes = createInitialInsightRecord(trapped, {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(trapRes.ok, false);
  assert.equal(trapRes.reasonCode, InsightLifecycleReasonCode.UnsafeObjectStructure);
  assert.equal(getterCalled, false);

  // Non-plain Date instance rejected
  const withDate = { ...baseSource(), extraDate: new Date() };
  const dateRes = createInitialInsightRecord(withDate, {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(dateRes.ok, false);
  assert.equal(dateRes.reasonCode, InsightLifecycleReasonCode.UnsafeObjectStructure);

  // Bounded batchIds limit enforced
  const tooManyBatches = Array.from({ length: MAX_BATCH_IDS + 1 }, (_, i) => `B-${i}` as BatchId);
  const limitRes = createInitialInsightRecord(baseSource({ batchIds: tooManyBatches }), {
    trustedTenantContext: tenantCtx(),
    warehouseAccessGrant: whGrant(),
    eventTime: T0,
    evaluationTime: T0,
  });
  assert.equal(limitRes.ok, false);
  assert.equal(limitRes.reasonCode, InsightLifecycleReasonCode.StructureLimitExceeded);

  // Bounded history limit enforced
  const fullHistory = Array.from({ length: MAX_HISTORY_EVENTS }, () => active.history[0]);
  const fullRecord = { ...active, history: fullHistory, lifecycleVersion: MAX_HISTORY_EVENTS };
  const histRes = evaluateInsightTransition(
    fullRecord,
    {
      action: InsightTransitionAction.Acknowledge,
      expectedVersion: MAX_HISTORY_EVENTS,
      expectedState: InsightLifecycleState.Active,
      idempotencyKey: 'hist-overflow',
      eventTime: T1,
      evaluationTime: T1,
    },
    {
      trustedTenantContext: tenantCtx(),
      warehouseAccessGrant: whGrant(),
      authorizationContext: humanAuth(),
    },
  );
  assert.equal(histRes.ok, false);
  assert.equal(histRes.reasonCode, InsightLifecycleReasonCode.HistoryLimitExceeded);

  // JSON serialization safe (no BigInt, deterministic round-trip)
  const json = serializeInsightLifecycleRecordForJson(active);
  assert.equal(json.insightId, active.insightId);
  assert.equal(json.schemaVersion, INSIGHT_LIFECYCLE_SCHEMA_VERSION);
  assert.equal(JSON.stringify(json), JSON.stringify(active));
});
