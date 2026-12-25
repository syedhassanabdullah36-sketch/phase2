import assert from 'node:assert/strict';
import test from 'node:test';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { getDomainManifest } from '../src/shared/domains.ts';
import {
  OUTLET_IDENTITY_CONTRACT_VERSION,
  OUTLET_IDENTITY_NON_CLAIMS,
  OUTLET_LIFECYCLE_TRANSITIONS,
  OUTLET_PROVISIONAL_PERMISSIONS,
  OUTLET_TERMINAL_STATES,
  OutletIdentityErrorCode,
  OutletIdentitySeverity,
  type OutletAddressEvidenceId,
  type OutletContactLinkId,
  type OutletContactLinkRecord,
  type OutletId,
  type OutletIdentityRecord,
  type OutletLifecycleTransitionRequest,
  type OutletLocationRefId,
  type OutletLocationReferenceRecord,
  type OutletOwnershipTransferRequestId,
} from '../src/shared/outletIdentityContracts.ts';
import {
  evaluateCustomerArchivalOutletDependencies,
  evaluateOutletOwnershipTransfer,
  validateOutletContactScope,
  validateOutletIdentityRecord,
  validateOutletLifecycleTransition,
  validateOutletLocationReference,
  validateOutletUniqueness,
} from '../src/shared/outletIdentityValidators.ts';
import type {
  ContactId,
  PartyContactAssociationId,
  PartyContactAssociationRecord,
  RepresentativeDesignationId,
  RepresentativeDesignationRecord,
} from '../src/shared/partyContactContracts.ts';
import { PARTY_CONTACT_NON_CLAIMS } from '../src/shared/partyContactContracts.ts';
import type {
  CustomerId,
  PartyApprovalEvidenceRecord,
  PartyApprovalId,
  PartyId,
  PartyIdentityEvidenceId,
  PartyIdentityRecord,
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
import type { PartyHoldRestrictionEvidence } from '../src/shared/supplierRelationshipContracts.ts';
import type { VanLoadDemandInput } from '../server/modules/core-distribution/inventory/vanLoadPlanningEngine.ts';
import type { DeliveryOutcomeInput } from '../server/modules/core-distribution/inventory/vehicleStockReturnsOffline.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const PARTY_1 = 'party-001' as PartyId;
const CUST_1 = 'cust-001' as CustomerId;
const CUST_2 = 'cust-002' as CustomerId;
const CUST_REL_1 = 'cust-rel-001' as CustomerRelationshipId;
const CUST_REL_2 = 'cust-rel-002' as CustomerRelationshipId;
const OUTLET_1 = 'outlet-001' as OutletId;
const OUTLET_2 = 'outlet-002' as OutletId;
const LOC_1 = 'loc-ref-001' as OutletLocationRefId;
const LOC_2 = 'loc-ref-002' as OutletLocationRefId;
const ADDR_EV_1 = 'addr-ev-001' as OutletAddressEvidenceId;
const WH_1 = 'wh-lhr-001' as WarehouseId;
const CONTACT_1 = 'contact-001' as ContactId;
const ASSOC_1 = 'assoc-cust-001' as PartyContactAssociationId;
const DESIG_1 = 'desig-001' as RepresentativeDesignationId;
const LINK_1 = 'outlet-link-001' as OutletContactLinkId;
const ACTOR_SUBMIT = 'actor-submit-1' as ActorId;
const ACTOR_APPROVE = 'actor-approve-2' as ActorId;
const ACTOR_AI = 'actor-ai-bot' as ActorId;

const BASE_PROV = {
  sourceSystem: 'outlet_intake',
  sourceRefId: 'intake-out-01',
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
    legalName: 'Indus Retail Group (Pvt.) Ltd.',
    displayNameEn: 'Indus Retail',
    displayNameUr: 'انڈس ریٹیل',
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

function makeLocationRef(
  overrides?: Partial<OutletLocationReferenceRecord>,
): OutletLocationReferenceRecord {
  return {
    locationRefId: LOC_1,
    tenantId: TENANT_A,
    outletId: OUTLET_1,
    locationState: 'UNVERIFIED',
    isDeliveryDestination: true,
    deliveryWindowNote: '09:00-17:00 Mon-Sat',
    addressEvidence: {
      addressEvidenceId: ADDR_EV_1,
      externalAddressRef: 'ext-addr-99',
      addressLineText: 'Shop 14, Main Boulevard',
      cityEn: 'Lahore',
      cityUr: 'لاہور',
      region: 'Punjab',
      countryCode: 'PK',
      postalCode: '54000',
      verificationState: 'UNVERIFIED_SUBMITTED',
      isAuthoritativeAddressMaster: false,
      isPersonalHomeAddress: false,
      isPhysicalLocationVerified: false,
      provenance: BASE_PROV,
    },
    coordinates: {
      latitudeMicroDegrees: 31_520_400,
      longitudeMicroDegrees: 74_358_700,
      coordinateSource: 'caller_declared',
      isGpsVerified: false,
      isGeocodingPerformed: false,
      isPhysicalLocationVerified: false,
    },
    conflictNote: null,
    completeness: 'PARTIAL',
    isWarehouseLocation: false,
    isDeliveryRouteAuthority: false,
    isAddressMasterAuthority: false,
    isPhysicalLocationVerified: false,
    provenance: BASE_PROV,
    ...overrides,
  };
}

function makeOutlet(overrides?: Partial<OutletIdentityRecord>): OutletIdentityRecord {
  return {
    outletId: OUTLET_1,
    tenantId: TENANT_A,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    partyId: PARTY_1,
    displayNameEn: 'Indus Mart Gulberg',
    displayNameUr: 'انڈس مارٹ گلبرگ',
    textDirection: 'ltr',
    outletCodeDeclared: 'GLB-01',
    classification: 'retail_outlet',
    grantsCommercialPermissions: false,
    isCreditOrRiskTier: false,
    isProfitabilityOrSalesRanking: false,
    isSeparateParty: false,
    isSeparateCustomer: false,
    isWarehouseEntity: false,
    isDeliveryRouteEntity: false,
    isNamePhoneAddressUnique: false,
    locationRef: makeLocationRef(),
    lifecycleStatus: 'pending_review',
    version: 1,
    completeness: 'PARTIAL',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    provenance: BASE_PROV,
    unresolvedPolicyInputs: [],
    nonClaims: OUTLET_IDENTITY_NON_CLAIMS,
    ...overrides,
  };
}

function makeHumanActor(
  actorId: ActorId,
  permissions = Object.values(OUTLET_PROVISIONAL_PERMISSIONS),
  tenantId: TenantId = TENANT_A,
): AuthPrincipal {
  return {
    actorId,
    actorKind: ActorKind.HumanUser,
    tenantId,
    roleIds: ['outlet-reviewer'],
    permissions,
  };
}

function makeTenantContext(
  tenantId: TenantId = TENANT_A,
  source: TenantContext['source'] = 'auth_token',
): TenantContext {
  return { tenantId, isolationMode: 'strict_row_scoped', source };
}

function makeHoldReleaseApproval(
  overrides?: Partial<PartyApprovalEvidenceRecord>,
): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'appr-hold-rel-1' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType: 'party_hold_release',
    subjectId: PARTY_1,
    subjectVersion: 1,
    status: 'approved' as PartyApprovalEvidenceRecord['status'],
    approverActorId: ACTOR_APPROVE,
    submitterActorId: ACTOR_SUBMIT,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Independent hold release approval granted.',
    decidedAtIso: '2026-12-24T06:30:00Z',
    expiresAtIso: '2027-01-24T06:30:00Z',
    payloadHash: 'sha256_hold_release_001',
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makeTransitionRequest(
  overrides?: Partial<OutletLifecycleTransitionRequest>,
): OutletLifecycleTransitionRequest {
  return {
    currentOutlet: makeOutlet(),
    customerRelationship: makeCustomerRel(),
    partyRecord: makeParty(),
    partyHoldEvidence: null,
    targetStatus: 'active',
    expectedVersion: 1,
    nextVersion: 2,
    idempotencyKey: 'idem-outlet-act-001',
    priorSubmittedIdempotencyKeys: [],
    reasonDetail: 'Manual review passed; activating Outlet.',
    evidenceRefs: ['ev-outlet-review-1'],
    requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.ACTIVATE,
    approvalEvidence: null,
    submitterActorId: ACTOR_SUBMIT,
    effectiveAtIso: '2026-12-24T07:00:00Z',
    referenceTimeIso: '2026-12-24T07:00:00Z',
    knownWarehouseIds: [WH_1],
    actor: makeHumanActor(ACTOR_APPROVE),
    tenantContext: makeTenantContext(),
    ...overrides,
  };
}

function makeCustomerContactAssoc(
  overrides?: Partial<PartyContactAssociationRecord>,
): PartyContactAssociationRecord {
  return {
    associationId: ASSOC_1,
    tenantId: TENANT_A,
    contactId: CONTACT_1,
    partyId: PARTY_1,
    scope: {
      scopeKind: 'customer',
      supplierRelationshipId: null,
      customerRelationshipId: CUST_REL_1,
    },
    partyLocationRef: OUTLET_1,
    roleScope: 'customer_sales',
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

function makeRepDesignation(
  overrides?: Partial<RepresentativeDesignationRecord>,
): RepresentativeDesignationRecord {
  return {
    designationId: DESIG_1,
    tenantId: TENANT_A,
    contactId: CONTACT_1,
    partyId: PARTY_1,
    associationId: ASSOC_1,
    scopeKind: 'customer',
    designationType: 'sales_representative',
    authorizationStatus: 'INTERNALLY_DOCUMENTED',
    authorizationEvidenceRef: 'auth-ev-outlet-1',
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

function makeOutletContactLink(
  overrides?: Partial<OutletContactLinkRecord>,
): OutletContactLinkRecord {
  return {
    linkId: LINK_1,
    tenantId: TENANT_A,
    outletId: OUTLET_1,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    partyId: PARTY_1,
    contactId: CONTACT_1,
    associationId: ASSOC_1,
    inheritsFromCustomerLevelRep: false,
    grantsCommercialAuthority: false,
    grantsPurchasingAuthority: false,
    grantsPaymentAuthority: false,
    grantsFinancialDataAccess: false,
    grantsLegalSigningAuthority: false,
    provenance: BASE_PROV,
    nonClaims: OUTLET_IDENTITY_NON_CLAIMS,
    ...overrides,
  };
}

test('01-02. validates canonical Outlet identity, non-claims, and P3.7.8/P3.7.9 CustomerId string compatibility', () => {
  const outlet = makeOutlet();
  const res = validateOutletIdentityRecord(outlet, {
    expectedTenantId: TENANT_A,
    customerRelationship: makeCustomerRel(),
    knownWarehouseIds: [WH_1],
  });
  assert.equal(res.valid, true);
  assert.equal(res.contractVersion, OUTLET_IDENTITY_CONTRACT_VERSION);
  assert.equal(res.nonClaims.rolePermissionMatrixVerified, false);
  assert.equal(res.nonClaims.isOutletMasterPersisted, false);
  assert.equal(res.nonClaims.isAddressMasterAuthority, false);
  assert.equal(res.nonClaims.isWarehouseIdentity, false);
  assert.equal(res.nonClaims.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(getDomainManifest(DomainId.CoreDistribution).aiGovernance.level, AiAuthorityLevel.None);

  // Compile-time CustomerId assignability preserved for van-load & vehicle-return consumers
  const vanCustomer: VanLoadDemandInput['customerId'] = outlet.customerId;
  const deliveryCustomer: DeliveryOutcomeInput['customerId'] = outlet.customerId;
  assert.equal(vanCustomer, CUST_1);
  assert.equal(deliveryCustomer, CUST_1);
});

test('03. supports multiple Outlets under one Customer without auto-merging similar name/address', () => {
  const outlet1 = makeOutlet({ outletId: OUTLET_1, displayNameEn: 'Indus Mart' });
  const outlet2 = makeOutlet({
    outletId: OUTLET_2,
    displayNameEn: 'Indus Mart',
    locationRef: makeLocationRef({
      locationRefId: LOC_2,
      outletId: OUTLET_2,
      addressEvidence: {
        addressEvidenceId: 'addr-ev-002' as OutletAddressEvidenceId,
        externalAddressRef: 'ext-addr-99',
        addressLineText: 'Shop 14, Main Boulevard',
        cityEn: 'Lahore',
        cityUr: 'لاہور',
        region: 'Punjab',
        countryCode: 'PK',
        postalCode: '54000',
        verificationState: 'UNVERIFIED_SUBMITTED',
        isAuthoritativeAddressMaster: false,
        isPersonalHomeAddress: false,
        isPhysicalLocationVerified: false,
        provenance: BASE_PROV,
      },
    }),
  });
  assert.equal(validateOutletIdentityRecord(outlet2, { customerRelationship: makeCustomerRel() }).valid, true);
  const uniq = validateOutletUniqueness(TENANT_A, outlet2, [outlet1]);
  assert.equal(uniq.valid, true);
  assert.equal(uniq.uniquenessScope, 'LOCAL_CALLER_SUPPLIED_ONLY');
  assert.equal(uniq.isDatabaseUnique, false);
  assert.equal(uniq.autoMergePerformed, false);
  assert.deepEqual(uniq.similarNameOrAddressOutletIds, [OUTLET_1]);
  assert.ok(uniq.findings.some((f) => f.code === OutletIdentityErrorCode.SimilarOutletNonMergeNotice));
});

test('04-05. rejects cross-Customer and cross-tenant Outlet associations', () => {
  const otherCust = makeCustomerRel({ customerId: CUST_2, customerRelationshipId: CUST_REL_2 });
  const crossCust = validateOutletIdentityRecord(makeOutlet(), {
    expectedTenantId: TENANT_A,
    customerRelationship: otherCust,
  });
  assert.equal(crossCust.valid, false);
  assert.ok(crossCust.findings.some((f) => f.code === OutletIdentityErrorCode.CustomerOwnershipMismatch));

  const crossTenant = validateOutletIdentityRecord(makeOutlet(), {
    expectedTenantId: TENANT_B,
  });
  assert.equal(crossTenant.valid, false);
  assert.ok(crossTenant.findings.some((f) => f.code === OutletIdentityErrorCode.TenantMismatch));
});

test('06-07. enforces Outlet identity distinctness from Party, Customer, and Warehouse', () => {
  const collideCustomer = validateOutletIdentityRecord(
    makeOutlet({
      outletId: CUST_1 as unknown as OutletId,
      locationRef: makeLocationRef({ outletId: CUST_1 as unknown as OutletId }),
    }),
  );
  assert.equal(collideCustomer.valid, false);
  assert.ok(collideCustomer.findings.some((f) => f.code === OutletIdentityErrorCode.IdentityCollisionForbidden));

  const collideParty = validateOutletIdentityRecord(
    makeOutlet({
      outletId: PARTY_1 as unknown as OutletId,
      locationRef: makeLocationRef({ outletId: PARTY_1 as unknown as OutletId }),
    }),
  );
  assert.equal(collideParty.valid, false);
  assert.ok(collideParty.findings.some((f) => f.code === OutletIdentityErrorCode.IdentityCollisionForbidden));

  const collideWarehouse = validateOutletIdentityRecord(
    makeOutlet({
      outletId: WH_1 as unknown as OutletId,
      locationRef: makeLocationRef({
        locationRefId: WH_1 as unknown as OutletLocationRefId,
        outletId: WH_1 as unknown as OutletId,
      }),
    }),
    { knownWarehouseIds: [WH_1] },
  );
  assert.equal(collideWarehouse.valid, false);
  assert.ok(collideWarehouse.findings.some((f) => f.code === OutletIdentityErrorCode.WarehouseIdentityForbidden));

  const forgedWarehouseFlag = validateOutletIdentityRecord(
    makeOutlet({ isWarehouseEntity: true as unknown as false }),
  );
  assert.equal(forgedWarehouseFlag.valid, false);
  assert.ok(forgedWarehouseFlag.findings.some((f) => f.code === OutletIdentityErrorCode.WarehouseIdentityForbidden));
});

test('08. blocks silent or unapproved Customer-to-Customer ownership transfer and denies AI', () => {
  const res = evaluateOutletOwnershipTransfer({
    transferRequestId: 'xfer-1' as OutletOwnershipTransferRequestId,
    tenantId: TENANT_A,
    outletId: OUTLET_1,
    sourceCustomerId: CUST_1,
    targetCustomerId: CUST_2,
    reasonDetail: 'Attempted silent transfer.',
    ownerPolicyApproval: null,
    actor: makeHumanActor(ACTOR_APPROVE),
    tenantContext: makeTenantContext(),
  });
  assert.equal(res.valid, false);
  assert.ok(res.findings.some((f) => f.code === OutletIdentityErrorCode.OwnershipTransferBlocked));

  const aiRes = evaluateOutletOwnershipTransfer({
    transferRequestId: 'xfer-2' as OutletOwnershipTransferRequestId,
    tenantId: TENANT_A,
    outletId: OUTLET_1,
    sourceCustomerId: CUST_1,
    targetCustomerId: CUST_2,
    reasonDetail: 'AI transfer attempt.',
    ownerPolicyApproval: null,
    actor: {
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      tenantId: TENANT_A,
      roleIds: [],
      permissions: [],
    },
    tenantContext: makeTenantContext(),
  });
  assert.equal(aiRes.valid, false);
  assert.ok(aiRes.findings.some((f) => f.code === OutletIdentityErrorCode.AiAuthorityForbidden));
});

test('09-10. enforces Customer suspension/archival independence and PARTY_HOLD restrictions', () => {
  const suspendedCust = makeCustomerRel({ lifecycleStatus: 'suspended' });
  const blockedActivation = validateOutletLifecycleTransition(
    makeTransitionRequest({ customerRelationship: suspendedCust }),
  );
  assert.equal(blockedActivation.valid, false);
  assert.ok(blockedActivation.findings.some((f) => f.code === OutletIdentityErrorCode.CustomerLifecycleRestricted));

  // Active Outlet can still suspend independently even while Customer is suspended (no destruction)
  const indepSuspend = validateOutletLifecycleTransition(
    makeTransitionRequest({
      currentOutlet: makeOutlet({ lifecycleStatus: 'active' }),
      customerRelationship: suspendedCust,
      targetStatus: 'suspended',
      requiredPermission: OUTLET_PROVISIONAL_PERMISSIONS.SUSPEND,
      submitterActorId: null,
    }),
  );
  assert.equal(indepSuspend.valid, true);
  assert.equal(indepSuspend.value?.customerStatusMutated, false);
  assert.equal(indepSuspend.value?.partyStatusMutated, false);
  assert.equal(indepSuspend.value?.warehouseMutated, false);

  // Archival dependency check preserves Outlet identity and forbids hard delete
  const archCheck = evaluateCustomerArchivalOutletDependencies(
    makeCustomerRel({ lifecycleStatus: 'archived' }),
    [makeOutlet({ lifecycleStatus: 'active' })],
  );
  assert.equal(archCheck.outletCount, 1);
  assert.deepEqual(archCheck.activeOutletIds, [OUTLET_1]);
  assert.equal(archCheck.outletIdentityPreserved, true);
  assert.equal(archCheck.hardDeletePermitted, false);
  assert.equal(archCheck.policyStatus, 'UNRESOLVED_POLICY_REQUIRED');

  // PARTY_HOLD blocks activation unless valid party_hold_release SoD approval exists
  const holdEvidence: PartyHoldRestrictionEvidence = {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Compliance review hold.',
    holdApprovalEvidence: null,
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const holdBlocked = validateOutletLifecycleTransition(
    makeTransitionRequest({
      partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
      partyHoldEvidence: holdEvidence,
    }),
  );
  assert.equal(holdBlocked.valid, false);
  assert.ok(holdBlocked.findings.some((f) => f.code === OutletIdentityErrorCode.PartyHoldRestricted));

  const holdReleased = validateOutletLifecycleTransition(
    makeTransitionRequest({
      partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
      partyHoldEvidence: holdEvidence,
      approvalEvidence: makeHoldReleaseApproval(),
    }),
  );
  assert.equal(holdReleased.valid, true);
});

test('11. validates legal and rejects illegal, self, and terminal Outlet lifecycle transitions', () => {
  assert.equal(OUTLET_LIFECYCLE_TRANSITIONS.length, 13);
  assert.deepEqual(OUTLET_TERMINAL_STATES, ['archived']);

  const legal = validateOutletLifecycleTransition(makeTransitionRequest());
  assert.equal(legal.valid, true);
  assert.equal(legal.value?.nextStatus, 'active');
  assert.equal(legal.value?.nextVersion, 2);
  assert.equal(legal.value?.isDurableIdempotency, false);
  assert.equal(legal.value?.isPersistedAuditRecord, false);

  const illegal = validateOutletLifecycleTransition(
    makeTransitionRequest({
      currentOutlet: makeOutlet({ lifecycleStatus: 'draft' }),
      targetStatus: 'active',
    }),
  );
  assert.equal(illegal.valid, false);
  assert.ok(illegal.findings.some((f) => f.code === OutletIdentityErrorCode.IllegalLifecycleTransition));

  const selfTx = validateOutletLifecycleTransition(
    makeTransitionRequest({
      currentOutlet: makeOutlet({ lifecycleStatus: 'active' }),
      targetStatus: 'active',
    }),
  );
  assert.equal(selfTx.valid, false);
  assert.ok(selfTx.findings.some((f) => f.code === OutletIdentityErrorCode.SelfTransitionRejected));

  const terminal = validateOutletLifecycleTransition(
    makeTransitionRequest({
      currentOutlet: makeOutlet({ lifecycleStatus: 'archived' }),
      targetStatus: 'active',
    }),
  );
  assert.equal(terminal.valid, false);
  assert.ok(terminal.findings.some((f) => f.code === OutletIdentityErrorCode.TerminalStateLocked));
});

test('12. separates location evidence and handles MISSING, UNVERIFIED, CONFLICTED, GPS, and Address Master claims', () => {
  const missing = validateOutletLocationReference(
    makeLocationRef({ locationState: 'MISSING', addressEvidence: null, coordinates: null }),
  );
  assert.equal(missing.valid, true);
  assert.ok(missing.findings.some((f) => f.code === OutletIdentityErrorCode.LocationEvidenceMissingOrUnverified));

  const conflictedMissingNote = validateOutletLocationReference(
    makeLocationRef({ locationState: 'CONFLICTED', conflictNote: null }),
  );
  assert.equal(conflictedMissingNote.valid, false);
  assert.ok(conflictedMissingNote.findings.some((f) => f.code === OutletIdentityErrorCode.MissingRequiredEvidence));

  const conflictedWithNote = validateOutletLocationReference(
    makeLocationRef({ locationState: 'CONFLICTED', conflictNote: 'Two conflicting street numbers.' }),
  );
  assert.equal(conflictedWithNote.valid, true);
  assert.ok(conflictedWithNote.findings.some((f) => f.code === OutletIdentityErrorCode.LocationEvidenceConflicted));

  const forgedGps = validateOutletLocationReference(
    makeLocationRef({
      coordinates: {
        latitudeMicroDegrees: 31_520_400,
        longitudeMicroDegrees: 74_358_700,
        coordinateSource: 'caller_declared',
        isGpsVerified: true as unknown as false,
        isGeocodingPerformed: false,
        isPhysicalLocationVerified: false,
      },
    }),
  );
  assert.equal(forgedGps.valid, false);
  assert.ok(forgedGps.findings.some((f) => f.code === OutletIdentityErrorCode.GeographicVerificationClaimForbidden));

  const outOfRangeCoords = validateOutletLocationReference(
    makeLocationRef({
      coordinates: {
        latitudeMicroDegrees: 95_000_000,
        longitudeMicroDegrees: 74_358_700,
        coordinateSource: 'caller_declared',
        isGpsVerified: false,
        isGeocodingPerformed: false,
        isPhysicalLocationVerified: false,
      },
    }),
  );
  assert.equal(outOfRangeCoords.valid, false);
  assert.ok(outOfRangeCoords.findings.some((f) => f.code === OutletIdentityErrorCode.InvalidCoordinates));

  const forgedAddressMaster = validateOutletLocationReference(
    makeLocationRef({ isAddressMasterAuthority: true as unknown as false }),
  );
  assert.equal(forgedAddressMaster.valid, false);
  assert.ok(forgedAddressMaster.findings.some((f) => f.code === OutletIdentityErrorCode.AddressMasterClaimForbidden));
});

test('13-14. reuses P5.9 contacts/reps with strict Outlet scope isolation and zero implied authority', () => {
  const outlet = makeOutlet();
  const validScope = validateOutletContactScope({
    outlet,
    association: makeCustomerContactAssoc(),
    designation: makeRepDesignation(),
    link: makeOutletContactLink(),
    expectedTenantId: TENANT_A,
  });
  assert.equal(validScope.valid, true);

  // Customer-level rep (partyLocationRef: null) must NOT automatically apply to Outlet
  const customerWideRep = validateOutletContactScope({
    outlet,
    association: makeCustomerContactAssoc({ partyLocationRef: null }),
    designation: makeRepDesignation(),
    expectedTenantId: TENANT_A,
  });
  assert.equal(customerWideRep.valid, false);
  assert.ok(customerWideRep.findings.some((f) => f.code === OutletIdentityErrorCode.ContactScopeIsolationViolation));

  // Forged legal/payment authority rejected
  const forgedAuth = validateOutletContactScope({
    outlet,
    association: makeCustomerContactAssoc(),
    designation: makeRepDesignation({
      grantsLegalSigningAuthority: true as unknown as false,
    }),
    expectedTenantId: TENANT_A,
  });
  assert.equal(forgedAuth.valid, false);
  assert.ok(forgedAuth.findings.some((f) => f.code === OutletIdentityErrorCode.RepresentativeAuthorityClaimForbidden));
});

test('15-19. rejects stale versions, duplicates/replays, SoD/auth errors, header_unverified, AI, and forged provenance', () => {
  const stale = validateOutletLifecycleTransition(makeTransitionRequest({ expectedVersion: 9 }));
  assert.equal(stale.valid, false);
  assert.ok(stale.findings.some((f) => f.code === OutletIdentityErrorCode.StaleVersion));

  const dupOutlet = validateOutletUniqueness(TENANT_A, makeOutlet(), [makeOutlet()]);
  assert.equal(dupOutlet.valid, false);
  assert.ok(dupOutlet.findings.some((f) => f.code === OutletIdentityErrorCode.DuplicateOutletReference));

  const replay = validateOutletLifecycleTransition(
    makeTransitionRequest({ priorSubmittedIdempotencyKeys: ['idem-outlet-act-001'] }),
  );
  assert.equal(replay.valid, false);
  assert.ok(replay.findings.some((f) => f.code === OutletIdentityErrorCode.ReplayedTransition));

  const sodFail = validateOutletLifecycleTransition(
    makeTransitionRequest({ submitterActorId: ACTOR_APPROVE }),
  );
  assert.equal(sodFail.valid, false);
  assert.ok(sodFail.findings.some((f) => f.code === OutletIdentityErrorCode.SegregationOfDutiesViolation));

  const unauth = validateOutletLifecycleTransition(
    makeTransitionRequest({ actor: makeHumanActor(ACTOR_APPROVE, [OUTLET_PROVISIONAL_PERMISSIONS.READ]) }),
  );
  assert.equal(unauth.valid, false);
  assert.ok(unauth.findings.some((f) => f.code === OutletIdentityErrorCode.PermissionDenied));

  const unverifiedHeader = validateOutletLifecycleTransition(
    makeTransitionRequest({ tenantContext: makeTenantContext(TENANT_A, 'header_unverified') }),
  );
  assert.equal(unverifiedHeader.valid, false);
  assert.ok(unverifiedHeader.findings.some((f) => f.code === OutletIdentityErrorCode.TenantContextUnverified));

  const aiDenied = validateOutletLifecycleTransition(
    makeTransitionRequest({
      actor: {
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
        tenantId: TENANT_A,
        roleIds: [],
        permissions: Object.values(OUTLET_PROVISIONAL_PERMISSIONS),
      },
    }),
  );
  assert.equal(aiDenied.valid, false);
  assert.ok(aiDenied.findings.some((f) => f.code === OutletIdentityErrorCode.AiAuthorityForbidden));

  const forgedProv = validateOutletIdentityRecord(
    makeOutlet({
      provenance: { ...BASE_PROV, isPersistedAuditRecord: true as unknown as false },
    }),
  );
  assert.equal(forgedProv.valid, false);
  assert.ok(forgedProv.findings.some((f) => f.code === OutletIdentityErrorCode.InvalidProvenance));
});

test('20-21. rejects malformed, oversized, PII, unknown, accessor, circular, and prototype-pollution payloads', () => {
  const polluted = JSON.parse(
    JSON.stringify(makeOutlet()).replace('{', '{"__proto__":{"polluted":true},'),
  );
  const protoRes = validateOutletIdentityRecord(polluted);
  assert.equal(protoRes.valid, false);
  assert.ok(protoRes.findings.some((f) => f.code === OutletIdentityErrorCode.PrototypePollutionKey));

  const piiRes = validateOutletIdentityRecord({ ...makeOutlet(), cnic: '35202-0000000-0' });
  assert.equal(piiRes.valid, false);
  assert.ok(piiRes.findings.some((f) => f.code === OutletIdentityErrorCode.DisallowedPiiField));

  const unknownRes = validateOutletIdentityRecord({ ...makeOutlet(), creditLimitPkr: 500000 });
  assert.equal(unknownRes.valid, false);
  assert.ok(unknownRes.findings.some((f) => f.code === OutletIdentityErrorCode.UnknownField));

  const accessorObj: Record<string, unknown> = { ...makeOutlet() };
  Object.defineProperty(accessorObj, 'displayNameEn', {
    get() {
      throw new Error('getter invoked');
    },
    enumerable: true,
  });
  const accRes = validateOutletIdentityRecord(accessorObj);
  assert.equal(accRes.valid, false);
  assert.ok(accRes.findings.some((f) => f.code === OutletIdentityErrorCode.AccessorPropertyForbidden));

  const oversized = validateOutletIdentityRecord({
    ...makeOutlet(),
    unresolvedPolicyInputs: Array.from({ length: 205 }, () => null),
  });
  assert.equal(oversized.valid, false);
  assert.ok(oversized.findings.some((f) => f.code === OutletIdentityErrorCode.CollectionLimitExceeded));

  const circular: Record<string, unknown> = { ...makeOutlet() };
  circular.self = circular;
  const circRes = validateOutletIdentityRecord(circular);
  assert.equal(circRes.valid, false);
  assert.ok(
    circRes.findings.some(
      (f) =>
        f.code === OutletIdentityErrorCode.CircularReference &&
        f.severity === OutletIdentitySeverity.Critical,
    ),
  );
});

test('22. rejects commercial permission claims, home address PII flags, and invalid countryCode', () => {
  const commClaim = validateOutletIdentityRecord(
    makeOutlet({ grantsCommercialPermissions: true as unknown as false }),
  );
  assert.equal(commClaim.valid, false);
  assert.ok(commClaim.findings.some((f) => f.code === OutletIdentityErrorCode.CommercialAuthorityClaimForbidden));

  const badCountry = validateOutletLocationReference(
    makeLocationRef({
      addressEvidence: {
        ...makeLocationRef().addressEvidence!,
        countryCode: 'pak',
      },
    }),
  );
  assert.equal(badCountry.valid, false);
  assert.ok(badCountry.findings.some((f) => f.code === OutletIdentityErrorCode.InvalidCountryCode));

  const homeAddr = validateOutletLocationReference(
    makeLocationRef({
      addressEvidence: {
        ...makeLocationRef().addressEvidence!,
        isPersonalHomeAddress: true as unknown as false,
      },
    }),
  );
  assert.equal(homeAddr.valid, false);
  assert.ok(homeAddr.findings.some((f) => f.code === OutletIdentityErrorCode.DisallowedPiiField));
});

test('23. WSB-F01: rejects pending/rejected approvalEvidence and wrong-subjectId party_hold_release on Outlet transitions', () => {
  // Non-hold transition with pending approvalEvidence must fail closed
  const pendingApproval = validateOutletLifecycleTransition(
    makeTransitionRequest({
      approvalEvidence: makeHoldReleaseApproval({
        status: 'pending' as PartyApprovalEvidenceRecord['status'],
      }),
    }),
  );
  assert.equal(pendingApproval.valid, false);
  assert.ok(
    pendingApproval.findings.some((f) => f.code === OutletIdentityErrorCode.InvalidApprovalEvidence),
  );

  // Non-hold transition with wrong-subjectId party_hold_release must fail closed
  const wrongSubjectGeneral = validateOutletLifecycleTransition(
    makeTransitionRequest({
      approvalEvidence: makeHoldReleaseApproval({ subjectId: 'party-other-999' }),
    }),
  );
  assert.equal(wrongSubjectGeneral.valid, false);
  assert.ok(
    wrongSubjectGeneral.findings.some((f) => f.code === OutletIdentityErrorCode.InvalidApprovalEvidence),
  );

  // PARTY_HOLD transition with wrong-subjectId party_hold_release must fail closed
  const holdEvidence: PartyHoldRestrictionEvidence = {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyLifecycleStatus: 'restricted_hold',
    isHoldActive: true,
    holdReason: 'Compliance review hold.',
    holdApprovalEvidence: null,
    releaseApprovalEvidence: null,
    commercialRestrictionPolicy: null,
    affectsUnrelatedRelationships: false,
  };
  const wrongSubjectHold = validateOutletLifecycleTransition(
    makeTransitionRequest({
      partyRecord: makeParty({ lifecycleStatus: 'restricted_hold' }),
      partyHoldEvidence: holdEvidence,
      approvalEvidence: makeHoldReleaseApproval({ subjectId: 'party-other-999' }),
    }),
  );
  assert.equal(wrongSubjectHold.valid, false);
  assert.ok(
    wrongSubjectHold.findings.some((f) => f.code === OutletIdentityErrorCode.PartyHoldRestricted),
  );
  assert.ok(
    wrongSubjectHold.findings.some((f) => f.code === OutletIdentityErrorCode.InvalidApprovalEvidence),
  );
});

