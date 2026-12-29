/**
 * P10.07 — Beat Definitions & Lifecycle Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.06. Reuses `P10BeatId` (`beat_`) verbatim from P10.01 and
 * references P10.02 territories strictly by tenant-scoped reference.
 *
 * STRICT BOUNDARIES:
 * - Does NOT duplicate territory records.
 * - Zero beat customer membership (P10.08).
 * - Zero recurrence or scheduling (P10.09).
 * - Zero workforce planning, DB schemas/migrations/persistence, HTTP APIs,
 *   mobile code, or new governance/authorization subsystems.
 * - Zero edits to P10.01–P10.06, P5/P6/P7/P8/P9/P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import { P10_CUSTOMER_GEO_CONTRACT_VERSION } from './customerGeographyContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BeatId,
  type P10BiTemporalMetadata,
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TraceContext,
} from './fieldSalesFoundationContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import { P10_ASSIGNMENT_CONTRACT_VERSION } from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';

export const P10_BEAT_CONTRACT_VERSION = 'p10.07.v1' as const;

export const P10_MAX_BEAT_CODE_LENGTH = 48 as const;
export const P10_MAX_BEAT_NAME_LENGTH = 120 as const;
export const P10_MAX_BEAT_DESCRIPTION_LENGTH = 500 as const;

// ---------------------------------------------------------------------------
// Branded P10.07 Version Identifier (Reuses P10BeatId from P10.01)
// ---------------------------------------------------------------------------

declare const p10BeatVersionIdBrand: unique symbol;

export type P10BeatVersionId = string & { readonly [p10BeatVersionIdBrand]: true };

export const P10_BEAT_VERSION_ID_PREFIX = 'bver_' as const;

export const asP10BeatVersionId = (v: string): P10BeatVersionId => v as P10BeatVersionId;

// ---------------------------------------------------------------------------
// Strict P10.07 Non-Claims
// ---------------------------------------------------------------------------

export interface P10BeatNonClaims {
  readonly contractVersion: typeof P10_BEAT_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly assignmentVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly conflictVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly duplicatesTerritoryRecords: false;
  readonly includesBeatCustomerMembership: false;
  readonly includesRecurrenceOrScheduling: false;
  readonly includesWorkforcePlanning: false;
  readonly autoReactivatesRetiredBeats: false;
  readonly silentlyReplacesPublishedVersions: false;
  readonly startsP1008OrLater: false;
}

export const P10_BEAT_NON_CLAIMS: P10BeatNonClaims = Object.freeze({
  contractVersion: P10_BEAT_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  assignmentVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
  conflictVersion: P10_CONFLICT_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  duplicatesTerritoryRecords: false as const,
  includesBeatCustomerMembership: false as const,
  includesRecurrenceOrScheduling: false as const,
  includesWorkforcePlanning: false as const,
  autoReactivatesRetiredBeats: false as const,
  silentlyReplacesPublishedVersions: false as const,
  startsP1008OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Classification, Lifecycle & Provenance Types
// ---------------------------------------------------------------------------

export type P10BeatClassification =
  | 'standard'
  | 'key_account'
  | 'van_sales'
  | 'merchandising'
  | 'mixed'
  | 'custom';

export const P10_BEAT_CLASSIFICATIONS: readonly P10BeatClassification[] = Object.freeze([
  'standard',
  'key_account',
  'van_sales',
  'merchandising',
  'mixed',
  'custom',
] as const);

export type P10BeatLifecycleStatus =
  | 'DRAFT'
  | 'VALIDATING'
  | 'PUBLISHED'
  | 'ACTIVE'
  | 'RETIRED';

export const P10_BEAT_LIFECYCLE_STATUSES: readonly P10BeatLifecycleStatus[] = Object.freeze([
  'DRAFT',
  'VALIDATING',
  'PUBLISHED',
  'ACTIVE',
  'RETIRED',
] as const);

export const P10_BEAT_TERMINAL_STATUSES: ReadonlySet<P10BeatLifecycleStatus> =
  new Set<P10BeatLifecycleStatus>(['RETIRED']);

/**
 * Closed-set Beat lifecycle transition table.
 * Enforces DRAFT -> VALIDATING -> PUBLISHED -> ACTIVE -> RETIRED.
 * Blocks activation without publication and blocks silent reactivation of RETIRED beats.
 */
export const P10_BEAT_LIFECYCLE_TRANSITIONS: Readonly<
  Record<P10BeatLifecycleStatus, readonly P10BeatLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['VALIDATING', 'RETIRED'] as const),
  VALIDATING: Object.freeze(['DRAFT', 'PUBLISHED', 'RETIRED'] as const),
  PUBLISHED: Object.freeze(['ACTIVE', 'RETIRED'] as const),
  ACTIVE: Object.freeze(['RETIRED'] as const),
  RETIRED: Object.freeze([] as const),
});

export type P10BeatSourceKind =
  | 'manual_design'
  | 'territory_rollout'
  | 'amendment_workflow'
  | 'external_import';

export interface P10BeatProvenance {
  readonly sourceKind: P10BeatSourceKind;
  readonly sourceRef: string;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly note: string | null;
}

export interface P10BeatAmendmentMetadata {
  readonly amendmentReason: string;
  readonly amendedAtUtc: P10IsoUtcTimestamp;
  readonly amendedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly preservesPriorVersion: true;
}

export interface P10BeatTerritoryRef {
  readonly territoryId: P10TerritoryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
}

// ---------------------------------------------------------------------------
// Beat Definition Record & Transition / Set Validation Contracts
// ---------------------------------------------------------------------------

export interface P10BeatDefinitionRecord {
  readonly contractVersion: typeof P10_BEAT_CONTRACT_VERSION;
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly code: string;
  readonly name: string;
  readonly description: string | null;
  readonly classification: P10BeatClassification;
  readonly territoryRef: P10BeatTerritoryRef;
  readonly status: P10BeatLifecycleStatus;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly createdByActorId: ActorId;
  readonly lifecycleChangedAtUtc: P10IsoUtcTimestamp;
  readonly lifecycleChangedByActorId: ActorId;
  readonly lifecycleReason: string | null;
  readonly provenance: P10BeatProvenance;
  readonly amendmentMetadata: P10BeatAmendmentMetadata | null;
  readonly supersedesBeatVersionId: P10BeatVersionId | null;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly preservesHistoricalVersions: true;
}

export interface P10BeatTransitionInput {
  readonly record: P10BeatDefinitionRecord;
  readonly targetStatus: P10BeatLifecycleStatus;
  readonly transitionedAtUtc: P10IsoUtcTimestamp;
  readonly transitionedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reason: string | null;
  readonly territory?: import('./territoryHierarchyContracts.ts').P10TerritoryRecord;
}

export interface P10BeatSetValidationSummary {
  readonly totalRecords: number;
  readonly distinctBeatIds: number;
  readonly uniqueNormalizedCodes: number;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10BeatErrorCode {
  HostileInput = 'P10B_HOSTILE_INPUT',
  MalformedInput = 'P10B_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10B_UNSUPPORTED_CONTRACT_VERSION',
  InvalidBeatId = 'P10B_INVALID_BEAT_ID',
  InvalidBeatCode = 'P10B_INVALID_BEAT_CODE',
  DuplicateBeatCode = 'P10B_DUPLICATE_BEAT_CODE',
  CrossTenantReference = 'P10B_CROSS_TENANT_REFERENCE',
  InvalidTerritoryReference = 'P10B_INVALID_TERRITORY_REFERENCE',
  TerritoryLifecycleIncompatible = 'P10B_TERRITORY_LIFECYCLE_INCOMPATIBLE',
  InvalidClassification = 'P10B_INVALID_CLASSIFICATION',
  InvalidLifecycleStatus = 'P10B_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10B_INVALID_LIFECYCLE_TRANSITION',
  ActivationWithoutPublication = 'P10B_ACTIVATION_WITHOUT_PUBLICATION',
  RetiredReactivationForbidden = 'P10B_RETIRED_REACTIVATION_FORBIDDEN',
  MissingLifecycleMetadata = 'P10B_MISSING_LIFECYCLE_METADATA',
  MissingProvenance = 'P10B_MISSING_PROVENANCE',
  PublishedReplacementForbidden = 'P10B_PUBLISHED_REPLACEMENT_FORBIDDEN',
  MissingAmendmentMetadata = 'P10B_MISSING_AMENDMENT_METADATA',
  CreationMetadataTampered = 'P10B_CREATION_METADATA_TAMPERED',
  HistoricalRewriteForbidden = 'P10B_HISTORICAL_REWRITE_FORBIDDEN',
  InvalidTemporalRange = 'P10B_INVALID_TEMPORAL_RANGE',
  VersionConflict = 'P10B_VERSION_CONFLICT',
  AiActorForbidden = 'P10B_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10B_FOUNDATION_VALIDATION_FAILED',
}

export interface P10BeatError {
  readonly code: P10BeatErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10BeatResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10BeatError[] };
