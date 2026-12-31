/**
 * P10.21 — Pure, Deterministic Territory Economics & Market Opportunity
 * Validators, Evaluators, Opportunity Scorer, Prioritizer & Aggregator (`p10.21.v1`).
 *
 * DB-agnostic, isomorphic, non-mutating, zero wall-clock, zero random,
 * zero float string parsing, zero storage I/O, zero network, zero AI authority.
 * Exact bigint arithmetic for monetary minor units, scaled areas, and ratios.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  validateP10ConcurrencyMetadata,
  validateP10TenantContext,
  validateP10TraceContext,
  validateP10ValidTimeRange,
} from './fieldSalesFoundationValidators.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { RoundingMode } from './money.ts';
import { P10_SALES_ATTRIBUTION_CONTRACT_VERSION } from './salesAttributionContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import {
  P10_TERRITORY_ANALYTICS_CONTRACT_VERSION,
  type P10AnalyticsMetricValueState,
  type P10AnalyticsScope,
  type P10AnalyticsSourceCompleteness,
  type P10AnalyticsSourceRef,
  type P10AnalyticsWindow,
} from './territoryAnalyticsContracts.ts';
import {
  validateAnalyticsScope,
  validateAnalyticsWindow,
} from './territoryAnalyticsValidators.ts';
import {
  P10_ECONOMICS_AREA_SCALE,
  P10_ECONOMICS_BPS_SCALE,
  P10_ECONOMICS_FINGERPRINT_PREFIX,
  P10_ECONOMICS_MAX_AGGREGATION_ENTRIES,
  P10_ECONOMICS_MAX_ASSUMPTIONS,
  P10_ECONOMICS_MAX_DATA_GAPS,
  P10_ECONOMICS_MAX_PRIORITIZATION_ITEMS,
  P10_ECONOMICS_MAX_SALES_FACTS,
  P10_ECONOMICS_MAX_SOURCE_REFS,
  P10_ECONOMICS_MAX_TEXT_LENGTH,
  P10_ECONOMICS_MODEL_ID_PREFIX,
  P10_ECONOMICS_MODEL_TRANSITIONS,
  P10_ECONOMICS_MODEL_VERSION_ID_PREFIX,
  P10_ECONOMICS_SNAPSHOT_ID_PREFIX,
  P10_ECONOMICS_SNAPSHOT_TRANSITIONS,
  P10_ECONOMICS_SNAPSHOT_VERSION_ID_PREFIX,
  P10_OPPORTUNITY_DIMENSION_KEYS,
  P10_OPPORTUNITY_MODEL_ID_PREFIX,
  P10_OPPORTUNITY_MODEL_VERSION_ID_PREFIX,
  P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
  P10TerritoryEconomicsErrorCode,
  asP10EconomicsFingerprint,
  type P10AreaUnit,
  type P10ConfidenceLevel,
  type P10EconomicMetricResult,
  type P10EconomicMetricUnit,
  type P10EconomicValueNature,
  type P10EconomicsAggregationInput,
  type P10EconomicsAggregationResult,
  type P10EconomicsFingerprint,
  type P10EconomicsMetricKey,
  type P10EconomicsModelRecord,
  type P10EconomicsSnapshotLifecycleStatus,
  type P10FinancialLineKind,
  type P10OpportunityDimensionContribution,
  type P10OpportunityDimensionKey,
  type P10OpportunityPriorityItem,
  type P10OpportunityScoreResult,
  type P10OpportunityScoringModelRecord,
  type P10TerritoryEconomicsError,
  type P10TerritoryEconomicsEvaluationInput,
  type P10TerritoryEconomicsResult,
  type P10TerritoryEconomicsSnapshotRecord,
} from './territoryEconomicsContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 24_000;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_ID_BODY_REGEX = /^[A-Za-z0-9._-]{3,120}$/;
const SAFE_ACTOR_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SAFE_FORMULA_VERSION_REGEX = /^[a-z0-9][a-z0-9._-]{1,40}$/;
const ISO_CURRENCY_REGEX = /^[A-Z]{3}$/;
const NON_NEGATIVE_INT_STRING_REGEX = /^(?:0|[1-9][0-9]*)$/;
const SIGNED_INT_STRING_REGEX = /^-?(?:0|[1-9][0-9]*)$/;
const FP_REGEX = /^efp_[a-f0-9]{16}$/;

const VALID_DIMENSION_KEYS: ReadonlySet<string> = new Set(P10_OPPORTUNITY_DIMENSION_KEYS);
const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set(Object.values(RoundingMode));
const VALID_MODEL_STATUSES: ReadonlySet<string> = new Set([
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
const VALID_AREA_UNITS: ReadonlySet<string> = new Set(['SQ_KM', 'HECTARES']);

const CONFIDENCE_RANK: Readonly<Record<P10ConfidenceLevel, number>> = Object.freeze({
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
  INSUFFICIENT: 0,
});

const ADDITIVE_METRIC_KEYS: ReadonlySet<P10EconomicsMetricKey> = new Set([
  'TOTAL_MARKET_POTENTIAL_MINOR',
  'SERVICED_MARKET_MINOR',
  'UNSERVED_MARKET_GAP_MINOR',
  'ESTIMATED_DEMAND_VALUE_MINOR',
  'TERRITORY_REVENUE_POTENTIAL_MINOR',
  'ACTUAL_AUTHORITATIVE_SALES_MINOR',
  'ACTUAL_VS_POTENTIAL_VARIANCE_MINOR',
  'ESTIMATED_SERVICING_COST_MINOR',
  'VERIFIED_ACTUAL_TOTAL_COST_MINOR',
  'VERIFIED_VARIABLE_COST_MINOR',
  'GROSS_PROFIT_MINOR',
  'CONTRIBUTION_MARGIN_MINOR',
  'UNDER_SERVED_CUSTOMER_GAP_COUNT',
]);

// ---------------------------------------------------------------------------
// Pure Helpers (Zero Wall-Clock, Zero Random, Zero Float Parsing)
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pushError(
  errors: P10TerritoryEconomicsError[],
  code: P10TerritoryEconomicsErrorCode,
  field: string,
  message: string,
): void {
  errors.push(Object.freeze({ code, field, message }));
}

function finalize<T>(
  value: T,
  errors: P10TerritoryEconomicsError[],
): P10TerritoryEconomicsResult<T> {
  if (errors.length > 0) {
    return Object.freeze({ ok: false, errors: Object.freeze([...errors]) });
  }
  return Object.freeze({ ok: true, value });
}

/** Active-ancestor-stack hostile-input scanner (allows shared immutable DAG refs). */
function scanHostileInput(
  root: unknown,
  field: string,
  errors: P10TerritoryEconomicsError[],
): boolean {
  const active = new WeakSet<object>();
  let visited = 0;

  const walk = (node: unknown, path: string, depth: number): boolean => {
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.LimitExceeded,
        path,
        `Input exceeded max structural scan nodes (${MAX_SCAN_NODES}).`,
      );
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.HostileInput,
        path,
        `Input exceeded max nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      return false;
    }
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'symbol' || typeof node === 'function') {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.HostileInput,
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
        P10TerritoryEconomicsErrorCode.HostileInput,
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

    if (Object.getOwnPropertySymbols(node).length > 0) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.HostileInput,
        path,
        'Symbol keys are disallowed.',
      );
      active.delete(node as object);
      return false;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.HostileInput,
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
          P10TerritoryEconomicsErrorCode.HostileInput,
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
  return (
    typeof value === 'string' &&
    value.startsWith(prefix) &&
    !CONTROL_CHAR_REGEX.test(value) &&
    SAFE_ID_BODY_REGEX.test(value.slice(prefix.length))
  );
}

function isValidActorId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !CONTROL_CHAR_REGEX.test(value) &&
    SAFE_ACTOR_REGEX.test(value)
  );
}

function isValidText(value: unknown, maxLen = P10_ECONOMICS_MAX_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function isValidCurrencyCode(value: unknown): value is string {
  return typeof value === 'string' && ISO_CURRENCY_REGEX.test(value);
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseNonNegativeBigInt(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !NON_NEGATIVE_INT_STRING_REGEX.test(raw)) return null;
  return BigInt(raw);
}

function parseSignedBigInt(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !SIGNED_INT_STRING_REGEX.test(raw)) return null;
  return BigInt(raw);
}

function bigintToSafeNumberOrNull(value: bigint): number | null {
  if (
    value < BigInt(Number.MIN_SAFE_INTEGER) ||
    value > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }
  return Number(value);
}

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
  if (remainder === 0n) return neg ? -quotient : quotient;
  if (mode === RoundingMode.Trunc) return neg ? -quotient : quotient;
  if (mode === RoundingMode.Floor) return neg ? -(quotient + 1n) : quotient;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;
  return neg ? -rounded : rounded;
}

function computeRatioBps(num: bigint, den: bigint, mode: RoundingMode): bigint {
  return divideExactRational(num * P10_ECONOMICS_BPS_SCALE, den, mode);
}

/** Exact integer conversion: 1 SQ_KM = 100 HECTARES. Returns SQ_KM scaled by 1000. */
function convertAreaToSqKmScaled1000(
  scaledValue: bigint,
  unit: P10AreaUnit,
  mode: RoundingMode,
): bigint {
  if (unit === 'SQ_KM') return scaledValue;
  return divideExactRational(scaledValue, 100n, mode);
}

/** Non-cryptographic dual-lane 32-bit FNV-1a hex digest (matches P10.11–P10.20). */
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

function lowerConfidence(a: P10ConfidenceLevel, b: P10ConfidenceLevel): P10ConfidenceLevel {
  return CONFIDENCE_RANK[a] <= CONFIDENCE_RANK[b] ? a : b;
}

function makeMetric(params: {
  readonly metricKey: P10EconomicsMetricKey;
  readonly financialLineKind: P10FinancialLineKind | null;
  readonly valueNature: P10EconomicValueNature;
  readonly currencyCode: string | null;
  readonly unit: P10EconomicMetricUnit;
  readonly valueState: P10AnalyticsMetricValueState;
  readonly numericValue: number | null;
  readonly bigintStringValue: string | null;
  readonly numerator: string | null;
  readonly denominator: string | null;
  readonly sourceCompleteness: P10AnalyticsSourceCompleteness;
  readonly confidence: P10ConfidenceLevel;
  readonly isStale: boolean;
  readonly dataGapReasons?: readonly string[];
  readonly conflictRefs?: readonly string[];
}): P10EconomicMetricResult {
  return Object.freeze({
    metricKey: params.metricKey,
    financialLineKind: params.financialLineKind,
    valueNature: params.valueNature,
    currencyCode: params.currencyCode,
    unit: params.unit,
    valueState: params.valueState,
    numericValue: params.numericValue,
    bigintStringValue: params.bigintStringValue,
    numerator: params.numerator,
    denominator: params.denominator,
    sourceCompleteness: params.sourceCompleteness,
    confidence: params.confidence,
    isStale: params.isStale,
    dataGapReasons: Object.freeze(
      [...(params.dataGapReasons ?? [])].slice(0, P10_ECONOMICS_MAX_DATA_GAPS),
    ),
    conflictRefs: Object.freeze([...(params.conflictRefs ?? [])]),
    advisoryOnly: true as const,
    mutatesSourceRecords: false as const,
  });
}

// ---------------------------------------------------------------------------
// Deterministic Snapshot Fingerprinting (Non-Cryptographic)
// ---------------------------------------------------------------------------

export function computeEconomicsSnapshotFingerprint(input: {
  readonly tenantId: string;
  readonly currencyCode: string;
  readonly modelVersionId: string;
  readonly window: P10AnalyticsWindow;
  readonly scope: P10AnalyticsScope;
  readonly metrics: readonly P10EconomicMetricResult[];
  readonly opportunityScore: P10OpportunityScoreResult;
  readonly overallConfidence: P10ConfidenceLevel;
  readonly sourceRefs: readonly P10AnalyticsSourceRef[];
  readonly staleSourceDetected: boolean;
  readonly incompleteSourceDetected: boolean;
}): P10EconomicsFingerprint {
  const mPart = [...input.metrics]
    .sort((a, b) => compareAscii(a.metricKey, b.metricKey))
    .map((m) =>
      [
        m.metricKey,
        m.valueNature,
        m.currencyCode ?? 'null',
        m.valueState,
        m.numericValue === null ? 'null' : String(m.numericValue),
        m.bigintStringValue ?? 'null',
        m.numerator ?? 'null',
        m.denominator ?? 'null',
        m.sourceCompleteness,
        m.confidence,
        m.isStale ? '1' : '0',
      ].join(':'),
    )
    .join('|');

  const sPart = [
    input.opportunityScore.scoringModelVersionId,
    input.opportunityScore.valueState,
    input.opportunityScore.totalScoreBps === null
      ? 'null'
      : String(input.opportunityScore.totalScoreBps),
    String(input.opportunityScore.availableWeightCoverageBps),
    input.opportunityScore.confidence,
    input.opportunityScore.tieBreakKey,
  ].join(':');

  const rPart = [...input.sourceRefs]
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
    P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
    input.tenantId,
    input.currencyCode,
    input.modelVersionId,
    input.window.startUtc,
    input.window.endUtc,
    input.window.timezone.timeZoneId,
    String(input.window.timezone.utcOffsetMinutes),
    input.scope.scopeKind,
    input.scope.territoryId ?? 'null',
    input.scope.beatId ?? 'null',
    input.overallConfidence,
    input.staleSourceDetected ? '1' : '0',
    input.incompleteSourceDetected ? '1' : '0',
    mPart,
    sPart,
    rPart,
  ].join('||');

  return asP10EconomicsFingerprint(
    `${P10_ECONOMICS_FINGERPRINT_PREFIX}${fnv1aHex64(canonical)}`,
  );
}

// ---------------------------------------------------------------------------
// Economic Model & Opportunity Scoring Model Validators
// ---------------------------------------------------------------------------

export function validateEconomicsModelRecord(
  model: unknown,
  trustedTenantId: TenantId,
): P10TerritoryEconomicsResult<P10EconomicsModelRecord> {
  const errors: P10TerritoryEconomicsError[] = [];
  if (!scanHostileInput(model, 'model', errors)) {
    return finalize(null as unknown as P10EconomicsModelRecord, errors);
  }
  if (!isRecord(model)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidModel,
      'model',
      'Economics model must be an object.',
    );
    return finalize(null as unknown as P10EconomicsModelRecord, errors);
  }

  if (model.contractVersion !== P10_TERRITORY_ECONOMICS_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidContractVersion,
      'model.contractVersion',
      `Expected "${P10_TERRITORY_ECONOMICS_CONTRACT_VERSION}".`,
    );
  }
  if (!isPrefixedId(model.modelId, P10_ECONOMICS_MODEL_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'model.modelId',
      `Expected "${P10_ECONOMICS_MODEL_ID_PREFIX}" prefix.`,
    );
  }
  if (!isPrefixedId(model.modelVersionId, P10_ECONOMICS_MODEL_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'model.modelVersionId',
      `Expected "${P10_ECONOMICS_MODEL_VERSION_ID_PREFIX}" prefix.`,
    );
  }
  if (!isValidCurrencyCode(model.currencyCode)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidCurrency,
      'model.currencyCode',
      'currencyCode must be an uppercase ISO-4217 3-letter code.',
    );
  }
  if (
    typeof model.roundingMode !== 'string' ||
    !VALID_ROUNDING_MODES.has(model.roundingMode)
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidModel,
      'model.roundingMode',
      'Unsupported roundingMode.',
    );
  }
  if (model.areaNormalizationUnit !== 'SQ_KM') {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidUnit,
      'model.areaNormalizationUnit',
      'areaNormalizationUnit must be SQ_KM.',
    );
  }
  if (
    typeof model.formulaVersion !== 'string' ||
    !SAFE_FORMULA_VERSION_REGEX.test(model.formulaVersion)
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidModel,
      'model.formulaVersion',
      'Invalid formulaVersion tag.',
    );
  }
  if (!isSafeNonNegativeInt(model.revisionNumber) || (model.revisionNumber as number) < 1) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidModel,
      'model.revisionNumber',
      'revisionNumber must be an integer >= 1.',
    );
  }
  if (
    typeof model.lifecycleStatus !== 'string' ||
    !VALID_MODEL_STATUSES.has(model.lifecycleStatus)
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidLifecycleTransition,
      'model.lifecycleStatus',
      'Unsupported model lifecycleStatus.',
    );
  }
  if (model.advisoryOnly !== true || model.mutatesSourceRecords !== false) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.NonClaimBreach,
      'model.advisoryOnly',
      'Economics model must remain advisoryOnly: true and mutatesSourceRecords: false.',
    );
  }
  if (model.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.AiActorForbidden,
      'model.actorKind',
      'AI agents cannot author authoritative economics models.',
    );
  }
  if (!isValidActorId(model.actorId)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'model.actorId',
      'Valid actorId required.',
    );
  }

  const tenantRes = validateP10TenantContext({
    tenantId: model.tenantId,
    isolationMode: 'strict_row_scoped',
    source: model.tenantSource,
  });
  if (!tenantRes.ok) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.FoundationValidationFailed,
      'model.tenantId',
      tenantRes.errors.map((e) => e.message).join('; '),
    );
  }
  if (model.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.TenantMismatch,
      'model.tenantId',
      'Economics model tenantId does not match trustedTenantId.',
    );
  }

  if (!Array.isArray(model.assumptions)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidModel,
      'model.assumptions',
      'assumptions must be an array.',
    );
  } else if (model.assumptions.length > P10_ECONOMICS_MAX_ASSUMPTIONS) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.LimitExceeded,
      'model.assumptions',
      `Assumptions exceeded max (${P10_ECONOMICS_MAX_ASSUMPTIONS}).`,
    );
  } else {
    const seenKeys = new Set<string>();
    for (let i = 0; i < model.assumptions.length; i += 1) {
      const a = model.assumptions[i];
      if (!isRecord(a) || !isValidText(a.key) || !isValidText(a.value) || !isValidText(a.sourceRef)) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.InvalidModel,
          `model.assumptions[${i}]`,
          'Each assumption requires non-empty key, value, and sourceRef.',
        );
        continue;
      }
      if (seenKeys.has(a.key)) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.InvalidModel,
          `model.assumptions[${i}].key`,
          `Duplicate assumption key "${a.key}".`,
        );
      }
      seenKeys.add(a.key);
    }
  }

  const effRes = validateP10ValidTimeRange(model.effectiveWindow);
  if (!effRes.ok) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.IncompatiblePeriod,
      'model.effectiveWindow',
      effRes.errors.map((e) => e.message).join('; '),
    );
  }
  const concRes = validateP10ConcurrencyMetadata(model.concurrency);
  if (!concRes.ok) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.FoundationValidationFailed,
      'model.concurrency',
      concRes.errors.map((e) => e.message).join('; '),
    );
  }
  const traceRes = validateP10TraceContext(model.trace);
  if (!traceRes.ok) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.FoundationValidationFailed,
      'model.trace',
      traceRes.errors.map((e) => e.message).join('; '),
    );
  }

  return finalize(model as unknown as P10EconomicsModelRecord, errors);
}

export function validateOpportunityScoringModel(
  model: unknown,
  trustedTenantId: TenantId,
): P10TerritoryEconomicsResult<P10OpportunityScoringModelRecord> {
  const errors: P10TerritoryEconomicsError[] = [];
  if (!scanHostileInput(model, 'scoringModel', errors)) {
    return finalize(null as unknown as P10OpportunityScoringModelRecord, errors);
  }
  if (!isRecord(model)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidModel,
      'scoringModel',
      'Opportunity scoring model must be an object.',
    );
    return finalize(null as unknown as P10OpportunityScoringModelRecord, errors);
  }

  if (model.contractVersion !== P10_TERRITORY_ECONOMICS_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidContractVersion,
      'scoringModel.contractVersion',
      `Expected "${P10_TERRITORY_ECONOMICS_CONTRACT_VERSION}".`,
    );
  }
  if (!isPrefixedId(model.scoringModelId, P10_OPPORTUNITY_MODEL_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'scoringModel.scoringModelId',
      `Expected "${P10_OPPORTUNITY_MODEL_ID_PREFIX}" prefix.`,
    );
  }
  if (!isPrefixedId(model.scoringModelVersionId, P10_OPPORTUNITY_MODEL_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'scoringModel.scoringModelVersionId',
      `Expected "${P10_OPPORTUNITY_MODEL_VERSION_ID_PREFIX}" prefix.`,
    );
  }
  if (model.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.TenantMismatch,
      'scoringModel.tenantId',
      'Scoring model tenantId does not match trustedTenantId.',
    );
  }
  if (model.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.AiActorForbidden,
      'scoringModel.actorKind',
      'AI agents cannot author authoritative scoring models.',
    );
  }
  if (
    model.advisoryOnly !== true ||
    model.reassignsTerritoriesAutomatically !== false
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.NonClaimBreach,
      'scoringModel.advisoryOnly',
      'Scoring model must be advisoryOnly: true and reassignsTerritoriesAutomatically: false.',
    );
  }
  if (
    typeof model.minCoverageBpsForScore !== 'number' ||
    !Number.isSafeInteger(model.minCoverageBpsForScore) ||
    model.minCoverageBpsForScore < 1 ||
    model.minCoverageBpsForScore > 10_000
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
      'scoringModel.minCoverageBpsForScore',
      'minCoverageBpsForScore must be an integer between 1 and 10000.',
    );
  }
  if (
    typeof model.lifecycleStatus !== 'string' ||
    !VALID_MODEL_STATUSES.has(model.lifecycleStatus)
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidLifecycleTransition,
      'scoringModel.lifecycleStatus',
      'Unsupported scoring model lifecycleStatus.',
    );
  }

  if (!Array.isArray(model.weights) || model.weights.length === 0) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
      'scoringModel.weights',
      'weights array is required.',
    );
  } else {
    const seen = new Set<string>();
    let totalWeight = 0;
    for (let i = 0; i < model.weights.length; i += 1) {
      const w = model.weights[i];
      if (!isRecord(w)) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
          `scoringModel.weights[${i}]`,
          'Weight entry must be an object.',
        );
        continue;
      }
      if (typeof w.dimension !== 'string' || !VALID_DIMENSION_KEYS.has(w.dimension)) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
          `scoringModel.weights[${i}].dimension`,
          'Unknown scoring dimension.',
        );
        continue;
      }
      if (seen.has(w.dimension)) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
          `scoringModel.weights[${i}].dimension`,
          `Duplicate scoring dimension "${w.dimension}".`,
        );
      }
      seen.add(w.dimension);
      if (
        typeof w.weightBps !== 'number' ||
        !Number.isSafeInteger(w.weightBps) ||
        w.weightBps < 0 ||
        w.weightBps > 10_000
      ) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
          `scoringModel.weights[${i}].weightBps`,
          'weightBps must be an integer between 0 and 10000.',
        );
        continue;
      }
      if (!isValidText(w.rationale)) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
          `scoringModel.weights[${i}].rationale`,
          'Each scoring weight requires non-empty rationale.',
        );
      }
      totalWeight += w.weightBps;
    }
    if (seen.size !== P10_OPPORTUNITY_DIMENSION_KEYS.length) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
        'scoringModel.weights',
        'All canonical opportunity scoring dimensions must be specified (use 0 weight if disabled).',
      );
    }
    if (totalWeight !== 10_000) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.InvalidScoringWeights,
        'scoringModel.weights',
        `Scoring weights must sum to exactly 10000 bps (received ${totalWeight}).`,
      );
    }
  }

  return finalize(model as unknown as P10OpportunityScoringModelRecord, errors);
}

// ---------------------------------------------------------------------------
// Deterministic Territory Economics & Opportunity Evaluator
// ---------------------------------------------------------------------------

export function evaluateTerritoryEconomicsSnapshot(
  input: P10TerritoryEconomicsEvaluationInput,
  trustedTenantId: TenantId,
): P10TerritoryEconomicsResult<P10TerritoryEconomicsSnapshotRecord> {
  const errors: P10TerritoryEconomicsError[] = [];
  if (!scanHostileInput(input, 'input', errors)) {
    return finalize(null as unknown as P10TerritoryEconomicsSnapshotRecord, errors);
  }
  if (!isRecord(input)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.MalformedInput,
      'input',
      'Evaluation input must be an object.',
    );
    return finalize(null as unknown as P10TerritoryEconomicsSnapshotRecord, errors);
  }

  if (!isPrefixedId(input.snapshotId, P10_ECONOMICS_SNAPSHOT_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'input.snapshotId',
      'Invalid economics snapshotId.',
    );
  }
  if (!isPrefixedId(input.snapshotVersionId, P10_ECONOMICS_SNAPSHOT_VERSION_ID_PREFIX)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'input.snapshotVersionId',
      'Invalid economics snapshotVersionId.',
    );
  }
  if (input.revisionNumber < 1 || !Number.isSafeInteger(input.revisionNumber)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.MalformedInput,
      'input.revisionNumber',
      'revisionNumber must be an integer >= 1.',
    );
  }
  if (input.revisionNumber === 1 && input.supersedesSnapshotVersionId !== null) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.HistoricalMutationForbidden,
      'input.supersedesSnapshotVersionId',
      'Initial revision (1) cannot supersede a prior version.',
    );
  }
  if (input.revisionNumber > 1 && input.supersedesSnapshotVersionId === null) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.HistoricalMutationForbidden,
      'input.supersedesSnapshotVersionId',
      'Revisions > 1 must reference supersedesSnapshotVersionId.',
    );
  }
  if (input.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.TenantMismatch,
      'input.tenantId',
      'Snapshot tenantId does not match trustedTenantId.',
    );
  }
  if (input.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.AiActorForbidden,
      'input.actorKind',
      'AI agents cannot produce authoritative economics snapshots.',
    );
  }
  if (!isValidActorId(input.actorId)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'input.actorId',
      'Valid actorId required.',
    );
  }
  if (!isValidCurrencyCode(input.currencyCode)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidCurrency,
      'input.currencyCode',
      'currencyCode must be an uppercase ISO-4217 3-letter code.',
    );
  }
  if (!isValidIsoUtcTimestamp(input.calculatedAtUtc)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.IncompatiblePeriod,
      'input.calculatedAtUtc',
      'calculatedAtUtc must be a valid ISO UTC timestamp.',
    );
  }

  const winRes = validateAnalyticsWindow(input.window);
  if (!winRes.ok) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.IncompatiblePeriod,
      'input.window',
      winRes.errors.map((e) => e.message).join('; '),
    );
  }
  const scopeRes = validateAnalyticsScope(input.scope, trustedTenantId);
  if (!scopeRes.ok) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.TenantMismatch,
      'input.scope',
      scopeRes.errors.map((e) => e.message).join('; '),
    );
  }

  const modelRes = validateEconomicsModelRecord(input.model, trustedTenantId);
  if (!modelRes.ok) {
    errors.push(...modelRes.errors);
  } else {
    if (input.model.lifecycleStatus !== 'ACTIVE') {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.InvalidModel,
        'input.model.lifecycleStatus',
        'Evaluation requires an ACTIVE economics model.',
      );
    }
    if (input.model.currencyCode !== input.currencyCode) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.IncompatibleCurrency,
        'input.model.currencyCode',
        `Model currency "${input.model.currencyCode}" does not match snapshot currency "${input.currencyCode}".`,
      );
    }
  }

  const scoreModelRes = validateOpportunityScoringModel(
    input.scoringModel,
    trustedTenantId,
  );
  if (!scoreModelRes.ok) {
    errors.push(...scoreModelRes.errors);
  } else if (input.scoringModel.lifecycleStatus !== 'ACTIVE') {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidModel,
      'input.scoringModel.lifecycleStatus',
      'Evaluation requires an ACTIVE opportunity scoring model.',
    );
  }

  // Validate numeric fields (reject negative / float / NaN / Infinity)
  const validateOptNonNegMinor = (val: unknown, field: string): bigint | null => {
    if (val === null) return null;
    const parsed = parseNonNegativeBigInt(val);
    if (parsed === null) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.InvalidNumericValue,
        field,
        `${field} must be null or a non-negative integer decimal string (no floats/negatives).`,
      );
      return null;
    }
    return parsed;
  };
  const validateOptNonNegInt = (val: unknown, field: string): number | null => {
    if (val === null) return null;
    if (!isSafeNonNegativeInt(val)) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.InvalidNumericValue,
        field,
        `${field} must be null or a safe non-negative integer.`,
      );
      return null;
    }
    return val;
  };

  const areaScaled = validateOptNonNegMinor(
    input.territoryAreaScaled1000,
    'input.territoryAreaScaled1000',
  );
  if (input.territoryAreaScaled1000 !== null) {
    if (
      typeof input.territoryAreaUnit !== 'string' ||
      !VALID_AREA_UNITS.has(input.territoryAreaUnit)
    ) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.InvalidUnit,
        'input.territoryAreaUnit',
        'territoryAreaUnit must be SQ_KM or HECTARES when area is provided.',
      );
    }
  }
  const addrCust = validateOptNonNegInt(
    input.addressableCustomersCount,
    'input.addressableCustomersCount',
  );
  const servCust = validateOptNonNegInt(
    input.servicedCustomersCount,
    'input.servicedCustomersCount',
  );
  const totalMkt = validateOptNonNegMinor(
    input.totalMarketPotentialMinor,
    'input.totalMarketPotentialMinor',
  );
  const servMkt = validateOptNonNegMinor(
    input.servicedMarketMinor,
    'input.servicedMarketMinor',
  );
  const estDemand = validateOptNonNegMinor(
    input.estimatedDemandValueMinor,
    'input.estimatedDemandValueMinor',
  );
  const revPotential = validateOptNonNegMinor(
    input.territoryRevenuePotentialMinor,
    'input.territoryRevenuePotentialMinor',
  );
  const estCost = validateOptNonNegMinor(
    input.estimatedServicingCostMinor,
    'input.estimatedServicingCostMinor',
  );
  const actualTotalCost = validateOptNonNegMinor(
    input.verifiedActualTotalCostMinor,
    'input.verifiedActualTotalCostMinor',
  );
  const actualVarCost = validateOptNonNegMinor(
    input.verifiedVariableCostMinor,
    'input.verifiedVariableCostMinor',
  );

  // Validate P10.20 analyticsRef
  if (input.analyticsRef !== null) {
    if (input.analyticsRef.tenantId !== trustedTenantId) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.TenantMismatch,
        'input.analyticsRef.tenantId',
        'Analytics ref tenantId does not match trustedTenantId.',
      );
    }
    if (input.analyticsRef.sourceContractVersion !== P10_TERRITORY_ANALYTICS_CONTRACT_VERSION) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.VersionMismatch,
        'input.analyticsRef.sourceContractVersion',
        `Expected "${P10_TERRITORY_ANALYTICS_CONTRACT_VERSION}".`,
      );
    }
    validateOptNonNegInt(
      input.analyticsRef.completedVisitsCount,
      'input.analyticsRef.completedVisitsCount',
    );
  }

  // Validate external sales facts (tenant, currency, contract version, duplicate revenue protection)
  const sourceRefs: P10AnalyticsSourceRef[] = [];
  let staleSourceDetected = Boolean(input.marketDataIsStale || input.costIsStale);
  let incompleteSourceDetected = false;
  let actualSalesMinorSum: bigint | null = null;
  let salesAllVerified = true;
  let salesHasStale = false;
  const salesConflicts: string[] = [];
  const salesGapReasons: string[] = [];

  if (input.actualSalesFacts === null) {
    incompleteSourceDetected = true;
    salesGapReasons.push('ACTUAL_SALES_FACTS_NOT_SUPPLIED');
  } else if (!Array.isArray(input.actualSalesFacts)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.MalformedInput,
      'input.actualSalesFacts',
      'actualSalesFacts must be an array or null.',
    );
  } else if (input.actualSalesFacts.length > P10_ECONOMICS_MAX_SALES_FACTS) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.LimitExceeded,
      'input.actualSalesFacts',
      `Exceeded max sales facts (${P10_ECONOMICS_MAX_SALES_FACTS}).`,
    );
  } else {
    const claimedFactKeys = new Map<string, string>();
    const seenVersions = new Set<string>();
    let running = 0n;
    let countedAny = false;
    for (let i = 0; i < input.actualSalesFacts.length; i += 1) {
      const f = input.actualSalesFacts[i];
      if (f.tenantId !== trustedTenantId) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.TenantMismatch,
          `input.actualSalesFacts[${i}].tenantId`,
          'Sales fact tenantId mismatch.',
        );
        continue;
      }
      if (f.currencyCode !== input.currencyCode) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.IncompatibleCurrency,
          `input.actualSalesFacts[${i}].currencyCode`,
          `Sales fact currency "${f.currencyCode}" mismatches "${input.currencyCode}".`,
        );
        continue;
      }
      if (f.sourceContractVersion !== P10_SALES_ATTRIBUTION_CONTRACT_VERSION) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.VersionMismatch,
          `input.actualSalesFacts[${i}].sourceContractVersion`,
          `Expected "${P10_SALES_ATTRIBUTION_CONTRACT_VERSION}".`,
        );
        continue;
      }
      const amt = parseNonNegativeBigInt(f.amountMinor);
      if (amt === null) {
        pushError(
          errors,
          P10TerritoryEconomicsErrorCode.InvalidNumericValue,
          `input.actualSalesFacts[${i}].amountMinor`,
          'amountMinor must be non-negative integer decimal string.',
        );
        continue;
      }
      if (f.decisionStatus !== 'ACTIVE') continue;
      if (seenVersions.has(f.attributionVersionId)) continue;
      seenVersions.add(f.attributionVersionId);

      if (f.outcome === 'VALID_ATTRIBUTED' && f.revenueCounted) {
        const existing = claimedFactKeys.get(f.externalFactKey);
        if (existing !== undefined) {
          salesConflicts.push(
            `DUPLICATE_REVENUE_FACT:${f.externalFactKey}:${existing}:${f.attributionId}`,
          );
          continue;
        }
        claimedFactKeys.set(f.externalFactKey, f.attributionId);
        running += amt;
        countedAny = true;
        if (!f.isVerifiedActual) salesAllVerified = false;
      } else if (f.outcome === 'VALID_ATTRIBUTED' && !f.revenueCounted && f.legitimateMultipleServicing) {
        // Legitimate multiple servicing recorded without double-counting revenue
      } else if (
        f.outcome === 'CONFLICTING' ||
        f.outcome === 'AMBIGUOUS' ||
        f.outcome === 'RECONCILIATION_REQUIRED'
      ) {
        salesConflicts.push(`${f.outcome}:${f.externalFactKey}:${f.attributionId}`);
      }
      if (f.isStaleReference) {
        salesHasStale = true;
        staleSourceDetected = true;
      }
      if (sourceRefs.length < P10_ECONOMICS_MAX_SOURCE_REFS) {
        sourceRefs.push(
          Object.freeze({
            domain: f.sourceDomain,
            entityKind: 'sales_attribution_fact',
            entityId: f.externalFactKey,
            versionId: f.attributionVersionId,
            contractVersion: f.sourceContractVersion,
            isStale: f.isStaleReference,
            isIncomplete: !f.isVerifiedActual,
          }),
        );
      }
    }
    actualSalesMinorSum = countedAny || input.actualSalesFacts.length === 0 ? running : 0n;
    if (salesHasStale) salesGapReasons.push('STALE_SALES_ATTRIBUTION_PRESENT');
    if (!salesAllVerified) salesGapReasons.push('UNVERIFIED_ACTUAL_SALES_FACT_PRESENT');
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10TerritoryEconomicsSnapshotRecord, errors);
  }

  const mode = input.model.roundingMode;
  const ccy = input.currencyCode;
  if (input.analyticsRef) {
    if (input.analyticsRef.isStale) staleSourceDetected = true;
    sourceRefs.push(
      Object.freeze({
        domain: 'P10',
        entityKind: 'analytics_snapshot',
        entityId: input.analyticsRef.analyticsSnapshotId,
        versionId: input.analyticsRef.analyticsSnapshotVersionId,
        contractVersion: input.analyticsRef.sourceContractVersion,
        isStale: input.analyticsRef.isStale,
        isIncomplete: input.analyticsRef.completedVisitsCount === null,
      }),
    );
  }
  if (input.marketDataSourceRef) {
    sourceRefs.push(
      Object.freeze({
        domain: 'P10',
        entityKind: 'market_data_source',
        entityId: input.marketDataSourceRef,
        versionId: input.model.modelVersionId,
        contractVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
        isStale: input.marketDataIsStale,
        isIncomplete: !input.marketDataIsVerified,
      }),
    );
  }
  if (input.costSourceRef) {
    sourceRefs.push(
      Object.freeze({
        domain: 'P10',
        entityKind: 'cost_source',
        entityId: input.costSourceRef,
        versionId: input.model.modelVersionId,
        contractVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
        isStale: input.costIsStale,
        isIncomplete: !input.costInputsAreVerified,
      }),
    );
  }

  const mktConf: P10ConfidenceLevel = input.marketDataIsStale
    ? 'LOW'
    : input.marketDataIsVerified
      ? 'HIGH'
      : 'MEDIUM';
  const costConf: P10ConfidenceLevel = input.costIsStale
    ? 'LOW'
    : input.costInputsAreVerified
      ? 'HIGH'
      : 'LOW';
  const salesConf: P10ConfidenceLevel =
    input.actualSalesFacts === null
      ? 'INSUFFICIENT'
      : salesConflicts.length > 0 || salesHasStale
        ? 'LOW'
        : salesAllVerified
          ? 'HIGH'
          : 'MEDIUM';

  const metrics: P10EconomicMetricResult[] = [];
  const pushMissing = (
    metricKey: P10EconomicsMetricKey,
    financialLineKind: P10FinancialLineKind | null,
    valueNature: P10EconomicValueNature,
    unit: P10EconomicMetricUnit,
    reason: string,
    currencyCode: string | null = unit === 'MINOR_CURRENCY' ? ccy : null,
    valueState: P10AnalyticsMetricValueState = 'UNAVAILABLE_MISSING_DATA',
    extra: {
      readonly num?: string | null;
      readonly den?: string | null;
      readonly isStale?: boolean;
      readonly conflicts?: readonly string[];
    } = {},
  ): void => {
    if (valueState === 'UNAVAILABLE_MISSING_DATA') incompleteSourceDetected = true;
    metrics.push(
      makeMetric({
        metricKey,
        financialLineKind,
        valueNature,
        currencyCode,
        unit,
        valueState,
        numericValue: null,
        bigintStringValue: null,
        numerator: extra.num ?? null,
        denominator: extra.den ?? null,
        sourceCompleteness: extra.isStale
          ? 'STALE'
          : valueState === 'NULL_ZERO_DENOMINATOR'
            ? 'COMPLETE'
            : 'MISSING',
        confidence: valueState === 'NULL_ZERO_DENOMINATOR' ? 'MEDIUM' : 'INSUFFICIENT',
        isStale: Boolean(extra.isStale),
        dataGapReasons: [reason],
        conflictRefs: extra.conflicts,
      }),
    );
  };

  // Market potential
  if (totalMkt === null) {
    pushMissing('TOTAL_MARKET_POTENTIAL_MINOR', 'MARKET_POTENTIAL', 'ESTIMATED', 'MINOR_CURRENCY', 'TOTAL_MARKET_POTENTIAL_NOT_SUPPLIED');
  } else {
    metrics.push(makeMetric({
      metricKey: 'TOTAL_MARKET_POTENTIAL_MINOR',
      financialLineKind: 'MARKET_POTENTIAL',
      valueNature: 'ESTIMATED',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: totalMkt.toString(),
      numerator: totalMkt.toString(),
      denominator: null,
      sourceCompleteness: input.marketDataIsStale ? 'STALE' : 'COMPLETE',
      confidence: mktConf,
      isStale: input.marketDataIsStale,
    }));
  }

  // Serviced market
  if (servMkt === null) {
    pushMissing('SERVICED_MARKET_MINOR', 'MARKET_POTENTIAL', 'ESTIMATED', 'MINOR_CURRENCY', 'SERVICED_MARKET_NOT_SUPPLIED');
  } else {
    metrics.push(makeMetric({
      metricKey: 'SERVICED_MARKET_MINOR',
      financialLineKind: 'MARKET_POTENTIAL',
      valueNature: 'ESTIMATED',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: servMkt.toString(),
      numerator: servMkt.toString(),
      denominator: null,
      sourceCompleteness: input.marketDataIsStale ? 'STALE' : 'COMPLETE',
      confidence: mktConf,
      isStale: input.marketDataIsStale,
    }));
  }

  // Unserved market gap (requires BOTH total & serviced)
  let unservedGapMinor: bigint | null = null;
  if (totalMkt === null || servMkt === null) {
    pushMissing('UNSERVED_MARKET_GAP_MINOR', 'MARKET_POTENTIAL', 'DERIVED_GAP', 'MINOR_CURRENCY', 'MISSING_TOTAL_OR_SERVICED_MARKET');
  } else {
    unservedGapMinor = totalMkt - servMkt;
    metrics.push(makeMetric({
      metricKey: 'UNSERVED_MARKET_GAP_MINOR',
      financialLineKind: 'MARKET_POTENTIAL',
      valueNature: 'DERIVED_GAP',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: unservedGapMinor.toString(),
      numerator: unservedGapMinor.toString(),
      denominator: null,
      sourceCompleteness: input.marketDataIsStale ? 'STALE' : 'COMPLETE',
      confidence: mktConf,
      isStale: input.marketDataIsStale,
    }));
  }

  // Market penetration BPS
  if (totalMkt === null || servMkt === null) {
    pushMissing('MARKET_PENETRATION_BPS', 'MARKET_POTENTIAL', 'DERIVED_GAP', 'BPS', 'MISSING_MARKET_INPUTS', null);
  } else if (totalMkt === 0n) {
    pushMissing('MARKET_PENETRATION_BPS', 'MARKET_POTENTIAL', 'DERIVED_GAP', 'BPS', 'ZERO_TOTAL_MARKET_POTENTIAL', null, 'NULL_ZERO_DENOMINATOR', { num: servMkt.toString(), den: '0', isStale: input.marketDataIsStale });
  } else {
    const bps = computeRatioBps(servMkt, totalMkt, mode);
    metrics.push(makeMetric({
      metricKey: 'MARKET_PENETRATION_BPS',
      financialLineKind: 'MARKET_POTENTIAL',
      valueNature: 'DERIVED_GAP',
      currencyCode: null,
      unit: 'BPS',
      valueState: 'VALUE',
      numericValue: bigintToSafeNumberOrNull(bps),
      bigintStringValue: bps.toString(),
      numerator: servMkt.toString(),
      denominator: totalMkt.toString(),
      sourceCompleteness: input.marketDataIsStale ? 'STALE' : 'COMPLETE',
      confidence: mktConf,
      isStale: input.marketDataIsStale,
    }));
  }

  // Estimated demand
  if (estDemand === null) {
    pushMissing('ESTIMATED_DEMAND_VALUE_MINOR', 'ESTIMATED_DEMAND', 'ESTIMATED', 'MINOR_CURRENCY', 'ESTIMATED_DEMAND_NOT_SUPPLIED');
  } else {
    metrics.push(makeMetric({
      metricKey: 'ESTIMATED_DEMAND_VALUE_MINOR',
      financialLineKind: 'ESTIMATED_DEMAND',
      valueNature: 'ESTIMATED',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: estDemand.toString(),
      numerator: estDemand.toString(),
      denominator: null,
      sourceCompleteness: input.marketDataIsStale ? 'STALE' : 'COMPLETE',
      confidence: mktConf,
      isStale: input.marketDataIsStale,
    }));
  }

  // Revenue potential
  if (revPotential === null) {
    pushMissing('TERRITORY_REVENUE_POTENTIAL_MINOR', 'REVENUE', 'ESTIMATED', 'MINOR_CURRENCY', 'REVENUE_POTENTIAL_NOT_SUPPLIED');
  } else {
    metrics.push(makeMetric({
      metricKey: 'TERRITORY_REVENUE_POTENTIAL_MINOR',
      financialLineKind: 'REVENUE',
      valueNature: 'ESTIMATED',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: revPotential.toString(),
      numerator: revPotential.toString(),
      denominator: null,
      sourceCompleteness: input.marketDataIsStale ? 'STALE' : 'COMPLETE',
      confidence: mktConf,
      isStale: input.marketDataIsStale,
    }));
  }

  // Actual authoritative sales
  if (actualSalesMinorSum === null) {
    pushMissing('ACTUAL_AUTHORITATIVE_SALES_MINOR', 'REVENUE', 'ACTUAL_AUTHORITATIVE', 'MINOR_CURRENCY', 'ACTUAL_SALES_FACTS_NOT_SUPPLIED');
  } else {
    metrics.push(makeMetric({
      metricKey: 'ACTUAL_AUTHORITATIVE_SALES_MINOR',
      financialLineKind: 'REVENUE',
      valueNature: 'ACTUAL_AUTHORITATIVE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: actualSalesMinorSum.toString(),
      numerator: actualSalesMinorSum.toString(),
      denominator: null,
      sourceCompleteness: salesHasStale ? 'STALE' : 'COMPLETE',
      confidence: salesConf,
      isStale: salesHasStale,
      dataGapReasons: salesGapReasons,
      conflictRefs: salesConflicts,
    }));
  }

  // Actual vs Potential variance (requires BOTH actual & potential)
  if (actualSalesMinorSum === null || revPotential === null) {
    pushMissing('ACTUAL_VS_POTENTIAL_VARIANCE_MINOR', 'REVENUE', 'DERIVED_VARIANCE', 'MINOR_CURRENCY', 'MISSING_ACTUAL_OR_POTENTIAL_REVENUE');
  } else {
    const variance = actualSalesMinorSum - revPotential;
    metrics.push(makeMetric({
      metricKey: 'ACTUAL_VS_POTENTIAL_VARIANCE_MINOR',
      financialLineKind: 'REVENUE',
      valueNature: 'DERIVED_VARIANCE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: variance.toString(),
      numerator: variance.toString(),
      denominator: null,
      sourceCompleteness: salesHasStale || input.marketDataIsStale ? 'STALE' : 'COMPLETE',
      confidence: lowerConfidence(salesConf, mktConf),
      isStale: salesHasStale || input.marketDataIsStale,
    }));
  }

  // Servicing cost estimates (strictly ESTIMATED)
  if (estCost === null) {
    pushMissing('ESTIMATED_SERVICING_COST_MINOR', 'SERVICING_COST', 'ESTIMATED', 'MINOR_CURRENCY', 'ESTIMATED_SERVICING_COST_NOT_SUPPLIED');
  } else {
    metrics.push(makeMetric({
      metricKey: 'ESTIMATED_SERVICING_COST_MINOR',
      financialLineKind: 'SERVICING_COST',
      valueNature: 'ESTIMATED',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: estCost.toString(),
      numerator: estCost.toString(),
      denominator: null,
      sourceCompleteness: input.costIsStale ? 'STALE' : 'COMPLETE',
      confidence: input.costIsStale ? 'LOW' : 'MEDIUM',
      isStale: input.costIsStale,
    }));
  }

  // Verified actual total cost
  if (actualTotalCost === null || !input.costInputsAreVerified) {
    pushMissing(
      'VERIFIED_ACTUAL_TOTAL_COST_MINOR',
      'SERVICING_COST',
      'ACTUAL_AUTHORITATIVE',
      'MINOR_CURRENCY',
      actualTotalCost === null ? 'ACTUAL_TOTAL_COST_NOT_SUPPLIED' : 'COST_INPUTS_NOT_VERIFIED',
      ccy,
      'UNAVAILABLE_MISSING_DATA',
      { isStale: input.costIsStale },
    );
  } else {
    metrics.push(makeMetric({
      metricKey: 'VERIFIED_ACTUAL_TOTAL_COST_MINOR',
      financialLineKind: 'SERVICING_COST',
      valueNature: 'ACTUAL_AUTHORITATIVE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: actualTotalCost.toString(),
      numerator: actualTotalCost.toString(),
      denominator: null,
      sourceCompleteness: input.costIsStale ? 'STALE' : 'COMPLETE',
      confidence: costConf,
      isStale: input.costIsStale,
    }));
  }

  // Verified variable cost
  if (actualVarCost === null || !input.costInputsAreVerified) {
    pushMissing(
      'VERIFIED_VARIABLE_COST_MINOR',
      'SERVICING_COST',
      'ACTUAL_AUTHORITATIVE',
      'MINOR_CURRENCY',
      actualVarCost === null ? 'VARIABLE_COST_NOT_SUPPLIED' : 'COST_INPUTS_NOT_VERIFIED',
      ccy,
      'UNAVAILABLE_MISSING_DATA',
      { isStale: input.costIsStale },
    );
  } else {
    metrics.push(makeMetric({
      metricKey: 'VERIFIED_VARIABLE_COST_MINOR',
      financialLineKind: 'SERVICING_COST',
      valueNature: 'ACTUAL_AUTHORITATIVE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: actualVarCost.toString(),
      numerator: actualVarCost.toString(),
      denominator: null,
      sourceCompleteness: input.costIsStale ? 'STALE' : 'COMPLETE',
      confidence: costConf,
      isStale: input.costIsStale,
    }));
  }

  // GROSS PROFIT — strictly requires verified actual revenue AND verified actual total cost!
  if (
    actualSalesMinorSum === null ||
    !salesAllVerified ||
    actualTotalCost === null ||
    !input.costInputsAreVerified
  ) {
    pushMissing(
      'GROSS_PROFIT_MINOR',
      'GROSS_PROFIT',
      'ACTUAL_AUTHORITATIVE',
      'MINOR_CURRENCY',
      'PROFIT_REQUIRES_VERIFIED_REVENUE_AND_TOTAL_COST',
      ccy,
      'UNAVAILABLE_MISSING_DATA',
      { isStale: salesHasStale || input.costIsStale },
    );
  } else {
    const gp = actualSalesMinorSum - actualTotalCost;
    metrics.push(makeMetric({
      metricKey: 'GROSS_PROFIT_MINOR',
      financialLineKind: 'GROSS_PROFIT',
      valueNature: 'ACTUAL_AUTHORITATIVE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: gp.toString(),
      numerator: gp.toString(),
      denominator: null,
      sourceCompleteness: salesHasStale || input.costIsStale ? 'STALE' : 'COMPLETE',
      confidence: lowerConfidence(salesConf, costConf),
      isStale: salesHasStale || input.costIsStale,
    }));
  }

  // CONTRIBUTION MARGIN — strictly requires verified actual revenue AND verified variable cost!
  if (
    actualSalesMinorSum === null ||
    !salesAllVerified ||
    actualVarCost === null ||
    !input.costInputsAreVerified
  ) {
    pushMissing(
      'CONTRIBUTION_MARGIN_MINOR',
      'CONTRIBUTION_MARGIN',
      'ACTUAL_AUTHORITATIVE',
      'MINOR_CURRENCY',
      'CONTRIBUTION_REQUIRES_VERIFIED_REVENUE_AND_VARIABLE_COST',
      ccy,
      'UNAVAILABLE_MISSING_DATA',
      { isStale: salesHasStale || input.costIsStale },
    );
  } else {
    const cm = actualSalesMinorSum - actualVarCost;
    metrics.push(makeMetric({
      metricKey: 'CONTRIBUTION_MARGIN_MINOR',
      financialLineKind: 'CONTRIBUTION_MARGIN',
      valueNature: 'ACTUAL_AUTHORITATIVE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: cm.toString(),
      numerator: cm.toString(),
      denominator: null,
      sourceCompleteness: salesHasStale || input.costIsStale ? 'STALE' : 'COMPLETE',
      confidence: lowerConfidence(salesConf, costConf),
      isStale: salesHasStale || input.costIsStale,
    }));
  }

  // Cost-to-serve per completed visit (uses verified actual total cost when available, never confuses with estimated)
  const completedVisits = input.analyticsRef?.completedVisitsCount ?? null;
  if (actualTotalCost === null || !input.costInputsAreVerified || completedVisits === null) {
    pushMissing('COST_TO_SERVE_PER_VISIT_MINOR', 'SERVICING_COST', 'ACTUAL_AUTHORITATIVE', 'MINOR_CURRENCY', 'MISSING_VERIFIED_COST_OR_VISITS');
  } else if (completedVisits === 0) {
    pushMissing('COST_TO_SERVE_PER_VISIT_MINOR', 'SERVICING_COST', 'ACTUAL_AUTHORITATIVE', 'MINOR_CURRENCY', 'ZERO_COMPLETED_VISITS', ccy, 'NULL_ZERO_DENOMINATOR', { num: actualTotalCost.toString(), den: '0', isStale: input.costIsStale });
  } else {
    const perVisit = divideExactRational(actualTotalCost, BigInt(completedVisits), mode);
    metrics.push(makeMetric({
      metricKey: 'COST_TO_SERVE_PER_VISIT_MINOR',
      financialLineKind: 'SERVICING_COST',
      valueNature: 'ACTUAL_AUTHORITATIVE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: perVisit.toString(),
      numerator: actualTotalCost.toString(),
      denominator: String(completedVisits),
      sourceCompleteness: input.costIsStale || input.analyticsRef?.isStale ? 'STALE' : 'COMPLETE',
      confidence: lowerConfidence(costConf, input.analyticsRef?.isStale ? 'LOW' : 'HIGH'),
      isStale: Boolean(input.costIsStale || input.analyticsRef?.isStale),
    }));
  }

  // Cost-to-serve per serviced customer
  if (actualTotalCost === null || !input.costInputsAreVerified || servCust === null) {
    pushMissing('COST_TO_SERVE_PER_CUSTOMER_MINOR', 'SERVICING_COST', 'ACTUAL_AUTHORITATIVE', 'MINOR_CURRENCY', 'MISSING_VERIFIED_COST_OR_SERVICED_CUSTOMERS');
  } else if (servCust === 0) {
    pushMissing('COST_TO_SERVE_PER_CUSTOMER_MINOR', 'SERVICING_COST', 'ACTUAL_AUTHORITATIVE', 'MINOR_CURRENCY', 'ZERO_SERVICED_CUSTOMERS', ccy, 'NULL_ZERO_DENOMINATOR', { num: actualTotalCost.toString(), den: '0', isStale: input.costIsStale });
  } else {
    const perCust = divideExactRational(actualTotalCost, BigInt(servCust), mode);
    metrics.push(makeMetric({
      metricKey: 'COST_TO_SERVE_PER_CUSTOMER_MINOR',
      financialLineKind: 'SERVICING_COST',
      valueNature: 'ACTUAL_AUTHORITATIVE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: perCust.toString(),
      numerator: actualTotalCost.toString(),
      denominator: String(servCust),
      sourceCompleteness: input.costIsStale ? 'STALE' : 'COMPLETE',
      confidence: costConf,
      isStale: input.costIsStale,
    }));
  }

  // Revenue per completed visit
  if (actualSalesMinorSum === null || completedVisits === null) {
    pushMissing('REVENUE_PER_VISIT_MINOR', 'REVENUE', 'ACTUAL_AUTHORITATIVE', 'MINOR_CURRENCY', 'MISSING_ACTUAL_SALES_OR_VISITS');
  } else if (completedVisits === 0) {
    pushMissing('REVENUE_PER_VISIT_MINOR', 'REVENUE', 'ACTUAL_AUTHORITATIVE', 'MINOR_CURRENCY', 'ZERO_COMPLETED_VISITS', ccy, 'NULL_ZERO_DENOMINATOR', { num: actualSalesMinorSum.toString(), den: '0', isStale: salesHasStale });
  } else {
    const revPerVisit = divideExactRational(actualSalesMinorSum, BigInt(completedVisits), mode);
    metrics.push(makeMetric({
      metricKey: 'REVENUE_PER_VISIT_MINOR',
      financialLineKind: 'REVENUE',
      valueNature: 'ACTUAL_AUTHORITATIVE',
      currencyCode: ccy,
      unit: 'MINOR_CURRENCY',
      valueState: 'VALUE',
      numericValue: null,
      bigintStringValue: revPerVisit.toString(),
      numerator: actualSalesMinorSum.toString(),
      denominator: String(completedVisits),
      sourceCompleteness: salesHasStale || input.analyticsRef?.isStale ? 'STALE' : 'COMPLETE',
      confidence: salesConf,
      isStale: Boolean(salesHasStale || input.analyticsRef?.isStale),
    }));
  }

  // Customer density per SQ_KM scaled by 1000
  if (addrCust === null || areaScaled === null || input.territoryAreaUnit === null) {
    pushMissing('CUSTOMER_DENSITY_PER_SQ_KM_SCALED_1000', null, 'ESTIMATED', 'CUSTOMERS_PER_SQ_KM_SCALED_1000', 'MISSING_CUSTOMERS_OR_AREA', null);
  } else {
    const sqKmScaled = convertAreaToSqKmScaled1000(areaScaled, input.territoryAreaUnit, mode);
    if (sqKmScaled === 0n) {
      pushMissing('CUSTOMER_DENSITY_PER_SQ_KM_SCALED_1000', null, 'ESTIMATED', 'CUSTOMERS_PER_SQ_KM_SCALED_1000', 'ZERO_TERRITORY_AREA', null, 'NULL_ZERO_DENOMINATOR', { num: String(addrCust), den: '0' });
    } else {
      // density_scaled_1000 = addrCust * 1000 * 1000 / sqKmScaled1000
      const density = divideExactRational(
        BigInt(addrCust) * P10_ECONOMICS_AREA_SCALE * P10_ECONOMICS_AREA_SCALE,
        sqKmScaled,
        mode,
      );
      metrics.push(makeMetric({
        metricKey: 'CUSTOMER_DENSITY_PER_SQ_KM_SCALED_1000',
        financialLineKind: null,
        valueNature: 'ESTIMATED',
        currencyCode: null,
        unit: 'CUSTOMERS_PER_SQ_KM_SCALED_1000',
        valueState: 'VALUE',
        numericValue: bigintToSafeNumberOrNull(density),
        bigintStringValue: density.toString(),
        numerator: String(addrCust),
        denominator: sqKmScaled.toString(),
        sourceCompleteness: 'COMPLETE',
        confidence: mktConf,
        isStale: input.marketDataIsStale,
      }));
    }
  }

  // Under-served customer gap count & rate BPS
  if (addrCust === null || servCust === null) {
    pushMissing('UNDER_SERVED_CUSTOMER_GAP_COUNT', null, 'DERIVED_GAP', 'COUNT', 'MISSING_ADDRESSABLE_OR_SERVICED_CUSTOMERS', null);
    pushMissing('UNDER_SERVED_RATE_BPS', null, 'DERIVED_GAP', 'BPS', 'MISSING_ADDRESSABLE_OR_SERVICED_CUSTOMERS', null);
  } else {
    const gap = addrCust - servCust;
    metrics.push(makeMetric({
      metricKey: 'UNDER_SERVED_CUSTOMER_GAP_COUNT',
      financialLineKind: null,
      valueNature: 'DERIVED_GAP',
      currencyCode: null,
      unit: 'COUNT',
      valueState: 'VALUE',
      numericValue: gap,
      bigintStringValue: String(gap),
      numerator: String(gap),
      denominator: null,
      sourceCompleteness: input.marketDataIsStale ? 'STALE' : 'COMPLETE',
      confidence: mktConf,
      isStale: input.marketDataIsStale,
    }));
    if (addrCust === 0) {
      pushMissing('UNDER_SERVED_RATE_BPS', null, 'DERIVED_GAP', 'BPS', 'ZERO_ADDRESSABLE_CUSTOMERS', null, 'NULL_ZERO_DENOMINATOR', { num: String(gap), den: '0' });
    } else {
      const rate = computeRatioBps(BigInt(gap), BigInt(addrCust), mode);
      metrics.push(makeMetric({
        metricKey: 'UNDER_SERVED_RATE_BPS',
        financialLineKind: null,
        valueNature: 'DERIVED_GAP',
        currencyCode: null,
        unit: 'BPS',
        valueState: 'VALUE',
        numericValue: bigintToSafeNumberOrNull(rate),
        bigintStringValue: rate.toString(),
        numerator: String(gap),
        denominator: String(addrCust),
        sourceCompleteness: input.marketDataIsStale ? 'STALE' : 'COMPLETE',
        confidence: mktConf,
        isStale: input.marketDataIsStale,
      }));
    }
  }

  // --- Deterministic, Confidence-Aware Opportunity Scoring ---
  const rawByDim = new Map<
    P10OpportunityDimensionKey,
    { rawScoreBps: number | null; sourceRef: string | null; isStale: boolean; isEstimated: boolean }
  >();
  if (Array.isArray(input.dimensionRawScores)) {
    for (const d of input.dimensionRawScores) {
      if (d.normalizedScoreBps !== null) {
        if (
          !Number.isSafeInteger(d.normalizedScoreBps) ||
          d.normalizedScoreBps < 0 ||
          d.normalizedScoreBps > 10_000
        ) {
          pushError(
            errors,
            P10TerritoryEconomicsErrorCode.InvalidNumericValue,
            `input.dimensionRawScores.${d.dimension}`,
            'normalizedScoreBps must be null or integer 0..10000.',
          );
          continue;
        }
      }
      rawByDim.set(d.dimension, {
        rawScoreBps: d.normalizedScoreBps,
        sourceRef: d.sourceRef,
        isStale: d.isStale,
        isEstimated: d.isEstimated,
      });
    }
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10TerritoryEconomicsSnapshotRecord, errors);
  }

  const contributions: P10OpportunityDimensionContribution[] = [];
  const scoreGaps: string[] = [];
  let availableWeight = 0;
  let weightedNum = 0n;
  let scoreHasStale = false;

  for (const w of input.scoringModel.weights) {
    const raw = rawByDim.get(w.dimension);
    if (!raw || raw.rawScoreBps === null) {
      scoreGaps.push(`MISSING_SCORING_DIMENSION:${w.dimension}`);
      contributions.push(
        Object.freeze({
          dimension: w.dimension,
          weightBps: w.weightBps,
          rawScoreBps: null,
          weightedContributionBps: null,
          isMissing: true,
          isStale: false,
          isEstimated: false,
          sourceRef: raw?.sourceRef ?? null,
        }),
      );
      continue;
    }
    if (raw.isStale) {
      scoreHasStale = true;
      staleSourceDetected = true;
    }
    const contrib = divideExactRational(
      BigInt(raw.rawScoreBps) * BigInt(w.weightBps),
      P10_ECONOMICS_BPS_SCALE,
      mode,
    );
    weightedNum += BigInt(raw.rawScoreBps) * BigInt(w.weightBps);
    availableWeight += w.weightBps;
    contributions.push(
      Object.freeze({
        dimension: w.dimension,
        weightBps: w.weightBps,
        rawScoreBps: raw.rawScoreBps,
        weightedContributionBps: Number(contrib),
        isMissing: false,
        isStale: raw.isStale,
        isEstimated: raw.isEstimated,
        sourceRef: raw.sourceRef,
      }),
    );
  }

  const insufficientCoverage = availableWeight < input.scoringModel.minCoverageBpsForScore;
  const totalScoreBps =
    insufficientCoverage || availableWeight === 0
      ? null
      : Number(divideExactRational(weightedNum, BigInt(availableWeight), mode));

  const scoreConfidence: P10ConfidenceLevel = insufficientCoverage
    ? 'INSUFFICIENT'
    : scoreHasStale
      ? 'LOW'
      : availableWeight === 10_000
        ? 'HIGH'
        : availableWeight >= 6_000
          ? 'MEDIUM'
          : 'LOW';

  if (insufficientCoverage) {
    incompleteSourceDetected = true;
    scoreGaps.push(`INSUFFICIENT_WEIGHT_COVERAGE:${availableWeight}<${input.scoringModel.minCoverageBpsForScore}`);
  }

  const tieBreakKey = [
    String(10_000 - (totalScoreBps ?? -1)).padStart(5, '0'),
    String(3 - CONFIDENCE_RANK[scoreConfidence]),
    unservedGapMinor === null
      ? 'Z'
      : unservedGapMinor >= 0n
        ? `A0${(99999999999999999999n - (unservedGapMinor > 99999999999999999999n ? 99999999999999999999n : unservedGapMinor)).toString().padStart(20, '0')}`
        : `A1${unservedGapMinor.toString().replace('-', '').padStart(20, '0')}`,
    input.scope.territoryId ?? input.snapshotId,
  ].join(':');

  const opportunityScore: P10OpportunityScoreResult = Object.freeze({
    scoringModelId: input.scoringModel.scoringModelId,
    scoringModelVersionId: input.scoringModel.scoringModelVersionId,
    formulaVersion: input.scoringModel.formulaVersion,
    valueState: insufficientCoverage ? 'UNAVAILABLE_MISSING_DATA' : 'VALUE',
    totalScoreBps,
    availableWeightCoverageBps: availableWeight,
    confidence: scoreConfidence,
    dimensions: Object.freeze(contributions),
    tieBreakKey,
    dataGapReasons: Object.freeze(scoreGaps),
    advisoryOnly: true as const,
    reassignsTerritoriesAutomatically: false as const,
  });

  const overallConfidence: P10ConfidenceLevel = staleSourceDetected
    ? lowerConfidence(scoreConfidence, 'LOW')
    : incompleteSourceDetected
      ? lowerConfidence(scoreConfidence, 'MEDIUM')
      : scoreConfidence;

  const frozenMetrics = Object.freeze(metrics);
  const frozenRefs = Object.freeze(sourceRefs);
  const snapshotFingerprint = computeEconomicsSnapshotFingerprint({
    tenantId: input.tenantId,
    currencyCode: input.currencyCode,
    modelVersionId: input.model.modelVersionId,
    window: input.window,
    scope: input.scope,
    metrics: frozenMetrics,
    opportunityScore,
    overallConfidence,
    sourceRefs: frozenRefs,
    staleSourceDetected,
    incompleteSourceDetected,
  });

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      contractVersion: P10_TERRITORY_ECONOMICS_CONTRACT_VERSION,
      snapshotId: input.snapshotId,
      snapshotVersionId: input.snapshotVersionId,
      supersedesSnapshotVersionId: input.supersedesSnapshotVersionId,
      revisionNumber: input.revisionNumber,
      lifecycleStatus: 'COMPUTED' as const,
      tenantId: input.tenantId,
      tenantSource: input.tenantSource,
      window: input.window,
      scope: input.scope,
      currencyCode: input.currencyCode,
      modelId: input.model.modelId,
      modelVersionId: input.model.modelVersionId,
      metrics: frozenMetrics,
      opportunityScore,
      overallConfidence,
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
      performsFinancialPosting: false as const,
      mutatesSourceRecords: false as const,
      triggersOperationalActions: false as const,
      preservesSnapshotHistory: true as const,
    }),
  });
}

// ---------------------------------------------------------------------------
// Snapshot Validation, Lifecycle, Supersession, Prioritization & Aggregation
// ---------------------------------------------------------------------------

export function validateEconomicsSnapshotRecord(
  record: unknown,
  trustedTenantId: TenantId,
): P10TerritoryEconomicsResult<P10TerritoryEconomicsSnapshotRecord> {
  const errors: P10TerritoryEconomicsError[] = [];
  if (!scanHostileInput(record, 'snapshot', errors)) {
    return finalize(null as unknown as P10TerritoryEconomicsSnapshotRecord, errors);
  }
  if (!isRecord(record)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.MalformedInput,
      'snapshot',
      'Snapshot must be an object.',
    );
    return finalize(null as unknown as P10TerritoryEconomicsSnapshotRecord, errors);
  }
  if (record.contractVersion !== P10_TERRITORY_ECONOMICS_CONTRACT_VERSION) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidContractVersion,
      'snapshot.contractVersion',
      `Expected "${P10_TERRITORY_ECONOMICS_CONTRACT_VERSION}".`,
    );
  }
  if (record.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.TenantMismatch,
      'snapshot.tenantId',
      'Snapshot tenantId mismatch.',
    );
  }
  if (record.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.AiActorForbidden,
      'snapshot.actorKind',
      'AI agents cannot own authoritative economics snapshots.',
    );
  }
  if (
    record.isCryptographicIntegrity !== false ||
    record.advisoryOnly !== true ||
    record.performsFinancialPosting !== false ||
    record.mutatesSourceRecords !== false ||
    record.triggersOperationalActions !== false ||
    record.preservesSnapshotHistory !== true
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.NonClaimBreach,
      'snapshot.nonClaims',
      'Snapshot non-claim flags breached.',
    );
  }
  if (
    typeof record.lifecycleStatus !== 'string' ||
    !VALID_SNAPSHOT_STATUSES.has(record.lifecycleStatus)
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidLifecycleTransition,
      'snapshot.lifecycleStatus',
      'Invalid snapshot lifecycleStatus.',
    );
  }
  if (
    typeof record.snapshotFingerprint !== 'string' ||
    !FP_REGEX.test(record.snapshotFingerprint)
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.FingerprintMismatch,
      'snapshot.snapshotFingerprint',
      'Malformed snapshotFingerprint.',
    );
  }

  if (errors.length === 0) {
    const expectedFp = computeEconomicsSnapshotFingerprint({
      tenantId: record.tenantId as string,
      currencyCode: record.currencyCode as string,
      modelVersionId: record.modelVersionId as string,
      window: record.window as P10AnalyticsWindow,
      scope: record.scope as P10AnalyticsScope,
      metrics: record.metrics as readonly P10EconomicMetricResult[],
      opportunityScore: record.opportunityScore as P10OpportunityScoreResult,
      overallConfidence: record.overallConfidence as P10ConfidenceLevel,
      sourceRefs: record.sourceRefs as readonly P10AnalyticsSourceRef[],
      staleSourceDetected: Boolean(record.staleSourceDetected),
      incompleteSourceDetected: Boolean(record.incompleteSourceDetected),
    });
    if (record.snapshotFingerprint !== expectedFp) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.FingerprintMismatch,
        'snapshot.snapshotFingerprint',
        'Snapshot fingerprint mismatch.',
      );
    }
  }

  return finalize(record as unknown as P10TerritoryEconomicsSnapshotRecord, errors);
}

export function transitionEconomicsSnapshotLifecycle(
  record: P10TerritoryEconomicsSnapshotRecord,
  nextStatus: P10EconomicsSnapshotLifecycleStatus,
  options: {
    readonly trustedTenantId: TenantId;
    readonly actorId: ActorId;
    readonly actorKind: ActorKind;
    readonly nextSnapshotVersionId: string;
    readonly updatedAtUtc: string;
    readonly reason?: string | null;
    readonly sourceRef?: string | null;
  },
): P10TerritoryEconomicsResult<P10TerritoryEconomicsSnapshotRecord> {
  const errors: P10TerritoryEconomicsError[] = [];
  const check = validateEconomicsSnapshotRecord(record, options.trustedTenantId);
  if (!check.ok) return check;
  if (options.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.AiActorForbidden,
      'options.actorKind',
      'AI agents cannot transition economics snapshots.',
    );
  }
  if (!isPrefixedId(options.nextSnapshotVersionId, P10_ECONOMICS_SNAPSHOT_VERSION_ID_PREFIX) || options.nextSnapshotVersionId === record.snapshotVersionId) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'options.nextSnapshotVersionId',
      'New distinct esnv_ version ID required.',
    );
  }
  if (!P10_ECONOMICS_SNAPSHOT_TRANSITIONS[record.lifecycleStatus].includes(nextStatus)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidLifecycleTransition,
      'nextStatus',
      `Illegal transition "${record.lifecycleStatus}" -> "${nextStatus}".`,
    );
  }
  if (
    (nextStatus === 'SUPERSEDED' || nextStatus === 'VOIDED') &&
    (!isValidText(options.reason) || !isValidText(options.sourceRef))
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.MissingCorrectionMetadata,
      'options',
      'SUPERSEDED/VOIDED transitions require reason and sourceRef.',
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10TerritoryEconomicsSnapshotRecord, errors);
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      ...record,
      snapshotVersionId:
        options.nextSnapshotVersionId as P10TerritoryEconomicsSnapshotRecord['snapshotVersionId'],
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
        updatedAtUtc:
          options.updatedAtUtc as P10TerritoryEconomicsSnapshotRecord['concurrency']['updatedAtUtc'],
        updatedByActorId: options.actorId,
        actorKind: options.actorKind,
      }),
    }),
  });
}

export function supersedeEconomicsSnapshot(
  prior: P10TerritoryEconomicsSnapshotRecord,
  replacement: P10TerritoryEconomicsSnapshotRecord,
  options: {
    readonly trustedTenantId: TenantId;
    readonly correctionReason: string;
    readonly correctionSourceRef: string;
  },
): P10TerritoryEconomicsResult<{
  readonly supersededPrior: P10TerritoryEconomicsSnapshotRecord;
  readonly activeReplacement: P10TerritoryEconomicsSnapshotRecord;
}> {
  const errors: P10TerritoryEconomicsError[] = [];
  const pCheck = validateEconomicsSnapshotRecord(prior, options.trustedTenantId);
  if (!pCheck.ok) errors.push(...pCheck.errors);
  const rCheck = validateEconomicsSnapshotRecord(replacement, options.trustedTenantId);
  if (!rCheck.ok) errors.push(...rCheck.errors);

  if (!isValidText(options.correctionReason) || !isValidText(options.correctionSourceRef)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.MissingCorrectionMetadata,
      'options',
      'Supersession requires non-empty correctionReason and correctionSourceRef.',
    );
  }
  if (
    prior.snapshotId !== replacement.snapshotId ||
    replacement.snapshotVersionId === prior.snapshotVersionId ||
    replacement.supersedesSnapshotVersionId !== prior.snapshotVersionId ||
    replacement.revisionNumber !== prior.revisionNumber + 1
  ) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.HistoricalMutationForbidden,
      'replacement',
      'Replacement must share snapshotId, use a new version ID, link prior version, and increment revisionNumber by 1.',
    );
  }
  if (!P10_ECONOMICS_SNAPSHOT_TRANSITIONS[prior.lifecycleStatus].includes('SUPERSEDED')) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidLifecycleTransition,
      'prior.lifecycleStatus',
      `Prior snapshot in "${prior.lifecycleStatus}" cannot be superseded.`,
    );
  }
  if (errors.length > 0) {
    return finalize(
      null as unknown as {
        readonly supersededPrior: P10TerritoryEconomicsSnapshotRecord;
        readonly activeReplacement: P10TerritoryEconomicsSnapshotRecord;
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

export function prioritizeTerritoryOpportunities(
  snapshots: readonly P10TerritoryEconomicsSnapshotRecord[],
  trustedTenantId: TenantId,
): P10TerritoryEconomicsResult<readonly P10OpportunityPriorityItem[]> {
  const errors: P10TerritoryEconomicsError[] = [];
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.MalformedInput,
      'snapshots',
      'At least one snapshot is required for prioritization.',
    );
    return finalize([], errors);
  }
  if (snapshots.length > P10_ECONOMICS_MAX_PRIORITIZATION_ITEMS) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.LimitExceeded,
      'snapshots',
      `Exceeded max prioritization items (${P10_ECONOMICS_MAX_PRIORITIZATION_ITEMS}).`,
    );
    return finalize([], errors);
  }

  const ref = snapshots[0];
  for (let i = 0; i < snapshots.length; i += 1) {
    const s = snapshots[i];
    const vRes = validateEconomicsSnapshotRecord(s, trustedTenantId);
    if (!vRes.ok) {
      errors.push(...vRes.errors);
      continue;
    }
    if (s.currencyCode !== ref.currencyCode) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.IncompatibleCurrency,
        `snapshots[${i}].currencyCode`,
        'Cannot prioritize snapshots across different currencies.',
      );
    }
    if (
      s.window.startUtc !== ref.window.startUtc ||
      s.window.endUtc !== ref.window.endUtc ||
      s.window.startBoundaryMode !== ref.window.startBoundaryMode ||
      s.window.endBoundaryMode !== ref.window.endBoundaryMode ||
      s.window.periodKey !== ref.window.periodKey ||
      s.window.timezone.timeZoneId !== ref.window.timezone.timeZoneId ||
      s.window.timezone.utcOffsetMinutes !== ref.window.timezone.utcOffsetMinutes
    ) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.IncompatiblePeriod,
        `snapshots[${i}].window`,
        'Cannot prioritize snapshots across different time windows.',
      );
    }
    if (
      s.opportunityScore.scoringModelVersionId !==
      ref.opportunityScore.scoringModelVersionId
    ) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.VersionMismatch,
        `snapshots[${i}].opportunityScore.scoringModelVersionId`,
        'Cannot prioritize snapshots scored with different scoring model versions.',
      );
    }
  }
  if (errors.length > 0) return finalize([], errors);

  const sorted = [...snapshots].sort((a, b) =>
    compareAscii(a.opportunityScore.tieBreakKey, b.opportunityScore.tieBreakKey),
  );
  return Object.freeze({
    ok: true,
    value: Object.freeze(
      sorted.map((s: P10TerritoryEconomicsSnapshotRecord, idx: number) => {
        const gapMetric = s.metrics.find(
          (m: P10EconomicMetricResult) => m.metricKey === 'UNSERVED_MARKET_GAP_MINOR',
        );
        return Object.freeze({
          rank: idx + 1,
          snapshotId: s.snapshotId,
          snapshotVersionId: s.snapshotVersionId,
          territoryId: s.scope.territoryId,
          totalScoreBps: s.opportunityScore.totalScoreBps,
          confidence: s.opportunityScore.confidence,
          unservedMarketGapMinor: gapMetric?.bigintStringValue ?? null,
          tieBreakKey: s.opportunityScore.tieBreakKey,
          advisoryOnly: true as const,
          reassignsTerritoriesAutomatically: false as const,
        });
      }),
    ),
  });
}

export function aggregateTerritoryEconomics(
  input: P10EconomicsAggregationInput,
  trustedTenantId: TenantId,
): P10TerritoryEconomicsResult<P10EconomicsAggregationResult> {
  const errors: P10TerritoryEconomicsError[] = [];
  if (!scanHostileInput(input, 'aggregation', errors)) {
    return finalize(null as unknown as P10EconomicsAggregationResult, errors);
  }
  if (!isRecord(input)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidAggregation,
      'aggregation',
      'Aggregation input must be an object.',
    );
    return finalize(null as unknown as P10EconomicsAggregationResult, errors);
  }
  if (input.tenantId !== trustedTenantId) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.TenantMismatch,
      'aggregation.tenantId',
      'Tenant mismatch.',
    );
  }
  if (!ADDITIVE_METRIC_KEYS.has(input.metricKey)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidAggregation,
      'aggregation.metricKey',
      `Metric "${input.metricKey}" is non-additive (cannot sum ratios/densities/per-visit metrics).`,
    );
  }
  if (!Array.isArray(input.entries) || input.entries.length === 0) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidAggregation,
      'aggregation.entries',
      'At least one entry required.',
    );
  } else if (input.entries.length > P10_ECONOMICS_MAX_AGGREGATION_ENTRIES) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.LimitExceeded,
      'aggregation.entries',
      `Exceeded max aggregation entries (${P10_ECONOMICS_MAX_AGGREGATION_ENTRIES}).`,
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10EconomicsAggregationResult, errors);
  }

  let sum = 0n;
  let includedCount = 0;
  let unavailableCount = 0;
  let isStale = false;
  const gaps: string[] = [];
  const unit: P10EconomicMetricUnit = input.entries[0].metric.unit;

  for (let i = 0; i < input.entries.length; i += 1) {
    const e = input.entries[i];
    if (e.tenantId !== trustedTenantId) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.TenantMismatch,
        `aggregation.entries[${i}].tenantId`,
        'Cross-tenant aggregation entry rejected.',
      );
      continue;
    }
    if (
      input.expectedCurrencyCode !== null &&
      e.currencyCode !== input.expectedCurrencyCode
    ) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.IncompatibleCurrency,
        `aggregation.entries[${i}].currencyCode`,
        'Cannot aggregate across incompatible currencies.',
      );
      continue;
    }
    if (
      e.window.startUtc !== input.expectedWindow.startUtc ||
      e.window.endUtc !== input.expectedWindow.endUtc ||
      e.window.startBoundaryMode !== input.expectedWindow.startBoundaryMode ||
      e.window.endBoundaryMode !== input.expectedWindow.endBoundaryMode ||
      e.window.periodKey !== input.expectedWindow.periodKey ||
      e.window.timezone.timeZoneId !== input.expectedWindow.timezone.timeZoneId ||
      e.window.timezone.utcOffsetMinutes !==
        input.expectedWindow.timezone.utcOffsetMinutes
    ) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.IncompatiblePeriod,
        `aggregation.entries[${i}].window`,
        'Cannot aggregate across incompatible windows/timezones.',
      );
      continue;
    }
    if (e.modelVersionId !== input.expectedModelVersionId) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.VersionMismatch,
        `aggregation.entries[${i}].modelVersionId`,
        'Cannot aggregate across incompatible model versions.',
      );
      continue;
    }
    if (e.metric.metricKey !== input.metricKey || e.metric.unit !== unit) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.InvalidAggregation,
        `aggregation.entries[${i}].metric`,
        'Cannot aggregate mismatched metric keys or units.',
      );
      continue;
    }
    if (e.metric.isStale) isStale = true;
    if (e.metric.valueState !== 'VALUE') {
      unavailableCount += 1;
      gaps.push(`EXCLUDED_${e.metric.valueState}:${i}`);
      continue;
    }
    const parsed = parseSignedBigInt(e.metric.bigintStringValue);
    if (parsed === null) {
      pushError(
        errors,
        P10TerritoryEconomicsErrorCode.InvalidNumericValue,
        `aggregation.entries[${i}].metric.bigintStringValue`,
        'Expected exact integer bigintStringValue.',
      );
      continue;
    }
    sum += parsed;
    includedCount += 1;
  }

  if (errors.length > 0) {
    return finalize(null as unknown as P10EconomicsAggregationResult, errors);
  }

  const completeness: P10AnalyticsSourceCompleteness = isStale
    ? 'STALE'
    : includedCount === 0
      ? 'MISSING'
      : unavailableCount > 0
        ? 'PARTIAL'
        : 'COMPLETE';

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      metricKey: input.metricKey,
      currencyCode: input.expectedCurrencyCode,
      unit,
      valueState: includedCount === 0 ? ('UNAVAILABLE_MISSING_DATA' as const) : ('VALUE' as const),
      numericValue:
        includedCount === 0 || unit === 'MINOR_CURRENCY'
          ? null
          : bigintToSafeNumberOrNull(sum),
      bigintStringValue: includedCount === 0 ? null : sum.toString(),
      numerator: includedCount === 0 ? null : sum.toString(),
      denominator: null,
      isStale,
      sourceCompleteness: completeness,
      includedCount,
      unavailableCount,
      dataGapReasons: Object.freeze(gaps),
    }),
  });
}

// Re-export model transition helper cleanly for lifecycle governance tests
export function transitionEconomicsModelLifecycle(
  model: P10EconomicsModelRecord,
  nextStatus: P10EconomicsModelRecord['lifecycleStatus'],
  options: {
    readonly trustedTenantId: TenantId;
    readonly actorId: ActorId;
    readonly actorKind: ActorKind;
    readonly nextModelVersionId: string;
    readonly updatedAtUtc: string;
  },
): P10TerritoryEconomicsResult<P10EconomicsModelRecord> {
  const errors: P10TerritoryEconomicsError[] = [];
  const check = validateEconomicsModelRecord(model, options.trustedTenantId);
  if (!check.ok) return check;
  if (options.actorKind === ActorKind.AiAgent) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.AiActorForbidden,
      'options.actorKind',
      'AI agents cannot transition economics model lifecycle.',
    );
  }
  if (!isPrefixedId(options.nextModelVersionId, P10_ECONOMICS_MODEL_VERSION_ID_PREFIX) || options.nextModelVersionId === model.modelVersionId) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidIdentifier,
      'options.nextModelVersionId',
      'New distinct emov_ version ID required.',
    );
  }
  if (!P10_ECONOMICS_MODEL_TRANSITIONS[model.lifecycleStatus].includes(nextStatus)) {
    pushError(
      errors,
      P10TerritoryEconomicsErrorCode.InvalidLifecycleTransition,
      'nextStatus',
      `Illegal model transition "${model.lifecycleStatus}" -> "${nextStatus}".`,
    );
  }
  if (errors.length > 0) {
    return finalize(null as unknown as P10EconomicsModelRecord, errors);
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      ...model,
      modelVersionId: options.nextModelVersionId as P10EconomicsModelRecord['modelVersionId'],
      supersedesModelVersionId: model.modelVersionId,
      revisionNumber: model.revisionNumber + 1,
      lifecycleStatus: nextStatus,
      actorId: options.actorId,
      actorKind: options.actorKind,
      concurrency: Object.freeze({
        ...model.concurrency,
        aggregateVersion: model.concurrency.aggregateVersion + 1,
        updatedAtUtc:
          options.updatedAtUtc as P10EconomicsModelRecord['concurrency']['updatedAtUtc'],
        updatedByActorId: options.actorId,
        actorKind: options.actorKind,
      }),
    }),
  });
}
