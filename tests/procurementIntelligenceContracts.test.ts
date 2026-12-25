/**
 * DISTROVA — P4.13: Adversarial & Contract Verification Suite for
 * `src/shared/procurementIntelligenceContracts.ts` and
 * `src/shared/procurementIntelligenceValidators.ts`.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { asBatchId } from '../src/shared/batchInventory.ts';
import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import { MAX_COST_PAISA, normalizeNeutralExactDecimalRate } from '../src/shared/costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import { asPaisa } from '../src/shared/money.ts';
import {
  PROCUREMENT_PERMISSIONS,
  asAcceptanceDecisionId,
  asAsnId,
  asCreditNoteId,
  asDiscrepancyId,
  asGoodsReceiptId,
  asGoodsReceiptLineId,
  asInspectionId,
  asPurchaseOrderId,
  asPurchaseOrderLineId,
  asPurchaseOrderRevisionId,
  asSupplierInvoiceId,
  asSupplierInvoiceLineId,
  asSupplierOfferId,
} from '../src/shared/procurementContracts.ts';
import { asProcurementCostEvidenceId } from '../src/shared/procurementCostEvidenceContracts.ts';
import {
  PROCUREMENT_ALERT_LABELS,
  PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
  PROCUREMENT_INTELLIGENCE_INHERITED_OWNER_DECISIONS,
  PROCUREMENT_INTELLIGENCE_NON_CLAIMS,
  PROCUREMENT_INTELLIGENCE_OPEN_BLOCKERS,
  PROCUREMENT_KPI_DEFINITIONS,
  PROCUREMENT_KPI_LABELS,
  PROCUREMENT_VALUE_STATE_LABELS,
  ProcurementIntelligenceErrorCode,
  asProcurementReportId,
  type ProcurementEvidenceLineInput,
  type ProcurementIntelligenceRequest,
  type ProcurementKpiId,
  type SupplierClaimEvidenceInput,
} from '../src/shared/procurementIntelligenceContracts.ts';
import {
  buildProcurementIntelligenceReport,
  detectProcurementIntelligenceHostileInput,
  evaluateProcurementPriceVisibility,
  serializeProcurementIntelligenceDeterministically,
} from '../src/shared/procurementIntelligenceValidators.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asPriceListId, asPriceListRevisionId } from '../src/shared/supplierCommercialOfferContracts.ts';
import { asInvoiceMatchRunId } from '../src/shared/supplierInvoiceMatchingContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-p413-a' as TenantId;
const TENANT_B = 'tenant-p413-b' as TenantId;
const WH_1 = asWarehouseId('wh-p413-main');
const WH_2 = asWarehouseId('wh-p413-other');
const SUP_1 = 'sup-p413-alpha' as SupplierId;
const SUP_2 = 'sup-p413-beta' as SupplierId;
const PROD_1 = asProductId('prod-p413-flour');
const UNIT_1 = asUnitId('unit-bag');
const UNIT_2 = asUnitId('unit-carton');
const ACTOR_1 = 'actor-p413-mgr' as ActorId;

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

const PRINCIPAL_WITH_PRICE: AuthPrincipal = {
  actorId: ACTOR_1,
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['manager'],
  permissions: [PROCUREMENT_PERMISSIONS.INVOICE_READ, PROCUREMENT_PERMISSIONS.PO_READ],
};

const PRINCIPAL_NO_PRICE: AuthPrincipal = {
  actorId: ACTOR_1,
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['receiver'],
  permissions: [PROCUREMENT_PERMISSIONS.PO_READ],
};

const PRINCIPAL_AI: AuthPrincipal = {
  actorId: 'ai-advisory' as ActorId,
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT_A,
  roleIds: ['assistant'],
  permissions: [PROCUREMENT_PERMISSIONS.INVOICE_READ],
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
  if (!res.valid) throw new Error('invalid rate');
  return res.value;
}

function makeLine(
  overrides: Partial<ProcurementEvidenceLineInput> = {},
): ProcurementEvidenceLineInput {
  return {
    recordId: 'ev-p413-001',
    tenantId: TENANT_A,
    warehouseId: WH_1,
    supplierId: SUP_1,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    batchId: asBatchId('BATCH-P413-01'),
    currency: 'PKR',
    isSuperseded: false,
    historyAvailable: true,
    originTier: 'financially_matched',
    purchaseOrderId: asPurchaseOrderId('po-p413-001'),
    poRevisionId: asPurchaseOrderRevisionId('porev-p413-001-r1'),
    poLineId: asPurchaseOrderLineId('pol-p413-001'),
    offerRef: asSupplierOfferId('off-p413-001'),
    priceListId: asPriceListId('pl-p413-001'),
    priceListRevisionId: asPriceListRevisionId('plr-p413-001'),
    asnId: asAsnId('asn-p413-001'),
    goodsReceiptId: asGoodsReceiptId('grn-p413-001'),
    goodsReceiptLineId: asGoodsReceiptLineId('grnl-p413-001'),
    inspectionId: asInspectionId('insp-p413-001'),
    acceptanceDecisionId: asAcceptanceDecisionId('acc-p413-001'),
    supplierInvoiceId: asSupplierInvoiceId('inv-p413-001'),
    supplierInvoiceLineId: asSupplierInvoiceLineId('invl-p413-001'),
    matchRunId: asInvoiceMatchRunId('match-p413-001'),
    costEvidenceId: asProcurementCostEvidenceId('pce-p413-001'),
    poApprovedAtIso: '2026-12-20T08:00:00.000Z',
    committedDeliveryAtIso: '2026-12-22T08:00:00.000Z',
    dispatchedAtIso: '2026-12-21T08:00:00.000Z',
    physicalReceivedAtIso: '2026-12-22T06:00:00.000Z',
    acceptedAtIso: '2026-12-22T10:00:00.000Z',
    recordedAtIso: '2026-12-22T11:00:00.000Z',
    offerExpiresAtIso: '2026-12-30T00:00:00.000Z',
    orderedQty: asScaledQuantity(10_000n),
    dispatchedQty: asScaledQuantity(10_000n),
    receivedQty: asScaledQuantity(10_000n),
    pendingInspectionQty: asScaledQuantity(0n),
    pendingAcceptanceQty: asScaledQuantity(0n),
    acceptedQty: asScaledQuantity(10_000n),
    rejectedQty: asScaledQuantity(0n),
    damagedQty: asScaledQuantity(0n),
    isPartialGrn: false,
    poComparableLineAmountPaisa: asPaisa(100_000n),
    invoiceLineAmountPaisa: asPaisa(100_000n),
    declaredUnitRate: makeRate('10.00'),
    invoiceMatchOutcome: 'MATCHED',
    invoiceDiscrepancies: [],
    invoiceEvidenceState: 'authoritative_supplied',
    costBridgeOutcome: 'ELIGIBLE_FOR_P39_EVIDENCE_ONLY',
    hasUnresolvedCostPolicy: false,
    provenance: {
      sourceSystem: 'distrova_p4_test',
      sourceRefId: 'src-p413-001',
      suppliedAt: '2026-12-22T11:00:00.000Z',
      suppliedBy: ACTOR_1,
      isSupplierSuppliedUntrusted: true,
      isPersistedAuditRecord: false,
    },
    ...overrides,
  };
}

function makeClaim(
  overrides: Partial<SupplierClaimEvidenceInput> = {},
): SupplierClaimEvidenceInput {
  return {
    claimId: 'claim-p413-001',
    tenantId: TENANT_A,
    warehouseId: WH_1,
    supplierId: SUP_1,
    productId: PROD_1,
    status: 'OPEN',
    discrepancyId: asDiscrepancyId('disc-p413-001'),
    creditNoteId: asCreditNoteId('cn-p413-001'),
    currency: 'PKR',
    claimedAmountPaisa: asPaisa(5_000n),
    openedAtIso: '2026-12-22T12:00:00.000Z',
    resolvedAtIso: null,
    isSuperseded: false,
    ...overrides,
  };
}

function makeRequest(
  overrides: Partial<ProcurementIntelligenceRequest> = {},
): ProcurementIntelligenceRequest {
  return {
    reportId: asProcurementReportId('rpt-p413-001'),
    locale: 'en',
    trustedTenantContext: TRUSTED_A,
    principal: PRINCIPAL_WITH_PRICE,
    warehouseAccessGrant: GRANT_WH1,
    period: {
      periodStartIso: '2026-12-01T00:00:00.000Z',
      periodEndIso: '2026-12-31T23:59:59.000Z',
      referenceTimeIso: '2026-12-24T12:00:00.000Z',
      maxEvidenceAgeMs: 7 * 86_400_000,
    },
    evidenceLines: [makeLine()],
    claims: [],
    claimsHistoryAvailable: true,
    sufficientConcentrationHistory: true,
    expiringOfferThresholdDays: 10,
    requestedBy: ACTOR_1,
    expectedSupplierByPo: { 'po-p413-001': SUP_1 },
    ...overrides,
  };
}

function getKpi(report: NonNullable<ReturnType<typeof buildProcurementIntelligenceReport>['report']>, id: ProcurementKpiId) {
  const k = report.kpis.find((x) => x.kpiId === id);
  assert.ok(k, `Missing KPI ${id}`);
  return k;
}

test('P4.13 enforces non-claims, OD-01–OD-10, computes all 12 KPIs with exact BigInt math, and preserves explicit zero vs unavailable', () => {
  assert.equal(PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION, 'p4.13.v1');
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.isReadOnlyAdvisoryOnly, true);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.isPersisted, false);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.isRealTimeData, false);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.isBaselineFabricated, false);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.isSupplierRankingAutomated, false);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.isSupplierSelectionAutomated, false);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.isAutonomousPurchaseCommitment, false);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.isAutonomousSupplierCommunication, false);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(PROCUREMENT_INTELLIGENCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(PROCUREMENT_INTELLIGENCE_INHERITED_OWNER_DECISIONS.length, 10);
  assert.ok(PROCUREMENT_INTELLIGENCE_OPEN_BLOCKERS.includes('OD_01_TO_OD_10_UNRESOLVED'));
  assert.equal(Object.keys(PROCUREMENT_KPI_DEFINITIONS).length, 12);

  // Clean baseline: exact match, explicit zeros preserved!
  const res = buildProcurementIntelligenceReport(makeRequest());
  assert.equal(res.valid, true);
  assert.equal(res.status, 'VALID_ADVISORY_ONLY');
  assert.ok(res.report !== null);
  const rpt = res.report;
  assert.equal(rpt.kpis.length, 12);
  assert.equal(rpt.rolePermissionMatrixVerified, false);
  assert.equal(rpt.isGloballyAuthoritativeDuplicateCheck, false);
  assert.equal(rpt.dir, 'ltr');

  assert.equal(getKpi(rpt, 'PO_FULFILMENT_RATE').valueState, 'COMPUTED');
  assert.equal(getKpi(rpt, 'PO_FULFILMENT_RATE').displayBasisPointsTrunc, '10000');
  assert.equal(getKpi(rpt, 'ACCEPTED_VS_ORDERED_QUANTITY').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(rpt, 'ACCEPTED_VS_ORDERED_QUANTITY').isExplicitZero, true);
  assert.equal(getKpi(rpt, 'ON_TIME_DELIVERY_RATE').valueState, 'COMPUTED');
  assert.equal(getKpi(rpt, 'SUPPLIER_DELIVERY_RELIABILITY').valueState, 'COMPUTED');
  assert.equal(getKpi(rpt, 'PARTIAL_DELIVERY_FREQUENCY').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(rpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(rpt, 'INVOICE_MATCHING_DISCREPANCY_RATE').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(rpt, 'COMPARABLE_PRICE_VARIANCE').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(rpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(rpt, 'OUTSTANDING_SUPPLIER_CLAIMS').valueState, 'EXPLICIT_ZERO');
  // Cycle time: Dec 20 08:00 -> Dec 22 10:00 = 50 exact hours
  assert.equal(getKpi(rpt, 'PROCUREMENT_CYCLE_TIME').exactNumerator, '50');
  assert.equal(getKpi(rpt, 'PROCUREMENT_CYCLE_TIME').exactDenominator, '1');
  assert.equal(getKpi(rpt, 'SUPPLIER_CONCENTRATION_EXPOSURE').valueState, 'COMPUTED');
  assert.equal(getKpi(rpt, 'SUPPLIER_CONCENTRATION_EXPOSURE').displayBasisPointsTrunc, '10000');

  // Verify deep freeze immutability
  assert.equal(Object.isFrozen(rpt), true);
  assert.equal(Object.isFrozen(rpt.kpis), true);
  assert.equal(Object.isFrozen(rpt.supplierSummaries), true);
  assert.equal(Object.isFrozen(rpt.decisionSupport), true);

  // Missing history must NEVER coerce to 0!
  const miss = buildProcurementIntelligenceReport(
    makeRequest({
      claimsHistoryAvailable: false,
      sufficientConcentrationHistory: false,
      evidenceLines: [
        makeLine({
          historyAvailable: false,
          acceptedQty: null,
          pendingInspectionQty: null,
          pendingAcceptanceQty: null,
          poComparableLineAmountPaisa: null,
          invoiceLineAmountPaisa: null,
        }),
      ],
    }),
  );
  assert.ok(miss.report !== null);
  assert.equal(getKpi(miss.report, 'OUTSTANDING_SUPPLIER_CLAIMS').valueState, 'UNAVAILABLE_MISSING_HISTORY');
  assert.equal(getKpi(miss.report, 'OUTSTANDING_SUPPLIER_CLAIMS').isExplicitZero, false);
  assert.equal(getKpi(miss.report, 'OUTSTANDING_SUPPLIER_CLAIMS').isZeroCoercedFromMissing, false);
  assert.equal(getKpi(miss.report, 'SUPPLIER_CONCENTRATION_EXPOSURE').valueState, 'UNAVAILABLE_MISSING_HISTORY');
  assert.equal(getKpi(miss.report, 'PO_FULFILMENT_RATE').valueState, 'UNAVAILABLE_MISSING_HISTORY');
});

test('Triggers all 10 alert types deterministically, separates supplier evidence tiers, isolates decision-support facts, and provides Urdu RTL labels', () => {
  const res = buildProcurementIntelligenceReport(
    makeRequest({
      locale: 'ur',
      period: {
        periodStartIso: '2026-12-01T00:00:00.000Z',
        periodEndIso: '2026-12-31T23:59:59.000Z',
        referenceTimeIso: '2026-12-24T12:00:00.000Z',
        maxEvidenceAgeMs: 86_400_000, // 1 day -> triggers stale alert on Dec 22 record
      },
      evidenceLines: [
        makeLine({
          recordId: 'ev-all-alerts-1',
          physicalReceivedAtIso: '2026-12-23T12:00:00.000Z', // late (> Dec 22 08:00)
          acceptedAtIso: '2026-12-23T14:00:00.000Z',
          receivedQty: asScaledQuantity(8_000n), // partial
          acceptedQty: asScaledQuantity(6_000n),
          rejectedQty: asScaledQuantity(1_000n),
          damagedQty: asScaledQuantity(1_000n),
          pendingInspectionQty: asScaledQuantity(500n),
          isPartialGrn: true,
          invoiceMatchOutcome: 'DISPUTED',
          invoiceDiscrepancies: ['PRICE_VARIANCE'],
          costBridgeOutcome: 'CONTRADICTORY_EVIDENCE',
          hasUnresolvedCostPolicy: true,
          recordedAtIso: '2026-12-20T00:00:00.000Z', // stale
          offerExpiresAtIso: '2026-12-28T00:00:00.000Z', // expiring within 10d
        }),
        makeLine({
          recordId: 'ev-dup-inv-2',
          supplierId: SUP_2,
          purchaseOrderId: asPurchaseOrderId('po-p413-002'),
          poLineId: asPurchaseOrderLineId('pol-p413-002'),
          supplierInvoiceId: asSupplierInvoiceId('inv-p413-002'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-p413-002'),
          currency: 'USD', // incomparable currency excluded
          invoiceMatchOutcome: 'DUPLICATE_SUSPECTED',
          invoiceDiscrepancies: ['DUPLICATE_INVOICE_SUSPICION'],
          recordedAtIso: '2026-12-24T11:00:00.000Z',
        }),
      ],
      claims: [makeClaim({ status: 'DISPUTED' })],
      expectedSupplierByPo: { 'po-p413-001': SUP_1, 'po-p413-002': SUP_2 },
    }),
  );

  assert.equal(res.valid, true);
  assert.ok(res.report !== null);
  const rpt = res.report;
  assert.equal(rpt.locale, 'ur');
  assert.equal(rpt.dir, 'rtl');

  const alertCodes = new Set(rpt.alerts.map((a) => a.code));
  const expectedCodes = Object.keys(PROCUREMENT_ALERT_LABELS);
  for (const code of expectedCodes) {
    assert.ok(alertCodes.has(code as keyof typeof PROCUREMENT_ALERT_LABELS), `Expected alert ${code}`);
  }
  for (const a of rpt.alerts) {
    assert.equal(a.triggersMutation, false);
    assert.equal(a.triggersSupplierCommunication, false);
    assert.equal(a.presentation.dir, 'rtl');
    assert.ok(a.label.ur.length > 0 && a.label.en.length > 0);
    assert.ok(a.recommendedHumanReview.ur.length > 0);
  }

  // Supplier summaries strictly segregated, zero auto-ranking
  assert.equal(rpt.supplierSummaries.length, 2);
  for (const s of rpt.supplierSummaries) {
    assert.equal(s.isAutomaticRanking, false);
    assert.equal(s.isAutomaticSupplierSelection, false);
    assert.equal(s.rankingPolicyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  }

  // Incomparable USD line excluded from comparable supplier comparisons
  assert.equal(rpt.decisionSupport.incomparableExcludedCount, 2);
  assert.equal(rpt.decisionSupport.generatesAutonomousCommitment, false);
  assert.ok(rpt.decisionSupport.verifiedFacts.length > 0);
  assert.ok(rpt.decisionSupport.derivedCalculations.length > 0);
  assert.ok(rpt.decisionSupport.assumptions.length > 0);
  assert.ok(rpt.decisionSupport.unavailableEvidence.length > 0);

  // Every KPI and value-state label has both EN and UR copy
  for (const kpiId of Object.keys(PROCUREMENT_KPI_LABELS) as ProcurementKpiId[]) {
    assert.ok(PROCUREMENT_KPI_LABELS[kpiId].en.length > 0);
    assert.ok(PROCUREMENT_KPI_LABELS[kpiId].ur.length > 0);
  }
  for (const state of Object.keys(PROCUREMENT_VALUE_STATE_LABELS) as (keyof typeof PROCUREMENT_VALUE_STATE_LABELS)[]) {
    assert.ok(PROCUREMENT_VALUE_STATE_LABELS[state].en.length > 0);
    assert.ok(PROCUREMENT_VALUE_STATE_LABELS[state].ur.length > 0);
  }
});

test('Rejects adversarial tenant/WH/spoof/mismatch/duplicate/timestamp/overflow/PII/__proto__ attacks, redacts unauthorized prices, and guarantees 10x determinism', () => {
  // 1. Untrusted tenant header
  assert.equal(
    buildProcurementIntelligenceReport(makeRequest({ trustedTenantContext: UNTRUSTED_A })).status,
    'BLOCKED',
  );

  // 2. Cross-tenant & unauthorized warehouse (MW-GAP-10)
  assert.equal(
    buildProcurementIntelligenceReport(makeRequest({ evidenceLines: [makeLine({ tenantId: TENANT_B })] })).status,
    'BLOCKED',
  );
  assert.equal(
    buildProcurementIntelligenceReport(makeRequest({ evidenceLines: [makeLine({ warehouseId: WH_2 })] })).status,
    'BLOCKED',
  );

  // 3. Cross-domain reference spoofing (PO bound to different supplier)
  const spoof = buildProcurementIntelligenceReport(
    makeRequest({ expectedSupplierByPo: { 'po-p413-001': SUP_2 } }),
  );
  assert.equal(spoof.status, 'BLOCKED');
  assert.ok(spoof.findings.some((f) => f.code === ProcurementIntelligenceErrorCode.CrossDomainReferenceSpoofing));

  // 4. Supplier / product / unit mismatch on shared PO line
  const baseLine = makeLine();
  const prodMismatch = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        baseLine,
        makeLine({ recordId: 'ev-bad-prod', productId: asProductId('prod-other') }),
      ],
    }),
  );
  assert.equal(prodMismatch.status, 'INVALID');
  assert.ok(prodMismatch.findings.some((f) => f.code === ProcurementIntelligenceErrorCode.ProductMismatch));

  const unitMismatch = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        baseLine,
        makeLine({ recordId: 'ev-bad-unit', baseUnitId: UNIT_2 }),
      ],
    }),
  );
  assert.equal(unitMismatch.status, 'INVALID');
  assert.ok(unitMismatch.findings.some((f) => f.code === ProcurementIntelligenceErrorCode.UnitMismatch));

  // 5. Duplicate source evidence & superseded exclusion
  const dup = buildProcurementIntelligenceReport(makeRequest({ evidenceLines: [baseLine, baseLine] }));
  assert.equal(dup.status, 'INVALID');
  assert.ok(dup.findings.some((f) => f.code === ProcurementIntelligenceErrorCode.DuplicateSourceEvidence));

  const sup = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        baseLine,
        makeLine({ recordId: 'ev-superseded', isSuperseded: true, orderedQty: asScaledQuantity(999_000n) }),
      ],
    }),
  );
  assert.equal(sup.valid, true);
  assert.equal(getKpi(sup.report!, 'PO_FULFILMENT_RATE').exactDenominator, '10000');

  // 6. Contradictory timestamps
  const badTs = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        makeLine({
          physicalReceivedAtIso: '2026-12-22T10:00:00.000Z',
          acceptedAtIso: '2026-12-22T09:00:00.000Z',
        }),
      ],
    }),
  );
  assert.equal(badTs.status, 'INVALID');
  assert.ok(badTs.findings.some((f) => f.code === ProcurementIntelligenceErrorCode.ContradictoryTimestamp));

  // 7. Unauthorized sensitive price redaction
  const noPrice = buildProcurementIntelligenceReport(makeRequest({ principal: PRINCIPAL_NO_PRICE }));
  assert.ok(noPrice.report !== null);
  assert.equal(noPrice.report.priceVisibility.priceFieldsVisible, false);
  assert.equal(noPrice.report.priceVisibility.status, 'REDACTED_MISSING_PERMISSION');
  assert.equal(getKpi(noPrice.report, 'COMPARABLE_PRICE_VARIANCE').valueState, 'BLOCKED_UNAUTHORIZED');
  assert.equal(getKpi(noPrice.report, 'SUPPLIER_CONCENTRATION_EXPOSURE').valueState, 'BLOCKED_UNAUTHORIZED');
  assert.equal(noPrice.report.supplierSummaries[0].financiallyMatchedEvidence.comparableMatchedAmountPaisa, null);
  assert.equal(noPrice.report.decisionSupport.comparableSupplierComparisons[0].invoiceMatchedTotalPaisa, null);

  // AI read-only visibility still leaves rolePermissionMatrixVerified=false
  const aiVis = evaluateProcurementPriceVisibility(PRINCIPAL_AI, TRUSTED_A);
  assert.equal(aiVis.rolePermissionMatrixVerified, false);

  // 8. Overflow bounds
  assert.equal(
    buildProcurementIntelligenceReport(
      makeRequest({ evidenceLines: [makeLine({ invoiceLineAmountPaisa: asPaisa(MAX_COST_PAISA + 1n) })] }),
    ).status,
    'INVALID',
  );
  assert.equal(
    buildProcurementIntelligenceReport(
      makeRequest({ evidenceLines: [makeLine({ orderedQty: asScaledQuantity(MAX_INVENTORY_SCALED_QUANTITY + 1n) })] }),
    ).status,
    'INVALID',
  );

  // 9. Prototype pollution, circular reference, disallowed PII
  const polluted: Record<string, unknown> = {};
  Object.defineProperty(polluted, '__proto__', { value: { polluted: true }, enumerable: true });
  assert.ok(
    detectProcurementIntelligenceHostileInput(polluted).some(
      (f) => f.code === ProcurementIntelligenceErrorCode.PrototypePollutionKey,
    ),
  );
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.ok(detectProcurementIntelligenceHostileInput(circular).length > 0);
  assert.ok(
    detectProcurementIntelligenceHostileInput({ cnic: '12345-1234567-1' }).some(
      (f) => f.code === ProcurementIntelligenceErrorCode.DisallowedPiiField,
    ),
  );

  // 10. Determinism (10x byte-identical)
  const req = makeRequest();
  const baseline = serializeProcurementIntelligenceDeterministically(buildProcurementIntelligenceReport(req));
  for (let i = 0; i < 10; i += 1) {
    assert.equal(
      serializeProcurementIntelligenceDeterministically(buildProcurementIntelligenceReport(req)),
      baseline,
    );
  }
});

test('P414-F02 excludes UNRESOLVED_POLICY_REQUIRED and BLOCKED_MISSING_EVIDENCE consistently across KPIs, comparisons, and supplier summaries', () => {
  // 1. Only UNRESOLVED_POLICY_REQUIRED and BLOCKED_MISSING_EVIDENCE lines (with non-null PKR amounts)
  //    Must NOT enter any comparable-spend output and must NEVER coerce to explicit zero.
  const onlyIneligible = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        makeLine({
          recordId: 'ev-f02-unresolved',
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f02-1'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f02-1'),
          invoiceMatchOutcome: 'UNRESOLVED_POLICY_REQUIRED',
          poComparableLineAmountPaisa: asPaisa(50_000n),
          invoiceLineAmountPaisa: asPaisa(55_000n),
        }),
        makeLine({
          recordId: 'ev-f02-blocked',
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f02-2'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f02-2'),
          invoiceMatchOutcome: 'BLOCKED_MISSING_EVIDENCE',
          poComparableLineAmountPaisa: asPaisa(70_000n),
          invoiceLineAmountPaisa: asPaisa(70_000n),
        }),
      ],
    }),
  );
  assert.equal(onlyIneligible.valid, true);
  assert.ok(onlyIneligible.report !== null);
  const inelRpt = onlyIneligible.report;

  const inelVar = getKpi(inelRpt, 'COMPARABLE_PRICE_VARIANCE');
  assert.equal(inelVar.valueState, 'UNAVAILABLE_MISSING_HISTORY');
  assert.equal(inelVar.isExplicitZero, false);
  assert.equal(inelVar.isZeroCoercedFromMissing, false);
  assert.equal(inelVar.exactNumerator, null);
  assert.equal(inelVar.exactDenominator, null);

  const inelConc = getKpi(inelRpt, 'SUPPLIER_CONCENTRATION_EXPOSURE');
  assert.equal(inelConc.valueState, 'UNAVAILABLE_MISSING_HISTORY');
  assert.equal(inelConc.isExplicitZero, false);
  assert.equal(inelConc.isZeroCoercedFromMissing, false);

  assert.equal(inelRpt.decisionSupport.comparableSupplierComparisons.length, 0);
  assert.equal(inelRpt.decisionSupport.incomparableExcludedCount, 2);

  assert.equal(inelRpt.supplierSummaries.length, 1);
  assert.equal(inelRpt.supplierSummaries[0].financiallyMatchedEvidence.comparableMatchedAmountPaisa, null);
  assert.equal(inelRpt.supplierSummaries[0].financiallyMatchedEvidence.comparablePriceVariancePaisa, null);

  // 2. Mixed batch: one valid MATCHED line (with non-zero variance) + UNRESOLVED_POLICY_REQUIRED + BLOCKED_MISSING_EVIDENCE
  //    KPI, decision-support comparisons, and supplier summary must agree identically on eligible totals.
  const mixedRes = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        makeLine({
          recordId: 'ev-f02-valid',
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f02-ok'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f02-ok'),
          invoiceMatchOutcome: 'MATCHED',
          poComparableLineAmountPaisa: asPaisa(100_000n),
          invoiceLineAmountPaisa: asPaisa(105_000n),
        }),
        makeLine({
          recordId: 'ev-f02-mix-unresolved',
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f02-u'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f02-u'),
          invoiceMatchOutcome: 'UNRESOLVED_POLICY_REQUIRED',
          poComparableLineAmountPaisa: asPaisa(200_000n),
          invoiceLineAmountPaisa: asPaisa(260_000n),
        }),
        makeLine({
          recordId: 'ev-f02-mix-blocked',
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f02-b'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f02-b'),
          invoiceMatchOutcome: 'BLOCKED_MISSING_EVIDENCE',
          poComparableLineAmountPaisa: asPaisa(300_000n),
          invoiceLineAmountPaisa: asPaisa(300_000n),
        }),
      ],
    }),
  );
  assert.equal(mixedRes.valid, true);
  assert.ok(mixedRes.report !== null);
  const mixRpt = mixedRes.report;

  const mixVar = getKpi(mixRpt, 'COMPARABLE_PRICE_VARIANCE');
  assert.equal(mixVar.valueState, 'COMPUTED');
  assert.equal(mixVar.exactNumerator, '5000');
  assert.equal(mixVar.exactDenominator, '100000');
  assert.equal(mixVar.completeness, 'PARTIAL');
  assert.ok(mixVar.sourceRefs.includes('ev-f02-valid'));
  assert.ok(mixVar.sourceRefs.includes('ev-f02-mix-unresolved'));
  assert.ok(mixVar.sourceRefs.includes('ev-f02-mix-blocked'));

  const mixConc = getKpi(mixRpt, 'SUPPLIER_CONCENTRATION_EXPOSURE');
  assert.equal(mixConc.valueState, 'COMPUTED');
  assert.equal(mixConc.exactNumerator, '105000');
  assert.equal(mixConc.exactDenominator, '105000');
  assert.equal(mixConc.completeness, 'PARTIAL');

  assert.equal(mixRpt.decisionSupport.incomparableExcludedCount, 2);
  assert.equal(mixRpt.decisionSupport.comparableSupplierComparisons.length, 1);
  const cmpRow = mixRpt.decisionSupport.comparableSupplierComparisons[0];
  assert.equal(cmpRow.comparableLineCount, 1);
  assert.equal(cmpRow.poComparableTotalPaisa, '100000');
  assert.equal(cmpRow.invoiceMatchedTotalPaisa, '105000');
  assert.equal(cmpRow.variancePaisa, '5000');

  const supFin = mixRpt.supplierSummaries[0].financiallyMatchedEvidence;
  assert.equal(supFin.comparableMatchedAmountPaisa, '105000');
  assert.equal(supFin.comparablePriceVariancePaisa, '5000');
  assert.equal(supFin.comparableMatchedAmountPaisa, cmpRow.invoiceMatchedTotalPaisa);
  assert.equal(supFin.comparablePriceVariancePaisa, cmpRow.variancePaisa);

  // 3. Explicit zero variance on valid MATCHED line remains EXPLICIT_ZERO even alongside blocked/unresolved rows
  const zeroMix = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        makeLine({
          recordId: 'ev-f02-zero-ok',
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f02-z1'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f02-z1'),
          invoiceMatchOutcome: 'MATCHED',
          poComparableLineAmountPaisa: asPaisa(100_000n),
          invoiceLineAmountPaisa: asPaisa(100_000n),
        }),
        makeLine({
          recordId: 'ev-f02-zero-unresolved',
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f02-z2'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f02-z2'),
          invoiceMatchOutcome: 'UNRESOLVED_POLICY_REQUIRED',
          poComparableLineAmountPaisa: asPaisa(50_000n),
          invoiceLineAmountPaisa: asPaisa(80_000n),
        }),
      ],
    }),
  );
  assert.equal(zeroMix.valid, true);
  const zRpt = zeroMix.report!;
  assert.equal(getKpi(zRpt, 'COMPARABLE_PRICE_VARIANCE').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(zRpt, 'COMPARABLE_PRICE_VARIANCE').isExplicitZero, true);
  assert.equal(getKpi(zRpt, 'COMPARABLE_PRICE_VARIANCE').exactNumerator, '0');
  assert.equal(zRpt.supplierSummaries[0].financiallyMatchedEvidence.comparableMatchedAmountPaisa, '100000');
  assert.equal(zRpt.supplierSummaries[0].financiallyMatchedEvidence.comparablePriceVariancePaisa, '0');
  assert.equal(zRpt.decisionSupport.incomparableExcludedCount, 1);
  assert.equal(Object.isFrozen(zRpt), true);
});

test('P414-F05 enforces consistent partial-null evidence semantics and completeness parity across KPIs and supplier summaries', () => {
  // 1. Explicit zero with complete evidence -> EXPLICIT_ZERO + COMPLETE on both paths
  const zeroComplete = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        makeLine({
          recordId: 'ev-f05-zero-complete',
          acceptedQty: asScaledQuantity(10_000n),
          rejectedQty: asScaledQuantity(0n),
          damagedQty: asScaledQuantity(0n),
          pendingInspectionQty: asScaledQuantity(0n),
          pendingAcceptanceQty: asScaledQuantity(0n),
        }),
      ],
    }),
  );
  assert.equal(zeroComplete.valid, true);
  const zcRpt = zeroComplete.report!;
  assert.equal(getKpi(zcRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(zcRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').isExplicitZero, true);
  assert.equal(getKpi(zcRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').completeness, 'COMPLETE');
  assert.equal(getKpi(zcRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').exactNumerator, '0');
  assert.equal(getKpi(zcRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').exactDenominator, '10000');
  assert.equal(getKpi(zcRpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY').valueState, 'EXPLICIT_ZERO');
  assert.equal(getKpi(zcRpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY').completeness, 'COMPLETE');
  assert.equal(getKpi(zcRpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY').exactNumerator, '0');
  const zcAcc = zcRpt.supplierSummaries[0].acceptedEvidence;
  assert.equal(zcAcc.totalRejectedQty, '0');
  assert.equal(zcAcc.totalDamagedQty, '0');
  assert.equal(zcAcc.inspectionEvidenceCompleteness, 'COMPLETE');
  assert.equal(zcAcc.pendingInspectionAcceptanceQty, '0');
  assert.equal(zcAcc.pendingEvidenceCompleteness, 'COMPLETE');

  // 2. Partial-null cases: missing rejected, missing damaged, both missing, partial-null pending
  const partialCases: readonly {
    label: string;
    line: Partial<ProcurementEvidenceLineInput>;
    expectedRej: string | null;
    expectedDmg: string | null;
  }[] = [
    {
      label: 'missing rejectedQty',
      line: {
        acceptedQty: asScaledQuantity(10_000n),
        rejectedQty: null,
        damagedQty: asScaledQuantity(0n),
        pendingInspectionQty: asScaledQuantity(0n),
        pendingAcceptanceQty: null,
      },
      expectedRej: null,
      expectedDmg: '0',
    },
    {
      label: 'missing damagedQty',
      line: {
        acceptedQty: asScaledQuantity(10_000n),
        rejectedQty: asScaledQuantity(500n),
        damagedQty: null,
        pendingInspectionQty: null,
        pendingAcceptanceQty: asScaledQuantity(200n),
      },
      expectedRej: '500',
      expectedDmg: null,
    },
    {
      label: 'both rejectedQty and damagedQty missing (original R2 repro)',
      line: {
        acceptedQty: asScaledQuantity(10_000n),
        rejectedQty: null,
        damagedQty: null,
        pendingInspectionQty: asScaledQuantity(0n),
        pendingAcceptanceQty: null,
      },
      expectedRej: null,
      expectedDmg: null,
    },
    {
      label: 'all three inspection fields and both pending fields missing',
      line: {
        acceptedQty: null,
        rejectedQty: null,
        damagedQty: null,
        pendingInspectionQty: null,
        pendingAcceptanceQty: null,
      },
      expectedRej: null,
      expectedDmg: null,
    },
  ];

  for (const tc of partialCases) {
    const r = buildProcurementIntelligenceReport(
      makeRequest({
        evidenceLines: [makeLine({ recordId: `ev-f05-${tc.label}`, ...tc.line })],
      }),
    );
    assert.equal(r.valid, true, tc.label);
    const rpt = r.report!;
    const rdKpi = getKpi(rpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE');
    assert.equal(rdKpi.valueState, 'UNAVAILABLE_MISSING_HISTORY', tc.label);
    assert.equal(rdKpi.isExplicitZero, false, tc.label);
    assert.equal(rdKpi.isZeroCoercedFromMissing, false, tc.label);
    assert.equal(rdKpi.completeness, 'UNAVAILABLE', tc.label);
    assert.equal(rdKpi.exactNumerator, null, tc.label);
    assert.equal(rdKpi.exactDenominator, null, tc.label);

    const pndKpi = getKpi(rpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY');
    assert.equal(pndKpi.valueState, 'UNAVAILABLE_MISSING_HISTORY', tc.label);
    assert.equal(pndKpi.isExplicitZero, false, tc.label);
    assert.equal(pndKpi.completeness, 'UNAVAILABLE', tc.label);
    assert.equal(pndKpi.exactNumerator, null, tc.label);

    const supAcc = rpt.supplierSummaries[0].acceptedEvidence;
    assert.equal(supAcc.totalRejectedQty, tc.expectedRej, tc.label);
    assert.equal(supAcc.totalDamagedQty, tc.expectedDmg, tc.label);
    assert.equal(supAcc.inspectionEvidenceCompleteness, rdKpi.completeness, tc.label);
    assert.equal(supAcc.pendingInspectionAcceptanceQty, null, tc.label);
    assert.equal(supAcc.pendingEvidenceCompleteness, pndKpi.completeness, tc.label);
  }

  // 3. Complete non-zero quantities -> COMPUTED + COMPLETE, separate rejected/damaged preserved
  const nonZero = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        makeLine({
          recordId: 'ev-f05-nonzero',
          acceptedQty: asScaledQuantity(8_000n),
          rejectedQty: asScaledQuantity(1_250n),
          damagedQty: asScaledQuantity(750n),
          pendingInspectionQty: asScaledQuantity(300n),
          pendingAcceptanceQty: asScaledQuantity(200n),
        }),
      ],
    }),
  );
  assert.equal(nonZero.valid, true);
  const nzRpt = nonZero.report!;
  const nzRd = getKpi(nzRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE');
  assert.equal(nzRd.valueState, 'COMPUTED');
  assert.equal(nzRd.completeness, 'COMPLETE');
  assert.equal(nzRd.exactNumerator, '2000');
  assert.equal(nzRd.exactDenominator, '10000');
  assert.equal(nzRd.displayBasisPointsTrunc, '2000');
  const nzPnd = getKpi(nzRpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY');
  assert.equal(nzPnd.valueState, 'COMPUTED');
  assert.equal(nzPnd.completeness, 'COMPLETE');
  assert.equal(nzPnd.exactNumerator, '500');
  const nzAcc = nzRpt.supplierSummaries[0].acceptedEvidence;
  assert.equal(nzAcc.totalRejectedQty, '1250');
  assert.equal(nzAcc.totalDamagedQty, '750');
  assert.equal(nzAcc.inspectionEvidenceCompleteness, 'COMPLETE');
  assert.equal(nzAcc.pendingInspectionAcceptanceQty, '500');
  assert.equal(nzAcc.pendingEvidenceCompleteness, 'COMPLETE');

  // 4. Mixed supplier evidence completeness: SUP_1 complete, SUP_2 partial-null
  //    Global KPIs must report PARTIAL and compute ONLY from complete SUP_1 line.
  const mixedSuppliers = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [
        makeLine({
          recordId: 'ev-f05-mix-sup1',
          supplierId: SUP_1,
          purchaseOrderId: asPurchaseOrderId('po-f05-1'),
          poLineId: asPurchaseOrderLineId('pol-f05-1'),
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f05-1'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f05-1'),
          acceptedQty: asScaledQuantity(9_000n),
          rejectedQty: asScaledQuantity(600n),
          damagedQty: asScaledQuantity(400n),
          pendingInspectionQty: asScaledQuantity(100n),
          pendingAcceptanceQty: asScaledQuantity(50n),
        }),
        makeLine({
          recordId: 'ev-f05-mix-sup2',
          supplierId: SUP_2,
          purchaseOrderId: asPurchaseOrderId('po-f05-2'),
          poLineId: asPurchaseOrderLineId('pol-f05-2'),
          goodsReceiptLineId: asGoodsReceiptLineId('grnl-f05-2'),
          supplierInvoiceLineId: asSupplierInvoiceLineId('invl-f05-2'),
          acceptedQty: asScaledQuantity(5_000n),
          rejectedQty: null,
          damagedQty: asScaledQuantity(250n),
          pendingInspectionQty: asScaledQuantity(400n),
          pendingAcceptanceQty: null,
        }),
      ],
      expectedSupplierByPo: { 'po-f05-1': SUP_1, 'po-f05-2': SUP_2 },
    }),
  );
  assert.equal(mixedSuppliers.valid, true);
  const msRpt = mixedSuppliers.report!;
  assert.equal(getKpi(msRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').valueState, 'COMPUTED');
  assert.equal(getKpi(msRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').completeness, 'PARTIAL');
  assert.equal(getKpi(msRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').exactNumerator, '1000');
  assert.equal(getKpi(msRpt, 'REJECTION_DAMAGE_DISCREPANCY_RATE').exactDenominator, '10000');
  assert.equal(getKpi(msRpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY').valueState, 'COMPUTED');
  assert.equal(getKpi(msRpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY').completeness, 'PARTIAL');
  assert.equal(getKpi(msRpt, 'PENDING_INSPECTION_ACCEPTANCE_QTY').exactNumerator, '150');

  const s1 = msRpt.supplierSummaries.find((s) => s.supplierId === SUP_1)!;
  const s2 = msRpt.supplierSummaries.find((s) => s.supplierId === SUP_2)!;
  assert.equal(s1.acceptedEvidence.inspectionEvidenceCompleteness, 'COMPLETE');
  assert.equal(s1.acceptedEvidence.pendingEvidenceCompleteness, 'COMPLETE');
  assert.equal(s1.acceptedEvidence.totalRejectedQty, '600');
  assert.equal(s1.acceptedEvidence.totalDamagedQty, '400');
  assert.equal(s1.acceptedEvidence.pendingInspectionAcceptanceQty, '150');
  assert.equal(s2.acceptedEvidence.inspectionEvidenceCompleteness, 'UNAVAILABLE');
  assert.equal(s2.acceptedEvidence.pendingEvidenceCompleteness, 'UNAVAILABLE');
  assert.equal(s2.acceptedEvidence.totalRejectedQty, null);
  assert.equal(s2.acceptedEvidence.totalDamagedQty, '250');
  assert.equal(s2.acceptedEvidence.pendingInspectionAcceptanceQty, null);

  // 5. Invalid/negative quantity still fails closed
  const invalidNeg = buildProcurementIntelligenceReport(
    makeRequest({
      evidenceLines: [makeLine({ recordId: 'ev-f05-neg', rejectedQty: asScaledQuantity(-1n) })],
    }),
  );
  assert.equal(invalidNeg.valid, false);
  assert.equal(invalidNeg.status, 'INVALID');
  assert.equal(invalidNeg.report, null);

  // 6. Frozen input & determinism check
  const frozenReq = Object.freeze(
    makeRequest({
      evidenceLines: Object.freeze([
        Object.freeze(
          makeLine({
            recordId: 'ev-f05-frozen',
            acceptedQty: asScaledQuantity(10_000n),
            rejectedQty: null,
            damagedQty: asScaledQuantity(0n),
            pendingInspectionQty: asScaledQuantity(0n),
            pendingAcceptanceQty: null,
          }),
        ),
      ]),
    }),
  );
  const first = buildProcurementIntelligenceReport(frozenReq);
  const second = buildProcurementIntelligenceReport(frozenReq);
  assert.equal(Object.isFrozen(first.report), true);
  assert.equal(Object.isFrozen(first.report?.supplierSummaries[0].acceptedEvidence), true);
  assert.equal(
    serializeProcurementIntelligenceDeterministically(first),
    serializeProcurementIntelligenceDeterministically(second),
  );
});


