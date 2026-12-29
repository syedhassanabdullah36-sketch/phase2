/**
 * P10.16 — Pure, Deterministic Route Intelligence & Provider Abstraction Validators.
 *
 * DB-agnostic, isomorphic, non-mutating validators for route requests, normalized
 * provider responses, explicit unit conversions, cache freshness checks, failure
 * and fallback decisions, and time-window feasibility evaluation layered on
 * P10.01–P10.15.
 *
 * Zero wall-clock access, random values, float string parsing, storage I/O,
 * network calls, real mapping-provider integrations, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  validateP10TenantContext,
  validateP10TraceContext,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { P10PublishedPlanRecord } from './publishedBeatPlanContracts.ts';
import {
  P10_DISTANCE_UNITS,
  P10_DURATION_UNITS,
  P10_ROUTE_CACHE_KEY_PREFIX,
  P10_ROUTE_COORDINATE_SOURCES,
  P10_ROUTE_FAILURE_KINDS,
  P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
  P10_ROUTE_MAX_CACHE_TTL_SECONDS,
  P10_ROUTE_MAX_DISTANCE_METERS,
  P10_ROUTE_MAX_DURATION_SECONDS,
  P10_ROUTE_MAX_GEOMETRY_POINTS,
  P10_ROUTE_MAX_TEXT_LENGTH,
  P10_ROUTE_MAX_WAYPOINTS,
  P10_ROUTE_PROVIDER_ID_PREFIX,
  P10_ROUTE_REQUEST_FINGERPRINT_PREFIX,
  P10_ROUTE_REQUEST_ID_PREFIX,
  P10_ROUTE_RESPONSE_REF_ID_PREFIX,
  P10_ROUTE_RESULT_ID_PREFIX,
  P10_ROUTE_SUPPORTED_CRS,
  P10_ROUTE_TRAVEL_MODES,
  P10_ROUTE_WAYPOINT_ROLES,
  P10_TRAFFIC_ASSUMPTIONS,
  P10RouteIntelligenceErrorCode,
  asP10RouteCacheKey,
  asP10RouteRequestFingerprint,
  type P10RouteCacheFreshnessEvaluation,
  type P10RouteCacheKey,
  type P10RouteCacheKeyInput,
  type P10RouteCacheMetadata,
  type P10RouteFallbackDecision,
  type P10RouteFeasibilityEvaluation,
  type P10RouteFeasibilityReasonCode,
  type P10RouteFeasibilityVerdict,
  type P10RouteIntelligenceError,
  type P10RouteIntelligenceRequest,
  type P10RouteIntelligenceResult,
  type P10RouteIntelligenceResultRecord,
  type P10RouteProviderFailure,
  type P10RouteRequestFingerprint,
  type P10StopFeasibilityDetail,
  type P10StopTimeWindow,
} from './routeIntelligenceContracts.ts';
import { asP10IsoUtcTimestamp, type P10IsoUtcTimestamp } from './fieldSalesFoundationContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 12_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const REQUEST_FP_REGEX = /^rfp_[a-f0-9]{16}$/;
const CACHE_KEY_REGEX = /^rck_[a-f0-9]{16}$/;
const CONVERSION_EPSILON = 1e-6;

const VALID_TRAVEL_MODES: ReadonlySet<string> = new Set(P10_ROUTE_TRAVEL_MODES);
const VALID_DISTANCE_UNITS: ReadonlySet<string> = new Set(P10_DISTANCE_UNITS);
const VALID_DURATION_UNITS: ReadonlySet<string> = new Set(P10_DURATION_UNITS);
const VALID_TRAFFIC_ASSUMPTIONS: ReadonlySet<string> = new Set(P10_TRAFFIC_ASSUMPTIONS);
const VALID_WAYPOINT_ROLES: ReadonlySet<string> = new Set(P10_ROUTE_WAYPOINT_ROLES);
const VALID_COORD_SOURCES: ReadonlySet<string> = new Set(P10_ROUTE_COORDINATE_SOURCES);
const VALID_FAILURE_KINDS: ReadonlySet<string> = new Set(P10_ROUTE_FAILURE_KINDS);
const VALID_ADAPTER_KINDS: ReadonlySet<string> = new Set([
  'CONCEPTUAL_ADAPTER',
  'STATIC_FIXTURE_REF',
  'EXTERNAL_PROVIDER_REF',
]);

function pushError(
  errors: P10RouteIntelligenceError[],
  code: P10RouteIntelligenceErrorCode,
  path: string,
  message: string,
): void {
  errors.push({ code, path, message });
}

function finalize<T>(
  value: T,
  errors: P10RouteIntelligenceError[],
): P10RouteIntelligenceResult<T> {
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

function isValidWgs84Pair(lon: unknown, lat: unknown): boolean {
  return (
    typeof lon === 'number' &&
    typeof lat === 'number' &&
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  errors: P10RouteIntelligenceError[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.HostileInput,
        path,
        'Max scan depth exceeded.',
      );
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.HostileInput,
        path,
        'Circular reference detected.',
      );
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.HostileInput,
        path,
        'Max scan node count exceeded.',
      );
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.HostileInput,
        path,
        'Symbol keys are forbidden.',
      );
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.HostileInput,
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
          P10RouteIntelligenceErrorCode.HostileInput,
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

/** Pure isomorphic dual-lane 32-bit FNV-1a hex digest (no Node runtime APIs). */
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

// ---------------------------------------------------------------------------
// 1. Explicit Unit Conversions & Pure ISO UTC Epoch Math (Zero Wall Clock)
// ---------------------------------------------------------------------------

export function convertDistanceToMeters(
  quantity: unknown,
): P10RouteIntelligenceResult<number> {
  const errors: P10RouteIntelligenceError[] = [];
  if (!isRecord(quantity)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MalformedInput,
      'distance',
      'Distance quantity object required.',
    );
    return finalize(0, errors);
  }
  if (typeof quantity.unit !== 'string' || !VALID_DISTANCE_UNITS.has(quantity.unit)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidUnit,
      'distance.unit',
      `Unsupported distance unit '${String(quantity.unit)}'.`,
    );
    return finalize(0, errors);
  }
  if (typeof quantity.value !== 'number' || !Number.isFinite(quantity.value) || quantity.value < 0) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.NegativeOrInvalidDistance,
      'distance.value',
      'Distance value must be a finite non-negative number.',
    );
    return finalize(0, errors);
  }
  const meters = quantity.unit === 'KILOMETERS' ? quantity.value * 1_000 : quantity.value;
  if (!Number.isFinite(meters) || meters > P10_ROUTE_MAX_DISTANCE_METERS) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.NegativeOrInvalidDistance,
      'distance.value',
      `Converted distance exceeds max limit (${P10_ROUTE_MAX_DISTANCE_METERS}m).`,
    );
    return finalize(0, errors);
  }
  return finalize(meters, errors);
}

export function convertDurationToSeconds(
  quantity: unknown,
): P10RouteIntelligenceResult<number> {
  const errors: P10RouteIntelligenceError[] = [];
  if (!isRecord(quantity)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MalformedInput,
      'duration',
      'Duration quantity object required.',
    );
    return finalize(0, errors);
  }
  if (typeof quantity.unit !== 'string' || !VALID_DURATION_UNITS.has(quantity.unit)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidUnit,
      'duration.unit',
      `Unsupported duration unit '${String(quantity.unit)}'.`,
    );
    return finalize(0, errors);
  }
  if (typeof quantity.value !== 'number' || !Number.isFinite(quantity.value) || quantity.value < 0) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.NegativeOrInvalidDuration,
      'duration.value',
      'Duration value must be a finite non-negative number.',
    );
    return finalize(0, errors);
  }
  const seconds = quantity.unit === 'MINUTES' ? quantity.value * 60 : quantity.value;
  if (!Number.isFinite(seconds) || seconds > P10_ROUTE_MAX_DURATION_SECONDS) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.NegativeOrInvalidDuration,
      'duration.value',
      `Converted duration exceeds max limit (${P10_ROUTE_MAX_DURATION_SECONDS}s).`,
    );
    return finalize(0, errors);
  }
  return finalize(seconds, errors);
}

/** Pure Gregorian ISO-8601 UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`) to epoch milliseconds. */
function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

const MONTH_DAYS_COMMON = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysBeforeYear(year: number): number {
  const y = year - 1;
  return 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400);
}

const EPOCH_DAYS_1970 = daysBeforeYear(1970);

function isoUtcToEpochMs(ts: string): number {
  const year = Number(ts.slice(0, 4));
  const month = Number(ts.slice(5, 7));
  const day = Number(ts.slice(8, 10));
  const hour = Number(ts.slice(11, 13));
  const minute = Number(ts.slice(14, 16));
  const second = Number(ts.slice(17, 19));
  const ms = Number(ts.slice(20, 23));

  let days = daysBeforeYear(year) - EPOCH_DAYS_1970;
  for (let m = 1; m < month; m += 1) {
    days += m === 2 && isLeapYear(year) ? 29 : MONTH_DAYS_COMMON[m - 1];
  }
  days += day - 1;
  return (((days * 24 + hour) * 60 + minute) * 60 + second) * 1_000 + ms;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad3(n: number): string {
  return String(n).padStart(3, '0');
}

function epochMsToIsoUtc(epochMs: number): P10IsoUtcTimestamp {
  const totalSec = Math.floor(epochMs / 1_000);
  const ms = ((epochMs % 1_000) + 1_000) % 1_000;
  let days = Math.floor(totalSec / 86_400);
  let remSec = totalSec - days * 86_400;
  const hour = Math.floor(remSec / 3_600);
  remSec -= hour * 3_600;
  const minute = Math.floor(remSec / 60);
  const second = remSec - minute * 60;

  let year = 1970;
  while (true) {
    const dim = isLeapYear(year) ? 366 : 365;
    if (days >= dim) {
      days -= dim;
      year += 1;
    } else if (days < 0) {
      year -= 1;
      days += isLeapYear(year) ? 366 : 365;
    } else {
      break;
    }
  }
  let month = 1;
  while (month <= 12) {
    const dim = month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS_COMMON[month - 1];
    if (days >= dim) {
      days -= dim;
      month += 1;
    } else {
      break;
    }
  }
  const day = days + 1;
  return asP10IsoUtcTimestamp(
    `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}.${pad3(ms)}Z`,
  );
}

// ---------------------------------------------------------------------------
// 2. Deterministic Request Fingerprint & Cache Key
// ---------------------------------------------------------------------------

export function computeRouteRequestFingerprint(
  req: Pick<
    P10RouteIntelligenceRequest,
    | 'tenantId'
    | 'publicationId'
    | 'publicationVersionId'
    | 'planId'
    | 'originalPlanVersionId'
    | 'expectedStopOrder'
    | 'waypoints'
    | 'travelMode'
    | 'departure'
    | 'requestedDistanceUnit'
    | 'requestedDurationUnit'
  >,
): P10RouteRequestFingerprint {
  const canonical = [
    P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
    req.tenantId,
    req.publicationId,
    req.publicationVersionId,
    req.planId,
    req.originalPlanVersionId,
    req.expectedStopOrder.join(','),
    req.waypoints
      .map(
        (w) =>
          `${w.role}:${w.stopId ?? 'null'}:${w.sequencePosition ?? 'null'}:${w.crs}:${w.longitude}:${w.latitude}:${w.coordinateSource}`,
      )
      .join(';'),
    req.travelMode,
    req.departure.departureAtUtc,
    req.departure.timezone.timeZoneId,
    String(req.departure.timezone.utcOffsetMinutes),
    req.departure.trafficAssumption,
    req.requestedDistanceUnit,
    req.requestedDurationUnit,
  ].join('||');
  return asP10RouteRequestFingerprint(
    `${P10_ROUTE_REQUEST_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`,
  );
}

export function computeRouteCacheKey(input: P10RouteCacheKeyInput): P10RouteCacheKey {
  const canonical = [
    P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION,
    input.tenantId,
    input.publicationId,
    input.publicationVersionId,
    input.requestFingerprint,
    input.travelMode,
    input.providerId,
    input.providerVersion,
    input.departureAtUtc,
  ].join('||');
  return asP10RouteCacheKey(`${P10_ROUTE_CACHE_KEY_PREFIX}${fnv1aHex64(canonical)}`);
}

// ---------------------------------------------------------------------------
// 3. Route Request Validator
// ---------------------------------------------------------------------------

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function validateRouteIntelligenceRequest(
  request: unknown,
  publication: P10PublishedPlanRecord,
  expectedTenantId: string,
): P10RouteIntelligenceResult<P10RouteIntelligenceRequest> {
  const errors: P10RouteIntelligenceError[] = [];
  if (!scanHostileInput(request, 'request', errors)) {
    return finalize(null as unknown as P10RouteIntelligenceRequest, errors);
  }
  if (!isRecord(request)) {
    pushError(errors, P10RouteIntelligenceErrorCode.MalformedInput, 'request', 'Object required.');
    return finalize(null as unknown as P10RouteIntelligenceRequest, errors);
  }

  if (request.contractVersion !== P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.UnsupportedContractVersion,
      'request.contractVersion',
      `contractVersion must equal '${P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(request.requestId, P10_ROUTE_REQUEST_ID_PREFIX)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidIdentifier,
      'request.requestId',
      `requestId must start with '${P10_ROUTE_REQUEST_ID_PREFIX}'.`,
    );
  }
  if (request.tenantId !== expectedTenantId || publication.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.CrossTenantReference,
      'request.tenantId',
      'Cross-tenant route request or publication rejected.',
    );
  }

  const tRes = validateP10TenantContext({
    tenantId: request.tenantId,
    isolationMode: 'strict_row_scoped',
    source: request.tenantSource,
  });
  if (!tRes.ok) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.FoundationValidationFailed,
      'request.tenantId',
      tRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (
    request.publicationId !== publication.publicationId ||
    request.publicationVersionId !== publication.publicationVersionId ||
    request.planId !== publication.planId ||
    request.originalPlanVersionId !== publication.originalPlanVersionId
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.PlanVersionMismatch,
      'request.publicationVersionId',
      'Route request must match exact published daily plan version references.',
    );
  }

  if (typeof request.travelMode !== 'string' || !VALID_TRAVEL_MODES.has(request.travelMode)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.UnsupportedTravelMode,
      'request.travelMode',
      `Unsupported travelMode '${String(request.travelMode)}'.`,
    );
  }
  if (
    typeof request.requestedDistanceUnit !== 'string' ||
    !VALID_DISTANCE_UNITS.has(request.requestedDistanceUnit)
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidUnit,
      'request.requestedDistanceUnit',
      `Unsupported distance unit '${String(request.requestedDistanceUnit)}'.`,
    );
  }
  if (
    typeof request.requestedDurationUnit !== 'string' ||
    !VALID_DURATION_UNITS.has(request.requestedDurationUnit)
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidUnit,
      'request.requestedDurationUnit',
      `Unsupported duration unit '${String(request.requestedDurationUnit)}'.`,
    );
  }

  if (request.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.AiActorForbidden,
      'request.actorKind',
      'AI agents cannot initiate authoritative route intelligence requests.',
    );
  }
  if (!SAFE_ACTOR_REGEX.test(String(request.actorId))) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MissingProvenance,
      'request.actorId',
      'Invalid actorId.',
    );
  }
  if (!isValidIsoUtcTimestamp(request.requestedAtUtc)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.TimestampContradiction,
      'request.requestedAtUtc',
      'Valid ISO UTC requestedAtUtc is required.',
    );
  }

  // Departure & timezone context
  if (!isRecord(request.departure)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MalformedInput,
      'request.departure',
      'departure object required.',
    );
  } else {
    if (!isValidIsoUtcTimestamp(request.departure.departureAtUtc)) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.TimestampContradiction,
        'request.departure.departureAtUtc',
        'Valid ISO UTC departureAtUtc is required.',
      );
    }
    if (
      typeof request.departure.trafficAssumption !== 'string' ||
      !VALID_TRAFFIC_ASSUMPTIONS.has(request.departure.trafficAssumption)
    ) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.MalformedInput,
        'request.departure.trafficAssumption',
        'Invalid trafficAssumption.',
      );
    }
    if (request.departure.isLiveTrafficData !== false) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation,
        'request.departure.isLiveTrafficData',
        'isLiveTrafficData must be false in pure contract layer.',
      );
    }
    const tz = request.departure.timezone;
    if (
      !isRecord(tz) ||
      !isSafeText(tz.timeZoneId, 2, 100) ||
      typeof tz.utcOffsetMinutes !== 'number' ||
      !Number.isInteger(tz.utcOffsetMinutes) ||
      tz.utcOffsetMinutes < -840 ||
      tz.utcOffsetMinutes > 840
    ) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.InvalidTimezoneContext,
        'request.departure.timezone',
        'Explicit timezone with valid timeZoneId and integer utcOffsetMinutes (-840..840) is required.',
      );
    }
  }

  // Published stop order guard (never silently reorder)
  const publishedStopIds = publication.stops.map((s) => s.stopId);
  if (!Array.isArray(request.expectedStopOrder)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MalformedInput,
      'request.expectedStopOrder',
      'expectedStopOrder array required.',
    );
  } else if (!sameStringArray(request.expectedStopOrder as string[], publishedStopIds)) {
    const reqSet = new Set(request.expectedStopOrder as string[]);
    const isPerm =
      reqSet.size === publishedStopIds.length &&
      publishedStopIds.every((id) => reqSet.has(id));
    pushError(
      errors,
      isPerm
        ? P10RouteIntelligenceErrorCode.SilentStopReorderForbidden
        : P10RouteIntelligenceErrorCode.StopOrderMismatch,
      'request.expectedStopOrder',
      isPerm
        ? 'Request reorders published daily plan stops.'
        : 'expectedStopOrder does not match published daily plan stops.',
    );
  }

  // Waypoints validation
  if (!Array.isArray(request.waypoints) || request.waypoints.length < 2) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MalformedInput,
      'request.waypoints',
      'At least two waypoints (origin and stop/destination) are required.',
    );
  } else if (request.waypoints.length > P10_ROUTE_MAX_WAYPOINTS) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MalformedInput,
      'request.waypoints',
      `Waypoints exceed max limit (${P10_ROUTE_MAX_WAYPOINTS}).`,
    );
  } else {
    const stopWaypointIds: string[] = [];
    for (let i = 0; i < request.waypoints.length; i += 1) {
      const wp = request.waypoints[i];
      const path = `request.waypoints[${i}]`;
      if (!isRecord(wp)) {
        pushError(errors, P10RouteIntelligenceErrorCode.MalformedInput, path, 'Object required.');
        continue;
      }
      if (typeof wp.role !== 'string' || !VALID_WAYPOINT_ROLES.has(wp.role)) {
        pushError(errors, P10RouteIntelligenceErrorCode.MalformedInput, `${path}.role`, 'Invalid role.');
      }
      if (wp.crs !== P10_ROUTE_SUPPORTED_CRS) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.UnsupportedCrs,
          `${path}.crs`,
          `CRS must equal '${P10_ROUTE_SUPPORTED_CRS}'.`,
        );
      }
      if (!isValidWgs84Pair(wp.longitude, wp.latitude)) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.InvalidCoordinates,
          path,
          'Invalid WGS84 coordinates (lon -180..180, lat -90..90).',
        );
      }
      if (
        typeof wp.coordinateSource !== 'string' ||
        !VALID_COORD_SOURCES.has(wp.coordinateSource)
      ) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.MissingProvenance,
          `${path}.coordinateSource`,
          'Invalid coordinateSource.',
        );
      }
      if (!isSafeText(wp.provenanceRef, 3, P10_ROUTE_MAX_TEXT_LENGTH)) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.MissingProvenance,
          `${path}.provenanceRef`,
          'Non-empty provenanceRef is required for every waypoint.',
        );
      }
      if (isRecord(wp.customerRef) && wp.customerRef.tenantId !== expectedTenantId) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.CrossTenantReference,
          `${path}.customerRef.tenantId`,
          'Cross-tenant customer reference inside route waypoint.',
        );
      }
      if (wp.role === 'STOP') {
        if (typeof wp.stopId !== 'string' || wp.stopId.length === 0) {
          pushError(
            errors,
            P10RouteIntelligenceErrorCode.StopOrderMismatch,
            `${path}.stopId`,
            'STOP waypoint requires stopId.',
          );
        } else {
          stopWaypointIds.push(wp.stopId);
        }
      }
    }
    if (!sameStringArray(stopWaypointIds, publishedStopIds)) {
      const wpSet = new Set(stopWaypointIds);
      const isPerm =
        wpSet.size === publishedStopIds.length &&
        publishedStopIds.every((id) => wpSet.has(id));
      pushError(
        errors,
        isPerm
          ? P10RouteIntelligenceErrorCode.SilentStopReorderForbidden
          : P10RouteIntelligenceErrorCode.StopOrderMismatch,
        'request.waypoints',
        isPerm
          ? 'STOP waypoints silently reorder published daily plan stops.'
          : 'STOP waypoints do not match published daily plan stops in exact order.',
      );
    }
  }

  if (request.silentlyReordersPublishedStops !== false) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation,
      'request.silentlyReordersPublishedStops',
      'silentlyReordersPublishedStops must be false.',
    );
  }

  const traceRes = validateP10TraceContext(request.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.FoundationValidationFailed,
      'request.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  if (
    typeof request.requestFingerprint !== 'string' ||
    !REQUEST_FP_REGEX.test(request.requestFingerprint)
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.RequestFingerprintMismatch,
      'request.requestFingerprint',
      'Invalid requestFingerprint format.',
    );
  } else if (errors.length === 0) {
    const computed = computeRouteRequestFingerprint(
      request as unknown as P10RouteIntelligenceRequest,
    );
    if (request.requestFingerprint !== computed) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.RequestFingerprintMismatch,
        'request.requestFingerprint',
        'requestFingerprint does not match canonical request inputs.',
      );
    }
  }

  return finalize(request as unknown as P10RouteIntelligenceRequest, errors);
}

// ---------------------------------------------------------------------------
// 4. Normalized Provider Result Validator
// ---------------------------------------------------------------------------

export function validateRouteIntelligenceResult(
  result: unknown,
  request: P10RouteIntelligenceRequest,
  expectedTenantId: string,
): P10RouteIntelligenceResult<P10RouteIntelligenceResultRecord> {
  const errors: P10RouteIntelligenceError[] = [];
  if (!scanHostileInput(result, 'result', errors)) {
    return finalize(null as unknown as P10RouteIntelligenceResultRecord, errors);
  }
  if (!isRecord(result)) {
    pushError(errors, P10RouteIntelligenceErrorCode.MalformedInput, 'result', 'Object required.');
    return finalize(null as unknown as P10RouteIntelligenceResultRecord, errors);
  }

  if (result.contractVersion !== P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.UnsupportedContractVersion,
      'result.contractVersion',
      `contractVersion must equal '${P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION}'.`,
    );
  }
  if (!isPrefixedId(result.resultId, P10_ROUTE_RESULT_ID_PREFIX)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidIdentifier,
      'result.resultId',
      `resultId must start with '${P10_ROUTE_RESULT_ID_PREFIX}'.`,
    );
  }
  if (result.tenantId !== expectedTenantId || request.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.CrossTenantReference,
      'result.tenantId',
      'Cross-tenant route result rejected.',
    );
  }
  if (
    result.requestId !== request.requestId ||
    result.requestFingerprint !== request.requestFingerprint ||
    result.publicationId !== request.publicationId ||
    result.publicationVersionId !== request.publicationVersionId ||
    result.travelMode !== request.travelMode
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.PlanVersionMismatch,
      'result',
      'Route result does not match originating request identity, fingerprint, plan version, or travelMode.',
    );
  }
  if (!isValidIsoUtcTimestamp(result.calculatedAtUtc)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.TimestampContradiction,
      'result.calculatedAtUtc',
      'Valid ISO UTC calculatedAtUtc is required.',
    );
  }

  // Provider metadata
  if (!isRecord(result.provider)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidProviderMetadata,
      'result.provider',
      'provider metadata object required.',
    );
  } else {
    if (!isPrefixedId(result.provider.providerId, P10_ROUTE_PROVIDER_ID_PREFIX)) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.InvalidProviderMetadata,
        'result.provider.providerId',
        `providerId must start with '${P10_ROUTE_PROVIDER_ID_PREFIX}'.`,
      );
    }
    if (!isSafeText(result.provider.providerName, 2, 120)) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.InvalidProviderMetadata,
        'result.provider.providerName',
        'providerName required.',
      );
    }
    if (!isSafeText(result.provider.providerVersion, 1, 64)) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.InvalidProviderMetadata,
        'result.provider.providerVersion',
        'providerVersion required.',
      );
    }
    if (
      typeof result.provider.adapterKind !== 'string' ||
      !VALID_ADAPTER_KINDS.has(result.provider.adapterKind)
    ) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.InvalidProviderMetadata,
        'result.provider.adapterKind',
        'Invalid adapterKind.',
      );
    }
    if (result.provider.isLiveIntegration !== false) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation,
        'result.provider.isLiveIntegration',
        'isLiveIntegration must be false in pure contract layer.',
      );
    }
    if (!isPrefixedId(result.provider.responseRefId, P10_ROUTE_RESPONSE_REF_ID_PREFIX)) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.InvalidProviderMetadata,
        'result.provider.responseRefId',
        `responseRefId must start with '${P10_ROUTE_RESPONSE_REF_ID_PREFIX}'.`,
      );
    }
  }

  // Stop order preservation check
  if (!Array.isArray(result.orderedStopIds)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidProviderResponse,
      'result.orderedStopIds',
      'orderedStopIds array required.',
    );
  } else if (!sameStringArray(result.orderedStopIds as string[], request.expectedStopOrder)) {
    const resSet = new Set(result.orderedStopIds as string[]);
    const isPerm =
      resSet.size === request.expectedStopOrder.length &&
      request.expectedStopOrder.every((id) => resSet.has(id));
    pushError(
      errors,
      isPerm
        ? P10RouteIntelligenceErrorCode.SilentStopReorderForbidden
        : P10RouteIntelligenceErrorCode.StopOrderMismatch,
      'result.orderedStopIds',
      isPerm
        ? 'Provider response silently reordered published daily plan stops.'
        : 'Provider response orderedStopIds do not match expectedStopOrder.',
    );
  }

  // Legs normalization and unit checks
  const expectedLegCount = Math.max(0, request.waypoints.length - 1);
  let hasMissingDist = false;
  let hasMissingDur = false;
  let distSum = 0;
  let durSum = 0;

  if (!Array.isArray(result.legs) || result.legs.length !== expectedLegCount) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidProviderResponse,
      'result.legs',
      `Expected ${expectedLegCount} legs for ${request.waypoints.length} waypoints.`,
    );
  } else {
    for (let i = 0; i < result.legs.length; i += 1) {
      const leg = result.legs[i];
      const path = `result.legs[${i}]`;
      if (!isRecord(leg)) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.InvalidProviderResponse,
          path,
          'Leg object required.',
        );
        continue;
      }
      if (
        leg.legIndex !== i ||
        leg.fromWaypointIndex !== i ||
        leg.toWaypointIndex !== i + 1 ||
        leg.fromStopId !== request.waypoints[i].stopId ||
        leg.toStopId !== request.waypoints[i + 1].stopId
      ) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.InvalidProviderResponse,
          path,
          'Leg indices or stop references do not match request waypoint sequence.',
        );
      }
      if (leg.durationKind !== 'ESTIMATED_TRAVEL') {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation,
          `${path}.durationKind`,
          'durationKind must equal ESTIMATED_TRAVEL.',
        );
      }
      if (leg.actualTravelDurationSeconds !== null) {
        if (
          typeof leg.actualTravelDurationSeconds !== 'number' ||
          !Number.isFinite(leg.actualTravelDurationSeconds) ||
          leg.actualTravelDurationSeconds < 0
        ) {
          pushError(
            errors,
            P10RouteIntelligenceErrorCode.NegativeOrInvalidDuration,
            `${path}.actualTravelDurationSeconds`,
            'actualTravelDurationSeconds must be null or finite non-negative number.',
          );
        }
      }

      // Distance
      if (leg.distance === null || leg.normalizedDistanceMeters === null) {
        if (leg.distance !== null || leg.normalizedDistanceMeters !== null) {
          pushError(
            errors,
            P10RouteIntelligenceErrorCode.InvalidProviderResponse,
            `${path}.distance`,
            'distance and normalizedDistanceMeters must both be null or both present.',
          );
        }
        hasMissingDist = true;
      } else {
        const dConv = convertDistanceToMeters(leg.distance);
        if (!dConv.ok) {
          errors.push(...dConv.errors);
        } else if (
          typeof leg.normalizedDistanceMeters !== 'number' ||
          !Number.isFinite(leg.normalizedDistanceMeters) ||
          Math.abs(leg.normalizedDistanceMeters - dConv.value) > CONVERSION_EPSILON
        ) {
          pushError(
            errors,
            P10RouteIntelligenceErrorCode.InvalidProviderResponse,
            `${path}.normalizedDistanceMeters`,
            'normalizedDistanceMeters does not match converted distance quantity.',
          );
        } else {
          distSum += dConv.value;
        }
      }

      // Estimated travel duration
      if (
        leg.estimatedTravelDuration === null ||
        leg.normalizedEstimatedTravelSeconds === null
      ) {
        if (
          leg.estimatedTravelDuration !== null ||
          leg.normalizedEstimatedTravelSeconds !== null
        ) {
          pushError(
            errors,
            P10RouteIntelligenceErrorCode.InvalidProviderResponse,
            `${path}.estimatedTravelDuration`,
            'estimatedTravelDuration and normalizedEstimatedTravelSeconds must both be null or both present.',
          );
        }
        hasMissingDur = true;
      } else {
        const tConv = convertDurationToSeconds(leg.estimatedTravelDuration);
        if (!tConv.ok) {
          errors.push(...tConv.errors);
        } else if (
          typeof leg.normalizedEstimatedTravelSeconds !== 'number' ||
          !Number.isFinite(leg.normalizedEstimatedTravelSeconds) ||
          Math.abs(leg.normalizedEstimatedTravelSeconds - tConv.value) > CONVERSION_EPSILON
        ) {
          pushError(
            errors,
            P10RouteIntelligenceErrorCode.InvalidProviderResponse,
            `${path}.normalizedEstimatedTravelSeconds`,
            'normalizedEstimatedTravelSeconds does not match converted duration quantity.',
          );
        } else {
          durSum += tConv.value;
        }
      }

      // Optional LineString geometry
      if (leg.geometry !== null) {
        if (
          !isRecord(leg.geometry) ||
          leg.geometry.type !== 'LineString' ||
          leg.geometry.crs !== P10_ROUTE_SUPPORTED_CRS ||
          !Array.isArray(leg.geometry.coordinates) ||
          leg.geometry.coordinates.length < 2 ||
          leg.geometry.coordinates.length > P10_ROUTE_MAX_GEOMETRY_POINTS
        ) {
          pushError(
            errors,
            P10RouteIntelligenceErrorCode.InvalidGeometry,
            `${path}.geometry`,
            'Invalid LineString geometry envelope.',
          );
        } else {
          for (const pt of leg.geometry.coordinates) {
            if (!Array.isArray(pt) || pt.length !== 2 || !isValidWgs84Pair(pt[0], pt[1])) {
              pushError(
                errors,
                P10RouteIntelligenceErrorCode.InvalidGeometry,
                `${path}.geometry.coordinates`,
                'Geometry contains invalid WGS84 coordinate pair.',
              );
              break;
            }
          }
        }
      }
    }

    // Totals guard: never treat missing estimates as zero!
    if (hasMissingDist && result.totalDistanceMeters !== null) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.UnavailableEstimateAsZeroForbidden,
        'result.totalDistanceMeters',
        'totalDistanceMeters must be null when any leg distance is unavailable.',
      );
    } else if (
      !hasMissingDist &&
      (typeof result.totalDistanceMeters !== 'number' ||
        Math.abs(result.totalDistanceMeters - distSum) > CONVERSION_EPSILON)
    ) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.InvalidProviderResponse,
        'result.totalDistanceMeters',
        'totalDistanceMeters does not equal sum of normalized leg distances.',
      );
    }

    if (hasMissingDur && result.totalEstimatedTravelSeconds !== null) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.UnavailableEstimateAsZeroForbidden,
        'result.totalEstimatedTravelSeconds',
        'totalEstimatedTravelSeconds must be null when any leg travel estimate is unavailable.',
      );
    } else if (
      !hasMissingDur &&
      (typeof result.totalEstimatedTravelSeconds !== 'number' ||
        Math.abs(result.totalEstimatedTravelSeconds - durSum) > CONVERSION_EPSILON)
    ) {
      pushError(
        errors,
        P10RouteIntelligenceErrorCode.InvalidProviderResponse,
        'result.totalEstimatedTravelSeconds',
        'totalEstimatedTravelSeconds does not equal sum of normalized leg durations.',
      );
    }
  }

  if (
    result.estimatedTravelDistinctFromActual !== true ||
    result.serviceDurationExcludedFromTravel !== true ||
    result.impliesLiveProviderData !== false ||
    result.silentlyReordersPublishedStops !== false ||
    result.claimsActualTravelTime !== false
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation,
      'result',
      'Route result boundary flags tampered.',
    );
  }

  const traceRes = validateP10TraceContext(result.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.FoundationValidationFailed,
      'result.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  return finalize(result as unknown as P10RouteIntelligenceResultRecord, errors);
}

// ---------------------------------------------------------------------------
// 5. Provider Failure & Fallback Semantics
// ---------------------------------------------------------------------------

export function validateRouteProviderFailure(
  failure: unknown,
  expectedTenantId: string,
): P10RouteIntelligenceResult<P10RouteProviderFailure> {
  const errors: P10RouteIntelligenceError[] = [];
  if (!scanHostileInput(failure, 'failure', errors)) {
    return finalize(null as unknown as P10RouteProviderFailure, errors);
  }
  if (!isRecord(failure)) {
    pushError(errors, P10RouteIntelligenceErrorCode.MalformedInput, 'failure', 'Object required.');
    return finalize(null as unknown as P10RouteProviderFailure, errors);
  }
  if (failure.tenantId !== expectedTenantId) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.CrossTenantReference,
      'failure.tenantId',
      'Cross-tenant provider failure rejected.',
    );
  }
  if (!isPrefixedId(failure.requestId, P10_ROUTE_REQUEST_ID_PREFIX)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidIdentifier,
      'failure.requestId',
      'Invalid requestId.',
    );
  }
  if (typeof failure.failureKind !== 'string' || !VALID_FAILURE_KINDS.has(failure.failureKind)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MalformedInput,
      'failure.failureKind',
      `Invalid failureKind '${String(failure.failureKind)}'.`,
    );
  }
  if (!isPrefixedId(failure.providerId, P10_ROUTE_PROVIDER_ID_PREFIX)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidProviderMetadata,
      'failure.providerId',
      'Invalid providerId.',
    );
  }
  if (!isSafeText(failure.providerVersion, 1, 64)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidProviderMetadata,
      'failure.providerVersion',
      'Invalid providerVersion.',
    );
  }
  if (!isValidIsoUtcTimestamp(failure.occurredAtUtc)) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.TimestampContradiction,
      'failure.occurredAtUtc',
      'Valid ISO UTC occurredAtUtc required.',
    );
  }
  if (
    !isSafeText(failure.reasonCode, 2, 100) ||
    !isSafeText(failure.message, 3, P10_ROUTE_MAX_TEXT_LENGTH)
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.MissingProvenance,
      'failure.message',
      'Explicit reasonCode and message are required.',
    );
  }
  if (
    failure.beatExecutionCanContinue !== true ||
    failure.treatedAsZeroDuration !== false
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.AuthorityBoundaryViolation,
      'failure',
      'Provider failure must allow Beat execution to continue and must never be treated as zero duration.',
    );
  }
  const traceRes = validateP10TraceContext(failure.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.FoundationValidationFailed,
      'failure.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }
  return finalize(failure as unknown as P10RouteProviderFailure, errors);
}

export function buildRouteFallbackDecision(
  request: P10RouteIntelligenceRequest,
  failure: P10RouteProviderFailure,
  hasAlternateProviderRef = false,
): P10RouteIntelligenceResult<P10RouteFallbackDecision> {
  const fRes = validateRouteProviderFailure(failure, request.tenantId);
  if (!fRes.ok) {
    return finalize(null as unknown as P10RouteFallbackDecision, [...fRes.errors]);
  }
  if (failure.requestId !== request.requestId) {
    return finalize(null as unknown as P10RouteFallbackDecision, [
      {
        code: P10RouteIntelligenceErrorCode.PlanVersionMismatch,
        path: 'failure.requestId',
        message: 'Failure requestId does not match request.',
      },
    ]);
  }
  const fallbackMode =
    failure.fallbackEligible && hasAlternateProviderRef
      ? 'TRY_ALTERNATE_PROVIDER_REF'
      : 'CONTINUE_WITHOUT_ROUTE_ESTIMATE';
  return finalize(
    Object.freeze({
      requestId: request.requestId,
      tenantId: request.tenantId,
      failure: fRes.value,
      fallbackMode,
      beatExecutionBlocked: false as const,
      zeroDurationAssumed: false as const,
      inventedEstimateUsed: false as const,
    }),
    [],
  );
}

// ---------------------------------------------------------------------------
// 6. Cache & Freshness Evaluator (Contracts Only — No Actual Cache)
// ---------------------------------------------------------------------------

export function evaluateRouteCacheFreshness(
  cache: P10RouteCacheMetadata,
  expectedRequest: P10RouteIntelligenceRequest,
  expectedProviderId: string,
  expectedProviderVersion: string,
  evaluatedAtUtc: P10IsoUtcTimestamp,
): P10RouteIntelligenceResult<P10RouteCacheFreshnessEvaluation> {
  const errors: P10RouteIntelligenceError[] = [];
  if (
    !CACHE_KEY_REGEX.test(cache.cacheKey) ||
    cache.isActualCacheImplementation !== false ||
    !isValidIsoUtcTimestamp(cache.createdAtUtc) ||
    !isValidIsoUtcTimestamp(cache.expiresAtUtc) ||
    !isValidIsoUtcTimestamp(evaluatedAtUtc) ||
    typeof cache.ttlSeconds !== 'number' ||
    !Number.isInteger(cache.ttlSeconds) ||
    cache.ttlSeconds < 0 ||
    cache.ttlSeconds > P10_ROUTE_MAX_CACHE_TTL_SECONDS ||
    cache.expiresAtUtc < cache.createdAtUtc
  ) {
    pushError(
      errors,
      P10RouteIntelligenceErrorCode.InvalidCacheMetadata,
      'cache',
      'Invalid cache metadata, key format, TTL bounds, or timestamps.',
    );
    return finalize(null as unknown as P10RouteCacheFreshnessEvaluation, errors);
  }

  const expectedKey = computeRouteCacheKey({
    tenantId: expectedRequest.tenantId,
    publicationId: expectedRequest.publicationId,
    publicationVersionId: expectedRequest.publicationVersionId,
    requestFingerprint: expectedRequest.requestFingerprint,
    travelMode: expectedRequest.travelMode,
    providerId: expectedProviderId as P10RouteCacheKeyInput['providerId'],
    providerVersion: expectedProviderVersion,
    departureAtUtc: expectedRequest.departure.departureAtUtc,
  });

  if (
    cache.tenantId !== expectedRequest.tenantId ||
    cache.requestFingerprint !== expectedRequest.requestFingerprint ||
    cache.publicationId !== expectedRequest.publicationId ||
    cache.publicationVersionId !== expectedRequest.publicationVersionId ||
    cache.travelMode !== expectedRequest.travelMode ||
    cache.providerId !== expectedProviderId ||
    cache.providerVersion !== expectedProviderVersion ||
    cache.cacheKey !== expectedKey
  ) {
    return finalize(
      Object.freeze({
        cacheKey: cache.cacheKey,
        status: 'INCOMPATIBLE' as const,
        isUsableAsCurrent: false,
        reason: 'Cache entry does not match tenant, plan version, request fingerprint, travelMode, or provider version.',
      }),
      errors,
    );
  }

  if (evaluatedAtUtc < cache.createdAtUtc) {
    return finalize(
      Object.freeze({
        cacheKey: cache.cacheKey,
        status: 'STALE' as const,
        isUsableAsCurrent: false,
        reason: 'Evaluation timestamp precedes cache creation timestamp.',
      }),
      errors,
    );
  }

  if (evaluatedAtUtc >= cache.expiresAtUtc || cache.ttlSeconds === 0) {
    return finalize(
      Object.freeze({
        cacheKey: cache.cacheKey,
        status: 'EXPIRED' as const,
        isUsableAsCurrent: false,
        reason: 'Cache entry has expired.',
      }),
      errors,
    );
  }

  return finalize(
    Object.freeze({
      cacheKey: cache.cacheKey,
      status: 'FRESH' as const,
      isUsableAsCurrent: true,
      reason: 'Cache entry matches exact request/provider provenance and is within TTL.',
    }),
    errors,
  );
}

// ---------------------------------------------------------------------------
// 7. Route Feasibility Evaluator (Never Silently Reorders Published Stops)
// ---------------------------------------------------------------------------

export function evaluateRouteFeasibility(
  request: P10RouteIntelligenceRequest,
  result: P10RouteIntelligenceResultRecord | null,
  stopTimeWindows: readonly P10StopTimeWindow[],
): P10RouteIntelligenceResult<P10RouteFeasibilityEvaluation> {
  const errors: P10RouteIntelligenceError[] = [];

  if (result !== null) {
    const rCheck = validateRouteIntelligenceResult(result, request, request.tenantId);
    if (!rCheck.ok) {
      return finalize(null as unknown as P10RouteFeasibilityEvaluation, [...rCheck.errors]);
    }
  }

  const windowByStopId = new Map<string, P10StopTimeWindow>();
  for (const w of stopTimeWindows) {
    windowByStopId.set(w.stopId, w);
  }

  const stopDetails: P10StopFeasibilityDetail[] = [];
  const overallReasons = new Set<P10RouteFeasibilityReasonCode>();
  let anyInfeasible = false;
  let anyUncertain = false;

  let cursorMs: number | null = isoUtcToEpochMs(request.departure.departureAtUtc);
  let travelKnownAll = true;
  let serviceKnownAll = true;
  let travelSum = 0;
  let serviceSum = 0;

  let prevWpIdx = 0;
  for (let i = 0; i < request.waypoints.length; i += 1) {
    const wp = request.waypoints[i];
    if (wp.role !== 'STOP' || wp.stopId === null) continue;

    // Sum legs from prevWpIdx -> i
    let legTravelSec: number | null = null;
    if (result === null) {
      legTravelSec = null;
    } else {
      let acc = 0;
      let missing = false;
      for (let l = prevWpIdx; l < i; l += 1) {
        const leg = result.legs[l];
        if (!leg || leg.normalizedEstimatedTravelSeconds === null) {
          missing = true;
          break;
        }
        acc += leg.normalizedEstimatedTravelSeconds;
      }
      legTravelSec = missing ? null : acc;
    }
    prevWpIdx = i;

    const reasons: P10RouteFeasibilityReasonCode[] = [];
    let stopVerdict: P10RouteFeasibilityVerdict = 'FEASIBLE';

    if (legTravelSec === null) {
      travelKnownAll = false;
      reasons.push('UNAVAILABLE_TRAVEL_ESTIMATE');
      stopVerdict = 'UNCERTAIN';
    } else {
      travelSum += legTravelSec;
    }

    const win = windowByStopId.get(wp.stopId);
    let serviceSec: number | null = null;
    let arrivalIso: P10IsoUtcTimestamp | null = null;
    let startIso: P10IsoUtcTimestamp | null = null;
    let departIso: P10IsoUtcTimestamp | null = null;

    if (!win) {
      serviceKnownAll = false;
      reasons.push('MISSING_STOP_TIME_WINDOW');
      if (stopVerdict === 'FEASIBLE') stopVerdict = 'UNCERTAIN';
    } else {
      if (
        !isValidIsoUtcTimestamp(win.earliestStartAtUtc) ||
        !isValidIsoUtcTimestamp(win.latestEndAtUtc)
      ) {
        pushError(
          errors,
          P10RouteIntelligenceErrorCode.TimestampContradiction,
          `stopTimeWindows[${wp.stopId}]`,
          'Stop time window requires valid ISO UTC timestamps.',
        );
        return finalize(null as unknown as P10RouteFeasibilityEvaluation, errors);
      }
      if (win.latestEndAtUtc < win.earliestStartAtUtc) {
        reasons.push('CONTRADICTORY_TIME_WINDOW');
        stopVerdict = 'INFEASIBLE';
      }

      if (win.serviceDuration === null) {
        serviceKnownAll = false;
        reasons.push('MISSING_SERVICE_DURATION');
        if (stopVerdict === 'FEASIBLE') stopVerdict = 'UNCERTAIN';
      } else {
        const sConv = convertDurationToSeconds(win.serviceDuration);
        if (!sConv.ok) {
          return finalize(null as unknown as P10RouteFeasibilityEvaluation, [...sConv.errors]);
        }
        serviceSec = sConv.value;
        serviceSum += serviceSec;
      }

      if (cursorMs !== null && legTravelSec !== null) {
        const arrivalMs = cursorMs + Math.round(legTravelSec * 1_000);
        arrivalIso = epochMsToIsoUtc(arrivalMs);
        const earliestMs = isoUtcToEpochMs(win.earliestStartAtUtc);
        const latestMs = isoUtcToEpochMs(win.latestEndAtUtc);

        if (arrivalMs > latestMs && win.latestEndAtUtc >= win.earliestStartAtUtc) {
          reasons.push('ARRIVAL_AFTER_WINDOW_END');
          stopVerdict = 'INFEASIBLE';
        }
        const startMs = Math.max(arrivalMs, earliestMs);
        startIso = epochMsToIsoUtc(startMs);

        if (serviceSec !== null) {
          const endMs = startMs + Math.round(serviceSec * 1_000);
          departIso = epochMsToIsoUtc(endMs);
          if (endMs > latestMs && win.latestEndAtUtc >= win.earliestStartAtUtc) {
            if (!reasons.includes('ARRIVAL_AFTER_WINDOW_END')) {
              reasons.push('SERVICE_EXCEEDS_WINDOW_END');
            }
            stopVerdict = 'INFEASIBLE';
          }
          cursorMs = endMs;
        } else {
          cursorMs = null;
        }
      } else {
        cursorMs = null;
      }
    }

    if (reasons.length === 0) {
      reasons.push('WITHIN_TIME_WINDOWS');
    }
    for (const r of reasons) overallReasons.add(r);
    if (stopVerdict === 'INFEASIBLE') anyInfeasible = true;
    if (stopVerdict === 'UNCERTAIN') anyUncertain = true;

    stopDetails.push(
      Object.freeze({
        stopId: wp.stopId,
        sequencePosition: wp.sequencePosition,
        verdict: stopVerdict,
        reasons: Object.freeze(reasons),
        travelSecondsFromPrevious: legTravelSec,
        serviceDurationSeconds: serviceSec,
        estimatedArrivalAtUtc: arrivalIso,
        estimatedServiceStartAtUtc: startIso,
        estimatedDepartureAtUtc: departIso,
      }),
    );
  }

  let verdict: P10RouteFeasibilityVerdict = 'FEASIBLE';
  if (anyInfeasible) {
    verdict = 'INFEASIBLE';
  } else if (anyUncertain) {
    verdict = 'UNCERTAIN';
  }
  if (overallReasons.size > 1 && overallReasons.has('WITHIN_TIME_WINDOWS')) {
    overallReasons.delete('WITHIN_TIME_WINDOWS');
  }

  return finalize(
    Object.freeze({
      requestId: request.requestId,
      publicationId: request.publicationId,
      publicationVersionId: request.publicationVersionId,
      verdict,
      reasons: Object.freeze([...overallReasons]),
      stopDetails: Object.freeze(stopDetails),
      totalEstimatedTravelSeconds: travelKnownAll ? travelSum : null,
      totalServiceDurationSeconds: serviceKnownAll ? serviceSum : null,
      preservesPublishedStopOrder: true as const,
      silentlyReordersPublishedStops: false as const,
      inventsTravelEstimates: false as const,
    }),
    errors,
  );
}
