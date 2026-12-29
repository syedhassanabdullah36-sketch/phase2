/**
 * P10.15 — Offline Event Synchronization Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.14 for reliable offline field-event synchronization.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   mobile implementation, network transport, or background jobs.
 * - Does NOT claim actual durable storage implementation.
 * - Zero route optimization.
 * - Zero automatic resolution of ambiguous business conflicts.
 * - Never silently overwrites authoritative visit history or drops events.
 * - Zero edits to P10.01–P10.14, P5–P9, P11, F6, or `src/shared/index.ts`.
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
import { P10_DAILY_PLAN_CONTRACT_VERSION } from './dailyBeatPlanContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10IdempotencyKey,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TraceContext,
  type P10VersionToken,
} from './fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  type P10FieldVisitId,
  type P10FieldVisitStatus,
  type P10FieldVisitVersionId,
  type P10VisitEventId,
} from './fieldVisitContracts.ts';
import {
  P10_GPS_EVIDENCE_CONTRACT_VERSION,
  type P10GpsEvidenceId,
  type P10GpsEvidenceVersionId,
} from './gpsEvidenceContracts.ts';
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  type P10PublishedPlanId,
  type P10PublishedPlanVersionId,
} from './publishedBeatPlanContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  type P10EmployeeAssignmentSubject,
} from './territoryAssignmentContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

export const P10_OFFLINE_SYNC_CONTRACT_VERSION = 'p10.15.v1' as const;
export const P10_OFFLINE_MAX_RETRY_ATTEMPTS = 20 as const;
export const P10_OFFLINE_MAX_BACKOFF_MS = 86_400_000 as const;
export const P10_OFFLINE_MAX_TEXT_LENGTH = 500 as const;
export const P10_OFFLINE_MAX_BATCH_EVENTS = 1_000 as const;

// ---------------------------------------------------------------------------
// Branded P10.15 Identifiers
// ---------------------------------------------------------------------------

declare const p10OfflineEventIdBrand: unique symbol;
declare const p10OfflineQueueItemIdBrand: unique symbol;
declare const p10SyncBatchIdBrand: unique symbol;
declare const p10SyncConflictIdBrand: unique symbol;
declare const p10PayloadFingerprintBrand: unique symbol;

export type P10OfflineEventId = string & { readonly [p10OfflineEventIdBrand]: true };
export type P10OfflineQueueItemId = string & { readonly [p10OfflineQueueItemIdBrand]: true };
export type P10SyncBatchId = string & { readonly [p10SyncBatchIdBrand]: true };
export type P10SyncConflictId = string & { readonly [p10SyncConflictIdBrand]: true };
export type P10PayloadFingerprint = string & { readonly [p10PayloadFingerprintBrand]: true };

export const P10_OFFLINE_EVENT_ID_PREFIX = 'oevt_' as const;
export const P10_OFFLINE_QUEUE_ITEM_ID_PREFIX = 'oqi_' as const;
export const P10_SYNC_BATCH_ID_PREFIX = 'osyn_' as const;
export const P10_SYNC_CONFLICT_ID_PREFIX = 'oscf_' as const;
export const P10_PAYLOAD_FINGERPRINT_PREFIX = 'pfp_' as const;

export const asP10OfflineEventId = (v: string): P10OfflineEventId => v as P10OfflineEventId;
export const asP10OfflineQueueItemId = (v: string): P10OfflineQueueItemId =>
  v as P10OfflineQueueItemId;
export const asP10SyncBatchId = (v: string): P10SyncBatchId => v as P10SyncBatchId;
export const asP10SyncConflictId = (v: string): P10SyncConflictId => v as P10SyncConflictId;
export const asP10PayloadFingerprint = (v: string): P10PayloadFingerprint =>
  v as P10PayloadFingerprint;

// ---------------------------------------------------------------------------
// Strict P10.15 Non-Claims
// ---------------------------------------------------------------------------

export interface P10OfflineSyncNonClaims {
  readonly contractVersion: typeof P10_OFFLINE_SYNC_CONTRACT_VERSION;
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
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly claimsDurableStorageImplementation: false;
  readonly includesNetworkTransport: false;
  readonly includesMobileImplementation: false;
  readonly includesBackgroundJobs: false;
  readonly automaticallyResolvesBusinessConflicts: false;
  readonly silentlyOverwritesAuthoritativeVisitHistory: false;
  readonly silentlyDropsEvents: false;
  readonly includesRouteOptimization: false;
  readonly introducesNewGovernanceSubsystem: false;
  readonly startsP1016OrLater: false;
}

export const P10_OFFLINE_SYNC_NON_CLAIMS: P10OfflineSyncNonClaims = Object.freeze({
  contractVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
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
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  claimsDurableStorageImplementation: false as const,
  includesNetworkTransport: false as const,
  includesMobileImplementation: false as const,
  includesBackgroundJobs: false as const,
  automaticallyResolvesBusinessConflicts: false as const,
  silentlyOverwritesAuthoritativeVisitHistory: false as const,
  silentlyDropsEvents: false as const,
  includesRouteOptimization: false as const,
  introducesNewGovernanceSubsystem: false as const,
  startsP1016OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Offline Field Event Envelope & References
// ---------------------------------------------------------------------------

export type P10OfflineEventType =
  | 'VISIT_INITIALIZED'
  | 'VISIT_TRANSITION'
  | 'VISIT_OUTCOME_RECORDED'
  | 'GPS_EVIDENCE_SUBMITTED'
  | 'GPS_EVIDENCE_VERIFICATION_REQUESTED';

export const P10_OFFLINE_EVENT_TYPES: readonly P10OfflineEventType[] = Object.freeze([
  'VISIT_INITIALIZED',
  'VISIT_TRANSITION',
  'VISIT_OUTCOME_RECORDED',
  'GPS_EVIDENCE_SUBMITTED',
  'GPS_EVIDENCE_VERIFICATION_REQUESTED',
] as const);

export interface P10OfflineDeviceProvenance {
  readonly deviceRef: string;
  readonly sessionRef: string | null;
  readonly appVersion: string | null;
  readonly sourceKind: 'mobile_client' | 'web_offline_client' | 'partner_edge_ref';
}

export interface P10OfflineEventRefs {
  readonly publicationId: P10PublishedPlanId;
  readonly publicationVersionId: P10PublishedPlanVersionId;
  readonly visitId: P10FieldVisitId;
  readonly visitVersionId: P10FieldVisitVersionId | null;
  readonly visitEventId: P10VisitEventId | null;
  readonly targetVisitStatus: P10FieldVisitStatus | null;
  readonly gpsEvidenceId: P10GpsEvidenceId | null;
  readonly gpsEvidenceVersionId: P10GpsEvidenceVersionId | null;
  readonly customerRef: P10CustomerReference;
  readonly employeeRef: P10EmployeeAssignmentSubject;
}

export interface P10OfflineFieldEvent {
  readonly contractVersion: typeof P10_OFFLINE_SYNC_CONTRACT_VERSION;
  readonly schemaVersion: typeof P10_OFFLINE_SYNC_CONTRACT_VERSION;
  readonly eventId: P10OfflineEventId;
  readonly idempotencyKey: P10IdempotencyKey;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly eventType: P10OfflineEventType;
  readonly clientSequenceNumber: number;
  readonly expectedVisitAggregateVersion: number | null;
  readonly expectedVisitVersionToken: P10VersionToken | null;
  readonly refs: P10OfflineEventRefs;
  readonly payloadSummary: string;
  readonly payloadFingerprint: P10PayloadFingerprint;
  readonly eventOccurredAtUtc: P10IsoUtcTimestamp;
  readonly capturedAtUtc: P10IsoUtcTimestamp;
  readonly ingestedAtUtc: P10IsoUtcTimestamp | null;
  readonly deviceProvenance: P10OfflineDeviceProvenance;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly trace: P10TraceContext;
  readonly preservesOriginalPayload: true;
  readonly claimsDurableStorage: false;
}

// ---------------------------------------------------------------------------
// Queue Lifecycle & Bounded Retry / Recovery Contracts
// ---------------------------------------------------------------------------

export type P10OfflineQueueStatus =
  | 'PENDING'
  | 'SUBMITTED'
  | 'ACKNOWLEDGED'
  | 'RETRYABLE_FAILURE'
  | 'TERMINAL_FAILURE';

export const P10_OFFLINE_QUEUE_STATUSES: readonly P10OfflineQueueStatus[] = Object.freeze([
  'PENDING',
  'SUBMITTED',
  'ACKNOWLEDGED',
  'RETRYABLE_FAILURE',
  'TERMINAL_FAILURE',
] as const);

export const P10_OFFLINE_QUEUE_TERMINAL_STATUSES: ReadonlySet<P10OfflineQueueStatus> =
  new Set<P10OfflineQueueStatus>(['ACKNOWLEDGED', 'TERMINAL_FAILURE']);

export const P10_OFFLINE_QUEUE_TRANSITIONS: Readonly<
  Record<P10OfflineQueueStatus, readonly P10OfflineQueueStatus[]>
> = Object.freeze({
  PENDING: Object.freeze(['SUBMITTED', 'TERMINAL_FAILURE'] as const),
  SUBMITTED: Object.freeze(['ACKNOWLEDGED', 'RETRYABLE_FAILURE', 'TERMINAL_FAILURE'] as const),
  RETRYABLE_FAILURE: Object.freeze(['SUBMITTED', 'TERMINAL_FAILURE'] as const),
  ACKNOWLEDGED: Object.freeze([] as const),
  TERMINAL_FAILURE: Object.freeze([] as const),
});

export type P10SyncFailureKind = 'RETRYABLE' | 'TERMINAL';

export interface P10RetryMetadata {
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
  readonly nextRetryEligibleAtUtc: P10IsoUtcTimestamp | null;
  readonly lastFailureKind: P10SyncFailureKind | null;
  readonly lastFailureCode: string | null;
  readonly lastFailureReason: string | null;
  readonly requiresDeadLetter: boolean;
  readonly requiresManualReconciliation: boolean;
}

export interface P10OfflineQueueItem {
  readonly queueItemId: P10OfflineQueueItemId;
  readonly tenantId: TenantId;
  readonly event: P10OfflineFieldEvent;
  readonly status: P10OfflineQueueStatus;
  readonly enqueuedAtUtc: P10IsoUtcTimestamp;
  readonly lastTransitionAtUtc: P10IsoUtcTimestamp;
  readonly acknowledgedAtUtc: P10IsoUtcTimestamp | null;
  readonly retry: P10RetryMetadata;
  readonly preservesEventAcrossRetries: true;
  readonly claimsDurableStorage: false;
}

export interface P10QueueTransitionInput {
  readonly item: P10OfflineQueueItem;
  readonly targetStatus: P10OfflineQueueStatus;
  readonly transitionedAtUtc: P10IsoUtcTimestamp;
  readonly nextRetryEligibleAtUtc?: P10IsoUtcTimestamp | null;
  readonly failureCode?: string | null;
  readonly failureReason?: string | null;
}

// ---------------------------------------------------------------------------
// Idempotent Ingestion, Ordering & Conflict Contracts
// ---------------------------------------------------------------------------

export type P10IngestionOutcomeKind =
  | 'ACCEPTED_NEW'
  | 'EXACT_DUPLICATE_NOOP'
  | 'CONFLICTING_PAYLOAD_REUSE'
  | 'DUPLICATE_VISIT_TRANSITION'
  | 'DUPLICATE_GPS_EVIDENCE';

export interface P10IdempotentIngestionResult {
  readonly outcome: P10IngestionOutcomeKind;
  readonly shouldApply: boolean;
  readonly eventId: P10OfflineEventId;
  readonly existingEventId: P10OfflineEventId | null;
  readonly reason: string;
}

export interface P10SequenceAnalysisResult {
  readonly orderedEvents: readonly P10OfflineFieldEvent[];
  readonly detectedOutOfOrderEventIds: readonly P10OfflineEventId[];
  readonly missingSequenceNumbers: readonly number[];
  readonly duplicateSequenceNumbers: readonly number[];
  readonly nonMonotonicTimestampEventIds: readonly P10OfflineEventId[];
}

export type P10SyncConflictKind =
  | 'CONFLICTING_PAYLOAD_REUSE'
  | 'STALE_VISIT_VERSION'
  | 'INCOMPATIBLE_LIFECYCLE_TRANSITION'
  | 'TERMINAL_VISIT_CONFLICT'
  | 'DUPLICATE_VISIT_TRANSITION'
  | 'DUPLICATE_GPS_EVIDENCE'
  | 'SEQUENCE_GAP'
  | 'OUT_OF_ORDER_HISTORY';

export type P10SyncConflictResolutionStatus =
  | 'OPEN'
  | 'UNDER_REVIEW'
  | 'RESOLVED_ACCEPTED'
  | 'RESOLVED_REJECTED'
  | 'DISMISSED_DUPLICATE';

export interface P10SyncConflict {
  readonly conflictId: P10SyncConflictId;
  readonly tenantId: TenantId;
  readonly eventId: P10OfflineEventId;
  readonly visitId: P10FieldVisitId;
  readonly conflictKind: P10SyncConflictKind;
  readonly resolutionStatus: P10SyncConflictResolutionStatus;
  readonly autoResolved: false;
  readonly detectedAtUtc: P10IsoUtcTimestamp;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10OfflineSyncErrorCode {
  HostileInput = 'P10OS_HOSTILE_INPUT',
  MalformedInput = 'P10OS_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10OS_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10OS_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10OS_CROSS_TENANT_REFERENCE',
  InvalidEventType = 'P10OS_INVALID_EVENT_TYPE',
  InvalidSequenceNumber = 'P10OS_INVALID_SEQUENCE_NUMBER',
  TimestampContradiction = 'P10OS_TIMESTAMP_CONTRADICTION',
  PayloadFingerprintMismatch = 'P10OS_PAYLOAD_FINGERPRINT_MISMATCH',
  ConflictingPayloadReuse = 'P10OS_CONFLICTING_PAYLOAD_REUSE',
  DuplicateEvent = 'P10OS_DUPLICATE_EVENT',
  DuplicateGpsEvidence = 'P10OS_DUPLICATE_GPS_EVIDENCE',
  InvalidQueueStatus = 'P10OS_INVALID_QUEUE_STATUS',
  InvalidQueueTransition = 'P10OS_INVALID_QUEUE_TRANSITION',
  TerminalQueueItemLocked = 'P10OS_TERMINAL_QUEUE_ITEM_LOCKED',
  RetryExhausted = 'P10OS_RETRY_EXHAUSTED',
  InvalidRetryMetadata = 'P10OS_INVALID_RETRY_METADATA',
  MissingFailureDetails = 'P10OS_MISSING_FAILURE_DETAILS',
  MissingDeadLetterFlag = 'P10OS_MISSING_DEAD_LETTER_FLAG',
  HistoricalMutationForbidden = 'P10OS_HISTORICAL_MUTATION_FORBIDDEN',
  StaleVisitVersion = 'P10OS_STALE_VISIT_VERSION',
  InvalidLifecycleTransition = 'P10OS_INVALID_LIFECYCLE_TRANSITION',
  MissingProvenance = 'P10OS_MISSING_PROVENANCE',
  AuthorityBoundaryViolation = 'P10OS_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10OS_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10OS_FOUNDATION_VALIDATION_FAILED',
}

export interface P10OfflineSyncError {
  readonly code: P10OfflineSyncErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10OfflineSyncResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10OfflineSyncError[] };
