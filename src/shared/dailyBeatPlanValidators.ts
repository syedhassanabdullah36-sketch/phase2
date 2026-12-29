/**
 * P10.11 — Pure, Deterministic Daily Beat Planning Validators & Constructor.
 *
 * DB-agnostic, isomorphic, non-mutating constructor & validators layered on
 * P10.01–P10.10.
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, publication/amendment
 * workflows (P10.12), GPS, route optimization, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  type P10BeatCustomerMembershipRecord,
} from './beatCustomerMembershipContracts.ts';
import {
  validateBeatCustomerMembershipRecord,
} from './beatCustomerMembershipValidators.ts';
import {
  P10_DAILY_PLAN_CONTRACT_VERSION,
  P10_DAILY_PLAN_STATUSES,
  P10_DAILY_PLAN_VERSION_ID_PREFIX,
  P10_MAX_DAILY_PLAN_STOPS,
  P10_MAX_DAILY_PLAN_TEXT_LENGTH,
  P10_MAX_STOP_SERVICE_MINUTES,
  P10_SOURCE_FINGERPRINT_PREFIX,
  P10DailyPlanErrorCode,
  asP10SourceFingerprint,
  type P10DailyBeatPlanRecord,
  type P10DailyBeatStop,
  type P10DailyPlanConstructionInput,
  type P10DailyPlanError,
  type P10DailyPlanInvalidationResult,
  type P10DailyPlanResult,
  type P10SourceFingerprint,
} from './dailyBeatPlanContracts.ts';
import type { P10EffectiveDateWindow, P10IsoDate } from './beatRecurrenceContracts.ts';
import { isoDateToDayNumber, validateGeneratedScheduleOccurrences } from './beatRecurrenceValidators.ts';
import {
  asP10BeatStopId,
  type P10BeatStopId,
} from './fieldSalesFoundationContracts.ts';
import {
  validateP10ConcurrencyMetadata,
  validateP10Identifier,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  asP10WorkforceAssignmentId,
  type P10WorkforceWorkloadEstimate,
} from './workforceCapacityContracts.ts';
import {
  evaluateWorkforceCapacityAllocation,
  validateWorkforceAssignmentRecord,
  validateWorkforceAvailabilitySet,
} from './workforceCapacityValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 10_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const IANA_TZ_REGEX = /^(?:UTC|[A-Z][A-Za-z0-9_+-]+\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)$/;
const FINGERPRINT_REGEX = /^sfp_[a-f0-9]{16}$/;
const VALID_STATUSES: ReadonlySet<string> = new Set(P10_DAILY_PLAN_STATUSES);

function pushError(
  errors: P10DailyPlanError[],
  code: P10DailyPlanErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10DailyPlanError[]): P10DailyPlanResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false as const, errors: Object.freeze([...errors]) });
  }
  const empty: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, errors: empty });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrefixedId(value: unknown, prefix: string): boolean {
  if (typeof value !== 'string' || CONTROL_CHAR_REGEX.test(value) || value.trim() !== value) {
    return false;
  }
  if (!value.startsWith(prefix)) return false;
  return SAFE_ID_BODY_REGEX.test(value.slice(prefix.length));
}

function isSafeText(value: unknown, minLen: number, maxLen: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length >= minLen &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function dateWithinWindow(dayNum: number, win: P10EffectiveDateWindow): boolean {
  const s = isoDateToDayNumber(win.startDate);
  if (s === null || dayNum < s) return false;
  if (win.endDate === null) return true;
  const e = isoDateToDayNumber(win.endDate);
  if (e === null) return false;
  return win.endBoundaryMode === 'INCLUSIVE' ? dayNum <= e : dayNum < e;
}

function scanHostileInput(root: unknown, rootPath: string, errors: P10DailyPlanError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10DailyPlanErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10DailyPlanErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10DailyPlanErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10DailyPlanErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10DailyPlanErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10DailyPlanErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key '${key}'.`,
        );
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        pushError(
          errors,
          P10DailyPlanErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property '${key}' is forbidden.`,
        );
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
    inStack.delete(node);
  }

  visit(root, rootPath, 0);
  return ok;
}

/** Pure isomorphic dual-lane 32-bit FNV-1a hex fingerprint (no Node `crypto`). */
function fnv1aHex64(canonical: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

export function computeDailyPlanSourceFingerprint(
  input: Pick<
    P10DailyPlanConstructionInput,
    | 'tenantId'
    | 'planningDate'
    | 'timezone'
    | 'beat'
    | 'occurrence'
    | 'memberships'
    | 'stopDurationEstimates'
    | 'workforceAssignment'
    | 'capacityProfile'
  >,
): P10SourceFingerprint {
  const durMap = new Map<string, number>();
  for (const d of input.stopDurationEstimates ?? []) {
    durMap.set(d.membershipId, d.plannedServiceMinutes);
  }
  const sortedMemberships = [...input.memberships]
    .sort((a, b) => a.membershipId.localeCompare(b.membershipId))
    .map(
      (m) =>
        `${m.membershipId}:${m.membershipVersionId}:${m.relationshipType}:${m.sequenceMode}:${m.sequencePosition ?? 'none'}:${durMap.get(m.membershipId) ?? 'null'}`,
    )
    .join('|');

  const canonical = [
    P10_DAILY_PLAN_CONTRACT_VERSION,
    input.tenantId,
    input.planningDate,
    input.timezone.timeZoneId,
    String(input.timezone.utcOffsetMinutes),
    input.beat.beatId,
    input.beat.beatVersionId,
    input.beat.concurrency.versionToken,
    input.occurrence.occurrenceId,
    input.occurrence.ruleId,
    input.occurrence.ruleVersionId,
    input.occurrence.calendarId,
    input.occurrence.calendarVersionToken,
    input.workforceAssignment.assignmentId,
    input.workforceAssignment.assignmentVersionId,
    input.workforceAssignment.concurrency.versionToken,
    input.workforceAssignment.employeeRef.actorId,
    input.capacityProfile.capacityProfileId,
    input.capacityProfile.versionToken,
    sortedMemberships,
  ].join('||');

  return asP10SourceFingerprint(`${P10_SOURCE_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`);
}

// ---------------------------------------------------------------------------
// 1. Deterministic Daily Plan Constructor (DRAFT | VALIDATED only)
// ---------------------------------------------------------------------------

export function constructDailyBeatPlan(
  input: P10DailyPlanConstructionInput,
): P10DailyPlanResult<P10DailyBeatPlanRecord> {
  const errors: P10DailyPlanError[] = [];
  if (!scanHostileInput(input, 'planInput', errors)) {
    return finalize(null as unknown as P10DailyBeatPlanRecord, errors);
  }

  const planIdRes = validateP10Identifier(input.planId, 'p10_beat_plan', 'planInput.planId');
  if (!planIdRes.ok) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidIdentifier,
      'planInput.planId',
      planIdRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (!isPrefixedId(input.planVersionId, P10_DAILY_PLAN_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidIdentifier,
      'planInput.planVersionId',
      `planVersionId must start with '${P10_DAILY_PLAN_VERSION_ID_PREFIX}'.`,
    );
  }

  const tRes = validateP10TenantContext({
    tenantId: input.tenantId,
    isolationMode: 'strict_row_scoped',
    source: input.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10DailyPlanErrorCode.FoundationValidationFailed,
      'planInput.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (!isValidIsoDateOnly(input.planningDate)) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidDate,
      'planInput.planningDate',
      'planningDate must be a valid Gregorian ISO date (YYYY-MM-DD).',
    );
  }
  if (
    !IANA_TZ_REGEX.test(input.timezone.timeZoneId) ||
    !Number.isInteger(input.timezone.utcOffsetMinutes) ||
    input.timezone.utcOffsetMinutes < -720 ||
    input.timezone.utcOffsetMinutes > 840 ||
    (input.timezone.timeZoneId === 'UTC' && input.timezone.utcOffsetMinutes !== 0)
  ) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidTimezoneContext,
      'planInput.timezone',
      'Explicit non-ambiguous timezone context is required.',
    );
  }

  if (!VALID_STATUSES.has(input.targetStatus)) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidPlanStatus,
      'planInput.targetStatus',
      "P10.11 supports strictly 'DRAFT' or 'VALIDATED' status only.",
    );
  }
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10DailyPlanErrorCode.AiActorForbidden,
      'planInput.actorKind',
      'AI agents cannot construct daily Beat plans.',
    );
  }
  if (
    !isValidIsoUtcTimestamp(input.createdAtUtc) ||
    !SAFE_ACTOR_REGEX.test(input.createdByActorId) ||
    !isSafeText(input.provenanceSourceRef, 3, P10_MAX_DAILY_PLAN_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10DailyPlanErrorCode.MalformedInput,
      'planInput.createdAtUtc',
      'Explicit createdAtUtc, createdByActorId, and provenanceSourceRef are required.',
    );
  }

  // Beat compatibility
  const { beat, occurrence, tenantId, planningDate, timezone } = input;
  if (beat.tenantId !== tenantId) {
    pushError(
      errors,
      P10DailyPlanErrorCode.CrossTenantReference,
      'planInput.beat.tenantId',
      'Cross-tenant Beat rejected.',
    );
  }
  if (beat.status !== 'PUBLISHED' && beat.status !== 'ACTIVE') {
    pushError(
      errors,
      P10DailyPlanErrorCode.BeatIncompatible,
      'planInput.beat.status',
      `Daily Beat plan requires a PUBLISHED or ACTIVE Beat (received '${beat.status}').`,
    );
  }

  // Recurrence occurrence compatibility
  const occCheck = validateGeneratedScheduleOccurrences([occurrence], tenantId);
  if (!occCheck.ok) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidOccurrence,
      'planInput.occurrence',
      occCheck.errors.map((e) => e.message).join('; '),
    );
  } else {
    if (occurrence.status !== 'SCHEDULED') {
      pushError(
        errors,
        P10DailyPlanErrorCode.InvalidOccurrence,
        'planInput.occurrence.status',
        `Daily plan requires a 'SCHEDULED' recurrence occurrence (received '${occurrence.status}').`,
      );
    }
    if (
      occurrence.beatId !== beat.beatId ||
      occurrence.beatVersionId !== beat.beatVersionId ||
      occurrence.territoryId !== beat.territoryRef.territoryId ||
      occurrence.scheduledDate !== planningDate ||
      occurrence.timeZoneId !== timezone.timeZoneId ||
      occurrence.utcOffsetMinutes !== timezone.utcOffsetMinutes
    ) {
      pushError(
        errors,
        P10DailyPlanErrorCode.InvalidOccurrence,
        'planInput.occurrence',
        'Recurrence occurrence does not match Beat identity/version, planningDate, or timezone.',
      );
    }
  }

  // Duration estimates map
  const durationByMembershipId = new Map<string, number>();
  for (let i = 0; i < (input.stopDurationEstimates ?? []).length; i += 1) {
    const est = input.stopDurationEstimates![i];
    if (
      !Number.isInteger(est.plannedServiceMinutes) ||
      est.plannedServiceMinutes < 0 ||
      est.plannedServiceMinutes > P10_MAX_STOP_SERVICE_MINUTES ||
      !isSafeText(est.sourceRef, 3, P10_MAX_DAILY_PLAN_TEXT_LENGTH)
    ) {
      pushError(
        errors,
        P10DailyPlanErrorCode.InvalidStopDuration,
        `planInput.stopDurationEstimates[${i}]`,
        'Invalid plannedServiceMinutes or missing sourceRef.',
      );
      continue;
    }
    if (durationByMembershipId.has(est.membershipId)) {
      pushError(
        errors,
        P10DailyPlanErrorCode.DuplicateStop,
        `planInput.stopDurationEstimates[${i}].membershipId`,
        `Duplicate duration estimate for membership '${est.membershipId}'.`,
      );
      continue;
    }
    durationByMembershipId.set(est.membershipId, est.plannedServiceMinutes);
  }

  // Customer memberships & stops
  if (input.memberships.length === 0) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidMembership,
      'planInput.memberships',
      'At least one ACTIVE Beat customer membership is required.',
    );
  } else if (input.memberships.length > P10_MAX_DAILY_PLAN_STOPS) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidMembership,
      'planInput.memberships',
      `Daily plan exceeds max stops limit (${P10_MAX_DAILY_PLAN_STOPS}).`,
    );
  }

  const seenMembershipIds = new Set<string>();
  const seenCustomerKeys = new Set<string>();
  const seenSequencePositions = new Set<number>();
  const validMemberships: P10BeatCustomerMembershipRecord[] = [];
  const planDayNum = isoDateToDayNumber(planningDate);

  for (let i = 0; i < input.memberships.length; i += 1) {
    const m = input.memberships[i];
    const mRes = validateBeatCustomerMembershipRecord(m, tenantId, { beat });
    if (!mRes.ok) {
      const hasCross = mRes.errors.some((e) => e.code === 'P10BM_CROSS_TENANT_REFERENCE');
      pushError(
        errors,
        hasCross
          ? P10DailyPlanErrorCode.CrossTenantReference
          : P10DailyPlanErrorCode.InvalidMembership,
        `planInput.memberships[${i}]`,
        mRes.errors.map((e) => e.message).join('; '),
      );
      continue;
    }
    if (m.status !== 'ACTIVE') {
      pushError(
        errors,
        P10DailyPlanErrorCode.InvalidMembership,
        `planInput.memberships[${i}].status`,
        `Only ACTIVE memberships can be planned (received '${m.status}').`,
      );
      continue;
    }
    if (m.beatRef.beatId !== beat.beatId || m.beatRef.beatVersionId !== beat.beatVersionId) {
      pushError(
        errors,
        P10DailyPlanErrorCode.InvalidMembership,
        `planInput.memberships[${i}].beatRef`,
        'Membership does not match target Beat identity/version.',
      );
      continue;
    }
    if (planDayNum !== null) {
      const mFromDay = isoDateToDayNumber(m.biTemporal.validTime.validFromUtc.slice(0, 10));
      const mToDay =
        m.biTemporal.validTime.validToUtc === null
          ? null
          : isoDateToDayNumber(m.biTemporal.validTime.validToUtc.slice(0, 10));
      if (
        mFromDay !== null &&
        (planDayNum < mFromDay || (mToDay !== null && planDayNum >= mToDay))
      ) {
        pushError(
          errors,
          P10DailyPlanErrorCode.InvalidMembership,
          `planInput.memberships[${i}].biTemporal`,
          `Membership '${m.membershipId}' is not effective on planningDate '${planningDate}'.`,
        );
        continue;
      }
    }
    if (seenMembershipIds.has(m.membershipId)) {
      pushError(
        errors,
        P10DailyPlanErrorCode.DuplicateStop,
        `planInput.memberships[${i}].membershipId`,
        `Duplicate membership '${m.membershipId}' in daily plan.`,
      );
      continue;
    }
    const custKey = `${m.customerRef.partyId}:${m.customerRef.customerId}:${m.customerRef.outletId ?? 'none'}`;
    if (seenCustomerKeys.has(custKey)) {
      pushError(
        errors,
        P10DailyPlanErrorCode.DuplicateStop,
        `planInput.memberships[${i}].customerRef`,
        `Duplicate customer stop '${m.customerRef.customerId}' in daily plan.`,
      );
      continue;
    }
    if (m.sequenceMode === 'SEQUENCED') {
      if (
        m.sequencePosition === null ||
        !Number.isInteger(m.sequencePosition) ||
        m.sequencePosition < 1
      ) {
        pushError(
          errors,
          P10DailyPlanErrorCode.InvalidSequencePosition,
          `planInput.memberships[${i}].sequencePosition`,
          'Invalid sequence position for SEQUENCED stop.',
        );
        continue;
      }
      if (seenSequencePositions.has(m.sequencePosition)) {
        pushError(
          errors,
          P10DailyPlanErrorCode.InvalidSequencePosition,
          `planInput.memberships[${i}].sequencePosition`,
          `Duplicate sequencePosition '${m.sequencePosition}' in daily plan.`,
        );
        continue;
      }
      seenSequencePositions.add(m.sequencePosition);
    }

    seenMembershipIds.add(m.membershipId);
    seenCustomerKeys.add(custKey);
    validMemberships.push(m);
  }

  // Workforce assignment & eligibility compatibility
  const wfRes = validateWorkforceAssignmentRecord(input.workforceAssignment, tenantId, {
    beat,
    eligibility: input.eligibility,
    territoryAssignment: input.territoryAssignment,
    asOfDate: planningDate as P10IsoDate,
  });
  if (!wfRes.ok) {
    const hasCross = wfRes.errors.some((e) => e.code === 'P10W_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10DailyPlanErrorCode.CrossTenantReference
        : P10DailyPlanErrorCode.WorkforceIncompatible,
      'planInput.workforceAssignment',
      wfRes.errors.map((e) => e.message).join('; '),
    );
  } else {
    const wa = input.workforceAssignment;
    if (wa.status !== 'ACTIVE') {
      pushError(
        errors,
        P10DailyPlanErrorCode.WorkforceIncompatible,
        'planInput.workforceAssignment.status',
        `Daily plan requires an ACTIVE workforce assignment (received '${wa.status}').`,
      );
    }
    if (wa.territoryRef.territoryId !== beat.territoryRef.territoryId) {
      pushError(
        errors,
        P10DailyPlanErrorCode.WorkforceIncompatible,
        'planInput.workforceAssignment.territoryRef',
        'Workforce assignment territory does not match Beat territory.',
      );
    }
    if (
      wa.assignmentScope === 'BEAT' &&
      (wa.beatRef?.beatId !== beat.beatId || wa.beatRef?.beatVersionId !== beat.beatVersionId)
    ) {
      pushError(
        errors,
        P10DailyPlanErrorCode.WorkforceIncompatible,
        'planInput.workforceAssignment.beatRef',
        'Workforce assignment Beat identity/version does not match Beat.',
      );
    }
    if (planDayNum !== null && !dateWithinWindow(planDayNum, wa.effectiveWindow)) {
      pushError(
        errors,
        P10DailyPlanErrorCode.WorkforceIncompatible,
        'planInput.workforceAssignment.effectiveWindow',
        `Workforce assignment is not effective on planningDate '${planningDate}'.`,
      );
    }
  }

  // Employee availability (fail closed — never silently substitute unavailable employee)
  let availableWorkingMinutes = 0;
  const availRes = validateWorkforceAvailabilitySet(input.availability, tenantId);
  if (!availRes.ok) {
    const hasCross = availRes.errors.some((e) => e.code === 'P10W_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10DailyPlanErrorCode.CrossTenantReference
        : P10DailyPlanErrorCode.EmployeeUnavailable,
      'planInput.availability',
      availRes.errors.map((e) => e.message).join('; '),
    );
  } else {
    const empDayWindows = input.availability.filter(
      (a) =>
        a.employeeRef.actorId === input.workforceAssignment.employeeRef.actorId &&
        a.date === planningDate,
    );
    const hasTimezoneMismatch = empDayWindows.some(
      (a) =>
        a.timezone.timeZoneId !== timezone.timeZoneId ||
        a.timezone.utcOffsetMinutes !== timezone.utcOffsetMinutes,
    );
    if (hasTimezoneMismatch) {
      pushError(
        errors,
        P10DailyPlanErrorCode.InvalidTimezoneContext,
        'planInput.availability',
        'Availability timezone does not match plan timezone.',
      );
    }
    availableWorkingMinutes = empDayWindows
      .filter((a) => a.availabilityKind === 'WORKING')
      .reduce((sum, a) => sum + (a.endMinuteOfDay - a.startMinuteOfDay), 0);
    if (availableWorkingMinutes <= 0) {
      pushError(
        errors,
        P10DailyPlanErrorCode.EmployeeUnavailable,
        'planInput.availability',
        `Employee '${input.workforceAssignment.employeeRef.actorId}' has no WORKING availability on '${planningDate}'.`,
      );
    }
  }

  // Build deterministically ordered stops
  const orderedMemberships = [...validMemberships].sort((a, b) => {
    const aSeq = a.sequenceMode === 'SEQUENCED' && a.sequencePosition !== null;
    const bSeq = b.sequenceMode === 'SEQUENCED' && b.sequencePosition !== null;
    if (aSeq && !bSeq) return -1;
    if (!aSeq && bSeq) return 1;
    if (aSeq && bSeq && a.sequencePosition !== b.sequencePosition) {
      return (a.sequencePosition as number) - (b.sequencePosition as number);
    }
    const cc = a.customerRef.customerId.localeCompare(b.customerRef.customerId);
    if (cc !== 0) return cc;
    return a.membershipId.localeCompare(b.membershipId);
  });

  const stops: P10DailyBeatStop[] = orderedMemberships.map((m) =>
    Object.freeze({
      stopId: asP10BeatStopId(`bstp_${input.planId}_${m.membershipId}`) as P10BeatStopId,
      membershipId: m.membershipId,
      membershipVersionId: m.membershipVersionId,
      beatId: beat.beatId,
      beatVersionId: beat.beatVersionId,
      customerRef: m.customerRef,
      relationshipType: m.relationshipType,
      sequenceMode: m.sequenceMode,
      sequencePosition: m.sequencePosition,
      plannedServiceMinutes: durationByMembershipId.get(m.membershipId) ?? null,
      stopKind: 'PLANNED_STOP' as const,
      impliesActualVisitExecuted: false as const,
    }),
  );

  const totalEstimatedMinutes = stops.reduce(
    (sum, s) => sum + (s.plannedServiceMinutes ?? 0),
    0,
  );

  // Capacity evaluation via P10.10
  const workloadEst: P10WorkforceWorkloadEstimate = {
    assignmentId: asP10WorkforceAssignmentId(input.workforceAssignment.assignmentId),
    tenantId,
    employeeActorId: input.workforceAssignment.employeeRef.actorId,
    date: planningDate,
    estimatedMinutes: totalEstimatedMinutes,
    estimatedStops: stops.length,
    beatId: beat.beatId,
    workClassification: 'ESTIMATED_PLANNED_LOAD',
    impliesCompletedWork: false,
    sourceRef: input.provenanceSourceRef,
  };
  const capRes = evaluateWorkforceCapacityAllocation({
    profile: input.capacityProfile,
    date: planningDate,
    estimates: [workloadEst],
    availability: input.availability,
  });
  if (!capRes.ok) {
    const hasCross = capRes.errors.some((e) => e.code === 'P10W_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10DailyPlanErrorCode.CrossTenantReference
        : P10DailyPlanErrorCode.CapacityOverallocated,
      'planInput.capacityProfile',
      capRes.errors.map((e) => e.message).join('; '),
    );
  }

  // Concurrency & trace checks
  const concRes = validateP10ConcurrencyMetadata(input.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10DailyPlanErrorCode.AiActorForbidden : P10DailyPlanErrorCode.VersionConflict,
      'planInput.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (input.trace !== null) {
    const traceRes = validateP10TraceContext(input.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10DailyPlanErrorCode.FoundationValidationFailed,
        'planInput.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  const fingerprint = computeDailyPlanSourceFingerprint(input);
  const plan: P10DailyBeatPlanRecord = Object.freeze({
    contractVersion: P10_DAILY_PLAN_CONTRACT_VERSION,
    planId: input.planId,
    planVersionId: input.planVersionId,
    tenantId,
    tenantSource: input.tenantSource,
    planningDate,
    timezone,
    employeeRef: input.workforceAssignment.employeeRef,
    sourceRefs: Object.freeze({
      beatId: beat.beatId,
      beatVersionId: beat.beatVersionId,
      beatVersionToken: beat.concurrency.versionToken,
      territoryId: beat.territoryRef.territoryId,
      occurrenceId: occurrence.occurrenceId,
      ruleId: occurrence.ruleId,
      ruleVersionId: occurrence.ruleVersionId,
      calendarId: occurrence.calendarId,
      calendarVersionToken: occurrence.calendarVersionToken,
      workforceAssignmentId: input.workforceAssignment.assignmentId,
      workforceAssignmentVersionId: input.workforceAssignment.assignmentVersionId,
      workforceVersionToken: input.workforceAssignment.concurrency.versionToken,
      capacityProfileId: input.capacityProfile.capacityProfileId,
      capacityProfileVersionToken: input.capacityProfile.versionToken,
      provenanceSourceRef: input.provenanceSourceRef,
    }),
    sourceFingerprint: fingerprint,
    status: input.targetStatus,
    stops: Object.freeze(stops),
    totalPlannedStops: stops.length,
    totalEstimatedMinutes,
    availableWorkingMinutes,
    createdAtUtc: input.createdAtUtc,
    createdByActorId: input.createdByActorId,
    actorKind: input.actorKind,
    concurrency: input.concurrency,
    trace: input.trace,
    impliesActualVisitExecuted: false as const,
    silentlySubstitutesUnavailableEntities: false as const,
    preservesVersionHistory: true as const,
  });

  return finalize(plan, errors);
}

// ---------------------------------------------------------------------------
// 2. Plan Record & Duplicate Plan Set Validators
// ---------------------------------------------------------------------------

export function validateDailyBeatPlanRecord(
  plan: unknown,
  expectedTenantId: string,
): P10DailyPlanResult<P10DailyBeatPlanRecord> {
  const errors: P10DailyPlanError[] = [];
  if (!scanHostileInput(plan, 'plan', errors)) {
    return finalize(null as unknown as P10DailyBeatPlanRecord, errors);
  }
  if (!isRecord(plan)) {
    pushError(errors, P10DailyPlanErrorCode.MalformedInput, 'plan', 'Object required.');
    return finalize(null as unknown as P10DailyBeatPlanRecord, errors);
  }
  if (plan.contractVersion !== P10_DAILY_PLAN_CONTRACT_VERSION) {
    pushError(
      errors,
      P10DailyPlanErrorCode.UnsupportedContractVersion,
      'plan.contractVersion',
      `contractVersion must equal '${P10_DAILY_PLAN_CONTRACT_VERSION}'.`,
    );
  }
  if (plan.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10DailyPlanErrorCode.CrossTenantReference,
      'plan.tenantId',
      'Cross-tenant daily plan rejected.',
    );
  }
  if (typeof plan.status !== 'string' || !VALID_STATUSES.has(plan.status)) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidPlanStatus,
      'plan.status',
      "P10.11 supports strictly 'DRAFT' or 'VALIDATED' status only.",
    );
  }
  if (
    typeof plan.sourceFingerprint !== 'string' ||
    !FINGERPRINT_REGEX.test(plan.sourceFingerprint)
  ) {
    pushError(
      errors,
      P10DailyPlanErrorCode.SourceFingerprintMismatch,
      'plan.sourceFingerprint',
      'Invalid sourceFingerprint format.',
    );
  }
  if (
    plan.impliesActualVisitExecuted !== false ||
    plan.silentlySubstitutesUnavailableEntities !== false ||
    plan.preservesVersionHistory !== true
  ) {
    pushError(
      errors,
      P10DailyPlanErrorCode.AuthorityBoundaryViolation,
      'plan',
      'Plan boundary flags tampered.',
    );
  }
  if (!Array.isArray(plan.stops) || plan.stops.length === 0) {
    pushError(
      errors,
      P10DailyPlanErrorCode.InvalidMembership,
      'plan.stops',
      'Plan must contain at least one planned stop.',
    );
  } else {
    const seenStopIds = new Set<string>();
    const seenSeq = new Set<number>();
    for (let i = 0; i < plan.stops.length; i += 1) {
      const s = plan.stops[i];
      if (!isRecord(s)) {
        pushError(errors, P10DailyPlanErrorCode.DuplicateStop, `plan.stops[${i}]`, 'Object required.');
        continue;
      }
      if (seenStopIds.has(String(s.stopId))) {
        pushError(
          errors,
          P10DailyPlanErrorCode.DuplicateStop,
          `plan.stops[${i}].stopId`,
          `Duplicate stopId '${String(s.stopId)}'.`,
        );
      } else {
        seenStopIds.add(String(s.stopId));
      }
      if (s.stopKind !== 'PLANNED_STOP' || s.impliesActualVisitExecuted !== false) {
        pushError(
          errors,
          P10DailyPlanErrorCode.AuthorityBoundaryViolation,
          `plan.stops[${i}]`,
          'Stop must remain PLANNED_STOP with impliesActualVisitExecuted === false.',
        );
      }
      if (s.sequenceMode === 'SEQUENCED') {
        if (typeof s.sequencePosition !== 'number' || !Number.isInteger(s.sequencePosition)) {
          pushError(
            errors,
            P10DailyPlanErrorCode.InvalidSequencePosition,
            `plan.stops[${i}].sequencePosition`,
            'Invalid sequencePosition.',
          );
        } else if (seenSeq.has(s.sequencePosition)) {
          pushError(
            errors,
            P10DailyPlanErrorCode.InvalidSequencePosition,
            `plan.stops[${i}].sequencePosition`,
            `Duplicate sequencePosition '${s.sequencePosition}'.`,
          );
        } else {
          seenSeq.add(s.sequencePosition);
        }
      }
    }
  }

  return finalize(plan as unknown as P10DailyBeatPlanRecord, errors);
}

export function validateDailyBeatPlanSet(
  plans: readonly P10DailyBeatPlanRecord[],
  expectedTenantId: string,
): P10DailyPlanResult<readonly P10DailyBeatPlanRecord[]> {
  const errors: P10DailyPlanError[] = [];
  const seenVersionIds = new Set<string>();
  const seenBeatDates = new Set<string>();

  for (let i = 0; i < plans.length; i += 1) {
    const p = plans[i];
    const res = validateDailyBeatPlanRecord(p, expectedTenantId);
    if (!res.ok) {
      errors.push(...res.errors);
      continue;
    }
    if (seenVersionIds.has(p.planVersionId)) {
      pushError(
        errors,
        P10DailyPlanErrorCode.DuplicatePlan,
        `plans[${i}].planVersionId`,
        `Duplicate planVersionId '${p.planVersionId}'.`,
      );
    } else {
      seenVersionIds.add(p.planVersionId);
    }
    const key = `${p.tenantId}:${p.planningDate}:${p.sourceRefs.beatId}:${p.sourceRefs.beatVersionId}`;
    if (seenBeatDates.has(key)) {
      pushError(
        errors,
        P10DailyPlanErrorCode.DuplicatePlan,
        `plans[${i}]`,
        `Duplicate daily plan for beat '${p.sourceRefs.beatId}' on '${p.planningDate}'.`,
      );
    } else {
      seenBeatDates.add(key);
    }
  }

  return finalize(plans, errors);
}

// ---------------------------------------------------------------------------
// 3. Deterministic Invalidation Check (VALIDATED -> DRAFT on source drift)
// ---------------------------------------------------------------------------

export function evaluateDailyPlanInvalidation(
  plan: P10DailyBeatPlanRecord,
  currentFingerprint: P10SourceFingerprint,
): P10DailyPlanInvalidationResult {
  const matches = plan.sourceFingerprint === currentFingerprint;
  if (matches) {
    return Object.freeze({
      invalidated: false,
      previousStatus: plan.status,
      nextStatus: plan.status,
      expectedFingerprint: plan.sourceFingerprint,
      currentFingerprint,
      reason: null,
    });
  }
  return Object.freeze({
    invalidated: true,
    previousStatus: plan.status,
    nextStatus: 'DRAFT' as const,
    expectedFingerprint: plan.sourceFingerprint,
    currentFingerprint,
    reason: 'Upstream source input version or fingerprint changed; plan invalidated to DRAFT.',
  });
}
