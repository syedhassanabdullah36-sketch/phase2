/**
 * P11.01 — Adversarial Tests for Commercial Intelligence Domain Foundation
 * & Shared Invariants (`p11.01.v1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { DELIVERY_LOCK_SUB_TIER } from '../src/shared/deliveryContracts.ts';
import {
  P11_EXTERNAL_DOMAIN_OWNERSHIP_BOUNDARIES,
  P11_FOUNDATION_CONTRACT_VERSION,
  P11_FOUNDATION_NON_CLAIMS,
  P11DomainErrorCode,
  asP11DefinitionId,
  asP11DefinitionVersionId,
  asP11FactId,
  asP11Fingerprint,
  asP11IsoUtcTimestamp,
  asP11SourceRecordId,
  type P11AnalyticalEntityEnvelope,
  type P11AnalyticalTimeMetadata,
  type P11DefinitionVersionMetadata,
  type P11FactId,
  type P11ProvenanceRecord,
  type P11SourceRef,
  type P11TenantContext,
  type P11TenantScopedRef,
} from '../src/shared/commercialIntelligenceContracts.ts';
import {
  computeP11DeterministicFingerprint,
  sortP11ErrorsDeterministically,
  validateP11AnalyticalEntityEnvelope,
  validateP11AnalyticalTimeMetadata,
  validateP11DefinitionVersionMetadata,
  validateP11FoundationNonClaims,
  validateP11Identifier,
  validateP11ProvenanceRecord,
  validateP11SemanticVersionCompatibility,
  validateP11SourceRef,
  validateP11TenantContext,
  validateP11TenantScopedRef,
  validateP11TimezoneMetadata,
  validateP11UniqueIdentifiers,
} from '../src/shared/commercialIntelligenceValidators.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';

const asTenantId = (v: string): TenantId => v as TenantId;
const asActorId = (v: string): ActorId => v as ActorId;

const TENANT_A = asTenantId('tenant_alpha');
const TENANT_B = asTenantId('tenant_beta');
const ACTOR_ANALYST = asActorId('user:ci_analyst_01');

function makeTenantContext(
  overrides: Partial<P11TenantContext> = {},
): P11TenantContext {
  return {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
    domainId: DomainId.CommercialIntelligence,
    ...overrides,
  };
}

function makeSourceRef(overrides: Partial<P11SourceRef> = {}): P11SourceRef {
  return {
    sourceSystem: 'P6',
    sourceContractVersion: 'p6.02.v1',
    sourceRecordId: asP11SourceRecordId('cisrc_order_1001'),
    sourceTenantId: TENANT_A,
    tenantSource: 'auth_token',
    externalEntityId: 'ord_1001',
    originalReferencePreserved: true,
    isAuthoritativeSource: true,
    ...overrides,
  };
}

function makeProvenance(
  overrides: Partial<P11ProvenanceRecord> = {},
): P11ProvenanceRecord {
  const src = makeSourceRef();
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

function makeTime(
  overrides: Partial<P11AnalyticalTimeMetadata> = {},
): P11AnalyticalTimeMetadata {
  return {
    effectiveAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00Z'),
    recordedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:05:00Z'),
    observedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:01:00Z'),
    timezone: {
      timeZoneId: 'Asia/Karachi',
      utcOffsetMinutes: 300,
    },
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
    definitionId: asP11DefinitionId('cidef_rev_signal'),
    definitionVersionId: asP11DefinitionVersionId('civer_rev_signal_v1'),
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

function makeEnvelope(
  overrides: Partial<P11AnalyticalEntityEnvelope<P11FactId>> = {},
): P11AnalyticalEntityEnvelope<P11FactId> {
  const tenantContext = makeTenantContext();
  const entityRef: P11TenantScopedRef<P11FactId> = {
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    entityKind: 'p11_fact',
    id: asP11FactId('cif_sales_fact_001'),
  };
  const time = makeTime();
  const provenance = makeProvenance();
  const definitionVersion = makeDefVersion();
  const base = {
    contractVersion: P11_FOUNDATION_CONTRACT_VERSION,
    tenantContext,
    entityRef,
    time,
    provenance,
    definitionVersion,
    actorId: ACTOR_ANALYST,
    actorKind: ActorKind.HumanUser,
    mutatesOperationalRecords: false as const,
    ...overrides,
  };
  const fp =
    overrides.deterministicFingerprint ??
    computeP11DeterministicFingerprint({
      tenantId: base.tenantContext.tenantId,
      entityKind: base.entityRef.entityKind,
      entityId: base.entityRef.id,
      effectiveAtUtc: base.time.effectiveAtUtc,
      recordedAtUtc: base.time.recordedAtUtc,
      observedAtUtc: base.time.observedAtUtc,
      originalSourceRecordId: base.provenance.originalSourceRecordId,
      qualityStatus: base.provenance.qualityStatus,
      attributionClass: base.provenance.attributionClass,
      valueState: base.provenance.valueState,
      definitionVersionId: base.definitionVersion.definitionVersionId,
      semanticVersion: base.definitionVersion.semanticVersion,
    });
  return { ...base, deterministicFingerprint: fp };
}

describe('P11.01 — Commercial Intelligence Domain Foundation & Shared Invariants', () => {
  it('1. validates non-claims ledger, host domain, ownership boundaries, and P8 delivery lock', () => {
    const ncRes = validateP11FoundationNonClaims(P11_FOUNDATION_NON_CLAIMS);
    assert.equal(ncRes.ok, true);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hostDomainId, DomainId.CommercialIntelligence);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.p8DeliveryLockSubTier, '5.75');
    assert.equal(DELIVERY_LOCK_SUB_TIER, '5.75');
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hasP11WorkforceOrEmployeeAuthority, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hasP11RoadmapSpecDocumentInRepo, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.isProductionReady, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.isPersisted, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hasForecastingEngine, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hasMetricRegistryOrCalculationEngine, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hasRecommendationOrAiLogic, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hasAccountingOrFinancialPosting, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hasSnapshotStorageOrRestatement, false);
    assert.equal(P11_FOUNDATION_NON_CLAIMS.hasOperationalMutationContracts, false);

    // Non-claims tamper must fail
    const badNc = validateP11FoundationNonClaims({
      ...P11_FOUNDATION_NON_CLAIMS,
      isProductionReady: true,
    });
    assert.equal(badNc.ok, false);

    // P5–P10 remain read-only
    for (const key of ['P5', 'P6', 'P7', 'P8', 'P9', 'P10'] as const) {
      assert.equal(P11_EXTERNAL_DOMAIN_OWNERSHIP_BOUNDARIES[key].p11AccessMode, 'READ_ONLY_CONSUMER');
      assert.equal(P11_EXTERNAL_DOMAIN_OWNERSHIP_BOUNDARIES[key].p11MayMutate, false);
    }
  });

  it('2. validates tenant context, cross-tenant rejection, duplicate IDs, and malformed identifiers', () => {
    assert.equal(validateP11TenantContext(makeTenantContext(), { requireVerifiedSource: true }).ok, true);
    assert.equal(validateP11TenantContext(makeTenantContext({ tenantId: '' as TenantId })).ok, false);
    assert.equal(
      validateP11TenantContext(makeTenantContext({ source: 'header_unverified' }), {
        requireVerifiedSource: true,
      }).ok,
      false,
    );
    assert.equal(
      validateP11TenantContext(
        makeTenantContext({ domainId: DomainId.CoreDistribution as never }),
      ).ok,
      false,
    );

    // Prefixed identifiers
    assert.equal(validateP11Identifier('cif_fact_001', 'p11_fact').ok, true);
    assert.equal(validateP11Identifier('cid_dim_001', 'p11_dimension').ok, true);
    assert.equal(validateP11Identifier('cim_metric_001', 'p11_metric').ok, true);
    assert.equal(validateP11Identifier('cis_snap_001', 'p11_snapshot').ok, true);
    assert.equal(validateP11Identifier('cir_reco_001', 'p11_recommendation').ok, true);
    assert.equal(validateP11Identifier('cisrc_src_001', 'p11_source_record').ok, true);
    assert.equal(validateP11Identifier('cidef_def_001', 'p11_definition').ok, true);
    assert.equal(validateP11Identifier('civer_ver_001', 'p11_definition_version').ok, true);

    // Malformed & wrong-prefix IDs
    assert.equal(validateP11Identifier('cid_wrong_001', 'p11_fact').ok, false);
    assert.equal(validateP11Identifier('cif_a', 'p11_fact').ok, false);
    assert.equal(validateP11Identifier(' cif_fact_001 ', 'p11_fact').ok, false);
    assert.equal(validateP11Identifier('cif_bad\nid', 'p11_fact').ok, false);

    // Duplicate detection in batch
    const dupRes = validateP11UniqueIdentifiers(
      ['cif_fact_001', 'cif_fact_002', 'cif_fact_001'],
      'p11_fact',
    );
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) {
      assert.ok(dupRes.errors.some((e) => e.code === P11DomainErrorCode.DuplicateIdentifier));
    }

    // Cross-tenant scoped ref rejection
    const crossRef = validateP11TenantScopedRef(
      {
        tenantId: TENANT_B,
        tenantSource: 'auth_token',
        entityKind: 'p11_fact',
        id: 'cif_fact_001',
      },
      TENANT_A,
      'p11_fact',
    );
    assert.equal(crossRef.ok, false);
    if (!crossRef.ok) {
      assert.ok(crossRef.errors.some((e) => e.code === P11DomainErrorCode.TenantMismatch));
    }
  });

  it('3. enforces analytical time ordering, timezone rules, and timestamp edge cases', () => {
    assert.equal(validateP11AnalyticalTimeMetadata(makeTime()).ok, true);
    assert.equal(validateP11AnalyticalTimeMetadata(makeTime({ observedAtUtc: null })).ok, true);

    // Contradictory ordering: observedAt > recordedAt
    const badObs = validateP11AnalyticalTimeMetadata(
      makeTime({
        observedAtUtc: asP11IsoUtcTimestamp('2026-12-20T12:00:00Z'),
        recordedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:05:00Z'),
      }),
    );
    assert.equal(badObs.ok, false);
    if (!badObs.ok) {
      assert.ok(badObs.errors.some((e) => e.code === P11DomainErrorCode.ContradictoryTemporalOrder));
    }

    // Future effectiveAt rejected unless explicitly allowed
    const futureDisallowed = validateP11AnalyticalTimeMetadata(
      makeTime({
        effectiveAtUtc: asP11IsoUtcTimestamp('2027-01-01T00:00:00Z'),
        recordedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:05:00Z'),
        allowFutureEffectiveAt: false,
      }),
    );
    assert.equal(futureDisallowed.ok, false);
    const futureAllowed = validateP11AnalyticalTimeMetadata(
      makeTime({
        effectiveAtUtc: asP11IsoUtcTimestamp('2027-01-01T00:00:00Z'),
        recordedAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:05:00Z'),
        allowFutureEffectiveAt: true,
      }),
    );
    assert.equal(futureAllowed.ok, true);

    // Timezone edge cases
    assert.equal(validateP11TimezoneMetadata({ timeZoneId: 'UTC', utcOffsetMinutes: 0 }).ok, true);
    assert.equal(validateP11TimezoneMetadata({ timeZoneId: 'UTC', utcOffsetMinutes: 60 }).ok, false);
    assert.equal(validateP11TimezoneMetadata({ timeZoneId: 'PKT', utcOffsetMinutes: 300 }).ok, false);
    assert.equal(validateP11TimezoneMetadata({ timeZoneId: 'Asia/Karachi', utcOffsetMinutes: 900 }).ok, false);
    assert.equal(validateP11TimezoneMetadata({ timeZoneId: 'Asia/Karachi', utcOffsetMinutes: -800 }).ok, false);

    // Invalid calendar date (2026 is not leap year) and missing Z
    assert.equal(
      validateP11AnalyticalTimeMetadata(
        makeTime({ effectiveAtUtc: asP11IsoUtcTimestamp('2026-02-29T00:00:00Z') }),
      ).ok,
      false,
    );
    assert.equal(
      validateP11AnalyticalTimeMetadata(
        makeTime({ effectiveAtUtc: asP11IsoUtcTimestamp('2026-12-20T10:00:00') }),
      ).ok,
      false,
    );
  });

  it('4. enforces provenance integrity, unknown/unavailable/unallocated semantics, and rejects fabricated claims', () => {
    assert.equal(validateP11ProvenanceRecord(makeProvenance(), TENANT_A).ok, true);

    // Valid UNKNOWN, UNAVAILABLE, UNALLOCATED representations
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({
          qualityStatus: 'UNKNOWN',
          attributionClass: 'UNKNOWN',
          valueState: 'UNKNOWN',
          isVerifiedEvidence: false,
        }),
        TENANT_A,
      ).ok,
      true,
    );
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({
          qualityStatus: 'UNAVAILABLE',
          attributionClass: 'UNAVAILABLE',
          valueState: 'UNAVAILABLE',
          isVerifiedEvidence: false,
        }),
        TENANT_A,
      ).ok,
      true,
    );
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({
          qualityStatus: 'VALIDATED',
          attributionClass: 'UNALLOCATED',
          valueState: 'UNALLOCATED',
          isVerifiedEvidence: false,
        }),
        TENANT_A,
      ).ok,
      true,
    );

    // ALLOCATED & ESTIMATED require explicit supportingBasis
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({
          attributionClass: 'ESTIMATED',
          isVerifiedEvidence: false,
          supportingBasis: null,
        }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({
          attributionClass: 'ESTIMATED',
          qualityStatus: 'VALIDATED',
          isVerifiedEvidence: false,
          supportingBasis: 'Historical 12-week baseline average',
        }),
        TENANT_A,
      ).ok,
      true,
    );

    // Contradictory provenance rejected
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({ fabricatedOrUnsupported: true as never }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({
          qualityStatus: 'UNKNOWN',
          valueState: 'VALUE',
          isVerifiedEvidence: false,
        }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({
          qualityStatus: 'PARTIAL',
          isVerifiedEvidence: true,
        }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({
          originalSourceRecordId: asP11SourceRecordId('cisrc_missing_999'),
        }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11SourceRef(
        makeSourceRef({ sourceSystem: 'EXTERNAL_DECLARED', isAuthoritativeSource: true }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11SourceRef(makeSourceRef({ sourceTenantId: TENANT_B }), TENANT_A).ok,
      false,
    );
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({ qualityStatus: 'PERFECT' as never }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11ProvenanceRecord(
        makeProvenance({ attributionClass: 'GUESSED' as never }),
        TENANT_A,
      ).ok,
      false,
    );
  });

  it('5. validates version metadata, compatibility rules, envelope determinism, immutability, hostile inputs, purity, and barrel isolation', () => {
    assert.equal(validateP11DefinitionVersionMetadata(makeDefVersion(), TENANT_A).ok, true);
    assert.equal(
      validateP11DefinitionVersionMetadata(
        makeDefVersion({ semanticVersion: 'v1.0' }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11DefinitionVersionMetadata(
        makeDefVersion({
          revisionNumber: 2,
          supersedesVersionId: null,
        }),
        TENANT_A,
      ).ok,
      false,
    );
    // Self-superseding revision must be rejected
    assert.equal(
      validateP11DefinitionVersionMetadata(
        makeDefVersion({
          revisionNumber: 2,
          supersedesVersionId: asP11DefinitionVersionId('civer_rev_signal_v1'),
        }),
        TENANT_A,
      ).ok,
      false,
    );
    assert.equal(
      validateP11DefinitionVersionMetadata(
        makeDefVersion({
          definitionVersionId: asP11DefinitionVersionId('civer_rev_signal_v2'),
          semanticVersion: '1.1.0',
          revisionNumber: 2,
          supersedesVersionId: asP11DefinitionVersionId('civer_rev_signal_v1'),
        }),
        TENANT_A,
      ).ok,
      true,
    );
    assert.equal(
      validateP11DefinitionVersionMetadata(
        makeDefVersion({
          effectiveWindow: {
            validFromUtc: asP11IsoUtcTimestamp('2027-01-01T00:00:00Z'),
            validToUtc: asP11IsoUtcTimestamp('2026-01-01T00:00:00Z'),
          },
        }),
        TENANT_A,
      ).ok,
      false,
    );

    // Semantic version compatibility
    assert.equal(validateP11SemanticVersionCompatibility('1.2.0', '1.4.3').ok, true);
    assert.equal(validateP11SemanticVersionCompatibility('1.2.0', '1.1.9').ok, false);
    assert.equal(validateP11SemanticVersionCompatibility('1.2.0', '2.0.0').ok, false);

    // Deterministic full envelope validation & immutability
    const frozenEnv = Object.freeze(makeEnvelope());
    const r1 = validateP11AnalyticalEntityEnvelope(frozenEnv, TENANT_A, 'p11_fact', {
      requireVerifiedSource: true,
    });
    const r2 = validateP11AnalyticalEntityEnvelope(frozenEnv, TENANT_A, 'p11_fact', {
      requireVerifiedSource: true,
    });
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.deepEqual(r1, r2);

    // Tampered fingerprint rejected
    const badFp = validateP11AnalyticalEntityEnvelope(
      makeEnvelope({ deterministicFingerprint: asP11Fingerprint('cifp_0000000000000000') }),
      TENANT_A,
      'p11_fact',
    );
    assert.equal(badFp.ok, false);
    if (!badFp.ok) {
      assert.ok(badFp.errors.some((e) => e.code === P11DomainErrorCode.FingerprintMismatch));
    }

    // Operational mutation claim rejected
    const mutEnv = validateP11AnalyticalEntityEnvelope(
      makeEnvelope({ mutatesOperationalRecords: true as never }),
      TENANT_A,
      'p11_fact',
    );
    assert.equal(mutEnv.ok, false);

    // Deterministic error sorting
    const sorted = sortP11ErrorsDeterministically([
      { code: P11DomainErrorCode.MalformedInput, path: 'z', message: 'msg' },
      { code: P11DomainErrorCode.InvalidIdentifier, path: 'a', message: 'msg' },
    ]);
    assert.equal(sorted[0].path, 'a');

    // Hostile inputs: circular, own __proto__, getter trap
    const circular: Record<string, unknown> = { ...makeTenantContext() };
    circular.self = circular;
    assert.equal(validateP11TenantContext(circular).ok, false);

    const protoObj = { ...makeTenantContext() } as unknown as Record<string, unknown>;
    Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
    assert.equal(validateP11TenantContext(protoObj).ok, false);

    const getterObj = { ...makeTenantContext() } as unknown as Record<string, unknown>;
    Object.defineProperty(getterObj, 'tenantId', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    assert.equal(validateP11TenantContext(getterObj).ok, false);

    // Static purity scan (comment-stripped)
    for (const file of [
      'src/shared/commercialIntelligenceContracts.ts',
      'src/shared/commercialIntelligenceValidators.ts',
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

    // Barrel isolation: src/shared/index.ts must NOT export commercialIntelligence
    const idx = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(idx.includes('commercialIntelligence'), false);
  });
});
