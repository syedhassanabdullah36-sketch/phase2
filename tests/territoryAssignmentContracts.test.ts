/**
 * P10.05 — Effective-Dated Territory Assignments Adversarial Tests.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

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
  P10_ASSIGNMENT_NON_CLAIMS,
  P10AssignmentErrorCode,
  asP10TerritoryAssignmentId,
  asP10TerritoryAssignmentVersionId,
  type P10CustomerAssignmentSubject,
  type P10EmployeeAssignmentSubject,
  type P10TerritoryAssignmentRecord,
} from '../src/shared/territoryAssignmentContracts.ts';
import {
  validateAssignmentLifecycleTransition,
  validateAssignmentSet,
  validateAssignmentVersionUpdate,
  validateTerritoryAssignmentRecord,
} from '../src/shared/territoryAssignmentValidators.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  type P10TerritoryRecord,
} from '../src/shared/territoryHierarchyContracts.ts';

const TENANT_A: TenantId = 'tenant-alpha-01';
const TENANT_B: TenantId = 'tenant-beta-02';
const ACTOR_ADMIN: ActorId = 'actor-admin-01';
const ACTOR_REP: ActorId = 'actor-rep-001';
const PARTY_A = 'pty_alpha_001' as PartyId;
const CUST_A = 'cust_alpha_001' as CustomerId;
const OUTLET_A = 'out_alpha_001' as OutletId;

function makeCustomerSubject(tenantId: TenantId = TENANT_A): P10CustomerAssignmentSubject {
  return {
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
  };
}

function makeEmployeeSubject(
  actorId: ActorId = ACTOR_REP,
  tenantId: TenantId = TENANT_A,
): P10EmployeeAssignmentSubject {
  return {
    kind: 'EMPLOYEE',
    tenantId,
    tenantSource: 'auth_token',
    actorId,
    partyId: PARTY_A,
    p11SourceRef: {
      sourceDomain: P10SourceDomain.P11_DownstreamOrPeer,
      sourceEntityType: 'Employee',
      sourceEntityId: actorId,
      tenantId,
      sourceContractVersion: null,
      referenceMode: 'read_only_reference',
    },
    ownsEmployeeIdentity: false,
    verifiesEmploymentEligibility: false,
    hasCanonicalP11ContractInRepo: false,
    hasCanonicalP5EmployeeId: false,
  };
}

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
      versionToken: asP10VersionToken('v1:b0000001'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T08:00:00Z'),
      updatedByActorId: ACTOR_ADMIN,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
  };
}

function makeAssignment(
  suffix: string,
  overrides: Partial<P10TerritoryAssignmentRecord> = {},
): P10TerritoryAssignmentRecord {
  const tenantId = overrides.tenantId ?? TENANT_A;
  return {
    contractVersion: P10_ASSIGNMENT_CONTRACT_VERSION,
    assignmentId: asP10TerritoryAssignmentId(`tasg_${suffix}`),
    assignmentVersionId: asP10TerritoryAssignmentVersionId(`tasv_${suffix}_v1`),
    tenantId,
    tenantSource: 'auth_token',
    subject: makeCustomerSubject(tenantId),
    territoryRef: {
      territoryId: asP10TerritoryId('ter_north-01'),
      tenantId,
      tenantSource: 'auth_token',
    },
    assignmentRole: 'account_coverage',
    classification: 'PRIMARY',
    status: 'ACTIVE',
    assignmentReason: 'Initial territory coverage assignment',
    provenance: {
      sourceKind: 'manual_admin',
      sourceRef: 'ADM-TICKET-2026-001',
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
      versionToken: asP10VersionToken('v1:e0000001'),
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

describe('P10.05 — Effective-Dated Territory Assignments', () => {
  it('enforces non-claims, cross-tenant subject/territory rejections, role compatibility, and retired territory guards', () => {
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.ownsEmployeeIdentity, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.verifiesEmploymentEligibility, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.hasCanonicalP11ContractInRepo, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.hasCanonicalP5EmployeeId, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.assumesSingleTerritoryPerSubject, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.treatsAllOverlapsInvalid, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.includesConflictResolutionEngine, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.includesBeatDefinitions, false);
    assert.equal(P10_ASSIGNMENT_NON_CLAIMS.startsP1006OrLater, false);

    // Valid CUSTOMER and EMPLOYEE assignments
    const activeTer = makeTerritory('north-01', 'ACTIVE');
    assert.equal(
      validateTerritoryAssignmentRecord(makeAssignment('cust-01'), TENANT_A, { territory: activeTer }).ok,
      true,
    );
    const empOk = makeAssignment('emp-01', {
      subject: makeEmployeeSubject(ACTOR_REP),
      assignmentRole: 'sales_rep',
    });
    assert.equal(validateTerritoryAssignmentRecord(empOk, TENANT_A, { territory: activeTer }).ok, true);

    // Cross-tenant customer reference
    const xCust = makeAssignment('xcust-01', { subject: makeCustomerSubject(TENANT_B) });
    const xCustRes = validateTerritoryAssignmentRecord(xCust, TENANT_A);
    assert.equal(xCustRes.ok, false);
    if (!xCustRes.ok) {
      assert.ok(xCustRes.errors.some((e) => e.code === P10AssignmentErrorCode.CrossTenantReference));
    }

    // Cross-tenant employee reference
    const xEmp = makeAssignment('xemp-01', {
      subject: makeEmployeeSubject(ACTOR_REP, TENANT_B),
      assignmentRole: 'sales_rep',
    });
    const xEmpRes = validateTerritoryAssignmentRecord(xEmp, TENANT_A);
    assert.equal(xEmpRes.ok, false);
    if (!xEmpRes.ok) {
      assert.ok(xEmpRes.errors.some((e) => e.code === P10AssignmentErrorCode.CrossTenantReference));
    }

    // Cross-tenant territory reference
    const xTer = makeAssignment('xter-01', {
      territoryRef: {
        territoryId: asP10TerritoryId('ter_other-01'),
        tenantId: TENANT_B,
        tenantSource: 'auth_token',
      },
    });
    const xTerRes = validateTerritoryAssignmentRecord(xTer, TENANT_A);
    assert.equal(xTerRes.ok, false);
    if (!xTerRes.ok) {
      assert.ok(xTerRes.errors.some((e) => e.code === P10AssignmentErrorCode.CrossTenantReference));
    }

    // Mismatched role for subject kind
    const badRole = makeAssignment('role-01', { assignmentRole: 'sales_rep' });
    const badRoleRes = validateTerritoryAssignmentRecord(badRole, TENANT_A);
    assert.equal(badRoleRes.ok, false);
    if (!badRoleRes.ok) {
      assert.ok(badRoleRes.errors.some((e) => e.code === P10AssignmentErrorCode.InvalidAssignmentRole));
    }

    // Active assignment to RETIRED territory rejected; historical SUPERSEDED allowed
    const retiredTer = makeTerritory('ret-01', 'RETIRED');
    const actRet = makeAssignment('ret-act', {
      territoryRef: { territoryId: retiredTer.territoryId, tenantId: TENANT_A, tenantSource: 'auth_token' },
      status: 'ACTIVE',
    });
    const actRetRes = validateTerritoryAssignmentRecord(actRet, TENANT_A, { territory: retiredTer });
    assert.equal(actRetRes.ok, false);
    if (!actRetRes.ok) {
      assert.ok(actRetRes.errors.some((e) => e.code === P10AssignmentErrorCode.TerritoryLifecycleIncompatible));
    }

    const histRet = makeAssignment('ret-hist', {
      territoryRef: { territoryId: retiredTer.territoryId, tenantId: TENANT_A, tenantSource: 'auth_token' },
      status: 'SUPERSEDED',
    });
    assert.equal(
      validateTerritoryAssignmentRecord(histRet, TENANT_A, { territory: retiredTer }).ok,
      true,
    );

    // Employee claiming identity/eligibility ownership rejected
    const empClaim = makeAssignment('emp-clm', {
      assignmentRole: 'sales_rep',
      subject: {
        ...makeEmployeeSubject(ACTOR_REP),
        verifiesEmploymentEligibility: true as unknown as false,
      },
    });
    const empClaimRes = validateTerritoryAssignmentRecord(empClaim, TENANT_A);
    assert.equal(empClaimRes.ok, false);
    if (!empClaimRes.ok) {
      assert.ok(empClaimRes.errors.some((e) => e.code === P10AssignmentErrorCode.IdentityOwnershipClaimForbidden));
    }
  });

  it('distinguishes conflicting primaries and duplicates from valid secondary, temporary, distinct-role, and abutting boundary-timestamp assignments', () => {
    const primaryA = makeAssignment('prim-a', {
      territoryRef: { territoryId: asP10TerritoryId('ter_north-01'), tenantId: TENANT_A, tenantSource: 'auth_token' },
      biTemporal: {
        ...makeAssignment('tmp1').biTemporal,
        recordId: asP10RecordId('prec_prim_a'),
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
          validToUtc: asP10IsoUtcTimestamp('2026-12-10T00:00:00Z'),
        },
      },
    });

    // Exact boundary abutment [Dec 10, open) does NOT conflict with [Dec 1, Dec 10)
    const primaryAbut = makeAssignment('prim-abut', {
      territoryRef: { territoryId: asP10TerritoryId('ter_south-02'), tenantId: TENANT_A, tenantSource: 'auth_token' },
      biTemporal: {
        ...makeAssignment('tmp2').biTemporal,
        recordId: asP10RecordId('prec_prim_abut'),
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-10T00:00:00Z'),
          validToUtc: null,
        },
      },
    });
    const abutRes = validateAssignmentSet([primaryA, primaryAbut], TENANT_A);
    assert.equal(abutRes.ok, true);
    if (abutRes.ok) {
      assert.equal(abutRes.value.compatibleOverlaps.length, 0);
    }

    // Valid overlapping SECONDARY, TEMPORARY, and distinct-role PRIMARY
    const secondary = makeAssignment('sec-01', {
      territoryRef: { territoryId: asP10TerritoryId('ter_east-03'), tenantId: TENANT_A, tenantSource: 'auth_token' },
      classification: 'SECONDARY',
    });
    const temporary = makeAssignment('temp-01', {
      territoryRef: { territoryId: asP10TerritoryId('ter_west-04'), tenantId: TENANT_A, tenantSource: 'auth_token' },
      classification: 'TEMPORARY',
      biTemporal: {
        ...makeAssignment('tmp3').biTemporal,
        recordId: asP10RecordId('prec_temp_01'),
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-05T00:00:00Z'),
          validToUtc: asP10IsoUtcTimestamp('2026-12-08T00:00:00Z'),
        },
      },
    });
    const distinctRole = makeAssignment('delv-01', {
      territoryRef: { territoryId: asP10TerritoryId('ter_hub-05'), tenantId: TENANT_A, tenantSource: 'auth_token' },
      assignmentRole: 'delivery_coverage',
      classification: 'PRIMARY',
    });
    const okSet = validateAssignmentSet([primaryA, secondary, temporary, distinctRole], TENANT_A);
    assert.equal(okSet.ok, true);
    if (okSet.ok) {
      assert.equal(okSet.value.activeCount, 4);
      assert.ok(okSet.value.compatibleOverlaps.some((o) => o.overlapKind === 'primary_with_secondary'));
      assert.ok(okSet.value.compatibleOverlaps.some((o) => o.overlapKind === 'temporary_overlay'));
      assert.ok(okSet.value.compatibleOverlaps.some((o) => o.overlapKind === 'distinct_role_overlap'));
    }

    // Conflicting overlapping PRIMARY assignments on different territories
    const conflictPrimary = makeAssignment('prim-conf', {
      territoryRef: { territoryId: asP10TerritoryId('ter_other-99'), tenantId: TENANT_A, tenantSource: 'auth_token' },
      biTemporal: {
        ...makeAssignment('tmp4').biTemporal,
        recordId: asP10RecordId('prec_prim_conf'),
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-05T00:00:00Z'),
          validToUtc: asP10IsoUtcTimestamp('2026-12-15T00:00:00Z'),
        },
      },
    });
    const confRes = validateAssignmentSet([primaryA, conflictPrimary], TENANT_A);
    assert.equal(confRes.ok, false);
    if (!confRes.ok) {
      assert.ok(confRes.errors.some((e) => e.code === P10AssignmentErrorCode.ConflictingPrimaryAssignment));
    }

    // Duplicate overlapping identical assignment
    const dup = makeAssignment('dup-01', {
      territoryRef: primaryA.territoryRef,
      biTemporal: {
        ...makeAssignment('tmp5').biTemporal,
        recordId: asP10RecordId('prec_dup_01'),
        validTime: primaryA.biTemporal.validTime,
      },
    });
    const dupRes = validateAssignmentSet([primaryA, dup], TENANT_A);
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) {
      assert.ok(dupRes.errors.some((e) => e.code === P10AssignmentErrorCode.DuplicateAssignment));
    }

    // Historical SUPERSEDED record does NOT conflict with new ACTIVE primary
    const histSuperseded = makeAssignment('sup-old', {
      status: 'SUPERSEDED',
      territoryRef: primaryA.territoryRef,
      biTemporal: {
        ...makeAssignment('tmp6').biTemporal,
        recordId: asP10RecordId('prec_sup_old'),
        validTime: primaryA.biTemporal.validTime,
      },
    });
    assert.equal(validateAssignmentSet([histSuperseded, primaryA], TENANT_A).ok, true);
  });

  it('enforces assignment lifecycle transitions, open-ended expiry guard, invalid temporal ranges, and missing provenance', () => {
    const draft = makeAssignment('lf-draft', { status: 'DRAFT' });
    const openEndedActive = makeAssignment('lf-open', { status: 'ACTIVE' });
    const boundedActive = makeAssignment('lf-bnd', {
      status: 'ACTIVE',
      biTemporal: {
        ...draft.biTemporal,
        recordId: asP10RecordId('prec_lf_bnd'),
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
          validToUtc: asP10IsoUtcTimestamp('2026-12-15T00:00:00Z'),
        },
      },
    });
    const cancelled = makeAssignment('lf-canc', { status: 'CANCELLED' });

    // Valid DRAFT -> ACTIVE and ACTIVE -> EXPIRED at validToUtc
    assert.equal(
      validateAssignmentLifecycleTransition({
        record: draft,
        targetStatus: 'ACTIVE',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-02T00:00:00Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.HumanUser,
        reason: 'Approved launch',
      }).ok,
      true,
    );
    assert.equal(
      validateAssignmentLifecycleTransition({
        record: boundedActive,
        targetStatus: 'EXPIRED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-15T00:00:00Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.ServiceAccount,
        reason: 'Reached validToUtc',
      }).ok,
      true,
    );

    // Invalid DRAFT -> EXPIRED, EXPIRED on open-ended, early EXPIRED, CANCELLED -> ACTIVE, AI actor
    assert.equal(
      validateAssignmentLifecycleTransition({
        record: draft,
        targetStatus: 'EXPIRED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-20T00:00:00Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.HumanUser,
        reason: null,
      }).ok,
      false,
    );
    assert.equal(
      validateAssignmentLifecycleTransition({
        record: openEndedActive,
        targetStatus: 'EXPIRED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-20T00:00:00Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.HumanUser,
        reason: null,
      }).ok,
      false,
    );
    assert.equal(
      validateAssignmentLifecycleTransition({
        record: boundedActive,
        targetStatus: 'EXPIRED',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-14T23:59:59Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.HumanUser,
        reason: null,
      }).ok,
      false,
    );
    assert.equal(
      validateAssignmentLifecycleTransition({
        record: cancelled,
        targetStatus: 'ACTIVE',
        transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-20T00:00:00Z'),
        transitionedByActorId: ACTOR_ADMIN,
        actorKind: ActorKind.HumanUser,
        reason: 'Attempted resurrect',
      }).ok,
      false,
    );

    // Invalid temporal range & missing provenance
    const badTemporal = makeAssignment('tmp-bad', {
      biTemporal: {
        ...draft.biTemporal,
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-12-10T00:00:00Z'),
          validToUtc: asP10IsoUtcTimestamp('2026-12-10T00:00:00Z'),
        },
      },
      provenance: {
        ...draft.provenance,
        sourceRef: '',
      },
    });
    const badRes = validateTerritoryAssignmentRecord(badTemporal, TENANT_A);
    assert.equal(badRes.ok, false);
    if (!badRes.ok) {
      const codes = new Set(badRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10AssignmentErrorCode.InvalidTemporalRange));
      assert.ok(codes.has(P10AssignmentErrorCode.MissingProvenance));
    }
  });

  it('prevents historical mutation, silent retroactive backdating, and stale concurrency versions', () => {
    const prior = makeAssignment('hist-01', { status: 'ACTIVE' });
    const validNext: P10TerritoryAssignmentRecord = {
      ...prior,
      assignmentVersionId: asP10TerritoryAssignmentVersionId('tasv_hist-01_v2'),
      supersedesAssignmentVersionId: prior.assignmentVersionId,
      status: 'SUPERSEDED',
      transitionReason: 'Territory realignment Q1',
      transitionedAtUtc: asP10IsoUtcTimestamp('2026-12-05T10:00:00Z'),
      transitionedByActorId: ACTOR_ADMIN,
      biTemporal: {
        ...prior.biTemporal,
        recordId: asP10RecordId('prec_asg_hist-01_r2'),
        revisionNumber: 2,
        supersedesRecordId: prior.biTemporal.recordId,
        transactionTime: {
          recordedAtUtc: asP10IsoUtcTimestamp('2026-12-05T10:00:00Z'),
          supersededAtUtc: null,
          isCurrentRevision: true,
        },
      },
      concurrency: {
        ...prior.concurrency,
        aggregateVersion: 2,
        versionToken: asP10VersionToken('v2:e0000002'),
        updatedAtUtc: asP10IsoUtcTimestamp('2026-12-05T10:00:00Z'),
      },
    };
    assert.equal(validateAssignmentVersionUpdate(prior, validNext).ok, true);

    // Silent retroactive backdating blocked without explicit flag + reason
    const retroactive: P10TerritoryAssignmentRecord = {
      ...validNext,
      biTemporal: {
        ...validNext.biTemporal,
        validTime: {
          validFromUtc: asP10IsoUtcTimestamp('2026-11-15T00:00:00Z'),
          validToUtc: null,
        },
      },
    };
    const retroBlocked = validateAssignmentVersionUpdate(prior, retroactive);
    assert.equal(retroBlocked.ok, false);
    if (!retroBlocked.ok) {
      assert.ok(retroBlocked.errors.some((e) => e.code === P10AssignmentErrorCode.RetroactiveRewriteForbidden));
    }
    assert.equal(
      validateAssignmentVersionUpdate(prior, retroactive, {
        allowDocumentedRetroactiveCorrection: true,
      }).ok,
      true,
    );

    // Historical overwrite, stale concurrency, tampered preservesHistoricalRecord
    const tampered = {
      ...validNext,
      assignmentVersionId: prior.assignmentVersionId,
      supersedesAssignmentVersionId: null,
      concurrency: prior.concurrency,
      preservesHistoricalRecord: false as unknown as true,
    };
    const tampRes = validateAssignmentVersionUpdate(prior, tampered);
    assert.equal(tampRes.ok, false);
    if (!tampRes.ok) {
      const codes = new Set(tampRes.errors.map((e) => e.code));
      assert.ok(codes.has(P10AssignmentErrorCode.HistoricalRewriteForbidden));
      assert.ok(codes.has(P10AssignmentErrorCode.VersionConflict));
    }
  });

  it('guards hostile inputs, preserves static purity, and keeps src/shared/index.ts barrel untouched', () => {
    const base = makeAssignment('hos-01');
    const protoObj = { ...base };
    Object.defineProperty(protoObj, '__proto__', { value: { evil: true }, enumerable: true });
    assert.equal(validateTerritoryAssignmentRecord(protoObj, TENANT_A).ok, false);

    let fired = false;
    const getterObj = { ...base };
    Object.defineProperty(getterObj, 'assignmentReason', {
      enumerable: true,
      get() {
        fired = true;
        return 'Trap';
      },
    });
    assert.equal(validateTerritoryAssignmentRecord(getterObj, TENANT_A).ok, false);
    assert.equal(fired, false);

    const circ: Record<string, unknown> = { ...base };
    circ.self = circ;
    assert.equal(validateTerritoryAssignmentRecord(circ, TENANT_A).ok, false);

    const root = process.cwd();
    const contractsSrc = readFileSync(path.join(root, 'src/shared/territoryAssignmentContracts.ts'), 'utf8');
    const validatorsSrc = readFileSync(path.join(root, 'src/shared/territoryAssignmentValidators.ts'), 'utf8');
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

    assert.equal(barrelSrc.includes('territoryAssignment'), false);
  });
});
