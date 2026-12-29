/**
 * P9.18 — Pure, Fail-Closed Van Sales BI, Performance & Intelligence Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators and exact
 * integer (`BigInt`) helpers over `src/shared/vanSalesIntelligenceContracts.ts`:
 * - Exact integer-paisa (`PKR`) and scaled-quantity (`QUANTITY_SCALE = 1000`)
 *   and basis-point (`0..10000n`) helpers — zero floating point.
 * - Never coerces `null` (missing/unavailable) to `0`.
 * - Enforces evidence-level integrity (`VERIFIED`, `DECLARED`, `ESTIMATED`,
 *   `INCOMPLETE`, `UNAVAILABLE`), explicit aggregation policies, freshness &
 *   staleness checks, and target-vs-actual approved-target gating.
 * - Rejects incompatible population/window/unit comparisons and blocks employee
 *   rankings based on declared, estimated, incomplete, stale, or unavailable data.
 * - Enforces evidence-backed advisory insights with `isAuthorizedAction: false`,
 *   `requiresHumanReview: true`, and `AiAuthorityLevel.AdvisoryOnly`.
 * - Hostile-input scanner blocking prototype pollution, getter traps, symbols,
 *   circular refs, and autonomous-action/posting bypass keys.
 * - Zero `Date.now`, `new Date`, `Math.random`, DOM, or Node I/O.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { UnitDimension } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { asPaisa, type PaisaAmount } from './money.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  MAX_BI_COMPARISON_ENTRIES,
  MAX_BI_CONFIDENCE_BPS,
  MAX_BI_EVIDENCE_PER_INSIGHT,
  MAX_BI_PAISA,
  MAX_BI_SCALED_QUANTITY,
  MAX_BI_SOURCES_PER_METRIC,
  MAX_BI_TEXT_LENGTH,
  VAN_BI_COMPARISON_KINDS,
  VAN_BI_COMPLETENESS_STATUSES,
  VAN_BI_DOMAINS,
  VAN_BI_EVIDENCE_LEVELS,
  VAN_BI_INSIGHT_CATEGORIES,
  VAN_BI_WINDOW_GRANULARITIES,
  VAN_SALES_BI_CONTRACT_VERSION,
  VAN_SALES_BI_CURRENCY,
  VAN_SALES_BI_NON_CLAIMS,
  VERIFIED_ONLY_METRIC_KEYS,
  VanSalesBiErrorCode,
  type VanBiAdvisoryInsight,
  type VanBiAuthorityAvailability,
  type VanBiComparisonRecord,
  type VanBiEvidenceLevel,
  type VanBiMetricRecord,
  type VanBiMetricValue,
  type VanBiSourceRef,
} from './vanSalesIntelligenceContracts.ts';

// ---------------------------------------------------------------------------
// Public Result & Context Types
// ---------------------------------------------------------------------------

export interface VanBiFinding {
  readonly code: VanSalesBiErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanBiResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanBiFinding[] };

export interface VanBiValidationContext {
  readonly expectedTenantId: string;
  readonly currentAsOfUtc: string;
  readonly rejectStaleData?: boolean;
}

// ---------------------------------------------------------------------------
// Internal Constants & Pure Helpers
// ---------------------------------------------------------------------------

const SAFE_ID_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const VALID_DIMENSIONS = new Set<string>(Object.values(UnitDimension));
const VALID_FRESHNESS = new Set<string>(['fresh', 'stale', 'partial', 'conflicting', 'unavailable']);
const VALID_SEVERITIES = new Set<string>(['info', 'warning', 'high']);
const VALID_QUALITIES = new Set<string>(['strong', 'moderate', 'weak', 'insufficient']);

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 3_000;

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'poststock',
  'createsalesorder',
  'issuereceipt',
  'approvecredit',
  'approvediscount',
  'approveexpense',
  'settlecash',
  'modifycustomerbalance',
  'changepermissions',
  'autopunishemployee',
  'executeaction',
  'autoexecute',
  'authorizedaction',
  'enablewarehouseposting',
  'markverified',
  'treatnullaszero',
]);

const REQUIRED_NON_CLAIM_FALSE_KEYS: readonly (keyof typeof VAN_SALES_BI_NON_CLAIMS)[] = [
  'canPostStock',
  'canCreateSalesOrders',
  'canIssueReceipts',
  'canApproveCreditOrDiscounts',
  'canApproveExpenses',
  'canSettleCash',
  'canModifyCustomerBalances',
  'canChangeIdentityOrPermissions',
  'canAutoPunishOrRankEmployees',
  'canExecuteAutonomousBusinessActions',
  'treatsNullAsZero',
  'isLiveBiData',
  'isPersisted',
  'enablesWarehousePosting',
];

function addFinding(
  findings: VanBiFinding[],
  code: VanSalesBiErrorCode,
  path: string,
  message: string,
  severity: 'blocking' | 'warning' = 'blocking',
): void {
  findings.push({ code, severity, path, message });
}

function finalize<T>(value: T, findings: VanBiFinding[]): VanBiResult<T> {
  if (findings.some((f) => f.severity === 'blocking')) {
    return Object.freeze({ ok: false as const, findings: Object.freeze([...findings]) });
  }
  const emptyFindings: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, findings: emptyFindings });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeIdentifier(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_REGEX.test(value);
}

function isNonEmptySafeString(value: unknown, maxLen: number = MAX_BI_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_REGEX.test(value);
}

function parseIsoUtcEpochMs(iso: string): number | null {
  if (!isValidIsoUtcTimestamp(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = Number((match[7] ?? '0').padEnd(3, '0'));

  const yAdj = month <= 2 ? year - 1 : year;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const mAdj = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mAdj + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const daysSinceEpoch = era * 146097 + doe - 719468;

  return (daysSinceEpoch * 86_400 + hour * 3_600 + minute * 60 + second) * 1_000 + ms;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VanBiFinding[],
): boolean {
  let nodeCount = 0;
  const seen = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanSalesBiErrorCode.HostileInput, path, `Max depth (${MAX_SCAN_DEPTH}) exceeded.`);
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      addFinding(findings, VanSalesBiErrorCode.HostileInput, path, `Forbidden type '${typeof node}'.`);
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (seen.has(node)) {
      addFinding(findings, VanSalesBiErrorCode.HostileInput, path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      addFinding(findings, VanSalesBiErrorCode.HostileInput, path, `Max nodes (${MAX_SCAN_NODES}) exceeded.`);
      ok = false;
      return;
    }
    seen.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      addFinding(findings, VanSalesBiErrorCode.HostileInput, path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanSalesBiErrorCode.HostileInput, `${path}.${key}`, `Forbidden prototype key '${key}'.`);
        ok = false;
        return;
      }
      const normKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (CLIENT_BYPASS_KEYS.has(normKey)) {
        addFinding(
          findings,
          VanSalesBiErrorCode.ExecutionBypassForbidden,
          `${path}.${key}`,
          `Forbidden execution/authority bypass key '${key}'.`,
        );
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        addFinding(findings, VanSalesBiErrorCode.HostileInput, `${path}.${key}`, `Accessor property '${key}' is forbidden.`);
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
    seen.delete(node);
  }

  visit(root, rootPath, 0);
  return ok;
}

function validateNonClaims(
  nonClaims: unknown,
  path: string,
  findings: VanBiFinding[],
): void {
  if (!isRecord(nonClaims)) {
    addFinding(findings, VanSalesBiErrorCode.NonClaimBoundaryBreach, path, 'authorityNonClaims is required.');
    return;
  }
  for (const key of REQUIRED_NON_CLAIM_FALSE_KEYS) {
    if (nonClaims[key] !== false) {
      addFinding(
        findings,
        VanSalesBiErrorCode.NonClaimBoundaryBreach,
        `${path}.${key}`,
        `Non-claim invariant '${key}' must strictly be false.`,
      );
    }
  }
  if (nonClaims.aiAuthorityLevel !== AiAuthorityLevel.AdvisoryOnly) {
    addFinding(
      findings,
      VanSalesBiErrorCode.NonClaimBoundaryBreach,
      `${path}.aiAuthorityLevel`,
      'aiAuthorityLevel must remain AiAuthorityLevel.AdvisoryOnly.',
    );
  }
  if (nonClaims.warehousePostingFlag !== 'WAREHOUSE_POSTING_DISABLED') {
    addFinding(
      findings,
      VanSalesBiErrorCode.NonClaimBoundaryBreach,
      `${path}.warehousePostingFlag`,
      "warehousePostingFlag must remain 'WAREHOUSE_POSTING_DISABLED'.",
    );
  }
}

function validateSourceRef(
  ref: VanBiSourceRef,
  expectedTenantId: string,
  path: string,
  findings: VanBiFinding[],
): void {
  if (!isRecord(ref)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, path, 'Source ref must be an object.');
    return;
  }
  if (!isSafeIdentifier(ref.sourceRefId) || !isSafeIdentifier(ref.referenceId)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, path, 'Invalid sourceRefId or referenceId.');
  }
  if (ref.tenantId !== expectedTenantId) {
    addFinding(
      findings,
      VanSalesBiErrorCode.TenantMismatch,
      `${path}.tenantId`,
      `Source tenantId '${String(ref.tenantId)}' mismatches expected '${expectedTenantId}'.`,
    );
  }
  if (!(VAN_BI_EVIDENCE_LEVELS as readonly string[]).includes(ref.evidenceLevel)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${path}.evidenceLevel`, 'Invalid evidenceLevel.');
  }
  if (!isSha256Hex(ref.digestSha256)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${path}.digestSha256`, 'Invalid SHA-256 hex digest.');
  }
  if (!isValidIsoUtcTimestamp(ref.capturedAtUtc)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${path}.capturedAtUtc`, 'Invalid capturedAtUtc.');
  }
}

// ---------------------------------------------------------------------------
// Exact BigInt Analytical Helpers (Zero Float, Never Coerces null -> 0)
// ---------------------------------------------------------------------------

/** Exact integer basis points (`numerator * 10000n / denominator`), or `null` if incomplete/zero denominator. */
export function computeExactRatioBps(
  numerator: bigint | null,
  denominator: bigint | null,
): bigint | null {
  if (numerator === null || denominator === null || denominator <= 0n) {
    return null;
  }
  return (numerator * 10_000n) / denominator;
}

/** Exact integer-paisa sum that returns `null` if ANY input is `null` (never treats null as zero). */
export function sumNullablePaisaStrict(values: readonly (PaisaAmount | null)[]): PaisaAmount | null {
  if (values.length === 0) return null;
  let total = 0n;
  for (const v of values) {
    if (v === null) return null;
    total += v;
  }
  return asPaisa(total);
}

// ---------------------------------------------------------------------------
// 1. Authority Availability Gate (Fail-Closed)
// ---------------------------------------------------------------------------

export function assertVanBiAuthorityAvailable(
  availability: unknown,
): VanBiResult<VanBiAuthorityAvailability> {
  const findings: VanBiFinding[] = [];
  if (!scanHostileInput(availability, 'availability', findings)) {
    return finalize(null as unknown as VanBiAuthorityAvailability, findings);
  }
  if (!isRecord(availability)) {
    addFinding(findings, VanSalesBiErrorCode.AuthorityUnavailable, 'availability', 'Descriptor must be an object.');
    return finalize(null as unknown as VanBiAuthorityAvailability, findings);
  }
  const keys = [
    'p6SalesAdapter',
    'p6ReceiptAdapter',
    'p3StockLedgerAdapter',
    'p8DeliveryAdapter',
    'p9ReconciliationAdapter',
    'telemetryAdapter',
    'targetRegistryAdapter',
  ] as const;
  for (const k of keys) {
    if (availability[k] !== 'available') {
      addFinding(
        findings,
        VanSalesBiErrorCode.AuthorityUnavailable,
        `availability.${k}`,
        `Required BI source adapter '${k}' is '${String(availability[k])}'.`,
      );
    }
  }
  if (availability.isLiveBiReady !== false) {
    addFinding(
      findings,
      VanSalesBiErrorCode.NonClaimBoundaryBreach,
      'availability.isLiveBiReady',
      'Pure P9.18 layer must never claim live BI availability.',
    );
  }
  return finalize(availability as unknown as VanBiAuthorityAvailability, findings);
}

// ---------------------------------------------------------------------------
// 2. Metric Validator
// ---------------------------------------------------------------------------

function validateMetricValue(
  value: VanBiMetricValue,
  path: string,
  findings: VanBiFinding[],
): void {
  if (!isRecord(value)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, path, 'Metric value must be an object.');
    return;
  }
  switch (value.kind) {
    case 'paisa':
      if (value.currency !== VAN_SALES_BI_CURRENCY) {
        addFinding(
          findings,
          VanSalesBiErrorCode.InvalidCurrency,
          `${path}.currency`,
          `Unsupported currency '${String(value.currency)}'; expected '${VAN_SALES_BI_CURRENCY}'.`,
        );
      }
      if (value.valuePaisa !== null) {
        if (typeof value.valuePaisa !== 'bigint') {
          addFinding(
            findings,
            VanSalesBiErrorCode.InvalidNumericType,
            `${path}.valuePaisa`,
            'valuePaisa must be an exact BigInt PaisaAmount or null.',
          );
        } else if (value.valuePaisa > MAX_BI_PAISA || value.valuePaisa < -MAX_BI_PAISA) {
          addFinding(findings, VanSalesBiErrorCode.NumericOverflow, `${path}.valuePaisa`, 'valuePaisa overflow.');
        }
      }
      break;

    case 'quantity':
      if (!isSafeIdentifier(value.unitId) || !VALID_DIMENSIONS.has(value.unitDimension)) {
        addFinding(
          findings,
          VanSalesBiErrorCode.InvalidUnitDimension,
          path,
          'Quantity metric requires valid unitId and unitDimension.',
        );
      }
      if (value.valueScaled !== null) {
        if (typeof value.valueScaled !== 'bigint') {
          addFinding(
            findings,
            VanSalesBiErrorCode.InvalidNumericType,
            `${path}.valueScaled`,
            'valueScaled must be an exact BigInt ScaledQuantity or null.',
          );
        } else if (value.valueScaled > MAX_BI_SCALED_QUANTITY || value.valueScaled < -MAX_BI_SCALED_QUANTITY) {
          addFinding(findings, VanSalesBiErrorCode.NumericOverflow, `${path}.valueScaled`, 'valueScaled overflow.');
        }
      }
      break;

    case 'count':
      if (value.valueInt !== null && typeof value.valueInt !== 'bigint') {
        addFinding(findings, VanSalesBiErrorCode.InvalidNumericType, `${path}.valueInt`, 'valueInt must be BigInt or null.');
      }
      break;

    case 'ratio_bps':
      if (value.numerator !== null && typeof value.numerator !== 'bigint') {
        addFinding(findings, VanSalesBiErrorCode.InvalidNumericType, `${path}.numerator`, 'numerator must be BigInt or null.');
      }
      if (value.denominator !== null && typeof value.denominator !== 'bigint') {
        addFinding(findings, VanSalesBiErrorCode.InvalidNumericType, `${path}.denominator`, 'denominator must be BigInt or null.');
      }
      if (value.valueBps !== null && typeof value.valueBps !== 'bigint') {
        addFinding(findings, VanSalesBiErrorCode.InvalidNumericType, `${path}.valueBps`, 'valueBps must be BigInt or null.');
      }
      if (value.denominator === 0n && value.valueBps !== null) {
        addFinding(
          findings,
          VanSalesBiErrorCode.NullCoercedToZeroForbidden,
          `${path}.valueBps`,
          'Ratio with zero denominator must have valueBps === null.',
        );
      }
      break;

    case 'duration_seconds':
      if (value.valueSeconds !== null && typeof value.valueSeconds !== 'bigint') {
        addFinding(findings, VanSalesBiErrorCode.InvalidNumericType, `${path}.valueSeconds`, 'valueSeconds must be BigInt or null.');
      } else if (value.valueSeconds !== null && value.valueSeconds < 0n) {
        addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${path}.valueSeconds`, 'Duration cannot be negative.');
      }
      break;

    default:
      addFinding(findings, VanSalesBiErrorCode.MalformedInput, path, `Invalid metric value kind.`);
  }
}

export function validateVanBiMetric(
  metric: unknown,
  context: VanBiValidationContext,
  metricPath: string = 'metric',
): VanBiResult<VanBiMetricRecord> {
  const findings: VanBiFinding[] = [];
  if (!scanHostileInput(metric, metricPath, findings)) {
    return finalize(null as unknown as VanBiMetricRecord, findings);
  }
  if (!isRecord(metric)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, metricPath, 'Metric must be an object.');
    return finalize(null as unknown as VanBiMetricRecord, findings);
  }

  const m = metric as unknown as VanBiMetricRecord;

  if (m.contractVersion !== VAN_SALES_BI_CONTRACT_VERSION) {
    addFinding(
      findings,
      VanSalesBiErrorCode.MalformedInput,
      `${metricPath}.contractVersion`,
      `contractVersion must equal '${VAN_SALES_BI_CONTRACT_VERSION}'.`,
    );
  }
  if (!isSafeIdentifier(m.metricId) || !isSafeIdentifier(m.metricKey)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${metricPath}.metricId`, 'Invalid metricId or metricKey.');
  }
  if (!(VAN_BI_DOMAINS as readonly string[]).includes(m.domain)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${metricPath}.domain`, `Invalid domain '${String(m.domain)}'.`);
  }
  if (m.tenantId !== context.expectedTenantId) {
    addFinding(
      findings,
      VanSalesBiErrorCode.TenantMismatch,
      `${metricPath}.tenantId`,
      `Metric tenantId '${String(m.tenantId)}' mismatches expected '${context.expectedTenantId}'.`,
    );
  }
  if (!isNonEmptySafeString(m.name, 128) || !isNonEmptySafeString(m.description) || !isNonEmptySafeString(m.calculationMethod)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, metricPath, 'Metric requires name, description, and calculationMethod.');
  }
  if (!(VAN_BI_EVIDENCE_LEVELS as readonly string[]).includes(m.evidenceLevel)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${metricPath}.evidenceLevel`, 'Invalid evidenceLevel.');
  }
  if (!(VAN_BI_COMPLETENESS_STATUSES as readonly string[]).includes(m.completeness)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${metricPath}.completeness`, 'Invalid completeness status.');
  }

  // Freshness & staleness metadata
  if (!VALID_FRESHNESS.has(m.freshness) || typeof m.maxStalenessMinutes !== 'number' || !Number.isSafeInteger(m.maxStalenessMinutes) || m.maxStalenessMinutes < 0) {
    addFinding(findings, VanSalesBiErrorCode.MissingFreshnessMetadata, `${metricPath}.freshness`, 'Valid freshness and maxStalenessMinutes required.');
  }

  // Time window validation
  if (!isRecord(m.timeWindow) || !(VAN_BI_WINDOW_GRANULARITIES as readonly string[]).includes(m.timeWindow.granularity)) {
    addFinding(findings, VanSalesBiErrorCode.InvalidTimeWindow, `${metricPath}.timeWindow`, 'Invalid timeWindow granularity.');
  } else {
    const startMs = parseIsoUtcEpochMs(m.timeWindow.startUtc);
    const endMs = parseIsoUtcEpochMs(m.timeWindow.endUtc);
    const asOfMs = parseIsoUtcEpochMs(m.timeWindow.asOfUtc);
    const ctxMs = parseIsoUtcEpochMs(context.currentAsOfUtc);
    if (startMs === null || endMs === null || asOfMs === null || ctxMs === null || endMs <= startMs) {
      addFinding(findings, VanSalesBiErrorCode.InvalidTimeWindow, `${metricPath}.timeWindow`, 'Invalid timeWindow UTC bounds.');
    } else if (m.maxStalenessMinutes >= 0 && Number.isSafeInteger(m.maxStalenessMinutes)) {
      const ageMinutes = (ctxMs - asOfMs) / 60_000;
      const computedStale = ageMinutes > m.maxStalenessMinutes || m.freshness === 'stale';
      if (context.rejectStaleData === true && computedStale) {
        addFinding(
          findings,
          VanSalesBiErrorCode.StaleDataDetected,
          `${metricPath}.freshness`,
          `Metric data is stale (age ${Math.floor(ageMinutes)}m > max ${m.maxStalenessMinutes}m).`,
        );
      }
    }
  }

  // Value validation
  validateMetricValue(m.value, `${metricPath}.value`, findings);

  // Source references & evidence-level consistency
  if (!Array.isArray(m.sourceRefs)) {
    addFinding(findings, VanSalesBiErrorCode.MissingSourceReferences, `${metricPath}.sourceRefs`, 'sourceRefs must be an array.');
  } else {
    if (m.sourceRefs.length > MAX_BI_SOURCES_PER_METRIC) {
      addFinding(findings, VanSalesBiErrorCode.MalformedInput, `${metricPath}.sourceRefs`, `sourceRefs exceeds max (${MAX_BI_SOURCES_PER_METRIC}).`);
    }
    if (m.evidenceLevel !== 'UNAVAILABLE' && m.sourceRefs.length === 0) {
      addFinding(
        findings,
        VanSalesBiErrorCode.MissingSourceReferences,
        `${metricPath}.sourceRefs`,
        `Metric with evidenceLevel '${m.evidenceLevel}' requires supporting sourceRefs.`,
      );
    }

    const levelSet = new Set<VanBiEvidenceLevel>();
    for (let i = 0; i < m.sourceRefs.length; i += 1) {
      const ref = m.sourceRefs[i];
      validateSourceRef(ref, context.expectedTenantId, `${metricPath}.sourceRefs[${i}]`, findings);
      levelSet.add(ref.evidenceLevel);

      if (m.evidenceLevel === 'VERIFIED' && ref.evidenceLevel === 'DECLARED') {
        addFinding(
          findings,
          VanSalesBiErrorCode.DeclaredAsVerified,
          `${metricPath}.sourceRefs[${i}].evidenceLevel`,
          'Declared source reference cannot support a VERIFIED metric.',
        );
      } else if (m.evidenceLevel === 'VERIFIED' && ref.evidenceLevel !== 'VERIFIED' && m.aggregationPolicy === 'strict_single_level') {
        addFinding(
          findings,
          VanSalesBiErrorCode.ContradictoryEvidenceLevel,
          `${metricPath}.sourceRefs[${i}].evidenceLevel`,
          `Strict VERIFIED metric cannot include '${ref.evidenceLevel}' source.`,
        );
      }

      if (
        m.metricKey === 'collections.verified_receipts_paisa' &&
        ref.isAuthoritativeReceiptRef !== true
      ) {
        addFinding(
          findings,
          VanSalesBiErrorCode.UnverifiedReceiptInVerifiedMetric,
          `${metricPath}.sourceRefs[${i}].isAuthoritativeReceiptRef`,
          'Verified collections metric requires authoritative P6 receipt references.',
        );
      }
    }

    if (m.aggregationPolicy === 'strict_single_level' && levelSet.size > 1) {
      addFinding(
        findings,
        VanSalesBiErrorCode.IncompatibleEvidenceMix,
        `${metricPath}.aggregationPolicy`,
        'Cannot mix multiple evidence levels under strict_single_level policy.',
      );
    }
    if (VERIFIED_ONLY_METRIC_KEYS.has(m.metricKey) && m.evidenceLevel !== 'VERIFIED' && m.evidenceLevel !== 'UNAVAILABLE') {
      addFinding(
        findings,
        VanSalesBiErrorCode.DeclaredAsVerified,
        `${metricPath}.evidenceLevel`,
        `Verified-only metric key '${m.metricKey}' must have evidenceLevel 'VERIFIED' or 'UNAVAILABLE'.`,
      );
    }
  }

  // Approved target validation
  if (m.isTargetComparison) {
    const t = m.approvedTargetRef;
    if (!isRecord(t) || t.isApprovedTarget !== true) {
      addFinding(
        findings,
        VanSalesBiErrorCode.MissingApprovedTarget,
        `${metricPath}.approvedTargetRef`,
        'Target comparison requires an explicit approvedTargetRef (isApprovedTarget: true).',
      );
    } else {
      if (t.tenantId !== m.tenantId) {
        addFinding(findings, VanSalesBiErrorCode.TenantMismatch, `${metricPath}.approvedTargetRef.tenantId`, 'Target tenantId mismatch.');
      }
      if (t.metricKey !== m.metricKey) {
        addFinding(findings, VanSalesBiErrorCode.TargetMismatch, `${metricPath}.approvedTargetRef.metricKey`, 'Target metricKey mismatch.');
      }
      if (
        isRecord(m.timeWindow) &&
        (t.windowStartUtc !== m.timeWindow.startUtc || t.windowEndUtc !== m.timeWindow.endUtc)
      ) {
        addFinding(findings, VanSalesBiErrorCode.TargetMismatch, `${metricPath}.approvedTargetRef.window`, 'Target time window does not match metric window.');
      }
    }
  }

  validateNonClaims(m.authorityNonClaims, `${metricPath}.authorityNonClaims`, findings);

  return finalize(m, findings);
}

// ---------------------------------------------------------------------------
// 3. Comparison & Ranking Governance Validator
// ---------------------------------------------------------------------------

export function validateVanBiComparison(
  comparison: unknown,
  context: VanBiValidationContext,
): VanBiResult<VanBiComparisonRecord> {
  const findings: VanBiFinding[] = [];
  if (!scanHostileInput(comparison, 'comparison', findings)) {
    return finalize(null as unknown as VanBiComparisonRecord, findings);
  }
  if (!isRecord(comparison)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'comparison', 'Comparison must be an object.');
    return finalize(null as unknown as VanBiComparisonRecord, findings);
  }

  const c = comparison as unknown as VanBiComparisonRecord;

  if (c.contractVersion !== VAN_SALES_BI_CONTRACT_VERSION) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'comparison.contractVersion', 'Invalid contractVersion.');
  }
  if (!isSafeIdentifier(c.comparisonId) || !isNonEmptySafeString(c.populationKey, 128)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'comparison.comparisonId', 'Invalid comparisonId or populationKey.');
  }
  if (!(VAN_BI_COMPARISON_KINDS as readonly string[]).includes(c.comparisonKind)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'comparison.comparisonKind', 'Invalid comparisonKind.');
  }
  if (c.tenantId !== context.expectedTenantId) {
    addFinding(findings, VanSalesBiErrorCode.TenantMismatch, 'comparison.tenantId', 'Comparison tenantId mismatch.');
  }
  if (!Array.isArray(c.entries) || c.entries.length === 0) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'comparison.entries', 'Comparison requires non-empty entries.');
    return finalize(null as unknown as VanBiComparisonRecord, findings);
  }
  if (c.entries.length > MAX_BI_COMPARISON_ENTRIES) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'comparison.entries', 'Comparison entries exceed cap.');
    return finalize(null as unknown as VanBiComparisonRecord, findings);
  }

  let baseKind: VanBiMetricValue['kind'] | null = null;
  let baseUnitKey: string | null = null;

  for (let i = 0; i < c.entries.length; i += 1) {
    const entry = c.entries[i];
    const er = validateVanBiMetric(entry, context, `comparison.entries[${i}]`);
    if (!er.ok) {
      for (const f of er.findings) findings.push(f);
      continue;
    }
    if (entry.dimensions.populationKey !== c.populationKey) {
      addFinding(
        findings,
        VanSalesBiErrorCode.IncompatiblePopulation,
        `comparison.entries[${i}].dimensions.populationKey`,
        `Incompatible population '${entry.dimensions.populationKey}' vs expected '${c.populationKey}'.`,
      );
    }
    if (
      entry.timeWindow.startUtc !== c.timeWindow.startUtc ||
      entry.timeWindow.endUtc !== c.timeWindow.endUtc
    ) {
      addFinding(
        findings,
        VanSalesBiErrorCode.InvalidTimeWindow,
        `comparison.entries[${i}].timeWindow`,
        'Comparison entry time window does not match comparison time window.',
      );
    }

    const unitKey =
      entry.value.kind === 'quantity'
        ? `${entry.value.unitId}:${entry.value.unitDimension}`
        : entry.value.kind === 'paisa'
          ? entry.value.currency
          : entry.value.kind;

    if (baseKind === null) {
      baseKind = entry.value.kind;
      baseUnitKey = unitKey;
    } else if (entry.value.kind !== baseKind || unitKey !== baseUnitKey) {
      addFinding(
        findings,
        VanSalesBiErrorCode.IncompatibleComparisonUnits,
        `comparison.entries[${i}].value`,
        `Incompatible comparison value/unit (${unitKey} vs ${baseUnitKey}).`,
      );
    }

    // Strictly block employee/workforce ranking on unverified, incomplete, or stale data
    if (c.rankingRequested && c.comparisonKind === 'workforce') {
      if (
        entry.evidenceLevel !== 'VERIFIED' ||
        entry.completeness !== 'complete' ||
        entry.isStale ||
        entry.freshness !== 'fresh'
      ) {
        addFinding(
          findings,
          VanSalesBiErrorCode.UnsupportedEmployeeRanking,
          `comparison.entries[${i}]`,
          'Workforce ranking requires VERIFIED, complete, fresh evidence on every entry.',
        );
      }
    }
  }

  validateNonClaims(c.authorityNonClaims, 'comparison.authorityNonClaims', findings);

  return finalize(c, findings);
}

// ---------------------------------------------------------------------------
// 4. Advisory Intelligence Insight Validator
// ---------------------------------------------------------------------------

export function validateVanBiInsight(
  insight: unknown,
  context: VanBiValidationContext,
): VanBiResult<VanBiAdvisoryInsight> {
  const findings: VanBiFinding[] = [];
  if (!scanHostileInput(insight, 'insight', findings)) {
    return finalize(null as unknown as VanBiAdvisoryInsight, findings);
  }
  if (!isRecord(insight)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'insight', 'Insight must be an object.');
    return finalize(null as unknown as VanBiAdvisoryInsight, findings);
  }

  const ins = insight as unknown as VanBiAdvisoryInsight;

  if (ins.contractVersion !== VAN_SALES_BI_CONTRACT_VERSION) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'insight.contractVersion', 'Invalid contractVersion.');
  }
  if (!isSafeIdentifier(ins.insightId)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'insight.insightId', 'Invalid insightId.');
  }
  if (ins.tenantId !== context.expectedTenantId) {
    addFinding(findings, VanSalesBiErrorCode.TenantMismatch, 'insight.tenantId', 'Insight tenantId mismatch.');
  }
  if (!(VAN_BI_INSIGHT_CATEGORIES as readonly string[]).includes(ins.category)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'insight.category', 'Invalid insight category.');
  }
  if (!VALID_SEVERITIES.has(ins.severity) || !VALID_QUALITIES.has(ins.evidenceQuality) || !VALID_FRESHNESS.has(ins.freshness)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'insight.metadata', 'Invalid severity, evidenceQuality, or freshness.');
  }
  if (
    !isNonEmptySafeString(ins.title, 160) ||
    !isNonEmptySafeString(ins.explanation) ||
    !isNonEmptySafeString(ins.limitations) ||
    !isNonEmptySafeString(ins.recommendedHumanReview)
  ) {
    addFinding(
      findings,
      VanSalesBiErrorCode.MalformedInput,
      'insight.text',
      'Insight requires title, explanation, limitations, and recommendedHumanReview.',
    );
  }
  if (!isValidIsoUtcTimestamp(ins.detectedAtUtc)) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'insight.detectedAtUtc', 'Invalid detectedAtUtc.');
  }
  if (
    typeof ins.confidenceBps !== 'bigint' ||
    ins.confidenceBps < 0n ||
    ins.confidenceBps > MAX_BI_CONFIDENCE_BPS
  ) {
    addFinding(
      findings,
      VanSalesBiErrorCode.InvalidConfidenceValue,
      'insight.confidenceBps',
      'confidenceBps must be an exact BigInt in [0n, 10000n].',
    );
  }
  if (!Array.isArray(ins.evidenceRefs) || ins.evidenceRefs.length === 0) {
    addFinding(
      findings,
      VanSalesBiErrorCode.InsightWithoutEvidence,
      'insight.evidenceRefs',
      'Advisory insight requires at least one supporting evidence reference.',
    );
  } else if (ins.evidenceRefs.length > MAX_BI_EVIDENCE_PER_INSIGHT) {
    addFinding(findings, VanSalesBiErrorCode.MalformedInput, 'insight.evidenceRefs', 'evidenceRefs exceeds cap.');
  } else {
    for (let i = 0; i < ins.evidenceRefs.length; i += 1) {
      validateSourceRef(ins.evidenceRefs[i], context.expectedTenantId, `insight.evidenceRefs[${i}]`, findings);
    }
  }
  if (ins.isAuthorizedAction !== false) {
    addFinding(
      findings,
      VanSalesBiErrorCode.RecommendationAsAuthorizedAction,
      'insight.isAuthorizedAction',
      'Advisory insight must never claim to be an authorized business action.',
    );
  }
  if (ins.requiresHumanReview !== true) {
    addFinding(
      findings,
      VanSalesBiErrorCode.RecommendationAsAuthorizedAction,
      'insight.requiresHumanReview',
      'Advisory insight must strictly require human review.',
    );
  }
  if (ins.aiAuthorityLevel !== AiAuthorityLevel.AdvisoryOnly) {
    addFinding(
      findings,
      VanSalesBiErrorCode.ExecutionBypassForbidden,
      'insight.aiAuthorityLevel',
      'aiAuthorityLevel must remain AiAuthorityLevel.AdvisoryOnly.',
    );
  }

  validateNonClaims(ins.authorityNonClaims, 'insight.authorityNonClaims', findings);

  return finalize(ins, findings);
}
