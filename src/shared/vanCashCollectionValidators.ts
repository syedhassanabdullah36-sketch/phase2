/**
 * P9.12 — Pure, Fail-Closed Cash Collection & Receipt Integration Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vanCashCollectionContracts.ts`:
 * - Exact integer paisa (`BigInt` `PaisaAmount`) arithmetic with overflow guard
 *   (zero floating-point money math).
 * - Strict separation of all 5 layers: collector declaration, customer
 *   acknowledgement, payment evidence, authoritative P6 receipt non-claim, and
 *   financial posting non-claim.
 * - Full/partial/zero declarations, multiple attempts, allocations, duplicates,
 *   conflicting submissions, offline replay mutation & operation ID reuse checks.
 * - Daily declared collection summaries distinguishing declared totals from
 *   authoritative financial balances.
 * - Hostile-input scanner blocking prototype pollution, accessors, symbols,
 *   circular references, depth/node overflows, sensitive credentials, and bypass keys.
 * - Zero `Date.now` / `new Date` (pure UTC epoch-seconds math).
 * - `READY_FOR_P6_REVALIDATION` is ONLY a readiness status, NEVER a receipt or posting.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import type { CollectionEvidenceKind, NonCashInstrumentKind } from './deliveryCollectionContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { PaymentMethod } from './salesOrderContracts.ts';
import { ActorKind } from './security.ts';
import {
  CASH_COLLECTION_TERMINAL_STATUSES,
  CASH_COLLECTION_TRANSITION_RULES,
  MAX_COLLECTION_ALLOCATIONS,
  MAX_COLLECTION_DISCREPANCIES,
  MAX_COLLECTION_EVIDENCE_REFS,
  MAX_COLLECTION_TEXT_LENGTH,
  MAX_DAILY_SUMMARY_ITEMS,
  MAX_EVIDENCE_AGE_MINUTES_CAP,
  MAX_OUTSTANDING_SNAPSHOT_AGE_MINUTES_CAP,
  MAX_SAFE_PAISA_AMOUNT,
  VAN_CASH_COLLECTION_VERSION,
  VanCashCollectionErrorCode,
  type CashCollectionAuthorityAvailability,
  type TransitionCashCollectionRequest,
  type VanCashCollectionActorRole,
  type VanCashCollectionKind,
  type VanCashCollectionRecord,
  type VanCashCollectionStatus,
  type VanCollectionDiscrepancyState,
  type VanCollectionDiscrepancyType,
  type VanCollectionOfflineSyncState,
  type VanCollectionReconciliationStatus,
  type VanDailyCollectionSummary,
} from './vanCashCollectionContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

// ---------------------------------------------------------------------------
// Public Result, Context & Evaluation Shapes
// ---------------------------------------------------------------------------

export interface VanCashCollectionFinding {
  readonly code: VanCashCollectionErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanCashCollectionResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanCashCollectionFinding[] };

export interface CashCollectionValidationContext {
  readonly expectedTenantId: string;
  readonly expectedSessionId?: string;
  readonly expectedSalesOrderId?: string;
  readonly expectedInvoiceId?: string;
  readonly expectedDeliveryTripId?: string;
  readonly expectedDeliveryTripStopId?: string;
  readonly expectedDeliveryAttemptId?: string;
  readonly currentAsOfUtc: string;
  readonly maxEvidenceAgeMinutes: number;
  readonly maxOutstandingSnapshotAgeMinutes?: number;
  readonly requireOutstandingSnapshot?: boolean;
  readonly requireCustomerAcknowledgement?: boolean;
  readonly requireCollectorVerified?: boolean;
  /** Prior cumulative declared paisa for this order/invoice (excludes current record). */
  readonly priorCumulativeDeclaredPaisa?: bigint;
  /** Maps `collectionId -> submissionDigestSha256` for duplicate/conflict detection. */
  readonly priorCollectionDigests?: ReadonlyMap<string, string>;
  /** Maps `operationId -> submissionDigestSha256` for offline replay/op-ID reuse detection. */
  readonly priorOperationDigests?: ReadonlyMap<string, string>;
  /** Maps `offlineOpId -> payloadDigestSha256` for offline replay mutation detection. */
  readonly priorOfflineOpDigests?: ReadonlyMap<string, string>;
  readonly supersededCollectionIds?: ReadonlySet<string>;
  /** Maps `evidenceRefId -> expectedSha256Digest` for alteration detection. */
  readonly expectedEvidenceDigests?: ReadonlyMap<string, string>;
  readonly requireAvailableAuthorities?: readonly (keyof CashCollectionAuthorityAvailability)[];
  readonly authorities?: Partial<CashCollectionAuthorityAvailability>;
}

export interface CashCollectionEvaluation {
  readonly collectionId: string;
  readonly tenantId: string;
  readonly computedStatus: VanCashCollectionStatus;
  readonly hasDiscrepancies: boolean;
  readonly blockingIssues: readonly VanCashCollectionFinding[];
  readonly warnings: readonly VanCashCollectionFinding[];
  readonly isReadyForP6Revalidation: boolean;
  readonly createsAuthoritativeReceipt: false;
  readonly marksInvoicePaid: false;
  readonly modifiesCustomerKhata: false;
  readonly postsLedgerTransactions: false;
  readonly authorizesRefund: false;
  readonly issuesCreditNote: false;
  readonly treatsDeclarationAsVerifiedPayment: false;
  readonly treatsCustomerAckAsPostedReceipt: false;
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

/** Lightweight redacted-secret guard preventing raw PANs/long digit runs in instrument refs. */
const SENSITIVE_DIGIT_RUN_RE = /\d{10,}/;
const SENSITIVE_KEY_SUBSTRINGS: readonly string[] = ['cvv', 'pin', 'password', 'secret', 'iban'];

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'createreceipt',
  'issuep6receipt',
  'markpaid',
  'markinvoicepaid',
  'updatekhata',
  'modifykhata',
  'postledger',
  'postcash',
  'authorizerefund',
  'issuecreditnote',
  'verifypayment',
  'bypassp6',
  'forceapproved',
  'resolvediscrepancy',
  'enablewarehouseposting',
  'trustedclient',
  'serververified',
]);

const COLLECTION_STATUSES: ReadonlySet<VanCashCollectionStatus> = new Set([
  'DRAFT',
  'DECLARED',
  'DISCREPANCY_OPEN',
  'INCOMPLETE',
  'BLOCKED',
  'READY_FOR_P6_REVALIDATION',
  'SUPERSEDED',
  'CANCELLED',
]);

const COLLECTION_KINDS: ReadonlySet<VanCashCollectionKind> = new Set(['full', 'partial', 'zero']);

const PAYMENT_METHODS: ReadonlySet<PaymentMethod> = new Set([
  'cash',
  'bank_transfer',
  'cheque',
  'digital_wallet',
  'other_unverified',
]);

const NON_CASH_KINDS: ReadonlySet<NonCashInstrumentKind> = new Set([
  'cheque',
  'bank_transfer',
  'digital_wallet',
  'other_unverified',
]);

const EVIDENCE_KINDS: ReadonlySet<CollectionEvidenceKind> = new Set([
  'cash_count_sheet',
  'handover_slip',
  'cheque_image',
  'bank_transfer_receipt',
  'digital_wallet_ref',
  'excess_authority_approval',
  'dispute_note',
  'other_supporting',
]);

const DISCREPANCY_TYPES: ReadonlySet<VanCollectionDiscrepancyType> = new Set([
  'shortage',
  'excess',
  'disputed',
  'unallocated',
]);

const DISCREPANCY_STATES: ReadonlySet<VanCollectionDiscrepancyState> = new Set([
  'open',
  'pending_review',
  'pending_p6_revalidation',
  'escalated',
]);

const OFFLINE_SYNC_STATES: ReadonlySet<VanCollectionOfflineSyncState> = new Set([
  'online_declaration',
  'offline_queued_local_unverified',
  'offline_replay_pending',
]);

const ACTOR_ROLES: ReadonlySet<VanCashCollectionActorRole> = new Set([
  'collector',
  'driver',
  'salesman',
  'supervisor',
  'cashier',
]);

const ADAPTER_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);
const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

const REQUIRED_EVIDENCE_BY_METHOD: Readonly<Record<PaymentMethod, readonly CollectionEvidenceKind[]>> =
  Object.freeze({
    cash: Object.freeze(['cash_count_sheet', 'handover_slip'] as const),
    bank_transfer: Object.freeze(['bank_transfer_receipt'] as const),
    cheque: Object.freeze(['cheque_image'] as const),
    digital_wallet: Object.freeze(['digital_wallet_ref'] as const),
    other_unverified: Object.freeze(['other_supporting'] as const),
  });

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date API, Zero Float Money Math)
// ---------------------------------------------------------------------------

function addFinding(
  findings: VanCashCollectionFinding[],
  code: VanCashCollectionErrorCode,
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
  findings: VanCashCollectionFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, VanCashCollectionErrorCode.HostileInput, 'blocking', path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VanCashCollectionErrorCode.PayloadOversized, 'blocking', path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanCashCollectionErrorCode.PayloadOversized, 'blocking', path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VanCashCollectionErrorCode.HostileInput, 'blocking', path, 'Circular reference rejected.');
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
      addFinding(findings, VanCashCollectionErrorCode.HostileInput, 'blocking', path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, VanCashCollectionErrorCode.HostileInput, 'blocking', path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanCashCollectionErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Forbidden prototype key "${key}".`);
        return false;
      }
      const lower = key.toLowerCase();
      if (CLIENT_BYPASS_KEYS.has(lower)) {
        addFinding(findings, VanCashCollectionErrorCode.ClientAuthClaimForbidden, 'blocking', `${path}.${key}`, `Client bypass key "${key}" rejected.`);
        return false;
      }
      if (SENSITIVE_KEY_SUBSTRINGS.some((s) => lower === s || lower.endsWith(`_${s}`) || lower.startsWith(`${s}_`))) {
        addFinding(findings, VanCashCollectionErrorCode.SensitiveCredentialForbidden, 'blocking', `${path}.${key}`, `Sensitive credential field "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, VanCashCollectionErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: VanCashCollectionFinding[],
  nullable = false,
  code: VanCashCollectionErrorCode = VanCashCollectionErrorCode.InvalidIdentifier,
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
  findings: VanCashCollectionFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, VanCashCollectionErrorCode.CrossTenantReference, 'blocking', path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkCurrency(
  value: unknown,
  path: string,
  findings: VanCashCollectionFinding[],
): void {
  if (value !== SUPPORTED_COST_CURRENCY) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidCurrency, 'blocking', path, `Unsupported currency "${String(value)}"; only "${SUPPORTED_COST_CURRENCY}" is verified.`);
  }
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VanCashCollectionFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidTimestamp, 'blocking', path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkText(
  value: unknown,
  path: string,
  findings: VanCashCollectionFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_COLLECTION_TEXT_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, VanCashCollectionErrorCode.PayloadOversized, 'blocking', path, `Text exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', path, `Text must be at least ${minLen} chars.`);
    return null;
  }
  return value;
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: VanCashCollectionFinding[],
  code: VanCashCollectionErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, 'blocking', path, message);
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: VanCashCollectionFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, VanCashCollectionErrorCode.AiActorForbidden, 'blocking', path, 'AI agents cannot declare or submit cash collections (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', path, 'Invalid ActorKind.');
  }
}

function checkSafePaisa(
  value: unknown,
  path: string,
  findings: VanCashCollectionFinding[],
  strictlyPositive = false,
): bigint | null {
  if (typeof value === 'number') {
    addFinding(
      findings,
      Number.isInteger(value) ? VanCashCollectionErrorCode.InvalidAmount : VanCashCollectionErrorCode.FloatingPointForbidden,
      'blocking',
      path,
      'Expected exact BigInt integer paisa amount (never number/float/NaN/Infinity).',
    );
    return null;
  }
  if (typeof value !== 'bigint') {
    addFinding(findings, VanCashCollectionErrorCode.InvalidAmount, 'blocking', path, 'Expected exact BigInt integer paisa amount.');
    return null;
  }
  if (value < 0n) {
    addFinding(findings, VanCashCollectionErrorCode.NegativeAmountForbidden, 'blocking', path, 'Negative paisa amount is forbidden.');
    return null;
  }
  if (value > MAX_SAFE_PAISA_AMOUNT) {
    addFinding(findings, VanCashCollectionErrorCode.AmountOverflow, 'blocking', path, `Paisa amount exceeds safe ceiling (${MAX_SAFE_PAISA_AMOUNT.toString()}).`);
    return null;
  }
  if (strictlyPositive && value === 0n) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidAmount, 'blocking', path, 'Paisa amount must be > 0n.');
    return null;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Public Authority Helper
// ---------------------------------------------------------------------------

export function assertCashCollectionAuthorityAvailable(
  authority: keyof CashCollectionAuthorityAvailability,
  ctx: CashCollectionValidationContext,
): VanCashCollectionResult<keyof CashCollectionAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: VanCashCollectionErrorCode.AuthorityUnavailable,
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
// Comprehensive Cash Collection Declaration Evaluator
// ---------------------------------------------------------------------------

export function evaluateVanCashCollection(
  raw: unknown,
  ctx: CashCollectionValidationContext,
): CashCollectionEvaluation {
  const findings: VanCashCollectionFinding[] = [];
  const rawId = isPlainRecord(raw) && typeof raw.collectionId === 'string' ? raw.collectionId : 'invalid-collection';
  let hasDiscrepancies = false;

  const buildResult = (status: VanCashCollectionStatus): CashCollectionEvaluation => {
    const blocking = findings.filter((f) => f.severity === 'blocking');
    const warnings = findings.filter((f) => f.severity === 'warning');
    return Object.freeze({
      collectionId: rawId,
      tenantId: ctx.expectedTenantId,
      computedStatus: status,
      hasDiscrepancies,
      blockingIssues: Object.freeze(blocking),
      warnings: Object.freeze(warnings),
      isReadyForP6Revalidation: status === 'READY_FOR_P6_REVALIDATION' && blocking.length === 0,
      createsAuthoritativeReceipt: false,
      marksInvoicePaid: false,
      modifiesCustomerKhata: false,
      postsLedgerTransactions: false,
      authorizesRefund: false,
      issuesCreditNote: false,
      treatsDeclarationAsVerifiedPayment: false,
      treatsCustomerAckAsPostedReceipt: false,
      warehousePostingEnabled: false,
    });
  };

  if (!scanHostileInput(raw, 'collection', findings)) {
    return buildResult('BLOCKED');
  }

  if (ctx.requireAvailableAuthorities) {
    for (const key of ctx.requireAvailableAuthorities) {
      const state = ctx.authorities?.[key] ?? 'unavailable';
      if (state !== 'available') {
        addFinding(findings, VanCashCollectionErrorCode.AuthorityUnavailable, 'blocking', `authorities.${key}`, `Required authority "${key}" is "${state}".`);
      }
    }
  }

  const c = raw as Record<string, unknown>;
  if (c.contractVersion !== VAN_CASH_COLLECTION_VERSION) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.contractVersion', `Expected "${VAN_CASH_COLLECTION_VERSION}".`);
  }

  const collectionId = checkStrictId(c.collectionId, 'collection.collectionId', findings);
  const sessionId = checkStrictId(c.sessionId, 'collection.sessionId', findings);
  const operationId = checkStrictId(c.operationId, 'collection.operationId', findings);
  const digest = typeof c.submissionDigestSha256 === 'string' && SHA256_HEX_RE.test(c.submissionDigestSha256)
    ? c.submissionDigestSha256
    : null;
  if (digest === null) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.submissionDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
  }

  // Duplicate, conflicting, and superseded checks
  if (collectionId !== null) {
    if (ctx.supersededCollectionIds?.has(collectionId)) {
      addFinding(findings, VanCashCollectionErrorCode.DuplicateCollection, 'blocking', 'collection.collectionId', `Collection "${collectionId}" has been superseded.`);
    }
    const priorDigest = ctx.priorCollectionDigests?.get(collectionId);
    if (priorDigest !== undefined) {
      if (digest !== null && priorDigest !== digest) {
        addFinding(findings, VanCashCollectionErrorCode.ConflictingSubmission, 'blocking', 'collection.submissionDigestSha256', `Collection "${collectionId}" conflicts with prior submission digest.`);
      } else {
        addFinding(findings, VanCashCollectionErrorCode.DuplicateCollection, 'blocking', 'collection.collectionId', `Duplicate collection "${collectionId}".`);
      }
    }
  }
  if (operationId !== null && ctx.priorOperationDigests?.has(operationId)) {
    const priorOpDigest = ctx.priorOperationDigests.get(operationId);
    if (digest !== null && priorOpDigest !== digest) {
      addFinding(findings, VanCashCollectionErrorCode.OfflineReplayMutation, 'blocking', 'collection.operationId', `Operation ID "${operationId}" reused with mutated payload.`);
    } else {
      addFinding(findings, VanCashCollectionErrorCode.DuplicateOperationId, 'blocking', 'collection.operationId', `Duplicate operationId "${operationId}".`);
    }
  }

  checkTenantId(c.tenantId, ctx.expectedTenantId, 'collection.tenantId', findings);
  if (ctx.expectedSessionId && sessionId !== ctx.expectedSessionId) {
    addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.sessionId', `Expected sessionId "${ctx.expectedSessionId}".`);
  }
  checkStrictId(c.vanTripId, 'collection.vanTripId', findings);
  checkStrictId(c.customerVisitId, 'collection.customerVisitId', findings);
  checkStrictId(c.deliveryConfirmationIdRef, 'collection.deliveryConfirmationIdRef', findings, true);
  const dTripId = checkStrictId(c.deliveryTripIdRef, 'collection.deliveryTripIdRef', findings, true);
  const dStopId = checkStrictId(c.deliveryTripStopIdRef, 'collection.deliveryTripStopIdRef', findings, true);
  const dAttId = checkStrictId(c.deliveryAttemptIdRef, 'collection.deliveryAttemptIdRef', findings, true);
  checkStrictId(c.expectedCollectionIdRef, 'collection.expectedCollectionIdRef', findings, true);
  checkStrictId(c.collectionDeclarationIdRef, 'collection.collectionDeclarationIdRef', findings, true);
  checkStrictId(c.settlementIdRef, 'collection.settlementIdRef', findings, true);

  if (ctx.expectedDeliveryTripId && dTripId !== ctx.expectedDeliveryTripId) {
    addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.deliveryTripIdRef', `Expected deliveryTripIdRef "${ctx.expectedDeliveryTripId}".`);
  }
  if (ctx.expectedDeliveryTripStopId && dStopId !== ctx.expectedDeliveryTripStopId) {
    addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.deliveryTripStopIdRef', `Expected deliveryTripStopIdRef "${ctx.expectedDeliveryTripStopId}".`);
  }
  if (ctx.expectedDeliveryAttemptId && dAttId !== ctx.expectedDeliveryAttemptId) {
    addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.deliveryAttemptIdRef', `Expected deliveryAttemptIdRef "${ctx.expectedDeliveryAttemptId}".`);
  }

  const orderId = checkStrictId(c.salesOrderId, 'collection.salesOrderId', findings);
  const invoiceId = checkStrictId(c.invoiceId, 'collection.invoiceId', findings, true);
  if (ctx.expectedSalesOrderId && orderId !== ctx.expectedSalesOrderId) {
    addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.salesOrderId', `Expected salesOrderId "${ctx.expectedSalesOrderId}".`);
  }
  if (ctx.expectedInvoiceId && invoiceId !== ctx.expectedInvoiceId) {
    addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.invoiceId', `Expected invoiceId "${ctx.expectedInvoiceId}".`);
  }

  const partyId = checkStrictId(c.partyId, 'collection.partyId', findings);
  const customerId = checkStrictId(c.customerId, 'collection.customerId', findings);
  const outletId = checkStrictId(c.outletId, 'collection.outletId', findings);
  checkStrictId(c.supersedesCollectionId, 'collection.supersedesCollectionId', findings, true);
  if (c.supersedesCollectionId !== null && c.supersedesCollectionId === collectionId) {
    addFinding(findings, VanCashCollectionErrorCode.DuplicateCollection, 'blocking', 'collection.supersedesCollectionId', 'Collection cannot supersede itself.');
  }

  if (typeof c.attemptNumber !== 'number' || !Number.isSafeInteger(c.attemptNumber) || c.attemptNumber < 1) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.attemptNumber', 'Expected safe integer attemptNumber >= 1.');
  }
  const collectionKind = c.collectionKind;
  if (typeof collectionKind !== 'string' || !COLLECTION_KINDS.has(collectionKind as VanCashCollectionKind)) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidStatus, 'blocking', 'collection.collectionKind', 'Invalid collectionKind.');
  }
  const paymentMethod = c.paymentMethod;
  if (typeof paymentMethod !== 'string' || !PAYMENT_METHODS.has(paymentMethod as PaymentMethod)) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.paymentMethod', 'Invalid PaymentMethod.');
  }
  checkCurrency(c.currency, 'collection.currency', findings);

  if (typeof c.status !== 'string' || !COLLECTION_STATUSES.has(c.status as VanCashCollectionStatus)) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidStatus, 'blocking', 'collection.status', 'Invalid collection status.');
  } else if (c.status === 'SUPERSEDED') {
    addFinding(findings, VanCashCollectionErrorCode.DuplicateCollection, 'blocking', 'collection.status', 'Superseded collection cannot be evaluated as active.');
  }
  checkText(c.statusReason, 'collection.statusReason', findings, { nullable: true, minLen: 3 });

  // Exact integer paisa amounts
  const declared = checkSafePaisa(c.declaredAmountPaisa, 'collection.declaredAmountPaisa', findings);
  const allocated = checkSafePaisa(c.allocatedAmountPaisa, 'collection.allocatedAmountPaisa', findings);
  const unallocated = checkSafePaisa(c.unallocatedAmountPaisa, 'collection.unallocatedAmountPaisa', findings);

  if (declared !== null) {
    if (collectionKind === 'zero' && declared !== 0n) {
      addFinding(findings, VanCashCollectionErrorCode.InvalidAmount, 'blocking', 'collection.declaredAmountPaisa', 'Zero collection must declare 0n paisa.');
    }
    if ((collectionKind === 'full' || collectionKind === 'partial') && declared === 0n) {
      addFinding(findings, VanCashCollectionErrorCode.InvalidAmount, 'blocking', 'collection.declaredAmountPaisa', `Collection kind "${collectionKind}" requires declaredAmountPaisa > 0n.`);
    }
  }
  if (declared !== null && allocated !== null && unallocated !== null) {
    const sum = allocated + unallocated;
    if (sum > MAX_SAFE_PAISA_AMOUNT) {
      addFinding(findings, VanCashCollectionErrorCode.AmountOverflow, 'blocking', 'collection.allocatedAmountPaisa', 'allocated + unallocated overflows safe paisa ceiling.');
    } else if (sum !== declared) {
      addFinding(findings, VanCashCollectionErrorCode.AllocationMismatch, 'blocking', 'collection.unallocatedAmountPaisa', 'allocatedAmountPaisa + unallocatedAmountPaisa must equal declaredAmountPaisa.');
    }
  }

  // Read-only P6 outstanding balance snapshot check (never client-inferred)
  if (c.outstandingSnapshotRef === null) {
    if (ctx.requireOutstandingSnapshot) {
      addFinding(findings, VanCashCollectionErrorCode.OutstandingSnapshotUnverified, 'blocking', 'collection.outstandingSnapshotRef', 'Authoritative P6 outstanding snapshot reference is required.');
    }
  } else if (!isPlainRecord(c.outstandingSnapshotRef)) {
    addFinding(findings, VanCashCollectionErrorCode.OutstandingSnapshotUnverified, 'blocking', 'collection.outstandingSnapshotRef', 'outstandingSnapshotRef must be a plain object.');
  } else {
    const os = c.outstandingSnapshotRef;
    checkStrictId(os.snapshotId, 'collection.outstandingSnapshotRef.snapshotId', findings);
    checkCurrency(os.currency, 'collection.outstandingSnapshotRef.currency', findings);
    const outAmt = checkSafePaisa(os.outstandingAmountPaisa, 'collection.outstandingSnapshotRef.outstandingAmountPaisa', findings);
    const snapUtc = checkIsoUtc(os.capturedAtUtc, 'collection.outstandingSnapshotRef.capturedAtUtc', findings);
    if (os.sourceAuthority !== 'p6_sales_order_authority') {
      addFinding(findings, VanCashCollectionErrorCode.OutstandingSnapshotUnverified, 'blocking', 'collection.outstandingSnapshotRef.sourceAuthority', 'Expected sourceAuthority "p6_sales_order_authority".');
    }
    if (os.verificationState !== 'verified_p6_snapshot') {
      addFinding(findings, VanCashCollectionErrorCode.OutstandingSnapshotUnverified, 'blocking', 'collection.outstandingSnapshotRef.verificationState', 'Outstanding snapshot is not verified by P6.');
    }
    checkLiteralFlag(os.isClientInferred, false, 'collection.outstandingSnapshotRef.isClientInferred', findings, VanCashCollectionErrorCode.OutstandingSnapshotUnverified, 'Outstanding balance cannot be client-inferred.');

    if (snapUtc !== null && isValidIsoUtcTimestamp(ctx.currentAsOfUtc)) {
      const ageSec = isoUtcToEpochSeconds(ctx.currentAsOfUtc) - isoUtcToEpochSeconds(snapUtc);
      const maxAgeMin = ctx.maxOutstandingSnapshotAgeMinutes ?? 60;
      if (ageSec < 0) {
        addFinding(findings, VanCashCollectionErrorCode.InvalidChronology, 'blocking', 'collection.outstandingSnapshotRef.capturedAtUtc', 'Snapshot timestamp cannot be in the future.');
      } else if (Number.isSafeInteger(maxAgeMin) && maxAgeMin > 0 && maxAgeMin <= MAX_OUTSTANDING_SNAPSHOT_AGE_MINUTES_CAP && ageSec > maxAgeMin * 60) {
        addFinding(findings, VanCashCollectionErrorCode.OutstandingSnapshotStale, 'blocking', 'collection.outstandingSnapshotRef.capturedAtUtc', `Outstanding snapshot exceeds max age (${maxAgeMin} min).`);
      }
    }

    if (outAmt !== null && declared !== null) {
      const priorCum = ctx.priorCumulativeDeclaredPaisa ?? 0n;
      if (priorCum < 0n || priorCum > MAX_SAFE_PAISA_AMOUNT || priorCum + declared > MAX_SAFE_PAISA_AMOUNT) {
        addFinding(findings, VanCashCollectionErrorCode.AmountOverflow, 'blocking', 'collection.declaredAmountPaisa', 'Cumulative declared paisa overflows safe ceiling.');
      } else {
        const totalDeclared = priorCum + declared;
        if (ctx.requireOutstandingSnapshot && totalDeclared > outAmt) {
          addFinding(findings, VanCashCollectionErrorCode.ExceedsOutstandingBalance, 'blocking', 'collection.declaredAmountPaisa', `Cumulative declared (${totalDeclared.toString()}) exceeds P6 outstanding snapshot (${outAmt.toString()}).`);
        }
        if (collectionKind === 'full' && totalDeclared < outAmt) {
          addFinding(findings, VanCashCollectionErrorCode.InvalidAmount, 'blocking', 'collection.collectionKind', 'Full collection cannot be less than P6 outstanding snapshot.');
        }
      }
    }
  }

  // Non-cash instrument metadata (redacted, zero provider/settlement claims)
  if (paymentMethod !== 'cash') {
    if (!isPlainRecord(c.nonCashMetadata)) {
      addFinding(findings, VanCashCollectionErrorCode.MissingMandatoryEvidence, 'blocking', 'collection.nonCashMetadata', `Non-cash paymentMethod "${String(paymentMethod)}" requires redacted nonCashMetadata.`);
    } else {
      const nc = c.nonCashMetadata;
      if (typeof nc.instrumentKind !== 'string' || !NON_CASH_KINDS.has(nc.instrumentKind as NonCashInstrumentKind)) {
        addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.nonCashMetadata.instrumentKind', 'Invalid non-cash instrumentKind.');
      } else if (nc.instrumentKind !== paymentMethod) {
        addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.nonCashMetadata.instrumentKind', 'instrumentKind must match paymentMethod.');
      }
      const refStr = checkText(nc.maskedInstrumentRef, 'collection.nonCashMetadata.maskedInstrumentRef', findings, { minLen: 3, maxLen: 64 });
      if (refStr !== null && SENSITIVE_DIGIT_RUN_RE.test(refStr)) {
        addFinding(findings, VanCashCollectionErrorCode.SensitiveCredentialForbidden, 'blocking', 'collection.nonCashMetadata.maskedInstrumentRef', 'Instrument reference must be masked (long unmasked digit run rejected).');
      }
      checkText(nc.bankOrProviderCode, 'collection.nonCashMetadata.bankOrProviderCode', findings, { nullable: true, minLen: 2, maxLen: 32 });
      if (nc.instrumentDateIso !== null && (typeof nc.instrumentDateIso !== 'string' || !ISO_DATE_RE.test(nc.instrumentDateIso))) {
        addFinding(findings, VanCashCollectionErrorCode.InvalidTimestamp, 'blocking', 'collection.nonCashMetadata.instrumentDateIso', 'Expected YYYY-MM-DD instrument date.');
      }
      checkLiteralFlag(nc.claimsFundsAvailable, false, 'collection.nonCashMetadata.claimsFundsAvailable', findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'Non-cash declaration cannot claim cleared funds available.');
      checkLiteralFlag(nc.claimsBankSettled, false, 'collection.nonCashMetadata.claimsBankSettled', findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'Non-cash declaration cannot claim bank settlement.');
    }
  } else if (c.nonCashMetadata !== null) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.nonCashMetadata', 'Cash payment must have null nonCashMetadata.');
  }

  // Layer 1: Collector Declaration
  let collectorActorId: string | null = null;
  if (!isPlainRecord(c.collectorDeclaration)) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.collectorDeclaration', 'collectorDeclaration is required.');
  } else {
    const cd = c.collectorDeclaration;
    if (cd.layer !== 'collector_declaration') {
      addFinding(findings, VanCashCollectionErrorCode.LayerConfusion, 'blocking', 'collection.collectorDeclaration.layer', 'Expected layer "collector_declaration".');
    }
    collectorActorId = checkStrictId(cd.actorId, 'collection.collectorDeclaration.actorId', findings);
    checkNonAiActorKind(cd.actorKind, 'collection.collectorDeclaration.actorKind', findings);
    if (ctx.requireCollectorVerified && cd.collectorVerificationState !== 'verified_p5_ref') {
      addFinding(findings, VanCashCollectionErrorCode.CollectorIdentityUnverified, 'blocking', 'collection.collectorDeclaration.collectorVerificationState', 'Collector identity must carry verified_p5_ref.');
    } else if (cd.collectorVerificationState !== 'verified_p5_ref' && cd.collectorVerificationState !== 'unverified' && cd.collectorVerificationState !== 'unavailable') {
      addFinding(findings, VanCashCollectionErrorCode.CollectorIdentityUnverified, 'blocking', 'collection.collectorDeclaration.collectorVerificationState', 'Invalid collectorVerificationState.');
    }
    checkIsoUtc(cd.declaredAtUtc, 'collection.collectorDeclaration.declaredAtUtc', findings);
    checkText(cd.note, 'collection.collectorDeclaration.note', findings, { nullable: true });
    checkLiteralFlag(cd.isCustomerAcknowledgement, false, 'collection.collectorDeclaration.isCustomerAcknowledgement', findings, VanCashCollectionErrorCode.LayerConfusion, 'Collector declaration cannot be treated as customer acknowledgement.');
    checkLiteralFlag(cd.isVerifiedPayment, false, 'collection.collectorDeclaration.isVerifiedPayment', findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'Collector declaration is NOT a verified payment.');
    checkLiteralFlag(cd.isAuthoritativeP6Receipt, false, 'collection.collectorDeclaration.isAuthoritativeP6Receipt', findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'Collector declaration is NOT an authoritative P6 receipt.');
    checkLiteralFlag(cd.isFinancialPosting, false, 'collection.collectorDeclaration.isFinancialPosting', findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'Collector declaration is NOT a financial posting.');
  }

  // Layer 2: Customer Acknowledgement
  if (c.customerAcknowledgement === null) {
    if (ctx.requireCustomerAcknowledgement || (declared !== null && declared > 0n)) {
      addFinding(findings, VanCashCollectionErrorCode.MissingMandatoryEvidence, 'blocking', 'collection.customerAcknowledgement', 'Customer acknowledgement is required for non-zero collections.');
    }
  } else if (!isPlainRecord(c.customerAcknowledgement)) {
    addFinding(findings, VanCashCollectionErrorCode.LayerConfusion, 'blocking', 'collection.customerAcknowledgement', 'customerAcknowledgement must be a plain object.');
  } else {
    const ca = c.customerAcknowledgement;
    if (ca.layer !== 'customer_acknowledgement') {
      addFinding(findings, VanCashCollectionErrorCode.LayerConfusion, 'blocking', 'collection.customerAcknowledgement.layer', 'Expected layer "customer_acknowledgement".');
    }
    const custActorId = checkStrictId(ca.customerActorId, 'collection.customerAcknowledgement.customerActorId', findings);
    if (custActorId !== null && collectorActorId !== null && custActorId === collectorActorId) {
      addFinding(findings, VanCashCollectionErrorCode.LayerConfusion, 'blocking', 'collection.customerAcknowledgement.customerActorId', 'Collector cannot impersonate customer acknowledgement.');
    }
    if (partyId && ca.partyId !== partyId) addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.customerAcknowledgement.partyId', 'partyId mismatch.');
    if (customerId && ca.customerId !== customerId) addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.customerAcknowledgement.customerId', 'customerId mismatch.');
    if (outletId && ca.outletId !== outletId) addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'collection.customerAcknowledgement.outletId', 'outletId mismatch.');
    if (ca.customerVerificationState !== 'verified_p5_ref') {
      addFinding(findings, VanCashCollectionErrorCode.CustomerIdentityUnverified, 'blocking', 'collection.customerAcknowledgement.customerVerificationState', 'Customer identity must carry verified_p5_ref.');
    }
    checkIsoUtc(ca.acknowledgedAtUtc, 'collection.customerAcknowledgement.acknowledgedAtUtc', findings);
    checkText(ca.note, 'collection.customerAcknowledgement.note', findings, { nullable: true });
    checkLiteralFlag(ca.isCollectorDeclaration, false, 'collection.customerAcknowledgement.isCollectorDeclaration', findings, VanCashCollectionErrorCode.LayerConfusion, 'Customer acknowledgement cannot be flagged as collector declaration.');
    checkLiteralFlag(ca.isVerifiedPayment, false, 'collection.customerAcknowledgement.isVerifiedPayment', findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'Customer acknowledgement is NOT payment verification.');
    checkLiteralFlag(ca.isAuthoritativeP6Receipt, false, 'collection.customerAcknowledgement.isAuthoritativeP6Receipt', findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'Customer acknowledgement is NOT a posted P6 receipt.');
    checkLiteralFlag(ca.isFinancialPosting, false, 'collection.customerAcknowledgement.isFinancialPosting', findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'Customer acknowledgement is NOT a financial posting.');
  }

  // Layer 3: Evidence References
  const validEvidenceIds = new Set<string>();
  const validEvidenceKinds = new Set<CollectionEvidenceKind>();
  if (!Array.isArray(c.evidenceRefs) || c.evidenceRefs.length > MAX_COLLECTION_EVIDENCE_REFS) {
    addFinding(findings, VanCashCollectionErrorCode.EvidenceInvalid, 'blocking', 'collection.evidenceRefs', 'Invalid evidenceRefs array.');
  } else {
    for (let i = 0; i < c.evidenceRefs.length; i += 1) {
      const ep = `collection.evidenceRefs[${i}]`;
      const ev: unknown = c.evidenceRefs[i];
      if (!isPlainRecord(ev)) {
        addFinding(findings, VanCashCollectionErrorCode.EvidenceInvalid, 'blocking', ep, 'Evidence ref must be a plain object.');
        continue;
      }
      if (ev.layer !== 'payment_evidence') {
        addFinding(findings, VanCashCollectionErrorCode.LayerConfusion, 'blocking', `${ep}.layer`, 'Expected layer "payment_evidence".');
      }
      const evId = checkStrictId(ev.evidenceRefId, `${ep}.evidenceRefId`, findings, false, VanCashCollectionErrorCode.EvidenceInvalid);
      checkTenantId(ev.tenantId, ctx.expectedTenantId, `${ep}.tenantId`, findings);
      if (collectionId && ev.collectionId !== collectionId) {
        addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', `${ep}.collectionId`, 'Evidence collectionId mismatch.');
      }
      const evKindOk = typeof ev.kind === 'string' && EVIDENCE_KINDS.has(ev.kind as CollectionEvidenceKind);
      if (!evKindOk) {
        addFinding(findings, VanCashCollectionErrorCode.EvidenceInvalid, 'blocking', `${ep}.kind`, 'Invalid CollectionEvidenceKind.');
      }
      const evDigest = typeof ev.digestSha256 === 'string' && SHA256_HEX_RE.test(ev.digestSha256) ? ev.digestSha256 : null;
      if (evDigest === null) {
        addFinding(findings, VanCashCollectionErrorCode.EvidenceInvalid, 'blocking', `${ep}.digestSha256`, 'Expected lowercase 64-char SHA-256 hex digest.');
      } else if (evId !== null && ctx.expectedEvidenceDigests?.has(evId) && ctx.expectedEvidenceDigests.get(evId) !== evDigest) {
        addFinding(findings, VanCashCollectionErrorCode.EvidenceAltered, 'blocking', `${ep}.digestSha256`, `Evidence "${evId}" digest mismatch (altered).`);
      }
      checkText(ev.provenanceSource, `${ep}.provenanceSource`, findings, { maxLen: 128 });
      checkStrictId(ev.capturedByActorId, `${ep}.capturedByActorId`, findings);
      const capUtc = checkIsoUtc(ev.capturedAtUtc, `${ep}.capturedAtUtc`, findings);
      const expUtc = checkIsoUtc(ev.validUntilUtc, `${ep}.validUntilUtc`, findings);
      if (capUtc !== null && expUtc !== null) {
        if (compareIsoUtc(capUtc, expUtc) >= 0) {
          addFinding(findings, VanCashCollectionErrorCode.InvalidChronology, 'blocking', `${ep}.validUntilUtc`, 'validUntilUtc must follow capturedAtUtc.');
        } else if (isValidIsoUtcTimestamp(ctx.currentAsOfUtc)) {
          if (compareIsoUtc(ctx.currentAsOfUtc, expUtc) > 0) {
            addFinding(findings, VanCashCollectionErrorCode.EvidenceExpired, 'blocking', `${ep}.validUntilUtc`, `Evidence "${evId ?? i}" has expired.`);
          }
          const ageSec = isoUtcToEpochSeconds(ctx.currentAsOfUtc) - isoUtcToEpochSeconds(capUtc);
          if (ageSec < 0) {
            addFinding(findings, VanCashCollectionErrorCode.InvalidChronology, 'blocking', `${ep}.capturedAtUtc`, 'Evidence timestamp cannot be in the future.');
          } else if (
            Number.isSafeInteger(ctx.maxEvidenceAgeMinutes) &&
            ctx.maxEvidenceAgeMinutes > 0 &&
            ctx.maxEvidenceAgeMinutes <= MAX_EVIDENCE_AGE_MINUTES_CAP &&
            ageSec > ctx.maxEvidenceAgeMinutes * 60
          ) {
            addFinding(findings, VanCashCollectionErrorCode.EvidenceStale, 'blocking', `${ep}.capturedAtUtc`, `Evidence exceeds max age (${ctx.maxEvidenceAgeMinutes} min).`);
          }
        }
      }
      if (ev.supersededByEvidenceRefId !== null) {
        addFinding(findings, VanCashCollectionErrorCode.EvidenceSuperseded, 'blocking', `${ep}.supersededByEvidenceRefId`, `Evidence "${evId ?? i}" has been superseded.`);
      }
      if (typeof ev.storageAvailability !== 'string' || !ADAPTER_STATES.has(ev.storageAvailability)) {
        addFinding(findings, VanCashCollectionErrorCode.EvidenceInvalid, 'blocking', `${ep}.storageAvailability`, 'Invalid storageAvailability.');
      }
      checkLiteralFlag(ev.isLiveStorageVerified, false, `${ep}.isLiveStorageVerified`, findings, VanCashCollectionErrorCode.NonClaimBoundaryViolation, 'Live object storage is not verified in P9.12.');
      checkLiteralFlag(ev.isClearedFunds, false, `${ep}.isClearedFunds`, findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'Evidence ref does not prove cleared funds.');
      checkLiteralFlag(ev.isAuthoritativeP6Receipt, false, `${ep}.isAuthoritativeP6Receipt`, findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'Evidence ref is NOT a P6 receipt.');
      checkLiteralFlag(ev.isFinancialPosting, false, `${ep}.isFinancialPosting`, findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'Evidence ref is NOT a financial posting.');
      if (evId !== null && ev.supersededByEvidenceRefId === null) {
        validEvidenceIds.add(evId);
        if (evKindOk) validEvidenceKinds.add(ev.kind as CollectionEvidenceKind);
      }
    }
  }

  // Mandatory evidence per payment method for non-zero collections
  if (declared !== null && declared > 0n && typeof paymentMethod === 'string' && PAYMENT_METHODS.has(paymentMethod as PaymentMethod)) {
    const allowedKinds = REQUIRED_EVIDENCE_BY_METHOD[paymentMethod as PaymentMethod];
    if (!allowedKinds.some((k) => validEvidenceKinds.has(k))) {
      addFinding(findings, VanCashCollectionErrorCode.MissingMandatoryEvidence, 'blocking', 'collection.evidenceRefs', `Payment method "${paymentMethod}" requires one of [${allowedKinds.join(', ')}].`);
    }
  }

  // Layer 4: Authoritative P6 Receipt Non-Claim
  if (!isPlainRecord(c.p6ReceiptNonClaim)) {
    addFinding(findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'blocking', 'collection.p6ReceiptNonClaim', 'p6ReceiptNonClaim object is required.');
  } else {
    const p6r = c.p6ReceiptNonClaim;
    if (p6r.layer !== 'p6_authoritative_receipt_non_claim') {
      addFinding(findings, VanCashCollectionErrorCode.LayerConfusion, 'blocking', 'collection.p6ReceiptNonClaim.layer', 'Expected layer "p6_authoritative_receipt_non_claim".');
    }
    if (p6r.receiptState !== 'not_issued_in_p9') {
      addFinding(findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'blocking', 'collection.p6ReceiptNonClaim.receiptState', 'P9.12 cannot issue authoritative P6 receipts.');
    }
    if (p6r.p6PaymentReceiptIdRef !== null) {
      addFinding(findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'blocking', 'collection.p6ReceiptNonClaim.p6PaymentReceiptIdRef', 'P9.12 cannot attach an issued P6 PaymentReceiptId.');
    }
    checkLiteralFlag(p6r.isAuthoritativeP6Receipt, false, 'collection.p6ReceiptNonClaim.isAuthoritativeP6Receipt', findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'P9.12 cannot claim authoritative P6 receipt.');
    checkLiteralFlag(p6r.marksInvoicePaid, false, 'collection.p6ReceiptNonClaim.marksInvoicePaid', findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'P9.12 cannot mark invoices paid.');
  }

  // Layer 5: Actual Financial Posting Non-Claim
  if (!isPlainRecord(c.financialPostingNonClaim)) {
    addFinding(findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'blocking', 'collection.financialPostingNonClaim', 'financialPostingNonClaim object is required.');
  } else {
    const fp = c.financialPostingNonClaim;
    if (fp.layer !== 'financial_posting_non_claim') {
      addFinding(findings, VanCashCollectionErrorCode.LayerConfusion, 'blocking', 'collection.financialPostingNonClaim.layer', 'Expected layer "financial_posting_non_claim".');
    }
    if (fp.postingState !== 'not_posted_in_p9') {
      addFinding(findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'blocking', 'collection.financialPostingNonClaim.postingState', 'P9.12 cannot post financial transactions.');
    }
    if (fp.postedAmountPaisa !== null) {
      addFinding(findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'blocking', 'collection.financialPostingNonClaim.postedAmountPaisa', 'postedAmountPaisa must remain null in P9.12.');
    }
    checkLiteralFlag(fp.modifiesCustomerKhata, false, 'collection.financialPostingNonClaim.modifiesCustomerKhata', findings, VanCashCollectionErrorCode.KhataAuthorityForbidden, 'P9.12 cannot modify customer Khata.');
    checkLiteralFlag(fp.postsLedgerTransactions, false, 'collection.financialPostingNonClaim.postsLedgerTransactions', findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'P9.12 cannot post ledger transactions.');
    checkLiteralFlag(fp.authorizesRefund, false, 'collection.financialPostingNonClaim.authorizesRefund', findings, VanCashCollectionErrorCode.RefundAuthorityForbidden, 'P9.12 cannot authorize refunds.');
    checkLiteralFlag(fp.issuesCreditNote, false, 'collection.financialPostingNonClaim.issuesCreditNote', findings, VanCashCollectionErrorCode.CreditNoteAuthorityForbidden, 'P9.12 cannot issue credit notes.');
  }

  // Allocations (exact sum, no duplicate target allocation IDs or double-allocating same ref)
  if (!Array.isArray(c.allocations) || c.allocations.length > MAX_COLLECTION_ALLOCATIONS) {
    addFinding(findings, VanCashCollectionErrorCode.AllocationMismatch, 'blocking', 'collection.allocations', 'Invalid allocations array.');
  } else {
    const seenAllocIds = new Set<string>();
    const seenTargets = new Set<string>();
    let allocSum = 0n;
    for (let i = 0; i < c.allocations.length; i += 1) {
      const ap = `collection.allocations[${i}]`;
      const al: unknown = c.allocations[i];
      if (!isPlainRecord(al)) {
        addFinding(findings, VanCashCollectionErrorCode.AllocationMismatch, 'blocking', ap, 'Allocation must be a plain object.');
        continue;
      }
      const aId = checkStrictId(al.allocationRefId, `${ap}.allocationRefId`, findings);
      if (aId !== null) {
        if (seenAllocIds.has(aId)) {
          addFinding(findings, VanCashCollectionErrorCode.DuplicateAllocation, 'blocking', `${ap}.allocationRefId`, `Duplicate allocationRefId "${aId}".`);
        }
        seenAllocIds.add(aId);
      }
      checkTenantId(al.tenantId, ctx.expectedTenantId, `${ap}.tenantId`, findings);
      if (collectionId && al.collectionId !== collectionId) {
        addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', `${ap}.collectionId`, 'Allocation collectionId mismatch.');
      }
      const alOrderId = checkStrictId(al.salesOrderId, `${ap}.salesOrderId`, findings);
      if (orderId && alOrderId !== orderId) {
        addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', `${ap}.salesOrderId`, 'Allocation salesOrderId mismatch.');
      }
      const alInvId = checkStrictId(al.invoiceId, `${ap}.invoiceId`, findings, true);
      if (alOrderId !== null) {
        const targetKey = `${alOrderId}::${alInvId ?? 'NO_INVOICE'}`;
        if (seenTargets.has(targetKey)) {
          addFinding(findings, VanCashCollectionErrorCode.DuplicateAllocation, 'blocking', `${ap}.invoiceId`, `Duplicate allocation against target "${targetKey}".`);
        }
        seenTargets.add(targetKey);
      }
      checkCurrency(al.currency, `${ap}.currency`, findings);
      const aAmt = checkSafePaisa(al.allocatedAmountPaisa, `${ap}.allocatedAmountPaisa`, findings, true);
      if (aAmt !== null) {
        allocSum += aAmt;
        if (allocSum > MAX_SAFE_PAISA_AMOUNT) {
          addFinding(findings, VanCashCollectionErrorCode.AmountOverflow, 'blocking', `${ap}.allocatedAmountPaisa`, 'Total allocated paisa overflows safe ceiling.');
        }
      }
      if (al.p6PaymentAllocationIdRef !== null) {
        addFinding(findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'blocking', `${ap}.p6PaymentAllocationIdRef`, 'P9.12 cannot attach authoritative P6 PaymentAllocationId.');
      }
      checkLiteralFlag(al.isAuthoritativeAllocation, false, `${ap}.isAuthoritativeAllocation`, findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'P9.12 allocation is non-authoritative.');
    }
    if (allocated !== null && allocSum !== allocated) {
      addFinding(findings, VanCashCollectionErrorCode.AllocationMismatch, 'blocking', 'collection.allocations', `Sum of allocations (${allocSum.toString()}) must equal allocatedAmountPaisa (${allocated.toString()}).`);
    }
  }

  // Discrepancies (never auto-resolved or written off)
  if (!Array.isArray(c.discrepancies) || c.discrepancies.length > MAX_COLLECTION_DISCREPANCIES) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidDiscrepancy, 'blocking', 'collection.discrepancies', 'Invalid discrepancies array.');
  } else {
    if (c.discrepancies.length > 0) hasDiscrepancies = true;
    for (let i = 0; i < c.discrepancies.length; i += 1) {
      const dp = `collection.discrepancies[${i}]`;
      const disc: unknown = c.discrepancies[i];
      if (!isPlainRecord(disc)) {
        addFinding(findings, VanCashCollectionErrorCode.InvalidDiscrepancy, 'blocking', dp, 'Discrepancy must be a plain object.');
        continue;
      }
      checkStrictId(disc.discrepancyId, `${dp}.discrepancyId`, findings);
      if (typeof disc.type !== 'string' || !DISCREPANCY_TYPES.has(disc.type as VanCollectionDiscrepancyType)) {
        addFinding(findings, VanCashCollectionErrorCode.InvalidDiscrepancy, 'blocking', `${dp}.type`, 'Invalid discrepancy type.');
      }
      checkCurrency(disc.currency, `${dp}.currency`, findings);
      checkSafePaisa(disc.amountPaisa, `${dp}.amountPaisa`, findings, true);
      checkText(disc.reasonCode, `${dp}.reasonCode`, findings, { minLen: 2, maxLen: 64 });
      checkText(disc.description, `${dp}.description`, findings, { minLen: 3, maxLen: MAX_COLLECTION_TEXT_LENGTH });
      if (typeof disc.resolutionState !== 'string' || !DISCREPANCY_STATES.has(disc.resolutionState as VanCollectionDiscrepancyState)) {
        addFinding(findings, VanCashCollectionErrorCode.InvalidDiscrepancy, 'blocking', `${dp}.resolutionState`, `Unsupported resolutionState "${String(disc.resolutionState)}" in P9.12.`);
      }
      if (!Array.isArray(disc.evidenceRefIds) || disc.evidenceRefIds.length === 0) {
        addFinding(findings, VanCashCollectionErrorCode.MissingMandatoryEvidence, 'blocking', `${dp}.evidenceRefIds`, 'Discrepancy requires at least one valid evidence reference.');
      } else {
        for (let k = 0; k < disc.evidenceRefIds.length; k += 1) {
          const refId: unknown = disc.evidenceRefIds[k];
          if (typeof refId !== 'string' || !validEvidenceIds.has(refId)) {
            addFinding(findings, VanCashCollectionErrorCode.MissingMandatoryEvidence, 'blocking', `${dp}.evidenceRefIds[${k}]`, `Discrepancy evidenceRefId "${String(refId)}" is missing, invalid, or superseded.`);
          }
        }
      }
      checkLiteralFlag(disc.autoResolved, false, `${dp}.autoResolved`, findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'Discrepancies cannot be auto-resolved in P9.12.');
      checkLiteralFlag(disc.writesOffAmount, false, `${dp}.writesOffAmount`, findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'P9.12 cannot write off discrepancies.');
    }
  }

  // Offline replay metadata & payload mutation check
  if (!isPlainRecord(c.offlineReplay)) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.offlineReplay', 'offlineReplay metadata is required.');
  } else {
    const or = c.offlineReplay;
    const offOpId = checkStrictId(or.offlineOpId, 'collection.offlineReplay.offlineOpId', findings, true);
    if (typeof or.syncState !== 'string' || !OFFLINE_SYNC_STATES.has(or.syncState as VanCollectionOfflineSyncState)) {
      addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.offlineReplay.syncState', 'Invalid offline syncState.');
    } else if (or.syncState !== 'online_declaration' && offOpId === null) {
      addFinding(findings, VanCashCollectionErrorCode.InvalidIdentifier, 'blocking', 'collection.offlineReplay.offlineOpId', 'Offline sync state requires offlineOpId.');
    }
    if (typeof or.attemptNumber !== 'number' || !Number.isSafeInteger(or.attemptNumber) || or.attemptNumber < 1) {
      addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.offlineReplay.attemptNumber', 'Expected safe integer attemptNumber >= 1.');
    }
    const offDigest = typeof or.payloadDigestSha256 === 'string' && SHA256_HEX_RE.test(or.payloadDigestSha256) ? or.payloadDigestSha256 : null;
    if (offDigest === null) {
      addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'collection.offlineReplay.payloadDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
    } else if (offOpId !== null && ctx.priorOfflineOpDigests?.has(offOpId)) {
      const priorOff = ctx.priorOfflineOpDigests.get(offOpId);
      if (priorOff !== offDigest) {
        addFinding(findings, VanCashCollectionErrorCode.OfflineReplayMutation, 'blocking', 'collection.offlineReplay.payloadDigestSha256', `Offline replay "${offOpId}" payload digest mutated.`);
      } else {
        addFinding(findings, VanCashCollectionErrorCode.DuplicateOperationId, 'blocking', 'collection.offlineReplay.offlineOpId', `Duplicate offlineOpId "${offOpId}".`);
      }
    }
    const recOff = checkIsoUtc(or.recordedOfflineAtUtc, 'collection.offlineReplay.recordedOfflineAtUtc', findings, true);
    const repOff = checkIsoUtc(or.replayedAtUtc, 'collection.offlineReplay.replayedAtUtc', findings, true);
    if (recOff !== null && repOff !== null && compareIsoUtc(recOff, repOff) > 0) {
      addFinding(findings, VanCashCollectionErrorCode.InvalidChronology, 'blocking', 'collection.offlineReplay.replayedAtUtc', 'replayedAtUtc cannot precede recordedOfflineAtUtc.');
    }
    checkLiteralFlag(or.isDurableQueueVerified, false, 'collection.offlineReplay.isDurableQueueVerified', findings, VanCashCollectionErrorCode.NonClaimBoundaryViolation, 'Durable offline queue is not verified in P9.12.');
  }

  // Chronology, version & root non-claims
  const createdAt = checkIsoUtc(c.createdAtUtc, 'collection.createdAtUtc', findings);
  const updatedAt = checkIsoUtc(c.updatedAtUtc, 'collection.updatedAtUtc', findings);
  if (createdAt !== null && updatedAt !== null && compareIsoUtc(createdAt, updatedAt) > 0) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidChronology, 'blocking', 'collection.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  if (typeof c.version !== 'number' || !Number.isSafeInteger(c.version) || c.version < 1) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidVersion, 'blocking', 'collection.version', 'Expected safe integer >= 1.');
  }

  checkLiteralFlag(c.createsAuthoritativeReceipt, false, 'collection.createsAuthoritativeReceipt', findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'P9.12 cannot create authoritative receipts.');
  checkLiteralFlag(c.marksInvoicePaid, false, 'collection.marksInvoicePaid', findings, VanCashCollectionErrorCode.ReceiptAuthorityForbidden, 'P9.12 cannot mark invoices paid.');
  checkLiteralFlag(c.modifiesCustomerKhata, false, 'collection.modifiesCustomerKhata', findings, VanCashCollectionErrorCode.KhataAuthorityForbidden, 'P9.12 cannot modify customer Khata.');
  checkLiteralFlag(c.postsLedgerTransactions, false, 'collection.postsLedgerTransactions', findings, VanCashCollectionErrorCode.FinancialAuthorityForbidden, 'P9.12 cannot post ledger transactions.');
  checkLiteralFlag(c.authorizesRefund, false, 'collection.authorizesRefund', findings, VanCashCollectionErrorCode.RefundAuthorityForbidden, 'P9.12 cannot authorize refunds.');
  checkLiteralFlag(c.issuesCreditNote, false, 'collection.issuesCreditNote', findings, VanCashCollectionErrorCode.CreditNoteAuthorityForbidden, 'P9.12 cannot issue credit notes.');
  checkLiteralFlag(c.enablesWarehousePosting, false, 'collection.enablesWarehousePosting', findings, VanCashCollectionErrorCode.NonClaimBoundaryViolation, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(c.providesConcurrencySafety, false, 'collection.providesConcurrencySafety', findings, VanCashCollectionErrorCode.NonClaimBoundaryViolation, 'Pure contract provides no concurrency safety.');

  const blocking = findings.filter((f) => f.severity === 'blocking');
  if (blocking.length === 0) {
    return buildResult('READY_FOR_P6_REVALIDATION');
  }
  const onlyMissing = blocking.every((f) => f.code === VanCashCollectionErrorCode.MissingMandatoryEvidence);
  return buildResult(onlyMissing ? 'INCOMPLETE' : 'BLOCKED');
}

// ---------------------------------------------------------------------------
// Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateCashCollectionTransition(
  raw: unknown,
  current: VanCashCollectionRecord,
  ctx: CashCollectionValidationContext,
): VanCashCollectionResult<TransitionCashCollectionRequest> {
  const findings: VanCashCollectionFinding[] = [];
  if (!scanHostileInput(raw, 'transitionCashCollection', findings)) {
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== VAN_CASH_COLLECTION_VERSION) {
    addFinding(findings, VanCashCollectionErrorCode.MalformedInput, 'blocking', 'transitionCashCollection.contractVersion', `Expected "${VAN_CASH_COLLECTION_VERSION}".`);
  }
  checkStrictId(r.operationId, 'transitionCashCollection.operationId', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionCashCollection.tenantId', findings);
  if (r.collectionId !== current.collectionId) {
    addFinding(findings, VanCashCollectionErrorCode.ReferenceMismatch, 'blocking', 'transitionCashCollection.collectionId', 'collectionId mismatch.');
  }
  if (typeof r.expectedVersion !== 'number' || r.expectedVersion !== current.version) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidVersion, 'blocking', 'transitionCashCollection.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  checkStrictId(r.requestedByActorId, 'transitionCashCollection.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'transitionCashCollection.requestedByActorKind', findings);
  const roleOk = typeof r.requestedByRole === 'string' && ACTOR_ROLES.has(r.requestedByRole as VanCashCollectionActorRole);
  if (!roleOk) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidStatus, 'blocking', 'transitionCashCollection.requestedByRole', 'Invalid role.');
  }
  checkIsoUtc(r.requestedAtUtc, 'transitionCashCollection.requestedAtUtc', findings);

  if (CASH_COLLECTION_TERMINAL_STATUSES.has(current.status)) {
    addFinding(findings, VanCashCollectionErrorCode.TerminalStateLocked, 'blocking', 'current.status', `Status "${current.status}" is terminal.`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  if (typeof r.targetStatus !== 'string' || !COLLECTION_STATUSES.has(r.targetStatus as VanCashCollectionStatus)) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidStatus, 'blocking', 'transitionCashCollection.targetStatus', 'Invalid targetStatus.');
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  const rule = CASH_COLLECTION_TRANSITION_RULES.find(
    (x) => x.fromStatus === current.status && x.toStatus === r.targetStatus,
  );
  if (!rule) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidTransition, 'blocking', 'transitionCashCollection.targetStatus', `Transition "${current.status}" -> "${r.targetStatus}" is not permitted.`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  if (roleOk && !rule.authorizedRoles.includes(r.requestedByRole as VanCashCollectionActorRole)) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidTransition, 'blocking', 'transitionCashCollection.requestedByRole', `Role "${String(r.requestedByRole)}" cannot execute this transition.`);
  }
  const reason = checkText(r.reason, 'transitionCashCollection.reason', findings, { nullable: true, minLen: 3 });
  if (rule.requiresReason && reason === null) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidTransition, 'blocking', 'transitionCashCollection.reason', `Transition to "${r.targetStatus}" requires a reason.`);
  }
  if (r.targetStatus === 'READY_FOR_P6_REVALIDATION') {
    const evalRes = evaluateVanCashCollection(current, ctx);
    for (const bf of evalRes.blockingIssues) findings.push(bf);
  }
  if (findings.length === 0) {
    return Object.freeze({
      ok: true,
      value: raw as TransitionCashCollectionRequest,
      findings: Object.freeze([] as const),
    });
  }
  return Object.freeze({ ok: false, findings: Object.freeze(findings) });
}

// ---------------------------------------------------------------------------
// Daily Declared Collection Summary Builder (Non-Authoritative Reconciliation)
// ---------------------------------------------------------------------------

export function buildDailyCollectionSummary(
  params: {
    readonly summaryId: VanDailyCollectionSummary['summaryId'];
    readonly reconciliationIdRef?: VanDailyCollectionSummary['reconciliationIdRef'];
    readonly sessionId: VanDailyCollectionSummary['sessionId'];
    readonly vanTripId: VanDailyCollectionSummary['vanTripId'];
    readonly businessDateIso: string;
  },
  collections: readonly VanCashCollectionRecord[],
  ctx: CashCollectionValidationContext,
): VanCashCollectionResult<VanDailyCollectionSummary> {
  const findings: VanCashCollectionFinding[] = [];
  if (!ISO_DATE_RE.test(params.businessDateIso)) {
    addFinding(findings, VanCashCollectionErrorCode.InvalidTimestamp, 'blocking', 'summary.businessDateIso', 'Expected YYYY-MM-DD business date.');
  }
  if (collections.length > MAX_DAILY_SUMMARY_ITEMS) {
    addFinding(findings, VanCashCollectionErrorCode.PayloadOversized, 'blocking', 'summary.collections', `Exceeds max daily summary items (${MAX_DAILY_SUMMARY_ITEMS}).`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }

  let cashTotal = 0n;
  let nonCashTotal = 0n;
  let allocatedTotal = 0n;
  let unallocatedTotal = 0n;
  let shortageTotal = 0n;
  let excessTotal = 0n;
  let disputedTotal = 0n;
  let unresolvedDiscrepancies = 0;
  let hasBlocked = false;
  let hasIncomplete = false;
  const seenCollectionIds = new Set<string>();
  const collectionIds: VanDailyCollectionSummary['collectionIds'][number][] = [];

  for (let i = 0; i < collections.length; i += 1) {
    const rec = collections[i];
    if (seenCollectionIds.has(rec.collectionId)) {
      addFinding(findings, VanCashCollectionErrorCode.DuplicateCollection, 'blocking', `summary.collections[${i}].collectionId`, `Duplicate collection "${rec.collectionId}" in daily summary.`);
      continue;
    }
    seenCollectionIds.add(rec.collectionId);
    collectionIds.push(rec.collectionId);

    const evalRes = evaluateVanCashCollection(rec, {
      ...ctx,
      expectedSessionId: params.sessionId,
      expectedSalesOrderId: undefined,
      expectedInvoiceId: undefined,
    });
    if (evalRes.computedStatus === 'BLOCKED') hasBlocked = true;
    if (evalRes.computedStatus === 'INCOMPLETE') hasIncomplete = true;

    if (rec.paymentMethod === 'cash') {
      cashTotal += rec.declaredAmountPaisa;
    } else {
      nonCashTotal += rec.declaredAmountPaisa;
    }
    allocatedTotal += rec.allocatedAmountPaisa;
    unallocatedTotal += rec.unallocatedAmountPaisa;

    for (const disc of rec.discrepancies) {
      unresolvedDiscrepancies += 1;
      if (disc.type === 'shortage') shortageTotal += disc.amountPaisa;
      else if (disc.type === 'excess') excessTotal += disc.amountPaisa;
      else if (disc.type === 'disputed') disputedTotal += disc.amountPaisa;
    }
  }

  if (
    cashTotal > MAX_SAFE_PAISA_AMOUNT ||
    nonCashTotal > MAX_SAFE_PAISA_AMOUNT ||
    cashTotal + nonCashTotal > MAX_SAFE_PAISA_AMOUNT ||
    allocatedTotal + unallocatedTotal > MAX_SAFE_PAISA_AMOUNT
  ) {
    addFinding(findings, VanCashCollectionErrorCode.AmountOverflow, 'blocking', 'summary.declaredTotalPaisa', 'Daily summary total overflows safe paisa ceiling.');
  }

  if (findings.length > 0) {
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }

  let reconciliationStatus: VanCollectionReconciliationStatus = 'DECLARED_BALANCED';
  if (hasBlocked) reconciliationStatus = 'BLOCKED';
  else if (hasIncomplete) reconciliationStatus = 'INCOMPLETE';
  else if (unresolvedDiscrepancies > 0) reconciliationStatus = 'RECONCILIATION_DISCREPANCY_OPEN';

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      contractVersion: VAN_CASH_COLLECTION_VERSION,
      summaryId: params.summaryId,
      reconciliationIdRef: params.reconciliationIdRef ?? null,
      tenantId: ctx.expectedTenantId as VanDailyCollectionSummary['tenantId'],
      sessionId: params.sessionId,
      vanTripId: params.vanTripId,
      businessDateIso: params.businessDateIso,
      currency: SUPPORTED_COST_CURRENCY,
      collectionIds: Object.freeze(collectionIds),
      declaredCashTotalPaisa: cashTotal as PaisaAmount,
      declaredNonCashTotalPaisa: nonCashTotal as PaisaAmount,
      declaredTotalPaisa: (cashTotal + nonCashTotal) as PaisaAmount,
      declaredAllocatedTotalPaisa: allocatedTotal as PaisaAmount,
      declaredUnallocatedTotalPaisa: unallocatedTotal as PaisaAmount,
      declaredShortageTotalPaisa: shortageTotal as PaisaAmount,
      declaredExcessTotalPaisa: excessTotal as PaisaAmount,
      declaredDisputedTotalPaisa: disputedTotal as PaisaAmount,
      authoritativeReceivedTotalPaisa: null,
      authoritativeLedgerBalancePaisa: null,
      unresolvedDiscrepancyCount: unresolvedDiscrepancies,
      reconciliationStatus,
      isAuthoritativeFinancialClose: false,
      modifiesCustomerKhata: false,
      postsLedgerTransactions: false,
    }),
    findings: Object.freeze([] as const),
  });
}
