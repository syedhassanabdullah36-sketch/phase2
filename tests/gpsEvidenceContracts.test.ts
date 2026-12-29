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
import {
  P10_CUSTOMER_GEO_CONTRACT_VERSION,
  asP10CustomerLocationId,
  asP10CustomerLocationVersionId,
  type P10CustomerLocationRecord,
  type P10CustomerReference,
} from '../src/shared/customerGeographyContracts.ts';
import { asP10DailyPlanVersionId } from '../src/shared/dailyBeatPlanContracts.ts';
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
import {
  asP10FieldVisitId,
  asP10FieldVisitVersionId,
  asP10VisitEventId,
  type P10FieldVisitRecord,
} from '../src/shared/fieldVisitContracts.ts';
import { createPlannedFieldVisit } from '../src/shared/fieldVisitValidators.ts';
import {
  P10_GPS_EVIDENCE_CONTRACT_VERSION,
  P10_GPS_EVIDENCE_NON_CLAIMS,
  P10_GPS_SUPPORTED_CRS,
  P10_GPS_VERIFICATION_STATUSES,
  P10_GPS_VERIFICATION_TRANSITIONS,
  P10GpsEvidenceErrorCode,
  asP10GpsEvidenceId,
  asP10GpsEvidenceVersionId,
  asP10GpsVerificationHistoryEntryId,
  type P10CreateGpsEvidenceInput,
  type P10GpsEvidenceRecord,
} from '../src/shared/gpsEvidenceContracts.ts';
import {
  createGpsEvidenceRecord,
  detectConflictingGpsEvidence,
  matchGpsEvidenceToCustomerLocation,
  orderGpsEvidenceDeterministically,
  transitionGpsEvidenceVerification,
  validateGpsEvidenceRecord,
  validateGpsEvidenceSet,
  validateGpsEvidenceVersionChain,
} from '../src/shared/gpsEvidenceValidators.ts';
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
const T_CAP1 = asP10IsoUtcTimestamp('2026-01-19T09:00:00.000Z');
const T_CAP2 = asP10IsoUtcTimestamp('2026-01-19T09:10:00.000Z');
const T_VER = asP10IsoUtcTimestamp('2026-01-19T09:30:00.000Z');
const T_DELAY = asP10IsoUtcTimestamp('2026-01-19T12:00:00.000Z');

const D_START = asP10IsoDate('2026-01-01');
const D_PLAN = asP10IsoDate('2026-01-19');
const D_END = asP10IsoDate('2026-03-31');

const TZ_UTC: P10ScheduleTimezoneContext = {
  timeZoneId: 'UTC',
  utcOffsetMinutes: 0,
  calendarBasis: 'local_calendar_date',
  dstHandling: 'fixed_offset_explicit',
};

function makeEmployeeRef(): P10EmployeeAssignmentSubject {
  return {
    kind: 'EMPLOYEE',
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    actorId: ACTOR_EMP,
    partyId: 'pty_emp_01' as PartyId,
    p11SourceRef: {
      sourceDomain: P10SourceDomain.P11_DownstreamOrPeer,
      sourceEntityType: 'EmployeeRef',
      sourceEntityId: ACTOR_EMP,
      tenantId: TENANT_A,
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

function makeCustomerLocation(
  overrides: Partial<P10CustomerLocationRecord> = {},
): P10CustomerLocationRecord {
  return {
    contractVersion: P10_CUSTOMER_GEO_CONTRACT_VERSION,
    locationId: asP10CustomerLocationId('cloc_1001'),
    locationVersionId: asP10CustomerLocationVersionId('clocv_1001_v1'),
    customerRef: makeCustomerRef('cust_1001'),
    address: {
      line1: 'Main Market Rd',
      line2: null,
      locality: 'Sector A',
      administrativeArea: null,
      postalCode: null,
      countryCode: null,
    },
    normalizedAddress: null,
    addressCompleteness: 'partial',
    locationAvailability: 'present',
    crs: P10_GPS_SUPPORTED_CRS,
    coordinates: {
      longitude: 74.3587,
      latitude: 31.5204,
      altitudeMeters: null,
      horizontalAccuracyMeters: 5,
    },
    provenance: {
      sourceKind: 'field_survey',
      sourceRef: 'survey-001',
      capturedAtUtc: T0,
      capturedByActorId: ACTOR_PLANNER,
      actorKind: ActorKind.HumanUser,
      providerRef: null,
      evidenceNote: null,
    },
    confidence: {
      level: 'high',
      score: 0.95,
      precisionClass: 'rooftop',
      hasConflictingCandidates: false,
      conflictDistanceMeters: null,
      conflictNote: null,
    },
    verificationStatus: 'VERIFIED',
    verificationEvidenceRef: 'ver-ev-001',
    verifiedAtUtc: T0,
    verifiedByActorId: ACTOR_SUP,
    correctionReason: null,
    supersedesLocationVersionId: null,
    biTemporal: {
      recordId: asP10RecordId('prec_cloc_001'),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken('v1:a0000010'),
      updatedAtUtc: T0,
      updatedByActorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    preservesHistoricalVisitEvidence: true,
    coordinatesEstablishIdentity: false,
    ...overrides,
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

function makeEvidenceInput(
  visit: P10FieldVisitRecord,
  overrides: Partial<P10CreateGpsEvidenceInput> = {},
): P10CreateGpsEvidenceInput {
  return {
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
      longitude: 74.35875,
      latitude: 31.52045,
      altitudeMeters: 217,
      horizontalAccuracyMeters: 8,
    },
    capturedAtUtc: T_CAP1,
    recordedAtUtc: T_CAP1,
    provenance: {
      sourceKind: 'device_gnss',
      sourceRef: 'gnss-fix-001',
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
      updatedAtUtc: T_CAP1,
      updatedByActorId: ACTOR_EMP,
      actorKind: ActorKind.HumanUser,
    },
    trace: null,
    ...overrides,
  };
}

describe('P10.14 — GPS Evidence & Verification', () => {
  it('enforces non-claims, valid PRESENT/MISSING evidence, caller-policy matching, and uncertainty handling', () => {
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.contractVersion, P10_GPS_EVIDENCE_CONTRACT_VERSION);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.infersCustomerIdentityFromCoordinates, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.inventsUniversalDistanceThresholds, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.declaresMisconductOrFraud, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.allowsAiOnlyVerificationUpgrade, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.silentlySelectsPreferredConflictWinner, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.includesOfflineSync, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.includesRouteOptimization, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.introducesNewGovernanceSubsystem, false);
    assert.equal(P10_GPS_EVIDENCE_NON_CLAIMS.startsP1015OrLater, false);

    assert.deepEqual(P10_GPS_VERIFICATION_STATUSES, [
      'PENDING',
      'VERIFIED',
      'FAILED',
      'MANUAL_REVIEW_REQUIRED',
    ]);
    assert.deepEqual(P10_GPS_VERIFICATION_TRANSITIONS.FAILED, ['MANUAL_REVIEW_REQUIRED']);

    const visit = makeVisit();
    const evRes = createGpsEvidenceRecord(makeEvidenceInput(visit));
    assert.equal(evRes.ok, true);
    assert.equal(evRes.value.verificationStatus, 'PENDING');
    assert.equal(evRes.value.declaresMisconductOrFraud, false);
    assert.equal(evRes.value.infersCustomerIdentityFromCoordinates, false);
    assert.equal(validateGpsEvidenceRecord(evRes.value, TENANT_A).ok, true);

    // Delayed recording accepted with explicit delayReason
    const delayedRes = createGpsEvidenceRecord(
      makeEvidenceInput(visit, {
        evidenceId: asP10GpsEvidenceId('gpse_0002'),
        evidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0002_v1'),
        recordedAtUtc: T_DELAY,
        delayReason: 'Queued indoors until signal recovered',
      }),
    );
    assert.equal(delayedRes.ok, true);
    assert.equal(delayedRes.value.isDelayedRecording, true);

    // Valid MISSING evidence (distinct from invalid coordinates)
    const missingRes = createGpsEvidenceRecord(
      makeEvidenceInput(visit, {
        evidenceId: asP10GpsEvidenceId('gpse_0003'),
        evidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0003_v1'),
        availability: 'MISSING',
        coordinates: null,
        missingReason: 'No satellite lock inside basement market',
      }),
    );
    assert.equal(missingRes.ok, true);
    assert.equal(missingRes.value.availability, 'MISSING');

    const custLoc = makeCustomerLocation();
    const policy = {
      maxMatchDistanceMeters: 50,
      maxAcceptableAccuracyMeters: 25,
      policySourceRef: 'tenant-gps-policy-v1',
    };

    // MATCHED
    const matched = matchGpsEvidenceToCustomerLocation({
      evidence: evRes.value,
      customerLocation: custLoc,
      distancePolicy: policy,
    });
    assert.equal(matched.ok, true);
    assert.equal(matched.value.verdict, 'MATCHED');
    assert.equal(matched.value.matchReason, 'MATCHED_WITHIN_POLICY');
    assert.equal(matched.value.declaresMisconductOrFraud, false);
    assert.equal(matched.value.usesUniversalThreshold, false);

    // UNCERTAIN due to MISSING evidence
    const missMatch = matchGpsEvidenceToCustomerLocation({
      evidence: missingRes.value,
      customerLocation: custLoc,
      distancePolicy: policy,
    });
    assert.equal(missMatch.ok, true);
    assert.equal(missMatch.value.verdict, 'UNCERTAIN');
    assert.equal(missMatch.value.matchReason, 'MISSING_GPS_EVIDENCE');

    // UNCERTAIN due to unverified customer location
    const unvCust = matchGpsEvidenceToCustomerLocation({
      evidence: evRes.value,
      customerLocation: makeCustomerLocation({ verificationStatus: 'UNVERIFIED' }),
      distancePolicy: policy,
    });
    assert.equal(unvCust.ok, true);
    assert.equal(unvCust.value.verdict, 'UNCERTAIN');
    assert.equal(unvCust.value.matchReason, 'UNVERIFIED_OR_MISSING_CUSTOMER_LOCATION');

    // UNCERTAIN due to insufficient accuracy
    const lowAcc = createGpsEvidenceRecord(
      makeEvidenceInput(visit, {
        evidenceId: asP10GpsEvidenceId('gpse_0004'),
        evidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0004_v1'),
        coordinates: {
          longitude: 74.35875,
          latitude: 31.52045,
          altitudeMeters: null,
          horizontalAccuracyMeters: 120,
        },
      }),
    );
    assert.equal(lowAcc.ok, true);
    const lowAccMatch = matchGpsEvidenceToCustomerLocation({
      evidence: lowAcc.value,
      customerLocation: custLoc,
      distancePolicy: policy,
    });
    assert.equal(lowAccMatch.ok, true);
    assert.equal(lowAccMatch.value.verdict, 'UNCERTAIN');
    assert.equal(lowAccMatch.value.matchReason, 'INSUFFICIENT_ACCURACY');

    // OUTSIDE_POLICY (still declaresMisconductOrFraud: false)
    const farEv = createGpsEvidenceRecord(
      makeEvidenceInput(visit, {
        evidenceId: asP10GpsEvidenceId('gpse_0005'),
        evidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0005_v1'),
        coordinates: {
          longitude: 74.37,
          latitude: 31.53,
          altitudeMeters: null,
          horizontalAccuracyMeters: 10,
        },
      }),
    );
    assert.equal(farEv.ok, true);
    const farMatch = matchGpsEvidenceToCustomerLocation({
      evidence: farEv.value,
      customerLocation: custLoc,
      distancePolicy: policy,
    });
    assert.equal(farMatch.ok, true);
    assert.equal(farMatch.value.verdict, 'OUTSIDE_POLICY');
    assert.equal(farMatch.value.matchReason, 'OUTSIDE_POLICY_RADIUS');
    assert.equal(farMatch.value.declaresMisconductOrFraud, false);

    // UNCERTAIN_BOUNDARY_OVERLAP (distance ~45m, combined uncertainty 10+5=15m, threshold 50m -> [30, 60] straddles 50m)
    const edgeEv = createGpsEvidenceRecord(
      makeEvidenceInput(visit, {
        evidenceId: asP10GpsEvidenceId('gpse_0006'),
        evidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0006_v1'),
        coordinates: {
          longitude: 74.3587,
          latitude: 31.5208, // ~44.5m north
          altitudeMeters: null,
          horizontalAccuracyMeters: 10,
        },
      }),
    );
    assert.equal(edgeEv.ok, true);
    const edgeMatch = matchGpsEvidenceToCustomerLocation({
      evidence: edgeEv.value,
      customerLocation: custLoc,
      distancePolicy: policy,
    });
    assert.equal(edgeMatch.ok, true);
    assert.equal(edgeMatch.value.verdict, 'UNCERTAIN');
    assert.equal(edgeMatch.value.matchReason, 'UNCERTAIN_BOUNDARY_OVERLAP');
  });

  it('rejects cross-tenant, invalid coords/CRS/accuracy, timestamp contradictions, mismatched customer, and unauthorized verification upgrades', () => {
    const visit = makeVisit();

    const badInput = createGpsEvidenceRecord(
      makeEvidenceInput(visit, {
        tenantId: TENANT_B,
        crs: 'EPSG:3857',
        customerRef: makeCustomerRef('cust_wrong'),
        coordinates: {
          longitude: 200,
          latitude: -95,
          altitudeMeters: null,
          horizontalAccuracyMeters: -5,
        },
        capturedAtUtc: T_CAP2,
        recordedAtUtc: T_CAP1, // before capture!
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
      }),
    );
    assert.equal(badInput.ok, false);
    assert.ok(badInput.errors.some((e) => e.code === P10GpsEvidenceErrorCode.CrossTenantReference));
    assert.ok(badInput.errors.some((e) => e.code === P10GpsEvidenceErrorCode.UnsupportedCrs));
    assert.ok(badInput.errors.some((e) => e.code === P10GpsEvidenceErrorCode.InvalidCoordinates));
    assert.ok(badInput.errors.some((e) => e.code === P10GpsEvidenceErrorCode.InvalidAccuracy));
    assert.ok(badInput.errors.some((e) => e.code === P10GpsEvidenceErrorCode.TimestampContradiction));
    assert.ok(badInput.errors.some((e) => e.code === P10GpsEvidenceErrorCode.AiActorForbidden));

    // Delayed recording without delayReason rejected
    const noDelay = createGpsEvidenceRecord(
      makeEvidenceInput(visit, { recordedAtUtc: T_DELAY }),
    );
    assert.equal(noDelay.ok, false);
    assert.ok(noDelay.errors.some((e) => e.code === P10GpsEvidenceErrorCode.MissingDelayReason));

    // Invalid distance policy rejected
    const ev = createGpsEvidenceRecord(makeEvidenceInput(visit));
    assert.equal(ev.ok, true);
    const badPolicy = matchGpsEvidenceToCustomerLocation({
      evidence: ev.value,
      customerLocation: makeCustomerLocation(),
      distancePolicy: { maxMatchDistanceMeters: 0, maxAcceptableAccuracyMeters: -1, policySourceRef: '' },
    });
    assert.equal(badPolicy.ok, false);
    assert.ok(badPolicy.errors.some((e) => e.code === P10GpsEvidenceErrorCode.InvalidDistancePolicy));

    // Verification transitions: PENDING -> FAILED -> reject direct FAILED -> VERIFIED -> allow MANUAL_REVIEW_REQUIRED -> VERIFIED
    const failed = transitionGpsEvidenceVerification({
      evidence: ev.value,
      newEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v2'),
      historyEntryId: asP10GpsVerificationHistoryEntryId('gpvh_0002'),
      targetStatus: 'FAILED',
      expectedAggregateVersion: 1,
      expectedVersionToken: ev.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a3000002'),
      recordedAtUtc: T_VER,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
      reason: 'Coordinates outside customer pin',
      sourceRef: 'sup-audit-01',
    });
    assert.equal(failed.ok, true);

    const illegalDirect = transitionGpsEvidenceVerification({
      evidence: failed.value,
      newEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v3'),
      historyEntryId: asP10GpsVerificationHistoryEntryId('gpvh_0003'),
      targetStatus: 'VERIFIED',
      expectedAggregateVersion: 2,
      expectedVersionToken: failed.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:a3000003'),
      recordedAtUtc: T_DELAY,
      actorId: ACTOR_AI,
      actorKind: ActorKind.AiAgent,
      reason: 'AI trying to auto-verify',
      sourceRef: 'ai-override',
    });
    assert.equal(illegalDirect.ok, false);
    assert.ok(
      illegalDirect.errors.some(
        (e) => e.code === P10GpsEvidenceErrorCode.InvalidVerificationTransition,
      ),
    );
    assert.ok(illegalDirect.errors.some((e) => e.code === P10GpsEvidenceErrorCode.AiActorForbidden));

    const review = transitionGpsEvidenceVerification({
      evidence: failed.value,
      newEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v3'),
      historyEntryId: asP10GpsVerificationHistoryEntryId('gpvh_0003'),
      targetStatus: 'MANUAL_REVIEW_REQUIRED',
      expectedAggregateVersion: 2,
      expectedVersionToken: failed.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v3:a3000003'),
      recordedAtUtc: T_VER,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
      reason: 'Supervisor escalated for secondary review',
      sourceRef: 'sup-audit-02',
    });
    assert.equal(review.ok, true);

    const verified = transitionGpsEvidenceVerification({
      evidence: review.value,
      newEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v4'),
      historyEntryId: asP10GpsVerificationHistoryEntryId('gpvh_0004'),
      targetStatus: 'VERIFIED',
      expectedAggregateVersion: 3,
      expectedVersionToken: review.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v4:a3000004'),
      recordedAtUtc: T_DELAY,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
      reason: 'Confirmed via alternate landmark photo reference',
      sourceRef: 'sup-audit-03',
    });
    assert.equal(verified.ok, true);
    assert.equal(
      validateGpsEvidenceVersionChain([ev.value, failed.value, review.value, verified.value], TENANT_A).ok,
      true,
    );

    // Stale concurrency rejected
    const stale = transitionGpsEvidenceVerification({
      evidence: verified.value,
      newEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v5'),
      historyEntryId: asP10GpsVerificationHistoryEntryId('gpvh_0005'),
      targetStatus: 'MANUAL_REVIEW_REQUIRED',
      expectedAggregateVersion: 1,
      expectedVersionToken: asP10VersionToken('v1:deadbeef'),
      newVersionToken: asP10VersionToken('v5:a3000005'),
      recordedAtUtc: T_DELAY,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
      reason: 'Re-check',
      sourceRef: 'sup-audit-04',
    });
    assert.equal(stale.ok, false);
    assert.ok(stale.errors.some((e) => e.code === P10GpsEvidenceErrorCode.StaleConcurrency));
  });

  it('orders multiple fixes deterministically, detects duplicates/conflicts, rejects historical mutations/hostile inputs, and preserves purity/barrel isolation', () => {
    const visit = makeVisit();
    const evLate = createGpsEvidenceRecord(
      makeEvidenceInput(visit, {
        evidenceId: asP10GpsEvidenceId('gpse_0010'),
        evidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0010_v1'),
        capturedAtUtc: T_CAP2,
        recordedAtUtc: T_CAP2,
        coordinates: {
          longitude: 74.37,
          latitude: 31.53,
          altitudeMeters: null,
          horizontalAccuracyMeters: 10,
        },
        provenance: {
          sourceKind: 'device_gnss',
          sourceRef: 'gnss-fix-010',
          deviceRef: 'handset-01',
          providerNote: null,
          isMockLocationFlagged: false,
        },
      }),
    );
    const evEarly = createGpsEvidenceRecord(makeEvidenceInput(visit));
    assert.equal(evLate.ok, true);
    assert.equal(evEarly.ok, true);

    // Deterministic ordering
    const ordered = orderGpsEvidenceDeterministically([evLate.value, evEarly.value]);
    assert.deepEqual(
      ordered.map((r) => r.evidenceId),
      [evEarly.value.evidenceId, evLate.value.evidenceId],
    );

    // Duplicate evidence submission rejected
    const dupSet = validateGpsEvidenceSet([evEarly.value, evEarly.value], TENANT_A);
    assert.equal(dupSet.ok, false);
    assert.ok(dupSet.errors.some((e) => e.code === P10GpsEvidenceErrorCode.DuplicateEvidence));

    // Conflicting evidence detected without silently picking a winner
    const evEarlyVerified = transitionGpsEvidenceVerification({
      evidence: evEarly.value,
      newEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0001_v2'),
      historyEntryId: asP10GpsVerificationHistoryEntryId('gpvh_0002'),
      targetStatus: 'VERIFIED',
      expectedAggregateVersion: 1,
      expectedVersionToken: evEarly.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:a3000002'),
      recordedAtUtc: T_VER,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
      reason: null,
      sourceRef: 'sup-ok-01',
    });
    const evLateFailed = transitionGpsEvidenceVerification({
      evidence: evLate.value,
      newEvidenceVersionId: asP10GpsEvidenceVersionId('gpsv_0010_v2'),
      historyEntryId: asP10GpsVerificationHistoryEntryId('gpvh_0010_2'),
      targetStatus: 'FAILED',
      expectedAggregateVersion: 1,
      expectedVersionToken: evLate.value.concurrency.versionToken,
      newVersionToken: asP10VersionToken('v2:b3000002'),
      recordedAtUtc: T_VER,
      actorId: ACTOR_SUP,
      actorKind: ActorKind.HumanUser,
      reason: 'Far from customer pin',
      sourceRef: 'sup-fail-01',
    });
    assert.equal(evEarlyVerified.ok, true);
    assert.equal(evLateFailed.ok, true);

    const conflicts = detectConflictingGpsEvidence(
      [evEarlyVerified.value, evLateFailed.value],
      100,
    );
    assert.ok(conflicts.some((c) => c.conflictKind === 'COORDINATE_DISCREPANCY'));
    assert.ok(conflicts.some((c) => c.conflictKind === 'VERIFICATION_STATUS_CONFLICT'));
    assert.ok(conflicts.every((c) => c.silentlyResolved === false));

    // Historical mutation in version chain rejected
    const mutated: P10GpsEvidenceRecord = {
      ...evEarlyVerified.value,
      coordinates: {
        longitude: 75.0,
        latitude: 32.0,
        altitudeMeters: null,
        horizontalAccuracyMeters: 5,
      },
    };
    const badChain = validateGpsEvidenceVersionChain([evEarly.value, mutated], TENANT_A);
    assert.equal(badChain.ok, false);
    assert.ok(
      badChain.errors.some((e) => e.code === P10GpsEvidenceErrorCode.HistoricalMutationForbidden),
    );

    // Hostile inputs: own __proto__, non-executing getter trap, circular ref
    const protoHostile: Record<string, unknown> = { ...evEarly.value };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(
      validateGpsEvidenceRecord(protoHostile, TENANT_A).errors.some(
        (e) => e.code === P10GpsEvidenceErrorCode.HostileInput,
      ),
      true,
    );

    let getterExecuted = false;
    const getterHostile: Record<string, unknown> = { ...evEarly.value };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterExecuted = true;
        return 'boom';
      },
      enumerable: true,
    });
    assert.equal(validateGpsEvidenceRecord(getterHostile, TENANT_A).ok, false);
    assert.equal(getterExecuted, false);

    const circHostile: Record<string, unknown> = { ...evEarly.value };
    circHostile.self = circHostile;
    assert.equal(
      validateGpsEvidenceRecord(circHostile, TENANT_A).errors.some(
        (e) => e.code === P10GpsEvidenceErrorCode.HostileInput,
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
      'src/shared/gpsEvidenceContracts.ts',
      'src/shared/gpsEvidenceValidators.ts',
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbidden) {
        assert.equal(code.includes(pat), false, `Purity violation in ${filePath}: '${pat}'`);
      }
    }

    // Barrel isolation
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('gpsEvidence'), false);
    assert.equal(barrel.includes('P10_GPS_EVIDENCE'), false);
  });
});
