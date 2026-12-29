/**
 * P10.12 — Published Plans & Controlled Amendments Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.11. Reuses `P10BeatPlanId` (`bpln_`), `P10BeatStopId` (`bstp_`),
 * `P10DailyPlanVersionId` (`dplv_`), and `P10SourceFingerprint` (`sfp_`).
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   mobile code, or background jobs.
 * - Zero field visit lifecycle, GPS evidence, or offline synchronization.
 * - Zero route optimization.
 * - Never treats publication or amendment as proof of actual customer visits
 *   or completed service.
 * - Never silently rewrites published history or mutates prior versions.
 * - Zero edits to P10.01–P10.11, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  type P10BeatCustomerMembershipRecord,
  type P10BeatMembershipId,
  type P10BeatSequenceMode,
} from './beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  type P10BeatDefinitionRecord,
} from './beatDefinitionContracts.ts';
import {
  P10_RECURRENCE_CONTRACT_VERSION,
  type P10IsoDate,
  type P10ScheduleTimezoneContext,
} from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import { P10_CUSTOMER_GEO_CONTRACT_VERSION } from './customerGeographyContracts.ts';
import {
  P10_DAILY_PLAN_CONTRACT_VERSION,
  type P10DailyBeatPlanRecord,
  type P10DailyBeatStop,
  type P10DailyPlanSourceRefs,
  type P10DailyPlanVersionId,
  type P10DailyStopDurationEstimate,
  type P10SourceFingerprint,
} from './dailyBeatPlanContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BeatPlanId,
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TraceContext,
  type P10VersionToken,
} from './fieldSalesFoundationContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10EmployeeAssignmentSubject,
  type P10TerritoryAssignmentRecord,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import {
  P10_WORKFORCE_CONTRACT_VERSION,
  type P10WorkforceAssignmentId,
  type P10WorkforceAssignmentRecord,
  type P10WorkforceAssignmentVersionId,
  type P10WorkforceAvailabilityRecord,
  type P10WorkforceCapacityProfile,
  type P10WorkforceEligibilityRecord,
} from './workforceCapacityContracts.ts';

export const P10_PUBLISHED_PLAN_CONTRACT_VERSION = 'p10.12.v1' as const;

export const P10_MAX_AMENDMENT_TEXT_LENGTH = 500 as const;
export const P10_MAX_AMENDMENT_REASON_CODE_LENGTH = 64 as const;
export const P10_MAX_HISTORY_ENTRIES = 1_000 as const;

// ---------------------------------------------------------------------------
// Branded P10.12 Identifiers
// ---------------------------------------------------------------------------

declare const p10PublishedPlanIdBrand: unique symbol;
declare const p10PublishedPlanVersionIdBrand: unique symbol;
declare const p10PlanAmendmentIdBrand: unique symbol;
declare const p10PublicationHistoryEntryIdBrand: unique symbol;

export type P10PublishedPlanId = string & { readonly [p10PublishedPlanIdBrand]: true };
export type P10PublishedPlanVersionId = string & {
  readonly [p10PublishedPlanVersionIdBrand]: true;
};
export type P10PlanAmendmentId = string & { readonly [p10PlanAmendmentIdBrand]: true };
export type P10PublicationHistoryEntryId = string & {
  readonly [p10PublicationHistoryEntryIdBrand]: true;
};

export const P10_PUBLISHED_PLAN_ID_PREFIX = 'ppln_' as const;
export const P10_PUBLISHED_PLAN_VERSION_ID_PREFIX = 'pplv_' as const;
export const P10_PLAN_AMENDMENT_ID_PREFIX = 'pamd_' as const;
export const P10_PUBLICATION_HISTORY_ENTRY_ID_PREFIX = 'pph_' as const;

export const asP10PublishedPlanId = (v: string): P10PublishedPlanId => v as P10PublishedPlanId;
export const asP10PublishedPlanVersionId = (v: string): P10PublishedPlanVersionId =>
  v as P10PublishedPlanVersionId;
export const asP10PlanAmendmentId = (v: string): P10PlanAmendmentId => v as P10PlanAmendmentId;
export const asP10PublicationHistoryEntryId = (v: string): P10PublicationHistoryEntryId =>
  v as P10PublicationHistoryEntryId;

// ---------------------------------------------------------------------------
// Strict P10.12 Non-Claims
// ---------------------------------------------------------------------------

export interface P10PublishedPlanNonClaims {
  readonly contractVersion: typeof P10_PUBLISHED_PLAN_CONTRACT_VERSION;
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
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly ownsCustomerIdentity: false;
  readonly ownsEmployeeIdentity: false;
  readonly impliesActualVisitExecuted: false;
  readonly impliesCompletedService: false;
  readonly includesFieldVisitLifecycleOrGps: false;
  readonly includesOfflineSync: false;
  readonly includesRouteOptimization: false;
  readonly silentlyRewritesPublishedHistory: false;
  readonly introducesNewGovernanceSubsystem: false;
  readonly startsP1013OrLater: false;
}

export const P10_PUBLISHED_PLAN_NON_CLAIMS: P10PublishedPlanNonClaims = Object.freeze({
  contractVersion: P10_PUBLISHED_PLAN_CONTRACT_VERSION,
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
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  ownsCustomerIdentity: false as const,
  ownsEmployeeIdentity: false as const,
  impliesActualVisitExecuted: false as const,
  impliesCompletedService: false as const,
  includesFieldVisitLifecycleOrGps: false as const,
  includesOfflineSync: false as const,
  includesRouteOptimization: false as const,
  silentlyRewritesPublishedHistory: false as const,
  introducesNewGovernanceSubsystem: false as const,
  startsP1013OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Publication Lifecycle (Closed-Set Deterministic Transitions)
// ---------------------------------------------------------------------------

export type P10PublishedPlanStatus =
  | 'PUBLISHED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'CANCELLED'
  | 'EXPIRED';

export const P10_PUBLISHED_PLAN_STATUSES: readonly P10PublishedPlanStatus[] = Object.freeze([
  'PUBLISHED',
  'IN_PROGRESS',
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'CANCELLED',
  'EXPIRED',
] as const);

export const P10_PUBLISHED_PLAN_TERMINAL_STATUSES: ReadonlySet<P10PublishedPlanStatus> =
  new Set<P10PublishedPlanStatus>([
    'COMPLETED',
    'PARTIALLY_COMPLETED',
    'CANCELLED',
    'EXPIRED',
  ]);

export const P10_PUBLISHED_PLAN_TRANSITIONS: Readonly<
  Record<P10PublishedPlanStatus, readonly P10PublishedPlanStatus[]>
> = Object.freeze({
  PUBLISHED: Object.freeze(['IN_PROGRESS', 'CANCELLED', 'EXPIRED'] as const),
  IN_PROGRESS: Object.freeze(['COMPLETED', 'PARTIALLY_COMPLETED', 'CANCELLED', 'EXPIRED'] as const),
  COMPLETED: Object.freeze([] as const),
  PARTIALLY_COMPLETED: Object.freeze([] as const),
  CANCELLED: Object.freeze([] as const),
  EXPIRED: Object.freeze([] as const),
});

export const P10_STATUSES_REQUIRING_REASON: ReadonlySet<P10PublishedPlanStatus> =
  new Set<P10PublishedPlanStatus>(['PARTIALLY_COMPLETED', 'CANCELLED', 'EXPIRED']);

// ---------------------------------------------------------------------------
// Audit & Append-Only History Contracts
// ---------------------------------------------------------------------------

export type P10PublicationHistoryEventKind =
  | 'PLAN_PUBLISHED'
  | 'LIFECYCLE_TRANSITION'
  | 'AMENDMENT_PROPOSED'
  | 'AMENDMENT_VALIDATED'
  | 'AMENDMENT_APPLIED'
  | 'AMENDMENT_REJECTED';

export interface P10PublicationHistoryEntry {
  readonly entryId: P10PublicationHistoryEntryId;
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly tenantId: TenantId;
  readonly eventKind: P10PublicationHistoryEventKind;
  readonly previousStatus: P10PublishedPlanStatus | null;
  readonly nextStatus: P10PublishedPlanStatus;
  readonly amendmentId: P10PlanAmendmentId | null;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly sourceRef: string;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly impliesActualVisitExecuted: false;
  readonly impliesCompletedService: false;
}

// ---------------------------------------------------------------------------
// Published Plan Record & Publication Input
// ---------------------------------------------------------------------------

export interface P10PublishedPlanRecord {
  readonly contractVersion: typeof P10_PUBLISHED_PLAN_CONTRACT_VERSION;
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly supersedesPublicationVersionId: P10PublishedPlanVersionId | null;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly planId: P10BeatPlanId;
  readonly originalPlanVersionId: P10DailyPlanVersionId;
  readonly planningDate: P10IsoDate;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly sourceRefs: P10DailyPlanSourceRefs;
  readonly originalSourceFingerprint: P10SourceFingerprint;
  readonly currentFingerprint: P10SourceFingerprint;
  readonly status: P10PublishedPlanStatus;
  readonly stops: readonly P10DailyBeatStop[];
  readonly totalPlannedStops: number;
  readonly totalEstimatedMinutes: number;
  readonly availableWorkingMinutes: number;
  readonly publishedAtUtc: P10IsoUtcTimestamp;
  readonly publishedByActorId: ActorId;
  readonly lifecycleChangedAtUtc: P10IsoUtcTimestamp;
  readonly lifecycleChangedByActorId: ActorId;
  readonly lifecycleReason: string | null;
  readonly actorKind: ActorKind;
  readonly provenanceSourceRef: string;
  readonly appliedAmendmentIds: readonly P10PlanAmendmentId[];
  readonly history: readonly P10PublicationHistoryEntry[];
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly impliesActualVisitExecuted: false;
  readonly impliesCompletedService: false;
  readonly preservesOriginalPublication: true;
  readonly preservesPublicationHistory: true;
}

export interface P10PublishDailyPlanInput {
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly historyEntryId: P10PublicationHistoryEntryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly plan: P10DailyBeatPlanRecord;
  readonly currentSourceFingerprint: P10SourceFingerprint;
  readonly publishedAtUtc: P10IsoUtcTimestamp;
  readonly publishedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly provenanceSourceRef: string;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
}

export interface P10PublishedPlanTransitionInput {
  readonly publication: P10PublishedPlanRecord;
  readonly newPublicationVersionId: P10PublishedPlanVersionId;
  readonly historyEntryId: P10PublicationHistoryEntryId;
  readonly targetStatus: P10PublishedPlanStatus;
  readonly expectedAggregateVersion: number;
  readonly expectedVersionToken: P10VersionToken;
  readonly newVersionToken: P10VersionToken;
  readonly transitionedAtUtc: P10IsoUtcTimestamp;
  readonly transitionedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly sourceRef: string;
}

// ---------------------------------------------------------------------------
// Controlled Amendments
// ---------------------------------------------------------------------------

export type P10PlanAmendmentStatus = 'PROPOSED' | 'VALIDATED' | 'APPLIED' | 'REJECTED';

export const P10_PLAN_AMENDMENT_STATUSES: readonly P10PlanAmendmentStatus[] = Object.freeze([
  'PROPOSED',
  'VALIDATED',
  'APPLIED',
  'REJECTED',
] as const);

export type P10PlanAmendmentType =
  | 'STOP_ADD'
  | 'STOP_REMOVE'
  | 'STOP_RESEQUENCE'
  | 'WORKFORCE_REASSIGN';

export const P10_PLAN_AMENDMENT_TYPES: readonly P10PlanAmendmentType[] = Object.freeze([
  'STOP_ADD',
  'STOP_REMOVE',
  'STOP_RESEQUENCE',
  'WORKFORCE_REASSIGN',
] as const);

export interface P10PlanAmendmentStateSnapshot {
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly workforceAssignmentId: P10WorkforceAssignmentId;
  readonly workforceAssignmentVersionId: P10WorkforceAssignmentVersionId;
  readonly workforceVersionToken: P10VersionToken;
  readonly stops: readonly P10DailyBeatStop[];
  readonly totalPlannedStops: number;
  readonly totalEstimatedMinutes: number;
  readonly availableWorkingMinutes: number;
  readonly fingerprint: P10SourceFingerprint;
}

export interface P10StopAddAmendmentPayload {
  readonly kind: 'STOP_ADD';
  readonly membership: P10BeatCustomerMembershipRecord;
  readonly durationEstimate?: P10DailyStopDurationEstimate;
  readonly beat: P10BeatDefinitionRecord;
  readonly availability: readonly P10WorkforceAvailabilityRecord[];
  readonly capacityProfile: P10WorkforceCapacityProfile;
}

export interface P10StopRemoveAmendmentPayload {
  readonly kind: 'STOP_REMOVE';
  readonly membershipId: P10BeatMembershipId;
}

export interface P10StopResequenceAmendmentPayload {
  readonly kind: 'STOP_RESEQUENCE';
  readonly membershipId: P10BeatMembershipId;
  readonly newSequenceMode: P10BeatSequenceMode;
  readonly newSequencePosition: number | null;
}

export interface P10WorkforceReassignAmendmentPayload {
  readonly kind: 'WORKFORCE_REASSIGN';
  readonly newWorkforceAssignment: P10WorkforceAssignmentRecord;
  readonly beat: P10BeatDefinitionRecord;
  readonly eligibility?: P10WorkforceEligibilityRecord;
  readonly territoryAssignment?: P10TerritoryAssignmentRecord;
  readonly availability: readonly P10WorkforceAvailabilityRecord[];
  readonly capacityProfile: P10WorkforceCapacityProfile;
}

export type P10PlanAmendmentPayload =
  | P10StopAddAmendmentPayload
  | P10StopRemoveAmendmentPayload
  | P10StopResequenceAmendmentPayload
  | P10WorkforceReassignAmendmentPayload;

export interface P10PlanAmendmentRecord {
  readonly contractVersion: typeof P10_PUBLISHED_PLAN_CONTRACT_VERSION;
  readonly amendmentId: P10PlanAmendmentId;
  readonly publicationId: P10PublishedPlanId;
  readonly basePublicationVersionId: P10PublishedPlanVersionId;
  readonly resultingPublicationVersionId: P10PublishedPlanVersionId | null;
  readonly expectedAggregateVersion: number;
  readonly expectedVersionToken: P10VersionToken;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly amendmentType: P10PlanAmendmentType;
  readonly amendmentStatus: P10PlanAmendmentStatus;
  readonly effectiveDate: P10IsoDate;
  readonly reasonCode: string;
  readonly reason: string;
  readonly sourceRef: string;
  readonly requestedAtUtc: P10IsoUtcTimestamp;
  readonly requestedByActorId: ActorId;
  readonly validatedAtUtc: P10IsoUtcTimestamp | null;
  readonly appliedAtUtc: P10IsoUtcTimestamp | null;
  readonly rejectionReason: string | null;
  readonly actorKind: ActorKind;
  readonly beforeState: P10PlanAmendmentStateSnapshot;
  readonly afterState: P10PlanAmendmentStateSnapshot | null;
  readonly payload: P10PlanAmendmentPayload;
  readonly preservesOriginalPublication: true;
  readonly preservesHistoricalVersions: true;
  readonly impliesActualVisitExecuted: false;
  readonly impliesCompletedService: false;
}

export interface P10ApplyAmendmentInput {
  readonly publication: P10PublishedPlanRecord;
  readonly amendmentId: P10PlanAmendmentId;
  readonly newPublicationVersionId: P10PublishedPlanVersionId;
  readonly historyEntryId: P10PublicationHistoryEntryId;
  readonly expectedAggregateVersion: number;
  readonly expectedVersionToken: P10VersionToken;
  readonly newVersionToken: P10VersionToken;
  readonly effectiveDate: P10IsoDate;
  /** Optional caller-supplied reference date to detect retroactive changes without wall-clock access. */
  readonly asOfDate?: P10IsoDate;
  readonly reasonCode: string;
  readonly reason: string;
  readonly sourceRef: string;
  readonly requestedAtUtc: P10IsoUtcTimestamp;
  readonly appliedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly payload: P10PlanAmendmentPayload;
}

export interface P10ApplyAmendmentOutput {
  readonly publication: P10PublishedPlanRecord;
  readonly amendment: P10PlanAmendmentRecord;
}

export interface P10AmendmentConflict {
  readonly amendmentIdA: P10PlanAmendmentId;
  readonly amendmentIdB: P10PlanAmendmentId;
  readonly conflictKind:
    | 'DUPLICATE_AMENDMENT_ID'
    | 'CONCURRENT_WORKFORCE_REASSIGN'
    | 'OVERLAPPING_MEMBERSHIP_CHANGE'
    | 'DUPLICATE_TARGET_SEQUENCE'
    | 'DUPLICATE_CUSTOMER_ADD';
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10PublishedPlanErrorCode {
  HostileInput = 'P10PP_HOSTILE_INPUT',
  MalformedInput = 'P10PP_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10PP_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10PP_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10PP_CROSS_TENANT_REFERENCE',
  PlanNotValidated = 'P10PP_PLAN_NOT_VALIDATED',
  StaleSourceVersion = 'P10PP_STALE_SOURCE_VERSION',
  DuplicatePublication = 'P10PP_DUPLICATE_PUBLICATION',
  InvalidLifecycleStatus = 'P10PP_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10PP_INVALID_LIFECYCLE_TRANSITION',
  MissingLifecycleReason = 'P10PP_MISSING_LIFECYCLE_REASON',
  TerminalPublicationLocked = 'P10PP_TERMINAL_PUBLICATION_LOCKED',
  InvalidAmendmentType = 'P10PP_INVALID_AMENDMENT_TYPE',
  InvalidAmendmentStatus = 'P10PP_INVALID_AMENDMENT_STATUS',
  DuplicateAmendment = 'P10PP_DUPLICATE_AMENDMENT',
  ConflictingAmendment = 'P10PP_CONFLICTING_AMENDMENT',
  InvalidStopChange = 'P10PP_INVALID_STOP_CHANGE',
  InvalidSequencePosition = 'P10PP_INVALID_SEQUENCE_POSITION',
  WorkforceIncompatible = 'P10PP_WORKFORCE_INCOMPATIBLE',
  EmployeeUnavailable = 'P10PP_EMPLOYEE_UNAVAILABLE',
  CapacityOverallocated = 'P10PP_CAPACITY_OVERALLOCATED',
  RetroactiveAmendmentForbidden = 'P10PP_RETROACTIVE_AMENDMENT_FORBIDDEN',
  HistoricalMutationForbidden = 'P10PP_HISTORICAL_MUTATION_FORBIDDEN',
  StaleConcurrency = 'P10PP_STALE_CONCURRENCY',
  VersionConflict = 'P10PP_VERSION_CONFLICT',
  MissingProvenance = 'P10PP_MISSING_PROVENANCE',
  AuthorityBoundaryViolation = 'P10PP_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10PP_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10PP_FOUNDATION_VALIDATION_FAILED',
}

export interface P10PublishedPlanError {
  readonly code: P10PublishedPlanErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10PublishedPlanResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10PublishedPlanError[] };
