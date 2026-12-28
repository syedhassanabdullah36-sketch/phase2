import assert from 'node:assert/strict';
import test from 'node:test';
import type { VanLoadDemandInput } from '../server/modules/core-distribution/inventory/vanLoadPlanningEngine.ts';
import type { DeliveryOutcomeInput } from '../server/modules/core-distribution/inventory/vehicleStockReturnsOffline.ts';
import type { CategoryId, ProductId, SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { getDomainManifest } from '../src/shared/domains.ts';
import {
  CUSTOMER_LIFECYCLE_TRANSITIONS as P56_TRANSITIONS,
  CUSTOMER_PROVISIONAL_PERMISSIONS as P56_PERMS,
  CUSTOMER_RELATIONSHIP_CONTRACT_VERSION,
  CUSTOMER_RELATIONSHIP_PROFILE_NON_CLAIMS,
  CUSTOMER_SEGMENTS,
  CUSTOMER_TERMINAL_STATES as P56_TERMINALS,
  CustomerRelationshipErrorCode,
  CustomerRelationshipSeverity,
  MAX_CUST_OPERATIONAL_REFS,
  type CustomerRelationshipId,
  type CustomerRelationshipProfileRecord,
  type CustomerRelationshipRecord,
  type CustomerRelationshipTransitionRequest,
} from '../src/shared/customerRelationshipContracts.ts';
import {
  isValidCustomerSegment,
  validateCustomerRelationshipProfile,
  validateCustomerRelationshipProfileTransition,
  validateCustomerRelationshipUniqueness,
} from '../src/shared/customerRelationshipValidators.ts';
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
import {
  CUSTOMER_LIFECYCLE_TRANSITIONS as P54_TRANSITIONS,
  CUSTOMER_PROVISIONAL_PERMISSIONS as P54_PERMS,
  CUSTOMER_TERMINAL_STATES as P54_TERMINALS,
  RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
} from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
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
const CUST_2 = 'cust-002' as CustomerId;
const WH_1 = 'wh-lahore-1' as WarehouseId;
const WH_2 = 'wh-karachi-1' as WarehouseId;
const ACTOR_SUBMIT = 'actor-submit-1' as ActorId;
const ACTOR_APPROVE = 'actor-approve-2' as ActorId;
const ACTOR_AI = 'actor-ai-bot' as ActorId;

function makeParty(overrides?: Partial<PartyIdentityRecord>): PartyIdentityRecord {
  return {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyKind: 'legal_entity',
    legalName: 'Ravi Retail Enterprises (Pvt.) Ltd.',
    displayNameEn: 'Ravi Retail',
    displayNameUr: 'راوی ریٹیل',
    tradingNameEn: 'Ravi Mart',
    tradingNameUr: null,
    parentPartyId: null,
    lifecycleStatus: 'active',
    version: 2,
    aliases: [],
    externalIdentifiers: [],
    identityEvidence: [],
    linkedRoleRefs: [
      {
        linkId: 'link-cust-1' as PartyRoleLinkId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        roleKind: 'customer',
        customerId: CUST_1,
        isRelationshipLifecycleAuthority: false,
      },
      {
        linkId: 'link-sup-1' as PartyRoleLinkId,
        tenantId: TENANT_A,
        partyId: PARTY_1,
        roleKind: 'supplier',
        supplierId: SUP_1,
        isRelationshipLifecycleAuthority: false,
      },
    ],
    completeness: 'PARTIAL',
    completenessReasonCode: 'EVIDENCE_UNVERIFIED_ONLY',
    unresolvedPolicyInputs: [],
    provenance: {
      sourceSystem: 'party_intake',
      sourceRefId: 'intake-001',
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
  subjectType: PartyApprovalEvidenceRecord['subjectType'] = 'customer_relationship_lifecycle',
  overrides?: Partial<PartyApprovalEvidenceRecord>,
): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'appr-cust-001' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType,
    subjectId: 'cust-rel-001',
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
    ...overrides,
  };
}

function makeCustomerRel(
  overrides?: Partial<CustomerRelationshipRecord>,
): CustomerRelationshipRecord {
  return {
    customerRelationshipId: 'cust-rel-001' as CustomerRelationshipId,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    customerId: CUST_1,
    customerClass: 'retailer',
    warehouseScope: [WH_1],
    lifecycleStatus: 'pending_review',
    verificationEvidenceRefs: ['cust-ev-001' as PartyIdentityEvidenceId],
    customerPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    completeness: 'PARTIAL',
    version: 1,
    provenance: {
      sourceSystem: 'customer_onboarding',
      sourceRefId: 'cust-onb-001',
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
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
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
      rationale: 'Lahore hub supplier.',
      effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
      approvalEvidence: makeApproval('supplier_relationship_lifecycle'),
      isAutomatedRanking: false,
      isPerformanceProof: false,
      isQualityProof: false,
      isAuthorizationProof: false,
    },
    lifecycleStatus: SupplierLifecycleStatus.Suspended,
    verificationStatus: SupplierVerificationStatus.PendingManualReview,
    verificationEvidenceRefs: ['sup-ev-001' as PartyIdentityEvidenceId],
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
    provenance: {
      sourceSystem: 'supplier_onboarding',
      sourceRefId: 'sup-onb-001',
      createdBy: ACTOR_SUBMIT,
      createdAtIso: '2026-12-20T09:00:00Z',
      updatedBy: ACTOR_APPROVE,
      updatedAtIso: '2026-12-24T06:00:00Z',
      isCallerSuppliedUntrusted: true,
      isPersistedAuditRecord: false,
    },
    unresolvedPolicyInputs: [],
    nonClaims: SUPPLIER_RELATIONSHIP_NON_CLAIMS,
    ...overrides,
  };
}

function makeProfile(
  overrides?: Partial<CustomerRelationshipProfileRecord>,
): CustomerRelationshipProfileRecord {
  return {
    relationship: makeCustomerRel(),
    segment: 'general_trade',
    metadata: {
      displayLabelEn: 'Ravi Mart (Gulberg)',
      displayLabelUr: 'راوی مارٹ (گلبرگ)',
      textDirection: 'ltr',
      territoryCodeRef: 'TER-LHR-01',
      routeCodeRef: 'RTE-LHR-A4',
      onboardingChannelRef: 'field_sales_intake',
      isAutomatedSegmentation: false,
      isCreditTier: false,
      isPaymentRiskTier: false,
    },
    businessDeclarations: [
      {
        declarationId: 'decl-001',
        declarationType: 'trade_style',
        declaredValue: 'General grocery & FMCG retailer',
        verificationState: 'UNVERIFIED_SUBMITTED',
        provenance: {
          sourceSystem: 'customer_onboarding',
          sourceRefId: 'decl-src-01',
          createdBy: ACTOR_SUBMIT,
          createdAtIso: '2026-12-24T06:00:00Z',
          updatedBy: ACTOR_SUBMIT,
          updatedAtIso: '2026-12-24T06:00:00Z',
          isCallerSuppliedUntrusted: true,
          isPersistedAuditRecord: false,
        },
        isExternalAuthorityVerified: false,
        isIdentityInferenceSource: false,
      },
    ],
    evidenceEntries: [
      {
        evidenceId: 'cust-ev-001' as PartyIdentityEvidenceId,
        evidenceCategory: 'manual_review_evidence',
        roleScope: 'customer',
        verificationState: 'MANUALLY_REVIEWED_INTERNAL',
        submittedAtIso: '2026-12-24T06:00:00Z',
        expiresAtIso: '2027-06-24T06:00:00Z',
        isCrossRoleShared: false,
        isExternalAuthorityVerified: false,
      },
    ],
    operationalRefs: {
      salesOrderRefs: ['so-1001'],
      vanLoadRefs: ['vl-2001'],
      deliveryOutcomeRefs: ['do-3001'],
      returnRefs: ['ret-4001'],
      claimRefs: [],
      activityRefs: ['act-5001'],
      crmInteractionRefs: ['crm-6001'],
      outletRefs: ['out-7001'],
      completeness: 'PARTIAL',
      verificationStatus: 'UNVERIFIED_REFERENCE_ONLY',
      duplicatesSalesOrCreditAuthority: false,
      duplicatesDeliveryOrStockAuthority: false,
      isVerifiedByReferenceAlone: false,
    },
    policyInputs: [
      {
        decisionId: 'P5-OD-04',
        resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
        value: null,
        signOffEvidenceRef: null,
        isRatifiedByOwner: false,
      },
    ],
    nonClaims: CUSTOMER_RELATIONSHIP_PROFILE_NON_CLAIMS,
    ...overrides,
  };
}

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_APPROVE,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['customer-manager'],
    permissions: Object.values(P56_PERMS),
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

function makeWarehouseGrant(
  allowed: WarehouseId[] = [WH_1],
  tenantId: TenantId = TENANT_A,
): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: allowed,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makeTransitionReq(
  overrides?: Partial<CustomerRelationshipTransitionRequest>,
): CustomerRelationshipTransitionRequest {
  return {
    currentRecord: makeCustomerRel(),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-cust-p56-001',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Manual review passed for customer onboarding.',
    providedEvidence: ['manual_review_evidence', 'approval_evidence'],
    approvalEvidence: makeApproval('customer_relationship_lifecycle'),
    openTransactionEvidence: null,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makePrincipal(),
    submitterActorId: ACTOR_SUBMIT,
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeWarehouseGrant([WH_1]),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Valid Customer relationship profile linked to canonical Party
// ---------------------------------------------------------------------------
test('01. validates CustomerRelationshipProfileRecord linked to canonical P5.2 Party', () => {
  const res = validateCustomerRelationshipProfile(makeProfile(), {
    expectedTenantId: TENANT_A,
    partyRecord: makeParty(),
    referenceTimeIso: '2026-12-24T07:00:00Z',
  });
  assert.equal(res.valid, true);
  assert.equal(res.contractVersion, CUSTOMER_RELATIONSHIP_CONTRACT_VERSION);
  assert.equal(res.findings.length, 0);
  assert.equal(res.nonClaims.isCreditworthinessScore, false);
  assert.equal(res.nonClaims.isKhataOrReceivableAuthority, false);
  assert.equal(res.nonClaims.rolePermissionMatrixVerified, false);
  assert.equal(res.nonClaims.isRuntimeAuthorizationEnforced, false);
});

// ---------------------------------------------------------------------------
// 2. CustomerId string compatibility with P3.7.8 / P3.7.9
// ---------------------------------------------------------------------------
test('02. preserves CustomerId structural string compatibility with P3.7.8/P3.7.9 consumers', () => {
  const custId: CustomerId = makeProfile().relationship.customerId;
  const plainString: string = custId;
  const vanDemandCustomer: VanLoadDemandInput['customerId'] = custId;
  const deliveryOutcomeCustomer: DeliveryOutcomeInput['customerId'] = custId;
  assert.equal(plainString, 'cust-001');
  assert.equal(vanDemandCustomer, 'cust-001');
  assert.equal(deliveryOutcomeCustomer, 'cust-001');
});

// ---------------------------------------------------------------------------
// 3. Exact P5.4 7-state / 12-edge Customer lifecycle reuse
// ---------------------------------------------------------------------------
test('03. re-exports exact P5.4 Customer lifecycle (12 edges), terminals, and permissions verbatim', () => {
  assert.strictEqual(P56_TRANSITIONS, P54_TRANSITIONS);
  assert.equal(P56_TRANSITIONS.length, 12);
  assert.strictEqual(P56_TERMINALS, P54_TERMINALS);
  assert.strictEqual(P56_PERMS, P54_PERMS);
  assert.deepEqual(P56_TERMINALS, ['archived']);
});

// ---------------------------------------------------------------------------
// 4. Valid & invalid lifecycle transitions (no blocked -> active, archived terminal)
// ---------------------------------------------------------------------------
test('04. allows valid pending_review->active and rejects blocked->active and archived->*', () => {
  const ok = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq(),
    siblingSupplierRelationship: makeSupplierRel(),
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.event.nextStatus, 'active');

  const blockedToActive = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile({ relationship: makeCustomerRel({ lifecycleStatus: 'blocked' }) }),
    transitionRequest: makeTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'blocked' }),
      targetStatus: 'active',
      providedEvidence: ['clearance_evidence', 'approval_evidence'],
    }),
  });
  assert.equal(blockedToActive.valid, false);
  assert.ok(
    blockedToActive.findings.some(
      (f) => f.code === CustomerRelationshipErrorCode.LifecycleTransitionRejected,
    ),
  );

  const archived = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile({ relationship: makeCustomerRel({ lifecycleStatus: 'archived' }) }),
    transitionRequest: makeTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'archived' }),
      targetStatus: 'active',
    }),
  });
  assert.equal(archived.valid, false);
});

// ---------------------------------------------------------------------------
// 5-6. Independent Supplier & Customer relationships (zero cross-mutation)
// ---------------------------------------------------------------------------
test('05-06. Customer activation leaves suspended Supplier and active Party completely untouched', () => {
  const supplier = makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Suspended });
  const party = makeParty({ lifecycleStatus: 'active' });
  const res = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({ partyRecord: party }),
    siblingSupplierRelationship: supplier,
  });
  assert.equal(res.valid, true);
  assert.ok(res.value);
  assert.equal(res.value.supplierRelationshipMutated, false);
  assert.equal(res.value.partyStatusMutated, false);
  assert.equal(res.value.siblingSupplierStatusBefore, SupplierLifecycleStatus.Suspended);
  assert.equal(res.value.siblingSupplierStatusAfter, SupplierLifecycleStatus.Suspended);
  assert.equal(res.value.partyLifecycleStatusBefore, 'active');
  assert.equal(res.value.partyLifecycleStatusAfter, 'active');
  assert.equal(supplier.lifecycleStatus, SupplierLifecycleStatus.Suspended);

  // Archiving inactive Customer does not archive Party
  const archiveRes = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile({ relationship: makeCustomerRel({ lifecycleStatus: 'inactive' }) }),
    transitionRequest: makeTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'inactive' }),
      partyRecord: party,
      targetStatus: 'archived',
      providedEvidence: ['archive_reason'],
      approvalEvidence: null,
    }),
  });
  assert.equal(archiveRes.valid, true);
  assert.equal(archiveRes.value?.partyLifecycleStatusAfter, 'active');
  assert.equal(archiveRes.value?.partyStatusMutated, false);
});

// ---------------------------------------------------------------------------
// 7. PARTY_HOLD restrictions enforced at contract level
// ---------------------------------------------------------------------------
test('07. PARTY_HOLD blocks Customer activation until valid party_hold_release approval is provided', () => {
  const hold: PartyHoldRestrictionEvidence = {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Compliance verification escalated.',
    holdApprovalEvidence: makeApproval('party_hold'),
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const blocked = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({
      partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
      partyHoldEvidence: hold,
    }),
  });
  assert.equal(blocked.valid, false);

  const released = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({
      partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
      partyHoldEvidence: {
        ...hold,
        releaseApprovalEvidence: { ...makeApproval('party_hold_release'), subjectId: PARTY_1 },
      },
    }),
  });
  assert.equal(released.valid, true);

  // WSB-V2-OBS-01: pending, rejected, and wrong-subjectId approvals must be rejected
  const invalidReleases: PartyApprovalEvidenceRecord[] = [
    { ...makeApproval('party_hold_release'), subjectId: PARTY_1, status: 'pending' as PartyApprovalEvidenceRecord['status'] },
    { ...makeApproval('party_hold_release'), subjectId: PARTY_1, status: 'rejected' as PartyApprovalEvidenceRecord['status'] },
    { ...makeApproval('party_hold_release'), subjectId: PARTY_2, status: 'approved' as PartyApprovalEvidenceRecord['status'] },
    makeApproval('party_hold_release'), // defaults to relationship ID 'cust-rel-001'
  ];
  for (const relApproval of invalidReleases) {
    const denied = validateCustomerRelationshipProfileTransition({
      currentProfile: makeProfile(),
      transitionRequest: makeTransitionReq({
        partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
        partyHoldEvidence: {
          ...hold,
          releaseApprovalEvidence: relApproval,
        },
      }),
    });
    assert.equal(denied.valid, false);
  }
});

// ---------------------------------------------------------------------------
// 8. Missing / unverified / conflicted / expired / cross-role evidence
// ---------------------------------------------------------------------------
test('08. blocks activation on conflicted or expired evidence and rejects cross-role shared evidence', () => {
  const conflicted = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile({
      evidenceEntries: [
        {
          evidenceId: 'cust-ev-001' as PartyIdentityEvidenceId,
          evidenceCategory: 'manual_review_evidence',
          roleScope: 'customer',
          verificationState: 'CONFLICTED',
          submittedAtIso: '2026-12-24T06:00:00Z',
          expiresAtIso: null,
          isCrossRoleShared: false,
          isExternalAuthorityVerified: false,
        },
      ],
    }),
    transitionRequest: makeTransitionReq(),
  });
  assert.equal(conflicted.valid, false);
  assert.ok(
    conflicted.findings.some((f) => f.code === CustomerRelationshipErrorCode.EvidenceConflicted),
  );

  const expiredByRefTime = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile({
      evidenceEntries: [
        {
          evidenceId: 'cust-ev-001' as PartyIdentityEvidenceId,
          evidenceCategory: 'manual_review_evidence',
          roleScope: 'customer',
          verificationState: 'MANUALLY_REVIEWED_INTERNAL',
          submittedAtIso: '2026-01-01T00:00:00Z',
          expiresAtIso: '2026-06-01T00:00:00Z',
          isCrossRoleShared: false,
          isExternalAuthorityVerified: false,
        },
      ],
    }),
    transitionRequest: makeTransitionReq({ referenceTimeIso: '2026-12-24T07:00:00Z' }),
  });
  assert.equal(expiredByRefTime.valid, false);
  assert.ok(
    expiredByRefTime.findings.some((f) => f.code === CustomerRelationshipErrorCode.EvidenceExpired),
  );

  const crossRole = validateCustomerRelationshipProfile({
    ...makeProfile(),
    evidenceEntries: [
      {
        evidenceId: 'sup-ev-001' as PartyIdentityEvidenceId,
        evidenceCategory: 'profile_evidence',
        roleScope: 'supplier',
        verificationState: 'MANUALLY_REVIEWED_INTERNAL',
        submittedAtIso: '2026-12-24T06:00:00Z',
        expiresAtIso: null,
        isCrossRoleShared: true,
        isExternalAuthorityVerified: false,
      },
    ],
  });
  assert.equal(crossRole.valid, false);
  assert.ok(
    crossRole.findings.some(
      (f) => f.code === CustomerRelationshipErrorCode.CrossRoleEvidenceForbidden,
    ),
  );
});

// ---------------------------------------------------------------------------
// 9. Tenant mismatch & header_unverified
// ---------------------------------------------------------------------------
test('09. rejects tenant mismatch across profile, Party, sibling Supplier, warehouse grant, and header_unverified', () => {
  const tenantMismatch = validateCustomerRelationshipProfile(makeProfile(), {
    expectedTenantId: TENANT_B,
  });
  assert.equal(tenantMismatch.valid, false);
  assert.ok(
    tenantMismatch.findings.some((f) => f.code === CustomerRelationshipErrorCode.TenantMismatch),
  );

  const siblingMismatch = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq(),
    siblingSupplierRelationship: makeSupplierRel({ tenantId: TENANT_B }),
  });
  assert.equal(siblingMismatch.valid, false);
  assert.ok(
    siblingMismatch.findings.some((f) => f.code === CustomerRelationshipErrorCode.TenantMismatch),
  );

  const unverifiedHeader = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({
      tenantContext: makeTenantContext({ source: 'header_unverified' }),
    }),
  });
  assert.equal(unverifiedHeader.valid, false);
});

// ---------------------------------------------------------------------------
// 10-12. Unauthorized actor, SoD violation, wrong approval subject, AI denial
// ---------------------------------------------------------------------------
test('10-12. rejects unauthorized actor, SoD self-approval, wrong approval subjectType, and AI actors under NO_AI', () => {
  assert.equal(getDomainManifest(DomainId.CoreDistribution).aiGovernance.level, AiAuthorityLevel.None);
  assert.equal(CUSTOMER_RELATIONSHIP_PROFILE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);

  const noPerm = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({
      actor: makePrincipal({ permissions: [P56_PERMS.READ] }),
    }),
  });
  assert.equal(noPerm.valid, false);

  const sodViolation = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({ submitterActorId: ACTOR_APPROVE }),
  });
  assert.equal(sodViolation.valid, false);

  const wrongSubject = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({
      approvalEvidence: makeApproval('supplier_relationship_lifecycle'),
    }),
  });
  assert.equal(wrongSubject.valid, false);
  assert.ok(
    wrongSubject.findings.some(
      (f) => f.code === CustomerRelationshipErrorCode.ApprovalSubjectMismatch,
    ),
  );

  const aiActor = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({
      actor: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    }),
  });
  assert.equal(aiActor.valid, false);
});

// ---------------------------------------------------------------------------
// 13-14. Stale version, repeated/conflicting transitions, local uniqueness
// ---------------------------------------------------------------------------
test('13-14. rejects stale version, replayed idempotencyKey, and duplicate local CustomerId binding', () => {
  const stale = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({ expectedVersion: 9 }),
  });
  assert.equal(stale.valid, false);

  const replay = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({
      idempotencyKey: 'idem-cust-p56-001',
      priorSubmittedIdempotencyKeys: ['idem-cust-p56-001'],
    }),
  });
  assert.equal(replay.valid, false);

  const dup = validateCustomerRelationshipUniqueness({
    tenantId: TENANT_A,
    candidate: makeCustomerRel({
      customerRelationshipId: 'cust-rel-002' as CustomerRelationshipId,
      partyId: PARTY_2,
      customerId: CUST_1,
    }),
    existingRelationships: [makeCustomerRel()],
  });
  assert.equal(dup.valid, false);
  assert.equal(dup.uniquenessScope, 'LOCAL_CALLER_SUPPLIED_ONLY');
  assert.equal(dup.isDatabaseUnique, false);
  assert.deepEqual(dup.conflictingRelationshipIds, ['cust-rel-001']);

  const okUnique = validateCustomerRelationshipUniqueness({
    tenantId: TENANT_A,
    candidate: makeCustomerRel({
      customerRelationshipId: 'cust-rel-002' as CustomerRelationshipId,
      partyId: PARTY_2,
      customerId: CUST_2,
    }),
    existingRelationships: [makeCustomerRel()],
  });
  assert.equal(okUnique.valid, true);
});

// ---------------------------------------------------------------------------
// 15. Invalid provenance & forged audit claims
// ---------------------------------------------------------------------------
test('15. rejects forged isPersistedAuditRecord: true and provenance timestamp regression', () => {
  const forged = validateCustomerRelationshipProfile(
    makeProfile({
      businessDeclarations: [
        {
          ...makeProfile().businessDeclarations[0],
          provenance: {
            ...makeProfile().businessDeclarations[0].provenance,
            isPersistedAuditRecord: true as unknown as false,
          },
        },
      ],
    }),
  );
  assert.equal(forged.valid, false);
  assert.ok(
    forged.findings.some((f) => f.code === CustomerRelationshipErrorCode.InvalidProvenance),
  );

  const regressed = validateCustomerRelationshipProfile(
    makeProfile({
      businessDeclarations: [
        {
          ...makeProfile().businessDeclarations[0],
          provenance: {
            ...makeProfile().businessDeclarations[0].provenance,
            createdAtIso: '2026-12-24T09:00:00Z',
            updatedAtIso: '2026-12-24T06:00:00Z',
          },
        },
      ],
    }),
  );
  assert.equal(regressed.valid, false);
});

// ---------------------------------------------------------------------------
// 16. Segment / classification & commercial authority boundary enforcement
// ---------------------------------------------------------------------------
test('16. validates CustomerSegment allowlist and rejects credit/scoring/Khata/authority claims', () => {
  assert.equal(CUSTOMER_SEGMENTS.length, 8);
  assert.equal(isValidCustomerSegment('wholesale_hub'), true);
  assert.equal(isValidCustomerSegment('vip_gold_credit'), false);

  const badSeg = validateCustomerRelationshipProfile({
    ...makeProfile(),
    segment: 'vip_gold_credit',
  });
  assert.equal(badSeg.valid, false);
  assert.ok(
    badSeg.findings.some(
      (f) => f.code === CustomerRelationshipErrorCode.InvalidClassificationOrSegment,
    ),
  );

  const forgedCredit = validateCustomerRelationshipProfile({
    ...makeProfile(),
    metadata: { ...makeProfile().metadata, isCreditTier: true },
  });
  assert.equal(forgedCredit.valid, false);
  assert.ok(
    forgedCredit.findings.some(
      (f) => f.code === CustomerRelationshipErrorCode.AuthorityBoundaryViolation,
    ),
  );

  const forgedOps = validateCustomerRelationshipProfile({
    ...makeProfile(),
    operationalRefs: {
      ...makeProfile().operationalRefs,
      duplicatesSalesOrCreditAuthority: true,
    },
  });
  assert.equal(forgedOps.valid, false);
  assert.ok(
    forgedOps.findings.some(
      (f) => f.code === CustomerRelationshipErrorCode.AuthorityBoundaryViolation,
    ),
  );

  const forgedVerifiedDecl = validateCustomerRelationshipProfile({
    ...makeProfile(),
    businessDeclarations: [
      { ...makeProfile().businessDeclarations[0], isIdentityInferenceSource: true },
    ],
  });
  assert.equal(forgedVerifiedDecl.valid, false);
});

// ---------------------------------------------------------------------------
// 17-18. Malformed, oversized, PII, unknown-field, accessor & prototype pollution
// ---------------------------------------------------------------------------
test('17-18. rejects prototype pollution, PII, unknown fields, accessors, circular refs, and oversized lists', () => {
  const protoPayload = JSON.parse('{"__proto__": {"polluted": true}}');
  const protoRes = validateCustomerRelationshipProfile(protoPayload);
  assert.equal(protoRes.valid, false);
  assert.ok(
    protoRes.findings.some(
      (f) =>
        f.code === CustomerRelationshipErrorCode.PrototypePollutionKey &&
        f.severity === CustomerRelationshipSeverity.Critical,
    ),
  );

  const piiRes = validateCustomerRelationshipProfile({
    ...makeProfile(),
    cnic: '35202-1234567-1',
  });
  assert.equal(piiRes.valid, false);
  assert.ok(
    piiRes.findings.some((f) => f.code === CustomerRelationshipErrorCode.DisallowedPiiField),
  );

  const unknownRes = validateCustomerRelationshipProfile({
    ...makeProfile(),
    khataBalancePkr: 250000,
  });
  assert.equal(unknownRes.valid, false);
  assert.ok(unknownRes.findings.some((f) => f.code === CustomerRelationshipErrorCode.UnknownField));

  const accessorObj: Record<string, unknown> = {};
  Object.defineProperty(accessorObj, 'segment', {
    enumerable: true,
    get() {
      throw new Error('getter must not run');
    },
  });
  const accRes = validateCustomerRelationshipProfile(accessorObj);
  assert.equal(accRes.valid, false);
  assert.ok(
    accRes.findings.some((f) => f.code === CustomerRelationshipErrorCode.AccessorPropertyForbidden),
  );

  const circular: Record<string, unknown> = { ...makeProfile() };
  circular.self = circular;
  const circRes = validateCustomerRelationshipProfile(circular);
  assert.equal(circRes.valid, false);
  assert.ok(
    circRes.findings.some((f) => f.code === CustomerRelationshipErrorCode.CircularReference),
  );

  const oversizedOps = validateCustomerRelationshipProfile({
    ...makeProfile(),
    operationalRefs: {
      ...makeProfile().operationalRefs,
      salesOrderRefs: Array.from({ length: MAX_CUST_OPERATIONAL_REFS + 1 }, (_, i) => `so-${i}`),
    },
  });
  assert.equal(oversizedOps.valid, false);
  assert.ok(
    oversizedOps.findings.some(
      (f) => f.code === CustomerRelationshipErrorCode.CollectionLimitExceeded,
    ),
  );
});

// ---------------------------------------------------------------------------
// 19-20. Extra edge cases: MW-GAP-10, P5-OD-03 open orders, mismatched wrapper IDs
// ---------------------------------------------------------------------------
test('19-20. enforces MW-GAP-10 warehouse grant, P5-OD-03 open orders, and profile/request ID match', () => {
  const deniedWh = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({ warehouseAccessGrant: makeWarehouseGrant([WH_2]) }),
  });
  assert.equal(deniedWh.valid, false);

  const openOrdersBlocked = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile({ relationship: makeCustomerRel({ lifecycleStatus: 'active' }) }),
    transitionRequest: makeTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'active' }),
      targetStatus: 'inactive',
      providedEvidence: ['deactivation_reason'],
      approvalEvidence: null,
      openTransactionEvidence: {
        historyAvailable: true,
        openOrderCount: 2,
        openClaimCount: 1,
        policyInput: null,
      },
    }),
  });
  assert.equal(openOrdersBlocked.valid, false);
  assert.ok(
    openOrdersBlocked.findings.some(
      (f) =>
        f.code === CustomerRelationshipErrorCode.LifecycleTransitionRejected &&
        f.field === 'openTransactionEvidence.policyInput' &&
        f.message.includes('P5-OD-03'),
    ),
  );

  // REM-05B (S20-UP-01): missing/invalid counts fail closed; explicit zero remains valid
  const invalidOpenTxCases: Array<{
    openOrderCount: number | null | undefined;
    openClaimCount: number | null | undefined;
  }> = [
    { openOrderCount: null, openClaimCount: 0 },
    { openOrderCount: 0, openClaimCount: null },
    { openOrderCount: undefined, openClaimCount: 0 },
    { openOrderCount: Number.NaN, openClaimCount: 0 },
    { openOrderCount: 0, openClaimCount: Number.POSITIVE_INFINITY },
    { openOrderCount: -1, openClaimCount: 0 },
  ];
  for (const counts of invalidOpenTxCases) {
    const res = validateCustomerRelationshipProfileTransition({
      currentProfile: makeProfile({ relationship: makeCustomerRel({ lifecycleStatus: 'active' }) }),
      transitionRequest: makeTransitionReq({
        currentRecord: makeCustomerRel({ lifecycleStatus: 'active' }),
        targetStatus: 'inactive',
        providedEvidence: ['deactivation_reason'],
        approvalEvidence: null,
        openTransactionEvidence: {
          historyAvailable: true,
          openOrderCount: counts.openOrderCount as number | null,
          openClaimCount: counts.openClaimCount as number | null,
          policyInput: null,
        },
      }),
    });
    assert.equal(res.valid, false);
    assert.ok(
      res.findings.some(
        (f) =>
          f.code === CustomerRelationshipErrorCode.LifecycleTransitionRejected &&
          f.field === 'openTransactionEvidence' &&
          f.message.includes('P5-OD-03'),
      ),
    );
  }

  const explicitZeroOk = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile({ relationship: makeCustomerRel({ lifecycleStatus: 'active' }) }),
    transitionRequest: makeTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'active' }),
      targetStatus: 'inactive',
      providedEvidence: ['deactivation_reason'],
      approvalEvidence: null,
      openTransactionEvidence: {
        historyAvailable: true,
        openOrderCount: 0,
        openClaimCount: 0,
        policyInput: null,
      },
    }),
  });
  assert.equal(explicitZeroOk.valid, true);

  const mismatchedId = validateCustomerRelationshipProfileTransition({
    currentProfile: makeProfile(),
    transitionRequest: makeTransitionReq({
      currentRecord: makeCustomerRel({ customerId: CUST_2 }),
    }),
  });
  assert.equal(mismatchedId.valid, false);
  assert.ok(
    mismatchedId.findings.some((f) => f.code === CustomerRelationshipErrorCode.PartyMismatch),
  );
});
