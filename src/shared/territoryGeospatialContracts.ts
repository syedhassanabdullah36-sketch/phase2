/**
 * P10.03 — Geospatial Boundaries & Topology Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01 (`fieldSalesFoundationContracts.ts`) and P10.02
 * (`territoryHierarchyContracts.ts`).
 *
 * STRICT BOUNDARIES:
 * - Zero PostGIS, database schemas, migrations, HTTP APIs, mobile code,
 *   map-provider integrations, customer geography (P10.04), or territory
 *   assignments (P10.05+).
 * - Does NOT claim production-grade geodetic/spherical GIS accuracy.
 * - Does NOT silently repair invalid geometry.
 * - Does NOT assume all territory overlaps are forbidden or that every
 *   parent must have complete child coverage.
 * - Zero edits to P10.01, P10.02, P5/P6/P7/P8/P9/P11, or `src/shared/index.ts`.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BiTemporalMetadata,
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import type { ActorId, TenantId } from './security.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';

export const P10_GEO_CONTRACT_VERSION = 'p10.03.v1' as const;
export const P10_SUPPORTED_WGS84_CRS = 'EPSG:4326' as const;

/**
 * Explicit planar numerical tolerance in decimal degrees (~0.1 mm at equator).
 * Values within ±epsilon of collinearity/touch/zero-area are classified as
 * `'uncertain'` rather than falsely asserted valid or invalid.
 */
export const P10_GEO_EPSILON = 1e-9 as const;
export const P10_GEO_MIN_AREA_EPSILON = 1e-12 as const;

/** Explicit safety limits preventing DoS / runaway O(n^2) segment checks. */
export const P10_GEO_MAX_VERTICES_PER_RING = 2_000 as const;
export const P10_GEO_MAX_RINGS_PER_POLYGON = 32 as const;
export const P10_GEO_MAX_POLYGONS_PER_MULTIPOLYGON = 64 as const;
export const P10_GEO_MAX_TOTAL_COORDINATES = 10_000 as const;
export const P10_GEO_MAX_PAIRWISE_SEGMENTS = 250_000 as const;

// ---------------------------------------------------------------------------
// Branded P10.03 Identifiers
// ---------------------------------------------------------------------------

declare const p10BoundaryIdBrand: unique symbol;
declare const p10BoundaryVersionIdBrand: unique symbol;

export type P10BoundaryId = string & { readonly [p10BoundaryIdBrand]: true };
export type P10BoundaryVersionId = string & { readonly [p10BoundaryVersionIdBrand]: true };

export const P10_BOUNDARY_ID_PREFIX = 'tbnd_' as const;
export const P10_BOUNDARY_VERSION_ID_PREFIX = 'tbv_' as const;

export const asP10BoundaryId = (v: string): P10BoundaryId => v as P10BoundaryId;
export const asP10BoundaryVersionId = (v: string): P10BoundaryVersionId =>
  v as P10BoundaryVersionId;

// ---------------------------------------------------------------------------
// Strict P10.03 Non-Claims
// ---------------------------------------------------------------------------

export interface P10GeoNonClaims {
  readonly contractVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly usesPostGis: false;
  readonly isProductionGisCertified: false;
  readonly silentlyRepairsGeometry: false;
  readonly assumesAllOverlapsForbidden: false;
  readonly assumesCompleteParentChildCoverage: false;
  readonly includesCustomerGeography: false;
  readonly includesTerritoryAssignments: false;
  readonly rewritesHistoricalVisitEvidence: false;
  readonly startsP1004OrLater: false;
}

export const P10_GEO_NON_CLAIMS: P10GeoNonClaims = Object.freeze({
  contractVersion: P10_GEO_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  usesPostGis: false as const,
  isProductionGisCertified: false as const,
  silentlyRepairsGeometry: false as const,
  assumesAllOverlapsForbidden: false as const,
  assumesCompleteParentChildCoverage: false as const,
  includesCustomerGeography: false as const,
  includesTerritoryAssignments: false as const,
  rewritesHistoricalVisitEvidence: false as const,
  startsP1004OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Geometry & Provenance Types
// ---------------------------------------------------------------------------

/** `[longitude, latitude]` tuple. */
export type P10LonLatCoordinate = readonly [number, number];
export type P10LinearRing = readonly P10LonLatCoordinate[];

export interface P10PolygonGeometry {
  readonly type: 'Polygon';
  readonly coordinates: readonly P10LinearRing[];
}

export interface P10MultiPolygonGeometry {
  readonly type: 'MultiPolygon';
  readonly coordinates: readonly (readonly P10LinearRing[])[];
}

export type P10TerritoryGeometry = P10PolygonGeometry | P10MultiPolygonGeometry;

export type P10BoundaryLifecycleStatus =
  | 'DRAFT'
  | 'PUBLISHED'
  | 'SUPERSEDED'
  | 'ARCHIVED';

export const P10_BOUNDARY_LIFECYCLE_STATUSES: readonly P10BoundaryLifecycleStatus[] =
  Object.freeze(['DRAFT', 'PUBLISHED', 'SUPERSEDED', 'ARCHIVED'] as const);

export const P10_BOUNDARY_TERMINAL_STATUSES: ReadonlySet<P10BoundaryLifecycleStatus> =
  new Set<P10BoundaryLifecycleStatus>(['SUPERSEDED', 'ARCHIVED']);

export const P10_BOUNDARY_LIFECYCLE_TRANSITIONS: Readonly<
  Record<P10BoundaryLifecycleStatus, readonly P10BoundaryLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['PUBLISHED', 'ARCHIVED'] as const),
  PUBLISHED: Object.freeze(['SUPERSEDED', 'ARCHIVED'] as const),
  SUPERSEDED: Object.freeze([] as const),
  ARCHIVED: Object.freeze([] as const),
});

export type P10BoundaryValidationStatus = 'valid' | 'invalid' | 'uncertain';

export type P10BoundarySourceKind =
  | 'manual_survey'
  | 'official_registry'
  | 'imported_geojson'
  | 'derived_composite'
  | 'external_partner';

export interface P10BoundaryProvenance {
  readonly sourceKind: P10BoundarySourceKind;
  readonly sourceRef: string;
  readonly capturedAtUtc: P10IsoUtcTimestamp;
  readonly capturedByActorId: ActorId;
  readonly accuracyNote: string | null;
}

export interface P10TerritoryBoundaryRecord {
  readonly contractVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly boundaryId: P10BoundaryId;
  readonly boundaryVersionId: P10BoundaryVersionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly territoryId: P10TerritoryId;
  readonly crs: string;
  readonly geometry: P10TerritoryGeometry;
  readonly lifecycleStatus: P10BoundaryLifecycleStatus;
  readonly validationStatus: P10BoundaryValidationStatus;
  readonly provenance: P10BoundaryProvenance;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly preservesHistoricalVisitEvidence: true;
}

// ---------------------------------------------------------------------------
// Overlap Policy & Topology Types
// ---------------------------------------------------------------------------

export type P10OverlapKind =
  | 'overlay'
  | 'shared_account'
  | 'transition_window'
  | 'explicit_policy';

export interface P10OverlapPolicy {
  readonly allowOverlap: boolean;
  readonly permittedOverlapKinds: readonly P10OverlapKind[];
  readonly appliedOverlapKind: P10OverlapKind | null;
  readonly policyReason: string | null;
}

export type P10TopologyRelation =
  | 'disjoint'
  | 'shared_boundary'
  | 'proper_overlap'
  | 'contained'
  | 'contains'
  | 'equal'
  | 'uncertain';

export interface P10TopologyEvaluationResult {
  readonly relation: P10TopologyRelation;
  readonly validationStatus: P10BoundaryValidationStatus;
  readonly overlapPermitted: boolean;
  readonly notes: readonly string[];
}

export type P10CoverageEstimateStatus =
  | 'complete_area_sum_estimate'
  | 'incomplete_area_sum_estimate'
  | 'unknown_requires_gis_engine';

export interface P10ParentChildGeographyResult {
  readonly parentBoundaryId: P10BoundaryId;
  readonly childrenChecked: number;
  readonly inconsistentChildIds: readonly P10BoundaryId[];
  readonly uncertainChildIds: readonly P10BoundaryId[];
  readonly coverageEstimate: P10CoverageEstimateStatus;
  readonly requiresCompleteCoverage: boolean;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10GeoErrorCode {
  HostileInput = 'P10G_HOSTILE_INPUT',
  MalformedInput = 'P10G_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10G_UNSUPPORTED_CONTRACT_VERSION',
  InvalidBoundaryId = 'P10G_INVALID_BOUNDARY_ID',
  CrossTenantReference = 'P10G_CROSS_TENANT_REFERENCE',
  InvalidCrs = 'P10G_INVALID_CRS',
  UnsupportedCrsTopology = 'P10G_UNSUPPORTED_CRS_TOPOLOGY',
  EmptyGeometry = 'P10G_EMPTY_GEOMETRY',
  InvalidCoordinate = 'P10G_INVALID_COORDINATE',
  CoordinateOutOfRange = 'P10G_COORDINATE_OUT_OF_RANGE',
  RingTooFewVertices = 'P10G_RING_TOO_FEW_VERTICES',
  OpenRing = 'P10G_OPEN_RING',
  DuplicateCoordinate = 'P10G_DUPLICATE_COORDINATE',
  DegenerateGeometry = 'P10G_DEGENERATE_GEOMETRY',
  SelfIntersection = 'P10G_SELF_INTERSECTION',
  InvalidHole = 'P10G_INVALID_HOLE',
  MalformedMultiPolygon = 'P10G_MALFORMED_MULTIPOLYGON',
  CoordinateLimitExceeded = 'P10G_COORDINATE_LIMIT_EXCEEDED',
  AntimeridianUncertain = 'P10G_ANTIMERIDIAN_UNCERTAIN',
  NumericalUncertainty = 'P10G_NUMERICAL_UNCERTAINTY',
  ForbiddenOverlap = 'P10G_FORBIDDEN_OVERLAP',
  ParentChildBoundaryInconsistency = 'P10G_PARENT_CHILD_INCONSISTENCY',
  PublishedReplacementForbidden = 'P10G_PUBLISHED_REPLACEMENT_FORBIDDEN',
  InvalidLifecycleTransition = 'P10G_INVALID_LIFECYCLE_TRANSITION',
  HistoricalEvidenceTampered = 'P10G_HISTORICAL_EVIDENCE_TAMPERED',
  InvalidProvenance = 'P10G_INVALID_PROVENANCE',
  VersionConflict = 'P10G_VERSION_CONFLICT',
  FoundationValidationFailed = 'P10G_FOUNDATION_VALIDATION_FAILED',
}

export interface P10GeoError {
  readonly code: P10GeoErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10GeoResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly status: 'invalid' | 'uncertain'; readonly errors: readonly P10GeoError[] };
