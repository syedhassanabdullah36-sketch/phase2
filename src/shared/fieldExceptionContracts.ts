/**
 * P10.17 — Field Exceptions & Reconciliation Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.16 for field exceptions, operational discrepancies, duplicate and
 * conflict detection, and controlled manual reconciliation.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   mobile implementation, or background jobs.
 * - Zero automatic conflict resolution or silent closure.
 * - Zero automatic overwriting of authoritative records.
 * - Zero fraud or misconduct conclusions from GPS or operational discrepancies.
 * - Keeps P5 customer identity and P6/P8/P9 transactions authoritative.
 * - Zero edits to P10.01–P10.16, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import { P10_BEAT_MEMBERSHIP_CONTRACT_VERSION } from './beatCustomerMembershipContracts.ts';
import { P10_BEAT_CONTRACT_VERSION } from './beatDefinitionContracts.ts';
import { P10_RECURRENCE_CONTRACT_VERSION } from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  type P10CustomerReference,
} from './customerGeographyContracts.ts';
import {
  P10_DAILY_PLAN_CONTRACT_VERSION,
  type P10DailyPlanVersionId,
} from './dailyBeatPlanContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10BeatPlanId,
  type P10BeatStopId,
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TraceContext,
  type P10VersionToken,
} from './fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  type P10FieldVisitId,
  type P10FieldVisitVersionId,
} from './fieldVisitContracts.ts';
import {
  P10_GPS_EVIDENCE_CONTRACT_VERSION,
  type P10GpsEvidenceId,
  type P10GpsEvidenceVersionId,
} from './gpsEvidenceContracts.ts';
import {
  P10_OFFLINE_SYNC_CONTRACT_VERSION,
  type P10OfflineEventId,
  type P10SyncConflictId,
} from './offlineSyncContracts.ts';
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  type P10PublishedPlanId,
  type P10PublishedPlanVersionId,
} from './publishedBeatPlanContracts.ts';
import {
  P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  type P10RouteRequestId,
} from './routeIntelligenceContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10EmployeeAssignmentSubject,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

export const P10_FIELD_EXCEPTION_CONTRACT_VERSION = 'p10.17.v1' as const;
export const P10_FIELD_EXCEPTION_MAX_TEXT_LENGTH = 500 as const;
export const P10_FIELD_EXCEPTION_MAX_HISTORY_ENTRIES = 250 as const;
export const P10_FIELD_EXCEPTION_MAX_EVIDENCE_REFS = 100 as const;
export const P10_FIELD_EXCEPTION_MAX_PROPOSALS = 50 as const;

// ---------------------------------------------------------------------------
// Branded P10.17 Identifiers
// ---------------------------------------------------------------------------

declare const p10FieldExceptionIdBrand: unique symbol;
declare const p10FieldExceptionVersionIdBrand: unique symbol;
declare const p10ExceptionHistoryEntryIdBrand: unique symbol;
declare const p10ExceptionFingerprintBrand: unique symbol;
declare const p10ReconciliationCaseIdBrand: unique symbol;
declare const p10ReconciliationProposalIdBrand: unique symbol;

export type P10FieldExceptionId = string & { readonly [p10FieldExceptionIdBrand]: true };
export type P10FieldExceptionVersionId = string & {
  readonly [p10FieldExceptionVersionIdBrand]: true;
};
export type P10ExceptionHistoryEntryId = string & {
  readonly [p10ExceptionHistoryEntryIdBrand]: true;
};
export type P10ExceptionFingerprint = string & {
  readonly [p10ExceptionFingerprintBrand]: true;
};
export type P10ReconciliationCaseId = string & { readonly [p10ReconciliationCaseIdBrand]: true };
export type P10ReconciliationProposalId = string & {
  readonly [p10ReconciliationProposalIdBrand]: true;
};

export const P10_FIELD_EXCEPTION_ID_PREFIX = 'fexc_' as const;
export const P10_FIELD_EXCEPTION_VERSION_ID_PREFIX = 'fexv_' as const;
export const P10_EXCEPTION_HISTORY_ENTRY_ID_PREFIX = 'fxhe_' as const;
export const P10_EXCEPTION_FINGERPRINT_PREFIX = 'fxfp_' as const;
export const P10_RECONCILIATION_CASE_ID_PREFIX = 'rccs_' as const;
export const P10_RECONCILIATION_PROPOSAL_ID_PREFIX = 'rcpr_' as const;

export const asP10FieldExceptionId = (v: string): P10FieldExceptionId =>
  v as P10FieldExceptionId;
export const asP10FieldExceptionVersionId = (v: string): P10FieldExceptionVersionId =>
  v as P10FieldExceptionVersionId;
export const asP10ExceptionHistoryEntryId = (v: string): P10ExceptionHistoryEntryId =>
  v as P10ExceptionHistoryEntryId;
export const asP10ExceptionFingerprint = (v: string): P10ExceptionFingerprint =>
  v as P10ExceptionFingerprint;
export const asP10ReconciliationCaseId = (v: string): P10ReconciliationCaseId =>
  v as P10ReconciliationCaseId;
export const asP10ReconciliationProposalId = (v: string): P10ReconciliationProposalId =>
  v as P10ReconciliationProposalId;

// ---------------------------------------------------------------------------
// Strict P10.17 Non-Claims
// ---------------------------------------------------------------------------

export interface P10FieldExceptionNonClaims {
  readonly contractVersion: typeof P10_FIELD_EXCEPTION_CONTRACT_VERSION;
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
  readonly fieldVisitVersion: typeof P10_FIELD_VISIT_CONTRACT_VERSION;
  readonly gpsEvidenceVersion: typeof P10_GPS_EVIDENCE_CONTRACT_VERSION;
  readonly offlineSyncVersion: typeof P10_OFFLINE_SYNC_CONTRACT_VERSION;
  readonly routeIntelligenceVersion: typeof P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION;
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly includesBackgroundJobs: false;
  readonly includesMobileImplementation: false;
  readonly automaticallyResolvesConflicts: false;
  readonly automaticallyOverwritesAuthoritativeRecords: false;
  readonly concludesFraudOrMisconductFromGps: false;
  readonly ownsCustomerIdentity: false;
  readonly ownsP6P8P9Transactions: false;
  readonly introducesNewGovernanceSubsystem: false;
  readonly startsP1018OrLater: false;
}

export const P10_FIELD_EXCEPTION_NON_CLAIMS: P10FieldExceptionNonClaims = Object.freeze({
  contractVersion: P10_FIELD_EXCEPTION_CONTRACT_VERSION,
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
  fieldVisitVersion: P10_FIELD_VISIT_CONTRACT_VERSION,
  gpsEvidenceVersion: P10_GPS_EVIDENCE_CONTRACT_VERSION,
  offlineSyncVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
  routeIntelligenceVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  includesBackgroundJobs: false as const,
  includesMobileImplementation: false as const,
  automaticallyResolvesConflicts: false as const,
  automaticallyOverwritesAuthoritativeRecords: false as const,
  concludesFraudOrMisconductFromGps: false as const,
  ownsCustomerIdentity: false as const,
  ownsP6P8P9Transactions: false as const,
  introducesNewGovernanceSubsystem: false as const,
  startsP1018OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Exception Taxonomy, Severity, Detection Source & Lifecycle
// ---------------------------------------------------------------------------

export type P10FieldExceptionCategory =
  | 'MISSED_PLANNED_STOP'
  | 'CUSTOMER_UNAVAILABLE_OR_REFUSAL'
  | 'WORKFORCE_ABSENCE_OR_REASSIGNMENT'
  | 'SCHEDULE_OR_CAPACITY_CONFLICT'
  | 'GPS_LOCATION_DISCREPANCY'
  | 'OFFLINE_SYNC_CONFLICT'
  | 'ROUTE_PROVIDER_UNAVAILABLE'
  | 'OTHER_OPERATIONAL_EXCEPTION';

export const P10_FIELD_EXCEPTION_CATEGORIES: readonly P10FieldExceptionCategory[] = Object.freeze([
  'MISSED_PLANNED_STOP',
  'CUSTOMER_UNAVAILABLE_OR_REFUSAL',
  'WORKFORCE_ABSENCE_OR_REASSIGNMENT',
  'SCHEDULE_OR_CAPACITY_CONFLICT',
  'GPS_LOCATION_DISCREPANCY',
  'OFFLINE_SYNC_CONFLICT',
  'ROUTE_PROVIDER_UNAVAILABLE',
  'OTHER_OPERATIONAL_EXCEPTION',
] as const);

export type P10FieldExceptionSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export const P10_FIELD_EXCEPTION_SEVERITIES: readonly P10FieldExceptionSeverity[] = Object.freeze([
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
] as const);

export type P10FieldExceptionDetectionSource =
  | 'FIELD_REP_REPORT'
  | 'SUPERVISOR_REVIEW'
  | 'OFFLINE_SYNC_VALIDATOR'
  | 'GPS_VERIFICATION_VALIDATOR'
  | 'ROUTE_PROVIDER_ADAPTER'
  | 'PLANNING_VALIDATOR'
  | 'MANUAL_OPERATIONS';

export const P10_FIELD_EXCEPTION_DETECTION_SOURCES: readonly P10FieldExceptionDetectionSource[] =
  Object.freeze([
    'FIELD_REP_REPORT',
    'SUPERVISOR_REVIEW',
    'OFFLINE_SYNC_VALIDATOR',
    'GPS_VERIFICATION_VALIDATOR',
    'ROUTE_PROVIDER_ADAPTER',
    'PLANNING_VALIDATOR',
    'MANUAL_OPERATIONS',
  ] as const);

export type P10FieldExceptionStatus =
  | 'OPEN'
  | 'UNDER_REVIEW'
  | 'RESOLVED'
  | 'REJECTED'
  | 'REOPENED';

export const P10_FIELD_EXCEPTION_STATUSES: readonly P10FieldExceptionStatus[] = Object.freeze([
  'OPEN',
  'UNDER_REVIEW',
  'RESOLVED',
  'REJECTED',
  'REOPENED',
] as const);

export const P10_FIELD_EXCEPTION_TRANSITIONS: Readonly<
  Record<P10FieldExceptionStatus, readonly P10FieldExceptionStatus[]>
> = Object.freeze({
  OPEN: Object.freeze(['UNDER_REVIEW', 'REJECTED'] as const),
  UNDER_REVIEW: Object.freeze(['RESOLVED', 'REJECTED'] as const),
  RESOLVED: Object.freeze(['REOPENED'] as const),
  REJECTED: Object.freeze(['REOPENED'] as const),
  REOPENED: Object.freeze(['UNDER_REVIEW', 'REJECTED'] as const),
});

export const P10_EXCEPTION_STATUSES_REQUIRING_REASON: ReadonlySet<P10FieldExceptionStatus> =
  new Set<P10FieldExceptionStatus>(['RESOLVED', 'REJECTED', 'REOPENED']);

export type P10PlannedVsActualBasis =
  | 'PLANNED_ONLY'
  | 'ACTUAL_VISIT_EVIDENCE'
  | 'BOTH_PLANNED_AND_ACTUAL'
  | 'PROVIDER_OR_SYSTEM_SIGNAL';

export const P10_PLANNED_VS_ACTUAL_BASES: readonly P10PlannedVsActualBasis[] = Object.freeze([
  'PLANNED_ONLY',
  'ACTUAL_VISIT_EVIDENCE',
  'BOTH_PLANNED_AND_ACTUAL',
  'PROVIDER_OR_SYSTEM_SIGNAL',
] as const);

// ---------------------------------------------------------------------------
// Source References, History & Exception Record
// ---------------------------------------------------------------------------

export interface P10FieldExceptionSourceRefs {
  readonly planId: P10BeatPlanId | null;
  readonly originalPlanVersionId: P10DailyPlanVersionId | null;
  readonly publicationId: P10PublishedPlanId | null;
  readonly publicationVersionId: P10PublishedPlanVersionId | null;
  readonly stopId: P10BeatStopId | null;
  readonly visitId: P10FieldVisitId | null;
  readonly visitVersionId: P10FieldVisitVersionId | null;
  readonly gpsEvidenceId: P10GpsEvidenceId | null;
  readonly gpsEvidenceVersionId: P10GpsEvidenceVersionId | null;
  readonly offlineEventId: P10OfflineEventId | null;
  readonly syncConflictId: P10SyncConflictId | null;
  readonly routeRequestId: P10RouteRequestId | null;
  readonly customerRef: P10CustomerReference | null;
  readonly employeeRef: P10EmployeeAssignmentSubject | null;
  readonly sourceEvidenceRefs: readonly string[];
  readonly plannedVsActualBasis: P10PlannedVsActualBasis;
  readonly p5CustomerIdentityAuthoritative: true;
  readonly p6P8P9TransactionsAuthoritative: true;
}

export type P10ExceptionHistoryEventKind =
  | 'EXCEPTION_CREATED'
  | 'STATUS_TRANSITION'
  | 'RECONCILIATION_PROPOSED'
  | 'RECONCILIATION_VALIDATED'
  | 'RECONCILIATION_ACCEPTED'
  | 'RECONCILIATION_REJECTED';

export interface P10ExceptionHistoryEntry {
  readonly historyEntryId: P10ExceptionHistoryEntryId;
  readonly exceptionId: P10FieldExceptionId;
  readonly exceptionVersionId: P10FieldExceptionVersionId;
  readonly tenantId: TenantId;
  readonly eventKind: P10ExceptionHistoryEventKind;
  readonly previousStatus: P10FieldExceptionStatus | null;
  readonly nextStatus: P10FieldExceptionStatus;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly sourceRef: string;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly preservesOriginalFacts: true;
}

export interface P10FieldExceptionRecord {
  readonly contractVersion: typeof P10_FIELD_EXCEPTION_CONTRACT_VERSION;
  readonly exceptionId: P10FieldExceptionId;
  readonly exceptionVersionId: P10FieldExceptionVersionId;
  readonly supersedesExceptionVersionId: P10FieldExceptionVersionId | null;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly category: P10FieldExceptionCategory;
  readonly otherClassificationNote: string | null;
  readonly severity: P10FieldExceptionSeverity;
  readonly detectionSource: P10FieldExceptionDetectionSource;
  readonly status: P10FieldExceptionStatus;
  readonly summary: string;
  readonly fingerprint: P10ExceptionFingerprint;
  readonly refs: P10FieldExceptionSourceRefs;
  readonly detectedAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly closedAtUtc: P10IsoUtcTimestamp | null;
  readonly concludesFraudOrMisconduct: false;
  readonly autoResolved: false;
  readonly assertsUnsupportedFacts: false;
  readonly preservesAppendOnlyHistory: true;
  readonly history: readonly P10ExceptionHistoryEntry[];
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

export interface P10CreateFieldExceptionInput {
  readonly exceptionId: P10FieldExceptionId;
  readonly exceptionVersionId: P10FieldExceptionVersionId;
  readonly initialHistoryEntryId: P10ExceptionHistoryEntryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly category: P10FieldExceptionCategory;
  readonly otherClassificationNote?: string | null;
  readonly severity: P10FieldExceptionSeverity;
  readonly detectionSource: P10FieldExceptionDetectionSource;
  readonly summary: string;
  readonly refs: P10FieldExceptionSourceRefs;
  readonly detectedAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly sourceRef: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

export interface P10TransitionFieldExceptionInput {
  readonly exception: P10FieldExceptionRecord;
  readonly newExceptionVersionId: P10FieldExceptionVersionId;
  readonly historyEntryId: P10ExceptionHistoryEntryId;
  readonly targetStatus: P10FieldExceptionStatus;
  readonly expectedAggregateVersion: number;
  readonly expectedVersionToken: P10VersionToken;
  readonly newVersionToken: P10VersionToken;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly reasonCode: string | null;
  readonly reason: string | null;
  readonly sourceRef: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
}

// ---------------------------------------------------------------------------
// Reconciliation Case & Proposal Contracts
// ---------------------------------------------------------------------------

export type P10ReconciliationProposalStatus = 'PROPOSED' | 'VALIDATED' | 'ACCEPTED' | 'REJECTED';

export const P10_RECONCILIATION_PROPOSAL_STATUSES: readonly P10ReconciliationProposalStatus[] =
  Object.freeze(['PROPOSED', 'VALIDATED', 'ACCEPTED', 'REJECTED'] as const);

export const P10_RECONCILIATION_TRANSITIONS: Readonly<
  Record<P10ReconciliationProposalStatus, readonly P10ReconciliationProposalStatus[]>
> = Object.freeze({
  PROPOSED: Object.freeze(['VALIDATED', 'REJECTED'] as const),
  VALIDATED: Object.freeze(['ACCEPTED', 'REJECTED'] as const),
  ACCEPTED: Object.freeze([] as const),
  REJECTED: Object.freeze([] as const),
});

export interface P10ReconciliationProposal {
  readonly proposalId: P10ReconciliationProposalId;
  readonly caseId: P10ReconciliationCaseId;
  readonly exceptionId: P10FieldExceptionId;
  readonly tenantId: TenantId;
  readonly status: P10ReconciliationProposalStatus;
  readonly proposedOutcome: string;
  readonly manualResolutionRef: string | null;
  readonly supportingEvidenceRefs: readonly string[];
  readonly preservesOriginalFacts: true;
  readonly preservesConflictingEvidence: true;
  readonly autoOverwritesAuthoritativeRecords: false;
  readonly concludesFraudOrMisconduct: false;
  readonly proposedAtUtc: P10IsoUtcTimestamp;
  readonly updatedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reason: string | null;
}

export interface P10ReconciliationCase {
  readonly contractVersion: typeof P10_FIELD_EXCEPTION_CONTRACT_VERSION;
  readonly caseId: P10ReconciliationCaseId;
  readonly tenantId: TenantId;
  readonly exceptionId: P10FieldExceptionId;
  readonly originalFactSummary: string;
  readonly conflictingEvidenceRefs: readonly string[];
  readonly sourceRefs: P10FieldExceptionSourceRefs;
  readonly proposals: readonly P10ReconciliationProposal[];
  readonly activeProposalId: P10ReconciliationProposalId | null;
  readonly preservesOriginalFacts: true;
  readonly preservesConflictingEvidence: true;
  readonly autoResolved: false;
  readonly autoOverwritesAuthoritativeRecords: false;
  readonly createdAtUtc: P10IsoUtcTimestamp;
  readonly updatedAtUtc: P10IsoUtcTimestamp;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
}

export type P10ExceptionDuplicateCheckOutcome =
  | 'UNIQUE'
  | 'EXACT_DUPLICATE_FINGERPRINT'
  | 'OFFLINE_RETRY_CORRELATED'
  | 'CONFLICTING_EVIDENCE_SAME_SUBJECT';

export interface P10ExceptionDuplicateCheckResult {
  readonly outcome: P10ExceptionDuplicateCheckOutcome;
  readonly matchedExceptionId: P10FieldExceptionId | null;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10FieldExceptionErrorCode {
  HostileInput = 'P10FX_HOSTILE_INPUT',
  MalformedInput = 'P10FX_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10FX_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10FX_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10FX_CROSS_TENANT_REFERENCE',
  InvalidCategory = 'P10FX_INVALID_CATEGORY',
  InvalidSeverity = 'P10FX_INVALID_SEVERITY',
  InvalidDetectionSource = 'P10FX_INVALID_DETECTION_SOURCE',
  InvalidStatus = 'P10FX_INVALID_STATUS',
  InvalidTransition = 'P10FX_INVALID_TRANSITION',
  MissingReason = 'P10FX_MISSING_REASON',
  MissingClassificationNote = 'P10FX_MISSING_CLASSIFICATION_NOTE',
  UnsupportedFactAssertion = 'P10FX_UNSUPPORTED_FACT_ASSERTION',
  CrossDomainMismatch = 'P10FX_CROSS_DOMAIN_MISMATCH',
  FingerprintMismatch = 'P10FX_FINGERPRINT_MISMATCH',
  TimestampContradiction = 'P10FX_TIMESTAMP_CONTRADICTION',
  StaleConcurrency = 'P10FX_STALE_CONCURRENCY',
  HistoricalMutationForbidden = 'P10FX_HISTORICAL_MUTATION_FORBIDDEN',
  InvalidReconciliationTransition = 'P10FX_INVALID_RECONCILIATION_TRANSITION',
  MissingManualResolutionRef = 'P10FX_MISSING_MANUAL_RESOLUTION_REF',
  MissingProvenance = 'P10FX_MISSING_PROVENANCE',
  AuthorityBoundaryViolation = 'P10FX_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10FX_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10FX_FOUNDATION_VALIDATION_FAILED',
}

export interface P10FieldExceptionError {
  readonly code: P10FieldExceptionErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10FieldExceptionResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10FieldExceptionError[] };
