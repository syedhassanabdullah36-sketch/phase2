/**
 * P10.06 — Assignment Conflict Detection & History Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.05.
 *
 * STRICT BOUNDARIES:
 * - Detection, classification, and resolution recommendations are strictly
 *   advisory — NEVER automatically mutate assignments or decide ownership.
 * - Preserves P10.05 half-open effective-date semantics (`[validFromUtc, validToUtc)`).
 * - Does NOT automatically treat legitimate SECONDARY or compatible TEMPORARY
 *   assignments as conflicts.
 * - Zero database persistence, background conflict-processing workers, HTTP APIs,
 *   mobile code, beat definitions (P10.07), or new governance/authorization subsystems.
 * - Zero edits to P10.01–P10.05, P5/P6/P7/P8/P9/P11, F6, or `src/shared/index.ts`.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { P10_CUSTOMER_GEO_CONTRACT_VERSION } from './customerGeographyContracts.ts';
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
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10AssignmentRole,
  type P10TerritoryAssignmentId,
  type P10TerritoryAssignmentVersionId,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';

export const P10_CONFLICT_CONTRACT_VERSION = 'p10.06.v1' as const;

// ---------------------------------------------------------------------------
// Branded P10.06 Identifiers
// ---------------------------------------------------------------------------

declare const p10ConflictIdBrand: unique symbol;
declare const p10ConflictVersionIdBrand: unique symbol;

export type P10ConflictId = string & { readonly [p10ConflictIdBrand]: true };
export type P10ConflictVersionId = string & { readonly [p10ConflictVersionIdBrand]: true };

export const P10_CONFLICT_ID_PREFIX = 'acnf_' as const;
export const P10_CONFLICT_VERSION_ID_PREFIX = 'acnv_' as const;

export const asP10ConflictId = (v: string): P10ConflictId => v as P10ConflictId;
export const asP10ConflictVersionId = (v: string): P10ConflictVersionId =>
  v as P10ConflictVersionId;

// ---------------------------------------------------------------------------
// Strict P10.06 Non-Claims
// ---------------------------------------------------------------------------

export interface P10ConflictNonClaims {
  readonly contractVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly assignmentVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly mutatesAssignmentsAutomatically: false;
  readonly decidesBusinessOwnership: false;
  readonly hasBackgroundProcessingWorker: false;
  readonly treatsAllSecondaryOverlapsAsConflicts: false;
  readonly treatsCompatibleTemporaryAsConflicts: false;
  readonly rewritesHistoricalConflictEvidence: false;
  readonly includesBeatDefinitions: false;
  readonly startsP1007OrLater: false;
}

export const P10_CONFLICT_NON_CLAIMS: P10ConflictNonClaims = Object.freeze({
  contractVersion: P10_CONFLICT_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  assignmentVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  mutatesAssignmentsAutomatically: false as const,
  decidesBusinessOwnership: false as const,
  hasBackgroundProcessingWorker: false as const,
  treatsAllSecondaryOverlapsAsConflicts: false as const,
  treatsCompatibleTemporaryAsConflicts: false as const,
  rewritesHistoricalConflictEvidence: false as const,
  includesBeatDefinitions: false as const,
  startsP1007OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Conflict Categories, Severity & Kinds (Deterministic Mapping)
// ---------------------------------------------------------------------------

export type P10ConflictCategory =
  | 'HARD_CONFLICT'
  | 'POTENTIAL_CONFLICT'
  | 'INFORMATIONAL'
  | 'STALE_DATA'
  | 'INVALID_REFERENCE';

export type P10ConflictSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';

export type P10ConflictKind =
  | 'overlapping_primary'
  | 'duplicate_assignment'
  | 'conflicting_responsibility_ownership'
  | 'conflicting_temporary'
  | 'secondary_overlap_info'
  | 'invalid_territory_lifecycle'
  | 'cross_tenant_reference'
  | 'invalid_effective_dates'
  | 'stale_assignment_version';

export interface P10ConflictClassificationRule {
  readonly category: P10ConflictCategory;
  readonly severity: P10ConflictSeverity;
  readonly primaryRecommendation: P10ConflictRecommendationAction;
  readonly alternativeRecommendations: readonly P10ConflictRecommendationAction[];
}

export type P10ConflictRecommendationAction =
  | 'RETAIN_EXISTING'
  | 'SUPERSEDE_EXISTING'
  | 'ADJUST_EFFECTIVE_DATE'
  | 'REASSIGN_TERRITORY'
  | 'REQUIRE_MANUAL_REVIEW';

export const P10_CONFLICT_RECOMMENDATION_ACTIONS: readonly P10ConflictRecommendationAction[] =
  Object.freeze([
    'RETAIN_EXISTING',
    'SUPERSEDE_EXISTING',
    'ADJUST_EFFECTIVE_DATE',
    'REASSIGN_TERRITORY',
    'REQUIRE_MANUAL_REVIEW',
  ] as const);

export const P10_CONFLICT_CLASSIFICATION_RULES: Readonly<
  Record<P10ConflictKind, P10ConflictClassificationRule>
> = Object.freeze({
  overlapping_primary: Object.freeze({
    category: 'HARD_CONFLICT',
    severity: 'CRITICAL',
    primaryRecommendation: 'REQUIRE_MANUAL_REVIEW',
    alternativeRecommendations: Object.freeze([
      'SUPERSEDE_EXISTING',
      'ADJUST_EFFECTIVE_DATE',
    ] as const),
  }),
  duplicate_assignment: Object.freeze({
    category: 'HARD_CONFLICT',
    severity: 'HIGH',
    primaryRecommendation: 'SUPERSEDE_EXISTING',
    alternativeRecommendations: Object.freeze(['RETAIN_EXISTING'] as const),
  }),
  conflicting_responsibility_ownership: Object.freeze({
    category: 'HARD_CONFLICT',
    severity: 'HIGH',
    primaryRecommendation: 'REASSIGN_TERRITORY',
    alternativeRecommendations: Object.freeze(['REQUIRE_MANUAL_REVIEW'] as const),
  }),
  conflicting_temporary: Object.freeze({
    category: 'POTENTIAL_CONFLICT',
    severity: 'MEDIUM',
    primaryRecommendation: 'ADJUST_EFFECTIVE_DATE',
    alternativeRecommendations: Object.freeze(['REQUIRE_MANUAL_REVIEW'] as const),
  }),
  secondary_overlap_info: Object.freeze({
    category: 'INFORMATIONAL',
    severity: 'INFO',
    primaryRecommendation: 'RETAIN_EXISTING',
    alternativeRecommendations: Object.freeze([] as const),
  }),
  invalid_territory_lifecycle: Object.freeze({
    category: 'INVALID_REFERENCE',
    severity: 'HIGH',
    primaryRecommendation: 'REASSIGN_TERRITORY',
    alternativeRecommendations: Object.freeze(['SUPERSEDE_EXISTING'] as const),
  }),
  cross_tenant_reference: Object.freeze({
    category: 'INVALID_REFERENCE',
    severity: 'CRITICAL',
    primaryRecommendation: 'REQUIRE_MANUAL_REVIEW',
    alternativeRecommendations: Object.freeze([] as const),
  }),
  invalid_effective_dates: Object.freeze({
    category: 'INVALID_REFERENCE',
    severity: 'HIGH',
    primaryRecommendation: 'ADJUST_EFFECTIVE_DATE',
    alternativeRecommendations: Object.freeze(['REQUIRE_MANUAL_REVIEW'] as const),
  }),
  stale_assignment_version: Object.freeze({
    category: 'STALE_DATA',
    severity: 'MEDIUM',
    primaryRecommendation: 'RETAIN_EXISTING',
    alternativeRecommendations: Object.freeze(['REQUIRE_MANUAL_REVIEW'] as const),
  }),
});

// ---------------------------------------------------------------------------
// Advisory Recommendation, Lifecycle & Resolution Metadata
// ---------------------------------------------------------------------------

export interface P10ConflictRecommendation {
  readonly action: P10ConflictRecommendationAction;
  readonly rationale: string;
  readonly isAdvisoryOnly: true;
  readonly autoAppliesMutation: false;
}

export type P10ConflictLifecycleStatus =
  | 'OPEN'
  | 'UNDER_REVIEW'
  | 'RESOLVED'
  | 'DISMISSED'
  | 'REOPENED';

export const P10_CONFLICT_LIFECYCLE_STATUSES: readonly P10ConflictLifecycleStatus[] =
  Object.freeze(['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED', 'REOPENED'] as const);

export const P10_CONFLICT_LIFECYCLE_TRANSITIONS: Readonly<
  Record<P10ConflictLifecycleStatus, readonly P10ConflictLifecycleStatus[]>
> = Object.freeze({
  OPEN: Object.freeze(['UNDER_REVIEW', 'RESOLVED', 'DISMISSED'] as const),
  UNDER_REVIEW: Object.freeze(['RESOLVED', 'DISMISSED'] as const),
  RESOLVED: Object.freeze(['REOPENED'] as const),
  DISMISSED: Object.freeze(['REOPENED'] as const),
  REOPENED: Object.freeze(['UNDER_REVIEW', 'RESOLVED', 'DISMISSED'] as const),
});

export interface P10ConflictResolutionMetadata {
  readonly selectedRecommendation: P10ConflictRecommendationAction;
  readonly resolutionReason: string;
  readonly evidenceRef: string;
  readonly resolvedAtUtc: P10IsoUtcTimestamp;
  readonly resolvedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly autoApplied: false;
}

// ---------------------------------------------------------------------------
// Assignment Evidence Snapshot, Overlap Window & Conflict Record
// ---------------------------------------------------------------------------

export interface P10ConflictAssignmentRef {
  readonly assignmentId: P10TerritoryAssignmentId;
  readonly assignmentVersionId: P10TerritoryAssignmentVersionId;
  readonly aggregateVersion: number;
  readonly tenantId: TenantId;
  readonly territoryId: P10TerritoryId;
  readonly assignmentRole: P10AssignmentRole;
}

export interface P10ConflictOverlapWindow {
  readonly overlapStartUtc: P10IsoUtcTimestamp;
  /** `null` denotes open-ended overlap extending to `+∞`. */
  readonly overlapEndUtc: P10IsoUtcTimestamp | null;
}

export interface P10ConflictProvenance {
  readonly detectorVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly sourceRef: string;
  readonly detectedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly detectedAtUtc: P10IsoUtcTimestamp;
}

export interface P10AssignmentConflictRecord {
  readonly contractVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly conflictId: P10ConflictId;
  readonly conflictVersionId: P10ConflictVersionId;
  readonly conflictFingerprint: string;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly kind: P10ConflictKind;
  readonly category: P10ConflictCategory;
  readonly severity: P10ConflictSeverity;
  readonly detectedAtUtc: P10IsoUtcTimestamp;
  readonly assignmentRefs: readonly P10ConflictAssignmentRef[];
  readonly overlapWindow: P10ConflictOverlapWindow | null;
  readonly conflictingRoles: readonly P10AssignmentRole[];
  readonly description: string;
  readonly recommendations: readonly P10ConflictRecommendation[];
  readonly status: P10ConflictLifecycleStatus;
  readonly resolution: P10ConflictResolutionMetadata | null;
  readonly reopenReason: string | null;
  readonly provenance: P10ConflictProvenance;
  readonly supersedesConflictVersionId: P10ConflictVersionId | null;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly preservesOriginalEvidence: true;
  readonly autoAppliesMutation: false;
}

export interface P10ConflictTransitionInput {
  readonly record: P10AssignmentConflictRecord;
  readonly targetStatus: P10ConflictLifecycleStatus;
  readonly transitionedAtUtc: P10IsoUtcTimestamp;
  readonly transitionedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly resolution: P10ConflictResolutionMetadata | null;
  readonly reopenReason: string | null;
}

export interface P10ConflictDetectionResult {
  readonly detectedConflicts: readonly P10AssignmentConflictRecord[];
  readonly deduplicatedExistingIds: readonly P10ConflictId[];
  readonly totalEvaluatedAssignments: number;
  readonly autoAppliedChanges: 0;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10ConflictErrorCode {
  HostileInput = 'P10C_HOSTILE_INPUT',
  MalformedInput = 'P10C_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10C_UNSUPPORTED_CONTRACT_VERSION',
  InvalidConflictId = 'P10C_INVALID_CONFLICT_ID',
  CrossTenantReference = 'P10C_CROSS_TENANT_REFERENCE',
  ClassificationMismatch = 'P10C_CLASSIFICATION_MISMATCH',
  InvalidRecommendation = 'P10C_INVALID_RECOMMENDATION',
  AutoResolutionForbidden = 'P10C_AUTO_RESOLUTION_FORBIDDEN',
  InvalidLifecycleStatus = 'P10C_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10C_INVALID_LIFECYCLE_TRANSITION',
  InvalidResolutionMetadata = 'P10C_INVALID_RESOLUTION_METADATA',
  MissingReopenReason = 'P10C_MISSING_REOPEN_REASON',
  MissingProvenance = 'P10C_MISSING_PROVENANCE',
  HistoricalEvidenceTampered = 'P10C_HISTORICAL_EVIDENCE_TAMPERED',
  HistoricalRewriteForbidden = 'P10C_HISTORICAL_REWRITE_FORBIDDEN',
  VersionConflict = 'P10C_VERSION_CONFLICT',
  AiActorForbidden = 'P10C_AI_ACTOR_FORBIDDEN',
  InvalidTemporalWindow = 'P10C_INVALID_TEMPORAL_WINDOW',
  FoundationValidationFailed = 'P10C_FOUNDATION_VALIDATION_FAILED',
}

export interface P10ConflictError {
  readonly code: P10ConflictErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10ConflictResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10ConflictError[] };
