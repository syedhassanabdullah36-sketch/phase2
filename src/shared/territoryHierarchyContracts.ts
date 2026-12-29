/**
 * P10.02 — Territory Hierarchy & Lifecycle Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered directly on
 * P10.01 (`src/shared/fieldSalesFoundationContracts.ts`).
 *
 * STRICT BOUNDARIES:
 * - No fixed geographic hierarchy assumption (no hardcoded country > region > city).
 * - No invented business max-depth rule; only an optional caller policy limit
 *   and a technical cycle/safety traversal bound.
 * - No territory polygons or geospatial topology (P10.03).
 * - No customer geography (P10.04).
 * - No territory assignments (P10.05+).
 * - No DB schemas, migrations, persistence, HTTP APIs, mobile logic, or new
 *   governance/authorization subsystems.
 * - No edits to P10.01, P5/P6/P7/P8/P9/P11, or `src/shared/index.ts`.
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
import type { ActorId, ActorKind, TenantId } from './security.ts';

export const P10_TERRITORY_CONTRACT_VERSION = 'p10.02.v1' as const;
export const P10_TERRITORY_TECHNICAL_SAFETY_DEPTH_LIMIT = 64 as const;
export const P10_TERRITORY_MAX_METADATA_KEYS = 32 as const;
export const P10_TERRITORY_MAX_TEXT_LENGTH = 256 as const;
export const P10_TERRITORY_MAX_DESCRIPTION_LENGTH = 1024 as const;
export const P10_TERRITORY_MAX_HIERARCHY_NODES = 2_000 as const;

// ---------------------------------------------------------------------------
// Strict P10.02 Non-Claims
// ---------------------------------------------------------------------------

export interface P10TerritoryNonClaims {
  readonly contractVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly includesGeospatialPolygons: false;
  readonly includesCustomerGeography: false;
  readonly includesTerritoryAssignments: false;
  readonly assumesFixedGeographicHierarchy: false;
  readonly architectureMaxDepthDefinedInRepo: false;
  readonly autoCascadesParentLifecycleToChildren: false;
  readonly grantsPostingAuthority: false;
  readonly startsP1003OrLater: false;
}

export const P10_TERRITORY_NON_CLAIMS: P10TerritoryNonClaims = Object.freeze({
  contractVersion: P10_TERRITORY_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  includesGeospatialPolygons: false as const,
  includesCustomerGeography: false as const,
  includesTerritoryAssignments: false as const,
  assumesFixedGeographicHierarchy: false as const,
  architectureMaxDepthDefinedInRepo: false as const,
  autoCascadesParentLifecycleToChildren: false as const,
  grantsPostingAuthority: false as const,
  startsP1003OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Classification & Lifecycle Types
// ---------------------------------------------------------------------------

/**
 * Structural/organizational role ONLY (never assumes country > region > city).
 */
export type P10TerritoryClassification =
  | 'root'
  | 'branch'
  | 'leaf'
  | 'virtual'
  | 'overlay';

export const P10_TERRITORY_CLASSIFICATIONS: readonly P10TerritoryClassification[] =
  Object.freeze(['root', 'branch', 'leaf', 'virtual', 'overlay'] as const);

export type P10TerritoryLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'RETIRED';

export const P10_TERRITORY_LIFECYCLE_STATUSES: readonly P10TerritoryLifecycleStatus[] =
  Object.freeze(['DRAFT', 'ACTIVE', 'SUSPENDED', 'RETIRED'] as const);

export const P10_TERRITORY_TERMINAL_STATUSES: ReadonlySet<P10TerritoryLifecycleStatus> =
  new Set<P10TerritoryLifecycleStatus>(['RETIRED']);

export const P10_TERRITORY_LIFECYCLE_TRANSITIONS: Readonly<
  Record<P10TerritoryLifecycleStatus, readonly P10TerritoryLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'RETIRED'] as const),
  ACTIVE: Object.freeze(['SUSPENDED', 'RETIRED'] as const),
  SUSPENDED: Object.freeze(['ACTIVE', 'RETIRED'] as const),
  RETIRED: Object.freeze([] as const),
});

// ---------------------------------------------------------------------------
// Territory Entity Record
// ---------------------------------------------------------------------------

export interface P10TerritoryRecord {
  readonly contractVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly territoryId: P10TerritoryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly code: string;
  readonly name: string;
  /** Caller-defined flexible type label (e.g., 'sales_zone', 'market_cluster'). */
  readonly territoryType: string;
  readonly classification: P10TerritoryClassification;
  readonly parentTerritoryId: P10TerritoryId | null;
  /** Optional explicit tenant of the parent reference for cross-tenant defense-in-depth. */
  readonly parentTenantId: TenantId | null;
  readonly description: string | null;
  readonly metadata: Readonly<Record<string, string>>;
  readonly status: P10TerritoryLifecycleStatus;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly createdByActorId: ActorId;
  readonly lifecycleChangedAtUtc: P10IsoUtcTimestamp;
  readonly lifecycleChangedByActorId: ActorId;
  readonly lifecycleReason: string | null;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10TerritoryErrorCode {
  HostileInput = 'P10T_HOSTILE_INPUT',
  MalformedInput = 'P10T_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10T_UNSUPPORTED_CONTRACT_VERSION',
  InvalidCode = 'P10T_INVALID_CODE',
  DuplicateTerritoryCode = 'P10T_DUPLICATE_TERRITORY_CODE',
  DuplicateTerritoryId = 'P10T_DUPLICATE_TERRITORY_ID',
  InvalidName = 'P10T_INVALID_NAME',
  InvalidTerritoryType = 'P10T_INVALID_TERRITORY_TYPE',
  InvalidClassification = 'P10T_INVALID_CLASSIFICATION',
  InvalidMetadata = 'P10T_INVALID_METADATA',
  SelfParenting = 'P10T_SELF_PARENTING',
  MissingParentReference = 'P10T_MISSING_PARENT_REFERENCE',
  CrossTenantParent = 'P10T_CROSS_TENANT_PARENT',
  CircularHierarchy = 'P10T_CIRCULAR_HIERARCHY',
  HierarchyDepthExceeded = 'P10T_HIERARCHY_DEPTH_EXCEEDED',
  LeafCannotHaveChildren = 'P10T_LEAF_CANNOT_HAVE_CHILDREN',
  RootCannotHaveParent = 'P10T_ROOT_CANNOT_HAVE_PARENT',
  ParentLifecycleConflict = 'P10T_PARENT_LIFECYCLE_CONFLICT',
  InvalidLifecycleStatus = 'P10T_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10T_INVALID_LIFECYCLE_TRANSITION',
  RetiredReactivationForbidden = 'P10T_RETIRED_REACTIVATION_FORBIDDEN',
  MissingLifecycleReason = 'P10T_MISSING_LIFECYCLE_REASON',
  CreationMetadataTampered = 'P10T_CREATION_METADATA_TAMPERED',
  HistoricalInvariantViolation = 'P10T_HISTORICAL_INVARIANT_VIOLATION',
  VersionConflict = 'P10T_VERSION_CONFLICT',
  AiActorForbidden = 'P10T_AI_ACTOR_FORBIDDEN',
  NonClaimBreach = 'P10T_NON_CLAIM_BREACH',
  FoundationValidationFailed = 'P10T_FOUNDATION_VALIDATION_FAILED',
}

export interface P10TerritoryError {
  readonly code: P10TerritoryErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10TerritoryResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10TerritoryError[] };

// ---------------------------------------------------------------------------
// Lifecycle Transition & Parent-Impact Contracts
// ---------------------------------------------------------------------------

export interface P10TerritoryTransitionRequest {
  readonly territory: P10TerritoryRecord;
  readonly targetStatus: P10TerritoryLifecycleStatus;
  readonly nextConcurrency: P10ConcurrencyMetadata;
  readonly changedAtUtc: P10IsoUtcTimestamp;
  readonly changedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reason: string | null;
  readonly parentTerritory: P10TerritoryRecord | null;
}

export interface P10TerritoryTransitionOutcome {
  readonly territoryId: P10TerritoryId;
  readonly fromStatus: P10TerritoryLifecycleStatus;
  readonly toStatus: P10TerritoryLifecycleStatus;
  readonly nextAggregateVersion: number;
  readonly isTerminalTarget: boolean;
  readonly silentChildCascadePerformed: false;
}

export type P10ChildReviewFlag =
  | 'requires_review_parent_suspended'
  | 'requires_review_parent_retired'
  | 'no_impact';

export interface P10ChildImpactItem {
  readonly childTerritoryId: P10TerritoryId;
  readonly childStatus: P10TerritoryLifecycleStatus;
  readonly reviewFlag: P10ChildReviewFlag;
  readonly childMutated: false;
}

export interface P10ParentLifecycleImpactReport {
  readonly parentTerritoryId: P10TerritoryId;
  readonly targetParentStatus: P10TerritoryLifecycleStatus;
  readonly impactedChildren: readonly P10ChildImpactItem[];
  readonly totalImpactedCount: number;
  readonly autoCascaded: false;
}

export interface P10TerritoryHierarchySummary {
  readonly tenantId: TenantId;
  readonly totalTerritories: number;
  readonly rootCount: number;
  readonly maxObservedDepth: number;
  readonly isAcyclic: true;
  readonly nonClaims: P10TerritoryNonClaims;
}
