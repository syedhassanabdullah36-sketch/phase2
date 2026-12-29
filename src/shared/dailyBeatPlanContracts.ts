/**
 * P10.11 — Daily Beat Planning Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.10. Reuses `P10BeatPlanId` (`bpln_`) and `P10BeatStopId` (`bstp_`)
 * verbatim from P10.01.
 *
 * STRICT BOUNDARIES:
 * - Lifecycle foundation is strictly `DRAFT` and `VALIDATED` ONLY.
 * - Zero plan publication, controlled amendments, execution, or cancellation
 *   workflows (P10.12).
 * - Zero field visit lifecycle, GPS evidence, or offline synchronization.
 * - Zero route optimization or silent substitution of unavailable customers/employees.
 * - Zero DB schemas, migrations, persistence, HTTP APIs, mobile code, or background jobs.
 * - Zero edits to P10.01–P10.10, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  type P10BeatCustomerMembershipRecord,
  type P10BeatMembershipId,
  type P10BeatMembershipRelationshipType,
  type P10BeatMembershipVersionId,
  type P10BeatSequenceMode,
} from './beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  type P10BeatDefinitionRecord,
  type P10BeatVersionId,
} from './beatDefinitionContracts.ts';
import {
  P10_RECURRENCE_CONTRACT_VERSION,
  type P10DistributorCalendarId,
  type P10IsoDate,
  type P10RecurrenceRuleId,
  type P10RecurrenceRuleVersionId,
  type P10ScheduleOccurrence,
  type P10ScheduleOccurrenceId,
  type P10ScheduleTimezoneContext,
} from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  type P10CustomerReference,
} from './customerGeographyContracts.ts';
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
  type P10WorkforceCapacityProfileId,
  type P10WorkforceEligibilityRecord,
} from './workforceCapacityContracts.ts';

export const P10_DAILY_PLAN_CONTRACT_VERSION = 'p10.11.v1' as const;

export const P10_MAX_DAILY_PLAN_STOPS = 500 as const;
export const P10_MAX_STOP_SERVICE_MINUTES = 1_440 as const;
export const P10_MAX_DAILY_PLAN_TEXT_LENGTH = 500 as const;

// ---------------------------------------------------------------------------
// Branded P10.11 Identifiers (Reuses P10BeatPlanId & P10BeatStopId from P10.01)
// ---------------------------------------------------------------------------

declare const p10DailyPlanVersionIdBrand: unique symbol;
declare const p10SourceFingerprintBrand: unique symbol;

export type P10DailyPlanVersionId = string & { readonly [p10DailyPlanVersionIdBrand]: true };
export type P10SourceFingerprint = string & { readonly [p10SourceFingerprintBrand]: true };

export const P10_DAILY_PLAN_VERSION_ID_PREFIX = 'dplv_' as const;
export const P10_SOURCE_FINGERPRINT_PREFIX = 'sfp_' as const;

export const asP10DailyPlanVersionId = (v: string): P10DailyPlanVersionId =>
  v as P10DailyPlanVersionId;
export const asP10SourceFingerprint = (v: string): P10SourceFingerprint =>
  v as P10SourceFingerprint;

// ---------------------------------------------------------------------------
// Strict P10.11 Non-Claims
// ---------------------------------------------------------------------------

export interface P10DailyPlanNonClaims {
  readonly contractVersion: typeof P10_DAILY_PLAN_CONTRACT_VERSION;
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
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly ownsCustomerIdentity: false;
  readonly ownsEmployeeIdentity: false;
  readonly impliesActualVisitExecuted: false;
  readonly includesPublicationWorkflow: false;
  readonly includesControlledAmendments: false;
  readonly includesExecutionOrCancellationWorkflow: false;
  readonly includesFieldVisitLifecycleOrGps: false;
  readonly includesOfflineSync: false;
  readonly includesRouteOptimization: false;
  readonly silentlySubstitutesUnavailableEntities: false;
  readonly startsP1012OrLater: false;
}

export const P10_DAILY_PLAN_NON_CLAIMS: P10DailyPlanNonClaims = Object.freeze({
  contractVersion: P10_DAILY_PLAN_CONTRACT_VERSION,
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
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  ownsCustomerIdentity: false as const,
  ownsEmployeeIdentity: false as const,
  impliesActualVisitExecuted: false as const,
  includesPublicationWorkflow: false as const,
  includesControlledAmendments: false as const,
  includesExecutionOrCancellationWorkflow: false as const,
  includesFieldVisitLifecycleOrGps: false as const,
  includesOfflineSync: false as const,
  includesRouteOptimization: false as const,
  silentlySubstitutesUnavailableEntities: false as const,
  startsP1012OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Lifecycle Foundation (DRAFT and VALIDATED ONLY — P10.12 owns publication)
// ---------------------------------------------------------------------------

export type P10DailyPlanStatus = 'DRAFT' | 'VALIDATED';

export const P10_DAILY_PLAN_STATUSES: readonly P10DailyPlanStatus[] = Object.freeze([
  'DRAFT',
  'VALIDATED',
] as const);

export const P10_DAILY_PLAN_TRANSITIONS: Readonly<
  Record<P10DailyPlanStatus, readonly P10DailyPlanStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['VALIDATED'] as const),
  VALIDATED: Object.freeze(['DRAFT'] as const),
});

// ---------------------------------------------------------------------------
// Source Provenance, Stop Duration Estimates & Planned Stops
// ---------------------------------------------------------------------------

export interface P10DailyStopDurationEstimate {
  readonly membershipId: P10BeatMembershipId;
  readonly plannedServiceMinutes: number;
  readonly sourceRef: string;
}

export interface P10DailyBeatStop {
  readonly stopId: P10BeatStopId;
  readonly membershipId: P10BeatMembershipId;
  readonly membershipVersionId: P10BeatMembershipVersionId;
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly customerRef: P10CustomerReference;
  readonly relationshipType: P10BeatMembershipRelationshipType;
  readonly sequenceMode: P10BeatSequenceMode;
  readonly sequencePosition: number | null;
  readonly plannedServiceMinutes: number | null;
  readonly stopKind: 'PLANNED_STOP';
  readonly impliesActualVisitExecuted: false;
}

export interface P10DailyPlanSourceRefs {
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly beatVersionToken: P10VersionToken;
  readonly territoryId: P10TerritoryId;
  readonly occurrenceId: P10ScheduleOccurrenceId;
  readonly ruleId: P10RecurrenceRuleId;
  readonly ruleVersionId: P10RecurrenceRuleVersionId;
  readonly calendarId: P10DistributorCalendarId;
  readonly calendarVersionToken: P10VersionToken;
  readonly workforceAssignmentId: P10WorkforceAssignmentId;
  readonly workforceAssignmentVersionId: P10WorkforceAssignmentVersionId;
  readonly workforceVersionToken: P10VersionToken;
  readonly capacityProfileId: P10WorkforceCapacityProfileId;
  readonly capacityProfileVersionToken: P10VersionToken;
  readonly provenanceSourceRef: string;
}

export interface P10DailyBeatPlanRecord {
  readonly contractVersion: typeof P10_DAILY_PLAN_CONTRACT_VERSION;
  readonly planId: P10BeatPlanId;
  readonly planVersionId: P10DailyPlanVersionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly planningDate: P10IsoDate;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly sourceRefs: P10DailyPlanSourceRefs;
  readonly sourceFingerprint: P10SourceFingerprint;
  readonly status: P10DailyPlanStatus;
  readonly stops: readonly P10DailyBeatStop[];
  readonly totalPlannedStops: number;
  readonly totalEstimatedMinutes: number;
  readonly availableWorkingMinutes: number;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly createdByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly impliesActualVisitExecuted: false;
  readonly silentlySubstitutesUnavailableEntities: false;
  readonly preservesVersionHistory: true;
}

export interface P10DailyPlanConstructionInput {
  readonly planId: P10BeatPlanId;
  readonly planVersionId: P10DailyPlanVersionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly planningDate: P10IsoDate;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly beat: P10BeatDefinitionRecord;
  readonly occurrence: P10ScheduleOccurrence;
  readonly memberships: readonly P10BeatCustomerMembershipRecord[];
  readonly stopDurationEstimates?: readonly P10DailyStopDurationEstimate[];
  readonly workforceAssignment: P10WorkforceAssignmentRecord;
  readonly eligibility?: P10WorkforceEligibilityRecord;
  readonly availability: readonly P10WorkforceAvailabilityRecord[];
  readonly capacityProfile: P10WorkforceCapacityProfile;
  readonly territoryAssignment?: P10TerritoryAssignmentRecord;
  readonly targetStatus: P10DailyPlanStatus;
  readonly provenanceSourceRef: string;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly createdByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
}

export interface P10DailyPlanInvalidationResult {
  readonly invalidated: boolean;
  readonly previousStatus: P10DailyPlanStatus;
  readonly nextStatus: P10DailyPlanStatus;
  readonly expectedFingerprint: P10SourceFingerprint;
  readonly currentFingerprint: P10SourceFingerprint;
  readonly reason: string | null;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10DailyPlanErrorCode {
  HostileInput = 'P10DP_HOSTILE_INPUT',
  MalformedInput = 'P10DP_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10DP_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10DP_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10DP_CROSS_TENANT_REFERENCE',
  InvalidDate = 'P10DP_INVALID_DATE',
  InvalidTimezoneContext = 'P10DP_INVALID_TIMEZONE_CONTEXT',
  BeatIncompatible = 'P10DP_BEAT_INCOMPATIBLE',
  InvalidOccurrence = 'P10DP_INVALID_OCCURRENCE',
  InvalidMembership = 'P10DP_INVALID_MEMBERSHIP',
  DuplicateStop = 'P10DP_DUPLICATE_STOP',
  InvalidSequencePosition = 'P10DP_INVALID_SEQUENCE_POSITION',
  InvalidStopDuration = 'P10DP_INVALID_STOP_DURATION',
  WorkforceIncompatible = 'P10DP_WORKFORCE_INCOMPATIBLE',
  EmployeeUnavailable = 'P10DP_EMPLOYEE_UNAVAILABLE',
  CapacityOverallocated = 'P10DP_CAPACITY_OVERALLOCATED',
  DuplicatePlan = 'P10DP_DUPLICATE_PLAN',
  InvalidPlanStatus = 'P10DP_INVALID_PLAN_STATUS',
  SourceFingerprintMismatch = 'P10DP_SOURCE_FINGERPRINT_MISMATCH',
  VersionConflict = 'P10DP_VERSION_CONFLICT',
  AuthorityBoundaryViolation = 'P10DP_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10DP_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10DP_FOUNDATION_VALIDATION_FAILED',
}

export interface P10DailyPlanError {
  readonly code: P10DailyPlanErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10DailyPlanResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10DailyPlanError[] };
