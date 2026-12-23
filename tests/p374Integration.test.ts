import assert from 'node:assert/strict';
import test from 'node:test';
import * as barrel from '../src/shared/index.ts';
import * as modA from '../src/shared/replenishmentPlanningContracts.ts';
import * as modB from '../src/shared/replenishmentRecommendationRules.ts';
import * as modC from '../src/shared/transferQuantityPlanning.ts';
import * as modD from '../src/shared/batchFefoReservationPlanning.ts';
import * as modE from '../src/shared/planningExplainabilityDiagnostics.ts';
import {
  ADVISORY_PLANNING_NON_CLAIMS,
  asBatchId,
  asPlanningEvidenceId,
  asPolicyId,
  asProductId,
  asReplenishmentPlanId,
  asReservationAllocationId,
  asTransferAllocationId,
  asTransferId,
  asTransferPlanId,
  asUnitId,
  asWarehouseId,
  BatchLifecycleStatus,
  buildPlanningExplainabilityReport,
  evaluateBatchFefoReservationEligibility,
  evaluateReplenishmentRecommendation,
  EvidenceCondition,
  ExpiryBoundaryPolicy,
  planInterWarehouseTransferQuantity,
  PlanningDiagnosticCode,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  ReservationAllocationStatus,
  ReservationStatus,
  TRACKED_P374A_UPSTREAM_FINDINGS,
  TransferLifecycleStatus,
  UNRESOLVED_REPLENISHMENT_PLANNING_POLICIES,
  type ActorId,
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

function makePolicy(id: string, domain: PlanningPolicyDomain, resolved = true): PolicyReference {
  return {
    policyId: asPolicyId(id),
    policyDomain: domain,
    version: resolved ? '1.0.0' : null,
    status: resolved ? PolicyResolutionStatus.Resolved : PolicyResolutionStatus.Pending,
    compatibilityTag: 'p374-compat-v1',
    ownerApprovalRef: resolved ? 'owner-approval-001' : null,
    unresolvedReason: resolved ? null : 'Awaiting owner approval',
  };
}

function makeEvidence(
  id: string,
  sourceType: PlanningEvidenceSourceType,
  freshness: EvidenceCondition = EvidenceCondition.Verified,
): PlanningEvidenceRecord {
  return {
    evidenceId: asPlanningEvidenceId(id),
    sourceType,
    sourceEntityRef: `${sourceType}:${id}`,
    sourceRevision: 'rev-1',
    revisionStatus: 'KNOWN',
    observedAt: OBSERVED_AT,
    evaluatedAt: EVALUATED_AT,
    completeness: EvidenceCondition.Verified,
    freshness,
    freshnessPolicyRef: {
      policyRef: makePolicy('pol-fresh', PlanningPolicyDomain.EvidenceFreshness),
      maxAgeSeconds: 3600,
    },
    provenanceRefs: [`prov:${id}`],
    policyRef: null,
    schemaVersion: '1.0.0',
    conflictsWithEvidenceIds: [],
    underlyingRecordQueried: false,
    independentlyVerified: false,
  };
}

function makeContext(tenantId: TenantId = TENANT_A) {
  return {
    tenantId,
    requestedBy: 'actor-int-1' as ActorId,
    evaluatedAt: EVALUATED_AT,
    schemaVersion: '1.0.0',
    clientTenantTrusted: false as const,
  };
}

function assertNonClaims(nc: typeof ADVISORY_PLANNING_NON_CLAIMS): void {
  assert.equal(nc.requiresHumanReview, true);
  assert.equal(nc.isReservation, false);
  assert.equal(nc.isApprovedAllocation, false);
  assert.equal(nc.isDispatchAuthorized, false);
  assert.equal(nc.isInventoryPosted, false);
  assert.equal(nc.mutatesTransferState, false);
  assert.equal(nc.mutatesCustodyState, false);
  assert.equal(nc.isDemandForecast, false);
  assert.equal(nc.autonomousExecutionAuthorized, false);
}

test('I1. P3.7.4 A–E public exports are discoverable from shared barrel with zero collisions', () => {
  const modules = [modA, modB, modC, modD, modE];
  const seen = new Set<string>();
  let total = 0;
  for (const mod of modules) {
    for (const key of Object.keys(mod)) {
      total += 1;
      assert.equal(seen.has(key), false, `Duplicate runtime export detected: ${key}`);
      seen.add(key);
      assert.equal(key in barrel, true, `Export missing from src/shared/index.ts: ${key}`);
    }
  }
  assert.equal(total, 21);
  assert.equal(Object.isFrozen(UNRESOLVED_REPLENISHMENT_PLANNING_POLICIES), true);
  assert.equal(Object.isFrozen(TRACKED_P374A_UPSTREAM_FINDINGS), true);
  assert.ok(TRACKED_P374A_UPSTREAM_FINDINGS.p373CombinedOpen.includes('OBS-FR-01'));
  assert.ok(
    TRACKED_P374A_UPSTREAM_FINDINGS.productionBlockers.includes('WAREHOUSE_POSTING_DISABLED'),
  );
});

test('I2. non-batch end-to-end A->B->C->E pipeline enforces MOQ rounding, netting, non-claims, and immutability', () => {
  const ctx = makeContext();
  const repInput = {
    planId: asReplenishmentPlanId('rplan-nb-int'),
    evaluationContext: ctx,
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: {
      trackingMode: 'non_batch' as const,
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batchId: null,
      expiryDate: null,
      batchEvidenceRef: null,
    },
    destinationAvailableUnreservedQty: '3000',
    reservationSubtractedOnce: true as const,
    attributionScope: 'attributed' as const,
    stockEvidence: makeEvidence('ev-nb-dst-st', 'stock_projection'),
    reservationEvidence: makeEvidence('ev-nb-dst-rv', 'reservation_snapshot'),
    thresholdPolicy: {
      policyRef: makePolicy('pol-min-nb', PlanningPolicyDomain.MinimumStock),
      baseUnitId: UNIT_EA,
      minimumStockQty: '10000',
      safetyStockQty: '4000',
      targetStockQty: '18000',
      reorderPointQty: null,
      leadTimeDays: 2,
      reviewPeriodDays: 7,
      allowCrossWarehouseSplitting: false,
      minimumOrderMultipleQty: '5000',
    },
    demandObservation: null,
    pendingTransfers: [
      {
        ref: {
          transferId: asTransferId('trf-nb-in-1'),
          direction: 'inbound' as const,
          warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
          productId: PRODUCT_1,
          quantity: '2000',
          sourceRevision: 'rev-1',
          evidenceId: asPlanningEvidenceId('ev-pt-nb-1'),
        },
        trackingMode: 'non_batch' as const,
        baseUnitId: UNIT_EA,
        batchId: null,
        expiryDate: null,
        lifecycleStatus: TransferLifecycleStatus.InTransit,
        evidence: makeEvidence('ev-pt-nb-1', 'pending_transfer'),
      },
    ],
    candidateDonors: [],
    policyEnvelope: null,
  };

  // net = 3000 + 2000 = 5000; rawShortfall = 18000 - 5000 = 13000; MOQ(5000) -> 15000
  const bRes = evaluateReplenishmentRecommendation(repInput);
  assert.equal(bRes.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(bRes.recommendedQty, '15000');
  assertNonClaims(bRes.nonClaims);

  const cRes = planInterWarehouseTransferQuantity({
    planId: asTransferPlanId('tplan-nb-int'),
    evaluationContext: ctx,
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: repInput.position,
    requestedTransferQty: bRes.recommendedQty,
    destinationNeedQty: bRes.recommendedQty,
    destinationNeedAlreadyNetOfInboundPending: true,
    sourceEvidence: {
      physicalAvailableQty: '25000',
      activeReservedQty: '5000', // net 20000 - buf 5000 = 15000
      reservationSubtractedOnce: true,
      attributionScope: 'attributed',
      availabilityEvidence: makeEvidence('ev-nb-src-st', 'stock_projection'),
      reservationEvidence: makeEvidence('ev-nb-src-rv', 'reservation_snapshot'),
      protectionPolicy: {
        policyRef: makePolicy('pol-prot-nb', PlanningPolicyDomain.SafetyStock),
        baseUnitId: UNIT_EA,
        protectedBufferQty: '5000',
        allowBatchSplitting: false,
      },
    },
    destinationEvidence: {
      attributionScope: 'attributed',
      availabilityEvidence: makeEvidence('ev-nb-dst-st2', 'stock_projection'),
    },
    pendingTransfers: [],
    sourceBatchEligibility: [],
    expiryEvaluationPolicy: null,
    existingClaims: [],
    transferPolicyRef: makePolicy('pol-trf-nb', PlanningPolicyDomain.TransferApproval),
    batchEligibilityPolicyRef: makePolicy('pol-bat-nb', PlanningPolicyDomain.BatchEligibility),
  });
  assert.equal(cRes.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(cRes.quantities.recommendedTransferQty, '15000');
  assertNonClaims(cRes.nonClaims);

  const eRes = buildPlanningExplainabilityReport({
    replenishmentResult: bRes,
    transferResult: cRes,
    batchResult: null,
    callerAssumptions: [
      { assumptionId: 'a-1', statement: 'Carrier truck available tomorrow', sourceRef: null },
    ],
  });
  assert.equal(eRes.overallOutcome, PlanningOutcome.ReadyForReview);
  assert.equal(eRes.callerAssumptions.length, 1);
  assert.equal(eRes.callerAssumptions[0].verifiedByEvidence, false);
  assert.equal(eRes.diagnostics.some((d) => d.category === 'contradictory_plan_outputs'), false);
  assert.equal(Object.isFrozen(eRes), true);
  assertNonClaims(eRes.nonClaims);
});

test('I3. batch-tracked A->B->D->C->E pipeline conserves exact totals with single reservation deduction', () => {
  const ctx = makeContext();
  const dRes = evaluateBatchFefoReservationEligibility({
    evaluationContext: ctx,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    batches: [
      {
        batchId: BATCH_1,
        allocationId: asTransferAllocationId('al-1'),
        lifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-03-01',
        physicalAvailableQty: '10000',
        preNettedFlag: false,
        preOrderedFefoRank: 0,
        evidence: makeEvidence('ev-b1', 'batch_expiry_snapshot'),
      },
      {
        batchId: BATCH_2,
        allocationId: asTransferAllocationId('al-2'),
        lifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-06-01',
        physicalAvailableQty: '8000',
        preNettedFlag: false,
        preOrderedFefoRank: 1,
        evidence: makeEvidence('ev-b2', 'batch_expiry_snapshot'),
      },
      {
        batchId: BATCH_3,
        allocationId: asTransferAllocationId('al-3'),
        lifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-01-01', // near-expiry (10d)
        physicalAvailableQty: '4000',
        preNettedFlag: false,
        preOrderedFefoRank: null,
        evidence: makeEvidence('ev-b3', 'batch_expiry_snapshot'),
      },
    ],
    reservationAllocations: [
      {
        reservationAllocationId: asReservationAllocationId('ra-b1'),
        reservationId: 'resv-b1',
        batchId: BATCH_1,
        warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
        productId: PRODUCT_1,
        reservationStatus: ReservationStatus.Active,
        allocationStatus: ReservationAllocationStatus.Active,
        remainingQty: '4000',
        attributionScope: 'attributed',
        evidenceId: asPlanningEvidenceId('ev-ra-b1'),
      },
    ],
    reservationEvidence: makeEvidence('ev-rv-snap', 'reservation_snapshot'),
    exclusiveClaims: [],
    expiryEvaluationPolicy: {
      businessDate: BUSINESS_DATE,
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
      allowNearExpiryTransfer: null,
    },
    batchEligibilityPolicyRef: makePolicy('pol-bat-int', PlanningPolicyDomain.BatchEligibility),
  });
  assert.equal(dRes.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(dRes.totals?.conservationExact, true);
  assert.equal(dRes.totals?.totalPhysicalAvailableQty, '22000');
  assert.equal(dRes.totals?.totalActiveReservedQty, '4000');
  assert.equal(dRes.totals?.totalEligibleQty, '14000'); // 6000 (B1) + 8000 (B2)
  assert.equal(dRes.totals?.totalReviewRequiredQty, '4000'); // B3

  const bRes = evaluateReplenishmentRecommendation(
    {
      planId: asReplenishmentPlanId('rplan-bt-int'),
      evaluationContext: ctx,
      destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
      position: {
        trackingMode: 'batch_tracked',
        productId: PRODUCT_1,
        baseUnitId: UNIT_EA,
        batchId: BATCH_1,
        expiryDate: '2027-03-01',
        batchEvidenceRef: asPlanningEvidenceId('ev-b1'),
      },
      destinationAvailableUnreservedQty: '2000',
      reservationSubtractedOnce: true,
      attributionScope: 'attributed',
      stockEvidence: makeEvidence('ev-bt-dst-st', 'stock_projection'),
      reservationEvidence: makeEvidence('ev-bt-dst-rv', 'reservation_snapshot'),
      thresholdPolicy: {
        policyRef: makePolicy('pol-min-bt', PlanningPolicyDomain.MinimumStock),
        baseUnitId: UNIT_EA,
        minimumStockQty: '8000',
        safetyStockQty: '2000',
        targetStockQty: '14000',
        reorderPointQty: null,
        leadTimeDays: 1,
        reviewPeriodDays: 7,
        allowCrossWarehouseSplitting: false,
        minimumOrderMultipleQty: null,
      },
      demandObservation: null,
      pendingTransfers: [],
      candidateDonors: [],
      policyEnvelope: null,
    },
    {
      destinationAvailabilityBreakdown: {
        physicalAvailableQty: '5000',
        activeReservedQty: '3000',
        blockedUnavailableQty: '500',
        reservationSubtractedOnce: true,
      },
    },
  );
  assert.equal(bRes.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(bRes.recommendedQty, '12000');

  const cRes = planInterWarehouseTransferQuantity({
    planId: asTransferPlanId('tplan-bt-int'),
    evaluationContext: ctx,
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: bRes.position!,
    requestedTransferQty: bRes.recommendedQty,
    destinationNeedQty: bRes.recommendedQty,
    destinationNeedAlreadyNetOfInboundPending: true,
    sourceEvidence: {
      physicalAvailableQty: '22000',
      activeReservedQty: '4000',
      reservationSubtractedOnce: true,
      attributionScope: 'attributed',
      availabilityEvidence: makeEvidence('ev-bt-src-st', 'stock_projection'),
      reservationEvidence: makeEvidence('ev-bt-src-rv', 'reservation_snapshot'),
      protectionPolicy: {
        policyRef: makePolicy('pol-prot-bt', PlanningPolicyDomain.SafetyStock),
        baseUnitId: UNIT_EA,
        protectedBufferQty: '0',
        allowBatchSplitting: true,
      },
    },
    destinationEvidence: {
      attributionScope: 'attributed',
      availabilityEvidence: makeEvidence('ev-bt-dst-st2', 'stock_projection'),
    },
    pendingTransfers: [],
    sourceBatchEligibility: dRes.eligibleBatchEvidence,
    expiryEvaluationPolicy: {
      businessDate: BUSINESS_DATE,
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
      allowNearExpiryTransfer: null,
    },
    existingClaims: [],
    transferPolicyRef: makePolicy('pol-trf-bt', PlanningPolicyDomain.TransferApproval),
    batchEligibilityPolicyRef: makePolicy('pol-bat-int', PlanningPolicyDomain.BatchEligibility),
  });
  assert.equal(cRes.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(cRes.quantities.recommendedTransferQty, '12000');
  assert.equal(cRes.proposedBatchAllocations[0].batchId, BATCH_1);
  assert.equal(cRes.proposedBatchAllocations[0].proposedQty, '6000');
  assert.equal(cRes.proposedBatchAllocations[1].batchId, BATCH_2);
  assert.equal(cRes.proposedBatchAllocations[1].proposedQty, '6000');

  const eRes = buildPlanningExplainabilityReport({
    replenishmentResult: bRes,
    transferResult: cRes,
    batchResult: dRes,
  });
  assert.equal(eRes.overallOutcome, PlanningOutcome.ReadyForReview);
  assert.ok(eRes.riskFlags.includes('stock_shortage'));
  assert.ok(eRes.riskFlags.includes('reservation_pressure'));
  assert.ok(eRes.riskFlags.includes('expiry_exposure'));
  assert.equal(eRes.diagnostics.some((d) => d.code === PlanningDiagnosticCode.ConservationViolation), false);
});

test('I4. cross-tenant, stale, policy-pending, and over-reserved states propagate fail-closed into E', () => {
  const ctx = makeContext(TENANT_A);
  const crossTenantB = evaluateReplenishmentRecommendation({
    planId: asReplenishmentPlanId('rplan-xt'),
    evaluationContext: ctx,
    destinationWarehouse: { tenantId: TENANT_B, warehouseId: WH_DST },
    position: {
      trackingMode: 'non_batch',
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batchId: null,
      expiryDate: null,
      batchEvidenceRef: null,
    },
    destinationAvailableUnreservedQty: '1000',
    reservationSubtractedOnce: true,
    attributionScope: 'attributed',
    stockEvidence: makeEvidence('ev-xt-st', 'stock_projection', EvidenceCondition.Stale),
    reservationEvidence: makeEvidence('ev-xt-rv', 'reservation_snapshot'),
    thresholdPolicy: {
      policyRef: makePolicy('pol-xt', PlanningPolicyDomain.MinimumStock, false),
      baseUnitId: UNIT_EA,
      minimumStockQty: null,
      safetyStockQty: null,
      targetStockQty: null,
      reorderPointQty: null,
      leadTimeDays: null,
      reviewPeriodDays: null,
      allowCrossWarehouseSplitting: null,
      minimumOrderMultipleQty: null,
    },
    demandObservation: null,
    pendingTransfers: [],
    candidateDonors: [],
    policyEnvelope: null,
  });
  assert.equal(crossTenantB.outcome, PlanningOutcome.Blocked);
  assert.equal(crossTenantB.recommendedQty, null);

  const eBlocked = buildPlanningExplainabilityReport({
    replenishmentResult: crossTenantB,
    transferResult: null,
    batchResult: null,
  });
  assert.equal(eBlocked.overallOutcome, PlanningOutcome.Blocked);
  assert.ok(eBlocked.riskFlags.includes('scope_or_validation_block'));

  const overReservedD = evaluateBatchFefoReservationEligibility({
    evaluationContext: ctx,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    batches: [
      {
        batchId: BATCH_1,
        allocationId: asTransferAllocationId('al-or'),
        lifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-06-01',
        physicalAvailableQty: '1000',
        preNettedFlag: false,
        preOrderedFefoRank: 0,
        evidence: makeEvidence('ev-or', 'batch_expiry_snapshot'),
      },
    ],
    reservationAllocations: [
      {
        reservationAllocationId: asReservationAllocationId('ra-or'),
        reservationId: 'resv-or',
        batchId: BATCH_1,
        warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
        productId: PRODUCT_1,
        reservationStatus: ReservationStatus.Active,
        allocationStatus: ReservationAllocationStatus.Active,
        remainingQty: '5000',
        attributionScope: 'attributed',
        evidenceId: asPlanningEvidenceId('ev-ra-or'),
      },
    ],
    reservationEvidence: makeEvidence('ev-rv-or', 'reservation_snapshot'),
    exclusiveClaims: [],
    expiryEvaluationPolicy: {
      businessDate: BUSINESS_DATE,
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
      allowNearExpiryTransfer: false,
    },
    batchEligibilityPolicyRef: makePolicy('pol-bat-or', PlanningPolicyDomain.BatchEligibility),
  });
  assert.equal(overReservedD.outcome, PlanningOutcome.ConflictingEvidence);
  const eOr = buildPlanningExplainabilityReport({
    replenishmentResult: null,
    transferResult: null,
    batchResult: overReservedD,
  });
  assert.equal(eOr.overallOutcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(eOr.riskFlags.includes('reservation_pressure'));
  assert.ok(eOr.riskFlags.includes('conflicting_evidence'));
});

test('I5. full A–E pipeline is strictly read-only and emits zero autonomous mutation capabilities', () => {
  const ctx = makeContext();
  const res = buildPlanningExplainabilityReport({
    replenishmentResult: null,
    transferResult: null,
    batchResult: evaluateBatchFefoReservationEligibility({
      evaluationContext: ctx,
      warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batches: [
        {
          batchId: BATCH_1,
          allocationId: asTransferAllocationId('al-ro'),
          lifecycleStatus: BatchLifecycleStatus.Active,
          expiryDate: null,
          physicalAvailableQty: '1000',
          preNettedFlag: false,
          preOrderedFefoRank: null,
          evidence: makeEvidence('ev-ro', 'batch_projection'),
        },
      ],
      reservationAllocations: [],
      reservationEvidence: makeEvidence('ev-ro-rv', 'reservation_snapshot'),
      exclusiveClaims: [],
      expiryEvaluationPolicy: null,
      batchEligibilityPolicyRef: makePolicy('pol-bat-ro', PlanningPolicyDomain.BatchEligibility),
    }),
  });
  assertNonClaims(res.nonClaims);
  assert.equal(Object.isFrozen(res.nonClaims), true);
  // Ensure no exported function name across A–E performs posting, mutation, or dispatch
  for (const name of [...Object.keys(modA), ...Object.keys(modB), ...Object.keys(modC), ...Object.keys(modD), ...Object.keys(modE)]) {
    assert.equal(/^(post|mutate|dispatch|createTransfer|reserve|persist|write|delete)/i.test(name), false);
  }
});

test('I6. full A–E pipeline produces byte-identical serialized output across repeated runs', () => {
  const run = () => {
    const ctx = makeContext();
    const dRes = evaluateBatchFefoReservationEligibility({
      evaluationContext: ctx,
      warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batches: [
        {
          batchId: BATCH_2,
          allocationId: asTransferAllocationId('al-2'),
          lifecycleStatus: BatchLifecycleStatus.Active,
          expiryDate: '2027-06-01',
          physicalAvailableQty: '5000',
          preNettedFlag: false,
          preOrderedFefoRank: 1,
          evidence: makeEvidence('ev-d2', 'batch_expiry_snapshot'),
        },
        {
          batchId: BATCH_1,
          allocationId: asTransferAllocationId('al-1'),
          lifecycleStatus: BatchLifecycleStatus.Active,
          expiryDate: '2027-03-01',
          physicalAvailableQty: '5000',
          preNettedFlag: false,
          preOrderedFefoRank: 0,
          evidence: makeEvidence('ev-d1', 'batch_expiry_snapshot'),
        },
      ],
      reservationAllocations: [],
      reservationEvidence: makeEvidence('ev-d-rv', 'reservation_snapshot'),
      exclusiveClaims: [],
      expiryEvaluationPolicy: {
        businessDate: BUSINESS_DATE,
        boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: 30,
        allowNearExpiryTransfer: false,
      },
      batchEligibilityPolicyRef: makePolicy('pol-bat-det', PlanningPolicyDomain.BatchEligibility),
    });
    return buildPlanningExplainabilityReport({
      replenishmentResult: null,
      transferResult: null,
      batchResult: dRes,
    });
  };
  assert.equal(JSON.stringify(run()), JSON.stringify(run()));
});
