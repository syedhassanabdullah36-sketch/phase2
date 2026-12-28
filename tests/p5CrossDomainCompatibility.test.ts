import assert from 'node:assert/strict';
import test from 'node:test';
import type { CategoryId, ProductId, SupplierId } from '../src/shared/catalogue.ts';
import { AiAuthorityLevel, DatabaseRole, DomainId } from '../src/shared/constants.ts';
import {
  SyncConflictPolicy,
  SyncOperationState,
  type SyncEnvelope,
} from '../src/shared/events.ts';
import { asPaisa, parsePaisaFromMajor, type PaisaAmount } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import {
  P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS,
  P5_CROSS_DOMAIN_COMPAT_VERSION,
  P5_CROSS_DOMAIN_PRESERVED_BLOCKERS,
  P5CrossDomainCompatErrorCode,
  adaptCustomerIdForP3,
  verifyBigIntPaisaCompatibility,
  verifyCrossDomainAuthorityInventory,
  verifyCrossDomainSyncEnvelopeParity,
  validateP3CustomerIdReference,
  validateSupplierPartyLinkCompatibility,
  type P5CustomerIdStringCompatible,
  type P5OutletIdStringCompatible,
  type P5PartyIdStringCompatible,
  type P5SupplierIdStringCompatible,
} from '../src/shared/p5CrossDomainCompatibility.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyId,
  type PartyIdentityEvidenceId,
  type PartyIdentityRecord,
  type PartyIdentitySyncEnvelope,
  type PartyProvenanceRecord,
  type PartyRoleLinkId,
  type PartyRoleReference,
} from '../src/shared/partyIdentityContracts.ts';
import {
  asOfflineSyncRecordId,
  type PartySyncPayload,
} from '../src/shared/partyImportOfflineContracts.ts';
import { validatePartySyncEnvelope } from '../src/shared/partyImportOfflineValidators.ts';
import { computeCanonicalPayloadSha256Hex } from '../src/shared/partyRelationshipHistoryValidators.ts';
import {
  auditPrivacyBoundaryFields,
  evaluateProvisionalPartyRbac,
  redactSensitivePayload,
} from '../src/shared/partySecurityAuditValidators.ts';
import {
  SUPPLIER_PERFORMANCE_BRIDGE_VERSION,
  buildSupplierPerformanceEvidenceBridge,
} from '../src/shared/partySupplierPerformanceBridge.ts';
import {
  PROCUREMENT_CONTRACT_VERSION,
  PROCUREMENT_PERMISSIONS,
  type ProcurementAuditEventPayload,
  type ProcurementSyncEnvelope,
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
  type SupplierRelationshipId,
  type SupplierRelationshipRecord,
} from '../src/shared/supplierRelationshipContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-compat-a' as TenantId;
const TENANT_B = 'tenant-compat-b' as TenantId;
const PARTY_1 = 'party-compat-001' as PartyId;
const PARTY_2 = 'party-compat-002' as PartyId;
const SUP_1 = 'sup-p43-compat-1' as SupplierId;
const CUST_1 = 'cust-p5-compat-1' as CustomerId;
const OUTLET_1 = 'outlet-compat-1' as OutletId;
const SREL_1 = 'srel-compat-1' as SupplierRelationshipId;
const CREL_1 = 'crel-compat-1' as CustomerRelationshipId;
const LINK_SUP_1 = 'link-sup-001' as PartyRoleLinkId;
const LINK_CUST_1 = 'link-cust-001' as PartyRoleLinkId;
const EV_1 = 'ev-compat-01' as PartyIdentityEvidenceId;
const WH_1 = 'wh-compat-01' as WarehouseId;
const ACTOR_HUMAN = 'actor-compat-human' as ActorId;
const ACTOR_AI = 'actor-compat-ai' as ActorId;

function sha256(value: unknown): string {
  const res = computeCanonicalPayloadSha256Hex(value);
  assert.equal(res.ok, true);
  return res.hash;
}

function makeTenant(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
    ...overrides,
  };
}

function makeActor(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['compat-reviewer'],
    permissions: [
      PARTY_PROVISIONAL_PERMISSIONS.READ,
      PARTY_PROVISIONAL_PERMISSIONS.WRITE,
      PROCUREMENT_PERMISSIONS.INVOICE_READ,
    ],
    ...overrides,
  };
}

function makeProv(): PartyProvenanceRecord {
  return {
    sourceSystem: 'distrova_s18_compat_test',
    sourceRefId: 'src-s18-01',
    createdBy: ACTOR_HUMAN,
    createdAtIso: '2026-12-24T09:00:00Z',
    updatedBy: ACTOR_HUMAN,
    updatedAtIso: '2026-12-24T09:00:00Z',
    isCallerSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  };
}

function makeSupplierRef(overrides: Partial<Extract<PartyRoleReference, { roleKind: 'supplier' }>> = {}): PartyRoleReference {
  return {
    linkId: LINK_SUP_1,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    roleKind: 'supplier',
    supplierId: SUP_1,
    isRelationshipLifecycleAuthority: false,
    ...overrides,
  };
}

function makeCustomerRef(overrides: Partial<Extract<PartyRoleReference, { roleKind: 'customer' }>> = {}): PartyRoleReference {
  return {
    linkId: LINK_CUST_1,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    roleKind: 'customer',
    customerId: CUST_1,
    isRelationshipLifecycleAuthority: false,
    ...overrides,
  };
}

function makeParty(roleRefs: readonly PartyRoleReference[]): PartyIdentityRecord {
  return {
    partyId: PARTY_1,
    tenantId: TENANT_A,
    partyKind: 'legal_entity',
    legalName: 'Indus Dual-Role Distributors',
    displayNameEn: 'Indus Dual-Role Distributors',
    displayNameUr: null,
    tradingNameEn: null,
    tradingNameUr: null,
    parentPartyId: null,
    lifecycleStatus: 'active',
    version: 1,
    aliases: [],
    externalIdentifiers: [],
    identityEvidence: [],
    linkedRoleRefs: roleRefs,
    completeness: 'COMPLETE',
    completenessReasonCode: null,
    unresolvedPolicyInputs: [],
    provenance: makeProv(),
    nonClaims: PARTY_GOVERNANCE_NON_CLAIMS,
  };
}

function makeSupplierRelationship(): SupplierRelationshipRecord {
  return {
    supplierRelationshipId: SREL_1,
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
  };
}

function makeCustomerRelationship(): CustomerRelationshipRecord {
  return {
    customerRelationshipId: CREL_1,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    customerId: CUST_1,
    customerClass: 'retailer',
    warehouseScope: [WH_1],
    lifecycleStatus: 'suspended', // Deliberately distinct from active supplier relationship
    verificationEvidenceRefs: [EV_1],
    customerPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
    completeness: 'PARTIAL',
    version: 1,
    provenance: makeProv(),
    unresolvedPolicyInputs: [],
    nonClaims: RELATIONSHIP_LIFECYCLE_ARCH_NON_CLAIMS,
  };
}

function makeP413Report(summary: SupplierEvidenceSummary): ProcurementIntelligenceReport {
  return {
    reportId: asProcurementReportId('p413-s18-rpt-01'),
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
      evaluatedPermission: PROCUREMENT_PERMISSIONS.INVOICE_READ,
      rolePermissionMatrixVerified: false,
      reason: 'Provisional INVOICE_READ check passed.',
    },
    kpis: [],
    supplierSummaries: [summary],
    alerts: [],
    decisionSupport: {
      summaryId: asProcurementDecisionSummaryId('p413-s18-sum-01'),
      pipelineVisibility: {
        activePoLineCount: 1,
        dispatchedLineCount: 1,
        receivedLineCount: 1,
        pendingInspectionLineCount: 0,
        acceptedLineCount: 1,
        invoiceMatchedLineCount: 1,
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
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  for (const key of Object.getOwnPropertyNames(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value);
    }
  }
  return Object.freeze(value);
}

// ---------------------------------------------------------------------------
// 1. End-to-End Pure Trace: Party -> Supplier -> P4.13 & Independent Customer -> P3.7
// ---------------------------------------------------------------------------

test('01. end-to-end pure trace links Party -> SupplierId -> P4.13 and independent CustomerId -> P3.7 string consumers', () => {
  const roleRefs = [makeSupplierRef(), makeCustomerRef()];
  const party = makeParty(roleRefs);
  const supRel = makeSupplierRelationship();
  const custRel = makeCustomerRelationship();
  const tenant = makeTenant();
  const actor = makeActor();

  const supLink = validateSupplierPartyLinkCompatibility(SUP_1, party.linkedRoleRefs, tenant, actor);
  assert.equal(supLink.valid, true);
  assert.equal(supLink.contractVersion, P5_CROSS_DOMAIN_COMPAT_VERSION);
  assert.equal(supLink.value?.isSupplierIdAuthorityOwner, 'P4.3');
  assert.equal(supLink.value?.partyId, PARTY_1);
  assert.equal(supLink.value?.supplierId, SUP_1);

  const summary: SupplierEvidenceSummary = {
    supplierId: supLink.value!.supplierId,
    declaredEvidence: { lineCount: 1, dispatchedLineCount: 1, totalDispatchedQty: '100', comparableOfferRefCount: 1 },
    observedEvidence: {
      receivedLineCount: 1,
      totalReceivedQty: '100',
      onTimeReceiptCount: 1,
      lateReceiptCount: 0,
      partialDeliveryCount: 0,
      leadTimeSampleCount: 1,
      leadTimeMinHours: '24',
      leadTimeMaxHours: '24',
    },
    acceptedEvidence: {
      acceptedLineCount: 1,
      totalAcceptedQty: '100',
      totalRejectedQty: '0',
      totalDamagedQty: null,
      inspectionEvidenceCompleteness: 'PARTIAL',
      pendingInspectionAcceptanceQty: null,
      pendingEvidenceCompleteness: 'MISSING',
    },
    financiallyMatchedEvidence: {
      evaluatedInvoiceCount: 1,
      matchedCount: 1,
      discrepancyCount: 0,
      duplicateSuspectedCount: 0,
      priceVisibility: 'VISIBLE_AUTHORIZED_PROVISIONAL',
      comparableMatchedAmountPaisa: '500000',
      comparablePriceVariancePaisa: '0',
    },
    claimsSummary: { claimsHistoryAvailable: false, openOrDisputedClaimCount: null, resolvedClaimCount: null },
    isAutomaticRanking: false,
    isAutomaticSupplierSelection: false,
    rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
  };

  const bridge = buildSupplierPerformanceEvidenceBridge({
    tenantContext: tenant,
    actor,
    requiredPermission: PARTY_PROVISIONAL_PERMISSIONS.READ,
    expectedP413Version: PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
    partyRecords: [party],
    partyHoldEvidences: [],
    supplierRelationships: [supRel],
    p413Report: makeP413Report(summary),
    verificationRecords: [],
    duplicateCandidates: [],
    lineageEdges: [],
    snapshotsByRelationshipId: {},
    asOfIso: '2026-12-24T12:00:00Z',
    referenceTimeIso: '2026-12-24T12:00:00Z',
    requireLineage: false,
  });

  assert.equal(bridge.valid, true);
  assert.equal(bridge.contractVersion, SUPPLIER_PERFORMANCE_BRIDGE_VERSION);
  assert.equal(bridge.value?.entries.length, 1);
  assert.equal(bridge.value?.entries[0].supplierId, SUP_1);
  assert.equal(bridge.value?.entries[0].partyId, PARTY_1);

  // Independent CustomerRelationship on the same PartyId (suspended != active supplier)
  assert.equal(custRel.partyId, supRel.partyId);
  assert.equal(custRel.lifecycleStatus, 'suspended');
  assert.equal(supRel.lifecycleStatus, SupplierLifecycleStatus.Active);

  // Direct P3.7 string assignment check (vanLoadPlanningEngine / vehicleStockReturnsOffline shape)
  const p3VanStop: { readonly customerId: string } = { customerId: custRel.customerId };
  const custLink = validateP3CustomerIdReference(p3VanStop.customerId, party.linkedRoleRefs, tenant, actor);
  assert.equal(custLink.valid, true);
  assert.equal(custLink.value?.p3CustomerId, CUST_1);
  assert.equal(custLink.value?.partyId, PARTY_1);
  assert.equal(custLink.value?.isAutoMerged, false);
  assert.equal(adaptCustomerIdForP3(custRel.customerId), CUST_1);
});

// ---------------------------------------------------------------------------
// 2. Compile-Time & Runtime String Assignability (PartyId, CustomerId, SupplierId, OutletId)
// ---------------------------------------------------------------------------

test('02. preserves string assignability for PartyId, CustomerId, SupplierId, and OutletId', () => {
  const wParty: P5PartyIdStringCompatible = true;
  const wCustomer: P5CustomerIdStringCompatible = true;
  const wSupplier: P5SupplierIdStringCompatible = true;
  const wOutlet: P5OutletIdStringCompatible = true;
  assert.equal(wParty && wCustomer && wSupplier && wOutlet, true);

  const asStrings: readonly string[] = [PARTY_1, CUST_1, SUP_1, OUTLET_1];
  assert.deepEqual(asStrings, [
    'party-compat-001',
    'cust-p5-compat-1',
    'sup-p43-compat-1',
    'outlet-compat-1',
  ]);

  assert.throws(() => adaptCustomerIdForP3('' as CustomerId), RangeError);
  assert.throws(() => adaptCustomerIdForP3('bad id with spaces' as CustomerId), RangeError);
});

// ---------------------------------------------------------------------------
// 3. Canonical SyncEnvelope<TPayload> Parity Across P4, P5 & P5.16
// ---------------------------------------------------------------------------

test('03. verifies canonical SyncEnvelope parity across P4 ProcurementSyncEnvelope, P5 PartyIdentitySyncEnvelope, and P5.16 PartySyncPayload', () => {
  const p4Payload: ProcurementAuditEventPayload = {
    contractVersion: PROCUREMENT_CONTRACT_VERSION,
    entityType: 'purchase_order',
    entityId: 'po-1',
    warehouseId: WH_1,
    previousState: 'draft',
    nextState: 'submitted',
    evidenceRefs: ['ev-po-1'],
    payloadHash: 'a'.repeat(64),
    isPersisted: false,
    isOutboxGuaranteed: false,
  };
  const p4Env: ProcurementSyncEnvelope = {
    operationId: 'op-p4-1',
    idempotencyKey: 'idem-p4-1',
    tenantId: TENANT_A,
    originDatabase: DatabaseRole.Offline,
    targetDatabase: DatabaseRole.Authoritative,
    domain: DomainId.CoreDistribution,
    actionType: 'procurement.po.submit',
    baseVersion: 1,
    clientOccurredAt: '2026-12-24T10:00:00Z',
    payloadChecksum: sha256(p4Payload),
    conflictPolicy: SyncConflictPolicy.ManualReview,
    state: SyncOperationState.QueuedForUpload,
    payload: p4Payload,
  };
  const p4Check = verifyCrossDomainSyncEnvelopeParity(p4Env, DomainId.CoreDistribution);
  assert.equal(p4Check.valid, true);
  assert.equal(p4Check.value?.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(p4Check.value?.isSyncEnvelopeCanonical, true);
  assert.equal(p4Check.value?.isDurableIdempotency, false);

  const partyPayload = makeParty([makeSupplierRef()]);
  const p5Env: PartyIdentitySyncEnvelope = {
    operationId: 'op-p5-1',
    idempotencyKey: 'idem-p5-1',
    tenantId: TENANT_A,
    originDatabase: DatabaseRole.Offline,
    targetDatabase: DatabaseRole.Authoritative,
    domain: DomainId.DigitalOperations,
    actionType: 'party.identity.upsert',
    baseVersion: 0,
    clientOccurredAt: '2026-12-24T10:05:00Z',
    payloadChecksum: sha256(partyPayload),
    conflictPolicy: SyncConflictPolicy.ServerAuthoritativeReject,
    state: SyncOperationState.PendingLocal,
    payload: partyPayload,
  };
  const p5Check = verifyCrossDomainSyncEnvelopeParity(p5Env, DomainId.DigitalOperations);
  assert.equal(p5Check.valid, true);
  assert.equal(p5Check.value?.aiAuthorityLevel, AiAuthorityLevel.None);

  const p516Payload: PartySyncPayload = {
    syncRecordId: asOfflineSyncRecordId('sync-s18-1'),
    entityKind: 'outlet_ref',
    partyId: PARTY_1,
    contactId: null,
    outletId: OUTLET_1,
    externalMappingRef: 'erp:OUT-1',
    duplicateCandidateId: null,
    data: { note: 'compat check' },
  };
  const p516Env: SyncEnvelope<PartySyncPayload> = {
    operationId: 'op-p516-1',
    idempotencyKey: 'idem-p516-1',
    tenantId: TENANT_A,
    originDatabase: DatabaseRole.Offline,
    targetDatabase: DatabaseRole.Authoritative,
    domain: DomainId.DigitalOperations,
    actionType: 'party.import.sync',
    baseVersion: 2,
    clientOccurredAt: '2026-12-24T10:10:00Z',
    payloadChecksum: sha256(p516Payload),
    conflictPolicy: SyncConflictPolicy.ManualReview,
    state: SyncOperationState.QueuedForUpload,
    payload: p516Payload,
  };
  assert.equal(verifyCrossDomainSyncEnvelopeParity(p516Env, DomainId.DigitalOperations).valid, true);
  assert.equal(
    validatePartySyncEnvelope({
      envelope: p516Env,
      tenantContext: makeTenant(),
      actor: makeActor(),
      priorKeys: [],
      currentAuthoritativeVersion: 2,
      hasExistingConflict: false,
    }).valid,
    true,
  );

  // Adversarial rejections
  const badDomain = verifyCrossDomainSyncEnvelopeParity(
    { ...p516Env, domain: DomainId.CommercialIntelligence },
    DomainId.CommercialIntelligence,
  );
  assert.equal(badDomain.valid, false);
  assert.ok(badDomain.findings.some((f) => f.code === P5CrossDomainCompatErrorCode.InvalidSyncDomain));
  assert.ok(badDomain.findings.some((f) => f.code === P5CrossDomainCompatErrorCode.AiAuthorityForbidden));

  const badRoles = verifyCrossDomainSyncEnvelopeParity(
    {
      ...p516Env,
      originDatabase: DatabaseRole.Authoritative as unknown as DatabaseRole.Offline,
    },
    DomainId.DigitalOperations,
  );
  assert.equal(badRoles.valid, false);
  assert.ok(badRoles.findings.some((f) => f.code === P5CrossDomainCompatErrorCode.InvalidSyncDatabaseRole));

  const badChecksum = verifyCrossDomainSyncEnvelopeParity(
    { ...p516Env, payloadChecksum: 'NOT-SHA256' },
    DomainId.DigitalOperations,
  );
  assert.equal(badChecksum.valid, false);
  assert.ok(badChecksum.findings.some((f) => f.code === P5CrossDomainCompatErrorCode.InvalidSyncChecksum));
});

// ---------------------------------------------------------------------------
// 4. Session 17 Security & Privacy Integration + Foreign ID Suppression
// ---------------------------------------------------------------------------

test('04. enforces Session 17 fail-closed RBAC, NO_AI, header_unverified denial, and foreign ID redaction', () => {
  const tenant = makeTenant();
  const actor = makeActor();

  const allowedRead = evaluateProvisionalPartyRbac({
    verb: 'supplier.read',
    principal: makeActor({ permissions: [SUPPLIER_PROVISIONAL_PERMISSIONS_READ] }),
    tenantContext: tenant,
    targetTenantId: TENANT_A,
  });
  assert.equal(allowedRead.allowedContractOnly, true);
  assert.equal(allowedRead.canExecuteLiveMutation, false);
  assert.equal(allowedRead.rolePermissionMatrixVerified, false);

  const deniedHeader = evaluateProvisionalPartyRbac({
    verb: 'party.write',
    principal: actor,
    tenantContext: makeTenant({ source: 'header_unverified' }),
    targetTenantId: TENANT_A,
  });
  assert.equal(deniedHeader.allowedContractOnly, false);
  assert.equal(deniedHeader.canExecuteLiveMutation, false);

  const deniedAi = evaluateProvisionalPartyRbac({
    verb: 'customer.read',
    principal: makeActor({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    tenantContext: tenant,
    targetTenantId: TENANT_A,
  });
  assert.equal(deniedAi.allowedContractOnly, false);

  const foreignSupRes = validateSupplierPartyLinkCompatibility(
    SUP_1,
    [makeSupplierRef({ tenantId: TENANT_B, partyId: PARTY_2 })],
    tenant,
    actor,
  );
  assert.equal(foreignSupRes.valid, false);
  assert.equal(foreignSupRes.findings[0].code, P5CrossDomainCompatErrorCode.TenantMismatch);
  // Zero foreign ID echo in diagnostic output
  const foreignSweep = auditPrivacyBoundaryFields(foreignSupRes, {
    forbiddenForeignIds: [TENANT_B, PARTY_2],
  });
  assert.equal(foreignSweep.clean, true);

  const redacted = redactSensitivePayload(
    { tenantId: TENANT_B, partyId: PARTY_2, rawExternalCode: 'ERP-SECRET-77' },
    { forbiddenForeignIds: [TENANT_B, PARTY_2] },
  );
  assert.equal(redacted.redactedKeyCount, 1);
  assert.equal(redacted.redactedForeignRefCount, 2);
});

const SUPPLIER_PROVISIONAL_PERMISSIONS_READ =
  `${DomainId.CoreDistribution}:procurement:supplier:read` as AuthPrincipal['permissions'][number];

// ---------------------------------------------------------------------------
// 5. Adversarial Rejection: Invalid, Ambiguous, Duplicate, Cross-Tenant Links
// ---------------------------------------------------------------------------

test('05. deterministically rejects unresolved, duplicate, ambiguous multi-Party, cross-tenant, and untrusted-context references', () => {
  const tenant = makeTenant();
  const actor = makeActor();

  // Unresolved
  assert.equal(
    validateP3CustomerIdReference('cust-missing', [makeCustomerRef()], tenant, actor).findings[0]?.code,
    P5CrossDomainCompatErrorCode.UnresolvedReference,
  );
  assert.equal(
    validateSupplierPartyLinkCompatibility('sup-missing' as SupplierId, [makeSupplierRef()], tenant, actor).findings[0]?.code,
    P5CrossDomainCompatErrorCode.UnresolvedReference,
  );

  // Ambiguous multi-Party (auto-merge / identity transfer forbidden)
  const ambigCust = validateP3CustomerIdReference(
    CUST_1,
    [
      makeCustomerRef({ linkId: 'l-1' as PartyRoleLinkId, partyId: PARTY_1 }),
      makeCustomerRef({ linkId: 'l-2' as PartyRoleLinkId, partyId: PARTY_2 }),
    ],
    tenant,
    actor,
  );
  assert.equal(ambigCust.valid, false);
  assert.equal(ambigCust.findings[0]?.code, P5CrossDomainCompatErrorCode.AmbiguousMultiPartyLink);

  const ambigSup = validateSupplierPartyLinkCompatibility(
    SUP_1,
    [
      makeSupplierRef({ linkId: 's-1' as PartyRoleLinkId, partyId: PARTY_1 }),
      makeSupplierRef({ linkId: 's-2' as PartyRoleLinkId, partyId: PARTY_2 }),
    ],
    tenant,
    actor,
  );
  assert.equal(ambigSup.valid, false);
  assert.equal(ambigSup.findings[0]?.code, P5CrossDomainCompatErrorCode.AmbiguousMultiPartyLink);

  // Duplicate link entries for same Party
  const dupCust = validateP3CustomerIdReference(
    CUST_1,
    [
      makeCustomerRef({ linkId: 'd-1' as PartyRoleLinkId }),
      makeCustomerRef({ linkId: 'd-2' as PartyRoleLinkId }),
    ],
    tenant,
    actor,
  );
  assert.equal(dupCust.valid, false);
  assert.equal(dupCust.findings[0]?.code, P5CrossDomainCompatErrorCode.DuplicateReference);

  const dupSup = validateSupplierPartyLinkCompatibility(
    SUP_1,
    [
      makeSupplierRef({ linkId: 'ds-1' as PartyRoleLinkId }),
      makeSupplierRef({ linkId: 'ds-2' as PartyRoleLinkId }),
    ],
    tenant,
    actor,
  );
  assert.equal(dupSup.valid, false);
  assert.equal(dupSup.findings[0]?.code, P5CrossDomainCompatErrorCode.DuplicateReference);

  // header_unverified & AI actor denied fail-closed
  assert.equal(
    validateP3CustomerIdReference(
      CUST_1,
      [makeCustomerRef()],
      makeTenant({ source: 'header_unverified' }),
      actor,
    ).findings[0]?.code,
    P5CrossDomainCompatErrorCode.UntrustedTenantContext,
  );
  assert.equal(
    validateSupplierPartyLinkCompatibility(
      SUP_1,
      [makeSupplierRef()],
      tenant,
      makeActor({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    ).findings[0]?.code,
    P5CrossDomainCompatErrorCode.AiAuthorityForbidden,
  );
});

// ---------------------------------------------------------------------------
// 6. BigInt Paisa Precision Preservation
// ---------------------------------------------------------------------------

test('06. preserves exact BigInt PaisaAmount precision and rejects floating-point inputs', () => {
  const exact = parsePaisaFromMajor('123456.78');
  const fromBig = verifyBigIntPaisaCompatibility(exact);
  assert.equal(fromBig.valid, true);
  assert.equal(fromBig.value?.amount, 12345678n);
  assert.equal(fromBig.value?.exactIntegerString, '12345678');
  assert.equal(fromBig.value?.isBigIntPreserved, true);
  assert.equal(fromBig.value?.isFloatingPointUsed, false);

  const fromStr = verifyBigIntPaisaCompatibility('999.05');
  assert.equal(fromStr.valid, true);
  assert.equal(fromStr.value?.amount, asPaisa(99905n));

  // Floats and over-precision decimals rejected
  const fromFloat = verifyBigIntPaisaCompatibility(12.34 as unknown as PaisaAmount);
  assert.equal(fromFloat.valid, false);
  assert.equal(fromFloat.findings[0]?.code, P5CrossDomainCompatErrorCode.InvalidPaisaPrecision);

  const fromTooManyDecimals = verifyBigIntPaisaCompatibility('10.123');
  assert.equal(fromTooManyDecimals.valid, false);
  assert.equal(fromTooManyDecimals.findings[0]?.code, P5CrossDomainCompatErrorCode.InvalidPaisaPrecision);
});

// ---------------------------------------------------------------------------
// 7. Programmatic Authority Inventory & Preserved Blockers
// ---------------------------------------------------------------------------

test('07. verifies programmatic cross-domain authority inventory and all preserved P3/P4/P5 blockers', () => {
  const inv = verifyCrossDomainAuthorityInventory();
  assert.equal(inv.valid, true);
  assert.equal(inv.value?.allManifestsVerified, true);
  assert.equal(inv.value?.completenessStatesVerified, true);
  assert.equal(inv.value?.provisionalPermissionPrefixesVerified, true);
  assert.equal(inv.value?.allActionRulesDisallowAi, true);
  assert.equal(inv.value?.rolePermissionMatrixVerified, false);
  assert.equal(inv.value?.preservedBlockerCount, P5_CROSS_DOMAIN_PRESERVED_BLOCKERS.length);

  for (const required of [
    'P3.5_HIGH_01',
    'P3.7.5_PRODUCTION_POSTING_BLOCKER',
    'P3.7.10_READ_ONLY_501_BOUNDARIES',
    'P3.7.13_QUALIFIED_READ_ONLY_ADVISORY',
    'P3.8_READ_ONLY_NON_PERSISTENT',
    'P3.9_READ_ONLY_NON_PERSISTENT',
    'P3.10_PRODUCTION_BLOCKERS',
    'WAREHOUSE_POSTING_DISABLED',
    'MW_GAP_10',
    'P2.4',
    'P5-OD-01',
    'P5-OD-02',
    'P5-OD-05',
    'P5-OD-08',
    'P5-OD-09',
    'SESSION_15_NOT_READY',
    'P5R-F03',
    'P5R-F04',
    'WSB-F05',
    'WSB-F06',
    'WSB-V2-OBS-01',
    'WSB-V2-OBS-02',
    'OD-01..OD-10',
    'PRODUCTION_BLOCKER_A',
    'PRODUCTION_BLOCKER_B',
    'NO_PERSISTED_AUDIT_SINK',
  ]) {
    assert.ok(P5_CROSS_DOMAIN_PRESERVED_BLOCKERS.includes(required as typeof P5_CROSS_DOMAIN_PRESERVED_BLOCKERS[number]));
  }

  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.isProductionReady, false);
  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.isSupplierIdAuthorityDuplicated, false);
  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.isSyncEnvelopeRedefined, false);
  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.isAutoMergeEnabled, false);
  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.isProductionPostingEnabled, false);
  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.isFinancialPrecisionModified, false);
  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.isWarehousePostingEnabled, false);
  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.isReadOnlyBoundaryBypassed, false);
  assert.equal(P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.rolePermissionMatrixVerified, false);
});

// ---------------------------------------------------------------------------
// 8. 10x Determinism & Deep-Frozen Input Immutability
// ---------------------------------------------------------------------------

test('08. guarantees 10x deterministic output with deep-frozen inputs', () => {
  const refs = deepFreeze([makeSupplierRef(), makeCustomerRef()]);
  const tenant = deepFreeze(makeTenant());
  const actor = deepFreeze(makeActor());

  const supBase = JSON.stringify(validateSupplierPartyLinkCompatibility(SUP_1, refs, tenant, actor));
  const custBase = JSON.stringify(validateP3CustomerIdReference(CUST_1, refs, tenant, actor));
  const invBase = JSON.stringify(verifyCrossDomainAuthorityInventory());

  for (let i = 0; i < 10; i += 1) {
    assert.equal(
      JSON.stringify(validateSupplierPartyLinkCompatibility(SUP_1, refs, tenant, actor)),
      supBase,
    );
    assert.equal(
      JSON.stringify(validateP3CustomerIdReference(CUST_1, refs, tenant, actor)),
      custBase,
    );
    assert.equal(JSON.stringify(verifyCrossDomainAuthorityInventory()), invBase);
  }
});
