/**
 * DISTROVA — P4.9 Adversarial Test Suite
 * Pure Goods Inspection, Quality Gates & Discrepancy Resolution Evidence
 * Contracts (`p4.9.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove persistent audit, authorization enforcement, database
 * concurrency safety, regulatory compliance, final GRN acceptance, or
 * inventory posting.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { ExpiryBoundaryPolicy, type BatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import { CostEvidenceAvailabilityState } from '../src/shared/costEvidenceContracts.ts';
import {
  GRN_INSPECTION_CONTRACT_VERSION,
  GRN_INSPECTION_NON_CLAIMS,
  GoodsInspectionLifecycleStatus,
  GrnInspectionErrorCode,
  asCanonicalInspectionLineId,
  asClaimEvidenceRefId,
  asDiscrepancyResolutionId,
  asInspectionCriterionId,
  asInspectionPolicyId,
  asInspectionPolicyVersionId,
  asInspectionRevisionId,
  asInspectionSessionId,
  type GoodsInspectionRecord,
} from '../src/shared/goodsInspectionQualityContracts.ts';
import {
  evaluateGoodsInspectionQualityGate,
  serializeInspectionDeterministically,
  validateInspectionDiscrepanciesAndClaims,
  validateInspectionLifecycleTransition,
  validateInspectionQuantityDisposition,
  validateNoDuplicateOrReplayInspections,
} from '../src/shared/goodsInspectionQualityValidators.ts';
import {
  GrnReceivingLifecycleStatus,
  asReceiptDiscrepancyId,
  asReceivingSessionId,
  type GoodsReceiptReceivingRecord,
  type GrnExistingBatchScopeRef,
} from '../src/shared/goodsReceiptReceivingContracts.ts';
import {
  PROCUREMENT_PERMISSIONS,
  PurchaseOrderLifecycleStatus,
  asApprovalId,
  asAsnId,
  asCreditNoteId,
  asDiscrepancyId,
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

const CRIT_SEAL = asInspectionCriterionId('crit-seal-01');
const CRIT_BATCH = asInspectionCriterionId('crit-batch-01');
const CRIT_TEMP = asInspectionCriterionId('crit-temp-01');

function makeProv(): SuppliedEvidenceProvenance {
  return Object.freeze({
    sourceSystem: 'qc_inspection_snapshot',
    sourceRefId: 'qc-snap-001',
    suppliedAt: '2026-12-26T11:00:00Z',
    suppliedBy: 'actor-qc-1',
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
    principalId: 'actor-qc-1',
    allowedWarehouseIds: Object.freeze(whIds),
    source: 'auth_token_claim',
  }) as unknown as WarehouseAccessGrant;
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return Object.freeze({
    actorId: 'actor-qc-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: Object.freeze(['qc_inspector']),
    permissions: Object.freeze([
      PROCUREMENT_PERMISSIONS.GRN_INSPECT,
      PROCUREMENT_PERMISSIONS.GRN_OVERRIDE,
    ]),
    ...overrides,
  });
}

function makeGrn(overrides: Partial<GoodsReceiptReceivingRecord> = {}): GoodsReceiptReceivingRecord {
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
        discrepancies: Object.freeze([
          Object.freeze({
            discrepancyId: asReceiptDiscrepancyId('rdisc-1'),
            goodsReceiptLineId: asGoodsReceiptLineId('grnl-1'),
            source: 'physical_receiving' as const,
            discrepancyType: 'SHORT_SHIPMENT' as const,
            quantity: asScaledQuantity(0n),
            notes: 'Baseline receiving check.',
            evidenceRefs: Object.freeze([]),
            status: 'resolved' as const,
            resolutionRef: 'res-0',
            decidesQualityAcceptance: false as const,
            decidesSupplierCredit: false as const,
          }),
        ]),
        supportingDocRefs: Object.freeze(['dock-tally-01']),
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
    supportingDocRefs: Object.freeze(['dc-scan-7781']),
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
    ...overrides,
  });
}

function makeInspection(overrides: Partial<GoodsInspectionRecord> = {}): GoodsInspectionRecord {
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
    status: GoodsInspectionLifecycleStatus.InProgress,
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
      samplingProcedureRef: 'SOP-SAMPLING-OWNER-1',
      acceptableDefectNote: 'Caller-supplied owner policy v1.2',
      criteria: Object.freeze([
        Object.freeze({
          criterionId: CRIT_SEAL,
          category: 'packaging_and_seal' as const,
          label: 'Outer cartons sealed and intact',
          mandatory: true,
          allowsConditionalPass: true,
          requiresObservedFact: true,
          policyThresholdNote: 'No broken tamper seals',
        }),
        Object.freeze({
          criterionId: CRIT_BATCH,
          category: 'batch_lot_consistency' as const,
          label: 'Observed lot matches receiving record',
          mandatory: true,
          allowsConditionalPass: false,
          requiresObservedFact: true,
          policyThresholdNote: null,
        }),
        Object.freeze({
          criterionId: CRIT_TEMP,
          category: 'temperature_handling' as const,
          label: 'Transport handling temperature',
          mandatory: false,
          allowsConditionalPass: true,
          requiresObservedFact: false,
          policyThresholdNote: null,
        }),
      ]),
      signOffEvidenceRef: 'owner-qc-signoff-1',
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
        samplingCoverageNote: 'Sampled per SOP-SAMPLING-OWNER-1',
        quantities: Object.freeze({
          physicallyReceivedQty: asScaledQuantity(12_000n),
          inspectedQty: asScaledQuantity(12_000n),
          passedQty: asScaledQuantity(12_000n),
          failedQty: asScaledQuantity(0n),
          conditionallyPassedQty: asScaledQuantity(0n),
          damagedQty: asScaledQuantity(0n),
          rejectedQty: asScaledQuantity(0n),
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
          derivedRemainingShelfLifeDays: null,
          isUnidentifiedBatch: false,
          isBatchFefoAuthority: false as const,
          isVerifiedInventoryBatch: false as const,
        }),
        observations: Object.freeze([
          Object.freeze({
            observationId: 'obs-1',
            criterionId: CRIT_SEAL,
            category: 'packaging_and_seal' as const,
            origin: 'observed_fact' as const,
            derivedFromSupplierSubmission: false,
            outcome: 'pass' as const,
            observedValue: 'All seals intact',
            evidenceRefs: Object.freeze(['photo-seal-01']),
            notes: null,
            completenessState: CostEvidenceAvailabilityState.Present,
            isRegulatoryStandardCertified: false as const,
          }),
          Object.freeze({
            observationId: 'obs-2',
            criterionId: CRIT_BATCH,
            category: 'batch_lot_consistency' as const,
            origin: 'observed_fact' as const,
            derivedFromSupplierSubmission: false,
            outcome: 'pass' as const,
            observedValue: 'LOT-2026-A1 matched',
            evidenceRefs: Object.freeze(['label-scan-01']),
            notes: null,
            completenessState: CostEvidenceAvailabilityState.Present,
            isRegulatoryStandardCertified: false as const,
          }),
        ]),
        discrepancies: Object.freeze([]),
        concessionApprovalRef: null,
        evidenceRefs: Object.freeze(['qc-sheet-01']),
        lineIdempotencyKey: 'idem-insp1-line1',
      }),
    ]),
    headerDiscrepancies: Object.freeze([]),
    supportingDocRefs: Object.freeze(['qc-session-log-1']),
    provenance: makeProv(),
    actorContext: Object.freeze({
      principal: makePrincipal(),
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
// 1. Non-Claims & Valid Full Eligibility Assessment
// ---------------------------------------------------------------------------

test('P4.9 enforces non-claims and produces ELIGIBLE_FOR_ACCEPTANCE_REVIEW with policy version and evidence lineage', () => {
  assert.equal(GRN_INSPECTION_CONTRACT_VERSION, 'p4.9.v1');
  assert.equal(GRN_INSPECTION_NON_CLAIMS.isFinalGrnAcceptance, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.isInventoryPosted, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.isSellableStockAvailable, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.isQuarantineMutationExecuted, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.isValuationOrCostingAuthority, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.isInvoiceRecognized, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.isAccountsPayableEffect, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.isRegulatoryComplianceCertified, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.invokesStockLedgerService, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(GRN_INSPECTION_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);

  const res = evaluateGoodsInspectionQualityGate(
    makeInspection(),
    makeGrn(),
    TENANT_A,
    VALID_BATCH_SCOPE,
  );
  assert.equal(res.valid, true);
  assert.equal(res.value?.eligibilityOutcome, 'ELIGIBLE_FOR_ACCEPTANCE_REVIEW');
  assert.equal(res.value?.policyId, asInspectionPolicyId('qc-pol-fmcg'));
  assert.equal(res.value?.policyVersionId, asInspectionPolicyVersionId('v1.2'));
  assert.equal(res.value?.inspectedBusinessDate, '2026-12-26');
  assert.equal(res.value?.totalPassedQty, 12_000n);
  assert.equal(res.value?.lineResults[0].derivedRemainingShelfLifeDays, 157);
  assert.ok(res.value?.evidenceRefsUsed.includes('photo-seal-01'));
  assert.ok(res.value?.evidenceRefsUsed.includes('qc-sheet-01'));
  assert.equal(res.value?.isFinalGrnAcceptance, false);
  assert.equal(res.value?.isInventoryPosted, false);
  assert.equal(res.value?.isAccountsPayableEffect, false);
});

// ---------------------------------------------------------------------------
// 2. Partial, Rejected, Blocked Pending Evidence & Unresolved Policy Outcomes
// ---------------------------------------------------------------------------

test('Produces PARTIALLY_ELIGIBLE, REJECTED_UNDER_SUPPLIED_POLICY, BLOCKED_PENDING_EVIDENCE, and UNRESOLVED_POLICY_REQUIRED without auto-passing', () => {
  const base = makeInspection();
  const baseLine = base.lines[0];

  // PARTIALLY_ELIGIBLE: 10,000 passed, 2,000 failed/quarantined
  const partial = evaluateGoodsInspectionQualityGate(
    makeInspection({
      lines: [
        {
          ...baseLine,
          quantities: {
            ...baseLine.quantities,
            passedQty: asScaledQuantity(10_000n),
            failedQty: asScaledQuantity(2_000n),
            quarantinedQty: asScaledQuantity(2_000n),
            damagedQty: asScaledQuantity(2_000n),
          },
        },
      ],
    }),
    makeGrn(),
    TENANT_A,
    VALID_BATCH_SCOPE,
  );
  assert.equal(partial.valid, true);
  assert.equal(partial.value?.eligibilityOutcome, 'PARTIALLY_ELIGIBLE');
  assert.equal(partial.value?.totalQuarantinedQty, 2_000n);

  // REJECTED_UNDER_SUPPLIED_POLICY: expired batch under on_or_after
  const expired = evaluateGoodsInspectionQualityGate(
    makeInspection({
      lines: [
        {
          ...baseLine,
          batchExpiry: {
            ...baseLine.batchExpiry,
            observedExpiryDate: '2026-12-26',
          },
        },
      ],
    }),
    makeGrn(),
    TENANT_A,
    VALID_BATCH_SCOPE,
  );
  assert.equal(expired.valid, true);
  assert.equal(expired.value?.eligibilityOutcome, 'REJECTED_UNDER_SUPPLIED_POLICY');
  assert.ok(expired.findings.some((f) => f.code === GrnInspectionErrorCode.ExpiredBatchDetected));

  // BLOCKED_PENDING_EVIDENCE: missing mandatory criterion (never auto-passes)
  const missingCrit = evaluateGoodsInspectionQualityGate(
    makeInspection({
      lines: [{ ...baseLine, observations: [baseLine.observations[0]] }],
    }),
    makeGrn(),
    TENANT_A,
    VALID_BATCH_SCOPE,
  );
  assert.equal(missingCrit.valid, true);
  assert.equal(missingCrit.value?.eligibilityOutcome, 'BLOCKED_PENDING_EVIDENCE');
  assert.ok(missingCrit.findings.some((f) => f.code === GrnInspectionErrorCode.MissingMandatoryCriterion));

  // UNRESOLVED_POLICY_REQUIRED: missing shelf-life threshold & unresolved state
  const unresPolicy = evaluateGoodsInspectionQualityGate(
    makeInspection({
      policy: {
        ...base.policy,
        resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
        minRemainingShelfLifeDays: null,
        expiryBoundaryPolicy: null,
      },
    }),
    makeGrn(),
    TENANT_A,
    VALID_BATCH_SCOPE,
  );
  assert.equal(unresPolicy.valid, true);
  assert.equal(unresPolicy.value?.eligibilityOutcome, 'UNRESOLVED_POLICY_REQUIRED');
  assert.ok(unresPolicy.findings.some((f) => f.code === GrnInspectionErrorCode.PolicyUnresolved));
  assert.ok(unresPolicy.findings.some((f) => f.code === GrnInspectionErrorCode.ShelfLifePolicyUnresolved));
});

// ---------------------------------------------------------------------------
// 3. Lifecycle Transitions, Terminal Lock, SoD, AI Denial & MW-GAP-10
// ---------------------------------------------------------------------------

test('Rejects invalid inspection transitions, terminal exits, self-transitions, SoD bypass, AI actors, and missing warehouse grants', () => {
  const ok = validateInspectionLifecycleTransition({
    from: GoodsInspectionLifecycleStatus.Pending,
    to: GoodsInspectionLifecycleStatus.InProgress,
    providedEvidence: ['goods_receipt_ref', 'inspection_session_ref'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(ok.valid, true);

  const skipped = validateInspectionLifecycleTransition({
    from: GoodsInspectionLifecycleStatus.Pending,
    to: GoodsInspectionLifecycleStatus.Passed,
    providedEvidence: ['criteria_evaluations', 'quantity_conservation_proof'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(skipped.valid, false);
  assert.ok(skipped.findings.some((f) => f.code === GrnInspectionErrorCode.IllegalLifecycleTransition));

  const terminal = validateInspectionLifecycleTransition({
    from: GoodsInspectionLifecycleStatus.Passed,
    to: GoodsInspectionLifecycleStatus.Disputed,
    providedEvidence: ['dispute_reason', 'discrepancy_evidence'],
    principal: makePrincipal(),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
  });
  assert.equal(terminal.valid, false);
  assert.ok(terminal.findings.some((f) => f.code === GrnInspectionErrorCode.TerminalStateLocked));

  const sodFail = validateInspectionLifecycleTransition({
    from: GoodsInspectionLifecycleStatus.InProgress,
    to: GoodsInspectionLifecycleStatus.ConditionallyPassed,
    providedEvidence: ['criteria_evaluations', 'concession_approval_ref', 'concession_reason'],
    principal: makePrincipal({ actorId: 'actor-recv-1' }),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: makeGrant(),
    receivedByActorId: 'actor-recv-1',
  });
  assert.equal(sodFail.valid, false);
  assert.ok(sodFail.findings.some((f) => f.code === GrnInspectionErrorCode.SegregationOfDutiesViolation));

  const ai = validateInspectionLifecycleTransition({
    from: GoodsInspectionLifecycleStatus.InProgress,
    to: GoodsInspectionLifecycleStatus.Failed,
    providedEvidence: ['criteria_evaluations', 'discrepancy_evidence'],
    principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
    tenantContext: makeCtx(),
    targetTenantId: TENANT_A,
    targetWarehouseId: WH_A1,
    warehouseAccessGrant: null,
  });
  assert.equal(ai.valid, false);
  assert.ok(ai.findings.some((f) => f.code === GrnInspectionErrorCode.AiMutationForbidden));
  assert.ok(ai.findings.some((f) => f.code === GrnInspectionErrorCode.WarehouseAccessUnavailable));
});

// ---------------------------------------------------------------------------
// 4. Linkage, Actor Spoofing, Supplier Declaration Spoofing & Quantity Conservation
// ---------------------------------------------------------------------------

test('Rejects wrong receipt/product/batch/tenant/warehouse, actor spoofing, supplier-as-observed, contradictory criteria, conservation failures & returns UNAVAILABLE_HISTORY', () => {
  const baseLine = makeInspection().lines[0];

  // Missing acceptance history -> UNAVAILABLE_HISTORY (never assumes 0n)
  const noHist = validateInspectionQuantityDisposition(
    makeInspection({
      lines: [
        {
          ...baseLine,
          quantities: { ...baseLine.quantities, previouslyAcceptedQty: null },
        },
      ],
    }),
    makeGrn(),
  );
  assert.equal(noHist.valid, false);
  assert.equal(noHist.status, 'UNAVAILABLE_HISTORY');
  assert.ok(noHist.findings.some((f) => f.code === GrnInspectionErrorCode.MissingAcceptanceHistory));

  // Hostile bundle
  const hostile = evaluateGoodsInspectionQualityGate(
    makeInspection({
      inspectedBy: 'spoofed-actor-999',
      supplierId: SUP_2,
      warehouseId: WH_A2,
      goodsReceiptId: asGoodsReceiptId('grn-wrong'),
      isFinalGrnAcceptance: true as unknown as false,
      lines: [
        {
          ...baseLine,
          productId: PROD_2,
          quantities: {
            ...baseLine.quantities,
            physicallyReceivedQty: asScaledQuantity(11_000n),
            inspectedQty: asScaledQuantity(11_000n),
            passedQty: asScaledQuantity(11_000n),
            damagedQty: asScaledQuantity(500n),
            rejectedQty: asScaledQuantity(500n),
            quarantinedQty: asScaledQuantity(0n),
            pendingInspectionQty: asScaledQuantity(0n),
          },
          observations: [
            {
              ...baseLine.observations[0],
              origin: 'observed_fact',
              derivedFromSupplierSubmission: true,
              outcome: 'pass',
            },
            {
              ...baseLine.observations[0],
              observationId: 'obs-conflict',
              outcome: 'fail',
            },
          ],
        },
      ],
    }),
    makeGrn({ status: GrnReceivingLifecycleStatus.Draft }),
    TENANT_B,
    VALID_BATCH_SCOPE,
  );
  assert.equal(hostile.valid, false);
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.ClaimedAuthorityForbidden));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.ActorSpoofingDetected));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.TenantMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.WarehouseMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.SupplierMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.ReceiptMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.ReceiptStatusNotInspectable));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.ProductMismatch));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.ReceiptQuantityDrift));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.SegregatedQtyPromotedToPass));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.SupplierDeclarationMisrepresented));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.ContradictoryCriteriaOutcome));
  assert.ok(hostile.findings.some((f) => f.code === GrnInspectionErrorCode.BatchScopeMismatch));
});

// ---------------------------------------------------------------------------
// 5. Discrepancy/Claim Separation, Duplicates, Replay, Bad TS, PII, __proto__ & Determinism
// ---------------------------------------------------------------------------

test('Enforces discrepancy/claim separation, rejects duplicate/replay/revisions, bad timestamps, PII, __proto__ pollution & ensures determinism', () => {
  const badDisc = validateInspectionDiscrepanciesAndClaims([
    {
      discrepancyId: asDiscrepancyId('disc-1'),
      inspectionLineId: asCanonicalInspectionLineId('inspl-1'),
      discrepancyType: 'CONTAMINATION_OR_QUALITY_FAILURE',
      quantity: asScaledQuantity(100n),
      physicalDisposition: 'quarantine_hold',
      status: 'escalated',
      notes: 'Observed seal breach and residue.',
      evidenceRefs: ['photo-9'],
      resolution: {
        resolutionId: asDiscrepancyResolutionId('dres-1'),
        resolutionSummary: '',
        correctiveEvidenceRefs: [],
        resolvedBy: 'actor-qc-1',
        resolvedAtIso: 'bad-timestamp',
        approvalRef: null,
      },
      commercialClaimRef: {
        claimEvidenceId: asClaimEvidenceRefId('clm-1'),
        supplierReturnRef: null,
        creditNoteRef: asCreditNoteId('cn-1'),
        claimStatus: 'draft_evidence_only',
        evidenceRefs: ['claim-doc-1'],
        decidesCreditNote: true as unknown as false,
        decidesSupplierPayment: false,
        isAccountsPayableEffect: true as unknown as false,
      },
      decidesFinalGrnAcceptance: true as unknown as false,
      decidesCreditNote: false,
      decidesSupplierPayment: false,
    },
  ]);
  assert.equal(badDisc.valid, false);
  assert.ok(badDisc.findings.some((f) => f.code === GrnInspectionErrorCode.ClaimedAuthorityForbidden));
  assert.ok(badDisc.findings.some((f) => f.code === GrnInspectionErrorCode.InvalidClaimEvidenceRecord));
  assert.ok(badDisc.findings.some((f) => f.code === GrnInspectionErrorCode.InvalidTimestampOrTimezone));
  assert.ok(badDisc.findings.some((f) => f.code === GrnInspectionErrorCode.InvalidDiscrepancyRecord));

  const base = makeInspection();
  const baseLine = base.lines[0];
  const dupRes = validateNoDuplicateOrReplayInspections([
    base,
    base,
    makeInspection({
      inspectionId: asInspectionId('insp-2'),
      goodsReceiptId: asGoodsReceiptId('grn-different'),
      lines: [baseLine, { ...baseLine }],
      revisionRef: {
        revisionId: asInspectionRevisionId('irev-1'),
        kind: 'reinspection',
        previousInspectionId: asInspectionId('insp-1'),
        reason: '',
        revisedBy: 'actor-qc-1',
        revisedAtIso: '2026-12-26T14:00:00Z',
        approvalRef: asApprovalId('app-1'),
      },
    }),
  ]);
  assert.equal(dupRes.valid, false);
  assert.ok(dupRes.findings.some((f) => f.code === GrnInspectionErrorCode.DuplicateInspectionId));
  assert.ok(dupRes.findings.some((f) => f.code === GrnInspectionErrorCode.ReplayDetected));
  assert.ok(dupRes.findings.some((f) => f.code === GrnInspectionErrorCode.DuplicateLineId));
  assert.ok(dupRes.findings.some((f) => f.code === GrnInspectionErrorCode.DuplicateIdempotencyKey));
  assert.ok(dupRes.findings.some((f) => f.code === GrnInspectionErrorCode.UnauthorizedRevision));

  const badTs = evaluateGoodsInspectionQualityGate(
    makeInspection({ inspectedAtIso: '2026-12-26 12:00:00', inspectionTimezone: 'Invalid/Zone' }),
    makeGrn(),
    TENANT_A,
    VALID_BATCH_SCOPE,
  );
  assert.equal(badTs.valid, false);
  assert.ok(badTs.findings.some((f) => f.code === GrnInspectionErrorCode.InvalidTimestampOrTimezone));

  const withPii = { ...makeInspection(), cnic: '12345-1234567-1' } as unknown as GoodsInspectionRecord;
  const piiRes = evaluateGoodsInspectionQualityGate(withPii, makeGrn(), TENANT_A, VALID_BATCH_SCOPE);
  assert.equal(piiRes.valid, false);
  assert.ok(piiRes.findings.some((f) => f.code === GrnInspectionErrorCode.DisallowedPiiField));

  const polluted = { ...makeInspection() };
  Object.defineProperty(polluted, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true });
  const polRes = evaluateGoodsInspectionQualityGate(polluted, makeGrn(), TENANT_A, VALID_BATCH_SCOPE);
  assert.equal(polRes.valid, false);
  assert.ok(polRes.findings.some((f) => f.code === GrnInspectionErrorCode.PrototypePollutionKey));

  const frozen = makeInspection();
  const s1 = serializeInspectionDeterministically(
    evaluateGoodsInspectionQualityGate(frozen, makeGrn(), TENANT_A, VALID_BATCH_SCOPE),
  );
  const s2 = serializeInspectionDeterministically(
    evaluateGoodsInspectionQualityGate(frozen, makeGrn(), TENANT_A, VALID_BATCH_SCOPE),
  );
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(frozen), true);
});
