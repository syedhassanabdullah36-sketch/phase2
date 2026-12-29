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
  P10_DISTANCE_UNITS,
  P10_DURATION_UNITS,
  P10_ROUTE_CACHE_FRESHNESS_STATUSES,
  P10_ROUTE_FAILURE_KINDS,
  P10_ROUTE_FEASIBILITY_VERDICTS,
  P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  P10_ROUTE_INTELLIGENCE_NON_CLAIMS,
  P10_ROUTE_SUPPORTED_CRS,
  P10_ROUTE_TRAVEL_MODES,
  P10RouteIntelligenceErrorCode,
  asP10RouteProviderId,
  asP10RouteRequestFingerprint,
  asP10RouteRequestId,
  asP10RouteResponseRefId,
  asP10RouteResultId,
  type P10RouteCacheMetadata,
  type P10RouteIntelligenceRequest,
  type P10RouteIntelligenceResultRecord,
  type P10RouteProviderFailure,
  type P10StopTimeWindow,
} from '../src/shared/routeIntelligenceContracts.ts';
import {
  buildRouteFallbackDecision,
  computeRouteCacheKey,
  computeRouteRequestFingerprint,
  convertDistanceToMeters,
  convertDurationToSeconds,
  evaluateRouteCacheFreshness,
  evaluateRouteFeasibility,
  validateRouteIntelligenceRequest,
  validateRouteIntelligenceResult,
  validateRouteProviderFailure,
} from '../src/shared/routeIntelligenceValidators.ts';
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

const PROV_A = asP10RouteProviderId('rprv_alpha_01');
const PROV_B = asP10RouteProviderId('rprv_beta_01');
const RSP_1 = asP10RouteResponseRefId('rrsp_0001');

const T0 = asP10IsoUtcTimestamp('2026-01-01T00:00:00.000Z');
const T_PLAN = asP10IsoUtcTimestamp('2026-01-18T18:00:00.000Z');
const T_PUB = asP10IsoUtcTimestamp('2026-01-18T19:00:00.000Z');
const T_REQ = asP10IsoUtcTimestamp('2026-01-19T08:00:00.000Z');
const T_DEP = asP10IsoUtcTimestamp('2026-01-19T09:00:00.000Z');
const T_CALC = asP10IsoUtcTimestamp('2026-01-19T08:00:05.000Z');
const T_EXP = asP10IsoUtcTimestamp('2026-01-19T09:00:05.000Z');
const T_AFTER_EXP = asP10IsoUtcTimestamp('2026-01-19T09:05:00.000Z');
const T_BEFORE_CREATE = asP10IsoUtcTimestamp('2026-01-19T07:59:00.000Z');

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
  customerId: string,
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

function makeMembership(
  id: string,
  customerId: string,
  seq: number,
): P10BeatCustomerMembershipRecord {
  return {
    contractVersion: P10_BEAT_MEMBERSHIP_CONTRACT_VERSION,
    membershipId: asP10BeatMembershipId(`bmbr_${id}`),
    membershipVersionId: asP10BeatMembershipVersionId(`bmbv_${id}_v1`),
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
    sequencePosition: seq,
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
      recordId: asP10RecordId(`prec_bmbr_${id}`),
      tenantId: TENANT_A,
      validTime: { validFromUtc: T0, validToUtc: null },
      transactionTime: { recordedAtUtc: T0, supersededAtUtc: null, isCurrentRevision: true },
      revisionNumber: 1,
      supersedesRecordId: null,
    },
    concurrency: {
      schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
      aggregateVersion: 1,
      versionToken: asP10VersionToken(`v1:e000000${seq}`),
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

function makePublishedPlan(): P10PublishedPlanRecord {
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
  const m1 = makeMembership('0001', 'cust_1001', 1);
  const m2 = makeMembership('0002', 'cust_1002', 2);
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
    memberships: [m1, m2],
    stopDurationEstimates: [
      { membershipId: m1.membershipId, plannedServiceMinutes: 20, sourceRef: 'std-svc-01' },
      { membershipId: m2.membershipId, plannedServiceMinutes: 15, sourceRef: 'std-svc-01' },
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
  return pubRes.value;
}

function makeRequest(
  pub: P10PublishedPlanRecord,
  overrides: Partial<P10RouteIntelligenceRequest> = {},
): P10RouteIntelligenceRequest {
  const s1 = pub.stops[0];
  const s2 = pub.stops[1];
  const base: Omit<P10RouteIntelligenceRequest, 'requestFingerprint'> = {
    contractVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
    requestId: asP10RouteRequestId('rreq_0001'),
    tenantId: TENANT_A,
    tenantSource: 'auth_token',
    publicationId: pub.publicationId,
    publicationVersionId: pub.publicationVersionId,
    planId: pub.planId,
    originalPlanVersionId: pub.originalPlanVersionId,
    expectedStopOrder: [s1.stopId, s2.stopId],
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
        provenanceRef: 'depot-main-01',
      },
      {
        role: 'STOP',
        stopId: s1.stopId,
        sequencePosition: s1.sequencePosition,
        customerRef: s1.customerRef,
        crs: P10_ROUTE_SUPPORTED_CRS,
        longitude: 74.3587,
        latitude: 31.5204,
        coordinateSource: 'CUSTOMER_VERIFIED_LOCATION',
        provenanceRef: 'cloc-1001-v1',
      },
      {
        role: 'STOP',
        stopId: s2.stopId,
        sequencePosition: s2.sequencePosition,
        customerRef: s2.customerRef,
        crs: P10_ROUTE_SUPPORTED_CRS,
        longitude: 74.37,
        latitude: 31.53,
        coordinateSource: 'CUSTOMER_VERIFIED_LOCATION',
        provenanceRef: 'cloc-1002-v1',
      },
    ],
    travelMode: 'DRIVING',
    departure: {
      departureAtUtc: T_DEP,
      timezone: TZ_UTC,
      trafficAssumption: 'HISTORICAL_TYPICAL',
      isLiveTrafficData: false,
    },
    requestedDistanceUnit: 'KILOMETERS',
    requestedDurationUnit: 'MINUTES',
    requestedAtUtc: T_REQ,
    actorId: ACTOR_PLANNER,
    actorKind: ActorKind.HumanUser,
    trace: {
      correlationId: asP10CorrelationId('corr_rreq_0001'),
      causationId: asP10CausationId('caus_rreq_0001'),
      idempotencyKey: asP10IdempotencyKey('idem_rreq_0001'),
    },
    silentlyReordersPublishedStops: false,
    ...overrides,
  };
  const requestFingerprint =
    overrides.requestFingerprint ?? computeRouteRequestFingerprint(base);
  return { ...base, requestFingerprint };
}

function makeResult(
  req: P10RouteIntelligenceRequest,
  overrides: Partial<P10RouteIntelligenceResultRecord> = {},
): P10RouteIntelligenceResultRecord {
  const s1 = req.expectedStopOrder[0];
  const s2 = req.expectedStopOrder[1];
  return {
    contractVersion: P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
    resultId: asP10RouteResultId('rres_0001'),
    requestId: req.requestId,
    requestFingerprint: req.requestFingerprint,
    tenantId: req.tenantId,
    publicationId: req.publicationId,
    publicationVersionId: req.publicationVersionId,
    travelMode: req.travelMode,
    provider: {
      providerId: PROV_A,
      providerName: 'ConceptualRouteAdapter',
      providerVersion: '1.2.0',
      adapterKind: 'CONCEPTUAL_ADAPTER',
      isLiveIntegration: false,
      responseRefId: RSP_1,
    },
    calculatedAtUtc: T_CALC,
    orderedStopIds: [s1, s2],
    legs: [
      {
        legIndex: 0,
        fromWaypointIndex: 0,
        toWaypointIndex: 1,
        fromStopId: null,
        toStopId: s1,
        distance: { value: 2.5, unit: 'KILOMETERS' },
        normalizedDistanceMeters: 2500,
        estimatedTravelDuration: { value: 10, unit: 'MINUTES' },
        normalizedEstimatedTravelSeconds: 600,
        durationKind: 'ESTIMATED_TRAVEL',
        actualTravelDurationSeconds: null,
        geometry: {
          type: 'LineString',
          crs: P10_ROUTE_SUPPORTED_CRS,
          coordinates: [
            [74.35, 31.51],
            [74.3587, 31.5204],
          ],
        },
        providerNote: 'Static fixture estimate',
      },
      {
        legIndex: 1,
        fromWaypointIndex: 1,
        toWaypointIndex: 2,
        fromStopId: s1,
        toStopId: s2,
        distance: { value: 1500, unit: 'METERS' },
        normalizedDistanceMeters: 1500,
        estimatedTravelDuration: { value: 300, unit: 'SECONDS' },
        normalizedEstimatedTravelSeconds: 300,
        durationKind: 'ESTIMATED_TRAVEL',
        actualTravelDurationSeconds: 420,
        geometry: null,
        providerNote: null,
      },
    ],
    totalDistanceMeters: 4000,
    totalEstimatedTravelSeconds: 900,
    estimatedTravelDistinctFromActual: true,
    serviceDurationExcludedFromTravel: true,
    impliesLiveProviderData: false,
    silentlyReordersPublishedStops: false,
    claimsActualTravelTime: false,
    trace: req.trace,
    ...overrides,
  };
}

describe('P10.16 — Route Intelligence & Provider Abstraction', () => {
  it('enforces non-claims, unit conversions, valid requests, normalized results, and unavailable-estimate guards', () => {
    assert.equal(
      P10_ROUTE_INTELLIGENCE_NON_CLAIMS.contractVersion,
      P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
    );
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.hostDomainId, DomainId.CoreDistribution);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.isPersisted, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.implementsRealProviderIntegration, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.includesNetworkCalls, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.includesMobileImplementation, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.includesActualCacheOrPersistence, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.inventsTravelEstimates, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.impliesLiveProviderData, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.includesRouteOptimization, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.silentlyReordersPublishedStops, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.modifiesFieldVisitOrGpsLifecycle, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.introducesNewGovernanceSubsystem, false);
    assert.equal(P10_ROUTE_INTELLIGENCE_NON_CLAIMS.startsP1017OrLater, false);

    assert.deepEqual(P10_ROUTE_TRAVEL_MODES, [
      'DRIVING',
      'MOTORCYCLE',
      'BICYCLE',
      'WALKING',
      'VAN_DELIVERY',
    ]);
    assert.deepEqual(P10_DISTANCE_UNITS, ['METERS', 'KILOMETERS']);
    assert.deepEqual(P10_DURATION_UNITS, ['SECONDS', 'MINUTES']);
    assert.deepEqual(P10_ROUTE_CACHE_FRESHNESS_STATUSES, [
      'FRESH',
      'STALE',
      'EXPIRED',
      'INCOMPATIBLE',
    ]);
    assert.deepEqual(P10_ROUTE_FEASIBILITY_VERDICTS, ['FEASIBLE', 'INFEASIBLE', 'UNCERTAIN']);
    assert.ok(P10_ROUTE_FAILURE_KINDS.includes('PROVIDER_TIMEOUT'));

    // Explicit unit conversions
    const dKm = convertDistanceToMeters({ value: 2.5, unit: 'KILOMETERS' });
    assert.equal(dKm.ok, true);
    assert.equal(dKm.value, 2500);
    const tMin = convertDurationToSeconds({ value: 12, unit: 'MINUTES' });
    assert.equal(tMin.ok, true);
    assert.equal(tMin.value, 720);

    // Invalid units & negative/NaN durations/distances
    assert.equal(
      convertDistanceToMeters({ value: 5, unit: 'MILES' }).errors[0].code,
      P10RouteIntelligenceErrorCode.InvalidUnit,
    );
    assert.equal(
      convertDurationToSeconds({ value: -1, unit: 'SECONDS' }).errors[0].code,
      P10RouteIntelligenceErrorCode.NegativeOrInvalidDuration,
    );
    assert.equal(
      convertDistanceToMeters({ value: Number.NaN, unit: 'METERS' }).errors[0].code,
      P10RouteIntelligenceErrorCode.NegativeOrInvalidDistance,
    );
    assert.equal(
      convertDurationToSeconds({ value: 5, unit: 'HOURS' }).errors[0].code,
      P10RouteIntelligenceErrorCode.InvalidUnit,
    );

    const pub = makePublishedPlan();
    const req = makeRequest(pub);
    assert.equal(validateRouteIntelligenceRequest(req, pub, TENANT_A).ok, true);
    assert.equal(
      computeRouteRequestFingerprint(req),
      computeRouteRequestFingerprint({ ...req }),
    );

    const res = makeResult(req);
    assert.equal(validateRouteIntelligenceResult(res, req, TENANT_A).ok, true);

    // Unavailable leg estimate with null total is valid; pretending total is 0 is FORBIDDEN
    const degradedLegs = [
      res.legs[0],
      {
        ...res.legs[1],
        estimatedTravelDuration: null,
        normalizedEstimatedTravelSeconds: null,
      },
    ];
    const validDegraded = validateRouteIntelligenceResult(
      { ...res, legs: degradedLegs, totalEstimatedTravelSeconds: null },
      req,
      TENANT_A,
    );
    assert.equal(validDegraded.ok, true);

    const zeroAsUnavailable = validateRouteIntelligenceResult(
      { ...res, legs: degradedLegs, totalEstimatedTravelSeconds: 0 },
      req,
      TENANT_A,
    );
    assert.equal(zeroAsUnavailable.ok, false);
    assert.ok(
      zeroAsUnavailable.errors.some(
        (e) => e.code === P10RouteIntelligenceErrorCode.UnavailableEstimateAsZeroForbidden,
      ),
    );
  });

  it('evaluates feasibility, cache freshness, and provider failure/fallback without inventing estimates or reordering stops', () => {
    const pub = makePublishedPlan();
    const req = makeRequest(pub);
    const res = makeResult(req);
    const [s1, s2] = req.expectedStopOrder;

    // FEASIBLE: depart 09:00 -> +10m travel = 09:10 arrive s1 -> +20m service = 09:30 -> +5m travel = 09:35 arrive s2 -> +15m service = 09:50
    const windowsFeasible: readonly P10StopTimeWindow[] = [
      {
        stopId: s1,
        earliestStartAtUtc: asP10IsoUtcTimestamp('2026-01-19T09:00:00.000Z'),
        latestEndAtUtc: asP10IsoUtcTimestamp('2026-01-19T10:00:00.000Z'),
        serviceDuration: { value: 20, unit: 'MINUTES' },
        windowSourceRef: 'cust-hrs-1',
      },
      {
        stopId: s2,
        earliestStartAtUtc: asP10IsoUtcTimestamp('2026-01-19T09:30:00.000Z'),
        latestEndAtUtc: asP10IsoUtcTimestamp('2026-01-19T10:30:00.000Z'),
        serviceDuration: { value: 900, unit: 'SECONDS' },
        windowSourceRef: 'cust-hrs-2',
      },
    ];
    const feasOk = evaluateRouteFeasibility(req, res, windowsFeasible);
    assert.equal(feasOk.ok, true);
    assert.equal(feasOk.value.verdict, 'FEASIBLE');
    assert.equal(feasOk.value.totalEstimatedTravelSeconds, 900);
    assert.equal(feasOk.value.totalServiceDurationSeconds, 2100);
    assert.equal(feasOk.value.stopDetails[0].estimatedArrivalAtUtc, '2026-01-19T09:10:00.000Z');
    assert.equal(feasOk.value.stopDetails[0].estimatedDepartureAtUtc, '2026-01-19T09:30:00.000Z');
    assert.equal(feasOk.value.stopDetails[1].estimatedArrivalAtUtc, '2026-01-19T09:35:00.000Z');
    assert.equal(feasOk.value.stopDetails[1].estimatedDepartureAtUtc, '2026-01-19T09:50:00.000Z');
    assert.equal(feasOk.value.preservesPublishedStopOrder, true);
    assert.equal(feasOk.value.silentlyReordersPublishedStops, false);
    assert.equal(feasOk.value.inventsTravelEstimates, false);

    // INFEASIBLE: contradictory time window
    const contradictory = evaluateRouteFeasibility(req, res, [
      {
        ...windowsFeasible[0],
        earliestStartAtUtc: asP10IsoUtcTimestamp('2026-01-19T11:00:00.000Z'),
        latestEndAtUtc: asP10IsoUtcTimestamp('2026-01-19T10:00:00.000Z'),
      },
      windowsFeasible[1],
    ]);
    assert.equal(contradictory.ok, true);
    assert.equal(contradictory.value.verdict, 'INFEASIBLE');
    assert.ok(contradictory.value.reasons.includes('CONTRADICTORY_TIME_WINDOW'));

    // INFEASIBLE: service exceeds window end
    const lateFinish = evaluateRouteFeasibility(req, res, [
      {
        ...windowsFeasible[0],
        latestEndAtUtc: asP10IsoUtcTimestamp('2026-01-19T09:20:00.000Z'),
      },
      windowsFeasible[1],
    ]);
    assert.equal(lateFinish.ok, true);
    assert.equal(lateFinish.value.verdict, 'INFEASIBLE');
    assert.ok(lateFinish.value.reasons.includes('SERVICE_EXCEEDS_WINDOW_END'));

    // UNCERTAIN: route result unavailable (never invents travel estimates or assumes zero)
    const noRoute = evaluateRouteFeasibility(req, null, windowsFeasible);
    assert.equal(noRoute.ok, true);
    assert.equal(noRoute.value.verdict, 'UNCERTAIN');
    assert.equal(noRoute.value.totalEstimatedTravelSeconds, null);
    assert.ok(noRoute.value.reasons.includes('UNAVAILABLE_TRAVEL_ESTIMATE'));

    // UNCERTAIN: missing time window for stop 2
    const missingWin = evaluateRouteFeasibility(req, res, [windowsFeasible[0]]);
    assert.equal(missingWin.ok, true);
    assert.equal(missingWin.value.verdict, 'UNCERTAIN');
    assert.ok(missingWin.value.reasons.includes('MISSING_STOP_TIME_WINDOW'));

    // Cache & freshness metadata
    const cacheKey = computeRouteCacheKey({
      tenantId: TENANT_A,
      publicationId: req.publicationId,
      publicationVersionId: req.publicationVersionId,
      requestFingerprint: req.requestFingerprint,
      travelMode: req.travelMode,
      providerId: PROV_A,
      providerVersion: '1.2.0',
      departureAtUtc: req.departure.departureAtUtc,
    });
    const cacheMeta: P10RouteCacheMetadata = {
      cacheKey,
      tenantId: TENANT_A,
      requestFingerprint: req.requestFingerprint,
      publicationId: req.publicationId,
      publicationVersionId: req.publicationVersionId,
      travelMode: req.travelMode,
      providerId: PROV_A,
      providerVersion: '1.2.0',
      createdAtUtc: T_CALC,
      expiresAtUtc: T_EXP,
      ttlSeconds: 3600,
      isActualCacheImplementation: false,
    };

    const fresh = evaluateRouteCacheFreshness(cacheMeta, req, PROV_A, '1.2.0', T_CALC);
    assert.equal(fresh.ok, true);
    assert.equal(fresh.value.status, 'FRESH');
    assert.equal(fresh.value.isUsableAsCurrent, true);

    const expired = evaluateRouteCacheFreshness(cacheMeta, req, PROV_A, '1.2.0', T_AFTER_EXP);
    assert.equal(expired.ok, true);
    assert.equal(expired.value.status, 'EXPIRED');
    assert.equal(expired.value.isUsableAsCurrent, false);

    const stale = evaluateRouteCacheFreshness(cacheMeta, req, PROV_A, '1.2.0', T_BEFORE_CREATE);
    assert.equal(stale.ok, true);
    assert.equal(stale.value.status, 'STALE');
    assert.equal(stale.value.isUsableAsCurrent, false);

    const incompatProv = evaluateRouteCacheFreshness(cacheMeta, req, PROV_B, '1.2.0', T_CALC);
    assert.equal(incompatProv.ok, true);
    assert.equal(incompatProv.value.status, 'INCOMPATIBLE');
    assert.equal(incompatProv.value.isUsableAsCurrent, false);

    // Invalid cache metadata rejected
    const badCache = evaluateRouteCacheFreshness(
      { ...cacheMeta, isActualCacheImplementation: true as unknown as false },
      req,
      PROV_A,
      '1.2.0',
      T_CALC,
    );
    assert.equal(badCache.ok, false);
    assert.ok(badCache.errors.some((e) => e.code === P10RouteIntelligenceErrorCode.InvalidCacheMetadata));

    // Provider failure & fallback semantics
    const failure: P10RouteProviderFailure = {
      tenantId: TENANT_A,
      requestId: req.requestId,
      failureKind: 'PROVIDER_TIMEOUT',
      providerId: PROV_A,
      providerVersion: '1.2.0',
      responseRefId: null,
      occurredAtUtc: T_CALC,
      reasonCode: 'UPSTREAM_TIMEOUT',
      message: 'Provider did not respond within timeout budget',
      isRetryable: true,
      fallbackEligible: true,
      beatExecutionCanContinue: true,
      treatedAsZeroDuration: false,
      trace: req.trace,
    };
    assert.equal(validateRouteProviderFailure(failure, TENANT_A).ok, true);

    const fbContinue = buildRouteFallbackDecision(req, failure, false);
    assert.equal(fbContinue.ok, true);
    assert.equal(fbContinue.value.fallbackMode, 'CONTINUE_WITHOUT_ROUTE_ESTIMATE');
    assert.equal(fbContinue.value.beatExecutionBlocked, false);
    assert.equal(fbContinue.value.zeroDurationAssumed, false);
    assert.equal(fbContinue.value.inventedEstimateUsed, false);

    const fbAlt = buildRouteFallbackDecision(req, failure, true);
    assert.equal(fbAlt.ok, true);
    assert.equal(fbAlt.value.fallbackMode, 'TRY_ALTERNATE_PROVIDER_REF');

    // Reject failure pretending zero duration
    const badFail = validateRouteProviderFailure(
      { ...failure, treatedAsZeroDuration: true },
      TENANT_A,
    );
    assert.equal(badFail.ok, false);
    assert.ok(
      badFail.errors.some((e) => e.code === P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation),
    );
  });

  it('rejects cross-tenant, bad coords/CRS/mode, plan mismatch, silent stop reordering, invalid responses, hostile inputs, purity violations, and barrel leaks', () => {
    const pub = makePublishedPlan();
    const req = makeRequest(pub);
    const [s1, s2] = req.expectedStopOrder;

    // Multi-error bad request
    const badReq = validateRouteIntelligenceRequest(
      {
        ...req,
        contractVersion: 'p10.99.v1',
        requestId: 'bad_req',
        tenantId: TENANT_B,
        publicationVersionId: asP10PublishedPlanVersionId('pplv_other_v9'),
        travelMode: 'TELEPORT',
        requestedDistanceUnit: 'MILES',
        requestedDurationUnit: 'HOURS',
        actorId: ACTOR_AI,
        actorKind: ActorKind.AiAgent,
        expectedStopOrder: [s2, s1], // silently reordered!
        waypoints: [
          req.waypoints[0],
          {
            ...req.waypoints[2], // swapped!
            crs: 'EPSG:3857',
            longitude: 200,
            latitude: -95,
            customerRef: makeCustomerRef('cust_1002', TENANT_B),
            provenanceRef: '',
          },
          req.waypoints[1],
        ],
        departure: {
          ...req.departure,
          isLiveTrafficData: true,
        },
        silentlyReordersPublishedStops: true,
        requestFingerprint: asP10RouteRequestFingerprint('invalid-fp'),
      },
      pub,
      TENANT_A,
    );
    assert.equal(badReq.ok, false);
    const codes = new Set(badReq.errors.map((e) => e.code));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.UnsupportedContractVersion));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.InvalidIdentifier));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.CrossTenantReference));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.PlanVersionMismatch));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.UnsupportedTravelMode));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.InvalidUnit));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.AiActorForbidden));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.SilentStopReorderForbidden));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.UnsupportedCrs));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.InvalidCoordinates));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.MissingProvenance));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation));
    assert.ok(codes.has(P10RouteIntelligenceErrorCode.RequestFingerprintMismatch));

    // Provider silently reorders stops & returns bad geometry & mismatched conversion
    const res = makeResult(req);
    const badRes = validateRouteIntelligenceResult(
      {
        ...res,
        orderedStopIds: [s2, s1],
        provider: { ...res.provider, isLiveIntegration: true },
        legs: [
          {
            ...res.legs[0],
            normalizedDistanceMeters: 9999,
            geometry: {
              type: 'LineString',
              crs: P10_ROUTE_SUPPORTED_CRS,
              coordinates: [
                [74.35, 31.51],
                [999, 31.52],
              ],
            },
          },
          res.legs[1],
        ],
        impliesLiveProviderData: true,
        claimsActualTravelTime: true,
      },
      req,
      TENANT_A,
    );
    assert.equal(badRes.ok, false);
    const rCodes = new Set(badRes.errors.map((e) => e.code));
    assert.ok(rCodes.has(P10RouteIntelligenceErrorCode.SilentStopReorderForbidden));
    assert.ok(rCodes.has(P10RouteIntelligenceErrorCode.InvalidProviderResponse));
    assert.ok(rCodes.has(P10RouteIntelligenceErrorCode.InvalidGeometry));
    assert.ok(rCodes.has(P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation));

    // Hostile inputs: own __proto__, non-executing getter trap, circular ref, symbol key
    const protoHostile: Record<string, unknown> = { ...req };
    Object.defineProperty(protoHostile, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(
      validateRouteIntelligenceRequest(protoHostile, pub, TENANT_A).errors.some(
        (e) => e.code === P10RouteIntelligenceErrorCode.HostileInput,
      ),
      true,
    );

    let getterExecuted = false;
    const getterHostile: Record<string, unknown> = { ...req };
    Object.defineProperty(getterHostile, 'trap', {
      get() {
        getterExecuted = true;
        return 'boom';
      },
      enumerable: true,
    });
    assert.equal(validateRouteIntelligenceRequest(getterHostile, pub, TENANT_A).ok, false);
    assert.equal(getterExecuted, false);

    const circHostile: Record<string, unknown> = { ...req };
    circHostile.self = circHostile;
    assert.equal(
      validateRouteIntelligenceRequest(circHostile, pub, TENANT_A).errors.some(
        (e) => e.code === P10RouteIntelligenceErrorCode.HostileInput,
      ),
      true,
    );

    const symHostile: Record<PropertyKey, unknown> = { ...req, [Symbol('evil')]: 1 };
    assert.equal(
      validateRouteIntelligenceRequest(symHostile, pub, TENANT_A).errors.some(
        (e) => e.code === P10RouteIntelligenceErrorCode.HostileInput,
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
      'src/shared/routeIntelligenceContracts.ts',
      'src/shared/routeIntelligenceValidators.ts',
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      for (const pat of forbidden) {
        assert.equal(code.includes(pat), false, `Purity violation in ${filePath}: '${pat}'`);
      }
    }

    // Barrel isolation
    const barrel = fs.readFileSync('src/shared/index.ts', 'utf8');
    assert.equal(barrel.includes('routeIntelligence'), false);
    assert.equal(barrel.includes('P10_ROUTE_INTELLIGENCE'), false);
  });
});
