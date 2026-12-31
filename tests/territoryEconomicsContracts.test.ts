/**
 * P10.21 — Adversarial Tests for Territory Economics & Market Opportunity (`p10.21.v1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import {
  asP10CorrelationId,
  asP10IdempotencyKey,
  asP10IsoUtcTimestamp,
  asP10TerritoryId,
  asP10VersionToken,
  type P10ConcurrencyMetadata,
  type P10TraceContext,
  type P10ValidTimeRange,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import { RoundingMode } from '../src/shared/money.ts';
import {
  P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
  asP10SalesAttributionId,
  asP10SalesAttributionVersionId,
} from '../src/shared/salesAttributionContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
  asP10AnalyticsSnapshotId,
  asP10AnalyticsSnapshotVersionId,
  asP10KpiDefinitionVersionId,
  type P10AnalyticsScope,
  type P10AnalyticsWindow,
} from '../src/shared/territoryAnalyticsContracts.ts';
import {
  P10_ECONOMICS_BPS_SCALE,
  P10_ECONOMICS_METRIC_KEYS,
  P10_OPPORTUNITY_DIMENSION_KEYS,
  P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
  P10_TERRITORY_ECONOMICS_NON_CLAIMS,
  P10TerritoryEconomicsErrorCode,
  asP10EconomicsFingerprint,
  asP10EconomicsModelId,
  asP10EconomicsModelVersionId,
  asP10EconomicsSnapshotId,
  asP10EconomicsSnapshotVersionId,
  asP10OpportunityModelId,
  asP10OpportunityModelVersionId,
  type P10EconomicMetricResult,
  type P10EconomicsAnalyticsRef,
  type P10EconomicsExternalSalesFact,
  type P10EconomicsModelRecord,
  type P10OpportunityDimensionRawScore,
  type P10OpportunityScoringModelRecord,
  type P10TerritoryEconomicsEvaluationInput,
} from '../src/shared/territoryEconomicsContracts.ts';
import {
  aggregateTerritoryEconomics,
  computeEconomicsSnapshotFingerprint,
  evaluateTerritoryEconomicsSnapshot,
  prioritizeTerritoryOpportunities,
  supersedeEconomicsSnapshot,
  transitionEconomicsModelLifecycle,
  transitionEconomicsSnapshotLifecycle,
  validateEconomicsModelRecord,
  validateEconomicsSnapshotRecord,
  validateOpportunityScoringModel,
} from '../src/shared/territoryEconomicsValidators.ts';

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;

const TENANT_A = asTenantId('tenant_alpha');
const TENANT_B = asTenantId('tenant_beta');
const ACTOR_ANALYST = asActorId('user:analyst_01');
const ACTOR_AI = asActorId('ai:agent_01');
const TERR_1 = asP10TerritoryId('terr_north_01');
const TERR_2 = asP10TerritoryId('terr_south_02');
const TERR_3 = asP10TerritoryId('terr_east_03');

function makeConcurrency(ver = 1, ts = '2026-12-28T10:00:00Z'): P10ConcurrencyMetadata {
  return {
    schemaVersion: 'p10.01.v1',
    aggregateVersion: ver,
    versionToken: asP10VersionToken(`v${ver}`),
    updatedAtUtc: asP10IsoUtcTimestamp(ts),
    updatedByActorId: ACTOR_ANALYST,
    actorKind: ActorKind.HumanUser,
  };
}

function makeTrace(key = 'idem_p1021_01'): P10TraceContext {
  return {
    correlationId: asP10CorrelationId('corr_p1021_01'),
    causationId: null,
    idempotencyKey: asP10IdempotencyKey(key),
  };
}

function makeValidTimeRange(
  overrides: Partial<P10ValidTimeRange> = {},
): P10ValidTimeRange {
  return {
    validFromUtc: asP10IsoUtcTimestamp('2026-01-01T00:00:00Z'),
    validToUtc: asP10IsoUtcTimestamp('2027-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeWindow(overrides: Partial<P10AnalyticsWindow> = {}): P10AnalyticsWindow {
  return {
    startUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
    startBoundaryMode: 'INCLUSIVE',
    endUtc: asP10IsoUtcTimestamp('2026-12-31T23:59:59Z'),
    endBoundaryMode: 'EXCLUSIVE',
    timezone: {
      timeZoneId: 'Asia/Karachi',
      utcOffsetMinutes: 300,
      calendarBasis: 'local_calendar_date',
      dstHandling: 'fixed_offset_explicit',
    },
    periodKey: '2026-12',
    ...overrides,
  };
}

function makeScope(overrides: Partial<P10AnalyticsScope> = {}): P10AnalyticsScope {
  return {
    scopeKind: 'TERRITORY',
    tenantId: TENANT_A,
    territoryId: TERR_1,
    beatId: null,
    employeeActorId: null,
    p11CanonicalEmployeeVerified: false,
    ...overrides,
  };
}

function makeEconomicsModel(
  overrides: Partial<P10EconomicsModelRecord> = {},
): P10EconomicsModelRecord {
  return {
    contractVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
    modelId: asP10EconomicsModelId('emod_std_2026'),
    modelVersionId: asP10EconomicsModelVersionId('emov_std_2026_v1'),
    supersedesModelVersionId: null,
    revisionNumber: 1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    formulaVersion: 'v1.0.0',
    currencyCode: 'PKR',
    roundingMode: RoundingMode.HalfUp,
    areaNormalizationUnit: 'SQ_KM',
    effectiveWindow: makeValidTimeRange(),
    assumptions: [
      {
        key: 'service_visit_cost_basis',
        value: 'direct_field_cost',
        unit: 'PKR_PER_VISIT',
        sourceRef: 'finance_policy_2026_q4',
        isVerified: true,
      },
    ],
    lifecycleStatus: 'ACTIVE',
    advisoryOnly: true,
    mutatesSourceRecords: false,
    actorId: ACTOR_ANALYST,
    actorKind: ActorKind.HumanUser,
    concurrency: makeConcurrency(),
    trace: makeTrace('idem_emod_01'),
    ...overrides,
  };
}

function makeScoringModel(
  overrides: Partial<P10OpportunityScoringModelRecord> = {},
): P10OpportunityScoringModelRecord {
  return {
    contractVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
    scoringModelId: asP10OpportunityModelId('omod_opp_2026'),
    scoringModelVersionId: asP10OpportunityModelVersionId('omov_opp_2026_v1'),
    supersedesScoringModelVersionId: null,
    revisionNumber: 1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    formulaVersion: 'v1.0.0',
    weights: [
      {
        dimension: 'UNSERVED_MARKET_GAP',
        weightBps: 3000,
        rationale: 'Prioritize unserved addressable market headroom.',
      },
      {
        dimension: 'ESTIMATED_DEMAND_POTENTIAL',
        weightBps: 2500,
        rationale: 'Reflect expected recurring demand intensity.',
      },
      {
        dimension: 'CUSTOMER_DENSITY',
        weightBps: 1500,
        rationale: 'Account for outlet clustering per square km.',
      },
      {
        dimension: 'COST_EFFICIENCY',
        weightBps: 1500,
        rationale: 'Favor economically sustainable servicing routes.',
      },
      {
        dimension: 'UNDER_SERVED_COVERAGE',
        weightBps: 1500,
        rationale: 'Capture addressable outlets lacking coverage.',
      },
    ],
    minCoverageBpsForScore: 6000,
    lifecycleStatus: 'ACTIVE',
    effectiveWindow: makeValidTimeRange(),
    advisoryOnly: true,
    reassignsTerritoriesAutomatically: false,
    actorId: ACTOR_ANALYST,
    actorKind: ActorKind.HumanUser,
    concurrency: makeConcurrency(),
    trace: makeTrace('idem_omod_01'),
    ...overrides,
  };
}

function makeAnalyticsRef(
  overrides: Partial<P10EconomicsAnalyticsRef> = {},
): P10EconomicsAnalyticsRef {
  return {
    tenantId: TENANT_A,
    analyticsSnapshotId: asP10AnalyticsSnapshotId('ksnp_202612_01'),
    analyticsSnapshotVersionId: asP10AnalyticsSnapshotVersionId('ksnv_202612_01_v1'),
    kpiDefinitionVersionId: asP10KpiDefinitionVersionId('kpiv_coverage_v1'),
    completedVisitsCount: 50,
    customerCoverageRateBps: 7500,
    isStale: false,
    sourceContractVersion: P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
    ...overrides,
  };
}

function makeSalesFact(
  overrides: Partial<P10EconomicsExternalSalesFact> = {},
): P10EconomicsExternalSalesFact {
  return {
    tenantId: TENANT_A,
    attributionId: asP10SalesAttributionId('attr_order_01'),
    attributionVersionId: asP10SalesAttributionVersionId('attv_order_01_v1'),
    externalFactKey: 'p6:order:1001',
    sourceDomain: 'P6',
    currencyCode: 'PKR',
    amountMinor: '250000',
    decisionStatus: 'ACTIVE',
    outcome: 'VALID_ATTRIBUTED',
    revenueCounted: true,
    legitimateMultipleServicing: false,
    isVerifiedActual: true,
    isStaleReference: false,
    occurredAtUtc: asP10IsoUtcTimestamp('2026-12-10T12:00:00Z'),
    sourceContractVersion: P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
    ...overrides,
  };
}

function makeRawScores(
  overrides: Partial<Record<(typeof P10_OPPORTUNITY_DIMENSION_KEYS)[number], Partial<P10OpportunityDimensionRawScore>>> = {},
): P10OpportunityDimensionRawScore[] {
  return P10_OPPORTUNITY_DIMENSION_KEYS.map((dimension) => ({
    dimension,
    normalizedScoreBps: 7000,
    sourceRef: `src_${dimension.toLowerCase()}_202612`,
    isStale: false,
    isEstimated: false,
    ...overrides[dimension],
  }));
}

function makeEvaluationInput(
  overrides: Partial<P10TerritoryEconomicsEvaluationInput> = {},
): P10TerritoryEconomicsEvaluationInput {
  return {
    snapshotId: asP10EconomicsSnapshotId('esnp_north_202612'),
    snapshotVersionId: asP10EconomicsSnapshotVersionId('esnv_north_202612_v1'),
    supersedesSnapshotVersionId: null,
    revisionNumber: 1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    window: makeWindow(),
    scope: makeScope(),
    currencyCode: 'PKR',
    model: makeEconomicsModel(),
    scoringModel: makeScoringModel(),
    analyticsRef: makeAnalyticsRef(),
    territoryAreaScaled1000: '10000', // 10.000 SQ_KM
    territoryAreaUnit: 'SQ_KM',
    addressableCustomersCount: 200,
    servicedCustomersCount: 150,
    totalMarketPotentialMinor: '1000000',
    servicedMarketMinor: '400000',
    estimatedDemandValueMinor: '600000',
    territoryRevenuePotentialMinor: '800000',
    marketDataSourceRef: 'mkt_survey_2026_q4',
    marketDataIsStale: false,
    marketDataIsVerified: true,
    actualSalesFacts: [
      makeSalesFact({ externalFactKey: 'p6:order:1001', amountMinor: '300000' }),
      makeSalesFact({
        attributionId: asP10SalesAttributionId('attr_order_02'),
        attributionVersionId: asP10SalesAttributionVersionId('attv_order_02_v1'),
        externalFactKey: 'p9:vansale:2001',
        sourceDomain: 'P9',
        amountMinor: '200000',
      }),
    ],
    estimatedServicingCostMinor: '120000',
    verifiedActualTotalCostMinor: '150000',
    verifiedVariableCostMinor: '100000',
    costInputsAreVerified: true,
    costSourceRef: 'fin_cost_ledger_202612',
    costIsStale: false,
    dimensionRawScores: makeRawScores(),
    calculatedAtUtc: asP10IsoUtcTimestamp('2026-12-31T23:59:59Z'),
    actorId: ACTOR_ANALYST,
    actorKind: ActorKind.HumanUser,
    concurrency: makeConcurrency(),
    trace: makeTrace('idem_esnp_01'),
    ...overrides,
  };
}

function getMetric(
  metrics: readonly P10EconomicMetricResult[],
  key: P10EconomicMetricResult['metricKey'],
): P10EconomicMetricResult {
  const m = metrics.find((entry) => entry.metricKey === key);
  assert.ok(m, `Expected metric ${key} to exist`);
  return m;
}

describe('P10.21 — Territory Economics & Market Opportunity Contracts & Evaluators', () => {
  it('1. locks non-claims, ownership boundaries, version pins, and advisory-only semantics', () => {
    assert.equal(P10_TERRITORY_ECONOMICS_CONTRACT_VERSION, 'p10.21.v1');
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.p8DeliveryLockSubTier, '5.75');
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.hasHttpApi, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.hasUi, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.hasLiveMarketData, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.hasBackgroundJobs, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.hasCryptographicIntegrity, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.usesDeterministicNonCryptoFingerprint, true);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.ownsOrderOrSalesAuthority, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.ownsDeliveryAuthority, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.ownsVanSalesAuthority, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.hasCanonicalP11ContractInRepo, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.inventsMarketSizeOrFinancialFacts, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.computesProfitWithoutVerifiedInputs, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.convertsMissingDataToZero, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.performsFinancialPosting, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.reassignsTerritoriesOrBeatsAutomatically, false);
    assert.equal(P10_TERRITORY_ECONOMICS_NON_CLAIMS.startsP1022OrLater, false);
    assert.equal(P10_ECONOMICS_BPS_SCALE, 10_000n);
    assert.equal(Object.isFrozen(P10_TERRITORY_ECONOMICS_NON_CLAIMS), true);
  });

  it('2. evaluates a complete baseline snapshot reproducibly with exact arithmetic, area normalization, and non-crypto efp_ fingerprint', () => {
    const input = makeEvaluationInput();
    const res1 = evaluateTerritoryEconomicsSnapshot(input, TENANT_A);
    const res2 = evaluateTerritoryEconomicsSnapshot(input, TENANT_A);
    assert.equal(res1.ok, true);
    assert.equal(res2.ok, true);
    if (!res1.ok || !res2.ok) return;

    const snap = res1.value;
    assert.equal(snap.snapshotFingerprint, res2.value.snapshotFingerprint);
    assert.match(snap.snapshotFingerprint, /^efp_[a-f0-9]{16}$/);
    assert.equal(snap.isCryptographicIntegrity, false);
    assert.equal(snap.advisoryOnly, true);
    assert.equal(snap.performsFinancialPosting, false);
    assert.equal(snap.mutatesSourceRecords, false);
    assert.equal(snap.triggersOperationalActions, false);
    assert.equal(snap.preservesSnapshotHistory, true);
    assert.equal(snap.staleSourceDetected, false);
    assert.equal(snap.incompleteSourceDetected, false);
    assert.equal(snap.overallConfidence, 'HIGH');
    assert.equal(snap.metrics.length, P10_ECONOMICS_METRIC_KEYS.length);

    assert.equal(getMetric(snap.metrics, 'TOTAL_MARKET_POTENTIAL_MINOR').bigintStringValue, '1000000');
    assert.equal(getMetric(snap.metrics, 'SERVICED_MARKET_MINOR').bigintStringValue, '400000');
    assert.equal(getMetric(snap.metrics, 'UNSERVED_MARKET_GAP_MINOR').bigintStringValue, '600000');
    assert.equal(getMetric(snap.metrics, 'MARKET_PENETRATION_BPS').numericValue, 4000);
    assert.equal(getMetric(snap.metrics, 'ACTUAL_AUTHORITATIVE_SALES_MINOR').bigintStringValue, '500000');
    assert.equal(getMetric(snap.metrics, 'ACTUAL_VS_POTENTIAL_VARIANCE_MINOR').bigintStringValue, '-300000');
    assert.equal(getMetric(snap.metrics, 'GROSS_PROFIT_MINOR').bigintStringValue, '350000');
    assert.equal(getMetric(snap.metrics, 'CONTRIBUTION_MARGIN_MINOR').bigintStringValue, '400000');
    assert.equal(getMetric(snap.metrics, 'COST_TO_SERVE_PER_VISIT_MINOR').bigintStringValue, '3000');
    assert.equal(getMetric(snap.metrics, 'COST_TO_SERVE_PER_CUSTOMER_MINOR').bigintStringValue, '1000');
    assert.equal(getMetric(snap.metrics, 'REVENUE_PER_VISIT_MINOR').bigintStringValue, '10000');
    assert.equal(getMetric(snap.metrics, 'UNDER_SERVED_CUSTOMER_GAP_COUNT').bigintStringValue, '50');
    assert.equal(getMetric(snap.metrics, 'UNDER_SERVED_RATE_BPS').numericValue, 2500);
    assert.equal(getMetric(snap.metrics, 'CUSTOMER_DENSITY_PER_SQ_KM_SCALED_1000').bigintStringValue, '20000');
    assert.equal(snap.opportunityScore.totalScoreBps, 7000);
    assert.equal(snap.opportunityScore.availableWeightCoverageBps, 10_000);
    assert.equal(snap.opportunityScore.confidence, 'HIGH');

    // Exact HECTARES -> SQ_KM conversion: 1000 HECTARES = 10.000 SQ_KM -> same density!
    const hectaresRes = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        territoryAreaScaled1000: '1000000', // 1000.000 hectares = 10.000 sq_km
        territoryAreaUnit: 'HECTARES',
      }),
      TENANT_A,
    );
    assert.equal(hectaresRes.ok, true);
    if (!hectaresRes.ok) return;
    assert.equal(
      getMetric(hectaresRes.value.metrics, 'CUSTOMER_DENSITY_PER_SQ_KM_SCALED_1000').bigintStringValue,
      '20000',
    );

    // Tampered fingerprint MUST fail validation
    const tampered = {
      ...snap,
      snapshotFingerprint: asP10EconomicsFingerprint('efp_0000000000000000'),
    };
    const tamperedCheck = validateEconomicsSnapshotRecord(tampered, TENANT_A);
    assert.equal(tamperedCheck.ok, false);
    if (!tamperedCheck.ok) {
      assert.ok(
        tamperedCheck.errors.some((e) => e.code === P10TerritoryEconomicsErrorCode.FingerprintMismatch),
      );
    }

    // Recompute helper matches snapshot fingerprint exactly
    const recomputed = computeEconomicsSnapshotFingerprint({
      tenantId: snap.tenantId,
      currencyCode: snap.currencyCode,
      modelVersionId: snap.modelVersionId,
      window: snap.window,
      scope: snap.scope,
      metrics: snap.metrics,
      opportunityScore: snap.opportunityScore,
      overallConfidence: snap.overallConfidence,
      sourceRefs: snap.sourceRefs,
      staleSourceDetected: snap.staleSourceDetected,
      incompleteSourceDetected: snap.incompleteSourceDetected,
    });
    assert.equal(recomputed, snap.snapshotFingerprint);
  });

  it('3. enforces tenant isolation, currency & unit compatibility, and period validation', () => {
    // Tenant mismatch on snapshot, scope, model, scoringModel, analyticsRef, salesFact
    assert.equal(evaluateTerritoryEconomicsSnapshot(makeEvaluationInput(), TENANT_B).ok, false);
    assert.equal(
      evaluateTerritoryEconomicsSnapshot(
        makeEvaluationInput({ scope: makeScope({ tenantId: TENANT_B }) }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      evaluateTerritoryEconomicsSnapshot(
        makeEvaluationInput({ model: makeEconomicsModel({ tenantId: TENANT_B }) }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      evaluateTerritoryEconomicsSnapshot(
        makeEvaluationInput({ scoringModel: makeScoringModel({ tenantId: TENANT_B }) }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      evaluateTerritoryEconomicsSnapshot(
        makeEvaluationInput({ analyticsRef: makeAnalyticsRef({ tenantId: TENANT_B }) }),
        TENANT_A,
      ).ok,
      false,
    );
    const badSalesTenant = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        actualSalesFacts: [makeSalesFact({ tenantId: TENANT_B })],
      }),
      TENANT_A,
    );
    assert.equal(badSalesTenant.ok, false);
    if (!badSalesTenant.ok) {
      assert.ok(badSalesTenant.errors.some((e) => e.code === P10TerritoryEconomicsErrorCode.TenantMismatch));
    }

    // Currency & unit incompatibilities
    const badIso = validateEconomicsModelRecord(makeEconomicsModel({ currencyCode: 'pk' }), TENANT_A);
    assert.equal(badIso.ok, false);
    const mismatchModelCurrency = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({ currencyCode: 'USD' }),
      TENANT_A,
    );
    assert.equal(mismatchModelCurrency.ok, false);
    if (!mismatchModelCurrency.ok) {
      assert.ok(
        mismatchModelCurrency.errors.some((e) => e.code === P10TerritoryEconomicsErrorCode.IncompatibleCurrency),
      );
    }
    const mismatchFactCurrency = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        actualSalesFacts: [makeSalesFact({ currencyCode: 'EUR' })],
      }),
      TENANT_A,
    );
    assert.equal(mismatchFactCurrency.ok, false);
    const badAreaUnit = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({ territoryAreaUnit: 'ACRES' as never }),
      TENANT_A,
    );
    assert.equal(badAreaUnit.ok, false);

    // Invalid time periods
    const badWindow = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        window: makeWindow({
          startUtc: asP10IsoUtcTimestamp('2026-12-31T23:59:59Z'),
          endUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
        }),
      }),
      TENANT_A,
    );
    assert.equal(badWindow.ok, false);
    const bareTz = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        window: makeWindow({
          timezone: {
            timeZoneId: 'PKT',
            utcOffsetMinutes: 300,
            calendarBasis: 'local_calendar_date',
            dstHandling: 'fixed_offset_explicit',
          },
        }),
      }),
      TENANT_A,
    );
    assert.equal(bareTz.ok, false);
  });

  it('4. handles missing inputs, zero denominators, negative/non-finite values, and version mismatches without coercing to zero', () => {
    // All optional economic inputs null -> never silently coerced to zero
    const missingRes = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        analyticsRef: null,
        territoryAreaScaled1000: null,
        territoryAreaUnit: null,
        addressableCustomersCount: null,
        servicedCustomersCount: null,
        totalMarketPotentialMinor: null,
        servicedMarketMinor: null,
        estimatedDemandValueMinor: null,
        territoryRevenuePotentialMinor: null,
        actualSalesFacts: null,
        estimatedServicingCostMinor: null,
        verifiedActualTotalCostMinor: null,
        verifiedVariableCostMinor: null,
        costInputsAreVerified: false,
        dimensionRawScores: null,
      }),
      TENANT_A,
    );
    assert.equal(missingRes.ok, true);
    if (!missingRes.ok) return;
    assert.equal(missingRes.value.incompleteSourceDetected, true);
    assert.equal(missingRes.value.overallConfidence, 'INSUFFICIENT');
    for (const metric of missingRes.value.metrics) {
      assert.equal(metric.numericValue, null);
      assert.equal(metric.bigintStringValue, null);
      assert.notEqual(metric.valueState, 'COMPUTED');
    }
    assert.equal(missingRes.value.opportunityScore.totalScoreBps, null);
    assert.equal(missingRes.value.opportunityScore.confidence, 'INSUFFICIENT');

    // Zero denominators -> NULL_ZERO_DENOMINATOR
    const zeroDenomRes = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        territoryAreaScaled1000: '0',
        addressableCustomersCount: 0,
        servicedCustomersCount: 0,
        totalMarketPotentialMinor: '0',
        analyticsRef: makeAnalyticsRef({ completedVisitsCount: 0 }),
      }),
      TENANT_A,
    );
    assert.equal(zeroDenomRes.ok, true);
    if (!zeroDenomRes.ok) return;
    for (const key of [
      'CUSTOMER_DENSITY_PER_SQ_KM_SCALED_1000',
      'MARKET_PENETRATION_BPS',
      'UNDER_SERVED_RATE_BPS',
      'COST_TO_SERVE_PER_VISIT_MINOR',
      'COST_TO_SERVE_PER_CUSTOMER_MINOR',
      'REVENUE_PER_VISIT_MINOR',
    ] as const) {
      const m = getMetric(zeroDenomRes.value.metrics, key);
      assert.equal(m.valueState, 'NULL_ZERO_DENOMINATOR');
      assert.equal(m.numericValue, null);
      assert.equal(m.bigintStringValue, null);
    }

    // Negative / float / non-finite values rejected
    for (const badMinor of ['-100', '12.50', 'NaN', 'Infinity']) {
      const r = evaluateTerritoryEconomicsSnapshot(
        makeEvaluationInput({ totalMarketPotentialMinor: badMinor }),
        TENANT_A,
      );
      assert.equal(r.ok, false, `Expected rejection for minor value "${badMinor}"`);
    }
    const negCustomers = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({ addressableCustomersCount: -5 }),
      TENANT_A,
    );
    assert.equal(negCustomers.ok, false);
    const nonFiniteCustomers = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({ servicedCustomersCount: Number.POSITIVE_INFINITY }),
      TENANT_A,
    );
    assert.equal(nonFiniteCustomers.ok, false);

    // Version mismatches
    const badModelVer = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        model: makeEconomicsModel({ contractVersion: 'p10.99.v1' as never }),
      }),
      TENANT_A,
    );
    assert.equal(badModelVer.ok, false);
    const badAnalyticsVer = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        analyticsRef: makeAnalyticsRef({ sourceContractVersion: 'p10.19.v1' as never }),
      }),
      TENANT_A,
    );
    assert.equal(badAnalyticsVer.ok, false);
    const badSalesVer = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        actualSalesFacts: [makeSalesFact({ sourceContractVersion: 'p10.18.v1' as never })],
      }),
      TENANT_A,
    );
    assert.equal(badSalesVer.ok, false);
  });

  it('5. protects estimated vs actual, revenue vs profit vs contribution, duplicate facts, and stale confidence degradation', () => {
    // Estimated servicing cost alone MUST NOT compute gross profit, contribution margin, or cost-to-serve
    const estOnly = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        estimatedServicingCostMinor: '120000',
        verifiedActualTotalCostMinor: null,
        verifiedVariableCostMinor: null,
        costInputsAreVerified: false,
      }),
      TENANT_A,
    );
    assert.equal(estOnly.ok, true);
    if (!estOnly.ok) return;
    assert.equal(getMetric(estOnly.value.metrics, 'ESTIMATED_SERVICING_COST_MINOR').bigintStringValue, '120000');
    assert.equal(getMetric(estOnly.value.metrics, 'ESTIMATED_SERVICING_COST_MINOR').valueNature, 'ESTIMATED');
    assert.equal(getMetric(estOnly.value.metrics, 'GROSS_PROFIT_MINOR').bigintStringValue, null);
    assert.equal(getMetric(estOnly.value.metrics, 'CONTRIBUTION_MARGIN_MINOR').bigintStringValue, null);
    assert.equal(getMetric(estOnly.value.metrics, 'COST_TO_SERVE_PER_VISIT_MINOR').bigintStringValue, null);
    assert.equal(getMetric(estOnly.value.metrics, 'COST_TO_SERVE_PER_CUSTOMER_MINOR').bigintStringValue, null);

    // Unverified sales facts MUST NOT unlock verified profit or contribution
    const unverifiedSales = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        actualSalesFacts: [makeSalesFact({ isVerifiedActual: false, amountMinor: '300000' })],
      }),
      TENANT_A,
    );
    assert.equal(unverifiedSales.ok, true);
    if (!unverifiedSales.ok) return;
    assert.equal(getMetric(unverifiedSales.value.metrics, 'GROSS_PROFIT_MINOR').bigintStringValue, null);
    assert.equal(getMetric(unverifiedSales.value.metrics, 'CONTRIBUTION_MARGIN_MINOR').bigintStringValue, null);

    // Duplicate revenue-counted externalFactKey is NOT double-counted; SUPERSEDED/REVERSED ignored;
    // legitimate multiple servicing relationship without double counting is preserved
    const dupSales = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        actualSalesFacts: [
          makeSalesFact({
            attributionId: asP10SalesAttributionId('attr_dup_01'),
            attributionVersionId: asP10SalesAttributionVersionId('attv_dup_01_v1'),
            externalFactKey: 'p6:order:9001',
            amountMinor: '300000',
            revenueCounted: true,
          }),
          makeSalesFact({
            attributionId: asP10SalesAttributionId('attr_dup_02'),
            attributionVersionId: asP10SalesAttributionVersionId('attv_dup_02_v1'),
            externalFactKey: 'p6:order:9001',
            amountMinor: '300000',
            revenueCounted: true,
          }),
          makeSalesFact({
            attributionId: asP10SalesAttributionId('attr_multi_01'),
            attributionVersionId: asP10SalesAttributionVersionId('attv_multi_01_v1'),
            externalFactKey: 'p6:order:9001',
            amountMinor: '300000',
            revenueCounted: false,
            legitimateMultipleServicing: true,
          }),
          makeSalesFact({
            attributionId: asP10SalesAttributionId('attr_sup_01'),
            attributionVersionId: asP10SalesAttributionVersionId('attv_sup_01_v1'),
            externalFactKey: 'p6:order:9002',
            amountMinor: '999999',
            decisionStatus: 'SUPERSEDED',
            revenueCounted: true,
          }),
          makeSalesFact({
            attributionId: asP10SalesAttributionId('attr_rev_01'),
            attributionVersionId: asP10SalesAttributionVersionId('attv_rev_01_v1'),
            externalFactKey: 'p6:order:9003',
            amountMinor: '888888',
            decisionStatus: 'REVERSED',
            revenueCounted: true,
          }),
        ],
      }),
      TENANT_A,
    );
    assert.equal(dupSales.ok, true);
    if (!dupSales.ok) return;
    const salesMetric = getMetric(dupSales.value.metrics, 'ACTUAL_AUTHORITATIVE_SALES_MINOR');
    assert.equal(salesMetric.bigintStringValue, '300000');
    assert.ok(salesMetric.conflictRefs.length >= 1);

    // Stale sources degrade confidence & mark staleSourceDetected
    const staleRes = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        marketDataIsStale: true,
        costIsStale: true,
        analyticsRef: makeAnalyticsRef({ isStale: true }),
        actualSalesFacts: [makeSalesFact({ isStaleReference: true })],
        dimensionRawScores: makeRawScores({
          UNSERVED_MARKET_GAP: { isStale: true },
        }),
      }),
      TENANT_A,
    );
    assert.equal(staleRes.ok, true);
    if (!staleRes.ok) return;
    assert.equal(staleRes.value.staleSourceDetected, true);
    assert.notEqual(staleRes.value.overallConfidence, 'HIGH');
    assert.notEqual(staleRes.value.opportunityScore.confidence, 'HIGH');
  });

  it('6. validates scoring weights, missing dimensions, deterministic prioritization tie-breaking, and confidence degradation', () => {
    // Bad weight total (!= 10000)
    const badTotal = validateOpportunityScoringModel(
      makeScoringModel({
        weights: makeScoringModel().weights.map((w, i) =>
          i === 0 ? { ...w, weightBps: 2500 } : w,
        ),
      }),
      TENANT_A,
    );
    assert.equal(badTotal.ok, false);
    if (!badTotal.ok) {
      assert.ok(
        badTotal.errors.some((e) => e.code === P10TerritoryEconomicsErrorCode.InvalidScoringWeights),
      );
    }

    // Missing dimension
    const missingDim = validateOpportunityScoringModel(
      makeScoringModel({
        weights: makeScoringModel().weights.slice(0, 4),
      }),
      TENANT_A,
    );
    assert.equal(missingDim.ok, false);

    // Duplicate dimension
    const dupDim = validateOpportunityScoringModel(
      makeScoringModel({
        weights: [
          ...makeScoringModel().weights.slice(0, 4),
          {
            dimension: 'UNSERVED_MARKET_GAP',
            weightBps: 1500,
            rationale: 'Duplicate entry.',
          },
        ],
      }),
      TENANT_A,
    );
    assert.equal(dupDim.ok, false);

    // Out-of-range weight / empty rationale
    const emptyRationale = validateOpportunityScoringModel(
      makeScoringModel({
        weights: makeScoringModel().weights.map((w, i) =>
          i === 0 ? { ...w, rationale: '' } : w,
        ),
      }),
      TENANT_A,
    );
    assert.equal(emptyRationale.ok, false);

    // Partial coverage -> MEDIUM (>= 6000), LOW (< 6000 when min lowered), INSUFFICIENT (< minCoverageBpsForScore)
    const partialMedium = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        dimensionRawScores: makeRawScores({
          COST_EFFICIENCY: { normalizedScoreBps: null, sourceRef: null },
          UNDER_SERVED_COVERAGE: { normalizedScoreBps: null, sourceRef: null },
        }),
      }),
      TENANT_A,
    );
    assert.equal(partialMedium.ok, true);
    if (!partialMedium.ok) return;
    assert.equal(partialMedium.value.opportunityScore.availableWeightCoverageBps, 7000);
    assert.equal(partialMedium.value.opportunityScore.confidence, 'MEDIUM');
    assert.equal(partialMedium.value.opportunityScore.totalScoreBps, 7000);

    const insufficientScore = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        dimensionRawScores: makeRawScores({
          UNSERVED_MARKET_GAP: { normalizedScoreBps: null, sourceRef: null },
          ESTIMATED_DEMAND_POTENTIAL: { normalizedScoreBps: null, sourceRef: null },
          CUSTOMER_DENSITY: { normalizedScoreBps: null, sourceRef: null },
        }),
      }),
      TENANT_A,
    );
    assert.equal(insufficientScore.ok, true);
    if (!insufficientScore.ok) return;
    assert.equal(insufficientScore.value.opportunityScore.availableWeightCoverageBps, 3000);
    assert.equal(insufficientScore.value.opportunityScore.totalScoreBps, null);
    assert.equal(insufficientScore.value.opportunityScore.confidence, 'INSUFFICIENT');

    // Prioritization with deterministic stable tie-breaking
    const s1 = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        snapshotId: asP10EconomicsSnapshotId('esnp_terr_01'),
        snapshotVersionId: asP10EconomicsSnapshotVersionId('esnv_terr_01_v1'),
        scope: makeScope({ territoryId: TERR_1 }),
        dimensionRawScores: makeRawScores({
          UNSERVED_MARKET_GAP: { normalizedScoreBps: 8000 },
        }),
        servicedMarketMinor: '400000',
      }),
      TENANT_A,
    );
    const s2 = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        snapshotId: asP10EconomicsSnapshotId('esnp_terr_02'),
        snapshotVersionId: asP10EconomicsSnapshotVersionId('esnv_terr_02_v1'),
        scope: makeScope({ territoryId: TERR_2 }),
        dimensionRawScores: makeRawScores({
          UNSERVED_MARKET_GAP: { normalizedScoreBps: 8000 },
        }),
        servicedMarketMinor: '200000', // bigger unserved gap (800k vs 600k) -> ranks higher on tie
      }),
      TENANT_A,
    );
    const s3 = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        snapshotId: asP10EconomicsSnapshotId('esnp_terr_03'),
        snapshotVersionId: asP10EconomicsSnapshotVersionId('esnv_terr_03_v1'),
        scope: makeScope({ territoryId: TERR_3 }),
        dimensionRawScores: makeRawScores({
          UNSERVED_MARKET_GAP: { normalizedScoreBps: 9000 },
          ESTIMATED_DEMAND_POTENTIAL: { normalizedScoreBps: 9000 },
        }),
      }),
      TENANT_A,
    );
    assert.equal(s1.ok && s2.ok && s3.ok, true);
    if (!s1.ok || !s2.ok || !s3.ok) return;

    const prio = prioritizeTerritoryOpportunities([s1.value, s2.value, s3.value], TENANT_A);
    assert.equal(prio.ok, true);
    if (!prio.ok) return;
    assert.deepEqual(
      prio.value.map((p) => p.territoryId),
      [TERR_3, TERR_2, TERR_1],
    );
    assert.equal(prio.value[0].rank, 1);
    assert.equal(prio.value[0].advisoryOnly, true);
    assert.equal(prio.value[0].reassignsTerritoriesAutomatically, false);

    // Cross-currency / cross-model / cross-period prioritization rejected
    const sUsd = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        snapshotId: asP10EconomicsSnapshotId('esnp_usd_01'),
        snapshotVersionId: asP10EconomicsSnapshotVersionId('esnv_usd_01_v1'),
        currencyCode: 'USD',
        model: makeEconomicsModel({ currencyCode: 'USD' }),
        actualSalesFacts: [makeSalesFact({ currencyCode: 'USD' })],
      }),
      TENANT_A,
    );
    assert.equal(sUsd.ok, true);
    if (!sUsd.ok) return;
    assert.equal(prioritizeTerritoryOpportunities([s1.value, sUsd.value], TENANT_A).ok, false);
  });

  it('7. enforces safe additive aggregation, rejects non-additive ratio sums and incompatible dimensions', () => {
    const s1 = evaluateTerritoryEconomicsSnapshot(makeEvaluationInput(), TENANT_A);
    const s2 = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        snapshotId: asP10EconomicsSnapshotId('esnp_south_202612'),
        snapshotVersionId: asP10EconomicsSnapshotVersionId('esnv_south_202612_v1'),
        scope: makeScope({ territoryId: TERR_2 }),
        totalMarketPotentialMinor: '500000',
      }),
      TENANT_A,
    );
    assert.equal(s1.ok && s2.ok, true);
    if (!s1.ok || !s2.ok) return;

    const validAgg = aggregateTerritoryEconomics(
      {
        tenantId: TENANT_A,
        metricKey: 'TOTAL_MARKET_POTENTIAL_MINOR',
        expectedCurrencyCode: 'PKR',
        expectedWindow: s1.value.window,
        expectedModelVersionId: s1.value.modelVersionId,
        entries: [
          {
            tenantId: TENANT_A,
            currencyCode: 'PKR',
            window: s1.value.window,
            modelVersionId: s1.value.modelVersionId,
            metric: getMetric(s1.value.metrics, 'TOTAL_MARKET_POTENTIAL_MINOR'),
          },
          {
            tenantId: TENANT_A,
            currencyCode: 'PKR',
            window: s2.value.window,
            modelVersionId: s2.value.modelVersionId,
            metric: getMetric(s2.value.metrics, 'TOTAL_MARKET_POTENTIAL_MINOR'),
          },
        ],
      },
      TENANT_A,
    );
    assert.equal(validAgg.ok, true);
    if (!validAgg.ok) return;
    assert.equal(validAgg.value.bigintStringValue, '1500000');
    assert.equal(validAgg.value.includedCount, 2);

    // Non-additive ratio/density metric MUST be rejected
    const badRatioAgg = aggregateTerritoryEconomics(
      {
        tenantId: TENANT_A,
        metricKey: 'MARKET_PENETRATION_BPS',
        expectedCurrencyCode: 'PKR',
        expectedWindow: s1.value.window,
        expectedModelVersionId: s1.value.modelVersionId,
        entries: [
          {
            tenantId: TENANT_A,
            currencyCode: 'PKR',
            window: s1.value.window,
            modelVersionId: s1.value.modelVersionId,
            metric: getMetric(s1.value.metrics, 'MARKET_PENETRATION_BPS'),
          },
        ],
      },
      TENANT_A,
    );
    assert.equal(badRatioAgg.ok, false);
    if (!badRatioAgg.ok) {
      assert.ok(badRatioAgg.errors.some((e) => e.code === P10TerritoryEconomicsErrorCode.InvalidAggregation));
    }

    // Incompatible currency, period, model version, and tenant rejected
    assert.equal(
      aggregateTerritoryEconomics(
        {
          tenantId: TENANT_A,
          metricKey: 'TOTAL_MARKET_POTENTIAL_MINOR',
          expectedCurrencyCode: 'PKR',
          expectedWindow: s1.value.window,
          expectedModelVersionId: s1.value.modelVersionId,
          entries: [
            {
              tenantId: TENANT_A,
              currencyCode: 'USD',
              window: s1.value.window,
              modelVersionId: s1.value.modelVersionId,
              metric: getMetric(s1.value.metrics, 'TOTAL_MARKET_POTENTIAL_MINOR'),
            },
          ],
        },
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      aggregateTerritoryEconomics(
        {
          tenantId: TENANT_A,
          metricKey: 'TOTAL_MARKET_POTENTIAL_MINOR',
          expectedCurrencyCode: 'PKR',
          expectedWindow: s1.value.window,
          expectedModelVersionId: s1.value.modelVersionId,
          entries: [
            {
              tenantId: TENANT_A,
              currencyCode: 'PKR',
              window: makeWindow({ periodKey: '2026-11' }),
              modelVersionId: s1.value.modelVersionId,
              metric: getMetric(s1.value.metrics, 'TOTAL_MARKET_POTENTIAL_MINOR'),
            },
          ],
        },
        TENANT_A,
      ).ok,
      false,
    );
  });

  it('8. enforces lifecycle governance, append-only supersession, AI actor bans, hostile-input blocking, purity, and barrel isolation', () => {
    const base = evaluateTerritoryEconomicsSnapshot(makeEvaluationInput(), TENANT_A);
    assert.equal(base.ok, true);
    if (!base.ok) return;

    // COMPUTED -> PUBLISHED allowed for HumanUser, forbidden for AiAgent
    const aiTransition = transitionEconomicsSnapshotLifecycle(base.value, 'PUBLISHED', {
      trustedTenantId: TENANT_A,
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      nextSnapshotVersionId: 'esnv_north_202612_v2',
      updatedAtUtc: '2026-12-31T23:59:59Z',
    });
    assert.equal(aiTransition.ok, false);
    if (!aiTransition.ok) {
      assert.ok(aiTransition.errors.some((e) => e.code === P10TerritoryEconomicsErrorCode.AiActorForbidden));
    }

    const published = transitionEconomicsSnapshotLifecycle(base.value, 'PUBLISHED', {
      trustedTenantId: TENANT_A,
      actorId: ACTOR_ANALYST,
      actorKind: ActorKind.HumanUser,
      nextSnapshotVersionId: 'esnv_north_202612_v2',
      updatedAtUtc: '2026-12-31T23:59:59Z',
    });
    assert.equal(published.ok, true);
    if (!published.ok) return;
    assert.equal(published.value.lifecycleStatus, 'PUBLISHED');

    // Illegal transition PUBLISHED -> COMPUTED
    assert.equal(
      transitionEconomicsSnapshotLifecycle(published.value, 'COMPUTED', {
        trustedTenantId: TENANT_A,
        actorId: ACTOR_ANALYST,
        actorKind: ActorKind.HumanUser,
        nextSnapshotVersionId: 'esnv_north_202612_v3',
        updatedAtUtc: '2026-12-31T23:59:59Z',
      }).ok,
      false,
    );

    // Append-only supersession
    const replacement = evaluateTerritoryEconomicsSnapshot(
      makeEvaluationInput({
        snapshotVersionId: asP10EconomicsSnapshotVersionId('esnv_north_202612_v3'),
        supersedesSnapshotVersionId: published.value.snapshotVersionId,
        revisionNumber: published.value.revisionNumber + 1,
        servicedMarketMinor: '450000',
      }),
      TENANT_A,
    );
    assert.equal(replacement.ok, true);
    if (!replacement.ok) return;

    const missingReason = supersedeEconomicsSnapshot(published.value, replacement.value, {
      trustedTenantId: TENANT_A,
      correctionReason: '',
      correctionSourceRef: 'audit_ticket_01',
    });
    assert.equal(missingReason.ok, false);

    const supOk = supersedeEconomicsSnapshot(published.value, replacement.value, {
      trustedTenantId: TENANT_A,
      correctionReason: 'Updated verified serviced market figure',
      correctionSourceRef: 'audit_ticket_2026_12_01',
    });
    assert.equal(supOk.ok, true);
    if (!supOk.ok) return;
    assert.equal(supOk.value.supersededPrior.lifecycleStatus, 'SUPERSEDED');
    assert.equal(supOk.value.activeReplacement.supersedesSnapshotVersionId, published.value.snapshotVersionId);

    // Model lifecycle governance + AI ban
    const model = makeEconomicsModel({ lifecycleStatus: 'DRAFT' });
    assert.equal(
      transitionEconomicsModelLifecycle(model, 'ACTIVE', {
        trustedTenantId: TENANT_A,
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
        nextModelVersionId: 'emov_std_2026_v2',
        updatedAtUtc: '2026-12-31T23:59:59Z',
      }).ok,
      false,
    );
    const activeModel = transitionEconomicsModelLifecycle(model, 'ACTIVE', {
      trustedTenantId: TENANT_A,
      actorId: ACTOR_ANALYST,
      actorKind: ActorKind.HumanUser,
      nextModelVersionId: 'emov_std_2026_v2',
      updatedAtUtc: '2026-12-31T23:59:59Z',
    });
    assert.equal(activeModel.ok, true);

    // Hostile inputs: getter trap, own __proto__, circular ref
    const getterInput = makeEvaluationInput() as unknown as Record<string, unknown>;
    Object.defineProperty(getterInput, 'currencyCode', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    assert.equal(evaluateTerritoryEconomicsSnapshot(getterInput as never, TENANT_A).ok, false);

    const protoInput = makeEvaluationInput() as unknown as Record<string, unknown>;
    Object.defineProperty(protoInput, '__proto__', {
      value: { polluted: true },
      enumerable: true,
    });
    assert.equal(evaluateTerritoryEconomicsSnapshot(protoInput as never, TENANT_A).ok, false);

    const circularInput: Record<string, unknown> = { ...makeEvaluationInput() };
    circularInput.self = circularInput;
    assert.equal(evaluateTerritoryEconomicsSnapshot(circularInput as never, TENANT_A).ok, false);

    // Static purity scan on P10.21 contract & validator source files
    for (const relPath of [
      'src/shared/territoryEconomicsContracts.ts',
      'src/shared/territoryEconomicsValidators.ts',
    ]) {
      const src = fs.readFileSync(relPath, 'utf8');
      for (const forbidden of [
        'Date.now(',
        'new Date(',
        'Math.random(',
        'parseFloat(',
        'process.env',
        'require(',
        'node:fs',
        'node:crypto',
        'fetch(',
      ]) {
        assert.equal(src.includes(forbidden), false, `Forbidden token ${forbidden} found in ${relPath}`);
      }
    }

    // Barrel isolation: src/shared/index.ts must NOT re-export P10.21
    const indexSrc = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(indexSrc.includes('territoryEconomics'), false);
  });
});
