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
  asP10DailyPlanVersionId,
  asP10SourceFingerprint,
  type P10DailyBeatPlanRecord,
} from '../src/shared/dailyBeatPlanContracts.ts';
import { constructDailyBeatPlan } from '../src/shared/dailyBeatPlanValidators.ts';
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
import {
  P10_PUBLISHED_PLAN_CONTRACT_VERSION,
  P10_PUBLISHED_PLAN_NON_CLAIMS,
  P10_PUBLISHED_PLAN_STATUSES,
  P10_PUBLISHED_PLAN_TRANSITIONS,
  P10PublishedPlanErrorCode,
  asP10PlanAmendmentId,
  asP10PublicationHistoryEntryId,
  asP10PublishedPlanId,
  asP10PublishedPlanVersionId,
  type P10PlanAmendmentRecord,
  type P10PublishDailyPlanInput,
  type P10PublishedPlanRecord,
} from '../src/shared/publishedBeatPlanContracts.ts';
import {
  applyControlledAmendment,
  detectConflictingAmendments,
  publishDailyBeatPlan,
  transitionPublishedPlanLifecycle,
  validateAmendmentRecord,
  validatePublishedPlanRecord,
  validatePublishedPlanSet,
  validatePublishedPlanVersionChain,
} from '../src/shared/publishedBeatPlanValidators.ts';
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
const ACTOR_EMP_1 = 'actor_rep_01' as ActorId;
const ACTOR_EMP_2 = 'actor_rep_02' as ActorId;
const ACTOR_PLANNER = 'actor_planner_01' as ActorId;
const ACTOR_AI = 'actor_ai_01' as ActorId;

const TER_1 = asP10TerritoryId('ter_north_01');
const TER_2 = asP10TerritoryId('ter_south_01');
const BEAT_1 = asP10BeatId('beat_mon_01');
const BEAT_1_V1 = asP10BeatVersionId('bver_mon_01_v1');
const RULE_1 = asP10RecurrenceRuleId('rrul_mon_01');
const RULE_1_V1 = asP10RecurrenceRuleVersionId('rrv_mon_01_v1');
const CAL_1 = asP10DistributorCalendarId('dcal_main_01');
const OCC_1 = asP10ScheduleOccurrenceId('socc_20260119_01');

const T0 = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T_PLAN = asP10IsoUtcTimestamp('2026-01-18T18:00:00.000Z');
const T_PUB = asP10IsoUtcTimestamp('2026-01-18T19:00:00.000Z');
const T_AMD_REQ = asP10IsoUtcTimestamp('2026-01-18T20:00:00.000Z');
const T_AMD_APP = asP10IsoUtcTimestamp('2026-01-18T20:05:00.000Z');
const T_TR1 = asP10IsoUtcTimestamp('2026-01-19T08:00:00.000Z');
const T_TR2 = asP10IsoUtcTimestamp('2026-01-19T17:00:00.000Z');

const D_START = asP10IsoDate('2026-01-01');
const D_PLAN = asP10IsoDate('2026-01-19');
const D_END = asP10IsoDate('2026-03-31');

const TZ_UTC: P10ScheduleTimezoneContext = {
  timeZoneId: 'UTC',
  utcOffsetMinutes: 0,
  calendarBasis: 'local_calendar_date',
  dstHandling: 'fixed_offset_explicit',
};

function makeEmployeeRef(
  actorId: ActorId = ACTOR_EMP_1,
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
  outletId: string | null = `out_${customerId}`,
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

function makeOccurrence(): P10ScheduleOccurrence {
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
  };
}

function makeMembership(
  membershipId: string,
  customerId: string,
  sequencePosition: number | null,
  overrides: Partial<P10BeatCustomerMembershipRecord> = {},
): P10BeatCustomerMembershipRecord {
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
    customerRef: makeCustomerRef(customerId, TENANT_A, `out_${customerId}`),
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
  actorId: ActorId = ACTOR_EMP_1,
  overrides: Partial<P10WorkforceEligibilityRecord> = {},
): P10WorkforceEligibilityRecord {
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    eligibilityId: asP10WorkforceEligibilityId(actorId === ACTOR_EMP_1 ? 'welg_0001' : 'welg_0002'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(actorId),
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
      sourceEntityId: `p11_elg_${actorId}`,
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
  actorId: ActorId = ACTOR_EMP_1,
  overrides: Partial<P10WorkforceAssignmentRecord> = {},
): P10WorkforceAssignmentRecord {
  const isFirst = actorId === ACTOR_EMP_1;
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    assignmentId: asP10WorkforceAssignmentId(isFirst ? 'wasg_0001' : 'wasg_0002'),
    assignmentVersionId: asP10WorkforceAssignmentVersionId(isFirst ? 'wasv_0001' : 'wasv_0002'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(actorId),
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
    eligibilityId: asP10WorkforceEligibilityId(isFirst ? 'welg_0001' : 'welg_0002'),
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
      recordId: asP10RecordId(isFirst ? 'prec_wasg_001' : 'prec_wasg_002'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken(isFirst ? 'v1:c0000001' : 'v1:c0000002'),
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
  actorId: ActorId = ACTOR_EMP_1,
  overrides: Partial<P10WorkforceAvailabilityRecord> = {},
): P10WorkforceAvailabilityRecord {
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    availabilityId: asP10WorkforceAvailabilityId(actorId === ACTOR_EMP_1 ? 'wavl_0001' : 'wavl_0002'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(actorId),
    date: D_PLAN,
    startMinuteOfDay: 540,
    endMinuteOfDay: 780, // 240 min
    timezone: TZ_UTC,
    availabilityKind: 'WORKING',
    sourceRef: 'shift-roster-01',
    note: null,
    ...overrides,
  };
}

function makeCapacityProfile(
  actorId: ActorId = ACTOR_EMP_1,
  overrides: Partial<P10WorkforceCapacityProfile> = {},
): P10WorkforceCapacityProfile {
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    capacityProfileId: asP10WorkforceCapacityProfileId(actorId === ACTOR_EMP_1 ? 'wcap_0001' : 'wcap_0002'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(actorId),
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
    versionToken: asP10VersionToken(actorId === ACTOR_EMP_1 ? 'v1:f0000001' : 'v1:f0000002'),
    sourceRef: 'cap-cfg-01',
    ...overrides,
  };
}

function makeDailyPlan(status: 'DRAFT' | 'VALIDATED' = 'VALIDATED'): P10DailyBeatPlanRecord {
  const m1 = makeMembership('bmbr_0001', 'cust_1001', 1);
  const m2 = makeMembership('bmbr_0002', 'cust_1002', 2);
  const res = constructDailyBeatPlan({
    planId: asP10BeatPlanId('bpln_20260119_01'),
    planVersionId: asP10DailyPlanVersionId('dplv_20260119_v1'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    planningDate: D_PLAN,
    timezone: TZ_UTC,
    beat: makeBeat(),
    occurrence: makeOccurrence(),
    memberships: [m1, m2],
    stopDurationEstimates: [
      { membershipId: m1.membershipId, plannedServiceMinutes: 30, sourceRef: 'std-svc-01' },
      { membershipId: m2.membershipId, plannedServiceMinutes: 45, sourceRef: 'std-svc-01' },
    ],
    workforceAssignment: makeWorkforceAssignment(ACTOR_EMP_1),
    eligibility: makeEligibility(ACTOR_EMP_1),
    availability: [makeAvailability(ACTOR_EMP_1)],
    capacityProfile: makeCapacityProfile(ACTOR_EMP_1),
    targetStatus: status,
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
  });
  assert.equal(res.ok, true);
  return res.value;
}

function makePublishInput(
  overrides: Partial<P10PublishDailyPlanInput> = {},
): P10PublishDailyPlanInput {
  const plan = overrides.plan ?? makeDailyPlan('VALIDATED');
  return {
    publicationId: asP10PublishedPlanId('ppln_20260119_01'),
    publicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v1'),
    historyEntryId: asP10PublicationHistoryEntryId('pph_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    plan,
    currentSourceFingerprint: plan.sourceFingerprint,
    publishedAtUtc: T_PUB,
    publishedByActorId: ACTOR_PLANNER,
    actorKind: ActorKind.HumanUser,
    provenanceSourceRef: 'pub-dispatch-001',
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a1000001'),
      updatedAtUtc: T_PUB,
      updatedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    ...overrides,
  };
}

function makePublished(): P10PublishedPlanRecord {
  const res = publishDailyBeatPlan(makePublishInput());
  assert.equal(res.ok, true);
  return res.value;
}

describe('P10.12 — Published Plans & Controlled Amendments', () => {
  it('enforces non-claims, deterministic publication, duplicate/stale/unvalidated/cross-tenant guards, and lifecycle transitions', () => {
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.contractVersion, P10_PUBLISHED_PLAN_CONTRACT_VERSION);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.ownsEmployeeIdentity, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.impliesActualVisitExecuted, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.impliesCompletedService, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.includesFieldVisitLifecycleOrGps, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.includesOfflineSync, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.includesRouteOptimization, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.silentlyRewritesPublishedHistory, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.introducesNewGovernanceSubsystem, false);
    assert.equal(P10_PUBLISHED_PLAN_NON_CLAIMS.startsP1013OrLater, false);

    assert.deepEqual(P10_PUBLISHED_PLAN_STATUSES, [
      'PUBLISHED',
      'IN_PROGRESS',
      'COMPLETED',
      'PARTIALLY_COMPLETED',
      'CANCELLED',
      'EXPIRED',
    ]);
    assert.deepEqual(P10_PUBLISHED_PLAN_TRANSITIONS.COMPLETED, []);
    assert.deepEqual(P10_PUBLISHED_PLAN_TRANSITIONS.CANCELLED, []);

    // Deterministic publication
    const pubInput = makePublishInput();
    const p1 = publishDailyBeatPlan(pubInput);
    const p2 = publishDailyBeatPlan(pubInput);
    assert.equal(p1.ok, true);
    assert.equal(p2.ok, true);
    assert.deepEqual(p1.value, p2.value);
    assert.equal(p1.value.status, 'PUBLISHED');
    assert.equal(p1.value.history.length, 1);
    assert.equal(p1.value.impliesActualVisitExecuted, false);
    assert.equal(p1.value.impliesCompletedService, false);
    assert.equal(validatePublishedPlanRecord(p1.value, TENANT_A).ok, true);

    // Reject unvalidated (DRAFT) plan
    const draftRes = publishDailyBeatPlan(makePublishInput({ plan: makeDailyPlan('DRAFT') }));
    assert.equal(draftRes.ok, false);
    assert.ok(draftRes.errors.some((e) => e.code === P10PublishedPlanErrorCode.PlanNotValidated));

    // Reject cross-tenant publication
    const crossTenant = publishDailyBeatPlan(makePublishInput({ tenantId: TENANT_B }));
    assert.equal(crossTenant.ok, false);
    assert.ok(
      crossTenant.errors.some((e) => e.code === P10PublishedPlanErrorCode.CrossTenantReference),
    );

    // Reject stale source fingerprint
    const staleFp = publishDailyBeatPlan(
      makePublishInput({ currentSourceFingerprint: asP10SourceFingerprint('sfp_0000000000000000') }),
    );
    assert.equal(staleFp.ok, false);
    assert.ok(staleFp.errors.some((e) => e.code === P10PublishedPlanErrorCode.StaleSourceVersion));

    // Reject AI actor
    const aiPub = publishDailyBeatPlan(
      makePublishInput({ actorKind: ActorKind.AiAgent, publishedByActorId: ACTOR_AI }),
    );
    assert.equal(aiPub.ok, false);
    assert.ok(aiPub.errors.some((e) => e.code === P10PublishedPlanErrorCode.AiActorForbidden));

    // Duplicate publication rejected
    const dupSet = validatePublishedPlanSet([p1.value, p1.value], TENANT_A);
    assert.equal(dupSet.ok, false);
    assert.ok(dupSet.errors.some((e) => e.code === P10PublishedPlanErrorCode.DuplicatePublication));

    // Legal transitions: PUBLISHED -> IN_PROGRESS -> COMPLETED
    const inProgRes = transitionPublishedPlanLifecycle({
      publication: p1.value,
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v2'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0002'),
      targetStatus: 'IN_PROGRESS',
      expectedAggregateVersion: 1,
      expectedVersionToken: p1.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a1000002'),
      transitionedAtUtc: T_TR1,
      transitionedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      reasonCode: 'DISPATCH_STARTED',
      reason: null,
      sourceRef: 'dispatch-log-01',
    });
    assert.equal(inProgRes.ok, true);
    assert.equal(inProgRes.value.status, 'IN_PROGRESS');
    assert.equal(inProgRes.value.history.length, 2);

    const completedRes = transitionPublishedPlanLifecycle({
      publication: inProgRes.value,
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v3'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0003'),
      targetStatus: 'COMPLETED',
      expectedAggregateVersion: 2,
      expectedVersionToken: inProgRes.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:a1000003'),
      transitionedAtUtc: T_TR2,
      transitionedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      reasonCode: 'DAY_CLOSED',
      reason: null,
      sourceRef: 'dispatch-log-02',
    });
    assert.equal(completedRes.ok, true);
    assert.equal(completedRes.value.status, 'COMPLETED');
    assert.equal(
      validatePublishedPlanVersionChain([p1.value, inProgRes.value, completedRes.value], TENANT_A).ok,
      true,
    );

    // Illegal transitions & missing reason & terminal lock & stale concurrency
    const directComplete = transitionPublishedPlanLifecycle({
      publication: p1.value,
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v9'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0009'),
      targetStatus: 'COMPLETED',
      expectedAggregateVersion: 1,
      expectedVersionToken: p1.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a1000009'),
      transitionedAtUtc: T_TR1,
      transitionedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      reasonCode: null,
      reason: null,
      sourceRef: 'dispatch-log-09',
    });
    assert.equal(directComplete.ok, false);
    assert.ok(
      directComplete.errors.some((e) => e.code === P10PublishedPlanErrorCode.InvalidLifecycleTransition),
    );

    const cancelNoReason = transitionPublishedPlanLifecycle({
      publication: p1.value,
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v8'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0008'),
      targetStatus: 'CANCELLED',
      expectedAggregateVersion: 1,
      expectedVersionToken: p1.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a1000008'),
      transitionedAtUtc: T_TR1,
      transitionedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      reasonCode: 'WEATHER_CANCEL',
      reason: null,
      sourceRef: 'dispatch-log-08',
    });
    assert.equal(cancelNoReason.ok, false);
    assert.ok(
      cancelNoReason.errors.some((e) => e.code === P10PublishedPlanErrorCode.MissingLifecycleReason),
    );

    const reopenCompleted = transitionPublishedPlanLifecycle({
      publication: completedRes.value,
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v4'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0004'),
      targetStatus: 'IN_PROGRESS',
      expectedAggregateVersion: 3,
      expectedVersionToken: completedRes.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v4:a1000004'),
      transitionedAtUtc: T_TR2,
      transitionedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      reasonCode: 'REOPEN',
      reason: 'Trying to reopen',
      sourceRef: 'dispatch-log-04',
    });
    assert.equal(reopenCompleted.ok, false);
    assert.ok(
      reopenCompleted.errors.some((e) => e.code === P10PublishedPlanErrorCode.TerminalPublicationLocked),
    );
  });

  it('validates all four controlled amendments (STOP_ADD, STOP_REMOVE, STOP_RESEQUENCE, WORKFORCE_REASSIGN) and rejects invalid/retroactive/duplicate/terminal changes', () => {
    const pub = makePublished();

    // 1. STOP_ADD (valid)
    const addRes = applyControlledAmendment({
      publication: pub,
      amendmentId: asP10PlanAmendmentId('pamd_0001'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v2'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0002'),
      expectedAggregateVersion: 1,
      expectedVersionToken: pub.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:b1000002'),
      effectiveDate: D_PLAN,
      asOfDate: D_PLAN,
      reasonCode: 'CUSTOMER_ADD',
      reason: 'Added urgent outlet visit',
      sourceRef: 'amd-ticket-01',
      requestedAtUtc: T_AMD_REQ,
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_ADD',
        membership: makeMembership('bmbr_0003', 'cust_1003', 3),
        durationEstimate: {
          membershipId: asP10BeatMembershipId('bmbr_0003'),
          plannedServiceMinutes: 25,
          sourceRef: 'std-svc-01',
        },
        beat: makeBeat(),
        availability: [makeAvailability(ACTOR_EMP_1)],
        capacityProfile: makeCapacityProfile(ACTOR_EMP_1),
      },
    });
    assert.equal(addRes.ok, true);
    assert.equal(addRes.value.publication.totalPlannedStops, 3);
    assert.equal(addRes.value.publication.totalEstimatedMinutes, 100);
    assert.equal(
      addRes.value.publication.originalSourceFingerprint,
      pub.originalSourceFingerprint,
    );
    assert.notEqual(addRes.value.publication.currentFingerprint, pub.currentFingerprint);
    assert.equal(addRes.value.amendment.amendmentStatus, 'APPLIED');
    assert.equal(addRes.value.amendment.beforeState.totalPlannedStops, 2);
    assert.equal(addRes.value.amendment.afterState?.totalPlannedStops, 3);
    assert.equal(validateAmendmentRecord(addRes.value.amendment, TENANT_A).ok, true);

    // Duplicate amendment application rejected
    const dupAmd = applyControlledAmendment({
      publication: addRes.value.publication,
      amendmentId: asP10PlanAmendmentId('pamd_0001'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v3'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0003'),
      expectedAggregateVersion: 2,
      expectedVersionToken: addRes.value.publication.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:b1000003'),
      effectiveDate: D_PLAN,
      reasonCode: 'CUSTOMER_ADD',
      reason: 'Replaying amendment',
      sourceRef: 'amd-ticket-01',
      requestedAtUtc: T_AMD_REQ,
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_REMOVE',
        membershipId: asP10BeatMembershipId('bmbr_0001'),
      },
    });
    assert.equal(dupAmd.ok, false);
    assert.ok(dupAmd.errors.some((e) => e.code === P10PublishedPlanErrorCode.DuplicateAmendment));

    // 2. STOP_RESEQUENCE (valid)
    const reseqRes = applyControlledAmendment({
      publication: addRes.value.publication,
      amendmentId: asP10PlanAmendmentId('pamd_0002'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v3'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0003'),
      expectedAggregateVersion: 2,
      expectedVersionToken: addRes.value.publication.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:b1000003'),
      effectiveDate: D_PLAN,
      reasonCode: 'RESEQUENCE',
      reason: 'Prioritize stop 3 to position 10',
      sourceRef: 'amd-ticket-02',
      requestedAtUtc: T_AMD_REQ,
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_RESEQUENCE',
        membershipId: asP10BeatMembershipId('bmbr_0003'),
        newSequenceMode: 'SEQUENCED',
        newSequencePosition: 10,
      },
    });
    assert.equal(reseqRes.ok, true);
    assert.deepEqual(
      reseqRes.value.publication.stops.map((s) => s.sequencePosition),
      [1, 2, 10],
    );

    // 3. STOP_REMOVE (valid)
    const remRes = applyControlledAmendment({
      publication: reseqRes.value.publication,
      amendmentId: asP10PlanAmendmentId('pamd_0003'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v4'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0004'),
      expectedAggregateVersion: 3,
      expectedVersionToken: reseqRes.value.publication.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v4:b1000004'),
      effectiveDate: D_PLAN,
      reasonCode: 'STOP_REMOVED',
      reason: 'Outlet closed today',
      sourceRef: 'amd-ticket-03',
      requestedAtUtc: T_AMD_REQ,
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_REMOVE',
        membershipId: asP10BeatMembershipId('bmbr_0002'),
      },
    });
    assert.equal(remRes.ok, true);
    assert.equal(remRes.value.publication.totalPlannedStops, 2);

    // 4. WORKFORCE_REASSIGN (valid)
    const reassignRes = applyControlledAmendment({
      publication: remRes.value.publication,
      amendmentId: asP10PlanAmendmentId('pamd_0004'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v5'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0005'),
      expectedAggregateVersion: 4,
      expectedVersionToken: remRes.value.publication.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v5:b1000005'),
      effectiveDate: D_PLAN,
      reasonCode: 'REP_REASSIGNED',
      reason: 'Cover rep absence',
      sourceRef: 'amd-ticket-04',
      requestedAtUtc: T_AMD_REQ,
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'WORKFORCE_REASSIGN',
        newWorkforceAssignment: makeWorkforceAssignment(ACTOR_EMP_2),
        beat: makeBeat(),
        eligibility: makeEligibility(ACTOR_EMP_2),
        availability: [makeAvailability(ACTOR_EMP_2)],
        capacityProfile: makeCapacityProfile(ACTOR_EMP_2),
      },
    });
    assert.equal(reassignRes.ok, true);
    assert.equal(reassignRes.value.publication.employeeRef.actorId, ACTOR_EMP_2);
    assert.equal(
      reassignRes.value.publication.originalSourceFingerprint,
      pub.originalSourceFingerprint,
    );
    assert.equal(
      validatePublishedPlanVersionChain(
        [
          pub,
          addRes.value.publication,
          reseqRes.value.publication,
          remRes.value.publication,
          reassignRes.value.publication,
        ],
        TENANT_A,
      ).ok,
      true,
    );

    // Invalid stop add (over capacity & duplicate sequence)
    const overCapAdd = applyControlledAmendment({
      publication: pub,
      amendmentId: asP10PlanAmendmentId('pamd_0010'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v10'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0010'),
      expectedAggregateVersion: 1,
      expectedVersionToken: pub.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:b1000010'),
      effectiveDate: D_PLAN,
      reasonCode: 'OVER_CAP',
      reason: 'Too many stops',
      sourceRef: 'amd-ticket-10',
      requestedAtUtc: T_AMD_REQ,
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_ADD',
        membership: makeMembership('bmbr_0009', 'cust_1009', 1), // duplicate sequence 1
        beat: makeBeat(),
        availability: [makeAvailability(ACTOR_EMP_1)],
        capacityProfile: makeCapacityProfile(ACTOR_EMP_1, { maxDailyStops: 2 }),
      },
    });
    assert.equal(overCapAdd.ok, false);
    assert.ok(
      overCapAdd.errors.some((e) => e.code === P10PublishedPlanErrorCode.InvalidSequencePosition),
    );
    assert.ok(
      overCapAdd.errors.some((e) => e.code === P10PublishedPlanErrorCode.CapacityOverallocated),
    );

    // Incompatible workforce reassignment (wrong territory & unavailable)
    const badReassign = applyControlledAmendment({
      publication: pub,
      amendmentId: asP10PlanAmendmentId('pamd_0011'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v11'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0011'),
      expectedAggregateVersion: 1,
      expectedVersionToken: pub.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:b1000011'),
      effectiveDate: D_PLAN,
      reasonCode: 'BAD_REASSIGN',
      reason: 'Wrong territory',
      sourceRef: 'amd-ticket-11',
      requestedAtUtc: T_AMD_REQ,
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'WORKFORCE_REASSIGN',
        newWorkforceAssignment: makeWorkforceAssignment(ACTOR_EMP_2, {
          territoryRef: { territoryId: TER_2, tenantId: TENANT_A, tenantSource: 'auth_token' },
        }),
        beat: makeBeat(),
        eligibility: makeEligibility(ACTOR_EMP_2),
        availability: [makeAvailability(ACTOR_EMP_2, { availabilityKind: 'LEAVE' })],
        capacityProfile: makeCapacityProfile(ACTOR_EMP_2),
      },
    });
    assert.equal(badReassign.ok, false);
    assert.ok(
      badReassign.errors.some((e) => e.code === P10PublishedPlanErrorCode.WorkforceIncompatible),
    );
    assert.ok(
      badReassign.errors.some((e) => e.code === P10PublishedPlanErrorCode.EmployeeUnavailable),
    );

    // Retroactive amendment & stale concurrency rejected
    const retroactive = applyControlledAmendment({
      publication: pub,
      amendmentId: asP10PlanAmendmentId('pamd_0012'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v12'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0012'),
      expectedAggregateVersion: 99,
      expectedVersionToken: asP10VersionToken('v99:deadbeef'),
      newVersionToken: asP10VersionToken('v2:b1000012'),
      effectiveDate: D_PLAN,
      asOfDate: asP10IsoDate('2026-01-25'),
      reasonCode: 'RETRO_EDIT',
      reason: 'Past date edit',
      sourceRef: 'amd-ticket-12',
      requestedAtUtc: asP10IsoUtcTimestamp('2026-01-18T10:00:00.000Z'), // before publishedAtUtc
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_REMOVE',
        membershipId: asP10BeatMembershipId('bmbr_0001'),
      },
    });
    assert.equal(retroactive.ok, false);
    assert.ok(
      retroactive.errors.some((e) => e.code === P10PublishedPlanErrorCode.StaleConcurrency),
    );
    assert.ok(
      retroactive.errors.some((e) => e.code === P10PublishedPlanErrorCode.RetroactiveAmendmentForbidden),
    );

    // Terminal publication rejects amendments
    const cancelledPub = transitionPublishedPlanLifecycle({
      publication: pub,
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_c1'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0099'),
      targetStatus: 'CANCELLED',
      expectedAggregateVersion: 1,
      expectedVersionToken: pub.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:c1000099'),
      transitionedAtUtc: T_TR1,
      transitionedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      reasonCode: 'OP_CANCEL',
      reason: 'Cancelled due to weather',
      sourceRef: 'dispatch-cancel-01',
    });
    assert.equal(cancelledPub.ok, true);
    const amendCancelled = applyControlledAmendment({
      publication: cancelledPub.value,
      amendmentId: asP10PlanAmendmentId('pamd_0013'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_c2'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0100'),
      expectedAggregateVersion: 2,
      expectedVersionToken: cancelledPub.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:c1000100'),
      effectiveDate: D_PLAN,
      reasonCode: 'POST_CANCEL',
      reason: 'Attempt on cancelled plan',
      sourceRef: 'amd-ticket-13',
      requestedAtUtc: T_TR1,
      appliedAtUtc: T_TR1,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_REMOVE',
        membershipId: asP10BeatMembershipId('bmbr_0001'),
      },
    });
    assert.equal(amendCancelled.ok, false);
    assert.ok(
      amendCancelled.errors.some((e) => e.code === P10PublishedPlanErrorCode.TerminalPublicationLocked),
    );
  });

  it('detects conflicting amendments, historical mutations, hostile inputs, purity violations, and barrel isolation', () => {
    const pub = makePublished();
    const amdBase = applyControlledAmendment({
      publication: pub,
      amendmentId: asP10PlanAmendmentId('pamd_0101'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v2'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0101'),
      expectedAggregateVersion: 1,
      expectedVersionToken: pub.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:d1000002'),
      effectiveDate: D_PLAN,
      reasonCode: 'RESEQUENCE',
      reason: 'Move stop 1 to pos 5',
      sourceRef: 'amd-101',
      requestedAtUtc: T_AMD_REQ,
      appliedAtUtc: T_AMD_APP,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_RESEQUENCE',
        membershipId: asP10BeatMembershipId('bmbr_0001'),
        newSequenceMode: 'SEQUENCED',
        newSequencePosition: 5,
      },
    });
    assert.equal(amdBase.ok, true);

    const conflictingMembership: P10PlanAmendmentRecord = {
      ...amdBase.value.amendment,
      amendmentId: asP10PlanAmendmentId('pamd_0102'),
      amendmentStatus: 'PROPOSED',
      resultingPublicationVersionId: null,
      afterState: null,
      payload: {
        kind: 'STOP_REMOVE',
        membershipId: asP10BeatMembershipId('bmbr_0001'),
      },
    };
    const duplicateSeq: P10PlanAmendmentRecord = {
      ...amdBase.value.amendment,
      amendmentId: asP10PlanAmendmentId('pamd_0103'),
      amendmentStatus: 'VALIDATED',
      resultingPublicationVersionId: null,
      afterState: null,
      payload: {
        kind: 'STOP_RESEQUENCE',
        membershipId: asP10BeatMembershipId('bmbr_0002'),
        newSequenceMode: 'SEQUENCED',
        newSequencePosition: 5,
      },
    };
    const conflicts = detectConflictingAmendments([
      amdBase.value.amendment,
      conflictingMembership,
      duplicateSeq,
    ]);
    assert.ok(conflicts.some((c) => c.conflictKind === 'OVERLAPPING_MEMBERSHIP_CHANGE'));
    assert.ok(conflicts.some((c) => c.conflictKind === 'DUPLICATE_TARGET_SEQUENCE'));

    // Concurrent WORKFORCE_REASSIGN conflict
    const wfA: P10PlanAmendmentRecord = {
      ...amdBase.value.amendment,
      amendmentId: asP10PlanAmendmentId('pamd_0201'),
      amendmentType: 'WORKFORCE_REASSIGN',
      amendmentStatus: 'PROPOSED',
      resultingPublicationVersionId: null,
      afterState: null,
      payload: {
        kind: 'WORKFORCE_REASSIGN',
        newWorkforceAssignment: makeWorkforceAssignment(ACTOR_EMP_2),
        beat: makeBeat(),
        availability: [makeAvailability(ACTOR_EMP_2)],
        capacityProfile: makeCapacityProfile(ACTOR_EMP_2),
      },
    };
    const wfB: P10PlanAmendmentRecord = {
      ...wfA,
      amendmentId: asP10PlanAmendmentId('pamd_0202'),
    };
    assert.ok(
      detectConflictingAmendments([wfA, wfB]).some(
        (c) => c.conflictKind === 'CONCURRENT_WORKFORCE_REASSIGN',
      ),
    );

    // Rejected amendment without reason rejected
    const badRejected = validateAmendmentRecord(
      { ...wfA, amendmentStatus: 'REJECTED', rejectionReason: null },
      TENANT_A,
    );
    assert.equal(badRejected.ok, false);
    assert.ok(badRejected.errors.some((e) => e.code === P10PublishedPlanErrorCode.MissingProvenance));

    // Historical mutation in version chain rejected (tampered originalSourceFingerprint + dropped amendment ID)
    const tamperedV2: P10PublishedPlanRecord = {
      ...amdBase.value.publication,
      originalSourceFingerprint: asP10SourceFingerprint('sfp_0000000000000000'),
      appliedAmendmentIds: [],
    };
    const badChain = validatePublishedPlanVersionChain([pub, tamperedV2], TENANT_A);
    assert.equal(badChain.ok, false);
    assert.ok(
      badChain.errors.some((e) => e.code === P10PublishedPlanErrorCode.HistoricalMutationForbidden),
    );

    const emptyHistChain = validatePublishedPlanVersionChain(
      [pub, { ...amdBase.value.publication, history: [] }],
      TENANT_A,
    );
    assert.equal(emptyHistChain.ok, false);
    assert.ok(
      emptyHistChain.errors.some((e) => e.code === P10PublishedPlanErrorCode.MissingProvenance),
    );

    // Hostile inputs: own __proto__, non-executing getter trap, circular reference
    const protoHostile: Record<string, unknown> = { ...pub };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(
      validatePublishedPlanRecord(protoHostile, TENANT_A).errors.some(
        (e) => e.code === P10PublishedPlanErrorCode.HostileInput,
      ),
      true,
    );

    let getterExecuted = false;
    const getterHostile: Record<string, unknown> = { ...pub };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterExecuted = true;
        return 'boom';
      },
      enumerable: true,
    });
    const getterRes = validatePublishedPlanRecord(getterHostile, TENANT_A);
    assert.equal(getterRes.ok, false);
    assert.equal(getterExecuted, false);

    const circHostile: Record<string, unknown> = { ...pub };
    circHostile.self = circHostile;
    assert.equal(
      validatePublishedPlanRecord(circHostile, TENANT_A).errors.some(
        (e) => e.code === P10PublishedPlanErrorCode.HostileInput,
      ),
      true,
    );

    // Static purity scan
    const forbidden = [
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
      'src/shared/publishedBeatPlanContracts.ts',
      'src/shared/publishedBeatPlanValidators.ts',
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbidden) {
        assert.equal(code.includes(pat), false, `Purity violation in ${filePath}: '${pat}'`);
      }
    }

    // Barrel isolation
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('publishedBeatPlan'), false);
    assert.equal(barrel.includes('P10_PUBLISHED_PLAN'), false);
  });
});
