/**
 * Pure, deterministic view-model, formatting, and localization layer for the
 * P3.9.12 Management Cost Intelligence Dashboard & Reports.
 *
 * Strict invariants:
 * - ZERO duplicate financial, valuation, COGS, margin, or reconciliation math.
 * - BigInt-safe pure-string formatting (never calls `Number()` or `parseFloat()`
 *   on arbitrary integer/monetary strings).
 * - Missing, null, undefined, stale, unverified, or unavailable metrics NEVER
 *   render as zero (`0`). Explicit zero is preserved distinctly as `0` / `0.00`.
 * - UI filters only narrow displayed server-authorized rows; filtering is never
 *   authorization and never fabricates client-recomputed financial totals.
 * - Permission visibility checks canonical `INVENTORY_PERMISSIONS.READ` only;
 *   never trusts role name strings.
 */

import {
  ActorKind,
  INVENTORY_PERMISSIONS,
  type PermissionCode,
} from '../../shared/index.ts';
import type {
  CostEvaluationEnvelope,
  CostResourceState,
} from '../../services/costIntelligenceClient.ts';

// ============================================================================
// A. Localization (English LTR & Urdu RTL)
// ============================================================================

export type CostLocale = 'en' | 'ur';

export type CostTabId =
  | 'overview'
  | 'valuation'
  | 'cogs-margin'
  | 'returns-damage'
  | 'exceptions';

export type EvidenceTrustKind =
  | 'verified'
  | 'partial'
  | 'conflicting'
  | 'unavailable'
  | 'awaiting';

export interface CostLabels {
  readonly dir: 'ltr' | 'rtl';
  readonly pageEyebrow: string;
  readonly pageTitle: string;
  readonly pageSubtitle: string;
  readonly readOnlyNotice: string;
  readonly refreshStatus: string;
  readonly languageToggle: string;
  readonly loadingLabel: string;
  readonly unavailableLabel: string;
  readonly explicitZeroLabel: string;
  readonly accessDeniedLabel: string;
  readonly authRequiredLabel: string;
  readonly validationErrorLabel: string;
  readonly errorLabel: string;
  readonly awaitingEvidenceLabel: string;
  readonly runEvaluation: string;
  readonly clearInput: string;
  readonly inputHelperLabel: string;
  readonly liveReadsTitle: string;
  readonly liveReadsNotice: string;
  readonly blockedTitle: string;
  readonly blockedNotice: string;
  readonly provenanceTitle: string;
  readonly findingsTitle: string;
  readonly noFindingsLabel: string;
  readonly filterDisclaimer: string;
  readonly summaryScopeLabel: string;
  readonly trustLabels: Readonly<Record<EvidenceTrustKind, string>>;
  readonly tabs: Readonly<Record<CostTabId, string>>;
}

export const COST_I18N: Readonly<Record<CostLocale, CostLabels>> = Object.freeze({
  en: {
    dir: 'ltr',
    pageEyebrow: 'Cost Intelligence · Phase 3.9',
    pageTitle: 'Cost Intelligence & Reports',
    pageSubtitle:
      'Read-only management views over the secured /api/cost-intelligence boundary. Reports evaluate caller-supplied snapshots using P3.9.8–P3.9.10 engines with exact BigInt values, explicit coverage, and no fabricated live KPIs or financial posting.',
    readOnlyNotice: 'Read-Only · Non-Persistent · Policy Inactive · No Posting',
    refreshStatus: 'Refresh API Status',
    languageToggle: 'اردو (RTL)',
    loadingLabel: 'Loading...',
    unavailableLabel: 'Unavailable',
    explicitZeroLabel: 'Explicit Zero',
    accessDeniedLabel: 'Access Denied',
    authRequiredLabel: 'Sign-In Required',
    validationErrorLabel: 'Invalid Input',
    errorLabel: 'Error',
    awaitingEvidenceLabel: 'Awaiting Snapshot',
    runEvaluation: 'Evaluate Snapshot',
    clearInput: 'Clear Input',
    inputHelperLabel:
      'Caller-supplied JSON request envelope ({ request, referenceTime, maxAgeMs }) — not live database data',
    liveReadsTitle: 'Live Database Read Status',
    liveReadsNotice:
      'No durable cost-layer, valuation, or sales-ledger persistence exists in this repository. Live reads honestly return HTTP 501 with zero fabricated figures.',
    blockedTitle: 'Blocked Policy Activation, Financial Posting & Open Holds',
    blockedNotice:
      'Permanent costing-policy activation, write-offs, journal entries, and stock/financial posting are blocked (HTTP 403). Zero mutation controls exist in this workspace.',
    provenanceTitle: 'Provenance & Governance Context',
    findingsTitle: 'Evidence Quality Findings & Exceptions',
    noFindingsLabel: 'No findings reported in the current evaluation.',
    filterDisclaimer:
      'Filters narrow display rows only; authorization is enforced exclusively by the server. Summary cards always reflect the full server-returned snapshot.',
    summaryScopeLabel: 'Server Snapshot Summary (all authorized rows returned)',
    trustLabels: {
      verified: 'Verified / Complete',
      partial: 'Partial Coverage',
      conflicting: 'Conflicting / Discrepant',
      unavailable: 'Unavailable',
      awaiting: 'Awaiting Snapshot',
    },
    tabs: {
      overview: 'Overview',
      valuation: 'Inventory Valuation',
      'cogs-margin': 'COGS & Gross Margin',
      'returns-damage': 'Returns & Damage',
      exceptions: 'Exceptions & Evidence',
    },
  },
  ur: {
    dir: 'rtl',
    pageEyebrow: 'لاگت انٹیلی جنس · مرحلہ 3.9',
    pageTitle: 'لاگت انٹیلی جنس اور رپورٹس',
    pageSubtitle:
      'محفوظ /api/cost-intelligence باؤنڈری کے ذریعے صرف پڑھنے کے لیے انتظامی رپورٹس۔ تمام حسابات صارف کے فراہم کردہ اسنیپ شاٹس پر درست BigInt اقدار کے ساتھ ہوتے ہیں، بغیر فرضی لائیو KPIs یا مالی پوسٹنگ کے۔',
    readOnlyNotice: 'صرف پڑھنے کے لیے · غیر مستقل · پالیسی غیر فعال · پوسٹنگ بند',
    refreshStatus: 'API حیثیت تازہ کریں',
    languageToggle: 'English (LTR)',
    loadingLabel: 'لوڈ ہو رہا ہے...',
    unavailableLabel: 'دستیاب نہیں',
    explicitZeroLabel: 'واضح صفر',
    accessDeniedLabel: 'رسائی مسترد',
    authRequiredLabel: 'لاگ ان درکار',
    validationErrorLabel: 'غلط ان پٹ',
    errorLabel: 'خرابی',
    awaitingEvidenceLabel: 'اسنیپ شاٹ درکار ہے',
    runEvaluation: 'اسنیپ شاٹ کی جانچ کریں',
    clearInput: 'صاف کریں',
    inputHelperLabel:
      'صارف کا فراہم کردہ JSON درخواست پے لوڈ ({ request, referenceTime, maxAgeMs }) — لائیو ڈیٹا بیس ڈیٹا نہیں',
    liveReadsTitle: 'لائیو ڈیٹا بیس ریڈ کی حیثیت',
    liveReadsNotice:
      'اس ریپوزٹری میں مستقل کاسٹ لیئر، ویلیوایشن، یا سیلز لیجر اسٹوریج موجود نہیں۔ لائیو ریڈز HTTP 501 واپس کرتے ہیں اور کوئی فرضی اعداد و شمار نہیں دکھاتے۔',
    blockedTitle: 'بلاک شدہ پالیسی ایکٹیویشن، مالی پوسٹنگ اور ہولڈز',
    blockedNotice:
      'مستقل لاگت کی پالیسی، رائٹ آف، جرنل اندراجات اور مالی پوسٹنگ HTTP 403 کے ساتھ بند ہیں۔ اس اسکرین میں تبدیلی کے کوئی بٹن نہیں۔',
    provenanceTitle: 'ماخذ، پالیسی اور گورننس تناظر',
    findingsTitle: 'شواہد کے معیار اور تضادات',
    noFindingsLabel: 'موجودہ جانچ میں کوئی تضاد یا انتباہ نہیں ملا۔',
    filterDisclaimer:
      'فلٹر صرف اسکرین پر قطاریں محدود کرتے ہیں؛ رسائی کی تصدیق صرف سرور کرتا ہے۔ خلاصہ کارڈز ہمیشہ سرور کے پورے اسنیپ شاٹ کی عکاسی کرتے ہیں۔',
    summaryScopeLabel: 'سرور اسنیپ شاٹ خلاصہ (تمام مجاز واپس شدہ قطاریں)',
    trustLabels: {
      verified: 'تصدیق شدہ / مکمل',
      partial: 'جزوی کوریج',
      conflicting: 'متضاد / فرق موجود',
      unavailable: 'دستیاب نہیں',
      awaiting: 'اسنیپ شاٹ درکار ہے',
    },
    tabs: {
      overview: 'جائزہ',
      valuation: 'انوینٹری ویلیوایشن',
      'cogs-margin': 'COGS اور مجموعی منافع',
      'returns-damage': 'واپسی اور نقصان',
      exceptions: 'استثنا اور شواہد',
    },
  },
});

// ============================================================================
// B. Permission-Aware UI Capabilities (Canonical Permissions Only)
// ============================================================================

export interface CostPrincipalSummary {
  readonly actorId?: string;
  readonly actorKind: ActorKind;
  readonly roleLabel?: string;
  readonly permissions: readonly PermissionCode[];
}

export interface CostUiCapabilities {
  readonly isAuthenticated: boolean;
  readonly isAiActor: boolean;
  readonly canReadCostIntelligence: boolean;
  /** Always false while OD-10 remains unratified. */
  readonly financialRbacRatified: false;
  /** Always false while durable persistence & posting holds remain active. */
  readonly canActivatePolicy: false;
  readonly canPostFinancials: false;
  readonly canExecuteWriteOffs: false;
}

export function resolveCostUiCapabilities(
  principal?: CostPrincipalSummary | null,
): CostUiCapabilities {
  if (!principal) {
    return Object.freeze({
      isAuthenticated: false,
      isAiActor: false,
      canReadCostIntelligence: false,
      financialRbacRatified: false,
      canActivatePolicy: false,
      canPostFinancials: false,
      canExecuteWriteOffs: false,
    });
  }
  const perms = new Set<PermissionCode>(principal.permissions);
  return Object.freeze({
    isAuthenticated: true,
    isAiActor: principal.actorKind === ActorKind.AiAgent,
    canReadCostIntelligence: perms.has(INVENTORY_PERMISSIONS.READ),
    financialRbacRatified: false,
    canActivatePolicy: false,
    canPostFinancials: false,
    canExecuteWriteOffs: false,
  });
}

// ============================================================================
// C. BigInt-Safe Exact Formatters (Zero Float Loss, Zero Missing->Zero)
// ============================================================================

const STRICT_INT_RE = /^-?(0|[1-9][0-9]*)$/;

export function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

export function asNonEmptyString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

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
 * Formats an exact scaled integer string (`10^decimals`) without calling
 * `Number()` or `parseFloat()`. Safe for arbitrarily large BigInt strings.
 */
export function formatExactScaledInteger(
  raw: unknown,
  decimals: number,
  options?: { readonly trimTrailingZeros?: boolean; readonly unitSuffix?: string | null },
): string {
  if (raw === null || raw === undefined) return 'Unavailable';
  const str =
    typeof raw === 'bigint'
      ? raw.toString(10)
      : typeof raw === 'string'
        ? raw.trim()
        : null;
  if (str === null || str.length === 0 || !STRICT_INT_RE.test(str)) {
    return 'Unavailable';
  }

  const neg = str.startsWith('-');
  const abs = neg ? str.slice(1) : str;
  const isZero = /^0+$/.test(abs);
  const sign = neg && !isZero ? '-' : '';

  let formatted: string;
  if (decimals <= 0) {
    formatted = `${sign}${insertGroupingCommas(abs)}`;
  } else {
    const padded = abs.length <= decimals ? abs.padStart(decimals + 1, '0') : abs;
    const whole = insertGroupingCommas(padded.slice(0, padded.length - decimals));
    const fracRaw = padded.slice(padded.length - decimals);
    const frac = options?.trimTrailingZeros === true ? fracRaw.replace(/0+$/, '') : fracRaw;
    formatted = frac.length > 0 ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
  }

  return options?.unitSuffix ? `${formatted} ${options.unitSuffix}` : formatted;
}

/**
 * Checks whether a normalized monetary or quantity object represents an
 * explicit zero rather than missing/unavailable evidence.
 */
export function isExplicitZeroValue(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  if (typeof raw === 'bigint') return raw === 0n;
  if (typeof raw === 'string') return raw.trim() === '0';
  const rec = asRecord(raw);
  if (!rec) return false;
  if (rec.isExplicitZero === true) return true;
  if (rec.paisaInteger === '0' || rec.scaledInteger === '0') return true;
  return false;
}

/**
 * Formats a `NormalizedPaisaAmount` or exact paisa integer string with currency.
 * Returns `'Unavailable'` when null/undefined/invalid — NEVER `'PKR 0.00'`.
 */
export function formatExactPaisa(raw: unknown, fallbackCurrency = 'PKR'): string {
  if (raw === null || raw === undefined) return 'Unavailable';
  const rec = asRecord(raw);
  if (rec) {
    const currency = asNonEmptyString(rec.currency) ?? fallbackCurrency;
    if (typeof rec.paisaInteger === 'string' || typeof rec.paisaInteger === 'bigint') {
      const formatted = formatExactScaledInteger(rec.paisaInteger, 2, {
        trimTrailingZeros: false,
      });
      if (formatted !== 'Unavailable') return `${currency} ${formatted}`;
    }
    const major = asNonEmptyString(rec.majorDecimalString);
    if (major && /^-?\d+(\.\d+)?$/.test(major)) {
      const [intPart, fracPart] = major.split('.');
      const grouped = insertGroupingCommas(intPart);
      return fracPart !== undefined
        ? `${currency} ${grouped}.${fracPart}`
        : `${currency} ${grouped}`;
    }
    return 'Unavailable';
  }
  const formatted = formatExactScaledInteger(raw, 2, { trimTrailingZeros: false });
  return formatted === 'Unavailable' ? 'Unavailable' : `${fallbackCurrency} ${formatted}`;
}

/**
 * Formats a `NormalizedEvidenceQuantity` or exact scaled integer string
 * (scale = 1000). Returns `'Unavailable'` when missing or invalid.
 */
export function formatExactQty(raw: unknown, fallbackUnit?: string | null): string {
  if (raw === null || raw === undefined) return 'Unavailable';
  const rec = asRecord(raw);
  if (rec) {
    const unit = asNonEmptyString(rec.unitId) ?? fallbackUnit ?? null;
    if (typeof rec.scaledInteger === 'string' || typeof rec.scaledInteger === 'bigint') {
      const scale = rec.scale;
      const decimals =
        scale === 1 ? 0 : scale === 10 ? 1 : scale === 100 ? 2 : scale === 1000 ? 3 : 3;
      const formatted = formatExactScaledInteger(rec.scaledInteger, decimals, {
        trimTrailingZeros: true,
        unitSuffix: unit,
      });
      if (formatted !== 'Unavailable') return formatted;
    }
    const dec = asNonEmptyString(rec.decimalString);
    if (dec) return unit ? `${dec} ${unit}` : dec;
    return 'Unavailable';
  }
  return formatExactScaledInteger(raw, 3, {
    trimTrailingZeros: true,
    unitSuffix: fallbackUnit ?? null,
  });
}

/**
 * Formats exact integer basis-points (`10000` -> `'100.00%'`, `2500` -> `'25.00%'`,
 * `0` -> `'0.00%'`, `null`/`undefined` -> `'Unavailable'`).
 * Pure string math — safe for arbitrarily large or negative BigInt strings.
 */
export function formatBasisPointsExact(raw: unknown): string {
  if (raw === null || raw === undefined) return 'Unavailable';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw)) return 'Unavailable';
    return `${formatExactScaledInteger(String(raw), 2, { trimTrailingZeros: false })}%`;
  }
  const formatted = formatExactScaledInteger(raw, 2, { trimTrailingZeros: false });
  return formatted === 'Unavailable' ? 'Unavailable' : `${formatted}%`;
}

/**
 * Displays an `ExactRationalUnitCost` losslessly without floating-point division.
 */
export function formatRationalUnitCost(raw: unknown): string {
  const rec = asRecord(raw);
  if (!rec) return 'Unavailable';
  const currency = asNonEmptyString(rec.currency) ?? 'PKR';
  const num = asNonEmptyString(rec.reducedNumerator) ?? asNonEmptyString(rec.numeratorPaisaTimesQtyScale);
  const den = asNonEmptyString(rec.reducedDenominator) ?? asNonEmptyString(rec.denominatorQtyScaled);
  if (!num || !den || !STRICT_INT_RE.test(num) || !STRICT_INT_RE.test(den)) {
    return 'Unavailable';
  }
  if (den === '1') {
    return `${currency} ${formatExactScaledInteger(num, 2, { trimTrailingZeros: false })} / unit`;
  }
  return `${currency} (${num} / ${den}) paisa / unit`;
}

// ============================================================================
// D. Status, Provenance, Findings & Safe Display Filters
// ============================================================================

export function formatCostResourceStatusLabel(
  status: CostResourceState<unknown>['status'],
  labels: CostLabels,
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

export function classifyValuationTrust(statusRaw: unknown): EvidenceTrustKind {
  switch (statusRaw) {
    case 'FULL':
    case 'VALUED':
      return 'verified';
    case 'PARTIAL':
    case 'PARTIALLY_VALUED':
      return 'partial';
    case 'NONE':
    case 'UNVALUED':
      return 'unavailable';
    default:
      return 'unavailable';
  }
}

export function classifyMarginTrust(statusRaw: unknown): EvidenceTrustKind {
  switch (statusRaw) {
    case 'AVAILABLE':
    case 'FULL':
      return 'verified';
    case 'PARTIAL':
      return 'partial';
    case 'UNAVAILABLE':
      return 'unavailable';
    default:
      return 'unavailable';
  }
}

export function classifyReconciliationTrust(statusRaw: unknown): EvidenceTrustKind {
  switch (statusRaw) {
    case 'RECONCILED':
      return 'verified';
    case 'PARTIAL':
      return 'partial';
    case 'DISCREPANT':
      return 'conflicting';
    case 'UNAVAILABLE':
      return 'unavailable';
    default:
      return 'unavailable';
  }
}

export interface CostProvenanceInfo {
  readonly schemaVersion: string | null;
  readonly runOrSnapshotId: string | null;
  readonly method: string | null;
  readonly methodContractVersion: string | null;
  readonly policyId: string | null;
  readonly policyVersion: string | null;
  readonly poolGranularity: string | null;
  readonly currency: string | null;
  readonly evaluatedAt: string | null;
  readonly tenantIdentitySource: string | null;
  readonly isPersisted: boolean;
  readonly isProductionActivated: boolean;
  readonly isFinancialPosting: boolean;
}

export function extractCostProvenance(
  envelope: CostEvaluationEnvelope | null | undefined,
  nestedKey: 'valuation' | 'report' | 'reconciliation',
): CostProvenanceInfo | null {
  const root = asRecord(envelope);
  if (!root) return null;
  const payload = asRecord(root[nestedKey]);
  if (!payload) return null;
  const evaluatedAtObj = asRecord(payload.evaluatedAt);
  const nonClaims = asRecord(payload.nonClaims) ?? asRecord(root.nonClaims);
  const apiNonClaims = asRecord(root.apiNonClaims);

  return {
    schemaVersion: asNonEmptyString(payload.schemaVersion),
    runOrSnapshotId: asNonEmptyString(payload.snapshotId) ?? asNonEmptyString(payload.runId),
    method: asNonEmptyString(payload.method),
    methodContractVersion: asNonEmptyString(payload.methodContractVersion),
    policyId: asNonEmptyString(payload.policyId),
    policyVersion: asNonEmptyString(payload.policyVersion),
    poolGranularity: asNonEmptyString(payload.poolGranularity),
    currency: asNonEmptyString(payload.currency),
    evaluatedAt:
      asNonEmptyString(evaluatedAtObj?.utc) ?? asNonEmptyString(evaluatedAtObj?.raw),
    tenantIdentitySource: asNonEmptyString(payload.tenantIdentitySource),
    isPersisted: nonClaims?.isPersisted === true || apiNonClaims?.isPersisted === true,
    isProductionActivated:
      nonClaims?.isProductionActivated === true || apiNonClaims?.costingPolicyActivated === true,
    isFinancialPosting:
      nonClaims?.isFinancialPosting === true || apiNonClaims?.financialPostingEnabled === true,
  };
}

export interface NormalizedCostFinding {
  readonly source: 'valuation' | 'cogs-margin' | 'returns-damage';
  readonly code: string;
  readonly severity: 'critical' | 'error' | 'warning' | 'info' | string;
  readonly field: string | null;
  readonly recordId: string | null;
  readonly explanation: string;
}

export function extractCostFindings(
  source: 'valuation' | 'cogs-margin' | 'returns-damage',
  envelope: CostEvaluationEnvelope | null | undefined,
): readonly NormalizedCostFinding[] {
  const root = asRecord(envelope);
  if (!root || !Array.isArray(root.findings)) return [];
  return root.findings
    .map((item) => asRecord(item))
    .filter((rec): rec is Record<string, unknown> => rec !== null)
    .map((rec) => ({
      source,
      code: asNonEmptyString(rec.code) ?? 'FINDING',
      severity: asNonEmptyString(rec.severity) ?? 'info',
      field: asNonEmptyString(rec.field),
      recordId: asNonEmptyString(rec.recordId),
      explanation: asNonEmptyString(rec.explanation) ?? 'No explanation provided.',
    }));
}

export function extractTruncatedFindingCount(
  envelope: CostEvaluationEnvelope | null | undefined,
): number {
  const root = asRecord(envelope);
  const raw = root?.truncatedFindingCount;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
}

export interface CostReportFilters {
  readonly search: string;
  readonly productId: string;
  readonly warehouseId: string;
  readonly batchId: string;
  readonly status: string;
}

export const EMPTY_COST_FILTERS: CostReportFilters = Object.freeze({
  search: '',
  productId: '',
  warehouseId: '',
  batchId: '',
  status: '',
});

/**
 * Display-only row matcher over already-returned server-authorized rows.
 * Never alters totals, never grants access, never mutates rows.
 */
export function matchesCostRowFilters(
  row: Record<string, unknown>,
  filters: CostReportFilters,
): boolean {
  const productFilter = filters.productId.trim().toLowerCase();
  if (productFilter.length > 0) {
    const productVal = String(row.productId ?? row.label ?? row.key ?? '').toLowerCase();
    if (!productVal.includes(productFilter)) return false;
  }

  const whFilter = filters.warehouseId.trim().toLowerCase();
  if (whFilter.length > 0) {
    const whVal = String(row.warehouseId ?? row.attributionLabel ?? row.label ?? row.key ?? '').toLowerCase();
    if (!whVal.includes(whFilter)) return false;
  }

  const batchFilter = filters.batchId.trim().toLowerCase();
  if (batchFilter.length > 0) {
    const batchVal = String(row.batchId ?? row.batchLabel ?? row.label ?? row.key ?? '').toLowerCase();
    if (!batchVal.includes(batchFilter)) return false;
  }

  const statusFilter = filters.status.trim().toUpperCase();
  if (statusFilter.length > 0) {
    const statuses = [
      row.status,
      row.marginStatus,
      row.cogsStatus,
      row.revenueStatus,
      row.severity,
    ]
      .filter((v): v is string => typeof v === 'string')
      .map((s) => s.toUpperCase());
    if (!statuses.includes(statusFilter)) return false;
  }

  const search = filters.search.trim().toLowerCase();
  if (search.length > 0) {
    const haystack = [
      row.productId,
      row.warehouseId,
      row.attributionLabel,
      row.batchId,
      row.batchLabel,
      row.poolKey,
      row.recordId,
      row.invoiceLineId,
      row.invoiceId,
      row.label,
      row.key,
      row.code,
      row.explanation,
      row.field,
    ]
      .filter((v): v is string => typeof v === 'string')
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(search)) return false;
  }

  return true;
}

export function extractArrayRecords(
  obj: Record<string, unknown> | null,
  key: string,
): readonly Record<string, unknown>[] {
  if (!obj) return [];
  const raw = obj[key];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => asRecord(item))
    .filter((rec): rec is Record<string, unknown> => rec !== null);
}

export function extractStringArray(
  obj: Record<string, unknown> | null,
  key: string,
): readonly string[] {
  if (!obj) return [];
  const raw = obj[key];
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

export interface NormalizedOwnerDecision {
  readonly id: string;
  readonly topic: string | null;
  readonly status: string | null;
  readonly optionsSummary: string | null;
}

/**
 * Extracts canonical P3.9.4/P3.9.8 `UnresolvedOwnerDecision` objects
 * (`{ id, topic, status, optionsSummary }`) without silently dropping them.
 * Also preserves plain string entries if a caller passes IDs directly.
 */
export function extractUnresolvedOwnerDecisions(
  obj: Record<string, unknown> | null,
  key = 'unresolvedOwnerDecisions',
): readonly NormalizedOwnerDecision[] {
  if (!obj) return [];
  const raw = obj[key];
  if (!Array.isArray(raw)) return [];
  const out: NormalizedOwnerDecision[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push({ id: item.trim(), topic: null, status: null, optionsSummary: null });
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asNonEmptyString(rec.id);
    if (!id) continue;
    out.push({
      id,
      topic: asNonEmptyString(rec.topic),
      status: asNonEmptyString(rec.status),
      optionsSummary: asNonEmptyString(rec.optionsSummary),
    });
  }
  return out;
}

export function parseCallerJsonEnvelope(
  rawText: string,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: 'Paste a JSON request envelope ({ request, referenceTime, maxAgeMs }) before evaluating.',
    };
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
