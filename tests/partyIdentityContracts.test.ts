import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel, DatabaseRole, DomainId } from '../src/shared/constants.ts';
import { getDomainManifest } from '../src/shared/domains.ts';
import {
  SyncConflictPolicy,
  SyncOperationState,
  type SyncEnvelope,
} from '../src/shared/events.ts';
import {
  PARTY_CORE_DOMAIN_AI_LEVEL,
  PARTY_EVIDENCE_COMPLETENESS_STATES,
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_IDENTITY_CONTRACT_VERSION,
  PARTY_OPEN_BLOCKERS,
  PARTY_PROVISIONAL_PERMISSIONS,
  PartyIdentityErrorCode,
  type CustomerId,
  type PartyAliasId,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalId,
  type PartyExternalIdRecordId,
  type PartyIdentityEvidenceId,
  type PartyIdentityRecord,
  type PartyIdentitySyncEnvelope,
  type PartyId,
  type PartyOwnerDecisionInput,
  type PartyRoleLinkId,
} from '../src/shared/partyIdentityContracts.ts';
import {
  createPartyGovernanceNonClaims,
  normalizePartyIdentifierSafe,
  serializePartyCanonicalJson,
  validatePartyApprovalEvidence,
  validatePartyGovernanceRequest,
  validatePartyIdentityRecord,
  validatePartyIdentitySyncEnvelope,
  validatePartyIdentityVersionTransition,
  validatePartyOwnerDecisionInput,
} from '../src/shared/partyIdentityValidators.ts';
import { ApprovalLifecycleStatus } from '../src/shared/procurementContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { EvidenceCompletenessState } from '../src/shared/unifiedDistributorVisibility.ts';
import type { VanLoadDemandInput } from '../server/modules/core-distribution/inventory/vanLoadPlanningEngine.ts';
import type { DeliveryOutcomeInput } from '../server/modules/core-distribution/inventory/vehicleStockReturnsOffline.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const ACTOR_USER_1 = 'actor-user-1' as ActorId;
const ACTOR_USER_2 = 'actor-user-2' as ActorId;
const ACTOR_AI = 'actor-ai-agent' as ActorId;
const PARTY_1 = 'party-001' as PartyId;
const SUP_1 = 'sup-001' as SupplierId;
const CUST_1 = 'cust-001' as CustomerId;

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_USER_1,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['party-steward'],
    permissions: [
      PARTY_PROVISIONAL_PERMISSIONS.READ,
      PARTY_PROVISIONAL_PERMISSIONS.WRITE,
      PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
      PARTY_PROVISIONAL_PERMISSIONS.ACTIVATE,
    ],
    ...overrides,
  };
}

function makeTenantContext(overrides?: Partial<TenantContext>): TenantContext {
  return {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
    ...overrides,
  };
}

function makeValidParty(overrides?: Partial<PartyIdentityRecord>): PartyIdentityRecord {
  return {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyKind: 'legal_entity',
    legalName: 'Acme Traders (Pvt.) Ltd.',
    displayNameEn: 'Acme Traders',
    displayNameUr: 'ایکمی ٹریڈرز',
    tradingNameEn: 'Acme Distribution',
    tradingNameUr: 'ایکمی ڈسٹری بیوشن',
    parentPartyId: null,
    lifecycleStatus: 'unverified_draft',
    version: 1,
    aliases: [
      {
        partyAliasId: 'alias-001' as PartyAliasId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        aliasType: 'trading_name',
        rawValue: 'Acme Foods',
        normalizedKey: 'ACMEFOODS',
        locale: 'en',
        effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
        isCanonicalIdentity: false,
      },
    ],
    externalIdentifiers: [
      {
        recordId: 'ext-001' as PartyExternalIdRecordId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        identifierType: 'erp_vendor_code',
        issuer: 'LEGACY_ERP',
        rawValue: 'VND-1001',
        normalizedValue: 'VND1001',
        verificationState: 'UNVERIFIED_SUBMITTED',
        conflictState: 'none',
        effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
        isCanonicalIdentity: false,
        isGloballyUnique: false,
        isExternalAuthorityVerified: false,
        provenance: {
          sourceSystem: 'onboarding_csv',
          sourceRefId: 'batch-1-row-2',
          suppliedAt: '2026-12-24T06:00:00Z',
          suppliedBy: ACTOR_USER_1,
          isSupplierSuppliedUntrusted: true,
          isPersistedAuditRecord: false,
        },
      },
    ],
    identityEvidence: [
      {
        evidenceId: 'ev-001' as PartyIdentityEvidenceId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        evidenceKind: 'tax_id_declaration',
        issuer: 'FBR_DECLARED_UNVERIFIED',
        submittedValue: '1234567-8',
        normalizedValue: '12345678',
        evidenceRef: 'doc-ntn-001',
        verificationState: 'UNVERIFIED_SUBMITTED',
        taxVerificationState: 'UNVERIFIED_EVIDENCE',
        reviewedByActorId: null,
        reviewedAtIso: null,
        expiresAtIso: '2027-12-31T23:59:59Z',
        isConflicted: false,
        isExternalAuthorityVerified: false,
        isTaxOrLegalVerificationPerformed: false,
        provenance: {
          sourceSystem: 'manual_intake',
          sourceRefId: 'intake-001',
          suppliedAt: '2026-12-24T06:00:00Z',
          suppliedBy: ACTOR_USER_1,
          isSupplierSuppliedUntrusted: true,
          isPersistedAuditRecord: false,
        },
      },
    ],
    linkedRoleRefs: [
      {
        linkId: 'role-sup-1' as PartyRoleLinkId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        roleKind: 'supplier',
        supplierId: SUP_1,
        isRelationshipLifecycleAuthority: false,
      },
      {
        linkId: 'role-cust-1' as PartyRoleLinkId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        roleKind: 'customer',
        customerId: CUST_1,
        isRelationshipLifecycleAuthority: false,
      },
    ],
    completeness: 'PARTIAL',
    completenessReasonCode: 'EVIDENCE_UNVERIFIED_ONLY',
    unresolvedPolicyInputs: [
      {
        decisionId: 'P5-OD-02',
        resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
        value: null,
        signOffEvidenceRef: null,
        isRatifiedByOwner: false,
      },
    ],
    provenance: {
      sourceSystem: 'manual_intake',
      sourceRefId: 'intake-001',
      createdBy: ACTOR_USER_1,
      createdAtIso: '2026-12-24T06:00:00Z',
      updatedBy: ACTOR_USER_1,
      updatedAtIso: '2026-12-24T06:00:00Z',
      isCallerSuppliedUntrusted: true,
      isPersistedAuditRecord: false,
    },
    nonClaims: createPartyGovernanceNonClaims(),
    ...overrides,
  };
}

function makeValidApproval(overrides?: Partial<PartyApprovalEvidenceRecord>): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'appr-001' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType: 'party_merge',
    subjectId: PARTY_1,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: ACTOR_USER_2,
    submitterActorId: ACTOR_USER_1,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Manual identity match verified internally against submitted docs.',
    decidedAtIso: '2026-12-24T06:30:00Z',
    expiresAtIso: '2027-01-24T06:30:00Z',
    payloadHash: 'sha256_0123456789abcdef',
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

test('1. Valid canonical Party passes deterministic validation with p5.2.v1 version', () => {
  const party = makeValidParty();
  const res = validatePartyIdentityRecord(party, {
    expectedTenantId: TENANT_A,
    referenceTimeIso: '2026-12-24T07:00:00Z',
  });
  assert.equal(res.valid, true);
  assert.equal(res.contractVersion, PARTY_IDENTITY_CONTRACT_VERSION);
  assert.equal(res.findings.length, 0);
  assert.equal(res.value?.partyId, PARTY_1);
  assert.equal(
    serializePartyCanonicalJson(party),
    serializePartyCanonicalJson(structuredClone(party)),
  );
});

test('2. Missing and malformed required fields fail closed', () => {
  const missingDisplay = makeValidParty({ displayNameEn: '   ' });
  const r1 = validatePartyIdentityRecord(missingDisplay);
  assert.equal(r1.valid, false);
  assert.ok(r1.findings.some((f) => f.code === PartyIdentityErrorCode.MissingRequiredField));

  const missingLegalClaimsComplete = makeValidParty({
    legalName: null,
    completeness: 'COMPLETE',
  });
  const r2 = validatePartyIdentityRecord(missingLegalClaimsComplete);
  assert.equal(r2.valid, false);
  assert.ok(r2.findings.some((f) => f.code === PartyIdentityErrorCode.InvalidCompletenessState));

  const selfParent = makeValidParty({ parentPartyId: PARTY_1 });
  const r3 = validatePartyIdentityRecord(selfParent);
  assert.equal(r3.valid, false);
  assert.ok(r3.findings.some((f) => f.code === PartyIdentityErrorCode.SelfParentCycle));

  assert.equal(validatePartyIdentityRecord(null).valid, false);
  assert.equal(validatePartyIdentityRecord(new Map()).valid, false);
});

test('3. Single Party identity supports future Supplier and Customer roles without duplication', () => {
  const party = makeValidParty();
  assert.equal(party.linkedRoleRefs.length, 2);
  assert.equal(party.linkedRoleRefs[0]?.roleKind, 'supplier');
  assert.equal(party.linkedRoleRefs[1]?.roleKind, 'customer');
  assert.equal(validatePartyIdentityRecord(party).valid, true);

  const dupSupplier = makeValidParty({
    linkedRoleRefs: [party.linkedRoleRefs[0]!, party.linkedRoleRefs[0]!],
  });
  const res = validatePartyIdentityRecord(dupSupplier);
  assert.equal(res.valid, false);
  assert.ok(res.findings.some((f) => f.code === PartyIdentityErrorCode.DuplicateRoleReference));
});

test('4. CustomerId remains structurally assignable to string consumers (P3.7.8/P3.7.9)', () => {
  const cust: CustomerId = 'cust-retail-042' as CustomerId;
  const plainString: string = cust;
  assert.equal(plainString, 'cust-retail-042');

  const demandCheck: Pick<VanLoadDemandInput, 'customerId'> = { customerId: cust };
  const blockedCheck: readonly string[] = [cust];
  const deliveryCheck: Pick<DeliveryOutcomeInput, 'customerId'> = { customerId: cust };
  assert.equal(demandCheck.customerId, 'cust-retail-042');
  assert.equal(blockedCheck[0], 'cust-retail-042');
  assert.equal(deliveryCheck.customerId, 'cust-retail-042');
});

test('5. Reuses existing src/shared/events.ts SyncEnvelope<TPayload> without collision', () => {
  const party = makeValidParty();
  const envelope: PartyIdentitySyncEnvelope = {
    operationId: 'op-001',
    idempotencyKey: 'idem-party-001',
    tenantId: TENANT_A,
    originDatabase: DatabaseRole.Offline,
    targetDatabase: DatabaseRole.Authoritative,
    domain: DomainId.CoreDistribution,
    actionType: 'party.identity.upsert',
    baseVersion: 0,
    clientOccurredAt: '2026-12-24T06:00:00Z',
    payloadChecksum: 'sha256_abcdef0123456789',
    conflictPolicy: SyncConflictPolicy.ManualReview,
    state: SyncOperationState.PendingLocal,
    payload: party,
  };
  const typedAsCanonical: SyncEnvelope<PartyIdentityRecord> = envelope;
  const res = validatePartyIdentitySyncEnvelope(typedAsCanonical, TENANT_A);
  assert.equal(res.valid, true);

  const wrongTenant = validatePartyIdentitySyncEnvelope(
    { ...envelope, tenantId: TENANT_B },
    TENANT_A,
  );
  assert.equal(wrongTenant.valid, false);
  assert.ok(wrongTenant.findings.some((f) => f.code === PartyIdentityErrorCode.TenantMismatch));

  const wrongOrigin = validatePartyIdentitySyncEnvelope(
    { ...envelope, originDatabase: DatabaseRole.Authoritative },
    TENANT_A,
  );
  assert.equal(wrongOrigin.valid, false);
  assert.ok(wrongOrigin.findings.some((f) => f.code === PartyIdentityErrorCode.InvalidSyncEnvelope));
});

test('6. Conflicting and duplicate external identifiers (incl. Urdu digits) fail closed', () => {
  const base = makeValidParty().externalIdentifiers[0]!;
  const party = makeValidParty({
    externalIdentifiers: [
      { ...base, rawValue: 'VND-1001', normalizedValue: 'VND1001' },
      { ...base, recordId: 'ext-002' as PartyExternalIdRecordId, rawValue: 'vnd ۱۰۰۱', normalizedValue: 'VND1001' },
    ],
  });
  const res = validatePartyIdentityRecord(party);
  assert.equal(res.valid, false);
  assert.ok(res.findings.some((f) => f.code === PartyIdentityErrorCode.ConflictingExternalIdentifier));

  const flaggedConflict = makeValidParty({
    externalIdentifiers: [{ ...base, conflictState: 'conflict_detected' }],
  });
  assert.equal(validatePartyIdentityRecord(flaggedConflict).valid, false);

  const unsafeNorm = normalizePartyIdentifierSafe('VND\u202E1001');
  assert.equal(unsafeNorm.ok, false);
});

test('7. Unverified declarations cannot masquerade as verified evidence; SoD enforced on manual review', () => {
  const baseEv = makeValidParty().identityEvidence[0]!;
  const fakeVerified = makeValidParty({
    identityEvidence: [
      { ...baseEv, isExternalAuthorityVerified: true as unknown as false },
    ],
  });
  const r1 = validatePartyIdentityRecord(fakeVerified);
  assert.equal(r1.valid, false);
  assert.ok(
    r1.findings.some((f) => f.code === PartyIdentityErrorCode.ClaimedExternalVerificationForbidden),
  );

  const selfReviewed = makeValidParty({
    identityEvidence: [
      {
        ...baseEv,
        verificationState: 'MANUALLY_REVIEWED_INTERNAL',
        reviewedByActorId: ACTOR_USER_1,
        reviewedAtIso: '2026-12-24T06:15:00Z',
        evidenceRef: 'rev-001',
      },
    ],
  });
  const r2 = validatePartyIdentityRecord(selfReviewed);
  assert.equal(r2.valid, false);
  assert.ok(r2.findings.some((f) => f.code === PartyIdentityErrorCode.SegregationOfDutiesViolation));

  const validManualReview = makeValidParty({
    identityEvidence: [
      {
        ...baseEv,
        verificationState: 'MANUALLY_REVIEWED_INTERNAL',
        reviewedByActorId: ACTOR_USER_2,
        reviewedAtIso: '2026-12-24T06:15:00Z',
        evidenceRef: 'rev-001',
      },
    ],
  });
  assert.equal(validatePartyIdentityRecord(validManualReview).valid, true);

  const expiredWarn = validatePartyIdentityRecord(
    makeValidParty({
      identityEvidence: [{ ...baseEv, expiresAtIso: '2025-01-01T00:00:00Z' }],
    }),
    { referenceTimeIso: '2026-12-24T07:00:00Z' },
  );
  assert.ok(expiredWarn.findings.some((f) => f.code === PartyIdentityErrorCode.EvidenceExpired));
});

test('8. Tenant ownership mismatch rejected everywhere (root, child, approval, governance)', () => {
  const base = makeValidParty();
  const res1 = validatePartyIdentityRecord(base, { expectedTenantId: TENANT_B });
  assert.equal(res1.valid, false);
  assert.ok(res1.findings.some((f) => f.code === PartyIdentityErrorCode.TenantMismatch));

  const crossChild = makeValidParty({
    externalIdentifiers: [{ ...base.externalIdentifiers[0]!, tenantId: TENANT_B }],
  });
  assert.equal(validatePartyIdentityRecord(crossChild, { expectedTenantId: TENANT_A }).valid, false);

  const headerUnverified = validatePartyGovernanceRequest({
    principal: makePrincipal(),
    tenantContext: makeTenantContext({ source: 'header_unverified' }),
    targetTenantId: TENANT_A,
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.READ,
    actionKind: 'read',
    isStateMutating: false,
  });
  assert.equal(headerUnverified.valid, false);
  assert.ok(headerUnverified.findings.some((f) => f.code === PartyIdentityErrorCode.TenantContextUnverified));
});

test('9. Stale identity version, invalid nextVersion, and timestamp regression fail closed', () => {
  const current = makeValidParty({ version: 2 });
  const stale = validatePartyIdentityVersionTransition({
    tenantId: TENANT_A,
    partyId: PARTY_1,
    expectedVersion: 1,
    currentRecord: current,
    nextVersion: 3,
    updatedAtIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
  });
  assert.equal(stale.valid, false);
  assert.ok(stale.findings.some((f) => f.code === PartyIdentityErrorCode.StaleVersion));

  const regressed = validatePartyIdentityVersionTransition({
    tenantId: TENANT_A,
    partyId: PARTY_1,
    expectedVersion: 2,
    currentRecord: current,
    nextVersion: 3,
    updatedAtIso: '2026-12-23T00:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
  });
  assert.equal(regressed.valid, false);
  assert.ok(regressed.findings.some((f) => f.code === PartyIdentityErrorCode.TimestampRegression));

  const ok = validatePartyIdentityVersionTransition({
    tenantId: TENANT_A,
    partyId: PARTY_1,
    expectedVersion: 2,
    currentRecord: current,
    nextVersion: 3,
    updatedAtIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
  });
  assert.equal(ok.valid, true);
});

test('10. Invalid provenance and claimed persisted audit fail closed', () => {
  const base = makeValidParty();
  const badAudit = makeValidParty({
    provenance: { ...base.provenance, isPersistedAuditRecord: true as unknown as false },
  });
  const r1 = validatePartyIdentityRecord(badAudit);
  assert.equal(r1.valid, false);
  assert.ok(r1.findings.some((f) => f.code === PartyIdentityErrorCode.InvalidProvenance));

  const badOrder = makeValidParty({
    provenance: {
      ...base.provenance,
      createdAtIso: '2026-12-24T08:00:00Z',
      updatedAtIso: '2026-12-24T07:00:00Z',
    },
  });
  assert.equal(validatePartyIdentityRecord(badOrder).valid, false);
});

test('11. Unknown fields, disallowed PII keys, and oversized fields/collections rejected', () => {
  const unknown = { ...makeValidParty(), unexpectedExtra: 'bad' };
  const r1 = validatePartyIdentityRecord(unknown);
  assert.equal(r1.valid, false);
  assert.ok(r1.findings.some((f) => f.code === PartyIdentityErrorCode.UnknownField));

  const pii = { ...makeValidParty(), cnic: '12345-1234567-1' };
  const r2 = validatePartyIdentityRecord(pii);
  assert.equal(r2.valid, false);
  assert.ok(r2.findings.some((f) => f.code === PartyIdentityErrorCode.DisallowedPiiField));

  const oversized = makeValidParty({ displayNameEn: 'A'.repeat(300) });
  const r3 = validatePartyIdentityRecord(oversized);
  assert.equal(r3.valid, false);
  assert.ok(r3.findings.some((f) => f.code === PartyIdentityErrorCode.TextLimitExceeded));
});

test('12. Prototype pollution, accessor getters, and circular payloads rejected', () => {
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
  const r1 = validatePartyIdentityRecord(protoPayload);
  assert.equal(r1.valid, false);
  assert.ok(r1.findings.some((f) => f.code === PartyIdentityErrorCode.PrototypePollutionKey));

  const accessorPayload = makeValidParty() as unknown as Record<string, unknown>;
  Object.defineProperty(accessorPayload, 'displayNameEn', {
    get() {
      return 'Evil';
    },
    enumerable: true,
    configurable: true,
  });
  const r2 = validatePartyIdentityRecord(accessorPayload);
  assert.equal(r2.valid, false);
  assert.ok(r2.findings.some((f) => f.code === PartyIdentityErrorCode.AccessorPropertyForbidden));

  const circular: Record<string, unknown> = { partyId: 'p1' };
  circular.self = circular;
  const r3 = validatePartyIdentityRecord(circular);
  assert.equal(r3.valid, false);
  assert.ok(r3.findings.some((f) => f.code === PartyIdentityErrorCode.CircularReference));
});

test('13. AI actors denied verification, approval, read, and mutation unconditionally', () => {
  const aiPrincipal = makePrincipal({
    actorId: ACTOR_AI,
    actorKind: ActorKind.AiAgent,
  });
  for (const actionKind of ['read', 'write', 'review', 'verify', 'approve', 'lifecycle'] as const) {
    const res = validatePartyGovernanceRequest({
      principal: aiPrincipal,
      tenantContext: makeTenantContext(),
      targetTenantId: TENANT_A,
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.READ,
      actionKind,
      isStateMutating: actionKind !== 'read',
    });
    assert.equal(res.valid, false);
    assert.ok(res.findings.some((f) => f.code === PartyIdentityErrorCode.AiAuthorityForbidden));
  }

  const aiApproval = validatePartyApprovalEvidence(
    makeValidApproval({ approverActorKind: ActorKind.AiAgent }),
    TENANT_A,
  );
  assert.equal(aiApproval.valid, false);
  assert.ok(aiApproval.findings.some((f) => f.code === PartyIdentityErrorCode.AiAuthorityForbidden));
});

test('14. CoreDistribution NO_AI governance parity matches src/shared/domains.ts', () => {
  assert.equal(PARTY_CORE_DOMAIN_AI_LEVEL, AiAuthorityLevel.None);
  assert.equal(getDomainManifest(DomainId.CoreDistribution).aiGovernance.level, AiAuthorityLevel.None);
  assert.equal(PARTY_GOVERNANCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
});

test('15. EvidenceCompletenessState retains exact four-member union', () => {
  const expected: readonly EvidenceCompletenessState[] = [
    'COMPLETE',
    'PARTIAL',
    'MISSING',
    'UNAVAILABLE',
  ];
  assert.deepEqual(PARTY_EVIDENCE_COMPLETENESS_STATES, expected);

  const badState = makeValidParty({
    completeness: 'UNAVAILABLE_HISTORY' as unknown as EvidenceCompletenessState,
  });
  const res = validatePartyIdentityRecord(badState);
  assert.equal(res.valid, false);
  assert.ok(res.findings.some((f) => f.code === PartyIdentityErrorCode.InvalidCompletenessState));
});

test('16. PARTY_GOVERNANCE_NON_CLAIMS and P5R-F02 wrappers enforce all boundaries', () => {
  const nc = createPartyGovernanceNonClaims();
  assert.equal(nc.isPartyMasterAuthority, false);
  assert.equal(nc.isCanonicalIdentityAuthority, false);
  assert.equal(nc.isLegalIdentityVerified, false);
  assert.equal(nc.isTaxComplianceVerified, false);
  assert.equal(nc.isCreditApproved, false);
  assert.equal(nc.isFinancialSolvencyVerified, false);
  assert.equal(nc.isPaymentReliabilityVerified, false);
  assert.equal(nc.isAuthorizedToTransact, false);
  assert.equal(nc.isPersisted, false);
  assert.equal(nc.isDatabaseUnique, false);
  assert.equal(nc.isGlobalDuplicateCheckPerformed, false);
  assert.equal(nc.isAuditSinkPersisted, false);
  assert.equal(nc.isAuthorizationEnforced, false);
  assert.equal(nc.rolePermissionMatrixVerified, false);
  assert.equal(nc.isAccountingPolicyRatified, false);
  assert.equal(nc.isProductionReady, false);
  assert.equal(nc.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(Object.isFrozen(nc), true);

  assert.equal(validatePartyApprovalEvidence(makeValidApproval(), TENANT_A).valid, true);

  const sodViolation = validatePartyApprovalEvidence(
    makeValidApproval({ approverActorId: ACTOR_USER_1, submitterActorId: ACTOR_USER_1 }),
    TENANT_A,
  );
  assert.equal(sodViolation.valid, false);
  assert.ok(sodViolation.findings.some((f) => f.code === PartyIdentityErrorCode.SegregationOfDutiesViolation));

  const validP5Policy: PartyOwnerDecisionInput = {
    decisionId: 'P5-OD-06',
    resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
    value: null,
    signOffEvidenceRef: null,
    isRatifiedByOwner: false,
  };
  const validOdPolicy: PartyOwnerDecisionInput = {
    decisionId: 'OD-10',
    resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
    value: null,
    signOffEvidenceRef: null,
    isRatifiedByOwner: false,
  };
  assert.equal(validatePartyOwnerDecisionInput(validP5Policy).valid, true);
  assert.equal(validatePartyOwnerDecisionInput(validOdPolicy).valid, true);

  const fakeRatified: PartyOwnerDecisionInput = {
    decisionId: 'P5-OD-01',
    resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
    value: null,
    signOffEvidenceRef: null,
    isRatifiedByOwner: true,
  };
  assert.equal(validatePartyOwnerDecisionInput(fakeRatified).valid, false);

  assert.ok(PARTY_OPEN_BLOCKERS.includes('PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID'));
  assert.ok(PARTY_OPEN_BLOCKERS.includes('WAREHOUSE_POSTING_DISABLED'));
  assert.ok(PARTY_OPEN_BLOCKERS.includes('OBS-P3713-02'));
  assert.ok(PARTY_OPEN_BLOCKERS.includes('P5-OD-01'));
  assert.ok(PARTY_OPEN_BLOCKERS.includes('OD-10'));
});
