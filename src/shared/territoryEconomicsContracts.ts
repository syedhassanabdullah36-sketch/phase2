/**
 * P10.21 — Territory Economics & Market Opportunity Contracts (`p10.21.v1`).
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.20 for territory market potential, addressable vs serviced
 * markets, servicing cost & cost-to-serve indicators, revenue/profit/
 * contribution separation, deterministic confidence-aware opportunity scoring,
 * and reproducible economic snapshots.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   UI views, live market-data feeds, financial posting, or background jobs.
 * - Advisory only: scores and projections NEVER reassign territories, beats,
 *   customers, or employees and NEVER mutate source domain records.
 * - P11 remains unresolved read-only; no canonical EmployeeId is invented.
 * - Deterministic fingerprints use non-cryptographic `fnv1aHex64` convention
 *   and do NOT claim cryptographic integrity or tamper-proof evidence.
 * - Zero edits to P10.01–P10.20, P5–P9, P11, or `src/shared/index.ts`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import { P10_BEAT_MEMBERSHIP_CONTRACT_VERSION } from './beatCustomerMembershipContracts.ts';
import { P10_BEAT_CONTRACT_VERSION } from './beatDefinitionContracts.ts';
import { P10_RECURRENCE_CONTRACT_VERSION } from './beatRecurrenceContracts.ts';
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
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TraceContext,
  type P10ValidTimeRange,
} from './fieldSalesFoundationContracts.ts';
import { P10_FIELD_VISIT_CONTRACT_VERSION } from './fieldVisitContracts.ts';
import { P10_GPS_EVIDENCE_CONTRACT_VERSION } from './gpsEvidenceContracts.ts';
import { RoundingMode } from './money.ts';
import { P10_OFFLINE_SYNC_CONTRACT_VERSION } from './offlineSyncContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import { P10_CROSS_DOMAIN_CONTRACT_VERSION } from './p10CrossDomainIntegrationContracts.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import { P10_PUBLISHED_PLAN_CONTRACT_VERSION } from './publishedBeatPlanContracts.ts';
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
import {
  P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
  type P10AnalyticsMetricValueState,
  type P10AnalyticsScope,
  type P10AnalyticsSnapshotId,
  type P10AnalyticsSnapshotVersionId,
  type P10AnalyticsSourceCompleteness,
  type P10AnalyticsSourceRef,
  type P10AnalyticsWindow,
  type P10KpiDefinitionVersionId,
} from './territoryAnalyticsContracts.ts';
import { P10_ASSIGNMENT_CONTRACT_VERSION } from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

export const P10_TERRITORY_ECONOMICS_CONTRACT_VERSION = 'p10.21.v1' as const;
export const P10_ECONOMICS_BPS_SCALE = 10_000n as const;
export const P10_ECONOMICS_AREA_SCALE = 1_000n as const;
export const P10_ECONOMICS_MAX_TEXT_LENGTH = 500 as const;
export const P10_ECONOMICS_MAX_ASSUMPTIONS = 100 as const;
export const P10_ECONOMICS_MAX_SALES_FACTS = 500 as const;
export const P10_ECONOMICS_MAX_SOURCE_REFS = 1_000 as const;
export const P10_ECONOMICS_MAX_DATA_GAPS = 200 as const;
export const P10_ECONOMICS_MAX_AGGREGATION_ENTRIES = 200 as const;
export const P10_ECONOMICS_MAX_PRIORITIZATION_ITEMS = 500 as const;

// ---------------------------------------------------------------------------
// Branded P10.21 Identifiers
// ---------------------------------------------------------------------------

declare const p10EconomicsModelIdBrand: unique symbol;
declare const p10EconomicsModelVersionIdBrand: unique symbol;
declare const p10EconomicsSnapshotIdBrand: unique symbol;
declare const p10EconomicsSnapshotVersionIdBrand: unique symbol;
declare const p10OpportunityModelIdBrand: unique symbol;
declare const p10OpportunityModelVersionIdBrand: unique symbol;
declare const p10EconomicsFingerprintBrand: unique symbol;

export type P10EconomicsModelId = string & { readonly [p10EconomicsModelIdBrand]: true };
export type P10EconomicsModelVersionId = string & {
  readonly [p10EconomicsModelVersionIdBrand]: true;
};
export type P10EconomicsSnapshotId = string & {
  readonly [p10EconomicsSnapshotIdBrand]: true;
};
export type P10EconomicsSnapshotVersionId = string & {
  readonly [p10EconomicsSnapshotVersionIdBrand]: true;
};
export type P10OpportunityModelId = string & {
  readonly [p10OpportunityModelIdBrand]: true;
};
export type P10OpportunityModelVersionId = string & {
  readonly [p10OpportunityModelVersionIdBrand]: true;
};
export type P10EconomicsFingerprint = string & {
  readonly [p10EconomicsFingerprintBrand]: true;
};

export const P10_ECONOMICS_MODEL_ID_PREFIX = 'emod_' as const;
export const P10_ECONOMICS_MODEL_VERSION_ID_PREFIX = 'emov_' as const;
export const P10_ECONOMICS_SNAPSHOT_ID_PREFIX = 'esnp_' as const;
export const P10_ECONOMICS_SNAPSHOT_VERSION_ID_PREFIX = 'esnv_' as const;
export const P10_OPPORTUNITY_MODEL_ID_PREFIX = 'omod_' as const;
export const P10_OPPORTUNITY_MODEL_VERSION_ID_PREFIX = 'omov_' as const;
export const P10_ECONOMICS_FINGERPRINT_PREFIX = 'efp_' as const;

export const asP10EconomicsModelId = (v: string): P10EconomicsModelId =>
  v as P10EconomicsModelId;
export const asP10EconomicsModelVersionId = (v: string): P10EconomicsModelVersionId =>
  v as P10EconomicsModelVersionId;
export const asP10EconomicsSnapshotId = (v: string): P10EconomicsSnapshotId =>
  v as P10EconomicsSnapshotId;
export const asP10EconomicsSnapshotVersionId = (
  v: string,
): P10EconomicsSnapshotVersionId => v as P10EconomicsSnapshotVersionId;
export const asP10OpportunityModelId = (v: string): P10OpportunityModelId =>
  v as P10OpportunityModelId;
export const asP10OpportunityModelVersionId = (
  v: string,
): P10OpportunityModelVersionId => v as P10OpportunityModelVersionId;
export const asP10EconomicsFingerprint = (v: string): P10EconomicsFingerprint =>
  v as P10EconomicsFingerprint;

// ---------------------------------------------------------------------------
// Strict P10.21 Non-Claims
// ---------------------------------------------------------------------------

export interface P10TerritoryEconomicsNonClaims {
  readonly contractVersion: typeof P10_TERRITORY_ECONOMICS_CONTRACT_VERSION;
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
  readonly territoryAnalyticsVersion: typeof P10_TERRITORY_ANALYTICS_CONTRACT_VERSION;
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
  readonly hasLiveMarketData: false;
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
  readonly inventsMarketSizeOrFinancialFacts: false;
  readonly computesProfitWithoutVerifiedInputs: false;
  readonly convertsMissingDataToZero: false;
  readonly combinesIncompatibleCurrenciesOrPeriods: false;
  readonly performsFinancialPosting: false;
  readonly reassignsTerritoriesOrBeatsAutomatically: false;
  readonly mutatesSourceDomainRecords: false;
  readonly startsP1022OrLater: false;
}

export const P10_TERRITORY_ECONOMICS_NON_CLAIMS: P10TerritoryEconomicsNonClaims =
  Object.freeze({
    contractVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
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
    territoryAnalyticsVersion: P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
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
    hasLiveMarketData: false as const,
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
    inventsMarketSizeOrFinancialFacts: false as const,
    computesProfitWithoutVerifiedInputs: false as const,
    convertsMissingDataToZero: false as const,
    combinesIncompatibleCurrenciesOrPeriods: false as const,
    performsFinancialPosting: false as const,
    reassignsTerritoriesOrBeatsAutomatically: false as const,
    mutatesSourceDomainRecords: false as const,
    startsP1022OrLater: false as const,
  });

// ---------------------------------------------------------------------------
// Closed-Set Economic & Opportunity Classifications
// ---------------------------------------------------------------------------

export type P10EconomicValueNature =
  | 'ESTIMATED'
  | 'ACTUAL_AUTHORITATIVE'
  | 'DERIVED_GAP'
  | 'DERIVED_VARIANCE';

export type P10FinancialLineKind =
  | 'REVENUE'
  | 'GROSS_PROFIT'
  | 'CONTRIBUTION_MARGIN'
  | 'SERVICING_COST'
  | 'MARKET_POTENTIAL'
  | 'ESTIMATED_DEMAND';

export type P10ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW' | 'INSUFFICIENT';

export type P10AreaUnit = 'SQ_KM' | 'HECTARES';

export type P10EconomicMetricUnit =
  | 'MINOR_CURRENCY'
  | 'BPS'
  | 'COUNT'
  | 'CUSTOMERS_PER_SQ_KM_SCALED_1000';

export type P10EconomicsMetricKey =
  | 'TOTAL_MARKET_POTENTIAL_MINOR'
  | 'SERVICED_MARKET_MINOR'
  | 'UNSERVED_MARKET_GAP_MINOR'
  | 'MARKET_PENETRATION_BPS'
  | 'ESTIMATED_DEMAND_VALUE_MINOR'
  | 'TERRITORY_REVENUE_POTENTIAL_MINOR'
  | 'ACTUAL_AUTHORITATIVE_SALES_MINOR'
  | 'ACTUAL_VS_POTENTIAL_VARIANCE_MINOR'
  | 'ESTIMATED_SERVICING_COST_MINOR'
  | 'VERIFIED_ACTUAL_TOTAL_COST_MINOR'
  | 'VERIFIED_VARIABLE_COST_MINOR'
  | 'GROSS_PROFIT_MINOR'
  | 'CONTRIBUTION_MARGIN_MINOR'
  | 'COST_TO_SERVE_PER_VISIT_MINOR'
  | 'COST_TO_SERVE_PER_CUSTOMER_MINOR'
  | 'REVENUE_PER_VISIT_MINOR'
  | 'CUSTOMER_DENSITY_PER_SQ_KM_SCALED_1000'
  | 'UNDER_SERVED_CUSTOMER_GAP_COUNT'
  | 'UNDER_SERVED_RATE_BPS';

export const P10_ECONOMICS_METRIC_KEYS: readonly P10EconomicsMetricKey[] = Object.freeze([
  'TOTAL_MARKET_POTENTIAL_MINOR',
  'SERVICED_MARKET_MINOR',
  'UNSERVED_MARKET_GAP_MINOR',
  'MARKET_PENETRATION_BPS',
  'ESTIMATED_DEMAND_VALUE_MINOR',
  'TERRITORY_REVENUE_POTENTIAL_MINOR',
  'ACTUAL_AUTHORITATIVE_SALES_MINOR',
  'ACTUAL_VS_POTENTIAL_VARIANCE_MINOR',
  'ESTIMATED_SERVICING_COST_MINOR',
  'VERIFIED_ACTUAL_TOTAL_COST_MINOR',
  'VERIFIED_VARIABLE_COST_MINOR',
  'GROSS_PROFIT_MINOR',
  'CONTRIBUTION_MARGIN_MINOR',
  'COST_TO_SERVE_PER_VISIT_MINOR',
  'COST_TO_SERVE_PER_CUSTOMER_MINOR',
  'REVENUE_PER_VISIT_MINOR',
  'CUSTOMER_DENSITY_PER_SQ_KM_SCALED_1000',
  'UNDER_SERVED_CUSTOMER_GAP_COUNT',
  'UNDER_SERVED_RATE_BPS',
] as const);

export type P10OpportunityDimensionKey =
  | 'UNSERVED_MARKET_GAP'
  | 'ESTIMATED_DEMAND_POTENTIAL'
  | 'CUSTOMER_DENSITY'
  | 'COST_EFFICIENCY'
  | 'UNDER_SERVED_COVERAGE';

export const P10_OPPORTUNITY_DIMENSION_KEYS: readonly P10OpportunityDimensionKey[] =
  Object.freeze([
    'UNSERVED_MARKET_GAP',
    'ESTIMATED_DEMAND_POTENTIAL',
    'CUSTOMER_DENSITY',
    'COST_EFFICIENCY',
    'UNDER_SERVED_COVERAGE',
  ] as const);

export type P10EconomicsModelLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'DEPRECATED'
  | 'RETIRED';

export const P10_ECONOMICS_MODEL_TRANSITIONS: Readonly<
  Record<P10EconomicsModelLifecycleStatus, readonly P10EconomicsModelLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'RETIRED'] as const),
  ACTIVE: Object.freeze(['DEPRECATED', 'RETIRED'] as const),
  DEPRECATED: Object.freeze(['RETIRED'] as const),
  RETIRED: Object.freeze([] as const),
});

export type P10EconomicsSnapshotLifecycleStatus =
  | 'DRAFT'
  | 'COMPUTED'
  | 'PUBLISHED'
  | 'SUPERSEDED'
  | 'VOIDED';

export const P10_ECONOMICS_SNAPSHOT_TRANSITIONS: Readonly<
  Record<
    P10EconomicsSnapshotLifecycleStatus,
    readonly P10EconomicsSnapshotLifecycleStatus[]
  >
> = Object.freeze({
  DRAFT: Object.freeze(['COMPUTED', 'VOIDED'] as const),
  COMPUTED: Object.freeze(['PUBLISHED', 'SUPERSEDED', 'VOIDED'] as const),
  PUBLISHED: Object.freeze(['SUPERSEDED', 'VOIDED'] as const),
  SUPERSEDED: Object.freeze([] as const),
  VOIDED: Object.freeze([] as const),
});

// ---------------------------------------------------------------------------
// Economic Model & Assumptions (Immutable, Versioned)
// ---------------------------------------------------------------------------

export interface P10EconomicAssumptionEntry {
  readonly key: string;
  readonly value: string;
  readonly unit: string;
  readonly sourceRef: string;
  readonly isVerified: boolean;
}

export interface P10EconomicsModelRecord {
  readonly contractVersion: typeof P10_TERRITORY_ECONOMICS_CONTRACT_VERSION;
  readonly modelId: P10EconomicsModelId;
  readonly modelVersionId: P10EconomicsModelVersionId;
  readonly supersedesModelVersionId: P10EconomicsModelVersionId | null;
  readonly revisionNumber: number;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly formulaVersion: string;
  readonly currencyCode: string;
  readonly roundingMode: RoundingMode;
  readonly areaNormalizationUnit: 'SQ_KM';
  readonly effectiveWindow: P10ValidTimeRange;
  readonly assumptions: readonly P10EconomicAssumptionEntry[];
  readonly lifecycleStatus: P10EconomicsModelLifecycleStatus;
  readonly advisoryOnly: true;
  readonly mutatesSourceRecords: false;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

// ---------------------------------------------------------------------------
// Opportunity Scoring Model (Versioned, Explainable, Advisory Only)
// ---------------------------------------------------------------------------

export interface P10OpportunityDimensionWeight {
  readonly dimension: P10OpportunityDimensionKey;
  /** Integer weight in basis points (0..10000). Sum of all weights MUST equal 10000. */
  readonly weightBps: number;
  readonly rationale: string;
}

export interface P10OpportunityScoringModelRecord {
  readonly contractVersion: typeof P10_TERRITORY_ECONOMICS_CONTRACT_VERSION;
  readonly scoringModelId: P10OpportunityModelId;
  readonly scoringModelVersionId: P10OpportunityModelVersionId;
  readonly supersedesScoringModelVersionId: P10OpportunityModelVersionId | null;
  readonly revisionNumber: number;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly formulaVersion: string;
  readonly weights: readonly P10OpportunityDimensionWeight[];
  /** Minimum weighted coverage (bps) required to emit a composite score (else INSUFFICIENT). */
  readonly minCoverageBpsForScore: number;
  readonly lifecycleStatus: P10EconomicsModelLifecycleStatus;
  readonly effectiveWindow: P10ValidTimeRange;
  readonly advisoryOnly: true;
  readonly reassignsTerritoriesAutomatically: false;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

// ---------------------------------------------------------------------------
// Read-Only Evaluation Inputs (Never Invents Facts)
// ---------------------------------------------------------------------------

export interface P10EconomicsAnalyticsRef {
  readonly tenantId: TenantId;
  readonly analyticsSnapshotId: P10AnalyticsSnapshotId;
  readonly analyticsSnapshotVersionId: P10AnalyticsSnapshotVersionId;
  readonly kpiDefinitionVersionId: P10KpiDefinitionVersionId | null;
  readonly completedVisitsCount: number | null;
  readonly customerCoverageRateBps: number | null;
  readonly isStale: boolean;
  readonly sourceContractVersion: typeof P10_TERRITORY_ANALYTICS_CONTRACT_VERSION;
}

export interface P10EconomicsExternalSalesFact {
  readonly tenantId: TenantId;
  readonly attributionId: P10SalesAttributionId;
  readonly attributionVersionId: P10SalesAttributionVersionId;
  readonly externalFactKey: string;
  readonly sourceDomain: 'P6' | 'P9';
  readonly currencyCode: string;
  /** Exact non-negative integer minor units serialized as string (no floats). */
  readonly amountMinor: string;
  readonly decisionStatus: P10AttributionDecisionStatus;
  readonly outcome: P10SalesAttributionOutcome;
  readonly revenueCounted: boolean;
  readonly legitimateMultipleServicing: boolean;
  readonly isVerifiedActual: boolean;
  readonly isStaleReference: boolean;
  readonly occurredAtUtc: P10IsoUtcTimestamp;
  readonly sourceContractVersion: typeof P10_SALES_ATTRIBUTION_CONTRACT_VERSION;
}

export interface P10OpportunityDimensionRawScore {
  readonly dimension: P10OpportunityDimensionKey;
  /** Normalized integer score in bps (0..10000), or null when unavailable. */
  readonly normalizedScoreBps: number | null;
  readonly sourceRef: string | null;
  readonly isStale: boolean;
  readonly isEstimated: boolean;
}

export interface P10TerritoryEconomicsEvaluationInput {
  readonly snapshotId: P10EconomicsSnapshotId;
  readonly snapshotVersionId: P10EconomicsSnapshotVersionId;
  readonly supersedesSnapshotVersionId: P10EconomicsSnapshotVersionId | null;
  readonly revisionNumber: number;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly window: P10AnalyticsWindow;
  readonly scope: P10AnalyticsScope;
  readonly currencyCode: string;
  readonly model: P10EconomicsModelRecord;
  readonly scoringModel: P10OpportunityScoringModelRecord;
  readonly analyticsRef: P10EconomicsAnalyticsRef | null;
  /** Geographic area scaled by 1000 (e.g. 12500 = 12.500 SQ_KM or HECTARES). Null when unavailable. */
  readonly territoryAreaScaled1000: string | null;
  readonly territoryAreaUnit: P10AreaUnit | null;
  readonly addressableCustomersCount: number | null;
  readonly servicedCustomersCount: number | null;
  readonly totalMarketPotentialMinor: string | null;
  readonly servicedMarketMinor: string | null;
  readonly estimatedDemandValueMinor: string | null;
  readonly territoryRevenuePotentialMinor: string | null;
  readonly marketDataSourceRef: string | null;
  readonly marketDataIsStale: boolean;
  readonly marketDataIsVerified: boolean;
  readonly actualSalesFacts: readonly P10EconomicsExternalSalesFact[] | null;
  readonly estimatedServicingCostMinor: string | null;
  readonly verifiedActualTotalCostMinor: string | null;
  readonly verifiedVariableCostMinor: string | null;
  readonly costInputsAreVerified: boolean;
  readonly costSourceRef: string | null;
  readonly costIsStale: boolean;
  readonly dimensionRawScores: readonly P10OpportunityDimensionRawScore[] | null;
  readonly calculatedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

// ---------------------------------------------------------------------------
// Output Metrics, Opportunity Score & Reproducible Snapshot
// ---------------------------------------------------------------------------

export interface P10EconomicMetricResult {
  readonly metricKey: P10EconomicsMetricKey;
  readonly financialLineKind: P10FinancialLineKind | null;
  readonly valueNature: P10EconomicValueNature;
  readonly currencyCode: string | null;
  readonly unit: P10EconomicMetricUnit;
  readonly valueState: P10AnalyticsMetricValueState;
  readonly numericValue: number | null;
  readonly bigintStringValue: string | null;
  readonly numerator: string | null;
  readonly denominator: string | null;
  readonly sourceCompleteness: P10AnalyticsSourceCompleteness;
  readonly confidence: P10ConfidenceLevel;
  readonly isStale: boolean;
  readonly dataGapReasons: readonly string[];
  readonly conflictRefs: readonly string[];
  readonly advisoryOnly: true;
  readonly mutatesSourceRecords: false;
}

export interface P10OpportunityDimensionContribution {
  readonly dimension: P10OpportunityDimensionKey;
  readonly weightBps: number;
  readonly rawScoreBps: number | null;
  readonly weightedContributionBps: number | null;
  readonly isMissing: boolean;
  readonly isStale: boolean;
  readonly isEstimated: boolean;
  readonly sourceRef: string | null;
}

export interface P10OpportunityScoreResult {
  readonly scoringModelId: P10OpportunityModelId;
  readonly scoringModelVersionId: P10OpportunityModelVersionId;
  readonly formulaVersion: string;
  readonly valueState: P10AnalyticsMetricValueState;
  readonly totalScoreBps: number | null;
  readonly availableWeightCoverageBps: number;
  readonly confidence: P10ConfidenceLevel;
  readonly dimensions: readonly P10OpportunityDimensionContribution[];
  readonly tieBreakKey: string;
  readonly dataGapReasons: readonly string[];
  readonly advisoryOnly: true;
  readonly reassignsTerritoriesAutomatically: false;
}

export interface P10TerritoryEconomicsSnapshotRecord {
  readonly contractVersion: typeof P10_TERRITORY_ECONOMICS_CONTRACT_VERSION;
  readonly snapshotId: P10EconomicsSnapshotId;
  readonly snapshotVersionId: P10EconomicsSnapshotVersionId;
  readonly supersedesSnapshotVersionId: P10EconomicsSnapshotVersionId | null;
  readonly revisionNumber: number;
  readonly lifecycleStatus: P10EconomicsSnapshotLifecycleStatus;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly window: P10AnalyticsWindow;
  readonly scope: P10AnalyticsScope;
  readonly currencyCode: string;
  readonly modelId: P10EconomicsModelId;
  readonly modelVersionId: P10EconomicsModelVersionId;
  readonly metrics: readonly P10EconomicMetricResult[];
  readonly opportunityScore: P10OpportunityScoreResult;
  readonly overallConfidence: P10ConfidenceLevel;
  readonly sourceRefs: readonly P10AnalyticsSourceRef[];
  readonly staleSourceDetected: boolean;
  readonly incompleteSourceDetected: boolean;
  readonly snapshotFingerprint: P10EconomicsFingerprint;
  readonly isCryptographicIntegrity: false;
  readonly calculatedAtUtc: P10IsoUtcTimestamp;
  readonly correctionReason: string | null;
  readonly correctionSourceRef: string | null;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
  readonly advisoryOnly: true;
  readonly performsFinancialPosting: false;
  readonly mutatesSourceRecords: false;
  readonly triggersOperationalActions: false;
  readonly preservesSnapshotHistory: true;
}

// ---------------------------------------------------------------------------
// Prioritization & Aggregation Contracts
// ---------------------------------------------------------------------------

export interface P10OpportunityPriorityItem {
  readonly rank: number;
  readonly snapshotId: P10EconomicsSnapshotId;
  readonly snapshotVersionId: P10EconomicsSnapshotVersionId;
  readonly territoryId: P10TerritoryId | null;
  readonly totalScoreBps: number | null;
  readonly confidence: P10ConfidenceLevel;
  readonly unservedMarketGapMinor: string | null;
  readonly tieBreakKey: string;
  readonly advisoryOnly: true;
  readonly reassignsTerritoriesAutomatically: false;
}

export interface P10EconomicsAggregationInput {
  readonly tenantId: TenantId;
  readonly metricKey: P10EconomicsMetricKey;
  readonly expectedCurrencyCode: string | null;
  readonly expectedWindow: P10AnalyticsWindow;
  readonly expectedModelVersionId: P10EconomicsModelVersionId;
  readonly entries: readonly {
    readonly tenantId: TenantId;
    readonly currencyCode: string;
    readonly window: P10AnalyticsWindow;
    readonly modelVersionId: P10EconomicsModelVersionId;
    readonly metric: P10EconomicMetricResult;
  }[];
}

export interface P10EconomicsAggregationResult {
  readonly metricKey: P10EconomicsMetricKey;
  readonly currencyCode: string | null;
  readonly unit: P10EconomicMetricUnit;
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

export enum P10TerritoryEconomicsErrorCode {
  MalformedInput = 'P10TE_MALFORMED_INPUT',
  HostileInput = 'P10TE_HOSTILE_INPUT',
  FoundationValidationFailed = 'P10TE_FOUNDATION_VALIDATION_FAILED',
  TenantMismatch = 'P10TE_TENANT_MISMATCH',
  AiActorForbidden = 'P10TE_AI_ACTOR_FORBIDDEN',
  InvalidContractVersion = 'P10TE_INVALID_CONTRACT_VERSION',
  InvalidIdentifier = 'P10TE_INVALID_IDENTIFIER',
  InvalidCurrency = 'P10TE_INVALID_CURRENCY',
  IncompatibleCurrency = 'P10TE_INCOMPATIBLE_CURRENCY',
  IncompatiblePeriod = 'P10TE_INCOMPATIBLE_PERIOD',
  InvalidNumericValue = 'P10TE_INVALID_NUMERIC_VALUE',
  InvalidUnit = 'P10TE_INVALID_UNIT',
  InvalidModel = 'P10TE_INVALID_MODEL',
  InvalidScoringWeights = 'P10TE_INVALID_SCORING_WEIGHTS',
  VersionMismatch = 'P10TE_VERSION_MISMATCH',
  InvalidLifecycleTransition = 'P10TE_INVALID_LIFECYCLE_TRANSITION',
  MissingCorrectionMetadata = 'P10TE_MISSING_CORRECTION_METADATA',
  HistoricalMutationForbidden = 'P10TE_HISTORICAL_MUTATION_FORBIDDEN',
  SemanticViolation = 'P10TE_SEMANTIC_VIOLATION',
  InvalidAggregation = 'P10TE_INVALID_AGGREGATION',
  FingerprintMismatch = 'P10TE_FINGERPRINT_MISMATCH',
  NonClaimBreach = 'P10TE_NON_CLAIM_BREACH',
  LimitExceeded = 'P10TE_LIMIT_EXCEEDED',
}

export interface P10TerritoryEconomicsError {
  readonly code: P10TerritoryEconomicsErrorCode;
  readonly field: string;
  readonly message: string;
}

export type P10TerritoryEconomicsResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly P10TerritoryEconomicsError[] };
