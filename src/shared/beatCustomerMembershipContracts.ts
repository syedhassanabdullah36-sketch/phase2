/**
 * P10.08 — Beat Customer Membership & Sequencing Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.07 and existing P5 customer identity references via
 * `P10CustomerReference`.
 *
 * STRICT BOUNDARIES:
 * - Authoritative customer identity remains owned by P5.
 * - P9 van-sales transactions remain authoritative in P9; `VAN_SALES_REFERENCE`
 *   is strictly a read-only reference link and never proves execution.
 * - Membership NEVER implies proof of actual service.
 * - Does NOT assume every customer belongs to exactly one Beat.
 * - Zero route optimization or travel-time calculations.
 * - Zero scheduling/recurrence (P10.09), workforce planning, or daily execution plans.
 * - Zero DB schemas, migrations, persistence, HTTP endpoints, mobile code, or
 *   new governance/authorization subsystems.
 * - Zero edits to P10.01–P10.07, P5/P6/P7/P8/P9/P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  type P10BeatAmendmentMetadata,
  type P10BeatDefinitionRecord,
  type P10BeatVersionId,
} from './beatDefinitionContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  type P10CustomerReference,
} from './customerGeographyContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BeatId,
  type P10BiTemporalMetadata,
  type P10ConcurrencyMetadata,
  type P10ExternalEntityRef,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10TerritoryAssignmentRecord,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  type P10TerritoryRecord,
} from './territoryHierarchyContracts.ts';

export const P10_BEAT_MEMBERSHIP_CONTRACT_VERSION = 'p10.08.v1' as const;

export const P10_MAX_SEQUENCE_POSITION = 100_000 as const;
export const P10_MAX_SEQUENCE_HISTORY_ENTRIES = 500 as const;
export const P10_MAX_MEMBERSHIP_REASON_LENGTH = 500 as const;

// ---------------------------------------------------------------------------
// Branded P10.08 Identifiers
// ---------------------------------------------------------------------------

declare const p10BeatMembershipIdBrand: unique symbol;
declare const p10BeatMembershipVersionIdBrand: unique symbol;
declare const p10BeatSequenceHistoryIdBrand: unique symbol;

export type P10BeatMembershipId = string & { readonly [p10BeatMembershipIdBrand]: true };
export type P10BeatMembershipVersionId = string & {
  readonly [p10BeatMembershipVersionIdBrand]: true;
};
export type P10BeatSequenceHistoryId = string & {
  readonly [p10BeatSequenceHistoryIdBrand]: true;
};

export const P10_BEAT_MEMBERSHIP_ID_PREFIX = 'bmbr_' as const;
export const P10_BEAT_MEMBERSHIP_VERSION_ID_PREFIX = 'bmbv_' as const;
export const P10_BEAT_SEQUENCE_HISTORY_ID_PREFIX = 'bsqh_' as const;

export const asP10BeatMembershipId = (v: string): P10BeatMembershipId =>
  v as P10BeatMembershipId;
export const asP10BeatMembershipVersionId = (v: string): P10BeatMembershipVersionId =>
  v as P10BeatMembershipVersionId;
export const asP10BeatSequenceHistoryId = (v: string): P10BeatSequenceHistoryId =>
  v as P10BeatSequenceHistoryId;

// ---------------------------------------------------------------------------
// Strict P10.08 Non-Claims
// ---------------------------------------------------------------------------

export interface P10BeatMembershipNonClaims {
  readonly contractVersion: typeof P10_BEAT_MEMBERSHIP_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly assignmentVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly conflictVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly beatVersion: typeof P10_BEAT_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly ownsCustomerIdentity: false;
  readonly impliesProofOfActualService: false;
  readonly p9TransactionsAuthoritativeInP9: true;
  readonly assumesSingleBeatPerCustomer: false;
  readonly includesRouteOptimization: false;
  readonly includesTravelTimeCalculation: false;
  readonly includesSchedulingOrRecurrence: false;
  readonly includesWorkforcePlanning: false;
  readonly includesDailyExecutionPlans: false;
  readonly silentlyModifiesPublishedBeatVersions: false;
  readonly startsP1009OrLater: false;
}

export const P10_BEAT_MEMBERSHIP_NON_CLAIMS: P10BeatMembershipNonClaims = Object.freeze({
  contractVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  assignmentVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
  conflictVersion: P10_CONFLICT_CONTRACT_VERSION,
  beatVersion: P10_BEAT_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  ownsCustomerIdentity: false as const,
  impliesProofOfActualService: false as const,
  p9TransactionsAuthoritativeInP9: true as const,
  assumesSingleBeatPerCustomer: false as const,
  includesRouteOptimization: false as const,
  includesTravelTimeCalculation: false as const,
  includesSchedulingOrRecurrence: false as const,
  includesWorkforcePlanning: false as const,
  includesDailyExecutionPlans: false as const,
  silentlyModifiesPublishedBeatVersions: false as const,
  startsP1009OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Servicing Relationships, Status Lifecycle & Provenance
// ---------------------------------------------------------------------------

export type P10BeatMembershipRelationshipType =
  | 'PRIMARY_SALES'
  | 'SECONDARY_SALES'
  | 'SPECIALIST_SERVICING'
  | 'TEMPORARY_SERVICING'
  | 'VAN_SALES_REFERENCE';

export const P10_BEAT_MEMBERSHIP_RELATIONSHIP_TYPES: readonly P10BeatMembershipRelationshipType[] =
  Object.freeze([
    'PRIMARY_SALES',
    'SECONDARY_SALES',
    'SPECIALIST_SERVICING',
    'TEMPORARY_SERVICING',
    'VAN_SALES_REFERENCE',
  ] as const);

export type P10BeatMembershipLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'SUPERSEDED'
  | 'REMOVED';

export const P10_BEAT_MEMBERSHIP_LIFECYCLE_STATUSES: readonly P10BeatMembershipLifecycleStatus[] =
  Object.freeze(['DRAFT', 'ACTIVE', 'SUSPENDED', 'SUPERSEDED', 'REMOVED'] as const);

export const P10_BEAT_MEMBERSHIP_TERMINAL_STATUSES: ReadonlySet<P10BeatMembershipLifecycleStatus> =
  new Set<P10BeatMembershipLifecycleStatus>(['SUPERSEDED', 'REMOVED']);

/**
 * Closed-set Beat customer membership transition table.
 * SUPERSEDED and REMOVED are terminal; historical records remain immutable.
 */
export const P10_BEAT_MEMBERSHIP_LIFECYCLE_TRANSITIONS: Readonly<
  Record<P10BeatMembershipLifecycleStatus, readonly P10BeatMembershipLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'REMOVED'] as const),
  ACTIVE: Object.freeze(['SUSPENDED', 'SUPERSEDED', 'REMOVED'] as const),
  SUSPENDED: Object.freeze(['ACTIVE', 'SUPERSEDED', 'REMOVED'] as const),
  SUPERSEDED: Object.freeze([] as const),
  REMOVED: Object.freeze([] as const),
});

export type P10BeatMembershipSourceKind =
  | 'manual_curation'
  | 'territory_alignment'
  | 'sequence_amendment'
  | 'van_sales_projection'
  | 'external_import';

export interface P10BeatMembershipProvenance {
  readonly sourceKind: P10BeatMembershipSourceKind;
  readonly sourceRef: string;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly note: string | null;
}

export interface P10BeatMembershipBeatRef {
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly territoryId: P10TerritoryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
}

// ---------------------------------------------------------------------------
// Sequencing & Sequence History Contracts (No Route Optimization)
// ---------------------------------------------------------------------------

export type P10BeatSequenceMode = 'SEQUENCED' | 'UNSEQUENCED';

export const P10_BEAT_SEQUENCE_MODES: readonly P10BeatSequenceMode[] = Object.freeze([
  'SEQUENCED',
  'UNSEQUENCED',
] as const);

export interface P10BeatSequenceHistoryEntry {
  readonly sequenceHistoryId: P10BeatSequenceHistoryId;
  readonly membershipId: P10BeatMembershipId;
  readonly beatVersionId: P10BeatVersionId;
  readonly priorSequenceMode: P10BeatSequenceMode;
  readonly priorSequencePosition: number | null;
  readonly newSequenceMode: P10BeatSequenceMode;
  readonly newSequencePosition: number | null;
  readonly reason: string;
  readonly amendedAtUtc: P10IsoUtcTimestamp;
  readonly amendedByActorId: ActorId;
  readonly actorKind: ActorKind;
}

// ---------------------------------------------------------------------------
// Core Membership Record, Context Options & Summaries
// ---------------------------------------------------------------------------

export interface P10BeatCustomerMembershipRecord {
  readonly contractVersion: typeof P10_BEAT_MEMBERSHIP_CONTRACT_VERSION;
  readonly membershipId: P10BeatMembershipId;
  readonly membershipVersionId: P10BeatMembershipVersionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly beatRef: P10BeatMembershipBeatRef;
  readonly customerRef: P10CustomerReference;
  readonly relationshipType: P10BeatMembershipRelationshipType;
  readonly p9SourceRef: P10ExternalEntityRef | null;
  readonly status: P10BeatMembershipLifecycleStatus;
  readonly sequenceMode: P10BeatSequenceMode;
  readonly sequencePosition: number | null;
  readonly unsequencedReason: string | null;
  readonly sequenceHistory: readonly P10BeatSequenceHistoryEntry[];
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly createdByActorId: ActorId;
  readonly lifecycleChangedAtUtc: P10IsoUtcTimestamp;
  readonly lifecycleChangedByActorId: ActorId;
  readonly lifecycleReason: string | null;
  readonly provenance: P10BeatMembershipProvenance;
  readonly amendmentMetadata: P10BeatAmendmentMetadata | null;
  readonly supersedesMembershipVersionId: P10BeatMembershipVersionId | null;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly impliesProofOfActualService: false;
  readonly p9TransactionsAuthoritativeInP9: true;
  readonly preservesHistoricalRecord: true;
}

export interface P10BeatMembershipValidationContext {
  readonly beat?: P10BeatDefinitionRecord;
  readonly territory?: P10TerritoryRecord;
  readonly customerTerritoryAssignments?: readonly P10TerritoryAssignmentRecord[];
}

export interface P10BeatMembershipTransitionInput {
  readonly record: P10BeatCustomerMembershipRecord;
  readonly targetStatus: P10BeatMembershipLifecycleStatus;
  readonly transitionedAtUtc: P10IsoUtcTimestamp;
  readonly transitionedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reason: string | null;
  readonly beat?: P10BeatDefinitionRecord;
  readonly territory?: P10TerritoryRecord;
}

export interface P10BeatMembershipCompatibleOverlap {
  readonly membershipIdA: P10BeatMembershipId;
  readonly membershipIdB: P10BeatMembershipId;
  readonly overlapKind:
    | 'primary_with_secondary'
    | 'secondary_with_secondary'
    | 'specialist_overlay'
    | 'temporary_overlay'
    | 'van_sales_reference_overlay';
}

export interface P10BeatMembershipSetSummary {
  readonly totalRecords: number;
  readonly activeCount: number;
  readonly sequencedCount: number;
  readonly unsequencedCount: number;
  readonly distinctCustomers: number;
  readonly distinctBeats: number;
  readonly compatibleOverlaps: readonly P10BeatMembershipCompatibleOverlap[];
  readonly orderedMembershipIds: readonly P10BeatMembershipId[];
  readonly assumesSingleBeatPerCustomer: false;
  readonly includesRouteOptimization: false;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10BeatMembershipErrorCode {
  HostileInput = 'P10BM_HOSTILE_INPUT',
  MalformedInput = 'P10BM_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10BM_UNSUPPORTED_CONTRACT_VERSION',
  InvalidMembershipId = 'P10BM_INVALID_MEMBERSHIP_ID',
  CrossTenantReference = 'P10BM_CROSS_TENANT_REFERENCE',
  InvalidBeatReference = 'P10BM_INVALID_BEAT_REFERENCE',
  BeatLifecycleIncompatible = 'P10BM_BEAT_LIFECYCLE_INCOMPATIBLE',
  TerritoryLifecycleIncompatible = 'P10BM_TERRITORY_LIFECYCLE_INCOMPATIBLE',
  TerritoryIncompatible = 'P10BM_TERRITORY_INCOMPATIBLE',
  InvalidCustomerReference = 'P10BM_INVALID_CUSTOMER_REFERENCE',
  IdentityOwnershipClaimForbidden = 'P10BM_IDENTITY_OWNERSHIP_CLAIM_FORBIDDEN',
  InvalidRelationshipType = 'P10BM_INVALID_RELATIONSHIP_TYPE',
  InvalidP9Reference = 'P10BM_INVALID_P9_REFERENCE',
  AuthorityBoundaryViolation = 'P10BM_AUTHORITY_BOUNDARY_VIOLATION',
  InvalidTemporaryBoundary = 'P10BM_INVALID_TEMPORARY_BOUNDARY',
  DuplicateMembership = 'P10BM_DUPLICATE_MEMBERSHIP',
  ConflictingPrimaryRelationship = 'P10BM_CONFLICTING_PRIMARY_RELATIONSHIP',
  InvalidSequencePosition = 'P10BM_INVALID_SEQUENCE_POSITION',
  DuplicateSequencePosition = 'P10BM_DUPLICATE_SEQUENCE_POSITION',
  InvalidSequenceHistory = 'P10BM_INVALID_SEQUENCE_HISTORY',
  InvalidLifecycleStatus = 'P10BM_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10BM_INVALID_LIFECYCLE_TRANSITION',
  MissingLifecycleMetadata = 'P10BM_MISSING_LIFECYCLE_METADATA',
  MissingProvenance = 'P10BM_MISSING_PROVENANCE',
  PublishedBeatModificationForbidden = 'P10BM_PUBLISHED_BEAT_MODIFICATION_FORBIDDEN',
  MissingAmendmentMetadata = 'P10BM_MISSING_AMENDMENT_METADATA',
  CreationMetadataTampered = 'P10BM_CREATION_METADATA_TAMPERED',
  HistoricalRewriteForbidden = 'P10BM_HISTORICAL_REWRITE_FORBIDDEN',
  InvalidTemporalRange = 'P10BM_INVALID_TEMPORAL_RANGE',
  VersionConflict = 'P10BM_VERSION_CONFLICT',
  AiActorForbidden = 'P10BM_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10BM_FOUNDATION_VALIDATION_FAILED',
}

export interface P10BeatMembershipError {
  readonly code: P10BeatMembershipErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10BeatMembershipResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10BeatMembershipError[] };
