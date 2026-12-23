/**
 * P3.7.9 — Adversarial Tests for Vehicle Stock, Returns & Offline Handover Management.
 * Covers all 48 required scenarios plus BigInt > MAX_SAFE_INTEGER conservation,
 * deterministic repeatability, non-mutation, and MW-GAP-10 fail-closed checks.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  asBatchId,
  ExpiryBoundaryPolicy,
} from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import { asCustodyAssignmentId } from '../src/shared/custodyAssignmentContracts.ts';
import {
  asVehicleRefId,
  CustodyStage,
  type AssignedDriverCustodian,
  type VehicleCustodyReference,
} from '../src/shared/custodyContracts.ts';
import { InventoryErrorCode } from '../src/shared/inventory.ts';
import { asOrderReferenceId } from '../src/shared/inventoryReservation.ts';
import {
  asLocationId,
  LocationType,
  type VehicleLocationNode,
} from '../src/shared/locationContracts.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asCustodianRefId } from '../src/shared/transferContracts.ts';
import {
  asDeliveryRefId,
  asOfflinePlanClientId,
  asOrderLineRefId,
  asVanLoadPlanId,
  VAN_LOAD_PERMISSIONS,
  type OfflinePlanningContext,
} from '../src/shared/vanLoadPlanningContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import {
  evaluateCustomerReturns,
  evaluateDeliveryOutcomes,
  evaluateQuarantineReleaseProposal,
  evaluateVehicleCustodyTransition,
  evaluateVehicleUnloadReturn,
  evaluateWarehouseToVehicleHandover,
  reconcileVehicleStockLifecycle,
  revalidateOfflineVehicleOperation,
  validateVehicleStockIdentities,
  VehicleStockDiagnosticCode,
  type CustomerReturnInput,
  type DeliveryOutcomeInput,
  type HandoverLineInput,
  type VehicleStockIdentityInput,
  type VehicleUnloadLineInput,
} from '../server/modules/core-distribution/inventory/vehicleStockReturnsOffline.ts';

// ---------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const WH_1 = asWarehouseId('wh-001');
const WH_2 = asWarehouseId('wh-002');
const VEH_1 = asVehicleRefId('veh-001');
const VEH_2 = asVehicleRefId('veh-002');
const PROD_A = asProductId('prod-a');
const PROD_B = asProductId('prod-b');
const BATCH_1 = asBatchId('batch-001');
const BATCH_2 = asBatchId('batch-002');
const ORD_1 = asOrderReferenceId('ord-1001');
const OL_1 = asOrderLineRefId('ol-1');
const DEL_1 = asDeliveryRefId('del-101');
const DEL_2 = asDeliveryRefId('del-102');
const PLAN_1 = asVanLoadPlanId('vlp-001');
const DRIVER_CUST_ID = asCustodianRefId('cust-drv-1');
const DRIVER_CUST_ID_2 = asCustodianRefId('cust-drv-2');

const PRINCIPAL_HUMAN: AuthPrincipal = {
  actorId: 'actor-ops-1' as ActorId,
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['ops_manager'],
  permissions: [VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN, VAN_LOAD_PERMISSIONS.READ_VAN_LOAD_PLAN],
};

const PRINCIPAL_AI: AuthPrincipal = {
  actorId: 'actor-ai-1' as ActorId,
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT_A,
  roleIds: ['ai_planner'],
  permissions: [VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN, VAN_LOAD_PERMISSIONS.READ_VAN_LOAD_PLAN],
};

const TENANT_CTX_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
};

const GRANT_WH1: WarehouseAccessGrant = {
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

const GRANT_WH1_WH2: WarehouseAccessGrant = {
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1, WH_2],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

const GRANT_UNAVAILABLE: WarehouseAccessGrant = {
  status: 'unavailable',
  tenantId: TENANT_A,
  source: 'unconfigured',
  allowedWarehouseIds: [],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

function makeVehicleRef(overrides: Partial<VehicleCustodyReference> = {}): VehicleCustodyReference {
  return {
    tenantId: TENANT_A,
    vehicleRefId: VEH_1,
    vehicleCode: 'VAN-01',
    ...overrides,
  };
}

function makeVehicleNode(overrides: Partial<VehicleLocationNode> = {}): VehicleLocationNode {
  return {
    locationId: asLocationId('loc-veh-001'),
    locationType: LocationType.Vehicle,
    tenantId: TENANT_A,
    parentLocationId: null,
    vehicleRefId: VEH_1,
    vehicleCode: 'VAN-01',
    isPersisted: false,
    isWarehouseRegistryRecord: false,
    grantsAccess: false,
    establishesCustody: false,
    establishesStockAvailability: false,
    ...overrides,
  };
}

function makeDriver(overrides: Partial<AssignedDriverCustodian> = {}): AssignedDriverCustodian {
  return {
    kind: 'assigned_driver',
    tenantId: TENANT_A,
    custodianRefId: DRIVER_CUST_ID,
    actorId: 'driver-1' as ActorId,
    displayName: 'Driver One',
    driverAssignmentRef: 'drv-assign-1',
    ...overrides,
  };
}

function makeIdentity(overrides: Partial<VehicleStockIdentityInput> = {}): VehicleStockIdentityInput {
  return {
    identityId: 'vsi-1',
    tenantId: TENANT_A,
    vehicleLocation: makeVehicleNode(),
    vehicleRef: makeVehicleRef(),
    vehicleOperationalStatus: 'active',
    sourceWarehouseId: WH_1,
    driverCustodian: makeDriver(),
    driverAuthorizedForVehicle: true,
    handoverRefId: 'ho-001',
    productId: PROD_A,
    batchId: BATCH_1,
    batchProductId: PROD_A,
    quantity: '5000',
    custodyAssignmentId: asCustodyAssignmentId('ca-001'),
    operationalStatus: 'active_custody',
    evidenceRef: 'ev-ho-001',
    snapshotRevision: 'snap-1',
    expectedCurrentSnapshotRevision: 'snap-1',
    isActiveSession: true,
    ...overrides,
  };
}

function makeHandoverLine(overrides: Partial<HandoverLineInput> = {}): HandoverLineInput {
  return {
    lineId: 'hl-1',
    productId: PROD_A,
    batchId: BATCH_1,
    expectedBatchProductId: PROD_A,
    proposedQty: '4000',
    availableBasis: 'gross_physical_minus_reserved',
    physicalOrNetAvailableQty: '10000',
    activeReservedQty: '3000',
    expiryDate: '2027-06-30',
    batchDisposition: 'eligible',
    sourceEvidenceRef: 'ev-stk-1',
    stockSnapshotRevision: 'snap-1',
    ...overrides,
  };
}

function makeDeliveryOutcome(overrides: Partial<DeliveryOutcomeInput> = {}): DeliveryOutcomeInput {
  return {
    deliveryRefId: DEL_1,
    tenantId: TENANT_A,
    customerTenantId: TENANT_A,
    customerId: 'cust-1',
    orderId: ORD_1,
    orderLineId: OL_1,
    loadPlanRefId: PLAN_1,
    vehicleRefId: VEH_1,
    productId: PROD_A,
    batchId: BATCH_1,
    plannedQty: '4000',
    confirmedDeliveredQty: '2500',
    outcomeKind: 'confirmed_partial',
    exceptionRef: null,
    evidenceRef: 'ev-del-1',
    ...overrides,
  };
}

function makeCustomerReturn(overrides: Partial<CustomerReturnInput> = {}): CustomerReturnInput {
  return {
    returnId: 'ret-1',
    tenantId: TENANT_A,
    customerTenantId: TENANT_A,
    originalDeliveryRefId: DEL_1,
    originalOrderId: ORD_1,
    vehicleRefId: VEH_1,
    deliveredProductId: PROD_A,
    deliveredBatchId: BATCH_1,
    deliveredQtyEvidence: '2500',
    returnedProductId: PROD_A,
    returnedBatchId: BATCH_1,
    returnedQty: '500',
    returnReason: 'Customer over-order',
    condition: 'unopened_saleable',
    expiryDate: '2027-06-30',
    businessDate: '2026-12-22',
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    inspectionOutcome: 'inspected_ok',
    evidenceRef: 'ev-ret-1',
    ...overrides,
  };
}

function makeUnloadLine(overrides: Partial<VehicleUnloadLineInput> = {}): VehicleUnloadLineInput {
  return {
    lineId: 'ul-1',
    productId: PROD_A,
    expectedBatchId: BATCH_1,
    observedBatchId: BATCH_1,
    expectedRemainingQty: '1500',
    physicallyReturnedGoodQty: '1500',
    physicallyReturnedDamagedQty: '0',
    physicallyReturnedQuarantinedQty: '0',
    physicallyReturnedRejectedQty: '0',
    unresolvedCustomerReturnQty: '0',
    inspectionEvidenceRef: 'ev-insp-1',
    ...overrides,
  };
}

function makeOfflineCtx(overrides: Partial<OfflinePlanningContext> = {}): OfflinePlanningContext {
  return {
    isOfflineProposal: true,
    clientPlanId: asOfflinePlanClientId('off-op-1'),
    idempotencyEnforced: false,
    sourceEvidenceRevisions: [{ evidenceId: 'stk-1', sourceRevision: 'snap-1', revisionStatus: 'KNOWN' }],
    originalEvaluatedAt: '2026-12-22T09:00:00.000Z',
    clientPlannedAt: '2026-12-22T09:00:00.000Z',
    clientTimestampTrusted: false,
    freshness: EvidenceCondition.Verified,
    revalidationRequired: true,
    conflictRefs: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Scenarios 1–7: Identity & Custody Lifecycle
// ---------------------------------------------------------------------------

test('1–7: vehicle identity validation, cross-tenant rejections, unauthorized driver, duplicate active session, invalid transition & stale custody', () => {
  // 1. Valid vehicle identity + non-mutation / non-claims
  const rec = makeIdentity();
  const snap = JSON.stringify(rec);
  const okRes = validateVehicleStockIdentities({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    records: [rec],
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.validatedIdentityKeys.length, 1);
  assert.equal(okRes.isIndependentVehicleLedger, false);
  assert.equal(okRes.createsPhysicalVehicleStock, false);
  assert.equal(okRes.warehousePostingEnabled, false);
  assert.equal(okRes.warehousePostingBlockedReason, InventoryErrorCode.WarehousePostingDisabled);
  assert.equal(okRes.quantityScale, QUANTITY_SCALE);
  assert.equal(JSON.stringify(rec), snap);

  // 2. Cross-tenant vehicle rejection
  const crossVeh = validateVehicleStockIdentities({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    records: [makeIdentity({ vehicleRef: makeVehicleRef({ tenantId: TENANT_B }), vehicleLocation: makeVehicleNode({ tenantId: TENANT_B }) })],
  });
  assert.equal(crossVeh.ok, false);
  assert.ok(crossVeh.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.TenantMismatch));

  // 3. Cross-tenant driver rejection
  const crossDrv = validateVehicleStockIdentities({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    records: [makeIdentity({ driverCustodian: makeDriver({ tenantId: TENANT_B }) })],
  });
  assert.equal(crossDrv.ok, false);
  assert.ok(crossDrv.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.TenantMismatch));

  // 4. Unauthorized driver assignment
  const unauthDrv = validateVehicleStockIdentities({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    records: [makeIdentity({ driverAuthorizedForVehicle: false })],
  });
  assert.equal(unauthDrv.ok, false);
  assert.ok(unauthDrv.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DriverCustodyMismatch));

  // 5. Duplicate active custody assignment on same vehicle
  const dupActive = validateVehicleStockIdentities({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    existingActiveSessionsByVehicle: { [VEH_1]: 'ho-prior' },
    records: [makeIdentity({ handoverRefId: 'ho-conflict' })],
  });
  assert.equal(dupActive.ok, false);
  assert.ok(dupActive.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DuplicateActiveCustody));

  // 6. Invalid custody transition (prepared -> closed) & valid transition preserving history
  const badTrans = evaluateVehicleCustodyTransition({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    handoverRefId: 'ho-001',
    currentStatus: 'prepared',
    targetStatus: 'closed',
    currentCustodian: makeDriver(),
    nextCustodian: makeDriver(),
    driverReassignmentAuthorized: false,
    sourceWarehouseId: WH_1,
    destinationWarehouseId: WH_1,
    vehicleRef: makeVehicleRef(),
    hasConflictingActiveAssignment: false,
    closureEvidenceRef: 'ev-close',
    cancellationPolicyPermitted: false,
    priorHistory: [],
    evidenceRef: 'ev-1',
    occurredAt: '2026-12-22T10:05:00.000Z',
  });
  assert.equal(badTrans.ok, false);
  assert.ok(badTrans.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.InvalidCustodyTransition));

  const goodTrans = evaluateVehicleCustodyTransition({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    handoverRefId: 'ho-001',
    currentStatus: 'prepared',
    targetStatus: 'assigned',
    currentCustodian: makeDriver(),
    nextCustodian: makeDriver({ custodianRefId: DRIVER_CUST_ID_2 }),
    driverReassignmentAuthorized: true,
    sourceWarehouseId: WH_1,
    destinationWarehouseId: null,
    vehicleRef: makeVehicleRef(),
    hasConflictingActiveAssignment: false,
    closureEvidenceRef: null,
    cancellationPolicyPermitted: false,
    priorHistory: [],
    evidenceRef: 'ev-assign-1',
    occurredAt: '2026-12-22T10:05:00.000Z',
  });
  assert.equal(goodTrans.ok, true);
  assert.equal(goodTrans.mappedCustodyStage, CustodyStage.ManifestFinalized);
  assert.equal(goodTrans.nextHistory.length, 1);

  // 7. Stale custody reference rejection
  const staleCust = validateVehicleStockIdentities({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    records: [makeIdentity({ snapshotRevision: 'snap-old', expectedCurrentSnapshotRevision: 'snap-new' })],
  });
  assert.equal(staleCust.ok, false);
  assert.ok(staleCust.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.StaleCustodyReference));
});

// ---------------------------------------------------------------------------
// Scenarios 8–16: Warehouse-to-Vehicle Handover
// ---------------------------------------------------------------------------

test('8–16: valid handover, duplicate, warehouse/vehicle/driver mismatch, stale availability, reservation protection, batch mismatch & overrun', () => {
  const baseReq = {
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    handoverRefId: 'ho-101',
    linkedPlanOrTransferId: PLAN_1,
    expectedSourceWarehouseId: WH_1,
    actualSourceWarehouseId: WH_1,
    expectedVehicleRefId: VEH_1,
    vehicleRef: makeVehicleRef(),
    vehicleOperationalStatus: 'active' as const,
    expectedDriverCustodianId: DRIVER_CUST_ID as string,
    driverCustodian: makeDriver(),
    driverAuthorizedForVehicle: true,
    currentAvailabilitySnapshotRevision: 'snap-1',
    businessDate: '2026-12-22',
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    handoverInspectionEvidenceRef: 'ev-ho-insp-1',
    driverAcknowledgementRef: 'ev-drv-ack-1',
    existingHandoverRefIds: [] as readonly string[],
    lines: [makeHandoverLine()],
  };

  // 8. Valid handover proposal
  const okHo = evaluateWarehouseToVehicleHandover(baseReq);
  assert.equal(okHo.ok, true);
  assert.equal(okHo.lifecycleOutcome, 'acknowledged_advisory_proposal');
  assert.equal(okHo.totalProposedQty, '4000');
  assert.equal(okHo.totalReservedProtectedQty, '3000');
  assert.equal(okHo.isInventoryPosted, false);

  // 9. Duplicate handover
  const dupHo = evaluateWarehouseToVehicleHandover({ ...baseReq, existingHandoverRefIds: ['ho-101'] });
  assert.equal(dupHo.ok, false);
  assert.ok(dupHo.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DuplicateHandover));

  // 10. Warehouse mismatch
  const whMismatch = evaluateWarehouseToVehicleHandover({
    ...baseReq,
    warehouseAccessGrant: GRANT_WH1_WH2,
    actualSourceWarehouseId: WH_2,
  });
  assert.equal(whMismatch.ok, false);
  assert.ok(whMismatch.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.WrongWarehouse));

  // 11. Vehicle mismatch
  const vehMismatch = evaluateWarehouseToVehicleHandover({
    ...baseReq,
    vehicleRef: makeVehicleRef({ vehicleRefId: VEH_2 }),
  });
  assert.equal(vehMismatch.ok, false);
  assert.ok(vehMismatch.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.UnauthorizedVehicle));

  // 12. Driver mismatch
  const drvMismatch = evaluateWarehouseToVehicleHandover({
    ...baseReq,
    driverCustodian: makeDriver({ custodianRefId: DRIVER_CUST_ID_2 }),
  });
  assert.equal(drvMismatch.ok, false);
  assert.ok(drvMismatch.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DriverCustodyMismatch));

  // 13. Stale availability
  const staleAvail = evaluateWarehouseToVehicleHandover({
    ...baseReq,
    lines: [makeHandoverLine({ stockSnapshotRevision: 'snap-old' })],
  });
  assert.equal(staleAvail.ok, false);
  assert.ok(staleAvail.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.StaleAvailabilitySnapshot));

  // 14. Reservation-protected stock (physical=10000, reserved=3000, proposed=8000)
  const resProt = evaluateWarehouseToVehicleHandover({
    ...baseReq,
    lines: [makeHandoverLine({ proposedQty: '8000', physicalOrNetAvailableQty: '10000', activeReservedQty: '3000' })],
  });
  assert.equal(resProt.ok, false);
  assert.ok(resProt.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.ReservationProtectedStock));

  // 15. Batch mismatch
  const batchMismatch = evaluateWarehouseToVehicleHandover({
    ...baseReq,
    lines: [makeHandoverLine({ expectedBatchProductId: PROD_B })],
  });
  assert.equal(batchMismatch.ok, false);
  assert.ok(batchMismatch.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.BatchMismatch));

  // 16. Handover quantity overrun (above physical stock too)
  const overrun = evaluateWarehouseToVehicleHandover({
    ...baseReq,
    lines: [makeHandoverLine({ proposedQty: '12000', physicalOrNetAvailableQty: '10000', activeReservedQty: '0' })],
  });
  assert.equal(overrun.ok, false);
  assert.ok(overrun.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.QuantityOverrun));
});

// ---------------------------------------------------------------------------
// Scenarios 17–22: Delivery Outcomes
// ---------------------------------------------------------------------------

test('17–22: partial delivery, overrun vs vehicle stock, duplicate claim, cancelled/failed handling & batch traceability', () => {
  const stockMap = { [`${PROD_A}|${BATCH_1}`]: '4000' };

  // 17 & 22. Valid partial delivery with batch traceability
  const partial = evaluateDeliveryOutcomes({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    vehicleRefId: VEH_1,
    vehicleStockByBatch: stockMap,
    existingDeliveryRefIds: [],
    outcomes: [makeDeliveryOutcome()],
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.totalConfirmedDeliveredQty, '2500');
  assert.equal(partial.totalUndeliveredQty, '1500');
  assert.equal(partial.summaries[0].batchId, BATCH_1);
  assert.equal(partial.summaries[0].isPostedDeliveryMovement, false);
  assert.equal(partial.summaries[0].closingStockInferredFromOrderStatus, false);

  // 18. Delivery exceeding vehicle evidence (cumulative across two deliveries)
  const overrun = evaluateDeliveryOutcomes({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    vehicleRefId: VEH_1,
    vehicleStockByBatch: stockMap,
    existingDeliveryRefIds: [],
    outcomes: [
      makeDeliveryOutcome({ deliveryRefId: DEL_1, plannedQty: '3000', confirmedDeliveredQty: '3000' }),
      makeDeliveryOutcome({ deliveryRefId: DEL_2, plannedQty: '2000', confirmedDeliveredQty: '1500' }),
    ],
  });
  assert.equal(overrun.ok, false);
  assert.ok(overrun.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.QuantityOverrun));

  // 19. Duplicate delivery claim
  const dup = evaluateDeliveryOutcomes({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    vehicleRefId: VEH_1,
    vehicleStockByBatch: stockMap,
    existingDeliveryRefIds: [DEL_1],
    outcomes: [makeDeliveryOutcome()],
  });
  assert.equal(dup.ok, false);
  assert.ok(dup.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DuplicateDelivery));

  // 20 & 21. Cancelled & failed delivery handling (valid when confirmed=0, rejected when >0)
  const cancFail = evaluateDeliveryOutcomes({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    vehicleRefId: VEH_1,
    vehicleStockByBatch: stockMap,
    existingDeliveryRefIds: [],
    outcomes: [
      makeDeliveryOutcome({ deliveryRefId: DEL_1, outcomeKind: 'cancelled', plannedQty: '1000', confirmedDeliveredQty: '0' }),
      makeDeliveryOutcome({ deliveryRefId: DEL_2, outcomeKind: 'failed', plannedQty: '1000', confirmedDeliveredQty: '0', exceptionRef: 'exc-1' }),
    ],
  });
  assert.equal(cancFail.ok, true);
  assert.equal(cancFail.totalConfirmedDeliveredQty, '0');
  assert.equal(cancFail.totalUndeliveredQty, '2000');

  const badCanc = evaluateDeliveryOutcomes({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    vehicleRefId: VEH_1,
    vehicleStockByBatch: stockMap,
    existingDeliveryRefIds: [],
    outcomes: [makeDeliveryOutcome({ outcomeKind: 'cancelled', confirmedDeliveredQty: '500' })],
  });
  assert.equal(badCanc.ok, false);
  assert.ok(badCanc.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.ConflictingOnlineState));
});

// ---------------------------------------------------------------------------
// Scenarios 23–31: Customer Returns & Quarantine Guard
// ---------------------------------------------------------------------------

test('23–31: valid return, overrun, duplicate, wrong batch, damaged quarantine, expired exclusion, unknown pending, unavailable & unauthorized release', () => {
  // 23 & 30. Valid return proposal — NEVER automatically available
  const okRet = evaluateCustomerReturns({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    existingReturnIds: [],
    returns: [makeCustomerReturn()],
  });
  assert.equal(okRet.ok, true);
  assert.equal(okRet.decisions[0].proposedDisposition, 'proposed_warehouse_return');
  assert.equal(okRet.decisions[0].availableForPlanning, false);
  assert.equal(okRet.autoMakesReturnsAvailable, false);

  // 24. Return exceeding delivered quantity
  const overRet = evaluateCustomerReturns({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    existingReturnIds: [],
    returns: [makeCustomerReturn({ returnedQty: '3000', deliveredQtyEvidence: '2500' })],
  });
  assert.equal(overRet.ok, false);
  assert.ok(overRet.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.QuantityOverrun));

  // 25. Duplicate return rejection
  const dupRet = evaluateCustomerReturns({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    existingReturnIds: ['ret-1'],
    returns: [makeCustomerReturn()],
  });
  assert.equal(dupRet.ok, false);
  assert.ok(dupRet.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DuplicateReturn));

  // 26. Wrong batch return
  const wrongBatch = evaluateCustomerReturns({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    existingReturnIds: [],
    returns: [makeCustomerReturn({ returnedBatchId: BATCH_2 })],
  });
  assert.equal(wrongBatch.ok, false);
  assert.ok(wrongBatch.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.BatchMismatch));
  assert.equal(wrongBatch.decisions[0].proposedDisposition, 'quarantine');

  // 27. Damaged return quarantine
  const dmgRet = evaluateCustomerReturns({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    existingReturnIds: [],
    returns: [makeCustomerReturn({ condition: 'damaged' })],
  });
  assert.equal(dmgRet.ok, true);
  assert.equal(dmgRet.decisions[0].proposedDisposition, 'quarantine');
  assert.equal(dmgRet.decisions[0].availableForPlanning, false);
  assert.equal(dmgRet.totalQuarantinedQty, '500');

  // 28. Expired return exclusion (via P3.4 deriveExpiryClassification)
  const expRet = evaluateCustomerReturns({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    existingReturnIds: [],
    returns: [makeCustomerReturn({ condition: 'unopened_saleable', expiryDate: '2026-12-01' })],
  });
  assert.equal(expRet.decisions[0].proposedDisposition, 'rejection');
  assert.equal(expRet.decisions[0].availableForPlanning, false);
  assert.ok(expRet.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.ExpiredStock));

  // 29. Unknown-condition return -> requires investigation / pending inspection
  const unkRet = evaluateCustomerReturns({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    existingReturnIds: [],
    returns: [makeCustomerReturn({ condition: 'unknown_or_disputed', inspectionOutcome: 'disputed' })],
  });
  assert.equal(unkRet.decisions[0].proposedDisposition, 'requires_further_investigation');
  assert.equal(unkRet.decisions[0].availableForPlanning, false);

  // 31. Unauthorized quarantine release rejected
  const unauthRel = evaluateQuarantineReleaseProposal({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    returnId: 'ret-1',
    productId: PROD_A,
    batchId: BATCH_1,
    authorizedQualityApprover: false,
    inspectionEvidenceRef: null,
  });
  assert.equal(unauthRel.allowed, false);
  assert.equal(unauthRel.stockBecomesAvailable, false);
  assert.ok(unauthRel.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.UnauthorizedQuarantineRelease));
});

// ---------------------------------------------------------------------------
// Scenarios 32–40: Vehicle Unloading & Exact BigInt Conservation
// ---------------------------------------------------------------------------

test('32–40: unloading proposal, wrong warehouse, duplicate unload, missing/excess/damaged/batch mismatch, exact BigInt conservation (> MAX_SAFE_INTEGER) & double-count detection', () => {
  const baseUnload = {
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    unloadRefId: 'ul-101',
    handoverRefId: 'ho-101',
    expectedDestinationWarehouseId: WH_1,
    actualDestinationWarehouseId: WH_1,
    expectedCustodianId: DRIVER_CUST_ID as string,
    actualCustodian: makeDriver(),
    vehicleRef: makeVehicleRef(),
    existingUnloadRefIds: [] as readonly string[],
    lines: [makeUnloadLine()],
  };

  // 32. Valid remaining-stock return proposal
  const okUl = evaluateVehicleUnloadReturn(baseUnload);
  assert.equal(okUl.ok, true);
  assert.equal(okUl.totalObservedReturnedQty, '1500');
  assert.equal(okUl.lineSummaries[0].isWarehouseInventoryPosted, false);
  assert.equal(okUl.lineSummaries[0].makesReturnedStockAvailable, false);

  // 33. Wrong warehouse rejection
  const wrongWh = evaluateVehicleUnloadReturn({
    ...baseUnload,
    warehouseAccessGrant: GRANT_WH1_WH2,
    actualDestinationWarehouseId: WH_2,
  });
  assert.equal(wrongWh.ok, false);
  assert.ok(wrongWh.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.WrongWarehouse));

  // 34. Duplicate unload claim
  const dupUl = evaluateVehicleUnloadReturn({ ...baseUnload, existingUnloadRefIds: ['ul-101'] });
  assert.equal(dupUl.ok, false);
  assert.ok(dupUl.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DuplicateUnloadClaim));

  // 35, 36, 37, 38. Missing, excess, damaged, batch mismatch
  const discUl = evaluateVehicleUnloadReturn({
    ...baseUnload,
    lines: [
      makeUnloadLine({ lineId: 'ul-miss', expectedRemainingQty: '1500', physicallyReturnedGoodQty: '1200' }),
      makeUnloadLine({ lineId: 'ul-exc', expectedRemainingQty: '1000', physicallyReturnedGoodQty: '1300' }),
      makeUnloadLine({ lineId: 'ul-dmg', expectedRemainingQty: '1000', physicallyReturnedGoodQty: '800', physicallyReturnedDamagedQty: '200' }),
      makeUnloadLine({ lineId: 'ul-bm', observedBatchId: BATCH_2 }),
    ],
  });
  assert.equal(discUl.ok, false);
  assert.equal(discUl.totalMissingQty, '300');
  assert.equal(discUl.totalExcessQty, '300');
  assert.ok(discUl.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.MissingVehicleStock));
  assert.ok(discUl.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.ExcessStock));
  assert.ok(discUl.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DamagedStock));
  assert.ok(discUl.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.BatchMismatch));

  // 39. Exact BigInt conservation (including > Number.MAX_SAFE_INTEGER)
  const conserved = reconcileVehicleStockLifecycle([
    {
      productId: PROD_A,
      batchId: BATCH_1,
      // Handover 4000; delivered 2500, customerReturned 500 -> netDelivered 2000;
      // returnedGood 1500 + damaged 200 + quarantined 200 + rejected 100 = 2000;
      // LHS = 4000, RHS = 2000 + 2000 = 4000 (exact, zero double counting!)
      originalHandoverQty: '4000',
      deliveryConfirmedQty: '2500',
      customerReturnedQty: '500',
      remainingVehicleUnreturnedQty: '0',
      undeliveredReturnedGoodQty: '1500',
      damagedQty: '200',
      quarantinedQty: '200',
      rejectedQty: '100',
      unresolvedDiscrepancyQty: '0',
      excessObservedQty: '0',
    },
    {
      productId: PROD_B,
      batchId: BATCH_2,
      originalHandoverQty: '9007199254740995000',
      deliveryConfirmedQty: '9007199254740993000',
      customerReturnedQty: '1000',
      remainingVehicleUnreturnedQty: '1000',
      undeliveredReturnedGoodQty: '2000',
      damagedQty: '0',
      quarantinedQty: '0',
      rejectedQty: '0',
      unresolvedDiscrepancyQty: '0',
      excessObservedQty: '0',
    },
  ]);
  assert.equal(conserved.ok, true);
  assert.equal(conserved.allConserved, true);
  assert.equal(conserved.batchResults[0].netDeliveredQty, '2000');
  assert.equal(conserved.batchResults[1].leftHandSideQty, '9007199254740995000');
  assert.equal(conserved.batchResults[1].rightHandSideQty, '9007199254740995000');

  // 40. Double-counting prevention (customer-returned 500 counted both in delivered & returned)
  const dblCount = reconcileVehicleStockLifecycle([
    {
      productId: PROD_A,
      batchId: BATCH_1,
      originalHandoverQty: '4000',
      deliveryConfirmedQty: '2500',
      customerReturnedQty: '0', // omitted deduction -> double-counted 500!
      remainingVehicleUnreturnedQty: '0',
      undeliveredReturnedGoodQty: '1500',
      damagedQty: '200',
      quarantinedQty: '200',
      rejectedQty: '100',
      unresolvedDiscrepancyQty: '0',
      excessObservedQty: '0',
    },
  ]);
  assert.equal(dblCount.ok, false);
  assert.equal(dblCount.batchResults[0].doubleCountingDetected, true);
  assert.ok(dblCount.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.UnaccountedQuantity));
});

// ---------------------------------------------------------------------------
// Scenarios 41–48: Offline Behavior, Security, AI Denial & Governance Guards
// ---------------------------------------------------------------------------

test('41–48: offline provisional, stale/duplicate/conflict/cross-tenant rejection, AI mutation denial, MW-GAP-10 & posting guard preserved', () => {
  const baseOp = {
    operationId: 'off-001',
    kind: 'customer_return' as const,
    tenantId: TENANT_A,
    warehouseId: WH_1,
    vehicleRefId: VEH_1,
    driverCustodianId: DRIVER_CUST_ID as string,
    productId: PROD_A,
    batchId: BATCH_1,
    quantity: '500',
    localSnapshotRevision: 'snap-1',
    offlineContext: makeOfflineCtx(),
  };
  const baseReval = {
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    operation: baseOp,
    currentAuthorizedVehicleRefId: VEH_1,
    currentAuthorizedDriverCustodianId: DRIVER_CUST_ID as string,
    currentAuthoritativeWarehouseId: WH_1,
    currentBatchProductMatch: true,
    currentOnlineSnapshotRevision: 'snap-1',
    knownOnlineOperationIds: [] as readonly string[],
    conflictingOnlineClaimRefs: [] as readonly string[],
  };

  // 41. Valid provisional offline operation
  const okOff = revalidateOfflineVehicleOperation(baseReval);
  assert.equal(okOff.ok, true);
  assert.equal(okOff.outcome, 'revalidated_provisional_advisory');
  assert.equal(okOff.isProvisionalOffline, true);
  assert.equal(okOff.overwritesAuthoritativeOnlineState, false);
  assert.equal(okOff.enforcesDurableOfflineSync, false);
  assert.equal(okOff.enforcesDurableIdempotency, false);

  // 42. Stale offline snapshot rejection
  const staleOff = revalidateOfflineVehicleOperation({
    ...baseReval,
    currentOnlineSnapshotRevision: 'snap-2',
  });
  assert.equal(staleOff.ok, false);
  assert.equal(staleOff.outcome, 'stale_requires_replan');
  assert.ok(staleOff.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.StaleOfflineOperation));

  // 43. Duplicate offline operation detection
  const dupOff = revalidateOfflineVehicleOperation({
    ...baseReval,
    knownOnlineOperationIds: ['off-001'],
  });
  assert.equal(dupOff.ok, false);
  assert.equal(dupOff.outcome, 'duplicate_rejected');
  assert.ok(dupOff.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.DuplicateOfflineOperation));

  // 44. Conflicting online/offline operation detection
  const confOff = revalidateOfflineVehicleOperation({
    ...baseReval,
    conflictingOnlineClaimRefs: ['online-ret-99'],
  });
  assert.equal(confOff.ok, false);
  assert.equal(confOff.outcome, 'conflict_requires_review');
  assert.ok(confOff.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.ConflictingOnlineState));

  // 45. Cross-tenant offline reference rejection
  const crossOff = revalidateOfflineVehicleOperation({
    ...baseReval,
    operation: { ...baseOp, tenantId: TENANT_B },
  });
  assert.equal(crossOff.ok, false);
  assert.equal(crossOff.outcome, 'denied');
  assert.ok(crossOff.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.CrossTenantOfflineReference));

  // 46. AI actor mutation denial across mutating action
  const aiDeny = evaluateVehicleCustodyTransition({
    principal: PRINCIPAL_AI,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    action: 'accept_physical_handover',
    handoverRefId: 'ho-ai',
    currentStatus: 'assigned',
    targetStatus: 'acknowledged',
    currentCustodian: makeDriver(),
    nextCustodian: makeDriver(),
    driverReassignmentAuthorized: false,
    sourceWarehouseId: WH_1,
    destinationWarehouseId: null,
    vehicleRef: makeVehicleRef(),
    hasConflictingActiveAssignment: false,
    closureEvidenceRef: null,
    cancellationPolicyPermitted: false,
    priorHistory: [],
    evidenceRef: 'ev-ai',
    occurredAt: '2026-12-22T10:10:00.000Z',
  });
  assert.equal(aiDeny.ok, false);
  assert.ok(aiDeny.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.AiMutationDenied));

  // 47. MW-GAP-10 & human posting guard preserved
  const mwGap = validateVehicleStockIdentities({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_UNAVAILABLE,
    records: [makeIdentity()],
  });
  assert.equal(mwGap.ok, false);
  assert.ok(mwGap.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.WarehouseAccessUnavailable));

  const humanPost = evaluateVehicleCustodyTransition({
    principal: PRINCIPAL_HUMAN,
    tenantContext: TENANT_CTX_A,
    targetTenantId: TENANT_A,
    warehouseAccessGrant: GRANT_WH1,
    action: 'post_inventory',
    handoverRefId: 'ho-post',
    currentStatus: 'reconciled',
    targetStatus: 'closed',
    currentCustodian: makeDriver(),
    nextCustodian: makeDriver(),
    driverReassignmentAuthorized: false,
    sourceWarehouseId: WH_1,
    destinationWarehouseId: WH_1,
    vehicleRef: makeVehicleRef(),
    hasConflictingActiveAssignment: false,
    closureEvidenceRef: 'ev-close-1',
    cancellationPolicyPermitted: false,
    priorHistory: [],
    evidenceRef: 'ev-close-1',
    occurredAt: '2026-12-22T10:15:00.000Z',
  });
  assert.equal(humanPost.ok, false);
  assert.ok(humanPost.diagnostics.some((d) => d.code === VehicleStockDiagnosticCode.WarehousePostingBlocked));

  // 48. Zero ledger / inventory / reservation mutation & deterministic repeatability
  const repeat = revalidateOfflineVehicleOperation(baseReval);
  assert.equal(repeat.fingerprint, okOff.fingerprint);
  assert.equal(repeat.mutatesInventory, false);
  assert.equal(repeat.mutatesReservations, false);
  assert.equal(repeat.isInventoryPosted, false);
  assert.equal(repeat.isProductionSafe, false);
  assert.equal(repeat.warehousePostingEnabled, false);
  assert.equal(repeat.warehousePostingBlockedReason, InventoryErrorCode.WarehousePostingDisabled);
});
