import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  type BatchId,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import { evaluateDeadStockAndExcessInventory } from '../src/shared/deadStockExcessIntelligence.ts';
import {
  buildDemandProfile,
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  DemandForecastMethod,
  DemandPeriodStatus,
  generateDemandForecast,
  validateDemandEvidence,
} from '../src/shared/demandIntelligence.ts';
import { evaluateExpiryAndBatchRisk } from '../src/shared/expiryBatchRisk.ts';
import { RoundingMode } from '../src/shared/money.ts';
import {
  asTransferPlanId,
  EvidenceCondition,
  PlanningOutcome,
} from '../src/shared/planningContracts.ts';
import {
  evaluateRecommendationsAndImpact,
  RECOMMENDATION_ENGINE_ALGORITHM_VERSION,
  RECOMMENDATION_ENGINE_SCHEMA_VERSION,
  RECOMMENDATION_NON_CLAIMS,
  RecommendationEngineFindingCode,
  serializeRecommendationAssessmentForJson,
  type RecommendationPolicy,
  type VerifiedFinancialValuationInput,
} from '../src/shared/recommendationEngine.ts';
import { ADVISORY_PLANNING_NON_CLAIMS } from '../src/shared/replenishmentPlanningContracts.ts';
import type { ReplenishmentRecommendationResult } from '../src/shared/replenishmentRecommendationRules.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  evaluateStockHealthAndRisk,
  type P36AvailabilityAuthorityInput,
} from '../src/shared/stockHealthRisk.ts';
import type { TransferQuantityPlanResult } from '../src/shared/transferQuantityPlanning.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import { evaluateWarehouseIntelligence } from '../src/shared/warehouseIntelligence.ts';
import { EvidenceAvailabilityState } from '../src/shared/inventoryEvidenceContracts.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = 'prod-rice-001' as ProductId;
const PROD_2 = 'prod-oil-002' as ProductId;
const WH_1 = 'wh-karachi-01' as WarehouseId;
const WH_2 = 'wh-lahore-02' as WarehouseId;
const WH_3 = 'wh-islamabad-03' as WarehouseId;
const UNIT_KG = 'unit-kg' as UnitId;
const UNIT_L = 'unit-liter' as UnitId;
const REF_TIME = '2026-06-15T12:00:00Z';

const TRUSTED_CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const UNTRUSTED_CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'header_unverified',
});

const GRANT_ALL: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_1, WH_2]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const GRANT_UNAVAILABLE: WarehouseAccessGrant = Object.freeze({
  status: 'unavailable',
  tenantId: TENANT_A,
  source: 'unconfigured',
  allowedWarehouseIds: Object.freeze([] as const),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const DEFAULT_POLICY: RecommendationPolicy = {
  policyId: 'rec-pol-1',
  policyVersion: 'v1',
  allowFinancialImpactCalculation: true,
  allowNonCalibratedForecastRecommendations: false,
  maxEvidenceAgeMs: 86_400_000, // 24h
  financialRoundingMode: RoundingMode.HalfUp,
  priorityWeights: {
    criticalSeverityWeight: 80,
    highSeverityWeight: 60,
    mediumSeverityWeight: 40,
    lowSeverityWeight: 20,
    expiryRiskBonus: 20,
    stockoutRiskBonus: 15,
    distributionImbalanceBonus: 10,
    deadOrExcessBonus: 5,
  },
  priorityThresholds: {
    p1CriticalMinScore: 90,
    p2HighMinScore: 70,
    p3MediumMinScore: 45,
  },
};

function makeP36(
  warehouseId: WarehouseId,
  qty: string,
  overrides: Partial<P36AvailabilityAuthorityInput> = {},
): P36AvailabilityAuthorityInput {
  return {
    ok: true,
    isReadOnly: true,
    executionAuthorized: false,
    mutatedState: false,
    tenantId: TENANT_A,
    warehouseId,
    productId: PROD_1,
    baseUnitId: UNIT_KG,
    availabilityBasis: 'physical_available',
    reservationSubtractedOnce: true,
    totalNetAvailableQty: qty,
    completeness: { isComplete: true, status: 'complete' },
    asOf: '2026-06-15T11:30:00Z',
    snapshotRefId: `p36-${warehouseId}-001`,
    ...overrides,
  };
}

function makeDemandProfile(productId: ProductId = PROD_1, dailyQty = '10000') {
  const ev = validateDemandEvidence(
    {
      schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
      evidenceId: `dmd-${productId}`,
      tenantId: TENANT_A,
      productId,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      observationWindow: { startDate: '2026-06-08', endDate: '2026-06-14', timezone: 'UTC' },
      generatedAt: '2026-06-15T10:00:00Z',
      observations: Array.from({ length: 7 }, (_, i) => ({
        observationId: `o-${productId}-${i}`,
        tenantId: TENANT_A,
        productId,
        warehouseId: WH_1,
        baseUnitId: UNIT_KG,
        period: {
          startDate: `2026-06-${String(8 + i).padStart(2, '0')}`,
          endDate: `2026-06-${String(8 + i).padStart(2, '0')}`,
          timezone: 'UTC',
        },
        semanticType: 'caller_supplied_historical_demand' as const,
        status: DemandPeriodStatus.Observed,
        quantity: { scaledInteger: dailyQty, scale: QUANTITY_SCALE },
        source: {
          sourceRefId: `ds-${productId}-${i}`,
          sourceSystem: 'verified_sales_history',
          tenantId: TENANT_A,
          observedAt: '2026-06-15T10:00:00Z',
          condition: EvidenceCondition.Verified,
        },
        exclusionReason: null,
      })),
    },
    {
      trustedTenantContext: TRUSTED_CTX_A,
      warehouseAccessGrant: GRANT_ALL,
      verifiedProductIds: [PROD_1, PROD_2],
      referenceTime: REF_TIME,
    },
  );
  assert.equal(ev.ok, true);
  const dp = buildDemandProfile(ev.evidence!, ev.quality);
  assert.equal(dp.ok, true);
  return { ev: ev.evidence!, q: ev.quality, profile: dp.profile! };
}

function makeStockHealth(
  assessmentId: string,
  qty: string,
  dailyDemand = '10000',
  asOf = '2026-06-15T11:30:00Z',
) {
  const { profile } = makeDemandProfile(PROD_1, dailyDemand);
  const res = evaluateStockHealthAndRisk(
    {
      assessmentId,
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      p36AvailabilitySnapshot: makeP36(WH_1, qty, { asOf }),
      demandProfile: profile,
      policy: {
        policyId: 'sh-p1',
        policyVersion: 'v1',
        criticalDaysThresholdScaled: '3000',
        lowDaysThresholdScaled: '7000',
        watchDaysThresholdScaled: '14000',
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(res.ok, true);
  return res.assessment!;
}

function makeExpiry(assessmentId: string, expired = true, batchQty = '2500') {
  const res = evaluateExpiryAndBatchRisk(
    {
      assessmentId,
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: '2026-06-15',
      batches: [
        {
          batchId: 'batch-exp-1' as BatchId,
          tenantId: TENANT_A,
          productId: PROD_1,
          warehouseId: WH_1,
          baseUnitId: UNIT_KG,
          lifecycleStatus: BatchLifecycleStatus.Active,
          expiryDate: expired ? '2026-06-10' : '2026-06-25',
          quantityEvidence: {
            scaledInteger: batchQty,
            scale: QUANTITY_SCALE,
            source: {
              sourceRefId: 'bqty-1',
              sourceSystem: 'batch_projection',
              tenantId: TENANT_A,
              observedAt: '2026-06-15T10:00:00Z',
              condition: EvidenceCondition.Verified,
            },
          },
          source: {
            sourceRefId: 'exp-src-1',
            sourceSystem: 'batch_projection',
            tenantId: TENANT_A,
            observedAt: '2026-06-15T10:00:00Z',
            condition: EvidenceCondition.Verified,
          },
        },
      ],
      policy: {
        policyId: 'ep-1',
        policyVersion: 'v1',
        expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        nearExpiryThresholdDays: 30,
        criticalExpiryThresholdDays: 7,
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(res.ok, true);
  return res.assessment!;
}

function makeValuation(
  overrides: Partial<VerifiedFinancialValuationInput> = {},
): VerifiedFinancialValuationInput {
  return {
    valuationId: 'val-1',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    baseUnitId: UNIT_KG,
    currency: 'PKR',
    valuationBasis: 'unit_cost',
    unitCostPaisa: '10005', // 100.05 PKR/kg
    sourceRefId: 'cost-master-001',
    sourceSystem: 'verified_cost_master',
    observedAt: '2026-06-15T10:00:00Z',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

test('1. tenant, MW-GAP-10 warehouse grant, unauthorized warehouse, and schema mismatch guards', () => {
  const sh = makeStockHealth('sh-1', '10000');

  const untrusted = evaluateRecommendationsAndImpact(
    { assessmentId: 'rec-s1', tenantId: TENANT_A, stockHealthAssessments: [sh], policy: DEFAULT_POLICY },
    { trustedTenantContext: UNTRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.findings.some((f) => f.code === RecommendationEngineFindingCode.UntrustedTenantContext));

  const mwGap = evaluateRecommendationsAndImpact(
    { assessmentId: 'rec-s2', tenantId: TENANT_A, stockHealthAssessments: [sh], policy: DEFAULT_POLICY },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_UNAVAILABLE, referenceTime: REF_TIME },
  );
  assert.equal(mwGap.ok, false);
  assert.ok(
    mwGap.findings.some((f) => f.code === RecommendationEngineFindingCode.UnverifiableWarehouseReference),
  );

  const crossTenant = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-s3',
      tenantId: TENANT_A,
      stockHealthAssessments: [{ ...sh, tenantId: TENANT_B }],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(crossTenant.ok, false);
  assert.ok(crossTenant.findings.some((f) => f.code === RecommendationEngineFindingCode.CrossTenantEvidence));

  const unauthWh = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-s4',
      tenantId: TENANT_A,
      stockHealthAssessments: [{ ...sh, warehouseId: WH_3 }],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(unauthWh.ok, false);
  assert.ok(
    unauthWh.findings.some((f) => f.code === RecommendationEngineFindingCode.UnauthorizedWarehouseReference),
  );

  const badSchema = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-s5',
      tenantId: TENANT_A,
      stockHealthAssessments: [{ ...sh, schemaVersion: 'bad.v0' as typeof sh.schemaVersion }],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(badSchema.ok, false);
  assert.ok(badSchema.findings.some((f) => f.code === RecommendationEngineFindingCode.InvalidSourceAssessment));
});

test('2. stale, unreliable, and insufficient source assessments stay qualified/non-actionable', () => {
  const staleSh = makeStockHealth('sh-stale', '10000', '10000', '2026-06-13T08:00:00Z');
  const staleRes = evaluateRecommendationsAndImpact(
    { assessmentId: 'rec-stale', tenantId: TENANT_A, stockHealthAssessments: [staleSh], policy: DEFAULT_POLICY },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(staleRes.ok, true);
  assert.ok(staleRes.findings.some((f) => f.code === RecommendationEngineFindingCode.StaleSourceEvidence));
  const rec = staleRes.assessment!.recommendations[0];
  assert.equal(rec.status, 'QUALIFIED_NON_ACTIONABLE');
  assert.equal(rec.priority, 'QUALIFIED_REVIEW_ONLY');
  assert.equal(rec.dataQualityStatus, 'STALE');

  const insuffSh = {
    ...makeStockHealth('sh-insuff', '10000'),
    dataQualityStatus: 'INSUFFICIENT_DATA' as const,
  };
  const insuffRes = evaluateRecommendationsAndImpact(
    { assessmentId: 'rec-insuff', tenantId: TENANT_A, stockHealthAssessments: [insuffSh], policy: DEFAULT_POLICY },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(insuffRes.ok, true);
  assert.equal(insuffRes.assessment!.recommendations[0].actionType, 'QUALIFIED_EVIDENCE_REVIEW');
  assert.equal(insuffRes.assessment!.recommendations[0].status, 'QUALIFIED_NON_ACTIONABLE');
});

test('3. duplicate finding merge and contradictory recommendation detection', () => {
  const sh1 = makeStockHealth('sh-dup-1', '10000'); // 1 day -> CRITICAL -> REQUEST_REPLENISHMENT_PLAN_EVALUATION
  const sh2 = makeStockHealth('sh-dup-2', '10000');

  const dupRes = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-dup',
      tenantId: TENANT_A,
      stockHealthAssessments: [sh1, sh2],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(dupRes.ok, true);
  assert.equal(dupRes.assessment!.suppressedDuplicateCount, 1);
  assert.equal(dupRes.assessment!.recommendationCount, 1);
  assert.equal(dupRes.assessment!.recommendations[0].evidence.length, 2);
  assert.ok(dupRes.findings.some((f) => f.code === RecommendationEngineFindingCode.DuplicateFindingMerged));

  // Build valid P3.8.6 excess assessment on same product/warehouse to trigger contradiction
  const shExcess = makeStockHealth('sh-exc-1', '500000'); // 50 days coverage
  const dseRes = evaluateDeadStockAndExcessInventory(
    {
      assessmentId: 'dse-exc-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      evaluationDate: '2026-06-15',
      stockHealthAssessment: shExcess,
      policy: {
        policyId: 'dse-p1',
        policyVersion: 'v1',
        deadStockInactivityThresholdDays: 90,
        excessCoverageThresholdDaysScaled: '30000',
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(dseRes.ok, true);

  const contraRes = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-contra',
      tenantId: TENANT_A,
      stockHealthAssessments: [sh1],
      deadStockExcessAssessments: [dseRes.assessment!],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(contraRes.ok, true);
  assert.equal(contraRes.assessment!.contradictionCount, 1);
  assert.ok(contraRes.findings.some((f) => f.code === RecommendationEngineFindingCode.ContradictoryRecommendations));
  for (const r of contraRes.assessment!.recommendations) {
    assert.ok(r.conflictingRecommendationIds.length >= 1);
  }
});

test('4. non-calibrated demand forecast remains strictly qualified and isolated', () => {
  const { ev, q } = makeDemandProfile(PROD_1, '10000');
  const fcRes = generateDemandForecast(ev, q, {
    method: DemandForecastMethod.SimpleMovingAverage,
    horizonDays: 7,
    windowSize: 3,
  });
  assert.equal(fcRes.ok, true);

  const res = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-fc',
      tenantId: TENANT_A,
      demandForecasts: [fcRes.forecast!],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(res.ok, true);
  assert.ok(res.findings.some((f) => f.code === RecommendationEngineFindingCode.NonCalibratedForecastQualified));
  const rec = res.assessment!.recommendations[0];
  assert.equal(rec.status, 'QUALIFIED_NON_ACTIONABLE');
  assert.equal(rec.isForecastBased, true);
  assert.equal(rec.isForecastCalibrated, false);
  assert.equal(rec.confidence, 'UNVERIFIED');
});

test('5. unconfigured policy, priority thresholds, and deterministic tie-breaking', () => {
  const sh = makeStockHealth('sh-p1', '10000'); // CRITICAL (80) + stockout (15) = 95 => P1_CRITICAL
  const exp = makeExpiry('exp-p1', true, '2500'); // CRITICAL (80) + expiry (20) = 100 => P1_CRITICAL

  const unconf = evaluateRecommendationsAndImpact(
    { assessmentId: 'rec-unconf', tenantId: TENANT_A, stockHealthAssessments: [sh], policy: null },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(unconf.ok, true);
  assert.equal(unconf.assessment!.policyStatus, 'UNCONFIGURED');
  assert.equal(unconf.assessment!.recommendations[0].priority, 'UNPRIORITIZED_POLICY_REQUIRED');
  assert.equal(unconf.assessment!.recommendations[0].priorityScore, null);
  assert.equal(unconf.assessment!.recommendations[0].impact.financialImpact.status, 'NOT_ASSESSABLE_UNCONFIGURED_POLICY');

  const conf = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-conf',
      tenantId: TENANT_A,
      stockHealthAssessments: [sh],
      expiryRiskAssessments: [exp],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(conf.ok, true);
  const recs = conf.assessment!.recommendations;
  assert.equal(recs.length, 2);
  assert.equal(recs[0].actionType, 'REVIEW_EXPIRED_BATCHES'); // score 100
  assert.equal(recs[0].priority, 'P1_CRITICAL');
  assert.equal(recs[0].priorityScore, 100);
  assert.equal(recs[0].priorityRank, 1);
  assert.equal(recs[1].actionType, 'REQUEST_REPLENISHMENT_PLAN_EVALUATION'); // score 95
  assert.equal(recs[1].priority, 'P1_CRITICAL');
  assert.equal(recs[1].priorityScore, 95);
  assert.equal(recs[1].priorityRank, 2);
});

test('6. financial valuation guards and exact BigInt paisa arithmetic', () => {
  const exp = makeExpiry('exp-fin', true, '2500'); // 2.500 kg

  // Missing valuation => NOT_ASSESSABLE_MISSING_VALUATION
  const noVal = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-noval',
      tenantId: TENANT_A,
      expiryRiskAssessments: [exp],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(noVal.ok, true);
  assert.equal(noVal.assessment!.recommendations[0].impact.status, 'OPERATIONAL_ONLY_NO_VALUATION');
  assert.equal(noVal.assessment!.recommendations[0].impact.financialImpact.status, 'NOT_ASSESSABLE_MISSING_VALUATION');
  assert.equal(noVal.assessment!.recommendations[0].impact.financialImpact.amountPaisa, null);

  // Untrusted valuation source rejected
  const badSrc = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-badsrc',
      tenantId: TENANT_A,
      expiryRiskAssessments: [exp],
      verifiedValuations: [makeValuation({ sourceSystem: 'guessed_spreadsheet' })],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(badSrc.ok, false);
  assert.ok(badSrc.findings.some((f) => f.code === RecommendationEngineFindingCode.UntrustedValuationSource));

  // Unit mismatch => NOT_ASSESSABLE_UNIT_MISMATCH
  const unitMismatch = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-um',
      tenantId: TENANT_A,
      expiryRiskAssessments: [exp],
      verifiedValuations: [makeValuation({ baseUnitId: UNIT_L })],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(unitMismatch.ok, true);
  assert.equal(unitMismatch.assessment!.recommendations[0].impact.financialImpact.status, 'NOT_ASSESSABLE_UNIT_MISMATCH');

  // Exact BigInt rounding: 10005 paisa * 2500 / 1000 = 25012.5 paisa
  // HALF_UP => 25013 paisa ("250.13"), FLOOR/TRUNC => 25012 paisa ("250.12")
  const halfUp = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-hu',
      tenantId: TENANT_A,
      expiryRiskAssessments: [exp],
      verifiedValuations: [makeValuation({ valuationBasis: 'disposal_cost_basis', unitCostPaisa: '10005' })],
      policy: { ...DEFAULT_POLICY, financialRoundingMode: RoundingMode.HalfUp },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(halfUp.ok, true);
  const finHU = halfUp.assessment!.recommendations[0].impact.financialImpact;
  assert.equal(finHU.status, 'VERIFIED_EXPOSURE_CALCULATED');
  assert.equal(finHU.amountPaisa, '25013');
  assert.equal(finHU.amountDecimalString, '250.13');
  assert.equal(finHU.isVerifiedCostBasis, true);
  assert.equal(finHU.isProjectedSavingsOrMargin, false);

  const floorRes = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-fl',
      tenantId: TENANT_A,
      expiryRiskAssessments: [exp],
      verifiedValuations: [makeValuation({ valuationBasis: 'disposal_cost_basis', unitCostPaisa: '10005' })],
      policy: { ...DEFAULT_POLICY, financialRoundingMode: RoundingMode.Floor },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(floorRes.assessment!.recommendations[0].impact.financialImpact.amountPaisa, '25012');
  assert.equal(floorRes.assessment!.recommendations[0].impact.financialImpact.amountDecimalString, '250.12');

  // Conflicting valuation records rejected
  const conflictVal = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-cv',
      tenantId: TENANT_A,
      expiryRiskAssessments: [exp],
      verifiedValuations: [
        makeValuation({ valuationId: 'v-1', unitCostPaisa: '1000' }),
        makeValuation({ valuationId: 'v-2', unitCostPaisa: '2000' }),
      ],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(conflictVal.ok, false);
  assert.ok(conflictVal.findings.some((f) => f.code === RecommendationEngineFindingCode.ConflictingValuationRecords));
});

test('7. P3.7.4 replenishment and transfer planning handoffs without duplicate planning', () => {
  const sh = makeStockHealth('sh-handoff', '10000');
  const whi = evaluateWarehouseIntelligence(
    {
      assessmentId: 'whi-handoff',
      tenantId: TENANT_A,
      warehouses: [
        {
          warehouseId: WH_1,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_1,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_1, '80000'),
            },
          ],
        },
        {
          warehouseId: WH_2,
          tenantId: TENANT_A,
          evidenceAvailability: EvidenceAvailabilityState.Present,
          products: [
            {
              warehouseId: WH_2,
              productId: PROD_1,
              baseUnitId: UNIT_KG,
              scopeLevel: 'warehouse',
              p36AvailabilitySnapshot: makeP36(WH_2, '20000'),
            },
          ],
        },
      ],
      policy: {
        policyId: 'whi-p1',
        policyVersion: 'v1',
        maxSingleWarehouseShareBps: 7000,
        maxSnapshotTimeSkewMs: 3_600_000,
        maxEvidenceAgeMs: 86_400_000,
      },
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(whi.ok, true);

  const mockReplan: ReplenishmentRecommendationResult = {
    planId: 'rplan-1' as ReplenishmentRecommendationResult['planId'],
    outcome: PlanningOutcome.ReadyForReview,
    validationOutcome: 'VALID',
    replenishmentRequired: true,
    recommendedQty: '50000',
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    position: {
      trackingMode: 'non_batch',
      productId: PROD_1,
      baseUnitId: UNIT_KG,
      batchId: null,
      expiryDate: null,
      batchEvidenceRef: null,
    },
    calculation: null,
    includedTransferRefs: [],
    excludedTransferRefs: [],
    donorSummaries: [],
    policyRefs: [],
    reasons: [],
    inputIssues: [],
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  };

  const mockTransfer: TransferQuantityPlanResult = {
    planId: asTransferPlanId('tplan-1'),
    outcome: PlanningOutcome.ReadyForReview,
    limitingConstraint: null,
    sourceWarehouse: { tenantId: TENANT_A, warehouseId: WH_2 },
    destinationWarehouse: { tenantId: TENANT_A, warehouseId: WH_1 },
    position: {
      trackingMode: 'non_batch',
      productId: PROD_1,
      baseUnitId: UNIT_KG,
      batchId: null,
      expiryDate: null,
      batchEvidenceRef: null,
    },
    quantities: {
      requestedTransferQty: '10000',
      destinationNeedQty: '10000',
      destinationInboundPendingQty: '0',
      effectiveDestinationNeedQty: '10000',
      sourceNetAvailableQty: '20000',
      sourceOutboundPendingQty: '0',
      sourceProtectedBufferQty: '0',
      sourceExistingClaimedQty: '0',
      eligibleSourceSurplusQty: '20000',
      batchEligibleQty: null,
      recommendedTransferQty: '10000',
      rejectedShortfallQty: '0',
      reviewRequiredQty: '0',
    },
    proposedBatchAllocations: [],
    excludedBatches: [],
    includedPendingTransferRefs: [],
    policyRefs: [],
    reasons: [],
    nonClaims: ADVISORY_PLANNING_NON_CLAIMS,
  };

  const res = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-handoff',
      tenantId: TENANT_A,
      stockHealthAssessments: [sh],
      warehouseIntelligenceSummaries: [whi.summary!],
      replenishmentPlanResults: [mockReplan],
      transferPlanResults: [mockTransfer],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(res.ok, true);
  const replanRec = res.assessment!.recommendations.find(
    (r) => r.actionType === 'REQUEST_REPLENISHMENT_PLAN_EVALUATION',
  );
  assert.equal(replanRec?.planningHandoff.authority, 'p374_replenishment_rules');
  assert.equal(replanRec?.planningHandoff.planId, 'rplan-1');
  assert.equal(replanRec?.planningHandoff.recommendedQty, '50000');
  assert.equal(replanRec?.planningHandoff.isDuplicatedCalculation, false);
  assert.equal(replanRec?.planningHandoff.isExecuted, false);

  const transferRec = res.assessment!.recommendations.find(
    (r) => r.actionType === 'REQUEST_TRANSFER_PLAN_EVALUATION',
  );
  assert.equal(transferRec?.planningHandoff.authority, 'p374_transfer_quantity_planning');
  assert.equal(transferRec?.planningHandoff.planId, 'tplan-1');
  assert.equal(transferRec?.planningHandoff.recommendedQty, '10000');
  assert.equal(transferRec?.planningHandoff.isDuplicatedCalculation, false);
});

test('8. determinism, stable IDs, deep freeze, unsafe objects, and JSON safety', () => {
  const sh = makeStockHealth('sh-det', '10000');
  const exp = makeExpiry('exp-det', true, '2500');

  const r1 = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-det',
      tenantId: TENANT_A,
      stockHealthAssessments: [sh],
      expiryRiskAssessments: [exp],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  const r2 = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-det',
      tenantId: TENANT_A,
      expiryRiskAssessments: [exp],
      stockHealthAssessments: [sh],
      policy: DEFAULT_POLICY,
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r1.assessment!.schemaVersion, RECOMMENDATION_ENGINE_SCHEMA_VERSION);
  assert.equal(r1.assessment!.algorithmVersion, RECOMMENDATION_ENGINE_ALGORITHM_VERSION);
  assert.deepEqual(r1.assessment!.nonClaims, RECOMMENDATION_NON_CLAIMS);
  assert.equal(Object.isFrozen(r1.assessment), true);
  assert.equal(Object.isFrozen(r1.assessment!.recommendations), true);
  assert.equal(
    JSON.stringify(serializeRecommendationAssessmentForJson(r1.assessment!)),
    JSON.stringify(serializeRecommendationAssessmentForJson(r2.assessment!)),
  );
  assert.match(r1.assessment!.recommendations[0].recommendationId, /^rec-[0-9a-f]{16}$/);

  // Getter trap (never invoked)
  let trapped = false;
  const evil: Record<string, unknown> = { assessmentId: 'rec-evil', tenantId: TENANT_A };
  Object.defineProperty(evil, 'policy', {
    enumerable: true,
    get() {
      trapped = true;
      return null;
    },
  });
  const getterRes = evaluateRecommendationsAndImpact(evil, {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_ALL,
    referenceTime: REF_TIME,
  });
  assert.equal(getterRes.ok, false);
  assert.equal(trapped, false);
  assert.ok(getterRes.findings.some((f) => f.code === RecommendationEngineFindingCode.UnsafeObjectStructure));

  // Prototype pollution key
  const protoInput = JSON.parse(
    `{"__proto__":{"polluted":true},"assessmentId":"rec-proto","tenantId":"${TENANT_A}"}`,
  );
  const protoRes = evaluateRecommendationsAndImpact(protoInput, {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_ALL,
    referenceTime: REF_TIME,
  });
  assert.equal(protoRes.ok, false);
  assert.ok(protoRes.findings.some((f) => f.code === RecommendationEngineFindingCode.PrototypePollutionKey));

  // Non-plain Date instance rejected
  const dateRes = evaluateRecommendationsAndImpact(
    {
      assessmentId: 'rec-date',
      tenantId: TENANT_A,
      policy: null,
      verifiedValuations: [
        makeValuation({ observedAt: new Date('2026-06-15T10:00:00Z') as unknown as string }),
      ],
    },
    { trustedTenantContext: TRUSTED_CTX_A, warehouseAccessGrant: GRANT_ALL, referenceTime: REF_TIME },
  );
  assert.equal(dateRes.ok, false);
  assert.ok(dateRes.findings.some((f) => f.code === RecommendationEngineFindingCode.UnsafeObjectStructure));
});
