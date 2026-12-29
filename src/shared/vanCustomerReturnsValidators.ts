/**
 * P9.13 — Pure, Fail-Closed Customer Returns & Reverse Logistics Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vanCustomerReturnsContracts.ts`:
 * - Exact `BigInt` scaled quantity & condition reconciliation with P3 overflow ceiling.
 * - Strict separation of all 6 layers (customer request, driver declaration,
 *   physical evidence, warehouse inspection non-claim, stock receipt non-claim,
 *   commercial adjustment non-claim).
 * - Contradictory condition guards (never silently classifies expired, damaged,
 *   defective, or unidentified goods as saleable or available stock).
 * - Separate non-authoritative readiness statuses for P8, P7, P3, and P6.
 * - Hostile-input scanner rejecting prototype pollution, accessors, symbols,
 *   circular references, depth/node overflows, and client bypass keys.
 * - Zero `Date.now` / `new Date` (pure UTC epoch-seconds math).
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { UnitDimension } from './catalogueTaxonomy.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import {
  CUSTOMER_RETURN_TERMINAL_STATUSES,
  CUSTOMER_RETURN_TRANSITION_RULES,
  MAX_ELIGIBILITY_SNAPSHOT_AGE_MINUTES_CAP,
  MAX_RETURN_DECLARATION_LINES,
  MAX_RETURN_EVIDENCE_AGE_MINUTES_CAP,
  MAX_RETURN_EVIDENCE_REFS,
  MAX_RETURN_TEXT_LENGTH,
  MAX_SAFE_RETURN_SCALED_QUANTITY,
  VAN_CUSTOMER_RETURNS_VERSION,
  VanCustomerReturnsErrorCode,
  type CustomerReturnsAuthorityAvailability,
  type TransitionCustomerReturnRequest,
  type VanCustomerReturnActorRole,
  type VanCustomerReturnKind,
  type VanCustomerReturnReadinessStatus,
  type VanCustomerReturnReasonCode,
  type VanCustomerReturnRecord,
  type VanCustomerReturnStatus,
  type VanReturnEvidenceKind,
  type VanReturnOfflineSyncState,
} from './vanCustomerReturnsContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

// ---------------------------------------------------------------------------
// Public Result, Context & Evaluation Shapes
// ---------------------------------------------------------------------------

export interface VanCustomerReturnsFinding {
  readonly code: VanCustomerReturnsErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanCustomerReturnsResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanCustomerReturnsFinding[] };

export interface CustomerReturnsValidationContext {
  readonly expectedTenantId: string;
  readonly expectedSalesOrderId?: string;
  readonly expectedOrderLineIds?: ReadonlySet<string>;
  readonly expectedDeliveryTripId?: string;
  readonly expectedDeliveryTripStopId?: string;
  readonly expectedDeliveryAttemptId?: string;
  readonly currentAsOfUtc: string;
  /** Business date `YYYY-MM-DD` for pure expiry-vs-saleable contradiction checks. */
  readonly currentBusinessDateIso: string;
  readonly maxEvidenceAgeMinutes: number;
  readonly maxEligibilitySnapshotAgeMinutes?: number;
  readonly requireEligibilitySnapshot?: boolean;
  readonly requireDriverDeclaration?: boolean;
  readonly requireBatchAndExpiry?: boolean;
  /** Prior cumulative declared return qty per `salesOrderLineId` (excludes current record). */
  readonly priorDeclaredReturnQtyByLine?: ReadonlyMap<string, bigint>;
  /** Maps `returnId -> submissionDigestSha256` for duplicate/conflict detection. */
  readonly priorReturnDigests?: ReadonlyMap<string, string>;
  /** Maps `operationId -> submissionDigestSha256` for replay/op-ID reuse detection. */
  readonly priorOperationDigests?: ReadonlyMap<string, string>;
  /** Maps `offlineOpId -> payloadDigestSha256` for offline replay mutation detection. */
  readonly priorOfflineOpDigests?: ReadonlyMap<string, string>;
  readonly supersededReturnIds?: ReadonlySet<string>;
  /** Maps `evidenceRefId -> expectedSha256Digest` for alteration detection. */
  readonly expectedEvidenceDigests?: ReadonlyMap<string, string>;
  readonly requireAvailableAuthorities?: readonly (keyof CustomerReturnsAuthorityAvailability)[];
  readonly authorities?: Partial<CustomerReturnsAuthorityAvailability>;
}

export interface CustomerReturnEvaluation {
  readonly returnId: string;
  readonly tenantId: string;
  readonly computedStatus: VanCustomerReturnStatus;
  readonly readinessStatuses: readonly VanCustomerReturnReadinessStatus[];
  readonly hasNonSaleableOrDisputedGoods: boolean;
  readonly blockingIssues: readonly VanCustomerReturnsFinding[];
  readonly warnings: readonly VanCustomerReturnsFinding[];
  readonly isReadyForP8Revalidation: boolean;
  readonly isReadyForP7Inspection: boolean;
  readonly isReadyForP3StockRevalidation: boolean;
  readonly isReadyForP6CommercialRevalidation: boolean;
  readonly approvesReturn: false;
  readonly increasesWarehouseStock: false;
  readonly increasesVehicleStock: false;
  readonly createsStockLedgerMovements: false;
  readonly issuesCreditNote: false;
  readonly authorizesRefund: false;
  readonly modifiesCustomerKhata: false;
  readonly reversesOriginalInvoice: false;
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
  'approvereturn',
  'authorizep8',
  'markinspected',
  'markwarehouseverified',
  'increasestock',
  'poststockreceipt',
  'createledgerentry',
  'issuecreditnote',
  'authorizerefund',
  'updatekhata',
  'reverseinvoice',
  'makesaleable',
  'enablewarehouseposting',
  'forceapproved',
  'trustedclient',
  'serververified',
]);

const READINESS_STATUSES: readonly VanCustomerReturnReadinessStatus[] = Object.freeze([
  'READY_FOR_P8_REVALIDATION',
  'READY_FOR_P7_INSPECTION',
  'READY_FOR_P3_STOCK_REVALIDATION',
  'READY_FOR_P6_COMMERCIAL_REVALIDATION',
]);

const READINESS_STATUS_SET: ReadonlySet<VanCustomerReturnStatus> = new Set(READINESS_STATUSES);

const RETURN_STATUSES: ReadonlySet<VanCustomerReturnStatus> = new Set([
  'DRAFT',
  'DECLARED',
  'DISPUTED',
  'REJECTED_DECLARED',
  'INCOMPLETE',
  'BLOCKED',
  'READY_FOR_P8_REVALIDATION',
  'READY_FOR_P7_INSPECTION',
  'READY_FOR_P3_STOCK_REVALIDATION',
  'READY_FOR_P6_COMMERCIAL_REVALIDATION',
  'SUPERSEDED',
  'CANCELLED',
]);

const RETURN_KINDS: ReadonlySet<VanCustomerReturnKind> = new Set(['full', 'partial']);

const REASON_CODES: ReadonlySet<VanCustomerReturnReasonCode> = new Set([
  'damaged_in_transit',
  'expired_product',
  'defective_quality',
  'wrong_item_delivered',
  'short_expiry_rejected',
  'excess_quantity_returned',
  'customer_order_mistake',
  'packaging_damaged',
  'recall_notice',
  'unidentified_goods',
  'disputed_return',
]);

const EVIDENCE_KINDS: ReadonlySet<VanReturnEvidenceKind> = new Set([
  'photo',
  'customer_signature',
  'batch_label_photo',
  'handover_note',
  'dispute_report',
  'rejection_note',
]);

const ACTOR_ROLES: ReadonlySet<VanCustomerReturnActorRole> = new Set([
  'customer_rep',
  'driver',
  'salesman',
  'supervisor',
  'dispatcher',
]);

const OFFLINE_SYNC_STATES: ReadonlySet<VanReturnOfflineSyncState> = new Set([
  'online_declaration',
  'offline_queued_local_unverified',
  'offline_replay_pending',
]);

const UNIT_DIMENSIONS: ReadonlySet<UnitDimension> = new Set([
  'count',
  'mass',
  'volume',
  'length',
  'area',
] as unknown as UnitDimension[]);

const ADAPTER_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);
const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date API, Zero Float Math)
// ---------------------------------------------------------------------------

function addFinding(
  findings: VanCustomerReturnsFinding[],
  code: VanCustomerReturnsErrorCode,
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
  findings: VanCustomerReturnsFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, VanCustomerReturnsErrorCode.HostileInput, 'blocking', path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VanCustomerReturnsErrorCode.PayloadOversized, 'blocking', path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanCustomerReturnsErrorCode.PayloadOversized, 'blocking', path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VanCustomerReturnsErrorCode.HostileInput, 'blocking', path, 'Circular reference rejected.');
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
      addFinding(findings, VanCustomerReturnsErrorCode.HostileInput, 'blocking', path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, VanCustomerReturnsErrorCode.HostileInput, 'blocking', path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanCustomerReturnsErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Forbidden prototype key "${key}".`);
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, VanCustomerReturnsErrorCode.ClientAuthClaimForbidden, 'blocking', `${path}.${key}`, `Client bypass key "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, VanCustomerReturnsErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: VanCustomerReturnsFinding[],
  nullable = false,
  code: VanCustomerReturnsErrorCode = VanCustomerReturnsErrorCode.InvalidIdentifier,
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
  findings: VanCustomerReturnsFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, VanCustomerReturnsErrorCode.CrossTenantReference, 'blocking', path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VanCustomerReturnsFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidTimestamp, 'blocking', path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkText(
  value: unknown,
  path: string,
  findings: VanCustomerReturnsFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_RETURN_TEXT_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, VanCustomerReturnsErrorCode.PayloadOversized, 'blocking', path, `Text exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', path, `Text must be at least ${minLen} chars.`);
    return null;
  }
  return value;
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: VanCustomerReturnsFinding[],
  code: VanCustomerReturnsErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, 'blocking', path, message);
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: VanCustomerReturnsFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, VanCustomerReturnsErrorCode.AiActorForbidden, 'blocking', path, 'AI agents cannot declare or submit customer returns (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', path, 'Invalid ActorKind.');
  }
}

function checkSafeQty(
  value: unknown,
  path: string,
  findings: VanCustomerReturnsFinding[],
  strictlyPositive = false,
): bigint | null {
  if (typeof value === 'number') {
    addFinding(
      findings,
      Number.isInteger(value)
        ? VanCustomerReturnsErrorCode.InvalidQuantity
        : VanCustomerReturnsErrorCode.FloatingPointForbidden,
      'blocking',
      path,
      'Expected exact BigInt scaled quantity (never number/float/NaN/Infinity).',
    );
    return null;
  }
  if (typeof value !== 'bigint') {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidQuantity, 'blocking', path, 'Expected exact BigInt scaled quantity.');
    return null;
  }
  if (value < 0n) {
    addFinding(findings, VanCustomerReturnsErrorCode.NegativeQuantityForbidden, 'blocking', path, 'Negative quantity is forbidden.');
    return null;
  }
  if (value > MAX_SAFE_RETURN_SCALED_QUANTITY) {
    addFinding(findings, VanCustomerReturnsErrorCode.QuantityOverflow, 'blocking', path, `Quantity exceeds safe ceiling (${MAX_SAFE_RETURN_SCALED_QUANTITY.toString()}).`);
    return null;
  }
  if (strictlyPositive && value === 0n) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidQuantity, 'blocking', path, 'Quantity must be > 0n.');
    return null;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Public Authority Helper
// ---------------------------------------------------------------------------

export function assertCustomerReturnsAuthorityAvailable(
  authority: keyof CustomerReturnsAuthorityAvailability,
  ctx: CustomerReturnsValidationContext,
): VanCustomerReturnsResult<keyof CustomerReturnsAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: VanCustomerReturnsErrorCode.AuthorityUnavailable,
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
// Comprehensive Customer Return Declaration Evaluator
// ---------------------------------------------------------------------------

export function evaluateVanCustomerReturn(
  raw: unknown,
  ctx: CustomerReturnsValidationContext,
): CustomerReturnEvaluation {
  const findings: VanCustomerReturnsFinding[] = [];
  const rawId = isPlainRecord(raw) && typeof raw.returnId === 'string' ? raw.returnId : 'invalid-return';
  let hasNonSaleableOrDisputedGoods = false;

  const buildResult = (status: VanCustomerReturnStatus): CustomerReturnEvaluation => {
    const blocking = findings.filter((f) => f.severity === 'blocking');
    const warnings = findings.filter((f) => f.severity === 'warning');
    const ready = blocking.length === 0 && READINESS_STATUS_SET.has(status);
    return Object.freeze({
      returnId: rawId,
      tenantId: ctx.expectedTenantId,
      computedStatus: status,
      readinessStatuses: Object.freeze(ready ? READINESS_STATUSES : ([] as const)),
      hasNonSaleableOrDisputedGoods,
      blockingIssues: Object.freeze(blocking),
      warnings: Object.freeze(warnings),
      isReadyForP8Revalidation: ready,
      isReadyForP7Inspection: ready,
      isReadyForP3StockRevalidation: ready,
      isReadyForP6CommercialRevalidation: ready,
      approvesReturn: false,
      increasesWarehouseStock: false,
      increasesVehicleStock: false,
      createsStockLedgerMovements: false,
      issuesCreditNote: false,
      authorizesRefund: false,
      modifiesCustomerKhata: false,
      reversesOriginalInvoice: false,
      warehousePostingEnabled: false,
    });
  };

  if (!scanHostileInput(raw, 'customerReturn', findings)) {
    return buildResult('BLOCKED');
  }

  if (ctx.requireAvailableAuthorities) {
    for (const key of ctx.requireAvailableAuthorities) {
      const state = ctx.authorities?.[key] ?? 'unavailable';
      if (state !== 'available') {
        addFinding(findings, VanCustomerReturnsErrorCode.AuthorityUnavailable, 'blocking', `authorities.${key}`, `Required authority "${key}" is "${state}".`);
      }
    }
  }

  if (!ISO_DATE_RE.test(ctx.currentBusinessDateIso)) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidTimestamp, 'blocking', 'ctx.currentBusinessDateIso', 'Expected YYYY-MM-DD business date.');
  }

  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== VAN_CUSTOMER_RETURNS_VERSION) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'customerReturn.contractVersion', `Expected "${VAN_CUSTOMER_RETURNS_VERSION}".`);
  }

  const returnId = checkStrictId(r.returnId, 'customerReturn.returnId', findings);
  checkStrictId(r.legacyVanReturnRequestIdRef, 'customerReturn.legacyVanReturnRequestIdRef', findings, true);
  const operationId = checkStrictId(r.operationId, 'customerReturn.operationId', findings);
  const digest = typeof r.submissionDigestSha256 === 'string' && SHA256_HEX_RE.test(r.submissionDigestSha256)
    ? r.submissionDigestSha256
    : null;
  if (digest === null) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'customerReturn.submissionDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
  }

  // Duplicate, conflicting, and superseded checks
  if (returnId !== null) {
    if (ctx.supersededReturnIds?.has(returnId)) {
      addFinding(findings, VanCustomerReturnsErrorCode.SupersededReturn, 'blocking', 'customerReturn.returnId', `Return "${returnId}" has been superseded.`);
    }
    const priorDigest = ctx.priorReturnDigests?.get(returnId);
    if (priorDigest !== undefined) {
      if (digest !== null && priorDigest !== digest) {
        addFinding(findings, VanCustomerReturnsErrorCode.ConflictingSubmission, 'blocking', 'customerReturn.submissionDigestSha256', `Return "${returnId}" conflicts with prior submission digest.`);
      } else {
        addFinding(findings, VanCustomerReturnsErrorCode.DuplicateReturn, 'blocking', 'customerReturn.returnId', `Duplicate return "${returnId}".`);
      }
    }
  }
  if (operationId !== null && ctx.priorOperationDigests?.has(operationId)) {
    const priorOpDigest = ctx.priorOperationDigests.get(operationId);
    if (digest !== null && priorOpDigest !== digest) {
      addFinding(findings, VanCustomerReturnsErrorCode.OfflineReplayMutation, 'blocking', 'customerReturn.operationId', `Operation ID "${operationId}" reused with mutated payload.`);
    } else {
      addFinding(findings, VanCustomerReturnsErrorCode.DuplicateOperationId, 'blocking', 'customerReturn.operationId', `Duplicate operationId "${operationId}".`);
    }
  }

  checkTenantId(r.tenantId, ctx.expectedTenantId, 'customerReturn.tenantId', findings);
  checkStrictId(r.vanTripId, 'customerReturn.vanTripId', findings);
  checkStrictId(r.customerVisitId, 'customerReturn.customerVisitId', findings);

  const orderId = checkStrictId(r.salesOrderId, 'customerReturn.salesOrderId', findings, false, VanCustomerReturnsErrorCode.MissingOriginalReference);
  checkStrictId(r.invoiceId, 'customerReturn.invoiceId', findings, true);
  checkStrictId(r.deliveryConfirmationIdRef, 'customerReturn.deliveryConfirmationIdRef', findings, true);
  const dTripId = checkStrictId(r.deliveryTripIdRef, 'customerReturn.deliveryTripIdRef', findings, false, VanCustomerReturnsErrorCode.MissingOriginalReference);
  const dStopId = checkStrictId(r.deliveryTripStopIdRef, 'customerReturn.deliveryTripStopIdRef', findings, false, VanCustomerReturnsErrorCode.MissingOriginalReference);
  const dAttId = checkStrictId(r.deliveryAttemptIdRef, 'customerReturn.deliveryAttemptIdRef', findings, false, VanCustomerReturnsErrorCode.MissingOriginalReference);
  checkStrictId(r.driverReturnDeclarationIdRef, 'customerReturn.driverReturnDeclarationIdRef', findings, true);
  checkStrictId(r.warehouseReturnHandoverIdRef, 'customerReturn.warehouseReturnHandoverIdRef', findings, true);

  if (ctx.expectedSalesOrderId && orderId !== ctx.expectedSalesOrderId) {
    addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', 'customerReturn.salesOrderId', `Expected salesOrderId "${ctx.expectedSalesOrderId}".`);
  }
  if (ctx.expectedDeliveryTripId && dTripId !== ctx.expectedDeliveryTripId) {
    addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', 'customerReturn.deliveryTripIdRef', `Expected deliveryTripIdRef "${ctx.expectedDeliveryTripId}".`);
  }
  if (ctx.expectedDeliveryTripStopId && dStopId !== ctx.expectedDeliveryTripStopId) {
    addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', 'customerReturn.deliveryTripStopIdRef', `Expected deliveryTripStopIdRef "${ctx.expectedDeliveryTripStopId}".`);
  }
  if (ctx.expectedDeliveryAttemptId && dAttId !== ctx.expectedDeliveryAttemptId) {
    addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', 'customerReturn.deliveryAttemptIdRef', `Expected deliveryAttemptIdRef "${ctx.expectedDeliveryAttemptId}".`);
  }

  const partyId = checkStrictId(r.partyId, 'customerReturn.partyId', findings);
  const customerId = checkStrictId(r.customerId, 'customerReturn.customerId', findings);
  const outletId = checkStrictId(r.outletId, 'customerReturn.outletId', findings);
  checkStrictId(r.supersedesReturnId, 'customerReturn.supersedesReturnId', findings, true);
  if (r.supersedesReturnId !== null && r.supersedesReturnId === returnId) {
    addFinding(findings, VanCustomerReturnsErrorCode.SupersededReturn, 'blocking', 'customerReturn.supersedesReturnId', 'Return cannot supersede itself.');
  }

  const returnKind = r.returnKind;
  if (typeof returnKind !== 'string' || !RETURN_KINDS.has(returnKind as VanCustomerReturnKind)) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidStatus, 'blocking', 'customerReturn.returnKind', 'Invalid returnKind.');
  }
  if (typeof r.status !== 'string' || !RETURN_STATUSES.has(r.status as VanCustomerReturnStatus)) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidStatus, 'blocking', 'customerReturn.status', 'Invalid return status.');
  } else if (r.status === 'SUPERSEDED') {
    addFinding(findings, VanCustomerReturnsErrorCode.SupersededReturn, 'blocking', 'customerReturn.status', 'Superseded return cannot be evaluated as active.');
  }
  checkText(r.statusReason, 'customerReturn.statusReason', findings, { nullable: true, minLen: 3 });

  // Layer 1: Customer Return Request
  let customerActorId: string | null = null;
  if (!isPlainRecord(r.customerRequest)) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'customerReturn.customerRequest', 'customerRequest is required.');
  } else {
    const cr = r.customerRequest;
    if (cr.layer !== 'customer_return_request') {
      addFinding(findings, VanCustomerReturnsErrorCode.LayerConfusion, 'blocking', 'customerReturn.customerRequest.layer', 'Expected layer "customer_return_request".');
    }
    customerActorId = checkStrictId(cr.customerActorId, 'customerReturn.customerRequest.customerActorId', findings);
    if (partyId && cr.partyId !== partyId) addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', 'customerReturn.customerRequest.partyId', 'partyId mismatch.');
    if (customerId && cr.customerId !== customerId) addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', 'customerReturn.customerRequest.customerId', 'customerId mismatch.');
    if (outletId && cr.outletId !== outletId) addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', 'customerReturn.customerRequest.outletId', 'outletId mismatch.');
    if (cr.customerVerificationState !== 'verified_p5_ref') {
      addFinding(findings, VanCustomerReturnsErrorCode.CustomerIdentityUnverified, 'blocking', 'customerReturn.customerRequest.customerVerificationState', 'Customer identity must carry verified_p5_ref.');
    }
    checkIsoUtc(cr.requestedAtUtc, 'customerReturn.customerRequest.requestedAtUtc', findings);
    checkText(cr.explanation, 'customerReturn.customerRequest.explanation', findings, { minLen: 3 });
    checkLiteralFlag(cr.isDriverDeclaration, false, 'customerReturn.customerRequest.isDriverDeclaration', findings, VanCustomerReturnsErrorCode.LayerConfusion, 'Customer request cannot be flagged as driver declaration.');
    checkLiteralFlag(cr.isWarehouseInspection, false, 'customerReturn.customerRequest.isWarehouseInspection', findings, VanCustomerReturnsErrorCode.WarehouseAuthorityForbidden, 'Customer request is NOT a warehouse inspection.');
    checkLiteralFlag(cr.isAuthoritativeStockReceipt, false, 'customerReturn.customerRequest.isAuthoritativeStockReceipt', findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'Customer request is NOT an authoritative stock receipt.');
    checkLiteralFlag(cr.isCommercialApproval, false, 'customerReturn.customerRequest.isCommercialApproval', findings, VanCustomerReturnsErrorCode.ReturnApprovalForbidden, 'Customer request is NOT return approval.');
  }

  // Layer 2: Driver-Collected Goods Declaration
  if (r.driverDeclaration === null) {
    if (ctx.requireDriverDeclaration) {
      addFinding(findings, VanCustomerReturnsErrorCode.MissingMandatoryEvidence, 'blocking', 'customerReturn.driverDeclaration', 'Driver-collected goods declaration is required.');
    }
  } else if (!isPlainRecord(r.driverDeclaration)) {
    addFinding(findings, VanCustomerReturnsErrorCode.LayerConfusion, 'blocking', 'customerReturn.driverDeclaration', 'driverDeclaration must be a plain object.');
  } else {
    const dd = r.driverDeclaration;
    if (dd.layer !== 'driver_collected_goods') {
      addFinding(findings, VanCustomerReturnsErrorCode.LayerConfusion, 'blocking', 'customerReturn.driverDeclaration.layer', 'Expected layer "driver_collected_goods".');
    }
    const driverActorId = checkStrictId(dd.driverActorId, 'customerReturn.driverDeclaration.driverActorId', findings);
    if (driverActorId !== null && customerActorId !== null && driverActorId === customerActorId) {
      addFinding(findings, VanCustomerReturnsErrorCode.LayerConfusion, 'blocking', 'customerReturn.driverDeclaration.driverActorId', 'Driver cannot impersonate customer return request.');
    }
    checkNonAiActorKind(dd.actorKind, 'customerReturn.driverDeclaration.actorKind', findings);
    checkIsoUtc(dd.collectedAtUtc, 'customerReturn.driverDeclaration.collectedAtUtc', findings);
    checkText(dd.note, 'customerReturn.driverDeclaration.note', findings, { nullable: true });
    checkLiteralFlag(dd.isCustomerAcknowledgement, false, 'customerReturn.driverDeclaration.isCustomerAcknowledgement', findings, VanCustomerReturnsErrorCode.LayerConfusion, 'Driver declaration cannot be treated as customer acknowledgement.');
    checkLiteralFlag(dd.isWarehouseInspection, false, 'customerReturn.driverDeclaration.isWarehouseInspection', findings, VanCustomerReturnsErrorCode.WarehouseAuthorityForbidden, 'Driver declaration is NOT warehouse inspection.');
    checkLiteralFlag(dd.isAuthoritativeStockReceipt, false, 'customerReturn.driverDeclaration.isAuthoritativeStockReceipt', findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'Driver declaration is NOT an authoritative stock receipt.');
    checkLiteralFlag(dd.isCommercialApproval, false, 'customerReturn.driverDeclaration.isCommercialApproval', findings, VanCustomerReturnsErrorCode.ReturnApprovalForbidden, 'Driver declaration is NOT return approval.');
  }

  // Layer 3: Physical Goods Evidence Refs
  const validEvidenceIds = new Set<string>();
  if (!Array.isArray(r.evidenceRefs) || r.evidenceRefs.length > MAX_RETURN_EVIDENCE_REFS) {
    addFinding(findings, VanCustomerReturnsErrorCode.EvidenceInvalid, 'blocking', 'customerReturn.evidenceRefs', 'Invalid evidenceRefs array.');
  } else {
    for (let i = 0; i < r.evidenceRefs.length; i += 1) {
      const ep = `customerReturn.evidenceRefs[${i}]`;
      const ev: unknown = r.evidenceRefs[i];
      if (!isPlainRecord(ev)) {
        addFinding(findings, VanCustomerReturnsErrorCode.EvidenceInvalid, 'blocking', ep, 'Evidence ref must be a plain object.');
        continue;
      }
      if (ev.layer !== 'physical_goods_evidence') {
        addFinding(findings, VanCustomerReturnsErrorCode.LayerConfusion, 'blocking', `${ep}.layer`, 'Expected layer "physical_goods_evidence".');
      }
      const evId = checkStrictId(ev.evidenceRefId, `${ep}.evidenceRefId`, findings, false, VanCustomerReturnsErrorCode.EvidenceInvalid);
      checkTenantId(ev.tenantId, ctx.expectedTenantId, `${ep}.tenantId`, findings);
      if (returnId && ev.returnId !== returnId) {
        addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', `${ep}.returnId`, 'Evidence returnId mismatch.');
      }
      if (typeof ev.kind !== 'string' || !EVIDENCE_KINDS.has(ev.kind as VanReturnEvidenceKind)) {
        addFinding(findings, VanCustomerReturnsErrorCode.EvidenceInvalid, 'blocking', `${ep}.kind`, 'Invalid VanReturnEvidenceKind.');
      }
      const evDigest = typeof ev.digestSha256 === 'string' && SHA256_HEX_RE.test(ev.digestSha256) ? ev.digestSha256 : null;
      if (evDigest === null) {
        addFinding(findings, VanCustomerReturnsErrorCode.EvidenceInvalid, 'blocking', `${ep}.digestSha256`, 'Expected lowercase 64-char SHA-256 hex digest.');
      } else if (evId !== null && ctx.expectedEvidenceDigests?.has(evId) && ctx.expectedEvidenceDigests.get(evId) !== evDigest) {
        addFinding(findings, VanCustomerReturnsErrorCode.EvidenceAltered, 'blocking', `${ep}.digestSha256`, `Evidence "${evId}" digest mismatch (altered).`);
      }
      checkText(ev.provenanceSource, `${ep}.provenanceSource`, findings, { maxLen: 128 });
      checkStrictId(ev.capturedByActorId, `${ep}.capturedByActorId`, findings);
      const capUtc = checkIsoUtc(ev.capturedAtUtc, `${ep}.capturedAtUtc`, findings);
      const expUtc = checkIsoUtc(ev.validUntilUtc, `${ep}.validUntilUtc`, findings);
      if (capUtc !== null && expUtc !== null) {
        if (compareIsoUtc(capUtc, expUtc) >= 0) {
          addFinding(findings, VanCustomerReturnsErrorCode.InvalidChronology, 'blocking', `${ep}.validUntilUtc`, 'validUntilUtc must follow capturedAtUtc.');
        } else if (isValidIsoUtcTimestamp(ctx.currentAsOfUtc)) {
          if (compareIsoUtc(ctx.currentAsOfUtc, expUtc) > 0) {
            addFinding(findings, VanCustomerReturnsErrorCode.EvidenceExpired, 'blocking', `${ep}.validUntilUtc`, `Evidence "${evId ?? i}" has expired.`);
          }
          const ageSec = isoUtcToEpochSeconds(ctx.currentAsOfUtc) - isoUtcToEpochSeconds(capUtc);
          if (ageSec < 0) {
            addFinding(findings, VanCustomerReturnsErrorCode.InvalidChronology, 'blocking', `${ep}.capturedAtUtc`, 'Evidence timestamp cannot be in the future.');
          } else if (
            Number.isSafeInteger(ctx.maxEvidenceAgeMinutes) &&
            ctx.maxEvidenceAgeMinutes > 0 &&
            ctx.maxEvidenceAgeMinutes <= MAX_RETURN_EVIDENCE_AGE_MINUTES_CAP &&
            ageSec > ctx.maxEvidenceAgeMinutes * 60
          ) {
            addFinding(findings, VanCustomerReturnsErrorCode.EvidenceStale, 'blocking', `${ep}.capturedAtUtc`, `Evidence exceeds max age (${ctx.maxEvidenceAgeMinutes} min).`);
          }
        }
      }
      if (ev.supersededByEvidenceRefId !== null) {
        addFinding(findings, VanCustomerReturnsErrorCode.EvidenceSuperseded, 'blocking', `${ep}.supersededByEvidenceRefId`, `Evidence "${evId ?? i}" has been superseded.`);
      }
      if (typeof ev.storageAvailability !== 'string' || !ADAPTER_STATES.has(ev.storageAvailability)) {
        addFinding(findings, VanCustomerReturnsErrorCode.EvidenceInvalid, 'blocking', `${ep}.storageAvailability`, 'Invalid storageAvailability.');
      }
      checkLiteralFlag(ev.isLiveStorageVerified, false, `${ep}.isLiveStorageVerified`, findings, VanCustomerReturnsErrorCode.NonClaimBoundaryViolation, 'Live object storage is not verified in P9.13.');
      checkLiteralFlag(ev.isWarehouseInspection, false, `${ep}.isWarehouseInspection`, findings, VanCustomerReturnsErrorCode.WarehouseAuthorityForbidden, 'Evidence ref is NOT warehouse inspection.');
      checkLiteralFlag(ev.isAuthoritativeStockReceipt, false, `${ep}.isAuthoritativeStockReceipt`, findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'Evidence ref is NOT stock receipt.');
      if (evId !== null && ev.supersededByEvidenceRefId === null) validEvidenceIds.add(evId);
    }
  }

  // Layer 4: Warehouse Inspection Non-Claim
  if (!isPlainRecord(r.warehouseInspectionNonClaim)) {
    addFinding(findings, VanCustomerReturnsErrorCode.WarehouseAuthorityForbidden, 'blocking', 'customerReturn.warehouseInspectionNonClaim', 'warehouseInspectionNonClaim object is required.');
  } else {
    const wi = r.warehouseInspectionNonClaim;
    if (wi.layer !== 'warehouse_inspection_non_claim') addFinding(findings, VanCustomerReturnsErrorCode.LayerConfusion, 'blocking', 'customerReturn.warehouseInspectionNonClaim.layer', 'Expected layer "warehouse_inspection_non_claim".');
    if (wi.inspectionState !== 'not_inspected_in_p9') addFinding(findings, VanCustomerReturnsErrorCode.WarehouseAuthorityForbidden, 'blocking', 'customerReturn.warehouseInspectionNonClaim.inspectionState', 'P9.13 cannot execute warehouse inspections.');
    if (wi.p7ReturnSessionIdRef !== null || wi.p7InspectionIdRef !== null) addFinding(findings, VanCustomerReturnsErrorCode.WarehouseAuthorityForbidden, 'blocking', 'customerReturn.warehouseInspectionNonClaim', 'P9.13 cannot attach authoritative P7 inspection IDs.');
    checkLiteralFlag(wi.isWarehouseVerified, false, 'customerReturn.warehouseInspectionNonClaim.isWarehouseVerified', findings, VanCustomerReturnsErrorCode.WarehouseAuthorityForbidden, 'P9.13 cannot claim warehouse verification.');
  }

  // Layer 5: Stock Receipt Non-Claim
  if (!isPlainRecord(r.stockReceiptNonClaim)) {
    addFinding(findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'blocking', 'customerReturn.stockReceiptNonClaim', 'stockReceiptNonClaim object is required.');
  } else {
    const sr = r.stockReceiptNonClaim;
    if (sr.layer !== 'stock_receipt_non_claim') addFinding(findings, VanCustomerReturnsErrorCode.LayerConfusion, 'blocking', 'customerReturn.stockReceiptNonClaim.layer', 'Expected layer "stock_receipt_non_claim".');
    if (sr.receiptState !== 'not_posted_in_p9') addFinding(findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'blocking', 'customerReturn.stockReceiptNonClaim.receiptState', 'P9.13 cannot post stock receipts.');
    if (sr.inventoryTransactionIdRef !== null) addFinding(findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'blocking', 'customerReturn.stockReceiptNonClaim.inventoryTransactionIdRef', 'P9.13 cannot attach P3 InventoryTransactionId.');
    checkLiteralFlag(sr.increasesWarehouseStock, false, 'customerReturn.stockReceiptNonClaim.increasesWarehouseStock', findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'P9.13 cannot increase warehouse stock.');
    checkLiteralFlag(sr.increasesVehicleStock, false, 'customerReturn.stockReceiptNonClaim.increasesVehicleStock', findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'P9.13 cannot increase vehicle stock.');
    checkLiteralFlag(sr.makesStockAvailable, false, 'customerReturn.stockReceiptNonClaim.makesStockAvailable', findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'Returned goods cannot automatically become available stock.');
  }

  // Layer 6: Commercial Adjustment Non-Claim
  if (!isPlainRecord(r.commercialAdjustmentNonClaim)) {
    addFinding(findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'blocking', 'customerReturn.commercialAdjustmentNonClaim', 'commercialAdjustmentNonClaim object is required.');
  } else {
    const ca = r.commercialAdjustmentNonClaim;
    if (ca.layer !== 'commercial_adjustment_non_claim') addFinding(findings, VanCustomerReturnsErrorCode.LayerConfusion, 'blocking', 'customerReturn.commercialAdjustmentNonClaim.layer', 'Expected layer "commercial_adjustment_non_claim".');
    if (ca.decisionState !== 'not_decided_in_p9') addFinding(findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'blocking', 'customerReturn.commercialAdjustmentNonClaim.decisionState', 'P9.13 cannot make commercial credit/refund decisions.');
    if (ca.p6SalesReturnIdRef !== null || ca.p6CreditNoteIdRef !== null) addFinding(findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'blocking', 'customerReturn.commercialAdjustmentNonClaim', 'P9.13 cannot attach issued P6 return/credit note IDs.');
    checkLiteralFlag(ca.issuesCreditNote, false, 'customerReturn.commercialAdjustmentNonClaim.issuesCreditNote', findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'P9.13 cannot issue credit notes.');
    checkLiteralFlag(ca.authorizesRefund, false, 'customerReturn.commercialAdjustmentNonClaim.authorizesRefund', findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'P9.13 cannot authorize refunds.');
    checkLiteralFlag(ca.modifiesCustomerKhata, false, 'customerReturn.commercialAdjustmentNonClaim.modifiesCustomerKhata', findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'P9.13 cannot modify customer Khata.');
    checkLiteralFlag(ca.reversesInvoice, false, 'customerReturn.commercialAdjustmentNonClaim.reversesInvoice', findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'P9.13 cannot reverse original invoices.');
  }

  // Offline replay metadata
  if (!isPlainRecord(r.offlineReplay)) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'customerReturn.offlineReplay', 'offlineReplay metadata is required.');
  } else {
    const or = r.offlineReplay;
    const offOpId = checkStrictId(or.offlineOpId, 'customerReturn.offlineReplay.offlineOpId', findings, true);
    if (typeof or.syncState !== 'string' || !OFFLINE_SYNC_STATES.has(or.syncState as VanReturnOfflineSyncState)) {
      addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'customerReturn.offlineReplay.syncState', 'Invalid offline syncState.');
    } else if (or.syncState !== 'online_declaration' && offOpId === null) {
      addFinding(findings, VanCustomerReturnsErrorCode.InvalidIdentifier, 'blocking', 'customerReturn.offlineReplay.offlineOpId', 'Offline sync state requires offlineOpId.');
    }
    if (typeof or.attemptNumber !== 'number' || !Number.isSafeInteger(or.attemptNumber) || or.attemptNumber < 1) {
      addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'customerReturn.offlineReplay.attemptNumber', 'Expected safe integer attemptNumber >= 1.');
    }
    const offDigest = typeof or.payloadDigestSha256 === 'string' && SHA256_HEX_RE.test(or.payloadDigestSha256) ? or.payloadDigestSha256 : null;
    if (offDigest === null) {
      addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'customerReturn.offlineReplay.payloadDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
    } else if (offOpId !== null && ctx.priorOfflineOpDigests?.has(offOpId)) {
      const priorOff = ctx.priorOfflineOpDigests.get(offOpId);
      if (priorOff !== offDigest) {
        addFinding(findings, VanCustomerReturnsErrorCode.OfflineReplayMutation, 'blocking', 'customerReturn.offlineReplay.payloadDigestSha256', `Offline replay "${offOpId}" payload digest mutated.`);
      } else {
        addFinding(findings, VanCustomerReturnsErrorCode.DuplicateOperationId, 'blocking', 'customerReturn.offlineReplay.offlineOpId', `Duplicate offlineOpId "${offOpId}".`);
      }
    }
    const recOff = checkIsoUtc(or.recordedOfflineAtUtc, 'customerReturn.offlineReplay.recordedOfflineAtUtc', findings, true);
    const repOff = checkIsoUtc(or.replayedAtUtc, 'customerReturn.offlineReplay.replayedAtUtc', findings, true);
    if (recOff !== null && repOff !== null && compareIsoUtc(recOff, repOff) > 0) {
      addFinding(findings, VanCustomerReturnsErrorCode.InvalidChronology, 'blocking', 'customerReturn.offlineReplay.replayedAtUtc', 'replayedAtUtc cannot precede recordedOfflineAtUtc.');
    }
    checkLiteralFlag(or.isDurableQueueVerified, false, 'customerReturn.offlineReplay.isDurableQueueVerified', findings, VanCustomerReturnsErrorCode.NonClaimBoundaryViolation, 'Durable offline queue is not verified in P9.13.');
  }

  // Lines: exact BigInt quantity & condition reconciliation + contradiction checks
  if (!Array.isArray(r.lines) || r.lines.length === 0) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'customerReturn.lines', 'At least 1 return line is required.');
  } else if (r.lines.length > MAX_RETURN_DECLARATION_LINES) {
    addFinding(findings, VanCustomerReturnsErrorCode.PayloadOversized, 'blocking', 'customerReturn.lines', `lines exceeds max (${MAX_RETURN_DECLARATION_LINES}).`);
  } else {
    const seenLineIds = new Set<string>();
    for (let i = 0; i < r.lines.length; i += 1) {
      const lp = `customerReturn.lines[${i}]`;
      const ln: unknown = r.lines[i];
      if (!isPlainRecord(ln)) {
        addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', lp, 'Line must be a plain object.');
        continue;
      }
      const lineId = checkStrictId(ln.lineId, `${lp}.lineId`, findings);
      if (lineId !== null) {
        if (seenLineIds.has(lineId)) {
          addFinding(findings, VanCustomerReturnsErrorCode.ConflictingSubmission, 'blocking', `${lp}.lineId`, `Duplicate lineId "${lineId}".`);
        }
        seenLineIds.add(lineId);
      }
      checkTenantId(ln.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      if (orderId && ln.salesOrderId !== orderId) {
        addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', `${lp}.salesOrderId`, 'Line salesOrderId mismatches return header.');
      }
      const olId = checkStrictId(ln.salesOrderLineId, `${lp}.salesOrderLineId`, findings, false, VanCustomerReturnsErrorCode.MissingOriginalReference);
      if (olId !== null && ctx.expectedOrderLineIds && !ctx.expectedOrderLineIds.has(olId)) {
        addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', `${lp}.salesOrderLineId`, `Unexpected salesOrderLineId "${olId}".`);
      }
      checkStrictId(ln.productId, `${lp}.productId`, findings);
      checkStrictId(ln.unitId, `${lp}.unitId`, findings);
      if (typeof ln.unitDimension !== 'string' || !UNIT_DIMENSIONS.has(ln.unitDimension as UnitDimension)) {
        addFinding(findings, VanCustomerReturnsErrorCode.InvalidQuantity, 'blocking', `${lp}.unitDimension`, 'Invalid UnitDimension.');
      }

      const batchTracked = ln.batchTracked === true;
      const batchId = checkStrictId(ln.batchId, `${lp}.batchId`, findings, true);
      const expiryIso = ln.expiryDateIso === null
        ? null
        : typeof ln.expiryDateIso === 'string' && ISO_DATE_RE.test(ln.expiryDateIso)
          ? ln.expiryDateIso
          : null;
      if (ln.expiryDateIso !== null && expiryIso === null) {
        addFinding(findings, VanCustomerReturnsErrorCode.InvalidTimestamp, 'blocking', `${lp}.expiryDateIso`, 'Expected YYYY-MM-DD expiryDateIso.');
      }
      if ((batchTracked || ctx.requireBatchAndExpiry) && (batchId === null || expiryIso === null)) {
        addFinding(findings, VanCustomerReturnsErrorCode.MissingBatchOrExpiry, 'blocking', `${lp}.batchId`, 'Batch ID and expiryDateIso are mandatory for batch-tracked items.');
      }

      const reasonCode = ln.reasonCode;
      if (typeof reasonCode !== 'string' || !REASON_CODES.has(reasonCode as VanCustomerReturnReasonCode)) {
        addFinding(findings, VanCustomerReturnsErrorCode.InvalidReasonCode, 'blocking', `${lp}.reasonCode`, 'Invalid return reasonCode.');
      }
      checkText(ln.explanation, `${lp}.explanation`, findings, { minLen: 3 });

      // Eligibility snapshot ref
      if (ln.eligibilitySnapshotRef === null) {
        if (ctx.requireEligibilitySnapshot) {
          addFinding(findings, VanCustomerReturnsErrorCode.EligibilitySnapshotUnverified, 'blocking', `${lp}.eligibilitySnapshotRef`, 'Authoritative eligibility snapshot reference is required.');
        }
      } else if (!isPlainRecord(ln.eligibilitySnapshotRef)) {
        addFinding(findings, VanCustomerReturnsErrorCode.EligibilitySnapshotUnverified, 'blocking', `${lp}.eligibilitySnapshotRef`, 'eligibilitySnapshotRef must be a plain object.');
      } else {
        const es = ln.eligibilitySnapshotRef;
        checkStrictId(es.snapshotId, `${lp}.eligibilitySnapshotRef.snapshotId`, findings);
        if (es.sourceAuthority !== 'p8_delivery_authority' && es.sourceAuthority !== 'p6_sales_order_authority') {
          addFinding(findings, VanCustomerReturnsErrorCode.EligibilitySnapshotUnverified, 'blocking', `${lp}.eligibilitySnapshotRef.sourceAuthority`, 'Invalid sourceAuthority.');
        }
        if (es.verificationState !== 'verified_authority_snapshot') {
          addFinding(findings, VanCustomerReturnsErrorCode.EligibilitySnapshotUnverified, 'blocking', `${lp}.eligibilitySnapshotRef.verificationState`, 'Eligibility snapshot is not verified.');
        }
        checkLiteralFlag(es.isClientInferred, false, `${lp}.eligibilitySnapshotRef.isClientInferred`, findings, VanCustomerReturnsErrorCode.EligibilitySnapshotUnverified, 'Return eligibility cannot be client-inferred.');
        const snapUtc = checkIsoUtc(es.capturedAtUtc, `${lp}.eligibilitySnapshotRef.capturedAtUtc`, findings);
        if (snapUtc !== null && isValidIsoUtcTimestamp(ctx.currentAsOfUtc)) {
          const ageSec = isoUtcToEpochSeconds(ctx.currentAsOfUtc) - isoUtcToEpochSeconds(snapUtc);
          const maxAgeMin = ctx.maxEligibilitySnapshotAgeMinutes ?? 60;
          if (ageSec < 0) {
            addFinding(findings, VanCustomerReturnsErrorCode.InvalidChronology, 'blocking', `${lp}.eligibilitySnapshotRef.capturedAtUtc`, 'Snapshot timestamp cannot be in the future.');
          } else if (Number.isSafeInteger(maxAgeMin) && maxAgeMin > 0 && maxAgeMin <= MAX_ELIGIBILITY_SNAPSHOT_AGE_MINUTES_CAP && ageSec > maxAgeMin * 60) {
            addFinding(findings, VanCustomerReturnsErrorCode.EligibilitySnapshotStale, 'blocking', `${lp}.eligibilitySnapshotRef.capturedAtUtc`, `Eligibility snapshot exceeds max age (${maxAgeMin} min).`);
          }
        }
      }

      // Quantity reconciliation
      const orig = checkSafeQty(ln.originalEligibleQty, `${lp}.originalEligibleQty`, findings);
      const prev = checkSafeQty(ln.previouslyDeclaredReturnQty, `${lp}.previouslyDeclaredReturnQty`, findings);
      const curr = checkSafeQty(ln.currentDeclaredReturnQty, `${lp}.currentDeclaredReturnQty`, findings, true);
      const rem = checkSafeQty(ln.remainingDeclaredReturnAllowance, `${lp}.remainingDeclaredReturnAllowance`, findings);

      if (orig !== null && prev !== null && curr !== null && rem !== null) {
        const ctxPrior = olId !== null ? ctx.priorDeclaredReturnQtyByLine?.get(olId) : undefined;
        const effectivePrev = ctxPrior !== undefined && ctxPrior > prev ? ctxPrior : prev;
        if (effectivePrev > MAX_SAFE_RETURN_SCALED_QUANTITY || effectivePrev + curr > MAX_SAFE_RETURN_SCALED_QUANTITY) {
          addFinding(findings, VanCustomerReturnsErrorCode.QuantityOverflow, 'blocking', `${lp}.currentDeclaredReturnQty`, 'Cumulative return quantity overflows safe ceiling.');
        } else {
          const totalDecl = effectivePrev + curr;
          if (totalDecl > orig) {
            addFinding(findings, VanCustomerReturnsErrorCode.ExceedsEligibleQuantity, 'blocking', `${lp}.currentDeclaredReturnQty`, `Cumulative declared (${totalDecl.toString()}) exceeds eligible quantity (${orig.toString()}).`);
          } else if (rem !== orig - totalDecl) {
            addFinding(findings, VanCustomerReturnsErrorCode.QuantityReconciliationMismatch, 'blocking', `${lp}.remainingDeclaredReturnAllowance`, `Expected remainingDeclaredReturnAllowance ${(orig - totalDecl).toString()}.`);
          }
          if (returnKind === 'full' && totalDecl < orig) {
            addFinding(findings, VanCustomerReturnsErrorCode.QuantityReconciliationMismatch, 'blocking', `${lp}.currentDeclaredReturnQty`, 'Full return must declare entire remaining eligible quantity.');
          }
        }
      }

      // Condition reconciliation (exact BigInt sum)
      const saleable = checkSafeQty(ln.saleableDeclaredQty, `${lp}.saleableDeclaredQty`, findings);
      const damaged = checkSafeQty(ln.damagedDeclaredQty, `${lp}.damagedDeclaredQty`, findings);
      const expired = checkSafeQty(ln.expiredDeclaredQty, `${lp}.expiredDeclaredQty`, findings);
      const defective = checkSafeQty(ln.defectiveDeclaredQty, `${lp}.defectiveDeclaredQty`, findings);
      const unid = checkSafeQty(ln.unidentifiedOrDisputedQty, `${lp}.unidentifiedOrDisputedQty`, findings);

      if (saleable !== null && damaged !== null && expired !== null && defective !== null && unid !== null) {
        if (damaged > 0n || expired > 0n || defective > 0n || unid > 0n) {
          hasNonSaleableOrDisputedGoods = true;
        }
        const condSum = saleable + damaged + expired + defective + unid;
        if (condSum > MAX_SAFE_RETURN_SCALED_QUANTITY) {
          addFinding(findings, VanCustomerReturnsErrorCode.QuantityOverflow, 'blocking', `${lp}.saleableDeclaredQty`, 'Condition sum overflows safe ceiling.');
        } else if (curr !== null && condSum !== curr) {
          addFinding(findings, VanCustomerReturnsErrorCode.ConditionReconciliationMismatch, 'blocking', `${lp}.saleableDeclaredQty`, `Condition quantities (${condSum.toString()}) must equal currentDeclaredReturnQty (${curr.toString()}).`);
        }

        // Contradictory condition guards (never silently classify bad/expired goods as saleable)
        const isExpiredDate =
          expiryIso !== null &&
          ISO_DATE_RE.test(ctx.currentBusinessDateIso) &&
          expiryIso < ctx.currentBusinessDateIso;
        if ((reasonCode === 'expired_product' || isExpiredDate) && saleable > 0n) {
          addFinding(findings, VanCustomerReturnsErrorCode.ContradictoryCondition, 'blocking', `${lp}.saleableDeclaredQty`, 'Expired goods cannot be classified as saleable.');
        }
        if ((reasonCode === 'damaged_in_transit' || reasonCode === 'packaging_damaged') && (saleable > 0n || damaged === 0n)) {
          addFinding(findings, VanCustomerReturnsErrorCode.ContradictoryCondition, 'blocking', `${lp}.damagedDeclaredQty`, 'Damaged return reason requires damagedDeclaredQty > 0n and saleableDeclaredQty === 0n.');
        }
        if (reasonCode === 'defective_quality' && (saleable > 0n || defective === 0n)) {
          addFinding(findings, VanCustomerReturnsErrorCode.ContradictoryCondition, 'blocking', `${lp}.defectiveDeclaredQty`, 'Defective return reason requires defectiveDeclaredQty > 0n and saleableDeclaredQty === 0n.');
        }
        if (reasonCode === 'unidentified_goods' && (saleable > 0n || unid === 0n)) {
          addFinding(findings, VanCustomerReturnsErrorCode.ContradictoryCondition, 'blocking', `${lp}.unidentifiedOrDisputedQty`, 'Unidentified return reason requires unidentifiedOrDisputedQty > 0n and saleableDeclaredQty === 0n.');
        }
      }

      // Mandatory evidence ref per line
      if (!Array.isArray(ln.evidenceRefIds) || ln.evidenceRefIds.length === 0) {
        addFinding(findings, VanCustomerReturnsErrorCode.MissingMandatoryEvidence, 'blocking', `${lp}.evidenceRefIds`, 'Return line requires at least one valid evidence reference.');
      } else {
        for (let k = 0; k < ln.evidenceRefIds.length; k += 1) {
          const refId: unknown = ln.evidenceRefIds[k];
          if (typeof refId !== 'string' || !validEvidenceIds.has(refId)) {
            addFinding(findings, VanCustomerReturnsErrorCode.MissingMandatoryEvidence, 'blocking', `${lp}.evidenceRefIds[${k}]`, `Line evidenceRefId "${String(refId)}" is missing, invalid, or superseded.`);
          }
        }
      }

      checkLiteralFlag(
        ln.automaticallyClassifiedAsAvailableStock,
        false,
        `${lp}.automaticallyClassifiedAsAvailableStock`,
        findings,
        VanCustomerReturnsErrorCode.StockAuthorityForbidden,
        'Returned goods cannot be automatically classified as available stock.',
      );
    }
  }

  // Chronology, version & root non-claims
  const createdAt = checkIsoUtc(r.createdAtUtc, 'customerReturn.createdAtUtc', findings);
  const updatedAt = checkIsoUtc(r.updatedAtUtc, 'customerReturn.updatedAtUtc', findings);
  if (createdAt !== null && updatedAt !== null && compareIsoUtc(createdAt, updatedAt) > 0) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidChronology, 'blocking', 'customerReturn.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  if (typeof r.version !== 'number' || !Number.isSafeInteger(r.version) || r.version < 1) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidVersion, 'blocking', 'customerReturn.version', 'Expected safe integer >= 1.');
  }

  checkLiteralFlag(r.approvesReturn, false, 'customerReturn.approvesReturn', findings, VanCustomerReturnsErrorCode.ReturnApprovalForbidden, 'P9.13 cannot approve returns.');
  checkLiteralFlag(r.increasesWarehouseStock, false, 'customerReturn.increasesWarehouseStock', findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'P9.13 cannot increase warehouse stock.');
  checkLiteralFlag(r.increasesVehicleStock, false, 'customerReturn.increasesVehicleStock', findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'P9.13 cannot increase vehicle stock.');
  checkLiteralFlag(r.createsStockLedgerMovements, false, 'customerReturn.createsStockLedgerMovements', findings, VanCustomerReturnsErrorCode.StockAuthorityForbidden, 'P9.13 cannot create stock ledger movements.');
  checkLiteralFlag(r.issuesCreditNote, false, 'customerReturn.issuesCreditNote', findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'P9.13 cannot issue credit notes.');
  checkLiteralFlag(r.authorizesRefund, false, 'customerReturn.authorizesRefund', findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'P9.13 cannot authorize refunds.');
  checkLiteralFlag(r.modifiesCustomerKhata, false, 'customerReturn.modifiesCustomerKhata', findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'P9.13 cannot modify customer Khata.');
  checkLiteralFlag(r.reversesOriginalInvoice, false, 'customerReturn.reversesOriginalInvoice', findings, VanCustomerReturnsErrorCode.CommercialAuthorityForbidden, 'P9.13 cannot reverse original invoices.');
  checkLiteralFlag(r.enablesWarehousePosting, false, 'customerReturn.enablesWarehousePosting', findings, VanCustomerReturnsErrorCode.NonClaimBoundaryViolation, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(r.providesConcurrencySafety, false, 'customerReturn.providesConcurrencySafety', findings, VanCustomerReturnsErrorCode.NonClaimBoundaryViolation, 'Pure contract provides no concurrency safety.');

  const blocking = findings.filter((f) => f.severity === 'blocking');
  if (blocking.length === 0) {
    if (r.status === 'DISPUTED') return buildResult('DISPUTED');
    if (r.status === 'REJECTED_DECLARED') return buildResult('REJECTED_DECLARED');
    if (r.status === 'READY_FOR_P7_INSPECTION') return buildResult('READY_FOR_P7_INSPECTION');
    if (r.status === 'READY_FOR_P3_STOCK_REVALIDATION') return buildResult('READY_FOR_P3_STOCK_REVALIDATION');
    if (r.status === 'READY_FOR_P6_COMMERCIAL_REVALIDATION') return buildResult('READY_FOR_P6_COMMERCIAL_REVALIDATION');
    return buildResult('READY_FOR_P8_REVALIDATION');
  }
  const onlyMissing = blocking.every((f) => f.code === VanCustomerReturnsErrorCode.MissingMandatoryEvidence);
  return buildResult(onlyMissing ? 'INCOMPLETE' : 'BLOCKED');
}

// ---------------------------------------------------------------------------
// Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateCustomerReturnTransition(
  raw: unknown,
  current: VanCustomerReturnRecord,
  ctx: CustomerReturnsValidationContext,
): VanCustomerReturnsResult<TransitionCustomerReturnRequest> {
  const findings: VanCustomerReturnsFinding[] = [];
  if (!scanHostileInput(raw, 'transitionCustomerReturn', findings)) {
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== VAN_CUSTOMER_RETURNS_VERSION) {
    addFinding(findings, VanCustomerReturnsErrorCode.MalformedInput, 'blocking', 'transitionCustomerReturn.contractVersion', `Expected "${VAN_CUSTOMER_RETURNS_VERSION}".`);
  }
  checkStrictId(r.operationId, 'transitionCustomerReturn.operationId', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionCustomerReturn.tenantId', findings);
  if (r.returnId !== current.returnId) {
    addFinding(findings, VanCustomerReturnsErrorCode.ReferenceMismatch, 'blocking', 'transitionCustomerReturn.returnId', 'returnId mismatch.');
  }
  if (typeof r.expectedVersion !== 'number' || r.expectedVersion !== current.version) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidVersion, 'blocking', 'transitionCustomerReturn.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  checkStrictId(r.requestedByActorId, 'transitionCustomerReturn.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'transitionCustomerReturn.requestedByActorKind', findings);
  const roleOk = typeof r.requestedByRole === 'string' && ACTOR_ROLES.has(r.requestedByRole as VanCustomerReturnActorRole);
  if (!roleOk) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidStatus, 'blocking', 'transitionCustomerReturn.requestedByRole', 'Invalid role.');
  }
  checkIsoUtc(r.requestedAtUtc, 'transitionCustomerReturn.requestedAtUtc', findings);

  if (CUSTOMER_RETURN_TERMINAL_STATUSES.has(current.status)) {
    addFinding(findings, VanCustomerReturnsErrorCode.TerminalStateLocked, 'blocking', 'current.status', `Status "${current.status}" is terminal.`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  if (typeof r.targetStatus !== 'string' || !RETURN_STATUSES.has(r.targetStatus as VanCustomerReturnStatus)) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidStatus, 'blocking', 'transitionCustomerReturn.targetStatus', 'Invalid targetStatus.');
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  const rule = CUSTOMER_RETURN_TRANSITION_RULES.find(
    (x) => x.fromStatus === current.status && x.toStatus === r.targetStatus,
  );
  if (!rule) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidTransition, 'blocking', 'transitionCustomerReturn.targetStatus', `Transition "${current.status}" -> "${r.targetStatus}" is not permitted.`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  if (roleOk && !rule.authorizedRoles.includes(r.requestedByRole as VanCustomerReturnActorRole)) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidTransition, 'blocking', 'transitionCustomerReturn.requestedByRole', `Role "${String(r.requestedByRole)}" cannot execute this transition.`);
  }
  const reason = checkText(r.reason, 'transitionCustomerReturn.reason', findings, { nullable: true, minLen: 3 });
  if (rule.requiresReason && reason === null) {
    addFinding(findings, VanCustomerReturnsErrorCode.InvalidTransition, 'blocking', 'transitionCustomerReturn.reason', `Transition to "${r.targetStatus}" requires a reason.`);
  }
  if (READINESS_STATUS_SET.has(r.targetStatus as VanCustomerReturnStatus)) {
    const evalRes = evaluateVanCustomerReturn(current, ctx);
    for (const bf of evalRes.blockingIssues) findings.push(bf);
  }
  if (findings.length === 0) {
    return Object.freeze({
      ok: true,
      value: raw as TransitionCustomerReturnRequest,
      findings: Object.freeze([] as const),
    });
  }
  return Object.freeze({ ok: false, findings: Object.freeze(findings) });
}
