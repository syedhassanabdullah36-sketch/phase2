import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  asBatchId,
  asCapacitySpecId,
  asCustodianRefId,
  asCustodyChainId,
  asDeliveryRefId,
  asDispatchManifestId,
  asDriverAssignmentRefId,
  asOfflinePlanClientId,
  asOrderLineRefId,
  asOrderReferenceId,
  asPlanningEvidenceId,
  asPolicyId,
  asProductId,
  asReplenishmentPlanId,
  asTransferAllocationId,
  asTransferId,
  asTransferLineId,
  asTransferPlanId,
  asUnitId,
  asVanLoadEvidenceId,
  asVanLoadLineId,
  asVanLoadPlanId,
  asVanLoadPolicyId,
  asVehicleRefId,
  asWarehouseId,
  CustodyStage,
  evaluateCapacityUtilization,
  EvidenceCondition,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  TransferLifecycleStatus,
  TransferPriority,
  UnitDimension,
  validateBatchLoadProposalLine,
  validateDeliveryReturnReconciliation,
  validateDriverAssignmentReference,
  validateOfflinePlanningContext,
  validateOrderDemandCoverage,
  validateOrderDemandLineRef,
  validateVanLoadCrossDomainConsistency,
  validateVanLoadDomainEvidenceRef,
  validateVanLoadPlanRequest,
  validateVanLoadPlanResponse,
  validateVanLoadPolicyRef,
  validateVehicleCapacitySpec,
  validateVehicleReference,
  VanLoadErrorCode,
  type ActorId,
  type BatchLoadProposalLine,
  type CustodyChainSnapshot,
  type DeliveryAndReturnReconciliationRef,
  type DriverAssignmentReference,
  type FreshnessPolicyRef,
  type OfflinePlanningContext,
  type OrderDemandLineRef,
  type PendingTransferEvidenceRef,
  type PlanningEvaluationContext,
  type PlanningEvidenceRecord,
  type PolicyReference,
  type ReplenishmentPlanResponseDto,
  type TenantId,
  type TransferAggregate,
  type TransferPlanResponseDto,
  type VanLoadDomainEvidenceRef,
  type VanLoadPlanRequestDto,
  type VanLoadPlanResponseDto,
  type VanLoadPolicyBundle,
  type VanLoadPolicyDomain,
  type VanLoadPolicyRef,
  type VehicleCapacitySpec,
  type VehicleReference,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const ACTOR_PLANNER = 'actor-planner-01' as ActorId;
const ACTOR_DRIVER = 'actor-driver-01' as ActorId;
const WH_ORIGIN = { tenantId: TENANT_A, warehouseId: asWarehouseId('wh-origin-01') };
const WH_DEST = { tenantId: TENANT_A, warehouseId: asWarehouseId('wh-dest-01') };
const PRODUCT_1 = asProductId('prod-milk-1l');
const UNIT_CASE = asUnitId('unit-case');
const UNIT_KG = asUnitId('unit-kg');
const UNIT_L = asUnitId('unit-l');
const UNIT_PAL = asUnitId('unit-pal');
const BATCH_1 = asBatchId('BATCH-2026-A1');
const VEHICLE_1 = asVehicleRefId('veh-van-01');
const VEHICLE_2 = asVehicleRefId('veh-van-02');
const SPEC_1 = asCapacitySpecId('cap-spec-01');
const ORDER_1 = asOrderReferenceId('ord-1001');
const ORDER_LINE_1 = asOrderLineRefId('ord-line-1');
const ORDER_LINE_2 = asOrderLineRefId('ord-line-2');
const EVAL_AT = '2026-12-21T12:00:00Z';
const OBS_AT = '2026-12-21T11:55:00Z';
const STALE_OBS_AT = '2026-12-21T10:00:00Z';

function makeContext(overrides: Partial<PlanningEvaluationContext> = {}): PlanningEvaluationContext {
  return {
    tenantId: TENANT_A,
    requestedBy: ACTOR_PLANNER,
    evaluatedAt: EVAL_AT,
    schemaVersion: '1.0.0',
    clientTenantTrusted: false,
    ...overrides,
  };
}

function makeFreshnessPolicy(maxAgeSeconds: number | null = 600): FreshnessPolicyRef {
  return {
    policyRef: {
      policyId: asPolicyId('pol-fresh-01'),
      policyDomain: PlanningPolicyDomain.EvidenceFreshness,
      version: '1.0.0',
      status: PolicyResolutionStatus.Resolved,
      compatibilityTag: null,
      ownerApprovalRef: 'appr-owner-01',
      unresolvedReason: null,
    },
    maxAgeSeconds,
  };
}

function makeC1Policy(
  policyDomain: PlanningPolicyDomain,
  overrides: Partial<PolicyReference> = {},
): PolicyReference {
  return {
    policyId: asPolicyId(`pol-${policyDomain}`),
    policyDomain,
    version: '1.0.0',
    status: PolicyResolutionStatus.Resolved,
    compatibilityTag: null,
    ownerApprovalRef: 'appr-owner-01',
    unresolvedReason: null,
    ...overrides,
  };
}

function makeVanLoadPolicy(
  policyDomain: VanLoadPolicyDomain,
  overrides: Partial<VanLoadPolicyRef> = {},
): VanLoadPolicyRef {
  return {
    policyId: asVanLoadPolicyId(`vpol-${policyDomain}`),
    policyDomain,
    version: '1.0.0',
    status: PolicyResolutionStatus.Resolved,
    compatibilityTag: null,
    ownerApprovalRef: 'appr-owner-01',
    unresolvedReason: null,
    ...overrides,
  };
}

function makePolicies(): VanLoadPolicyBundle {
  return {
    vehicleCapacity: makeVanLoadPolicy('vehicle_capacity_policy'),
    vehicleRestriction: makeVanLoadPolicy('vehicle_restriction_policy'),
    driverAssignment: makeVanLoadPolicy('driver_assignment_policy'),
    partialLoad: makeVanLoadPolicy('partial_load_policy'),
    offlinePlan: makeVanLoadPolicy('offline_plan_policy'),
    returnVerification: makeVanLoadPolicy('return_verification_policy'),
    batchEligibility: makeC1Policy(PlanningPolicyDomain.BatchEligibility),
  };
}

function makeC1Evidence(
  id: string,
  sourceType: PlanningEvidenceRecord['sourceType'],
  overrides: Partial<PlanningEvidenceRecord> = {},
): PlanningEvidenceRecord {
  return {
    evidenceId: asPlanningEvidenceId(id),
    sourceType,
    sourceEntityRef: 'src-entity-01',
    sourceRevision: 'rev-1',
    revisionStatus: 'KNOWN',
    observedAt: OBS_AT,
    evaluatedAt: EVAL_AT,
    completeness: EvidenceCondition.Verified,
    freshness: EvidenceCondition.Verified,
    freshnessPolicyRef: makeFreshnessPolicy(600),
    provenanceRefs: ['prov-01'],
    policyRef: null,
    schemaVersion: '1.0.0',
    conflictsWithEvidenceIds: [],
    underlyingRecordQueried: false,
    independentlyVerified: false,
    ...overrides,
  };
}

function makeVanEvidence(
  id: string,
  sourceType: VanLoadDomainEvidenceRef['sourceType'],
  overrides: Partial<VanLoadDomainEvidenceRef> = {},
): VanLoadDomainEvidenceRef {
  return {
    evidenceId: asVanLoadEvidenceId(id),
    sourceType,
    sourceEntityRef: 'src-van-01',
    sourceRevision: 'rev-1',
    revisionStatus: 'KNOWN',
    observedAt: OBS_AT,
    evaluatedAt: EVAL_AT,
    completeness: EvidenceCondition.Verified,
    freshness: EvidenceCondition.Verified,
    freshnessPolicyRef: makeFreshnessPolicy(600),
    schemaVersion: '1.0.0',
    conflictsWithEvidenceIds: [],
    underlyingRecordQueried: false,
    independentlyVerified: false,
    ...overrides,
  };
}

function makeVehicle(overrides: Partial<VehicleReference> = {}): VehicleReference {
  return {
    vehicleRef: {
      tenantId: TENANT_A,
      vehicleRefId: VEHICLE_1,
      vehicleCode: 'VAN-LHR-01',
    },
    vehicleType: 'box_van',
    vehicleCategory: 'light_commercial',
    operationalStatus: 'active',
    operationalStatusEvidence: makeVanEvidence('ev-veh-01', 'vehicle_status_snapshot'),
    capacitySpecId: SPEC_1,
    capacityPolicyRef: makeVanLoadPolicy('vehicle_capacity_policy'),
    ...overrides,
  };
}

function makeDriver(overrides: Partial<DriverAssignmentReference> = {}): DriverAssignmentReference {
  return {
    assignmentRefId: asDriverAssignmentRefId('drv-assign-01'),
    tenantId: TENANT_A,
    driverActorId: ACTOR_DRIVER,
    vehicleRefId: VEHICLE_1,
    assignmentStatus: 'assigned',
    validFrom: '2026-12-21T06:00:00Z',
    validUntil: '2026-12-21T20:00:00Z',
    assignmentEvidence: makeVanEvidence('ev-drv-01', 'driver_assignment_snapshot'),
    custodianRef: {
      kind: 'assigned_driver',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cust-drv-01'),
      actorId: ACTOR_DRIVER,
      displayName: 'Tariq Khan',
      driverAssignmentRef: 'drv-assign-01',
    },
    establishesPhysicalCustody: false,
    ...overrides,
  };
}

function makeCapacitySpec(overrides: Partial<VehicleCapacitySpec> = {}): VehicleCapacitySpec {
  return {
    capacitySpecId: SPEC_1,
    tenantId: TENANT_A,
    vehicleRefId: VEHICLE_1,
    policyRef: makeVanLoadPolicy('vehicle_capacity_policy'),
    limits: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'kg',
        unitDimension: UnitDimension.Mass,
        maxLimit: '1000000', // 1000.000 kg scaled by 1000
        limitStatus: 'VERIFIED',
      },
      {
        dimension: 'cargo_volume',
        unitId: UNIT_L,
        unitCode: 'L',
        unitDimension: UnitDimension.Volume,
        maxLimit: '5000000', // 5000.000 L
        limitStatus: 'VERIFIED',
      },
      {
        dimension: 'pallet_positions',
        unitId: UNIT_PAL,
        unitCode: 'pal',
        unitDimension: UnitDimension.Count,
        maxLimit: '4000', // 4 pallets
        limitStatus: 'VERIFIED',
      },
    ],
    restrictions: [
      {
        restrictionCode: 'TEMP_AMBIENT_OK',
        description: 'Vehicle certified for ambient FMCG loads.',
        blocking: true,
        satisfied: true,
      },
    ],
    specEvidence: makeVanEvidence('ev-cap-01', 'capacity_spec_snapshot'),
    ...overrides,
  };
}

function makeOrderDemandLine(overrides: Partial<OrderDemandLineRef> = {}): OrderDemandLineRef {
  return {
    orderId: ORDER_1,
    orderLineId: ORDER_LINE_1,
    tenantId: TENANT_A,
    productId: PRODUCT_1,
    baseUnitId: UNIT_CASE,
    orderStatus: 'active',
    requestedQty: '20000', // 20.000 cases
    requiredDeliveryDate: '2026-12-22',
    demandEvidence: makeVanEvidence('ev-ord-01', 'order_demand_snapshot'),
    clientOrderTrusted: false,
    ...overrides,
  };
}

function makeLoadLine(overrides: Partial<BatchLoadProposalLine> = {}): BatchLoadProposalLine {
  return {
    loadLineId: asVanLoadLineId('load-line-01'),
    orderId: ORDER_1,
    orderLineId: ORDER_LINE_1,
    position: {
      trackingMode: 'batch_tracked',
      productId: PRODUCT_1,
      baseUnitId: UNIT_CASE,
      batchId: BATCH_1,
      expiryDate: '2027-06-30',
      batchEvidenceRef: asPlanningEvidenceId('ev-batch-01'),
    },
    proposedLoadQty: '20000',
    eligibleQty: '20000',
    blockedQty: '0',
    availabilityEvidenceRef: asPlanningEvidenceId('ev-avail-01'),
    reservationEvidenceRef: asPlanningEvidenceId('ev-res-01'),
    pendingTransferEvidenceRef: asPlanningEvidenceId('ev-pt-01'),
    c1PlanRef: null,
    transferRef: null,
    capacityMeasurements: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'kg',
        unitDimension: UnitDimension.Mass,
        value: '250000', // 250.000 kg
        isNormalized: true,
        measurementSourceRef: 'meas-w-01',
      },
      {
        dimension: 'cargo_volume',
        unitId: UNIT_L,
        unitCode: 'L',
        unitDimension: UnitDimension.Volume,
        value: '1200000', // 1200.000 L
        isNormalized: true,
        measurementSourceRef: 'meas-v-01',
      },
      {
        dimension: 'pallet_positions',
        unitId: UNIT_PAL,
        unitCode: 'pal',
        unitDimension: UnitDimension.Count,
        value: '2000', // 2 pallets
        isNormalized: true,
        measurementSourceRef: 'meas-p-01',
      },
    ],
    isReservation: false,
    isApprovedAllocation: false,
    isDispatchAuthorized: false,
    establishesVehicleCustody: false,
    mutatesTransferState: false,
    mutatesCustodyState: false,
    ...overrides,
  };
}

function makePendingTransfers(): PendingTransferEvidenceRef[] {
  return [
    {
      transferId: asTransferId('tr-001'),
      direction: 'inbound',
      warehouse: WH_ORIGIN,
      productId: PRODUCT_1,
      quantity: '5000',
      sourceRevision: 'rev-1',
      evidenceId: asPlanningEvidenceId('ev-pt-item-01'),
    },
  ];
}

function makeRequest(overrides: Partial<VanLoadPlanRequestDto> = {}): VanLoadPlanRequestDto {
  return {
    planId: asVanLoadPlanId('vlp-001'),
    context: makeContext(),
    sourceWarehouse: WH_ORIGIN,
    vehicle: makeVehicle(),
    driverAssignment: makeDriver(),
    capacitySpec: makeCapacitySpec(),
    orderDemandLines: [makeOrderDemandLine()],
    proposedLines: [makeLoadLine()],
    availabilityEvidence: makeC1Evidence('ev-avail-01', 'batch_projection'),
    reservationEvidence: makeC1Evidence('ev-res-01', 'reservation_snapshot'),
    pendingTransfers: makePendingTransfers(),
    pendingTransferEvidence: makeC1Evidence('ev-pt-01', 'pending_transfer'),
    offlineContext: null,
    policies: makePolicies(),
    ...overrides,
  };
}

function makeResponse(overrides: Partial<VanLoadPlanResponseDto> = {}): VanLoadPlanResponseDto {
  return {
    planId: asVanLoadPlanId('vlp-001'),
    context: makeContext(),
    outcome: PlanningOutcome.ReadyForReview,
    sourceWarehouse: WH_ORIGIN,
    vehicle: makeVehicle(),
    driverAssignment: makeDriver(),
    proposedLines: [makeLoadLine()],
    orderCoverage: [
      {
        orderId: ORDER_1,
        orderLineId: ORDER_LINE_1,
        productId: PRODUCT_1,
        requestedQty: '20000',
        proposedLoadQty: '20000',
        eligibleQty: '20000',
        blockedQty: '0',
        remainingUnfulfilledQty: '0',
        isPartialLoad: false,
      },
    ],
    capacityUtilization: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'kg',
        unitDimension: UnitDimension.Mass,
        totalLoadValue: '250000',
        maxLimit: '1000000',
        remainingCapacity: '750000',
        exceeded: false,
        status: 'WITHIN_LIMIT',
      },
    ],
    offlineContext: null,
    deliveryReconciliations: [],
    evidenceSummary: {
      completeness: EvidenceCondition.Verified,
      freshness: EvidenceCondition.Verified,
    },
    reasons: [],
    requiresHumanReview: true,
    isReservation: false,
    isApprovedAllocation: false,
    isDispatchManifest: false,
    isDispatchAuthorized: false,
    establishesVehicleCustody: false,
    isInventoryPosted: false,
    mutatesTransferState: false,
    mutatesCustodyState: false,
    ...overrides,
  };
}

function makeOfflineContext(overrides: Partial<OfflinePlanningContext> = {}): OfflinePlanningContext {
  return {
    isOfflineProposal: true,
    clientPlanId: asOfflinePlanClientId('client-plan-uuid-1'),
    idempotencyEnforced: false,
    sourceEvidenceRevisions: [
      { evidenceId: 'ev-avail-01', sourceRevision: 'rev-1', revisionStatus: 'KNOWN' },
    ],
    originalEvaluatedAt: EVAL_AT,
    clientPlannedAt: '2026-12-21T12:05:00Z',
    clientTimestampTrusted: false,
    freshness: EvidenceCondition.Stale,
    revalidationRequired: true,
    conflictRefs: [],
    ...overrides,
  };
}

function makeDeliveryReconciliation(
  overrides: Partial<DeliveryAndReturnReconciliationRef> = {},
): DeliveryAndReturnReconciliationRef {
  return {
    deliveryRefId: asDeliveryRefId('deliv-001'),
    tenantId: TENANT_A,
    vehicleRefId: VEHICLE_1,
    orderId: ORDER_1,
    orderLineId: ORDER_LINE_1,
    position: {
      trackingMode: 'batch_tracked',
      productId: PRODUCT_1,
      baseUnitId: UNIT_CASE,
      batchId: BATCH_1,
      expiryDate: '2027-06-30',
      batchEvidenceRef: asPlanningEvidenceId('ev-batch-01'),
    },
    plannedLoadQty: '20000',
    deliveredQty: '15000',
    undeliveredQty: '5000',
    pendingReturnQty: '0',
    verifiedReturnedQty: '5000',
    deliveryStatus: 'returned_verified',
    deliveryStatusEvidence: makeVanEvidence('ev-deliv-01', 'return_verification_snapshot'),
    returnVerificationEvidenceRef: 'ret-verif-01',
    closingStockInferredFromOrderStatus: false,
    deliveryStatusProvesPhysicalReturn: false,
    ...overrides,
  };
}

describe('P3.7.2-C2 vanLoadPlanningContracts', () => {
  it('1. validates canonical request & response DTOs deterministically and deeply freezes outputs', () => {
    const reqRes1 = validateVanLoadPlanRequest(makeRequest());
    const reqRes2 = validateVanLoadPlanRequest(makeRequest());
    assert.equal(reqRes1.valid, true);
    assert.equal(reqRes2.valid, true);
    assert.deepEqual(reqRes1.value, reqRes2.value);
    assert.equal(Object.isFrozen(reqRes1.value), true);
    assert.equal(Object.isFrozen(reqRes1.value.proposedLines), true);

    const resVal = validateVanLoadPlanResponse(makeResponse());
    assert.equal(resVal.valid, true);
    assert.equal(Object.isFrozen(resVal.value), true);
    assert.equal(resVal.value.isDispatchManifest, false);
    assert.equal(resVal.value.isReservation, false);
    assert.equal(resVal.value.establishesVehicleCustody, false);
    assert.equal(resVal.value.mutatesTransferState, false);
    assert.equal(resVal.value.mutatesCustodyState, false);
  });

  it('2. rejects unknown fields and every authority-escalation flag', () => {
    const unknownRes = validateVanLoadPlanRequest({ ...makeRequest(), surprise: 1 });
    assert.equal(unknownRes.valid, false);
    if (!unknownRes.valid) assert.equal(unknownRes.code, VanLoadErrorCode.UnknownField);

    const escalationCases: Array<Record<string, unknown>> = [
      { requiresHumanReview: false },
      { isReservation: true },
      { isApprovedAllocation: true },
      { isDispatchManifest: true },
      { isDispatchAuthorized: true },
      { establishesVehicleCustody: true },
      { isInventoryPosted: true },
      { mutatesTransferState: true },
      { mutatesCustodyState: true },
    ];
    for (const patch of escalationCases) {
      const r = validateVanLoadPlanResponse({ ...makeResponse(), ...patch });
      assert.equal(r.valid, false);
      if (!r.valid) assert.equal(r.code, VanLoadErrorCode.AuthorityViolation);
    }

    const evClaim = validateVanLoadDomainEvidenceRef({
      ...makeVanEvidence('ev-1', 'vehicle_status_snapshot'),
      underlyingRecordQueried: true,
    });
    assert.equal(evClaim.valid, false);
    if (!evClaim.valid) assert.equal(evClaim.code, VanLoadErrorCode.AuthorityViolation);

    const ordTrust = validateOrderDemandLineRef({
      ...makeOrderDemandLine(),
      clientOrderTrusted: true,
    });
    assert.equal(ordTrust.valid, false);
    if (!ordTrust.valid) assert.equal(ordTrust.code, VanLoadErrorCode.AuthorityViolation);
  });

  it('3. enforces tenant isolation and vehicle/driver/custodian separation', () => {
    const crossTenantVeh = validateVehicleReference(
      makeVehicle({ vehicleRef: { tenantId: TENANT_B, vehicleRefId: VEHICLE_1, vehicleCode: 'VAN-B' } }),
      TENANT_A,
      EVAL_AT,
    );
    assert.equal(crossTenantVeh.valid, false);
    if (!crossTenantVeh.valid) assert.equal(crossTenantVeh.code, VanLoadErrorCode.TenantMismatch);

    const aliasedDriver = validateDriverAssignmentReference(
      makeDriver({ driverActorId: VEHICLE_1 as unknown as ActorId }),
      TENANT_A,
      VEHICLE_1,
      EVAL_AT,
    );
    assert.equal(aliasedDriver.valid, false);
    if (!aliasedDriver.valid) assert.equal(aliasedDriver.code, VanLoadErrorCode.VehicleIdentityConfusion);

    const custodyClaim = validateDriverAssignmentReference({
      ...makeDriver(),
      establishesPhysicalCustody: true,
    });
    assert.equal(custodyClaim.valid, false);
    if (!custodyClaim.valid) assert.equal(custodyClaim.code, VanLoadErrorCode.DriverCustodyConfusion);

    const badVehStatus = validateVanLoadPlanResponse(
      makeResponse({ vehicle: makeVehicle({ operationalStatus: 'maintenance' }) }),
    );
    assert.equal(badVehStatus.valid, false);
    if (!badVehStatus.valid) assert.equal(badVehStatus.code, VanLoadErrorCode.OutcomeInconsistency);

    const badDrvStatus = validateVanLoadPlanResponse(
      makeResponse({ driverAssignment: makeDriver({ assignmentStatus: 'expired' }) }),
    );
    assert.equal(badDrvStatus.valid, false);
    if (!badDrvStatus.valid) assert.equal(badDrvStatus.code, VanLoadErrorCode.OutcomeInconsistency);
  });

  it('4. enforces exact BigInt capacity arithmetic, boundaries, mismatches, and missing-data fail-closed', () => {
    const spec = makeCapacitySpec();
    const lineExact = makeLoadLine({
      capacityMeasurements: [
        { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'kg', unitDimension: UnitDimension.Mass, value: '1000000', isNormalized: true, measurementSourceRef: null },
        { dimension: 'cargo_volume', unitId: UNIT_L, unitCode: 'L', unitDimension: UnitDimension.Volume, value: '5000000', isNormalized: true, measurementSourceRef: null },
        { dimension: 'pallet_positions', unitId: UNIT_PAL, unitCode: 'pal', unitDimension: UnitDimension.Count, value: '4000', isNormalized: true, measurementSourceRef: null },
      ],
    });
    const exactRes = evaluateCapacityUtilization(spec, [lineExact]);
    assert.equal(exactRes.valid, true);
    if (exactRes.valid) {
      assert.equal(exactRes.value[0].status, 'WITHIN_LIMIT');
      assert.equal(exactRes.value[0].remainingCapacity, '0');
    }

    // +0.001 kg (1 scaled unit) exceeds capacity
    const lineOver = makeLoadLine({
      capacityMeasurements: [
        { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'kg', unitDimension: UnitDimension.Mass, value: '1000001', isNormalized: true, measurementSourceRef: null },
        { dimension: 'cargo_volume', unitId: UNIT_L, unitCode: 'L', unitDimension: UnitDimension.Volume, value: '5000000', isNormalized: true, measurementSourceRef: null },
        { dimension: 'pallet_positions', unitId: UNIT_PAL, unitCode: 'pal', unitDimension: UnitDimension.Count, value: '4000', isNormalized: true, measurementSourceRef: null },
      ],
    });
    const overRes = evaluateCapacityUtilization(spec, [lineOver]);
    assert.equal(overRes.valid, true);
    if (overRes.valid) {
      assert.equal(overRes.value[0].status, 'EXCEEDED');
      assert.equal(overRes.value[0].remainingCapacity, null);
    }

    // Unit mismatch (grams instead of kg) fails closed
    const badUnit = evaluateCapacityUtilization(spec, [
      makeLoadLine({
        capacityMeasurements: [
          { dimension: 'gross_weight', unitId: asUnitId('unit-g'), unitCode: 'g', unitDimension: UnitDimension.Mass, value: '100', isNormalized: true, measurementSourceRef: null },
        ],
      }),
    ]);
    assert.equal(badUnit.valid, false);
    if (!badUnit.valid) assert.equal(badUnit.code, VanLoadErrorCode.CapacityUnitMismatch);

    // Dimension mismatch (volume unit in gross_weight) fails closed
    const badDim = evaluateCapacityUtilization(spec, [
      makeLoadLine({
        capacityMeasurements: [
          { dimension: 'gross_weight', unitId: UNIT_L, unitCode: 'L', unitDimension: UnitDimension.Volume, value: '100', isNormalized: true, measurementSourceRef: null },
        ],
      }),
    ]);
    assert.equal(badDim.valid, false);
    if (!badDim.valid) assert.equal(badDim.code, VanLoadErrorCode.CapacityDimensionMismatch);

    // Unknown measurement stays null -> MISSING_MEASUREMENT (never coerced to 0)
    const missingMeas = evaluateCapacityUtilization(spec, [
      makeLoadLine({
        capacityMeasurements: [
          { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'kg', unitDimension: UnitDimension.Mass, value: null, isNormalized: true, measurementSourceRef: null },
          { dimension: 'cargo_volume', unitId: UNIT_L, unitCode: 'L', unitDimension: UnitDimension.Volume, value: '1000', isNormalized: true, measurementSourceRef: null },
          { dimension: 'pallet_positions', unitId: UNIT_PAL, unitCode: 'pal', unitDimension: UnitDimension.Count, value: '1000', isNormalized: true, measurementSourceRef: null },
        ],
      }),
    ]);
    assert.equal(missingMeas.valid, true);
    if (missingMeas.valid) {
      assert.equal(missingMeas.value[0].status, 'MISSING_MEASUREMENT');
      assert.equal(missingMeas.value[0].totalLoadValue, null);
    }

    // Missing vehicle limit stays null -> MISSING_LIMIT
    const missingLimSpec = makeCapacitySpec({
      limits: [
        { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'kg', unitDimension: UnitDimension.Mass, maxLimit: null, limitStatus: 'UNKNOWN' },
      ],
    });
    const missingLimRes = evaluateCapacityUtilization(missingLimSpec, [
      makeLoadLine({
        capacityMeasurements: [
          { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'kg', unitDimension: UnitDimension.Mass, value: '1000', isNormalized: true, measurementSourceRef: null },
        ],
      }),
    ]);
    assert.equal(missingLimRes.valid, true);
    if (missingLimRes.valid) assert.equal(missingLimRes.value[0].status, 'MISSING_LIMIT');

    // Blocking restriction violated
    const blockedSpec = makeCapacitySpec({
      restrictions: [{ restrictionCode: 'COLD_CHAIN', description: 'Chilled cargo required.', blocking: true, satisfied: false }],
    });
    const blockedRes = evaluateCapacityUtilization(blockedSpec, [makeLoadLine()]);
    assert.equal(blockedRes.valid, false);
    if (!blockedRes.valid) assert.equal(blockedRes.code, VanLoadErrorCode.CapacityRestrictionViolated);

    // Non-normalized measurement rejected (no unit conversion engine)
    const unnorm = validateBatchLoadProposalLine(
      makeLoadLine({
        capacityMeasurements: [
          { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'kg', unitDimension: UnitDimension.Mass, value: '1000', isNormalized: false as true, measurementSourceRef: null },
        ],
      }),
    );
    assert.equal(unnorm.valid, false);
    if (!unnorm.valid) assert.equal(unnorm.code, VanLoadErrorCode.CapacityUnitMismatch);

    // Invalid spec with VERIFIED limit but null maxLimit rejected
    const badSpec = validateVehicleCapacitySpec(
      makeCapacitySpec({
        limits: [{ dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'kg', unitDimension: UnitDimension.Mass, maxLimit: null, limitStatus: 'VERIFIED' }],
      }),
    );
    assert.equal(badSpec.valid, false);
    if (!badSpec.valid) assert.equal(badSpec.code, VanLoadErrorCode.CapacityLimitMissing);
  });

  it('5. reconciles order demand coverage, partial loads, duplicates, and ineligible orders', () => {
    const partialRes = validateOrderDemandCoverage(
      [makeOrderDemandLine({ requestedQty: '20000' })],
      [makeLoadLine({ proposedLoadQty: '10000', eligibleQty: '10000', blockedQty: '2000' })],
    );
    assert.equal(partialRes.valid, true);
    if (partialRes.valid) {
      assert.equal(partialRes.value[0].remainingUnfulfilledQty, '10000');
      assert.equal(partialRes.value[0].isPartialLoad, true);
    }

    const propExceedsElig = validateOrderDemandCoverage(
      [makeOrderDemandLine({ requestedQty: '20000' })],
      [makeLoadLine({ proposedLoadQty: '12000', eligibleQty: '10000', blockedQty: '2000' })],
    );
    assert.equal(propExceedsElig.valid, false);
    if (!propExceedsElig.valid) assert.equal(propExceedsElig.code, VanLoadErrorCode.DemandQuantityMismatch);

    const eligPlusBlockedExceedsReq = validateOrderDemandCoverage(
      [makeOrderDemandLine({ requestedQty: '10000' })],
      [makeLoadLine({ proposedLoadQty: '8000', eligibleQty: '8000', blockedQty: '3000' })],
    );
    assert.equal(eligPlusBlockedExceedsReq.valid, false);
    if (!eligPlusBlockedExceedsReq.valid) {
      assert.equal(eligPlusBlockedExceedsReq.code, VanLoadErrorCode.DemandQuantityMismatch);
    }

    const overRes = validateOrderDemandCoverage(
      [makeOrderDemandLine({ requestedQty: '10000' })],
      [makeLoadLine({ proposedLoadQty: '12000', eligibleQty: '12000', blockedQty: '0' })],
    );
    assert.equal(overRes.valid, false);
    if (!overRes.valid) assert.equal(overRes.code, VanLoadErrorCode.DemandExceeded);

    const dupOrder = validateOrderDemandCoverage(
      [makeOrderDemandLine(), makeOrderDemandLine()],
      [makeLoadLine()],
    );
    assert.equal(dupOrder.valid, false);
    if (!dupOrder.valid) assert.equal(dupOrder.code, VanLoadErrorCode.DuplicateOrderLine);

    const dupLoad = validateOrderDemandCoverage(
      [makeOrderDemandLine()],
      [makeLoadLine({ proposedLoadQty: '5000', eligibleQty: '5000' }), makeLoadLine({ proposedLoadQty: '5000', eligibleQty: '5000' })],
    );
    assert.equal(dupLoad.valid, false);
    if (!dupLoad.valid) assert.equal(dupLoad.code, VanLoadErrorCode.DuplicateLoadLine);

    for (const badStatus of ['cancelled', 'fulfilled', 'ineligible'] as const) {
      const r = validateOrderDemandCoverage(
        [makeOrderDemandLine({ orderStatus: badStatus })],
        [makeLoadLine()],
      );
      assert.equal(r.valid, false);
      if (!r.valid) assert.equal(r.code, VanLoadErrorCode.OrderIneligible);
    }

    const prodMismatch = validateOrderDemandCoverage(
      [makeOrderDemandLine({ orderLineId: ORDER_LINE_2, productId: asProductId('prod-other') })],
      [makeLoadLine({ orderLineId: ORDER_LINE_2 })],
    );
    assert.equal(prodMismatch.valid, false);
    if (!prodMismatch.valid) assert.equal(prodMismatch.code, VanLoadErrorCode.BatchIdentityMismatch);
  });

  it('6. enforces offline planning context rules and blocks stale/unrevalidated plans from READY_FOR_REVIEW', () => {
    const validOff = validateOfflinePlanningContext(makeOfflineContext());
    assert.equal(validOff.valid, true);

    const noReval = validateOfflinePlanningContext(makeOfflineContext({ revalidationRequired: false }));
    assert.equal(noReval.valid, false);
    if (!noReval.valid) assert.equal(noReval.code, VanLoadErrorCode.OfflineRevalidationRequired);

    const conflictNoRef = validateOfflinePlanningContext(
      makeOfflineContext({ freshness: EvidenceCondition.Conflicting, conflictRefs: [] }),
    );
    assert.equal(conflictNoRef.valid, false);
    if (!conflictNoRef.valid) assert.equal(conflictNoRef.code, VanLoadErrorCode.OfflineConflictMissing);

    const idemClaim = validateOfflinePlanningContext({ ...makeOfflineContext(), idempotencyEnforced: true });
    assert.equal(idemClaim.valid, false);
    if (!idemClaim.valid) assert.equal(idemClaim.code, VanLoadErrorCode.AuthorityViolation);

    const tsClaim = validateOfflinePlanningContext({ ...makeOfflineContext(), clientTimestampTrusted: true });
    assert.equal(tsClaim.valid, false);
    if (!tsClaim.valid) assert.equal(tsClaim.code, VanLoadErrorCode.AuthorityViolation);

    const readyOffline = validateVanLoadPlanResponse(makeResponse({ offlineContext: makeOfflineContext() }));
    assert.equal(readyOffline.valid, false);
    if (!readyOffline.valid) assert.equal(readyOffline.code, VanLoadErrorCode.OfflineRevalidationRequired);
  });

  it('7. enforces delivery, return verification, and closing-stock separation', () => {
    const ok = validateDeliveryReturnReconciliation(makeDeliveryReconciliation(), TENANT_A, VEHICLE_1, EVAL_AT);
    assert.equal(ok.valid, true);

    const unverifiedReturn = validateDeliveryReturnReconciliation(
      makeDeliveryReconciliation({ returnVerificationEvidenceRef: null }),
      TENANT_A,
      VEHICLE_1,
      EVAL_AT,
    );
    assert.equal(unverifiedReturn.valid, false);
    if (!unverifiedReturn.valid) assert.equal(unverifiedReturn.code, VanLoadErrorCode.UnverifiedReturnBlocked);

    const pendingInVerified = validateDeliveryReturnReconciliation(
      makeDeliveryReconciliation({ pendingReturnQty: '1000', verifiedReturnedQty: '4000' }),
      TENANT_A,
      VEHICLE_1,
      EVAL_AT,
    );
    assert.equal(pendingInVerified.valid, false);
    if (!pendingInVerified.valid) assert.equal(pendingInVerified.code, VanLoadErrorCode.ReturnStatusConfusion);

    const plannedWithDelivered = validateDeliveryReturnReconciliation(
      makeDeliveryReconciliation({
        deliveryStatus: 'planned',
        deliveredQty: '1000',
        undeliveredQty: '19000',
        verifiedReturnedQty: '0',
        returnVerificationEvidenceRef: null,
      }),
    );
    assert.equal(plannedWithDelivered.valid, false);
    if (!plannedWithDelivered.valid) assert.equal(plannedWithDelivered.code, VanLoadErrorCode.ReturnStatusConfusion);

    const inferClosing = validateDeliveryReturnReconciliation({
      ...makeDeliveryReconciliation(),
      closingStockInferredFromOrderStatus: true,
    });
    assert.equal(inferClosing.valid, false);
    if (!inferClosing.valid) assert.equal(inferClosing.code, VanLoadErrorCode.ReturnStatusConfusion);
  });

  it('8. validates cross-domain consistency across all 6 relationships (A–F)', () => {
    const baseInput = {
      plan: makeResponse({ deliveryReconciliations: [makeDeliveryReconciliation()] }),
      orderDemandLines: [makeOrderDemandLine()],
      capacitySpec: makeCapacitySpec(),
      availabilityEvidence: makeC1Evidence('ev-avail-01', 'batch_projection'),
      reservationEvidence: makeC1Evidence('ev-res-01', 'reservation_snapshot'),
      pendingTransfers: makePendingTransfers(),
      pendingTransferEvidence: makeC1Evidence('ev-pt-01', 'pending_transfer'),
    };
    const passReport = validateVanLoadCrossDomainConsistency(baseInput);
    assert.equal(passReport.valid, true);
    assert.equal(passReport.violations.length, 0);

    // (B) Stale evidence & double-counted pending transfers
    const staleDupReport = validateVanLoadCrossDomainConsistency({
      ...baseInput,
      orderDemandLines: [
        makeOrderDemandLine({
          demandEvidence: makeVanEvidence('ev-ord-01', 'order_demand_snapshot', {
            observedAt: STALE_OBS_AT,
            freshness: EvidenceCondition.Stale,
          }),
        }),
      ],
      pendingTransfers: [...makePendingTransfers(), ...makePendingTransfers()],
    });
    assert.equal(staleDupReport.valid, false);
    assert.ok(staleDupReport.violations.some((v) => v.code === VanLoadErrorCode.StaleEvidence));
    assert.ok(staleDupReport.violations.some((v) => v.code === VanLoadErrorCode.DoubleCountingDetected));

    // (D) Custody snapshot without physicalHandoverProven & wrong vehicle
    const badCustody: CustodyChainSnapshot = {
      chainId: asCustodyChainId('chain-01'),
      tenantId: TENANT_A,
      transferId: asTransferId('tr-001'),
      manifestId: asDispatchManifestId('man-01'),
      position: {
        trackingMode: 'batch_tracked',
        transferLineId: asTransferLineId('tr-line-1'),
        allocationId: asTransferAllocationId('alloc-1'),
        productId: PRODUCT_1,
        baseUnitId: UNIT_CASE,
        batchId: BATCH_1,
        expiryDate: '2027-06-30',
      },
      quantity: '20000',
      currentStage: CustodyStage.InVehicleCustody,
      currentSequence: 1,
      currentLocation: { kind: 'vehicle', tenantId: TENANT_A, vehicleRefId: VEHICLE_2, vehicleCode: 'VAN-2' },
      currentCustodian: makeDriver().custodianRef,
      currentVehicleRef: { tenantId: TENANT_A, vehicleRefId: VEHICLE_2, vehicleCode: 'VAN-2' },
      physicalHandoverProven: false,
      records: [],
      isPersisted: false,
      isCryptographicallyImmutable: false,
      isInventoryPosted: false,
    };
    const custodyReport = validateVanLoadCrossDomainConsistency({
      ...baseInput,
      custodySnapshots: [badCustody],
    });
    assert.equal(custodyReport.valid, false);
    assert.ok(custodyReport.violations.some((v) => v.relation === 'vehicle_and_custody' && v.code === VanLoadErrorCode.CustodyMismatch));
    assert.ok(custodyReport.violations.some((v) => v.relation === 'vehicle_and_custody' && v.code === VanLoadErrorCode.VehicleIdentityConfusion));

    // (E) Pre-dispatch transfer & non-ready C1 TransferPlan / ReplenishmentPlan
    const blockedTPlan: TransferPlanResponseDto = {
      planId: asTransferPlanId('tp-001'),
      context: makeContext(),
      outcome: PlanningOutcome.Blocked,
      sourceWarehouse: WH_ORIGIN,
      destinationWarehouse: WH_DEST,
      lines: [],
      evidenceSummary: { completeness: EvidenceCondition.Verified, freshness: EvidenceCondition.Verified },
      reasons: [{ code: 'PLANNING_STALE_EVIDENCE' as never, severity: 'blocking', message: 'Blocked.', evidenceIds: [], policyId: null }],
      policyRefs: [makeC1Policy(PlanningPolicyDomain.TransferPriority)],
      requiresHumanReview: true,
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchAuthorized: false,
      isInventoryPosted: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    };
    const blockedRPlan: ReplenishmentPlanResponseDto = {
      planId: asReplenishmentPlanId('rp-001'),
      context: makeContext(),
      outcome: PlanningOutcome.StaleEvidence,
      destinationWarehouse: WH_DEST,
      position: makeLoadLine().position,
      replenishmentRequired: null,
      destinationStockEvidence: makeC1Evidence('ev-dst', 'stock_projection'),
      candidateSources: [],
      quantities: { requestedQty: '0', proposedQty: '0', eligibleQty: '0', blockedQty: '0' },
      proposedTransferRefs: [],
      batchExpiryEvidenceRefs: [],
      evidenceSummary: { completeness: EvidenceCondition.Verified, freshness: EvidenceCondition.Stale },
      reasons: [{ code: 'PLANNING_STALE_EVIDENCE' as never, severity: 'blocking', message: 'Stale.', evidenceIds: [], policyId: null }],
      requiresHumanReview: true,
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchAuthorized: false,
      isInventoryPosted: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    };
    const preDispatchTransfer: TransferAggregate = {
      identity: {
        transferId: asTransferId('tr-pre-01'),
        tenantId: TENANT_A,
        transferCode: 'TRF-2026-001',
        sourceWarehouse: WH_ORIGIN,
        destinationWarehouse: WH_DEST,
        reason: 'Restock',
        priority: TransferPriority.Normal,
        requiredDate: '2026-12-22',
        createdAt: OBS_AT,
        createdBy: ACTOR_PLANNER,
      },
      lines: [
        {
          lineId: asTransferLineId('tr-line-1'),
          productId: PRODUCT_1,
          baseUnitId: UNIT_CASE,
          requestedQty: '20000',
        },
      ],
      status: TransferLifecycleStatus.Draft,
      revision: 1,
      evidence: {
        approval: null,
        rejection: null,
        cancellation: null,
        allocation: null,
        dispatch: null,
        custodyHandover: null,
        reconciliation: null,
      },
      receipts: [],
      lastTransition: null,
      isInventoryPosted: false,
      hasPersistedReservation: false,
    };
    const trReport = validateVanLoadCrossDomainConsistency({
      ...baseInput,
      plan: makeResponse({
        proposedLines: [
          makeLoadLine({
            c1PlanRef: { planKind: 'transfer', planId: 'tp-001', outcome: PlanningOutcome.Blocked },
            transferRef: { transferId: asTransferId('tr-pre-01'), transferLineId: asTransferLineId('tr-line-1'), transferAllocationId: null },
          }),
        ],
      }),
      transferPlans: [blockedTPlan],
      replenishmentPlans: [blockedRPlan],
      transfers: [preDispatchTransfer],
    });
    assert.equal(trReport.valid, false);
    assert.ok(trReport.violations.some((v) => v.relation === 'transfer_and_replenishment_integration'));

    // (F) Delivery planned qty mismatch
    const delivMismatch = validateVanLoadCrossDomainConsistency({
      ...baseInput,
      plan: makeResponse({
        deliveryReconciliations: [
          makeDeliveryReconciliation({ plannedLoadQty: '19000', deliveredQty: '14000', undeliveredQty: '5000' }),
        ],
      }),
    });
    assert.equal(delivMismatch.valid, false);
    assert.ok(delivMismatch.violations.some((v) => v.relation === 'delivery_and_returns'));
  });

  it('9. enforces strict policy resolution invariants', () => {
    assert.equal(validateVanLoadPolicyRef(makeVanLoadPolicy('vehicle_capacity_policy')).valid, true);
    assert.equal(
      validateVanLoadPolicyRef(
        makeVanLoadPolicy('vehicle_capacity_policy', { status: PolicyResolutionStatus.Pending, unresolvedReason: null }),
      ).valid,
      false,
    );
    assert.equal(
      validateVanLoadPolicyRef(
        makeVanLoadPolicy('vehicle_capacity_policy', { status: PolicyResolutionStatus.Resolved, ownerApprovalRef: null }),
      ).valid,
      false,
    );
    assert.equal(
      validateVanLoadPolicyRef(
        makeVanLoadPolicy('vehicle_capacity_policy', { status: PolicyResolutionStatus.VersionMissing, version: '1.0.0' }),
      ).valid,
      false,
    );
    assert.equal(
      validateVanLoadPolicyRef(
        makeVanLoadPolicy('vehicle_capacity_policy', {
          status: PolicyResolutionStatus.Incompatible,
          compatibilityTag: null,
          unresolvedReason: 'Incompatible schema.',
        }),
      ).valid,
      false,
    );
  });

  it('10. static purity guard: zero Date.now(), floats, DB, network, browser, or StockLedgerService', () => {
    const raw = readFileSync('src/shared/vanLoadPlanningContracts.ts', 'utf8');
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

    const forbidden = [
      'Date.now(',
      'parseFloat',
      'Number(',
      'Math.round',
      'Math.floor',
      'StockLedgerService',
      'fetch(',
      'window.',
      'localStorage',
      'process.env',
      'drizzle',
      'prisma',
      'express',
    ];
    for (const token of forbidden) {
      assert.equal(code.includes(token), false, `Forbidden token "${token}" found in vanLoadPlanningContracts.ts`);
    }
  });

  it('11. enforces P3.7.2-C2-R targeted fixes (D-01 through D-05)', () => {
    // D-01: validateBatchLoadProposalLine & validateVanLoadPlanResponse reject proposedLoadQty > eligibleQty
    const badLine = validateBatchLoadProposalLine(
      makeLoadLine({ proposedLoadQty: '12000', eligibleQty: '10000', blockedQty: '2000' }),
    );
    assert.equal(badLine.valid, false);
    if (!badLine.valid) assert.equal(badLine.code, VanLoadErrorCode.DemandQuantityMismatch);

    const badRespQty = validateVanLoadPlanResponse(
      makeResponse({
        proposedLines: [makeLoadLine({ proposedLoadQty: '20000', eligibleQty: '10000', blockedQty: '10000' })],
        orderCoverage: [
          {
            orderId: ORDER_1,
            orderLineId: ORDER_LINE_1,
            productId: PRODUCT_1,
            requestedQty: '20000',
            proposedLoadQty: '20000',
            eligibleQty: '10000',
            blockedQty: '10000',
            remainingUnfulfilledQty: '0',
            isPartialLoad: false,
          },
        ],
      }),
    );
    assert.equal(badRespQty.valid, false);
    if (!badRespQty.valid) assert.equal(badRespQty.code, VanLoadErrorCode.DemandQuantityMismatch);

    // D-01: non-ready outcome rejects positive proposedLoadQty
    const nonReadyPositive = validateVanLoadPlanResponse(
      makeResponse({
        outcome: PlanningOutcome.Blocked,
        reasons: [
          {
            code: VanLoadErrorCode.MissingEvidence,
            severity: 'blocking',
            message: 'Blocked for test.',
            evidenceIds: [],
            policyId: null,
          },
        ],
      }),
    );
    assert.equal(nonReadyPositive.valid, false);
    if (!nonReadyPositive.valid) assert.equal(nonReadyPositive.code, VanLoadErrorCode.OutcomeInconsistency);

    // D-02: custody snapshot with mismatched batchId or expiryDate is rejected
    const baseInput = {
      plan: makeResponse(),
      orderDemandLines: [makeOrderDemandLine()],
      capacitySpec: makeCapacitySpec(),
      availabilityEvidence: makeC1Evidence('ev-avail-01', 'batch_projection'),
      reservationEvidence: makeC1Evidence('ev-res-01', 'reservation_snapshot'),
      pendingTransfers: [],
      pendingTransferEvidence: makeC1Evidence('ev-pt-01', 'pending_transfer'),
    };
    const batchMismatchSnap: CustodyChainSnapshot = {
      chainId: asCustodyChainId('chain-batch-bad'),
      tenantId: TENANT_A,
      transferId: asTransferId('tr-001'),
      manifestId: asDispatchManifestId('man-01'),
      position: {
        trackingMode: 'batch_tracked',
        transferLineId: asTransferLineId('tr-line-1'),
        allocationId: asTransferAllocationId('alloc-1'),
        productId: PRODUCT_1,
        baseUnitId: UNIT_CASE,
        batchId: asBatchId('BATCH-WRONG'),
        expiryDate: '2027-06-30',
      },
      quantity: '20000',
      currentStage: CustodyStage.InVehicleCustody,
      currentSequence: 1,
      currentLocation: { kind: 'vehicle', tenantId: TENANT_A, vehicleRefId: VEHICLE_1, vehicleCode: 'VAN-LHR-01' },
      currentCustodian: makeDriver().custodianRef,
      currentVehicleRef: { tenantId: TENANT_A, vehicleRefId: VEHICLE_1, vehicleCode: 'VAN-LHR-01' },
      physicalHandoverProven: true,
      records: [],
      isPersisted: false,
      isCryptographicallyImmutable: false,
      isInventoryPosted: false,
    };
    const d02Report = validateVanLoadCrossDomainConsistency({
      ...baseInput,
      custodySnapshots: [batchMismatchSnap],
    });
    assert.equal(d02Report.valid, false);
    assert.ok(
      d02Report.violations.some(
        (v) => v.relation === 'vehicle_and_custody' && v.code === VanLoadErrorCode.BatchIdentityMismatch,
      ),
    );

    // D-03: capacitySpec.policyRef mismatch vs vehicle.capacityPolicyRef & C1 BatchEligibility version mismatch
    const d03CapReport = validateVanLoadCrossDomainConsistency({
      ...baseInput,
      capacitySpec: makeCapacitySpec({
        policyRef: makeVanLoadPolicy('vehicle_capacity_policy', { version: '2.0.0' }),
      }),
    });
    assert.equal(d03CapReport.valid, false);
    assert.ok(
      d03CapReport.violations.some(
        (v) => v.relation === 'vehicle_capacity_and_load' && v.code === VanLoadErrorCode.PolicyPending,
      ),
    );

    // D-04: non-ready ReplenishmentPlan alone blocks ReadyForReview van load plan
    const nonReadyRp: ReplenishmentPlanResponseDto = {
      planId: asReplenishmentPlanId('rp-d04'),
      context: makeContext(),
      outcome: PlanningOutcome.StaleEvidence,
      destinationWarehouse: WH_DEST,
      position: makeLoadLine().position,
      replenishmentRequired: null,
      destinationStockEvidence: makeC1Evidence('ev-dst-d04', 'stock_projection'),
      candidateSources: [],
      quantities: { requestedQty: '0', proposedQty: '0', eligibleQty: '0', blockedQty: '0' },
      proposedTransferRefs: [],
      batchExpiryEvidenceRefs: [],
      evidenceSummary: { completeness: EvidenceCondition.Verified, freshness: EvidenceCondition.Stale },
      reasons: [{ code: 'PLANNING_STALE_EVIDENCE' as never, severity: 'blocking', message: 'Stale.', evidenceIds: [], policyId: null }],
      requiresHumanReview: true,
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchAuthorized: false,
      isInventoryPosted: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    };
    const d04Report = validateVanLoadCrossDomainConsistency({
      ...baseInput,
      plan: makeResponse({
        proposedLines: [
          makeLoadLine({
            c1PlanRef: { planKind: 'replenishment', planId: nonReadyRp.planId, outcome: PlanningOutcome.StaleEvidence },
          }),
        ],
      }),
      replenishmentPlans: [nonReadyRp],
    });
    assert.equal(d04Report.valid, false);
    assert.ok(
      d04Report.violations.some(
        (v) => v.relation === 'transfer_and_replenishment_integration' && v.code === VanLoadErrorCode.TransferIntegrationMismatch,
      ),
    );

    // D-05: malformed capacityUtilization elements are rejected and valid ones are frozen
    const badCapUtil = validateVanLoadPlanResponse(
      makeResponse({
        capacityUtilization: [
          {
            dimension: 'gross_weight',
            unitId: UNIT_KG,
            unitCode: 'kg',
            unitDimension: UnitDimension.Mass,
            totalLoadValue: '2000000',
            maxLimit: '1000000',
            remainingCapacity: '0',
            exceeded: false,
            status: 'WITHIN_LIMIT',
          },
        ],
      }),
    );
    assert.equal(badCapUtil.valid, false);
    if (!badCapUtil.valid) assert.equal(badCapUtil.code, VanLoadErrorCode.CapacityExceeded);

    const badCapUtilUnknown = validateVanLoadPlanResponse(
      makeResponse({
        capacityUtilization: [
          {
            dimension: 'gross_weight',
            unitId: UNIT_KG,
            unitCode: 'kg',
            unitDimension: UnitDimension.Mass,
            totalLoadValue: '250000',
            maxLimit: '1000000',
            remainingCapacity: '750000',
            exceeded: false,
            status: 'WITHIN_LIMIT',
            extraField: true,
          } as never,
        ],
      }),
    );
    assert.equal(badCapUtilUnknown.valid, false);
    if (!badCapUtilUnknown.valid) assert.equal(badCapUtilUnknown.code, VanLoadErrorCode.UnknownField);
  });
});
