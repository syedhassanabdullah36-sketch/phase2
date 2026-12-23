/**
 * P3.8.4 — Adversarial Tests for Stock Health & Stockout Risk Engine.
 *
 * Covers provenance, tenant/scope isolation, MW-GAP-10, staleness, incomplete
 * evidence, non-calibrated forecasts, missing/zero/negative demand & stock,
 * threshold boundaries, unconfigured policy, exact BigInt rounding/overflow,
 * conflicting inputs, determinism, immutability, unsafe objects, and JSON safety.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  buildDemandProfile,
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  DemandForecastMethod,
  DemandPeriodStatus,
  DemandRoundingMode,
  generateDemandForecast,
  validateDemandEvidence,
} from '../src/shared/demandIntelligence.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import {
  EvidenceAvailabilityState,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  SupportedEvidenceCategory,
  validateAndNormalizeInventoryEvidenceSnapshot,
} from '../src/shared/inventoryEvidenceContracts.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  evaluateStockHealthAndRisk,
  serializeStockHealthAssessmentForJson,
  StockRiskFindingCode,
  type P36AvailabilityAuthorityInput,
  type StockHealthPolicy,
} from '../src/shared/stockHealthRisk.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Shared Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-p384-a' as TenantId;
const TENANT_B = 'tenant-p384-b' as TenantId;
const WH_1 = asWarehouseId('wh-001');
const WH_2 = asWarehouseId('wh-002');
const PROD_1 = 'prod-oil-5l' as ProductId;
const PROD_2 = 'prod-salt-1kg' as ProductId;
const UNIT_L = 'unit-l' as UnitId;
const UNIT_KG = 'unit-kg' as UnitId;

const TRUSTED_CTX_A: TenantContext = {
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
};

const UNTRUSTED_CTX_A: TenantContext = {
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

const GRANT_UNAVAILABLE: WarehouseAccessGrant = {
  status: 'unavailable',
  tenantId: TENANT_A,
  source: 'unconfigured',
  allowedWarehouseIds: [],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
};

const DEFAULT_POLICY: StockHealthPolicy = {
  policyId: 'pol-stock-health-1',
  policyVersion: 'v1',
  criticalDaysThresholdScaled: '3000', // 3.000 days
  lowDaysThresholdScaled: '7000',      // 7.000 days
  watchDaysThresholdScaled: '14000',   // 14.000 days
  roundingMode: DemandRoundingMode.HalfUp,
  maxAvailabilityAgeMs: 3_600_000,
};

function makeP36Snapshot(
  totalNetAvailableQty: string,
  overrides: Partial<P36AvailabilityAuthorityInput> = {},
): P36AvailabilityAuthorityInput {
  return {
    ok: true,
    isReadOnly: true,
    executionAuthorized: false,
    mutatedState: false,
    tenantId: TENANT_A,
    warehouseId: WH_1,
    productId: PROD_1,
    baseUnitId: UNIT_L,
    availabilityBasis: 'physical_available',
    reservationSubtractedOnce: true,
    totalNetAvailableQty,
    completeness: { isComplete: true, status: 'complete' },
    asOf: '2026-12-22T05:00:00.000Z',
    snapshotRefId: 'p36-snap-001',
    ...overrides,
  };
}

function makeDemandProfileAndForecast(values: readonly string[], condition: EvidenceCondition = EvidenceCondition.Verified) {
  const startDate = '2026-12-01';
  const addDay = (idx: number) =>
    new Date(Date.UTC(2026, 11, 1) + idx * 86_400_000).toISOString().slice(0, 10);
  const observations = values.map((v, idx) => {
    const d = addDay(idx);
    return {
      observationId: `obs-${idx + 1}`,
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      period: { startDate: d, endDate: d, timezone: 'UTC' },
      semanticType: 'caller_supplied_historical_demand',
      status: v === '0' ? DemandPeriodStatus.ZeroDemand : DemandPeriodStatus.Observed,
      quantity: { scaledInteger: v, scale: QUANTITY_SCALE },
      source: {
        sourceRefId: `dmd-src-${idx + 1}`,
        sourceSystem: 'caller_history_export',
        sourceRevision: 'r1',
        tenantId: TENANT_A,
        observedAt: '2026-12-22T05:00:00.000Z',
        condition,
      },
    };
  });
  const ev = validateDemandEvidence(
    {
      schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
      evidenceId: 'dmd-ev-p384',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      observationWindow: { startDate, endDate: addDay(values.length - 1), timezone: 'UTC' },
      generatedAt: '2026-12-22T05:05:00.000Z',
      observations,
    },
    {
      trustedTenantContext: TRUSTED_CTX_A,
      warehouseAccessGrant: GRANT_WH1,
      verifiedProductIds: [PROD_1],
      referenceTime: '2026-12-22T05:10:00.000Z',
    },
  );
  const prof = buildDemandProfile(ev.evidence!, ev.quality);
  const fc = generateDemandForecast(ev.evidence!, ev.quality, {
    method: DemandForecastMethod.SimpleMovingAverage,
    windowSize: Math.min(3, values.length),
    horizonDays: 3,
  });
  return { ev, prof: prof.profile!, fc: fc.forecast! };
}

function makeP382Evidence(
  sourceSystem: string,
  qty: string | null,
  availability: EvidenceAvailabilityState = EvidenceAvailabilityState.Present,
  condition: EvidenceCondition = EvidenceCondition.Verified,
) {
  return validateAndNormalizeInventoryEvidenceSnapshot(
    {
      schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
      snapshotId: 'ev-p384-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      isBatchTracked: false,
      generatedAt: '2026-12-22T05:05:00.000Z',
      entries: [
        {
          category: SupportedEvidenceCategory.AvailableQuantity,
          availability,
          value: qty !== null ? { scaledInteger: qty, scale: QUANTITY_SCALE } : null,
          source:
            availability === EvidenceAvailabilityState.Present
              ? {
                  sourceRefId: 'avail-src-1',
                  sourceSystem,
                  sourceRevision: 'rev-1',
                  tenantId: TENANT_A,
                  observedAt: '2026-12-22T05:00:00.000Z',
                  condition,
                }
              : null,
        },
        {
          category: SupportedEvidenceCategory.BatchExpiry,
          availability: EvidenceAvailabilityState.NotApplicable,
          value: null,
          source: null,
        },
      ],
    },
    {
      trustedTenantContext: TRUSTED_CTX_A,
      warehouseAccessGrant: GRANT_WH1,
      verifiedProductIds: [PROD_1],
      referenceTime: '2026-12-22T05:10:00.000Z',
      maxAgeMs: 3_600_000,
    },
  );
}

const BASE_OPTS = {
  trustedTenantContext: TRUSTED_CTX_A,
  warehouseAccessGrant: GRANT_WH1,
  referenceTime: '2026-12-22T05:10:00.000Z',
};

// ---------------------------------------------------------------------------
// 1 & 2: Availability Provenance, Tenant/Scope Mismatch & MW-GAP-10
// ---------------------------------------------------------------------------

test('1 & 2: P3.6 authority provenance, untrusted raw ledger rejection, tenant/scope mismatch & MW-GAP-10', () => {
  const { prof } = makeDemandProfileAndForecast(['10000', '10000', '10000', '10000', '10000', '10000']);

  // Valid P3.6 snapshot -> 100.000 / 10.000 = 10.000 days -> WATCH / LOW risk
  const okRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-ok-1',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      p36AvailabilitySnapshot: makeP36Snapshot('100000'),
      demandProfile: prof,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.assessment?.healthStatus, 'WATCH');
  assert.equal(okRes.assessment?.stockoutRisk.riskLevel, 'LOW');
  assert.equal(okRes.assessment?.evidenceConfidence, 'HIGH');
  assert.equal(okRes.assessment?.dataQualityStatus, 'VALID');
  assert.equal(okRes.assessment?.coverage.estimatedDaysOfCoverage?.decimalString, '10.000');
  assert.equal(okRes.assessment?.coverage.estimatedDaysOfCoverage?.isGuaranteedStockoutDate, false);
  assert.equal(okRes.assessment?.nonClaims.isAvailabilityCalculator, false);
  assert.equal(okRes.assessment?.nonClaims.isReplenishmentRecommendation, false);
  assert.equal(okRes.assessment?.nonClaims.isExpiryRiskAssessment, false);
  assert.equal(okRes.assessment?.nonClaims.isDeadOrExcessStockAssessment, false);

  // Valid P3.8.2 evidence sourced from 'stock_projection' accepted
  const evOk = makeP382Evidence('stock_projection', '200000');
  const p382Res = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-p382-ok',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_L,
      inventoryEvidence: { snapshot: evOk.snapshot!, quality: evOk.quality },
      demandProfile: prof,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(p382Res.ok, true);
  assert.equal(p382Res.assessment?.healthStatus, 'HEALTHY');
  assert.equal(p382Res.assessment?.stockoutRisk.riskLevel, 'MINIMAL');
  assert.equal(p382Res.assessment?.coverage.availabilityBasis, 'p382_evidence_p36_sourced');

  // Untrusted P3.8.2 sourceSystem ('raw_ledger') rejected critically!
  const evBad = makeP382Evidence('raw_ledger', '200000');
  const badSrcRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-bad-src',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      inventoryEvidence: { snapshot: evBad.snapshot!, quality: evBad.quality },
      demandProfile: prof,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(badSrcRes.ok, false);
  assert.ok(badSrcRes.findings.some((f) => f.code === StockRiskFindingCode.UntrustedAvailabilityProvenance));

  // Tampered P3.6 snapshot (reservationSubtractedOnce: false) rejected!
  const tamperedRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-tampered',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('100000', {
        reservationSubtractedOnce: false as unknown as true,
      }),
      demandProfile: prof,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(tamperedRes.ok, false);
  assert.ok(tamperedRes.findings.some((f) => f.code === StockRiskFindingCode.UntrustedAvailabilityProvenance));

  // Untrusted tenant context rejected
  assert.equal(
    evaluateStockHealthAndRisk(
      {
        assessmentId: 'stk-untrusted',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        p36AvailabilitySnapshot: makeP36Snapshot('100000'),
        policy: DEFAULT_POLICY,
      },
      { ...BASE_OPTS, trustedTenantContext: UNTRUSTED_CTX_A },
    ).ok,
    false,
  );

  // Cross-tenant P3.6 snapshot rejected
  const crossTenant = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-cross',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('100000', { tenantId: TENANT_B }),
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(crossTenant.ok, false);
  assert.ok(crossTenant.findings.some((f) => f.code === StockRiskFindingCode.CrossTenantEvidence));

  // MW-GAP-10: unavailable grant fails closed
  const mwRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-mw',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('100000'),
      policy: DEFAULT_POLICY,
    },
    { ...BASE_OPTS, warehouseAccessGrant: GRANT_UNAVAILABLE },
  );
  assert.equal(mwRes.ok, false);
  assert.ok(mwRes.findings.some((f) => f.code === StockRiskFindingCode.UnverifiableWarehouseReference));

  // Product / warehouse / unit mismatches rejected
  assert.ok(
    evaluateStockHealthAndRisk(
      {
        assessmentId: 'stk-pm',
        tenantId: TENANT_A,
        productId: PROD_2,
        warehouseId: WH_1,
        p36AvailabilitySnapshot: makeP36Snapshot('100000'),
        policy: DEFAULT_POLICY,
      },
      BASE_OPTS,
    ).findings.some((f) => f.code === StockRiskFindingCode.ProductMismatch),
  );
  assert.ok(
    evaluateStockHealthAndRisk(
      {
        assessmentId: 'stk-wm',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_2,
        p36AvailabilitySnapshot: makeP36Snapshot('100000'),
        policy: DEFAULT_POLICY,
      },
      { ...BASE_OPTS, warehouseAccessGrant: { ...GRANT_WH1, allowedWarehouseIds: [WH_1, WH_2] } },
    ).findings.some((f) => f.code === StockRiskFindingCode.WarehouseMismatch),
  );
  assert.ok(
    evaluateStockHealthAndRisk(
      {
        assessmentId: 'stk-um',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        baseUnitId: UNIT_KG,
        p36AvailabilitySnapshot: makeP36Snapshot('100000'),
        policy: DEFAULT_POLICY,
      },
      BASE_OPTS,
    ).findings.some((f) => f.code === StockRiskFindingCode.UnitMismatch),
  );
});

// ---------------------------------------------------------------------------
// 3 & 4: Stale/Incomplete Evidence & Non-Calibrated Forecast Handling
// ---------------------------------------------------------------------------

test('3 & 4: stale/incomplete evidence & non-calibrated forecast opt-in policy', () => {
  const { prof, fc } = makeDemandProfileAndForecast(['10000', '10000', '10000', '10000', '10000', '10000']);

  // Stale P3.6 snapshot (asOf is > maxAvailabilityAgeMs behind referenceTime)
  const staleRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-stale',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('100000', { asOf: '2026-12-20T00:00:00.000Z' }),
      demandProfile: prof,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(staleRes.ok, true);
  assert.equal(staleRes.dataQualityStatus, 'STALE');
  assert.equal(staleRes.evidenceConfidence, 'LOW'); // strictly separate from risk level!
  assert.ok(staleRes.findings.some((f) => f.code === StockRiskFindingCode.StaleAvailabilityEvidence));

  // Incomplete P3.6 snapshot lowers confidence to MODERATE
  const incRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-inc',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('100000', {
        completeness: { isComplete: false, status: 'incomplete_missing_projection' },
      }),
      demandProfile: prof,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(incRes.dataQualityStatus, 'INSUFFICIENT_DATA');
  assert.equal(incRes.evidenceConfidence, 'MODERATE');

  // Forecast withheld by default when allowNonCalibratedForecast is false/omitted
  const deniedFc = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-fc-denied',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('100000'),
      demandForecast: fc,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(deniedFc.assessment?.coverage.status, 'UNAVAILABLE_NO_ELIGIBLE_DEMAND');
  assert.equal(deniedFc.assessment?.healthStatus, 'INSUFFICIENT_DATA');
  assert.ok(deniedFc.findings.some((f) => f.code === StockRiskFindingCode.ForecastDisallowedByPolicy));

  // Forecast accepted when explicitly opted in, preserving NOT_CALIBRATED & isDemandForecast: true
  const allowedFc = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-fc-ok',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('50000'),
      demandForecast: fc,
      policy: { ...DEFAULT_POLICY, allowNonCalibratedForecast: true },
    },
    BASE_OPTS,
  );
  assert.equal(allowedFc.ok, true);
  assert.equal(allowedFc.assessment?.coverage.demandBasis, 'non_calibrated_baseline_forecast');
  assert.equal(allowedFc.assessment?.coverage.isDemandForecast, true);
  assert.equal(allowedFc.assessment?.coverage.isDemandCalibrated, false);
  assert.equal(allowedFc.assessment?.sourceProvenance.forecastConfidenceCalibration, 'NOT_CALIBRATED');
  assert.equal(allowedFc.assessment?.evidenceConfidence, 'MODERATE');
  assert.equal(allowedFc.assessment?.dataQualityStatus, 'QUALIFIED');
  assert.equal(allowedFc.assessment?.healthStatus, 'LOW');
  assert.equal(allowedFc.assessment?.stockoutRisk.riskLevel, 'MEDIUM');
  assert.ok(allowedFc.findings.some((f) => f.code === StockRiskFindingCode.NonCalibratedForecastUsed));
});

// ---------------------------------------------------------------------------
// 5, 6 & 7: Missing/Zero/Negative Demand & Stock, Thresholds & Unconfigured Policy
// ---------------------------------------------------------------------------

test('5, 6 & 7: missing/zero/negative demand & stock, threshold boundaries & unconfigured policy', () => {
  const { prof: zeroProf } = makeDemandProfileAndForecast(['0', '0', '0', '0', '0', '0']);
  const { prof: posProf } = makeDemandProfileAndForecast(['10000', '10000', '10000', '10000', '10000', '10000']);

  // Zero demand -> UNDEFINED_ZERO_DEMAND (never divides by zero)
  const zeroDmd = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-zero-dmd',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('50000'),
      demandProfile: zeroProf,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(zeroDmd.assessment?.coverage.status, 'UNDEFINED_ZERO_DEMAND');
  assert.equal(zeroDmd.assessment?.coverage.estimatedDaysOfCoverage, null);
  assert.equal(zeroDmd.assessment?.healthStatus, 'INSUFFICIENT_DATA');
  assert.equal(zeroDmd.assessment?.stockoutRisk.riskLevel, 'INDETERMINATE');

  // Negative demand rate injected -> rejected
  const negProf = JSON.parse(JSON.stringify(posProf));
  negProf.observedDemand.averageDailyDemand.scaledInteger = '-1000';
  const negDmd = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-neg-dmd',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('50000'),
      demandProfile: negProf,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(negDmd.ok, false);
  assert.ok(negDmd.findings.some((f) => f.code === StockRiskFindingCode.NegativeDemandForbidden));

  // Missing available stock (NOT_PROVIDED in P3.8.2) -> never treated as zero!
  const evMissing = makeP382Evidence('stock_projection', null, EvidenceAvailabilityState.Missing);
  const missStock = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-miss-stock',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      inventoryEvidence: { snapshot: evMissing.snapshot!, quality: evMissing.quality },
      demandProfile: posProf,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(missStock.assessment?.coverage.status, 'UNAVAILABLE_NO_AVAILABLE_STOCK');
  assert.equal(missStock.assessment?.healthStatus, 'INSUFFICIENT_DATA');
  assert.equal(missStock.assessment?.stockoutRisk.riskLevel, 'INDETERMINATE');

  // Explicit zero stock -> OUT_OF_STOCK / CRITICAL factual_zero_stock (even if policy unconfigured!)
  const zeroStock = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-zero-stock',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('0'),
      demandProfile: posProf,
      policy: null,
    },
    BASE_OPTS,
  );
  assert.equal(zeroStock.assessment?.healthStatus, 'OUT_OF_STOCK');
  assert.equal(zeroStock.assessment?.stockoutRisk.riskLevel, 'CRITICAL');
  assert.equal(zeroStock.assessment?.stockoutRisk.riskBasis, 'factual_zero_stock');
  assert.equal(zeroStock.assessment?.policyStatus, 'UNCONFIGURED');
  assert.equal(zeroStock.assessment?.coverage.estimatedDaysOfCoverage?.decimalString, '0.000');

  // Unconfigured policy with positive stock -> UNCONFIGURED_POLICY (never invents thresholds)
  const unconf = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-unconf',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('20000'),
      demandProfile: posProf,
      policy: null,
    },
    BASE_OPTS,
  );
  assert.equal(unconf.assessment?.healthStatus, 'UNCONFIGURED_POLICY');
  assert.equal(unconf.assessment?.stockoutRisk.riskLevel, 'UNCONFIGURED_POLICY');
  assert.equal(unconf.assessment?.coverage.estimatedDaysOfCoverage?.decimalString, '2.000');

  // Exact threshold boundaries: 3.000 -> CRITICAL_LOW; 3.001 -> LOW; 7.000 -> LOW; 7.001 -> WATCH; 14.000 -> WATCH; 14.001 -> HEALTHY
  const checkHealth = (qty: string) =>
    evaluateStockHealthAndRisk(
      {
        assessmentId: 'stk-b',
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        p36AvailabilitySnapshot: makeP36Snapshot(qty),
        demandProfile: posProf,
        policy: DEFAULT_POLICY,
      },
      BASE_OPTS,
    ).assessment?.healthStatus;
  assert.equal(checkHealth('30000'), 'CRITICAL_LOW');
  assert.equal(checkHealth('30010'), 'LOW');
  assert.equal(checkHealth('70000'), 'LOW');
  assert.equal(checkHealth('70010'), 'WATCH');
  assert.equal(checkHealth('140000'), 'WATCH');
  assert.equal(checkHealth('140010'), 'HEALTHY');

  // Invalid threshold ordering rejected (critical > low)
  const badPol = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-bad-pol',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('50000'),
      policy: { ...DEFAULT_POLICY, criticalDaysThresholdScaled: '9000', lowDaysThresholdScaled: '7000' },
    },
    BASE_OPTS,
  );
  assert.equal(badPol.ok, false);
  assert.ok(badPol.findings.some((f) => f.code === StockRiskFindingCode.InvalidPolicy));
});

// ---------------------------------------------------------------------------
// 8, 9, 10, 11 & 12: Rounding, Overflow, Conflicts, Determinism, Unsafe Objects & JSON
// ---------------------------------------------------------------------------

test('8, 9, 10, 11 & 12: exact BigInt rounding/overflow, conflicting inputs, determinism, immutability, unsafe objects & JSON', () => {
  const { prof } = makeDemandProfileAndForecast(['3000', '3000', '3000', '3000', '3000', '3000']);
  const { prof: unrelProf } = makeDemandProfileAndForecast(
    ['10000', '10000', '10000', '10000', '10000', '10000'],
    EvidenceCondition.Conflicting,
  );

  // 10.000 / 3.000 = 3.333333... -> HALF_UP = 3333, CEIL = 3334, FLOOR = 3333
  const rHalf = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-rh',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('10000'),
      demandProfile: prof,
      policy: { ...DEFAULT_POLICY, roundingMode: DemandRoundingMode.HalfUp },
    },
    BASE_OPTS,
  );
  const rCeil = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-rc',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('10000'),
      demandProfile: prof,
      policy: { ...DEFAULT_POLICY, roundingMode: DemandRoundingMode.Ceil },
    },
    BASE_OPTS,
  );
  assert.equal(rHalf.assessment?.coverage.estimatedDaysOfCoverage?.scaledInteger, '3333');
  assert.equal(rHalf.assessment?.coverage.estimatedDaysOfCoverage?.wholeDaysFloor, '3');
  assert.equal(rCeil.assessment?.coverage.estimatedDaysOfCoverage?.scaledInteger, '3334');

  // Coverage overflow (MAX_INVENTORY_SCALED_QUANTITY / 1n * 1000n > MAX)
  const { prof: tinyProf } = makeDemandProfileAndForecast(['1', '1', '1', '1', '1', '1']);
  const ovRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-ov',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot(MAX_INVENTORY_SCALED_QUANTITY.toString()),
      demandProfile: tinyProf,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(ovRes.ok, false);
  assert.ok(ovRes.findings.some((f) => f.code === StockRiskFindingCode.ArithmeticOverflow));

  // Conflicting P3.6 vs P3.8.2 available quantities rejected
  const evDiff = makeP382Evidence('stock_projection', '99999');
  const conflictRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-conflict',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('50000'),
      inventoryEvidence: { snapshot: evDiff.snapshot!, quality: evDiff.quality },
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(conflictRes.ok, false);
  assert.ok(conflictRes.findings.some((f) => f.code === StockRiskFindingCode.ConflictingInputs));

  // Unreliable demand profile yields UNRELIABLE_EVIDENCE / INDETERMINATE
  const unrelRes = evaluateStockHealthAndRisk(
    {
      assessmentId: 'stk-unrel-dmd',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      p36AvailabilitySnapshot: makeP36Snapshot('50000'),
      demandProfile: unrelProf,
      policy: DEFAULT_POLICY,
    },
    BASE_OPTS,
  );
  assert.equal(unrelRes.ok, true);
  assert.equal(unrelRes.assessment?.healthStatus, 'UNRELIABLE_EVIDENCE');
  assert.equal(unrelRes.assessment?.stockoutRisk.riskLevel, 'INDETERMINATE');
  assert.equal(unrelRes.assessment?.evidenceConfidence, 'LOW');

  // Prototype pollution & getter trap (getter never invoked)
  const protoInput = JSON.parse(`{"assessmentId":"a","__proto__":{"polluted":true}}`);
  const protoRes = evaluateStockHealthAndRisk(protoInput, BASE_OPTS);
  assert.equal(protoRes.ok, false);
  assert.ok(protoRes.findings.some((f) => f.code === StockRiskFindingCode.PrototypePollutionKey));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  let called = false;
  const getterObj: Record<string, unknown> = { assessmentId: 'g' };
  Object.defineProperty(getterObj, 'tenantId', {
    enumerable: true,
    get() {
      called = true;
      return TENANT_A;
    },
  });
  const getterRes = evaluateStockHealthAndRisk(getterObj, BASE_OPTS);
  assert.equal(getterRes.ok, false);
  assert.equal(called, false);
  assert.ok(getterRes.findings.some((f) => f.code === StockRiskFindingCode.UnsafeObjectStructure));

  // Determinism, deep-freeze, zero mutation & JSON round-trip (zero raw BigInt)
  const input = {
    assessmentId: 'stk-det',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    p36AvailabilitySnapshot: makeP36Snapshot('10000'),
    demandProfile: prof,
    policy: DEFAULT_POLICY,
  };
  const before = JSON.stringify(input);
  const run1 = evaluateStockHealthAndRisk(input, BASE_OPTS);
  const run2 = evaluateStockHealthAndRisk(input, BASE_OPTS);
  assert.equal(JSON.stringify(input), before);
  assert.equal(Object.isFrozen(run1.assessment), true);
  assert.deepEqual(
    serializeStockHealthAssessmentForJson(run1.assessment!),
    serializeStockHealthAssessmentForJson(run2.assessment!),
  );
});
