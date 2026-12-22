import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
  asBatchId,
  asCustodianRefId,
  asDispatchManifestId,
  asInventoryTransactionId,
  asProductId,
  asTransferAllocationId,
  asTransferCommandId,
  asTransferDiscrepancyId,
  asTransferId,
  asTransferLineId,
  asTransferReceiptId,
  asTransferReconciliationId,
  asUnitId,
  asWarehouseId,
  createDraftTransfer,
  getAllowedTransferCommands,
  isPreDispatchTransferStatus,
  isTerminalTransferStatus,
  TRANSFER_ALLOWED_TRANSITIONS,
  TRANSFER_EVENT_TYPES,
  TRANSFER_PERMISSIONS,
  TransferErrorCode,
  TransferLifecycleStatus,
  TransferPriority,
  transitionTransferState,
  type TenantId,
  type TransferAggregate,
  type TransferCommand,
  type TransferCommandType,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const WH_SRC = asWarehouseId('wh-khi-01');
const WH_DST = asWarehouseId('wh-lhr-02');
const PROD_1 = asProductId('prod-100');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('batch-2027-a');
const BATCH_2 = asBatchId('batch-2027-b');
const LINE_1 = asTransferLineId('tline-1');
const LINE_2 = asTransferLineId('tline-2');
const MANIFEST_1 = asDispatchManifestId('man-001');
const MANIFEST_WRONG = asDispatchManifestId('man-999');
const DISC_1 = asTransferDiscrepancyId('disc-dmg-01');
const DISC_2 = asTransferDiscrepancyId('disc-exp-02');

function makeDraft(
  overrides: Partial<{
    readonly sourceWarehouseId: ReturnType<typeof asWarehouseId>;
    readonly destinationWarehouseId: ReturnType<typeof asWarehouseId>;
    readonly destinationTenantId: TenantId;
    readonly lines: readonly {
      readonly lineId: ReturnType<typeof asTransferLineId>;
      readonly productId: ReturnType<typeof asProductId>;
      readonly baseUnitId: ReturnType<typeof asUnitId>;
      readonly requestedQty: string;
    }[];
  }> = {},
): TransferAggregate {
  const res = createDraftTransfer({
    identity: {
      transferId: asTransferId('trf-001'),
      tenantId: TENANT_A,
      transferCode: 'TRF-KHI-LHR-001',
      sourceWarehouse: { tenantId: TENANT_A, warehouseId: overrides.sourceWarehouseId ?? WH_SRC },
      destinationWarehouse: {
        tenantId: overrides.destinationTenantId ?? TENANT_A,
        warehouseId: overrides.destinationWarehouseId ?? WH_DST,
      },
      reason: 'Regional replenishment balancing',
      priority: TransferPriority.Normal,
      requiredDate: '2027-01-15',
      createdAt: '2026-12-21T10:00:00.000Z',
      createdBy: 'user-planner',
    },
    lines: overrides.lines ?? [
      {
        lineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        requestedQty: '9007199254740993', // > Number.MAX_SAFE_INTEGER
      },
    ],
  });
  assert.equal(res.valid, true);
  return res.value;
}

function mustTransition(agg: TransferAggregate, cmd: TransferCommand): TransferAggregate {
  const res = transitionTransferState(agg, cmd);
  assert.equal(res.ok, true, res.ok ? '' : `Expected ok, got ${res.code}: ${res.message}`);
  assert.equal(res.isInventoryPosted, false);
  assert.equal(res.hasPersistedReservation, false);
  assert.equal(res.idempotencyEnforced, false);
  return res.aggregate;
}

function makeApproveCmd(expectedRevision: number): TransferCommand {
  return {
    type: 'APPROVE',
    commandId: asTransferCommandId('cmd-approve'),
    actorId: 'user-approver',
    occurredAt: '2026-12-21T10:10:00.000Z',
    expectedRevision,
    evidence: {
      approvalRef: 'apr-001',
      approvedBy: 'user-approver',
      approvedAt: '2026-12-21T10:10:00.000Z',
      note: 'Approved for dispatch prep',
    },
  };
}

function makeAllocateCmd(expectedRevision: number): TransferCommand {
  return {
    type: 'ALLOCATE',
    commandId: asTransferCommandId('cmd-allocate'),
    actorId: 'user-planner',
    occurredAt: '2026-12-21T10:20:00.000Z',
    expectedRevision,
    evidence: {
      allocationRef: 'alloc-001',
      preparedBy: 'user-planner',
      preparedAt: '2026-12-21T10:20:00.000Z',
      fefoPlanRef: 'fefo-plan-001',
      proposals: [
        {
          trackingMode: 'batch_tracked',
          allocationId: asTransferAllocationId('talloc-1'),
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          proposedQty: '9007199254740993',
          isReservation: false,
          isStockCommitment: false,
        },
      ],
    },
  };
}

function makeDispatchCmd(expectedRevision: number): TransferCommand {
  return {
    type: 'CONFIRM_DISPATCH',
    commandId: asTransferCommandId('cmd-dispatch'),
    actorId: 'user-dispatcher',
    occurredAt: '2026-12-21T11:00:00.000Z',
    expectedRevision,
    evidence: {
      manifestId: MANIFEST_1,
      dispatchedBy: 'user-dispatcher',
      dispatchedAt: '2026-12-21T11:00:00.000Z',
      dispatchedLines: [
        {
          trackingMode: 'batch_tracked',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          dispatchedQty: '9007199254740993',
        },
      ],
      ledgerTransactionRef: asInventoryTransactionId('inv-tx-future-001'),
      note: 'Manifest finalized; awaiting carrier handover',
    },
  };
}

function makeHandoverCmd(
  expectedRevision: number,
  manifestId = MANIFEST_1,
): TransferCommand {
  return {
    type: 'CONFIRM_CUSTODY_HANDOVER',
    commandId: asTransferCommandId('cmd-handover'),
    actorId: 'user-gate',
    occurredAt: '2026-12-21T11:30:00.000Z',
    expectedRevision,
    evidence: {
      handoverRef: 'hov-001',
      manifestId,
      custodianRef: asCustodianRefId('cust-driver-07'),
      custodianName: 'Muhammad Ali',
      confirmedBy: 'user-gate',
      confirmedAt: '2026-12-21T11:30:00.000Z',
      expectedArrivalDate: '2026-12-23',
    },
  };
}

function advanceToStatus(target: TransferLifecycleStatus): TransferAggregate {
  let agg = makeDraft();
  if (target === TransferLifecycleStatus.Draft) return agg;
  agg = mustTransition(agg, {
    type: 'SUBMIT',
    commandId: asTransferCommandId('cmd-submit'),
    actorId: 'user-planner',
    occurredAt: '2026-12-21T10:05:00.000Z',
    expectedRevision: agg.revision,
  });
  if (target === TransferLifecycleStatus.Submitted) return agg;
  if (target === TransferLifecycleStatus.Rejected) {
    return mustTransition(agg, {
      type: 'REJECT',
      commandId: asTransferCommandId('cmd-reject'),
      actorId: 'user-approver',
      occurredAt: '2026-12-21T10:12:00.000Z',
      expectedRevision: agg.revision,
      evidence: {
        rejectionRef: 'rej-001',
        rejectedBy: 'user-approver',
        rejectedAt: '2026-12-21T10:12:00.000Z',
        reason: 'Insufficient budget approval',
      },
    });
  }
  if (target === TransferLifecycleStatus.Cancelled) {
    return mustTransition(agg, {
      type: 'CANCEL',
      commandId: asTransferCommandId('cmd-cancel'),
      actorId: 'user-planner',
      occurredAt: '2026-12-21T10:12:00.000Z',
      expectedRevision: agg.revision,
      evidence: {
        cancellationRef: 'can-001',
        cancelledBy: 'user-planner',
        cancelledAt: '2026-12-21T10:12:00.000Z',
        reason: 'Demand shifted',
      },
    });
  }
  agg = mustTransition(agg, makeApproveCmd(agg.revision));
  if (target === TransferLifecycleStatus.Approved) return agg;
  agg = mustTransition(agg, makeAllocateCmd(agg.revision));
  if (target === TransferLifecycleStatus.Allocated) return agg;
  agg = mustTransition(agg, makeDispatchCmd(agg.revision));
  if (target === TransferLifecycleStatus.Dispatched) return agg;
  agg = mustTransition(agg, makeHandoverCmd(agg.revision));
  if (target === TransferLifecycleStatus.InTransit) return agg;
  agg = mustTransition(agg, {
    type: 'RECORD_PARTIAL_RECEIPT',
    commandId: asTransferCommandId('cmd-rcpt-1'),
    actorId: 'user-receiver',
    occurredAt: '2026-12-23T09:00:00.000Z',
    expectedRevision: agg.revision,
    evidence: {
      receiptId: asTransferReceiptId('rcpt-001'),
      manifestId: MANIFEST_1,
      receivedBy: 'user-receiver',
      receivedAt: '2026-12-23T09:00:00.000Z',
      lines: [
        {
          trackingMode: 'batch_tracked',
          receiptLineId: 'rl-1',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          acceptedQty: '4000000000000000',
          quarantinedQty: '0',
          rejectedOnArrivalQty: '0',
          discrepancyRefs: [],
        },
      ],
      note: 'First truck arrived',
    },
  });
  if (target === TransferLifecycleStatus.PartiallyReceived) return agg;
  return mustTransition(agg, {
    type: 'CONFIRM_FINAL_RECEIPT',
    commandId: asTransferCommandId('cmd-rcpt-final'),
    actorId: 'user-receiver',
    occurredAt: '2026-12-23T14:00:00.000Z',
    expectedRevision: agg.revision,
    evidence: {
      receiptId: asTransferReceiptId('rcpt-002'),
      manifestId: MANIFEST_1,
      receivedBy: 'user-receiver',
      receivedAt: '2026-12-23T14:00:00.000Z',
      lines: [
        {
          trackingMode: 'batch_tracked',
          receiptLineId: 'rl-2',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          acceptedQty: '5007199254740990',
          quarantinedQty: '2',
          rejectedOnArrivalQty: '1',
          discrepancyRefs: [DISC_1],
        },
      ],
      note: 'Second truck arrived with 3 scaled units under inspection/damage',
    },
    reconciliation: {
      reconciliationRef: asTransferReconciliationId('recon-001'),
      approvedBy: 'user-manager',
      approvedAt: '2026-12-23T15:00:00.000Z',
      resolvedDiscrepancyRefs: [DISC_1],
      unresolvedDiscrepancyCount: 0,
      allDispatchedQtyAccounted: true,
      note: 'Damage claim approved and documented',
    },
  });
}

function makeSampleCommand(type: TransferCommandType, expectedRevision: number): TransferCommand {
  switch (type) {
    case 'SUBMIT':
      return {
        type: 'SUBMIT',
        commandId: asTransferCommandId('cmd-s'),
        actorId: 'user-a',
        occurredAt: '2026-12-21T12:00:00.000Z',
        expectedRevision,
      };
    case 'APPROVE':
      return makeApproveCmd(expectedRevision);
    case 'REJECT':
      return {
        type: 'REJECT',
        commandId: asTransferCommandId('cmd-r'),
        actorId: 'user-a',
        occurredAt: '2026-12-21T12:00:00.000Z',
        expectedRevision,
        evidence: {
          rejectionRef: 'rej-x',
          rejectedBy: 'user-a',
          rejectedAt: '2026-12-21T12:00:00.000Z',
          reason: 'Rejected',
        },
      };
    case 'ALLOCATE':
      return makeAllocateCmd(expectedRevision);
    case 'CONFIRM_DISPATCH':
      return makeDispatchCmd(expectedRevision);
    case 'CONFIRM_CUSTODY_HANDOVER':
      return makeHandoverCmd(expectedRevision);
    case 'RECORD_PARTIAL_RECEIPT':
      return {
        type: 'RECORD_PARTIAL_RECEIPT',
        commandId: asTransferCommandId('cmd-pr'),
        actorId: 'user-a',
        occurredAt: '2026-12-21T12:00:00.000Z',
        expectedRevision,
        evidence: {
          receiptId: asTransferReceiptId('rcpt-x'),
          manifestId: MANIFEST_1,
          receivedBy: 'user-a',
          receivedAt: '2026-12-21T12:00:00.000Z',
          lines: [
            {
              trackingMode: 'batch_tracked',
              receiptLineId: 'rl-x',
              lineId: LINE_1,
              productId: PROD_1,
              batchId: BATCH_1,
              acceptedQty: '100',
              quarantinedQty: '0',
              rejectedOnArrivalQty: '0',
              discrepancyRefs: [],
            },
          ],
          note: null,
        },
      };
    case 'CONFIRM_FINAL_RECEIPT':
      return {
        type: 'CONFIRM_FINAL_RECEIPT',
        commandId: asTransferCommandId('cmd-fr'),
        actorId: 'user-a',
        occurredAt: '2026-12-21T12:00:00.000Z',
        expectedRevision,
        evidence: {
          receiptId: asTransferReceiptId('rcpt-final-x'),
          manifestId: MANIFEST_1,
          receivedBy: 'user-a',
          receivedAt: '2026-12-21T12:00:00.000Z',
          lines: [
            {
              trackingMode: 'batch_tracked',
              receiptLineId: 'rl-fx',
              lineId: LINE_1,
              productId: PROD_1,
              batchId: BATCH_1,
              acceptedQty: '9007199254740993',
              quarantinedQty: '0',
              rejectedOnArrivalQty: '0',
              discrepancyRefs: [],
            },
          ],
          note: null,
        },
        reconciliation: {
          reconciliationRef: asTransferReconciliationId('recon-x'),
          approvedBy: 'user-mgr',
          approvedAt: '2026-12-21T12:05:00.000Z',
          resolvedDiscrepancyRefs: [],
          unresolvedDiscrepancyCount: 0,
          allDispatchedQtyAccounted: true,
          note: null,
        },
      };
    case 'CANCEL':
      return {
        type: 'CANCEL',
        commandId: asTransferCommandId('cmd-c'),
        actorId: 'user-a',
        occurredAt: '2026-12-21T12:00:00.000Z',
        expectedRevision,
        evidence: {
          cancellationRef: 'can-x',
          cancelledBy: 'user-a',
          cancelledAt: '2026-12-21T12:00:00.000Z',
          reason: 'Cancelled',
        },
      };
  }
}

test('1. every valid lifecycle transition executes deterministically with exact BigInt accounting', () => {
  const received = advanceToStatus(TransferLifecycleStatus.Received);
  assert.equal(received.status, TransferLifecycleStatus.Received);
  assert.equal(received.revision, 8);
  assert.equal(received.receipts.length, 2);
  assert.equal(received.evidence.approval?.approvalRef, 'apr-001');
  assert.equal(received.evidence.allocation?.fefoPlanRef, 'fefo-plan-001');
  assert.equal(received.evidence.dispatch?.manifestId, MANIFEST_1);
  assert.equal(received.evidence.custodyHandover?.custodianRef, asCustodianRefId('cust-driver-07'));
  assert.equal(received.evidence.reconciliation?.reconciliationRef, asTransferReconciliationId('recon-001'));
  assert.equal(received.lastTransition?.toStatus, TransferLifecycleStatus.Received);
  assert.equal(received.lastTransition?.fromRevision, 7);
  assert.equal(received.lastTransition?.toRevision, 8);

  // Direct IN_TRANSIT -> RECEIVED (single full receipt)
  const inTransit = advanceToStatus(TransferLifecycleStatus.InTransit);
  const directReceived = transitionTransferState(
    inTransit,
    makeSampleCommand('CONFIRM_FINAL_RECEIPT', inTransit.revision),
  );
  assert.equal(directReceived.ok, true);
  assert.equal(directReceived.aggregate.status, TransferLifecycleStatus.Received);
  assert.equal(directReceived.eventType, TRANSFER_EVENT_TYPES.RECEIVED);

  // Multiple partial receipts (PARTIALLY_RECEIVED -> PARTIALLY_RECEIVED)
  const partial1 = advanceToStatus(TransferLifecycleStatus.PartiallyReceived);
  const partial2 = transitionTransferState(partial1, {
    type: 'RECORD_PARTIAL_RECEIPT',
    commandId: asTransferCommandId('cmd-rcpt-partial-2'),
    actorId: 'user-receiver',
    occurredAt: '2026-12-23T11:00:00.000Z',
    expectedRevision: partial1.revision,
    evidence: {
      receiptId: asTransferReceiptId('rcpt-partial-2'),
      manifestId: MANIFEST_1,
      receivedBy: 'user-receiver',
      receivedAt: '2026-12-23T11:00:00.000Z',
      lines: [
        {
          trackingMode: 'batch_tracked',
          receiptLineId: 'rl-p2',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          acceptedQty: '1000',
          quarantinedQty: '0',
          rejectedOnArrivalQty: '0',
          discrepancyRefs: [],
        },
      ],
      note: null,
    },
  });
  assert.equal(partial2.ok, true);
  assert.equal(partial2.aggregate.status, TransferLifecycleStatus.PartiallyReceived);
  assert.equal(partial2.aggregate.receipts.length, 2);
});

test('2. every prohibited transition across the full status x command matrix is rejected', () => {
  const allStatuses = Object.values(TransferLifecycleStatus);
  const allCommands: readonly TransferCommandType[] = [
    'SUBMIT',
    'APPROVE',
    'REJECT',
    'ALLOCATE',
    'CONFIRM_DISPATCH',
    'CONFIRM_CUSTODY_HANDOVER',
    'RECORD_PARTIAL_RECEIPT',
    'CONFIRM_FINAL_RECEIPT',
    'CANCEL',
  ];

  for (const status of allStatuses) {
    const agg = advanceToStatus(status);
    const allowed = new Set(getAllowedTransferCommands(status));
    for (const cmdType of allCommands) {
      if (allowed.has(cmdType)) continue;
      const res = transitionTransferState(agg, makeSampleCommand(cmdType, agg.revision));
      assert.equal(res.ok, false, `Expected ${status} + ${cmdType} to be rejected`);
      if (isTerminalTransferStatus(status)) {
        assert.equal(res.code, TransferErrorCode.TerminalState);
      } else if (
        (cmdType === 'REJECT' || cmdType === 'CANCEL') &&
        !isPreDispatchTransferStatus(status)
      ) {
        assert.equal(res.code, TransferErrorCode.PostDispatchMutationBlocked);
      } else {
        assert.equal(res.code, TransferErrorCode.InvalidTransition);
      }
    }
  }
  assert.deepEqual(Object.keys(TRANSFER_ALLOWED_TRANSITIONS).length, 10);
});

test('3. rejected and cancelled pre-dispatch terminal states work and block post-dispatch cancellation', () => {
  // CANCEL allowed from DRAFT, SUBMITTED, APPROVED, ALLOCATED
  for (const preStatus of [
    TransferLifecycleStatus.Draft,
    TransferLifecycleStatus.Submitted,
    TransferLifecycleStatus.Approved,
    TransferLifecycleStatus.Allocated,
  ]) {
    const agg = advanceToStatus(preStatus);
    const cancelled = mustTransition(agg, makeSampleCommand('CANCEL', agg.revision));
    assert.equal(cancelled.status, TransferLifecycleStatus.Cancelled);
    assert.equal(isTerminalTransferStatus(cancelled.status), true);
  }

  // REJECT allowed from SUBMITTED -> terminal
  const rejected = advanceToStatus(TransferLifecycleStatus.Rejected);
  assert.equal(rejected.status, TransferLifecycleStatus.Rejected);
  assert.equal(isTerminalTransferStatus(rejected.status), true);

  // Post-dispatch CANCEL and REJECT explicitly blocked
  for (const postStatus of [
    TransferLifecycleStatus.Dispatched,
    TransferLifecycleStatus.InTransit,
    TransferLifecycleStatus.PartiallyReceived,
  ]) {
    const agg = advanceToStatus(postStatus);
    const cancelRes = transitionTransferState(agg, makeSampleCommand('CANCEL', agg.revision));
    assert.equal(cancelRes.ok, false);
    assert.equal(cancelRes.code, TransferErrorCode.PostDispatchMutationBlocked);
    const rejectRes = transitionTransferState(agg, makeSampleCommand('REJECT', agg.revision));
    assert.equal(rejectRes.ok, false);
    assert.equal(rejectRes.code, TransferErrorCode.PostDispatchMutationBlocked);
  }
});

test('4. dispatch confirmation and physical custody handover are strictly distinct transitions', () => {
  const dispatched = advanceToStatus(TransferLifecycleStatus.Dispatched);
  assert.equal(dispatched.status, TransferLifecycleStatus.Dispatched);
  assert.equal(dispatched.evidence.dispatch?.manifestId, MANIFEST_1);
  assert.equal(dispatched.evidence.custodyHandover, null);

  // Cannot receive before physical handover
  const earlyReceipt = transitionTransferState(
    dispatched,
    makeSampleCommand('RECORD_PARTIAL_RECEIPT', dispatched.revision),
  );
  assert.equal(earlyReceipt.ok, false);
  assert.equal(earlyReceipt.code, TransferErrorCode.InvalidTransition);

  // Handover with wrong manifestId fails closed
  const badManifest = transitionTransferState(
    dispatched,
    makeHandoverCmd(dispatched.revision, MANIFEST_WRONG),
  );
  assert.equal(badManifest.ok, false);
  assert.equal(badManifest.code, TransferErrorCode.ManifestMismatch);

  // Matching manifestId moves DISPATCHED -> IN_TRANSIT
  const inTransit = mustTransition(dispatched, makeHandoverCmd(dispatched.revision));
  assert.equal(inTransit.status, TransferLifecycleStatus.InTransit);
  assert.ok(inTransit.evidence.custodyHandover);
});

test('5. allocation is strictly a proposal and never becomes a persisted reservation', () => {
  const approved = advanceToStatus(TransferLifecycleStatus.Approved);
  const badAlloc = transitionTransferState(approved, {
    type: 'ALLOCATE',
    commandId: asTransferCommandId('cmd-bad-alloc'),
    actorId: 'user-planner',
    occurredAt: '2026-12-21T10:20:00.000Z',
    expectedRevision: approved.revision,
    evidence: {
      allocationRef: 'alloc-bad',
      preparedBy: 'user-planner',
      preparedAt: '2026-12-21T10:20:00.000Z',
      fefoPlanRef: null,
      proposals: [
        {
          trackingMode: 'batch_tracked',
          allocationId: asTransferAllocationId('talloc-bad'),
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          proposedQty: '100',
          isReservation: true as unknown as false,
          isStockCommitment: false,
        },
      ],
    },
  });
  assert.equal(badAlloc.ok, false);
  assert.equal(badAlloc.code, TransferErrorCode.ReservationSemanticsViolation);

  const allocated = advanceToStatus(TransferLifecycleStatus.Allocated);
  assert.equal(allocated.hasPersistedReservation, false);
  assert.equal(allocated.isInventoryPosted, false);
  assert.equal(allocated.evidence.allocation?.proposals[0].isReservation, false);
  assert.equal(allocated.evidence.allocation?.proposals[0].isStockCommitment, false);
});

test('6. stale expectedRevision is rejected without advancing state', () => {
  const submitted = advanceToStatus(TransferLifecycleStatus.Submitted);
  const stale = transitionTransferState(submitted, makeApproveCmd(submitted.revision - 1));
  assert.equal(stale.ok, false);
  assert.equal(stale.code, TransferErrorCode.StaleRevision);

  const ahead = transitionTransferState(submitted, makeApproveCmd(submitted.revision + 1));
  assert.equal(ahead.ok, false);
  assert.equal(ahead.code, TransferErrorCode.StaleRevision);
});

test('7. missing/invalid evidence, unresolved discrepancies, and unknown fields fail closed', () => {
  const submitted = advanceToStatus(TransferLifecycleStatus.Submitted);
  const missingApproval = transitionTransferState(submitted, {
    type: 'APPROVE',
    commandId: asTransferCommandId('cmd-miss-apr'),
    actorId: 'user-approver',
    occurredAt: '2026-12-21T10:10:00.000Z',
    expectedRevision: submitted.revision,
    evidence: undefined as unknown as never,
  });
  assert.equal(missingApproval.ok, false);
  assert.equal(missingApproval.code, TransferErrorCode.MissingEvidence);

  // Unknown field in command (e.g. arbitrary status override) rejected
  const arbitraryStatus = transitionTransferState(submitted, {
    type: 'SUBMIT',
    commandId: asTransferCommandId('cmd-arb'),
    actorId: 'user-a',
    occurredAt: '2026-12-21T10:10:00.000Z',
    expectedRevision: submitted.revision,
    status: TransferLifecycleStatus.Received,
  } as unknown as TransferCommand);
  assert.equal(arbitraryStatus.ok, false);
  assert.equal(arbitraryStatus.code, TransferErrorCode.UnknownField);

  // Unresolved discrepancy blocks final receipt
  const inTransit = advanceToStatus(TransferLifecycleStatus.InTransit);
  const unresolvedFinal = transitionTransferState(inTransit, {
    type: 'CONFIRM_FINAL_RECEIPT',
    commandId: asTransferCommandId('cmd-unres'),
    actorId: 'user-receiver',
    occurredAt: '2026-12-23T14:00:00.000Z',
    expectedRevision: inTransit.revision,
    evidence: {
      receiptId: asTransferReceiptId('rcpt-u1'),
      manifestId: MANIFEST_1,
      receivedBy: 'user-receiver',
      receivedAt: '2026-12-23T14:00:00.000Z',
      lines: [
        {
          trackingMode: 'batch_tracked',
          receiptLineId: 'rl-u1',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          acceptedQty: '9007199254740990',
          quarantinedQty: '3',
          rejectedOnArrivalQty: '0',
          discrepancyRefs: [DISC_1, DISC_2],
        },
      ],
      note: null,
    },
    reconciliation: {
      reconciliationRef: asTransferReconciliationId('recon-u1'),
      approvedBy: 'user-mgr',
      approvedAt: '2026-12-23T15:00:00.000Z',
      resolvedDiscrepancyRefs: [DISC_1], // missing DISC_2!
      unresolvedDiscrepancyCount: 0,
      allDispatchedQtyAccounted: true,
      note: null,
    },
  });
  assert.equal(unresolvedFinal.ok, false);
  assert.equal(unresolvedFinal.code, TransferErrorCode.UnresolvedDiscrepancies);

  // Partial receipt cannot silently complete 100% of dispatched quantity
  const fullAsPartial = transitionTransferState(inTransit, {
    type: 'RECORD_PARTIAL_RECEIPT',
    commandId: asTransferCommandId('cmd-full-as-partial'),
    actorId: 'user-receiver',
    occurredAt: '2026-12-23T14:00:00.000Z',
    expectedRevision: inTransit.revision,
    evidence: {
      receiptId: asTransferReceiptId('rcpt-fp'),
      manifestId: MANIFEST_1,
      receivedBy: 'user-receiver',
      receivedAt: '2026-12-23T14:00:00.000Z',
      lines: [
        {
          trackingMode: 'batch_tracked',
          receiptLineId: 'rl-fp',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          acceptedQty: '9007199254740993',
          quarantinedQty: '0',
          rejectedOnArrivalQty: '0',
          discrepancyRefs: [],
        },
      ],
      note: null,
    },
  });
  assert.equal(fullAsPartial.ok, false);
  assert.equal(fullAsPartial.code, TransferErrorCode.QuantityMismatch);

  // Final receipt with mismatched total rejected
  const shortFinal = transitionTransferState(inTransit, {
    type: 'CONFIRM_FINAL_RECEIPT',
    commandId: asTransferCommandId('cmd-short-final'),
    actorId: 'user-receiver',
    occurredAt: '2026-12-23T14:00:00.000Z',
    expectedRevision: inTransit.revision,
    evidence: {
      receiptId: asTransferReceiptId('rcpt-sf'),
      manifestId: MANIFEST_1,
      receivedBy: 'user-receiver',
      receivedAt: '2026-12-23T14:00:00.000Z',
      lines: [
        {
          trackingMode: 'batch_tracked',
          receiptLineId: 'rl-sf',
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          acceptedQty: '100',
          quarantinedQty: '0',
          rejectedOnArrivalQty: '0',
          discrepancyRefs: [],
        },
      ],
      note: null,
    },
    reconciliation: {
      reconciliationRef: asTransferReconciliationId('recon-sf'),
      approvedBy: 'user-mgr',
      approvedAt: '2026-12-23T15:00:00.000Z',
      resolvedDiscrepancyRefs: [],
      unresolvedDiscrepancyCount: 0,
      allDispatchedQtyAccounted: true,
      note: null,
    },
  });
  assert.equal(shortFinal.ok, false);
  assert.equal(shortFinal.code, TransferErrorCode.QuantityMismatch);
});

test('8. zero, negative, float, numeric, and missing batch identities are rejected', () => {
  for (const badQty of ['0', '-100', '1.5', 100 as unknown as string, '999999999999999999999']) {
    const res = createDraftTransfer({
      identity: makeDraft().identity,
      lines: [{ lineId: LINE_1, productId: PROD_1, baseUnitId: UNIT_EA, requestedQty: badQty }],
    });
    assert.equal(res.valid, false, `Expected qty ${String(badQty)} to fail`);
    assert.equal(res.code, TransferErrorCode.QuantityInvalid);
  }

  // batch_tracked proposal without batchId rejected
  const approved = advanceToStatus(TransferLifecycleStatus.Approved);
  const missingBatch = transitionTransferState(approved, {
    type: 'ALLOCATE',
    commandId: asTransferCommandId('cmd-no-batch'),
    actorId: 'user-planner',
    occurredAt: '2026-12-21T10:20:00.000Z',
    expectedRevision: approved.revision,
    evidence: {
      allocationRef: 'alloc-nb',
      preparedBy: 'user-planner',
      preparedAt: '2026-12-21T10:20:00.000Z',
      fefoPlanRef: null,
      proposals: [
        {
          trackingMode: 'batch_tracked',
          allocationId: asTransferAllocationId('talloc-nb'),
          lineId: LINE_1,
          productId: PROD_1,
          batchId: null as unknown as ReturnType<typeof asBatchId>,
          proposedQty: '100',
          isReservation: false,
          isStockCommitment: false,
        },
      ],
    },
  });
  assert.equal(missingBatch.ok, false);
  assert.equal(missingBatch.code, TransferErrorCode.BatchIdentityMismatch);

  // Proposal exceeding requestedQty rejected
  const exceedDraft = makeDraft({
    lines: [
      { lineId: LINE_1, productId: PROD_1, baseUnitId: UNIT_EA, requestedQty: '500' },
      { lineId: LINE_2, productId: PROD_1, baseUnitId: UNIT_EA, requestedQty: '500' },
    ],
  });
  const sub = mustTransition(exceedDraft, makeSampleCommand('SUBMIT', exceedDraft.revision));
  const apr = mustTransition(sub, makeApproveCmd(sub.revision));
  const overAlloc = transitionTransferState(apr, {
    type: 'ALLOCATE',
    commandId: asTransferCommandId('cmd-over'),
    actorId: 'user-planner',
    occurredAt: '2026-12-21T10:20:00.000Z',
    expectedRevision: apr.revision,
    evidence: {
      allocationRef: 'alloc-ov',
      preparedBy: 'user-planner',
      preparedAt: '2026-12-21T10:20:00.000Z',
      fefoPlanRef: null,
      proposals: [
        {
          trackingMode: 'batch_tracked',
          allocationId: asTransferAllocationId('talloc-o1'),
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_1,
          proposedQty: '300',
          isReservation: false,
          isStockCommitment: false,
        },
        {
          trackingMode: 'batch_tracked',
          allocationId: asTransferAllocationId('talloc-o2'),
          lineId: LINE_1,
          productId: PROD_1,
          batchId: BATCH_2,
          proposedQty: '201',
          isReservation: false,
          isStockCommitment: false,
        },
      ],
    },
  });
  assert.equal(overAlloc.ok, false);
  assert.equal(overAlloc.code, TransferErrorCode.QuantityExceeded);
});

test('9. same source/destination warehouse and cross-tenant mismatch are rejected', () => {
  const sameWh = createDraftTransfer({
    identity: {
      ...makeDraft().identity,
      sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
      destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
    },
    lines: makeDraft().lines,
  });
  assert.equal(sameWh.valid, false);
  assert.equal(sameWh.code, TransferErrorCode.SameWarehouse);

  const crossTenant = createDraftTransfer({
    identity: {
      ...makeDraft().identity,
      destinationWarehouse: { tenantId: TENANT_B, warehouseId: WH_DST },
    },
    lines: makeDraft().lines,
  });
  assert.equal(crossTenant.valid, false);
  assert.equal(crossTenant.code, TransferErrorCode.TenantMismatch);
});

test('10 & 11. input aggregates are never mutated and identical inputs yield identical deterministic outputs', () => {
  const submitted = advanceToStatus(TransferLifecycleStatus.Submitted);
  const beforeSnapshot = JSON.stringify(submitted);
  const cmd = makeApproveCmd(submitted.revision);
  const cmdSnapshot = JSON.stringify(cmd);

  const resA = transitionTransferState(submitted, cmd);
  const resB = transitionTransferState(submitted, cmd);

  assert.equal(resA.ok, true);
  assert.equal(resB.ok, true);
  assert.deepEqual(resA, resB);
  assert.equal(JSON.stringify(submitted), beforeSnapshot);
  assert.equal(JSON.stringify(cmd), cmdSnapshot);
  assert.equal(Object.isFrozen(resA.aggregate), true);
  assert.equal(Object.isFrozen(resA.aggregate.evidence), true);
  assert.equal(Object.isFrozen(resA.transition), true);
});

test('12. pure contract module has zero database, network, browser, or external side effects', () => {
  const rawSrc = fs.readFileSync('src/shared/transferContracts.ts', 'utf8');
  const codeOnly = rawSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  for (const forbidden of [
    'fetch(',
    'window.',
    'document.',
    'localStorage',
    'node:fs',
    'node:crypto',
    'StockLedgerService',
    'ReservationRepository',
    'parseFloat(',
    'toFixed(',
  ]) {
    assert.equal(codeOnly.includes(forbidden), false, `Forbidden reference found: ${forbidden}`);
  }
  assert.equal(Object.keys(TRANSFER_PERMISSIONS).length, 10);
});
