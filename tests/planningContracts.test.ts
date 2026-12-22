import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
  asBatchId,
  asDemandObservationRefId,
  asPlanningEvidenceId,
  asPolicyId,
  asProductId,
  asReplenishmentPlanId,
  asTransferAllocationId,
  asTransferId,
  asTransferLineId,
  asTransferPlanId,
  asUnitId,
  asWarehouseId,
  EvidenceCondition,
  MAX_INVENTORY_SCALED_QUANTITY,
  PLANNING_PERMISSIONS,
  PlanningErrorCode,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  TransferPriority,
  UNRESOLVED_PLANNING_POLICY_DECISIONS,
  validateFreshnessPolicyRef,
  validatePlanningBatchPositionRef,
  validatePlanningEvaluationContext,
  validatePlanningEvidenceRecord,
  validatePolicyReference,
  validateReplenishmentPlanRequest,
  validateReplenishmentPlanResponse,
  validateTransferPlanRequest,
  validateTransferPlanResponse,
  type FreshnessPolicyRef,
  type PlanningBatchPositionRef,
  type PlanningEvaluationContext,
  type PlanningEvidenceRecord,
  type PlanningEvidenceSourceType,
  type PolicyReference,
  type TenantId,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_SRC = asWarehouseId('wh-khi-01');
const WH_DST = asWarehouseId('wh-lhr-02');
const PROD_1 = asProductId('prod-100');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('batch-2027-a');
const EVAL_AT = '2026-12-21T12:00:00.000Z';
const OBS_AT_FRESH = '2026-12-21T11:55:00.000Z'; // 300s old
const OBS_AT_EXACT = '2026-12-21T11:50:00.000Z'; // 600s old (exact boundary)
const OBS_AT_STALE = '2026-12-21T11:49:59.999Z'; // 600.001s old (stale by 1ms)
const BIG_QTY = '9007199254740993'; // > Number.MAX_SAFE_INTEGER

function makeResolvedPolicy(
  id: string,
  domain: PlanningPolicyDomain,
  version = 'v1.0.0',
): PolicyReference {
  return Object.freeze({
    policyId: asPolicyId(id),
    policyDomain: domain,
    version,
    status: PolicyResolutionStatus.Resolved,
    compatibilityTag: 'p3.7-c1',
    ownerApprovalRef: 'owner-apr-001',
    unresolvedReason: null,
  });
}

const FRESHNESS_POL: FreshnessPolicyRef = Object.freeze({
  policyRef: makeResolvedPolicy('pol-fresh', PlanningPolicyDomain.EvidenceFreshness),
  maxAgeSeconds: 600,
});

function makeContext(overrides: Partial<PlanningEvaluationContext> = {}): PlanningEvaluationContext {
  return Object.freeze({
    tenantId: TENANT_A,
    requestedBy: 'user-planner-01',
    evaluatedAt: EVAL_AT,
    schemaVersion: '1.0.0',
    clientTenantTrusted: false,
    ...overrides,
  });
}

function makeEvidence(
  id: string,
  sourceType: PlanningEvidenceSourceType,
  overrides: Partial<PlanningEvidenceRecord> = {},
): PlanningEvidenceRecord {
  return Object.freeze({
    evidenceId: asPlanningEvidenceId(id),
    sourceType,
    sourceEntityRef: `entity-${id}`,
    sourceRevision: 'rev-10',
    revisionStatus: 'KNOWN',
    observedAt: OBS_AT_FRESH,
    evaluatedAt: EVAL_AT,
    completeness: EvidenceCondition.Verified,
    freshness: EvidenceCondition.Verified,
    freshnessPolicyRef: FRESHNESS_POL,
    provenanceRefs: Object.freeze([`prov-${id}`]),
    policyRef: null,
    schemaVersion: '1.0.0',
    conflictsWithEvidenceIds: Object.freeze([]),
    underlyingRecordQueried: false,
    independentlyVerified: false,
    ...overrides,
  });
}

const POS_BATCH: PlanningBatchPositionRef = Object.freeze({
  trackingMode: 'batch_tracked',
  productId: PROD_1,
  baseUnitId: UNIT_EA,
  batchId: BATCH_1,
  expiryDate: '2027-06-30',
  batchEvidenceRef: asPlanningEvidenceId('ev-batch-01'),
});

// ---------------------------------------------------------------------------
// 1. Valid Replenishment & Transfer Planning DTOs (Advisory Only)
// ---------------------------------------------------------------------------

test('1. valid replenishment request & response DTOs pass with distinct BigInt quantities', () => {
  assert.ok(PLANNING_PERMISSIONS.READ_REPLENISHMENT.includes(':replenishment_plan:read'));
  assert.ok(UNRESOLVED_PLANNING_POLICY_DECISIONS.includes('freshness_max_age_thresholds'));

  const req = {
    planId: asReplenishmentPlanId('rplan-001'),
    context: makeContext(),
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: POS_BATCH,
    stockEvidence: makeEvidence('ev-stock', 'stock_projection'),
    reservationEvidence: makeEvidence('ev-rsv', 'reservation_snapshot'),
    pendingTransfers: [
      {
        transferId: asTransferId('trf-in-1'),
        direction: 'inbound' as const,
        warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
        productId: PROD_1,
        quantity: '2000',
        sourceRevision: 'rev-3',
        evidenceId: asPlanningEvidenceId('ev-pt'),
      },
    ],
    pendingTransferEvidence: makeEvidence('ev-pt', 'pending_transfer'),
    demandContext: {
      observationRefId: asDemandObservationRefId('dem-001'),
      windowStartDate: '2026-11-21',
      windowEndDate: '2026-12-20',
      timezone: 'Asia/Karachi',
      evidence: makeEvidence('ev-dem', 'demand_history'),
    },
    policies: {
      minimumStock: makeResolvedPolicy('pol-min', PlanningPolicyDomain.MinimumStock),
      safetyStock: makeResolvedPolicy('pol-safe', PlanningPolicyDomain.SafetyStock),
      replenishmentReview: makeResolvedPolicy('pol-rev', PlanningPolicyDomain.ReplenishmentReview),
      batchEligibility: makeResolvedPolicy('pol-batch', PlanningPolicyDomain.BatchEligibility),
    },
    candidateSources: [
      {
        sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
        surplusEvidence: makeEvidence('ev-surplus', 'candidate_surplus'),
        batchEvidence: [makeEvidence('ev-batch-01', 'batch_expiry_snapshot')],
        claimedSurplusQty: '50000',
      },
    ],
  };

  const reqRes = validateReplenishmentPlanRequest(req);
  assert.equal(reqRes.valid, true, reqRes.valid ? '' : `${reqRes.code}: ${reqRes.message}`);

  const resp = {
    planId: asReplenishmentPlanId('rplan-001'),
    context: makeContext(),
    outcome: PlanningOutcome.ReadyForReview,
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: POS_BATCH,
    replenishmentRequired: true,
    destinationStockEvidence: makeEvidence('ev-stock', 'stock_projection'),
    candidateSources: req.candidateSources,
    quantities: {
      requestedQty: BIG_QTY,
      proposedQty: '9007199254740990',
      eligibleQty: '9007199254740991',
      blockedQty: '2',
    },
    proposedTransferRefs: [asTransferId('trf-prop-1')],
    batchExpiryEvidenceRefs: [asPlanningEvidenceId('ev-batch-01')],
    evidenceSummary: {
      completeness: EvidenceCondition.Verified,
      freshness: EvidenceCondition.Verified,
    },
    reasons: [
      {
        code: PlanningErrorCode.IncompleteBatchEvidence,
        severity: 'warning' as const,
        message: 'Batch expiry review advised before manual transfer drafting.',
        evidenceIds: [asPlanningEvidenceId('ev-batch-01')],
        policyId: asPolicyId('pol-batch'),
      },
    ],
    requiresHumanReview: true,
    isReservation: false,
    isApprovedAllocation: false,
    isDispatchAuthorized: false,
    isInventoryPosted: false,
    mutatesTransferState: false,
    mutatesCustodyState: false,
  };

  const respRes = validateReplenishmentPlanResponse(resp);
  assert.equal(respRes.valid, true, respRes.valid ? '' : `${respRes.code}: ${respRes.message}`);
  assert.equal(respRes.value.isReservation, false);
  assert.equal(respRes.value.isApprovedAllocation, false);
  assert.equal(respRes.value.isDispatchAuthorized, false);
  assert.equal(respRes.value.mutatesTransferState, false);
  assert.equal(respRes.value.mutatesCustodyState, false);
});

test('2. valid transfer planning request & response DTOs pass with explicit non-authority flags', () => {
  const req = {
    planId: asTransferPlanId('tplan-001'),
    context: makeContext(),
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    lines: [
      {
        lineId: asTransferLineId('tl-1'),
        position: POS_BATCH,
        requestedQty: '10000',
        proposedBatchAllocations: [
          {
            trackingMode: 'batch_tracked' as const,
            allocationId: asTransferAllocationId('alloc-1'),
            productId: PROD_1,
            batchId: BATCH_1,
            expiryDate: '2027-06-30',
            batchEvidenceRef: asPlanningEvidenceId('ev-batch-01'),
            proposedQty: '6000',
            isReservation: false as const,
            isApprovedAllocation: false as const,
            isDispatchAuthorized: false as const,
          },
        ],
      },
    ],
    availabilityEvidence: makeEvidence('ev-avail', 'batch_projection'),
    reservationEvidence: makeEvidence('ev-rsv', 'reservation_snapshot'),
    pendingTransfers: [],
    pendingTransferEvidence: makeEvidence('ev-pt', 'pending_transfer'),
    requiredDeliveryWindow: { startDate: '2026-12-23', endDate: '2026-12-25' },
    businessReason: 'Balanced replenishment plan',
    priority: TransferPriority.Normal,
    policies: {
      transferPriority: makeResolvedPolicy('pol-pri', PlanningPolicyDomain.TransferPriority),
      transferApproval: makeResolvedPolicy('pol-apr', PlanningPolicyDomain.TransferApproval),
      batchEligibility: makeResolvedPolicy('pol-bat', PlanningPolicyDomain.BatchEligibility),
    },
  };
  assert.equal(validateTransferPlanRequest(req).valid, true);

  const resp = {
    planId: asTransferPlanId('tplan-001'),
    context: makeContext(),
    outcome: PlanningOutcome.ReadyForReview,
    sourceWarehouse: req.sourceWarehouse,
    destinationWarehouse: req.destinationWarehouse,
    lines: [
      {
        lineId: asTransferLineId('tl-1'),
        position: POS_BATCH,
        quantities: {
          requestedQty: '10000',
          proposedQty: '6000',
          eligibleQty: '8000',
          blockedQty: '2000',
          reviewRequiredQty: '4000',
        },
        proposedBatchAllocations: req.lines[0].proposedBatchAllocations,
        batchExpiryEvidenceRefs: [asPlanningEvidenceId('ev-batch-01')],
      },
    ],
    evidenceSummary: {
      completeness: EvidenceCondition.Verified,
      freshness: EvidenceCondition.Verified,
    },
    reasons: [],
    policyRefs: [req.policies.transferPriority, req.policies.transferApproval],
    requiresHumanReview: true,
    isReservation: false,
    isApprovedAllocation: false,
    isDispatchAuthorized: false,
    isInventoryPosted: false,
    mutatesTransferState: false,
    mutatesCustodyState: false,
  };
  assert.equal(validateTransferPlanResponse(resp).valid, true);
});

// ---------------------------------------------------------------------------
// 3. Evidence Conditions, Evaluation Boundaries & Unknown Revisions
// ---------------------------------------------------------------------------

test('3. enforces evidence conditions, evaluation-time boundaries, and unknown source revisions', () => {
  // Exact maxAgeSeconds boundary passes VERIFIED
  const atBoundary = validatePlanningEvidenceRecord(
    makeEvidence('ev-b', 'stock_projection', { observedAt: OBS_AT_EXACT }),
    EVAL_AT,
  );
  assert.equal(atBoundary.valid, true);

  // 1ms past boundary fails VERIFIED
  const pastBoundary = validatePlanningEvidenceRecord(
    makeEvidence('ev-s', 'stock_projection', { observedAt: OBS_AT_STALE }),
    EVAL_AT,
  );
  assert.equal(pastBoundary.valid, false);
  assert.equal(pastBoundary.code, PlanningErrorCode.StaleEvidence);

  // STALE within maxAgeSeconds fails as contradictory
  const fakeStale = validatePlanningEvidenceRecord(
    makeEvidence('ev-fs', 'stock_projection', {
      observedAt: OBS_AT_EXACT,
      freshness: EvidenceCondition.Stale,
    }),
    EVAL_AT,
  );
  assert.equal(fakeStale.valid, false);
  assert.equal(fakeStale.code, PlanningErrorCode.StaleEvidence);

  // Future observedAt > evaluatedAt rejected
  const futureObs = validatePlanningEvidenceRecord(
    makeEvidence('ev-fut', 'stock_projection', { observedAt: '2026-12-21T12:00:01.000Z' }),
    EVAL_AT,
  );
  assert.equal(futureObs.valid, false);
  assert.equal(futureObs.code, PlanningErrorCode.InvalidTimestamp);

  // Missing sourceRevision must remain UNKNOWN
  const badRev = validatePlanningEvidenceRecord(
    makeEvidence('ev-rev', 'stock_projection', { sourceRevision: null, revisionStatus: 'KNOWN' }),
    EVAL_AT,
  );
  assert.equal(badRev.valid, false);
  assert.equal(badRev.code, PlanningErrorCode.UnknownSourceRevision);

  // CONFLICTING without conflictsWithEvidenceIds rejected
  const emptyConflict = validatePlanningEvidenceRecord(
    makeEvidence('ev-conf', 'stock_projection', {
      completeness: EvidenceCondition.Conflicting,
      conflictsWithEvidenceIds: [],
    }),
    EVAL_AT,
  );
  assert.equal(emptyConflict.valid, false);
  assert.equal(emptyConflict.code, PlanningErrorCode.ConflictingEvidence);

  // Unconfigured freshness threshold (maxAgeSeconds: null) blocks VERIFIED freshness
  const unconfFresh = validatePlanningEvidenceRecord(
    makeEvidence('ev-unconf', 'stock_projection', {
      freshnessPolicyRef: {
        policyRef: makeResolvedPolicy('pol-f2', PlanningPolicyDomain.EvidenceFreshness),
        maxAgeSeconds: null,
      },
    }),
    EVAL_AT,
  );
  assert.equal(unconfFresh.valid, false);
  assert.equal(unconfFresh.code, PlanningErrorCode.PolicyPending);

  // Cannot claim underlyingRecordQueried or independentlyVerified
  const fakeVerified = validatePlanningEvidenceRecord(
    makeEvidence('ev-fv', 'stock_projection', {
      independentlyVerified: true as unknown as false,
    }),
    EVAL_AT,
  );
  assert.equal(fakeVerified.valid, false);
  assert.equal(fakeVerified.code, PlanningErrorCode.AuthorityViolation);
});

// ---------------------------------------------------------------------------
// 4. Policy Versioning Matrix
// ---------------------------------------------------------------------------

test('4. validates policy versioning statuses and rejects missing/incompatible versions', () => {
  const cases: readonly {
    readonly name: string;
    readonly input: unknown;
    readonly expectedValid: boolean;
    readonly expectedCode?: PlanningErrorCode;
  }[] = [
    {
      name: 'resolved policy',
      input: makeResolvedPolicy('p1', PlanningPolicyDomain.MinimumStock),
      expectedValid: true,
    },
    {
      name: 'pending policy with reason',
      input: {
        policyId: asPolicyId('p2'),
        policyDomain: PlanningPolicyDomain.SafetyStock,
        version: null,
        status: PolicyResolutionStatus.Pending,
        compatibilityTag: null,
        ownerApprovalRef: null,
        unresolvedReason: 'Owner safety-stock policy pending (Section 10).',
      },
      expectedValid: true,
    },
    {
      name: 'resolved missing version',
      input: { ...makeResolvedPolicy('p3', PlanningPolicyDomain.MinimumStock), version: null },
      expectedValid: false,
      expectedCode: PlanningErrorCode.PolicyVersionMissing,
    },
    {
      name: 'resolved missing ownerApprovalRef',
      input: {
        ...makeResolvedPolicy('p4', PlanningPolicyDomain.MinimumStock),
        ownerApprovalRef: null,
      },
      expectedValid: false,
      expectedCode: PlanningErrorCode.PolicyPending,
    },
    {
      name: 'version_missing with non-null version',
      input: {
        policyId: asPolicyId('p5'),
        policyDomain: PlanningPolicyDomain.TransferApproval,
        version: 'v1',
        status: PolicyResolutionStatus.VersionMissing,
        compatibilityTag: null,
        ownerApprovalRef: null,
        unresolvedReason: 'Version absent',
      },
      expectedValid: false,
      expectedCode: PlanningErrorCode.PolicyVersionMissing,
    },
    {
      name: 'incompatible missing compatibilityTag',
      input: {
        policyId: asPolicyId('p6'),
        policyDomain: PlanningPolicyDomain.TransferPriority,
        version: 'v0.9',
        status: PolicyResolutionStatus.Incompatible,
        compatibilityTag: null,
        ownerApprovalRef: null,
        unresolvedReason: 'Legacy schema mismatch',
      },
      expectedValid: false,
      expectedCode: PlanningErrorCode.PolicyIncompatible,
    },
  ];

  for (const c of cases) {
    const res = validatePolicyReference(c.input);
    assert.equal(res.valid, c.expectedValid, c.name);
    if (!res.valid && c.expectedCode) {
      assert.equal(res.code, c.expectedCode, c.name);
    }
  }

  assert.equal(
    validateFreshnessPolicyRef({
      policyRef: makeResolvedPolicy('pf', PlanningPolicyDomain.MinimumStock),
      maxAgeSeconds: 60,
    }).valid,
    false,
  );
});

// ---------------------------------------------------------------------------
// 5. Adversarial Matrix: Warehouse, Tenant, Quantities, Batch, Conflicts, Authority
// ---------------------------------------------------------------------------

test('5. table-driven checks for quantities, warehouses, tenant trust, batch integrity & pending transfers', () => {
  // clientTenantTrusted: true rejected
  const trustedCtx = validatePlanningEvaluationContext(
    makeContext({ clientTenantTrusted: true as unknown as false }),
  );
  assert.equal(trustedCtx.valid, false);
  assert.equal(trustedCtx.code, PlanningErrorCode.AuthorityViolation);

  // Batch identity integrity
  const badBatch = validatePlanningBatchPositionRef({ ...POS_BATCH, batchId: null });
  assert.equal(badBatch.valid, false);
  assert.equal(badBatch.code, PlanningErrorCode.IncompleteBatchEvidence);

  const badNonBatch = validatePlanningBatchPositionRef({
    trackingMode: 'non_batch',
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchId: BATCH_1,
    expiryDate: null,
    batchEvidenceRef: null,
  });
  assert.equal(badNonBatch.valid, false);
  assert.equal(badNonBatch.code, PlanningErrorCode.IncompleteBatchEvidence);

  // Same warehouse & cross-tenant transfer plan rejected
  const baseTransferReq = {
    planId: asTransferPlanId('tp-adv'),
    context: makeContext(),
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    lines: [
      {
        lineId: asTransferLineId('tl-1'),
        position: POS_BATCH,
        requestedQty: '1000',
        proposedBatchAllocations: [],
      },
    ],
    availabilityEvidence: makeEvidence('ev-av', 'stock_projection'),
    reservationEvidence: makeEvidence('ev-rs', 'reservation_snapshot'),
    pendingTransfers: [],
    pendingTransferEvidence: makeEvidence('ev-pt', 'pending_transfer'),
    requiredDeliveryWindow: { startDate: '2026-12-23', endDate: '2026-12-24' },
    businessReason: 'Test',
    priority: TransferPriority.Normal,
    policies: {
      transferPriority: makeResolvedPolicy('p-pr', PlanningPolicyDomain.TransferPriority),
      transferApproval: makeResolvedPolicy('p-ap', PlanningPolicyDomain.TransferApproval),
      batchEligibility: makeResolvedPolicy('p-be', PlanningPolicyDomain.BatchEligibility),
    },
  };
  const sameWh = validateTransferPlanRequest(baseTransferReq);
  assert.equal(sameWh.valid, false);
  assert.equal(sameWh.code, PlanningErrorCode.SameWarehouse);

  const crossTenant = validateTransferPlanRequest({
    ...baseTransferReq,
    destinationWarehouse: { tenantId: TENANT_B, warehouseId: WH_DST },
  });
  assert.equal(crossTenant.valid, false);
  assert.equal(crossTenant.code, PlanningErrorCode.TenantMismatch);

  // Conflicting pending transfers detected
  const conflictingPending = validateTransferPlanRequest({
    ...baseTransferReq,
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    pendingTransfers: [
      {
        transferId: asTransferId('trf-dup'),
        direction: 'inbound',
        warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
        productId: PROD_1,
        quantity: '1000',
        sourceRevision: 'rev-1',
        evidenceId: asPlanningEvidenceId('ev-pt-1'),
      },
      {
        transferId: asTransferId('trf-dup'),
        direction: 'outbound',
        warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
        productId: PROD_1,
        quantity: '2000',
        sourceRevision: 'rev-2',
        evidenceId: asPlanningEvidenceId('ev-pt-2'),
      },
    ],
  });
  assert.equal(conflictingPending.valid, false);
  assert.equal(conflictingPending.code, PlanningErrorCode.ConflictingPendingTransfers);

  // Invalid quantities rejected (0, negative, float, number, overflow)
  const badQtys: readonly unknown[] = [
    '0',
    '-100',
    '1.5',
    500,
    (MAX_INVENTORY_SCALED_QUANTITY + 1n).toString(),
  ];
  for (const q of badQtys) {
    const res = validateTransferPlanRequest({
      ...baseTransferReq,
      destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
      lines: [
        {
          lineId: asTransferLineId('tl-1'),
          position: POS_BATCH,
          requestedQty: q as string,
          proposedBatchAllocations: [],
        },
      ],
    });
    assert.equal(res.valid, false, `Expected failure for qty ${String(q)}`);
    assert.ok(
      res.code === PlanningErrorCode.QuantityInvalid ||
        res.code === PlanningErrorCode.QuantityOverflow,
    );
  }
});

// ---------------------------------------------------------------------------
// 6. Outcome Consistency, Authority Violations & Quantity Semantics
// ---------------------------------------------------------------------------

test('6. enforces outcome consistency, proposed vs eligible semantics, and non-authority flags', () => {
  const baseResp = {
    planId: asReplenishmentPlanId('rp-out'),
    context: makeContext(),
    outcome: PlanningOutcome.StaleEvidence,
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: POS_BATCH,
    replenishmentRequired: null,
    destinationStockEvidence: makeEvidence('ev-st', 'stock_projection', {
      observedAt: OBS_AT_STALE,
      freshness: EvidenceCondition.Stale,
    }),
    candidateSources: [],
    quantities: {
      requestedQty: '10000',
      proposedQty: '0',
      eligibleQty: '0',
      blockedQty: '10000',
    },
    proposedTransferRefs: [],
    batchExpiryEvidenceRefs: [],
    evidenceSummary: {
      completeness: EvidenceCondition.Verified,
      freshness: EvidenceCondition.Stale,
    },
    reasons: [
      {
        code: PlanningErrorCode.StaleEvidence,
        severity: 'blocking' as const,
        message: 'Destination stock projection is stale.',
        evidenceIds: [asPlanningEvidenceId('ev-st')],
        policyId: asPolicyId('pol-fresh'),
      },
    ],
    requiresHumanReview: true,
    isReservation: false,
    isApprovedAllocation: false,
    isDispatchAuthorized: false,
    isInventoryPosted: false,
    mutatesTransferState: false,
    mutatesCustodyState: false,
  };

  assert.equal(validateReplenishmentPlanResponse(baseResp).valid, true);

  // Stale outcome with positive proposedQty MUST fail closed
  const staleWithProposal = validateReplenishmentPlanResponse({
    ...baseResp,
    quantities: { requestedQty: '10000', proposedQty: '5000', eligibleQty: '5000', blockedQty: '5000' },
  });
  assert.equal(staleWithProposal.valid, false);
  assert.equal(staleWithProposal.code, PlanningErrorCode.QuantitySemanticsViolation);

  // proposedQty > eligibleQty rejected
  const propOverElig = validateReplenishmentPlanResponse({
    ...baseResp,
    outcome: PlanningOutcome.ReadyForReview,
    evidenceSummary: {
      completeness: EvidenceCondition.Verified,
      freshness: EvidenceCondition.Verified,
    },
    reasons: [],
    quantities: { requestedQty: '10000', proposedQty: '7000', eligibleQty: '6000', blockedQty: '4000' },
  });
  assert.equal(propOverElig.valid, false);
  assert.equal(propOverElig.code, PlanningErrorCode.QuantitySemanticsViolation);

  // Implying reservation authority rejected
  const fakeRsv = validateReplenishmentPlanResponse({
    ...baseResp,
    isReservation: true as unknown as false,
  });
  assert.equal(fakeRsv.valid, false);
  assert.equal(fakeRsv.code, PlanningErrorCode.AuthorityViolation);

  // READY_FOR_REVIEW with blocking reason rejected
  const readyBlocked = validateReplenishmentPlanResponse({
    ...baseResp,
    outcome: PlanningOutcome.ReadyForReview,
    evidenceSummary: {
      completeness: EvidenceCondition.Verified,
      freshness: EvidenceCondition.Verified,
    },
  });
  assert.equal(readyBlocked.valid, false);
  assert.equal(readyBlocked.code, PlanningErrorCode.OutcomeInconsistency);

  // Candidate source cannot claim surplus qty when surplus evidence is stale
  const staleSurplusClaim = validateReplenishmentPlanResponse({
    ...baseResp,
    candidateSources: [
      {
        sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
        surplusEvidence: makeEvidence('ev-ss', 'candidate_surplus', {
          observedAt: OBS_AT_STALE,
          freshness: EvidenceCondition.Stale,
        }),
        batchEvidence: [],
        claimedSurplusQty: '5000',
      },
    ],
  });
  assert.equal(staleSurplusClaim.valid, false);
  assert.equal(staleSurplusClaim.code, PlanningErrorCode.StaleEvidence);
});

// ---------------------------------------------------------------------------
// 7. Determinism, Immutability & Zero Side Effects Static Guard
// ---------------------------------------------------------------------------

test('7. determinism, input immutability, and zero Date.now/DB/network/browser/float side effects', () => {
  const input = makeEvidence('ev-det', 'stock_projection');
  const snapshot = JSON.stringify(input);
  const run1 = validatePlanningEvidenceRecord(input, EVAL_AT);
  const run2 = validatePlanningEvidenceRecord(input, EVAL_AT);
  assert.deepEqual(run1, run2);
  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(run1.valid, true);
  assert.equal(Object.isFrozen(run1.value), true);

  const source = fs.readFileSync('src/shared/planningContracts.ts', 'utf8');
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  const forbidden = [
    'Date.now(',
    'StockLedgerService',
    'fetch(',
    'window.',
    'document.',
    'localStorage',
    'drizzle',
    'parseFloat',
    'Number(',
    'Math.round',
    'Math.floor',
  ];
  for (const token of forbidden) {
    assert.equal(codeOnly.includes(token), false, `Forbidden reference found in code: ${token}`);
  }
});
