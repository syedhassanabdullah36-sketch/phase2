import assert from 'node:assert/strict';
import test from 'node:test';
import type { CategoryId, ProductId, SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalId,
  type PartyIdentityEvidenceId,
  type PartyIdentityRecord,
  type PartyId,
  type PartyRoleLinkId,
} from '../src/shared/partyIdentityContracts.ts';
import { createPartyGovernanceNonClaims } from '../src/shared/partyIdentityValidators.ts';
import type { PurchaseOrderId, SupplierOfferId } from '../src/shared/procurementContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  SUPPLIER_LIFECYCLE_TRANSITIONS,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  SupplierClassification,
  SupplierLifecycleStatus,
  SupplierVerificationStatus,
} from '../src/shared/supplierIdentityContracts.ts';
import {
  SUPPLIER_RELATIONSHIP_CONTRACT_VERSION,
  SUPPLIER_RELATIONSHIP_NON_CLAIMS,
  SupplierRelationshipErrorCode,
  type SupplierRelationshipId,
  type SupplierRelationshipRecord,
  type SupplierRelationshipTransitionRequest,
} from '../src/shared/supplierRelationshipContracts.ts';
import {
  getSupplierRelationshipAiAuthorityLevel,
  validateSupplierRelationshipHistoryEntry,
  validateSupplierRelationshipRecord,
  validateSupplierRelationshipTransition,
  validateSupplierRelationshipUniqueness,
} from '../src/shared/supplierRelationshipValidators.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const PARTY_1 = 'party-001' as PartyId;
const PARTY_2 = 'party-002' as PartyId;
const SUP_1 = 'sup-001' as SupplierId;
const CUST_1 = 'cust-001' as CustomerId;
const WH_1 = 'wh-lahore-1' as WarehouseId;
const ACTOR_SUBMIT = 'actor-submit-1' as ActorId;
const ACTOR_APPROVE = 'actor-approve-2' as ActorId;
const ACTOR_AI = 'actor-ai-bot' as ActorId;

function makeParty(overrides?: Partial<PartyIdentityRecord>): PartyIdentityRecord {
  return {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyKind: 'legal_entity',
    legalName: 'Indus Foods (Pvt.) Ltd.',
    displayNameEn: 'Indus Foods',
    displayNameUr: 'انڈس فوڈز',
    tradingNameEn: 'Indus Distribution',
    tradingNameUr: null,
    parentPartyId: null,
    lifecycleStatus: 'active',
    version: 2,
    aliases: [],
    externalIdentifiers: [],
    identityEvidence: [],
    linkedRoleRefs: [
      {
        linkId: 'link-sup-1' as PartyRoleLinkId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        roleKind: 'supplier',
        supplierId: SUP_1,
        isRelationshipLifecycleAuthority: false,
      },
      {
        linkId: 'link-cust-1' as PartyRoleLinkId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        roleKind: 'customer',
        customerId: CUST_1,
        isRelationshipLifecycleAuthority: false,
      },
    ],
    completeness: 'PARTIAL',
    completenessReasonCode: 'EVIDENCE_UNVERIFIED_ONLY',
    unresolvedPolicyInputs: [],
    provenance: {
      sourceSystem: 'party_intake',
      sourceRefId: 'intake-10',
      createdBy: ACTOR_SUBMIT,
      createdAtIso: '2026-12-20T09:00:00Z',
      updatedBy: ACTOR_APPROVE,
      updatedAtIso: '2026-12-24T06:00:00Z',
      isCallerSuppliedUntrusted: true,
      isPersistedAuditRecord: false,
    },
    nonClaims: createPartyGovernanceNonClaims(),
    ...overrides,
  };
}

function makeApproval(
  subjectType: PartyApprovalEvidenceRecord['subjectType'] = 'supplier_relationship_lifecycle',
  overrides?: Partial<PartyApprovalEvidenceRecord>,
): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'appr-sup-001' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType,
    subjectId: 'sup-rel-001',
    subjectVersion: 1,
    status: 'approved' as PartyApprovalEvidenceRecord['status'],
    approverActorId: ACTOR_APPROVE,
    submitterActorId: ACTOR_SUBMIT,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Approved after manual review of supplier profile.',
    decidedAtIso: '2026-12-24T06:30:00Z',
    expiresAtIso: '2027-01-24T06:30:00Z',
    payloadHash: 'sha256_0123456789abcdef',
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makeSupplierRel(
  overrides?: Partial<SupplierRelationshipRecord>,
): SupplierRelationshipRecord {
  return {
    supplierRelationshipId: 'sup-rel-001' as SupplierRelationshipId,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    supplierId: SUP_1,
    classification: SupplierClassification.AuthorizedDistributor,
    coverage: {
      categoryIds: ['cat-bev' as CategoryId],
      principalIds: [],
      brandIds: [],
      productIds: ['prod-1' as ProductId],
      warehouseScope: [WH_1],
    },
    strategicDesignation: {
      tier: 'preferred',
      rationale: 'Primary beverage distributor for Lahore hub.',
      effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
      approvalEvidence: makeApproval(),
      isAutomatedRanking: false,
      isPerformanceProof: false,
      isQualityProof: false,
      isAuthorizationProof: false,
    },
    lifecycleStatus: SupplierLifecycleStatus.PendingReview,
    verificationStatus: SupplierVerificationStatus.PendingManualReview,
    verificationEvidenceRefs: ['ev-001' as PartyIdentityEvidenceId],
    commercialStatus: 'UNVERIFIED_REFS_ONLY',
    commercialEvidenceRefs: {
      offerRefs: ['offer-1' as SupplierOfferId],
      priceListRefs: [],
      purchaseOrderRefs: ['po-100' as PurchaseOrderId],
      approvalRefs: [],
      asnRefs: [],
      shipmentRefs: [],
      goodsReceiptRefs: [],
      inspectionRefs: [],
      acceptanceDecisionRefs: [],
      invoiceMatchRunRefs: [],
      costEvidenceRefs: [],
      completeness: 'PARTIAL',
      verificationStatus: 'UNVERIFIED_REFERENCE_ONLY',
      duplicatesP4Authority: false,
      isVerifiedByReferenceAlone: false,
    },
    contactRefs: [
      {
        contactRefId: 'contact-1',
        partyId: PARTY_1,
        roleScope: 'procurement_orders',
        businessChannelType: 'business_email',
        isAuthorizedRepresentative: true,
        authorizationEvidenceRef: 'auth-letter-01',
        isPersonalPii: false,
      },
    ],
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    completeness: 'PARTIAL',
    version: 1,
    provenance: {
      sourceSystem: 'supplier_onboarding',
      sourceRefId: 'onb-001',
      createdBy: ACTOR_SUBMIT,
      createdAtIso: '2026-12-24T06:00:00Z',
      updatedBy: ACTOR_SUBMIT,
      updatedAtIso: '2026-12-24T06:00:00Z',
      isCallerSuppliedUntrusted: true,
      isPersistedAuditRecord: false,
    },
    unresolvedPolicyInputs: [
      {
        decisionId: 'P5-OD-03',
        resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
        value: null,
        signOffEvidenceRef: null,
        isRatifiedByOwner: false,
      },
    ],
    nonClaims: SUPPLIER_RELATIONSHIP_NON_CLAIMS,
    ...overrides,
  };
}

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_APPROVE,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['procurement-manager'],
    permissions: Object.values(SUPPLIER_PROVISIONAL_PERMISSIONS),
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

function makeWarehouseGrant(allowed: WarehouseId[] = [WH_1]): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId: TENANT_A,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: allowed,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makeTransitionRequest(
  overrides?: Partial<SupplierRelationshipTransitionRequest>,
): SupplierRelationshipTransitionRequest {
  return {
    currentRecord: makeSupplierRel(),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    targetStatus: SupplierLifecycleStatus.Active,
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-sup-tr-001',
    priorSubmittedIdempotencyKeys: [],
    reasonCode: 'ACTIVATE_AFTER_REVIEW',
    reasonDetail: 'Manual review completed and approved by manager.',
    providedEvidence: ['manual_review_evidence', 'approval_evidence'],
    approvalEvidence: makeApproval(),
    openTransactionEvidence: null,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    submitterActorId: ACTOR_SUBMIT,
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeWarehouseGrant(),
    ...overrides,
  };
}

test('1-2. Valid supplier relationship links canonical PartyId and reuses P4.3 SupplierId', () => {
  const rel = makeSupplierRel();
  const res = validateSupplierRelationshipRecord(rel, {
    expectedTenantId: TENANT_A,
    partyRecord: makeParty(),
    referenceTimeIso: '2026-12-24T07:00:00Z',
  });
  assert.equal(res.valid, true);
  assert.equal(res.contractVersion, SUPPLIER_RELATIONSHIP_CONTRACT_VERSION);
  assert.equal(res.value?.supplierId, SUP_1);
  assert.equal(res.value?.partyId, PARTY_1);
});

test('3 & 10. One Party supports independent Supplier and Customer roles without cross-mutation', () => {
  const party = makeParty();
  const activeToSuspended = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      currentRecord: makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Active }),
      partyRecord: party,
      targetStatus: SupplierLifecycleStatus.Suspended,
      reasonCode: 'SUSPEND_FOR_REVIEW',
      reasonDetail: 'Temporary quality audit.',
      providedEvidence: ['suspension_reason'],
      approvalEvidence: null,
    }),
  );
  assert.equal(activeToSuspended.valid, true);
  // Party status and customer role link remain untouched
  assert.equal(party.lifecycleStatus, 'active');
  assert.ok(party.linkedRoleRefs.some((r) => r.roleKind === 'customer' && r.customerId === CUST_1));
});

test('4. Duplicate supplier relationship and duplicate SupplierId bridge rejected', () => {
  const base = makeSupplierRel();
  const dupId = validateSupplierRelationshipUniqueness({
    tenantId: TENANT_A,
    candidate: base,
    existingRelationships: [base],
  });
  assert.equal(dupId.valid, false);
  assert.ok(dupId.findings.some((f) => f.code === SupplierRelationshipErrorCode.DuplicateRelationship));

  const dupBridge = validateSupplierRelationshipUniqueness({
    tenantId: TENANT_A,
    candidate: makeSupplierRel({
      supplierRelationshipId: 'sup-rel-002' as SupplierRelationshipId,
      partyId: PARTY_2,
    }),
    existingRelationships: [base],
  });
  assert.equal(dupBridge.valid, false);
  assert.ok(dupBridge.findings.some((f) => f.code === SupplierRelationshipErrorCode.DuplicateSupplierBridge));
});

test('5. Tenant mismatch and unverified tenant context fail closed', () => {
  const res = validateSupplierRelationshipRecord(makeSupplierRel(), {
    expectedTenantId: TENANT_B,
  });
  assert.equal(res.valid, false);
  assert.ok(res.findings.some((f) => f.code === SupplierRelationshipErrorCode.TenantMismatch));

  const unverified = validateSupplierRelationshipTransition(
    makeTransitionRequest({ tenantContext: makeTenantContext({ source: 'header_unverified' }) }),
  );
  assert.equal(unverified.valid, false);
  assert.ok(unverified.findings.some((f) => f.code === SupplierRelationshipErrorCode.TenantContextUnverified));
});

test('6-7. Valid and illegal lifecycle transitions follow P4.3 SUPPLIER_LIFECYCLE_TRANSITIONS verbatim', () => {
  assert.equal(SUPPLIER_LIFECYCLE_TRANSITIONS.length, 12);
  const ok = validateSupplierRelationshipTransition(makeTransitionRequest());
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.isPersistedAuditRecord, false);
  assert.equal(ok.value?.nextStatus, SupplierLifecycleStatus.Active);

  // Illegal: blocked -> active directly
  const blockedToActive = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      currentRecord: makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Blocked }),
      targetStatus: SupplierLifecycleStatus.Active,
    }),
  );
  assert.equal(blockedToActive.valid, false);
  assert.ok(blockedToActive.findings.some((f) => f.code === SupplierRelationshipErrorCode.IllegalLifecycleTransition));

  // Terminal: archived -> active locked
  const archived = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      currentRecord: makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Archived }),
      targetStatus: SupplierLifecycleStatus.Active,
    }),
  );
  assert.equal(archived.valid, false);
  assert.ok(archived.findings.some((f) => f.code === SupplierRelationshipErrorCode.TerminalStateLocked));

  // Self-transition rejected
  const selfTx = validateSupplierRelationshipTransition(
    makeTransitionRequest({ targetStatus: SupplierLifecycleStatus.PendingReview }),
  );
  assert.equal(selfTx.valid, false);
  assert.ok(selfTx.findings.some((f) => f.code === SupplierRelationshipErrorCode.SelfTransitionRejected));
});

test('8-9. Party hold blocks activation unless authorized party_hold_release evidence is provided', () => {
  const heldParty = makeParty({ lifecycleStatus: 'restricted_hold' });
  const blocked = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      partyRecord: heldParty,
      partyHoldEvidence: {
        partyId: PARTY_1,
        tenantId: TENANT_A,
        partyLifecycleStatus: 'restricted_hold',
        isHoldActive: true,
        holdReason: 'Compliance review pending.',
        holdApprovalEvidence: makeApproval('party_hold'),
        releaseApprovalEvidence: null,
        commercialRestrictionPolicy: null,
        affectsUnrelatedRelationships: false,
      },
    }),
  );
  assert.equal(blocked.valid, false);
  assert.ok(blocked.findings.some((f) => f.code === SupplierRelationshipErrorCode.PartyHoldRestricted));

  const released = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      partyRecord: heldParty,
      partyHoldEvidence: {
        partyId: PARTY_1,
        tenantId: TENANT_A,
        partyLifecycleStatus: 'restricted_hold',
        isHoldActive: true,
        holdReason: 'Compliance review pending.',
        holdApprovalEvidence: makeApproval('party_hold'),
        releaseApprovalEvidence: { ...makeApproval('party_hold_release'), subjectId: PARTY_1 },
        commercialRestrictionPolicy: null,
        affectsUnrelatedRelationships: false,
      },
    }),
  );
  assert.equal(released.valid, true);

  // WSB-V2-OBS-01: pending, rejected, and wrong-subjectId release approvals must fail closed
  const invalidReleases: PartyApprovalEvidenceRecord[] = [
    { ...makeApproval('party_hold_release'), subjectId: PARTY_1, status: 'pending' as PartyApprovalEvidenceRecord['status'] },
    { ...makeApproval('party_hold_release'), subjectId: PARTY_1, status: 'rejected' as PartyApprovalEvidenceRecord['status'] },
    { ...makeApproval('party_hold_release'), subjectId: PARTY_2, status: 'approved' as PartyApprovalEvidenceRecord['status'] },
    makeApproval('party_hold_release'), // defaults to relationship ID 'sup-rel-001'
  ];
  for (const relApproval of invalidReleases) {
    const res = validateSupplierRelationshipTransition(
      makeTransitionRequest({
        partyRecord: heldParty,
        partyHoldEvidence: {
          partyId: PARTY_1,
          tenantId: TENANT_A,
          partyLifecycleStatus: 'restricted_hold',
          isHoldActive: true,
          holdReason: 'Compliance review pending.',
          holdApprovalEvidence: makeApproval('party_hold'),
          releaseApprovalEvidence: relApproval,
          commercialRestrictionPolicy: null,
          affectsUnrelatedRelationships: false,
        },
      }),
    );
    assert.equal(res.valid, false);
    assert.ok(res.findings.some((f) => f.code === SupplierRelationshipErrorCode.PartyHoldRestricted));
  }
});

test('11-12. Missing/unverified commercial evidence, invalid classification & auto-ranking proof rejected', () => {
  const emptyComplete = makeSupplierRel({
    commercialStatus: 'NO_COMMERCIAL_REFS',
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
      completeness: 'COMPLETE',
      verificationStatus: 'EVIDENCE_MISSING',
      duplicatesP4Authority: false,
      isVerifiedByReferenceAlone: false,
    },
  });
  const r1 = validateSupplierRelationshipRecord(emptyComplete);
  assert.equal(r1.valid, false);
  assert.ok(r1.findings.some((f) => f.code === SupplierRelationshipErrorCode.InvalidCompletenessState));

  const badClass = makeSupplierRel({
    classification: 'super_supplier' as unknown as SupplierClassification,
  });
  const r2 = validateSupplierRelationshipRecord(badClass);
  assert.equal(r2.valid, false);
  assert.ok(r2.findings.some((f) => f.code === SupplierRelationshipErrorCode.InvalidClassification));

  const fakePerfProof = makeSupplierRel({
    strategicDesignation: {
      ...makeSupplierRel().strategicDesignation!,
      isPerformanceProof: true as unknown as false,
    },
  });
  const r3 = validateSupplierRelationshipRecord(fakePerfProof);
  assert.equal(r3.valid, false);
  assert.ok(r3.findings.some((f) => f.code === SupplierRelationshipErrorCode.InvalidDesignation));

  const unauthRep = makeSupplierRel({
    contactRefs: [
      {
        ...makeSupplierRel().contactRefs[0]!,
        isAuthorizedRepresentative: true,
        authorizationEvidenceRef: null,
      },
    ],
  });
  const r4 = validateSupplierRelationshipRecord(unauthRep);
  assert.equal(r4.valid, false);
  assert.ok(r4.findings.some((f) => f.code === SupplierRelationshipErrorCode.UnauthorizedContactRep));
});

test('13-14. Stale version, replayed idempotencyKey, and timestamp regression fail closed', () => {
  const stale = validateSupplierRelationshipTransition(
    makeTransitionRequest({ expectedVersion: 9 }),
  );
  assert.equal(stale.valid, false);
  assert.ok(stale.findings.some((f) => f.code === SupplierRelationshipErrorCode.StaleVersion));

  const replayed = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      priorSubmittedIdempotencyKeys: ['idem-sup-tr-001'],
    }),
  );
  assert.equal(replayed.valid, false);
  assert.ok(replayed.findings.some((f) => f.code === SupplierRelationshipErrorCode.ReplayedOrConflictingTransition));

  const regressed = validateSupplierRelationshipTransition(
    makeTransitionRequest({ effectiveAtIso: '2026-12-20T00:00:00Z' }),
  );
  assert.equal(regressed.valid, false);
  assert.ok(regressed.findings.some((f) => f.code === SupplierRelationshipErrorCode.TimestampRegression));
});

test('15-16. AI actor denied, SoD enforced, MW-GAP-10 enforced, and invalid provenance rejected', () => {
  assert.equal(getSupplierRelationshipAiAuthorityLevel(), AiAuthorityLevel.None);
  const aiTx = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      actor: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    }),
  );
  assert.equal(aiTx.valid, false);
  assert.ok(aiTx.findings.some((f) => f.code === SupplierRelationshipErrorCode.AiAuthorityForbidden));

  const sodFail = validateSupplierRelationshipTransition(
    makeTransitionRequest({ submitterActorId: ACTOR_APPROVE }),
  );
  assert.equal(sodFail.valid, false);
  assert.ok(sodFail.findings.some((f) => f.code === SupplierRelationshipErrorCode.SegregationOfDutiesViolation));

  const noWhGrant = validateSupplierRelationshipTransition(
    makeTransitionRequest({ warehouseAccessGrant: undefined }),
  );
  assert.equal(noWhGrant.valid, false);
  assert.ok(noWhGrant.findings.some((f) => f.code === SupplierRelationshipErrorCode.WarehouseAccessUnavailable));

  const fakeAudit = makeSupplierRel({
    provenance: {
      ...makeSupplierRel().provenance,
      isPersistedAuditRecord: true as unknown as false,
    },
  });
  const r4 = validateSupplierRelationshipRecord(fakeAudit);
  assert.equal(r4.valid, false);
  assert.ok(r4.findings.some((f) => f.code === SupplierRelationshipErrorCode.InvalidProvenance));
});

test('17-18. Unknown fields, PII keys, oversized payloads, and prototype pollution fail closed', () => {
  const unknown = { ...makeSupplierRel(), rogueField: 'x' };
  const r1 = validateSupplierRelationshipRecord(unknown);
  assert.equal(r1.valid, false);
  assert.ok(r1.findings.some((f) => f.code === SupplierRelationshipErrorCode.UnknownField));

  const pii = { ...makeSupplierRel(), cnic: '12345-1234567-1' };
  const r2 = validateSupplierRelationshipRecord(pii);
  assert.equal(r2.valid, false);
  assert.ok(r2.findings.some((f) => f.code === SupplierRelationshipErrorCode.DisallowedPiiField));

  const proto = JSON.parse('{"__proto__":{"polluted":true}}');
  const r3 = validateSupplierRelationshipRecord(proto);
  assert.equal(r3.valid, false);
  assert.ok(r3.findings.some((f) => f.code === SupplierRelationshipErrorCode.PrototypePollutionKey));
});

test('19-20. Open-transaction P5-OD-03 gate and standalone history entry validation', () => {
  const openTxBlocked = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      currentRecord: makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Active }),
      targetStatus: SupplierLifecycleStatus.Inactive,
      reasonCode: 'DEACTIVATE_REQUESTED',
      reasonDetail: 'Requested deactivation.',
      providedEvidence: ['deactivation_reason'],
      approvalEvidence: null,
      openTransactionEvidence: {
        historyAvailable: true,
        openPoCount: 2,
        openGrnCount: 0,
        openClaimCount: 0,
        policyInput: null,
      },
    }),
  );
  assert.equal(openTxBlocked.valid, false);
  assert.ok(openTxBlocked.findings.some((f) => f.code === SupplierRelationshipErrorCode.OpenTransactionsPolicyUnresolved));

  // REM-05B (S20-UP-01): missing or invalid counts must not coerce to zero when historyAvailable === true
  const invalidOpenTxCases: Array<{
    openPoCount: number | null | undefined;
    openGrnCount: number | null | undefined;
    openClaimCount: number | null | undefined;
  }> = [
    { openPoCount: null, openGrnCount: 0, openClaimCount: 0 },
    { openPoCount: 0, openGrnCount: null, openClaimCount: 0 },
    { openPoCount: 0, openGrnCount: 0, openClaimCount: null },
    { openPoCount: undefined, openGrnCount: 0, openClaimCount: 0 },
    { openPoCount: Number.NaN, openGrnCount: 0, openClaimCount: 0 },
    { openPoCount: 0, openGrnCount: Number.POSITIVE_INFINITY, openClaimCount: 0 },
    { openPoCount: 0, openGrnCount: 0, openClaimCount: -1 },
  ];
  for (const counts of invalidOpenTxCases) {
    const res = validateSupplierRelationshipTransition(
      makeTransitionRequest({
        currentRecord: makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Active }),
        targetStatus: SupplierLifecycleStatus.Inactive,
        reasonCode: 'DEACTIVATE_REQUESTED',
        reasonDetail: 'Requested deactivation.',
        providedEvidence: ['deactivation_reason'],
        approvalEvidence: null,
        openTransactionEvidence: {
          historyAvailable: true,
          openPoCount: counts.openPoCount as number | null,
          openGrnCount: counts.openGrnCount as number | null,
          openClaimCount: counts.openClaimCount as number | null,
          policyInput: null,
        },
      }),
    );
    assert.equal(res.valid, false);
    assert.ok(
      res.findings.some(
        (f) => f.code === SupplierRelationshipErrorCode.OpenTransactionsPolicyUnresolved,
      ),
    );
  }

  // Explicit zero counts remain valid zero even while P5-OD-03 is unratified
  const explicitZeroOk = validateSupplierRelationshipTransition(
    makeTransitionRequest({
      currentRecord: makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Active }),
      targetStatus: SupplierLifecycleStatus.Inactive,
      reasonCode: 'DEACTIVATE_REQUESTED',
      reasonDetail: 'Requested deactivation.',
      providedEvidence: ['deactivation_reason'],
      approvalEvidence: null,
      openTransactionEvidence: {
        historyAvailable: true,
        openPoCount: 0,
        openGrnCount: 0,
        openClaimCount: 0,
        policyInput: null,
      },
    }),
  );
  assert.equal(explicitZeroOk.valid, true);
  assert.equal(
    explicitZeroOk.findings.some(
      (f) => f.code === SupplierRelationshipErrorCode.OpenTransactionsPolicyUnresolved,
    ),
    false,
  );

  const okTransition = validateSupplierRelationshipTransition(makeTransitionRequest());
  assert.equal(okTransition.valid, true);
  assert.ok(okTransition.value !== null);
  const histRes = validateSupplierRelationshipHistoryEntry(okTransition.value, TENANT_A);
  assert.equal(histRes.valid, true);

  const badHist = validateSupplierRelationshipHistoryEntry(
    { ...okTransition.value, isPersistedAuditRecord: true },
    TENANT_A,
  );
  assert.equal(badHist.valid, false);
});
