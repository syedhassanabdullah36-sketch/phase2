/**
 * P10.22 — Adversarial Tests for Security, Privacy & Operational Resilience (`p10.22.v1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import {
  asP10CorrelationId,
  asP10IdempotencyKey,
  asP10IsoUtcTimestamp,
  asP10VersionToken,
  type P10ConcurrencyMetadata,
  type P10TraceContext,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantId,
} from '../src/shared/security.ts';
import {
  P10_TERRITORY_SECURITY_CONTRACT_VERSION,
  P10_TERRITORY_SECURITY_NON_CLAIMS,
  P10TerritorySecurityErrorCode,
  asP10ResilienceCaseId,
  asP10SecurityDecisionId,
  asP10SecurityFingerprint,
  asP10SecurityPolicyId,
  asP10SecurityPolicyVersionId,
  type P10SecurityDecisionRecord,
  type P10SecurityPolicyRecord,
} from '../src/shared/territorySecurityContracts.ts';
import {
  computeSecurityDecisionFingerprint,
  evaluateAuthorizationBoundary,
  evaluateDataMinimization,
  evaluateEvidenceProvenance,
  evaluateLocationPrivacy,
  evaluateOfflineTrustBoundary,
  evaluateOperationalFailure,
  evaluateOptimisticConcurrency,
  evaluateReplayAndIdempotency,
  evaluateTenantIsolation,
  transitionSecurityPolicyLifecycle,
  validateSecurityDecisionRecord,
  validateSecurityPolicyRecord,
} from '../src/shared/territorySecurityValidators.ts';

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;

const TENANT_A = asTenantId('tenant_alpha');
const TENANT_B = asTenantId('tenant_beta');
const ACTOR_SEC = asActorId('user:sec_admin_01');
const ACTOR_AI = asActorId('ai:assistant_01');

function makeConcurrency(ver = 1, ts = '2026-12-28T10:00:00Z'): P10ConcurrencyMetadata {
  return {
    schemaVersion: 'p10.01.v1',
    aggregateVersion: ver,
    versionToken: asP10VersionToken(`v${ver}`),
    updatedAtUtc: asP10IsoUtcTimestamp(ts),
    updatedByActorId: ACTOR_SEC,
    actorKind: ActorKind.HumanUser,
  };
}

function makeTrace(key = 'idem_p1022_01'): P10TraceContext {
  return {
    correlationId: asP10CorrelationId('corr_p1022_01'),
    causationId: null,
    idempotencyKey: asP10IdempotencyKey(key),
  };
}

function makePolicy(
  overrides: Partial<P10SecurityPolicyRecord> = {},
): P10SecurityPolicyRecord {
  return {
    contractVersion: P10_TERRITORY_SECURITY_CONTRACT_VERSION,
    policyId: asP10SecurityPolicyId('secp_default_2026'),
    policyVersionId: asP10SecurityPolicyVersionId('secv_default_2026_v1'),
    supersedesPolicyVersionId: null,
    revisionNumber: 1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    lifecycleStatus: 'ACTIVE',
    effectiveWindow: {
      validFromUtc: asP10IsoUtcTimestamp('2026-01-01T00:00:00Z'),
      validToUtc: asP10IsoUtcTimestamp('2027-01-01T00:00:00Z'),
    },
    allowedLocationPurposes: [
      'VISIT_VERIFICATION_REVIEW',
      'TERRITORY_BOUNDARY_AUDIT',
      'ROUTE_DEVIATION_ANALYSIS',
      'AGGREGATE_COVERAGE_ANALYTICS',
      'INCIDENT_INVESTIGATION',
    ],
    maxLocationPrecisionByPurpose: {
      VISIT_VERIFICATION_REVIEW: 'EXACT_COORDINATES',
      TERRITORY_BOUNDARY_AUDIT: 'ROUNDED_1KM',
      ROUTE_DEVIATION_ANALYSIS: 'ROUNDED_100M',
      AGGREGATE_COVERAGE_ANALYTICS: 'TERRITORY_ONLY',
      INCIDENT_INVESTIGATION: 'EXACT_COORDINATES',
    },
    maxRetentionDaysByClass: {
      PUBLIC: 1825,
      INTERNAL: 1095,
      CONFIDENTIAL_COMMERCIAL: 730,
      PERSONAL_IDENTIFIABLE: 365,
      PRECISE_LOCATION: 90,
      RESTRICTED_SECURITY: 365,
    },
    allowExactLocationForAiActors: false,
    maxClockSkewPastSeconds: 3600,
    maxClockSkewFutureSeconds: 300,
    replayWindowSeconds: 3600,
    maxOfflineBatchSize: 200,
    maxRetryAttempts: 5,
    baseRetryBackoffMs: 1000,
    maxRetryBackoffMs: 30_000,
    changeReason: null,
    actorId: ACTOR_SEC,
    actorKind: ActorKind.HumanUser,
    concurrency: makeConcurrency(),
    trace: makeTrace(),
    advisoryOnly: true,
    mutatesOperationalRecords: false,
    hasCanonicalP11Authorization: false,
    ...overrides,
  };
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: ACTOR_SEC,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['territory_security_admin'],
    permissions: [`${DomainId.CoreDistribution}:territory.read`, `${DomainId.CoreDistribution}:territory.write`],
    ...overrides,
  };
}

describe('P10.22 — Security, Privacy & Operational Resilience Contracts & Validators', () => {
  it('1. locks non-claims, ownership boundaries, P11 non-invention, and delivery lock', () => {
    assert.equal(P10_TERRITORY_SECURITY_CONTRACT_VERSION, 'p10.22.v1');
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.p8DeliveryLockSubTier, '5.75');
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasHttpApi, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasUi, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasBackgroundWorkers, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasExternalKmsOrHsm, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasRuntimeRlsEnforcement, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasCryptographicVerification, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasDurableImmutableAuditLog, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasCanonicalP11Authorization, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.hasCanonicalP11EmployeeId, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.treatsGpsAloneAsVisitProof, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.allowsCrossTenantFallback, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.trustsClientTimestampsOrIds, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.exposesUnnecessaryPreciseLocation, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.performsIo, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.mutatesOperationalRecords, false);
    assert.equal(P10_TERRITORY_SECURITY_NON_CLAIMS.startsP1023, false);
    assert.equal(Object.isFrozen(P10_TERRITORY_SECURITY_NON_CLAIMS), true);
  });

  it('2. enforces strict tenant isolation and rejects cross-tenant references or implicit fallback', () => {
    const ok = evaluateTenantIsolation({
      trustedTenantId: TENANT_A,
      contextTenantId: TENANT_A,
      contextTenantSource: 'auth_token',
      isStateMutating: true,
      involvesSensitiveData: true,
      referencedEntities: [
        {
          tenantId: TENANT_A,
          tenantSource: 'auth_token',
          entityKind: 'p10_territory',
          id: 'ter_north_01',
        },
      ],
    });
    assert.equal(ok.ok, true);
    if (!ok.ok) return;
    assert.equal(ok.value.allowed, true);
    assert.equal(ok.value.allowsCrossTenantFallback, false);

    // Reject cross-tenant ref, unverified header on mutation, implicit fallback, missing tenant
    const bad = evaluateTenantIsolation({
      trustedTenantId: TENANT_A,
      contextTenantId: TENANT_B,
      contextTenantSource: 'header_unverified',
      isStateMutating: true,
      involvesSensitiveData: true,
      allowImplicitFallback: true,
      referencedEntities: [
        {
          tenantId: TENANT_B,
          tenantSource: 'auth_token',
          entityKind: 'p10_territory',
          id: 'ter_south_01',
        },
      ],
    });
    assert.equal(bad.ok, true);
    if (!bad.ok) return;
    assert.equal(bad.value.allowed, false);
    assert.equal(bad.value.outcome, 'DENY');
    assert.ok(bad.value.violations.includes('IMPLICIT_TENANT_FALLBACK_FORBIDDEN'));
    assert.ok(bad.value.violations.includes('CONTEXT_TENANT_MISMATCH'));
    assert.ok(bad.value.violations.includes('UNVERIFIED_TENANT_SOURCE_FOR_PRIVILEGED_OP'));
    assert.ok(bad.value.violations.some((v) => v.startsWith('REFERENCED_ENTITY_INVALID_OR_CROSS_TENANT')));
  });

  it('3. enforces authorization boundaries, AI restrictions, and P11 non-claim', () => {
    const policy = makePolicy();
    const allowed = evaluateAuthorizationBoundary({
      policy,
      principal: makePrincipal(),
      trustedTenantId: TENANT_A,
      tenantSource: 'auth_token',
      targetTenantId: TENANT_A,
      requiredPermission: `${DomainId.CoreDistribution}:territory.write`,
      isStateMutating: true,
      accessesSensitiveData: false,
      modifiesSecurityPolicy: false,
      requestsPrivacyOverride: false,
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
    });
    assert.equal(allowed.ok, true);
    if (!allowed.ok) return;
    assert.equal(allowed.value.allowed, true);
    assert.equal(allowed.value.p11CanonicalAuthorizationVerified, false);
    assert.equal(allowed.value.aiAuthorityLevel, AiAuthorityLevel.None);

    // Deny AI actor mutations, canonical P11 claim, cross-tenant, and non-CoreDistribution permissions
    const denied = evaluateAuthorizationBoundary({
      policy,
      principal: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
      trustedTenantId: TENANT_A,
      tenantSource: 'header_unverified',
      targetTenantId: TENANT_B,
      requiredPermission: `${DomainId.CoreDistribution}:territory.write`,
      isStateMutating: true,
      accessesSensitiveData: true,
      modifiesSecurityPolicy: true,
      requestsPrivacyOverride: true,
      claimsCanonicalP11Verification: true,
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
    });
    assert.equal(denied.ok, true);
    if (!denied.ok) return;
    assert.equal(denied.value.allowed, false);
    assert.ok(denied.value.reasons.includes('CANONICAL_P11_AUTHORIZATION_NOT_IN_REPO'));
    assert.ok(denied.value.reasons.includes('AI_ACTOR_AUTHORITY_NONE'));
    assert.ok(denied.value.reasons.includes('TARGET_TENANT_MISMATCH'));
  });

  it('4. enforces GPS privacy, precision minimization, prohibited purposes, and never treats GPS alone as visit proof', () => {
    const policy = makePolicy();

    // Prohibited purpose rejected
    const prohibited = evaluateLocationPrivacy({
      policy,
      trustedTenantId: TENANT_A,
      subjectTenantId: TENANT_A,
      actorKind: ActorKind.HumanUser,
      purpose: 'CONTINUOUS_BACKGROUND_TRACKING',
      requestedPrecision: 'EXACT_COORDINATES',
      hasExplicitOperationalBasis: true,
      claimsVisitProofFromGpsAlone: false,
      ageDays: 5,
      underLegalHold: false,
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
    });
    assert.equal(prohibited.ok, true);
    if (!prohibited.ok) return;
    assert.equal(prohibited.value.allowed, false);
    assert.equal(prohibited.value.grantedPrecision, 'SUPPRESSED');

    // Claiming visit proof from GPS alone MUST be denied
    const gpsProof = evaluateLocationPrivacy({
      policy,
      trustedTenantId: TENANT_A,
      subjectTenantId: TENANT_A,
      actorKind: ActorKind.HumanUser,
      purpose: 'VISIT_VERIFICATION_REVIEW',
      requestedPrecision: 'EXACT_COORDINATES',
      hasExplicitOperationalBasis: true,
      claimsVisitProofFromGpsAlone: true,
      ageDays: 5,
      underLegalHold: false,
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
    });
    assert.equal(gpsProof.ok, true);
    if (!gpsProof.ok) return;
    assert.equal(gpsProof.value.allowed, false);
    assert.equal(gpsProof.value.gpsAloneProvesVisit, false);
    assert.ok(gpsProof.value.reasons.includes('GPS_ALONE_NEVER_PROVES_VISIT'));

    // Precision downgraded for aggregate analytics
    const minimized = evaluateLocationPrivacy({
      policy,
      trustedTenantId: TENANT_A,
      subjectTenantId: TENANT_A,
      actorKind: ActorKind.HumanUser,
      purpose: 'AGGREGATE_COVERAGE_ANALYTICS',
      requestedPrecision: 'EXACT_COORDINATES',
      hasExplicitOperationalBasis: true,
      claimsVisitProofFromGpsAlone: false,
      ageDays: 10,
      underLegalHold: false,
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
    });
    assert.equal(minimized.ok, true);
    if (!minimized.ok) return;
    assert.equal(minimized.value.outcome, 'ALLOW_MINIMIZED');
    assert.equal(minimized.value.grantedPrecision, 'TERRITORY_ONLY');

    // AI actor capped at TERRITORY_ONLY even on incident investigation
    const aiLoc = evaluateLocationPrivacy({
      policy,
      trustedTenantId: TENANT_A,
      subjectTenantId: TENANT_A,
      actorKind: ActorKind.AiAgent,
      purpose: 'INCIDENT_INVESTIGATION',
      requestedPrecision: 'EXACT_COORDINATES',
      hasExplicitOperationalBasis: true,
      claimsVisitProofFromGpsAlone: false,
      ageDays: 2,
      underLegalHold: false,
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
    });
    assert.equal(aiLoc.ok, true);
    if (!aiLoc.ok) return;
    assert.equal(aiLoc.value.grantedPrecision, 'TERRITORY_ONLY');
    assert.equal(aiLoc.value.outcome, 'ALLOW_MINIMIZED');
  });

  it('5. enforces data minimization, legal hold, retention expiration, and deletion rules', () => {
    const policy = makePolicy();
    const res = evaluateDataMinimization({
      policy,
      trustedTenantId: TENANT_A,
      subjectTenantId: TENANT_A,
      actorKind: ActorKind.AiAgent,
      highestSensitivity: 'PERSONAL_IDENTIFIABLE',
      ageDays: 400,
      underLegalHold: true,
      hasUnresolvedReconciliation: false,
      deletionRequested: true,
      fields: [
        {
          fieldName: 'territoryId',
          sensitivity: 'INTERNAL',
          requiredForPurpose: true,
          redactWhenMinimized: false,
          maskWhenExported: false,
        },
        {
          fieldName: 'customerPhone',
          sensitivity: 'PERSONAL_IDENTIFIABLE',
          requiredForPurpose: true,
          redactWhenMinimized: true,
          maskWhenExported: true,
        },
        {
          fieldName: 'homeAddress',
          sensitivity: 'PERSONAL_IDENTIFIABLE',
          requiredForPurpose: false,
          redactWhenMinimized: true,
          maskWhenExported: false,
        },
      ],
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.retentionDisposition, 'LEGAL_HOLD');
    assert.equal(res.value.deletionPermitted, false);
    assert.deepEqual(res.value.allowedFields, ['territoryId']);
    assert.deepEqual(res.value.redactedFields, ['customerPhone', 'homeAddress']);
    assert.ok(res.value.reasons.includes('DELETION_BLOCKED_LEGAL_HOLD'));

    // Expired retention without legal hold or unresolved reconciliation allows deletion
    const delOk = evaluateDataMinimization({
      policy,
      trustedTenantId: TENANT_A,
      subjectTenantId: TENANT_A,
      actorKind: ActorKind.HumanUser,
      highestSensitivity: 'PRECISE_LOCATION',
      ageDays: 120,
      underLegalHold: false,
      hasUnresolvedReconciliation: false,
      deletionRequested: true,
      fields: [],
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
    });
    assert.equal(delOk.ok, true);
    if (!delOk.ok) return;
    assert.equal(delOk.value.retentionDisposition, 'ELIGIBLE_FOR_DELETION');
    assert.equal(delOk.value.deletionPermitted, true);
  });

  it('6. distinguishes contract-level integrity checks from cryptographic proof and detects suspected tampering', () => {
    const matched = evaluateEvidenceProvenance({
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      entityKind: 'p10_record',
      sourceDomain: 'P10',
      sourceRecordId: 'gpse_001',
      capturedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:00:00Z'),
      serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:01:00Z'),
      clientProvided: true,
      checkLevel: 'NON_CRYPTO_FINGERPRINT_FNV1A64',
      expectedFingerprint: 'secf_0123456789abcdef',
      actualFingerprint: 'secf_0123456789abcdef',
      declaredExternalDigest: null,
      claimsCryptographicProof: false,
      claimsDurableTamperProofLog: false,
      claimsVisitProofFromGpsAlone: false,
    });
    assert.equal(matched.ok, true);
    if (!matched.ok) return;
    assert.equal(matched.value.integrityOutcome, 'FINGERPRINT_MATCHED_NON_CRYPTO');
    assert.equal(matched.value.accepted, true);
    assert.equal(matched.value.isCryptographicallyVerified, false);
    assert.equal(matched.value.isTamperProof, false);
    assert.equal(matched.value.hasDurableImmutableAuditLog, false);
    assert.equal(matched.value.clientEvidenceIsSelfAuthoritative, false);

    // Tampered fingerprint
    const tampered = evaluateEvidenceProvenance({
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      entityKind: 'p10_record',
      sourceDomain: 'P10',
      sourceRecordId: 'gpse_001',
      capturedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:00:00Z'),
      serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:01:00Z'),
      clientProvided: true,
      checkLevel: 'NON_CRYPTO_FINGERPRINT_FNV1A64',
      expectedFingerprint: 'secf_0123456789abcdef',
      actualFingerprint: 'secf_ffffffffffffffff',
      declaredExternalDigest: null,
      claimsCryptographicProof: true,
      claimsDurableTamperProofLog: true,
      claimsVisitProofFromGpsAlone: true,
    });
    assert.equal(tampered.ok, true);
    if (!tampered.ok) return;
    assert.equal(tampered.value.integrityOutcome, 'TAMPER_SUSPECTED');
    assert.equal(tampered.value.accepted, false);
  });

  it('7. enforces idempotency, replay detection, clock skew bounds, optimistic concurrency, and offline trust boundaries', () => {
    const policy = makePolicy();
    const seen = [
      {
        tenantId: TENANT_A,
        eventId: 'oevt_001',
        idempotencyKey: 'idem_evt_001',
        payloadFingerprint: 'pfp_aaaa1111bbbb2222',
        nonce: 'nonce_001',
        serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:00:00Z'),
      },
      {
        tenantId: TENANT_B,
        eventId: 'oevt_other',
        idempotencyKey: 'idem_evt_shared',
        payloadFingerprint: 'pfp_9999999999999999',
        nonce: 'nonce_shared',
        serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:00:00Z'),
      },
    ];

    // Idempotent duplicate noop
    const dup = evaluateReplayAndIdempotency({
      policy,
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      eventId: 'oevt_001',
      idempotencyKey: 'idem_evt_001',
      payloadFingerprint: 'pfp_aaaa1111bbbb2222',
      nonce: 'nonce_001',
      clientCapturedAtUtc: asP10IsoUtcTimestamp('2026-12-28T09:59:00Z'),
      serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:01:00Z'),
      seenEvents: seen,
    });
    assert.equal(dup.ok, true);
    if (!dup.ok) return;
    assert.equal(dup.value.outcome, 'DUPLICATE_IDEMPOTENT_NOOP');
    assert.equal(dup.value.shouldProcess, false);

    // Same idempotencyKey + different payload -> conflict
    const keyConflict = evaluateReplayAndIdempotency({
      policy,
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      eventId: 'oevt_002',
      idempotencyKey: 'idem_evt_001',
      payloadFingerprint: 'pfp_cccc3333dddd4444',
      nonce: 'nonce_002',
      clientCapturedAtUtc: asP10IsoUtcTimestamp('2026-12-28T09:59:00Z'),
      serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:01:00Z'),
      seenEvents: seen,
    });
    assert.equal(keyConflict.ok, true);
    if (!keyConflict.ok) return;
    assert.equal(keyConflict.value.outcome, 'IDEMPOTENCY_KEY_CONFLICT');

    // Cross-tenant seen event with same key MUST NOT leak or block TENANT_A
    const crossTenantNoLeak = evaluateReplayAndIdempotency({
      policy,
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      eventId: 'oevt_003',
      idempotencyKey: 'idem_evt_shared',
      payloadFingerprint: 'pfp_1111222233334444',
      nonce: 'nonce_shared',
      clientCapturedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:00:00Z'),
      serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:01:00Z'),
      seenEvents: seen,
    });
    assert.equal(crossTenantNoLeak.ok, true);
    if (!crossTenantNoLeak.ok) return;
    assert.equal(crossTenantNoLeak.value.outcome, 'ACCEPTED_FIRST_SEEN');

    // Reused nonce in window -> REPLAY_REJECTED
    const replay = evaluateReplayAndIdempotency({
      policy,
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      eventId: 'oevt_004',
      idempotencyKey: 'idem_evt_004',
      payloadFingerprint: 'pfp_aaaa1111bbbb2222',
      nonce: 'nonce_001',
      clientCapturedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:00:00Z'),
      serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:05:00Z'),
      seenEvents: seen,
    });
    assert.equal(replay.ok, true);
    if (!replay.ok) return;
    assert.equal(replay.value.outcome, 'REPLAY_REJECTED');

    // Future clock skew rejected
    const skew = evaluateReplayAndIdempotency({
      policy,
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      eventId: 'oevt_005',
      idempotencyKey: 'idem_evt_005',
      payloadFingerprint: 'pfp_aaaa1111bbbb2222',
      nonce: 'nonce_005',
      clientCapturedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
      serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:00:00Z'),
      seenEvents: seen,
    });
    assert.equal(skew.ok, true);
    if (!skew.ok) return;
    assert.equal(skew.value.outcome, 'CLOCK_SKEW_REJECTED');

    // Optimistic concurrency stale write & terminal immutability
    const stale = evaluateOptimisticConcurrency({
      trustedTenantId: TENANT_A,
      recordTenantId: TENANT_A,
      expectedAggregateVersion: 1,
      currentAggregateVersion: 3,
      expectedVersionToken: asP10VersionToken('v1'),
      currentVersionToken: asP10VersionToken('v3'),
      currentRecordIsTerminalOrSuperseded: false,
      currentMetadata: makeConcurrency(3),
    });
    assert.equal(stale.ok, true);
    if (!stale.ok) return;
    assert.equal(stale.value.outcome, 'STALE_VERSION_CONFLICT');
    assert.equal(stale.value.requiresReload, true);

    const terminal = evaluateOptimisticConcurrency({
      trustedTenantId: TENANT_A,
      recordTenantId: TENANT_A,
      expectedAggregateVersion: 3,
      currentAggregateVersion: 3,
      expectedVersionToken: asP10VersionToken('v3'),
      currentVersionToken: asP10VersionToken('v3'),
      currentRecordIsTerminalOrSuperseded: true,
      currentMetadata: makeConcurrency(3),
    });
    assert.equal(terminal.ok, true);
    if (!terminal.ok) return;
    assert.equal(terminal.value.outcome, 'HISTORICAL_REVISION_IMMUTABLE');

    // Offline sync trust boundary blocks client self-assertion & bypasses
    const untrustedOffline = evaluateOfflineTrustBoundary({
      policy,
      trustedTenantId: TENANT_A,
      envelopeTenantId: TENANT_A,
      tenantSource: 'auth_token',
      deviceId: 'dev_android_01',
      batchEventCount: 5,
      sequenceNumber: 10,
      clientCapturedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:00:00Z'),
      serverReceivedAtUtc: asP10IsoUtcTimestamp('2026-12-28T10:01:00Z'),
      payloadFingerprint: 'pfp_aaaa1111bbbb2222',
      clientClaimsServerVerified: true,
      clientClaimsVisitVerified: true,
      clientClaimsRoleOverride: true,
      clientRequestsTenantBypass: true,
    });
    assert.equal(untrustedOffline.ok, true);
    if (!untrustedOffline.ok) return;
    assert.equal(untrustedOffline.value.acceptedForQuarantinedIngestion, false);
    assert.equal(untrustedOffline.value.clientEvidenceIsSelfAuthoritative, false);
    assert.ok(untrustedOffline.value.violations.length >= 4);
  });

  it('8. classifies operational failures, policy lifecycle, decision history tampering, hostile inputs, purity, and barrel isolation', () => {
    const policy = makePolicy();

    // Transient failure is retryable with deterministic backoff
    const retryRes = evaluateOperationalFailure({
      policy,
      caseId: asP10ResilienceCaseId('rslc_transient_01'),
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      category: 'TRANSIENT_INFRASTRUCTURE',
      attemptCount: 1,
      sourceDomain: 'P10',
      errorSummary: 'Temporary upstream timeout',
      trace: makeTrace(),
    });
    assert.equal(retryRes.ok, true);
    if (!retryRes.ok) return;
    assert.equal(retryRes.value.retryable, true);
    assert.equal(retryRes.value.recoveryAction, 'RETRY_WITH_BACKOFF');
    assert.equal(retryRes.value.recommendedBackoffMs, 2000);

    // Integrity tamper suspected NEVER auto-retries
    const tamperFail = evaluateOperationalFailure({
      policy,
      caseId: asP10ResilienceCaseId('rslc_tamper_01'),
      trustedTenantId: TENANT_A,
      tenantId: TENANT_A,
      category: 'INTEGRITY_TAMPER_SUSPECTED',
      attemptCount: 0,
      sourceDomain: 'P10',
      errorSummary: 'Fingerprint mismatch on uploaded evidence',
      trace: makeTrace(),
    });
    assert.equal(tamperFail.ok, true);
    if (!tamperFail.ok) return;
    assert.equal(tamperFail.value.retryable, false);
    assert.equal(tamperFail.value.requiresSecurityReview, true);
    assert.equal(tamperFail.value.deadLetterRecommended, true);

    // Policy lifecycle: DRAFT -> ACTIVE allowed for HumanUser, denied for AiAgent
    const draft = makePolicy({ lifecycleStatus: 'DRAFT' });
    assert.equal(
      transitionSecurityPolicyLifecycle(draft, 'ACTIVE', {
        trustedTenantId: TENANT_A,
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
        nextPolicyVersionId: 'secv_default_2026_v2',
        updatedAtUtc: '2026-12-28T12:00:00Z',
        changeReason: 'Attempt by AI agent',
      }).ok,
      false,
    );
    const active = transitionSecurityPolicyLifecycle(draft, 'ACTIVE', {
      trustedTenantId: TENANT_A,
      actorId: ACTOR_SEC,
      actorKind: ActorKind.HumanUser,
      nextPolicyVersionId: 'secv_default_2026_v2',
      updatedAtUtc: '2026-12-28T12:00:00Z',
      changeReason: 'Approved policy activation',
    });
    assert.equal(active.ok, true);
    if (!active.ok) return;
    assert.equal(active.value.revisionNumber, 2);
    assert.equal(active.value.supersedesPolicyVersionId, draft.policyVersionId);

    // Decision record fingerprint reproducibility & tamper detection
    const baseDecision: P10SecurityDecisionRecord = {
      contractVersion: P10_TERRITORY_SECURITY_CONTRACT_VERSION,
      decisionId: asP10SecurityDecisionId('secd_auth_001'),
      supersedesDecisionId: null,
      revisionNumber: 1,
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      policyId: policy.policyId,
      policyVersionId: policy.policyVersionId,
      decisionDomain: 'AUTHORIZATION',
      outcome: 'DENY',
      reasons: ['AI_ACTOR_AUTHORITY_NONE'],
      evaluatedAtUtc: asP10IsoUtcTimestamp('2026-12-28T12:00:00Z'),
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      trace: makeTrace(),
      decisionFingerprint: computeSecurityDecisionFingerprint({
        tenantId: TENANT_A,
        policyVersionId: policy.policyVersionId,
        decisionDomain: 'AUTHORIZATION',
        outcome: 'DENY',
        reasons: ['AI_ACTOR_AUTHORITY_NONE'],
        evaluatedAtUtc: '2026-12-28T12:00:00Z',
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
        correlationId: 'corr_p1022_01',
      }),
      isCryptographicallyVerified: false,
      isDurableAuditLog: false,
      p11CanonicalAuthorizationVerified: false,
      advisoryOnly: true,
      mutatesOperationalRecords: false,
      preservesDecisionHistory: true,
    };
    assert.equal(validateSecurityDecisionRecord(baseDecision, TENANT_A).ok, true);

    const tamperedDecision = {
      ...baseDecision,
      decisionFingerprint: asP10SecurityFingerprint('secf_0000000000000000'),
    };
    const tamperedCheck = validateSecurityDecisionRecord(tamperedDecision, TENANT_A);
    assert.equal(tamperedCheck.ok, false);
    if (!tamperedCheck.ok) {
      assert.ok(
        tamperedCheck.errors.some(
          (e) => e.code === P10TerritorySecurityErrorCode.FingerprintMismatch,
        ),
      );
    }

    // Hostile input (own __proto__, getter trap, circular ref)
    const protoPolicy = makePolicy() as unknown as Record<string, unknown>;
    Object.defineProperty(protoPolicy, '__proto__', { value: { evil: true }, enumerable: true });
    assert.equal(validateSecurityPolicyRecord(protoPolicy, TENANT_A).ok, false);

    const circularPolicy: Record<string, unknown> = { ...makePolicy() };
    circularPolicy.self = circularPolicy;
    assert.equal(validateSecurityPolicyRecord(circularPolicy, TENANT_A).ok, false);

    const getterPolicy = makePolicy() as unknown as Record<string, unknown>;
    Object.defineProperty(getterPolicy, 'policyId', {
      enumerable: true,
      get() {
        throw new Error('getter boom');
      },
    });
    assert.equal(validateSecurityPolicyRecord(getterPolicy, TENANT_A).ok, false);

    // Static purity scan
    for (const relPath of [
      'src/shared/territorySecurityContracts.ts',
      'src/shared/territorySecurityValidators.ts',
    ]) {
      const src = fs.readFileSync(relPath, 'utf8');
      for (const forbidden of [
        'Date.now(',
        'new Date(',
        'Math.random(',
        'parseFloat(',
        'process.env',
        'require(',
        'node:fs',
        'node:crypto',
        'fetch(',
      ]) {
        assert.equal(
          src.includes(forbidden),
          false,
          `Forbidden token ${forbidden} found in ${relPath}`,
        );
      }
    }

    // Barrel isolation: src/shared/index.ts must NOT export territorySecurity
    const indexSrc = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(indexSrc.includes('territorySecurity'), false);
  });
});
