/**
 * DISTROVA — P6.09: Deterministic Credit Limits, Exposure & Approval Controls.
 *
 * Module Version: `p6.09.v1`
 * Import Policy: DEEP-IMPORT ONLY — do NOT re-export from `src/shared/index.ts`.
 *
 * PURE & ISOMORPHIC GUARANTEES:
 * - Strict `BigInt` paisa arithmetic only (zero floating-point calculations).
 * - Zero clock (`Date.now` / `new Date`), randomness, network, filesystem, or DB calls.
 * - Zero mutation of caller-owned inputs; all returned results/snapshots are deep-frozen.
 *
 * AUTHORITY, CONCURRENCY & POLICY BOUNDARIES:
 * - Authoritative posted receivable balance is derived strictly from append-only
 *   `CustomerLedgerEntryRecord[]` (`SUM(debit) - SUM(credit)`). Missing evidence is
 *   NEVER coerced to `0n`.
 * - Reuses P5 `validatePartyApprovalEvidence` (`partyIdentityValidators.ts`) for inner
 *   approval evidence without modifying P5 contracts (preserving CF-01 compatibility note:
 *   `PartyApprovalSubjectType` currently contains P5 subject types only, while outer
 *   `SalesApprovalEvidenceRef.subjectType` enforces `'credit_limit_override'`).
 * - `P6-OD-02` (credit limits, grace, ageing, exposure inclusions, override authority)
 *   and `P6-OD-04` (tax-inclusive basis) remain `UNRESOLVED_POLICY_REQUIRED`.
 *   Caller-supplied booleans (`ownerRatificationClaim`, `isApproved`) CANNOT ratify them.
 * - Concurrency safety (`SELECT ... FOR UPDATE` on `customer_credit_account`) is NOT
 *   claimed by this pure evaluator (`concurrencyGuaranteed: false`).
 * - `ActorKind.AiAgent` is unconditionally blocked (`NO_AI`).
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import { addPaisa, asPaisa, serializePaisa, subtractPaisa, type PaisaAmount } from './money.ts';
import type { CustomerId, PartyId, PartyLifecycleStatus } from './partyIdentityContracts.ts';
import { validatePartyApprovalEvidence } from './partyIdentityValidators.ts';
import type {
  CustomerLifecycleStatus,
  CustomerRelationshipId,
} from './relationshipLifecycleArchitectureContracts.ts';
import {
  MAX_SALES_ID_LENGTH,
  P6_OWNER_DECISION_REGISTER,
  type CustomerLedgerEntryRecord,
  type CustomerLedgerEntryType,
  type SalesApprovalEvidenceRef,
  type SalesOrderId,
} from './salesOrderContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';

export const SALES_CREDIT_ENGINE_VERSION = 'p6.09.v1' as const;
export const CREDIT_INTEGRITY_ALGORITHM = 'canonical-json-fnv1a64x2' as const;
export const MAX_LEDGER_ENTRIES_EVALUATED = 10_000 as const;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const SIGNED_INT_PATTERN = /^-?\d+$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const MAX_SCAN_DEPTH = 16 as const;
const MAX_SCAN_NODES = 50_000 as const;

const VALID_PARTY_STATUSES: ReadonlySet<string> = new Set<PartyLifecycleStatus>([
  'unverified_draft',
  'pending_review',
  'active',
  'restricted_hold',
  'merged_superseded',
  'split_superseded',
  'archived',
]);

const VALID_CUSTOMER_STATUSES: ReadonlySet<string> = new Set<CustomerLifecycleStatus>([
  'unverified_draft',
  'pending_review',
  'active',
  'inactive',
  'suspended',
  'blocked',
  'archived',
]);

const LEDGER_ENTRY_DIRECTION: Readonly<Record<CustomerLedgerEntryType, 'debit' | 'credit'>> = Object.freeze({
  invoice_debit: 'debit',
  payment_reversal_debit: 'debit',
  opening_balance_debit: 'debit',
  manual_adjustment_debit: 'debit',
  credit_note_credit: 'credit',
  payment_credit: 'credit',
  opening_balance_credit: 'credit',
  manual_adjustment_credit: 'credit',
});

export type CreditPolicyMode = 'enforce_ratified_policy' | 'explicit_caller_simulation';

export type PendingChequeTreatment = 'include_in_exposure' | 'exclude_from_exposure';
export type UnappliedCreditTreatment = 'exclude_pending_policy' | 'offset_exposure';
export type OrderExposureBasis = 'net_before_tax_preview' | 'tax_inclusive_blocked_p6_od_04';

export type CreditDecisionOutcome =
  | 'BLOCKED_UNRESOLVED_POLICY'
  | 'INVALID_OR_INCOMPLETE_EVIDENCE'
  | 'REJECTED_PARTY_OR_CUSTOMER_HOLD'
  | 'REJECTED_LIMIT_EXCEEDED'
  | 'APPROVED_WITHIN_LIMIT_SIMULATION'
  | 'APPROVED_OVERRIDE_SIMULATION';

export enum CreditErrorCode {
  MalformedInput = 'MALFORMED_INPUT',
  UnsafeObjectStructure = 'UNSAFE_OBJECT_STRUCTURE',
  InvalidIdentifier = 'INVALID_IDENTIFIER',
  InvalidCurrency = 'INVALID_CURRENCY',
  InvalidAmount = 'INVALID_AMOUNT',
  MissingRequiredEvidence = 'MISSING_REQUIRED_EVIDENCE',
  MissingRequiredPolicyInput = 'MISSING_REQUIRED_POLICY_INPUT',
  UnresolvedPolicyBlocked = 'UNRESOLVED_POLICY_BLOCKED',
  TaxBasisUnresolved = 'TAX_BASIS_UNRESOLVED',
  TenantMismatch = 'TENANT_MISMATCH',
  CustomerIdentityMismatch = 'CUSTOMER_IDENTITY_MISMATCH',
  WalkInCreditForbidden = 'WALK_IN_CREDIT_FORBIDDEN',
  AiActorForbidden = 'AI_ACTOR_FORBIDDEN',
  PartyHoldBlocked = 'PARTY_HOLD_BLOCKED',
  CustomerNotActive = 'CUSTOMER_NOT_ACTIVE',
  EvidenceTimestampInvalid = 'EVIDENCE_TIMESTAMP_INVALID',
  EvidenceStale = 'EVIDENCE_STALE',
  EvidenceFutureDated = 'EVIDENCE_FUTURE_DATED',
  DuplicateLedgerEntryId = 'DUPLICATE_LEDGER_ENTRY_ID',
  DuplicateLedgerSequence = 'DUPLICATE_LEDGER_SEQUENCE',
  InvalidLedgerEntry = 'INVALID_LEDGER_ENTRY',
  LedgerDirectionMismatch = 'LEDGER_DIRECTION_MISMATCH',
  ArProjectionMismatch = 'AR_PROJECTION_MISMATCH',
  ArithmeticOverflow = 'ARITHMETIC_OVERFLOW',
  CreditLimitExceeded = 'CREDIT_LIMIT_EXCEEDED',
  InvalidApprovalEvidence = 'INVALID_APPROVAL_EVIDENCE',
  ApprovalExpired = 'APPROVAL_EXPIRED',
  SegregationOfDutiesViolation = 'SEGREGATION_OF_DUTIES_VIOLATION',
  SnapshotVersionUnsupported = 'SNAPSHOT_VERSION_UNSUPPORTED',
  SnapshotIntegrityMismatch = 'SNAPSHOT_INTEGRITY_MISMATCH',
  SnapshotRecomputationMismatch = 'SNAPSHOT_RECOMPUTATION_MISMATCH',
  SnapshotNotImmutable = 'SNAPSHOT_NOT_IMMUTABLE',
}

export interface CreditDiagnostic {
  readonly code: CreditErrorCode;
  readonly path: string;
  readonly message: string;
}

export interface CreditActorContext {
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly tenantId: TenantId;
}

export interface ExplicitCreditSimulationPolicy {
  readonly pendingChequeTreatment: PendingChequeTreatment;
  readonly unappliedCreditTreatment: UnappliedCreditTreatment;
  readonly orderExposureBasis: OrderExposureBasis;
  readonly maxEvidenceAgeSeconds: number;
  readonly allowOverrideWithValidApproval: boolean;
}

export interface CreditExposureEvidenceInput {
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId | null;
  readonly partyLifecycleStatus: PartyLifecycleStatus;
  readonly customerLifecycleStatus: CustomerLifecycleStatus;
  readonly currency: SupportedCostCurrency;
  readonly approvedCreditLimitPaisa: PaisaAmount | null;
  readonly ledgerEntries: readonly CustomerLedgerEntryRecord[] | null;
  readonly pendingConfirmedOrderPaisa: PaisaAmount | null;
  readonly pendingChequeExposurePaisa: PaisaAmount | null;
  readonly unappliedPaymentCreditPaisa: PaisaAmount | null;
  readonly otherExposurePaisa: PaisaAmount | null;
  /** Optional non-authoritative projection checked against derived ledger sum when present. */
  readonly cachedArProjectionPaisa?: PaisaAmount | null;
  readonly evidenceCapturedAtIso: string | null;
  readonly isSnapshotComplete: boolean;
}

export interface CreditEvaluationRequest {
  readonly exposureSnapshotId: string;
  readonly salesOrderId: SalesOrderId;
  readonly orderVersion: number;
  readonly actor: CreditActorContext;
  readonly evaluatedAtIso: string;
  readonly orderExposurePaisa: PaisaAmount | null;
  readonly policyMode?: CreditPolicyMode;
  readonly simulationPolicy?: ExplicitCreditSimulationPolicy | null;
  readonly evidence: CreditExposureEvidenceInput | null;
  readonly overrideApprovalRef?: SalesApprovalEvidenceRef | null;
  /** Caller flags are explicitly ignored; P6-OD-02/04 cannot be ratified by callers. */
  readonly ownerRatificationClaim?: boolean;
  readonly isApprovedClaim?: boolean;
}

export interface SerializedLedgerEvidenceSummary {
  readonly entryId: string;
  readonly sequence: string;
  readonly entryType: CustomerLedgerEntryType;
  readonly direction: 'debit' | 'credit';
  readonly amountPaisa: string;
  readonly currency: SupportedCostCurrency;
}

export interface ImmutableCreditExposureSnapshot {
  readonly calculationVersion: typeof SALES_CREDIT_ENGINE_VERSION;
  readonly integrityAlgorithm: typeof CREDIT_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly exposureSnapshotId: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly isImmutable: true;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly concurrencyGuaranteed: false;
  readonly outcome:
    | 'APPROVED_WITHIN_LIMIT_SIMULATION'
    | 'APPROVED_OVERRIDE_SIMULATION'
    | 'REJECTED_LIMIT_EXCEEDED';
  readonly policyReferences: {
    readonly creditPolicyId: 'P6-OD-02';
    readonly creditPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
    readonly taxPolicyId: 'P6-OD-04';
    readonly taxPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
    readonly pendingChequeTreatment: PendingChequeTreatment;
    readonly unappliedCreditTreatment: UnappliedCreditTreatment;
    readonly orderExposureBasis: 'net_before_tax_preview';
    readonly maxEvidenceAgeSeconds: number;
    readonly allowOverrideWithValidApproval: boolean;
    readonly callerRatificationClaimIgnored: boolean;
  };
  readonly inputs: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
    readonly partyId: string;
    readonly customerId: string;
    readonly customerRelationshipId: string;
    readonly salesOrderId: string;
    readonly orderVersion: number;
    readonly currency: SupportedCostCurrency;
    readonly evaluatedAtIso: string;
    readonly evidenceCapturedAtIso: string;
    readonly approvedCreditLimitPaisa: string;
    readonly ledgerEntries: readonly SerializedLedgerEvidenceSummary[];
    readonly pendingConfirmedOrderPaisa: string;
    readonly pendingChequeExposurePaisa: string;
    readonly unappliedPaymentCreditPaisa: string;
    readonly otherExposurePaisa: string;
    readonly orderExposurePaisa: string;
    readonly overrideApprovalRefId: string | null;
    readonly overrideApprovedByActorId: string | null;
    readonly overrideSubmittedByActorId: string | null;
  };
  readonly outputs: {
    readonly lastLedgerSequence: string;
    readonly postedReceivablePaisa: string;
    readonly includedPendingChequePaisa: string;
    readonly appliedUnappliedCreditPaisa: string;
    readonly baseExposureBeforeOrderPaisa: string;
    readonly totalExposureAfterOrderPaisa: string;
    readonly availableBeforeOrderPaisa: string;
    readonly availableAfterOrderPaisa: string;
    readonly exceededByPaisa: string;
  };
}

export interface CreditEvaluationResult {
  readonly outcome: CreditDecisionOutcome;
  readonly approved: boolean;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly concurrencyGuaranteed: false;
  readonly blockedDecisionIds: readonly ('P6-OD-02' | 'P6-OD-04' | 'P6-OD-08')[];
  readonly snapshot: ImmutableCreditExposureSnapshot | null;
  readonly diagnostics: readonly CreditDiagnostic[];
}

export interface CreditSnapshotVerificationResult {
  readonly valid: boolean;
  readonly calculationVersion: string | null;
  readonly diagnostics: readonly CreditDiagnostic[];
}

// ---------------------------------------------------------------------------
// Internal pure helpers
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function makeDiagnostic(code: CreditErrorCode, path: string, message: string): CreditDiagnostic {
  return Object.freeze({ code, path, message });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanHostileInput(
  value: unknown,
  path: string,
  diagnostics: CreditDiagnostic[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { count: 0 },
): void {
  if (depth > MAX_SCAN_DEPTH) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.UnsafeObjectStructure, path, 'Input nesting exceeds safe depth.'),
    );
    return;
  }
  counter.count += 1;
  if (counter.count > MAX_SCAN_NODES) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.UnsafeObjectStructure, path, 'Input graph exceeds safe node bound.'),
    );
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.UnsafeObjectStructure, path, 'Circular object reference rejected.'),
    );
    return;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc || desc.get || desc.set) {
        diagnostics.push(
          makeDiagnostic(CreditErrorCode.UnsafeObjectStructure, `${path}[${i}]`, 'Sparse or accessor array rejected.'),
        );
        return;
      }
      scanHostileInput(desc.value, `${path}[${i}]`, diagnostics, seen, depth + 1, counter);
    }
    return;
  }

  if (!isPlainObject(value)) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.UnsafeObjectStructure, path, 'Only plain data objects and arrays are accepted.'),
    );
    return;
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      diagnostics.push(
        makeDiagnostic(CreditErrorCode.UnsafeObjectStructure, path, 'Symbol keys are rejected.'),
      );
      return;
    }
    if (FORBIDDEN_KEYS.has(key)) {
      diagnostics.push(
        makeDiagnostic(CreditErrorCode.UnsafeObjectStructure, `${path}.${key}`, `Forbidden key "${key}" rejected.`),
      );
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get || desc.set) {
      diagnostics.push(
        makeDiagnostic(CreditErrorCode.UnsafeObjectStructure, `${path}.${key}`, 'Accessor properties are rejected.'),
      );
      return;
    }
    scanHostileInput(desc.value, `${path}.${key}`, diagnostics, seen, depth + 1, counter);
  }
}

function validateId(raw: unknown, path: string, diagnostics: CreditDiagnostic[]): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    diagnostics.push(makeDiagnostic(CreditErrorCode.InvalidIdentifier, path, 'Expected non-empty string identifier.'));
    return null;
  }
  if (raw !== raw.trim() || raw.length > MAX_SALES_ID_LENGTH || CONTROL_CHAR_PATTERN.test(raw)) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.InvalidIdentifier,
        path,
        `Identifier must be trimmed, <= ${MAX_SALES_ID_LENGTH} chars, and free of control characters.`,
      ),
    );
    return null;
  }
  return raw;
}

function parseIsoUtcSeconds(iso: string): bigint | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = Number.parseInt(match[6], 10);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return null;

  const y = BigInt(year);
  const prevY = y - 1n;
  const monthOffsets = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const days =
    prevY * 365n +
    prevY / 4n -
    prevY / 100n +
    prevY / 400n +
    BigInt(monthOffsets[month - 1] + (month > 2 && isLeap ? 1 : 0) + (day - 1));
  return days * 86400n + BigInt(hour) * 3600n + BigInt(minute) * 60n + BigInt(second);
}

function validateIsoUtc(raw: unknown, path: string, diagnostics: CreditDiagnostic[]): { readonly iso: string; readonly epochSec: bigint } | null {
  if (typeof raw !== 'string' || !STRICT_ISO_UTC_PATTERN.test(raw)) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.EvidenceTimestampInvalid,
        path,
        'Timestamp must be strict ISO-8601 UTC format (YYYY-MM-DDTHH:mm:ssZ).',
      ),
    );
    return null;
  }
  const epochSec = parseIsoUtcSeconds(raw);
  if (epochSec === null) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.EvidenceTimestampInvalid, path, 'Invalid calendar date/time in timestamp.'),
    );
    return null;
  }
  return { iso: raw, epochSec };
}

function validateNonNegativeBigIntPaisa(
  raw: unknown,
  path: string,
  diagnostics: CreditDiagnostic[],
): PaisaAmount | null {
  if (raw === null || raw === undefined || typeof raw !== 'bigint') {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.MissingRequiredEvidence,
        path,
        'Required BigInt paisa amount is missing or non-bigint (never coerced to 0n).',
      ),
    );
    return null;
  }
  if (raw < 0n || raw > MAX_COST_PAISA) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.InvalidAmount,
        path,
        'Amount must be within [0n, MAX_COST_PAISA].',
      ),
    );
    return null;
  }
  return asPaisa(raw);
}

function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJsonStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
}

function computeCanonicalDigest(payload: unknown): string {
  const text = canonicalJsonStringify(payload);
  const MASK_64 = 0xffffffffffffffffn;
  const PRIME_64 = 0x100000001b3n;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  for (let i = 0; i < text.length; i += 1) {
    const code = BigInt(text.charCodeAt(i));
    h1 ^= code;
    h1 = (h1 * PRIME_64) & MASK_64;
    h2 ^= code ^ BigInt((i + 1) & 0xff);
    h2 = (h2 * PRIME_64) & MASK_64;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

function derivePostedBalanceFromSummaries(
  entries: readonly SerializedLedgerEvidenceSummary[],
): { readonly postedReceivablePaisa: PaisaAmount; readonly lastLedgerSequence: bigint } {
  const sorted = [...entries].sort((a, b) => {
    const sa = BigInt(a.sequence);
    const sb = BigInt(b.sequence);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  });
  let balance = 0n;
  let lastSeq = 0n;
  for (const e of sorted) {
    const amount = BigInt(e.amountPaisa);
    balance += e.direction === 'debit' ? amount : -amount;
    const seq = BigInt(e.sequence);
    if (seq > lastSeq) lastSeq = seq;
  }
  return { postedReceivablePaisa: asPaisa(balance), lastLedgerSequence: lastSeq };
}

function computeExposureOutputs(params: {
  readonly approvedCreditLimitPaisa: PaisaAmount;
  readonly postedReceivablePaisa: PaisaAmount;
  readonly pendingConfirmedOrderPaisa: PaisaAmount;
  readonly pendingChequeExposurePaisa: PaisaAmount;
  readonly unappliedPaymentCreditPaisa: PaisaAmount;
  readonly otherExposurePaisa: PaisaAmount;
  readonly orderExposurePaisa: PaisaAmount;
  readonly pendingChequeTreatment: PendingChequeTreatment;
  readonly unappliedCreditTreatment: UnappliedCreditTreatment;
}) {
  const includedPendingChequePaisa =
    params.pendingChequeTreatment === 'include_in_exposure'
      ? params.pendingChequeExposurePaisa
      : asPaisa(0n);
  const appliedUnappliedCreditPaisa =
    params.unappliedCreditTreatment === 'offset_exposure'
      ? params.unappliedPaymentCreditPaisa
      : asPaisa(0n);

  const grossBeforeOrder = addPaisa(
    addPaisa(params.postedReceivablePaisa, params.pendingConfirmedOrderPaisa),
    addPaisa(includedPendingChequePaisa, params.otherExposurePaisa),
  );
  const baseExposureBeforeOrderPaisa = subtractPaisa(grossBeforeOrder, appliedUnappliedCreditPaisa);
  const totalExposureAfterOrderPaisa = addPaisa(baseExposureBeforeOrderPaisa, params.orderExposurePaisa);
  const availableBeforeOrderPaisa = subtractPaisa(
    params.approvedCreditLimitPaisa,
    baseExposureBeforeOrderPaisa,
  );
  const availableAfterOrderPaisa = subtractPaisa(
    params.approvedCreditLimitPaisa,
    totalExposureAfterOrderPaisa,
  );
  const exceededByPaisa =
    totalExposureAfterOrderPaisa > params.approvedCreditLimitPaisa
      ? subtractPaisa(totalExposureAfterOrderPaisa, params.approvedCreditLimitPaisa)
      : asPaisa(0n);

  return {
    includedPendingChequePaisa,
    appliedUnappliedCreditPaisa,
    baseExposureBeforeOrderPaisa,
    totalExposureAfterOrderPaisa,
    availableBeforeOrderPaisa,
    availableAfterOrderPaisa,
    exceededByPaisa,
  };
}

function validateOverrideApproval(
  ref: SalesApprovalEvidenceRef | null | undefined,
  expectedTenantId: TenantId,
  expectedSalesOrderId: SalesOrderId,
  initiatorActorId: ActorId,
  evaluatedAt: { readonly iso: string; readonly epochSec: bigint },
  diagnostics: CreditDiagnostic[],
): { readonly approved: boolean; readonly approvalRefId: string | null; readonly approvedByActorId: string | null; readonly submittedByActorId: string | null } {
  if (!ref) {
    return { approved: false, approvalRefId: null, approvedByActorId: null, submittedByActorId: null };
  }

  let valid = true;
  if (ref.tenantId !== expectedTenantId) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.TenantMismatch, 'overrideApprovalRef.tenantId', 'Approval tenant does not match request tenant.'),
    );
    valid = false;
  }
  if (ref.subjectType !== 'credit_limit_override') {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.InvalidApprovalEvidence,
        'overrideApprovalRef.subjectType',
        `Expected subjectType "credit_limit_override" (received "${String(ref.subjectType)}").`,
      ),
    );
    valid = false;
  }
  if (ref.subjectId !== expectedSalesOrderId) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.InvalidApprovalEvidence,
        'overrideApprovalRef.subjectId',
        'Approval subjectId must exactly match target salesOrderId.',
      ),
    );
    valid = false;
  }
  if (ref.status !== 'approved') {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.InvalidApprovalEvidence,
        'overrideApprovalRef.status',
        `Approval status must be "approved" (received "${String(ref.status)}").`,
      ),
    );
    valid = false;
  }
  if ((ref.approvedByActorKind as ActorKind) === ActorKind.AiAgent) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.AiActorForbidden,
        'overrideApprovalRef.approvedByActorKind',
        'AI actors cannot approve credit-limit overrides (NO_AI).',
      ),
    );
    valid = false;
  }
  if (ref.approvedByActorId === ref.submittedByActorId || ref.approvedByActorId === initiatorActorId) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.SegregationOfDutiesViolation,
        'overrideApprovalRef.approvedByActorId',
        'Approver must differ from both submitter and initiating actor (SoD).',
      ),
    );
    valid = false;
  }
  if (ref.expiresAtIso !== null) {
    const exp = validateIsoUtc(ref.expiresAtIso, 'overrideApprovalRef.expiresAtIso', diagnostics);
    if (!exp || evaluatedAt.epochSec > exp.epochSec) {
      diagnostics.push(
        makeDiagnostic(
          CreditErrorCode.ApprovalExpired,
          'overrideApprovalRef.expiresAtIso',
          'Credit-limit override approval has expired.',
        ),
      );
      valid = false;
    }
  }

  // Reuse authoritative P5 validator for the wrapped PartyApprovalEvidenceRecord
  const p5Result = validatePartyApprovalEvidence(
    ref.partyApprovalEvidence,
    expectedTenantId,
    evaluatedAt.iso,
  );
  if (!p5Result.valid || !p5Result.value) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.InvalidApprovalEvidence,
        'overrideApprovalRef.partyApprovalEvidence',
        `Inner P5 approval evidence failed validation (${p5Result.findings.map((f) => f.code).join(', ')}).`,
      ),
    );
    valid = false;
  } else {
    if (p5Result.value.status !== 'approved') {
      diagnostics.push(
        makeDiagnostic(
          CreditErrorCode.InvalidApprovalEvidence,
          'overrideApprovalRef.partyApprovalEvidence.status',
          'Inner P5 approval evidence must have status "approved".',
        ),
      );
      valid = false;
    }
    if (p5Result.value.approverActorKind === ActorKind.AiAgent) {
      diagnostics.push(
        makeDiagnostic(
          CreditErrorCode.AiActorForbidden,
          'overrideApprovalRef.partyApprovalEvidence.approverActorKind',
          'Inner P5 approval evidence cannot be issued by an AI actor.',
        ),
      );
      valid = false;
    }
    if (!p5Result.value.approverPermissionGranted) {
      diagnostics.push(
        makeDiagnostic(
          CreditErrorCode.InvalidApprovalEvidence,
          'overrideApprovalRef.partyApprovalEvidence.approverPermissionGranted',
          'Inner P5 approval evidence must confirm approverPermissionGranted: true.',
        ),
      );
      valid = false;
    }
    if (p5Result.value.approverActorId !== ref.approvedByActorId) {
      diagnostics.push(
        makeDiagnostic(
          CreditErrorCode.InvalidApprovalEvidence,
          'overrideApprovalRef.partyApprovalEvidence.approverActorId',
          'Inner P5 approverActorId must match outer approvedByActorId.',
        ),
      );
      valid = false;
    }
  }

  return {
    approved: valid,
    approvalRefId: typeof ref.approvalRefId === 'string' ? ref.approvalRefId : null,
    approvedByActorId: typeof ref.approvedByActorId === 'string' ? ref.approvedByActorId : null,
    submittedByActorId: typeof ref.submittedByActorId === 'string' ? ref.submittedByActorId : null,
  };
}

function buildFailResult(
  outcome: CreditDecisionOutcome,
  blockedDecisionIds: readonly ('P6-OD-02' | 'P6-OD-04' | 'P6-OD-08')[],
  diagnostics: readonly CreditDiagnostic[],
): CreditEvaluationResult {
  return deepFreeze({
    outcome,
    approved: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    blockedDecisionIds,
    snapshot: null,
    diagnostics,
  });
}

// ---------------------------------------------------------------------------
// Public API — Pure Deterministic Credit Evaluation & Snapshot Verification
// ---------------------------------------------------------------------------

/**
 * Evaluate customer credit exposure deterministically using strict BigInt paisa.
 *
 * Defaults to `policyMode: 'enforce_ratified_policy'`, which ALWAYS fails closed
 * while `P6-OD-02` remains `UNRESOLVED_POLICY_REQUIRED`.
 */
export function evaluateCreditExposure(request: CreditEvaluationRequest): CreditEvaluationResult {
  const diagnostics: CreditDiagnostic[] = [];
  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) {
    return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', [], diagnostics);
  }

  const callerClaimIgnored =
    request.ownerRatificationClaim === true || request.isApprovedClaim === true;

  // 1. Unconditional NO_AI check
  if (request.actor?.actorKind === ActorKind.AiAgent) {
    return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', [], [
      makeDiagnostic(
        CreditErrorCode.AiActorForbidden,
        'request.actor.actorKind',
        'AI actors are unconditionally forbidden from credit approval or evaluation mutations (NO_AI).',
      ),
    ]);
  }

  // 2. Authoritative policy gate (cannot be bypassed by caller flags)
  const policyMode: CreditPolicyMode = request.policyMode ?? 'enforce_ratified_policy';
  if (policyMode !== 'enforce_ratified_policy' && policyMode !== 'explicit_caller_simulation') {
    return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', [], [
      makeDiagnostic(CreditErrorCode.MalformedInput, 'request.policyMode', 'Invalid policyMode.'),
    ]);
  }

  const p6Od02Status = P6_OWNER_DECISION_REGISTER['P6-OD-02'].status;
  if (policyMode === 'enforce_ratified_policy' && p6Od02Status === 'UNRESOLVED_POLICY_REQUIRED') {
    return buildFailResult('BLOCKED_UNRESOLVED_POLICY', ['P6-OD-02'], [
      makeDiagnostic(
        CreditErrorCode.UnresolvedPolicyBlocked,
        'request.policyMode',
        'Credit evaluation is blocked: P6-OD-02 remains UNRESOLVED_POLICY_REQUIRED (caller flags ignored).',
      ),
    ]);
  }

  const sim = request.simulationPolicy;
  if (!sim || !isPlainObject(sim)) {
    return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', ['P6-OD-02'], [
      makeDiagnostic(
        CreditErrorCode.MissingRequiredPolicyInput,
        'request.simulationPolicy',
        'Explicit simulation policy inputs are required (no invented exposure/grace/override defaults).',
      ),
    ]);
  }

  if (sim.orderExposureBasis === 'tax_inclusive_blocked_p6_od_04') {
    return buildFailResult('BLOCKED_UNRESOLVED_POLICY', ['P6-OD-04'], [
      makeDiagnostic(
        CreditErrorCode.TaxBasisUnresolved,
        'request.simulationPolicy.orderExposureBasis',
        'Tax-inclusive credit exposure is blocked until P6-OD-04 is ratified.',
      ),
    ]);
  }
  if (sim.orderExposureBasis !== 'net_before_tax_preview') {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.MissingRequiredPolicyInput, 'request.simulationPolicy.orderExposureBasis', 'Invalid orderExposureBasis.'),
    );
  }
  if (sim.pendingChequeTreatment !== 'include_in_exposure' && sim.pendingChequeTreatment !== 'exclude_from_exposure') {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.MissingRequiredPolicyInput, 'request.simulationPolicy.pendingChequeTreatment', 'Explicit pendingChequeTreatment is required.'),
    );
  }
  if (sim.unappliedCreditTreatment !== 'exclude_pending_policy' && sim.unappliedCreditTreatment !== 'offset_exposure') {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.MissingRequiredPolicyInput, 'request.simulationPolicy.unappliedCreditTreatment', 'Explicit unappliedCreditTreatment is required.'),
    );
  }
  if (typeof sim.maxEvidenceAgeSeconds !== 'number' || !Number.isSafeInteger(sim.maxEvidenceAgeSeconds) || sim.maxEvidenceAgeSeconds < 0) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.MissingRequiredPolicyInput, 'request.simulationPolicy.maxEvidenceAgeSeconds', 'Explicit non-negative integer maxEvidenceAgeSeconds is required.'),
    );
  }
  if (typeof sim.allowOverrideWithValidApproval !== 'boolean') {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.MissingRequiredPolicyInput, 'request.simulationPolicy.allowOverrideWithValidApproval', 'Explicit boolean allowOverrideWithValidApproval is required.'),
    );
  }

  // 3. Header & actor checks
  const exposureSnapshotId = validateId(request.exposureSnapshotId, 'request.exposureSnapshotId', diagnostics);
  const salesOrderId = validateId(request.salesOrderId, 'request.salesOrderId', diagnostics);
  const actorId = validateId(request.actor?.actorId, 'request.actor.actorId', diagnostics);
  const actorTenantId = validateId(request.actor?.tenantId, 'request.actor.tenantId', diagnostics);
  const actorKind = request.actor?.actorKind;
  if (actorKind !== ActorKind.HumanUser && actorKind !== ActorKind.ServiceAccount) {
    diagnostics.push(makeDiagnostic(CreditErrorCode.MalformedInput, 'request.actor.actorKind', 'ActorKind must be human_user or service_account.'));
  }
  if (typeof request.orderVersion !== 'number' || !Number.isSafeInteger(request.orderVersion) || request.orderVersion < 1) {
    diagnostics.push(makeDiagnostic(CreditErrorCode.MalformedInput, 'request.orderVersion', 'orderVersion must be a positive integer.'));
  }
  const evaluatedAt = validateIsoUtc(request.evaluatedAtIso, 'request.evaluatedAtIso', diagnostics);
  const orderExposurePaisa = validateNonNegativeBigIntPaisa(request.orderExposurePaisa, 'request.orderExposurePaisa', diagnostics);

  const evidence = request.evidence;
  if (!evidence || !isPlainObject(evidence)) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.MissingRequiredEvidence, 'request.evidence', 'Authoritative credit evidence object is required.'),
    );
    return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', [], diagnostics);
  }

  if (evidence.isSnapshotComplete !== true) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.MissingRequiredEvidence, 'request.evidence.isSnapshotComplete', 'Credit evidence snapshot is marked incomplete.'),
    );
  }

  const evTenantId = validateId(evidence.tenantId, 'request.evidence.tenantId', diagnostics);
  const partyId = validateId(evidence.partyId, 'request.evidence.partyId', diagnostics);
  const customerId = validateId(evidence.customerId, 'request.evidence.customerId', diagnostics);

  if (actorTenantId && evTenantId && actorTenantId !== evTenantId) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.TenantMismatch, 'request.evidence.tenantId', 'Evidence tenantId does not match actor tenantId.'),
    );
  }

  if (evidence.currency !== SUPPORTED_COST_CURRENCY) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.InvalidCurrency,
        'request.evidence.currency',
        `Only "${SUPPORTED_COST_CURRENCY}" is supported without FX conversion (non-PKR blocked behind P5-OD-13/OD-06).`,
      ),
    );
  }

  // Walk-in credit guard (P6-OD-08)
  if (evidence.customerRelationshipId === null || evidence.customerRelationshipId === undefined) {
    return buildFailResult('BLOCKED_UNRESOLVED_POLICY', ['P6-OD-08'], [
      ...diagnostics,
      makeDiagnostic(
        CreditErrorCode.WalkInCreditForbidden,
        'request.evidence.customerRelationshipId',
        'Anonymous/unlinked walk-in customers cannot receive credit exposure (P6-OD-08).',
      ),
    ]);
  }
  const customerRelationshipId = validateId(
    evidence.customerRelationshipId,
    'request.evidence.customerRelationshipId',
    diagnostics,
  );

  // Lifecycle validity
  if (!VALID_PARTY_STATUSES.has(evidence.partyLifecycleStatus)) {
    diagnostics.push(makeDiagnostic(CreditErrorCode.MalformedInput, 'request.evidence.partyLifecycleStatus', 'Unknown PartyLifecycleStatus.'));
  }
  if (!VALID_CUSTOMER_STATUSES.has(evidence.customerLifecycleStatus)) {
    diagnostics.push(makeDiagnostic(CreditErrorCode.MalformedInput, 'request.evidence.customerLifecycleStatus', 'Unknown CustomerLifecycleStatus.'));
  }

  // Freshness check (strictly deterministic UTC comparison, zero clock)
  const capturedAt = validateIsoUtc(evidence.evidenceCapturedAtIso, 'request.evidence.evidenceCapturedAtIso', diagnostics);
  if (evaluatedAt && capturedAt && typeof sim.maxEvidenceAgeSeconds === 'number' && Number.isSafeInteger(sim.maxEvidenceAgeSeconds)) {
    if (capturedAt.epochSec > evaluatedAt.epochSec) {
      diagnostics.push(
        makeDiagnostic(CreditErrorCode.EvidenceFutureDated, 'request.evidence.evidenceCapturedAtIso', 'Evidence timestamp is in the future relative to evaluatedAtIso.'),
      );
    } else if (evaluatedAt.epochSec - capturedAt.epochSec > BigInt(sim.maxEvidenceAgeSeconds)) {
      diagnostics.push(
        makeDiagnostic(CreditErrorCode.EvidenceStale, 'request.evidence.evidenceCapturedAtIso', 'Credit evidence exceeds caller maxEvidenceAgeSeconds freshness window.'),
      );
    }
  }

  // Required exposure components (ZERO implicit zero coercion!)
  const approvedCreditLimitPaisa = validateNonNegativeBigIntPaisa(evidence.approvedCreditLimitPaisa, 'request.evidence.approvedCreditLimitPaisa', diagnostics);
  const pendingConfirmedOrderPaisa = validateNonNegativeBigIntPaisa(evidence.pendingConfirmedOrderPaisa, 'request.evidence.pendingConfirmedOrderPaisa', diagnostics);
  const pendingChequeExposurePaisa = validateNonNegativeBigIntPaisa(evidence.pendingChequeExposurePaisa, 'request.evidence.pendingChequeExposurePaisa', diagnostics);
  const unappliedPaymentCreditPaisa = validateNonNegativeBigIntPaisa(evidence.unappliedPaymentCreditPaisa, 'request.evidence.unappliedPaymentCreditPaisa', diagnostics);
  const otherExposurePaisa = validateNonNegativeBigIntPaisa(evidence.otherExposurePaisa, 'request.evidence.otherExposurePaisa', diagnostics);

  // Authoritative ledger entries validation & balance derivation
  const summarizedEntries: SerializedLedgerEvidenceSummary[] = [];
  if (!Array.isArray(evidence.ledgerEntries)) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.MissingRequiredEvidence,
        'request.evidence.ledgerEntries',
        'Authoritative CustomerLedgerEntryRecord array is required (pass [] only for verified empty ledger).',
      ),
    );
  } else if (evidence.ledgerEntries.length > MAX_LEDGER_ENTRIES_EVALUATED) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.InvalidLedgerEntry,
        'request.evidence.ledgerEntries',
        `Ledger entry count exceeds MAX_LEDGER_ENTRIES_EVALUATED (${MAX_LEDGER_ENTRIES_EVALUATED}).`,
      ),
    );
  } else {
    const seenIds = new Set<string>();
    const seenSeqs = new Set<bigint>();
    for (let i = 0; i < evidence.ledgerEntries.length; i += 1) {
      const entry = evidence.ledgerEntries[i];
      const ep = `request.evidence.ledgerEntries[${i}]`;
      if (!isPlainObject(entry)) {
        diagnostics.push(makeDiagnostic(CreditErrorCode.InvalidLedgerEntry, ep, 'Ledger entry must be a plain object.'));
        continue;
      }
      const entryId = validateId(entry.entryId, `${ep}.entryId`, diagnostics);
      if (entryId) {
        if (seenIds.has(entryId)) {
          diagnostics.push(makeDiagnostic(CreditErrorCode.DuplicateLedgerEntryId, `${ep}.entryId`, `Duplicate ledger entryId "${entryId}".`));
        }
        seenIds.add(entryId);
      }
      if (entry.tenantId !== evTenantId) {
        diagnostics.push(makeDiagnostic(CreditErrorCode.TenantMismatch, `${ep}.tenantId`, 'Ledger entry tenant mismatch.'));
      }
      if (
        entry.partyId !== partyId ||
        entry.customerId !== customerId ||
        entry.customerRelationshipId !== customerRelationshipId
      ) {
        diagnostics.push(
          makeDiagnostic(CreditErrorCode.CustomerIdentityMismatch, ep, 'Ledger entry party/customer identity does not match evidence header.'),
        );
      }
      if (typeof entry.sequence !== 'bigint' || entry.sequence <= 0n) {
        diagnostics.push(makeDiagnostic(CreditErrorCode.InvalidLedgerEntry, `${ep}.sequence`, 'Ledger sequence must be a positive bigint.'));
      } else {
        if (seenSeqs.has(entry.sequence)) {
          diagnostics.push(
            makeDiagnostic(CreditErrorCode.DuplicateLedgerSequence, `${ep}.sequence`, `Duplicate ledger sequence ${entry.sequence.toString()}.`),
          );
        }
        seenSeqs.add(entry.sequence);
      }
      const expectedDirection = LEDGER_ENTRY_DIRECTION[entry.entryType as CustomerLedgerEntryType];
      if (!expectedDirection) {
        diagnostics.push(makeDiagnostic(CreditErrorCode.InvalidLedgerEntry, `${ep}.entryType`, `Unknown ledger entryType "${String(entry.entryType)}".`));
      } else if (entry.direction !== expectedDirection) {
        diagnostics.push(
          makeDiagnostic(
            CreditErrorCode.LedgerDirectionMismatch,
            `${ep}.direction`,
            `Entry type "${entry.entryType}" requires direction "${expectedDirection}".`,
          ),
        );
      }
      if (entry.currency !== SUPPORTED_COST_CURRENCY) {
        diagnostics.push(makeDiagnostic(CreditErrorCode.InvalidCurrency, `${ep}.currency`, `Ledger entry currency must be "${SUPPORTED_COST_CURRENCY}".`));
      }
      if (typeof entry.amountPaisa !== 'bigint' || entry.amountPaisa <= 0n || entry.amountPaisa > MAX_COST_PAISA) {
        diagnostics.push(
          makeDiagnostic(CreditErrorCode.InvalidAmount, `${ep}.amountPaisa`, 'Ledger entry amountPaisa must be a strictly positive BigInt within MAX_COST_PAISA.'),
        );
      }
      if (entry.isImmutableAppendOnly !== true) {
        diagnostics.push(
          makeDiagnostic(CreditErrorCode.InvalidLedgerEntry, `${ep}.isImmutableAppendOnly`, 'Ledger entry must declare isImmutableAppendOnly: true.'),
        );
      }
      if (
        entryId &&
        typeof entry.sequence === 'bigint' &&
        entry.sequence > 0n &&
        expectedDirection &&
        entry.direction === expectedDirection &&
        typeof entry.amountPaisa === 'bigint' &&
        entry.amountPaisa > 0n &&
        entry.currency === SUPPORTED_COST_CURRENCY
      ) {
        summarizedEntries.push(
          Object.freeze({
            entryId,
            sequence: entry.sequence.toString(),
            entryType: entry.entryType as CustomerLedgerEntryType,
            direction: expectedDirection,
            amountPaisa: entry.amountPaisa.toString(),
            currency: SUPPORTED_COST_CURRENCY,
          }),
        );
      }
    }
  }

  if (diagnostics.length > 0) {
    return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', [], diagnostics);
  }

  // Sort ledger summaries canonically by numeric sequence ASC
  const canonicalSummaries = Object.freeze(
    [...summarizedEntries].sort((a, b) => {
      const sa = BigInt(a.sequence);
      const sb = BigInt(b.sequence);
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    }),
  );

  const { postedReceivablePaisa, lastLedgerSequence } = derivePostedBalanceFromSummaries(canonicalSummaries);

  // Check optional non-authoritative projection consistency (P6.04 §4.1)
  if (evidence.cachedArProjectionPaisa !== undefined && evidence.cachedArProjectionPaisa !== null) {
    if (typeof evidence.cachedArProjectionPaisa !== 'bigint') {
      return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', [], [
        makeDiagnostic(CreditErrorCode.InvalidAmount, 'request.evidence.cachedArProjectionPaisa', 'cachedArProjectionPaisa must be a BigInt when provided.'),
      ]);
    }
    if (evidence.cachedArProjectionPaisa !== postedReceivablePaisa) {
      return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', [], [
        makeDiagnostic(
          CreditErrorCode.ArProjectionMismatch,
          'request.evidence.cachedArProjectionPaisa',
          'Cached AR projection does not reconcile with authoritative immutable ledger balance.',
        ),
      ]);
    }
  }

  // 4. Hold precedence (P6.04 §4.3) — credit override CANNOT bypass Party Hold or inactive Customer!
  if (evidence.partyLifecycleStatus === 'restricted_hold') {
    return buildFailResult('REJECTED_PARTY_OR_CUSTOMER_HOLD', [], [
      makeDiagnostic(
        CreditErrorCode.PartyHoldBlocked,
        'request.evidence.partyLifecycleStatus',
        'Party is under restricted_hold. Credit override cannot bypass a Party hold (requires P5 party_hold_release).',
      ),
    ]);
  }
  if (evidence.partyLifecycleStatus !== 'active') {
    return buildFailResult('REJECTED_PARTY_OR_CUSTOMER_HOLD', [], [
      makeDiagnostic(
        CreditErrorCode.CustomerNotActive,
        'request.evidence.partyLifecycleStatus',
        `Party lifecycle must be "active" for credit orders (received "${evidence.partyLifecycleStatus}").`,
      ),
    ]);
  }
  if (evidence.customerLifecycleStatus !== 'active') {
    return buildFailResult('REJECTED_PARTY_OR_CUSTOMER_HOLD', [], [
      makeDiagnostic(
        CreditErrorCode.CustomerNotActive,
        'request.evidence.customerLifecycleStatus',
        `Customer lifecycle must be "active" for credit orders (received "${evidence.customerLifecycleStatus}").`,
      ),
    ]);
  }

  // 5. Compute deterministic exposure totals
  const computed = computeExposureOutputs({
    approvedCreditLimitPaisa: approvedCreditLimitPaisa as PaisaAmount,
    postedReceivablePaisa,
    pendingConfirmedOrderPaisa: pendingConfirmedOrderPaisa as PaisaAmount,
    pendingChequeExposurePaisa: pendingChequeExposurePaisa as PaisaAmount,
    unappliedPaymentCreditPaisa: unappliedPaymentCreditPaisa as PaisaAmount,
    otherExposurePaisa: otherExposurePaisa as PaisaAmount,
    orderExposurePaisa: orderExposurePaisa as PaisaAmount,
    pendingChequeTreatment: sim.pendingChequeTreatment,
    unappliedCreditTreatment: sim.unappliedCreditTreatment,
  });

  if (
    computed.baseExposureBeforeOrderPaisa > MAX_COST_PAISA ||
    computed.baseExposureBeforeOrderPaisa < -MAX_COST_PAISA ||
    computed.totalExposureAfterOrderPaisa > MAX_COST_PAISA ||
    computed.totalExposureAfterOrderPaisa < -MAX_COST_PAISA
  ) {
    return buildFailResult('INVALID_OR_INCOMPLETE_EVIDENCE', [], [
      makeDiagnostic(CreditErrorCode.ArithmeticOverflow, 'outputs', 'Computed exposure exceeds safe signed BIGINT range.'),
    ]);
  }

  const exceedsLimit = computed.exceededByPaisa > 0n;
  let outcome: ImmutableCreditExposureSnapshot['outcome'];
  let approved = false;
  let approvalMeta = {
    approved: false,
    approvalRefId: null as string | null,
    approvedByActorId: null as string | null,
    submittedByActorId: null as string | null,
  };

  if (!exceedsLimit) {
    outcome = 'APPROVED_WITHIN_LIMIT_SIMULATION';
    approved = true;
  } else {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.CreditLimitExceeded,
        'outputs.availableAfterOrderPaisa',
        `Order exceeds approved credit limit by ${computed.exceededByPaisa.toString()} paisa.`,
      ),
    );
    if (sim.allowOverrideWithValidApproval && request.overrideApprovalRef) {
      approvalMeta = validateOverrideApproval(
        request.overrideApprovalRef,
        evTenantId as TenantId,
        salesOrderId as SalesOrderId,
        actorId as ActorId,
        evaluatedAt as { readonly iso: string; readonly epochSec: bigint },
        diagnostics,
      );
      if (approvalMeta.approved) {
        outcome = 'APPROVED_OVERRIDE_SIMULATION';
        approved = true;
      } else {
        outcome = 'REJECTED_LIMIT_EXCEEDED';
        approved = false;
      }
    } else {
      outcome = 'REJECTED_LIMIT_EXCEEDED';
      approved = false;
    }
  }

  if (callerClaimIgnored) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.UnresolvedPolicyBlocked,
        'request.ownerRatificationClaim',
        'Caller ratification/approval booleans were ignored; P6-OD-02 remains UNRESOLVED_POLICY_REQUIRED.',
      ),
    );
  }

  const unsignedSnapshot: Omit<ImmutableCreditExposureSnapshot, 'integrityDigest'> = {
    calculationVersion: SALES_CREDIT_ENGINE_VERSION,
    integrityAlgorithm: CREDIT_INTEGRITY_ALGORITHM,
    exposureSnapshotId: exposureSnapshotId as string,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    isImmutable: true,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    outcome,
    policyReferences: {
      creditPolicyId: 'P6-OD-02',
      creditPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      taxPolicyId: 'P6-OD-04',
      taxPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
      pendingChequeTreatment: sim.pendingChequeTreatment,
      unappliedCreditTreatment: sim.unappliedCreditTreatment,
      orderExposureBasis: 'net_before_tax_preview',
      maxEvidenceAgeSeconds: sim.maxEvidenceAgeSeconds,
      allowOverrideWithValidApproval: sim.allowOverrideWithValidApproval,
      callerRatificationClaimIgnored: callerClaimIgnored,
    },
    inputs: {
      tenantId: evTenantId as string,
      actorId: actorId as string,
      actorKind: actorKind as Exclude<ActorKind, ActorKind.AiAgent>,
      partyId: partyId as string,
      customerId: customerId as string,
      customerRelationshipId: customerRelationshipId as string,
      salesOrderId: salesOrderId as string,
      orderVersion: request.orderVersion,
      currency: SUPPORTED_COST_CURRENCY,
      evaluatedAtIso: (evaluatedAt as { readonly iso: string }).iso,
      evidenceCapturedAtIso: (capturedAt as { readonly iso: string }).iso,
      approvedCreditLimitPaisa: serializePaisa(approvedCreditLimitPaisa as PaisaAmount),
      ledgerEntries: canonicalSummaries,
      pendingConfirmedOrderPaisa: serializePaisa(pendingConfirmedOrderPaisa as PaisaAmount),
      pendingChequeExposurePaisa: serializePaisa(pendingChequeExposurePaisa as PaisaAmount),
      unappliedPaymentCreditPaisa: serializePaisa(unappliedPaymentCreditPaisa as PaisaAmount),
      otherExposurePaisa: serializePaisa(otherExposurePaisa as PaisaAmount),
      orderExposurePaisa: serializePaisa(orderExposurePaisa as PaisaAmount),
      overrideApprovalRefId: approvalMeta.approvalRefId,
      overrideApprovedByActorId: approvalMeta.approvedByActorId,
      overrideSubmittedByActorId: approvalMeta.submittedByActorId,
    },
    outputs: {
      lastLedgerSequence: lastLedgerSequence.toString(),
      postedReceivablePaisa: serializePaisa(postedReceivablePaisa),
      includedPendingChequePaisa: serializePaisa(computed.includedPendingChequePaisa),
      appliedUnappliedCreditPaisa: serializePaisa(computed.appliedUnappliedCreditPaisa),
      baseExposureBeforeOrderPaisa: serializePaisa(computed.baseExposureBeforeOrderPaisa),
      totalExposureAfterOrderPaisa: serializePaisa(computed.totalExposureAfterOrderPaisa),
      availableBeforeOrderPaisa: serializePaisa(computed.availableBeforeOrderPaisa),
      availableAfterOrderPaisa: serializePaisa(computed.availableAfterOrderPaisa),
      exceededByPaisa: serializePaisa(computed.exceededByPaisa),
    },
  };

  const integrityDigest = computeCanonicalDigest(unsignedSnapshot);
  const snapshot: ImmutableCreditExposureSnapshot = deepFreeze({
    ...unsignedSnapshot,
    integrityDigest,
  });

  return deepFreeze({
    outcome,
    approved,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    blockedDecisionIds: [],
    snapshot,
    diagnostics,
  });
}

/**
 * Verify structural integrity, non-claim invariants, canonical checksum, AND
 * full exact BigInt recomputation from embedded ledger evidence & inputs.
 */
export function verifyCreditExposureSnapshot(snapshot: unknown): CreditSnapshotVerificationResult {
  const diagnostics: CreditDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({
      valid: false,
      calculationVersion: null,
      diagnostics:
        diagnostics.length > 0
          ? diagnostics
          : [makeDiagnostic(CreditErrorCode.MalformedInput, 'snapshot', 'Snapshot must be a plain object.')],
    });
  }

  const version = typeof snapshot.calculationVersion === 'string' ? snapshot.calculationVersion : null;
  if (version !== SALES_CREDIT_ENGINE_VERSION) {
    return deepFreeze({
      valid: false,
      calculationVersion: version,
      diagnostics: [
        makeDiagnostic(
          CreditErrorCode.SnapshotVersionUnsupported,
          'snapshot.calculationVersion',
          `Unsupported calculationVersion "${String(version)}" (expected "${SALES_CREDIT_ENGINE_VERSION}").`,
        ),
      ],
    });
  }

  if (snapshot.integrityAlgorithm !== CREDIT_INTEGRITY_ALGORITHM) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.SnapshotIntegrityMismatch, 'snapshot.integrityAlgorithm', 'Unsupported integrityAlgorithm.'),
    );
  }
  if (snapshot.isImmutable !== true) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.SnapshotNotImmutable, 'snapshot.isImmutable', 'Snapshot must declare isImmutable: true.'),
    );
  }
  if (
    snapshot.isPolicyRatified !== false ||
    snapshot.isProductionAuthorized !== false ||
    snapshot.concurrencyGuaranteed !== false
  ) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.UnresolvedPolicyBlocked,
        'snapshot',
        'Snapshot cannot claim ratified policy, production authorization, or DB concurrency guarantees.',
      ),
    );
  }
  if (snapshot.domainId !== DomainId.CoreDistribution || snapshot.aiAuthorityLevel !== AiAuthorityLevel.None) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.AiActorForbidden, 'snapshot.aiAuthorityLevel', 'Snapshot must preserve NO_AI on CoreDistribution.'),
    );
  }

  const policyRefs = snapshot.policyReferences;
  const inputs = snapshot.inputs;
  const outputs = snapshot.outputs;
  if (!isPlainObject(policyRefs) || !isPlainObject(inputs) || !isPlainObject(outputs)) {
    diagnostics.push(makeDiagnostic(CreditErrorCode.MalformedInput, 'snapshot', 'Missing policyReferences, inputs, or outputs.'));
    return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
  }

  if (
    policyRefs.creditPolicyId !== 'P6-OD-02' ||
    policyRefs.creditPolicyStatus !== 'UNRESOLVED_POLICY_REQUIRED' ||
    policyRefs.taxPolicyId !== 'P6-OD-04' ||
    policyRefs.taxPolicyStatus !== 'UNRESOLVED_POLICY_REQUIRED' ||
    policyRefs.orderExposureBasis !== 'net_before_tax_preview'
  ) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.UnresolvedPolicyBlocked, 'snapshot.policyReferences', 'Snapshot must preserve unresolved P6-OD-02 and P6-OD-04 references.'),
    );
  }

  const claimedDigest = snapshot.integrityDigest;
  if (typeof claimedDigest !== 'string' || claimedDigest.length !== 32) {
    diagnostics.push(makeDiagnostic(CreditErrorCode.SnapshotIntegrityMismatch, 'snapshot.integrityDigest', 'integrityDigest must be a 32-char hex string.'));
  } else {
    const unsigned = {
      calculationVersion: snapshot.calculationVersion,
      integrityAlgorithm: snapshot.integrityAlgorithm,
      exposureSnapshotId: snapshot.exposureSnapshotId,
      domainId: snapshot.domainId,
      aiAuthorityLevel: snapshot.aiAuthorityLevel,
      isImmutable: snapshot.isImmutable,
      isPolicyRatified: snapshot.isPolicyRatified,
      isProductionAuthorized: snapshot.isProductionAuthorized,
      concurrencyGuaranteed: snapshot.concurrencyGuaranteed,
      outcome: snapshot.outcome,
      policyReferences: policyRefs,
      inputs,
      outputs,
    };
    if (computeCanonicalDigest(unsigned) !== claimedDigest) {
      diagnostics.push(
        makeDiagnostic(CreditErrorCode.SnapshotIntegrityMismatch, 'snapshot.integrityDigest', 'Snapshot digest does not match canonical contents.'),
      );
    }
  }

  // Exact BigInt recomputation from embedded ledger entries & inputs (catches forged-digest tampering!)
  if (
    !Array.isArray(inputs.ledgerEntries) ||
    typeof inputs.approvedCreditLimitPaisa !== 'string' ||
    !UNSIGNED_INT_PATTERN.test(inputs.approvedCreditLimitPaisa) ||
    typeof inputs.pendingConfirmedOrderPaisa !== 'string' ||
    !UNSIGNED_INT_PATTERN.test(inputs.pendingConfirmedOrderPaisa) ||
    typeof inputs.pendingChequeExposurePaisa !== 'string' ||
    !UNSIGNED_INT_PATTERN.test(inputs.pendingChequeExposurePaisa) ||
    typeof inputs.unappliedPaymentCreditPaisa !== 'string' ||
    !UNSIGNED_INT_PATTERN.test(inputs.unappliedPaymentCreditPaisa) ||
    typeof inputs.otherExposurePaisa !== 'string' ||
    !UNSIGNED_INT_PATTERN.test(inputs.otherExposurePaisa) ||
    typeof inputs.orderExposurePaisa !== 'string' ||
    !UNSIGNED_INT_PATTERN.test(inputs.orderExposurePaisa)
  ) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.SnapshotRecomputationMismatch, 'snapshot.inputs', 'Malformed numeric input strings prevent recomputation.'),
    );
    return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
  }

  const summaries: SerializedLedgerEvidenceSummary[] = [];
  const seenSeq = new Set<bigint>();
  const seenId = new Set<string>();
  for (let i = 0; i < inputs.ledgerEntries.length; i += 1) {
    const e = inputs.ledgerEntries[i];
    if (
      !isPlainObject(e) ||
      typeof e.entryId !== 'string' ||
      typeof e.sequence !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(e.sequence) ||
      typeof e.amountPaisa !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(e.amountPaisa) ||
      BigInt(e.amountPaisa) <= 0n ||
      (e.direction !== 'debit' && e.direction !== 'credit') ||
      LEDGER_ENTRY_DIRECTION[e.entryType as CustomerLedgerEntryType] !== e.direction
    ) {
      diagnostics.push(
        makeDiagnostic(CreditErrorCode.SnapshotRecomputationMismatch, `snapshot.inputs.ledgerEntries[${i}]`, 'Malformed ledger summary prevents recomputation.'),
      );
      return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
    }
    const seq = BigInt(e.sequence);
    if (seq <= 0n || seenSeq.has(seq) || seenId.has(e.entryId)) {
      diagnostics.push(
        makeDiagnostic(CreditErrorCode.SnapshotRecomputationMismatch, `snapshot.inputs.ledgerEntries[${i}]`, 'Duplicate or invalid sequence/entryId in snapshot.'),
      );
      return deepFreeze({ valid: false, calculationVersion: version, diagnostics });
    }
    seenSeq.add(seq);
    seenId.add(e.entryId);
    summaries.push(e as unknown as SerializedLedgerEvidenceSummary);
  }

  const { postedReceivablePaisa, lastLedgerSequence } = derivePostedBalanceFromSummaries(summaries);
  const recomputed = computeExposureOutputs({
    approvedCreditLimitPaisa: asPaisa(BigInt(inputs.approvedCreditLimitPaisa)),
    postedReceivablePaisa,
    pendingConfirmedOrderPaisa: asPaisa(BigInt(inputs.pendingConfirmedOrderPaisa)),
    pendingChequeExposurePaisa: asPaisa(BigInt(inputs.pendingChequeExposurePaisa)),
    unappliedPaymentCreditPaisa: asPaisa(BigInt(inputs.unappliedPaymentCreditPaisa)),
    otherExposurePaisa: asPaisa(BigInt(inputs.otherExposurePaisa)),
    orderExposurePaisa: asPaisa(BigInt(inputs.orderExposurePaisa)),
    pendingChequeTreatment: policyRefs.pendingChequeTreatment as PendingChequeTreatment,
    unappliedCreditTreatment: policyRefs.unappliedCreditTreatment as UnappliedCreditTreatment,
  });

  const expectedOutputs = {
    lastLedgerSequence: lastLedgerSequence.toString(),
    postedReceivablePaisa: serializePaisa(postedReceivablePaisa),
    includedPendingChequePaisa: serializePaisa(recomputed.includedPendingChequePaisa),
    appliedUnappliedCreditPaisa: serializePaisa(recomputed.appliedUnappliedCreditPaisa),
    baseExposureBeforeOrderPaisa: serializePaisa(recomputed.baseExposureBeforeOrderPaisa),
    totalExposureAfterOrderPaisa: serializePaisa(recomputed.totalExposureAfterOrderPaisa),
    availableBeforeOrderPaisa: serializePaisa(recomputed.availableBeforeOrderPaisa),
    availableAfterOrderPaisa: serializePaisa(recomputed.availableAfterOrderPaisa),
    exceededByPaisa: serializePaisa(recomputed.exceededByPaisa),
  };

  if (
    typeof outputs.totalExposureAfterOrderPaisa !== 'string' ||
    !SIGNED_INT_PATTERN.test(outputs.totalExposureAfterOrderPaisa) ||
    canonicalJsonStringify(outputs) !== canonicalJsonStringify(expectedOutputs)
  ) {
    diagnostics.push(
      makeDiagnostic(
        CreditErrorCode.SnapshotRecomputationMismatch,
        'snapshot.outputs',
        'Snapshot outputs do not match exact BigInt recomputation from embedded ledger evidence.',
      ),
    );
  }

  // Ensure outcome agrees with recomputed exceededByPaisa & override metadata
  const expectedExceed = recomputed.exceededByPaisa > 0n;
  if (!expectedExceed && snapshot.outcome !== 'APPROVED_WITHIN_LIMIT_SIMULATION') {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.SnapshotRecomputationMismatch, 'snapshot.outcome', 'Within-limit snapshot outcome mismatch.'),
    );
  } else if (
    expectedExceed &&
    snapshot.outcome !== 'REJECTED_LIMIT_EXCEEDED' &&
    snapshot.outcome !== 'APPROVED_OVERRIDE_SIMULATION'
  ) {
    diagnostics.push(
      makeDiagnostic(CreditErrorCode.SnapshotRecomputationMismatch, 'snapshot.outcome', 'Exceeded-limit snapshot outcome mismatch.'),
    );
  }

  return deepFreeze({
    valid: diagnostics.length === 0,
    calculationVersion: version,
    diagnostics,
  });
}
