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
  buildPendingTransferIdentityKey,
  EvidenceCondition,
  mapInputOutcomeToPlanningOutcome,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  ReplenishmentInputErrorCode,
  TRACKED_P374A_UPSTREAM_FINDINGS,
  TransferLifecycleStatus,
  UNRESOLVED_REPLENISHMENT_PLANNING_POLICIES,
  validateAdvisoryReplenishmentPlanningInput,
  validateBatchAwarePendingTransferInput,
  validateCandidateDonorWarehouseInput,
  validateDemandObservationInput,
  validateDonorProtectionPolicyInput,
  validateReplenishmentPolicyRefEnvelope,
  validateReplenishmentThresholdPolicyInput,
  type ActorId,
  type AdvisoryReplenishmentPlanningInput,
  type BatchAwarePendingTransferInput,
  type CandidateDonorWarehouseInput,
  type DemandObservationInput,
  type DonorProtectionPolicyInput,
  type PlanningEvidenceRecord,
  type PlanningEvidenceSourceType,
  type PolicyReference,
  type ReplenishmentPolicyRefEnvelope,
  type ReplenishmentThresholdPolicyInput,
  type TenantId,
} from '../src/shared/index.ts';

const EVALUATED_AT = '2026-12-22T00:00:00Z';
const OBSERVED_AT = '2026-12-21T23:55:00Z';
const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_DEST = asWarehouseId('wh-dest');
const WH_DONOR_1 = asWarehouseId('wh-donor-1');
const WH_DONOR_2 = asWarehouseId('wh-donor-2');
const PRODUCT_1 = asProductId('prod-1');
const PRODUCT_2 = asProductId('prod-2');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_CASE = asUnitId('unit-case');
const BATCH_1 = asBatchId('BATCH-001');
const BATCH_2 = asBatchId('BATCH-002');
const PLAN_1 = asReplenishmentPlanId('rplan-1');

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

function makeThresholdPolicy(
  overrides: Partial<ReplenishmentThresholdPolicyInput> = {},
): ReplenishmentThresholdPolicyInput {
  return {
    policyRef: makePolicyRef('pol-min', PlanningPolicyDomain.MinimumStock),
    baseUnitId: UNIT_EA,
    minimumStockQty: '10000',
    safetyStockQty: '5000',
    targetStockQty: '30000',
    reorderPointQty: '15000',
    leadTimeDays: 3,
    reviewPeriodDays: 7,
    allowCrossWarehouseSplitting: false,
    minimumOrderMultipleQty: '1000',
    ...overrides,
  };
}

function makeDonorPolicy(
  overrides: Partial<DonorProtectionPolicyInput> = {},
): DonorProtectionPolicyInput {
  return {
    policyRef: makePolicyRef('pol-donor', PlanningPolicyDomain.SafetyStock),
    baseUnitId: UNIT_EA,
    protectedBufferQty: '5000',
    allowBatchSplitting: false,
    ...overrides,
  };
}

function makeDemand(overrides: Partial<DemandObservationInput> = {}): DemandObservationInput {
  return {
    context: {
      observationRefId: asDemandObservationRefId('dem-obs-1'),
      windowStartDate: '2026-12-01',
      windowEndDate: '2026-12-21',
      timezone: 'Asia/Karachi',
      evidence: makeEvidence('ev-demand-1', 'demand_history'),
    },
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    observedDemandQty: '25000',
    aggregationMethod: 'sum_delivered_units',
    isForecast: false,
    ...overrides,
  };
}

function makePendingTransfer(
  transferId = 'trf-1',
  overrides: Partial<BatchAwarePendingTransferInput> = {},
): BatchAwarePendingTransferInput {
  const evId = `ev-trf-${transferId}`;
  return {
    ref: {
      transferId: asTransferId(transferId),
      direction: 'inbound',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_DEST },
      productId: PRODUCT_1,
      quantity: '5000',
      sourceRevision: 'rev-1',
      evidenceId: asPlanningEvidenceId(evId),
    },
    trackingMode: 'batch_tracked',
    baseUnitId: UNIT_EA,
    batchId: BATCH_1,
    expiryDate: '2027-06-30',
    lifecycleStatus: TransferLifecycleStatus.InTransit,
    evidence: makeEvidence(evId, 'pending_transfer'),
    ...overrides,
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
    },
    baseUnitId: UNIT_EA,
    donorAvailableUnreservedQty: '25000',
    donorOutboundPendingQty: '5000',
    reservationSubtractedOnce: true,
    attributionScope: 'attributed',
    protectionPolicy: makeDonorPolicy(),
    ...overrides,
  };
}

function makePolicyEnvelope(
  overrides: Partial<ReplenishmentPolicyRefEnvelope> = {},
): ReplenishmentPolicyRefEnvelope {
  return {
    planId: PLAN_1,
    policyRefs: [
      makePolicyRef('pol-min', PlanningPolicyDomain.MinimumStock),
      makePolicyRef('pol-donor', PlanningPolicyDomain.SafetyStock),
    ],
    res02EnvelopeNote: 'additive_non_breaking_c1_alignment',
    ...overrides,
  };
}

function makeValidInput(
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
    thresholdPolicy: makeThresholdPolicy(),
    demandObservation: makeDemand(),
    pendingTransfers: [makePendingTransfer('trf-1')],
    candidateDonors: [makeDonor(WH_DONOR_1)],
    policyEnvelope: makePolicyEnvelope(),
    ...overrides,
  };
}

test('1. valid batch-tracked and non-batch inputs return frozen VALID result without mutating caller', () => {
  const input = makeValidInput();
  const snapshotBefore = JSON.stringify(input);

  const res = validateAdvisoryReplenishmentPlanningInput(input);
  assert.equal(res.valid, true);
  assert.equal(res.outcome, 'VALID');
  assert.equal(mapInputOutcomeToPlanningOutcome(res.outcome), PlanningOutcome.ReadyForReview);
  assert.equal(res.issues.length, 0);
  assert.deepEqual(res.nonClaims, ADVISORY_PLANNING_NON_CLAIMS);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.value), true);
  assert.equal(Object.isFrozen(res.value.thresholdPolicy), true);
  assert.equal(Object.isFrozen(res.value.pendingTransfers), true);
  assert.equal(Object.isFrozen(input), false);
  assert.equal(JSON.stringify(input), snapshotBefore);

  const nonBatchRes = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      position: {
        trackingMode: 'non_batch',
        productId: PRODUCT_1,
        baseUnitId: UNIT_EA,
        batchId: null,
        expiryDate: null,
        batchEvidenceRef: null,
      },
      pendingTransfers: [
        makePendingTransfer('trf-nb', {
          trackingMode: 'non_batch',
          batchId: null,
          expiryDate: null,
        }),
      ],
    }),
  );
  assert.equal(nonBatchRes.valid, true);
  assert.equal(nonBatchRes.nonClaims.requiresHumanReview, true);
  assert.equal(nonBatchRes.nonClaims.isReservation, false);
  assert.equal(nonBatchRes.nonClaims.isDemandForecast, false);
  assert.equal(nonBatchRes.nonClaims.autonomousExecutionAuthorized, false);
});

test('2. threshold policy enforces zero invented defaults, strict quantities, and unknown-key rejection', () => {
  const pending = validateReplenishmentThresholdPolicyInput(
    makeThresholdPolicy({
      policyRef: makePolicyRef('pol-min', PlanningPolicyDomain.MinimumStock, {
        version: null,
        status: PolicyResolutionStatus.Pending,
        unresolvedReason: 'Awaiting owner approval',
      }),
    }),
  );
  assert.equal(pending.valid, false);
  assert.equal(pending.outcome, 'POLICY_PENDING');
  assert.equal(mapInputOutcomeToPlanningOutcome(pending.outcome), PlanningOutcome.PolicyPending);

  const allNullThresholds = validateReplenishmentThresholdPolicyInput(
    makeThresholdPolicy({
      minimumStockQty: null,
      safetyStockQty: null,
      targetStockQty: null,
      reorderPointQty: null,
    }),
  );
  assert.equal(allNullThresholds.valid, false);
  assert.equal(allNullThresholds.outcome, 'POLICY_PENDING');

  const conflict = validateReplenishmentThresholdPolicyInput(
    makeThresholdPolicy({
      minimumStockQty: '20000',
      safetyStockQty: '25000',
      targetStockQty: '10000',
    }),
  );
  assert.equal(conflict.valid, false);
  assert.equal(conflict.outcome, 'INVALID_INPUT');
  assert.ok(conflict.issues.some((i) => i.code === ReplenishmentInputErrorCode.PolicyThresholdConflict));

  const badTypes = validateReplenishmentThresholdPolicyInput({
    ...makeThresholdPolicy(),
    minimumStockQty: '-1000',
    safetyStockQty: 5000,
    minimumOrderMultipleQty: '0',
    leadTimeDays: 1.5,
    reviewPeriodDays: -1,
    extraField: true,
  });
  assert.equal(badTypes.valid, false);
  assert.equal(badTypes.outcome, 'INVALID_INPUT');
  assert.ok(badTypes.issues.some((i) => i.code === ReplenishmentInputErrorCode.UnknownField));
  assert.ok(badTypes.issues.some((i) => i.code === ReplenishmentInputErrorCode.InvalidQuantity));
  assert.ok(badTypes.issues.some((i) => i.code === ReplenishmentInputErrorCode.InvalidIntegerParam));
});

test('3. donor protection policy and legacy_unassigned / reservation basis fail closed', () => {
  const nullBuffer = validateDonorProtectionPolicyInput(
    makeDonorPolicy({ protectedBufferQty: null }),
  );
  assert.equal(nullBuffer.valid, false);
  assert.equal(nullBuffer.outcome, 'POLICY_PENDING');

  const legacyDest = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({ attributionScope: 'legacy_unassigned' }),
  );
  assert.equal(legacyDest.valid, false);
  assert.equal(legacyDest.outcome, 'INSUFFICIENT_EVIDENCE');
  assert.ok(legacyDest.issues.some((i) => i.code === ReplenishmentInputErrorCode.LegacyAttributionBlocked));

  const legacyDonor = validateCandidateDonorWarehouseInput(
    makeDonor(WH_DONOR_1, { attributionScope: 'legacy_unassigned' }),
    EVALUATED_AT,
  );
  assert.equal(legacyDonor.valid, false);
  assert.ok(legacyDonor.issues.some((i) => i.code === ReplenishmentInputErrorCode.LegacyAttributionBlocked));

  const doubleCountRisk = validateAdvisoryReplenishmentPlanningInput({
    ...makeValidInput(),
    reservationSubtractedOnce: false,
  });
  assert.equal(doubleCountRisk.valid, false);
  assert.equal(doubleCountRisk.outcome, 'INVALID_INPUT');
  assert.ok(
    doubleCountRisk.issues.some((i) => i.code === ReplenishmentInputErrorCode.ReservationBasisViolation),
  );
});

test('4. demand observation rejects forecasts, inverted windows, null timezone, and unit/product mismatch', () => {
  const forecast = validateDemandObservationInput({
    ...makeDemand(),
    isForecast: true,
  });
  assert.equal(forecast.valid, false);
  assert.ok(forecast.issues.some((i) => i.code === ReplenishmentInputErrorCode.ForecastForbidden));

  const inverted = validateDemandObservationInput(
    makeDemand({
      context: {
        ...makeDemand().context,
        windowStartDate: '2026-12-25',
        windowEndDate: '2026-12-20',
      },
    }),
  );
  assert.equal(inverted.valid, false);
  assert.ok(inverted.issues.some((i) => i.code === ReplenishmentInputErrorCode.InvalidDateWindow));

  const nullTz = validateDemandObservationInput(
    makeDemand({
      context: { ...makeDemand().context, timezone: null },
      observedDemandQty: null,
    }),
  );
  assert.equal(nullTz.valid, false);
  assert.equal(nullTz.outcome, 'INSUFFICIENT_EVIDENCE');

  const wrongProductAndUnit = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      demandObservation: makeDemand({ productId: PRODUCT_2, baseUnitId: UNIT_CASE }),
    }),
  );
  assert.equal(wrongProductAndUnit.valid, false);
  assert.ok(wrongProductAndUnit.issues.some((i) => i.code === ReplenishmentInputErrorCode.ProductMismatch));
  assert.ok(wrongProductAndUnit.issues.some((i) => i.code === ReplenishmentInputErrorCode.UnitMismatch));
});

test('5. pending transfer enforces batch identity, non-terminal status, evidence sync, and collision-free keys', () => {
  const missingBatch = validateBatchAwarePendingTransferInput(
    makePendingTransfer('trf-mb', { batchId: null }),
  );
  assert.equal(missingBatch.valid, false);
  assert.ok(missingBatch.issues.some((i) => i.code === ReplenishmentInputErrorCode.BatchIdentityRequired));

  const forbiddenBatch = validateBatchAwarePendingTransferInput(
    makePendingTransfer('trf-fb', { trackingMode: 'non_batch', batchId: BATCH_1, expiryDate: null }),
  );
  assert.equal(forbiddenBatch.valid, false);
  assert.ok(forbiddenBatch.issues.some((i) => i.code === ReplenishmentInputErrorCode.BatchIdentityForbidden));

  for (const terminal of [
    TransferLifecycleStatus.Received,
    TransferLifecycleStatus.Rejected,
    TransferLifecycleStatus.Cancelled,
  ]) {
    const res = validateBatchAwarePendingTransferInput(
      makePendingTransfer('trf-term', { lifecycleStatus: terminal }),
    );
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((i) => i.code === ReplenishmentInputErrorCode.InvalidLifecycleStatus));
  }

  const revMismatch = validateBatchAwarePendingTransferInput(
    makePendingTransfer('trf-rev', {
      evidence: makeEvidence('ev-trf-trf-rev', 'pending_transfer', { sourceRevision: 'rev-2' }),
    }),
  );
  assert.equal(revMismatch.valid, false);
  assert.equal(revMismatch.outcome, 'CONFLICTING_EVIDENCE');
  assert.ok(revMismatch.issues.some((i) => i.code === ReplenishmentInputErrorCode.EvidenceRevisionMismatch));

  // Unambiguous length-prefixed composite identity keys never collide on delimiters
  const k1 = buildPendingTransferIdentityKey({
    transferId: asTransferId('a|b'),
    direction: 'inbound',
    warehouseId: 'c',
    productId: PRODUCT_1,
    batchId: BATCH_1,
  });
  const k2 = buildPendingTransferIdentityKey({
    transferId: asTransferId('a'),
    direction: 'inbound',
    warehouseId: 'b|c',
    productId: PRODUCT_1,
    batchId: BATCH_1,
  });
  assert.notEqual(k1, k2);

  // Duplicate and conflicting transfer entries detected; distinct batches of same transfer preserved
  const distinctBatches = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      pendingTransfers: [
        makePendingTransfer('trf-shared', { batchId: BATCH_1 }),
        makePendingTransfer('trf-shared', {
          batchId: BATCH_2,
          ref: { ...makePendingTransfer('trf-shared').ref, evidenceId: asPlanningEvidenceId('ev-trf-b2') },
          evidence: makeEvidence('ev-trf-b2', 'pending_transfer'),
        }),
      ],
    }),
  );
  assert.equal(distinctBatches.valid, true);

  const dupTransfer = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      pendingTransfers: [makePendingTransfer('trf-dup'), makePendingTransfer('trf-dup')],
    }),
  );
  assert.equal(dupTransfer.valid, false);
  assert.equal(dupTransfer.outcome, 'CONFLICTING_EVIDENCE');
  assert.ok(dupTransfer.issues.some((i) => i.code === ReplenishmentInputErrorCode.DuplicatePendingTransfer));

  const conflictRev = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      pendingTransfers: [
        makePendingTransfer('trf-cf', { batchId: BATCH_1 }),
        makePendingTransfer('trf-cf', {
          batchId: BATCH_2,
          ref: {
            ...makePendingTransfer('trf-cf').ref,
            sourceRevision: 'rev-9',
            evidenceId: asPlanningEvidenceId('ev-trf-cf2'),
          },
          evidence: makeEvidence('ev-trf-cf2', 'pending_transfer', { sourceRevision: 'rev-9' }),
        }),
      ],
    }),
  );
  assert.equal(conflictRev.valid, false);
  assert.equal(conflictRev.outcome, 'CONFLICTING_EVIDENCE');
  assert.ok(
    conflictRev.issues.some((i) => i.code === ReplenishmentInputErrorCode.ConflictingPendingTransfer),
  );
});

test('6. stale, conflicting, mismatched evaluatedAt, and invalid calendar timestamps fail closed', () => {
  const stale = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      stockEvidence: makeEvidence('ev-stock-1', 'stock_projection', {
        freshness: EvidenceCondition.Stale,
      }),
    }),
  );
  assert.equal(stale.valid, false);
  assert.equal(stale.outcome, 'STALE_EVIDENCE');
  assert.equal(mapInputOutcomeToPlanningOutcome(stale.outcome), PlanningOutcome.StaleEvidence);

  const conflict = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      reservationEvidence: makeEvidence('ev-res-1', 'reservation_snapshot', {
        conflictsWithEvidenceIds: [asPlanningEvidenceId('ev-other')],
      }),
    }),
  );
  assert.equal(conflict.valid, false);
  assert.equal(conflict.outcome, 'CONFLICTING_EVIDENCE');

  const badDate = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      evaluationContext: {
        ...makeValidInput().evaluationContext,
        evaluatedAt: '2026-02-30T00:00:00Z',
      },
    }),
  );
  assert.equal(badDate.valid, false);
  assert.equal(badDate.outcome, 'INVALID_INPUT');

  const zeroYear = validateDemandObservationInput(makeDemand(), '0000-01-01T00:00:00Z');
  assert.equal(zeroYear.valid, false);
  assert.ok(zeroYear.issues.some((i) => i.code === ReplenishmentInputErrorCode.InvalidTimestamp));
});

test('7. cross-tenant references, self-donor, and duplicate donor warehouses are rejected', () => {
  const crossTenant = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      destinationWarehouse: { tenantId: TENANT_B, warehouseId: WH_DEST },
      pendingTransfers: [
        makePendingTransfer('trf-xt', {
          ref: {
            ...makePendingTransfer('trf-xt').ref,
            warehouse: { tenantId: TENANT_B, warehouseId: WH_DEST },
          },
        }),
      ],
      candidateDonors: [
        makeDonor(WH_DONOR_1, {
          candidate: {
            ...makeDonor(WH_DONOR_1).candidate,
            sourceWarehouse: { tenantId: TENANT_B, warehouseId: WH_DONOR_1 },
          },
        }),
      ],
    }),
  );
  assert.equal(crossTenant.valid, false);
  assert.equal(crossTenant.outcome, 'SCOPE_VIOLATION');
  assert.equal(mapInputOutcomeToPlanningOutcome(crossTenant.outcome), PlanningOutcome.Blocked);
  assert.equal(
    crossTenant.issues.filter((i) => i.code === ReplenishmentInputErrorCode.TenantMismatch).length,
    3,
  );

  const selfAndDup = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      candidateDonors: [makeDonor(WH_DEST), makeDonor(WH_DONOR_2), makeDonor(WH_DONOR_2)],
    }),
  );
  assert.equal(selfAndDup.valid, false);
  assert.ok(selfAndDup.issues.some((i) => i.code === ReplenishmentInputErrorCode.SelfDonor));
  assert.ok(selfAndDup.issues.some((i) => i.code === ReplenishmentInputErrorCode.DuplicateCandidateDonor));
});

test('8. additive RES-02 policy envelope enforces plan match, uniqueness, and non-empty refs', () => {
  const validEnv = validateReplenishmentPolicyRefEnvelope(makePolicyEnvelope());
  assert.equal(validEnv.valid, true);

  const mismatch = validateAdvisoryReplenishmentPlanningInput(
    makeValidInput({
      policyEnvelope: makePolicyEnvelope({ planId: asReplenishmentPlanId('rplan-other') }),
    }),
  );
  assert.equal(mismatch.valid, false);
  assert.ok(mismatch.issues.some((i) => i.code === ReplenishmentInputErrorCode.PolicyPlanMismatch));

  const dupPolicy = validateReplenishmentPolicyRefEnvelope(
    makePolicyEnvelope({
      policyRefs: [
        makePolicyRef('pol-min', PlanningPolicyDomain.MinimumStock),
        makePolicyRef('pol-min', PlanningPolicyDomain.MinimumStock),
      ],
    }),
  );
  assert.equal(dupPolicy.valid, false);
  assert.ok(dupPolicy.issues.some((i) => i.code === ReplenishmentInputErrorCode.DuplicatePolicyRef));

  const emptyEnv = validateReplenishmentPolicyRefEnvelope(makePolicyEnvelope({ policyRefs: [] }));
  assert.equal(emptyEnv.valid, false);
  assert.equal(emptyEnv.outcome, 'POLICY_PENDING');
});

test('9. malformed inputs never throw, issue ordering is deterministic, and upstream register stays intact', () => {
  for (const bad of [null, undefined, 42, 'str', [], new Date()]) {
    const res = validateAdvisoryReplenishmentPlanningInput(bad);
    assert.equal(res.valid, false);
    assert.equal(res.outcome, 'INVALID_INPUT');
  }

  const a = validateAdvisoryReplenishmentPlanningInput({
    planId: '',
    extraZ: 1,
    extraA: 2,
  });
  const b = validateAdvisoryReplenishmentPlanningInput({
    extraA: 2,
    extraZ: 1,
    planId: '',
  });
  assert.deepEqual(a.issues, b.issues);

  assert.equal(Object.isFrozen(UNRESOLVED_REPLENISHMENT_PLANNING_POLICIES), true);
  assert.equal(Object.isFrozen(TRACKED_P374A_UPSTREAM_FINDINGS), true);
  assert.ok(TRACKED_P374A_UPSTREAM_FINDINGS.p373CombinedOpen.includes('OBS-FR-01'));
  assert.ok(TRACKED_P374A_UPSTREAM_FINDINGS.p372AndAbOpen.includes('RES-02'));
  assert.ok(
    TRACKED_P374A_UPSTREAM_FINDINGS.productionBlockers.includes('WAREHOUSE_POSTING_DISABLED'),
  );
});
