/**
 * P10.10 — Pure, Deterministic Workforce Capacity & Assignment Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators layered on P10.01–P10.09.
 * Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, invented thresholds,
 * universal working hours/holidays, daily execution planning, GPS, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  P10_BEAT_VERSION_ID_PREFIX,
} from './beatDefinitionContracts.ts';
import type { P10EffectiveDateWindow, P10IsoDate } from './beatRecurrenceContracts.ts';
import { isoDateToDayNumber } from './beatRecurrenceValidators.ts';
import { P10SourceDomain } from './fieldSalesFoundationContracts.ts';
import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10ExternalEntityRef,
  validateP10HistoricalRevisionAppend,
  validateP10Identifier,
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import {
  P10_ASSIGNMENT_CLASSIFICATIONS,
  P10_ASSIGNMENT_ID_PREFIX,
  P10_EMPLOYEE_ASSIGNMENT_ROLES,
} from './territoryAssignmentContracts.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  P10_MAX_CONCURRENT_ASSIGNMENTS_LIMIT,
  P10_MAX_DAILY_BEATS_LIMIT,
  P10_MAX_DAILY_STOPS_LIMIT,
  P10_MAX_MINUTES_PER_DAY,
  P10_MAX_WORKFORCE_TEXT_LENGTH,
  P10_WORKFORCE_ASSIGNMENT_ID_PREFIX,
  P10_WORKFORCE_ASSIGNMENT_STATUSES,
  P10_WORKFORCE_ASSIGNMENT_TERMINAL_STATUSES,
  P10_WORKFORCE_ASSIGNMENT_TRANSITIONS,
  P10_WORKFORCE_ASSIGNMENT_VERSION_ID_PREFIX,
  P10_WORKFORCE_AVAILABILITY_ID_PREFIX,
  P10_WORKFORCE_AVAILABILITY_KINDS,
  P10_WORKFORCE_CAPACITY_PROFILE_ID_PREFIX,
  P10_WORKFORCE_CONTRACT_VERSION,
  P10_WORKFORCE_ELIGIBILITY_ID_PREFIX,
  P10_WORKFORCE_ELIGIBILITY_STATUSES,
  P10WorkforceErrorCode,
  type P10WorkforceAssignmentRecord,
  type P10WorkforceAssignmentSetSummary,
  type P10WorkforceAvailabilityRecord,
  type P10WorkforceCapacityEvaluation,
  type P10WorkforceCapacityProfile,
  type P10WorkforceEligibilityRecord,
  type P10WorkforceError,
  type P10WorkforceResult,
  type P10WorkforceValidationContext,
  type P10WorkforceWorkloadEstimate,
} from './workforceCapacityContracts.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 8_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_EXT_ID_REGEX = /^[A-Za-z0-9._:/-]{3,128}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_VERSION_TOKEN_REGEX = /^v([1-9]\d{0,9})(?::[a-f0-9]{8,64})?$/;
const IANA_TZ_REGEX = /^(?:UTC|[A-Z][A-Za-z0-9_+-]+\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)$/;

const VALID_ELIGIBILITY_STATUSES: ReadonlySet<string> = new Set(P10_WORKFORCE_ELIGIBILITY_STATUSES);
const VALID_AVAILABILITY_KINDS: ReadonlySet<string> = new Set(P10_WORKFORCE_AVAILABILITY_KINDS);
const VALID_CLASSIFICATIONS: ReadonlySet<string> = new Set(P10_ASSIGNMENT_CLASSIFICATIONS);
const VALID_ASSIGNMENT_STATUSES: ReadonlySet<string> = new Set(P10_WORKFORCE_ASSIGNMENT_STATUSES);
const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set([
  'manual_staffing',
  'territory_realignment',
  'relief_coverage',
  'beat_rollout',
  'external_import',
]);

function pushError(
  errors: P10WorkforceError[],
  code: P10WorkforceErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(value: T, errors: P10WorkforceError[]): P10WorkforceResult<T> {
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

function scanHostileInput(root: unknown, rootPath: string, errors: P10WorkforceError[]): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(errors, P10WorkforceErrorCode.HostileInput, path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10WorkforceErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(errors, P10WorkforceErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(errors, P10WorkforceErrorCode.HostileInput, path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(errors, P10WorkforceErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10WorkforceErrorCode.HostileInput,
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
          P10WorkforceErrorCode.HostileInput,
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

function validateEffectiveDateWindow(
  win: unknown,
  path: string,
  errors: P10WorkforceError[],
): void {
  if (!isRecord(win)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEffectiveWindow,
      path,
      'effectiveWindow object is required.',
    );
    return;
  }
  if (typeof win.startDate !== 'string' || !isValidIsoDateOnly(win.startDate)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidDate,
      `${path}.startDate`,
      'startDate must be a valid Gregorian ISO date (YYYY-MM-DD).',
    );
  }
  if (win.startBoundaryMode !== 'INCLUSIVE') {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEffectiveWindow,
      `${path}.startBoundaryMode`,
      "startBoundaryMode must be 'INCLUSIVE'.",
    );
  }
  if (win.endDate === null) {
    if (win.endBoundaryMode !== 'OPEN_ENDED') {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidEffectiveWindow,
        `${path}.endBoundaryMode`,
        "When endDate is null, endBoundaryMode must be 'OPEN_ENDED'.",
      );
    }
    return;
  }
  if (typeof win.endDate !== 'string' || !isValidIsoDateOnly(win.endDate)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidDate,
      `${path}.endDate`,
      'endDate must be null or a valid Gregorian ISO date (YYYY-MM-DD).',
    );
    return;
  }
  if (win.endBoundaryMode !== 'INCLUSIVE' && win.endBoundaryMode !== 'EXCLUSIVE') {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEffectiveWindow,
      `${path}.endBoundaryMode`,
      "Non-null endDate requires explicit 'INCLUSIVE' or 'EXCLUSIVE' endBoundaryMode.",
    );
    return;
  }
  const s = isoDateToDayNumber(win.startDate as string);
  const e = isoDateToDayNumber(win.endDate);
  if (s !== null && e !== null && (e < s || (win.endBoundaryMode === 'EXCLUSIVE' && e === s))) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEffectiveWindow,
      path,
      `Invalid or empty effective window '${win.startDate}' -> '${win.endDate}'.`,
    );
  }
}

function dateWithinWindow(dayNum: number, win: P10EffectiveDateWindow): boolean {
  const s = isoDateToDayNumber(win.startDate);
  if (s === null || dayNum < s) return false;
  if (win.endDate === null) return true;
  const e = isoDateToDayNumber(win.endDate);
  if (e === null) return false;
  return win.endBoundaryMode === 'INCLUSIVE' ? dayNum <= e : dayNum < e;
}

function windowsOverlap(a: P10EffectiveDateWindow, b: P10EffectiveDateWindow): boolean {
  const aStart = isoDateToDayNumber(a.startDate);
  const bStart = isoDateToDayNumber(b.startDate);
  if (aStart === null || bStart === null) return false;
  const aEndExcl =
    a.endDate === null
      ? Number.POSITIVE_INFINITY
      : (isoDateToDayNumber(a.endDate) ?? 0) + (a.endBoundaryMode === 'INCLUSIVE' ? 1 : 0);
  const bEndExcl =
    b.endDate === null
      ? Number.POSITIVE_INFINITY
      : (isoDateToDayNumber(b.endDate) ?? 0) + (b.endBoundaryMode === 'INCLUSIVE' ? 1 : 0);
  return aStart < bEndExcl && bStart < aEndExcl;
}

function validateTimezoneContext(
  tz: unknown,
  path: string,
  errors: P10WorkforceError[],
): void {
  if (!isRecord(tz)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidTimezoneContext,
      path,
      'Explicit timezone context object is required.',
    );
    return;
  }
  if (typeof tz.timeZoneId !== 'string' || !IANA_TZ_REGEX.test(tz.timeZoneId)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidTimezoneContext,
      `${path}.timeZoneId`,
      `Ambiguous or invalid timeZoneId '${String(tz.timeZoneId)}'.`,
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
      P10WorkforceErrorCode.InvalidTimezoneContext,
      `${path}.utcOffsetMinutes`,
      'utcOffsetMinutes must be an integer between -720 and 840.',
    );
  } else if (tz.timeZoneId === 'UTC' && tz.utcOffsetMinutes !== 0) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidTimezoneContext,
      `${path}.utcOffsetMinutes`,
      'UTC timeZoneId requires utcOffsetMinutes === 0.',
    );
  }
  if (tz.calendarBasis !== 'local_calendar_date' || tz.dstHandling !== 'fixed_offset_explicit') {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidTimezoneContext,
      path,
      "timezone requires calendarBasis='local_calendar_date' and dstHandling='fixed_offset_explicit'.",
    );
  }
}

function validateEmployeeRef(
  subject: unknown,
  expectedTenantId: string,
  path: string,
  errors: P10WorkforceError[],
): void {
  if (!isRecord(subject) || subject.kind !== 'EMPLOYEE') {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEmployeeReference,
      path,
      "employeeRef must be a P10.05 P10EmployeeAssignmentSubject with kind='EMPLOYEE'.",
    );
    return;
  }
  const tRes = validateP10TenantContext({
    tenantId: subject.tenantId,
    isolationMode: 'strict_row_scoped',
    source: subject.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10WorkforceErrorCode.FoundationValidationFailed,
      `${path}.tenantId`,
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (subject.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10WorkforceErrorCode.CrossTenantReference,
      `${path}.tenantId`,
      'Cross-tenant employee reference rejected.',
    );
  }
  if (typeof subject.actorId !== 'string' || !SAFE_ACTOR_REGEX.test(subject.actorId)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEmployeeReference,
      `${path}.actorId`,
      'Valid security ActorId is required.',
    );
  }
  if (
    subject.partyId !== null &&
    (typeof subject.partyId !== 'string' || !SAFE_EXT_ID_REGEX.test(subject.partyId))
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEmployeeReference,
      `${path}.partyId`,
      'partyId must be null or a valid P5 PartyId.',
    );
  }
  const p11Res = validateP10ExternalEntityRef(subject.p11SourceRef, expectedTenantId);
  if (!p11Res.ok) {
    const hasCross = p11Res.errors.some((e) => e.code === 'P10_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10WorkforceErrorCode.CrossTenantReference
        : P10WorkforceErrorCode.InvalidEmployeeReference,
      `${path}.p11SourceRef`,
      p11Res.errors.map((e) => e.message).join('; '),
    );
  } else if (p11Res.value.sourceDomain !== P10SourceDomain.P11_DownstreamOrPeer) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEmployeeReference,
      `${path}.p11SourceRef.sourceDomain`,
      'p11SourceRef.sourceDomain must be P11_DownstreamOrPeer.',
    );
  } else if (p11Res.value.referenceMode !== 'read_only_reference') {
    pushError(
      errors,
      P10WorkforceErrorCode.AuthorityBoundaryViolation,
      `${path}.p11SourceRef.referenceMode`,
      'P11 employee reference must be read_only_reference.',
    );
  }
  if (
    subject.ownsEmployeeIdentity !== false ||
    subject.verifiesEmploymentEligibility !== false ||
    subject.hasCanonicalP11ContractInRepo !== false ||
    subject.hasCanonicalP5EmployeeId !== false
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.IdentityOwnershipClaimForbidden,
      path,
      'Cannot claim employee identity ownership, live eligibility verification, or canonical P11/P5 EmployeeId.',
    );
  }
}

function validateAmendmentMetadata(
  meta: unknown,
  path: string,
  errors: P10WorkforceError[],
): void {
  if (!isRecord(meta)) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingAmendmentMetadata,
      path,
      'amendmentMetadata object is required.',
    );
    return;
  }
  if (!isSafeText(meta.amendmentReason, 3, P10_MAX_WORKFORCE_TEXT_LENGTH)) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingAmendmentMetadata,
      `${path}.amendmentReason`,
      'amendmentReason is required.',
    );
  }
  if (typeof meta.amendedAtUtc !== 'string' || !isValidIsoUtcTimestamp(meta.amendedAtUtc)) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingAmendmentMetadata,
      `${path}.amendedAtUtc`,
      'amendedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (typeof meta.amendedByActorId !== 'string' || !SAFE_ACTOR_REGEX.test(meta.amendedByActorId)) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingAmendmentMetadata,
      `${path}.amendedByActorId`,
      'amendedByActorId must be valid.',
    );
  }
  if (meta.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10WorkforceErrorCode.AiActorForbidden,
      `${path}.actorKind`,
      'AI agents cannot author workforce assignment amendments.',
    );
  } else if (
    meta.actorKind !== ActorKind.HumanUser &&
    meta.actorKind !== ActorKind.ServiceAccount
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingAmendmentMetadata,
      `${path}.actorKind`,
      'Unsupported amendment actorKind.',
    );
  }
  if (meta.preservesPriorVersion !== true) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      `${path}.preservesPriorVersion`,
      'preservesPriorVersion must remain strictly true.',
    );
  }
}

// ---------------------------------------------------------------------------
// 1. Workforce Eligibility Validator
// ---------------------------------------------------------------------------

export function validateWorkforceEligibility(
  record: unknown,
  expectedTenantId: string,
  options: { readonly asOfDate?: P10IsoDate } = {},
): P10WorkforceResult<P10WorkforceEligibilityRecord> {
  const errors: P10WorkforceError[] = [];
  if (!scanHostileInput(record, 'eligibility', errors)) {
    return finalize(null as unknown as P10WorkforceEligibilityRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10WorkforceErrorCode.MalformedInput, 'eligibility', 'Object required.');
    return finalize(null as unknown as P10WorkforceEligibilityRecord, errors);
  }
  if (record.contractVersion !== P10_WORKFORCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10WorkforceErrorCode.UnsupportedContractVersion,
      'eligibility.contractVersion',
      `contractVersion must equal '${P10_WORKFORCE_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.eligibilityId, P10_WORKFORCE_ELIGIBILITY_ID_PREFIX)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidIdentifier,
      'eligibility.eligibilityId',
      `eligibilityId must start with '${P10_WORKFORCE_ELIGIBILITY_ID_PREFIX}'.`,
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
      P10WorkforceErrorCode.FoundationValidationFailed,
      'eligibility.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10WorkforceErrorCode.CrossTenantReference,
      'eligibility.tenantId',
      'Cross-tenant eligibility record rejected.',
    );
  }
  validateEmployeeRef(record.employeeRef, expectedTenantId, 'eligibility.employeeRef', errors);

  const terRes = validateP10Identifier(
    record.territoryId,
    'p10_territory',
    'eligibility.territoryId',
  );
  if (!terRes.ok) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidScopeReference,
      'eligibility.territoryId',
      terRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (record.scopeKind === 'BEAT') {
    const bRes = validateP10Identifier(record.beatId, 'p10_beat', 'eligibility.beatId');
    if (!bRes.ok || !isPrefixedId(record.beatVersionId, P10_BEAT_VERSION_ID_PREFIX)) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidScopeReference,
        'eligibility.beatId',
        'BEAT eligibility requires valid beatId and beatVersionId.',
      );
    }
  } else if (record.scopeKind === 'TERRITORY') {
    if (record.beatId !== null || record.beatVersionId !== null) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidScopeReference,
        'eligibility.beatId',
        'TERRITORY eligibility must have beatId === null and beatVersionId === null.',
      );
    }
  } else {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidScopeReference,
      'eligibility.scopeKind',
      "scopeKind must be 'TERRITORY' or 'BEAT'.",
    );
  }

  if (
    typeof record.eligibilityStatus !== 'string' ||
    !VALID_ELIGIBILITY_STATUSES.has(record.eligibilityStatus)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidLifecycleStatus,
      'eligibility.eligibilityStatus',
      'Unsupported eligibilityStatus.',
    );
  }
  validateEffectiveDateWindow(record.effectiveWindow, 'eligibility.effectiveWindow', errors);

  const p11Res = validateP10ExternalEntityRef(record.p11AuthorityRef, expectedTenantId);
  if (!p11Res.ok) {
    const hasCross = p11Res.errors.some((e) => e.code === 'P10_CROSS_TENANT_REFERENCE');
    pushError(
      errors,
      hasCross
        ? P10WorkforceErrorCode.CrossTenantReference
        : P10WorkforceErrorCode.InvalidEmployeeReference,
      'eligibility.p11AuthorityRef',
      p11Res.errors.map((e) => e.message).join('; '),
    );
  } else if (p11Res.value.sourceDomain !== P10SourceDomain.P11_DownstreamOrPeer) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEmployeeReference,
      'eligibility.p11AuthorityRef.sourceDomain',
      'p11AuthorityRef.sourceDomain must be P11_DownstreamOrPeer.',
    );
  }

  if (
    record.isEligibilityOnlyNotAssignment !== true ||
    record.impliesCompletedService !== false
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.AuthorityBoundaryViolation,
      'eligibility',
      'Eligibility must never claim to be an assignment or completed service.',
    );
  }

  if (options.asOfDate !== undefined && isRecord(record.effectiveWindow)) {
    const asOfDn = isoDateToDayNumber(options.asOfDate);
    if (asOfDn !== null && !dateWithinWindow(asOfDn, record.effectiveWindow as unknown as P10EffectiveDateWindow)) {
      pushError(
        errors,
        P10WorkforceErrorCode.EligibilityExpired,
        'eligibility.effectiveWindow',
        `Eligibility is not active on asOfDate '${options.asOfDate}'.`,
      );
    }
  }

  return finalize(record as unknown as P10WorkforceEligibilityRecord, errors);
}

// ---------------------------------------------------------------------------
// 2. Availability Window & Conflict Validator
// ---------------------------------------------------------------------------

export function validateWorkforceAvailabilitySet(
  records: readonly P10WorkforceAvailabilityRecord[],
  expectedTenantId: string,
): P10WorkforceResult<readonly P10WorkforceAvailabilityRecord[]> {
  const errors: P10WorkforceError[] = [];
  if (!scanHostileInput(records, 'availability', errors)) {
    return finalize([], errors);
  }
  const seenIds = new Set<string>();
  const validRecords: P10WorkforceAvailabilityRecord[] = [];

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const p = `availability[${i}]`;
    if (!isRecord(rec)) {
      pushError(errors, P10WorkforceErrorCode.InvalidAvailability, p, 'Object required.');
      continue;
    }
    if (rec.contractVersion !== P10_WORKFORCE_CONTRACT_VERSION) {
      pushError(
        errors,
        P10WorkforceErrorCode.UnsupportedContractVersion,
        `${p}.contractVersion`,
        `contractVersion must equal '${P10_WORKFORCE_CONTRACT_VERSION}'.`,
      );
    }
    if (!isPrefixedId(rec.availabilityId, P10_WORKFORCE_AVAILABILITY_ID_PREFIX)) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidIdentifier,
        `${p}.availabilityId`,
        `availabilityId must start with '${P10_WORKFORCE_AVAILABILITY_ID_PREFIX}'.`,
      );
    } else if (seenIds.has(rec.availabilityId as string)) {
      pushError(
        errors,
        P10WorkforceErrorCode.OverlappingAvailability,
        `${p}.availabilityId`,
        `Duplicate availabilityId '${String(rec.availabilityId)}'.`,
      );
    } else {
      seenIds.add(rec.availabilityId as string);
    }

    const tRes = validateP10TenantContext({
      tenantId: rec.tenantId,
      isolationMode: 'strict_row_scoped',
      source: rec.tenantSource,
    });
    if (!tRes.ok) {
      pushError(
        errors,
        P10WorkforceErrorCode.FoundationValidationFailed,
        `${p}.tenantId`,
        tRes.errors.map((e) => e.message).join('; '),
      );
    } else if (rec.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10WorkforceErrorCode.CrossTenantReference,
        `${p}.tenantId`,
        'Cross-tenant availability record rejected.',
      );
    }
    validateEmployeeRef(rec.employeeRef, expectedTenantId, `${p}.employeeRef`, errors);
    if (typeof rec.date !== 'string' || !isValidIsoDateOnly(rec.date)) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidDate,
        `${p}.date`,
        'date must be a valid Gregorian ISO date (YYYY-MM-DD).',
      );
    }
    const startMin = rec.startMinuteOfDay;
    const endMin = rec.endMinuteOfDay;
    if (
      typeof startMin !== 'number' ||
      !Number.isInteger(startMin) ||
      startMin < 0 ||
      startMin >= P10_MAX_MINUTES_PER_DAY ||
      typeof endMin !== 'number' ||
      !Number.isInteger(endMin) ||
      endMin <= startMin ||
      endMin > P10_MAX_MINUTES_PER_DAY
    ) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidAvailability,
        p,
        'startMinuteOfDay/endMinuteOfDay must define a valid non-empty half-open window within [0, 1440].',
      );
    }
    validateTimezoneContext(rec.timezone, `${p}.timezone`, errors);
    if (
      typeof rec.availabilityKind !== 'string' ||
      !VALID_AVAILABILITY_KINDS.has(rec.availabilityKind)
    ) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidAvailability,
        `${p}.availabilityKind`,
        'Unsupported availabilityKind.',
      );
    }
    if (!isSafeText(rec.sourceRef, 3, P10_MAX_WORKFORCE_TEXT_LENGTH)) {
      pushError(
        errors,
        P10WorkforceErrorCode.MissingProvenance,
        `${p}.sourceRef`,
        'Explicit availability sourceRef is required.',
      );
    }
    validRecords.push(rec as unknown as P10WorkforceAvailabilityRecord);
  }

  // Pairwise same-employee, same-date conflict detection
  for (let i = 0; i < validRecords.length; i += 1) {
    for (let j = i + 1; j < validRecords.length; j += 1) {
      const a = validRecords[i];
      const b = validRecords[j];
      if (a.employeeRef.actorId !== b.employeeRef.actorId || a.date !== b.date) continue;

      if (
        a.timezone.timeZoneId !== b.timezone.timeZoneId ||
        a.timezone.utcOffsetMinutes !== b.timezone.utcOffsetMinutes
      ) {
        pushError(
          errors,
          P10WorkforceErrorCode.TimezoneMismatch,
          `availability[${a.availabilityId},${b.availabilityId}]`,
          'Conflicting timezone contexts for same employee and date.',
        );
        continue;
      }

      const overlaps =
        a.startMinuteOfDay < b.endMinuteOfDay && b.startMinuteOfDay < a.endMinuteOfDay;
      if (!overlaps) continue;

      const involvesUnavail =
        a.availabilityKind !== 'WORKING' || b.availabilityKind !== 'WORKING';
      const involvesWorking =
        a.availabilityKind === 'WORKING' || b.availabilityKind === 'WORKING';
      if (involvesUnavail && involvesWorking) {
        pushError(
          errors,
          P10WorkforceErrorCode.LeaveOrUnavailabilityConflict,
          `availability[${a.availabilityId},${b.availabilityId}]`,
          `WORKING window conflicts with '${a.availabilityKind !== 'WORKING' ? a.availabilityKind : b.availabilityKind}' on '${a.date}'.`,
        );
      } else {
        pushError(
          errors,
          P10WorkforceErrorCode.OverlappingAvailability,
          `availability[${a.availabilityId},${b.availabilityId}]`,
          `Overlapping '${a.availabilityKind}'/'${b.availabilityKind}' windows on '${a.date}'.`,
        );
      }
    }
  }

  return finalize(records, errors);
}

// ---------------------------------------------------------------------------
// 3. Capacity Profile & Deterministic Workload Evaluation
// ---------------------------------------------------------------------------

export function validateWorkforceCapacityProfile(
  profile: unknown,
  expectedTenantId: string,
): P10WorkforceResult<P10WorkforceCapacityProfile> {
  const errors: P10WorkforceError[] = [];
  if (!scanHostileInput(profile, 'capacityProfile', errors)) {
    return finalize(null as unknown as P10WorkforceCapacityProfile, errors);
  }
  if (!isRecord(profile)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidCapacityProfile,
      'capacityProfile',
      'Object required.',
    );
    return finalize(null as unknown as P10WorkforceCapacityProfile, errors);
  }
  if (profile.contractVersion !== P10_WORKFORCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10WorkforceErrorCode.UnsupportedContractVersion,
      'capacityProfile.contractVersion',
      `contractVersion must equal '${P10_WORKFORCE_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(profile.capacityProfileId, P10_WORKFORCE_CAPACITY_PROFILE_ID_PREFIX)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidIdentifier,
      'capacityProfile.capacityProfileId',
      `capacityProfileId must start with '${P10_WORKFORCE_CAPACITY_PROFILE_ID_PREFIX}'.`,
    );
  }
  const tRes = validateP10TenantContext({
    tenantId: profile.tenantId,
    isolationMode: 'strict_row_scoped',
    source: profile.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10WorkforceErrorCode.FoundationValidationFailed,
      'capacityProfile.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (profile.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10WorkforceErrorCode.CrossTenantReference,
      'capacityProfile.tenantId',
      'Cross-tenant capacity profile rejected.',
    );
  }
  validateEmployeeRef(profile.employeeRef, expectedTenantId, 'capacityProfile.employeeRef', errors);
  validateEffectiveDateWindow(profile.effectiveWindow, 'capacityProfile.effectiveWindow', errors);

  const checkDim = (
    value: unknown,
    min: number,
    max: number,
    name: string,
  ): boolean => {
    if (value === null) return false;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidCapacityProfile,
        `capacityProfile.${name}`,
        `${name} must be null or an integer between ${min} and ${max}.`,
      );
      return false;
    }
    return true;
  };
  const d1 = checkDim(profile.maxDailyMinutes, 0, P10_MAX_MINUTES_PER_DAY, 'maxDailyMinutes');
  const d2 = checkDim(profile.maxDailyStops, 0, P10_MAX_DAILY_STOPS_LIMIT, 'maxDailyStops');
  const d3 = checkDim(profile.maxDailyBeats, 0, P10_MAX_DAILY_BEATS_LIMIT, 'maxDailyBeats');
  const d4 = checkDim(
    profile.maxConcurrentAssignments,
    1,
    P10_MAX_CONCURRENT_ASSIGNMENTS_LIMIT,
    'maxConcurrentAssignments',
  );
  if (!d1 && !d2 && !d3 && !d4) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidCapacityProfile,
      'capacityProfile',
      'At least one explicit caller-supplied capacity dimension is required.',
    );
  }
  if (
    typeof profile.versionToken !== 'string' ||
    !SAFE_VERSION_TOKEN_REGEX.test(profile.versionToken)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.VersionConflict,
      'capacityProfile.versionToken',
      'Invalid versionToken.',
    );
  }
  if (!isSafeText(profile.sourceRef, 3, P10_MAX_WORKFORCE_TEXT_LENGTH)) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingProvenance,
      'capacityProfile.sourceRef',
      'Explicit capacityProfile sourceRef is required.',
    );
  }

  return finalize(profile as unknown as P10WorkforceCapacityProfile, errors);
}

export function evaluateWorkforceCapacityAllocation(input: {
  readonly profile: P10WorkforceCapacityProfile;
  readonly date: P10IsoDate;
  readonly estimates: readonly P10WorkforceWorkloadEstimate[];
  readonly availability?: readonly P10WorkforceAvailabilityRecord[];
}): P10WorkforceResult<P10WorkforceCapacityEvaluation> {
  const errors: P10WorkforceError[] = [];
  if (!scanHostileInput(input, 'capacityEval', errors)) {
    return finalize(null as unknown as P10WorkforceCapacityEvaluation, errors);
  }
  const { profile, date, estimates } = input;
  const pRes = validateWorkforceCapacityProfile(profile, profile.tenantId);
  if (!pRes.ok) errors.push(...pRes.errors);

  const dateDn = isoDateToDayNumber(date);
  if (dateDn === null) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidDate,
      'capacityEval.date',
      'date must be a valid Gregorian ISO date (YYYY-MM-DD).',
    );
  } else if (pRes.ok && !dateWithinWindow(dateDn, profile.effectiveWindow)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidEffectiveWindow,
      'capacityEval.date',
      `date '${date}' is outside capacity profile effectiveWindow.`,
    );
  }

  let availableWorkingMinutes: number | null = null;
  if (input.availability !== undefined) {
    const aRes = validateWorkforceAvailabilitySet(input.availability, profile.tenantId);
    if (!aRes.ok) {
      errors.push(...aRes.errors);
    } else {
      const sameDay = input.availability.filter(
        (r) => r.employeeRef.actorId === profile.employeeRef.actorId && r.date === date,
      );
      if (sameDay.length > 0) {
        availableWorkingMinutes = sameDay
          .filter((r) => r.availabilityKind === 'WORKING')
          .reduce((sum, r) => sum + (r.endMinuteOfDay - r.startMinuteOfDay), 0);
      }
    }
  }

  const seenAssignmentDates = new Set<string>();
  const distinctBeats = new Set<string>();
  let totalMinutes = 0;
  let totalStops = 0;
  let matchedCount = 0;

  for (let i = 0; i < estimates.length; i += 1) {
    const est = estimates[i];
    const p = `estimates[${i}]`;
    if (!isRecord(est)) {
      pushError(errors, P10WorkforceErrorCode.InvalidWorkloadEstimate, p, 'Object required.');
      continue;
    }
    if (est.tenantId !== profile.tenantId) {
      pushError(
        errors,
        P10WorkforceErrorCode.CrossTenantReference,
        `${p}.tenantId`,
        'Cross-tenant workload estimate rejected.',
      );
      continue;
    }
    if (est.employeeActorId !== profile.employeeRef.actorId || est.date !== date) continue;

    if (!isPrefixedId(est.assignmentId, P10_WORKFORCE_ASSIGNMENT_ID_PREFIX)) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidIdentifier,
        `${p}.assignmentId`,
        `assignmentId must start with '${P10_WORKFORCE_ASSIGNMENT_ID_PREFIX}'.`,
      );
    }
    if (est.workClassification !== 'ESTIMATED_PLANNED_LOAD' || est.impliesCompletedWork !== false) {
      pushError(
        errors,
        P10WorkforceErrorCode.AuthorityBoundaryViolation,
        p,
        'Workload estimate must remain ESTIMATED_PLANNED_LOAD with impliesCompletedWork === false.',
      );
    }
    if (
      typeof est.estimatedMinutes !== 'number' ||
      !Number.isInteger(est.estimatedMinutes) ||
      est.estimatedMinutes < 0 ||
      est.estimatedMinutes > P10_MAX_MINUTES_PER_DAY
    ) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidWorkloadEstimate,
        `${p}.estimatedMinutes`,
        'estimatedMinutes must be a safe non-negative integer.',
      );
      continue;
    }
    if (
      typeof est.estimatedStops !== 'number' ||
      !Number.isInteger(est.estimatedStops) ||
      est.estimatedStops < 0 ||
      est.estimatedStops > P10_MAX_DAILY_STOPS_LIMIT
    ) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidWorkloadEstimate,
        `${p}.estimatedStops`,
        'estimatedStops must be a safe non-negative integer.',
      );
      continue;
    }
    if (!isSafeText(est.sourceRef, 3, P10_MAX_WORKFORCE_TEXT_LENGTH)) {
      pushError(
        errors,
        P10WorkforceErrorCode.MissingProvenance,
        `${p}.sourceRef`,
        'Explicit workload estimate sourceRef is required.',
      );
    }

    const dedupeKey = `${est.assignmentId}:${est.date}`;
    if (seenAssignmentDates.has(dedupeKey)) {
      pushError(
        errors,
        P10WorkforceErrorCode.DoubleCountedWorkload,
        p,
        `Duplicate workload estimate for assignment '${est.assignmentId}' on '${est.date}' (double-counting forbidden).`,
      );
      continue;
    }
    seenAssignmentDates.add(dedupeKey);
    matchedCount += 1;
    totalMinutes += est.estimatedMinutes;
    totalStops += est.estimatedStops;
    if (est.beatId !== null) distinctBeats.add(est.beatId);
  }

  if (profile.maxDailyMinutes !== null && totalMinutes > profile.maxDailyMinutes) {
    pushError(
      errors,
      P10WorkforceErrorCode.CapacityOverallocated,
      'capacityEval.totalEstimatedMinutes',
      `Estimated minutes (${totalMinutes}) exceed declared maxDailyMinutes (${profile.maxDailyMinutes}).`,
    );
  }
  if (profile.maxDailyStops !== null && totalStops > profile.maxDailyStops) {
    pushError(
      errors,
      P10WorkforceErrorCode.CapacityOverallocated,
      'capacityEval.totalEstimatedStops',
      `Estimated stops (${totalStops}) exceed declared maxDailyStops (${profile.maxDailyStops}).`,
    );
  }
  if (profile.maxDailyBeats !== null && distinctBeats.size > profile.maxDailyBeats) {
    pushError(
      errors,
      P10WorkforceErrorCode.CapacityOverallocated,
      'capacityEval.distinctBeatsCount',
      `Distinct beats (${distinctBeats.size}) exceed declared maxDailyBeats (${profile.maxDailyBeats}).`,
    );
  }
  if (
    profile.maxConcurrentAssignments !== null &&
    matchedCount > profile.maxConcurrentAssignments
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.CapacityOverallocated,
      'capacityEval.assignmentCount',
      `Concurrent assignments (${matchedCount}) exceed declared maxConcurrentAssignments (${profile.maxConcurrentAssignments}).`,
    );
  }
  if (availableWorkingMinutes !== null && totalMinutes > availableWorkingMinutes) {
    pushError(
      errors,
      availableWorkingMinutes === 0
        ? P10WorkforceErrorCode.LeaveOrUnavailabilityConflict
        : P10WorkforceErrorCode.CapacityOverallocated,
      'capacityEval.availableWorkingMinutes',
      `Estimated minutes (${totalMinutes}) exceed available WORKING minutes (${availableWorkingMinutes}) on '${date}'.`,
    );
  }

  return finalize(
    Object.freeze({
      employeeActorId: profile.employeeRef.actorId,
      date,
      totalEstimatedMinutes: totalMinutes,
      totalEstimatedStops: totalStops,
      distinctBeatsCount: distinctBeats.size,
      assignmentCount: matchedCount,
      availableWorkingMinutes,
      workloadKind: 'ESTIMATED_ONLY' as const,
      completedWorkRecorded: false as const,
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 4. Workforce Assignment Validator (Territory & Beat Assignments)
// ---------------------------------------------------------------------------

export function validateWorkforceAssignmentRecord(
  record: unknown,
  expectedTenantId: string,
  context: P10WorkforceValidationContext = {},
): P10WorkforceResult<P10WorkforceAssignmentRecord> {
  const errors: P10WorkforceError[] = [];
  if (!scanHostileInput(record, 'assignment', errors)) {
    return finalize(null as unknown as P10WorkforceAssignmentRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(errors, P10WorkforceErrorCode.MalformedInput, 'assignment', 'Object required.');
    return finalize(null as unknown as P10WorkforceAssignmentRecord, errors);
  }
  if (record.contractVersion !== P10_WORKFORCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10WorkforceErrorCode.UnsupportedContractVersion,
      'assignment.contractVersion',
      `contractVersion must equal '${P10_WORKFORCE_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(record.assignmentId, P10_WORKFORCE_ASSIGNMENT_ID_PREFIX)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidIdentifier,
      'assignment.assignmentId',
      `assignmentId must start with '${P10_WORKFORCE_ASSIGNMENT_ID_PREFIX}'.`,
    );
  }
  if (!isPrefixedId(record.assignmentVersionId, P10_WORKFORCE_ASSIGNMENT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidIdentifier,
      'assignment.assignmentVersionId',
      `assignmentVersionId must start with '${P10_WORKFORCE_ASSIGNMENT_VERSION_ID_PREFIX}'.`,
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
      P10WorkforceErrorCode.FoundationValidationFailed,
      'assignment.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  } else if (record.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10WorkforceErrorCode.CrossTenantReference,
      'assignment.tenantId',
      'Cross-tenant workforce assignment rejected.',
    );
  }
  validateEmployeeRef(record.employeeRef, expectedTenantId, 'assignment.employeeRef', errors);

  const isHistorical =
    record.status === 'SUPERSEDED' || record.status === 'CANCELLED' || record.status === 'EXPIRED';

  if (!isRecord(record.territoryRef)) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidScopeReference,
      'assignment.territoryRef',
      'territoryRef object is required.',
    );
  } else {
    if (record.territoryRef.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10WorkforceErrorCode.CrossTenantReference,
        'assignment.territoryRef.tenantId',
        'Cross-tenant territoryRef rejected.',
      );
    }
    const terRes = validateP10Identifier(
      record.territoryRef.territoryId,
      'p10_territory',
      'assignment.territoryRef.territoryId',
    );
    if (!terRes.ok) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidScopeReference,
        'assignment.territoryRef.territoryId',
        terRes.errors.map((e) => e.message).join('; '),
      );
    }
  }

  if (record.assignmentScope === 'BEAT') {
    if (!isRecord(record.beatRef)) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidScopeReference,
        'assignment.beatRef',
        'BEAT assignment requires beatRef.',
      );
    } else {
      if (record.beatRef.tenantId !== expectedTenantId) {
        pushError(
          errors,
          P10WorkforceErrorCode.CrossTenantReference,
          'assignment.beatRef.tenantId',
          'Cross-tenant beatRef rejected.',
        );
      }
      const bIdRes = validateP10Identifier(
        record.beatRef.beatId,
        'p10_beat',
        'assignment.beatRef.beatId',
      );
      if (!bIdRes.ok || !isPrefixedId(record.beatRef.beatVersionId, P10_BEAT_VERSION_ID_PREFIX)) {
        pushError(
          errors,
          P10WorkforceErrorCode.InvalidScopeReference,
          'assignment.beatRef',
          'Invalid beatRef beatId or beatVersionId.',
        );
      }
      if (
        isRecord(record.territoryRef) &&
        record.beatRef.territoryId !== record.territoryRef.territoryId
      ) {
        pushError(
          errors,
          P10WorkforceErrorCode.InvalidScopeReference,
          'assignment.beatRef.territoryId',
          'beatRef.territoryId must match territoryRef.territoryId.',
        );
      }
    }
  } else if (record.assignmentScope === 'TERRITORY') {
    if (record.beatRef !== null) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidScopeReference,
        'assignment.beatRef',
        'TERRITORY assignment must have beatRef === null.',
      );
    }
  } else {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidScopeReference,
      'assignment.assignmentScope',
      "assignmentScope must be 'TERRITORY' or 'BEAT'.",
    );
  }

  if (
    record.territoryAssignmentId !== null &&
    !isPrefixedId(record.territoryAssignmentId, P10_ASSIGNMENT_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidIdentifier,
      'assignment.territoryAssignmentId',
      `territoryAssignmentId must start with '${P10_ASSIGNMENT_ID_PREFIX}'.`,
    );
  }
  if (
    record.eligibilityId !== null &&
    !isPrefixedId(record.eligibilityId, P10_WORKFORCE_ELIGIBILITY_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidIdentifier,
      'assignment.eligibilityId',
      `eligibilityId must start with '${P10_WORKFORCE_ELIGIBILITY_ID_PREFIX}'.`,
    );
  }

  if (
    typeof record.assignmentRole !== 'string' ||
    !P10_EMPLOYEE_ASSIGNMENT_ROLES.has(record.assignmentRole as never)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidAssignmentRole,
      'assignment.assignmentRole',
      `Unsupported employee assignmentRole '${String(record.assignmentRole)}'.`,
    );
  }
  if (
    typeof record.classification !== 'string' ||
    !VALID_CLASSIFICATIONS.has(record.classification)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidClassification,
      'assignment.classification',
      `Unsupported classification '${String(record.classification)}'.`,
    );
  }
  if (
    typeof record.status !== 'string' ||
    !VALID_ASSIGNMENT_STATUSES.has(record.status)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidLifecycleStatus,
      'assignment.status',
      `Unsupported status '${String(record.status)}'.`,
    );
  }

  validateEffectiveDateWindow(record.effectiveWindow, 'assignment.effectiveWindow', errors);
  if (
    record.classification === 'TEMPORARY' &&
    isRecord(record.effectiveWindow) &&
    record.effectiveWindow.endDate === null
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidTemporaryBoundary,
      'assignment.effectiveWindow.endDate',
      'TEMPORARY workforce assignment requires an explicit finite endDate.',
    );
  }

  // Context compatibility checks
  if (context.territory !== undefined && isRecord(record.territoryRef)) {
    const t = context.territory;
    if (t.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10WorkforceErrorCode.CrossTenantReference,
        'context.territory.tenantId',
        'Resolved territory belongs to a different tenant.',
      );
    }
    if (t.territoryId !== record.territoryRef.territoryId) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidScopeReference,
        'assignment.territoryRef.territoryId',
        'territoryRef does not match resolved territory.',
      );
    }
    if (!isHistorical && t.status === 'RETIRED') {
      pushError(
        errors,
        P10WorkforceErrorCode.TerritoryLifecycleIncompatible,
        'context.territory.status',
        'Non-historical assignment cannot attach to a RETIRED territory.',
      );
    }
    if (record.status === 'ACTIVE' && (t.status === 'DRAFT' || t.status === 'SUSPENDED')) {
      pushError(
        errors,
        P10WorkforceErrorCode.TerritoryLifecycleIncompatible,
        'context.territory.status',
        `ACTIVE assignment cannot attach to a '${t.status}' territory.`,
      );
    }
  }

  if (context.beat !== undefined && isRecord(record.beatRef)) {
    const b = context.beat;
    if (b.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10WorkforceErrorCode.CrossTenantReference,
        'context.beat.tenantId',
        'Resolved Beat belongs to a different tenant.',
      );
    }
    if (
      b.beatId !== record.beatRef.beatId ||
      b.beatVersionId !== record.beatRef.beatVersionId ||
      b.territoryRef.territoryId !== record.beatRef.territoryId
    ) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidScopeReference,
        'assignment.beatRef',
        'beatRef does not match resolved Beat identity/version/territory.',
      );
    }
    if (!isHistorical && b.status === 'RETIRED') {
      pushError(
        errors,
        P10WorkforceErrorCode.BeatLifecycleIncompatible,
        'context.beat.status',
        'Non-historical assignment cannot attach to a RETIRED Beat.',
      );
    }
    if (record.status === 'ACTIVE' && (b.status === 'DRAFT' || b.status === 'VALIDATING')) {
      pushError(
        errors,
        P10WorkforceErrorCode.BeatLifecycleIncompatible,
        'context.beat.status',
        `ACTIVE assignment requires a PUBLISHED or ACTIVE Beat (received '${b.status}').`,
      );
    }
  }

  if (context.eligibility !== undefined) {
    const el = context.eligibility;
    const elRes = validateWorkforceEligibility(el, expectedTenantId, {
      asOfDate: context.asOfDate,
    });
    if (!elRes.ok) {
      errors.push(...elRes.errors);
    } else if (
      isRecord(record.employeeRef) &&
      isRecord(record.territoryRef) &&
      (el.employeeRef.actorId !== record.employeeRef.actorId ||
        el.territoryId !== record.territoryRef.territoryId ||
        el.scopeKind !== record.assignmentScope ||
        (record.assignmentScope === 'BEAT' &&
          isRecord(record.beatRef) &&
          (el.beatId !== record.beatRef.beatId ||
            el.beatVersionId !== record.beatRef.beatVersionId)))
    ) {
      pushError(
        errors,
        P10WorkforceErrorCode.IneligibleWorkforce,
        'context.eligibility',
        'Eligibility record does not match employee/scope/territory/beat of this assignment.',
      );
    } else if (record.status === 'ACTIVE' && el.eligibilityStatus !== 'ELIGIBLE') {
      pushError(
        errors,
        P10WorkforceErrorCode.IneligibleWorkforce,
        'context.eligibility.eligibilityStatus',
        `ACTIVE assignment cannot rely on '${el.eligibilityStatus}' eligibility.`,
      );
    }
  }

  if (context.territoryAssignment !== undefined) {
    const ta = context.territoryAssignment;
    if (ta.tenantId !== expectedTenantId) {
      pushError(
        errors,
        P10WorkforceErrorCode.CrossTenantReference,
        'context.territoryAssignment.tenantId',
        'Resolved P10.05 territoryAssignment belongs to a different tenant.',
      );
    } else if (
      ta.subject.kind !== 'EMPLOYEE' ||
      (isRecord(record.employeeRef) && ta.subject.actorId !== record.employeeRef.actorId) ||
      (isRecord(record.territoryRef) && ta.territoryRef.territoryId !== record.territoryRef.territoryId) ||
      (record.status === 'ACTIVE' && ta.status !== 'ACTIVE')
    ) {
      pushError(
        errors,
        P10WorkforceErrorCode.InvalidScopeReference,
        'context.territoryAssignment',
        'P10.05 territoryAssignment is incompatible with this workforce assignment.',
      );
    }
  }

  // Metadata & provenance
  if (
    typeof record.createdAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(record.createdAtUtc) ||
    typeof record.createdByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(record.createdByActorId) ||
    typeof record.lifecycleChangedAtUtc !== 'string' ||
    !isValidIsoUtcTimestamp(record.lifecycleChangedAtUtc) ||
    typeof record.lifecycleChangedByActorId !== 'string' ||
    !SAFE_ACTOR_REGEX.test(record.lifecycleChangedByActorId)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingLifecycleMetadata,
      'assignment.createdAtUtc',
      'Explicit valid creation and lifecycle timestamps/actors are required.',
    );
  }
  if (
    (record.status === 'SUSPENDED' ||
      record.status === 'SUPERSEDED' ||
      record.status === 'CANCELLED') &&
    !isSafeText(record.lifecycleReason, 3, P10_MAX_WORKFORCE_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingLifecycleMetadata,
      'assignment.lifecycleReason',
      `Status '${String(record.status)}' requires an explicit lifecycleReason.`,
    );
  }

  if (!isRecord(record.provenance)) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingProvenance,
      'assignment.provenance',
      'provenance object is required.',
    );
  } else {
    const prov = record.provenance;
    if (typeof prov.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(prov.sourceKind)) {
      pushError(
        errors,
        P10WorkforceErrorCode.MissingProvenance,
        'assignment.provenance.sourceKind',
        'Unsupported provenance sourceKind.',
      );
    }
    if (!isSafeText(prov.sourceRef, 3, P10_MAX_WORKFORCE_TEXT_LENGTH)) {
      pushError(
        errors,
        P10WorkforceErrorCode.MissingProvenance,
        'assignment.provenance.sourceRef',
        'Explicit provenance sourceRef is required.',
      );
    }
    if (prov.actorKind === ActorKind.AiAgent) {
      pushError(
        errors,
        P10WorkforceErrorCode.AiActorForbidden,
        'assignment.provenance.actorKind',
        'AI agents cannot author workforce assignments.',
      );
    }
  }

  if (record.amendmentMetadata !== null) {
    validateAmendmentMetadata(record.amendmentMetadata, 'assignment.amendmentMetadata', errors);
  }
  if (
    record.supersedesAssignmentVersionId !== null &&
    !isPrefixedId(record.supersedesAssignmentVersionId, P10_WORKFORCE_ASSIGNMENT_VERSION_ID_PREFIX)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidIdentifier,
      'assignment.supersedesAssignmentVersionId',
      `supersedesAssignmentVersionId must be null or start with '${P10_WORKFORCE_ASSIGNMENT_VERSION_ID_PREFIX}'.`,
    );
  } else if (record.supersedesAssignmentVersionId === record.assignmentVersionId) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'assignment.supersedesAssignmentVersionId',
      'Assignment version cannot supersede itself.',
    );
  }

  const btRes = validateP10BiTemporalMetadata(record.biTemporal, expectedTenantId);
  if (!btRes.ok) {
    pushError(
      errors,
      P10WorkforceErrorCode.FoundationValidationFailed,
      'assignment.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }
  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10WorkforceErrorCode.AiActorForbidden : P10WorkforceErrorCode.VersionConflict,
      'assignment.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (record.trace !== null) {
    const traceRes = validateP10TraceContext(record.trace);
    if (!traceRes.ok) {
      pushError(
        errors,
        P10WorkforceErrorCode.FoundationValidationFailed,
        'assignment.trace',
        traceRes.errors.map((e) => e.message).join('; '),
      );
    }
  }
  if (record.impliesCompletedService !== false) {
    pushError(
      errors,
      P10WorkforceErrorCode.AuthorityBoundaryViolation,
      'assignment.impliesCompletedService',
      'Workforce assignment must never claim impliesCompletedService: true.',
    );
  }
  if (record.preservesHistoricalRecord !== true) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'assignment.preservesHistoricalRecord',
      'preservesHistoricalRecord must remain strictly true.',
    );
  }

  return finalize(record as unknown as P10WorkforceAssignmentRecord, errors);
}

export function validateWorkforceAssignmentSet(
  assignments: readonly P10WorkforceAssignmentRecord[],
  expectedTenantId: string,
): P10WorkforceResult<P10WorkforceAssignmentSetSummary> {
  const errors: P10WorkforceError[] = [];
  const seenVersionIds = new Set<string>();
  const activeRecords: P10WorkforceAssignmentRecord[] = [];
  const distinctEmployees = new Set<string>();
  let compatibleOverlapsCount = 0;

  for (let i = 0; i < assignments.length; i += 1) {
    const rec = assignments[i];
    const res = validateWorkforceAssignmentRecord(rec, expectedTenantId);
    if (!res.ok) {
      errors.push(...res.errors);
      continue;
    }
    distinctEmployees.add(rec.employeeRef.actorId);
    if (seenVersionIds.has(rec.assignmentVersionId)) {
      pushError(
        errors,
        P10WorkforceErrorCode.DuplicateAssignment,
        `assignments[${i}].assignmentVersionId`,
        `Duplicate assignmentVersionId '${rec.assignmentVersionId}'.`,
      );
    } else {
      seenVersionIds.add(rec.assignmentVersionId);
    }
    if (rec.status === 'ACTIVE') activeRecords.push(rec);
  }

  for (let i = 0; i < activeRecords.length; i += 1) {
    for (let j = i + 1; j < activeRecords.length; j += 1) {
      const a = activeRecords[i];
      const b = activeRecords[j];
      if (a.employeeRef.actorId !== b.employeeRef.actorId) continue;
      if (a.assignmentScope !== b.assignmentScope) continue;
      if (!windowsOverlap(a.effectiveWindow, b.effectiveWindow)) continue;

      const sameTarget =
        a.territoryRef.territoryId === b.territoryRef.territoryId &&
        (a.assignmentScope === 'TERRITORY' || a.beatRef?.beatId === b.beatRef?.beatId);

      if (
        sameTarget &&
        a.assignmentRole === b.assignmentRole &&
        a.classification === b.classification
      ) {
        pushError(
          errors,
          P10WorkforceErrorCode.DuplicateAssignment,
          `assignments[${a.assignmentId},${b.assignmentId}]`,
          'Duplicate overlapping workforce assignment.',
        );
      } else if (
        a.assignmentRole === b.assignmentRole &&
        a.classification === 'PRIMARY' &&
        b.classification === 'PRIMARY'
      ) {
        pushError(
          errors,
          P10WorkforceErrorCode.ConflictingAssignment,
          `assignments[${a.assignmentId},${b.assignmentId}]`,
          'Conflicting overlapping PRIMARY workforce assignments.',
        );
      } else {
        compatibleOverlapsCount += 1;
      }
    }
  }

  return finalize(
    Object.freeze({
      totalRecords: assignments.length,
      activeCount: activeRecords.length,
      distinctEmployees: distinctEmployees.size,
      compatibleOverlapsCount,
      impliesCompletedService: false as const,
    }),
    errors,
  );
}

export function validateWorkforceAssignmentVersionUpdate(
  prior: P10WorkforceAssignmentRecord,
  next: P10WorkforceAssignmentRecord,
  context: P10WorkforceValidationContext = {},
): P10WorkforceResult<P10WorkforceAssignmentRecord> {
  const errors: P10WorkforceError[] = [];
  const pRes = validateWorkforceAssignmentRecord(prior, prior.tenantId);
  if (!pRes.ok) errors.push(...pRes.errors);
  const nRes = validateWorkforceAssignmentRecord(next, prior.tenantId, context);
  if (!nRes.ok) errors.push(...nRes.errors);

  if (next.assignmentId !== prior.assignmentId) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'next.assignmentId',
      'Assignment version update must preserve assignmentId.',
    );
  }
  if (next.employeeRef.actorId !== prior.employeeRef.actorId) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'next.employeeRef.actorId',
      'Assignment version update cannot reassign employeeRef.',
    );
  }
  if (
    next.assignmentScope !== prior.assignmentScope ||
    next.territoryRef.territoryId !== prior.territoryRef.territoryId ||
    next.beatRef?.beatId !== prior.beatRef?.beatId
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'next.territoryRef',
      'Assignment version update must preserve scope, territoryId, and beatId.',
    );
  }
  if (
    next.createdAtUtc !== prior.createdAtUtc ||
    next.createdByActorId !== prior.createdByActorId
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.CreationMetadataTampered,
      'next.createdAtUtc',
      'createdAtUtc and createdByActorId are immutable.',
    );
  }
  if (next.assignmentVersionId === prior.assignmentVersionId) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'next.assignmentVersionId',
      'New version must use a distinct assignmentVersionId.',
    );
  }
  if (next.supersedesAssignmentVersionId !== prior.assignmentVersionId) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'next.supersedesAssignmentVersionId',
      `New version must explicitly supersede '${prior.assignmentVersionId}'.`,
    );
  }
  if (P10_WORKFORCE_ASSIGNMENT_TERMINAL_STATUSES.has(prior.status)) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'next.status',
      `Terminal status '${prior.status}' cannot be mutated or reactivated.`,
    );
  }
  if (
    prior.status !== next.status &&
    !P10_WORKFORCE_ASSIGNMENT_TRANSITIONS[prior.status].includes(next.status)
  ) {
    pushError(
      errors,
      P10WorkforceErrorCode.InvalidLifecycleTransition,
      'next.status',
      `Transition '${prior.status}' -> '${next.status}' is not permitted.`,
    );
  }
  if (prior.status === 'ACTIVE' && next.amendmentMetadata === null) {
    pushError(
      errors,
      P10WorkforceErrorCode.MissingAmendmentMetadata,
      'next.amendmentMetadata',
      'Amending an ACTIVE workforce assignment requires explicit amendmentMetadata.',
    );
  }

  const btRes = validateP10HistoricalRevisionAppend(prior.biTemporal, next.biTemporal);
  if (!btRes.ok) {
    pushError(
      errors,
      P10WorkforceErrorCode.HistoricalRewriteForbidden,
      'next.biTemporal',
      btRes.errors.map((e) => e.message).join('; '),
    );
  }
  const concRes = validateP10ConcurrencyMetadata(next.concurrency, prior.concurrency);
  if (!concRes.ok) {
    const hasAi = concRes.errors.some((e) => e.code === 'P10_AI_ACTOR_FORBIDDEN');
    pushError(
      errors,
      hasAi ? P10WorkforceErrorCode.AiActorForbidden : P10WorkforceErrorCode.VersionConflict,
      'next.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }

  return finalize(next, errors);
}
