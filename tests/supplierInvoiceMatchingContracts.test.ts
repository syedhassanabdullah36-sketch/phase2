/**
 * DISTROVA — P4.11 Adversarial Test Suite
 * Pure Supplier Invoice Contracts & Three-Way Matching (`p4.11.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove invoice persistence, global duplicate uniqueness, tax
 * compliance, accounts payable, financial recognition, or payment authority.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { ExpiryBoundaryPolicy, type BatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  CostEvidenceAvailabilityState,
  type NeutralExactDecimalRate,
} from '../src/shared/costEvidenceContracts.ts';
import {
  GrnReceivingLifecycleStatus,
  asReceivingSessionId,
  type GoodsReceiptReceivingRecord,
} from '../src/shared/goodsReceiptReceivingContracts.ts';
import {
  asAcceptanceLineDecisionId,
  asAcceptancePolicyRefId,
  type GrnAcceptanceDecisionRecord,
} from '../src/shared/grnAcceptanceContracts.ts';
import {
  asInspectionPolicyId,
  asInspectionPolicyVersionId,
  asCanonicalInspectionLineId,
} from '../src/shared/goodsInspectionQualityContracts.ts';
import {
  RoundingMode,
  asPaisa,
  paisaFromInteger,
} from '../src/shared/money.ts';
import {
  PROCUREMENT_PERMISSIONS,
  PurchaseOrderLifecycleStatus,
  ReceiptAcceptanceLifecycleStatus,
  asAcceptanceDecisionId,
  asApprovalId,
  asAsnId,
  asCreditNoteId,
  asGoodsReceiptId,
  asGoodsReceiptLineId,
  asInspectionId,
  asPurchaseOrderId,
  asPurchaseOrderLineId,
  asPurchaseOrderRevisionId,
  asSupplierInvoiceId,
  type PurchaseOrderRecord,
  type SupplierInvoiceLineId,
} from '../src/shared/procurementContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { AsnEvidenceLifecycleStatus, asShipmentId } from '../src/shared/supplierDispatchAsnContracts.ts';
import type { SuppliedEvidenceProvenance } from '../src/shared/supplierIdentityContracts.ts';
import {
  INVOICE_MATCH_CONTRACT_VERSION,
  INVOICE_MATCH_NON_CLAIMS,
  InvoiceMatchErrorCode,
  asCreditNoteEvidenceId,
  asInvoiceMatchRunId,
  type InvoiceMatchPolicyRef,
  type SupplierInvoiceEvidenceRecord,
} from '../src/shared/supplierInvoiceMatchingContracts.ts';
import {
  evaluateThreeWayMatch,
  serializeInvoiceMatchDeterministically,
  validateInvoiceDuplicatesAndReuse,
} from '../src/shared/supplierInvoiceMatchingValidators.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const WH_A1 = asWarehouseId('WH-A1');
const PROD_1 = asProductId('prod-001');
const PROD_2 = asProductId('prod-002');
const SUP_1 = 'sup-001' as SupplierId;
const SUP_2 = 'sup-002' as SupplierId;
const UNIT_EA = asUnitId('unit-ea');
const UNIT_CTN = asUnitId('unit-ctn');
const BATCH_1 = 'batch-canonical-001' as BatchId;

function makeRate(canonicalDecimal: string): NeutralExactDecimalRate {
  const [integerDigits, fractionalDigits = ''] = canonicalDecimal.split('.');
  return Object.freeze({
    raw: canonicalDecimal,
    canonicalDecimal,
    integerDigits,
    fractionalDigits,
    fractionalDigitCount: fractionalDigits.length,
    isNegative: false,
    isExplicitZero: /^0+(\.0+)?$/.test(canonicalDecimal),
    precisionStatus: 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED' as const,
  });
}

function makeProv(): SuppliedEvidenceProvenance {
  return Object.freeze({
    sourceSystem: 'supplier_invoice_submission',
    sourceRefId: 'inv-snap-001',
    suppliedAt: '2026-12-27T08:00:00Z',
    suppliedBy: 'actor-ap-1',
    isSupplierSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  });
}

function makeCtx(tenantId = TENANT_A): TenantContext {
  return Object.freeze({ tenantId, isolationMode: 'strict_row_scoped', source: 'auth_token' });
}

function makeGrant(tenantId = TENANT_A): WarehouseAccessGrant {
  return Object.freeze({
    status: 'verified' as const,
    tenantId,
    principalId: 'actor-ap-1',
    allowedWarehouseIds: Object.freeze([WH_A1]),
    source: 'auth_token_claim',
  }) as unknown as WarehouseAccessGrant;
}

function makePrincipal(actorId = 'actor-ap-1'): AuthPrincipal {
  return Object.freeze({
    actorId,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: Object.freeze(['ap_clerk']),
    permissions: Object.freeze([PROCUREMENT_PERMISSIONS.INVOICE_MATCH]),
  });
}

function makePo(overrides: Partial<PurchaseOrderRecord> = {}): PurchaseOrderRecord {
  return Object.freeze({
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poNumber: 'PO-2026-0001',
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    supplierId: SUP_1,
    requisitionId: null,
    status: PurchaseOrderLifecycleStatus.Issued,
    currentRevisionNumber: 2,
    currentRevision: Object.freeze({
      revisionId: asPurchaseOrderRevisionId('rev-2'),
      purchaseOrderId: asPurchaseOrderId('po-1'),
      revisionNumber: 2,
      tenantId: TENANT_A,
      warehouseId: WH_A1,
      supplierId: SUP_1,
      supersededRevisionId: asPurchaseOrderRevisionId('rev-1'),
      changeReason: 'Approved revision 2',
      payloadHash: 'sha256:rev2',
      createdBy: 'actor-buyer-1',
      createdAt: '2026-12-23T08:00:00Z',
      lines: Object.freeze([
        Object.freeze({
          lineId: asPurchaseOrderLineId('pol-1'),
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          packagingSnapshot: null,
          orderedQty: asScaledQuantity(10_000n),
          approvedQty: asScaledQuantity(10_000n),
          freeGoodsQty: asScaledQuantity(0n),
          cancelledQty: asScaledQuantity(0n),
          shortClosedQty: asScaledQuantity(0n),
          currency: 'PKR',
          unitRate: makeRate('100.00'),
          lineTotalPaisa: paisaFromInteger(100_000n),
          moqConstraint: null,
          offerRef: null,
          taxLines: Object.freeze([]),
        }),
      ]),
      commercialTerms: Object.freeze({
        currency: 'PKR',
        discountRate: null,
        discountAmountPaisa: null,
        freightCharges: Object.freeze([]),
        taxLines: Object.freeze([]),
        creditTerms: null,
        freeGoodsSchemes: Object.freeze([]),
        availabilityState: CostEvidenceAvailabilityState.Present,
      }),
      isImmutableSnapshot: true as const,
    }),
    leadTimeCommitment: null,
    createdBy: 'actor-buyer-1',
    createdAt: '2026-12-23T08:00:00Z',
    approvalEvidence: Object.freeze([]),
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
    deliveryDocumentRef: 'DC-7781',
    amendmentRef: null,
    cancellationReason: null,
    disputeReason: null,
    lines: Object.freeze([]),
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
      principal: makePrincipal('actor-recv-1'),
      tenantContext: makeCtx(),
      warehouseAccessGrant: makeGrant(),
    }),
    isInspectionCompleted: false as const,
    isQualityAccepted: false as const,
    isInventoryPosted: false as const,
    isSellableStockAvailable: false as const,
  });
}

function makeAcceptance(): GrnAcceptanceDecisionRecord {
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
    status: ReceiptAcceptanceLifecycleStatus.Accepted,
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
    inspectionEligibilityOutcome: 'ELIGIBLE_FOR_ACCEPTANCE_REVIEW' as const,
    decidedBy: 'actor-approver-1',
    decidedAtIso: '2026-12-26T14:30:00+05:00',
    decisionTimezone: 'Asia/Karachi',
    approvalEvidenceRef: asApprovalId('app-1'),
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
        observedBatchRef: 'LOT-1',
        quantities: Object.freeze({
          receivedQty: asScaledQuantity(10_000n),
          inspectedQty: asScaledQuantity(10_000n),
          passedQty: asScaledQuantity(10_000n),
          failedQty: asScaledQuantity(0n),
          damagedQty: asScaledQuantity(0n),
          rejectedQty: asScaledQuantity(0n),
          quarantinedQty: asScaledQuantity(0n),
          conditionallyEligibleQty: asScaledQuantity(0n),
          acceptedQty: asScaledQuantity(10_000n),
          pendingQty: asScaledQuantity(0n),
          previouslyAcceptedQty: asScaledQuantity(0n),
        }),
        concessionApprovalRef: null,
        decisionOutcome: 'accept' as const,
        reason: 'Passed full inspection.',
        evidenceRefs: Object.freeze([]),
        lineIdempotencyKey: 'idem-accl-1',
      }),
    ]),
    supportingDocRefs: Object.freeze([]),
    provenance: makeProv(),
    actorContext: Object.freeze({
      principal: makePrincipal('actor-approver-1'),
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
  });
}

function makePolicy(overrides: Partial<InvoiceMatchPolicyRef> = {}): InvoiceMatchPolicyRef {
  return Object.freeze({
    resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
    tolerancePolicy: Object.freeze({
      policyId: 'tol-pol-1',
      tenantId: TENANT_A,
      qtyToleranceBaseUnits: asScaledQuantity(0n),
      priceTolerancePaisa: asPaisa(0n),
      allowOverReceiptWithoutOverride: false,
      approvedByRef: 'owner-tol-1',
    }),
    roundingMode: RoundingMode.HalfUp,
    expectedCurrency: 'PKR',
    requireAuthoritativeInvoiceHistory: true,
    signOffEvidenceRef: 'owner-match-sign-1',
    ...overrides,
  });
}

function makeInvoice(
  overrides: Partial<SupplierInvoiceEvidenceRecord> = {},
): SupplierInvoiceEvidenceRecord {
  // 10,000 scaled (= 10 units) * 100.00 PKR (= 10,000 paisa) = 100,000 paisa (= 1,000.00 PKR)
  return Object.freeze({
    invoiceId: asSupplierInvoiceId('inv-1'),
    idempotencyKey: 'idem-inv-1',
    tenantId: TENANT_A,
    supplierId: SUP_1,
    purchaseOrderId: asPurchaseOrderId('po-1'),
    poRevisionId: asPurchaseOrderRevisionId('rev-2'),
    poRevisionNumber: 2,
    goodsReceiptIds: Object.freeze([asGoodsReceiptId('grn-1')]),
    acceptanceDecisionIds: Object.freeze([asAcceptanceDecisionId('acc-1')]),
    rawInvoiceNumber: 'INV-2026-0001',
    fiscalYear: 'FY2026-27',
    invoiceDate: '2026-12-27',
    submittedBy: 'actor-ap-1',
    submittedAtIso: '2026-12-27T08:00:00Z',
    currency: 'PKR',
    declaredSubtotalPaisa: paisaFromInteger(100_000n),
    declaredDiscountPaisa: paisaFromInteger(0n),
    declaredFreightPaisa: paisaFromInteger(0n),
    declaredTaxPaisa: paisaFromInteger(0n),
    declaredGrandTotalPaisa: paisaFromInteger(100_000n),
    lines: Object.freeze([
      Object.freeze({
        invoiceLineId: 'invl-1' as SupplierInvoiceLineId,
        purchaseOrderLineId: asPurchaseOrderLineId('pol-1'),
        goodsReceiptLineIds: Object.freeze([asGoodsReceiptLineId('grnl-1')]),
        productId: PROD_1,
        supplierSku: 'SUP-SKU-01',
        baseUnitId: UNIT_EA,
        invoicedPaidQty: asScaledQuantity(10_000n),
        invoicedFreeGoodsQty: asScaledQuantity(0n),
        previouslyInvoicedPaidQty: asScaledQuantity(0n),
        previouslyInvoicedFreeGoodsQty: asScaledQuantity(0n),
        returnedForCreditQty: asScaledQuantity(0n),
        declaredUnitRate: makeRate('100.00'),
        offerRef: 'offer-1',
        lineSubtotalPaisa: paisaFromInteger(100_000n),
        declaredDiscountPaisa: paisaFromInteger(0n),
        discountSchemeRef: null,
        discountVerifiedByPo: true,
        freightCharges: Object.freeze([]),
        taxLines: Object.freeze([]),
        declaredLineTotalPaisa: paisaFromInteger(100_000n),
        isDisputedLine: false,
        evidenceState: 'declared_unverified' as const,
        supportingDocRefs: Object.freeze(['inv-pdf-1']),
      }),
    ]),
    creditNoteDeclarations: Object.freeze([]),
    approvalRef: null,
    evidenceState: 'declared_unverified' as const,
    provenance: makeProv(),
    isSupplierDeclarationVerified: false as const,
    isInvoiceApproved: false as const,
    isFinancialRecognition: false as const,
    isAccountsPayablePosted: false as const,
    isSupplierPaymentAuthorized: false as const,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// 1. Non-Claims & Exact Three-Way MATCHED
// ---------------------------------------------------------------------------

test('P4.11 enforces non-claims and evaluates exact BigInt MATCHED three-way match', () => {
  assert.equal(INVOICE_MATCH_CONTRACT_VERSION, 'p4.11.v1');
  assert.equal(INVOICE_MATCH_NON_CLAIMS.isGloballyAuthoritativeDuplicateCheck, false);
  assert.equal(INVOICE_MATCH_NON_CLAIMS.isInvoiceApproved, false);
  assert.equal(INVOICE_MATCH_NON_CLAIMS.isFinancialRecognition, false);
  assert.equal(INVOICE_MATCH_NON_CLAIMS.isAccountsPayablePosted, false);
  assert.equal(INVOICE_MATCH_NON_CLAIMS.isSupplierPaymentAuthorized, false);
  assert.equal(INVOICE_MATCH_NON_CLAIMS.isTaxDeterminationOrAdvice, false);
  assert.equal(INVOICE_MATCH_NON_CLAIMS.isSupplierDeclarationVerified, false);
  assert.equal(INVOICE_MATCH_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(INVOICE_MATCH_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);

  const res = evaluateThreeWayMatch({
    matchRunId: asInvoiceMatchRunId('mr-1'),
    expectedTenantId: TENANT_A,
    invoice: makeInvoice(),
    po: makePo(),
    grn: makeGrn(),
    acceptance: makeAcceptance(),
    policy: makePolicy(),
  });
  assert.equal(res.valid, true);
  assert.equal(res.value?.outcome, 'MATCHED');
  assert.ok(res.value?.classifications.includes('EXACT_MATCH'));
  assert.equal(res.value?.totalInvoicedPaidQty, 10_000n);
  assert.equal(res.value?.totalDeclaredGrandTotalPaisa, 100_000n);
  assert.equal(res.value?.duplicateCheckScope, 'LOCAL_CALLER_SUPPLIED_ONLY');
  assert.equal(res.value?.isGloballyAuthoritativeDuplicateCheck, false);
  assert.equal(res.value?.isInvoiceApproved, false);
  assert.equal(res.value?.isAccountsPayablePosted, false);
  assert.ok(res.findings.some((f) => f.code === InvoiceMatchErrorCode.DuplicateCheckLocalOnly));
});

// ---------------------------------------------------------------------------
// 2. Partial, Variance, Disputed, Missing Evidence & Unresolved Policy / History
// ---------------------------------------------------------------------------

test('Classifies PARTIALLY_MATCHED, MATCHED_WITH_DISCLOSED_VARIANCE, DISPUTED, BLOCKED_MISSING_EVIDENCE & UNRESOLVED_POLICY_REQUIRED', () => {
  const baseLine = makeInvoice().lines[0];

  // PARTIALLY_MATCHED (underbilling 6,000 of 10,000)
  const partial = evaluateThreeWayMatch({
    matchRunId: asInvoiceMatchRunId('mr-p'),
    expectedTenantId: TENANT_A,
    invoice: makeInvoice({
      declaredSubtotalPaisa: paisaFromInteger(60_000n),
      declaredGrandTotalPaisa: paisaFromInteger(60_000n),
      lines: [
        {
          ...baseLine,
          invoicedPaidQty: asScaledQuantity(6_000n),
          lineSubtotalPaisa: paisaFromInteger(60_000n),
          declaredLineTotalPaisa: paisaFromInteger(60_000n),
        },
      ],
    }),
    po: makePo(),
    grn: makeGrn(),
    acceptance: makeAcceptance(),
    policy: makePolicy(),
  });
  assert.equal(partial.value?.outcome, 'PARTIALLY_MATCHED');
  assert.ok(partial.value?.classifications.includes('QUANTITY_UNDERBILLING'));

  // MATCHED_WITH_DISCLOSED_VARIANCE (price variance + unverified discount)
  const variance = evaluateThreeWayMatch({
    matchRunId: asInvoiceMatchRunId('mr-v'),
    expectedTenantId: TENANT_A,
    invoice: makeInvoice({
      declaredSubtotalPaisa: paisaFromInteger(105_000n),
      declaredDiscountPaisa: paisaFromInteger(5_000n),
      declaredGrandTotalPaisa: paisaFromInteger(100_000n),
      lines: [
        {
          ...baseLine,
          declaredUnitRate: makeRate('105.00'),
          lineSubtotalPaisa: paisaFromInteger(105_000n),
          declaredDiscountPaisa: paisaFromInteger(5_000n),
          discountVerifiedByPo: false,
          declaredLineTotalPaisa: paisaFromInteger(100_000n),
        },
      ],
    }),
    po: makePo(),
    grn: makeGrn(),
    acceptance: makeAcceptance(),
    policy: makePolicy(),
  });
  assert.equal(variance.value?.outcome, 'MATCHED_WITH_DISCLOSED_VARIANCE');
  assert.ok(variance.value?.classifications.includes('PRICE_VARIANCE'));
  assert.ok(variance.value?.classifications.includes('UNVERIFIED_DISCOUNT_FREE_GOODS_SCHEME'));

  // DISPUTED (overbilling against accepted qty via prior invoice history)
  const overbill = evaluateThreeWayMatch({
    matchRunId: asInvoiceMatchRunId('mr-d'),
    expectedTenantId: TENANT_A,
    invoice: makeInvoice({
      lines: [
        {
          ...baseLine,
          previouslyInvoicedPaidQty: asScaledQuantity(4_000n),
          invoicedPaidQty: asScaledQuantity(8_000n),
          lineSubtotalPaisa: paisaFromInteger(80_000n),
          declaredLineTotalPaisa: paisaFromInteger(80_000n),
        },
      ],
      declaredSubtotalPaisa: paisaFromInteger(80_000n),
      declaredGrandTotalPaisa: paisaFromInteger(80_000n),
    }),
    po: makePo(),
    grn: makeGrn(),
    acceptance: makeAcceptance(),
    policy: makePolicy(),
  });
  assert.equal(overbill.value?.outcome, 'DISPUTED');
  assert.ok(overbill.value?.classifications.includes('QUANTITY_OVERBILLING'));

  // BLOCKED_MISSING_EVIDENCE (missing acceptance)
  const missing = evaluateThreeWayMatch({
    matchRunId: asInvoiceMatchRunId('mr-m'),
    expectedTenantId: TENANT_A,
    invoice: makeInvoice(),
    po: makePo(),
    grn: makeGrn(),
    acceptance: null,
    policy: makePolicy(),
  });
  assert.equal(missing.value?.outcome, 'BLOCKED_MISSING_EVIDENCE');
  assert.ok(missing.value?.classifications.includes('MISSING_PO_OR_GRN_EVIDENCE'));

  // UNRESOLVED_POLICY_REQUIRED (missing invoice history + unresolved tolerance)
  const unres = evaluateThreeWayMatch({
    matchRunId: asInvoiceMatchRunId('mr-u'),
    expectedTenantId: TENANT_A,
    invoice: makeInvoice({
      lines: [{ ...baseLine, previouslyInvoicedPaidQty: null }],
    }),
    po: makePo(),
    grn: makeGrn(),
    acceptance: makeAcceptance(),
    policy: makePolicy({ resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED', tolerancePolicy: null }),
  });
  assert.equal(unres.value?.outcome, 'UNRESOLVED_POLICY_REQUIRED');
  assert.ok(unres.findings.some((f) => f.code === InvoiceMatchErrorCode.MissingInvoiceHistory));
  assert.ok(unres.findings.some((f) => f.code === InvoiceMatchErrorCode.PolicyUnresolved));
});

// ---------------------------------------------------------------------------
// 3. Fraud, Scope, PO Revision, Credit-Note, Duplicate/Reuse & Determinism
// ---------------------------------------------------------------------------

test('Rejects cross-tenant, supplier spoof, wrong PO revision, product/UOM mismatch, credit-note abuse, duplicates, reuse, __proto__ & preserves determinism', () => {
  const baseLine = makeInvoice().lines[0];
  const hostile = evaluateThreeWayMatch({
    matchRunId: asInvoiceMatchRunId('mr-h'),
    expectedTenantId: TENANT_B,
    invoice: makeInvoice({
      supplierId: SUP_2,
      poRevisionId: asPurchaseOrderRevisionId('rev-1'),
      poRevisionNumber: 1,
      currency: 'USD',
      declaredGrandTotalPaisa: paisaFromInteger(99_999n),
      isInvoiceApproved: true as unknown as false,
      lines: [{ ...baseLine, productId: PROD_2, baseUnitId: UNIT_CTN }],
      creditNoteDeclarations: [
        {
          creditNoteEvidenceId: asCreditNoteEvidenceId('cne-1'),
          creditNoteId: asCreditNoteId('cn-1'),
          tenantId: TENANT_B,
          supplierId: SUP_2,
          invoiceId: asSupplierInvoiceId('inv-other'),
          rawCreditNoteNumber: 'CN-001',
          issuedDate: '2026-12-27',
          currency: 'EUR',
          amountPaisa: paisaFromInteger(200_000n),
          reason: 'Claimed credit',
          linkedReturnRef: null,
          evidenceState: 'declared_unverified',
          isSettled: true as unknown as false,
          isSupplierDeclarationVerified: false,
        },
      ],
    }),
    po: makePo(),
    grn: makeGrn(),
    acceptance: makeAcceptance(),
    policy: makePolicy(),
  });
  assert.equal(hostile.valid, false);
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.ClaimedAuthorityForbidden));
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.TenantMismatch));
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.SupplierIdentityMismatch));
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.PoRevisionMismatch));
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.CurrencyMismatch));
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.MonetaryTotalMismatch));
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.ProductMismatch));
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.UomMismatch));
  assert.ok(hostile.findings.some((f) => f.code === InvoiceMatchErrorCode.CreditNoteMismatch));

  // Duplicate invoice & reuse across PO revisions + duplicate credit note
  const inv1 = makeInvoice({
    creditNoteDeclarations: [
      {
        creditNoteEvidenceId: asCreditNoteEvidenceId('cne-a'),
        creditNoteId: asCreditNoteId('cn-a'),
        tenantId: TENANT_A,
        supplierId: SUP_1,
        invoiceId: asSupplierInvoiceId('inv-1'),
        rawCreditNoteNumber: 'CN-100',
        issuedDate: '2026-12-27',
        currency: 'PKR',
        amountPaisa: paisaFromInteger(1_000n),
        reason: 'Dup test',
        linkedReturnRef: null,
        evidenceState: 'declared_unverified',
        isSettled: false,
        isSupplierDeclarationVerified: false,
      },
    ],
  });
  const dupRes = validateInvoiceDuplicatesAndReuse([
    inv1,
    makeInvoice({
      invoiceId: asSupplierInvoiceId('inv-2'),
      idempotencyKey: 'idem-inv-1',
      rawInvoiceNumber: 'inv 2026 0001',
      poRevisionId: asPurchaseOrderRevisionId('rev-99'),
      creditNoteDeclarations: inv1.creditNoteDeclarations,
    }),
  ]);
  assert.equal(dupRes.valid, false);
  assert.ok(dupRes.findings.some((f) => f.code === InvoiceMatchErrorCode.DuplicateInvoiceSuspected));
  assert.ok(dupRes.findings.some((f) => f.code === InvoiceMatchErrorCode.InvoiceReuseAcrossPoOrGrn));
  assert.ok(dupRes.findings.some((f) => f.code === InvoiceMatchErrorCode.DuplicateCreditNote));

  // Prototype pollution & determinism
  const polluted = { ...makeInvoice() };
  Object.defineProperty(polluted, '__proto__', { value: { x: 1 }, enumerable: true, configurable: true });
  const polRes = evaluateThreeWayMatch({
    matchRunId: asInvoiceMatchRunId('mr-pp'),
    expectedTenantId: TENANT_A,
    invoice: polluted,
    po: makePo(),
    grn: makeGrn(),
    acceptance: makeAcceptance(),
    policy: makePolicy(),
  });
  assert.equal(polRes.valid, false);
  assert.ok(polRes.findings.some((f) => f.code === InvoiceMatchErrorCode.PrototypePollutionKey));

  const frozen = makeInvoice();
  const s1 = serializeInvoiceMatchDeterministically(
    evaluateThreeWayMatch({
      matchRunId: asInvoiceMatchRunId('mr-det'),
      expectedTenantId: TENANT_A,
      invoice: frozen,
      po: makePo(),
      grn: makeGrn(),
      acceptance: makeAcceptance(),
      policy: makePolicy(),
    }),
  );
  const s2 = serializeInvoiceMatchDeterministically(
    evaluateThreeWayMatch({
      matchRunId: asInvoiceMatchRunId('mr-det'),
      expectedTenantId: TENANT_A,
      invoice: frozen,
      po: makePo(),
      grn: makeGrn(),
      acceptance: makeAcceptance(),
      policy: makePolicy(),
    }),
  );
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(frozen), true);
  // Keep imported ExpiryBoundaryPolicy referenced nowhere unused
  assert.equal(ExpiryBoundaryPolicy.OnOrAfter, 'on_or_after');
});
