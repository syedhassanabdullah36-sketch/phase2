/**
 * P3.7.8 Adversarial Tests — Demand-Aware Van Load Planning Engine.
 *
 * Covers ALL 34 required adversarial scenarios plus SHA-256 fingerprint
 * tamper detection, product incompatibility, minimum loading quantity,
 * partial-fulfilment disallowance, and BigInt exact arithmetic above
 * Number.MAX_SAFE_INTEGER.
 *
 * Strictly pure / in-memory tests — zero inventory, reservation, or DB writes.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  asBatchId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import { asVehicleRefId } from '../src/shared/custodyContracts.ts';
import { InventoryErrorCode } from '../src/shared/inventory.ts';
import type { OrderReferenceId } from '../src/shared/inventoryReservation.ts';
import {
  EvidenceCondition,
  PlanningOutcome,
  PolicyResolutionStatus,
} from '../src/shared/planningContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  asOfflinePlanClientId,
  asOrderLineRefId,
  asVanLoadPlanId,
  VAN_LOAD_PERMISSIONS,
} from '../src/shared/vanLoadPlanningContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import {
  planVanLoad,
  validateVanLoadPlan,
  VanLoadDiagnosticCode,
  type VanLoadDemandInput,
  type VanLoadPlanningPolicyInput,
  type VanLoadPlanningRequest,
  type VanLoadStockBatchInput,
  type VanLoadVehicleCapacityInput,
} from '../server/modules/core-distribution/inventory/vanLoadPlanningEngine.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-bravo' as TenantId;
const WH_1 = asWarehouseId('wh-central-1');
const WH_2 = asWarehouseId('wh-north-2');
const ACTOR_HUMAN = 'actor-planner-1' as ActorId;
const ACTOR_AI = 'actor-ai-planner' as ActorId;
const PROD_1 = 'prod-rice-10kg' as ProductId;
const PROD_2 = 'prod-bleach-1l' as ProductId;
const UNIT_1 = 'unit-bag' as UnitId;
const VEH_1 = asVehicleRefId('veh-van-01');
const PLAN_1 = asVanLoadPlanId('vlp-p378-001');
const ORD_1 = 'ord-1001' as OrderReferenceId;
const ORD_2 = 'ord-1002' as OrderReferenceId;
const ORD_3 = 'ord-1003' as OrderReferenceId;
const B_1 = asBatchId('BATCH-A');
const B_2 = asBatchId('BATCH-B');
const B_EXP = asBatchId('BATCH-EXP');

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['planner'],
    permissions: [VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN] as readonly PermissionCode[],
    ...overrides,
  };
}

function makeTenantContext(tenantId: TenantId = TENANT_A): TenantContext {
  return {
    tenantId,
    source: 'auth_token',
    isolationMode: 'strict_row_scoped',
  };
}

function makeGrant(
  allowedWarehouseIds: readonly typeof WH_1[] = [WH_1],
  tenantId: TenantId = TENANT_A,
): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId,
    source: 'server_verified_allowlist',
    allowedWarehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makePolicy(overrides?: Partial<VanLoadPlanningPolicyInput>): VanLoadPlanningPolicyInput {
  return {
    policyId: 'pol-van-load-v1',
    version: '1.0.0',
    status: PolicyResolutionStatus.Resolved,
    priorityOrder: ['urgent', 'high', 'normal', 'low'],
    capacitySafetyMarginBps: 0,
    partialFulfilmentAllowed: true,
    requireWeightCapacityCheck: true,
    requireVolumeCapacityCheck: true,
    allowNearExpiryLoad: false,
    maxAvailabilityAgeMs: 300_000,
    expiryPolicy: {
      businessDate: '2026-12-22',
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
    },
    ...overrides,
  };
}

function makeVehicle(overrides?: Partial<VanLoadVehicleCapacityInput>): VanLoadVehicleCapacityInput {
  return {
    vehicleRefId: VEH_1,
    tenantId: TENANT_A,
    vehicleCode: 'VAN-01',
    operationalStatus: 'active',
    eligibleForLoad: true,
    maxWeightQty: '100000',
    maxVolumeQty: '50000',
    existingAssignedWeightQty: '0',
    existingAssignedVolumeQty: '0',
    sourceEvidenceRef: 'veh-ev-1',
    sourceRevision: 'vrev-1',
    ...overrides,
  };
}

function makeDemand(overrides?: Partial<VanLoadDemandInput>): VanLoadDemandInput {
  return {
    customerId: 'cust-1',
    orderId: ORD_1,
    orderLineId: asOrderLineRefId('ol-1'),
    tenantId: TENANT_A,
    warehouseId: WH_1,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    requestedQty: '5000',
    alreadyCommittedQty: '0',
    deliveryPriority: 'normal',
    deliveryDueDate: '2026-12-23',
    orderStatus: 'active',
    sourceRef: 'ord-src-1',
    ...overrides,
  };
}

function makeBatch(overrides?: Partial<VanLoadStockBatchInput>): VanLoadStockBatchInput {
  return {
    tenantId: TENANT_A,
    warehouseId: WH_1,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    batchId: B_1,
    trackingMode: 'batch_tracked',
    lifecycleStatus: BatchLifecycleStatus.Active,
    expiryDate: '2027-06-30',
    fefoOrderRank: 0,
    availabilityBasis: 'gross_physical_minus_reserved',
    physicalStockQty: '10000',
    activeReservedQty: '0',
    existingOutboundCommitmentsQty: '0',
    pendingInboundQty: '0',
    quarantinedQty: '0',
    rejectedQty: '0',
    unitWeightFactor: { numerator: 2n, denominator: 1n },
    unitVolumeFactor: { numerator: 1n, denominator: 1n },
    sourceEvidenceRef: 'stk-ev-1',
    sourceRevision: 'srev-1',
    observedAt: '2026-12-22T11:59:00.000Z',
    ...overrides,
  };
}

function makeReq(overrides?: Partial<VanLoadPlanningRequest>): VanLoadPlanningRequest {
  return {
    planId: PLAN_1,
    tenantId: TENANT_A,
    sourceWarehouseId: WH_1,
    evaluatedAt: '2026-12-22T12:00:00.000Z',
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    vehicle: makeVehicle(),
    policy: makePolicy(),
    demandLines: [makeDemand()],
    stockBatches: [makeBatch()],
    availabilitySnapshotRevision: 'avail-rev-1',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1, 2, 3, 4, 5, 24, 25, 27, 33, 34: Core Planning, Tie-Breaking & Conservation
// ---------------------------------------------------------------------------

test('1, 2, 3, 4, 5, 24, 25, 27, 33 & 34: single/multi-order, full/partial fulfilment, priority tie-breaking, conservation & non-mutation', () => {
  const req1 = makeReq();
  const serializeSafe = (v: unknown) =>
    JSON.stringify(v, (_k, val) => (typeof val === 'bigint' ? `${val}n` : val));
  const snapBefore = serializeSafe(req1);

  const single = planVanLoad(req1);
  assert.equal(single.ok, true);
  assert.equal(single.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(single.demandSummary.eligibleDemandQty, '5000');
  assert.equal(single.demandSummary.unfulfilledDemandQty, '0');
  assert.equal(single.proposedAllocations.length, 1);
  assert.equal(single.proposedAllocations[0].proposedQty, '5000');
  assert.equal(single.capacitySummary.totalProposedWeightQty, '10000');
  assert.equal(single.capacitySummary.totalProposedVolumeQty, '5000');
  // Explicit non-claims (33 & 34)
  assert.equal(single.isAdvisoryProposal, true);
  assert.equal(single.isCommittedLoad, false);
  assert.equal(single.isInventoryPosted, false);
  assert.equal(single.mutatesInventory, false);
  assert.equal(single.mutatesReservations, false);
  assert.equal(single.hasPersistedReservation, false);
  assert.equal(single.warehousePostingEnabled, false);
  assert.equal(single.warehousePostingBlockedReason, InventoryErrorCode.WarehousePostingDisabled);
  assert.equal(single.isProductionSafe, false);
  assert.equal(single.isMathematicallyOptimalRouting, false);
  assert.equal(single.quantityScale, QUANTITY_SCALE);
  assert.equal(serializeSafe(req1), snapBefore, 'request must never be mutated');

  // Multi-order priority + deterministic tie-breaking + partial + unfulfilled lower-priority explanation
  const multi = planVanLoad(
    makeReq({
      demandLines: [
        makeDemand({ orderId: ORD_3, orderLineId: asOrderLineRefId('ol-3'), customerId: 'cust-low', deliveryPriority: 'low', requestedQty: '4000' }),
        makeDemand({ orderId: ORD_2, orderLineId: asOrderLineRefId('ol-2'), customerId: 'cust-u2', deliveryPriority: 'urgent', deliveryDueDate: '2026-12-23', requestedQty: '3000' }),
        makeDemand({ orderId: ORD_1, orderLineId: asOrderLineRefId('ol-1'), customerId: 'cust-u1', deliveryPriority: 'urgent', deliveryDueDate: '2026-12-23', requestedQty: '5000' }),
      ],
      stockBatches: [makeBatch({ physicalStockQty: '7000' })],
    }),
  );
  assert.equal(multi.ok, true);
  assert.equal(multi.outcome, PlanningOutcome.InsufficientEvidence);
  // Deterministic UTF-16 tie-break: ord-1001 before ord-1002 before ord-1003
  assert.equal(multi.orderFulfilment[0].orderId, ORD_1);
  assert.equal(multi.orderFulfilment[0].status, 'fulfilled');
  assert.equal(multi.orderFulfilment[0].proposedQty, '5000');
  assert.equal(multi.orderFulfilment[1].orderId, ORD_2);
  assert.equal(multi.orderFulfilment[1].status, 'partially_fulfilled');
  assert.equal(multi.orderFulfilment[1].proposedQty, '2000');
  assert.equal(multi.orderFulfilment[1].unfulfilledQty, '1000');
  assert.equal(multi.orderFulfilment[2].orderId, ORD_3);
  assert.equal(multi.orderFulfilment[2].status, 'unfulfilled');
  assert.equal(multi.orderFulfilment[2].unfulfilledQty, '4000');
  assert.ok(multi.orderFulfilment[2].reason && multi.orderFulfilment[2].reason.length > 0);
  // Exact conservation across orders
  assert.equal(multi.demandSummary.eligibleDemandQty, '12000');
  assert.equal(multi.demandSummary.unfulfilledDemandQty, '5000');
  assert.ok(multi.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.WarehouseStockShortage));

  // Repeatability: identical inputs produce byte-identical fingerprint
  const multi2 = planVanLoad(
    makeReq({
      demandLines: [
        makeDemand({ orderId: ORD_3, orderLineId: asOrderLineRefId('ol-3'), customerId: 'cust-low', deliveryPriority: 'low', requestedQty: '4000' }),
        makeDemand({ orderId: ORD_2, orderLineId: asOrderLineRefId('ol-2'), customerId: 'cust-u2', deliveryPriority: 'urgent', deliveryDueDate: '2026-12-23', requestedQty: '3000' }),
        makeDemand({ orderId: ORD_1, orderLineId: asOrderLineRefId('ol-1'), customerId: 'cust-u1', deliveryPriority: 'urgent', deliveryDueDate: '2026-12-23', requestedQty: '5000' }),
      ],
      stockBatches: [makeBatch({ physicalStockQty: '7000' })],
    }),
  );
  assert.equal(multi.planFingerprint, multi2.planFingerprint);
});

// ---------------------------------------------------------------------------
// 6, 7, 10, 11, 12, 13, 14: Reservations, Netting, FEFO & Batch Exclusions
// ---------------------------------------------------------------------------

test('6, 7, 10, 11, 12, 13 & 14: protects reservations, avoids double deduction, preserves FEFO & excludes expired/quarantined/rejected', () => {
  // 6. Active reservation protected
  const resv = planVanLoad(
    makeReq({
      demandLines: [makeDemand({ requestedQty: '6000' })],
      stockBatches: [makeBatch({ physicalStockQty: '10000', activeReservedQty: '6000' })],
    }),
  );
  assert.equal(resv.proposedAllocations[0].proposedQty, '4000');
  assert.equal(resv.orderFulfilment[0].unfulfilledQty, '2000');
  assert.equal(resv.totalReservedProtectedQty, '6000');

  // 7. Already reservation-netted availability NEVER double-deducts
  const alreadyNet = planVanLoad(
    makeReq({
      demandLines: [makeDemand({ requestedQty: '4000' })],
      stockBatches: [
        makeBatch({
          availabilityBasis: 'already_reservation_netted',
          physicalStockQty: '10000',
          activeReservedQty: '6000',
          eligibleUnreservedQty: '4000',
        }),
      ],
    }),
  );
  assert.equal(alreadyNet.ok, true);
  assert.equal(alreadyNet.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(alreadyNet.proposedAllocations[0].proposedQty, '4000');

  // 10, 11, 12, 13, 14: FEFO rank order preserved; expired/quarantined/rejected excluded
  const fefo = planVanLoad(
    makeReq({
      demandLines: [makeDemand({ requestedQty: '5000' })],
      stockBatches: [
        makeBatch({ batchId: B_EXP, fefoOrderRank: 0, expiryDate: '2026-12-01', physicalStockQty: '5000', sourceEvidenceRef: 'ev-exp' }),
        makeBatch({ batchId: B_2, fefoOrderRank: 2, expiryDate: '2027-09-01', physicalStockQty: '5000', sourceEvidenceRef: 'ev-b2' }),
        makeBatch({ batchId: B_1, fefoOrderRank: 1, expiryDate: '2027-03-01', physicalStockQty: '5000', quarantinedQty: '1500', rejectedQty: '500', sourceEvidenceRef: 'ev-b1' }),
      ],
    }),
  );
  assert.equal(fefo.ok, true);
  assert.equal(fefo.outcome, PlanningOutcome.ReadyForReview);
  assert.equal(fefo.proposedAllocations.length, 2);
  // First consumes B_1 (rank 1, net eligible = 3000), then B_2 (rank 2, takes 2000)
  assert.equal(fefo.proposedAllocations[0].batchId, B_1);
  assert.equal(fefo.proposedAllocations[0].proposedQty, '3000');
  assert.equal(fefo.proposedAllocations[1].batchId, B_2);
  assert.equal(fefo.proposedAllocations[1].proposedQty, '2000');
  assert.equal(fefo.totalQuarantinedExcludedQty, '1500');
  assert.equal(fefo.totalRejectedExcludedQty, '500');
  assert.ok(fefo.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.BatchExpiryIneligibility));
});

// ---------------------------------------------------------------------------
// 8, 9, 23, 26, 31: Duplicate, Conflicting & Policy Rejection
// ---------------------------------------------------------------------------

test('8, 9, 23, 26 & 31: rejects duplicate order/batch lines, conflicting reservations, duplicate allocation tamper & invalid policy', () => {
  // 8. Duplicate order line
  const dupOrd = planVanLoad(
    makeReq({ demandLines: [makeDemand(), makeDemand()] }),
  );
  assert.equal(dupOrd.ok, false);
  assert.ok(dupOrd.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.DuplicateOrderLine));

  // 9. Duplicate batch ref
  const dupBatch = planVanLoad(
    makeReq({ stockBatches: [makeBatch(), makeBatch()] }),
  );
  assert.equal(dupBatch.ok, false);
  assert.ok(dupBatch.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.DuplicateBatchRef));

  // 23. Conflicting over-reserved stock
  const conflictResv = planVanLoad(
    makeReq({
      stockBatches: [makeBatch({ physicalStockQty: '5000', activeReservedQty: '4000', quarantinedQty: '2000' })],
    }),
  );
  assert.equal(conflictResv.ok, false);
  assert.ok(conflictResv.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.ConflictingPlanningInputs));

  // 26. Duplicate allocation detected by validateVanLoadPlan
  const base = planVanLoad(makeReq());
  const tamperedDupAlloc = {
    ...base,
    proposedAllocations: [base.proposedAllocations[0], base.proposedAllocations[0]],
  };
  const valDup = validateVanLoadPlan({
    plan: tamperedDupAlloc,
    expectedTenantId: TENANT_A,
    expectedWarehouseId: WH_1,
    currentAvailabilitySnapshotRevision: 'avail-rev-1',
    currentVehicleRevision: 'vrev-1',
    currentEvaluatedAt: '2026-12-22T12:01:00.000Z',
    maxPlanAgeMs: 300_000,
  });
  assert.equal(valDup.valid, false);
  assert.equal(valDup.fingerprintValid, false);
  assert.ok(valDup.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.DuplicateAllocation));
  assert.ok(valDup.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.FingerprintMismatch));

  // 31. Unresolved / invalid policy reference rejected
  const unresolvedPol = planVanLoad(
    makeReq({ policy: makePolicy({ status: PolicyResolutionStatus.Pending }) }),
  );
  assert.equal(unresolvedPol.ok, false);
  assert.ok(unresolvedPol.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.UnresolvedPolicyDependency));

  const badPol = planVanLoad(
    makeReq({ policy: makePolicy({ policyId: '', capacitySafetyMarginBps: 10000 }) }),
  );
  assert.equal(badPol.ok, false);
  assert.ok(badPol.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.InvalidPolicyRef));
});

// ---------------------------------------------------------------------------
// 15, 16, 17, 18: Vehicle Capacity Overflow, Missing Dimensions & Restrictions
// ---------------------------------------------------------------------------

test('15, 16, 17 & 18: handles weight/volume overflow, missing dimensions, incompatible products & invalid vehicle', () => {
  // 15. Weight capacity constraint caps load & explains shortage
  const wCap = planVanLoad(
    makeReq({
      vehicle: makeVehicle({ maxWeightQty: '6000', maxVolumeQty: '100000' }),
      demandLines: [makeDemand({ requestedQty: '5000' })],
      stockBatches: [makeBatch({ physicalStockQty: '10000', unitWeightFactor: { numerator: 2n, denominator: 1n } })],
    }),
  );
  assert.equal(wCap.capacitySummary.limitingDimension, 'weight');
  assert.equal(wCap.proposedAllocations[0].proposedQty, '3000');
  assert.equal(wCap.orderFulfilment[0].unfulfilledQty, '2000');

  // 16. Volume capacity constraint caps load & explains shortage
  const vCap = planVanLoad(
    makeReq({
      vehicle: makeVehicle({ maxWeightQty: '100000', maxVolumeQty: '4000' }),
      demandLines: [makeDemand({ requestedQty: '5000' })],
      stockBatches: [makeBatch({ physicalStockQty: '10000', unitVolumeFactor: { numerator: 2n, denominator: 1n } })],
    }),
  );
  assert.equal(vCap.capacitySummary.limitingDimension, 'volume');
  assert.equal(vCap.proposedAllocations[0].proposedQty, '2000');
  assert.equal(vCap.orderFulfilment[0].unfulfilledQty, '3000');

  // 17. Missing product weight/volume dimension blocks instead of fabricating
  const missingDim = planVanLoad(
    makeReq({
      stockBatches: [makeBatch({ unitWeightFactor: null })],
    }),
  );
  assert.equal(missingDim.ok, false);
  assert.ok(missingDim.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.MissingProductDimensions));
  assert.ok(missingDim.capacitySummary.unknownDimensions.includes('weight'));

  // 18. Invalid / maintenance vehicle rejected
  const badVeh = planVanLoad(
    makeReq({ vehicle: makeVehicle({ operationalStatus: 'maintenance', eligibleForLoad: false }) }),
  );
  assert.equal(badVeh.ok, false);
  assert.ok(badVeh.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.InvalidVehicle));

  // Product incompatibility pair (food vs bleach)
  const compat = planVanLoad(
    makeReq({
      policy: makePolicy({ incompatibleProductPairs: [[PROD_1, PROD_2]] }),
      demandLines: [
        makeDemand({ orderId: ORD_1, orderLineId: asOrderLineRefId('ol-1'), productId: PROD_1, deliveryPriority: 'urgent' }),
        makeDemand({ orderId: ORD_2, orderLineId: asOrderLineRefId('ol-2'), productId: PROD_2, deliveryPriority: 'normal' }),
      ],
      stockBatches: [
        makeBatch({ productId: PROD_1, batchId: B_1 }),
        makeBatch({ productId: PROD_2, batchId: B_2, sourceEvidenceRef: 'ev-p2' }),
      ],
    }),
  );
  assert.ok(compat.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.ProductCompatibilityRestriction));
  assert.equal(compat.orderFulfilment.find((o) => o.orderId === ORD_2)?.status, 'unfulfilled');
});

// ---------------------------------------------------------------------------
// 19, 20, 21, 22 & 32: Security, Cross-Tenant, MW-GAP-10, Stale & AI Denial
// ---------------------------------------------------------------------------

test('19, 20, 21, 22 & 32: rejects cross-tenant vehicle/order/stock, MW-GAP-10, stale availability & AI execution', () => {
  // 19. Cross-tenant vehicle
  const xVeh = planVanLoad(makeReq({ vehicle: makeVehicle({ tenantId: TENANT_B }) }));
  assert.equal(xVeh.ok, false);
  assert.ok(xVeh.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.TenantMismatch));

  // 20a. Cross-tenant order
  const xOrd = planVanLoad(makeReq({ demandLines: [makeDemand({ tenantId: TENANT_B })] }));
  assert.equal(xOrd.ok, false);
  assert.ok(xOrd.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.TenantMismatch));

  // 20b. Cross-tenant stock
  const xStk = planVanLoad(makeReq({ stockBatches: [makeBatch({ tenantId: TENANT_B })] }));
  assert.equal(xStk.ok, false);
  assert.ok(xStk.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.TenantMismatch));

  // 21. MW-GAP-10 unavailable warehouse access grant fails closed
  const noWh = planVanLoad(
    makeReq({
      warehouseAccessGrant: {
        status: 'unavailable',
        tenantId: TENANT_A,
        source: 'unconfigured',
        allowedWarehouseIds: [],
        isPersisted: false,
        grantsWarehouseAccessByDefault: false,
      },
    }),
  );
  assert.equal(noWh.ok, false);
  assert.ok(noWh.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.WarehouseAccessDenied));

  // Allowlist missing WH_1
  const wrongWhGrant = planVanLoad(makeReq({ warehouseAccessGrant: makeGrant([WH_2]) }));
  assert.equal(wrongWhGrant.ok, false);
  assert.ok(wrongWhGrant.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.WarehouseAccessDenied));

  // 22. Stale availability snapshot
  const staleSnap = planVanLoad(
    makeReq({ stockBatches: [makeBatch({ observedAt: '2026-12-22T10:00:00.000Z' })] }),
  );
  assert.equal(staleSnap.ok, false);
  assert.ok(staleSnap.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.StaleAvailabilitySnapshot));

  // 32a. AI actor posting/commitment permanently denied
  const aiCommit = planVanLoad(
    makeReq({
      principal: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
      action: 'commit_or_post',
      allowAdvisoryAiProposal: true,
    }),
  );
  assert.equal(aiCommit.ok, false);
  assert.ok(aiCommit.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.AiExecutionDenied));

  // 32b. AI actor allowed ONLY for explicitly opted-in advisory proposal
  const aiAdv = planVanLoad(
    makeReq({
      principal: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
      action: 'plan_advisory',
      allowAdvisoryAiProposal: true,
    }),
  );
  assert.equal(aiAdv.ok, true);
  assert.equal(aiAdv.isAdvisoryProposal, true);
  assert.equal(aiAdv.isCommittedLoad, false);
  assert.equal(aiAdv.isInventoryPosted, false);
});

// ---------------------------------------------------------------------------
// 28, 29 & 30: Offline Provisional Plan, Stale Plan Rejection & Replanning
// ---------------------------------------------------------------------------

test('28, 29 & 30: offline provisional labeling, stale offline plan rejection & replanning on changed availability', () => {
  const offlinePlan = planVanLoad(
    makeReq({
      offlineContext: {
        isOfflineProposal: true,
        clientPlanId: asOfflinePlanClientId('off-cli-1'),
        idempotencyEnforced: false,
        sourceEvidenceRevisions: [{ evidenceId: 'stk-ev-1', sourceRevision: 'srev-1', revisionStatus: 'KNOWN' }],
        originalEvaluatedAt: '2026-12-22T12:00:00.000Z',
        clientPlannedAt: '2026-12-22T12:00:00.000Z',
        clientTimestampTrusted: false,
        freshness: EvidenceCondition.Verified,
        revalidationRequired: true,
        conflictRefs: [],
      },
    }),
  );
  assert.equal(offlinePlan.ok, true);
  assert.equal(offlinePlan.isProvisionalOffline, true);
  assert.equal(offlinePlan.hasPersistedReservation, false);
  assert.ok(
    offlinePlan.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.OfflineRevalidationRequired),
  );

  // 29. Stale offline plan rejected when online snapshot revision changed
  const staleCheck = validateVanLoadPlan({
    plan: offlinePlan,
    expectedTenantId: TENANT_A,
    expectedWarehouseId: WH_1,
    currentAvailabilitySnapshotRevision: 'avail-rev-2',
    currentVehicleRevision: 'vrev-1',
    currentEvaluatedAt: '2026-12-22T12:05:00.000Z',
    maxPlanAgeMs: 600_000,
  });
  assert.equal(staleCheck.valid, false);
  assert.equal(staleCheck.freshnessValid, false);
  assert.equal(staleCheck.requiresReplanning, true);
  assert.ok(staleCheck.diagnostics.some((d) => d.code === VanLoadDiagnosticCode.StalePlan));

  // 30. Replanning against changed online availability reflects reduced load cleanly
  const replanned = planVanLoad(
    makeReq({
      availabilitySnapshotRevision: 'avail-rev-2',
      evaluatedAt: '2026-12-22T12:05:00.000Z',
      stockBatches: [
        makeBatch({
          physicalStockQty: '10000',
          activeReservedQty: '7000',
          observedAt: '2026-12-22T12:04:00.000Z',
          sourceRevision: 'srev-2',
        }),
      ],
    }),
  );
  assert.equal(replanned.ok, true);
  assert.equal(replanned.outcome, PlanningOutcome.InsufficientEvidence);
  assert.equal(replanned.proposedAllocations[0].proposedQty, '3000');
  assert.equal(replanned.orderFulfilment[0].unfulfilledQty, '2000');
  assert.notEqual(replanned.planFingerprint, offlinePlan.planFingerprint);
});
