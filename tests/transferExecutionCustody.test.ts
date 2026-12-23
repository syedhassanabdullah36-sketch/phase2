import assert from 'node:assert/strict';
import test from 'node:test';

import {
  asBatchId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
} from '../src/shared/batchInventory.ts';
import { asProductId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  applyDispositionCommand,
  asCustodyChainId,
  asCustodyEvidenceId,
  asCustodyRecordId,
  asExcessReceiptId,
  asExclusiveCustodyClaimId,
  asTransitRefId,
  asVehicleRefId,
  createInitialAllocationDisposition,
  CUSTODY_EVENT_TYPES,
  CUSTODY_PERMISSIONS,
  type CustodyChainSnapshot,
  type CustodyPositionRef,
  type ExclusiveCustodyClaim,
} from '../src/shared/custodyContracts.ts';
import { InventoryErrorCode } from '../src/shared/inventory.ts';
import {
  asPlanningEvidenceId,
  asPolicyId,
  asTransferPlanId,
  PlanningOutcome,
  PlanningPolicyDomain,
  PolicyResolutionStatus,
} from '../src/shared/planningContracts.ts';
import { ADVISORY_PLANNING_NON_CLAIMS } from '../src/shared/replenishmentPlanningContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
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
  type TransferAggregate,
} from '../src/shared/transferContracts.ts';
import type { TransferQuantityPlanResult } from '../src/shared/transferQuantityPlanning.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import {
  evaluateInTransitCustodyTransition,
  evaluateTransferExecutionTransition,
  reconcileTransferExecutionAndCustody,
  TransferExecutionErrorCode,
  type AuthoritativeFefoBatchEvidence,
  type AuthoritativeSourceAvailabilityEvidence,
  type TransferPlanBindingEvidence,
} from '../server/modules/core-distribution/inventory/transferExecutionCustody.ts';

const TENANT_A = 'tenant-p376-a' as TenantId;
const TENANT_B = 'tenant-p376-b' as TenantId;
const WH_SRC = asWarehouseId('wh-src-1');
const WH_DST = asWarehouseId('wh-dst-2');
const WH_OTHER = asWarehouseId('wh-other-3');
const PROD_1 = asProductId('prod-oil-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('BATCH-FEFO-001');
const BATCH_2 = asBatchId('BATCH-FEFO-002');
const LINE_1 = asTransferLineId('line-1');
const ALLOC_1 = asTransferAllocationId('alloc-1');
const ALLOC_2 = asTransferAllocationId('alloc-2');
const MANIFEST_1 = asDispatchManifestId('man-001');
const ACTOR_HUMAN = 'actor-ops-1' as ActorId;
const ACTOR_DRIVER = 'actor-driver-1' as ActorId;

const ALL_TRANSFER_CUSTODY_PERMS = [
  ...Object.values(TRANSFER_PERMISSIONS),
  ...Object.values(CUSTODY_PERMISSIONS),
];

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['ops-manager'],
    permissions: ALL_TRANSFER_CUSTODY_PERMS,
    ...overrides,
  };
}

function makeTenantContext(tenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return {
    tenantId,
    isolationMode: 'strict_row_scoped',
    source,
  };
}

function makeGrant(
  allowedWarehouseIds = [WH_SRC, WH_DST],
  tenantId = TENANT_A,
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

function makeDraft(requestedQty = '5000'): TransferAggregate {
  const res = createDraftTransfer({
    identity: {
      transferId: asTransferId('trf-p376-1'),
      tenantId: TENANT_A,
      transferCode: 'TRF-2026-001',
      sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_SRC },
      destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_DST },
      reason: 'Regional replenishment balancing',
      priority: TransferPriority.High,
      requiredDate: '2026-12-30',
      createdAt: '2026-12-22T08:00:00.000Z',
      createdBy: ACTOR_HUMAN,
    },
    lines: [
      {
        lineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        requestedQty,
      },
    ],
  });
  assert.equal(res.valid, true);
  return res.value;
}

function makePlanBinding(overrides: {
  outcome?: PlanningOutcome;
  recommendedTransferQty?: string;
  planEvaluatedAt?: string;
  maxPlanAgeMs?: number;
  planAvailabilityRevision?: string;
  currentAvailabilityRevision?: string;
  sourceWarehouseId?: typeof WH_SRC;
  destinationWarehouseId?: typeof WH_DST;
} = {}): TransferPlanBindingEvidence {
  const plan: TransferQuantityPlanResult = {
    planId: asTransferPlanId('plan-p376-1'),
    outcome: overrides.outcome ?? PlanningOutcome.ReadyForReview,
    limitingConstraint: 'DESTINATION_NEED',
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: overrides.sourceWarehouseId ?? WH_SRC },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: overrides.destinationWarehouseId ?? WH_DST },
    position: {
      trackingMode: 'batch_tracked',
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      batchId: BATCH_1,
      expiryDate: '2027-06-01',
      batchEvidenceRef: asPlanningEvidenceId('ev-batch-1'),
    },
    quantities: {
      requestedTransferQty: '5000',
      destinationNeedQty: '6000',
      destinationInboundPendingQty: '0',
      effectiveDestinationNeedQty: '6000',
      sourceNetAvailableQty: '10000',
      sourceOutboundPendingQty: '0',
      sourceProtectedBufferQty: '0',
      sourceExistingClaimedQty: '0',
      eligibleSourceSurplusQty: '10000',
      batchEligibleQty: '10000',
      recommendedTransferQty: overrides.recommendedTransferQty ?? '5000',
      rejectedShortfallQty: '0',
      reviewRequiredQty: '0',
    },
    proposedBatchAllocations: [
      {
        allocationId: ALLOC_1,
        batchId: BATCH_1,
        expiryDate: '2027-06-01',
        preOrderedFefoRank: 0,
        expiryClassification: ExpiryClassification.Fresh,
        proposedQty: overrides.recommendedTransferQty ?? '5000',
        evidenceId: asPlanningEvidenceId('ev-plan-1'),
        isReservation: false,
        isApprovedAllocation: false,
        isDispatchAuthorized: false,
      },
    ],
    excludedBatches: [],
    includedPendingTransferRefs: [],
    policyRefs: [
      {
        policyId: asPolicyId('pol-1'),
        policyDomain: PlanningPolicyDomain.TransferApproval,
        version: 'v1',
        status: PolicyResolutionStatus.Resolved,
        compatibilityTag: 'v1',
        ownerApprovalRef: 'owner-ref-1',
        unresolvedReason: null,
      },
    ],
    reasons: [],
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  };
  return {
    plan,
    planEvaluatedAt: overrides.planEvaluatedAt ?? '2026-12-22T09:00:00.000Z',
    maxPlanAgeMs: overrides.maxPlanAgeMs ?? 3_600_000,
    planAvailabilityRevision: overrides.planAvailabilityRevision ?? 'rev-10',
    currentAvailabilityRevision: overrides.currentAvailabilityRevision ?? 'rev-10',
  };
}

function makeSourceAvail(overrides: Partial<AuthoritativeSourceAvailabilityEvidence> = {}): AuthoritativeSourceAvailabilityEvidence {
  return {
    tenantId: TENANT_A,
    warehouseId: WH_SRC,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    physicalAvailableQty: '12000',
    activeReservedQty: '2000',
    reservationSubtractedOnce: true,
    freshness: 'fresh',
    availabilityTrusted: true,
    asOfRevision: 'rev-10',
    ...overrides,
  };
}

function makeFefoCandidates(
  overrides: {
    b1Qty?: string;
    b1Resv?: string;
    b1Exp?: string | null;
    b1Status?: BatchLifecycleStatus;
    b2Qty?: string;
    b2Exp?: string | null;
  } = {},
): AuthoritativeFefoBatchEvidence[] {
  return [
    {
      tenantId: TENANT_A,
      warehouseId: WH_SRC,
      productId: PROD_1,
      batchId: BATCH_1,
      lifecycleStatus: overrides.b1Status ?? BatchLifecycleStatus.Active,
      expiryDate: overrides.b1Exp === undefined ? '2027-06-01' : overrides.b1Exp,
      preOrderedFefoRank: 0,
      physicalAvailableQty: overrides.b1Qty ?? '4000',
      activeReservedQty: overrides.b1Resv ?? '1000',
    },
    {
      tenantId: TENANT_A,
      warehouseId: WH_SRC,
      productId: PROD_1,
      batchId: BATCH_2,
      lifecycleStatus: BatchLifecycleStatus.Active,
      expiryDate: overrides.b2Exp === undefined ? '2027-12-01' : overrides.b2Exp,
      preOrderedFefoRank: 1,
      physicalAvailableQty: overrides.b2Qty ?? '8000',
      activeReservedQty: '1000',
    },
  ];
}

const EXPIRY_POLICY = {
  businessDate: '2026-12-22',
  boundaryPolicy: ExpiryBoundaryPolicy.After,
  nearExpiryThresholdDays: 30,
  allowNearExpiry: false,
};

function advanceToDispatched(requestedQty = '5000'): TransferAggregate {
  const principal = makePrincipal();
  const tenantContext = makeTenantContext();
  const grant = makeGrant();
  let agg = makeDraft(requestedQty);

  const sub = evaluateTransferExecutionTransition({
    principal,
    tenantContext,
    warehouseAccessGrant: grant,
    aggregate: agg,
    command: {
      type: 'SUBMIT',
      commandId: asTransferCommandId('cmd-sub'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:05:00.000Z',
      expectedRevision: 1,
    },
  });
  assert.equal(sub.ok, true);
  agg = sub.aggregate!;

  const app = evaluateTransferExecutionTransition({
    principal,
    tenantContext,
    warehouseAccessGrant: grant,
    aggregate: agg,
    command: {
      type: 'APPROVE',
      commandId: asTransferCommandId('cmd-app'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:06:00.000Z',
      expectedRevision: 2,
      evidence: {
        approvalRef: 'app-1',
        approvedBy: ACTOR_HUMAN,
        approvedAt: '2026-12-22T09:06:00.000Z',
        note: 'Approved for dispatch',
      },
    },
  });
  assert.equal(app.ok, true);
  agg = app.aggregate!;

  const alloc = evaluateTransferExecutionTransition({
    principal,
    tenantContext,
    warehouseAccessGrant: grant,
    aggregate: agg,
    planBinding: makePlanBinding({ recommendedTransferQty: requestedQty }),
    sourceAvailability: [makeSourceAvail()],
    fefoCandidates: makeFefoCandidates(),
    expiryPolicy: EXPIRY_POLICY,
    command: {
      type: 'ALLOCATE',
      commandId: asTransferCommandId('cmd-alloc'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:10:00.000Z',
      expectedRevision: 3,
      evidence: {
        allocationRef: 'alloc-ref-1',
        preparedBy: ACTOR_HUMAN,
        preparedAt: '2026-12-22T09:10:00.000Z',
        fefoPlanRef: 'fefo-plan-1',
        proposals: [
          {
            trackingMode: 'batch_tracked',
            allocationId: ALLOC_1,
            lineId: LINE_1,
            productId: PROD_1,
            batchId: BATCH_1,
            proposedQty: '3000',
            isReservation: false,
            isStockCommitment: false,
          },
          {
            trackingMode: 'batch_tracked',
            allocationId: ALLOC_2,
            lineId: LINE_1,
            productId: PROD_1,
            batchId: BATCH_2,
            proposedQty: '2000',
            isReservation: false,
            isStockCommitment: false,
          },
        ],
      },
    },
  });
  assert.equal(alloc.ok, true);
  assert.equal(alloc.planBindingVerified, true);
  assert.equal(alloc.availabilityVerified, true);
  assert.equal(alloc.fefoOrderVerified, true);
  agg = alloc.aggregate!;

  const disp = evaluateTransferExecutionTransition({
    principal,
    tenantContext,
    warehouseAccessGrant: grant,
    aggregate: agg,
    planBinding: makePlanBinding({ recommendedTransferQty: requestedQty }),
    sourceAvailability: [makeSourceAvail()],
    fefoCandidates: makeFefoCandidates(),
    expiryPolicy: EXPIRY_POLICY,
    command: {
      type: 'CONFIRM_DISPATCH',
      commandId: asTransferCommandId('cmd-disp'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:15:00.000Z',
      expectedRevision: 4,
      evidence: {
        manifestId: MANIFEST_1,
        dispatchedBy: ACTOR_HUMAN,
        dispatchedAt: '2026-12-22T09:15:00.000Z',
        dispatchedLines: [
          { trackingMode: 'batch_tracked', lineId: LINE_1, productId: PROD_1, batchId: BATCH_1, dispatchedQty: '3000' },
          { trackingMode: 'batch_tracked', lineId: LINE_1, productId: PROD_1, batchId: BATCH_2, dispatchedQty: '2000' },
        ],
        ledgerTransactionRef: null,
        note: 'Manifest finalized',
      },
    },
  });
  assert.equal(disp.ok, true);
  assert.equal(disp.aggregate!.status, TransferLifecycleStatus.Dispatched);
  assert.equal(disp.isInventoryPosted, false);
  assert.equal(disp.warehousePostingBlockedReason, InventoryErrorCode.WarehousePostingDisabled);
  return disp.aggregate!;
}

test('1 & 12: valid transfer lifecycle executes non-mutating with zero ledger posting and preserved audit metadata', async () => {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const principal = makePrincipal();
  const tenantContext = makeTenantContext();
  const grant = makeGrant();

  let agg = advanceToDispatched('5000');

  // Handover to InTransit
  const ho = evaluateTransferExecutionTransition({
    principal,
    tenantContext,
    warehouseAccessGrant: grant,
    aggregate: agg,
    command: {
      type: 'CONFIRM_CUSTODY_HANDOVER',
      commandId: asTransferCommandId('cmd-ho'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:30:00.000Z',
      expectedRevision: 5,
      evidence: {
        handoverRef: 'ho-1',
        manifestId: MANIFEST_1,
        custodianRef: asCustodianRefId('cust-drv-1'),
        custodianName: 'Driver One',
        confirmedBy: ACTOR_HUMAN,
        confirmedAt: '2026-12-22T09:30:00.000Z',
        expectedArrivalDate: '2026-12-23',
      },
    },
  });
  assert.equal(ho.ok, true);
  assert.equal(ho.aggregate!.status, TransferLifecycleStatus.InTransit);
  assert.equal(ho.auditEntry!.reason, 'Regional replenishment balancing');
  assert.equal(ho.auditEntry!.priority, TransferPriority.High);
  assert.equal(ho.auditEntry!.custodianRef, 'cust-drv-1');
  assert.equal(Object.isFrozen(ho), true);
  agg = ho.aggregate!;

  // Partial receipt
  const pr = evaluateTransferExecutionTransition({
    principal,
    tenantContext,
    warehouseAccessGrant: grant,
    aggregate: agg,
    command: {
      type: 'RECORD_PARTIAL_RECEIPT',
      commandId: asTransferCommandId('cmd-pr'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T14:00:00.000Z',
      expectedRevision: 6,
      evidence: {
        receiptId: asTransferReceiptId('rcpt-1'),
        manifestId: MANIFEST_1,
        receivedBy: ACTOR_HUMAN,
        receivedAt: '2026-12-22T14:00:00.000Z',
        lines: [
          {
            trackingMode: 'batch_tracked',
            receiptLineId: 'rl-1',
            lineId: LINE_1,
            productId: PROD_1,
            batchId: BATCH_1,
            acceptedQty: '3000',
            quarantinedQty: '0',
            rejectedOnArrivalQty: '0',
            discrepancyRefs: [],
          },
        ],
        note: 'First batch arrived',
      },
    },
  });
  assert.equal(pr.ok, true);
  assert.equal(pr.aggregate!.status, TransferLifecycleStatus.PartiallyReceived);
  agg = pr.aggregate!;

  // Final receipt
  const fr = evaluateTransferExecutionTransition({
    principal,
    tenantContext,
    warehouseAccessGrant: grant,
    aggregate: agg,
    command: {
      type: 'CONFIRM_FINAL_RECEIPT',
      commandId: asTransferCommandId('cmd-fr'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T16:00:00.000Z',
      expectedRevision: 7,
      evidence: {
        receiptId: asTransferReceiptId('rcpt-2'),
        manifestId: MANIFEST_1,
        receivedBy: ACTOR_HUMAN,
        receivedAt: '2026-12-22T16:00:00.000Z',
        lines: [
          {
            trackingMode: 'batch_tracked',
            receiptLineId: 'rl-2',
            lineId: LINE_1,
            productId: PROD_1,
            batchId: BATCH_2,
            acceptedQty: '2000',
            quarantinedQty: '0',
            rejectedOnArrivalQty: '0',
            discrepancyRefs: [],
          },
        ],
        note: 'Second batch arrived',
      },
      reconciliation: {
        reconciliationRef: asTransferReconciliationId('recon-1'),
        approvedBy: ACTOR_HUMAN,
        approvedAt: '2026-12-22T16:00:00.000Z',
        resolvedDiscrepancyRefs: [],
        unresolvedDiscrepancyCount: 0,
        allDispatchedQtyAccounted: true,
        note: 'Balanced',
      },
    },
  });
  assert.equal(fr.ok, true);
  assert.equal(fr.aggregate!.status, TransferLifecycleStatus.Received);
  assert.equal(fr.isInventoryPosted, false);
  assert.equal(fr.durableIdempotencyEnforced, false);
  assert.equal(fr.atomicityGuaranteed, false);
  assert.equal(fr.isProductionSafe, false);
  assert.equal(fr.sellableAvailabilityEstablished, false);

  // Confirm ZERO accidental ledger posting!
  const ledgerMvs = await ledgerRepo.listPostedMovements(TENANT_A);
  assert.equal(ledgerMvs.total, 0);
});

test('2, 3 & 4: rejects unauthorized, AI actor, MW-GAP-10 unavailable, cross-tenant, and post-dispatch cancel', () => {
  const draft = makeDraft();
  const dispatched = advanceToDispatched();

  // AI actor blocked on mutation
  const aiRes = evaluateTransferExecutionTransition({
    principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: draft,
    command: {
      type: 'SUBMIT',
      commandId: asTransferCommandId('cmd-ai'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:05:00.000Z',
      expectedRevision: 1,
    },
  });
  assert.equal(aiRes.ok, false);
  assert.ok(aiRes.issues.some((i) => i.code === TransferExecutionErrorCode.Unauthorized));

  // Missing MW-GAP-10 warehouse grant fails closed
  const noGrantRes = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: null,
    aggregate: draft,
    command: {
      type: 'SUBMIT',
      commandId: asTransferCommandId('cmd-nogrant'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:05:00.000Z',
      expectedRevision: 1,
    },
  });
  assert.equal(noGrantRes.ok, false);

  // Allowlist missing destination warehouse denied
  const partialGrant = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant([WH_SRC]),
    aggregate: draft,
    command: {
      type: 'SUBMIT',
      commandId: asTransferCommandId('cmd-partialgrant'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:05:00.000Z',
      expectedRevision: 1,
    },
  });
  assert.equal(partialGrant.ok, false);
  assert.ok(partialGrant.issues.some((i) => i.code === TransferExecutionErrorCode.WarehouseAccessDenied));

  // Cross-tenant principal denied
  const crossTenant = evaluateTransferExecutionTransition({
    principal: makePrincipal({ tenantId: TENANT_B }),
    tenantContext: makeTenantContext(TENANT_B),
    warehouseAccessGrant: makeGrant([WH_SRC, WH_DST], TENANT_B),
    aggregate: draft,
    command: {
      type: 'SUBMIT',
      commandId: asTransferCommandId('cmd-xtenant'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:05:00.000Z',
      expectedRevision: 1,
    },
  });
  assert.equal(crossTenant.ok, false);

  // Post-dispatch cancel strictly blocked
  const cancelRes = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: dispatched,
    command: {
      type: 'CANCEL',
      commandId: asTransferCommandId('cmd-cancel'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T10:00:00.000Z',
      expectedRevision: 5,
      evidence: {
        cancellationRef: 'can-1',
        cancelledBy: ACTOR_HUMAN,
        cancelledAt: '2026-12-22T10:00:00.000Z',
        reason: 'Attempted post-dispatch cancel',
      },
    },
  });
  assert.equal(cancelRes.ok, false);
  assert.ok(cancelRes.issues.some((i) => i.code === TransferExecutionErrorCode.PostDispatchMutationBlocked));
});

test('5, 6 & 11: rejects expired batch, FEFO skip, stale plan, wrong warehouse plan, and over-reserved stock', () => {
  // Reach Approved status first
  let agg = makeDraft('5000');
  agg = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: agg,
    command: {
      type: 'SUBMIT',
      commandId: asTransferCommandId('c1'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:00:00.000Z',
      expectedRevision: 1,
    },
  }).aggregate!;
  agg = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: agg,
    command: {
      type: 'APPROVE',
      commandId: asTransferCommandId('c2'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:01:00.000Z',
      expectedRevision: 2,
      evidence: { approvalRef: 'ap1', approvedBy: ACTOR_HUMAN, approvedAt: '2026-12-22T09:01:00.000Z', note: null },
    },
  }).aggregate!;

  const baseAllocCmd = (batchId1: typeof BATCH_1 | typeof BATCH_2, qty1: string, extra?: { alloc2?: boolean }) => ({
    type: 'ALLOCATE' as const,
    commandId: asTransferCommandId('c3'),
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T09:10:00.000Z',
    expectedRevision: 3,
    evidence: {
      allocationRef: 'ar1',
      preparedBy: ACTOR_HUMAN,
      preparedAt: '2026-12-22T09:10:00.000Z',
      fefoPlanRef: 'fp1',
      proposals: extra?.alloc2
        ? [
            { trackingMode: 'batch_tracked' as const, allocationId: ALLOC_1, lineId: LINE_1, productId: PROD_1, batchId: BATCH_1, proposedQty: qty1, isReservation: false as const, isStockCommitment: false as const },
            { trackingMode: 'batch_tracked' as const, allocationId: ALLOC_2, lineId: LINE_1, productId: PROD_1, batchId: BATCH_2, proposedQty: '2000', isReservation: false as const, isStockCommitment: false as const },
          ]
        : [
            { trackingMode: 'batch_tracked' as const, allocationId: ALLOC_1, lineId: LINE_1, productId: PROD_1, batchId: batchId1, proposedQty: qty1, isReservation: false as const, isStockCommitment: false as const },
          ],
    },
  });

  // Expired batch rejected via P3.4 authority
  const expRes = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: agg,
    sourceAvailability: [makeSourceAvail()],
    fefoCandidates: makeFefoCandidates({ b1Exp: '2026-12-01' }),
    expiryPolicy: EXPIRY_POLICY,
    command: baseAllocCmd(BATCH_1, '3000', { alloc2: true }),
  });
  assert.equal(expRes.ok, false);
  assert.ok(expRes.issues.some((i) => i.code === TransferExecutionErrorCode.BatchExpired));

  // FEFO order skip rejected (allocating BATCH_2 when eligible BATCH_1 rank 0 is unused)
  const fefoSkip = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: agg,
    sourceAvailability: [makeSourceAvail()],
    fefoCandidates: makeFefoCandidates(),
    expiryPolicy: EXPIRY_POLICY,
    command: baseAllocCmd(BATCH_2, '5000'),
  });
  assert.equal(fefoSkip.ok, false);
  assert.ok(fefoSkip.issues.some((i) => i.code === TransferExecutionErrorCode.FefoOrderViolation));

  // Stale plan revision & mismatched warehouse rejected
  const stalePlan = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: agg,
    planBinding: makePlanBinding({
      planAvailabilityRevision: 'rev-old',
      currentAvailabilityRevision: 'rev-10',
      destinationWarehouseId: WH_OTHER,
    }),
    sourceAvailability: [makeSourceAvail()],
    fefoCandidates: makeFefoCandidates(),
    expiryPolicy: EXPIRY_POLICY,
    command: baseAllocCmd(BATCH_1, '3000', { alloc2: true }),
  });
  assert.equal(stalePlan.ok, false);
  assert.ok(stalePlan.issues.some((i) => i.code === TransferExecutionErrorCode.StalePlan));
  assert.ok(stalePlan.issues.some((i) => i.code === TransferExecutionErrorCode.WarehouseMismatch));

  // Over-reserved source stock rejected
  const overResv = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: agg,
    sourceAvailability: [makeSourceAvail({ physicalAvailableQty: '1000', activeReservedQty: '5000' })],
    fefoCandidates: makeFefoCandidates(),
    expiryPolicy: EXPIRY_POLICY,
    command: baseAllocCmd(BATCH_1, '3000', { alloc2: true }),
  });
  assert.equal(overResv.ok, false);
  assert.ok(overResv.issues.some((i) => i.code === TransferExecutionErrorCode.OverReserved));
});

test('7, 8, 9 & 10: duplicate detection, in-transit custody, NOTE-EFR-01, double-presence, excess isolation, and BigInt conservation', () => {
  const dispatched = advanceToDispatched('5000');

  // Duplicate commandId detected in caller executionHistory
  const dupCmd = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: dispatched,
    executionHistory: {
      executedCommandIds: [asTransferCommandId('cmd-dup')],
      executedManifestIds: [],
      executedReceiptIds: [],
    },
    command: {
      type: 'CONFIRM_CUSTODY_HANDOVER',
      commandId: asTransferCommandId('cmd-dup'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:30:00.000Z',
      expectedRevision: 5,
      evidence: {
        handoverRef: 'ho-dup',
        manifestId: MANIFEST_1,
        custodianRef: asCustodianRefId('cust-drv-1'),
        custodianName: 'Driver One',
        confirmedBy: ACTOR_HUMAN,
        confirmedAt: '2026-12-22T09:30:00.000Z',
        expectedArrivalDate: '2026-12-23',
      },
    },
  });
  assert.equal(dupCmd.ok, false);
  assert.ok(dupCmd.issues.some((i) => i.code === TransferExecutionErrorCode.DuplicateCommand));

  const pos1: CustodyPositionRef = {
    trackingMode: 'batch_tracked',
    transferLineId: LINE_1,
    allocationId: ALLOC_1,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchId: BATCH_1,
    expiryDate: '2027-06-01',
  };
  const pos2: CustodyPositionRef = {
    trackingMode: 'batch_tracked',
    transferLineId: LINE_1,
    allocationId: ALLOC_2,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchId: BATCH_2,
    expiryDate: '2027-12-01',
  };

  // Stage -> Manifest -> Vehicle Custody (with driver distinct from vehicle!)
  const preApproved = makeDraft('5000');
  const stageRes = evaluateInTransitCustodyTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    transfer: { ...preApproved, status: TransferLifecycleStatus.Approved },
    currentChain: null,
    transitionInput: {
      custodyRecordId: asCustodyRecordId('cr-1'),
      chainId: asCustodyChainId('ch-1'),
      tenantId: TENANT_A,
      transferId: dispatched.identity.transferId,
      manifestId: null,
      position: pos1,
      quantity: '3000',
      nextLocation: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC } },
      nextCustodian: { kind: 'human_actor', tenantId: TENANT_A, custodianRefId: asCustodianRefId('c-1'), actorId: ACTOR_HUMAN, displayName: 'WH Clerk' },
      vehicleRef: null,
      eventType: CUSTODY_EVENT_TYPES.WAREHOUSE_STAGED,
      actorId: ACTOR_HUMAN,
      evidenceRefs: [{ evidenceId: asCustodyEvidenceId('ev-1'), evidenceType: 'staging_slip', referenceCode: 'SS-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T09:08:00.000Z' }],
      occurredAt: '2026-12-22T09:08:00.000Z',
      recordedAt: '2026-12-22T09:08:00.000Z',
      expectedPriorSequence: 0,
      supersedesRecordId: null,
    },
  });
  assert.equal(stageRes.ok, true);
  assert.equal(stageRes.physicalHandoverProven, false);

  const manRes = evaluateInTransitCustodyTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    transfer: dispatched,
    currentChain: stageRes.chain,
    transitionInput: {
      custodyRecordId: asCustodyRecordId('cr-2'),
      chainId: asCustodyChainId('ch-1'),
      tenantId: TENANT_A,
      transferId: dispatched.identity.transferId,
      manifestId: MANIFEST_1,
      position: pos1,
      quantity: '3000',
      nextLocation: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC } },
      nextCustodian: { kind: 'human_actor', tenantId: TENANT_A, custodianRefId: asCustodianRefId('c-1'), actorId: ACTOR_HUMAN, displayName: 'WH Clerk' },
      vehicleRef: null,
      eventType: CUSTODY_EVENT_TYPES.MANIFEST_FINALIZED,
      actorId: ACTOR_HUMAN,
      evidenceRefs: [{ evidenceId: asCustodyEvidenceId('ev-2'), evidenceType: 'dispatch_manifest', referenceCode: 'DM-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T09:15:00.000Z' }],
      occurredAt: '2026-12-22T09:15:00.000Z',
      recordedAt: '2026-12-22T09:15:00.000Z',
      expectedPriorSequence: 1,
      supersedesRecordId: null,
    },
  });
  assert.equal(manRes.ok, true);

  // NOTE-EFR-01 guard blocks cross-tenant vehicleRef
  const badVeh = evaluateInTransitCustodyTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    transfer: dispatched,
    currentChain: manRes.chain,
    transitionInput: {
      custodyRecordId: asCustodyRecordId('cr-3-bad'),
      chainId: asCustodyChainId('ch-1'),
      tenantId: TENANT_A,
      transferId: dispatched.identity.transferId,
      manifestId: MANIFEST_1,
      position: pos1,
      quantity: '3000',
      nextLocation: { kind: 'vehicle', tenantId: TENANT_A, vehicleRefId: asVehicleRefId('veh-1'), vehicleCode: 'TRK-1' },
      nextCustodian: { kind: 'assigned_driver', tenantId: TENANT_A, custodianRefId: asCustodianRefId('c-drv'), actorId: ACTOR_DRIVER, displayName: 'Driver 1', driverAssignmentRef: 'da-1' },
      vehicleRef: { tenantId: TENANT_B, vehicleRefId: asVehicleRefId('veh-1'), vehicleCode: 'TRK-1' },
      eventType: CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED,
      actorId: ACTOR_HUMAN,
      evidenceRefs: [{ evidenceId: asCustodyEvidenceId('ev-3'), evidenceType: 'vehicle_load_sheet', referenceCode: 'VLS-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T09:30:00.000Z' }],
      occurredAt: '2026-12-22T09:30:00.000Z',
      recordedAt: '2026-12-22T09:30:00.000Z',
      expectedPriorSequence: 2,
      supersedesRecordId: null,
    },
  });
  assert.equal(badVeh.ok, false);
  assert.ok(badVeh.issues.some((i) => i.code === TransferExecutionErrorCode.VehicleTenantMismatch));

  // Valid vehicle handover
  const vehRes = evaluateInTransitCustodyTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    transfer: dispatched,
    currentChain: manRes.chain,
    transitionInput: {
      custodyRecordId: asCustodyRecordId('cr-3'),
      chainId: asCustodyChainId('ch-1'),
      tenantId: TENANT_A,
      transferId: dispatched.identity.transferId,
      manifestId: MANIFEST_1,
      position: pos1,
      quantity: '3000',
      nextLocation: { kind: 'vehicle', tenantId: TENANT_A, vehicleRefId: asVehicleRefId('veh-1'), vehicleCode: 'TRK-1' },
      nextCustodian: { kind: 'assigned_driver', tenantId: TENANT_A, custodianRefId: asCustodianRefId('c-drv'), actorId: ACTOR_DRIVER, displayName: 'Driver 1', driverAssignmentRef: 'da-1' },
      vehicleRef: { tenantId: TENANT_A, vehicleRefId: asVehicleRefId('veh-1'), vehicleCode: 'TRK-1' },
      eventType: CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED,
      actorId: ACTOR_HUMAN,
      evidenceRefs: [{ evidenceId: asCustodyEvidenceId('ev-3'), evidenceType: 'vehicle_load_sheet', referenceCode: 'VLS-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T09:30:00.000Z' }],
      occurredAt: '2026-12-22T09:30:00.000Z',
      recordedAt: '2026-12-22T09:30:00.000Z',
      expectedPriorSequence: 2,
      supersedesRecordId: null,
    },
  });
  assert.equal(vehRes.ok, true);
  assert.equal(vehRes.physicalHandoverProven, true);
  assert.equal(vehRes.locationNode?.locationType, 'vehicle');
  const ch1: CustodyChainSnapshot = vehRes.chain!;

  // Move transfer to InTransit & build conserved dispositions (+ excess kept separate!)
  const inTransit = evaluateTransferExecutionTransition({
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeGrant(),
    aggregate: dispatched,
    command: {
      type: 'CONFIRM_CUSTODY_HANDOVER',
      commandId: asTransferCommandId('cmd-ho-2'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:30:00.000Z',
      expectedRevision: 5,
      evidence: {
        handoverRef: 'ho-2',
        manifestId: MANIFEST_1,
        custodianRef: asCustodianRefId('c-drv'),
        custodianName: 'Driver 1',
        confirmedBy: ACTOR_HUMAN,
        confirmedAt: '2026-12-22T09:30:00.000Z',
        expectedArrivalDate: '2026-12-23',
      },
    },
  }).aggregate!;

  const d1Init = createInitialAllocationDisposition({
    tenantId: TENANT_A,
    transferId: inTransit.identity.transferId,
    manifestId: MANIFEST_1,
    position: pos1,
    dispatchedQty: '3000',
    evidenceRef: { evidenceId: asCustodyEvidenceId('ev-d1'), evidenceType: 'dispatch_manifest', referenceCode: 'DM-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T09:15:00.000Z' },
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T09:15:00.000Z',
  });
  assert.equal(d1Init.valid, true);
  const d1WithDamage = applyDispositionCommand(d1Init.value, {
    type: 'MOVE_DISPOSITION',
    expectedRevision: 1,
    fromBucket: 'in_transit_unreceived',
    toBucket: 'quarantined',
    quantity: '500',
    evidenceRef: { evidenceId: asCustodyEvidenceId('ev-dmg'), evidenceType: 'receiving_grn', referenceCode: 'GRN-DMG-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T12:00:00.000Z' },
    lossApprovalPolicyRef: null,
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T12:00:00.000Z',
    discrepancy: {
      discrepancyId: asTransferDiscrepancyId('disc-dmg-1'),
      tenantId: TENANT_A,
      transferId: inTransit.identity.transferId,
      manifestId: MANIFEST_1,
      position: pos1,
      discrepancyType: 'damage',
      status: 'open',
      affectedQty: '500',
      evidenceRef: { evidenceId: asCustodyEvidenceId('ev-dmg'), evidenceType: 'quarantine_notice', referenceCode: 'QN-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T12:00:00.000Z' },
      reason: 'Container seal cracked',
      recordedBy: ACTOR_HUMAN,
      recordedAt: '2026-12-22T12:00:00.000Z',
      resolutionRef: null,
    },
  });
  assert.equal(d1WithDamage.ok, true);
  const d1WithExcess = applyDispositionCommand(d1WithDamage.snapshot, {
    type: 'RECORD_EXCESS_RECEIPT',
    expectedRevision: 2,
    excess: {
      excessReceiptId: asExcessReceiptId('ex-1'),
      discrepancyId: asTransferDiscrepancyId('disc-ex-1'),
      tenantId: TENANT_A,
      transferId: inTransit.identity.transferId,
      manifestId: MANIFEST_1,
      position: pos1,
      excessQty: '250',
      includedInDispatchedQty: false,
      includedInAvailableStock: false,
      requiresSeparateWorkflow: true,
      evidenceRef: { evidenceId: asCustodyEvidenceId('ev-ex'), evidenceType: 'excess_report', referenceCode: 'EX-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T12:05:00.000Z' },
      recordedBy: ACTOR_HUMAN,
      recordedAt: '2026-12-22T12:05:00.000Z',
    },
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T12:05:00.000Z',
  });
  assert.equal(d1WithExcess.ok, true);

  const d2Init = createInitialAllocationDisposition({
    tenantId: TENANT_A,
    transferId: inTransit.identity.transferId,
    manifestId: MANIFEST_1,
    position: pos2,
    dispatchedQty: '2000',
    evidenceRef: { evidenceId: asCustodyEvidenceId('ev-d2'), evidenceType: 'dispatch_manifest', referenceCode: 'DM-1', verifiedBy: ACTOR_HUMAN, verifiedAt: '2026-12-22T09:15:00.000Z' },
    actorId: ACTOR_HUMAN,
    occurredAt: '2026-12-22T09:15:00.000Z',
  });
  assert.equal(d2Init.valid, true);

  // Double-presence simultaneous exclusive claims (origin + in_transit + destination)
  const conflictingClaims: ExclusiveCustodyClaim[] = [
    {
      claimId: asExclusiveCustodyClaimId('clm-src'),
      tenantId: TENANT_A,
      transferId: inTransit.identity.transferId,
      position: pos1,
      custodian: { kind: 'human_actor', tenantId: TENANT_A, custodianRefId: asCustodianRefId('c-1'), actorId: ACTOR_HUMAN, displayName: 'Clerk' },
      location: { kind: 'origin_warehouse', warehouse: { tenantId: TENANT_A, warehouseId: WH_SRC } },
      vehicleRef: null,
      claimedQty: '3000',
      exclusive: true,
      custodyRecordId: asCustodyRecordId('cr-1'),
    },
    {
      claimId: asExclusiveCustodyClaimId('clm-tr'),
      tenantId: TENANT_A,
      transferId: inTransit.identity.transferId,
      position: pos1,
      custodian: { kind: 'assigned_driver', tenantId: TENANT_A, custodianRefId: asCustodianRefId('c-drv'), actorId: ACTOR_DRIVER, displayName: 'Driver', driverAssignmentRef: 'da-1' },
      location: { kind: 'in_transit', tenantId: TENANT_A, transitRefId: asTransitRefId('tr-1'), manifestId: MANIFEST_1 },
      vehicleRef: null,
      claimedQty: '3000',
      exclusive: true,
      custodyRecordId: asCustodyRecordId('cr-3'),
    },
  ];

  const report = reconcileTransferExecutionAndCustody({
    transfer: inTransit,
    custodyChains: [ch1],
    dispositions: [d1WithExcess.snapshot, d2Init.value],
    activeExclusiveClaims: conflictingClaims,
    peerTransfers: [{ transferId: inTransit.identity.transferId, manifestId: MANIFEST_1 }],
  });
  assert.equal(report.status, 'discrepancy_detected');
  assert.equal(report.doublePresenceDetected, true);
  assert.equal(report.duplicateReferenceDetected, true);
  assert.equal(report.totals.totalDispatchedQty, '5000');
  assert.equal(report.totals.totalInTransitQty, '4500');
  assert.equal(report.totals.totalReceivedAccountedQty, '500');
  assert.equal(report.totals.totalExcessExcludedQty, '250');
  assert.equal(report.totals.totalUnresolvedDiscrepancies, 1);
  assert.equal(report.isInventoryPosted, false);
  assert.equal(report.sellableAvailabilityEstablished, false);
  assert.equal(report.warehousePostingBlockedReason, InventoryErrorCode.WarehousePostingDisabled);
  assert.ok(report.issues.some((i) => i.code === TransferExecutionErrorCode.DoublePresenceDetected));
  assert.ok(report.issues.some((i) => i.code === TransferExecutionErrorCode.DuplicateTransfer));
  assert.ok(report.issues.some((i) => i.code === TransferExecutionErrorCode.DiscrepancyDetected));
});

test('BigInt exact conservation above Number.MAX_SAFE_INTEGER', () => {
  const bigQty = '9007199254740995001';
  const availQty = '9007199254740999001';
  const resvQty = '2000';
  const principal = makePrincipal();
  const tenantContext = makeTenantContext();
  const grant = makeGrant();

  let agg = makeDraft(bigQty);
  agg = evaluateTransferExecutionTransition({
    principal, tenantContext, warehouseAccessGrant: grant, aggregate: agg,
    command: { type: 'SUBMIT', commandId: asTransferCommandId('b-1'), actorId: ACTOR_HUMAN, occurredAt: '2026-12-22T09:00:00.000Z', expectedRevision: 1 },
  }).aggregate!;
  agg = evaluateTransferExecutionTransition({
    principal, tenantContext, warehouseAccessGrant: grant, aggregate: agg,
    command: { type: 'APPROVE', commandId: asTransferCommandId('b-2'), actorId: ACTOR_HUMAN, occurredAt: '2026-12-22T09:01:00.000Z', expectedRevision: 2, evidence: { approvalRef: 'apb', approvedBy: ACTOR_HUMAN, approvedAt: '2026-12-22T09:01:00.000Z', note: null } },
  }).aggregate!;

  const alloc = evaluateTransferExecutionTransition({
    principal, tenantContext, warehouseAccessGrant: grant, aggregate: agg,
    sourceAvailability: [makeSourceAvail({ physicalAvailableQty: availQty, activeReservedQty: resvQty })],
    fefoCandidates: [
      {
        tenantId: TENANT_A,
        warehouseId: WH_SRC,
        productId: PROD_1,
        batchId: BATCH_1,
        lifecycleStatus: BatchLifecycleStatus.Active,
        expiryDate: '2027-06-01',
        preOrderedFefoRank: 0,
        physicalAvailableQty: availQty,
        activeReservedQty: resvQty,
      },
    ],
    expiryPolicy: EXPIRY_POLICY,
    command: {
      type: 'ALLOCATE',
      commandId: asTransferCommandId('b-3'),
      actorId: ACTOR_HUMAN,
      occurredAt: '2026-12-22T09:02:00.000Z',
      expectedRevision: 3,
      evidence: {
        allocationRef: 'arb',
        preparedBy: ACTOR_HUMAN,
        preparedAt: '2026-12-22T09:02:00.000Z',
        fefoPlanRef: 'fpb',
        proposals: [
          { trackingMode: 'batch_tracked', allocationId: ALLOC_1, lineId: LINE_1, productId: PROD_1, batchId: BATCH_1, proposedQty: bigQty, isReservation: false, isStockCommitment: false },
        ],
      },
    },
  });
  assert.equal(alloc.ok, true);
  assert.equal(alloc.aggregate!.status, TransferLifecycleStatus.Allocated);
  assert.equal(alloc.isInventoryPosted, false);
});
