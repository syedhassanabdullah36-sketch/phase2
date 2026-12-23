import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADVISORY_PLANNING_NON_CLAIMS,
  asBatchId,
  asPlanningEvidenceId,
  asPolicyId,
  asProductId,
  asReservationAllocationId,
  asTransferAllocationId,
  asTransferPlanId,
  asUnitId,
  asWarehouseId,
  BatchFefoReservationCode,
  BatchLifecycleStatus,
  evaluateBatchFefoReservationEligibility,
  EvidenceCondition,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  planInterWarehouseTransferQuantity,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  ReservationAllocationStatus,
  ReservationStatus,
  type ActorId,
  type BatchExclusiveClaimInput,
  type BatchFefoReservationPlanningInput,
  type BatchReservationAllocationInput,
  type BatchStockReservationInput,
  type PlanningEvidenceRecord,
  type PlanningEvidenceSourceType,
  type PolicyReference,
  type TenantId,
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
const BATCH_4 = asBatchId('BATCH-004');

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

function makeBatch(
  batchId: string,
  allocId: string,
  physQty: string,
  overrides: Partial<BatchStockReservationInput> = {},
): BatchStockReservationInput {
  return {
    batchId: asBatchId(batchId),
    allocationId: asTransferAllocationId(allocId),
    lifecycleStatus: BatchLifecycleStatus.Active,
    expiryDate: '2027-06-30',
    physicalAvailableQty: physQty,
    preNettedFlag: false,
    preOrderedFefoRank: null,
    evidence: makeEvidence(`ev-bat-${batchId}`, 'batch_expiry_snapshot'),
    ...overrides,
  };
}

function makeResv(
  allocId: string,
  batchId: string | null,
  qty: string,
  overrides: Partial<BatchReservationAllocationInput> = {},
): BatchReservationAllocationInput {
  return {
    reservationAllocationId: asReservationAllocationId(allocId),
    reservationId: `resv-${allocId}`,
    batchId: batchId === null ? null : asBatchId(batchId),
    warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    productId: PRODUCT_1,
    reservationStatus: ReservationStatus.Active,
    allocationStatus: ReservationAllocationStatus.Active,
    remainingQty: qty,
    attributionScope: 'attributed',
    evidenceId: asPlanningEvidenceId(`ev-resv-${allocId}`),
    ...overrides,
  };
}

function makeClaim(
  claimId: string,
  batchId: string,
  qty: string,
  overrides: Partial<BatchExclusiveClaimInput> = {},
): BatchExclusiveClaimInput {
  return {
    claimId,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    productId: PRODUCT_1,
    batchId: asBatchId(batchId),
    claimedQty: qty,
    evidenceId: asPlanningEvidenceId(`ev-claim-${claimId}`),
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<BatchFefoReservationPlanningInput> = {},
): BatchFefoReservationPlanningInput {
  return {
    evaluationContext: {
      tenantId: TENANT_A,
      requestedBy: 'actor-planner-1' as ActorId,
      evaluatedAt: EVALUATED_AT,
      schemaVersion: '1.0.0',
      clientTenantTrusted: false,
    },
    warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    batches: [
      makeBatch(BATCH_1, 'a1', '10000', { expiryDate: '2026-12-22', preOrderedFefoRank: 0 }), // expired on_or_after
      makeBatch(BATCH_2, 'a2', '8000', { expiryDate: '2027-01-05', preOrderedFefoRank: 1 }), // near-expiry (14d)
      makeBatch(BATCH_3, 'a3', '12000', { expiryDate: '2027-06-30', preOrderedFefoRank: 2 }), // fresh
      makeBatch(BATCH_4, 'a4', '5000', {
        expiryDate: '2027-09-01',
        lifecycleStatus: BatchLifecycleStatus.Quarantined,
        preOrderedFefoRank: 3,
      }),
    ],
    reservationAllocations: [
      makeResv('ra-1', BATCH_3, '3000'), // active on BATCH_3
      makeResv('ra-2', BATCH_2, '2000', { reservationStatus: ReservationStatus.PartiallyConsumed }), // active on BATCH_2
      makeResv('ra-term', BATCH_3, '9000', { reservationStatus: ReservationStatus.Released }), // terminal excluded
      makeResv('ra-closed', BATCH_3, '7000', { allocationStatus: ReservationAllocationStatus.Closed }), // closed excluded
      makeResv('ra-other-wh', BATCH_3, '8000', { warehouse: { tenantId: TENANT_A, warehouseId: WH_DST } }), // other wh excluded
    ],
    reservationEvidence: makeEvidence('ev-res-snap', 'reservation_snapshot'),
    exclusiveClaims: [makeClaim('cl-1', BATCH_3, '1000')],
    expiryEvaluationPolicy: {
      businessDate: BUSINESS_DATE,
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
      allowNearExpiryTransfer: null,
    },
    batchEligibilityPolicyRef: makePolicyRef('pol-bat', PlanningPolicyDomain.BatchEligibility),
    ...overrides,
  };
}

test('1. mixed batches conserve exact totals and compose cleanly with P3.7.4-C', () => {
  const input = makeInput();
  const before = JSON.stringify(input);

  // Totals:
  // physical = 10000 + 8000 + 12000 + 5000 = 35000
  // reserved = 2000 (B2) + 3000 (B3) = 5000
  // claimed = 1000 (B3)
  // eligible = 8000 (B3: 12000 - 3000 - 1000)
  // excludedIneligible = 10000 (B1 expired) + 5000 (B4 quarantined) = 15000
  // reviewRequired = 6000 (B2 near-expiry: 8000 - 2000)
  // sum = 5000 + 1000 + 8000 + 15000 + 6000 = 35000 === physical
  const res = evaluateBatchFefoReservationEligibility(input);
  assert.equal(res.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(res.fefoOrderSource, 'caller_pre_ordered_fefo_rank');
  assert.equal(res.totals?.totalPhysicalAvailableQty, '35000');
  assert.equal(res.totals?.totalActiveReservedQty, '5000');
  assert.equal(res.totals?.totalExistingClaimedQty, '1000');
  assert.equal(res.totals?.totalEligibleQty, '8000');
  assert.equal(res.totals?.totalExcludedIneligibleQty, '15000');
  assert.equal(res.totals?.totalReviewRequiredQty, '6000');
  assert.equal(res.totals?.conservationExact, true);
  assert.equal(res.totals?.excludedTerminalReservationCount, 2);
  assert.equal(res.totals?.excludedOtherWarehouseReservationCount, 1);
  assert.equal(res.eligibleBatchEvidence.length, 1);
  assert.equal(res.eligibleBatchEvidence[0].batchId, BATCH_3);
  assert.equal(res.eligibleBatchEvidence[0].eligibleAvailableQty, '8000');
  assert.deepEqual(res.nonClaims, ADVISORY_PLANNING_NON_CLAIMS);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(JSON.stringify(input), before);

  // Feed D output directly into C without double-subtracting reservations
  const planC = planInterWarehouseTransferQuantity({
    planId: asTransferPlanId('tplan-dc'),
    evaluationContext: input.evaluationContext,
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: {
      trackingMode: 'batch_tracked',
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batchId: BATCH_3,
      expiryDate: '2027-06-30',
      batchEvidenceRef: asPlanningEvidenceId('ev-bat-BATCH-003'),
    },
    requestedTransferQty: '10000',
    destinationNeedQty: '10000',
    destinationNeedAlreadyNetOfInboundPending: true,
    sourceEvidence: {
      physicalAvailableQty: '12000',
      activeReservedQty: '3000',
      reservationSubtractedOnce: true,
      attributionScope: 'attributed',
      availabilityEvidence: makeEvidence('ev-src-st', 'stock_projection'),
      reservationEvidence: makeEvidence('ev-src-rv', 'reservation_snapshot'),
      protectionPolicy: {
        policyRef: makePolicyRef('pol-prot', PlanningPolicyDomain.SafetyStock),
        baseUnitId: UNIT_EA,
        protectedBufferQty: '0',
        allowBatchSplitting: false,
      },
    },
    destinationEvidence: {
      attributionScope: 'attributed',
      availabilityEvidence: makeEvidence('ev-dst-st', 'stock_projection'),
    },
    pendingTransfers: [],
    sourceBatchEligibility: res.eligibleBatchEvidence,
    expiryEvaluationPolicy: input.expiryEvaluationPolicy,
    existingClaims: [
      {
        claimId: 'cl-1',
        sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
        productId: PRODUCT_1,
        batchId: BATCH_3,
        claimedQty: '1000',
        evidenceId: asPlanningEvidenceId('ev-claim-cl-1'),
      },
    ],
    transferPolicyRef: makePolicyRef('pol-trf', PlanningPolicyDomain.TransferApproval),
    batchEligibilityPolicyRef: input.batchEligibilityPolicyRef,
  });
  assert.equal(planC.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(planC.quantities.recommendedTransferQty, '8000');
});

test('2. respects OnOrAfter vs After expiry boundary policy on exact expiryDate', () => {
  const onOrAfter = evaluateBatchFefoReservationEligibility(
    makeInput({
      batches: [makeBatch(BATCH_1, 'a1', '5000', { expiryDate: BUSINESS_DATE })],
      reservationAllocations: [],
      exclusiveClaims: [],
      expiryEvaluationPolicy: {
        businessDate: BUSINESS_DATE,
        boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: 0,
        allowNearExpiryTransfer: false,
      },
    }),
  );
  assert.equal(onOrAfter.batchPositions[0].expiryClassification, ExpiryClassification.Expired);
  assert.equal(onOrAfter.totals?.totalEligibleQty, '0');

  const after = evaluateBatchFefoReservationEligibility(
    makeInput({
      batches: [makeBatch(BATCH_1, 'a1', '5000', { expiryDate: BUSINESS_DATE })],
      reservationAllocations: [],
      exclusiveClaims: [],
      expiryEvaluationPolicy: {
        businessDate: BUSINESS_DATE,
        boundaryPolicy: ExpiryBoundaryPolicy.After,
        nearExpiryThresholdDays: 0,
        allowNearExpiryTransfer: false,
      },
    }),
  );
  assert.equal(after.batchPositions[0].expiryClassification, ExpiryClassification.NearExpiry);
  assert.equal(after.batchPositions[0].disposition, 'EXCLUDED_NEAR_EXPIRY');
});

test('3. detects duplicate FEFO ranks and expiry-order contradictions without reimplementing FEFO', () => {
  const dupRank = evaluateBatchFefoReservationEligibility(
    makeInput({
      batches: [
        makeBatch(BATCH_1, 'a1', '1000', { preOrderedFefoRank: 0 }),
        makeBatch(BATCH_2, 'a2', '1000', { preOrderedFefoRank: 0 }),
      ],
      reservationAllocations: [],
      exclusiveClaims: [],
    }),
  );
  assert.equal(dupRank.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(dupRank.reasons.some((r) => r.code === BatchFefoReservationCode.DuplicateFefoRank));

  const inverted = evaluateBatchFefoReservationEligibility(
    makeInput({
      batches: [
        makeBatch(BATCH_1, 'a1', '1000', { expiryDate: '2027-09-01', preOrderedFefoRank: 0 }),
        makeBatch(BATCH_2, 'a2', '1000', { expiryDate: '2027-03-01', preOrderedFefoRank: 1 }),
      ],
      reservationAllocations: [],
      exclusiveClaims: [],
    }),
  );
  assert.equal(inverted.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    inverted.reasons.some((r) => r.code === BatchFefoReservationCode.FefoOrderContradiction),
  );

  const unranked = evaluateBatchFefoReservationEligibility(
    makeInput({
      batches: [
        makeBatch(BATCH_2, 'a2', '1000', { expiryDate: '2027-03-01' }),
        makeBatch(BATCH_1, 'a1', '1000', { expiryDate: '2027-09-01' }),
      ],
      reservationAllocations: [],
      exclusiveClaims: [],
    }),
  );
  assert.equal(unranked.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(unranked.fefoOrderSource, 'caller_unranked_utf16_batch_id');
  assert.equal(unranked.batchPositions[0].batchId, BATCH_1);
});

test('4. rejects pre-netted flag, duplicate/legacy/unattributed/orphan/over-reserved reservations', () => {
  const preNetted = evaluateBatchFefoReservationEligibility(
    makeInput({
      batches: [{ ...makeBatch(BATCH_1, 'a1', '5000'), preNettedFlag: true as unknown as false }],
      reservationAllocations: [],
      exclusiveClaims: [],
    }),
  );
  assert.equal(preNetted.outcome, PlanningOutcome.Blocked);
  assert.ok(preNetted.reasons.some((r) => r.code === BatchFefoReservationCode.PreNettedBasisForbidden));

  const dupResv = evaluateBatchFefoReservationEligibility(
    makeInput({
      reservationAllocations: [makeResv('ra-dup', BATCH_3, '1000'), makeResv('ra-dup', BATCH_3, '1000')],
    }),
  );
  assert.equal(dupResv.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    dupResv.reasons.some((r) => r.code === BatchFefoReservationCode.DuplicateReservationAllocation),
  );

  const legacy = evaluateBatchFefoReservationEligibility(
    makeInput({
      reservationAllocations: [makeResv('ra-leg', BATCH_3, '1000', { attributionScope: 'legacy_unassigned' })],
    }),
  );
  assert.equal(legacy.outcome, PlanningOutcome.InsufficientEvidence);
  assert.ok(legacy.reasons.some((r) => r.code === BatchFefoReservationCode.LegacyReservationBlocked));

  const nullBatch = evaluateBatchFefoReservationEligibility(
    makeInput({ reservationAllocations: [makeResv('ra-nb', null, '1000')] }),
  );
  assert.equal(nullBatch.outcome, PlanningOutcome.InsufficientEvidence);
  assert.ok(
    nullBatch.reasons.some((r) => r.code === BatchFefoReservationCode.UnattributedBatchReservation),
  );

  const orphan = evaluateBatchFefoReservationEligibility(
    makeInput({ reservationAllocations: [makeResv('ra-orp', 'BATCH-UNKNOWN', '1000')] }),
  );
  assert.equal(orphan.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(orphan.reasons.some((r) => r.code === BatchFefoReservationCode.OrphanBatchReservation));

  const overReserved = evaluateBatchFefoReservationEligibility(
    makeInput({
      reservationAllocations: [makeResv('ra-big1', BATCH_3, '8000'), makeResv('ra-big2', BATCH_3, '5000')],
      exclusiveClaims: [],
    }),
  );
  assert.equal(overReserved.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(overReserved.reasons.some((r) => r.code === BatchFefoReservationCode.BatchOverReserved));
});

test('5. detects duplicate claims, orphan claims, and claims exceeding unreserved available', () => {
  const dupClaim = evaluateBatchFefoReservationEligibility(
    makeInput({ exclusiveClaims: [makeClaim('c-d', BATCH_3, '1000'), makeClaim('c-d', BATCH_3, '1000')] }),
  );
  assert.equal(dupClaim.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(dupClaim.reasons.some((r) => r.code === BatchFefoReservationCode.DuplicateBatchClaim));

  const orphanClaim = evaluateBatchFefoReservationEligibility(
    makeInput({ exclusiveClaims: [makeClaim('c-o', 'BATCH-GHOST', '1000')] }),
  );
  assert.equal(orphanClaim.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(orphanClaim.reasons.some((r) => r.code === BatchFefoReservationCode.OrphanBatchClaim));

  const excessiveClaim = evaluateBatchFefoReservationEligibility(
    makeInput({
      reservationAllocations: [makeResv('ra-1', BATCH_3, '8000')], // net = 4000
      exclusiveClaims: [makeClaim('c-x', BATCH_3, '5000')], // exceeds 4000
    }),
  );
  assert.equal(excessiveClaim.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    excessiveClaim.reasons.some((r) => r.code === BatchFefoReservationCode.BatchClaimExceedsAvailable),
  );
});

test('6. stale evidence, missing expiry policy, cross-tenant records, and malformed inputs fail closed', () => {
  const stale = evaluateBatchFefoReservationEligibility(
    makeInput({
      reservationEvidence: makeEvidence('ev-res-snap', 'reservation_snapshot', {
        freshness: EvidenceCondition.Stale,
      }),
    }),
  );
  assert.equal(stale.outcome, PlanningOutcome.StaleEvidence);

  const missingPolicy = evaluateBatchFefoReservationEligibility(
    makeInput({ expiryEvaluationPolicy: null }),
  );
  assert.equal(missingPolicy.outcome, PlanningOutcome.PolicyPending);
  assert.ok(missingPolicy.reasons.some((r) => r.code === BatchFefoReservationCode.ExpiryPolicyMissing));

  const crossTenant = evaluateBatchFefoReservationEligibility(
    makeInput({
      reservationAllocations: [
        makeResv('ra-xt', BATCH_3, '1000', { warehouse: { tenantId: TENANT_B, warehouseId: WH_SRC } }),
      ],
    }),
  );
  assert.equal(crossTenant.outcome, PlanningOutcome.Blocked);
  assert.ok(crossTenant.reasons.some((r) => r.code === BatchFefoReservationCode.TenantMismatch));

  for (const bad of [null, undefined, [], 42, 'x']) {
    const r = evaluateBatchFefoReservationEligibility(bad);
    assert.equal(r.outcome, PlanningOutcome.Blocked);
    assert.equal(r.totals, null);
  }
});

test('7. permutation invariance across reordered batches, reservations, and claims', () => {
  const base = makeInput();
  const rev = makeInput({
    batches: [...base.batches].reverse(),
    reservationAllocations: [...base.reservationAllocations].reverse(),
    exclusiveClaims: [...base.exclusiveClaims].reverse(),
  });
  assert.equal(
    JSON.stringify(evaluateBatchFefoReservationEligibility(base)),
    JSON.stringify(evaluateBatchFefoReservationEligibility(rev)),
  );
});
