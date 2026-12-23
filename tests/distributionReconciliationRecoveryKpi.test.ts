/**
 * P3.7.12 — Adversarial Tests for Reconciliation, Recovery Proposals & KPI Verification.
 *
 * Covers all 34 required adversarial scenarios strictly in-memory, reusing
 * existing P3.7.2–P3.7.9 authorities with zero database, inventory balance,
 * or reservation mutations.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { asBatchId, BatchLifecycleStatus } from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  applyDispositionCommand,
  asCustodyEvidenceId,
  createInitialAllocationDisposition,
  CUSTODY_PERMISSIONS,
  type AllocationDispositionSnapshot,
  type CustodyPositionRef,
} from '../src/shared/custodyContracts.ts';
import { InventoryErrorCode } from '../src/shared/inventory.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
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
  asCustodianRefId,
  asDispatchManifestId,
  asTransferAllocationId,
  asTransferCommandId,
  asTransferDiscrepancyId,
  asTransferId,
  asTransferLineId,
  asTransferReceiptId,
  createDraftTransfer,
  TRANSFER_PERMISSIONS,
  TransferLifecycleStatus,
  TransferPriority,
  transitionTransferState,
  type TransferAggregate,
} from '../src/shared/transferContracts.ts';
import {
  asOfflinePlanClientId,
  VAN_LOAD_PERMISSIONS,
  type OfflinePlanningContext,
} from '../src/shared/vanLoadPlanningContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import {
  evaluateOfflineRevalidationForReconciliation,
  P3712_OPEN_BLOCKERS,
  reconcileDistributionOperations,
  verifyOperationalKpis,
  type DistributionReconciliationRequest,
  type DistributionReconciliationSecurityContext,
  type RecoveryClassification,
} from '../server/modules/core-distribution/inventory/distributionReconciliationRecoveryKpi.ts';
import {
  evaluateReceivingSession,
  type ReceivingSessionRequest,
} from '../server/modules/core-distribution/inventory/transferReceivingInspection.ts';
import type {
  BatchConservationInput,
  OfflineRevalidationRequest,
} from '../server/modules/core-distribution/inventory/vehicleStockReturnsOffline.ts';

// ---------------------------------------------------------------------------
// Shared Pure Test Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-p3712-a' as TenantId;
const TENANT_B = 'tenant-p3712-b' as TenantId;
const WH_SRC = asWarehouseId('wh-src-1');
const WH_DST = asWarehouseId('wh-dst-1');
const WH_UNAUTH = asWarehouseId('wh-unauth-9');
const VEH_1 = 'veh-1';
const VEH_UNAUTH = 'veh-unauth-9';
const PROD_1 = asProductId('prod-oil-1');
const PROD_2 = asProductId('prod-rice-2');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('BATCH-A');
const BATCH_2 = asBatchId('BATCH-B');
const TRF_1 = asTransferId('trf-p3712-1');
const LINE_1 = asTransferLineId('line-1');
const ALLOC_1 = asTransferAllocationId('alloc-1');
const MANIFEST_1 = asDispatchManifestId('man-p3712-1');
const ACTOR_HUMAN = 'actor-recon-human' as ActorId;
const ACTOR_AI = 'actor-recon-ai' as ActorId;
const DRIVER_CUST_ID = asCustodianRefId('cust-drv-1');

const HUMAN_PERMS: readonly PermissionCode[] = [
  CUSTODY_PERMISSIONS.READ,
  CUSTODY_PERMISSIONS.INSPECT,
  CUSTODY_PERMISSIONS.QUARANTINE,
  CUSTODY_PERMISSIONS.HANDOVER,
  TRANSFER_PERMISSIONS.RECEIVE,
  TRANSFER_PERMISSIONS.APPROVE,
  TRANSFER_PERMISSIONS.READ,
  VAN_LOAD_PERMISSIONS.READ_VAN_LOAD_PLAN,
  VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN,
];

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['ops_manager'],
    permissions: HUMAN_PERMS,
    ...overrides,
  };
}

function makeTenantContext(tenantId: TenantId = TENANT_A): TenantContext {
  return {
    tenantId,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
  };
}

function makeGrant(
  allowedWarehouseIds: readonly typeof WH_SRC[] = [WH_SRC, WH_DST],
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

function makeSecurity(
  overrides: Partial<DistributionReconciliationSecurityContext> = {},
): DistributionReconciliationSecurityContext {
  return {
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    requiredWarehouseIds: [WH_SRC, WH_DST],
    warehouseAccessGrant: makeGrant(),
    authorizedVehicleRefIds: [VEH_1],
    ...overrides,
  };
}

function makePosition(
  allocationId = ALLOC_1,
  productId = PROD_1,
  batchId = BATCH_1,
): CustodyPositionRef {
  return {
    trackingMode: 'batch_tracked',
    transferLineId: LINE_1,
    allocationId,
    productId,
    baseUnitId: UNIT_EA,
    batchId,
    expiryDate: '2027-06-30',
  };
}

function makeSnapshot(options?: {
  readonly tenantId?: TenantId;
  readonly allocationId?: typeof ALLOC_1;
  readonly productId?: typeof PROD_1;
  readonly batchId?: typeof BATCH_1;
  readonly dispatchedQty?: string;
  readonly quarantinedQty?: string;
  readonly pendingQty?: string;
  readonly acceptedQty?: string;
  readonly manifestId?: typeof MANIFEST_1;
}): AllocationDispositionSnapshot {
  const tenantId = options?.tenantId ?? TENANT_A;
  const manifestId = options?.manifestId ?? MANIFEST_1;
  const pos = makePosition(
    options?.allocationId ?? ALLOC_1,
    options?.productId ?? PROD_1,
    options?.batchId ?? BATCH_1,
  );
  const init = createInitialAllocationDisposition({
    tenantId,
    transferId: TRF_1,
    manifestId,
    position: pos,
    dispatchedQty: options?.dispatchedQty ?? '5000',
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-disp-init'),
      evidenceType: 'dispatch_manifest',
      referenceCode: 'DM-1',
      verifiedBy: ACTOR_HUMAN,
      verifiedAt: '2026-12-22T08:00:00.000Z',
    },
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T08:00:00.000Z',
  });
  assert.equal(init.valid, true);
  let snap = init.value;

  if (options?.acceptedQty && BigInt(options.acceptedQty) > 0n) {
    const mv = applyDispositionCommand(snap, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: snap.revision,
      fromBucket: 'in_transit_unreceived',
      toBucket: 'accepted',
      quantity: options.acceptedQty,
      evidenceRef: {
        evidenceId: asCustodyEvidenceId('ev-acc'),
        evidenceType: 'receiving_grn',
        referenceCode: 'GRN-ACC-1',
        verifiedBy: ACTOR_HUMAN,
        verifiedAt: '2026-12-22T10:00:00.000Z',
      },
      lossApprovalPolicyRef: null,
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T10:00:00.000Z',
    });
    assert.equal(mv.ok, true);
    snap = mv.snapshot;
  }

  if (options?.quarantinedQty && BigInt(options.quarantinedQty) > 0n) {
    const mv = applyDispositionCommand(snap, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: snap.revision,
      fromBucket: 'in_transit_unreceived',
      toBucket: 'quarantined',
      quantity: options.quarantinedQty,
      evidenceRef: {
        evidenceId: asCustodyEvidenceId('ev-quar'),
        evidenceType: 'receiving_grn',
        referenceCode: 'GRN-QUAR-1',
        verifiedBy: ACTOR_HUMAN,
        verifiedAt: '2026-12-22T10:05:00.000Z',
      },
      lossApprovalPolicyRef: null,
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T10:05:00.000Z',
      discrepancy: {
        discrepancyId: asTransferDiscrepancyId('disc-q-1'),
        tenantId,
        transferId: TRF_1,
        manifestId,
        position: pos,
        discrepancyType: 'damage',
        status: 'open',
        affectedQty: options.quarantinedQty,
        evidenceRef: {
          evidenceId: asCustodyEvidenceId('ev-quar-d'),
          evidenceType: 'quarantine_notice',
          referenceCode: 'QN-1',
          verifiedBy: ACTOR_HUMAN,
          verifiedAt: '2026-12-22T10:05:00.000Z',
        },
        reason: 'Damaged seal',
        recordedBy: ACTOR_HUMAN,
        recordedAt: '2026-12-22T10:05:00.000Z',
        resolutionRef: null,
      },
    });
    assert.equal(mv.ok, true);
    snap = mv.snapshot;
  }

  if (options?.pendingQty && BigInt(options.pendingQty) > 0n) {
    const mv = applyDispositionCommand(snap, {
      type: 'MOVE_DISPOSITION',
      expectedRevision: snap.revision,
      fromBucket: 'in_transit_unreceived',
      toBucket: 'received_pending_inspection',
      quantity: options.pendingQty,
      evidenceRef: {
        evidenceId: asCustodyEvidenceId('ev-pend'),
        evidenceType: 'receiving_grn',
        referenceCode: 'GRN-1',
        verifiedBy: ACTOR_HUMAN,
        verifiedAt: '2026-12-22T10:10:00.000Z',
      },
      lossApprovalPolicyRef: null,
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T10:10:00.000Z',
    });
    assert.equal(mv.ok, true);
    snap = mv.snapshot;
  }

  return snap;
}

function makeInTransitTransfer(options?: {
  readonly tenantId?: TenantId;
  readonly qty?: string;
}): TransferAggregate {
  const tenantId = options?.tenantId ?? TENANT_A;
  const qty = options?.qty ?? '5000';
  const draft = createDraftTransfer({
    identity: {
      transferId: TRF_1,
      tenantId,
      transferCode: 'TRF-P3712-001',
      sourceWarehouse: { tenantId, warehouseId: WH_SRC },
      destinationWarehouse: { tenantId, warehouseId: WH_DST },
      reason: 'Reconciliation verification transfer',
      priority: TransferPriority.Normal,
      requiredDate: '2026-12-25',
      createdAt: '2026-12-22T08:00:00.000Z',
      createdBy: ACTOR_HUMAN,
    },
    lines: [{ lineId: LINE_1, productId: PROD_1, baseUnitId: UNIT_EA, requestedQty: qty }],
  });
  assert.equal(draft.valid, true);
  let agg = draft.value;

  const sub = transitionTransferState(agg, {
    type: 'SUBMIT',
    commandId: asTransferCommandId('c-sub'),
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T08:05:00.000Z',
    expectedRevision: 1,
  });
  assert.equal(sub.ok, true);
  agg = sub.aggregate;

  const app = transitionTransferState(agg, {
    type: 'APPROVE',
    commandId: asTransferCommandId('c-app'),
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T08:10:00.000Z',
    expectedRevision: 2,
    evidence: { approvalRef: 'ap-1', approvedBy: ACTOR_HUMAN, approvedAt: '2026-12-22T08:10:00.000Z', note: null },
  });
  assert.equal(app.ok, true);
  agg = app.aggregate;

  const alloc = transitionTransferState(agg, {
    type: 'ALLOCATE',
    commandId: asTransferCommandId('c-alloc'),
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T08:15:00.000Z',
    expectedRevision: 3,
    evidence: {
      allocationRef: 'al-ref-1',
      preparedBy: ACTOR_HUMAN,
      preparedAt: '2026-12-22T08:15:00.000Z',
      fefoPlanRef: 'fefo-1',
      proposals: [
        {
          trackingMode: 'batch_tracked',
          allocationId: ALLOC_1,
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          proposedQty: qty,
          isReservation: false,
          isStockCommitment: false,
        },
      ],
    },
  });
  assert.equal(alloc.ok, true);
  agg = alloc.aggregate;

  const disp = transitionTransferState(agg, {
    type: 'CONFIRM_DISPATCH',
    commandId: asTransferCommandId('c-disp'),
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T08:30:00.000Z',
    expectedRevision: 4,
    evidence: {
      manifestId: MANIFEST_1,
      dispatchedBy: ACTOR_HUMAN,
      dispatchedAt: '2026-12-22T08:30:00.000Z',
      dispatchedLines: [
        { trackingMode: 'batch_tracked', lineId: LINE_1, productId: PROD_1, batchId: BATCH_1, dispatchedQty: qty },
      ],
      ledgerTransactionRef: null,
      note: null,
    },
  });
  assert.equal(disp.ok, true);
  agg = disp.aggregate;

  const ho = transitionTransferState(agg, {
    type: 'CONFIRM_CUSTODY_HANDOVER',
    commandId: asTransferCommandId('c-ho'),
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T09:00:00.000Z',
    expectedRevision: 5,
    evidence: {
      handoverRef: 'ho-1',
      manifestId: MANIFEST_1,
      custodianRef: DRIVER_CUST_ID,
      custodianName: 'Driver One',
      confirmedBy: ACTOR_HUMAN,
      confirmedAt: '2026-12-22T09:00:00.000Z',
      expectedArrivalDate: '2026-12-23',
    },
  });
  assert.equal(ho.ok, true);
  assert.equal(ho.aggregate.status, TransferLifecycleStatus.InTransit);
  return ho.aggregate;
}

function makeOfflineCtx(overrides: Partial<OfflinePlanningContext> = {}): OfflinePlanningContext {
  return {
    isOfflineProposal: true,
    clientPlanId: asOfflinePlanClientId('off-cli-1'),
    idempotencyEnforced: false,
    sourceEvidenceRevisions: [{ evidenceId: 'ev-stk-1', sourceRevision: 'snap-1', revisionStatus: 'KNOWN' }],
    originalEvaluatedAt: '2026-12-22T09:00:00.000Z',
    clientPlannedAt: '2026-12-22T09:00:00.000Z',
    clientTimestampTrusted: false,
    freshness: EvidenceCondition.Verified,
    revalidationRequired: true,
    conflictRefs: [],
    ...overrides,
  };
}

function makeOfflineRevalReq(
  overrides: Partial<OfflineRevalidationRequest> = {},
): OfflineRevalidationRequest {
  return {
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    warehouseAccessGrant: makeGrant(),
    operation: {
      operationId: 'off-op-1',
      kind: 'customer_return',
      tenantId: TENANT_A,
      warehouseId: WH_SRC,
      vehicleRefId: VEH_1 as never,
      driverCustodianId: DRIVER_CUST_ID as string,
      productId: PROD_1,
      batchId: BATCH_1,
      quantity: '500',
      localSnapshotRevision: 'snap-1',
      offlineContext: makeOfflineCtx(),
    },
    currentAuthorizedVehicleRefId: VEH_1 as never,
    currentAuthorizedDriverCustodianId: DRIVER_CUST_ID as string,
    currentAuthoritativeWarehouseId: WH_SRC,
    currentBatchProductMatch: true,
    currentOnlineSnapshotRevision: 'snap-1',
    knownOnlineOperationIds: [],
    conflictingOnlineClaimRefs: [],
    ...overrides,
  };
}

function makeVehicleItem(overrides: Partial<BatchConservationInput> = {}): BatchConservationInput {
  return {
    productId: PROD_1,
    batchId: BATCH_1,
    originalHandoverQty: '5000',
    deliveryConfirmedQty: '3000',
    customerReturnedQty: '500',
    remainingVehicleUnreturnedQty: '0',
    undeliveredReturnedGoodQty: '2000',
    damagedQty: '300',
    quarantinedQty: '200',
    rejectedQty: '0',
    unresolvedDiscrepancyQty: '0',
    excessObservedQty: '0',
    ...overrides,
  };
}

function makeReceivingSession(
  transfer: TransferAggregate,
  acceptedQty: string,
  quarantinedQty = '0',
) {
  const req: ReceivingSessionRequest = {
    receivingSessionId: 'rcv-sess-1',
    receiptId: asTransferReceiptId('rcpt-1'),
    commandId: asTransferCommandId('cmd-rcv-1'),
    manifestId: MANIFEST_1,
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T12:00:00.000Z',
    expectedRevision: transfer.revision,
    transfer,
    mode: 'partial',
    note: null,
    reconciliationRef: null,
    resolvedDiscrepancyRefs: [],
    lines: [
      {
        receiptLineId: 'rl-1',
        lineId: LINE_1,
        sourceWarehouseId: WH_SRC,
        destinationWarehouseId: WH_DST,
        trackingMode: 'batch_tracked',
        productId: PROD_1,
        batchId: BATCH_1,
        batchTenantId: TENANT_A,
        batchLifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-06-30',
        acceptedQty,
        quarantinedQty,
        rejectedOnArrivalQty: '0',
        inspectionOutcome: quarantinedQty === '0' ? 'accepted' : 'accepted_with_discrepancy',
        inspectionEvidenceRef: 'insp-ev-1',
      },
    ],
  };
  return evaluateReceivingSession(req);
}

// ---------------------------------------------------------------------------
// Scenarios 1–8: Conservation, BigInt, Scale, Duplication, Missing & Identity
// ---------------------------------------------------------------------------

test('1, 2, 3, 4 & 8: exact 7-bucket conservation, BigInt > MAX_SAFE_INTEGER, QUANTITY_SCALE check, duplicate evidence & non-sellable exclusion', () => {
  // 1. Exact 7-bucket conservation + 8. quarantined/pending excluded from available
  const snapConserved = makeSnapshot({
    dispatchedQty: '5000',
    acceptedQty: '2500',
    quarantinedQty: '1500',
    pendingQty: '500',
  });
  const okReport = reconcileDistributionOperations({
    security: makeSecurity(),
    quantityScale: QUANTITY_SCALE,
    snapshots: [snapConserved],
    timeWindow: '2026-12-22',
  });
  assert.equal(okReport.ok, true);
  assert.equal(okReport.status, 'reconciled_advisory');
  assert.equal(okReport.conservationSummary.conservationVerified, true);
  assert.equal(okReport.conservationSummary.nonSellableExcludedFromAvailable, true);
  assert.equal(okReport.conservationSummary.totalsByBucket.accepted, '2500');
  assert.equal(okReport.conservationSummary.totalsByBucket.quarantined, '1500');
  assert.equal(okReport.conservationSummary.totalsByBucket.received_pending_inspection, '500');
  assert.equal(okReport.conservationSummary.totalsByBucket.in_transit_unreceived, '500');
  assert.ok(okReport.derivedState.some((s) => s === 'non_sellable_excluded_qty:2500'));
  assert.ok(okReport.unresolvedDiscrepancies.some((d) => d.code === 'PENDING_INSPECTION_NON_SELLABLE'));

  // 2. BigInt precision strictly exceeding Number.MAX_SAFE_INTEGER
  const bigDispatched = '9007199254740995001';
  const bigAccepted = '9007199254740993001';
  const bigQuar = '2000';
  const bigSnap = makeSnapshot({
    dispatchedQty: bigDispatched,
    acceptedQty: bigAccepted,
    quarantinedQty: bigQuar,
  });
  const bigReport = reconcileDistributionOperations({
    security: makeSecurity(),
    snapshots: [bigSnap],
  });
  assert.equal(bigReport.ok, true);
  assert.equal(bigReport.conservationSummary.conservationVerified, true);
  assert.equal(bigReport.conservationSummary.totalsByBucket.accepted, bigAccepted);
  assert.equal(bigReport.conservationSummary.totalsByBucket.quarantined, bigQuar);

  // 3. QUANTITY_SCALE validation rejects wrong scale
  const wrongScale = reconcileDistributionOperations({
    security: makeSecurity(),
    quantityScale: 100,
  });
  assert.equal(wrongScale.ok, false);
  assert.equal(wrongScale.status, 'blocked_security_or_invalid_input');
  assert.ok(wrongScale.unresolvedDiscrepancies.some((d) => d.code === 'INVALID_QUANTITY_SCALE'));

  // 4. Duplicate stock evidence detected (CUSTODY_DOUBLE_COUNTING_DETECTED)
  const dupReport = reconcileDistributionOperations({
    security: makeSecurity(),
    snapshots: [snapConserved, snapConserved],
  });
  assert.equal(dupReport.ok, false);
  assert.equal(dupReport.conservationSummary.conservationVerified, false);
  assert.ok(dupReport.unresolvedDiscrepancies.some((d) => d.code === 'CUSTODY_DOUBLE_COUNTING_DETECTED'));
  assert.ok(dupReport.unresolvedDiscrepancies.some((d) => d.classification === 'duplicate_evidence'));
});

test('5, 6 & 7: missing evidence, product identity mismatch & batch identity mismatch', () => {
  // 5. Missing stock/offline evidence
  const missingOffline = evaluateOfflineRevalidationForReconciliation(null);
  assert.equal(missingOffline.outcome, 'missing_evidence');
  assert.equal(missingOffline.exactlyOnceClaimed, false);

  const missingOffInReport = reconcileDistributionOperations({
    security: makeSecurity(),
    offlineOperation: {
      ...makeOfflineRevalReq(),
      operation: {
        ...makeOfflineRevalReq().operation,
        localSnapshotRevision: '',
      },
    },
  });
  assert.ok(
    missingOffInReport.unresolvedDiscrepancies.some((d) => d.classification === 'missing_evidence'),
  );

  // 6. Product identity mismatch & 7. Batch identity mismatch via receiving inspection
  const t = makeInTransitTransfer({ qty: '5000' });
  const badIdentityReq: ReceivingSessionRequest = {
    receivingSessionId: 'rcv-bad-id',
    receiptId: asTransferReceiptId('rcpt-bad-id'),
    commandId: asTransferCommandId('cmd-bad-id'),
    manifestId: MANIFEST_1,
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T12:00:00.000Z',
    expectedRevision: t.revision,
    transfer: t,
    mode: 'partial',
    note: null,
    reconciliationRef: null,
    resolvedDiscrepancyRefs: [],
    lines: [
      {
        receiptLineId: 'rl-bad',
        lineId: LINE_1,
        sourceWarehouseId: WH_SRC,
        destinationWarehouseId: WH_DST,
        trackingMode: 'batch_tracked',
        productId: PROD_2, // wrong product
        batchId: BATCH_2, // wrong batch
        batchTenantId: TENANT_A,
        batchLifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-06-30',
        acceptedQty: '1000',
        quarantinedQty: '0',
        rejectedOnArrivalQty: '0',
        inspectionOutcome: 'accepted',
        inspectionEvidenceRef: 'insp-ev-bad',
      },
    ],
  };
  const badSession = evaluateReceivingSession(badIdentityReq);
  assert.equal(badSession.ok, false);
  const badProdBatchReport = reconcileDistributionOperations({
    security: makeSecurity(),
    receivingReconciliation: {
      transfer: t,
      custodyChains: [],
      dispositions: [],
      receivingSessions: [badSession],
    },
  });
  assert.equal(badProdBatchReport.ok, false);
  assert.ok(badProdBatchReport.unresolvedDiscrepancies.some((d) => d.domain === 'receiving'));
});

// ---------------------------------------------------------------------------
// Scenarios 9–14: Transfer & Receiving Discrepancies
// ---------------------------------------------------------------------------

test('9, 10, 11, 12, 13 & 14: transfer qty mismatch, missing dispatch/receiving, partial receiving, duplicate transfer & receiving inspection mismatch', () => {
  const t = makeInTransitTransfer({ qty: '5000' });

  // 9. Transfer quantity mismatch (corrupted bucket sum)
  const badSnap: AllocationDispositionSnapshot = {
    ...makeSnapshot({ dispatchedQty: '5000' }),
    buckets: {
      ...makeSnapshot({ dispatchedQty: '5000' }).buckets,
      accepted: '2000', // total becomes 7000 != 5000
    },
  };
  const trMismatch = reconcileDistributionOperations({
    security: makeSecurity(),
    transferReconciliation: {
      transfer: t,
      custodyChains: [],
      dispositions: [badSnap],
    },
  });
  assert.equal(trMismatch.ok, false);
  assert.equal(trMismatch.conservationSummary.conservationVerified, false);
  assert.ok(trMismatch.unresolvedDiscrepancies.some((d) => d.domain === 'transfer'));

  // 10. Missing dispatch evidence (empty dispositions for dispatched transfer)
  const missingDisp = reconcileDistributionOperations({
    security: makeSecurity(),
    transferReconciliation: {
      transfer: t,
      custodyChains: [],
      dispositions: [],
    },
  });
  assert.ok(missingDisp.unresolvedDiscrepancies.some((d) => d.domain === 'transfer'));

  // 11. Missing receiving evidence (empty receivingSessions) & 12. Partial receiving
  const partialSession = makeReceivingSession(t, '2000', '0');
  assert.equal(partialSession.ok, true);
  const partialRcv = reconcileDistributionOperations({
    security: makeSecurity(),
    receivingReconciliation: {
      transfer: t,
      custodyChains: [],
      dispositions: [makeSnapshot({ dispatchedQty: '5000' })],
      receivingSessions: [partialSession],
    },
  });
  assert.equal(partialRcv.conservationSummary.conservationVerified, true);
  assert.ok(partialRcv.observedEvidence.includes(`receiving:${t.identity.transferId}`));

  const missingRcv = reconcileDistributionOperations({
    security: makeSecurity(),
    receivingReconciliation: {
      transfer: t,
      custodyChains: [],
      dispositions: [],
      receivingSessions: [],
    },
  });
  assert.ok(missingRcv.unresolvedDiscrepancies.some((d) => d.domain === 'receiving'));

  // 13. Duplicate transfer identity
  const dupTrf = reconcileDistributionOperations({
    security: makeSecurity(),
    transferReconciliation: {
      transfer: t,
      custodyChains: [],
      dispositions: [makeSnapshot({ dispatchedQty: '5000' })],
      peerTransfers: [{ transferId: t.identity.transferId, manifestId: MANIFEST_1 }],
    },
  });
  assert.equal(dupTrf.ok, false);
  assert.ok(dupTrf.unresolvedDiscrepancies.some((d) => d.classification === 'duplicate_evidence'));

  // 14. Receiving inspection mismatch (duplicate/contradictory receiving session & quarantine)
  const quarSession = makeReceivingSession(t, '3000', '1000');
  assert.equal(quarSession.ok, true);
  const inspMismatch = reconcileDistributionOperations({
    security: makeSecurity(),
    receivingReconciliation: {
      transfer: t,
      custodyChains: [],
      dispositions: [makeSnapshot({ dispatchedQty: '5000' })],
      receivingSessions: [quarSession, quarSession],
    },
  });
  assert.equal(inspMismatch.ok, false);
  assert.ok(inspMismatch.unresolvedDiscrepancies.some((d) => d.domain === 'receiving'));
});

// ---------------------------------------------------------------------------
// Scenarios 15–17: Vehicle Custody, Duplicate Handover & Customer Returns
// ---------------------------------------------------------------------------

test('15, 16 & 17: vehicle custody mismatch, duplicate handover & customer-return discrepancy', () => {
  // 15. Vehicle custody conservation mismatch (omitted customerReturnedQty causes double-counting)
  const vehBad = reconcileDistributionOperations({
    security: makeSecurity(),
    vehicleConservationItems: [
      makeVehicleItem({
        customerReturnedQty: '0',
      }),
    ],
  });
  assert.equal(vehBad.ok, false);
  assert.equal(vehBad.conservationSummary.conservationVerified, false);
  assert.ok(vehBad.unresolvedDiscrepancies.some((d) => d.domain === 'vehicle'));

  // 16. Duplicate handover
  const dupHo = reconcileDistributionOperations({
    security: makeSecurity(),
    handovers: [
      { handoverId: 'ho-dup-1', tenantId: TENANT_A, vehicleRefId: VEH_1, warehouseId: WH_SRC },
      { handoverId: 'ho-dup-1', tenantId: TENANT_A, vehicleRefId: VEH_1, warehouseId: WH_SRC },
    ],
  });
  assert.equal(dupHo.ok, false);
  assert.ok(dupHo.unresolvedDiscrepancies.some((d) => d.code === 'DUPLICATE_HANDOVER_ID'));
  assert.ok(dupHo.unresolvedDiscrepancies.some((d) => d.classification === 'duplicate_evidence'));

  // 17. Customer-return discrepancy (return > delivered & missing disposition)
  const retBad = reconcileDistributionOperations({
    security: makeSecurity(),
    customerReturns: [
      {
        returnId: 'ret-over',
        tenantId: TENANT_A,
        productId: PROD_1,
        batchId: BATCH_1,
        deliveredQty: '1000',
        returnedQty: '1500',
        disposition: null,
      },
    ],
  });
  assert.equal(retBad.ok, false);
  assert.ok(retBad.unresolvedDiscrepancies.some((d) => d.code === 'RETURN_EXCEEDS_DELIVERED'));
  assert.ok(retBad.unresolvedDiscrepancies.some((d) => d.code === 'MISSING_RETURN_DISPOSITION'));
});

// ---------------------------------------------------------------------------
// Scenarios 18–20: Offline Stale, Duplicate & Conflicting Operations
// ---------------------------------------------------------------------------

test('18, 19 & 20: offline stale, duplicate, conflicting, unauthorized & blocked_pending_infrastructure outcomes', () => {
  // 18. Stale
  const staleRes = reconcileDistributionOperations({
    security: makeSecurity(),
    offlineOperation: makeOfflineRevalReq({ currentOnlineSnapshotRevision: 'snap-99' }),
  });
  assert.equal(staleRes.offlineRevalidation?.outcome, 'stale');
  assert.equal(staleRes.offlineRevalidation?.exactlyOnceClaimed, false);
  assert.ok(staleRes.unresolvedDiscrepancies.some((d) => d.classification === 'stale_operation'));

  // 19. Duplicate
  const dupRes = reconcileDistributionOperations({
    security: makeSecurity(),
    offlineOperation: makeOfflineRevalReq({ knownOnlineOperationIds: ['off-op-1'] }),
  });
  assert.equal(dupRes.offlineRevalidation?.outcome, 'duplicate');
  assert.ok(dupRes.unresolvedDiscrepancies.some((d) => d.code === 'OFFLINE_DUPLICATE'));

  // 20. Conflicting
  const confRes = reconcileDistributionOperations({
    security: makeSecurity(),
    offlineOperation: makeOfflineRevalReq({ conflictingOnlineClaimRefs: ['online-claim-1'] }),
  });
  assert.equal(confRes.offlineRevalidation?.outcome, 'conflicting');
  assert.ok(confRes.unresolvedDiscrepancies.some((d) => d.classification === 'conflicting_custody'));

  // Also verify unauthorized and blocked_pending_infrastructure explicit outcomes
  const unauthOff = evaluateOfflineRevalidationForReconciliation(
    makeOfflineRevalReq({
      operation: { ...makeOfflineRevalReq().operation, tenantId: TENANT_B },
    }),
  );
  assert.equal(unauthOff.outcome, 'unauthorized');

  const blockedInfra = evaluateOfflineRevalidationForReconciliation(
    makeOfflineRevalReq(),
    { authoritativeInfrastructureReady: false },
  );
  assert.equal(blockedInfra.outcome, 'blocked_pending_infrastructure');
  assert.equal(blockedInfra.overwritesAuthoritativeOnlineState, false);
});

// ---------------------------------------------------------------------------
// Scenarios 21–23: Cross-Tenant, Unauthorized Warehouse & Vehicle Scope
// ---------------------------------------------------------------------------

test('21, 22 & 23: cross-tenant refs, unauthorized warehouse (MW-GAP-10) & unauthorized vehicle refs fail closed', () => {
  // 21a. Cross-tenant principal
  const xPrincipal = reconcileDistributionOperations({
    security: makeSecurity({ principal: makePrincipal({ tenantId: TENANT_B }) }),
  });
  assert.equal(xPrincipal.ok, false);
  assert.equal(xPrincipal.status, 'blocked_security_or_invalid_input');

  // 21b. Cross-tenant snapshot, transfer, receiving, handover & return
  const xData = reconcileDistributionOperations({
    security: makeSecurity(),
    snapshots: [makeSnapshot({ tenantId: TENANT_B })],
    transferReconciliation: {
      transfer: makeInTransitTransfer({ tenantId: TENANT_B }),
      custodyChains: [],
      dispositions: [],
    },
    receivingReconciliation: {
      transfer: makeInTransitTransfer({ tenantId: TENANT_B }),
      custodyChains: [],
      dispositions: [],
      receivingSessions: [],
    },
    handovers: [{ handoverId: 'ho-xt', tenantId: TENANT_B, vehicleRefId: VEH_1, warehouseId: WH_SRC }],
    customerReturns: [
      {
        returnId: 'ret-xt',
        tenantId: TENANT_B,
        productId: PROD_1,
        batchId: BATCH_1,
        deliveredQty: '100',
        returnedQty: '100',
        disposition: 'quarantine',
      },
    ],
  });
  assert.equal(xData.ok, false);
  for (const code of [
    'CROSS_TENANT_SNAPSHOT',
    'CROSS_TENANT_TRANSFER',
    'CROSS_TENANT_RECEIVING',
    'CROSS_TENANT_HANDOVER',
    'CROSS_TENANT_RETURN',
  ]) {
    assert.ok(
      xData.unresolvedDiscrepancies.some((d) => d.code === code),
      `missing cross-tenant discrepancy ${code}`,
    );
  }

  // 22a. MW-GAP-10 unavailable grant fails closed
  const mwGap = reconcileDistributionOperations({
    security: makeSecurity({
      warehouseAccessGrant: {
        status: 'unavailable',
        tenantId: TENANT_A,
        source: 'unconfigured',
        allowedWarehouseIds: [],
        isPersisted: false,
        grantsWarehouseAccessByDefault: false,
      },
    }),
  });
  assert.equal(mwGap.ok, false);
  assert.ok(mwGap.unresolvedDiscrepancies.some((d) => d.code === 'WAREHOUSE_SCOPE_DENIED'));

  // 22b. Explicit unauthorized warehouse
  const unauthWh = reconcileDistributionOperations({
    security: makeSecurity({ requiredWarehouseIds: [WH_UNAUTH] }),
  });
  assert.equal(unauthWh.ok, false);
  assert.ok(unauthWh.unresolvedDiscrepancies.some((d) => d.code === 'UNAUTHORIZED_WAREHOUSE_REF'));

  // 23. Unauthorized vehicle reference
  const unauthVeh = reconcileDistributionOperations({
    security: makeSecurity({ authorizedVehicleRefIds: [VEH_1] }),
    handovers: [
      { handoverId: 'ho-vbad', tenantId: TENANT_A, vehicleRefId: VEH_UNAUTH, warehouseId: WH_SRC },
    ],
  });
  assert.equal(unauthVeh.ok, false);
  assert.ok(unauthVeh.unresolvedDiscrepancies.some((d) => d.code === 'UNAUTHORIZED_VEHICLE_REF'));
});

// ---------------------------------------------------------------------------
// Scenarios 24–25: Recovery Proposal Safety & Compensating Traceability
// ---------------------------------------------------------------------------

test('24 & 25: recovery proposals are non-executable, require human review, preserve audit history & carry compensating trace refs', () => {
  const report = reconcileDistributionOperations({
    security: makeSecurity(),
    handovers: [
      { handoverId: 'ho-d', tenantId: TENANT_A, vehicleRefId: VEH_1, warehouseId: WH_SRC },
      { handoverId: 'ho-d', tenantId: TENANT_A, vehicleRefId: VEH_1, warehouseId: WH_SRC },
    ],
    customerReturns: [
      {
        returnId: 'ret-delta',
        tenantId: TENANT_A,
        productId: PROD_1,
        batchId: BATCH_1,
        deliveredQty: '1000',
        returnedQty: '1400',
        disposition: null,
      },
    ],
    offlineOperation: makeOfflineRevalReq({ currentOnlineSnapshotRevision: 'snap-old' }),
  });
  assert.ok(report.recoveryProposals.length >= 3);

  for (const prop of report.recoveryProposals) {
    assert.equal(prop.executable, false);
    assert.equal(prop.autoCorrected, false);
    assert.equal(prop.humanReviewMandatory, true);
    assert.equal(prop.postingInfrastructureUnavailable, true);
    assert.equal(prop.deletesAuditHistory, false);
    assert.equal(prop.reversesStockAutomatically, false);
    assert.equal(prop.blockedReason, InventoryErrorCode.WarehousePostingDisabled);
    assert.ok(prop.compensatingMovementTraceRef.startsWith('comp-trace-'));
    assert.ok(prop.discrepancyRef.length > 0);
    assert.ok(prop.originalEvidenceRefs.length > 0);
  }

  const seenClassifications = new Set<RecoveryClassification>(
    report.recoveryProposals.map((p) => p.classification),
  );
  assert.ok(seenClassifications.has('duplicate_evidence'));
  assert.ok(seenClassifications.has('quantity_mismatch'));
  assert.ok(seenClassifications.has('missing_evidence'));
  assert.ok(seenClassifications.has('stale_operation'));
});

// ---------------------------------------------------------------------------
// Scenarios 26–29: Exact BigInt KPIs (Zero Denom, Missing, Stale, Planned≠Done)
// ---------------------------------------------------------------------------

test('26, 27, 28 & 29: KPI zero denominator, missing data never zero, freshness/stale gating & planned-vs-completed separation', () => {
  // 26. Zero denominator
  const zeroDenom = verifyOperationalKpis({
    timeWindow: '2026-12-22',
    evidenceIsFresh: true,
    completedTransferFulfilledQty: '0',
    completedTransferDispatchedQty: '0',
    inTransitDiscrepancyCount: 0,
    inTransitRecordCount: 0,
  });
  const tfZero = zeroDenom.find((k) => k.id === 'transfer_fulfilment_ratio')!;
  assert.equal(tfZero.status, 'zero_denominator');
  assert.equal(tfZero.value, null);
  const itZero = zeroDenom.find((k) => k.id === 'in_transit_discrepancy_rate')!;
  assert.equal(itZero.status, 'zero_denominator');
  assert.equal(itZero.value, null);

  // 27. Missing data -> unavailable / null (never 0)
  const missing = verifyOperationalKpis(null);
  assert.equal(missing.length, 9);
  for (const k of missing) {
    assert.equal(k.status, 'unavailable');
    assert.equal(k.value, null);
    assert.equal(k.missingDataBehavior, 'unavailable_never_zero');
  }

  // 28. Stale evidence -> stale / null
  const stale = verifyOperationalKpis({
    timeWindow: '2026-12-22',
    evidenceIsFresh: false,
    completedTransferFulfilledQty: '3000',
    completedTransferDispatchedQty: '4000',
    unresolvedExceptionCount: 2,
    reconciledDomainCount: 3,
    totalDomainCount: 4,
  });
  assert.equal(stale.find((k) => k.id === 'transfer_fulfilment_ratio')?.status, 'stale');
  assert.equal(stale.find((k) => k.id === 'transfer_fulfilment_ratio')?.value, null);
  assert.equal(stale.find((k) => k.id === 'unresolved_exception_count')?.status, 'stale');
  assert.equal(stale.find((k) => k.id === 'unresolved_exception_count')?.value, null);

  // 29. Exact BigInt ratio (> Number.MAX_SAFE_INTEGER, <= MAX_INVENTORY_SCALED_QUANTITY) + planned excluded
  const verified = verifyOperationalKpis({
    timeWindow: '2026-12-22',
    evidenceIsFresh: true,
    completedTransferFulfilledQty: '6000000000000000000',
    completedTransferDispatchedQty: '8000000000000000000',
    plannedTransferQtyExcluded: '999999999',
    readyVanLoadPlanCount: 3,
    totalVanLoadPlanCount: 4,
    unresolvedExceptionCount: 1,
    reconciledDomainCount: 4,
    totalDomainCount: 5,
  });
  const tfOk = verified.find((k) => k.id === 'transfer_fulfilment_ratio')!;
  assert.equal(tfOk.status, 'verified');
  assert.equal(tfOk.value, '75.00%');
  assert.equal(tfOk.plannedIncludedInCompleted, false);
  assert.equal(verified.find((k) => k.id === 'van_load_planning_readiness')?.value, '75.00%');
  assert.equal(verified.find((k) => k.id === 'reconciliation_completion_rate')?.value, '80.00%');
});

// ---------------------------------------------------------------------------
// Scenarios 30–34: Determinism, Malformed, Persistence, Bypass & AI Guard
// ---------------------------------------------------------------------------

test('30, 31, 32, 33 & 34: determinism & deep freeze, malformed input, non-persistence, bypass-flag blocking & AI mutation denial', () => {
  // 30. Deterministic repeated reconciliation + deep freeze
  const req: DistributionReconciliationRequest = {
    security: makeSecurity(),
    snapshots: [makeSnapshot({ dispatchedQty: '5000', acceptedQty: '4000', quarantinedQty: '1000' })],
    vehicleConservationItems: [makeVehicleItem()],
    timeWindow: '2026-12-22',
  };
  const r1 = reconcileDistributionOperations(req);
  const r2 = reconcileDistributionOperations(req);
  assert.equal(r1.reportFingerprint, r2.reportFingerprint);
  assert.deepEqual(r1, r2);
  assert.equal(Object.isFrozen(r1), true);
  assert.equal(Object.isFrozen(r1.unresolvedDiscrepancies), true);
  assert.equal(Object.isFrozen(r1.recoveryProposals), true);
  assert.equal(Object.isFrozen(r1.kpis), true);

  // 31. Malformed nested evidence / non-object request
  for (const bad of [null, undefined, 'bad', 42, []]) {
    const mal = reconcileDistributionOperations(bad);
    assert.equal(mal.ok, false);
    assert.equal(mal.status, 'blocked_security_or_invalid_input');
    assert.ok(mal.unresolvedDiscrepancies.some((d) => d.code === 'MALFORMED_REQUEST'));
  }

  const badReturnQty = reconcileDistributionOperations({
    security: makeSecurity(),
    customerReturns: [
      {
        returnId: 'ret-bad-qty',
        tenantId: TENANT_A,
        productId: PROD_1,
        batchId: BATCH_1,
        deliveredQty: '12.5', // invalid non-integer scaled qty
        returnedQty: 'abc',
        disposition: 'quarantine',
      },
    ],
  });
  assert.equal(badReturnQty.ok, false);
  assert.ok(badReturnQty.unresolvedDiscrepancies.some((d) => d.code === 'INVALID_RETURN_QUANTITY'));

  // 32. Unsupported persistence & preserved blockers
  assert.equal(r1.isPersisted, false);
  assert.equal(r1.isInventoryPosted, false);
  assert.equal(r1.isReservationMutated, false);
  assert.equal(r1.isTransferPosted, false);
  assert.equal(r1.isReceivingPosted, false);
  assert.equal(r1.isQuarantineReleased, false);
  assert.equal(r1.autoCorrected, false);
  assert.equal(r1.deletesAuditHistory, false);
  assert.equal(r1.warehousePostingEnabled, false);
  assert.equal(r1.claimsExactlyOnceOffline, false);
  assert.equal(r1.productionEnablementVerdict, 'BLOCKED');
  assert.deepEqual(r1.openBlockers, P3712_OPEN_BLOCKERS);

  // 33. Blocked posting bypass flags anywhere in nested input
  for (const flag of [
    'forcePost',
    'overridePostingDisabled',
    'autoReverse',
    'autoCorrect',
    'bypassAuth',
    'bypassRbac',
    'skipWarehouseGuard',
    'deleteAuditHistory',
    'releaseQuarantine',
  ]) {
    const bypass = reconcileDistributionOperations({
      security: makeSecurity(),
      nested: { [flag]: true },
    });
    assert.equal(bypass.ok, false, `must block ${flag}`);
    assert.equal(bypass.status, 'blocked_security_or_invalid_input');
    assert.ok(bypass.unresolvedDiscrepancies.some((d) => d.code === 'BLOCKED_BYPASS_ATTEMPT'));
  }

  // 34. AI actor mutation/approval attempt denied; read-only advisory allowed
  const aiMutate = reconcileDistributionOperations({
    security: makeSecurity({
      principal: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
      isApprovalOrMutationAttempt: true,
    }),
  });
  assert.equal(aiMutate.ok, false);
  assert.equal(aiMutate.status, 'blocked_security_or_invalid_input');
  assert.ok(aiMutate.unresolvedDiscrepancies.some((d) => d.code === 'AI_MUTATION_DENIED'));

  const aiRead = reconcileDistributionOperations({
    security: makeSecurity({
      principal: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
      isApprovalOrMutationAttempt: false,
    }),
    snapshots: [makeSnapshot({ dispatchedQty: '5000' })],
  });
  assert.equal(aiRead.ok, true);
  assert.equal(aiRead.status, 'reconciled_advisory');
});
