/**
 * P3.8.3 — Adversarial Tests for Demand Intelligence & Forecasting Foundation.
 *
 * Covers all 23 required adversarial areas with independently calculated
 * BigInt expectations across SMA, WMA, SES, variability, trend classification,
 * rounding modes, security boundaries, and determinism.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  buildDemandProfile,
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  DEMAND_PROFILE_ALGORITHM_VERSION,
  DemandClassification,
  DemandFindingCode,
  DemandForecastMethod,
  DemandPeriodStatus,
  DemandRoundingMode,
  divideBigIntRounded,
  generateDemandForecast,
  MAX_FORECAST_HORIZON_DAYS,
  serializeDemandOutputForJson,
  validateDemandEvidence,
  type DemandValidationOptions,
} from '../src/shared/demandIntelligence.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../src/shared/inventory.ts';
import { INVENTORY_EVIDENCE_SCHEMA_VERSION } from '../src/shared/inventoryEvidenceContracts.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Shared Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-p383-a' as TenantId;
const TENANT_B = 'tenant-p383-b' as TenantId;
const WH_1 = asWarehouseId('wh-001');
const WH_2 = asWarehouseId('wh-002');
const PROD_1 = 'prod-flour-5kg';
const PROD_2 = 'prod-sugar-1kg';
const UNIT_KG = 'unit-kg';
const UNIT_BOX = 'unit-box';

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

function makeSource(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sourceRefId: id,
    sourceSystem: 'caller_history_export',
    sourceRevision: 'rev-1',
    tenantId: TENANT_A,
    observedAt: '2026-12-22T05:00:00.000Z',
    condition: EvidenceCondition.Verified,
    ...overrides,
  };
}

function addDays(iso: string, offset: number): string {
  const [y, m, d] = iso.split('-').map((n) => Number.parseInt(n, 10));
  return new Date(Date.UTC(y, m - 1, d) + offset * 86_400_000).toISOString().slice(0, 10);
}

function makeDailyObs(
  startDate: string,
  scaledValues: readonly (string | null)[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown>[] {
  return scaledValues.map((val, idx) => {
    const dt = addDays(startDate, idx);
    if (val === null) {
      return {
        observationId: `obs-${idx + 1}`,
        tenantId: TENANT_A,
        productId: PROD_1,
        warehouseId: WH_1,
        baseUnitId: UNIT_KG,
        period: { startDate: dt, endDate: dt, timezone: 'UTC' },
        semanticType: 'caller_supplied_historical_demand',
        status: DemandPeriodStatus.Missing,
        quantity: null,
        source: null,
        ...overrides,
      };
    }
    const isZero = val === '0';
    return {
      observationId: `obs-${idx + 1}`,
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      period: { startDate: dt, endDate: dt, timezone: 'UTC' },
      semanticType: 'caller_supplied_historical_demand',
      status: isZero ? DemandPeriodStatus.ZeroDemand : DemandPeriodStatus.Observed,
      quantity: { scaledInteger: val, scale: QUANTITY_SCALE },
      source: makeSource(`src-${idx + 1}`),
      ...overrides,
    };
  });
}

function makeEvidencePayload(
  startDate: string,
  endDate: string,
  observations: readonly Record<string, unknown>[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
    evidenceId: 'dmd-ev-001',
    tenantId: TENANT_A,
    productId: PROD_1,
    warehouseId: WH_1,
    baseUnitId: UNIT_KG,
    observationWindow: { startDate, endDate, timezone: 'UTC' },
    generatedAt: '2026-12-22T05:05:00.000Z',
    observations,
    ...overrides,
  };
}

function makeOptions(overrides: Partial<DemandValidationOptions> = {}): DemandValidationOptions {
  return {
    trustedTenantContext: TRUSTED_CTX_A,
    warehouseAccessGrant: GRANT_WH1,
    verifiedProductIds: [PROD_1],
    referenceTime: '2026-12-22T05:10:00.000Z',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1, 2 & 3: Valid Complete Observations, Explicit Zero vs Missing & Partial Coverage
// ---------------------------------------------------------------------------

test('1, 2 & 3: valid complete profile, explicit zero vs missing days & partial coverage', () => {
  // 10 days: [10, 0, 20, 10, 0, 10, 10, 10, 10, 20] (in whole units -> *1000)
  // sum = 100.000 (100000), eligible = 10, mean = 10.000 (10000), zeroDays = 2, positiveDays = 8
  const obs = makeDailyObs('2026-12-01', [
    '10000', '0', '20000', '10000', '0', '10000', '10000', '10000', '10000', '20000',
  ]);
  const evRes = validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-10', obs), makeOptions());
  assert.equal(evRes.ok, true);
  assert.equal(evRes.quality.status, 'VALID');
  assert.equal(evRes.evidence?.p382EvidenceSchemaVersion, INVENTORY_EVIDENCE_SCHEMA_VERSION);
  assert.equal(evRes.evidence?.nonClaims.isLiveSalesData, false);
  assert.equal(evRes.quality.isCompleteHistory, true);
  assert.equal(evRes.quality.observedDays, 8);
  assert.equal(evRes.quality.explicitZeroDemandDays, 2);
  assert.equal(evRes.quality.coverageRatioBps, 10_000);

  const profRes = buildDemandProfile(evRes.evidence!, evRes.quality);
  assert.equal(profRes.ok, true);
  const p = profRes.profile!;
  assert.equal(p.algorithmVersion, DEMAND_PROFILE_ALGORITHM_VERSION);
  assert.equal(p.isForecast, false);
  assert.equal(p.estimatedDemand, null);
  assert.equal(p.seasonalityStatus, 'NOT_ASSESSED_INSUFFICIENT_HISTORY');
  assert.equal(p.observedDemand.totalObservedDemand.scaledInteger, '100000');
  assert.equal(p.observedDemand.averageDailyDemand?.scaledInteger, '10000');
  assert.equal(p.observedDemand.explicitZeroDemandDays, 2);
  assert.equal(p.observedDemand.positiveDemandDays, 8);
  // Weekly buckets anchored to 2026-12-01: W1 (7 days: 10+0+20+10+0+10+10=60000), W2 (3 days: 10+10+20=40000)
  assert.equal(p.observedDemand.weeklyBuckets.length, 2);
  assert.equal(p.observedDemand.weeklyBuckets[0].totalObservedDemand.scaledInteger, '60000');
  assert.equal(p.observedDemand.weeklyBuckets[0].isCompleteWeek, true);
  assert.equal(p.observedDemand.weeklyBuckets[1].totalObservedDemand.scaledInteger, '40000');
  assert.equal(p.observedDemand.weeklyBuckets[1].bucketDayCount, 3);

  // Partial coverage: explicit MISSING + implicit gap + EXCLUDED (never treated as zero!)
  const partialObs = [
    ...makeDailyObs('2026-12-01', ['10000', null, '20000', '0']),
    {
      observationId: 'obs-excl',
      tenantId: TENANT_A,
      productId: PROD_1,
      warehouseId: WH_1,
      baseUnitId: UNIT_KG,
      period: { startDate: '2026-12-05', endDate: '2026-12-05', timezone: 'UTC' },
      semanticType: 'caller_supplied_historical_demand',
      status: DemandPeriodStatus.Excluded,
      quantity: null,
      source: makeSource('src-excl'),
      exclusionReason: 'stockout_censored',
    },
    // Days 2026-12-06 and 2026-12-07 omitted -> 2 implicit missing days
  ];
  const partEv = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-07', partialObs),
    makeOptions(),
  );
  assert.equal(partEv.ok, true);
  assert.equal(partEv.quality.status, 'INSUFFICIENT_DATA');
  assert.equal(partEv.quality.isCompleteHistory, false);
  assert.equal(partEv.quality.eligibleObservationDays, 3); // 10000, 20000, 0
  assert.equal(partEv.quality.missingDays, 3); // 1 explicit + 2 implicit
  assert.equal(partEv.quality.excludedDays, 1);
  // Coverage: 3 / 7 = 0.428571... -> 4286 bps (HALF_UP)
  assert.equal(partEv.quality.coverageRatioBps, 4286);

  const partProf = buildDemandProfile(partEv.evidence!, partEv.quality);
  assert.equal(partProf.ok, true);
  // Average daily demand MUST be (10000 + 20000 + 0) / 3 = 10000 (NOT /7 or /6!)
  assert.equal(partProf.profile?.observedDemand.averageDailyDemand?.scaledInteger, '10000');
  assert.equal(partProf.profile?.missingPeriods.dayCount, 3);
  assert.equal(partProf.profile?.excludedPeriods.dayCount, 1);
  assert.equal(partProf.profile?.classification, DemandClassification.InsufficientData);

  // Explicit ZERO_DEMAND carrying non-zero quantity MUST fail
  const badZero = makeDailyObs('2026-12-01', ['1000']);
  badZero[0].status = DemandPeriodStatus.ZeroDemand;
  const badZeroRes = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', badZero),
    makeOptions(),
  );
  assert.equal(badZeroRes.ok, false);
  assert.ok(badZeroRes.quality.findings.some((f) => f.code === DemandFindingCode.ZeroStatusQuantityMismatch));

  // MISSING carrying quantity 0 MUST fail (missing != zero)
  const missWithZero = makeDailyObs('2026-12-01', [null]);
  missWithZero[0].quantity = { scaledInteger: '0', scale: QUANTITY_SCALE };
  const missZeroRes = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', missWithZero),
    makeOptions(),
  );
  assert.equal(missZeroRes.ok, false);
  assert.ok(missZeroRes.quality.findings.some((f) => f.code === DemandFindingCode.ValueProvidedForUnavailable));
});

// ---------------------------------------------------------------------------
// 4, 5, 6, 7 & 8: Semantic Gate, Duplicates, Overlaps, Scope & Tenant Isolation
// ---------------------------------------------------------------------------

test('4, 5, 6, 7 & 8: semantic rejection, duplicate/overlapping periods, mixed product/warehouse/unit & tenant mismatch', () => {
  // Inventory movement semanticType rejected
  const movObs = makeDailyObs('2026-12-01', ['1000'], { semanticType: 'stock_issue' });
  const movRes = validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-01', movObs), makeOptions());
  assert.equal(movRes.ok, false);
  assert.ok(movRes.quality.findings.some((f) => f.code === DemandFindingCode.InvalidSemanticType));

  // Duplicate period rejected
  const dupObs = [
    ...makeDailyObs('2026-12-01', ['1000']),
    { ...makeDailyObs('2026-12-01', ['2000'])[0], observationId: 'obs-dup' },
  ];
  const dupRes = validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-02', dupObs), makeOptions());
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.quality.findings.some((f) => f.code === DemandFindingCode.DuplicatePeriod));

  // Overlapping period rejected
  const ovObs = [
    {
      ...makeDailyObs('2026-12-01', ['3000'])[0],
      observationId: 'obs-a',
      period: { startDate: '2026-12-01', endDate: '2026-12-03', timezone: 'UTC' },
    },
    {
      ...makeDailyObs('2026-12-02', ['4000'])[0],
      observationId: 'obs-b',
      period: { startDate: '2026-12-02', endDate: '2026-12-04', timezone: 'UTC' },
    },
  ];
  const ovRes = validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-05', ovObs), makeOptions());
  assert.equal(ovRes.ok, false);
  assert.ok(ovRes.quality.findings.some((f) => f.code === DemandFindingCode.OverlappingPeriod));

  // Mixed product, warehouse, unit & timezone rejected
  const mixProd = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', makeDailyObs('2026-12-01', ['1000'], { productId: PROD_2 })),
    makeOptions(),
  );
  assert.equal(mixProd.ok, false);
  assert.ok(mixProd.quality.findings.some((f) => f.code === DemandFindingCode.ProductMismatch));

  const mixWh = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', makeDailyObs('2026-12-01', ['1000'], { warehouseId: WH_2 })),
    makeOptions(),
  );
  assert.equal(mixWh.ok, false);
  assert.ok(mixWh.quality.findings.some((f) => f.code === DemandFindingCode.WarehouseMismatch));

  const mixUnit = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', makeDailyObs('2026-12-01', ['1000'], { baseUnitId: UNIT_BOX })),
    makeOptions(),
  );
  assert.equal(mixUnit.ok, false);
  assert.ok(mixUnit.quality.findings.some((f) => f.code === DemandFindingCode.UnitMismatch));

  const mixTz = validateDemandEvidence(
    makeEvidencePayload(
      '2026-12-01',
      '2026-12-01',
      makeDailyObs('2026-12-01', ['1000'], {
        period: { startDate: '2026-12-01', endDate: '2026-12-01', timezone: 'Asia/Karachi' },
      }),
    ),
    makeOptions(),
  );
  assert.equal(mixTz.ok, false);
  assert.ok(mixTz.quality.findings.some((f) => f.code === DemandFindingCode.TimezoneMismatch));

  // Tenant mismatch & untrusted TenantContext rejected
  const untrusted = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', makeDailyObs('2026-12-01', ['1000'])),
    makeOptions({ trustedTenantContext: UNTRUSTED_CTX_A }),
  );
  assert.equal(untrusted.ok, false);
  assert.ok(untrusted.quality.findings.some((f) => f.code === DemandFindingCode.UntrustedTenantContext));

  const crossTenant = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', makeDailyObs('2026-12-01', ['1000'], { tenantId: TENANT_B })),
    makeOptions(),
  );
  assert.equal(crossTenant.ok, false);
  assert.ok(crossTenant.quality.findings.some((f) => f.code === DemandFindingCode.CrossTenantEvidence));
});

// ---------------------------------------------------------------------------
// 9, 10, 11, 12 & 13: Precision, Overflow, Negatives, Timestamps, Provenance & Unreliable Evidence
// ---------------------------------------------------------------------------

test('9, 10, 11, 12 & 13: quantity scale, overflow, negatives, future timestamps, missing provenance & unreliable evidence', () => {
  // Invalid scale / negative / float / overflow
  const badScale = makeDailyObs('2026-12-01', ['1000']);
  badScale[0].quantity = { scaledInteger: '1000', scale: 100 };
  assert.ok(
    validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-01', badScale), makeOptions())
      .quality.findings.some((f) => f.code === DemandFindingCode.InvalidQuantityScale),
  );

  const negQty = makeDailyObs('2026-12-01', ['-1000']);
  assert.ok(
    validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-01', negQty), makeOptions())
      .quality.findings.some((f) => f.code === DemandFindingCode.NegativeQuantityForbidden),
  );

  const floatQty = makeDailyObs('2026-12-01', ['1000']);
  floatQty[0].quantity = { scaledInteger: 10.5, scale: QUANTITY_SCALE };
  assert.ok(
    validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-01', floatQty), makeOptions())
      .quality.findings.some((f) => f.code === DemandFindingCode.InvalidQuantity),
  );

  const overflowQty = makeDailyObs('2026-12-01', [(MAX_INVENTORY_SCALED_QUANTITY + 1n).toString()]);
  assert.ok(
    validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-01', overflowQty), makeOptions())
      .quality.findings.some((f) => f.code === DemandFindingCode.QuantityOverflow),
  );

  // Sum overflow in profile (2 * MAX_INVENTORY_SCALED_QUANTITY)
  const nearMax = MAX_INVENTORY_SCALED_QUANTITY.toString();
  const sumOverflowEv = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-02', makeDailyObs('2026-12-01', [nearMax, nearMax])),
    makeOptions(),
  );
  assert.equal(sumOverflowEv.ok, true);
  const sumOverflowProf = buildDemandProfile(sumOverflowEv.evidence!, sumOverflowEv.quality);
  assert.equal(sumOverflowProf.ok, false);
  assert.ok(sumOverflowProf.quality.findings.some((f) => f.code === DemandFindingCode.ArithmeticOverflow));

  // Future timestamp rejected relative to explicit referenceTime
  const futureEv = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', makeDailyObs('2026-12-01', ['1000'])),
    makeOptions({ referenceTime: '2026-12-20T00:00:00.000Z' }),
  );
  assert.equal(futureEv.ok, false);
  assert.ok(futureEv.quality.findings.some((f) => f.code === DemandFindingCode.FutureDatedEvidence));

  // Missing provenance rejected
  const noProvObs = makeDailyObs('2026-12-01', ['1000']);
  noProvObs[0].source = null;
  const noProvRes = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-01', noProvObs),
    makeOptions(),
  );
  assert.equal(noProvRes.ok, false);
  assert.ok(noProvRes.quality.findings.some((f) => f.code === DemandFindingCode.MissingSourceProvenance));

  // Unreliable source condition propagates UNRELIABLE_EVIDENCE and withholds forecast
  const unrelObs = makeDailyObs('2026-12-01', ['10000', '10000', '10000', '10000', '10000', '10000']);
  unrelObs[2].source = makeSource('src-3', { condition: EvidenceCondition.Conflicting });
  const unrelEv = validateDemandEvidence(
    makeEvidencePayload('2026-12-01', '2026-12-06', unrelObs),
    makeOptions(),
  );
  assert.equal(unrelEv.quality.status, 'UNRELIABLE_EVIDENCE');
  assert.equal(unrelEv.quality.hasUnreliableSources, true);
  assert.equal(unrelEv.quality.isUsableForForecast, false);

  const unrelProf = buildDemandProfile(unrelEv.evidence!, unrelEv.quality);
  assert.equal(unrelProf.profile?.classification, DemandClassification.UnreliableEvidence);

  const unrelFc = generateDemandForecast(unrelEv.evidence!, unrelEv.quality, {
    method: DemandForecastMethod.SimpleMovingAverage,
    horizonDays: 3,
    windowSize: 3,
  });
  assert.equal(unrelFc.ok, false);
  assert.equal(unrelFc.forecast?.status, 'UNRELIABLE_EVIDENCE');
  assert.equal(unrelFc.forecast?.pointEstimates.length, 0);
  assert.equal(unrelFc.forecast?.totalHorizonEstimate, null);
});

// ---------------------------------------------------------------------------
// 14, 15 & 16: Forecast Methods (SMA, WMA, SES), Horizon Boundaries & Rounding
// ---------------------------------------------------------------------------

test('14, 15 & 16: SMA, WMA, SES independently verified exact BigInt math, horizon boundaries & rounding', () => {
  // Series (6 days): [10.000, 12.000, 14.000, 16.000, 18.000, 20.000]
  const obs = makeDailyObs('2026-12-01', ['10000', '12000', '14000', '16000', '18000', '20000']);
  const evRes = validateDemandEvidence(makeEvidencePayload('2026-12-01', '2026-12-06', obs), makeOptions());
  assert.equal(evRes.ok, true);

  // SMA(window=3): (16000 + 18000 + 20000) / 3 = 18000; horizon=4 -> total=72000
  const sma = generateDemandForecast(evRes.evidence!, evRes.quality, {
    method: DemandForecastMethod.SimpleMovingAverage,
    windowSize: 3,
    horizonDays: 4,
  });
  assert.equal(sma.ok, true);
  assert.equal(sma.forecast?.isForecast, true);
  assert.equal(sma.forecast?.isStatisticallyValidated, false);
  assert.equal(sma.forecast?.backtestStatus, 'NOT_BACKTESTED');
  assert.equal(sma.forecast?.confidenceCalibration, 'NOT_CALIBRATED');
  assert.equal(sma.forecast?.algorithmVersion, 'sma-v1');
  assert.equal(sma.forecast?.qualityQualification, 'QUALIFIED_BASELINE');
  assert.equal(sma.forecast?.pointEstimates[0].targetDate, '2026-12-07');
  assert.equal(sma.forecast?.pointEstimates[3].targetDate, '2026-12-10');
  assert.equal(sma.forecast?.pointEstimates[0].estimatedQuantity.scaledInteger, '18000');
  assert.equal(sma.forecast?.totalHorizonEstimate?.scaledInteger, '72000');

  // WMA(window=3, weights=[1, 2, 3]): (1*16000 + 2*18000 + 3*20000) / 6 = 112000 / 6 = 18666.666... -> 18667 (HALF_UP)
  const wma = generateDemandForecast(evRes.evidence!, evRes.quality, {
    method: DemandForecastMethod.WeightedMovingAverage,
    windowSize: 3,
    weights: [1, 2, 3],
    horizonDays: 2,
    roundingMode: DemandRoundingMode.HalfUp,
  });
  assert.equal(wma.ok, true);
  assert.equal(wma.forecast?.pointEstimates[0].estimatedQuantity.scaledInteger, '18667');
  assert.equal(wma.forecast?.totalHorizonEstimate?.scaledInteger, '37334');

  // Same WMA with FLOOR -> 18666
  const wmaFloor = generateDemandForecast(evRes.evidence!, evRes.quality, {
    method: DemandForecastMethod.WeightedMovingAverage,
    windowSize: 3,
    weights: [1, 2, 3],
    horizonDays: 1,
    roundingMode: DemandRoundingMode.Floor,
  });
  assert.equal(wmaFloor.forecast?.pointEstimates[0].estimatedQuantity.scaledInteger, '18666');

  // SES(alphaBps=5000 = 0.5, FIRST_OBSERVATION):
  // S0 = 10000
  // S1 = 0.5*12000 + 0.5*10000 = 11000
  // S2 = 0.5*14000 + 0.5*11000 = 12500
  // S3 = 0.5*16000 + 0.5*12500 = 14250
  // S4 = 0.5*18000 + 0.5*14250 = 16125
  // S5 = 0.5*20000 + 0.5*16125 = 18062.5 -> 18063 (HALF_UP)
  const ses = generateDemandForecast(evRes.evidence!, evRes.quality, {
    method: DemandForecastMethod.ExponentialSmoothing,
    alphaBps: 5000,
    initialization: 'FIRST_OBSERVATION',
    horizonDays: 3,
    roundingMode: DemandRoundingMode.HalfUp,
  });
  assert.equal(ses.ok, true);
  assert.equal(ses.forecast?.algorithmVersion, 'ses-v1');
  assert.equal(ses.forecast?.pointEstimates[0].estimatedQuantity.scaledInteger, '18063');
  assert.equal(ses.forecast?.totalHorizonEstimate?.scaledInteger, '54189');

  // SES MEAN_OF_FIRST_WINDOW(k=2): S0 = mean(10000,12000)=11000; S2=12500; S3=14250; S4=16125; S5=18063
  const sesMean = generateDemandForecast(evRes.evidence!, evRes.quality, {
    method: DemandForecastMethod.ExponentialSmoothing,
    alphaBps: 5000,
    initialization: 'MEAN_OF_FIRST_WINDOW',
    initWindowSize: 2,
    horizonDays: 1,
    roundingMode: DemandRoundingMode.HalfUp,
  });
  assert.equal(sesMean.forecast?.pointEstimates[0].estimatedQuantity.scaledInteger, '18063');

  // Horizon boundaries (0 and MAX+1 rejected)
  assert.equal(
    generateDemandForecast(evRes.evidence!, evRes.quality, {
      method: DemandForecastMethod.SimpleMovingAverage,
      windowSize: 3,
      horizonDays: 0,
    }).ok,
    false,
  );
  assert.equal(
    generateDemandForecast(evRes.evidence!, evRes.quality, {
      method: DemandForecastMethod.SimpleMovingAverage,
      windowSize: 3,
      horizonDays: MAX_FORECAST_HORIZON_DAYS + 1,
    }).ok,
    false,
  );

  // WMA invalid weights length / zero weight rejected
  assert.equal(
    generateDemandForecast(evRes.evidence!, evRes.quality, {
      method: DemandForecastMethod.WeightedMovingAverage,
      windowSize: 3,
      weights: [1, 2],
      horizonDays: 1,
    }).ok,
    false,
  );

  // Insufficient window for SMA returns INSUFFICIENT_DATA with empty pointEstimates
  const insFc = generateDemandForecast(evRes.evidence!, evRes.quality, {
    method: DemandForecastMethod.SimpleMovingAverage,
    windowSize: 10,
    horizonDays: 3,
  });
  assert.equal(insFc.ok, false);
  assert.equal(insFc.forecast?.status, 'INSUFFICIENT_DATA');
  assert.equal(insFc.forecast?.pointEstimates.length, 0);

  // Rounding helper exact checks
  assert.equal(divideBigIntRounded(5n, 2n, DemandRoundingMode.HalfUp), 3n);
  assert.equal(divideBigIntRounded(5n, 2n, DemandRoundingMode.Floor), 2n);
  assert.equal(divideBigIntRounded(5n, 2n, DemandRoundingMode.Ceil), 3n);
  assert.equal(divideBigIntRounded(-5n, 2n, DemandRoundingMode.Trunc), -2n);
  assert.equal(divideBigIntRounded(-5n, 2n, DemandRoundingMode.Floor), -3n);
});

// ---------------------------------------------------------------------------
// 17 & 18: Trend Threshold Boundaries & Constant/Increasing/Decreasing/Volatile
// ---------------------------------------------------------------------------

test('17 & 18: classification for constant, increasing, decreasing, volatile & boundary thresholds', () => {
  const classify = (vals: string[], thresholds?: Record<string, number>) => {
    const end = addDays('2026-12-01', vals.length - 1);
    const ev = validateDemandEvidence(
      makeEvidencePayload('2026-12-01', end, makeDailyObs('2026-12-01', vals)),
      makeOptions(),
    );
    return buildDemandProfile(ev.evidence!, ev.quality, { thresholds }).profile!;
  };

  // Constant -> STABLE, stdDev = 0, cv = 0
  const stable = classify(['10000', '10000', '10000', '10000', '10000', '10000']);
  assert.equal(stable.classification, DemandClassification.Stable);
  assert.equal(stable.variability.standardDeviation?.scaledInteger, '0');
  assert.equal(stable.variability.coefficientOfVariationBps, 0);

  // Increasing: first half mean = 10000, second half mean = 12000 (+2000 bps >= 1500 bps)
  const inc = classify(['10000', '10000', '10000', '12000', '12000', '12000']);
  assert.equal(inc.classification, DemandClassification.Increasing);
  assert.equal(inc.trend.changeBps, 2000);

  // Exact boundary check: +1500 bps with trendChangeThresholdBps=1500 -> INCREASING; 1501 -> STABLE
  const exactInc = classify(['10000', '10000', '10000', '11500', '11500', '11500'], {
    trendChangeThresholdBps: 1500,
  });
  assert.equal(exactInc.classification, DemandClassification.Increasing);
  const exactStable = classify(['10000', '10000', '10000', '11500', '11500', '11500'], {
    trendChangeThresholdBps: 1501,
  });
  assert.equal(exactStable.classification, DemandClassification.Stable);

  // Decreasing: first half mean = 12000, second half mean = 10000 (-1667 bps)
  const dec = classify(['12000', '12000', '12000', '10000', '10000', '10000']);
  assert.equal(dec.classification, DemandClassification.Decreasing);
  assert.equal(dec.trend.changeBps, -1667);

  // Volatile: [0, 30000, 0, 30000, 0, 30000] -> mean=15000, sample stdDev ~ 16432, CV ~ 10955 bps > 5000
  const vol = classify(['0', '30000', '0', '30000', '0', '30000']);
  assert.equal(vol.classification, DemandClassification.Volatile);
  assert.ok((vol.variability.coefficientOfVariationBps ?? 0) > 5000);
});

// ---------------------------------------------------------------------------
// 19, 20, 21, 22 & 23: Malformed, Prototype Pollution, Mutation Resistance, JSON & Determinism
// ---------------------------------------------------------------------------

test('19, 20, 21, 22 & 23: malformed objects, prototype pollution, immutability, BigInt JSON & determinism', () => {
  // Malformed primitive
  assert.equal(validateDemandEvidence('bad', makeOptions()).ok, false);
  assert.equal(validateDemandEvidence(null, makeOptions()).ok, false);

  // Prototype pollution
  const protoPayload = JSON.parse(
    `{"schemaVersion":"${DEMAND_INTELLIGENCE_SCHEMA_VERSION}","__proto__":{"polluted":true}}`,
  );
  const protoRes = validateDemandEvidence(protoPayload, makeOptions());
  assert.equal(protoRes.ok, false);
  assert.ok(protoRes.quality.findings.some((f) => f.code === DemandFindingCode.PrototypePollutionKey));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  // Getter trap (must NOT invoke getter)
  let getterCalled = false;
  const getterObj: Record<string, unknown> = { schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION };
  Object.defineProperty(getterObj, 'evidenceId', {
    enumerable: true,
    get() {
      getterCalled = true;
      return 'boom';
    },
  });
  const getterRes = validateDemandEvidence(getterObj, makeOptions());
  assert.equal(getterRes.ok, false);
  assert.equal(getterCalled, false);
  assert.ok(getterRes.quality.findings.some((f) => f.code === DemandFindingCode.UnsafeObjectStructure));

  // Determinism, deep freeze, zero input mutation & JSON round-trip (zero raw BigInt)
  const payload = makeEvidencePayload(
    '2026-12-01',
    '2026-12-06',
    makeDailyObs('2026-12-01', ['5000', '7000', '6000', '8000', '9000', '10000']),
  );
  const before = JSON.stringify(payload);
  const r1 = validateDemandEvidence(payload, makeOptions());
  const r2 = validateDemandEvidence(payload, makeOptions());
  const p1 = buildDemandProfile(r1.evidence!, r1.quality);
  const p2 = buildDemandProfile(r2.evidence!, r2.quality);
  const f1 = generateDemandForecast(r1.evidence!, r1.quality, {
    method: DemandForecastMethod.SimpleMovingAverage,
    windowSize: 3,
    horizonDays: 5,
  });
  const f2 = generateDemandForecast(r2.evidence!, r2.quality, {
    method: DemandForecastMethod.SimpleMovingAverage,
    windowSize: 3,
    horizonDays: 5,
  });

  assert.equal(JSON.stringify(payload), before); // zero mutation
  assert.deepEqual(serializeDemandOutputForJson(r1.evidence!), serializeDemandOutputForJson(r2.evidence!));
  assert.deepEqual(serializeDemandOutputForJson(p1.profile!), serializeDemandOutputForJson(p2.profile!));
  assert.deepEqual(serializeDemandOutputForJson(f1.forecast!), serializeDemandOutputForJson(f2.forecast!));
  assert.equal(Object.isFrozen(r1.evidence), true);
  assert.equal(Object.isFrozen(p1.profile), true);
  assert.equal(Object.isFrozen(f1.forecast), true);
});
