/**
 * P10.09 — Pure, Deterministic Recurrence & Scheduling Engine Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators and bounded schedule
 * generator layered on P10.01–P10.08.
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, hardcoded
 * regional holidays, route optimization, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P10_BEAT_MEMBERSHIP_ID_PREFIX,
  P10_BEAT_MEMBERSHIP_RELATIONSHIP_TYPES,
  type P10BeatCustomerMembershipRecord,
} from './beatCustomerMembershipContracts.ts';
import {
  P10_BEAT_VERSION_ID_PREFIX,
  type P10BeatDefinitionRecord,
} from './beatDefinitionContracts.ts';
import {
  P10_CALENDAR_DATE_POLICIES,
  P10_DISTRIBUTOR_CALENDAR_ID_PREFIX,
  P10_MAX_CALENDAR_HOLIDAYS,
  P10_MAX_GENERATED_OCCURRENCES,
  P10_MAX_GENERATION_WINDOW_DAYS,
  P10_MAX_RECURRENCE_DAILY_INTERVAL,
  P10_MAX_RECURRENCE_MONTHLY_INTERVAL,
  P10_MAX_RECURRENCE_TEXT_LENGTH,
  P10_MAX_RECURRENCE_WEEKLY_INTERVAL,
  P10_MAX_ROLL_DAYS,
  P10_MONTH_END_POLICIES,
  P10_RECURRENCE_CONTRACT_VERSION,
  P10_RECURRENCE_FREQUENCIES,
  P10_RECURRENCE_RULE_ID_PREFIX,
  P10_RECURRENCE_RULE_LIFECYCLE_STATUSES,
  P10_RECURRENCE_RULE_TERMINAL_STATUSES,
  P10_RECURRENCE_RULE_TRANSITIONS,
  P10_RECURRENCE_RULE_VERSION_ID_PREFIX,
  P10_SCHEDULE_EXCEPTION_ID_PREFIX,
  P10_SCHEDULE_OCCURRENCE_ID_PREFIX,
  P10_SERVICING_FREQUENCY_ID_PREFIX,
  P10_WEEKDAYS,
  P10RecurrenceErrorCode,
  asP10IsoDate,
  asP10ScheduleOccurrenceId,
  type P10BeatRecurrenceRuleRecord,
  type P10CustomerServicingFrequencyRecord,
  type P10DistributorCalendar,
  type P10IsoDate,
  type P10RecurrenceError,
  type P10RecurrenceResult,
  type P10ScheduleExceptionRecord,
  type P10ScheduleGenerationInput,
  type P10ScheduleGenerationOutput,
  type P10ScheduleOccurrence,
  type P10ScheduleOccurrenceOrigin,
  type P10ScheduleOccurrenceStatus,
  type P10Weekday,
} from './beatRecurrenceContracts.ts';
import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10HistoricalRevisionAppend,
  validateP10Identifier,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 8_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_VERSION_TOKEN_REGEX = /^v([1-9]\d{0,9})(?::[a-f0-9]{8,64})?$/;
const IANA_TZ_REGEX = /^(?:UTC|[A-Z][A-Za-z0-9_+-]+\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)$/;

const VALID_WEEKDAYS: ReadonlySet<string> = new Set(P10_WEEKDAYS);
const VALID_FREQUENCIES: ReadonlySet<string> = new Set(P10_RECURRENCE_FREQUENCIES);
const VALID_MONTH_END_POLICIES: ReadonlySet<string> = new Set(P10_MONTH_END_POLICIES);
const VALID_CALENDAR_POLICIES: ReadonlySet<string> = new Set(P10_CALENDAR_DATE_POLICIES);
const VALID_RULE_STATUSES: ReadonlySet<string> = new Set(P10_RECURRENCE_RULE_LIFECYCLE_STATUSES);
const VALID_RELATIONSHIPS: ReadonlySet<string> = new Set(P10_BEAT_MEMBERSHIP_RELATIONSHIP_TYPES);
const VALID_CALENDAR_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'tenant_configured',
  'external_import',
  'regional_template_ref',
]);
const VALID_EXCEPTION_TYPES: ReadonlySet<string> = new Set([
  'SKIP_DATE',
  'ADDITIONAL_SERVICING_DATE',
  'APPROVED_CALENDAR_OVERRIDE',
]);
const VALID_OCCURRENCE_ORIGINS: ReadonlySet<string> = new Set([
  'recurrence_rule',
  'rolled_from_non_working_day',
  'additional_servicing_exception',
  'calendar_override',
]);
const VALID_OCCURRENCE_STATUSES: ReadonlySet<string> = new Set([
  'SCHEDULED',
  'SKIPPED_BY_EXCEPTION',
  'SKIPPED_BY_CALENDAR',
  'BLOCKED_HOLIDAY',
]);

// ---------------------------------------------------------------------------
// Pure Gregorian Date Math (Zero `Date` / `Date.now` / Host Timezone)
// ---------------------------------------------------------------------------

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function parseIsoDateParts(
  isoDate: string,
): { readonly year: number; readonly month: number; readonly day: number } | null {
  if (!isValidIsoDateOnly(isoDate)) return null;
  const parts = isoDate.split('-');
  return {
    year: Number(parts[0]),
    month: Number(parts[1]),
    day: Number(parts[2]),
  };
}

/** Civil date to integer days since 1970-01-01 (Howard Hinnant algorithm). */
export function isoDateToDayNumber(isoDate: string): number | null {
  const parts = parseIsoDateParts(isoDate);
  if (!parts) return null;
  const y = parts.month <= 2 ? parts.year - 1 : parts.year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const m = parts.month;
  const d = parts.day;
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function dayNumberToIsoDate(dayNum: number): P10IsoDate {
  const z = dayNum + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const year = m <= 2 ? y + 1 : y;
  return asP10IsoDate(
    `${String(year).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
  );
}

export function addDaysToIsoDate(isoDate: string, deltaDays: number): P10IsoDate | null {
  const dn = isoDateToDayNumber(isoDate);
  if (dn === null || !Number.isInteger(deltaDays)) return null;
  return dayNumberToIsoDate(dn + deltaDays);
}

/** 1970-01-01 was Thursday (index 3 in MON=0..SUN=6). */
export function weekdayOfIsoDate(isoDate: string): P10Weekday | null {
  const dn = isoDateToDayNumber(isoDate);
  if (dn === null) return null;
  const idx = (((dn + 3) % 7) + 7) % 7;
  return P10_WEEKDAYS[idx];
}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function pushError(
  errors: P10RecurrenceError[],
  code: P10RecurrenceErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10RecurrenceError[]): P10RecurrenceResult<T> {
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

function scanHostileInput(root: unknown, rootPath: string, errors: P10RecurrenceError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10RecurrenceErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10RecurrenceErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10RecurrenceErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10RecurrenceErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10RecurrenceErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.HostileInput,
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
          P10RecurrenceErrorCode.HostileInput,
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

function validateTimezoneContext(
  tz: unknown,
  path: string,
  errors: P10RecurrenceError[],
): void {
  if (!isRecord(tz)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidTimezoneContext,
      path,
      'Explicit timezone context object is required.',
    );
    return;
  }
  if (typeof tz.timeZoneId !== 'string' || !IANA_TZ_REGEX.test(tz.timeZoneId)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidTimezoneContext,
      `${path}.timeZoneId`,
      `Ambiguous or invalid timeZoneId '${String(tz.timeZoneId)}'. Use 'UTC' or explicit 'Region/City' IANA format.`,
    );
  }
  if (
    typeof tz.utcOffsetMinutes !== 'number' ||
    !Number.isInteger(tz.utcOffsetMinutes) ||
    tz.utcOffsetMinutes < -720 ||
    tz.utcOffsetMinutes > 840
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidTimezoneContext,
      `${path}.utcOffsetMinutes`,
      'utcOffsetMinutes must be an integer between -720 and 840.',
    );
  } else if (tz.timeZoneId === 'UTC' && tz.utcOffsetMinutes !== 0) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidTimezoneContext,
      `${path}.utcOffsetMinutes`,
      'UTC timeZoneId requires utcOffsetMinutes === 0.',
    );
  }
  if (tz.calendarBasis !== 'local_calendar_date') {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidTimezoneContext,
      `${path}.calendarBasis`,
      "calendarBasis must equal 'local_calendar_date'.",
    );
  }
  if (tz.dstHandling !== 'fixed_offset_explicit') {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidTimezoneContext,
      `${path}.dstHandling`,
      "dstHandling must equal 'fixed_offset_explicit'.",
    );
  }
}

function validateEffectiveDateWindow(
  win: unknown,
  path: string,
  errors: P10RecurrenceError[],
): void {
  if (!isRecord(win)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidEffectiveWindow,
      path,
      'effectiveWindow object is required.',
    );
    return;
  }
  if (typeof win.startDate !== 'string' || !isValidIsoDateOnly(win.startDate)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidDate,
      `${path}.startDate`,
      'startDate must be a valid Gregorian ISO date (YYYY-MM-DD).',
    );
  }
  if (win.startBoundaryMode !== 'INCLUSIVE') {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidEffectiveWindow,
      `${path}.startBoundaryMode`,
      "startBoundaryMode must be explicitly 'INCLUSIVE'.",
    );
  }
  if (win.endDate === null) {
    if (win.endBoundaryMode !== 'OPEN_ENDED') {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidEffectiveWindow,
        `${path}.endBoundaryMode`,
        "When endDate is null, endBoundaryMode must be 'OPEN_ENDED'.",
      );
    }
    return;
  }
  if (typeof win.endDate !== 'string' || !isValidIsoDateOnly(win.endDate)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidDate,
      `${path}.endDate`,
      'endDate must be null or a valid Gregorian ISO date (YYYY-MM-DD).',
    );
    return;
  }
  if (win.endBoundaryMode !== 'INCLUSIVE' && win.endBoundaryMode !== 'EXCLUSIVE') {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidEffectiveWindow,
      `${path}.endBoundaryMode`,
      "Non-null endDate requires explicit 'INCLUSIVE' or 'EXCLUSIVE' endBoundaryMode.",
    );
    return;
  }
  const s = isoDateToDayNumber(win.startDate as string);
  const e = isoDateToDayNumber(win.endDate);
  if (s !== null && e !== null) {
    if (e < s || (win.endBoundaryMode === 'EXCLUSIVE' && e === s)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidEffectiveWindow,
        path,
        `Invalid or empty effective window [${win.startDate}, ${win.endDate}) (${win.endBoundaryMode}).`,
      );
    }
  }
}

function validateRecurrencePattern(
  pattern: unknown,
  path: string,
  errors: P10RecurrenceError[],
): void {
  if (!isRecord(pattern)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidRecurrencePattern,
      path,
      'pattern object is required.',
    );
    return;
  }
  if (typeof pattern.frequency !== 'string' || !VALID_FREQUENCIES.has(pattern.frequency)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidRecurrencePattern,
      `${path}.frequency`,
      `Unsupported recurrence frequency '${String(pattern.frequency)}'.`,
    );
    return;
  }
  const freq = pattern.frequency;
  const maxInterval =
    freq === 'DAILY'
      ? P10_MAX_RECURRENCE_DAILY_INTERVAL
      : freq === 'WEEKLY'
        ? P10_MAX_RECURRENCE_WEEKLY_INTERVAL
        : P10_MAX_RECURRENCE_MONTHLY_INTERVAL;

  if (
    typeof pattern.interval !== 'number' ||
    !Number.isInteger(pattern.interval) ||
    !Number.isSafeInteger(pattern.interval) ||
    pattern.interval < 1 ||
    pattern.interval > maxInterval
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidRecurrencePattern,
      `${path}.interval`,
      `${freq} interval must be an integer between 1 and ${maxInterval}.`,
    );
  }
  if (!Array.isArray(pattern.weekdays)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidRecurrencePattern,
      `${path}.weekdays`,
      'weekdays must be an array.',
    );
    return;
  }
  const seenDays = new Set<string>();
  for (let i = 0; i < pattern.weekdays.length; i += 1) {
    const d = pattern.weekdays[i];
    if (typeof d !== 'string' || !VALID_WEEKDAYS.has(d)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.weekdays[${i}]`,
        `Invalid weekday '${String(d)}'.`,
      );
    } else if (seenDays.has(d)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.weekdays[${i}]`,
        `Duplicate weekday '${d}'.`,
      );
    } else {
      seenDays.add(d);
    }
  }

  if (freq === 'DAILY') {
    if (pattern.weekdays.length > 0) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.weekdays`,
        'DAILY recurrence cannot specify weekdays.',
      );
    }
    if (pattern.monthDay !== null) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.monthDay`,
        'DAILY recurrence must have monthDay === null.',
      );
    }
    if (pattern.monthEndPolicy !== null) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.monthEndPolicy`,
        'DAILY recurrence must have monthEndPolicy === null.',
      );
    }
  } else if (freq === 'WEEKLY') {
    if (pattern.weekdays.length === 0) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.weekdays`,
        'WEEKLY recurrence requires at least one weekday.',
      );
    }
    if (pattern.monthDay !== null) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.monthDay`,
        'WEEKLY recurrence must have monthDay === null.',
      );
    }
    if (pattern.monthEndPolicy !== null) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.monthEndPolicy`,
        'WEEKLY recurrence must have monthEndPolicy === null.',
      );
    }
  } else if (freq === 'MONTHLY') {
    if (pattern.weekdays.length > 0) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.weekdays`,
        'MONTHLY recurrence cannot specify weekdays.',
      );
    }
    if (
      typeof pattern.monthDay !== 'number' ||
      !Number.isInteger(pattern.monthDay) ||
      pattern.monthDay < 1 ||
      pattern.monthDay > 31
    ) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.monthDay`,
        'MONTHLY monthDay must be an integer between 1 and 31.',
      );
    }
    if (
      typeof pattern.monthEndPolicy !== 'string' ||
      !VALID_MONTH_END_POLICIES.has(pattern.monthEndPolicy)
    ) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidRecurrencePattern,
        `${path}.monthEndPolicy`,
        'MONTHLY recurrence requires an explicit monthEndPolicy.',
      );
    }
  }
}

function validateAmendmentMetadata(
  meta: unknown,
  path: string,
  errors: P10RecurrenceError[],
): void {
  if (!isRecord(meta)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingAmendmentMetadata,
      path,
      'amendmentMetadata object is required.',
    );
    return;
  }
  if (!isSafeText(meta.amendmentReason, 3, P10_MAX_RECURRENCE_TEXT_LENGTH)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingAmendmentMetadata,
      `${path}.amendmentReason`,
      'amendmentReason must be a safe non-empty string.',
    );
  }
  if (typeof meta.amendedAtUtc !== 'string' || !isValidIsoUtcTimestamp(meta.amendedAtUtc)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingAmendmentMetadata,
      `${path}.amendedAtUtc`,
      'amendedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (typeof meta.amendedByActorId !== 'string' || !SAFE_ACTOR_REGEX.test(meta.amendedByActorId)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingAmendmentMetadata,
      `${path}.amendedByActorId`,
      'amendedByActorId must be a valid actor identifier.',
    );
  }
  if (meta.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10RecurrenceErrorCode.AiActorForbidden,
      `${path}.actorKind`,
      'AI agents cannot author recurrence rule amendments.',
    );
  } else if (
    meta.actorKind !== ActorKind.HumanUser &&
    meta.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingAmendmentMetadata,
      `${path}.actorKind`,
      'Unsupported amendment actorKind.',
    );
  }
  if (meta.preservesPriorVersion !== true) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      `${path}.preservesPriorVersion`,
      'preservesPriorVersion must remain strictly true.',
    );
  }
}

// ---------------------------------------------------------------------------
// 1. Distributor Calendar Validator (Zero Hardcoded Holidays / Weeks)
// ---------------------------------------------------------------------------

export function validateDistributorCalendar(
  calendar: unknown,
  expectedTenantId: string,
): P10RecurrenceResult<P10DistributorCalendar> {
  const errors: P10RecurrenceError[] = [];
  if (!scanHostileInput(calendar, 'calendar', errors)) {
    return finalize(null as unknown as P10DistributorCalendar, errors);
  }
  if (!isRecord(calendar)) {
    pushError(errors, P10RecurrenceErrorCode.InvalidCalendar, 'calendar', 'Calendar must be an object.');
    return finalize(null as unknown as P10DistributorCalendar, errors);
  }
  if (!isPrefixedId(calendar.calendarId, P10_DISTRIBUTOR_CALENDAR_ID_PREFIX)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidIdentifier,
      'calendar.calendarId',
      `calendarId must start with '${P10_DISTRIBUTOR_CALENDAR_ID_PREFIX}'.`,
    );
  }
  const tRes = validateP10TenantContext({
    tenantId: calendar.tenantId,
    isolationMode: 'strict_row_scoped',
    source: calendar.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10RecurrenceErrorCode.FoundationValidationFailed,
      'calendar.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (calendar.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10RecurrenceErrorCode.CrossTenantReference,
      'calendar.tenantId',
      'Cross-tenant distributor calendar rejected.',
    );
  }
  if (!isSafeText(calendar.name, 2, 120)) {
    pushError(errors, P10RecurrenceErrorCode.InvalidCalendar, 'calendar.name', 'Invalid calendar name.');
  }
  if (!isSafeText(calendar.ownerRef, 3, P10_MAX_RECURRENCE_TEXT_LENGTH)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidCalendar,
      'calendar.ownerRef',
      'Explicit calendar ownerRef is required.',
    );
  }
  if (
    typeof calendar.sourceKind !== 'string' ||
    !VALID_CALENDAR_SOURCE_KINDS.has(calendar.sourceKind)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidCalendar,
      'calendar.sourceKind',
      'Invalid calendar sourceKind.',
    );
  }
  if (!isSafeText(calendar.sourceRef, 3, P10_MAX_RECURRENCE_TEXT_LENGTH)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidCalendar,
      'calendar.sourceRef',
      'Explicit calendar sourceRef is required.',
    );
  }
  validateTimezoneContext(calendar.timezone, 'calendar.timezone', errors);

  if (!Array.isArray(calendar.workingDays) || !Array.isArray(calendar.weeklyClosures)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidCalendar,
      'calendar.workingDays',
      'workingDays and weeklyClosures arrays are required.',
    );
  } else {
    const workSet = new Set<string>();
    const closeSet = new Set<string>();
    for (let i = 0; i < calendar.workingDays.length; i += 1) {
      const d = calendar.workingDays[i];
      if (typeof d !== 'string' || !VALID_WEEKDAYS.has(d) || workSet.has(d)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidCalendar,
          `calendar.workingDays[${i}]`,
          `Invalid or duplicate working day '${String(d)}'.`,
        );
      } else {
        workSet.add(d);
      }
    }
    for (let i = 0; i < calendar.weeklyClosures.length; i += 1) {
      const d = calendar.weeklyClosures[i];
      if (typeof d !== 'string' || !VALID_WEEKDAYS.has(d) || closeSet.has(d)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidCalendar,
          `calendar.weeklyClosures[${i}]`,
          `Invalid or duplicate weekly closure '${String(d)}'.`,
        );
      } else if (workSet.has(d)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidCalendar,
          `calendar.weeklyClosures[${i}]`,
          `Weekday '${d}' cannot be both a working day and a weekly closure.`,
        );
      } else {
        closeSet.add(d);
      }
    }
    if (workSet.size === 0) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidCalendar,
        'calendar.workingDays',
        'Calendar must declare at least one working day.',
      );
    }
    if (workSet.size + closeSet.size !== 7) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidCalendar,
        'calendar',
        'workingDays and weeklyClosures must partition all 7 weekdays explicitly.',
      );
    }
  }

  if (!Array.isArray(calendar.holidays)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidCalendar,
      'calendar.holidays',
      'holidays array is required.',
    );
  } else if (calendar.holidays.length > P10_MAX_CALENDAR_HOLIDAYS) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidCalendar,
      'calendar.holidays',
      `holidays exceeds max count ${P10_MAX_CALENDAR_HOLIDAYS}.`,
    );
  } else {
    const seenDates = new Set<string>();
    for (let i = 0; i < calendar.holidays.length; i += 1) {
      const h = calendar.holidays[i];
      if (!isRecord(h)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidCalendar,
          `calendar.holidays[${i}]`,
          'Holiday entry must be an object.',
        );
        continue;
      }
      if (typeof h.date !== 'string' || !isValidIsoDateOnly(h.date)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidDate,
          `calendar.holidays[${i}].date`,
          'Holiday date must be a valid Gregorian ISO date (YYYY-MM-DD).',
        );
      } else if (seenDates.has(h.date)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidCalendar,
          `calendar.holidays[${i}].date`,
          `Duplicate holiday date '${h.date}'.`,
        );
      } else {
        seenDates.add(h.date);
      }
      if (!isSafeText(h.label, 2, 120)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidCalendar,
          `calendar.holidays[${i}].label`,
          'Holiday label is required.',
        );
      }
      if (h.holidayKind !== 'closure' && h.holidayKind !== 'informational') {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidCalendar,
          `calendar.holidays[${i}].holidayKind`,
          "holidayKind must be 'closure' or 'informational'.",
        );
      }
      if (!isSafeText(h.sourceRef, 3, P10_MAX_RECURRENCE_TEXT_LENGTH)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidCalendar,
          `calendar.holidays[${i}].sourceRef`,
          'Holiday sourceRef provenance is required.',
        );
      }
    }
  }

  if (
    typeof calendar.versionToken !== 'string' ||
    !SAFE_VERSION_TOKEN_REGEX.test(calendar.versionToken)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.VersionConflict,
      'calendar.versionToken',
      'Invalid calendar versionToken.',
    );
  }

  return finalize(calendar as unknown as P10DistributorCalendar, errors);
}

// ---------------------------------------------------------------------------
// 2. Recurrence Rule Validator
// ---------------------------------------------------------------------------

export function validateBeatRecurrenceRuleRecord(
  rule: unknown,
  expectedTenantId: string,
  options: {
    readonly beat?: P10BeatDefinitionRecord;
    readonly calendar?: P10DistributorCalendar;
  } = {},
): P10RecurrenceResult<P10BeatRecurrenceRuleRecord> {
  const errors: P10RecurrenceError[] = [];
  if (!scanHostileInput(rule, 'rule', errors)) {
    return finalize(null as unknown as P10BeatRecurrenceRuleRecord, errors);
  }
  if (!isRecord(rule)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MalformedInput,
      'rule',
      'Recurrence rule record must be an object.',
    );
    return finalize(null as unknown as P10BeatRecurrenceRuleRecord, errors);
  }
  if (rule.contractVersion !== P10_RECURRENCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10RecurrenceErrorCode.UnsupportedContractVersion,
      'rule.contractVersion',
      `contractVersion must equal '${P10_RECURRENCE_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(rule.ruleId, P10_RECURRENCE_RULE_ID_PREFIX)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidIdentifier,
      'rule.ruleId',
      `ruleId must start with '${P10_RECURRENCE_RULE_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(rule.ruleVersionId, P10_RECURRENCE_RULE_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidIdentifier,
      'rule.ruleVersionId',
      `ruleVersionId must start with '${P10_RECURRENCE_RULE_VERSION_ID_PREFIX}'.`,
    );
  }

  const tRes = validateP10TenantContext({
    tenantId: rule.tenantId,
    isolationMode: 'strict_row_scoped',
    source: rule.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10RecurrenceErrorCode.FoundationValidationFailed,
      'rule.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (rule.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10RecurrenceErrorCode.CrossTenantReference,
      'rule.tenantId',
      'Cross-tenant recurrence rule rejected.',
    );
  }

  // Beat reference
  if (!isRecord(rule.beatRef)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidBeatReference,
      'rule.beatRef',
      'beatRef object is required.',
    );
  } else {
    const btCtx = validateP10TenantContext({
      tenantId: rule.beatRef.tenantId,
      isolationMode: 'strict_row_scoped',
      source: rule.beatRef.tenantSource,
    });
    if (!btCtx.ok) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidBeatReference,
        'rule.beatRef.tenantId',
        btCtx.errors.map((e) => e.message).join('; '),
      );
    } else if (rule.beatRef.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10RecurrenceErrorCode.CrossTenantReference,
        'rule.beatRef.tenantId',
        'Cross-tenant beatRef rejected.',
      );
    }
    const beatIdRes = validateP10Identifier(rule.beatRef.beatId, 'p10_beat', 'rule.beatRef.beatId');
    if (!beatIdRes.ok) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidBeatReference,
        'rule.beatRef.beatId',
        beatIdRes.errors.map((e) => e.message).join('; '),
      );
    }
    if (!isPrefixedId(rule.beatRef.beatVersionId, P10_BEAT_VERSION_ID_PREFIX)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidBeatReference,
        'rule.beatRef.beatVersionId',
        `beatVersionId must start with '${P10_BEAT_VERSION_ID_PREFIX}'.`,
      );
    }
    const terIdRes = validateP10Identifier(
      rule.beatRef.territoryId,
      'p10_territory',
      'rule.beatRef.territoryId',
    );
    if (!terIdRes.ok) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidBeatReference,
        'rule.beatRef.territoryId',
        terIdRes.errors.map((e) => e.message).join('; '),
      );
    }
    if (options.beat !== undefined) {
      const b = options.beat;
      if (b.tenantId !== expectedTenantId) {
        pushError(
          errors,
          P10RecurrenceErrorCode.CrossTenantReference,
          'options.beat.tenantId',
          'Resolved Beat belongs to a different tenant.',
        );
      }
      if (b.beatId !== rule.beatRef.beatId || b.beatVersionId !== rule.beatRef.beatVersionId) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidBeatReference,
          'rule.beatRef',
          'beatRef does not match resolved Beat identity/version.',
        );
      }
      if (b.territoryRef.territoryId !== rule.beatRef.territoryId) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidBeatReference,
          'rule.beatRef.territoryId',
          'beatRef.territoryId does not match resolved Beat territory.',
        );
      }
      const isHistorical = rule.status === 'SUPERSEDED' || rule.status === 'RETIRED';
      if (!isHistorical && b.status === 'RETIRED') {
        pushError(
          errors,
          P10RecurrenceErrorCode.BeatLifecycleIncompatible,
          'options.beat.status',
          `Non-historical rule ('${String(rule.status)}') cannot reference a RETIRED beat.`,
        );
      }
      if (rule.status === 'ACTIVE' && (b.status === 'DRAFT' || b.status === 'VALIDATING')) {
        pushError(
          errors,
          P10RecurrenceErrorCode.BeatLifecycleIncompatible,
          'options.beat.status',
          `ACTIVE rule requires a PUBLISHED or ACTIVE beat (received '${b.status}').`,
        );
      }
    }
  }

  if (!isPrefixedId(rule.calendarId, P10_DISTRIBUTOR_CALENDAR_ID_PREFIX)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidIdentifier,
      'rule.calendarId',
      `calendarId must start with '${P10_DISTRIBUTOR_CALENDAR_ID_PREFIX}'.`,
    );
  }
  if (
    typeof rule.calendarVersionToken !== 'string' ||
    !SAFE_VERSION_TOKEN_REGEX.test(rule.calendarVersionToken)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.CalendarMismatch,
      'rule.calendarVersionToken',
      'Invalid calendarVersionToken.',
    );
  }

  validateTimezoneContext(rule.timezone, 'rule.timezone', errors);

  if (options.calendar !== undefined) {
    const calRes = validateDistributorCalendar(options.calendar, expectedTenantId);
    if (!calRes.ok) {
      errors.push(...calRes.errors);
    } else {
      if (options.calendar.calendarId !== rule.calendarId) {
        pushError(
          errors,
          P10RecurrenceErrorCode.CalendarMismatch,
          'rule.calendarId',
          'Rule calendarId does not match provided calendar.',
        );
      }
      if (options.calendar.versionToken !== rule.calendarVersionToken) {
        pushError(
          errors,
          P10RecurrenceErrorCode.CalendarMismatch,
          'rule.calendarVersionToken',
          'Rule calendarVersionToken does not match provided calendar versionToken.',
        );
      }
      if (
        isRecord(rule.timezone) &&
        (options.calendar.timezone.timeZoneId !== rule.timezone.timeZoneId ||
          options.calendar.timezone.utcOffsetMinutes !== rule.timezone.utcOffsetMinutes)
      ) {
        pushError(
          errors,
          P10RecurrenceErrorCode.InvalidTimezoneContext,
          'rule.timezone',
          'Rule timezone context does not match calendar timezone context.',
        );
      }
    }
  }

  validateRecurrencePattern(rule.pattern, 'rule.pattern', errors);
  validateEffectiveDateWindow(rule.effectiveWindow, 'rule.effectiveWindow', errors);

  if (
    typeof rule.nonWorkingDayPolicy !== 'string' ||
    !VALID_CALENDAR_POLICIES.has(rule.nonWorkingDayPolicy)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidRecurrencePattern,
      'rule.nonWorkingDayPolicy',
      'Unsupported nonWorkingDayPolicy.',
    );
  }
  if (
    typeof rule.holidayHandlingPolicy !== 'string' ||
    !VALID_CALENDAR_POLICIES.has(rule.holidayHandlingPolicy)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidRecurrencePattern,
      'rule.holidayHandlingPolicy',
      'Unsupported holidayHandlingPolicy.',
    );
  }

  if (typeof rule.status !== 'string' || !VALID_RULE_STATUSES.has(rule.status)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidLifecycleStatus,
      'rule.status',
      `Unsupported rule lifecycle status '${String(rule.status)}'.`,
    );
  }

  if (
    typeof rule.createdAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(rule.createdAtUtc) ||
    typeof rule.createdByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(rule.createdByActorId)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingLifecycleMetadata,
      'rule.createdAtUtc',
      'Explicit createdAtUtc and createdByActorId are required.',
    );
  }
  if (
    typeof rule.lifecycleChangedAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(rule.lifecycleChangedAtUtc) ||
    typeof rule.lifecycleChangedByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(rule.lifecycleChangedByActorId)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingLifecycleMetadata,
      'rule.lifecycleChangedAtUtc',
      'Explicit lifecycleChangedAtUtc and lifecycleChangedByActorId are required.',
    );
  }
  if (
    (rule.status === 'SUSPENDED' || rule.status === 'SUPERSEDED' || rule.status === 'RETIRED') &&
    !isSafeText(rule.lifecycleReason, 3, P10_MAX_RECURRENCE_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingLifecycleMetadata,
      'rule.lifecycleReason',
      `Rule in '${String(rule.status)}' status requires an explicit lifecycleReason.`,
    );
  }

  if (rule.amendmentMetadata !== null) {
    validateAmendmentMetadata(rule.amendmentMetadata, 'rule.amendmentMetadata', errors);
  }

  if (
    rule.supersedesRuleVersionId !== null &&
    !isPrefixedId(rule.supersedesRuleVersionId, P10_RECURRENCE_RULE_VERSION_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidIdentifier,
      'rule.supersedesRuleVersionId',
      `supersedesRuleVersionId must be null or start with '${P10_RECURRENCE_RULE_VERSION_ID_PREFIX}'.`,
    );
  } else if (rule.supersedesRuleVersionId === rule.ruleVersionId) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      'rule.supersedesRuleVersionId',
      'Rule version cannot supersede itself.',
    );
  }

  const btRes = validateP10BiTemporalMetadata(rule.biTemporal, expectedTenantId);
  if (!btRes.ok) {
    pushError(
      errors,
      P10RecurrenceErrorCode.FoundationValidationFailed,
      'rule.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(rule.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10RecurrenceErrorCode.AiActorForbidden : P10RecurrenceErrorCode.VersionConflict,
      'rule.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (rule.trace !== null) {
    const traceRes = validateP10TraceContext(rule.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10RecurrenceErrorCode.FoundationValidationFailed,
        'rule.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (rule.preservesHistoricalVersions !== true) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      'rule.preservesHistoricalVersions',
      'preservesHistoricalVersions must remain strictly true.',
    );
  }
  if (rule.mutatesBeatMembershipOrCustomerIdentity !== false) {
    pushError(
      errors,
      P10RecurrenceErrorCode.AuthorityBoundaryViolation,
      'rule.mutatesBeatMembershipOrCustomerIdentity',
      'Recurrence rule must never mutate Beat membership or customer identity.',
    );
  }

  return finalize(rule as unknown as P10BeatRecurrenceRuleRecord, errors);
}

// ---------------------------------------------------------------------------
// 3. Customer Servicing Frequency Validator (Reuses P10.08 Membership)
// ---------------------------------------------------------------------------

export function validateCustomerServicingFrequency(
  record: unknown,
  expectedTenantId: string,
  options: { readonly membership?: P10BeatCustomerMembershipRecord } = {},
): P10RecurrenceResult<P10CustomerServicingFrequencyRecord> {
  const errors: P10RecurrenceError[] = [];
  if (!scanHostileInput(record, 'servicingFrequency', errors)) {
    return finalize(null as unknown as P10CustomerServicingFrequencyRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidServicingFrequency,
      'servicingFrequency',
      'Servicing frequency record must be an object.',
    );
    return finalize(null as unknown as P10CustomerServicingFrequencyRecord, errors);
  }
  if (record.contractVersion !== P10_RECURRENCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10RecurrenceErrorCode.UnsupportedContractVersion,
      'servicingFrequency.contractVersion',
      `contractVersion must equal '${P10_RECURRENCE_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.servicingFrequencyId, P10_SERVICING_FREQUENCY_ID_PREFIX)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidIdentifier,
      'servicingFrequency.servicingFrequencyId',
      `servicingFrequencyId must start with '${P10_SERVICING_FREQUENCY_ID_PREFIX}'.`,
    );
  }
  const tRes = validateP10TenantContext({
    tenantId: record.tenantId,
    isolationMode: 'strict_row_scoped',
    source: record.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10RecurrenceErrorCode.FoundationValidationFailed,
      'servicingFrequency.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10RecurrenceErrorCode.CrossTenantReference,
      'servicingFrequency.tenantId',
      'Cross-tenant servicing frequency rejected.',
    );
  }
  if (!isPrefixedId(record.membershipId, P10_BEAT_MEMBERSHIP_ID_PREFIX)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MembershipMismatch,
      'servicingFrequency.membershipId',
      `membershipId must start with '${P10_BEAT_MEMBERSHIP_ID_PREFIX}'.`,
    );
  }
  if (
    typeof record.relationshipType !== 'string' ||
    !VALID_RELATIONSHIPS.has(record.relationshipType)
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidServicingFrequency,
      'servicingFrequency.relationshipType',
      'Unsupported P10.08 relationshipType.',
    );
  }
  if (typeof record.frequency !== 'string' || !VALID_FREQUENCIES.has(record.frequency)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidServicingFrequency,
      'servicingFrequency.frequency',
      'Unsupported servicing frequency.',
    );
  }
  if (
    typeof record.interval !== 'number' ||
    !Number.isInteger(record.interval) ||
    record.interval < 1 ||
    record.interval > P10_MAX_RECURRENCE_DAILY_INTERVAL
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidServicingFrequency,
      'servicingFrequency.interval',
      'interval must be a positive integer.',
    );
  }
  if (
    typeof record.visitsPerPeriod !== 'number' ||
    !Number.isInteger(record.visitsPerPeriod) ||
    record.visitsPerPeriod < 1 ||
    record.visitsPerPeriod > 31
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidServicingFrequency,
      'servicingFrequency.visitsPerPeriod',
      'visitsPerPeriod must be an integer between 1 and 31.',
    );
  }
  validateEffectiveDateWindow(
    record.effectiveWindow,
    'servicingFrequency.effectiveWindow',
    errors,
  );
  if (record.doesNotMutateMembershipOrCustomerIdentity !== true) {
    pushError(
      errors,
      P10RecurrenceErrorCode.AuthorityBoundaryViolation,
      'servicingFrequency.doesNotMutateMembershipOrCustomerIdentity',
      'Servicing frequency must never mutate Beat membership or customer identity.',
    );
  }

  if (options.membership !== undefined) {
    const m = options.membership;
    if (m.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10RecurrenceErrorCode.CrossTenantReference,
        'options.membership.tenantId',
        'Membership belongs to a different tenant.',
      );
    }
    if (
      m.membershipId !== record.membershipId ||
      m.beatRef.beatId !== record.beatId ||
      m.beatRef.beatVersionId !== record.beatVersionId ||
      m.relationshipType !== record.relationshipType
    ) {
      pushError(
        errors,
        P10RecurrenceErrorCode.MembershipMismatch,
        'servicingFrequency',
        'Servicing frequency does not match resolved P10.08 membership.',
      );
    }
    if (
      !isRecord(record.customerRef) ||
      record.customerRef.tenantId !== m.customerRef.tenantId ||
      record.customerRef.partyId !== m.customerRef.partyId ||
      record.customerRef.customerId !== m.customerRef.customerId ||
      record.customerRef.outletId !== m.customerRef.outletId
    ) {
      pushError(
        errors,
        P10RecurrenceErrorCode.MembershipMismatch,
        'servicingFrequency.customerRef',
        'Servicing frequency customerRef does not match P10.08 membership customerRef.',
      );
    }
  }

  return finalize(record as unknown as P10CustomerServicingFrequencyRecord, errors);
}

// ---------------------------------------------------------------------------
// 4. Schedule Exception Validator & Conflict Detection
// ---------------------------------------------------------------------------

export function validateScheduleExceptions(
  exceptions: readonly P10ScheduleExceptionRecord[],
  expectedTenantId: string,
  options: {
    readonly ruleId?: string;
    readonly ruleVersionId?: string;
  } = {},
): P10RecurrenceResult<readonly P10ScheduleExceptionRecord[]> {
  const errors: P10RecurrenceError[] = [];
  if (!scanHostileInput(exceptions, 'exceptions', errors)) {
    return finalize([], errors);
  }
  const seenIds = new Set<string>();
  const activeByRuleDate = new Map<string, Set<string>>();

  for (let i = 0; i < exceptions.length; i += 1) {
    const ex = exceptions[i];
    const p = `exceptions[${i}]`;
    if (!isRecord(ex)) {
      pushError(errors, P10RecurrenceErrorCode.InvalidException, p, 'Exception must be an object.');
      continue;
    }
    if (ex.contractVersion !== P10_RECURRENCE_CONTRACT_VERSION) {
      pushError(
        errors,
        P10RecurrenceErrorCode.UnsupportedContractVersion,
        `${p}.contractVersion`,
        `contractVersion must equal '${P10_RECURRENCE_CONTRACT_VERSION}'.`,
      );
    }
    if (!isPrefixedId(ex.exceptionId, P10_SCHEDULE_EXCEPTION_ID_PREFIX)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidIdentifier,
        `${p}.exceptionId`,
        `exceptionId must start with '${P10_SCHEDULE_EXCEPTION_ID_PREFIX}'.`,
      );
    } else if (seenIds.has(ex.exceptionId as string)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.ConflictingException,
        `${p}.exceptionId`,
        `Duplicate exceptionId '${String(ex.exceptionId)}'.`,
      );
    } else {
      seenIds.add(ex.exceptionId as string);
    }

    const tRes = validateP10TenantContext({
      tenantId: ex.tenantId,
      isolationMode: 'strict_row_scoped',
      source: ex.tenantSource,
    });
    if (!tRes.ok) {
      pushError(
        errors,
        P10RecurrenceErrorCode.FoundationValidationFailed,
        `${p}.tenantId`,
        tRes.errors.map((e) => e.message).join('; '),
      );
    } else if (ex.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10RecurrenceErrorCode.CrossTenantReference,
        `${p}.tenantId`,
        'Cross-tenant schedule exception rejected.',
      );
    }

    if (options.ruleId !== undefined && ex.ruleId !== options.ruleId) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidException,
        `${p}.ruleId`,
        'Exception ruleId does not match target rule.',
      );
    }
    if (options.ruleVersionId !== undefined && ex.ruleVersionId !== options.ruleVersionId) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidException,
        `${p}.ruleVersionId`,
        'Exception ruleVersionId does not match target rule version.',
      );
    }
    if (typeof ex.exceptionType !== 'string' || !VALID_EXCEPTION_TYPES.has(ex.exceptionType)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidException,
        `${p}.exceptionType`,
        `Unsupported exceptionType '${String(ex.exceptionType)}'.`,
      );
    }
    if (typeof ex.exceptionDate !== 'string' || !isValidIsoDateOnly(ex.exceptionDate)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidDate,
        `${p}.exceptionDate`,
        'exceptionDate must be a valid Gregorian ISO date (YYYY-MM-DD).',
      );
    }
    if (ex.status !== 'ACTIVE' && ex.status !== 'REVOKED') {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidException,
        `${p}.status`,
        "Exception status must be 'ACTIVE' or 'REVOKED'.",
      );
    }
    if (!isSafeText(ex.reason, 3, P10_MAX_RECURRENCE_TEXT_LENGTH)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidException,
        `${p}.reason`,
        'Exception reason is required.',
      );
    }
    if (ex.actorKind === ActorKind.AiAgent) {
      pushError(
        errors,
        P10RecurrenceErrorCode.AiActorForbidden,
        `${p}.actorKind`,
        'AI agents cannot create schedule exceptions.',
      );
    } else if (
      ex.actorKind !== ActorKind.HumanUser &&
      ex.actorKind !== ActorKind.ServiceAccount
    ) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidException,
        `${p}.actorKind`,
        'Unsupported exception actorKind.',
      );
    }
    if (
      typeof ex.recordedAtUtc !== 'string' ||
      !isValidIsoUtcTimestamp(ex.recordedAtUtc) ||
      typeof ex.recordedByActorId !== 'string' ||
      !SAFE_ACTOR_REGEX.test(ex.recordedByActorId)
    ) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidException,
        `${p}.recordedAtUtc`,
        'Explicit valid recordedAtUtc and recordedByActorId are required.',
      );
    }
    if (ex.exceptionType === 'APPROVED_CALENDAR_OVERRIDE') {
      if (
        !isSafeText(ex.approvalRef, 3, 128) ||
        typeof ex.approvedByActorId !== 'string' ||
        !SAFE_ACTOR_REGEX.test(ex.approvedByActorId) ||
        typeof ex.approvedAtUtc !== 'string' ||
        !isValidIsoUtcTimestamp(ex.approvedAtUtc)
      ) {
        pushError(
          errors,
          P10RecurrenceErrorCode.MissingOverrideApproval,
          `${p}.approvalRef`,
          'APPROVED_CALENDAR_OVERRIDE requires explicit approvalRef, approvedByActorId, and approvedAtUtc.',
        );
      }
    }

    if (ex.status === 'ACTIVE' && typeof ex.exceptionDate === 'string' && typeof ex.exceptionType === 'string') {
      const key = `${String(ex.ruleId)}:${ex.exceptionDate}`;
      let types = activeByRuleDate.get(key);
      if (!types) {
        types = new Set<string>();
        activeByRuleDate.set(key, types);
      }
      if (types.has(ex.exceptionType)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.ConflictingException,
          p,
          `Duplicate active '${ex.exceptionType}' exception on '${ex.exceptionDate}'.`,
        );
      }
      if (
        (ex.exceptionType === 'SKIP_DATE' &&
          (types.has('ADDITIONAL_SERVICING_DATE') || types.has('APPROVED_CALENDAR_OVERRIDE'))) ||
        ((ex.exceptionType === 'ADDITIONAL_SERVICING_DATE' ||
          ex.exceptionType === 'APPROVED_CALENDAR_OVERRIDE') &&
          types.has('SKIP_DATE'))
      ) {
        pushError(
          errors,
          P10RecurrenceErrorCode.ConflictingException,
          p,
          `Conflicting active exceptions on '${ex.exceptionDate}' for rule '${String(ex.ruleId)}'.`,
        );
      }
      types.add(ex.exceptionType);
    }
  }

  return finalize(exceptions, errors);
}

// ---------------------------------------------------------------------------
// 5. Bounded Deterministic Schedule Generation
// ---------------------------------------------------------------------------

function isDateWithinEffectiveWindow(
  dayNum: number,
  rule: P10BeatRecurrenceRuleRecord,
): boolean {
  const startDn = isoDateToDayNumber(rule.effectiveWindow.startDate);
  if (startDn === null || dayNum < startDn) return false;
  if (rule.effectiveWindow.endDate === null) return true;
  const endDn = isoDateToDayNumber(rule.effectiveWindow.endDate);
  if (endDn === null) return false;
  if (rule.effectiveWindow.endBoundaryMode === 'INCLUSIVE') {
    return dayNum <= endDn;
  }
  return dayNum < endDn;
}

function collectRawRuleDates(
  rule: P10BeatRecurrenceRuleRecord,
  windowStartDn: number,
  windowEndDn: number,
): P10IsoDate[] {
  const startParts = parseIsoDateParts(rule.effectiveWindow.startDate);
  const startDn = isoDateToDayNumber(rule.effectiveWindow.startDate);
  if (!startParts || startDn === null) return [];

  const result: P10IsoDate[] = [];
  const { frequency, interval, weekdays, monthDay, monthEndPolicy } = rule.pattern;

  if (frequency === 'DAILY') {
    let curr = startDn;
    if (curr < windowStartDn) {
      const steps = Math.ceil((windowStartDn - curr) / interval);
      curr += steps * interval;
    }
    while (curr <= windowEndDn) {
      if (isDateWithinEffectiveWindow(curr, rule)) {
        result.push(dayNumberToIsoDate(curr));
      }
      curr += interval;
    }
    return result;
  }

  if (frequency === 'WEEKLY') {
    const allowedDays = new Set<P10Weekday>(weekdays);
    // Align week anchor to Monday of effectiveWindow.startDate
    const startWeekdayIdx = (((startDn + 3) % 7) + 7) % 7;
    const anchorMondayDn = startDn - startWeekdayIdx;
    for (let dn = Math.max(windowStartDn, startDn); dn <= windowEndDn; dn += 1) {
      if (!isDateWithinEffectiveWindow(dn, rule)) continue;
      const weekIdx = Math.floor((dn - anchorMondayDn) / 7);
      if (weekIdx < 0 || weekIdx % interval !== 0) continue;
      const iso = dayNumberToIsoDate(dn);
      const wd = weekdayOfIsoDate(iso);
      if (wd && allowedDays.has(wd)) {
        result.push(iso);
      }
    }
    return result;
  }

  // MONTHLY
  const targetDay = monthDay as number;
  const startTotalMonths = startParts.year * 12 + (startParts.month - 1);
  const winEndParts = parseIsoDateParts(dayNumberToIsoDate(windowEndDn));
  if (!winEndParts) return [];
  const endTotalMonths = winEndParts.year * 12 + (winEndParts.month - 1);

  for (let tm = startTotalMonths; tm <= endTotalMonths; tm += interval) {
    const y = Math.floor(tm / 12);
    const m = (tm % 12) + 1;
    const dim = daysInMonth(y, m);
    let candidate: P10IsoDate | null = null;

    if (targetDay <= dim) {
      candidate = asP10IsoDate(
        `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`,
      );
    } else if (monthEndPolicy === 'SKIP') {
      candidate = null;
    } else if (monthEndPolicy === 'CLAMP_TO_LAST_DAY') {
      candidate = asP10IsoDate(
        `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(dim).padStart(2, '0')}`,
      );
    } else if (monthEndPolicy === 'ROLL_FORWARD_FIRST_OF_NEXT_MONTH') {
      const nextY = m === 12 ? y + 1 : y;
      const nextM = m === 12 ? 1 : m + 1;
      candidate = asP10IsoDate(
        `${String(nextY).padStart(4, '0')}-${String(nextM).padStart(2, '0')}-01`,
      );
    }

    if (candidate === null) continue;
    const cDn = isoDateToDayNumber(candidate);
    if (cDn === null) continue;
    if (cDn >= windowStartDn && cDn <= windowEndDn && isDateWithinEffectiveWindow(cDn, rule)) {
      result.push(candidate);
    }
  }
  return result;
}

function classifyCalendarDate(
  isoDate: P10IsoDate,
  calendar: P10DistributorCalendar,
): 'WORKING' | 'WEEKLY_CLOSURE' | 'HOLIDAY_CLOSURE' {
  const holiday = calendar.holidays.find((h) => h.date === isoDate && h.holidayKind === 'closure');
  if (holiday) return 'HOLIDAY_CLOSURE';
  const wd = weekdayOfIsoDate(isoDate);
  if (wd && calendar.weeklyClosures.includes(wd)) return 'WEEKLY_CLOSURE';
  return 'WORKING';
}

function findRolledWorkingDate(
  isoDate: P10IsoDate,
  direction: 1 | -1,
  calendar: P10DistributorCalendar,
): P10IsoDate | null {
  for (let step = 1; step <= P10_MAX_ROLL_DAYS; step += 1) {
    const next = addDaysToIsoDate(isoDate, direction * step);
    if (!next) return null;
    if (classifyCalendarDate(next, calendar) === 'WORKING') return next;
  }
  return null;
}

function makeOccurrence(
  rule: P10BeatRecurrenceRuleRecord,
  calendar: P10DistributorCalendar,
  scheduledDate: P10IsoDate,
  sourceRuleDate: P10IsoDate,
  originKind: P10ScheduleOccurrenceOrigin,
  status: P10ScheduleOccurrenceStatus,
  appliedExceptionIds: readonly string[],
): P10ScheduleOccurrence {
  const wd = weekdayOfIsoDate(scheduledDate) ?? 'MON';
  const occId = asP10ScheduleOccurrenceId(
    `${P10_SCHEDULE_OCCURRENCE_ID_PREFIX}${rule.ruleId}_${rule.ruleVersionId}_${scheduledDate}_${originKind}`,
  );
  return Object.freeze({
    contractVersion: P10_RECURRENCE_CONTRACT_VERSION,
    occurrenceId: occId,
    tenantId: rule.tenantId,
    ruleId: rule.ruleId,
    ruleVersionId: rule.ruleVersionId,
    beatId: rule.beatRef.beatId,
    beatVersionId: rule.beatRef.beatVersionId,
    territoryId: rule.beatRef.territoryId,
    calendarId: calendar.calendarId,
    calendarVersionToken: calendar.versionToken,
    timeZoneId: rule.timezone.timeZoneId,
    utcOffsetMinutes: rule.timezone.utcOffsetMinutes,
    scheduledDate,
    sourceRuleDate,
    weekday: wd,
    originKind,
    status,
    appliedExceptionIds: Object.freeze(appliedExceptionIds as P10ScheduleOccurrence['appliedExceptionIds']),
  });
}

export function generateBeatScheduleOccurrences(
  input: P10ScheduleGenerationInput,
): P10RecurrenceResult<P10ScheduleGenerationOutput> {
  const errors: P10RecurrenceError[] = [];
  if (!scanHostileInput(input, 'generation', errors)) {
    return finalize(null as unknown as P10ScheduleGenerationOutput, errors);
  }
  const { rule, calendar, windowStart, windowEnd, maxOccurrences, beat } = input;
  const exceptions = input.exceptions ?? [];

  const ruleRes = validateBeatRecurrenceRuleRecord(rule, rule.tenantId, { beat, calendar });
  if (!ruleRes.ok) errors.push(...ruleRes.errors);

  const wStartDn = isoDateToDayNumber(windowStart);
  const wEndDn = isoDateToDayNumber(windowEnd);
  if (wStartDn === null || wEndDn === null) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidDate,
      'generation.window',
      'windowStart and windowEnd must be valid Gregorian ISO dates (YYYY-MM-DD).',
    );
  } else if (wEndDn < wStartDn) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidEffectiveWindow,
      'generation.window',
      'windowEnd cannot precede windowStart.',
    );
  } else if (wEndDn - wStartDn + 1 > P10_MAX_GENERATION_WINDOW_DAYS) {
    pushError(
      errors,
      P10RecurrenceErrorCode.GenerationBoundsExceeded,
      'generation.window',
      `Generation window exceeds maximum of ${P10_MAX_GENERATION_WINDOW_DAYS} days.`,
    );
  }

  if (
    typeof maxOccurrences !== 'number' ||
    !Number.isInteger(maxOccurrences) ||
    maxOccurrences < 1 ||
    maxOccurrences > P10_MAX_GENERATED_OCCURRENCES
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.GenerationBoundsExceeded,
      'generation.maxOccurrences',
      `maxOccurrences must be an integer between 1 and ${P10_MAX_GENERATED_OCCURRENCES}.`,
    );
  }

  const exRes = validateScheduleExceptions(exceptions, rule.tenantId, {
    ruleId: rule.ruleId,
    ruleVersionId: rule.ruleVersionId,
  });
  if (!exRes.ok) errors.push(...exRes.errors);

  if (errors.length > 0 || wStartDn === null || wEndDn === null) {
    return finalize(null as unknown as P10ScheduleGenerationOutput, errors);
  }

  const activeExceptions = exceptions.filter((e) => e.status === 'ACTIVE');
  const skipByDate = new Map<string, P10ScheduleExceptionRecord>();
  const overrideByDate = new Map<string, P10ScheduleExceptionRecord>();
  const additionalDates: P10ScheduleExceptionRecord[] = [];

  for (const ex of activeExceptions) {
    if (ex.exceptionType === 'SKIP_DATE') skipByDate.set(ex.exceptionDate, ex);
    else if (ex.exceptionType === 'APPROVED_CALENDAR_OVERRIDE') {
      overrideByDate.set(ex.exceptionDate, ex);
    } else if (ex.exceptionType === 'ADDITIONAL_SERVICING_DATE') {
      const dn = isoDateToDayNumber(ex.exceptionDate);
      if (dn !== null && dn >= wStartDn && dn <= wEndDn) {
        additionalDates.push(ex);
      }
    }
  }

  const rawDates = collectRawRuleDates(rule, wStartDn, wEndDn);
  const occurrences: P10ScheduleOccurrence[] = [];
  const scheduledDatesSeen = new Set<string>();

  for (const sourceDate of rawDates) {
    const skipEx = skipByDate.get(sourceDate);
    if (skipEx) {
      occurrences.push(
        makeOccurrence(
          rule,
          calendar,
          sourceDate,
          sourceDate,
          'recurrence_rule',
          'SKIPPED_BY_EXCEPTION',
          [skipEx.exceptionId],
        ),
      );
      continue;
    }

    const calClass = classifyCalendarDate(sourceDate, calendar);
    if (calClass === 'WORKING') {
      if (scheduledDatesSeen.has(sourceDate)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.DuplicateOccurrence,
          'generation.occurrences',
          `Duplicate SCHEDULED occurrence on '${sourceDate}'.`,
        );
        continue;
      }
      scheduledDatesSeen.add(sourceDate);
      occurrences.push(
        makeOccurrence(rule, calendar, sourceDate, sourceDate, 'recurrence_rule', 'SCHEDULED', []),
      );
      continue;
    }

    const overrideEx = overrideByDate.get(sourceDate);
    if (overrideEx) {
      if (scheduledDatesSeen.has(sourceDate)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.DuplicateOccurrence,
          'generation.occurrences',
          `Duplicate SCHEDULED occurrence on '${sourceDate}'.`,
        );
        continue;
      }
      scheduledDatesSeen.add(sourceDate);
      occurrences.push(
        makeOccurrence(
          rule,
          calendar,
          sourceDate,
          sourceDate,
          'calendar_override',
          'SCHEDULED',
          [overrideEx.exceptionId],
        ),
      );
      continue;
    }

    const policy =
      calClass === 'HOLIDAY_CLOSURE' ? rule.holidayHandlingPolicy : rule.nonWorkingDayPolicy;

    if (policy === 'SKIP') {
      occurrences.push(
        makeOccurrence(
          rule,
          calendar,
          sourceDate,
          sourceDate,
          'recurrence_rule',
          'SKIPPED_BY_CALENDAR',
          [],
        ),
      );
    } else if (policy === 'MARK_BLOCKED') {
      occurrences.push(
        makeOccurrence(
          rule,
          calendar,
          sourceDate,
          sourceDate,
          'recurrence_rule',
          'BLOCKED_HOLIDAY',
          [],
        ),
      );
    } else {
      const dir: 1 | -1 = policy === 'ROLL_FORWARD_NEXT_WORKING_DAY' ? 1 : -1;
      const rolled = findRolledWorkingDate(sourceDate, dir, calendar);
      if (!rolled) {
        pushError(
          errors,
          P10RecurrenceErrorCode.CalendarWindowExhausted,
          'generation.occurrences',
          `Could not find a working day within ${P10_MAX_ROLL_DAYS} days of '${sourceDate}'.`,
        );
        continue;
      }
      if (scheduledDatesSeen.has(rolled)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.DuplicateOccurrence,
          'generation.occurrences',
          `Rolled occurrence on '${rolled}' (from '${sourceDate}') duplicates an existing SCHEDULED occurrence.`,
        );
        continue;
      }
      scheduledDatesSeen.add(rolled);
      occurrences.push(
        makeOccurrence(
          rule,
          calendar,
          rolled,
          sourceDate,
          'rolled_from_non_working_day',
          'SCHEDULED',
          [],
        ),
      );
    }
  }

  for (const addEx of additionalDates) {
    if (scheduledDatesSeen.has(addEx.exceptionDate)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.DuplicateOccurrence,
        'generation.occurrences',
        `ADDITIONAL_SERVICING_DATE '${addEx.exceptionDate}' duplicates an existing SCHEDULED occurrence.`,
      );
      continue;
    }
    scheduledDatesSeen.add(addEx.exceptionDate);
    occurrences.push(
      makeOccurrence(
        rule,
        calendar,
        addEx.exceptionDate,
        addEx.exceptionDate,
        'additional_servicing_exception',
        'SCHEDULED',
        [addEx.exceptionId],
      ),
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10ScheduleGenerationOutput, errors);
  }

  occurrences.sort((a, b) => {
    const dc = a.scheduledDate.localeCompare(b.scheduledDate);
    if (dc !== 0) return dc;
    return a.occurrenceId.localeCompare(b.occurrenceId);
  });

  const truncated = occurrences.length > maxOccurrences;
  const bounded = Object.freeze(truncated ? occurrences.slice(0, maxOccurrences) : occurrences);
  const scheduledCount = bounded.filter((o) => o.status === 'SCHEDULED').length;
  const skippedCount = bounded.filter(
    (o) => o.status === 'SKIPPED_BY_EXCEPTION' || o.status === 'SKIPPED_BY_CALENDAR',
  ).length;
  const blockedCount = bounded.filter((o) => o.status === 'BLOCKED_HOLIDAY').length;

  return finalize(
    Object.freeze({
      ruleId: rule.ruleId,
      ruleVersionId: rule.ruleVersionId,
      windowStart,
      windowEnd,
      occurrences: bounded,
      scheduledCount,
      skippedCount,
      blockedCount,
      truncated,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 6. Generated Occurrence Envelope Validator
// ---------------------------------------------------------------------------

export function validateGeneratedScheduleOccurrences(
  occurrences: readonly P10ScheduleOccurrence[],
  expectedTenantId: string,
): P10RecurrenceResult<readonly P10ScheduleOccurrence[]> {
  const errors: P10RecurrenceError[] = [];
  if (!scanHostileInput(occurrences, 'occurrences', errors)) {
    return finalize([], errors);
  }
  const seenIds = new Set<string>();
  const seenScheduled = new Set<string>();
  for (let i = 0; i < occurrences.length; i += 1) {
    const occ = occurrences[i];
    const p = `occurrences[${i}]`;
    if (!isRecord(occ)) {
      pushError(errors, P10RecurrenceErrorCode.InvalidOccurrence, p, 'Occurrence must be an object.');
      continue;
    }
    if (occ.contractVersion !== P10_RECURRENCE_CONTRACT_VERSION) {
      pushError(
        errors,
        P10RecurrenceErrorCode.UnsupportedContractVersion,
        `${p}.contractVersion`,
        `contractVersion must equal '${P10_RECURRENCE_CONTRACT_VERSION}'.`,
      );
    }
    if (!isPrefixedId(occ.occurrenceId, P10_SCHEDULE_OCCURRENCE_ID_PREFIX)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidIdentifier,
        `${p}.occurrenceId`,
        `occurrenceId must start with '${P10_SCHEDULE_OCCURRENCE_ID_PREFIX}'.`,
      );
    } else if (seenIds.has(occ.occurrenceId as string)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.DuplicateOccurrence,
        `${p}.occurrenceId`,
        `Duplicate occurrenceId '${String(occ.occurrenceId)}'.`,
      );
    } else {
      seenIds.add(occ.occurrenceId as string);
    }
    if (occ.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10RecurrenceErrorCode.CrossTenantReference,
        `${p}.tenantId`,
        'Cross-tenant schedule occurrence rejected.',
      );
    }
    if (typeof occ.scheduledDate !== 'string' || !isValidIsoDateOnly(occ.scheduledDate)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidDate,
        `${p}.scheduledDate`,
        'scheduledDate must be a valid Gregorian ISO date.',
      );
    }
    if (typeof occ.originKind !== 'string' || !VALID_OCCURRENCE_ORIGINS.has(occ.originKind)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidOccurrence,
        `${p}.originKind`,
        'Unsupported occurrence originKind.',
      );
    }
    if (typeof occ.status !== 'string' || !VALID_OCCURRENCE_STATUSES.has(occ.status)) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidOccurrence,
        `${p}.status`,
        'Unsupported occurrence status.',
      );
    }
    if (occ.status === 'SCHEDULED' && typeof occ.scheduledDate === 'string') {
      const key = `${String(occ.beatId)}:${occ.scheduledDate}`;
      if (seenScheduled.has(key)) {
        pushError(
          errors,
          P10RecurrenceErrorCode.DuplicateOccurrence,
          p,
          `Duplicate SCHEDULED occurrence for beat '${String(occ.beatId)}' on '${occ.scheduledDate}'.`,
        );
      } else {
        seenScheduled.add(key);
      }
    }
  }
  return finalize(occurrences, errors);
}

// ---------------------------------------------------------------------------
// 7. Recurrence Rule Version Update & Retroactive Rewrite Guard
// ---------------------------------------------------------------------------

export function validateRecurrenceRuleVersionUpdate(
  prior: P10BeatRecurrenceRuleRecord,
  next: P10BeatRecurrenceRuleRecord,
  options: {
    readonly asOfDate?: P10IsoDate;
    readonly beat?: P10BeatDefinitionRecord;
    readonly calendar?: P10DistributorCalendar;
  } = {},
): P10RecurrenceResult<P10BeatRecurrenceRuleRecord> {
  const errors: P10RecurrenceError[] = [];
  const pRes = validateBeatRecurrenceRuleRecord(prior, prior.tenantId);
  if (!pRes.ok) errors.push(...pRes.errors);
  const nRes = validateBeatRecurrenceRuleRecord(next, prior.tenantId, {
    beat: options.beat,
    calendar: options.calendar,
  });
  if (!nRes.ok) errors.push(...nRes.errors);

  if (next.ruleId !== prior.ruleId) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      'next.ruleId',
      'Rule version update must preserve ruleId.',
    );
  }
  if (
    next.beatRef.beatId !== prior.beatRef.beatId ||
    next.beatRef.beatVersionId !== prior.beatRef.beatVersionId ||
    next.beatRef.territoryId !== prior.beatRef.territoryId
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      'next.beatRef',
      'Rule version update must preserve beatId, beatVersionId, and territoryId.',
    );
  }
  if (
    next.createdAtUtc !== prior.createdAtUtc ||
    next.createdByActorId !== prior.createdByActorId
  ) {
    pushError(
      errors,
      P10RecurrenceErrorCode.CreationMetadataTampered,
      'next.createdAtUtc',
      'createdAtUtc and createdByActorId are immutable across rule versions.',
    );
  }
  if (next.ruleVersionId === prior.ruleVersionId) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      'next.ruleVersionId',
      'New rule version must use a distinct ruleVersionId.',
    );
  }
  if (next.supersedesRuleVersionId !== prior.ruleVersionId) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      'next.supersedesRuleVersionId',
      `New rule version must explicitly supersede '${prior.ruleVersionId}'.`,
    );
  }
  if (P10_RECURRENCE_RULE_TERMINAL_STATUSES.has(prior.status)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      'next.status',
      `Terminal rule status '${prior.status}' cannot be mutated or reactivated.`,
    );
  }
  if (prior.status !== next.status && !P10_RECURRENCE_RULE_TRANSITIONS[prior.status].includes(next.status)) {
    pushError(
      errors,
      P10RecurrenceErrorCode.InvalidLifecycleTransition,
      'next.status',
      `Transition '${prior.status}' -> '${next.status}' is not permitted.`,
    );
  }
  if (prior.status === 'ACTIVE' && next.amendmentMetadata === null) {
    pushError(
      errors,
      P10RecurrenceErrorCode.MissingAmendmentMetadata,
      'next.amendmentMetadata',
      'Amending an ACTIVE recurrence rule requires explicit amendmentMetadata.',
    );
  }

  // Retroactive schedule rewrite protection against caller-supplied asOfDate
  if (options.asOfDate !== undefined) {
    const asOfDn = isoDateToDayNumber(options.asOfDate);
    const priorStartDn = isoDateToDayNumber(prior.effectiveWindow.startDate);
    const nextStartDn = isoDateToDayNumber(next.effectiveWindow.startDate);
    if (asOfDn === null) {
      pushError(
        errors,
        P10RecurrenceErrorCode.InvalidDate,
        'options.asOfDate',
        'asOfDate must be a valid Gregorian ISO date.',
      );
    } else if (
      priorStartDn !== null &&
      nextStartDn !== null &&
      nextStartDn < asOfDn &&
      nextStartDn !== priorStartDn
    ) {
      pushError(
        errors,
        P10RecurrenceErrorCode.RetroactiveRewriteForbidden,
        'next.effectiveWindow.startDate',
        `Cannot retroactively move effectiveWindow.startDate before asOfDate '${options.asOfDate}'.`,
      );
    }
  }

  const btRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btRes.ok) {
    pushError(
      errors,
      P10RecurrenceErrorCode.HistoricalRewriteForbidden,
      'next.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }

  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10RecurrenceErrorCode.AiActorForbidden : P10RecurrenceErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  return finalize(next, errors);
}
