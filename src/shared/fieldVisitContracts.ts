/**
 * P10.13 — Field Visit Lifecycle Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.12 for actual field visits against published daily Beat plans.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   mobile code, or background jobs.
 * - Zero GPS evidence or location verification (P10.14).
 * - Zero offline synchronization (P10.15).
 * - Zero route optimization.
 * - Never treats planned stops as actual visits.
 * - Never assumes a completed visit means an order was placed.
 * - Never creates P6 orders or P9 van-sales transactions.
 * - Never silently converts missing evidence into successful service.
 * - Zero edits to P10.01–P10.12, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  type P10BeatMembershipId,
  type P10BeatSequenceMode,
} from './beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  type P10BeatVersionId,
} from './beatDefinitionContracts.ts';
import {
  P10_RECURRENCE_CONTRACT_VERSION,
  type P10IsoDate,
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
  type P10SourceFingerprint,
} from './dailyBeatPlanContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BeatId,
  type P10BeatPlanId,
  type P10BeatStopId,
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TraceContext,
  type P10VersionToken,
} from './fieldSalesFoundationContracts.ts';
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  type P10PlanAmendmentRecord,
  type P10PublishedPlanId,
  type P10PublishedPlanRecord,
  type P10PublishedPlanVersionId,
} from './publishedBeatPlanContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10EmployeeAssignmentSubject,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import {
  P10_WORKFORCE_CONTRACT_VERSION,
  type P10WorkforceAssignmentId,
  type P10WorkforceAssignmentVersionId,
} from './workforceCapacityContracts.ts';

export const P10_FIELD_VISIT_CONTRACT_VERSION = 'p10.13.v1' as const;

export const P10_MAX_VISIT_TEXT_LENGTH = 500 as const;
export const P10_MAX_VISIT_REASON_CODE_LENGTH = 64 as const;
export const P10_MAX_VISIT_EVENTS = 250 as const;

// ---------------------------------------------------------------------------
// Branded P10.13 Identifiers
// ---------------------------------------------------------------------------

declare const p10FieldVisitIdBrand: unique symbol;
declare const p10FieldVisitVersionIdBrand: unique symbol;
declare const p10VisitEventIdBrand: unique symbol;
declare const p10VisitOutcomeIdBrand: unique symbol;

export type P10FieldVisitId = string & { readonly [p10FieldVisitIdBrand]: true };
export type P10FieldVisitVersionId = string & { readonly [p10FieldVisitVersionIdBrand]: true };
export type P10VisitEventId = string & { readonly [p10VisitEventIdBrand]: true };
export type P10VisitOutcomeId = string & { readonly [p10VisitOutcomeIdBrand]: true };

export const P10_FIELD_VISIT_ID_PREFIX = 'fvst_' as const;
export const P10_FIELD_VISIT_VERSION_ID_PREFIX = 'fvsv_' as const;
export const P10_VISIT_EVENT_ID_PREFIX = 'fvev_' as const;
export const P10_VISIT_OUTCOME_ID_PREFIX = 'fvot_' as const;

export const asP10FieldVisitId = (v: string): P10FieldVisitId => v as P10FieldVisitId;
export const asP10FieldVisitVersionId = (v: string): P10FieldVisitVersionId =>
  v as P10FieldVisitVersionId;
export const asP10VisitEventId = (v: string): P10VisitEventId => v as P10VisitEventId;
export const asP10VisitOutcomeId = (v: string): P10VisitOutcomeId => v as P10VisitOutcomeId;

// ---------------------------------------------------------------------------
// Strict P10.13 Non-Claims
// ---------------------------------------------------------------------------

export interface P10FieldVisitNonClaims {
  readonly contractVersion: typeof P10_FIELD_VISIT_CONTRACT_VERSION;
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
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly ownsCustomerIdentity: false;
  readonly ownsEmployeeIdentity: false;
  readonly createsP6Orders: false;
  readonly createsP9Transactions: false;
  readonly treatsPlannedStopAsActualVisit: false;
  readonly assumesCompletedVisitMeansOrderPlaced: false;
  readonly silentlyConvertsMissingEvidenceToSuccess: false;
  readonly includesGpsOrLocationVerification: false;
  readonly includesOfflineSync: false;
  readonly includesRouteOptimization: false;
  readonly introducesNewGovernanceSubsystem: false;
  readonly startsP1014OrLater: false;
}

export const P10_FIELD_VISIT_NON_CLAIMS: P10FieldVisitNonClaims = Object.freeze({
  contractVersion: P10_FIELD_VISIT_CONTRACT_VERSION,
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
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  ownsCustomerIdentity: false as const,
  ownsEmployeeIdentity: false as const,
  createsP6Orders: false as const,
  createsP9Transactions: false as const,
  treatsPlannedStopAsActualVisit: false as const,
  assumesCompletedVisitMeansOrderPlaced: false as const,
  silentlyConvertsMissingEvidenceToSuccess: false as const,
  includesGpsOrLocationVerification: false as const,
  includesOfflineSync: false as const,
  includesRouteOptimization: false as const,
  introducesNewGovernanceSubsystem: false as const,
  startsP1014OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Visit Lifecycle (Closed-Set Deterministic Transitions)
// ---------------------------------------------------------------------------

export type P10FieldVisitStatus =
  | 'PLANNED'
  | 'ARRIVAL_RECORDED'
  | 'IN_PROGRESS'
  | 'OUTCOME_RECORDED'
  | 'COMPLETED'
  | 'MISSED'
  | 'CANCELLED'
  | 'ABANDONED'
  | 'REQUIRES_REVIEW';

export const P10_FIELD_VISIT_STATUSES: readonly P10FieldVisitStatus[] = Object.freeze([
  'PLANNED',
  'ARRIVAL_RECORDED',
  'IN_PROGRESS',
  'OUTCOME_RECORDED',
  'COMPLETED',
  'MISSED',
  'CANCELLED',
  'ABANDONED',
  'REQUIRES_REVIEW',
] as const);

export const P10_FIELD_VISIT_TERMINAL_STATUSES: ReadonlySet<P10FieldVisitStatus> =
  new Set<P10FieldVisitStatus>(['COMPLETED', 'MISSED', 'CANCELLED', 'ABANDONED']);

export const P10_FIELD_VISIT_TRANSITIONS: Readonly<
  Record<P10FieldVisitStatus, readonly P10FieldVisitStatus[]>
> = Object.freeze({
  PLANNED: Object.freeze(['ARRIVAL_RECORDED', 'MISSED', 'CANCELLED', 'REQUIRES_REVIEW'] as const),
  ARRIVAL_RECORDED: Object.freeze([
    'IN_PROGRESS',
    'ABANDONED',
    'CANCELLED',
    'REQUIRES_REVIEW',
  ] as const),
  IN_PROGRESS: Object.freeze([
    'OUTCOME_RECORDED',
    'ABANDONED',
    'CANCELLED',
    'REQUIRES_REVIEW',
  ] as const),
  OUTCOME_RECORDED: Object.freeze(['COMPLETED', 'REQUIRES_REVIEW'] as const),
  REQUIRES_REVIEW: Object.freeze(['COMPLETED', 'MISSED', 'CANCELLED', 'ABANDONED'] as const),
  COMPLETED: Object.freeze([] as const),
  MISSED: Object.freeze([] as const),
  CANCELLED: Object.freeze([] as const),
  ABANDONED: Object.freeze([] as const),
});

export const P10_VISIT_STATUSES_REQUIRING_REASON: ReadonlySet<P10FieldVisitStatus> =
  new Set<P10FieldVisitStatus>(['MISSED', 'CANCELLED', 'ABANDONED', 'REQUIRES_REVIEW']);

// ---------------------------------------------------------------------------
// Visit Outcomes (No P6 Orders or P9 Transactions Created)
// ---------------------------------------------------------------------------

export type P10VisitOutcomeCategory =
  | 'SERVICED_ORDER_PLACED'
  | 'SERVICED_NO_ORDER'
  | 'SERVICED_COLLECTION_OR_FOLLOWUP'
  | 'CUSTOMER_UNAVAILABLE'
  | 'SHOP_CLOSED'
  | 'REFUSED_SERVICE'
  | 'PARTIAL_SERVICING'
  | 'OTHER_DOCUMENTED';

export const P10_VISIT_OUTCOME_CATEGORIES: readonly P10VisitOutcomeCategory[] = Object.freeze([
  'SERVICED_ORDER_PLACED',
  'SERVICED_NO_ORDER',
  'SERVICED_COLLECTION_OR_FOLLOWUP',
  'CUSTOMER_UNAVAILABLE',
  'SHOP_CLOSED',
  'REFUSED_SERVICE',
  'PARTIAL_SERVICING',
  'OTHER_DOCUMENTED',
] as const);

export interface P10VisitOutcomeRecord {
  readonly outcomeId: P10VisitOutcomeId;
  readonly category: P10VisitOutcomeCategory;
  readonly impliesOrderPlaced: boolean;
  /** Optional read-only external reference (e.g., P6 order ref); never creates orders. */
  readonly externalOrderRef: string | null;
  readonly reasonCode: string | null;
  readonly notes: string | null;
  readonly sourceRef: string;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly createsP6Order: false;
  readonly createsP9Transaction: false;
}

// ---------------------------------------------------------------------------
// Timing & Append-Only Lifecycle Events (Event Time vs Recording Time)
// ---------------------------------------------------------------------------

export interface P10VisitLifecycleEvent {
  readonly eventId: P10VisitEventId;
  readonly visitId: P10FieldVisitId;
  readonly visitVersionId: P10FieldVisitVersionId;
  readonly tenantId: TenantId;
  readonly previousStatus: P10FieldVisitStatus | null;
  readonly nextStatus: P10FieldVisitStatus;
  readonly eventOccurredAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly isDelayedRecording: boolean;
  readonly delayReason: string | null;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly sourceRef: string;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly outcomeId: P10VisitOutcomeId | null;
}

// ---------------------------------------------------------------------------
// Plan Reference Snapshot & Core Visit Record
// ---------------------------------------------------------------------------

export interface P10VisitPlanReference {
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly planId: P10BeatPlanId;
  readonly originalPlanVersionId: P10DailyPlanVersionId;
  readonly originalSourceFingerprint: P10SourceFingerprint;
  readonly stopId: P10BeatStopId;
  readonly membershipId: P10BeatMembershipId;
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly territoryId: P10TerritoryId;
  readonly planningDate: P10IsoDate;
  readonly sequenceModeAtCapture: P10BeatSequenceMode;
  readonly sequencePositionAtCapture: number | null;
  readonly workforceAssignmentId: P10WorkforceAssignmentId;
  readonly workforceAssignmentVersionId: P10WorkforceAssignmentVersionId;
}

export interface P10FieldVisitRecord {
  readonly contractVersion: typeof P10_FIELD_VISIT_CONTRACT_VERSION;
  readonly visitId: P10FieldVisitId;
  readonly visitVersionId: P10FieldVisitVersionId;
  readonly supersedesVisitVersionId: P10FieldVisitVersionId | null;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly planRef: P10VisitPlanReference;
  readonly customerRef: P10CustomerReference;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly status: P10FieldVisitStatus;
  readonly outcome: P10VisitOutcomeRecord | null;
  readonly arrivalEventAtUtc: P10IsoUtcTimestamp | null;
  readonly serviceStartedAtUtc: P10IsoUtcTimestamp | null;
  readonly outcomeRecordedAtUtc: P10IsoUtcTimestamp | null;
  readonly completedAtUtc: P10IsoUtcTimestamp | null;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly createdByActorId: ActorId;
  readonly lastEventOccurredAtUtc: P10IsoUtcTimestamp;
  readonly lastRecordedAtUtc: P10IsoUtcTimestamp;
  readonly actorKind: ActorKind;
  readonly provenanceSourceRef: string;
  readonly events: readonly P10VisitLifecycleEvent[];
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly createsP6Order: false;
  readonly createsP9Transaction: false;
  readonly preservesPlanProvenance: true;
  readonly preservesLifecycleHistory: true;
  readonly includesGpsEvidence: false;
  readonly includesOfflineSync: false;
}

export interface P10CreateFieldVisitInput {
  readonly visitId: P10FieldVisitId;
  readonly visitVersionId: P10FieldVisitVersionId;
  readonly initialEventId: P10VisitEventId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly publication: P10PublishedPlanRecord;
  readonly stopId: P10BeatStopId;
  readonly customerRef: P10CustomerReference;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly eventOccurredAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly delayReason?: string | null;
  readonly provenanceSourceRef: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
}

export interface P10FieldVisitTransitionInput {
  readonly visit: P10FieldVisitRecord;
  readonly newVisitVersionId: P10FieldVisitVersionId;
  readonly eventId: P10VisitEventId;
  readonly targetStatus: P10FieldVisitStatus;
  readonly expectedAggregateVersion: number;
  readonly expectedVersionToken: P10VersionToken;
  readonly newVersionToken: P10VersionToken;
  readonly eventOccurredAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly delayReason?: string | null;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly sourceRef: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly outcome?: P10VisitOutcomeRecord;
}

// ---------------------------------------------------------------------------
// Plan Reconciliation Results
// ---------------------------------------------------------------------------

export type P10VisitPlanReconciliationStatus =
  | 'MATCHED_CURRENT_STOP'
  | 'STOP_REMOVED_BY_AMENDMENT'
  | 'EMPLOYEE_REASSIGNED_BY_AMENDMENT'
  | 'STOP_RESEQUENCED_BY_AMENDMENT'
  | 'UNKNOWN_STOP_REFERENCE';

export interface P10VisitPlanReconciliationResult {
  readonly compatible: boolean;
  readonly reconciliationStatus: P10VisitPlanReconciliationStatus;
  readonly visitId: P10FieldVisitId;
  readonly publicationId: P10PublishedPlanId;
  readonly stopId: P10BeatStopId;
  readonly currentPublicationVersionId: P10PublishedPlanVersionId;
  readonly notes: string;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10FieldVisitErrorCode {
  HostileInput = 'P10FV_HOSTILE_INPUT',
  MalformedInput = 'P10FV_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10FV_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10FV_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10FV_CROSS_TENANT_REFERENCE',
  InvalidPlanReference = 'P10FV_INVALID_PLAN_REFERENCE',
  UnpublishedPlan = 'P10FV_UNPUBLISHED_PLAN',
  CustomerMismatch = 'P10FV_CUSTOMER_MISMATCH',
  EmployeeMismatch = 'P10FV_EMPLOYEE_MISMATCH',
  BeatMismatch = 'P10FV_BEAT_MISMATCH',
  StopNotFound = 'P10FV_STOP_NOT_FOUND',
  DuplicateVisit = 'P10FV_DUPLICATE_VISIT',
  DuplicateEvent = 'P10FV_DUPLICATE_EVENT',
  InvalidLifecycleStatus = 'P10FV_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10FV_INVALID_LIFECYCLE_TRANSITION',
  TerminalVisitLocked = 'P10FV_TERMINAL_VISIT_LOCKED',
  MissingLifecycleReason = 'P10FV_MISSING_LIFECYCLE_REASON',
  MissingOutcome = 'P10FV_MISSING_OUTCOME',
  InvalidOutcome = 'P10FV_INVALID_OUTCOME',
  TimestampContradiction = 'P10FV_TIMESTAMP_CONTRADICTION',
  MissingDelayReason = 'P10FV_MISSING_DELAY_REASON',
  InvalidTimezoneContext = 'P10FV_INVALID_TIMEZONE_CONTEXT',
  HistoricalMutationForbidden = 'P10FV_HISTORICAL_MUTATION_FORBIDDEN',
  StaleConcurrency = 'P10FV_STALE_CONCURRENCY',
  VersionConflict = 'P10FV_VERSION_CONFLICT',
  MissingProvenance = 'P10FV_MISSING_PROVENANCE',
  AuthorityBoundaryViolation = 'P10FV_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10FV_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10FV_FOUNDATION_VALIDATION_FAILED',
}

export interface P10FieldVisitError {
  readonly code: P10FieldVisitErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10FieldVisitResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10FieldVisitError[] };

export interface P10VisitReconciliationContext {
  readonly amendments?: readonly P10PlanAmendmentRecord[];
  readonly priorPublications?: readonly P10PublishedPlanRecord[];
}
