/**
 * DISTROVA — P4.4 Adversarial Test Suite
 * Pure Supplier Offers, Price Lists, Schemes & Lead-Time Contracts (`p4.4.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove persistence, concurrency safety, accounting correctness,
 * live tracking, calibrated predictions, or production authorization.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { asProductId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId, UnitDimension } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import { CostEvidenceAvailabilityState } from '../src/shared/costEvidenceContracts.ts';
import { paisaFromInteger, RoundingMode } from '../src/shared/money.ts';
import { asApprovalId, asSupplierOfferId } from '../src/shared/procurementContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { TenantContext } from '../src/shared/security.ts';
import {
  COMMERCIAL_INHERITED_OWNER_DECISIONS,
  COMMERCIAL_OFFER_CONTRACT_VERSION,
  COMMERCIAL_OFFER_NON_CLAIMS,
  CommercialOfferErrorCode,
  SchemeKind,
  SupplierOfferLifecycleStatus,
  asLeadTimeEvidenceId,
  asPriceListId,
  asPriceListRevisionId,
  asSchemeApplicationId,
  asSchemeRuleId,
  type CommercialPriceCompositionInput,
  type LeadTimeCommitmentRecord,
  type SchemeApplicationRecord,
  type SupplierCommercialOfferRecord,
  type SupplierPriceListRecord,
  type SupplierSchemeRuleRecord,
} from '../src/shared/supplierCommercialOfferContracts.ts';
import {
  detectCommercialHostileInput,
  serializeCommercialDeterministically,
  validateCommercialPriceComposition,
  validateLeadTimeCommitmentRecord,
  validateSchemeRulesAndApplications,
  validateSupplierCommercialOffer,
  validateSupplierPriceListRecords,
  validateTieredQuantityPricing,
} from '../src/shared/supplierCommercialOfferValidators.ts';
import type { SuppliedEvidenceProvenance } from '../src/shared/supplierIdentityContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const SUP_1 = 'sup-001' as SupplierId;
const SUP_2 = 'sup-002' as SupplierId;
const PROD_1 = asProductId('prod-001');
const PROD_2 = asProductId('prod-002');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_CTN = asUnitId('unit-ctn');
const WH_A1 = asWarehouseId('WH-A1');
const WH_A2 = asWarehouseId('WH-A2');
const PL_1 = asPriceListId('pl-001');
const PL_REV_1 = asPriceListRevisionId('pl-rev-1');
const PL_REV_2 = asPriceListRevisionId('pl-rev-2');
const OFF_1 = asSupplierOfferId('off-001');
const SCH_1 = asSchemeRuleId('sch-001');
const SCH_2 = asSchemeRuleId('sch-002');
const BIZ_DATE = '2026-12-24';

function makeProv(): SuppliedEvidenceProvenance {
  return Object.freeze({
    sourceSystem: 'supplier_price_sheet',
    sourceRefId: 'sheet-2026-12',
    suppliedAt: '2026-12-24T08:00:00Z',
    suppliedBy: 'actor-buyer-1',
    isSupplierSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  });
}

function makeCtx(tenantId = TENANT_A, source: TenantContext['source'] = 'auth_token'): TenantContext {
  return Object.freeze({
    tenantId,
    isolationMode: 'strict_row_scoped',
    source,
  });
}

function resolvedPolicy<T>(decisionId: 'OD-03' | 'OD-04' | 'OD-05' | 'OD-06', value: T) {
  return Object.freeze({
    decisionId,
    resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
    value,
    signOffEvidenceRef: 'owner-signoff-001',
  });
}

function unresolvedPolicy(decisionId: 'OD-03' | 'OD-04' | 'OD-05' | 'OD-06') {
  return Object.freeze({
    decisionId,
    resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED' as const,
    value: null,
    signOffEvidenceRef: null,
  });
}

function makeOffer(overrides: Partial<SupplierCommercialOfferRecord> = {}): SupplierCommercialOfferRecord {
  return Object.freeze({
    offerId: OFF_1,
    tenantId: TENANT_A,
    supplierId: SUP_1,
    productId: PROD_1,
    warehouseId: WH_A1,
    baseUnitId: UNIT_EA,
    productMappingRef: null,
    priceListId: PL_1,
    priceListRevisionId: PL_REV_1,
    currency: 'PKR',
    levelPrices: Object.freeze([
      Object.freeze({
        level: 'carton' as const,
        unitId: UNIT_CTN,
        packagingId: null,
        unitDimension: UnitDimension.Count,
        baseQtyPerLevel: { numerator: '12', denominator: '1' },
        exactProductRequired: true,
        roundingMode: null,
        pricePaisa: paisaFromInteger(120_000n),
        exactUnitRate: null,
        currency: 'PKR',
      }),
    ]),
    moqConstraint: Object.freeze({
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      minimumOrderQty: asScaledQuantity(24_000n),
      packMultipleQty: asScaledQuantity(12_000n),
      allowBelowMoqOverrideRef: null,
    }),
    tierPricing: Object.freeze([]),
    effectiveWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: '2027-12-31' }),
    status: SupplierOfferLifecycleStatus.Active,
    provenance: makeProv(),
    fxPolicyRef: null,
    unitCostPrecisionPolicyRef: resolvedPolicy('OD-03', 'FIXED_SCALE_2'),
    isOfferExecutionAuthority: false as const,
    ...overrides,
  });
}

function makePriceList(overrides: Partial<SupplierPriceListRecord> = {}): SupplierPriceListRecord {
  return Object.freeze({
    priceListId: PL_1,
    revisionId: PL_REV_1,
    revisionNumber: 1,
    supersededRevisionId: null,
    tenantId: TENANT_A,
    supplierId: SUP_1,
    currency: 'PKR',
    status: SupplierOfferLifecycleStatus.Active,
    effectiveWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: '2026-12-31' }),
    provenance: makeProv(),
    isAuthoritativeMaster: false as const,
    ...overrides,
  });
}

function makeSchemeRule(overrides: Partial<SupplierSchemeRuleRecord> = {}): SupplierSchemeRuleRecord {
  return Object.freeze({
    schemeRuleId: SCH_1,
    tenantId: TENANT_A,
    supplierId: SUP_1,
    eligibleProductIds: Object.freeze([PROD_1]),
    kind: SchemeKind.BuyXGetY,
    effectiveWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: '2027-12-31' }),
    triggerMinBaseQty: asScaledQuantity(10_000n),
    freeBaseQtyPerTrigger: asScaledQuantity(1_000n),
    maxFreeBaseQtyCap: asScaledQuantity(3_000n),
    fixedDiscountPaisa: null,
    percentageDiscountRate: null,
    stackingPolicy: Object.freeze({
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      mode: 'EXCLUSIVE_SINGLE_MANUAL' as const,
      exclusivityGroupKey: null,
      signOffEvidenceRef: 'owner-signoff-002',
    }),
    freeGoodsCostAllocationPolicyRef: resolvedPolicy('OD-05', 'SEPARATE_ZERO_COST_LAYER'),
    approvedByRef: asApprovalId('appr-001'),
    provenance: makeProv(),
    ...overrides,
  });
}

function makeSchemeApp(overrides: Partial<SchemeApplicationRecord> = {}): SchemeApplicationRecord {
  return Object.freeze({
    applicationId: asSchemeApplicationId('app-001'),
    tenantId: TENANT_A,
    supplierId: SUP_1,
    offerId: OFF_1,
    schemeRuleId: SCH_1,
    productId: PROD_1,
    purchasedBaseQty: asScaledQuantity(20_000n),
    claimedFreeBaseQty: asScaledQuantity(2_000n),
    acceptedBaseQty: asScaledQuantity(20_000n),
    rejectedBaseQty: asScaledQuantity(0n),
    discountAmountPaisa: paisaFromInteger(0n),
    approvalRef: asApprovalId('appr-001'),
    treatsFreeGoodsAsPaidInventory: false as const,
    costAllocationPolicyRef: resolvedPolicy('OD-05', 'SEPARATE_ZERO_COST_LAYER'),
    ...overrides,
  });
}

function makeComposition(
  overrides: Partial<CommercialPriceCompositionInput> = {},
): CommercialPriceCompositionInput {
  return Object.freeze({
    tenantId: TENANT_A,
    supplierId: SUP_1,
    offerId: OFF_1,
    currency: 'PKR',
    basePricePaisa: paisaFromInteger(100_000n),
    lineDiscountPaisa: paisaFromInteger(5_000n),
    schemeBenefitPaisa: paisaFromInteger(2_000n),
    freightCharges: Object.freeze([
      Object.freeze({
        chargeRef: 'fr-1',
        currency: 'PKR',
        amountPaisa: paisaFromInteger(3_000n),
        allocationPolicyRef: resolvedPolicy('OD-04', 'LINE_TOTAL'),
      }),
    ]),
    taxLines: Object.freeze([]),
    taxEvidenceState: CostEvidenceAvailabilityState.Present,
    otherCharges: Object.freeze([]),
    expectedPayablePaisa: paisaFromInteger(96_000n),
    discountOrderingPolicyRef: resolvedPolicy('OD-03', 'LINE_THEN_SCHEME'),
    taxInclusionPolicyRef: resolvedPolicy('OD-06', 'TAX_EXCLUSIVE'),
    freightAllocationPolicyRef: resolvedPolicy('OD-04', 'LINE_TOTAL'),
    freeGoodsAllocationPolicyRef: resolvedPolicy('OD-05', 'SEPARATE_ZERO_COST_LAYER'),
    roundingPolicyRef: resolvedPolicy('OD-03', RoundingMode.HalfUp),
    isInvoiceOrGlAuthority: false as const,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// 1. Non-Claims & Offer / Price-List Boundaries
// ---------------------------------------------------------------------------

test('P4.4 enforces non-claims, OD-01–OD-10 preservation, and valid baseline offer', () => {
  assert.equal(COMMERCIAL_OFFER_CONTRACT_VERSION, 'p4.4.v1');
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.isPersisted, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.isValuationOrCostingAuthority, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.isInvoiceOrApAuthority, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.canSelectSupplierAutomatically, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.canApplyUnapprovedScheme, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.canCommitPurchaseOrder, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.isCalibratedPrediction, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.isLiveDeliveryTracking, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(COMMERCIAL_OFFER_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(COMMERCIAL_INHERITED_OWNER_DECISIONS.length, 10);

  const ok = validateSupplierCommercialOffer({
    offer: makeOffer(),
    expectedTenantId: TENANT_A,
    tenantContext: makeCtx(),
    businessDate: BIZ_DATE,
    orderQtyBaseUnits: asScaledQuantity(24_000n),
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.status, 'VALID');
});

// ---------------------------------------------------------------------------
// 2. Price-List Overlap, Expiry, Fractional Pack, MOQ & Cross-Boundary
// ---------------------------------------------------------------------------

test('Rejects overlapping price lists, expired offers, fractional pack drift, MOQ/multiple violations, and cross-entity mismatches', () => {
  const overlap = validateSupplierPriceListRecords(
    [
      makePriceList({ revisionId: PL_REV_1, effectiveWindow: { validFrom: '2026-01-01', validUntil: '2026-06-30' } }),
      makePriceList({ revisionId: PL_REV_2, revisionNumber: 2, effectiveWindow: { validFrom: '2026-06-30', validUntil: '2026-12-31' } }),
    ],
    TENANT_A,
  );
  assert.equal(overlap.valid, false);
  assert.ok(overlap.findings.some((f) => f.code === CommercialOfferErrorCode.OverlappingPriceListPeriod));

  const badOffer = validateSupplierCommercialOffer({
    offer: makeOffer({
      tenantId: TENANT_B,
      effectiveWindow: { validFrom: '2025-01-01', validUntil: '2025-12-31' },
      levelPrices: [
        {
          level: 'pack',
          unitId: UNIT_CTN,
          packagingId: null,
          unitDimension: UnitDimension.Count,
          baseQtyPerLevel: { numerator: '1', denominator: '3' },
          exactProductRequired: true,
          roundingMode: null,
          pricePaisa: paisaFromInteger(500n),
          exactUnitRate: null,
          currency: 'PKR',
        },
      ],
      productMappingRef: {
        tenantId: TENANT_A,
        supplierId: SUP_2,
        productId: PROD_2,
        supplierSku: 'SKU-X',
        baseUnitId: UNIT_EA,
        packagingId: null,
        productActiveForOrdering: true,
        effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
        provenance: makeProv(),
      },
      unitCostPrecisionPolicyRef: unresolvedPolicy('OD-03'),
    }),
    expectedTenantId: TENANT_A,
    tenantContext: makeCtx(TENANT_A, 'header_unverified'),
    businessDate: BIZ_DATE,
    orderQtyBaseUnits: asScaledQuantity(15_000n),
  });
  assert.equal(badOffer.valid, false);
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.TenantContextUnverified));
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.TenantMismatch));
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.SupplierMismatch));
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.ProductMismatch));
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.OfferExpired));
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.InvalidPackConversion));
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.MoqViolation));
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.OrderMultipleViolation));
  assert.ok(badOffer.findings.some((f) => f.code === CommercialOfferErrorCode.UnresolvedPolicyRequired));

  // Overlapping tier brackets rejected
  const tiers = validateTieredQuantityPricing(
    [
      { minBaseQty: asScaledQuantity(1_000n), maxBaseQty: asScaledQuantity(10_000n), unitPricePaisa: paisaFromInteger(500n), exactUnitRate: null, currency: 'PKR' },
      { minBaseQty: asScaledQuantity(10_000n), maxBaseQty: asScaledQuantity(20_000n), unitPricePaisa: paisaFromInteger(450n), exactUnitRate: null, currency: 'PKR' },
    ],
    'PKR',
  );
  assert.equal(tiers.valid, false);
  assert.ok(tiers.findings.some((f) => f.code === CommercialOfferErrorCode.InvalidTierBracket));
});

// ---------------------------------------------------------------------------
// 3. FMCG Schemes, Free-Goods Diversion, Duplicates & Stacking Conflicts
// ---------------------------------------------------------------------------

test('Rejects free-goods cap bypass, duplicate bonus claims, unapproved schemes, stacking conflicts, and paid conflation', () => {
  // Valid baseline
  assert.equal(validateSchemeRulesAndApplications([makeSchemeRule()], [makeSchemeApp()], TENANT_A).valid, true);

  // Free-goods cap exceeded (purchased 50 -> 5 triggers -> cap 3, claimed 4) + duplicate claim + unapproved + paid conflation + stacking conflict
  const badSchemes = validateSchemeRulesAndApplications(
    [
      makeSchemeRule({ schemeRuleId: SCH_1 }),
      makeSchemeRule({ schemeRuleId: SCH_2 }),
    ],
    [
      makeSchemeApp({
        applicationId: asSchemeApplicationId('app-1'),
        schemeRuleId: SCH_1,
        purchasedBaseQty: asScaledQuantity(50_000n),
        claimedFreeBaseQty: asScaledQuantity(4_000n),
      }),
      makeSchemeApp({
        applicationId: asSchemeApplicationId('app-2'),
        schemeRuleId: SCH_1,
        approvalRef: null,
        treatsFreeGoodsAsPaidInventory: true as unknown as false,
      }),
      makeSchemeApp({
        applicationId: asSchemeApplicationId('app-3'),
        schemeRuleId: SCH_2,
      }),
    ],
    TENANT_A,
  );
  assert.equal(badSchemes.valid, false);
  assert.ok(badSchemes.findings.some((f) => f.code === CommercialOfferErrorCode.FreeGoodsCapExceeded));
  assert.ok(badSchemes.findings.some((f) => f.code === CommercialOfferErrorCode.DuplicateBonusClaim));
  assert.ok(badSchemes.findings.some((f) => f.code === CommercialOfferErrorCode.UnapprovedScheme));
  assert.ok(badSchemes.findings.some((f) => f.code === CommercialOfferErrorCode.FreeGoodsConflatedWithPaid));
  assert.ok(badSchemes.findings.some((f) => f.code === CommercialOfferErrorCode.SchemeStackingConflict));
});

// ---------------------------------------------------------------------------
// 4. Commercial Price Composition (Large BigInt & Unresolved Policies)
// ---------------------------------------------------------------------------

test('Verifies exact large BigInt price composition, detects missing tax/variance, and returns UNRESOLVED_POLICY_REQUIRED without inventing defaults', () => {
  const exact = validateCommercialPriceComposition(makeComposition());
  assert.equal(exact.valid, true);
  assert.equal(exact.value?.computedNetTotalPaisa, 96_000n);

  // Large BigInt beyond Number.MAX_SAFE_INTEGER (zero float loss)
  const huge = 9_007_199_254_740_993n;
  const hugeRes = validateCommercialPriceComposition(
    makeComposition({
      basePricePaisa: paisaFromInteger(huge),
      lineDiscountPaisa: paisaFromInteger(0n),
      schemeBenefitPaisa: paisaFromInteger(0n),
      freightCharges: [],
      expectedPayablePaisa: paisaFromInteger(huge),
    }),
  );
  assert.equal(hugeRes.valid, true);
  assert.equal(hugeRes.value?.computedNetTotalPaisa, huge);

  // Unresolved policies return explicit UNRESOLVED_POLICY_REQUIRED
  const unresolved = validateCommercialPriceComposition(
    makeComposition({
      taxInclusionPolicyRef: unresolvedPolicy('OD-06'),
      freeGoodsAllocationPolicyRef: unresolvedPolicy('OD-05'),
    }),
  );
  assert.equal(unresolved.valid, false);
  assert.equal(unresolved.status, 'UNRESOLVED_POLICY_REQUIRED');

  // Missing tax evidence + expected payable mismatch
  const badComp = validateCommercialPriceComposition(
    makeComposition({
      taxEvidenceState: CostEvidenceAvailabilityState.Missing,
      expectedPayablePaisa: paisaFromInteger(99_999n),
    }),
  );
  assert.equal(badComp.valid, false);
  assert.equal(badComp.status, 'INVALID');
  assert.ok(badComp.findings.some((f) => f.code === CommercialOfferErrorCode.MissingTaxEvidence));
  assert.ok(badComp.findings.some((f) => f.code === CommercialOfferErrorCode.CommercialComponentMismatch));
});

// ---------------------------------------------------------------------------
// 5. Lead-Time Commitments, Hostile Input, Determinism & Immutability
// ---------------------------------------------------------------------------

test('Validates lead-time windows, rejects unresolved day basis/claims, detects prototype pollution, and guarantees determinism', () => {
  const lt: LeadTimeCommitmentRecord = Object.freeze({
    leadTimeEvidenceId: asLeadTimeEvidenceId('lt-1'),
    tenantId: TENANT_A,
    commitmentRef: Object.freeze({
      supplierId: SUP_1,
      productId: PROD_1,
      warehouseId: WH_A1,
      committedLeadTimeDays: 3,
      agreedDeliveryDate: null,
      sourceRef: 'po-terms-1',
    }),
    evidenceKind: 'supplier_promised',
    dayBasis: 'calendar_days',
    dayBasisPolicyRef: Object.freeze({
      decisionId: 'OD-03',
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED',
      value: 'calendar_days',
      signOffEvidenceRef: 'ops-001',
    }),
    warehouseId: WH_A1,
    expectedDispatchWindow: Object.freeze({ validFrom: '2026-12-25', validUntil: '2026-12-26' }),
    expectedDeliveryWindow: Object.freeze({ validFrom: '2026-12-28', validUntil: '2026-12-30' }),
    minDays: 2,
    committedDays: 3,
    maxDays: 5,
    status: 'on_track',
    confidenceState: 'EXPLICIT_MEDIUM',
    completenessState: CostEvidenceAvailabilityState.Present,
    revisionReason: null,
    provenance: makeProv(),
    isCalibratedPrediction: false,
    isLiveDeliveryTracking: false,
  });
  assert.equal(validateLeadTimeCommitmentRecord(lt, TENANT_A).valid, true);

  const badLt = validateLeadTimeCommitmentRecord(
    {
      ...lt,
      dayBasis: 'unresolved',
      warehouseId: WH_A2,
      minDays: 6,
      committedDays: 3,
      maxDays: 2,
      expectedDeliveryWindow: { validFrom: '2026-12-20', validUntil: '2026-12-21' },
      isCalibratedPrediction: true as unknown as false,
    },
    TENANT_A,
  );
  assert.equal(badLt.valid, false);
  assert.ok(badLt.findings.some((f) => f.code === CommercialOfferErrorCode.InvalidLeadTimeRange));
  assert.ok(badLt.findings.some((f) => f.code === CommercialOfferErrorCode.InvalidLeadTimeWindow));
  assert.ok(badLt.findings.some((f) => f.code === CommercialOfferErrorCode.WarehouseMismatch));
  assert.ok(badLt.findings.some((f) => f.code === CommercialOfferErrorCode.ClaimedPredictionOrTracking));
  assert.ok(badLt.findings.some((f) => f.code === CommercialOfferErrorCode.UnresolvedPolicyRequired));

  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.equal(detectCommercialHostileInput(polluted).valid, false);

  // Determinism & frozen input check
  const frozenComp = makeComposition();
  const s1 = serializeCommercialDeterministically(validateCommercialPriceComposition(frozenComp));
  const s2 = serializeCommercialDeterministically(validateCommercialPriceComposition(frozenComp));
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(frozenComp), true);
});
