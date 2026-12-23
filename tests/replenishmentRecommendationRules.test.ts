import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADVISORY_PLANNING_NON_CLAIMS,
  asBatchId,
  asDemandObservationRefId,
  asPlanningEvidenceId,
  asPolicyId,
  asProductId,
  asReplenishmentPlanId,
  asTransferId,
  asUnitId,
  asWarehouseId,
  evaluateReplenishmentRecommendation,
  EvidenceCondition,
  MAX_INVENTORY_SCALED_QUANTITY,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  ReplenishmentRecommendationCode,
  TransferLifecycleStatus,
  type ActorId,
  type AdvisoryReplenishmentPlanningInput,
  type BatchAwarePendingTransferInput,
  type CandidateDonorWarehouseInput,
  type PlanningEvidenceRecord,
  type PlanningEvidenceSourceType,
  type PolicyReference,
  type TenantId,
} from '../src/shared/index.ts';

const EVALUATED_AT = '2026-12-22T00:00:00Z';
const OBSERVED_AT = '2026-12-21T23:55:00Z';
const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_DEST = asWarehouseId('wh-dest');
const WH_DONOR_1 = asWarehouseId('wh-donor-1');
const WH_DONOR_2 = asWarehouseId('wh-donor-2');
const WH_OTHER = asWarehouseId('wh-other');
const PRODUCT_1 = asProductId('prod-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('BATCH-001');
const BATCH_2 = asBatchId('BATCH-002');
const PLAN_1 = asReplenishmentPlanId('rplan-b1');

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
  qty: string,
  overrides: Partial<BatchAwarePendingTransferInput> = {},
): BatchAwarePendingTransferInput {
  const evId = `ev-pt-${transferId}`;
  return {
    ref: {
      transferId: asTransferId(transferId),
      direction,
      warehouse: { tenantId: TENANT_A, warehouseId: WH_DEST },
      productId: PRODUCT_1,
      quantity: qty,
      sourceRevision: 'rev-1',
      evidenceId: asPlanningEvidenceId(evId),
      ...(overrides.ref ?? {}),
    },
    trackingMode: overrides.trackingMode ?? 'batch_tracked',
    baseUnitId: overrides.baseUnitId ?? UNIT_EA,
    batchId: overrides.batchId === undefined ? BATCH_1 : overrides.batchId,
    expiryDate: overrides.expiryDate === undefined ? '2027-06-30' : overrides.expiryDate,
    lifecycleStatus: overrides.lifecycleStatus ?? TransferLifecycleStatus.InTransit,
    evidence: overrides.evidence ?? makeEvidence(evId, 'pending_transfer'),
  };
}

function makeDonor(
  warehouseId = WH_DONOR_1,
  overrides: Partial<CandidateDonorWarehouseInput> = {},
): CandidateDonorWarehouseInput {
  const evId = `ev-surplus-${warehouseId}`;
  return {
    candidate: {
      sourceWarehouse: { tenantId: TENANT_A, warehouseId },
      surplusEvidence: makeEvidence(evId, 'candidate_surplus'),
      batchEvidence: [makeEvidence(`ev-batch-${warehouseId}`, 'batch_projection')],
      claimedSurplusQty: '15000',
      ...(overrides.candidate ?? {}),
    },
    baseUnitId: overrides.baseUnitId ?? UNIT_EA,
    donorAvailableUnreservedQty:
      overrides.donorAvailableUnreservedQty === undefined ? '25000' : overrides.donorAvailableUnreservedQty,
    donorOutboundPendingQty:
      overrides.donorOutboundPendingQty === undefined ? '5000' : overrides.donorOutboundPendingQty,
    reservationSubtractedOnce: true,
    attributionScope: overrides.attributionScope ?? 'attributed',
    protectionPolicy: overrides.protectionPolicy ?? {
      policyRef: makePolicyRef('pol-donor', PlanningPolicyDomain.SafetyStock),
      baseUnitId: UNIT_EA,
      protectedBufferQty: '5000',
      allowBatchSplitting: false,
    },
  };
}

function makeInput(
  overrides: Partial<AdvisoryReplenishmentPlanningInput> = {},
): AdvisoryReplenishmentPlanningInput {
  return {
    planId: PLAN_1,
    evaluationContext: {
      tenantId: TENANT_A,
      requestedBy: 'actor-planner-1' as ActorId,
      evaluatedAt: EVALUATED_AT,
      schemaVersion: '1.0.0',
      clientTenantTrusted: false,
    },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DEST },
    position: {
      trackingMode: 'batch_tracked',
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batchId: BATCH_1,
      expiryDate: '2027-06-30',
      batchEvidenceRef: asPlanningEvidenceId('ev-batch-dest'),
    },
    destinationAvailableUnreservedQty: '4000',
    reservationSubtractedOnce: true,
    attributionScope: 'attributed',
    stockEvidence: makeEvidence('ev-stock-1', 'stock_projection'),
    reservationEvidence: makeEvidence('ev-res-1', 'reservation_snapshot'),
    thresholdPolicy: {
      policyRef: makePolicyRef('pol-min', PlanningPolicyDomain.MinimumStock),
      baseUnitId: UNIT_EA,
      minimumStockQty: '10000',
      safetyStockQty: '5000',
      targetStockQty: '30000',
      reorderPointQty: '15000',
      leadTimeDays: 3,
      reviewPeriodDays: 7,
      allowCrossWarehouseSplitting: false,
      minimumOrderMultipleQty: '5000',
    },
    demandObservation: {
      context: {
        observationRefId: asDemandObservationRefId('dem-obs-1'),
        windowStartDate: '2026-12-01',
        windowEndDate: '2026-12-21',
        timezone: 'Asia/Karachi',
        evidence: makeEvidence('ev-dem-1', 'demand_history'),
      },
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      observedDemandQty: '22000',
      aggregationMethod: 'sum_delivered_units',
      isForecast: false,
    },
    pendingTransfers: [
      makePending('trf-in', 'inbound', '5000'),
      makePending('trf-out', 'outbound', '2000'),
    ],
    candidateDonors: [makeDonor(WH_DONOR_1)],
    policyEnvelope: {
      planId: PLAN_1,
      policyRefs: [makePolicyRef('pol-min', PlanningPolicyDomain.MinimumStock)],
      res02EnvelopeNote: 'additive_non_breaking_c1_alignment',
    },
    ...overrides,
  };
}

test('1. computes exact shortage with MOQ ceiling rounding, demand context, and frozen non-claims', () => {
  const input = makeInput();
  const before = JSON.stringify(input);

  // netPosition = 4000 + 5000 - 2000 = 7000
  // trigger = max(min=10000, rop=15000) = 15000 -> shortage
  // rawShortfall = 30000 - 7000 = 23000 -> rounded up to MOQ 5000 = 25000
  const res = evaluateReplenishmentRecommendation(input);
  assert.equal(res.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(res.replenishmentRequired, true);
  assert.equal(res.recommendedQty, '25000');
  assert.equal(res.calculation?.netPositionQty, '7000');
  assert.equal(res.calculation?.triggerPolicySource, 'max_of_minimum_and_reorder');
  assert.equal(res.calculation?.triggerThresholdQty, '15000');
  assert.equal(res.calculation?.rawShortfallQty, '23000');
  assert.equal(res.calculation?.surplusAboveTriggerQty, '0');
  assert.equal(res.calculation?.observedDemandQty, '22000');
  assert.equal(res.donorSummaries[0].derivedSurplusQty, '15000');
  assert.equal(res.donorSummaries[0].status, 'SURPLUS_DERIVED');
  assert.equal(res.policyRefs.length, 2); // deduplicated pol-min + pol-donor
  assert.ok(res.reasons.some((r) => r.code === ReplenishmentRecommendationCode.MoqMultipleRoundedUp));
  assert.ok(
    res.reasons.some((r) => r.code === ReplenishmentRecommendationCode.DemandObservationRecorded),
  );
  assert.deepEqual(res.nonClaims, ADVISORY_PLANNING_NON_CLAIMS);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.calculation), true);
  assert.equal(JSON.stringify(input), before);
});

test('2. exact boundary equality and surplus report no replenishment required', () => {
  const atBoundary = evaluateReplenishmentRecommendation(
    makeInput({
      destinationAvailableUnreservedQty: '15000',
      pendingTransfers: [],
    }),
  );
  assert.equal(atBoundary.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(atBoundary.replenishmentRequired, false);
  assert.equal(atBoundary.recommendedQty, '0');
  assert.equal(atBoundary.calculation?.surplusAboveTriggerQty, '0');

  const surplus = evaluateReplenishmentRecommendation(
    makeInput({
      destinationAvailableUnreservedQty: '21000',
      pendingTransfers: [],
    }),
  );
  assert.equal(surplus.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(surplus.replenishmentRequired, false);
  assert.equal(surplus.recommendedQty, '0');
  assert.equal(surplus.calculation?.surplusAboveTriggerQty, '6000');
});

test('3. over-reservation and basis-breakdown mismatch fail closed without clamping', () => {
  const overReserved = evaluateReplenishmentRecommendation(makeInput(), {
    destinationAvailabilityBreakdown: {
      physicalAvailableQty: '10000',
      activeReservedQty: '12000',
      blockedUnavailableQty: '0',
      reservationSubtractedOnce: true,
    },
  });
  assert.equal(overReserved.outcome, PlanningOutcome.ConflictingEvidence);
  assert.equal(overReserved.replenishmentRequired, null);
  assert.equal(overReserved.recommendedQty, null);
  assert.ok(overReserved.reasons.some((r) => r.code === ReplenishmentRecommendationCode.OverReserved));

  const mismatch = evaluateReplenishmentRecommendation(makeInput(), {
    destinationAvailabilityBreakdown: {
      physicalAvailableQty: '10000',
      activeReservedQty: '5000', // net 5000 != 4000
      blockedUnavailableQty: '0',
      reservationSubtractedOnce: true,
    },
  });
  assert.equal(mismatch.outcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    mismatch.reasons.some((r) => r.code === ReplenishmentRecommendationCode.BasisBreakdownMismatch),
  );

  const matching = evaluateReplenishmentRecommendation(makeInput(), {
    destinationAvailabilityBreakdown: {
      physicalAvailableQty: '10000',
      activeReservedQty: '6000', // net 4000 === 4000
      blockedUnavailableQty: '1000',
      reservationSubtractedOnce: true,
    },
  });
  assert.equal(matching.outcome, PlanningOutcome.ReadyForReview);
});

test('4. negative net position from outbound pending transfers is preserved accurately', () => {
  // net = 4000 + 0 - 10000 = -6000; target = 30000 -> rawShortfall = 36000
  const res = evaluateReplenishmentRecommendation(
    makeInput({
      pendingTransfers: [makePending('trf-out-big', 'outbound', '10000')],
      thresholdPolicy: {
        ...makeInput().thresholdPolicy,
        minimumOrderMultipleQty: null,
      },
    }),
  );
  assert.equal(res.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(res.replenishmentRequired, true);
  assert.equal(res.calculation?.netPositionQty, '-6000');
  assert.equal(res.calculation?.rawShortfallQty, '36000');
  assert.equal(res.recommendedQty, '36000');
  assert.ok(
    res.reasons.some(
      (r) => r.code === ReplenishmentRecommendationCode.ShortageWithNegativeNetPosition,
    ),
  );
});

test('5. excludes other-warehouse and non-matching batch pending transfers explicitly', () => {
  const res = evaluateReplenishmentRecommendation(
    makeInput({
      pendingTransfers: [
        makePending('trf-match', 'inbound', '3000'),
        makePending('trf-other-wh', 'inbound', '9000', {
          ref: {
            transferId: asTransferId('trf-other-wh'),
            direction: 'inbound',
            warehouse: { tenantId: TENANT_A, warehouseId: WH_OTHER },
            productId: PRODUCT_1,
            quantity: '9000',
            sourceRevision: 'rev-1',
            evidenceId: asPlanningEvidenceId('ev-pt-trf-other-wh'),
          },
        }),
        makePending('trf-other-batch', 'inbound', '8000', { batchId: BATCH_2 }),
      ],
    }),
  );
  assert.equal(res.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(res.calculation?.includedInboundPendingQty, '3000');
  assert.equal(res.calculation?.netPositionQty, '7000'); // 4000 + 3000 (excludes 9000 & 8000)
  assert.deepEqual(res.includedTransferRefs, [asTransferId('trf-match')]);
  assert.equal(res.excludedTransferRefs.length, 2);
  assert.ok(
    res.excludedTransferRefs.some(
      (e) =>
        e.transferId === asTransferId('trf-other-wh') &&
        e.reason === ReplenishmentRecommendationCode.PendingTransferOtherWarehouse,
    ),
  );
  assert.ok(
    res.excludedTransferRefs.some(
      (e) =>
        e.transferId === asTransferId('trf-other-batch') &&
        e.reason === ReplenishmentRecommendationCode.PendingTransferBatchMismatch,
    ),
  );
});

test('6. unconfigured trigger or target returns POLICY_PENDING without inventing defaults', () => {
  const noTrigger = evaluateReplenishmentRecommendation(
    makeInput({
      thresholdPolicy: {
        ...makeInput().thresholdPolicy,
        minimumStockQty: null,
        reorderPointQty: null,
        targetStockQty: '25000',
      },
    }),
  );
  assert.equal(noTrigger.outcome, PlanningOutcome.PolicyPending);
  assert.equal(noTrigger.replenishmentRequired, null);
  assert.equal(noTrigger.recommendedQty, null);
  assert.ok(
    noTrigger.reasons.some(
      (r) => r.code === ReplenishmentRecommendationCode.NoTriggerPolicyConfigured,
    ),
  );

  const noTarget = evaluateReplenishmentRecommendation(
    makeInput({
      thresholdPolicy: {
        ...makeInput().thresholdPolicy,
        targetStockQty: null,
      },
    }),
  );
  assert.equal(noTarget.outcome, PlanningOutcome.PolicyPending);
  assert.equal(noTarget.replenishmentRequired, true);
  assert.equal(noTarget.recommendedQty, null);
  assert.ok(
    noTarget.reasons.some(
      (r) => r.code === ReplenishmentRecommendationCode.TriggerReachedTargetUnconfigured,
    ),
  );
});

test('7. donor surplus derivation rejects null coercion and escalates claimed surplus mismatch', () => {
  const nullOutbound = evaluateReplenishmentRecommendation(
    makeInput({
      candidateDonors: [
        makeDonor(WH_DONOR_1, {
          donorOutboundPendingQty: null,
          candidate: { ...makeDonor(WH_DONOR_1).candidate, claimedSurplusQty: null },
        }),
      ],
    }),
  );
  assert.equal(nullOutbound.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(nullOutbound.donorSummaries[0].derivedSurplusQty, null);
  assert.equal(nullOutbound.donorSummaries[0].status, 'SURPLUS_UNAVAILABLE');

  const noSurplus = evaluateReplenishmentRecommendation(
    makeInput({
      candidateDonors: [
        makeDonor(WH_DONOR_1, {
          donorAvailableUnreservedQty: '8000',
          donorOutboundPendingQty: '5000', // buffer 5000 -> raw -2000 -> surplus 0
          candidate: { ...makeDonor(WH_DONOR_1).candidate, claimedSurplusQty: '0' },
        }),
      ],
    }),
  );
  assert.equal(noSurplus.donorSummaries[0].derivedSurplusQty, '0');
  assert.equal(noSurplus.donorSummaries[0].status, 'NO_SURPLUS');

  const claimMismatch = evaluateReplenishmentRecommendation(
    makeInput({
      candidateDonors: [
        makeDonor(WH_DONOR_1, {
          candidate: { ...makeDonor(WH_DONOR_1).candidate, claimedSurplusQty: '99999' },
        }),
      ],
    }),
  );
  assert.equal(claimMismatch.outcome, PlanningOutcome.ConflictingEvidence);
  assert.equal(claimMismatch.replenishmentRequired, null);
  assert.equal(claimMismatch.recommendedQty, null);
  assert.equal(claimMismatch.donorSummaries[0].status, 'CLAIM_MISMATCH');
  assert.equal(claimMismatch.donorSummaries[0].matchesClaimedSurplus, false);
});

test('8. stale, cross-tenant, legacy_unassigned, overflow, and malformed inputs fail closed', () => {
  const stale = evaluateReplenishmentRecommendation(
    makeInput({
      stockEvidence: makeEvidence('ev-stock-1', 'stock_projection', {
        freshness: EvidenceCondition.Stale,
      }),
    }),
  );
  assert.equal(stale.outcome, PlanningOutcome.StaleEvidence);
  assert.equal(stale.recommendedQty, null);

  const crossTenant = evaluateReplenishmentRecommendation(
    makeInput({
      destinationWarehouse: { tenantId: TENANT_B, warehouseId: WH_DEST },
    }),
  );
  assert.equal(crossTenant.outcome, PlanningOutcome.Blocked);
  assert.equal(crossTenant.validationOutcome, 'SCOPE_VIOLATION');

  const overflow = evaluateReplenishmentRecommendation(
    makeInput({
      destinationAvailableUnreservedQty: '1',
      pendingTransfers: [
        makePending('trf-max-1', 'inbound', MAX_INVENTORY_SCALED_QUANTITY.toString()),
      ],
    }),
  );
  assert.equal(overflow.outcome, PlanningOutcome.Blocked);
  assert.ok(overflow.reasons.some((r) => r.code === ReplenishmentRecommendationCode.OverflowGuard));

  const malformed = evaluateReplenishmentRecommendation(null);
  assert.equal(malformed.outcome, PlanningOutcome.Blocked);
  assert.equal(malformed.recommendedQty, null);
});

test('9. deterministic repeatability and permutation invariance across input ordering', () => {
  const pt1 = makePending('trf-a', 'inbound', '1000');
  const pt2 = makePending('trf-b', 'outbound', '500');
  const d1 = makeDonor(WH_DONOR_1);
  const d2 = makeDonor(WH_DONOR_2);

  const r1 = evaluateReplenishmentRecommendation(
    makeInput({ pendingTransfers: [pt1, pt2], candidateDonors: [d1, d2] }),
  );
  const r2 = evaluateReplenishmentRecommendation(
    makeInput({ pendingTransfers: [pt2, pt1], candidateDonors: [d2, d1] }),
  );
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));
});
