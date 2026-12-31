/**
 * P10.22 — Security, Privacy & Operational Resilience Contracts (`p10.22.v1`).
 *
 * Pure, database-agnostic, isomorphic TypeScript contracts layered on
 * P10.01–P10.21 for tenant isolation, authorization boundaries, GPS/location
 * privacy & purpose limitation, sensitive-data classification/minimization/
 * retention/deletion semantics, evidence provenance & integrity checks,
 * idempotency/replay protection, optimistic concurrency, offline trust
 * boundaries, operational failure classification & recovery, and immutable
 * versioned security decision history.
 *
 * STRICT BOUNDARIES:
 * - Pure contracts only: zero DB schemas, migrations, persistence, HTTP APIs,
 *   UI views, workers, KMS/HSM integrations, or runtime RLS enforcement.
 * - Advisory/deterministic only: NEVER performs I/O or mutates operational records.
 * - P11 remains unresolved read-only; no canonical EmployeeId, identity, or
 *   authorization integration is invented or claimed.
 * - GPS evidence alone NEVER proves a customer visit.
 * - Client-generated timestamps, identifiers, and evidence are UNTRUSTED.
 * - Non-cryptographic `fnv1aHex64` fingerprints (`secf_`) do NOT provide
 *   cryptographic integrity, tamper-proof evidence, or durable audit guarantees.
 * - Zero edits to P10.01–P10.21, P5–P9, P11, `src/shared/index.ts`, or
 *   `server/db/unitOfWork.ts`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`.
 */

import { P10_CONFLICT_CONTRACT_VERSION } from './assignmentConflictContracts.ts';
import { P10_BEAT_MEMBERSHIP_CONTRACT_VERSION } from './beatCustomerMembershipContracts.ts';
import { P10_BEAT_CONTRACT_VERSION } from './beatDefinitionContracts.ts';
import { P10_RECURRENCE_CONTRACT_VERSION } from './beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import { P10_CUSTOMER_GEO_CONTRACT_VERSION } from './customerGeographyContracts.ts';
import { P10_DAILY_PLAN_CONTRACT_VERSION } from './dailyBeatPlanContracts.ts';
import {
  DELIVERY_CONTRACT_VERSION,
  DELIVERY_LOCK_SUB_TIER,
} from './deliveryContracts.ts';
import { P10_FIELD_EXCEPTION_CONTRACT_VERSION } from './fieldExceptionContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  type P10ConcurrencyMetadata,
  type P10EntityKind,
  type P10IsoUtcTimestamp,
  type P10TenantContextSource,
  type P10TenantScopedRef,
  type P10TraceContext,
  type P10ValidTimeRange,
  type P10VersionToken,
} from './fieldSalesFoundationContracts.ts';
import { P10_FIELD_VISIT_CONTRACT_VERSION } from './fieldVisitContracts.ts';
import { P10_GPS_EVIDENCE_CONTRACT_VERSION } from './gpsEvidenceContracts.ts';
import { P10_OFFLINE_SYNC_CONTRACT_VERSION } from './offlineSyncContracts.ts';
import { OUTLET_IDENTITY_CONTRACT_VERSION } from './outletIdentityContracts.ts';
import {
  P10_CROSS_DOMAIN_CONTRACT_VERSION,
  type P10IntegrationDomainId,
} from './p10CrossDomainIntegrationContracts.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import { P10_PUBLISHED_PLAN_CONTRACT_VERSION } from './publishedBeatPlanContracts.ts';
import { P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION } from './routeIntelligenceContracts.ts';
import { P10_SALES_ATTRIBUTION_CONTRACT_VERSION } from './salesAttributionContracts.ts';
import { SALES_ORDER_CONTRACT_VERSION } from './salesOrderContracts.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  PermissionCode,
  TenantId,
} from './security.ts';
import { P10_TERRITORY_ANALYTICS_CONTRACT_VERSION } from './territoryAnalyticsContracts.ts';
import { P10_ASSIGNMENT_CONTRACT_VERSION } from './territoryAssignmentContracts.ts';
import { P10_TERRITORY_ECONOMICS_CONTRACT_VERSION } from './territoryEconomicsContracts.ts';
import { P10_GEO_CONTRACT_VERSION } from './territoryGeospatialContracts.ts';
import { P10_TERRITORY_CONTRACT_VERSION } from './territoryHierarchyContracts.ts';
import { VAN_SALES_CONTRACT_VERSION } from './vanSalesContracts.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

// ---------------------------------------------------------------------------
// Version & Safety Constants
// ---------------------------------------------------------------------------

export const P10_TERRITORY_SECURITY_CONTRACT_VERSION = 'p10.22.v1' as const;
export const P10_SECURITY_MAX_TEXT_LENGTH = 500 as const;
export const P10_SECURITY_MAX_REFS = 200 as const;
export const P10_SECURITY_MAX_FIELDS = 100 as const;
export const P10_SECURITY_MAX_SEEN_EVENTS = 2_000 as const;
export const P10_SECURITY_MAX_CLOCK_SKEW_SECONDS = 86_400 as const;
export const P10_SECURITY_MAX_BACKOFF_MS = 86_400_000 as const;
export const P10_SECURITY_MAX_RETRY_ATTEMPTS = 20 as const;
export const P10_SECURITY_MAX_RETENTION_DAYS = 3_650 as const;
export const P10_SECURITY_MAX_BATCH_SIZE = 1_000 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers & Prefixes
// ---------------------------------------------------------------------------

declare const p10SecurityPolicyIdBrand: unique symbol;
declare const p10SecurityPolicyVersionIdBrand: unique symbol;
declare const p10SecurityDecisionIdBrand: unique symbol;
declare const p10SecurityFingerprintBrand: unique symbol;
declare const p10ResilienceCaseIdBrand: unique symbol;

export type P10SecurityPolicyId = string & {
  readonly [p10SecurityPolicyIdBrand]: true;
};
export type P10SecurityPolicyVersionId = string & {
  readonly [p10SecurityPolicyVersionIdBrand]: true;
};
export type P10SecurityDecisionId = string & {
  readonly [p10SecurityDecisionIdBrand]: true;
};
export type P10SecurityFingerprint = string & {
  readonly [p10SecurityFingerprintBrand]: true;
};
export type P10ResilienceCaseId = string & {
  readonly [p10ResilienceCaseIdBrand]: true;
};

export const P10_SECURITY_POLICY_ID_PREFIX = 'secp_' as const;
export const P10_SECURITY_POLICY_VERSION_ID_PREFIX = 'secv_' as const;
export const P10_SECURITY_DECISION_ID_PREFIX = 'secd_' as const;
export const P10_SECURITY_FINGERPRINT_PREFIX = 'secf_' as const;
export const P10_RESILIENCE_CASE_ID_PREFIX = 'rslc_' as const;

export const asP10SecurityPolicyId = (v: string): P10SecurityPolicyId =>
  v as P10SecurityPolicyId;
export const asP10SecurityPolicyVersionId = (v: string): P10SecurityPolicyVersionId =>
  v as P10SecurityPolicyVersionId;
export const asP10SecurityDecisionId = (v: string): P10SecurityDecisionId =>
  v as P10SecurityDecisionId;
export const asP10SecurityFingerprint = (v: string): P10SecurityFingerprint =>
  v as P10SecurityFingerprint;
export const asP10ResilienceCaseId = (v: string): P10ResilienceCaseId =>
  v as P10ResilienceCaseId;

// ---------------------------------------------------------------------------
// Explicit Non-Claims Ledger
// ---------------------------------------------------------------------------

export interface P10TerritorySecurityNonClaims {
  readonly contractVersion: typeof P10_TERRITORY_SECURITY_CONTRACT_VERSION;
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
  readonly fieldExceptionVersion: typeof P10_FIELD_EXCEPTION_CONTRACT_VERSION;
  readonly crossDomainVersion: typeof P10_CROSS_DOMAIN_CONTRACT_VERSION;
  readonly salesAttributionVersion: typeof P10_SALES_ATTRIBUTION_CONTRACT_VERSION;
  readonly territoryAnalyticsVersion: typeof P10_TERRITORY_ANALYTICS_CONTRACT_VERSION;
  readonly territoryEconomicsVersion: typeof P10_TERRITORY_ECONOMICS_CONTRACT_VERSION;
  readonly p5PartyIdentityVersion: typeof PARTY_IDENTITY_CONTRACT_VERSION;
  readonly p5OutletIdentityVersion: typeof OUTLET_IDENTITY_CONTRACT_VERSION;
  readonly p6SalesOrderVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly p8DeliveryVersion: typeof DELIVERY_CONTRACT_VERSION;
  readonly p8DeliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly p9VanSalesVersion: typeof VAN_SALES_CONTRACT_VERSION;
  readonly hostDomainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly isPersisted: false;
  readonly hasHttpApi: false;
  readonly hasUi: false;
  readonly hasBackgroundWorkers: false;
  readonly hasExternalKmsOrHsm: false;
  readonly hasRuntimeRlsEnforcement: false;
  readonly hasCryptographicVerification: false;
  readonly hasDurableImmutableAuditLog: false;
  readonly usesDeterministicNonCryptoFingerprint: true;
  readonly hasCanonicalP11Authorization: false;
  readonly hasCanonicalP11EmployeeId: false;
  readonly ownsCustomerIdentity: false;
  readonly ownsOrderOrSalesAuthority: false;
  readonly ownsDeliveryAuthority: false;
  readonly ownsVanSalesAuthority: false;
  readonly treatsGpsAloneAsVisitProof: false;
  readonly allowsCrossTenantFallback: false;
  readonly trustsClientTimestampsOrIds: false;
  readonly exposesUnnecessaryPreciseLocation: false;
  readonly performsIo: false;
  readonly mutatesOperationalRecords: false;
  readonly startsP1023: false;
}

export const P10_TERRITORY_SECURITY_NON_CLAIMS: P10TerritorySecurityNonClaims =
  Object.freeze({
    contractVersion: P10_TERRITORY_SECURITY_CONTRACT_VERSION,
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
    fieldExceptionVersion: P10_FIELD_EXCEPTION_CONTRACT_VERSION,
    crossDomainVersion: P10_CROSS_DOMAIN_CONTRACT_VERSION,
    salesAttributionVersion: P10_SALES_ATTRIBUTION_CONTRACT_VERSION,
    territoryAnalyticsVersion: P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
    territoryEconomicsVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
    p5PartyIdentityVersion: PARTY_IDENTITY_CONTRACT_VERSION,
    p5OutletIdentityVersion: OUTLET_IDENTITY_CONTRACT_VERSION,
    p6SalesOrderVersion: SALES_ORDER_CONTRACT_VERSION,
    p8DeliveryVersion: DELIVERY_CONTRACT_VERSION,
    p8DeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
    p9VanSalesVersion: VAN_SALES_CONTRACT_VERSION,
    hostDomainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    isPersisted: false as const,
    hasHttpApi: false as const,
    hasUi: false as const,
    hasBackgroundWorkers: false as const,
    hasExternalKmsOrHsm: false as const,
    hasRuntimeRlsEnforcement: false as const,
    hasCryptographicVerification: false as const,
    hasDurableImmutableAuditLog: false as const,
    usesDeterministicNonCryptoFingerprint: true as const,
    hasCanonicalP11Authorization: false as const,
    hasCanonicalP11EmployeeId: false as const,
    ownsCustomerIdentity: false as const,
    ownsOrderOrSalesAuthority: false as const,
    ownsDeliveryAuthority: false as const,
    ownsVanSalesAuthority: false as const,
    treatsGpsAloneAsVisitProof: false as const,
    allowsCrossTenantFallback: false as const,
    trustsClientTimestampsOrIds: false as const,
    exposesUnnecessaryPreciseLocation: false as const,
    performsIo: false as const,
    mutatesOperationalRecords: false as const,
    startsP1023: false as const,
  });

// ---------------------------------------------------------------------------
// Closed-Set Security, Privacy & Resilience Classifications
// ---------------------------------------------------------------------------

export type P10SecurityPolicyLifecycleStatus =
  | 'DRAFT'
  | 'ACTIVE'
  | 'DEPRECATED'
  | 'RETIRED';

export const P10_SECURITY_POLICY_TRANSITIONS: Readonly<
  Record<P10SecurityPolicyLifecycleStatus, readonly P10SecurityPolicyLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'RETIRED'] as const),
  ACTIVE: Object.freeze(['DEPRECATED', 'RETIRED'] as const),
  DEPRECATED: Object.freeze(['RETIRED'] as const),
  RETIRED: Object.freeze([] as const),
});

export type P10SecurityDecisionOutcome =
  | 'ALLOW'
  | 'ALLOW_MINIMIZED'
  | 'DENY'
  | 'ESCALATE_REVIEW';

export type P10LocationPurpose =
  | 'VISIT_VERIFICATION_REVIEW'
  | 'TERRITORY_BOUNDARY_AUDIT'
  | 'ROUTE_DEVIATION_ANALYSIS'
  | 'AGGREGATE_COVERAGE_ANALYTICS'
  | 'INCIDENT_INVESTIGATION'
  | 'MARKETING_PROFILING'
  | 'CONTINUOUS_BACKGROUND_TRACKING'
  | 'UNSPECIFIED';

export const P10_ALLOWED_LOCATION_PURPOSES: ReadonlySet<P10LocationPurpose> = new Set([
  'VISIT_VERIFICATION_REVIEW',
  'TERRITORY_BOUNDARY_AUDIT',
  'ROUTE_DEVIATION_ANALYSIS',
  'AGGREGATE_COVERAGE_ANALYTICS',
  'INCIDENT_INVESTIGATION',
]);

export const P10_PROHIBITED_LOCATION_PURPOSES: ReadonlySet<P10LocationPurpose> = new Set([
  'MARKETING_PROFILING',
  'CONTINUOUS_BACKGROUND_TRACKING',
  'UNSPECIFIED',
]);

export type P10LocationPrecisionLevel =
  | 'SUPPRESSED'
  | 'TERRITORY_ONLY'
  | 'POSTAL_ZONE'
  | 'ROUNDED_1KM'
  | 'ROUNDED_100M'
  | 'EXACT_COORDINATES';

export const P10_LOCATION_PRECISION_ORDER: readonly P10LocationPrecisionLevel[] =
  Object.freeze([
    'SUPPRESSED',
    'TERRITORY_ONLY',
    'POSTAL_ZONE',
    'ROUNDED_1KM',
    'ROUNDED_100M',
    'EXACT_COORDINATES',
  ] as const);

export type P10DataSensitivityClass =
  | 'PUBLIC'
  | 'INTERNAL'
  | 'CONFIDENTIAL_COMMERCIAL'
  | 'PERSONAL_IDENTIFIABLE'
  | 'PRECISE_LOCATION'
  | 'RESTRICTED_SECURITY';

export type P10RetentionDisposition =
  | 'ACTIVE_RETENTION'
  | 'ARCHIVED_MINIMIZED'
  | 'ELIGIBLE_FOR_DELETION'
  | 'LEGAL_HOLD'
  | 'ANONYMIZED_ONLY';

export type P10IntegrityCheckLevel =
  | 'CONTRACT_STRUCTURAL_ONLY'
  | 'NON_CRYPTO_FINGERPRINT_FNV1A64'
  | 'EXTERNAL_CRYPTO_DIGEST_DECLARED_UNVERIFIED';

export type P10IntegrityOutcome =
  | 'STRUCTURALLY_CONSISTENT'
  | 'FINGERPRINT_MATCHED_NON_CRYPTO'
  | 'EXTERNAL_DIGEST_UNVERIFIED'
  | 'TAMPER_SUSPECTED'
  | 'PROVENANCE_INCOMPLETE';

export type P10ReplayOutcome =
  | 'ACCEPTED_FIRST_SEEN'
  | 'DUPLICATE_IDEMPOTENT_NOOP'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'REPLAY_REJECTED'
  | 'CLOCK_SKEW_REJECTED'
  | 'TENANT_ISOLATION_VIOLATION';

export type P10ConcurrencyOutcome =
  | 'ACCEPTED_CURRENT'
  | 'STALE_VERSION_CONFLICT'
  | 'VERSION_TOKEN_MISMATCH'
  | 'CONCURRENT_DIVERGENCE'
  | 'HISTORICAL_REVISION_IMMUTABLE'
  | 'TENANT_ISOLATION_VIOLATION';

export type P10OperationalFailureCategory =
  | 'TRANSIENT_INFRASTRUCTURE'
  | 'RATE_LIMIT_THROTTLED'
  | 'OPTIMISTIC_CONCURRENCY_CONFLICT'
  | 'VALIDATION_CONTRACT_FAILURE'
  | 'AUTH_OR_TENANT_DENIAL'
  | 'INTEGRITY_TAMPER_SUSPECTED'
  | 'PARTIAL_CROSS_DOMAIN_DIVERGENCE'
  | 'REPLAY_OR_DUPLICATE_CONFLICT'
  | 'UNRECOVERABLE_POLICY_VIOLATION';

export type P10RecoveryAction =
  | 'RETRY_WITH_BACKOFF'
  | 'RELOAD_AND_RECONCILE'
  | 'MANUAL_RECONCILIATION'
  | 'DEAD_LETTER_AND_ALERT'
  | 'REJECT_NO_RETRY'
  | 'ESCALATE_SECURITY_REVIEW';

// ---------------------------------------------------------------------------
// Versioned Security & Privacy Policy Contract
// ---------------------------------------------------------------------------

export interface P10SecurityPolicyRecord {
  readonly contractVersion: typeof P10_TERRITORY_SECURITY_CONTRACT_VERSION;
  readonly policyId: P10SecurityPolicyId;
  readonly policyVersionId: P10SecurityPolicyVersionId;
  readonly supersedesPolicyVersionId: P10SecurityPolicyVersionId | null;
  readonly revisionNumber: number;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly lifecycleStatus: P10SecurityPolicyLifecycleStatus;
  readonly effectiveWindow: P10ValidTimeRange;
  readonly allowedLocationPurposes: readonly P10LocationPurpose[];
  readonly maxLocationPrecisionByPurpose: Readonly<
    Partial<Record<P10LocationPurpose, P10LocationPrecisionLevel>>
  >;
  readonly maxRetentionDaysByClass: Readonly<
    Record<P10DataSensitivityClass, number>
  >;
  readonly allowExactLocationForAiActors: false;
  readonly maxClockSkewPastSeconds: number;
  readonly maxClockSkewFutureSeconds: number;
  readonly replayWindowSeconds: number;
  readonly maxOfflineBatchSize: number;
  readonly maxRetryAttempts: number;
  readonly baseRetryBackoffMs: number;
  readonly maxRetryBackoffMs: number;
  readonly changeReason: string | null;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly concurrency: P10ConcurrencyMetadata;
  readonly trace: P10TraceContext;
  readonly advisoryOnly: true;
  readonly mutatesOperationalRecords: false;
  readonly hasCanonicalP11Authorization: false;
}

// ---------------------------------------------------------------------------
// Tenant Isolation & Authorization Evaluation Contracts
// ---------------------------------------------------------------------------

export interface P10TenantIsolationEvaluationInput {
  readonly trustedTenantId: TenantId;
  readonly contextTenantId: TenantId | null;
  readonly contextTenantSource: P10TenantContextSource | null;
  readonly isStateMutating: boolean;
  readonly involvesSensitiveData: boolean;
  readonly referencedEntities: readonly P10TenantScopedRef[];
  readonly allowImplicitFallback?: boolean;
}

export interface P10TenantIsolationEvaluationResult {
  readonly outcome: P10SecurityDecisionOutcome;
  readonly allowed: boolean;
  readonly violations: readonly string[];
  readonly allowsCrossTenantFallback: false;
}

export interface P10AuthorizationEvaluationInput {
  readonly policy: P10SecurityPolicyRecord;
  readonly principal: AuthPrincipal;
  readonly trustedTenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly targetTenantId: TenantId;
  readonly requiredPermission: PermissionCode;
  readonly isStateMutating: boolean;
  readonly accessesSensitiveData: boolean;
  readonly modifiesSecurityPolicy: boolean;
  readonly requestsPrivacyOverride: boolean;
  readonly claimsCanonicalP11Verification?: boolean;
  readonly evaluatedAtUtc: P10IsoUtcTimestamp;
}

export interface P10AuthorizationEvaluationResult {
  readonly outcome: P10SecurityDecisionOutcome;
  readonly allowed: boolean;
  readonly reasons: readonly string[];
  readonly p11CanonicalAuthorizationVerified: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly advisoryOnly: true;
}

// ---------------------------------------------------------------------------
// Location Privacy & Sensitive-Data Governance Contracts
// ---------------------------------------------------------------------------

export interface P10LocationPrivacyEvaluationInput {
  readonly policy: P10SecurityPolicyRecord;
  readonly trustedTenantId: TenantId;
  readonly subjectTenantId: TenantId;
  readonly actorKind: ActorKind;
  readonly purpose: P10LocationPurpose;
  readonly requestedPrecision: P10LocationPrecisionLevel;
  readonly hasExplicitOperationalBasis: boolean;
  readonly claimsVisitProofFromGpsAlone: boolean;
  readonly ageDays: number;
  readonly underLegalHold: boolean;
  readonly evaluatedAtUtc: P10IsoUtcTimestamp;
}

export interface P10LocationPrivacyEvaluationResult {
  readonly outcome: P10SecurityDecisionOutcome;
  readonly allowed: boolean;
  readonly grantedPrecision: P10LocationPrecisionLevel;
  readonly retentionDisposition: P10RetentionDisposition;
  readonly gpsAloneProvesVisit: false;
  readonly reasons: readonly string[];
  readonly advisoryOnly: true;
}

export interface P10DataFieldClassification {
  readonly fieldName: string;
  readonly sensitivity: P10DataSensitivityClass;
  readonly requiredForPurpose: boolean;
  readonly redactWhenMinimized: boolean;
  readonly maskWhenExported: boolean;
}

export interface P10DataMinimizationInput {
  readonly policy: P10SecurityPolicyRecord;
  readonly trustedTenantId: TenantId;
  readonly subjectTenantId: TenantId;
  readonly actorKind: ActorKind;
  readonly highestSensitivity: P10DataSensitivityClass;
  readonly ageDays: number;
  readonly underLegalHold: boolean;
  readonly hasUnresolvedReconciliation: boolean;
  readonly deletionRequested: boolean;
  readonly fields: readonly P10DataFieldClassification[];
  readonly evaluatedAtUtc: P10IsoUtcTimestamp;
}

export interface P10DataMinimizationResult {
  readonly outcome: P10SecurityDecisionOutcome;
  readonly allowedFields: readonly string[];
  readonly redactedFields: readonly string[];
  readonly maskedFields: readonly string[];
  readonly retentionDisposition: P10RetentionDisposition;
  readonly deletionPermitted: boolean;
  readonly reasons: readonly string[];
  readonly advisoryOnly: true;
}

// ---------------------------------------------------------------------------
// Evidence Provenance & Integrity Contracts
// ---------------------------------------------------------------------------

export interface P10EvidenceProvenanceInput {
  readonly trustedTenantId: TenantId;
  readonly tenantId: TenantId;
  readonly entityKind: P10EntityKind;
  readonly sourceDomain: P10IntegrationDomainId;
  readonly sourceRecordId: string;
  readonly capturedAtUtc: P10IsoUtcTimestamp | null;
  readonly serverReceivedAtUtc: P10IsoUtcTimestamp | null;
  readonly clientProvided: boolean;
  readonly checkLevel: P10IntegrityCheckLevel;
  readonly expectedFingerprint: string | null;
  readonly actualFingerprint: string | null;
  readonly declaredExternalDigest: string | null;
  readonly claimsCryptographicProof: boolean;
  readonly claimsDurableTamperProofLog: boolean;
  readonly claimsVisitProofFromGpsAlone: boolean;
}

export interface P10EvidenceProvenanceResult {
  readonly integrityOutcome: P10IntegrityOutcome;
  readonly accepted: boolean;
  readonly isCryptographicallyVerified: false;
  readonly isTamperProof: false;
  readonly hasDurableImmutableAuditLog: false;
  readonly gpsAloneProvesVisit: false;
  readonly clientEvidenceIsSelfAuthoritative: false;
  readonly issues: readonly string[];
}

// ---------------------------------------------------------------------------
// Idempotency, Replay & Concurrency Contracts
// ---------------------------------------------------------------------------

export interface P10SeenEventSummary {
  readonly tenantId: TenantId;
  readonly eventId: string;
  readonly idempotencyKey: string;
  readonly payloadFingerprint: string;
  readonly nonce: string | null;
  readonly serverReceivedAtUtc: P10IsoUtcTimestamp;
}

export interface P10ReplayCheckInput {
  readonly policy: P10SecurityPolicyRecord;
  readonly trustedTenantId: TenantId;
  readonly tenantId: TenantId;
  readonly eventId: string;
  readonly idempotencyKey: string;
  readonly payloadFingerprint: string;
  readonly nonce: string | null;
  readonly clientCapturedAtUtc: P10IsoUtcTimestamp;
  readonly serverReceivedAtUtc: P10IsoUtcTimestamp;
  readonly seenEvents: readonly P10SeenEventSummary[];
}

export interface P10ReplayCheckResult {
  readonly outcome: P10ReplayOutcome;
  readonly shouldProcess: boolean;
  readonly matchedEventId: string | null;
  readonly skewSeconds: number;
  readonly reasons: readonly string[];
}

export interface P10ConcurrencyCheckInput {
  readonly trustedTenantId: TenantId;
  readonly recordTenantId: TenantId;
  readonly expectedAggregateVersion: number;
  readonly currentAggregateVersion: number;
  readonly expectedVersionToken: P10VersionToken;
  readonly currentVersionToken: P10VersionToken;
  readonly currentRecordIsTerminalOrSuperseded: boolean;
  readonly currentMetadata: P10ConcurrencyMetadata;
}

export interface P10ConcurrencyCheckResult {
  readonly outcome: P10ConcurrencyOutcome;
  readonly accepted: boolean;
  readonly requiresReload: boolean;
  readonly reasons: readonly string[];
}

// ---------------------------------------------------------------------------
// Offline Sync Trust Boundary Contracts
// ---------------------------------------------------------------------------

export interface P10OfflineTrustEvaluationInput {
  readonly policy: P10SecurityPolicyRecord;
  readonly trustedTenantId: TenantId;
  readonly envelopeTenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly deviceId: string;
  readonly batchEventCount: number;
  readonly sequenceNumber: number;
  readonly clientCapturedAtUtc: P10IsoUtcTimestamp;
  readonly serverReceivedAtUtc: P10IsoUtcTimestamp | null;
  readonly payloadFingerprint: string;
  readonly clientClaimsServerVerified: boolean;
  readonly clientClaimsVisitVerified: boolean;
  readonly clientClaimsRoleOverride: boolean;
  readonly clientRequestsTenantBypass: boolean;
}

export interface P10OfflineTrustEvaluationResult {
  readonly outcome: P10SecurityDecisionOutcome;
  readonly acceptedForQuarantinedIngestion: boolean;
  readonly clientEvidenceIsSelfAuthoritative: false;
  readonly gpsAloneProvesVisit: false;
  readonly skewSeconds: number | null;
  readonly violations: readonly string[];
}

// ---------------------------------------------------------------------------
// Operational Failure, Retry & Reconciliation Contracts
// ---------------------------------------------------------------------------

export interface P10OperationalFailureInput {
  readonly policy: P10SecurityPolicyRecord;
  readonly caseId: P10ResilienceCaseId;
  readonly trustedTenantId: TenantId;
  readonly tenantId: TenantId;
  readonly category: P10OperationalFailureCategory;
  readonly attemptCount: number;
  readonly sourceDomain: P10IntegrationDomainId;
  readonly errorSummary: string;
  readonly trace: P10TraceContext;
}

export interface P10OperationalFailureResult {
  readonly caseId: P10ResilienceCaseId;
  readonly category: P10OperationalFailureCategory;
  readonly retryable: boolean;
  readonly recoveryAction: P10RecoveryAction;
  readonly recommendedBackoffMs: number;
  readonly attemptsRemaining: number;
  readonly requiresManualReconciliation: boolean;
  readonly requiresSecurityReview: boolean;
  readonly deadLetterRecommended: boolean;
  readonly preservesEventForReplay: boolean;
  readonly advisoryOnly: true;
  readonly reasons: readonly string[];
}

// ---------------------------------------------------------------------------
// Immutable Security Decision Record & Audit Provenance
// ---------------------------------------------------------------------------

export interface P10SecurityDecisionRecord {
  readonly contractVersion: typeof P10_TERRITORY_SECURITY_CONTRACT_VERSION;
  readonly decisionId: P10SecurityDecisionId;
  readonly supersedesDecisionId: P10SecurityDecisionId | null;
  readonly revisionNumber: number;
  readonly tenantId: TenantId;
  readonly tenantSource: P10TenantContextSource;
  readonly policyId: P10SecurityPolicyId;
  readonly policyVersionId: P10SecurityPolicyVersionId;
  readonly decisionDomain:
    | 'TENANT_ISOLATION'
    | 'AUTHORIZATION'
    | 'LOCATION_PRIVACY'
    | 'DATA_MINIMIZATION'
    | 'EVIDENCE_PROVENANCE'
    | 'REPLAY_IDEMPOTENCY'
    | 'OPTIMISTIC_CONCURRENCY'
    | 'OFFLINE_TRUST_BOUNDARY'
    | 'OPERATIONAL_FAILURE';
  readonly outcome: P10SecurityDecisionOutcome;
  readonly reasons: readonly string[];
  readonly evaluatedAtUtc: P10IsoUtcTimestamp;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly trace: P10TraceContext;
  readonly decisionFingerprint: P10SecurityFingerprint;
  readonly isCryptographicallyVerified: false;
  readonly isDurableAuditLog: false;
  readonly p11CanonicalAuthorizationVerified: false;
  readonly advisoryOnly: true;
  readonly mutatesOperationalRecords: false;
  readonly preservesDecisionHistory: true;
}

// ---------------------------------------------------------------------------
// Error Codes & Result Envelope
// ---------------------------------------------------------------------------

export enum P10TerritorySecurityErrorCode {
  MalformedInput = 'P10TS_MALFORMED_INPUT',
  HostileInput = 'P10TS_HOSTILE_INPUT',
  FoundationValidationFailed = 'P10TS_FOUNDATION_VALIDATION_FAILED',
  TenantMismatch = 'P10TS_TENANT_MISMATCH',
  UntrustedTenantSource = 'P10TS_UNTRUSTED_TENANT_SOURCE',
  AiActorForbidden = 'P10TS_AI_ACTOR_FORBIDDEN',
  InvalidContractVersion = 'P10TS_INVALID_CONTRACT_VERSION',
  InvalidIdentifier = 'P10TS_INVALID_IDENTIFIER',
  InvalidPolicy = 'P10TS_INVALID_POLICY',
  InvalidLifecycleTransition = 'P10TS_INVALID_LIFECYCLE_TRANSITION',
  MissingChangeReason = 'P10TS_MISSING_CHANGE_REASON',
  HistoricalMutationForbidden = 'P10TS_HISTORICAL_MUTATION_FORBIDDEN',
  InvalidTimestamp = 'P10TS_INVALID_TIMESTAMP',
  InvalidPermission = 'P10TS_INVALID_PERMISSION',
  InvalidPurpose = 'P10TS_INVALID_PURPOSE',
  InvalidPrecision = 'P10TS_INVALID_PRECISION',
  InvalidFingerprint = 'P10TS_INVALID_FINGERPRINT',
  FingerprintMismatch = 'P10TS_FINGERPRINT_MISMATCH',
  NonClaimBreach = 'P10TS_NON_CLAIM_BREACH',
  LimitExceeded = 'P10TS_LIMIT_EXCEEDED',
}

export interface P10TerritorySecurityError {
  readonly code: P10TerritorySecurityErrorCode;
  readonly field: string;
  readonly message: string;
}

export type P10TerritorySecurityResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly P10TerritorySecurityError[] };
