/**
 * P9.14 — Pure, Fail-Closed Van Operational Expense & Evidence Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vanExpenseContracts.ts`:
 * - Exact integer paisa (`BigInt` `PaisaAmount`, `PKR`) math with overflow guard.
 * - Strict separation of all 6 layers (declaration, evidence, policy eligibility,
 *   approval decision, financial posting, payment settlement).
 * - Duplicate expense, duplicate receipt/evidence digest, conflicting submission,
 *   offline replay mutation, SoD / self-approval, and unsupported approval checks.
 * - Deterministic category-, trip-, and vehicle-wise declared reconciliation
 *   distinguishing declared totals from authoritative approved/posted totals.
 * - Hostile-input scanner rejecting prototype pollution, accessors, symbols,
 *   circular references, depth/node overflows, and client bypass keys.
 * - Zero `Date.now` / `new Date` (pure UTC epoch-seconds math).
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { PaisaAmount } from './money.ts';
import { ActorKind } from './security.ts';
import {
  EXPENSE_TERMINAL_STATUSES,
  EXPENSE_TRANSITION_RULES,
  MAX_EXPENSE_ALLOCATIONS,
  MAX_EXPENSE_EVIDENCE_AGE_MINUTES_CAP,
  MAX_EXPENSE_EVIDENCE_REFS,
  MAX_EXPENSE_SUMMARY_ITEMS,
  MAX_EXPENSE_TEXT_LENGTH,
  MAX_SAFE_EXPENSE_PAISA,
  VAN_EXPENSE_CONTRACT_VERSION,
  VanExpenseErrorCode,
  type TransitionVanExpenseRequest,
  type VanExpenseActorRole,
  type VanExpenseAuthorityAvailability,
  type VanExpenseDeclarationRecord,
  type VanExpenseDeclarationStatus,
  type VanExpenseEvidenceKind,
  type VanExpenseOfflineSyncState,
  type VanExpenseReconciliationStatus,
  type VanExpenseReconciliationSummary,
  type VanExpenseSummaryId,
  type VanOperationalExpenseCategory,
} from './vanExpenseContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

// ---------------------------------------------------------------------------
// Public Result, Context & Evaluation Shapes
// ---------------------------------------------------------------------------

export interface VanExpenseFinding {
  readonly code: VanExpenseErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanExpenseResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanExpenseFinding[] };

export interface VanExpenseValidationContext {
  readonly expectedTenantId: string;
  readonly expectedVehicleRefId?: string;
  readonly expectedVanTripId?: string;
  readonly expectedDeliveryRouteId?: string;
  readonly expectedDeliveryTripId?: string;
  readonly currentAsOfUtc: string;
  readonly maxEvidenceAgeMinutes: number;
  readonly requireVerifiedDeclarer?: boolean;
  readonly requireVerifiedVendor?: boolean;
  readonly requireEvidence?: boolean;
  /** Maps `expenseId -> submissionDigestSha256` for duplicate/conflict detection. */
  readonly priorExpenseDigests?: ReadonlyMap<string, string>;
  /** Maps `evidenceRefId -> expenseId` for duplicate receipt association checks. */
  readonly priorEvidenceRefOwners?: ReadonlyMap<string, string>;
  /** Maps `evidenceDigestSha256 -> expenseId` for duplicate receipt content checks. */
  readonly priorEvidenceDigestOwners?: ReadonlyMap<string, string>;
  /** Maps `operationId -> submissionDigestSha256` for op-ID reuse/mutation detection. */
  readonly priorOperationDigests?: ReadonlyMap<string, string>;
  /** Maps `offlineOpId -> payloadDigestSha256` for offline replay mutation detection. */
  readonly priorOfflineOpDigests?: ReadonlyMap<string, string>;
  readonly supersededExpenseIds?: ReadonlySet<string>;
  /** Maps `evidenceRefId -> expectedSha256Digest` for alteration detection. */
  readonly expectedEvidenceDigests?: ReadonlyMap<string, string>;
  readonly requireAvailableAuthorities?: readonly (keyof VanExpenseAuthorityAvailability)[];
  readonly authorities?: Partial<VanExpenseAuthorityAvailability>;
}

export interface VanExpenseEvaluation {
  readonly expenseId: string;
  readonly tenantId: string;
  readonly computedStatus: VanExpenseDeclarationStatus;
  readonly blockingIssues: readonly VanExpenseFinding[];
  readonly warnings: readonly VanExpenseFinding[];
  readonly isReadyForPolicyRevalidation: boolean;
  readonly isReadyForApprovalRevalidation: boolean;
  readonly isReadyForP6FinancialRevalidation: boolean;
  readonly createsFinancialLedgerEntries: false;
  readonly postsIntoKhata: false;
  readonly executesPayments: false;
  readonly authorizesRefunds: false;
  readonly approvesExpenses: false;
  readonly modifiesSupplierBalances: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// Constants & Closed Sets
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 25_000;

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'approveexpense',
  'forceapproved',
  'postexpense',
  'createledgerentry',
  'postkhata',
  'executepayment',
  'authorizerefund',
  'updatesupplierbalance',
  'overridepolicy',
  'bypassapproval',
  'bypasssod',
  'markpaid',
  'enablewarehouseposting',
  'trustedclient',
  'serververified',
]);

const EXPENSE_CATEGORIES: ReadonlySet<VanOperationalExpenseCategory> = new Set([
  'fuel',
  'vehicle_maintenance',
  'loading_unloading',
  'parking_and_tolls',
  'route_transportation',
  'driver_allowance',
  'operational_supplies',
  'other_policy_approved',
]);

const EXPENSE_STATUSES: ReadonlySet<VanExpenseDeclarationStatus> = new Set([
  'DRAFT',
  'DECLARED',
  'DISPUTED',
  'REJECTED_DECLARED',
  'INCOMPLETE',
  'BLOCKED',
  'READY_FOR_POLICY_REVALIDATION',
  'READY_FOR_APPROVAL_REVALIDATION',
  'READY_FOR_P6_FINANCIAL_REVALIDATION',
  'SUPERSEDED',
  'CANCELLED',
]);

const READINESS_STATUSES: ReadonlySet<VanExpenseDeclarationStatus> = new Set([
  'READY_FOR_POLICY_REVALIDATION',
  'READY_FOR_APPROVAL_REVALIDATION',
  'READY_FOR_P6_FINANCIAL_REVALIDATION',
]);

const EVIDENCE_KINDS: ReadonlySet<VanExpenseEvidenceKind> = new Set([
  'fuel_receipt',
  'maintenance_invoice',
  'loading_slip',
  'toll_or_parking_ticket',
  'transport_voucher',
  'allowance_sheet',
  'supply_receipt',
  'policy_reference_doc',
  'dispute_note',
]);

const REQUIRED_EVIDENCE_BY_CATEGORY: Readonly<
  Record<VanOperationalExpenseCategory, readonly VanExpenseEvidenceKind[]>
> = Object.freeze({
  fuel: Object.freeze(['fuel_receipt'] as const),
  vehicle_maintenance: Object.freeze(['maintenance_invoice'] as const),
  loading_unloading: Object.freeze(['loading_slip'] as const),
  parking_and_tolls: Object.freeze(['toll_or_parking_ticket'] as const),
  route_transportation: Object.freeze(['transport_voucher'] as const),
  driver_allowance: Object.freeze(['allowance_sheet'] as const),
  operational_supplies: Object.freeze(['supply_receipt'] as const),
  other_policy_approved: Object.freeze(['policy_reference_doc'] as const),
});

const ACTOR_ROLES: ReadonlySet<VanExpenseActorRole> = new Set([
  'driver',
  'salesman',
  'supervisor',
  'dispatcher',
  'accountant',
]);

const IDENTITY_STATES: ReadonlySet<string> = new Set([
  'verified_authority_ref',
  'unverified',
  'unavailable',
]);

const OFFLINE_SYNC_STATES: ReadonlySet<VanExpenseOfflineSyncState> = new Set([
  'online_declaration',
  'offline_queued_local_unverified',
  'offline_replay_pending',
]);

const ADAPTER_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);
const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date API, Zero Float Money Math)
// ---------------------------------------------------------------------------

function addFinding(
  findings: VanExpenseFinding[],
  code: VanExpenseErrorCode,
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
  findings: VanExpenseFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, VanExpenseErrorCode.HostileInput, 'blocking', path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VanExpenseErrorCode.PayloadOversized, 'blocking', path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanExpenseErrorCode.PayloadOversized, 'blocking', path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VanExpenseErrorCode.HostileInput, 'blocking', path, 'Circular reference rejected.');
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
      addFinding(findings, VanExpenseErrorCode.HostileInput, 'blocking', path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, VanExpenseErrorCode.HostileInput, 'blocking', path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanExpenseErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Forbidden prototype key "${key}".`);
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, VanExpenseErrorCode.ClientAuthClaimForbidden, 'blocking', `${path}.${key}`, `Client bypass key "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, VanExpenseErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: VanExpenseFinding[],
  nullable = false,
  code: VanExpenseErrorCode = VanExpenseErrorCode.InvalidIdentifier,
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
  findings: VanExpenseFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, VanExpenseErrorCode.CrossTenantReference, 'blocking', path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkCurrency(value: unknown, path: string, findings: VanExpenseFinding[]): void {
  if (value !== SUPPORTED_COST_CURRENCY) {
    addFinding(findings, VanExpenseErrorCode.InvalidCurrency, 'blocking', path, `Unsupported currency "${String(value)}"; only "${SUPPORTED_COST_CURRENCY}" is verified.`);
  }
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VanExpenseFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VanExpenseErrorCode.InvalidTimestamp, 'blocking', path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkText(
  value: unknown,
  path: string,
  findings: VanExpenseFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number; readonly code?: VanExpenseErrorCode },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_EXPENSE_TEXT_LENGTH;
  const code = opts?.code ?? VanExpenseErrorCode.MalformedInput;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, code, 'blocking', path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, VanExpenseErrorCode.PayloadOversized, 'blocking', path, `Text exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, code, 'blocking', path, `Text must be at least ${minLen} chars.`);
    return null;
  }
  return value;
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: VanExpenseFinding[],
  code: VanExpenseErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, 'blocking', path, message);
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: VanExpenseFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, VanExpenseErrorCode.AiActorForbidden, 'blocking', path, 'AI agents cannot declare or submit expenses (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', path, 'Invalid ActorKind.');
  }
}

function checkSafePaisa(
  value: unknown,
  path: string,
  findings: VanExpenseFinding[],
  strictlyPositive = false,
): bigint | null {
  if (typeof value === 'number') {
    addFinding(
      findings,
      Number.isInteger(value) ? VanExpenseErrorCode.InvalidAmount : VanExpenseErrorCode.FloatingPointForbidden,
      'blocking',
      path,
      'Expected exact BigInt integer paisa amount (never number/float/NaN/Infinity).',
    );
    return null;
  }
  if (typeof value !== 'bigint') {
    addFinding(findings, VanExpenseErrorCode.InvalidAmount, 'blocking', path, 'Expected exact BigInt integer paisa amount.');
    return null;
  }
  if (value < 0n) {
    addFinding(findings, VanExpenseErrorCode.NegativeAmountForbidden, 'blocking', path, 'Negative paisa amount is forbidden.');
    return null;
  }
  if (value > MAX_SAFE_EXPENSE_PAISA) {
    addFinding(findings, VanExpenseErrorCode.AmountOverflow, 'blocking', path, `Paisa amount exceeds safe ceiling (${MAX_SAFE_EXPENSE_PAISA.toString()}).`);
    return null;
  }
  if (strictlyPositive && value === 0n) {
    addFinding(findings, VanExpenseErrorCode.InvalidAmount, 'blocking', path, 'Paisa amount must be > 0n.');
    return null;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Public Authority Helper
// ---------------------------------------------------------------------------

export function assertVanExpenseAuthorityAvailable(
  authority: keyof VanExpenseAuthorityAvailability,
  ctx: VanExpenseValidationContext,
): VanExpenseResult<keyof VanExpenseAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: VanExpenseErrorCode.AuthorityUnavailable,
          severity: 'blocking' as const,
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

// ---------------------------------------------------------------------------
// Comprehensive Expense Declaration Evaluator
// ---------------------------------------------------------------------------

export function evaluateVanExpenseDeclaration(
  raw: unknown,
  ctx: VanExpenseValidationContext,
): VanExpenseEvaluation {
  const findings: VanExpenseFinding[] = [];
  const rawId = isPlainRecord(raw) && typeof raw.expenseId === 'string' ? raw.expenseId : 'invalid-expense';

  const buildResult = (status: VanExpenseDeclarationStatus): VanExpenseEvaluation => {
    const blocking = findings.filter((f) => f.severity === 'blocking');
    const warnings = findings.filter((f) => f.severity === 'warning');
    const ready = blocking.length === 0 && READINESS_STATUSES.has(status);
    return Object.freeze({
      expenseId: rawId,
      tenantId: ctx.expectedTenantId,
      computedStatus: status,
      blockingIssues: Object.freeze(blocking),
      warnings: Object.freeze(warnings),
      isReadyForPolicyRevalidation: ready,
      isReadyForApprovalRevalidation: ready,
      isReadyForP6FinancialRevalidation: ready,
      createsFinancialLedgerEntries: false,
      postsIntoKhata: false,
      executesPayments: false,
      authorizesRefunds: false,
      approvesExpenses: false,
      modifiesSupplierBalances: false,
      warehousePostingEnabled: false,
    });
  };

  if (!scanHostileInput(raw, 'expense', findings)) {
    return buildResult('BLOCKED');
  }

  if (ctx.requireAvailableAuthorities) {
    for (const key of ctx.requireAvailableAuthorities) {
      const state = ctx.authorities?.[key] ?? 'unavailable';
      if (state !== 'available') {
        addFinding(findings, VanExpenseErrorCode.AuthorityUnavailable, 'blocking', `authorities.${key}`, `Required authority "${key}" is "${state}".`);
      }
    }
  }

  const e = raw as Record<string, unknown>;
  if (e.contractVersion !== VAN_EXPENSE_CONTRACT_VERSION) {
    addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'expense.contractVersion', `Expected "${VAN_EXPENSE_CONTRACT_VERSION}".`);
  }

  const expenseId = checkStrictId(e.expenseId, 'expense.expenseId', findings);
  checkStrictId(e.legacyVanExpenseIdRef, 'expense.legacyVanExpenseIdRef', findings, true);
  const operationId = checkStrictId(e.operationId, 'expense.operationId', findings);
  const digest = typeof e.submissionDigestSha256 === 'string' && SHA256_HEX_RE.test(e.submissionDigestSha256)
    ? e.submissionDigestSha256
    : null;
  if (digest === null) {
    addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'expense.submissionDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
  }

  // Duplicate, conflicting, superseded & replay checks
  if (expenseId !== null) {
    if (ctx.supersededExpenseIds?.has(expenseId)) {
      addFinding(findings, VanExpenseErrorCode.SupersededExpense, 'blocking', 'expense.expenseId', `Expense "${expenseId}" has been superseded.`);
    }
    const priorDigest = ctx.priorExpenseDigests?.get(expenseId);
    if (priorDigest !== undefined) {
      if (digest !== null && priorDigest !== digest) {
        addFinding(findings, VanExpenseErrorCode.ConflictingSubmission, 'blocking', 'expense.submissionDigestSha256', `Expense "${expenseId}" conflicts with prior submission digest.`);
      } else {
        addFinding(findings, VanExpenseErrorCode.DuplicateExpense, 'blocking', 'expense.expenseId', `Duplicate expense "${expenseId}".`);
      }
    }
  }
  if (operationId !== null && ctx.priorOperationDigests?.has(operationId)) {
    const priorOpDigest = ctx.priorOperationDigests.get(operationId);
    if (digest !== null && priorOpDigest !== digest) {
      addFinding(findings, VanExpenseErrorCode.OfflineReplayMutation, 'blocking', 'expense.operationId', `Operation ID "${operationId}" reused with mutated payload.`);
    } else {
      addFinding(findings, VanExpenseErrorCode.DuplicateOperationId, 'blocking', 'expense.operationId', `Duplicate operationId "${operationId}".`);
    }
  }

  checkTenantId(e.tenantId, ctx.expectedTenantId, 'expense.tenantId', findings);
  const vehicleRefId = checkStrictId(e.vehicleRefId, 'expense.vehicleRefId', findings);
  const vanTripId = checkStrictId(e.vanTripId, 'expense.vanTripId', findings);
  checkStrictId(e.vanCrewAssignmentIdRef, 'expense.vanCrewAssignmentIdRef', findings, true);
  const dRouteId = checkStrictId(e.deliveryRouteIdRef, 'expense.deliveryRouteIdRef', findings, true);
  const dTripId = checkStrictId(e.deliveryTripIdRef, 'expense.deliveryTripIdRef', findings, true);

  if (ctx.expectedVehicleRefId && vehicleRefId !== ctx.expectedVehicleRefId) {
    addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', 'expense.vehicleRefId', `Expected vehicleRefId "${ctx.expectedVehicleRefId}".`);
  }
  if (ctx.expectedVanTripId && vanTripId !== ctx.expectedVanTripId) {
    addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', 'expense.vanTripId', `Expected vanTripId "${ctx.expectedVanTripId}".`);
  }
  if (ctx.expectedDeliveryRouteId && dRouteId !== ctx.expectedDeliveryRouteId) {
    addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', 'expense.deliveryRouteIdRef', `Expected deliveryRouteIdRef "${ctx.expectedDeliveryRouteId}".`);
  }
  if (ctx.expectedDeliveryTripId && dTripId !== ctx.expectedDeliveryTripId) {
    addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', 'expense.deliveryTripIdRef', `Expected deliveryTripIdRef "${ctx.expectedDeliveryTripId}".`);
  }

  const category = e.category;
  const categoryOk = typeof category === 'string' && EXPENSE_CATEGORIES.has(category as VanOperationalExpenseCategory);
  if (!categoryOk) {
    addFinding(findings, VanExpenseErrorCode.InvalidCategory, 'blocking', 'expense.category', `Invalid expense category "${String(category)}".`);
  }
  checkText(e.description, 'expense.description', findings, { minLen: 3 });
  if (typeof e.expenseDateIso !== 'string' || !ISO_DATE_RE.test(e.expenseDateIso)) {
    addFinding(findings, VanExpenseErrorCode.InvalidTimestamp, 'blocking', 'expense.expenseDateIso', 'Expected YYYY-MM-DD expenseDateIso.');
  }
  checkCurrency(e.currency, 'expense.currency', findings);

  // Amounts & allocation sum
  const declared = checkSafePaisa(e.declaredAmountPaisa, 'expense.declaredAmountPaisa', findings, true);
  const allocated = checkSafePaisa(e.allocatedAmountPaisa, 'expense.allocatedAmountPaisa', findings);
  const unallocated = checkSafePaisa(e.unallocatedAmountPaisa, 'expense.unallocatedAmountPaisa', findings);
  if (declared !== null && allocated !== null && unallocated !== null) {
    const sum = allocated + unallocated;
    if (sum > MAX_SAFE_EXPENSE_PAISA) {
      addFinding(findings, VanExpenseErrorCode.AmountOverflow, 'blocking', 'expense.allocatedAmountPaisa', 'allocated + unallocated overflows safe paisa ceiling.');
    } else if (sum !== declared) {
      addFinding(findings, VanExpenseErrorCode.AllocationMismatch, 'blocking', 'expense.unallocatedAmountPaisa', 'allocatedAmountPaisa + unallocatedAmountPaisa must equal declaredAmountPaisa.');
    }
  }

  // Vendor ref (no unsupported supplier identity claims)
  if (e.vendorRef !== null) {
    if (!isPlainRecord(e.vendorRef)) {
      addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'expense.vendorRef', 'vendorRef must be a plain object or null.');
    } else {
      const vr = e.vendorRef;
      checkStrictId(vr.supplierIdRef, 'expense.vendorRef.supplierIdRef', findings, true);
      checkStrictId(vr.partyIdRef, 'expense.vendorRef.partyIdRef', findings, true);
      checkText(vr.vendorDisplayName, 'expense.vendorRef.vendorDisplayName', findings, { minLen: 2, maxLen: 128 });
      if (typeof vr.verificationState !== 'string' || !IDENTITY_STATES.has(vr.verificationState)) {
        addFinding(findings, VanExpenseErrorCode.UnverifiedIdentityClaim, 'blocking', 'expense.vendorRef.verificationState', 'Invalid vendor verificationState.');
      } else if (ctx.requireVerifiedVendor && vr.verificationState !== 'verified_authority_ref') {
        addFinding(findings, VanExpenseErrorCode.UnverifiedIdentityClaim, 'blocking', 'expense.vendorRef.verificationState', 'Vendor reference is not verified.');
      }
    }
  }

  if (typeof e.status !== 'string' || !EXPENSE_STATUSES.has(e.status as VanExpenseDeclarationStatus)) {
    addFinding(findings, VanExpenseErrorCode.InvalidStatus, 'blocking', 'expense.status', 'Invalid expense status.');
  } else if (e.status === 'SUPERSEDED') {
    addFinding(findings, VanExpenseErrorCode.SupersededExpense, 'blocking', 'expense.status', 'Superseded expense cannot be evaluated as active.');
  }
  checkText(e.statusReason, 'expense.statusReason', findings, { nullable: true, minLen: 3 });
  checkStrictId(e.supersedesExpenseId, 'expense.supersedesExpenseId', findings, true);
  if (e.supersedesExpenseId !== null && e.supersedesExpenseId === expenseId) {
    addFinding(findings, VanExpenseErrorCode.SupersededExpense, 'blocking', 'expense.supersedesExpenseId', 'Expense cannot supersede itself.');
  }

  // Layer 1: Expense Declaration
  let declarerActorId: string | null = null;
  if (!isPlainRecord(e.declaration)) {
    addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'expense.declaration', 'declaration object is required.');
  } else {
    const dl = e.declaration;
    if (dl.layer !== 'expense_declaration') addFinding(findings, VanExpenseErrorCode.LayerConfusion, 'blocking', 'expense.declaration.layer', 'Expected layer "expense_declaration".');
    declarerActorId = checkStrictId(dl.declarerActorId, 'expense.declaration.declarerActorId', findings);
    checkNonAiActorKind(dl.declarerActorKind, 'expense.declaration.declarerActorKind', findings);
    checkStrictId(dl.declarerPartyIdRef, 'expense.declaration.declarerPartyIdRef', findings, true);
    if (typeof dl.declarerVerificationState !== 'string' || !IDENTITY_STATES.has(dl.declarerVerificationState)) {
      addFinding(findings, VanExpenseErrorCode.UnverifiedIdentityClaim, 'blocking', 'expense.declaration.declarerVerificationState', 'Invalid declarerVerificationState.');
    } else if (ctx.requireVerifiedDeclarer && dl.declarerVerificationState !== 'verified_authority_ref') {
      addFinding(findings, VanExpenseErrorCode.UnverifiedIdentityClaim, 'blocking', 'expense.declaration.declarerVerificationState', 'Declarer identity is not verified.');
    }
    checkIsoUtc(dl.declaredAtUtc, 'expense.declaration.declaredAtUtc', findings);
    checkText(dl.businessPurpose, 'expense.declaration.businessPurpose', findings, { minLen: 5, code: VanExpenseErrorCode.MissingBusinessPurpose });
    checkLiteralFlag(dl.isApprovedExpense, false, 'expense.declaration.isApprovedExpense', findings, VanExpenseErrorCode.UnsupportedApprovalClaim, 'Driver/staff declaration is NOT an approved expense.');
    checkLiteralFlag(dl.isProofOfPayment, false, 'expense.declaration.isProofOfPayment', findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'Declaration is NOT proof of payment.');
    checkLiteralFlag(dl.isFinancialPosting, false, 'expense.declaration.isFinancialPosting', findings, VanExpenseErrorCode.FinancialAuthorityForbidden, 'Declaration is NOT a financial posting.');
  }

  // Layer 2: Supporting Evidence
  const validEvidenceKinds = new Set<VanExpenseEvidenceKind>();
  if (!Array.isArray(e.evidenceRefs) || e.evidenceRefs.length > MAX_EXPENSE_EVIDENCE_REFS) {
    addFinding(findings, VanExpenseErrorCode.EvidenceInvalid, 'blocking', 'expense.evidenceRefs', 'Invalid evidenceRefs array.');
  } else {
    const seenEvIds = new Set<string>();
    const seenDigests = new Set<string>();
    for (let i = 0; i < e.evidenceRefs.length; i += 1) {
      const ep = `expense.evidenceRefs[${i}]`;
      const ev: unknown = e.evidenceRefs[i];
      if (!isPlainRecord(ev)) {
        addFinding(findings, VanExpenseErrorCode.EvidenceInvalid, 'blocking', ep, 'Evidence ref must be a plain object.');
        continue;
      }
      if (ev.layer !== 'supporting_evidence') addFinding(findings, VanExpenseErrorCode.LayerConfusion, 'blocking', `${ep}.layer`, 'Expected layer "supporting_evidence".');
      const evId = checkStrictId(ev.evidenceRefId, `${ep}.evidenceRefId`, findings, false, VanExpenseErrorCode.EvidenceInvalid);
      checkStrictId(ev.legacyExpenseEvidenceIdRef, `${ep}.legacyExpenseEvidenceIdRef`, findings, true);
      if (evId !== null) {
        if (seenEvIds.has(evId)) {
          addFinding(findings, VanExpenseErrorCode.DuplicateEvidenceRef, 'blocking', `${ep}.evidenceRefId`, `Duplicate evidenceRefId "${evId}".`);
        }
        seenEvIds.add(evId);
        const ownerExp = ctx.priorEvidenceRefOwners?.get(evId);
        if (ownerExp !== undefined && ownerExp !== expenseId) {
          addFinding(findings, VanExpenseErrorCode.DuplicateEvidenceRef, 'blocking', `${ep}.evidenceRefId`, `Evidence ref "${evId}" already attached to expense "${ownerExp}".`);
        }
      }
      checkTenantId(ev.tenantId, ctx.expectedTenantId, `${ep}.tenantId`, findings);
      if (expenseId && ev.expenseId !== expenseId) {
        addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', `${ep}.expenseId`, 'Evidence expenseId mismatch.');
      }
      const evKindOk = typeof ev.kind === 'string' && EVIDENCE_KINDS.has(ev.kind as VanExpenseEvidenceKind);
      if (!evKindOk) addFinding(findings, VanExpenseErrorCode.EvidenceInvalid, 'blocking', `${ep}.kind`, 'Invalid VanExpenseEvidenceKind.');
      checkText(ev.declaredPurpose, `${ep}.declaredPurpose`, findings, { minLen: 3, maxLen: 256 });
      checkStrictId(ev.ownerActorId, `${ep}.ownerActorId`, findings);
      const evDigest = typeof ev.digestSha256 === 'string' && SHA256_HEX_RE.test(ev.digestSha256) ? ev.digestSha256 : null;
      if (evDigest === null) {
        addFinding(findings, VanExpenseErrorCode.EvidenceInvalid, 'blocking', `${ep}.digestSha256`, 'Expected lowercase 64-char SHA-256 hex digest.');
      } else {
        if (seenDigests.has(evDigest)) {
          addFinding(findings, VanExpenseErrorCode.DuplicateEvidenceRef, 'blocking', `${ep}.digestSha256`, 'Duplicate evidence content digest within expense.');
        }
        seenDigests.add(evDigest);
        const digestOwner = ctx.priorEvidenceDigestOwners?.get(evDigest);
        if (digestOwner !== undefined && digestOwner !== expenseId) {
          addFinding(findings, VanExpenseErrorCode.DuplicateEvidenceRef, 'blocking', `${ep}.digestSha256`, `Receipt digest already used by expense "${digestOwner}".`);
        }
        if (evId !== null && ctx.expectedEvidenceDigests?.has(evId) && ctx.expectedEvidenceDigests.get(evId) !== evDigest) {
          addFinding(findings, VanExpenseErrorCode.EvidenceAltered, 'blocking', `${ep}.digestSha256`, `Evidence "${evId}" digest mismatch (altered).`);
        }
      }
      checkText(ev.provenanceSource, `${ep}.provenanceSource`, findings, { maxLen: 128 });
      const capUtc = checkIsoUtc(ev.capturedAtUtc, `${ep}.capturedAtUtc`, findings);
      const expUtc = checkIsoUtc(ev.validUntilUtc, `${ep}.validUntilUtc`, findings);
      if (capUtc !== null && expUtc !== null) {
        if (compareIsoUtc(capUtc, expUtc) >= 0) {
          addFinding(findings, VanExpenseErrorCode.InvalidChronology, 'blocking', `${ep}.validUntilUtc`, 'validUntilUtc must follow capturedAtUtc.');
        } else if (isValidIsoUtcTimestamp(ctx.currentAsOfUtc)) {
          if (compareIsoUtc(ctx.currentAsOfUtc, expUtc) > 0) {
            addFinding(findings, VanExpenseErrorCode.EvidenceExpired, 'blocking', `${ep}.validUntilUtc`, `Evidence "${evId ?? i}" has expired.`);
          }
          const ageSec = isoUtcToEpochSeconds(ctx.currentAsOfUtc) - isoUtcToEpochSeconds(capUtc);
          if (ageSec < 0) {
            addFinding(findings, VanExpenseErrorCode.InvalidChronology, 'blocking', `${ep}.capturedAtUtc`, 'Evidence timestamp cannot be in the future.');
          } else if (
            Number.isSafeInteger(ctx.maxEvidenceAgeMinutes) &&
            ctx.maxEvidenceAgeMinutes > 0 &&
            ctx.maxEvidenceAgeMinutes <= MAX_EXPENSE_EVIDENCE_AGE_MINUTES_CAP &&
            ageSec > ctx.maxEvidenceAgeMinutes * 60
          ) {
            addFinding(findings, VanExpenseErrorCode.EvidenceStale, 'blocking', `${ep}.capturedAtUtc`, `Evidence exceeds max age (${ctx.maxEvidenceAgeMinutes} min).`);
          }
        }
      }
      if (ev.supersededByEvidenceRefId !== null) {
        addFinding(findings, VanExpenseErrorCode.EvidenceSuperseded, 'blocking', `${ep}.supersededByEvidenceRefId`, `Evidence "${evId ?? i}" has been superseded.`);
      }
      if (typeof ev.storageAvailability !== 'string' || !ADAPTER_STATES.has(ev.storageAvailability)) {
        addFinding(findings, VanExpenseErrorCode.EvidenceInvalid, 'blocking', `${ep}.storageAvailability`, 'Invalid storageAvailability.');
      }
      checkLiteralFlag(ev.isBinaryStorageVerified, false, `${ep}.isBinaryStorageVerified`, findings, VanExpenseErrorCode.NonClaimBoundaryViolation, 'Binary storage is not verified in P9.14.');
      checkLiteralFlag(ev.isCryptographicallyVerifiedLive, false, `${ep}.isCryptographicallyVerifiedLive`, findings, VanExpenseErrorCode.NonClaimBoundaryViolation, 'Live cryptographic verification is not implemented in P9.14.');
      checkLiteralFlag(ev.isDurableRetentionVerified, false, `${ep}.isDurableRetentionVerified`, findings, VanExpenseErrorCode.NonClaimBoundaryViolation, 'Durable evidence retention is not verified in P9.14.');
      checkLiteralFlag(ev.isProofOfPayment, false, `${ep}.isProofOfPayment`, findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'Submitted evidence is NOT proof of payment.');
      if (evId !== null && ev.supersededByEvidenceRefId === null && evKindOk) {
        validEvidenceKinds.add(ev.kind as VanExpenseEvidenceKind);
      }
    }
  }

  if ((ctx.requireEvidence ?? true) && categoryOk) {
    const allowedKinds = REQUIRED_EVIDENCE_BY_CATEGORY[category as VanOperationalExpenseCategory];
    if (!allowedKinds.some((k) => validEvidenceKinds.has(k))) {
      addFinding(findings, VanExpenseErrorCode.MissingMandatoryEvidence, 'blocking', 'expense.evidenceRefs', `Category "${String(category)}" requires one of [${allowedKinds.join(', ')}].`);
    }
  }

  // Layer 3: Policy Eligibility Non-Claim
  if (!isPlainRecord(e.policyNonClaim)) {
    addFinding(findings, VanExpenseErrorCode.PolicyOverrideForbidden, 'blocking', 'expense.policyNonClaim', 'policyNonClaim object is required.');
  } else {
    const pn = e.policyNonClaim;
    if (pn.layer !== 'policy_eligibility_non_claim') addFinding(findings, VanExpenseErrorCode.LayerConfusion, 'blocking', 'expense.policyNonClaim.layer', 'Expected layer "policy_eligibility_non_claim".');
    if (pn.evaluationState !== 'not_evaluated_in_p9') addFinding(findings, VanExpenseErrorCode.PolicyOverrideForbidden, 'blocking', 'expense.policyNonClaim.evaluationState', 'P9.14 cannot evaluate policy eligibility authoritatively.');
    const polRef = checkStrictId(pn.policyRefId, 'expense.policyNonClaim.policyRefId', findings, true);
    if (category === 'other_policy_approved' && polRef === null) {
      addFinding(findings, VanExpenseErrorCode.MissingPolicyRef, 'blocking', 'expense.policyNonClaim.policyRefId', 'Category "other_policy_approved" requires an explicit policyRefId.');
    }
    checkLiteralFlag(pn.policyLimitInvented, false, 'expense.policyNonClaim.policyLimitInvented', findings, VanExpenseErrorCode.PolicyOverrideForbidden, 'P9.14 must not invent policy limits.');
    checkLiteralFlag(pn.overridesPolicyLimit, false, 'expense.policyNonClaim.overridesPolicyLimit', findings, VanExpenseErrorCode.PolicyOverrideForbidden, 'P9.14 cannot override expense policy limits.');
  }

  // Layer 4: Approval Decision Non-Claim + SoD Self-Approval Guard
  if (!isPlainRecord(e.approvalNonClaim)) {
    addFinding(findings, VanExpenseErrorCode.UnsupportedApprovalClaim, 'blocking', 'expense.approvalNonClaim', 'approvalNonClaim object is required.');
  } else {
    const ap = e.approvalNonClaim;
    if (ap.layer !== 'approval_decision_non_claim') addFinding(findings, VanExpenseErrorCode.LayerConfusion, 'blocking', 'expense.approvalNonClaim.layer', 'Expected layer "approval_decision_non_claim".');
    if (ap.decisionState !== 'not_approved_in_p9') addFinding(findings, VanExpenseErrorCode.UnsupportedApprovalClaim, 'blocking', 'expense.approvalNonClaim.decisionState', 'P9.14 cannot approve expenses.');
    if (ap.approvalRefId !== null) addFinding(findings, VanExpenseErrorCode.UnsupportedApprovalClaim, 'blocking', 'expense.approvalNonClaim.approvalRefId', 'P9.14 cannot attach authoritative approval IDs.');
    if (ap.approverActorId !== null) {
      if (declarerActorId !== null && ap.approverActorId === declarerActorId) {
        addFinding(findings, VanExpenseErrorCode.SegregationOfDutiesViolation, 'blocking', 'expense.approvalNonClaim.approverActorId', 'Self-approval violates segregation of duties.');
      } else {
        addFinding(findings, VanExpenseErrorCode.UnsupportedApprovalClaim, 'blocking', 'expense.approvalNonClaim.approverActorId', 'P9.14 cannot record authoritative approver decisions.');
      }
    }
    if (ap.approvedAmountPaisa !== null) addFinding(findings, VanExpenseErrorCode.UnsupportedApprovalClaim, 'blocking', 'expense.approvalNonClaim.approvedAmountPaisa', 'approvedAmountPaisa must remain null in P9.14.');
    checkLiteralFlag(ap.isAuthoritativeApproval, false, 'expense.approvalNonClaim.isAuthoritativeApproval', findings, VanExpenseErrorCode.UnsupportedApprovalClaim, 'P9.14 cannot claim authoritative approval.');
  }

  // Layer 5: Financial Posting Non-Claim
  if (!isPlainRecord(e.financialPostingNonClaim)) {
    addFinding(findings, VanExpenseErrorCode.FinancialAuthorityForbidden, 'blocking', 'expense.financialPostingNonClaim', 'financialPostingNonClaim object is required.');
  } else {
    const fp = e.financialPostingNonClaim;
    if (fp.layer !== 'financial_posting_non_claim') addFinding(findings, VanExpenseErrorCode.LayerConfusion, 'blocking', 'expense.financialPostingNonClaim.layer', 'Expected layer "financial_posting_non_claim".');
    if (fp.postingState !== 'not_posted_in_p9') addFinding(findings, VanExpenseErrorCode.FinancialAuthorityForbidden, 'blocking', 'expense.financialPostingNonClaim.postingState', 'P9.14 cannot post financial entries.');
    if (fp.postedAmountPaisa !== null) addFinding(findings, VanExpenseErrorCode.FinancialAuthorityForbidden, 'blocking', 'expense.financialPostingNonClaim.postedAmountPaisa', 'postedAmountPaisa must remain null in P9.14.');
    checkLiteralFlag(fp.createsLedgerEntry, false, 'expense.financialPostingNonClaim.createsLedgerEntry', findings, VanExpenseErrorCode.FinancialAuthorityForbidden, 'P9.14 cannot create ledger entries.');
    checkLiteralFlag(fp.postsIntoKhata, false, 'expense.financialPostingNonClaim.postsIntoKhata', findings, VanExpenseErrorCode.FinancialAuthorityForbidden, 'P9.14 cannot post expenses into Khata.');
    checkLiteralFlag(fp.modifiesSupplierBalance, false, 'expense.financialPostingNonClaim.modifiesSupplierBalance', findings, VanExpenseErrorCode.SupplierBalanceForbidden, 'P9.14 cannot modify supplier balances.');
  }

  // Layer 6: Payment Settlement Non-Claim
  if (!isPlainRecord(e.paymentSettlementNonClaim)) {
    addFinding(findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'blocking', 'expense.paymentSettlementNonClaim', 'paymentSettlementNonClaim object is required.');
  } else {
    const ps = e.paymentSettlementNonClaim;
    if (ps.layer !== 'payment_settlement_non_claim') addFinding(findings, VanExpenseErrorCode.LayerConfusion, 'blocking', 'expense.paymentSettlementNonClaim.layer', 'Expected layer "payment_settlement_non_claim".');
    if (ps.settlementState !== 'not_settled_in_p9') addFinding(findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'blocking', 'expense.paymentSettlementNonClaim.settlementState', 'P9.14 cannot execute payment settlement.');
    if (ps.settledAmountPaisa !== null) addFinding(findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'blocking', 'expense.paymentSettlementNonClaim.settledAmountPaisa', 'settledAmountPaisa must remain null in P9.14.');
    checkLiteralFlag(ps.executesPayment, false, 'expense.paymentSettlementNonClaim.executesPayment', findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'P9.14 cannot execute payments.');
    checkLiteralFlag(ps.authorizesRefund, false, 'expense.paymentSettlementNonClaim.authorizesRefund', findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'P9.14 cannot authorize refunds.');
  }

  // Allocations
  if (!Array.isArray(e.allocations) || e.allocations.length > MAX_EXPENSE_ALLOCATIONS) {
    addFinding(findings, VanExpenseErrorCode.AllocationMismatch, 'blocking', 'expense.allocations', 'Invalid allocations array.');
  } else {
    const seenAllocIds = new Set<string>();
    let allocSum = 0n;
    for (let i = 0; i < e.allocations.length; i += 1) {
      const ap = `expense.allocations[${i}]`;
      const al: unknown = e.allocations[i];
      if (!isPlainRecord(al)) {
        addFinding(findings, VanExpenseErrorCode.AllocationMismatch, 'blocking', ap, 'Allocation must be a plain object.');
        continue;
      }
      const aId = checkStrictId(al.allocationId, `${ap}.allocationId`, findings);
      if (aId !== null) {
        if (seenAllocIds.has(aId)) {
          addFinding(findings, VanExpenseErrorCode.DuplicateAllocation, 'blocking', `${ap}.allocationId`, `Duplicate allocationId "${aId}".`);
        }
        seenAllocIds.add(aId);
      }
      checkTenantId(al.tenantId, ctx.expectedTenantId, `${ap}.tenantId`, findings);
      if (expenseId && al.expenseId !== expenseId) addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', `${ap}.expenseId`, 'Allocation expenseId mismatch.');
      if (vanTripId && al.vanTripId !== vanTripId) addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', `${ap}.vanTripId`, 'Allocation vanTripId mismatch.');
      if (vehicleRefId && al.vehicleRefId !== vehicleRefId) addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', `${ap}.vehicleRefId`, 'Allocation vehicleRefId mismatch.');
      checkText(al.costCenterRef, `${ap}.costCenterRef`, findings, { nullable: true, minLen: 2, maxLen: 64 });
      checkCurrency(al.currency, `${ap}.currency`, findings);
      const aAmt = checkSafePaisa(al.allocatedAmountPaisa, `${ap}.allocatedAmountPaisa`, findings, true);
      if (aAmt !== null) {
        allocSum += aAmt;
        if (allocSum > MAX_SAFE_EXPENSE_PAISA) {
          addFinding(findings, VanExpenseErrorCode.AmountOverflow, 'blocking', `${ap}.allocatedAmountPaisa`, 'Allocation sum overflows safe paisa ceiling.');
        }
      }
    }
    if (allocated !== null && allocSum !== allocated) {
      addFinding(findings, VanExpenseErrorCode.AllocationMismatch, 'blocking', 'expense.allocations', `Sum of allocations (${allocSum.toString()}) must equal allocatedAmountPaisa (${allocated.toString()}).`);
    }
  }

  // Offline replay metadata
  if (!isPlainRecord(e.offlineReplay)) {
    addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'expense.offlineReplay', 'offlineReplay metadata is required.');
  } else {
    const or = e.offlineReplay;
    const offOpId = checkStrictId(or.offlineOpId, 'expense.offlineReplay.offlineOpId', findings, true);
    if (typeof or.syncState !== 'string' || !OFFLINE_SYNC_STATES.has(or.syncState as VanExpenseOfflineSyncState)) {
      addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'expense.offlineReplay.syncState', 'Invalid offline syncState.');
    } else if (or.syncState !== 'online_declaration' && offOpId === null) {
      addFinding(findings, VanExpenseErrorCode.InvalidIdentifier, 'blocking', 'expense.offlineReplay.offlineOpId', 'Offline sync state requires offlineOpId.');
    }
    if (typeof or.attemptNumber !== 'number' || !Number.isSafeInteger(or.attemptNumber) || or.attemptNumber < 1) {
      addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'expense.offlineReplay.attemptNumber', 'Expected safe integer attemptNumber >= 1.');
    }
    const offDigest = typeof or.payloadDigestSha256 === 'string' && SHA256_HEX_RE.test(or.payloadDigestSha256) ? or.payloadDigestSha256 : null;
    if (offDigest === null) {
      addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'expense.offlineReplay.payloadDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
    } else if (offOpId !== null && ctx.priorOfflineOpDigests?.has(offOpId)) {
      const priorOff = ctx.priorOfflineOpDigests.get(offOpId);
      if (priorOff !== offDigest) {
        addFinding(findings, VanExpenseErrorCode.OfflineReplayMutation, 'blocking', 'expense.offlineReplay.payloadDigestSha256', `Offline replay "${offOpId}" payload digest mutated.`);
      } else {
        addFinding(findings, VanExpenseErrorCode.DuplicateOperationId, 'blocking', 'expense.offlineReplay.offlineOpId', `Duplicate offlineOpId "${offOpId}".`);
      }
    }
    const recOff = checkIsoUtc(or.recordedOfflineAtUtc, 'expense.offlineReplay.recordedOfflineAtUtc', findings, true);
    const repOff = checkIsoUtc(or.replayedAtUtc, 'expense.offlineReplay.replayedAtUtc', findings, true);
    if (recOff !== null && repOff !== null && compareIsoUtc(recOff, repOff) > 0) {
      addFinding(findings, VanExpenseErrorCode.InvalidChronology, 'blocking', 'expense.offlineReplay.replayedAtUtc', 'replayedAtUtc cannot precede recordedOfflineAtUtc.');
    }
    checkLiteralFlag(or.isDurableQueueVerified, false, 'expense.offlineReplay.isDurableQueueVerified', findings, VanExpenseErrorCode.NonClaimBoundaryViolation, 'Durable offline queue is not verified in P9.14.');
  }

  // Chronology, version & root non-claims
  const createdAt = checkIsoUtc(e.createdAtUtc, 'expense.createdAtUtc', findings);
  const updatedAt = checkIsoUtc(e.updatedAtUtc, 'expense.updatedAtUtc', findings);
  if (createdAt !== null && updatedAt !== null && compareIsoUtc(createdAt, updatedAt) > 0) {
    addFinding(findings, VanExpenseErrorCode.InvalidChronology, 'blocking', 'expense.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  if (typeof e.version !== 'number' || !Number.isSafeInteger(e.version) || e.version < 1) {
    addFinding(findings, VanExpenseErrorCode.InvalidVersion, 'blocking', 'expense.version', 'Expected safe integer >= 1.');
  }

  checkLiteralFlag(e.createsFinancialLedgerEntries, false, 'expense.createsFinancialLedgerEntries', findings, VanExpenseErrorCode.FinancialAuthorityForbidden, 'P9.14 cannot create financial ledger entries.');
  checkLiteralFlag(e.postsIntoKhata, false, 'expense.postsIntoKhata', findings, VanExpenseErrorCode.FinancialAuthorityForbidden, 'P9.14 cannot post expenses into Khata.');
  checkLiteralFlag(e.executesPayments, false, 'expense.executesPayments', findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'P9.14 cannot execute payments.');
  checkLiteralFlag(e.authorizesRefunds, false, 'expense.authorizesRefunds', findings, VanExpenseErrorCode.PaymentAuthorityForbidden, 'P9.14 cannot authorize refunds.');
  checkLiteralFlag(e.approvesExpenses, false, 'expense.approvesExpenses', findings, VanExpenseErrorCode.UnsupportedApprovalClaim, 'P9.14 cannot approve expenses.');
  checkLiteralFlag(e.modifiesSupplierBalances, false, 'expense.modifiesSupplierBalances', findings, VanExpenseErrorCode.SupplierBalanceForbidden, 'P9.14 cannot modify supplier balances.');
  checkLiteralFlag(e.enablesWarehousePosting, false, 'expense.enablesWarehousePosting', findings, VanExpenseErrorCode.NonClaimBoundaryViolation, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(e.providesConcurrencySafety, false, 'expense.providesConcurrencySafety', findings, VanExpenseErrorCode.NonClaimBoundaryViolation, 'Pure contract provides no concurrency safety.');

  const blocking = findings.filter((f) => f.severity === 'blocking');
  if (blocking.length === 0) {
    if (e.status === 'DISPUTED') return buildResult('DISPUTED');
    if (e.status === 'REJECTED_DECLARED') return buildResult('REJECTED_DECLARED');
    if (e.status === 'READY_FOR_APPROVAL_REVALIDATION') return buildResult('READY_FOR_APPROVAL_REVALIDATION');
    if (e.status === 'READY_FOR_P6_FINANCIAL_REVALIDATION') return buildResult('READY_FOR_P6_FINANCIAL_REVALIDATION');
    return buildResult('READY_FOR_POLICY_REVALIDATION');
  }
  const onlyMissing = blocking.every((f) => f.code === VanExpenseErrorCode.MissingMandatoryEvidence);
  return buildResult(onlyMissing ? 'INCOMPLETE' : 'BLOCKED');
}

// ---------------------------------------------------------------------------
// Lifecycle Transition Validator (SoD enforced)
// ---------------------------------------------------------------------------

export function validateVanExpenseTransition(
  raw: unknown,
  current: VanExpenseDeclarationRecord,
  ctx: VanExpenseValidationContext,
): VanExpenseResult<TransitionVanExpenseRequest> {
  const findings: VanExpenseFinding[] = [];
  if (!scanHostileInput(raw, 'transitionVanExpense', findings)) {
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== VAN_EXPENSE_CONTRACT_VERSION) {
    addFinding(findings, VanExpenseErrorCode.MalformedInput, 'blocking', 'transitionVanExpense.contractVersion', `Expected "${VAN_EXPENSE_CONTRACT_VERSION}".`);
  }
  checkStrictId(r.operationId, 'transitionVanExpense.operationId', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionVanExpense.tenantId', findings);
  if (r.expenseId !== current.expenseId) {
    addFinding(findings, VanExpenseErrorCode.ReferenceMismatch, 'blocking', 'transitionVanExpense.expenseId', 'expenseId mismatch.');
  }
  if (typeof r.expectedVersion !== 'number' || r.expectedVersion !== current.version) {
    addFinding(findings, VanExpenseErrorCode.InvalidVersion, 'blocking', 'transitionVanExpense.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  const reqActorId = checkStrictId(r.requestedByActorId, 'transitionVanExpense.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'transitionVanExpense.requestedByActorKind', findings);
  const roleOk = typeof r.requestedByRole === 'string' && ACTOR_ROLES.has(r.requestedByRole as VanExpenseActorRole);
  if (!roleOk) addFinding(findings, VanExpenseErrorCode.InvalidStatus, 'blocking', 'transitionVanExpense.requestedByRole', 'Invalid role.');
  checkIsoUtc(r.requestedAtUtc, 'transitionVanExpense.requestedAtUtc', findings);

  if (EXPENSE_TERMINAL_STATUSES.has(current.status)) {
    addFinding(findings, VanExpenseErrorCode.TerminalStateLocked, 'blocking', 'current.status', `Status "${current.status}" is terminal.`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  if (typeof r.targetStatus !== 'string' || !EXPENSE_STATUSES.has(r.targetStatus as VanExpenseDeclarationStatus)) {
    addFinding(findings, VanExpenseErrorCode.InvalidStatus, 'blocking', 'transitionVanExpense.targetStatus', 'Invalid targetStatus.');
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  const rule = EXPENSE_TRANSITION_RULES.find(
    (x) => x.fromStatus === current.status && x.toStatus === r.targetStatus,
  );
  if (!rule) {
    addFinding(findings, VanExpenseErrorCode.InvalidTransition, 'blocking', 'transitionVanExpense.targetStatus', `Transition "${current.status}" -> "${r.targetStatus}" is not permitted.`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  if (roleOk && !rule.authorizedRoles.includes(r.requestedByRole as VanExpenseActorRole)) {
    addFinding(findings, VanExpenseErrorCode.InvalidTransition, 'blocking', 'transitionVanExpense.requestedByRole', `Role "${String(r.requestedByRole)}" cannot execute this transition.`);
  }
  if (
    reqActorId !== null &&
    reqActorId === current.declaration.declarerActorId &&
    (r.targetStatus === 'READY_FOR_APPROVAL_REVALIDATION' ||
      r.targetStatus === 'READY_FOR_P6_FINANCIAL_REVALIDATION' ||
      r.targetStatus === 'REJECTED_DECLARED')
  ) {
    addFinding(findings, VanExpenseErrorCode.SegregationOfDutiesViolation, 'blocking', 'transitionVanExpense.requestedByActorId', 'Declarer cannot advance or reject their own expense (SoD).');
  }
  const reason = checkText(r.reason, 'transitionVanExpense.reason', findings, { nullable: true, minLen: 3 });
  if (rule.requiresReason && reason === null) {
    addFinding(findings, VanExpenseErrorCode.InvalidTransition, 'blocking', 'transitionVanExpense.reason', `Transition to "${r.targetStatus}" requires a reason.`);
  }
  if (READINESS_STATUSES.has(r.targetStatus as VanExpenseDeclarationStatus)) {
    const evalRes = evaluateVanExpenseDeclaration(current, ctx);
    for (const bf of evalRes.blockingIssues) findings.push(bf);
  }
  if (findings.length === 0) {
    return Object.freeze({
      ok: true,
      value: raw as TransitionVanExpenseRequest,
      findings: Object.freeze([] as const),
    });
  }
  return Object.freeze({ ok: false, findings: Object.freeze(findings) });
}

// ---------------------------------------------------------------------------
// Deterministic Category / Trip / Vehicle Reconciliation Summary Builder
// ---------------------------------------------------------------------------

export function buildVanExpenseReconciliationSummary(
  params: {
    readonly summaryId: VanExpenseSummaryId;
    readonly businessDateIso: string;
  },
  expenses: readonly VanExpenseDeclarationRecord[],
  ctx: VanExpenseValidationContext,
): VanExpenseResult<VanExpenseReconciliationSummary> {
  const findings: VanExpenseFinding[] = [];
  if (!ISO_DATE_RE.test(params.businessDateIso)) {
    addFinding(findings, VanExpenseErrorCode.InvalidTimestamp, 'blocking', 'summary.businessDateIso', 'Expected YYYY-MM-DD businessDateIso.');
  }
  if (expenses.length > MAX_EXPENSE_SUMMARY_ITEMS) {
    addFinding(findings, VanExpenseErrorCode.PayloadOversized, 'blocking', 'summary.expenses', `Exceeds max summary items (${MAX_EXPENSE_SUMMARY_ITEMS}).`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }

  let declaredTotal = 0n;
  let allocatedTotal = 0n;
  let unallocatedTotal = 0n;
  let disputedTotal = 0n;
  let rejectedTotal = 0n;
  let incompleteCount = 0;
  let blockedCount = 0;
  let duplicateCount = 0;

  const categoryTotals: Partial<Record<VanOperationalExpenseCategory, bigint>> = {};
  const tripTotals: Record<string, bigint> = {};
  const vehicleTotals: Record<string, bigint> = {};
  const seenExpenseIds = new Set<string>();
  const expenseIds: VanExpenseDeclarationRecord['expenseId'][] = [];
  const priorEvRefs = new Map<string, string>(ctx.priorEvidenceRefOwners);
  const priorEvDigests = new Map<string, string>(ctx.priorEvidenceDigestOwners);

  for (let i = 0; i < expenses.length; i += 1) {
    const rec = expenses[i];
    if (seenExpenseIds.has(rec.expenseId)) {
      duplicateCount += 1;
      addFinding(findings, VanExpenseErrorCode.DuplicateExpense, 'blocking', `summary.expenses[${i}].expenseId`, `Duplicate expense "${rec.expenseId}" in summary.`);
      continue;
    }
    seenExpenseIds.add(rec.expenseId);
    expenseIds.push(rec.expenseId);

    const evalRes = evaluateVanExpenseDeclaration(rec, {
      ...ctx,
      expectedVehicleRefId: undefined,
      expectedVanTripId: undefined,
      expectedDeliveryRouteId: undefined,
      expectedDeliveryTripId: undefined,
      priorEvidenceRefOwners: priorEvRefs,
      priorEvidenceDigestOwners: priorEvDigests,
    });
    for (const ev of rec.evidenceRefs) {
      priorEvRefs.set(ev.evidenceRefId, rec.expenseId);
      priorEvDigests.set(ev.digestSha256, rec.expenseId);
    }

    if (evalRes.computedStatus === 'BLOCKED') blockedCount += 1;
    if (evalRes.computedStatus === 'INCOMPLETE') incompleteCount += 1;

    declaredTotal += rec.declaredAmountPaisa;
    allocatedTotal += rec.allocatedAmountPaisa;
    unallocatedTotal += rec.unallocatedAmountPaisa;
    if (rec.status === 'DISPUTED') disputedTotal += rec.declaredAmountPaisa;
    if (rec.status === 'REJECTED_DECLARED') rejectedTotal += rec.declaredAmountPaisa;

    categoryTotals[rec.category] = (categoryTotals[rec.category] ?? 0n) + rec.declaredAmountPaisa;
    tripTotals[rec.vanTripId] = (tripTotals[rec.vanTripId] ?? 0n) + rec.declaredAmountPaisa;
    vehicleTotals[rec.vehicleRefId] = (vehicleTotals[rec.vehicleRefId] ?? 0n) + rec.declaredAmountPaisa;
  }

  if (
    declaredTotal > MAX_SAFE_EXPENSE_PAISA ||
    allocatedTotal + unallocatedTotal > MAX_SAFE_EXPENSE_PAISA
  ) {
    addFinding(findings, VanExpenseErrorCode.AmountOverflow, 'blocking', 'summary.declaredTotalPaisa', 'Summary total overflows safe paisa ceiling.');
  }

  if (findings.length > 0) {
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }

  let reconciliationStatus: VanExpenseReconciliationStatus = 'DECLARED_BALANCED';
  if (blockedCount > 0) reconciliationStatus = 'BLOCKED';
  else if (incompleteCount > 0) reconciliationStatus = 'INCOMPLETE';
  else if (disputedTotal > 0n || rejectedTotal > 0n) reconciliationStatus = 'DISCREPANCY_OR_DISPUTED_OPEN';

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      contractVersion: VAN_EXPENSE_CONTRACT_VERSION,
      summaryId: params.summaryId,
      tenantId: ctx.expectedTenantId as VanExpenseReconciliationSummary['tenantId'],
      businessDateIso: params.businessDateIso,
      currency: SUPPORTED_COST_CURRENCY,
      expenseIds: Object.freeze(expenseIds),
      declaredTotalPaisa: declaredTotal as PaisaAmount,
      allocatedTotalPaisa: allocatedTotal as PaisaAmount,
      unallocatedTotalPaisa: unallocatedTotal as PaisaAmount,
      disputedTotalPaisa: disputedTotal as PaisaAmount,
      rejectedTotalPaisa: rejectedTotal as PaisaAmount,
      categoryTotalsPaisa: Object.freeze(categoryTotals as Partial<Record<VanOperationalExpenseCategory, PaisaAmount>>),
      tripTotalsPaisa: Object.freeze(tripTotals as Record<string, PaisaAmount>),
      vehicleTotalsPaisa: Object.freeze(vehicleTotals as Record<string, PaisaAmount>),
      incompleteCount,
      blockedCount,
      duplicateCount,
      reconciliationStatus,
      authoritativeApprovedTotalPaisa: null,
      authoritativePostedTotalPaisa: null,
      isAuthoritativeFinancialClose: false,
      postsIntoKhata: false,
      executesPayments: false,
    }),
    findings: Object.freeze([] as const),
  });
}
