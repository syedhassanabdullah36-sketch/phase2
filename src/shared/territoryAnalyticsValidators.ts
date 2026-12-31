/**
 * P10.20 — Pure, Deterministic KPI Definitions & Territory Analytics Validators
 * & Snapshot Evaluators (`p10.20.v1`).
 *
 * DB-agnostic, isomorphic, non-mutating validators and calculators enforcing:
 * - Strict tenant isolation and non-AI actor attribution.
 * - Strict separation of planned / attempted / completed / verified / missed visits.
 * - Raw GPS evidence alone NEVER counts as a verified visit.
 * - Route provider estimates NEVER count as actual travel performance.
 * - Missing source data NEVER coerces to zero (`UNAVAILABLE_NOT_ZERO`).
 * - Zero denominators return explicit `NULL_ZERO_DENOMINATOR`.
 * - Exact bigint arithmetic for ratios (bps) and paisa monetary amounts (no floats).
 * - Duplicate visit & revenue-counted attribution protection while allowing
 *   legitimate multiple servicing relationships.
 * - Explicit stale/incomplete provenance and append-only supersession history.
 * - Deterministic non-cryptographic `fnv1aHex64` fingerprints (NOT tamper-proof).
 *
 * Zero wall-clock access, random values, float string parsing, storage I/O,
 * transaction posting, AI authority, DOM, or Node I/O.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  validateP10ConcurrencyMetadata,
  validateP10TenantContext,
  validateP10TraceContext,
  validateP10ValidTimeRange,
} from './fieldSalesFoundationValidators.ts';
import { P10_FIELD_VISIT_CONTRACT_VERSION } from './fieldVisitContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { RoundingMode } from './money.ts';
import { PARTY_IDENTITY_CONTRACT_VERSION } from './partyIdentityContracts.ts';
import { P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION } from './routeIntelligenceContracts.ts';
import { P10_SALES_ATTRIBUTION_CONTRACT_VERSION } from './salesAttributionContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import {
  P10_ANALYTICS_BPS_SCALE,
  P10_ANALYTICS_FINGERPRINT_PREFIX,
  P10_ANALYTICS_MAX_AGGREGATION_INPUTS,
  P10_ANALYTICS_MAX_DATA_GAPS,
  P10_ANALYTICS_MAX_FACTS_PER_DOMAIN,
  P10_ANALYTICS_MAX_SOURCE_REFS,
  P10_ANALYTICS_MAX_TEXT_LENGTH,
  P10_ANALYTICS_SNAPSHOT_ID_PREFIX,
  P10_ANALYTICS_SNAPSHOT_TRANSITIONS,
  P10_ANALYTICS_SNAPSHOT_VERSION_ID_PREFIX,
  P10_CANONICAL_KPI_CATALOG,
  P10_KPI_DEFINITION_ID_PREFIX,
  P10_KPI_DEFINITION_TRANSITIONS,
  P10_KPI_DEFINITION_VERSION_ID_PREFIX,
  P10_KPI_KEYS,
  P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
  P10TerritoryAnalyticsErrorCode,
  asP10AnalyticsFingerprint,
  type P10AnalyticsAttributionFact,
  type P10AnalyticsCoverageCustomerFact,
  type P10AnalyticsFingerprint,
  type P10AnalyticsMetricValueState,
  type P10AnalyticsRouteComparisonFact,
  type P10AnalyticsScope,
  type P10AnalyticsSnapshotEvaluationInput,
  type P10AnalyticsSnapshotLifecycleStatus,
  type P10AnalyticsSnapshotVersionId,
  type P10KpiDefinitionVersionId,
  type P10AnalyticsSnapshotRecord,
  type P10AnalyticsSourceCompleteness,
  type P10AnalyticsSourceRef,
  type P10AnalyticsVisitFact,
  type P10AnalyticsWindow,
  type P10AnalyticsWorkforceFact,
  type P10KpiAggregationInput,
  type P10KpiAggregationResult,
  type P10KpiDefinitionLifecycleStatus,
  type P10KpiDefinitionRecord,
  type P10KpiKey,
  type P10KpiMetricResult,
  type P10TerritoryAnalyticsError,
  type P10TerritoryAnalyticsResult,
} from './territoryAnalyticsContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import { P10_WORKFORCE_CONTRACT_VERSION } from './workforceCapacityContracts.ts';

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 24_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_PERIOD_KEY_REGEX = /^[0-9]{4}-(?:0[1-9]|1[0-2])(?:-[A-Za-z0-9_-]{1,16})?$/;
const SAFE_FORMULA_VERSION_REGEX = /^[a-z0-9][a-z0-9._-]{1,40}$/;
const IANA_TZ_REGEX = /^(?:UTC|[A-Za-z]+(?:_[A-Za-z]+)*(?:\/[A-Za-z0-9_+-]+)+)$/;
const SIGNED_INTEGER_STRING_REGEX = /^-?(?:0|[1-9][0-9]*)$/;
const FP_REGEX = /^kfp_[a-f0-9]{16}$/;

const VALID_KPI_KEYS: ReadonlySet<string> = new Set(P10_KPI_KEYS);
const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set(Object.values(RoundingMode));
const VALID_DEF_STATUSES: ReadonlySet<string> = new Set([
  'DRAFT',
  'ACTIVE',
  'DEPRECATED',
  'RETIRED',
]);
const VALID_SNAPSHOT_STATUSES: ReadonlySet<string> = new Set([
  'DRAFT',
  'COMPUTED',
  'PUBLISHED',
  'SUPERSEDED',
  'VOIDED',
]);
const VALID_SCOPE_KINDS: ReadonlySet<string> = new Set([
  'TENANT',
  'TERRITORY',
  'BEAT',
  'EMPLOYEE_UNRESOLVED_P11',
]);
const ATTEMPTED_VISIT_STATUSES: ReadonlySet<string> = new Set([
  'ARRIVAL_RECORDED',
  'IN_PROGRESS',
  'OUTCOME_RECORDED',
  'COMPLETED',
  'ABANDONED',
  'REQUIRES_REVIEW',
]);
const ORDER_OR_SALE_FACT_KINDS: ReadonlySet<string> = new Set([
  'SALES_ORDER',
  'SALE',
  'INVOICE',
  'VAN_SALE',
]);

// ---------------------------------------------------------------------------
// Shared Pure Helpers (Zero Wall-Clock, Zero Random, Zero Float Parsing)
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pushError(
  errors: P10TerritoryAnalyticsError[],
  code: P10TerritoryAnalyticsErrorCode,
  field: string,
  message: string,
): void {
  errors.push(Object.freeze({ code, field, message }));
}

function finalize<T>(
  value: T,
  errors: P10TerritoryAnalyticsError[],
): P10TerritoryAnalyticsResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false, errors: Object.freeze([...errors]) });
  }
  return Object.freeze({ ok: true, value });
}

function scanHostileInput(
  root: unknown,
  field: string,
  errors: P10TerritoryAnalyticsError[],
): boolean {
  const active = new WeakSet<object>();
  let visited = 0;

  const walk = (node: unknown, path: string, depth: number): boolean => {
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.LimitExceeded,
        path,
        `Input exceeded max structural scan nodes (${MAX_SCAN_NODES}).`,
      );
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.HostileInput,
        path,
        `Input exceeded max nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      return false;
    }
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'symbol' || typeof node === 'function') {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.HostileInput,
          path,
          `Disallowed runtime type (${typeof node}).`,
        );
        return false;
      }
      return true;
    }
    if (active.has(node as object)) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.HostileInput,
        path,
        'Circular reference detected.',
      );
      return false;
    }
    active.add(node as object);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        if (!walk(node[i], `${path}[${i}]`, depth + 1)) {
          active.delete(node as object);
          return false;
        }
      }
      active.delete(node as object);
      return true;
    }

    const syms = Object.getOwnPropertySymbols(node);
    if (syms.length > 0) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.HostileInput,
        path,
        'Symbol keys are disallowed.',
      );
      active.delete(node as object);
      return false;
    }

    const keys = Object.getOwnPropertyNames(node);
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype-pollution key "${key}".`,
        );
        active.delete(node as object);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property (getter/setter) rejected for "${key}".`,
        );
        active.delete(node as object);
        return false;
      }
      if (!walk((node as Record<string, unknown>)[key], `${path}.${key}`, depth + 1)) {
        active.delete(node as object);
        return false;
      }
    }
    active.delete(node as object);
    return true;
  };

  return walk(root, field, 0);
}

function isPrefixedId(value: unknown, prefix: string): value is string {
  if (typeof value !== 'string') return false;
  if (!value.startsWith(prefix)) return false;
  if (CONTROL_CHAR_REGEX.test(value)) return false;
  const body = value.slice(prefix.length);
  return SAFE_ID_BODY_REGEX.test(body);
}

function isValidActorId(value: unknown): value is string {
  return typeof value === 'string' && !CONTROL_CHAR_REGEX.test(value) && SAFE_ACTOR_REGEX.test(value);
}

function isValidText(value: unknown, maxLen = P10_ANALYTICS_MAX_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseSignedBigInt(raw: unknown): bigint | null {
  if (typeof raw !== 'string') return null;
  if (!SIGNED_INTEGER_STRING_REGEX.test(raw)) return null;
  return BigInt(raw);
}

function bigintToSafeNumberOrNull(value: bigint): number | null {
  const min = BigInt(Number.MIN_SAFE_INTEGER);
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (value < min || value > max) return null;
  return Number(value);
}

/** Exact bigint rational division with explicit rounding mode (zero float arithmetic). */
function divideExactRational(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode,
): bigint {
  if (denominator === 0n) {
    throw new RangeError('Division by zero in divideExactRational.');
  }
  const neg = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  if (remainder === 0n) {
    return neg ? -quotient : quotient;
  }
  if (mode === RoundingMode.Trunc) {
    return neg ? -quotient : quotient;
  }
  if (mode === RoundingMode.Floor) {
    return neg ? -(quotient + 1n) : quotient;
  }
  // HalfUp
  const twiceRem = remainder * 2n;
  const rounded = twiceRem >= absDen ? quotient + 1n : quotient;
  return neg ? -rounded : rounded;
}

function computeRatioBps(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode,
): bigint {
  return divideExactRational(numerator * P10_ANALYTICS_BPS_SCALE, denominator, mode);
}

/**
 * Pure isomorphic dual-lane 32-bit FNV-1a hex digest.
 * Matches P10.11–P10.19 convention strictly for deterministic fingerprinting.
 * NOT cryptographically collision-resistant or tamper-proof.
 */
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

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function inHalfOpenWindow(
  timestampUtc: string,
  window: P10AnalyticsWindow,
): boolean {
  return timestampUtc >= window.startUtc && timestampUtc < window.endUtc;
}

function combineCompleteness(
  flags: readonly P10AnalyticsSourceCompleteness[],
): P10AnalyticsSourceCompleteness {
  if (flags.length === 0) return 'MISSING';
  if (flags.every((f) => f === 'COMPLETE')) return 'COMPLETE';
  if (flags.every((f) => f === 'MISSING')) return 'MISSING';
  if (flags.some((f) => f === 'STALE')) return 'STALE';
  return 'PARTIAL';
}

function makeUnavailableMetric(
  def: P10KpiDefinitionRecord,
  completeness: P10AnalyticsSourceCompleteness,
  reasons: readonly string[],
  options: {
    readonly valueState?: P10AnalyticsMetricValueState;
    readonly isStale?: boolean;
    readonly duplicateCountExcluded?: number;
    readonly conflictRefs?: readonly string[];
    readonly numerator?: string | null;
    readonly denominator?: string | null;
  } = {},
): P10KpiMetricResult {
  return Object.freeze({
    kpiKey: def.kpiKey,
    definitionId: def.definitionId,
    definitionVersionId: def.definitionVersionId,
    formulaVersion: def.formulaVersion,
    metricNature: def.metricNature,
    unit: def.unit,
    roundingMode: def.roundingMode,
    aggregationPolicy: def.aggregationPolicy,
    valueState: options.valueState ?? 'UNAVAILABLE_MISSING_DATA',
    numericValue: null,
    bigintStringValue: null,
    numerator: options.numerator ?? null,
    denominator: options.denominator ?? null,
    sourceCompleteness: completeness,
    isStale: options.isStale ?? completeness === 'STALE',
    duplicateCountExcluded: options.duplicateCountExcluded ?? 0,
    dataGapReasons: Object.freeze([...reasons].slice(0, P10_ANALYTICS_MAX_DATA_GAPS)),
    conflictRefs: Object.freeze([...(options.conflictRefs ?? [])]),
    advisoryOnly: true as const,
    mutatesSourceRecords: false as const,
  });
}

function makeValueMetric(
  def: P10KpiDefinitionRecord,
  params: {
    readonly numericValue: number | null;
    readonly bigintStringValue: string | null;
    readonly numerator: string | null;
    readonly denominator: string | null;
    readonly completeness: P10AnalyticsSourceCompleteness;
    readonly isStale: boolean;
    readonly duplicateCountExcluded?: number;
    readonly dataGapReasons?: readonly string[];
    readonly conflictRefs?: readonly string[];
  },
): P10KpiMetricResult {
  return Object.freeze({
    kpiKey: def.kpiKey,
    definitionId: def.definitionId,
    definitionVersionId: def.definitionVersionId,
    formulaVersion: def.formulaVersion,
    metricNature: def.metricNature,
    unit: def.unit,
    roundingMode: def.roundingMode,
    aggregationPolicy: def.aggregationPolicy,
    valueState: 'VALUE',
    numericValue: params.numericValue,
    bigintStringValue: params.bigintStringValue,
    numerator: params.numerator,
    denominator: params.denominator,
    sourceCompleteness: params.completeness,
    isStale: params.isStale,
    duplicateCountExcluded: params.duplicateCountExcluded ?? 0,
    dataGapReasons: Object.freeze(
      [...(params.dataGapReasons ?? [])].slice(0, P10_ANALYTICS_MAX_DATA_GAPS),
    ),
    conflictRefs: Object.freeze([...(params.conflictRefs ?? [])]),
    advisoryOnly: true as const,
    mutatesSourceRecords: false as const,
  });
}

// ---------------------------------------------------------------------------
// Deterministic Snapshot Fingerprinting (Non-Cryptographic)
// ---------------------------------------------------------------------------

export function computeAnalyticsSnapshotFingerprint(input: {
  readonly tenantId: string;
  readonly window: P10AnalyticsWindow;
  readonly scope: P10AnalyticsScope;
  readonly metrics: readonly P10KpiMetricResult[];
  readonly sourceRefs: readonly P10AnalyticsSourceRef[];
  readonly staleSourceDetected: boolean;
  readonly incompleteSourceDetected: boolean;
}): P10AnalyticsFingerprint {
  const sortedMetrics = [...input.metrics]
    .sort((a, b) => compareAscii(a.kpiKey, b.kpiKey))
    .map((m) =>
      [
        m.kpiKey,
        m.definitionVersionId,
        m.formulaVersion,
        m.valueState,
        m.numericValue === null ? 'null' : String(m.numericValue),
        m.bigintStringValue ?? 'null',
        m.numerator ?? 'null',
        m.denominator ?? 'null',
        m.sourceCompleteness,
        m.isStale ? '1' : '0',
        String(m.duplicateCountExcluded),
        [...m.conflictRefs].sort(compareAscii).join(','),
        [...m.dataGapReasons].sort(compareAscii).join(','),
      ].join(':'),
    )
    .join('|');

  const sortedRefs = [...input.sourceRefs]
    .map((r) =>
      [
        r.domain,
        r.entityKind,
        r.entityId,
        r.versionId ?? 'null',
        r.contractVersion ?? 'null',
        r.isStale ? '1' : '0',
        r.isIncomplete ? '1' : '0',
      ].join(':'),
    )
    .sort(compareAscii)
    .join('|');

  const canonical = [
    P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
    input.tenantId,
    input.window.startUtc,
    input.window.endUtc,
    input.window.timezone.timeZoneId,
    String(input.window.timezone.utcOffsetMinutes),
    input.window.periodKey,
    input.scope.scopeKind,
    input.scope.territoryId ?? 'null',
    input.scope.beatId ?? 'null',
    input.scope.employeeActorId ?? 'null',
    input.staleSourceDetected ? '1' : '0',
    input.incompleteSourceDetected ? '1' : '0',
    sortedMetrics,
    sortedRefs,
  ].join('||');

  return asP10AnalyticsFingerprint(
    `${P10_ANALYTICS_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`,
  );
}

// ---------------------------------------------------------------------------
// Window & Scope Validators
// ---------------------------------------------------------------------------

export function validateAnalyticsWindow(
  window: unknown,
): P10TerritoryAnalyticsResult<P10AnalyticsWindow> {
  const errors: P10TerritoryAnalyticsError[] = [];
  if (!scanHostileInput(window, 'window', errors)) {
    return finalize(null as unknown as P10AnalyticsWindow, errors);
  }
  if (!isRecord(window)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'window',
      'Analytics window must be an object.',
    );
    return finalize(null as unknown as P10AnalyticsWindow, errors);
  }

  const startUtc = window.startUtc;
  const endUtc = window.endUtc;
  if (!isValidIsoUtcTimestamp(startUtc)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'window.startUtc',
      'window.startUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (!isValidIsoUtcTimestamp(endUtc)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'window.endUtc',
      'window.endUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (
    typeof startUtc === 'string' &&
    typeof endUtc === 'string' &&
    isValidIsoUtcTimestamp(startUtc) &&
    isValidIsoUtcTimestamp(endUtc) &&
    endUtc <= startUtc
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'window.endUtc',
      'Half-open window requires endUtc strictly greater than startUtc.',
    );
  }
  if (window.startBoundaryMode !== 'INCLUSIVE') {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'window.startBoundaryMode',
      'startBoundaryMode must be INCLUSIVE.',
    );
  }
  if (window.endBoundaryMode !== 'EXCLUSIVE') {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'window.endBoundaryMode',
      'endBoundaryMode must be EXCLUSIVE.',
    );
  }
  if (
    typeof window.periodKey !== 'string' ||
    !SAFE_PERIOD_KEY_REGEX.test(window.periodKey)
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'window.periodKey',
      'periodKey must match YYYY-MM or YYYY-MM-<suffix>.',
    );
  }

  const tz = window.timezone;
  if (!isRecord(tz)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimezone,
      'window.timezone',
      'timezone context object is required.',
    );
  } else {
    if (typeof tz.timeZoneId !== 'string' || !IANA_TZ_REGEX.test(tz.timeZoneId)) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.InvalidTimezone,
        'window.timezone.timeZoneId',
        'timeZoneId must be UTC or explicit Region/City IANA identifier (no bare abbreviations).',
      );
    }
    if (
      typeof tz.utcOffsetMinutes !== 'number' ||
      !Number.isSafeInteger(tz.utcOffsetMinutes) ||
      tz.utcOffsetMinutes < -720 ||
      tz.utcOffsetMinutes > 840
    ) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.InvalidTimezone,
        'window.timezone.utcOffsetMinutes',
        'utcOffsetMinutes must be an integer between -720 and +840.',
      );
    }
    if (tz.calendarBasis !== 'local_calendar_date') {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.InvalidTimezone,
        'window.timezone.calendarBasis',
        'calendarBasis must be local_calendar_date.',
      );
    }
    if (tz.dstHandling !== 'fixed_offset_explicit') {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.InvalidTimezone,
        'window.timezone.dstHandling',
        'dstHandling must be fixed_offset_explicit.',
      );
    }
  }

  return finalize(window as unknown as P10AnalyticsWindow, errors);
}

export function validateAnalyticsScope(
  scope: unknown,
  trustedTenantId: TenantId,
): P10TerritoryAnalyticsResult<P10AnalyticsScope> {
  const errors: P10TerritoryAnalyticsError[] = [];
  if (!scanHostileInput(scope, 'scope', errors)) {
    return finalize(null as unknown as P10AnalyticsScope, errors);
  }
  if (!isRecord(scope)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidScope,
      'scope',
      'Analytics scope must be an object.',
    );
    return finalize(null as unknown as P10AnalyticsScope, errors);
  }
  if (scope.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.TenantMismatch,
      'scope.tenantId',
      'Scope tenantId does not match trustedTenantId.',
    );
  }
  if (typeof scope.scopeKind !== 'string' || !VALID_SCOPE_KINDS.has(scope.scopeKind)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidScope,
      'scope.scopeKind',
      'Unsupported analytics scopeKind.',
    );
  }
  if (scope.p11CanonicalEmployeeVerified !== false) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.NonClaimBreach,
      'scope.p11CanonicalEmployeeVerified',
      'P11 canonical employee authority does not exist in this repository.',
    );
  }
  if (scope.scopeKind === 'TERRITORY' && typeof scope.territoryId !== 'string') {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidScope,
      'scope.territoryId',
      'TERRITORY scope requires territoryId.',
    );
  }
  if (scope.scopeKind === 'BEAT' && typeof scope.beatId !== 'string') {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidScope,
      'scope.beatId',
      'BEAT scope requires beatId.',
    );
  }
  if (
    scope.scopeKind === 'EMPLOYEE_UNRESOLVED_P11' &&
    !isValidActorId(scope.employeeActorId)
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidScope,
      'scope.employeeActorId',
      'EMPLOYEE_UNRESOLVED_P11 scope requires a valid employeeActorId.',
    );
  }

  return finalize(scope as unknown as P10AnalyticsScope, errors);
}

// ---------------------------------------------------------------------------
// KPI Definition Validator & Lifecycle Transitions
// ---------------------------------------------------------------------------

export function validateKpiDefinitionRecord(
  record: unknown,
  trustedTenantId: TenantId,
): P10TerritoryAnalyticsResult<P10KpiDefinitionRecord> {
  const errors: P10TerritoryAnalyticsError[] = [];
  if (!scanHostileInput(record, 'definition', errors)) {
    return finalize(null as unknown as P10KpiDefinitionRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition',
      'KPI definition must be an object.',
    );
    return finalize(null as unknown as P10KpiDefinitionRecord, errors);
  }

  if (record.contractVersion !== P10_TERRITORY_ANALYTICS_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidContractVersion,
      'definition.contractVersion',
      `Expected contractVersion "${P10_TERRITORY_ANALYTICS_CONTRACT_VERSION}".`,
    );
  }
  if (!isPrefixedId(record.definitionId, P10_KPI_DEFINITION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'definition.definitionId',
      `definitionId must use prefix "${P10_KPI_DEFINITION_ID_PREFIX}".`,
    );
  }
  if (!isPrefixedId(record.definitionVersionId, P10_KPI_DEFINITION_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'definition.definitionVersionId',
      `definitionVersionId must use prefix "${P10_KPI_DEFINITION_VERSION_ID_PREFIX}".`,
    );
  }
  if (
    record.supersedesDefinitionVersionId !== null &&
    !isPrefixedId(
      record.supersedesDefinitionVersionId,
      P10_KPI_DEFINITION_VERSION_ID_PREFIX,
    )
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'definition.supersedesDefinitionVersionId',
      'supersedesDefinitionVersionId must be null or a valid kpiv_ ID.',
    );
  }
  if (!isSafeNonNegativeInt(record.revisionNumber) || (record.revisionNumber as number) < 1) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.revisionNumber',
      'revisionNumber must be an integer >= 1.',
    );
  }
  if (record.revisionNumber === 1 && record.supersedesDefinitionVersionId !== null) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.supersedesDefinitionVersionId',
      'Initial revision (1) cannot supersede a prior definition version.',
    );
  }
  if (
    typeof record.revisionNumber === 'number' &&
    record.revisionNumber > 1 &&
    record.supersedesDefinitionVersionId === null
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.supersedesDefinitionVersionId',
      'Revisions > 1 must reference supersedesDefinitionVersionId.',
    );
  }

  const tenantRes = validateP10TenantContext({
    tenantId: record.tenantId,
    isolationMode: 'strict_row_scoped',
    source: record.tenantSource,
  });
  if (!tenantRes.ok) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.FoundationValidationFailed,
      'definition.tenantId',
      tenantRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (record.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.TenantMismatch,
      'definition.tenantId',
      'KPI definition tenantId does not match trustedTenantId.',
    );
  }

  if (record.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.AiActorForbidden,
      'definition.actorKind',
      'AI agents cannot author authoritative KPI definitions.',
    );
  }
  if (!isValidActorId(record.actorId)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'definition.actorId',
      'Valid actorId is required.',
    );
  }

  if (typeof record.kpiKey !== 'string' || !VALID_KPI_KEYS.has(record.kpiKey)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.kpiKey',
      'Unknown KPI key.',
    );
  } else {
    const canonical = P10_CANONICAL_KPI_CATALOG[record.kpiKey as P10KpiKey];
    if (record.category !== canonical.category) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
        'definition.category',
        `KPI ${canonical.kpiKey} requires category "${canonical.category}".`,
      );
    }
    if (record.metricNature !== canonical.metricNature) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
        'definition.metricNature',
        `KPI ${canonical.kpiKey} requires metricNature "${canonical.metricNature}".`,
      );
    }
    if (record.unit !== canonical.unit) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
        'definition.unit',
        `KPI ${canonical.kpiKey} requires unit "${canonical.unit}".`,
      );
    }
    if (record.aggregationPolicy !== canonical.aggregationPolicy) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
        'definition.aggregationPolicy',
        `KPI ${canonical.kpiKey} requires aggregationPolicy "${canonical.aggregationPolicy}".`,
      );
    }
    if (record.authoritativeDomain !== canonical.authoritativeDomain) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
        'definition.authoritativeDomain',
        `KPI ${canonical.kpiKey} requires authoritativeDomain "${canonical.authoritativeDomain}".`,
      );
    }
    if (record.requiresVerifiedEvidence !== canonical.requiresVerifiedEvidence) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
        'definition.requiresVerifiedEvidence',
        `KPI ${canonical.kpiKey} requires requiresVerifiedEvidence=${String(canonical.requiresVerifiedEvidence)}.`,
      );
    }
  }

  if (
    typeof record.formulaVersion !== 'string' ||
    !SAFE_FORMULA_VERSION_REGEX.test(record.formulaVersion)
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.formulaVersion',
      'formulaVersion must be a valid version tag.',
    );
  }
  if (!isValidText(record.numeratorSemantics)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.numeratorSemantics',
      'numeratorSemantics must be non-empty safe text.',
    );
  }
  if (
    record.denominatorSemantics !== null &&
    !isValidText(record.denominatorSemantics)
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.denominatorSemantics',
      'denominatorSemantics must be null or non-empty safe text.',
    );
  }
  if (record.zeroDenominatorPolicy !== 'NULL_UNDEFINED') {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
      'definition.zeroDenominatorPolicy',
      'zeroDenominatorPolicy must be NULL_UNDEFINED.',
    );
  }
  if (record.missingDataPolicy !== 'UNAVAILABLE_NOT_ZERO') {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
      'definition.missingDataPolicy',
      'missingDataPolicy must be UNAVAILABLE_NOT_ZERO (missing data must never become zero).',
    );
  }
  if (
    typeof record.roundingMode !== 'string' ||
    !VALID_ROUNDING_MODES.has(record.roundingMode)
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.roundingMode',
      'Unsupported roundingMode.',
    );
  }
  if (record.unit === 'BPS' && record.ratioScaleFactor !== String(P10_ANALYTICS_BPS_SCALE)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
      'definition.ratioScaleFactor',
      `BPS KPIs must specify ratioScaleFactor "${P10_ANALYTICS_BPS_SCALE.toString()}".`,
    );
  }
  if (
    typeof record.lifecycleStatus !== 'string' ||
    !VALID_DEF_STATUSES.has(record.lifecycleStatus)
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidLifecycleTransition,
      'definition.lifecycleStatus',
      'Unsupported KPI definition lifecycleStatus.',
    );
  }
  if (record.advisoryOnly !== true || record.mutatesSourceRecords !== false) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.NonClaimBreach,
      'definition.advisoryOnly',
      'KPI definitions must be advisoryOnly: true and mutatesSourceRecords: false.',
    );
  }

  const effRes = validateP10ValidTimeRange(record.effectiveWindow);
  if (!effRes.ok) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'definition.effectiveWindow',
      effRes.errors.map((e) => e.message).join('; '),
    );
  }
  const concRes = validateP10ConcurrencyMetadata(record.concurrency);
  if (!concRes.ok) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.FoundationValidationFailed,
      'definition.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  const traceRes = validateP10TraceContext(record.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.FoundationValidationFailed,
      'definition.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  return finalize(record as unknown as P10KpiDefinitionRecord, errors);
}

export function transitionKpiDefinitionLifecycle(
  record: P10KpiDefinitionRecord,
  nextStatus: P10KpiDefinitionLifecycleStatus,
  options: {
    readonly trustedTenantId: TenantId;
    readonly actorId: ActorId;
    readonly actorKind: ActorKind;
    readonly nextDefinitionVersionId: P10KpiDefinitionVersionId;
    readonly updatedAtUtc: string;
  },
): P10TerritoryAnalyticsResult<P10KpiDefinitionRecord> {
  const errors: P10TerritoryAnalyticsError[] = [];
  const check = validateKpiDefinitionRecord(record, options.trustedTenantId);
  if (!check.ok) {
    return check;
  }
  if (options.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.AiActorForbidden,
      'options.actorKind',
      'AI agents cannot transition KPI definition lifecycle.',
    );
  }
  if (!isValidActorId(options.actorId)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'options.actorId',
      'Valid actorId required.',
    );
  }
  if (!isValidIsoUtcTimestamp(options.updatedAtUtc)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'options.updatedAtUtc',
      'Valid ISO UTC timestamp required.',
    );
  }
  if (
    !isPrefixedId(options.nextDefinitionVersionId, P10_KPI_DEFINITION_VERSION_ID_PREFIX) ||
    options.nextDefinitionVersionId === record.definitionVersionId
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'options.nextDefinitionVersionId',
      'Transition requires a new distinct kpiv_ version ID (append-only).',
    );
  }
  const allowed = P10_KPI_DEFINITION_TRANSITIONS[record.lifecycleStatus];
  if (!allowed.includes(nextStatus)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidLifecycleTransition,
      'nextStatus',
      `Illegal KPI definition transition "${record.lifecycleStatus}" -> "${nextStatus}".`,
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10KpiDefinitionRecord, errors);
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      ...record,
      definitionVersionId: options.nextDefinitionVersionId,
      supersedesDefinitionVersionId: record.definitionVersionId,
      revisionNumber: record.revisionNumber + 1,
      lifecycleStatus: nextStatus,
      actorId: options.actorId,
      actorKind: options.actorKind,
      concurrency: Object.freeze({
        ...record.concurrency,
        aggregateVersion: record.concurrency.aggregateVersion + 1,
        updatedAtUtc: options.updatedAtUtc as P10KpiDefinitionRecord['concurrency']['updatedAtUtc'],
        updatedByActorId: options.actorId,
        actorKind: options.actorKind,
      }),
    }),
  });
}

// ---------------------------------------------------------------------------
// Snapshot Evaluation Engine (Pure, Deterministic, Reproducible)
// ---------------------------------------------------------------------------

function matchesScope(
  scope: P10AnalyticsScope,
  item: {
    readonly territoryId: string | null;
    readonly beatId: string | null;
  },
): boolean {
  if (scope.scopeKind === 'TENANT') return true;
  if (scope.scopeKind === 'TERRITORY') return item.territoryId === scope.territoryId;
  if (scope.scopeKind === 'BEAT') return item.beatId === scope.beatId;
  return true;
}

export function evaluateTerritoryAnalyticsSnapshot(
  input: P10AnalyticsSnapshotEvaluationInput,
  trustedTenantId: TenantId,
): P10TerritoryAnalyticsResult<P10AnalyticsSnapshotRecord> {
  const errors: P10TerritoryAnalyticsError[] = [];
  if (!scanHostileInput(input, 'input', errors)) {
    return finalize(null as unknown as P10AnalyticsSnapshotRecord, errors);
  }
  if (!isRecord(input)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.MalformedInput,
      'input',
      'Snapshot evaluation input must be an object.',
    );
    return finalize(null as unknown as P10AnalyticsSnapshotRecord, errors);
  }

  if (!isPrefixedId(input.snapshotId, P10_ANALYTICS_SNAPSHOT_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'input.snapshotId',
      `snapshotId must use prefix "${P10_ANALYTICS_SNAPSHOT_ID_PREFIX}".`,
    );
  }
  if (!isPrefixedId(input.snapshotVersionId, P10_ANALYTICS_SNAPSHOT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'input.snapshotVersionId',
      `snapshotVersionId must use prefix "${P10_ANALYTICS_SNAPSHOT_VERSION_ID_PREFIX}".`,
    );
  }
  if (
    input.supersedesSnapshotVersionId !== null &&
    !isPrefixedId(
      input.supersedesSnapshotVersionId,
      P10_ANALYTICS_SNAPSHOT_VERSION_ID_PREFIX,
    )
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'input.supersedesSnapshotVersionId',
      'supersedesSnapshotVersionId must be null or a valid ksnv_ ID.',
    );
  }
  if (!isSafeNonNegativeInt(input.revisionNumber) || input.revisionNumber < 1) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.MalformedInput,
      'input.revisionNumber',
      'revisionNumber must be an integer >= 1.',
    );
  }
  if (input.revisionNumber === 1 && input.supersedesSnapshotVersionId !== null) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.HistoricalMutationForbidden,
      'input.supersedesSnapshotVersionId',
      'Initial snapshot revision (1) cannot supersede a prior version.',
    );
  }
  if (input.revisionNumber > 1 && input.supersedesSnapshotVersionId === null) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.HistoricalMutationForbidden,
      'input.supersedesSnapshotVersionId',
      'Snapshot revisions > 1 must reference supersedesSnapshotVersionId.',
    );
  }

  const tenantRes = validateP10TenantContext({
    tenantId: input.tenantId,
    isolationMode: 'strict_row_scoped',
    source: input.tenantSource,
  });
  if (!tenantRes.ok) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.FoundationValidationFailed,
      'input.tenantId',
      tenantRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (input.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.TenantMismatch,
      'input.tenantId',
      'Snapshot tenantId does not match trustedTenantId.',
    );
  }
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.AiActorForbidden,
      'input.actorKind',
      'AI agents cannot produce authoritative analytics snapshots.',
    );
  }
  if (!isValidActorId(input.actorId)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'input.actorId',
      'Valid actorId required.',
    );
  }
  if (!isValidIsoUtcTimestamp(input.calculatedAtUtc)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'input.calculatedAtUtc',
      'calculatedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }

  const winRes = validateAnalyticsWindow(input.window);
  if (!winRes.ok) errors.push(...winRes.errors);
  const scopeRes = validateAnalyticsScope(input.scope, trustedTenantId);
  if (!scopeRes.ok) errors.push(...scopeRes.errors);
  const concRes = validateP10ConcurrencyMetadata(input.concurrency);
  if (!concRes.ok) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.FoundationValidationFailed,
      'input.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  const traceRes = validateP10TraceContext(input.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.FoundationValidationFailed,
      'input.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  // Validate KPI definitions (must have no duplicate kpiKey)
  const defByKey = new Map<P10KpiKey, P10KpiDefinitionRecord>();
  if (!Array.isArray(input.kpiDefinitions) || input.kpiDefinitions.length === 0) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.MissingKpiDefinition,
      'input.kpiDefinitions',
      'At least one KPI definition is required.',
    );
  } else {
    for (let i = 0; i < input.kpiDefinitions.length; i += 1) {
      const def = input.kpiDefinitions[i];
      const defRes = validateKpiDefinitionRecord(def, trustedTenantId);
      if (!defRes.ok) {
        errors.push(...defRes.errors);
        continue;
      }
      if (def.lifecycleStatus !== 'ACTIVE') {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
          `input.kpiDefinitions[${i}].lifecycleStatus`,
          `Snapshot evaluation requires ACTIVE KPI definitions (received "${def.lifecycleStatus}").`,
        );
      }
      if (defByKey.has(def.kpiKey)) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.DuplicateKpiDefinition,
          `input.kpiDefinitions[${i}].kpiKey`,
          `Duplicate KPI definition for key "${def.kpiKey}".`,
        );
      } else {
        defByKey.set(def.kpiKey, def);
      }
    }
  }

  // Fact array bounds & tenant/contract version checks
  const validateFactArraySize = (arr: readonly unknown[] | null, field: string): boolean => {
    if (arr === null) return true;
    if (!Array.isArray(arr)) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.MalformedInput,
        field,
        `${field} must be an array or null.`,
      );
      return false;
    }
    if (arr.length > P10_ANALYTICS_MAX_FACTS_PER_DOMAIN) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.LimitExceeded,
        field,
        `${field} exceeded limit ${P10_ANALYTICS_MAX_FACTS_PER_DOMAIN}.`,
      );
      return false;
    }
    return true;
  };

  validateFactArraySize(input.visits, 'input.visits');
  validateFactArraySize(input.coverageCustomers, 'input.coverageCustomers');
  validateFactArraySize(input.workforceFacts, 'input.workforceFacts');
  validateFactArraySize(input.routeComparisons, 'input.routeComparisons');
  validateFactArraySize(input.attributions, 'input.attributions');

  if (errors.length > 0) {
    return finalize(null as unknown as P10AnalyticsSnapshotRecord, errors);
  }

  const sourceRefs: P10AnalyticsSourceRef[] = [];
  let staleSourceDetected = false;
  let incompleteSourceDetected = false;

  const pushRef = (ref: P10AnalyticsSourceRef): void => {
    if (ref.isStale) staleSourceDetected = true;
    if (ref.isIncomplete) incompleteSourceDetected = true;
    if (sourceRefs.length < P10_ANALYTICS_MAX_SOURCE_REFS) {
      sourceRefs.push(Object.freeze(ref));
    }
  };

  // --- 1. Deduplicate & Validate Visit Facts ---
  let visitCompleteness: P10AnalyticsSourceCompleteness = 'MISSING';
  const validVisits: P10AnalyticsVisitFact[] = [];
  let visitDuplicatesExcluded = 0;
  let visitHasStale = false;
  const visitGapReasons: string[] = [];

  if (input.visits === null) {
    incompleteSourceDetected = true;
    visitGapReasons.push('VISITS_SOURCE_NOT_SUPPLIED');
  } else {
    const seenEventKeys = new Set<string>();
    const seenVisitIds = new Set<string>();
    for (let i = 0; i < input.visits.length; i += 1) {
      const v = input.visits[i];
      if (v.tenantId !== trustedTenantId) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.TenantMismatch,
          `input.visits[${i}].tenantId`,
          'Visit fact tenantId does not match trustedTenantId.',
        );
        continue;
      }
      if (v.sourceContractVersion !== P10_FIELD_VISIT_CONTRACT_VERSION) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidContractVersion,
          `input.visits[${i}].sourceContractVersion`,
          `Expected "${P10_FIELD_VISIT_CONTRACT_VERSION}".`,
        );
        continue;
      }
      if (!isValidIsoUtcTimestamp(v.occurredAtUtc)) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
          `input.visits[${i}].occurredAtUtc`,
          'Visit occurredAtUtc must be valid ISO UTC.',
        );
        continue;
      }
      // Exclude outside half-open window [startUtc, endUtc)
      if (!inHalfOpenWindow(v.occurredAtUtc, input.window)) continue;
      if (!matchesScope(input.scope, v)) continue;

      if (seenEventKeys.has(v.sourceEventKey) || seenVisitIds.has(v.visitId)) {
        visitDuplicatesExcluded += 1;
        continue;
      }
      seenEventKeys.add(v.sourceEventKey);
      seenVisitIds.add(v.visitId);
      if (v.isStaleReference) visitHasStale = true;
      validVisits.push(v);
      pushRef({
        domain: 'P10',
        entityKind: 'field_visit',
        entityId: v.visitId,
        versionId: v.visitVersionId,
        contractVersion: v.sourceContractVersion,
        isStale: v.isStaleReference,
        isIncomplete: false,
      });
    }
    visitCompleteness = visitHasStale ? 'STALE' : 'COMPLETE';
    if (visitHasStale) visitGapReasons.push('STALE_VISIT_REFERENCE_PRESENT');
  }

  // --- 2. Validate Coverage Customer Facts ---
  let coverageCompleteness: P10AnalyticsSourceCompleteness = 'MISSING';
  const eligibleCustomers: P10AnalyticsCoverageCustomerFact[] = [];
  let coverageHasStale = false;
  const coverageGapReasons: string[] = [];

  if (input.coverageCustomers === null) {
    incompleteSourceDetected = true;
    coverageGapReasons.push('COVERAGE_CUSTOMERS_SOURCE_NOT_SUPPLIED');
  } else {
    const seenCustomerIds = new Set<string>();
    for (let i = 0; i < input.coverageCustomers.length; i += 1) {
      const c = input.coverageCustomers[i];
      if (c.tenantId !== trustedTenantId) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.TenantMismatch,
          `input.coverageCustomers[${i}].tenantId`,
          'Coverage customer tenantId does not match trustedTenantId.',
        );
        continue;
      }
      if (c.sourceContractVersion !== PARTY_IDENTITY_CONTRACT_VERSION) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidContractVersion,
          `input.coverageCustomers[${i}].sourceContractVersion`,
          `Expected "${PARTY_IDENTITY_CONTRACT_VERSION}".`,
        );
        continue;
      }
      if (!matchesScope(input.scope, c)) continue;
      if (seenCustomerIds.has(c.customerId)) continue;
      seenCustomerIds.add(c.customerId);
      if (c.isStaleReference) coverageHasStale = true;
      if (c.isActiveEligible) {
        eligibleCustomers.push(c);
      }
      pushRef({
        domain: 'P5',
        entityKind: 'customer_identity',
        entityId: c.customerId,
        versionId: null,
        contractVersion: c.sourceContractVersion,
        isStale: c.isStaleReference,
        isIncomplete: c.targetScheduledVisits === null,
      });
    }
    coverageCompleteness = coverageHasStale ? 'STALE' : 'COMPLETE';
    if (coverageHasStale) coverageGapReasons.push('STALE_CUSTOMER_REFERENCE_PRESENT');
  }

  // --- 3. Validate Workforce Facts (P11 remains unresolved read-only) ---
  let workforceCompleteness: P10AnalyticsSourceCompleteness = 'MISSING';
  const validWorkforce: P10AnalyticsWorkforceFact[] = [];
  let workforceHasStale = false;
  let workforceMissingCapacityOrLoad = false;
  const workforceGapReasons: string[] = [];

  if (input.workforceFacts === null) {
    incompleteSourceDetected = true;
    workforceGapReasons.push('WORKFORCE_SOURCE_NOT_SUPPLIED');
  } else {
    const seenAssignments = new Set<string>();
    for (let i = 0; i < input.workforceFacts.length; i += 1) {
      const w = input.workforceFacts[i];
      if (w.tenantId !== trustedTenantId) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.TenantMismatch,
          `input.workforceFacts[${i}].tenantId`,
          'Workforce fact tenantId does not match trustedTenantId.',
        );
        continue;
      }
      if (w.sourceContractVersion !== P10_WORKFORCE_CONTRACT_VERSION) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidContractVersion,
          `input.workforceFacts[${i}].sourceContractVersion`,
          `Expected "${P10_WORKFORCE_CONTRACT_VERSION}".`,
        );
        continue;
      }
      if (w.p11CanonicalEmployeeVerified !== false) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.NonClaimBreach,
          `input.workforceFacts[${i}].p11CanonicalEmployeeVerified`,
          'P11 canonical employee verification does not exist in this repository.',
        );
        continue;
      }
      if (w.workClassification !== 'ESTIMATED_PLANNED_LOAD') {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.MetricSemanticViolation,
          `input.workforceFacts[${i}].workClassification`,
          'Workforce load must be classified as ESTIMATED_PLANNED_LOAD.',
        );
        continue;
      }
      if (seenAssignments.has(w.assignmentId)) continue;
      seenAssignments.add(w.assignmentId);
      if (w.isStaleReference) workforceHasStale = true;
      if (w.maxDailyMinutes === null || w.estimatedPlannedMinutes === null) {
        workforceMissingCapacityOrLoad = true;
      }
      validWorkforce.push(w);
      pushRef({
        domain: 'P10',
        entityKind: 'workforce_assignment',
        entityId: w.assignmentId,
        versionId: null,
        contractVersion: w.sourceContractVersion,
        isStale: w.isStaleReference,
        isIncomplete: w.maxDailyMinutes === null || w.estimatedPlannedMinutes === null,
      });
    }
    workforceCompleteness = workforceHasStale
      ? 'STALE'
      : workforceMissingCapacityOrLoad
        ? 'PARTIAL'
        : 'COMPLETE';
    workforceGapReasons.push('P11_UNRESOLVED_READ_ONLY');
    if (workforceHasStale) workforceGapReasons.push('STALE_WORKFORCE_REFERENCE_PRESENT');
    if (workforceMissingCapacityOrLoad) {
      workforceGapReasons.push('MISSING_CAPACITY_OR_ESTIMATED_LOAD');
    }
  }

  // --- 4. Validate Route Comparisons (Strictly Separate Estimated vs Actual) ---
  let routeCompleteness: P10AnalyticsSourceCompleteness = 'MISSING';
  const validRoutes: P10AnalyticsRouteComparisonFact[] = [];
  let routeHasStale = false;
  const routeGapReasons: string[] = [];

  if (input.routeComparisons === null) {
    incompleteSourceDetected = true;
    routeGapReasons.push('ROUTE_COMPARISONS_SOURCE_NOT_SUPPLIED');
  } else {
    const seenRouteKeys = new Set<string>();
    for (let i = 0; i < input.routeComparisons.length; i += 1) {
      const r = input.routeComparisons[i];
      if (r.tenantId !== trustedTenantId) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.TenantMismatch,
          `input.routeComparisons[${i}].tenantId`,
          'Route comparison tenantId does not match trustedTenantId.',
        );
        continue;
      }
      if (r.sourceContractVersion !== P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidContractVersion,
          `input.routeComparisons[${i}].sourceContractVersion`,
          `Expected "${P10_ROUTE_INTELLIGENCE_CONTRACT_VERSION}".`,
        );
        continue;
      }
      if (r.isLiveTrafficData !== false) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.NonClaimBreach,
          `input.routeComparisons[${i}].isLiveTrafficData`,
          'Route comparisons cannot claim live traffic data.',
        );
        continue;
      }
      if (!isValidIsoUtcTimestamp(r.occurredAtUtc)) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
          `input.routeComparisons[${i}].occurredAtUtc`,
          'Route occurredAtUtc must be valid ISO UTC.',
        );
        continue;
      }
      if (!inHalfOpenWindow(r.occurredAtUtc, input.window)) continue;
      if (seenRouteKeys.has(r.routeRecordKey)) continue;
      seenRouteKeys.add(r.routeRecordKey);
      if (r.isStaleReference) routeHasStale = true;
      validRoutes.push(r);
      pushRef({
        domain: 'P10',
        entityKind: 'route_comparison',
        entityId: r.routeRecordKey,
        versionId: null,
        contractVersion: r.sourceContractVersion,
        isStale: r.isStaleReference,
        isIncomplete:
          r.actualSourceKind === 'UNAVAILABLE' || r.estimateSourceKind === 'UNAVAILABLE',
      });
    }
    routeCompleteness = routeHasStale ? 'STALE' : 'COMPLETE';
    if (routeHasStale) routeGapReasons.push('STALE_ROUTE_REFERENCE_PRESENT');
  }

  // --- 5. Validate & Deduplicate Sales Attributions ---
  let attrCompleteness: P10AnalyticsSourceCompleteness = 'MISSING';
  const activeAttributions: P10AnalyticsAttributionFact[] = [];
  const attrConflicts: string[] = [];
  let attrDuplicatesExcluded = 0;
  let attrHasStale = false;
  const attrGapReasons: string[] = [];

  if (input.attributions === null) {
    incompleteSourceDetected = true;
    attrGapReasons.push('SALES_ATTRIBUTION_SOURCE_NOT_SUPPLIED');
  } else {
    const revenueClaimedFactKeys = new Map<string, string>();
    const seenAttributionVersions = new Set<string>();
    for (let i = 0; i < input.attributions.length; i += 1) {
      const a = input.attributions[i];
      if (a.tenantId !== trustedTenantId) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.TenantMismatch,
          `input.attributions[${i}].tenantId`,
          'Sales attribution tenantId does not match trustedTenantId.',
        );
        continue;
      }
      if (a.sourceContractVersion !== P10_SALES_ATTRIBUTION_CONTRACT_VERSION) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidContractVersion,
          `input.attributions[${i}].sourceContractVersion`,
          `Expected "${P10_SALES_ATTRIBUTION_CONTRACT_VERSION}".`,
        );
        continue;
      }
      if (!ORDER_OR_SALE_FACT_KINDS.has(a.factKind)) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidKpiDefinition,
          `input.attributions[${i}].factKind`,
          `Unsupported factKind "${a.factKind}".`,
        );
        continue;
      }
      if (!isValidIsoUtcTimestamp(a.occurredAtUtc)) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
          `input.attributions[${i}].occurredAtUtc`,
          'Attribution occurredAtUtc must be valid ISO UTC.',
        );
        continue;
      }
      if (a.amountPaisa !== null && parseSignedBigInt(a.amountPaisa) === null) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidMonetaryAmount,
          `input.attributions[${i}].amountPaisa`,
          'amountPaisa must be null or an exact integer decimal string (no floats).',
        );
        continue;
      }
      if (!inHalfOpenWindow(a.occurredAtUtc, input.window)) continue;
      if (!matchesScope(input.scope, a)) continue;
      // Only ACTIVE attribution decisions participate (SUPERSEDED/REVERSED ignored)
      if (a.decisionStatus !== 'ACTIVE') continue;

      if (seenAttributionVersions.has(a.attributionVersionId)) {
        attrDuplicatesExcluded += 1;
        continue;
      }
      seenAttributionVersions.add(a.attributionVersionId);

      // Protect against duplicate revenue attribution while allowing legitimate multiple servicing
      if (a.outcome === 'VALID_ATTRIBUTED' && a.revenueCounted) {
        const existingOwner = revenueClaimedFactKeys.get(a.externalFactKey);
        if (existingOwner !== undefined) {
          attrConflicts.push(
            `DUPLICATE_REVENUE_ATTRIBUTION:${a.externalFactKey}:${existingOwner}:${a.attributionId}`,
          );
          attrDuplicatesExcluded += 1;
          continue;
        }
        revenueClaimedFactKeys.set(a.externalFactKey, a.attributionId);
      } else if (
        a.outcome === 'CONFLICTING' ||
        a.outcome === 'AMBIGUOUS' ||
        a.outcome === 'RECONCILIATION_REQUIRED'
      ) {
        attrConflicts.push(`${a.outcome}:${a.externalFactKey}:${a.attributionId}`);
      } else if (
        a.outcome === 'VALID_ATTRIBUTED' &&
        !a.revenueCounted &&
        !a.legitimateMultipleServicing
      ) {
        attrGapReasons.push(`NON_REVENUE_ATTRIBUTED_WITHOUT_MULTI_SERVICE:${a.attributionId}`);
      }

      if (a.isStaleReference) attrHasStale = true;
      activeAttributions.push(a);
      pushRef({
        domain: a.sourceDomain,
        entityKind: a.factKind.toLowerCase(),
        entityId: a.externalFactKey,
        versionId: a.attributionVersionId,
        contractVersion: a.sourceContractVersion,
        isStale: a.isStaleReference,
        isIncomplete: a.amountPaisa === null,
      });
    }
    attrCompleteness = attrHasStale ? 'STALE' : 'COMPLETE';
    if (attrHasStale) attrGapReasons.push('STALE_ATTRIBUTION_REFERENCE_PRESENT');
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10AnalyticsSnapshotRecord, errors);
  }

  // --- Compute Metrics Strictly in Canonical Order ---
  const metrics: P10KpiMetricResult[] = [];
  const plannedVisits = validVisits.filter(
    (v) => v.status === 'PLANNED' || v.isPlannedFromPublishedPlan,
  );
  const attemptedVisits = validVisits.filter((v) =>
    ATTEMPTED_VISIT_STATUSES.has(v.status),
  );
  const completedVisits = validVisits.filter((v) => v.status === 'COMPLETED');
  // Strict rule: raw GPS evidence ALONE never counts as verified visit!
  const verifiedVisits = validVisits.filter(
    (v) => v.status === 'COMPLETED' && v.isExplicitlyVerifiedVisit === true,
  );
  const missedVisits = validVisits.filter((v) => v.status === 'MISSED');

  for (const key of P10_KPI_KEYS) {
    const def = defByKey.get(key);
    if (!def) continue;

    switch (key) {
      case 'PLANNED_VISITS_COUNT': {
        if (input.visits === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', visitGapReasons));
        } else {
          const n = BigInt(plannedVisits.length);
          metrics.push(
            makeValueMetric(def, {
              numericValue: Number(n),
              bigintStringValue: n.toString(),
              numerator: n.toString(),
              denominator: null,
              completeness: visitCompleteness,
              isStale: visitHasStale,
              duplicateCountExcluded: visitDuplicatesExcluded,
              dataGapReasons: visitGapReasons,
            }),
          );
        }
        break;
      }
      case 'ATTEMPTED_VISITS_COUNT': {
        if (input.visits === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', visitGapReasons));
        } else {
          const n = BigInt(attemptedVisits.length);
          metrics.push(
            makeValueMetric(def, {
              numericValue: Number(n),
              bigintStringValue: n.toString(),
              numerator: n.toString(),
              denominator: null,
              completeness: visitCompleteness,
              isStale: visitHasStale,
              duplicateCountExcluded: visitDuplicatesExcluded,
              dataGapReasons: visitGapReasons,
            }),
          );
        }
        break;
      }
      case 'COMPLETED_VISITS_COUNT': {
        if (input.visits === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', visitGapReasons));
        } else {
          const n = BigInt(completedVisits.length);
          metrics.push(
            makeValueMetric(def, {
              numericValue: Number(n),
              bigintStringValue: n.toString(),
              numerator: n.toString(),
              denominator: null,
              completeness: visitCompleteness,
              isStale: visitHasStale,
              duplicateCountExcluded: visitDuplicatesExcluded,
              dataGapReasons: visitGapReasons,
            }),
          );
        }
        break;
      }
      case 'VERIFIED_VISITS_COUNT': {
        if (input.visits === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', visitGapReasons));
        } else {
          const n = BigInt(verifiedVisits.length);
          const unverifiedWithGps = completedVisits.filter(
            (v) =>
              v.hasGpsEvidence &&
              v.gpsVerificationStatus === 'VERIFIED' &&
              !v.isExplicitlyVerifiedVisit,
          ).length;
          const gaps = [...visitGapReasons];
          if (unverifiedWithGps > 0) {
            gaps.push(`GPS_ONLY_NOT_COUNTED_AS_VERIFIED:${unverifiedWithGps}`);
          }
          metrics.push(
            makeValueMetric(def, {
              numericValue: Number(n),
              bigintStringValue: n.toString(),
              numerator: n.toString(),
              denominator: null,
              completeness: visitCompleteness,
              isStale: visitHasStale,
              duplicateCountExcluded: visitDuplicatesExcluded,
              dataGapReasons: gaps,
            }),
          );
        }
        break;
      }
      case 'MISSED_VISITS_COUNT': {
        if (input.visits === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', visitGapReasons));
        } else {
          const n = BigInt(missedVisits.length);
          metrics.push(
            makeValueMetric(def, {
              numericValue: Number(n),
              bigintStringValue: n.toString(),
              numerator: n.toString(),
              denominator: null,
              completeness: visitCompleteness,
              isStale: visitHasStale,
              duplicateCountExcluded: visitDuplicatesExcluded,
              dataGapReasons: visitGapReasons,
            }),
          );
        }
        break;
      }
      case 'CUSTOMER_COVERAGE_RATE_BPS': {
        const comp = combineCompleteness([visitCompleteness, coverageCompleteness]);
        const gaps = [...visitGapReasons, ...coverageGapReasons];
        if (input.visits === null || input.coverageCustomers === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', gaps));
        } else if (eligibleCustomers.length === 0) {
          metrics.push(
            makeUnavailableMetric(def, comp, [...gaps, 'ZERO_ELIGIBLE_CUSTOMERS'], {
              valueState: 'NULL_ZERO_DENOMINATOR',
              isStale: visitHasStale || coverageHasStale,
              numerator: '0',
              denominator: '0',
            }),
          );
        } else {
          const eligibleIds = new Set(eligibleCustomers.map((c) => c.customerId));
          const coveredIds = new Set(
            completedVisits
              .filter((v) => eligibleIds.has(v.customerId))
              .map((v) => v.customerId),
          );
          const num = BigInt(coveredIds.size);
          const den = BigInt(eligibleIds.size);
          const bps = computeRatioBps(num, den, def.roundingMode);
          metrics.push(
            makeValueMetric(def, {
              numericValue: Number(bps),
              bigintStringValue: bps.toString(),
              numerator: num.toString(),
              denominator: den.toString(),
              completeness: comp,
              isStale: visitHasStale || coverageHasStale,
              duplicateCountExcluded: visitDuplicatesExcluded,
              dataGapReasons: gaps,
            }),
          );
        }
        break;
      }
      case 'SERVICING_FREQUENCY_ADHERENCE_BPS': {
        const comp = combineCompleteness([visitCompleteness, coverageCompleteness]);
        const gaps = [...visitGapReasons, ...coverageGapReasons];
        if (input.visits === null || input.coverageCustomers === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', gaps));
        } else {
          const withTargets = eligibleCustomers.filter(
            (c) => c.targetScheduledVisits !== null && isSafeNonNegativeInt(c.targetScheduledVisits),
          );
          const missingTargets = eligibleCustomers.length - withTargets.length;
          if (missingTargets > 0) {
            incompleteSourceDetected = true;
            gaps.push(`CUSTOMERS_MISSING_TARGET_FREQUENCY:${missingTargets}`);
          }
          if (withTargets.length === 0) {
            metrics.push(
              makeUnavailableMetric(
                def,
                eligibleCustomers.length === 0 ? comp : 'PARTIAL',
                [...gaps, 'NO_TARGET_SERVICING_FREQUENCY'],
                {
                  valueState:
                    eligibleCustomers.length === 0
                      ? 'NULL_ZERO_DENOMINATOR'
                      : 'UNAVAILABLE_MISSING_DATA',
                  isStale: visitHasStale || coverageHasStale,
                },
              ),
            );
          } else {
            const completedByCustomer = new Map<string, number>();
            for (const v of completedVisits) {
              completedByCustomer.set(
                v.customerId,
                (completedByCustomer.get(v.customerId) ?? 0) + 1,
              );
            }
            let num = 0n;
            let den = 0n;
            for (const c of withTargets) {
              const target = BigInt(c.targetScheduledVisits as number);
              const actual = BigInt(completedByCustomer.get(c.customerId) ?? 0);
              den += target;
              num += actual < target ? actual : target;
            }
            if (den === 0n) {
              metrics.push(
                makeUnavailableMetric(def, comp, [...gaps, 'ZERO_TARGET_VISITS'], {
                  valueState: 'NULL_ZERO_DENOMINATOR',
                  isStale: visitHasStale || coverageHasStale,
                  numerator: '0',
                  denominator: '0',
                }),
              );
            } else {
              const bps = computeRatioBps(num, den, def.roundingMode);
              metrics.push(
                makeValueMetric(def, {
                  numericValue: Number(bps),
                  bigintStringValue: bps.toString(),
                  numerator: num.toString(),
                  denominator: den.toString(),
                  completeness: missingTargets > 0 && comp === 'COMPLETE' ? 'PARTIAL' : comp,
                  isStale: visitHasStale || coverageHasStale,
                  dataGapReasons: gaps,
                }),
              );
            }
          }
        }
        break;
      }
      case 'BEAT_ADHERENCE_BPS': {
        if (input.visits === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', visitGapReasons));
        } else {
          const publishedPlanned = validVisits.filter(
            (v) => v.publicationId !== null && v.isPlannedFromPublishedPlan,
          );
          if (publishedPlanned.length === 0) {
            metrics.push(
              makeUnavailableMetric(
                def,
                visitCompleteness,
                [...visitGapReasons, 'ZERO_PUBLISHED_PLANNED_VISITS'],
                {
                  valueState: 'NULL_ZERO_DENOMINATOR',
                  isStale: visitHasStale,
                  numerator: '0',
                  denominator: '0',
                },
              ),
            );
          } else {
            const num = BigInt(
              publishedPlanned.filter((v) => v.status === 'COMPLETED').length,
            );
            const den = BigInt(publishedPlanned.length);
            const bps = computeRatioBps(num, den, def.roundingMode);
            metrics.push(
              makeValueMetric(def, {
                numericValue: Number(bps),
                bigintStringValue: bps.toString(),
                numerator: num.toString(),
                denominator: den.toString(),
                completeness: visitCompleteness,
                isStale: visitHasStale,
                duplicateCountExcluded: visitDuplicatesExcluded,
                dataGapReasons: visitGapReasons,
              }),
            );
          }
        }
        break;
      }
      case 'WORKFORCE_WORKLOAD_UTILIZATION_BPS': {
        if (input.workforceFacts === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', workforceGapReasons));
        } else {
          const completeRows = validWorkforce.filter(
            (w) =>
              w.maxDailyMinutes !== null &&
              w.estimatedPlannedMinutes !== null &&
              isSafeNonNegativeInt(w.maxDailyMinutes) &&
              isSafeNonNegativeInt(w.estimatedPlannedMinutes),
          );
          if (completeRows.length === 0) {
            metrics.push(
              makeUnavailableMetric(
                def,
                workforceCompleteness,
                [...workforceGapReasons, 'NO_COMPLETE_CAPACITY_RECORDS'],
                {
                  valueState:
                    validWorkforce.length === 0
                      ? 'NULL_ZERO_DENOMINATOR'
                      : 'UNAVAILABLE_MISSING_DATA',
                  isStale: workforceHasStale,
                },
              ),
            );
          } else {
            let num = 0n;
            let den = 0n;
            for (const w of completeRows) {
              num += BigInt(w.estimatedPlannedMinutes as number);
              den += BigInt(w.maxDailyMinutes as number);
            }
            if (den === 0n) {
              metrics.push(
                makeUnavailableMetric(
                  def,
                  workforceCompleteness,
                  [...workforceGapReasons, 'ZERO_CONFIGURED_CAPACITY_MINUTES'],
                  {
                    valueState: 'NULL_ZERO_DENOMINATOR',
                    isStale: workforceHasStale,
                    numerator: num.toString(),
                    denominator: '0',
                  },
                ),
              );
            } else {
              const bps = computeRatioBps(num, den, def.roundingMode);
              metrics.push(
                makeValueMetric(def, {
                  numericValue: Number(bps),
                  bigintStringValue: bps.toString(),
                  numerator: num.toString(),
                  denominator: den.toString(),
                  completeness: workforceCompleteness,
                  isStale: workforceHasStale,
                  dataGapReasons: workforceGapReasons,
                }),
              );
            }
          }
        }
        break;
      }
      case 'ROUTE_DISTANCE_ESTIMATED_VS_ACTUAL_VARIANCE_METERS': {
        if (input.routeComparisons === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', routeGapReasons));
        } else {
          // Strict rule: require BOTH actual telemetry AND provider estimate
          const comparable = validRoutes.filter(
            (r) =>
              r.estimateSourceKind === 'ROUTE_PROVIDER_ESTIMATE' &&
              r.actualSourceKind === 'MEASURED_TELEMETRY' &&
              r.estimatedDistanceMeters !== null &&
              r.actualDistanceMeters !== null &&
              isSafeNonNegativeInt(r.estimatedDistanceMeters) &&
              isSafeNonNegativeInt(r.actualDistanceMeters),
          );
          const excluded = validRoutes.length - comparable.length;
          const gaps = [...routeGapReasons];
          if (excluded > 0) {
            incompleteSourceDetected = true;
            gaps.push(`ROUTES_EXCLUDED_MISSING_ESTIMATE_OR_ACTUAL:${excluded}`);
          }
          if (comparable.length === 0) {
            metrics.push(
              makeUnavailableMetric(
                def,
                validRoutes.length === 0 ? routeCompleteness : 'PARTIAL',
                [...gaps, 'NO_COMPARABLE_DISTANCE_ROUTES'],
                { isStale: routeHasStale },
              ),
            );
          } else {
            let variance = 0n;
            for (const r of comparable) {
              variance +=
                BigInt(r.actualDistanceMeters as number) -
                BigInt(r.estimatedDistanceMeters as number);
            }
            metrics.push(
              makeValueMetric(def, {
                numericValue: bigintToSafeNumberOrNull(variance),
                bigintStringValue: variance.toString(),
                numerator: variance.toString(),
                denominator: null,
                completeness: excluded > 0 && !routeHasStale ? 'PARTIAL' : routeCompleteness,
                isStale: routeHasStale,
                dataGapReasons: gaps,
              }),
            );
          }
        }
        break;
      }
      case 'ROUTE_DURATION_ESTIMATED_VS_ACTUAL_VARIANCE_SECONDS': {
        if (input.routeComparisons === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', routeGapReasons));
        } else {
          const comparable = validRoutes.filter(
            (r) =>
              r.estimateSourceKind === 'ROUTE_PROVIDER_ESTIMATE' &&
              r.actualSourceKind === 'MEASURED_TELEMETRY' &&
              r.estimatedTravelSeconds !== null &&
              r.actualTravelSeconds !== null &&
              isSafeNonNegativeInt(r.estimatedTravelSeconds) &&
              isSafeNonNegativeInt(r.actualTravelSeconds),
          );
          const excluded = validRoutes.length - comparable.length;
          const gaps = [...routeGapReasons];
          if (excluded > 0) {
            incompleteSourceDetected = true;
            gaps.push(`ROUTES_EXCLUDED_MISSING_ESTIMATE_OR_ACTUAL:${excluded}`);
          }
          if (comparable.length === 0) {
            metrics.push(
              makeUnavailableMetric(
                def,
                validRoutes.length === 0 ? routeCompleteness : 'PARTIAL',
                [...gaps, 'NO_COMPARABLE_DURATION_ROUTES'],
                { isStale: routeHasStale },
              ),
            );
          } else {
            let variance = 0n;
            for (const r of comparable) {
              variance +=
                BigInt(r.actualTravelSeconds as number) -
                BigInt(r.estimatedTravelSeconds as number);
            }
            metrics.push(
              makeValueMetric(def, {
                numericValue: bigintToSafeNumberOrNull(variance),
                bigintStringValue: variance.toString(),
                numerator: variance.toString(),
                denominator: null,
                completeness: excluded > 0 && !routeHasStale ? 'PARTIAL' : routeCompleteness,
                isStale: routeHasStale,
                dataGapReasons: gaps,
              }),
            );
          }
        }
        break;
      }
      case 'ATTRIBUTED_ORDERS_COUNT': {
        if (input.attributions === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', attrGapReasons));
        } else {
          const rows = activeAttributions.filter(
            (a) => a.outcome === 'VALID_ATTRIBUTED' && a.revenueCounted,
          );
          const n = BigInt(rows.length);
          metrics.push(
            makeValueMetric(def, {
              numericValue: Number(n),
              bigintStringValue: n.toString(),
              numerator: n.toString(),
              denominator: null,
              completeness: attrCompleteness,
              isStale: attrHasStale,
              duplicateCountExcluded: attrDuplicatesExcluded,
              dataGapReasons: attrGapReasons,
              conflictRefs: attrConflicts,
            }),
          );
        }
        break;
      }
      case 'UNATTRIBUTED_ORDERS_COUNT': {
        if (input.attributions === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', attrGapReasons));
        } else {
          const rows = activeAttributions.filter((a) => a.outcome === 'UNATTRIBUTED');
          const n = BigInt(rows.length);
          metrics.push(
            makeValueMetric(def, {
              numericValue: Number(n),
              bigintStringValue: n.toString(),
              numerator: n.toString(),
              denominator: null,
              completeness: attrCompleteness,
              isStale: attrHasStale,
              duplicateCountExcluded: attrDuplicatesExcluded,
              dataGapReasons: attrGapReasons,
              conflictRefs: attrConflicts,
            }),
          );
        }
        break;
      }
      case 'ATTRIBUTED_SALES_PAISA': {
        if (input.attributions === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', attrGapReasons));
        } else {
          const rows = activeAttributions.filter(
            (a) => a.outcome === 'VALID_ATTRIBUTED' && a.revenueCounted,
          );
          const missingAmounts = rows.filter((a) => a.amountPaisa === null).length;
          const gaps = [...attrGapReasons];
          if (missingAmounts > 0) {
            incompleteSourceDetected = true;
            gaps.push(`MISSING_ATTRIBUTED_AMOUNTS:${missingAmounts}`);
            metrics.push(
              makeUnavailableMetric(def, 'PARTIAL', gaps, {
                isStale: attrHasStale,
                duplicateCountExcluded: attrDuplicatesExcluded,
                conflictRefs: attrConflicts,
              }),
            );
          } else {
            let sum = 0n;
            for (const r of rows) {
              sum += BigInt(r.amountPaisa as string);
            }
            metrics.push(
              makeValueMetric(def, {
                numericValue: null,
                bigintStringValue: sum.toString(),
                numerator: sum.toString(),
                denominator: null,
                completeness: attrCompleteness,
                isStale: attrHasStale,
                duplicateCountExcluded: attrDuplicatesExcluded,
                dataGapReasons: gaps,
                conflictRefs: attrConflicts,
              }),
            );
          }
        }
        break;
      }
      case 'UNATTRIBUTED_SALES_PAISA': {
        if (input.attributions === null) {
          metrics.push(makeUnavailableMetric(def, 'MISSING', attrGapReasons));
        } else {
          const rows = activeAttributions.filter((a) => a.outcome === 'UNATTRIBUTED');
          const missingAmounts = rows.filter((a) => a.amountPaisa === null).length;
          const gaps = [...attrGapReasons];
          if (missingAmounts > 0) {
            incompleteSourceDetected = true;
            gaps.push(`MISSING_UNATTRIBUTED_AMOUNTS:${missingAmounts}`);
            metrics.push(
              makeUnavailableMetric(def, 'PARTIAL', gaps, {
                isStale: attrHasStale,
                duplicateCountExcluded: attrDuplicatesExcluded,
                conflictRefs: attrConflicts,
              }),
            );
          } else {
            let sum = 0n;
            for (const r of rows) {
              sum += BigInt(r.amountPaisa as string);
            }
            metrics.push(
              makeValueMetric(def, {
                numericValue: null,
                bigintStringValue: sum.toString(),
                numerator: sum.toString(),
                denominator: null,
                completeness: attrCompleteness,
                isStale: attrHasStale,
                duplicateCountExcluded: attrDuplicatesExcluded,
                dataGapReasons: gaps,
                conflictRefs: attrConflicts,
              }),
            );
          }
        }
        break;
      }
    }
  }

  const frozenMetrics = Object.freeze(metrics);
  const frozenRefs = Object.freeze(sourceRefs);
  const snapshotFingerprint = computeAnalyticsSnapshotFingerprint({
    tenantId: input.tenantId,
    window: input.window,
    scope: input.scope,
    metrics: frozenMetrics,
    sourceRefs: frozenRefs,
    staleSourceDetected,
    incompleteSourceDetected,
  });

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      contractVersion: P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
      snapshotId: input.snapshotId,
      snapshotVersionId: input.snapshotVersionId,
      supersedesSnapshotVersionId: input.supersedesSnapshotVersionId,
      revisionNumber: input.revisionNumber,
      lifecycleStatus: 'COMPUTED' as const,
      tenantId: input.tenantId,
      tenantSource: input.tenantSource,
      window: input.window,
      scope: input.scope,
      metrics: frozenMetrics,
      sourceRefs: frozenRefs,
      staleSourceDetected,
      incompleteSourceDetected,
      snapshotFingerprint,
      isCryptographicIntegrity: false as const,
      calculatedAtUtc: input.calculatedAtUtc,
      correctionReason: null,
      correctionSourceRef: null,
      actorId: input.actorId,
      actorKind: input.actorKind,
      concurrency: input.concurrency,
      trace: input.trace,
      advisoryOnly: true as const,
      mutatesSourceRecords: false as const,
      triggersOperationalOrFinancialActions: false as const,
      preservesSnapshotHistory: true as const,
    }),
  });
}

// ---------------------------------------------------------------------------
// Snapshot Record Validation, Lifecycle & Append-Only Supersession
// ---------------------------------------------------------------------------

export function validateAnalyticsSnapshotRecord(
  record: unknown,
  trustedTenantId: TenantId,
): P10TerritoryAnalyticsResult<P10AnalyticsSnapshotRecord> {
  const errors: P10TerritoryAnalyticsError[] = [];
  if (!scanHostileInput(record, 'snapshot', errors)) {
    return finalize(null as unknown as P10AnalyticsSnapshotRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.MalformedInput,
      'snapshot',
      'Snapshot record must be an object.',
    );
    return finalize(null as unknown as P10AnalyticsSnapshotRecord, errors);
  }

  if (record.contractVersion !== P10_TERRITORY_ANALYTICS_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidContractVersion,
      'snapshot.contractVersion',
      `Expected "${P10_TERRITORY_ANALYTICS_CONTRACT_VERSION}".`,
    );
  }
  if (!isPrefixedId(record.snapshotId, P10_ANALYTICS_SNAPSHOT_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'snapshot.snapshotId',
      'Invalid snapshotId.',
    );
  }
  if (!isPrefixedId(record.snapshotVersionId, P10_ANALYTICS_SNAPSHOT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'snapshot.snapshotVersionId',
      'Invalid snapshotVersionId.',
    );
  }
  if (
    typeof record.lifecycleStatus !== 'string' ||
    !VALID_SNAPSHOT_STATUSES.has(record.lifecycleStatus)
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidLifecycleTransition,
      'snapshot.lifecycleStatus',
      'Unsupported snapshot lifecycleStatus.',
    );
  }
  if (record.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.TenantMismatch,
      'snapshot.tenantId',
      'Snapshot tenantId does not match trustedTenantId.',
    );
  }
  if (record.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.AiActorForbidden,
      'snapshot.actorKind',
      'AI agents cannot own authoritative analytics snapshots.',
    );
  }
  if (
    record.isCryptographicIntegrity !== false ||
    record.advisoryOnly !== true ||
    record.mutatesSourceRecords !== false ||
    record.triggersOperationalOrFinancialActions !== false ||
    record.preservesSnapshotHistory !== true
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.NonClaimBreach,
      'snapshot.nonClaims',
      'Snapshot non-claim flags breached (must be non-cryptographic, advisory, non-mutating, history-preserving).',
    );
  }
  if (
    typeof record.snapshotFingerprint !== 'string' ||
    !FP_REGEX.test(record.snapshotFingerprint)
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.FingerprintMismatch,
      'snapshot.snapshotFingerprint',
      'Malformed snapshotFingerprint.',
    );
  }

  const winRes = validateAnalyticsWindow(record.window);
  if (!winRes.ok) errors.push(...winRes.errors);
  const scopeRes = validateAnalyticsScope(record.scope, trustedTenantId);
  if (!scopeRes.ok) errors.push(...scopeRes.errors);

  if (errors.length === 0) {
    const expectedFp = computeAnalyticsSnapshotFingerprint({
      tenantId: record.tenantId as string,
      window: record.window as P10AnalyticsWindow,
      scope: record.scope as P10AnalyticsScope,
      metrics: record.metrics as readonly P10KpiMetricResult[],
      sourceRefs: record.sourceRefs as readonly P10AnalyticsSourceRef[],
      staleSourceDetected: Boolean(record.staleSourceDetected),
      incompleteSourceDetected: Boolean(record.incompleteSourceDetected),
    });
    if (record.snapshotFingerprint !== expectedFp) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.FingerprintMismatch,
        'snapshot.snapshotFingerprint',
        'Snapshot fingerprint does not match recomputed deterministic digest.',
      );
    }
  }

  return finalize(record as unknown as P10AnalyticsSnapshotRecord, errors);
}

export function transitionAnalyticsSnapshotLifecycle(
  record: P10AnalyticsSnapshotRecord,
  nextStatus: P10AnalyticsSnapshotLifecycleStatus,
  options: {
    readonly trustedTenantId: TenantId;
    readonly actorId: ActorId;
    readonly actorKind: ActorKind;
    readonly nextSnapshotVersionId: P10AnalyticsSnapshotVersionId;
    readonly updatedAtUtc: string;
    readonly reason?: string | null;
    readonly sourceRef?: string | null;
  },
): P10TerritoryAnalyticsResult<P10AnalyticsSnapshotRecord> {
  const errors: P10TerritoryAnalyticsError[] = [];
  const check = validateAnalyticsSnapshotRecord(record, options.trustedTenantId);
  if (!check.ok) return check;

  if (options.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.AiActorForbidden,
      'options.actorKind',
      'AI agents cannot transition analytics snapshots.',
    );
  }
  if (!isValidActorId(options.actorId)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'options.actorId',
      'Valid actorId required.',
    );
  }
  if (!isValidIsoUtcTimestamp(options.updatedAtUtc)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidTimeWindow,
      'options.updatedAtUtc',
      'Valid ISO UTC timestamp required.',
    );
  }
  if (
    !isPrefixedId(options.nextSnapshotVersionId, P10_ANALYTICS_SNAPSHOT_VERSION_ID_PREFIX) ||
    options.nextSnapshotVersionId === record.snapshotVersionId
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidIdentifier,
      'options.nextSnapshotVersionId',
      'Transition requires a new distinct ksnv_ version ID.',
    );
  }
  const allowed = P10_ANALYTICS_SNAPSHOT_TRANSITIONS[record.lifecycleStatus];
  if (!allowed.includes(nextStatus)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidLifecycleTransition,
      'nextStatus',
      `Illegal snapshot transition "${record.lifecycleStatus}" -> "${nextStatus}".`,
    );
  }
  if (nextStatus === 'SUPERSEDED' || nextStatus === 'VOIDED') {
    if (!isValidText(options.reason) || !isValidText(options.sourceRef)) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.MissingCorrectionMetadata,
        'options.reason',
        'SUPERSEDED/VOIDED transitions require explicit non-empty reason and sourceRef.',
      );
    }
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10AnalyticsSnapshotRecord, errors);
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      ...record,
      snapshotVersionId: options.nextSnapshotVersionId,
      supersedesSnapshotVersionId: record.snapshotVersionId,
      revisionNumber: record.revisionNumber + 1,
      lifecycleStatus: nextStatus,
      correctionReason: options.reason ?? record.correctionReason,
      correctionSourceRef: options.sourceRef ?? record.correctionSourceRef,
      actorId: options.actorId,
      actorKind: options.actorKind,
      concurrency: Object.freeze({
        ...record.concurrency,
        aggregateVersion: record.concurrency.aggregateVersion + 1,
        updatedAtUtc: options.updatedAtUtc as P10AnalyticsSnapshotRecord['concurrency']['updatedAtUtc'],
        updatedByActorId: options.actorId,
        actorKind: options.actorKind,
      }),
    }),
  });
}

export function supersedeAnalyticsSnapshot(
  prior: P10AnalyticsSnapshotRecord,
  replacement: P10AnalyticsSnapshotRecord,
  options: {
    readonly trustedTenantId: TenantId;
    readonly correctionReason: string;
    readonly correctionSourceRef: string;
  },
): P10TerritoryAnalyticsResult<{
  readonly supersededPrior: P10AnalyticsSnapshotRecord;
  readonly activeReplacement: P10AnalyticsSnapshotRecord;
}> {
  const errors: P10TerritoryAnalyticsError[] = [];
  const pCheck = validateAnalyticsSnapshotRecord(prior, options.trustedTenantId);
  if (!pCheck.ok) errors.push(...pCheck.errors);
  const rCheck = validateAnalyticsSnapshotRecord(replacement, options.trustedTenantId);
  if (!rCheck.ok) errors.push(...rCheck.errors);

  if (!isValidText(options.correctionReason) || !isValidText(options.correctionSourceRef)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.MissingCorrectionMetadata,
      'options',
      'Supersession requires non-empty correctionReason and correctionSourceRef.',
    );
  }
  if (prior.snapshotId !== replacement.snapshotId) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.HistoricalMutationForbidden,
      'replacement.snapshotId',
      'Replacement snapshot must share prior snapshotId.',
    );
  }
  if (replacement.snapshotVersionId === prior.snapshotVersionId) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.HistoricalMutationForbidden,
      'replacement.snapshotVersionId',
      'Replacement must use a new distinct snapshotVersionId.',
    );
  }
  if (replacement.supersedesSnapshotVersionId !== prior.snapshotVersionId) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.HistoricalMutationForbidden,
      'replacement.supersedesSnapshotVersionId',
      'Replacement must explicitly reference prior.snapshotVersionId.',
    );
  }
  if (replacement.revisionNumber !== prior.revisionNumber + 1) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.HistoricalMutationForbidden,
      'replacement.revisionNumber',
      'Replacement revisionNumber must equal prior.revisionNumber + 1.',
    );
  }
  if (!P10_ANALYTICS_SNAPSHOT_TRANSITIONS[prior.lifecycleStatus].includes('SUPERSEDED')) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidLifecycleTransition,
      'prior.lifecycleStatus',
      `Prior snapshot in "${prior.lifecycleStatus}" cannot be superseded.`,
    );
  }

  if (errors.length > 0) {
    return finalize(
      null as unknown as {
        readonly supersededPrior: P10AnalyticsSnapshotRecord;
        readonly activeReplacement: P10AnalyticsSnapshotRecord;
      },
      errors,
    );
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      supersededPrior: Object.freeze({
        ...prior,
        lifecycleStatus: 'SUPERSEDED' as const,
        correctionReason: options.correctionReason,
        correctionSourceRef: options.correctionSourceRef,
      }),
      activeReplacement: Object.freeze({
        ...replacement,
        correctionReason: options.correctionReason,
        correctionSourceRef: options.correctionSourceRef,
      }),
    }),
  });
}

// ---------------------------------------------------------------------------
// Safe Aggregation Engine (Blocks Ratio Averaging & Cross-Version Mixing)
// ---------------------------------------------------------------------------

export function aggregateKpiMetrics(
  input: P10KpiAggregationInput,
  trustedTenantId: TenantId,
): P10TerritoryAnalyticsResult<P10KpiAggregationResult> {
  const errors: P10TerritoryAnalyticsError[] = [];
  if (!scanHostileInput(input, 'aggregation', errors)) {
    return finalize(null as unknown as P10KpiAggregationResult, errors);
  }
  if (!isRecord(input)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidAggregation,
      'aggregation',
      'Aggregation input must be an object.',
    );
    return finalize(null as unknown as P10KpiAggregationResult, errors);
  }
  if (input.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.TenantMismatch,
      'aggregation.tenantId',
      'Aggregation tenantId does not match trustedTenantId.',
    );
  }
  if (typeof input.kpiKey !== 'string' || !VALID_KPI_KEYS.has(input.kpiKey)) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidAggregation,
      'aggregation.kpiKey',
      'Unknown KPI key.',
    );
    return finalize(null as unknown as P10KpiAggregationResult, errors);
  }

  const canonical = P10_CANONICAL_KPI_CATALOG[input.kpiKey];
  if (input.requestedMode === 'AVERAGE_RATIOS') {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidAggregation,
      'aggregation.requestedMode',
      'Averaging ratios/percentages is forbidden; ratios must be recomputed from summed numerators and denominators.',
    );
  }
  if (
    canonical.aggregationPolicy === 'SUM_ADDITIVE' &&
    input.requestedMode !== 'SUM_COUNTS'
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidAggregation,
      'aggregation.requestedMode',
      `KPI "${input.kpiKey}" requires SUM_COUNTS aggregation.`,
    );
  }
  if (
    canonical.aggregationPolicy === 'RECOMPUTE_RATIO_FROM_TOTALS' &&
    input.requestedMode !== 'RECOMPUTE_RATIO_FROM_TOTALS'
  ) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidAggregation,
      'aggregation.requestedMode',
      `Ratio KPI "${input.kpiKey}" requires RECOMPUTE_RATIO_FROM_TOTALS aggregation.`,
    );
  }

  const winRes = validateAnalyticsWindow(input.expectedWindow);
  if (!winRes.ok) errors.push(...winRes.errors);

  if (!Array.isArray(input.entries) || input.entries.length === 0) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.InvalidAggregation,
      'aggregation.entries',
      'At least one entry is required for aggregation.',
    );
  } else if (input.entries.length > P10_ANALYTICS_MAX_AGGREGATION_INPUTS) {
    pushError(
      errors,
      P10TerritoryAnalyticsErrorCode.LimitExceeded,
      'aggregation.entries',
      `Exceeded max aggregation entries (${P10_ANALYTICS_MAX_AGGREGATION_INPUTS}).`,
    );
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10KpiAggregationResult, errors);
  }

  const gapReasons: string[] = [];
  let isStale = false;
  let unavailableCount = 0;
  let includedCount = 0;
  let sumValue = 0n;
  let sumNum = 0n;
  let sumDen = 0n;
  const roundingMode = input.entries[0].metric.roundingMode;

  for (let i = 0; i < input.entries.length; i += 1) {
    const entry = input.entries[i];
    if (entry.tenantId !== trustedTenantId) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.TenantMismatch,
        `aggregation.entries[${i}].tenantId`,
        'Cross-tenant aggregation entry rejected.',
      );
      continue;
    }
    if (
      entry.window.startUtc !== input.expectedWindow.startUtc ||
      entry.window.endUtc !== input.expectedWindow.endUtc ||
      entry.window.timezone.timeZoneId !== input.expectedWindow.timezone.timeZoneId ||
      entry.window.timezone.utcOffsetMinutes !==
        input.expectedWindow.timezone.utcOffsetMinutes
    ) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.InvalidAggregation,
        `aggregation.entries[${i}].window`,
        'Cannot aggregate metrics across mismatched windows or timezones.',
      );
      continue;
    }
    if (entry.metric.kpiKey !== input.kpiKey) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.InvalidAggregation,
        `aggregation.entries[${i}].metric.kpiKey`,
        'Cannot aggregate different KPI keys together.',
      );
      continue;
    }
    if (entry.metric.unit !== canonical.unit) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.InvalidAggregation,
        `aggregation.entries[${i}].metric.unit`,
        'Cannot aggregate mismatched units.',
      );
      continue;
    }
    if (entry.metric.definitionVersionId !== input.expectedDefinitionVersionId) {
      pushError(
        errors,
        P10TerritoryAnalyticsErrorCode.DefinitionVersionMismatch,
        `aggregation.entries[${i}].metric.definitionVersionId`,
        'Cannot aggregate metrics computed with different KPI definition versions.',
      );
      continue;
    }

    if (entry.metric.isStale) isStale = true;
    if (entry.metric.valueState !== 'VALUE') {
      unavailableCount += 1;
      gapReasons.push(`ENTRY_EXCLUDED_${entry.metric.valueState}:${i}`);
      continue;
    }

    if (canonical.aggregationPolicy === 'SUM_ADDITIVE') {
      const parsed = parseSignedBigInt(entry.metric.bigintStringValue);
      if (parsed === null) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidAggregation,
          `aggregation.entries[${i}].metric.bigintStringValue`,
          'SUM_ADDITIVE metric requires exact integer bigintStringValue.',
        );
        continue;
      }
      sumValue += parsed;
      includedCount += 1;
    } else if (canonical.aggregationPolicy === 'RECOMPUTE_RATIO_FROM_TOTALS') {
      const n = parseSignedBigInt(entry.metric.numerator);
      const d = parseSignedBigInt(entry.metric.denominator);
      if (n === null || d === null || d < 0n) {
        pushError(
          errors,
          P10TerritoryAnalyticsErrorCode.InvalidAggregation,
          `aggregation.entries[${i}].metric`,
          'Ratio recomputation requires exact integer numerator and non-negative denominator.',
        );
        continue;
      }
      sumNum += n;
      sumDen += d;
      includedCount += 1;
    }
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10KpiAggregationResult, errors);
  }

  const completeness: P10AnalyticsSourceCompleteness = isStale
    ? 'STALE'
    : includedCount === 0
      ? 'MISSING'
      : unavailableCount > 0
        ? 'PARTIAL'
        : 'COMPLETE';

  if (includedCount === 0) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        kpiKey: input.kpiKey,
        definitionVersionId: input.expectedDefinitionVersionId,
        unit: canonical.unit,
        aggregationPolicy: canonical.aggregationPolicy,
        valueState: 'UNAVAILABLE_MISSING_DATA' as const,
        numericValue: null,
        bigintStringValue: null,
        numerator: null,
        denominator: null,
        isStale,
        sourceCompleteness: completeness,
        includedCount: 0,
        unavailableCount,
        dataGapReasons: Object.freeze([...gapReasons, 'NO_VALID_ENTRIES_FOR_AGGREGATION']),
      }),
    });
  }

  if (canonical.aggregationPolicy === 'SUM_ADDITIVE') {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        kpiKey: input.kpiKey,
        definitionVersionId: input.expectedDefinitionVersionId,
        unit: canonical.unit,
        aggregationPolicy: canonical.aggregationPolicy,
        valueState: 'VALUE' as const,
        numericValue:
          canonical.unit === 'PAISA' ? null : bigintToSafeNumberOrNull(sumValue),
        bigintStringValue: sumValue.toString(),
        numerator: sumValue.toString(),
        denominator: null,
        isStale,
        sourceCompleteness: completeness,
        includedCount,
        unavailableCount,
        dataGapReasons: Object.freeze(gapReasons),
      }),
    });
  }

  if (sumDen === 0n) {
    return Object.freeze({
      ok: true,
      value: Object.freeze({
        kpiKey: input.kpiKey,
        definitionVersionId: input.expectedDefinitionVersionId,
        unit: canonical.unit,
        aggregationPolicy: canonical.aggregationPolicy,
        valueState: 'NULL_ZERO_DENOMINATOR' as const,
        numericValue: null,
        bigintStringValue: null,
        numerator: sumNum.toString(),
        denominator: '0',
        isStale,
        sourceCompleteness: completeness,
        includedCount,
        unavailableCount,
        dataGapReasons: Object.freeze([...gapReasons, 'ZERO_AGGREGATED_DENOMINATOR']),
      }),
    });
  }

  const bps = computeRatioBps(sumNum, sumDen, roundingMode);
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      kpiKey: input.kpiKey,
      definitionVersionId: input.expectedDefinitionVersionId,
      unit: canonical.unit,
      aggregationPolicy: canonical.aggregationPolicy,
      valueState: 'VALUE' as const,
      numericValue: Number(bps),
      bigintStringValue: bps.toString(),
      numerator: sumNum.toString(),
      denominator: sumDen.toString(),
      isStale,
      sourceCompleteness: completeness,
      includedCount,
      unavailableCount,
      dataGapReasons: Object.freeze(gapReasons),
    }),
  });
}
