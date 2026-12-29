/**
 * P10.09 — Recurrence & Scheduling Engine Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.08.
 *
 * STRICT BOUNDARIES:
 * - Never invents Pakistan-specific holidays or assumes a universal distributor
 *   working week; calendars and holidays are strictly caller-supplied.
 * - Never assumes every customer requires the same servicing frequency.
 * - Recurrence rules NEVER mutate P10.08 Beat membership or P5 customer identity.
 * - Zero workforce capacity / employee availability planning (P10.10).
 * - Zero daily execution plans or publication workflows (P10.11/P10.12).
 * - Zero route optimization, DB schemas, migrations, persistence, HTTP APIs,
 *   mobile code, background jobs, or new governance/authorization subsystems.
 * - Zero edits to P10.01–P10.08, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  type P10BeatMembershipId,
  type P10BeatMembershipRelationshipType,
} from './beatCustomerMembershipContracts.ts';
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
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TerritoryId,
  type P10TraceContext,
  type P10VersionToken,
} from './fieldSalesFoundationContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import { P10_ASSIGNMENT_CONTRACT_VERSION } from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';

export const P10_RECURRENCE_CONTRACT_VERSION = 'p10.09.v1' as const;

export const P10_MAX_RECURRENCE_DAILY_INTERVAL = 365 as const;
export const P10_MAX_RECURRENCE_WEEKLY_INTERVAL = 52 as const;
export const P10_MAX_RECURRENCE_MONTHLY_INTERVAL = 24 as const;
export const P10_MAX_GENERATION_WINDOW_DAYS = 732 as const;
export const P10_MAX_GENERATED_OCCURRENCES = 1_000 as const;
export const P10_MAX_CALENDAR_HOLIDAYS = 366 as const;
export const P10_MAX_ROLL_DAYS = 14 as const;
export const P10_MAX_RECURRENCE_TEXT_LENGTH = 500 as const;

// ---------------------------------------------------------------------------
// Branded P10.09 Identifiers
// ---------------------------------------------------------------------------

declare const p10RecurrenceRuleIdBrand: unique symbol;
declare const p10RecurrenceRuleVersionIdBrand: unique symbol;
declare const p10DistributorCalendarIdBrand: unique symbol;
declare const p10ScheduleOccurrenceIdBrand: unique symbol;
declare const p10ScheduleExceptionIdBrand: unique symbol;
declare const p10ServicingFrequencyIdBrand: unique symbol;
declare const p10IsoDateBrand: unique symbol;

export type P10RecurrenceRuleId = string & { readonly [p10RecurrenceRuleIdBrand]: true };
export type P10RecurrenceRuleVersionId = string & {
  readonly [p10RecurrenceRuleVersionIdBrand]: true;
};
export type P10DistributorCalendarId = string & {
  readonly [p10DistributorCalendarIdBrand]: true;
};
export type P10ScheduleOccurrenceId = string & { readonly [p10ScheduleOccurrenceIdBrand]: true };
export type P10ScheduleExceptionId = string & { readonly [p10ScheduleExceptionIdBrand]: true };
export type P10ServicingFrequencyId = string & { readonly [p10ServicingFrequencyIdBrand]: true };
export type P10IsoDate = string & { readonly [p10IsoDateBrand]: true };

export const P10_RECURRENCE_RULE_ID_PREFIX = 'rrul_' as const;
export const P10_RECURRENCE_RULE_VERSION_ID_PREFIX = 'rrv_' as const;
export const P10_DISTRIBUTOR_CALENDAR_ID_PREFIX = 'dcal_' as const;
export const P10_SCHEDULE_OCCURRENCE_ID_PREFIX = 'socc_' as const;
export const P10_SCHEDULE_EXCEPTION_ID_PREFIX = 'sexc_' as const;
export const P10_SERVICING_FREQUENCY_ID_PREFIX = 'sfreq_' as const;

export const asP10RecurrenceRuleId = (v: string): P10RecurrenceRuleId => v as P10RecurrenceRuleId;
export const asP10RecurrenceRuleVersionId = (v: string): P10RecurrenceRuleVersionId =>
  v as P10RecurrenceRuleVersionId;
export const asP10DistributorCalendarId = (v: string): P10DistributorCalendarId =>
  v as P10DistributorCalendarId;
export const asP10ScheduleOccurrenceId = (v: string): P10ScheduleOccurrenceId =>
  v as P10ScheduleOccurrenceId;
export const asP10ScheduleExceptionId = (v: string): P10ScheduleExceptionId =>
  v as P10ScheduleExceptionId;
export const asP10ServicingFrequencyId = (v: string): P10ServicingFrequencyId =>
  v as P10ServicingFrequencyId;
export const asP10IsoDate = (v: string): P10IsoDate => v as P10IsoDate;

// ---------------------------------------------------------------------------
// Strict P10.09 Non-Claims
// ---------------------------------------------------------------------------

export interface P10RecurrenceNonClaims {
  readonly contractVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly foundationVersion: typeof P10_FOUNDATION_CONTRACT_VERSION;
  readonly territoryVersion: typeof P10_TERRITORY_CONTRACT_VERSION;
  readonly geoBoundaryVersion: typeof P10_GEO_CONTRACT_VERSION;
  readonly customerGeoVersion: typeof P10_CUSTOMER_GEO_CONTRACT_VERSION;
  readonly assignmentVersion: typeof P10_ASSIGNMENT_CONTRACT_VERSION;
  readonly conflictVersion: typeof P10_CONFLICT_CONTRACT_VERSION;
  readonly beatVersion: typeof P10_BEAT_CONTRACT_VERSION;
  readonly beatMembershipVersion: typeof P10_BEAT_MEMBERSHIP_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly inventsPakistanHolidays: false;
  readonly assumesUniversalWorkingWeek: false;
  readonly assumesUniformCustomerFrequency: false;
  readonly mutatesBeatMembershipOrCustomerIdentity: false;
  readonly includesWorkforceCapacityPlanning: false;
  readonly includesDailyExecutionPlans: false;
  readonly includesPublicationWorkflows: false;
  readonly includesRouteOptimization: false;
  readonly silentlyRewritesHistoricalSchedules: false;
  readonly startsP1010OrLater: false;
}

export const P10_RECURRENCE_NON_CLAIMS: P10RecurrenceNonClaims = Object.freeze({
  contractVersion: P10_RECURRENCE_CONTRACT_VERSION,
  foundationVersion: P10_FOUNDATION_CONTRACT_VERSION,
  territoryVersion: P10_TERRITORY_CONTRACT_VERSION,
  geoBoundaryVersion: P10_GEO_CONTRACT_VERSION,
  customerGeoVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
  assignmentVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
  conflictVersion: P10_CONFLICT_CONTRACT_VERSION,
  beatVersion: P10_BEAT_CONTRACT_VERSION,
  beatMembershipVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  inventsPakistanHolidays: false as const,
  assumesUniversalWorkingWeek: false as const,
  assumesUniformCustomerFrequency: false as const,
  mutatesBeatMembershipOrCustomerIdentity: false as const,
  includesWorkforceCapacityPlanning: false as const,
  includesDailyExecutionPlans: false as const,
  includesPublicationWorkflows: false as const,
  includesRouteOptimization: false as const,
  silentlyRewritesHistoricalSchedules: false as const,
  startsP1010OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Weekdays, Frequency, Month-End, Effective Dates & Timezone Context
// ---------------------------------------------------------------------------

export type P10Weekday = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';

export const P10_WEEKDAYS: readonly P10Weekday[] = Object.freeze([
  'MON',
  'TUE',
  'WED',
  'THU',
  'FRI',
  'SAT',
  'SUN',
] as const);

export type P10RecurrenceFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export const P10_RECURRENCE_FREQUENCIES: readonly P10RecurrenceFrequency[] = Object.freeze([
  'DAILY',
  'WEEKLY',
  'MONTHLY',
] as const);

export type P10MonthEndPolicy =
  | 'SKIP'
  | 'CLAMP_TO_LAST_DAY'
  | 'ROLL_FORWARD_FIRST_OF_NEXT_MONTH';

export const P10_MONTH_END_POLICIES: readonly P10MonthEndPolicy[] = Object.freeze([
  'SKIP',
  'CLAMP_TO_LAST_DAY',
  'ROLL_FORWARD_FIRST_OF_NEXT_MONTH',
] as const);

export type P10CalendarDatePolicy =
  | 'SKIP'
  | 'MARK_BLOCKED'
  | 'ROLL_FORWARD_NEXT_WORKING_DAY'
  | 'ROLL_BACKWARD_PREV_WORKING_DAY';

export const P10_CALENDAR_DATE_POLICIES: readonly P10CalendarDatePolicy[] = Object.freeze([
  'SKIP',
  'MARK_BLOCKED',
  'ROLL_FORWARD_NEXT_WORKING_DAY',
  'ROLL_BACKWARD_PREV_WORKING_DAY',
] as const);

export type P10EndBoundaryMode = 'INCLUSIVE' | 'EXCLUSIVE' | 'OPEN_ENDED';

export interface P10EffectiveDateWindow {
  readonly startDate: P10IsoDate;
  readonly startBoundaryMode: 'INCLUSIVE';
  readonly endDate: P10IsoDate | null;
  readonly endBoundaryMode: P10EndBoundaryMode;
}

export interface P10ScheduleTimezoneContext {
  /** Explicit non-ambiguous IANA-style ID (`UTC` or `Region/City`, never bare abbreviations like `PKT`/`EST`). */
  readonly timeZoneId: string;
  /** Explicit fixed offset in minutes (`-720` .. `+840`), preventing host-OS timezone drift. */
  readonly utcOffsetMinutes: number;
  readonly calendarBasis: 'local_calendar_date';
  readonly dstHandling: 'fixed_offset_explicit';
}

// ---------------------------------------------------------------------------
// Distributor Calendar (Caller-Supplied, Zero Hardcoded Holidays/Weeks)
// ---------------------------------------------------------------------------

export type P10CalendarSourceKind =
  | 'tenant_configured'
  | 'external_import'
  | 'regional_template_ref';

export type P10CalendarHolidayKind = 'closure' | 'informational';

export interface P10CalendarHolidayEntry {
  readonly date: P10IsoDate;
  readonly label: string;
  readonly holidayKind: P10CalendarHolidayKind;
  readonly sourceRef: string;
}

export interface P10DistributorCalendar {
  readonly calendarId: P10DistributorCalendarId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly name: string;
  readonly ownerRef: string;
  readonly sourceKind: P10CalendarSourceKind;
  readonly sourceRef: string;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly workingDays: readonly P10Weekday[];
  readonly weeklyClosures: readonly P10Weekday[];
  readonly holidays: readonly P10CalendarHolidayEntry[];
  readonly versionToken: P10VersionToken;
}

// ---------------------------------------------------------------------------
// Recurrence Rule Lifecycle, Pattern & Record
// ---------------------------------------------------------------------------

export type P10RecurrenceRuleLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'SUPERSEDED'
  | 'RETIRED';

export const P10_RECURRENCE_RULE_LIFECYCLE_STATUSES: readonly P10RecurrenceRuleLifecycleStatus[] =
  Object.freeze(['DRAFT', 'ACTIVE', 'SUSPENDED', 'SUPERSEDED', 'RETIRED'] as const);

export const P10_RECURRENCE_RULE_TERMINAL_STATUSES: ReadonlySet<P10RecurrenceRuleLifecycleStatus> =
  new Set<P10RecurrenceRuleLifecycleStatus>(['SUPERSEDED', 'RETIRED']);

export const P10_RECURRENCE_RULE_TRANSITIONS: Readonly<
  Record<P10RecurrenceRuleLifecycleStatus, readonly P10RecurrenceRuleLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'RETIRED'] as const),
  ACTIVE: Object.freeze(['SUSPENDED', 'SUPERSEDED', 'RETIRED'] as const),
  SUSPENDED: Object.freeze(['ACTIVE', 'SUPERSEDED', 'RETIRED'] as const),
  SUPERSEDED: Object.freeze([] as const),
  RETIRED: Object.freeze([] as const),
});

export interface P10RecurrenceBeatRef {
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly territoryId: P10TerritoryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
}

export interface P10RecurrencePattern {
  readonly frequency: P10RecurrenceFrequency;
  readonly interval: number;
  /** Required non-empty unique list for WEEKLY; must be empty for DAILY/MONTHLY. */
  readonly weekdays: readonly P10Weekday[];
  /** Required 1..31 for MONTHLY; must be null for DAILY/WEEKLY. */
  readonly monthDay: number | null;
  /** Required for MONTHLY; must be null for DAILY/WEEKLY. */
  readonly monthEndPolicy: P10MonthEndPolicy | null;
}

export interface P10BeatRecurrenceRuleRecord {
  readonly contractVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly ruleId: P10RecurrenceRuleId;
  readonly ruleVersionId: P10RecurrenceRuleVersionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly beatRef: P10RecurrenceBeatRef;
  readonly calendarId: P10DistributorCalendarId;
  readonly calendarVersionToken: P10VersionToken;
  readonly timezone: P10ScheduleTimezoneContext;
  readonly pattern: P10RecurrencePattern;
  readonly effectiveWindow: P10EffectiveDateWindow;
  readonly nonWorkingDayPolicy: P10CalendarDatePolicy;
  readonly holidayHandlingPolicy: P10CalendarDatePolicy;
  readonly status: P10RecurrenceRuleLifecycleStatus;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly createdByActorId: ActorId;
  readonly lifecycleChangedAtUtc: P10IsoUtcTimestamp;
  readonly lifecycleChangedByActorId: ActorId;
  readonly lifecycleReason: string | null;
  readonly amendmentMetadata: P10BeatAmendmentMetadata | null;
  readonly supersedesRuleVersionId: P10RecurrenceRuleVersionId | null;
  readonly biTemporal: P10BiTemporalMetadata;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly preservesHistoricalVersions: true;
  readonly mutatesBeatMembershipOrCustomerIdentity: false;
}

// ---------------------------------------------------------------------------
// Customer Servicing Frequency (Reuses P10.08 Membership & Relationship Types)
// ---------------------------------------------------------------------------

export interface P10CustomerServicingFrequencyRecord {
  readonly contractVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly servicingFrequencyId: P10ServicingFrequencyId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly membershipId: P10BeatMembershipId;
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly customerRef: P10CustomerReference;
  readonly relationshipType: P10BeatMembershipRelationshipType;
  readonly frequency: P10RecurrenceFrequency;
  readonly interval: number;
  readonly visitsPerPeriod: number;
  readonly effectiveWindow: P10EffectiveDateWindow;
  readonly doesNotMutateMembershipOrCustomerIdentity: true;
}

// ---------------------------------------------------------------------------
// Schedule Exceptions & Generated Occurrences
// ---------------------------------------------------------------------------

export type P10ScheduleExceptionType =
  | 'SKIP_DATE'
  | 'ADDITIONAL_SERVICING_DATE'
  | 'APPROVED_CALENDAR_OVERRIDE';

export type P10ScheduleExceptionStatus = 'ACTIVE' | 'REVOKED';

export interface P10ScheduleExceptionRecord {
  readonly contractVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly exceptionId: P10ScheduleExceptionId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly ruleId: P10RecurrenceRuleId;
  readonly ruleVersionId: P10RecurrenceRuleVersionId;
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly exceptionType: P10ScheduleExceptionType;
  readonly exceptionDate: P10IsoDate;
  readonly status: P10ScheduleExceptionStatus;
  readonly reason: string;
  readonly approvalRef: string | null;
  readonly approvedByActorId: ActorId | null;
  readonly approvedAtUtc: P10IsoUtcTimestamp | null;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
}

export type P10ScheduleOccurrenceOrigin =
  | 'recurrence_rule'
  | 'rolled_from_non_working_day'
  | 'additional_servicing_exception'
  | 'calendar_override';

export type P10ScheduleOccurrenceStatus =
  | 'SCHEDULED'
  | 'SKIPPED_BY_EXCEPTION'
  | 'SKIPPED_BY_CALENDAR'
  | 'BLOCKED_HOLIDAY';

export interface P10ScheduleOccurrence {
  readonly contractVersion: typeof P10_RECURRENCE_CONTRACT_VERSION;
  readonly occurrenceId: P10ScheduleOccurrenceId;
  readonly tenantId: TenantId;
  readonly ruleId: P10RecurrenceRuleId;
  readonly ruleVersionId: P10RecurrenceRuleVersionId;
  readonly beatId: P10BeatId;
  readonly beatVersionId: P10BeatVersionId;
  readonly territoryId: P10TerritoryId;
  readonly calendarId: P10DistributorCalendarId;
  readonly calendarVersionToken: P10VersionToken;
  readonly timeZoneId: string;
  readonly utcOffsetMinutes: number;
  readonly scheduledDate: P10IsoDate;
  readonly sourceRuleDate: P10IsoDate;
  readonly weekday: P10Weekday;
  readonly originKind: P10ScheduleOccurrenceOrigin;
  readonly status: P10ScheduleOccurrenceStatus;
  readonly appliedExceptionIds: readonly P10ScheduleExceptionId[];
}

export interface P10ScheduleGenerationInput {
  readonly rule: P10BeatRecurrenceRuleRecord;
  readonly calendar: P10DistributorCalendar;
  readonly exceptions?: readonly P10ScheduleExceptionRecord[];
  readonly windowStart: P10IsoDate;
  readonly windowEnd: P10IsoDate;
  readonly maxOccurrences: number;
  readonly beat?: P10BeatDefinitionRecord;
}

export interface P10ScheduleGenerationOutput {
  readonly ruleId: P10RecurrenceRuleId;
  readonly ruleVersionId: P10RecurrenceRuleVersionId;
  readonly windowStart: P10IsoDate;
  readonly windowEnd: P10IsoDate;
  readonly occurrences: readonly P10ScheduleOccurrence[];
  readonly scheduledCount: number;
  readonly skippedCount: number;
  readonly blockedCount: number;
  readonly truncated: boolean;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10RecurrenceErrorCode {
  HostileInput = 'P10R_HOSTILE_INPUT',
  MalformedInput = 'P10R_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10R_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10R_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10R_CROSS_TENANT_REFERENCE',
  InvalidBeatReference = 'P10R_INVALID_BEAT_REFERENCE',
  BeatLifecycleIncompatible = 'P10R_BEAT_LIFECYCLE_INCOMPATIBLE',
  InvalidDate = 'P10R_INVALID_DATE',
  InvalidEffectiveWindow = 'P10R_INVALID_EFFECTIVE_WINDOW',
  InvalidTimezoneContext = 'P10R_INVALID_TIMEZONE_CONTEXT',
  InvalidRecurrencePattern = 'P10R_INVALID_RECURRENCE_PATTERN',
  InvalidCalendar = 'P10R_INVALID_CALENDAR',
  CalendarMismatch = 'P10R_CALENDAR_MISMATCH',
  CalendarWindowExhausted = 'P10R_CALENDAR_WINDOW_EXHAUSTED',
  InvalidServicingFrequency = 'P10R_INVALID_SERVICING_FREQUENCY',
  MembershipMismatch = 'P10R_MEMBERSHIP_MISMATCH',
  AuthorityBoundaryViolation = 'P10R_AUTHORITY_BOUNDARY_VIOLATION',
  InvalidException = 'P10R_INVALID_EXCEPTION',
  ConflictingException = 'P10R_CONFLICTING_EXCEPTION',
  MissingOverrideApproval = 'P10R_MISSING_OVERRIDE_APPROVAL',
  DuplicateOccurrence = 'P10R_DUPLICATE_OCCURRENCE',
  InvalidOccurrence = 'P10R_INVALID_OCCURRENCE',
  GenerationBoundsExceeded = 'P10R_GENERATION_BOUNDS_EXCEEDED',
  InvalidLifecycleStatus = 'P10R_INVALID_LIFECYCLE_STATUS',
  InvalidLifecycleTransition = 'P10R_INVALID_LIFECYCLE_TRANSITION',
  MissingLifecycleMetadata = 'P10R_MISSING_LIFECYCLE_METADATA',
  MissingAmendmentMetadata = 'P10R_MISSING_AMENDMENT_METADATA',
  CreationMetadataTampered = 'P10R_CREATION_METADATA_TAMPERED',
  HistoricalRewriteForbidden = 'P10R_HISTORICAL_REWRITE_FORBIDDEN',
  RetroactiveRewriteForbidden = 'P10R_RETROACTIVE_REWRITE_FORBIDDEN',
  VersionConflict = 'P10R_VERSION_CONFLICT',
  AiActorForbidden = 'P10R_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10R_FOUNDATION_VALIDATION_FAILED',
}

export interface P10RecurrenceError {
  readonly code: P10RecurrenceErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10RecurrenceResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10RecurrenceError[] };
