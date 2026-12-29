/**
 * P9.17 — Pure, Fail-Closed Cash, Expense & Settlement Reconciliation Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators and exact
 * integer-paisa (`BigInt` `PaisaAmount`, `PKR`) calculators over
 * `src/shared/vanSettlementReconciliationContracts.ts`:
 * - Enforces exact BigInt paisa math bounded by `MAX_SAFE_SETTLEMENT_PAISA`.
 * - Rejects floats, unsafe numbers, negative amounts, and non-PKR currency.
 * - Strictly separates declared, evidenced, verified_ref, and
 *   authoritative_confirmed amounts.
 * - Excludes non-cash payments, unverified expenses, pending refunds, unconfirmed
 *   handovers, and unverified collection declarations from expected closing cash.
 * - Never merges distinct payment records; classifies duplicates, mismatches,
 *   missing receipt refs, unknown outcomes, and tenant/customer mismatches.
 * - Enforces explicit `authorityConfirmationRef` for `SETTLED`.
 * - Hostile-input scanner blocking prototype pollution, getter traps, symbols,
 *   circular refs, and financial-posting / receipt-issuance bypass keys.
 * - Zero `Date.now`, `new Date`, `Math.random`, DOM, or Node I/O.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { asPaisa, type PaisaAmount } from './money.ts';
import type { PaymentMethod } from './salesOrderContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  MAX_SAFE_SETTLEMENT_PAISA,
  MAX_SETTLEMENT_EVIDENCE_PER_TXN,
  MAX_SETTLEMENT_TEXT_LENGTH,
  MAX_SETTLEMENT_TXNS,
  NON_CASH_PAYMENT_METHODS,
  VAN_SETTLEMENT_CLASSIFICATIONS,
  VAN_SETTLEMENT_CURRENCY,
  VAN_SETTLEMENT_RECON_CONTRACT_VERSION,
  VAN_SETTLEMENT_RECON_NON_CLAIMS,
  VAN_SETTLEMENT_STATUSES,
  VAN_SETTLEMENT_TERMINAL_STATUSES,
  VAN_SETTLEMENT_TRANSITION_ROLES,
  VAN_SETTLEMENT_TRANSITION_RULES,
  VAN_SETTLEMENT_TXN_KINDS,
  VAN_SETTLEMENT_VERIFICATION_TIERS,
  VanSettlementReconErrorCode,
  type TransitionVanSettlementRequest,
  type VanSettlementAuthorityAvailability,
  type VanSettlementReconciliationResult,
  type VanSettlementSessionRecord,
  type VanSettlementStatus,
  type VanSettlementTxnClassification,
  type VanSettlementTxnEntry,
  type VanSettlementTxnEvaluation,
} from './vanSettlementReconciliationContracts.ts';

// ---------------------------------------------------------------------------
// Public Result & Context Types
// ---------------------------------------------------------------------------

export interface VanSettlementFinding {
  readonly code: VanSettlementReconErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanSettlementResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanSettlementFinding[] };

export interface VanSettlementValidationContext {
  readonly expectedTenantId: string;
  readonly expectedVehicleRefId: string;
  readonly currentAsOfUtc: string;
  readonly requireOpeningCash?: boolean;
  readonly requireClosingPhysicalCash?: boolean;
}

export interface VanSettlementTransitionOutcome {
  readonly sessionId: TransitionVanSettlementRequest['sessionId'];
  readonly fromStatus: VanSettlementStatus;
  readonly toStatus: VanSettlementStatus;
  readonly nextVersion: number;
  readonly isTerminalTarget: boolean;
}

// ---------------------------------------------------------------------------
// Internal Constants & Pure Helpers
// ---------------------------------------------------------------------------

const SAFE_ID_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const VALID_PAYMENT_METHODS = new Set<PaymentMethod>([
  'cash',
  'bank_transfer',
  'cheque',
  'digital_wallet',
  'other_unverified',
]);

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 4_000;

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'issuereceipt',
  'createreceipt',
  'postpayment',
  'updatekhata',
  'postgl',
  'postar',
  'approveexpense',
  'authorizerefund',
  'modifycustomerbalance',
  'modifysupplierbalance',
  'deductfromemployeepay',
  'deductfromsalary',
  'autoresolvefinancial',
  'bypassauth',
  'bypasssod',
  'bypassidempotency',
  'marksettled',
  'forcesettled',
  'treatdeclarationasreceipt',
  'enablewarehouseposting',
]);

const REQUIRED_NON_CLAIM_FALSE_KEYS: readonly (keyof typeof VAN_SETTLEMENT_RECON_NON_CLAIMS)[] = [
  'issuesReceipts',
  'postsPayments',
  'updatesCustomerKhata',
  'postsGlOrArEntries',
  'approvesExpenses',
  'authorizesRefunds',
  'modifiesSupplierOrCustomerBalances',
  'treatsCashDeclarationsAsReceipts',
  'treatsSettlementReadinessAsSettlement',
  'deductsShortagesFromEmployeePay',
  'autoResolvesFinancialDiscrepancies',
  'bypassesServerAuthOrIdempotency',
  'isLiveSettlement',
  'isPersisted',
  'enablesWarehousePosting',
];

function addFinding(
  findings: VanSettlementFinding[],
  code: VanSettlementReconErrorCode,
  path: string,
  message: string,
  severity: 'blocking' | 'warning' = 'blocking',
): void {
  findings.push({ code, severity, path, message });
}

function finalize<T>(value: T, findings: VanSettlementFinding[]): VanSettlementResult<T> {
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

function isNonEmptySafeString(value: unknown, maxLen: number = MAX_SETTLEMENT_TEXT_LENGTH): value is string {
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

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafePositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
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

function safeAddPaisa(
  a: bigint,
  b: bigint,
  path: string,
  findings: VanSettlementFinding[],
): bigint {
  const sum = a + b;
  if (sum > MAX_SAFE_SETTLEMENT_PAISA || sum < -MAX_SAFE_SETTLEMENT_PAISA) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.AmountOverflow,
      path,
      'Integer paisa arithmetic overflowed safe monetary bounds.',
    );
    return a;
  }
  return sum;
}

function pushUnique(
  list: VanSettlementTxnClassification[],
  c: VanSettlementTxnClassification,
): void {
  if (!list.includes(c)) list.push(c);
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VanSettlementFinding[],
): boolean {
  let nodeCount = 0;
  const seen = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.HostileInput,
        path,
        `Input exceeds maximum nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      addFinding(
        findings,
        VanSettlementReconErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}'.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (seen.has(node)) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.HostileInput,
        path,
        'Circular reference detected.',
      );
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.HostileInput,
        path,
        `Input exceeds max node count (${MAX_SCAN_NODES}).`,
      );
      ok = false;
      return;
    }
    seen.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.HostileInput,
        path,
        'Symbol keys are forbidden.',
      );
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(
          findings,
          VanSettlementReconErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype key '${key}'.`,
        );
        ok = false;
        return;
      }
      const normKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (CLIENT_BYPASS_KEYS.has(normKey)) {
        addFinding(
          findings,
          VanSettlementReconErrorCode.FinancialBypassForbidden,
          `${path}.${key}`,
          `Forbidden financial-posting / receipt-issuance bypass key '${key}'.`,
        );
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        addFinding(
          findings,
          VanSettlementReconErrorCode.HostileInput,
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
  }

  visit(root, rootPath, 0);
  return ok;
}

function validateNonClaims(
  nonClaims: unknown,
  path: string,
  findings: VanSettlementFinding[],
): void {
  if (!isRecord(nonClaims)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.NonClaimBoundaryBreach,
      path,
      'authorityNonClaims is required.',
    );
    return;
  }
  for (const key of REQUIRED_NON_CLAIM_FALSE_KEYS) {
    if (nonClaims[key] !== false) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.NonClaimBoundaryBreach,
        `${path}.${key}`,
        `Non-claim invariant '${key}' must strictly be false.`,
      );
    }
  }
  if (nonClaims.warehousePostingFlag !== 'WAREHOUSE_POSTING_DISABLED') {
    addFinding(
      findings,
      VanSettlementReconErrorCode.NonClaimBoundaryBreach,
      `${path}.warehousePostingFlag`,
      "warehousePostingFlag must remain 'WAREHOUSE_POSTING_DISABLED'.",
    );
  }
  if (nonClaims.aiAuthorityLevel !== VAN_SETTLEMENT_RECON_NON_CLAIMS.aiAuthorityLevel) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.AiActorForbidden,
      `${path}.aiAuthorityLevel`,
      'aiAuthorityLevel must remain AiAuthorityLevel.None.',
    );
  }
}

function validateAuthorityConfirmation(
  conf: unknown,
  session: { readonly sessionId: string; readonly tenantId: string; readonly currency: string },
  path: string,
  findings: VanSettlementFinding[],
): void {
  if (!isRecord(conf)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.SettlementWithoutAuthorityConfirmation,
      path,
      'Valid authorityConfirmationRef object is required for SETTLED status.',
    );
    return;
  }
  if (!isSafeIdentifier(conf.confirmationId)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.SettlementWithoutAuthorityConfirmation,
      `${path}.confirmationId`,
      'Invalid confirmationId.',
    );
  }
  if (conf.isAuthoritativeConfirmation !== true) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.SettlementWithoutAuthorityConfirmation,
      `${path}.isAuthoritativeConfirmation`,
      'authorityConfirmationRef.isAuthoritativeConfirmation must strictly be true.',
    );
  }
  if (conf.sessionId !== session.sessionId) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.SettlementWithoutAuthorityConfirmation,
      `${path}.sessionId`,
      'authorityConfirmationRef.sessionId does not match session.',
    );
  }
  if (conf.tenantId !== session.tenantId) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.TenantMismatch,
      `${path}.tenantId`,
      'authorityConfirmationRef.tenantId does not match session.',
    );
  }
  if (conf.currency !== session.currency) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.InvalidCurrency,
      `${path}.currency`,
      'authorityConfirmationRef.currency does not match session.',
    );
  }
  if (typeof conf.confirmedNetCashPaisa !== 'bigint') {
    addFinding(
      findings,
      VanSettlementReconErrorCode.InvalidMoneyType,
      `${path}.confirmedNetCashPaisa`,
      'confirmedNetCashPaisa must be an exact BigInt PaisaAmount.',
    );
  }
  if (!isSha256Hex(conf.confirmationDigestSha256)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.SettlementWithoutAuthorityConfirmation,
      `${path}.confirmationDigestSha256`,
      'confirmationDigestSha256 must be a lowercase 64-hex SHA-256 digest.',
    );
  }
  if (!isValidIsoUtcTimestamp(conf.confirmedAtUtc)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.InvalidTimestamp,
      `${path}.confirmedAtUtc`,
      'confirmedAtUtc must be valid ISO-8601 UTC.',
    );
  }
}

// ---------------------------------------------------------------------------
// 1. Authority Availability Gate (Fail-Closed)
// ---------------------------------------------------------------------------

export function assertVanSettlementAuthorityAvailable(
  availability: unknown,
): VanSettlementResult<VanSettlementAuthorityAvailability> {
  const findings: VanSettlementFinding[] = [];
  if (!scanHostileInput(availability, 'availability', findings)) {
    return finalize(null as unknown as VanSettlementAuthorityAvailability, findings);
  }
  if (!isRecord(availability)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.AuthorityUnavailable,
      'availability',
      'Authority availability descriptor must be an object.',
    );
    return finalize(null as unknown as VanSettlementAuthorityAvailability, findings);
  }
  const keys = [
    'p6ReceiptAuthorityAdapter',
    'p6PaymentPostingAdapter',
    'p6ExpenseApprovalAdapter',
    'p6RefundAuthorityAdapter',
    'cashierHandoverAdapter',
    'auditSinkAdapter',
  ] as const;
  for (const key of keys) {
    if (availability[key] !== 'available') {
      addFinding(
        findings,
        VanSettlementReconErrorCode.AuthorityUnavailable,
        `availability.${key}`,
        `Required financial adapter '${key}' is '${String(availability[key])}'.`,
      );
    }
  }
  if (availability.isLiveSettlementEnabled !== false) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.FinancialBypassForbidden,
      'availability.isLiveSettlementEnabled',
      'P9.17 must never claim live settlement execution capability.',
    );
  }
  return finalize(availability as unknown as VanSettlementAuthorityAvailability, findings);
}

// ---------------------------------------------------------------------------
// 2. Full Settlement Session Validator & Exact Cash/Expense Reconciler
// ---------------------------------------------------------------------------

export function validateAndReconcileVanSettlement(
  session: unknown,
  context: VanSettlementValidationContext,
): VanSettlementResult<VanSettlementReconciliationResult> {
  const findings: VanSettlementFinding[] = [];
  if (!scanHostileInput(session, 'session', findings)) {
    return finalize(null as unknown as VanSettlementReconciliationResult, findings);
  }
  if (!isRecord(session)) {
    addFinding(findings, VanSettlementReconErrorCode.MalformedInput, 'session', 'Session must be an object.');
    return finalize(null as unknown as VanSettlementReconciliationResult, findings);
  }

  const s = session as unknown as VanSettlementSessionRecord;

  if (s.contractVersion !== VAN_SETTLEMENT_RECON_CONTRACT_VERSION) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.MalformedInput,
      'session.contractVersion',
      `contractVersion must equal '${VAN_SETTLEMENT_RECON_CONTRACT_VERSION}'.`,
    );
  }
  if (
    !isSafeIdentifier(s.sessionId) ||
    !isSafeIdentifier(s.settlementId) ||
    !isSafeIdentifier(s.cashReconciliationId)
  ) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.MalformedInput,
      'session.ids',
      'sessionId, settlementId, and cashReconciliationId must be valid safe identifiers.',
    );
  }
  if (s.tenantId !== context.expectedTenantId) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.TenantMismatch,
      'session.tenantId',
      `Session tenantId '${String(s.tenantId)}' mismatches expected '${context.expectedTenantId}'.`,
    );
  }
  if (s.vehicleRefId !== context.expectedVehicleRefId) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.VehicleMismatch,
      'session.vehicleRefId',
      `Session vehicleRefId '${String(s.vehicleRefId)}' mismatches expected '${context.expectedVehicleRefId}'.`,
    );
  }
  if (s.currency !== VAN_SETTLEMENT_CURRENCY) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.InvalidCurrency,
      'session.currency',
      `Unsupported currency '${String(s.currency)}'; expected '${VAN_SETTLEMENT_CURRENCY}'.`,
    );
  }
  if (!isSafePositiveInt(s.version)) {
    addFinding(findings, VanSettlementReconErrorCode.MalformedInput, 'session.version', 'version must be a positive int.');
  }
  if (!(VAN_SETTLEMENT_STATUSES as readonly string[]).includes(s.status)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.MalformedInput,
      'session.status',
      `Invalid settlement status '${String(s.status)}'.`,
    );
  }
  if (s.preparedByActorKind === ActorKind.AiAgent) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.AiActorForbidden,
      'session.preparedByActorKind',
      'AI agents are forbidden from preparing cash/settlement reconciliations.',
    );
  } else if (
    s.preparedByActorKind !== ActorKind.HumanUser &&
    s.preparedByActorKind !== ActorKind.ServiceAccount
  ) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.MalformedInput,
      'session.preparedByActorKind',
      `Invalid preparedByActorKind '${String(s.preparedByActorKind)}'.`,
    );
  }

  const openMs = parseIsoUtcEpochMs(s.openedAtUtc);
  const closeMs = parseIsoUtcEpochMs(s.closedAtUtc);
  const asOfMs = parseIsoUtcEpochMs(context.currentAsOfUtc);
  if (openMs === null || closeMs === null || asOfMs === null) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.InvalidTimestamp,
      'session.timestamps',
      'openedAtUtc, closedAtUtc, and currentAsOfUtc must be valid ISO-8601 UTC.',
    );
  } else if (closeMs < openMs) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.InvalidChronology,
      'session.closedAtUtc',
      'closedAtUtc must not precede openedAtUtc.',
    );
  }

  if (s.status === 'SETTLED') {
    validateAuthorityConfirmation(
      s.authorityConfirmationRef,
      { sessionId: s.sessionId, tenantId: s.tenantId, currency: s.currency },
      'session.authorityConfirmationRef',
      findings,
    );
  }

  validateNonClaims(s.authorityNonClaims, 'session.authorityNonClaims', findings);

  if (!Array.isArray(s.transactions)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.MalformedInput,
      'session.transactions',
      'transactions must be an array.',
    );
    return finalize(null as unknown as VanSettlementReconciliationResult, findings);
  }
  if (s.transactions.length > MAX_SETTLEMENT_TXNS) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.TxnLimitExceeded,
      'session.transactions',
      `Transaction count exceeds max (${MAX_SETTLEMENT_TXNS}).`,
    );
    return finalize(null as unknown as VanSettlementReconciliationResult, findings);
  }

  const txnById = new Map<string, VanSettlementTxnEntry>();
  const seenReceiptIds = new Set<string>();
  const seenCollectionDeclIds = new Set<string>();
  const seenEvidenceDigests = new Set<string>();

  // First pass: validate per-transaction integrity & detect duplicates
  for (let i = 0; i < s.transactions.length; i += 1) {
    const tx = s.transactions[i];
    const tp = `session.transactions[${i}]`;

    if (!isSafeIdentifier(tx.txnId)) {
      addFinding(findings, VanSettlementReconErrorCode.MalformedInput, `${tp}.txnId`, 'Invalid txnId.');
      continue;
    }
    if (txnById.has(tx.txnId)) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.DuplicateTxnId,
        `${tp}.txnId`,
        `Duplicate txnId '${tx.txnId}'.`,
      );
      continue;
    }
    txnById.set(tx.txnId, tx);

    if (tx.tenantId !== s.tenantId) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.TenantMismatch,
        `${tp}.tenantId`,
        `Transaction tenantId '${tx.tenantId}' mismatches session '${s.tenantId}'.`,
      );
    }
    if (tx.vehicleRefId !== s.vehicleRefId) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.VehicleMismatch,
        `${tp}.vehicleRefId`,
        `Transaction vehicleRefId '${tx.vehicleRefId}' mismatches session '${s.vehicleRefId}'.`,
      );
    }
    if (tx.currency !== s.currency) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.InvalidCurrency,
        `${tp}.currency`,
        `Transaction currency '${tx.currency}' mismatches session '${s.currency}'.`,
      );
    }
    if (!VALID_PAYMENT_METHODS.has(tx.paymentMethod)) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.MalformedInput,
        `${tp}.paymentMethod`,
        `Invalid paymentMethod '${String(tx.paymentMethod)}'.`,
      );
    }
    if (!(VAN_SETTLEMENT_TXN_KINDS as readonly string[]).includes(tx.kind)) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.MalformedInput,
        `${tp}.kind`,
        `Invalid transaction kind '${String(tx.kind)}'.`,
      );
    }
    if (!(VAN_SETTLEMENT_VERIFICATION_TIERS as readonly string[]).includes(tx.verificationTier)) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.MalformedInput,
        `${tp}.verificationTier`,
        `Invalid verificationTier '${String(tx.verificationTier)}'.`,
      );
    }
    if (!isValidIsoUtcTimestamp(tx.occurredAtUtc)) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.InvalidTimestamp,
        `${tp}.occurredAtUtc`,
        'occurredAtUtc must be valid ISO-8601 UTC.',
      );
    }

    // Strict BigInt paisa validation
    if (typeof tx.amountPaisa !== 'bigint') {
      addFinding(
        findings,
        VanSettlementReconErrorCode.InvalidMoneyType,
        `${tp}.amountPaisa`,
        'amountPaisa must be an exact BigInt PaisaAmount (floats/numbers rejected).',
      );
      continue;
    }
    if (tx.amountPaisa < 0n) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.NegativeAmountForbidden,
        `${tp}.amountPaisa`,
        'Transaction amountPaisa must not be negative.',
      );
      continue;
    }
    if (tx.amountPaisa > MAX_SAFE_SETTLEMENT_PAISA) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.AmountOverflow,
        `${tp}.amountPaisa`,
        'Transaction amountPaisa exceeds MAX_SAFE_SETTLEMENT_PAISA.',
      );
      continue;
    }

    // Evidence checks
    if (!Array.isArray(tx.evidenceRefs)) {
      addFinding(findings, VanSettlementReconErrorCode.MalformedInput, `${tp}.evidenceRefs`, 'evidenceRefs must be an array.');
    } else {
      if (tx.evidenceRefs.length > MAX_SETTLEMENT_EVIDENCE_PER_TXN) {
        addFinding(
          findings,
          VanSettlementReconErrorCode.TxnLimitExceeded,
          `${tp}.evidenceRefs`,
          `evidenceRefs exceeds max (${MAX_SETTLEMENT_EVIDENCE_PER_TXN}).`,
        );
      }
      for (let e = 0; e < tx.evidenceRefs.length; e += 1) {
        const ev = tx.evidenceRefs[e];
        if (!isSafeIdentifier(ev.evidenceId) || !isSha256Hex(ev.digestSha256)) {
          addFinding(
            findings,
            VanSettlementReconErrorCode.MalformedInput,
            `${tp}.evidenceRefs[${e}]`,
            'Evidence requires safe evidenceId and lowercase SHA-256 hex digest.',
          );
          continue;
        }
        if (ev.tenantId !== tx.tenantId) {
          addFinding(
            findings,
            VanSettlementReconErrorCode.TenantMismatch,
            `${tp}.evidenceRefs[${e}].tenantId`,
            'Evidence tenantId does not match transaction tenantId.',
          );
        }
        if (ev.isAuthoritativeReceipt !== false) {
          addFinding(
            findings,
            VanSettlementReconErrorCode.DeclarationAsAuthoritative,
            `${tp}.evidenceRefs[${e}].isAuthoritativeReceipt`,
            'Payment evidence (e.g., screenshot/ack) must never claim to be an authoritative P6 receipt.',
          );
        }
        if (seenEvidenceDigests.has(ev.digestSha256)) {
          addFinding(
            findings,
            VanSettlementReconErrorCode.DuplicateEvidenceDigest,
            `${tp}.evidenceRefs[${e}].digestSha256`,
            `Duplicate transaction evidence digest '${ev.digestSha256}'.`,
          );
        } else {
          seenEvidenceDigests.add(ev.digestSha256);
        }
      }
    }

    // Duplicate P6 receipt references
    if (tx.kind === 'p6_receipt_ref' && tx.p6ReceiptId) {
      if (seenReceiptIds.has(tx.p6ReceiptId)) {
        addFinding(
          findings,
          VanSettlementReconErrorCode.DuplicateReceiptRef,
          `${tp}.p6ReceiptId`,
          `Duplicate P6 receipt reference '${tx.p6ReceiptId}'.`,
        );
      } else {
        seenReceiptIds.add(tx.p6ReceiptId);
      }
    }

    // Duplicate collection declaration references
    if (tx.kind === 'collection_declaration' && tx.collectionDeclarationId) {
      if (seenCollectionDeclIds.has(tx.collectionDeclarationId)) {
        addFinding(
          findings,
          VanSettlementReconErrorCode.DuplicateTxnId,
          `${tp}.collectionDeclarationId`,
          `Duplicate collection declaration '${tx.collectionDeclarationId}'.`,
        );
      } else {
        seenCollectionDeclIds.add(tx.collectionDeclarationId);
      }
    }

    // Hard fail-closed checks preventing unverified/non-cash forgery
    if (
      (tx.kind === 'collection_declaration' ||
        tx.kind === 'expense_declaration' ||
        tx.kind === 'refund_pending' ||
        tx.kind === 'handover_declaration') &&
      tx.verificationTier === 'authoritative_confirmed'
    ) {
      if (tx.kind === 'expense_declaration') {
        addFinding(
          findings,
          VanSettlementReconErrorCode.UnverifiedExpenseAsCashOutflow,
          `${tp}.verificationTier`,
          'Unverified expense_declaration cannot assert authoritative_confirmed.',
        );
      } else if (tx.kind === 'refund_pending') {
        addFinding(
          findings,
          VanSettlementReconErrorCode.PendingRefundAsCompleted,
          `${tp}.verificationTier`,
          'refund_pending cannot assert authoritative_confirmed.',
        );
      } else if (tx.kind === 'handover_declaration') {
        addFinding(
          findings,
          VanSettlementReconErrorCode.UnconfirmedHandoverAsReceived,
          `${tp}.verificationTier`,
          'handover_declaration cannot assert authoritative_confirmed.',
        );
      } else {
        addFinding(
          findings,
          VanSettlementReconErrorCode.DeclarationAsAuthoritative,
          `${tp}.verificationTier`,
          'collection_declaration cannot assert authoritative_confirmed.',
        );
      }
    }

    if (
      (tx.kind === 'opening_cash' || tx.kind === 'closing_physical_cash') &&
      NON_CASH_PAYMENT_METHODS.has(tx.paymentMethod)
    ) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.NonCashInPhysicalCash,
        `${tp}.paymentMethod`,
        `Non-cash paymentMethod '${tx.paymentMethod}' cannot be included in physical cash '${tx.kind}'.`,
      );
    }

    if (tx.kind === 'p6_receipt_ref' && !tx.p6ReceiptId) {
      addFinding(
        findings,
        VanSettlementReconErrorCode.MissingReceiptRef,
        `${tp}.p6ReceiptId`,
        'p6_receipt_ref requires a valid p6ReceiptId.',
      );
    }
  }

  // Bail out before reconciliation math if blocking validation errors occurred
  if (findings.some((f) => f.severity === 'blocking')) {
    return finalize(null as unknown as VanSettlementReconciliationResult, findings);
  }

  // Second pass: deterministic classification & exact BigInt cash equation
  const counts: Record<VanSettlementTxnClassification, number> = {
    matched_collection_and_receipt: 0,
    unmatched_collection_declaration: 0,
    missing_receipt_reference: 0,
    duplicate_collection: 0,
    amount_mismatch: 0,
    payment_method_mismatch: 0,
    tenant_mismatch: 0,
    customer_reference_mismatch: 0,
    pending_receipt_verification: 0,
    non_cash_payment: 0,
    matched_expense_and_payment_ref: 0,
    unverified_expense_payment: 0,
    pending_refund: 0,
    confirmed_cash_handover: 0,
    unconfirmed_handover: 0,
    duplicate_transaction_evidence: 0,
    unknown_financial_outcome: 0,
  };

  let openingCash = 0n;
  let hasOpening = false;
  let verifiedCashReceipts = 0n;
  let verifiedCashExpenses = 0n;
  let verifiedCashRefunds = 0n;
  let verifiedCashHandovers = 0n;
  let physicalClosingCash = 0n;
  let hasPhysicalClosing = false;

  let nonCashDeclared = 0n;
  let nonCashVerifiedRef = 0n;
  let unverifiedCollectionDeclared = 0n;
  let unverifiedExpenseDeclared = 0n;
  let pendingRefund = 0n;
  let unconfirmedHandover = 0n;

  let hasDiscrepancies = false;
  let hasUnknownOutcomes = false;

  const txnEvaluations: VanSettlementTxnEvaluation[] = [];

  for (const tx of s.transactions) {
    const classes: VanSettlementTxnClassification[] = [];
    let includedInExpectedCash = false;
    const isCash = tx.paymentMethod === 'cash';
    const isAuth = tx.verificationTier === 'authoritative_confirmed';

    if (tx.isUnknownOutcome) {
      pushUnique(classes, 'unknown_financial_outcome');
      hasUnknownOutcomes = true;
      hasDiscrepancies = true;
    }

    if (!isCash) {
      pushUnique(classes, 'non_cash_payment');
    }

    switch (tx.kind) {
      case 'opening_cash':
        if (isAuth && isCash) {
          openingCash = safeAddPaisa(openingCash, tx.amountPaisa, `tx.${tx.txnId}`, findings);
          hasOpening = true;
          includedInExpectedCash = true;
        }
        break;

      case 'collection_declaration':
        if (!isCash) {
          nonCashDeclared = safeAddPaisa(nonCashDeclared, tx.amountPaisa, `tx.${tx.txnId}`, findings);
        } else {
          unverifiedCollectionDeclared = safeAddPaisa(
            unverifiedCollectionDeclared,
            tx.amountPaisa,
            `tx.${tx.txnId}`,
            findings,
          );
        }
        if (!tx.p6ReceiptId && !tx.matchedTxnId) {
          pushUnique(classes, 'unmatched_collection_declaration');
          pushUnique(classes, 'missing_receipt_reference');
          hasDiscrepancies = true;
        } else if (tx.matchedTxnId) {
          const matched = txnById.get(tx.matchedTxnId);
          if (!matched || matched.kind !== 'p6_receipt_ref') {
            pushUnique(classes, 'unmatched_collection_declaration');
            hasDiscrepancies = true;
          } else {
            let matchOk = true;
            if (matched.amountPaisa !== tx.amountPaisa) {
              pushUnique(classes, 'amount_mismatch');
              matchOk = false;
            }
            if (matched.paymentMethod !== tx.paymentMethod) {
              pushUnique(classes, 'payment_method_mismatch');
              matchOk = false;
            }
            if (matched.customerId !== tx.customerId) {
              pushUnique(classes, 'customer_reference_mismatch');
              matchOk = false;
            }
            if (matchOk && matched.verificationTier === 'authoritative_confirmed') {
              pushUnique(classes, 'matched_collection_and_receipt');
            } else if (matchOk) {
              pushUnique(classes, 'pending_receipt_verification');
              hasDiscrepancies = true;
            } else {
              hasDiscrepancies = true;
            }
          }
        } else {
          pushUnique(classes, 'pending_receipt_verification');
          hasDiscrepancies = true;
        }
        break;

      case 'p6_receipt_ref':
        if (isAuth && !tx.isUnknownOutcome) {
          if (isCash) {
            verifiedCashReceipts = safeAddPaisa(
              verifiedCashReceipts,
              tx.amountPaisa,
              `tx.${tx.txnId}`,
              findings,
            );
            includedInExpectedCash = true;
          } else {
            nonCashVerifiedRef = safeAddPaisa(
              nonCashVerifiedRef,
              tx.amountPaisa,
              `tx.${tx.txnId}`,
              findings,
            );
          }
          if (tx.matchedTxnId && txnById.has(tx.matchedTxnId)) {
            pushUnique(classes, 'matched_collection_and_receipt');
          }
        } else {
          pushUnique(classes, 'pending_receipt_verification');
          hasDiscrepancies = true;
        }
        break;

      case 'expense_declaration':
        unverifiedExpenseDeclared = safeAddPaisa(
          unverifiedExpenseDeclared,
          tx.amountPaisa,
          `tx.${tx.txnId}`,
          findings,
        );
        pushUnique(classes, 'unverified_expense_payment');
        hasDiscrepancies = true;
        break;

      case 'verified_expense_payment':
        if (isAuth && isCash && tx.paidFromVanCash && !tx.isUnknownOutcome) {
          verifiedCashExpenses = safeAddPaisa(
            verifiedCashExpenses,
            tx.amountPaisa,
            `tx.${tx.txnId}`,
            findings,
          );
          includedInExpectedCash = true;
          pushUnique(classes, 'matched_expense_and_payment_ref');
        } else if (!isAuth) {
          pushUnique(classes, 'unverified_expense_payment');
          hasDiscrepancies = true;
        }
        break;

      case 'refund_pending':
        pendingRefund = safeAddPaisa(pendingRefund, tx.amountPaisa, `tx.${tx.txnId}`, findings);
        pushUnique(classes, 'pending_refund');
        hasDiscrepancies = true;
        break;

      case 'verified_cash_refund':
        if (isAuth && isCash && !tx.isUnknownOutcome) {
          verifiedCashRefunds = safeAddPaisa(
            verifiedCashRefunds,
            tx.amountPaisa,
            `tx.${tx.txnId}`,
            findings,
          );
          includedInExpectedCash = true;
        } else if (!isAuth) {
          pushUnique(classes, 'pending_refund');
          hasDiscrepancies = true;
        }
        break;

      case 'handover_declaration':
        unconfirmedHandover = safeAddPaisa(
          unconfirmedHandover,
          tx.amountPaisa,
          `tx.${tx.txnId}`,
          findings,
        );
        pushUnique(classes, 'unconfirmed_handover');
        hasDiscrepancies = true;
        break;

      case 'confirmed_cash_handover':
        if (isAuth && isCash && !tx.isUnknownOutcome) {
          verifiedCashHandovers = safeAddPaisa(
            verifiedCashHandovers,
            tx.amountPaisa,
            `tx.${tx.txnId}`,
            findings,
          );
          includedInExpectedCash = true;
          pushUnique(classes, 'confirmed_cash_handover');
        } else if (!isAuth) {
          pushUnique(classes, 'unconfirmed_handover');
          hasDiscrepancies = true;
        }
        break;

      case 'closing_physical_cash':
        if (isCash) {
          physicalClosingCash = safeAddPaisa(
            physicalClosingCash,
            tx.amountPaisa,
            `tx.${tx.txnId}`,
            findings,
          );
          hasPhysicalClosing = true;
        }
        break;
    }

    for (const c of classes) {
      if (Object.prototype.hasOwnProperty.call(counts, c)) {
        counts[c] += 1;
      }
    }

    txnEvaluations.push(
      Object.freeze({
        txnId: tx.txnId,
        kind: tx.kind,
        paymentMethod: tx.paymentMethod,
        amountPaisa: tx.amountPaisa,
        verificationTier: tx.verificationTier,
        includedInExpectedCash,
        classifications: Object.freeze(classes),
      }),
    );
  }

  const requireOpening = context.requireOpeningCash !== false;
  const requireClosing = context.requireClosingPhysicalCash !== false;

  const expectedClosingCashPaisa: PaisaAmount | null =
    !requireOpening || hasOpening
      ? asPaisa(
          openingCash +
            verifiedCashReceipts -
            verifiedCashExpenses -
            verifiedCashRefunds -
            verifiedCashHandovers,
        )
      : null;

  const physicalClosingCashPaisa: PaisaAmount | null =
    !requireClosing || hasPhysicalClosing ? asPaisa(physicalClosingCash) : null;

  const cashVariancePaisa: PaisaAmount | null =
    expectedClosingCashPaisa !== null && physicalClosingCashPaisa !== null
      ? asPaisa(physicalClosingCashPaisa - expectedClosingCashPaisa)
      : null;

  if (cashVariancePaisa !== null && cashVariancePaisa !== 0n) {
    hasDiscrepancies = true;
  }

  const isBalancedEvidence =
    cashVariancePaisa === 0n &&
    !hasDiscrepancies &&
    !hasUnknownOutcomes &&
    expectedClosingCashPaisa !== null &&
    physicalClosingCashPaisa !== null;

  // Defensive reference
  void VAN_SETTLEMENT_CLASSIFICATIONS;

  return finalize(
    Object.freeze({
      contractVersion: VAN_SETTLEMENT_RECON_CONTRACT_VERSION,
      sessionId: s.sessionId,
      tenantId: s.tenantId,
      vehicleRefId: s.vehicleRefId,
      currency: s.currency,
      status: s.status,
      openingCashPaisa: asPaisa(openingCash),
      verifiedCashReceiptsPaisa: asPaisa(verifiedCashReceipts),
      verifiedCashExpensesPaisa: asPaisa(verifiedCashExpenses),
      verifiedCashRefundsPaisa: asPaisa(verifiedCashRefunds),
      verifiedCashHandoversPaisa: asPaisa(verifiedCashHandovers),
      expectedClosingCashPaisa,
      physicalClosingCashPaisa,
      cashVariancePaisa,
      nonCashDeclaredPaisa: asPaisa(nonCashDeclared),
      nonCashVerifiedRefPaisa: asPaisa(nonCashVerifiedRef),
      unverifiedCollectionDeclaredPaisa: asPaisa(unverifiedCollectionDeclared),
      unverifiedExpenseDeclaredPaisa: asPaisa(unverifiedExpenseDeclared),
      pendingRefundPaisa: asPaisa(pendingRefund),
      unconfirmedHandoverPaisa: asPaisa(unconfirmedHandover),
      countsByClassification: Object.freeze(counts),
      txnEvaluations: Object.freeze(txnEvaluations),
      hasDiscrepancies,
      hasUnknownOutcomes,
      isBalancedEvidence,
      isAuthoritativelySettled: false as const,
      issuesReceipts: false as const,
      postsPaymentsOrLedger: false as const,
      deductsFromEmployeePay: false as const,
      authorityNonClaims: VAN_SETTLEMENT_RECON_NON_CLAIMS,
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 3. Settlement Transition Validator
// ---------------------------------------------------------------------------

export function validateVanSettlementTransition(
  request: unknown,
  expectedTenantId: string,
): VanSettlementResult<VanSettlementTransitionOutcome> {
  const findings: VanSettlementFinding[] = [];
  if (!scanHostileInput(request, 'request', findings)) {
    return finalize(null as unknown as VanSettlementTransitionOutcome, findings);
  }
  if (!isRecord(request)) {
    addFinding(findings, VanSettlementReconErrorCode.MalformedInput, 'request', 'Request must be an object.');
    return finalize(null as unknown as VanSettlementTransitionOutcome, findings);
  }

  const req = request as unknown as TransitionVanSettlementRequest;

  if (!isSafeIdentifier(req.sessionId)) {
    addFinding(findings, VanSettlementReconErrorCode.MalformedInput, 'request.sessionId', 'Invalid sessionId.');
  }
  if (req.tenantId !== expectedTenantId) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.TenantMismatch,
      'request.tenantId',
      `Transition tenantId '${String(req.tenantId)}' mismatches expected '${expectedTenantId}'.`,
    );
  }
  if (req.actorKind === ActorKind.AiAgent) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.AiActorForbidden,
      'request.actorKind',
      'AI agents are forbidden from transitioning settlement reconciliations.',
    );
  }
  if (!VAN_SETTLEMENT_TRANSITION_ROLES.has(req.actorRole)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.UnauthorizedTransitionRole,
      'request.actorRole',
      `Role '${String(req.actorRole)}' is not authorized to transition settlements.`,
    );
  }
  if (!isNonEmptySafeString(req.reason)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.MissingTransitionReason,
      'request.reason',
      'Transition reason is required.',
    );
  }
  if (!isValidIsoUtcTimestamp(req.transitionAtUtc)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.InvalidTimestamp,
      'request.transitionAtUtc',
      'transitionAtUtc must be valid ISO-8601 UTC.',
    );
  }
  if (!isSafeNonNegativeInt(req.expectedVersion) || !isSafeNonNegativeInt(req.currentVersion)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.MalformedInput,
      'request.expectedVersion',
      'expectedVersion and currentVersion must be non-negative safe integers.',
    );
  } else if (req.expectedVersion !== req.currentVersion) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.StaleVersion,
      'request.expectedVersion',
      `Stale version: expected ${req.expectedVersion}, current ${req.currentVersion}.`,
    );
  }

  if (VAN_SETTLEMENT_TERMINAL_STATUSES.has(req.fromStatus)) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.TerminalStateLocked,
      'request.fromStatus',
      `Terminal status '${req.fromStatus}' cannot transition.`,
    );
  } else if (
    !(VAN_SETTLEMENT_STATUSES as readonly string[]).includes(req.fromStatus) ||
    !VAN_SETTLEMENT_TRANSITION_RULES[req.fromStatus].includes(req.toStatus)
  ) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.IllegalTransition,
      'request.toStatus',
      `Illegal transition from '${String(req.fromStatus)}' to '${String(req.toStatus)}'.`,
    );
  }

  if (req.toStatus === 'SETTLED' && req.hasValidAuthorityConfirmation !== true) {
    addFinding(
      findings,
      VanSettlementReconErrorCode.SettlementWithoutAuthorityConfirmation,
      'request.hasValidAuthorityConfirmation',
      'Transition to SETTLED requires explicit authoritative confirmation.',
    );
  }

  return finalize(
    Object.freeze({
      sessionId: req.sessionId,
      fromStatus: req.fromStatus,
      toStatus: req.toStatus,
      nextVersion: req.currentVersion + 1,
      isTerminalTarget: VAN_SETTLEMENT_TERMINAL_STATUSES.has(req.toStatus),
    }),
    findings,
  );
}
