import assert from 'node:assert/strict';
import test from 'node:test';
import type { CategoryId, ProductId, SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { getDomainManifest } from '../src/shared/domains.ts';
import {
  CONTACT_LIFECYCLE_TRANSITIONS,
  CONTACT_TERMINAL_STATES,
  MAX_CONTACT_CHANNELS,
  PARTY_CONTACT_CONTRACT_VERSION,
  PARTY_CONTACT_NON_CLAIMS,
  PartyContactErrorCode,
  PartyContactSeverity,
  type AssociationLifecycleTransitionRequest,
  type ContactChannelId,
  type ContactChannelRecord,
  type ContactId,
  type ContactLifecycleTransitionRequest,
  type PartyContactAssociationId,
  type PartyContactAssociationRecord,
  type PartyContactRecord,
  type RepresentativeDesignationId,
  type RepresentativeDesignationRecord,
} from '../src/shared/partyContactContracts.ts';
import {
  detectSharedContactChannelSignals,
  normalizeContactChannelValue,
  projectContactDisplaySummary,
  validateAssociationLifecycleTransition,
  validateContactLifecycleTransition,
  validatePartyContactAssociation,
  validatePartyContactAssociationExclusivity,
  validatePartyContactRecord,
  validateRepresentativeDesignation,
} from '../src/shared/partyContactValidators.ts';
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
const CONTACT_1 = 'contact-001' as ContactId;
const CONTACT_2 = 'contact-002' as ContactId;
const ASSOC_PARTY = 'assoc-party-001' as PartyContactAssociationId;
const ASSOC_SUP = 'assoc-sup-001' as PartyContactAssociationId;
const ASSOC_CUST = 'assoc-cust-001' as PartyContactAssociationId;
const WH_1 = 'wh-lhr-1' as WarehouseId;
const ACTOR_SUBMIT = 'actor-submit-1' as ActorId;
const ACTOR_APPROVE = 'actor-approve-2' as ActorId;
const ACTOR_AI = 'actor-ai-bot' as ActorId;

const BASE_PROV = {
  sourceSystem: 'party_contact_intake',
  sourceRefId: 'intake-cnt-01',
  createdBy: ACTOR_SUBMIT,
  createdAtIso: '2026-12-20T09:00:00Z',
  updatedBy: ACTOR_SUBMIT,
  updatedAtIso: '2026-12-24T06:00:00Z',
  isCallerSuppliedUntrusted: true,
  isPersistedAuditRecord: false as const,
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

function makeApproval(
  subjectType: PartyApprovalEvidenceRecord['subjectType'] = 'party_hold_release',
): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'appr-001' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType,
    subjectId: PARTY_1,
    subjectVersion: 1,
    status: 'approved' as PartyApprovalEvidenceRecord['status'],
    approverActorId: ACTOR_APPROVE,
    submitterActorId: ACTOR_SUBMIT,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Approved after independent manual review.',
    decidedAtIso: '2026-12-24T06:30:00Z',
    expiresAtIso: '2027-01-24T06:30:00Z',
    payloadHash: 'sha256_0123456789abcdef',
    isPersistedAuditRecord: false,
  };
}

function makeChannel(overrides?: Partial<ContactChannelRecord>): ContactChannelRecord {
  return {
    channelId: 'ch-phone-1' as ContactChannelId,
    channelType: 'business_phone',
    rawValue: '0300-1234567',
    normalizedValue: normalizeContactChannelValue('business_phone', '0300-1234567', '+92'),
    countryCode: '+92',
    isRecycledOrSharedRisk: false,
    verificationState: 'UNVERIFIED_SUBMITTED',
    verificationEvidenceRef: null,
    conflictNote: null,
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    provenance: BASE_PROV,
    isExternalVerificationPerformed: false,
    isCanonicalIdentity: false,
    isPersonalPii: false,
    ...overrides,
  };
}

function makeContact(overrides?: Partial<PartyContactRecord>): PartyContactRecord {
  return {
    contactId: CONTACT_1,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    displayNameEn: 'Procurement Desk',
    displayNameUr: 'خریداری ڈیسک',
    textDirection: 'ltr',
    departmentLabel: 'Supply Chain',
    roleTitle: 'Coordinator',
    identityClaimStatus: 'DECLARED_UNVERIFIED',
    isSeparateLegalParty: false,
    isPersonalPii: false,
    channels: [
      makeChannel(),
      makeChannel({
        channelId: 'ch-email-1' as ContactChannelId,
        channelType: 'business_email',
        rawValue: 'Orders@IndusTrade.pk',
        normalizedValue: normalizeContactChannelValue('business_email', 'Orders@IndusTrade.pk', null),
        countryCode: null,
        verificationState: 'MANUALLY_REVIEWED_INTERNAL',
        verificationEvidenceRef: 'ev-email-01',
      }),
    ],
    lifecycleStatus: 'active',
    version: 1,
    completeness: 'PARTIAL',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    provenance: BASE_PROV,
    unresolvedPolicyInputs: [],
    nonClaims: PARTY_CONTACT_NON_CLAIMS,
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
    lifecycleStatus: SupplierLifecycleStatus.Suspended,
    verificationStatus: SupplierVerificationStatus.PendingManualReview,
    verificationEvidenceRefs: ['sup-ev-1' as PartyIdentityEvidenceId],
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
      completeness: 'PARTIAL',
      verificationStatus: 'UNVERIFIED_REFERENCE_ONLY',
      duplicatesP4Authority: false,
      isVerifiedByReferenceAlone: false,
    },
    contactRefs: [],
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    completeness: 'PARTIAL',
    version: 2,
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
    version: 2,
    provenance: BASE_PROV,
    unresolvedPolicyInputs: [],
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
    ...overrides,
  };
}

function makeAssociation(
  overrides?: Partial<PartyContactAssociationRecord>,
): PartyContactAssociationRecord {
  return {
    associationId: ASSOC_PARTY,
    tenantId: TENANT_A,
    contactId: CONTACT_1,
    partyId: PARTY_1,
    scope: { scopeKind: 'party', supplierRelationshipId: null, customerRelationshipId: null },
    partyLocationRef: null,
    roleScope: 'general_party',
    isPrimary: true,
    lifecycleStatus: 'active',
    version: 1,
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    provenance: BASE_PROV,
    grantsRelationshipAuthorizationByDefault: false,
    nonClaims: PARTY_CONTACT_NON_CLAIMS,
    ...overrides,
  };
}

function makeDesignation(
  overrides?: Partial<RepresentativeDesignationRecord>,
): RepresentativeDesignationRecord {
  return {
    designationId: 'desig-001' as RepresentativeDesignationId,
    tenantId: TENANT_A,
    contactId: CONTACT_1,
    partyId: PARTY_1,
    associationId: ASSOC_SUP,
    scopeKind: 'supplier',
    designationType: 'procurement_representative',
    authorizationStatus: 'INTERNALLY_DOCUMENTED',
    authorizationEvidenceRef: 'auth-letter-09',
    approvalEvidence: null,
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    lifecycleStatus: 'active',
    version: 1,
    grantsLegalSigningAuthority: false,
    grantsPurchaseApprovalAuthority: false,
    grantsPaymentAuthority: false,
    grantsFinancialDataAccess: false,
    grantsRecordModificationAuthority: false,
    isExternalDelegationVerified: false,
    provenance: BASE_PROV,
    nonClaims: PARTY_CONTACT_NON_CLAIMS,
    ...overrides,
  };
}

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_APPROVE,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['party-manager'],
    permissions: [PARTY_PROVISIONAL_PERMISSIONS.WRITE],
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
// 1-2. Valid Party contact creation & stable identity + redacted summary
// ---------------------------------------------------------------------------
test('01-02. validates PartyContactRecord linked to P5.2 PartyId and projects redacted display summary', () => {
  const contact = makeContact();
  const res = validatePartyContactRecord(contact, {
    expectedTenantId: TENANT_A,
    partyRecord: makeParty(),
  });
  assert.equal(res.valid, true);
  assert.equal(res.contractVersion, PARTY_CONTACT_CONTRACT_VERSION);
  assert.equal(res.value?.isSeparateLegalParty, false);
  assert.equal(res.value?.isPersonalPii, false);

  const summary = projectContactDisplaySummary(contact);
  assert.equal(summary.containsRawChannelValues, false);
  assert.equal(summary.containsVerificationEvidenceRefs, false);
  assert.equal(summary.channels[0].maskedLabel, '***4567');
  assert.equal(summary.channels[1].maskedLabel, 'O***@IndusTrade.pk');
});

// ---------------------------------------------------------------------------
// 3-6. Party, Supplier, and Customer scoped associations (independent scopes)
// ---------------------------------------------------------------------------
test('03-06. validates Party, Supplier, and Customer scopes independently without cross-removal or contagion', () => {
  const contact = makeContact();
  const supRel = makeSupplierRel();
  const custRel = makeCustomerRel();

  const partyAssoc = makeAssociation();
  const supAssoc = makeAssociation({
    associationId: ASSOC_SUP,
    scope: {
      scopeKind: 'supplier',
      supplierRelationshipId: SUP_REL_1,
      customerRelationshipId: null,
    },
    roleScope: 'supplier_procurement',
  });
  const custAssoc = makeAssociation({
    associationId: ASSOC_CUST,
    scope: {
      scopeKind: 'customer',
      supplierRelationshipId: null,
      customerRelationshipId: CUST_REL_1,
    },
    roleScope: 'customer_sales',
  });

  assert.equal(validatePartyContactAssociation(partyAssoc, { expectedTenantId: TENANT_A, contactRecord: contact }).valid, true);
  assert.equal(validatePartyContactAssociation(supAssoc, { expectedTenantId: TENANT_A, contactRecord: contact, supplierRelationship: supRel }).valid, true);
  assert.equal(validatePartyContactAssociation(custAssoc, { expectedTenantId: TENANT_A, contactRecord: contact, customerRelationship: custRel }).valid, true);

  // Ending Supplier association never mutates Customer association, Supplier, Customer, or Party
  const endReq: AssociationLifecycleTransitionRequest = {
    currentAssociation: supAssoc,
    contactRecord: contact,
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    supplierRelationship: supRel,
    customerRelationship: null,
    targetStatus: 'ended',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-assoc-end-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Procurement coordinator rotated to another desk.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  };
  const endRes = validateAssociationLifecycleTransition(endReq);
  assert.equal(endRes.valid, true);
  assert.equal(endRes.value?.siblingAssociationsMutated, false);
  assert.equal(endRes.value?.partyStatusMutated, false);
  assert.equal(endRes.value?.supplierRelationshipMutated, false);
  assert.equal(endRes.value?.customerRelationshipMutated, false);
  assert.equal(custAssoc.lifecycleStatus, 'active');
});

// ---------------------------------------------------------------------------
// 7-9. Cross-tenant, cross-Party, and unauthorized scope expansion rejection
// ---------------------------------------------------------------------------
test('07-09. rejects cross-tenant, cross-Party, and unauthorized scope expansion', () => {
  const crossTenant = validatePartyContactAssociation(makeAssociation(), {
    expectedTenantId: TENANT_B,
  });
  assert.equal(crossTenant.valid, false);
  assert.ok(crossTenant.findings.some((f) => f.code === PartyContactErrorCode.TenantMismatch));

  const crossParty = validatePartyContactAssociation(
    makeAssociation({ partyId: PARTY_2 }),
    { contactRecord: makeContact({ partyId: PARTY_1 }) },
  );
  assert.equal(crossParty.valid, false);
  assert.ok(
    crossParty.findings.some((f) => f.code === PartyContactErrorCode.CrossPartyAssociationForbidden),
  );

  const scopeExpansion = validatePartyContactAssociation(
    makeAssociation({
      scope: {
        scopeKind: 'party',
        supplierRelationshipId: SUP_REL_1,
        customerRelationshipId: null,
      } as unknown as PartyContactAssociationRecord['scope'],
    }),
  );
  assert.equal(scopeExpansion.valid, false);
  assert.ok(
    scopeExpansion.findings.some((f) => f.code === PartyContactErrorCode.UnauthorizedScopeExpansion),
  );
});

// ---------------------------------------------------------------------------
// 10-11. Representative designation & zero implied legal/financial authority
// ---------------------------------------------------------------------------
test('10-11. validates representative designation and forbids legal/purchase/payment/financial authority claims', () => {
  const supAssoc = makeAssociation({
    associationId: ASSOC_SUP,
    scope: {
      scopeKind: 'supplier',
      supplierRelationshipId: SUP_REL_1,
      customerRelationshipId: null,
    },
    roleScope: 'supplier_procurement',
  });
  assert.equal(
    validateRepresentativeDesignation(makeDesignation(), {
      expectedTenantId: TENANT_A,
      associationRecord: supAssoc,
    }).valid,
    true,
  );

  const badType = validateRepresentativeDesignation({
    ...makeDesignation(),
    designationType: 'ceo_power_of_attorney',
  });
  assert.equal(badType.valid, false);
  assert.ok(
    badType.findings.some((f) => f.code === PartyContactErrorCode.InvalidRepresentativeDesignation),
  );

  const missingEv = validateRepresentativeDesignation(
    makeDesignation({ authorizationEvidenceRef: null }),
  );
  assert.equal(missingEv.valid, false);
  assert.ok(
    missingEv.findings.some((f) => f.code === PartyContactErrorCode.MissingRequiredEvidence),
  );

  const forgedAuthority = validateRepresentativeDesignation({
    ...makeDesignation(),
    grantsPurchaseApprovalAuthority: true,
    grantsPaymentAuthority: true,
  });
  assert.equal(forgedAuthority.valid, false);
  assert.ok(
    forgedAuthority.findings.some(
      (f) => f.code === PartyContactErrorCode.RepresentativeAuthorityClaimForbidden,
    ),
  );

  const scopeEscalation = validateRepresentativeDesignation(
    makeDesignation({ scopeKind: 'customer' }),
    { associationRecord: supAssoc },
  );
  assert.equal(scopeEscalation.valid, false);
  assert.ok(
    scopeEscalation.findings.some(
      (f) => f.code === PartyContactErrorCode.UnauthorizedScopeExpansion,
    ),
  );
});

// ---------------------------------------------------------------------------
// 12. Primary-contact exclusivity conflict (P5R-F13)
// ---------------------------------------------------------------------------
test('12. rejects duplicate active isPrimary in same scope/window while allowing distinct roleScope or non-overlapping window', () => {
  const existing = makeAssociation();
  const conflict = validatePartyContactAssociationExclusivity(
    TENANT_A,
    makeAssociation({ associationId: 'assoc-2' as PartyContactAssociationId, contactId: CONTACT_2 }),
    [existing],
  );
  assert.equal(conflict.valid, false);
  assert.equal(conflict.uniquenessScope, 'LOCAL_CALLER_SUPPLIED_ONLY');
  assert.equal(conflict.isDatabaseUnique, false);
  assert.ok(
    conflict.findings.some((f) => f.code === PartyContactErrorCode.PrimaryContactConflict),
  );

  const differentRole = validatePartyContactAssociationExclusivity(
    TENANT_A,
    makeAssociation({
      associationId: 'assoc-3' as PartyContactAssociationId,
      contactId: CONTACT_2,
      roleScope: 'finance_billing',
    }),
    [existing],
  );
  assert.equal(differentRole.valid, true);

  const nonOverlapping = validatePartyContactAssociationExclusivity(
    TENANT_A,
    makeAssociation({
      associationId: 'assoc-4' as PartyContactAssociationId,
      contactId: CONTACT_2,
      effectiveWindow: { validFrom: '2025-01-01', validUntil: '2025-12-31' },
    }),
    [existing],
  );
  assert.equal(nonOverlapping.valid, true);
});

// ---------------------------------------------------------------------------
// 13-15. Channel verification, explicit countryCode, shared/recycled & conflicts
// ---------------------------------------------------------------------------
test('13-15. enforces channel verification, explicit countryCode, recycled warning, shared-channel non-merge, and conflicts', () => {
  const badCountry = validatePartyContactRecord(
    makeContact({ channels: [makeChannel({ countryCode: 'PK' })] }),
  );
  assert.equal(badCountry.valid, false);
  assert.ok(badCountry.findings.some((f) => f.code === PartyContactErrorCode.InvalidCountryCode));

  const badEmailVerified = validatePartyContactRecord(
    makeContact({
      channels: [
        makeChannel({
          channelType: 'business_email',
          rawValue: 'not-an-email',
          normalizedValue: 'not-an-email',
          countryCode: null,
          verificationState: 'MANUALLY_REVIEWED_INTERNAL',
          verificationEvidenceRef: 'ev-1',
        }),
      ],
    }),
  );
  assert.equal(badEmailVerified.valid, false);
  assert.ok(
    badEmailVerified.findings.some((f) => f.code === PartyContactErrorCode.InvalidVerificationClaim),
  );

  const recycledWarn = validatePartyContactRecord(
    makeContact({ channels: [makeChannel({ isRecycledOrSharedRisk: true })] }),
  );
  assert.equal(recycledWarn.valid, true);
  assert.ok(
    recycledWarn.findings.some(
      (f) =>
        f.code === PartyContactErrorCode.RecycledOrSharedChannelRisk &&
        f.severity === PartyContactSeverity.Warning,
    ),
  );

  const conflictedWarn = validatePartyContactRecord(
    makeContact({ channels: [makeChannel({ verificationState: 'CONFLICTED', conflictNote: 'Two owners claimed number.' })] }),
  );
  assert.equal(conflictedWarn.valid, true);
  assert.ok(
    conflictedWarn.findings.some(
      (f) =>
        f.code === PartyContactErrorCode.EvidenceConflicted &&
        f.severity === PartyContactSeverity.Warning,
    ),
  );

  // Duplicate normalized phone detected WITHOUT merging or inferring identity
  const shared = detectSharedContactChannelSignals(
    TENANT_A,
    {
      channelType: 'business_phone',
      normalizedValue: normalizeContactChannelValue('business_phone', '0300-1234567', '+92'),
    },
    [makeContact({ contactId: CONTACT_1 }), makeContact({ contactId: CONTACT_2, partyId: PARTY_2 })],
  );
  assert.equal(shared.sharedChannelDetected, true);
  assert.equal(shared.autoMergePerformed, false);
  assert.equal(shared.identityInferred, false);
  assert.deepEqual(shared.matchingContactIds, [CONTACT_1, CONTACT_2]);
});

// ---------------------------------------------------------------------------
// 16-17. PARTY_HOLD restrictions & Supplier/Customer lifecycle independence
// ---------------------------------------------------------------------------
test('16-17. enforces PARTY_HOLD on reactivation and keeps contact lifecycle independent from Supplier/Customer', () => {
  const hold: PartyHoldRestrictionEvidence = {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Compliance review.',
    holdApprovalEvidence: makeApproval('party_hold'),
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const endedContact = makeContact({ lifecycleStatus: 'ended' });
  const req: ContactLifecycleTransitionRequest = {
    currentContact: endedContact,
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: hold,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-cnt-react-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Reactivate contact.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  };

  const blocked = validateContactLifecycleTransition(req);
  assert.equal(blocked.valid, false);
  assert.ok(blocked.findings.some((f) => f.code === PartyContactErrorCode.PartyHoldRestricted));

  const released = validateContactLifecycleTransition({
    ...req,
    partyHoldEvidence: { ...hold, releaseApprovalEvidence: makeApproval('party_hold_release') },
  });
  assert.equal(released.valid, true);
  assert.equal(released.value?.supplierRelationshipMutated, false);
  assert.equal(released.value?.customerRelationshipMutated, false);
  assert.equal(released.value?.partyStatusMutated, false);
});

// ---------------------------------------------------------------------------
// 18-21. Stale version, terminal lock, provenance, AI denial & NO_AI parity
// ---------------------------------------------------------------------------
test('18-21. rejects stale version, terminal archived->*, forged audit provenance, header_unverified, and AI actors under NO_AI', () => {
  assert.equal(CONTACT_LIFECYCLE_TRANSITIONS.length, 4);
  assert.deepEqual(CONTACT_TERMINAL_STATES, ['archived']);
  assert.equal(getDomainManifest(DomainId.CoreDistribution).aiGovernance.level, AiAuthorityLevel.None);
  assert.equal(PARTY_CONTACT_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(PARTY_CONTACT_NON_CLAIMS.rolePermissionMatrixVerified, false);

  const stale = validateContactLifecycleTransition({
    currentContact: makeContact(),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    targetStatus: 'ended',
    expectedVersion: 9,
    nextVersion: 2,
    idempotencyKey: 'idem-stale-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'End contact.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  });
  assert.equal(stale.valid, false);
  assert.ok(stale.findings.some((f) => f.code === PartyContactErrorCode.StaleVersion));

  const archived = validateContactLifecycleTransition({
    currentContact: makeContact({ lifecycleStatus: 'archived' }),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-arch-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Reopen archived contact.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  });
  assert.equal(archived.valid, false);
  assert.ok(archived.findings.some((f) => f.code === PartyContactErrorCode.TerminalStateLocked));

  const aiAttempt = validateContactLifecycleTransition({
    currentContact: makeContact(),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    targetStatus: 'ended',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-ai-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'AI ending contact.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    tenantContext: makeTenantContext(),
  });
  assert.equal(aiAttempt.valid, false);
  assert.ok(aiAttempt.findings.some((f) => f.code === PartyContactErrorCode.AiAuthorityForbidden));

  const forgedProv = validatePartyContactRecord({
    ...makeContact(),
    provenance: { ...BASE_PROV, isPersistedAuditRecord: true },
  });
  assert.equal(forgedProv.valid, false);
  assert.ok(forgedProv.findings.some((f) => f.code === PartyContactErrorCode.InvalidProvenance));
});

// ---------------------------------------------------------------------------
// 22-24. Malformed, oversized, PII, prototype-pollution & archived contact guard
// ---------------------------------------------------------------------------
test('22-24. rejects prototype pollution, PII, unknown fields, accessors, oversized channels, and archived contact activation', () => {
  const protoRes = validatePartyContactRecord(JSON.parse('{"__proto__": {"polluted": true}}'));
  assert.equal(protoRes.valid, false);
  assert.ok(
    protoRes.findings.some((f) => f.code === PartyContactErrorCode.PrototypePollutionKey),
  );

  const piiRes = validatePartyContactRecord({
    ...makeContact(),
    personalPhone: '03009998888',
  });
  assert.equal(piiRes.valid, false);
  assert.ok(piiRes.findings.some((f) => f.code === PartyContactErrorCode.DisallowedPiiField));

  const oversized = validatePartyContactRecord({
    ...makeContact(),
    channels: Array.from({ length: MAX_CONTACT_CHANNELS + 1 }, (_, i) =>
      makeChannel({ channelId: `ch-${i}` as ContactChannelId }),
    ),
  });
  assert.equal(oversized.valid, false);
  assert.ok(oversized.findings.some((f) => f.code === PartyContactErrorCode.CollectionLimitExceeded));

  const accessorObj: Record<string, unknown> = {};
  Object.defineProperty(accessorObj, 'contactId', {
    enumerable: true,
    get() {
      throw new Error('must not execute getter');
    },
  });
  const accRes = validatePartyContactRecord(accessorObj);
  assert.equal(accRes.valid, false);
  assert.ok(
    accRes.findings.some((f) => f.code === PartyContactErrorCode.AccessorPropertyForbidden),
  );

  // Activating association for an archived contact is blocked
  const assocOnArchived = validateAssociationLifecycleTransition({
    currentAssociation: makeAssociation({ lifecycleStatus: 'ended' }),
    contactRecord: makeContact({ lifecycleStatus: 'archived' }),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    supplierRelationship: null,
    customerRelationship: null,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-assoc-arch-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Attempt reactivate on archived contact.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  });
  assert.equal(assocOnArchived.valid, false);
  assert.ok(
    assocOnArchived.findings.some((f) => f.code === PartyContactErrorCode.TerminalStateLocked),
  );
});

// ---------------------------------------------------------------------------
// 25. WSB-F01 remediation: party_hold_release status & subjectId bindings
// ---------------------------------------------------------------------------
test('25. WSB-F01: rejects pending, rejected, and wrong-subjectId party_hold_release approvals under PARTY_HOLD', () => {
  const hold: PartyHoldRestrictionEvidence = {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Compliance review.',
    holdApprovalEvidence: makeApproval('party_hold'),
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const baseReq: ContactLifecycleTransitionRequest = {
    currentContact: makeContact({ lifecycleStatus: 'ended' }),
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: hold,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-cnt-wsbf01-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Attempt reactivation with invalid release approval.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  };

  const pendingRelease = validateContactLifecycleTransition({
    ...baseReq,
    partyHoldEvidence: {
      ...hold,
      releaseApprovalEvidence: {
        ...makeApproval('party_hold_release'),
        status: 'pending' as PartyApprovalEvidenceRecord['status'],
      },
    },
  });
  assert.equal(pendingRelease.valid, false);
  assert.ok(pendingRelease.findings.some((f) => f.code === PartyContactErrorCode.PartyHoldRestricted));

  const rejectedRelease = validateContactLifecycleTransition({
    ...baseReq,
    partyHoldEvidence: {
      ...hold,
      releaseApprovalEvidence: {
        ...makeApproval('party_hold_release'),
        status: 'rejected' as PartyApprovalEvidenceRecord['status'],
      },
    },
  });
  assert.equal(rejectedRelease.valid, false);
  assert.ok(rejectedRelease.findings.some((f) => f.code === PartyContactErrorCode.PartyHoldRestricted));

  const wrongSubjectRelease = validateContactLifecycleTransition({
    ...baseReq,
    partyHoldEvidence: {
      ...hold,
      releaseApprovalEvidence: {
        ...makeApproval('party_hold_release'),
        subjectId: PARTY_2,
      },
    },
  });
  assert.equal(wrongSubjectRelease.valid, false);
  assert.ok(wrongSubjectRelease.findings.some((f) => f.code === PartyContactErrorCode.PartyHoldRestricted));

  const assocWrongSubject = validateAssociationLifecycleTransition({
    currentAssociation: makeAssociation({ lifecycleStatus: 'ended' }),
    contactRecord: makeContact(),
    partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
    partyHoldEvidence: {
      ...hold,
      releaseApprovalEvidence: {
        ...makeApproval('party_hold_release'),
        subjectId: PARTY_2,
      },
    },
    supplierRelationship: null,
    customerRelationship: null,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-assoc-wsbf01-01',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Attempt association reactivation with wrong-subject hold release.',
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.WRITE,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    tenantContext: makeTenantContext(),
  });
  assert.equal(assocWrongSubject.valid, false);
  assert.ok(assocWrongSubject.findings.some((f) => f.code === PartyContactErrorCode.PartyHoldRestricted));
});

// ---------------------------------------------------------------------------
// 26. WSB-V2-OBS-02 remediation: designation.approvalEvidence status & subjectId binding
// ---------------------------------------------------------------------------
test('26. WSB-V2-OBS-02: designation.approvalEvidence allows null or approved party-bound evidence, rejects pending/rejected/wrong-subjectId', () => {
  const supAssoc = makeAssociation({
    associationId: ASSOC_SUP,
    scope: {
      scopeKind: 'supplier',
      supplierRelationshipId: SUP_REL_1,
      customerRelationshipId: null,
    },
    roleScope: 'supplier_procurement',
  });
  const opts = {
    associationRecord: supAssoc,
    expectedTenantId: TENANT_A,
    referenceTimeIso: '2026-12-24T07:00:00Z',
  };

  // Null approvalEvidence remains valid
  const withNull = validateRepresentativeDesignation(
    makeDesignation({ approvalEvidence: null }),
    opts,
  );
  assert.equal(withNull.valid, true);

  // Approved approvalEvidence bound to designation partyId is valid
  const withApproved = validateRepresentativeDesignation(
    makeDesignation({
      approvalEvidence: {
        ...makeApproval('party_verification'),
        subjectId: PARTY_1,
        status: 'approved' as PartyApprovalEvidenceRecord['status'],
      },
    }),
    opts,
  );
  assert.equal(withApproved.valid, true);

  // Pending, rejected, and wrong-subjectId evidence must fail closed with InvalidApprovalEvidence
  const invalidApprovals = [
    {
      label: 'pending',
      ev: {
        ...makeApproval('party_verification'),
        subjectId: PARTY_1,
        status: 'pending' as PartyApprovalEvidenceRecord['status'],
      },
    },
    {
      label: 'rejected',
      ev: {
        ...makeApproval('party_verification'),
        subjectId: PARTY_1,
        status: 'rejected' as PartyApprovalEvidenceRecord['status'],
      },
    },
    {
      label: 'wrong partyId',
      ev: {
        ...makeApproval('party_verification'),
        subjectId: PARTY_2,
        status: 'approved' as PartyApprovalEvidenceRecord['status'],
      },
    },
    {
      label: 'designationId instead of partyId',
      ev: {
        ...makeApproval('party_verification'),
        subjectId: 'desig-001',
        status: 'approved' as PartyApprovalEvidenceRecord['status'],
      },
    },
  ];
  for (const tc of invalidApprovals) {
    const res = validateRepresentativeDesignation(
      makeDesignation({ approvalEvidence: tc.ev }),
      opts,
    );
    assert.equal(res.valid, false, `Expected invalid for ${tc.label}`);
    assert.ok(
      res.findings.some((f) => f.code === PartyContactErrorCode.InvalidApprovalEvidence),
      `Expected InvalidApprovalEvidence for ${tc.label}`,
    );
  }
});


