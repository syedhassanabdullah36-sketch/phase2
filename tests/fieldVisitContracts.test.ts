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
} from '../src/shared/dailyBeatPlanContracts.ts';
import { constructDailyBeatPlan } from '../src/shared/dailyBeatPlanValidators.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10BeatId,
  asP10BeatPlanId,
  asP10BeatStopId,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import {
  P10_FIELD_VISIT_CONTRACT_VERSION,
  P10_FIELD_VISIT_NON_CLAIMS,
  P10_FIELD_VISIT_STATUSES,
  P10_FIELD_VISIT_TRANSITIONS,
  P10FieldVisitErrorCode,
  asP10FieldVisitId,
  asP10FieldVisitVersionId,
  asP10VisitEventId,
  asP10VisitOutcomeId,
  type P10FieldVisitRecord,
  type P10VisitOutcomeRecord,
} from '../src/shared/fieldVisitContracts.ts';
import {
  applyFieldVisitTransition,
  createPlannedFieldVisit,
  reconcileVisitWithPublishedPlan,
  validateFieldVisitRecord,
  validateFieldVisitSet,
  validateFieldVisitVersionChain,
} from '../src/shared/fieldVisitValidators.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import {
  asP10PlanAmendmentId,
  asP10PublicationHistoryEntryId,
  asP10PublishedPlanId,
  asP10PublishedPlanVersionId,
  type P10PublishedPlanRecord,
} from '../src/shared/publishedBeatPlanContracts.ts';
import {
  applyControlledAmendment,
  publishDailyBeatPlan,
  transitionPublishedPlanLifecycle,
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
const BEAT_1 = asP10BeatId('beat_mon_01');
const BEAT_1_V1 = asP10BeatVersionId('bver_mon_01_v1');
const RULE_1 = asP10RecurrenceRuleId('rrul_mon_01');
const RULE_1_V1 = asP10RecurrenceRuleVersionId('rrv_mon_01_v1');
const CAL_1 = asP10DistributorCalendarId('dcal_main_01');
const OCC_1 = asP10ScheduleOccurrenceId('socc_20260119_01');

const T0 = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T_PLAN = asP10IsoUtcTimestamp('2026-01-18T18:00:00.000Z');
const T_PUB = asP10IsoUtcTimestamp('2026-01-18T19:00:00.000Z');
const T_AMD = asP10IsoUtcTimestamp('2026-01-18T20:00:00.000Z');
const T_V0 = asP10IsoUtcTimestamp('2026-01-19T08:00:00.000Z');
const T_ARR = asP10IsoUtcTimestamp('2026-01-19T09:00:00.000Z');
const T_STR = asP10IsoUtcTimestamp('2026-01-19T09:05:00.000Z');
const T_OUT = asP10IsoUtcTimestamp('2026-01-19T09:25:00.000Z');
const T_CMP = asP10IsoUtcTimestamp('2026-01-19T09:30:00.000Z');
const T_DELAY_REC = asP10IsoUtcTimestamp('2026-01-19T12:00:00.000Z');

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

function makeBeat(): P10BeatDefinitionRecord {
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
  sequencePosition: number,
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
    customerRef: makeCustomerRef(customerId),
    relationshipType: 'PRIMARY_SALES',
    p9SourceRef: null,
    status: 'ACTIVE',
    sequenceMode: 'SEQUENCED',
    sequencePosition,
    unsequencedReason: null,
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
  };
}

function makeEligibility(actorId: ActorId = ACTOR_EMP_1): P10WorkforceEligibilityRecord {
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
  };
}

function makeWorkforceAssignment(actorId: ActorId = ACTOR_EMP_1): P10WorkforceAssignmentRecord {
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
  };
}

function makeAvailability(actorId: ActorId = ACTOR_EMP_1): P10WorkforceAvailabilityRecord {
  return {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    availabilityId: asP10WorkforceAvailabilityId(actorId === ACTOR_EMP_1 ? 'wavl_0001' : 'wavl_0002'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(actorId),
    date: D_PLAN,
    startMinuteOfDay: 540,
    endMinuteOfDay: 780,
    timezone: TZ_UTC,
    availabilityKind: 'WORKING',
    sourceRef: 'shift-roster-01',
    note: null,
  };
}

function makeCapacityProfile(actorId: ActorId = ACTOR_EMP_1): P10WorkforceCapacityProfile {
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
  };
}

function makePublishedPlan(): P10PublishedPlanRecord {
  const m1 = makeMembership('bmbr_0001', 'cust_1001', 1);
  const m2 = makeMembership('bmbr_0002', 'cust_1002', 2);
  const planRes = constructDailyBeatPlan({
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
  });
  assert.equal(planRes.ok, true);
  const pubRes = publishDailyBeatPlan({
    publicationId: asP10PublishedPlanId('ppln_20260119_01'),
    publicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v1'),
    historyEntryId: asP10PublicationHistoryEntryId('pph_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    plan: planRes.value,
    currentSourceFingerprint: planRes.value.sourceFingerprint,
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
  });
  assert.equal(pubRes.ok, true);
  return pubRes.value;
}

function makeVisit(pub: P10PublishedPlanRecord, stopIdx = 0): P10FieldVisitRecord {
  const stop = pub.stops[stopIdx];
  const res = createPlannedFieldVisit({
    visitId: asP10FieldVisitId(stopIdx === 0 ? 'fvst_0001' : 'fvst_0002'),
    visitVersionId: asP10FieldVisitVersionId(stopIdx === 0 ? 'fvsv_0001_v1' : 'fvsv_0002_v1'),
    initialEventId: asP10VisitEventId(stopIdx === 0 ? 'fvev_0001' : 'fvev_1001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    publication: pub,
    stopId: stop.stopId,
    customerRef: stop.customerRef,
    employeeRef: pub.employeeRef,
    eventOccurredAtUtc: T_V0,
    recordedAtUtc: T_V0,
    provenanceSourceRef: 'visit-init-001',
    actorId: ACTOR_EMP_1,
    actorKind: ActorKind.HumanUser,
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken(stopIdx === 0 ? 'v1:a2000001' : 'v1:a2000002'),
      updatedAtUtc: T_V0,
      updatedByActorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
  });
  assert.equal(res.ok, true);
  return res.value;
}

function makeOutcome(
  overrides: Partial<P10VisitOutcomeRecord> = {},
): P10VisitOutcomeRecord {
  return {
    outcomeId: asP10VisitOutcomeId('fvot_0001'),
    category: 'SERVICED_NO_ORDER',
    impliesOrderPlaced: false,
    externalOrderRef: null,
    reasonCode: 'STOCK_FULL',
    notes: 'Outlet fully stocked; no order needed.',
    sourceRef: 'field-rep-log-01',
    recordedAtUtc: T_OUT,
    recordedByActorId: ACTOR_EMP_1,
    actorKind: ActorKind.HumanUser,
    createsP6Order: false,
    createsP9Transaction: false,
    ...overrides,
  };
}

describe('P10.13 — Field Visit Lifecycle', () => {
  it('enforces non-claims, full legal lifecycle (SERVICED_NO_ORDER & SERVICED_ORDER_PLACED), delayed recording, and version-chain integrity', () => {
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.contractVersion, P10_FIELD_VISIT_CONTRACT_VERSION);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.ownsEmployeeIdentity, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.createsP6Orders, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.createsP9Transactions, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.treatsPlannedStopAsActualVisit, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.assumesCompletedVisitMeansOrderPlaced, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.silentlyConvertsMissingEvidenceToSuccess, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.includesGpsOrLocationVerification, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.includesOfflineSync, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.includesRouteOptimization, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.introducesNewGovernanceSubsystem, false);
    assert.equal(P10_FIELD_VISIT_NON_CLAIMS.startsP1014OrLater, false);

    assert.equal(P10_FIELD_VISIT_STATUSES.length, 9);
    assert.deepEqual(P10_FIELD_VISIT_TRANSITIONS.COMPLETED, []);
    assert.deepEqual(P10_FIELD_VISIT_TRANSITIONS.MISSED, []);
    assert.deepEqual(P10_FIELD_VISIT_TRANSITIONS.CANCELLED, []);
    assert.deepEqual(P10_FIELD_VISIT_TRANSITIONS.ABANDONED, []);

    const pub = makePublishedPlan();
    const v0 = makeVisit(pub, 0);
    assert.equal(v0.status, 'PLANNED');
    assert.equal(v0.createsP6Order, false);
    assert.equal(v0.createsP9Transaction, false);
    assert.equal(v0.includesGpsEvidence, false);
    assert.equal(v0.includesOfflineSync, false);
    assert.equal(validateFieldVisitRecord(v0, TENANT_A).ok, true);

    // PLANNED -> ARRIVAL_RECORDED
    const v1 = applyFieldVisitTransition({
      visit: v0,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v2'),
      eventId: asP10VisitEventId('fvev_0002'),
      targetStatus: 'ARRIVAL_RECORDED',
      expectedAggregateVersion: 1,
      expectedVersionToken: v0.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a2000002'),
      eventOccurredAtUtc: T_ARR,
      recordedAtUtc: T_ARR,
      reasonCode: 'ARRIVED',
      reason: null,
      sourceRef: 'rep-checkin-01',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(v1.ok, true);

    // ARRIVAL_RECORDED -> IN_PROGRESS
    const v2 = applyFieldVisitTransition({
      visit: v1.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v3'),
      eventId: asP10VisitEventId('fvev_0003'),
      targetStatus: 'IN_PROGRESS',
      expectedAggregateVersion: 2,
      expectedVersionToken: v1.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:a2000003'),
      eventOccurredAtUtc: T_STR,
      recordedAtUtc: T_STR,
      reasonCode: 'STARTED',
      reason: null,
      sourceRef: 'rep-start-01',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(v2.ok, true);

    // IN_PROGRESS -> OUTCOME_RECORDED (SERVICED_NO_ORDER)
    const v3 = applyFieldVisitTransition({
      visit: v2.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v4'),
      eventId: asP10VisitEventId('fvev_0004'),
      targetStatus: 'OUTCOME_RECORDED',
      expectedAggregateVersion: 3,
      expectedVersionToken: v2.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v4:a2000004'),
      eventOccurredAtUtc: T_OUT,
      recordedAtUtc: T_OUT,
      reasonCode: 'OUTCOME',
      reason: null,
      sourceRef: 'rep-outcome-01',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
      outcome: makeOutcome({ category: 'SERVICED_NO_ORDER', impliesOrderPlaced: false }),
    });
    assert.equal(v3.ok, true);
    assert.equal(v3.value.outcome?.impliesOrderPlaced, false);

    // OUTCOME_RECORDED -> COMPLETED with delayed recording (valid with explicit delayReason)
    const v4 = applyFieldVisitTransition({
      visit: v3.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v5'),
      eventId: asP10VisitEventId('fvev_0005'),
      targetStatus: 'COMPLETED',
      expectedAggregateVersion: 4,
      expectedVersionToken: v3.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v5:a2000005'),
      eventOccurredAtUtc: T_CMP,
      recordedAtUtc: T_DELAY_REC,
      delayReason: 'Submitted after leaving low-coverage market area',
      reasonCode: 'COMPLETED',
      reason: null,
      sourceRef: 'rep-complete-01',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(v4.ok, true);
    assert.equal(v4.value.status, 'COMPLETED');
    assert.equal(v4.value.events[4].isDelayedRecording, true);
    assert.equal(v4.value.completedAtUtc, T_CMP);
    assert.equal(v4.value.lastRecordedAtUtc, T_DELAY_REC);
    assert.equal(
      validateFieldVisitVersionChain([v0, v1.value, v2.value, v3.value, v4.value], TENANT_A).ok,
      true,
    );

    // REQUIRES_REVIEW -> COMPLETED with SERVICED_ORDER_PLACED (still createsP6Order: false)
    const rev = applyFieldVisitTransition({
      visit: v0,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_r1'),
      eventId: asP10VisitEventId('fvev_0101'),
      targetStatus: 'REQUIRES_REVIEW',
      expectedAggregateVersion: 1,
      expectedVersionToken: v0.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:b2000002'),
      eventOccurredAtUtc: T_ARR,
      recordedAtUtc: T_ARR,
      reasonCode: 'SUPERVISOR_CHECK',
      reason: 'Customer requested manual confirmation',
      sourceRef: 'sup-review-01',
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(rev.ok, true);
    const revResolved = applyFieldVisitTransition({
      visit: rev.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_r2'),
      eventId: asP10VisitEventId('fvev_0102'),
      targetStatus: 'COMPLETED',
      expectedAggregateVersion: 2,
      expectedVersionToken: rev.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:b2000003'),
      eventOccurredAtUtc: T_CMP,
      recordedAtUtc: T_CMP,
      reasonCode: 'REVIEW_APPROVED',
      reason: 'Verified via supervisor log',
      sourceRef: 'sup-review-02',
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      outcome: makeOutcome({
        category: 'SERVICED_ORDER_PLACED',
        impliesOrderPlaced: true,
        externalOrderRef: 'p6_ord_9991',
      }),
    });
    assert.equal(revResolved.ok, true);
    assert.equal(revResolved.value.outcome?.createsP6Order, false);
  });

  it('rejects cross-tenant, unpublished, mismatched refs, duplicate visits/events, invalid transitions, missing outcomes/reasons, timestamp contradictions, and stale concurrency', () => {
    const pub = makePublishedPlan();
    const stop0 = pub.stops[0];

    // Cross-tenant & wrong employee & wrong customer & unknown stop & AI actor
    const crossTenant = createPlannedFieldVisit({
      visitId: asP10FieldVisitId('fvst_0010'),
      visitVersionId: asP10FieldVisitVersionId('fvsv_0010_v1'),
      initialEventId: asP10VisitEventId('fvev_0010'),
      tenantId: TENANT_B,
      tenantSource: 'auth_token',
      publication: pub,
      stopId: stop0.stopId,
      customerRef: stop0.customerRef,
      employeeRef: pub.employeeRef,
      eventOccurredAtUtc: T_V0,
      recordedAtUtc: T_V0,
      provenanceSourceRef: 'visit-bad',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
      concurrency: {
        schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
        aggregateVersion: 1,
        versionToken: asP10VersionToken('v1:c2000001'),
        updatedAtUtc: T_V0,
        updatedByActorId: ACTOR_EMP_1,
        actorKind: ActorKind.HumanUser,
      },
      trace: null,
    });
    assert.equal(crossTenant.ok, false);
    assert.ok(crossTenant.errors.some((e) => e.code === P10FieldVisitErrorCode.CrossTenantReference));

    const wrongEmpCustStop = createPlannedFieldVisit({
      visitId: asP10FieldVisitId('fvst_0011'),
      visitVersionId: asP10FieldVisitVersionId('fvsv_0011_v1'),
      initialEventId: asP10VisitEventId('fvev_0011'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      publication: pub,
      stopId: stop0.stopId,
      customerRef: makeCustomerRef('cust_wrong'),
      employeeRef: makeEmployeeRef(ACTOR_EMP_2),
      eventOccurredAtUtc: T_V0,
      recordedAtUtc: asP10IsoUtcTimestamp('2026-01-19T07:00:00.000Z'), // before event time!
      provenanceSourceRef: 'visit-bad',
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      concurrency: {
        schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
        aggregateVersion: 1,
        versionToken: asP10VersionToken('v1:c2000002'),
        updatedAtUtc: T_V0,
        updatedByActorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
      },
      trace: null,
    });
    assert.equal(wrongEmpCustStop.ok, false);
    assert.ok(wrongEmpCustStop.errors.some((e) => e.code === P10FieldVisitErrorCode.CustomerMismatch));
    assert.ok(wrongEmpCustStop.errors.some((e) => e.code === P10FieldVisitErrorCode.EmployeeMismatch));
    assert.ok(wrongEmpCustStop.errors.some((e) => e.code === P10FieldVisitErrorCode.TimestampContradiction));
    assert.ok(wrongEmpCustStop.errors.some((e) => e.code === P10FieldVisitErrorCode.AiActorForbidden));

    // Cancelled publication rejected
    const cancelledPub = transitionPublishedPlanLifecycle({
      publication: pub,
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_c1'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0099'),
      targetStatus: 'CANCELLED',
      expectedAggregateVersion: 1,
      expectedVersionToken: pub.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:c1000099'),
      transitionedAtUtc: T_V0,
      transitionedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      reasonCode: 'WEATHER',
      reason: 'Storm cancelled beat',
      sourceRef: 'cancel-01',
    });
    assert.equal(cancelledPub.ok, true);
    const onCancelled = createPlannedFieldVisit({
      visitId: asP10FieldVisitId('fvst_0012'),
      visitVersionId: asP10FieldVisitVersionId('fvsv_0012_v1'),
      initialEventId: asP10VisitEventId('fvev_0012'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      publication: cancelledPub.value,
      stopId: stop0.stopId,
      customerRef: stop0.customerRef,
      employeeRef: pub.employeeRef,
      eventOccurredAtUtc: T_V0,
      recordedAtUtc: T_V0,
      provenanceSourceRef: 'visit-cancelled-pub',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
      concurrency: {
        schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
        aggregateVersion: 1,
        versionToken: asP10VersionToken('v1:c2000003'),
        updatedAtUtc: T_V0,
        updatedByActorId: ACTOR_EMP_1,
        actorKind: ActorKind.HumanUser,
      },
      trace: null,
    });
    assert.equal(onCancelled.ok, false);
    assert.ok(onCancelled.errors.some((e) => e.code === P10FieldVisitErrorCode.UnpublishedPlan));

    // Delayed recording without delayReason rejected
    const missingDelay = createPlannedFieldVisit({
      visitId: asP10FieldVisitId('fvst_0013'),
      visitVersionId: asP10FieldVisitVersionId('fvsv_0013_v1'),
      initialEventId: asP10VisitEventId('fvev_0013'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      publication: pub,
      stopId: stop0.stopId,
      customerRef: stop0.customerRef,
      employeeRef: pub.employeeRef,
      eventOccurredAtUtc: T_V0,
      recordedAtUtc: T_DELAY_REC,
      provenanceSourceRef: 'visit-delay',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
      concurrency: {
        schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
        aggregateVersion: 1,
        versionToken: asP10VersionToken('v1:c2000004'),
        updatedAtUtc: T_DELAY_REC,
        updatedByActorId: ACTOR_EMP_1,
        actorKind: ActorKind.HumanUser,
      },
      trace: null,
    });
    assert.equal(missingDelay.ok, false);
    assert.ok(missingDelay.errors.some((e) => e.code === P10FieldVisitErrorCode.MissingDelayReason));

    // Duplicate visits rejected
    const v0 = makeVisit(pub, 0);
    const dupVisits = validateFieldVisitSet([v0, v0], TENANT_A);
    assert.equal(dupVisits.ok, false);
    assert.ok(dupVisits.errors.some((e) => e.code === P10FieldVisitErrorCode.DuplicateVisit));

    // Duplicate event replay, invalid transition, stale concurrency, missing reason
    const badTr = applyFieldVisitTransition({
      visit: v0,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_bad'),
      eventId: v0.events[0].eventId, // duplicate event!
      targetStatus: 'COMPLETED', // illegal jump + missing outcome!
      expectedAggregateVersion: 99, // stale!
      expectedVersionToken: asP10VersionToken('v99:deadbeef'),
      newVersionToken: asP10VersionToken('v2:d2000002'),
      eventOccurredAtUtc: asP10IsoUtcTimestamp('2026-01-19T07:30:00.000Z'), // backwards!
      recordedAtUtc: T_ARR,
      delayReason: 'Network issue',
      reasonCode: null,
      reason: null,
      sourceRef: 'bad-tr',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(badTr.ok, false);
    assert.ok(badTr.errors.some((e) => e.code === P10FieldVisitErrorCode.DuplicateEvent));
    assert.ok(badTr.errors.some((e) => e.code === P10FieldVisitErrorCode.InvalidLifecycleTransition));
    assert.ok(badTr.errors.some((e) => e.code === P10FieldVisitErrorCode.MissingOutcome));
    assert.ok(badTr.errors.some((e) => e.code === P10FieldVisitErrorCode.StaleConcurrency));
    assert.ok(badTr.errors.some((e) => e.code === P10FieldVisitErrorCode.TimestampContradiction));

    // Missing reason for MISSED & terminal lock after MISSED
    const missedNoReason = applyFieldVisitTransition({
      visit: v0,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_m1'),
      eventId: asP10VisitEventId('fvev_0201'),
      targetStatus: 'MISSED',
      expectedAggregateVersion: 1,
      expectedVersionToken: v0.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:e2000002'),
      eventOccurredAtUtc: T_ARR,
      recordedAtUtc: T_ARR,
      reasonCode: 'MISSED',
      reason: null,
      sourceRef: 'rep-missed-01',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(missedNoReason.ok, false);
    assert.ok(missedNoReason.errors.some((e) => e.code === P10FieldVisitErrorCode.MissingLifecycleReason));

    const missedOk = applyFieldVisitTransition({
      visit: v0,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_m2'),
      eventId: asP10VisitEventId('fvev_0202'),
      targetStatus: 'MISSED',
      expectedAggregateVersion: 1,
      expectedVersionToken: v0.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:e2000003'),
      eventOccurredAtUtc: T_ARR,
      recordedAtUtc: T_ARR,
      reasonCode: 'SHOP_CLOSED',
      reason: 'Shop shuttered all day',
      sourceRef: 'rep-missed-02',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(missedOk.ok, true);
    const reopenMissed = applyFieldVisitTransition({
      visit: missedOk.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_m3'),
      eventId: asP10VisitEventId('fvev_0203'),
      targetStatus: 'ARRIVAL_RECORDED',
      expectedAggregateVersion: 2,
      expectedVersionToken: missedOk.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:e2000004'),
      eventOccurredAtUtc: T_STR,
      recordedAtUtc: T_STR,
      reasonCode: 'REOPEN',
      reason: 'Trying to reopen missed visit',
      sourceRef: 'rep-missed-03',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(reopenMissed.ok, false);
    assert.ok(reopenMissed.errors.some((e) => e.code === P10FieldVisitErrorCode.TerminalVisitLocked));
  });

  it('reconciles removed/resequenced/reassigned stops, blocks historical mutations/hostile inputs, and preserves purity and barrel isolation', () => {
    const pub = makePublishedPlan();
    const visit0 = makeVisit(pub, 0);
    const visit1 = makeVisit(pub, 1);

    // Matched current stop
    const matchRes = reconcileVisitWithPublishedPlan(visit0, pub);
    assert.equal(matchRes.ok, true);
    assert.equal(matchRes.value.reconciliationStatus, 'MATCHED_CURRENT_STOP');
    assert.equal(matchRes.value.compatible, true);

    // Resequence stop 0 -> position 10
    const reseq = applyControlledAmendment({
      publication: pub,
      amendmentId: asP10PlanAmendmentId('pamd_0001'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v2'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0002'),
      expectedAggregateVersion: 1,
      expectedVersionToken: pub.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:b1000002'),
      effectiveDate: D_PLAN,
      reasonCode: 'RESEQUENCE',
      reason: 'Moved stop 1 to position 10',
      sourceRef: 'amd-001',
      requestedAtUtc: T_AMD,
      appliedAtUtc: T_AMD,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_RESEQUENCE',
        membershipId: pub.stops[0].membershipId,
        newSequenceMode: 'SEQUENCED',
        newSequencePosition: 10,
      },
    });
    assert.equal(reseq.ok, true);
    const reseqRec = reconcileVisitWithPublishedPlan(visit0, reseq.value.publication);
    assert.equal(reseqRec.ok, true);
    assert.equal(reseqRec.value.reconciliationStatus, 'STOP_RESEQUENCED_BY_AMENDMENT');
    assert.equal(reseqRec.value.compatible, true);

    // Remove stop 1
    const rem = applyControlledAmendment({
      publication: reseq.value.publication,
      amendmentId: asP10PlanAmendmentId('pamd_0002'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v3'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0003'),
      expectedAggregateVersion: 2,
      expectedVersionToken: reseq.value.publication.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:b1000003'),
      effectiveDate: D_PLAN,
      reasonCode: 'STOP_REMOVED',
      reason: 'Removed stop 2',
      sourceRef: 'amd-002',
      requestedAtUtc: T_AMD,
      appliedAtUtc: T_AMD,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      payload: {
        kind: 'STOP_REMOVE',
        membershipId: pub.stops[1].membershipId,
      },
    });
    assert.equal(rem.ok, true);
    const removedRec = reconcileVisitWithPublishedPlan(visit1, rem.value.publication, {
      amendments: [rem.value.amendment],
    });
    assert.equal(removedRec.ok, true);
    assert.equal(removedRec.value.reconciliationStatus, 'STOP_REMOVED_BY_AMENDMENT');
    assert.equal(removedRec.value.compatible, false);

    // Unknown stop reference
    const ghostVisit: P10FieldVisitRecord = {
      ...visit1,
      planRef: { ...visit1.planRef, stopId: asP10BeatStopId('bstp_unknown_999') },
    };
    const unknownRec = reconcileVisitWithPublishedPlan(ghostVisit, pub);
    assert.equal(unknownRec.ok, true);
    assert.equal(unknownRec.value.reconciliationStatus, 'UNKNOWN_STOP_REFERENCE');
    assert.equal(unknownRec.value.compatible, false);

    // Reassign employee
    const reassign = applyControlledAmendment({
      publication: rem.value.publication,
      amendmentId: asP10PlanAmendmentId('pamd_0003'),
      newPublicationVersionId: asP10PublishedPlanVersionId('pplv_20260119_v4'),
      historyEntryId: asP10PublicationHistoryEntryId('pph_0004'),
      expectedAggregateVersion: 3,
      expectedVersionToken: rem.value.publication.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v4:b1000004'),
      effectiveDate: D_PLAN,
      reasonCode: 'REASSIGN',
      reason: 'Cover rep absence',
      sourceRef: 'amd-003',
      requestedAtUtc: T_AMD,
      appliedAtUtc: T_AMD,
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
    assert.equal(reassign.ok, true);
    const reassignedRec = reconcileVisitWithPublishedPlan(visit0, reassign.value.publication);
    assert.equal(reassignedRec.ok, true);
    assert.equal(reassignedRec.value.reconciliationStatus, 'EMPLOYEE_REASSIGNED_BY_AMENDMENT');
    assert.equal(reassignedRec.value.compatible, false);

    // Historical mutation in version chain rejected
    const arrived = applyFieldVisitTransition({
      visit: visit0,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v2'),
      eventId: asP10VisitEventId('fvev_0002'),
      targetStatus: 'ARRIVAL_RECORDED',
      expectedAggregateVersion: 1,
      expectedVersionToken: visit0.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a2000002'),
      eventOccurredAtUtc: T_ARR,
      recordedAtUtc: T_ARR,
      reasonCode: 'ARRIVED',
      reason: null,
      sourceRef: 'rep-checkin-01',
      actorId: ACTOR_EMP_1,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(arrived.ok, true);
    const mutated: P10FieldVisitRecord = {
      ...arrived.value,
      planRef: {
        ...arrived.value.planRef,
        originalSourceFingerprint: asP10SourceFingerprint('sfp_0000000000000000'),
      },
    };
    const badChain = validateFieldVisitVersionChain([visit0, mutated], TENANT_A);
    assert.equal(badChain.ok, false);
    assert.ok(
      badChain.errors.some((e) => e.code === P10FieldVisitErrorCode.HistoricalMutationForbidden),
    );

    // Hostile inputs: own __proto__, non-executing getter trap, circular reference
    const protoHostile: Record<string, unknown> = { ...visit0 };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(
      validateFieldVisitRecord(protoHostile, TENANT_A).errors.some(
        (e) => e.code === P10FieldVisitErrorCode.HostileInput,
      ),
      true,
    );

    let getterExecuted = false;
    const getterHostile: Record<string, unknown> = { ...visit0 };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterExecuted = true;
        return 'boom';
      },
      enumerable: true,
    });
    assert.equal(validateFieldVisitRecord(getterHostile, TENANT_A).ok, false);
    assert.equal(getterExecuted, false);

    const circHostile: Record<string, unknown> = { ...visit0 };
    circHostile.self = circHostile;
    assert.equal(
      validateFieldVisitRecord(circHostile, TENANT_A).errors.some(
        (e) => e.code === P10FieldVisitErrorCode.HostileInput,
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
      'src/shared/fieldVisitContracts.ts',
      'src/shared/fieldVisitValidators.ts',
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbidden) {
        assert.equal(code.includes(pat), false, `Purity violation in ${filePath}: '${pat}'`);
      }
    }

    // Barrel isolation
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('fieldVisit'), false);
    assert.equal(barrel.includes('P10_FIELD_VISIT'), false);
  });
});
