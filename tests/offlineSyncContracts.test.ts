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
import { asP10DailyPlanVersionId } from '../src/shared/dailyBeatPlanContracts.ts';
import { constructDailyBeatPlan } from '../src/shared/dailyBeatPlanValidators.ts';
import {
  P10_FOUNDATION_CONTRACT_VERSION,
  P10SourceDomain,
  asP10BeatId,
  asP10BeatPlanId,
  asP10CausationId,
  asP10CorrelationId,
  asP10IdempotencyKey,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import {
  asP10FieldVisitId,
  asP10FieldVisitVersionId,
  asP10VisitEventId,
  type P10FieldVisitRecord,
} from '../src/shared/fieldVisitContracts.ts';
import {
  applyFieldVisitTransition,
  createPlannedFieldVisit,
} from '../src/shared/fieldVisitValidators.ts';
import {
  asP10GpsEvidenceId,
  asP10GpsEvidenceVersionId,
} from '../src/shared/gpsEvidenceContracts.ts';
import {
  P10_OFFLINE_EVENT_TYPES,
  P10_OFFLINE_MAX_BATCH_EVENTS,
  P10_OFFLINE_QUEUE_STATUSES,
  P10_OFFLINE_QUEUE_TERMINAL_STATUSES,
  P10_OFFLINE_QUEUE_TRANSITIONS,
  P10_OFFLINE_SYNC_CONTRACT_VERSION,
  P10_OFFLINE_SYNC_NON_CLAIMS,
  P10OfflineSyncErrorCode,
  asP10OfflineEventId,
  asP10OfflineQueueItemId,
  asP10PayloadFingerprint,
  type P10OfflineFieldEvent,
  type P10OfflineQueueItem,
} from '../src/shared/offlineSyncContracts.ts';
import {
  analyzeOfflineEventSequence,
  computeOfflineEventPayloadFingerprint,
  evaluateIdempotentIngestion,
  reconcileOfflineEventWithVisit,
  transitionOfflineQueueItem,
  validateOfflineFieldEvent,
} from '../src/shared/offlineSyncValidators.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import {
  asP10PublicationHistoryEntryId,
  asP10PublishedPlanId,
  asP10PublishedPlanVersionId,
} from '../src/shared/publishedBeatPlanContracts.ts';
import { publishDailyBeatPlan } from '../src/shared/publishedBeatPlanValidators.ts';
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
const BEAT_1 = asP10BeatId('beat_mon_01');
const BEAT_1_V1 = asP10BeatVersionId('bver_mon_01_v1');
const RULE_1 = asP10RecurrenceRuleId('rrul_mon_01');
const RULE_1_V1 = asP10RecurrenceRuleVersionId('rrv_mon_01_v1');
const CAL_1 = asP10DistributorCalendarId('dcal_main_01');
const OCC_1 = asP10ScheduleOccurrenceId('socc_20260119_01');

const T0 = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T_PLAN = asP10IsoUtcTimestamp('2026-01-18T18:00:00.000Z');
const T_PUB = asP10IsoUtcTimestamp('2026-01-18T19:00:00.000Z');
const T_V0 = asP10IsoUtcTimestamp('2026-01-19T08:00:00.000Z');
const T_EVT1 = asP10IsoUtcTimestamp('2026-01-19T09:00:00.000Z');
const T_CAP1 = asP10IsoUtcTimestamp('2026-01-19T09:01:00.000Z');
const T_EVT2 = asP10IsoUtcTimestamp('2026-01-19T09:10:00.000Z');
const T_CAP2 = asP10IsoUtcTimestamp('2026-01-19T09:11:00.000Z');
const T_EVT3 = asP10IsoUtcTimestamp('2026-01-19T09:20:00.000Z');
const T_RETRY = asP10IsoUtcTimestamp('2026-01-19T09:30:00.000Z');
const T_ING = asP10IsoUtcTimestamp('2026-01-19T10:00:00.000Z');
const T_FAIL = asP10IsoUtcTimestamp('2026-01-19T10:30:00.000Z');

const D_START = asP10IsoDate('2026-01-01');
const D_PLAN = asP10IsoDate('2026-01-19');
const D_END = asP10IsoDate('2026-03-31');

const TZ_UTC: P10ScheduleTimezoneContext = {
  timeZoneId: 'UTC',
  utcOffsetMinutes: 0,
  calendarBasis: 'local_calendar_date',
  dstHandling: 'fixed_offset_explicit',
};

function makeEmployeeRef(tenantId: TenantId = TENANT_A): P10EmployeeAssignmentSubject {
  return {
    kind: 'EMPLOYEE',
    tenantId,
    tenantSource: 'auth_token',
    actorId: ACTOR_EMP,
    partyId: 'pty_emp_01' as PartyId,
    p11SourceRef: {
      sourceDomain: P10SourceDomain.P11_DownstreamOrPeer,
      sourceEntityType: 'EmployeeRef',
      sourceEntityId: ACTOR_EMP,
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
  customerId = 'cust_1001',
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

function makeVisit(): P10FieldVisitRecord {
  const beat: P10BeatDefinitionRecord = {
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
  const occ: P10ScheduleOccurrence = {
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
  const m1: P10BeatCustomerMembershipRecord = {
    contractVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
    membershipId: asP10BeatMembershipId('bmbr_0001'),
    membershipVersionId: asP10BeatMembershipVersionId('bmbv_bmbr_0001_v1'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    beatRef: {
      beatId: BEAT_1,
      beatVersionId: BEAT_1_V1,
      territoryId: TER_1,
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
    },
    customerRef: makeCustomerRef('cust_1001'),
    relationshipType: 'PRIMARY_SALES',
    p9SourceRef: null,
    status: 'ACTIVE',
    sequenceMode: 'SEQUENCED',
    sequencePosition: 1,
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
      recordId: asP10RecordId('prec_bmbr_0001'),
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
  const elg: P10WorkforceEligibilityRecord = {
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
  };
  const wf: P10WorkforceAssignmentRecord = {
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
    eligibilityId: elg.eligibilityId,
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
  };
  const avail: P10WorkforceAvailabilityRecord = {
    contractVersion: P10_WORKFORCE_CONTRACT_VERSION,
    availabilityId: asP10WorkforceAvailabilityId('wavl_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    employeeRef: makeEmployeeRef(),
    date: D_PLAN,
    startMinuteOfDay: 540,
    endMinuteOfDay: 780,
    timezone: TZ_UTC,
    availabilityKind: 'WORKING',
    sourceRef: 'shift-roster-01',
    note: null,
  };
  const cap: P10WorkforceCapacityProfile = {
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
  };
  const planRes = constructDailyBeatPlan({
    planId: asP10BeatPlanId('bpln_20260119_01'),
    planVersionId: asP10DailyPlanVersionId('dplv_20260119_v1'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    planningDate: D_PLAN,
    timezone: TZ_UTC,
    beat,
    occurrence: occ,
    memberships: [m1],
    stopDurationEstimates: [
      { membershipId: m1.membershipId, plannedServiceMinutes: 30, sourceRef: 'std-svc-01' },
    ],
    workforceAssignment: wf,
    eligibility: elg,
    availability: [avail],
    capacityProfile: cap,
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
  const visitRes = createPlannedFieldVisit({
    visitId: asP10FieldVisitId('fvst_0001'),
    visitVersionId: asP10FieldVisitVersionId('fvsv_0001_v1'),
    initialEventId: asP10VisitEventId('fvev_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    publication: pubRes.value,
    stopId: pubRes.value.stops[0].stopId,
    customerRef: pubRes.value.stops[0].customerRef,
    employeeRef: pubRes.value.employeeRef,
    eventOccurredAtUtc: T_V0,
    recordedAtUtc: T_V0,
    provenanceSourceRef: 'visit-init-001',
    actorId: ACTOR_EMP,
    actorKind: ActorKind.HumanUser,
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a2000001'),
      updatedAtUtc: T_V0,
      updatedByActorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
  });
  assert.equal(visitRes.ok, true);
  return visitRes.value;
}

function makeOfflineEvent(
  visit: P10FieldVisitRecord,
  overrides: Partial<P10OfflineFieldEvent> = {},
): P10OfflineFieldEvent {
  const base: Omit<P10OfflineFieldEvent, 'payloadFingerprint'> = {
    contractVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
    schemaVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
    eventId: asP10OfflineEventId('oevt_0001'),
    idempotencyKey: asP10IdempotencyKey('idem_oevt_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    eventType: 'VISIT_TRANSITION',
    clientSequenceNumber: 1,
    expectedVisitAggregateVersion: visit.concurrency.aggregateVersion,
    expectedVisitVersionToken: visit.concurrency.versionToken,
    refs: {
      publicationId: visit.planRef.publicationId,
      publicationVersionId: visit.planRef.publicationVersionId,
      visitId: visit.visitId,
      visitVersionId: visit.visitVersionId,
      visitEventId: asP10VisitEventId('fvev_0002'),
      targetVisitStatus: 'ARRIVAL_RECORDED',
      gpsEvidenceId: null,
      gpsEvidenceVersionId: null,
      customerRef: visit.customerRef,
      employeeRef: visit.employeeRef,
    },
    payloadSummary: 'Arrived at outlet gate',
    eventOccurredAtUtc: T_EVT1,
    capturedAtUtc: T_CAP1,
    ingestedAtUtc: null,
    deviceProvenance: {
      deviceRef: 'handset-field-01',
      sessionRef: 'sess-20260119-01',
      appVersion: '2.4.0',
      sourceKind: 'mobile_client',
    },
    actorId: ACTOR_EMP,
    actorKind: ActorKind.HumanUser,
    trace: {
      correlationId: asP10CorrelationId('corr_oevt_0001'),
      causationId: asP10CausationId('caus_oevt_0001'),
      idempotencyKey: asP10IdempotencyKey('idem_oevt_0001'),
    },
    preservesOriginalPayload: true,
    claimsDurableStorage: false,
    ...overrides,
  };
  const payloadFingerprint =
    overrides.payloadFingerprint ?? computeOfflineEventPayloadFingerprint(base);
  return { ...base, payloadFingerprint };
}

function makeQueueItem(
  event: P10OfflineFieldEvent,
  overrides: Partial<P10OfflineQueueItem> = {},
): P10OfflineQueueItem {
  return {
    queueItemId: asP10OfflineQueueItemId('oqi_0001'),
    tenantId: event.tenantId,
    event,
    status: 'PENDING',
    enqueuedAtUtc: T_CAP1,
    lastTransitionAtUtc: T_CAP1,
    acknowledgedAtUtc: null,
    retry: {
      attemptCount: 0,
      maxAttempts: 2,
      backoffBaseMs: 1_000,
      backoffMaxMs: 30_000,
      nextRetryEligibleAtUtc: null,
      lastFailureKind: null,
      lastFailureCode: null,
      lastFailureReason: null,
      requiresDeadLetter: false,
      requiresManualReconciliation: false,
    },
    preservesEventAcrossRetries: true,
    claimsDurableStorage: false,
    ...overrides,
  };
}

describe('P10.15 — Offline Event Synchronization', () => {
  it('enforces non-claims, valid event envelopes, queue lifecycle, bounded retry budget, and dead-letter semantics', () => {
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.contractVersion, P10_OFFLINE_SYNC_CONTRACT_VERSION);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.claimsDurableStorageImplementation, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.includesNetworkTransport, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.includesMobileImplementation, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.includesBackgroundJobs, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.automaticallyResolvesBusinessConflicts, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.silentlyOverwritesAuthoritativeVisitHistory, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.silentlyDropsEvents, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.includesRouteOptimization, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.introducesNewGovernanceSubsystem, false);
    assert.equal(P10_OFFLINE_SYNC_NON_CLAIMS.startsP1016OrLater, false);

    assert.deepEqual(P10_OFFLINE_EVENT_TYPES, [
      'VISIT_INITIALIZED',
      'VISIT_TRANSITION',
      'VISIT_OUTCOME_RECORDED',
      'GPS_EVIDENCE_SUBMITTED',
      'GPS_EVIDENCE_VERIFICATION_REQUESTED',
    ]);
    assert.deepEqual(P10_OFFLINE_QUEUE_STATUSES, [
      'PENDING',
      'SUBMITTED',
      'ACKNOWLEDGED',
      'RETRYABLE_FAILURE',
      'TERMINAL_FAILURE',
    ]);
    assert.deepEqual(P10_OFFLINE_QUEUE_TRANSITIONS.ACKNOWLEDGED, []);
    assert.deepEqual(P10_OFFLINE_QUEUE_TRANSITIONS.TERMINAL_FAILURE, []);
    assert.equal(P10_OFFLINE_QUEUE_TERMINAL_STATUSES.has('ACKNOWLEDGED'), true);
    assert.equal(P10_OFFLINE_QUEUE_TERMINAL_STATUSES.has('TERMINAL_FAILURE'), true);

    const visit = makeVisit();
    const evt = makeOfflineEvent(visit);
    const evRes = validateOfflineFieldEvent(evt, TENANT_A);
    assert.equal(evRes.ok, true);
    assert.equal(
      computeOfflineEventPayloadFingerprint(evt),
      computeOfflineEventPayloadFingerprint({ ...evt }),
    );

    // Illegal jump PENDING -> ACKNOWLEDGED rejected
    const q0 = makeQueueItem(evt);
    const badJump = transitionOfflineQueueItem({
      item: q0,
      targetStatus: 'ACKNOWLEDGED',
      transitionedAtUtc: T_ING,
    });
    assert.equal(badJump.ok, false);
    assert.ok(
      badJump.errors.some((e) => e.code === P10OfflineSyncErrorCode.InvalidQueueTransition),
    );

    // Happy path: PENDING -> SUBMITTED -> ACKNOWLEDGED stamps ingestedAtUtc and preserves payload
    const sub1 = transitionOfflineQueueItem({
      item: q0,
      targetStatus: 'SUBMITTED',
      transitionedAtUtc: T_EVT2,
    });
    assert.equal(sub1.ok, true);
    assert.equal(sub1.value.retry.attemptCount, 1);

    const ack = transitionOfflineQueueItem({
      item: sub1.value,
      targetStatus: 'ACKNOWLEDGED',
      transitionedAtUtc: T_ING,
    });
    assert.equal(ack.ok, true);
    assert.equal(ack.value.acknowledgedAtUtc, T_ING);
    assert.equal(ack.value.event.ingestedAtUtc, T_ING);
    assert.equal(ack.value.event.payloadFingerprint, evt.payloadFingerprint);
    assert.equal(ack.value.preservesEventAcrossRetries, true);
    assert.equal(ack.value.claimsDurableStorage, false);

    // Terminal lock on ACKNOWLEDGED
    const afterAck = transitionOfflineQueueItem({
      item: ack.value,
      targetStatus: 'SUBMITTED',
      transitionedAtUtc: T_FAIL,
    });
    assert.equal(afterAck.ok, false);
    assert.ok(
      afterAck.errors.some((e) => e.code === P10OfflineSyncErrorCode.TerminalQueueItemLocked),
    );

    // Retryable failure missing failureReason and nextRetryEligibleAtUtc rejected
    const missingRetryDetails = transitionOfflineQueueItem({
      item: sub1.value,
      targetStatus: 'RETRYABLE_FAILURE',
      transitionedAtUtc: T_EVT3,
    });
    assert.equal(missingRetryDetails.ok, false);
    assert.ok(
      missingRetryDetails.errors.some(
        (e) => e.code === P10OfflineSyncErrorCode.MissingFailureDetails,
      ),
    );
    assert.ok(
      missingRetryDetails.errors.some(
        (e) => e.code === P10OfflineSyncErrorCode.InvalidRetryMetadata,
      ),
    );

    // Valid retry cycle: SUBMITTED(1) -> RETRYABLE_FAILURE -> SUBMITTED(2) -> retry exhausted -> TERMINAL_FAILURE
    const ret1 = transitionOfflineQueueItem({
      item: sub1.value,
      targetStatus: 'RETRYABLE_FAILURE',
      transitionedAtUtc: T_EVT3,
      failureCode: 'NETWORK_TIMEOUT',
      failureReason: 'Transient uplink drop',
      nextRetryEligibleAtUtc: T_RETRY,
    });
    assert.equal(ret1.ok, true);
    assert.equal(ret1.value.retry.lastFailureKind, 'RETRYABLE');
    assert.equal(ret1.value.event.payloadSummary, evt.payloadSummary);

    const sub2 = transitionOfflineQueueItem({
      item: ret1.value,
      targetStatus: 'SUBMITTED',
      transitionedAtUtc: T_RETRY,
    });
    assert.equal(sub2.ok, true);
    assert.equal(sub2.value.retry.attemptCount, 2);

    // Retry exhaustion blocks both RETRYABLE_FAILURE and re-SUBMITTED
    const exhaustedRetry = transitionOfflineQueueItem({
      item: sub2.value,
      targetStatus: 'RETRYABLE_FAILURE',
      transitionedAtUtc: T_ING,
      failureCode: 'HTTP_503',
      failureReason: 'Still unavailable after max attempts',
      nextRetryEligibleAtUtc: T_FAIL,
    });
    assert.equal(exhaustedRetry.ok, false);
    assert.ok(
      exhaustedRetry.errors.some((e) => e.code === P10OfflineSyncErrorCode.RetryExhausted),
    );

    // TERMINAL_FAILURE requires failureReason
    const termNoReason = transitionOfflineQueueItem({
      item: sub2.value,
      targetStatus: 'TERMINAL_FAILURE',
      transitionedAtUtc: T_ING,
    });
    assert.equal(termNoReason.ok, false);
    assert.ok(
      termNoReason.errors.some((e) => e.code === P10OfflineSyncErrorCode.MissingFailureDetails),
    );

    const term = transitionOfflineQueueItem({
      item: sub2.value,
      targetStatus: 'TERMINAL_FAILURE',
      transitionedAtUtc: T_ING,
      failureCode: 'MAX_RETRIES_EXCEEDED',
      failureReason: 'Exhausted retry budget; escalated to dead-letter queue',
    });
    assert.equal(term.ok, true);
    assert.equal(term.value.retry.requiresDeadLetter, true);
    assert.equal(term.value.retry.requiresManualReconciliation, true);
    assert.equal(term.value.retry.nextRetryEligibleAtUtc, null);

    // Terminal lock on TERMINAL_FAILURE
    const afterTerm = transitionOfflineQueueItem({
      item: term.value,
      targetStatus: 'SUBMITTED',
      transitionedAtUtc: T_FAIL,
    });
    assert.equal(afterTerm.ok, false);
    assert.ok(
      afterTerm.errors.some((e) => e.code === P10OfflineSyncErrorCode.TerminalQueueItemLocked),
    );

    // Retry exhaustion directly on RETRYABLE_FAILURE item at maxAttempts -> SUBMITTED
    const atMaxRetryable = makeQueueItem(evt, {
      status: 'RETRYABLE_FAILURE',
      retry: { ...q0.retry, attemptCount: 2, maxAttempts: 2 },
    });
    const exhaustedSub = transitionOfflineQueueItem({
      item: atMaxRetryable,
      targetStatus: 'SUBMITTED',
      transitionedAtUtc: T_RETRY,
    });
    assert.equal(exhaustedSub.ok, false);
    assert.ok(
      exhaustedSub.errors.some((e) => e.code === P10OfflineSyncErrorCode.RetryExhausted),
    );

    // Backward transition timestamp rejected
    const backTime = transitionOfflineQueueItem({
      item: q0,
      targetStatus: 'SUBMITTED',
      transitionedAtUtc: T_V0,
    });
    assert.equal(backTime.ok, false);
    assert.ok(
      backTime.errors.some((e) => e.code === P10OfflineSyncErrorCode.TimestampContradiction),
    );
  });

  it('evaluates idempotency, detects ordering/gaps/duplicates/clock drift, and reconciles conflicts without auto-resolution', () => {
    const visit = makeVisit();
    const e1 = makeOfflineEvent(visit, {
      eventId: asP10OfflineEventId('oevt_0001'),
      clientSequenceNumber: 1,
      eventOccurredAtUtc: T_EVT1,
      capturedAtUtc: T_CAP1,
    });

    // ACCEPTED_NEW
    const accepted = evaluateIdempotentIngestion(e1, [], TENANT_A);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.value.outcome, 'ACCEPTED_NEW');
    assert.equal(accepted.value.shouldApply, true);

    // EXACT_DUPLICATE_NOOP
    const exactDup = evaluateIdempotentIngestion(e1, [e1], TENANT_A);
    assert.equal(exactDup.ok, true);
    assert.equal(exactDup.value.outcome, 'EXACT_DUPLICATE_NOOP');
    assert.equal(exactDup.value.shouldApply, false);

    // CONFLICTING_PAYLOAD_REUSE (same eventId, different payload)
    const tamperedSameId = makeOfflineEvent(visit, {
      eventId: e1.eventId,
      payloadSummary: 'Different payload reused same eventId',
    });
    const conflictReuse = evaluateIdempotentIngestion(tamperedSameId, [e1], TENANT_A);
    assert.equal(conflictReuse.ok, true);
    assert.equal(conflictReuse.value.outcome, 'CONFLICTING_PAYLOAD_REUSE');
    assert.equal(conflictReuse.value.shouldApply, false);

    // DUPLICATE_VISIT_TRANSITION (different eventId, same visitEventId)
    const dupVisitEvt = makeOfflineEvent(visit, {
      eventId: asP10OfflineEventId('oevt_0002'),
      clientSequenceNumber: 2,
      eventOccurredAtUtc: T_EVT2,
      capturedAtUtc: T_CAP2,
    });
    const dupTrans = evaluateIdempotentIngestion(dupVisitEvt, [e1], TENANT_A);
    assert.equal(dupTrans.ok, true);
    assert.equal(dupTrans.value.outcome, 'DUPLICATE_VISIT_TRANSITION');
    assert.equal(dupTrans.value.shouldApply, false);

    // DUPLICATE_GPS_EVIDENCE
    const gps1 = makeOfflineEvent(visit, {
      eventId: asP10OfflineEventId('oevt_gps_1'),
      eventType: 'GPS_EVIDENCE_SUBMITTED',
      clientSequenceNumber: 2,
      refs: {
        ...e1.refs,
        visitEventId: null,
        targetVisitStatus: null,
        gpsEvidenceId: asP10GpsEvidenceId('gpse_0001'),
        gpsEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v1'),
      },
      payloadSummary: 'Arrival GPS fix captured',
    });
    const { payloadFingerprint: _ignoreGps1Fp, ...gps1WithoutFp } = gps1;
    void _ignoreGps1Fp;
    const gps2 = makeOfflineEvent(visit, {
      ...gps1WithoutFp,
      eventId: asP10OfflineEventId('oevt_gps_2'),
      clientSequenceNumber: 3,
      eventOccurredAtUtc: T_EVT2,
      capturedAtUtc: T_CAP2,
    });
    const dupGps = evaluateIdempotentIngestion(gps2, [gps1], TENANT_A);
    assert.equal(dupGps.ok, true);
    assert.equal(dupGps.value.outcome, 'DUPLICATE_GPS_EVIDENCE');
    assert.equal(dupGps.value.shouldApply, false);

    // Cross-tenant ledger entry rejected
    const crossLedger = evaluateIdempotentIngestion(
      e1,
      [{ ...e1, tenantId: TENANT_B }],
      TENANT_A,
    );
    assert.equal(crossLedger.ok, false);
    assert.ok(
      crossLedger.errors.some((e) => e.code === P10OfflineSyncErrorCode.CrossTenantReference),
    );

    // Deterministic ordering, gaps, duplicate seqs, non-monotonic timestamp
    const seq1 = makeOfflineEvent(visit, {
      eventId: asP10OfflineEventId('oevt_s1'),
      clientSequenceNumber: 1,
      eventOccurredAtUtc: T_EVT2, // later than seq3 to test non-monotonic detection
      capturedAtUtc: T_CAP2,
    });
    const seq1Dup = makeOfflineEvent(visit, {
      eventId: asP10OfflineEventId('oevt_s1b'),
      clientSequenceNumber: 1,
      eventOccurredAtUtc: T_EVT2,
      capturedAtUtc: T_CAP2,
    });
    const seq3 = makeOfflineEvent(visit, {
      eventId: asP10OfflineEventId('oevt_s3'),
      clientSequenceNumber: 3,
      eventOccurredAtUtc: T_EVT1, // earlier than seq1!
      capturedAtUtc: T_CAP1,
    });
    const analysis = analyzeOfflineEventSequence([seq3, seq1Dup, seq1]);
    assert.equal(analysis.ok, true);
    assert.deepEqual(
      analysis.value.orderedEvents.map((e) => e.eventId),
      [seq1.eventId, seq1Dup.eventId, seq3.eventId],
    );
    assert.deepEqual(analysis.value.detectedOutOfOrderEventIds, [seq1Dup.eventId, seq1.eventId]);
    assert.deepEqual(analysis.value.missingSequenceNumbers, [2]);
    assert.deepEqual(analysis.value.duplicateSequenceNumbers, [1]);
    assert.deepEqual(analysis.value.nonMonotonicTimestampEventIds, [seq3.eventId]);

    // Batch limit exceeded
    const oversized = Array.from({ length: P10_OFFLINE_MAX_BATCH_EVENTS + 1 }, () => e1);
    const overRes = analyzeOfflineEventSequence(oversized);
    assert.equal(overRes.ok, false);
    assert.ok(overRes.errors.some((e) => e.code === P10OfflineSyncErrorCode.MalformedInput));

    // Clean reconciliation against PLANNED visit
    assert.deepEqual(reconcileOfflineEventWithVisit(e1, visit, T_ING), []);

    // Mismatched visit/publication/tenant ref
    const wrongPubEvt = makeOfflineEvent(visit, {
      refs: {
        ...e1.refs,
        publicationId: asP10PublishedPlanId('ppln_other_01'),
      },
    });
    const refConflicts = reconcileOfflineEventWithVisit(wrongPubEvt, visit, T_ING);
    assert.equal(refConflicts.length, 1);
    assert.equal(refConflicts[0].conflictKind, 'INCOMPATIBLE_LIFECYCLE_TRANSITION');
    assert.equal(refConflicts[0].resolutionStatus, 'OPEN');
    assert.equal(refConflicts[0].autoResolved, false);

    // Advance visit to ARRIVAL_RECORDED (version 2, contains fvev_0002)
    const arrivedRes = applyFieldVisitTransition({
      visit,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v2'),
      eventId: asP10VisitEventId('fvev_0002'),
      targetStatus: 'ARRIVAL_RECORDED',
      expectedAggregateVersion: 1,
      expectedVersionToken: visit.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a2000002'),
      eventOccurredAtUtc: T_EVT1,
      recordedAtUtc: T_EVT1,
      reasonCode: null,
      reason: null,
      sourceRef: 'visit-arr-001',
      actorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(arrivedRes.ok, true);

    // Replaying e1 (expects v1, eventId fvev_0002, transition -> ARRIVAL_RECORDED) yields 3 conflicts
    const replayConflicts = reconcileOfflineEventWithVisit(e1, arrivedRes.value, T_ING);
    assert.ok(replayConflicts.some((c) => c.conflictKind === 'DUPLICATE_VISIT_TRANSITION'));
    assert.ok(replayConflicts.some((c) => c.conflictKind === 'STALE_VISIT_VERSION'));
    assert.ok(replayConflicts.some((c) => c.conflictKind === 'INCOMPATIBLE_LIFECYCLE_TRANSITION'));
    assert.ok(replayConflicts.every((c) => c.resolutionStatus === 'OPEN' && c.autoResolved === false));

    // Token mismatch with equal aggregateVersion -> STALE_VISIT_VERSION
    const tokenMismatch = makeOfflineEvent(arrivedRes.value, {
      expectedVisitAggregateVersion: arrivedRes.value.concurrency.aggregateVersion,
      expectedVisitVersionToken: asP10VersionToken('v2:deadbeef'),
      refs: {
        ...e1.refs,
        visitEventId: asP10VisitEventId('fvev_0003'),
        targetVisitStatus: 'IN_PROGRESS',
      },
    });
    const tokConflicts = reconcileOfflineEventWithVisit(tokenMismatch, arrivedRes.value, T_ING);
    assert.ok(tokConflicts.some((c) => c.conflictKind === 'STALE_VISIT_VERSION'));

    // Terminal visit conflict (CANCELLED)
    const cancelledRes = applyFieldVisitTransition({
      visit: arrivedRes.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v3'),
      eventId: asP10VisitEventId('fvev_0003'),
      targetStatus: 'CANCELLED',
      expectedAggregateVersion: 2,
      expectedVersionToken: arrivedRes.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:a2000003'),
      eventOccurredAtUtc: T_EVT2,
      recordedAtUtc: T_EVT2,
      reasonCode: 'CUSTOMER_CLOSED',
      reason: 'Shop closed unexpectedly',
      sourceRef: 'visit-cancel-001',
      actorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(cancelledRes.ok, true);

    const lateProgress = makeOfflineEvent(cancelledRes.value, {
      refs: {
        ...e1.refs,
        visitEventId: asP10VisitEventId('fvev_0004'),
        targetVisitStatus: 'IN_PROGRESS',
      },
    });
    const termConflicts = reconcileOfflineEventWithVisit(lateProgress, cancelledRes.value, T_ING);
    assert.ok(termConflicts.some((c) => c.conflictKind === 'TERMINAL_VISIT_CONFLICT'));
    assert.ok(termConflicts.every((c) => c.resolutionStatus === 'OPEN' && c.autoResolved === false));
  });

  it('rejects invalid envelopes, cross-tenant nested refs, hostile inputs, purity violations, and barrel leaks', () => {
    const visit = makeVisit();
    const valid = makeOfflineEvent(visit);

    const badEnvelope = validateOfflineFieldEvent(
      {
        ...valid,
        contractVersion: 'p10.99.v1',
        eventId: 'bad_0001',
        tenantId: TENANT_B,
        eventType: 'UNKNOWN_EVENT',
        clientSequenceNumber: 0,
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
        payloadSummary: '',
        deviceProvenance: { ...valid.deviceProvenance, deviceRef: 'x' },
        refs: {
          ...valid.refs,
          customerRef: makeCustomerRef('cust_1001', TENANT_B),
          employeeRef: makeEmployeeRef(TENANT_B),
        },
        eventOccurredAtUtc: T_CAP2,
        capturedAtUtc: T_EVT1,
        preservesOriginalPayload: false,
        claimsDurableStorage: true,
        payloadFingerprint: asP10PayloadFingerprint('not-a-fp'),
        trace: {
          ...valid.trace,
          causationId: asP10CausationId(valid.trace.correlationId),
        },
      },
      TENANT_A,
    );
    assert.equal(badEnvelope.ok, false);
    const codes = new Set(badEnvelope.errors.map((e) => e.code));
    assert.ok(codes.has(P10OfflineSyncErrorCode.UnsupportedContractVersion));
    assert.ok(codes.has(P10OfflineSyncErrorCode.InvalidIdentifier));
    assert.ok(codes.has(P10OfflineSyncErrorCode.CrossTenantReference));
    assert.ok(codes.has(P10OfflineSyncErrorCode.InvalidEventType));
    assert.ok(codes.has(P10OfflineSyncErrorCode.InvalidSequenceNumber));
    assert.ok(codes.has(P10OfflineSyncErrorCode.AiActorForbidden));
    assert.ok(codes.has(P10OfflineSyncErrorCode.MissingProvenance));
    assert.ok(codes.has(P10OfflineSyncErrorCode.TimestampContradiction));
    assert.ok(codes.has(P10OfflineSyncErrorCode.AuthorityBoundaryViolation));
    assert.ok(codes.has(P10OfflineSyncErrorCode.PayloadFingerprintMismatch));
    assert.ok(codes.has(P10OfflineSyncErrorCode.FoundationValidationFailed));

    // Tampered valid-format payloadFingerprint detected
    const tamperedFp = validateOfflineFieldEvent(
      { ...valid, payloadFingerprint: asP10PayloadFingerprint('pfp_0123456789abcdef') },
      TENANT_A,
    );
    assert.equal(tamperedFp.ok, false);
    assert.ok(
      tamperedFp.errors.some((e) => e.code === P10OfflineSyncErrorCode.PayloadFingerprintMismatch),
    );

    // ingestedAtUtc preceding capturedAtUtc rejected
    const badIngest = validateOfflineFieldEvent(
      { ...valid, ingestedAtUtc: T_EVT1 },
      TENANT_A,
    );
    assert.equal(badIngest.ok, false);
    assert.ok(
      badIngest.errors.some((e) => e.code === P10OfflineSyncErrorCode.TimestampContradiction),
    );

    // Hostile inputs: own __proto__, non-executing getter trap, circular ref, symbol key
    const protoHostile: Record<string, unknown> = { ...valid };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(
      validateOfflineFieldEvent(protoHostile, TENANT_A).errors.some(
        (e) => e.code === P10OfflineSyncErrorCode.HostileInput,
      ),
      true,
    );

    let getterExecuted = false;
    const getterHostile: Record<string, unknown> = { ...valid };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterExecuted = true;
        return 'boom';
      },
      enumerable: true,
    });
    assert.equal(validateOfflineFieldEvent(getterHostile, TENANT_A).ok, false);
    assert.equal(getterExecuted, false);

    const circHostile: Record<string, unknown> = { ...valid };
    circHostile.self = circHostile;
    assert.equal(
      validateOfflineFieldEvent(circHostile, TENANT_A).errors.some(
        (e) => e.code === P10OfflineSyncErrorCode.HostileInput,
      ),
      true,
    );

    const symHostile: Record<PropertyKey, unknown> = { ...valid, [Symbol('evil')]: 1 };
    assert.equal(
      validateOfflineFieldEvent(symHostile, TENANT_A).errors.some(
        (e) => e.code === P10OfflineSyncErrorCode.HostileInput,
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
      'src/shared/offlineSyncContracts.ts',
      'src/shared/offlineSyncValidators.ts',
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbidden) {
        assert.equal(code.includes(pat), false, `Purity violation in ${filePath}: '${pat}'`);
      }
    }

    // Barrel isolation
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('offlineSync'), false);
    assert.equal(barrel.includes('P10_OFFLINE_SYNC'), false);
  });
});
