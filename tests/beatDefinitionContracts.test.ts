/**
 * P10.07 — Beat Definitions & Lifecycle Adversarial Tests.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  P10_BEAT_CONTRACT_VERSION,
  P10_BEAT_NON_CLAIMS,
  P10BeatErrorCode,
  asP10BeatVersionId,
  type P10BeatDefinitionRecord,
} from '../src/shared/beatDefinitionContracts.ts';
import {
  validateBeatDefinitionRecord,
  validateBeatLifecycleTransition,
  validateBeatSet,
  validateBeatVersionUpdate,
} from '../src/shared/beatDefinitionValidators.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  asP10BeatId,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  type P10TerritoryRecord,
} from '../src/shared/territoryHierarchyContracts.ts';

const TENANT_A: TenantId = 'tenant-alpha-01';
const TENANT_B: TenantId = 'tenant-beta-02';
const ACTOR_OPS: ActorId = 'actor-beat-ops-01';

function makeTerritory(
  idSuffix: string,
  status: P10TerritoryRecord['status'] = 'ACTIVE',
  tenantId: TenantId = TENANT_A,
): P10TerritoryRecord {
  return {
    contractVersion: P10_TERRITORY_CONTRACT_VERSION,
    territoryId: asP10TerritoryId(`ter_${idSuffix}`),
    tenantId,
    tenantSource: 'auth_token',
    code: `TER-${idSuffix}`,
    name: `Territory ${idSuffix}`,
    territoryType: 'sales_zone',
    classification: 'root',
    parentTerritoryId: null,
    parentTenantId: null,
    description: null,
    metadata: {},
    status,
    createdAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    createdByActorId: ACTOR_OPS,
    lifecycleChangedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    lifecycleChangedByActorId: ACTOR_OPS,
    lifecycleReason: null,
    biTemporal: {
      recordId: asP10RecordId(`prec_ter_${idSuffix}_r1`),
      tenantId,
      validTime: {
        validFromUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        validToUtc: null,
      },
      transactionTime: {
        recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        supersededAtUtc: null,
        isCurrentRevision: true,
      },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a0000001'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
  };
}

function makeBeat(
  suffix: string,
  overrides: Partial<P10BeatDefinitionRecord> = {},
): P10BeatDefinitionRecord {
  const tenantId = overrides.tenantId ?? TENANT_A;
  return {
    contractVersion: P10_BEAT_CONTRACT_VERSION,
    beatId: asP10BeatId(`beat_${suffix}`),
    beatVersionId: asP10BeatVersionId(`bver_${suffix}_v1`),
    tenantId,
    tenantSource: 'auth_token',
    code: `BT-${suffix.toUpperCase()}`,
    name: `Beat ${suffix}`,
    description: `Standard coverage beat ${suffix}`,
    classification: 'standard',
    territoryRef: {
      territoryId: asP10TerritoryId('ter_north-01'),
      tenantId,
      tenantSource: 'auth_token',
    },
    status: 'DRAFT',
    createdAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    createdByActorId: ACTOR_OPS,
    lifecycleChangedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    lifecycleChangedByActorId: ACTOR_OPS,
    lifecycleReason: null,
    provenance: {
      sourceKind: 'manual_design',
      sourceRef: 'BEAT-DESIGN-2026-001',
      recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      recordedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    amendmentMetadata: null,
    supersedesBeatVersionId: null,
    biTemporal: {
      recordId: asP10RecordId(`prec_bt_${suffix}_r1`),
      tenantId,
      validTime: {
        validFromUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
        validToUtc: null,
      },
      transactionTime: {
        recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
        supersededAtUtc: null,
        isCurrentRevision: true,
      },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:c0000001'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    preservesHistoricalVersions: true,
    ...overrides,
  };
}

describe('P10.07 — Beat Definitions & Lifecycle', () => {
  it('enforces non-claims, valid beat definitions, invalid IDs, cross-tenant/retired territory refs, and tenant-scoped code uniqueness', () => {
    assert.equal(P10_BEAT_NON_CLAIMS.duplicatesTerritoryRecords, false);
    assert.equal(P10_BEAT_NON_CLAIMS.includesBeatCustomerMembership, false);
    assert.equal(P10_BEAT_NON_CLAIMS.includesRecurrenceOrScheduling, false);
    assert.equal(P10_BEAT_NON_CLAIMS.includesWorkforcePlanning, false);
    assert.equal(P10_BEAT_NON_CLAIMS.autoReactivatesRetiredBeats, false);
    assert.equal(P10_BEAT_NON_CLAIMS.silentlyReplacesPublishedVersions, false);
    assert.equal(P10_BEAT_NON_CLAIMS.startsP1008OrLater, false);

    const activeTer = makeTerritory('north-01', 'ACTIVE');
    const retiredTer = makeTerritory('ret-01', 'RETIRED');
    const beatOk = makeBeat('north-a');
    assert.equal(validateBeatDefinitionRecord(beatOk, TENANT_A, { territory: activeTer }).ok, true);

    // Invalid beatId prefix & beatVersionId prefix
    const badIds = makeBeat('bad-id', {
      beatId: asP10BeatId('ter_wrong-01'),
      beatVersionId: asP10BeatVersionId('bad_v1'),
    });
    const badIdRes = validateBeatDefinitionRecord(badIds, TENANT_A);
    assert.equal(badIdRes.ok, false);
    if (!badIdRes.ok) {
      assert.ok(badIdRes.errors.some((e) => e.code === P10BeatErrorCode.InvalidBeatId));
    }

    // Cross-tenant territory reference
    const xTer = makeBeat('xter-01', {
      territoryRef: {
        territoryId: asP10TerritoryId('ter_other-01'),
        tenantId: TENANT_B,
        tenantSource: 'auth_token',
      },
    });
    const xTerRes = validateBeatDefinitionRecord(xTer, TENANT_A);
    assert.equal(xTerRes.ok, false);
    if (!xTerRes.ok) {
      assert.ok(xTerRes.errors.some((e) => e.code === P10BeatErrorCode.CrossTenantReference));
    }

    // Non-retired beat on RETIRED territory rejected; RETIRED beat on RETIRED territory allowed
    const draftOnRet = makeBeat('ret-drf', {
      territoryRef: { territoryId: retiredTer.territoryId, tenantId: TENANT_A, tenantSource: 'auth_token' },
      status: 'DRAFT',
    });
    const retRes = validateBeatDefinitionRecord(draftOnRet, TENANT_A, { territory: retiredTer });
    assert.equal(retRes.ok, false);
    if (!retRes.ok) {
      assert.ok(retRes.errors.some((e) => e.code === P10BeatErrorCode.TerritoryLifecycleIncompatible));
    }
    const histRet = makeBeat('ret-ok', {
      territoryRef: { territoryId: retiredTer.territoryId, tenantId: TENANT_A, tenantSource: 'auth_token' },
      status: 'RETIRED',
      lifecycleReason: 'Territory decommissioned',
    });
    assert.equal(validateBeatDefinitionRecord(histRet, TENANT_A, { territory: retiredTer }).ok, true);

    // Duplicate normalized beat codes across distinct beats in same tenant
    const b1 = makeBeat('dup-01', { code: 'North-01' });
    const b2 = makeBeat('dup-02', { code: 'north-01' });
    const dupRes = validateBeatSet([b1, b2], TENANT_A);
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) {
      assert.ok(dupRes.errors.some((e) => e.code === P10BeatErrorCode.DuplicateBeatCode));
    }
  });

  it('enforces DRAFT -> VALIDATING -> PUBLISHED -> ACTIVE -> RETIRED lifecycle, blocks activation without publication, and forbids retired reactivation', () => {
    const draft = makeBeat('lf-01', { status: 'DRAFT' });
    const validating = makeBeat('lf-01', { status: 'VALIDATING' });
    const published = makeBeat('lf-01', { status: 'PUBLISHED' });
    const active = makeBeat('lf-01', { status: 'ACTIVE' });
    const retired = makeBeat('lf-01', { status: 'RETIRED', lifecycleReason: 'Merged into Beat 2' });
    const activeTer = makeTerritory('north-01', 'ACTIVE');

    // Valid full lifecycle path
    assert.equal(
      validateBeatLifecycleTransition({
        record: draft,
        targetStatus: 'VALIDATING',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        reason: null,
      }).ok,
      true,
    );
    // Valid rollback from VALIDATING -> DRAFT
    assert.equal(
      validateBeatLifecycleTransition({
        record: validating,
        targetStatus: 'DRAFT',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T09:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        reason: 'Adjusting coverage notes',
      }).ok,
      true,
    );
    assert.equal(
      validateBeatLifecycleTransition({
        record: validating,
        targetStatus: 'PUBLISHED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T10:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        reason: null,
        territory: activeTer,
      }).ok,
      true,
    );
    assert.equal(
      validateBeatLifecycleTransition({
        record: published,
        targetStatus: 'ACTIVE',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-03T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        reason: null,
        territory: activeTer,
      }).ok,
      true,
    );
    assert.equal(
      validateBeatLifecycleTransition({
        record: active,
        targetStatus: 'RETIRED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-20T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        reason: 'End of seasonal cycle',
      }).ok,
      true,
    );

    // Direct activation without publication (DRAFT -> ACTIVE and VALIDATING -> ACTIVE)
    for (const src of [draft, validating]) {
      const noPub = validateBeatLifecycleTransition({
        record: src,
        targetStatus: 'ACTIVE',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        reason: null,
      });
      assert.equal(noPub.ok, false);
      if (!noPub.ok) {
        assert.ok(noPub.errors.some((e) => e.code === P10BeatErrorCode.ActivationWithoutPublication));
      }
    }

    // Invalid DRAFT -> PUBLISHED skip and RETIRED -> ACTIVE reactivation
    assert.equal(
      validateBeatLifecycleTransition({
        record: draft,
        targetStatus: 'PUBLISHED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        reason: null,
      }).ok,
      false,
    );
    const react = validateBeatLifecycleTransition({
      record: retired,
      targetStatus: 'ACTIVE',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-21T08:00:00Z'),
      transitionedByActorId: ACTOR_OPS,
      actorKind: ActorKind.HumanUser,
      reason: 'Reopen attempt',
    });
    assert.equal(react.ok, false);
    if (!react.ok) {
      assert.ok(react.errors.some((e) => e.code === P10BeatErrorCode.RetiredReactivationForbidden));
    }

    // Missing reason for RETIRED & AI actor forbidden
    assert.equal(
      validateBeatLifecycleTransition({
        record: active,
        targetStatus: 'RETIRED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-20T08:00:00Z'),
        transitionedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        reason: null,
      }).ok,
      false,
    );
    assert.equal(
      validateBeatLifecycleTransition({
        record: published,
        targetStatus: 'ACTIVE',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-03T08:00:00Z'),
        transitionedByActorId: 'actor-ai-001',
        actorKind: ActorKind.AiAgent,
        reason: null,
      }).ok,
      false,
    );
  });

  it('protects published beat versions from silent replacement, validates temporal ranges/provenance/stale concurrency, guards hostile inputs, purity, and barrel isolation', () => {
    const published = makeBeat('ver-01', { status: 'PUBLISHED' });

    // Valid amended version with distinct beatVersionId + amendmentMetadata
    const validAmended: P10BeatDefinitionRecord = {
      ...published,
      beatVersionId: asP10BeatVersionId('bver_ver-01_v2'),
      supersedesBeatVersionId: published.beatVersionId,
      name: 'Beat ver-01 Amended',
      amendmentMetadata: {
        amendmentReason: 'Clarified display name for Q1 launch',
        amendedAtUtc: asP10IsoUtcTimestamp('2026-12-04T08:00:00Z'),
        amendedByActorId: ACTOR_OPS,
        actorKind: ActorKind.HumanUser,
        preservesPriorVersion: true,
      },
      biTemporal: {
        ...published.biTemporal,
        recordId: asP10RecordId('prec_bt_ver-01_r2'),
        revisionNumber: 2,
        supersedesRecordId: published.biTemporal.recordId,
        transactionTime: {
          recordedAtUtc: asP10IsoUtcTimestamp('2026-12-04T08:00:00Z'),
          supersededAtUtc: null,
          isCurrentRevision: true,
        },
      },
      concurrency: {
        ...published.concurrency,
        aggregateVersion: 2,
        versionToken: asP10VersionToken('v2:c0000002'),
        updatedAtUtc: asP10IsoUtcTimestamp('2026-12-04T08:00:00Z'),
      },
    };
    assert.equal(validateBeatVersionUpdate(published, validAmended).ok, true);

    // Silent replacement of published version (no amendmentMetadata + reused beatVersionId + stale version + tampered createdAtUtc)
    const silentReplace = {
      ...validAmended,
      beatVersionId: published.beatVersionId,
      amendmentMetadata: null,
      createdAtUtc: asP10IsoUtcTimestamp('2025-01-01T00:00:00Z'),
      concurrency: published.concurrency,
    };
    const repRes = validateBeatVersionUpdate(published, silentReplace);
    assert.equal(repRes.ok, false);
    if (!repRes.ok) {
      const codes = new Set(repRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10BeatErrorCode.PublishedReplacementForbidden));
      assert.ok(codes.has(P10BeatErrorCode.CreationMetadataTampered));
      assert.ok(codes.has(P10BeatErrorCode.VersionConflict));
    }

    // Invalid temporal range & missing provenance
    const badMeta = makeBeat('meta-01', {
      biTemporal: {
        ...published.biTemporal,
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-10T00:00:00Z'),
          validToUtc: asP10IsoUtcTimestamp('2026-12-05T00:00:00Z'),
        },
      },
      provenance: {
        ...published.provenance,
        sourceRef: '',
      },
    });
    const badMetaRes = validateBeatDefinitionRecord(badMeta, TENANT_A);
    assert.equal(badMetaRes.ok, false);
    if (!badMetaRes.ok) {
      const codes = new Set(badMetaRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10BeatErrorCode.InvalidTemporalRange));
      assert.ok(codes.has(P10BeatErrorCode.MissingProvenance));
    }

    // Hostile inputs: own __proto__, getter trap (must not fire), circular ref
    const protoObj = { ...published };
    Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
    assert.equal(validateBeatDefinitionRecord(protoObj, TENANT_A).ok, false);

    let fired = false;
    const getterObj = { ...published };
    Object.defineProperty(getterObj, 'name', {
      enumerable: true,
      get() {
        fired = true;
        return 'Trap';
      },
    });
    assert.equal(validateBeatDefinitionRecord(getterObj, TENANT_A).ok, false);
    assert.equal(fired, false);

    const circ: Record<string, unknown> = { ...published };
    circ.self = circ;
    assert.equal(validateBeatDefinitionRecord(circ, TENANT_A).ok, false);

    // Static purity scan & barrel isolation
    const root = process.cwd();
    const contractsSrc = readFileSync(path.join(root, 'src/shared/beatDefinitionContracts.ts'), 'utf8');
    const validatorsSrc = readFileSync(path.join(root, 'src/shared/beatDefinitionValidators.ts'), 'utf8');
    const barrelSrc = readFileSync(path.join(root, 'src/shared/index.ts'), 'utf8');

    const forbidden: ReadonlyArray<{ label: string; regex: RegExp }> = [
      { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
      { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
      { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
      { label: 'parseFloat', regex: /\bparseFloat\s*\(/ },
      { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
      { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
      { label: 'process.env', regex: /\bprocess\.env\b/ },
      { label: 'fetch(', regex: /\bfetch\s*\(/ },
      { label: 'node:fs', regex: /node:fs/ },
    ];

    for (const [label, src] of [
      ['contracts', contractsSrc],
      ['validators', validatorsSrc],
    ] as const) {
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const pat of forbidden) {
        assert.equal(pat.regex.test(codeOnly), false, `${label} must not contain ${pat.label}`);
      }
    }

    assert.equal(barrelSrc.includes('beatDefinition'), false);
  });
});
