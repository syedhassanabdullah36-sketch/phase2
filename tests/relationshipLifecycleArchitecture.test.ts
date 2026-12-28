import assert from 'node:assert/strict';
import test from 'node:test';
import type { CategoryId, ProductId, SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { getDomainManifest } from '../src/shared/domains.ts';
import {
  PARTY_PROVISIONAL_PERMISSIONS,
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
  CUSTOMER_LIFECYCLE_TRANSITIONS,
  CUSTOMER_PROVISIONAL_PERMISSIONS,
  CUSTOMER_TERMINAL_STATES,
  PARTY_LIFECYCLE_TRANSITIONS,
  PARTY_TERMINAL_STATES,
  RELATIONSHIP_AUTHORITY_MAP,
  RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  RELATIONSHIP_LIFECYCLE_ARCH_VERSION,
  RelationshipArchErrorCode,
  RelationshipArchSeverity,
  SUPPLIER_LIFECYCLE_TRANSITIONS as REEXPORTED_SUPPLIER_TRANSITIONS,
  SUPPLIER_TERMINAL_STATES as REEXPORTED_SUPPLIER_TERMINALS,
  type CustomerRelationshipId,
  type CustomerRelationshipRecord,
  type CustomerRelationshipTransitionRequest,
  type PartyLifecycleTransitionRequest,
  type UnifiedPartyRelationshipSnapshot,
} from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  evaluateCrossRelationshipConstraint,
  isValidCustomerLifecycleStatus,
  validateCustomerRelationshipRecord,
  validateCustomerRelationshipTransition,
  validatePartyLifecycleTransition,
  validateUnifiedRelationshipSnapshot,
} from '../src/shared/relationshipLifecycleArchitectureValidators.ts';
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
  SUPPLIER_TERMINAL_STATES,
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
    approvalId: 'appr-001' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType,
    subjectId: 'rel-001',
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
      rationale: 'Primary supplier for Lahore.',
      effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
      approvalEvidence: makeApproval('supplier_relationship_lifecycle'),
      isAutomatedRanking: false,
      isPerformanceProof: false,
      isQualityProof: false,
      isAuthorizationProof: false,
    },
    lifecycleStatus: SupplierLifecycleStatus.Active,
    verificationStatus: SupplierVerificationStatus.PendingManualReview,
    verificationEvidenceRefs: ['sup-ev-001' as PartyIdentityEvidenceId],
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
        contactRefId: 'contact-sup-1',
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
    version: 2,
    provenance: {
      sourceSystem: 'supplier_onboarding',
      sourceRefId: 'onb-001',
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

function makeCustomerPrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_APPROVE,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['customer-manager'],
    permissions: Object.values(CUSTOMER_PROVISIONAL_PERMISSIONS),
    ...overrides,
  };
}

function makePartyPrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_APPROVE,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['party-governance-manager'],
    permissions: Object.values(PARTY_PROVISIONAL_PERMISSIONS),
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

function makeCustomerTransitionReq(
  overrides?: Partial<CustomerRelationshipTransitionRequest>,
): CustomerRelationshipTransitionRequest {
  return {
    currentRecord: makeCustomerRel(),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-cust-001',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Manual verification completed for retailer onboarding.',
    providedEvidence: ['manual_review_evidence', 'approval_evidence'],
    approvalEvidence: makeApproval('party_activation'),
    openTransactionEvidence: null,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makeCustomerPrincipal(),
    submitterActorId: ACTOR_SUBMIT,
    tenantContext: makeTenantContext(),
    warehouseAccessGrant: makeWarehouseGrant([WH_1]),
    ...overrides,
  };
}

function makePartyTransitionReq(
  overrides?: Partial<PartyLifecycleTransitionRequest>,
): PartyLifecycleTransitionRequest {
  return {
    currentParty: makeParty({ lifecycleStatus: 'pending_review', version: 1 }),
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-party-001',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Party identity manually reviewed and approved.',
    providedEvidence: ['manual_review_evidence', 'approval_evidence'],
    approvalEvidence: makeApproval('party_activation'),
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    actor: makePartyPrincipal(),
    submitterActorId: ACTOR_SUBMIT,
    tenantContext: makeTenantContext(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Supplier lifecycle compatibility with P4.3 / P5.3
// ---------------------------------------------------------------------------
test('01. re-exports canonical P4.3 SUPPLIER_LIFECYCLE_TRANSITIONS (12 edges) and terminals verbatim', () => {
  assert.strictEqual(REEXPORTED_SUPPLIER_TRANSITIONS, SUPPLIER_LIFECYCLE_TRANSITIONS);
  assert.strictEqual(REEXPORTED_SUPPLIER_TRANSITIONS.length, 12);
  assert.strictEqual(REEXPORTED_SUPPLIER_TERMINALS, SUPPLIER_TERMINAL_STATES);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_VERSION, 'p5.4.v1');
});

// ---------------------------------------------------------------------------
// 2. Customer lifecycle validity (12 edges, no blocked -> active, archived terminal)
// ---------------------------------------------------------------------------
test('02. Customer lifecycle has 12 edges, blocks direct blocked->active, locks archived, keeps CustomerId string-assignable', () => {
  assert.equal(CUSTOMER_LIFECYCLE_TRANSITIONS.length, 12);
  assert.deepEqual(CUSTOMER_TERMINAL_STATES, ['archived']);
  assert.equal(isValidCustomerLifecycleStatus('active'), true);
  assert.equal(isValidCustomerLifecycleStatus('deleted'), false);

  // CustomerId remains structurally assignable to plain string
  const plainCustomerId: string = makeCustomerRel().customerId;
  assert.equal(plainCustomerId, 'cust-001');

  // Direct blocked -> active is forbidden
  const blockedToActive = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'blocked' }),
      targetStatus: 'active',
      providedEvidence: ['clearance_evidence', 'approval_evidence'],
    }),
  );
  assert.equal(blockedToActive.valid, false);
  assert.ok(
    blockedToActive.findings.some(
      (f) => f.code === RelationshipArchErrorCode.IllegalLifecycleTransition,
    ),
  );

  // blocked -> suspended is permitted with SoD & evidence
  const blockedToSuspended = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'blocked' }),
      targetStatus: 'suspended',
      providedEvidence: ['unblock_review_evidence', 'approval_evidence'],
    }),
  );
  assert.equal(blockedToSuspended.valid, true);

  // archived is strictly terminal
  const archivedRes = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'archived' }),
      targetStatus: 'active',
    }),
  );
  assert.equal(archivedRes.valid, false);
  assert.ok(
    archivedRes.findings.some((f) => f.code === RelationshipArchErrorCode.TerminalStateLocked),
  );
});

// ---------------------------------------------------------------------------
// 3. Same Party with independent Supplier and Customer relationships
// ---------------------------------------------------------------------------
test('03. validates UnifiedPartyRelationshipSnapshot when same Party holds Supplier and Customer roles independently', () => {
  const snapshot: UnifiedPartyRelationshipSnapshot = {
    tenantId: TENANT_A,
    party: makeParty({ lifecycleStatus: 'active' }),
    supplierRelationship: makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Active }),
    customerRelationship: makeCustomerRel({ lifecycleStatus: 'suspended' }),
    expectedSupplierId: SUP_1,
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  };
  const res = validateUnifiedRelationshipSnapshot(snapshot);
  assert.equal(res.valid, true);
  assert.equal(res.findings.length, 0);
});

// ---------------------------------------------------------------------------
// 4. Supplier transition constraint does NOT mutate Customer status
// ---------------------------------------------------------------------------
test('04. supplier-side constraint check never mutates sibling Customer status or Party status', () => {
  const customer = makeCustomerRel({ lifecycleStatus: 'blocked' });
  const before = customer.lifecycleStatus;
  const res = evaluateCrossRelationshipConstraint({
    tenantId: TENANT_A,
    partyId: PARTY_1,
    partyLifecycleStatus: 'active',
    partyHoldEvidence: null,
    targetRoleKind: 'supplier',
    currentTargetStatus: SupplierLifecycleStatus.PendingReview,
    nextTargetStatus: SupplierLifecycleStatus.Active,
    siblingRoleKind: 'customer',
    siblingCurrentStatus: customer.lifecycleStatus,
    evidenceSourceRoleKind: 'supplier',
    referenceTimeIso: '2026-12-24T07:00:00Z',
  });
  assert.equal(res.allowed, true);
  assert.equal(res.outcome, 'ALLOWED_INDEPENDENT');
  assert.equal(res.customerStatusMutated, false);
  assert.equal(res.supplierStatusMutated, false);
  assert.equal(res.partyStatusMutated, false);
  assert.equal(customer.lifecycleStatus, before);
});

// ---------------------------------------------------------------------------
// 5. Customer transition does NOT mutate Supplier status or Party status
// ---------------------------------------------------------------------------
test('05. customer lifecycle transition reports supplierRelationshipMutated: false and partyStatusMutated: false', () => {
  const supplier = makeSupplierRel({ lifecycleStatus: SupplierLifecycleStatus.Suspended });
  const party = makeParty({ lifecycleStatus: 'active' });
  const res = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ partyRecord: party }),
  );
  assert.equal(res.valid, true);
  assert.ok(res.value);
  assert.equal(res.value.supplierRelationshipMutated, false);
  assert.equal(res.value.partyStatusMutated, false);
  assert.equal(supplier.lifecycleStatus, SupplierLifecycleStatus.Suspended);
  assert.equal(party.lifecycleStatus, 'active');
});

// ---------------------------------------------------------------------------
// 6. PARTY_HOLD restrictions apply across BOTH Supplier and Customer
// ---------------------------------------------------------------------------
test('06. PARTY_HOLD blocks activation on both Supplier and Customer until valid party_hold_release approval exists', () => {
  const holdOnly: PartyHoldRestrictionEvidence = {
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

  for (const role of ['supplier', 'customer'] as const) {
    const blocked = evaluateCrossRelationshipConstraint({
      tenantId: TENANT_A,
      partyId: PARTY_1,
      partyLifecycleStatus: 'restricted_hold',
      partyHoldEvidence: holdOnly,
      targetRoleKind: role,
      currentTargetStatus: role === 'supplier' ? SupplierLifecycleStatus.PendingReview : 'pending_review',
      nextTargetStatus: role === 'supplier' ? SupplierLifecycleStatus.Active : 'active',
      siblingRoleKind: role === 'supplier' ? 'customer' : 'supplier',
      siblingCurrentStatus: 'suspended',
      evidenceSourceRoleKind: role,
      referenceTimeIso: '2026-12-24T07:00:00Z',
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.outcome, 'BLOCKED_PARTY_HOLD');

    const released = evaluateCrossRelationshipConstraint({
      tenantId: TENANT_A,
      partyId: PARTY_1,
      partyLifecycleStatus: 'restricted_hold',
      partyHoldEvidence: {
        ...holdOnly,
        releaseApprovalEvidence: { ...makeApproval('party_hold_release'), subjectId: PARTY_1 },
      },
      targetRoleKind: role,
      currentTargetStatus: role === 'supplier' ? SupplierLifecycleStatus.PendingReview : 'pending_review',
      nextTargetStatus: role === 'supplier' ? SupplierLifecycleStatus.Active : 'active',
      siblingRoleKind: null,
      siblingCurrentStatus: null,
      evidenceSourceRoleKind: role,
      referenceTimeIso: '2026-12-24T07:00:00Z',
    });
    assert.equal(released.allowed, true);
    assert.equal(released.outcome, 'ALLOWED_INDEPENDENT');

    // WSB-V2-OBS-01: pending, rejected, and wrong-subjectId approvals must remain blocked
    const invalidReleases: PartyApprovalEvidenceRecord[] = [
      { ...makeApproval('party_hold_release'), subjectId: PARTY_1, status: 'pending' as PartyApprovalEvidenceRecord['status'] },
      { ...makeApproval('party_hold_release'), subjectId: PARTY_1, status: 'rejected' as PartyApprovalEvidenceRecord['status'] },
      { ...makeApproval('party_hold_release'), subjectId: PARTY_2, status: 'approved' as PartyApprovalEvidenceRecord['status'] },
      makeApproval('party_hold_release'), // defaults to relationship ID 'rel-001'
    ];
    for (const relApproval of invalidReleases) {
      const denied = evaluateCrossRelationshipConstraint({
        tenantId: TENANT_A,
        partyId: PARTY_1,
        partyLifecycleStatus: 'restricted_hold',
        partyHoldEvidence: {
          ...holdOnly,
          releaseApprovalEvidence: relApproval,
        },
        targetRoleKind: role,
        currentTargetStatus: role === 'supplier' ? SupplierLifecycleStatus.PendingReview : 'pending_review',
        nextTargetStatus: role === 'supplier' ? SupplierLifecycleStatus.Active : 'active',
        siblingRoleKind: null,
        siblingCurrentStatus: null,
        evidenceSourceRoleKind: role,
        referenceTimeIso: '2026-12-24T07:00:00Z',
      });
      assert.equal(denied.allowed, false);
      assert.equal(denied.outcome, 'BLOCKED_PARTY_HOLD');
    }
  }

  // Customer transition validator rejects activation on restricted_hold without release approval
  const custBlocked = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
      partyHoldEvidence: holdOnly,
    }),
  );
  assert.equal(custBlocked.valid, false);
  assert.ok(
    custBlocked.findings.some((f) => f.code === RelationshipArchErrorCode.PartyHoldRestricted),
  );

  // Terminal/superseded Party blocks both roles
  const terminalRes = evaluateCrossRelationshipConstraint({
    tenantId: TENANT_A,
    partyId: PARTY_1,
    partyLifecycleStatus: 'merged_superseded',
    partyHoldEvidence: null,
    targetRoleKind: 'customer',
    currentTargetStatus: 'active',
    nextTargetStatus: 'inactive',
    siblingRoleKind: null,
    siblingCurrentStatus: null,
    evidenceSourceRoleKind: null,
    referenceTimeIso: '2026-12-24T07:00:00Z',
  });
  assert.equal(terminalRes.allowed, false);
  assert.equal(terminalRes.outcome, 'BLOCKED_PARTY_SUPERSEDED_OR_ARCHIVED');
});

// ---------------------------------------------------------------------------
// 7. Invalid and unauthorized transitions
// ---------------------------------------------------------------------------
test('07. rejects missing permission, self-transition, illegal edge, and header_unverified tenant context', () => {
  const noPerm = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      actor: makeCustomerPrincipal({ permissions: [CUSTOMER_PROVISIONAL_PERMISSIONS.READ] }),
    }),
  );
  assert.equal(noPerm.valid, false);
  assert.ok(noPerm.findings.some((f) => f.code === RelationshipArchErrorCode.PermissionDenied));

  const selfTrans = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ targetStatus: 'pending_review' }),
  );
  assert.equal(selfTrans.valid, false);
  assert.ok(
    selfTrans.findings.some((f) => f.code === RelationshipArchErrorCode.SelfTransitionRejected),
  );

  const unverifiedTenant = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      tenantContext: makeTenantContext({ source: 'header_unverified' }),
    }),
  );
  assert.equal(unverifiedTenant.valid, false);
  assert.ok(
    unverifiedTenant.findings.some(
      (f) => f.code === RelationshipArchErrorCode.TenantContextUnverified,
    ),
  );
});

// ---------------------------------------------------------------------------
// 8. Missing, unverified & conflicting evidence
// ---------------------------------------------------------------------------
test('08. rejects cross-role evidence reuse, missing requiredEvidence, warns on shared snapshot evidence, enforces unresolved policy', () => {
  const crossReuse = evaluateCrossRelationshipConstraint({
    tenantId: TENANT_A,
    partyId: PARTY_1,
    partyLifecycleStatus: 'active',
    partyHoldEvidence: null,
    targetRoleKind: 'customer',
    currentTargetStatus: 'pending_review',
    nextTargetStatus: 'active',
    siblingRoleKind: 'supplier',
    siblingCurrentStatus: SupplierLifecycleStatus.Active,
    evidenceSourceRoleKind: 'supplier',
  });
  assert.equal(crossReuse.allowed, false);
  assert.equal(crossReuse.outcome, 'BLOCKED_CROSS_ROLE_EVIDENCE_REUSE');
  assert.equal(crossReuse.crossRoleEvidenceAutoShared, false);

  const missingEv = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ providedEvidence: ['manual_review_evidence'] }),
  );
  assert.equal(missingEv.valid, false);
  assert.ok(
    missingEv.findings.some((f) => f.code === RelationshipArchErrorCode.MissingTransitionEvidence),
  );

  // Shared evidence ref across supplier & customer emits WARNING
  const sharedSnap = validateUnifiedRelationshipSnapshot({
    tenantId: TENANT_A,
    party: makeParty(),
    supplierRelationship: makeSupplierRel({
      verificationEvidenceRefs: ['shared-ev-99' as PartyIdentityEvidenceId],
    }),
    customerRelationship: makeCustomerRel({
      verificationEvidenceRefs: ['shared-ev-99' as PartyIdentityEvidenceId],
    }),
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  });
  assert.equal(sharedSnap.valid, true);
  assert.ok(
    sharedSnap.findings.some(
      (f) =>
        f.code === RelationshipArchErrorCode.CrossRoleEvidenceReuseForbidden &&
        f.severity === RelationshipArchSeverity.Warning,
    ),
  );

  // Policy status cannot be claimed resolved
  const forgedPolicy = validateCustomerRelationshipRecord({
    ...makeCustomerRel(),
    customerPolicyStatus: 'RATIFIED',
  });
  assert.equal(forgedPolicy.valid, false);
  assert.ok(
    forgedPolicy.findings.some((f) => f.code === RelationshipArchErrorCode.PolicyUnresolved),
  );
});

// ---------------------------------------------------------------------------
// 9. Stale relationship and Party versions & timestamp regression
// ---------------------------------------------------------------------------
test('09. rejects stale versions, non-incremented nextVersion, and timestamp regression', () => {
  const staleCust = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ expectedVersion: 9, nextVersion: 2 }),
  );
  assert.equal(staleCust.valid, false);
  assert.ok(staleCust.findings.some((f) => f.code === RelationshipArchErrorCode.StaleVersion));

  const badNext = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ nextVersion: 5 }),
  );
  assert.equal(badNext.valid, false);
  assert.ok(badNext.findings.some((f) => f.code === RelationshipArchErrorCode.InvalidVersion));

  const regressed = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ effectiveAtIso: '2026-12-01T00:00:00Z' }),
  );
  assert.equal(regressed.valid, false);
  assert.ok(
    regressed.findings.some((f) => f.code === RelationshipArchErrorCode.TimestampRegression),
  );

  const staleParty = validatePartyLifecycleTransition(
    makePartyTransitionReq({ expectedVersion: 99 }),
  );
  assert.equal(staleParty.valid, false);
  assert.ok(staleParty.findings.some((f) => f.code === RelationshipArchErrorCode.StaleVersion));
});

// ---------------------------------------------------------------------------
// 10. Tenant mismatch across Party, Supplier, Customer, and Warehouse grant
// ---------------------------------------------------------------------------
test('10. rejects tenant mismatches across snapshot, customer transition, and warehouse grant', () => {
  const snapMismatch = validateUnifiedRelationshipSnapshot({
    tenantId: TENANT_A,
    party: makeParty({ tenantId: TENANT_A }),
    supplierRelationship: makeSupplierRel({ tenantId: TENANT_B }),
    customerRelationship: makeCustomerRel({ tenantId: TENANT_A }),
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  });
  assert.equal(snapMismatch.valid, false);
  assert.ok(snapMismatch.findings.some((f) => f.code === RelationshipArchErrorCode.TenantMismatch));

  const whTenantMismatch = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      warehouseAccessGrant: makeWarehouseGrant([WH_1], TENANT_B),
    }),
  );
  assert.equal(whTenantMismatch.valid, false);
  assert.ok(
    whTenantMismatch.findings.some((f) => f.code === RelationshipArchErrorCode.TenantMismatch),
  );
});

// ---------------------------------------------------------------------------
// 11. Segregation of duties violations
// ---------------------------------------------------------------------------
test('11. rejects SoD violations when approver equals submitter or approvalEvidence is missing', () => {
  const sodCust = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      submitterActorId: ACTOR_APPROVE,
      approvalEvidence: null,
    }),
  );
  assert.equal(sodCust.valid, false);
  assert.ok(
    sodCust.findings.some(
      (f) => f.code === RelationshipArchErrorCode.SegregationOfDutiesViolation,
    ),
  );
  assert.ok(
    sodCust.findings.some((f) => f.code === RelationshipArchErrorCode.InvalidApprovalEvidence),
  );

  const sodParty = validatePartyLifecycleTransition(
    makePartyTransitionReq({
      submitterActorId: ACTOR_APPROVE,
    }),
  );
  assert.equal(sodParty.valid, false);
  assert.ok(
    sodParty.findings.some(
      (f) => f.code === RelationshipArchErrorCode.SegregationOfDutiesViolation,
    ),
  );
});

// ---------------------------------------------------------------------------
// 12. AI mutation denial & NO_AI parity
// ---------------------------------------------------------------------------
test('12. denies AI actors on Party and Customer transitions and preserves NO_AI governance parity', () => {
  assert.equal(getDomainManifest(DomainId.CoreDistribution).aiGovernance.level, AiAuthorityLevel.None);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);

  const aiParty = validatePartyLifecycleTransition(
    makePartyTransitionReq({
      actor: makePartyPrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    }),
  );
  assert.equal(aiParty.valid, false);
  assert.ok(
    aiParty.findings.some((f) => f.code === RelationshipArchErrorCode.AiAuthorityForbidden),
  );

  const aiCust = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      actor: makeCustomerPrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    }),
  );
  assert.equal(aiCust.valid, false);
  assert.ok(aiCust.findings.some((f) => f.code === RelationshipArchErrorCode.AiAuthorityForbidden));
});

// ---------------------------------------------------------------------------
// 13. Invalid provenance and missing reason
// ---------------------------------------------------------------------------
test('13. rejects forged isPersistedAuditRecord: true and empty reasonDetail', () => {
  const forgedAudit = validateCustomerRelationshipRecord({
    ...makeCustomerRel(),
    provenance: { ...makeCustomerRel().provenance, isPersistedAuditRecord: true },
  });
  assert.equal(forgedAudit.valid, false);
  assert.ok(forgedAudit.findings.some((f) => f.code === RelationshipArchErrorCode.InvalidProvenance));

  const missingReason = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ reasonDetail: '   ' }),
  );
  assert.equal(missingReason.valid, false);
  assert.ok(
    missingReason.findings.some(
      (f) => f.code === RelationshipArchErrorCode.MissingTransitionEvidence,
    ),
  );
});

// ---------------------------------------------------------------------------
// 14. Repeated / conflicting transition submissions
// ---------------------------------------------------------------------------
test('14. rejects replayed idempotencyKey and keeps isDurableIdempotency: false', () => {
  const replayed = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      idempotencyKey: 'idem-cust-001',
      priorSubmittedIdempotencyKeys: ['idem-cust-001'],
    }),
  );
  assert.equal(replayed.valid, false);
  assert.ok(
    replayed.findings.some(
      (f) => f.code === RelationshipArchErrorCode.ReplayedOrConflictingTransition,
    ),
  );

  const fresh = validateCustomerRelationshipTransition(makeCustomerTransitionReq());
  assert.equal(fresh.valid, true);
  assert.equal(fresh.value?.isDurableIdempotency, false);
  assert.equal(fresh.value?.isPersistedAuditRecord, false);
});

// ---------------------------------------------------------------------------
// 15. Formal PARTY_LIFECYCLE_TRANSITIONS (P5R-F01), MW-GAP-10, P5-OD-03 & hostile input
// ---------------------------------------------------------------------------
test('15. enforces formal 10-edge PARTY_LIFECYCLE_TRANSITIONS, MW-GAP-10 allowlist, P5-OD-03 open orders, and hostile-input rejection', () => {
  assert.equal(PARTY_LIFECYCLE_TRANSITIONS.length, 10);
  assert.deepEqual(PARTY_TERMINAL_STATES, ['merged_superseded', 'split_superseded', 'archived']);

  // Valid pending_review -> active Party transition
  const okParty = validatePartyLifecycleTransition(makePartyTransitionReq());
  assert.equal(okParty.valid, true);
  assert.equal(okParty.value?.childRelationshipsMutated, false);

  // Wrong approval subjectType rejected
  const wrongSubject = validatePartyLifecycleTransition(
    makePartyTransitionReq({ approvalEvidence: makeApproval('party_hold') }),
  );
  assert.equal(wrongSubject.valid, false);
  assert.ok(
    wrongSubject.findings.some((f) => f.code === RelationshipArchErrorCode.InvalidApprovalEvidence),
  );

  // Terminal Party locked
  const termParty = validatePartyLifecycleTransition(
    makePartyTransitionReq({
      currentParty: makeParty({ lifecycleStatus: 'split_superseded' }),
      targetStatus: 'active',
    }),
  );
  assert.equal(termParty.valid, false);
  assert.ok(termParty.findings.some((f) => f.code === RelationshipArchErrorCode.TerminalStateLocked));

  // MW-GAP-10 warehouse grant check
  const missingWh = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ warehouseAccessGrant: undefined }),
  );
  assert.equal(missingWh.valid, false);
  assert.ok(
    missingWh.findings.some((f) => f.code === RelationshipArchErrorCode.WarehouseAccessUnavailable),
  );
  const deniedWh = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({ warehouseAccessGrant: makeWarehouseGrant([WH_2]) }),
  );
  assert.equal(deniedWh.valid, false);
  assert.ok(
    deniedWh.findings.some((f) => f.code === RelationshipArchErrorCode.WarehouseAccessDenied),
  );

  // P5-OD-03 open orders gate on deactivation
  const openOrdersBlocked = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'active' }),
      targetStatus: 'inactive',
      providedEvidence: ['deactivation_reason'],
      openTransactionEvidence: {
        historyAvailable: true,
        openOrderCount: 3,
        openClaimCount: 0,
        policyInput: null,
      },
    }),
  );
  assert.equal(openOrdersBlocked.valid, false);
  assert.ok(
    openOrdersBlocked.findings.some(
      (f) => f.code === RelationshipArchErrorCode.OpenTransactionsPolicyUnresolved,
    ),
  );

  // REM-05B (S20-UP-01): missing or invalid counts must not coerce to zero when historyAvailable === true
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
    const res = validateCustomerRelationshipTransition(
      makeCustomerTransitionReq({
        currentRecord: makeCustomerRel({ lifecycleStatus: 'active' }),
        targetStatus: 'inactive',
        providedEvidence: ['deactivation_reason'],
        openTransactionEvidence: {
          historyAvailable: true,
          openOrderCount: counts.openOrderCount as number | null,
          openClaimCount: counts.openClaimCount as number | null,
          policyInput: null,
        },
      }),
    );
    assert.equal(res.valid, false);
    assert.ok(
      res.findings.some(
        (f) => f.code === RelationshipArchErrorCode.OpenTransactionsPolicyUnresolved,
      ),
    );
  }

  // Explicit zero counts remain valid zero even while P5-OD-03 is unratified
  const explicitZeroOk = validateCustomerRelationshipTransition(
    makeCustomerTransitionReq({
      currentRecord: makeCustomerRel({ lifecycleStatus: 'active' }),
      targetStatus: 'inactive',
      providedEvidence: ['deactivation_reason'],
      openTransactionEvidence: {
        historyAvailable: true,
        openOrderCount: 0,
        openClaimCount: 0,
        policyInput: null,
      },
    }),
  );
  assert.equal(explicitZeroOk.valid, true);
  assert.equal(
    explicitZeroOk.findings.some(
      (f) => f.code === RelationshipArchErrorCode.OpenTransactionsPolicyUnresolved,
    ),
    false,
  );

  // Hostile input: __proto__, unknown field, PII field
  const protoObj = JSON.parse('{"__proto__": {"polluted": true}}');
  assert.equal(validateCustomerRelationshipRecord(protoObj).valid, false);

  const piiObj = { ...makeCustomerRel(), cnic: '12345-1234567-1' };
  const piiRes = validateCustomerRelationshipRecord(piiObj);
  assert.equal(piiRes.valid, false);
  assert.ok(piiRes.findings.some((f) => f.code === RelationshipArchErrorCode.DisallowedPiiField));

  const unknownObj = { ...makeCustomerRel(), creditLimitPkr: 500000 };
  const unkRes = validateCustomerRelationshipRecord(unknownObj);
  assert.equal(unkRes.valid, false);
  assert.ok(unkRes.findings.some((f) => f.code === RelationshipArchErrorCode.UnknownField));
});

// ---------------------------------------------------------------------------
// 16. Authority map (9 rows) & explicit non-claims verification
// ---------------------------------------------------------------------------
test('16. preserves 9-row RELATIONSHIP_AUTHORITY_MAP and strict non-claims with rolePermissionMatrixVerified: false', () => {
  assert.equal(RELATIONSHIP_AUTHORITY_MAP.length, 9);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS.isCustomerAuthorityPersisted, false);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS.isDurableIdempotency, false);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS.isCrossRelationshipAutoPropagation, false);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS.isCrossRelationshipEvidenceAutoVerified, false);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS.isCreditOrPricingEngine, false);
  assert.equal(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS.isSalesOrProcurementExecutionEngine, false);
  assert.ok(Object.isFrozen(RELATIONSHIP_AUTHORITY_MAP));
  assert.ok(Object.isFrozen(RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS));

  // Verify no accidental partyId mismatch passes snapshot
  const partyMismatch = validateUnifiedRelationshipSnapshot({
    tenantId: TENANT_A,
    party: makeParty({ partyId: PARTY_1 }),
    supplierRelationship: makeSupplierRel({ partyId: PARTY_2 }),
    customerRelationship: makeCustomerRel({ partyId: PARTY_1 }),
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  });
  assert.equal(partyMismatch.valid, false);
});
