import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import {
  DELIVERY_RECOVERY_PLAYBOOK,
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  DELIVERY_WORKFLOW_LOCK_SUB_TIER,
  DELIVERY_WORKFLOW_MACHINES,
  DELIVERY_WORKFLOW_NON_CLAIMS,
  DeliveryWorkflowErrorCode,
  type DeliveryCorrectionWorkflowKind,
  type DeliveryPolicyGate,
  type DeliveryTransitionPreconditionFacts,
  type DeliveryTransitionRequest,
  type DeliveryTransitionRule,
  type DeliveryWorkflowDomain,
} from '../src/shared/deliveryWorkflowContracts.ts';
import {
  evaluateDeliveryTransition,
  getDeliveryRecoveryPlaybook,
  getDeliveryTransitionRule,
  listPermittedTransitionsFrom,
} from '../src/shared/deliveryWorkflowValidators.ts';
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
const HASH_OK = 'b'.repeat(64);
const HASH_ALT = 'c'.repeat(64);
const NOW = '2026-12-27T09:00:00Z';

const TENANT_CTX: TenantContext = {
  tenantId: TENANT,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
};

const ALL_PERMS = Object.values(DELIVERY_PROVISIONAL_PERMISSIONS);

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: SUPERVISOR,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT,
    roleIds: ['supervisor'],
    permissions: ALL_PERMS,
    ...overrides,
  };
}

function makeValidFacts(rule: DeliveryTransitionRule): DeliveryTransitionPreconditionFacts {
  const isDiscrepancy =
    rule.preconditions.includes('return_handover_discrepancy_flagged');
  const isFailed =
    rule.preconditions.includes('failed_delivery_zero_delivered');
  return {
    warehouseReadinessStatus: 'ready_pending_authorization',
    activeAssignmentValid: true,
    driverIsVehicle: false,
    manifestStatusBefore: 'ready_for_handover',
    manifestDigestSha256: HASH_OK,
    supersedesManifestId: 'man-prev-001',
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
    podByteLength: 24_576,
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

function makeValidRequest(
  domain: DeliveryWorkflowDomain,
  rule: DeliveryTransitionRule,
  overrides: Partial<DeliveryTransitionRequest> = {},
): DeliveryTransitionRequest {
  const ratified: ReadonlySet<DeliveryPolicyGate> =
    rule.policyGate && rule.policyGate !== 'WAREHOUSE_POSTING_DISABLED'
      ? new Set([rule.policyGate])
      : new Set();
  return {
    domain,
    tenantId: TENANT,
    currentState: rule.from,
    targetState: rule.to,
    currentVersion: 1,
    command: {
      contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
      operationId: `op-${domain}-${rule.from}-to-${rule.to}`,
      idempotencyKey: `idem-${domain}-${rule.from}-${rule.to}`,
      requestHashSha256: HASH_OK,
      expectedVersion: 1,
      occurredAtUtc: NOW,
      evidenceKeys: [...rule.requiredEvidence],
      referenceKeys: [...rule.requiredReferences],
      referenceTenantIds: [TENANT],
      reason: 'Audited deterministic test rationale.',
      approvalRefId: rule.requiresApproval ? 'appr-001' : null,
      initiatorActorId: ISSUER,
      approverActorId: rule.requiresApproval ? SUPERVISOR : null,
    },
    tenantContext: TENANT_CTX,
    principal: makePrincipal(),
    facts: makeValidFacts(rule),
    ratifiedPolicyGates: ratified,
    ...overrides,
  };
}

describe('P8.04 — Delivery State Machines & Workflow Governance', () => {
  it('defines all 12 state machines and preserves lock sub-tier 5.75 and non-claim boundaries', () => {
    const domains = Object.keys(DELIVERY_WORKFLOW_MACHINES);
    assert.equal(domains.length, 12);
    assert.equal(DELIVERY_WORKFLOW_LOCK_SUB_TIER, '5.75');
    assert.equal(DELIVERY_WORKFLOW_LOCK_SUB_TIER, DELIVERY_LOCK_SUB_TIER);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.changesStockQuantities, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.mutatesReservations, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.postsFinancialReceipt, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.issuesCommercialReturnOrRefund, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.enablesWarehousePosting, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.isPersisted, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.durableIdempotencyVerified, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.auditPersisted, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.productionAuthVerified, false);
    assert.equal(DELIVERY_WORKFLOW_NON_CLAIMS.liveObjectStorageVerified, false);
  });

  it('permits every single declared transition across all 12 state machines with non-posting outputs', () => {
    let totalPermitted = 0;
    for (const [domainKey, spec] of Object.entries(DELIVERY_WORKFLOW_MACHINES)) {
      const domain = domainKey as DeliveryWorkflowDomain;
      for (const rule of spec.transitions) {
        totalPermitted += 1;
        const result = evaluateDeliveryTransition(makeValidRequest(domain, rule));
        assert.equal(
          result.allowed,
          true,
          `Expected ${domain} ${rule.from}->${rule.to} allowed, got ${result.code}: ${result.reason}`,
        );
        assert.equal(result.nextVersion, 2);
        assert.equal(result.isTerminalTarget, rule.isTerminalTarget);
        assert.equal(result.changesStockQuantities, false);
        assert.equal(result.mutatesReservations, false);
        assert.equal(result.postsFinancialReceipt, false);
        assert.equal(result.issuesCommercialReturnOrRefund, false);
        assert.equal(result.enablesWarehousePosting, false);
        assert.ok(result.recoveryPath.length > 0);
        if (rule.externalAuthorityRequest !== null) {
          assert.equal(result.emittedExternalRequests.length, 1);
          assert.equal(result.emittedExternalRequests[0].kind, rule.externalAuthorityRequest);
          assert.equal(result.emittedExternalRequests[0].nonPosting, true);
        } else {
          assert.equal(result.emittedExternalRequests.length, 0);
        }
        assert.equal(Object.isFrozen(result), true);
      }
    }
    assert.ok(totalPermitted >= 55, `Expected comprehensive transition matrix, got ${totalPermitted}`);
  });

  it('rejects EVERY forbidden transition (skipped, backward, self-loop, terminal exit) across all 12 machines', () => {
    let totalForbidden = 0;
    for (const [domainKey, spec] of Object.entries(DELIVERY_WORKFLOW_MACHINES)) {
      const domain = domainKey as DeliveryWorkflowDomain;
      const permittedSet = new Set(spec.transitions.map((t) => `${t.from}=>${t.to}`));
      for (const from of spec.states) {
        for (const to of spec.states) {
          if (permittedSet.has(`${from}=>${to}`)) continue;
          totalForbidden += 1;
          const req: DeliveryTransitionRequest = {
            domain,
            tenantId: TENANT,
            currentState: from,
            targetState: to,
            currentVersion: 1,
            command: {
              contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
              operationId: `op-forb-${domain}-${from}-${to}`,
              idempotencyKey: `idem-forb-${domain}-${from}-${to}`,
              requestHashSha256: HASH_OK,
              expectedVersion: 1,
              occurredAtUtc: NOW,
              evidenceKeys: [],
              referenceKeys: [],
              reason: 'Forbidden test',
              approvalRefId: null,
              initiatorActorId: ISSUER,
            },
            tenantContext: TENANT_CTX,
            principal: makePrincipal(),
          };
          const res = evaluateDeliveryTransition(req);
          assert.equal(res.allowed, false, `Expected ${domain} ${from}->${to} rejected`);
          const expectedCode = spec.terminals.has(from)
            ? DeliveryWorkflowErrorCode.TerminalStateLocked
            : DeliveryWorkflowErrorCode.IllegalTransition;
          assert.equal(res.code, expectedCode, `${domain} ${from}->${to}`);
          assert.ok(res.recoveryPath.length > 0);
        }
      }
    }
    assert.ok(totalForbidden >= 300, `Expected exhaustive forbidden matrix, got ${totalForbidden}`);
    assert.equal(listPermittedTransitionsFrom('delivery_trip', 'closed').length, 0);
    assert.equal(getDeliveryTransitionRule('delivery_trip', 'draft', 'dispatched'), null);
  });

  it('rejects unauthorized actors, AI agents, cross-tenant references, unverified tenant context, and hostile/override keys', () => {
    const rule = getDeliveryTransitionRule('delivery_trip', 'draft', 'planned')!;

    // Missing permission
    const noPerm = evaluateDeliveryTransition(
      makeValidRequest('delivery_trip', rule, {
        principal: makePrincipal({ permissions: [] }),
      }),
    );
    assert.equal(noPerm.allowed, false);
    assert.equal(noPerm.code, DeliveryWorkflowErrorCode.PermissionDenied);

    // AI agent mutation ban
    const aiRes = evaluateDeliveryTransition(
      makeValidRequest('delivery_trip', rule, {
        principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
      }),
    );
    assert.equal(aiRes.allowed, false);
    assert.equal(aiRes.code, DeliveryWorkflowErrorCode.AiMutationForbidden);

    // Cross-tenant principal
    const xPrincipal = evaluateDeliveryTransition(
      makeValidRequest('delivery_trip', rule, {
        principal: makePrincipal({ tenantId: OTHER_TENANT }),
      }),
    );
    assert.equal(xPrincipal.allowed, false);
    assert.equal(xPrincipal.code, DeliveryWorkflowErrorCode.CrossTenantMismatch);

    // Cross-tenant nested reference
    const base = makeValidRequest('delivery_trip', rule);
    const xRef = evaluateDeliveryTransition({
      ...base,
      command: { ...base.command, referenceTenantIds: [TENANT, OTHER_TENANT] },
    });
    assert.equal(xRef.allowed, false);
    assert.equal(xRef.code, DeliveryWorkflowErrorCode.CrossTenantMismatch);

    // Unverified header tenant context
    const unverifiedCtx = evaluateDeliveryTransition(
      makeValidRequest('delivery_trip', rule, {
        tenantContext: { ...TENANT_CTX, source: 'header_unverified' },
      }),
    );
    assert.equal(unverifiedCtx.allowed, false);
    assert.equal(unverifiedCtx.code, DeliveryWorkflowErrorCode.UnverifiedTenantContext);

    // Forged override key
    const forged = { ...base, bypassAuth: true } as unknown as DeliveryTransitionRequest;
    const forgedRes = evaluateDeliveryTransition(forged);
    assert.equal(forgedRes.allowed, false);
    assert.equal(forgedRes.code, DeliveryWorkflowErrorCode.ForgedOverrideKey);
  });

  it('enforces all SoD rules and rejects self-approval', () => {
    // 1. Handover issuer === receiving driver
    const hoRule = getDeliveryTransitionRule('custody_handover', 'pending_handover', 'accepted')!;
    const hoSelf = evaluateDeliveryTransition(
      makeValidRequest('custody_handover', hoRule, {
        facts: { ...makeValidFacts(hoRule), warehouseIssuerActorId: DRIVER, receivingDriverActorId: DRIVER },
      }),
    );
    assert.equal(hoSelf.allowed, false);
    assert.equal(hoSelf.code, DeliveryWorkflowErrorCode.SodViolation);

    // 2. POD verifier === driver
    const podRule = getDeliveryTransitionRule('pod_evidence', 'uploaded_unverified', 'verified')!;
    const podSelf = evaluateDeliveryTransition(
      makeValidRequest('pod_evidence', podRule, {
        principal: makePrincipal({ actorId: DRIVER }),
      }),
    );
    assert.equal(podSelf.allowed, false);
    assert.equal(podSelf.code, DeliveryWorkflowErrorCode.SodViolation);

    // 3. Return receiver === driver
    const retRule = getDeliveryTransitionRule('driver_return_declaration', 'pending_warehouse_unload', 'handed_over_uninspected')!;
    const retSelf = evaluateDeliveryTransition(
      makeValidRequest('driver_return_declaration', retRule, {
        principal: makePrincipal({ actorId: DRIVER }),
      }),
    );
    assert.equal(retSelf.allowed, false);
    assert.equal(retSelf.code, DeliveryWorkflowErrorCode.SodViolation);

    // 4. Cashier verifier === driver
    const cashRule = getDeliveryTransitionRule('collection_evidence', 'pending_verification', 'verified')!;
    const cashSelf = evaluateDeliveryTransition(
      makeValidRequest('collection_evidence', cashRule, {
        principal: makePrincipal({ actorId: DRIVER }),
      }),
    );
    assert.equal(cashSelf.allowed, false);
    assert.equal(cashSelf.code, DeliveryWorkflowErrorCode.SodViolation);

    // 5. Self-approval on trip close
    const closeRule = getDeliveryTransitionRule('delivery_trip', 'reconciling', 'closed')!;
    const closeReq = makeValidRequest('delivery_trip', closeRule);
    const selfAppr = evaluateDeliveryTransition({
      ...closeReq,
      command: { ...closeReq.command, initiatorActorId: SUPERVISOR, approverActorId: SUPERVISOR },
    });
    assert.equal(selfAppr.allowed, false);
    assert.equal(selfAppr.code, DeliveryWorkflowErrorCode.SodViolation);
  });

  it('enforces optimistic concurrency, idempotent duplicate detection, payload conflict detection, and missing evidence/approval', () => {
    const rule = getDeliveryTransitionRule('delivery_trip', 'reconciling', 'closed')!;
    const req = makeValidRequest('delivery_trip', rule);

    // Stale version
    const stale = evaluateDeliveryTransition({ ...req, currentVersion: 3 });
    assert.equal(stale.allowed, false);
    assert.equal(stale.code, DeliveryWorkflowErrorCode.VersionConflict);

    // Exact duplicate replay -> idempotentReplay: true
    const dupSame = evaluateDeliveryTransition({
      ...req,
      priorOperationHashes: new Map([[req.command.operationId, req.command.requestHashSha256]]),
    });
    assert.equal(dupSame.allowed, false);
    assert.equal(dupSame.code, DeliveryWorkflowErrorCode.DuplicateIdempotentAck);
    assert.equal(dupSame.idempotentReplay, true);

    // Conflicting payload hash for same operationId
    const dupConflict = evaluateDeliveryTransition({
      ...req,
      priorOperationHashes: new Map([[req.command.operationId, HASH_ALT]]),
    });
    assert.equal(dupConflict.allowed, false);
    assert.equal(dupConflict.code, DeliveryWorkflowErrorCode.IdempotencyPayloadConflict);
    assert.equal(dupConflict.idempotentReplay, false);

    // Missing evidence
    const missEv = evaluateDeliveryTransition({
      ...req,
      command: { ...req.command, evidenceKeys: ['reconciliation_snapshot_ref'] },
    });
    assert.equal(missEv.allowed, false);
    assert.equal(missEv.code, DeliveryWorkflowErrorCode.MissingEvidence);

    // Missing reference
    const missRef = evaluateDeliveryTransition({
      ...req,
      command: { ...req.command, referenceKeys: ['trip_id'] },
    });
    assert.equal(missRef.allowed, false);
    assert.equal(missRef.code, DeliveryWorkflowErrorCode.MissingReference);

    // Missing approval
    const missAppr = evaluateDeliveryTransition({
      ...req,
      command: { ...req.command, approvalRefId: null },
    });
    assert.equal(missAppr.allowed, false);
    assert.equal(missAppr.code, DeliveryWorkflowErrorCode.MissingApproval);
  });

  it('enforces all critical authority & separation invariants (readiness, line accounting, failed delivery, POD, cash, return, reconciliation, policy gate)', () => {
    // Dispatch without warehouse readiness
    const dispRule = getDeliveryTransitionRule('delivery_trip', 'manifested', 'dispatched')!;
    const noReady = evaluateDeliveryTransition(
      makeValidRequest('delivery_trip', dispRule, {
        facts: { ...makeValidFacts(dispRule), warehouseReadinessStatus: 'blocked' },
      }),
    );
    assert.equal(noReady.code, DeliveryWorkflowErrorCode.WarehouseReadinessRequired);

    // Manifest amendment after handover
    const amendRule = getDeliveryTransitionRule('dispatch_manifest', 'ready_for_handover', 'amended')!;
    const postHoAmend = evaluateDeliveryTransition(
      makeValidRequest('dispatch_manifest', amendRule, {
        facts: { ...makeValidFacts(amendRule), manifestStatusBefore: 'handed_over' },
      }),
    );
    assert.equal(postHoAmend.code, DeliveryWorkflowErrorCode.ManifestImmutable);

    // Delivery completion without exact line accounting conservation
    const delRule = getDeliveryTransitionRule('delivery_stop', 'arrived', 'delivered_pending_pod')!;
    const badAcct = evaluateDeliveryTransition(
      makeValidRequest('delivery_stop', delRule, {
        facts: { ...makeValidFacts(delRule), deliveredQtyScaled: 9_000n, returnedToVehicleQtyScaled: 1_000n, unresolvedQtyScaled: 1_000n },
      }),
    );
    assert.equal(badAcct.code, DeliveryWorkflowErrorCode.DeliveryAccountingIncomplete);

    // Failed delivery with deliveredQty > 0
    const failRule = getDeliveryTransitionRule('delivery_stop', 'arrived', 'failed_pending_return')!;
    const failDel = evaluateDeliveryTransition(
      makeValidRequest('delivery_stop', failRule, {
        facts: { ...makeValidFacts(failRule), deliveredQtyScaled: 1_000n, returnedToVehicleQtyScaled: 9_000n, unresolvedQtyScaled: 0n },
      }),
    );
    assert.equal(failDel.code, DeliveryWorkflowErrorCode.FailedDeliveryDeliveredQty);

    // Failed delivery attempting automatic stock return
    const autoRestock = evaluateDeliveryTransition(
      makeValidRequest('delivery_stop', failRule, {
        facts: { ...makeValidFacts(failRule), autoRestockRequested: true },
      }),
    );
    assert.equal(autoRestock.code, DeliveryWorkflowErrorCode.AutoStockReturnForbidden);

    // POD verification before persistence
    const podRule = getDeliveryTransitionRule('pod_evidence', 'uploaded_unverified', 'verified')!;
    const unpersistedPod = evaluateDeliveryTransition(
      makeValidRequest('pod_evidence', podRule, {
        facts: { ...makeValidFacts(podRule), podStorageConfirmed: false },
      }),
    );
    assert.equal(unpersistedPod.code, DeliveryWorkflowErrorCode.PodPersistenceRequired);

    // POD overwrite forbidden
    const overwritePod = evaluateDeliveryTransition(
      makeValidRequest('pod_evidence', podRule, {
        facts: { ...makeValidFacts(podRule), podAlreadyVerified: true },
      }),
    );
    assert.equal(overwritePod.code, DeliveryWorkflowErrorCode.PodOverwriteForbidden);

    // Cash verification from driver declaration alone
    const cashRule = getDeliveryTransitionRule('collection_evidence', 'pending_verification', 'verified')!;
    const declOnly = evaluateDeliveryTransition(
      makeValidRequest('collection_evidence', cashRule, {
        facts: { ...makeValidFacts(cashRule), cashVerificationRecordPresent: false },
      }),
    );
    assert.equal(declOnly.code, DeliveryWorkflowErrorCode.CashDeclarationOnlyForbidden);

    // Cash variance unresolved / unapproved
    const varCash = evaluateDeliveryTransition(
      makeValidRequest('collection_evidence', cashRule, {
        facts: { ...makeValidFacts(cashRule), cashVerifiedPaisa: 480_000n, cashVariancePaisa: -20_000n, cashVarianceApproved: false },
      }),
    );
    assert.equal(varCash.code, DeliveryWorkflowErrorCode.CashVarianceUnresolved);

    // Reconciliation blocked with unresolved qty or cash variance
    const balRule = getDeliveryTransitionRule('delivery_reconciliation', 'incomplete', 'balanced')!;
    const badRecon = evaluateDeliveryTransition(
      makeValidRequest('delivery_reconciliation', balRule, {
        facts: { ...makeValidFacts(balRule), reconciliationUnresolvedQtyScaled: 500n },
      }),
    );
    assert.equal(badRecon.code, DeliveryWorkflowErrorCode.ReconciliationUnresolved);

    // Physical return claiming commercial return / refund / credit note
    const retRule = getDeliveryTransitionRule('warehouse_return_handover', 'handed_over_uninspected', 'closed_physical_handover')!;
    const commClaim = evaluateDeliveryTransition(
      makeValidRequest('warehouse_return_handover', retRule, {
        facts: { ...makeValidFacts(retRule), returnClaimsCommercialOrFinancial: true },
      }),
    );
    assert.equal(commClaim.code, DeliveryWorkflowErrorCode.ReturnBoundaryViolation);

    // Policy gate P6-OD-08 blocks closed_reconciled unless ratified
    const closeCollRule = getDeliveryTransitionRule('collection_evidence', 'verified_pending_p6_receipt', 'closed_reconciled')!;
    const gated = evaluateDeliveryTransition(
      makeValidRequest('collection_evidence', closeCollRule, { ratifiedPolicyGates: new Set() }),
    );
    assert.equal(gated.allowed, false);
    assert.equal(gated.code, DeliveryWorkflowErrorCode.PolicyGateBlocked);

    // Vehicle used as custodian/driver rejected
    const assignRule = getDeliveryTransitionRule('delivery_trip', 'planned', 'assigned')!;
    const vehDriver = evaluateDeliveryTransition(
      makeValidRequest('delivery_trip', assignRule, {
        facts: { ...makeValidFacts(assignRule), driverIsVehicle: true },
      }),
    );
    assert.equal(vehDriver.code, DeliveryWorkflowErrorCode.VehicleAsCustodianForbidden);
  });

  it('documents all 8 auditable correction/recovery playbooks without resetting terminal states', () => {
    const requiredKinds: DeliveryCorrectionWorkflowKind[] = [
      'wrong_assignment',
      'manifest_amendment_pre_dispatch',
      'interrupted_custody_handover',
      'partial_or_failed_delivery',
      'pod_evidence_rejection',
      'return_quantity_discrepancy',
      'cash_discrepancy',
      'interrupted_reconciliation',
    ];
    assert.equal(Object.keys(DELIVERY_RECOVERY_PLAYBOOK).length, 8);
    for (const kind of requiredKinds) {
      const entry = getDeliveryRecoveryPlaybook(kind);
      assert.ok(entry, `Missing playbook for ${kind}`);
      assert.equal(entry.neverResetsTerminalState, true);
      assert.ok(entry.steps.length >= 3);
      assert.ok(entry.affectedDomains.length >= 1);
    }

    // Exercise interrupted handover reconcile_before_resend recovery transition
    const recRule = getDeliveryTransitionRule('custody_handover', 'ambiguous_pending_reconciliation', 'accepted')!;
    const recRes = evaluateDeliveryTransition(makeValidRequest('custody_handover', recRule));
    assert.equal(recRes.allowed, true);
    assert.equal(recRes.isCorrectionOrRecovery, true);
  });

  it('passes static purity & authority hygiene scan across both P8.04 modules', () => {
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
    ];
    for (const file of ['src/shared/deliveryWorkflowContracts.ts', 'src/shared/deliveryWorkflowValidators.ts']) {
      const src = fs.readFileSync(file, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const tok of forbidden) {
        assert.equal(code.includes(tok), false, `Forbidden token "${tok}" found in ${file}`);
      }
    }
  });
});
