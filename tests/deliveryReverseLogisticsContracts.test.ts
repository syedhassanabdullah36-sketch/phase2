import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  asDeliveryAttemptId,
  asDeliveryExceptionId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  asDispatchManifestLineId,
  asDriverReturnDeclarationId,
  asWarehouseReturnHandoverId,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import {
  getReverseLogisticsRecoveryPlaybook,
  REVERSE_LOGISTICS_GOVERNANCE_VERSION,
  REVERSE_LOGISTICS_NON_CLAIMS,
  REVERSE_LOGISTICS_RECOVERY_PLAYBOOKS,
  ReverseLogisticsErrorCode,
  type EvaluateReverseLogisticsInput,
  type ReverseLogisticsRecoveryScenario,
} from '../src/shared/deliveryReverseLogisticsContracts.ts';
import { evaluateReverseLogisticsHandover } from '../src/shared/deliveryReverseLogisticsValidators.ts';
import type {
  DiscrepancyResolutionId,
  InspectionSessionId,
} from '../src/shared/goodsInspectionQualityContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import type {
  DispositionRecommendationId,
  QuarantineCaseId,
} from '../src/shared/warehouseQualityContracts.ts';
import type {
  ReturnDispositionProposalId,
  ReturnInspectionId,
  WarehouseReturnSessionId,
} from '../src/shared/warehouseReturnContracts.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const WH_1 = 'wh-01' as WarehouseId;
const WH_2 = 'wh-02' as WarehouseId;
const TRIP_1 = asDeliveryTripId('trip-1');
const STOP_1 = asDeliveryTripStopId('stop-1');
const ATT_1 = asDeliveryAttemptId('att-1');
const ML_1 = asDispatchManifestLineId('ml-1');
const PROD_1 = 'prod-1' as ProductId;
const PROD_2 = 'prod-2' as ProductId;
const UNIT_CTN = 'unit-ctn' as UnitId;
const UNIT_PCS = 'unit-pcs' as UnitId;
const BATCH_A = 'batch-a' as BatchId;
const BATCH_B = 'batch-b' as BatchId;
const DECL_0 = asDriverReturnDeclarationId('decl-0');
const DECL_1 = asDriverReturnDeclarationId('decl-1');
const HO_1 = asWarehouseReturnHandoverId('ho-1');
const EXC_1 = asDeliveryExceptionId('exc-1');
const P7_RET_1 = 'p7-ret-1' as WarehouseReturnSessionId;
const P7_INSP_1 = 'p7-insp-1' as ReturnInspectionId;
const P7_INSP_SESS = 'p7-insp-sess-1' as InspectionSessionId;
const P7_DISP_1 = 'p7-disp-1' as ReturnDispositionProposalId;
const P7_DISP_REC = 'p7-disp-rec-1' as DispositionRecommendationId;
const P7_Q_1 = 'p7-q-1' as QuarantineCaseId;
const P7_DISC_1 = 'p7-disc-1' as DiscrepancyResolutionId;
const DRIVER = 'actor-driver-1' as ActorId;
const RECEIVER = 'actor-receiver-1' as ActorId;
const INSPECTOR = 'actor-inspector-1' as ActorId;
const APPROVER = 'actor-approver-1' as ActorId;
const HASH_1 = 'c'.repeat(64);
const HASH_2 = 'd'.repeat(64);
const NOW = '2026-12-27T12:00:00Z';

function makeBaseInput(
  overrides: Partial<EvaluateReverseLogisticsInput> = {},
): EvaluateReverseLogisticsInput {
  return {
    operationId: 'op-rev-1',
    requestHashSha256: HASH_1,
    action: 'receive_physical_handover',
    tenantId: TENANT,
    warehouseId: WH_1,
    expectedWarehouseId: WH_1,
    tripId: TRIP_1,
    tripStatus: 'returning',
    declarationId: DECL_1,
    declarationTenantId: TENANT,
    currentDeclarationStatus: 'pending_warehouse_unload',
    targetDeclarationStatus: 'handed_over_uninspected',
    declarationVersion: 1,
    expectedDeclarationVersion: 1,
    returnHandoverId: HO_1,
    currentHandoverStatus: null,
    targetHandoverStatus: null,
    handoverVersion: null,
    expectedHandoverVersion: null,
    p7ReturnSessionId: P7_RET_1,
    p7ReturnSessionStatus: 'received_uninspected',
    p7Authority: {
      p7ReturnGovernanceAvailable: true,
      p7InspectionAvailable: true,
      p7QualityDispositionAvailable: true,
      p33StockMovementAvailable: false,
    },
    lines: [
      {
        manifestLineId: ML_1,
        tripId: TRIP_1,
        stopId: STOP_1,
        attemptId: ATT_1,
        productId: PROD_1,
        expectedProductId: PROD_1,
        baseUnitId: UNIT_CTN,
        expectedBaseUnitId: UNIT_CTN,
        batchId: BATCH_A,
        expectedBatchId: BATCH_A,
        eligibleNotDeliveredQty: asScaledQuantity(5_000n),
        priorDeclaredReturnQty: asScaledQuantity(0n),
        declaredReturnQty: asScaledQuantity(5_000n),
        declarationReason: 'Outlet closed; full undelivered load returned',
        priorPhysicallyReceivedQty: asScaledQuantity(0n),
        physicallyReceivedQty: asScaledQuantity(5_000n),
        disputedQty: asScaledQuantity(0n),
        damagedQty: asScaledQuantity(0n),
        unreceivedOrUnresolvedQty: asScaledQuantity(0n),
        excessAuthorityEvidenceRef: null,
        conditionClassification: null,
        requiresQuarantine: false,
        quarantineCaseId: null,
        inspectionId: null,
        inspectionSessionId: null,
        dispositionProposalId: null,
        dispositionRecommendationId: null,
        dispositionAction: null,
        qualityDispositionAction: null,
        discrepancyResolutionId: null,
        exceptionRefId: null,
      },
    ],
    priorReturnHistory: [
      {
        declarationId: DECL_0,
        returnHandoverId: null,
        physicallyReceivedByLineId: new Map(),
        recordedAtUtc: '2026-12-27T11:30:00Z',
        reason: 'Earlier draft declaration log',
      },
    ],
    existingHandoverIds: [],
    actors: {
      driverActorId: DRIVER,
      driverActorKind: ActorKind.HumanUser,
      warehouseReceiverActorId: RECEIVER,
      warehouseReceiverActorKind: ActorKind.HumanUser,
      inspectorActorId: INSPECTOR,
      inspectorActorKind: ActorKind.HumanUser,
      approverActorId: APPROVER,
      approverActorKind: ActorKind.HumanUser,
    },
    auth: {
      authResolverAvailable: true,
      tenantContext: { tenantId: TENANT, isolationMode: 'strict_row_scoped', source: 'auth_token' },
      principal: {
        actorId: RECEIVER,
        actorKind: ActorKind.HumanUser,
        tenantId: TENANT,
        roleIds: ['warehouse_receiver'],
        permissions: [
          DELIVERY_PROVISIONAL_PERMISSIONS.RETURN_DECLARE,
          DELIVERY_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_HANDOVER,
          DELIVERY_PROVISIONAL_PERMISSIONS.EXCEPTION_RESOLVE,
        ],
      },
      untrustedClientClaims: null,
    },
    reason: 'Dock count matched driver declaration uninspected',
    evidenceKeys: ['dock_count_ref'],
    referenceKeys: ['declaration_id', 'return_handover_id'],
    evaluatedAtUtc: NOW,
    priorOperationHashes: new Map(),
    requestedAuthorityClaims: null,
    ...overrides,
  };
}

describe('P8.13 — Reverse Logistics & Warehouse Return Handover', () => {
  it('validates physical dock handover via P8.04 separating all 6 lifecycle boundaries and strict non-claims', () => {
    const out = evaluateReverseLogisticsHandover(makeBaseInput());
    assert.equal(out.allowed, true);
    assert.equal(out.p804DeclarationTransitionAllowed, true);
    assert.equal(out.nextDeclarationVersion, 2);
    assert.equal(out.conservationBalanced, true);
    assert.equal(out.p7AuthorityUnavailable, false);
    assert.equal(out.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(out.governanceVersion, REVERSE_LOGISTICS_GOVERNANCE_VERSION);
    assert.equal(out.totalDeclaredQty, 5_000n);
    assert.equal(out.totalPhysicallyReceivedQty, 5_000n);
    assert.equal(out.totalUnreceivedOrUnresolvedQty, 0n);
    assert.deepEqual(out.preservedDeclarationHistoryIds, [DECL_0]);

    assert.equal(out.stages.driverDeclaredForReturn, true);
    assert.equal(out.stages.preparedForHandover, true);
    assert.equal(out.stages.warehousePhysicallyReceived, true);
    assert.equal(out.stages.warehouseVerifiedQtyAndCondition, false);
    assert.equal(out.stages.p7DeterminedDisposition, false);
    assert.equal(out.stages.p33AuthorizedStockMovement, false);

    assert.equal(out.executesLiveWarehouseReceiving, false);
    assert.equal(out.executesLiveInspection, false);
    assert.equal(out.movesStockLedger, false);
    assert.equal(out.declarationIsWarehouseReceipt, false);
    assert.equal(out.warehouseReceiptIsSellableStock, false);
    assert.equal(out.inspectionIsInventoryPosting, false);
    assert.equal(out.dispositionApprovalIsStockMovement, false);
    assert.equal(out.issuesRefundOrCreditNote, false);
    assert.equal(out.postsFinancialOrKhataMutation, false);
    assert.equal(out.replacesP7ReturnAuthority, false);
    assert.equal(out.enablesWarehousePosting, false);
    assert.equal(out.mutatesP7Authority, false);
    assert.equal(out.isLiveAuthorization, false);
    assert.equal(out.isPersisted, false);
    assert.equal(out.hasStockBalanceMutation, false);
    assert.equal(REVERSE_LOGISTICS_NON_CLAIMS.lockSubTier, '5.75');
    assert.equal(Object.isFrozen(out), true);
  });

  it('blocks cross-tenant, wrong warehouse, over-declaration, double receipt, quantity mismatch, and SKU/unit/batch substitution', () => {
    const base = makeBaseInput();

    const crossTenant = evaluateReverseLogisticsHandover(
      makeBaseInput({ declarationTenantId: OTHER_TENANT }),
    );
    assert.equal(crossTenant.allowed, false);
    assert.ok(crossTenant.issues.some((i) => i.code === ReverseLogisticsErrorCode.CrossTenantMismatch));

    const wrongWh = evaluateReverseLogisticsHandover(makeBaseInput({ warehouseId: WH_2 }));
    assert.equal(wrongWh.allowed, false);
    assert.ok(wrongWh.issues.some((i) => i.code === ReverseLogisticsErrorCode.WarehouseMismatch));

    const overDecl = evaluateReverseLogisticsHandover(
      makeBaseInput({
        lines: [{ ...base.lines[0], declaredReturnQty: asScaledQuantity(6_000n) }],
      }),
    );
    assert.equal(overDecl.allowed, false);
    assert.ok(
      overDecl.issues.some((i) => i.code === ReverseLogisticsErrorCode.OverDeclarationForbidden),
    );

    const doubleReceipt = evaluateReverseLogisticsHandover(
      makeBaseInput({ existingHandoverIds: [HO_1] }),
    );
    assert.equal(doubleReceipt.allowed, false);
    assert.ok(
      doubleReceipt.issues.some((i) => i.code === ReverseLogisticsErrorCode.DoubleReceiptForbidden),
    );

    const qtyMismatch = evaluateReverseLogisticsHandover(
      makeBaseInput({
        lines: [
          {
            ...base.lines[0],
            physicallyReceivedQty: asScaledQuantity(3_000n),
            unreceivedOrUnresolvedQty: asScaledQuantity(1_000n), // 3000 + 1000 != 5000
          },
        ],
      }),
    );
    assert.equal(qtyMismatch.allowed, false);
    assert.equal(qtyMismatch.conservationBalanced, false);
    assert.ok(
      qtyMismatch.issues.some((i) => i.code === ReverseLogisticsErrorCode.ReceiptConservationMismatch),
    );

    const batchSub = evaluateReverseLogisticsHandover(
      makeBaseInput({
        lines: [
          {
            ...base.lines[0],
            productId: PROD_2,
            baseUnitId: UNIT_PCS,
            batchId: BATCH_B,
          },
        ],
      }),
    );
    assert.equal(batchSub.allowed, false);
    assert.ok(batchSub.issues.some((i) => i.code === ReverseLogisticsErrorCode.SkuUnitBatchMismatch));
  });

  it('enforces partial receipt discrepancy evidence, damaged/quarantine safety, missing P7 authority, unauthorized disposition, and BigInt precision', () => {
    const base = makeBaseInput();

    const partialNoException = evaluateReverseLogisticsHandover(
      makeBaseInput({
        lines: [
          {
            ...base.lines[0],
            physicallyReceivedQty: asScaledQuantity(3_000n),
            unreceivedOrUnresolvedQty: asScaledQuantity(2_000n),
            exceptionRefId: null,
            discrepancyResolutionId: null,
          },
        ],
      }),
    );
    assert.equal(partialNoException.allowed, false);
    assert.ok(
      partialNoException.issues.some(
        (i) => i.code === ReverseLogisticsErrorCode.DiscrepancyEvidenceRequired,
      ),
    );

    const damagedUnsafe = evaluateReverseLogisticsHandover(
      makeBaseInput({
        action: 'propose_disposition',
        currentDeclarationStatus: 'handed_over_uninspected',
        targetDeclarationStatus: 'handed_over_uninspected',
        p7Authority: {
          p7ReturnGovernanceAvailable: false,
          p7InspectionAvailable: false,
          p7QualityDispositionAvailable: false,
          p33StockMovementAvailable: false,
        },
        lines: [
          {
            ...base.lines[0],
            damagedQty: asScaledQuantity(2_000n),
            conditionClassification: 'damaged',
            requiresQuarantine: true,
            quarantineCaseId: null,
            dispositionAction: 'restock_to_saleable',
            qualityDispositionAction: 'release_to_saleable',
            exceptionRefId: EXC_1,
            discrepancyResolutionId: P7_DISC_1,
          },
        ],
        actors: { ...base.actors, inspectorActorId: DRIVER, approverActorId: DRIVER },
      }),
    );
    assert.equal(damagedUnsafe.allowed, false);
    assert.equal(damagedUnsafe.p7AuthorityUnavailable, true);
    assert.ok(
      damagedUnsafe.issues.some((i) => i.code === ReverseLogisticsErrorCode.P7AuthorityUnavailable),
    );
    assert.ok(
      damagedUnsafe.issues.some((i) => i.code === ReverseLogisticsErrorCode.UnsafeSaleableDisposition),
    );
    assert.ok(damagedUnsafe.issues.some((i) => i.code === ReverseLogisticsErrorCode.QuarantineRequired));
    assert.ok(
      damagedUnsafe.issues.some((i) => i.code === ReverseLogisticsErrorCode.UnauthorizedDisposition),
    );

    const validDisposition = evaluateReverseLogisticsHandover(
      makeBaseInput({
        action: 'propose_disposition',
        currentDeclarationStatus: 'handed_over_uninspected',
        targetDeclarationStatus: 'handed_over_uninspected',
        lines: [
          {
            ...base.lines[0],
            damagedQty: asScaledQuantity(2_000n),
            conditionClassification: 'damaged',
            requiresQuarantine: true,
            quarantineCaseId: P7_Q_1,
            inspectionId: P7_INSP_1,
            inspectionSessionId: P7_INSP_SESS,
            dispositionProposalId: P7_DISP_1,
            dispositionRecommendationId: P7_DISP_REC,
            dispositionAction: 'hold_quarantine',
            qualityDispositionAction: 'hold_quarantine',
            exceptionRefId: EXC_1,
            discrepancyResolutionId: P7_DISC_1,
          },
        ],
      }),
    );
    assert.equal(validDisposition.allowed, true);
    assert.equal(validDisposition.stages.warehouseVerifiedQtyAndCondition, true);
    assert.equal(validDisposition.stages.p7DeterminedDisposition, true);
    assert.equal(validDisposition.stages.p33AuthorizedStockMovement, false);

    const bigIntCheck = evaluateReverseLogisticsHandover(
      makeBaseInput({
        lines: [
          {
            ...base.lines[0],
            eligibleNotDeliveredQty: asScaledQuantity(9_007_199_254_740_993n),
            declaredReturnQty: asScaledQuantity(9_007_199_254_740_993n),
            physicallyReceivedQty: asScaledQuantity(9_007_199_254_740_992n),
            unreceivedOrUnresolvedQty: asScaledQuantity(1n),
            exceptionRefId: EXC_1,
          },
        ],
      }),
    );
    assert.equal(bigIntCheck.allowed, true);
    assert.equal(bigIntCheck.totalPhysicallyReceivedQty, 9_007_199_254_740_992n);
  });

  it('rejects duplicate operations, stale versions, closed trip unresolved returns, SoD, NO_AI, and untrusted auth claims', () => {
    const base = makeBaseInput();

    const replayConflict = evaluateReverseLogisticsHandover(
      makeBaseInput({
        declarationVersion: 3,
        expectedDeclarationVersion: 1,
        tripStatus: 'closed',
        lines: [
          {
            ...base.lines[0],
            physicallyReceivedQty: asScaledQuantity(4_000n),
            unreceivedOrUnresolvedQty: asScaledQuantity(1_000n),
            exceptionRefId: EXC_1,
          },
        ],
        priorOperationHashes: new Map([['op-rev-1', HASH_2]]),
        actors: { ...base.actors, warehouseReceiverActorId: DRIVER },
        auth: {
          authResolverAvailable: false,
          tenantContext: { tenantId: TENANT, isolationMode: 'strict_row_scoped', source: 'header_unverified' },
          principal: { ...base.auth.principal, actorKind: ActorKind.AiAgent },
          untrustedClientClaims: { bypassAuth: true, bypassSod: true },
        },
      }),
    );
    assert.equal(replayConflict.allowed, false);
    assert.ok(
      replayConflict.issues.some((i) => i.code === ReverseLogisticsErrorCode.IdempotencyPayloadConflict),
    );
    assert.ok(replayConflict.issues.some((i) => i.code === ReverseLogisticsErrorCode.StaleVersion));
    assert.ok(
      replayConflict.issues.some(
        (i) => i.code === ReverseLogisticsErrorCode.TripClosedUnresolvedReturn,
      ),
    );
    assert.ok(replayConflict.issues.some((i) => i.code === ReverseLogisticsErrorCode.SodViolation));
    assert.ok(replayConflict.issues.some((i) => i.code === ReverseLogisticsErrorCode.AiActorForbidden));
    assert.ok(replayConflict.issues.some((i) => i.code === ReverseLogisticsErrorCode.AuthUnavailable));
    assert.ok(
      replayConflict.issues.some((i) => i.code === ReverseLogisticsErrorCode.UntrustedAuthClaim),
    );
  });

  it('defines all 12 history-preserving recovery playbooks, evaluates deterministically, and passes static purity hygiene', () => {
    const scenarios: ReverseLogisticsRecoveryScenario[] = [
      'driver_return_exceeds_eligible_qty',
      'missing_physical_goods',
      'wrong_sku_unit_or_batch',
      'damaged_goods',
      'duplicate_warehouse_acknowledgement',
      'partial_physical_receipt',
      'driver_warehouse_quantity_disagreement',
      'interrupted_return_handover',
      'inspection_or_disposition_unavailable',
      'stale_return_version',
      'quarantine_requirement',
      'trip_closed_with_unresolved_returns',
    ];
    assert.equal(Object.keys(REVERSE_LOGISTICS_RECOVERY_PLAYBOOKS).length, 12);
    for (const s of scenarios) {
      const pb = getReverseLogisticsRecoveryPlaybook(s);
      assert.equal(pb.preservesOriginalDeclarationsAndAcks, true);
      assert.equal(pb.autoConvertsDeclaredToReceived, false);
      assert.equal(pb.autoPostsStockMovement, false);
      assert.equal(pb.autoMarksSaleable, false);
    }

    const input = makeBaseInput();
    assert.deepEqual(
      evaluateReverseLogisticsHandover(input),
      evaluateReverseLogisticsHandover(input),
    );

    const forbiddenTokens = [
      'Date.now(',
      'new Date(',
      'Math.random(',
      'fetch(',
      'node:fs',
      'process.env',
      'window.',
      'localStorage',
      'sessionStorage',
    ];
    for (const file of [
      'src/shared/deliveryReverseLogisticsContracts.ts',
      'src/shared/deliveryReverseLogisticsValidators.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      for (const tok of forbiddenTokens) {
        assert.equal(src.includes(tok), false, `${file} must not contain '${tok}'`);
      }
    }
  });
});
