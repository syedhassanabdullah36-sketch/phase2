/**
 * Pure, deterministic UI derivation model for P3.8.11 Inventory Intelligence
 * Management Dashboard.
 *
 * Invariants:
 * - ZERO duplicated P3.8 forecasting, risk, valuation, or lifecycle engines.
 * - BigInt-safe exact string formatting (NEVER converts arbitrary integer strings
 *   to JS `number` via `parseFloat` or `Number(...)`).
 * - Unavailable (501), unauthorized (403), unauthenticated (401), malformed, or
 *   missing evidence NEVER renders as zero (`0`), healthy, or fabricated trend.
 * - Role-aware visibility strictly inspects verified `PermissionCode` values and
 *   `ActorKind` (never trusts role name strings). Server remains authoritative.
 * - English (LTR) & Urdu (RTL) ready labels.
 */

import {
  ActorKind,
  INVENTORY_PERMISSIONS,
  PLANNING_PERMISSIONS,
  WAREHOUSE_PERMISSIONS,
  type PermissionCode,
} from '../../shared/index.ts';
import type {
  IntelligenceEvaluationEnvelope,
  IntelligenceResourceState,
} from '../../services/intelligenceClient.ts';

// ============================================================================
// A. Localization (English LTR & Urdu RTL)
// ============================================================================

export type IntelligenceLocale = 'en' | 'ur';

export type IntelligenceTabId =
  | 'overview'
  | 'demand'
  | 'stock-health'
  | 'expiry-risk'
  | 'dead-stock'
  | 'warehouses'
  | 'recommendations'
  | 'lifecycle';

export type DataOriginKind =
  | 'caller_supplied'
  | 'calculated_intelligence'
  | 'uncalibrated_estimate'
  | 'unavailable';

export interface IntelligenceLabels {
  readonly dir: 'ltr' | 'rtl';
  readonly pageEyebrow: string;
  readonly pageTitle: string;
  readonly pageSubtitle: string;
  readonly refreshStatus: string;
  readonly languageToggle: string;
  readonly readOnlyNotice: string;
  readonly loadingLabel: string;
  readonly unavailableLabel: string;
  readonly accessDeniedLabel: string;
  readonly authRequiredLabel: string;
  readonly validationErrorLabel: string;
  readonly errorLabel: string;
  readonly awaitingEvidenceLabel: string;
  readonly runEvaluation: string;
  readonly clearInput: string;
  readonly inputHelperLabel: string;
  readonly restrictedTitle: string;
  readonly persistedReadsTitle: string;
  readonly provenanceLabel: string;
  readonly freshnessLabel: string;
  readonly limitationsLabel: string;
  readonly impactUnavailableLabel: string;
  readonly noTrendsNotice: string;
  readonly dataOrigin: Readonly<Record<DataOriginKind, string>>;
  readonly tabs: Readonly<Record<IntelligenceTabId, string>>;
}

export const INTELLIGENCE_I18N: Readonly<Record<IntelligenceLocale, IntelligenceLabels>> = Object.freeze({
  en: {
    dir: 'ltr',
    pageEyebrow: 'Operational Intelligence · Phase 3.8',
    pageTitle: 'Inventory Intelligence',
    pageSubtitle:
      'Read-only management views over the secured /api/intelligence boundary. All evaluations operate strictly on caller-supplied evidence with no durable persistence, no fabricated live KPIs, and no inventory posting.',
    refreshStatus: 'Refresh Store Status',
    languageToggle: 'اردو (RTL)',
    readOnlyNotice: 'Read-Only · Non-Persistent · Advisory',
    loadingLabel: 'Loading...',
    unavailableLabel: 'Unavailable',
    accessDeniedLabel: 'Access Denied',
    authRequiredLabel: 'Sign-In Required',
    validationErrorLabel: 'Invalid Input',
    errorLabel: 'Error',
    awaitingEvidenceLabel: 'Awaiting Evidence',
    runEvaluation: 'Run Evaluation',
    clearInput: 'Clear Input',
    inputHelperLabel: 'Caller-supplied JSON evidence payload (not live operational data)',
    restrictedTitle: 'Blocked Persistence, Mutations & Open Holds',
    persistedReadsTitle: 'Persistent Store Status',
    provenanceLabel: 'Provenance',
    freshnessLabel: 'Freshness & Time Basis',
    limitationsLabel: 'Known Limitations & Non-Claims',
    impactUnavailableLabel: 'Financial impact unavailable (policy unconfigured or valuation missing)',
    noTrendsNotice: 'Historical trends and live KPIs are unavailable until durable storage is provisioned.',
    dataOrigin: {
      caller_supplied: 'Caller-Supplied Evidence',
      calculated_intelligence: 'Calculated Intelligence',
      uncalibrated_estimate: 'Uncalibrated Estimate (NOT_BACKTESTED)',
      unavailable: 'Unavailable',
    },
    tabs: {
      overview: 'Overview',
      demand: 'Demand & Forecast',
      'stock-health': 'Stock Health',
      'expiry-risk': 'Expiry & Batch',
      'dead-stock': 'Dead Stock & Excess',
      warehouses: 'Warehouses',
      recommendations: 'Recommendations',
      lifecycle: 'Insight Lifecycle',
    },
  },
  ur: {
    dir: 'rtl',
    pageEyebrow: 'آپریشنل انٹیلی جنس · مرحلہ 3.8',
    pageTitle: 'انوینٹری انٹیلی جنس',
    pageSubtitle:
      'محفوظ /api/intelligence باؤنڈری کے ذریعے صرف پڑھنے کی انتظامی اسکرینیں۔ تمام جانچ صرف صارف کے فراہم کردہ شواہد پر ہوتی ہے، بغیر مستقل اسٹوریج، فرضی KPIs، یا اسٹاک پوسٹنگ کے۔',
    refreshStatus: 'اسٹور کی حیثیت تازہ کریں',
    languageToggle: 'English (LTR)',
    readOnlyNotice: 'صرف پڑھنے کے لیے · غیر مستقل · مشاورتی',
    loadingLabel: 'لوڈ ہو رہا ہے...',
    unavailableLabel: 'دستیاب نہیں',
    accessDeniedLabel: 'رسائی مسترد',
    authRequiredLabel: 'لاگ ان درکار',
    validationErrorLabel: 'غلط ان پٹ',
    errorLabel: 'خرابی',
    awaitingEvidenceLabel: 'شواہد درکار ہیں',
    runEvaluation: 'جانچ چلائیں',
    clearInput: 'صاف کریں',
    inputHelperLabel: 'صارف کا فراہم کردہ JSON شواہد پے لوڈ (لائیو آپریشنل ڈیٹا نہیں)',
    restrictedTitle: 'بلاک شدہ اسٹوریج، تبدیلیاں اور فعال ہولڈز',
    persistedReadsTitle: 'مستقل اسٹوریج کی حیثیت',
    provenanceLabel: 'ماخذ اور ثبوت',
    freshnessLabel: 'تازگی اور وقت کی بنیاد',
    limitationsLabel: 'معلوم حدود اور عدم دعوے',
    impactUnavailableLabel: 'مالی اثر دستیاب نہیں (پالیسی یا لاگت کا ڈیٹا موجود نہیں)',
    noTrendsNotice: 'مستقل ڈیٹا بیس فراہم ہونے تک تاریخی رجحانات اور لائیو KPIs دستیاب نہیں ہیں۔',
    dataOrigin: {
      caller_supplied: 'صارف کے فراہم کردہ شواہد',
      calculated_intelligence: 'حساب شدہ انٹیلی جنس',
      uncalibrated_estimate: 'غیر تصدیق شدہ تخمینہ (NOT_BACKTESTED)',
      unavailable: 'دستیاب نہیں',
    },
    tabs: {
      overview: 'جائزہ',
      demand: 'مانگ اور پیش گوئی',
      'stock-health': 'اسٹاک کی صحت',
      'expiry-risk': 'میعاد اور بیچ',
      'dead-stock': 'غیر فعال اور زائد اسٹاک',
      warehouses: 'گودام',
      recommendations: 'سفارشات',
      lifecycle: 'بصیرت لائف سائیکل',
    },
  },
});

// ============================================================================
// B. Permission-Aware UI Visibility Matrix (Zero Role-String Trust)
// ============================================================================

export interface IntelligencePrincipalSummary {
  readonly actorId?: string;
  readonly actorKind: ActorKind;
  readonly roleLabel?: string;
  readonly permissions: readonly PermissionCode[];
}

export interface IntelligenceUiCapabilities {
  readonly isAuthenticated: boolean;
  readonly isAiActor: boolean;
  readonly canReadInventoryIntelligence: boolean;
  readonly canReadWarehouseIntelligence: boolean;
  readonly canReadRecommendations: boolean;
  readonly canEvaluateLifecycleDryRun: boolean;
  /** Always false while insight-specific RBAC remains unratified. */
  readonly insightSpecificRbacRatified: false;
  /** Always false while durable persistence & posting holds remain active. */
  readonly canPersistInsights: false;
  readonly canExecuteMutations: false;
}

export function resolveIntelligenceUiCapabilities(
  principal?: IntelligencePrincipalSummary | null,
): IntelligenceUiCapabilities {
  if (!principal) {
    return Object.freeze({
      isAuthenticated: false,
      isAiActor: false,
      canReadInventoryIntelligence: false,
      canReadWarehouseIntelligence: false,
      canReadRecommendations: false,
      canEvaluateLifecycleDryRun: false,
      insightSpecificRbacRatified: false,
      canPersistInsights: false,
      canExecuteMutations: false,
    });
  }

  const perms = new Set<PermissionCode>(principal.permissions);
  const isAi = principal.actorKind === ActorKind.AiAgent;
  const hasInvRead = perms.has(INVENTORY_PERMISSIONS.READ);

  return Object.freeze({
    isAuthenticated: true,
    isAiActor: isAi,
    canReadInventoryIntelligence: hasInvRead,
    canReadWarehouseIntelligence: perms.has(WAREHOUSE_PERMISSIONS.READ),
    canReadRecommendations: perms.has(PLANNING_PERMISSIONS.READ_REPLENISHMENT),
    canEvaluateLifecycleDryRun: hasInvRead && !isAi,
    insightSpecificRbacRatified: false,
    canPersistInsights: false,
    canExecuteMutations: false,
  });
}

// ============================================================================
// C. BigInt-Safe Exact Quantity & Monetary Formatters (Zero Float Loss)
// ============================================================================

const STRICT_INT_RE = /^-?(0|[1-9][0-9]*)$/;

function insertGroupingCommas(intDigits: string): string {
  const neg = intDigits.startsWith('-');
  const abs = neg ? intDigits.slice(1) : intDigits;
  let out = '';
  for (let i = 0; i < abs.length; i += 1) {
    if (i > 0 && (abs.length - i) % 3 === 0) out += ',';
    out += abs[i];
  }
  return neg ? `-${out}` : out;
}

/**
 * Formats an exact integer string scaled by `10^decimals` (default 3 for
 * QUANTITY_SCALE = 1000, or 2 for paisa) using pure string manipulation.
 * Safe for arbitrarily large BigInt values — never calls `Number()` or `parseFloat()`.
 */
export function formatExactScaledString(
  raw: unknown,
  decimals = 3,
  unitSuffix?: string | null,
): string {
  if (raw === null || raw === undefined) return 'Unavailable';
  const str = typeof raw === 'bigint' ? raw.toString(10) : typeof raw === 'string' ? raw.trim() : null;
  if (str === null || str.length === 0) return 'Unavailable';
  if (!STRICT_INT_RE.test(str)) {
    return unitSuffix ? `${str} ${unitSuffix}` : str;
  }

  const neg = str.startsWith('-');
  const abs = neg ? str.slice(1) : str;

  if (decimals <= 0) {
    const formatted = `${neg ? '-' : ''}${insertGroupingCommas(abs)}`;
    return unitSuffix ? `${formatted} ${unitSuffix}` : formatted;
  }

  const padded = abs.length <= decimals ? abs.padStart(decimals + 1, '0') : abs;
  const whole = insertGroupingCommas(padded.slice(0, padded.length - decimals));
  const fracRaw = padded.slice(padded.length - decimals);
  const frac = fracRaw.replace(/0+$/, '');
  const sign = neg && !(abs === '0') ? '-' : '';
  const value = frac.length > 0 ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
  return unitSuffix ? `${value} ${unitSuffix}` : value;
}

/**
 * Formats an exact integer/decimal value from a P3.8 contract object or raw string
 * without losing precision. Returns `'Unavailable'` if missing or unsafe.
 */
export function formatExactQuantityValue(raw: unknown, fallbackUnit?: string | null): string {
  if (raw === null || raw === undefined) return 'Unavailable';
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const unit = typeof rec.unitId === 'string' ? rec.unitId : fallbackUnit;
    // Canonical P3.8 NormalizedEvidenceQuantity: { scaledInteger, scale, decimalString, isExplicitZero }
    if (typeof rec.scaledInteger === 'string' || typeof rec.scaledInteger === 'bigint') {
      const decimals =
        rec.scale === 1 ? 0 : rec.scale === 10 ? 1 : rec.scale === 100 ? 2 : rec.scale === 1000 ? 3 : null;
      if (decimals !== null) {
        return formatExactScaledString(rec.scaledInteger, decimals, unit);
      }
      if (typeof rec.decimalString === 'string' && rec.decimalString.trim().length > 0) {
        return unit ? `${rec.decimalString.trim()} ${unit}` : rec.decimalString.trim();
      }
    }
    if (typeof rec.decimalString === 'string' && rec.decimalString.trim().length > 0) {
      return unit ? `${rec.decimalString.trim()} ${unit}` : rec.decimalString.trim();
    }
    // Legacy compatibility shapes
    if (typeof rec.exactDecimal === 'string' && rec.exactDecimal.trim().length > 0) {
      return unit ? `${rec.exactDecimal.trim()} ${unit}` : rec.exactDecimal.trim();
    }
    if (typeof rec.scaled === 'string' || typeof rec.scaled === 'bigint') {
      return formatExactScaledString(rec.scaled, 3, unit);
    }
    if (typeof rec.valueScaled === 'string' || typeof rec.valueScaled === 'bigint') {
      return formatExactScaledString(rec.valueScaled, 3, unit);
    }
    return 'Unavailable';
  }
  if (typeof raw === 'string' || typeof raw === 'bigint') {
    return formatExactScaledString(raw, 3, fallbackUnit);
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return fallbackUnit ? `${String(raw)} ${fallbackUnit}` : String(raw);
  }
  return 'Unavailable';
}

/**
 * Formats an exact paisa amount (100 paisa = 1 currency unit) safely with zero
 * floating-point conversion.
 */
export function formatExactPaisaAmount(rawPaisa: unknown, currency = 'PKR'): string {
  if (rawPaisa === null || rawPaisa === undefined) return 'Unavailable';
  const str =
    typeof rawPaisa === 'bigint'
      ? rawPaisa.toString(10)
      : typeof rawPaisa === 'string'
        ? rawPaisa.trim()
        : null;
  if (str === null || !STRICT_INT_RE.test(str)) return 'Unavailable';
  return `${currency} ${formatExactScaledString(str, 2)}`;
}

/**
 * Formats a basis-points integer (`10000` = `100.00%`) without floating-point math.
 */
export function formatBasisPoints(rawBps: unknown): string {
  if (typeof rawBps !== 'number' || !Number.isFinite(rawBps) || !Number.isInteger(rawBps)) {
    return 'Unavailable';
  }
  return `${formatExactScaledString(String(rawBps), 2)}%`;
}

// ============================================================================
// D. Safe Provenance, Findings, Data-Origin & JSON Input Helpers
// ============================================================================

export interface ProvenanceSummary {
  readonly schemaVersion: string | null;
  readonly algorithmVersion: string | null;
  readonly assessmentId: string | null;
  readonly tenantIdentitySource: string | null;
  readonly policyStatus: string | null;
  readonly policyId: string | null;
  readonly policyVersion: string | null;
  readonly dataQualityStatus: string | null;
  readonly evidenceConfidence: string | null;
  readonly evaluationTime: string | null;
  readonly isStale: boolean;
  readonly isForecastBased: boolean;
  readonly isForecastCalibrated: boolean;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function asStr(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

export function extractProvenanceSummary(
  envelope: IntelligenceEvaluationEnvelope | null | undefined,
  nestedKey?: string,
): ProvenanceSummary {
  const root = asRecord(envelope);
  const inner = nestedKey && root ? asRecord(root[nestedKey]) : null;
  const src = inner ?? root;
  const quality = (inner ? asRecord(inner.quality) : null) ?? (root ? asRecord(root.quality) : null);
  const policyRef = src ? asRecord(src.appliedPolicyRef) : null;
  const sourceProv = src ? asRecord(src.sourceProvenance) : null;

  const dq =
    asStr(src?.overallDataQualityStatus) ??
    asStr(src?.dataQualityStatus) ??
    asStr(root?.overallDataQualityStatus) ??
    asStr(root?.dataQualityStatus) ??
    asStr(quality?.status);

  const conf =
    asStr(src?.overallEvidenceConfidence) ??
    asStr(src?.evidenceConfidence) ??
    asStr(root?.overallEvidenceConfidence) ??
    asStr(root?.evidenceConfidence) ??
    asStr(quality?.confidence) ??
    asStr(quality?.confidenceBasis);

  const evalTime =
    asStr(src?.evaluationBusinessDate) ??
    asStr(src?.evaluationTimeUtc) ??
    asStr(src?.evaluatedAtUtc) ??
    asStr(src?.lastTransitionAtUtc) ??
    asStr(src?.asOfUtc) ??
    asStr(sourceProv?.availabilityObservedAtUtc) ??
    asStr(root?.evaluationTimeUtc);

  const isForecastBased =
    src?.isForecast === true ||
    src?.isForecastBased === true ||
    src?.backtestStatus === 'NOT_BACKTESTED' ||
    (envelope?.nonClaims?.forecastBacktestStatus === 'NOT_BACKTESTED' && nestedKey === 'forecast');

  return {
    schemaVersion: asStr(src?.schemaVersion) ?? asStr(root?.schemaVersion),
    algorithmVersion: asStr(src?.algorithmVersion) ?? asStr(root?.algorithmVersion),
    assessmentId: asStr(src?.assessmentId) ?? asStr(src?.insightId) ?? asStr(src?.evidenceId),
    tenantIdentitySource: asStr(src?.tenantIdentitySource),
    policyStatus: asStr(src?.policyStatus),
    policyId: asStr(policyRef?.policyId),
    policyVersion: asStr(policyRef?.policyVersion),
    dataQualityStatus: dq,
    evidenceConfidence: conf,
    evaluationTime: evalTime,
    isStale: dq === 'STALE',
    isForecastBased,
    isForecastCalibrated:
      src?.isStatisticallyValidated === true ||
      src?.isForecastCalibrated === true ||
      src?.backtestStatus === 'BACKTESTED',
  };
}

export function classifyResponseDataOrigin(
  state: IntelligenceResourceState<IntelligenceEvaluationEnvelope>,
  isForecastRoute = false,
): DataOriginKind {
  if (state.status !== 'loaded' || !state.data) return 'unavailable';
  if (isForecastRoute && state.data.ok === true && state.data.forecast) {
    return 'uncalibrated_estimate';
  }
  return 'calculated_intelligence';
}

export interface NormalizedFindingRow {
  readonly code: string;
  readonly severity: string;
  readonly field: string | null;
  readonly explanation: string;
  readonly blocksOperation: boolean;
}

export function extractFindingsList(
  envelope: IntelligenceEvaluationEnvelope | null | undefined,
  nestedKey?: string,
): readonly NormalizedFindingRow[] {
  const root = asRecord(envelope);
  const inner = nestedKey && root ? asRecord(root[nestedKey]) : null;
  const quality = root ? asRecord(root.quality) : null;
  const candidates = [
    root?.findings,
    inner?.findings,
    quality?.findings,
  ];
  const rawList = candidates.find(Array.isArray);
  if (!Array.isArray(rawList)) return [];

  return rawList
    .map((item) => asRecord(item))
    .filter((rec): rec is Record<string, unknown> => rec !== null)
    .map((rec) => ({
      code: asStr(rec.code) ?? 'FINDING',
      severity: asStr(rec.severity) ?? 'info',
      field: asStr(rec.field),
      explanation: asStr(rec.explanation) ?? asStr(rec.message) ?? 'No explanation provided.',
      blocksOperation:
        rec.blocksAssessment === true ||
        rec.blocksCalculation === true ||
        rec.blocksOperation === true,
    }));
}

export function extractLimitationsList(
  envelope: IntelligenceEvaluationEnvelope | null | undefined,
  nestedKey?: string,
): readonly string[] {
  const root = asRecord(envelope);
  const inner = nestedKey && root ? asRecord(root[nestedKey]) : null;
  const raw = Array.isArray(inner?.limitations)
    ? inner.limitations
    : Array.isArray(root?.limitations)
      ? root.limitations
      : [];
  return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

/**
 * Parses caller-supplied JSON safely into a plain object without throwing.
 * Never evaluates code or mutates globals.
 */
export function parseCallerJsonObject(
  rawText: string,
): { readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false; readonly error: string } {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Please paste a JSON object payload before running the evaluation.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? `Invalid JSON syntax: ${err.message}` : 'Invalid JSON syntax.',
    };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Input payload must be a top-level JSON object ({ ... }).' };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

export function formatResourceStatusLabel(
  status: IntelligenceResourceState<unknown>['status'],
  labels: IntelligenceLabels,
): string {
  switch (status) {
    case 'loaded':
      return 'Response Received';
    case 'loading':
      return labels.loadingLabel;
    case 'idle':
      return labels.awaitingEvidenceLabel;
    case 'unavailable_501':
      return `${labels.unavailableLabel} (HTTP 501)`;
    case 'auth_required_401':
      return `${labels.authRequiredLabel} (HTTP 401)`;
    case 'forbidden_403':
      return `${labels.accessDeniedLabel} (HTTP 403)`;
    case 'validation_400':
      return `${labels.validationErrorLabel} (HTTP 400)`;
    case 'malformed_response':
      return `${labels.unavailableLabel} (Malformed)`;
    case 'network_error':
      return `${labels.errorLabel} (Network)`;
    case 'server_error':
      return `${labels.errorLabel} (HTTP 500)`;
  }
}

export interface OverviewAreaStatus {
  readonly tabId: IntelligenceTabId;
  readonly endpoint: string;
  readonly originLabelKey: DataOriginKind;
  readonly allowedByPermissions: boolean;
  readonly requiredPermissionLabel: string;
  readonly state: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
}

export function buildOverviewAreaSummaries(params: {
  readonly capabilities: IntelligenceUiCapabilities;
  readonly states: Readonly<{
    demand: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    stockHealth: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    expiryRisk: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    deadStock: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    warehouse: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    recommendations: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    lifecycle: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  }>;
}): readonly OverviewAreaStatus[] {
  const { capabilities, states } = params;
  return [
    {
      tabId: 'demand',
      endpoint: 'POST /api/intelligence/demand/profile',
      originLabelKey: states.demand.status === 'loaded' ? 'calculated_intelligence' : 'unavailable',
      allowedByPermissions: capabilities.canReadInventoryIntelligence,
      requiredPermissionLabel: INVENTORY_PERMISSIONS.READ,
      state: states.demand,
    },
    {
      tabId: 'stock-health',
      endpoint: 'POST /api/intelligence/stock-health/evaluate',
      originLabelKey: states.stockHealth.status === 'loaded' ? 'calculated_intelligence' : 'unavailable',
      allowedByPermissions: capabilities.canReadInventoryIntelligence,
      requiredPermissionLabel: INVENTORY_PERMISSIONS.READ,
      state: states.stockHealth,
    },
    {
      tabId: 'expiry-risk',
      endpoint: 'POST /api/intelligence/expiry-risk/evaluate',
      originLabelKey: states.expiryRisk.status === 'loaded' ? 'calculated_intelligence' : 'unavailable',
      allowedByPermissions: capabilities.canReadInventoryIntelligence,
      requiredPermissionLabel: INVENTORY_PERMISSIONS.READ,
      state: states.expiryRisk,
    },
    {
      tabId: 'dead-stock',
      endpoint: 'POST /api/intelligence/dead-stock-excess/evaluate',
      originLabelKey: states.deadStock.status === 'loaded' ? 'calculated_intelligence' : 'unavailable',
      allowedByPermissions: capabilities.canReadInventoryIntelligence,
      requiredPermissionLabel: INVENTORY_PERMISSIONS.READ,
      state: states.deadStock,
    },
    {
      tabId: 'warehouses',
      endpoint: 'POST /api/intelligence/warehouse/evaluate',
      originLabelKey: states.warehouse.status === 'loaded' ? 'calculated_intelligence' : 'unavailable',
      allowedByPermissions: capabilities.canReadWarehouseIntelligence,
      requiredPermissionLabel: WAREHOUSE_PERMISSIONS.READ,
      state: states.warehouse,
    },
    {
      tabId: 'recommendations',
      endpoint: 'POST /api/intelligence/recommendations/evaluate',
      originLabelKey: states.recommendations.status === 'loaded' ? 'calculated_intelligence' : 'unavailable',
      allowedByPermissions: capabilities.canReadRecommendations,
      requiredPermissionLabel: PLANNING_PERMISSIONS.READ_REPLENISHMENT,
      state: states.recommendations,
    },
    {
      tabId: 'lifecycle',
      endpoint: 'POST /api/intelligence/lifecycle/identity',
      originLabelKey: states.lifecycle.status === 'loaded' ? 'calculated_intelligence' : 'unavailable',
      allowedByPermissions: capabilities.canReadInventoryIntelligence,
      requiredPermissionLabel: INVENTORY_PERMISSIONS.READ,
      state: states.lifecycle,
    },
  ];
}
