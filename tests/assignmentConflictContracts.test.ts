/**
 * P10.06 — Assignment Conflict Detection & History Adversarial Tests.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  P10_CONFLICT_NON_CLAIMS,
  P10ConflictErrorCode,
  asP10ConflictVersionId,
  type P10AssignmentConflictRecord,
} from '../src/shared/assignmentConflictContracts.ts';
import {
  detectAssignmentConflicts,
  validateAssignmentConflictRecord,
  validateConflictLifecycleTransition,
  validateConflictVersionUpdate,
} from '../src/shared/assignmentConflictValidators.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  P10_ASSIGNMENT_CONTRACT_VERSION,
  asP10TerritoryAssignmentId,
  asP10TerritoryAssignmentVersionId,
  type P10TerritoryAssignmentRecord,
} from '../src/shared/territoryAssignmentContracts.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  type P10TerritoryRecord,
} from '../src/shared/territoryHierarchyContracts.ts';

const TENANT_A: TenantId = 'tenant-alpha-01';
const TENANT_B: TenantId = 'tenant-beta-02';
const ACTOR_ADMIN: ActorId = 'actor-admin-01';
const ACTOR_REP_1: ActorId = 'actor-rep-001';
const ACTOR_REP_2: ActorId = 'actor-rep-002';
const PARTY_A = 'pty_alpha_001' as PartyId;
const CUST_A = 'cust_alpha_001' as CustomerId;
const OUTLET_A = 'out_alpha_001' as OutletId;

function makeCustomerAssignment(
  suffix: string,
  territorySuffix: string,
  validFrom: string,
  validTo: string | null,
  overrides: Partial<P10TerritoryAssignmentRecord> = {},
): P10TerritoryAssignmentRecord {
  const tenantId = overrides.tenantId ?? TENANT_A;
  return {
    contractVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
    assignmentId: asP10TerritoryAssignmentId(`tasg_${suffix}`),
    assignmentVersionId: asP10TerritoryAssignmentVersionId(`tasv_${suffix}_v1`),
    tenantId,
    tenantSource: 'auth_token',
    subject: {
      kind: 'CUSTOMER',
      customerRef: {
        tenantId,
        tenantSource: 'auth_token',
        partyId: PARTY_A,
        customerId: CUST_A,
        outletId: OUTLET_A,
        p5SourceRef: {
          sourceDomain: P10SourceDomain.P5_PartyIdentity,
          sourceEntityType: 'Customer',
          sourceEntityId: CUST_A,
          tenantId,
          sourceContractVersion: 'p5.2.v1',
          referenceMode: 'read_only_reference',
        },
        ownsCustomerIdentity: false,
        coordinatesEstablishIdentity: false,
      },
    },
    territoryRef: {
      territoryId: asP10TerritoryId(`ter_${territorySuffix}`),
      tenantId,
      tenantSource: 'auth_token',
    },
    assignmentRole: 'account_coverage',
    classification: 'PRIMARY',
    status: 'ACTIVE',
    assignmentReason: 'Initial coverage assignment',
    provenance: {
      sourceKind: 'manual_admin',
      sourceRef: 'ADM-2026-001',
      recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      recordedByActorId: ACTOR_ADMIN,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    supersedesAssignmentVersionId: null,
    biTemporal: {
      recordId: asP10RecordId(`prec_asg_${suffix}_r1`),
      tenantId,
      validTime: {
        validFromUtc: asP10IsoUtcTimestamp(validFrom),
        validToUtc: validTo ? asP10IsoUtcTimestamp(validTo) : null,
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
      versionToken: asP10VersionToken('v1:f0000001'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_ADMIN,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    transitionReason: null,
    transitionedAtUtc: null,
    transitionedByActorId: null,
    preservesHistoricalRecord: true,
    ...overrides,
  };
}

function makeEmployeeAssignment(
  suffix: string,
  actorId: ActorId,
  territorySuffix: string,
  validFrom: string,
  validTo: string | null,
): P10TerritoryAssignmentRecord {
  return makeCustomerAssignment(suffix, territorySuffix, validFrom, validTo, {
    assignmentRole: 'sales_rep',
    subject: {
      kind: 'EMPLOYEE',
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      actorId,
      partyId: PARTY_A,
      p11SourceRef: {
        sourceDomain: P10SourceDomain.P11_DownstreamOrPeer,
        sourceEntityType: 'Employee',
        sourceEntityId: actorId,
        tenantId: TENANT_A,
        sourceContractVersion: null,
        referenceMode: 'read_only_reference',
      },
      ownsEmployeeIdentity: false,
      verifiesEmploymentEligibility: false,
      hasCanonicalP11ContractInRepo: false,
      hasCanonicalP5EmployeeId: false,
    },
  });
}

function makeTerritory(idSuffix: string, status: P10TerritoryRecord['status']): P10TerritoryRecord {
  return {
    contractVersion: P10_TERRITORY_CONTRACT_VERSION,
    territoryId: asP10TerritoryId(`ter_${idSuffix}`),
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
    status,
    createdAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    createdByActorId: ACTOR_ADMIN,
    lifecycleChangedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
    lifecycleChangedByActorId: ACTOR_ADMIN,
    lifecycleReason: null,
    biTemporal: {
      recordId: asP10RecordId(`prec_ter_${idSuffix}_r1`),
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
      versionToken: asP10VersionToken('v1:a0000001'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_ADMIN,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
  };
}

const DETECT_OPTS = {
  expectedTenantId: TENANT_A,
  detectedAtUtc: asP10IsoUtcTimestamp('2026-12-05T12:00:00Z'),
  detectedByActorId: ACTOR_ADMIN,
  actorKind: ActorKind.HumanUser,
  sourceRef: 'DETECTOR-RUN-2026-001',
};

describe('P10.06 — Assignment Conflict Detection & History', () => {
  it('enforces non-claims and detects primary overlaps, duplicates, conflicting employee ownership, and conflicting temporary assignments while ignoring abutting, secondary, and compatible temporary overlaps', () => {
    assert.equal(P10_CONFLICT_NON_CLAIMS.mutatesAssignmentsAutomatically, false);
    assert.equal(P10_CONFLICT_NON_CLAIMS.decidesBusinessOwnership, false);
    assert.equal(P10_CONFLICT_NON_CLAIMS.hasBackgroundProcessingWorker, false);
    assert.equal(P10_CONFLICT_NON_CLAIMS.treatsAllSecondaryOverlapsAsConflicts, false);
    assert.equal(P10_CONFLICT_NON_CLAIMS.treatsCompatibleTemporaryAsConflicts, false);
    assert.equal(P10_CONFLICT_NON_CLAIMS.includesBeatDefinitions, false);
    assert.equal(P10_CONFLICT_NON_CLAIMS.startsP1007OrLater, false);

    // 1. Abutting primary assignments -> ZERO conflicts
    const p1 = makeCustomerAssignment('p1', 'north-01', '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z');
    const pAbut = makeCustomerAssignment('p-abut', 'south-02', '2026-12-10T00:00:00Z', null);
    const sec = makeCustomerAssignment('sec-1', 'east-03', '2026-12-01T00:00:00Z', null, {
      classification: 'SECONDARY',
    });
    const tempCompat = makeCustomerAssignment('tmp-1', 'west-04', '2026-12-05T00:00:00Z', '2026-12-08T00:00:00Z', {
      classification: 'TEMPORARY',
    });
    const cleanRes = detectAssignmentConflicts([p1, pAbut, sec, tempCompat], DETECT_OPTS);
    assert.equal(cleanRes.ok, true);
    if (cleanRes.ok) {
      assert.equal(cleanRes.value.detectedConflicts.length, 0);
      assert.equal(cleanRes.value.autoAppliedChanges, 0);
    }

    // 2. Informational overlap emitted ONLY when explicitly requested
    const infoRes = detectAssignmentConflicts([p1, sec], {
      ...DETECT_OPTS,
      includeInformationalOverlaps: true,
    });
    assert.equal(infoRes.ok, true);
    if (infoRes.ok) {
      assert.equal(infoRes.value.detectedConflicts.length, 1);
      assert.equal(infoRes.value.detectedConflicts[0].category, 'INFORMATIONAL');
    }

    // 3. Conflicting primary overlap, duplicate assignment, conflicting temporary, and conflicting employee ownership
    const pOverlap = makeCustomerAssignment('p2', 'other-99', '2026-12-05T00:00:00Z', '2026-12-15T00:00:00Z');
    const pDup = makeCustomerAssignment('p-dup', 'north-01', '2026-12-02T00:00:00Z', '2026-12-06T00:00:00Z');
    const tempConflict = makeCustomerAssignment('tmp-2', 'hub-05', '2026-12-06T00:00:00Z', '2026-12-09T00:00:00Z', {
      classification: 'TEMPORARY',
    });
    const emp1 = makeEmployeeAssignment('emp-1', ACTOR_REP_1, 'zone-01', '2026-12-01T00:00:00Z', null);
    const emp2 = makeEmployeeAssignment('emp-2', ACTOR_REP_2, 'zone-01', '2026-12-03T00:00:00Z', null);

    const detRes = detectAssignmentConflicts(
      [p1, pOverlap, pDup, tempCompat, tempConflict, emp1, emp2],
      DETECT_OPTS,
    );
    assert.equal(detRes.ok, true);
    if (!detRes.ok) return;
    const kinds = new Set(detRes.value.detectedConflicts.map((c) => c.kind));
    assert.ok(kinds.has('overlapping_primary'));
    assert.ok(kinds.has('duplicate_assignment'));
    assert.ok(kinds.has('conflicting_temporary'));
    assert.ok(kinds.has('conflicting_responsibility_ownership'));
    assert.equal(
      detRes.value.detectedConflicts.every((c) =>
        c.recommendations.every((r) => r.isAdvisoryOnly === true && r.autoAppliesMutation === false),
      ),
      true,
    );

    // 4. Repeated detection deduplicates against existingConflicts
    const repeatRes = detectAssignmentConflicts(
      [p1, pOverlap, pDup, tempCompat, tempConflict, emp1, emp2],
      {
        ...DETECT_OPTS,
        existingConflicts: detRes.value.detectedConflicts,
      },
    );
    assert.equal(repeatRes.ok, true);
    if (repeatRes.ok) {
      assert.equal(repeatRes.value.detectedConflicts.length, 0);
      assert.equal(repeatRes.value.deduplicatedExistingIds.length, detRes.value.detectedConflicts.length);
    }
  });

  it('detects cross-tenant references, stale assignment versions, invalid territory lifecycle, and invalid effective dates', () => {
    const xTenant = makeCustomerAssignment('xt-1', 'north-01', '2026-12-01T00:00:00Z', null, {
      tenantId: TENANT_B,
    });
    const stale = makeCustomerAssignment('st-1', 'north-01', '2026-12-01T00:00:00Z', null);
    const retiredTer = makeTerritory('ret-01', 'RETIRED');
    const onRetired = makeCustomerAssignment('rt-1', 'ret-01', '2026-12-01T00:00:00Z', null);
    const badDates = makeCustomerAssignment('bd-1', 'south-02', '2026-12-10T00:00:00Z', '2026-12-05T00:00:00Z');

    const res = detectAssignmentConflicts([xTenant, stale, onRetired, badDates], {
      ...DETECT_OPTS,
      territoriesById: new Map([[retiredTer.territoryId, retiredTer]]),
      latestVersionByAssignmentId: new Map([[stale.assignmentId, 3]]),
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const byKind = new Map(res.value.detectedConflicts.map((c) => [c.kind, c]));
    assert.equal(byKind.get('cross_tenant_reference')?.category, 'INVALID_REFERENCE');
    assert.equal(byKind.get('cross_tenant_reference')?.severity, 'CRITICAL');
    assert.equal(byKind.get('stale_assignment_version')?.category, 'STALE_DATA');
    assert.equal(byKind.get('invalid_territory_lifecycle')?.category, 'INVALID_REFERENCE');
    assert.equal(byKind.get('invalid_effective_dates')?.category, 'INVALID_REFERENCE');
  });

  it('enforces conflict lifecycle transitions, blocks auto-resolution and AI actors, validates resolution metadata, and supports reopening', () => {
    const p1 = makeCustomerAssignment('lp1', 'north-01', '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z');
    const p2 = makeCustomerAssignment('lp2', 'south-02', '2026-12-05T00:00:00Z', '2026-12-15T00:00:00Z');
    const det = detectAssignmentConflicts([p1, p2], DETECT_OPTS);
    assert.equal(det.ok, true);
    if (!det.ok) return;
    const open = det.value.detectedConflicts[0];
    assert.equal(validateAssignmentConflictRecord(open, TENANT_A).ok, true);

    const validResolution = {
      selectedRecommendation: 'SUPERSEDE_EXISTING' as const,
      resolutionReason: 'Confirmed regional handoff with sales lead',
      evidenceRef: 'APPROVAL-2026-099',
      resolvedAtUtc: asP10IsoUtcTimestamp('2026-12-06T10:00:00Z'),
      resolvedByActorId: ACTOR_ADMIN,
      actorKind: ActorKind.HumanUser,
      autoApplied: false as const,
    };

    // Valid OPEN -> RESOLVED
    assert.equal(
      validateConflictLifecycleTransition({
        record: open,
        targetStatus: 'RESOLVED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-06T10:00:00Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.HumanUser,
        resolution: validResolution,
        reopenReason: null,
      }).ok,
      true,
    );

    // Unauthorized automatic resolution attempt (autoApplied: true)
    const autoRes = validateConflictLifecycleTransition({
      record: open,
      targetStatus: 'RESOLVED',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-06T10:00:00Z'),
      transitionedByActorId: ACTOR_ADMIN,
      actorKind: ActorKind.HumanUser,
      resolution: { ...validResolution, autoApplied: true as unknown as false },
      reopenReason: null,
    });
    assert.equal(autoRes.ok, false);
    if (!autoRes.ok) {
      assert.ok(autoRes.errors.some((e) => e.code === P10ConflictErrorCode.AutoResolutionForbidden));
    }

    // Invalid resolution metadata (missing reason/evidence)
    const badMeta = validateConflictLifecycleTransition({
      record: open,
      targetStatus: 'RESOLVED',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-06T10:00:00Z'),
      transitionedByActorId: ACTOR_ADMIN,
      actorKind: ActorKind.HumanUser,
      resolution: { ...validResolution, resolutionReason: '', evidenceRef: '' },
      reopenReason: null,
    });
    assert.equal(badMeta.ok, false);
    if (!badMeta.ok) {
      assert.ok(badMeta.errors.some((e) => e.code === P10ConflictErrorCode.InvalidResolutionMetadata));
    }

    // Reopening resolved conflict: valid with reason, rejected without reason, invalid RESOLVED -> UNDER_REVIEW
    const resolved: P10AssignmentConflictRecord = {
      ...open,
      status: 'RESOLVED',
      resolution: validResolution,
    };
    assert.equal(
      validateConflictLifecycleTransition({
        record: resolved,
        targetStatus: 'REOPENED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-07T09:00:00Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.HumanUser,
        resolution: null,
        reopenReason: 'New overlap evidence reported by field ops',
      }).ok,
      true,
    );
    const noReopenReason = validateConflictLifecycleTransition({
      record: resolved,
      targetStatus: 'REOPENED',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-07T09:00:00Z'),
      transitionedByActorId: ACTOR_ADMIN,
      actorKind: ActorKind.HumanUser,
      resolution: null,
      reopenReason: null,
    });
    assert.equal(noReopenReason.ok, false);
    if (!noReopenReason.ok) {
      assert.ok(noReopenReason.errors.some((e) => e.code === P10ConflictErrorCode.MissingReopenReason));
    }
    assert.equal(
      validateConflictLifecycleTransition({
        record: resolved,
        targetStatus: 'UNDER_REVIEW',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-07T09:00:00Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.HumanUser,
        resolution: null,
        reopenReason: null,
      }).ok,
      false,
    );

    // AI actor forbidden
    const aiRes = validateConflictLifecycleTransition({
      record: open,
      targetStatus: 'DISMISSED',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-06T10:00:00Z'),
      transitionedByActorId: 'actor-ai-001',
      actorKind: ActorKind.AiAgent,
      resolution: { ...validResolution, actorKind: ActorKind.AiAgent },
      reopenReason: null,
    });
    assert.equal(aiRes.ok, false);
    if (!aiRes.ok) {
      assert.ok(aiRes.errors.some((e) => e.code === P10ConflictErrorCode.AiActorForbidden));
    }
  });

  it('prevents historical conflict evidence mutation, guards hostile inputs, preserves purity, and keeps barrel untouched', () => {
    const p1 = makeCustomerAssignment('hp1', 'north-01', '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z');
    const p2 = makeCustomerAssignment('hp2', 'south-02', '2026-12-05T00:00:00Z', '2026-12-15T00:00:00Z');
    const det = detectAssignmentConflicts([p1, p2], DETECT_OPTS);
    assert.equal(det.ok, true);
    if (!det.ok) return;
    const prior = det.value.detectedConflicts[0];

    const validNext: P10AssignmentConflictRecord = {
      ...prior,
      conflictVersionId: asP10ConflictVersionId(`${prior.conflictVersionId}_v2`),
      supersedesConflictVersionId: prior.conflictVersionId,
      status: 'UNDER_REVIEW',
      biTemporal: {
        ...prior.biTemporal,
        recordId: asP10RecordId(`${prior.biTemporal.recordId}_r2`),
        revisionNumber: 2,
        supersedesRecordId: prior.biTemporal.recordId,
        transactionTime: {
          recordedAtUtc: asP10IsoUtcTimestamp('2026-12-06T08:00:00Z'),
          supersededAtUtc: null,
          isCurrentRevision: true,
        },
      },
      concurrency: {
        ...prior.concurrency,
        aggregateVersion: 2,
        versionToken: asP10VersionToken('v2:a0000002'),
        updatedAtUtc: asP10IsoUtcTimestamp('2026-12-06T08:00:00Z'),
      },
    };
    assert.equal(validateConflictVersionUpdate(prior, validNext).ok, true);

    // Tampered original evidence (severity / fingerprint / assignmentRefs mutated)
    const tampered = {
      ...validNext,
      severity: 'LOW' as const,
      conflictFingerprint: 'tampered-key',
      assignmentRefs: [],
      preservesOriginalEvidence: false as unknown as true,
    };
    const tampRes = validateConflictVersionUpdate(prior, tampered);
    assert.equal(tampRes.ok, false);
    if (!tampRes.ok) {
      assert.ok(tampRes.errors.some((e) => e.code === P10ConflictErrorCode.HistoricalEvidenceTampered));
    }

    // Hostile inputs: own __proto__, getter trap (must not fire), circular ref
    const protoObj = { ...prior };
    Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
    assert.equal(validateAssignmentConflictRecord(protoObj, TENANT_A).ok, false);

    let fired = false;
    const getterObj = { ...prior };
    Object.defineProperty(getterObj, 'description', {
      enumerable: true,
      get() {
        fired = true;
        return 'Trap';
      },
    });
    assert.equal(validateAssignmentConflictRecord(getterObj, TENANT_A).ok, false);
    assert.equal(fired, false);

    const circ: Record<string, unknown> = { ...prior };
    circ.self = circ;
    assert.equal(validateAssignmentConflictRecord(circ, TENANT_A).ok, false);

    // Static purity scan & barrel isolation
    const root = process.cwd();
    const contractsSrc = readFileSync(path.join(root, 'src/shared/assignmentConflictContracts.ts'), 'utf8');
    const validatorsSrc = readFileSync(path.join(root, 'src/shared/assignmentConflictValidators.ts'), 'utf8');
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

    assert.equal(barrelSrc.includes('assignmentConflict'), false);
  });
});
