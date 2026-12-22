/**
 * DISTROVA P3.7.2-D — Cross-Domain Adversarial Integration Verification Suite
 *
 * Strictly additive verification tests across P3.7.2-A, P3.7.2-B, P3.7.2-C1,
 * and P3.7.2-C2. Does NOT modify any implementation module.
 *
 * Covers all 18 required Section 5 scenarios plus S19–S20 for P3.7.2-C2-R
 * verification (asserting enforcement of D-01 through D-05).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  applyDispositionCommand,
  transitionTransferState,
  asBatchId,
  asCapacitySpecId,
  asCustodianRefId,
  asCustodyChainId,
  asCustodyEvidenceId,
  asCustodyRecordId,
  asDeliveryRefId,
  asDemandObservationRefId,
  asDispatchManifestId,
  asDriverAssignmentRefId,
  asExcessReceiptId,
  asOfflinePlanClientId,
  asOrderLineRefId,
  asOrderReferenceId,
  asPlanningEvidenceId,
  asPolicyId,
  asProductId,
  asReplenishmentPlanId,
  asTransferAllocationId,
  asTransferCommandId,
  asTransferDiscrepancyId,
  asTransferId,
  asTransferLineId,
  asTransferPlanId,
  asTransferReceiptId,
  asTransferReconciliationId,
  asUnitId,
  asVanLoadEvidenceId,
  asVanLoadLineId,
  asVanLoadPlanId,
  asVanLoadPolicyId,
  asVehicleRefId,
  asWarehouseId,
  createDraftTransfer,
  createInitialAllocationDisposition,
  CUSTODY_EVENT_TYPES,
  CustodyErrorCode,
  CustodyStage,
  evaluateCapacityUtilization,
  EvidenceCondition,
  PlanningErrorCode,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
  TransferErrorCode,
  TransferLifecycleStatus,
  TransferPriority,
  UnitDimension,
  validateCustodyTransition,
  validateDeliveryReturnReconciliation,
  validateDriverAssignmentReference,
  validateExcessReceiptDiscrepancy,
  validateOfflinePlanningContext,
  validateOrderDemandCoverage,
  validateReplenishmentPlanResponse,
  validateTransferCustodyConsistency,
  validateTransferPlanResponse,
  validateVanLoadCrossDomainConsistency,
  validateVanLoadPlanResponse,
  VanLoadErrorCode,
  type ActorId,
  type BatchLoadProposalLine,
  type CustodyChainSnapshot,
  type CustodyRecord,
  type DeliveryAndReturnReconciliationRef,
  type DriverAssignmentReference,
  type FreshnessPolicyRef,
  type OrderDemandLineRef,
  type PendingTransferEvidenceRef,
  type PlanningEvaluationContext,
  type PlanningEvidenceRecord,
  type PolicyReference,
  type ReplenishmentPlanResponseDto,
  type TenantId,
  type TransferPlanResponseDto,
  type VanLoadDomainEvidenceRef,
  type VanLoadPlanResponseDto,
  type VanLoadPolicyDomain,
  type VanLoadPolicyRef,
  type VehicleCapacitySpec,
  type VehicleReference,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const ACTOR_PLAN = 'actor-planner-01' as ActorId;
const ACTOR_APP = 'actor-approver-01' as ActorId;
const ACTOR_DISP = 'actor-dispatch-01' as ActorId;
const ACTOR_DRV = 'actor-driver-01' as ActorId;
const ACTOR_RECV = 'actor-receiver-01' as ActorId;

const WH_ORIGIN = { tenantId: TENANT_A, warehouseId: asWarehouseId('wh-orig-01') };
const WH_DEST = { tenantId: TENANT_A, warehouseId: asWarehouseId('wh-dest-01') };
const PROD = asProductId('prod-oil-1l');
const UNIT_CASE = asUnitId('unit-case');
const UNIT_KG = asUnitId('unit-kg');
const BATCH_A = asBatchId('BATCH-2026-A');
const BATCH_B = asBatchId('BATCH-2026-B');
const TR_ID = asTransferId('tr-d-001');
const TR_LINE = asTransferLineId('tr-line-d-01');
const ALLOC_ID = asTransferAllocationId('alloc-d-01');
const MANIFEST_ID = asDispatchManifestId('man-d-01');
const VEH_1 = asVehicleRefId('veh-d-01');
const SPEC_1 = asCapacitySpecId('cap-d-01');
const ORD_1 = asOrderReferenceId('ord-d-01');
const ORD_LINE_1 = asOrderLineRefId('ord-line-d-01');

const EVAL_AT = '2026-12-21T12:00:00Z';
const OBS_AT = '2026-12-21T11:55:00Z';
const STALE_AT = '2026-12-21T09:00:00Z';

function freshPolicy(maxAgeSeconds = 600): FreshnessPolicyRef {
  return {
    policyRef: {
      policyId: asPolicyId('pol-fresh'),
      policyDomain: PlanningPolicyDomain.EvidenceFreshness,
      version: '1.0.0',
      status: PolicyResolutionStatus.Resolved,
      compatibilityTag: null,
      ownerApprovalRef: 'owner-01',
      unresolvedReason: null,
    },
    maxAgeSeconds,
  };
}

function c1Policy(domain: PlanningPolicyDomain, version = '1.0.0'): PolicyReference {
  return {
    policyId: asPolicyId(`pol-${domain}`),
    policyDomain: domain,
    version,
    status: PolicyResolutionStatus.Resolved,
    compatibilityTag: null,
    ownerApprovalRef: 'owner-01',
    unresolvedReason: null,
  };
}

function vanPolicy(domain: VanLoadPolicyDomain, version = '1.0.0'): VanLoadPolicyRef {
  return {
    policyId: asVanLoadPolicyId(`vpol-${domain}`),
    policyDomain: domain,
    version,
    status: PolicyResolutionStatus.Resolved,
    compatibilityTag: null,
    ownerApprovalRef: 'owner-01',
    unresolvedReason: null,
  };
}

function c1Evidence(
  id: string,
  sourceType: PlanningEvidenceRecord['sourceType'],
  overrides: Partial<PlanningEvidenceRecord> = {},
): PlanningEvidenceRecord {
  return {
    evidenceId: asPlanningEvidenceId(id),
    sourceType,
    sourceEntityRef: 'src-c1-01',
    sourceRevision: 'rev-1',
    revisionStatus: 'KNOWN',
    observedAt: OBS_AT,
    evaluatedAt: EVAL_AT,
    completeness: EvidenceCondition.Verified,
    freshness: EvidenceCondition.Verified,
    freshnessPolicyRef: freshPolicy(600),
    provenanceRefs: ['prov-01'],
    policyRef: null,
    schemaVersion: '1.0.0',
    conflictsWithEvidenceIds: [],
    underlyingRecordQueried: false,
    independentlyVerified: false,
    ...overrides,
  };
}

function vanEvidence(
  id: string,
  sourceType: VanLoadDomainEvidenceRef['sourceType'],
  overrides: Partial<VanLoadDomainEvidenceRef> = {},
): VanLoadDomainEvidenceRef {
  return {
    evidenceId: asVanLoadEvidenceId(id),
    sourceType,
    sourceEntityRef: 'src-v-01',
    sourceRevision: 'rev-1',
    revisionStatus: 'KNOWN',
    observedAt: OBS_AT,
    evaluatedAt: EVAL_AT,
    completeness: EvidenceCondition.Verified,
    freshness: EvidenceCondition.Verified,
    freshnessPolicyRef: freshPolicy(600),
    schemaVersion: '1.0.0',
    conflictsWithEvidenceIds: [],
    underlyingRecordQueried: false,
    independentlyVerified: false,
    ...overrides,
  };
}

function ctx(tenantId: TenantId = TENANT_A): PlanningEvaluationContext {
  return {
    tenantId,
    requestedBy: ACTOR_PLAN,
    evaluatedAt: EVAL_AT,
    schemaVersion: '1.0.0',
    clientTenantTrusted: false,
  };
}

function custodyEv(id: string, evidenceType: 'dispatch_manifest' | 'receiving_grn' | 'inspection_report' | 'quarantine_notice' | 'return_verification' | 'loss_approval' | 'excess_report') {
  return {
    evidenceId: asCustodyEvidenceId(id),
    evidenceType,
    referenceCode: `REF-${id}`,
    verifiedBy: ACTOR_RECV,
    verifiedAt: '2026-12-21T10:00:00Z',
  };
}

function makeAllocatedTransfer() {
  const draft = createDraftTransfer({
    identity: {
      transferId: TR_ID,
      tenantId: TENANT_A,
      transferCode: 'TRF-D-001',
      sourceWarehouse: WH_ORIGIN,
      destinationWarehouse: WH_DEST,
      reason: 'Replenish destination depot',
      priority: TransferPriority.Normal,
      requiredDate: '2026-12-23',
      createdAt: '2026-12-21T08:00:00Z',
      createdBy: ACTOR_PLAN,
    },
    lines: [{ lineId: TR_LINE, productId: PROD, baseUnitId: UNIT_CASE, requestedQty: '40000' }],
  });
  assert.equal(draft.valid, true);
  if (!draft.valid) throw new Error('draft failed');

  const s1 = transitionTransferState(draft.value, {
    type: 'SUBMIT',
    commandId: asTransferCommandId('cmd-1'),
    actorId: ACTOR_PLAN,
    occurredAt: '2026-12-21T08:05:00Z',
    expectedRevision: 1,
  });
  assert.equal(s1.ok, true);
  if (!s1.ok) throw new Error('s1 failed');

  const s2 = transitionTransferState(s1.aggregate, {
    type: 'APPROVE',
    commandId: asTransferCommandId('cmd-2'),
    actorId: ACTOR_APP,
    occurredAt: '2026-12-21T08:10:00Z',
    expectedRevision: 2,
    evidence: {
      approvalRef: 'apr-01',
      approvedBy: ACTOR_APP,
      approvedAt: '2026-12-21T08:10:00Z',
      note: 'Approved',
    },
  });
  assert.equal(s2.ok, true);
  if (!s2.ok) throw new Error('s2 failed');

  const s3 = transitionTransferState(s2.aggregate, {
    type: 'ALLOCATE',
    commandId: asTransferCommandId('cmd-3'),
    actorId: ACTOR_DISP,
    occurredAt: '2026-12-21T08:15:00Z',
    expectedRevision: 3,
    evidence: {
      allocationRef: 'al-ref-01',
      preparedBy: ACTOR_DISP,
      preparedAt: '2026-12-21T08:15:00Z',
      fefoPlanRef: 'fefo-01',
      proposals: [
        {
          trackingMode: 'batch_tracked',
          allocationId: ALLOC_ID,
          lineId: TR_LINE,
          productId: PROD,
          batchId: BATCH_A,
          proposedQty: '40000',
          isReservation: false,
          isStockCommitment: false,
        },
      ],
    },
  });
  assert.equal(s3.ok, true);
  if (!s3.ok) throw new Error('s3 failed');
  return s3.aggregate;
}

function makeDispatchedTransfer() {
  const allocated = makeAllocatedTransfer();
  const s4 = transitionTransferState(allocated, {
    type: 'CONFIRM_DISPATCH',
    commandId: asTransferCommandId('cmd-4'),
    actorId: ACTOR_DISP,
    occurredAt: '2026-12-21T09:00:00Z',
    expectedRevision: 4,
    evidence: {
      manifestId: MANIFEST_ID,
      dispatchedBy: ACTOR_DISP,
      dispatchedAt: '2026-12-21T09:00:00Z',
      dispatchedLines: [
        {
          trackingMode: 'batch_tracked',
          lineId: TR_LINE,
          productId: PROD,
          batchId: BATCH_A,
          dispatchedQty: '40000',
        },
      ],
      ledgerTransactionRef: null,
      note: null,
    },
  });
  assert.equal(s4.ok, true);
  if (!s4.ok) throw new Error('s4 failed');
  return s4.aggregate;
}

function makeInTransitTransfer() {
  const dispatched = makeDispatchedTransfer();
  const s5 = transitionTransferState(dispatched, {
    type: 'CONFIRM_CUSTODY_HANDOVER',
    commandId: asTransferCommandId('cmd-5'),
    actorId: ACTOR_DISP,
    occurredAt: '2026-12-21T09:30:00Z',
    expectedRevision: 5,
    evidence: {
      handoverRef: 'ho-01',
      manifestId: MANIFEST_ID,
      custodianRef: asCustodianRefId('cust-drv-01'),
      custodianName: 'Tariq Khan',
      confirmedBy: ACTOR_DISP,
      confirmedAt: '2026-12-21T09:30:00Z',
      expectedArrivalDate: '2026-12-22',
    },
  });
  assert.equal(s5.ok, true);
  if (!s5.ok) throw new Error('s5 failed');
  return s5.aggregate;
}

function makeVehicle(): VehicleReference {
  return {
    vehicleRef: { tenantId: TENANT_A, vehicleRefId: VEH_1, vehicleCode: 'VAN-D-01' },
    vehicleType: 'box_van',
    vehicleCategory: 'light_commercial',
    operationalStatus: 'active',
    operationalStatusEvidence: vanEvidence('ev-veh-d', 'vehicle_status_snapshot'),
    capacitySpecId: SPEC_1,
    capacityPolicyRef: vanPolicy('vehicle_capacity_policy'),
  };
}

function makeDriver(): DriverAssignmentReference {
  return {
    assignmentRefId: asDriverAssignmentRefId('drv-d-01'),
    tenantId: TENANT_A,
    driverActorId: ACTOR_DRV,
    vehicleRefId: VEH_1,
    assignmentStatus: 'assigned',
    validFrom: '2026-12-21T06:00:00Z',
    validUntil: '2026-12-21T20:00:00Z',
    assignmentEvidence: vanEvidence('ev-drv-d', 'driver_assignment_snapshot'),
    custodianRef: {
      kind: 'assigned_driver',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('cust-drv-01'),
      actorId: ACTOR_DRV,
      displayName: 'Tariq Khan',
      driverAssignmentRef: 'drv-d-01',
    },
    establishesPhysicalCustody: false,
  };
}

function makeCapacitySpec(): VehicleCapacitySpec {
  return {
    capacitySpecId: SPEC_1,
    tenantId: TENANT_A,
    vehicleRefId: VEH_1,
    policyRef: vanPolicy('vehicle_capacity_policy'),
    limits: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'kg',
        unitDimension: UnitDimension.Mass,
        maxLimit: '500000',
        limitStatus: 'VERIFIED',
      },
    ],
    restrictions: [],
    specEvidence: vanEvidence('ev-cap-d', 'capacity_spec_snapshot'),
  };
}

function makeOrderLine(overrides: Partial<OrderDemandLineRef> = {}): OrderDemandLineRef {
  return {
    orderId: ORD_1,
    orderLineId: ORD_LINE_1,
    tenantId: TENANT_A,
    productId: PROD,
    baseUnitId: UNIT_CASE,
    orderStatus: 'active',
    requestedQty: '20000',
    requiredDeliveryDate: '2026-12-22',
    demandEvidence: vanEvidence('ev-ord-d', 'order_demand_snapshot'),
    clientOrderTrusted: false,
    ...overrides,
  };
}

function makeLoadLine(overrides: Partial<BatchLoadProposalLine> = {}): BatchLoadProposalLine {
  return {
    loadLineId: asVanLoadLineId('ll-d-01'),
    orderId: ORD_1,
    orderLineId: ORD_LINE_1,
    position: {
      trackingMode: 'batch_tracked',
      productId: PROD,
      baseUnitId: UNIT_CASE,
      batchId: BATCH_A,
      expiryDate: '2027-06-30',
      batchEvidenceRef: asPlanningEvidenceId('ev-batch-d'),
    },
    proposedLoadQty: '20000',
    eligibleQty: '20000',
    blockedQty: '0',
    availabilityEvidenceRef: asPlanningEvidenceId('ev-avail-d'),
    reservationEvidenceRef: asPlanningEvidenceId('ev-res-d'),
    pendingTransferEvidenceRef: asPlanningEvidenceId('ev-pt-d'),
    c1PlanRef: null,
    transferRef: null,
    capacityMeasurements: [
      {
        dimension: 'gross_weight',
        unitId: UNIT_KG,
        unitCode: 'kg',
        unitDimension: UnitDimension.Mass,
        value: '200000',
        isNormalized: true,
        measurementSourceRef: 'm-01',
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

function makeVanPlanResponse(overrides: Partial<VanLoadPlanResponseDto> = {}): VanLoadPlanResponseDto {
  return {
    planId: asVanLoadPlanId('vlp-d-01'),
    context: ctx(),
    outcome: PlanningOutcome.ReadyForReview,
    sourceWarehouse: WH_ORIGIN,
    vehicle: makeVehicle(),
    driverAssignment: makeDriver(),
    proposedLines: [makeLoadLine()],
    orderCoverage: [
      {
        orderId: ORD_1,
        orderLineId: ORD_LINE_1,
        productId: PROD,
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
        totalLoadValue: '200000',
        maxLimit: '500000',
        remainingCapacity: '300000',
        exceeded: false,
        status: 'WITHIN_LIMIT',
      },
    ],
    offlineContext: null,
    deliveryReconciliations: [],
    evidenceSummary: { completeness: EvidenceCondition.Verified, freshness: EvidenceCondition.Verified },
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

function makeTransferPlanResponse(overrides: Partial<TransferPlanResponseDto> = {}): TransferPlanResponseDto {
  return {
    planId: asTransferPlanId('tp-d-01'),
    context: ctx(),
    outcome: PlanningOutcome.ReadyForReview,
    sourceWarehouse: WH_ORIGIN,
    destinationWarehouse: WH_DEST,
    lines: [
      {
        lineId: TR_LINE,
        position: makeLoadLine().position,
        quantities: {
          requestedQty: '40000',
          proposedQty: '40000',
          eligibleQty: '40000',
          blockedQty: '0',
          reviewRequiredQty: '0',
        },
        proposedBatchAllocations: [
          {
            trackingMode: 'batch_tracked',
            allocationId: ALLOC_ID,
            productId: PROD,
            batchId: BATCH_A,
            expiryDate: '2027-06-30',
            batchEvidenceRef: asPlanningEvidenceId('ev-batch-d'),
            proposedQty: '40000',
            isReservation: false,
            isApprovedAllocation: false,
            isDispatchAuthorized: false,
          },
        ],
        batchExpiryEvidenceRefs: [asPlanningEvidenceId('ev-batch-d')],
      },
    ],
    evidenceSummary: { completeness: EvidenceCondition.Verified, freshness: EvidenceCondition.Verified },
    reasons: [],
    policyRefs: [
      c1Policy(PlanningPolicyDomain.TransferPriority),
      c1Policy(PlanningPolicyDomain.TransferApproval),
      c1Policy(PlanningPolicyDomain.BatchEligibility),
    ],
    requiresHumanReview: true,
    isReservation: false,
    isApprovedAllocation: false,
    isDispatchAuthorized: false,
    isInventoryPosted: false,
    mutatesTransferState: false,
    mutatesCustodyState: false,
    ...overrides,
  };
}

describe('P3.7.2-D Cross-Domain Adversarial Integration & Acceptance', () => {
  it('S01. valid end-to-end C1 planning → A transfer → B custody → C2 van-load reference consistency', () => {
    const tp = makeTransferPlanResponse();
    assert.equal(validateTransferPlanResponse(tp).valid, true);

    const tr = makeInTransitTransfer();
    assert.equal(tr.status, TransferLifecycleStatus.InTransit);
    assert.equal(tr.hasPersistedReservation, false);
    assert.equal(tr.isInventoryPosted, false);

    const plan = makeVanPlanResponse({
      proposedLines: [
        makeLoadLine({
          c1PlanRef: { planKind: 'transfer', planId: tp.planId, outcome: PlanningOutcome.ReadyForReview },
          transferRef: { transferId: tr.identity.transferId, transferLineId: TR_LINE, transferAllocationId: ALLOC_ID },
        }),
      ],
    });
    assert.equal(validateVanLoadPlanResponse(plan).valid, true);

    const report = validateVanLoadCrossDomainConsistency({
      plan,
      orderDemandLines: [makeOrderLine()],
      capacitySpec: makeCapacitySpec(),
      availabilityEvidence: c1Evidence('ev-avail-d', 'batch_projection'),
      reservationEvidence: c1Evidence('ev-res-d', 'reservation_snapshot'),
      pendingTransfers: [],
      pendingTransferEvidence: c1Evidence('ev-pt-d', 'pending_transfer'),
      transferPlans: [tp],
      transfers: [tr],
    });
    assert.equal(report.valid, true);
    assert.equal(report.violations.length, 0);
  });

  it('S02. allocation incorrectly interpreted as persisted reservation is rejected', () => {
    const draft = createDraftTransfer({
      identity: {
        transferId: TR_ID,
        tenantId: TENANT_A,
        transferCode: 'TRF-D-002',
        sourceWarehouse: WH_ORIGIN,
        destinationWarehouse: WH_DEST,
        reason: 'Check allocation semantics',
        priority: TransferPriority.Normal,
        requiredDate: '2026-12-23',
        createdAt: '2026-12-21T08:00:00Z',
        createdBy: ACTOR_PLAN,
      },
      lines: [{ lineId: TR_LINE, productId: PROD, baseUnitId: UNIT_CASE, requestedQty: '10000' }],
    });
    assert.equal(draft.valid, true);
    if (!draft.valid) return;
    const s1 = transitionTransferState(draft.value, { type: 'SUBMIT', commandId: asTransferCommandId('c1'), actorId: ACTOR_PLAN, occurredAt: '2026-12-21T08:01:00Z', expectedRevision: 1 });
    assert.equal(s1.ok, true);
    if (!s1.ok) return;
    const s2 = transitionTransferState(s1.aggregate, {
      type: 'APPROVE',
      commandId: asTransferCommandId('c2'),
      actorId: ACTOR_APP,
      occurredAt: '2026-12-21T08:02:00Z',
      expectedRevision: 2,
      evidence: { approvalRef: 'ap-1', approvedBy: ACTOR_APP, approvedAt: '2026-12-21T08:02:00Z', note: null },
    });
    assert.equal(s2.ok, true);
    if (!s2.ok) return;
    const badAlloc = transitionTransferState(s2.aggregate, {
      type: 'ALLOCATE',
      commandId: asTransferCommandId('c3'),
      actorId: ACTOR_DISP,
      occurredAt: '2026-12-21T08:03:00Z',
      expectedRevision: 3,
      evidence: {
        allocationRef: 'al-bad',
        preparedBy: ACTOR_DISP,
        preparedAt: '2026-12-21T08:03:00Z',
        fefoPlanRef: null,
        proposals: [
          {
            trackingMode: 'batch_tracked',
            allocationId: ALLOC_ID,
            lineId: TR_LINE,
            productId: PROD,
            batchId: BATCH_A,
            proposedQty: '10000',
            isReservation: true as unknown as false,
            isStockCommitment: false,
          },
        ],
      },
    });
    assert.equal(badAlloc.ok, false);
    if (!badAlloc.ok) assert.equal(badAlloc.code, TransferErrorCode.ReservationSemanticsViolation);
  });

  it('S03. dispatch incorrectly interpreted as physical handover is rejected by A & B', () => {
    const dispatched = makeDispatchedTransfer();
    assert.equal(dispatched.status, TransferLifecycleStatus.Dispatched);
    assert.equal(dispatched.evidence.custodyHandover, null);

    const earlyReceipt = transitionTransferState(dispatched, {
      type: 'RECORD_PARTIAL_RECEIPT',
      commandId: asTransferCommandId('cmd-early'),
      actorId: ACTOR_RECV,
      occurredAt: '2026-12-21T10:00:00Z',
      expectedRevision: 5,
      evidence: {
        receiptId: asTransferReceiptId('rcpt-1'),
        manifestId: MANIFEST_ID,
        receivedBy: ACTOR_RECV,
        receivedAt: '2026-12-21T10:00:00Z',
        lines: [
          {
            trackingMode: 'batch_tracked',
            receiptLineId: 'rl-1',
            lineId: TR_LINE,
            productId: PROD,
            batchId: BATCH_A,
            acceptedQty: '10000',
            quarantinedQty: '0',
            rejectedOnArrivalQty: '0',
            discrepancyRefs: [],
          },
        ],
        note: null,
      },
    });
    assert.equal(earlyReceipt.ok, false);
    if (!earlyReceipt.ok) assert.equal(earlyReceipt.code, TransferErrorCode.InvalidTransition);

    const skipCustody = validateCustodyTransition(
      {
        chainId: asCustodyChainId('ch-1'),
        tenantId: TENANT_A,
        transferId: TR_ID,
        manifestId: MANIFEST_ID,
        position: {
          trackingMode: 'batch_tracked',
          transferLineId: TR_LINE,
          allocationId: ALLOC_ID,
          productId: PROD,
          baseUnitId: UNIT_CASE,
          batchId: BATCH_A,
          expiryDate: '2027-06-30',
        },
        quantity: '40000',
        currentStage: CustodyStage.ManifestFinalized,
        currentSequence: 2,
        currentLocation: { kind: 'origin_warehouse', warehouse: WH_ORIGIN },
        currentCustodian: makeDriver().custodianRef,
        currentVehicleRef: null,
        physicalHandoverProven: false,
        records: [],
        isPersisted: false,
        isCryptographicallyImmutable: false,
        isInventoryPosted: false,
      },
      {
        custodyRecordId: asCustodyRecordId('cr-skip'),
        chainId: asCustodyChainId('ch-1'),
        tenantId: TENANT_A,
        transferId: TR_ID,
        manifestId: MANIFEST_ID,
        position: {
          trackingMode: 'batch_tracked',
          transferLineId: TR_LINE,
          allocationId: ALLOC_ID,
          productId: PROD,
          baseUnitId: UNIT_CASE,
          batchId: BATCH_A,
          expiryDate: '2027-06-30',
        },
        quantity: '40000',
        nextLocation: { kind: 'destination_warehouse', warehouse: WH_DEST },
        nextCustodian: {
          kind: 'human_actor',
          tenantId: TENANT_A,
          custodianRefId: asCustodianRefId('cust-recv-01'),
          actorId: ACTOR_RECV,
          displayName: 'Receiver',
        },
        vehicleRef: null,
        eventType: CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER,
        actorId: ACTOR_RECV,
        evidenceRefs: [custodyEv('ev-grn-1', 'receiving_grn')],
        occurredAt: '2026-12-21T10:00:00Z',
        recordedAt: '2026-12-21T10:00:00Z',
        expectedPriorSequence: 2,
        supersedesRecordId: null,
        transferStatus: TransferLifecycleStatus.Dispatched,
      },
    );
    assert.equal(skipCustody.ok, false);
    if (!skipCustody.ok) assert.equal(skipCustody.code, CustodyErrorCode.HandoverRequired);
  });

  it('S04. transfer marked RECEIVED while custody buckets hold unresolved quantities fails consistency', () => {
    const inTransit = makeInTransitTransfer();
    const rec = transitionTransferState(inTransit, {
      type: 'CONFIRM_FINAL_RECEIPT',
      commandId: asTransferCommandId('cmd-fin'),
      actorId: ACTOR_RECV,
      occurredAt: '2026-12-21T11:00:00Z',
      expectedRevision: 6,
      evidence: {
        receiptId: asTransferReceiptId('rcpt-fin'),
        manifestId: MANIFEST_ID,
        receivedBy: ACTOR_RECV,
        receivedAt: '2026-12-21T11:00:00Z',
        lines: [
          {
            trackingMode: 'batch_tracked',
            receiptLineId: 'rl-fin',
            lineId: TR_LINE,
            productId: PROD,
            batchId: BATCH_A,
            acceptedQty: '40000',
            quarantinedQty: '0',
            rejectedOnArrivalQty: '0',
            discrepancyRefs: [],
          },
        ],
        note: null,
      },
      reconciliation: {
        reconciliationRef: asTransferReconciliationId('rec-1'),
        approvedBy: ACTOR_APP,
        approvedAt: '2026-12-21T11:05:00Z',
        resolvedDiscrepancyRefs: [],
        unresolvedDiscrepancyCount: 0,
        allDispatchedQtyAccounted: true,
        note: null,
      },
    });
    assert.equal(rec.ok, true);
    if (!rec.ok) return;

    const unresolvedSnap = createInitialAllocationDisposition({
      tenantId: TENANT_A,
      transferId: TR_ID,
      manifestId: MANIFEST_ID,
      position: {
        trackingMode: 'batch_tracked',
        transferLineId: TR_LINE,
        allocationId: ALLOC_ID,
        productId: PROD,
        baseUnitId: UNIT_CASE,
        batchId: BATCH_A,
        expiryDate: '2027-06-30',
      },
      dispatchedQty: '40000',
      evidenceRef: custodyEv('ev-disp-init', 'dispatch_manifest'),
      actorId: ACTOR_DISP,
      occurredAt: '2026-12-21T09:00:00Z',
    });
    assert.equal(unresolvedSnap.valid, true);
    if (!unresolvedSnap.valid) return;

    const consistency = validateTransferCustodyConsistency({
      transfer: rec.aggregate,
      custodyChains: [],
      dispositions: [unresolvedSnap.value],
      activeExclusiveClaims: [],
    });
    assert.equal(consistency.ok, false);
    if (!consistency.ok) {
      assert.ok(
        consistency.violations.some(
          (v) =>
            v.code === CustodyErrorCode.HandoverRequired ||
            v.code === CustodyErrorCode.TransferConsistencyViolation,
        ),
      );
    }
  });

  it('S05. seven-bucket conservation holds across repeated partial receipts and rejects unverified return/loss', () => {
    const init = createInitialAllocationDisposition({
      tenantId: TENANT_A,
      transferId: TR_ID,
      manifestId: MANIFEST_ID,
      position: {
        trackingMode: 'batch_tracked',
        transferLineId: TR_LINE,
        allocationId: ALLOC_ID,
        productId: PROD,
        baseUnitId: UNIT_CASE,
        batchId: BATCH_A,
        expiryDate: '2027-06-30',
      },
      dispatchedQty: '40000',
      evidenceRef: custodyEv('ev-disp-0', 'dispatch_manifest'),
      actorId: ACTOR_DISP,
      occurredAt: '2026-12-21T09:00:00Z',
    });
    assert.equal(init.valid, true);
    if (!init.valid) return;

    const m1 = applyDispositionCommand(init.value, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: 1,
      fromBucket: 'in_transit_unreceived',
      toBucket: 'received_pending_inspection',
      quantity: '35000',
      actorId: ACTOR_RECV,
      occurredAt: '2026-12-21T10:00:00Z',
      evidenceRef: custodyEv('ev-grn-10', 'receiving_grn'),
      lossApprovalPolicyRef: null,
    });
    assert.equal(m1.ok, true);
    if (!m1.ok) return;
    const m2 = applyDispositionCommand(m1.snapshot, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: 2,
      fromBucket: 'received_pending_inspection',
      toBucket: 'accepted',
      quantity: '20000',
      actorId: ACTOR_RECV,
      occurredAt: '2026-12-21T10:05:00Z',
      evidenceRef: custodyEv('ev-insp-1', 'inspection_report'),
      lossApprovalPolicyRef: null,
    });
    assert.equal(m2.ok, true);
    if (!m2.ok) return;
    const m3 = applyDispositionCommand(m2.snapshot, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: 3,
      fromBucket: 'received_pending_inspection',
      toBucket: 'quarantined',
      quantity: '5000',
      actorId: ACTOR_RECV,
      occurredAt: '2026-12-21T10:10:00Z',
      evidenceRef: custodyEv('ev-quar-1', 'inspection_report'),
      lossApprovalPolicyRef: null,
    });
    assert.equal(m3.ok, true);
    if (!m3.ok) return;
    const m4 = applyDispositionCommand(m3.snapshot, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: 4,
      fromBucket: 'received_pending_inspection',
      toBucket: 'rejected_pending_return',
      quantity: '5000',
      actorId: ACTOR_RECV,
      occurredAt: '2026-12-21T10:15:00Z',
      evidenceRef: custodyEv('ev-insp-2', 'inspection_report'),
      lossApprovalPolicyRef: null,
    });
    assert.equal(m4.ok, true);
    if (!m4.ok) return;

    assert.equal(m4.snapshot.buckets.in_transit_unreceived, '5000');
    assert.equal(m4.snapshot.buckets.received_pending_inspection, '5000');
    assert.equal(m4.snapshot.buckets.accepted, '20000');
    assert.equal(m4.snapshot.buckets.quarantined, '5000');
    assert.equal(m4.snapshot.buckets.rejected_pending_return, '5000');
    assert.equal(m4.snapshot.nonSellableReceivedQty, '15000');
    assert.equal(m4.snapshot.sellableQtyEstablished, false);

    // Unverified return blocked (wrong evidence type)
    const badRet = applyDispositionCommand(m4.snapshot, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: 5,
      fromBucket: 'rejected_pending_return',
      toBucket: 'returned_verified_origin',
      quantity: '5000',
      actorId: ACTOR_RECV,
      occurredAt: '2026-12-21T10:20:00Z',
      evidenceRef: custodyEv('ev-not-ret', 'receiving_grn'),
      lossApprovalPolicyRef: null,
    });
    assert.equal(badRet.ok, false);
    if (!badRet.ok) assert.equal(badRet.code, CustodyErrorCode.UnverifiedReturnBlocked);

    // Unapproved loss blocked (missing policy ref)
    const badLoss = applyDispositionCommand(m4.snapshot, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: 5,
      fromBucket: 'in_transit_unreceived',
      toBucket: 'confirmed_loss',
      quantity: '5000',
      actorId: ACTOR_APP,
      occurredAt: '2026-12-21T10:25:00Z',
      evidenceRef: custodyEv('ev-loss-1', 'loss_approval'),
      lossApprovalPolicyRef: null,
    });
    assert.equal(badLoss.ok, false);
    if (!badLoss.ok) assert.equal(badLoss.code, CustodyErrorCode.UnapprovedLossBlocked);
  });

  it('S06. excess received quantity cannot be included in dispatched conservation or available stock', () => {
    const badExcess = validateExcessReceiptDiscrepancy({
      excessReceiptId: asExcessReceiptId('exc-1'),
      discrepancyId: asTransferDiscrepancyId('disc-exc-1'),
      tenantId: TENANT_A,
      transferId: TR_ID,
      manifestId: MANIFEST_ID,
      position: {
        trackingMode: 'batch_tracked',
        transferLineId: TR_LINE,
        allocationId: ALLOC_ID,
        productId: PROD,
        baseUnitId: UNIT_CASE,
        batchId: BATCH_A,
        expiryDate: '2027-06-30',
      },
      excessQty: '2000',
      includedInDispatchedQty: true,
      includedInAvailableStock: false,
      requiresSeparateWorkflow: true,
      evidenceRef: custodyEv('ev-exc-1', 'excess_report'),
      recordedAt: EVAL_AT,
      recordedBy: ACTOR_RECV,
    });
    assert.equal(badExcess.valid, false);
    if (!badExcess.valid) assert.equal(badExcess.code, CustodyErrorCode.ExcessSeparationViolation);
  });

  it('S07. [D-02 FIXED] custody snapshot with mismatched batchId is rejected by C2 cross-domain validator', () => {
    const mismatchedSnap: CustodyChainSnapshot = {
      chainId: asCustodyChainId('ch-batch-drift'),
      tenantId: TENANT_A,
      transferId: TR_ID,
      manifestId: MANIFEST_ID,
      position: {
        trackingMode: 'batch_tracked',
        transferLineId: TR_LINE,
        allocationId: ALLOC_ID,
        productId: PROD,
        baseUnitId: UNIT_CASE,
        batchId: BATCH_B, // mismatches load line BATCH_A!
        expiryDate: '2026-12-31',
      },
      quantity: '20000',
      currentStage: CustodyStage.InVehicleCustody,
      currentSequence: 1,
      currentLocation: { kind: 'vehicle', tenantId: TENANT_A, vehicleRefId: VEH_1, vehicleCode: 'VAN-D-01' },
      currentCustodian: makeDriver().custodianRef,
      currentVehicleRef: { tenantId: TENANT_A, vehicleRefId: VEH_1, vehicleCode: 'VAN-D-01' },
      physicalHandoverProven: true,
      records: [] as readonly CustodyRecord[],
      isPersisted: false,
      isCryptographicallyImmutable: false,
      isInventoryPosted: false,
    };
    const report = validateVanLoadCrossDomainConsistency({
      plan: makeVanPlanResponse(),
      orderDemandLines: [makeOrderLine()],
      capacitySpec: makeCapacitySpec(),
      availabilityEvidence: c1Evidence('ev-avail-d', 'batch_projection'),
      reservationEvidence: c1Evidence('ev-res-d', 'reservation_snapshot'),
      pendingTransfers: [],
      pendingTransferEvidence: c1Evidence('ev-pt-d', 'pending_transfer'),
      custodySnapshots: [mismatchedSnap],
    });
    assert.equal(report.valid, false);
    assert.ok(
      report.violations.some(
        (v) => v.relation === 'vehicle_and_custody' && v.code === VanLoadErrorCode.BatchIdentityMismatch,
      ),
    );
  });

  it('S08. stale evidence used by replenishment planning is blocked by C1', () => {
    const staleRp: ReplenishmentPlanResponseDto = {
      planId: asReplenishmentPlanId('rp-stale'),
      context: ctx(),
      outcome: PlanningOutcome.ReadyForReview,
      destinationWarehouse: WH_DEST,
      position: makeLoadLine().position,
      replenishmentRequired: true,
      destinationStockEvidence: c1Evidence('ev-dst-stale', 'stock_projection', {
        observedAt: STALE_AT,
        freshness: EvidenceCondition.Stale,
      }),
      candidateSources: [],
      quantities: { requestedQty: '10000', proposedQty: '10000', eligibleQty: '10000', blockedQty: '0' },
      proposedTransferRefs: [],
      batchExpiryEvidenceRefs: [],
      evidenceSummary: { completeness: EvidenceCondition.Verified, freshness: EvidenceCondition.Stale },
      reasons: [],
      requiresHumanReview: true,
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchAuthorized: false,
      isInventoryPosted: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    };
    const res = validateReplenishmentPlanResponse(staleRp);
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, PlanningErrorCode.OutcomeInconsistency);

    // Also verify C1 blocks non-ready ReplenishmentPlan with positive proposedQty
    const badQty = validateReplenishmentPlanResponse({
      ...staleRp,
      outcome: PlanningOutcome.StaleEvidence,
      reasons: [
        { code: PlanningErrorCode.StaleEvidence, severity: 'blocking', message: 'Evidence is stale.', evidenceIds: [asPlanningEvidenceId('ev-dst-stale')], policyId: null },
      ],
    });
    assert.equal(badQty.valid, false);
    if (!badQty.valid) assert.equal(badQty.code, PlanningErrorCode.QuantitySemanticsViolation);

    // And verify demand observation ref type compiles cleanly with C1
    assert.equal(typeof asDemandObservationRefId('obs-1'), 'string');
  });

  it('S09. [D-03 FIXED] conflicting policy versions between C1 TransferPlan and C2 are rejected', () => {
    const tpDiffPolicy = makeTransferPlanResponse({
      policyRefs: [
        c1Policy(PlanningPolicyDomain.TransferPriority, '1.0.0'),
        c1Policy(PlanningPolicyDomain.TransferApproval, '1.0.0'),
        c1Policy(PlanningPolicyDomain.BatchEligibility, '2.0.0'), // different from C2 1.0.0
      ],
    });
    const report = validateVanLoadCrossDomainConsistency({
      plan: makeVanPlanResponse({
        proposedLines: [
          makeLoadLine({
            c1PlanRef: { planKind: 'transfer', planId: tpDiffPolicy.planId, outcome: PlanningOutcome.ReadyForReview },
          }),
        ],
      }),
      orderDemandLines: [makeOrderLine()],
      capacitySpec: makeCapacitySpec(),
      availabilityEvidence: c1Evidence('ev-avail-d', 'batch_projection'),
      reservationEvidence: c1Evidence('ev-res-d', 'reservation_snapshot'),
      pendingTransfers: [],
      pendingTransferEvidence: c1Evidence('ev-pt-d', 'pending_transfer'),
      transferPlans: [tpDiffPolicy],
      batchEligibilityPolicy: c1Policy(PlanningPolicyDomain.BatchEligibility, '1.0.0'),
    });
    assert.equal(report.valid, false);
    assert.ok(report.violations.some((v) => v.code === VanLoadErrorCode.PolicyPending));
  });

  it('S10. pending transfers double-counted in eligible stock evidence are rejected by C2', () => {
    const pt: PendingTransferEvidenceRef = {
      transferId: TR_ID,
      direction: 'inbound',
      warehouse: WH_ORIGIN,
      productId: PROD,
      quantity: '5000',
      sourceRevision: 'rev-1',
      evidenceId: asPlanningEvidenceId('ev-pt-dup'),
    };
    const report = validateVanLoadCrossDomainConsistency({
      plan: makeVanPlanResponse(),
      orderDemandLines: [makeOrderLine()],
      capacitySpec: makeCapacitySpec(),
      availabilityEvidence: c1Evidence('ev-avail-d', 'batch_projection'),
      reservationEvidence: c1Evidence('ev-res-d', 'reservation_snapshot'),
      pendingTransfers: [pt, pt],
      pendingTransferEvidence: c1Evidence('ev-pt-d', 'pending_transfer'),
    });
    assert.equal(report.valid, false);
    assert.ok(report.violations.some((v) => v.code === VanLoadErrorCode.DoubleCountingDetected));
  });

  it('S11. proposed van load exceeding supported order demand is rejected', () => {
    const res = validateOrderDemandCoverage(
      [makeOrderLine({ requestedQty: '10000' })],
      [makeLoadLine({ proposedLoadQty: '15000', eligibleQty: '15000', blockedQty: '0' })],
    );
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, VanLoadErrorCode.DemandExceeded);
  });

  it('S12. [D-01 FIXED] both C1 and C2 reject proposedQty > eligibleQty on ReadyForReview', () => {
    // C1 strictly rejects proposedQty > eligibleQty
    const badTp = makeTransferPlanResponse({
      lines: [
        {
          ...makeTransferPlanResponse().lines[0],
          quantities: {
            requestedQty: '20000',
            proposedQty: '20000',
            eligibleQty: '10000',
            blockedQty: '10000',
            reviewRequiredQty: '0',
          },
        },
      ],
    });
    const c1Res = validateTransferPlanResponse(badTp);
    assert.equal(c1Res.valid, false);
    if (!c1Res.valid) assert.equal(c1Res.code, PlanningErrorCode.QuantitySemanticsViolation);

    // C2 now enforces proposedLoadQty <= eligibleQty and eligibleQty + blockedQty <= requestedQty
    const c2Res = validateVanLoadPlanResponse(
      makeVanPlanResponse({
        proposedLines: [
          makeLoadLine({ proposedLoadQty: '20000', eligibleQty: '10000', blockedQty: '10000' }),
        ],
        orderCoverage: [
          {
            orderId: ORD_1,
            orderLineId: ORD_LINE_1,
            productId: PROD,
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
    assert.equal(c2Res.valid, false);
    if (!c2Res.valid) assert.equal(c2Res.code, VanLoadErrorCode.DemandQuantityMismatch);
  });

  it('S13. incompatible or missing capacity dimensions fail closed', () => {
    const dimBad = evaluateCapacityUtilization(makeCapacitySpec(), [
      makeLoadLine({
        capacityMeasurements: [
          { dimension: 'gross_weight', unitId: asUnitId('unit-l'), unitCode: 'L', unitDimension: UnitDimension.Volume, value: '100', isNormalized: true, measurementSourceRef: null },
        ],
      }),
    ]);
    assert.equal(dimBad.valid, false);
    if (!dimBad.valid) assert.equal(dimBad.code, VanLoadErrorCode.CapacityDimensionMismatch);

    const missingMeas = evaluateCapacityUtilization(makeCapacitySpec(), [
      makeLoadLine({
        capacityMeasurements: [
          { dimension: 'gross_weight', unitId: UNIT_KG, unitCode: 'kg', unitDimension: UnitDimension.Mass, value: null, isNormalized: true, measurementSourceRef: null },
        ],
      }),
    ]);
    assert.equal(missingMeas.valid, true);
    if (missingMeas.valid) assert.equal(missingMeas.value[0].status, 'MISSING_MEASUREMENT');
  });

  it('S14. vehicle identity incorrectly treated as driver or custodian is rejected', () => {
    const res = validateDriverAssignmentReference(
      { ...makeDriver(), driverActorId: VEH_1 as unknown as ActorId },
      TENANT_A,
      VEH_1,
      EVAL_AT,
    );
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, VanLoadErrorCode.VehicleIdentityConfusion);
  });

  it('S15. offline stale plan incorrectly marked verified / non-revalidation is rejected', () => {
    const res = validateOfflinePlanningContext({
      isOfflineProposal: true,
      clientPlanId: asOfflinePlanClientId('cp-1'),
      idempotencyEnforced: false,
      sourceEvidenceRevisions: [],
      originalEvaluatedAt: EVAL_AT,
      clientPlannedAt: '2026-12-21T12:10:00Z',
      clientTimestampTrusted: false,
      freshness: EvidenceCondition.Verified,
      revalidationRequired: false,
      conflictRefs: [],
    });
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, VanLoadErrorCode.OfflineRevalidationRequired);
  });

  it('S16. return status incorrectly treated as physical origin receipt is rejected', () => {
    const dr: DeliveryAndReturnReconciliationRef = {
      deliveryRefId: asDeliveryRefId('del-d-1'),
      tenantId: TENANT_A,
      vehicleRefId: VEH_1,
      orderId: ORD_1,
      orderLineId: ORD_LINE_1,
      position: makeLoadLine().position,
      plannedLoadQty: '20000',
      deliveredQty: '10000',
      undeliveredQty: '10000',
      pendingReturnQty: '0',
      verifiedReturnedQty: '10000',
      deliveryStatus: 'returned_verified',
      deliveryStatusEvidence: vanEvidence('ev-ret-1', 'return_verification_snapshot'),
      returnVerificationEvidenceRef: null,
      closingStockInferredFromOrderStatus: false,
      deliveryStatusProvesPhysicalReturn: false,
    };
    const res = validateDeliveryReturnReconciliation(dr, TENANT_A, VEH_1, EVAL_AT);
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, VanLoadErrorCode.UnverifiedReturnBlocked);
  });

  it('S17. cross-tenant reference inconsistency across C1, A, B, and C2 is rejected', () => {
    const foreignTp = makeTransferPlanResponse({
      context: ctx(TENANT_B),
      sourceWarehouse: { tenantId: TENANT_B, warehouseId: asWarehouseId('wh-b-orig') },
      destinationWarehouse: { tenantId: TENANT_B, warehouseId: asWarehouseId('wh-b-dest') },
    });
    const report = validateVanLoadCrossDomainConsistency({
      plan: makeVanPlanResponse(),
      orderDemandLines: [makeOrderLine({ tenantId: TENANT_B })],
      capacitySpec: makeCapacitySpec(),
      availabilityEvidence: c1Evidence('ev-avail-d', 'batch_projection'),
      reservationEvidence: c1Evidence('ev-res-d', 'reservation_snapshot'),
      pendingTransfers: [],
      pendingTransferEvidence: c1Evidence('ev-pt-d', 'pending_transfer'),
      transferPlans: [foreignTp],
    });
    assert.equal(report.valid, false);
    assert.ok(report.violations.some((v) => v.relation === 'order_demand_and_load' && v.code === VanLoadErrorCode.TenantMismatch));
    assert.ok(report.violations.some((v) => v.relation === 'transfer_and_replenishment_integration' && v.code === VanLoadErrorCode.TenantMismatch));
  });

  it('S18. repeated cross-domain validation is deterministic and never mutates inputs', () => {
    const plan = makeVanPlanResponse();
    const orderLines = [makeOrderLine()];
    const spec = makeCapacitySpec();
    const before = JSON.stringify({ plan, orderLines, spec });

    const r1 = validateVanLoadCrossDomainConsistency({
      plan,
      orderDemandLines: orderLines,
      capacitySpec: spec,
      availabilityEvidence: c1Evidence('ev-avail-d', 'batch_projection'),
      reservationEvidence: c1Evidence('ev-res-d', 'reservation_snapshot'),
      pendingTransfers: [],
      pendingTransferEvidence: c1Evidence('ev-pt-d', 'pending_transfer'),
    });
    const r2 = validateVanLoadCrossDomainConsistency({
      plan,
      orderDemandLines: orderLines,
      capacitySpec: spec,
      availabilityEvidence: c1Evidence('ev-avail-d', 'batch_projection'),
      reservationEvidence: c1Evidence('ev-res-d', 'reservation_snapshot'),
      pendingTransfers: [],
      pendingTransferEvidence: c1Evidence('ev-pt-d', 'pending_transfer'),
    });

    assert.deepEqual(r1, r2);
    assert.equal(JSON.stringify({ plan, orderLines, spec }), before);
    assert.equal(Object.isFrozen(r1), true);
  });

  it('S19. [D-04 FIXED] non-ready C1 ReplenishmentPlan blocks ReadyForReview van load plan', () => {
    const nonReadyRp: ReplenishmentPlanResponseDto = {
      planId: asReplenishmentPlanId('rp-s19'),
      context: ctx(),
      outcome: PlanningOutcome.Blocked,
      destinationWarehouse: WH_DEST,
      position: makeLoadLine().position,
      replenishmentRequired: null,
      destinationStockEvidence: c1Evidence('ev-dst-s19', 'stock_projection'),
      candidateSources: [],
      quantities: { requestedQty: '0', proposedQty: '0', eligibleQty: '0', blockedQty: '0' },
      proposedTransferRefs: [],
      batchExpiryEvidenceRefs: [],
      evidenceSummary: { completeness: EvidenceCondition.Verified, freshness: EvidenceCondition.Verified },
      reasons: [{ code: PlanningErrorCode.StaleEvidence, severity: 'blocking', message: 'Blocked.', evidenceIds: [], policyId: null }],
      requiresHumanReview: true,
      isReservation: false,
      isApprovedAllocation: false,
      isDispatchAuthorized: false,
      isInventoryPosted: false,
      mutatesTransferState: false,
      mutatesCustodyState: false,
    };
    const report = validateVanLoadCrossDomainConsistency({
      plan: makeVanPlanResponse({
        proposedLines: [
          makeLoadLine({
            c1PlanRef: { planKind: 'replenishment', planId: nonReadyRp.planId, outcome: PlanningOutcome.Blocked },
          }),
        ],
      }),
      orderDemandLines: [makeOrderLine()],
      capacitySpec: makeCapacitySpec(),
      availabilityEvidence: c1Evidence('ev-avail-d', 'batch_projection'),
      reservationEvidence: c1Evidence('ev-res-d', 'reservation_snapshot'),
      pendingTransfers: [],
      pendingTransferEvidence: c1Evidence('ev-pt-d', 'pending_transfer'),
      replenishmentPlans: [nonReadyRp],
    });
    assert.equal(report.valid, false);
    assert.ok(
      report.violations.some(
        (v) => v.relation === 'transfer_and_replenishment_integration' && v.code === VanLoadErrorCode.TransferIntegrationMismatch,
      ),
    );
  });

  it('S20. [D-05 FIXED] malformed capacityUtilization element is rejected structurally', () => {
    const res = validateVanLoadPlanResponse(
      makeVanPlanResponse({
        capacityUtilization: [
          {
            dimension: 'gross_weight',
            unitId: UNIT_KG,
            unitCode: 'kg',
            unitDimension: UnitDimension.Mass,
            totalLoadValue: '500001',
            maxLimit: '500000',
            remainingCapacity: '0',
            exceeded: false,
            status: 'WITHIN_LIMIT',
          },
        ],
      }),
    );
    assert.equal(res.valid, false);
    if (!res.valid) assert.equal(res.code, VanLoadErrorCode.CapacityExceeded);

    const validRes = validateVanLoadPlanResponse(makeVanPlanResponse());
    assert.equal(validRes.valid, true);
    if (validRes.valid) {
      assert.equal(Object.isFrozen(validRes.value.capacityUtilization), true);
      assert.equal(Object.isFrozen(validRes.value.capacityUtilization[0]), true);
    }
  });
});
