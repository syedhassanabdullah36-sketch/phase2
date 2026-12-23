import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADVISORY_PLANNING_NON_CLAIMS,
  asBatchId,
  asPlanningEvidenceId,
  asPolicyId,
  asProductId,
  asTransferAllocationId,
  asTransferId,
  asTransferPlanId,
  asUnitId,
  asWarehouseId,
  BatchLifecycleStatus,
  EvidenceCondition,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  planInterWarehouseTransferQuantity,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  TransferLifecycleStatus,
  TransferQuantityPlanCode,
  type ActorId,
  type BatchAwarePendingTransferInput,
  type ExclusiveTransferClaimInput,
  type PlanningEvidenceRecord,
  type PlanningEvidenceSourceType,
  type PolicyReference,
  type SourceBatchEligibilityEvidence,
  type TenantId,
  type TransferQuantityPlanInput,
} from '../src/shared/index.ts';

const EVALUATED_AT = '2026-12-22T00:00:00Z';
const OBSERVED_AT = '2026-12-21T23:55:00Z';
const BUSINESS_DATE = '2026-12-22';
const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_SRC = asWarehouseId('wh-src');
const WH_DST = asWarehouseId('wh-dst');
const PRODUCT_1 = asProductId('prod-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('BATCH-001');
const BATCH_2 = asBatchId('BATCH-002');
const BATCH_3 = asBatchId('BATCH-003');
const PLAN_1 = asTransferPlanId('tplan-c1');

function makePolicyRef(
  policyId: string,
  policyDomain: PlanningPolicyDomain,
  overrides: Partial<PolicyReference> = {},
): PolicyReference {
  return {
    policyId: asPolicyId(policyId),
    policyDomain,
    version: '1.0.0',
    status: PolicyResolutionStatus.Resolved,
    compatibilityTag: 'p374-compat-v1',
    ownerApprovalRef: 'owner-approval-001',
    unresolvedReason: null,
    ...overrides,
  };
}

function makeEvidence(
  evidenceId: string,
  sourceType: PlanningEvidenceSourceType,
  overrides: Partial<PlanningEvidenceRecord> = {},
): PlanningEvidenceRecord {
  return {
    evidenceId: asPlanningEvidenceId(evidenceId),
    sourceType,
    sourceEntityRef: `${sourceType}:${evidenceId}`,
    sourceRevision: 'rev-1',
    revisionStatus: 'KNOWN',
    observedAt: OBSERVED_AT,
    evaluatedAt: EVALUATED_AT,
    completeness: EvidenceCondition.Verified,
    freshness: EvidenceCondition.Verified,
    freshnessPolicyRef: {
      policyRef: makePolicyRef('pol-fresh', PlanningPolicyDomain.EvidenceFreshness),
      maxAgeSeconds: 3600,
    },
    provenanceRefs: [`prov:${evidenceId}`],
    policyRef: null,
    schemaVersion: '1.0.0',
    conflictsWithEvidenceIds: [],
    underlyingRecordQueried: false,
    independentlyVerified: false,
    ...overrides,
  };
}

function makePending(
  transferId: string,
  direction: 'inbound' | 'outbound',
  warehouseId = WH_DST,
  qty = '2000',
  batchId: string | null = BATCH_1,
): BatchAwarePendingTransferInput {
  const evId = `ev-pt-${transferId}`;
  return {
    ref: {
      transferId: asTransferId(transferId),
      direction,
      warehouse: { tenantId: TENANT_A, warehouseId },
      productId: PRODUCT_1,
      quantity: qty,
      sourceRevision: 'rev-1',
      evidenceId: asPlanningEvidenceId(evId),
    },
    trackingMode: batchId === null ? 'non_batch' : 'batch_tracked',
    baseUnitId: UNIT_EA,
    batchId: batchId as ReturnType<typeof asBatchId> | null,
    expiryDate: batchId === null ? null : '2027-06-30',
    lifecycleStatus: TransferLifecycleStatus.InTransit,
    evidence: makeEvidence(evId, 'pending_transfer'),
  };
}

function makeBatchCandidate(
  batchId: string,
  allocId: string,
  qty: string,
  overrides: Partial<SourceBatchEligibilityEvidence> = {},
): SourceBatchEligibilityEvidence {
  return {
    batchId: asBatchId(batchId),
    allocationId: asTransferAllocationId(allocId),
    lifecycleStatus: BatchLifecycleStatus.Active,
    expiryDate: '2027-06-30',
    eligibleAvailableQty: qty,
    evidence: makeEvidence(`ev-bat-${batchId}`, 'batch_expiry_snapshot'),
    preOrderedFefoRank: null,
    ...overrides,
  };
}

function makeClaim(
  claimId: string,
  qty: string,
  overrides: Partial<ExclusiveTransferClaimInput> = {},
): ExclusiveTransferClaimInput {
  return {
    claimId,
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    productId: PRODUCT_1,
    batchId: BATCH_1,
    claimedQty: qty,
    evidenceId: asPlanningEvidenceId(`ev-claim-${claimId}`),
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<TransferQuantityPlanInput> = {},
): TransferQuantityPlanInput {
  return {
    planId: PLAN_1,
    evaluationContext: {
      tenantId: TENANT_A,
      requestedBy: 'actor-planner-1' as ActorId,
      evaluatedAt: EVALUATED_AT,
      schemaVersion: '1.0.0',
      clientTenantTrusted: false,
    },
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: {
      trackingMode: 'batch_tracked',
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batchId: BATCH_1,
      expiryDate: '2027-06-30',
      batchEvidenceRef: asPlanningEvidenceId('ev-batch-pos'),
    },
    requestedTransferQty: '12000',
    destinationNeedQty: '15000',
    destinationNeedAlreadyNetOfInboundPending: false,
    sourceEvidence: {
      physicalAvailableQty: '40000',
      activeReservedQty: '10000', // net 30000
      reservationSubtractedOnce: true,
      attributionScope: 'attributed',
      availabilityEvidence: makeEvidence('ev-src-stock', 'stock_projection'),
      reservationEvidence: makeEvidence('ev-src-res', 'reservation_snapshot'),
      protectionPolicy: {
        policyRef: makePolicyRef('pol-prot', PlanningPolicyDomain.SafetyStock),
        baseUnitId: UNIT_EA,
        protectedBufferQty: '5000',
        allowBatchSplitting: true,
      },
    },
    destinationEvidence: {
      attributionScope: 'attributed',
      availabilityEvidence: makeEvidence('ev-dst-stock', 'stock_projection'),
    },
    pendingTransfers: [
      makePending('trf-src-out', 'outbound', WH_SRC, '4000', BATCH_1),
      makePending('trf-dst-in', 'inbound', WH_DST, '3000', BATCH_1),
    ],
    sourceBatchEligibility: [
      makeBatchCandidate('BATCH-002', 'alloc-2', '8000', {
        expiryDate: '2027-09-01',
        preOrderedFefoRank: 1,
      }),
      makeBatchCandidate('BATCH-001', 'alloc-1', '10000', {
        expiryDate: '2027-03-01',
        preOrderedFefoRank: 0,
      }),
    ],
    expiryEvaluationPolicy: {
      businessDate: BUSINESS_DATE,
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
      allowNearExpiryTransfer: false,
    },
    existingClaims: [makeClaim('claim-1', '2000')],
    transferPolicyRef: makePolicyRef('pol-trf', PlanningPolicyDomain.TransferApproval),
    batchEligibilityPolicyRef: makePolicyRef('pol-bat', PlanningPolicyDomain.BatchEligibility),
    ...overrides,
  };
}

test('1. plans valid batch-tracked transfer preserving caller FEFO order, conservation, and non-claims', () => {
  const input = makeInput();
  const before = JSON.stringify(input);

  // sourceNet = 40000 - 10000 = 30000
  // sourceSurplus = 30000 - 4000 (out) - 5000 (buf) - 2000 (claim) = 19000
  // effectiveNeed = 15000 - 3000 (in) = 12000
  // batchEligible = 10000 + 8000 = 18000
  // recommended = min(12000, 19000, 18000, cap=12000) = 12000
  const res = planInterWarehouseTransferQuantity(input);
  assert.equal(res.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(res.quantities.sourceNetAvailableQty, '30000');
  assert.equal(res.quantities.eligibleSourceSurplusQty, '19000');
  assert.equal(res.quantities.effectiveDestinationNeedQty, '12000');
  assert.equal(res.quantities.recommendedTransferQty, '12000');
  assert.equal(res.quantities.rejectedShortfallQty, '0');
  assert.equal(res.quantities.reviewRequiredQty, '0');
  assert.equal(res.proposedBatchAllocations.length, 2);
  assert.equal(res.proposedBatchAllocations[0].batchId, BATCH_1);
  assert.equal(res.proposedBatchAllocations[0].proposedQty, '10000');
  assert.equal(res.proposedBatchAllocations[1].batchId, BATCH_2);
  assert.equal(res.proposedBatchAllocations[1].proposedQty, '2000');
  assert.equal(res.proposedBatchAllocations[0].isReservation, false);
  assert.equal(res.proposedBatchAllocations[0].isApprovedAllocation, false);
  assert.equal(res.proposedBatchAllocations[0].isDispatchAuthorized, false);
  assert.ok(res.reasons.some((r) => r.code === TransferQuantityPlanCode.FefoOrderPreserved));
  assert.deepEqual(res.nonClaims, ADVISORY_PLANNING_NON_CLAIMS);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(JSON.stringify(input), before);
});

test('2. enforces limiting constraints: destination over-need, source shortage, existing claims, and cap', () => {
  const destLimited = planInterWarehouseTransferQuantity(
    makeInput({ requestedTransferQty: '25000', destinationNeedQty: '8000', pendingTransfers: [] }),
  );
  assert.equal(destLimited.quantities.recommendedTransferQty, '8000');
  assert.equal(destLimited.limitingConstraint, 'DESTINATION_NEED');
  assert.equal(destLimited.quantities.rejectedShortfallQty, '17000');

  const sourceLimited = planInterWarehouseTransferQuantity(
    makeInput({
      requestedTransferQty: '15000',
      destinationNeedQty: '15000',
      pendingTransfers: [],
      existingClaims: [],
      sourceEvidence: {
        ...makeInput().sourceEvidence,
        physicalAvailableQty: '12000',
        activeReservedQty: '1000', // net 11000 - buf 5000 = 6000
      },
    }),
  );
  assert.equal(sourceLimited.quantities.recommendedTransferQty, '6000');
  assert.equal(sourceLimited.limitingConstraint, 'SOURCE_SURPLUS');
  assert.equal(sourceLimited.quantities.rejectedShortfallQty, '9000');

  const claimLimited = planInterWarehouseTransferQuantity(
    makeInput({
      requestedTransferQty: '15000',
      destinationNeedQty: '15000',
      pendingTransfers: [],
      existingClaims: [makeClaim('claim-big', '18000')], // 30000 - 5000 - 18000 = 7000
    }),
  );
  assert.equal(claimLimited.quantities.recommendedTransferQty, '7000');
  assert.equal(claimLimited.limitingConstraint, 'EXISTING_CLAIMS');
});

test('3. rejects unspecified inbound netting basis, over-reservation, and legacy_unassigned', () => {
  const ambiguousNetting = planInterWarehouseTransferQuantity(
    makeInput({ destinationNeedAlreadyNetOfInboundPending: null }),
  );
  assert.equal(ambiguousNetting.outcome, PlanningOutcome.InsufficientEvidence);
  assert.ok(
    ambiguousNetting.reasons.some(
      (r) => r.code === TransferQuantityPlanCode.NeedNettingBasisUnspecified,
    ),
  );

  const overReserved = planInterWarehouseTransferQuantity(
    makeInput({
      sourceEvidence: {
        ...makeInput().sourceEvidence,
        physicalAvailableQty: '5000',
        activeReservedQty: '9000',
      },
    }),
  );
  assert.equal(overReserved.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(overReserved.reasons.some((r) => r.code === TransferQuantityPlanCode.OverReserved));

  const legacySrc = planInterWarehouseTransferQuantity(
    makeInput({
      sourceEvidence: { ...makeInput().sourceEvidence, attributionScope: 'legacy_unassigned' },
    }),
  );
  assert.equal(legacySrc.outcome, PlanningOutcome.InsufficientEvidence);
  assert.ok(
    legacySrc.reasons.some((r) => r.code === TransferQuantityPlanCode.LegacyAttributionBlocked),
  );
});

test('4. delegates expiry checks to P3.4 deriveExpiryClassification and holds near-expiry for review', () => {
  const res = planInterWarehouseTransferQuantity(
    makeInput({
      requestedTransferQty: '10000',
      destinationNeedQty: '10000',
      pendingTransfers: [],
      existingClaims: [],
      expiryEvaluationPolicy: {
        businessDate: BUSINESS_DATE,
        boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: 30,
        allowNearExpiryTransfer: null,
      },
      sourceBatchEligibility: [
        makeBatchCandidate('BATCH-EXP', 'alloc-exp', '5000', { expiryDate: '2026-12-22' }), // expired on_or_after
        makeBatchCandidate('BATCH-NEAR', 'alloc-near', '6000', { expiryDate: '2027-01-05' }), // near expiry (14d)
        makeBatchCandidate('BATCH-QUAR', 'alloc-q', '4000', {
          lifecycleStatus: BatchLifecycleStatus.Quarantined,
        }),
        makeBatchCandidate('BATCH-OK', 'alloc-ok', '4000', { expiryDate: '2027-06-30' }),
      ],
    }),
  );
  assert.equal(res.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(res.limitingConstraint, 'BATCH_ELIGIBILITY');
  assert.equal(res.quantities.recommendedTransferQty, '4000');
  assert.equal(res.quantities.reviewRequiredQty, '6000');
  assert.equal(res.quantities.rejectedShortfallQty, '0');
  assert.equal(res.proposedBatchAllocations[0].expiryClassification, ExpiryClassification.Fresh);
  assert.equal(res.excludedBatches.length, 3);

  const missingExpPolicy = planInterWarehouseTransferQuantity(
    makeInput({ expiryEvaluationPolicy: null }),
  );
  assert.equal(missingExpPolicy.outcome, PlanningOutcome.PolicyPending);
  assert.ok(
    missingExpPolicy.reasons.some(
      (r) => r.code === TransferQuantityPlanCode.BatchExpiryPolicyMissing,
    ),
  );
});

test('5. detects duplicate claims, duplicate pending transfers, and duplicate batch candidates', () => {
  const dupClaim = planInterWarehouseTransferQuantity(
    makeInput({ existingClaims: [makeClaim('claim-dup', '1000'), makeClaim('claim-dup', '1000')] }),
  );
  assert.equal(dupClaim.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(dupClaim.reasons.some((r) => r.code === TransferQuantityPlanCode.DuplicateClaim));

  const dupPending = planInterWarehouseTransferQuantity(
    makeInput({
      pendingTransfers: [
        makePending('trf-dup', 'outbound', WH_SRC, '1000', BATCH_1),
        makePending('trf-dup', 'outbound', WH_SRC, '1000', BATCH_1),
      ],
    }),
  );
  assert.equal(dupPending.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    dupPending.reasons.some((r) => r.code === TransferQuantityPlanCode.DuplicatePendingTransfer),
  );

  const dupBatch = planInterWarehouseTransferQuantity(
    makeInput({
      sourceBatchEligibility: [
        makeBatchCandidate(BATCH_3, 'a1', '2000'),
        makeBatchCandidate(BATCH_3, 'a2', '2000'),
      ],
    }),
  );
  assert.equal(dupBatch.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    dupBatch.reasons.some((r) => r.code === TransferQuantityPlanCode.DuplicateBatchCandidate),
  );
});

test('6. rejects cross-tenant, same-warehouse, missing need, stale evidence, pending policy, and malformed inputs', () => {
  const crossTenant = planInterWarehouseTransferQuantity(
    makeInput({
      sourceWarehouse: { tenantId: TENANT_B, warehouseId: WH_SRC },
      existingClaims: [
        makeClaim('c-xt', '500', { sourceWarehouse: { tenantId: TENANT_B, warehouseId: WH_SRC } }),
      ],
    }),
  );
  assert.equal(crossTenant.outcome, PlanningOutcome.Blocked);
  assert.equal(
    crossTenant.reasons.filter((r) => r.code === TransferQuantityPlanCode.TenantMismatch).length,
    2,
  );

  const sameWh = planInterWarehouseTransferQuantity(
    makeInput({ destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC } }),
  );
  assert.equal(sameWh.outcome, PlanningOutcome.Blocked);
  assert.ok(sameWh.reasons.some((r) => r.code === TransferQuantityPlanCode.SameWarehouse));

  const missingNeed = planInterWarehouseTransferQuantity(
    makeInput({ destinationNeedQty: null }),
  );
  assert.equal(missingNeed.outcome, PlanningOutcome.InsufficientEvidence);

  const stale = planInterWarehouseTransferQuantity(
    makeInput({
      sourceEvidence: {
        ...makeInput().sourceEvidence,
        availabilityEvidence: makeEvidence('ev-src-stock', 'stock_projection', {
          freshness: EvidenceCondition.Stale,
        }),
      },
    }),
  );
  assert.equal(stale.outcome, PlanningOutcome.StaleEvidence);

  const pendingPol = planInterWarehouseTransferQuantity(
    makeInput({
      transferPolicyRef: makePolicyRef('pol-trf', PlanningPolicyDomain.TransferApproval, {
        status: PolicyResolutionStatus.Pending,
        version: null,
        unresolvedReason: 'Pending approval matrix',
      }),
    }),
  );
  assert.equal(pendingPol.outcome, PlanningOutcome.PolicyPending);

  for (const bad of [null, undefined, [], 123, 'x']) {
    const r = planInterWarehouseTransferQuantity(bad);
    assert.equal(r.outcome, PlanningOutcome.Blocked);
    assert.equal(r.quantities.recommendedTransferQty, null);
  }
});

test('7. non-batch planning succeeds without batch records and results are permutation-invariant', () => {
  const nb = planInterWarehouseTransferQuantity(
    makeInput({
      position: {
        trackingMode: 'non_batch',
        productId: PRODUCT_1,
        baseUnitId: UNIT_EA,
        batchId: null,
        expiryDate: null,
        batchEvidenceRef: null,
      },
      pendingTransfers: [makePending('trf-nb-in', 'inbound', WH_DST, '2000', null)],
      sourceBatchEligibility: [],
      expiryEvaluationPolicy: null,
      existingClaims: [makeClaim('c-nb', '1000', { batchId: null })],
    }),
  );
  assert.equal(nb.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(nb.quantities.recommendedTransferQty, '12000');
  assert.equal(nb.quantities.batchEligibleQty, null);
  assert.equal(nb.proposedBatchAllocations.length, 0);

  const b1 = makeBatchCandidate('BATCH-001', 'a1', '7000', { preOrderedFefoRank: 0 });
  const b2 = makeBatchCandidate('BATCH-002', 'a2', '9000', { preOrderedFefoRank: 1 });
  const p1 = makePending('trf-p1', 'outbound', WH_SRC, '1000', BATCH_1);
  const p2 = makePending('trf-p2', 'inbound', WH_DST, '2000', BATCH_1);
  const r1 = planInterWarehouseTransferQuantity(
    makeInput({ sourceBatchEligibility: [b1, b2], pendingTransfers: [p1, p2] }),
  );
  const r2 = planInterWarehouseTransferQuantity(
    makeInput({ sourceBatchEligibility: [b2, b1], pendingTransfers: [p2, p1] }),
  );
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));
});
