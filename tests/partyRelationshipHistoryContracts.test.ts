import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupplierId } from '../src/shared/catalogue.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type {
  CommercialProfileRefId,
  CommercialTermSnapshotId,
} from '../src/shared/partyCommercialProfileContracts.ts';
import type {
  ContactId,
  PartyContactAssociationId,
  RepresentativeDesignationId,
} from '../src/shared/partyContactContracts.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalId,
  type PartyId,
  type PartyIdentityEvidenceId,
  type PartyIdentityRecord,
  type PartyProvenanceRecord,
} from '../src/shared/partyIdentityContracts.ts';
import {
  RELATIONSHIP_HISTORY_CONTRACT_VERSION,
  RELATIONSHIP_HISTORY_NON_CLAIMS,
  RelationshipHistoryErrorCode,
  asHistoricalCorrectionId,
  asRelationshipEvidenceLinkId,
  asRelationshipInteractionId,
  asRelationshipVersionSnapshotId,
  type HistoricalCorrectionRecord,
  type HistoricalCorrectionRequest,
  type RelationshipEvidenceRef,
  type RelationshipHistoryScope,
  type RelationshipInteractionRecord,
  type RelationshipVersionSnapshotRecord,
} from '../src/shared/partyRelationshipHistoryContracts.ts';
import {
  buildDeterministicRelationshipTimeline,
  canonicalizeAsciiJson,
  computeCanonicalPayloadSha256Hex,
  computeSha256Hex,
  lookupSnapshotAsOf,
  validateHistoricalCorrectionRecord,
  validateHistoricalCorrectionRequest,
  validateRelationshipEvidenceRef,
  validateRelationshipInteraction,
  validateRelationshipSnapshotChain,
  validateRelationshipVersionSnapshot,
} from '../src/shared/partyRelationshipHistoryValidators.ts';
import {
  ApprovalLifecycleStatus,
} from '../src/shared/procurementContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import type { CategoryId, ProductId } from '../src/shared/catalogue.ts';
import {
  SupplierClassification,
  SupplierLifecycleStatus,
  SupplierVerificationStatus,
} from '../src/shared/supplierIdentityContracts.ts';
import {
  RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  type CustomerRelationshipId,
  type CustomerRelationshipRecord,
} from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import {
  SUPPLIER_RELATIONSHIP_NON_CLAIMS,
  type PartyHoldRestrictionEvidence,
  type SupplierRelationshipId,
  type SupplierRelationshipRecord,
} from '../src/shared/supplierRelationshipContracts.ts';

// ---------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha-1' as TenantId;
const TENANT_B = 'tenant-beta-2' as TenantId;
const PARTY_1 = 'party-001' as PartyId;
const PARTY_2 = 'party-002' as PartyId;
const SUP_ID = 'sup-p43-01' as SupplierId;
const SUP_REL_ID = 'srel-001' as SupplierRelationshipId;
const CUST_ID = 'cust-001' as CustomerId;
const CUST_REL_ID = 'crel-001' as CustomerRelationshipId;
const CONTACT_ID = 'cnt-001' as ContactId;
const ASSOC_ID = 'pca-001' as PartyContactAssociationId;
const DESIG_ID = 'desig-001' as RepresentativeDesignationId;
const OUTLET_ID = 'out-001' as OutletId;
const COMM_PROF_ID = 'cprof-001' as CommercialProfileRefId;
const COMM_SNAP_ID = 'csnap-001' as CommercialTermSnapshotId;
const EV_ID_1 = 'ev-ident-001' as PartyIdentityEvidenceId;
const ACTOR_SUBMIT = 'actor-submit-1' as ActorId;
const ACTOR_REVIEW = 'actor-review-2' as ActorId;
const ACTOR_AI = 'actor-ai-9' as ActorId;
const WH_1 = 'wh-01' as WarehouseId;

const SUP_SCOPE: RelationshipHistoryScope = {
  roleKind: 'supplier',
  supplierRelationshipId: SUP_REL_ID,
  supplierId: SUP_ID,
};

const CUST_SCOPE: RelationshipHistoryScope = {
  roleKind: 'customer',
  customerRelationshipId: CUST_REL_ID,
  customerId: CUST_ID,
};

function makeProvenance(overrides?: Partial<PartyProvenanceRecord>): PartyProvenanceRecord {
  return {
    sourceSystem: 'distrova_p5_contract_test',
    sourceRefId: 'src-ref-13',
    createdBy: ACTOR_SUBMIT,
    createdAtIso: '2026-12-24T08:00:00Z',
    updatedBy: ACTOR_SUBMIT,
    updatedAtIso: '2026-12-24T08:00:00Z',
    isCallerSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makeEvidenceRef(overrides?: Partial<RelationshipEvidenceRef>): RelationshipEvidenceRef {
  return {
    linkId: asRelationshipEvidenceLinkId('evl-001'),
    tenantId: TENANT_A,
    partyId: PARTY_1,
    relationshipRoleKind: 'supplier',
    relationshipId: SUP_REL_ID,
    authorityKind: 'party_identity_evidence',
    targetEvidenceId: EV_ID_1,
    verificationState: 'UNVERIFIED_SUBMITTED',
    claimedVerifiedByReference: false,
    provenance: makeProvenance(),
    note: 'Submitted business registration copy.',
    impliesClaimVerified: false,
    isExternalAuthorityVerified: false,
    isCompetingEvidenceAuthority: false,
    ...overrides,
  };
}

function makeInteraction(
  overrides?: Partial<RelationshipInteractionRecord>,
): RelationshipInteractionRecord {
  return {
    interactionId: asRelationshipInteractionId('int-001'),
    tenantId: TENANT_A,
    partyId: PARTY_1,
    scope: SUP_SCOPE,
    interactionType: 'onboarding_discussion',
    recordingState: 'explicitly_recorded',
    subject: 'Initial onboarding call',
    summary: 'Discussed documentation checklist and delivery warehouse scope.',
    actorId: ACTOR_SUBMIT,
    actorKind: ActorKind.HumanUser,
    aiAdvisoryOnly: false,
    occurrenceTime: {
      precision: 'exact_iso_utc',
      occurredAtIso: '2026-12-20T09:00:00Z',
      isInferredOrFabricated: false,
    },
    recordedAtIso: '2026-12-20T09:15:00Z',
    version: 1,
    linkedRefs: {
      contactId: CONTACT_ID,
      contactAssociationId: ASSOC_ID,
      representativeDesignationId: DESIG_ID,
      outletId: OUTLET_ID,
      commercialProfileRefId: COMM_PROF_ID,
      commercialTermSnapshotId: COMM_SNAP_ID,
    },
    evidenceRefs: [makeEvidenceRef()],
    completeness: 'COMPLETE',
    provenance: makeProvenance(),
    isInferredFromAbsence: false,
    isEvidenceVerifiedByAi: false,
    isFinancialOrCreditClaim: false,
    isPersistedAuditRecord: false,
    nonClaims: RELATIONSHIP_HISTORY_NON_CLAIMS,
    ...overrides,
  };
}

function makeSnapshot(
  version: number,
  id: string,
  prevId: string | null,
  payload: Record<string, unknown>,
  effectiveAtIso: string,
  recordedAtIso: string,
  effectiveToIso: string | null,
  overrides?: Partial<RelationshipVersionSnapshotRecord>,
): RelationshipVersionSnapshotRecord {
  const digest = computeCanonicalPayloadSha256Hex(payload);
  assert.equal(digest.ok, true);
  return {
    relationshipVersionId: asRelationshipVersionSnapshotId(id),
    tenantId: TENANT_A,
    partyId: PARTY_1,
    scope: SUP_SCOPE,
    version,
    previousVersionId: prevId ? asRelationshipVersionSnapshotId(prevId) : null,
    payload,
    payloadHash: digest.ok ? digest.hash : '',
    changeSummary: [`Recorded snapshot v${version}`],
    changedBy: ACTOR_SUBMIT,
    changedByActorKind: ActorKind.HumanUser,
    approvedBy: null,
    approvalEvidence: null,
    reason: `Lifecycle checkpoint v${version}`,
    effectiveAtIso,
    recordedAtIso,
    effectiveWindow: {
      validFrom: effectiveAtIso,
      validUntil: effectiveToIso,
    },
    evidenceRefs: [],
    completeness: 'COMPLETE',
    isRetroactiveMutation: false,
    isPersistedAuditRecord: false,
    isImmutableDatabaseStorage: false,
    nonClaims: RELATIONSHIP_HISTORY_NON_CLAIMS,
    ...overrides,
  };
}

function makeApproval(
  overrides?: Partial<PartyApprovalEvidenceRecord>,
): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'appr-hist-01' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType: 'supplier_relationship_lifecycle',
    subjectId: SUP_REL_ID,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: ACTOR_REVIEW,
    submitterActorId: ACTOR_SUBMIT,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Independent review confirmed correction lineage.',
    decidedAtIso: '2026-12-24T09:00:00Z',
    expiresAtIso: '2027-01-24T09:00:00Z',
    payloadHash: 'a'.repeat(64),
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makeCorrection(
  overrides?: Partial<HistoricalCorrectionRecord>,
): HistoricalCorrectionRecord {
  return {
    correctionId: asHistoricalCorrectionId('corr-001'),
    tenantId: TENANT_A,
    partyId: PARTY_1,
    scope: SUP_SCOPE,
    targetKind: 'relationship_interaction',
    originalRecordId: 'int-001',
    expectedTargetVersion: 1,
    supersedesCorrectionId: null,
    correctionKind: 'factual_amendment',
    status: 'approved_recorded',
    reason: 'Clarified attendee reference on original interaction note.',
    correctedSummary: 'Updated note to reflect documented branch contact reference.',
    correctedOccurrenceTime: null,
    correctedPayloadHash: null,
    evidenceRefs: [makeEvidenceRef()],
    submitterActorId: ACTOR_SUBMIT,
    approverActorId: ACTOR_REVIEW,
    approverActorKind: ActorKind.HumanUser,
    approvalEvidence: makeApproval(),
    recordedAtIso: '2026-12-24T10:00:00Z',
    preservesOriginalRecord: true,
    isSilentOverwrite: false,
    isRecordDeleted: false,
    isPersistedAuditRecord: false,
    isImmutableDatabaseStorage: false,
    provenance: makeProvenance(),
    nonClaims: RELATIONSHIP_HISTORY_NON_CLAIMS,
    ...overrides,
  };
}

function makeParty(overrides?: Partial<PartyIdentityRecord>): PartyIdentityRecord {
  return {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyKind: 'legal_entity',
    legalName: 'Al-Noor Distributors (Pvt) Ltd',
    displayNameEn: 'Al-Noor Distributors',
    displayNameUr: null,
    tradingNameEn: 'Al-Noor',
    tradingNameUr: null,
    parentPartyId: null,
    lifecycleStatus: 'active',
    version: 2,
    aliases: [],
    externalIdentifiers: [],
    identityEvidence: [],
    linkedRoleRefs: [],
    completeness: 'COMPLETE',
    completenessReasonCode: null,
    unresolvedPolicyInputs: [],
    provenance: makeProvenance(),
    nonClaims: PARTY_GOVERNANCE_NON_CLAIMS,
    ...overrides,
  };
}

function makeSupplierRel(
  overrides?: Partial<SupplierRelationshipRecord>,
): SupplierRelationshipRecord {
  return {
    supplierRelationshipId: SUP_REL_ID,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    supplierId: SUP_ID,
    classification: SupplierClassification.AuthorizedDistributor,
    coverage: {
      categoryIds: ['cat-1' as CategoryId],
      principalIds: [],
      brandIds: [],
      productIds: ['prod-1' as ProductId],
      warehouseScope: [WH_1],
    },
    strategicDesignation: null,
    lifecycleStatus: SupplierLifecycleStatus.Active,
    verificationStatus: SupplierVerificationStatus.PendingManualReview,
    verificationEvidenceRefs: [EV_ID_1],
    commercialStatus: 'UNVERIFIED_REFS_ONLY',
    commercialEvidenceRefs: {
      offerRefs: [],
      priceListRefs: [],
      purchaseOrderRefs: [],
      approvalRefs: [],
      asnRefs: [],
      shipmentRefs: [],
      goodsReceiptRefs: [],
      inspectionRefs: [],
      acceptanceDecisionRefs: [],
      invoiceMatchRunRefs: [],
      costEvidenceRefs: [],
      completeness: 'MISSING',
      verificationStatus: 'UNVERIFIED_REFERENCE_ONLY',
      duplicatesP4Authority: false,
      isVerifiedByReferenceAlone: false,
    },
    contactRefs: [],
    effectiveWindow: {
      validFrom: '2026-01-01',
      validUntil: null,
    },
    completeness: 'COMPLETE',
    version: 1,
    provenance: makeProvenance(),
    unresolvedPolicyInputs: [],
    nonClaims: SUPPLIER_RELATIONSHIP_NON_CLAIMS,
    ...overrides,
  };
}

function makeCustomerRel(
  overrides?: Partial<CustomerRelationshipRecord>,
): CustomerRelationshipRecord {
  return {
    customerRelationshipId: CUST_REL_ID,
    customerId: CUST_ID,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    customerClass: 'retailer',
    warehouseScope: [WH_1],
    lifecycleStatus: 'active',
    verificationEvidenceRefs: [EV_ID_1],
    customerPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    effectiveWindow: {
      validFrom: '2026-01-01',
      validUntil: null,
    },
    completeness: 'COMPLETE',
    version: 1,
    provenance: makeProvenance(),
    unresolvedPolicyInputs: [],
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
    ...overrides,
  };
}

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_REVIEW,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['history-reviewer'],
    permissions: [PARTY_PROVISIONAL_PERMISSIONS.READ, PARTY_PROVISIONAL_PERMISSIONS.REVIEW],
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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('01. P5R-F12 pure-TS FIPS 180-4 SHA-256 vectors & canonical ASCII JSON invariance', () => {
  assert.equal(RELATIONSHIP_HISTORY_CONTRACT_VERSION, 'p5.13.v1');
  assert.equal(
    computeSha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    computeSha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    computeSha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );

  const a = computeCanonicalPayloadSha256Hex({ b: 2, a: 1, nested: { z: true, y: -0 } });
  const b = computeCanonicalPayloadSha256Hex({ nested: { y: 0, z: true }, a: 1, b: 2 });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.ok && b.ok && a.hash === b.hash, true);

  const badNum = canonicalizeAsciiJson({ x: Number.NaN });
  assert.equal(badNum.ok, false);
  const badUndef = canonicalizeAsciiJson({ x: undefined });
  assert.equal(badUndef.ok, false);
});

test('02. snapshot chain validates append-only links, detects gaps/regressions/tampering, and honors asOfIso lookup', () => {
  const s1 = makeSnapshot(
    1,
    'snap-1',
    null,
    { status: 'draft', tier: 'standard' },
    '2026-01-01T00:00:00Z',
    '2026-01-01T00:05:00Z',
    '2026-06-30T23:59:59Z',
  );
  const s2 = makeSnapshot(
    2,
    'snap-2',
    'snap-1',
    { status: 'active', tier: 'standard' },
    '2026-07-01T00:00:00Z',
    '2026-07-01T00:05:00Z',
    '2026-12-31T23:59:59Z',
  );
  const s3 = makeSnapshot(
    3,
    'snap-3',
    'snap-2',
    { status: 'active', tier: 'preferred' },
    '2027-01-01T00:00:00Z',
    '2027-01-01T00:05:00Z',
    null,
  );

  const ok = validateRelationshipSnapshotChain([s1, s2, s3]);
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.headVersion, 3);
  assert.equal(ok.value?.isPersistedAuditRecord, false);
  assert.equal(ok.value?.isDatabaseUnique, false);

  // Version gap rejected
  const gap = validateRelationshipSnapshotChain([s1, { ...s3, previousVersionId: s1.relationshipVersionId }]);
  assert.equal(gap.valid, false);
  assert.ok(gap.findings.some((f) => f.code === RelationshipHistoryErrorCode.VersionGapOrRegression));

  // Broken previousVersionId rejected
  const broken = validateRelationshipSnapshotChain([s1, { ...s2, previousVersionId: asRelationshipVersionSnapshotId('wrong-id') }]);
  assert.equal(broken.valid, false);
  assert.ok(broken.findings.some((f) => f.code === RelationshipHistoryErrorCode.BrokenPreviousVersionLink));

  // Timestamp regression rejected
  const regressed = validateRelationshipSnapshotChain([
    s1,
    makeSnapshot(
      2,
      'snap-2b',
      'snap-1',
      { status: 'active' },
      '2025-12-01T00:00:00Z',
      '2026-07-01T00:05:00Z',
      null,
    ),
  ]);
  assert.equal(regressed.valid, false);
  assert.ok(regressed.findings.some((f) => f.code === RelationshipHistoryErrorCode.TimestampRegression));

  // Tampered payload hash rejected
  const tampered = validateRelationshipVersionSnapshot({
    ...s1,
    payload: { status: 'hacked', tier: 'standard' },
  });
  assert.equal(tampered.valid, false);
  assert.ok(tampered.findings.some((f) => f.code === RelationshipHistoryErrorCode.PayloadHashMismatch));

  // Retroactive mutation & immutable storage claim rejected
  const retro = validateRelationshipVersionSnapshot({
    ...s1,
    isRetroactiveMutation: true as unknown as false,
    isImmutableDatabaseStorage: true as unknown as false,
  });
  assert.equal(retro.valid, false);
  assert.ok(retro.findings.some((f) => f.code === RelationshipHistoryErrorCode.RetroactiveMutationForbidden));
  assert.ok(retro.findings.some((f) => f.code === RelationshipHistoryErrorCode.ImmutableStorageClaimForbidden));

  // Effective-dated asOfIso lookup
  const hit = lookupSnapshotAsOf([s1, s2, s3], '2026-08-15T12:00:00Z');
  assert.equal(hit.valid, true);
  assert.equal(hit.value?.resolutionState, 'FOUND');
  assert.equal(hit.value?.snapshot?.relationshipVersionId, 'snap-2');

  const miss = lookupSnapshotAsOf([s1, s2, s3], '2025-05-01T00:00:00Z');
  assert.equal(miss.valid, true);
  assert.equal(miss.value?.resolutionState, 'NO_EFFECTIVE_SNAPSHOT');

  // Ambiguous overlap rejected fail-closed
  const overlapS2 = makeSnapshot(
    2,
    'snap-2-ov',
    'snap-1',
    { status: 'active' },
    '2026-05-01T00:00:00Z',
    '2026-05-01T00:05:00Z',
    null,
  );
  const ambig = lookupSnapshotAsOf([s1, overlapS2], '2026-06-01T00:00:00Z');
  assert.equal(ambig.valid, false);
});

test('03. interactions distinguish recording states, permit AI advisory drafts only, and reject inferred/unsupported claims', () => {
  const ok = validateRelationshipInteraction(makeInteraction(), makeTenantContext());
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.isPersistedAuditRecord, false);

  // Customer scope interaction with missing recordingState
  const custInt = validateRelationshipInteraction(
    makeInteraction({
      interactionId: asRelationshipInteractionId('int-cust-1'),
      scope: CUST_SCOPE,
      recordingState: 'missing',
      evidenceRefs: [
        makeEvidenceRef({
          relationshipRoleKind: 'customer',
          relationshipId: CUST_REL_ID,
        }),
      ],
    }),
    makeTenantContext(),
  );
  assert.equal(custInt.valid, true);

  // AI advisory summary draft permitted only when aiAdvisoryOnly=true & unverified
  const aiDraft = validateRelationshipInteraction(
    makeInteraction({
      interactionId: asRelationshipInteractionId('int-ai-1'),
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      interactionType: 'ai_advisory_summary_draft',
      recordingState: 'unverified',
      aiAdvisoryOnly: true,
    }),
    makeTenantContext(),
  );
  assert.equal(aiDraft.valid, true);

  // AI trying to emit authoritative interaction rejected
  const aiAuth = validateRelationshipInteraction(
    makeInteraction({
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      aiAdvisoryOnly: false,
    }),
    makeTenantContext(),
  );
  assert.equal(aiAuth.valid, false);
  assert.ok(aiAuth.findings.some((f) => f.code === RelationshipHistoryErrorCode.AiAuthorityForbidden));

  // Inferred interaction & unsupported creditworthiness claim rejected
  const inferred = validateRelationshipInteraction(
    makeInteraction({
      isInferredFromAbsence: true as unknown as false,
      summary: 'High creditworthiness and guaranteed ROI score.',
    }),
  );
  assert.equal(inferred.valid, false);
  assert.ok(inferred.findings.some((f) => f.code === RelationshipHistoryErrorCode.InferredInteractionForbidden));
  assert.ok(inferred.findings.some((f) => f.code === RelationshipHistoryErrorCode.UnsupportedClaimForbidden));

  // header_unverified & cross-tenant denied
  const badTenant = validateRelationshipInteraction(
    makeInteraction(),
    makeTenantContext({ source: 'header_unverified' }),
  );
  assert.equal(badTenant.valid, false);
  assert.ok(badTenant.findings.some((f) => f.code === RelationshipHistoryErrorCode.TenantContextUnverified));
});

test('04. evidence references reject implied verification, cross-tenant/cross-relationship links, duplicates & contradictions', () => {
  const ok = validateRelationshipEvidenceRef(makeEvidenceRef(), {
    tenantId: TENANT_A,
    partyId: PARTY_1,
    roleKind: 'supplier',
    relationshipId: SUP_REL_ID,
    tenantContext: makeTenantContext(),
  });
  assert.equal(ok.valid, true);

  const implied = validateRelationshipEvidenceRef(
    makeEvidenceRef({ claimedVerifiedByReference: true }),
  );
  assert.equal(implied.valid, false);
  assert.ok(implied.findings.some((f) => f.code === RelationshipHistoryErrorCode.UnverifiedClaimImpliedVerified));

  const extContradict = validateRelationshipEvidenceRef(
    makeEvidenceRef({
      authorityKind: 'external_document_pointer',
      verificationState: 'MANUALLY_REVIEWED_INTERNAL',
    }),
  );
  assert.equal(extContradict.valid, false);
  assert.ok(extContradict.findings.some((f) => f.code === RelationshipHistoryErrorCode.ContradictoryEvidenceRef));

  const crossTenant = validateRelationshipEvidenceRef(makeEvidenceRef({ tenantId: TENANT_B }), {
    tenantId: TENANT_A,
    partyId: PARTY_1,
    roleKind: 'supplier',
    relationshipId: SUP_REL_ID,
  });
  assert.equal(crossTenant.valid, false);
  assert.ok(crossTenant.findings.some((f) => f.code === RelationshipHistoryErrorCode.TenantMismatch));

  const crossRel = validateRelationshipEvidenceRef(
    makeEvidenceRef({ relationshipRoleKind: 'customer', relationshipId: CUST_REL_ID }),
    {
      tenantId: TENANT_A,
      partyId: PARTY_1,
      roleKind: 'supplier',
      relationshipId: SUP_REL_ID,
    },
  );
  assert.equal(crossRel.valid, false);
  assert.ok(crossRel.findings.some((f) => f.code === RelationshipHistoryErrorCode.RelationshipMismatch));

  // Contradictory verification states for same evidence target inside interaction
  const contradictList = validateRelationshipInteraction(
    makeInteraction({
      evidenceRefs: [
        makeEvidenceRef({ linkId: asRelationshipEvidenceLinkId('evl-a'), verificationState: 'UNVERIFIED_SUBMITTED' }),
        makeEvidenceRef({ linkId: asRelationshipEvidenceLinkId('evl-b'), verificationState: 'MANUALLY_REVIEWED_INTERNAL' }),
      ],
    }),
  );
  assert.equal(contradictList.valid, false);
  assert.ok(
    contradictList.findings.some((f) => f.code === RelationshipHistoryErrorCode.ContradictoryEvidenceRef),
  );
});

test('05. deterministic timeline orders ties stably, flags late-arriving & uncertain dates without rewriting chronology', () => {
  const s1 = makeSnapshot(
    1,
    'snap-1',
    null,
    { status: 'draft' },
    '2026-12-10T10:00:00Z',
    '2026-12-10T10:00:00Z',
    null,
  );
  // Same occurrence & recorded timestamp tie-breaker test (ASCII IDs)
  const iTieB = makeInteraction({
    interactionId: asRelationshipInteractionId('int-tie-b'),
    occurrenceTime: {
      precision: 'exact_iso_utc',
      occurredAtIso: '2026-12-10T10:00:00Z',
      isInferredOrFabricated: false,
    },
    recordedAtIso: '2026-12-10T10:00:00Z',
  });
  const iTieA = makeInteraction({
    interactionId: asRelationshipInteractionId('int-tie-a'),
    occurrenceTime: {
      precision: 'exact_iso_utc',
      occurredAtIso: '2026-12-10T10:00:00Z',
      isInferredOrFabricated: false,
    },
    recordedAtIso: '2026-12-10T10:00:00Z',
  });
  // Late-arriving interaction (occurred Dec 01, recorded Dec 20)
  const iLate = makeInteraction({
    interactionId: asRelationshipInteractionId('int-late-01'),
    occurrenceTime: {
      precision: 'exact_iso_utc',
      occurredAtIso: '2026-12-01T08:00:00Z',
      isInferredOrFabricated: false,
    },
    recordedAtIso: '2026-12-20T08:00:00Z',
  });
  // Uncertain date (unknown_date)
  const iUnknown = makeInteraction({
    interactionId: asRelationshipInteractionId('int-unk-01'),
    occurrenceTime: {
      precision: 'unknown_date',
      uncertaintyReason: 'Legacy paper log had no date stamp.',
      isInferredOrFabricated: false,
    },
    recordedAtIso: '2026-12-22T08:00:00Z',
  });
  // Bounded window date
  const iBounded = makeInteraction({
    interactionId: asRelationshipInteractionId('int-bnd-01'),
    occurrenceTime: {
      precision: 'bounded_window_utc',
      earliestIso: '2026-12-05T00:00:00Z',
      latestIso: '2026-12-07T00:00:00Z',
      isInferredOrFabricated: false,
    },
    recordedAtIso: '2026-12-07T02:00:00Z',
  });
  const corr = makeCorrection({
    originalRecordId: 'int-late-01',
    recordedAtIso: '2026-12-24T10:00:00Z',
  });

  const input = {
    tenantId: TENANT_A,
    partyId: PARTY_1,
    roleKind: 'supplier' as const,
    relationshipId: SUP_REL_ID,
    snapshots: [s1],
    interactions: [iUnknown, iTieB, iLate, iBounded, iTieA],
    corrections: [corr],
  };

  const r1 = buildDeterministicRelationshipTimeline(input);
  assert.equal(r1.valid, true);
  assert.equal(r1.value?.isChronologyRewritten, false);
  assert.deepEqual(
    r1.value?.entries.map((e) => e.entryId),
    ['int-late-01', 'int-bnd-01', 'snap-1', 'int-tie-a', 'int-tie-b', 'int-unk-01', 'corr-001'],
  );
  assert.deepEqual(r1.value?.lateArrivingEntryIds, ['int-late-01', 'int-bnd-01']);
  assert.deepEqual(r1.value?.uncertainDateEntryIds, ['int-bnd-01', 'int-unk-01']);

  // 10x determinism parity
  const baseline = JSON.stringify(r1);
  for (let i = 0; i < 10; i += 1) {
    assert.equal(JSON.stringify(buildDeterministicRelationshipTimeline(input)), baseline);
  }

  // Dangling correction target rejected
  const dangling = buildDeterministicRelationshipTimeline({
    ...input,
    corrections: [makeCorrection({ originalRecordId: 'nonexistent-int' })],
  });
  assert.equal(dangling.valid, false);
  assert.ok(dangling.findings.some((f) => f.code === RelationshipHistoryErrorCode.InvalidCorrectionTarget));
});

test('06. historical corrections enforce SoD, NO_AI, PARTY_HOLD binding, stale version, replay, overwrite/delete, contradiction & cycles', () => {
  const baseReq: HistoricalCorrectionRequest = {
    correction: makeCorrection(),
    existingCorrections: [],
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    supplierRelationship: makeSupplierRel(),
    customerRelationship: null,
    actualTargetVersion: 1,
    idempotencyKey: 'idem-corr-01',
    priorSubmittedIdempotencyKeys: [],
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
    referenceTimeIso: '2026-12-24T10:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  };

  const ok = validateHistoricalCorrectionRequest(baseReq);
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.preservesOriginalRecord, true);
  assert.equal(ok.value?.isSilentOverwrite, false);
  assert.equal(ok.value?.isRecordDeleted, false);
  assert.equal(ok.value?.isDurableIdempotency, false);
  assert.equal(ok.value?.isPersistedAuditRecord, false);

  // Stale expectedVersion rejected
  const stale = validateHistoricalCorrectionRequest({ ...baseReq, actualTargetVersion: 2 });
  assert.equal(stale.valid, false);
  assert.ok(stale.findings.some((f) => f.code === RelationshipHistoryErrorCode.StaleExpectedVersion));

  // Replay rejected at contract level
  const replay = validateHistoricalCorrectionRequest({
    ...baseReq,
    priorSubmittedIdempotencyKeys: ['idem-corr-01'],
  });
  assert.equal(replay.valid, false);
  assert.ok(replay.findings.some((f) => f.code === RelationshipHistoryErrorCode.ReplayedRequest));

  // AI actor denied
  const aiExec = validateHistoricalCorrectionRequest({
    ...baseReq,
    actor: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
  });
  assert.equal(aiExec.valid, false);
  assert.ok(aiExec.findings.some((f) => f.code === RelationshipHistoryErrorCode.AiAuthorityForbidden));

  // SoD violation (executor === submitter)
  const sod = validateHistoricalCorrectionRequest({
    ...baseReq,
    actor: makePrincipal({ actorId: ACTOR_SUBMIT }),
  });
  assert.equal(sod.valid, false);
  assert.ok(sod.findings.some((f) => f.code === RelationshipHistoryErrorCode.SegregationOfDutiesViolation));

  // PARTY_HOLD blocks without release & with wrong subjectId/status (WSB-V2-OBS-01 parity)
  const holdEvidence: PartyHoldRestrictionEvidence = {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Pending compliance review.',
    holdApprovalEvidence: null,
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const held = validateHistoricalCorrectionRequest({
    ...baseReq,
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: holdEvidence,
  });
  assert.equal(held.valid, false);
  assert.ok(held.findings.some((f) => f.code === RelationshipHistoryErrorCode.PartyHoldRestricted));

  const badHoldRelease = validateHistoricalCorrectionRequest({
    ...baseReq,
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: {
      ...holdEvidence,
      releaseApprovalEvidence: makeApproval({
        subjectType: 'party_hold_release',
        subjectId: PARTY_2,
        status: ApprovalLifecycleStatus.Pending,
      }),
    },
  });
  assert.equal(badHoldRelease.valid, false);
  assert.ok(
    badHoldRelease.findings.some((f) => f.code === RelationshipHistoryErrorCode.InvalidApprovalEvidence),
  );

  // Valid party_hold_release unblocks
  const released = validateHistoricalCorrectionRequest({
    ...baseReq,
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: {
      ...holdEvidence,
      releaseApprovalEvidence: makeApproval({
        subjectType: 'party_hold_release',
        subjectId: PARTY_1,
        status: ApprovalLifecycleStatus.Approved,
      }),
    },
  });
  assert.equal(released.valid, true);

  // Contradictory correction without supersedesCorrectionId rejected
  const existingApproved = makeCorrection({ correctionId: asHistoricalCorrectionId('corr-prev') });
  const contradict = validateHistoricalCorrectionRequest({
    ...baseReq,
    existingCorrections: [existingApproved],
  });
  assert.equal(contradict.valid, false);
  assert.ok(
    contradict.findings.some((f) => f.code === RelationshipHistoryErrorCode.ContradictoryCorrection),
  );

  // 2-node lineage cycle rejected
  const cA = makeCorrection({
    correctionId: asHistoricalCorrectionId('corr-a'),
    targetKind: 'historical_correction',
    originalRecordId: 'corr-b',
    supersedesCorrectionId: asHistoricalCorrectionId('corr-b'),
  });
  const cB = makeCorrection({
    correctionId: asHistoricalCorrectionId('corr-b'),
    targetKind: 'historical_correction',
    originalRecordId: 'corr-a',
    supersedesCorrectionId: asHistoricalCorrectionId('corr-a'),
  });
  const cycleRes = validateHistoricalCorrectionRequest({
    ...baseReq,
    correction: cB,
    existingCorrections: [cA],
  });
  assert.equal(cycleRes.valid, false);
  assert.ok(cycleRes.findings.some((f) => f.code === RelationshipHistoryErrorCode.CorrectionLineageCycle));

  // Silent overwrite & deletion flags rejected
  const badMut = validateHistoricalCorrectionRecord(
    makeCorrection({
      isSilentOverwrite: true as unknown as false,
      isRecordDeleted: true as unknown as false,
      preservesOriginalRecord: false as unknown as true,
    }),
  );
  assert.equal(badMut.valid, false);
  assert.ok(badMut.findings.some((f) => f.code === RelationshipHistoryErrorCode.SilentOverwriteForbidden));
  assert.ok(badMut.findings.some((f) => f.code === RelationshipHistoryErrorCode.DeletionForbidden));
});

test('07. rejects hostile inputs, prototype pollution, accessors, circular refs, PII, unknown fields, and competing authority claims', () => {
  const protoObj = Object.create(null) as Record<string, unknown>;
  Object.assign(protoObj, makeInteraction());
  Object.defineProperty(protoObj, '__proto__', { value: { polluted: true }, enumerable: true });
  const protoRes = validateRelationshipInteraction(protoObj);
  assert.equal(protoRes.valid, false);
  assert.ok(protoRes.findings.some((f) => f.code === RelationshipHistoryErrorCode.PrototypePollutionKey));

  const accessorObj: Record<string, unknown> = { ...makeInteraction() };
  Object.defineProperty(accessorObj, 'subject', {
    get: () => 'trap',
    enumerable: true,
  });
  const accRes = validateRelationshipInteraction(accessorObj);
  assert.equal(accRes.valid, false);
  assert.ok(accRes.findings.some((f) => f.code === RelationshipHistoryErrorCode.AccessorPropertyForbidden));

  const circular: Record<string, unknown> = { ...makeInteraction() };
  circular.self = circular;
  const circRes = validateRelationshipInteraction(circular);
  assert.equal(circRes.valid, false);
  assert.ok(circRes.findings.some((f) => f.code === RelationshipHistoryErrorCode.CircularReference));

  const piiObj: Record<string, unknown> = { ...makeInteraction(), cnic: '12345-1234567-1' };
  const piiRes = validateRelationshipInteraction(piiObj);
  assert.equal(piiRes.valid, false);
  assert.ok(piiRes.findings.some((f) => f.code === RelationshipHistoryErrorCode.DisallowedPiiField));

  const unknownRes = validateRelationshipInteraction({ ...makeInteraction(), extraHack: 1 });
  assert.equal(unknownRes.valid, false);
  assert.ok(unknownRes.findings.some((f) => f.code === RelationshipHistoryErrorCode.UnknownField));

  const competing = validateRelationshipInteraction(
    makeInteraction({
      nonClaims: {
        ...RELATIONSHIP_HISTORY_NON_CLAIMS,
        isCompetingEventBus: true as unknown as false,
      },
    }),
  );
  assert.equal(competing.valid, false);
  assert.ok(competing.findings.some((f) => f.code === RelationshipHistoryErrorCode.CompetingAuthorityClaimForbidden));
  assert.equal(makeCustomerRel().customerRelationshipId, CUST_REL_ID);
});

test('REM-05C (S20-PII-01): rejects mixed-case and uppercase disallowed PII keys independently', () => {
  const mixedCaseKeys: ReadonlyArray<readonly [string, string]> = [
    ['CNIC', '12345-1234567-1'],
    ['PersonalPhone', '+92-300-0000000'],
    ['HomeAddress', '123 Example St'],
  ];
  for (const [key, value] of mixedCaseKeys) {
    const topLevel: Record<string, unknown> = { ...makeInteraction(), [key]: value };
    const topRes = validateRelationshipInteraction(topLevel);
    assert.equal(topRes.valid, false);
    assert.ok(
      topRes.findings.some(
        (f) => f.code === RelationshipHistoryErrorCode.DisallowedPiiField && f.severity === 'CRITICAL',
      ),
      `Expected DisallowedPiiField (CRITICAL) for top-level key "${key}"`,
    );

    const nested: Record<string, unknown> = { ...makeInteraction(), metadata: { [key]: value } };
    const nestedRes = validateRelationshipInteraction(nested);
    assert.equal(nestedRes.valid, false);
    assert.ok(
      nestedRes.findings.some(
        (f) => f.code === RelationshipHistoryErrorCode.DisallowedPiiField && f.severity === 'CRITICAL',
      ),
      `Expected DisallowedPiiField (CRITICAL) for nested key "${key}"`,
    );
  }
});

