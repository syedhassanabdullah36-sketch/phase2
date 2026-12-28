import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  asDeliveryAttemptId,
  asDeliveryExceptionId,
  asDeliveryTripId,
  asDeliveryTripStopId,
  asPodRecordId,
  asPodVerificationId,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_PROVISIONAL_PERMISSIONS,
} from '../src/shared/deliveryContracts.ts';
import {
  getPodRecoveryPlaybook,
  POD_GOVERNANCE_VERSION,
  POD_NON_CLAIMS,
  POD_RECOVERY_PLAYBOOKS,
  PodErrorCode,
  type EvaluatePodEvidenceInput,
  type PodRecoveryScenario,
} from '../src/shared/proofOfDeliveryContracts.ts';
import { evaluatePodEvidence } from '../src/shared/proofOfDeliveryValidators.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { DispatchManifestId } from '../src/shared/transferContracts.ts';

const TENANT = 'tenant-a' as TenantId;
const OTHER_TENANT = 'tenant-b' as TenantId;
const TRIP_1 = asDeliveryTripId('trip-1');
const STOP_1 = asDeliveryTripStopId('stop-1');
const STOP_2 = asDeliveryTripStopId('stop-2');
const ATT_1 = asDeliveryAttemptId('att-1');
const ATT_2 = asDeliveryAttemptId('att-2');
const MAN_1 = 'man-1' as DispatchManifestId;
const POD_1 = asPodRecordId('pod-1');
const POD_2 = asPodRecordId('pod-2');
const VER_1 = asPodVerificationId('ver-1');
const EXC_1 = asDeliveryExceptionId('exc-1');
const DRIVER = 'actor-driver-1' as ActorId;
const VERIFIER = 'actor-verifier-1' as ActorId;
const APPROVER = 'actor-approver-1' as ActorId;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const REQ_HASH_1 = '1'.repeat(64);
const REQ_HASH_2 = '2'.repeat(64);
const CAPTURED = '2026-12-27T10:00:00Z';
const RECEIVED = '2026-12-27T10:01:00Z';
const EVALUATED = '2026-12-27T10:02:00Z';
const POLICY_ID = 'pol-pod-v1';

function makeBaseInput(overrides: Partial<EvaluatePodEvidenceInput> = {}): EvaluatePodEvidenceInput {
  return {
    operationId: 'op-pod-1',
    requestHashSha256: REQ_HASH_1,
    action: 'verify_evidence',
    currentPodStatus: 'uploaded_unverified',
    targetPodStatus: 'verified',
    currentVersion: 1,
    expectedVersion: 1,
    record: {
      contractVersion: POD_GOVERNANCE_VERSION,
      podRecordId: POD_1,
      evidenceRefId: 'ev-ref-1',
      tenantId: TENANT,
      tripId: TRIP_1,
      stopId: STOP_1,
      attemptId: ATT_1,
      manifestId: MAN_1,
      category: 'delivery_photo',
      evidenceKind: 'photo',
      declaredPurpose: 'Photo evidence at outlet drop',
      captureChannel: 'online',
      creatorActorId: DRIVER,
      creatorActorKind: ActorKind.HumanUser,
      capturedAtUtc: CAPTURED,
      serverReceivedAtUtc: RECEIVED,
      objectKey: 'tenants/tenant-a/pod/pod-1.jpg',
      contentType: 'image/jpeg',
      byteLength: 4096,
      writeOnce: true,
      uploadState: 'upload_finalized',
      podStatus: 'uploaded_unverified',
      claimedDigest: { algorithm: 'sha256', valueHex: HASH_A, source: 'client_claimed' },
      serverComputedDigest: {
        algorithm: 'sha256',
        valueHex: HASH_A,
        source: 'server_computed_verified',
      },
      isCorruptOrUnreadable: false,
      retentionPolicyRefId: POLICY_ID,
      rejectionRefId: null,
      rejectionReason: null,
      disputeExceptionId: null,
      supersedesPodRecordId: null,
      supersededByPodRecordId: null,
      revocationRefId: null,
      revocationReason: null,
      publicUrlProvided: false,
      embeddedBinaryProvided: false,
      verificationHistory: [
        {
          verificationId: VER_1,
          podRecordId: POD_1,
          tenantId: TENANT,
          verifierActorId: VERIFIER,
          verifierActorKind: ActorKind.HumanUser,
          decision: 'unverified',
          algorithm: 'sha256',
          observedDigestHex: HASH_A,
          expectedDigestHex: HASH_A,
          reason: 'Initial upload checksum logged',
          verifiedAtUtc: RECEIVED,
        },
      ],
    },
    expectedBinding: {
      tenantId: TENANT,
      tripId: TRIP_1,
      stopId: STOP_1,
      attemptId: ATT_1,
      manifestId: MAN_1,
    },
    retentionPolicy: {
      policyId: POLICY_ID,
      tenantId: TENANT,
      policyRatified: true,
      retentionDays: 365,
      deletionEligibleAfterUtc: '2027-12-27T10:02:00Z',
      legalHoldActive: false,
      maxByteLength: 10 * 1024 * 1024,
      allowedContentTypes: ['image/jpeg', 'image/png', 'application/pdf'],
      restrictedCategoryRequiresAudit: true,
      allowOtherPermittedCategory: false,
    },
    accessAuditRef: null,
    quantityContext: {
      expectedQty: asScaledQuantity(10_000n),
      deliveredQty: asScaledQuantity(8_000n),
      disputedQty: asScaledQuantity(1_000n),
      unresolvedQty: asScaledQuantity(1_000n),
      notDeliveredQty: asScaledQuantity(2_000n),
    },
    existingEvidenceRefIds: [],
    existingPodRecordIds: [],
    auth: {
      authResolverAvailable: true,
      verificationServiceAvailable: true,
      tenantContext: { tenantId: TENANT, isolationMode: 'strict_row_scoped', source: 'auth_token' },
      principal: {
        actorId: VERIFIER,
        actorKind: ActorKind.HumanUser,
        tenantId: TENANT,
        roleIds: ['pod_reviewer'],
        permissions: [
          DELIVERY_PROVISIONAL_PERMISSIONS.POD_UPLOAD,
          DELIVERY_PROVISIONAL_PERMISSIONS.POD_VERIFY,
          DELIVERY_PROVISIONAL_PERMISSIONS.EXCEPTION_RESOLVE,
        ],
      },
      approverActorId: APPROVER,
      approverActorKind: ActorKind.HumanUser,
      untrustedClientClaims: null,
    },
    evaluatedAtUtc: EVALUATED,
    maxAllowedClockSkewMs: 300_000,
    reason: 'Independent SHA-256 and visual metadata review',
    evidenceKeys: ['pod_verification_ref', 'pod_sha256_digest', 'object_key', 'byte_length_ref'],
    referenceKeys: ['pod_record_id', 'attempt_id', 'stop_id', 'exception_id'],
    priorOperationHashes: new Map(),
    requestedAuthorityClaims: null,
    ...overrides,
  };
}

describe('P8.11 — Proof of Delivery & Evidence Integrity', () => {
  it('verifies valid finalized POD via P8.04 with separate stages, BigInt quantities, and strict non-claims', () => {
    const out = evaluatePodEvidence(makeBaseInput());
    assert.equal(out.allowed, true);
    assert.equal(out.p804PodTransitionAllowed, true);
    assert.equal(out.nextVersion, 2);
    assert.equal(out.lockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(out.governanceVersion, POD_GOVERNANCE_VERSION);
    assert.equal(out.stages.evidenceCaptured, true);
    assert.equal(out.stages.uploadPending, false);
    assert.equal(out.stages.uploadFinalized, true);
    assert.equal(out.stages.integrityVerified, true);
    assert.equal(out.stages.evidenceAcceptedUnderPolicy, true);
    assert.equal(out.stages.podOutcomeEligibleForReview, true);
    assert.equal(out.stages.podOutcomeDisputedOrRejected, false);
    assert.equal(out.hasDisputedOrUnresolvedQuantity, true);
    assert.deepEqual(out.preservedVerificationHistoryIds, [VER_1]);

    // All non-claims remain hard-coded false.
    assert.equal(out.verifiesCustomerIdentity, false);
    assert.equal(out.provesPhysicalDelivery, false);
    assert.equal(out.establishesCommercialAcceptance, false);
    assert.equal(out.settlesInvoiceOrReceipt, false);
    assert.equal(out.postsInventoryMovement, false);
    assert.equal(out.grantsRefundOrCreditNote, false);
    assert.equal(out.enablesWarehousePosting, false);
    assert.equal(out.isLiveObjectStorage, false);
    assert.equal(out.isUploadImplemented, false);
    assert.equal(out.isLiveEncryption, false);
    assert.equal(out.isLiveAccessControl, false);
    assert.equal(out.isLiveAuthorization, false);
    assert.equal(out.isPersisted, false);
    assert.equal(out.trustsClientMetadataOrDigest, false);
    assert.equal(out.containsBinaryPayload, false);
    assert.equal(POD_NON_CLAIMS.lockSubTier, '5.75');
    assert.equal(Object.isFrozen(out), true);
  });

  it('rejects cross-tenant refs, wrong stop/attempt binding, digest mismatch, malformed digest, unsupported algorithm, and client-only digest', () => {
    const base = makeBaseInput();

    const crossTenant = evaluatePodEvidence(
      makeBaseInput({ record: { ...base.record, tenantId: OTHER_TENANT } }),
    );
    assert.equal(crossTenant.allowed, false);
    assert.ok(crossTenant.issues.some((i) => i.code === PodErrorCode.CrossTenantMismatch));

    const wrongBinding = evaluatePodEvidence(
      makeBaseInput({ record: { ...base.record, stopId: STOP_2, attemptId: ATT_2 } }),
    );
    assert.equal(wrongBinding.allowed, false);
    assert.ok(wrongBinding.issues.some((i) => i.code === PodErrorCode.BindingMismatch));

    const mismatch = evaluatePodEvidence(
      makeBaseInput({
        record: {
          ...base.record,
          serverComputedDigest: {
            algorithm: 'sha256',
            valueHex: HASH_B,
            source: 'server_computed_verified',
          },
        },
      }),
    );
    assert.equal(mismatch.allowed, false);
    assert.equal(mismatch.stages.integrityVerified, false);
    assert.ok(mismatch.issues.some((i) => i.code === PodErrorCode.DigestMismatch));

    const malformed = evaluatePodEvidence(
      makeBaseInput({
        record: {
          ...base.record,
          claimedDigest: { algorithm: 'sha256', valueHex: 'UPPER_BAD', source: 'client_claimed' },
        },
      }),
    );
    assert.equal(malformed.allowed, false);
    assert.ok(malformed.issues.some((i) => i.code === PodErrorCode.DigestMalformed));

    const unsupportedAlg = evaluatePodEvidence(
      makeBaseInput({
        record: {
          ...base.record,
          claimedDigest: { algorithm: 'md5', valueHex: 'a'.repeat(32), source: 'client_claimed' },
        },
      }),
    );
    assert.equal(unsupportedAlg.allowed, false);
    assert.ok(unsupportedAlg.issues.some((i) => i.code === PodErrorCode.UnsupportedAlgorithm));

    const clientOnly = evaluatePodEvidence(
      makeBaseInput({
        record: { ...base.record, serverComputedDigest: null },
      }),
    );
    assert.equal(clientOnly.allowed, false);
    assert.equal(clientOnly.stages.integrityVerified, false);
    assert.ok(clientOnly.issues.some((i) => i.code === PodErrorCode.ClientDigestUntrusted));
  });

  it('blocks duplicate evidence, replay conflicts, incomplete uploads, timestamp anomalies, and corrupt files', () => {
    const base = makeBaseInput();

    const dupEv = evaluatePodEvidence(
      makeBaseInput({
        action: 'register_capture',
        currentPodStatus: 'pending_upload',
        targetPodStatus: 'pending_upload',
        existingEvidenceRefIds: ['ev-ref-1'],
      }),
    );
    assert.equal(dupEv.allowed, false);
    assert.ok(dupEv.issues.some((i) => i.code === PodErrorCode.DuplicateEvidenceRef));

    const conflict = evaluatePodEvidence(
      makeBaseInput({ priorOperationHashes: new Map([['op-pod-1', REQ_HASH_2]]) }),
    );
    assert.equal(conflict.allowed, false);
    assert.ok(conflict.issues.some((i) => i.code === PodErrorCode.IdempotencyPayloadConflict));

    const replay = evaluatePodEvidence(
      makeBaseInput({ priorOperationHashes: new Map([['op-pod-1', REQ_HASH_1]]) }),
    );
    assert.equal(replay.idempotentReplay, true);

    const incomplete = evaluatePodEvidence(
      makeBaseInput({
        record: { ...base.record, uploadState: 'upload_interrupted', serverReceivedAtUtc: null },
      }),
    );
    assert.equal(incomplete.allowed, false);
    assert.equal(incomplete.stages.uploadPending, true);
    assert.equal(incomplete.stages.uploadFinalized, false);
    assert.ok(incomplete.issues.some((i) => i.code === PodErrorCode.UploadIncompleteOrRejected));

    const badTime = evaluatePodEvidence(
      makeBaseInput({
        record: {
          ...base.record,
          capturedAtUtc: '2026-12-27T12:00:00Z',
          serverReceivedAtUtc: '2026-12-27T11:00:00Z',
        },
      }),
    );
    assert.equal(badTime.allowed, false);
    assert.ok(badTime.issues.some((i) => i.code === PodErrorCode.TimestampAnomaly));

    const corrupt = evaluatePodEvidence(
      makeBaseInput({ record: { ...base.record, isCorruptOrUnreadable: true } }),
    );
    assert.equal(corrupt.allowed, false);
    assert.ok(corrupt.issues.some((i) => i.code === PodErrorCode.CorruptOrUnreadable));
  });

  it('enforces privacy, retention ambiguity, legal hold, restricted audit, public URL/binary bans, immutability, SoD, NO_AI, and unavailable services', () => {
    const base = makeBaseInput();

    const publicUrl = evaluatePodEvidence(
      makeBaseInput({ record: { ...base.record, publicUrlProvided: true } }),
    );
    assert.ok(publicUrl.issues.some((i) => i.code === PodErrorCode.PublicUrlForbidden));

    const embeddedBin = evaluatePodEvidence(
      makeBaseInput({ record: { ...base.record, embeddedBinaryProvided: true } }),
    );
    assert.ok(embeddedBin.issues.some((i) => i.code === PodErrorCode.EmbeddedBinaryForbidden));

    const restrictedNoAudit = evaluatePodEvidence(
      makeBaseInput({
        action: 'retrieve_evidence',
        targetPodStatus: 'uploaded_unverified',
        record: {
          ...base.record,
          category: 'customer_acknowledgement_signature',
          evidenceKind: 'signature',
        },
        accessAuditRef: null,
      }),
    );
    assert.equal(restrictedNoAudit.allowed, false);
    assert.ok(
      restrictedNoAudit.issues.some((i) => i.code === PodErrorCode.RestrictedAccessAuditRequired),
    );

    const unratifiedPolicy = evaluatePodEvidence(
      makeBaseInput({
        retentionPolicy: { ...base.retentionPolicy!, policyRatified: false },
      }),
    );
    assert.equal(unratifiedPolicy.allowed, false);
    assert.ok(
      unratifiedPolicy.issues.some((i) => i.code === PodErrorCode.PolicyMissingOrUnratified),
    );

    const legalHoldDelete = evaluatePodEvidence(
      makeBaseInput({
        action: 'delete_evidence',
        targetPodStatus: 'uploaded_unverified',
        retentionPolicy: { ...base.retentionPolicy!, legalHoldActive: true },
        record: { ...base.record, disputeExceptionId: EXC_1 },
      }),
    );
    assert.equal(legalHoldDelete.allowed, false);
    assert.ok(legalHoldDelete.issues.some((i) => i.code === PodErrorCode.RetentionConflict));
    assert.ok(
      legalHoldDelete.issues.some((i) => i.code === PodErrorCode.UnauthorizedReplacementOrDeletion),
    );

    const superseded = evaluatePodEvidence(
      makeBaseInput({ record: { ...base.record, supersededByPodRecordId: POD_2 } }),
    );
    assert.equal(superseded.allowed, false);
    assert.ok(superseded.issues.some((i) => i.code === PodErrorCode.SupersededEvidenceLocked));

    const selfVerify = evaluatePodEvidence(
      makeBaseInput({
        auth: {
          ...base.auth,
          principal: { ...base.auth.principal, actorId: DRIVER },
        },
      }),
    );
    assert.equal(selfVerify.allowed, false);
    assert.ok(selfVerify.issues.some((i) => i.code === PodErrorCode.SodViolation));

    const aiActor = evaluatePodEvidence(
      makeBaseInput({
        auth: {
          ...base.auth,
          principal: { ...base.auth.principal, actorKind: ActorKind.AiAgent },
        },
      }),
    );
    assert.equal(aiActor.allowed, false);
    assert.ok(aiActor.issues.some((i) => i.code === PodErrorCode.AiActorForbidden));

    const svcDown = evaluatePodEvidence(
      makeBaseInput({
        auth: { ...base.auth, verificationServiceAvailable: false, authResolverAvailable: false },
      }),
    );
    assert.equal(svcDown.allowed, false);
    assert.ok(svcDown.issues.some((i) => i.code === PodErrorCode.VerificationUnavailable));
    assert.ok(svcDown.issues.some((i) => i.code === PodErrorCode.AuthUnavailable));

    const badQty = evaluatePodEvidence(
      makeBaseInput({
        quantityContext: {
          expectedQty: asScaledQuantity(9_007_199_254_740_993n),
          deliveredQty: asScaledQuantity(9_007_199_254_740_992n),
          disputedQty: asScaledQuantity(0n),
          unresolvedQty: asScaledQuantity(0n),
          notDeliveredQty: asScaledQuantity(0n),
        },
      }),
    );
    assert.equal(badQty.allowed, false);
    assert.ok(badQty.issues.some((i) => i.code === PodErrorCode.QuantityDistinctionInvalid));
  });

  it('defines all 10 history-preserving recovery playbooks, evaluates deterministically, and passes static purity hygiene', () => {
    const scenarios: PodRecoveryScenario[] = [
      'upload_interrupted',
      'digest_mismatch',
      'corrupt_or_unreadable_evidence',
      'wrong_stop_or_attempt_binding',
      'duplicate_evidence_submission',
      'unauthorized_replacement_attempt',
      'customer_disputes_evidence',
      'evidence_rejected_under_policy',
      'retention_or_access_conflict',
      'verification_service_unavailable',
    ];
    assert.equal(Object.keys(POD_RECOVERY_PLAYBOOKS).length, 10);
    for (const s of scenarios) {
      const pb = getPodRecoveryPlaybook(s);
      assert.equal(pb.preservesOriginalEvidenceHistory, true);
      assert.equal(pb.autoVerifiesPod, false);
      assert.equal(pb.autoCompletesDelivery, false);
      assert.equal(pb.deletesOriginalEvidence, false);
    }

    const input = makeBaseInput();
    const out1 = evaluatePodEvidence(input);
    const out2 = evaluatePodEvidence(input);
    assert.deepEqual(out1, out2);

    const forbiddenTokens = [
      'Date.now(',
      'new Date(',
      'Math.random(',
      'fetch(',
      'node:fs',
      'process.env',
      'window.',
      'localStorage',
      'sessionStorage',
    ];
    for (const file of [
      'src/shared/proofOfDeliveryContracts.ts',
      'src/shared/proofOfDeliveryValidators.ts',
    ]) {
      const src = fs.readFileSync(file, 'utf8');
      for (const tok of forbiddenTokens) {
        assert.equal(src.includes(tok), false, `${file} must not contain '${tok}'`);
      }
    }
  });
});
