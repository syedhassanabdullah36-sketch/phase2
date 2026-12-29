/**
 * P10.16 — Route Intelligence & Provider Abstraction Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.15 for provider-independent route intelligence, travel estimates,
 * route feasibility evaluation, caching/freshness metadata, and failure/fallback
 * semantics.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   mobile implementation, network calls, or real mapping-provider integrations.
 * - Zero automatic route optimization or published-stop resequencing.
 * - Does NOT invent travel estimates or imply live provider traffic data.
 * - Does NOT implement an actual cache or persistence layer.
 * - Does NOT modify field visit or GPS evidence lifecycles.
 * - Zero edits to P10.01–P10.15, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import { P10_BEAT_MEMBERSHIP_CONTRACT_VERSION } from './beatCustomerMembershipContracts.ts';
import { P10_BEAT_CONTRACT_VERSION } from './beatDefinitionContracts.ts';
import {
  P10_RECURRENCE_CONTRACT_VERSION,
  type P10ScheduleTimezoneContext,
} from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  type P10CustomerReference,
} from './customerGeographyContracts.ts';
import {
  P10_DAILY_PLAN_CONTRACT_VERSION,
  type P10DailyPlanVersionId,
} from './dailyBeatPlanContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BeatPlanId,
  type P10BeatStopId,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import { P10_FIELD_VISIT_CONTRACT_VERSION } from './fieldVisitContracts.ts';
import { P10_GPS_EVIDENCE_CONTRACT_VERSION } from './gpsEvidenceContracts.ts';
import { P10_OFFLINE_SYNC_CONTRACT_VERSION } from './offlineSyncContracts.ts';
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  type P10PublishedPlanId,
  type P10PublishedPlanVersionId,
} from './publishedBeatPlanContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import { P10_ASSIGNMENT_CONTRACT_VERSION } from './territoryAssignmentContracts.ts';
import {
  P10_GEO_CONTRACT_VERSION,
  P10_SUPPORTED_WGS84_CRS,
  type P10LonLatCoordinate,
} from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

export const P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION = 'p10.16.v1' as const;
export const P10_ROUTE_SUPPORTED_CRS = P10_SUPPORTED_WGS84_CRS;
export const P10_ROUTE_MAX_WAYPOINTS = 502 as const;
export const P10_ROUTE_MAX_GEOMETRY_POINTS = 5_000 as const;
export const P10_ROUTE_MAX_DISTANCE_METERS = 20_000_000 as const;
export const P10_ROUTE_MAX_DURATION_SECONDS = 604_800 as const; // 7 days
export const P10_ROUTE_MAX_CACHE_TTL_SECONDS = 604_800 as const; // 7 days
export const P10_ROUTE_MAX_TEXT_LENGTH = 500 as const;

// ---------------------------------------------------------------------------
// Branded P10.16 Identifiers
// ---------------------------------------------------------------------------

declare const p10RouteRequestIdBrand: unique symbol;
declare const p10RouteResultIdBrand: unique symbol;
declare const p10RouteCacheKeyBrand: unique symbol;
declare const p10RouteProviderIdBrand: unique symbol;
declare const p10RouteResponseRefIdBrand: unique symbol;
declare const p10RouteRequestFingerprintBrand: unique symbol;

export type P10RouteRequestId = string & { readonly [p10RouteRequestIdBrand]: true };
export type P10RouteResultId = string & { readonly [p10RouteResultIdBrand]: true };
export type P10RouteCacheKey = string & { readonly [p10RouteCacheKeyBrand]: true };
export type P10RouteProviderId = string & { readonly [p10RouteProviderIdBrand]: true };
export type P10RouteResponseRefId = string & { readonly [p10RouteResponseRefIdBrand]: true };
export type P10RouteRequestFingerprint = string & {
  readonly [p10RouteRequestFingerprintBrand]: true;
};

export const P10_ROUTE_REQUEST_ID_PREFIX = 'rreq_' as const;
export const P10_ROUTE_RESULT_ID_PREFIX = 'rres_' as const;
export const P10_ROUTE_CACHE_KEY_PREFIX = 'rck_' as const;
export const P10_ROUTE_PROVIDER_ID_PREFIX = 'rprv_' as const;
export const P10_ROUTE_RESPONSE_REF_ID_PREFIX = 'rrsp_' as const;
export const P10_ROUTE_REQUEST_FINGERPRINT_PREFIX = 'rfp_' as const;

export const asP10RouteRequestId = (v: string): P10RouteRequestId => v as P10RouteRequestId;
export const asP10RouteResultId = (v: string): P10RouteResultId => v as P10RouteResultId;
export const asP10RouteCacheKey = (v: string): P10RouteCacheKey => v as P10RouteCacheKey;
export const asP10RouteProviderId = (v: string): P10RouteProviderId => v as P10RouteProviderId;
export const asP10RouteResponseRefId = (v: string): P10RouteResponseRefId =>
  v as P10RouteResponseRefId;
export const asP10RouteRequestFingerprint = (v: string): P10RouteRequestFingerprint =>
  v as P10RouteRequestFingerprint;

// ---------------------------------------------------------------------------
// Strict P10.16 Non-Claims
// ---------------------------------------------------------------------------

export interface P10RouteIntelligenceNonClaims {
  readonly contractVersion: typeof P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION;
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
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly implementsRealProviderIntegration: false;
  readonly includesNetworkCalls: false;
  readonly includesMobileImplementation: false;
  readonly includesActualCacheOrPersistence: false;
  readonly inventsTravelEstimates: false;
  readonly impliesLiveProviderData: false;
  readonly includesRouteOptimization: false;
  readonly silentlyReordersPublishedStops: false;
  readonly modifiesFieldVisitOrGpsLifecycle: false;
  readonly introducesNewGovernanceSubsystem: false;
  readonly startsP1017OrLater: false;
}

export const P10_ROUTE_INTELLIGENCE_NON_CLAIMS: P10RouteIntelligenceNonClaims = Object.freeze({
  contractVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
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
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  implementsRealProviderIntegration: false as const,
  includesNetworkCalls: false as const,
  includesMobileImplementation: false as const,
  includesActualCacheOrPersistence: false as const,
  inventsTravelEstimates: false as const,
  impliesLiveProviderData: false as const,
  includesRouteOptimization: false as const,
  silentlyReordersPublishedStops: false as const,
  modifiesFieldVisitOrGpsLifecycle: false as const,
  introducesNewGovernanceSubsystem: false as const,
  startsP1017OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Units, Travel Modes, Traffic & Waypoint Provenance
// ---------------------------------------------------------------------------

export type P10RouteTravelMode =
  | 'DRIVING'
  | 'MOTORCYCLE'
  | 'BICYCLE'
  | 'WALKING'
  | 'VAN_DELIVERY';

export const P10_ROUTE_TRAVEL_MODES: readonly P10RouteTravelMode[] = Object.freeze([
  'DRIVING',
  'MOTORCYCLE',
  'BICYCLE',
  'WALKING',
  'VAN_DELIVERY',
] as const);

export type P10DistanceUnit = 'METERS' | 'KILOMETERS';

export const P10_DISTANCE_UNITS: readonly P10DistanceUnit[] = Object.freeze([
  'METERS',
  'KILOMETERS',
] as const);

export type P10DurationUnit = 'SECONDS' | 'MINUTES';

export const P10_DURATION_UNITS: readonly P10DurationUnit[] = Object.freeze([
  'SECONDS',
  'MINUTES',
] as const);

export interface P10DistanceQuantity {
  readonly value: number;
  readonly unit: P10DistanceUnit;
}

export interface P10DurationQuantity {
  readonly value: number;
  readonly unit: P10DurationUnit;
}

export type P10TrafficAssumption =
  | 'HISTORICAL_TYPICAL'
  | 'FREE_FLOW_BASELINE'
  | 'CALLER_STATIC_BUFFER'
  | 'UNKNOWN_UNSPECIFIED';

export const P10_TRAFFIC_ASSUMPTIONS: readonly P10TrafficAssumption[] = Object.freeze([
  'HISTORICAL_TYPICAL',
  'FREE_FLOW_BASELINE',
  'CALLER_STATIC_BUFFER',
  'UNKNOWN_UNSPECIFIED',
] as const);

export interface P10DepartureContext {
  readonly departureAtUtc: P10IsoUtcTimestamp;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly trafficAssumption: P10TrafficAssumption;
  readonly isLiveTrafficData: false;
}

export type P10RouteWaypointRole = 'ORIGIN' | 'STOP' | 'DESTINATION';

export const P10_ROUTE_WAYPOINT_ROLES: readonly P10RouteWaypointRole[] = Object.freeze([
  'ORIGIN',
  'STOP',
  'DESTINATION',
] as const);

export type P10RouteCoordinateSource =
  | 'CUSTOMER_VERIFIED_LOCATION'
  | 'CUSTOMER_UNVERIFIED_LOCATION'
  | 'DEPOT_REFERENCE'
  | 'MANUAL_CALLER_INPUT'
  | 'GPS_REFERENCE';

export const P10_ROUTE_COORDINATE_SOURCES: readonly P10RouteCoordinateSource[] = Object.freeze([
  'CUSTOMER_VERIFIED_LOCATION',
  'CUSTOMER_UNVERIFIED_LOCATION',
  'DEPOT_REFERENCE',
  'MANUAL_CALLER_INPUT',
  'GPS_REFERENCE',
] as const);

export interface P10RouteWaypoint {
  readonly role: P10RouteWaypointRole;
  readonly stopId: P10BeatStopId | null;
  readonly sequencePosition: number | null;
  readonly customerRef: P10CustomerReference | null;
  readonly crs: typeof P10_ROUTE_SUPPORTED_CRS;
  readonly longitude: number;
  readonly latitude: number;
  readonly coordinateSource: P10RouteCoordinateSource;
  readonly provenanceRef: string;
}

// ---------------------------------------------------------------------------
// Route Request, Provider Abstraction & Normalized Result
// ---------------------------------------------------------------------------

export interface P10RouteIntelligenceRequest {
  readonly contractVersion: typeof P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION;
  readonly requestId: P10RouteRequestId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly planId: P10BeatPlanId;
  readonly originalPlanVersionId: P10DailyPlanVersionId;
  readonly expectedStopOrder: readonly P10BeatStopId[];
  readonly waypoints: readonly P10RouteWaypoint[];
  readonly travelMode: P10RouteTravelMode;
  readonly departure: P10DepartureContext;
  readonly requestedDistanceUnit: P10DistanceUnit;
  readonly requestedDurationUnit: P10DurationUnit;
  readonly requestedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly trace: P10TraceContext;
  readonly requestFingerprint: P10RouteRequestFingerprint;
  readonly silentlyReordersPublishedStops: false;
}

export type P10RouteAdapterKind =
  | 'CONCEPTUAL_ADAPTER'
  | 'STATIC_FIXTURE_REF'
  | 'EXTERNAL_PROVIDER_REF';

export interface P10RouteProviderMetadata {
  readonly providerId: P10RouteProviderId;
  readonly providerName: string;
  readonly providerVersion: string;
  readonly adapterKind: P10RouteAdapterKind;
  readonly isLiveIntegration: false;
  readonly responseRefId: P10RouteResponseRefId;
}

export interface P10RouteGeometry {
  readonly type: 'LineString';
  readonly crs: typeof P10_ROUTE_SUPPORTED_CRS;
  readonly coordinates: readonly P10LonLatCoordinate[];
}

export interface P10RouteLeg {
  readonly legIndex: number;
  readonly fromWaypointIndex: number;
  readonly toWaypointIndex: number;
  readonly fromStopId: P10BeatStopId | null;
  readonly toStopId: P10BeatStopId | null;
  readonly distance: P10DistanceQuantity | null;
  readonly normalizedDistanceMeters: number | null;
  readonly estimatedTravelDuration: P10DurationQuantity | null;
  readonly normalizedEstimatedTravelSeconds: number | null;
  readonly durationKind: 'ESTIMATED_TRAVEL';
  readonly actualTravelDurationSeconds: number | null;
  readonly geometry: P10RouteGeometry | null;
  readonly providerNote: string | null;
}

export interface P10RouteIntelligenceResultRecord {
  readonly contractVersion: typeof P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION;
  readonly resultId: P10RouteResultId;
  readonly requestId: P10RouteRequestId;
  readonly requestFingerprint: P10RouteRequestFingerprint;
  readonly tenantId: TenantId;
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly travelMode: P10RouteTravelMode;
  readonly provider: P10RouteProviderMetadata;
  readonly calculatedAtUtc: P10IsoUtcTimestamp;
  readonly orderedStopIds: readonly P10BeatStopId[];
  readonly legs: readonly P10RouteLeg[];
  readonly totalDistanceMeters: number | null;
  readonly totalEstimatedTravelSeconds: number | null;
  readonly estimatedTravelDistinctFromActual: true;
  readonly serviceDurationExcludedFromTravel: true;
  readonly impliesLiveProviderData: false;
  readonly silentlyReordersPublishedStops: false;
  readonly claimsActualTravelTime: false;
  readonly trace: P10TraceContext;
}

// ---------------------------------------------------------------------------
// Provider Failure & Fallback Contracts
// ---------------------------------------------------------------------------

export type P10RouteFailureKind =
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_TIMEOUT'
  | 'UNSUPPORTED_REQUEST'
  | 'INVALID_PROVIDER_RESPONSE'
  | 'RATE_LIMITED'
  | 'DEGRADED_MISSING_ESTIMATE';

export const P10_ROUTE_FAILURE_KINDS: readonly P10RouteFailureKind[] = Object.freeze([
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_TIMEOUT',
  'UNSUPPORTED_REQUEST',
  'INVALID_PROVIDER_RESPONSE',
  'RATE_LIMITED',
  'DEGRADED_MISSING_ESTIMATE',
] as const);

export interface P10RouteProviderFailure {
  readonly tenantId: TenantId;
  readonly requestId: P10RouteRequestId;
  readonly failureKind: P10RouteFailureKind;
  readonly providerId: P10RouteProviderId;
  readonly providerVersion: string;
  readonly responseRefId: P10RouteResponseRefId | null;
  readonly occurredAtUtc: P10IsoUtcTimestamp;
  readonly reasonCode: string;
  readonly message: string;
  readonly isRetryable: boolean;
  readonly fallbackEligible: boolean;
  readonly beatExecutionCanContinue: true;
  readonly treatedAsZeroDuration: false;
  readonly trace: P10TraceContext;
}

export type P10RouteFallbackMode =
  | 'CONTINUE_WITHOUT_ROUTE_ESTIMATE'
  | 'TRY_ALTERNATE_PROVIDER_REF';

export interface P10RouteFallbackDecision {
  readonly requestId: P10RouteRequestId;
  readonly tenantId: TenantId;
  readonly failure: P10RouteProviderFailure;
  readonly fallbackMode: P10RouteFallbackMode;
  readonly beatExecutionBlocked: false;
  readonly zeroDurationAssumed: false;
  readonly inventedEstimateUsed: false;
}

// ---------------------------------------------------------------------------
// Caching & Freshness Metadata Contracts (No Cache Implementation)
// ---------------------------------------------------------------------------

export type P10RouteCacheFreshnessStatus = 'FRESH' | 'STALE' | 'EXPIRED' | 'INCOMPATIBLE';

export const P10_ROUTE_CACHE_FRESHNESS_STATUSES: readonly P10RouteCacheFreshnessStatus[] =
  Object.freeze(['FRESH', 'STALE', 'EXPIRED', 'INCOMPATIBLE'] as const);

export interface P10RouteCacheKeyInput {
  readonly tenantId: TenantId;
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly requestFingerprint: P10RouteRequestFingerprint;
  readonly travelMode: P10RouteTravelMode;
  readonly providerId: P10RouteProviderId;
  readonly providerVersion: string;
  readonly departureAtUtc: P10IsoUtcTimestamp;
}

export interface P10RouteCacheMetadata {
  readonly cacheKey: P10RouteCacheKey;
  readonly tenantId: TenantId;
  readonly requestFingerprint: P10RouteRequestFingerprint;
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly travelMode: P10RouteTravelMode;
  readonly providerId: P10RouteProviderId;
  readonly providerVersion: string;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly expiresAtUtc: P10IsoUtcTimestamp;
  readonly ttlSeconds: number;
  readonly isActualCacheImplementation: false;
}

export interface P10RouteCacheFreshnessEvaluation {
  readonly cacheKey: P10RouteCacheKey;
  readonly status: P10RouteCacheFreshnessStatus;
  readonly isUsableAsCurrent: boolean;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Route Feasibility Contracts
// ---------------------------------------------------------------------------

export interface P10StopTimeWindow {
  readonly stopId: P10BeatStopId;
  readonly earliestStartAtUtc: P10IsoUtcTimestamp;
  readonly latestEndAtUtc: P10IsoUtcTimestamp;
  readonly serviceDuration: P10DurationQuantity | null;
  readonly windowSourceRef: string;
}

export type P10RouteFeasibilityVerdict = 'FEASIBLE' | 'INFEASIBLE' | 'UNCERTAIN';

export const P10_ROUTE_FEASIBILITY_VERDICTS: readonly P10RouteFeasibilityVerdict[] = Object.freeze(
  ['FEASIBLE', 'INFEASIBLE', 'UNCERTAIN'] as const,
);

export type P10RouteFeasibilityReasonCode =
  | 'WITHIN_TIME_WINDOWS'
  | 'UNAVAILABLE_TRAVEL_ESTIMATE'
  | 'MISSING_STOP_TIME_WINDOW'
  | 'CONTRADICTORY_TIME_WINDOW'
  | 'ARRIVAL_AFTER_WINDOW_END'
  | 'SERVICE_EXCEEDS_WINDOW_END'
  | 'MISSING_SERVICE_DURATION'
  | 'STOP_ORDER_MISMATCH'
  | 'INVALID_PROVIDER_DATA';

export interface P10StopFeasibilityDetail {
  readonly stopId: P10BeatStopId;
  readonly sequencePosition: number | null;
  readonly verdict: P10RouteFeasibilityVerdict;
  readonly reasons: readonly P10RouteFeasibilityReasonCode[];
  readonly travelSecondsFromPrevious: number | null;
  readonly serviceDurationSeconds: number | null;
  readonly estimatedArrivalAtUtc: P10IsoUtcTimestamp | null;
  readonly estimatedServiceStartAtUtc: P10IsoUtcTimestamp | null;
  readonly estimatedDepartureAtUtc: P10IsoUtcTimestamp | null;
}

export interface P10RouteFeasibilityEvaluation {
  readonly requestId: P10RouteRequestId;
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly verdict: P10RouteFeasibilityVerdict;
  readonly reasons: readonly P10RouteFeasibilityReasonCode[];
  readonly stopDetails: readonly P10StopFeasibilityDetail[];
  readonly totalEstimatedTravelSeconds: number | null;
  readonly totalServiceDurationSeconds: number | null;
  readonly preservesPublishedStopOrder: true;
  readonly silentlyReordersPublishedStops: false;
  readonly inventsTravelEstimates: false;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10RouteIntelligenceErrorCode {
  HostileInput = 'P10RI_HOSTILE_INPUT',
  MalformedInput = 'P10RI_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10RI_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10RI_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10RI_CROSS_TENANT_REFERENCE',
  InvalidCoordinates = 'P10RI_INVALID_COORDINATES',
  UnsupportedCrs = 'P10RI_UNSUPPORTED_CRS',
  UnsupportedTravelMode = 'P10RI_UNSUPPORTED_TRAVEL_MODE',
  InvalidUnit = 'P10RI_INVALID_UNIT',
  NegativeOrInvalidDuration = 'P10RI_NEGATIVE_OR_INVALID_DURATION',
  NegativeOrInvalidDistance = 'P10RI_NEGATIVE_OR_INVALID_DISTANCE',
  PlanVersionMismatch = 'P10RI_PLAN_VERSION_MISMATCH',
  StopOrderMismatch = 'P10RI_STOP_ORDER_MISMATCH',
  SilentStopReorderForbidden = 'P10RI_SILENT_STOP_REORDER_FORBIDDEN',
  TimestampContradiction = 'P10RI_TIMESTAMP_CONTRADICTION',
  InvalidTimezoneContext = 'P10RI_INVALID_TIMEZONE_CONTEXT',
  RequestFingerprintMismatch = 'P10RI_REQUEST_FINGERPRINT_MISMATCH',
  InvalidProviderMetadata = 'P10RI_INVALID_PROVIDER_METADATA',
  InvalidProviderResponse = 'P10RI_INVALID_PROVIDER_RESPONSE',
  InvalidGeometry = 'P10RI_INVALID_GEOMETRY',
  UnavailableEstimateAsZeroForbidden = 'P10RI_UNAVAILABLE_ESTIMATE_AS_ZERO_FORBIDDEN',
  InvalidCacheMetadata = 'P10RI_INVALID_CACHE_METADATA',
  MissingProvenance = 'P10RI_MISSING_PROVENANCE',
  AuthorityBoundaryViolation = 'P10RI_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10RI_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10RI_FOUNDATION_VALIDATION_FAILED',
}

export interface P10RouteIntelligenceError {
  readonly code: P10RouteIntelligenceErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10RouteIntelligenceResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10RouteIntelligenceError[] };
