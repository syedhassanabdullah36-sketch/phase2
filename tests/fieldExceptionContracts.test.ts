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
  P10_FIELD_EXCEPTION_CATEGORIES,
  P10_FIELD_EXCEPTION_CONTRACT_VERSION,
  P10_FIELD_EXCEPTION_NON_CLAIMS,
  P10_FIELD_EXCEPTION_STATUSES,
  P10_FIELD_EXCEPTION_TRANSITIONS,
  P10_RECONCILIATION_TRANSITIONS,
  P10FieldExceptionErrorCode,
  asP10ExceptionFingerprint,
  asP10ExceptionHistoryEntryId,
  asP10FieldExceptionId,
  asP10FieldExceptionVersionId,
  asP10ReconciliationCaseId,
  asP10ReconciliationProposalId,
  type P10CreateFieldExceptionInput,
  type P10FieldExceptionRecord,
  type P10ReconciliationProposal,
} from '../src/shared/fieldExceptionContracts.ts';
import {
  checkExceptionDuplicateOrConflict,
  computeFieldExceptionFingerprint,
  createFieldExceptionRecord,
  createReconciliationCase,
  transitionFieldException,
  transitionReconciliationProposal,
  validateExceptionCrossDomainConsistency,
  validateFieldExceptionRecord,
  validateFieldExceptionVersionChain,
} from '../src/shared/fieldExceptionValidators.ts';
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
  asP10VisitOutcomeId,
  type P10FieldVisitRecord,
} from '../src/shared/fieldVisitContracts.ts';
import {
  applyFieldVisitTransition,
  createPlannedFieldVisit,
} from '../src/shared/fieldVisitValidators.ts';
import {
  P10_GPS_SUPPORTED_CRS,
  asP10GpsEvidenceId,
  asP10GpsEvidenceVersionId,
  asP10GpsVerificationHistoryEntryId,
} from '../src/shared/gpsEvidenceContracts.ts';
import { createGpsEvidenceRecord } from '../src/shared/gpsEvidenceValidators.ts';
import {
  P10_OFFLINE_SYNC_CONTRACT_VERSION,
  asP10OfflineEventId,
  asP10SyncConflictId,
  type P10OfflineFieldEvent,
} from '../src/shared/offlineSyncContracts.ts';
import { computeOfflineEventPayloadFingerprint } from '../src/shared/offlineSyncValidators.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import {
  asP10PublicationHistoryEntryId,
  asP10PublishedPlanId,
  asP10PublishedPlanVersionId,
  type P10PublishedPlanRecord,
} from '../src/shared/publishedBeatPlanContracts.ts';
import { publishDailyBeatPlan } from '../src/shared/publishedBeatPlanValidators.ts';
import {
  P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  P10_ROUTE_SUPPORTED_CRS,
  asP10RouteRequestId,
  type P10RouteIntelligenceRequest,
} from '../src/shared/routeIntelligenceContracts.ts';
import { computeRouteRequestFingerprint } from '../src/shared/routeIntelligenceValidators.ts';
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
const ACTOR_SUP = 'actor_sup_01' as ActorId;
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
const T_DET = asP10IsoUtcTimestamp('2026-01-19T09:10:00.000Z');
const T_REC = asP10IsoUtcTimestamp('2026-01-19T09:15:00.000Z');
const T_REV = asP10IsoUtcTimestamp('2026-01-19T09:30:00.000Z');
const T_RES = asP10IsoUtcTimestamp('2026-01-19T10:00:00.000Z');
const T_REOPEN = asP10IsoUtcTimestamp('2026-01-19T11:00:00.000Z');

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
    partyId: `pty_${customerId}` as PartyId,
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

function makeContext(): {
  publication: P10PublishedPlanRecord;
  visit: P10FieldVisitRecord;
} {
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
  return { publication: pubRes.value, visit: visitRes.value };
}

function makeExceptionInput(
  publication: P10PublishedPlanRecord,
  visit: P10FieldVisitRecord,
  overrides: Partial<P10CreateFieldExceptionInput> = {},
): P10CreateFieldExceptionInput {
  return {
    exceptionId: asP10FieldExceptionId('fexc_0001'),
    exceptionVersionId: asP10FieldExceptionVersionId('fexv_0001_v1'),
    initialHistoryEntryId: asP10ExceptionHistoryEntryId('fxhe_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    category: 'GPS_LOCATION_DISCREPANCY',
    severity: 'MEDIUM',
    detectionSource: 'GPS_VERIFICATION_VALIDATOR',
    summary: 'Arrival GNSS fix outside configured policy radius',
    refs: {
      planId: publication.planId,
      originalPlanVersionId: publication.originalPlanVersionId,
      publicationId: publication.publicationId,
      publicationVersionId: publication.publicationVersionId,
      stopId: publication.stops[0].stopId,
      visitId: visit.visitId,
      visitVersionId: visit.visitVersionId,
      gpsEvidenceId: asP10GpsEvidenceId('gpse_0001'),
      gpsEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v1'),
      offlineEventId: asP10OfflineEventId('oevt_0001'),
      syncConflictId: asP10SyncConflictId('oscf_0001_ver'),
      routeRequestId: asP10RouteRequestId('rreq_0001'),
      customerRef: visit.customerRef,
      employeeRef: visit.employeeRef,
      sourceEvidenceRefs: ['gpse_0001', 'sup-review-01'],
      plannedVsActualBasis: 'BOTH_PLANNED_AND_ACTUAL',
      p5CustomerIdentityAuthoritative: true,
      p6P8P9TransactionsAuthoritative: true,
    },
    detectedAtUtc: T_DET,
    recordedAtUtc: T_REC,
    sourceRef: 'exc-intake-001',
    actorId: ACTOR_SUP,
    actorKind: ActorKind.HumanUser,
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a4000001'),
      updatedAtUtc: T_REC,
      updatedByActorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    },
    trace: {
      correlationId: asP10CorrelationId('corr_fexc_0001'),
      causationId: asP10CausationId('caus_fexc_0001'),
      idempotencyKey: asP10IdempotencyKey('idem_fexc_0001'),
    },
    ...overrides,
  };
}

describe('P10.17 — Field Exceptions & Reconciliation', () => {
  it('enforces non-claims, taxonomy, valid creation, append-only lifecycle, and controlled reconciliation transitions', () => {
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.contractVersion, P10_FIELD_EXCEPTION_CONTRACT_VERSION);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.includesBackgroundJobs, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.includesMobileImplementation, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.automaticallyResolvesConflicts, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.automaticallyOverwritesAuthoritativeRecords, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.concludesFraudOrMisconductFromGps, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.ownsCustomerIdentity, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.ownsP6P8P9Transactions, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.introducesNewGovernanceSubsystem, false);
    assert.equal(P10_FIELD_EXCEPTION_NON_CLAIMS.startsP1018OrLater, false);

    assert.equal(P10_FIELD_EXCEPTION_CATEGORIES.length, 8);
    assert.deepEqual(P10_FIELD_EXCEPTION_STATUSES, [
      'OPEN',
      'UNDER_REVIEW',
      'RESOLVED',
      'REJECTED',
      'REOPENED',
    ]);
    assert.deepEqual(P10_FIELD_EXCEPTION_TRANSITIONS.OPEN, ['UNDER_REVIEW', 'REJECTED']);
    assert.deepEqual(P10_RECONCILIATION_TRANSITIONS.PROPOSED, ['VALIDATED', 'REJECTED']);

    const { publication, visit } = makeContext();
    const created = createFieldExceptionRecord(makeExceptionInput(publication, visit));
    assert.equal(created.ok, true);
    assert.equal(created.value.status, 'OPEN');
    assert.equal(created.value.concludesFraudOrMisconduct, false);
    assert.equal(created.value.autoResolved, false);
    assert.equal(created.value.assertsUnsupportedFacts, false);
    assert.equal(created.value.history.length, 1);
    assert.equal(validateFieldExceptionRecord(created.value, TENANT_A).ok, true);
    assert.equal(
      computeFieldExceptionFingerprint(created.value),
      computeFieldExceptionFingerprint({ ...created.value }),
    );

    // Silent direct closure OPEN -> RESOLVED blocked
    const directClose = transitionFieldException({
      exception: created.value,
      newExceptionVersionId: asP10FieldExceptionVersionId('fexv_0001_v2'),
      historyEntryId: asP10ExceptionHistoryEntryId('fxhe_0002'),
      targetStatus: 'RESOLVED',
      expectedAggregateVersion: 1,
      expectedVersionToken: created.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a4000002'),
      recordedAtUtc: T_REV,
      reasonCode: 'CLOSE',
      reason: 'Trying to skip review',
      sourceRef: 'sup-01',
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(directClose.ok, false);
    assert.ok(directClose.errors.some((e) => e.code === P10FieldExceptionErrorCode.InvalidTransition));

    // Lifecycle: OPEN -> UNDER_REVIEW -> RESOLVED -> REOPENED
    const reviewing = transitionFieldException({
      exception: created.value,
      newExceptionVersionId: asP10FieldExceptionVersionId('fexv_0001_v2'),
      historyEntryId: asP10ExceptionHistoryEntryId('fxhe_0002'),
      targetStatus: 'UNDER_REVIEW',
      expectedAggregateVersion: 1,
      expectedVersionToken: created.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a4000002'),
      recordedAtUtc: T_REV,
      reasonCode: null,
      reason: null,
      sourceRef: 'sup-review-01',
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(reviewing.ok, true);

    const resolvedNoReason = transitionFieldException({
      exception: reviewing.value,
      newExceptionVersionId: asP10FieldExceptionVersionId('fexv_0001_v3'),
      historyEntryId: asP10ExceptionHistoryEntryId('fxhe_0003'),
      targetStatus: 'RESOLVED',
      expectedAggregateVersion: 2,
      expectedVersionToken: reviewing.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:a4000003'),
      recordedAtUtc: T_RES,
      reasonCode: 'OK',
      reason: null,
      sourceRef: 'sup-resolve-01',
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(resolvedNoReason.ok, false);
    assert.ok(
      resolvedNoReason.errors.some((e) => e.code === P10FieldExceptionErrorCode.MissingReason),
    );

    const resolved = transitionFieldException({
      exception: reviewing.value,
      newExceptionVersionId: asP10FieldExceptionVersionId('fexv_0001_v3'),
      historyEntryId: asP10ExceptionHistoryEntryId('fxhe_0003'),
      targetStatus: 'RESOLVED',
      expectedAggregateVersion: 2,
      expectedVersionToken: reviewing.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:a4000003'),
      recordedAtUtc: T_RES,
      reasonCode: 'CONFIRMED_LANDMARK',
      reason: 'Customer relocated entrance; pin correction requested separately',
      sourceRef: 'sup-resolve-01',
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.value.closedAtUtc, T_RES);

    const reopened = transitionFieldException({
      exception: resolved.value,
      newExceptionVersionId: asP10FieldExceptionVersionId('fexv_0001_v4'),
      historyEntryId: asP10ExceptionHistoryEntryId('fxhe_0004'),
      targetStatus: 'REOPENED',
      expectedAggregateVersion: 3,
      expectedVersionToken: resolved.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v4:a4000004'),
      recordedAtUtc: T_REOPEN,
      reasonCode: 'NEW_EVIDENCE',
      reason: 'Secondary offline event surfaced conflicting timestamp',
      sourceRef: 'sup-reopen-01',
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(reopened.ok, true);
    assert.equal(reopened.value.closedAtUtc, null);
    assert.equal(
      validateFieldExceptionVersionChain(
        [created.value, reviewing.value, resolved.value, reopened.value],
        TENANT_A,
      ).ok,
      true,
    );

    // Reconciliation case & proposal workflow
    const recCase = createReconciliationCase({
      caseId: asP10ReconciliationCaseId('rccs_0001'),
      exception: created.value,
      originalFactSummary: 'GNSS arrival fix 140m north of customer pin',
      conflictingEvidenceRefs: ['gpse_0001', 'gpse_0002'],
      createdAtUtc: T_REV,
      concurrency: {
        schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
        aggregateVersion: 1,
        versionToken: asP10VersionToken('v1:a5000001'),
        updatedAtUtc: T_REV,
        updatedByActorId: ACTOR_SUP,
        actorKind: ActorKind.HumanUser,
      },
      trace: created.value.trace,
    });
    assert.equal(recCase.ok, true);
    assert.equal(recCase.value.preservesOriginalFacts, true);
    assert.equal(recCase.value.preservesConflictingEvidence, true);
    assert.equal(recCase.value.autoOverwritesAuthoritativeRecords, false);

    const proposal: P10ReconciliationProposal = {
      proposalId: asP10ReconciliationProposalId('rcpr_0001'),
      caseId: recCase.value.caseId,
      exceptionId: created.value.exceptionId,
      tenantId: TENANT_A,
      status: 'PROPOSED',
      proposedOutcome: 'Annotate entrance shift; retain original GNSS fix',
      manualResolutionRef: null,
      supportingEvidenceRefs: ['gpse_0001', 'photo-ref-01'],
      preservesOriginalFacts: true,
      preservesConflictingEvidence: true,
      autoOverwritesAuthoritativeRecords: false,
      concludesFraudOrMisconduct: false,
      proposedAtUtc: T_REV,
      updatedAtUtc: T_REV,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
      reason: 'Field entrance verified by supervisor',
    };

    // PROPOSED -> ACCEPTED direct jump blocked
    const skipVal = transitionReconciliationProposal({
      proposal,
      targetStatus: 'ACCEPTED',
      expectedTenantId: TENANT_A,
      updatedAtUtc: T_RES,
      manualResolutionRef: 'man-res-01',
      reason: null,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(skipVal.ok, false);
    assert.ok(
      skipVal.errors.some(
        (e) => e.code === P10FieldExceptionErrorCode.InvalidReconciliationTransition,
      ),
    );

    const validatedProp = transitionReconciliationProposal({
      proposal,
      targetStatus: 'VALIDATED',
      expectedTenantId: TENANT_A,
      updatedAtUtc: T_RES,
      reason: null,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(validatedProp.ok, true);

    // ACCEPTED without manualResolutionRef blocked
    const noManualRef = transitionReconciliationProposal({
      proposal: validatedProp.value,
      targetStatus: 'ACCEPTED',
      expectedTenantId: TENANT_A,
      updatedAtUtc: T_REOPEN,
      reason: null,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(noManualRef.ok, false);
    assert.ok(
      noManualRef.errors.some(
        (e) => e.code === P10FieldExceptionErrorCode.MissingManualResolutionRef,
      ),
    );

    // AI actor acceptance blocked
    const aiAccept = transitionReconciliationProposal({
      proposal: validatedProp.value,
      targetStatus: 'ACCEPTED',
      expectedTenantId: TENANT_A,
      updatedAtUtc: T_REOPEN,
      manualResolutionRef: 'man-res-01',
      reason: null,
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
    });
    assert.equal(aiAccept.ok, false);
    assert.ok(
      aiAccept.errors.some((e) => e.code === P10FieldExceptionErrorCode.AiActorForbidden),
    );

    const acceptedProp = transitionReconciliationProposal({
      proposal: validatedProp.value,
      targetStatus: 'ACCEPTED',
      expectedTenantId: TENANT_A,
      updatedAtUtc: T_REOPEN,
      manualResolutionRef: 'man-res-01',
      reason: 'Accepted with supervisor sign-off',
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(acceptedProp.ok, true);
    assert.equal(acceptedProp.value.autoOverwritesAuthoritativeRecords, false);
  });

  it('detects duplicates, offline retries, conflicts, and validates P10.11–P10.16 cross-domain consistency', () => {
    const { publication, visit } = makeContext();
    const base = createFieldExceptionRecord(makeExceptionInput(publication, visit));
    assert.equal(base.ok, true);

    // UNIQUE
    const uniqCheck = checkExceptionDuplicateOrConflict(base.value, [], TENANT_A);
    assert.equal(uniqCheck.ok, true);
    assert.equal(uniqCheck.value.outcome, 'UNIQUE');

    // OFFLINE_RETRY_CORRELATED (same fingerprint + same offlineEventId / correlationId)
    const retryCheck = checkExceptionDuplicateOrConflict(base.value, [base.value], TENANT_A);
    assert.equal(retryCheck.ok, true);
    assert.equal(retryCheck.value.outcome, 'OFFLINE_RETRY_CORRELATED');

    // EXACT_DUPLICATE_FINGERPRINT (same fingerprint, distinct offlineEventId=null & correlationId)
    const noOfflineIn = makeExceptionInput(publication, visit, {
      exceptionId: asP10FieldExceptionId('fexc_0002'),
      refs: { ...base.value.refs, offlineEventId: null },
      trace: {
        correlationId: asP10CorrelationId('corr_fexc_0002'),
        causationId: asP10CausationId('caus_fexc_0002'),
        idempotencyKey: asP10IdempotencyKey('idem_fexc_0002'),
      },
    });
    const exNoOff1 = createFieldExceptionRecord(noOfflineIn);
    const exNoOff2 = createFieldExceptionRecord({
      ...noOfflineIn,
      exceptionId: asP10FieldExceptionId('fexc_0003'),
      trace: {
        correlationId: asP10CorrelationId('corr_fexc_0003'),
        causationId: asP10CausationId('caus_fexc_0003'),
        idempotencyKey: asP10IdempotencyKey('idem_fexc_0003'),
      },
    });
    assert.equal(exNoOff1.ok, true);
    assert.equal(exNoOff2.ok, true);
    const exactDup = checkExceptionDuplicateOrConflict(exNoOff2.value, [exNoOff1.value], TENANT_A);
    assert.equal(exactDup.ok, true);
    assert.equal(exactDup.value.outcome, 'EXACT_DUPLICATE_FINGERPRINT');

    // CONFLICTING_EVIDENCE_SAME_SUBJECT (same visit + category, different sourceEvidenceRefs -> different fingerprint)
    const altEv = createFieldExceptionRecord(
      makeExceptionInput(publication, visit, {
        exceptionId: asP10FieldExceptionId('fexc_0004'),
        refs: { ...base.value.refs, sourceEvidenceRefs: ['gpse_0099'] },
      }),
    );
    assert.equal(altEv.ok, true);
    const conflictRes = checkExceptionDuplicateOrConflict(altEv.value, [base.value], TENANT_A);
    assert.equal(conflictRes.ok, true);
    assert.equal(conflictRes.value.outcome, 'CONFLICTING_EVIDENCE_SAME_SUBJECT');

    // Cross-domain consistency against real P10.12–P10.16 objects
    const gps = createGpsEvidenceRecord({
      evidenceId: asP10GpsEvidenceId('gpse_0001'),
      evidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v1'),
      initialHistoryEntryId: asP10GpsVerificationHistoryEntryId('gpvh_0001'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      visit,
      customerRef: visit.customerRef,
      evidenceType: 'ARRIVAL_FIX',
      availability: 'PRESENT',
      crs: P10_GPS_SUPPORTED_CRS,
      coordinates: {
        longitude: 74.3587,
        latitude: 31.5204,
        altitudeMeters: null,
        horizontalAccuracyMeters: 5,
      },
      capturedAtUtc: T_DET,
      recordedAtUtc: T_DET,
      provenance: {
        sourceKind: 'device_gnss',
        sourceRef: 'gnss-01',
        deviceRef: 'handset-01',
        providerNote: null,
        isMockLocationFlagged: false,
      },
      actorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
      concurrency: {
        schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
        aggregateVersion: 1,
        versionToken: asP10VersionToken('v1:a3000001'),
        updatedAtUtc: T_DET,
        updatedByActorId: ACTOR_EMP,
        actorKind: ActorKind.HumanUser,
      },
      trace: null,
    });
    assert.equal(gps.ok, true);

    const offlineBase: Omit<P10OfflineFieldEvent, 'payloadFingerprint'> = {
      contractVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
      schemaVersion: P10_OFFLINE_SYNC_CONTRACT_VERSION,
      eventId: asP10OfflineEventId('oevt_0001'),
      idempotencyKey: asP10IdempotencyKey('idem_oevt_0001'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      eventType: 'GPS_EVIDENCE_SUBMITTED',
      clientSequenceNumber: 1,
      expectedVisitAggregateVersion: 1,
      expectedVisitVersionToken: visit.concurrency.versionToken,
      refs: {
        publicationId: publication.publicationId,
        publicationVersionId: publication.publicationVersionId,
        visitId: visit.visitId,
        visitVersionId: visit.visitVersionId,
        visitEventId: null,
        targetVisitStatus: null,
        gpsEvidenceId: gps.value.evidenceId,
        gpsEvidenceVersionId: gps.value.evidenceVersionId,
        customerRef: visit.customerRef,
        employeeRef: visit.employeeRef,
      },
      payloadSummary: 'Arrival GNSS fix',
      eventOccurredAtUtc: T_DET,
      capturedAtUtc: T_DET,
      ingestedAtUtc: null,
      deviceProvenance: {
        deviceRef: 'handset-01',
        sessionRef: null,
        appVersion: '2.4.0',
        sourceKind: 'mobile_client',
      },
      actorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
      trace: base.value.trace,
      preservesOriginalPayload: true,
      claimsDurableStorage: false,
    };
    const offlineEvent: P10OfflineFieldEvent = {
      ...offlineBase,
      payloadFingerprint: computeOfflineEventPayloadFingerprint(offlineBase),
    };

    const routeBase: Omit<P10RouteIntelligenceRequest, 'requestFingerprint'> = {
      contractVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
      requestId: asP10RouteRequestId('rreq_0001'),
      tenantId: TENANT_A,
      tenantSource: 'auth_token',
      publicationId: publication.publicationId,
      publicationVersionId: publication.publicationVersionId,
      planId: publication.planId,
      originalPlanVersionId: publication.originalPlanVersionId,
      expectedStopOrder: [publication.stops[0].stopId],
      waypoints: [
        {
          role: 'ORIGIN',
          stopId: null,
          sequencePosition: null,
          customerRef: null,
          crs: P10_ROUTE_SUPPORTED_CRS,
          longitude: 74.35,
          latitude: 31.51,
          coordinateSource: 'DEPOT_REFERENCE',
          provenanceRef: 'depot-01',
        },
        {
          role: 'STOP',
          stopId: publication.stops[0].stopId,
          sequencePosition: 1,
          customerRef: visit.customerRef,
          crs: P10_ROUTE_SUPPORTED_CRS,
          longitude: 74.3587,
          latitude: 31.5204,
          coordinateSource: 'CUSTOMER_VERIFIED_LOCATION',
          provenanceRef: 'cloc-01',
        },
      ],
      travelMode: 'DRIVING',
      departure: {
        departureAtUtc: T_DET,
        timezone: TZ_UTC,
        trafficAssumption: 'UNKNOWN_UNSPECIFIED',
        isLiveTrafficData: false,
      },
      requestedDistanceUnit: 'METERS',
      requestedDurationUnit: 'SECONDS',
      requestedAtUtc: T_DET,
      actorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      trace: base.value.trace,
      silentlyReordersPublishedStops: false,
    };
    const routeRequest: P10RouteIntelligenceRequest = {
      ...routeBase,
      requestFingerprint: computeRouteRequestFingerprint(routeBase),
    };

    assert.equal(
      validateExceptionCrossDomainConsistency(base.value, {
        publication,
        visit,
        gpsEvidence: gps.value,
        offlineEvent,
        routeRequest,
      }).ok,
      true,
    );

    // Mismatched publication rejected
    const badPubCheck = validateExceptionCrossDomainConsistency(base.value, {
      publication: { ...publication, publicationId: asP10PublishedPlanId('ppln_other_99') },
    });
    assert.equal(badPubCheck.ok, false);
    assert.ok(
      badPubCheck.errors.some((e) => e.code === P10FieldExceptionErrorCode.CrossDomainMismatch),
    );

    // Asserting MISSED_PLANNED_STOP against a COMPLETED visit rejected
    const arr = applyFieldVisitTransition({
      visit,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v2'),
      eventId: asP10VisitEventId('fvev_0002'),
      targetStatus: 'ARRIVAL_RECORDED',
      expectedAggregateVersion: 1,
      expectedVersionToken: visit.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a2000002'),
      eventOccurredAtUtc: T_DET,
      recordedAtUtc: T_DET,
      reasonCode: null,
      reason: null,
      sourceRef: 'v-arr',
      actorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(arr.ok, true);
    const inProg = applyFieldVisitTransition({
      visit: arr.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v3'),
      eventId: asP10VisitEventId('fvev_0003'),
      targetStatus: 'IN_PROGRESS',
      expectedAggregateVersion: 2,
      expectedVersionToken: arr.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:a2000003'),
      eventOccurredAtUtc: T_REC,
      recordedAtUtc: T_REC,
      reasonCode: null,
      reason: null,
      sourceRef: 'v-prog',
      actorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(inProg.ok, true);
    const out = applyFieldVisitTransition({
      visit: inProg.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v4'),
      eventId: asP10VisitEventId('fvev_0004'),
      targetStatus: 'OUTCOME_RECORDED',
      expectedAggregateVersion: 3,
      expectedVersionToken: inProg.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v4:a2000004'),
      eventOccurredAtUtc: T_REV,
      recordedAtUtc: T_REV,
      reasonCode: null,
      reason: null,
      sourceRef: 'v-out',
      actorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
      outcome: {
        outcomeId: asP10VisitOutcomeId('fvot_0001'),
        category: 'SERVICED_ORDER_PLACED',
        impliesOrderPlaced: true,
        externalOrderRef: 'p6_ord_0001',
        reasonCode: null,
        notes: 'Order taken',
        sourceRef: 'v-out-ev-01',
        recordedAtUtc: T_REV,
        recordedByActorId: ACTOR_EMP,
        actorKind: ActorKind.HumanUser,
        createsP6Order: false,
        createsP9Transaction: false,
      },
    });
    assert.equal(out.ok, true);
    const done = applyFieldVisitTransition({
      visit: out.value,
      newVisitVersionId: asP10FieldVisitVersionId('fvsv_0001_v5'),
      eventId: asP10VisitEventId('fvev_0005'),
      targetStatus: 'COMPLETED',
      expectedAggregateVersion: 4,
      expectedVersionToken: out.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v5:a2000005'),
      eventOccurredAtUtc: T_RES,
      recordedAtUtc: T_RES,
      reasonCode: null,
      reason: null,
      sourceRef: 'v-done',
      actorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(done.ok, true);

    const missedEx = createFieldExceptionRecord(
      makeExceptionInput(publication, visit, {
        exceptionId: asP10FieldExceptionId('fexc_miss_1'),
        category: 'MISSED_PLANNED_STOP',
      }),
    );
    assert.equal(missedEx.ok, true);
    const contraVisit = validateExceptionCrossDomainConsistency(missedEx.value, {
      visit: done.value,
    });
    assert.equal(contraVisit.ok, false);
    assert.ok(
      contraVisit.errors.some((e) => e.code === P10FieldExceptionErrorCode.UnsupportedFactAssertion),
    );
  });

  it('rejects invalid categories, unsupported facts, historical mutation, stale concurrency, hostile inputs, purity violations, and barrel leaks', () => {
    const { publication, visit } = makeContext();

    // Missing note for OTHER_OPERATIONAL_EXCEPTION, empty sourceEvidenceRefs, cross-tenant nested ref, AI actor
    const badCreate = createFieldExceptionRecord(
      makeExceptionInput(publication, visit, {
        category: 'OTHER_OPERATIONAL_EXCEPTION',
        otherClassificationNote: null,
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
        detectedAtUtc: T_REC,
        recordedAtUtc: T_DET,
        refs: {
          ...makeExceptionInput(publication, visit).refs,
          customerRef: makeCustomerRef('cust_1001', TENANT_B),
          employeeRef: makeEmployeeRef(TENANT_B),
          sourceEvidenceRefs: [],
          visitId: null,
          plannedVsActualBasis: 'ACTUAL_VISIT_EVIDENCE',
        },
      }),
    );
    assert.equal(badCreate.ok, false);
    const cCodes = new Set(badCreate.errors.map((e) => e.code));
    assert.ok(cCodes.has(P10FieldExceptionErrorCode.MissingClassificationNote));
    assert.ok(cCodes.has(P10FieldExceptionErrorCode.AiActorForbidden));
    assert.ok(cCodes.has(P10FieldExceptionErrorCode.TimestampContradiction));
    assert.ok(cCodes.has(P10FieldExceptionErrorCode.CrossTenantReference));
    assert.ok(cCodes.has(P10FieldExceptionErrorCode.UnsupportedFactAssertion));

    // Tampered fraud flag & separately tampered fingerprint
    const valid = createFieldExceptionRecord(makeExceptionInput(publication, visit));
    assert.equal(valid.ok, true);
    const fraudFlag = validateFieldExceptionRecord(
      { ...valid.value, concludesFraudOrMisconduct: true },
      TENANT_A,
    );
    assert.equal(fraudFlag.ok, false);
    assert.ok(
      fraudFlag.errors.some((e) => e.code === P10FieldExceptionErrorCode.AuthorityBoundaryViolation),
    );
    const badFp = validateFieldExceptionRecord(
      { ...valid.value, fingerprint: asP10ExceptionFingerprint('fxfp_0123456789abcdef') },
      TENANT_A,
    );
    assert.equal(badFp.ok, false);
    assert.ok(
      badFp.errors.some((e) => e.code === P10FieldExceptionErrorCode.FingerprintMismatch),
    );

    // Stale concurrency on transition
    const stale = transitionFieldException({
      exception: valid.value,
      newExceptionVersionId: asP10FieldExceptionVersionId('fexv_0001_v2'),
      historyEntryId: asP10ExceptionHistoryEntryId('fxhe_0002'),
      targetStatus: 'UNDER_REVIEW',
      expectedAggregateVersion: 99,
      expectedVersionToken: asP10VersionToken('v99:deadbeef'),
      newVersionToken: asP10VersionToken('v2:a4000002'),
      recordedAtUtc: T_REV,
      reasonCode: null,
      reason: null,
      sourceRef: 'sup-01',
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(stale.ok, false);
    assert.ok(stale.errors.some((e) => e.code === P10FieldExceptionErrorCode.StaleConcurrency));

    // Historical mutation in version chain
    const v2 = transitionFieldException({
      exception: valid.value,
      newExceptionVersionId: asP10FieldExceptionVersionId('fexv_0001_v2'),
      historyEntryId: asP10ExceptionHistoryEntryId('fxhe_0002'),
      targetStatus: 'UNDER_REVIEW',
      expectedAggregateVersion: 1,
      expectedVersionToken: valid.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a4000002'),
      recordedAtUtc: T_REV,
      reasonCode: null,
      reason: null,
      sourceRef: 'sup-01',
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    });
    assert.equal(v2.ok, true);
    const mutatedV2: P10FieldExceptionRecord = {
      ...v2.value,
      category: 'MISSED_PLANNED_STOP',
      fingerprint: computeFieldExceptionFingerprint({
        ...v2.value,
        category: 'MISSED_PLANNED_STOP',
      }),
    };
    const badChain = validateFieldExceptionVersionChain([valid.value, mutatedV2], TENANT_A);
    assert.equal(badChain.ok, false);
    assert.ok(
      badChain.errors.some(
        (e) => e.code === P10FieldExceptionErrorCode.HistoricalMutationForbidden,
      ),
    );

    // Hostile inputs: own __proto__, non-executing getter trap, circular ref, symbol key
    const protoHostile: Record<string, unknown> = { ...valid.value };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(
      validateFieldExceptionRecord(protoHostile, TENANT_A).errors.some(
        (e) => e.code === P10FieldExceptionErrorCode.HostileInput,
      ),
      true,
    );

    let getterExecuted = false;
    const getterHostile: Record<string, unknown> = { ...valid.value };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterExecuted = true;
        return 'boom';
      },
      enumerable: true,
    });
    assert.equal(validateFieldExceptionRecord(getterHostile, TENANT_A).ok, false);
    assert.equal(getterExecuted, false);

    const circHostile: Record<string, unknown> = { ...valid.value };
    circHostile.self = circHostile;
    assert.equal(
      validateFieldExceptionRecord(circHostile, TENANT_A).errors.some(
        (e) => e.code === P10FieldExceptionErrorCode.HostileInput,
      ),
      true,
    );

    const symHostile: Record<PropertyKey, unknown> = { ...valid.value, [Symbol('evil')]: 1 };
    assert.equal(
      validateFieldExceptionRecord(symHostile, TENANT_A).errors.some(
        (e) => e.code === P10FieldExceptionErrorCode.HostileInput,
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
      'src/shared/fieldExceptionContracts.ts',
      'src/shared/fieldExceptionValidators.ts',
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbidden) {
        assert.equal(code.includes(pat), false, `Purity violation in ${filePath}: '${pat}'`);
      }
    }

    // Barrel isolation
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('fieldException'), false);
    assert.equal(barrel.includes('P10_FIELD_EXCEPTION'), false);
  });
});
