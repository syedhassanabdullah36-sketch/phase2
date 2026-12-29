/**
 * P10.14 — GPS Evidence & Verification Contracts.
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.13 for GPS evidence attached to field visits and customer-location
 * verification.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   mobile code, or background jobs.
 * - Zero offline synchronization (P10.15).
 * - Zero route optimization.
 * - Zero automatic fraud or misconduct detection.
 * - Never invents universal distance thresholds (strictly caller-supplied).
 * - Never infers customer identity from coordinates alone.
 * - Prevents AI-only verification upgrades and silent historical mutation.
 * - Zero edits to P10.01–P10.13, P5–P9, P11, F6, or `src/shared/index.ts`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import { P10_BEAT_MEMBERSHIP_CONTRACT_VERSION } from './beatCustomerMembershipContracts.ts';
import { P10_BEAT_CONTRACT_VERSION } from './beatDefinitionContracts.ts';
import { P10_RECURRENCE_CONTRACT_VERSION } from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  type P10CustomerGeoCoordinates,
  type P10CustomerLocationRecord,
  type P10CustomerReference,
} from './customerGeographyContracts.ts';
import { P10_DAILY_PLAN_CONTRACT_VERSION } from './dailyBeatPlanContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10ConcurrencyMetadata,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TraceContext,
  type P10VersionToken,
} from './fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  type P10FieldVisitId,
  type P10FieldVisitRecord,
  type P10FieldVisitVersionId,
} from './fieldVisitContracts.ts';
import { P10_PUBLISHED_PLAN_CONTRACT_VERSION } from './publishedBeatPlanContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import { P10_ASSIGNMENT_CONTRACT_VERSION } from './territoryAssignmentContracts.ts';
import {
  P10_GEO_CONTRACT_VERSION,
  P10_SUPPORTED_WGS84_CRS,
} from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

export const P10_GPS_EVIDENCE_CONTRACT_VERSION = 'p10.14.v1' as const;
export const P10_GPS_MAX_ACCURACY_METERS = 100_000 as const;
export const P10_GPS_MAX_ALTITUDE_METERS = 20_000 as const;
export const P10_GPS_MAX_TEXT_LENGTH = 500 as const;
export const P10_GPS_MAX_HISTORY_ENTRIES = 250 as const;
export const P10_GPS_SUPPORTED_CRS = P10_SUPPORTED_WGS84_CRS;

// ---------------------------------------------------------------------------
// Branded P10.14 Identifiers
// ---------------------------------------------------------------------------

declare const p10GpsEvidenceIdBrand: unique symbol;
declare const p10GpsEvidenceVersionIdBrand: unique symbol;
declare const p10GpsVerificationHistoryEntryIdBrand: unique symbol;

export type P10GpsEvidenceId = string & { readonly [p10GpsEvidenceIdBrand]: true };
export type P10GpsEvidenceVersionId = string & { readonly [p10GpsEvidenceVersionIdBrand]: true };
export type P10GpsVerificationHistoryEntryId = string & {
  readonly [p10GpsVerificationHistoryEntryIdBrand]: true;
};

export const P10_GPS_EVIDENCE_ID_PREFIX = 'gpse_' as const;
export const P10_GPS_EVIDENCE_VERSION_ID_PREFIX = 'gpsv_' as const;
export const P10_GPS_VERIFICATION_HISTORY_ENTRY_ID_PREFIX = 'gpvh_' as const;

export const asP10GpsEvidenceId = (v: string): P10GpsEvidenceId => v as P10GpsEvidenceId;
export const asP10GpsEvidenceVersionId = (v: string): P10GpsEvidenceVersionId =>
  v as P10GpsEvidenceVersionId;
export const asP10GpsVerificationHistoryEntryId = (
  v: string,
): P10GpsVerificationHistoryEntryId => v as P10GpsVerificationHistoryEntryId;

// ---------------------------------------------------------------------------
// Strict P10.14 Non-Claims
// ---------------------------------------------------------------------------

export interface P10GpsEvidenceNonClaims {
  readonly contractVersion: typeof P10_GPS_EVIDENCE_CONTRACT_VERSION;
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
  readonly hostDomainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly isPersisted: false;
  readonly infersCustomerIdentityFromCoordinates: false;
  readonly inventsUniversalDistanceThresholds: false;
  readonly declaresMisconductOrFraud: false;
  readonly allowsAiOnlyVerificationUpgrade: false;
  readonly silentlySelectsPreferredConflictWinner: false;
  readonly includesOfflineSync: false;
  readonly includesRouteOptimization: false;
  readonly introducesNewGovernanceSubsystem: false;
  readonly startsP1015OrLater: false;
}

export const P10_GPS_EVIDENCE_NON_CLAIMS: P10GpsEvidenceNonClaims = Object.freeze({
  contractVersion: P10_GPS_EVIDENCE_CONTRACT_VERSION,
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
  hostDomainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isPersisted: false as const,
  infersCustomerIdentityFromCoordinates: false as const,
  inventsUniversalDistanceThresholds: false as const,
  declaresMisconductOrFraud: false as const,
  allowsAiOnlyVerificationUpgrade: false as const,
  silentlySelectsPreferredConflictWinner: false as const,
  includesOfflineSync: false as const,
  includesRouteOptimization: false as const,
  introducesNewGovernanceSubsystem: false as const,
  startsP1015OrLater: false as const,
});

// ---------------------------------------------------------------------------
// Evidence Availability, Type, Source & Verification Lifecycle
// ---------------------------------------------------------------------------

export type P10GpsEvidenceAvailability = 'PRESENT' | 'MISSING' | 'UNAVAILABLE';

export type P10GpsEvidenceType =
  | 'ARRIVAL_FIX'
  | 'IN_SERVICE_FIX'
  | 'DEPARTURE_FIX'
  | 'MANUAL_PIN_CORRECTION'
  | 'SUPERVISOR_CHECK_FIX';

export const P10_GPS_EVIDENCE_TYPES: readonly P10GpsEvidenceType[] = Object.freeze([
  'ARRIVAL_FIX',
  'IN_SERVICE_FIX',
  'DEPARTURE_FIX',
  'MANUAL_PIN_CORRECTION',
  'SUPERVISOR_CHECK_FIX',
] as const);

export type P10GpsEvidenceSourceKind =
  | 'device_gnss'
  | 'device_fused_location'
  | 'manual_entry'
  | 'external_telemetry_ref'
  | 'unknown';

export type P10GpsVerificationStatus =
  | 'PENDING'
  | 'VERIFIED'
  | 'FAILED'
  | 'MANUAL_REVIEW_REQUIRED';

export const P10_GPS_VERIFICATION_STATUSES: readonly P10GpsVerificationStatus[] = Object.freeze([
  'PENDING',
  'VERIFIED',
  'FAILED',
  'MANUAL_REVIEW_REQUIRED',
] as const);

export const P10_GPS_VERIFICATION_TRANSITIONS: Readonly<
  Record<P10GpsVerificationStatus, readonly P10GpsVerificationStatus[]>
> = Object.freeze({
  PENDING: Object.freeze(['VERIFIED', 'FAILED', 'MANUAL_REVIEW_REQUIRED'] as const),
  MANUAL_REVIEW_REQUIRED: Object.freeze(['VERIFIED', 'FAILED'] as const),
  FAILED: Object.freeze(['MANUAL_REVIEW_REQUIRED'] as const),
  VERIFIED: Object.freeze(['MANUAL_REVIEW_REQUIRED'] as const),
});

export interface P10GpsDeviceProvenance {
  readonly sourceKind: P10GpsEvidenceSourceKind;
  readonly sourceRef: string;
  readonly deviceRef: string | null;
  readonly providerNote: string | null;
  readonly isMockLocationFlagged: boolean | null;
}

export interface P10GpsVerificationHistoryEntry {
  readonly entryId: P10GpsVerificationHistoryEntryId;
  readonly evidenceId: P10GpsEvidenceId;
  readonly evidenceVersionId: P10GpsEvidenceVersionId;
  readonly tenantId: TenantId;
  readonly previousStatus: P10GpsVerificationStatus | null;
  readonly nextStatus: P10GpsVerificationStatus;
  readonly reason: string | null;
  readonly sourceRef: string;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly recordedByActorId: ActorId;
  readonly actorKind: ActorKind;
}

// ---------------------------------------------------------------------------
// Core GPS Evidence Record & Inputs
// ---------------------------------------------------------------------------

export interface P10GpsEvidenceRecord {
  readonly contractVersion: typeof P10_GPS_EVIDENCE_CONTRACT_VERSION;
  readonly evidenceId: P10GpsEvidenceId;
  readonly evidenceVersionId: P10GpsEvidenceVersionId;
  readonly supersedesEvidenceVersionId: P10GpsEvidenceVersionId | null;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly visitId: P10FieldVisitId;
  readonly visitVersionId: P10FieldVisitVersionId;
  readonly customerRef: P10CustomerReference;
  readonly evidenceType: P10GpsEvidenceType;
  readonly availability: P10GpsEvidenceAvailability;
  readonly crs: string;
  readonly coordinates: P10CustomerGeoCoordinates | null;
  readonly capturedAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly isDelayedRecording: boolean;
  readonly delayReason: string | null;
  readonly missingReason: string | null;
  readonly provenance: P10GpsDeviceProvenance;
  readonly verificationStatus: P10GpsVerificationStatus;
  readonly verificationHistory: readonly P10GpsVerificationHistoryEntry[];
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
  readonly infersCustomerIdentityFromCoordinates: false;
  readonly declaresMisconductOrFraud: false;
  readonly preservesOriginalEvidence: true;
  readonly preservesVerificationHistory: true;
  readonly includesOfflineSync: false;
}

export interface P10CreateGpsEvidenceInput {
  readonly evidenceId: P10GpsEvidenceId;
  readonly evidenceVersionId: P10GpsEvidenceVersionId;
  readonly initialHistoryEntryId: P10GpsVerificationHistoryEntryId;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly visit: P10FieldVisitRecord;
  readonly customerRef: P10CustomerReference;
  readonly evidenceType: P10GpsEvidenceType;
  readonly availability: P10GpsEvidenceAvailability;
  readonly crs: string;
  readonly coordinates: P10CustomerGeoCoordinates | null;
  readonly capturedAtUtc: P10IsoUtcTimestamp;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly delayReason?: string | null;
  readonly missingReason?: string | null;
  readonly provenance: P10GpsDeviceProvenance;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext | null;
}

export interface P10GpsVerificationTransitionInput {
  readonly evidence: P10GpsEvidenceRecord;
  readonly newEvidenceVersionId: P10GpsEvidenceVersionId;
  readonly historyEntryId: P10GpsVerificationHistoryEntryId;
  readonly targetStatus: P10GpsVerificationStatus;
  readonly expectedAggregateVersion: number;
  readonly expectedVersionToken: P10VersionToken;
  readonly newVersionToken: P10VersionToken;
  readonly recordedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly reason: string | null;
  readonly sourceRef: string;
}

// ---------------------------------------------------------------------------
// Caller-Supplied Matching Policy & Result Contracts (Zero Universal Thresholds)
// ---------------------------------------------------------------------------

export interface P10GpsDistancePolicy {
  readonly maxMatchDistanceMeters: number;
  readonly maxAcceptableAccuracyMeters: number;
  readonly policySourceRef: string;
}

export type P10GpsMatchVerdict = 'MATCHED' | 'OUTSIDE_POLICY' | 'UNCERTAIN';

export type P10GpsMatchReason =
  | 'MATCHED_WITHIN_POLICY'
  | 'OUTSIDE_POLICY_RADIUS'
  | 'MISSING_GPS_EVIDENCE'
  | 'UNVERIFIED_OR_MISSING_CUSTOMER_LOCATION'
  | 'INSUFFICIENT_ACCURACY'
  | 'UNCERTAIN_BOUNDARY_OVERLAP';

export interface P10GpsLocationMatchInput {
  readonly evidence: P10GpsEvidenceRecord;
  readonly customerLocation: P10CustomerLocationRecord;
  readonly distancePolicy: P10GpsDistancePolicy;
}

export interface P10GpsLocationMatchResult {
  readonly verdict: P10GpsMatchVerdict;
  readonly matchReason: P10GpsMatchReason;
  readonly distanceMeters: number | null;
  readonly combinedUncertaintyMeters: number | null;
  readonly maxMatchDistanceMeters: number;
  readonly policySourceRef: string;
  readonly declaresMisconductOrFraud: false;
  readonly infersCustomerIdentity: false;
  readonly usesUniversalThreshold: false;
}

// ---------------------------------------------------------------------------
// Conflict Detection Contracts (Never Silently Picks a Winner)
// ---------------------------------------------------------------------------

export interface P10GpsEvidenceConflict {
  readonly evidenceIdA: P10GpsEvidenceId;
  readonly evidenceIdB: P10GpsEvidenceId;
  readonly conflictKind:
    | 'DUPLICATE_EVIDENCE'
    | 'COORDINATE_DISCREPANCY'
    | 'VERIFICATION_STATUS_CONFLICT';
  readonly distanceMeters: number | null;
  readonly message: string;
  readonly silentlyResolved: false;
}

// ---------------------------------------------------------------------------
// Error & Result Contracts
// ---------------------------------------------------------------------------

export enum P10GpsEvidenceErrorCode {
  HostileInput = 'P10GE_HOSTILE_INPUT',
  MalformedInput = 'P10GE_MALFORMED_INPUT',
  UnsupportedContractVersion = 'P10GE_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'P10GE_INVALID_IDENTIFIER',
  CrossTenantReference = 'P10GE_CROSS_TENANT_REFERENCE',
  VisitMismatch = 'P10GE_VISIT_MISMATCH',
  CustomerMismatch = 'P10GE_CUSTOMER_MISMATCH',
  InvalidCoordinates = 'P10GE_INVALID_COORDINATES',
  UnsupportedCrs = 'P10GE_UNSUPPORTED_CRS',
  InvalidAccuracy = 'P10GE_INVALID_ACCURACY',
  MissingReasonRequired = 'P10GE_MISSING_REASON_REQUIRED',
  InvalidEvidenceType = 'P10GE_INVALID_EVIDENCE_TYPE',
  TimestampContradiction = 'P10GE_TIMESTAMP_CONTRADICTION',
  MissingDelayReason = 'P10GE_MISSING_DELAY_REASON',
  InvalidDistancePolicy = 'P10GE_INVALID_DISTANCE_POLICY',
  InvalidVerificationStatus = 'P10GE_INVALID_VERIFICATION_STATUS',
  InvalidVerificationTransition = 'P10GE_INVALID_VERIFICATION_TRANSITION',
  MissingVerificationReason = 'P10GE_MISSING_VERIFICATION_REASON',
  DuplicateEvidence = 'P10GE_DUPLICATE_EVIDENCE',
  HistoricalMutationForbidden = 'P10GE_HISTORICAL_MUTATION_FORBIDDEN',
  StaleConcurrency = 'P10GE_STALE_CONCURRENCY',
  VersionConflict = 'P10GE_VERSION_CONFLICT',
  MissingProvenance = 'P10GE_MISSING_PROVENANCE',
  AuthorityBoundaryViolation = 'P10GE_AUTHORITY_BOUNDARY_VIOLATION',
  AiActorForbidden = 'P10GE_AI_ACTOR_FORBIDDEN',
  FoundationValidationFailed = 'P10GE_FOUNDATION_VALIDATION_FAILED',
}

export interface P10GpsEvidenceError {
  readonly code: P10GpsEvidenceErrorCode;
  readonly path: string;
  readonly message: string;
}

export type P10GpsEvidenceResult<T> =
  | { readonly ok: true; readonly value: T; readonly errors: readonly [] }
  | { readonly ok: false; readonly errors: readonly P10GpsEvidenceError[] };
