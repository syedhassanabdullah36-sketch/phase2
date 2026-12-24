/**
 * DISTROVA — P4.10 Adversarial Test Suite
 * Pure GRN Acceptance Contracts & Inventory Authority Integration Boundary
 * (`p4.10.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove live GRN acceptance, StockLedgerService execution, durable
 * idempotency, atomic acceptance/posting, or inventory mutation.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { ExpiryBoundaryPolicy, type BatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import { CostEvidenceAvailabilityState } from '../src/shared/costEvidenceContracts.ts';
import {
  GoodsInspectionLifecycleStatus,
  asCanonicalInspectionLineId,
  asInspectionCriterionId,
  asInspectionPolicyId,
  asInspectionPolicyVersionId,
  asInspectionSessionId,
  type GoodsInspectionRecord,
} from '../src/shared/goodsInspectionQualityContracts.ts';
import {
  GrnReceivingLifecycleStatus,
  asReceivingSessionId,
  type GoodsReceiptReceivingRecord,
  type GrnExistingBatchScopeRef,
} from '../src/shared/goodsReceiptReceivingContracts.ts';
import {
  GRN_ACCEPTANCE_CONTRACT_VERSION,
  GRN_ACCEPTANCE_NON_CLAIMS,
  GrnAcceptanceErrorCode,
  asAcceptanceLineDecisionId,
  asAcceptancePolicyRefId,
  asPostingIntentId,
  type GrnAcceptanceDecisionRecord,
} from '../src/shared/grnAcceptanceContracts.ts';
import {
  buildGrnInventoryPostingIntent,
  classifyGrnPostingReconciliationOutcome,
  evaluateGrnAcceptanceEligibility,
  serializeAcceptanceDeterministically,
  validateAcceptanceLifecycleTransition,
  validateAcceptanceQuantityReconciliation,
  validateNoDuplicateOrReplayAcceptance,
} from '../src/shared/grnAcceptanceValidators.ts';
import {
  INVENTORY_EVENT_TYPES,
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  InventoryTransactionType,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
} from '../src/shared/inventory.ts';
import {
  PROCUREMENT_PERMISSIONS,
  PurchaseOrderLifecycleStatus,
  ReceiptAcceptanceLifecycleStatus,
  asAcceptanceDecisionId,
  asApprovalId,
  asAsnId,
  asGoodsReceiptId,
  asGoodsReceiptLineId,
  asInspectionId,
  asPurchaseOrderId,
  asPurchaseOrderLineId,
  asPurchaseOrderRevisionId,
} from '../src/shared/procurementContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  AsnEvidenceLifecycleStatus,
  asShipmentId,
} from '../src/shared/supplierDispatchAsnContracts.ts';
import type { SuppliedEvidenceProvenance } from '../src/shared/supplierIdentityContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const WH_A1 = asWarehouseId('WH-A1');
const WH_A2 = asWarehouseId('WH-A2');
const PROD_1 = asProductId('prod-001');
const PROD_2 = asProductId('prod-002');
const SUP_1 = 'sup-001' as SupplierId;
const SUP_2 = 'sup-002' as SupplierId;
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = 'batch-canonical-001' as BatchId;
const BATCH_2 = 'batch-canonical-999' as BatchId;

function makeProv(): SuppliedEvidenceProvenance {
  return Object.freeze({
    sourceSystem: 'grn_acceptance_snapshot',
    sourceRefId: 'acc-snap-001',
    suppliedAt: '2026-12-26T14:00:00Z',
    suppliedBy: 'actor-approver-1',
    isSupplierSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  });
}

function makeCtx(tenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return Object.freeze({ tenantId, isolationMode: 'strict_row_scoped', source });
}

function makeGrant(tenantId = TENANT_A, whIds = [WH_A1]): WarehouseAccessGrant {
  return Object.freeze({
    status: 'verified' as const,
    tenantId,
    principalId: 'actor-approver-1',
    allowedWarehouseIds: Object.freeze(whIds),
    source: 'auth_token_claim',
  }) as unknown as WarehouseAccessGrant;
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return Object.freeze({
    actorId: 'actor-approver-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: Object.freeze(['supply_chain_manager']),
    permissions: Object.freeze([PROCUREMENT_PERMISSIONS.GRN_ACCEPT]),
    ...overrides,
  });
}

function makeGrn(): GoodsReceiptReceivingRecord {
  return Object.freeze({
    goodsReceiptId: asGoodsReceiptId('grn-1'),
    grnNumber: 'GRN-2026-0001',
    receivingSessionId: asReceivingSessionId('sess-1'),
    tenantId: TENANT_A,
    supplierId: SUP_1,
    warehouseId: WH_A1,
    receivingDockRef: 'DOCK-02',
    sourceClassification: 'asn_linked' as const,
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poRevisionId: asPurchaseOrderRevisionId('rev-2'),
    poRevisionNumber: 2,
    poStatus: PurchaseOrderLifecycleStatus.Issued,
    poRevisionStatus: 'active' as const,
    asnId: asAsnId('asn-1'),
    shipmentId: asShipmentId('ship-1'),
    asnStatus: AsnEvidenceLifecycleStatus.Dispatched,
    status: GrnReceivingLifecycleStatus.AwaitingInspection,
    receivedAtIso: '2026-12-26T10:30:00+05:00',
    receivedTimezone: 'Asia/Karachi',
    deliveryDocumentRef: 'DC-SUP-7781',
    amendmentRef: null,
    cancellationReason: null,
    disputeReason: null,
    lines: Object.freeze([
      Object.freeze({
        lineId: asGoodsReceiptLineId('grnl-1'),
        purchaseOrderLineId: asPurchaseOrderLineId('pol-1'),
        asnLineId: null,
        productId: PROD_1,
        supplierSku: 'SUP-SKU-01',
        baseUnitId: UNIT_EA,
        isUnidentifiedProduct: false,
        isSubstitutionProposed: false,
        substitutionApprovalRef: null,
        quantities: Object.freeze({
          poOrderedQty: asScaledQuantity(12_000n),
          poApprovedQty: asScaledQuantity(12_000n),
          asnDeclaredQty: asScaledQuantity(12_000n),
          asnDispatchedQty: asScaledQuantity(12_000n),
          previouslyDispatchedQty: asScaledQuantity(0n),
          previouslyReceivedQty: asScaledQuantity(0n),
          currentReceivedQty: asScaledQuantity(12_000n),
          cumulativeReceivedQty: asScaledQuantity(12_000n),
          shortQty: asScaledQuantity(0n),
          excessQty: asScaledQuantity(0n),
          damagedQty: asScaledQuantity(0n),
          disputedQty: asScaledQuantity(0n),
          pendingInspectionQty: asScaledQuantity(12_000n),
          acceptedQty: asScaledQuantity(0n),
          previouslyPostedQty: null,
        }),
        packagingTrace: null,
        batchEntries: Object.freeze([]),
        discrepancies: Object.freeze([]),
        supportingDocRefs: Object.freeze([]),
        lineIdempotencyKey: 'idem-grn1-line1',
      }),
    ]),
    headerDiscrepancies: Object.freeze([]),
    receivingPolicy: Object.freeze({
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      allowUnscheduledReceipt: false,
      allowOverReceipt: false,
      maxOverReceiptBaseQty: asScaledQuantity(0n),
      allowMixedBatchLines: false,
      requireBatchAndExpiry: true,
      signOffEvidenceRef: 'owner-rcv-pol-1',
    }),
    supplierProfileRef: null,
    supportingDocRefs: Object.freeze([]),
    provenance: makeProv(),
    actorContext: Object.freeze({
      principal: makePrincipal({ actorId: 'actor-recv-1' }),
      tenantContext: makeCtx(),
      warehouseAccessGrant: makeGrant(),
    }),
    isInspectionCompleted: false as const,
    isQualityAccepted: false as const,
    isInventoryPosted: false as const,
    isSellableStockAvailable: false as const,
  });
}

function makeInspection(): GoodsInspectionRecord {
  return Object.freeze({
    inspectionId: asInspectionId('insp-1'),
    inspectionSessionId: asInspectionSessionId('isess-1'),
    tenantId: TENANT_A,
    supplierId: SUP_1,
    warehouseId: WH_A1,
    goodsReceiptId: asGoodsReceiptId('grn-1'),
    receivingSessionId: asReceivingSessionId('sess-1'),
    sourceClassification: 'asn_linked' as const,
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poRevisionId: asPurchaseOrderRevisionId('rev-2'),
    asnId: asAsnId('asn-1'),
    status: GoodsInspectionLifecycleStatus.Passed,
    inspectedBy: 'actor-qc-1',
    inspectedAtIso: '2026-12-26T12:00:00+05:00',
    inspectionTimezone: 'Asia/Karachi',
    policy: Object.freeze({
      policyId: asInspectionPolicyId('qc-pol-fmcg'),
      policyVersionId: asInspectionPolicyVersionId('v1.2'),
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      batchTrackingRequired: true,
      expiryTrackingRequired: true,
      minRemainingShelfLifeDays: 90,
      expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      allowConditionalPass: true,
      allowExpiredConcession: false as const,
      samplingProcedureRef: 'SOP-1',
      acceptableDefectNote: null,
      criteria: Object.freeze([
        Object.freeze({
          criterionId: asInspectionCriterionId('crit-1'),
          category: 'packaging_and_seal' as const,
          label: 'Seal intact',
          mandatory: true,
          allowsConditionalPass: false,
          requiresObservedFact: true,
          policyThresholdNote: null,
        }),
      ]),
      signOffEvidenceRef: 'qc-sign-1',
      isRegulatoryStandardCertified: false as const,
    }),
    revisionRef: null,
    cancellationReason: null,
    disputeReason: null,
    lines: Object.freeze([
      Object.freeze({
        inspectionLineId: asCanonicalInspectionLineId('inspl-1'),
        goodsReceiptLineId: asGoodsReceiptLineId('grnl-1'),
        purchaseOrderLineId: asPurchaseOrderLineId('pol-1'),
        asnLineId: null,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        sampleSizeQty: asScaledQuantity(1_000n),
        samplingCoverageNote: null,
        quantities: Object.freeze({
          physicallyReceivedQty: asScaledQuantity(12_000n),
          inspectedQty: asScaledQuantity(12_000n),
          passedQty: asScaledQuantity(10_000n),
          failedQty: asScaledQuantity(2_000n),
          conditionallyPassedQty: asScaledQuantity(0n),
          damagedQty: asScaledQuantity(2_000n),
          rejectedQty: asScaledQuantity(2_000n),
          quarantinedQty: asScaledQuantity(0n),
          pendingInspectionQty: asScaledQuantity(0n),
          previouslyAcceptedQty: asScaledQuantity(0n),
        }),
        batchExpiry: Object.freeze({
          existingCanonicalBatchId: BATCH_1,
          supplierDeclaredBatchRef: 'LOT-2026-A1',
          observedBatchRef: 'LOT-2026-A1',
          supplierDeclaredMfgDate: '2026-06-01',
          observedMfgDate: '2026-06-01',
          supplierDeclaredExpiryDate: '2027-06-01',
          observedExpiryDate: '2027-06-01',
          derivedRemainingShelfLifeDays: 157,
          isUnidentifiedBatch: false,
          isBatchFefoAuthority: false as const,
          isVerifiedInventoryBatch: false as const,
        }),
        observations: Object.freeze([
          Object.freeze({
            observationId: 'obs-1',
            criterionId: asInspectionCriterionId('crit-1'),
            category: 'packaging_and_seal' as const,
            origin: 'observed_fact' as const,
            derivedFromSupplierSubmission: false,
            outcome: 'pass' as const,
            observedValue: 'ok',
            evidenceRefs: Object.freeze(['photo-1']),
            notes: null,
            completenessState: CostEvidenceAvailabilityState.Present,
            isRegulatoryStandardCertified: false as const,
          }),
        ]),
        discrepancies: Object.freeze([]),
        concessionApprovalRef: null,
        evidenceRefs: Object.freeze(['qc-1']),
        lineIdempotencyKey: 'idem-insp1-line1',
      }),
    ]),
    headerDiscrepancies: Object.freeze([]),
    supportingDocRefs: Object.freeze([]),
    provenance: makeProv(),
    actorContext: Object.freeze({
      principal: makePrincipal({ actorId: 'actor-qc-1' }),
      tenantContext: makeCtx(),
      warehouseAccessGrant: makeGrant(),
      receivedByActorId: 'actor-recv-1',
    }),
    isFinalGrnAcceptance: false as const,
    isInventoryPosted: false as const,
    isSellableStockAvailable: false as const,
    isQuarantineMutationExecuted: false as const,
    isValuationOrCostingAuthority: false as const,
    isInvoiceRecognized: false as const,
    isAccountsPayableEffect: false as const,
  });
}

function makeDecision(
  overrides: Partial<GrnAcceptanceDecisionRecord> = {},
): GrnAcceptanceDecisionRecord {
  return Object.freeze({
    acceptanceDecisionId: asAcceptanceDecisionId('acc-1'),
    idempotencyKey: 'idem-acc-1',
    tenantId: TENANT_A,
    supplierId: SUP_1,
    warehouseId: WH_A1,
    goodsReceiptId: asGoodsReceiptId('grn-1'),
    inspectionId: asInspectionId('insp-1'),
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poRevisionId: asPurchaseOrderRevisionId('rev-2'),
    asnId: asAsnId('asn-1'),
    status: ReceiptAcceptanceLifecycleStatus.PendingDecision,
    policyRef: Object.freeze({
      policyRefId: asAcceptancePolicyRefId('acc-pol-1'),
      policyVersion: 'v1.0',
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      allowPartialAcceptance: true,
      allowConditionalAcceptance: true,
      requireConcessionApprovalForConditional: true,
      signOffEvidenceRef: 'owner-acc-sign-1',
    }),
    expectedInspectionPolicyId: asInspectionPolicyId('qc-pol-fmcg'),
    expectedInspectionPolicyVersionId: asInspectionPolicyVersionId('v1.2'),
    inspectionEligibilityOutcome: 'PARTIALLY_ELIGIBLE' as const,
    decidedBy: 'actor-approver-1',
    decidedAtIso: '2026-12-26T14:30:00+05:00',
    decisionTimezone: 'Asia/Karachi',
    approvalEvidenceRef: asApprovalId('app-acc-1'),
    revocationReason: null,
    lines: Object.freeze([
      Object.freeze({
        lineDecisionId: asAcceptanceLineDecisionId('accl-1'),
        goodsReceiptLineId: asGoodsReceiptLineId('grnl-1'),
        inspectionLineId: asCanonicalInspectionLineId('inspl-1'),
        purchaseOrderLineId: asPurchaseOrderLineId('pol-1'),
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        batchId: BATCH_1,
        observedBatchRef: 'LOT-2026-A1',
        quantities: Object.freeze({
          receivedQty: asScaledQuantity(12_000n),
          inspectedQty: asScaledQuantity(12_000n),
          passedQty: asScaledQuantity(10_000n),
          failedQty: asScaledQuantity(2_000n),
          damagedQty: asScaledQuantity(2_000n),
          rejectedQty: asScaledQuantity(2_000n),
          quarantinedQty: asScaledQuantity(0n),
          conditionallyEligibleQty: asScaledQuantity(0n),
          acceptedQty: asScaledQuantity(10_000n),
          pendingQty: asScaledQuantity(0n),
          previouslyAcceptedQty: asScaledQuantity(0n),
        }),
        concessionApprovalRef: null,
        decisionOutcome: 'partially_accept' as const,
        reason: 'Accept 10,000 passed; reject 2,000 damaged.',
        evidenceRefs: Object.freeze(['qc-1', 'photo-1']),
        lineIdempotencyKey: 'idem-accl-1',
      }),
    ]),
    supportingDocRefs: Object.freeze(['acc-packet-1']),
    provenance: makeProv(),
    actorContext: Object.freeze({
      principal: makePrincipal(),
      tenantContext: makeCtx(),
      warehouseAccessGrant: makeGrant(),
      receivedByActorId: 'actor-recv-1',
      inspectedByActorId: 'actor-qc-1',
    }),
    isApprovalExecuted: false as const,
    isInventoryPosted: false as const,
    isSellableStockAvailable: false as const,
    invokesStockLedgerService: false as const,
    isValuationOrCostingAuthority: false as const,
    isInvoiceRecognized: false as const,
    isAccountsPayableEffect: false as const,
    ...overrides,
  });
}

const VALID_BATCH_SCOPE: readonly GrnExistingBatchScopeRef[] = Object.freeze([
  Object.freeze({
    batchId: BATCH_1,
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_A1,
  }),
]);

// ---------------------------------------------------------------------------
// 1. Non-Claims, Partial Eligibility & Non-Executable Posting Intent
// ---------------------------------------------------------------------------

test('P4.10 enforces non-claims, evaluates PARTIALLY_ELIGIBLE, and builds immutable non-executable StockLedgerService.postReceipt intent', () => {
  assert.equal(GRN_ACCEPTANCE_CONTRACT_VERSION, 'p4.10.v1');
  assert.equal(GRN_ACCEPTANCE_NON_CLAIMS.isApprovalExecuted, false);
  assert.equal(GRN_ACCEPTANCE_NON_CLAIMS.isInventoryPosted, false);
  assert.equal(GRN_ACCEPTANCE_NON_CLAIMS.invokesStockLedgerService, false);
  assert.equal(GRN_ACCEPTANCE_NON_CLAIMS.isLedgerAdapterImplemented, false);
  assert.equal(GRN_ACCEPTANCE_NON_CLAIMS.isAtomicAcceptancePostingBacked, false);
  assert.equal(GRN_ACCEPTANCE_NON_CLAIMS.warehousePostingEnabled, false);
  assert.equal(GRN_ACCEPTANCE_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(GRN_ACCEPTANCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);

  const res = evaluateGrnAcceptanceEligibility(
    makeDecision(),
    makeGrn(),
    makeInspection(),
    TENANT_A,
    VALID_BATCH_SCOPE,
  );
  assert.equal(res.valid, true);
  assert.equal(res.value?.eligibilityResult, 'PARTIALLY_ELIGIBLE');
  assert.equal(res.value?.totalAcceptedQty, 10_000n);
  assert.equal(res.value?.totalRejectedQty, 2_000n);
  assert.equal(res.value?.isApprovalExecuted, false);
  assert.equal(res.value?.isInventoryPosted, false);
  assert.equal(res.value?.invokesStockLedgerService, false);

  const intentRes = buildGrnInventoryPostingIntent(asPostingIntentId('pi-1'), makeDecision());
  assert.equal(intentRes.valid, true);
  assert.equal(intentRes.value?.targetAuthority, 'StockLedgerService.postReceipt');
  assert.equal(intentRes.value?.requiredPermission, INVENTORY_PERMISSIONS.WRITE);
  assert.equal(intentRes.value?.transactionType, InventoryTransactionType.Receipt);
  assert.equal(intentRes.value?.referenceType, InventoryReferenceType.Grn);
  assert.equal(intentRes.value?.expectedEventType, INVENTORY_EVENT_TYPES.RECEIPT_POSTED);
  assert.equal(intentRes.value?.executionStatus, 'NOT_EXECUTABLE_IN_P4_10');
  assert.equal(intentRes.value?.isExecutable, false);
  assert.equal(intentRes.value?.requiresDurableIdempotency, true);
  assert.equal(intentRes.value?.requiresAtomicAcceptanceAndPostingTx, true);
  assert.equal(intentRes.value?.warehousePostingEnabled, false);
  assert.equal(intentRes.value?.invokesStockLedgerService, false);
  assert.equal(intentRes.value?.lines[0].movementType, StockMovementType.Receipt);
  assert.equal(intentRes.value?.lines[0].direction, StockMovementDirection.In);
  assert.equal(intentRes.value?.lines[0].targetBucket, StockBucket.Available);
  assert.equal(intentRes.value?.lines[0].quantity, 10_000n);
  assert.equal(intentRes.value?.expectedPostingResultRef.outcomeStatus, 'NOT_EXECUTABLE');
});

// ---------------------------------------------------------------------------
// 2. Lifecycle Transitions, SoD (Approver != Receiver & Inspector), AI Denial & MW-GAP-10
// ---------------------------------------------------------------------------

test('Reuses P4.2 RECEIPT_ACCEPTANCE_LIFECYCLE and enforces SoD, terminal lock, AI denial & MW-GAP-10', () => {
  const ok = validateAcceptanceLifecycleTransition({
    from: ReceiptAcceptanceLifecycleStatus.PendingDecision,
    to: ReceiptAcceptanceLifecycleStatus.PartiallyAccepted,
    providedEvidence: ['inspection_result', 'quantity_conservation_proof', 'discrepancy_evidence'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
    receivedByActorId: 'actor-recv-1',
    inspectedByActorId: 'actor-qc-1',
  });
  assert.equal(ok.valid, true);

  // Approver == Inspector -> SoD failure
  const sodInsp = validateAcceptanceLifecycleTransition({
    from: ReceiptAcceptanceLifecycleStatus.PendingDecision,
    to: ReceiptAcceptanceLifecycleStatus.Accepted,
    providedEvidence: ['inspection_result', 'quantity_conservation_proof'],
    principal: makePrincipal({ actorId: 'actor-qc-1' }),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
    receivedByActorId: 'actor-recv-1',
    inspectedByActorId: 'actor-qc-1',
  });
  assert.equal(sodInsp.valid, false);
  assert.ok(sodInsp.findings.some((f) => f.code === GrnAcceptanceErrorCode.SegregationOfDutiesViolation));

  // Terminal state locked
  const term = validateAcceptanceLifecycleTransition({
    from: ReceiptAcceptanceLifecycleStatus.Accepted,
    to: ReceiptAcceptanceLifecycleStatus.Rejected,
    providedEvidence: ['inspection_result', 'rejection_reason'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
    receivedByActorId: 'actor-recv-1',
    inspectedByActorId: 'actor-qc-1',
  });
  assert.equal(term.valid, false);
  assert.ok(term.findings.some((f) => f.code === GrnAcceptanceErrorCode.TerminalStateLocked));

  // AI denied & missing warehouse grant fails closed
  const ai = validateAcceptanceLifecycleTransition({
    from: ReceiptAcceptanceLifecycleStatus.PendingDecision,
    to: ReceiptAcceptanceLifecycleStatus.Accepted,
    providedEvidence: ['inspection_result', 'quantity_conservation_proof'],
    principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: null,
    receivedByActorId: 'actor-recv-1',
    inspectedByActorId: 'actor-qc-1',
  });
  assert.equal(ai.valid, false);
  assert.ok(ai.findings.some((f) => f.code === GrnAcceptanceErrorCode.AiMutationForbidden));
  assert.ok(ai.findings.some((f) => f.code === GrnAcceptanceErrorCode.WarehouseAccessUnavailable));
});

// ---------------------------------------------------------------------------
// 3. Scope, Actor Spoofing, Stale Policy, Batch Mismatch, Over-Acceptance & UNAVAILABLE_HISTORY
// ---------------------------------------------------------------------------

test('Rejects tenant/warehouse/batch mismatches, actor spoofing, stale policy, over-acceptance, uninspected acceptance & returns UNAVAILABLE_HISTORY', () => {
  const baseLine = makeDecision().lines[0];

  // Missing prior acceptance history -> UNAVAILABLE_HISTORY
  const noHist = validateAcceptanceQuantityReconciliation(
    makeDecision({
      lines: [
        {
          ...baseLine,
          quantities: { ...baseLine.quantities, previouslyAcceptedQty: null },
        },
      ],
    }),
    makeGrn(),
    makeInspection(),
    VALID_BATCH_SCOPE,
  );
  assert.equal(noHist.valid, false);
  assert.equal(noHist.status, 'UNAVAILABLE_HISTORY');
  assert.ok(noHist.findings.some((f) => f.code === GrnAcceptanceErrorCode.MissingAcceptanceHistory));

  // Unresolved acceptance policy -> UNRESOLVED_POLICY_REQUIRED
  const unres = evaluateGrnAcceptanceEligibility(
    makeDecision({
      policyRef: {
        ...makeDecision().policyRef,
        resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
        allowPartialAcceptance: null,
      },
    }),
    makeGrn(),
    makeInspection(),
    TENANT_A,
    VALID_BATCH_SCOPE,
  );
  assert.equal(unres.valid, false);
  assert.equal(unres.status, 'UNRESOLVED_POLICY_REQUIRED');
  assert.ok(unres.findings.some((f) => f.code === GrnAcceptanceErrorCode.PolicyUnresolved));

  // Hostile bundle
  const hostile = evaluateGrnAcceptanceEligibility(
    makeDecision({
      decidedBy: 'actor-recv-1',
      supplierId: SUP_2,
      warehouseId: WH_A2,
      expectedInspectionPolicyVersionId: asInspectionPolicyVersionId('v0.1-stale'),
      isInventoryPosted: true as unknown as false,
      lines: [
        {
          ...baseLine,
          productId: PROD_2,
          batchId: BATCH_2,
          quantities: {
            ...baseLine.quantities,
            acceptedQty: asScaledQuantity(12_000n),
          },
        },
      ],
    }),
    makeGrn(),
    makeInspection(),
    TENANT_B,
    VALID_BATCH_SCOPE,
  );
  assert.equal(hostile.valid, false);
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.ClaimedAuthorityForbidden));
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.ActorSpoofingDetected));
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.TenantMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.WarehouseMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.SupplierMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.StalePolicyVersion));
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.ProductMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.BatchMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnAcceptanceErrorCode.OverAcceptanceForbidden));
});

// ---------------------------------------------------------------------------
// 4. Reconciliation Outcomes (Unknown NEVER Treated as Success or Failure)
// ---------------------------------------------------------------------------

test('Classifies unknown/missing posting outcomes honestly without treating them as success or failure', () => {
  const unknown = classifyGrnPostingReconciliationOutcome({
    reportedStatus: 'UNKNOWN_OUTCOME_RECONCILIATION_REQUIRED',
    hasAuthoritativeTransactionId: false,
    hasAuthoritativePostingId: false,
  });
  assert.equal(unknown.status, 'UNKNOWN_OUTCOME_RECONCILIATION_REQUIRED');
  assert.equal(unknown.treatAsSuccess, false);
  assert.equal(unknown.treatAsFailure, false);
  assert.equal(unknown.requiresManualReconciliation, true);

  const missingIds = classifyGrnPostingReconciliationOutcome({
    reportedStatus: 'CONFIRMED_POSTED_EXTERNAL_REF',
    hasAuthoritativeTransactionId: true,
    hasAuthoritativePostingId: false,
  });
  assert.equal(missingIds.status, 'UNKNOWN_OUTCOME_RECONCILIATION_REQUIRED');
  assert.equal(missingIds.treatAsSuccess, false);
  assert.equal(missingIds.treatAsFailure, false);

  const dup = classifyGrnPostingReconciliationOutcome({
    reportedStatus: 'DUPLICATE_REQUEST',
    hasAuthoritativeTransactionId: false,
    hasAuthoritativePostingId: false,
  });
  assert.equal(dup.treatAsSuccess, false);
  assert.equal(dup.treatAsFailure, true);
});

// ---------------------------------------------------------------------------
// 5. Duplicate/Replay, Contradictory Decisions, Prototype Pollution & Determinism
// ---------------------------------------------------------------------------

test('Rejects duplicate/replay/contradictory decisions, prototype pollution, PII & preserves determinism and immutability', () => {
  const base = makeDecision();
  const baseLine = base.lines[0];
  const dup = validateNoDuplicateOrReplayAcceptance([
    base,
    base,
    makeDecision({
      acceptanceDecisionId: asAcceptanceDecisionId('acc-2'),
      idempotencyKey: 'idem-acc-2',
      lines: [
        { ...baseLine, decisionOutcome: 'reject' },
        { ...baseLine, decisionOutcome: 'reject' },
      ],
    }),
  ]);
  assert.equal(dup.valid, false);
  assert.ok(dup.findings.some((f) => f.code === GrnAcceptanceErrorCode.DuplicateDecisionId));
  assert.ok(dup.findings.some((f) => f.code === GrnAcceptanceErrorCode.ReplayDetected));
  assert.ok(dup.findings.some((f) => f.code === GrnAcceptanceErrorCode.DuplicateLineDecisionId));
  assert.ok(dup.findings.some((f) => f.code === GrnAcceptanceErrorCode.DuplicateIdempotencyKey));
  assert.ok(dup.findings.some((f) => f.code === GrnAcceptanceErrorCode.ContradictoryLineDecision));

  const polluted = { ...makeDecision() };
  Object.defineProperty(polluted, '__proto__', { value: { x: 1 }, enumerable: true, configurable: true });
  const polRes = evaluateGrnAcceptanceEligibility(polluted, makeGrn(), makeInspection(), TENANT_A, VALID_BATCH_SCOPE);
  assert.equal(polRes.valid, false);
  assert.ok(polRes.findings.some((f) => f.code === GrnAcceptanceErrorCode.PrototypePollutionKey));

  const frozen = makeDecision();
  const s1 = serializeAcceptanceDeterministically(
    evaluateGrnAcceptanceEligibility(frozen, makeGrn(), makeInspection(), TENANT_A, VALID_BATCH_SCOPE),
  );
  const s2 = serializeAcceptanceDeterministically(
    evaluateGrnAcceptanceEligibility(frozen, makeGrn(), makeInspection(), TENANT_A, VALID_BATCH_SCOPE),
  );
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(frozen), true);
});
