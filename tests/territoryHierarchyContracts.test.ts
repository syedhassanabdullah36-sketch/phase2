/**
 * P10.02 — Territory Hierarchy & Lifecycle Adversarial Tests.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  P10_FOUNDATION_CONTRACT_VERSION,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  P10_TERRITORY_NON_CLAIMS,
  P10TerritoryErrorCode,
  type P10TerritoryRecord,
} from '../src/shared/territoryHierarchyContracts.ts';
import {
  assessParentLifecycleImpact,
  validateTerritoryHierarchy,
  validateTerritoryLifecycleTransition,
  validateTerritoryRecord,
  validateTerritoryRevisionUpdate,
} from '../src/shared/territoryHierarchyValidators.ts';

const TENANT_A: TenantId = 'tenant-alpha-01';
const TENANT_B: TenantId = 'tenant-beta-02';
const ACTOR_MGR: ActorId = 'actor-sales-mgr-01';

function makeTerritory(
  idSuffix: string,
  overrides: Partial<P10TerritoryRecord> = {},
): P10TerritoryRecord {
  const id = asP10TerritoryId(`ter_${idSuffix}`);
  return {
    contractVersion: P10_TERRITORY_CONTRACT_VERSION,
    territoryId: id,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    code: `CODE-${idSuffix}`,
    name: `Territory ${idSuffix}`,
    territoryType: 'sales_zone',
    classification: 'root',
    parentTerritoryId: null,
    parentTenantId: null,
    description: null,
    metadata: {},
    status: 'ACTIVE',
    createdAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    createdByActorId: ACTOR_MGR,
    lifecycleChangedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    lifecycleChangedByActorId: ACTOR_MGR,
    lifecycleReason: null,
    biTemporal: {
      recordId: asP10RecordId(`prec_${idSuffix}_r1`),
      tenantId: TENANT_A,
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
      versionToken: asP10VersionToken('v1:abcdef01'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_MGR,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    ...overrides,
  };
}

describe('P10.02 — Territory Hierarchy & Lifecycle', () => {
  it('accepts valid multi-root flexible hierarchies and rejects non-claim breaches', () => {
    assert.equal(P10_TERRITORY_NON_CLAIMS.assumesFixedGeographicHierarchy, false);
    assert.equal(P10_TERRITORY_NON_CLAIMS.includesGeospatialPolygons, false);
    assert.equal(P10_TERRITORY_NON_CLAIMS.autoCascadesParentLifecycleToChildren, false);
    assert.equal(P10_TERRITORY_NON_CLAIMS.startsP1003OrLater, false);

    const root1 = makeTerritory('root-01', { territoryType: 'market_cluster' });
    const branch = makeTerritory('br-01', {
      territoryType: 'depot_area',
      classification: 'branch',
      parentTerritoryId: root1.territoryId,
      parentTenantId: TENANT_A,
    });
    const leaf = makeTerritory('leaf-01', {
      territoryType: 'micro_pocket',
      classification: 'leaf',
      parentTerritoryId: branch.territoryId,
      parentTenantId: TENANT_A,
    });
    const root2 = makeTerritory('root-02', { territoryType: 'key_accounts_overlay', classification: 'overlay' });

    const res = validateTerritoryHierarchy([root1, branch, leaf, root2], TENANT_A, {
      maxHierarchyDepth: 3,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.value.totalTerritories, 4);
    assert.equal(res.value.rootCount, 2);
    assert.equal(res.value.maxObservedDepth, 2);
    assert.equal(res.value.isAcyclic, true);
  });

  it('rejects self-parenting, circular hierarchies, missing parents, cross-tenant parents, duplicates, leaf-with-child, and depth exceeded', () => {
    // Self-parenting
    const selfNode = makeTerritory('self-01', {
      classification: 'branch',
      parentTerritoryId: asP10TerritoryId('ter_self-01'),
    });
    const selfRes = validateTerritoryRecord(selfNode, TENANT_A);
    assert.equal(selfRes.ok, false);
    if (!selfRes.ok) {
      assert.ok(selfRes.errors.some((e) => e.code === P10TerritoryErrorCode.SelfParenting));
    }

    // Cross-tenant parentTenantId
    const xTenant = makeTerritory('xten-01', {
      classification: 'branch',
      parentTerritoryId: asP10TerritoryId('ter_other-01'),
      parentTenantId: TENANT_B,
    });
    const xRes = validateTerritoryRecord(xTenant, TENANT_A);
    assert.equal(xRes.ok, false);
    if (!xRes.ok) {
      assert.ok(xRes.errors.some((e) => e.code === P10TerritoryErrorCode.CrossTenantParent));
    }

    // 3-node cycle A -> B -> C -> A
    const cA = makeTerritory('cyc-a', { classification: 'branch', parentTerritoryId: asP10TerritoryId('ter_cyc-c') });
    const cB = makeTerritory('cyc-b', { classification: 'branch', parentTerritoryId: asP10TerritoryId('ter_cyc-a') });
    const cC = makeTerritory('cyc-c', { classification: 'branch', parentTerritoryId: asP10TerritoryId('ter_cyc-b') });
    const cycRes = validateTerritoryHierarchy([cA, cB, cC], TENANT_A);
    assert.equal(cycRes.ok, false);
    if (!cycRes.ok) {
      assert.ok(cycRes.errors.some((e) => e.code === P10TerritoryErrorCode.CircularHierarchy));
    }

    // Duplicate normalized code within tenant, missing parent, leaf with child
    const p1 = makeTerritory('dup-01', { code: 'North-01', classification: 'leaf' });
    const p2 = makeTerritory('dup-02', {
      code: 'north-01',
      classification: 'branch',
      parentTerritoryId: p1.territoryId,
    });
    const p3 = makeTerritory('miss-03', {
      classification: 'branch',
      parentTerritoryId: asP10TerritoryId('ter_ghost-99'),
    });
    const hRes = validateTerritoryHierarchy([p1, p2, p3], TENANT_A);
    assert.equal(hRes.ok, false);
    if (!hRes.ok) {
      const codes = new Set(hRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10TerritoryErrorCode.DuplicateTerritoryCode));
      assert.ok(codes.has(P10TerritoryErrorCode.LeafCannotHaveChildren));
      assert.ok(codes.has(P10TerritoryErrorCode.MissingParentReference));
    }

    // Optional caller-supplied maxHierarchyDepth
    const d0 = makeTerritory('d0-00');
    const d1 = makeTerritory('d1-00', { classification: 'branch', parentTerritoryId: d0.territoryId });
    const d2 = makeTerritory('d2-00', { classification: 'leaf', parentTerritoryId: d1.territoryId });
    const dRes = validateTerritoryHierarchy([d0, d1, d2], TENANT_A, { maxHierarchyDepth: 1 });
    assert.equal(dRes.ok, false);
    if (!dRes.ok) {
      assert.ok(dRes.errors.some((e) => e.code === P10TerritoryErrorCode.HierarchyDepthExceeded));
    }
  });

  it('enforces lifecycle transitions, terminal RETIRED lock, required reasons, parent lifecycle conflicts, and non-cascading child impact', () => {
    const activeParent = makeTerritory('par-01', { status: 'ACTIVE' });
    const draftChild = makeTerritory('chd-01', {
      classification: 'leaf',
      parentTerritoryId: activeParent.territoryId,
      status: 'DRAFT',
    });

    const nextConc = {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 2,
      versionToken: asP10VersionToken('v2:12345678'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      updatedByActorId: ACTOR_MGR,
      actorKind: ActorKind.HumanUser,
    };

    // Valid DRAFT -> ACTIVE under ACTIVE parent
    const okAct = validateTerritoryLifecycleTransition({
      territory: draftChild,
      targetStatus: 'ACTIVE',
      nextConcurrency: nextConc,
      changedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      changedByActorId: ACTOR_MGR,
      actorKind: ActorKind.HumanUser,
      reason: 'Approved launch',
      parentTerritory: activeParent,
    });
    assert.equal(okAct.ok, true);

    // Invalid DRAFT -> SUSPENDED
    const badSkip = validateTerritoryLifecycleTransition({
      territory: draftChild,
      targetStatus: 'SUSPENDED',
      nextConcurrency: nextConc,
      changedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      changedByActorId: ACTOR_MGR,
      actorKind: ActorKind.HumanUser,
      reason: 'Invalid jump',
      parentTerritory: activeParent,
    });
    assert.equal(badSkip.ok, false);
    if (!badSkip.ok) {
      assert.ok(badSkip.errors.some((e) => e.code === P10TerritoryErrorCode.InvalidLifecycleTransition));
    }

    // Missing reason for SUSPENDED
    const noReason = validateTerritoryLifecycleTransition({
      territory: activeParent,
      targetStatus: 'SUSPENDED',
      nextConcurrency: nextConc,
      changedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      changedByActorId: ACTOR_MGR,
      actorKind: ActorKind.HumanUser,
      reason: null,
      parentTerritory: null,
    });
    assert.equal(noReason.ok, false);
    if (!noReason.ok) {
      assert.ok(noReason.errors.some((e) => e.code === P10TerritoryErrorCode.MissingLifecycleReason));
    }

    // Valid SUSPENDED -> ACTIVE
    const suspendedParent = makeTerritory('par-sus', { status: 'SUSPENDED' });
    const okReactivate = validateTerritoryLifecycleTransition({
      territory: suspendedParent,
      targetStatus: 'ACTIVE',
      nextConcurrency: nextConc,
      changedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      changedByActorId: ACTOR_MGR,
      actorKind: ActorKind.HumanUser,
      reason: 'Coverage resumed',
      parentTerritory: null,
    });
    assert.equal(okReactivate.ok, true);

    // RETIRED -> ACTIVE forbidden
    const retired = makeTerritory('ret-01', { status: 'RETIRED' });
    const badRet = validateTerritoryLifecycleTransition({
      territory: retired,
      targetStatus: 'ACTIVE',
      nextConcurrency: nextConc,
      changedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      changedByActorId: ACTOR_MGR,
      actorKind: ActorKind.HumanUser,
      reason: 'Attempted reactivate',
      parentTerritory: null,
    });
    assert.equal(badRet.ok, false);
    if (!badRet.ok) {
      assert.ok(badRet.errors.some((e) => e.code === P10TerritoryErrorCode.RetiredReactivationForbidden));
    }

    // Child ACTIVE under SUSPENDED parent fails closed
    const conflict = validateTerritoryLifecycleTransition({
      territory: draftChild,
      targetStatus: 'ACTIVE',
      nextConcurrency: nextConc,
      changedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      changedByActorId: ACTOR_MGR,
      actorKind: ActorKind.HumanUser,
      reason: null,
      parentTerritory: { ...activeParent, status: 'SUSPENDED' },
    });
    assert.equal(conflict.ok, false);
    if (!conflict.ok) {
      assert.ok(conflict.errors.some((e) => e.code === P10TerritoryErrorCode.ParentLifecycleConflict));
    }

    // Non-cascading parent impact report leaves children untouched
    const activeChild = makeTerritory('chd-act', {
      classification: 'leaf',
      parentTerritoryId: activeParent.territoryId,
      status: 'ACTIVE',
    });
    const impactRes = assessParentLifecycleImpact(activeParent, 'RETIRED', [activeParent, activeChild, draftChild]);
    assert.equal(impactRes.ok, true);
    if (impactRes.ok) {
      assert.equal(impactRes.value.autoCascaded, false);
      assert.equal(impactRes.value.totalImpactedCount, 1);
      assert.equal(activeChild.status, 'ACTIVE');
      assert.equal(impactRes.value.impactedChildren.every((c) => c.childMutated === false), true);
    }
  });

  it('rejects historical tampering, version conflicts, AI actors, malformed IDs, and hostile inputs', () => {
    const prior = makeTerritory('hist-01');
    const validNext: P10TerritoryRecord = {
      ...prior,
      name: 'Updated Territory',
      biTemporal: {
        ...prior.biTemporal,
        recordId: asP10RecordId('prec_hist-01_r2'),
        revisionNumber: 2,
        supersedesRecordId: prior.biTemporal.recordId,
        transactionTime: {
          recordedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
          supersededAtUtc: null,
          isCurrentRevision: true,
        },
      },
      concurrency: {
        ...prior.concurrency,
        aggregateVersion: 2,
        versionToken: asP10VersionToken('v2:abcdef02'),
        updatedAtUtc: asP10IsoUtcTimestamp('2026-12-02T08:00:00Z'),
      },
    };
    assert.equal(validateTerritoryRevisionUpdate(prior, validNext).ok, true);

    // Tampered createdAtUtc, stale version, overwritten recordId
    const tampered = {
      ...validNext,
      createdAtUtc: asP10IsoUtcTimestamp('2025-01-01T00:00:00Z'),
      biTemporal: prior.biTemporal,
      concurrency: prior.concurrency,
    };
    const tampRes = validateTerritoryRevisionUpdate(prior, tampered);
    assert.equal(tampRes.ok, false);
    if (!tampRes.ok) {
      const codes = new Set(tampRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10TerritoryErrorCode.CreationMetadataTampered));
      assert.ok(codes.has(P10TerritoryErrorCode.HistoricalInvariantViolation));
      assert.ok(codes.has(P10TerritoryErrorCode.VersionConflict));
    }

    // Wrong ID prefix & AI actor stamp
    const badId = makeTerritory('ai-01', {
      territoryId: asP10TerritoryId('beat_wrong-01'),
      concurrency: { ...prior.concurrency, actorKind: ActorKind.AiAgent },
    });
    const badRes = validateTerritoryRecord(badId, TENANT_A);
    assert.equal(badRes.ok, false);
    if (!badRes.ok) {
      const codes = new Set(badRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10TerritoryErrorCode.FoundationValidationFailed));
      assert.ok(codes.has(P10TerritoryErrorCode.AiActorForbidden));
    }

    // Hostile inputs: own __proto__, getter trap (must not fire), circular ref
    const protoObj = { ...prior };
    Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
    assert.equal(validateTerritoryRecord(protoObj, TENANT_A).ok, false);

    let fired = false;
    const getterObj = { ...prior };
    Object.defineProperty(getterObj, 'name', {
      enumerable: true,
      get() {
        fired = true;
        return 'Trap';
      },
    });
    assert.equal(validateTerritoryRecord(getterObj, TENANT_A).ok, false);
    assert.equal(fired, false);

    const circ: Record<string, unknown> = { ...prior };
    circ.self = circ;
    assert.equal(validateTerritoryRecord(circ, TENANT_A).ok, false);
  });

  it('preserves static purity and keeps src/shared/index.ts barrel untouched', () => {
    const root = process.cwd();
    const contractsSrc = readFileSync(path.join(root, 'src/shared/territoryHierarchyContracts.ts'), 'utf8');
    const validatorsSrc = readFileSync(path.join(root, 'src/shared/territoryHierarchyValidators.ts'), 'utf8');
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

    assert.equal(barrelSrc.includes('territoryHierarchy'), false);
  });
});
