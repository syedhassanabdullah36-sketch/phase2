/**
 * P8.11 — Proof of Delivery (POD) & Evidence Integrity Contracts.
 *
 * Pure, DB-agnostic, immutable contracts defining POD evidence metadata,
 * explicit digest algorithm discrimination, upload/finalization separation,
 * independent verification history, privacy/retention policy references,
 * and history-preserving recovery playbooks.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - Zero binaries, zero public URLs, zero live object storage or uploads.
 * - Zero client-metadata or claimed-digest trust without independent verification.
 * - Valid POD evidence does NOT verify customer identity, prove physical delivery,
 *   establish commercial acceptance, settle invoices/cash, post inventory, or
 *   grant refunds/credit notes.
 * - Lifecycle authority delegates strictly to P8.04 (`pod_evidence` state machine).
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`,
 *   and P8.10 delivered/disputed/unresolved quantity separation.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryExceptionId,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type PodCaptureChannel,
  type PodEvidenceKind,
  type PodRecordId,
  type PodStatus,
  type PodVerificationId,
} from './deliveryContracts.ts';
import type { UntrustedClientClaims } from './deliveryWorkflowEngine.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import type { ScaledQuantity } from './quantity.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  TenantContext,
  TenantId,
} from './security.ts';
import type { DispatchManifestId } from './transferContracts.ts';

export const POD_GOVERNANCE_VERSION = 'p8.11.v1' as const;

export const POD_NON_CLAIMS = Object.freeze({
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  verifiesCustomerIdentity: false as const,
  provesPhysicalDelivery: false as const,
  establishesCommercialAcceptance: false as const,
  settlesInvoiceOrReceipt: false as const,
  postsInventoryMovement: false as const,
  grantsRefundOrCreditNote: false as const,
  enablesWarehousePosting: false as const,
  isLiveObjectStorage: false as const,
  isUploadImplemented: false as const,
  isLiveEncryption: false as const,
  isLiveAccessControl: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
  trustsClientMetadataOrDigest: false as const,
  containsBinaryPayload: false as const,
});

// ---------------------------------------------------------------------------
// Evidence Categories, Algorithms, Upload & Verification States
// ---------------------------------------------------------------------------

/** Explicit supported digest algorithms — mirrors P8.03/P8.04/P8.06 lowercase 64-hex SHA-256. */
export const SUPPORTED_POD_DIGEST_ALGORITHMS = Object.freeze(['sha256'] as const);
export type SupportedPodDigestAlgorithm = (typeof SUPPORTED_POD_DIGEST_ALGORITHMS)[number];

export type PodDigestSource = 'client_claimed' | 'server_computed_verified';

export interface PodDigestSpec {
  /** Explicitly identified digest algorithm; unknown/weak algorithms (md5, sha1, none) fail closed. */
  readonly algorithm: string;
  /** Lowercase hexadecimal digest string. */
  readonly valueHex: string;
  /** Distinguishes untrusted client-claimed digests from server-computed verification digests. */
  readonly source: PodDigestSource;
}

export type PodEvidenceCategory =
  | 'customer_acknowledgement_signature'
  | 'delivery_photo'
  | 'document_receipt_image'
  | 'refusal_or_failed_delivery'
  | 'exception_evidence'
  | 'other_permitted';

export const RESTRICTED_POD_EVIDENCE_CATEGORIES: ReadonlySet<PodEvidenceCategory> = new Set([
  'customer_acknowledgement_signature',
  'document_receipt_image',
]);

export const POD_CATEGORY_TO_KIND_MAP: Readonly<Record<PodEvidenceCategory, PodEvidenceKind>> =
  Object.freeze({
    customer_acknowledgement_signature: 'signature',
    delivery_photo: 'photo',
    document_receipt_image: 'recipient_ack',
    refusal_or_failed_delivery: 'refusal_evidence',
    exception_evidence: 'photo',
    other_permitted: 'recipient_ack',
  });

export type PodUploadFinalizationState =
  | 'captured_local'
  | 'upload_pending'
  | 'upload_interrupted'
  | 'upload_finalized'
  | 'upload_rejected';

export type PodVerificationDecision =
  | 'unverified'
  | 'verified'
  | 'rejected_tampered'
  | 'rejected_insufficient'
  | 'rejected_policy'
  | 'disputed'
  | 'verification_unavailable';

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum PodErrorCode {
  CrossTenantMismatch = 'DLV_POD_CROSS_TENANT_MISMATCH',
  BindingMismatch = 'DLV_POD_BINDING_MISMATCH',
  UnsupportedAlgorithm = 'DLV_POD_UNSUPPORTED_ALGORITHM',
  DigestMalformed = 'DLV_POD_DIGEST_MALFORMED',
  DigestMismatch = 'DLV_POD_DIGEST_MISMATCH',
  ClientDigestUntrusted = 'DLV_POD_CLIENT_DIGEST_UNTRUSTED',
  CorruptOrUnreadable = 'DLV_POD_CORRUPT_OR_UNREADABLE',
  PolicyMissingOrUnratified = 'DLV_POD_POLICY_MISSING_OR_UNRATIFIED',
  MediaTypeNotAllowed = 'DLV_POD_MEDIA_TYPE_NOT_ALLOWED',
  FileSizeOutOfBounds = 'DLV_POD_FILE_SIZE_OUT_OF_BOUNDS',
  MalformedMetadata = 'DLV_POD_MALFORMED_METADATA',
  DuplicateEvidenceRef = 'DLV_POD_DUPLICATE_EVIDENCE_REF',
  DuplicateOperation = 'DLV_POD_DUPLICATE_OPERATION',
  IdempotencyPayloadConflict = 'DLV_POD_IDEMPOTENCY_CONFLICT',
  TimestampAnomaly = 'DLV_POD_TIMESTAMP_ANOMALY',
  UploadIncompleteOrRejected = 'DLV_POD_UPLOAD_INCOMPLETE_OR_REJECTED',
  VerificationUnavailable = 'DLV_POD_VERIFICATION_UNAVAILABLE',
  AuthUnavailable = 'DLV_POD_AUTH_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_POD_UNTRUSTED_AUTH_CLAIM',
  AiActorForbidden = 'DLV_POD_AI_ACTOR_FORBIDDEN',
  SodViolation = 'DLV_POD_SOD_VIOLATION',
  HistoryOverwriteForbidden = 'DLV_POD_HISTORY_OVERWRITE_FORBIDDEN',
  UnauthorizedReplacementOrDeletion = 'DLV_POD_UNAUTHORIZED_REPLACEMENT_OR_DELETION',
  SupersededEvidenceLocked = 'DLV_POD_SUPERSEDED_EVIDENCE_LOCKED',
  PublicUrlForbidden = 'DLV_POD_PUBLIC_URL_FORBIDDEN',
  EmbeddedBinaryForbidden = 'DLV_POD_EMBEDDED_BINARY_FORBIDDEN',
  RestrictedAccessAuditRequired = 'DLV_POD_RESTRICTED_ACCESS_AUDIT_REQUIRED',
  RetentionConflict = 'DLV_POD_RETENTION_CONFLICT',
  InvalidTransition = 'DLV_POD_INVALID_TRANSITION',
  QuantityDistinctionInvalid = 'DLV_POD_QUANTITY_DISTINCTION_INVALID',
  NonClaimBoundaryBreach = 'DLV_POD_NON_CLAIM_BOUNDARY_BREACH',
}

export interface PodGovernanceIssue {
  readonly code: PodErrorCode;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Immutable Policy, Audit, History & Metadata Contracts
// ---------------------------------------------------------------------------

export interface PodRetentionPolicyRef {
  readonly policyId: string;
  readonly tenantId: TenantId;
  /** Whether P8-OD-01 / owner retention policy has been formally ratified. */
  readonly policyRatified: boolean;
  readonly retentionDays: number;
  readonly deletionEligibleAfterUtc: string | null;
  readonly legalHoldActive: boolean;
  readonly maxByteLength: number;
  readonly allowedContentTypes: readonly string[];
  readonly restrictedCategoryRequiresAudit: boolean;
  readonly allowOtherPermittedCategory: boolean;
}

export interface PodAccessAuditRef {
  readonly accessAuditId: string;
  readonly tenantId: TenantId;
  readonly podRecordId: PodRecordId;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly accessPurpose: string;
  readonly accessedAtUtc: string;
  /** Strictly non-public retrieval reference; never a public URL. */
  readonly retrievalChannel: 'authorized_private_stream_ref';
}

export interface PodVerificationHistoryEntry {
  readonly verificationId: PodVerificationId;
  readonly podRecordId: PodRecordId;
  readonly tenantId: TenantId;
  readonly verifierActorId: ActorId;
  readonly verifierActorKind: ActorKind;
  readonly decision: PodVerificationDecision;
  readonly algorithm: string;
  readonly observedDigestHex: string;
  readonly expectedDigestHex: string | null;
  readonly reason: string;
  readonly verifiedAtUtc: string;
}

/** Preserves P8.10 distinction between delivered, disputed, and unresolved quantities. */
export interface PodOutcomeQuantityContext {
  readonly expectedQty: ScaledQuantity;
  readonly deliveredQty: ScaledQuantity;
  readonly disputedQty: ScaledQuantity;
  readonly unresolvedQty: ScaledQuantity;
  readonly notDeliveredQty: ScaledQuantity;
}

export interface PodEvidenceRecordMetadata {
  readonly contractVersion: typeof POD_GOVERNANCE_VERSION;
  readonly podRecordId: PodRecordId;
  readonly evidenceRefId: string;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly manifestId: DispatchManifestId;
  readonly category: PodEvidenceCategory;
  readonly evidenceKind: PodEvidenceKind;
  readonly declaredPurpose: string;
  readonly captureChannel: PodCaptureChannel;
  readonly creatorActorId: ActorId;
  readonly creatorActorKind: ActorKind;
  /** Client/device capture timestamp (UTC ISO-8601). Distinct from server receipt. */
  readonly capturedAtUtc: string;
  /** Server receipt timestamp (UTC ISO-8601). Null until server acknowledges upload receipt. */
  readonly serverReceivedAtUtc: string | null;
  readonly objectKey: string | null;
  readonly contentType: string;
  readonly byteLength: number;
  readonly writeOnce: boolean;
  readonly uploadState: PodUploadFinalizationState;
  readonly podStatus: PodStatus;
  readonly claimedDigest: PodDigestSpec;
  readonly serverComputedDigest: PodDigestSpec | null;
  readonly isCorruptOrUnreadable: boolean;
  readonly retentionPolicyRefId: string;
  readonly rejectionRefId: string | null;
  readonly rejectionReason: string | null;
  readonly disputeExceptionId: DeliveryExceptionId | null;
  readonly supersedesPodRecordId: PodRecordId | null;
  readonly supersededByPodRecordId: PodRecordId | null;
  readonly revocationRefId: string | null;
  readonly revocationReason: string | null;
  readonly publicUrlProvided: boolean;
  readonly embeddedBinaryProvided: boolean;
  readonly verificationHistory: readonly PodVerificationHistoryEntry[];
}

export interface PodExpectedBindingContext {
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly manifestId: DispatchManifestId;
}

export interface PodAuthContext {
  readonly authResolverAvailable: boolean;
  readonly verificationServiceAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
  readonly untrustedClientClaims?: UntrustedClientClaims | null;
}

export type PodRequestedAction =
  | 'register_capture'
  | 'finalize_upload'
  | 'verify_evidence'
  | 'reject_tampered'
  | 'reject_insufficient'
  | 'dispute_evidence'
  | 'supersede_evidence'
  | 'retrieve_evidence'
  | 'delete_evidence';

export interface EvaluatePodEvidenceInput {
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly action: PodRequestedAction;
  readonly currentPodStatus: PodStatus;
  readonly targetPodStatus: PodStatus;
  readonly currentVersion: number;
  readonly expectedVersion: number;
  readonly record: PodEvidenceRecordMetadata;
  readonly expectedBinding: PodExpectedBindingContext;
  readonly retentionPolicy: PodRetentionPolicyRef | null;
  readonly accessAuditRef: PodAccessAuditRef | null;
  readonly quantityContext: PodOutcomeQuantityContext | null;
  readonly existingEvidenceRefIds: readonly string[];
  readonly existingPodRecordIds: readonly PodRecordId[];
  readonly auth: PodAuthContext;
  readonly evaluatedAtUtc: string;
  readonly maxAllowedClockSkewMs: number | null;
  readonly reason: string | null;
  readonly evidenceKeys: readonly string[];
  readonly referenceKeys: readonly string[];
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

export interface PodOutcomeGovernanceStages {
  readonly evidenceCaptured: boolean;
  readonly uploadPending: boolean;
  readonly uploadFinalized: boolean;
  readonly integrityVerified: boolean;
  readonly evidenceAcceptedUnderPolicy: boolean;
  readonly podOutcomeEligibleForReview: boolean;
  readonly podOutcomeDisputedOrRejected: boolean;
}

export interface PodEvaluationOutcome {
  readonly governanceVersion: typeof POD_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly nextVersion: number | null;
  readonly stages: PodOutcomeGovernanceStages;
  readonly p804PodTransitionAllowed: boolean;
  readonly preservedVerificationHistoryIds: readonly PodVerificationId[];
  readonly hasDisputedOrUnresolvedQuantity: boolean;
  readonly requiresServerSideAuthorization: true;
  readonly issues: readonly PodGovernanceIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly verifiesCustomerIdentity: false;
  readonly provesPhysicalDelivery: false;
  readonly establishesCommercialAcceptance: false;
  readonly settlesInvoiceOrReceipt: false;
  readonly postsInventoryMovement: false;
  readonly grantsRefundOrCreditNote: false;
  readonly enablesWarehousePosting: false;
  readonly isLiveObjectStorage: false;
  readonly isUploadImplemented: false;
  readonly isLiveEncryption: false;
  readonly isLiveAccessControl: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
  readonly trustsClientMetadataOrDigest: false;
  readonly containsBinaryPayload: false;
}

// ---------------------------------------------------------------------------
// 10 History-Preserving POD Recovery Playbooks
// ---------------------------------------------------------------------------

export type PodRecoveryScenario =
  | 'upload_interrupted'
  | 'digest_mismatch'
  | 'corrupt_or_unreadable_evidence'
  | 'wrong_stop_or_attempt_binding'
  | 'duplicate_evidence_submission'
  | 'unauthorized_replacement_attempt'
  | 'customer_disputes_evidence'
  | 'evidence_rejected_under_policy'
  | 'retention_or_access_conflict'
  | 'verification_service_unavailable';

export interface PodRecoveryPlaybook {
  readonly scenario: PodRecoveryScenario;
  readonly preservesOriginalEvidenceHistory: true;
  readonly autoVerifiesPod: false;
  readonly autoCompletesDelivery: false;
  readonly deletesOriginalEvidence: false;
  readonly requiresExceptionOrReason: boolean;
  readonly requiresIndependentReviewer: boolean;
  readonly recommendedAction: string;
}

export const POD_RECOVERY_PLAYBOOKS: Readonly<Record<PodRecoveryScenario, PodRecoveryPlaybook>> =
  Object.freeze({
    upload_interrupted: Object.freeze({
      scenario: 'upload_interrupted',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: false,
      requiresIndependentReviewer: false,
      recommendedAction:
        'Keep POD in pending_upload / upload_interrupted; retry using the same idempotencyKey and re-verify server-computed SHA-256 digest before finalization.',
    }),
    digest_mismatch: Object.freeze({
      scenario: 'digest_mismatch',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: true,
      requiresIndependentReviewer: true,
      recommendedAction:
        'Mark record rejected_tampered, retain original metadata and digests immutably, open critical pod_tampered DeliveryException, and capture a new superseding PodRecordId.',
    }),
    corrupt_or_unreadable_evidence: Object.freeze({
      scenario: 'corrupt_or_unreadable_evidence',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: true,
      requiresIndependentReviewer: true,
      recommendedAction:
        'Reject unreadable evidence as rejected_insufficient while preserving capture history; request fresh capture linked via supersedesPodRecordId.',
    }),
    wrong_stop_or_attempt_binding: Object.freeze({
      scenario: 'wrong_stop_or_attempt_binding',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: true,
      requiresIndependentReviewer: true,
      recommendedAction:
        'Reject cross-stop or cross-attempt binding; revoke record without deletion and submit correctly bound evidence under a new PodRecordId.',
    }),
    duplicate_evidence_submission: Object.freeze({
      scenario: 'duplicate_evidence_submission',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: false,
      requiresIndependentReviewer: false,
      recommendedAction:
        'Return idempotent acknowledgement only when operationId and SHA-256 request hash match; reject conflicting payloads or duplicate evidenceRefIds.',
    }),
    unauthorized_replacement_attempt: Object.freeze({
      scenario: 'unauthorized_replacement_attempt',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: true,
      requiresIndependentReviewer: true,
      recommendedAction:
        'Block overwrite/deletion of existing POD; require independent authorization and a new PodRecordId referencing supersedesPodRecordId.',
    }),
    customer_disputes_evidence: Object.freeze({
      scenario: 'customer_disputes_evidence',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: true,
      requiresIndependentReviewer: true,
      recommendedAction:
        'Place evidence in expired_disputed, apply legal hold blocking deletion, preserve disputed/unresolved quantities separately, and escalate to DeliveryException.',
    }),
    evidence_rejected_under_policy: Object.freeze({
      scenario: 'evidence_rejected_under_policy',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: true,
      requiresIndependentReviewer: true,
      recommendedAction:
        'Preserve rejected record immutably under rejected_insufficient with policy reason; collect compliant evidence via a new PodRecordId.',
    }),
    retention_or_access_conflict: Object.freeze({
      scenario: 'retention_or_access_conflict',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: true,
      requiresIndependentReviewer: true,
      recommendedAction:
        'Fail closed on deletion/retrieval; honor active legal holds and unresolved disputes until ratified P8-OD-01 retention policy clears access.',
    }),
    verification_service_unavailable: Object.freeze({
      scenario: 'verification_service_unavailable',
      preservesOriginalEvidenceHistory: true,
      autoVerifiesPod: false,
      autoCompletesDelivery: false,
      deletesOriginalEvidence: false,
      requiresExceptionOrReason: false,
      requiresIndependentReviewer: true,
      recommendedAction:
        'Hold POD in uploaded_unverified with verification_unavailable; never auto-verify or accept client-claimed digests until verification service recovers.',
    }),
  });

export function getPodRecoveryPlaybook(scenario: PodRecoveryScenario): PodRecoveryPlaybook {
  return POD_RECOVERY_PLAYBOOKS[scenario];
}
