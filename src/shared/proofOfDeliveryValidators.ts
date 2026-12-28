/**
 * P8.11 — Pure Proof of Delivery (POD) & Evidence Integrity Validators.
 *
 * Fail-closed deterministic evaluator delegating lifecycle state transitions
 * strictly to P8.04 (`evaluateDeliveryTransition` on `pod_evidence`) and
 * reusing P8.06 invariants (`validatePodEvidenceIntegrityInvariant`,
 * `validateAuthorityBoundariesInvariant`) while enforcing:
 * - Tenant isolation & strict trip/stop/attempt/manifest binding
 * - Explicit digest algorithm discrimination (`sha256` only, lowercase 64-hex)
 * - Untrusted client-claimed digest vs server-computed verification digest
 * - Media content-type allowlist & bounded file sizes under ratified policy only
 * - Capture vs server-receipt timestamp consistency
 * - Privacy guards: zero public URLs, zero embedded binaries, audit refs for
 *   restricted categories, legal-hold/retention protection
 * - Immutable evidence history & authorized supersession (no overwrite/delete)
 * - Distinct evaluation of all 7 POD outcome governance stages
 * - P8.10 delivered / disputed / unresolved exact BigInt quantity preservation
 * - NO_AI, SoD, MW-GAP-10 auth availability, verification service availability,
 *   idempotency & optimistic concurrency
 *
 * Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DELIVERY_LOCK_SUB_TIER,
  MAX_POD_BYTE_LENGTH,
  type PodStatus,
} from './deliveryContracts.ts';
import {
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  type DeliveryTransitionPreconditionFacts,
} from './deliveryWorkflowContracts.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import {
  validateAuthorityBoundariesInvariant,
  validatePodEvidenceIntegrityInvariant,
} from './deliveryWorkflowInvariants.ts';
import { evaluateDeliveryTransition } from './deliveryWorkflowValidators.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  POD_CATEGORY_TO_KIND_MAP,
  POD_GOVERNANCE_VERSION,
  POD_NON_CLAIMS,
  PodErrorCode,
  RESTRICTED_POD_EVIDENCE_CATEGORIES,
  SUPPORTED_POD_DIGEST_ALGORITHMS,
  type EvaluatePodEvidenceInput,
  type PodDigestSpec,
  type PodEvaluationOutcome,
  type PodGovernanceIssue,
  type PodOutcomeGovernanceStages,
} from './proofOfDeliveryContracts.ts';
import { ActorKind } from './security.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const NON_EMPTY_ID_MAX = 128;

const TERMINAL_POD_STATUSES: ReadonlySet<PodStatus> = new Set([
  'verified',
  'rejected_tampered',
  'rejected_insufficient',
  'expired_disputed',
]);

const TRANSITION_ACTIONS = new Set([
  'finalize_upload',
  'verify_evidence',
  'reject_tampered',
  'reject_insufficient',
  'dispute_evidence',
]);

const SUPPORTED_ALG_SET: ReadonlySet<string> = new Set(SUPPORTED_POD_DIGEST_ALGORITHMS);

function isNonEmptyBounded(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function parseUtcMs(raw: string | null): number | null {
  if (typeof raw !== 'string' || !ISO_UTC_RE.test(raw)) {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function isValidScaledNonNeg(v: unknown): v is bigint {
  return typeof v === 'bigint' && v >= 0n && v <= MAX_INVENTORY_SCALED_QUANTITY;
}

function hasUntrustedOverride(input: EvaluatePodEvidenceInput): boolean {
  const claims = input.auth.untrustedClientClaims;
  if (!claims) return false;
  return (
    claims.bypassAuth === true ||
    claims.bypassSod === true ||
    claims.assertedApproved === true ||
    (typeof claims.assertedTenantId === 'string' &&
      claims.assertedTenantId !== input.expectedBinding.tenantId) ||
    (typeof claims.assertedActorId === 'string' &&
      claims.assertedActorId !== input.auth.principal.actorId)
  );
}

function validateDigestSpec(
  spec: PodDigestSpec,
  label: string,
  ref: string,
  issues: PodGovernanceIssue[],
): { algorithmSupported: boolean; formatValid: boolean } {
  const alg = typeof spec.algorithm === 'string' ? spec.algorithm : '';
  if (!SUPPORTED_ALG_SET.has(alg)) {
    issues.push({
      code: PodErrorCode.UnsupportedAlgorithm,
      severity: 'error',
      ref,
      message: `${label} digest algorithm '${alg || 'missing'}' is unsupported; only 'sha256' is permitted.`,
      recoveryGuidance: 'Compute an explicit SHA-256 digest over the evidence bytes.',
    });
    return { algorithmSupported: false, formatValid: false };
  }
  if (typeof spec.valueHex !== 'string' || !SHA256_HEX_RE.test(spec.valueHex)) {
    issues.push({
      code: PodErrorCode.DigestMalformed,
      severity: 'error',
      ref,
      message: `${label} SHA-256 digest must be lowercase 64-character hexadecimal.`,
      recoveryGuidance: 'Provide a valid lowercase 64-hex SHA-256 digest.',
    });
    return { algorithmSupported: true, formatValid: false };
  }
  return { algorithmSupported: true, formatValid: true };
}

function buildOutcome(params: {
  allowed: boolean;
  idempotentReplay: boolean;
  nextVersion: number | null;
  stages: PodOutcomeGovernanceStages;
  p804PodTransitionAllowed: boolean;
  preservedVerificationHistoryIds: readonly string[];
  hasDisputedOrUnresolvedQuantity: boolean;
  issues: readonly PodGovernanceIssue[];
  workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
}): PodEvaluationOutcome {
  return Object.freeze({
    governanceVersion: POD_GOVERNANCE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    allowed: params.allowed,
    idempotentReplay: params.idempotentReplay,
    nextVersion: params.nextVersion,
    stages: Object.freeze({ ...params.stages }),
    p804PodTransitionAllowed: params.p804PodTransitionAllowed,
    preservedVerificationHistoryIds: Object.freeze(
      params.preservedVerificationHistoryIds as PodEvaluationOutcome['preservedVerificationHistoryIds'],
    ),
    hasDisputedOrUnresolvedQuantity: params.hasDisputedOrUnresolvedQuantity,
    requiresServerSideAuthorization: true as const,
    issues: Object.freeze(params.issues.map((i) => Object.freeze({ ...i }))),
    workflowDiagnostics: Object.freeze(
      params.workflowDiagnostics.map((d) => Object.freeze({ ...d })),
    ),
    verifiesCustomerIdentity: POD_NON_CLAIMS.verifiesCustomerIdentity,
    provesPhysicalDelivery: POD_NON_CLAIMS.provesPhysicalDelivery,
    establishesCommercialAcceptance: POD_NON_CLAIMS.establishesCommercialAcceptance,
    settlesInvoiceOrReceipt: POD_NON_CLAIMS.settlesInvoiceOrReceipt,
    postsInventoryMovement: POD_NON_CLAIMS.postsInventoryMovement,
    grantsRefundOrCreditNote: POD_NON_CLAIMS.grantsRefundOrCreditNote,
    enablesWarehousePosting: POD_NON_CLAIMS.enablesWarehousePosting,
    isLiveObjectStorage: POD_NON_CLAIMS.isLiveObjectStorage,
    isUploadImplemented: POD_NON_CLAIMS.isUploadImplemented,
    isLiveEncryption: POD_NON_CLAIMS.isLiveEncryption,
    isLiveAccessControl: POD_NON_CLAIMS.isLiveAccessControl,
    isLiveAuthorization: POD_NON_CLAIMS.isLiveAuthorization,
    isPersisted: POD_NON_CLAIMS.isPersisted,
    trustsClientMetadataOrDigest: POD_NON_CLAIMS.trustsClientMetadataOrDigest,
    containsBinaryPayload: POD_NON_CLAIMS.containsBinaryPayload,
  });
}

/**
 * Pure, deterministic, fail-closed POD & evidence integrity evaluator.
 */
export function evaluatePodEvidence(input: EvaluatePodEvidenceInput): PodEvaluationOutcome {
  const issues: PodGovernanceIssue[] = [];
  const workflowDiagnostics: DeliveryWorkflowDiagnostic[] = [];
  const { record, expectedBinding, auth } = input;
  const preservedHistoryIds = record.verificationHistory.map((h) => h.verificationId);

  // 1. Authority boundary non-claims (reuse P8.06 invariant).
  if (input.requestedAuthorityClaims) {
    const boundaryDiags = validateAuthorityBoundariesInvariant(
      'pod_evidence',
      input.requestedAuthorityClaims,
      input.operationId,
    );
    if (boundaryDiags.length > 0) {
      workflowDiagnostics.push(...boundaryDiags);
      issues.push({
        code: PodErrorCode.NonClaimBoundaryBreach,
        severity: 'error',
        ref: record.podRecordId,
        message: 'Requested authority claims violate P8.11 POD non-claim boundaries.',
        recoveryGuidance:
          'POD evidence must never claim stock, reservation, invoice, receipt, refund, or warehouse posting authority.',
      });
    }
  }

  // 2. Fail closed on unavailable auth resolver or unverified tenant context.
  if (!auth.authResolverAvailable || auth.tenantContext.source !== 'auth_token') {
    issues.push({
      code: PodErrorCode.AuthUnavailable,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Server-side authentication resolver is unavailable or tenant context is unverified.',
      recoveryGuidance: 'Fail closed until server-verified auth_token context is available.',
    });
  }

  // 3. Reject untrusted client authorization/approval/bypass claims.
  if (hasUntrustedOverride(input)) {
    issues.push({
      code: PodErrorCode.UntrustedAuthClaim,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Untrusted client authorization, tenant, or bypass claims are rejected.',
      recoveryGuidance: 'Remove client-asserted auth/bypass claims; rely solely on server context.',
    });
  }

  // 4. NO_AI for evidence acceptance, capture, approval, and consequential actions.
  const actorsToCheck: Array<{ label: string; kind: ActorKind | null }> = [
    { label: 'principal', kind: auth.principal.actorKind },
    { label: 'creator', kind: record.creatorActorKind },
    { label: 'approver', kind: auth.approverActorKind },
    { label: 'access_audit_actor', kind: input.accessAuditRef?.actorKind ?? null },
    ...record.verificationHistory.map((h) => ({
      label: `history:${h.verificationId}`,
      kind: h.verifierActorKind,
    })),
  ];
  for (const a of actorsToCheck) {
    if (a.kind === ActorKind.AiAgent) {
      issues.push({
        code: PodErrorCode.AiActorForbidden,
        severity: 'error',
        ref: record.podRecordId,
        message: `AI actor is forbidden for POD role '${a.label}' (NO_AI).`,
        recoveryGuidance: 'Require an authenticated human actor for POD evidence governance.',
      });
    }
  }

  // 5. Tenant isolation across every bound reference.
  const expectedTenant = expectedBinding.tenantId;
  if (
    record.tenantId !== expectedTenant ||
    auth.tenantContext.tenantId !== expectedTenant ||
    auth.principal.tenantId !== expectedTenant ||
    (input.retentionPolicy !== null && input.retentionPolicy.tenantId !== expectedTenant) ||
    (input.accessAuditRef !== null && input.accessAuditRef.tenantId !== expectedTenant) ||
    record.verificationHistory.some((h) => h.tenantId !== expectedTenant)
  ) {
    issues.push({
      code: PodErrorCode.CrossTenantMismatch,
      severity: 'error',
      ref: record.podRecordId,
      message: 'One or more POD references cross tenant boundaries.',
      recoveryGuidance: 'Reject cross-tenant evidence permanently; never link across tenants.',
    });
  }

  // 6. Trip / stop / attempt / manifest binding check.
  if (
    record.tripId !== expectedBinding.tripId ||
    record.stopId !== expectedBinding.stopId ||
    record.attemptId !== expectedBinding.attemptId ||
    record.manifestId !== expectedBinding.manifestId
  ) {
    issues.push({
      code: PodErrorCode.BindingMismatch,
      severity: 'error',
      ref: record.podRecordId,
      message: 'POD trip, stop, attempt, or manifest binding does not match expected context.',
      recoveryGuidance:
        'Revoke mismatched evidence without deletion and resubmit under a new PodRecordId bound to the correct stop/attempt.',
    });
  }

  // 7. Required metadata sanity, category/kind alignment, no public URLs, no embedded binaries.
  if (
    !isNonEmptyBounded(record.podRecordId, NON_EMPTY_ID_MAX) ||
    !isNonEmptyBounded(record.evidenceRefId, NON_EMPTY_ID_MAX) ||
    !isNonEmptyBounded(record.declaredPurpose, 256) ||
    !isNonEmptyBounded(record.contentType, 128) ||
    !isNonEmptyBounded(record.retentionPolicyRefId, NON_EMPTY_ID_MAX) ||
    !SHA256_HEX_RE.test(input.requestHashSha256) ||
    !isNonEmptyBounded(input.operationId, NON_EMPTY_ID_MAX)
  ) {
    issues.push({
      code: PodErrorCode.MalformedMetadata,
      severity: 'error',
      ref: record.podRecordId || null,
      message: 'Required POD metadata identifiers, declaredPurpose, contentType, or request hash are missing or malformed.',
      recoveryGuidance: 'Supply complete, bounded, non-empty metadata fields and lowercase 64-hex requestHashSha256.',
    });
  }

  if (POD_CATEGORY_TO_KIND_MAP[record.category] !== record.evidenceKind) {
    issues.push({
      code: PodErrorCode.MalformedMetadata,
      severity: 'error',
      ref: record.podRecordId,
      message: `POD evidenceKind '${record.evidenceKind}' does not match category '${record.category}'.`,
      recoveryGuidance: 'Align evidenceKind with the declared PodEvidenceCategory mapping.',
    });
  }

  if (record.publicUrlProvided) {
    issues.push({
      code: PodErrorCode.PublicUrlForbidden,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Public URLs are strictly forbidden for POD evidence.',
      recoveryGuidance: 'Use tenant-scoped private object keys and authorized retrieval references only.',
    });
  }

  if (record.embeddedBinaryProvided) {
    issues.push({
      code: PodErrorCode.EmbeddedBinaryForbidden,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Embedded binary payloads are strictly forbidden in POD domain contracts.',
      recoveryGuidance: 'Keep binary payloads outside domain contracts and store metadata references only.',
    });
  }

  // 8. Idempotency & duplicate evidence checks.
  let idempotentReplay = false;
  if (input.priorOperationHashes && input.priorOperationHashes.has(input.operationId)) {
    const priorHash = input.priorOperationHashes.get(input.operationId);
    if (priorHash === input.requestHashSha256) {
      idempotentReplay = true;
    } else {
      issues.push({
        code: PodErrorCode.IdempotencyPayloadConflict,
        severity: 'error',
        ref: input.operationId,
        message: 'operationId was previously used with a different SHA-256 request payload.',
        recoveryGuidance: 'Reject conflicting replay; issue a new operationId for intentional changes.',
      });
    }
  }

  if (
    !idempotentReplay &&
    input.action === 'register_capture' &&
    (input.existingEvidenceRefIds.includes(record.evidenceRefId) ||
      input.existingPodRecordIds.includes(record.podRecordId))
  ) {
    issues.push({
      code: PodErrorCode.DuplicateEvidenceRef,
      severity: 'error',
      ref: record.evidenceRefId,
      message: 'Duplicate evidenceRefId or podRecordId already exists for this scope.',
      recoveryGuidance: 'Do not resubmit existing evidence; create a new superseding PodRecordId if replacing.',
    });
  }

  // 9. Optimistic concurrency check.
  if (
    !Number.isSafeInteger(input.currentVersion) ||
    !Number.isSafeInteger(input.expectedVersion) ||
    input.currentVersion < 0 ||
    input.currentVersion !== input.expectedVersion
  ) {
    issues.push({
      code: PodErrorCode.MalformedMetadata,
      severity: 'error',
      ref: record.podRecordId,
      message: `Version mismatch: expectedVersion=${input.expectedVersion} vs currentVersion=${input.currentVersion}.`,
      recoveryGuidance: 'Reload latest POD version before re-evaluating.',
    });
  }

  // 10. Retention, media type, file size & privacy policy checks (fail closed if missing/unratified).
  const policy = input.retentionPolicy;
  let policyAccepted = false;
  if (
    !policy ||
    !policy.policyRatified ||
    policy.policyId !== record.retentionPolicyRefId ||
    !Number.isSafeInteger(policy.retentionDays) ||
    policy.retentionDays <= 0 ||
    !Number.isSafeInteger(policy.maxByteLength) ||
    policy.maxByteLength <= 0 ||
    policy.maxByteLength > MAX_POD_BYTE_LENGTH ||
    policy.allowedContentTypes.length === 0
  ) {
    issues.push({
      code: PodErrorCode.PolicyMissingOrUnratified,
      severity: 'error',
      ref: record.retentionPolicyRefId,
      message: 'POD retention/media policy is missing, mismatched, or unratified (P8-OD-01).',
      recoveryGuidance: 'Fail closed until a ratified tenant-scoped retention and media policy is supplied.',
    });
  } else {
    policyAccepted = true;
    if (record.category === 'other_permitted' && !policy.allowOtherPermittedCategory) {
      policyAccepted = false;
      issues.push({
        code: PodErrorCode.PolicyMissingOrUnratified,
        severity: 'error',
        ref: record.category,
        message: "Category 'other_permitted' is not explicitly enabled under the active policy.",
        recoveryGuidance: 'Use an explicitly permitted evidence category or ratify policy expansion.',
      });
    }
    if (!policy.allowedContentTypes.includes(record.contentType)) {
      policyAccepted = false;
      issues.push({
        code: PodErrorCode.MediaTypeNotAllowed,
        severity: 'error',
        ref: record.contentType,
        message: `Content type '${record.contentType}' is not allowed by ratified policy '${policy.policyId}'.`,
        recoveryGuidance: 'Reject disallowed media type and recapture in an allowed format.',
      });
    }
    if (
      !Number.isSafeInteger(record.byteLength) ||
      record.byteLength <= 0 ||
      record.byteLength > policy.maxByteLength
    ) {
      policyAccepted = false;
      issues.push({
        code: PodErrorCode.FileSizeOutOfBounds,
        severity: 'error',
        ref: record.podRecordId,
        message: `byteLength (${record.byteLength}) is out of policy bounds (1..${policy.maxByteLength}).`,
        recoveryGuidance: 'Supply a valid non-empty file size within the policy ceiling.',
      });
    }
  }

  // 11. Restricted category access audit & retrieval checks.
  const isRestrictedCategory = RESTRICTED_POD_EVIDENCE_CATEGORIES.has(record.category);
  const auditRequired =
    input.action === 'retrieve_evidence' &&
    (isRestrictedCategory || Boolean(policy?.restrictedCategoryRequiresAudit));
  if (auditRequired) {
    const audit = input.accessAuditRef;
    if (
      !audit ||
      audit.podRecordId !== record.podRecordId ||
      audit.actorId !== auth.principal.actorId ||
      audit.retrievalChannel !== 'authorized_private_stream_ref' ||
      !isNonEmptyBounded(audit.accessPurpose, 256) ||
      parseUtcMs(audit.accessedAtUtc) === null
    ) {
      issues.push({
        code: PodErrorCode.RestrictedAccessAuditRequired,
        severity: 'error',
        ref: record.podRecordId,
        message: 'Authorized access audit reference is required to retrieve restricted POD evidence.',
        recoveryGuidance: 'Emit an authorized tenant-scoped PodAccessAuditRef with private retrieval channel.',
      });
    }
  }

  // 12. Deletion / retention / legal-hold & supersession immutability guards.
  if (input.action === 'delete_evidence') {
    const evalMs = parseUtcMs(input.evaluatedAtUtc);
    const eligibleMs = policy ? parseUtcMs(policy.deletionEligibleAfterUtc) : null;
    if (!policy || !policy.policyRatified || policy.legalHoldActive || record.disputeExceptionId !== null) {
      issues.push({
        code: PodErrorCode.RetentionConflict,
        severity: 'error',
        ref: record.podRecordId,
        message: 'Deletion is blocked due to missing/unratified policy, active legal hold, or active dispute.',
        recoveryGuidance: 'Preserve evidence immutably until legal hold and disputes are resolved under ratified policy.',
      });
    } else if (evalMs === null || eligibleMs === null || evalMs < eligibleMs) {
      issues.push({
        code: PodErrorCode.RetentionConflict,
        severity: 'error',
        ref: record.podRecordId,
        message: 'Deletion requested before retention eligibility window has elapsed.',
        recoveryGuidance: 'Retain evidence until deletionEligibleAfterUtc under ratified policy.',
      });
    }
    issues.push({
      code: PodErrorCode.UnauthorizedReplacementOrDeletion,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Domain validation layer never authorizes silent deletion of POD evidence history.',
      recoveryGuidance: 'Route eligible archival deletion through authorized retention governance with full audit trail.',
    });
  }

  if (record.supersededByPodRecordId !== null && input.action !== 'retrieve_evidence') {
    issues.push({
      code: PodErrorCode.SupersededEvidenceLocked,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Superseded POD evidence is immutable and cannot be mutated or re-verified.',
      recoveryGuidance: `Operate on the superseding record '${record.supersededByPodRecordId}' instead.`,
    });
  }

  if (
    input.action === 'supersede_evidence' &&
    (!isNonEmptyBounded(record.supersedesPodRecordId, NON_EMPTY_ID_MAX) ||
      record.supersedesPodRecordId === record.podRecordId ||
      !isNonEmptyBounded(input.reason, 512) ||
      !auth.approverActorId ||
      auth.approverActorId === record.creatorActorId)
  ) {
    issues.push({
      code: PodErrorCode.UnauthorizedReplacementOrDeletion,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Supersession requires distinct supersedesPodRecordId, explicit reason, and independent approver.',
      recoveryGuidance: 'Preserve the original record immutably and supply independent approval for the new record.',
    });
  }

  if (
    TERMINAL_POD_STATUSES.has(input.currentPodStatus) &&
    input.action !== 'retrieve_evidence' &&
    input.action !== 'delete_evidence' &&
    input.action !== 'supersede_evidence'
  ) {
    issues.push({
      code: PodErrorCode.HistoryOverwriteForbidden,
      severity: 'error',
      ref: record.podRecordId,
      message: `POD in terminal status '${input.currentPodStatus}' is immutable and cannot be overwritten.`,
      recoveryGuidance: 'Create a new PodRecordId referencing supersedesPodRecordId; never overwrite history.',
    });
  }

  // 13. Timestamp consistency (capture vs server receipt).
  const capturedMs = parseUtcMs(record.capturedAtUtc);
  const receivedMs = record.serverReceivedAtUtc === null ? null : parseUtcMs(record.serverReceivedAtUtc);
  const evaluatedMs = parseUtcMs(input.evaluatedAtUtc);
  if (capturedMs === null || evaluatedMs === null) {
    issues.push({
      code: PodErrorCode.TimestampAnomaly,
      severity: 'error',
      ref: record.podRecordId,
      message: 'capturedAtUtc and evaluatedAtUtc must be valid ISO-8601 UTC timestamps.',
      recoveryGuidance: 'Provide valid UTC ISO-8601 timestamps ending with Z.',
    });
  }
  if (record.serverReceivedAtUtc !== null && receivedMs === null) {
    issues.push({
      code: PodErrorCode.TimestampAnomaly,
      severity: 'error',
      ref: record.podRecordId,
      message: 'serverReceivedAtUtc must be a valid ISO-8601 UTC timestamp.',
      recoveryGuidance: 'Use authoritative server UTC timestamp ending with Z.',
    });
  }
  if (capturedMs !== null && receivedMs !== null && receivedMs < capturedMs) {
    issues.push({
      code: PodErrorCode.TimestampAnomaly,
      severity: 'error',
      ref: record.podRecordId,
      message: 'serverReceivedAtUtc cannot precede capturedAtUtc.',
      recoveryGuidance: 'Investigate device clock skew or timestamp tampering before accepting evidence.',
    });
  }
  if (
    capturedMs !== null &&
    evaluatedMs !== null &&
    input.maxAllowedClockSkewMs !== null &&
    Number.isSafeInteger(input.maxAllowedClockSkewMs) &&
    input.maxAllowedClockSkewMs >= 0 &&
    capturedMs - evaluatedMs > input.maxAllowedClockSkewMs
  ) {
    issues.push({
      code: PodErrorCode.TimestampAnomaly,
      severity: 'error',
      ref: record.podRecordId,
      message: 'capturedAtUtc exceeds maximum permitted future clock skew.',
      recoveryGuidance: 'Synchronize device clock and flag timestamp anomaly for reviewer inspection.',
    });
  }

  // 14. Upload state consistency & corrupt/unreadable checks.
  const uploadPending =
    record.uploadState === 'upload_pending' || record.uploadState === 'upload_interrupted';
  const uploadFinalized =
    record.uploadState === 'upload_finalized' &&
    record.writeOnce &&
    isNonEmptyBounded(record.objectKey, 256) &&
    receivedMs !== null &&
    !record.isCorruptOrUnreadable;

  if (
    (input.action === 'finalize_upload' || input.action === 'verify_evidence') &&
    record.uploadState !== 'upload_finalized'
  ) {
    issues.push({
      code: PodErrorCode.UploadIncompleteOrRejected,
      severity: 'error',
      ref: record.podRecordId,
      message: `Cannot execute '${input.action}' while uploadState is '${record.uploadState}'.`,
      recoveryGuidance: 'Keep POD in pending_upload until upload completes and server confirms receipt.',
    });
  }
  if (
    (input.action === 'finalize_upload' || input.action === 'verify_evidence') &&
    record.uploadState === 'upload_finalized' &&
    receivedMs === null
  ) {
    issues.push({
      code: PodErrorCode.TimestampAnomaly,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Finalized upload requires an authoritative serverReceivedAtUtc timestamp.',
      recoveryGuidance: 'Record server receipt timestamp before finalizing or verifying evidence.',
    });
  }
  if (record.isCorruptOrUnreadable && input.action === 'verify_evidence') {
    issues.push({
      code: PodErrorCode.CorruptOrUnreadable,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Corrupt or unreadable evidence cannot be verified.',
      recoveryGuidance: 'Reject as rejected_insufficient preserving history and capture fresh evidence.',
    });
  }

  // 15. Explicit digest algorithm, format, untrusted client digest & mismatch verification.
  const claimedCheck = validateDigestSpec(
    record.claimedDigest,
    'claimedDigest',
    record.podRecordId,
    issues,
  );

  let serverDigestCheck = { algorithmSupported: false, formatValid: false };
  let digestsMatch = false;
  if (record.serverComputedDigest !== null) {
    if (record.serverComputedDigest.source !== 'server_computed_verified') {
      issues.push({
        code: PodErrorCode.ClientDigestUntrusted,
        severity: 'error',
        ref: record.podRecordId,
        message: 'serverComputedDigest must carry source=server_computed_verified.',
        recoveryGuidance: 'Never accept a client-claimed digest as server-verified.',
      });
    } else {
      serverDigestCheck = validateDigestSpec(
        record.serverComputedDigest,
        'serverComputedDigest',
        record.podRecordId,
        issues,
      );
      if (
        claimedCheck.algorithmSupported &&
        claimedCheck.formatValid &&
        serverDigestCheck.algorithmSupported &&
        serverDigestCheck.formatValid
      ) {
        if (
          record.claimedDigest.algorithm !== record.serverComputedDigest.algorithm ||
          record.claimedDigest.valueHex !== record.serverComputedDigest.valueHex
        ) {
          issues.push({
            code: PodErrorCode.DigestMismatch,
            severity: 'error',
            ref: record.podRecordId,
            message: 'Digest mismatch between client-claimed digest and server-computed digest.',
            recoveryGuidance:
              'Mark POD rejected_tampered, open a critical pod_tampered DeliveryException, and never overwrite original record.',
          });
        } else {
          digestsMatch = true;
        }
      }
    }
  } else if (input.action === 'verify_evidence') {
    issues.push({
      code: PodErrorCode.ClientDigestUntrusted,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Client-claimed digest alone cannot verify POD evidence without server-computed digest.',
      recoveryGuidance: 'Wait for server-side SHA-256 verification before transitioning to verified.',
    });
  }

  // 16. Verification service availability check (fail closed when unavailable).
  if (input.action === 'verify_evidence' && !auth.verificationServiceAvailable) {
    issues.push({
      code: PodErrorCode.VerificationUnavailable,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Evidence integrity verification service is unavailable.',
      recoveryGuidance:
        'Hold POD in uploaded_unverified with verification_unavailable; never auto-verify.',
    });
  }

  // 17. Independent verifier SoD check for verify/reject/dispute actions.
  const isReviewAction =
    input.action === 'verify_evidence' ||
    input.action === 'reject_tampered' ||
    input.action === 'reject_insufficient' ||
    input.action === 'dispute_evidence';
  if (isReviewAction && auth.principal.actorId === record.creatorActorId) {
    issues.push({
      code: PodErrorCode.SodViolation,
      severity: 'error',
      ref: record.podRecordId,
      message: 'Evidence creator cannot self-verify, self-reject, or self-dispute POD (SoD).',
      recoveryGuidance: 'Assign an independent human reviewer distinct from creatorActorId.',
    });
  }

  // 18. P8.10 quantity distinction check (delivered vs disputed vs unresolved).
  let hasDisputedOrUnresolvedQuantity = false;
  if (input.quantityContext !== null) {
    const q = input.quantityContext;
    if (
      !isValidScaledNonNeg(q.expectedQty) ||
      !isValidScaledNonNeg(q.deliveredQty) ||
      !isValidScaledNonNeg(q.disputedQty) ||
      !isValidScaledNonNeg(q.unresolvedQty) ||
      !isValidScaledNonNeg(q.notDeliveredQty)
    ) {
      issues.push({
        code: PodErrorCode.QuantityDistinctionInvalid,
        severity: 'error',
        ref: record.podRecordId,
        message: 'POD quantity context must contain non-negative exact BigInt scaled quantities.',
        recoveryGuidance: 'Use valid ScaledQuantity BigInt values preserving P8.10 distinctions.',
      });
    } else {
      hasDisputedOrUnresolvedQuantity = q.disputedQty > 0n || q.unresolvedQty > 0n;
      if (q.deliveredQty + q.notDeliveredQty !== q.expectedQty) {
        issues.push({
          code: PodErrorCode.QuantityDistinctionInvalid,
          severity: 'error',
          ref: record.podRecordId,
          message: `P8.10 conservation breach: expected (${q.expectedQty}) != delivered (${q.deliveredQty}) + notDelivered (${q.notDeliveredQty}).`,
          recoveryGuidance: 'Preserve exact BigInt line conservation before POD review.',
        });
      }
      if (q.disputedQty + q.unresolvedQty > q.expectedQty) {
        issues.push({
          code: PodErrorCode.QuantityDistinctionInvalid,
          severity: 'error',
          ref: record.podRecordId,
          message: 'disputedQty + unresolvedQty cannot exceed expectedQty.',
          recoveryGuidance: 'Reconcile disputed and unresolved allocations separately from deliveredQty.',
        });
      }
    }
  }

  // 19. Reuse P8.06 POD evidence integrity invariant when claiming finalized/verified digest.
  const integrityVerified =
    uploadFinalized &&
    digestsMatch &&
    auth.verificationServiceAvailable &&
    !record.isCorruptOrUnreadable;

  if (input.action === 'finalize_upload' || input.action === 'verify_evidence') {
    const invDiags = validatePodEvidenceIntegrityInvariant({
      entityRef: record.podRecordId,
      operationId: input.operationId,
      expectedTenantId: expectedTenant,
      podTenantId: record.tenantId,
      objectKey: record.objectKey,
      byteLength: record.byteLength,
      sha256Digest: record.claimedDigest.valueHex,
      expectedSha256Digest: record.serverComputedDigest?.valueHex ?? null,
      writeOnce: record.writeOnce,
      storageConfirmed: record.uploadState === 'upload_finalized' && receivedMs !== null,
      integrityVerified,
      alreadyVerified: input.currentPodStatus === 'verified',
      capturedByActorId: record.creatorActorId,
      verifierActorId: input.action === 'verify_evidence' ? auth.principal.actorId : null,
      claimVerified: input.action === 'verify_evidence',
    });
    if (invDiags.length > 0) {
      workflowDiagnostics.push(...invDiags);
    }
  }

  // 20. Delegate lifecycle transition strictly to P8.04 `pod_evidence` state machine.
  let p804PodTransitionAllowed = true;
  let nextVersion: number | null =
    input.action === 'retrieve_evidence' ? input.currentVersion : null;

  const shouldEvaluateTransition =
    TRANSITION_ACTIONS.has(input.action) || input.currentPodStatus !== input.targetPodStatus;

  if (shouldEvaluateTransition) {
    const facts: DeliveryTransitionPreconditionFacts = {
      podWriteOnce: record.writeOnce,
      podStorageConfirmed: record.uploadState === 'upload_finalized' && receivedMs !== null,
      podIntegrityVerified: integrityVerified,
      podSha256Digest: record.serverComputedDigest?.valueHex ?? record.claimedDigest.valueHex,
      podByteLength: record.byteLength,
      podAlreadyVerified: input.currentPodStatus === 'verified',
      driverActorId: record.creatorActorId,
    };

    const wfEval = evaluateDeliveryTransition({
      domain: 'pod_evidence',
      tenantId: expectedTenant,
      currentState: input.currentPodStatus,
      targetState: input.targetPodStatus,
      currentVersion: input.currentVersion,
      command: {
        contractVersion: DELIVERY_WORKFLOW_CONTRACT_VERSION,
        operationId: input.operationId,
        idempotencyKey: `idem:${input.operationId}`,
        requestHashSha256: input.requestHashSha256,
        expectedVersion: input.expectedVersion,
        occurredAtUtc: input.evaluatedAtUtc,
        evidenceKeys: [...input.evidenceKeys],
        referenceKeys: [...input.referenceKeys],
        referenceTenantIds: [record.tenantId],
        reason: input.reason,
        approvalRefId: auth.approverActorId ? `approval:${auth.approverActorId}` : null,
        initiatorActorId: auth.principal.actorId,
        approverActorId: auth.approverActorId,
      },
      tenantContext: auth.tenantContext,
      principal: auth.principal,
      facts,
      priorOperationHashes: input.priorOperationHashes,
    });

    p804PodTransitionAllowed = wfEval.allowed;
    if (wfEval.idempotentReplay) {
      idempotentReplay = true;
    }
    if (!wfEval.allowed) {
      issues.push({
        code: PodErrorCode.InvalidTransition,
        severity: 'error',
        ref: record.podRecordId,
        message: `P8.04 pod_evidence transition ${input.currentPodStatus} -> ${input.targetPodStatus} denied: ${wfEval.reason}`,
        recoveryGuidance: wfEval.recoveryPath,
      });
    } else {
      nextVersion = wfEval.nextVersion;
    }
  }

  // 21. Compute all 7 POD outcome governance stages separately.
  const hasErrors = issues.some((i) => i.severity === 'error');
  const evidenceCaptured = capturedMs !== null && isNonEmptyBounded(record.evidenceRefId, NON_EMPTY_ID_MAX);
  const evidenceAcceptedUnderPolicy = policyAccepted && !hasErrors && integrityVerified;
  const podOutcomeDisputedOrRejected =
    record.disputeExceptionId !== null ||
    record.rejectionRefId !== null ||
    input.currentPodStatus === 'rejected_tampered' ||
    input.currentPodStatus === 'rejected_insufficient' ||
    input.currentPodStatus === 'expired_disputed' ||
    input.targetPodStatus === 'rejected_tampered' ||
    input.targetPodStatus === 'rejected_insufficient' ||
    input.targetPodStatus === 'expired_disputed';

  const stages: PodOutcomeGovernanceStages = {
    evidenceCaptured,
    uploadPending,
    uploadFinalized,
    integrityVerified,
    evidenceAcceptedUnderPolicy,
    podOutcomeEligibleForReview:
      evidenceAcceptedUnderPolicy && !podOutcomeDisputedOrRejected && p804PodTransitionAllowed,
    podOutcomeDisputedOrRejected,
  };

  return buildOutcome({
    allowed: !hasErrors && p804PodTransitionAllowed && workflowDiagnostics.length === 0,
    idempotentReplay,
    nextVersion: !hasErrors && p804PodTransitionAllowed && workflowDiagnostics.length === 0 ? nextVersion : null,
    stages,
    p804PodTransitionAllowed,
    preservedVerificationHistoryIds: preservedHistoryIds,
    hasDisputedOrUnresolvedQuantity,
    issues,
    workflowDiagnostics,
  });
}
