import assert from 'node:assert/strict';
import test from 'node:test';
import type { CategoryId, ProductId, SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import { getDomainManifest } from '../src/shared/domains.ts';
import {
  asCommercialProfileRefId,
  asCommercialTermSnapshotId,
  asCustomerTermPlaceholderId,
  COMMERCIAL_PROFILE_CONTRACT_VERSION,
  COMMERCIAL_PROFILE_LIFECYCLE_TRANSITIONS,
  COMMERCIAL_PROFILE_NON_CLAIMS,
  COMMERCIAL_PROFILE_TERMINAL_STATES,
  CommercialProfileErrorCode,
  CommercialProfileSeverity,
  type CommercialProfileRefRecord,
  type CommercialProfileTransitionRequest,
  type CommercialTermSnapshotRecord,
  type CustomerTermPlaceholderRecord,
} from '../src/shared/partyCommercialProfileContracts.ts';
import {
  evaluateCommercialProfilePolicyStatus,
  validateCommercialProfileEffectiveWindowOverlap,
  validateCommercialProfileRef,
  validateCommercialProfileTransition,
  validateCommercialTermSnapshotImmutability,
} from '../src/shared/partyCommercialProfileValidators.ts';
import {
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyApprovalId,
  type PartyIdentityEvidenceId,
  type PartyIdentityRecord,
  type PartyId,
} from '../src/shared/partyIdentityContracts.ts';
import { createPartyGovernanceNonClaims } from '../src/shared/partyIdentityValidators.ts';
import {
  asSupplierOfferId,
  type CreditTermsEvidence,
} from '../src/shared/procurementContracts.ts';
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
import { asPriceListId } from '../src/shared/supplierCommercialOfferContracts.ts';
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

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const PARTY_1 = 'party-001' as PartyId;
const PARTY_2 = 'party-002' as PartyId;
const SUP_1 = 'sup-001' as SupplierId;
const CUST_1 = 'cust-001' as CustomerId;
const SUP_REL_1 = 'sup-rel-001' as SupplierRelationshipId;
const CUST_REL_1 = 'cust-rel-001' as CustomerRelationshipId;
const WH_1 = 'wh-lhr-001' as WarehouseId;
const PROF_SUP_1 = asCommercialProfileRefId('comm-prof-sup-001');
const PROF_SUP_2 = asCommercialProfileRefId('comm-prof-sup-002');
const PROF_CUST_1 = asCommercialProfileRefId('comm-prof-cust-001');
const SNAP_1 = asCommercialTermSnapshotId('comm-snap-001');
const SNAP_2 = asCommercialTermSnapshotId('comm-snap-002');
const OFFER_1 = asSupplierOfferId('offer-p44-001');
const PLIST_1 = asPriceListId('plist-p44-001');
const ACTOR_SUBMIT = 'actor-submit-1' as ActorId;
const ACTOR_APPROVE = 'actor-approve-2' as ActorId;
const ACTOR_AI = 'actor-ai-bot' as ActorId;

const BASE_PROV = {
  sourceSystem: 'party_commercial_intake',
  sourceRefId: 'intake-comm-01',
  createdBy: ACTOR_SUBMIT,
  createdAtIso: '2026-12-20T09:00:00Z',
  updatedBy: ACTOR_SUBMIT,
  updatedAtIso: '2026-12-24T06:00:00Z',
  isCallerSuppliedUntrusted: true,
  isPersistedAuditRecord: false as const,
};

const VALID_CREDIT_TERMS: CreditTermsEvidence = {
  termsCode: 'NET-30-REF',
  creditDays: 30,
  earlyPaymentDays: 10,
  earlyPaymentDiscountRate: {
    raw: '2.50',
    canonicalDecimal: '2.5',
    integerDigits: '2',
    fractionalDigits: '5',
    fractionalDigitCount: 1,
    isNegative: false,
    isExplicitZero: false,
    precisionStatus: 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED',
  },
};

function makeParty(overrides?: Partial<PartyIdentityRecord>): PartyIdentityRecord {
  return {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyKind: 'legal_entity',
    legalName: 'Indus Trade House (Pvt.) Ltd.',
    displayNameEn: 'Indus Trade',
    displayNameUr: 'انڈس ٹریڈ',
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

function makeSupplierRel(
  overrides?: Partial<SupplierRelationshipRecord>,
): SupplierRelationshipRecord {
  return {
    supplierRelationshipId: SUP_REL_1,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    supplierId: SUP_1,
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
    verificationEvidenceRefs: ['sup-ev-1' as PartyIdentityEvidenceId],
    commercialStatus: 'UNVERIFIED_REFS_ONLY',
    commercialEvidenceRefs: {
      offerRefs: [OFFER_1],
      priceListRefs: [PLIST_1],
      purchaseOrderRefs: [],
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
    contactRefs: [],
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    completeness: 'PARTIAL',
    version: 1,
    provenance: BASE_PROV,
    unresolvedPolicyInputs: [],
    nonClaims: SUPPLIER_RELATIONSHIP_NON_CLAIMS,
    ...overrides,
  };
}

function makeCustomerRel(
  overrides?: Partial<CustomerRelationshipRecord>,
): CustomerRelationshipRecord {
  return {
    customerRelationshipId: CUST_REL_1,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    customerId: CUST_1,
    customerClass: 'retailer',
    warehouseScope: [WH_1],
    lifecycleStatus: 'active',
    verificationEvidenceRefs: ['cust-ev-1' as PartyIdentityEvidenceId],
    customerPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    completeness: 'PARTIAL',
    version: 1,
    provenance: BASE_PROV,
    unresolvedPolicyInputs: [],
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
    ...overrides,
  };
}

function makeSnapshot(
  overrides?: Partial<CommercialTermSnapshotRecord>,
): CommercialTermSnapshotRecord {
  return {
    snapshotId: SNAP_1,
    profileRefId: PROF_SUP_1,
    tenantId: TENANT_A,
    version: 1,
    snapshotStatus: 'active',
    supersedesSnapshotId: null,
    currencyCode: SUPPORTED_COST_CURRENCY,
    currencyPolicyState: 'SUPPORTED_PKR',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: '2026-12-31' },
    creditTermsEvidence: VALID_CREDIT_TERMS,
    supplierOfferIds: [OFFER_1],
    priceListIds: [PLIST_1],
    p43ChildRefs: {
      productMappingRefs: ['spm-001'],
      preferredDesignationRefs: ['pref-001'],
      moqPackConstraintRefs: ['moq-001'],
      leadTimeCommitmentRefs: ['lt-001'],
      freightChargeEvidenceRefs: ['frt-001'],
      duplicatesP43Authority: false,
    },
    customerTermPlaceholders: [],
    isImmutableHistoricalSnapshot: true,
    isComputedCreditLimit: false,
    isComputedBalance: false,
    isComputedDiscount: false,
    isComputedTaxRate: false,
    isFxConversionPerformed: false,
    provenance: BASE_PROV,
    ...overrides,
  };
}

function makeProfile(
  overrides?: Partial<CommercialProfileRefRecord>,
): CommercialProfileRefRecord {
  const snapshot = overrides?.currentSnapshot ?? makeSnapshot();
  return {
    profileRefId: PROF_SUP_1,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    scope: {
      scopeKind: 'supplier',
      supplierRelationshipId: SUP_REL_1,
      supplierId: SUP_1,
    },
    lifecycleStatus: 'active',
    currencyCode: SUPPORTED_COST_CURRENCY,
    currencyPolicyState: 'SUPPORTED_PKR',
    policyResolutionState: 'POLICY_NOT_REQUIRED_REFERENCE_ONLY',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: '2026-12-31' },
    currentSnapshot: snapshot,
    creditTermsEvidence: VALID_CREDIT_TERMS,
    supplierOfferIds: [OFFER_1],
    priceListIds: [PLIST_1],
    p43ChildRefs: {
      productMappingRefs: ['spm-001'],
      preferredDesignationRefs: ['pref-001'],
      moqPackConstraintRefs: ['moq-001'],
      leadTimeCommitmentRefs: ['lt-001'],
      freightChargeEvidenceRefs: ['frt-001'],
      duplicatesP43Authority: false,
    },
    customerTermPlaceholders: [],
    completeness: 'PARTIAL',
    unresolvedPolicyInputs: [],
    version: 1,
    provenance: BASE_PROV,
    nonClaims: COMMERCIAL_PROFILE_NON_CLAIMS,
    ...overrides,
  };
}

function makeApproval(
  overrides?: Partial<PartyApprovalEvidenceRecord>,
): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'appr-hold-rel-12' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType: 'party_hold_release',
    subjectId: PARTY_1,
    subjectVersion: 1,
    status: 'approved' as PartyApprovalEvidenceRecord['status'],
    approverActorId: ACTOR_APPROVE,
    submitterActorId: ACTOR_SUBMIT,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Independent hold release approved.',
    decidedAtIso: '2026-12-24T06:30:00Z',
    expiresAtIso: '2027-01-24T06:30:00Z',
    payloadHash: 'sha256_comm_prof_12',
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_APPROVE,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['commercial-approver'],
    permissions: [
      PARTY_PROVISIONAL_PERMISSIONS.READ,
      PARTY_PROVISIONAL_PERMISSIONS.WRITE,
      PARTY_PROVISIONAL_PERMISSIONS.ACTIVATE,
      PARTY_PROVISIONAL_PERMISSIONS.REVIEW,
      PARTY_PROVISIONAL_PERMISSIONS.ARCHIVE,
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

test('01. validates Supplier & Customer CommercialProfileRef reusing P4.2/P4.3/P4.4/P5.2-P5.6 authorities and NO_AI parity', () => {
  const supRes = validateCommercialProfileRef(makeProfile(), {
    expectedTenantId: TENANT_A,
    supplierRelationship: makeSupplierRel(),
  });
  assert.equal(supRes.valid, true);
  assert.equal(supRes.contractVersion, COMMERCIAL_PROFILE_CONTRACT_VERSION);
  assert.equal(supRes.nonClaims.rolePermissionMatrixVerified, false);
  assert.equal(supRes.nonClaims.isCreditEngineOrLimitAuthority, false);
  assert.equal(supRes.nonClaims.isFxConversionPerformed, false);
  assert.equal(supRes.nonClaims.duplicatesP4CommercialAuthority, false);
  assert.equal(supRes.nonClaims.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(getDomainManifest(DomainId.CoreDistribution).aiGovernance.level, AiAuthorityLevel.None);

  const placeholder: CustomerTermPlaceholderRecord = {
    placeholderId: asCustomerTermPlaceholderId('c-ph-001'),
    termKind: 'credit_limit_placeholder',
    policyResolutionState: 'UNRESOLVED_POLICY_REQUIRED',
    policyInput: null,
    note: 'Awaiting owner credit-limit policy decision.',
    isComputedOrEnforced: false,
  };
  const custProfile = makeProfile({
    profileRefId: PROF_CUST_1,
    scope: {
      scopeKind: 'customer',
      customerRelationshipId: CUST_REL_1,
      customerId: CUST_1,
    },
    policyResolutionState: 'UNRESOLVED_POLICY_REQUIRED',
    customerTermPlaceholders: [placeholder],
    creditTermsEvidence: null,
    supplierOfferIds: [],
    priceListIds: [],
    currentSnapshot: makeSnapshot({
      profileRefId: PROF_CUST_1,
      customerTermPlaceholders: [placeholder],
      creditTermsEvidence: null,
      supplierOfferIds: [],
      priceListIds: [],
    }),
  });
  const custRes = validateCommercialProfileRef(custProfile, {
    expectedTenantId: TENANT_A,
    customerRelationship: makeCustomerRel(),
  });
  assert.equal(custRes.valid, true);

  // CustomerId remains string-assignable
  const custIdAsString: string = custProfile.scope.scopeKind === 'customer' ? custProfile.scope.customerId : '';
  assert.equal(custIdAsString, CUST_1);
});

test('02. non-PKR currency stays UNRESOLVED_POLICY_REQUIRED (P5-OD-13 / OD-06) and rejects FX/SUPPORTED_PKR claims', () => {
  const nonPkrValid = makeProfile({
    currencyCode: 'USD',
    currencyPolicyState: 'UNRESOLVED_POLICY_REQUIRED',
    policyResolutionState: 'UNRESOLVED_POLICY_REQUIRED',
    currentSnapshot: makeSnapshot({
      currencyCode: 'USD',
      currencyPolicyState: 'UNRESOLVED_POLICY_REQUIRED',
    }),
  });
  const warnRes = validateCommercialProfileRef(nonPkrValid);
  assert.equal(warnRes.valid, true);
  assert.ok(
    warnRes.findings.some(
      (f) =>
        f.code === CommercialProfileErrorCode.NonPkrPolicyUnresolved &&
        f.severity === CommercialProfileSeverity.Warning,
    ),
  );
  const evalRes = evaluateCommercialProfilePolicyStatus(nonPkrValid);
  assert.equal(evalRes.status, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(evalRes.currencyPolicyState, 'UNRESOLVED_POLICY_REQUIRED');
  assert.ok(evalRes.unresolvedTopics.includes('non_pkr_fx_conversion_policy'));
  assert.equal(evalRes.fxConversionAllowed, false);
  assert.equal(evalRes.inventedDefaultsApplied, false);

  const nonPkrBadState = validateCommercialProfileRef(
    makeProfile({
      currencyCode: 'EUR',
      currencyPolicyState: 'SUPPORTED_PKR',
      currentSnapshot: makeSnapshot({ currencyCode: 'EUR', currencyPolicyState: 'SUPPORTED_PKR' }),
    }),
  );
  assert.equal(nonPkrBadState.valid, false);
  assert.ok(
    nonPkrBadState.findings.some(
      (f) =>
        f.code === CommercialProfileErrorCode.NonPkrPolicyUnresolved &&
        f.severity === CommercialProfileSeverity.Error,
    ),
  );

  const fxClaim = validateCommercialProfileRef(
    makeProfile({
      currentSnapshot: makeSnapshot({
        isFxConversionPerformed: true as unknown as false,
      }),
    }),
  );
  assert.equal(fxClaim.valid, false);
  assert.ok(
    fxClaim.findings.some(
      (f) => f.code === CommercialProfileErrorCode.ComputedFinancialClaimForbidden,
    ),
  );
});

test('03. missing policy and customer term placeholders return UNRESOLVED_POLICY_REQUIRED and block invented defaults', () => {
  const placeholder: CustomerTermPlaceholderRecord = {
    placeholderId: asCustomerTermPlaceholderId('c-ph-pay'),
    termKind: 'payment_terms_placeholder',
    policyResolutionState: 'UNRESOLVED_POLICY_REQUIRED',
    policyInput: null,
    note: 'Payment days policy unratified.',
    isComputedOrEnforced: false,
  };
  const badRefOnly = validateCommercialProfileRef(
    makeProfile({
      policyResolutionState: 'POLICY_NOT_REQUIRED_REFERENCE_ONLY',
      customerTermPlaceholders: [placeholder],
      currentSnapshot: makeSnapshot({ customerTermPlaceholders: [placeholder] }),
    }),
  );
  assert.equal(badRefOnly.valid, false);
  assert.ok(
    badRefOnly.findings.some((f) => f.code === CommercialProfileErrorCode.PolicyUnresolved),
  );

  const computedPlaceholder = validateCommercialProfileRef(
    makeProfile({
      policyResolutionState: 'UNRESOLVED_POLICY_REQUIRED',
      customerTermPlaceholders: [
        { ...placeholder, isComputedOrEnforced: true as unknown as false },
      ],
    }),
  );
  assert.equal(computedPlaceholder.valid, false);
  assert.ok(
    computedPlaceholder.findings.some(
      (f) => f.code === CommercialProfileErrorCode.ComputedFinancialClaimForbidden,
    ),
  );

  const evalRes = evaluateCommercialProfilePolicyStatus(
    makeProfile({
      policyResolutionState: 'UNRESOLVED_POLICY_REQUIRED',
      customerTermPlaceholders: [placeholder],
    }),
  );
  assert.equal(evalRes.status, 'UNRESOLVED_POLICY_REQUIRED');
  assert.ok(evalRes.unresolvedTopics.includes('customer_payment_terms_policy'));
});

test('04. rejects overlapping active effective windows & duplicate profileRefId while keeping Supplier/Customer independent', () => {
  const existing = makeProfile();
  const overlap = validateCommercialProfileEffectiveWindowOverlap(
    TENANT_A,
    makeProfile({
      profileRefId: PROF_SUP_2,
      effectiveWindow: { validFrom: '2026-06-01', validUntil: '2027-06-01' },
    }),
    [existing],
  );
  assert.equal(overlap.valid, false);
  assert.equal(overlap.uniquenessScope, 'LOCAL_CALLER_SUPPLIED_ONLY');
  assert.equal(overlap.isDatabaseUnique, false);
  assert.ok(
    overlap.findings.some((f) => f.code === CommercialProfileErrorCode.OverlappingEffectiveWindow),
  );

  const duplicate = validateCommercialProfileEffectiveWindowOverlap(TENANT_A, existing, [existing]);
  assert.equal(duplicate.valid, false);
  assert.ok(
    duplicate.findings.some((f) => f.code === CommercialProfileErrorCode.DuplicateProfileRef),
  );

  const nonOverlap = validateCommercialProfileEffectiveWindowOverlap(
    TENANT_A,
    makeProfile({
      profileRefId: PROF_SUP_2,
      effectiveWindow: { validFrom: '2027-01-01', validUntil: '2027-12-31' },
    }),
    [existing],
  );
  assert.equal(nonOverlap.valid, true);

  // Customer profile on same Party and window does NOT conflict with Supplier profile
  const custIndependent = validateCommercialProfileEffectiveWindowOverlap(
    TENANT_A,
    makeProfile({
      profileRefId: PROF_CUST_1,
      scope: { scopeKind: 'customer', customerRelationshipId: CUST_REL_1, customerId: CUST_1 },
    }),
    [existing],
  );
  assert.equal(custIndependent.valid, true);
});

test('05. enforces historical term snapshot immutability and proper supersedesSnapshotId versioning', () => {
  const prev = makeSnapshot({ snapshotStatus: 'historical_locked' });
  const mutatedInPlace = makeSnapshot({
    snapshotStatus: 'historical_locked',
    creditTermsEvidence: { ...VALID_CREDIT_TERMS, creditDays: 60 },
  });
  const blockInPlace = validateCommercialTermSnapshotImmutability(prev, mutatedInPlace);
  assert.equal(blockInPlace.valid, false);
  assert.ok(
    blockInPlace.findings.some(
      (f) => f.code === CommercialProfileErrorCode.HistoricalSnapshotImmutable,
    ),
  );

  const missingSupersedes = makeSnapshot({
    snapshotId: SNAP_2,
    version: 2,
    supersedesSnapshotId: null,
  });
  const blockChain = validateCommercialTermSnapshotImmutability(prev, missingSupersedes);
  assert.equal(blockChain.valid, false);
  assert.ok(
    blockChain.findings.some((f) => f.code === CommercialProfileErrorCode.InvalidSnapshotChain),
  );

  const validSuccessor = makeSnapshot({
    snapshotId: SNAP_2,
    version: 2,
    supersedesSnapshotId: SNAP_1,
    creditTermsEvidence: { ...VALID_CREDIT_TERMS, creditDays: 45 },
  });
  const okChain = validateCommercialTermSnapshotImmutability(prev, validSuccessor);
  assert.equal(okChain.valid, true);
});

test('06. enforces lifecycle transitions, terminal lock, PARTY_HOLD with bound party_hold_release, SoD, replay, and NO_AI', () => {
  assert.equal(COMMERCIAL_PROFILE_LIFECYCLE_TRANSITIONS.length, 8);
  assert.deepEqual(COMMERCIAL_PROFILE_TERMINAL_STATES, ['superseded', 'archived']);

  const baseReq: CommercialProfileTransitionRequest = {
    currentProfile: makeProfile({ lifecycleStatus: 'draft' }),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    supplierRelationship: makeSupplierRel(),
    customerRelationship: null,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-comm-act-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Approved commercial profile reference activation.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.ACTIVATE,
    submitterActorId: ACTOR_SUBMIT,
    approvalEvidence: null,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  };

  const ok = validateCommercialProfileTransition(baseReq);
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.partyStatusMutated, false);
  assert.equal(ok.value?.relationshipStatusMutated, false);
  assert.equal(ok.value?.p4AuthorityMutated, false);
  assert.equal(ok.value?.isDurableIdempotency, false);
  assert.equal(ok.value?.isPersistedAuditRecord, false);

  const terminal = validateCommercialProfileTransition({
    ...baseReq,
    currentProfile: makeProfile({ lifecycleStatus: 'superseded' }),
  });
  assert.equal(terminal.valid, false);
  assert.ok(
    terminal.findings.some((f) => f.code === CommercialProfileErrorCode.TerminalStateLocked),
  );

  const hold: PartyHoldRestrictionEvidence = {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Compliance review.',
    holdApprovalEvidence: null,
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const holdBlocked = validateCommercialProfileTransition({
    ...baseReq,
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: hold,
  });
  assert.equal(holdBlocked.valid, false);
  assert.ok(
    holdBlocked.findings.some((f) => f.code === CommercialProfileErrorCode.PartyHoldRestricted),
  );

  const holdWrongSubject = validateCommercialProfileTransition({
    ...baseReq,
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: hold,
    approvalEvidence: makeApproval({ subjectId: PARTY_2 }),
  });
  assert.equal(holdWrongSubject.valid, false);
  assert.ok(
    holdWrongSubject.findings.some(
      (f) => f.code === CommercialProfileErrorCode.InvalidApprovalEvidence,
    ),
  );

  const holdPending = validateCommercialProfileTransition({
    ...baseReq,
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: hold,
    approvalEvidence: makeApproval({
      status: 'pending' as PartyApprovalEvidenceRecord['status'],
    }),
  });
  assert.equal(holdPending.valid, false);
  assert.ok(
    holdPending.findings.some((f) => f.code === CommercialProfileErrorCode.PartyHoldRestricted),
  );

  const holdReleased = validateCommercialProfileTransition({
    ...baseReq,
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: hold,
    approvalEvidence: makeApproval(),
  });
  assert.equal(holdReleased.valid, true);

  const sodFail = validateCommercialProfileTransition({
    ...baseReq,
    submitterActorId: ACTOR_APPROVE,
  });
  assert.equal(sodFail.valid, false);
  assert.ok(
    sodFail.findings.some(
      (f) => f.code === CommercialProfileErrorCode.SegregationOfDutiesViolation,
    ),
  );

  const aiDenied = validateCommercialProfileTransition({
    ...baseReq,
    actor: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
  });
  assert.equal(aiDenied.valid, false);
  assert.ok(
    aiDenied.findings.some((f) => f.code === CommercialProfileErrorCode.AiAuthorityForbidden),
  );

  const unverifiedHeader = validateCommercialProfileTransition({
    ...baseReq,
    tenantContext: makeTenantContext({ source: 'header_unverified' }),
  });
  assert.equal(unverifiedHeader.valid, false);
  assert.ok(
    unverifiedHeader.findings.some(
      (f) => f.code === CommercialProfileErrorCode.TenantContextUnverified,
    ),
  );

  const replay = validateCommercialProfileTransition({
    ...baseReq,
    priorSubmittedIdempotencyKeys: ['idem-comm-act-01'],
  });
  assert.equal(replay.valid, false);
  assert.ok(
    replay.findings.some((f) => f.code === CommercialProfileErrorCode.ReplayedTransition),
  );

  const stale = validateCommercialProfileTransition({ ...baseReq, expectedVersion: 9 });
  assert.equal(stale.valid, false);
  assert.ok(stale.findings.some((f) => f.code === CommercialProfileErrorCode.StaleVersion));
});

test('07. rejects cross-tenant, cross-party, duplicate P4.3 claim, PII, prototype pollution, accessors, circular refs, and unknown fields', () => {
  const crossTenant = validateCommercialProfileRef(makeProfile(), { expectedTenantId: TENANT_B });
  assert.equal(crossTenant.valid, false);
  assert.ok(
    crossTenant.findings.some((f) => f.code === CommercialProfileErrorCode.TenantMismatch),
  );

  const crossParty = validateCommercialProfileRef(makeProfile({ partyId: PARTY_2 }), {
    supplierRelationship: makeSupplierRel({ partyId: PARTY_1 }),
  });
  assert.equal(crossParty.valid, false);
  assert.ok(crossParty.findings.some((f) => f.code === CommercialProfileErrorCode.PartyMismatch));

  const dupP43 = validateCommercialProfileRef(
    makeProfile({
      p43ChildRefs: {
        ...makeProfile().p43ChildRefs,
        duplicatesP43Authority: true as unknown as false,
      },
    }),
  );
  assert.equal(dupP43.valid, false);
  assert.ok(
    dupP43.findings.some(
      (f) => f.code === CommercialProfileErrorCode.DuplicateP4AuthorityClaimForbidden,
    ),
  );

  const inventedCredit = validateCommercialProfileRef({
    ...makeProfile(),
    creditLimitPkr: 500000,
  });
  assert.equal(inventedCredit.valid, false);
  assert.ok(
    inventedCredit.findings.some((f) => f.code === CommercialProfileErrorCode.UnknownField),
  );

  const pii = validateCommercialProfileRef({ ...makeProfile(), cnic: '35202-0000000-0' });
  assert.equal(pii.valid, false);
  assert.ok(pii.findings.some((f) => f.code === CommercialProfileErrorCode.DisallowedPiiField));

  const polluted = JSON.parse(
    JSON.stringify(makeProfile()).replace('{', '{"__proto__":{"polluted":true},'),
  );
  const protoRes = validateCommercialProfileRef(polluted);
  assert.equal(protoRes.valid, false);
  assert.ok(
    protoRes.findings.some((f) => f.code === CommercialProfileErrorCode.PrototypePollutionKey),
  );

  const accObj: Record<string, unknown> = { ...makeProfile() };
  Object.defineProperty(accObj, 'currencyCode', {
    get() {
      throw new Error('getter must not execute');
    },
    enumerable: true,
  });
  const accRes = validateCommercialProfileRef(accObj);
  assert.equal(accRes.valid, false);
  assert.ok(
    accRes.findings.some((f) => f.code === CommercialProfileErrorCode.AccessorPropertyForbidden),
  );

  const circular: Record<string, unknown> = { ...makeProfile() };
  circular.self = circular;
  const circRes = validateCommercialProfileRef(circular);
  assert.equal(circRes.valid, false);
  assert.ok(
    circRes.findings.some((f) => f.code === CommercialProfileErrorCode.CircularReference),
  );

  const badProv = validateCommercialProfileRef(
    makeProfile({
      provenance: { ...BASE_PROV, isPersistedAuditRecord: true as unknown as false },
    }),
  );
  assert.equal(badProv.valid, false);
  assert.ok(badProv.findings.some((f) => f.code === CommercialProfileErrorCode.InvalidProvenance));
});
