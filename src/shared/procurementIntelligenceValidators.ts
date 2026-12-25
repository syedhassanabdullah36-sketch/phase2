/**
 * DISTROVA — P4.13: Pure, Deterministic, Read-Only Procurement Management
 * Intelligence & Reporting Validators.
 *
 * Schema Version: `p4.13.v1`
 *
 * - Pure TypeScript, deterministic, read-only, DB-agnostic, zero-float BigInt arithmetic.
 * - ZERO `Date.now()`, zero `new Date()`, zero `Math.random()`, zero `.localeCompare()`,
 *   zero `process.env`, zero mutation of caller inputs.
 * - Reuses canonical `evaluateGovernanceGuard`, `PROCUREMENT_PERMISSIONS`,
 *   `MAX_COST_PAISA`, `SUPPORTED_COST_CURRENCY`, `MAX_INVENTORY_SCALED_QUANTITY`,
 *   `FORBIDDEN_PROTOTYPE_KEYS`, `parseStrictIsoTimestamp`,
 *   `DISALLOWED_SUPPLIER_PII_FIELDS`, and `VISIBILITY_LOCALE_DIRECTION`.
 */

import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  serializeCostEvidenceForJson,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import { PROCUREMENT_PERMISSIONS } from './procurementContracts.ts';
import {
  MAX_INTELLIGENCE_COLLECTION_SIZE,
  PROCUREMENT_ALERT_LABELS,
  PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
  PROCUREMENT_INTELLIGENCE_INHERITED_OWNER_DECISIONS,
  PROCUREMENT_INTELLIGENCE_NON_CLAIMS,
  PROCUREMENT_INTELLIGENCE_OPEN_BLOCKERS,
  PROCUREMENT_KPI_DEFINITIONS,
  PROCUREMENT_KPI_LABELS,
  PROCUREMENT_LOCALE_DIRECTIONS,
  PROCUREMENT_VALUE_STATE_LABELS,
  ProcurementIntelligenceErrorCode,
  asProcurementAlertId,
  asProcurementDecisionSummaryId,
  type ComparableSupplierComparisonRow,
  type LocalizedPresentationMeta,
  type LocalizedText,
  type ProcurementAlertCode,
  type ProcurementAlertSeverity,
  type ProcurementDecisionSupportSummary,
  type ProcurementEvidenceLineInput,
  type ProcurementIntelligenceFinding,
  type ProcurementIntelligenceReport,
  type ProcurementIntelligenceRequest,
  type ProcurementIntelligenceResult,
  type ProcurementIntelligenceStatus,
  type ProcurementKpiId,
  type ProcurementKpiResult,
  type ProcurementKpiValueState,
  type ProcurementOperationalAlert,
  type ProcurementPriceVisibilityAssessment,
  type SupplierClaimEvidenceInput,
  type SupplierEvidenceSummary,
} from './procurementIntelligenceContracts.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantContext,
} from './security.ts';
import { DISALLOWED_SUPPLIER_PII_FIELDS } from './supplierIdentityContracts.ts';
import type {
  EpistemicKind,
  EvidenceCompletenessState,
  EvidenceFreshnessState,
  VisibilityLocale,
} from './unifiedDistributorVisibility.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Canonical UTF-16 Sort, Cycle Guard)
// ---------------------------------------------------------------------------

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 12_000;
const MS_PER_HOUR_BIGINT = 3_600_000n;
const MS_PER_DAY_BIGINT = 86_400_000n;

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const SEVERITY_RANK: Readonly<Record<ProcurementAlertSeverity, number>> = Object.freeze({
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
});

function makeFinding(
  code: ProcurementIntelligenceErrorCode,
  field: string,
  message: string,
  severity: ProcurementAlertSeverity = 'error',
): ProcurementIntelligenceFinding {
  return Object.freeze({ code, severity, field, message });
}

function makeResult(
  status: ProcurementIntelligenceStatus,
  report: ProcurementIntelligenceReport | null,
  findings: readonly ProcurementIntelligenceFinding[],
): ProcurementIntelligenceResult {
  return Object.freeze({
    valid: status === 'VALID_ADVISORY_ONLY' || status === 'PARTIAL_WITH_WARNINGS',
    status,
    report,
    findings: Object.freeze([...findings]),
    contractVersion: PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
    nonClaims: PROCUREMENT_INTELLIGENCE_NON_CLAIMS,
  });
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) deepFreeze(value[i], seen);
  } else {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key], seen);
    }
  }
  return Object.freeze(value);
}

function makePresentation(
  locale: VisibilityLocale,
  label: LocalizedText,
  ariaRole: LocalizedPresentationMeta['ariaRole'],
  announceState: LocalizedPresentationMeta['announceState'] = 'polite',
  stateSuffix?: LocalizedText,
): LocalizedPresentationMeta {
  const dir = PROCUREMENT_LOCALE_DIRECTIONS[locale];
  const baseText = locale === 'ur' ? label.ur : label.en;
  const suffixText = stateSuffix ? (locale === 'ur' ? stateSuffix.ur : stateSuffix.en) : null;
  return Object.freeze({
    locale,
    dir,
    label,
    ariaRole,
    ariaLabel: suffixText ? `${baseText} — ${suffixText}` : baseText,
    announceState,
  });
}

function computeDisplayBpsTrunc(numerator: bigint, denominator: bigint): string | null {
  if (denominator <= 0n) return null;
  return ((numerator * 10_000n) / denominator).toString(10);
}

function isOpenClaimStatus(status: SupplierClaimEvidenceInput['status']): boolean {
  return (
    status === 'OPEN' ||
    status === 'DISPUTED' ||
    status === 'PENDING_SUPPLIER_RESPONSE'
  );
}

function isDiscrepantMatchOutcome(outcome: string | null): boolean {
  return (
    outcome === 'DISPUTED' ||
    outcome === 'MATCHED_WITH_DISCLOSED_VARIANCE' ||
    outcome === 'DUPLICATE_SUSPECTED' ||
    outcome === 'BLOCKED_MISSING_EVIDENCE'
  );
}

/**
 * Enforces P414-F02: single canonical allowlist for comparable-spend KPIs,
 * supplier comparison rows, and supplier summaries. Excludes `DISPUTED`,
 * `DUPLICATE_SUSPECTED`, `BLOCKED_MISSING_EVIDENCE`, and
 * `UNRESOLVED_POLICY_REQUIRED` identically across every output path.
 */
function isEligibleComparableMatchedLine(
  line: ProcurementEvidenceLineInput,
): line is ProcurementEvidenceLineInput & {
  poComparableLineAmountPaisa: NonNullable<ProcurementEvidenceLineInput['poComparableLineAmountPaisa']>;
  invoiceLineAmountPaisa: NonNullable<ProcurementEvidenceLineInput['invoiceLineAmountPaisa']>;
} {
  return (
    line.currency === SUPPORTED_COST_CURRENCY &&
    (line.invoiceMatchOutcome === 'MATCHED' ||
      line.invoiceMatchOutcome === 'MATCHED_WITH_DISCLOSED_VARIANCE' ||
      line.invoiceMatchOutcome === 'PARTIALLY_MATCHED') &&
    line.poComparableLineAmountPaisa !== null &&
    line.invoiceLineAmountPaisa !== null
  );
}

/**
 * Enforces P414-F05: aggregates `(acceptedQty, rejectedQty, damagedQty)` ONLY
 * over lines where all three fields are non-null (zero `?? 0n` coalescing).
 * Partial-null and all-null lines are never coerced to zero and downgrade
 * `completeness` honestly (`'UNAVAILABLE'` when 0 complete lines, `'PARTIAL'`
 * when mixed with incomplete/missing lines, `'COMPLETE'` only when all lines
 * supply all three values).
 */
function aggregateInspectionDisposition(lines: readonly ProcurementEvidenceLineInput[]): {
  completeLineCount: number;
  partialNullLineCount: number;
  unavailableLineCount: number;
  sumInspectedQty: bigint;
  sumRejectedQty: bigint;
  sumDamagedQty: bigint;
  completeness: EvidenceCompletenessState;
} {
  let completeLineCount = 0;
  let partialNullLineCount = 0;
  let unavailableLineCount = 0;
  let sumInspectedQty = 0n;
  let sumRejectedQty = 0n;
  let sumDamagedQty = 0n;

  for (const line of lines) {
    const hasAcc = line.acceptedQty !== null;
    const hasRej = line.rejectedQty !== null;
    const hasDmg = line.damagedQty !== null;
    if (hasAcc && hasRej && hasDmg) {
      completeLineCount += 1;
      sumRejectedQty += line.rejectedQty;
      sumDamagedQty += line.damagedQty;
      sumInspectedQty += line.acceptedQty + line.rejectedQty + line.damagedQty;
    } else if (hasAcc || hasRej || hasDmg) {
      partialNullLineCount += 1;
    } else {
      unavailableLineCount += 1;
    }
  }

  const completeness: EvidenceCompletenessState =
    completeLineCount === 0
      ? 'UNAVAILABLE'
      : partialNullLineCount > 0 || unavailableLineCount > 0
      ? 'PARTIAL'
      : 'COMPLETE';

  return {
    completeLineCount,
    partialNullLineCount,
    unavailableLineCount,
    sumInspectedQty,
    sumRejectedQty,
    sumDamagedQty,
    completeness,
  };
}

/**
 * Enforces P414-F05: aggregates `(pendingInspectionQty, pendingAcceptanceQty)`
 * ONLY over lines where both companion fields are non-null (zero `?? 0n`
 * coalescing). Incomplete companion pairs downgrade `completeness` honestly.
 */
function aggregatePendingEvidence(lines: readonly ProcurementEvidenceLineInput[]): {
  completeLineCount: number;
  partialNullLineCount: number;
  unavailableLineCount: number;
  sumPendingQty: bigint;
  completeness: EvidenceCompletenessState;
} {
  let completeLineCount = 0;
  let partialNullLineCount = 0;
  let unavailableLineCount = 0;
  let sumPendingQty = 0n;

  for (const line of lines) {
    const hasInsp = line.pendingInspectionQty !== null;
    const hasAcc = line.pendingAcceptanceQty !== null;
    if (hasInsp && hasAcc) {
      completeLineCount += 1;
      sumPendingQty += line.pendingInspectionQty + line.pendingAcceptanceQty;
    } else if (hasInsp || hasAcc) {
      partialNullLineCount += 1;
    } else {
      unavailableLineCount += 1;
    }
  }

  const completeness: EvidenceCompletenessState =
    completeLineCount === 0
      ? 'UNAVAILABLE'
      : partialNullLineCount > 0 || unavailableLineCount > 0
      ? 'PARTIAL'
      : 'COMPLETE';

  return {
    completeLineCount,
    partialNullLineCount,
    unavailableLineCount,
    sumPendingQty,
    completeness,
  };
}

/**
 * Deterministic canonical JSON serializer converting `bigint` to base-10 string
 * and sorting plain-object keys in canonical ASCII/UTF-16 order.
 */
export function serializeProcurementIntelligenceDeterministically(value: unknown): string {
  const normalize = (node: unknown): unknown => {
    if (typeof node === 'bigint') return node.toString(10);
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(normalize);
    const rec = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort(cmpAscii)) {
      out[key] = normalize(rec[key]);
    }
    return out;
  };
  return JSON.stringify(serializeCostEvidenceForJson(normalize(value)));
}

/**
 * Structural hostile-input guard checking own `__proto__`/prototype-pollution
 * keys, disallowed supplier PII fields, circular references, non-plain objects,
 * getter/setter accessors, depth limits, and node-count limits.
 */
export function detectProcurementIntelligenceHostileInput(
  root: unknown,
  path = 'request',
): ProcurementIntelligenceFinding[] {
  const findings: ProcurementIntelligenceFinding[] = [];
  const activeStack = new WeakSet<object>();
  let visitedNodes = 0;

  const walk = (node: unknown, currentPath: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    visitedNodes += 1;
    if (visitedNodes > MAX_SCAN_NODES) {
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.CollectionLimitExceeded,
          currentPath,
          `Input exceeds maximum scanned node bound (${MAX_SCAN_NODES}).`,
          'critical',
        ),
      );
      return;
    }
    if (depth > MAX_SCAN_DEPTH) {
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.MalformedInput,
          currentPath,
          `Input exceeds maximum nesting depth (${MAX_SCAN_DEPTH}).`,
          'critical',
        ),
      );
      return;
    }
    if (activeStack.has(node)) {
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.MalformedInput,
          currentPath,
          'Circular reference detected in intelligence input.',
          'critical',
        ),
      );
      return;
    }
    activeStack.add(node);
    try {
      if (Array.isArray(node)) {
        if (node.length > MAX_INTELLIGENCE_COLLECTION_SIZE) {
          findings.push(
            makeFinding(
              ProcurementIntelligenceErrorCode.CollectionLimitExceeded,
              currentPath,
              `Array length (${node.length}) exceeds MAX_INTELLIGENCE_COLLECTION_SIZE (${MAX_INTELLIGENCE_COLLECTION_SIZE}).`,
              'critical',
            ),
          );
          return;
        }
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, String(i));
          if (desc && (desc.get || desc.set)) {
            findings.push(
              makeFinding(
                ProcurementIntelligenceErrorCode.MalformedInput,
                `${currentPath}[${i}]`,
                'Accessor getter/setter forbidden on array element.',
                'critical',
              ),
            );
            return;
          }
          walk(node[i], `${currentPath}[${i}]`, depth + 1);
        }
        return;
      }

      const proto = Object.getPrototypeOf(node);
      if (proto !== Object.prototype && proto !== null) {
        findings.push(
          makeFinding(
            ProcurementIntelligenceErrorCode.MalformedInput,
            currentPath,
            'Non-plain object / class instance rejected in intelligence input.',
            'critical',
          ),
        );
        return;
      }

      const keys = Object.getOwnPropertyNames(node);
      if (keys.length > MAX_INTELLIGENCE_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            ProcurementIntelligenceErrorCode.CollectionLimitExceeded,
            currentPath,
            `Object key count (${keys.length}) exceeds MAX_INTELLIGENCE_COLLECTION_SIZE.`,
            'critical',
          ),
        );
        return;
      }
      for (const key of keys) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          findings.push(
            makeFinding(
              ProcurementIntelligenceErrorCode.PrototypePollutionKey,
              `${currentPath}.${key}`,
              `Forbidden prototype-pollution key "${key}" detected.`,
              'critical',
            ),
          );
          continue;
        }
        if (DISALLOWED_SUPPLIER_PII_FIELDS.has(key)) {
          findings.push(
            makeFinding(
              ProcurementIntelligenceErrorCode.DisallowedPiiField,
              `${currentPath}.${key}`,
              `Disallowed supplier PII field "${key}" rejected.`,
              'critical',
            ),
          );
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (!desc || desc.get || desc.set) {
          findings.push(
            makeFinding(
              ProcurementIntelligenceErrorCode.MalformedInput,
              `${currentPath}.${key}`,
              `Accessor getter/setter property "${key}" forbidden.`,
              'critical',
            ),
          );
          continue;
        }
        walk(desc.value, `${currentPath}.${key}`, depth + 1);
      }
    } finally {
      activeStack.delete(node);
    }
  };

  walk(root, path, 0);
  return findings;
}

/**
 * Evaluates sensitive price visibility strictly through canonical
 * `evaluateGovernanceGuard` and verified `auth_token` TenantContext.
 * Always keeps `rolePermissionMatrixVerified: false`.
 */
export function evaluateProcurementPriceVisibility(
  principal: AuthPrincipal,
  trustedTenantContext: TenantContext,
): ProcurementPriceVisibilityAssessment {
  const requiredPermission = PROCUREMENT_PERMISSIONS.INVOICE_READ;
  if (
    !trustedTenantContext ||
    trustedTenantContext.source !== 'auth_token' ||
    typeof trustedTenantContext.tenantId !== 'string' ||
    trustedTenantContext.tenantId.trim().length === 0
  ) {
    return Object.freeze({
      status: 'REDACTED_UNTRUSTED_TENANT',
      priceFieldsVisible: false,
      evaluatedPermission: requiredPermission,
      rolePermissionMatrixVerified: false,
      reason: 'Untrusted tenant context; sensitive price fields redacted.',
    });
  }

  const guard = evaluateGovernanceGuard({
    principal,
    targetTenantId: trustedTenantContext.tenantId,
    requiredPermission,
    isStateMutating: false,
  });

  if (!guard.allowed) {
    return Object.freeze({
      status: guard.reason.startsWith('Missing required permission')
        ? 'REDACTED_MISSING_PERMISSION'
        : 'REDACTED_PERMISSION_DENIED',
      priceFieldsVisible: false,
      evaluatedPermission: requiredPermission,
      rolePermissionMatrixVerified: false,
      reason: guard.reason,
    });
  }

  return Object.freeze({
    status: 'VISIBLE_AUTHORIZED_PROVISIONAL',
    priceFieldsVisible: true,
    evaluatedPermission: requiredPermission,
    rolePermissionMatrixVerified: false,
    reason: 'Authorized via provisional INVOICE_READ permission within verified tenant (rolePermissionMatrixVerified remains false).',
  });
}

function checkNonNegScaledOpt(
  value: unknown,
  field: string,
  findings: ProcurementIntelligenceFinding[],
): boolean {
  if (value === null) return true;
  if (typeof value !== 'bigint' || value < 0n || value > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      makeFinding(
        ProcurementIntelligenceErrorCode.InvalidQuantityOrOverflow,
        field,
        `${field} must be a non-negative bigint ScaledQuantity within MAX_INVENTORY_SCALED_QUANTITY (or null).`,
        'error',
      ),
    );
    return false;
  }
  return true;
}

function checkNonNegPaisaOpt(
  value: unknown,
  field: string,
  findings: ProcurementIntelligenceFinding[],
): boolean {
  if (value === null) return true;
  if (typeof value !== 'bigint' || value < 0n || value > MAX_COST_PAISA) {
    findings.push(
      makeFinding(
        ProcurementIntelligenceErrorCode.InvalidMoneyOrOverflow,
        field,
        `${field} must be a non-negative bigint PaisaAmount within MAX_COST_PAISA (or null).`,
        'error',
      ),
    );
    return false;
  }
  return true;
}

function makeKpiResult(params: {
  readonly kpiId: ProcurementKpiId;
  readonly locale: VisibilityLocale;
  readonly valueState: ProcurementKpiValueState;
  readonly exactNumerator: string | null;
  readonly exactDenominator: string | null;
  readonly displayBasisPointsTrunc: string | null;
  readonly epistemicKind: EpistemicKind;
  readonly completeness: EvidenceCompletenessState;
  readonly freshness: EvidenceFreshnessState;
  readonly periodStartIso: string;
  readonly periodEndIso: string;
  readonly sourceRefs: readonly string[];
  readonly explanation: string;
}): ProcurementKpiResult {
  const def = PROCUREMENT_KPI_DEFINITIONS[params.kpiId];
  const label = PROCUREMENT_KPI_LABELS[params.kpiId];
  const stateLabel = PROCUREMENT_VALUE_STATE_LABELS[params.valueState];
  return Object.freeze({
    kpiId: params.kpiId,
    label,
    presentation: makePresentation(
      params.locale,
      label,
      'figure',
      'polite',
      stateLabel,
    ),
    valueState: params.valueState,
    unit: def.unit,
    exactNumerator: params.exactNumerator,
    exactDenominator: params.exactDenominator,
    displayBasisPointsTrunc: params.displayBasisPointsTrunc,
    isExplicitZero: params.valueState === 'EXPLICIT_ZERO',
    isZeroCoercedFromMissing: false,
    epistemicKind: params.epistemicKind,
    completeness: params.completeness,
    freshness: params.freshness,
    periodStartIso: params.periodStartIso,
    periodEndIso: params.periodEndIso,
    sourceRefs: Object.freeze([...new Set(params.sourceRefs)].sort(cmpAscii)),
    policyDependencies: def.policyDependencies,
    explanation: params.explanation,
  });
}

function makeAlert(params: {
  readonly alertId: string;
  readonly locale: VisibilityLocale;
  readonly code: ProcurementAlertCode;
  readonly severity: ProcurementAlertSeverity;
  readonly severityRationale: string;
  readonly sourceRefs: readonly string[];
  readonly completeness: EvidenceCompletenessState;
  readonly freshness: EvidenceFreshnessState;
  readonly epistemicKind: EpistemicKind;
  readonly recommendedHumanReview: LocalizedText;
}): ProcurementOperationalAlert {
  const label = PROCUREMENT_ALERT_LABELS[params.code];
  return Object.freeze({
    alertId: asProcurementAlertId(params.alertId),
    code: params.code,
    severity: params.severity,
    label,
    presentation: makePresentation(
      params.locale,
      label,
      'alert',
      params.severity === 'critical' || params.severity === 'error' ? 'assertive' : 'polite',
    ),
    severityRationale: params.severityRationale,
    sourceRefs: Object.freeze([...new Set(params.sourceRefs)].sort(cmpAscii)),
    completeness: params.completeness,
    freshness: params.freshness,
    epistemicKind: params.epistemicKind,
    recommendedHumanReview: Object.freeze(params.recommendedHumanReview),
    triggersMutation: false,
    triggersSupplierCommunication: false,
  });
}

// ---------------------------------------------------------------------------
// Primary Pure Report Builder
// ---------------------------------------------------------------------------

/**
 * Builds a deterministic, read-only, immutable procurement management
 * intelligence report from verified caller-supplied evidence ONLY.
 * Never invents live telemetry, baselines, rankings, selections, or mutations.
 */
export function buildProcurementIntelligenceReport(
  request: ProcurementIntelligenceRequest,
): ProcurementIntelligenceResult {
  const findings: ProcurementIntelligenceFinding[] = [];

  // 1. Structural hostile-input & PII guard
  const hostile = detectProcurementIntelligenceHostileInput(request, 'request');
  if (hostile.length > 0) {
    return makeResult('INVALID', null, hostile);
  }

  const locale: VisibilityLocale = request.locale === 'ur' ? 'ur' : 'en';
  const dir = PROCUREMENT_LOCALE_DIRECTIONS[locale];

  // 2. Trusted tenant context (`auth_token` ONLY)
  const ctx = request.trustedTenantContext;
  if (
    !ctx ||
    ctx.source !== 'auth_token' ||
    typeof ctx.tenantId !== 'string' ||
    ctx.tenantId.trim().length === 0
  ) {
    return makeResult('BLOCKED', null, [
      makeFinding(
        ProcurementIntelligenceErrorCode.UntrustedTenantContext,
        'request.trustedTenantContext',
        'Verified auth_token TenantContext is required; unverified headers are rejected.',
        'critical',
      ),
    ]);
  }
  const trustedTenantId = ctx.tenantId;

  if (!request.principal || request.principal.tenantId !== trustedTenantId) {
    return makeResult('BLOCKED', null, [
      makeFinding(
        ProcurementIntelligenceErrorCode.TenantMismatch,
        'request.principal.tenantId',
        'AuthPrincipal tenantId does not match verified auth_token TenantContext.',
        'critical',
      ),
    ]);
  }

  // 3. WarehouseAccessGrant (MW-GAP-10 fail-closed)
  const grant = request.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.tenantId !== trustedTenantId) {
    return makeResult('BLOCKED', null, [
      makeFinding(
        ProcurementIntelligenceErrorCode.WarehouseAccessDenied,
        'request.warehouseAccessGrant',
        'Explicit tenant-scoped WarehouseAccessGrant is required (MW-GAP-10 fail-closed).',
        'critical',
      ),
    ]);
  }
  const allowedWarehouses = new Set<string>(grant.allowedWarehouseIds);

  // 4. Period window timestamps (strict ISO-8601 UTC; zero Date.now())
  const startTs = parseStrictIsoTimestamp(request.period.periodStartIso, 'period.periodStartIso');
  const endTs = parseStrictIsoTimestamp(request.period.periodEndIso, 'period.periodEndIso');
  const refTs = parseStrictIsoTimestamp(request.period.referenceTimeIso, 'period.referenceTimeIso');
  if (!startTs.valid || !endTs.valid || !refTs.valid) {
    return makeResult('INVALID', null, [
      makeFinding(
        ProcurementIntelligenceErrorCode.InvalidTimestamp,
        'request.period',
        'Reporting period timestamps must be valid ISO-8601 UTC strings.',
        'error',
      ),
    ]);
  }
  if (endTs.value.epochMs < startTs.value.epochMs) {
    return makeResult('INVALID', null, [
      makeFinding(
        ProcurementIntelligenceErrorCode.InvalidPeriodWindow,
        'request.period',
        'periodEndIso cannot precede periodStartIso.',
        'error',
      ),
    ]);
  }

  const maxAgeMs = request.period.maxEvidenceAgeMs;
  if (maxAgeMs !== null && (typeof maxAgeMs !== 'number' || !Number.isFinite(maxAgeMs) || maxAgeMs < 0)) {
    return makeResult('INVALID', null, [
      makeFinding(
        ProcurementIntelligenceErrorCode.InvalidPeriodWindow,
        'request.period.maxEvidenceAgeMs',
        'maxEvidenceAgeMs must be null or a non-negative finite integer.',
        'error',
      ),
    ]);
  }

  // 5. Evaluate price visibility via canonical governance guard
  const priceVisibility = evaluateProcurementPriceVisibility(request.principal, ctx);

  // 6. Validate evidence lines & detect duplicates / spoofing / mismatches / staleness
  const seenRecordIds = new Set<string>();
  const lineIdentitySeen = new Map<string, { supplierId: string; productId: string; baseUnitId: string }>();
  const activeLines: ProcurementEvidenceLineInput[] = [];
  const supersededRecordIds: string[] = [];
  const staleRecordIds: string[] = [];
  const unavailableHistoryRecordIds: string[] = [];
  const contradictoryRecordIds: string[] = [];
  const alerts: ProcurementOperationalAlert[] = [];

  for (let i = 0; i < request.evidenceLines.length; i += 1) {
    const line = request.evidenceLines[i];
    const base = `evidenceLines[${i}]`;

    if (seenRecordIds.has(line.recordId)) {
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.DuplicateSourceEvidence,
          `${base}.recordId`,
          `Duplicate source recordId "${line.recordId}" rejected.`,
          'error',
        ),
      );
      return makeResult('INVALID', null, findings);
    }
    seenRecordIds.add(line.recordId);

    if (line.tenantId !== trustedTenantId) {
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.TenantMismatch,
          `${base}.tenantId`,
          `Evidence line "${line.recordId}" tenantId mismatches verified tenant.`,
          'critical',
        ),
      );
      return makeResult('BLOCKED', null, findings);
    }

    if (!allowedWarehouses.has(line.warehouseId)) {
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.WarehouseAccessDenied,
          `${base}.warehouseId`,
          `Warehouse "${line.warehouseId}" is not authorized by explicit WarehouseAccessGrant.`,
          'critical',
        ),
      );
      return makeResult('BLOCKED', null, findings);
    }

    // Cross-domain reference spoofing check (expectedSupplierByPo)
    const expectedSupplier = request.expectedSupplierByPo[line.purchaseOrderId];
    if (expectedSupplier && expectedSupplier !== line.supplierId) {
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.CrossDomainReferenceSpoofing,
          `${base}.supplierId`,
          `PO "${line.purchaseOrderId}" expected supplier "${expectedSupplier}", got spoofed/mismatched "${line.supplierId}".`,
          'critical',
        ),
      );
      return makeResult('BLOCKED', null, findings);
    }

    // Cross-record supplier/product/unit consistency for shared PO/invoice lines
    const poLineKey = `${line.purchaseOrderId}::${line.poLineId}`;
    const invLineKey =
      line.supplierInvoiceId && line.supplierInvoiceLineId
        ? `${line.supplierInvoiceId}::${line.supplierInvoiceLineId}`
        : null;
    const prevId = lineIdentitySeen.get(poLineKey) ?? (invLineKey ? lineIdentitySeen.get(invLineKey) : undefined);
    if (prevId) {
      if (prevId.supplierId !== line.supplierId) {
        findings.push(
          makeFinding(
            ProcurementIntelligenceErrorCode.SupplierMismatch,
            `${base}.supplierId`,
            `Conflicting supplierId ("${prevId.supplierId}" vs "${line.supplierId}") on line binding.`,
            'critical',
          ),
        );
        return makeResult('INVALID', null, findings);
      }
      if (prevId.productId !== line.productId) {
        findings.push(
          makeFinding(
            ProcurementIntelligenceErrorCode.ProductMismatch,
            `${base}.productId`,
            `Conflicting productId ("${prevId.productId}" vs "${line.productId}") on line binding.`,
            'error',
          ),
        );
        return makeResult('INVALID', null, findings);
      }
      if (prevId.baseUnitId !== line.baseUnitId) {
        findings.push(
          makeFinding(
            ProcurementIntelligenceErrorCode.UnitMismatch,
            `${base}.baseUnitId`,
            `Conflicting baseUnitId ("${prevId.baseUnitId}" vs "${line.baseUnitId}") on line binding.`,
            'error',
          ),
        );
        return makeResult('INVALID', null, findings);
      }
    }
    const idTuple = { supplierId: line.supplierId, productId: line.productId, baseUnitId: line.baseUnitId };
    lineIdentitySeen.set(poLineKey, idTuple);
    if (invLineKey) lineIdentitySeen.set(invLineKey, idTuple);

    // Quantity & monetary overflow validation
    const qtyValid =
      checkNonNegScaledOpt(line.orderedQty, `${base}.orderedQty`, findings) &&
      checkNonNegScaledOpt(line.dispatchedQty, `${base}.dispatchedQty`, findings) &&
      checkNonNegScaledOpt(line.receivedQty, `${base}.receivedQty`, findings) &&
      checkNonNegScaledOpt(line.pendingInspectionQty, `${base}.pendingInspectionQty`, findings) &&
      checkNonNegScaledOpt(line.pendingAcceptanceQty, `${base}.pendingAcceptanceQty`, findings) &&
      checkNonNegScaledOpt(line.acceptedQty, `${base}.acceptedQty`, findings) &&
      checkNonNegScaledOpt(line.rejectedQty, `${base}.rejectedQty`, findings) &&
      checkNonNegScaledOpt(line.damagedQty, `${base}.damagedQty`, findings);
    const moneyValid =
      checkNonNegPaisaOpt(line.poComparableLineAmountPaisa, `${base}.poComparableLineAmountPaisa`, findings) &&
      checkNonNegPaisaOpt(line.invoiceLineAmountPaisa, `${base}.invoiceLineAmountPaisa`, findings);
    if (!qtyValid || !moneyValid) {
      return makeResult('INVALID', null, findings);
    }

    // Strict ISO timestamp & chronology checks
    const recTs = parseStrictIsoTimestamp(line.recordedAtIso, `${base}.recordedAtIso`);
    if (!recTs.valid) {
      return makeResult('INVALID', null, [
        makeFinding(
          ProcurementIntelligenceErrorCode.InvalidTimestamp,
          `${base}.recordedAtIso`,
          `Invalid recordedAtIso on line "${line.recordId}".`,
          'error',
        ),
      ]);
    }
    const poTs = line.poApprovedAtIso ? parseStrictIsoTimestamp(line.poApprovedAtIso, `${base}.poApprovedAtIso`) : null;
    const comTs = line.committedDeliveryAtIso ? parseStrictIsoTimestamp(line.committedDeliveryAtIso, `${base}.committedDeliveryAtIso`) : null;
    const dspTs = line.dispatchedAtIso ? parseStrictIsoTimestamp(line.dispatchedAtIso, `${base}.dispatchedAtIso`) : null;
    const rcvTs = line.physicalReceivedAtIso ? parseStrictIsoTimestamp(line.physicalReceivedAtIso, `${base}.physicalReceivedAtIso`) : null;
    const accTs = line.acceptedAtIso ? parseStrictIsoTimestamp(line.acceptedAtIso, `${base}.acceptedAtIso`) : null;
    const expTs = line.offerExpiresAtIso ? parseStrictIsoTimestamp(line.offerExpiresAtIso, `${base}.offerExpiresAtIso`) : null;

    if (
      (poTs && !poTs.valid) ||
      (comTs && !comTs.valid) ||
      (dspTs && !dspTs.valid) ||
      (rcvTs && !rcvTs.valid) ||
      (accTs && !accTs.valid) ||
      (expTs && !expTs.valid)
    ) {
      return makeResult('INVALID', null, [
        makeFinding(
          ProcurementIntelligenceErrorCode.InvalidTimestamp,
          base,
          `Invalid ISO-8601 timestamp on line "${line.recordId}".`,
          'error',
        ),
      ]);
    }

    if (
      (rcvTs?.valid && dspTs?.valid && rcvTs.value.epochMs < dspTs.value.epochMs) ||
      (accTs?.valid && rcvTs?.valid && accTs.value.epochMs < rcvTs.value.epochMs) ||
      (accTs?.valid && poTs?.valid && accTs.value.epochMs < poTs.value.epochMs)
    ) {
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.ContradictoryTimestamp,
          base,
          `Contradictory lifecycle timestamp ordering on line "${line.recordId}".`,
          'error',
        ),
      );
      contradictoryRecordIds.push(line.recordId);
      return makeResult('INVALID', null, findings);
    }

    // Superseded records are excluded from active KPI aggregation
    if (line.isSuperseded) {
      supersededRecordIds.push(line.recordId);
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.SupersededOrStaleRecord,
          `${base}.isSuperseded`,
          `Superseded record "${line.recordId}" excluded from active KPI calculations.`,
          'info',
        ),
      );
      continue;
    }

    // Freshness check
    const isStale =
      maxAgeMs !== null && refTs.value.epochMs - recTs.value.epochMs > maxAgeMs;
    if (isStale) {
      staleRecordIds.push(line.recordId);
      findings.push(
        makeFinding(
          ProcurementIntelligenceErrorCode.SupersededOrStaleRecord,
          `${base}.recordedAtIso`,
          `Evidence record "${line.recordId}" exceeds maxEvidenceAgeMs (${maxAgeMs}ms).`,
          'warning',
        ),
      );
    }

    if (!line.historyAvailable) {
      unavailableHistoryRecordIds.push(line.recordId);
    }

    activeLines.push(line);

    // Deterministic per-line advisory alerts
    const lineFreshness: EvidenceFreshnessState = isStale ? 'STALE' : 'FRESH';
    const lineCompleteness: EvidenceCompletenessState = line.historyAvailable ? 'COMPLETE' : 'PARTIAL';

    if (comTs?.valid) {
      if (
        (rcvTs?.valid && rcvTs.value.epochMs > comTs.value.epochMs) ||
        (!rcvTs && refTs.value.epochMs > comTs.value.epochMs)
      ) {
        alerts.push(
          makeAlert({
            alertId: `alert-overdue-${line.recordId}`,
            locale,
            code: 'OVERDUE_OR_DELAYED_COMMITMENT',
            severity: 'warning',
            severityRationale: 'Observed receipt or reference time exceeds verified PO delivery commitment.',
            sourceRefs: [line.recordId, line.purchaseOrderId, line.poRevisionId],
            completeness: lineCompleteness,
            freshness: lineFreshness,
            epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
            recommendedHumanReview: {
              en: 'Review supplier delivery status and confirm revised commitment manually.',
              ur: 'سپلائر کی ترسیل کی صورتحال دیکھیں اور نئی تاریخ کی دستی تصدیق کریں۔',
            },
          }),
        );
      }
    }

    if (
      line.isPartialGrn ||
      (line.receivedQty !== null && line.receivedQty > 0n && line.receivedQty < line.orderedQty)
    ) {
      alerts.push(
        makeAlert({
          alertId: `alert-partial-${line.recordId}`,
          locale,
          code: 'PARTIAL_OR_SHORT_DELIVERY',
          severity: 'warning',
          severityRationale: 'Received quantity is below approved PO ordered quantity or marked partial GRN.',
          sourceRefs: [line.recordId, line.purchaseOrderId, ...(line.goodsReceiptId ? [line.goodsReceiptId] : [])],
          completeness: lineCompleteness,
          freshness: lineFreshness,
          epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
          recommendedHumanReview: {
            en: 'Verify backorder balance with procurement team before closing PO line.',
            ur: 'آرڈر لائن بند کرنے سے پہلے بقایا مقدار کی خریداری ٹیم سے تصدیق کریں۔',
          },
        }),
      );
    }

    const pendQty = (line.pendingInspectionQty ?? 0n) + (line.pendingAcceptanceQty ?? 0n);
    if (pendQty > 0n) {
      alerts.push(
        makeAlert({
          alertId: `alert-pending-${line.recordId}`,
          locale,
          code: 'PENDING_INSPECTION_OR_ACCEPTANCE',
          severity: 'info',
          severityRationale: 'Physically received quantity awaits P4.9 inspection or P4.10 acceptance decision.',
          sourceRefs: [line.recordId, ...(line.goodsReceiptId ? [line.goodsReceiptId] : [])],
          completeness: lineCompleteness,
          freshness: lineFreshness,
          epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
          recommendedHumanReview: {
            en: 'Complete quality inspection and acceptance review; pending stock is excluded from cost evidence.',
            ur: 'معیار کا معائنہ اور منظوری مکمل کریں؛ زیر التواء مال لاگت کے ثبوت سے خارج ہے۔',
          },
        }),
      );
    }

    const excessQty = line.receivedQty !== null && line.receivedQty > line.orderedQty;
    if (excessQty || (line.rejectedQty ?? 0n) > 0n || (line.damagedQty ?? 0n) > 0n) {
      alerts.push(
        makeAlert({
          alertId: `alert-edr-${line.recordId}`,
          locale,
          code: 'EXCESS_DAMAGED_OR_REJECTED_GOODS',
          severity: 'error',
          severityRationale: 'Excess receipt, rejected units, or damaged units detected in physical receiving/inspection.',
          sourceRefs: [
            line.recordId,
            ...(line.goodsReceiptId ? [line.goodsReceiptId] : []),
            ...(line.inspectionId ? [line.inspectionId] : []),
          ],
          completeness: lineCompleteness,
          freshness: lineFreshness,
          epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
          recommendedHumanReview: {
            en: 'Review physical disposition and initiate manual supplier discrepancy review.',
            ur: 'مال کی کیفیت کا جائزہ لیں اور سپلائر تضاد کی دستی جانچ شروع کریں۔',
          },
        }),
      );
    }

    if (
      line.invoiceMatchOutcome === 'DUPLICATE_SUSPECTED' ||
      line.invoiceDiscrepancies.includes('DUPLICATE_INVOICE_SUSPICION')
    ) {
      alerts.push(
        makeAlert({
          alertId: `alert-dup-inv-${line.recordId}`,
          locale,
          code: 'DUPLICATE_INVOICE_SUSPICION',
          severity: 'critical',
          severityRationale: 'P4.11 flagged suspected duplicate supplier invoice (local scope only; global authority absent).',
          sourceRefs: [line.recordId, ...(line.supplierInvoiceId ? [line.supplierInvoiceId] : [])],
          completeness: 'PARTIAL',
          freshness: lineFreshness,
          epistemicKind: 'ADVISORY_INSIGHT',
          recommendedHumanReview: {
            en: 'Hold payment review and verify invoice uniqueness across external records manually.',
            ur: 'ادائیگی کا جائزہ روکیں اور بیرونی ریکارڈ میں انوائس کی یکسانیت کی دستی تصدیق کریں۔',
          },
        }),
      );
    } else if (
      isDiscrepantMatchOutcome(line.invoiceMatchOutcome) ||
      line.invoiceDiscrepancies.includes('QUANTITY_OVERBILLING') ||
      line.invoiceDiscrepancies.includes('QUANTITY_UNDERBILLING') ||
      line.invoiceDiscrepancies.includes('PRICE_VARIANCE')
    ) {
      alerts.push(
        makeAlert({
          alertId: `alert-inv-disc-${line.recordId}`,
          locale,
          code: 'INVOICE_QTY_OR_PRICE_DISCREPANCY',
          severity: 'error',
          severityRationale: `Invoice three-way match reported "${line.invoiceMatchOutcome ?? 'DISCREPANCY'}".`,
          sourceRefs: [
            line.recordId,
            ...(line.supplierInvoiceId ? [line.supplierInvoiceId] : []),
            ...(line.matchRunId ? [line.matchRunId] : []),
          ],
          completeness: lineCompleteness,
          freshness: lineFreshness,
          epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
          recommendedHumanReview: {
            en: 'Reconcile supplier invoice variance against approved PO revision and accepted GRN.',
            ur: 'سپلائر انوائس کے فرق کو منظور شدہ آرڈر اور موصولہ مال سے ملائیں۔',
          },
        }),
      );
    }

    if (
      expTs?.valid &&
      request.expiringOfferThresholdDays !== null &&
      request.expiringOfferThresholdDays >= 0
    ) {
      const remainingMs = BigInt(expTs.value.epochMs) - BigInt(refTs.value.epochMs);
      const thresholdMs = BigInt(Math.floor(request.expiringOfferThresholdDays)) * MS_PER_DAY_BIGINT;
      if (remainingMs >= 0n && remainingMs <= thresholdMs) {
        alerts.push(
          makeAlert({
            alertId: `alert-exp-offer-${line.recordId}`,
            locale,
            code: 'EXPIRING_COMMERCIAL_OFFER',
            severity: 'warning',
            severityRationale: `Commercial offer expires within ${request.expiringOfferThresholdDays} days of referenceTimeIso.`,
            sourceRefs: [line.recordId, ...(line.offerRef ? [line.offerRef] : [])],
            completeness: lineCompleteness,
            freshness: lineFreshness,
            epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
            recommendedHumanReview: {
              en: 'Request updated commercial offer before renewal; no auto-extension occurs.',
              ur: 'تجدید سے پہلے نئی تجارتی پیشکش حاصل کریں؛ خودکار توسیع نہیں ہوتی۔',
            },
          }),
        );
      }
    }

    if (
      !line.historyAvailable ||
      isStale ||
      line.costBridgeOutcome === 'UNAVAILABLE_HISTORY'
    ) {
      alerts.push(
        makeAlert({
          alertId: `alert-stale-hist-${line.recordId}`,
          locale,
          code: 'UNAVAILABLE_HISTORY_OR_STALE_EVIDENCE',
          severity: 'warning',
          severityRationale: !line.historyAvailable || line.costBridgeOutcome === 'UNAVAILABLE_HISTORY'
            ? 'Required historical evidence is marked unavailable.'
            : 'Evidence age exceeds configured maxEvidenceAgeMs threshold.',
          sourceRefs: [line.recordId],
          completeness: line.historyAvailable ? 'PARTIAL' : 'UNAVAILABLE',
          freshness: lineFreshness,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          recommendedHumanReview: {
            en: 'Supply complete, fresh source evidence before relying on derived KPIs.',
            ur: 'اخذ شدہ اشاریوں پر انحصار سے پہلے مکمل اور تازہ ثبوت فراہم کریں۔',
          },
        }),
      );
    }

    if (line.costBridgeOutcome === 'CONTRADICTORY_EVIDENCE') {
      alerts.push(
        makeAlert({
          alertId: `alert-contra-${line.recordId}`,
          locale,
          code: 'MISSING_OR_CONTRADICTORY_EVIDENCE',
          severity: 'critical',
          severityRationale: 'Upstream P4.12 cost evidence bridge reported CONTRADICTORY_EVIDENCE.',
          sourceRefs: [line.recordId, ...(line.costEvidenceId ? [line.costEvidenceId] : [])],
          completeness: 'PARTIAL',
          freshness: lineFreshness,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          recommendedHumanReview: {
            en: 'Resolve contradictory upstream PO/GRN/invoice records manually.',
            ur: 'متضاد آرڈر، وصولی اور انوائس ریکارڈز کو دستی طور پر حل کریں۔',
          },
        }),
      );
    }
  }

  // 7. Validate claims & generate unresolved-claim alerts
  const seenClaimIds = new Set<string>();
  const activeClaims: SupplierClaimEvidenceInput[] = [];
  for (let c = 0; c < request.claims.length; c += 1) {
    const claim = request.claims[c];
    const cBase = `claims[${c}]`;
    if (seenClaimIds.has(claim.claimId)) {
      return makeResult('INVALID', null, [
        makeFinding(
          ProcurementIntelligenceErrorCode.DuplicateSourceEvidence,
          `${cBase}.claimId`,
          `Duplicate claimId "${claim.claimId}" rejected.`,
          'error',
        ),
      ]);
    }
    seenClaimIds.add(claim.claimId);
    if (claim.tenantId !== trustedTenantId) {
      return makeResult('BLOCKED', null, [
        makeFinding(
          ProcurementIntelligenceErrorCode.TenantMismatch,
          `${cBase}.tenantId`,
          `Claim "${claim.claimId}" tenantId mismatches verified tenant.`,
          'critical',
        ),
      ]);
    }
    if (!allowedWarehouses.has(claim.warehouseId)) {
      return makeResult('BLOCKED', null, [
        makeFinding(
          ProcurementIntelligenceErrorCode.WarehouseAccessDenied,
          `${cBase}.warehouseId`,
          `Claim warehouse "${claim.warehouseId}" is not authorized by WarehouseAccessGrant.`,
          'critical',
        ),
      ]);
    }
    const openTs = parseStrictIsoTimestamp(claim.openedAtIso, `${cBase}.openedAtIso`);
    const resTs = claim.resolvedAtIso ? parseStrictIsoTimestamp(claim.resolvedAtIso, `${cBase}.resolvedAtIso`) : null;
    if (!openTs.valid || (resTs && !resTs.valid)) {
      return makeResult('INVALID', null, [
        makeFinding(
          ProcurementIntelligenceErrorCode.InvalidTimestamp,
          cBase,
          `Invalid ISO-8601 timestamp on claim "${claim.claimId}".`,
          'error',
        ),
      ]);
    }
    if (resTs?.valid && resTs.value.epochMs < openTs.value.epochMs) {
      return makeResult('INVALID', null, [
        makeFinding(
          ProcurementIntelligenceErrorCode.ContradictoryTimestamp,
          cBase,
          `Claim "${claim.claimId}" resolvedAtIso precedes openedAtIso.`,
          'error',
        ),
      ]);
    }
    if (!checkNonNegPaisaOpt(claim.claimedAmountPaisa, `${cBase}.claimedAmountPaisa`, findings)) {
      return makeResult('INVALID', null, findings);
    }
    if (claim.isSuperseded) continue;
    activeClaims.push(claim);

    if (isOpenClaimStatus(claim.status)) {
      alerts.push(
        makeAlert({
          alertId: `alert-claim-${claim.claimId}`,
          locale,
          code: 'UNRESOLVED_SUPPLIER_CLAIM',
          severity: claim.status === 'DISPUTED' ? 'error' : 'warning',
          severityRationale: `Supplier claim "${claim.claimId}" remains "${claim.status}".`,
          sourceRefs: [claim.claimId, ...(claim.discrepancyId ? [claim.discrepancyId] : [])],
          completeness: 'COMPLETE',
          freshness: 'FRESH',
          epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
          recommendedHumanReview: {
            en: 'Follow up with supplier manually; no autonomous claim settlement or credit posting occurs.',
            ur: 'سپلائر سے دستی رابطہ کریں؛ دعوے کا خودکار تصفیہ نہیں ہوتا۔',
          },
        }),
      );
    }
  }

  // 8. Compute all 12 KPIs with strict BigInt math & zero-vs-unavailable honesty
  const hasAnyHistory = activeLines.length > 0 && unavailableHistoryRecordIds.length === 0;
  const globalFreshness: EvidenceFreshnessState =
    staleRecordIds.length > 0 ? 'STALE' : activeLines.length > 0 ? 'FRESH' : 'UNKNOWN';

  let sumOrderedQty = 0n;
  let sumAcceptedQty = 0n;
  let countAcceptedPresent = 0;

  let committedCount = 0;
  let completeOnTimeCount = 0;
  let datedDeliveryCount = 0;
  let onTimeReceiptCount = 0;

  let receivedLinesCount = 0;
  let partialDeliveriesCount = 0;

  const globalInspection = aggregateInspectionDisposition(activeLines);
  const globalPending = aggregatePendingEvidence(activeLines);

  let evaluatedInvoiceCount = 0;
  let discrepantInvoiceCount = 0;

  let comparablePricePairCount = 0;
  let sumPoComparablePaisa = 0n;
  let sumInvComparablePaisa = 0n;

  let cycleCount = 0;
  let sumCycleHours = 0n;

  const matchedPaisaBySupplier = new Map<string, bigint>();
  let totalMatchedPaisa = 0n;

  const comparisonBuckets = new Map<
    string,
    {
      supplierId: ProcurementEvidenceLineInput['supplierId'];
      productId: ProcurementEvidenceLineInput['productId'];
      baseUnitId: ProcurementEvidenceLineInput['baseUnitId'];
      currency: SupportedCostCurrency;
      lineCount: number;
      poTotal: bigint;
      invTotal: bigint;
    }
  >();
  let incomparableExcludedCount = 0;

  const lineSourceRefs = activeLines.map((l) => l.recordId);

  for (const line of activeLines) {
    sumOrderedQty += line.orderedQty;
    if (line.acceptedQty !== null) {
      sumAcceptedQty += line.acceptedQty;
      countAcceptedPresent += 1;
    }

    const comTs = line.committedDeliveryAtIso ? parseStrictIsoTimestamp(line.committedDeliveryAtIso) : null;
    const rcvTs = line.physicalReceivedAtIso ? parseStrictIsoTimestamp(line.physicalReceivedAtIso) : null;
    const poTs = line.poApprovedAtIso ? parseStrictIsoTimestamp(line.poApprovedAtIso) : null;
    const accTs = line.acceptedAtIso ? parseStrictIsoTimestamp(line.acceptedAtIso) : null;

    if (comTs?.valid && rcvTs?.valid) {
      datedDeliveryCount += 1;
      const onTime = rcvTs.value.epochMs <= comTs.value.epochMs;
      if (onTime) onTimeReceiptCount += 1;
      if (line.acceptedQty !== null) {
        committedCount += 1;
        if (onTime && line.acceptedQty >= line.orderedQty) {
          completeOnTimeCount += 1;
        }
      }
    }

    if (line.receivedQty !== null) {
      receivedLinesCount += 1;
      if (line.isPartialGrn || (line.receivedQty > 0n && line.receivedQty < line.orderedQty)) {
        partialDeliveriesCount += 1;
      }
    }

    if (line.invoiceMatchOutcome !== null) {
      evaluatedInvoiceCount += 1;
      if (isDiscrepantMatchOutcome(line.invoiceMatchOutcome)) {
        discrepantInvoiceCount += 1;
      }
    }

    if (poTs?.valid && accTs?.valid) {
      cycleCount += 1;
      sumCycleHours += (BigInt(accTs.value.epochMs) - BigInt(poTs.value.epochMs)) / MS_PER_HOUR_BIGINT;
    }

    const isMatchedComparable = isEligibleComparableMatchedLine(line);

    if (isMatchedComparable) {
      comparablePricePairCount += 1;
      const poAmt = line.poComparableLineAmountPaisa!;
      const invAmt = line.invoiceLineAmountPaisa!;
      sumPoComparablePaisa += poAmt;
      sumInvComparablePaisa += invAmt;
      totalMatchedPaisa += invAmt;
      matchedPaisaBySupplier.set(
        line.supplierId,
        (matchedPaisaBySupplier.get(line.supplierId) ?? 0n) + invAmt,
      );

      const cmpKey = `${line.supplierId}::${line.productId}::${line.baseUnitId}::${line.currency}`;
      const existing = comparisonBuckets.get(cmpKey);
      if (existing) {
        existing.lineCount += 1;
        existing.poTotal += poAmt;
        existing.invTotal += invAmt;
      } else {
        comparisonBuckets.set(cmpKey, {
          supplierId: line.supplierId,
          productId: line.productId,
          baseUnitId: line.baseUnitId,
          currency: SUPPORTED_COST_CURRENCY,
          lineCount: 1,
          poTotal: poAmt,
          invTotal: invAmt,
        });
      }
    } else if (line.invoiceLineAmountPaisa !== null || line.poComparableLineAmountPaisa !== null) {
      incomparableExcludedCount += 1;
    }
  }

  const pStart = request.period.periodStartIso;
  const pEnd = request.period.periodEndIso;
  const kpis: ProcurementKpiResult[] = [];

  // KPI 1: PO_FULFILMENT_RATE
  kpis.push(
    !hasAnyHistory || countAcceptedPresent === 0 || sumOrderedQty === 0n
      ? makeKpiResult({
          kpiId: 'PO_FULFILMENT_RATE',
          locale,
          valueState: unavailableHistoryRecordIds.length > 0 ? 'UNAVAILABLE_MISSING_HISTORY' : 'INSUFFICIENT_EVIDENCE',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: activeLines.length === 0 ? 'UNAVAILABLE' : 'PARTIAL',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Missing history or zero approved ordered quantity.',
        })
      : makeKpiResult({
          kpiId: 'PO_FULFILMENT_RATE',
          locale,
          valueState: sumAcceptedQty === 0n ? 'EXPLICIT_ZERO' : staleRecordIds.length > 0 ? 'STALE_EVIDENCE' : 'COMPUTED',
          exactNumerator: sumAcceptedQty.toString(10),
          exactDenominator: sumOrderedQty.toString(10),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(sumAcceptedQty, sumOrderedQty),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Exact ratio of acceptedQty to orderedQty across active PO lines.',
        }),
  );

  // KPI 2: ACCEPTED_VS_ORDERED_QUANTITY
  const deltaQty = sumAcceptedQty - sumOrderedQty;
  kpis.push(
    !hasAnyHistory || countAcceptedPresent === 0
      ? makeKpiResult({
          kpiId: 'ACCEPTED_VS_ORDERED_QUANTITY',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Accepted vs ordered quantity unavailable due to missing history.',
        })
      : makeKpiResult({
          kpiId: 'ACCEPTED_VS_ORDERED_QUANTITY',
          locale,
          valueState: deltaQty === 0n ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: sumAcceptedQty.toString(10),
          exactDenominator: sumOrderedQty.toString(10),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(sumAcceptedQty, sumOrderedQty),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: `Exact scaled delta (accepted - ordered) = ${deltaQty.toString(10)}.`,
        }),
  );

  // KPI 3: SUPPLIER_DELIVERY_RELIABILITY
  kpis.push(
    !hasAnyHistory || committedCount === 0
      ? makeKpiResult({
          kpiId: 'SUPPLIER_DELIVERY_RELIABILITY',
          locale,
          valueState: unavailableHistoryRecordIds.length > 0 ? 'UNAVAILABLE_MISSING_HISTORY' : 'INSUFFICIENT_EVIDENCE',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'PARTIAL',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Insufficient committed deliveries with verified acceptance outcome.',
        })
      : makeKpiResult({
          kpiId: 'SUPPLIER_DELIVERY_RELIABILITY',
          locale,
          valueState: completeOnTimeCount === 0 ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: String(completeOnTimeCount),
          exactDenominator: String(committedCount),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(BigInt(completeOnTimeCount), BigInt(committedCount)),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Complete on-time deliveries over total committed deliveries (no SLA policy assumed).',
        }),
  );

  // KPI 4: ON_TIME_DELIVERY_RATE
  kpis.push(
    !hasAnyHistory || datedDeliveryCount === 0
      ? makeKpiResult({
          kpiId: 'ON_TIME_DELIVERY_RATE',
          locale,
          valueState: unavailableHistoryRecordIds.length > 0 ? 'UNAVAILABLE_MISSING_HISTORY' : 'INSUFFICIENT_EVIDENCE',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'PARTIAL',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Missing verified commitment or physical receipt timestamps.',
        })
      : makeKpiResult({
          kpiId: 'ON_TIME_DELIVERY_RATE',
          locale,
          valueState: onTimeReceiptCount === 0 ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: String(onTimeReceiptCount),
          exactDenominator: String(datedDeliveryCount),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(BigInt(onTimeReceiptCount), BigInt(datedDeliveryCount)),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'On-time receipts over dated deliveries (strict <= commitment, zero grace invented).',
        }),
  );

  // KPI 5: PARTIAL_DELIVERY_FREQUENCY
  kpis.push(
    !hasAnyHistory || receivedLinesCount === 0
      ? makeKpiResult({
          kpiId: 'PARTIAL_DELIVERY_FREQUENCY',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Receipt history unavailable to evaluate partial deliveries.',
        })
      : makeKpiResult({
          kpiId: 'PARTIAL_DELIVERY_FREQUENCY',
          locale,
          valueState: partialDeliveriesCount === 0 ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: String(partialDeliveriesCount),
          exactDenominator: String(receivedLinesCount),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(BigInt(partialDeliveriesCount), BigInt(receivedLinesCount)),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Partial GRN deliveries over total received PO lines.',
        }),
  );

  // KPI 6: REJECTION_DAMAGE_DISCREPANCY_RATE
  const rejDmgSum = globalInspection.sumRejectedQty + globalInspection.sumDamagedQty;
  kpis.push(
    !hasAnyHistory || globalInspection.completeLineCount === 0 || globalInspection.sumInspectedQty === 0n
      ? makeKpiResult({
          kpiId: 'REJECTION_DAMAGE_DISCREPANCY_RATE',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Complete inspection evidence (accepted, rejected, damaged) unavailable or zero inspected quantity.',
        })
      : makeKpiResult({
          kpiId: 'REJECTION_DAMAGE_DISCREPANCY_RATE',
          locale,
          valueState: rejDmgSum === 0n ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: rejDmgSum.toString(10),
          exactDenominator: globalInspection.sumInspectedQty.toString(10),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(rejDmgSum, globalInspection.sumInspectedQty),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: globalInspection.completeness,
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Rejected + damaged quantities over total inspected quantity across complete lines only.',
        }),
  );

  // KPI 7: INVOICE_MATCHING_DISCREPANCY_RATE
  kpis.push(
    !hasAnyHistory || evaluatedInvoiceCount === 0
      ? makeKpiResult({
          kpiId: 'INVOICE_MATCHING_DISCREPANCY_RATE',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'No P4.11 evaluated supplier invoices available.',
        })
      : makeKpiResult({
          kpiId: 'INVOICE_MATCHING_DISCREPANCY_RATE',
          locale,
          valueState: discrepantInvoiceCount === 0 ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: String(discrepantInvoiceCount),
          exactDenominator: String(evaluatedInvoiceCount),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(BigInt(discrepantInvoiceCount), BigInt(evaluatedInvoiceCount)),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Discrepant/disputed/duplicate-suspected invoices over total evaluated invoices.',
        }),
  );

  // KPI 8: COMPARABLE_PRICE_VARIANCE (Price-visibility gated!)
  const priceVarPaisa = sumInvComparablePaisa - sumPoComparablePaisa;
  kpis.push(
    !priceVisibility.priceFieldsVisible
      ? makeKpiResult({
          kpiId: 'COMPARABLE_PRICE_VARIANCE',
          locale,
          valueState: 'BLOCKED_UNAUTHORIZED',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: [],
          explanation: priceVisibility.reason,
        })
      : comparablePricePairCount === 0
      ? makeKpiResult({
          kpiId: 'COMPARABLE_PRICE_VARIANCE',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'No strictly comparable PKR matched PO/invoice pairs supplied.',
        })
      : makeKpiResult({
          kpiId: 'COMPARABLE_PRICE_VARIANCE',
          locale,
          valueState: priceVarPaisa === 0n ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: priceVarPaisa.toString(10),
          exactDenominator: sumPoComparablePaisa.toString(10),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(priceVarPaisa, sumPoComparablePaisa),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: incomparableExcludedCount > 0 ? 'PARTIAL' : 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Exact BigInt paisa variance across comparable PKR matched lines only.',
        }),
  );

  // KPI 9: PENDING_INSPECTION_ACCEPTANCE_QTY
  kpis.push(
    !hasAnyHistory || globalPending.completeLineCount === 0
      ? makeKpiResult({
          kpiId: 'PENDING_INSPECTION_ACCEPTANCE_QTY',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Complete pending inspection and acceptance evidence unavailable.',
        })
      : makeKpiResult({
          kpiId: 'PENDING_INSPECTION_ACCEPTANCE_QTY',
          locale,
          valueState: globalPending.sumPendingQty === 0n ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: globalPending.sumPendingQty.toString(10),
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
          completeness: globalPending.completeness,
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Total received units awaiting inspection or acceptance decision across complete paired lines only.',
        }),
  );

  // KPI 10: OUTSTANDING_SUPPLIER_CLAIMS
  const openClaimsCount = activeClaims.filter((c) => isOpenClaimStatus(c.status)).length;
  kpis.push(
    !request.claimsHistoryAvailable
      ? makeKpiResult({
          kpiId: 'OUTSTANDING_SUPPLIER_CLAIMS',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: 'UNKNOWN',
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: [],
          explanation: 'Supplier claims history marked unavailable (never coerced to 0).',
        })
      : makeKpiResult({
          kpiId: 'OUTSTANDING_SUPPLIER_CLAIMS',
          locale,
          valueState: openClaimsCount === 0 ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: String(openClaimsCount),
          exactDenominator: activeClaims.length > 0 ? String(activeClaims.length) : null,
          displayBasisPointsTrunc:
            activeClaims.length > 0
              ? computeDisplayBpsTrunc(BigInt(openClaimsCount), BigInt(activeClaims.length))
              : null,
          epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
          completeness: 'COMPLETE',
          freshness: 'FRESH',
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: activeClaims.map((c) => c.claimId),
          explanation: 'Open, disputed, or pending-response supplier claims.',
        }),
  );

  // KPI 11: PROCUREMENT_CYCLE_TIME
  kpis.push(
    !hasAnyHistory || cycleCount === 0
      ? makeKpiResult({
          kpiId: 'PROCUREMENT_CYCLE_TIME',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Missing verified poApprovedAtIso or acceptedAtIso timestamps.',
        })
      : makeKpiResult({
          kpiId: 'PROCUREMENT_CYCLE_TIME',
          locale,
          valueState: sumCycleHours === 0n ? 'EXPLICIT_ZERO' : 'COMPUTED',
          exactNumerator: sumCycleHours.toString(10),
          exactDenominator: String(cycleCount),
          displayBasisPointsTrunc: null,
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Total elapsed floor-hours from PO approval to acceptance over completed cycles.',
        }),
  );

  // KPI 12: SUPPLIER_CONCENTRATION_EXPOSURE (History + Price-visibility gated!)
  let maxSupplierAmt = 0n;
  for (const amt of matchedPaisaBySupplier.values()) {
    if (amt > maxSupplierAmt) maxSupplierAmt = amt;
  }
  kpis.push(
    !priceVisibility.priceFieldsVisible
      ? makeKpiResult({
          kpiId: 'SUPPLIER_CONCENTRATION_EXPOSURE',
          locale,
          valueState: 'BLOCKED_UNAUTHORIZED',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: [],
          explanation: priceVisibility.reason,
        })
      : !request.sufficientConcentrationHistory || totalMatchedPaisa === 0n
      ? makeKpiResult({
          kpiId: 'SUPPLIER_CONCENTRATION_EXPOSURE',
          locale,
          valueState: 'UNAVAILABLE_MISSING_HISTORY',
          exactNumerator: null,
          exactDenominator: null,
          displayBasisPointsTrunc: null,
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          completeness: 'UNAVAILABLE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Insufficient historical matched spend confirmed for supplier concentration.',
        })
      : makeKpiResult({
          kpiId: 'SUPPLIER_CONCENTRATION_EXPOSURE',
          locale,
          valueState: 'COMPUTED',
          exactNumerator: maxSupplierAmt.toString(10),
          exactDenominator: totalMatchedPaisa.toString(10),
          displayBasisPointsTrunc: computeDisplayBpsTrunc(maxSupplierAmt, totalMatchedPaisa),
          epistemicKind: 'DERIVED_SUMMARY',
          completeness: incomparableExcludedCount > 0 ? 'PARTIAL' : 'COMPLETE',
          freshness: globalFreshness,
          periodStartIso: pStart,
          periodEndIso: pEnd,
          sourceRefs: lineSourceRefs,
          explanation: 'Highest single-supplier matched PKR spend share (no concentration policy threshold assumed).',
        }),
  );

  // 9. Supplier Intelligence Summaries (Strict evidence-tier separation, ZERO auto-ranking)
  const supplierIds = [...new Set([...activeLines.map((l) => l.supplierId), ...activeClaims.map((c) => c.supplierId)])].sort(cmpAscii);
  const supplierSummaries: SupplierEvidenceSummary[] = supplierIds.map((supId) => {
    const sLines = activeLines.filter((l) => l.supplierId === supId);
    const sClaims = activeClaims.filter((c) => c.supplierId === supId);
    let dispCount = 0;
    let dispQty = 0n;
    let hasDispQty = false;
    let offerRefCount = 0;

    let rcvCount = 0;
    let rcvQty = 0n;
    let hasRcvQty = false;
    let onTime = 0;
    let late = 0;
    let partial = 0;
    let ltSamples = 0;
    let ltMin: bigint | null = null;
    let ltMax: bigint | null = null;

    let accCount = 0;
    let accQty = 0n;
    let hasAccQty = false;
    let rejQty = 0n;
    let hasRejQty = false;
    let dmgQty = 0n;
    let hasDmgQty = false;
    const supInspection = aggregateInspectionDisposition(sLines);
    const supPending = aggregatePendingEvidence(sLines);

    let invEval = 0;
    let invMatched = 0;
    let invDisc = 0;
    let invDup = 0;
    let matchedAmt = 0n;
    let poAmtForVar = 0n;
    let hasComparableAmt = false;

    for (const l of sLines) {
      if (l.offerRef !== null) offerRefCount += 1;
      if (l.dispatchedQty !== null) {
        dispCount += 1;
        dispQty += l.dispatchedQty;
        hasDispQty = true;
      }
      if (l.receivedQty !== null) {
        rcvCount += 1;
        rcvQty += l.receivedQty;
        hasRcvQty = true;
        if (l.isPartialGrn || (l.receivedQty > 0n && l.receivedQty < l.orderedQty)) partial += 1;
      }
      const comTs = l.committedDeliveryAtIso ? parseStrictIsoTimestamp(l.committedDeliveryAtIso) : null;
      const rcvTs = l.physicalReceivedAtIso ? parseStrictIsoTimestamp(l.physicalReceivedAtIso) : null;
      const poTs = l.poApprovedAtIso ? parseStrictIsoTimestamp(l.poApprovedAtIso) : null;
      if (comTs?.valid && rcvTs?.valid) {
        if (rcvTs.value.epochMs <= comTs.value.epochMs) onTime += 1;
        else late += 1;
      }
      if (poTs?.valid && rcvTs?.valid && rcvTs.value.epochMs >= poTs.value.epochMs) {
        const hrs = (BigInt(rcvTs.value.epochMs) - BigInt(poTs.value.epochMs)) / MS_PER_HOUR_BIGINT;
        ltSamples += 1;
        ltMin = ltMin === null || hrs < ltMin ? hrs : ltMin;
        ltMax = ltMax === null || hrs > ltMax ? hrs : ltMax;
      }
      if (l.acceptedQty !== null) {
        accCount += 1;
        accQty += l.acceptedQty;
        hasAccQty = true;
      }
      if (l.rejectedQty !== null) {
        rejQty += l.rejectedQty;
        hasRejQty = true;
      }
      if (l.damagedQty !== null) {
        dmgQty += l.damagedQty;
        hasDmgQty = true;
      }
      if (l.invoiceMatchOutcome !== null) {
        invEval += 1;
        if (l.invoiceMatchOutcome === 'MATCHED') invMatched += 1;
        if (l.invoiceMatchOutcome === 'DUPLICATE_SUSPECTED') invDup += 1;
        if (isDiscrepantMatchOutcome(l.invoiceMatchOutcome)) invDisc += 1;
      }
      if (isEligibleComparableMatchedLine(l)) {
        hasComparableAmt = true;
        matchedAmt += l.invoiceLineAmountPaisa;
        poAmtForVar += l.poComparableLineAmountPaisa;
      }
    }

    return Object.freeze({
      supplierId: supId,
      declaredEvidence: Object.freeze({
        lineCount: sLines.length,
        dispatchedLineCount: dispCount,
        totalDispatchedQty: hasDispQty ? dispQty.toString(10) : null,
        comparableOfferRefCount: offerRefCount,
      }),
      observedEvidence: Object.freeze({
        receivedLineCount: rcvCount,
        totalReceivedQty: hasRcvQty ? rcvQty.toString(10) : null,
        onTimeReceiptCount: onTime,
        lateReceiptCount: late,
        partialDeliveryCount: partial,
        leadTimeSampleCount: ltSamples,
        leadTimeMinHours: ltMin !== null ? ltMin.toString(10) : null,
        leadTimeMaxHours: ltMax !== null ? ltMax.toString(10) : null,
      }),
      acceptedEvidence: Object.freeze({
        acceptedLineCount: accCount,
        totalAcceptedQty: hasAccQty ? accQty.toString(10) : null,
        totalRejectedQty: hasRejQty ? rejQty.toString(10) : null,
        totalDamagedQty: hasDmgQty ? dmgQty.toString(10) : null,
        inspectionEvidenceCompleteness: supInspection.completeness,
        pendingInspectionAcceptanceQty:
          supPending.completeLineCount > 0 ? supPending.sumPendingQty.toString(10) : null,
        pendingEvidenceCompleteness: supPending.completeness,
      }),
      financiallyMatchedEvidence: Object.freeze({
        evaluatedInvoiceCount: invEval,
        matchedCount: invMatched,
        discrepancyCount: invDisc,
        duplicateSuspectedCount: invDup,
        priceVisibility: priceVisibility.status,
        comparableMatchedAmountPaisa:
          priceVisibility.priceFieldsVisible && hasComparableAmt ? matchedAmt.toString(10) : null,
        comparablePriceVariancePaisa:
          priceVisibility.priceFieldsVisible && hasComparableAmt ? (matchedAmt - poAmtForVar).toString(10) : null,
      }),
      claimsSummary: Object.freeze({
        claimsHistoryAvailable: request.claimsHistoryAvailable,
        openOrDisputedClaimCount: request.claimsHistoryAvailable
          ? sClaims.filter((c) => isOpenClaimStatus(c.status)).length
          : null,
        resolvedClaimCount: request.claimsHistoryAvailable
          ? sClaims.filter((c) => !isOpenClaimStatus(c.status)).length
          : null,
      }),
      isAutomaticRanking: false,
      isAutomaticSupplierSelection: false,
      rankingPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    });
  });

  // 10. Sort alerts deterministically (severity -> code -> alertId)
  const sortedAlerts = [...alerts].sort((a, b) => {
    const sCmp = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sCmp !== 0) return sCmp;
    const cCmp = cmpAscii(a.code, b.code);
    if (cCmp !== 0) return cCmp;
    return cmpAscii(a.alertId, b.alertId);
  });

  // 11. Comparable-only supplier comparison rows
  const comparableSupplierComparisons: ComparableSupplierComparisonRow[] = [...comparisonBuckets.entries()]
    .sort(([a], [b]) => cmpAscii(a, b))
    .map(([, b]) =>
      Object.freeze({
        supplierId: b.supplierId,
        productId: b.productId,
        baseUnitId: b.baseUnitId,
        currency: b.currency,
        comparableLineCount: b.lineCount,
        priceVisibility: priceVisibility.status,
        poComparableTotalPaisa: priceVisibility.priceFieldsVisible ? b.poTotal.toString(10) : null,
        invoiceMatchedTotalPaisa: priceVisibility.priceFieldsVisible ? b.invTotal.toString(10) : null,
        variancePaisa: priceVisibility.priceFieldsVisible ? (b.invTotal - b.poTotal).toString(10) : null,
        isRankedOrSelected: false,
      }),
    );

  // 12. Decision-support summary with explicit epistemic separation
  const costCompleteness = {
    eligibleCount: activeLines.filter((l) => l.costBridgeOutcome === 'ELIGIBLE_FOR_P39_EVIDENCE_ONLY').length,
    partialOrExcludedCount: activeLines.filter(
      (l) => l.costBridgeOutcome === 'PARTIALLY_ELIGIBLE_WITH_EXCLUSIONS' || l.costBridgeOutcome === 'BLOCKED_EXCLUDED_EVIDENCE',
    ).length,
    unresolvedPolicyCount: activeLines.filter(
      (l) => l.hasUnresolvedCostPolicy || l.costBridgeOutcome === 'UNRESOLVED_POLICY_REQUIRED',
    ).length,
    unavailableHistoryCount: activeLines.filter((l) => l.costBridgeOutcome === 'UNAVAILABLE_HISTORY').length,
    missingBridgeEvidenceCount: activeLines.filter((l) => l.costBridgeOutcome === null).length,
  };

  const verifiedFacts: string[] = [
    `Active non-superseded evidence lines evaluated: ${activeLines.length}`,
    `Superseded records excluded from KPIs: ${supersededRecordIds.length}`,
    `Authorized warehouse scope enforced via explicit WarehouseAccessGrant (MW-GAP-10).`,
  ];
  const derivedCalculations: string[] = [
    `All 12 KPIs computed using exact BigInt integer arithmetic (zero floating-point).`,
    `Comparable supplier comparison rows produced: ${comparableSupplierComparisons.length} (excluded incomparable: ${incomparableExcludedCount}).`,
  ];
  const assumptions: string[] = [
    'On-time delivery applies strict physicalReceivedAtIso <= committedDeliveryAtIso (no grace window assumed).',
    'Duplicate invoice detection is strictly LOCAL_CALLER_SUPPLIED_ONLY.',
    'rolePermissionMatrixVerified remains false; price visibility uses provisional INVOICE_READ evaluation.',
  ];
  const unavailableEvidence: string[] = [];
  if (!request.claimsHistoryAvailable) {
    unavailableEvidence.push('Supplier claims history unavailable.');
  }
  if (unavailableHistoryRecordIds.length > 0) {
    unavailableEvidence.push(`History unavailable on ${unavailableHistoryRecordIds.length} evidence line(s).`);
  }
  if (!request.sufficientConcentrationHistory) {
    unavailableEvidence.push('Historical spend baseline insufficient for supplier concentration KPI.');
  }
  if (!priceVisibility.priceFieldsVisible) {
    unavailableEvidence.push(`Sensitive price/cost metrics redacted: ${priceVisibility.status}.`);
  }
  if (staleRecordIds.length > 0) {
    unavailableEvidence.push(`Stale evidence detected on ${staleRecordIds.length} line(s).`);
  }
  if (contradictoryRecordIds.length > 0) {
    unavailableEvidence.push(`Contradictory records detected: ${contradictoryRecordIds.length}.`);
  }

  const decisionSupport: ProcurementDecisionSupportSummary = Object.freeze({
    summaryId: asProcurementDecisionSummaryId(`ds-${request.reportId}`),
    pipelineVisibility: Object.freeze({
      activePoLineCount: activeLines.length,
      dispatchedLineCount: activeLines.filter((l) => l.dispatchedQty !== null).length,
      receivedLineCount: activeLines.filter((l) => l.receivedQty !== null).length,
      pendingInspectionLineCount: activeLines.filter(
        (l) => (l.pendingInspectionQty ?? 0n) + (l.pendingAcceptanceQty ?? 0n) > 0n,
      ).length,
      acceptedLineCount: activeLines.filter((l) => l.acceptedQty !== null).length,
      invoiceMatchedLineCount: activeLines.filter((l) => l.invoiceMatchOutcome === 'MATCHED').length,
      costBridgedLineCount: activeLines.filter((l) => l.costBridgeOutcome !== null).length,
    }),
    comparableSupplierComparisons: Object.freeze(comparableSupplierComparisons),
    incomparableExcludedCount,
    prioritizedAlertIds: Object.freeze(sortedAlerts.map((a) => a.alertId)),
    costEvidenceCompleteness: Object.freeze(costCompleteness),
    pendingOwnerDecisions: PROCUREMENT_INTELLIGENCE_INHERITED_OWNER_DECISIONS,
    verifiedFacts: Object.freeze(verifiedFacts),
    derivedCalculations: Object.freeze(derivedCalculations),
    assumptions: Object.freeze(assumptions),
    unavailableEvidence: Object.freeze(unavailableEvidence),
    generatesAutonomousCommitment: false,
  });

  const report: ProcurementIntelligenceReport = deepFreeze({
    reportId: request.reportId,
    contractVersion: PROCUREMENT_INTELLIGENCE_CONTRACT_VERSION,
    tenantId: trustedTenantId,
    locale,
    dir,
    period: request.period,
    priceVisibility,
    kpis,
    supplierSummaries,
    alerts: sortedAlerts,
    decisionSupport,
    openBlockers: PROCUREMENT_INTELLIGENCE_OPEN_BLOCKERS,
    nonClaims: PROCUREMENT_INTELLIGENCE_NON_CLAIMS,
    duplicateCheckScope: 'LOCAL_CALLER_SUPPLIED_ONLY',
    isGloballyAuthoritativeDuplicateCheck: false,
    isReadOnlyAdvisoryOnly: true,
    rolePermissionMatrixVerified: false,
  });

  const hasWarnings =
    findings.some((f) => f.severity === 'warning') ||
    !priceVisibility.priceFieldsVisible ||
    unavailableHistoryRecordIds.length > 0 ||
    staleRecordIds.length > 0;

  return makeResult(hasWarnings ? 'PARTIAL_WITH_WARNINGS' : 'VALID_ADVISORY_ONLY', report, findings);
}
