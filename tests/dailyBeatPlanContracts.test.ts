import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
  asP10BeatMembershipId,
  asP10BeatMembershipVersionId,
  type P10BeatCustomerMembershipRecord,
} from '../src/shared/beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_CONTRACT_VERSION,
  asP10BeatVersionId,
  type P10BeatDefinitionRecord,
} from '../src/shared/beatDefinitionContracts.ts';
import {
  P10_RECURRENCE_CONTRACT_VERSION,
  asP10DistributorCalendarId,
  asP10IsoDate,
  asP10RecurrenceRuleId,
  asP10RecurrenceRuleVersionId,
  asP10ScheduleOccurrenceId,
  type P10ScheduleOccurrence,
  type P10ScheduleTimezoneContext,
} from '../src/shared/beatRecurrenceContracts.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import type { P10CustomerReference } from '../src/shared/customerGeographyContracts.ts';
import {
  P10_DAILY_PLAN_CONTRACT_VERSION,
  P10_DAILY_PLAN_NON_CLAIMS,
  P10_DAILY_PLAN_STATUSES,
  P10_DAILY_PLAN_TRANSITIONS,
  P10DailyPlanErrorCode,
  asP10DailyPlanVersionId,
  asP10SourceFingerprint,
  type P10DailyPlanConstructionInput,
  type P10DailyPlanStatus,
} from '../src/shared/dailyBeatPlanContracts.ts';
import {
  computeDailyPlanSourceFingerprint,
  constructDailyBeatPlan,
  evaluateDailyPlanInvalidation,
  validateDailyBeatPlanRecord,
  validateDailyBeatPlanSet,
} from '../src/shared/dailyBeatPlanValidators.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10BeatId,
  asP10BeatPlanId,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';
import type { P10EmployeeAssignmentSubject } from '../src/shared/territoryAssignmentContracts.ts';
import {
  P10_WORKFORCE_CONTRACT_VERSION,
  asP10WorkforceAssignmentId,
  asP10WorkforceAssignmentVersionId,
  asP10WorkforceAvailabilityId,
  asP10WorkforceCapacityProfileId,
  asP10WorkforceEligibilityId,
  type P10WorkforceAssignmentRecord,
  type P10WorkforceAvailabilityRecord,
  type P10WorkforceCapacityProfile,
  type P10WorkforceEligibilityRecord,
} from '../src/shared/workforceCapacityContracts.ts';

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
const RULE_1 = asP10RecurrenceRuleId('rrul_mon_01');
const RULE_1_V1 = asP10RecurrenceRuleVersionId('rrv_mon_01_v1');
const CAL_1 = asP10DistributorCalendarId('dcal_main_01');
const OCC_1 = asP10ScheduleOccurrenceId('socc_20260119_01');

const T0 = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T_PLAN = asP10IsoUtcTimestamp('2026-01-18T18:00:00.000Z');
const D_START = asP10IsoDate('2026-01-01');
const D_PLAN = asP10IsoDate('2026-01-19'); // Monday
const D_END = asP10IsoDate('2026-03-31');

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

function makeCustomerRef(
  customerId: string,
  tenantId: TenantId = TENANT_A,
  outletId: string | null = 'out_2001',
): P10CustomerReference {
  return {
    tenantId,
    tenantSource: 'auth_token',
    partyId: 'pty_cust_01' as PartyId,
    customerId: customerId as CustomerId,
    outletId: outletId as OutletId | null,
    p5SourceRef: {
      sourceDomain: P10SourceDomain.P5_PartyIdentity,
      sourceEntityType: 'Customer',
      sourceEntityId: customerId,
      tenantId,
      sourceContractVersion: 'p5.2.v1',
      referenceMode: 'read_only_reference',
    },
    ownsCustomerIdentity: false,
    coordinatesEstablishIdentity: false,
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

function makeOccurrence(overrides: Partial<P10ScheduleOccurrence> = {}): P10ScheduleOccurrence {
  return {
    contractVersion: P10_RECURRENCE_CONTRACT_VERSION,
    occurrenceId: OCC_1,
    tenantId: TENANT_A,
    ruleId: RULE_1,
    ruleVersionId: RULE_1_V1,
    beatId: BEAT_1,
    beatVersionId: BEAT_1_V1,
    territoryId: TER_1,
    calendarId: CAL_1,
    calendarVersionToken: asP10VersionToken('v1:d0000001'),
    timeZoneId: 'UTC',
    utcOffsetMinutes: 0,
    scheduledDate: D_PLAN,
    sourceRuleDate: D_PLAN,
    weekday: 'MON',
    originKind: 'recurrence_rule',
    status: 'SCHEDULED',
    appliedExceptionIds: [],
    ...overrides,
  };
}

function makeMembership(
  membershipId: string,
  customerId: string,
  sequencePosition: number | null,
  overrides: Partial<P10BeatCustomerMembershipRecord> = {},
): P10BeatCustomerMembershipRecord {
  const outletId = `out_${customerId}`;
  return {
    contractVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
    membershipId: asP10BeatMembershipId(membershipId),
    membershipVersionId: asP10BeatMembershipVersionId(`bmbv_${membershipId}_v1`),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    beatRef: {
      beatId: BEAT_1,
      beatVersionId: BEAT_1_V1,
      territoryId: TER_1,
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
    },
    customerRef: makeCustomerRef(customerId, TENANT_A, outletId),
    relationshipType: 'PRIMARY_SALES',
    p9SourceRef: null,
    status: 'ACTIVE',
    sequenceMode: sequencePosition === null ? 'UNSEQUENCED' : 'SEQUENCED',
    sequencePosition,
    unsequencedReason: sequencePosition === null ? 'Flexible visit order' : null,
    sequenceHistory: [],
    createdAtUtc: T0,
    createdByActorId: ACTOR_PLANNER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_PLANNER,
    lifecycleReason: null,
    provenance: {
      sourceKind: 'manual_curation',
      sourceRef: 'curate-001',
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    amendmentMetadata: null,
    supersedesMembershipVersionId: null,
    biTemporal: {
      recordId: asP10RecordId(`prec_${membershipId}`),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:e0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    impliesProofOfActualService: false,
    p9TransactionsAuthoritativeInP9: true,
    preservesHistoricalRecord: true,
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
      startDate: D_START,
      startBoundaryMode: 'INCLUSIVE',
      endDate: D_END,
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

function makeWorkforceAssignment(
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
      startDate: D_START,
      startBoundaryMode: 'INCLUSIVE',
      endDate: D_END,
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

function makeAvailability(
  overrides: Partial<P10WorkforceAvailabilityRecord> = {},
): P10WorkforceAvailabilityRecord {
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    availabilityId: asP10WorkforceAvailabilityId('wavl_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(),
    date: D_PLAN,
    startMinuteOfDay: 540, // 09:00
    endMinuteOfDay: 780, // 13:00 (240 min)
    timezone: TZ_UTC,
    availabilityKind: 'WORKING',
    sourceRef: 'shift-roster-01',
    note: null,
    ...overrides,
  };
}

function makeCapacityProfile(
  overrides: Partial<P10WorkforceCapacityProfile> = {},
): P10WorkforceCapacityProfile {
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    capacityProfileId: asP10WorkforceCapacityProfileId('wcap_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(),
    effectiveWindow: {
      startDate: D_START,
      startBoundaryMode: 'INCLUSIVE',
      endDate: D_END,
      endBoundaryMode: 'INCLUSIVE',
    },
    maxDailyMinutes: 240,
    maxDailyStops: 10,
    maxDailyBeats: 2,
    maxConcurrentAssignments: 3,
    versionToken: asP10VersionToken('v1:f0000001'),
    sourceRef: 'cap-cfg-01',
    ...overrides,
  };
}

function makeBaseInput(
  overrides: Partial<P10DailyPlanConstructionInput> = {},
): P10DailyPlanConstructionInput {
  const m1 = makeMembership('bmbr_0001', 'cust_1001', 2);
  const m2 = makeMembership('bmbr_0002', 'cust_1002', 1);
  const m3 = makeMembership('bmbr_0003', 'cust_1003', null);

  return {
    planId: asP10BeatPlanId('bpln_20260119_01'),
    planVersionId: asP10DailyPlanVersionId('dplv_20260119_v1'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    planningDate: D_PLAN,
    timezone: TZ_UTC,
    beat: makeBeat(),
    occurrence: makeOccurrence(),
    memberships: [m1, m2, m3],
    stopDurationEstimates: [
      {
        membershipId: m1.membershipId,
        plannedServiceMinutes: 30,
        sourceRef: 'std-svc-time-01',
      },
      {
        membershipId: m2.membershipId,
        plannedServiceMinutes: 45,
        sourceRef: 'std-svc-time-01',
      },
    ],
    workforceAssignment: makeWorkforceAssignment(),
    eligibility: makeEligibility(),
    availability: [makeAvailability()],
    capacityProfile: makeCapacityProfile(),
    targetStatus: 'VALIDATED',
    provenanceSourceRef: 'daily-plan-gen-001',
    createdAtUtc: T_PLAN,
    createdByActorId: ACTOR_PLANNER,
    actorKind: ActorKind.HumanUser,
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a0000002'),
      updatedAtUtc: T_PLAN,
      updatedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    ...overrides,
  };
}

describe('P10.11 — Daily Beat Planning', () => {
  it('enforces non-claims, DRAFT/VALIDATED-only lifecycle, deterministic construction, ordering, and explicit durations', () => {
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.contractVersion, P10_DAILY_PLAN_CONTRACT_VERSION);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.ownsEmployeeIdentity, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.impliesActualVisitExecuted, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.includesPublicationWorkflow, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.includesControlledAmendments, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.includesExecutionOrCancellationWorkflow, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.includesFieldVisitLifecycleOrGps, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.includesOfflineSync, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.includesRouteOptimization, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.silentlySubstitutesUnavailableEntities, false);
    assert.equal(P10_DAILY_PLAN_NON_CLAIMS.startsP1012OrLater, false);

    assert.deepEqual(P10_DAILY_PLAN_STATUSES, ['DRAFT', 'VALIDATED']);
    assert.deepEqual(P10_DAILY_PLAN_TRANSITIONS.DRAFT, ['VALIDATED']);
    assert.deepEqual(P10_DAILY_PLAN_TRANSITIONS.VALIDATED, ['DRAFT']);

    // Deterministic construction (VALIDATED)
    const input = makeBaseInput();
    const res1 = constructDailyBeatPlan(input);
    const res2 = constructDailyBeatPlan(input);
    assert.equal(res1.ok, true);
    assert.equal(res2.ok, true);
    assert.deepEqual(res1.value, res2.value);
    assert.equal(res1.value.status, 'VALIDATED');
    assert.equal(res1.value.totalPlannedStops, 3);
    assert.equal(res1.value.totalEstimatedMinutes, 75);
    assert.equal(res1.value.availableWorkingMinutes, 240);
    assert.equal(res1.value.impliesActualVisitExecuted, false);
    assert.equal(res1.value.silentlySubstitutesUnavailableEntities, false);
    assert.equal(res1.value.preservesVersionHistory, true);
    assert.match(res1.value.sourceFingerprint, /^sfp_[a-f0-9]{16}$/);

    // Sequenced stops precede unsequenced stops deterministically (1, 2, null)
    assert.deepEqual(
      res1.value.stops.map((s) => s.sequencePosition),
      [1, 2, null],
    );
    // Omitted duration remains explicit null (never invented)
    assert.equal(res1.value.stops[0].plannedServiceMinutes, 45);
    assert.equal(res1.value.stops[1].plannedServiceMinutes, 30);
    assert.equal(res1.value.stops[2].plannedServiceMinutes, null);
    assert.ok(
      res1.value.stops.every(
        (s) => s.stopKind === 'PLANNED_STOP' && s.impliesActualVisitExecuted === false,
      ),
    );

    // DRAFT plan is also valid
    const draftRes = constructDailyBeatPlan(makeBaseInput({ targetStatus: 'DRAFT' }));
    assert.equal(draftRes.ok, true);
    assert.equal(draftRes.value.status, 'DRAFT');

    // PUBLISHED beat is also eligible for planning
    const pubBeatRes = constructDailyBeatPlan(
      makeBaseInput({ beat: makeBeat({ status: 'PUBLISHED' }) }),
    );
    assert.equal(pubBeatRes.ok, true);

    // Record validator accepts constructed record
    assert.equal(validateDailyBeatPlanRecord(res1.value, TENANT_A).ok, true);

    // Invalid duration estimate rejected
    const badDur = constructDailyBeatPlan(
      makeBaseInput({
        stopDurationEstimates: [
          {
            membershipId: asP10BeatMembershipId('bmbr_0001'),
            plannedServiceMinutes: -5,
            sourceRef: 'bad-dur',
          },
        ],
      }),
    );
    assert.equal(badDur.ok, false);
    assert.ok(badDur.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidStopDuration));
  });

  it('rejects cross-tenant refs, incompatible Beats, occurrences, memberships, duplicates, workforce/availability/capacity violations', () => {
    // Cross-tenant Beat / occurrence / membership / workforce / availability / capacity
    const crossBeat = constructDailyBeatPlan(
      makeBaseInput({ beat: makeBeat({ tenantId: TENANT_B }) }),
    );
    assert.equal(crossBeat.ok, false);
    assert.ok(crossBeat.errors.some((e) => e.code === P10DailyPlanErrorCode.CrossTenantReference));

    const crossOcc = constructDailyBeatPlan(
      makeBaseInput({ occurrence: makeOccurrence({ tenantId: TENANT_B }) }),
    );
    assert.equal(crossOcc.ok, false);
    assert.ok(crossOcc.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidOccurrence));

    const crossWf = constructDailyBeatPlan(
      makeBaseInput({ workforceAssignment: makeWorkforceAssignment({ tenantId: TENANT_B }) }),
    );
    assert.equal(crossWf.ok, false);
    assert.ok(crossWf.errors.some((e) => e.code === P10DailyPlanErrorCode.CrossTenantReference));

    const crossAvail = constructDailyBeatPlan(
      makeBaseInput({ availability: [makeAvailability({ tenantId: TENANT_B })] }),
    );
    assert.equal(crossAvail.ok, false);
    assert.ok(crossAvail.errors.some((e) => e.code === P10DailyPlanErrorCode.CrossTenantReference));

    const crossCap = constructDailyBeatPlan(
      makeBaseInput({ capacityProfile: makeCapacityProfile({ tenantId: TENANT_B }) }),
    );
    assert.equal(crossCap.ok, false);
    assert.ok(crossCap.errors.some((e) => e.code === P10DailyPlanErrorCode.CrossTenantReference));

    // Retired and DRAFT Beat rejected
    for (const status of ['DRAFT', 'RETIRED'] as const) {
      const r = constructDailyBeatPlan(
        makeBaseInput({ beat: makeBeat({ status, lifecycleReason: 'Not plannable' }) }),
      );
      assert.equal(r.ok, false);
      assert.ok(r.errors.some((e) => e.code === P10DailyPlanErrorCode.BeatIncompatible));
    }

    // Non-SCHEDULED occurrence & mismatched occurrence date/beat
    const skippedOcc = constructDailyBeatPlan(
      makeBaseInput({ occurrence: makeOccurrence({ status: 'SKIPPED_BY_CALENDAR' }) }),
    );
    assert.equal(skippedOcc.ok, false);
    assert.ok(skippedOcc.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidOccurrence));

    const mismatchedOcc = constructDailyBeatPlan(
      makeBaseInput({
        occurrence: makeOccurrence({ scheduledDate: asP10IsoDate('2026-01-20'), weekday: 'TUE' }),
      }),
    );
    assert.equal(mismatchedOcc.ok, false);
    assert.ok(mismatchedOcc.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidOccurrence));

    // Inactive / wrong-version / ineffective membership rejected
    const suspendedMbr = constructDailyBeatPlan(
      makeBaseInput({
        memberships: [makeMembership('bmbr_0001', 'cust_1001', 1, { status: 'SUSPENDED' })],
      }),
    );
    assert.equal(suspendedMbr.ok, false);
    assert.ok(suspendedMbr.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidMembership));

    const wrongBeatMbr = constructDailyBeatPlan(
      makeBaseInput({
        memberships: [
          makeMembership('bmbr_0001', 'cust_1001', 1, {
            beatRef: {
              beatId: BEAT_2,
              beatVersionId: BEAT_2_V1,
              territoryId: TER_1,
              tenantId: TENANT_A,
              tenantSource: 'auth_token',
            },
          }),
        ],
      }),
    );
    assert.equal(wrongBeatMbr.ok, false);
    assert.ok(wrongBeatMbr.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidMembership));

    const futureMbr = constructDailyBeatPlan(
      makeBaseInput({
        memberships: [
          makeMembership('bmbr_0001', 'cust_1001', 1, {
            biTemporal: {
              recordId: asP10RecordId('prec_bmbr_0001'),
              tenantId: TENANT_A,
              validTime: {
                validFromUtc: asP10IsoUtcTimestamp('2026-02-01T00:00:00.000Z'),
                validToUtc: null,
              },
              transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
              revisionNumber: 1,
              supersedesRecordId: null,
            },
          }),
        ],
      }),
    );
    assert.equal(futureMbr.ok, false);
    assert.ok(futureMbr.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidMembership));

    // Duplicate membership, duplicate customer, duplicate sequencePosition
    const dupMbr = constructDailyBeatPlan(
      makeBaseInput({
        memberships: [
          makeMembership('bmbr_0001', 'cust_1001', 1),
          makeMembership('bmbr_0001', 'cust_1002', 2),
        ],
      }),
    );
    assert.equal(dupMbr.ok, false);
    assert.ok(dupMbr.errors.some((e) => e.code === P10DailyPlanErrorCode.DuplicateStop));

    const dupCust = constructDailyBeatPlan(
      makeBaseInput({
        memberships: [
          makeMembership('bmbr_0001', 'cust_1001', 1, {
            customerRef: makeCustomerRef('cust_1001', TENANT_A, 'out_same'),
          }),
          makeMembership('bmbr_0002', 'cust_1001', 2, {
            customerRef: makeCustomerRef('cust_1001', TENANT_A, 'out_same'),
          }),
        ],
      }),
    );
    assert.equal(dupCust.ok, false);
    assert.ok(dupCust.errors.some((e) => e.code === P10DailyPlanErrorCode.DuplicateStop));

    const dupSeq = constructDailyBeatPlan(
      makeBaseInput({
        memberships: [
          makeMembership('bmbr_0001', 'cust_1001', 1),
          makeMembership('bmbr_0002', 'cust_1002', 1),
        ],
      }),
    );
    assert.equal(dupSeq.ok, false);
    assert.ok(dupSeq.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidSequencePosition));

    // Incompatible workforce assignment (wrong territory / wrong beat / suspended eligibility)
    const wrongTerWf = constructDailyBeatPlan(
      makeBaseInput({
        workforceAssignment: makeWorkforceAssignment({
          territoryRef: { territoryId: TER_2, tenantId: TENANT_A, tenantSource: 'auth_token' },
        }),
      }),
    );
    assert.equal(wrongTerWf.ok, false);
    assert.ok(wrongTerWf.errors.some((e) => e.code === P10DailyPlanErrorCode.WorkforceIncompatible));

    const suspendedElg = constructDailyBeatPlan(
      makeBaseInput({
        eligibility: makeEligibility({ eligibilityStatus: 'SUSPENDED' }),
      }),
    );
    assert.equal(suspendedElg.ok, false);
    assert.ok(
      suspendedElg.errors.some((e) => e.code === P10DailyPlanErrorCode.WorkforceIncompatible),
    );

    const inactiveWf = constructDailyBeatPlan(
      makeBaseInput({
        workforceAssignment: makeWorkforceAssignment({ status: 'SUSPENDED' }),
      }),
    );
    assert.equal(inactiveWf.ok, false);
    assert.ok(inactiveWf.errors.some((e) => e.code === P10DailyPlanErrorCode.WorkforceIncompatible));

    // Unavailable employee (0 WORKING minutes on planningDate — fail closed, no silent substitution)
    const unavailableEmp = constructDailyBeatPlan(
      makeBaseInput({
        availability: [
          makeAvailability({
            availabilityKind: 'LEAVE',
          }),
        ],
      }),
    );
    assert.equal(unavailableEmp.ok, false);
    assert.ok(unavailableEmp.errors.some((e) => e.code === P10DailyPlanErrorCode.EmployeeUnavailable));

    // Capacity over-allocation (maxDailyMinutes and maxDailyStops)
    const overMinutes = constructDailyBeatPlan(
      makeBaseInput({
        capacityProfile: makeCapacityProfile({ maxDailyMinutes: 60 }),
      }),
    );
    assert.equal(overMinutes.ok, false);
    assert.ok(overMinutes.errors.some((e) => e.code === P10DailyPlanErrorCode.CapacityOverallocated));

    const overStops = constructDailyBeatPlan(
      makeBaseInput({
        capacityProfile: makeCapacityProfile({ maxDailyStops: 2 }),
      }),
    );
    assert.equal(overStops.ok, false);
    assert.ok(overStops.errors.some((e) => e.code === P10DailyPlanErrorCode.CapacityOverallocated));
  });

  it('rejects duplicate plans, P10.12 statuses, AI actors, invalidates on fingerprint drift, blocks hostile inputs, and preserves purity/barrel isolation', () => {
    const validRes = constructDailyBeatPlan(makeBaseInput());
    assert.equal(validRes.ok, true);
    const validPlan = validRes.value;

    // Duplicate planVersionId & duplicate (tenantId, planningDate, beatId, beatVersionId)
    const dupSetSame = validateDailyBeatPlanSet([validPlan, validPlan], TENANT_A);
    assert.equal(dupSetSame.ok, false);
    assert.ok(dupSetSame.errors.some((e) => e.code === P10DailyPlanErrorCode.DuplicatePlan));

    const secondVersionRes = constructDailyBeatPlan(
      makeBaseInput({ planVersionId: asP10DailyPlanVersionId('dplv_20260119_v2') }),
    );
    assert.equal(secondVersionRes.ok, true);
    const dupBeatDate = validateDailyBeatPlanSet([validPlan, secondVersionRes.value], TENANT_A);
    assert.equal(dupBeatDate.ok, false);
    assert.ok(dupBeatDate.errors.some((e) => e.code === P10DailyPlanErrorCode.DuplicatePlan));

    // Reject PUBLISHED / CANCELLED statuses (P10.12 only)
    for (const badStatus of ['PUBLISHED', 'CANCELLED', 'EXECUTED']) {
      const r = constructDailyBeatPlan(
        makeBaseInput({ targetStatus: badStatus as unknown as P10DailyPlanStatus }),
      );
      assert.equal(r.ok, false);
      assert.ok(r.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidPlanStatus));

      const recCheck = validateDailyBeatPlanRecord({ ...validPlan, status: badStatus }, TENANT_A);
      assert.equal(recCheck.ok, false);
      assert.ok(recCheck.errors.some((e) => e.code === P10DailyPlanErrorCode.InvalidPlanStatus));
    }

    // Reject AI_AGENT actor
    const aiActor = constructDailyBeatPlan(
      makeBaseInput({
        actorKind: ActorKind.AiAgent,
        createdByActorId: ACTOR_AI,
      }),
    );
    assert.equal(aiActor.ok, false);
    assert.ok(aiActor.errors.some((e) => e.code === P10DailyPlanErrorCode.AiActorForbidden));

    // Concurrency token invalid
    const badConc = constructDailyBeatPlan(
      makeBaseInput({
        concurrency: {
          schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
          aggregateVersion: 1,
          versionToken: asP10VersionToken('bad-token'),
          updatedAtUtc: T_PLAN,
          updatedByActorId: ACTOR_PLANNER,
          actorKind: ActorKind.HumanUser,
        },
      }),
    );
    assert.equal(badConc.ok, false);
    assert.ok(badConc.errors.some((e) => e.code === P10DailyPlanErrorCode.VersionConflict));

    // Fingerprint drift -> deterministic invalidation VALIDATED -> DRAFT
    const unchanged = evaluateDailyPlanInvalidation(validPlan, validPlan.sourceFingerprint);
    assert.equal(unchanged.invalidated, false);
    assert.equal(unchanged.nextStatus, 'VALIDATED');
    assert.equal(unchanged.reason, null);

    const driftedInput = makeBaseInput({
      beat: makeBeat({
        concurrency: {
          ...makeBeat().concurrency,
          aggregateVersion: 2,
          versionToken: asP10VersionToken('v2:b0000002'),
        },
      }),
    });
    const driftedFp = computeDailyPlanSourceFingerprint(driftedInput);
    assert.notEqual(driftedFp, validPlan.sourceFingerprint);

    const invalidated = evaluateDailyPlanInvalidation(validPlan, driftedFp);
    assert.equal(invalidated.invalidated, true);
    assert.equal(invalidated.previousStatus, 'VALIDATED');
    assert.equal(invalidated.nextStatus, 'DRAFT');
    assert.ok(invalidated.reason && invalidated.reason.length > 0);

    // Tampered fingerprint rejected by record validator
    const badFp = validateDailyBeatPlanRecord(
      { ...validPlan, sourceFingerprint: asP10SourceFingerprint('invalid_fp') },
      TENANT_A,
    );
    assert.equal(badFp.ok, false);
    assert.ok(badFp.errors.some((e) => e.code === P10DailyPlanErrorCode.SourceFingerprintMismatch));

    // Hostile inputs: own __proto__, non-executing getter trap, circular reference
    const protoHostile: Record<string, unknown> = { ...validPlan };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    const protoRes = validateDailyBeatPlanRecord(protoHostile, TENANT_A);
    assert.equal(protoRes.ok, false);
    assert.ok(protoRes.errors.some((e) => e.code === P10DailyPlanErrorCode.HostileInput));

    let getterExecuted = false;
    const getterHostile: Record<string, unknown> = { ...validPlan };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterExecuted = true;
        return 'boom';
      },
      enumerable: true,
    });
    const getterRes = validateDailyBeatPlanRecord(getterHostile, TENANT_A);
    assert.equal(getterRes.ok, false);
    assert.equal(getterExecuted, false);
    assert.ok(getterRes.errors.some((e) => e.code === P10DailyPlanErrorCode.HostileInput));

    const circularHostile: Record<string, unknown> = { ...validPlan };
    circularHostile.self = circularHostile;
    const circRes = validateDailyBeatPlanRecord(circularHostile, TENANT_A);
    assert.equal(circRes.ok, false);
    assert.ok(circRes.errors.some((e) => e.code === P10DailyPlanErrorCode.HostileInput));

    // Static purity scan on both P10.11 modules
    const forbiddenPatterns = [
      'Date.now(',
      'new Date(',
      'Math.random(',
      'parseFloat(',
      'process.env',
      'require(',
      'node:fs',
      'node:crypto',
      'fetch(',
    ];
    for (const filePath of [
      'src/shared/dailyBeatPlanContracts.ts',
      'src/shared/dailyBeatPlanValidators.ts',
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbiddenPatterns) {
        assert.equal(
          code.includes(pat),
          false,
          `Purity violation in ${filePath}: found forbidden '${pat}'`,
        );
      }
    }

    // Barrel isolation: src/shared/index.ts must not export P10.11 symbols
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('dailyBeatPlan'), false);
    assert.equal(barrel.includes('P10_DAILY_PLAN'), false);
  });
});
