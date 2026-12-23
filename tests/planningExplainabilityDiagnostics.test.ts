import assert from 'node:assert/strict';
import test from 'node:test';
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
  TransferLifecycleStatus,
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
const PRODUCT_2 = asProductId('prod-2');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_EXP = asBatchId('BATCH-EXP');
const BATCH_NEAR = asBatchId('BATCH-NEAR');
const BATCH_OK = asBatchId('BATCH-OK');

function pol(id: string, domain: PlanningPolicyDomain): PolicyReference {
  return {
    policyId: asPolicyId(id),
    policyDomain: domain,
    version: '1.0.0',
    status: PolicyResolutionStatus.Resolved,
    compatibilityTag: 'p374-compat-v1',
    ownerApprovalRef: 'owner-approval-001',
    unresolvedReason: null,
  };
}

function ev(
  id: string,
  sourceType: PlanningEvidenceSourceType,
  overrides: Partial<PlanningEvidenceRecord> = {},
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
    freshness: EvidenceCondition.Verified,
    freshnessPolicyRef: {
      policyRef: pol('pol-fresh', PlanningPolicyDomain.EvidenceFreshness),
      maxAgeSeconds: 3600,
    },
    provenanceRefs: [`prov:${id}`],
    policyRef: null,
    schemaVersion: '1.0.0',
    conflictsWithEvidenceIds: [],
    underlyingRecordQueried: false,
    independentlyVerified: false,
    ...overrides,
  };
}

function buildEndToEnd() {
  const ctx = {
    tenantId: TENANT_A,
    requestedBy: 'actor-1' as ActorId,
    evaluatedAt: EVALUATED_AT,
    schemaVersion: '1.0.0',
    clientTenantTrusted: false as const,
  };

  const batchResult = evaluateBatchFefoReservationEligibility({
    evaluationContext: ctx,
    warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    batches: [
      {
        batchId: BATCH_EXP,
        allocationId: asTransferAllocationId('a-exp'),
        lifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2026-12-22',
        physicalAvailableQty: '2000',
        preNettedFlag: false,
        preOrderedFefoRank: 0,
        evidence: ev('ev-b-exp', 'batch_expiry_snapshot'),
      },
      {
        batchId: BATCH_NEAR,
        allocationId: asTransferAllocationId('a-near'),
        lifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-01-05',
        physicalAvailableQty: '3000',
        preNettedFlag: false,
        preOrderedFefoRank: 1,
        evidence: ev('ev-b-near', 'batch_expiry_snapshot'),
      },
      {
        batchId: BATCH_OK,
        allocationId: asTransferAllocationId('a-ok'),
        lifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-06-30',
        physicalAvailableQty: '10000',
        preNettedFlag: false,
        preOrderedFefoRank: 2,
        evidence: ev('ev-b-ok', 'batch_expiry_snapshot'),
      },
    ],
    reservationAllocations: [
      {
        reservationAllocationId: asReservationAllocationId('ra-1'),
        reservationId: 'resv-1',
        batchId: BATCH_OK,
        warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
        productId: PRODUCT_1,
        reservationStatus: ReservationStatus.Active,
        allocationStatus: ReservationAllocationStatus.Active,
        remainingQty: '2000',
        attributionScope: 'attributed',
        evidenceId: asPlanningEvidenceId('ev-ra-1'),
      },
    ],
    reservationEvidence: ev('ev-res-snap', 'reservation_snapshot'),
    exclusiveClaims: [],
    expiryEvaluationPolicy: {
      businessDate: BUSINESS_DATE,
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
      allowNearExpiryTransfer: null,
    },
    batchEligibilityPolicyRef: pol('pol-bat', PlanningPolicyDomain.BatchEligibility),
  });

  const replenishmentResult = evaluateReplenishmentRecommendation({
    planId: asReplenishmentPlanId('rplan-e1'),
    evaluationContext: ctx,
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: {
      trackingMode: 'batch_tracked',
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batchId: BATCH_OK,
      expiryDate: '2027-06-30',
      batchEvidenceRef: asPlanningEvidenceId('ev-b-ok'),
    },
    destinationAvailableUnreservedQty: '3000',
    reservationSubtractedOnce: true,
    attributionScope: 'attributed',
    stockEvidence: ev('ev-dst-st', 'stock_projection'),
    reservationEvidence: ev('ev-dst-rv', 'reservation_snapshot'),
    thresholdPolicy: {
      policyRef: pol('pol-min', PlanningPolicyDomain.MinimumStock),
      baseUnitId: UNIT_EA,
      minimumStockQty: '10000',
      safetyStockQty: '5000',
      targetStockQty: '20000',
      reorderPointQty: null,
      leadTimeDays: 2,
      reviewPeriodDays: 7,
      allowCrossWarehouseSplitting: false,
      minimumOrderMultipleQty: null,
    },
    demandObservation: null,
    pendingTransfers: [
      {
        ref: {
          transferId: asTransferId('trf-in-1'),
          direction: 'inbound',
          warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
          productId: PRODUCT_1,
          quantity: '2000',
          sourceRevision: 'rev-1',
          evidenceId: asPlanningEvidenceId('ev-pt-in'),
        },
        trackingMode: 'batch_tracked',
        baseUnitId: UNIT_EA,
        batchId: BATCH_OK,
        expiryDate: '2027-06-30',
        lifecycleStatus: TransferLifecycleStatus.InTransit,
        evidence: ev('ev-pt-in', 'pending_transfer'),
      },
    ],
    candidateDonors: [],
    policyEnvelope: null,
  });

  // replenishment net=5000, target=20000 -> recommendedQty=15000
  // batch eligible=8000 -> transfer limited by BATCH_ELIGIBILITY, rejected=7000
  const transferResult = planInterWarehouseTransferQuantity({
    planId: asTransferPlanId('tplan-e1'),
    evaluationContext: ctx,
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    position: {
      trackingMode: 'batch_tracked',
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      batchId: BATCH_OK,
      expiryDate: '2027-06-30',
      batchEvidenceRef: asPlanningEvidenceId('ev-b-ok'),
    },
    requestedTransferQty: replenishmentResult.recommendedQty,
    destinationNeedQty: replenishmentResult.recommendedQty,
    destinationNeedAlreadyNetOfInboundPending: true,
    sourceEvidence: {
      physicalAvailableQty: '10000',
      activeReservedQty: '2000',
      reservationSubtractedOnce: true,
      attributionScope: 'attributed',
      availabilityEvidence: ev('ev-src-st', 'stock_projection'),
      reservationEvidence: ev('ev-src-rv', 'reservation_snapshot'),
      protectionPolicy: {
        policyRef: pol('pol-prot', PlanningPolicyDomain.SafetyStock),
        baseUnitId: UNIT_EA,
        protectedBufferQty: '0',
        allowBatchSplitting: false,
      },
    },
    destinationEvidence: {
      attributionScope: 'attributed',
      availabilityEvidence: ev('ev-dst-st2', 'stock_projection'),
    },
    pendingTransfers: [],
    sourceBatchEligibility: batchResult.eligibleBatchEvidence,
    expiryEvaluationPolicy: {
      businessDate: BUSINESS_DATE,
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
      allowNearExpiryTransfer: null,
    },
    existingClaims: [],
    transferPolicyRef: pol('pol-trf', PlanningPolicyDomain.TransferApproval),
    batchEligibilityPolicyRef: pol('pol-bat', PlanningPolicyDomain.BatchEligibility),
  });

  return { replenishmentResult, transferResult, batchResult };
}

test('1. end-to-end B/C/D report explains outcomes, flags factual risks, and preserves traceability', () => {
  const { replenishmentResult, transferResult, batchResult } = buildEndToEnd();
  const report = buildPlanningExplainabilityReport({
    replenishmentResult,
    transferResult,
    batchResult,
    callerAssumptions: [
      {
        assumptionId: 'asm-1',
        statement: 'Assume weekend delivery capacity is available',
        sourceRef: 'manual-note-1',
      },
      {
        assumptionId: 'asm-1', // duplicate ID must deduplicate
        statement: 'Duplicate assumption',
        sourceRef: null,
      },
    ],
  });

  assert.equal(report.overallOutcome, PlanningOutcome.ReadyForReview);
  assert.equal(report.explanations.length, 3);
  assert.equal(
    report.explanations.find((e) => e.stage === 'transfer_quantity')?.statusLabel,
    'limited',
  );
  assert.ok(report.riskFlags.includes('stock_shortage'));
  assert.ok(report.riskFlags.includes('inbound_dependency'));
  assert.ok(report.riskFlags.includes('expiry_exposure'));
  assert.ok(report.riskFlags.includes('reservation_pressure'));
  assert.ok(report.riskFlags.includes('insufficient_source_surplus'));
  assert.ok(!report.riskFlags.includes('caller_assumption' as never)); // segregated!

  assert.equal(report.callerAssumptions.length, 1);
  assert.equal(report.callerAssumptions[0].epistemicBasis, 'caller_assumption');
  assert.equal(report.callerAssumptions[0].verifiedByEvidence, false);

  assert.ok(report.traceability.planIds.includes('rplan-e1'));
  assert.ok(report.traceability.planIds.includes('tplan-e1'));
  assert.ok(report.traceability.batchIds.includes(BATCH_EXP));
  assert.ok(report.traceability.batchIds.includes(BATCH_NEAR));
  assert.ok(report.traceability.batchIds.includes(BATCH_OK));
  assert.ok(report.traceability.transferIds.includes('trf-in-1'));
  assert.ok(report.traceability.policyIds.includes('pol-min'));
  assert.ok(report.traceability.evidenceIds.includes('ev-b-ok'));
  assert.deepEqual(report.nonClaims, ADVISORY_PLANNING_NON_CLAIMS);
  assert.equal(Object.isFrozen(report), true);

  // Unique diagnosticKey and exact counts
  const keys = new Set(report.diagnostics.map((d) => d.diagnosticKey));
  assert.equal(keys.size, report.diagnostics.length);
  assert.equal(
    report.diagnosticCounts.critical +
      report.diagnosticCounts.error +
      report.diagnosticCounts.warning +
      report.diagnosticCounts.info,
    report.diagnosticCounts.total,
  );
});

test('2. detects cross-stage contradictions, identity mismatches, and conservation violations', () => {
  const { replenishmentResult, transferResult, batchResult } = buildEndToEnd();

  const noNeedButTransfer = buildPlanningExplainabilityReport({
    replenishmentResult: { ...replenishmentResult, replenishmentRequired: false, recommendedQty: '0' },
    transferResult,
    batchResult,
  });
  assert.equal(noNeedButTransfer.overallOutcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    noNeedButTransfer.diagnostics.some(
      (d) =>
        d.code === PlanningDiagnosticCode.CrossStageContradiction && d.severity === 'critical',
    ),
  );

  const identityMismatch = buildPlanningExplainabilityReport({
    replenishmentResult: {
      ...replenishmentResult,
      destinationWarehouse: { tenantId: TENANT_B, warehouseId: WH_DST },
      position: { ...replenishmentResult.position!, productId: PRODUCT_2 },
    },
    transferResult,
    batchResult,
  });
  assert.equal(identityMismatch.overallOutcome, PlanningOutcome.Blocked);
  assert.equal(
    identityMismatch.diagnostics.filter(
      (d) => d.code === PlanningDiagnosticCode.CrossStageIdentityMismatch,
    ).length,
    2,
  );

  const transferVsStaleBatch = buildPlanningExplainabilityReport({
    replenishmentResult: null,
    transferResult,
    batchResult: { ...batchResult, outcome: PlanningOutcome.StaleEvidence },
  });
  assert.equal(transferVsStaleBatch.overallOutcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    transferVsStaleBatch.diagnostics.some(
      (d) => d.code === PlanningDiagnosticCode.CrossStageContradiction,
    ),
  );

  const badConservation = buildPlanningExplainabilityReport({
    replenishmentResult: null,
    transferResult: null,
    batchResult: {
      ...batchResult,
      totals: { ...batchResult.totals!, conservationExact: false },
    },
  });
  assert.equal(badConservation.overallOutcome, PlanningOutcome.ConflictingEvidence);
  assert.ok(
    badConservation.diagnostics.some(
      (d) => d.code === PlanningDiagnosticCode.ConservationViolation,
    ),
  );
});

test('3. handles missing, null, policy-pending, stale, and malformed inputs deterministically', () => {
  const empty = buildPlanningExplainabilityReport({
    replenishmentResult: null,
    transferResult: null,
    batchResult: null,
  });
  assert.equal(empty.overallOutcome, PlanningOutcome.InsufficientEvidence);
  assert.ok(
    empty.diagnostics.some((d) => d.code === PlanningDiagnosticCode.NoPlanningInputs),
  );

  const { replenishmentResult } = buildEndToEnd();
  const polPending = buildPlanningExplainabilityReport({
    replenishmentResult: { ...replenishmentResult, outcome: PlanningOutcome.PolicyPending },
    transferResult: null,
    batchResult: null,
  });
  assert.equal(polPending.overallOutcome, PlanningOutcome.PolicyPending);
  assert.ok(
    polPending.diagnostics.some(
      (d) =>
        d.code === PlanningDiagnosticCode.PolicyPending && d.epistemicBasis === 'policy_status',
    ),
  );

  for (const bad of [null, undefined, [], 123, 'str']) {
    const r = buildPlanningExplainabilityReport(bad);
    assert.equal(r.overallOutcome, PlanningOutcome.Blocked);
    assert.ok(r.diagnostics.some((d) => d.code === PlanningDiagnosticCode.MalformedInput));
  }
});

test('4. deterministic severity ordering and repeat-call identity', () => {
  const { replenishmentResult, transferResult, batchResult } = buildEndToEnd();
  const r1 = buildPlanningExplainabilityReport({
    replenishmentResult: { ...replenishmentResult, replenishmentRequired: false, recommendedQty: '0' },
    transferResult,
    batchResult,
  });
  const r2 = buildPlanningExplainabilityReport({
    replenishmentResult: { ...replenishmentResult, replenishmentRequired: false, recommendedQty: '0' },
    transferResult,
    batchResult,
  });
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));

  const rank: Record<string, number> = { critical: 4, error: 3, warning: 2, info: 1 };
  for (let i = 1; i < r1.diagnostics.length; i += 1) {
    assert.ok(rank[r1.diagnostics[i - 1].severity] >= rank[r1.diagnostics[i].severity]);
  }
});
