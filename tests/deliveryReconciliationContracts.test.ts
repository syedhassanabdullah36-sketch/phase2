import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  asCollectionDeclarationId,
  asDeliveryAttemptId,
  asDeliveryExceptionId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  asDispatchManifestLineId,
  asDriverReturnDeclarationId,
  asDriverSettlementId,
  asExpectedCollectionId,
  asPodRecordId,
  asWarehouseReturnHandoverId,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import {
  getReconciliationRecoveryPlaybook,
  RECONCILIATION_GOVERNANCE_VERSION,
  RECONCILIATION_NON_CLAIMS,
  RECONCILIATION_RECOVERY_PLAYBOOKS,
  ReconciliationErrorCode,
  type EvaluateDeliveryReconciliationInput,
  type ReconciliationCollectionItemInput,
  type ReconciliationEvidenceItemInput,
  type ReconciliationQuantityLineInput,
  type ReconciliationRecoveryScenario,
} from '../src/shared/deliveryReconciliationContracts.ts';
import { evaluateDeliveryReconciliation } from '../src/shared/deliveryReconciliationValidators.ts';
import { asPaisa } from '../src/shared/money.ts';
import type { CustomerId } from '../src/shared/partyIdentityContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { InvoiceId, SalesOrderId } from '../src/shared/salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const WH_1 = 'wh-01' as WarehouseId;
const WH_2 = 'wh-02' as WarehouseId;
const TRIP_1 = asDeliveryTripId('trip-101');
const STOP_1 = asDeliveryTripStopId('stop-201');
const ATT_1 = asDeliveryAttemptId('att-301');
const ML_1 = asDispatchManifestLineId('ml-401');
const SO_1 = 'so-501' as SalesOrderId;
const INV_1 = 'inv-601' as InvoiceId;
const CUST_1 = 'cust-701' as CustomerId;
const PROD_1 = 'prod-801' as ProductId;
const PROD_2 = 'prod-802' as ProductId;
const UNIT_CTN = 'unit-ctn' as UnitId;
const UNIT_PCS = 'unit-pcs' as UnitId;
const BATCH_A = 'batch-a' as BatchId;
const BATCH_B = 'batch-b' as BatchId;
const RET_DECL_1 = asDriverReturnDeclarationId('ret-decl-1');
const RET_HO_1 = asWarehouseReturnHandoverId('ret-ho-1');
const POD_1 = asPodRecordId('pod-1');
const EXP_1 = asExpectedCollectionId('exp-1');
const COL_DECL_1 = asCollectionDeclarationId('col-decl-1');
const SETT_1 = asDriverSettlementId('sett-1');
const EXC_1 = asDeliveryExceptionId('exc-1');

const INITIATOR = 'actor-init' as ActorId;
const REVIEWER = 'actor-review' as ActorId;
const PROPOSER = 'actor-propose' as ActorId;
const APPROVER = 'actor-approve' as ActorId;

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const DIGEST_1 = '1'.repeat(64);
const TS = '2026-12-27T12:00:00.000Z';

function makeQtyLine(
  overrides: Partial<ReconciliationQuantityLineInput> = {},
): ReconciliationQuantityLineInput {
  return {
    manifestLineId: ML_1,
    tenantId: TENANT,
    sourceOperationId: 'src-qty-1',
    sourceVersion: 1,
    expectedSourceVersion: 1,
    stopId: STOP_1,
    attemptId: ATT_1,
    salesOrderId: SO_1,
    productId: PROD_1,
    expectedProductId: PROD_1,
    baseUnitId: UNIT_CTN,
    expectedBaseUnitId: UNIT_CTN,
    batchId: BATCH_A,
    expectedBatchId: BATCH_A,
    loadedQty: asScaledQuantity(10_000n),
    custodyAcknowledgedQty: asScaledQuantity(10_000n),
    deliveredQty: asScaledQuantity(8_000n),
    notDeliveredQty: asScaledQuantity(2_000n),
    notDeliveredBreakdown: {
      proposedReturnQty: asScaledQuantity(2_000n),
      returnPhysicallyUnverifiedQty: asScaledQuantity(0n),
      disputedQty: asScaledQuantity(0n),
      stillInCustodyQty: asScaledQuantity(0n),
      unresolvedQty: asScaledQuantity(0n),
    },
    returnDeclarationId: RET_DECL_1,
    driverDeclaredReturnQty: asScaledQuantity(2_000n),
    warehouseReturnHandoverId: RET_HO_1,
    warehousePhysicallyReceivedReturnQty: asScaledQuantity(2_000n),
    disputedReturnQty: asScaledQuantity(0n),
    unresolvedReturnQty: asScaledQuantity(0n),
    exceptionRefId: null,
    evidenceRefs: ['ev://qty-1'],
    ...overrides,
  };
}

function makeEvidenceItem(
  overrides: Partial<ReconciliationEvidenceItemInput> = {},
): ReconciliationEvidenceItemInput {
  return {
    stopId: STOP_1,
    attemptId: ATT_1,
    tenantId: TENANT,
    sourceOperationId: 'src-ev-1',
    sourceVersion: 1,
    expectedSourceVersion: 1,
    outcomeRecorded: true,
    conflictingOutcomeFlag: false,
    podRecordId: POD_1,
    podStatus: 'verified',
    evidenceRefs: ['ev://pod-1'],
    exceptionRefId: null,
    ...overrides,
  };
}

function makeCollectionItem(
  overrides: Partial<ReconciliationCollectionItemInput> = {},
): ReconciliationCollectionItemInput {
  return {
    expectedCollectionId: EXP_1,
    declarationId: COL_DECL_1,
    settlementId: SETT_1,
    tenantId: TENANT,
    sourceOperationId: 'src-col-1',
    sourceVersion: 1,
    expectedSourceVersion: 1,
    stopId: STOP_1,
    customerId: CUST_1,
    salesOrderId: SO_1,
    invoiceId: INV_1,
    paymentMethod: 'cash',
    currency: 'PKR',
    expectedAmountPaisa: asPaisa(500_000n),
    declaredAmountPaisa: asPaisa(500_000n),
    handedOverAmountPaisa: asPaisa(500_000n),
    verifiedAmountPaisa: asPaisa(500_000n),
    financialAuthorityAckRef: null,
    financialAuthorityAcceptedAmountPaisa: null,
    postedAmountPaisa: null,
    evidenceRefs: ['ev://col-1'],
    evidenceDigests: [DIGEST_1],
    exceptionRefId: null,
    ...overrides,
  };
}

function makeBaseInput(
  overrides: Partial<EvaluateDeliveryReconciliationInput> = {},
): EvaluateDeliveryReconciliationInput {
  return {
    operationId: 'op-rec-001',
    requestHashSha256: HASH_A,
    action: 'calculate_reconciliation',
    tenantId: TENANT,
    tripId: TRIP_1,
    warehouseId: WH_1,
    expectedWarehouseId: WH_1,
    reconciliationId: 'rec-trip-101',
    reconciliationVersion: 1,
    expectedReconciliationVersion: 1,
    currentP804Status: 'incomplete',
    targetP804Status: 'incomplete',
    currentStage: 'draft',
    quantityLines: [makeQtyLine()],
    evidenceItems: [makeEvidenceItem()],
    collectionItems: [makeCollectionItem()],
    openExceptionIds: [],
    authorities: {
      p33StockAuthorityAvailable: false,
      p5PartyAuthorityAvailable: true,
      p6CommercialAuthorityAvailable: true,
      p6PaymentsPostingAvailable: false,
      p7WarehouseAuthorityAvailable: true,
    },
    priorSnapshots: [
      {
        snapshotId: 'snap-v0',
        tenantId: TENANT,
        version: 1,
        p804Status: 'incomplete',
        stage: 'draft',
        recordedAtUtc: TS,
        varianceIds: [],
      },
    ],
    priorSourceOperationIds: [],
    resolutionProposal: null,
    actors: {
      initiatorActorId: INITIATOR,
      initiatorActorKind: ActorKind.HumanUser,
      reviewerActorId: REVIEWER,
      reviewerActorKind: ActorKind.HumanUser,
      proposerActorId: PROPOSER,
      proposerActorKind: ActorKind.HumanUser,
      approverActorId: APPROVER,
      approverActorKind: ActorKind.HumanUser,
    },
    auth: {
      authResolverAvailable: true,
      tenantContext: {
        tenantId: TENANT,
        isolationMode: 'strict_row_scoped',
        source: 'auth_token',
      },
      principal: {
        actorId: INITIATOR,
        actorKind: ActorKind.HumanUser,
        tenantId: TENANT,
        roleIds: ['reconciliation_analyst'],
        permissions: [
          DELIVERY_PROVISIONAL_PERMISSIONS.RECONCILIATION_READ,
          DELIVERY_PROVISIONAL_PERMISSIONS.EXCEPTION_RESOLVE,
        ],
      },
    },
    reason: 'Routine trip reconciliation calculation.',
    evidenceKeys: ['reconciliation_snapshot_ref'],
    referenceKeys: ['trip_id', 'reconciliation_ref'],
    evaluatedAtUtc: TS,
    ...overrides,
  };
}

function hasCode(
  res: ReturnType<typeof evaluateDeliveryReconciliation>,
  code: ReconciliationErrorCode,
): boolean {
  return res.issues.some((i) => i.code === code);
}

describe('P8.15 Delivery Reconciliation & Variance Governance', () => {
  it('separates quantity, evidence, and monetary domains and preserves strict non-claims', () => {
    const res = evaluateDeliveryReconciliation(makeBaseInput());
    assert.equal(res.allowed, true);
    assert.equal(res.governanceVersion, RECONCILIATION_GOVERNANCE_VERSION);
    assert.equal(res.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(res.lockSubTier, '5.75');
    assert.equal(res.warehousePostingFlag, 'WAREHOUSE_POSTING_DISABLED');
    assert.deepEqual(res.preservedSnapshotIds, ['snap-v0']);

    // Domain A: exact BigInt conservation.
    assert.equal(res.quantitySummary.conservationBalanced, true);
    assert.equal(res.quantitySummary.totalLoadedQty, 10_000n);
    assert.equal(res.quantitySummary.totalDeliveredQty, 8_000n);
    assert.equal(res.quantitySummary.totalNotDeliveredQty, 2_000n);
    assert.equal(res.quantitySummary.totalDriverDeclaredReturnQty, 2_000n);
    assert.equal(res.quantitySummary.totalWarehousePhysicallyReceivedReturnQty, 2_000n);
    assert.equal(res.quantitySummary.totalConservationDeltaQty, 0n);

    // Domain B: POD evidence.
    assert.equal(res.evidenceSummary.verifiedPodCount, 1);
    assert.equal(res.evidenceSummary.missingPodCount, 0);
    assert.equal(res.evidenceSummary.disputedOrRejectedPodCount, 0);

    // Domain C: monetary reconciliation — posted remains strictly null.
    assert.equal(res.monetarySummary.currency, 'PKR');
    assert.equal(res.monetarySummary.totalDeclaredPaisa, 500_000n);
    assert.equal(res.monetarySummary.totalVerifiedPaisa, 500_000n);
    assert.equal(res.monetarySummary.varianceDeclaredMinusVerifiedPaisa, 0n);
    assert.equal(res.monetarySummary.totalPostedPaisa, null);
    assert.equal(res.monetarySummary.financialAuthorityUnavailable, true);
    assert.ok(res.variances.some((v) => v.category === 'financial_authority_unavailable'));
    assert.equal(res.nextLifecycleStage, 'variances_identified');

    // Non-claims.
    assert.equal(res.executesStockMovementOrAdjustment, false);
    assert.equal(res.executesWarehouseReceiptOrDisposition, false);
    assert.equal(res.issuesReceiptOrRefund, false);
    assert.equal(res.postsInvoiceOrArOrKhata, false);
    assert.equal(res.postsFinancialLedger, false);
    assert.equal(res.autoWritesOffVariance, false);
    assert.equal(res.resolutionProposalIsApprovedResolution, false);
    assert.equal(res.reconciledEvidenceIsStockLedgerReconciled, false);
    assert.equal(res.reconciledEvidenceIsFinancialLedgerReconciled, false);
    assert.equal(res.declaredReturnIsPhysicallyReceived, false);
    assert.equal(RECONCILIATION_NON_CLAIMS.enablesWarehousePosting, false);
  });

  it('rejects cross-tenant refs, warehouse mismatch, and untrusted client status/approval claims', () => {
    const res = evaluateDeliveryReconciliation(
      makeBaseInput({
        warehouseId: WH_2,
        quantityLines: [makeQtyLine({ tenantId: OTHER_TENANT })],
        priorSnapshots: [
          {
            snapshotId: 'snap-bad',
            tenantId: OTHER_TENANT,
            version: 1,
            p804Status: 'incomplete',
            stage: 'draft',
            recordedAtUtc: TS,
            varianceIds: [],
          },
        ],
        auth: {
          ...makeBaseInput().auth,
          untrustedClientClaims: {
            assertedReconciliationStatus: 'balanced',
            assertedApproved: true,
          },
        },
      }),
    );
    assert.equal(res.allowed, false);
    assert.equal(hasCode(res, ReconciliationErrorCode.CrossTenantMismatch), true);
    assert.equal(hasCode(res, ReconciliationErrorCode.WarehouseMismatch), true);
    assert.equal(hasCode(res, ReconciliationErrorCode.UntrustedAuthClaim), true);
  });

  it('detects quantity double counting, missing/excess quantities, and SKU/unit/batch mismatch', () => {
    const dup = evaluateDeliveryReconciliation(
      makeBaseInput({
        quantityLines: [
          makeQtyLine({ sourceOperationId: 'src-qty-1' }),
          makeQtyLine({ sourceOperationId: 'src-qty-2' }),
        ],
      }),
    );
    assert.equal(dup.allowed, false);
    assert.equal(hasCode(dup, ReconciliationErrorCode.DoubleCountingForbidden), true);

    const missing = evaluateDeliveryReconciliation(
      makeBaseInput({
        quantityLines: [
          makeQtyLine({
            deliveredQty: asScaledQuantity(7_000n),
            notDeliveredQty: asScaledQuantity(2_000n),
          }),
        ],
      }),
    );
    assert.equal(missing.allowed, false);
    assert.equal(hasCode(missing, ReconciliationErrorCode.QuantityConservationMismatch), true);
    assert.equal(missing.quantitySummary.totalConservationDeltaQty, -1_000n);
    assert.ok(missing.variances.some((v) => v.category === 'missing_quantity'));

    const excess = evaluateDeliveryReconciliation(
      makeBaseInput({
        quantityLines: [
          makeQtyLine({
            deliveredQty: asScaledQuantity(9_000n),
            notDeliveredQty: asScaledQuantity(2_000n),
          }),
        ],
      }),
    );
    assert.equal(excess.allowed, false);
    assert.equal(excess.quantitySummary.totalConservationDeltaQty, 1_000n);
    assert.ok(excess.variances.some((v) => v.category === 'excess_quantity'));

    const mismatch = evaluateDeliveryReconciliation(
      makeBaseInput({
        quantityLines: [
          makeQtyLine({
            productId: PROD_2,
            baseUnitId: UNIT_PCS,
            batchId: BATCH_B,
          }),
        ],
      }),
    );
    assert.equal(mismatch.allowed, false);
    assert.equal(hasCode(mismatch, ReconciliationErrorCode.SkuUnitBatchMismatch), true);
    assert.ok(mismatch.variances.some((v) => v.category === 'wrong_sku_unit_batch'));
  });

  it('never treats driver-declared return as physically received stock', () => {
    const unreceived = evaluateDeliveryReconciliation(
      makeBaseInput({
        quantityLines: [makeQtyLine({ warehousePhysicallyReceivedReturnQty: null })],
      }),
    );
    assert.equal(unreceived.allowed, false);
    assert.equal(hasCode(unreceived, ReconciliationErrorCode.ReturnNotReceived), true);
    assert.equal(unreceived.quantitySummary.totalWarehousePhysicallyReceivedReturnQty, null);
    assert.ok(unreceived.variances.some((v) => v.category === 'return_declared_not_received'));

    const partialRet = evaluateDeliveryReconciliation(
      makeBaseInput({
        quantityLines: [
          makeQtyLine({ warehousePhysicallyReceivedReturnQty: asScaledQuantity(1_500n) }),
        ],
      }),
    );
    assert.equal(partialRet.quantitySummary.conservationBalanced, false);
    assert.ok(partialRet.variances.some((v) => v.category === 'warehouse_receipt_discrepancy'));
  });

  it('flags missing or disputed POD and conflicting outcomes', () => {
    const missingPod = evaluateDeliveryReconciliation(
      makeBaseInput({
        evidenceItems: [makeEvidenceItem({ podRecordId: null, podStatus: 'pending_upload' })],
      }),
    );
    assert.equal(missingPod.allowed, false);
    assert.equal(hasCode(missingPod, ReconciliationErrorCode.MissingPodEvidence), true);
    assert.ok(missingPod.variances.some((v) => v.category === 'delivery_evidence_missing'));

    const disputedPod = evaluateDeliveryReconciliation(
      makeBaseInput({
        evidenceItems: [
          makeEvidenceItem({
            podStatus: 'rejected_tampered',
            conflictingOutcomeFlag: true,
          }),
        ],
      }),
    );
    assert.equal(disputedPod.allowed, false);
    assert.equal(hasCode(disputedPod, ReconciliationErrorCode.PodDisputedOrRejected), true);
    assert.equal(hasCode(disputedPod, ReconciliationErrorCode.ConflictingOutcomes), true);
    assert.ok(disputedPod.variances.some((v) => v.category === 'pod_disputed_or_rejected'));
  });

  it('computes Declared - Verified cash variance, rejects currency/float errors and forged posted amounts', () => {
    const shortage = evaluateDeliveryReconciliation(
      makeBaseInput({
        collectionItems: [
          makeCollectionItem({
            declaredAmountPaisa: asPaisa(500_000n),
            verifiedAmountPaisa: asPaisa(460_000n),
          }),
        ],
      }),
    );
    assert.equal(shortage.allowed, false);
    assert.equal(shortage.monetarySummary.varianceDeclaredMinusVerifiedPaisa, 40_000n);
    assert.ok(shortage.variances.some((v) => v.category === 'cash_shortage'));

    const surplus = evaluateDeliveryReconciliation(
      makeBaseInput({
        collectionItems: [
          makeCollectionItem({
            declaredAmountPaisa: asPaisa(500_000n),
            verifiedAmountPaisa: asPaisa(525_000n),
          }),
        ],
      }),
    );
    assert.equal(surplus.allowed, false);
    assert.equal(surplus.monetarySummary.varianceDeclaredMinusVerifiedPaisa, -25_000n);
    assert.ok(surplus.variances.some((v) => v.category === 'cash_surplus'));

    const forged = evaluateDeliveryReconciliation(
      makeBaseInput({
        collectionItems: [
          makeCollectionItem({
            currency: 'USD' as unknown as 'PKR',
            declaredAmountPaisa: 100.5 as unknown as ReturnType<typeof asPaisa>,
            postedAmountPaisa: asPaisa(0n), // Fabricated zero while authority unavailable!
          }),
        ],
      }),
    );
    assert.equal(forged.allowed, false);
    assert.equal(hasCode(forged, ReconciliationErrorCode.CurrencyMismatch), true);
    assert.equal(hasCode(forged, ReconciliationErrorCode.FloatingPointForbidden), true);
    assert.equal(hasCode(forged, ReconciliationErrorCode.ForgedPostingAmountForbidden), true);
    assert.equal(forged.monetarySummary.totalPostedPaisa, null);
  });

  it('rejects duplicate source ops, stale snapshots/sources, unauthorized closure, NO_AI, and missing authority', () => {
    const dupAndStale = evaluateDeliveryReconciliation(
      makeBaseInput({
        reconciliationVersion: 2,
        expectedReconciliationVersion: 1,
        priorSourceOperationIds: ['src-qty-1'],
        priorOperationHashes: new Map([['op-rec-001', HASH_B]]),
        quantityLines: [makeQtyLine({ sourceVersion: 3, expectedSourceVersion: 2 })],
      }),
    );
    assert.equal(dupAndStale.allowed, false);
    assert.equal(hasCode(dupAndStale, ReconciliationErrorCode.StaleReconciliationSnapshot), true);
    assert.equal(hasCode(dupAndStale, ReconciliationErrorCode.StaleSourceVersion), true);
    assert.equal(hasCode(dupAndStale, ReconciliationErrorCode.DuplicateSourceOperation), true);
    assert.equal(hasCode(dupAndStale, ReconciliationErrorCode.IdempotencyPayloadConflict), true);

    const badClosure = evaluateDeliveryReconciliation(
      makeBaseInput({
        action: 'attempt_reconciled_closure',
        currentP804Status: 'incomplete',
        targetP804Status: 'balanced',
        openExceptionIds: [EXC_1],
        actors: {
          ...makeBaseInput().actors,
          approverActorId: INITIATOR,
          approverActorKind: ActorKind.AiAgent,
        },
        evidenceKeys: ['reconciliation_snapshot_ref', 'approval_ref'],
      }),
    );
    assert.equal(badClosure.allowed, false);
    assert.equal(hasCode(badClosure, ReconciliationErrorCode.SodViolation), true);
    assert.equal(hasCode(badClosure, ReconciliationErrorCode.AiActorForbidden), true);
    assert.equal(hasCode(badClosure, ReconciliationErrorCode.UpstreamAuthorityUnavailable), true);
    assert.equal(hasCode(badClosure, ReconciliationErrorCode.UnauthorizedVarianceClosure), true);

    // Resolution proposal MUST NEVER be treated as approved resolution.
    const proposal = evaluateDeliveryReconciliation(
      makeBaseInput({
        action: 'propose_resolution',
        resolutionProposal: {
          resolutionCase: 'cash_variance_investigation',
          targetVarianceIds: ['var:1'],
          evidenceRefs: ['ev://prop-1'],
          authorityConfirmationRef: null,
          rationale: 'Submit variance for P6 review.',
        },
      }),
    );
    assert.equal(proposal.nextLifecycleStage, 'resolution_proposed');
    assert.equal(proposal.resolutionProposalIsApprovedResolution, false);
  });

  it('provides all 14 history-preserving recovery playbooks and passes deterministic replay & purity checks', () => {
    const scenarios: readonly ReconciliationRecoveryScenario[] = [
      'quantity_shortage',
      'quantity_surplus',
      'wrong_batch_unit',
      'missing_pod',
      'disputed_delivery',
      'driver_warehouse_return_mismatch',
      'partial_physical_return',
      'cash_shortage',
      'cash_surplus',
      'duplicate_collection_evidence',
      'missing_financial_authority',
      'stale_source_versions',
      'conflicting_reconciliation_results',
      'interrupted_review_or_recovery',
    ];
    assert.equal(Object.keys(RECONCILIATION_RECOVERY_PLAYBOOKS).length, 14);
    for (const s of scenarios) {
      const pb = getReconciliationRecoveryPlaybook(s);
      assert.equal(pb.preservesSourceEvidenceAndPriorVersions, true);
      assert.equal(pb.autoWritesOffVariance, false);
      assert.equal(pb.autoAdjustsStock, false);
      assert.equal(pb.autoPostsRefundOrLedger, false);
    }

    const r1 = evaluateDeliveryReconciliation(makeBaseInput());
    const r2 = evaluateDeliveryReconciliation(makeBaseInput());
    assert.equal(
      JSON.stringify(r1, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      JSON.stringify(r2, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    );

    const src = fs.readFileSync(
      new URL('../src/shared/deliveryReconciliationValidators.ts', import.meta.url),
      'utf8',
    );
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    for (const forbidden of [
      'Date.now',
      'new Date',
      'Math.random',
      '.localeCompare',
      'parseFloat',
      '.toFixed',
      'process.env',
      'localStorage',
      'sessionStorage',
      'console.log',
      'eval(',
      'new Function',
    ]) {
      assert.equal(codeOnly.includes(forbidden), false, `Forbidden token: ${forbidden}`);
    }
  });
});
