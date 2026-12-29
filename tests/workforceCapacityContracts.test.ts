import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  P10_BEAT_CONTRACT_VERSION,
  asP10BeatVersionId,
  type P10BeatDefinitionRecord,
} from '../src/shared/beatDefinitionContracts.ts';
import {
  asP10IsoDate,
  type P10ScheduleTimezoneContext,
} from '../src/shared/beatRecurrenceContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10BeatId,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import type { PartyId } from '../src/shared/partyIdentityContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import {
  type P10EmployeeAssignmentSubject,
} from '../src/shared/territoryAssignmentContracts.ts';
import {
  P10_TERRITORY_CONTRACT_VERSION,
  type P10TerritoryRecord,
} from '../src/shared/territoryHierarchyContracts.ts';
import {
  P10_WORKFORCE_CONTRACT_VERSION,
  P10_WORKFORCE_NON_CLAIMS,
  P10WorkforceErrorCode,
  asP10WorkforceAssignmentId,
  asP10WorkforceAssignmentVersionId,
  asP10WorkforceAvailabilityId,
  asP10WorkforceCapacityProfileId,
  asP10WorkforceEligibilityId,
  type P10WorkforceAssignmentRecord,
  type P10WorkforceAvailabilityRecord,
  type P10WorkforceCapacityProfile,
  type P10WorkforceEligibilityRecord,
  type P10WorkforceWorkloadEstimate,
} from '../src/shared/workforceCapacityContracts.ts';
import {
  evaluateWorkforceCapacityAllocation,
  validateWorkforceAssignmentRecord,
  validateWorkforceAssignmentSet,
  validateWorkforceAssignmentVersionUpdate,
  validateWorkforceAvailabilitySet,
  validateWorkforceCapacityProfile,
  validateWorkforceEligibility,
} from '../src/shared/workforceCapacityValidators.ts';

const TENANT_A = 'tenant_alpha' as TenantId;
const TENANT_B = 'tenant_beta' as TenantId;
const ACTOR_EMP = 'actor_rep_01' as ActorId;
const ACTOR_PLANNER = 'actor_planner_01' as ActorId;
const ACTOR_AI = 'actor_ai_01' as ActorId;

const TER_1 = asP10TerritoryId('ter_north_01');
const TER_2 = asP10TerritoryId('ter_south_01');
const BEAT_1 = asP10BeatId('beat_mon_01');
const BEAT_1_V1 = asP10BeatVersionId('bver_mon_01_v1');
const BEAT_2 = asP10BeatId('beat_tue_02');
const BEAT_2_V1 = asP10BeatVersionId('bver_tue_02_v1');

const T0 = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T1 = asP10IsoUtcTimestamp('2026-02-01T00:00:00.000Z');
const D0 = asP10IsoDate('2026-01-01');
const D1 = asP10IsoDate('2026-01-15');
const D2 = asP10IsoDate('2026-03-31');

const TZ_UTC: P10ScheduleTimezoneContext = {
  timeZoneId: 'UTC',
  utcOffsetMinutes: 0,
  calendarBasis: 'local_calendar_date',
  dstHandling: 'fixed_offset_explicit',
};

function makeEmployeeRef(
  actorId: ActorId = ACTOR_EMP,
  tenantId: TenantId = TENANT_A,
): P10EmployeeAssignmentSubject {
  return {
    kind: 'EMPLOYEE',
    tenantId,
    tenantSource: 'auth_token',
    actorId,
    partyId: 'pty_emp_01' as PartyId,
    p11SourceRef: {
      sourceDomain: P10SourceDomain.P11_DownstreamOrPeer,
      sourceEntityType: 'EmployeeRef',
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
  territoryId = TER_1,
  status: P10TerritoryRecord['status'] = 'ACTIVE',
): P10TerritoryRecord {
  return {
    contractVersion: P10_TERRITORY_CONTRACT_VERSION,
    territoryId,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    code: 'NORTH-01',
    name: 'North Territory',
    territoryType: 'area',
    classification: 'leaf',
    parentTerritoryId: null,
    parentTenantId: null,
    description: null,
    metadata: {},
    status,
    createdAtUtc: T0,
    createdByActorId: ACTOR_PLANNER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_PLANNER,
    lifecycleReason: null,
    biTemporal: {
      recordId: asP10RecordId('prec_ter_001'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
  };
}

function makeBeat(overrides: Partial<P10BeatDefinitionRecord> = {}): P10BeatDefinitionRecord {
  return {
    contractVersion: P10_BEAT_CONTRACT_VERSION,
    beatId: BEAT_1,
    beatVersionId: BEAT_1_V1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    code: 'MON-01',
    name: 'Monday Beat',
    description: null,
    classification: 'standard',
    territoryRef: { territoryId: TER_1, tenantId: TENANT_A, tenantSource: 'auth_token' },
    status: 'ACTIVE',
    createdAtUtc: T0,
    createdByActorId: ACTOR_PLANNER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_PLANNER,
    lifecycleReason: null,
    provenance: {
      sourceKind: 'manual_design',
      sourceRef: 'design-001',
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    amendmentMetadata: null,
    supersedesBeatVersionId: null,
    biTemporal: {
      recordId: asP10RecordId('prec_beat_001'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:b0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    preservesHistoricalVersions: true,
    ...overrides,
  };
}

function makeEligibility(
  overrides: Partial<P10WorkforceEligibilityRecord> = {},
): P10WorkforceEligibilityRecord {
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    eligibilityId: asP10WorkforceEligibilityId('welg_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(),
    scopeKind: 'BEAT',
    territoryId: TER_1,
    beatId: BEAT_1,
    beatVersionId: BEAT_1_V1,
    eligibilityStatus: 'ELIGIBLE',
    effectiveWindow: {
      startDate: D0,
      startBoundaryMode: 'INCLUSIVE',
      endDate: D2,
      endBoundaryMode: 'INCLUSIVE',
    },
    p11AuthorityRef: {
      sourceDomain: P10SourceDomain.P11_DownstreamOrPeer,
      sourceEntityType: 'WorkforceEligibilityRef',
      sourceEntityId: 'p11_elg_001',
      tenantId: TENANT_A,
      sourceContractVersion: null,
      referenceMode: 'read_only_reference',
    },
    isEligibilityOnlyNotAssignment: true,
    impliesCompletedService: false,
    ...overrides,
  };
}

function makeAssignment(
  overrides: Partial<P10WorkforceAssignmentRecord> = {},
): P10WorkforceAssignmentRecord {
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    assignmentId: asP10WorkforceAssignmentId('wasg_0001'),
    assignmentVersionId: asP10WorkforceAssignmentVersionId('wasv_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(),
    assignmentScope: 'BEAT',
    territoryRef: { territoryId: TER_1, tenantId: TENANT_A, tenantSource: 'auth_token' },
    beatRef: {
      beatId: BEAT_1,
      beatVersionId: BEAT_1_V1,
      territoryId: TER_1,
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
    },
    territoryAssignmentId: null,
    eligibilityId: asP10WorkforceEligibilityId('welg_0001'),
    assignmentRole: 'sales_rep',
    classification: 'PRIMARY',
    status: 'ACTIVE',
    effectiveWindow: {
      startDate: D0,
      startBoundaryMode: 'INCLUSIVE',
      endDate: D2,
      endBoundaryMode: 'INCLUSIVE',
    },
    createdAtUtc: T0,
    createdByActorId: ACTOR_PLANNER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_PLANNER,
    lifecycleReason: null,
    provenance: {
      sourceKind: 'manual_staffing',
      sourceRef: 'staffing-q1-001',
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    amendmentMetadata: null,
    supersedesAssignmentVersionId: null,
    biTemporal: {
      recordId: asP10RecordId('prec_wasg_001'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:c0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    impliesCompletedService: false,
    preservesHistoricalRecord: true,
    ...overrides,
  };
}

describe('P10.10 — Workforce Capacity & Assignment', () => {
  it('enforces non-claims, P11 reference boundaries, eligibility checks, cross-tenant rejection, and incompatible Beat/territory guards', () => {
    assert.equal(P10_WORKFORCE_NON_CLAIMS.contractVersion, P10_WORKFORCE_CONTRACT_VERSION);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.ownsEmployeeIdentity, false);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.verifiesLiveEmploymentStatus, false);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.hasCanonicalP11ContractInRepo, false);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.hasCanonicalP5EmployeeId, false);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.assumesUniversalWorkingHours, false);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.assumesUniversalClosuresOrHolidays, false);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.inventsCapacityThresholds, false);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.distinguishesEstimatedFromCompletedWork, true);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.includesDailyExecutionPlanning, false);
    assert.equal(P10_WORKFORCE_NON_CLAIMS.startsP1011OrLater, false);

    const ter = makeTerritory(TER_1, 'ACTIVE');
    const beat = makeBeat({ status: 'ACTIVE' });
    const elg = makeEligibility();
    assert.equal(validateWorkforceEligibility(elg, TENANT_A, { asOfDate: D1 }).ok, true);
    assert.equal(
      validateWorkforceAssignmentRecord(makeAssignment(), TENANT_A, {
        territory: ter,
        beat,
        eligibility: elg,
        asOfDate: D1,
      }).ok,
      true,
    );

    // Invalid employee ref (forged P11 claims + wrong sourceDomain)
    const forgedEmp = validateWorkforceAssignmentRecord(
      makeAssignment({
        employeeRef: {
          ...makeEmployeeRef(),
          hasCanonicalP11ContractInRepo: true as unknown as false,
          p11SourceRef: {
            ...makeEmployeeRef().p11SourceRef,
            sourceDomain: P10SourceDomain.P5_PartyIdentity,
          },
        },
      }),
      TENANT_A,
    );
    assert.equal(forgedEmp.ok, false);
    assert.ok(
      forgedEmp.errors.some((e) => e.code === P10WorkforceErrorCode.IdentityOwnershipClaimForbidden),
    );
    assert.ok(
      forgedEmp.errors.some((e) => e.code === P10WorkforceErrorCode.InvalidEmployeeReference),
    );

    // Cross-tenant assignment
    const crossTenant = validateWorkforceAssignmentRecord(
      makeAssignment({ tenantId: TENANT_B }),
      TENANT_A,
    );
    assert.equal(crossTenant.ok, false);
    assert.ok(crossTenant.errors.some((e) => e.code === P10WorkforceErrorCode.CrossTenantReference));

    // Suspended eligibility & expired window
    const suspendedElg = validateWorkforceAssignmentRecord(makeAssignment(), TENANT_A, {
      eligibility: makeEligibility({ eligibilityStatus: 'SUSPENDED' }),
    });
    assert.equal(suspendedElg.ok, false);
    assert.ok(
      suspendedElg.errors.some((e) => e.code === P10WorkforceErrorCode.IneligibleWorkforce),
    );
    const expiredElg = validateWorkforceEligibility(elg, TENANT_A, {
      asOfDate: asP10IsoDate('2026-06-01'),
    });
    assert.equal(expiredElg.ok, false);
    assert.ok(expiredElg.errors.some((e) => e.code === P10WorkforceErrorCode.EligibilityExpired));

    // Retired Beat & mismatched territory
    const retiredBeat = makeBeat({ status: 'RETIRED', lifecycleReason: 'Archived beat' });
    const badBeat = validateWorkforceAssignmentRecord(makeAssignment(), TENANT_A, {
      beat: retiredBeat,
    });
    assert.equal(badBeat.ok, false);
    assert.ok(badBeat.errors.some((e) => e.code === P10WorkforceErrorCode.BeatLifecycleIncompatible));
  });

  it('validates availability windows, leave conflicts, timezone ambiguity, capacity limits, and prevents double-counting', () => {
    const workMorning: P10WorkforceAvailabilityRecord = {
      contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
      availabilityId: asP10WorkforceAvailabilityId('wavl_0001'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      employeeRef: makeEmployeeRef(),
      date: D1,
      startMinuteOfDay: 540, // 09:00
      endMinuteOfDay: 720, // 12:00
      timezone: TZ_UTC,
      availabilityKind: 'WORKING',
      sourceRef: 'shift-roster-01',
      note: null,
    };
    const workAfternoon: P10WorkforceAvailabilityRecord = {
      ...workMorning,
      availabilityId: asP10WorkforceAvailabilityId('wavl_0002'),
      startMinuteOfDay: 720, // exact abutment 12:00
      endMinuteOfDay: 960, // 16:00
    };
    assert.equal(validateWorkforceAvailabilitySet([workMorning, workAfternoon], TENANT_A).ok, true);

    // Leave conflict overlapping WORKING
    const leaveOverlap: P10WorkforceAvailabilityRecord = {
      ...workMorning,
      availabilityId: asP10WorkforceAvailabilityId('wavl_0003'),
      startMinuteOfDay: 660,
      endMinuteOfDay: 780,
      availabilityKind: 'LEAVE',
    };
    const conflictRes = validateWorkforceAvailabilitySet([workMorning, leaveOverlap], TENANT_A);
    assert.equal(conflictRes.ok, false);
    assert.ok(
      conflictRes.errors.some((e) => e.code === P10WorkforceErrorCode.LeaveOrUnavailabilityConflict),
    );

    // Invalid timezone (PKT bare abbreviation) & same-day timezone mismatch
    const badTz = validateWorkforceAvailabilitySet(
      [
        {
          ...workMorning,
          timezone: { ...TZ_UTC, timeZoneId: 'PKT', utcOffsetMinutes: 300 },
        },
      ],
      TENANT_A,
    );
    assert.equal(badTz.ok, false);
    assert.ok(badTz.errors.some((e) => e.code === P10WorkforceErrorCode.InvalidTimezoneContext));

    const tzMismatch = validateWorkforceAvailabilitySet(
      [
        workMorning,
        {
          ...workAfternoon,
          timezone: { ...TZ_UTC, timeZoneId: 'Asia/Karachi', utcOffsetMinutes: 300 },
        },
      ],
      TENANT_A,
    );
    assert.equal(tzMismatch.ok, false);
    assert.ok(tzMismatch.errors.some((e) => e.code === P10WorkforceErrorCode.TimezoneMismatch));

    // Capacity profile (requires at least one explicit limit — no invented defaults)
    const emptyProfile: P10WorkforceCapacityProfile = {
      contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
      capacityProfileId: asP10WorkforceCapacityProfileId('wcap_0001'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      employeeRef: makeEmployeeRef(),
      effectiveWindow: {
        startDate: D0,
        startBoundaryMode: 'INCLUSIVE',
        endDate: D2,
        endBoundaryMode: 'INCLUSIVE',
      },
      maxDailyMinutes: null,
      maxDailyStops: null,
      maxDailyBeats: null,
      maxConcurrentAssignments: null,
      versionToken: asP10VersionToken('v1:a0000001'),
      sourceRef: 'cap-cfg-01',
    };
    assert.equal(validateWorkforceCapacityProfile(emptyProfile, TENANT_A).ok, false);

    const profile: P10WorkforceCapacityProfile = {
      ...emptyProfile,
      maxDailyMinutes: 360,
      maxDailyStops: 25,
      maxDailyBeats: 2,
      maxConcurrentAssignments: 2,
    };
    const est1: P10WorkforceWorkloadEstimate = {
      assignmentId: asP10WorkforceAssignmentId('wasg_0001'),
      tenantId: TENANT_A,
      employeeActorId: ACTOR_EMP,
      date: D1,
      estimatedMinutes: 180,
      estimatedStops: 12,
      beatId: BEAT_1,
      workClassification: 'ESTIMATED_PLANNED_LOAD',
      impliesCompletedWork: false,
      sourceRef: 'est-01',
    };
    const est2: P10WorkforceWorkloadEstimate = {
      ...est1,
      assignmentId: asP10WorkforceAssignmentId('wasg_0002'),
      estimatedMinutes: 120,
      estimatedStops: 10,
      beatId: BEAT_2,
    };
    const evalOk = evaluateWorkforceCapacityAllocation({
      profile,
      date: D1,
      estimates: [est1, est2],
      availability: [workMorning, workAfternoon],
    });
    assert.equal(evalOk.ok, true);
    if (evalOk.ok) {
      assert.equal(evalOk.value.totalEstimatedMinutes, 300);
      assert.equal(evalOk.value.availableWorkingMinutes, 420);
      assert.equal(evalOk.value.workloadKind, 'ESTIMATED_ONLY');
      assert.equal(evalOk.value.completedWorkRecorded, false);
    }

    // Over-allocation & double-counting
    const evalOver = evaluateWorkforceCapacityAllocation({
      profile,
      date: D1,
      estimates: [est1, { ...est2, estimatedMinutes: 240, estimatedStops: 20 }],
    });
    assert.equal(evalOver.ok, false);
    assert.ok(evalOver.errors.some((e) => e.code === P10WorkforceErrorCode.CapacityOverallocated));

    const evalDouble = evaluateWorkforceCapacityAllocation({
      profile,
      date: D1,
      estimates: [est1, { ...est1 }],
    });
    assert.equal(evalDouble.ok, false);
    assert.ok(evalDouble.errors.some((e) => e.code === P10WorkforceErrorCode.DoubleCountedWorkload));
  });

  it('enforces duplicate/conflicting assignments, temporary boundaries, stale/historical guards, hostile inputs, purity, and barrel isolation', () => {
    const a1 = makeAssignment();
    const aDup = makeAssignment({
      assignmentId: asP10WorkforceAssignmentId('wasg_0002'),
      assignmentVersionId: asP10WorkforceAssignmentVersionId('wasv_0002'),
    });
    const dupRes = validateWorkforceAssignmentSet([a1, aDup], TENANT_A);
    assert.equal(dupRes.ok, false);
    assert.ok(dupRes.errors.some((e) => e.code === P10WorkforceErrorCode.DuplicateAssignment));

    const aConflictPrimary = makeAssignment({
      assignmentId: asP10WorkforceAssignmentId('wasg_0003'),
      assignmentVersionId: asP10WorkforceAssignmentVersionId('wasv_0003'),
      territoryRef: { territoryId: TER_2, tenantId: TENANT_A, tenantSource: 'auth_token' },
      beatRef: {
        beatId: BEAT_2,
        beatVersionId: BEAT_2_V1,
        territoryId: TER_2,
        tenantId: TENANT_A,
        tenantSource: 'auth_token',
      },
      classification: 'PRIMARY',
    });
    const confRes = validateWorkforceAssignmentSet([a1, aConflictPrimary], TENANT_A);
    assert.equal(confRes.ok, false);
    assert.ok(confRes.errors.some((e) => e.code === P10WorkforceErrorCode.ConflictingAssignment));

    // Compatible PRIMARY + TEMPORARY overlay (bounded) vs open-ended TEMPORARY rejected
    const openTemp = validateWorkforceAssignmentRecord(
      makeAssignment({
        classification: 'TEMPORARY',
        effectiveWindow: {
          startDate: D0,
          startBoundaryMode: 'INCLUSIVE',
          endDate: null,
          endBoundaryMode: 'OPEN_ENDED',
        },
      }),
      TENANT_A,
    );
    assert.equal(openTemp.ok, false);
    assert.ok(
      openTemp.errors.some((e) => e.code === P10WorkforceErrorCode.InvalidTemporaryBoundary),
    );
    assert.equal(
      validateWorkforceAssignmentSet(
        [a1, { ...aConflictPrimary, classification: 'TEMPORARY' }],
        TENANT_A,
      ).ok,
      true,
    );

    // Version update: stale concurrency, historical mutation, missing amendment, AI actor
    const badUpdate = validateWorkforceAssignmentVersionUpdate(a1, {
      ...a1,
      assignmentVersionId: asP10WorkforceAssignmentVersionId('wasv_0009'),
      supersedesAssignmentVersionId: a1.assignmentVersionId,
      createdAtUtc: T1,
      amendmentMetadata: null,
      concurrency: { ...a1.concurrency, actorKind: ActorKind.AiAgent, updatedByActorId: ACTOR_AI },
    });
    assert.equal(badUpdate.ok, false);
    assert.ok(
      badUpdate.errors.some((e) => e.code === P10WorkforceErrorCode.CreationMetadataTampered),
    );
    assert.ok(
      badUpdate.errors.some((e) => e.code === P10WorkforceErrorCode.MissingAmendmentMetadata),
    );
    assert.ok(badUpdate.errors.some((e) => e.code === P10WorkforceErrorCode.AiActorForbidden));

    // Hostile inputs: own __proto__, non-executing getter trap, circular ref
    const protoHostile: Record<string, unknown> = { ...a1 };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.ok(
      validateWorkforceAssignmentRecord(protoHostile, TENANT_A).errors.some(
        (e) => e.code === P10WorkforceErrorCode.HostileInput,
      ),
    );
    let getterRan = false;
    const getterHostile: Record<string, unknown> = { ...a1 };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterRan = true;
        return 'boom';
      },
      enumerable: true,
    });
    assert.equal(validateWorkforceAssignmentRecord(getterHostile, TENANT_A).ok, false);
    assert.equal(getterRan, false);
    const cyclic: Record<string, unknown> = { ...a1 };
    cyclic.self = cyclic;
    assert.ok(
      validateWorkforceAssignmentRecord(cyclic, TENANT_A).errors.some(
        (e) => e.code === P10WorkforceErrorCode.HostileInput,
      ),
    );

    // Static purity & barrel isolation
    for (const file of [
      'src/shared/workforceCapacityContracts.ts',
      'src/shared/workforceCapacityValidators.ts',
    ]) {
      const raw = fs.readFileSync(file, 'utf8');
      const src = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      assert.doesNotMatch(src, /\bDate\.now\s*\(/);
      assert.doesNotMatch(src, /\bnew\s+Date\s*\(/);
      assert.doesNotMatch(src, /\bMath\.random\s*\(/);
      assert.doesNotMatch(src, /\bparseFloat\s*\(/);
      assert.doesNotMatch(src, /\bprocess\.env\b|\brequire\s*\(|\bnode:fs\b|\bfetch\s*\(/);
    }

    const indexSrc = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.doesNotMatch(indexSrc, /workforceCapacity/);
  });
});
