/**
 * P10.20 — KPI Definitions & Territory Analytics Contracts (`p10.20.v1`).
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.19 for versioned territory & field-sales KPI definitions,
 * deterministic calculation semantics, provenance, and reproducible snapshots.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   UI views, live analytics pipelines, or background jobs.
 * - Advisory and non-mutating: analytics never mutate P5/P6/P8/P9/P10 source
 *   records and never trigger operational or financial actions.
 * - P11 remains unresolved read-only; no canonical EmployeeId is invented.
 * - Deterministic fingerprints are non-cryptographic (`fnv1aHex64` convention)
 *   and do NOT claim cryptographic integrity or tamper-proof evidence.
 * - Zero edits to P10.01–P10.19, P5–P9, P11, or `src/shared/index.ts`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import { P10_BEAT_MEMBERSHIP_CONTRACT_VERSION } from './beatCustomerMembershipContracts.ts';
import { P10_BEAT_CONTRACT_VERSION } from './beatDefinitionContracts.ts';
import {
  P10_RECURRENCE_CONTRACT_VERSION,
  type P10ScheduleTimezoneContext,
} from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import { P10_CUSTOMER_GEO_CONTRACT_VERSION } from './customerGeographyContracts.ts';
import { P10_DAILY_PLAN_CONTRACT_VERSION } from './dailyBeatPlanContracts.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
} from './deliveryContracts.ts';
import { P10_FIELD_EXCEPTION_CONTRACT_VERSION } from './fieldExceptionContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BeatId,
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TraceContext,
  type P10ValidTimeRange,
} from './fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  type P10FieldVisitId,
  type P10FieldVisitStatus,
  type P10FieldVisitVersionId,
} from './fieldVisitContracts.ts';
import {
  P10_GPS_EVIDENCE_CONTRACT_VERSION,
  type P10GpsVerificationStatus,
} from './gpsEvidenceContracts.ts';
import { RoundingMode } from './money.ts';
import { P10_OFFLINE_SYNC_CONTRACT_VERSION } from './offlineSyncContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import {
  P10_CROSS_DOMAIN_CONTRACT_VERSION,
  type P10IntegrationDomainId,
} from './p10CrossDomainIntegrationContracts.ts';
import {
  PARTY_IDENTITY_CONTRACT_VERSION,
  type CustomerId,
} from './partyIdentityContracts.ts';
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  type P10PublishedPlanId,
} from './publishedBeatPlanContracts.ts';
import { P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION } from './routeIntelligenceContracts.ts';
import {
  P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
  type P10AttributionDecisionStatus,
  type P10SalesAttributionId,
  type P10SalesAttributionOutcome,
  type P10SalesAttributionVersionId,
} from './salesAttributionContracts.ts';
import { SALES_ORDER_CONTRACT_VERSION } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import { P10_ASSIGNMENT_CONTRACT_VERSION } from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';
import {
  P10_WORKFORCE_CONTRACT_VERSION,
  type P10WorkforceAssignmentId,
} from './workforceCapacityContracts.ts';

export const P10_TERRITORY_ANALYTICS_CONTRACT_VERSION = 'p10.20.v1' as const;
export const P10_ANALYTICS_BPS_SCALE = 10_000n as const;
export const P10_ANALYTICS_MAX_TEXT_LENGTH = 500 as const;
export const P10_ANALYTICS_MAX_FACTS_PER_DOMAIN = 500 as const;
export const P10_ANALYTICS_MAX_SOURCE_REFS = 1_000 as const;
export const P10_ANALYTICS_MAX_DATA_GAPS = 200 as const;
export const P10_ANALYTICS_MAX_AGGREGATION_INPUTS = 200 as const;

// ---------------------------------------------------------------------------
// Branded P10.20 Identifiers
// ---------------------------------------------------------------------------

declare const p10KpiDefinitionIdBrand: unique symbol;
declare const p10KpiDefinitionVersionIdBrand: unique symbol;
declare const p10AnalyticsSnapshotIdBrand: unique symbol;
declare const p10AnalyticsSnapshotVersionIdBrand: unique symbol;
declare const p10AnalyticsFingerprintBrand: unique symbol;

export type P10KpiDefinitionId = string & { readonly [p10KpiDefinitionIdBrand]: true };
export type P10KpiDefinitionVersionId = string & {
  readonly [p10KpiDefinitionVersionIdBrand]: true;
};
export type P10AnalyticsSnapshotId = string & {
  readonly [p10AnalyticsSnapshotIdBrand]: true;
};
export type P10AnalyticsSnapshotVersionId = string & {
  readonly [p10AnalyticsSnapshotVersionIdBrand]: true;
};
export type P10AnalyticsFingerprint = string & {
  readonly [p10AnalyticsFingerprintBrand]: true;
};

export const P10_KPI_DEFINITION_ID_PREFIX = 'kpid_' as const;
export const P10_KPI_DEFINITION_VERSION_ID_PREFIX = 'kpiv_' as const;
export const P10_ANALYTICS_SNAPSHOT_ID_PREFIX = 'ksnp_' as const;
export const P10_ANALYTICS_SNAPSHOT_VERSION_ID_PREFIX = 'ksnv_' as const;
export const P10_ANALYTICS_FINGERPRINT_PREFIX = 'kfp_' as const;

export const asP10KpiDefinitionId = (v: string): P10KpiDefinitionId =>
  v as P10KpiDefinitionId;
export const asP10KpiDefinitionVersionId = (v: string): P10KpiDefinitionVersionId =>
  v as P10KpiDefinitionVersionId;
export const asP10AnalyticsSnapshotId = (v: string): P10AnalyticsSnapshotId =>
  v as P10AnalyticsSnapshotId;
export const asP10AnalyticsSnapshotVersionId = (v: string): P10AnalyticsSnapshotVersionId =>
  v as P10AnalyticsSnapshotVersionId;
export const asP10AnalyticsFingerprint = (v: string): P10AnalyticsFingerprint =>
  v as P10AnalyticsFingerprint;

// ---------------------------------------------------------------------------
// Strict P10.20 Non-Claims
// ---------------------------------------------------------------------------

export interface P10TerritoryAnalyticsNonClaims {
  readonly contractVersion: typeof P10_TERRITORY_ANALYTICS_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly assignmentVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly conflictVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly beatVersion: typeof P10_BEAT_CONTRACT_VERSION;
  readonly beatMembershipVersion: typeof P10_BEAT_MEMBERSHIP_CONTRACT_VERSION;
  readonly recurrenceVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly workforceVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
  readonly dailyPlanVersion: typeof P10_DAILY_PLAN_CONTRACT_VERSION;
  readonly publishedPlanVersion: typeof P10_PUBLISHED_PLAN_CONTRACT_VERSION;
  readonly fieldVisitVersion: typeof P10_FIELD_VISIT_CONTRACT_VERSION;
  readonly gpsEvidenceVersion: typeof P10_GPS_EVIDENCE_CONTRACT_VERSION;
  readonly offlineSyncVersion: typeof P10_OFFLINE_SYNC_CONTRACT_VERSION;
  readonly routeIntelligenceVersion: typeof P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION;
  readonly fieldExceptionVersion: typeof P10_FIELD_EXCEPTION_CONTRACT_VERSION;
  readonly crossDomainVersion: typeof P10_CROSS_DOMAIN_CONTRACT_VERSION;
  readonly salesAttributionVersion: typeof P10_SALES_ATTRIBUTION_CONTRACT_VERSION;
  readonly p5PartyIdentityVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly p5OutletIdentityVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly p6SalesOrderVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly p8DeliveryVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly p8DeliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly p9VanSalesVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly hostDomainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly isPersisted: false;
  readonly hasHttpApi: false;
  readonly hasUi: false;
  readonly hasLiveAnalyticsEngine: false;
  readonly hasBackgroundJobs: false;
  readonly hasCryptographicIntegrity: false;
  readonly usesDeterministicNonCryptoFingerprint: true;
  readonly ownsCustomerIdentity: false;
  readonly ownsOrderOrSalesAuthority: false;
  readonly ownsDeliveryAuthority: false;
  readonly ownsVanSalesAuthority: false;
  readonly ownsEmployeeIdentity: false;
  readonly hasCanonicalP11ContractInRepo: false;
  readonly hasCanonicalP5EmployeeId: false;
  readonly countsPlannedAsCompleted: false;
  readonly treatsGpsAsProofOfVerifiedVisit: false;
  readonly treatsEstimatedRouteAsActual: false;
  readonly convertsMissingDataToZero: false;
  readonly mutatesSourceDomainRecords: false;
  readonly triggersOperationalOrFinancialActions: false;
  readonly startsP1021OrLater: false;
}

export const P10_TERRITORY_ANALYTICS_NON_CLAIMS: P10TerritoryAnalyticsNonClaims =
  Object.freeze({
    contractVersion: P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
    foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
    territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
    geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
    customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
    assignmentVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
    conflictVersion: P10_CONFLICT_CONTRACT_VERSION,
    beatVersion: P10_BEAT_CONTRACT_VERSION,
    beatMembershipVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
    recurrenceVersion: P10_RECURRENCE_CONTRACT_VERSION,
    workforceVersion: P10_WORKFORCE_CONTRACT_VERSION,
    dailyPlanVersion: P10_DAILY_PLAN_CONTRACT_VERSION,
    publishedPlanVersion: P10_PUBLISHED_PLAN_CONTRACT_VERSION,
    fieldVisitVersion: P10_FIELD_VISIT_CONTRACT_VERSION,
    gpsEvidenceVersion: P10_GPS_EVIDENCE_CONTRACT_VERSION,
    offlineSyncVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
    routeIntelligenceVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
    fieldExceptionVersion: P10_FIELD_EXCEPTION_CONTRACT_VERSION,
    crossDomainVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
    salesAttributionVersion: P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
    p5PartyIdentityVersion: PARTY_IDENTITY_CONTRACT_VERSION,
    p5OutletIdentityVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
    p6SalesOrderVersion: SALES_ORDER_CONTRACT_VERSION,
    p8DeliveryVersion: DELIVERY_CONTRACT_VERSION,
    p8DeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
    p9VanSalesVersion: VAN_SALES_CONTRACT_VERSION,
    hostDomainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    isPersisted: false as const,
    hasHttpApi: false as const,
    hasUi: false as const,
    hasLiveAnalyticsEngine: false as const,
    hasBackgroundJobs: false as const,
    hasCryptographicIntegrity: false as const,
    usesDeterministicNonCryptoFingerprint: true as const,
    ownsCustomerIdentity: false as const,
    ownsOrderOrSalesAuthority: false as const,
    ownsDeliveryAuthority: false as const,
    ownsVanSalesAuthority: false as const,
    ownsEmployeeIdentity: false as const,
    hasCanonicalP11ContractInRepo: false as const,
    hasCanonicalP5EmployeeId: false as const,
    countsPlannedAsCompleted: false as const,
    treatsGpsAsProofOfVerifiedVisit: false as const,
    treatsEstimatedRouteAsActual: false as const,
    convertsMissingDataToZero: false as const,
    mutatesSourceDomainRecords: false as const,
    triggersOperationalOrFinancialActions: false as const,
    startsP1021OrLater: false as const,
  });

// ---------------------------------------------------------------------------
// Closed-Set KPI Keys, Categories, Natures, Units & Lifecycle Semantics
// ---------------------------------------------------------------------------

export type P10KpiKey =
  | 'PLANNED_VISITS_COUNT'
  | 'ATTEMPTED_VISITS_COUNT'
  | 'COMPLETED_VISITS_COUNT'
  | 'VERIFIED_VISITS_COUNT'
  | 'MISSED_VISITS_COUNT'
  | 'CUSTOMER_COVERAGE_RATE_BPS'
  | 'SERVICING_FREQUENCY_ADHERENCE_BPS'
  | 'BEAT_ADHERENCE_BPS'
  | 'WORKFORCE_WORKLOAD_UTILIZATION_BPS'
  | 'ROUTE_DISTANCE_ESTIMATED_VS_ACTUAL_VARIANCE_METERS'
  | 'ROUTE_DURATION_ESTIMATED_VS_ACTUAL_VARIANCE_SECONDS'
  | 'ATTRIBUTED_ORDERS_COUNT'
  | 'UNATTRIBUTED_ORDERS_COUNT'
  | 'ATTRIBUTED_SALES_PAISA'
  | 'UNATTRIBUTED_SALES_PAISA';

export const P10_KPI_KEYS: readonly P10KpiKey[] = Object.freeze([
  'PLANNED_VISITS_COUNT',
  'ATTEMPTED_VISITS_COUNT',
  'COMPLETED_VISITS_COUNT',
  'VERIFIED_VISITS_COUNT',
  'MISSED_VISITS_COUNT',
  'CUSTOMER_COVERAGE_RATE_BPS',
  'SERVICING_FREQUENCY_ADHERENCE_BPS',
  'BEAT_ADHERENCE_BPS',
  'WORKFORCE_WORKLOAD_UTILIZATION_BPS',
  'ROUTE_DISTANCE_ESTIMATED_VS_ACTUAL_VARIANCE_METERS',
  'ROUTE_DURATION_ESTIMATED_VS_ACTUAL_VARIANCE_SECONDS',
  'ATTRIBUTED_ORDERS_COUNT',
  'UNATTRIBUTED_ORDERS_COUNT',
  'ATTRIBUTED_SALES_PAISA',
  'UNATTRIBUTED_SALES_PAISA',
] as const);

export type P10KpiCategory =
  | 'VISIT_EXECUTION'
  | 'COVERAGE_AND_FREQUENCY'
  | 'BEAT_ADHERENCE'
  | 'WORKFORCE_CAPACITY'
  | 'ROUTE_PERFORMANCE'
  | 'SALES_ATTRIBUTION';

export type P10KpiMetricNature =
  | 'PLANNED'
  | 'ATTEMPTED'
  | 'COMPLETED'
  | 'VERIFIED'
  | 'MISSED'
  | 'ESTIMATED'
  | 'ACTUAL'
  | 'ESTIMATED_VS_ACTUAL_VARIANCE'
  | 'ATTRIBUTED'
  | 'UNATTRIBUTED';

export type P10KpiUnit = 'COUNT' | 'BPS' | 'METERS' | 'SECONDS' | 'PAISA';

export type P10KpiAggregationPolicy =
  | 'SUM_ADDITIVE'
  | 'RECOMPUTE_RATIO_FROM_TOTALS'
  | 'NON_ADDITIVE';

export type P10KpiZeroDenominatorPolicy = 'NULL_UNDEFINED';
export type P10KpiMissingDataPolicy = 'UNAVAILABLE_NOT_ZERO';

export type P10KpiDefinitionLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'DEPRECATED'
  | 'RETIRED';

export const P10_KPI_DEFINITION_TRANSITIONS: Readonly<
  Record<P10KpiDefinitionLifecycleStatus, readonly P10KpiDefinitionLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'RETIRED'] as const),
  ACTIVE: Object.freeze(['DEPRECATED', 'RETIRED'] as const),
  DEPRECATED: Object.freeze(['RETIRED'] as const),
  RETIRED: Object.freeze([] as const),
});

export type P10AnalyticsSnapshotLifecycleStatus =
  | 'DRAFT'
  | 'COMPUTED'
  | 'PUBLISHED'
  | 'SUPERSEDED'
  | 'VOIDED';

export const P10_ANALYTICS_SNAPSHOT_TRANSITIONS: Readonly<
  Record<
    P10AnalyticsSnapshotLifecycleStatus,
    readonly P10AnalyticsSnapshotLifecycleStatus[]
  >
> = Object.freeze({
  DRAFT: Object.freeze(['COMPUTED', 'VOIDED'] as const),
  COMPUTED: Object.freeze(['PUBLISHED', 'SUPERSEDED', 'VOIDED'] as const),
  PUBLISHED: Object.freeze(['SUPERSEDED', 'VOIDED'] as const),
  SUPERSEDED: Object.freeze([] as const),
  VOIDED: Object.freeze([] as const),
});

export interface P10KpiCanonicalMetadata {
  readonly kpiKey: P10KpiKey;
  readonly category: P10KpiCategory;
  readonly metricNature: P10KpiMetricNature;
  readonly unit: P10KpiUnit;
  readonly aggregationPolicy: P10KpiAggregationPolicy;
  readonly defaultRoundingMode: RoundingMode;
  readonly authoritativeDomain: P10IntegrationDomainId;
  readonly numeratorDescription: string;
  readonly denominatorDescription: string | null;
  readonly requiresVerifiedEvidence: boolean;
  readonly strictlySeparatesEstimatedAndActual: boolean;
}

export const P10_CANONICAL_KPI_CATALOG: Readonly<
  Record<P10KpiKey, P10KpiCanonicalMetadata>
> = Object.freeze({
  PLANNED_VISITS_COUNT: Object.freeze({
    kpiKey: 'PLANNED_VISITS_COUNT',
    category: 'VISIT_EXECUTION',
    metricNature: 'PLANNED',
    unit: 'COUNT',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P10',
    numeratorDescription: 'Distinct deduplicated planned field visit records in window.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  ATTEMPTED_VISITS_COUNT: Object.freeze({
    kpiKey: 'ATTEMPTED_VISITS_COUNT',
    category: 'VISIT_EXECUTION',
    metricNature: 'ATTEMPTED',
    unit: 'COUNT',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P10',
    numeratorDescription:
      'Distinct visits with arrival/in-progress/outcome/completed/abandoned/review activity (excludes pure PLANNED, CANCELLED, and MISSED).',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  COMPLETED_VISITS_COUNT: Object.freeze({
    kpiKey: 'COMPLETED_VISITS_COUNT',
    category: 'VISIT_EXECUTION',
    metricNature: 'COMPLETED',
    unit: 'COUNT',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P10',
    numeratorDescription: 'Distinct visits in terminal COMPLETED status only.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  VERIFIED_VISITS_COUNT: Object.freeze({
    kpiKey: 'VERIFIED_VISITS_COUNT',
    category: 'VISIT_EXECUTION',
    metricNature: 'VERIFIED',
    unit: 'COUNT',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P10',
    numeratorDescription:
      'Distinct COMPLETED visits with explicit verification confirmation; raw GPS evidence alone never qualifies.',
    denominatorDescription: null,
    requiresVerifiedEvidence: true,
    strictlySeparatesEstimatedAndActual: true,
  }),
  MISSED_VISITS_COUNT: Object.freeze({
    kpiKey: 'MISSED_VISITS_COUNT',
    category: 'VISIT_EXECUTION',
    metricNature: 'MISSED',
    unit: 'COUNT',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P10',
    numeratorDescription: 'Distinct visits in terminal MISSED status only.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  CUSTOMER_COVERAGE_RATE_BPS: Object.freeze({
    kpiKey: 'CUSTOMER_COVERAGE_RATE_BPS',
    category: 'COVERAGE_AND_FREQUENCY',
    metricNature: 'ACTUAL',
    unit: 'BPS',
    aggregationPolicy: 'RECOMPUTE_RATIO_FROM_TOTALS',
    defaultRoundingMode: RoundingMode.HalfUp,
    authoritativeDomain: 'P10',
    numeratorDescription:
      'Distinct active eligible P5 customers with at least one COMPLETED visit in window.',
    denominatorDescription: 'Total active eligible P5 customers assigned to scope.',
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  SERVICING_FREQUENCY_ADHERENCE_BPS: Object.freeze({
    kpiKey: 'SERVICING_FREQUENCY_ADHERENCE_BPS',
    category: 'COVERAGE_AND_FREQUENCY',
    metricNature: 'ACTUAL',
    unit: 'BPS',
    aggregationPolicy: 'RECOMPUTE_RATIO_FROM_TOTALS',
    defaultRoundingMode: RoundingMode.HalfUp,
    authoritativeDomain: 'P10',
    numeratorDescription:
      'Total COMPLETED visits across customers with explicit non-null target scheduled visits (capped at target per customer to prevent skew).',
    denominatorDescription:
      'Sum of explicit target scheduled visits for eligible customers in window.',
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  BEAT_ADHERENCE_BPS: Object.freeze({
    kpiKey: 'BEAT_ADHERENCE_BPS',
    category: 'BEAT_ADHERENCE',
    metricNature: 'ACTUAL',
    unit: 'BPS',
    aggregationPolicy: 'RECOMPUTE_RATIO_FROM_TOTALS',
    defaultRoundingMode: RoundingMode.HalfUp,
    authoritativeDomain: 'P10',
    numeratorDescription:
      'Distinct published-plan stops with a COMPLETED visit in window.',
    denominatorDescription:
      'Total planned visits tied to published beat plans in window.',
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  WORKFORCE_WORKLOAD_UTILIZATION_BPS: Object.freeze({
    kpiKey: 'WORKFORCE_WORKLOAD_UTILIZATION_BPS',
    category: 'WORKFORCE_CAPACITY',
    metricNature: 'ESTIMATED',
    unit: 'BPS',
    aggregationPolicy: 'RECOMPUTE_RATIO_FROM_TOTALS',
    defaultRoundingMode: RoundingMode.HalfUp,
    authoritativeDomain: 'P10',
    numeratorDescription:
      'Sum of estimated planned load minutes (strictly ESTIMATED_PLANNED_LOAD, not actual worked hours; P11 unresolved).',
    denominatorDescription:
      'Sum of configured maxDailyMinutes across active workforce capacity profiles in scope.',
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  ROUTE_DISTANCE_ESTIMATED_VS_ACTUAL_VARIANCE_METERS: Object.freeze({
    kpiKey: 'ROUTE_DISTANCE_ESTIMATED_VS_ACTUAL_VARIANCE_METERS',
    category: 'ROUTE_PERFORMANCE',
    metricNature: 'ESTIMATED_VS_ACTUAL_VARIANCE',
    unit: 'METERS',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.HalfUp,
    authoritativeDomain: 'P10',
    numeratorDescription:
      'Sum of (actualDistanceMeters - estimatedDistanceMeters) strictly for routes having BOTH measured actual telemetry and provider estimate.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  ROUTE_DURATION_ESTIMATED_VS_ACTUAL_VARIANCE_SECONDS: Object.freeze({
    kpiKey: 'ROUTE_DURATION_ESTIMATED_VS_ACTUAL_VARIANCE_SECONDS',
    category: 'ROUTE_PERFORMANCE',
    metricNature: 'ESTIMATED_VS_ACTUAL_VARIANCE',
    unit: 'SECONDS',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.HalfUp,
    authoritativeDomain: 'P10',
    numeratorDescription:
      'Sum of (actualTravelSeconds - estimatedTravelSeconds) strictly for routes having BOTH measured actual telemetry and provider estimate.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  ATTRIBUTED_ORDERS_COUNT: Object.freeze({
    kpiKey: 'ATTRIBUTED_ORDERS_COUNT',
    category: 'SALES_ATTRIBUTION',
    metricNature: 'ATTRIBUTED',
    unit: 'COUNT',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P6',
    numeratorDescription:
      'Distinct deduplicated ACTIVE authoritative P6/P9 order/sale facts with outcome VALID_ATTRIBUTED and revenueCounted: true.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  UNATTRIBUTED_ORDERS_COUNT: Object.freeze({
    kpiKey: 'UNATTRIBUTED_ORDERS_COUNT',
    category: 'SALES_ATTRIBUTION',
    metricNature: 'UNATTRIBUTED',
    unit: 'COUNT',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P6',
    numeratorDescription:
      'Distinct deduplicated ACTIVE authoritative P6/P9 order/sale facts with outcome UNATTRIBUTED.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  ATTRIBUTED_SALES_PAISA: Object.freeze({
    kpiKey: 'ATTRIBUTED_SALES_PAISA',
    category: 'SALES_ATTRIBUTION',
    metricNature: 'ATTRIBUTED',
    unit: 'PAISA',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P6',
    numeratorDescription:
      'Exact bigint sum (paisa) of ACTIVE VALID_ATTRIBUTED revenueCounted facts from authoritative P6/P9 records.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
  UNATTRIBUTED_SALES_PAISA: Object.freeze({
    kpiKey: 'UNATTRIBUTED_SALES_PAISA',
    category: 'SALES_ATTRIBUTION',
    metricNature: 'UNATTRIBUTED',
    unit: 'PAISA',
    aggregationPolicy: 'SUM_ADDITIVE',
    defaultRoundingMode: RoundingMode.Trunc,
    authoritativeDomain: 'P6',
    numeratorDescription:
      'Exact bigint sum (paisa) of ACTIVE UNATTRIBUTED facts from authoritative P6/P9 records.',
    denominatorDescription: null,
    requiresVerifiedEvidence: false,
    strictlySeparatesEstimatedAndActual: true,
  }),
});

// ---------------------------------------------------------------------------
// Immutable Versioned KPI Definition Record
// ---------------------------------------------------------------------------

export interface P10KpiDefinitionRecord {
  readonly contractVersion: typeof P10_TERRITORY_ANALYTICS_CONTRACT_VERSION;
  readonly definitionId: P10KpiDefinitionId;
  readonly definitionVersionId: P10KpiDefinitionVersionId;
  readonly supersedesDefinitionVersionId: P10KpiDefinitionVersionId | null;
  readonly revisionNumber: number;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly kpiKey: P10KpiKey;
  readonly formulaVersion: string;
  readonly category: P10KpiCategory;
  readonly metricNature: P10KpiMetricNature;
  readonly unit: P10KpiUnit;
  readonly numeratorSemantics: string;
  readonly denominatorSemantics: string | null;
  readonly zeroDenominatorPolicy: P10KpiZeroDenominatorPolicy;
  readonly missingDataPolicy: P10KpiMissingDataPolicy;
  readonly aggregationPolicy: P10KpiAggregationPolicy;
  readonly roundingMode: RoundingMode;
  readonly ratioScaleFactor: string | null;
  readonly authoritativeDomain: P10IntegrationDomainId;
  readonly requiresVerifiedEvidence: boolean;
  readonly lifecycleStatus: P10KpiDefinitionLifecycleStatus;
  readonly effectiveWindow: P10ValidTimeRange;
  readonly advisoryOnly: true;
  readonly mutatesSourceRecords: false;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

// ---------------------------------------------------------------------------
// Time Window, Scope & Source Reference Provenance
// ---------------------------------------------------------------------------

export interface P10AnalyticsWindow {
  readonly startUtc: P10IsoUtcTimestamp;
  readonly startBoundaryMode: 'INCLUSIVE';
  readonly endUtc: P10IsoUtcTimestamp;
  readonly endBoundaryMode: 'EXCLUSIVE';
  readonly timezone: P10ScheduleTimezoneContext;
  readonly periodKey: string;
}

export type P10AnalyticsScopeKind =
  | 'TENANT'
  | 'TERRITORY'
  | 'BEAT'
  | 'EMPLOYEE_UNRESOLVED_P11';

export interface P10AnalyticsScope {
  readonly scopeKind: P10AnalyticsScopeKind;
  readonly tenantId: TenantId;
  readonly territoryId: P10TerritoryId | null;
  readonly beatId: P10BeatId | null;
  readonly employeeActorId: ActorId | null;
  readonly p11CanonicalEmployeeVerified: false;
}

export type P10AnalyticsSourceCompleteness =
  | 'COMPLETE'
  | 'PARTIAL'
  | 'MISSING'
  | 'STALE';

export type P10AnalyticsMetricValueState =
  | 'VALUE'
  | 'NULL_ZERO_DENOMINATOR'
  | 'UNAVAILABLE_MISSING_DATA'
  | 'CONFLICT_BLOCKED'
  | 'STALE_SOURCE';

export interface P10AnalyticsSourceRef {
  readonly domain: P10IntegrationDomainId;
  readonly entityKind: string;
  readonly entityId: string;
  readonly versionId: string | null;
  readonly contractVersion: string | null;
  readonly isStale: boolean;
  readonly isIncomplete: boolean;
}

// ---------------------------------------------------------------------------
// Read-Only Evaluation Input Facts (Zero Source-Domain Mutation)
// ---------------------------------------------------------------------------

export interface P10AnalyticsVisitFact {
  readonly tenantId: TenantId;
  readonly visitId: P10FieldVisitId;
  readonly visitVersionId: P10FieldVisitVersionId;
  readonly sourceEventKey: string;
  readonly publicationId: P10PublishedPlanId | null;
  readonly territoryId: P10TerritoryId | null;
  readonly beatId: P10BeatId | null;
  readonly customerId: CustomerId;
  readonly status: P10FieldVisitStatus;
  readonly isPlannedFromPublishedPlan: boolean;
  readonly occurredAtUtc: P10IsoUtcTimestamp;
  readonly hasGpsEvidence: boolean;
  readonly gpsVerificationStatus: P10GpsVerificationStatus | null;
  /**
   * Explicit independent confirmation that the visit itself is verified.
   * Raw GPS evidence alone (`gpsVerificationStatus === 'VERIFIED'`) MUST NOT
   * set this true without explicit completed-visit verification.
   */
  readonly isExplicitlyVerifiedVisit: boolean;
  readonly isStaleReference: boolean;
  readonly sourceContractVersion: typeof P10_FIELD_VISIT_CONTRACT_VERSION;
}

export interface P10AnalyticsCoverageCustomerFact {
  readonly tenantId: TenantId;
  readonly customerId: CustomerId;
  readonly territoryId: P10TerritoryId | null;
  readonly beatId: P10BeatId | null;
  readonly isActiveEligible: boolean;
  readonly targetScheduledVisits: number | null;
  readonly isStaleReference: boolean;
  readonly sourceContractVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
}

export interface P10AnalyticsWorkforceFact {
  readonly tenantId: TenantId;
  readonly assignmentId: P10WorkforceAssignmentId;
  readonly employeeActorId: ActorId;
  readonly p11CanonicalEmployeeVerified: false;
  readonly maxDailyMinutes: number | null;
  readonly estimatedPlannedMinutes: number | null;
  readonly workClassification: 'ESTIMATED_PLANNED_LOAD';
  readonly actualWorkedMinutes: number | null;
  readonly isStaleReference: boolean;
  readonly sourceContractVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
}

export interface P10AnalyticsRouteComparisonFact {
  readonly tenantId: TenantId;
  readonly routeRecordKey: string;
  readonly publicationId: P10PublishedPlanId | null;
  readonly occurredAtUtc: P10IsoUtcTimestamp;
  readonly estimatedDistanceMeters: number | null;
  readonly actualDistanceMeters: number | null;
  readonly estimatedTravelSeconds: number | null;
  readonly actualTravelSeconds: number | null;
  readonly estimateSourceKind: 'ROUTE_PROVIDER_ESTIMATE' | 'UNAVAILABLE';
  readonly actualSourceKind: 'MEASURED_TELEMETRY' | 'UNAVAILABLE';
  readonly isLiveTrafficData: false;
  readonly isStaleReference: boolean;
  readonly sourceContractVersion: typeof P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION;
}

export interface P10AnalyticsAttributionFact {
  readonly tenantId: TenantId;
  readonly attributionId: P10SalesAttributionId;
  readonly attributionVersionId: P10SalesAttributionVersionId;
  readonly externalFactKey: string;
  readonly sourceDomain: 'P6' | 'P9';
  readonly factKind: 'SALES_ORDER' | 'SALE' | 'INVOICE' | 'VAN_SALE';
  readonly decisionStatus: P10AttributionDecisionStatus;
  readonly outcome: P10SalesAttributionOutcome;
  readonly revenueCounted: boolean;
  readonly legitimateMultipleServicing: boolean;
  /** Exact integer paisa serialized as decimal string (no floats). Null when unavailable. */
  readonly amountPaisa: string | null;
  readonly occurredAtUtc: P10IsoUtcTimestamp;
  readonly territoryId: P10TerritoryId | null;
  readonly beatId: P10BeatId | null;
  readonly isStaleReference: boolean;
  readonly sourceContractVersion: typeof P10_SALES_ATTRIBUTION_CONTRACT_VERSION;
}

export interface P10AnalyticsSnapshotEvaluationInput {
  readonly snapshotId: P10AnalyticsSnapshotId;
  readonly snapshotVersionId: P10AnalyticsSnapshotVersionId;
  readonly supersedesSnapshotVersionId: P10AnalyticsSnapshotVersionId | null;
  readonly revisionNumber: number;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly window: P10AnalyticsWindow;
  readonly scope: P10AnalyticsScope;
  readonly calculatedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly kpiDefinitions: readonly P10KpiDefinitionRecord[];
  /** Null explicitly indicates source data was NOT supplied (never coerced to zero). */
  readonly visits: readonly P10AnalyticsVisitFact[] | null;
  readonly coverageCustomers: readonly P10AnalyticsCoverageCustomerFact[] | null;
  readonly workforceFacts: readonly P10AnalyticsWorkforceFact[] | null;
  readonly routeComparisons: readonly P10AnalyticsRouteComparisonFact[] | null;
  readonly attributions: readonly P10AnalyticsAttributionFact[] | null;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

// ---------------------------------------------------------------------------
// Metric Result & Reproducible Snapshot Output
// ---------------------------------------------------------------------------

export interface P10KpiMetricResult {
  readonly kpiKey: P10KpiKey;
  readonly definitionId: P10KpiDefinitionId;
  readonly definitionVersionId: P10KpiDefinitionVersionId;
  readonly formulaVersion: string;
  readonly metricNature: P10KpiMetricNature;
  readonly unit: P10KpiUnit;
  readonly roundingMode: RoundingMode;
  readonly aggregationPolicy: P10KpiAggregationPolicy;
  readonly valueState: P10AnalyticsMetricValueState;
  /** Safe integer or signed integer value for COUNT/BPS/METERS/SECONDS; null for PAISA or unavailable. */
  readonly numericValue: number | null;
  /** Exact decimal integer string for PAISA (or exact numerator/denominator representation). */
  readonly bigintStringValue: string | null;
  readonly numerator: string | null;
  readonly denominator: string | null;
  readonly sourceCompleteness: P10AnalyticsSourceCompleteness;
  readonly isStale: boolean;
  readonly duplicateCountExcluded: number;
  readonly dataGapReasons: readonly string[];
  readonly conflictRefs: readonly string[];
  readonly advisoryOnly: true;
  readonly mutatesSourceRecords: false;
}

export interface P10AnalyticsSnapshotRecord {
  readonly contractVersion: typeof P10_TERRITORY_ANALYTICS_CONTRACT_VERSION;
  readonly snapshotId: P10AnalyticsSnapshotId;
  readonly snapshotVersionId: P10AnalyticsSnapshotVersionId;
  readonly supersedesSnapshotVersionId: P10AnalyticsSnapshotVersionId | null;
  readonly revisionNumber: number;
  readonly lifecycleStatus: P10AnalyticsSnapshotLifecycleStatus;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly window: P10AnalyticsWindow;
  readonly scope: P10AnalyticsScope;
  readonly metrics: readonly P10KpiMetricResult[];
  readonly sourceRefs: readonly P10AnalyticsSourceRef[];
  readonly staleSourceDetected: boolean;
  readonly incompleteSourceDetected: boolean;
  readonly snapshotFingerprint: P10AnalyticsFingerprint;
  /** Explicit honesty flag: FNV-1a fingerprint is deterministic, NOT cryptographic. */
  readonly isCryptographicIntegrity: false;
  readonly calculatedAtUtc: P10IsoUtcTimestamp;
  readonly correctionReason: string | null;
  readonly correctionSourceRef: string | null;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
  readonly advisoryOnly: true;
  readonly mutatesSourceRecords: false;
  readonly triggersOperationalOrFinancialActions: false;
  readonly preservesSnapshotHistory: true;
}

// ---------------------------------------------------------------------------
// Aggregation Contracts (Prevents Ratio Averaging & Cross-Version Mixing)
// ---------------------------------------------------------------------------

export interface P10KpiAggregationInput {
  readonly tenantId: TenantId;
  readonly kpiKey: P10KpiKey;
  readonly requestedMode: 'SUM_COUNTS' | 'RECOMPUTE_RATIO_FROM_TOTALS' | 'AVERAGE_RATIOS';
  readonly expectedWindow: P10AnalyticsWindow;
  readonly expectedDefinitionVersionId: P10KpiDefinitionVersionId;
  readonly entries: readonly {
    readonly tenantId: TenantId;
    readonly window: P10AnalyticsWindow;
    readonly metric: P10KpiMetricResult;
  }[];
}

export interface P10KpiAggregationResult {
  readonly kpiKey: P10KpiKey;
  readonly definitionVersionId: P10KpiDefinitionVersionId;
  readonly unit: P10KpiUnit;
  readonly aggregationPolicy: P10KpiAggregationPolicy;
  readonly valueState: P10AnalyticsMetricValueState;
  readonly numericValue: number | null;
  readonly bigintStringValue: string | null;
  readonly numerator: string | null;
  readonly denominator: string | null;
  readonly isStale: boolean;
  readonly sourceCompleteness: P10AnalyticsSourceCompleteness;
  readonly includedCount: number;
  readonly unavailableCount: number;
  readonly dataGapReasons: readonly string[];
}

// ---------------------------------------------------------------------------
// Error Codes & Result Envelope
// ---------------------------------------------------------------------------

export enum P10TerritoryAnalyticsErrorCode {
  MalformedInput = 'P10TA_MALFORMED_INPUT',
  HostileInput = 'P10TA_HOSTILE_INPUT',
  FoundationValidationFailed = 'P10TA_FOUNDATION_VALIDATION_FAILED',
  TenantMismatch = 'P10TA_TENANT_MISMATCH',
  AiActorForbidden = 'P10TA_AI_ACTOR_FORBIDDEN',
  InvalidContractVersion = 'P10TA_INVALID_CONTRACT_VERSION',
  InvalidIdentifier = 'P10TA_INVALID_IDENTIFIER',
  InvalidTimeWindow = 'P10TA_INVALID_TIME_WINDOW',
  InvalidTimezone = 'P10TA_INVALID_TIMEZONE',
  InvalidScope = 'P10TA_INVALID_SCOPE',
  InvalidKpiDefinition = 'P10TA_INVALID_KPI_DEFINITION',
  DuplicateKpiDefinition = 'P10TA_DUPLICATE_KPI_DEFINITION',
  MissingKpiDefinition = 'P10TA_MISSING_KPI_DEFINITION',
  DefinitionVersionMismatch = 'P10TA_DEFINITION_VERSION_MISMATCH',
  InvalidLifecycleTransition = 'P10TA_INVALID_LIFECYCLE_TRANSITION',
  MissingCorrectionMetadata = 'P10TA_MISSING_CORRECTION_METADATA',
  HistoricalMutationForbidden = 'P10TA_HISTORICAL_MUTATION_FORBIDDEN',
  MetricSemanticViolation = 'P10TA_METRIC_SEMANTIC_VIOLATION',
  InvalidMonetaryAmount = 'P10TA_INVALID_MONETARY_AMOUNT',
  InvalidAggregation = 'P10TA_INVALID_AGGREGATION',
  FingerprintMismatch = 'P10TA_FINGERPRINT_MISMATCH',
  NonClaimBreach = 'P10TA_NON_CLAIM_BREACH',
  LimitExceeded = 'P10TA_LIMIT_EXCEEDED',
}

export interface P10TerritoryAnalyticsError {
  readonly code: P10TerritoryAnalyticsErrorCode;
  readonly field: string;
  readonly message: string;
}

export type P10TerritoryAnalyticsResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly P10TerritoryAnalyticsError[] };
