/**
 * P11.02 — Adversarial Tests for Canonical Analytical Identity & Source Registry
 * (`p11.02.v1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  P11_FOUNDATION_CONTRACT_VERSION,
  asP11DefinitionId,
  asP11DefinitionVersionId,
  asP11IsoUtcTimestamp,
  asP11SourceRecordId,
  type P11AnalyticalTimeMetadata,
  type P11DefinitionVersionMetadata,
  type P11ProvenanceRecord,
  type P11SourceRef,
  type P11TenantContext,
} from '../src/shared/commercialIntelligenceContracts.ts';
import {
  P11_CANONICAL_SOURCE_DOMAIN_OWNERSHIP,
  P11_COMMERCIAL_INTELLIGENCE_NAMESPACE,
  P11_DISAMBIGUATED_DOMAIN_KEY,
  P11_DOMAIN_COLLISION_RESOLUTION,
  P11_IDENTITY_REGISTRY_CONTRACT_VERSION,
  P11_IDENTITY_REGISTRY_NON_CLAIMS,
  P11IdentityErrorCode,
  asP11CanonicalEntityId,
  asP11CanonicalIdentityFingerprint,
  asP11SourceCapabilityId,
  asP11SourceEventRefId,
  asP11SourceRegistrationId,
  asP11SourceSystemKeyId,
  type P11CanonicalAnalyticalEntityIdentity,
  type P11CanonicalSourceRecordRef,
  type P11SourceCapabilityDescriptor,
  type P11SourceEventRef,
  type P11SourceRegistrationEntry,
  type P11SourceRegistrySnapshot,
  type P11SourceSystemIdentity,
} from '../src/shared/commercialIntelligenceIdentityContracts.ts';
import {
  computeP11CanonicalIdentityFingerprint,
  sortP11IdentityErrorsDeterministically,
  validateP11CanonicalAnalyticalEntityIdentity,
  validateP11CanonicalIdentityUniquenessSet,
  validateP11CanonicalSourceRecordRef,
  validateP11DomainCollisionResolution,
  validateP11IdentityIdentifier,
  validateP11IdentityRegistryNonClaims,
  validateP11RegistrationLifecycleTransition,
  validateP11SourceCapabilityDescriptor,
  validateP11SourceEventRef,
  validateP11SourceRegistrationEntry,
  validateP11SourceRegistrySnapshot,
  validateP11SourceSchemaCompatibility,
  validateP11SourceSystemIdentity,
  validateP11TenantScopedCanonicalRef,
} from '../src/shared/commercialIntelligenceIdentityValidators.ts';
import { DomainId } from '../src/shared/constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import { P10_DOMAIN_OWNERSHIP_MATRIX } from '../src/shared/p10CrossDomainIntegrationContracts.ts';
import type { TenantId } from '../src/shared/security.ts';

const asTenantId = (v: string): TenantId => v as TenantId;
const TENANT_A = asTenantId('tenant_alpha');
const TENANT_B = asTenantId('tenant_beta');

function makeTenantContext(overrides: Partial<P11TenantContext> = {}): P11TenantContext {
  return {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
    domainId: DomainId.CommercialIntelligence,
    ...overrides,
  };
}

function makeSourceSystem(
  overrides: Partial<P11SourceSystemIdentity> = {},
): P11SourceSystemIdentity {
  return {
    sourceSystemKeyId: asP11SourceSystemKeyId('cisys_p6_orders'),
    sourceSystem: 'P6',
    sourceDomain: 'P6_SALES_ORDERS',
    namespace: P11_COMMERCIAL_INTELLIGENCE_NAMESPACE,
    ownerDomainLabel: 'P6 Sales Orders',
    isInternalPhaseDomain: true,
    isWorkforcePlaceholder: false,
    p11AccessMode: 'READ_ONLY_CONSUMER',
    p11MayMutate: false,
    ...overrides,
  };
}

function makeP1101SourceRef(overrides: Partial<P11SourceRef> = {}): P11SourceRef {
  return {
    sourceSystem: 'P6',
    sourceContractVersion: 'p6.02.v1',
    sourceRecordId: asP11SourceRecordId('cisrc_order_001'),
    sourceTenantId: TENANT_A,
    tenantSource: 'auth_token',
    externalEntityId: 'ord_001',
    originalReferencePreserved: true,
    isAuthoritativeSource: true,
    ...overrides,
  };
}

function makeCanonicalSourceRecordRef(
  overrides: Partial<P11CanonicalSourceRecordRef> = {},
): P11CanonicalSourceRecordRef {
  return {
    sourceRef: makeP1101SourceRef(),
    sourceSystemKeyId: asP11SourceSystemKeyId('cisys_p6_orders'),
    sourceEntityKind: 'sales_order',
    sourceRecordVersion: 'p6.02.v1',
    effectiveAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
    recordedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:02:00Z'),
    availabilityStatus: 'AVAILABLE',
    ...overrides,
  };
}

function makeSourceEventRef(overrides: Partial<P11SourceEventRef> = {}): P11SourceEventRef {
  return {
    sourceEventRefId: asP11SourceEventRefId('cievt_ord_conf_001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    sourceSystemKeyId: asP11SourceSystemKeyId('cisys_p6_orders'),
    sourceSystem: 'P6',
    sourceDomain: 'P6_SALES_ORDERS',
    externalEventId: 'evt_p6_ord_conf_001',
    eventNamespace: 'core.distribution.sales',
    eventName: 'sales.order.confirmed',
    eventContractVersion: 'p6.02.v1',
    occurredAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
    recordedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:01:00Z'),
    causationRefId: null,
    correlationId: 'corr_001',
    availabilityStatus: 'AVAILABLE',
    p11MayMutate: false,
    ...overrides,
  };
}

function makeProvenance(overrides: Partial<P11ProvenanceRecord> = {}): P11ProvenanceRecord {
  const src = makeP1101SourceRef();
  return {
    tenantId: TENANT_A,
    sourceRefs: [src],
    originalSourceRecordId: src.sourceRecordId,
    qualityStatus: 'VERIFIED',
    attributionClass: 'DIRECT',
    valueState: 'VALUE',
    supportingBasis: null,
    isVerifiedEvidence: true,
    fabricatedOrUnsupported: false,
    preservesOriginalReference: true,
    ...overrides,
  };
}

function makeTime(overrides: Partial<P11AnalyticalTimeMetadata> = {}): P11AnalyticalTimeMetadata {
  return {
    effectiveAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
    recordedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:05:00Z'),
    observedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:01:00Z'),
    timezone: { timeZoneId: 'UTC', utcOffsetMinutes: 0 },
    allowFutureEffectiveAt: false,
    ...overrides,
  };
}

function makeDefVersion(
  overrides: Partial<P11DefinitionVersionMetadata> = {},
): P11DefinitionVersionMetadata {
  return {
    contractVersion: P11_FOUNDATION_CONTRACT_VERSION,
    tenantId: TENANT_A,
    definitionId: asP11DefinitionId('cidef_order_entity'),
    definitionVersionId: asP11DefinitionVersionId('civer_order_entity_v1'),
    semanticVersion: '1.0.0',
    revisionNumber: 1,
    supersedesVersionId: null,
    lifecycleStatus: 'ACTIVE',
    effectiveWindow: {
      validFromUtc: asP11IsoUtcTimestamp('2026-01-01T00:00:00Z'),
      validToUtc: asP11IsoUtcTimestamp('2027-01-01T00:00:00Z'),
    },
    ...overrides,
  };
}

function makeCanonicalEntity(
  overrides: Partial<P11CanonicalAnalyticalEntityIdentity> = {},
): P11CanonicalAnalyticalEntityIdentity {
  const tenantContext = makeTenantContext();
  const canonicalRef = overrides.canonicalRef ?? {
    tenantId: TENANT_A,
    tenantSource: 'auth_token' as const,
    namespace: P11_COMMERCIAL_INTELLIGENCE_NAMESPACE,
    entityKind: 'ANALYTICAL_ORDER' as const,
    canonicalEntityId: asP11CanonicalEntityId('cient_order_001'),
  };
  const sourceRecordRef = overrides.sourceRecordRef ?? makeCanonicalSourceRecordRef();
  const definitionVersion = overrides.definitionVersion ?? makeDefVersion();
  const uniquenessKey = overrides.uniquenessKey ?? 'p6.sales_order.ord_001';
  const compatibilityStatus = overrides.compatibilityStatus ?? 'COMPATIBLE';
  const base: Omit<P11CanonicalAnalyticalEntityIdentity, 'identityFingerprint'> = {
    contractVersion: P11_IDENTITY_REGISTRY_CONTRACT_VERSION,
    tenantContext,
    canonicalRef,
    sourceRecordRef,
    sourceEventRefs: [makeSourceEventRef()],
    aliases: [
      {
        sourceSystemKeyId: sourceRecordRef.sourceSystemKeyId,
        sourceSystem: sourceRecordRef.sourceRef.sourceSystem,
        sourceRecordId: sourceRecordRef.sourceRef.sourceRecordId,
        externalEntityId: sourceRecordRef.sourceRef.externalEntityId,
        isPrimary: true,
        effectiveFromUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
        effectiveToUtc: null,
      },
    ],
    provenance: makeProvenance(),
    definitionVersion,
    time: makeTime(),
    uniquenessKey,
    compatibilityStatus,
    mutatesOperationalRecords: false,
    ...overrides,
  };
  const fp =
    overrides.identityFingerprint ??
    computeP11CanonicalIdentityFingerprint({
      tenantId: base.tenantContext.tenantId,
      canonicalEntityId: base.canonicalRef.canonicalEntityId,
      entityKind: base.canonicalRef.entityKind,
      uniquenessKey: base.uniquenessKey,
      sourceSystemKeyId: base.sourceRecordRef.sourceSystemKeyId,
      sourceSystem: base.sourceRecordRef.sourceRef.sourceSystem,
      sourceRecordId: base.sourceRecordRef.sourceRef.sourceRecordId,
      externalEntityId: base.sourceRecordRef.sourceRef.externalEntityId,
      definitionVersionId: base.definitionVersion.definitionVersionId,
      compatibilityStatus: base.compatibilityStatus,
    });
  return { ...base, identityFingerprint: fp };
}

function makeCapability(
  overrides: Partial<P11SourceCapabilityDescriptor> = {},
): P11SourceCapabilityDescriptor {
  return {
    capabilityId: asP11SourceCapabilityId('cicap_order_read'),
    capabilityKey: 'sales.order.read_only',
    capabilityStatus: 'AVAILABLE',
    contractVersion: 'p6.02.v1',
    requiresExternalDependency: false,
    missingReason: null,
    fabricated: false,
    ...overrides,
  };
}

function makeRegistration(
  overrides: Partial<P11SourceRegistrationEntry> = {},
): P11SourceRegistrationEntry {
  return {
    contractVersion: P11_IDENTITY_REGISTRY_CONTRACT_VERSION,
    registrationId: asP11SourceRegistrationId('cireg_p6_orders_v1'),
    tenantContext: makeTenantContext(),
    sourceSystemIdentity: makeSourceSystem(),
    sourceContractVersion: 'p6.02.v1',
    schemaVersion: '1.2.0',
    minCompatibleVersion: '1.0.0',
    availabilityStatus: 'AVAILABLE',
    trustStatus: 'TRUSTED_AUTHORITATIVE',
    lifecycleStatus: 'ACTIVE',
    capabilities: [
      makeCapability(),
      makeCapability({
        capabilityId: asP11SourceCapabilityId('cicap_live_stream'),
        capabilityKey: 'sales.order.live_event_stream',
        capabilityStatus: 'NOT_IMPLEMENTED',
        contractVersion: null,
        requiresExternalDependency: true,
        missingReason: 'No live event broker is provisioned in repository snapshot.',
      }),
    ],
    registeredAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
    effectiveFromUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
    effectiveToUtc: null,
    revisionNumber: 1,
    supersedesRegistrationId: null,
    p11MayMutateSource: false,
    usesDeterministicNonCryptoFingerprint: true,
    ...overrides,
  };
}

describe('P11.02 — Canonical Analytical Identity & Source Registry', () => {
  it('1. resolves P11/P10 naming collision cleanly without claiming workforce ownership or mutating P10', () => {
    assert.equal(validateP11IdentityRegistryNonClaims(P11_IDENTITY_REGISTRY_NON_CLAIMS).ok, true);
    assert.equal(validateP11DomainCollisionResolution(P11_DOMAIN_COLLISION_RESOLUTION).ok, true);
    assert.equal(P11_IDENTITY_REGISTRY_NON_CLAIMS.p8DeliveryLockSubTier, DELIVERY_LOCK_SUB_TIER);
    assert.equal(P11_IDENTITY_REGISTRY_NON_CLAIMS.canonicalNamespace, P11_COMMERCIAL_INTELLIGENCE_NAMESPACE);
    assert.equal(P11_IDENTITY_REGISTRY_NON_CLAIMS.disambiguatedDomainKey, P11_DISAMBIGUATED_DOMAIN_KEY);
    // P10 placeholder remains untouched and unowned by P11 CI
    assert.equal(P10_DOMAIN_OWNERSHIP_MATRIX.P11.hasCanonicalContractInRepo, false);
    assert.equal(P11_DOMAIN_COLLISION_RESOLUTION.p11ClaimsWorkforceOrEmployeeAuthority, false);
    assert.equal(P11_DOMAIN_COLLISION_RESOLUTION.p10FilesModified, false);

    // Tampered collision claim must fail
    const badCollision = validateP11DomainCollisionResolution({
      ...P11_DOMAIN_COLLISION_RESOLUTION,
      p11ClaimsWorkforceOrEmployeeAuthority: true,
    });
    assert.equal(badCollision.ok, false);

    // Workforce placeholder attempting registration as P11 CI source must fail
    const badWorkforceSys = validateP11SourceSystemIdentity(
      makeSourceSystem({ isWorkforcePlaceholder: true as never }),
    );
    assert.equal(badWorkforceSys.ok, false);
    if (!badWorkforceSys.ok) {
      assert.ok(badWorkforceSys.errors.some((e) => e.code === P11IdentityErrorCode.CollisionBoundaryBreach));
    }

    // Tampered non-claims claiming approved V1.1 roadmap spec or invented names must fail
    const badNc = validateP11IdentityRegistryNonClaims(
      Object.freeze({ ...P11_IDENTITY_REGISTRY_NON_CLAIMS, hasApprovedV11RoadmapSpecInRepo: true }),
    );
    assert.equal(badNc.ok, false);
  });

  it('2. validates canonical identities, tenant isolation, malformed refs, and conflicting source identities', () => {
    const valid = makeCanonicalEntity();
    assert.equal(validateP11CanonicalAnalyticalEntityIdentity(valid, TENANT_A, { requireVerifiedSource: true }).ok, true);

    // Cross-tenant attacks rejected across canonicalRef, sourceRecordRef, sourceEventRef
    assert.equal(
      validateP11TenantScopedCanonicalRef(
        { ...valid.canonicalRef, tenantId: TENANT_B },
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11CanonicalSourceRecordRef(
        makeCanonicalSourceRecordRef({ sourceRef: makeP1101SourceRef({ sourceTenantId: TENANT_B }) }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11SourceEventRef(makeSourceEventRef({ tenantId: TENANT_B }), TENANT_A).ok,
      false,
    );
    // Unverified header source rejected when requireVerifiedSource=true
    assert.equal(
      validateP11SourceEventRef(makeSourceEventRef({ tenantSource: 'header_unverified' }), TENANT_A, {
        requireVerifiedSource: true,
      }).ok,
      false,
    );
    // Self-causing event rejected
    assert.equal(
      validateP11SourceEventRef(
        makeSourceEventRef({ causationRefId: asP11SourceEventRefId('cievt_ord_conf_001') }),
        TENANT_A,
      ).ok,
      false,
    );
    // Malformed identifiers rejected (P10 prefix confusion & whitespace)
    assert.equal(validateP11IdentityIdentifier('ter_abc123', 'p11_canonical_entity').ok, false);
    assert.equal(validateP11IdentityIdentifier('cient_ bad', 'p11_canonical_entity').ok, false);
    assert.equal(validateP11IdentityIdentifier('ievt_abc123', 'p11_source_event_ref').ok, false);

    // Multiple primary aliases rejected
    const multiPrimary = validateP11CanonicalAnalyticalEntityIdentity(
      makeCanonicalEntity({
        aliases: [
          ...valid.aliases,
          {
            sourceSystemKeyId: asP11SourceSystemKeyId('cisys_p6_orders'),
            sourceSystem: 'P6',
            sourceRecordId: asP11SourceRecordId('cisrc_order_002'),
            externalEntityId: 'ord_002',
            isPrimary: true,
            effectiveFromUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
            effectiveToUtc: null,
          },
        ],
      }),
      TENANT_A,
    );
    assert.equal(multiPrimary.ok, false);
    if (!multiPrimary.ok) {
      assert.ok(multiPrimary.errors.some((e) => e.code === P11IdentityErrorCode.ConflictingSourceIdentity));
    }

    // Duplicate & conflicting identity set attacks
    const dupIdEntity = makeCanonicalEntity({ uniquenessKey: 'p6.sales_order.ord_001_dup' });
    const dupRes = validateP11CanonicalIdentityUniquenessSet([valid, dupIdEntity], TENANT_A);
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) {
      assert.ok(dupRes.errors.some((e) => e.code === P11IdentityErrorCode.DuplicateIdentifier));
    }

    const conflictEntity = makeCanonicalEntity({
      canonicalRef: {
        ...valid.canonicalRef,
        canonicalEntityId: asP11CanonicalEntityId('cient_order_999'),
      },
      uniquenessKey: 'p6.sales_order.ord_999',
    });
    const conflictRes = validateP11CanonicalIdentityUniquenessSet([valid, conflictEntity], TENANT_A);
    assert.equal(conflictRes.ok, false);
    if (!conflictRes.ok) {
      assert.ok(conflictRes.errors.some((e) => e.code === P11IdentityErrorCode.ConflictingSourceIdentity));
    }

    // Distinct sourceRecordId but conflicting externalEntityId mapped to another canonicalEntityId
    const extConflictSrcRef = makeP1101SourceRef({ sourceRecordId: asP11SourceRecordId('cisrc_order_777') });
    const extConflictEntity = makeCanonicalEntity({
      canonicalRef: {
        ...valid.canonicalRef,
        canonicalEntityId: asP11CanonicalEntityId('cient_order_777'),
      },
      sourceRecordRef: makeCanonicalSourceRecordRef({ sourceRef: extConflictSrcRef }),
      provenance: makeProvenance({
        sourceRefs: [extConflictSrcRef],
        originalSourceRecordId: extConflictSrcRef.sourceRecordId,
      }),
      aliases: [
        {
          sourceSystemKeyId: asP11SourceSystemKeyId('cisys_p6_orders'),
          sourceSystem: 'P6',
          sourceRecordId: extConflictSrcRef.sourceRecordId,
          externalEntityId: extConflictSrcRef.externalEntityId,
          isPrimary: true,
          effectiveFromUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
          effectiveToUtc: null,
        },
      ],
      uniquenessKey: 'p6.sales_order.ord_777',
    });
    const extConflictRes = validateP11CanonicalIdentityUniquenessSet([valid, extConflictEntity], TENANT_A);
    assert.equal(extConflictRes.ok, false);
    if (!extConflictRes.ok) {
      assert.ok(
        extConflictRes.errors.some(
          (e) =>
            e.code === P11IdentityErrorCode.ConflictingSourceIdentity &&
            e.path.includes('externalEntityId'),
        ),
      );
    }

    // Tampered fingerprint rejected
    const badFp = validateP11CanonicalAnalyticalEntityIdentity(
      makeCanonicalEntity({ identityFingerprint: asP11CanonicalIdentityFingerprint('ciifp_0000000000000000') }),
      TENANT_A,
    );
    assert.equal(badFp.ok, false);
  });

  it('3. enforces source ownership, capability honesty, missing sources, lifecycle transitions, and schema compatibility', () => {
    // Valid registration with explicit NOT_IMPLEMENTED capability passes
    assert.equal(validateP11SourceRegistrationEntry(makeRegistration(), TENANT_A, { requireVerifiedSource: true }).ok, true);

    // Unsupported ownership mismatch (P6 domain claiming P5 sourceSystem)
    assert.equal(
      validateP11SourceSystemIdentity(makeSourceSystem({ sourceSystem: 'P5' })).ok,
      false,
    );
    // EXTERNAL_APPROVED cannot claim TRUSTED_AUTHORITATIVE
    const extAuth = validateP11SourceRegistrationEntry(
      makeRegistration({
        sourceSystemIdentity: makeSourceSystem({
          sourceSystemKeyId: asP11SourceSystemKeyId('cisys_ext_feed'),
          sourceSystem: 'EXTERNAL_DECLARED',
          sourceDomain: 'EXTERNAL_APPROVED',
          ownerDomainLabel: 'External Feed',
          isInternalPhaseDomain: false,
        }),
        sourceContractVersion: 'ext.v1',
        trustStatus: 'TRUSTED_AUTHORITATIVE',
      }),
      TENANT_A,
    );
    assert.equal(extAuth.ok, false);

    // Verify all P5–P10 canonical ownership entries are strictly read-only
    for (const entry of Object.values(P11_CANONICAL_SOURCE_DOMAIN_OWNERSHIP)) {
      assert.equal(entry.p11AccessMode, 'READ_ONLY_CONSUMER');
      assert.equal(entry.p11MayMutate, false);
    }

    // Missing source cannot be ACTIVE or TRUSTED_AUTHORITATIVE
    assert.equal(
      validateP11SourceRegistrationEntry(
        makeRegistration({ availabilityStatus: 'MISSING', lifecycleStatus: 'ACTIVE' }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11SourceRegistrationEntry(
        makeRegistration({ availabilityStatus: 'MISSING', trustStatus: 'TRUSTED_AUTHORITATIVE', lifecycleStatus: 'SUSPENDED' }),
        TENANT_A,
      ).ok,
      false,
    );
    // UNAVAILABLE source cannot be ACTIVE
    assert.equal(
      validateP11SourceRegistrationEntry(
        makeRegistration({ availabilityStatus: 'UNAVAILABLE', lifecycleStatus: 'ACTIVE' }),
        TENANT_A,
      ).ok,
      false,
    );

    // Missing capability without missingReason rejected; fabricated=true rejected; AVAILABLE without contractVersion rejected
    assert.equal(
      validateP11SourceCapabilityDescriptor(
        makeCapability({ capabilityStatus: 'UNAVAILABLE', missingReason: null, contractVersion: null }),
      ).ok,
      false,
    );
    assert.equal(
      validateP11SourceCapabilityDescriptor(makeCapability({ fabricated: true as never })).ok,
      false,
    );
    assert.equal(
      validateP11SourceCapabilityDescriptor(
        makeCapability({ capabilityStatus: 'AVAILABLE', contractVersion: null }),
      ).ok,
      false,
    );

    // Lifecycle transitions
    assert.equal(validateP11RegistrationLifecycleTransition('DRAFT', 'REGISTERED').ok, true);
    assert.equal(validateP11RegistrationLifecycleTransition('REGISTERED', 'ACTIVE').ok, true);
    assert.equal(validateP11RegistrationLifecycleTransition('ACTIVE', 'SUSPENDED').ok, true);
    assert.equal(validateP11RegistrationLifecycleTransition('SUSPENDED', 'ACTIVE').ok, true);
    assert.equal(validateP11RegistrationLifecycleTransition('DEPRECATED', 'RETIRED').ok, true);
    assert.equal(validateP11RegistrationLifecycleTransition('DRAFT', 'ACTIVE').ok, false);
    assert.equal(validateP11RegistrationLifecycleTransition('RETIRED', 'ACTIVE').ok, false);

    // Schema compatibility & unsupported P6 contract version
    assert.equal(validateP11SourceSchemaCompatibility('1.0.0', '1.3.0', '1.5.0').ok, true);
    assert.equal(validateP11SourceSchemaCompatibility('1.2.0', '1.1.0').ok, false);
    assert.equal(validateP11SourceSchemaCompatibility('1.0.0', '2.0.0').ok, false);
    assert.equal(
      validateP11SourceRegistrationEntry(
        makeRegistration({ sourceContractVersion: 'p6.99.v9' }),
        TENANT_A,
      ).ok,
      false,
    );
    // Self-superseding revision rejected; valid revision 2 accepted
    assert.equal(
      validateP11SourceRegistrationEntry(
        makeRegistration({
          revisionNumber: 2,
          supersedesRegistrationId: asP11SourceRegistrationId('cireg_p6_orders_v1'),
        }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11SourceRegistrationEntry(
        makeRegistration({
          registrationId: asP11SourceRegistrationId('cireg_p6_orders_v2'),
          revisionNumber: 2,
          supersedesRegistrationId: asP11SourceRegistrationId('cireg_p6_orders_v1'),
        }),
        TENANT_A,
      ).ok,
      true,
    );
  });

  it('4. detects conflicting registry snapshots, hostile inputs, non-determinism, purity breaches, and barrel leaks', () => {
    const validSnap: P11SourceRegistrySnapshot = {
      contractVersion: P11_IDENTITY_REGISTRY_CONTRACT_VERSION,
      tenantContext: makeTenantContext(),
      entries: [
        makeRegistration(),
        makeRegistration({
          registrationId: asP11SourceRegistrationId('cireg_p7_wh_v1'),
          sourceSystemIdentity: makeSourceSystem({
            sourceSystemKeyId: asP11SourceSystemKeyId('cisys_p7_wh'),
            sourceSystem: 'P7',
            sourceDomain: 'P7_WAREHOUSE_OPERATIONS',
            ownerDomainLabel: 'P7 Warehouse',
          }),
          sourceContractVersion: 'p7.06.v1',
          capabilities: [
            makeCapability({
              capabilityId: asP11SourceCapabilityId('cicap_p7_wf'),
              capabilityKey: 'warehouse.workflow.read_only',
              contractVersion: 'p7.06.v1',
            }),
          ],
        }),
      ],
      capturedAtUtc: asP11IsoUtcTimestamp('2026-12-20T12:00:00Z'),
    };
    const r1 = validateP11SourceRegistrySnapshot(validSnap, TENANT_A, { requireVerifiedSource: true });
    const r2 = validateP11SourceRegistrySnapshot(validSnap, TENANT_A, { requireVerifiedSource: true });
    assert.equal(r1.ok, true);
    assert.deepEqual(r1, r2);

    // Two ACTIVE registrations for the same (P6, P6_SALES_ORDERS) rejected
    const conflictingSnap: P11SourceRegistrySnapshot = {
      ...validSnap,
      entries: [
        makeRegistration(),
        makeRegistration({ registrationId: asP11SourceRegistrationId('cireg_p6_orders_dup') }),
      ],
    };
    const confRes = validateP11SourceRegistrySnapshot(conflictingSnap, TENANT_A);
    assert.equal(confRes.ok, false);
    if (!confRes.ok) {
      assert.ok(confRes.errors.some((e) => e.code === P11IdentityErrorCode.ConflictingSourceIdentity));
    }

    // Hostile inputs: circular, own __proto__, throwing getter
    const circular: Record<string, unknown> = { ...makeRegistration() };
    circular.loop = circular;
    assert.equal(validateP11SourceRegistrationEntry(circular, TENANT_A).ok, false);

    const protoObj = { ...makeRegistration() } as unknown as Record<string, unknown>;
    Object.defineProperty(protoObj, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(validateP11SourceRegistrationEntry(protoObj, TENANT_A).ok, false);

    const throwing = { ...makeRegistration() } as unknown as Record<string, unknown>;
    Object.defineProperty(throwing, 'registrationId', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    assert.equal(validateP11SourceRegistrationEntry(throwing, TENANT_A).ok, false);

    // Deterministic error sorting
    const sorted = sortP11IdentityErrorsDeterministically([
      { code: P11IdentityErrorCode.MalformedInput, path: 'z', message: 'm' },
      { code: P11IdentityErrorCode.InvalidIdentifier, path: 'a', message: 'm' },
    ]);
    assert.equal(sorted[0].path, 'a');

    // Static purity scan (comment-stripped)
    for (const file of [
      'src/shared/commercialIntelligenceIdentityContracts.ts',
      'src/shared/commercialIntelligenceIdentityValidators.ts',
    ]) {
      const code = fs
        .readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      for (const tok of [
        'Date.now(',
        'new Date(',
        'Math.random(',
        'parseFloat(',
        'process.env',
        'require(',
        'node:fs',
        'node:crypto',
        'fetch(',
      ]) {
        assert.equal(code.includes(tok), false, `Forbidden token ${tok} in ${file}`);
      }
    }

    // Barrel isolation: src/shared/index.ts must NOT export P11.02 modules
    const idx = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(idx.includes('commercialIntelligence'), false);
  });
});
