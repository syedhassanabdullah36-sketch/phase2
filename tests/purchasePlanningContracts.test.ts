/**
 * DISTROVA — P4.5 Adversarial Test Suite
 * Pure Purchase Planning Advisory Engine & Draft Requisition Bridge (`p4.5.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove database concurrency, persistent idempotency, calibrated
 * forecasting, live inventory accuracy, or production authorization.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { asProductId, type CategoryId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId, UnitDimension } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import { CostEvidenceAvailabilityState } from '../src/shared/costEvidenceContracts.ts';
import { paisaFromInteger } from '../src/shared/money.ts';
import {
  RequisitionLifecycleStatus,
  asRequisitionId,
  asSupplierOfferId,
  type RequisitionLineId,
} from '../src/shared/procurementContracts.ts';
import {
  P38_ADVISORY_SOURCE_VERSIONS,
  PLANNING_INHERITED_OWNER_DECISIONS,
  PURCHASE_PLANNING_CONTRACT_VERSION,
  PURCHASE_PLANNING_NON_CLAIMS,
  PlanningReasonCode,
  asPlanningRecommendationId,
  asPlanningRunId,
  type DraftRequisitionBridgeRecord,
  type PlanningEvidenceField,
  type PurchasePlanningEvaluationInput,
} from '../src/shared/purchasePlanningContracts.ts';
import {
  detectDuplicateRecommendations,
  evaluateReplenishmentRecommendation,
  serializePlanningDeterministically,
  validateDraftRequisitionBridge,
} from '../src/shared/purchasePlanningEngine.ts';
import { asScaledQuantity, type ScaledQuantity } from '../src/shared/quantity.ts';
import { ActorKind, type TenantContext } from '../src/shared/security.ts';
import {
  SupplierOfferLifecycleStatus,
  asPriceListId,
  asPriceListRevisionId,
  type SupplierCommercialOfferRecord,
} from '../src/shared/supplierCommercialOfferContracts.ts';
import {
  SupplierClassification,
  SupplierLifecycleStatus,
  SupplierVerificationStatus,
  type SuppliedEvidenceProvenance,
  type SupplierProcurementProfileRecord,
} from '../src/shared/supplierIdentityContracts.ts';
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
const UNIT_CTN = asUnitId('unit-ctn');
const BIZ_DATE = '2026-12-24';

function makeProv(): SuppliedEvidenceProvenance {
  return Object.freeze({
    sourceSystem: 'caller_snapshot',
    sourceRefId: 'snap-001',
    suppliedAt: '2026-12-24T08:00:00Z',
    suppliedBy: 'actor-planner-1',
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

function evQty(
  value: ScaledQuantity | null,
  status: PlanningEvidenceField<ScaledQuantity>['status'] = 'VERIFIED_EVIDENCE',
  observedDate: string | null = BIZ_DATE,
): PlanningEvidenceField<ScaledQuantity> {
  return Object.freeze({
    status,
    value,
    completenessState:
      value === null ? CostEvidenceAvailabilityState.Missing : CostEvidenceAvailabilityState.Present,
    sourceSystem: 'snapshot',
    sourceRefId: 'ev-001',
    periodStart: '2026-12-01',
    periodEnd: BIZ_DATE,
    observedDate,
  });
}

function makeSupplier(
  supplierId = SUP_1,
  lifecycleStatus = SupplierLifecycleStatus.Active,
): SupplierProcurementProfileRecord {
  return Object.freeze({
    identity: Object.freeze({
      tenantId: TENANT_A,
      supplierId,
      identitySource: 'canonical_catalogue_ref' as const,
      isSupplierMasterPersisted: false as const,
    }),
    legalName: 'Indus Supplier',
    displayName: 'Indus Supplier',
    permittedAliases: Object.freeze([]),
    classification: SupplierClassification.AuthorizedDistributor,
    coveredCategoryIds: Object.freeze(['cat-1' as CategoryId]),
    coveredPrincipalIds: Object.freeze([]),
    coveredBrandIds: Object.freeze([]),
    contactRefs: Object.freeze([]),
    addressRefs: Object.freeze([]),
    taxRegistrations: Object.freeze([]),
    externalReferences: Object.freeze([]),
    lifecycleStatus,
    verificationStatus: SupplierVerificationStatus.EvidenceSubmitted,
    statusReason: null,
    effectiveWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: '2027-12-31' }),
    provenance: makeProv(),
    isAuthoritativeSupplierMaster: false as const,
  });
}

function makeOffer(
  overrides: Partial<SupplierCommercialOfferRecord> = {},
): SupplierCommercialOfferRecord {
  return Object.freeze({
    offerId: asSupplierOfferId('off-1'),
    tenantId: TENANT_A,
    supplierId: SUP_1,
    productId: PROD_1,
    warehouseId: WH_A1,
    baseUnitId: UNIT_EA,
    productMappingRef: null,
    priceListId: asPriceListId('pl-1'),
    priceListRevisionId: asPriceListRevisionId('rev-1'),
    currency: 'PKR',
    levelPrices: Object.freeze([
      Object.freeze({
        level: 'unit' as const,
        unitId: UNIT_CTN,
        packagingId: null,
        unitDimension: UnitDimension.Count,
        baseQtyPerLevel: { numerator: '1', denominator: '1' },
        exactProductRequired: true,
        roundingMode: null,
        pricePaisa: paisaFromInteger(10_000n),
        exactUnitRate: null,
        currency: 'PKR',
      }),
    ]),
    moqConstraint: Object.freeze({
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      minimumOrderQty: asScaledQuantity(10_000n),
      packMultipleQty: asScaledQuantity(6_000n),
      allowBelowMoqOverrideRef: null,
    }),
    tierPricing: Object.freeze([]),
    effectiveWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: '2027-12-31' }),
    status: SupplierOfferLifecycleStatus.Active,
    provenance: makeProv(),
    fxPolicyRef: null,
    unitCostPrecisionPolicyRef: Object.freeze({
      decisionId: 'OD-03' as const,
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      value: 'FIXED_SCALE_2',
      signOffEvidenceRef: 'owner-001',
    }),
    isOfferExecutionAuthority: false as const,
    ...overrides,
  });
}

function makeInput(
  overrides: Partial<PurchasePlanningEvaluationInput> = {},
): PurchasePlanningEvaluationInput {
  return Object.freeze({
    planningRunId: asPlanningRunId('run-001'),
    recommendationId: asPlanningRecommendationId('rec-001'),
    tenantId: TENANT_A,
    tenantContext: makeCtx(),
    warehouseId: WH_A1,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    businessDate: BIZ_DATE,
    demandPeriodStart: '2026-12-01',
    demandPeriodEnd: BIZ_DATE,
    horizonDays: 30,
    reviewPeriodDays: 7,
    supply: Object.freeze({
      availableQty: evQty(asScaledQuantity(10_000n)),
      reservedQty: evQty(asScaledQuantity(4_000n)),
      committedOpenPoQty: evQty(asScaledQuantity(5_000n)),
      inboundAsnQty: evQty(asScaledQuantity(5_000n)),
    }),
    demandQtyForPeriod: evQty(asScaledQuantity(25_000n)),
    risk: Object.freeze({
      nearestExpiryDays: 120,
      excessDaysOfSupply: 15,
      deadStockFlagged: false,
      p38Signals: Object.freeze([
        Object.freeze({
          domain: 'stock_health_risk' as const,
          schemaVersion: P38_ADVISORY_SOURCE_VERSIONS.stockHealthRisk,
          signalRefId: 'sig-1',
          summaryCode: 'LOW_COVER',
          isLiveOrCalibrated: false as const,
        }),
      ]),
    }),
    policy: Object.freeze({
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
      policyId: 'pol-001',
      signOffEvidenceRef: 'owner-plan-001',
      reorderPointBaseUnits: asScaledQuantity(25_000n),
      targetStockBaseUnits: asScaledQuantity(40_000n),
      safetyStockBaseUnits: asScaledQuantity(5_000n),
      maxStaleAgeDays: 7,
      roundUpToPackMultiple: false,
      minShelfLifeWarningDays: 60,
      overstockWarningDays: 90,
      costPrecisionPolicyRef: Object.freeze({
        decisionId: 'OD-03' as const,
        resolutionState: 'EXPLICIT_CALLER_SUPPLIED' as const,
        value: 'FIXED_SCALE_2',
        signOffEvidenceRef: 'owner-001',
      }),
    }),
    candidateOffers: Object.freeze([
      Object.freeze({
        offer: makeOffer(),
        supplierProfile: makeSupplier(),
        leadTime: null,
        packConversionFactor: { numerator: '1', denominator: '1' },
        packUnitDimension: UnitDimension.Count,
      }),
    ]),
    provenance: makeProv(),
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// 1. Non-Claims, Baseline Evaluation & Supply Distinction
// ---------------------------------------------------------------------------

test('P4.5 enforces non-claims, P3.8 version tokens, supply distinctions, and exact BigInt estimate', () => {
  assert.equal(PURCHASE_PLANNING_CONTRACT_VERSION, 'p4.5.v1');
  assert.equal(PURCHASE_PLANNING_NON_CLAIMS.isPersisted, false);
  assert.equal(PURCHASE_PLANNING_NON_CLAIMS.isLiveInventoryData, false);
  assert.equal(PURCHASE_PLANNING_NON_CLAIMS.isCalibratedForecast, false);
  assert.equal(PURCHASE_PLANNING_NON_CLAIMS.canCreatePurchaseOrder, false);
  assert.equal(PURCHASE_PLANNING_NON_CLAIMS.canAutoSelectSupplier, false);
  assert.equal(PURCHASE_PLANNING_NON_CLAIMS.canAutoPromoteToRequisition, false);
  assert.equal(PURCHASE_PLANNING_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(PLANNING_INHERITED_OWNER_DECISIONS.length, 10);
  assert.equal(P38_ADVISORY_SOURCE_VERSIONS.demandIntelligence, 'p3.8.3.v1');
  assert.equal(P38_ADVISORY_SOURCE_VERSIONS.recommendationEngine, 'p3.8.8.v1');

  // netUsable = 10k + 5k + 5k = 20k (reserved 4k kept separate, NOT double-subtracted)
  // shortfall = 40k - 20k = 20k; packMultiple 6k -> PackMultipleNotMet (no silent rounding!)
  const rec = evaluateReplenishmentRecommendation(makeInput());
  assert.equal(rec.status, 'RECOMMENDED_ADVISORY');
  assert.equal(rec.breakdown.reservedQty, 4_000n);
  assert.equal(rec.breakdown.netUsableSupplyQty, 20_000n);
  assert.equal(rec.suggestedBaseQty, 20_000n);
  assert.equal(rec.packAdjustedBaseQty, null);
  assert.equal(rec.estimatedCommercialAmountPaisa, 200_000n);
  assert.equal(rec.isApprovedPurchase, false);
  assert.equal(rec.isFinancialCommitment, false);
  assert.ok(rec.findings.some((f) => f.code === PlanningReasonCode.PackMultipleNotMet));

  // Explicit roundUpToPackMultiple: true reports explicit delta (+4k -> 24k)
  const rounded = evaluateReplenishmentRecommendation(
    makeInput({
      policy: { ...makeInput().policy, roundUpToPackMultiple: true },
    }),
  );
  assert.equal(rounded.packAdjustedBaseQty, 24_000n);
  assert.equal(rounded.packAdjustmentDeltaQty, 4_000n);
});

// ---------------------------------------------------------------------------
// 2. Missing, Stale, Zero vs Unavailable Demand & Unresolved Policy
// ---------------------------------------------------------------------------

test('Distinguishes explicit zero demand from unavailable/stale demand and unresolved policies', () => {
  // Missing demand -> UNAVAILABLE_INSUFFICIENT_EVIDENCE
  const missingDemand = evaluateReplenishmentRecommendation(
    makeInput({ demandQtyForPeriod: evQty(null, 'MISSING_EVIDENCE', null) }),
  );
  assert.equal(missingDemand.status, 'UNAVAILABLE_INSUFFICIENT_EVIDENCE');
  assert.ok(missingDemand.findings.some((f) => f.code === PlanningReasonCode.MissingDemandEvidence));

  // Stale supply -> UNAVAILABLE_INSUFFICIENT_EVIDENCE
  const stale = evaluateReplenishmentRecommendation(
    makeInput({
      supply: { ...makeInput().supply, availableQty: evQty(asScaledQuantity(10_000n), 'VERIFIED_EVIDENCE', '2026-11-01') },
    }),
  );
  assert.equal(stale.status, 'UNAVAILABLE_INSUFFICIENT_EVIDENCE');
  assert.ok(stale.findings.some((f) => f.code === PlanningReasonCode.StaleEvidence));

  // Explicit zero demand with sufficient supply -> NO_REPLENISHMENT_NEEDED
  const zeroDemand = evaluateReplenishmentRecommendation(
    makeInput({
      demandQtyForPeriod: evQty(asScaledQuantity(0n), 'VERIFIED_EVIDENCE'),
      supply: { ...makeInput().supply, availableQty: evQty(asScaledQuantity(20_000n)) },
    }),
  );
  assert.equal(zeroDemand.status, 'NO_REPLENISHMENT_NEEDED');
  assert.ok(zeroDemand.findings.some((f) => f.code === PlanningReasonCode.ZeroDemandNoReplenishment));

  // Unresolved planning policy -> UNRESOLVED_POLICY_REQUIRED
  const unresolvedPol = evaluateReplenishmentRecommendation(
    makeInput({
      policy: {
        ...makeInput().policy,
        resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
        signOffEvidenceRef: null,
      },
    }),
  );
  assert.equal(unresolvedPol.status, 'UNRESOLVED_POLICY_REQUIRED');

  // Unresolved OD-03 cost policy omits estimate cleanly
  const noCost = evaluateReplenishmentRecommendation(
    makeInput({
      policy: {
        ...makeInput().policy,
        costPrecisionPolicyRef: {
          decisionId: 'OD-03',
          resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
          value: null,
          signOffEvidenceRef: null,
        },
      },
    }),
  );
  assert.equal(noCost.estimatedCommercialAmountPaisa, null);
  assert.ok(noCost.findings.some((f) => f.code === PlanningReasonCode.CostEstimateUnavailable));
});

// ---------------------------------------------------------------------------
// 3. Scope, Periods, Offers, Multi-Supplier Comparability, Risk & Pack Rational
// ---------------------------------------------------------------------------

test('Handles invalid periods, excluded/expired offers, non-comparable multi-supplier, rational drift & risk warnings', () => {
  const badPeriod = evaluateReplenishmentRecommendation(
    makeInput({
      demandPeriodStart: '2026-12-25',
      demandPeriodEnd: '2026-12-01',
      horizonDays: 0,
      tenantContext: makeCtx(TENANT_A, 'header_unverified'),
    }),
  );
  assert.equal(badPeriod.status, 'INVALID_INPUT');
  assert.ok(badPeriod.findings.some((f) => f.code === PlanningReasonCode.InvalidPeriod));
  assert.ok(badPeriod.findings.some((f) => f.code === PlanningReasonCode.InvalidHorizon));
  assert.ok(badPeriod.findings.some((f) => f.code === PlanningReasonCode.TenantContextUnverified));

  // Multi-supplier: one suspended (excluded), one expired (excluded), one wrong product, one valid
  const mixedOffers = evaluateReplenishmentRecommendation(
    makeInput({
      risk: {
        nearestExpiryDays: 10,
        excessDaysOfSupply: 150,
        deadStockFlagged: true,
        p38Signals: [],
      },
      candidateOffers: [
        {
          offer: makeOffer({ offerId: asSupplierOfferId('off-susp') }),
          supplierProfile: makeSupplier(SUP_1, SupplierLifecycleStatus.Suspended),
          leadTime: null,
          packConversionFactor: null,
          packUnitDimension: null,
        },
        {
          offer: makeOffer({
            offerId: asSupplierOfferId('off-exp'),
            supplierId: SUP_2,
            effectiveWindow: { validFrom: '2025-01-01', validUntil: '2025-12-31' },
          }),
          supplierProfile: makeSupplier(SUP_2),
          leadTime: null,
          packConversionFactor: null,
          packUnitDimension: null,
        },
        {
          offer: makeOffer({ offerId: asSupplierOfferId('off-prod'), productId: PROD_2 }),
          supplierProfile: makeSupplier(SUP_1),
          leadTime: null,
          packConversionFactor: null,
          packUnitDimension: null,
        },
        {
          offer: makeOffer({ offerId: asSupplierOfferId('off-ok') }),
          supplierProfile: makeSupplier(SUP_1),
          leadTime: null,
          packConversionFactor: { numerator: '1', denominator: '3' },
          packUnitDimension: UnitDimension.Count,
        },
      ],
    }),
  );
  assert.equal(mixedOffers.eligibleOffers.length, 1);
  assert.equal(mixedOffers.excludedOfferReasons.length, 3);
  assert.ok(mixedOffers.findings.some((f) => f.code === PlanningReasonCode.OfferExcludedIneligibleSupplier));
  assert.ok(mixedOffers.findings.some((f) => f.code === PlanningReasonCode.OfferExcludedInvalidOrExpired));
  assert.ok(mixedOffers.findings.some((f) => f.code === PlanningReasonCode.ProductMismatch));
  assert.ok(mixedOffers.findings.some((f) => f.code === PlanningReasonCode.InvalidPackConversion));
  assert.ok(mixedOffers.findings.some((f) => f.code === PlanningReasonCode.ShortExpiryRiskWarning));
  assert.ok(mixedOffers.findings.some((f) => f.code === PlanningReasonCode.OverstockRiskWarning));
  assert.ok(mixedOffers.findings.some((f) => f.code === PlanningReasonCode.DeadStockRiskWarning));

  // Two valid comparable offers -> comparableMultiSupplierReady=true & NO auto cost selection
  const twoValid = evaluateReplenishmentRecommendation(
    makeInput({
      candidateOffers: [
        { offer: makeOffer({ offerId: asSupplierOfferId('o1') }), supplierProfile: makeSupplier(SUP_1), leadTime: null, packConversionFactor: null, packUnitDimension: null },
        { offer: makeOffer({ offerId: asSupplierOfferId('o2'), supplierId: SUP_2 }), supplierProfile: makeSupplier(SUP_2), leadTime: null, packConversionFactor: null, packUnitDimension: null },
      ],
    }),
  );
  assert.equal(twoValid.eligibleOffers.length, 2);
  assert.equal(twoValid.comparableMultiSupplierReady, true);
  assert.equal(twoValid.estimatedCommercialAmountPaisa, null);
});

// ---------------------------------------------------------------------------
// 4. Draft Requisition Bridge, Duplicates, Hostile Input & Determinism
// ---------------------------------------------------------------------------

test('Validates draft requisition bridge, duplicate recommendations/lines, AI denial, prototype pollution & determinism', () => {
  const rec = evaluateReplenishmentRecommendation(makeInput());
  const dups = detectDuplicateRecommendations([rec, rec]);
  assert.equal(dups.length, 1);
  assert.equal(dups[0].code, PlanningReasonCode.DuplicateRecommendation);

  const validDraft: DraftRequisitionBridgeRecord = Object.freeze({
    requisition: Object.freeze({
      requisitionId: asRequisitionId('req-001'),
      tenantId: TENANT_A,
      warehouseId: WH_A1,
      status: RequisitionLifecycleStatus.Draft,
      revision: 1,
      createdBy: 'actor-buyer-1',
      createdAt: '2026-12-24T09:00:00Z',
      lines: Object.freeze([
        Object.freeze({
          lineId: 'rl-1' as RequisitionLineId,
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          requestedQty: asScaledQuantity(20_000n),
          freeGoodsRequestedQty: asScaledQuantity(0n),
          preferredSupplierId: SUP_1,
          sourceAdvisoryRef: rec.recommendationId,
        }),
      ]),
      approvalEvidence: Object.freeze([]),
    }),
    requestingActorId: 'actor-buyer-1',
    requestingActorKind: ActorKind.HumanUser,
    requestingContextNote: 'Manual human draft after review.',
    reasonEvidenceRefs: Object.freeze([rec.recommendationId]),
    linkedRecommendationIds: Object.freeze([rec.recommendationId]),
    linkedOfferRefs: Object.freeze([]),
    isManualHumanDraft: true,
    autoPromotedFromRecommendation: false,
    createsPurchaseOrder: false,
    createsFinancialCommitment: false,
  });
  assert.equal(validateDraftRequisitionBridge(validDraft, TENANT_A, [rec]).valid, true);

  // Rejects approved state, AI actor, auto-promotion, duplicate lines, and WH mismatch
  const badDraft = validateDraftRequisitionBridge(
    {
      ...validDraft,
      requestingActorKind: ActorKind.AiAgent,
      autoPromotedFromRecommendation: true as unknown as false,
      requisition: {
        ...validDraft.requisition,
        warehouseId: WH_A2,
        status: RequisitionLifecycleStatus.Approved,
        lines: [validDraft.requisition.lines[0], validDraft.requisition.lines[0]],
      },
    },
    TENANT_B,
    [rec],
  );
  assert.equal(badDraft.valid, false);
  assert.ok(badDraft.findings.some((f) => f.code === PlanningReasonCode.TenantMismatch));
  assert.ok(badDraft.findings.some((f) => f.code === PlanningReasonCode.AiPromotionForbidden));
  assert.ok(badDraft.findings.some((f) => f.code === PlanningReasonCode.AutoPromotionForbidden));
  assert.ok(badDraft.findings.some((f) => f.code === PlanningReasonCode.UnsupportedRequisitionState));
  assert.ok(badDraft.findings.some((f) => f.code === PlanningReasonCode.DuplicateRequisitionLine));
  assert.ok(badDraft.findings.some((f) => f.code === PlanningReasonCode.WarehouseMismatch));

  // Prototype pollution & determinism
  const pollutedInput: PurchasePlanningEvaluationInput = { ...makeInput() };
  Object.defineProperty(pollutedInput, '__proto__', {
    value: { bad: 1 },
    enumerable: true,
    configurable: true,
  });
  const pollutedRes = evaluateReplenishmentRecommendation(pollutedInput);
  assert.equal(pollutedRes.status, 'INVALID_INPUT');
  assert.ok(pollutedRes.findings.some((f) => f.code === PlanningReasonCode.PrototypePollutionKey));

  const frozen = makeInput();
  const s1 = serializePlanningDeterministically(evaluateReplenishmentRecommendation(frozen));
  const s2 = serializePlanningDeterministically(evaluateReplenishmentRecommendation(frozen));
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(frozen), true);
});
