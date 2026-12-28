import assert from 'node:assert/strict';
import test from 'node:test';
import type { CategoryId, ProductId, SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  PARTY_RESOLUTION_NON_CLAIMS,
  type DuplicateCandidateId,
  type DuplicateCandidateRecord,
  type PartyIdentityLineageEdge,
  type PartyIdentityLineageId,
  type PartyVerificationRecord,
  type PartyVerificationRecordId,
  type ResolutionProposalId,
} from '../src/shared/partyGovernanceResolutionContracts.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalId,
  type PartyId,
  type PartyIdentityEvidenceId,
  type PartyIdentityRecord,
  type PartyProvenanceRecord,
} from '../src/shared/partyIdentityContracts.ts';
import {
  RELATIONSHIP_HISTORY_NON_CLAIMS,
  asRelationshipVersionSnapshotId,
  type RelationshipVersionSnapshotRecord,
} from '../src/shared/partyRelationshipHistoryContracts.ts';
import { computeCanonicalPayloadSha256Hex } from '../src/shared/partyRelationshipHistoryValidators.ts';
import {
  SUPPLIER_PERFORMANCE_BRIDGE_VERSION,
  SupplierPerformanceBridgeErrorCode,
  buildSupplierPerformanceEvidenceBridge,
  resolveSupplierPartyLineage,
  type SupplierPerformanceBridgeRequest,
} from '../src/shared/partySupplierPerformanceBridge.ts';
import {
  ApprovalLifecycleStatus,
  PROCUREMENT_PERMISSIONS,
} from '../src/shared/procurementContracts.ts';
import {
  PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
  PROCUREMENT_INTELLIGENCE_NON_CLAIMS,
  asProcurementDecisionSummaryId,
  asProcurementReportId,
  type ProcurementIntelligenceReport,
  type SupplierEvidenceSummary,
} from '../src/shared/procurementIntelligenceContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import {
  SupplierClassification,
  SupplierLifecycleStatus,
  SupplierVerificationStatus,
} from '../src/shared/supplierIdentityContracts.ts';
import {
  SUPPLIER_RELATIONSHIP_NON_CLAIMS,
  type PartyHoldRestrictionEvidence,
  type SupplierRelationshipId,
  type SupplierRelationshipRecord,
} from '../src/shared/supplierRelationshipContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha-1' as TenantId;
const TENANT_B = 'tenant-beta-2' as TenantId;
const PARTY_1 = 'party-001' as PartyId;
const PARTY_2 = 'party-002' as PartyId;
const PARTY_3 = 'party-003' as PartyId;
const SUP_A = 'sup-p43-a' as SupplierId;
const SUP_B = 'sup-p43-b' as SupplierId;
const SUP_UNMATCHED = 'sup-p43-orphan' as SupplierId;
const SREL_A = 'srel-a' as SupplierRelationshipId;
const SREL_B = 'srel-b' as SupplierRelationshipId;
const ACTOR_READ = 'actor-read-1' as ActorId;
const ACTOR_APPROVE = 'actor-approve-2' as ActorId;
const ACTOR_AI = 'actor-ai-9' as ActorId;
const WH_1 = 'wh-01' as WarehouseId;
const EV_1 = 'ev-01' as PartyIdentityEvidenceId;
const INVOICE_READ_PERM = PROCUREMENT_PERMISSIONS.INVOICE_READ;

function makeProv(): PartyProvenanceRecord {
  return {
    sourceSystem: 'distrova_p5_14_test',
    sourceRefId: 'src-14',
    createdBy: ACTOR_READ,
    createdAtIso: '2026-12-24T08:00:00Z',
    updatedBy: ACTOR_READ,
    updatedAtIso: '2026-12-24T08:00:00Z',
    isCallerSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  };
}

function makeParty(partyId: PartyId, overrides?: Partial<PartyIdentityRecord>): PartyIdentityRecord {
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
    version: 2,
    aliases: [],
    externalIdentifiers: [],
    identityEvidence: [],
    linkedRoleRefs: [],
    completeness: 'COMPLETE',
    completenessReasonCode: null,
    unresolvedPolicyInputs: [],
    provenance: makeProv(),
    nonClaims: PARTY_GOVERNANCE_NON_CLAIMS,
    ...overrides,
  };
}

function makeRel(
  supplierRelationshipId: SupplierRelationshipId,
  partyId: PartyId,
  supplierId: SupplierId,
  overrides?: Partial<SupplierRelationshipRecord>,
): SupplierRelationshipRecord {
  return {
    supplierRelationshipId,
    tenantId: TENANT_A,
    partyId,
    supplierId,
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
    verificationEvidenceRefs: [EV_1],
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
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    completeness: 'PARTIAL',
    version: 1,
    provenance: makeProv(),
    unresolvedPolicyInputs: [],
    nonClaims: SUPPLIER_RELATIONSHIP_NON_CLAIMS,
    ...overrides,
  };
}

function makeSummary(
  supplierId: SupplierId,
  overrides?: Partial<SupplierEvidenceSummary>,
): SupplierEvidenceSummary {
  return {
    supplierId,
    declaredEvidence: {
      lineCount: 4,
      dispatchedLineCount: 4,
      totalDispatchedQty: '400',
      comparableOfferRefCount: 2,
    },
    observedEvidence: {
      receivedLineCount: 4,
      totalReceivedQty: '380',
      onTimeReceiptCount: 3,
      lateReceiptCount: 1,
      partialDeliveryCount: 0, // explicit zero
      leadTimeSampleCount: 4,
      leadTimeMinHours: '24',
      leadTimeMaxHours: '72',
    },
    acceptedEvidence: {
      acceptedLineCount: 3,
      totalAcceptedQty: '370',
      totalRejectedQty: '0', // explicit zero
      totalDamagedQty: null, // missing/unavailable — never coerced
      inspectionEvidenceCompleteness: 'PARTIAL',
      pendingInspectionAcceptanceQty: null,
      pendingEvidenceCompleteness: 'MISSING',
    },
    financiallyMatchedEvidence: {
      evaluatedInvoiceCount: 3,
      matchedCount: 2,
      discrepancyCount: 1,
      duplicateSuspectedCount: 0,
      priceVisibility: 'VISIBLE_AUTHORIZED_PROVISIONAL',
      comparableMatchedAmountPaisa: '1250000',
      comparablePriceVariancePaisa: '5000',
    },
    claimsSummary: {
      claimsHistoryAvailable: false,
      openOrDisputedClaimCount: null,
      resolvedClaimCount: null,
    },
    isAutomaticRanking: false,
    isAutomaticSupplierSelection: false,
    rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    ...overrides,
  };
}

function makeP413Report(
  summaries: readonly SupplierEvidenceSummary[],
  overrides?: Partial<ProcurementIntelligenceReport>,
): ProcurementIntelligenceReport {
  return {
    reportId: asProcurementReportId('p413-rpt-01'),
    contractVersion: PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
    tenantId: TENANT_A,
    locale: 'en',
    dir: 'ltr',
    period: {
      periodStartIso: '2026-12-01T00:00:00Z',
      periodEndIso: '2026-12-24T00:00:00Z',
      referenceTimeIso: '2026-12-24T12:00:00Z',
      maxEvidenceAgeMs: 86_400_000,
    },
    priceVisibility: {
      status: 'VISIBLE_AUTHORIZED_PROVISIONAL',
      priceFieldsVisible: true,
      evaluatedPermission: INVOICE_READ_PERM,
      rolePermissionMatrixVerified: false,
      reason: 'Provisional INVOICE_READ check passed.',
    },
    kpis: [],
    supplierSummaries: summaries,
    alerts: [],
    decisionSupport: {
      summaryId: asProcurementDecisionSummaryId('p413-sum-01'),
      pipelineVisibility: {
        activePoLineCount: 4,
        dispatchedLineCount: 4,
        receivedLineCount: 4,
        pendingInspectionLineCount: 0,
        acceptedLineCount: 3,
        invoiceMatchedLineCount: 2,
        costBridgedLineCount: 0,
      },
      comparableSupplierComparisons: [],
      incomparableExcludedCount: 0,
      prioritizedAlertIds: [],
      costEvidenceCompleteness: {
        eligibleCount: 0,
        partialOrExcludedCount: 0,
        unresolvedPolicyCount: 0,
        unavailableHistoryCount: 0,
        missingBridgeEvidenceCount: 0,
      },
      pendingOwnerDecisions: [],
      verifiedFacts: [],
      derivedCalculations: [],
      assumptions: [],
      unavailableEvidence: [],
      generatesAutonomousCommitment: false,
    },
    openBlockers: [],
    nonClaims: PROCUREMENT_INTELLIGENCE_NON_CLAIMS,
    duplicateCheckScope: 'LOCAL_CALLER_SUPPLIED_ONLY',
    isGloballyAuthoritativeDuplicateCheck: false,
    isReadOnlyAdvisoryOnly: true,
    rolePermissionMatrixVerified: false,
    ...overrides,
  };
}

function makeVerif(
  id: string,
  partyId: PartyId,
  state: PartyVerificationRecord['verificationState'],
  overrides?: Partial<PartyVerificationRecord>,
): PartyVerificationRecord {
  return {
    verificationRecordId: id as PartyVerificationRecordId,
    tenantId: TENANT_A,
    partyId,
    roleScope: 'supplier',
    targetEntityId: SREL_A,
    verificationKind: 'identity_document_review',
    verificationState: state,
    evidenceRefs: [EV_1],
    conflictNote: state === 'CONFLICTED' ? 'Mismatched registration date.' : null,
    isExternalAuthorityVerified: false,
    isAutoPromoted: false,
    version: 1,
    completeness: 'PARTIAL',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    provenance: makeProv(),
    nonClaims: PARTY_RESOLUTION_NON_CLAIMS,
    ...overrides,
  };
}

function makeSnapshot(
  relId: SupplierRelationshipId,
  supplierId: SupplierId,
  id: string,
): RelationshipVersionSnapshotRecord {
  const payload = { status: 'active', supplierId };
  const digest = computeCanonicalPayloadSha256Hex(payload);
  assert.equal(digest.ok, true);
  return {
    relationshipVersionId: asRelationshipVersionSnapshotId(id),
    tenantId: TENANT_A,
    partyId: PARTY_1,
    scope: { roleKind: 'supplier', supplierRelationshipId: relId, supplierId },
    version: 1,
    previousVersionId: null,
    payload,
    payloadHash: digest.ok ? digest.hash : '',
    changeSummary: ['Snapshot v1'],
    changedBy: ACTOR_READ,
    changedByActorKind: ActorKind.HumanUser,
    approvedBy: null,
    approvalEvidence: null,
    reason: 'Initial active checkpoint',
    effectiveAtIso: '2026-01-01T00:00:00Z',
    recordedAtIso: '2026-01-01T00:05:00Z',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    evidenceRefs: [],
    completeness: 'COMPLETE',
    isRetroactiveMutation: false,
    isPersistedAuditRecord: false,
    isImmutableDatabaseStorage: false,
    nonClaims: RELATIONSHIP_HISTORY_NON_CLAIMS,
  };
}

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_READ,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['procurement-viewer'],
    permissions: [PARTY_PROVISIONAL_PERMISSIONS.READ, INVOICE_READ_PERM],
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

function makeApproval(
  overrides?: Partial<PartyApprovalEvidenceRecord>,
): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'appr-14' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType: 'party_hold_release',
    subjectId: PARTY_1,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: ACTOR_APPROVE,
    submitterActorId: ACTOR_READ,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Independent hold release verified.',
    decidedAtIso: '2026-12-24T10:00:00Z',
    expiresAtIso: '2027-01-24T10:00:00Z',
    payloadHash: 'b'.repeat(64),
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makeBaseRequest(
  overrides?: Partial<SupplierPerformanceBridgeRequest>,
): SupplierPerformanceBridgeRequest {
  return {
    tenantContext: makeTenantContext(),
    actor: makePrincipal(),
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.READ,
    expectedP413Version: PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
    partyRecords: [makeParty(PARTY_1)],
    partyHoldEvidences: [],
    supplierRelationships: [makeRel(SREL_A, PARTY_1, SUP_A), makeRel(SREL_B, PARTY_1, SUP_B)],
    p413Report: makeP413Report([
      makeSummary(SUP_B, {
        declaredEvidence: {
          lineCount: 2,
          dispatchedLineCount: 2,
          totalDispatchedQty: '200',
          comparableOfferRefCount: 1,
        },
      }),
      makeSummary(SUP_A),
    ]),
    verificationRecords: [makeVerif('ver-1', PARTY_1, 'MANUALLY_REVIEWED_INTERNAL')],
    duplicateCandidates: [],
    lineageEdges: [],
    snapshotsByRelationshipId: {
      [SREL_A]: [makeSnapshot(SREL_A, SUP_A, 'snap-a-1')],
    },
    asOfIso: '2026-12-24T12:00:00Z',
    referenceTimeIso: '2026-12-24T12:00:00Z',
    requireLineage: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Adversarial Tests
// ---------------------------------------------------------------------------

test('01. keeps two SupplierIds under the same Party strictly separate with verbatim P4.13 values, zero/null parity & 10x determinism', () => {
  const req = makeBaseRequest();
  const res = buildSupplierPerformanceEvidenceBridge(req);
  assert.equal(res.valid, true);
  assert.equal(res.contractVersion, SUPPLIER_PERFORMANCE_BRIDGE_VERSION);
  assert.equal(res.nonClaims.isAggregatedAcrossSupplierIds, false);
  assert.equal(res.nonClaims.aggregationPolicyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(res.nonClaims.isSupplierRankingAutomated, false);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(res.nonClaims.sourceP413AiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(res.nonClaims.rolePermissionMatrixVerified, false);

  assert.equal(res.value?.entries.length, 2);
  // Sorted deterministically by ASCII supplierId (SUP_A before SUP_B)
  assert.equal(res.value?.entries[0].supplierId, SUP_A);
  assert.equal(res.value?.entries[1].supplierId, SUP_B);
  // Same PartyId, still strictly separate and unaggregated
  assert.equal(res.value?.entries[0].partyId, PARTY_1);
  assert.equal(res.value?.entries[1].partyId, PARTY_1);
  assert.equal(res.value?.entries[0].isAggregatedWithOtherSuppliers, false);
  assert.equal(res.value?.entries[1].isAggregatedWithOtherSuppliers, false);
  // Explicit zero vs missing/null preserved verbatim
  assert.equal(res.value?.entries[0].supplierEvidenceSummary?.observedEvidence.partialDeliveryCount, 0);
  assert.equal(res.value?.entries[0].supplierEvidenceSummary?.acceptedEvidence.totalRejectedQty, '0');
  assert.equal(res.value?.entries[0].supplierEvidenceSummary?.acceptedEvidence.totalDamagedQty, null);
  assert.equal(res.value?.entries[0].supplierEvidenceSummary?.claimsSummary.openOrDisputedClaimCount, null);
  assert.equal(res.value?.entries[1].supplierEvidenceSummary?.declaredEvidence.totalDispatchedQty, '200');
  // P5.13 snapshot attached without persistence claim
  assert.equal(res.value?.entries[0].snapshotContext.resolutionState, 'FOUND');
  assert.equal(res.value?.entries[0].snapshotContext.isPersistedAuditRecord, false);
  assert.equal(res.value?.entries[0].snapshotContext.isImmutableDatabaseStorage, false);
  assert.equal(res.value?.entries[1].snapshotContext.resolutionState, 'NOT_REQUESTED');

  const baseline = JSON.stringify(res);
  for (let i = 0; i < 10; i += 1) {
    assert.equal(JSON.stringify(buildSupplierPerformanceEvidenceBridge(req)), baseline);
  }
});

test('02. blocks cross-SupplierId aggregation, combined ranking, equivalence inference & missing-ID fallback', () => {
  const cases: Array<[Partial<SupplierPerformanceBridgeRequest>, SupplierPerformanceBridgeErrorCode]> = [
    [{ requestCrossSupplierAggregation: true }, SupplierPerformanceBridgeErrorCode.AggregationForbidden],
    [{ requestCombinedRanking: true }, SupplierPerformanceBridgeErrorCode.RankingOrSelectionForbidden],
    [{ inferEquivalenceFromNameOrTax: true }, SupplierPerformanceBridgeErrorCode.EquivalenceInferenceForbidden],
    [{ allowMissingIdentifierFallback: true }, SupplierPerformanceBridgeErrorCode.MissingSupplierId],
  ];
  for (const [override, expectedCode] of cases) {
    const res = buildSupplierPerformanceEvidenceBridge(makeBaseRequest(override));
    assert.equal(res.valid, false);
    assert.ok(res.findings.some((f) => f.code === expectedCode));
  }

  // Rejects P4.13 summary attempting auto-ranking
  const ranked = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      p413Report: makeP413Report([
        makeSummary(SUP_A, { isAutomaticRanking: true as unknown as false }),
      ]),
    }),
  );
  assert.equal(ranked.valid, false);
  assert.ok(
    ranked.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.RankingOrSelectionForbidden),
  );
});

test('03. preserves P5.11 verification states, flags conflicted/unverified, duplicate cases & never promotes', () => {
  const dup: DuplicateCandidateRecord = {
    candidateId: 'dup-01' as DuplicateCandidateId,
    tenantId: TENANT_A,
    sourceRef: { scopeKind: 'supplier', partyId: PARTY_1, supplierId: SUP_A, customerId: null, outletId: null, canonicalKey: 'sup-a' },
    candidateRef: { scopeKind: 'supplier', partyId: PARTY_1, supplierId: SUP_B, customerId: null, outletId: null, canonicalKey: 'sup-b' },
    signals: [],
    confidenceBand: 'LOW',
    completeness: 'PARTIAL',
    caseStatus: 'open',
    reviewerActorId: null,
    reviewerDecisionNote: null,
    aiAdvisoryOnly: true,
    detectedByActorKind: ActorKind.AiAgent,
    isIdentityMerged: false,
    autoMergePerformed: false,
    version: 1,
    provenance: makeProv(),
    nonClaims: PARTY_RESOLUTION_NON_CLAIMS,
  };
  const res = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      verificationRecords: [makeVerif('ver-conf', PARTY_1, 'CONFLICTED')],
      duplicateCandidates: [dup],
    }),
  );
  assert.equal(res.valid, true);
  assert.equal(res.value?.entries[0].entryStatus, 'CONFLICTED_EVIDENCE');
  assert.equal(res.value?.entries[0].hasUnverifiedOrConflictedEvidence, true);
  assert.equal(res.value?.entries[0].verificationRefs[0].isVerifiedInternalOnly, false);
  assert.equal(res.value?.entries[0].duplicateCaseFlags[0].isIdentityMerged, false);
  assert.ok(
    res.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.ConflictedVerificationEvidence),
  );

  const promoted = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      verificationRecords: [
        makeVerif('ver-bad', PARTY_1, 'UNVERIFIED_SUBMITTED', {
          isExternalAuthorityVerified: true as unknown as false,
        }),
      ],
    }),
  );
  assert.equal(promoted.valid, false);
  assert.ok(
    promoted.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.UnverifiedPromotedAsVerified),
  );
});

test('04. resolves P5.11 acyclic lineage, detects AMBIGUOUS_SPLIT, LINEAGE_MISSING & cycles without merging SupplierIds', () => {
  const edgeMerge: PartyIdentityLineageEdge = {
    lineageId: 'lin-1' as PartyIdentityLineageId,
    tenantId: TENANT_A,
    proposalId: 'prop-1' as ResolutionProposalId,
    sourcePartyId: PARTY_1,
    targetPartyId: PARTY_2,
    relationKind: 'merged_into',
    recordedAtIso: '2026-12-10T00:00:00Z',
    isDestructiveDelete: false,
    isPersistedAuditRecord: false,
  };
  const ok = resolveSupplierPartyLineage({
    tenantId: TENANT_A,
    startPartyId: PARTY_1,
    edges: [edgeMerge],
    requireLineage: true,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.state, 'RESOLVED_VIA_ACYCLIC_LINEAGE');
  assert.deepEqual(ok.resolvedPartyIds, [PARTY_1, PARTY_2]);
  assert.equal(ok.isCrossSupplierAggregated, false);

  const split2: PartyIdentityLineageEdge = {
    lineageId: 'lin-2' as PartyIdentityLineageId,
    tenantId: TENANT_A,
    proposalId: 'prop-2' as ResolutionProposalId,
    sourcePartyId: PARTY_1,
    targetPartyId: PARTY_3,
    relationKind: 'split_into',
    recordedAtIso: '2026-12-10T00:00:00Z',
    isDestructiveDelete: false,
    isPersistedAuditRecord: false,
  };
  const split1: PartyIdentityLineageEdge = {
    ...edgeMerge,
    lineageId: 'lin-1s' as PartyIdentityLineageId,
    relationKind: 'split_into',
  };
  const ambig = resolveSupplierPartyLineage({
    tenantId: TENANT_A,
    startPartyId: PARTY_1,
    edges: [split1, split2],
  });
  assert.equal(ambig.valid, false);
  assert.equal(ambig.state, 'AMBIGUOUS_SPLIT');

  const missing = resolveSupplierPartyLineage({
    tenantId: TENANT_A,
    startPartyId: PARTY_1,
    edges: [],
    requireLineage: true,
  });
  assert.equal(missing.valid, false);
  assert.equal(missing.state, 'LINEAGE_MISSING');

  const cyclic = resolveSupplierPartyLineage({
    tenantId: TENANT_A,
    startPartyId: PARTY_1,
    edges: [
      edgeMerge,
      { ...edgeMerge, lineageId: 'lin-back' as PartyIdentityLineageId, sourcePartyId: PARTY_2, targetPartyId: PARTY_1 },
    ],
  });
  assert.equal(cyclic.valid, false);
  assert.equal(cyclic.state, 'CYCLE_DETECTED');
});

test('05. enforces cross-tenant rejection, unmatched/missing summary preservation, duplicate summary rejection & stale versions', () => {
  const crossRel = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      supplierRelationships: [makeRel(SREL_A, PARTY_1, SUP_A, { tenantId: TENANT_B })],
    }),
  );
  assert.equal(crossRel.valid, false);
  assert.ok(crossRel.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.TenantMismatch));

  const badVer = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({ expectedP413Version: 'p4.13.v999' }),
  );
  assert.equal(badVer.valid, false);
  assert.ok(badVer.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.InvalidSourceVersion));

  const staleRel = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({ minExpectedRelationshipVersion: { [SREL_A]: 5 } }),
  );
  assert.equal(staleRel.valid, false);
  assert.ok(staleRel.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.StaleSourceSnapshot));

  const dupSum = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      p413Report: makeP413Report([makeSummary(SUP_A), makeSummary(SUP_A)]),
    }),
  );
  assert.equal(dupSum.valid, false);
  assert.ok(
    dupSum.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.DuplicateSummaryForSupplierId),
  );

  // Unmatched source summary preserved (NOT silently discarded) & missing summary surfaced
  const partial = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      p413Report: makeP413Report([makeSummary(SUP_A), makeSummary(SUP_UNMATCHED)]),
    }),
  );
  assert.equal(partial.valid, true);
  assert.deepEqual(partial.value?.unmatchedSourceSupplierIds, [SUP_UNMATCHED]);
  assert.equal(partial.value?.totalSourceSummariesSeen, 2);
  assert.equal(partial.value?.entries[1].entryStatus, 'MISSING_SOURCE_SUMMARY');
  assert.equal(partial.value?.entries[1].supplierEvidenceSummary, null);
});

test('06. enforces price-visibility redaction, PARTY_HOLD binding, NO_AI, permissions & hostile/PII/empty inputs', () => {
  // Missing INVOICE_READ permission must reject caller report leaking paisa amounts
  const leaked = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      actor: makePrincipal({ permissions: [PARTY_PROVISIONAL_PERMISSIONS.READ] }),
    }),
  );
  assert.equal(leaked.valid, false);
  assert.ok(leaked.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.PriceRedactionMismatch));

  // header_unverified denied fail-closed
  const hdr = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({ tenantContext: makeTenantContext({ source: 'header_unverified' }) }),
  );
  assert.equal(hdr.valid, false);
  assert.ok(hdr.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.TenantContextUnverified));

  // AI actor denied under NO_AI
  const aiRes = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({ actor: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }) }),
  );
  assert.equal(aiRes.valid, false);
  assert.ok(aiRes.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.AiAuthorityForbidden));

  // PARTY_HOLD blocks without / with wrong-subjectId release; valid approved release unblocks
  const hold: PartyHoldRestrictionEvidence = {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Hold active.',
    holdApprovalEvidence: null,
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const held = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      partyRecords: [makeParty(PARTY_1, { lifecycleStatus: 'restricted_hold' })],
      partyHoldEvidences: [hold],
    }),
  );
  assert.equal(held.valid, false);
  assert.ok(held.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.PartyHoldRestricted));

  const badRelApproval = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      partyRecords: [makeParty(PARTY_1, { lifecycleStatus: 'restricted_hold' })],
      partyHoldEvidences: [
        { ...hold, releaseApprovalEvidence: makeApproval({ subjectId: PARTY_2, status: ApprovalLifecycleStatus.Pending }) },
      ],
    }),
  );
  assert.equal(badRelApproval.valid, false);
  assert.ok(
    badRelApproval.findings.some((f) => f.code === SupplierPerformanceBridgeErrorCode.InvalidApprovalEvidence),
  );

  const released = buildSupplierPerformanceEvidenceBridge(
    makeBaseRequest({
      partyRecords: [makeParty(PARTY_1, { lifecycleStatus: 'restricted_hold' })],
      partyHoldEvidences: [{ ...hold, releaseApprovalEvidence: makeApproval() }],
    }),
  );
  assert.equal(released.valid, true);

  // Empty/malformed, PII, prototype pollution, accessor, circular & unknown field rejection
  assert.equal(buildSupplierPerformanceEvidenceBridge(null).valid, false);
  assert.equal(
    buildSupplierPerformanceEvidenceBridge({ ...makeBaseRequest(), cnic: '12345-1234567-1' }).valid,
    false,
  );
  assert.equal(
    buildSupplierPerformanceEvidenceBridge({ ...makeBaseRequest(), extraHack: 1 }).valid,
    false,
  );
  const protoObj = Object.create(null) as Record<string, unknown>;
  Object.assign(protoObj, makeBaseRequest());
  Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
  assert.equal(buildSupplierPerformanceEvidenceBridge(protoObj).valid, false);

  const accObj: Record<string, unknown> = { ...makeBaseRequest() };
  Object.defineProperty(accObj, 'asOfIso', { get: () => null, enumerable: true });
  assert.equal(buildSupplierPerformanceEvidenceBridge(accObj).valid, false);

  const circ: Record<string, unknown> = { ...makeBaseRequest() };
  circ.self = circ;
  assert.equal(buildSupplierPerformanceEvidenceBridge(circ).valid, false);
});

test('REM-05C (S20-PII-01): rejects mixed-case and uppercase disallowed PII keys independently', () => {
  const mixedCaseKeys: ReadonlyArray<readonly [string, string]> = [
    ['CNIC', '12345-1234567-1'],
    ['PersonalPhone', '+92-300-0000000'],
    ['HomeAddress', '123 Example St'],
  ];
  for (const [key, value] of mixedCaseKeys) {
    const res = buildSupplierPerformanceEvidenceBridge({ ...makeBaseRequest(), [key]: value });
    assert.equal(res.valid, false);
    assert.ok(
      res.findings.some(
        (f) => f.code === SupplierPerformanceBridgeErrorCode.DisallowedPiiField && f.severity === 'CRITICAL',
      ),
      `Expected DisallowedPiiField (CRITICAL) for key "${key}"`,
    );
  }
});

