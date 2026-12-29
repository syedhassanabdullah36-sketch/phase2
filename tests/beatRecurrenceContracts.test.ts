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
  P10_RECURRENCE_NON_CLAIMS,
  P10RecurrenceErrorCode,
  asP10DistributorCalendarId,
  asP10IsoDate,
  asP10RecurrenceRuleId,
  asP10RecurrenceRuleVersionId,
  asP10ScheduleExceptionId,
  asP10ScheduleOccurrenceId,
  asP10ServicingFrequencyId,
  type P10BeatRecurrenceRuleRecord,
  type P10CustomerServicingFrequencyRecord,
  type P10DistributorCalendar,
  type P10ScheduleExceptionRecord,
  type P10ScheduleTimezoneContext,
} from '../src/shared/beatRecurrenceContracts.ts';
import {
  generateBeatScheduleOccurrences,
  isLeapYear,
  validateBeatRecurrenceRuleRecord,
  validateCustomerServicingFrequency,
  validateDistributorCalendar,
  validateGeneratedScheduleOccurrences,
  validateRecurrenceRuleVersionUpdate,
  validateScheduleExceptions,
} from '../src/shared/beatRecurrenceValidators.ts';
import { type P10CustomerReference } from '../src/shared/customerGeographyContracts.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10BeatId,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';

const TENANT_A = 'tenant_alpha' as TenantId;
const TENANT_B = 'tenant_beta' as TenantId;
const ACTOR_USER = 'actor_planner_01' as ActorId;
const ACTOR_APPROVER = 'actor_mgr_01' as ActorId;
const ACTOR_AI = 'actor_ai_01' as ActorId;

const TER_1 = asP10TerritoryId('ter_north_01');
const BEAT_1 = asP10BeatId('beat_mon_01');
const BEAT_1_V1 = asP10BeatVersionId('bver_mon_01_v1');
const CAL_1 = asP10DistributorCalendarId('dcal_custom_01');
const RULE_1 = asP10RecurrenceRuleId('rrul_0001');
const RULE_1_V1 = asP10RecurrenceRuleVersionId('rrv_0001');
const RULE_1_V2 = asP10RecurrenceRuleVersionId('rrv_0002');

const T0 = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T1 = asP10IsoUtcTimestamp('2026-02-01T00:00:00.000Z');

const TZ_UTC: P10ScheduleTimezoneContext = {
  timeZoneId: 'UTC',
  utcOffsetMinutes: 0,
  calendarBasis: 'local_calendar_date',
  dstHandling: 'fixed_offset_explicit',
};

function makeCalendar(overrides: Partial<P10DistributorCalendar> = {}): P10DistributorCalendar {
  return {
    calendarId: CAL_1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    name: 'Caller Custom Working Calendar',
    ownerRef: 'ops-config:cal-01',
    sourceKind: 'tenant_configured',
    sourceRef: 'tenant-cal-config-v1',
    timezone: TZ_UTC,
    workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    weeklyClosures: ['SUN'],
    holidays: [
      {
        date: asP10IsoDate('2026-01-14'),
        label: 'Configured Maintenance Closure',
        holidayKind: 'closure',
        sourceRef: 'tenant-holiday-list-2026',
      },
    ],
    versionToken: asP10VersionToken('v1:a0000001'),
    ...overrides,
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
    createdByActorId: ACTOR_USER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_USER,
    lifecycleReason: null,
    provenance: {
      sourceKind: 'manual_design',
      sourceRef: 'design-001',
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_USER,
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
      updatedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    preservesHistoricalVersions: true,
    ...overrides,
  };
}

function makeRule(
  overrides: Partial<P10BeatRecurrenceRuleRecord> = {},
): P10BeatRecurrenceRuleRecord {
  return {
    contractVersion: P10_RECURRENCE_CONTRACT_VERSION,
    ruleId: RULE_1,
    ruleVersionId: RULE_1_V1,
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    beatRef: {
      beatId: BEAT_1,
      beatVersionId: BEAT_1_V1,
      territoryId: TER_1,
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
    },
    calendarId: CAL_1,
    calendarVersionToken: asP10VersionToken('v1:a0000001'),
    timezone: TZ_UTC,
    pattern: {
      frequency: 'WEEKLY',
      interval: 1,
      weekdays: ['WED'],
      monthDay: null,
      monthEndPolicy: null,
    },
    effectiveWindow: {
      startDate: asP10IsoDate('2026-01-01'),
      startBoundaryMode: 'INCLUSIVE',
      endDate: asP10IsoDate('2026-01-31'),
      endBoundaryMode: 'INCLUSIVE',
    },
    nonWorkingDayPolicy: 'SKIP',
    holidayHandlingPolicy: 'MARK_BLOCKED',
    status: 'ACTIVE',
    createdAtUtc: T0,
    createdByActorId: ACTOR_USER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_USER,
    lifecycleReason: null,
    amendmentMetadata: null,
    supersedesRuleVersionId: null,
    biTemporal: {
      recordId: asP10RecordId('prec_rrul_001'),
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
      updatedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    preservesHistoricalVersions: true,
    mutatesBeatMembershipOrCustomerIdentity: false,
    ...overrides,
  };
}

function makeCustomerRef(customerId: string = 'cust_1001'): P10CustomerReference {
  return {
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    partyId: 'pty_1001' as PartyId,
    customerId: customerId as CustomerId,
    outletId: 'out_2001' as OutletId,
    p5SourceRef: {
      sourceDomain: P10SourceDomain.P5_PartyIdentity,
      sourceEntityType: 'Customer',
      sourceEntityId: customerId,
      tenantId: TENANT_A,
      sourceContractVersion: 'p5.2.v1',
      referenceMode: 'read_only_reference',
    },
    ownsCustomerIdentity: false,
    coordinatesEstablishIdentity: false,
  };
}

function makeMembership(): P10BeatCustomerMembershipRecord {
  return {
    contractVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
    membershipId: asP10BeatMembershipId('bmbr_0001'),
    membershipVersionId: asP10BeatMembershipVersionId('bmbv_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    beatRef: {
      beatId: BEAT_1,
      beatVersionId: BEAT_1_V1,
      territoryId: TER_1,
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
    },
    customerRef: makeCustomerRef(),
    relationshipType: 'PRIMARY_SALES',
    p9SourceRef: null,
    status: 'ACTIVE',
    sequenceMode: 'SEQUENCED',
    sequencePosition: 1,
    unsequencedReason: null,
    sequenceHistory: [],
    createdAtUtc: T0,
    createdByActorId: ACTOR_USER,
    lifecycleChangedAtUtc: T0,
    lifecycleChangedByActorId: ACTOR_USER,
    lifecycleReason: null,
    provenance: {
      sourceKind: 'manual_curation',
      sourceRef: 'cur-001',
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
      note: null,
    },
    amendmentMetadata: null,
    supersedesMembershipVersionId: null,
    biTemporal: {
      recordId: asP10RecordId('prec_bmbr_001'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:d0000001'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    impliesProofOfActualService: false,
    p9TransactionsAuthoritativeInP9: true,
    preservesHistoricalRecord: true,
  };
}

describe('P10.09 — Recurrence & Scheduling Engine', () => {
  it('enforces non-claims, tenant isolation, Beat compatibility, malformed rules, timezone ambiguity, effective windows, and custom calendar rules', () => {
    assert.equal(P10_RECURRENCE_NON_CLAIMS.contractVersion, P10_RECURRENCE_CONTRACT_VERSION);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.inventsPakistanHolidays, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.assumesUniversalWorkingWeek, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.assumesUniformCustomerFrequency, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.mutatesBeatMembershipOrCustomerIdentity, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.includesWorkforceCapacityPlanning, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.includesDailyExecutionPlans, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.includesPublicationWorkflows, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.includesRouteOptimization, false);
    assert.equal(P10_RECURRENCE_NON_CLAIMS.startsP1010OrLater, false);

    const cal = makeCalendar();
    const beat = makeBeat({ status: 'ACTIVE' });
    assert.equal(validateBeatRecurrenceRuleRecord(makeRule(), TENANT_A, { beat, calendar: cal }).ok, true);

    // Cross-tenant isolation
    const crossTenant = validateBeatRecurrenceRuleRecord(makeRule({ tenantId: TENANT_B }), TENANT_A);
    assert.equal(crossTenant.ok, false);
    assert.ok(crossTenant.errors.some((e) => e.code === P10RecurrenceErrorCode.CrossTenantReference));

    // Retired Beat rejects ACTIVE rule; historical SUPERSEDED rule preserved
    const retiredBeat = makeBeat({ status: 'RETIRED', lifecycleReason: 'Replaced beat' });
    const activeOnRetired = validateBeatRecurrenceRuleRecord(makeRule(), TENANT_A, { beat: retiredBeat });
    assert.equal(activeOnRetired.ok, false);
    assert.ok(
      activeOnRetired.errors.some((e) => e.code === P10RecurrenceErrorCode.BeatLifecycleIncompatible),
    );
    assert.equal(
      validateBeatRecurrenceRuleRecord(
        makeRule({ status: 'SUPERSEDED', lifecycleReason: 'Beat retired' }),
        TENANT_A,
        { beat: retiredBeat },
      ).ok,
      true,
    );

    // Malformed / contradictory patterns
    const dailyWithDays = validateBeatRecurrenceRuleRecord(
      makeRule({
        pattern: { frequency: 'DAILY', interval: 1, weekdays: ['MON'], monthDay: null, monthEndPolicy: null },
      }),
      TENANT_A,
    );
    assert.equal(dailyWithDays.ok, false);
    assert.ok(
      dailyWithDays.errors.some((e) => e.code === P10RecurrenceErrorCode.InvalidRecurrencePattern),
    );

    const monthlyNoPolicy = validateBeatRecurrenceRuleRecord(
      makeRule({
        pattern: { frequency: 'MONTHLY', interval: 1, weekdays: [], monthDay: 31, monthEndPolicy: null },
      }),
      TENANT_A,
    );
    assert.equal(monthlyNoPolicy.ok, false);
    assert.ok(
      monthlyNoPolicy.errors.some((e) => e.code === P10RecurrenceErrorCode.InvalidRecurrencePattern),
    );

    // Timezone ambiguity (bare abbreviation & UTC non-zero offset)
    const badTz = validateBeatRecurrenceRuleRecord(
      makeRule({ timezone: { ...TZ_UTC, timeZoneId: 'PKT', utcOffsetMinutes: 300 } }),
      TENANT_A,
    );
    assert.equal(badTz.ok, false);
    assert.ok(badTz.errors.some((e) => e.code === P10RecurrenceErrorCode.InvalidTimezoneContext));

    const badUtc = validateBeatRecurrenceRuleRecord(
      makeRule({ timezone: { ...TZ_UTC, timeZoneId: 'UTC', utcOffsetMinutes: 60 } }),
      TENANT_A,
    );
    assert.equal(badUtc.ok, false);
    assert.ok(badUtc.errors.some((e) => e.code === P10RecurrenceErrorCode.InvalidTimezoneContext));

    // Effective window boundaries: empty exclusive [d, d) rejected
    const emptyExclusive = validateBeatRecurrenceRuleRecord(
      makeRule({
        effectiveWindow: {
          startDate: asP10IsoDate('2026-01-10'),
          startBoundaryMode: 'INCLUSIVE',
          endDate: asP10IsoDate('2026-01-10'),
          endBoundaryMode: 'EXCLUSIVE',
        },
      }),
      TENANT_A,
    );
    assert.equal(emptyExclusive.ok, false);
    assert.ok(
      emptyExclusive.errors.some((e) => e.code === P10RecurrenceErrorCode.InvalidEffectiveWindow),
    );

    // Custom Sun-Thu calendar valid (no universal Mon-Fri assumption); overlapping/incomplete rejected
    const sunThuCal = makeCalendar({
      workingDays: ['SUN', 'MON', 'TUE', 'WED', 'THU'],
      weeklyClosures: ['FRI', 'SAT'],
      holidays: [],
    });
    assert.equal(validateDistributorCalendar(sunThuCal, TENANT_A).ok, true);

    const badCal = makeCalendar({
      workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
      weeklyClosures: ['FRI', 'SAT'],
    });
    assert.equal(validateDistributorCalendar(badCal, TENANT_A).ok, false);
    assert.ok(
      validateDistributorCalendar(badCal, TENANT_A).errors.some(
        (e) => e.code === P10RecurrenceErrorCode.InvalidCalendar,
      ),
    );
  });

  it('produces deterministic bounded occurrences for month-end policies, leap years, holidays, overrides, and detects duplicates/conflicts', () => {
    assert.equal(isLeapYear(2028), true);
    assert.equal(isLeapYear(2026), false);
    assert.equal(isLeapYear(1900), false);
    assert.equal(isLeapYear(2000), true);

    const noHolidayCal = makeCalendar({ holidays: [] });

    // Month-end: day 31 in Feb 2026 across all 3 explicit policies
    const skipMonthEnd = generateBeatScheduleOccurrences({
      rule: makeRule({
        pattern: { frequency: 'MONTHLY', interval: 1, weekdays: [], monthDay: 31, monthEndPolicy: 'SKIP' },
        effectiveWindow: {
          startDate: asP10IsoDate('2026-01-31'),
          startBoundaryMode: 'INCLUSIVE',
          endDate: asP10IsoDate('2026-03-31'),
          endBoundaryMode: 'INCLUSIVE',
        },
        nonWorkingDayPolicy: 'SKIP',
      }),
      calendar: makeCalendar({ workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'], weeklyClosures: [], holidays: [] }),
      windowStart: asP10IsoDate('2026-01-01'),
      windowEnd: asP10IsoDate('2026-03-31'),
      maxOccurrences: 10,
    });
    assert.equal(skipMonthEnd.ok, true);
    if (skipMonthEnd.ok) {
      assert.deepEqual(skipMonthEnd.value.occurrences.map((o) => o.scheduledDate), ['2026-01-31', '2026-03-31']);
    }

    const clampMonthEnd = generateBeatScheduleOccurrences({
      rule: makeRule({
        pattern: {
          frequency: 'MONTHLY',
          interval: 1,
          weekdays: [],
          monthDay: 31,
          monthEndPolicy: 'CLAMP_TO_LAST_DAY',
        },
        effectiveWindow: {
          startDate: asP10IsoDate('2026-01-31'),
          startBoundaryMode: 'INCLUSIVE',
          endDate: asP10IsoDate('2026-03-31'),
          endBoundaryMode: 'EXCLUSIVE',
        },
      }),
      calendar: makeCalendar({ workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'], weeklyClosures: [], holidays: [] }),
      windowStart: asP10IsoDate('2026-01-01'),
      windowEnd: asP10IsoDate('2026-03-31'),
      maxOccurrences: 10,
    });
    assert.equal(clampMonthEnd.ok, true);
    if (clampMonthEnd.ok) {
      // EXCLUSIVE 2026-03-31 excluded; Feb clamped to 2026-02-28
      assert.deepEqual(clampMonthEnd.value.occurrences.map((o) => o.scheduledDate), ['2026-01-31', '2026-02-28']);
    }

    // Leap year 2028-02-29 emitted directly
    const leapRun = generateBeatScheduleOccurrences({
      rule: makeRule({
        pattern: { frequency: 'MONTHLY', interval: 1, weekdays: [], monthDay: 29, monthEndPolicy: 'SKIP' },
        effectiveWindow: {
          startDate: asP10IsoDate('2028-01-29'),
          startBoundaryMode: 'INCLUSIVE',
          endDate: asP10IsoDate('2028-03-29'),
          endBoundaryMode: 'INCLUSIVE',
        },
      }),
      calendar: noHolidayCal,
      windowStart: asP10IsoDate('2028-02-01'),
      windowEnd: asP10IsoDate('2028-02-29'),
      maxOccurrences: 5,
    });
    assert.equal(leapRun.ok, true);
    if (leapRun.ok) {
      assert.deepEqual(leapRun.value.occurrences.map((o) => o.scheduledDate), ['2028-02-29']);
    }

    // Holiday MARK_BLOCKED vs APPROVED_CALENDAR_OVERRIDE + determinism check
    const calWithHoliday = makeCalendar();
    const blockedRun = generateBeatScheduleOccurrences({
      rule: makeRule(),
      calendar: calWithHoliday,
      windowStart: asP10IsoDate('2026-01-01'),
      windowEnd: asP10IsoDate('2026-01-31'),
      maxOccurrences: 10,
    });
    assert.equal(blockedRun.ok, true);
    if (blockedRun.ok) {
      const jan14 = blockedRun.value.occurrences.find((o) => o.scheduledDate === '2026-01-14');
      assert.equal(jan14?.status, 'BLOCKED_HOLIDAY');
      assert.equal(blockedRun.value.blockedCount, 1);
    }

    const overrideEx: P10ScheduleExceptionRecord = {
      contractVersion: P10_RECURRENCE_CONTRACT_VERSION,
      exceptionId: asP10ScheduleExceptionId('sexc_0001'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      ruleId: RULE_1,
      ruleVersionId: RULE_1_V1,
      beatId: BEAT_1,
      beatVersionId: BEAT_1_V1,
      exceptionType: 'APPROVED_CALENDAR_OVERRIDE',
      exceptionDate: asP10IsoDate('2026-01-14'),
      status: 'ACTIVE',
      reason: 'Approved peak demand servicing on closure date',
      approvalRef: 'APR-2026-014',
      approvedByActorId: ACTOR_APPROVER,
      approvedAtUtc: T0,
      recordedAtUtc: T0,
      recordedByActorId: ACTOR_USER,
      actorKind: ActorKind.HumanUser,
    };
    const run1 = generateBeatScheduleOccurrences({
      rule: makeRule(),
      calendar: calWithHoliday,
      exceptions: [overrideEx],
      windowStart: asP10IsoDate('2026-01-01'),
      windowEnd: asP10IsoDate('2026-01-31'),
      maxOccurrences: 10,
    });
    const run2 = generateBeatScheduleOccurrences({
      rule: makeRule(),
      calendar: calWithHoliday,
      exceptions: [overrideEx],
      windowStart: asP10IsoDate('2026-01-01'),
      windowEnd: asP10IsoDate('2026-01-31'),
      maxOccurrences: 10,
    });
    assert.equal(run1.ok, true);
    assert.deepEqual(run1, run2);
    if (run1.ok) {
      const jan14 = run1.value.occurrences.find((o) => o.scheduledDate === '2026-01-14');
      assert.equal(jan14?.status, 'SCHEDULED');
      assert.equal(jan14?.originKind, 'calendar_override');
      assert.deepEqual(jan14?.appliedExceptionIds, [overrideEx.exceptionId]);
    }

    // Conflicting exceptions (SKIP_DATE + APPROVED_CALENDAR_OVERRIDE on same date)
    const conflictEx = validateScheduleExceptions(
      [
        overrideEx,
        {
          ...overrideEx,
          exceptionId: asP10ScheduleExceptionId('sexc_0002'),
          exceptionType: 'SKIP_DATE',
          approvalRef: null,
          approvedByActorId: null,
          approvedAtUtc: null,
        },
      ],
      TENANT_A,
    );
    assert.equal(conflictEx.ok, false);
    assert.ok(conflictEx.errors.some((e) => e.code === P10RecurrenceErrorCode.ConflictingException));

    // Missing approval on override & AI actor rejected
    const badOverride = validateScheduleExceptions(
      [{ ...overrideEx, approvalRef: null, actorKind: ActorKind.AiAgent, recordedByActorId: ACTOR_AI }],
      TENANT_A,
    );
    assert.equal(badOverride.ok, false);
    assert.ok(
      badOverride.errors.some((e) => e.code === P10RecurrenceErrorCode.MissingOverrideApproval),
    );
    assert.ok(badOverride.errors.some((e) => e.code === P10RecurrenceErrorCode.AiActorForbidden));

    // Duplicate occurrence detection on ADDITIONAL_SERVICING_DATE colliding with rule date
    const dupAdd = generateBeatScheduleOccurrences({
      rule: makeRule(),
      calendar: calWithHoliday,
      exceptions: [
        {
          ...overrideEx,
          exceptionId: asP10ScheduleExceptionId('sexc_0003'),
          exceptionType: 'ADDITIONAL_SERVICING_DATE',
          exceptionDate: asP10IsoDate('2026-01-07'),
          approvalRef: null,
          approvedByActorId: null,
          approvedAtUtc: null,
        },
      ],
      windowStart: asP10IsoDate('2026-01-01'),
      windowEnd: asP10IsoDate('2026-01-31'),
      maxOccurrences: 10,
    });
    assert.equal(dupAdd.ok, false);
    assert.ok(dupAdd.errors.some((e) => e.code === P10RecurrenceErrorCode.DuplicateOccurrence));

    // Standalone occurrence duplicate check
    if (run1.ok) {
      const sample = run1.value.occurrences[0];
      const dupCheck = validateGeneratedScheduleOccurrences(
        [sample, { ...sample, occurrenceId: asP10ScheduleOccurrenceId('socc_manual_dup_02') }],
        TENANT_A,
      );
      assert.equal(dupCheck.ok, false);
      assert.ok(dupCheck.errors.some((e) => e.code === P10RecurrenceErrorCode.DuplicateOccurrence));
    }

    // Window bound exceeded
    const tooWide = generateBeatScheduleOccurrences({
      rule: makeRule(),
      calendar: calWithHoliday,
      windowStart: asP10IsoDate('2026-01-01'),
      windowEnd: asP10IsoDate('2029-01-01'),
      maxOccurrences: 50,
    });
    assert.equal(tooWide.ok, false);
    assert.ok(tooWide.errors.some((e) => e.code === P10RecurrenceErrorCode.GenerationBoundsExceeded));
  });

  it('validates P10.08 servicing frequency, rule versioning, retroactive/stale guards, hostile inputs, purity, and barrel isolation', () => {
    const membership = makeMembership();
    const freq: P10CustomerServicingFrequencyRecord = {
      contractVersion: P10_RECURRENCE_CONTRACT_VERSION,
      servicingFrequencyId: asP10ServicingFrequencyId('sfreq_0001'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      membershipId: membership.membershipId,
      beatId: membership.beatRef.beatId,
      beatVersionId: membership.beatRef.beatVersionId,
      customerRef: membership.customerRef,
      relationshipType: membership.relationshipType,
      frequency: 'WEEKLY',
      interval: 2,
      visitsPerPeriod: 1,
      effectiveWindow: {
        startDate: asP10IsoDate('2026-01-01'),
        startBoundaryMode: 'INCLUSIVE',
        endDate: null,
        endBoundaryMode: 'OPEN_ENDED',
      },
      doesNotMutateMembershipOrCustomerIdentity: true,
    };
    assert.equal(validateCustomerServicingFrequency(freq, TENANT_A, { membership }).ok, true);

    const badFreq = validateCustomerServicingFrequency(
      {
        ...freq,
        relationshipType: 'SECONDARY_SALES',
        doesNotMutateMembershipOrCustomerIdentity: false as unknown as true,
      },
      TENANT_A,
      { membership },
    );
    assert.equal(badFreq.ok, false);
    assert.ok(badFreq.errors.some((e) => e.code === P10RecurrenceErrorCode.MembershipMismatch));
    assert.ok(
      badFreq.errors.some((e) => e.code === P10RecurrenceErrorCode.AuthorityBoundaryViolation),
    );

    // Versioning: valid forward amendment vs retroactive / stale / historical rewrite
    const prior = makeRule();
    const validNext = makeRule({
      ruleVersionId: RULE_1_V2,
      supersedesRuleVersionId: RULE_1_V1,
      effectiveWindow: {
        startDate: asP10IsoDate('2026-02-01'),
        startBoundaryMode: 'INCLUSIVE',
        endDate: asP10IsoDate('2026-12-31'),
        endBoundaryMode: 'INCLUSIVE',
      },
      amendmentMetadata: {
        amendmentReason: 'Q1 schedule cadence update',
        amendedAtUtc: T1,
        amendedByActorId: ACTOR_USER,
        actorKind: ActorKind.HumanUser,
        preservesPriorVersion: true,
      },
      biTemporal: {
        recordId: asP10RecordId('prec_rrul_002'),
        tenantId: TENANT_A,
        validTime: { validFromUtc: T1, validToUtc: null },
        transactionTime: { recordedAtUtc: T1, supersededAtUtc: null, isCurrentRevision: true },
        revisionNumber: 2,
        supersedesRecordId: prior.biTemporal.recordId,
      },
      concurrency: {
        schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
        aggregateVersion: 2,
        versionToken: asP10VersionToken('v2:c0000002'),
        updatedAtUtc: T1,
        updatedByActorId: ACTOR_USER,
        actorKind: ActorKind.HumanUser,
      },
    });
    assert.equal(
      validateRecurrenceRuleVersionUpdate(prior, validNext, { asOfDate: asP10IsoDate('2026-01-20') }).ok,
      true,
    );

    const retro = validateRecurrenceRuleVersionUpdate(
      prior,
      {
        ...validNext,
        effectiveWindow: {
          ...validNext.effectiveWindow,
          startDate: asP10IsoDate('2025-12-15'),
        },
        createdAtUtc: T1,
        concurrency: prior.concurrency,
        amendmentMetadata: null,
      },
      { asOfDate: asP10IsoDate('2026-01-20') },
    );
    assert.equal(retro.ok, false);
    assert.ok(
      retro.errors.some((e) => e.code === P10RecurrenceErrorCode.RetroactiveRewriteForbidden),
    );
    assert.ok(
      retro.errors.some((e) => e.code === P10RecurrenceErrorCode.CreationMetadataTampered),
    );
    assert.ok(retro.errors.some((e) => e.code === P10RecurrenceErrorCode.VersionConflict));
    assert.ok(
      retro.errors.some((e) => e.code === P10RecurrenceErrorCode.MissingAmendmentMetadata),
    );

    // Hostile inputs: own __proto__, non-executing getter trap, circular ref
    const protoHostile: Record<string, unknown> = { ...makeRule() };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.ok(
      validateBeatRecurrenceRuleRecord(protoHostile, TENANT_A).errors.some(
        (e) => e.code === P10RecurrenceErrorCode.HostileInput,
      ),
    );

    let getterRan = false;
    const getterHostile: Record<string, unknown> = { ...makeRule() };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterRan = true;
        return 'boom';
      },
      enumerable: true,
    });
    assert.equal(validateBeatRecurrenceRuleRecord(getterHostile, TENANT_A).ok, false);
    assert.equal(getterRan, false);

    const cyclic: Record<string, unknown> = { ...makeRule() };
    cyclic.self = cyclic;
    assert.ok(
      validateBeatRecurrenceRuleRecord(cyclic, TENANT_A).errors.some(
        (e) => e.code === P10RecurrenceErrorCode.HostileInput,
      ),
    );

    // Static purity & barrel isolation
    for (const file of [
      'src/shared/beatRecurrenceContracts.ts',
      'src/shared/beatRecurrenceValidators.ts',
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
    assert.doesNotMatch(indexSrc, /beatRecurrence/);
  });
});
