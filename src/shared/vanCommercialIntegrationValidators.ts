/**
 * P9.10 — Pure, Fail-Closed Pricing, Schemes & Credit Integration Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vanCommercialIntegrationContracts.ts`:
 * - Hostile-input scanner (`Reflect.ownKeys`, `FORBIDDEN_PROTOTYPE_KEYS`, accessors,
 *   symbols, circular refs, depth/node caps, client commercial bypass keys).
 * - Strict tenant, session, customer, product, unit-dimension, and currency checks.
 * - Cross-session evidence reuse detection via `priorEvidenceBindings`.
 * - Pure UTC epoch-seconds math for quotation/scheme/credit freshness & expiry
 *   (zero `Date.now` / `new Date`).
 * - Exact `BigInt` scaled quantity and integer paisa checks (zero float arithmetic).
 * - P6 remains the sole authority for pricing, schemes, discounts, credit, and orders.
 * - `READY_FOR_P6_REVALIDATION` NEVER means approved order, authorized credit, or posted tx.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { UnitDimension } from './catalogueTaxonomy.ts';
import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { CreditDecisionOutcome } from './salesCreditEngine.ts';
import {
  CAPACITY_DIMENSION_TO_UNIT_DIMENSION,
  type CapacityDimension,
} from './vanLoadPlanningContracts.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  MAX_COMMERCIAL_EVIDENCE_AGE_MINUTES_CAP,
  MAX_COMMERCIAL_LINES,
  MAX_COMMERCIAL_REASON_LENGTH,
  MAX_COMMERCIAL_SCHEMES_PER_LINE,
  VAN_COMMERCIAL_INTEGRATION_VERSION,
  VanCommercialIntegrationErrorCode,
  type CommercialAuthorityAvailability,
  type CommercialDomainCheckStatus,
  type CommercialIntegrationIdempotencyRecord,
  type CreditRestrictionStatus,
  type SchemeIntegrationOutcome,
  type UnifiedCommercialAssessmentStatus,
} from './vanCommercialIntegrationContracts.ts';

// ---------------------------------------------------------------------------
// Public Result, Context & Evaluation Shapes
// ---------------------------------------------------------------------------

export interface CommercialIntegrationFinding {
  readonly code: VanCommercialIntegrationErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type CommercialValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly CommercialIntegrationFinding[] };

export type CommercialIdempotencyOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay_match'; readonly existing: CommercialIntegrationIdempotencyRecord }
  | { readonly kind: 'conflict'; readonly finding: CommercialIntegrationFinding };

export interface CommercialIntegrationValidationContext {
  readonly expectedTenantId: string;
  readonly expectedSessionId: string;
  readonly currentAsOfUtc: string;
  readonly currentAsOfDateIso: string;
  readonly maxPricingAgeMinutes: number;
  readonly maxSchemeAgeMinutes: number;
  readonly maxCreditAgeMinutes: number;
  readonly hasP6AuthorityContext: boolean;
  readonly allowSimulationPricing?: boolean;
  readonly allowSimulationCredit?: boolean;
  readonly allowDiscountOverrideWithApproval?: boolean;
  readonly ratifiedStackingPolicy?: boolean;
  readonly knownProductIds?: ReadonlySet<string>;
  readonly knownUnitIds?: ReadonlySet<string>;
  /** Maps evidence ID (priceSnapshotId / schemeEligibilityId / creditAssessmentRefId) -> owning sessionId. */
  readonly priorEvidenceBindings?: ReadonlyMap<string, string>;
  readonly requireAvailableAuthorities?: readonly (keyof CommercialAuthorityAvailability)[];
  readonly authorities?: Partial<CommercialAuthorityAvailability>;
}

export interface UnifiedCommercialAssessmentResult {
  readonly assessmentId: string;
  readonly tenantId: string;
  readonly sessionId: string;
  readonly status: UnifiedCommercialAssessmentStatus;
  readonly pricingStatus: CommercialDomainCheckStatus;
  readonly schemeStatus: CommercialDomainCheckStatus;
  readonly creditStatus: CommercialDomainCheckStatus;
  readonly customerStatus: CommercialDomainCheckStatus;
  readonly blockingIssues: readonly CommercialIntegrationFinding[];
  readonly warnings: readonly CommercialIntegrationFinding[];
  readonly isReadyForP6Revalidation: boolean;
  readonly isApprovedOrder: false;
  readonly authorizesPricing: false;
  readonly authorizesDiscount: false;
  readonly authorizesCredit: false;
  readonly postsTransaction: false;
  readonly allocatesStock: false;
  readonly postsFinancials: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// Constants & Closed Sets
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 25_000;

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'approvecredit',
  'overrideblockedcustomer',
  'overridediscount',
  'calculateprice',
  'authorizep6order',
  'createorder',
  'postorder',
  'postkhata',
  'postpayment',
  'postfinancials',
  'allocatestock',
  'reservestock',
  'enablewarehouseposting',
  'skipp6revalidation',
  'forceapproved',
  'serververified',
  'trustedclient',
]);

const UNIT_DIMENSIONS: ReadonlySet<UnitDimension> = new Set([
  'count',
  'mass',
  'volume',
  'length',
  'area',
] as unknown as UnitDimension[]);

const ADAPTER_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);

const SCHEME_OUTCOMES: ReadonlySet<SchemeIntegrationOutcome> = new Set([
  'eligible',
  'ineligible',
  'conflicting',
  'superseded',
  'pending_policy',
  'unavailable',
]);

const CREDIT_OUTCOMES: ReadonlySet<CreditDecisionOutcome> = new Set([
  'BLOCKED_UNRESOLVED_POLICY',
  'INVALID_OR_INCOMPLETE_EVIDENCE',
  'REJECTED_PARTY_OR_CUSTOMER_HOLD',
  'REJECTED_LIMIT_EXCEEDED',
  'APPROVED_WITHIN_LIMIT_SIMULATION',
  'APPROVED_OVERRIDE_SIMULATION',
]);

const APPROVED_CREDIT_OUTCOMES: ReadonlySet<CreditDecisionOutcome> = new Set([
  'APPROVED_WITHIN_LIMIT_SIMULATION',
  'APPROVED_OVERRIDE_SIMULATION',
]);

const RESTRICTION_STATUSES: ReadonlySet<CreditRestrictionStatus> = new Set([
  'none',
  'hold',
  'blocked',
  'pending_review',
  'unknown',
]);

// ---------------------------------------------------------------------------
// Pure Helpers (Zero Date API, Zero Float Arithmetic)
// ---------------------------------------------------------------------------

function addFinding(
  findings: CommercialIntegrationFinding[],
  code: VanCommercialIntegrationErrorCode,
  severity: 'blocking' | 'warning',
  path: string,
  message: string,
): void {
  findings.push({ code, severity, path, message });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isoDateToJulianDay(iso: string): number {
  const y = Number.parseInt(iso.slice(0, 4), 10);
  const m = Number.parseInt(iso.slice(5, 7), 10);
  const d = Number.parseInt(iso.slice(8, 10), 10);
  const a = Math.trunc((14 - m) / 12);
  const yr = y + 4800 - a;
  const mo = m + 12 * a - 3;
  return (
    d +
    Math.trunc((153 * mo + 2) / 5) +
    365 * yr +
    Math.trunc(yr / 4) -
    Math.trunc(yr / 100) +
    Math.trunc(yr / 400) -
    32045
  );
}

function isoUtcToEpochSeconds(iso: string): number {
  const day = isoDateToJulianDay(iso.slice(0, 10)) - 2_440_588;
  const hh = Number.parseInt(iso.slice(11, 13), 10);
  const mm = Number.parseInt(iso.slice(14, 16), 10);
  const ss = Number.parseInt(iso.slice(17, 19), 10);
  return day * 86_400 + hh * 3_600 + mm * 60 + ss;
}

function compareIsoUtc(a: string, b: string): number {
  const sa = isoUtcToEpochSeconds(a);
  const sb = isoUtcToEpochSeconds(b);
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  const fa = a.length > 20 ? a.slice(20, -1).padEnd(9, '0') : '000000000';
  const fb = b.length > 20 ? b.slice(20, -1).padEnd(9, '0') : '000000000';
  if (fa < fb) return -1;
  if (fa > fb) return 1;
  return 0;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: CommercialIntegrationFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, VanCommercialIntegrationErrorCode.HostileInput, 'blocking', path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VanCommercialIntegrationErrorCode.PayloadOversized, 'blocking', path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanCommercialIntegrationErrorCode.PayloadOversized, 'blocking', path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VanCommercialIntegrationErrorCode.HostileInput, 'blocking', path, 'Circular reference rejected.');
      return false;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (!walk(value[i], `${path}[${i}]`, depth + 1)) return false;
      }
      return true;
    }
    if (!isPlainRecord(value)) {
      addFinding(findings, VanCommercialIntegrationErrorCode.HostileInput, 'blocking', path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, VanCommercialIntegrationErrorCode.HostileInput, 'blocking', path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanCommercialIntegrationErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Forbidden prototype key "${key}".`);
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, VanCommercialIntegrationErrorCode.ClientAuthClaimForbidden, 'blocking', `${path}.${key}`, `Client bypass key "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, VanCommercialIntegrationErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Accessor "${key}" rejected.`);
        return false;
      }
      if (!walk(value[key], `${path}.${key}`, depth + 1)) return false;
    }
    return true;
  };

  return walk(root, rootPath, 0);
}

function checkStrictId(
  value: unknown,
  path: string,
  findings: CommercialIntegrationFinding[],
  nullable = false,
  code: VanCommercialIntegrationErrorCode = VanCommercialIntegrationErrorCode.InvalidIdentifier,
): string | null {
  if (value === null && nullable) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    CONTROL_CHAR_RE.test(value) ||
    !STRICT_ID_RE.test(value)
  ) {
    addFinding(findings, code, 'blocking', path, 'Expected strict non-empty ASCII identifier.');
    return null;
  }
  return value;
}

function checkTenantId(
  value: unknown,
  expectedTenantId: string,
  path: string,
  findings: CommercialIntegrationFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, VanCommercialIntegrationErrorCode.CrossTenantReference, 'blocking', path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkEvidenceSessionBinding(
  evidenceId: string | null,
  sessionId: unknown,
  path: string,
  ctx: CommercialIntegrationValidationContext,
  findings: CommercialIntegrationFinding[],
): void {
  if (sessionId !== ctx.expectedSessionId) {
    addFinding(findings, VanCommercialIntegrationErrorCode.CrossSessionEvidenceReuse, 'blocking', `${path}.sessionId`, `Evidence sessionId does not match expected session "${ctx.expectedSessionId}".`);
  }
  if (evidenceId !== null && ctx.priorEvidenceBindings) {
    const owner = ctx.priorEvidenceBindings.get(evidenceId);
    if (owner !== undefined && owner !== ctx.expectedSessionId) {
      addFinding(findings, VanCommercialIntegrationErrorCode.CrossSessionEvidenceReuse, 'blocking', path, `Evidence "${evidenceId}" is already bound to session "${owner}".`);
    }
  }
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: CommercialIntegrationFinding[],
): string | null {
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VanCommercialIntegrationErrorCode.InvalidTimestamp, 'blocking', path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkText(
  value: unknown,
  path: string,
  findings: CommercialIntegrationFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_COMMERCIAL_REASON_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, VanCommercialIntegrationErrorCode.MalformedInput, 'blocking', path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, VanCommercialIntegrationErrorCode.PayloadOversized, 'blocking', path, `Text exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, VanCommercialIntegrationErrorCode.MalformedInput, 'blocking', path, `Text must be at least ${minLen} chars.`);
    return null;
  }
  return value;
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: CommercialIntegrationFinding[],
  code: VanCommercialIntegrationErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, 'blocking', path, message);
}

function checkBigIntAmount(
  value: unknown,
  path: string,
  findings: CommercialIntegrationFinding[],
  opts: { readonly strictlyPositive: boolean; readonly nullable?: boolean; readonly code: VanCommercialIntegrationErrorCode },
): bigint | null {
  if (value === null && opts.nullable) return null;
  if (typeof value !== 'bigint') {
    addFinding(findings, opts.code, 'blocking', path, 'Expected exact BigInt value (never float).');
    return null;
  }
  if (opts.strictlyPositive ? value <= 0n : value < 0n) {
    addFinding(findings, opts.code, 'blocking', path, opts.strictlyPositive ? 'Value must be > 0n.' : 'Value must be >= 0n.');
    return null;
  }
  return value;
}

function checkFreshnessWindow(
  capturedUtc: string | null,
  validUntilUtc: string | null,
  maxAgeMinutes: number,
  currentAsOfUtc: string,
  path: string,
  findings: CommercialIntegrationFinding[],
  expiredCode: VanCommercialIntegrationErrorCode,
  staleCode: VanCommercialIntegrationErrorCode,
): void {
  if (capturedUtc === null || validUntilUtc === null) return;
  if (compareIsoUtc(capturedUtc, validUntilUtc) >= 0) {
    addFinding(findings, VanCommercialIntegrationErrorCode.InvalidValidityWindow, 'blocking', `${path}.validUntilUtc`, 'validUntilUtc must follow capturedAtUtc.');
    return;
  }
  if (!isValidIsoUtcTimestamp(currentAsOfUtc)) return;
  if (compareIsoUtc(currentAsOfUtc, validUntilUtc) > 0) {
    addFinding(findings, expiredCode, 'blocking', `${path}.validUntilUtc`, 'Evidence validity window has expired.');
  }
  const ageSec = isoUtcToEpochSeconds(currentAsOfUtc) - isoUtcToEpochSeconds(capturedUtc);
  if (ageSec < 0) {
    addFinding(findings, VanCommercialIntegrationErrorCode.InvalidValidityWindow, 'blocking', `${path}.capturedAtUtc`, 'capturedAtUtc cannot be in the future.');
    return;
  }
  if (Number.isSafeInteger(maxAgeMinutes) && maxAgeMinutes > 0 && maxAgeMinutes <= MAX_COMMERCIAL_EVIDENCE_AGE_MINUTES_CAP) {
    if (ageSec > maxAgeMinutes * 60) {
      addFinding(findings, staleCode, 'blocking', `${path}.capturedAtUtc`, `Evidence exceeds max age (${maxAgeMinutes} min).`);
    }
  } else {
    addFinding(findings, VanCommercialIntegrationErrorCode.MissingAuthorityContext, 'blocking', `${path}.maxAgeMinutes`, 'Invalid max age configuration.');
  }
}

// ---------------------------------------------------------------------------
// Public Authority & Idempotency Helpers
// ---------------------------------------------------------------------------

export function assertCommercialAuthorityAvailable(
  authority: keyof CommercialAuthorityAvailability,
  ctx: CommercialIntegrationValidationContext,
): CommercialValidationResult<keyof CommercialAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: VanCommercialIntegrationErrorCode.AuthorityUnavailable,
          severity: 'blocking' as const,
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

export function evaluateCommercialIntegrationIdempotency(
  incoming: CommercialIntegrationIdempotencyRecord,
  priorRecords: readonly CommercialIntegrationIdempotencyRecord[],
): CommercialIdempotencyOutcome {
  for (const prior of priorRecords) {
    if (prior.tenantId !== incoming.tenantId) continue;
    const sameKey = prior.idempotencyKey === incoming.idempotencyKey;
    const sameOp = prior.operationId === incoming.operationId;
    if (!sameKey && !sameOp) continue;
    if (sameKey && sameOp && prior.requestDigestSha256 === incoming.requestDigestSha256) {
      return { kind: 'replay_match', existing: prior };
    }
    return {
      kind: 'conflict',
      finding: {
        code: sameKey
          ? VanCommercialIntegrationErrorCode.IdempotencyPayloadConflict
          : VanCommercialIntegrationErrorCode.DuplicateOperationId,
        severity: 'blocking' as const,
        path: sameKey ? 'idempotencyKey' : 'operationId',
        message: sameKey
          ? `Idempotency key "${incoming.idempotencyKey}" replayed with mismatched payload.`
          : `Duplicate operationId "${incoming.operationId}" rejected.`,
      },
    };
  }
  return { kind: 'fresh' };
}

// ---------------------------------------------------------------------------
// Unified Commercial Assessment Engine (Pure, Fail-Closed)
// ---------------------------------------------------------------------------

export function evaluateUnifiedCommercialAssessment(
  raw: unknown,
  ctx: CommercialIntegrationValidationContext,
): UnifiedCommercialAssessmentResult {
  const findings: CommercialIntegrationFinding[] = [];
  const rawId = isPlainRecord(raw) && typeof raw.assessmentId === 'string' ? raw.assessmentId : 'invalid-assessment';

  const buildBlocked = (
    status: UnifiedCommercialAssessmentStatus,
    pricingStatus: CommercialDomainCheckStatus,
    schemeStatus: CommercialDomainCheckStatus,
    creditStatus: CommercialDomainCheckStatus,
    customerStatus: CommercialDomainCheckStatus,
  ): UnifiedCommercialAssessmentResult => {
    const blocking = findings.filter((f) => f.severity === 'blocking');
    const warnings = findings.filter((f) => f.severity === 'warning');
    return Object.freeze({
      assessmentId: rawId,
      tenantId: ctx.expectedTenantId,
      sessionId: ctx.expectedSessionId,
      status,
      pricingStatus,
      schemeStatus,
      creditStatus,
      customerStatus,
      blockingIssues: Object.freeze(blocking),
      warnings: Object.freeze(warnings),
      isReadyForP6Revalidation: status === 'READY_FOR_P6_REVALIDATION' && blocking.length === 0,
      isApprovedOrder: false,
      authorizesPricing: false,
      authorizesDiscount: false,
      authorizesCredit: false,
      postsTransaction: false,
      allocatesStock: false,
      postsFinancials: false,
      warehousePostingEnabled: false,
    });
  };

  if (!scanHostileInput(raw, 'assessment', findings)) {
    return buildBlocked('BLOCKED', 'not_assessed', 'not_assessed', 'not_assessed', 'not_assessed');
  }

  // Required authorities check
  let authorityUnavailable = false;
  if (ctx.requireAvailableAuthorities) {
    for (const key of ctx.requireAvailableAuthorities) {
      const state = ctx.authorities?.[key] ?? 'unavailable';
      if (state !== 'available') {
        authorityUnavailable = true;
        addFinding(findings, VanCommercialIntegrationErrorCode.AuthorityUnavailable, 'blocking', `authorities.${key}`, `Required authority "${key}" is "${state}".`);
      }
    }
  }
  if (!ctx.hasP6AuthorityContext) {
    addFinding(findings, VanCommercialIntegrationErrorCode.MissingAuthorityContext, 'blocking', 'context.hasP6AuthorityContext', 'P6 authority context is required; failing closed.');
  }

  const a = raw as Record<string, unknown>;
  if (a.contractVersion !== VAN_COMMERCIAL_INTEGRATION_VERSION) {
    addFinding(findings, VanCommercialIntegrationErrorCode.MalformedInput, 'blocking', 'assessment.contractVersion', `Expected "${VAN_COMMERCIAL_INTEGRATION_VERSION}".`);
  }
  checkStrictId(a.assessmentId, 'assessment.assessmentId', findings);
  checkTenantId(a.tenantId, ctx.expectedTenantId, 'assessment.tenantId', findings);
  if (a.sessionId !== ctx.expectedSessionId) {
    addFinding(findings, VanCommercialIntegrationErrorCode.CrossSessionEvidenceReuse, 'blocking', 'assessment.sessionId', `Expected session "${ctx.expectedSessionId}".`);
  }
  checkStrictId(a.interactionId, 'assessment.interactionId', findings);
  checkStrictId(a.orderIntentId, 'assessment.orderIntentId', findings);

  let customerFailed = false;
  const partyId = checkStrictId(a.partyId, 'assessment.partyId', findings, false, VanCommercialIntegrationErrorCode.CustomerMismatch);
  const customerId = checkStrictId(a.customerId, 'assessment.customerId', findings, false, VanCommercialIntegrationErrorCode.CustomerMismatch);
  const outletId = checkStrictId(a.outletId, 'assessment.outletId', findings, false, VanCommercialIntegrationErrorCode.CustomerMismatch);
  if (a.customerVerificationState !== 'verified_p5_ref') {
    customerFailed = true;
    addFinding(findings, VanCommercialIntegrationErrorCode.CustomerIdentityUnverified, 'blocking', 'assessment.customerVerificationState', 'Customer must carry verified_p5_ref.');
  }

  if (a.saleMode !== 'cash' && a.saleMode !== 'credit') {
    addFinding(findings, VanCommercialIntegrationErrorCode.MalformedInput, 'blocking', 'assessment.saleMode', 'saleMode must be "cash" or "credit".');
  }
  if (a.currency !== SUPPORTED_COST_CURRENCY) {
    addFinding(findings, VanCommercialIntegrationErrorCode.InvalidCurrency, 'blocking', 'assessment.currency', `Only "${SUPPORTED_COST_CURRENCY}" is currently supported.`);
  }
  if (!isValidIsoDateOnly(a.effectiveDateIso)) {
    addFinding(findings, VanCommercialIntegrationErrorCode.InvalidDate, 'blocking', 'assessment.effectiveDateIso', 'Expected strict YYYY-MM-DD effectiveDateIso.');
  }
  if (typeof a.version !== 'number' || !Number.isSafeInteger(a.version) || a.version < 1) {
    addFinding(findings, VanCommercialIntegrationErrorCode.MalformedInput, 'blocking', 'assessment.version', 'Expected safe integer >= 1.');
  }

  checkLiteralFlag(a.createsAuthoritativeOrder, false, 'assessment.createsAuthoritativeOrder', findings, VanCommercialIntegrationErrorCode.OrderAuthorityForbidden, 'P9.10 cannot create authoritative P6 orders.');
  checkLiteralFlag(a.allocatesOrReservesStock, false, 'assessment.allocatesOrReservesStock', findings, VanCommercialIntegrationErrorCode.StockAuthorityForbidden, 'P9.10 cannot allocate or reserve stock.');
  checkLiteralFlag(a.postsPaymentOrFinancials, false, 'assessment.postsPaymentOrFinancials', findings, VanCommercialIntegrationErrorCode.FinancialPostingForbidden, 'P9.10 cannot post payments or financials.');
  checkLiteralFlag(a.enablesWarehousePosting, false, 'assessment.enablesWarehousePosting', findings, VanCommercialIntegrationErrorCode.StockAuthorityForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(a.providesConcurrencySafety, false, 'assessment.providesConcurrencySafety', findings, VanCommercialIntegrationErrorCode.NonClaimBoundaryViolation, 'Pure contract provides no concurrency safety.');

  // Lines: Pricing & Schemes
  let pricingStatus: CommercialDomainCheckStatus = 'ok';
  let schemeStatus: CommercialDomainCheckStatus = 'ok';
  if (!Array.isArray(a.lines) || a.lines.length === 0) {
    pricingStatus = 'incomplete';
    schemeStatus = 'incomplete';
    addFinding(findings, VanCommercialIntegrationErrorCode.MissingPricingEvidence, 'blocking', 'assessment.lines', 'At least 1 commercial line is required.');
  } else if (a.lines.length > MAX_COMMERCIAL_LINES) {
    pricingStatus = 'blocked';
    addFinding(findings, VanCommercialIntegrationErrorCode.PayloadOversized, 'blocking', 'assessment.lines', `lines exceeds max (${MAX_COMMERCIAL_LINES}).`);
  } else {
    for (let i = 0; i < a.lines.length; i += 1) {
      const lp = `assessment.lines[${i}]`;
      const ln: unknown = a.lines[i];
      if (!isPlainRecord(ln)) {
        pricingStatus = 'blocked';
        addFinding(findings, VanCommercialIntegrationErrorCode.MalformedInput, 'blocking', lp, 'Line must be a plain object.');
        continue;
      }
      checkStrictId(ln.cartLineId, `${lp}.cartLineId`, findings);
      const productId = checkStrictId(ln.productId, `${lp}.productId`, findings, false, VanCommercialIntegrationErrorCode.InvalidProduct);
      if (productId !== null && ctx.knownProductIds && !ctx.knownProductIds.has(productId)) {
        pricingStatus = 'blocked';
        addFinding(findings, VanCommercialIntegrationErrorCode.InvalidProduct, 'blocking', `${lp}.productId`, `Unknown product "${productId}".`);
      }
      const unitId = checkStrictId(ln.unitId, `${lp}.unitId`, findings, false, VanCommercialIntegrationErrorCode.InvalidUnitDimension);
      if (unitId !== null && ctx.knownUnitIds && !ctx.knownUnitIds.has(unitId)) {
        pricingStatus = 'blocked';
        addFinding(findings, VanCommercialIntegrationErrorCode.InvalidUnitDimension, 'blocking', `${lp}.unitId`, `Unknown unit "${unitId}".`);
      }
      const unitDimOk = typeof ln.unitDimension === 'string' && UNIT_DIMENSIONS.has(ln.unitDimension as UnitDimension);
      if (!unitDimOk) {
        pricingStatus = 'blocked';
        addFinding(findings, VanCommercialIntegrationErrorCode.InvalidUnitDimension, 'blocking', `${lp}.unitDimension`, 'Invalid UnitDimension.');
      } else if (ln.capacityDimension !== null) {
        const capDims = CAPACITY_DIMENSION_TO_UNIT_DIMENSION[ln.capacityDimension as CapacityDimension];
        if (!capDims || !capDims.includes(ln.unitDimension as UnitDimension)) {
          pricingStatus = 'blocked';
          addFinding(findings, VanCommercialIntegrationErrorCode.InvalidUnitDimension, 'blocking', `${lp}.capacityDimension`, 'UnitDimension incompatible with CapacityDimension.');
        }
      }
      const lineQty = checkBigIntAmount(ln.quantity, `${lp}.quantity`, findings, {
        strictlyPositive: true,
        code: VanCommercialIntegrationErrorCode.InvalidQuantity,
      });

      // Pricing Evidence
      const preLenP = findings.length;
      if (ln.pricingEvidence === null) {
        pricingStatus = 'incomplete';
        addFinding(findings, VanCommercialIntegrationErrorCode.MissingPricingEvidence, 'blocking', `${lp}.pricingEvidence`, 'P6 pricing evidence is required.');
      } else if (!isPlainRecord(ln.pricingEvidence)) {
        pricingStatus = 'blocked';
        addFinding(findings, VanCommercialIntegrationErrorCode.InvalidQuotationRef, 'blocking', `${lp}.pricingEvidence`, 'pricingEvidence must be a plain object.');
      } else {
        const pe = ln.pricingEvidence;
        if (pe.availabilityState !== 'available') {
          pricingStatus = 'authority_unavailable';
          authorityUnavailable = true;
          addFinding(findings, VanCommercialIntegrationErrorCode.AuthorityUnavailable, 'blocking', `${lp}.pricingEvidence.availabilityState`, `Pricing authority is "${String(pe.availabilityState)}".`);
        }
        const snapId = checkStrictId(pe.priceSnapshotId, `${lp}.pricingEvidence.priceSnapshotId`, findings, false, VanCommercialIntegrationErrorCode.InvalidQuotationRef);
        checkStrictId(pe.taxSnapshotId, `${lp}.pricingEvidence.taxSnapshotId`, findings, true, VanCommercialIntegrationErrorCode.InvalidQuotationRef);
        checkBigIntAmount(pe.quotedUnitPricePaisa, `${lp}.pricingEvidence.quotedUnitPricePaisa`, findings, {
          strictlyPositive: false,
          code: VanCommercialIntegrationErrorCode.InvalidMonetaryPrecision,
        });
        checkText(pe.p6EngineVersion, `${lp}.pricingEvidence.p6EngineVersion`, findings, { maxLen: 32 });
        checkText(pe.integrityAlgorithm, `${lp}.pricingEvidence.integrityAlgorithm`, findings, { maxLen: 64 });
        if (typeof pe.quoteDigestSha256 !== 'string' || !SHA256_HEX_RE.test(pe.quoteDigestSha256)) {
          addFinding(findings, VanCommercialIntegrationErrorCode.InvalidQuotationRef, 'blocking', `${lp}.pricingEvidence.quoteDigestSha256`, 'Expected lowercase 64-char SHA-256 hex digest.');
        }
        checkText(pe.provenanceRef, `${lp}.pricingEvidence.provenanceRef`, findings, { maxLen: 128 });
        if (pe.isPolicyRatified !== true && !ctx.allowSimulationPricing) {
          addFinding(findings, VanCommercialIntegrationErrorCode.PricingMismatch, 'blocking', `${lp}.pricingEvidence.isPolicyRatified`, 'Unratified P6 pricing quote blocked without explicit simulation allowance.');
        }
        if (!isPlainRecord(pe.requestRef)) {
          addFinding(findings, VanCommercialIntegrationErrorCode.InvalidQuotationRef, 'blocking', `${lp}.pricingEvidence.requestRef`, 'requestRef is required.');
        } else {
          const rr = pe.requestRef;
          checkStrictId(rr.pricingRequestRefId, `${lp}.pricingEvidence.requestRef.pricingRequestRefId`, findings, false, VanCommercialIntegrationErrorCode.InvalidQuotationRef);
          checkTenantId(rr.tenantId, ctx.expectedTenantId, `${lp}.pricingEvidence.requestRef.tenantId`, findings);
          checkEvidenceSessionBinding(snapId, rr.sessionId, `${lp}.pricingEvidence`, ctx, findings);
          if (partyId && rr.partyId !== partyId) addFinding(findings, VanCommercialIntegrationErrorCode.CustomerMismatch, 'blocking', `${lp}.pricingEvidence.requestRef.partyId`, 'Pricing partyId mismatch.');
          if (customerId && rr.customerId !== customerId) addFinding(findings, VanCommercialIntegrationErrorCode.CustomerMismatch, 'blocking', `${lp}.pricingEvidence.requestRef.customerId`, 'Pricing customerId mismatch.');
          if (outletId && rr.outletId !== outletId) addFinding(findings, VanCommercialIntegrationErrorCode.CustomerMismatch, 'blocking', `${lp}.pricingEvidence.requestRef.outletId`, 'Pricing outletId mismatch.');
          if (productId && rr.productId !== productId) addFinding(findings, VanCommercialIntegrationErrorCode.PricingMismatch, 'blocking', `${lp}.pricingEvidence.requestRef.productId`, 'Pricing productId mismatch.');
          if (unitId && rr.unitId !== unitId) addFinding(findings, VanCommercialIntegrationErrorCode.PricingMismatch, 'blocking', `${lp}.pricingEvidence.requestRef.unitId`, 'Pricing unitId mismatch.');
          if (unitDimOk && rr.unitDimension !== ln.unitDimension) addFinding(findings, VanCommercialIntegrationErrorCode.PricingMismatch, 'blocking', `${lp}.pricingEvidence.requestRef.unitDimension`, 'Pricing unitDimension mismatch.');
          if (lineQty !== null && rr.quantity !== lineQty) addFinding(findings, VanCommercialIntegrationErrorCode.PricingMismatch, 'blocking', `${lp}.pricingEvidence.requestRef.quantity`, 'Pricing quantity mismatch.');
          if (rr.currency !== a.currency) addFinding(findings, VanCommercialIntegrationErrorCode.InvalidCurrency, 'blocking', `${lp}.pricingEvidence.requestRef.currency`, 'Pricing currency mismatch.');
          if (rr.effectiveDateIso !== a.effectiveDateIso) addFinding(findings, VanCommercialIntegrationErrorCode.PricingMismatch, 'blocking', `${lp}.pricingEvidence.requestRef.effectiveDateIso`, 'Pricing effectiveDateIso mismatch.');
          checkIsoUtc(rr.requestedAtUtc, `${lp}.pricingEvidence.requestRef.requestedAtUtc`, findings);
        }
        const pCap = checkIsoUtc(pe.capturedAtUtc, `${lp}.pricingEvidence.capturedAtUtc`, findings);
        const pExp = checkIsoUtc(pe.validUntilUtc, `${lp}.pricingEvidence.validUntilUtc`, findings);
        checkFreshnessWindow(
          pCap,
          pExp,
          ctx.maxPricingAgeMinutes,
          ctx.currentAsOfUtc,
          `${lp}.pricingEvidence`,
          findings,
          VanCommercialIntegrationErrorCode.ExpiredQuotation,
          VanCommercialIntegrationErrorCode.StaleQuotation,
        );
        checkLiteralFlag(pe.authorizesPricing, false, `${lp}.pricingEvidence.authorizesPricing`, findings, VanCommercialIntegrationErrorCode.CommercialAuthorityForbidden, 'P9.10 cannot authorize pricing.');
        checkLiteralFlag(pe.isAuthoritativePriceCalculation, false, `${lp}.pricingEvidence.isAuthoritativePriceCalculation`, findings, VanCommercialIntegrationErrorCode.CommercialAuthorityForbidden, 'P9.10 cannot calculate authoritative prices.');
        if (findings.length > preLenP && pricingStatus === 'ok') pricingStatus = 'blocked';
      }

      // Schemes & Discounts
      if (!Array.isArray(ln.schemes) || ln.schemes.length > MAX_COMMERCIAL_SCHEMES_PER_LINE) {
        schemeStatus = 'blocked';
        addFinding(findings, VanCommercialIntegrationErrorCode.InvalidSchemeRef, 'blocking', `${lp}.schemes`, 'Invalid schemes array.');
      } else {
        const activeCount = { eligible: 0 };
        const seenGroups = new Set<string>();
        for (let j = 0; j < ln.schemes.length; j += 1) {
          const sp = `${lp}.schemes[${j}]`;
          const sr: unknown = ln.schemes[j];
          const preLenS = findings.length;
          if (!isPlainRecord(sr)) {
            schemeStatus = 'blocked';
            addFinding(findings, VanCommercialIntegrationErrorCode.InvalidSchemeRef, 'blocking', sp, 'Scheme must be a plain object.');
            continue;
          }
          const seId = checkStrictId(sr.schemeEligibilityId, `${sp}.schemeEligibilityId`, findings, false, VanCommercialIntegrationErrorCode.InvalidSchemeRef);
          checkStrictId(sr.schemeRuleId, `${sp}.schemeRuleId`, findings, true, VanCommercialIntegrationErrorCode.InvalidSchemeRef);
          checkStrictId(sr.schemeApplicationId, `${sp}.schemeApplicationId`, findings, true, VanCommercialIntegrationErrorCode.InvalidSchemeRef);
          checkStrictId(sr.discountSnapshotId, `${sp}.discountSnapshotId`, findings, true, VanCommercialIntegrationErrorCode.InvalidSchemeRef);
          checkStrictId(sr.discountQuotationRefId, `${sp}.discountQuotationRefId`, findings, true, VanCommercialIntegrationErrorCode.InvalidSchemeRef);
          checkTenantId(sr.tenantId, ctx.expectedTenantId, `${sp}.tenantId`, findings);
          checkEvidenceSessionBinding(seId, sr.sessionId, sp, ctx, findings);
          if (productId && sr.productId !== productId) addFinding(findings, VanCommercialIntegrationErrorCode.InvalidSchemeRef, 'blocking', `${sp}.productId`, 'Scheme productId mismatch.');
          if (sr.currency !== a.currency) addFinding(findings, VanCommercialIntegrationErrorCode.InvalidCurrency, 'blocking', `${sp}.currency`, 'Scheme currency mismatch.');
          if (typeof sr.availabilityState !== 'string' || !ADAPTER_STATES.has(sr.availabilityState)) {
            addFinding(findings, VanCommercialIntegrationErrorCode.InvalidSchemeRef, 'blocking', `${sp}.availabilityState`, 'Invalid scheme availabilityState.');
          } else if (sr.availabilityState !== 'available') {
            schemeStatus = 'authority_unavailable';
            authorityUnavailable = true;
            addFinding(findings, VanCommercialIntegrationErrorCode.AuthorityUnavailable, 'blocking', `${sp}.availabilityState`, `Scheme authority is "${sr.availabilityState}".`);
          }
          checkBigIntAmount(sr.referencedDiscountPaisa, `${sp}.referencedDiscountPaisa`, findings, {
            strictlyPositive: false,
            code: VanCommercialIntegrationErrorCode.InvalidMonetaryPrecision,
          });
          if (typeof sr.outcome !== 'string' || !SCHEME_OUTCOMES.has(sr.outcome as SchemeIntegrationOutcome)) {
            addFinding(findings, VanCommercialIntegrationErrorCode.InvalidSchemeRef, 'blocking', `${sp}.outcome`, 'Invalid scheme outcome.');
          } else if (sr.outcome === 'conflicting') {
            addFinding(findings, VanCommercialIntegrationErrorCode.SchemeConflict, 'blocking', `${sp}.outcome`, 'Conflicting scheme outcome blocks commercial assessment.');
          } else if (sr.outcome === 'superseded') {
            addFinding(findings, VanCommercialIntegrationErrorCode.SchemeSuperseded, 'blocking', `${sp}.outcome`, 'Superseded scheme evidence cannot be applied.');
          } else if (sr.outcome === 'unavailable') {
            schemeStatus = 'authority_unavailable';
            authorityUnavailable = true;
            addFinding(findings, VanCommercialIntegrationErrorCode.AuthorityUnavailable, 'blocking', `${sp}.outcome`, 'Scheme outcome unavailable.');
          } else if (sr.outcome === 'pending_policy') {
            addFinding(findings, VanCommercialIntegrationErrorCode.UnverifiedSchemeStacking, 'blocking', `${sp}.outcome`, 'Scheme awaits ratified P6 policy.');
          } else if (sr.outcome === 'eligible') {
            activeCount.eligible += 1;
            if (typeof sr.exclusivityGroupKey === 'string' && sr.exclusivityGroupKey.length > 0) {
              if (seenGroups.has(sr.exclusivityGroupKey)) {
                addFinding(findings, VanCommercialIntegrationErrorCode.SchemeConflict, 'blocking', `${sp}.exclusivityGroupKey`, `Duplicate exclusivity group "${sr.exclusivityGroupKey}".`);
              }
              seenGroups.add(sr.exclusivityGroupKey);
            }
          }
          if (sr.overrideRequested === true) {
            if (!ctx.allowDiscountOverrideWithApproval || sr.overrideApprovalRefId === null || sr.overrideApprovedByActorId === null) {
              addFinding(findings, VanCommercialIntegrationErrorCode.UnauthorizedDiscountOverride, 'blocking', `${sp}.overrideRequested`, 'Unauthorized discount override rejected.');
            }
          }
          const sCap = checkIsoUtc(sr.capturedAtUtc, `${sp}.capturedAtUtc`, findings);
          const sExp = checkIsoUtc(sr.validUntilUtc, `${sp}.validUntilUtc`, findings);
          checkFreshnessWindow(
            sCap,
            sExp,
            ctx.maxSchemeAgeMinutes,
            ctx.currentAsOfUtc,
            sp,
            findings,
            VanCommercialIntegrationErrorCode.ExpiredQuotation,
            VanCommercialIntegrationErrorCode.StaleQuotation,
          );
          checkText(sr.provenanceRef, `${sp}.provenanceRef`, findings, { maxLen: 128 });
          checkLiteralFlag(sr.authorizesDiscount, false, `${sp}.authorizesDiscount`, findings, VanCommercialIntegrationErrorCode.CommercialAuthorityForbidden, 'P9.10 cannot authorize discounts.');
          checkLiteralFlag(sr.decidesEligibility, false, `${sp}.decidesEligibility`, findings, VanCommercialIntegrationErrorCode.CommercialAuthorityForbidden, 'P9.10 cannot decide scheme eligibility.');
          if (findings.length > preLenS && schemeStatus === 'ok') schemeStatus = 'blocked';
        }
        if (activeCount.eligible > 1 && !ctx.ratifiedStackingPolicy) {
          schemeStatus = 'blocked';
          addFinding(findings, VanCommercialIntegrationErrorCode.UnverifiedSchemeStacking, 'blocking', `${lp}.schemes`, 'Multiple eligible schemes cannot be combined without ratified P6 stacking policy.');
        }
      }
    }
  }

  // Credit & Exposure Integration
  let creditStatus: CommercialDomainCheckStatus = 'ok';
  const preLenC = findings.length;
  if (a.creditRecord === null) {
    if (a.saleMode === 'credit') {
      creditStatus = 'incomplete';
      addFinding(findings, VanCommercialIntegrationErrorCode.MissingCreditAssessment, 'blocking', 'assessment.creditRecord', 'Credit sale requires P6 credit assessment reference.');
    }
  } else if (!isPlainRecord(a.creditRecord)) {
    creditStatus = 'blocked';
    addFinding(findings, VanCommercialIntegrationErrorCode.MissingCreditAssessment, 'blocking', 'assessment.creditRecord', 'creditRecord must be a plain object.');
  } else {
    const cr = a.creditRecord;
    const cRefId = checkStrictId(cr.creditAssessmentRefId, 'assessment.creditRecord.creditAssessmentRefId', findings);
    checkTenantId(cr.tenantId, ctx.expectedTenantId, 'assessment.creditRecord.tenantId', findings);
    checkEvidenceSessionBinding(cRefId, cr.sessionId, 'assessment.creditRecord', ctx, findings);
    if (partyId && cr.partyId !== partyId) addFinding(findings, VanCommercialIntegrationErrorCode.CustomerMismatch, 'blocking', 'assessment.creditRecord.partyId', 'Credit partyId mismatch.');
    if (customerId && cr.customerId !== customerId) addFinding(findings, VanCommercialIntegrationErrorCode.CustomerMismatch, 'blocking', 'assessment.creditRecord.customerId', 'Credit customerId mismatch.');
    if (cr.currency !== a.currency) addFinding(findings, VanCommercialIntegrationErrorCode.InvalidCurrency, 'blocking', 'assessment.creditRecord.currency', 'Credit currency mismatch.');
    if (cr.availabilityState !== 'available') {
      creditStatus = 'authority_unavailable';
      authorityUnavailable = true;
      addFinding(findings, VanCommercialIntegrationErrorCode.AuthorityUnavailable, 'blocking', 'assessment.creditRecord.availabilityState', `Credit authority is "${String(cr.availabilityState)}".`);
    }
    checkBigIntAmount(cr.creditLimitRefPaisa, 'assessment.creditRecord.creditLimitRefPaisa', findings, {
      strictlyPositive: false,
      nullable: true,
      code: VanCommercialIntegrationErrorCode.InvalidMonetaryPrecision,
    });
    checkBigIntAmount(cr.outstandingBalanceObservedPaisa, 'assessment.creditRecord.outstandingBalanceObservedPaisa', findings, {
      strictlyPositive: false,
      nullable: true,
      code: VanCommercialIntegrationErrorCode.InvalidMonetaryPrecision,
    });
    checkBigIntAmount(cr.projectedExposurePaisa, 'assessment.creditRecord.projectedExposurePaisa', findings, {
      strictlyPositive: false,
      nullable: true,
      code: VanCommercialIntegrationErrorCode.InvalidMonetaryPrecision,
    });
    if (typeof cr.restrictionStatus !== 'string' || !RESTRICTION_STATUSES.has(cr.restrictionStatus as CreditRestrictionStatus)) {
      addFinding(findings, VanCommercialIntegrationErrorCode.InvalidCreditRestriction, 'blocking', 'assessment.creditRecord.restrictionStatus', 'Invalid credit restrictionStatus.');
    } else if (cr.restrictionStatus === 'blocked' || cr.restrictionStatus === 'hold') {
      customerFailed = true;
      addFinding(findings, VanCommercialIntegrationErrorCode.CustomerBlocked, 'blocking', 'assessment.creditRecord.restrictionStatus', `Customer restriction "${cr.restrictionStatus}" blocks commercial assessment.`);
    } else if (cr.restrictionStatus !== 'none' && a.saleMode === 'credit') {
      addFinding(findings, VanCommercialIntegrationErrorCode.InvalidCreditRestriction, 'blocking', 'assessment.creditRecord.restrictionStatus', `Restriction "${cr.restrictionStatus}" prevents credit readiness.`);
    }
    if (typeof cr.decisionOutcome !== 'string' || !CREDIT_OUTCOMES.has(cr.decisionOutcome as CreditDecisionOutcome)) {
      addFinding(findings, VanCommercialIntegrationErrorCode.CreditBlocked, 'blocking', 'assessment.creditRecord.decisionOutcome', 'Invalid P6 CreditDecisionOutcome.');
    } else if (a.saleMode === 'credit') {
      const outcome = cr.decisionOutcome as CreditDecisionOutcome;
      if (!APPROVED_CREDIT_OUTCOMES.has(outcome)) {
        addFinding(findings, VanCommercialIntegrationErrorCode.CreditBlocked, 'blocking', 'assessment.creditRecord.decisionOutcome', `Credit outcome "${outcome}" blocks order intent.`);
      } else if (!ctx.allowSimulationCredit) {
        addFinding(findings, VanCommercialIntegrationErrorCode.CreditBlocked, 'blocking', 'assessment.creditRecord.decisionOutcome', 'Simulation credit approval cannot pass without explicit allowSimulationCredit.');
      }
    }
    const cCap = checkIsoUtc(cr.capturedAtUtc, 'assessment.creditRecord.capturedAtUtc', findings);
    const cExp = checkIsoUtc(cr.validUntilUtc, 'assessment.creditRecord.validUntilUtc', findings);
    checkFreshnessWindow(
      cCap,
      cExp,
      ctx.maxCreditAgeMinutes,
      ctx.currentAsOfUtc,
      'assessment.creditRecord',
      findings,
      VanCommercialIntegrationErrorCode.ExpiredCreditAssessment,
      VanCommercialIntegrationErrorCode.StaleCreditAssessment,
    );
    checkText(cr.provenanceRef, 'assessment.creditRecord.provenanceRef', findings, { maxLen: 128 });
    checkLiteralFlag(cr.authorizesCredit, false, 'assessment.creditRecord.authorizesCredit', findings, VanCommercialIntegrationErrorCode.CommercialAuthorityForbidden, 'P9.10 cannot authorize credit.');
    checkLiteralFlag(cr.overridesBlockedCustomer, false, 'assessment.creditRecord.overridesBlockedCustomer', findings, VanCommercialIntegrationErrorCode.CommercialAuthorityForbidden, 'P9.10 cannot override blocked customers.');
    checkLiteralFlag(cr.isDuplicateKhataLedger, false, 'assessment.creditRecord.isDuplicateKhataLedger', findings, VanCommercialIntegrationErrorCode.FinancialPostingForbidden, 'P9.10 must not duplicate Khata/receivable ledgers.');
    if (findings.length > preLenC && creditStatus === 'ok') creditStatus = 'blocked';
  }

  const customerStatus: CommercialDomainCheckStatus = customerFailed ? 'blocked' : 'ok';
  const blocking = findings.filter((f) => f.severity === 'blocking');

  let overall: UnifiedCommercialAssessmentStatus;
  if (blocking.length === 0) {
    overall = 'READY_FOR_P6_REVALIDATION';
  } else if (authorityUnavailable) {
    overall = 'AUTHORITY_UNAVAILABLE';
  } else if (
    blocking.every(
      (f) =>
        f.code === VanCommercialIntegrationErrorCode.MissingPricingEvidence ||
        f.code === VanCommercialIntegrationErrorCode.MissingCreditAssessment,
    )
  ) {
    overall = 'INCOMPLETE';
  } else {
    overall = 'BLOCKED';
  }

  return buildBlocked(overall, pricingStatus, schemeStatus, creditStatus, customerStatus);
}
