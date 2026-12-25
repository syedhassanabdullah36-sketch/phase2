import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { getDomainManifest } from '../src/shared/domains.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import {
  PARTY_RESOLUTION_CONTRACT_VERSION,
  PARTY_RESOLUTION_NON_CLAIMS,
  PartyResolutionErrorCode,
  PartyResolutionSeverity,
  VERIFICATION_STATE_TRANSITIONS,
  type DuplicateCandidateId,
  type DuplicateCandidateRecord,
  type PartyIdentityLineageEdge,
  type PartyIdentityLineageId,
  type PartyTaxEvidenceId,
  type PartyTaxEvidenceRecord,
  type PartyVerificationRecord,
  type PartyVerificationRecordId,
  type ResolutionExecutionRequest,
  type ResolutionProposalId,
  type ResolutionProposalRecord,
  type VerificationTransitionRequest,
} from '../src/shared/partyGovernanceResolutionContracts.ts';
import {
  validateDuplicateCandidate,
  validatePartyIdentityLineageAcyclic,
  validatePartyTaxEvidence,
  validatePartyVerificationRecord,
  validateResolutionExecution,
  validateResolutionProposal,
  validateVerificationStateTransition,
} from '../src/shared/partyGovernanceResolutionValidators.ts';
import {
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalId,
  type PartyId,
  type PartyIdentityRecord,
} from '../src/shared/partyIdentityContracts.ts';
import { createPartyGovernanceNonClaims } from '../src/shared/partyIdentityValidators.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { PartyHoldRestrictionEvidence } from '../src/shared/supplierRelationshipContracts.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const PARTY_1 = 'party-001' as PartyId;
const PARTY_2 = 'party-002' as PartyId;
const PARTY_3 = 'party-003' as PartyId;
const SUP_1 = 'sup-001' as SupplierId;
const CUST_1 = 'cust-001' as CustomerId;
const OUTLET_1 = 'outlet-001' as OutletId;
const ACTOR_PROPOSER = 'actor-proposer-1' as ActorId;
const ACTOR_REVIEWER = 'actor-reviewer-2' as ActorId;
const ACTOR_EXECUTOR = 'actor-executor-3' as ActorId;
const ACTOR_AI = 'actor-ai-bot' as ActorId;

const BASE_PROV = {
  sourceSystem: 'party_resolution_intake',
  sourceRefId: 'intake-res-01',
  createdBy: ACTOR_PROPOSER,
  createdAtIso: '2026-12-20T09:00:00Z',
  updatedBy: ACTOR_PROPOSER,
  updatedAtIso: '2026-12-24T06:00:00Z',
  isCallerSuppliedUntrusted: true,
  isPersistedAuditRecord: false as const,
};

function makeParty(
  partyId: PartyId = PARTY_1,
  overrides?: Partial<PartyIdentityRecord>,
): PartyIdentityRecord {
  return {
    partyId,
    tenantId: TENANT_A,
    partyKind: 'legal_entity',
    legalName: `Entity ${partyId}`,
    displayNameEn: `Entity ${partyId}`,
    displayNameUr: null,
    tradingNameEn: null,
    tradingNameUr: null,
    parentPartyId: null,
    lifecycleStatus: 'active',
    version: 1,
    aliases: [],
    externalIdentifiers: [],
    identityEvidence: [],
    linkedRoleRefs: [],
    completeness: 'PARTIAL',
    completenessReasonCode: 'EVIDENCE_UNVERIFIED_ONLY',
    unresolvedPolicyInputs: [],
    provenance: BASE_PROV,
    nonClaims: createPartyGovernanceNonClaims(),
    ...overrides,
  };
}

function makeHumanActor(
  actorId: ActorId,
  permissions = Object.values(PARTY_PROVISIONAL_PERMISSIONS),
  tenantId: TenantId = TENANT_A,
): AuthPrincipal {
  return { actorId, actorKind: ActorKind.HumanUser, tenantId, roleIds: ['reviewer'], permissions };
}

function makeTenantContext(
  tenantId: TenantId = TENANT_A,
  source: TenantContext['source'] = 'auth_token',
): TenantContext {
  return { tenantId, isolationMode: 'strict_row_scoped', source };
}

function makeApproval(
  subjectType: PartyApprovalEvidenceRecord['subjectType'],
  subjectId: string,
  overrides?: Partial<PartyApprovalEvidenceRecord>,
): PartyApprovalEvidenceRecord {
  return {
    approvalId: `appr-${subjectType}-1` as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType,
    subjectId,
    subjectVersion: 1,
    status: 'approved' as PartyApprovalEvidenceRecord['status'],
    approverActorId: ACTOR_REVIEWER,
    submitterActorId: ACTOR_PROPOSER,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Independent human approval recorded.',
    decidedAtIso: '2026-12-24T06:30:00Z',
    expiresAtIso: '2027-01-24T06:30:00Z',
    payloadHash: 'sha256_res_0123456789',
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makeTaxEvidence(overrides?: Partial<PartyTaxEvidenceRecord>): PartyTaxEvidenceRecord {
  return {
    taxEvidenceId: 'tax-ev-1' as PartyTaxEvidenceId,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    identifierType: 'NTN',
    rawIdentifier: '1234567-8',
    jurisdictionCode: 'PK',
    verificationState: 'UNVERIFIED_EVIDENCE',
    supersedesTaxEvidenceId: null,
    isTaxOrLegalVerificationPerformed: false,
    isExternalAuthorityVerified: false,
    isCanonicalIdentity: false,
    policyInput: {
      decisionId: 'P5-OD-07',
      resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED' as PartyTaxEvidenceRecord['policyInput']['resolutionState'],
      value: null,
      signOffEvidenceRef: null,
      isRatifiedByOwner: false,
    },
    provenance: BASE_PROV,
    nonClaims: PARTY_RESOLUTION_NON_CLAIMS,
    ...overrides,
  };
}

function makeVerificationRecord(
  overrides?: Partial<PartyVerificationRecord>,
): PartyVerificationRecord {
  return {
    verificationRecordId: 'ver-rec-1' as PartyVerificationRecordId,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    roleScope: 'party',
    targetEntityId: PARTY_1,
    verificationKind: 'identity_document_review',
    verificationState: 'PENDING_MANUAL_REVIEW',
    evidenceRefs: ['doc-ref-1'],
    conflictNote: null,
    isExternalAuthorityVerified: false,
    isAutoPromoted: false,
    version: 1,
    completeness: 'PARTIAL',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    provenance: BASE_PROV,
    nonClaims: PARTY_RESOLUTION_NON_CLAIMS,
    ...overrides,
  };
}

function makeDuplicateCandidate(
  overrides?: Partial<DuplicateCandidateRecord>,
): DuplicateCandidateRecord {
  return {
    candidateId: 'dup-cand-1' as DuplicateCandidateId,
    tenantId: TENANT_A,
    sourceRef: {
      scopeKind: 'party',
      partyId: PARTY_1,
      supplierId: SUP_1,
      customerId: null,
      outletId: null,
      canonicalKey: 'party:party-001',
    },
    candidateRef: {
      scopeKind: 'party',
      partyId: PARTY_2,
      supplierId: null,
      customerId: CUST_1,
      outletId: OUTLET_1,
      canonicalKey: 'party:party-002',
    },
    signals: [
      {
        signalType: 'name_fuzzy_similarity',
        evidenceRef: 'ev-match-1',
        note: 'Similar trading name reported for human review.',
        isSufficientIdentityProof: false,
      },
    ],
    confidenceBand: 'MEDIUM',
    completeness: 'PARTIAL',
    caseStatus: 'open',
    reviewerActorId: null,
    reviewerDecisionNote: null,
    aiAdvisoryOnly: false,
    detectedByActorKind: ActorKind.HumanUser,
    isIdentityMerged: false,
    autoMergePerformed: false,
    version: 1,
    provenance: BASE_PROV,
    nonClaims: PARTY_RESOLUTION_NON_CLAIMS,
    ...overrides,
  };
}

function makeProposal(overrides?: Partial<ResolutionProposalRecord>): ResolutionProposalRecord {
  return {
    proposalId: 'prop-merge-1' as ResolutionProposalId,
    tenantId: TENANT_A,
    duplicateCandidateId: 'dup-cand-1' as DuplicateCandidateId,
    outcomeType: 'merge_superseded',
    status: 'approved_for_execution',
    sourcePartyIds: [PARTY_2],
    targetPartyIds: [PARTY_1],
    expectedSourceVersions: [
      { partyId: PARTY_1, expectedVersion: 1 },
      { partyId: PARTY_2, expectedVersion: 1 },
    ],
    dispositions: [
      { entityScope: 'party', entityId: PARTY_1, action: 'keep_primary', note: 'Retain primary Party.' },
      { entityScope: 'party', entityId: PARTY_2, action: 'supersede', note: 'Supersede duplicate Party.' },
    ],
    dualSupplierIdConflict: false,
    proposerActorId: ACTOR_PROPOSER,
    reviewerActorId: ACTOR_REVIEWER,
    executorActorId: null,
    approvalEvidence: makeApproval('party_merge', 'prop-merge-1'),
    reasonDetail: 'Confirmed duplicate legal entity via independent human review.',
    expiresAtIso: '2027-01-10T00:00:00Z',
    isDestructiveDelete: false,
    autoMergePerformed: false,
    isOwnershipTransferExecuted: false,
    isSilentOverwritePerformed: false,
    version: 2,
    provenance: BASE_PROV,
    nonClaims: PARTY_RESOLUTION_NON_CLAIMS,
    ...overrides,
  };
}

function makeExecutionReq(
  overrides?: Partial<ResolutionExecutionRequest>,
): ResolutionExecutionRequest {
  return {
    proposal: makeProposal(),
    involvedParties: [makeParty(PARTY_1), makeParty(PARTY_2)],
    partyHoldEvidences: [],
    existingLineageEdges: [],
    expectedProposalVersion: 2,
    nextProposalVersion: 3,
    idempotencyKey: 'idem-res-exec-001',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Recording approved acyclic merge lineage.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.MERGE_APPROVE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makeHumanActor(ACTOR_EXECUTOR),
    tenantContext: makeTenantContext(),
    ...overrides,
  };
}

test('01. validates unverified tax evidence and rejects missing jurisdiction or external verification claims', () => {
  const valid = validatePartyTaxEvidence(makeTaxEvidence(), { expectedTenantId: TENANT_A });
  assert.equal(valid.valid, true);
  assert.equal(valid.contractVersion, PARTY_RESOLUTION_CONTRACT_VERSION);
  assert.equal(valid.nonClaims.rolePermissionMatrixVerified, false);
  assert.equal(valid.nonClaims.isExternalTaxOrLegalVerificationPerformed, false);
  assert.equal(getDomainManifest(DomainId.CoreDistribution).aiGovernance.level, AiAuthorityLevel.None);

  const missingJurisdiction = validatePartyTaxEvidence(makeTaxEvidence({ jurisdictionCode: null }));
  assert.equal(missingJurisdiction.valid, false);
  assert.ok(missingJurisdiction.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidTaxEvidence));

  const forgedExternal = validatePartyTaxEvidence(
    makeTaxEvidence({
      verificationState: 'VERIFIED_EXTERNALLY' as unknown as PartyTaxEvidenceRecord['verificationState'],
      isTaxOrLegalVerificationPerformed: true as unknown as false,
    }),
  );
  assert.equal(forgedExternal.valid, false);
  assert.ok(
    forgedExternal.findings.some(
      (f) => f.code === PartyResolutionErrorCode.ExternalVerificationClaimForbidden,
    ),
  );
});

test('02-04. blocks automatic promotion and enforces SoD, approvals, versions, replays, and NO_AI on verification transitions', () => {
  assert.equal(VERIFICATION_STATE_TRANSITIONS.length, 14);

  // Legal manual review approval with SoD & party_verification approval
  const okReq: VerificationTransitionRequest = {
    currentRecord: makeVerificationRecord(),
    partyRecord: makeParty(),
    targetState: 'MANUALLY_REVIEWED_INTERNAL',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-ver-001',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Manual internal document check completed.',
    submitterActorId: ACTOR_PROPOSER,
    approvalEvidence: makeApproval('party_verification', 'ver-rec-1'),
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.VERIFICATION_APPROVE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makeHumanActor(ACTOR_REVIEWER),
    tenantContext: makeTenantContext(),
  };
  const okRes = validateVerificationStateTransition(okReq);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.value?.isAutoPromoted, false);
  assert.equal(okRes.value?.isExternalAuthorityVerified, false);
  assert.equal(okRes.value?.isDurableIdempotency, false);
  assert.equal(okRes.value?.isPersistedAuditRecord, false);

  // Auto-promotion jump UNVERIFIED_SUBMITTED -> MANUALLY_REVIEWED_INTERNAL forbidden
  const autoJump = validateVerificationStateTransition({
    ...okReq,
    currentRecord: makeVerificationRecord({ verificationState: 'UNVERIFIED_SUBMITTED' }),
  });
  assert.equal(autoJump.valid, false);
  assert.ok(autoJump.findings.some((f) => f.code === PartyResolutionErrorCode.AutoPromotionForbidden));

  // Missing -> MANUALLY_REVIEWED_INTERNAL forbidden
  const missingJump = validateVerificationStateTransition({
    ...okReq,
    currentRecord: makeVerificationRecord({ verificationState: 'MISSING' }),
  });
  assert.equal(missingJump.valid, false);
  assert.ok(missingJump.findings.some((f) => f.code === PartyResolutionErrorCode.AutoPromotionForbidden));

  // SoD violation, stale version, replay, missing reason, AI denial
  const sodFail = validateVerificationStateTransition({ ...okReq, submitterActorId: ACTOR_REVIEWER });
  assert.equal(sodFail.valid, false);
  assert.ok(sodFail.findings.some((f) => f.code === PartyResolutionErrorCode.SegregationOfDutiesViolation));

  const stale = validateVerificationStateTransition({ ...okReq, expectedVersion: 5 });
  assert.equal(stale.valid, false);
  assert.ok(stale.findings.some((f) => f.code === PartyResolutionErrorCode.StaleVersion));

  const replay = validateVerificationStateTransition({
    ...okReq,
    priorSubmittedIdempotencyKeys: ['idem-ver-001'],
  });
  assert.equal(replay.valid, false);
  assert.ok(replay.findings.some((f) => f.code === PartyResolutionErrorCode.ReplayedOperation));

  const missingReason = validateVerificationStateTransition({ ...okReq, reasonDetail: '   ' });
  assert.equal(missingReason.valid, false);
  assert.ok(missingReason.findings.some((f) => f.code === PartyResolutionErrorCode.MissingRequiredEvidence));

  const aiDenied = validateVerificationStateTransition({
    ...okReq,
    actor: {
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      tenantId: TENANT_A,
      roleIds: [],
      permissions: Object.values(PARTY_PROVISIONAL_PERMISSIONS),
    },
  });
  assert.equal(aiDenied.valid, false);
  assert.ok(aiDenied.findings.some((f) => f.code === PartyResolutionErrorCode.AiAuthorityForbidden));
});

test('05. flags CONFLICTED/EXPIRED evidence and rejects CONFLICTED without conflictNote', () => {
  const noNote = validatePartyVerificationRecord(
    makeVerificationRecord({ verificationState: 'CONFLICTED', conflictNote: null }),
  );
  assert.equal(noNote.valid, false);
  assert.ok(noNote.findings.some((f) => f.code === PartyResolutionErrorCode.MissingRequiredEvidence));

  const withNote = validatePartyVerificationRecord(
    makeVerificationRecord({
      verificationState: 'CONFLICTED',
      conflictNote: 'Two conflicting certificates attached.',
    }),
  );
  assert.equal(withNote.valid, true);
  assert.ok(withNote.findings.some((f) => f.code === PartyResolutionErrorCode.EvidenceConflicted));

  const expired = validatePartyVerificationRecord(
    makeVerificationRecord({ verificationState: 'EXPIRED' }),
  );
  assert.equal(expired.valid, true);
  assert.ok(expired.findings.some((f) => f.code === PartyResolutionErrorCode.EvidenceExpired));
});

test('06-07. governs duplicate candidates, canonical pair ordering, non-proof signals, false positives, and AI advisory-only limit', () => {
  const valid = validateDuplicateCandidate(makeDuplicateCandidate(), { expectedTenantId: TENANT_A });
  assert.equal(valid.valid, true);

  // Reversed pair order rejected
  const reversed = makeDuplicateCandidate();
  const revRes = validateDuplicateCandidate({
    ...reversed,
    sourceRef: reversed.candidateRef,
    candidateRef: reversed.sourceRef,
  });
  assert.equal(revRes.valid, false);
  assert.ok(revRes.findings.some((f) => f.code === PartyResolutionErrorCode.CanonicalPairOrderViolation));

  // Fuzzy match claiming sufficient identity proof rejected
  const fuzzyProof = validateDuplicateCandidate(
    makeDuplicateCandidate({
      signals: [
        {
          signalType: 'name_fuzzy_similarity',
          evidenceRef: null,
          note: 'Claiming identity proof from fuzzy name.',
          isSufficientIdentityProof: true as unknown as false,
        },
      ],
    }),
  );
  assert.equal(fuzzyProof.valid, false);
  assert.ok(fuzzyProof.findings.some((f) => f.code === PartyResolutionErrorCode.InsufficientIdentityProofClaim));

  // AI advisory allowed ONLY when open + aiAdvisoryOnly: true
  const aiOpen = validateDuplicateCandidate(
    makeDuplicateCandidate({
      detectedByActorKind: ActorKind.AiAgent,
      aiAdvisoryOnly: true,
      caseStatus: 'open',
    }),
  );
  assert.equal(aiOpen.valid, true);

  const aiConfirm = validateDuplicateCandidate(
    makeDuplicateCandidate({
      detectedByActorKind: ActorKind.AiAgent,
      aiAdvisoryOnly: true,
      caseStatus: 'confirmed_duplicate_pending_resolution',
      reviewerActorId: ACTOR_REVIEWER,
      reviewerDecisionNote: 'Should be rejected for AI detector.',
    }),
  );
  assert.equal(aiConfirm.valid, false);
  assert.ok(aiConfirm.findings.some((f) => f.code === PartyResolutionErrorCode.AiAuthorityForbidden));

  // False-positive dismissal requires human reviewer + note
  const fpNoReviewer = validateDuplicateCandidate(
    makeDuplicateCandidate({ caseStatus: 'dismissed_false_positive' }),
  );
  assert.equal(fpNoReviewer.valid, false);
  assert.ok(fpNoReviewer.findings.some((f) => f.code === PartyResolutionErrorCode.MissingRequiredEvidence));

  const fpValid = validateDuplicateCandidate(
    makeDuplicateCandidate({
      caseStatus: 'dismissed_false_positive',
      reviewerActorId: ACTOR_REVIEWER,
      reviewerDecisionNote: 'Confirmed distinct legal entities sharing broker phone.',
    }),
  );
  assert.equal(fpValid.valid, true);
});

test('08-10. enforces authorized merge execution, SoD, version drift, expiry, dual-SupplierId, forbidden outcomes, and PARTY_HOLD', () => {
  const okExec = validateResolutionExecution(makeExecutionReq());
  assert.equal(okExec.valid, true);
  assert.equal(okExec.value?.nextStatus, 'lineage_recorded');
  assert.equal(okExec.value?.isDestructiveDelete, false);
  assert.equal(okExec.value?.autoMergePerformed, false);
  assert.equal(okExec.value?.isSilentOverwritePerformed, false);
  assert.equal(okExec.value?.isDurableIdempotency, false);
  assert.equal(okExec.value?.isPersistedAuditRecord, false);

  // Version drift rejected
  const drift = validateResolutionExecution(
    makeExecutionReq({ involvedParties: [makeParty(PARTY_1, { version: 3 }), makeParty(PARTY_2)] }),
  );
  assert.equal(drift.valid, false);
  assert.ok(drift.findings.some((f) => f.code === PartyResolutionErrorCode.StaleVersion));

  // Executor SoD (proposer executing own merge)
  const sodFail = validateResolutionExecution(
    makeExecutionReq({ actor: makeHumanActor(ACTOR_PROPOSER) }),
  );
  assert.equal(sodFail.valid, false);
  assert.ok(sodFail.findings.some((f) => f.code === PartyResolutionErrorCode.SegregationOfDutiesViolation));

  // Expired proposal rejected
  const expired = validateResolutionExecution(
    makeExecutionReq({ effectiveAtIso: '2027-02-01T00:00:00Z' }),
  );
  assert.equal(expired.valid, false);
  assert.ok(expired.findings.some((f) => f.code === PartyResolutionErrorCode.EvidenceExpired));

  // PARTY_HOLD blocks execution
  const hold: PartyHoldRestrictionEvidence = {
    partyId: PARTY_2,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Pending compliance check.',
    holdApprovalEvidence: null,
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const holdRes = validateResolutionExecution(
    makeExecutionReq({
      involvedParties: [makeParty(PARTY_1), makeParty(PARTY_2, { lifecycleStatus: 'restricted_hold' })],
      partyHoldEvidences: [hold],
    }),
  );
  assert.equal(holdRes.valid, false);
  assert.ok(holdRes.findings.some((f) => f.code === PartyResolutionErrorCode.PartyHoldRestricted));

  // Dual active SupplierId conflict (`P5-OD-09`), destructive delete, ownership transfer, archival disposition
  const dualSup = validateResolutionProposal(makeProposal({ dualSupplierIdConflict: true }));
  assert.equal(dualSup.valid, false);
  assert.ok(dualSup.findings.some((f) => f.code === PartyResolutionErrorCode.DualSupplierConflictUnresolved));

  const delForbid = validateResolutionProposal(
    makeProposal({ outcomeType: 'destructive_delete_forbidden' }),
  );
  assert.equal(delForbid.valid, false);
  assert.ok(delForbid.findings.some((f) => f.code === PartyResolutionErrorCode.DestructiveDeleteForbidden));

  const xferBlock = validateResolutionProposal(
    makeProposal({ outcomeType: 'ownership_transfer_blocked' }),
  );
  assert.equal(xferBlock.valid, false);
  assert.ok(xferBlock.findings.some((f) => f.code === PartyResolutionErrorCode.OwnershipTransferUnresolved));

  const archBlock = validateResolutionProposal(
    makeProposal({ outcomeType: 'archival_disposition_blocked' }),
  );
  assert.equal(archBlock.valid, false);
  assert.ok(archBlock.findings.some((f) => f.code === PartyResolutionErrorCode.ArchivalDispositionUnresolved));

  // header_unverified & cross-tenant denied
  const badCtx = validateResolutionExecution(
    makeExecutionReq({ tenantContext: makeTenantContext(TENANT_A, 'header_unverified') }),
  );
  assert.equal(badCtx.valid, false);
  assert.ok(badCtx.findings.some((f) => f.code === PartyResolutionErrorCode.TenantContextUnverified));

  const crossTenant = validateResolutionExecution(
    makeExecutionReq({ involvedParties: [makeParty(PARTY_1), makeParty(PARTY_2, { tenantId: TENANT_B })] }),
  );
  assert.equal(crossTenant.valid, false);
  assert.ok(crossTenant.findings.some((f) => f.code === PartyResolutionErrorCode.TenantMismatch));
});

test('11. rejects lineage self-loops, multi-node cycles, and cross-tenant edges while allowing acyclic DAGs', () => {
  const edge = (src: PartyId, tgt: PartyId, id: string, tenantId: TenantId = TENANT_A): PartyIdentityLineageEdge => ({
    lineageId: id as PartyIdentityLineageId,
    tenantId,
    proposalId: 'prop-merge-1' as ResolutionProposalId,
    sourcePartyId: src,
    targetPartyId: tgt,
    relationKind: 'merged_into',
    recordedAtIso: '2026-12-24T07:00:00Z',
    isDestructiveDelete: false,
    isPersistedAuditRecord: false,
  });

  const acyclic = validatePartyIdentityLineageAcyclic(TENANT_A, [
    edge(PARTY_3, PARTY_2, 'l-1'),
    edge(PARTY_2, PARTY_1, 'l-2'),
  ]);
  assert.equal(acyclic.valid, true);
  assert.equal(acyclic.isAcyclic, true);

  const cycle3 = validatePartyIdentityLineageAcyclic(TENANT_A, [
    edge(PARTY_1, PARTY_2, 'l-1'),
    edge(PARTY_2, PARTY_3, 'l-2'),
    edge(PARTY_3, PARTY_1, 'l-3'),
  ]);
  assert.equal(cycle3.valid, false);
  assert.equal(cycle3.isAcyclic, false);
  assert.ok(cycle3.findings.some((f) => f.code === PartyResolutionErrorCode.LineageCycleDetected));

  const selfLoop = validatePartyIdentityLineageAcyclic(TENANT_A, [edge(PARTY_1, PARTY_1, 'l-self')]);
  assert.equal(selfLoop.valid, false);
  assert.equal(selfLoop.isAcyclic, false);

  const crossTenantEdge = validatePartyIdentityLineageAcyclic(TENANT_A, [
    edge(PARTY_2, PARTY_1, 'l-ct', TENANT_B),
  ]);
  assert.equal(crossTenantEdge.valid, false);
  assert.ok(crossTenantEdge.findings.some((f) => f.code === PartyResolutionErrorCode.TenantMismatch));
});

test('12. rejects malformed, oversized, PII, unknown, accessor, circular, and prototype-polluted payloads', () => {
  const polluted = JSON.parse(
    JSON.stringify(makeDuplicateCandidate()).replace('{', '{"__proto__":{"x":1},'),
  );
  const protoRes = validateDuplicateCandidate(polluted);
  assert.equal(protoRes.valid, false);
  assert.ok(protoRes.findings.some((f) => f.code === PartyResolutionErrorCode.PrototypePollutionKey));

  const piiRes = validatePartyVerificationRecord({
    ...makeVerificationRecord(),
    cnic: '35202-0000000-0',
  });
  assert.equal(piiRes.valid, false);
  assert.ok(piiRes.findings.some((f) => f.code === PartyResolutionErrorCode.DisallowedPiiField));

  const unknownRes = validatePartyTaxEvidence({
    ...makeTaxEvidence(),
    fbrApiResponseCode: '200',
  });
  assert.equal(unknownRes.valid, false);
  assert.ok(unknownRes.findings.some((f) => f.code === PartyResolutionErrorCode.UnknownField));

  const accessorObj: Record<string, unknown> = { ...makeVerificationRecord() };
  Object.defineProperty(accessorObj, 'verificationKind', {
    get() {
      throw new Error('getter invoked');
    },
    enumerable: true,
  });
  const accRes = validatePartyVerificationRecord(accessorObj);
  assert.equal(accRes.valid, false);
  assert.ok(accRes.findings.some((f) => f.code === PartyResolutionErrorCode.AccessorPropertyForbidden));

  const oversized = validateDuplicateCandidate({
    ...makeDuplicateCandidate(),
    signals: Array.from({ length: 35 }, () => ({
      signalType: 'name_fuzzy_similarity',
      evidenceRef: null,
      note: 'Signal',
      isSufficientIdentityProof: false,
    })),
  });
  assert.equal(oversized.valid, false);
  assert.ok(oversized.findings.some((f) => f.code === PartyResolutionErrorCode.CollectionLimitExceeded));

  const circular: Record<string, unknown> = { ...makeProposal() };
  circular.self = circular;
  const circRes = validateResolutionProposal(circular);
  assert.equal(circRes.valid, false);
  assert.ok(
    circRes.findings.some(
      (f) =>
        f.code === PartyResolutionErrorCode.CircularReference &&
        f.severity === PartyResolutionSeverity.Critical,
    ),
  );
});

test('13. WSB-F02: enforces reviewer != executor SoD, approvalEvidence bindings, and expectedSourceVersions completeness/uniqueness', () => {
  // reviewer === executor rejected
  const reviewerExec = validateResolutionExecution(
    makeExecutionReq({ actor: makeHumanActor(ACTOR_REVIEWER) }),
  );
  assert.equal(reviewerExec.valid, false);
  assert.ok(
    reviewerExec.findings.some((f) => f.code === PartyResolutionErrorCode.SegregationOfDutiesViolation),
  );

  // Approval bound to wrong proposalId rejected
  const wrongProposalApp = validateResolutionProposal(
    makeProposal({
      approvalEvidence: makeApproval('party_merge', 'prop-other-999'),
    }),
  );
  assert.equal(wrongProposalApp.valid, false);
  assert.ok(
    wrongProposalApp.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidApprovalEvidence),
  );

  // Approval approverActorId mismatch with reviewerActorId rejected
  const wrongApproverApp = validateResolutionProposal(
    makeProposal({
      approvalEvidence: makeApproval('party_merge', 'prop-merge-1', {
        approverActorId: ACTOR_EXECUTOR,
      }),
    }),
  );
  assert.equal(wrongApproverApp.valid, false);
  assert.ok(
    wrongApproverApp.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidApprovalEvidence),
  );

  // Approval submitterActorId mismatch with proposerActorId rejected
  const wrongSubmitterApp = validateResolutionProposal(
    makeProposal({
      approvalEvidence: makeApproval('party_merge', 'prop-merge-1', {
        submitterActorId: ACTOR_EXECUTOR,
      }),
    }),
  );
  assert.equal(wrongSubmitterApp.valid, false);
  assert.ok(
    wrongSubmitterApp.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidApprovalEvidence),
  );

  // Missing expectedSourceVersions entry for target Party rejected
  const missingVersion = validateResolutionProposal(
    makeProposal({
      expectedSourceVersions: [{ partyId: PARTY_2, expectedVersion: 1 }],
    }),
  );
  assert.equal(missingVersion.valid, false);
  assert.ok(
    missingVersion.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidVersion),
  );

  // Duplicate expectedSourceVersions entry rejected
  const dupVersion = validateResolutionProposal(
    makeProposal({
      expectedSourceVersions: [
        { partyId: PARTY_1, expectedVersion: 1 },
        { partyId: PARTY_1, expectedVersion: 1 },
        { partyId: PARTY_2, expectedVersion: 1 },
      ],
    }),
  );
  assert.equal(dupVersion.valid, false);
  assert.ok(dupVersion.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidVersion));

  // Invalid partyId inside expectedSourceVersions rejected
  const badVerPartyId = validateResolutionProposal(
    makeProposal({
      expectedSourceVersions: [
        { partyId: 'bad id!' as PartyId, expectedVersion: 1 },
        { partyId: PARTY_1, expectedVersion: 1 },
        { partyId: PARTY_2, expectedVersion: 1 },
      ],
    }),
  );
  assert.equal(badVerPartyId.valid, false);
  assert.ok(
    badVerPartyId.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidIdentifier),
  );

  // Duplicate involvedParties snapshot rejected on execution
  const dupInvolved = validateResolutionExecution(
    makeExecutionReq({
      involvedParties: [makeParty(PARTY_1), makeParty(PARTY_1), makeParty(PARTY_2)],
    }),
  );
  assert.equal(dupInvolved.valid, false);
  assert.ok(dupInvolved.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidVersion));
});

test('14. WSB-F03: binds verification approvalEvidence subjectId, approverActorId, and submitterActorId', () => {
  const baseReq: VerificationTransitionRequest = {
    currentRecord: makeVerificationRecord(),
    partyRecord: makeParty(),
    targetState: 'MANUALLY_REVIEWED_INTERNAL',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-ver-wsbf03-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Manual review check with forged binding.',
    submitterActorId: ACTOR_PROPOSER,
    approvalEvidence: makeApproval('party_verification', 'ver-rec-1'),
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.VERIFICATION_APPROVE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makeHumanActor(ACTOR_REVIEWER),
    tenantContext: makeTenantContext(),
  };

  const wrongSubject = validateVerificationStateTransition({
    ...baseReq,
    approvalEvidence: makeApproval('party_verification', 'ver-rec-OTHER'),
  });
  assert.equal(wrongSubject.valid, false);
  assert.ok(
    wrongSubject.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidApprovalEvidence),
  );

  const wrongApprover = validateVerificationStateTransition({
    ...baseReq,
    approvalEvidence: makeApproval('party_verification', 'ver-rec-1', {
      approverActorId: ACTOR_EXECUTOR,
    }),
  });
  assert.equal(wrongApprover.valid, false);
  assert.ok(
    wrongApprover.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidApprovalEvidence),
  );

  const wrongSubmitter = validateVerificationStateTransition({
    ...baseReq,
    approvalEvidence: makeApproval('party_verification', 'ver-rec-1', {
      submitterActorId: ACTOR_EXECUTOR,
    }),
  });
  assert.equal(wrongSubmitter.valid, false);
  assert.ok(
    wrongSubmitter.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidApprovalEvidence),
  );
});

test('15. WSB-F04: rejects empty, duplicate, and overlapping sourcePartyIds/targetPartyIds on merge/split proposals and execution', () => {
  const emptySource = validateResolutionProposal(makeProposal({ sourcePartyIds: [] }));
  assert.equal(emptySource.valid, false);
  assert.ok(
    emptySource.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidResolutionProposal),
  );

  const emptyTargetExec = validateResolutionExecution(
    makeExecutionReq({
      proposal: makeProposal({ outcomeType: 'split_superseded', targetPartyIds: [], approvalEvidence: makeApproval('party_split', 'prop-merge-1') }),
      requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.SPLIT_APPROVE,
    }),
  );
  assert.equal(emptyTargetExec.valid, false);
  assert.ok(
    emptyTargetExec.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidResolutionProposal),
  );

  const dupSource = validateResolutionProposal(
    makeProposal({ sourcePartyIds: [PARTY_2, PARTY_2] }),
  );
  assert.equal(dupSource.valid, false);
  assert.ok(
    dupSource.findings.some((f) => f.code === PartyResolutionErrorCode.InvalidResolutionProposal),
  );

  const overlapping = validateResolutionProposal(
    makeProposal({ sourcePartyIds: [PARTY_1, PARTY_2], targetPartyIds: [PARTY_1] }),
  );
  assert.equal(overlapping.valid, false);
  assert.ok(
    overlapping.findings.some((f) => f.code === PartyResolutionErrorCode.LineageCycleDetected),
  );
});

