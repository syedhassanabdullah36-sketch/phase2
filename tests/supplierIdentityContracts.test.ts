/**
 * DISTROVA — P4.3 Adversarial Test Suite
 * Pure Supplier Master Contracts & Procurement Identity Governance (`p4.3.v1`).
 *
 * NOTE: Pure, deterministic, in-memory contract tests ONLY.
 * Does NOT prove database-level uniqueness, concurrency, tenant isolation,
 * external legal/tax verification, or production authorization enforcement.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { asProductId, type CategoryId, type SupplierId } from '../src/shared/catalogue.ts';
import { asUnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  ApprovalLifecycleStatus,
  asApprovalId,
  asSupplierOfferId,
} from '../src/shared/procurementContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  SUPPLIER_CONTRACT_VERSION,
  SUPPLIER_GOVERNANCE_NON_CLAIMS,
  SUPPLIER_INHERITED_OWNER_DECISIONS,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  SupplierClassification,
  SupplierGovernanceErrorCode,
  SupplierLifecycleStatus,
  SupplierVerificationStatus,
  type ExternalSupplierReference,
  type SuppliedEvidenceProvenance,
  type SupplierCommercialRelationshipRecord,
  type SupplierProcurementProfileRecord,
} from '../src/shared/supplierIdentityContracts.ts';
import {
  detectSupplierHostileInput,
  evaluateSupplierProcurementEligibility,
  normalizeExternalSupplierCode,
  serializeSupplierDeterministically,
  validateCanonicalSupplierRef,
  validateEffectiveDateWindow,
  validateEffectiveDateWindowsNoOverlap,
  validateNoDuplicateExternalSupplierRefs,
  validateSupplierCommercialRelationship,
  validateSupplierLifecycleTransition,
  validateSupplierProcurementProfile,
  validateSupplierProductMappings,
} from '../src/shared/supplierIdentityValidators.ts';
import { asWarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const SUP_1 = 'sup-canonical-001' as SupplierId;
const SUP_2 = 'sup-canonical-002' as SupplierId;
const PROD_1 = asProductId('prod-001');
const PROD_2 = asProductId('prod-002');
const CAT_1 = 'cat-beverages' as CategoryId;
const UNIT_EA = asUnitId('unit-ea');
const WH_A1 = asWarehouseId('WH-A1');
const WH_A2 = asWarehouseId('WH-A2');
const BIZ_DATE = '2026-12-24';
const SUPPLIED_AT = '2026-12-24T09:00:00Z';

function makeProvenance(
  overrides: Partial<SuppliedEvidenceProvenance> = {},
): SuppliedEvidenceProvenance {
  return Object.freeze({
    sourceSystem: 'manual_onboarding_form',
    sourceRefId: 'form-001',
    suppliedAt: SUPPLIED_AT,
    suppliedBy: 'actor-buyer-1',
    isSupplierSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
    ...overrides,
  });
}

function makeExtRef(
  overrides: Partial<ExternalSupplierReference> = {},
): ExternalSupplierReference {
  const externalCode = overrides.externalCode ?? 'ERP-001';
  return Object.freeze({
    tenantId: TENANT_A,
    supplierId: SUP_1,
    namespace: 'ERP',
    externalCode,
    normalizedExternalCode: normalizeExternalSupplierCode(externalCode),
    isCanonicalIdentity: false,
    isTrustworthyAuthority: false,
    provenance: makeProvenance(),
    ...overrides,
  });
}

function makeProfile(
  overrides: Partial<SupplierProcurementProfileRecord> = {},
): SupplierProcurementProfileRecord {
  return Object.freeze({
    identity: Object.freeze({
      tenantId: TENANT_A,
      supplierId: SUP_1,
      identitySource: 'canonical_catalogue_ref' as const,
      isSupplierMasterPersisted: false as const,
    }),
    legalName: 'Indus Beverages Distribution Pvt Ltd',
    displayName: 'Indus Beverages',
    permittedAliases: Object.freeze(['IBD']),
    classification: SupplierClassification.AuthorizedDistributor,
    coveredCategoryIds: Object.freeze([CAT_1]),
    coveredPrincipalIds: Object.freeze([]),
    coveredBrandIds: Object.freeze([]),
    contactRefs: Object.freeze([
      Object.freeze({
        contactRefId: 'ct-1',
        departmentLabel: 'Sales Desk',
        roleTitle: 'Account Coordinator',
        businessChannelType: 'business_email' as const,
        businessChannelValue: 'orders@example-distributor.invalid',
        isPersonalPii: false as const,
      }),
    ]),
    addressRefs: Object.freeze([
      Object.freeze({
        addressRefId: 'addr-1',
        addressKind: 'dispatch_depot' as const,
        city: 'Lahore',
        region: 'Punjab',
        countryCode: 'PK',
        postalCode: '54000',
        externalLocationRef: null,
      }),
    ]),
    taxRegistrations: Object.freeze([
      Object.freeze({
        identifierType: 'NTN' as const,
        rawIdentifier: '0000000-0',
        jurisdictionCode: 'PK',
        verificationState: 'UNVERIFIED_EVIDENCE' as const,
        taxPolicyRef: Object.freeze({
          decisionId: 'OD-06' as const,
          resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED' as const,
          value: null,
          signOffEvidenceRef: null,
        }),
      }),
    ]),
    externalReferences: Object.freeze([makeExtRef()]),
    lifecycleStatus: SupplierLifecycleStatus.Active,
    verificationStatus: SupplierVerificationStatus.EvidenceSubmitted,
    statusReason: null,
    effectiveWindow: Object.freeze({
      validFrom: '2026-01-01',
      validUntil: '2027-12-31',
    }),
    provenance: makeProvenance(),
    isAuthoritativeSupplierMaster: false as const,
    ...overrides,
  });
}

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return Object.freeze({
    actorId: 'actor-owner-1',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['owner'],
    permissions: Object.values(SUPPLIER_PROVISIONAL_PERMISSIONS),
    ...overrides,
  });
}

function makeTenantCtx(
  tenantId = TENANT_A,
  source: TenantContext['source'] = 'auth_token',
): TenantContext {
  return Object.freeze({
    tenantId,
    isolationMode: 'strict_row_scoped',
    source,
  });
}

function makeWhGrant(allowed = [WH_A1], tenantId = TENANT_A): WarehouseAccessGrant {
  return Object.freeze({
    status: 'explicit_allowlist',
    tenantId,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: allowed,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  });
}

function makeRelationship(
  overrides: Partial<SupplierCommercialRelationshipRecord> = {},
): SupplierCommercialRelationshipRecord {
  return Object.freeze({
    tenantId: TENANT_A,
    supplierId: SUP_1,
    warehouseId: WH_A1,
    supportedProductIds: Object.freeze([PROD_1]),
    productMappings: Object.freeze([
      Object.freeze({
        tenantId: TENANT_A,
        supplierId: SUP_1,
        productId: PROD_1,
        supplierSku: 'SUP-SKU-01',
        baseUnitId: UNIT_EA,
        packagingId: null,
        productActiveForOrdering: true,
        effectiveWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: null }),
        provenance: makeProvenance(),
      }),
    ]),
    offerRefs: Object.freeze([asSupplierOfferId('off-1')]),
    priceListRefs: Object.freeze(['PL-2026-Q4']),
    moqConstraints: Object.freeze([
      Object.freeze({
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        minimumOrderQty: asScaledQuantity(12_000n),
        packMultipleQty: asScaledQuantity(6_000n),
        allowBelowMoqOverrideRef: null,
      }),
    ]),
    leadTimeCommitments: Object.freeze([
      Object.freeze({
        supplierId: SUP_1,
        productId: PROD_1,
        warehouseId: WH_A1,
        committedLeadTimeDays: 3,
        agreedDeliveryDate: null,
        sourceRef: 'contract-001',
      }),
    ]),
    creditTermsRef: Object.freeze({
      termsCode: 'NET15',
      creditDays: 15,
      earlyPaymentDiscountRate: null,
      earlyPaymentDays: null,
    }),
    freightRefs: Object.freeze([]),
    commercialWindow: Object.freeze({ validFrom: '2026-01-01', validUntil: '2027-12-31' }),
    preferredDesignation: null,
    unresolvedPolicyInputs: Object.freeze([
      Object.freeze({
        decisionId: 'OD-05' as const,
        resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED' as const,
        value: null,
        signOffEvidenceRef: null,
      }),
    ]),
    provenance: makeProvenance(),
    duplicatesP42OfferAuthority: false as const,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// 1. Non-Claims & Identity Boundary
// ---------------------------------------------------------------------------

test('P4.3 enforces non-claims, canonical SupplierId reuse, and OD-01–OD-10 preservation', () => {
  assert.equal(SUPPLIER_CONTRACT_VERSION, 'p4.3.v1');
  assert.equal(SUPPLIER_GOVERNANCE_NON_CLAIMS.isSupplierMasterAuthority, false);
  assert.equal(SUPPLIER_GOVERNANCE_NON_CLAIMS.isCanonicalIdentityAuthority, false);
  assert.equal(SUPPLIER_GOVERNANCE_NON_CLAIMS.isPersisted, false);
  assert.equal(SUPPLIER_GOVERNANCE_NON_CLAIMS.isDatabaseUnique, false);
  assert.equal(SUPPLIER_GOVERNANCE_NON_CLAIMS.isTaxOrLegalVerificationPerformed, false);
  assert.equal(SUPPLIER_GOVERNANCE_NON_CLAIMS.isAuditSinkPersisted, false);
  assert.equal(SUPPLIER_GOVERNANCE_NON_CLAIMS.rolePermissionMatrixVerified, false);
  assert.equal(SUPPLIER_GOVERNANCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.equal(SUPPLIER_INHERITED_OWNER_DECISIONS.length, 10);

  const profile = makeProfile();
  assert.equal(validateSupplierProcurementProfile(profile, TENANT_A).valid, true);
  assert.equal(validateCanonicalSupplierRef(null, TENANT_A).valid, false);
  assert.equal(validateCanonicalSupplierRef(profile.identity, TENANT_B).valid, false);
});

// ---------------------------------------------------------------------------
// 2. Duplicate & Conflicting External Identifiers
// ---------------------------------------------------------------------------

test('Rejects duplicate external references, malformed codes, and conflicting SupplierId mappings', () => {
  const dup = validateNoDuplicateExternalSupplierRefs(
    [makeExtRef({ externalCode: 'ERP-01' }), makeExtRef({ externalCode: 'erp 01' })],
    TENANT_A,
  );
  assert.equal(dup.valid, false);
  assert.ok(dup.findings.some((f) => f.code === SupplierGovernanceErrorCode.DuplicateExternalRef));

  const conflict = validateNoDuplicateExternalSupplierRefs(
    [
      makeExtRef({ externalCode: 'VEND-99', supplierId: SUP_1 }),
      makeExtRef({ externalCode: 'vend 99', supplierId: SUP_2 }),
    ],
    TENANT_A,
  );
  assert.equal(conflict.valid, false);
  assert.ok(conflict.findings.some((f) => f.code === SupplierGovernanceErrorCode.ConflictingExternalRefMapping));

  const badClaim = validateNoDuplicateExternalSupplierRefs(
    [makeExtRef({ isCanonicalIdentity: true as unknown as false, tenantId: TENANT_B })],
    TENANT_A,
  );
  assert.equal(badClaim.valid, false);
  assert.ok(badClaim.findings.some((f) => f.code === SupplierGovernanceErrorCode.TenantMismatch));
  assert.ok(badClaim.findings.some((f) => f.code === SupplierGovernanceErrorCode.ExternalRefNotCanonical));
});

// ---------------------------------------------------------------------------
// 3. Supplier Lifecycle State Machine
// ---------------------------------------------------------------------------

test('Enforces supplier lifecycle transitions, terminal lock, SoD, AI denial, and unverified header', () => {
  const ok = validateSupplierLifecycleTransition({
    from: SupplierLifecycleStatus.PendingReview,
    to: SupplierLifecycleStatus.Active,
    providedEvidence: ['manual_review_evidence', 'approval_evidence'],
    principal: makePrincipal({ actorId: 'actor-owner' }),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    creatorActorId: 'actor-buyer',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.value?.rolePermissionMatrixVerified, false);

  // Direct Blocked -> Active must fail
  const blockedJump = validateSupplierLifecycleTransition({
    from: SupplierLifecycleStatus.Blocked,
    to: SupplierLifecycleStatus.Active,
    providedEvidence: ['approval_evidence'],
    principal: makePrincipal({ actorId: 'actor-owner' }),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
    creatorActorId: 'actor-buyer',
  });
  assert.equal(blockedJump.valid, false);
  assert.ok(blockedJump.findings.some((f) => f.code === SupplierGovernanceErrorCode.IllegalLifecycleTransition));

  // Terminal Archived locked
  const archived = validateSupplierLifecycleTransition({
    from: SupplierLifecycleStatus.Archived,
    to: SupplierLifecycleStatus.Active,
    providedEvidence: [],
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
  });
  assert.equal(archived.valid, false);
  assert.ok(archived.findings.some((f) => f.code === SupplierGovernanceErrorCode.TerminalStateLocked));

  // Self-transition rejected
  const selfTx = validateSupplierLifecycleTransition({
    from: SupplierLifecycleStatus.Active,
    to: SupplierLifecycleStatus.Active,
    providedEvidence: [],
    principal: makePrincipal(),
    tenantContext: makeTenantCtx(),
    targetTenantId: TENANT_A,
  });
  assert.equal(selfTx.valid, false);
  assert.ok(selfTx.findings.some((f) => f.code === SupplierGovernanceErrorCode.SelfTransitionRejected));

  // AI + SoD + unverified header + missing permission despite role label
  const badAuth = validateSupplierLifecycleTransition({
    from: SupplierLifecycleStatus.PendingReview,
    to: SupplierLifecycleStatus.Active,
    providedEvidence: [],
    principal: makePrincipal({ actorId: 'ai-1', actorKind: ActorKind.AiAgent, permissions: [] }),
    tenantContext: makeTenantCtx(TENANT_A, 'header_unverified'),
    targetTenantId: TENANT_A,
    creatorActorId: 'ai-1',
  });
  assert.equal(badAuth.valid, false);
  assert.ok(badAuth.findings.some((f) => f.code === SupplierGovernanceErrorCode.AiMutationForbidden));
  assert.ok(badAuth.findings.some((f) => f.code === SupplierGovernanceErrorCode.SegregationOfDutiesViolation));
  assert.ok(badAuth.findings.some((f) => f.code === SupplierGovernanceErrorCode.TenantContextUnverified));
  assert.ok(badAuth.findings.some((f) => f.code === SupplierGovernanceErrorCode.MissingTransitionEvidence));
});

// ---------------------------------------------------------------------------
// 4. Eligibility, Cross-Tenant & Cross-Warehouse
// ---------------------------------------------------------------------------

test('Rejects missing, inactive, suspended, blocked, archived, unverified, expired, and unauthorized-WH suppliers', () => {
  assert.equal(
    evaluateSupplierProcurementEligibility({ profile: null, expectedTenantId: TENANT_A, businessDate: BIZ_DATE }).valid,
    false,
  );
  assert.equal(
    evaluateSupplierProcurementEligibility({
      profile: makeProfile(),
      expectedTenantId: TENANT_A,
      targetWarehouseId: WH_A1,
      warehouseAccessGrant: makeWhGrant([WH_A1]),
      businessDate: BIZ_DATE,
    }).valid,
    true,
  );

  for (const status of [
    SupplierLifecycleStatus.Inactive,
    SupplierLifecycleStatus.Suspended,
    SupplierLifecycleStatus.Blocked,
    SupplierLifecycleStatus.Archived,
    SupplierLifecycleStatus.UnverifiedDraft,
  ]) {
    const res = evaluateSupplierProcurementEligibility({
      profile: makeProfile({ lifecycleStatus: status }),
      expectedTenantId: TENANT_A,
      businessDate: BIZ_DATE,
    });
    assert.equal(res.valid, false, `Expected ${status} to be ineligible`);
  }

  // Unverified verification status + expired window + denied WH + cross-tenant
  const unverified = evaluateSupplierProcurementEligibility({
    profile: makeProfile({
      verificationStatus: SupplierVerificationStatus.Unverified,
      effectiveWindow: { validFrom: '2025-01-01', validUntil: '2025-12-31' },
    }),
    expectedTenantId: TENANT_A,
    targetWarehouseId: WH_A2,
    warehouseAccessGrant: makeWhGrant([WH_A1]),
    businessDate: BIZ_DATE,
  });
  assert.equal(unverified.valid, false);
  assert.ok(unverified.findings.some((f) => f.code === SupplierGovernanceErrorCode.WarehouseAccessDenied));
  assert.ok(unverified.findings.some((f) => f.code === SupplierGovernanceErrorCode.SupplierIneligible));

  const crossTenant = evaluateSupplierProcurementEligibility({
    profile: makeProfile(),
    expectedTenantId: TENANT_B,
    businessDate: BIZ_DATE,
  });
  assert.equal(crossTenant.valid, false);
  assert.ok(crossTenant.findings.some((f) => f.code === SupplierGovernanceErrorCode.TenantMismatch));
});

// ---------------------------------------------------------------------------
// 5. Effective Dates & Overlap Detection
// ---------------------------------------------------------------------------

test('Rejects invalid date ranges and overlapping validity windows', () => {
  assert.equal(
    validateEffectiveDateWindow({ validFrom: '2026-12-31', validUntil: '2026-01-01' }).valid,
    false,
  );
  const overlap = validateEffectiveDateWindowsNoOverlap([
    { scopeKey: 't1:s1:p1', window: { validFrom: '2026-01-01', validUntil: '2026-06-30' } },
    { scopeKey: 't1:s1:p1', window: { validFrom: '2026-06-30', validUntil: '2026-12-31' } },
  ]);
  assert.equal(overlap.valid, false);
  assert.ok(overlap.findings.some((f) => f.code === SupplierGovernanceErrorCode.OverlappingValidityWindow));

  const nonOverlap = validateEffectiveDateWindowsNoOverlap([
    { scopeKey: 't1:s1:p1', window: { validFrom: '2026-01-01', validUntil: '2026-06-30' } },
    { scopeKey: 't1:s1:p1', window: { validFrom: '2026-07-01', validUntil: null } },
  ]);
  assert.equal(nonOverlap.valid, true);
});

// ---------------------------------------------------------------------------
// 6. Product Mapping & Commercial Relationship Consistency
// ---------------------------------------------------------------------------

test('Rejects duplicate/conflicting SKU mappings and contradictory commercial evidence', () => {
  const baseMapping = makeRelationship().productMappings[0];
  const mapConflict = validateSupplierProductMappings(
    [
      baseMapping,
      { ...baseMapping, productId: PROD_2 },
    ],
    TENANT_A,
    SUP_1,
  );
  assert.equal(mapConflict.valid, false);
  assert.ok(mapConflict.findings.some((f) => f.code === SupplierGovernanceErrorCode.ConflictingSkuMapping));

  // Contradictory relationship: negative lead time, unsupported MOQ product, bad preferred designation
  const badRel = validateSupplierCommercialRelationship(
    makeRelationship({
      moqConstraints: [
        {
          productId: PROD_2,
          baseUnitId: UNIT_EA,
          minimumOrderQty: asScaledQuantity(5_000n),
          packMultipleQty: asScaledQuantity(5_000n),
          allowBelowMoqOverrideRef: null,
        },
      ],
      leadTimeCommitments: [
        {
          supplierId: SUP_2,
          productId: PROD_1,
          warehouseId: WH_A1,
          committedLeadTimeDays: -2,
          agreedDeliveryDate: null,
          sourceRef: 'bad',
        },
      ],
      preferredDesignation: {
        tenantId: TENANT_A,
        supplierId: SUP_1,
        scopeKind: 'tenant_product',
        warehouseId: null,
        categoryId: null,
        productId: PROD_1,
        effectiveWindow: { validFrom: '2026-01-01', validUntil: null },
        rationale: '',
        approvalEvidence: {
          approvalId: asApprovalId('appr-ai'),
          tenantId: TENANT_A,
          warehouseId: null,
          subjectType: 'purchase_order_revision',
          subjectId: 'x',
          subjectRevision: 1,
          status: ApprovalLifecycleStatus.Approved,
          approverActorId: 'ai-1',
          creatorActorId: 'buyer-1',
          approverActorKind: ActorKind.AiAgent,
          approverPermissionGranted: false,
          decisionReason: 'auto',
          decidedAt: SUPPLIED_AT,
          expiresAt: null,
          payloadHash: 'sha256:x',
        },
        isAutomatedAiSelection: false,
      },
      unresolvedPolicyInputs: [
        {
          decisionId: 'OD-06',
          resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
          value: 'TAX_RECOVERABLE',
          signOffEvidenceRef: null,
        },
      ],
    }),
    makeProfile({ lifecycleStatus: SupplierLifecycleStatus.Suspended }),
    BIZ_DATE,
  );
  assert.equal(badRel.valid, false);
  assert.ok(badRel.findings.some((f) => f.code === SupplierGovernanceErrorCode.ContradictoryCommercialEvidence));
  assert.ok(badRel.findings.some((f) => f.code === SupplierGovernanceErrorCode.InvalidPreferredDesignation));
  assert.ok(badRel.findings.some((f) => f.code === SupplierGovernanceErrorCode.UnresolvedOwnerDecision));

  // Valid baseline relationship succeeds
  assert.equal(
    validateSupplierCommercialRelationship(makeRelationship(), makeProfile(), BIZ_DATE).valid,
    true,
  );
});

// ---------------------------------------------------------------------------
// 7. Hostile Input, Disallowed PII, Determinism & Immutability
// ---------------------------------------------------------------------------

test('Rejects prototype pollution, disallowed PII, unverified claims; preserves determinism and immutability', () => {
  const polluted = JSON.parse('{"__proto__":{"x":1},"cnic":"12345"}');
  const hostile = detectSupplierHostileInput(polluted);
  assert.equal(hostile.valid, false);
  assert.ok(hostile.findings.some((f) => f.code === SupplierGovernanceErrorCode.PrototypePollutionKey));
  assert.ok(hostile.findings.some((f) => f.code === SupplierGovernanceErrorCode.DisallowedPiiField));

  const badTax = validateSupplierProcurementProfile(
    makeProfile({
      taxRegistrations: [
        {
          identifierType: 'NTN',
          rawIdentifier: '0000000-0',
          jurisdictionCode: 'PK',
          verificationState: 'EXTERNALLY_VERIFIED' as unknown as 'UNVERIFIED_EVIDENCE',
          taxPolicyRef: {
            decisionId: 'OD-06',
            resolutionState: 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED',
            value: null,
            signOffEvidenceRef: null,
          },
        },
      ],
    }),
    TENANT_A,
  );
  assert.equal(badTax.valid, false);
  assert.ok(
    badTax.findings.some(
      (f) => f.code === SupplierGovernanceErrorCode.ClaimedExternalVerificationForbidden,
    ),
  );

  // Determinism & frozen input safety + BigInt exact preservation
  const rel = makeRelationship();
  const s1 = serializeSupplierDeterministically(
    validateSupplierCommercialRelationship(rel, makeProfile(), BIZ_DATE),
  );
  const s2 = serializeSupplierDeterministically(
    validateSupplierCommercialRelationship(rel, makeProfile(), BIZ_DATE),
  );
  assert.equal(s1, s2);
  assert.equal(Object.isFrozen(rel), true);
  assert.equal(rel.moqConstraints[0].minimumOrderQty, 12_000n);
});
