import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import {
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  DELIVERY_WORKFLOW_MACHINES,
  DeliveryWorkflowErrorCode,
  type DeliveryPolicyGate,
  type DeliveryTransitionPreconditionFacts,
  type DeliveryTransitionRule,
  type DeliveryWorkflowDomain,
} from '../src/shared/deliveryWorkflowContracts.ts';
import {
  evaluateDeliveryWorkflow,
  type DeliveryWorkflowEvaluationInput,
} from '../src/shared/deliveryWorkflowEngine.ts';
import {
  DELIVERY_WORKFLOW_ENGINE_VERSION,
  DeliveryEngineErrorCode,
} from '../src/shared/deliveryWorkflowErrors.ts';
import { getDeliveryTransitionRule } from '../src/shared/deliveryWorkflowValidators.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const SUPERVISOR = 'actor-supervisor-1' as ActorId;
const ISSUER = 'actor-wh-issuer-1' as ActorId;
const DRIVER = 'actor-driver-1' as ActorId;
const HASH_OK = 'a'.repeat(64);
const HASH_ALT = 'f'.repeat(64);
const NOW = '2026-12-27T10:00:00Z';

const TENANT_CTX: TenantContext = {
  tenantId: TENANT,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
};

const PRINCIPAL: AuthPrincipal = {
  actorId: SUPERVISOR,
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT,
  roleIds: ['supervisor'],
  permissions: Object.values(DELIVERY_PROVISIONAL_PERMISSIONS),
};

function makeFacts(rule: DeliveryTransitionRule): DeliveryTransitionPreconditionFacts {
  const isDiscrepancy = rule.preconditions.includes('return_handover_discrepancy_flagged');
  const isFailed = rule.preconditions.includes('failed_delivery_zero_delivered');
  return {
    warehouseReadinessStatus: 'ready_pending_authorization',
    activeAssignmentValid: true,
    driverIsVehicle: false,
    manifestStatusBefore: 'ready_for_handover',
    manifestDigestSha256: HASH_OK,
    supersedesManifestId: 'man-prev-1',
    nextManifestVersion: 2,
    expectedQtyScaled: 10_000n,
    deliveredQtyScaled: isFailed ? 0n : 6_000n,
    returnedToVehicleQtyScaled: isFailed ? 10_000n : 3_000n,
    unresolvedQtyScaled: isFailed ? 0n : 1_000n,
    autoRestockRequested: false,
    podWriteOnce: true,
    podStorageConfirmed: true,
    podIntegrityVerified: true,
    podSha256Digest: HASH_OK,
    podByteLength: 16_384,
    podAlreadyVerified: false,
    cashVerificationRecordPresent: true,
    cashDeclaredPaisa: 500_000n,
    cashVerifiedPaisa: 500_000n,
    cashVariancePaisa: 0n,
    cashVarianceApproved: true,
    reconciliationDeltaQtyScaled: 0n,
    reconciliationUnresolvedQtyScaled: 0n,
    reconciliationCashVariancePaisa: 0n,
    openExceptionCount: 0,
    returnDeclaredQtyScaled: 5_000n,
    returnPhysicallyReceivedQtyScaled: isDiscrepancy ? 4_000n : 5_000n,
    returnClaimsCommercialOrFinancial: false,
    warehouseIssuerActorId: ISSUER,
    receivingDriverActorId: DRIVER,
    driverActorId: DRIVER,
  };
}

function makeInput(
  domain: DeliveryWorkflowDomain,
  rule: DeliveryTransitionRule,
  overrides: Partial<DeliveryWorkflowEvaluationInput> = {},
): DeliveryWorkflowEvaluationInput {
  const ratified: ReadonlySet<DeliveryPolicyGate> =
    rule.policyGate && rule.policyGate !== 'WAREHOUSE_POSTING_DISABLED'
      ? new Set([rule.policyGate])
      : new Set();
  return {
    domain,
    tenantId: TENANT,
    entityRef: `${domain}-001`,
    currentState: rule.from,
    targetState: rule.to,
    currentVersion: 1,
    command: {
      contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
      operationId: `op-eng-${domain}-${rule.from}-${rule.to}`,
      idempotencyKey: `idem-eng-${domain}-${rule.from}-${rule.to}`,
      requestHashSha256: HASH_OK,
      expectedVersion: 1,
      occurredAtUtc: NOW,
      evidenceKeys: [...rule.requiredEvidence],
      referenceKeys: [...rule.requiredReferences],
      referenceTenantIds: [TENANT],
      reason: 'Deterministic P8.06 engine test.',
      approvalRefId: rule.requiresApproval ? 'appr-eng-01' : null,
      initiatorActorId: ISSUER,
      approverActorId: rule.requiresApproval ? SUPERVISOR : null,
    },
    tenantContext: TENANT_CTX,
    principal: PRINCIPAL,
    availability: {
      authResolverAvailable: true,
      warehouseAccessVerified: true,
      requireLivePersistence: false,
      persistenceAvailable: false,
    },
    facts: makeFacts(rule),
    ratifiedPolicyGates: ratified,
    ...overrides,
  };
}

describe('P8.06 — Shared Pure Delivery Workflow Engine', () => {
  it('evaluates all 12 lifecycle domains and every permitted P8.04 transition with zero state-machine duplication', () => {
    let count = 0;
    for (const [domainKey, spec] of Object.entries(DELIVERY_WORKFLOW_MACHINES)) {
      const domain = domainKey as DeliveryWorkflowDomain;
      for (const rule of spec.transitions) {
        count += 1;
        const out = evaluateDeliveryWorkflow(makeInput(domain, rule));
        assert.equal(out.allowed, true, `Expected ${domain} ${rule.from}->${rule.to} allowed`);
        assert.equal(out.engineVersion, DELIVERY_WORKFLOW_ENGINE_VERSION);
        assert.equal(out.lockSubTier, DELIVERY_LOCK_SUB_TIER);
        assert.equal(out.primaryError, null);
        assert.equal(out.diagnostics.length, 0);
        assert.equal(out.nextVersion, 2);
        assert.equal(out.changesStockQuantities, false);
        assert.equal(out.mutatesReservations, false);
        assert.equal(out.postsFinancialReceipt, false);
        assert.equal(out.issuesCommercialReturnOrRefund, false);
        assert.equal(out.enablesWarehousePosting, false);
        assert.equal(Object.isFrozen(out), true);
      }
    }
    assert.equal(count, 72);
  });

  it('fails closed when auth resolver, warehouse access, persistence, or upstream authorities are unavailable', () => {
    const rule = getDeliveryTransitionRule('delivery_trip', 'draft', 'planned')!;

    const noAuth = evaluateDeliveryWorkflow(
      makeInput('delivery_trip', rule, {
        availability: { authResolverAvailable: false },
      }),
    );
    assert.equal(noAuth.allowed, false);
    assert.equal(noAuth.primaryError?.category, 'authorization_unavailable');
    assert.equal(noAuth.primaryError?.code, DeliveryEngineErrorCode.AuthResolverUnavailable);

    const noWh = evaluateDeliveryWorkflow(
      makeInput('delivery_trip', rule, {
        availability: { authResolverAvailable: true, warehouseAccessVerified: false },
      }),
    );
    assert.equal(noWh.allowed, false);
    assert.equal(noWh.primaryError?.code, DeliveryEngineErrorCode.WarehouseAccessUnavailable);

    const noDb = evaluateDeliveryWorkflow(
      makeInput('delivery_trip', rule, {
        availability: { authResolverAvailable: true, requireLivePersistence: true, persistenceAvailable: false },
      }),
    );
    assert.equal(noDb.allowed, false);
    assert.equal(noDb.primaryError?.category, 'persistence_unavailable');
    assert.equal(noDb.primaryError?.code, DeliveryEngineErrorCode.PersistenceUnavailable);

    const noUpstream = evaluateDeliveryWorkflow(
      makeInput('delivery_trip', rule, {
        invariants: {
          identityAndRefs: {
            upstreamRefs: [
              { authority: 'P7', refName: 'packStagingId', refId: 'ps-1', refTenantId: TENANT, required: true, availability: 'unavailable' },
            ],
          },
        },
      }),
    );
    assert.equal(noUpstream.allowed, false);
    assert.equal(noUpstream.primaryError?.category, 'authority_dependency_unavailable');
  });

  it('rejects untrusted client authorization claims, cross-tenant refs, stale versions, duplicate replays, and payload conflicts', () => {
    const rule = getDeliveryTransitionRule('delivery_trip', 'reconciling', 'closed')!;

    const spoofClaim = evaluateDeliveryWorkflow(
      makeInput('delivery_trip', rule, {
        untrustedClaims: { assertedTenantId: OTHER_TENANT, bypassSod: true },
      }),
    );
    assert.equal(spoofClaim.allowed, false);
    assert.equal(spoofClaim.primaryError?.code, DeliveryEngineErrorCode.UntrustedAuthClaim);

    const base = makeInput('delivery_trip', rule);
    const xTenant = evaluateDeliveryWorkflow({
      ...base,
      command: { ...base.command, referenceTenantIds: [OTHER_TENANT] },
    });
    assert.equal(xTenant.allowed, false);
    assert.equal(xTenant.primaryError?.code, DeliveryWorkflowErrorCode.CrossTenantMismatch);

    const stale = evaluateDeliveryWorkflow({ ...base, currentVersion: 5 });
    assert.equal(stale.allowed, false);
    assert.equal(stale.primaryError?.category, 'stale_version');
    assert.equal(stale.primaryError?.retryability, 'after_reload');

    const replay = evaluateDeliveryWorkflow({
      ...base,
      priorOperationHashes: new Map([[base.command.operationId, HASH_OK]]),
    });
    assert.equal(replay.allowed, false);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.primaryError?.category, 'duplicate_operation');
    assert.equal(replay.primaryError?.code, DeliveryWorkflowErrorCode.DuplicateIdempotentAck);

    const conflict = evaluateDeliveryWorkflow({
      ...base,
      priorOperationHashes: new Map([[base.command.operationId, HASH_ALT]]),
    });
    assert.equal(conflict.allowed, false);
    assert.equal(conflict.idempotentReplay, false);
    assert.equal(conflict.primaryError?.code, DeliveryWorkflowErrorCode.IdempotencyPayloadConflict);
  });

  it('surfaces combined invariant diagnostics, never mutates caller inputs, and produces identical results across repeated calls', () => {
    const rule = getDeliveryTransitionRule('delivery_reconciliation', 'incomplete', 'balanced')!;
    const input = makeInput('delivery_reconciliation', rule, {
      invariants: {
        quantityLines: [
          {
            lineKey: 'ml-1',
            productId: 'p1',
            baseUnitId: 'u1',
            batchId: 'b1',
            dispatchedQtyScaled: 10_000n,
            deliveredQtyScaled: 5_000n,
            returnedQtyScaled: 2_000n,
            unresolvedQtyScaled: 1_000n,
          },
        ],
        authorityBoundaryClaims: { postsInventory: true, postsPaymentReceipt: true },
      },
      facts: {
        ...makeFacts(rule),
        reconciliationUnresolvedQtyScaled: 1_000n,
      },
    });
    const snapshotBefore = JSON.stringify(input, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));

    const r1 = evaluateDeliveryWorkflow(input);
    const r2 = evaluateDeliveryWorkflow(input);
    const snapshotAfter = JSON.stringify(input, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));

    assert.equal(snapshotAfter, snapshotBefore, 'Engine must never mutate caller-owned input objects');
    assert.deepEqual(r1, r2, 'Repeated evaluations must be 100% deterministic');
    assert.equal(r1.allowed, false);
    assert.ok(r1.diagnostics.some((d) => d.code === DeliveryEngineErrorCode.NonClaimBoundaryBreach));
    assert.ok(r1.diagnostics.some((d) => d.code === DeliveryEngineErrorCode.QuantityConservationFailed));
    assert.ok(r1.diagnostics.some((d) => d.code === DeliveryWorkflowErrorCode.ReconciliationUnresolved));
  });
});
