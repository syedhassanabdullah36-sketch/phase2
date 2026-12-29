/**
 * P10.01 — Territory, Beat, Market Coverage & Field Sales Intelligence
 * Domain Foundation, Identifiers & Shared Invariants Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript foundation contracts for P10.
 *
 * ARCHITECTURAL BOUNDARIES:
 * - Bounded business domain reusing Phase 2 shared primitives (`DomainId`,
 *   `AiAuthorityLevel`, `TenantId`, `ActorId`, `ActorKind`, `TenantContext`).
 * - Distinct `unique symbol`-branded identifiers prevent cross-entity confusion
 *   and avoid collisions with P9 (`SalesTerritoryId`, `RouteVersionId`, etc.).
 * - References authoritative upstream records owned by P5, P6, P8, P9, and P11
 *   strictly by explicit tenant-scoped external reference; never duplicates them.
 * - Pure contracts only: zero DB schemas, migrations, HTTP routes, persistence,
 *   background workers, mobile adapters, or new governance/authorization subsystems.
 * - Honest evidence note: no standalone "P10 Master Architecture V2.0" document
 *   or P11 contract module was found in this repository snapshot.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';

export const P10_FOUNDATION_CONTRACT_VERSION = 'p10.01.v1' as const;
export const P10_BOUNDED_DOMAIN_NAMESPACE = 'p10.field_sales_coverage' as const;

// ---------------------------------------------------------------------------
// Strict Foundation Non-Claims
// ---------------------------------------------------------------------------

export interface P10FoundationNonClaims {
  readonly contractVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly architectureV2DocPresentInRepo: false;
  readonly p11ContractsPresentInRepo: false;
  readonly isPersisted: false;
  readonly grantsPostingAuthority: false;
  readonly duplicatesUpstreamAuthority: false;
  readonly providesLiveAuthOrRls: false;
  readonly providesDurableIdempotency: false;
  readonly startsP1002OrLater: false;
  readonly introducesNewGovernanceSubsystem: false;
}

export const P10_FOUNDATION_NON_CLAIMS: P10FoundationNonClaims = Object.freeze({
  contractVersion: P10_FOUNDATION_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  architectureV2DocPresentInRepo: false as const,
  p11ContractsPresentInRepo: false as const,
  isPersisted: false as const,
  grantsPostingAuthority: false as const,
  duplicatesUpstreamAuthority: false as const,
  providesLiveAuthOrRls: false as const,
  providesDurableIdempotency: false as const,
  startsP1002OrLater: false as const,
  introducesNewGovernanceSubsystem: false as const,
});

// ---------------------------------------------------------------------------
// Branded P10 Domain Identifiers (non-interchangeable across entity types)
// ---------------------------------------------------------------------------

declare const p10TerritoryIdBrand: unique symbol;
declare const p10TerritoryVersionIdBrand: unique symbol;
declare const p10BeatIdBrand: unique symbol;
declare const p10BeatPlanIdBrand: unique symbol;
declare const p10BeatStopIdBrand: unique symbol;
declare const p10CoveragePlanIdBrand: unique symbol;
declare const p10FieldAssignmentIdBrand: unique symbol;
declare const p10CoverageSnapshotIdBrand: unique symbol;
declare const p10FieldInsightIdBrand: unique symbol;
declare const p10RecordIdBrand: unique symbol;

declare const p10CorrelationIdBrand: unique symbol;
declare const p10CausationIdBrand: unique symbol;
declare const p10IdempotencyKeyBrand: unique symbol;
declare const p10VersionTokenBrand: unique symbol;
declare const p10IsoUtcTimestampBrand: unique symbol;

export type P10TerritoryId = string & { readonly [p10TerritoryIdBrand]: true };
export type P10TerritoryVersionId = string & { readonly [p10TerritoryVersionIdBrand]: true };
export type P10BeatId = string & { readonly [p10BeatIdBrand]: true };
export type P10BeatPlanId = string & { readonly [p10BeatPlanIdBrand]: true };
export type P10BeatStopId = string & { readonly [p10BeatStopIdBrand]: true };
export type P10CoveragePlanId = string & { readonly [p10CoveragePlanIdBrand]: true };
export type P10FieldAssignmentId = string & { readonly [p10FieldAssignmentIdBrand]: true };
export type P10CoverageSnapshotId = string & { readonly [p10CoverageSnapshotIdBrand]: true };
export type P10FieldInsightId = string & { readonly [p10FieldInsightIdBrand]: true };
export type P10RecordId = string & { readonly [p10RecordIdBrand]: true };

export type P10CorrelationId = string & { readonly [p10CorrelationIdBrand]: true };
export type P10CausationId = string & { readonly [p10CausationIdBrand]: true };
export type P10IdempotencyKey = string & { readonly [p10IdempotencyKeyBrand]: true };
export type P10VersionToken = string & { readonly [p10VersionTokenBrand]: true };
export type P10IsoUtcTimestamp = string & { readonly [p10IsoUtcTimestampBrand]: true };

export const asP10TerritoryId = (v: string): P10TerritoryId => v as P10TerritoryId;
export const asP10TerritoryVersionId = (v: string): P10TerritoryVersionId =>
  v as P10TerritoryVersionId;
export const asP10BeatId = (v: string): P10BeatId => v as P10BeatId;
export const asP10BeatPlanId = (v: string): P10BeatPlanId => v as P10BeatPlanId;
export const asP10BeatStopId = (v: string): P10BeatStopId => v as P10BeatStopId;
export const asP10CoveragePlanId = (v: string): P10CoveragePlanId => v as P10CoveragePlanId;
export const asP10FieldAssignmentId = (v: string): P10FieldAssignmentId =>
  v as P10FieldAssignmentId;
export const asP10CoverageSnapshotId = (v: string): P10CoverageSnapshotId =>
  v as P10CoverageSnapshotId;
export const asP10FieldInsightId = (v: string): P10FieldInsightId => v as P10FieldInsightId;
export const asP10RecordId = (v: string): P10RecordId => v as P10RecordId;

export const asP10CorrelationId = (v: string): P10CorrelationId => v as P10CorrelationId;
export const asP10CausationId = (v: string): P10CausationId => v as P10CausationId;
export const asP10IdempotencyKey = (v: string): P10IdempotencyKey => v as P10IdempotencyKey;
export const asP10VersionToken = (v: string): P10VersionToken => v as P10VersionToken;
export const asP10IsoUtcTimestamp = (v: string): P10IsoUtcTimestamp => v as P10IsoUtcTimestamp;

export type P10EntityKind =
  | 'p10_territory'
  | 'p10_territory_version'
  | 'p10_beat'
  | 'p10_beat_plan'
  | 'p10_beat_stop'
  | 'p10_coverage_plan'
  | 'p10_field_assignment'
  | 'p10_coverage_snapshot'
  | 'p10_field_insight'
  | 'p10_record';

/**
 * Canonical ID prefixes ensuring entity identifiers remain visibly and
 * deterministically distinguishable at runtime as well as compile time.
 */
export const P10_ENTITY_ID_PREFIXES: Readonly<Record<P10EntityKind, string>> = Object.freeze({
  p10_territory: 'ter_',
  p10_territory_version: 'terv_',
  p10_beat: 'beat_',
  p10_beat_plan: 'bpln_',
  p10_beat_stop: 'bstp_',
  p10_coverage_plan: 'cpln_',
  p10_field_assignment: 'fasg_',
  p10_coverage_snapshot: 'csnp_',
  p10_field_insight: 'fins_',
  p10_record: 'prec_',
});

export const P10_ENTITY_KINDS: readonly P10EntityKind[] = Object.freeze([
  'p10_territory',
  'p10_territory_version',
  'p10_beat',
  'p10_beat_plan',
  'p10_beat_stop',
  'p10_coverage_plan',
  'p10_field_assignment',
  'p10_coverage_snapshot',
  'p10_field_insight',
  'p10_record',
]);

// ---------------------------------------------------------------------------
// Tenant-Scoped Identity Reference
// ---------------------------------------------------------------------------

export type P10TenantContextSource = 'auth_token' | 'header_unverified';

export interface P10TenantScopedRef<TId extends string = string> {
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly entityKind: P10EntityKind;
  readonly id: TId;
}

// ---------------------------------------------------------------------------
// Temporal & Bi-Temporal Metadata
// ---------------------------------------------------------------------------

/** Half-open effective period: `[validFromUtc, validToUtc)`, or open-ended when `validToUtc === null`. */
export interface P10ValidTimeRange {
  readonly validFromUtc: P10IsoUtcTimestamp;
  readonly validToUtc: P10IsoUtcTimestamp | null;
}

/** System/assertion history tracking when a revision was recorded and optionally superseded. */
export interface P10TransactionTimeMetadata {
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly supersededAtUtc: P10IsoUtcTimestamp | null;
  readonly isCurrentRevision: boolean;
}

export interface P10BiTemporalMetadata {
  readonly recordId: P10RecordId;
  readonly tenantId: TenantId;
  readonly validTime: P10ValidTimeRange;
  readonly transactionTime: P10TransactionTimeMetadata;
  readonly revisionNumber: number;
  readonly supersedesRecordId: P10RecordId | null;
}

// ---------------------------------------------------------------------------
// Concurrency / Version Metadata
// ---------------------------------------------------------------------------

export interface P10ConcurrencyMetadata {
  readonly schemaVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly aggregateVersion: number;
  readonly versionToken: P10VersionToken;
  readonly updatedAtUtc: P10IsoUtcTimestamp;
  readonly updatedByActorId: ActorId;
  readonly actorKind: ActorKind;
}

// ---------------------------------------------------------------------------
// External Source-Domain Reference (no duplication of P5/P6/P8/P9/P11 owners)
// ---------------------------------------------------------------------------

export enum P10SourceDomain {
  P5_PartyIdentity = 'P5_PartyIdentity',
  P6_SalesAndCommercial = 'P6_SalesAndCommercial',
  P8_Delivery = 'P8_Delivery',
  P9_VanSales = 'P9_VanSales',
  P11_DownstreamOrPeer = 'P11_DownstreamOrPeer',
}

export const P10_SOURCE_DOMAINS: readonly P10SourceDomain[] = Object.freeze([
  P10SourceDomain.P5_PartyIdentity,
  P10SourceDomain.P6_SalesAndCommercial,
  P10SourceDomain.P8_Delivery,
  P10SourceDomain.P9_VanSales,
  P10SourceDomain.P11_DownstreamOrPeer,
]);

export type P10ExternalReferenceMode = 'read_only_reference' | 'delegated_authority_ref';

export interface P10ExternalEntityRef {
  readonly sourceDomain: P10SourceDomain;
  readonly sourceEntityType: string;
  readonly sourceEntityId: string;
  readonly tenantId: TenantId;
  readonly sourceContractVersion: string | null;
  readonly referenceMode: P10ExternalReferenceMode;
}

// ---------------------------------------------------------------------------
// Correlation, Causation & Idempotency Identifiers
// ---------------------------------------------------------------------------

export interface P10TraceContext {
  readonly correlationId: P10CorrelationId;
  readonly causationId: P10CausationId | null;
  readonly idempotencyKey: P10IdempotencyKey | null;
}

// ---------------------------------------------------------------------------
// Minimal Lifecycle / Status Typing Foundations
// ---------------------------------------------------------------------------

export type P10FoundationLifecycleStatus = 'draft' | 'active' | 'superseded' | 'archived';

export const P10_FOUNDATION_LIFECYCLE_STATUSES: readonly P10FoundationLifecycleStatus[] =
  Object.freeze(['draft', 'active', 'superseded', 'archived']);

export const P10_TERMINAL_LIFECYCLE_STATUSES: ReadonlySet<P10FoundationLifecycleStatus> =
  new Set<P10FoundationLifecycleStatus>(['superseded', 'archived']);

/**
 * Closed-set default transition map preventing historical resurrection or
 * silent rewrites once a record is superseded or archived.
 */
export const P10_DEFAULT_LIFECYCLE_TRANSITIONS: Readonly<
  Record<P10FoundationLifecycleStatus, readonly P10FoundationLifecycleStatus[]>
> = Object.freeze({
  draft: Object.freeze(['active', 'archived'] as const),
  active: Object.freeze(['superseded', 'archived'] as const),
  superseded: Object.freeze([] as const),
  archived: Object.freeze([] as const),
});

export interface P10LifecycleMetadata<TStatus extends string = P10FoundationLifecycleStatus> {
  readonly status: TStatus;
  readonly statusChangedAtUtc: P10IsoUtcTimestamp;
  readonly statusChangedByActorId: ActorId;
}

// ---------------------------------------------------------------------------
// Standard Domain Result & Error Contracts
// ---------------------------------------------------------------------------

export enum P10ErrorCode {
  HostileInput = 'P10_HOSTILE_INPUT',
  MalformedInput = 'P10_MALFORMED_INPUT',
  InvalidIdentifier = 'P10_INVALID_IDENTIFIER',
  InvalidEntityKind = 'P10_INVALID_ENTITY_KIND',
  EntityKindPrefixMismatch = 'P10_ENTITY_KIND_PREFIX_MISMATCH',
  MissingTenantContext = 'P10_MISSING_TENANT_CONTEXT',
  UnverifiedTenantSource = 'P10_UNVERIFIED_TENANT_SOURCE',
  CrossTenantReference = 'P10_CROSS_TENANT_REFERENCE',
  InvalidTimestamp = 'P10_INVALID_TIMESTAMP',
  InvalidTemporalRange = 'P10_INVALID_TEMPORAL_RANGE',
  HistoricalRewriteForbidden = 'P10_HISTORICAL_REWRITE_FORBIDDEN',
  InvalidVersionToken = 'P10_INVALID_VERSION_TOKEN',
  InvalidAggregateVersion = 'P10_INVALID_AGGREGATE_VERSION',
  VersionRegression = 'P10_VERSION_REGRESSION',
  InvalidCorrelationId = 'P10_INVALID_CORRELATION_ID',
  InvalidCausationId = 'P10_INVALID_CAUSATION_ID',
  InvalidIdempotencyKey = 'P10_INVALID_IDEMPOTENCY_KEY',
  MissingSourceReference = 'P10_MISSING_SOURCE_REFERENCE',
  InvalidSourceDomain = 'P10_INVALID_SOURCE_DOMAIN',
  UnsupportedValue = 'P10_UNSUPPORTED_VALUE',
  InvalidLifecycleStatus = 'P10_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10_INVALID_LIFECYCLE_TRANSITION',
  AiActorForbidden = 'P10_AI_ACTOR_FORBIDDEN',
  InvalidPagination = 'P10_INVALID_PAGINATION',
  InvalidFilterSpec = 'P10_INVALID_FILTER_SPEC',
  NonClaimBreach = 'P10_NON_CLAIM_BREACH',
}

export interface P10DomainError {
  readonly code: P10ErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10DomainResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10DomainError[] };

// ---------------------------------------------------------------------------
// Shared Pagination & Filtering Primitives
// ---------------------------------------------------------------------------

export const P10_DEFAULT_PAGE_LIMIT = 50 as const;
export const P10_MAX_PAGE_LIMIT = 200 as const;
export const P10_MAX_FILTER_CRITERIA = 16 as const;
export const P10_MAX_FILTER_IN_VALUES = 50 as const;

export type P10SortDirection = 'asc' | 'desc';

export interface P10PaginationRequest {
  readonly limit: number;
  readonly cursor: string | null;
  readonly sortDirection: P10SortDirection;
}

export type P10FilterOperator = 'eq' | 'in' | 'gte' | 'lte';

export interface P10FilterCriterion {
  readonly field: string;
  readonly operator: P10FilterOperator;
  readonly values: readonly string[];
}
