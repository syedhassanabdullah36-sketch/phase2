/**
 * P10.10 — Workforce Capacity & Assignment Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.09.
 *
 * STRICT BOUNDARIES:
 * - P11 remains authoritative for employee identity, employment status, and
 *   employee lifecycle. No canonical P11 contract module or P5 `EmployeeId`
 *   exists in this repo snapshot; reuses P10.05's `P10EmployeeAssignmentSubject`
 *   verbatim without inventing missing P11 attributes.
 * - Distinguishes eligibility, assignment, estimated workload, and completed work.
 * - Zero assumed universal working hours, weekly closures, holidays, or capacity thresholds.
 * - Zero daily execution planning (P10.11/P10.12), field visits, GPS, or route optimization.
 * - Zero DB schemas, migrations, persistence, HTTP APIs, mobile code, or background jobs.
 * - Zero edits to P10.01–P10.09, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import { P10_BEAT_MEMBERSHIP_CONTRACT_VERSION } from './beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  type P10BeatAmendmentMetadata,
  type P10BeatDefinitionRecord,
  type P10BeatVersionId,
} from './beatDefinitionContracts.ts';
import {
  P10_RECURRENCE_CONTRACT_VERSION,
  type P10EffectiveDateWindow,
  type P10IsoDate,
  type P10ScheduleTimezoneContext,
} from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import { P10_CUSTOMER_GEO_CONTRACT_VERSION } from './customerGeographyContracts.ts';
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
  type P10VersionToken,
} from './fieldSalesFoundationContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10AssignmentClassification,
  type P10AssignmentTerritoryRef,
  type P10EmployeeAssignmentRole,
  type P10EmployeeAssignmentSubject,
  type P10TerritoryAssignmentId,
  type P10TerritoryAssignmentRecord,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  type P10TerritoryRecord,
} from './territoryHierarchyContracts.ts';

export const P10_WORKFORCE_CONTRACT_VERSION = 'p10.10.v1' as const;

export const P10_MAX_WORKFORCE_TEXT_LENGTH = 500 as const;
export const P10_MAX_MINUTES_PER_DAY = 1_440 as const;
export const P10_MAX_DAILY_STOPS_LIMIT = 5_000 as const;
export const P10_MAX_DAILY_BEATS_LIMIT = 200 as const;
export const P10_MAX_CONCURRENT_ASSIGNMENTS_LIMIT = 500 as const;

// ---------------------------------------------------------------------------
// Branded P10.10 Identifiers
// ---------------------------------------------------------------------------

declare const p10WorkforceEligibilityIdBrand: unique symbol;
declare const p10WorkforceAvailabilityIdBrand: unique symbol;
declare const p10WorkforceCapacityProfileIdBrand: unique symbol;
declare const p10WorkforceAssignmentIdBrand: unique symbol;
declare const p10WorkforceAssignmentVersionIdBrand: unique symbol;

export type P10WorkforceEligibilityId = string & {
  readonly [p10WorkforceEligibilityIdBrand]: true;
};
export type P10WorkforceAvailabilityId = string & {
  readonly [p10WorkforceAvailabilityIdBrand]: true;
};
export type P10WorkforceCapacityProfileId = string & {
  readonly [p10WorkforceCapacityProfileIdBrand]: true;
};
export type P10WorkforceAssignmentId = string & {
  readonly [p10WorkforceAssignmentIdBrand]: true;
};
export type P10WorkforceAssignmentVersionId = string & {
  readonly [p10WorkforceAssignmentVersionIdBrand]: true;
};

export const P10_WORKFORCE_ELIGIBILITY_ID_PREFIX = 'welg_' as const;
export const P10_WORKFORCE_AVAILABILITY_ID_PREFIX = 'wavl_' as const;
export const P10_WORKFORCE_CAPACITY_PROFILE_ID_PREFIX = 'wcap_' as const;
export const P10_WORKFORCE_ASSIGNMENT_ID_PREFIX = 'wasg_' as const;
export const P10_WORKFORCE_ASSIGNMENT_VERSION_ID_PREFIX = 'wasv_' as const;

export const asP10WorkforceEligibilityId = (v: string): P10WorkforceEligibilityId =>
  v as P10WorkforceEligibilityId;
export const asP10WorkforceAvailabilityId = (v: string): P10WorkforceAvailabilityId =>
  v as P10WorkforceAvailabilityId;
export const asP10WorkforceCapacityProfileId = (v: string): P10WorkforceCapacityProfileId =>
  v as P10WorkforceCapacityProfileId;
export const asP10WorkforceAssignmentId = (v: string): P10WorkforceAssignmentId =>
  v as P10WorkforceAssignmentId;
export const asP10WorkforceAssignmentVersionId = (v: string): P10WorkforceAssignmentVersionId =>
  v as P10WorkforceAssignmentVersionId;

// ---------------------------------------------------------------------------
// Strict P10.10 Non-Claims
// ---------------------------------------------------------------------------

export interface P10WorkforceNonClaims {
  readonly contractVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly assignmentVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly conflictVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly beatVersion: typeof P10_BEAT_CONTRACT_VERSION;
  readonly beatMembershipVersion: typeof P10_BEAT_MEMBERSHIP_CONTRACT_VERSION;
  readonly recurrenceVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly ownsEmployeeIdentity: false;
  readonly verifiesLiveEmploymentStatus: false;
  readonly hasCanonicalP11ContractInRepo: false;
  readonly hasCanonicalP5EmployeeId: false;
  readonly assumesUniversalWorkingHours: false;
  readonly assumesUniversalClosuresOrHolidays: false;
  readonly inventsCapacityThresholds: false;
  readonly distinguishesEstimatedFromCompletedWork: true;
  readonly includesDailyExecutionPlanning: false;
  readonly includesFieldVisitsGpsOrRouting: false;
  readonly startsP1011OrLater: false;
}

export const P10_WORKFORCE_NON_CLAIMS: P10WorkforceNonClaims = Object.freeze({
  contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  assignmentVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
  conflictVersion: P10_CONFLICT_CONTRACT_VERSION,
  beatVersion: P10_BEAT_CONTRACT_VERSION,
  beatMembershipVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  recurrenceVersion: P10_RECURRENCE_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  ownsEmployeeIdentity: false as const,
  verifiesLiveEmploymentStatus: false as const,
  hasCanonicalP11ContractInRepo: false as const,
  hasCanonicalP5EmployeeId: false as const,
  assumesUniversalWorkingHours: false as const,
  assumesUniversalClosuresOrHolidays: false as const,
  inventsCapacityThresholds: false as const,
  distinguishesEstimatedFromCompletedWork: true as const,
  includesDailyExecutionPlanning: false as const,
  includesFieldVisitsGpsOrRouting: false as const,
  startsP1011OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Eligibility Contracts (Distinct From Assignment & Completed Service)
// ---------------------------------------------------------------------------

export type P10WorkforceScopeKind = 'TERRITORY' | 'BEAT';

export type P10WorkforceEligibilityStatus = 'ELIGIBLE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED';

export const P10_WORKFORCE_ELIGIBILITY_STATUSES: readonly P10WorkforceEligibilityStatus[] =
  Object.freeze(['ELIGIBLE', 'SUSPENDED', 'EXPIRED', 'REVOKED'] as const);

export interface P10WorkforceEligibilityRecord {
  readonly contractVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
  readonly eligibilityId: P10WorkforceEligibilityId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly scopeKind: P10WorkforceScopeKind;
  readonly territoryId: P10TerritoryId;
  readonly beatId: P10BeatId | null;
  readonly beatVersionId: P10BeatVersionId | null;
  readonly eligibilityStatus: P10WorkforceEligibilityStatus;
  readonly effectiveWindow: P10EffectiveDateWindow;
  readonly p11AuthorityRef: P10ExternalEntityRef;
  readonly isEligibilityOnlyNotAssignment: true;
  readonly impliesCompletedService: false;
}

// ---------------------------------------------------------------------------
// Availability Contracts (Explicit Dates, Times & Timezone Context)
// ---------------------------------------------------------------------------

export type P10WorkforceAvailabilityKind =
  | 'WORKING'
  | 'LEAVE'
  | 'HOLIDAY'
  | 'TEMPORARY_UNAVAILABLE';

export const P10_WORKFORCE_AVAILABILITY_KINDS: readonly P10WorkforceAvailabilityKind[] =
  Object.freeze(['WORKING', 'LEAVE', 'HOLIDAY', 'TEMPORARY_UNAVAILABLE'] as const);

export interface P10WorkforceAvailabilityRecord {
  readonly contractVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
  readonly availabilityId: P10WorkforceAvailabilityId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly date: P10IsoDate;
  /** Inclusive start minute of local day `[0, 1439]`. */
  readonly startMinuteOfDay: number;
  /** Exclusive end minute of local day `[1, 1440]`, strictly greater than startMinuteOfDay. */
  readonly endMinuteOfDay: number;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly availabilityKind: P10WorkforceAvailabilityKind;
  readonly sourceRef: string;
  readonly note: string | null;
}

// ---------------------------------------------------------------------------
// Capacity Profile & Workload Estimate Contracts (No Invented Thresholds)
// ---------------------------------------------------------------------------

export interface P10WorkforceCapacityProfile {
  readonly contractVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
  readonly capacityProfileId: P10WorkforceCapacityProfileId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly effectiveWindow: P10EffectiveDateWindow;
  readonly maxDailyMinutes: number | null;
  readonly maxDailyStops: number | null;
  readonly maxDailyBeats: number | null;
  readonly maxConcurrentAssignments: number | null;
  readonly versionToken: P10VersionToken;
  readonly sourceRef: string;
}

export interface P10WorkforceWorkloadEstimate {
  readonly assignmentId: P10WorkforceAssignmentId;
  readonly tenantId: TenantId;
  readonly employeeActorId: ActorId;
  readonly date: P10IsoDate;
  readonly estimatedMinutes: number;
  readonly estimatedStops: number;
  readonly beatId: P10BeatId | null;
  readonly workClassification: 'ESTIMATED_PLANNED_LOAD';
  readonly impliesCompletedWork: false;
  readonly sourceRef: string;
}

export interface P10WorkforceCapacityEvaluation {
  readonly employeeActorId: ActorId;
  readonly date: P10IsoDate;
  readonly totalEstimatedMinutes: number;
  readonly totalEstimatedStops: number;
  readonly distinctBeatsCount: number;
  readonly assignmentCount: number;
  readonly availableWorkingMinutes: number | null;
  readonly workloadKind: 'ESTIMATED_ONLY';
  readonly completedWorkRecorded: false;
}

// ---------------------------------------------------------------------------
// Workforce Assignment Contracts (Territory & Beat Assignments)
// ---------------------------------------------------------------------------

export type P10WorkforceAssignmentLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'SUPERSEDED'
  | 'CANCELLED'
  | 'EXPIRED';

export const P10_WORKFORCE_ASSIGNMENT_STATUSES: readonly P10WorkforceAssignmentLifecycleStatus[] =
  Object.freeze(['DRAFT', 'ACTIVE', 'SUSPENDED', 'SUPERSEDED', 'CANCELLED', 'EXPIRED'] as const);

export const P10_WORKFORCE_ASSIGNMENT_TERMINAL_STATUSES: ReadonlySet<P10WorkforceAssignmentLifecycleStatus> =
  new Set<P10WorkforceAssignmentLifecycleStatus>(['SUPERSEDED', 'CANCELLED', 'EXPIRED']);

export const P10_WORKFORCE_ASSIGNMENT_TRANSITIONS: Readonly<
  Record<P10WorkforceAssignmentLifecycleStatus, readonly P10WorkforceAssignmentLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'CANCELLED'] as const),
  ACTIVE: Object.freeze(['SUSPENDED', 'SUPERSEDED', 'CANCELLED', 'EXPIRED'] as const),
  SUSPENDED: Object.freeze(['ACTIVE', 'SUPERSEDED', 'CANCELLED', 'EXPIRED'] as const),
  SUPERSEDED: Object.freeze([] as const),
  CANCELLED: Object.freeze([] as const),
  EXPIRED: Object.freeze([] as const),
});

export interface P10WorkforceBeatRef {
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly territoryId: P10TerritoryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
}

export type P10WorkforceAssignmentSourceKind =
  | 'manual_staffing'
  | 'territory_realignment'
  | 'relief_coverage'
  | 'beat_rollout'
  | 'external_import';

export interface P10WorkforceAssignmentProvenance {
  readonly sourceKind: P10WorkforceAssignmentSourceKind;
  readonly sourceRef: string;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
  readonly note: string | null;
}

export interface P10WorkforceAssignmentRecord {
  readonly contractVersion: typeof P10_WORKFORCE_CONTRACT_VERSION;
  readonly assignmentId: P10WorkforceAssignmentId;
  readonly assignmentVersionId: P10WorkforceAssignmentVersionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly employeeRef: P10EmployeeAssignmentSubject;
  readonly assignmentScope: P10WorkforceScopeKind;
  readonly territoryRef: P10AssignmentTerritoryRef;
  readonly beatRef: P10WorkforceBeatRef | null;
  readonly territoryAssignmentId: P10TerritoryAssignmentId | null;
  readonly eligibilityId: P10WorkforceEligibilityId | null;
  readonly assignmentRole: P10EmployeeAssignmentRole;
  readonly classification: P10AssignmentClassification;
  readonly status: P10WorkforceAssignmentLifecycleStatus;
  readonly effectiveWindow: P10EffectiveDateWindow;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly createdByActorId: ActorId;
  readonly lifecycleChangedAtUtc: P10IsoUtcTimestamp;
  readonly lifecycleChangedByActorId: ActorId;
  readonly lifecycleReason: string | null;
  readonly provenance: P10WorkforceAssignmentProvenance;
  readonly amendmentMetadata: P10BeatAmendmentMetadata | null;
  readonly supersedesAssignmentVersionId: P10WorkforceAssignmentVersionId | null;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly impliesCompletedService: false;
  readonly preservesHistoricalRecord: true;
}

export interface P10WorkforceValidationContext {
  readonly territory?: P10TerritoryRecord;
  readonly beat?: P10BeatDefinitionRecord;
  readonly territoryAssignment?: P10TerritoryAssignmentRecord;
  readonly eligibility?: P10WorkforceEligibilityRecord;
  readonly asOfDate?: P10IsoDate;
}

export interface P10WorkforceAssignmentSetSummary {
  readonly totalRecords: number;
  readonly activeCount: number;
  readonly distinctEmployees: number;
  readonly compatibleOverlapsCount: number;
  readonly impliesCompletedService: false;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10WorkforceErrorCode {
  HostileInput = 'P10W_HOSTILE_INPUT',
  MalformedInput = 'P10W_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10W_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10W_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10W_CROSS_TENANT_REFERENCE',
  InvalidEmployeeReference = 'P10W_INVALID_EMPLOYEE_REFERENCE',
  IdentityOwnershipClaimForbidden = 'P10W_IDENTITY_OWNERSHIP_CLAIM_FORBIDDEN',
  InvalidScopeReference = 'P10W_INVALID_SCOPE_REFERENCE',
  TerritoryLifecycleIncompatible = 'P10W_TERRITORY_LIFECYCLE_INCOMPATIBLE',
  BeatLifecycleIncompatible = 'P10W_BEAT_LIFECYCLE_INCOMPATIBLE',
  IneligibleWorkforce = 'P10W_INELIGIBLE_WORKFORCE',
  EligibilityExpired = 'P10W_ELIGIBILITY_EXPIRED',
  InvalidDate = 'P10W_INVALID_DATE',
  InvalidEffectiveWindow = 'P10W_INVALID_EFFECTIVE_WINDOW',
  InvalidTemporaryBoundary = 'P10W_INVALID_TEMPORARY_BOUNDARY',
  InvalidTimezoneContext = 'P10W_INVALID_TIMEZONE_CONTEXT',
  TimezoneMismatch = 'P10W_TIMEZONE_MISMATCH',
  InvalidAvailability = 'P10W_INVALID_AVAILABILITY',
  OverlappingAvailability = 'P10W_OVERLAPPING_AVAILABILITY',
  LeaveOrUnavailabilityConflict = 'P10W_LEAVE_OR_UNAVAILABILITY_CONFLICT',
  InvalidCapacityProfile = 'P10W_INVALID_CAPACITY_PROFILE',
  InvalidWorkloadEstimate = 'P10W_INVALID_WORKLOAD_ESTIMATE',
  DoubleCountedWorkload = 'P10W_DOUBLE_COUNTED_WORKLOAD',
  CapacityOverallocated = 'P10W_CAPACITY_OVERALLOCATED',
  InvalidAssignmentRole = 'P10W_INVALID_ASSIGNMENT_ROLE',
  InvalidClassification = 'P10W_INVALID_CLASSIFICATION',
  DuplicateAssignment = 'P10W_DUPLICATE_ASSIGNMENT',
  ConflictingAssignment = 'P10W_CONFLICTING_ASSIGNMENT',
  InvalidLifecycleStatus = 'P10W_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10W_INVALID_LIFECYCLE_TRANSITION',
  MissingLifecycleMetadata = 'P10W_MISSING_LIFECYCLE_METADATA',
  MissingProvenance = 'P10W_MISSING_PROVENANCE',
  MissingAmendmentMetadata = 'P10W_MISSING_AMENDMENT_METADATA',
  CreationMetadataTampered = 'P10W_CREATION_METADATA_TAMPERED',
  HistoricalRewriteForbidden = 'P10W_HISTORICAL_REWRITE_FORBIDDEN',
  VersionConflict = 'P10W_VERSION_CONFLICT',
  AuthorityBoundaryViolation = 'P10W_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10W_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10W_FOUNDATION_VALIDATION_FAILED',
}

export interface P10WorkforceError {
  readonly code: P10WorkforceErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10WorkforceResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10WorkforceError[] };
