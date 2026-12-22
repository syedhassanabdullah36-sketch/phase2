import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
  applyDispositionCommand,
  asBatchId,
  asCustodianRefId,
  asCustodyChainId,
  asCustodyEvidenceId,
  asCustodyRecordId,
  asDispatchManifestId,
  asExcessReceiptId,
  asExclusiveCustodyClaimId,
  asInventoryTransactionId,
  asProductId,
  asScaledQuantity,
  asTransferAllocationId,
  asTransferCommandId,
  asTransferDiscrepancyId,
  asTransferId,
  asTransferLineId,
  asTransferReceiptId,
  asTransferReconciliationId,
  asTransitRefId,
  asUnitId,
  asVehicleRefId,
  asWarehouseId,
  createDraftTransfer,
  createInitialAllocationDisposition,
  CUSTODY_EVENT_TYPES,
  CUSTODY_PERMISSIONS,
  CustodyErrorCode,
  CustodyStage,
  DISPOSITION_BUCKET_KEYS,
  MAX_INVENTORY_SCALED_QUANTITY,
  NON_SELLABLE_DISPOSITION_BUCKETS,
  TransferLifecycleStatus,
  TransferPriority,
  transitionTransferState,
  validateAllocationDispositionSnapshot,
  validateBatchConservationAcrossSnapshots,
  validateCustodyTransition,
  validateDispositionUnitAssignments,
  validateNoExclusiveCustodyConflict,
  validateResponsibleCustodian,
  validateTransferCustodyConsistency,
  type AllocationDispositionSnapshot,
  type BatchTrackedCustodyPositionRef,
  type CustodyChainSnapshot,
  type CustodyEvidenceRef,
  type CustodyEvidenceType,
  type ResponsibleCustodian,
  type TenantId,
  type TransferAggregate,
  type TransferCommand,
  type VehicleCustodyReference,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_SRC = asWarehouseId('wh-khi-01');
const WH_DST = asWarehouseId('wh-lhr-02');
const PROD_1 = asProductId('prod-100');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_A = asBatchId('batch-2027-a');
const BATCH_B = asBatchId('batch-2027-b');
const TRF_ID = asTransferId('trf-001');
const LINE_1 = asTransferLineId('tline-1');
const ALLOC_1 = asTransferAllocationId('alloc-1');
const ALLOC_2 = asTransferAllocationId('alloc-2');
const MAN_1 = asDispatchManifestId('man-001');
const MAN_WRONG = asDispatchManifestId('man-999');
const CHAIN_1 = asCustodyChainId('chain-001');
const TRANSIT_1 = asTransitRefId('transit-001');
const VEH_ID = asVehicleRefId('veh-van-07');
const VEH_REF: VehicleCustodyReference = Object.freeze({
  tenantId: TENANT_A,
  vehicleRefId: VEH_ID,
  vehicleCode: 'VAN-KHI-07',
});
const BIG_QTY = '9007199254740993'; // > Number.MAX_SAFE_INTEGER

const POS_BATCH_A: BatchTrackedCustodyPositionRef = Object.freeze({
  trackingMode: 'batch_tracked',
  transferLineId: LINE_1,
  allocationId: ALLOC_1,
  productId: PROD_1,
  baseUnitId: UNIT_EA,
  batchId: BATCH_A,
  expiryDate: '2027-06-30',
});

const POS_BATCH_B: BatchTrackedCustodyPositionRef = Object.freeze({
  trackingMode: 'batch_tracked',
  transferLineId: LINE_1,
  allocationId: ALLOC_2,
  productId: PROD_1,
  baseUnitId: UNIT_EA,
  batchId: BATCH_B,
  expiryDate: '2027-09-30',
});

const WH_KEEPER: ResponsibleCustodian = Object.freeze({
  kind: 'authorized_operational_custodian',
  tenantId: TENANT_A,
  custodianRefId: asCustodianRefId('cust-wh-01'),
  actorId: 'user-wh-keeper',
  displayName: 'Origin Warehouse Keeper',
  authorityRef: 'auth-wh-khi-01',
});

const DRIVER_1: ResponsibleCustodian = Object.freeze({
  kind: 'assigned_driver',
  tenantId: TENANT_A,
  custodianRefId: asCustodianRefId('cust-drv-01'),
  actorId: 'user-driver-01',
  displayName: 'Carrier Driver One',
  driverAssignmentRef: 'drv-assign-001',
});

const RECEIVER_1: ResponsibleCustodian = Object.freeze({
  kind: 'human_actor',
  tenantId: TENANT_A,
  custodianRefId: asCustodianRefId('cust-rcv-01'),
  actorId: 'user-receiver-01',
  displayName: 'Destination Receiver',
});

function ev(id: string, evidenceType: CustodyEvidenceType, ref = 'REF-001'): CustodyEvidenceRef {
  return Object.freeze({
    evidenceId: asCustodyEvidenceId(id),
    evidenceType,
    referenceCode: ref,
    verifiedBy: 'user-verifier',
    verifiedAt: '2026-12-21T11:00:00.000Z',
  });
}

function makeStageChain(qty = '100000'): CustodyChainSnapshot {
  const res = validateCustodyTransition(null, {
    custodyRecordId: asCustodyRecordId('crec-1'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: null,
    position: POS_BATCH_A,
    quantity: qty,
    nextLocation: {
      kind: 'origin_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    },
    nextCustodian: WH_KEEPER,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.WAREHOUSE_STAGED,
    actorId: 'user-wh-keeper',
    evidenceRefs: [ev('ev-stage', 'staging_slip', 'SLIP-01')],
    occurredAt: '2026-12-21T10:00:00.000Z',
    recordedAt: '2026-12-21T10:01:00.000Z',
    expectedPriorSequence: 0,
    supersedesRecordId: null,
    transferStatus: TransferLifecycleStatus.Allocated,
  });
  assert.equal(res.ok, true);
  assert.equal(res.physicalHandoverProven, false);
  return res.chain;
}

function advanceToManifest(chain: CustodyChainSnapshot): CustodyChainSnapshot {
  const res = validateCustodyTransition(chain, {
    custodyRecordId: asCustodyRecordId('crec-2'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: chain.quantity,
    nextLocation: {
      kind: 'origin_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    },
    nextCustodian: DRIVER_1, // Driver assigned, but STILL no physical handover!
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.MANIFEST_FINALIZED,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-man', 'dispatch_manifest', 'MAN-001')],
    occurredAt: '2026-12-21T10:10:00.000Z',
    recordedAt: '2026-12-21T10:11:00.000Z',
    expectedPriorSequence: chain.currentSequence,
    supersedesRecordId: null,
    transferStatus: TransferLifecycleStatus.Dispatched,
  });
  assert.equal(res.ok, true);
  // Rule 1 & Rule 2: Manifest finalization + driver assignment do NOT prove physical handover.
  assert.equal(res.physicalHandoverProven, false);
  assert.equal(res.chain.currentStage, CustodyStage.ManifestFinalized);
  return res.chain;
}

function advanceToCarrier(chain: CustodyChainSnapshot): CustodyChainSnapshot {
  const res = validateCustodyTransition(chain, {
    custodyRecordId: asCustodyRecordId('crec-3'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: chain.quantity,
    nextLocation: {
      kind: 'in_transit',
      tenantId: TENANT_A,
      transitRefId: TRANSIT_1,
      manifestId: MAN_1,
    },
    nextCustodian: DRIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-hand', 'handover_receipt', 'HND-001')],
    occurredAt: '2026-12-21T10:20:00.000Z',
    recordedAt: '2026-12-21T10:21:00.000Z',
    expectedPriorSequence: chain.currentSequence,
    supersedesRecordId: null,
    transferStatus: TransferLifecycleStatus.Dispatched,
  });
  assert.equal(res.ok, true);
  assert.equal(res.physicalHandoverProven, true);
  assert.equal(res.chain.currentStage, CustodyStage.InCarrierCustody);
  return res.chain;
}

function makeInitialDisposition(
  pos: BatchTrackedCustodyPositionRef = POS_BATCH_A,
  qty = '100000',
): AllocationDispositionSnapshot {
  const res = createInitialAllocationDisposition({
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: pos,
    dispatchedQty: qty,
    evidenceRef: ev(`ev-disp-${pos.allocationId}`, 'dispatch_manifest', 'MAN-001'),
    actorId: 'user-dispatcher',
    occurredAt: '2026-12-21T10:15:00.000Z',
  });
  assert.equal(res.valid, true);
  return res.value;
}

function makeTransferAt(target: 'DISPATCHED' | 'IN_TRANSIT' | 'RECEIVED' | 'CANCELLED' | 'ALLOCATED', qty = '100000'): TransferAggregate {
  const draftRes = createDraftTransfer({
    identity: {
      transferId: TRF_ID,
      tenantId: TENANT_A,
      transferCode: 'TRF-001',
      sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
      destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
      reason: 'Regional rebalance',
      priority: TransferPriority.Normal,
      requiredDate: '2027-01-10',
      createdAt: '2026-12-21T09:00:00.000Z',
      createdBy: 'user-planner',
    },
    lines: [{ lineId: LINE_1, productId: PROD_1, baseUnitId: UNIT_EA, requestedQty: qty }],
  });
  assert.equal(draftRes.valid, true);
  let agg = draftRes.value;

  const step = (cmd: TransferCommand): void => {
    const r = transitionTransferState(agg, cmd);
    assert.equal(r.ok, true, r.ok ? '' : `${r.code}: ${r.message}`);
    agg = r.aggregate;
  };

  if (target === 'CANCELLED') {
    step({
      type: 'CANCEL',
      commandId: asTransferCommandId('c-cancel'),
      actorId: 'user-planner',
      occurredAt: '2026-12-21T09:05:00.000Z',
      expectedRevision: agg.revision,
      evidence: {
        cancellationRef: 'can-01',
        cancelledBy: 'user-planner',
        cancelledAt: '2026-12-21T09:05:00.000Z',
        reason: 'Demand withdrawn',
      },
    });
    return agg;
  }

  step({
    type: 'SUBMIT',
    commandId: asTransferCommandId('c-sub'),
    actorId: 'user-planner',
    occurredAt: '2026-12-21T09:10:00.000Z',
    expectedRevision: agg.revision,
  });
  step({
    type: 'APPROVE',
    commandId: asTransferCommandId('c-app'),
    actorId: 'user-approver',
    occurredAt: '2026-12-21T09:20:00.000Z',
    expectedRevision: agg.revision,
    evidence: {
      approvalRef: 'apr-01',
      approvedBy: 'user-approver',
      approvedAt: '2026-12-21T09:20:00.000Z',
      note: null,
    },
  });
  step({
    type: 'ALLOCATE',
    commandId: asTransferCommandId('c-alloc'),
    actorId: 'user-planner',
    occurredAt: '2026-12-21T09:30:00.000Z',
    expectedRevision: agg.revision,
    evidence: {
      allocationRef: 'alloc-ref-01',
      preparedBy: 'user-planner',
      preparedAt: '2026-12-21T09:30:00.000Z',
      fefoPlanRef: null,
      proposals: [
        {
          trackingMode: 'batch_tracked',
          allocationId: ALLOC_1,
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_A,
          proposedQty: qty,
          isReservation: false,
          isStockCommitment: false,
        },
      ],
    },
  });
  if (target === 'ALLOCATED') return agg;

  step({
    type: 'CONFIRM_DISPATCH',
    commandId: asTransferCommandId('c-disp'),
    actorId: 'user-dispatcher',
    occurredAt: '2026-12-21T10:10:00.000Z',
    expectedRevision: agg.revision,
    evidence: {
      manifestId: MAN_1,
      dispatchedBy: 'user-dispatcher',
      dispatchedAt: '2026-12-21T10:10:00.000Z',
      dispatchedLines: [
        {
          trackingMode: 'batch_tracked',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_A,
          dispatchedQty: qty,
        },
      ],
      ledgerTransactionRef: asInventoryTransactionId('tx-future-01'),
      note: null,
    },
  });
  if (target === 'DISPATCHED') return agg;

  step({
    type: 'CONFIRM_CUSTODY_HANDOVER',
    commandId: asTransferCommandId('c-ho'),
    actorId: 'user-dispatcher',
    occurredAt: '2026-12-21T10:20:00.000Z',
    expectedRevision: agg.revision,
    evidence: {
      handoverRef: 'ho-01',
      manifestId: MAN_1,
      custodianRef: asCustodianRefId('cust-drv-01'),
      custodianName: 'Carrier Driver One',
      confirmedBy: 'user-dispatcher',
      confirmedAt: '2026-12-21T10:20:00.000Z',
      expectedArrivalDate: '2026-12-22',
    },
  });
  if (target === 'IN_TRANSIT') return agg;

  step({
    type: 'CONFIRM_FINAL_RECEIPT',
    commandId: asTransferCommandId('c-fin'),
    actorId: 'user-receiver-01',
    occurredAt: '2026-12-21T15:00:00.000Z',
    expectedRevision: agg.revision,
    evidence: {
      receiptId: asTransferReceiptId('rcpt-final-01'),
      manifestId: MAN_1,
      receivedBy: 'user-receiver-01',
      receivedAt: '2026-12-21T15:00:00.000Z',
      lines: [
        {
          trackingMode: 'batch_tracked',
          receiptLineId: 'rl-1',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_A,
          acceptedQty: qty,
          quarantinedQty: '0',
          rejectedOnArrivalQty: '0',
          discrepancyRefs: [],
        },
      ],
      note: null,
    },
    reconciliation: {
      reconciliationRef: asTransferReconciliationId('recon-01'),
      approvedBy: 'user-approver',
      approvedAt: '2026-12-21T15:10:00.000Z',
      resolvedDiscrepancyRefs: [],
      unresolvedDiscrepancyCount: 0,
      allDispatchedQtyAccounted: true,
      note: null,
    },
  });
  return agg;
}

// ---------------------------------------------------------------------------
// 1–3. Valid Custody Handovers, Vehicle Custody & Receiving Chain
// ---------------------------------------------------------------------------

test('1–3. valid warehouse→manifest→carrier→vehicle→receiving→inspection→quarantine→return chain', () => {
  assert.ok(CUSTODY_PERMISSIONS.HANDOVER.endsWith(':custody:handover'));

  const staged = makeStageChain('100000');
  const manifested = advanceToManifest(staged);

  // Rule 1: Manifest finalization alone cannot jump straight to destination receiving.
  const skipHandover = validateCustodyTransition(manifested, {
    custodyRecordId: asCustodyRecordId('crec-skip'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'destination_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    },
    nextCustodian: RECEIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER,
    actorId: 'user-receiver-01',
    evidenceRefs: [ev('ev-grn-skip', 'receiving_grn')],
    occurredAt: '2026-12-21T12:00:00.000Z',
    recordedAt: '2026-12-21T12:00:00.000Z',
    expectedPriorSequence: manifested.currentSequence,
    supersedesRecordId: null,
    transferStatus: TransferLifecycleStatus.Dispatched,
  });
  assert.equal(skipHandover.ok, false);
  assert.equal(skipHandover.code, CustodyErrorCode.HandoverRequired);

  const carrier = advanceToCarrier(manifested);

  // Vehicle custody: physical location, vehicleRef, and driver custodian are strictly distinct.
  const vehicleRes = validateCustodyTransition(carrier, {
    custodyRecordId: asCustodyRecordId('crec-veh'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'vehicle',
      tenantId: TENANT_A,
      vehicleRefId: VEH_ID,
      vehicleCode: 'VAN-KHI-07',
    },
    nextCustodian: DRIVER_1,
    vehicleRef: VEH_REF,
    eventType: CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-veh', 'vehicle_load_sheet', 'VLS-07')],
    occurredAt: '2026-12-21T10:30:00.000Z',
    recordedAt: '2026-12-21T10:31:00.000Z',
    expectedPriorSequence: carrier.currentSequence,
    supersedesRecordId: null,
    transferStatus: TransferLifecycleStatus.InTransit,
  });
  assert.equal(vehicleRes.ok, true);
  assert.equal(vehicleRes.chain.currentStage, CustodyStage.InVehicleCustody);
  assert.equal(vehicleRes.record.nextLocation.kind, 'vehicle');
  assert.equal(vehicleRes.record.nextCustodian.kind, 'assigned_driver');
  assert.equal(vehicleRes.record.vehicleRef?.vehicleRefId, VEH_ID);
  assert.equal(vehicleRes.record.isCryptographicallyImmutable, false);
  assert.equal(vehicleRes.record.isPersisted, false);
  assert.equal(vehicleRes.record.isInventoryPosted, false);

  const recvRes = validateCustodyTransition(vehicleRes.chain, {
    custodyRecordId: asCustodyRecordId('crec-rcv'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'destination_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
    },
    nextCustodian: RECEIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER,
    actorId: 'user-receiver-01',
    evidenceRefs: [ev('ev-grn', 'receiving_grn', 'GRN-01')],
    occurredAt: '2026-12-21T14:00:00.000Z',
    recordedAt: '2026-12-21T14:01:00.000Z',
    expectedPriorSequence: vehicleRes.chain.currentSequence,
    supersedesRecordId: null,
    transferStatus: TransferLifecycleStatus.InTransit,
  });
  assert.equal(recvRes.ok, true);
  assert.equal(recvRes.chain.currentStage, CustodyStage.AtDestinationReceiving);

  const inspRes = validateCustodyTransition(recvRes.chain, {
    custodyRecordId: asCustodyRecordId('crec-insp'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'receiving_inspection',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
      bayCode: 'BAY-2',
    },
    nextCustodian: RECEIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.INSPECTION_CUSTODY_ASSIGNED,
    actorId: 'user-qa',
    evidenceRefs: [ev('ev-insp', 'inspection_report', 'INSP-01')],
    occurredAt: '2026-12-21T14:10:00.000Z',
    recordedAt: '2026-12-21T14:10:00.000Z',
    expectedPriorSequence: recvRes.chain.currentSequence,
    supersedesRecordId: null,
  });
  assert.equal(inspRes.ok, true);

  const quarRes = validateCustodyTransition(inspRes.chain, {
    custodyRecordId: asCustodyRecordId('crec-quar'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'quarantine',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
      zoneCode: 'Q-ZONE-A',
    },
    nextCustodian: RECEIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.QUARANTINE_CUSTODY_ASSIGNED,
    actorId: 'user-qa',
    evidenceRefs: [ev('ev-quar', 'quarantine_notice', 'QN-01')],
    occurredAt: '2026-12-21T14:20:00.000Z',
    recordedAt: '2026-12-21T14:20:00.000Z',
    expectedPriorSequence: inspRes.chain.currentSequence,
    supersedesRecordId: null,
  });
  assert.equal(quarRes.ok, true);

  const retRes = validateCustodyTransition(quarRes.chain, {
    custodyRecordId: asCustodyRecordId('crec-ret'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'origin_warehouse',
      warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    },
    nextCustodian: WH_KEEPER,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.VERIFIED_RETURN_TO_ORIGIN,
    actorId: 'user-wh-keeper',
    evidenceRefs: [ev('ev-ret', 'return_verification', 'RET-01')],
    occurredAt: '2026-12-21T18:00:00.000Z',
    recordedAt: '2026-12-21T18:00:00.000Z',
    expectedPriorSequence: quarRes.chain.currentSequence,
    supersedesRecordId: null,
  });
  assert.equal(retRes.ok, true);
  assert.equal(retRes.chain.currentStage, CustodyStage.ReturnedToOrigin);
  assert.equal(retRes.chain.records.length, 8);
});

// ---------------------------------------------------------------------------
// 4–7. Invalid Custodian, Vehicle Confusion, Missing Evidence, Stale/Duplicate
// ---------------------------------------------------------------------------

test('4–5. rejects invalid/missing custodian and vehicle/driver identity confusion', () => {
  // Vehicle passed as responsible custodian
  const vehAsCust = validateResponsibleCustodian({
    kind: 'vehicle',
    tenantId: TENANT_A,
    vehicleRefId: VEH_ID,
    vehicleCode: 'VAN-07',
  });
  assert.equal(vehAsCust.valid, false);
  assert.equal(vehAsCust.code, CustodyErrorCode.VehicleIdentityConfusion);

  // Missing authorityRef / bad kind / tenant mismatch
  const badCust = validateResponsibleCustodian({ kind: 'unknown_role' });
  assert.equal(badCust.valid, false);
  assert.equal(badCust.code, CustodyErrorCode.InvalidCustodian);

  const wrongTenantCust = validateResponsibleCustodian(
    { ...WH_KEEPER, tenantId: TENANT_B },
    TENANT_A,
  );
  assert.equal(wrongTenantCust.valid, false);
  assert.equal(wrongTenantCust.code, CustodyErrorCode.TenantMismatch);

  const carrier = advanceToCarrier(advanceToManifest(makeStageChain()));

  // Vehicle location without vehicleRef
  const missingVehRef = validateCustodyTransition(carrier, {
    custodyRecordId: asCustodyRecordId('crec-no-veh'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'vehicle',
      tenantId: TENANT_A,
      vehicleRefId: VEH_ID,
      vehicleCode: 'VAN-KHI-07',
    },
    nextCustodian: DRIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-v1', 'vehicle_load_sheet')],
    occurredAt: '2026-12-21T10:30:00.000Z',
    recordedAt: '2026-12-21T10:30:00.000Z',
    expectedPriorSequence: carrier.currentSequence,
    supersedesRecordId: null,
  });
  assert.equal(missingVehRef.ok, false);
  assert.equal(missingVehRef.code, CustodyErrorCode.VehicleIdentityConfusion);

  // Driver ID colliding with vehicle ID
  const idCollision = validateCustodyTransition(carrier, {
    custodyRecordId: asCustodyRecordId('crec-collide'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'vehicle',
      tenantId: TENANT_A,
      vehicleRefId: VEH_ID,
      vehicleCode: 'VAN-KHI-07',
    },
    nextCustodian: {
      kind: 'assigned_driver',
      tenantId: TENANT_A,
      custodianRefId: asCustodianRefId('veh-van-07'),
      actorId: 'user-driver-01',
      displayName: 'Same ID Driver',
      driverAssignmentRef: 'drv-01',
    },
    vehicleRef: VEH_REF,
    eventType: CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-v2', 'vehicle_load_sheet')],
    occurredAt: '2026-12-21T10:30:00.000Z',
    recordedAt: '2026-12-21T10:30:00.000Z',
    expectedPriorSequence: carrier.currentSequence,
    supersedesRecordId: null,
  });
  assert.equal(idCollision.ok, false);
  assert.equal(idCollision.code, CustodyErrorCode.VehicleIdentityConfusion);
});

test('6–7. rejects missing evidence, stale sequence, duplicate event, and historical rewrite', () => {
  const staged = makeStageChain();
  const manifested = advanceToManifest(staged);

  // Wrong evidence type
  const wrongEv = validateCustodyTransition(manifested, {
    custodyRecordId: asCustodyRecordId('crec-ev'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'in_transit',
      tenantId: TENANT_A,
      transitRefId: TRANSIT_1,
      manifestId: MAN_1,
    },
    nextCustodian: DRIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-wrong', 'staging_slip')],
    occurredAt: '2026-12-21T10:20:00.000Z',
    recordedAt: '2026-12-21T10:20:00.000Z',
    expectedPriorSequence: manifested.currentSequence,
    supersedesRecordId: null,
  });
  assert.equal(wrongEv.ok, false);
  assert.equal(wrongEv.code, CustodyErrorCode.MissingEvidence);

  // Stale sequence
  const stale = validateCustodyTransition(manifested, {
    custodyRecordId: asCustodyRecordId('crec-stale'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'in_transit',
      tenantId: TENANT_A,
      transitRefId: TRANSIT_1,
      manifestId: MAN_1,
    },
    nextCustodian: DRIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-h', 'handover_receipt')],
    occurredAt: '2026-12-21T10:20:00.000Z',
    recordedAt: '2026-12-21T10:20:00.000Z',
    expectedPriorSequence: 1, // stale (current is 2)
    supersedesRecordId: null,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, CustodyErrorCode.StaleRevision);

  // Duplicate custodyRecordId
  const dup = validateCustodyTransition(manifested, {
    custodyRecordId: asCustodyRecordId('crec-2'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'in_transit',
      tenantId: TENANT_A,
      transitRefId: TRANSIT_1,
      manifestId: MAN_1,
    },
    nextCustodian: DRIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-h2', 'handover_receipt')],
    occurredAt: '2026-12-21T10:20:00.000Z',
    recordedAt: '2026-12-21T10:20:00.000Z',
    expectedPriorSequence: manifested.currentSequence,
    supersedesRecordId: null,
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, CustodyErrorCode.DuplicateEvent);

  // Historical rewrite blocked
  const rewrite = validateCustodyTransition(manifested, {
    custodyRecordId: asCustodyRecordId('crec-rw'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'in_transit',
      tenantId: TENANT_A,
      transitRefId: TRANSIT_1,
      manifestId: MAN_1,
    },
    nextCustodian: DRIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-h3', 'handover_receipt')],
    occurredAt: '2026-12-21T10:20:00.000Z',
    recordedAt: '2026-12-21T10:20:00.000Z',
    expectedPriorSequence: manifested.currentSequence,
    supersedesRecordId: asCustodyRecordId('crec-2') as unknown as null,
  });
  assert.equal(rewrite.ok, false);
  assert.equal(rewrite.code, CustodyErrorCode.HistoricalRewriteBlocked);

  // Manifest mismatch
  const manMismatch = validateCustodyTransition(manifested, {
    custodyRecordId: asCustodyRecordId('crec-mm'),
    chainId: CHAIN_1,
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_WRONG,
    position: POS_BATCH_A,
    quantity: '100000',
    nextLocation: {
      kind: 'in_transit',
      tenantId: TENANT_A,
      transitRefId: TRANSIT_1,
      manifestId: MAN_WRONG,
    },
    nextCustodian: DRIVER_1,
    vehicleRef: null,
    eventType: CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER,
    actorId: 'user-dispatcher',
    evidenceRefs: [ev('ev-hm', 'handover_receipt')],
    occurredAt: '2026-12-21T10:20:00.000Z',
    recordedAt: '2026-12-21T10:20:00.000Z',
    expectedPriorSequence: manifested.currentSequence,
    supersedesRecordId: null,
  });
  assert.equal(manMismatch.ok, false);
  assert.equal(manMismatch.code, CustodyErrorCode.ManifestMismatch);
});

// ---------------------------------------------------------------------------
// 8. Transfer-to-Custody Consistency & Exclusive Custody Conflicts
// ---------------------------------------------------------------------------

test('8. detects contradictory transfer/custody states and exclusive custody claim conflicts', () => {
  const inTransitTransfer = makeTransferAt('IN_TRANSIT');
  const manifestedOnly = advanceToManifest(makeStageChain());
  const carrierChain = advanceToCarrier(manifestedOnly);
  const dispInit = makeInitialDisposition();

  // IN_TRANSIT transfer backed only by MANIFEST_FINALIZED (no physical handover!)
  const noHandover = validateTransferCustodyConsistency({
    transfer: inTransitTransfer,
    custodyChains: [manifestedOnly],
    dispositions: [dispInit],
  });
  assert.equal(noHandover.ok, false);
  assert.ok(noHandover.violations.some((v) => v.code === CustodyErrorCode.HandoverRequired));

  // Valid IN_TRANSIT transfer with carrier handover + conserved disposition
  const validInTransit = validateTransferCustodyConsistency({
    transfer: inTransitTransfer,
    custodyChains: [carrierChain],
    dispositions: [dispInit],
  });
  assert.equal(validInTransit.ok, true);
  assert.equal(validInTransit.conservationVerified, true);
  assert.equal(validInTransit.physicalHandoverProven, true);
  assert.equal(validInTransit.sellableAvailabilityEstablished, false);

  // RECEIVED transfer while quantity remains unresolved in_transit_unreceived
  const receivedTransfer = makeTransferAt('RECEIVED');
  const receivedUnresolved = validateTransferCustodyConsistency({
    transfer: receivedTransfer,
    custodyChains: [carrierChain],
    dispositions: [dispInit],
  });
  assert.equal(receivedUnresolved.ok, false);
  assert.ok(
    receivedUnresolved.violations.some((v) => v.code === CustodyErrorCode.TransferConsistencyViolation),
  );

  // CANCELLED transfer with post-staging custody record
  const cancelledTransfer = makeTransferAt('CANCELLED');
  const cancelledWithCustody = validateTransferCustodyConsistency({
    transfer: cancelledTransfer,
    custodyChains: [carrierChain],
    dispositions: [],
  });
  assert.equal(cancelledWithCustody.ok, false);
  assert.ok(
    cancelledWithCustody.violations.some((v) => v.code === CustodyErrorCode.TransferConsistencyViolation),
  );

  // Two simultaneous custodians claiming exclusive custody of the same physical quantity
  const conflictRes = validateNoExclusiveCustodyConflict(
    [
      {
        claimId: asExclusiveCustodyClaimId('clm-1'),
        tenantId: TENANT_A,
        transferId: TRF_ID,
        position: POS_BATCH_A,
        custodian: DRIVER_1,
        location: {
          kind: 'in_transit',
          tenantId: TENANT_A,
          transitRefId: TRANSIT_1,
          manifestId: MAN_1,
        },
        vehicleRef: null,
        claimedQty: '70000',
        exclusive: true,
        custodyRecordId: asCustodyRecordId('crec-3'),
      },
      {
        claimId: asExclusiveCustodyClaimId('clm-2'),
        tenantId: TENANT_A,
        transferId: TRF_ID,
        position: POS_BATCH_A,
        custodian: RECEIVER_1,
        location: {
          kind: 'destination_warehouse',
          warehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
        },
        vehicleRef: null,
        claimedQty: '70000',
        exclusive: true,
        custodyRecordId: asCustodyRecordId('crec-3'),
      },
    ],
    new Map([
      [JSON.stringify([LINE_1, ALLOC_1, PROD_1, 'batch_tracked', BATCH_A]), asScaledQuantity(100000n)],
    ]),
  );
  assert.equal(conflictRes.valid, false);
  assert.equal(conflictRes.code, CustodyErrorCode.ExclusiveClaimConflict);

  // Returned quantity without VERIFIED_RETURN_TO_ORIGIN custody record
  const returnedDisp = applyDispositionCommand(dispInit, {
    type: 'MOVE_DISPOSITION',
    expectedRevision: 1,
    fromBucket: 'in_transit_unreceived',
    toBucket: 'returned_verified_origin',
    quantity: '100000',
    evidenceRef: ev('ev-ret-1', 'return_verification', 'RET-1'),
    lossApprovalPolicyRef: null,
    actorId: 'user-wh-keeper',
    occurredAt: '2026-12-21T16:00:00.000Z',
  });
  assert.equal(returnedDisp.ok, true);
  const unverifiedReturnConsistency = validateTransferCustodyConsistency({
    transfer: inTransitTransfer,
    custodyChains: [carrierChain], // no VERIFIED_RETURN_TO_ORIGIN record!
    dispositions: [returnedDisp.snapshot],
  });
  assert.equal(unverifiedReturnConsistency.ok, false);
  assert.ok(
    unverifiedReturnConsistency.violations.some((v) => v.code === CustodyErrorCode.UnverifiedReturnBlocked),
  );
});

// ---------------------------------------------------------------------------
// 9–14 & 19. Quantity Conservation, Partial Receipts, Buckets, Return & Loss
// ---------------------------------------------------------------------------

test('9–14 & 19. exact BigInt conservation across successive revisions (all 7 buckets)', () => {
  assert.equal(DISPOSITION_BUCKET_KEYS.length, 7);
  assert.equal(NON_SELLABLE_DISPOSITION_BUCKETS.size, 6);

  // Precision beyond Number.MAX_SAFE_INTEGER
  const bigSnap = makeInitialDisposition(POS_BATCH_A, BIG_QTY);
  assert.equal(bigSnap.buckets.in_transit_unreceived, BIG_QTY);
  assert.equal(bigSnap.sellableQtyEstablished, false);

  const moveBig = applyDispositionCommand(bigSnap, {
    type: 'MOVE_DISPOSITION',
    expectedRevision: 1,
    fromBucket: 'in_transit_unreceived',
    toBucket: 'accepted',
    quantity: '9007199254740991',
    evidenceRef: ev('ev-big-grn', 'receiving_grn'),
    lossApprovalPolicyRef: null,
    actorId: 'user-receiver-01',
    occurredAt: '2026-12-21T14:00:00.000Z',
  });
  assert.equal(moveBig.ok, true);
  assert.equal(moveBig.snapshot.buckets.accepted, '9007199254740991');
  assert.equal(moveBig.snapshot.buckets.in_transit_unreceived, '2');
  assert.equal(moveBig.snapshot.sellableQtyEstablished, false);

  // Multi-step lifecycle exercising all 7 buckets on qty 100000
  let snap = makeInitialDisposition(POS_BATCH_A, '100000');

  const moves = [
    {
      from: 'in_transit_unreceived' as const,
      to: 'received_pending_inspection' as const,
      qty: '40000',
      evType: 'receiving_grn' as const,
      policy: null,
    },
    {
      from: 'in_transit_unreceived' as const,
      to: 'accepted' as const,
      qty: '30000',
      evType: 'receiving_grn' as const,
      policy: null,
    },
    {
      from: 'received_pending_inspection' as const,
      to: 'quarantined' as const,
      qty: '15000',
      evType: 'inspection_report' as const,
      policy: null,
    },
    {
      from: 'received_pending_inspection' as const,
      to: 'rejected_pending_return' as const,
      qty: '15000',
      evType: 'inspection_report' as const,
      policy: null,
    },
    {
      from: 'rejected_pending_return' as const,
      to: 'returned_verified_origin' as const,
      qty: '10000',
      evType: 'return_verification' as const,
      policy: null,
    },
    {
      from: 'in_transit_unreceived' as const,
      to: 'confirmed_loss' as const,
      qty: '5000',
      evType: 'loss_approval' as const,
      policy: 'LOSS-POL-2026-01',
    },
  ];

  for (let i = 0; i < moves.length; i += 1) {
    const m = moves[i];
    const r = applyDispositionCommand(snap, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: snap.revision,
      fromBucket: m.from,
      toBucket: m.to,
      quantity: m.qty,
      evidenceRef: ev(`ev-step-${i}`, m.evType, `REF-${i}`),
      lossApprovalPolicyRef: m.policy,
      actorId: 'user-operator',
      occurredAt: '2026-12-21T15:00:00.000Z',
    });
    assert.equal(r.ok, true, r.ok ? '' : `${r.code}: ${r.message}`);
    assert.equal(r.sellableQtyEstablished, false);
    assert.equal(r.isInventoryPosted, false);
    snap = r.snapshot;
    const sum = DISPOSITION_BUCKET_KEYS.reduce((acc, k) => acc + BigInt(snap.buckets[k]), 0n);
    assert.equal(sum, 100000n, `Conservation failed at step ${i}`);
  }

  assert.deepEqual(snap.buckets, {
    in_transit_unreceived: '25000',
    received_pending_inspection: '10000',
    accepted: '30000',
    quarantined: '15000',
    rejected_pending_return: '5000',
    returned_verified_origin: '10000',
    confirmed_loss: '5000',
  });
  // Non-sellable received = pending_inspection(10000) + quarantined(15000) + rejected_pending_return(5000)
  assert.equal(snap.nonSellableReceivedQty, '30000');
  assert.equal(snap.acceptedPendingAvailabilityQty, '30000');
  assert.equal(snap.revision, 7);

  // Blocked: unverified return without return_verification evidence
  const badReturn = applyDispositionCommand(snap, {
    type: 'MOVE_DISPOSITION',
    expectedRevision: snap.revision,
    fromBucket: 'rejected_pending_return',
    toBucket: 'returned_verified_origin',
    quantity: '5000',
    evidenceRef: ev('ev-bad-ret', 'receiving_grn'),
    lossApprovalPolicyRef: null,
    actorId: 'user-operator',
    occurredAt: '2026-12-21T16:00:00.000Z',
  });
  assert.equal(badReturn.ok, false);
  assert.equal(badReturn.code, CustodyErrorCode.UnverifiedReturnBlocked);

  // Blocked: confirmed loss without loss_approval evidence
  const badLossNoEv = applyDispositionCommand(snap, {
    type: 'MOVE_DISPOSITION',
    expectedRevision: snap.revision,
    fromBucket: 'in_transit_unreceived',
    toBucket: 'confirmed_loss',
    quantity: '5000',
    evidenceRef: ev('ev-bad-loss', 'receiving_grn'),
    lossApprovalPolicyRef: 'LOSS-POL-2026-01',
    actorId: 'user-operator',
    occurredAt: '2026-12-21T16:00:00.000Z',
  });
  assert.equal(badLossNoEv.ok, false);
  assert.equal(badLossNoEv.code, CustodyErrorCode.UnapprovedLossBlocked);

  // Blocked: confirmed loss without policy reference
  const badLossNoPol = applyDispositionCommand(snap, {
    type: 'MOVE_DISPOSITION',
    expectedRevision: snap.revision,
    fromBucket: 'in_transit_unreceived',
    toBucket: 'confirmed_loss',
    quantity: '5000',
    evidenceRef: ev('ev-bad-loss-2', 'loss_approval'),
    lossApprovalPolicyRef: null,
    actorId: 'user-operator',
    occurredAt: '2026-12-21T16:00:00.000Z',
  });
  assert.equal(badLossNoPol.ok, false);
  assert.equal(badLossNoPol.code, CustodyErrorCode.UnapprovedLossBlocked);
});

// ---------------------------------------------------------------------------
// 15. Excess Receiving Outside Dispatched Quantity
// ---------------------------------------------------------------------------

test('15. excess receiving stays strictly outside dispatched quantity and available stock', () => {
  const init = makeInitialDisposition(POS_BATCH_A, '100000');

  const okExcess = applyDispositionCommand(init, {
    type: 'RECORD_EXCESS_RECEIPT',
    expectedRevision: 1,
    actorId: 'user-receiver-01',
    occurredAt: '2026-12-21T14:30:00.000Z',
    excess: {
      excessReceiptId: asExcessReceiptId('exc-01'),
      discrepancyId: asTransferDiscrepancyId('disc-exc-01'),
      tenantId: TENANT_A,
      transferId: TRF_ID,
      manifestId: MAN_1,
      position: POS_BATCH_A,
      excessQty: '5000',
      includedInDispatchedQty: false,
      includedInAvailableStock: false,
      requiresSeparateWorkflow: true,
      evidenceRef: ev('ev-exc-01', 'excess_report', 'EXC-01'),
      recordedBy: 'user-receiver-01',
      recordedAt: '2026-12-21T14:30:00.000Z',
    },
  });
  assert.equal(okExcess.ok, true);
  assert.equal(okExcess.snapshot.dispatchedQty, '100000'); // Unchanged!
  assert.equal(okExcess.snapshot.buckets.in_transit_unreceived, '100000'); // Unchanged!
  assert.equal(okExcess.snapshot.excessDiscrepancies.length, 1);

  // Reject flag violations trying to sneak excess into dispatched/available stock
  const badExcess = applyDispositionCommand(init, {
    type: 'RECORD_EXCESS_RECEIPT',
    expectedRevision: 1,
    actorId: 'user-receiver-01',
    occurredAt: '2026-12-21T14:30:00.000Z',
    excess: {
      excessReceiptId: asExcessReceiptId('exc-02'),
      discrepancyId: asTransferDiscrepancyId('disc-exc-02'),
      tenantId: TENANT_A,
      transferId: TRF_ID,
      manifestId: MAN_1,
      position: POS_BATCH_A,
      excessQty: '5000',
      includedInDispatchedQty: true as unknown as false,
      includedInAvailableStock: false,
      requiresSeparateWorkflow: true,
      evidenceRef: ev('ev-exc-02', 'excess_report', 'EXC-02'),
      recordedBy: 'user-receiver-01',
      recordedAt: '2026-12-21T14:30:00.000Z',
    },
  });
  assert.equal(badExcess.ok, false);
  assert.equal(badExcess.code, CustodyErrorCode.ExcessSeparationViolation);
});

// ---------------------------------------------------------------------------
// 16–18. Batch Mismatch, Boundary/Overflow, Double-Counting Detection
// ---------------------------------------------------------------------------

test('16. batch-level conservation keeps batches independent and rejects expiry drift', () => {
  const dispA = makeInitialDisposition(POS_BATCH_A, '50000');
  const dispB = makeInitialDisposition(POS_BATCH_B, '30000');

  const okCheck = validateBatchConservationAcrossSnapshots([dispA, dispB]);
  assert.equal(okCheck.valid, true);
  assert.equal(okCheck.value.allocationCount, 2);
  assert.equal(Object.keys(okCheck.value.totalsByBatchKey).length, 2);

  // Same batchId with conflicting expiryDate rejected
  const dispADrift = makeInitialDisposition(
    {
      ...POS_BATCH_A,
      allocationId: ALLOC_2,
      expiryDate: '2028-01-01',
    },
    '10000',
  );
  const driftRes = validateBatchConservationAcrossSnapshots([dispA, dispADrift]);
  assert.equal(driftRes.valid, false);
  assert.equal(driftRes.code, CustodyErrorCode.ExpiryReferenceMismatch);
});

test('17. rejects zero, negative, float, numeric coercion, and 64-bit overflow quantities', () => {
  const invalidQtys: readonly unknown[] = [
    '0',
    '-1000',
    '12.345',
    1000,
    (MAX_INVENTORY_SCALED_QUANTITY + 1n).toString(),
  ];

  for (const q of invalidQtys) {
    const res = createInitialAllocationDisposition({
      tenantId: TENANT_A,
      transferId: TRF_ID,
      manifestId: MAN_1,
      position: POS_BATCH_A,
      dispatchedQty: q as string,
      evidenceRef: ev('ev-q', 'dispatch_manifest'),
      actorId: 'user-dispatcher',
      occurredAt: '2026-12-21T10:15:00.000Z',
    });
    assert.equal(res.valid, false, `Expected rejection for quantity: ${String(q)}`);
    assert.ok(
      res.code === CustodyErrorCode.QuantityInvalid ||
        res.code === CustodyErrorCode.QuantityOverflow,
    );
  }

  // Exact MAX_INVENTORY_SCALED_QUANTITY boundary accepted
  const maxStr = MAX_INVENTORY_SCALED_QUANTITY.toString();
  const maxRes = createInitialAllocationDisposition({
    tenantId: TENANT_A,
    transferId: TRF_ID,
    manifestId: MAN_1,
    position: POS_BATCH_A,
    dispatchedQty: maxStr,
    evidenceRef: ev('ev-max', 'dispatch_manifest'),
    actorId: 'user-dispatcher',
    occurredAt: '2026-12-21T10:15:00.000Z',
  });
  assert.equal(maxRes.valid, true);
  assert.equal(validateAllocationDispositionSnapshot(maxRes.value).valid, true);

  // Tampered bucket sum mismatch rejected
  const tampered: AllocationDispositionSnapshot = {
    ...maxRes.value,
    buckets: { ...maxRes.value.buckets, accepted: '1' },
  };
  const tampRes = validateAllocationDispositionSnapshot(tampered);
  assert.equal(tampRes.valid, false);
  assert.equal(tampRes.code, CustodyErrorCode.QuantityOverflow);
});

test('18. detects double-counting of tagged slices across buckets and duplicate allocation snapshots', () => {
  const validSlices = validateDispositionUnitAssignments(POS_BATCH_A, '10000', [
    { sliceId: 'sl-1', position: POS_BATCH_A, bucket: 'accepted', quantity: '6000' },
    { sliceId: 'sl-2', position: POS_BATCH_A, bucket: 'quarantined', quantity: '4000' },
  ]);
  assert.equal(validSlices.valid, true);

  const dupSlice = validateDispositionUnitAssignments(POS_BATCH_A, '10000', [
    { sliceId: 'sl-1', position: POS_BATCH_A, bucket: 'accepted', quantity: '5000' },
    { sliceId: 'sl-1', position: POS_BATCH_A, bucket: 'quarantined', quantity: '5000' },
  ]);
  assert.equal(dupSlice.valid, false);
  assert.equal(dupSlice.code, CustodyErrorCode.DoubleCountingDetected);

  const wrongBatchSlice = validateDispositionUnitAssignments(POS_BATCH_A, '10000', [
    { sliceId: 'sl-1', position: POS_BATCH_B, bucket: 'accepted', quantity: '10000' },
  ]);
  assert.equal(wrongBatchSlice.valid, false);
  assert.equal(wrongBatchSlice.code, CustodyErrorCode.BatchIdentityMismatch);

  const dispA = makeInitialDisposition(POS_BATCH_A, '10000');
  const dupAlloc = validateBatchConservationAcrossSnapshots([dispA, dispA]);
  assert.equal(dupAlloc.valid, false);
  assert.equal(dupAlloc.code, CustodyErrorCode.DoubleCountingDetected);
});

// ---------------------------------------------------------------------------
// 20. Immutability, Determinism & Zero Side Effects Static Guard
// ---------------------------------------------------------------------------

test('20. preserves immutability, determinism, and contains zero DB/network/browser/float side effects', () => {
  const initSnap = makeInitialDisposition(POS_BATCH_A, '10000');
  const snapshotBefore = JSON.stringify(initSnap);
  const cmd = {
    type: 'MOVE_DISPOSITION' as const,
    expectedRevision: 1,
    fromBucket: 'in_transit_unreceived' as const,
    toBucket: 'accepted' as const,
    quantity: '4000',
    evidenceRef: ev('ev-det', 'receiving_grn', 'GRN-DET'),
    lossApprovalPolicyRef: null,
    actorId: 'user-receiver-01',
    occurredAt: '2026-12-21T14:00:00.000Z',
  };

  const run1 = applyDispositionCommand(initSnap, cmd);
  const run2 = applyDispositionCommand(initSnap, cmd);
  assert.deepEqual(run1, run2);
  assert.equal(JSON.stringify(initSnap), snapshotBefore);
  assert.equal(Object.isFrozen(initSnap), true);
  assert.equal(Object.isFrozen(initSnap.buckets), true);

  // Strip JSDoc / line comments before scanning code for prohibited side effects.
  const source = fs.readFileSync('src/shared/custodyContracts.ts', 'utf8');
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  const forbidden = [
    'StockLedgerService',
    'fetch(',
    'window.',
    'document.',
    'localStorage',
    'drizzle',
    'parseFloat',
    'Number(',
    'Math.round',
    'Math.floor',
    'Date.now(',
  ];
  for (const token of forbidden) {
    assert.equal(codeOnly.includes(token), false, `Forbidden reference found in code: ${token}`);
  }
});
