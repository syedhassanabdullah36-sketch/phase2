/**
 * DISTROVA — P4.12: Adversarial & Contract Verification Suite for
 * `src/shared/procurementCostEvidenceContracts.ts` and
 * `src/shared/procurementCostEvidenceValidators.ts`.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  CostEvidenceAvailabilityState,
  MAX_COST_PAISA,
  TaxRecoverabilityStatus,
  normalizeNeutralExactDecimalRate,
} from '../src/shared/costEvidenceContracts.ts';
import { COSTING_POLICY_SCHEMA_VERSION } from '../src/shared/costingPolicyArchitecture.ts';
import { asAcceptanceLineDecisionId } from '../src/shared/grnAcceptanceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import { LANDED_COST_ALLOCATION_SCHEMA_VERSION } from '../src/shared/landedCostAllocation.ts';
import { asPaisa } from '../src/shared/money.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import {
  asAcceptanceDecisionId,
  asCreditNoteId,
  asGoodsReceiptId,
  asGoodsReceiptLineId,
  asPurchaseOrderId,
  asPurchaseOrderLineId,
  asPurchaseOrderRevisionId,
  asSupplierInvoiceId,
  asSupplierInvoiceLineId,
  asSupplierOfferId,
} from '../src/shared/procurementContracts.ts';
import {
  COST_COMPONENT_TO_P39_MAPPING,
  CostBridgeErrorCode,
  PROCUREMENT_COST_EVIDENCE_CONTRACT_VERSION,
  PROCUREMENT_COST_EVIDENCE_INHERITED_OWNER_DECISIONS,
  PROCUREMENT_COST_EVIDENCE_NON_CLAIMS,
  PROCUREMENT_COST_EVIDENCE_OPEN_BLOCKERS,
  ProcurementCostComponentClass,
  asCostBridgeRunId,
  asProcurementCostComponentId,
  asProcurementCostCorrectionId,
  asProcurementCostEvidenceId,
  type ProcurementCostBridgeRequest,
  type ProcurementCostComponentEvidence,
  type ProcurementCostCorrectionRecord,
  type ProcurementCostEvidenceRecord,
} from '../src/shared/procurementCostEvidenceContracts.ts';
import {
  buildProcurementCostEvidenceBridge,
  detectCostBridgeHostileInput,
  serializeCostBridgeDeterministically,
  validateCostCorrectionChain,
} from '../src/shared/procurementCostEvidenceValidators.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { ActorId, TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asPriceListId, asPriceListRevisionId } from '../src/shared/supplierCommercialOfferContracts.ts';
import { asInvoiceMatchRunId } from '../src/shared/supplierInvoiceMatchingContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-p412-a' as TenantId;
const TENANT_B = 'tenant-p412-b' as TenantId;
const WH_1 = asWarehouseId('wh-p412-north');
const WH_2 = asWarehouseId('wh-p412-south');
const SUP_1 = 'sup-p412-001' as SupplierId;
const PROD_1 = asProductId('prod-p412-rice');
const UNIT_1 = asUnitId('unit-bag');
const BATCH_1 = asBatchId('BATCH-P412-01');
const BATCH_2 = asBatchId('BATCH-P412-02');
const ACTOR_1 = 'actor-p412-buyer' as ActorId;
const PO_1 = asPurchaseOrderId('po-p412-001');
const PO_REV_1 = asPurchaseOrderRevisionId('porev-p412-001-r1');
const PO_REV_2 = asPurchaseOrderRevisionId('porev-p412-001-r2');
const PO_LINE_1 = asPurchaseOrderLineId('pol-p412-001');
const GRN_1 = asGoodsReceiptId('grn-p412-001');
const GRN_LINE_1 = asGoodsReceiptLineId('grnl-p412-001');
const GRN_LINE_2 = asGoodsReceiptLineId('grnl-p412-002');
const ACC_1 = asAcceptanceDecisionId('acc-p412-001');
const ACC_LINE_1 = asAcceptanceLineDecisionId('accl-p412-001');
const INV_1 = asSupplierInvoiceId('inv-p412-001');
const INV_LINE_1 = asSupplierInvoiceLineId('invl-p412-001');
const MATCH_1 = asInvoiceMatchRunId('match-p412-001');

const REF_TIME = '2026-12-24T10:00:00.000Z';
const EFF_TIME = '2026-12-24T08:00:00.000Z';
const REC_TIME = '2026-12-24T09:00:00.000Z';
const OBS_TIME = '2026-12-24T09:30:00.000Z';

const TRUSTED_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
};

const UNTRUSTED_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'header_unverified',
};

const GRANT_WH1: WarehouseAccessGrant = {
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

function makeRate(raw: string) {
  const res = normalizeNeutralExactDecimalRate(raw, { allowNegative: false });
  assert.equal(res.valid, true);
  return res.valid ? res.value : (() => { throw new Error('bad rate'); })();
}

function makePurchaseComponent(
  overrides: Partial<ProcurementCostComponentEvidence> = {},
): ProcurementCostComponentEvidence {
  return {
    componentId: asProcurementCostComponentId('cmp-pp-001'),
    componentClass: ProcurementCostComponentClass.PurchasePrice,
    originTier: 'financially_matched',
    currency: 'PKR',
    availability: CostEvidenceAvailabilityState.Present,
    extendedAmountPaisa: asPaisa(1234568n),
    unitOrRateDecimal: makeRate('123.456789'), // unrounded sub-paisa preserved
    freightKind: null,
    discountKind: null,
    discountTiming: null,
    discountVerifiedByPo: false,
    taxKind: null,
    taxRecoverabilityStatus: null,
    schemeRefCode: null,
    creditNoteId: null,
    isDisputed: false,
    treatmentDecision: 'CAPITALIZABLE_BY_RATIFIED_POLICY',
    treatmentPolicyRef: 'pol-pp-test-v1',
    supportingDocRef: 'doc-inv-001',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

function makeBaseRecord(
  overrides: Partial<ProcurementCostEvidenceRecord> = {},
): ProcurementCostEvidenceRecord {
  return {
    evidenceId: asProcurementCostEvidenceId('pce-001'),
    idempotencyKey: 'idem-pce-001',
    tenantId: TENANT_A,
    warehouseId: WH_1,
    supplierId: SUP_1,
    productId: PROD_1,
    currency: 'PKR',
    observedAtIso: OBS_TIME,
    effectiveAtIso: EFF_TIME,
    recordedAtIso: REC_TIME,
    referenceTimeIso: REF_TIME,
    maxAgeMs: 86_400_000,
    trace: {
      purchaseOrderId: PO_1,
      poRevisionId: PO_REV_1,
      poRevisionNumber: 1,
      poPayloadHash: 'hash-po-r1',
      purchaseOrderLineId: PO_LINE_1,
      offerRef: asSupplierOfferId('off-001'),
      priceListId: asPriceListId('pl-001'),
      priceListRevisionId: asPriceListRevisionId('plr-001'),
      schemeRuleId: null,
      goodsReceiptId: GRN_1,
      goodsReceiptLineId: GRN_LINE_1,
      acceptanceDecisionId: ACC_1,
      acceptanceLineDecisionId: ACC_LINE_1,
      supplierInvoiceId: INV_1,
      supplierInvoiceLineId: INV_LINE_1,
      matchRunId: MATCH_1,
      matchLineId: 'ml-invl-p412-001',
    },
    invoiceMatchOutcome: 'MATCHED',
    invoiceMatchClassifications: ['EXACT_MATCH'],
    invoiceEvidenceState: 'authoritative_supplied',
    quantityBasis: {
      baseUnitId: UNIT_1,
      purchasedQty: asScaledQuantity(10_000n),
      acceptedQty: asScaledQuantity(10_000n),
      freeGoodsQty: asScaledQuantity(0n),
      rejectedQty: asScaledQuantity(0n),
      damagedQty: asScaledQuantity(0n),
      claimedCostBearingQty: asScaledQuantity(10_000n),
      isPartialGrn: false,
      isPartialInvoice: false,
      batchAllocations: [
        {
          batchId: BATCH_1,
          observedBatchRef: 'BATCH-P412-01',
          acceptedQty: asScaledQuantity(10_000n),
          freeGoodsQty: asScaledQuantity(0n),
          rejectedQty: asScaledQuantity(0n),
          damagedQty: asScaledQuantity(0n),
          isBatchIdentityVerified: true,
        },
      ],
      priorAllocatedQty: asScaledQuantity(0n),
      allocationHistoryAvailable: true,
    },
    components: [makePurchaseComponent()],
    policyRef: {
      policyId: 'p412-pol-001',
      policyVersion: '2026.1',
      expectedActivePolicyVersion: '2026.1',
      p392SchemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
      p393SchemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
      p394SchemaVersion: COSTING_POLICY_SCHEMA_VERSION,
      isRatifiedByOwner: false,
      ratificationEvidenceRef: null,
      freeGoodsPolicyStatus: 'UNCONFIGURED_POLICY',
      taxRecoverabilityPolicyRef: null,
      landedCostCapitalizationPolicyRef: null,
      discountAccountingPolicyRef: null,
    },
    provenance: {
      sourceSystem: 'distrova_p4_test',
      sourceRefId: 'src-p412-001',
      suppliedAt: OBS_TIME,
      suppliedBy: ACTOR_1,
      isSupplierSuppliedUntrusted: true,
      isPersistedAuditRecord: false,
    },
    submittedBy: ACTOR_1,
    isValuationResult: false,
    isCostLayerCreated: false,
    isFinancialRecognition: false,
    isInventoryPosted: false,
    ...overrides,
  };
}

function makeBaseRequest(
  overrides: Partial<ProcurementCostBridgeRequest> = {},
): ProcurementCostBridgeRequest {
  return {
    bridgeRunId: asCostBridgeRunId('brun-001'),
    trustedTenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    records: [makeBaseRecord()],
    corrections: [],
    expectedPoRevisionsByOrder: { [PO_1]: PO_REV_1 },
    expectedActivePolicyVersion: '2026.1',
    referenceTimeIso: REF_TIME,
    maxAgeMs: 86_400_000,
    ...overrides,
  };
}

test('P4.12 enforces non-claims, OD-01–OD-10 preservation, and bridges exact matched evidence into P3.9.2 snapshot', () => {
  assert.equal(PROCUREMENT_COST_EVIDENCE_CONTRACT_VERSION, 'p4.12.v1');
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.isValuationResult, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.isCostLayerCreated, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.isAllocationPerformed, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.isRoundingPerformed, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.costingMethodSelected, null);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.isAccountingPolicyRatified, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.isFinancialRecognition, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.isInventoryPosted, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.invokesStockLedgerService, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.modifiesP39Authority, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(PROCUREMENT_COST_EVIDENCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(PROCUREMENT_COST_EVIDENCE_INHERITED_OWNER_DECISIONS.length, 10);
  assert.ok(PROCUREMENT_COST_EVIDENCE_OPEN_BLOCKERS.includes('OD_01_TO_OD_10_UNRESOLVED'));
  assert.equal(
    COST_COMPONENT_TO_P39_MAPPING[ProcurementCostComponentClass.SupplierCreditOrCreditNote].supportedInP392Snapshot,
    false,
  );
  assert.equal(
    COST_COMPONENT_TO_P39_MAPPING[ProcurementCostComponentClass.UnallocatedOrDisputedCharge].supportedInP392Snapshot,
    false,
  );

  const res = buildProcurementCostEvidenceBridge(makeBaseRequest());
  assert.equal(res.valid, true);
  assert.equal(res.value?.outcome, 'ELIGIBLE_FOR_P39_EVIDENCE_ONLY');
  assert.equal(res.value?.isValuationResult, false);
  assert.equal(res.value?.isCostLayerCreated, false);
  assert.equal(res.value?.isGloballyAuthoritativeDuplicateCheck, false);
  assert.equal(res.value?.duplicateCheckScope, 'LOCAL_CALLER_SUPPLIED_ONLY');
  assert.ok(res.value?.p392Snapshot !== null);
  assert.equal(res.value?.p392Snapshot?.purchaseLines.length, 1);
  // Preserves exact unrounded sub-paisa decimal unit rate in P3.9.2 snapshot!
  assert.equal(
    res.value?.p392Snapshot?.purchaseLines[0].unitCostRate.value?.canonicalDecimal,
    '123.456789',
  );
  assert.equal(
    res.value?.rawAggregation?.eligiblePurchasePriceTotalPaisa,
    asPaisa(1234568n),
  );
  assert.equal(res.value?.rawAggregation?.isNetInventoryCost, false);
  assert.equal(Object.isFrozen(res.value), true);
  assert.equal(Object.isFrozen(res.value?.includedComponents), true);
});

test('Classifies partial eligibility, unresolved OD-04/05/06 components, unsupported credit notes, and validates append-only corrections', () => {
  const base = makeBaseRecord({
    quantityBasis: {
      baseUnitId: UNIT_1,
      purchasedQty: asScaledQuantity(10_000n),
      acceptedQty: asScaledQuantity(10_000n),
      freeGoodsQty: asScaledQuantity(1_000n),
      rejectedQty: asScaledQuantity(0n),
      damagedQty: asScaledQuantity(0n),
      claimedCostBearingQty: asScaledQuantity(10_000n),
      isPartialGrn: true,
      isPartialInvoice: true,
      batchAllocations: [
        {
          batchId: BATCH_1,
          observedBatchRef: 'BATCH-P412-01',
          acceptedQty: asScaledQuantity(10_000n),
          freeGoodsQty: asScaledQuantity(1_000n),
          rejectedQty: asScaledQuantity(0n),
          damagedQty: asScaledQuantity(0n),
          isBatchIdentityVerified: true,
        },
      ],
      priorAllocatedQty: asScaledQuantity(0n),
      allocationHistoryAvailable: true,
    },
    components: [
      makePurchaseComponent(),
      makePurchaseComponent({
        componentId: asProcurementCostComponentId('cmp-frt-unresolved'),
        componentClass: ProcurementCostComponentClass.FreightAndHandling,
        freightKind: 'freight',
        extendedAmountPaisa: asPaisa(50_000n),
        unitOrRateDecimal: null,
        treatmentDecision: 'UNRESOLVED_POLICY_REQUIRED',
        treatmentPolicyRef: null,
      }),
      makePurchaseComponent({
        componentId: asProcurementCostComponentId('cmp-tax-unknown'),
        componentClass: ProcurementCostComponentClass.TaxDeclaration,
        taxKind: 'gst',
        taxRecoverabilityStatus: TaxRecoverabilityStatus.Unknown,
        extendedAmountPaisa: asPaisa(18_000n),
        unitOrRateDecimal: makeRate('18'),
        treatmentDecision: 'UNRESOLVED_POLICY_REQUIRED',
        treatmentPolicyRef: null,
      }),
      makePurchaseComponent({
        componentId: asProcurementCostComponentId('cmp-fg-001'),
        componentClass: ProcurementCostComponentClass.FreeGoodsEvidence,
        schemeRefCode: 'BUY-10-GET-1',
        extendedAmountPaisa: null,
        unitOrRateDecimal: null,
        treatmentDecision: 'UNRESOLVED_POLICY_REQUIRED',
        treatmentPolicyRef: null,
      }),
      makePurchaseComponent({
        componentId: asProcurementCostComponentId('cmp-cn-001'),
        componentClass: ProcurementCostComponentClass.SupplierCreditOrCreditNote,
        creditNoteId: asCreditNoteId('cn-p412-001'),
        extendedAmountPaisa: asPaisa(5_000n),
        unitOrRateDecimal: null,
        treatmentDecision: 'UNRESOLVED_POLICY_REQUIRED',
        treatmentPolicyRef: null,
      }),
      makePurchaseComponent({
        componentId: asProcurementCostComponentId('cmp-unalloc-001'),
        componentClass: ProcurementCostComponentClass.UnallocatedOrDisputedCharge,
        extendedAmountPaisa: asPaisa(2_000n),
        unitOrRateDecimal: null,
        treatmentDecision: 'UNRESOLVED_POLICY_REQUIRED',
        treatmentPolicyRef: null,
      }),
    ],
  });

  const validCorrection: ProcurementCostCorrectionRecord = {
    correctionId: asProcurementCostCorrectionId('corr-001'),
    idempotencyKey: 'idem-corr-001',
    tenantId: TENANT_A,
    warehouseId: WH_1,
    supplierId: SUP_1,
    productId: PROD_1,
    batchId: BATCH_1,
    correctionKind: 'SUPPLIER_CREDIT_NOTE',
    originalEvidenceId: base.evidenceId,
    supersedesEvidenceId: null,
    previousComponentId: asProcurementCostComponentId('cmp-pp-001'),
    previousMatchOutcome: 'MATCHED',
    updatedMatchOutcome: 'MATCHED_WITH_DISCLOSED_VARIANCE',
    creditNoteId: asCreditNoteId('cn-p412-001'),
    currency: 'PKR',
    deltaAmountPaisa: asPaisa(-5_000n),
    deltaQuantity: null,
    reason: 'Supplier credit note evidence preserved without overwriting original.',
    occurredAtIso: '2026-12-24T09:45:00.000Z',
    recordedBy: ACTOR_1,
    supportingDocRefs: ['cn-doc-001'],
    isFinancialReversal: false,
    isInventoryMovement: false,
    isAccountingAdjustment: false,
  };

  const res = buildProcurementCostEvidenceBridge(
    makeBaseRequest({ records: [base], corrections: [validCorrection] }),
  );
  assert.equal(res.valid, true);
  assert.equal(res.value?.outcome, 'PARTIALLY_ELIGIBLE_WITH_EXCLUSIONS');
  assert.equal(res.value?.includedComponents.length, 1);
  assert.equal(res.value?.excludedComponents.length, 5);
  assert.equal(res.value?.validatedCorrectionCount, 1);
  assert.equal(res.value?.rawAggregation?.freeGoodsQtyNotValued, asScaledQuantity(1_000n));
  // P3.9.2 still receives free-goods scheme tagged UNCONFIGURED_POLICY!
  assert.equal(
    res.value?.p392Snapshot?.freeGoodsSchemes[0].costTreatmentPolicyStatus,
    'UNCONFIGURED_POLICY',
  );
  assert.ok(res.value?.unresolvedPolicyComponentIds.includes(asProcurementCostComponentId('cmp-frt-unresolved')));
  assert.ok(res.value?.unresolvedPolicyComponentIds.includes(asProcurementCostComponentId('cmp-tax-unknown')));
  assert.ok(res.value?.unresolvedPolicyComponentIds.includes(asProcurementCostComponentId('cmp-fg-001')));
  assert.ok(res.value?.unresolvedPolicyComponentIds.includes(asProcurementCostComponentId('cmp-cn-001')));
  assert.ok(res.value?.unresolvedPolicyComponentIds.includes(asProcurementCostComponentId('cmp-unalloc-001')));

  // Bad corrections fail closed: claimed authority, cross-tenant, wrong batch, timestamp regression, double supersession
  const map = new Map([[base.evidenceId, base]]);
  const badCorr = validateCostCorrectionChain(
    [
      { ...validCorrection, isFinancialReversal: true as unknown as false },
      {
        ...validCorrection,
        correctionId: asProcurementCostCorrectionId('corr-002'),
        idempotencyKey: 'idem-corr-002',
        batchId: BATCH_2,
        occurredAtIso: '2026-12-24T01:00:00.000Z',
      },
      {
        ...validCorrection,
        correctionId: asProcurementCostCorrectionId('corr-003'),
        idempotencyKey: 'idem-corr-003',
        supersedesEvidenceId: base.evidenceId,
      },
      {
        ...validCorrection,
        correctionId: asProcurementCostCorrectionId('corr-004'),
        idempotencyKey: 'idem-corr-004',
        supersedesEvidenceId: base.evidenceId,
      },
    ],
    map,
    TENANT_A,
  );
  assert.equal(badCorr.valid, false);
  assert.ok(badCorr.findings.some((f) => f.code === CostBridgeErrorCode.ClaimedAuthorityForbidden));
  assert.ok(badCorr.findings.some((f) => f.code === CostBridgeErrorCode.BatchMismatch));
  assert.ok(badCorr.findings.some((f) => f.code === CostBridgeErrorCode.InvalidCorrectionChain));
});

test('Rejects adversarial tenant, WH grant, PO/GRN/batch mismatch, unaccepted qty, dispute, replay, stale policy, overflow, PII, __proto__ & guarantees determinism', () => {
  // 1. Untrusted tenant context
  const untrusted = buildProcurementCostEvidenceBridge(
    makeBaseRequest({ trustedTenantContext: UNTRUSTED_A }),
  );
  assert.equal(untrusted.valid, false);
  assert.ok(untrusted.findings.some((f) => f.code === CostBridgeErrorCode.UntrustedTenantContext));

  // 2. Cross-tenant & unauthorized warehouse (MW-GAP-10)
  const crossTenant = buildProcurementCostEvidenceBridge(
    makeBaseRequest({ records: [makeBaseRecord({ tenantId: TENANT_B })] }),
  );
  assert.equal(crossTenant.valid, false);
  assert.ok(crossTenant.findings.some((f) => f.code === CostBridgeErrorCode.TenantMismatch));

  const badWh = buildProcurementCostEvidenceBridge(
    makeBaseRequest({ records: [makeBaseRecord({ warehouseId: WH_2 })] }),
  );
  assert.equal(badWh.valid, false);
  assert.ok(badWh.findings.some((f) => f.code === CostBridgeErrorCode.WarehouseAccessDenied));

  // 3. Unaccepted quantity included in cost evidence
  const base = makeBaseRecord();
  const unaccepted = buildProcurementCostEvidenceBridge(
    makeBaseRequest({
      records: [
        makeBaseRecord({
          quantityBasis: {
            ...base.quantityBasis,
            acceptedQty: asScaledQuantity(8_000n),
            rejectedQty: asScaledQuantity(2_000n),
            claimedCostBearingQty: asScaledQuantity(10_000n),
          },
        }),
      ],
    }),
  );
  assert.equal(unaccepted.valid, false);
  assert.ok(unaccepted.findings.some((f) => f.code === CostBridgeErrorCode.UnacceptedQuantityIncluded));

  // 4. Disputed invoice treated as matched
  const disputed = buildProcurementCostEvidenceBridge(
    makeBaseRequest({
      records: [makeBaseRecord({ invoiceMatchOutcome: 'DISPUTED', invoiceEvidenceState: 'disputed' })],
    }),
  );
  assert.equal(disputed.valid, false);
  assert.equal(disputed.value?.outcome, 'BLOCKED_EXCLUDED_EVIDENCE');
  assert.ok(disputed.findings.some((f) => f.code === CostBridgeErrorCode.DisputedInvoiceTreatedAsMatched));

  // 5. Missing allocation history (null never coerced to 0n)
  const missingHist = buildProcurementCostEvidenceBridge(
    makeBaseRequest({
      records: [
        makeBaseRecord({
          quantityBasis: {
            ...base.quantityBasis,
            priorAllocatedQty: null,
            allocationHistoryAvailable: false,
          },
        }),
      ],
    }),
  );
  assert.equal(missingHist.valid, false);
  assert.equal(missingHist.status, 'UNAVAILABLE_HISTORY');
  assert.equal(missingHist.value?.outcome, 'UNAVAILABLE_HISTORY');
  assert.ok(missingHist.findings.some((f) => f.code === CostBridgeErrorCode.MissingAllocationHistory));

  // 6. Contradictory PO revision & Invoice-GRN binding mismatch
  const poContra = buildProcurementCostEvidenceBridge(
    makeBaseRequest({
      records: [
        makeBaseRecord({ trace: { ...base.trace, poRevisionId: PO_REV_2, poRevisionNumber: 2 } }),
      ],
    }),
  );
  assert.equal(poContra.status, 'CONTRADICTORY');
  assert.ok(poContra.findings.some((f) => f.code === CostBridgeErrorCode.PoRevisionContradiction));

  const invGrnContra = buildProcurementCostEvidenceBridge(
    makeBaseRequest({
      records: [
        makeBaseRecord({ evidenceId: asProcurementCostEvidenceId('pce-a'), idempotencyKey: 'k-a' }),
        makeBaseRecord({
          evidenceId: asProcurementCostEvidenceId('pce-b'),
          idempotencyKey: 'k-b',
          trace: { ...base.trace, goodsReceiptLineId: GRN_LINE_2 },
          components: [makePurchaseComponent({ componentId: asProcurementCostComponentId('cmp-b') })],
        }),
      ],
    }),
  );
  assert.equal(invGrnContra.status, 'CONTRADICTORY');
  assert.ok(invGrnContra.findings.some((f) => f.code === CostBridgeErrorCode.InvoiceGrnMismatch));

  // 7. Batch qty sum mismatch
  const batchContra = buildProcurementCostEvidenceBridge(
    makeBaseRequest({
      records: [
        makeBaseRecord({
          quantityBasis: {
            ...base.quantityBasis,
            batchAllocations: [
              {
                batchId: BATCH_1,
                observedBatchRef: 'BATCH-P412-01',
                acceptedQty: asScaledQuantity(5_000n),
                freeGoodsQty: asScaledQuantity(0n),
                rejectedQty: asScaledQuantity(0n),
                damagedQty: asScaledQuantity(0n),
                isBatchIdentityVerified: true,
              },
            ],
          },
        }),
      ],
    }),
  );
  assert.equal(batchContra.status, 'CONTRADICTORY');
  assert.ok(batchContra.findings.some((f) => f.code === CostBridgeErrorCode.BatchMismatch));

  // 8. Duplicate / replay & stale policy version & unsupported currency
  const dup = buildProcurementCostEvidenceBridge(
    makeBaseRequest({ records: [base, base] }),
  );
  assert.equal(dup.valid, false);
  assert.ok(dup.findings.some((f) => f.code === CostBridgeErrorCode.DuplicateEvidenceOrReplay));

  const stale = buildProcurementCostEvidenceBridge(
    makeBaseRequest({ expectedActivePolicyVersion: '2027.0' }),
  );
  assert.equal(stale.valid, false);
  assert.ok(stale.findings.some((f) => f.code === CostBridgeErrorCode.StalePolicyVersion));

  const usd = buildProcurementCostEvidenceBridge(
    makeBaseRequest({ records: [makeBaseRecord({ currency: 'USD' })] }),
  );
  assert.equal(usd.valid, false);
  assert.ok(usd.findings.some((f) => f.code === CostBridgeErrorCode.UnsupportedCurrency));

  // 9. Overflow bounds (MAX_COST_PAISA & MAX_INVENTORY_SCALED_QUANTITY)
  const moneyOverflow = buildProcurementCostEvidenceBridge(
    makeBaseRequest({
      records: [
        makeBaseRecord({
          components: [makePurchaseComponent({ extendedAmountPaisa: asPaisa(MAX_COST_PAISA + 1n) })],
        }),
      ],
    }),
  );
  assert.equal(moneyOverflow.valid, false);
  assert.ok(moneyOverflow.findings.some((f) => f.code === CostBridgeErrorCode.InvalidMoneyOrOverflow));

  const qtyOverflow = buildProcurementCostEvidenceBridge(
    makeBaseRequest({
      records: [
        makeBaseRecord({
          quantityBasis: {
            ...base.quantityBasis,
            purchasedQty: asScaledQuantity(MAX_INVENTORY_SCALED_QUANTITY + 1n),
          },
        }),
      ],
    }),
  );
  assert.equal(qtyOverflow.valid, false);
  assert.ok(qtyOverflow.findings.some((f) => f.code === CostBridgeErrorCode.InvalidQuantityOrOverflow));

  // 10. Prototype pollution (own __proto__) & disallowed PII
  const polluted: Record<string, unknown> = {};
  Object.defineProperty(polluted, '__proto__', { value: { polluted: true }, enumerable: true });
  assert.ok(
    detectCostBridgeHostileInput(polluted).some(
      (f) => f.code === CostBridgeErrorCode.PrototypePollutionKey,
    ),
  );
  assert.ok(
    detectCostBridgeHostileInput({ cnic: '12345-1234567-1' }).some(
      (f) => f.code === CostBridgeErrorCode.DisallowedPiiField,
    ),
  );

  // 11. Determinism (10x identical canonical serialization)
  const req = makeBaseRequest();
  const baseline = serializeCostBridgeDeterministically(buildProcurementCostEvidenceBridge(req));
  for (let i = 0; i < 10; i += 1) {
    assert.equal(
      serializeCostBridgeDeterministically(buildProcurementCostEvidenceBridge(req)),
      baseline,
    );
  }
});
