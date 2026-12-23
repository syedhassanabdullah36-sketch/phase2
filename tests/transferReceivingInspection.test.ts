/**
 * P3.7.7 Adversarial Tests — Receiving, Inspection & Exceptions Management.
 *
 * Covers all 20 required adversarial scenarios plus BigInt precision above
 * Number.MAX_SAFE_INTEGER, unconfigured near-expiry policy preservation,
 * silent quarantine release blocking, explicit reinspection, and provenance.
 *
 * Strictly pure / in-memory tests — zero production database mutations.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  asBatchId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  asCustodyChainId,
  asCustodyEvidenceId,
  asCustodyRecordId,
  createInitialAllocationDisposition,
  CUSTODY_PERMISSIONS,
  CustodyStage,
  type CustodyChainSnapshot,
  type CustodyPositionRef,
} from '../src/shared/custodyContracts.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import { InventoryErrorCode } from '../src/shared/inventory.ts';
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
  asTransferReconciliationId,
  createDraftTransfer,
  TRANSFER_PERMISSIONS,
  TransferLifecycleStatus,
  TransferPriority,
  transitionTransferState,
  type TransferAggregate,
} from '../src/shared/transferContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import {
  evaluateInspectionDecision,
  evaluateReceivingSession,
  RECEIVING_DISCREPANCY_CATEGORIES,
  ReceivingInspectionErrorCode,
  reconcileReceivingAndExceptions,
  UNRESOLVED_RECEIVING_OWNER_POLICIES,
  type ReceivingSessionRequest,
} from '../server/modules/core-distribution/inventory/transferReceivingInspection.ts';

// ---------------------------------------------------------------------------
// Shared Pure Test Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-bravo' as TenantId;
const WH_SRC = asWarehouseId('wh-src-1');
const WH_DST = asWarehouseId('wh-dst-1');
const WH_OTHER = asWarehouseId('wh-other-9');
const ACTOR_RCV = 'actor-receiver-1' as ActorId;
const ACTOR_INSP = 'actor-inspector-1' as ActorId;
const ACTOR_AI = 'actor-ai-agent-1' as ActorId;
const ACTOR_NO_PERM = 'actor-viewer-1' as ActorId;
const PROD_1 = 'prod-rice-10kg' as ProductId;
const PROD_2 = 'prod-flour-5kg' as ProductId;
const UNIT_1 = 'unit-bag' as UnitId;
const BATCH_1 = asBatchId('BATCH-2026-A');
const BATCH_2 = asBatchId('BATCH-2026-B');
const BATCH_WRONG = asBatchId('BATCH-WRONG-X');
const TRF_1 = asTransferId('trf-p377-001');
const LINE_1 = asTransferLineId('line-1');
const ALLOC_1 = asTransferAllocationId('alloc-1');
const ALLOC_2 = asTransferAllocationId('alloc-2');
const MANIFEST_1 = asDispatchManifestId('mf-p377-001');
const RECON_1 = asTransferReconciliationId('recon-p377-001');

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_RCV,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['warehouse_receiver', 'quality_inspector'],
    permissions: [
      TRANSFER_PERMISSIONS.RECEIVE,
      CUSTODY_PERMISSIONS.INSPECT,
      CUSTODY_PERMISSIONS.QUARANTINE,
    ] as readonly PermissionCode[],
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

function makeInTransitTransfer(options?: {
  readonly tenantId?: TenantId;
  readonly batch1Qty?: string;
  readonly batch2Qty?: string;
  readonly includeSecondBatch?: boolean;
}): TransferAggregate {
  const tenantId = options?.tenantId ?? TENANT_A;
  const q1 = options?.batch1Qty ?? '5000';
  const q2 = options?.batch2Qty ?? '3000';
  const two = options?.includeSecondBatch === true;

  const totalLine1 = two ? (BigInt(q1) + BigInt(q2)).toString() : q1;

  const draftRes = createDraftTransfer({
    identity: {
      transferId: TRF_1,
      tenantId,
      transferCode: 'TRF-P377-001',
      sourceWarehouse: { tenantId, warehouseId: WH_SRC },
      destinationWarehouse: { tenantId, warehouseId: WH_DST },
      reason: 'Inter-warehouse replenishment',
      priority: TransferPriority.Normal,
      requiredDate: '2026-12-25',
      createdAt: '2026-12-22T08:00:00.000Z',
      createdBy: ACTOR_RCV,
    },
    lines: [
      { lineId: LINE_1, productId: PROD_1, baseUnitId: UNIT_1, requestedQty: totalLine1 },
    ],
  });
  assert.equal(draftRes.valid, true);
  let agg = draftRes.value;

  const sub = transitionTransferState(agg, {
    type: 'SUBMIT',
    commandId: asTransferCommandId('cmd-sub'),
    actorId: ACTOR_RCV,
    occurredAt: '2026-12-22T08:05:00.000Z',
    expectedRevision: 1,
  });
  assert.equal(sub.ok, true);
  agg = sub.aggregate;

  const app = transitionTransferState(agg, {
    type: 'APPROVE',
    commandId: asTransferCommandId('cmd-app'),
    actorId: ACTOR_RCV,
    occurredAt: '2026-12-22T08:10:00.000Z',
    expectedRevision: 2,
    evidence: {
      approvalRef: 'app-1',
      approvedBy: ACTOR_RCV,
      approvedAt: '2026-12-22T08:10:00.000Z',
      note: null,
    },
  });
  assert.equal(app.ok, true);
  agg = app.aggregate;

  const proposals = two
    ? [
        { trackingMode: 'batch_tracked' as const, allocationId: ALLOC_1, lineId: LINE_1, productId: PROD_1, batchId: BATCH_1, proposedQty: q1, isReservation: false as const, isStockCommitment: false as const },
        { trackingMode: 'batch_tracked' as const, allocationId: ALLOC_2, lineId: LINE_1, productId: PROD_1, batchId: BATCH_2, proposedQty: q2, isReservation: false as const, isStockCommitment: false as const },
      ]
    : [
        { trackingMode: 'batch_tracked' as const, allocationId: ALLOC_1, lineId: LINE_1, productId: PROD_1, batchId: BATCH_1, proposedQty: q1, isReservation: false as const, isStockCommitment: false as const },
      ];

  const alloc = transitionTransferState(agg, {
    type: 'ALLOCATE',
    commandId: asTransferCommandId('cmd-alloc'),
    actorId: ACTOR_RCV,
    occurredAt: '2026-12-22T08:15:00.000Z',
    expectedRevision: 3,
    evidence: {
      allocationRef: 'alloc-ref-1',
      preparedBy: ACTOR_RCV,
      preparedAt: '2026-12-22T08:15:00.000Z',
      fefoPlanRef: 'fefo-1',
      proposals,
    },
  });
  assert.equal(alloc.ok, true);
  agg = alloc.aggregate;

  const dispatchedLines = two
    ? [
        { trackingMode: 'batch_tracked' as const, lineId: LINE_1, productId: PROD_1, batchId: BATCH_1, dispatchedQty: q1 },
        { trackingMode: 'batch_tracked' as const, lineId: LINE_1, productId: PROD_1, batchId: BATCH_2, dispatchedQty: q2 },
      ]
    : [
        { trackingMode: 'batch_tracked' as const, lineId: LINE_1, productId: PROD_1, batchId: BATCH_1, dispatchedQty: q1 },
      ];

  const disp = transitionTransferState(agg, {
    type: 'CONFIRM_DISPATCH',
    commandId: asTransferCommandId('cmd-disp'),
    actorId: ACTOR_RCV,
    occurredAt: '2026-12-22T08:30:00.000Z',
    expectedRevision: 4,
    evidence: {
      manifestId: MANIFEST_1,
      dispatchedBy: ACTOR_RCV,
      dispatchedAt: '2026-12-22T08:30:00.000Z',
      dispatchedLines,
      ledgerTransactionRef: null,
      note: null,
    },
  });
  assert.equal(disp.ok, true);
  agg = disp.aggregate;

  const ho = transitionTransferState(agg, {
    type: 'CONFIRM_CUSTODY_HANDOVER',
    commandId: asTransferCommandId('cmd-ho'),
    actorId: ACTOR_RCV,
    occurredAt: '2026-12-22T09:00:00.000Z',
    expectedRevision: 5,
    evidence: {
      handoverRef: 'ho-1',
      manifestId: MANIFEST_1,
      custodianRef: asCustodianRefId('cust-drv-1'),
      custodianName: 'Driver One',
      confirmedBy: ACTOR_RCV,
      confirmedAt: '2026-12-22T09:00:00.000Z',
      expectedArrivalDate: '2026-12-23',
    },
  });
  assert.equal(ho.ok, true);
  assert.equal(ho.aggregate.status, TransferLifecycleStatus.InTransit);
  return ho.aggregate;
}

function makeBaseRequest(
  transfer: TransferAggregate,
  overrides?: Partial<ReceivingSessionRequest>,
): ReceivingSessionRequest {
  return {
    receivingSessionId: 'rcv-sess-1',
    receiptId: asTransferReceiptId('rcpt-1'),
    commandId: asTransferCommandId('cmd-rcv-1'),
    manifestId: MANIFEST_1,
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal(),
    tenantContext: makeTenantContext(TENANT_A),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T12:00:00.000Z',
    expectedRevision: transfer.revision,
    transfer,
    mode: 'final',
    note: null,
    reconciliationRef: RECON_1,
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
        acceptedQty: '5000',
        quarantinedQty: '0',
        rejectedOnArrivalQty: '0',
        inspectionOutcome: 'accepted',
        inspectionEvidenceRef: 'insp-ev-1',
      },
    ],
    ...overrides,
  };
}

function makePosition(batchId: typeof BATCH_1 = BATCH_1): CustodyPositionRef {
  return {
    trackingMode: 'batch_tracked',
    transferLineId: LINE_1,
    allocationId: ALLOC_1,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    batchId,
    expiryDate: '2027-06-30',
  };
}

function makeCustodyChain(tenantId: TenantId = TENANT_A): CustodyChainSnapshot {
  const pos = makePosition();
  const chainId = asCustodyChainId('chain-p377-1');
  const locOrigin = { kind: 'origin_warehouse' as const, warehouse: { tenantId, warehouseId: WH_SRC } };
  const locTransit = { kind: 'in_transit' as const, tenantId, transitRefId: 'tr-1' as never, manifestId: MANIFEST_1 };
  const custodian = {
    kind: 'assigned_driver' as const,
    tenantId,
    custodianRefId: asCustodianRefId('cust-drv-1'),
    actorId: ACTOR_RCV,
    displayName: 'Driver One',
    driverAssignmentRef: 'da-1',
  };
  return {
    chainId,
    tenantId,
    transferId: TRF_1,
    manifestId: MANIFEST_1,
    position: pos,
    quantity: '5000',
    currentStage: CustodyStage.InCarrierCustody,
    currentSequence: 1,
    currentLocation: locTransit,
    currentCustodian: custodian,
    currentVehicleRef: null,
    physicalHandoverProven: true,
    records: [
      {
        custodyRecordId: asCustodyRecordId('cr-1'),
        chainId,
        tenantId,
        transferId: TRF_1,
        manifestId: MANIFEST_1,
        position: pos,
        quantity: '5000',
        previousLocation: locOrigin,
        nextLocation: locTransit,
        previousCustodian: null,
        nextCustodian: custodian,
        vehicleRef: null,
        eventType: 'core.distribution.custody.physical_handover_to_carrier',
        custodyStage: CustodyStage.InCarrierCustody,
        physicalHandoverProven: true,
        actorId: ACTOR_RCV,
        evidenceRefs: [
          {
            evidenceId: asCustodyEvidenceId('ev-ho-1'),
            evidenceType: 'handover_receipt',
            referenceCode: 'HO-1',
            verifiedBy: ACTOR_RCV,
            verifiedAt: '2026-12-22T09:00:00.000Z',
          },
        ],
        occurredAt: '2026-12-22T09:00:00.000Z',
        recordedAt: '2026-12-22T09:00:00.000Z',
        sequence: 1,
        expectedPriorSequence: 0,
        supersedesRecordId: null,
        isPersisted: false,
        isCryptographicallyImmutable: false,
        isInventoryPosted: false,
      },
    ],
    isPersisted: false,
    isCryptographicallyImmutable: false,
    isInventoryPosted: false,
  };
}

// ---------------------------------------------------------------------------
// Test 1: Complete & Partial Receiving (Multi-Batch, Zero Mutation/Posting)
// ---------------------------------------------------------------------------

test('1 & 2: valid complete receiving and valid multi-batch partial receiving with zero inventory posting', () => {
  const t1 = makeInTransitTransfer();
  const snapshotBefore = JSON.stringify(t1);

  const complete = evaluateReceivingSession(makeBaseRequest(t1));
  assert.equal(complete.ok, true);
  assert.equal(complete.nextTransferStatus, TransferLifecycleStatus.Received);
  assert.equal(complete.totals.totalAcceptedQty, '5000');
  assert.equal(complete.totals.totalRemainingInTransitQty, '0');
  assert.equal(complete.isInventoryPosted, false);
  assert.equal(complete.receivingIsInventoryPosting, false);
  assert.equal(complete.stockMarkedAvailable, false);
  assert.equal(complete.ledgerPostingExecuted, false);
  assert.equal(complete.warehousePostingEnabled, false);
  assert.equal(complete.warehousePostingBlockedReason, InventoryErrorCode.WarehousePostingDisabled);
  assert.equal(complete.durableIdempotencyEnforced, false);
  assert.equal(complete.atomicityGuaranteed, false);
  assert.equal(complete.isProductionSafe, false);
  assert.equal(complete.quantityScale, QUANTITY_SCALE);
  assert.equal(JSON.stringify(t1), snapshotBefore, 'input aggregate must never be mutated');
  assert.equal(RECEIVING_DISCREPANCY_CATEGORIES.length, 10);
  assert.ok(UNRESOLVED_RECEIVING_OWNER_POLICIES.length > 0);

  // Multi-batch partial receiving across two distinct batches
  const t2 = makeInTransitTransfer({ includeSecondBatch: true, batch1Qty: '5000', batch2Qty: '3000' });
  const partial = evaluateReceivingSession(
    makeBaseRequest(t2, {
      mode: 'partial',
      reconciliationRef: null,
      lines: [
        {
          receiptLineId: 'rl-b1',
          lineId: LINE_1,
          sourceWarehouseId: WH_SRC,
          destinationWarehouseId: WH_DST,
          trackingMode: 'batch_tracked',
          productId: PROD_1,
          batchId: BATCH_1,
          expiryDate: '2027-06-30',
          acceptedQty: '2000',
          quarantinedQty: '0',
          rejectedOnArrivalQty: '0',
          inspectionOutcome: 'accepted',
          inspectionEvidenceRef: 'insp-b1',
        },
        {
          receiptLineId: 'rl-b2',
          lineId: LINE_1,
          sourceWarehouseId: WH_SRC,
          destinationWarehouseId: WH_DST,
          trackingMode: 'batch_tracked',
          productId: PROD_1,
          batchId: BATCH_2,
          expiryDate: '2027-09-30',
          acceptedQty: '3000',
          quarantinedQty: '0',
          rejectedOnArrivalQty: '0',
          inspectionOutcome: 'accepted',
          inspectionEvidenceRef: 'insp-b2',
        },
      ],
    }),
  );
  assert.equal(partial.ok, true);
  assert.equal(partial.nextTransferStatus, TransferLifecycleStatus.PartiallyReceived);
  assert.equal(partial.totals.totalDispatchedQty, '8000');
  assert.equal(partial.totals.totalObservedAccountedQty, '5000');
  assert.equal(partial.totals.totalRemainingInTransitQty, '3000');
  assert.equal(partial.lineVerifications.length, 2);
  assert.notEqual(partial.lineVerifications[0].batchId, partial.lineVerifications[1].batchId);
});

// ---------------------------------------------------------------------------
// Test 3, 4, 5, 6, 7: Quantity, Identity & Duplicate Protections
// ---------------------------------------------------------------------------

test('3, 4, 5, 6 & 7: rejects over-receiving, negative/invalid qty, wrong product/batch, missing batch, duplicate ref & duplicate batch line', () => {
  const t = makeInTransitTransfer();

  // 3. Greater than dispatched
  const over = evaluateReceivingSession(
    makeBaseRequest(t, {
      lines: [
        {
          ...makeBaseRequest(t).lines[0],
          acceptedQty: '5001',
        },
      ],
    }),
  );
  assert.equal(over.ok, false);
  assert.ok(over.issues.some((i) => i.code === ReceivingInspectionErrorCode.QuantityExceeded));

  // 4. Negative / floating-point / invalid quantity
  for (const badQty of ['-100', '10.5', 'abc', '']) {
    const bad = evaluateReceivingSession(
      makeBaseRequest(t, {
        lines: [{ ...makeBaseRequest(t).lines[0], acceptedQty: badQty }],
      }),
    );
    assert.equal(bad.ok, false, `must reject bad qty "${badQty}"`);
    assert.ok(bad.issues.some((i) => i.code === ReceivingInspectionErrorCode.QuantityInvalid));
  }

  // 5a. Wrong product
  const wrongProd = evaluateReceivingSession(
    makeBaseRequest(t, {
      lines: [{ ...makeBaseRequest(t).lines[0], productId: PROD_2 }],
    }),
  );
  assert.equal(wrongProd.ok, false);
  assert.ok(
    wrongProd.issues.some((i) => i.code === ReceivingInspectionErrorCode.ProductIdentityMismatch),
  );
  assert.ok(
    wrongProd.exceptions.some((e) => e.category === 'wrong_batch_or_product_identity'),
  );

  // 5b. Wrong batch
  const wrongBatch = evaluateReceivingSession(
    makeBaseRequest(t, {
      lines: [{ ...makeBaseRequest(t).lines[0], batchId: BATCH_WRONG }],
    }),
  );
  assert.equal(wrongBatch.ok, false);
  assert.ok(
    wrongBatch.issues.some((i) => i.code === ReceivingInspectionErrorCode.BatchIdentityMismatch),
  );

  // 5c. Missing batch on batch-tracked line
  const missingBatch = evaluateReceivingSession(
    makeBaseRequest(t, {
      lines: [{ ...makeBaseRequest(t).lines[0], batchId: null }],
    }),
  );
  assert.equal(missingBatch.ok, false);
  assert.ok(
    missingBatch.issues.some((i) => i.code === ReceivingInspectionErrorCode.MissingBatchIdentity),
  );
  assert.ok(missingBatch.exceptions.some((e) => e.category === 'missing_batch_identity'));

  // 6a. Duplicate receivingSessionId
  const dupSession = evaluateReceivingSession(
    makeBaseRequest(t, { existingReceivingSessionIds: ['rcv-sess-1'] }),
  );
  assert.equal(dupSession.ok, false);
  assert.ok(
    dupSession.issues.some((i) => i.code === ReceivingInspectionErrorCode.DuplicateReceivingRef),
  );

  // 6b. Duplicate receiptId
  const dupReceipt = evaluateReceivingSession(
    makeBaseRequest(t, { existingReceiptIds: [asTransferReceiptId('rcpt-1')] }),
  );
  assert.equal(dupReceipt.ok, false);
  assert.ok(
    dupReceipt.issues.some((i) => i.code === ReceivingInspectionErrorCode.DuplicateReceivingRef),
  );

  // 7. Duplicate batch receiving line (never merge silently)
  const dupBatchLine = evaluateReceivingSession(
    makeBaseRequest(t, {
      mode: 'partial',
      lines: [
        { ...makeBaseRequest(t).lines[0], receiptLineId: 'rl-a', acceptedQty: '2000' },
        { ...makeBaseRequest(t).lines[0], receiptLineId: 'rl-b', acceptedQty: '1000' },
      ],
    }),
  );
  assert.equal(dupBatchLine.ok, false);
  assert.ok(
    dupBatchLine.issues.some((i) => i.code === ReceivingInspectionErrorCode.DuplicateBatchLine),
  );
});

// ---------------------------------------------------------------------------
// Test 8, 9, 10, 11 & 19: Exceptions, Expiry Policy & Unresolved Visibility
// ---------------------------------------------------------------------------

test('8, 9, 10, 11 & 19: classifies shortage, excess, damage, expired, near-expiry & blocks auto-resolution / premature finalization', () => {
  const t = makeInTransitTransfer();

  // 8, 9, 10 & 19: Shortage + isolated excess + damage + other discrepancy
  const withDisc = evaluateReceivingSession(
    makeBaseRequest(t, {
      mode: 'partial',
      lines: [
        {
          ...makeBaseRequest(t).lines[0],
          acceptedQty: '3500',
          quarantinedQty: '500',
          rejectedOnArrivalQty: '0',
          shortageQty: '1000',
          excessQty: '250',
          inspectionOutcome: 'accepted_with_discrepancy',
          exceptions: [
            {
              exceptionId: 'exc-dmg-1',
              category: 'damaged_stock',
              affectedQty: '500',
              evidenceRef: 'photo-dmg-1',
              reason: 'Water-stained outer bags',
            },
            {
              exceptionId: 'exc-other-1',
              category: 'other_documented_discrepancy',
              affectedQty: '0',
              evidenceRef: 'note-1',
              reason: 'Missing seal tag on pallet 2',
            },
          ],
        },
      ],
    }),
  );
  assert.equal(withDisc.ok, true);
  assert.equal(withDisc.totals.totalShortageQty, '1000');
  assert.equal(withDisc.totals.totalExcessIsolatedQty, '250');
  assert.equal(withDisc.totals.totalQuarantinedQty, '500');
  assert.equal(withDisc.shortageAutoResolved, false);
  assert.equal(withDisc.excessAutoResolved, false);
  assert.equal(withDisc.quarantinedStockAvailable, false);
  assert.ok(withDisc.exceptions.some((e) => e.category === 'shortage'));
  assert.ok(withDisc.exceptions.some((e) => e.category === 'excess'));
  assert.ok(withDisc.exceptions.some((e) => e.category === 'damaged_stock'));
  assert.ok(withDisc.exceptions.some((e) => e.category === 'quarantined_stock'));
  assert.ok(withDisc.exceptions.some((e) => e.category === 'other_documented_discrepancy'));
  assert.ok(withDisc.exceptions.every((e) => e.availableForStock === false && e.autoResolved === false));

  // Attempting auto-resolve shortage/excess is strictly blocked
  const autoResolveAttempt = evaluateReceivingSession(
    makeBaseRequest(t, {
      mode: 'partial',
      lines: [
        {
          ...makeBaseRequest(t).lines[0],
          acceptedQty: '4000',
          shortageQty: '1000',
          attemptAutoResolve: true,
        },
      ],
    }),
  );
  assert.equal(autoResolveAttempt.ok, false);
  assert.ok(
    autoResolveAttempt.issues.some((i) => i.code === ReceivingInspectionErrorCode.AutoResolutionForbidden),
  );

  // Attempting finalization with unresolved discrepancies + claimAllResolved=true is blocked
  const prematureFinal = evaluateReceivingSession(
    makeBaseRequest(t, {
      mode: 'final',
      claimAllResolved: true,
      lines: [
        {
          ...makeBaseRequest(t).lines[0],
          acceptedQty: '4500',
          quarantinedQty: '500',
        },
      ],
    }),
  );
  assert.equal(prematureFinal.ok, false);
  assert.ok(
    prematureFinal.issues.some((i) => i.code === ReceivingInspectionErrorCode.UnresolvedDiscrepancy),
  );

  // 11a. Expired stock rejected if accepted
  const expiredAccepted = evaluateReceivingSession(
    makeBaseRequest(t, {
      expiryPolicy: {
        businessDate: '2026-12-22',
        boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: null,
      },
      lines: [
        {
          ...makeBaseRequest(t).lines[0],
          expiryDate: '2026-12-20',
          acceptedQty: '5000',
        },
      ],
    }),
  );
  assert.equal(expiredAccepted.ok, false);
  assert.ok(
    expiredAccepted.issues.some((i) => i.code === ReceivingInspectionErrorCode.ExpiredStock),
  );
  assert.ok(expiredAccepted.exceptions.some((e) => e.category === 'expired_stock'));
  assert.equal(expiredAccepted.lineVerifications[0].expiryClassification, ExpiryClassification.Expired);

  // 11b. Unconfigured near-expiry threshold preserves unresolved policy (never invents threshold)
  const unconfPolicy = evaluateReceivingSession(
    makeBaseRequest(t, {
      expiryPolicy: {
        businessDate: '2026-12-22',
        boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: null,
      },
      lines: [
        {
          ...makeBaseRequest(t).lines[0],
          expiryDate: '2027-01-05',
          acceptedQty: '5000',
        },
      ],
    }),
  );
  assert.equal(unconfPolicy.ok, true);
  assert.equal(unconfPolicy.lineVerifications[0].expiryClassification, 'unconfigured_policy');
  assert.ok(
    unconfPolicy.issues.some((i) => i.code === ReceivingInspectionErrorCode.ExpiryPolicyMissing),
  );

  // 11c. Near-expiry classified when caller provides verified policy threshold
  const nearExpiry = evaluateReceivingSession(
    makeBaseRequest(t, {
      mode: 'partial',
      expiryPolicy: {
        businessDate: '2026-12-22',
        boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: 30,
      },
      lines: [
        {
          ...makeBaseRequest(t).lines[0],
          expiryDate: '2027-01-05',
          acceptedQty: '2000',
          quarantinedQty: '0',
          inspectionOutcome: 'accepted_with_discrepancy',
        },
      ],
    }),
  );
  assert.equal(nearExpiry.ok, true);
  assert.equal(nearExpiry.lineVerifications[0].expiryClassification, ExpiryClassification.NearExpiry);
  assert.ok(nearExpiry.exceptions.some((e) => e.category === 'near_expiry_stock'));
});

// ---------------------------------------------------------------------------
// Test 12, 13 & 17: Quarantine, Rejection, Reinspection & Contradictions
// ---------------------------------------------------------------------------

test('12, 13 & 17: quarantine and rejected stock never become available; blocks contradictory decisions & silent release', () => {
  const pos = makePosition();
  const initDisp = createInitialAllocationDisposition({
    tenantId: TENANT_A,
    transferId: TRF_1,
    manifestId: MANIFEST_1,
    position: pos,
    dispatchedQty: '5000',
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-init'),
      evidenceType: 'dispatch_manifest',
      referenceCode: 'DM-1',
      verifiedBy: ACTOR_RCV,
      verifiedAt: '2026-12-22T08:30:00.000Z',
    },
    actorId: ACTOR_RCV,
    occurredAt: '2026-12-22T08:30:00.000Z',
  });
  assert.equal(initDisp.valid, true);

  // 12. Quarantine move via canonical P3.7.2-B applyDispositionCommand
  const qRes = evaluateInspectionDecision({
    decisionId: 'insp-dec-q',
    transferId: TRF_1,
    receiptId: asTransferReceiptId('rcpt-1'),
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal({ actorId: ACTOR_INSP }),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T12:15:00.000Z',
    position: pos,
    inspectedQty: '5000',
    outcome: 'quarantined',
    acceptedQty: '0',
    quarantinedQty: '5000',
    rejectedQty: '0',
    pendingInspectionQty: '0',
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-grn-q'),
      evidenceType: 'receiving_grn',
      referenceCode: 'GRN-Q1',
      verifiedBy: ACTOR_INSP,
      verifiedAt: '2026-12-22T12:15:00.000Z',
    },
    reason: 'Suspected moisture exposure',
    dispositionSnapshot: initDisp.value,
    fromBucket: 'in_transit_unreceived',
    toBucket: 'quarantined',
  });
  assert.equal(qRes.ok, true);
  assert.equal(qRes.quarantinedStockAvailable, false);
  assert.equal(qRes.stockMarkedAvailable, false);
  assert.equal(qRes.availableQtyDelta, '0');
  assert.equal(qRes.isInventoryPosted, false);
  assert.equal(qRes.nextDispositionSnapshot?.buckets.quarantined, '5000');
  assert.equal(qRes.nextDispositionSnapshot?.sellableQtyEstablished, false);

  // Silent quarantine release is blocked
  const silentRel = evaluateInspectionDecision({
    decisionId: 'insp-dec-silent',
    transferId: TRF_1,
    receiptId: asTransferReceiptId('rcpt-1'),
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal({ actorId: ACTOR_INSP }),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T13:00:00.000Z',
    position: pos,
    inspectedQty: '5000',
    outcome: 'accepted',
    acceptedQty: '5000',
    quarantinedQty: '0',
    rejectedQty: '0',
    pendingInspectionQty: '0',
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-insp-bad'),
      evidenceType: 'inspection_report',
      referenceCode: 'IR-1',
      verifiedBy: ACTOR_INSP,
      verifiedAt: '2026-12-22T13:00:00.000Z',
    },
    reason: 'Attempting silent release',
    previousOutcome: 'quarantined',
    isReinspection: false,
  });
  assert.equal(silentRel.ok, false);
  assert.ok(
    silentRel.issues.some((i) => i.code === ReceivingInspectionErrorCode.AutoReleaseForbidden),
  );

  // Explicit reinspection with quarantine_notice is allowed (still non-available / non-posting)
  const reinsp = evaluateInspectionDecision({
    decisionId: 'insp-dec-reinsp',
    transferId: TRF_1,
    receiptId: asTransferReceiptId('rcpt-1'),
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal({ actorId: ACTOR_INSP }),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T14:00:00.000Z',
    position: pos,
    inspectedQty: '5000',
    outcome: 'accepted',
    acceptedQty: '5000',
    quarantinedQty: '0',
    rejectedQty: '0',
    pendingInspectionQty: '0',
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-qn-rel'),
      evidenceType: 'quarantine_notice',
      referenceCode: 'QN-REL-1',
      verifiedBy: ACTOR_INSP,
      verifiedAt: '2026-12-22T14:00:00.000Z',
    },
    reason: 'Lab test passed after explicit reinspection',
    previousOutcome: 'quarantined',
    isReinspection: true,
    dispositionSnapshot: qRes.nextDispositionSnapshot,
    fromBucket: 'quarantined',
    toBucket: 'accepted',
  });
  assert.equal(reinsp.ok, true);
  assert.equal(reinsp.quarantineAutoReleased, false);
  assert.equal(reinsp.stockMarkedAvailable, false);
  assert.equal(reinsp.isInventoryPosted, false);
  assert.equal(reinsp.nextDispositionSnapshot?.sellableQtyEstablished, false);

  // 13. Rejected stock prevents availability & blocks contradictory transition
  const rej = evaluateInspectionDecision({
    decisionId: 'insp-dec-rej',
    transferId: TRF_1,
    receiptId: asTransferReceiptId('rcpt-1'),
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal({ actorId: ACTOR_INSP }),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T12:20:00.000Z',
    position: pos,
    inspectedQty: '1000',
    outcome: 'rejected',
    acceptedQty: '0',
    quarantinedQty: '0',
    rejectedQty: '1000',
    pendingInspectionQty: '0',
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-rej'),
      evidenceType: 'inspection_report',
      referenceCode: 'IR-REJ-1',
      verifiedBy: ACTOR_INSP,
      verifiedAt: '2026-12-22T12:20:00.000Z',
    },
    reason: 'Damaged beyond salvage',
  });
  assert.equal(rej.ok, true);
  assert.equal(rej.rejectedStockAvailable, false);
  assert.equal(rej.availableQtyDelta, '0');

  // 17. Contradictory outcomes rejected
  const reopenRej = evaluateInspectionDecision({
    decisionId: 'insp-dec-contradict-1',
    transferId: TRF_1,
    receiptId: asTransferReceiptId('rcpt-1'),
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal({ actorId: ACTOR_INSP }),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T15:00:00.000Z',
    position: pos,
    inspectedQty: '1000',
    outcome: 'accepted',
    acceptedQty: '1000',
    quarantinedQty: '0',
    rejectedQty: '0',
    pendingInspectionQty: '0',
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-rej-2'),
      evidenceType: 'inspection_report',
      referenceCode: 'IR-2',
      verifiedBy: ACTOR_INSP,
      verifiedAt: '2026-12-22T15:00:00.000Z',
    },
    reason: 'Contradicting prior rejection',
    previousOutcome: 'rejected',
  });
  assert.equal(reopenRej.ok, false);
  assert.ok(
    reopenRej.issues.some((i) => i.code === ReceivingInspectionErrorCode.ContradictoryInspection),
  );

  const accWithDiscRef = evaluateInspectionDecision({
    decisionId: 'insp-dec-contradict-2',
    transferId: TRF_1,
    receiptId: asTransferReceiptId('rcpt-1'),
    tenantId: TENANT_A,
    destinationWarehouseId: WH_DST,
    principal: makePrincipal({ actorId: ACTOR_INSP }),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    occurredAt: '2026-12-22T15:00:00.000Z',
    position: pos,
    inspectedQty: '1000',
    outcome: 'accepted',
    acceptedQty: '1000',
    quarantinedQty: '0',
    rejectedQty: '0',
    pendingInspectionQty: '0',
    discrepancyRefs: ['exc-1'],
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-acc-bad'),
      evidenceType: 'inspection_report',
      referenceCode: 'IR-3',
      verifiedBy: ACTOR_INSP,
      verifiedAt: '2026-12-22T15:00:00.000Z',
    },
    reason: 'Clean accepted with open discrepancy ref',
  });
  assert.equal(accWithDiscRef.ok, false);
  assert.ok(
    accWithDiscRef.issues.some((i) => i.code === ReceivingInspectionErrorCode.ContradictoryInspection),
  );
});

// ---------------------------------------------------------------------------
// Test 14, 15, 16 & 18: Security, Tenant Isolation, Warehouse & Stale State
// ---------------------------------------------------------------------------

test('14, 15, 16 & 18: denies unauthorized receiver, AI actor, MW-GAP-10 unavailable, cross-tenant, wrong warehouse & stale state', () => {
  const t = makeInTransitTransfer();

  // 14a. Missing permission
  const noPerm = evaluateReceivingSession(
    makeBaseRequest(t, {
      principal: makePrincipal({ actorId: ACTOR_NO_PERM, permissions: [] }),
    }),
  );
  assert.equal(noPerm.ok, false);
  assert.ok(noPerm.issues.some((i) => i.code === ReceivingInspectionErrorCode.Unauthorized));

  // 14b. AI actor denied
  const aiRes = evaluateReceivingSession(
    makeBaseRequest(t, {
      principal: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    }),
  );
  assert.equal(aiRes.ok, false);
  assert.ok(aiRes.issues.some((i) => i.code === ReceivingInspectionErrorCode.Unauthorized));

  // 14c. MW-GAP-10 unavailable grant fails closed
  const mwGap = evaluateReceivingSession(
    makeBaseRequest(t, {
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
  assert.equal(mwGap.ok, false);
  assert.ok(
    mwGap.issues.some((i) => i.code === ReceivingInspectionErrorCode.WarehouseAccessDenied),
  );

  // 15a. Cross-tenant transfer
  const otherTenantTransfer = makeInTransitTransfer({ tenantId: TENANT_B });
  const xTenantTrf = evaluateReceivingSession(
    makeBaseRequest(otherTenantTransfer, { tenantId: TENANT_A }),
  );
  assert.equal(xTenantTrf.ok, false);
  assert.ok(xTenantTrf.issues.some((i) => i.code === ReceivingInspectionErrorCode.TenantMismatch));

  // 15b. Cross-tenant custody chain
  const xTenantCustody = evaluateReceivingSession(
    makeBaseRequest(t, { custodyChains: [makeCustodyChain(TENANT_B)] }),
  );
  assert.equal(xTenantCustody.ok, false);
  assert.ok(
    xTenantCustody.issues.some((i) => i.code === ReceivingInspectionErrorCode.TenantMismatch),
  );

  // 16. Invalid destination warehouse identity (caller has allowlist for WH_OTHER, so mismatch check runs)
  const badWh = evaluateReceivingSession(
    makeBaseRequest(t, {
      destinationWarehouseId: WH_OTHER,
      warehouseAccessGrant: makeGrant([WH_SRC, WH_DST, WH_OTHER]),
    }),
  );
  assert.equal(badWh.ok, false);
  assert.ok(
    badWh.issues.some((i) => i.code === ReceivingInspectionErrorCode.WarehouseMismatch),
  );

  // 18a. Stale transfer revision
  const staleRev = evaluateReceivingSession(
    makeBaseRequest(t, { expectedRevision: t.revision - 1 }),
  );
  assert.equal(staleRev.ok, false);
  assert.ok(staleRev.issues.some((i) => i.code === ReceivingInspectionErrorCode.StaleRevision));

  // 18b. Invalid transfer lifecycle state (DRAFT)
  const draft = createDraftTransfer({
    identity: t.identity,
    lines: t.lines,
  });
  assert.equal(draft.valid, true);
  const draftRcv = evaluateReceivingSession(
    makeBaseRequest(draft.value, { expectedRevision: draft.value.revision }),
  );
  assert.equal(draftRcv.ok, false);
  assert.ok(
    draftRcv.issues.some((i) => i.code === ReceivingInspectionErrorCode.InvalidTransferState),
  );
});

// ---------------------------------------------------------------------------
// Test 20: Receiving Reconciliation, Conservation, Provenance & BigInt Exactness
// ---------------------------------------------------------------------------

test('20: reconciliation preserves exact BigInt conservation (including > MAX_SAFE_INTEGER), isolates excess & separates provenance', () => {
  const bigB1 = '9007199254740995001';
  const bigB2 = '3000';
  const t = makeInTransitTransfer({ includeSecondBatch: true, batch1Qty: bigB1, batch2Qty: bigB2 });

  const s1 = evaluateReceivingSession(
    makeBaseRequest(t, {
      mode: 'partial',
      reconciliationRef: null,
      lines: [
        {
          receiptLineId: 'rl-big-1',
          lineId: LINE_1,
          sourceWarehouseId: WH_SRC,
          destinationWarehouseId: WH_DST,
          trackingMode: 'batch_tracked',
          productId: PROD_1,
          batchId: BATCH_1,
          expiryDate: '2027-06-30',
          acceptedQty: '9007199254740994001',
          quarantinedQty: '1000',
          rejectedOnArrivalQty: '0',
          excessQty: '500',
          inspectionOutcome: 'accepted_with_discrepancy',
          inspectionEvidenceRef: 'insp-big-1',
          discrepancyRefs: [asTransferDiscrepancyId('disc-big-1')],
        },
        {
          receiptLineId: 'rl-big-2',
          lineId: LINE_1,
          sourceWarehouseId: WH_SRC,
          destinationWarehouseId: WH_DST,
          trackingMode: 'batch_tracked',
          productId: PROD_1,
          batchId: BATCH_2,
          expiryDate: '2027-09-30',
          acceptedQty: '1000',
          quarantinedQty: '0',
          rejectedOnArrivalQty: '500',
          pendingInspectionQty: '500',
          inspectionOutcome: 'pending_inspection',
          inspectionEvidenceRef: 'insp-big-2',
        },
      ],
    }),
  );
  assert.equal(s1.ok, true);

  const pos1 = makePosition(BATCH_1);
  const pos2: CustodyPositionRef = {
    trackingMode: 'batch_tracked',
    transferLineId: LINE_1,
    allocationId: ALLOC_2,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    batchId: BATCH_2,
    expiryDate: '2027-09-30',
  };
  const d1 = createInitialAllocationDisposition({
    tenantId: TENANT_A,
    transferId: TRF_1,
    manifestId: MANIFEST_1,
    position: pos1,
    dispatchedQty: bigB1,
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-d1-big'),
      evidenceType: 'dispatch_manifest',
      referenceCode: 'DM-BIG',
      verifiedBy: ACTOR_RCV,
      verifiedAt: '2026-12-22T08:30:00.000Z',
    },
    actorId: ACTOR_RCV,
    occurredAt: '2026-12-22T08:30:00.000Z',
  });
  const d2 = createInitialAllocationDisposition({
    tenantId: TENANT_A,
    transferId: TRF_1,
    manifestId: MANIFEST_1,
    position: pos2,
    dispatchedQty: bigB2,
    evidenceRef: {
      evidenceId: asCustodyEvidenceId('ev-d2-big'),
      evidenceType: 'dispatch_manifest',
      referenceCode: 'DM-BIG',
      verifiedBy: ACTOR_RCV,
      verifiedAt: '2026-12-22T08:30:00.000Z',
    },
    actorId: ACTOR_RCV,
    occurredAt: '2026-12-22T08:30:00.000Z',
  });
  assert.equal(d1.valid, true);
  assert.equal(d2.valid, true);
  const ch1: CustodyChainSnapshot = {
    ...makeCustodyChain(TENANT_A),
    position: pos1,
    quantity: bigB1,
    records: [{ ...makeCustodyChain(TENANT_A).records[0], position: pos1, quantity: bigB1 }],
  };
  const ch2: CustodyChainSnapshot = {
    ...makeCustodyChain(TENANT_A),
    chainId: asCustodyChainId('chain-p377-2'),
    position: pos2,
    quantity: bigB2,
    records: [
      {
        ...makeCustodyChain(TENANT_A).records[0],
        custodyRecordId: asCustodyRecordId('cr-2'),
        chainId: asCustodyChainId('chain-p377-2'),
        position: pos2,
        quantity: bigB2,
      },
    ],
  };

  const report = reconcileReceivingAndExceptions({
    transfer: t,
    custodyChains: [ch1, ch2],
    dispositions: [d1.value, d2.value],
    receivingSessions: [s1],
  });

  assert.equal(report.conservationVerified, true);
  assert.equal(report.status, 'discrepancy_detected');
  assert.equal(report.totals.dispatchedQty, '9007199254740998001');
  assert.equal(report.totals.receivedAccountedQty, '9007199254740997001');
  assert.equal(report.totals.acceptedQty, '9007199254740995001');
  assert.equal(report.totals.quarantinedQty, '1000');
  assert.equal(report.totals.rejectedOnArrivalQty, '500');
  assert.equal(report.totals.pendingInspectionQty, '500');
  assert.equal(report.totals.remainingInTransitQty, '1000');
  assert.equal(report.totals.excessIsolatedQty, '500');
  assert.equal(report.exceptionsByCategory.quarantined_stock, 1);
  assert.equal(report.exceptionsByCategory.excess, 1);
  assert.equal(report.exceptionsByCategory.unresolved_inspection, 1);
  assert.equal(report.isInventoryPosted, false);
  assert.equal(report.stockMarkedAvailable, false);
  assert.equal(report.sellableAvailabilityEstablished, false);
  assert.equal(report.warehousePostingBlockedReason, InventoryErrorCode.WarehousePostingDisabled);
  assert.ok(report.provenance.verifiedEvidence.length > 0);
  assert.ok(report.provenance.callerAssumptions.length > 0);

  // Duplicate session detected by reconciliation
  const dupReport = reconcileReceivingAndExceptions({
    transfer: t,
    custodyChains: [],
    dispositions: [],
    receivingSessions: [s1, s1],
  });
  assert.equal(dupReport.duplicateOrContradictoryDetected, true);
  assert.equal(dupReport.status, 'discrepancy_detected');
});
