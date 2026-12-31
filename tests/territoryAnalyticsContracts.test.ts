/**
 * P10.20 — Adversarial Tests for KPI Definitions & Territory Analytics (`p10.20.v1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import {
  asP10BeatId,
  asP10CorrelationId,
  asP10IdempotencyKey,
  asP10IsoUtcTimestamp,
  asP10TerritoryId,
  asP10VersionToken,
  type P10ConcurrencyMetadata,
  type P10TraceContext,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  asP10FieldVisitId,
  asP10FieldVisitVersionId,
} from '../src/shared/fieldVisitContracts.ts';
import {
  PARTY_IDENTITY_CONTRACT_VERSION,
  type CustomerId,
} from '../src/shared/partyIdentityContracts.ts';
import { asP10PublishedPlanId } from '../src/shared/publishedBeatPlanContracts.ts';
import { P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION } from '../src/shared/routeIntelligenceContracts.ts';
import {
  P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
  asP10SalesAttributionId,
  asP10SalesAttributionVersionId,
} from '../src/shared/salesAttributionContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  P10_ANALYTICS_BPS_SCALE,
  P10_CANONICAL_KPI_CATALOG,
  P10_KPI_KEYS,
  P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
  P10_TERRITORY_ANALYTICS_NON_CLAIMS,
  P10TerritoryAnalyticsErrorCode,
  asP10AnalyticsFingerprint,
  asP10AnalyticsSnapshotId,
  asP10AnalyticsSnapshotVersionId,
  asP10KpiDefinitionId,
  asP10KpiDefinitionVersionId,
  type P10AnalyticsAttributionFact,
  type P10AnalyticsCoverageCustomerFact,
  type P10AnalyticsRouteComparisonFact,
  type P10AnalyticsScope,
  type P10AnalyticsSnapshotEvaluationInput,
  type P10AnalyticsVisitFact,
  type P10AnalyticsWindow,
  type P10AnalyticsWorkforceFact,
  type P10KpiDefinitionRecord,
  type P10KpiKey,
} from '../src/shared/territoryAnalyticsContracts.ts';
import {
  aggregateKpiMetrics,
  evaluateTerritoryAnalyticsSnapshot,
  supersedeAnalyticsSnapshot,
  transitionAnalyticsSnapshotLifecycle,
  transitionKpiDefinitionLifecycle,
  validateAnalyticsScope,
  validateAnalyticsSnapshotRecord,
  validateAnalyticsWindow,
  validateKpiDefinitionRecord,
} from '../src/shared/territoryAnalyticsValidators.ts';
import {
  P10_WORKFORCE_CONTRACT_VERSION,
  asP10WorkforceAssignmentId,
} from '../src/shared/workforceCapacityContracts.ts';

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;
const asCustomerId = (v: string): CustomerId => v as CustomerId;

const TENANT_A = asTenantId('tenant_alpha');
const TENANT_B = asTenantId('tenant_beta');
const ACTOR_ANALYST = asActorId('user:analyst_01');
const TERR_1 = asP10TerritoryId('terr_north_01');
const BEAT_1 = asP10BeatId('beat_mon_01');
const PLAN_1 = asP10PublishedPlanId('ppln_20261228_01');
const CUST_1 = asCustomerId('cust_001');
const CUST_2 = asCustomerId('cust_002');
const CUST_3 = asCustomerId('cust_003');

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

function makeTrace(key = 'idem_p1020_01'): P10TraceContext {
  return {
    correlationId: asP10CorrelationId('corr_p1020_01'),
    causationId: null,
    idempotencyKey: asP10IdempotencyKey(key),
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

function makeKpiDef(
  kpiKey: P10KpiKey,
  overrides: Partial<P10KpiDefinitionRecord> = {},
): P10KpiDefinitionRecord {
  const c = P10_CANONICAL_KPI_CATALOG[kpiKey];
  const slug = kpiKey.toLowerCase();
  return {
    contractVersion: P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
    definitionId: asP10KpiDefinitionId(`kpid_${slug}`),
    definitionVersionId: asP10KpiDefinitionVersionId(`kpiv_${slug}_v1`),
    supersedesDefinitionVersionId: null,
    revisionNumber: 1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    kpiKey,
    formulaVersion: 'v1.0.0',
    category: c.category,
    metricNature: c.metricNature,
    unit: c.unit,
    numeratorSemantics: c.numeratorDescription,
    denominatorSemantics: c.denominatorDescription,
    zeroDenominatorPolicy: 'NULL_UNDEFINED',
    missingDataPolicy: 'UNAVAILABLE_NOT_ZERO',
    aggregationPolicy: c.aggregationPolicy,
    roundingMode: c.defaultRoundingMode,
    ratioScaleFactor: c.unit === 'BPS' ? P10_ANALYTICS_BPS_SCALE.toString() : null,
    authoritativeDomain: c.authoritativeDomain,
    requiresVerifiedEvidence: c.requiresVerifiedEvidence,
    lifecycleStatus: 'ACTIVE',
    effectiveWindow: {
      validFromUtc: asP10IsoUtcTimestamp('2026-01-01T00:00:00Z'),
      validToUtc: null,
    },
    advisoryOnly: true,
    mutatesSourceRecords: false,
    actorId: ACTOR_ANALYST,
    actorKind: ActorKind.HumanUser,
    concurrency: makeConcurrency(),
    trace: makeTrace(),
    ...overrides,
  };
}

function makeAllKpiDefs(): P10KpiDefinitionRecord[] {
  return P10_KPI_KEYS.map((k) => makeKpiDef(k));
}

function makeVisit(
  id: string,
  overrides: Partial<P10AnalyticsVisitFact> = {},
): P10AnalyticsVisitFact {
  return {
    tenantId: TENANT_A,
    visitId: asP10FieldVisitId(`fvs_${id}`),
    visitVersionId: asP10FieldVisitVersionId(`fvsv_${id}_v1`),
    sourceEventKey: `evt_${id}`,
    publicationId: PLAN_1,
    territoryId: TERR_1,
    beatId: BEAT_1,
    customerId: CUST_1,
    status: 'COMPLETED',
    isPlannedFromPublishedPlan: true,
    occurredAtUtc: asP10IsoUtcTimestamp('2026-12-10T09:00:00Z'),
    hasGpsEvidence: true,
    gpsVerificationStatus: 'VERIFIED',
    isExplicitlyVerifiedVisit: true,
    isStaleReference: false,
    sourceContractVersion: P10_FIELD_VISIT_CONTRACT_VERSION,
    ...overrides,
  };
}

function makeCustomer(
  customerId: ReturnType<typeof asCustomerId>,
  overrides: Partial<P10AnalyticsCoverageCustomerFact> = {},
): P10AnalyticsCoverageCustomerFact {
  return {
    tenantId: TENANT_A,
    customerId,
    territoryId: TERR_1,
    beatId: BEAT_1,
    isActiveEligible: true,
    targetScheduledVisits: 2,
    isStaleReference: false,
    sourceContractVersion: PARTY_IDENTITY_CONTRACT_VERSION,
    ...overrides,
  };
}

function makeWorkforce(
  id: string,
  overrides: Partial<P10AnalyticsWorkforceFact> = {},
): P10AnalyticsWorkforceFact {
  return {
    tenantId: TENANT_A,
    assignmentId: asP10WorkforceAssignmentId(`wasg_${id}`),
    employeeActorId: asActorId('user:rep_01'),
    p11CanonicalEmployeeVerified: false,
    maxDailyMinutes: 480,
    estimatedPlannedMinutes: 360,
    workClassification: 'ESTIMATED_PLANNED_LOAD',
    actualWorkedMinutes: null,
    isStaleReference: false,
    sourceContractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    ...overrides,
  };
}

function makeRoute(
  key: string,
  overrides: Partial<P10AnalyticsRouteComparisonFact> = {},
): P10AnalyticsRouteComparisonFact {
  return {
    tenantId: TENANT_A,
    routeRecordKey: key,
    publicationId: PLAN_1,
    occurredAtUtc: asP10IsoUtcTimestamp('2026-12-10T10:00:00Z'),
    estimatedDistanceMeters: 10000,
    actualDistanceMeters: 11500,
    estimatedTravelSeconds: 1800,
    actualTravelSeconds: 2100,
    estimateSourceKind: 'ROUTE_PROVIDER_ESTIMATE',
    actualSourceKind: 'MEASURED_TELEMETRY',
    isLiveTrafficData: false,
    isStaleReference: false,
    sourceContractVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
    ...overrides,
  };
}

function makeAttr(
  id: string,
  overrides: Partial<P10AnalyticsAttributionFact> = {},
): P10AnalyticsAttributionFact {
  return {
    tenantId: TENANT_A,
    attributionId: asP10SalesAttributionId(`sat_${id}`),
    attributionVersionId: asP10SalesAttributionVersionId(`satv_${id}_v1`),
    externalFactKey: `P6:SALES_ORDER:ord_${id}`,
    sourceDomain: 'P6',
    factKind: 'SALES_ORDER',
    decisionStatus: 'ACTIVE',
    outcome: 'VALID_ATTRIBUTED',
    revenueCounted: true,
    legitimateMultipleServicing: false,
    amountPaisa: '250000',
    occurredAtUtc: asP10IsoUtcTimestamp('2026-12-10T11:00:00Z'),
    territoryId: TERR_1,
    beatId: BEAT_1,
    isStaleReference: false,
    sourceContractVersion: P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<P10AnalyticsSnapshotEvaluationInput> = {},
): P10AnalyticsSnapshotEvaluationInput {
  return {
    snapshotId: asP10AnalyticsSnapshotId('ksnp_202612_t1'),
    snapshotVersionId: asP10AnalyticsSnapshotVersionId('ksnv_202612_t1_v1'),
    supersedesSnapshotVersionId: null,
    revisionNumber: 1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    window: makeWindow(),
    scope: makeScope(),
    calculatedAtUtc: asP10IsoUtcTimestamp('2026-12-31T23:59:59Z'),
    actorId: ACTOR_ANALYST,
    actorKind: ActorKind.HumanUser,
    kpiDefinitions: makeAllKpiDefs(),
    visits: [
      makeVisit('v1', { customerId: CUST_1, status: 'COMPLETED', isExplicitlyVerifiedVisit: true }),
      makeVisit('v2', {
        customerId: CUST_1,
        status: 'COMPLETED',
        hasGpsEvidence: true,
        gpsVerificationStatus: 'VERIFIED',
        isExplicitlyVerifiedVisit: false, // raw GPS alone must NOT verify visit!
      }),
      makeVisit('v3', { customerId: CUST_2, status: 'PLANNED', isExplicitlyVerifiedVisit: false }),
      makeVisit('v4', { customerId: CUST_3, status: 'MISSED', isExplicitlyVerifiedVisit: false }),
    ],
    coverageCustomers: [
      makeCustomer(CUST_1, { targetScheduledVisits: 2 }),
      makeCustomer(CUST_2, { targetScheduledVisits: 2 }),
      makeCustomer(CUST_3, { targetScheduledVisits: 2 }),
    ],
    workforceFacts: [makeWorkforce('w1')],
    routeComparisons: [
      makeRoute('r1'),
      // Estimate-only route must NOT be counted as actual variance
      makeRoute('r2_est_only', {
        actualDistanceMeters: null,
        actualTravelSeconds: null,
        actualSourceKind: 'UNAVAILABLE',
      }),
    ],
    attributions: [
      makeAttr('a1', { amountPaisa: '250000' }),
      // Duplicate revenue attribution for same external fact MUST be excluded & flagged
      makeAttr('a1_dup', {
        externalFactKey: 'P6:SALES_ORDER:ord_a1',
        amountPaisa: '250000',
        revenueCounted: true,
      }),
      // Legitimate multiple servicing (non-revenue-counted) MUST NOT be flagged as conflict
      makeAttr('a1_multi', {
        externalFactKey: 'P6:SALES_ORDER:ord_a1',
        amountPaisa: '250000',
        revenueCounted: false,
        legitimateMultipleServicing: true,
      }),
      // Unattributed order
      makeAttr('a2_unattr', {
        outcome: 'UNATTRIBUTED',
        revenueCounted: false,
        amountPaisa: '100000',
      }),
      // Superseded record must be ignored
      makeAttr('a3_old', {
        decisionStatus: 'SUPERSEDED',
        amountPaisa: '999999',
      }),
    ],
    concurrency: makeConcurrency(),
    trace: makeTrace(),
    ...overrides,
  };
}

describe('P10.20 — KPI Definitions & Territory Analytics', () => {
  it('enforces non-claims, strict metric separation, GPS-not-proof, dedup, multiple servicing, and estimate-vs-actual rules', () => {
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.contractVersion, 'p10.20.v1');
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.p8DeliveryLockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.hasCryptographicIntegrity, false);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.hasCanonicalP11ContractInRepo, false);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.countsPlannedAsCompleted, false);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.treatsGpsAsProofOfVerifiedVisit, false);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.treatsEstimatedRouteAsActual, false);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.convertsMissingDataToZero, false);
    assert.equal(P10_TERRITORY_ANALYTICS_NON_CLAIMS.startsP1021OrLater, false);

    const res = evaluateTerritoryAnalyticsSnapshot(makeInput(), TENANT_A);
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const byKey = new Map(res.value.metrics.map((m) => [m.kpiKey, m]));
    // Visit execution separation
    assert.equal(byKey.get('PLANNED_VISITS_COUNT')?.numericValue, 4);
    assert.equal(byKey.get('ATTEMPTED_VISITS_COUNT')?.numericValue, 2);
    assert.equal(byKey.get('COMPLETED_VISITS_COUNT')?.numericValue, 2);
    // Raw GPS verified on v2 must NOT count as verified visit!
    assert.equal(byKey.get('VERIFIED_VISITS_COUNT')?.numericValue, 1);
    assert.ok(
      byKey
        .get('VERIFIED_VISITS_COUNT')
        ?.dataGapReasons.some((g) => g.startsWith('GPS_ONLY_NOT_COUNTED_AS_VERIFIED:1')),
    );
    assert.equal(byKey.get('MISSED_VISITS_COUNT')?.numericValue, 1);

    // Coverage: 1 of 3 eligible customers completed => 3333 bps (HALF_UP)
    assert.equal(byKey.get('CUSTOMER_COVERAGE_RATE_BPS')?.numericValue, 3333);
    assert.equal(byKey.get('CUSTOMER_COVERAGE_RATE_BPS')?.numerator, '1');
    assert.equal(byKey.get('CUSTOMER_COVERAGE_RATE_BPS')?.denominator, '3');

    // Servicing frequency: CUST_1 has 2/2, CUST_2 0/2, CUST_3 0/2 => 2/6 = 3333 bps
    assert.equal(byKey.get('SERVICING_FREQUENCY_ADHERENCE_BPS')?.numericValue, 3333);

    // Beat adherence: 2 completed / 4 planned = 5000 bps
    assert.equal(byKey.get('BEAT_ADHERENCE_BPS')?.numericValue, 5000);

    // Workforce utilization: 360 / 480 = 7500 bps (ESTIMATED_PLANNED_LOAD, P11 unresolved)
    assert.equal(byKey.get('WORKFORCE_WORKLOAD_UTILIZATION_BPS')?.numericValue, 7500);
    assert.equal(byKey.get('WORKFORCE_WORKLOAD_UTILIZATION_BPS')?.metricNature, 'ESTIMATED');
    assert.ok(
      byKey
        .get('WORKFORCE_WORKLOAD_UTILIZATION_BPS')
        ?.dataGapReasons.includes('P11_UNRESOLVED_READ_ONLY'),
    );

    // Route variance: ONLY r1 counted (r2 estimate-only excluded, never assumed actual)
    assert.equal(
      byKey.get('ROUTE_DISTANCE_ESTIMATED_VS_ACTUAL_VARIANCE_METERS')?.numericValue,
      1500,
    );
    assert.equal(
      byKey.get('ROUTE_DURATION_ESTIMATED_VS_ACTUAL_VARIANCE_SECONDS')?.numericValue,
      300,
    );
    assert.ok(
      byKey
        .get('ROUTE_DISTANCE_ESTIMATED_VS_ACTUAL_VARIANCE_METERS')
        ?.dataGapReasons.some((g) => g.startsWith('ROUTES_EXCLUDED_MISSING_ESTIMATE_OR_ACTUAL:1')),
    );

    // Sales attribution: duplicate revenue blocked, legitimate multiple servicing allowed, superseded excluded
    assert.equal(byKey.get('ATTRIBUTED_ORDERS_COUNT')?.numericValue, 1);
    assert.equal(byKey.get('ATTRIBUTED_SALES_PAISA')?.bigintStringValue, '250000');
    assert.equal(byKey.get('ATTRIBUTED_SALES_PAISA')?.numericValue, null); // paisa kept as bigint string
    assert.equal(byKey.get('UNATTRIBUTED_ORDERS_COUNT')?.numericValue, 1);
    assert.equal(byKey.get('UNATTRIBUTED_SALES_PAISA')?.bigintStringValue, '100000');
    assert.ok(
      byKey
        .get('ATTRIBUTED_ORDERS_COUNT')
        ?.conflictRefs.some((c) => c.startsWith('DUPLICATE_REVENUE_ATTRIBUTION:')),
    );
    assert.equal(res.value.isCryptographicIntegrity, false);
    assert.equal(res.value.incompleteSourceDetected, true);
  });

  it('never turns missing data into zero and handles zero denominators explicitly', () => {
    const missingRes = evaluateTerritoryAnalyticsSnapshot(
      makeInput({
        visits: null,
        coverageCustomers: null,
        workforceFacts: null,
        routeComparisons: null,
        attributions: null,
      }),
      TENANT_A,
    );
    assert.equal(missingRes.ok, true);
    if (!missingRes.ok) return;
    for (const m of missingRes.value.metrics) {
      assert.equal(m.valueState, 'UNAVAILABLE_MISSING_DATA');
      assert.equal(m.numericValue, null);
      assert.equal(m.bigintStringValue, null);
      assert.equal(m.sourceCompleteness, 'MISSING');
    }
    assert.equal(missingRes.value.incompleteSourceDetected, true);

    const zeroDenRes = evaluateTerritoryAnalyticsSnapshot(
      makeInput({
        visits: [],
        coverageCustomers: [],
        workforceFacts: [],
        routeComparisons: [
          makeRoute('est_only', {
            actualDistanceMeters: null,
            actualTravelSeconds: null,
            actualSourceKind: 'UNAVAILABLE',
          }),
        ],
        attributions: [],
      }),
      TENANT_A,
    );
    assert.equal(zeroDenRes.ok, true);
    if (!zeroDenRes.ok) return;
    const byKey = new Map(zeroDenRes.value.metrics.map((m) => [m.kpiKey, m]));
    assert.equal(byKey.get('CUSTOMER_COVERAGE_RATE_BPS')?.valueState, 'NULL_ZERO_DENOMINATOR');
    assert.equal(byKey.get('CUSTOMER_COVERAGE_RATE_BPS')?.numericValue, null);
    assert.equal(byKey.get('BEAT_ADHERENCE_BPS')?.valueState, 'NULL_ZERO_DENOMINATOR');
    assert.equal(
      byKey.get('SERVICING_FREQUENCY_ADHERENCE_BPS')?.valueState,
      'NULL_ZERO_DENOMINATOR',
    );
    assert.equal(
      byKey.get('WORKFORCE_WORKLOAD_UTILIZATION_BPS')?.valueState,
      'NULL_ZERO_DENOMINATOR',
    );
    assert.equal(
      byKey.get('ROUTE_DISTANCE_ESTIMATED_VS_ACTUAL_VARIANCE_METERS')?.valueState,
      'UNAVAILABLE_MISSING_DATA',
    );
  });

  it('rejects tenant mismatches, duplicate visit events, window/timezone errors, and version mismatches', () => {
    // Cross-tenant fact rejected
    const badTenant = evaluateTerritoryAnalyticsSnapshot(
      makeInput({ visits: [makeVisit('x1', { tenantId: TENANT_B })] }),
      TENANT_A,
    );
    assert.equal(badTenant.ok, false);
    if (!badTenant.ok) {
      assert.ok(badTenant.errors.some((e) => e.code === P10TerritoryAnalyticsErrorCode.TenantMismatch));
    }

    // Duplicate visit event keys deduplicated cleanly
    const dupVisitRes = evaluateTerritoryAnalyticsSnapshot(
      makeInput({
        visits: [
          makeVisit('dv1', { sourceEventKey: 'same_evt' }),
          makeVisit('dv2', { sourceEventKey: 'same_evt' }),
        ],
      }),
      TENANT_A,
    );
    assert.equal(dupVisitRes.ok, true);
    if (dupVisitRes.ok) {
      const m = dupVisitRes.value.metrics.find((x) => x.kpiKey === 'COMPLETED_VISITS_COUNT');
      assert.equal(m?.numericValue, 1);
      assert.equal(m?.duplicateCountExcluded, 1);
    }

    // Invalid time window (endUtc <= startUtc)
    const badWin = validateAnalyticsWindow(
      makeWindow({
        startUtc: asP10IsoUtcTimestamp('2026-12-31T00:00:00Z'),
        endUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
      }),
    );
    assert.equal(badWin.ok, false);

    // Invalid bare timezone abbreviation
    const badTz = validateAnalyticsWindow(
      makeWindow({
        timezone: {
          timeZoneId: 'PKT',
          utcOffsetMinutes: 300,
          calendarBasis: 'local_calendar_date',
          dstHandling: 'fixed_offset_explicit',
        },
      }),
    );
    assert.equal(badTz.ok, false);
    if (!badTz.ok) {
      assert.ok(badTz.errors.some((e) => e.code === P10TerritoryAnalyticsErrorCode.InvalidTimezone));
    }

    // Half-open window boundary: event at exact endUtc MUST be excluded
    const boundaryRes = evaluateTerritoryAnalyticsSnapshot(
      makeInput({
        visits: [
          makeVisit('in_win', { occurredAtUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z') }),
          makeVisit('at_end', { occurredAtUtc: asP10IsoUtcTimestamp('2026-12-31T23:59:59Z') }),
        ],
      }),
      TENANT_A,
    );
    assert.equal(boundaryRes.ok, true);
    if (boundaryRes.ok) {
      const m = boundaryRes.value.metrics.find((x) => x.kpiKey === 'COMPLETED_VISITS_COUNT');
      assert.equal(m?.numericValue, 1);
    }

    // Version mismatch on KPI definition
    const badDefVer = validateKpiDefinitionRecord(
      { ...makeKpiDef('PLANNED_VISITS_COUNT'), contractVersion: 'p10.99.v1' },
      TENANT_A,
    );
    assert.equal(badDefVer.ok, false);

    // Scope tenant mismatch
    assert.equal(validateAnalyticsScope(makeScope({ tenantId: TENANT_B }), TENANT_A).ok, false);

    // Stale source references explicitly surfaced
    const staleRes = evaluateTerritoryAnalyticsSnapshot(
      makeInput({
        coverageCustomers: [makeCustomer(CUST_1, { isStaleReference: true })],
      }),
      TENANT_A,
    );
    assert.equal(staleRes.ok, true);
    if (staleRes.ok) {
      assert.equal(staleRes.value.staleSourceDetected, true);
      const cov = staleRes.value.metrics.find((x) => x.kpiKey === 'CUSTOMER_COVERAGE_RATE_BPS');
      assert.equal(cov?.isStale, true);
      assert.equal(cov?.sourceCompleteness, 'STALE');
    }
  });

  it('enforces reproducibility, fingerprint tamper rejection, lifecycle locks, and append-only supersession', () => {
    const r1 = evaluateTerritoryAnalyticsSnapshot(makeInput(), TENANT_A);
    const r2 = evaluateTerritoryAnalyticsSnapshot(makeInput(), TENANT_A);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    if (!r1.ok || !r2.ok) return;

    assert.equal(r1.value.snapshotFingerprint, r2.value.snapshotFingerprint);
    assert.equal(validateAnalyticsSnapshotRecord(r1.value, TENANT_A).ok, true);

    // Tampered fingerprint rejected
    const tampered = {
      ...r1.value,
      snapshotFingerprint: asP10AnalyticsFingerprint('kfp_0000000000000000'),
    };
    const tamperRes = validateAnalyticsSnapshotRecord(tampered, TENANT_A);
    assert.equal(tamperRes.ok, false);
    if (!tamperRes.ok) {
      assert.ok(
        tamperRes.errors.some((e) => e.code === P10TerritoryAnalyticsErrorCode.FingerprintMismatch),
      );
    }

    // Valid snapshot transition COMPUTED -> PUBLISHED
    const pubRes = transitionAnalyticsSnapshotLifecycle(r1.value, 'PUBLISHED', {
      trustedTenantId: TENANT_A,
      actorId: ACTOR_ANALYST,
      actorKind: ActorKind.HumanUser,
      nextSnapshotVersionId: asP10AnalyticsSnapshotVersionId('ksnv_202612_t1_v2'),
      updatedAtUtc: '2026-12-31T23:59:59Z',
    });
    assert.equal(pubRes.ok, true);
    if (!pubRes.ok) return;

    // Append-only supersession
    const replInput = makeInput({
      snapshotVersionId: asP10AnalyticsSnapshotVersionId('ksnv_202612_t1_v3'),
      supersedesSnapshotVersionId: pubRes.value.snapshotVersionId,
      revisionNumber: pubRes.value.revisionNumber + 1,
    });
    const replRes = evaluateTerritoryAnalyticsSnapshot(replInput, TENANT_A);
    assert.equal(replRes.ok, true);
    if (!replRes.ok) return;

    const supRes = supersedeAnalyticsSnapshot(pubRes.value, replRes.value, {
      trustedTenantId: TENANT_A,
      correctionReason: 'Late offline visit synced after initial publication',
      correctionSourceRef: 'p10.15:batch_01',
    });
    assert.equal(supRes.ok, true);
    if (!supRes.ok) return;
    assert.equal(supRes.value.supersededPrior.lifecycleStatus, 'SUPERSEDED');

    // Terminal lock: SUPERSEDED -> PUBLISHED forbidden
    const illegalSnap = transitionAnalyticsSnapshotLifecycle(
      supRes.value.supersededPrior,
      'PUBLISHED',
      {
        trustedTenantId: TENANT_A,
        actorId: ACTOR_ANALYST,
        actorKind: ActorKind.HumanUser,
        nextSnapshotVersionId: asP10AnalyticsSnapshotVersionId('ksnv_202612_t1_v4'),
        updatedAtUtc: '2026-12-31T23:59:59Z',
      },
    );
    assert.equal(illegalSnap.ok, false);

    // KPI definition RETIRED terminal lock
    const activeDef = makeKpiDef('PLANNED_VISITS_COUNT');
    const retired = transitionKpiDefinitionLifecycle(activeDef, 'RETIRED', {
      trustedTenantId: TENANT_A,
      actorId: ACTOR_ANALYST,
      actorKind: ActorKind.HumanUser,
      nextDefinitionVersionId: asP10KpiDefinitionVersionId('kpiv_planned_v2'),
      updatedAtUtc: '2026-12-31T23:59:59Z',
    });
    assert.equal(retired.ok, true);
    if (retired.ok) {
      const illegalDef = transitionKpiDefinitionLifecycle(retired.value, 'ACTIVE', {
        trustedTenantId: TENANT_A,
        actorId: ACTOR_ANALYST,
        actorKind: ActorKind.HumanUser,
        nextDefinitionVersionId: asP10KpiDefinitionVersionId('kpiv_planned_v3'),
        updatedAtUtc: '2026-12-31T23:59:59Z',
      });
      assert.equal(illegalDef.ok, false);
    }
  });

  it('rejects ratio averaging, mixed versions/windows/tenants, hostile inputs, purity breaches, and barrel edits', () => {
    const win = makeWindow();
    const s1 = evaluateTerritoryAnalyticsSnapshot(makeInput(), TENANT_A);
    const s2 = evaluateTerritoryAnalyticsSnapshot(
      makeInput({
        snapshotId: asP10AnalyticsSnapshotId('ksnp_202612_t2'),
        snapshotVersionId: asP10AnalyticsSnapshotVersionId('ksnv_202612_t2_v1'),
        visits: [
          makeVisit('b1', { customerId: CUST_1, status: 'COMPLETED' }),
          makeVisit('b2', { customerId: CUST_2, status: 'COMPLETED' }),
        ],
        coverageCustomers: [makeCustomer(CUST_1), makeCustomer(CUST_2)],
      }),
      TENANT_A,
    );
    assert.equal(s1.ok && s2.ok, true);
    if (!s1.ok || !s2.ok) return;

    const cov1 = s1.value.metrics.find((m) => m.kpiKey === 'CUSTOMER_COVERAGE_RATE_BPS')!;
    const cov2 = s2.value.metrics.find((m) => m.kpiKey === 'CUSTOMER_COVERAGE_RATE_BPS')!;

    // Averaging ratios FORBIDDEN
    const avgRes = aggregateKpiMetrics(
      {
        tenantId: TENANT_A,
        kpiKey: 'CUSTOMER_COVERAGE_RATE_BPS',
        requestedMode: 'AVERAGE_RATIOS',
        expectedWindow: win,
        expectedDefinitionVersionId: cov1.definitionVersionId,
        entries: [
          { tenantId: TENANT_A, window: win, metric: cov1 },
          { tenantId: TENANT_A, window: win, metric: cov2 },
        ],
      },
      TENANT_A,
    );
    assert.equal(avgRes.ok, false);

    // Recompute from summed totals: (1 + 2) / (3 + 2) = 3/5 = 6000 bps (NOT avg of 3333 & 10000 = 6667!)
    const recompRes = aggregateKpiMetrics(
      {
        tenantId: TENANT_A,
        kpiKey: 'CUSTOMER_COVERAGE_RATE_BPS',
        requestedMode: 'RECOMPUTE_RATIO_FROM_TOTALS',
        expectedWindow: win,
        expectedDefinitionVersionId: cov1.definitionVersionId,
        entries: [
          { tenantId: TENANT_A, window: win, metric: cov1 },
          { tenantId: TENANT_A, window: win, metric: cov2 },
        ],
      },
      TENANT_A,
    );
    assert.equal(recompRes.ok, true);
    if (recompRes.ok) {
      assert.equal(recompRes.value.numericValue, 6000);
      assert.equal(recompRes.value.numerator, '3');
      assert.equal(recompRes.value.denominator, '5');
    }

    // Mismatched definition version rejected
    const verMix = aggregateKpiMetrics(
      {
        tenantId: TENANT_A,
        kpiKey: 'CUSTOMER_COVERAGE_RATE_BPS',
        requestedMode: 'RECOMPUTE_RATIO_FROM_TOTALS',
        expectedWindow: win,
        expectedDefinitionVersionId: asP10KpiDefinitionVersionId('kpiv_other_v9'),
        entries: [{ tenantId: TENANT_A, window: win, metric: cov1 }],
      },
      TENANT_A,
    );
    assert.equal(verMix.ok, false);

    // Hostile getter trap & AI actor rejection
    const hostile = {} as Record<string, unknown>;
    Object.defineProperty(hostile, 'snapshotId', {
      enumerable: true,
      get() {
        throw new Error('getter must not execute');
      },
    });
    assert.equal(validateAnalyticsSnapshotRecord(hostile, TENANT_A).ok, false);
    assert.equal(
      validateKpiDefinitionRecord(
        makeKpiDef('PLANNED_VISITS_COUNT', { actorKind: ActorKind.AiAgent }),
        TENANT_A,
      ).ok,
      false,
    );

    // Static purity scan across contracts & validators
    const forbidden = [
      'Date.now(',
      'new Date(',
      'Math.random(',
      'parseFloat(',
      'process.env',
      'require(',
      'node:fs',
      'node:crypto',
      'fetch(',
    ];
    for (const filePath of [
      'src/shared/territoryAnalyticsContracts.ts',
      'src/shared/territoryAnalyticsValidators.ts',
    ]) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const token of forbidden) {
        assert.equal(content.includes(token), false, `${filePath} must not contain ${token}`);
      }
    }

    // Barrel isolation: src/shared/index.ts must NOT export P10.20
    const indexContent = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(indexContent.includes('territoryAnalytics'), false);
  });
});
