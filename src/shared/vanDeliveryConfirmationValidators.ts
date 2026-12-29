/**
 * P9.11 — Pure, Fail-Closed Delivery Confirmation & Discrepancy Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vanDeliveryConfirmationContracts.ts`:
 * - Exact `BigInt` scaled quantity reconciliation with explicit overflow ceiling.
 * - Strict separation of driver declarations, customer acknowledgements,
 *   evidence references, and authoritative P8 verification claims.
 * - Duplicate, conflicting, stale, expired, altered, and superseded checks.
 * - Hostile-input scanner rejecting prototype pollution, accessors, symbols,
 *   circular references, depth/node overflows, and client bypass keys.
 * - Zero `Date.now` / `new Date` (pure UTC epoch-seconds math).
 * - `READY_FOR_P8_REVALIDATION` is ONLY a readiness status, NEVER an approval.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { UnitDimension } from './catalogueTaxonomy.ts';
import type {
  DeliveryExceptionCategory,
  DeliveryExceptionSeverity,
  DeliveryExecutionOutcome,
  PodEvidenceKind,
} from './deliveryContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  DELIVERY_CONFIRMATION_TERMINAL_STATUSES,
  DELIVERY_CONFIRMATION_TRANSITION_RULES,
  MAX_CONFIRMATION_EVIDENCE_REFS,
  MAX_CONFIRMATION_LINES,
  MAX_CONFIRMATION_TEXT_LENGTH,
  MAX_DISCREPANCIES_PER_LINE,
  MAX_EVIDENCE_AGE_MINUTES_CAP,
  MAX_SAFE_SCALED_QUANTITY,
  VAN_DELIVERY_CONFIRMATION_VERSION,
  VanDeliveryConfirmationErrorCode,
  type DeliveryConfirmationActorRole,
  type DeliveryConfirmationAuthorityAvailability,
  type TransitionDeliveryConfirmationRequest,
  type VanDeliveryConfirmationRecord,
  type VanDeliveryConfirmationStatus,
  type VanDiscrepancyResolutionState,
} from './vanDeliveryConfirmationContracts.ts';

// ---------------------------------------------------------------------------
// Public Result & Context Shapes
// ---------------------------------------------------------------------------

export interface VanDeliveryConfirmationFinding {
  readonly code: VanDeliveryConfirmationErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanDeliveryConfirmationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanDeliveryConfirmationFinding[] };

export interface DeliveryConfirmationValidationContext {
  readonly expectedTenantId: string;
  readonly expectedSalesOrderId?: string;
  readonly expectedDeliveryTripId?: string;
  readonly expectedDeliveryTripStopId?: string;
  readonly expectedDeliveryAttemptId?: string;
  readonly expectedOrderLineIds?: ReadonlySet<string>;
  readonly currentAsOfUtc: string;
  readonly maxEvidenceAgeMinutes: number;
  readonly requireCustomerAcknowledgement?: boolean;
  /** Maps `confirmationId -> submissionDigestSha256` for duplicate/conflict detection. */
  readonly priorConfirmationDigests?: ReadonlyMap<string, string>;
  readonly supersededConfirmationIds?: ReadonlySet<string>;
  /** Maps `evidenceRefId -> expectedSha256Digest` for alteration detection. */
  readonly expectedEvidenceDigests?: ReadonlyMap<string, string>;
  readonly requireAvailableAuthorities?: readonly (keyof DeliveryConfirmationAuthorityAvailability)[];
  readonly authorities?: Partial<DeliveryConfirmationAuthorityAvailability>;
}

export interface DeliveryConfirmationEvaluation {
  readonly confirmationId: string;
  readonly tenantId: string;
  readonly computedStatus: VanDeliveryConfirmationStatus;
  readonly hasDiscrepancies: boolean;
  readonly blockingIssues: readonly VanDeliveryConfirmationFinding[];
  readonly warnings: readonly VanDeliveryConfirmationFinding[];
  readonly isReadyForP8Revalidation: boolean;
  readonly approvesDelivery: false;
  readonly isAuthoritativeP8Verification: false;
  readonly mutatesOrderState: false;
  readonly postsStock: false;
  readonly createsAuthoritativeReturn: false;
  readonly issuesCreditNote: false;
  readonly authorizesRefund: false;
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
  'approvedelivery',
  'authorizep8',
  'markverified',
  'mutateorder',
  'poststock',
  'createreturn',
  'issuecreditnote',
  'authorizerefund',
  'postfinancials',
  'enablewarehouseposting',
  'skipevidence',
  'forceapproved',
  'resolvediscrepancy',
  'trustedclient',
  'serververified',
]);

const CONFIRMATION_STATUSES: ReadonlySet<VanDeliveryConfirmationStatus> = new Set([
  'DRAFT',
  'DECLARED',
  'DISCREPANCY_OPEN',
  'INCOMPLETE',
  'BLOCKED',
  'READY_FOR_P8_REVALIDATION',
  'SUPERSEDED',
  'CANCELLED',
]);

const DELIVERY_OUTCOMES: ReadonlySet<DeliveryExecutionOutcome> = new Set([
  'delivered',
  'partial',
  'failed',
  'refused',
  'cancelled_post_dispatch',
]);

const EVIDENCE_KINDS: ReadonlySet<PodEvidenceKind> = new Set([
  'photo',
  'signature',
  'otp_verification',
  'recipient_ack',
  'refusal_evidence',
]);

const EXCEPTION_CATEGORIES: ReadonlySet<DeliveryExceptionCategory> = new Set([
  'customer_closed',
  'customer_refused',
  'short_load',
  'damaged_in_transit',
  'wrong_item',
  'expired_rejected',
  'price_dispute',
  'post_dispatch_cancel_recall',
  'missing_quantity',
  'pod_tampered',
  'cash_variance',
]);

const EXCEPTION_SEVERITIES: ReadonlySet<DeliveryExceptionSeverity> = new Set([
  'low',
  'medium',
  'high',
  'critical',
]);

const RESOLUTION_STATES: ReadonlySet<VanDiscrepancyResolutionState> = new Set([
  'unassigned',
  'pending_review',
  'pending_p8_revalidation',
  'escalated',
]);

const UNIT_DIMENSIONS: ReadonlySet<UnitDimension> = new Set([
  'count',
  'mass',
  'volume',
  'length',
  'area',
] as unknown as UnitDimension[]);

const ACTOR_ROLES: ReadonlySet<DeliveryConfirmationActorRole> = new Set([
  'driver',
  'salesman',
  'supervisor',
  'dispatcher',
]);

const ADAPTER_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);
const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date API, Zero Float Math)
// ---------------------------------------------------------------------------

function addFinding(
  findings: VanDeliveryConfirmationFinding[],
  code: VanDeliveryConfirmationErrorCode,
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
  findings: VanDeliveryConfirmationFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, VanDeliveryConfirmationErrorCode.HostileInput, 'blocking', path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VanDeliveryConfirmationErrorCode.PayloadOversized, 'blocking', path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanDeliveryConfirmationErrorCode.PayloadOversized, 'blocking', path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VanDeliveryConfirmationErrorCode.HostileInput, 'blocking', path, 'Circular reference rejected.');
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
      addFinding(findings, VanDeliveryConfirmationErrorCode.HostileInput, 'blocking', path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, VanDeliveryConfirmationErrorCode.HostileInput, 'blocking', path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Forbidden prototype key "${key}".`);
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.ClientAuthClaimForbidden, 'blocking', `${path}.${key}`, `Client bypass key "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.HostileInput, 'blocking', `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: VanDeliveryConfirmationFinding[],
  nullable = false,
  code: VanDeliveryConfirmationErrorCode = VanDeliveryConfirmationErrorCode.InvalidIdentifier,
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
  findings: VanDeliveryConfirmationFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.CrossTenantReference, 'blocking', path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VanDeliveryConfirmationFinding[],
): string | null {
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidTimestamp, 'blocking', path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkText(
  value: unknown,
  path: string,
  findings: VanDeliveryConfirmationFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_CONFIRMATION_TEXT_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.PayloadOversized, 'blocking', path, `Text exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', path, `Text must be at least ${minLen} chars.`);
    return null;
  }
  return value;
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: VanDeliveryConfirmationFinding[],
  code: VanDeliveryConfirmationErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, 'blocking', path, message);
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: VanDeliveryConfirmationFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.AiActorForbidden, 'blocking', path, 'AI agents cannot declare or submit delivery confirmations (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', path, 'Invalid ActorKind.');
  }
}

function checkSafeQty(
  value: unknown,
  path: string,
  findings: VanDeliveryConfirmationFinding[],
  strictlyPositive = false,
): bigint | null {
  if (typeof value !== 'bigint') {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidQuantity, 'blocking', path, 'Expected exact BigInt scaled quantity (never float/NaN/Infinity).');
    return null;
  }
  if (value > MAX_SAFE_SCALED_QUANTITY) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityOverflow, 'blocking', path, `Quantity exceeds safe ceiling (${MAX_SAFE_SCALED_QUANTITY.toString()}).`);
    return null;
  }
  if (strictlyPositive ? value <= 0n : value < 0n) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidQuantity, 'blocking', path, strictlyPositive ? 'Quantity must be > 0n.' : 'Quantity must be >= 0n.');
    return null;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Public Authority Helper
// ---------------------------------------------------------------------------

export function assertDeliveryConfirmationAuthorityAvailable(
  authority: keyof DeliveryConfirmationAuthorityAvailability,
  ctx: DeliveryConfirmationValidationContext,
): VanDeliveryConfirmationResult<keyof DeliveryConfirmationAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: VanDeliveryConfirmationErrorCode.AuthorityUnavailable,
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
// Comprehensive Delivery Confirmation & Discrepancy Evaluator
// ---------------------------------------------------------------------------

export function evaluateVanDeliveryConfirmation(
  raw: unknown,
  ctx: DeliveryConfirmationValidationContext,
): DeliveryConfirmationEvaluation {
  const findings: VanDeliveryConfirmationFinding[] = [];
  const rawId = isPlainRecord(raw) && typeof raw.confirmationId === 'string' ? raw.confirmationId : 'invalid-confirmation';

  let hasDiscrepancies = false;

  const buildResult = (status: VanDeliveryConfirmationStatus): DeliveryConfirmationEvaluation => {
    const blocking = findings.filter((f) => f.severity === 'blocking');
    const warnings = findings.filter((f) => f.severity === 'warning');
    return Object.freeze({
      confirmationId: rawId,
      tenantId: ctx.expectedTenantId,
      computedStatus: status,
      hasDiscrepancies,
      blockingIssues: Object.freeze(blocking),
      warnings: Object.freeze(warnings),
      isReadyForP8Revalidation: status === 'READY_FOR_P8_REVALIDATION' && blocking.length === 0,
      approvesDelivery: false,
      isAuthoritativeP8Verification: false,
      mutatesOrderState: false,
      postsStock: false,
      createsAuthoritativeReturn: false,
      issuesCreditNote: false,
      authorizesRefund: false,
      postsFinancials: false,
      warehousePostingEnabled: false,
    });
  };

  if (!scanHostileInput(raw, 'confirmation', findings)) {
    return buildResult('BLOCKED');
  }

  if (ctx.requireAvailableAuthorities) {
    for (const key of ctx.requireAvailableAuthorities) {
      const state = ctx.authorities?.[key] ?? 'unavailable';
      if (state !== 'available') {
        addFinding(findings, VanDeliveryConfirmationErrorCode.AuthorityUnavailable, 'blocking', `authorities.${key}`, `Required authority "${key}" is "${state}".`);
      }
    }
  }

  const c = raw as Record<string, unknown>;
  if (c.contractVersion !== VAN_DELIVERY_CONFIRMATION_VERSION) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', 'confirmation.contractVersion', `Expected "${VAN_DELIVERY_CONFIRMATION_VERSION}".`);
  }
  const confirmationId = checkStrictId(c.confirmationId, 'confirmation.confirmationId', findings);
  const digest = typeof c.submissionDigestSha256 === 'string' && SHA256_HEX_RE.test(c.submissionDigestSha256)
    ? c.submissionDigestSha256
    : null;
  if (digest === null) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', 'confirmation.submissionDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
  }

  // Duplicate, conflicting, and superseded confirmation checks
  if (confirmationId !== null) {
    if (ctx.supersededConfirmationIds?.has(confirmationId)) {
      addFinding(findings, VanDeliveryConfirmationErrorCode.SupersededConfirmation, 'blocking', 'confirmation.confirmationId', `Confirmation "${confirmationId}" has been superseded.`);
    }
    const priorDigest = ctx.priorConfirmationDigests?.get(confirmationId);
    if (priorDigest !== undefined) {
      if (digest !== null && priorDigest !== digest) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.ConflictingSubmission, 'blocking', 'confirmation.submissionDigestSha256', `Confirmation "${confirmationId}" conflicts with prior submission digest.`);
      } else {
        addFinding(findings, VanDeliveryConfirmationErrorCode.DuplicateConfirmation, 'blocking', 'confirmation.confirmationId', `Duplicate confirmation "${confirmationId}".`);
      }
    }
  }

  checkTenantId(c.tenantId, ctx.expectedTenantId, 'confirmation.tenantId', findings);
  checkStrictId(c.vanTripId, 'confirmation.vanTripId', findings);
  checkStrictId(c.customerVisitId, 'confirmation.customerVisitId', findings);
  checkStrictId(c.vanDeliveryLinkId, 'confirmation.vanDeliveryLinkId', findings, true);
  const tripId = checkStrictId(c.deliveryTripId, 'confirmation.deliveryTripId', findings);
  const stopId = checkStrictId(c.deliveryTripStopId, 'confirmation.deliveryTripStopId', findings);
  const attemptId = checkStrictId(c.deliveryAttemptId, 'confirmation.deliveryAttemptId', findings);
  checkStrictId(c.podRecordIdRef, 'confirmation.podRecordIdRef', findings, true);
  const orderId = checkStrictId(c.salesOrderId, 'confirmation.salesOrderId', findings);

  if (ctx.expectedSalesOrderId && orderId !== ctx.expectedSalesOrderId) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', 'confirmation.salesOrderId', `Expected salesOrderId "${ctx.expectedSalesOrderId}".`);
  }
  if (ctx.expectedDeliveryTripId && tripId !== ctx.expectedDeliveryTripId) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', 'confirmation.deliveryTripId', `Expected deliveryTripId "${ctx.expectedDeliveryTripId}".`);
  }
  if (ctx.expectedDeliveryTripStopId && stopId !== ctx.expectedDeliveryTripStopId) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', 'confirmation.deliveryTripStopId', `Expected deliveryTripStopId "${ctx.expectedDeliveryTripStopId}".`);
  }
  if (ctx.expectedDeliveryAttemptId && attemptId !== ctx.expectedDeliveryAttemptId) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', 'confirmation.deliveryAttemptId', `Expected deliveryAttemptId "${ctx.expectedDeliveryAttemptId}".`);
  }

  const partyId = checkStrictId(c.partyId, 'confirmation.partyId', findings);
  const customerId = checkStrictId(c.customerId, 'confirmation.customerId', findings);
  const outletId = checkStrictId(c.outletId, 'confirmation.outletId', findings);
  checkStrictId(c.supersedesConfirmationId, 'confirmation.supersedesConfirmationId', findings, true);
  if (c.supersedesConfirmationId !== null && c.supersedesConfirmationId === confirmationId) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.SupersededConfirmation, 'blocking', 'confirmation.supersedesConfirmationId', 'Confirmation cannot supersede itself.');
  }

  const outcome = c.outcome;
  if (typeof outcome !== 'string' || !DELIVERY_OUTCOMES.has(outcome as DeliveryExecutionOutcome)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidStatus, 'blocking', 'confirmation.outcome', 'Invalid DeliveryExecutionOutcome.');
  }
  if (typeof c.status !== 'string' || !CONFIRMATION_STATUSES.has(c.status as VanDeliveryConfirmationStatus)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidStatus, 'blocking', 'confirmation.status', 'Invalid confirmation status.');
  } else if (c.status === 'SUPERSEDED') {
    addFinding(findings, VanDeliveryConfirmationErrorCode.SupersededConfirmation, 'blocking', 'confirmation.status', 'Superseded confirmation cannot be evaluated as active.');
  }
  checkText(c.statusReason, 'confirmation.statusReason', findings, { nullable: true, minLen: 3 });

  // 1. Driver Declaration (kept strictly separate)
  let driverActorId: string | null = null;
  if (!isPlainRecord(c.driverDeclaration)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', 'confirmation.driverDeclaration', 'driverDeclaration is required.');
  } else {
    const dd = c.driverDeclaration;
    if (dd.declarationParty !== 'driver') {
      addFinding(findings, VanDeliveryConfirmationErrorCode.DeclarationConfusion, 'blocking', 'confirmation.driverDeclaration.declarationParty', 'Expected declarationParty "driver".');
    }
    driverActorId = checkStrictId(dd.actorId, 'confirmation.driverDeclaration.actorId', findings);
    checkNonAiActorKind(dd.actorKind, 'confirmation.driverDeclaration.actorKind', findings);
    checkIsoUtc(dd.declaredAtUtc, 'confirmation.driverDeclaration.declaredAtUtc', findings);
    checkText(dd.note, 'confirmation.driverDeclaration.note', findings, { nullable: true, minLen: 1 });
    checkLiteralFlag(dd.isCustomerAcknowledgement, false, 'confirmation.driverDeclaration.isCustomerAcknowledgement', findings, VanDeliveryConfirmationErrorCode.DeclarationConfusion, 'Driver declaration cannot be treated as customer acknowledgement.');
    checkLiteralFlag(dd.isAuthoritativeVerification, false, 'confirmation.driverDeclaration.isAuthoritativeVerification', findings, VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim, 'Driver declaration is not authoritative verification.');
  }

  // 2. Customer Acknowledgement (kept strictly separate from driver declaration)
  if (c.customerAcknowledgement === null) {
    if (ctx.requireCustomerAcknowledgement || outcome === 'delivered' || outcome === 'partial') {
      addFinding(findings, VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence, 'blocking', 'confirmation.customerAcknowledgement', 'Customer acknowledgement declaration is required for delivered/partial outcomes.');
    }
  } else if (!isPlainRecord(c.customerAcknowledgement)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.DeclarationConfusion, 'blocking', 'confirmation.customerAcknowledgement', 'customerAcknowledgement must be a plain object.');
  } else {
    const ca = c.customerAcknowledgement;
    if (ca.declarationParty !== 'customer') {
      addFinding(findings, VanDeliveryConfirmationErrorCode.DeclarationConfusion, 'blocking', 'confirmation.customerAcknowledgement.declarationParty', 'Expected declarationParty "customer".');
    }
    const custActorId = checkStrictId(ca.customerActorId, 'confirmation.customerAcknowledgement.customerActorId', findings);
    if (custActorId !== null && driverActorId !== null && custActorId === driverActorId) {
      addFinding(findings, VanDeliveryConfirmationErrorCode.DeclarationConfusion, 'blocking', 'confirmation.customerAcknowledgement.customerActorId', 'Driver cannot impersonate customer acknowledgement.');
    }
    if (partyId && ca.partyId !== partyId) addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', 'confirmation.customerAcknowledgement.partyId', 'Customer acknowledgement partyId mismatch.');
    if (customerId && ca.customerId !== customerId) addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', 'confirmation.customerAcknowledgement.customerId', 'Customer acknowledgement customerId mismatch.');
    if (outletId && ca.outletId !== outletId) addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', 'confirmation.customerAcknowledgement.outletId', 'Customer acknowledgement outletId mismatch.');
    if (ca.customerVerificationState !== 'verified_p5_ref') {
      addFinding(findings, VanDeliveryConfirmationErrorCode.CustomerIdentityUnverified, 'blocking', 'confirmation.customerAcknowledgement.customerVerificationState', 'Customer identity must carry verified_p5_ref.');
    }
    if (typeof ca.channel !== 'string' || !EVIDENCE_KINDS.has(ca.channel as PodEvidenceKind)) {
      addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceInvalid, 'blocking', 'confirmation.customerAcknowledgement.channel', 'Invalid acknowledgement channel.');
    }
    checkIsoUtc(ca.acknowledgedAtUtc, 'confirmation.customerAcknowledgement.acknowledgedAtUtc', findings);
    checkText(ca.note, 'confirmation.customerAcknowledgement.note', findings, { nullable: true, minLen: 1 });
    checkLiteralFlag(ca.isDriverDeclaration, false, 'confirmation.customerAcknowledgement.isDriverDeclaration', findings, VanDeliveryConfirmationErrorCode.DeclarationConfusion, 'Customer acknowledgement cannot be flagged as driver declaration.');
    checkLiteralFlag(ca.isAuthoritativeVerification, false, 'confirmation.customerAcknowledgement.isAuthoritativeVerification', findings, VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim, 'Customer acknowledgement is not authoritative P8 verification.');
  }

  // 3. Evidence References (freshness, expiry, alteration, supersession)
  const validEvidenceIds = new Set<string>();
  if (!Array.isArray(c.evidenceRefs) || c.evidenceRefs.length > MAX_CONFIRMATION_EVIDENCE_REFS) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceInvalid, 'blocking', 'confirmation.evidenceRefs', 'Invalid evidenceRefs array.');
  } else {
    for (let i = 0; i < c.evidenceRefs.length; i += 1) {
      const ep = `confirmation.evidenceRefs[${i}]`;
      const ev: unknown = c.evidenceRefs[i];
      if (!isPlainRecord(ev)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceInvalid, 'blocking', ep, 'Evidence ref must be a plain object.');
        continue;
      }
      const evId = checkStrictId(ev.evidenceRefId, `${ep}.evidenceRefId`, findings, false, VanDeliveryConfirmationErrorCode.EvidenceInvalid);
      checkTenantId(ev.tenantId, ctx.expectedTenantId, `${ep}.tenantId`, findings);
      if (confirmationId && ev.confirmationId !== confirmationId) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', `${ep}.confirmationId`, 'Evidence confirmationId mismatch.');
      }
      if (typeof ev.kind !== 'string' || !EVIDENCE_KINDS.has(ev.kind as PodEvidenceKind)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceInvalid, 'blocking', `${ep}.kind`, 'Invalid evidence kind.');
      }
      const evDigest = typeof ev.digestSha256 === 'string' && SHA256_HEX_RE.test(ev.digestSha256) ? ev.digestSha256 : null;
      if (evDigest === null) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceInvalid, 'blocking', `${ep}.digestSha256`, 'Expected lowercase 64-char SHA-256 hex digest.');
      } else if (evId !== null && ctx.expectedEvidenceDigests?.has(evId)) {
        const expected = ctx.expectedEvidenceDigests.get(evId);
        if (expected !== evDigest) {
          addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceAltered, 'blocking', `${ep}.digestSha256`, `Evidence "${evId}" digest mismatch (altered).`);
        }
      }
      checkText(ev.provenanceSource, `${ep}.provenanceSource`, findings, { maxLen: 128 });
      checkStrictId(ev.capturedByActorId, `${ep}.capturedByActorId`, findings);
      const capUtc = checkIsoUtc(ev.capturedAtUtc, `${ep}.capturedAtUtc`, findings);
      const expUtc = checkIsoUtc(ev.validUntilUtc, `${ep}.validUntilUtc`, findings);
      if (capUtc !== null && expUtc !== null) {
        if (compareIsoUtc(capUtc, expUtc) >= 0) {
          addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidChronology, 'blocking', `${ep}.validUntilUtc`, 'validUntilUtc must follow capturedAtUtc.');
        } else if (isValidIsoUtcTimestamp(ctx.currentAsOfUtc)) {
          if (compareIsoUtc(ctx.currentAsOfUtc, expUtc) > 0) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceExpired, 'blocking', `${ep}.validUntilUtc`, `Evidence "${evId ?? i}" has expired.`);
          }
          const ageSec = isoUtcToEpochSeconds(ctx.currentAsOfUtc) - isoUtcToEpochSeconds(capUtc);
          if (ageSec < 0) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidChronology, 'blocking', `${ep}.capturedAtUtc`, 'Evidence timestamp cannot be in the future.');
          } else if (
            Number.isSafeInteger(ctx.maxEvidenceAgeMinutes) &&
            ctx.maxEvidenceAgeMinutes > 0 &&
            ctx.maxEvidenceAgeMinutes <= MAX_EVIDENCE_AGE_MINUTES_CAP &&
            ageSec > ctx.maxEvidenceAgeMinutes * 60
          ) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceStale, 'blocking', `${ep}.capturedAtUtc`, `Evidence exceeds max age (${ctx.maxEvidenceAgeMinutes} min).`);
          }
        }
      }
      if (ev.supersededByEvidenceRefId !== null) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceSuperseded, 'blocking', `${ep}.supersededByEvidenceRefId`, `Evidence "${evId ?? i}" has been superseded.`);
      }
      if (typeof ev.storageAvailability !== 'string' || !ADAPTER_STATES.has(ev.storageAvailability)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.EvidenceInvalid, 'blocking', `${ep}.storageAvailability`, 'Invalid storageAvailability.');
      }
      checkLiteralFlag(ev.isLiveStorageVerified, false, `${ep}.isLiveStorageVerified`, findings, VanDeliveryConfirmationErrorCode.NonClaimBoundaryViolation, 'Live object storage is not verified in P9.11.');
      checkLiteralFlag(ev.isAuthoritativeVerification, false, `${ep}.isAuthoritativeVerification`, findings, VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim, 'Evidence ref is not authoritative verification.');
      if (evId !== null && ev.supersededByEvidenceRefId === null) {
        validEvidenceIds.add(evId);
      }
    }
  }

  // 4. Authoritative Verification Non-Claim
  if (!isPlainRecord(c.verificationClaim)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim, 'blocking', 'confirmation.verificationClaim', 'verificationClaim object is required.');
  } else {
    const vc = c.verificationClaim;
    if (vc.verificationState !== 'not_verified_in_p9') {
      addFinding(findings, VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim, 'blocking', 'confirmation.verificationClaim.verificationState', 'P9.11 cannot claim authoritative verification.');
    }
    checkLiteralFlag(vc.isAuthoritativeP8Approval, false, 'confirmation.verificationClaim.isAuthoritativeP8Approval', findings, VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim, 'P9.11 cannot claim authoritative P8 approval.');
    if (vc.p8PodVerificationId !== null) {
      addFinding(findings, VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim, 'blocking', 'confirmation.verificationClaim.p8PodVerificationId', 'P9.11 cannot attach an authoritative P8 PodVerificationId approval.');
    }
  }

  // 5. Lines, Exact BigInt Quantity Reconciliation & Discrepancies
  if (!Array.isArray(c.lines) || c.lines.length === 0) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', 'confirmation.lines', 'At least 1 delivery line is required.');
  } else if (c.lines.length > MAX_CONFIRMATION_LINES) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.PayloadOversized, 'blocking', 'confirmation.lines', `lines exceeds max (${MAX_CONFIRMATION_LINES}).`);
  } else {
    const seenLineIds = new Set<string>();
    for (let i = 0; i < c.lines.length; i += 1) {
      const lp = `confirmation.lines[${i}]`;
      const ln: unknown = c.lines[i];
      if (!isPlainRecord(ln)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', lp, 'Line must be a plain object.');
        continue;
      }
      const lineId = checkStrictId(ln.lineId, `${lp}.lineId`, findings);
      if (lineId !== null) {
        if (seenLineIds.has(lineId)) {
          addFinding(findings, VanDeliveryConfirmationErrorCode.ConflictingSubmission, 'blocking', `${lp}.lineId`, `Duplicate lineId "${lineId}".`);
        }
        seenLineIds.add(lineId);
      }
      checkTenantId(ln.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      if (orderId && ln.salesOrderId !== orderId) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', `${lp}.salesOrderId`, 'Line salesOrderId mismatches confirmation.');
      }
      const olId = checkStrictId(ln.salesOrderLineId, `${lp}.salesOrderLineId`, findings);
      if (olId !== null && ctx.expectedOrderLineIds && !ctx.expectedOrderLineIds.has(olId)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', `${lp}.salesOrderLineId`, `Unexpected salesOrderLineId "${olId}".`);
      }
      checkStrictId(ln.deliveryTripStopLineId, `${lp}.deliveryTripStopLineId`, findings);
      checkStrictId(ln.productId, `${lp}.productId`, findings);
      checkStrictId(ln.unitId, `${lp}.unitId`, findings);
      if (typeof ln.unitDimension !== 'string' || !UNIT_DIMENSIONS.has(ln.unitDimension as UnitDimension)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidQuantity, 'blocking', `${lp}.unitDimension`, 'Invalid UnitDimension.');
      }

      const ordered = checkSafeQty(ln.orderedQty, `${lp}.orderedQty`, findings);
      const dispatched = checkSafeQty(ln.dispatchedQty, `${lp}.dispatchedQty`, findings);
      const delivered = checkSafeQty(ln.deliveredQty, `${lp}.deliveredQty`, findings);
      const undelivered = checkSafeQty(ln.undeliveredQty, `${lp}.undeliveredQty`, findings);

      if (dispatched !== null && ordered !== null && dispatched > ordered) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch, 'blocking', `${lp}.dispatchedQty`, 'dispatchedQty cannot exceed orderedQty.');
      }
      if (delivered !== null && dispatched !== null && delivered > dispatched) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.DeliveredExceedsDispatched, 'blocking', `${lp}.deliveredQty`, 'deliveredQty cannot exceed dispatchedQty.');
      }
      if (delivered !== null && undelivered !== null && dispatched !== null) {
        const sum = delivered + undelivered;
        if (sum > MAX_SAFE_SCALED_QUANTITY) {
          addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityOverflow, 'blocking', `${lp}.deliveredQty`, 'deliveredQty + undeliveredQty overflows safe ceiling.');
        } else if (sum !== dispatched) {
          addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch, 'blocking', `${lp}.undeliveredQty`, 'deliveredQty + undeliveredQty must equal dispatchedQty.');
        }
      }

      if (typeof ln.lineOutcome !== 'string' || !DELIVERY_OUTCOMES.has(ln.lineOutcome as DeliveryExecutionOutcome)) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidStatus, 'blocking', `${lp}.lineOutcome`, 'Invalid lineOutcome.');
      } else if (ln.lineOutcome === 'delivered' && undelivered !== null && undelivered > 0n) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch, 'blocking', `${lp}.lineOutcome`, 'Outcome "delivered" cannot have undeliveredQty > 0n.');
      } else if ((ln.lineOutcome === 'failed' || ln.lineOutcome === 'refused') && delivered !== null && delivered > 0n) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch, 'blocking', `${lp}.lineOutcome`, `Outcome "${ln.lineOutcome}" cannot have deliveredQty > 0n.`);
      }

      // Discrepancies
      if (!Array.isArray(ln.discrepancies) || ln.discrepancies.length > MAX_DISCREPANCIES_PER_LINE) {
        addFinding(findings, VanDeliveryConfirmationErrorCode.MissingDiscrepancyDetails, 'blocking', `${lp}.discrepancies`, 'Invalid discrepancies array.');
      } else {
        let discSum = 0n;
        if (ln.discrepancies.length > 0) hasDiscrepancies = true;
        for (let j = 0; j < ln.discrepancies.length; j += 1) {
          const dp = `${lp}.discrepancies[${j}]`;
          const disc: unknown = ln.discrepancies[j];
          if (!isPlainRecord(disc)) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.MissingDiscrepancyDetails, 'blocking', dp, 'Discrepancy must be a plain object.');
            continue;
          }
          checkStrictId(disc.discrepancyId, `${dp}.discrepancyId`, findings);
          checkStrictId(disc.exceptionIdRef, `${dp}.exceptionIdRef`, findings, true);
          if (typeof disc.category !== 'string' || !EXCEPTION_CATEGORIES.has(disc.category as DeliveryExceptionCategory)) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.MissingDiscrepancyDetails, 'blocking', `${dp}.category`, 'Invalid discrepancy category.');
          }
          if (typeof disc.severity !== 'string' || !EXCEPTION_SEVERITIES.has(disc.severity as DeliveryExceptionSeverity)) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.MissingDiscrepancyDetails, 'blocking', `${dp}.severity`, 'Invalid discrepancy severity.');
          }
          checkText(disc.reasonCode, `${dp}.reasonCode`, findings, { minLen: 2, maxLen: 64 });
          checkText(disc.description, `${dp}.description`, findings, { minLen: 3, maxLen: MAX_CONFIRMATION_TEXT_LENGTH });
          const dQty = checkSafeQty(disc.quantity, `${dp}.quantity`, findings, true);
          if (dQty !== null) {
            discSum += dQty;
            if (discSum > MAX_SAFE_SCALED_QUANTITY) {
              addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityOverflow, 'blocking', `${dp}.quantity`, 'Discrepancy quantity sum overflows safe ceiling.');
            }
          }
          if (typeof disc.resolutionState !== 'string' || !RESOLUTION_STATES.has(disc.resolutionState as VanDiscrepancyResolutionState)) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidDiscrepancyResolution, 'blocking', `${dp}.resolutionState`, `Unsupported resolutionState "${String(disc.resolutionState)}" in P9.11.`);
          }
          if (!Array.isArray(disc.evidenceRefIds) || disc.evidenceRefIds.length === 0) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence, 'blocking', `${dp}.evidenceRefIds`, 'Discrepancy requires at least one valid evidence reference.');
          } else {
            for (let k = 0; k < disc.evidenceRefIds.length; k += 1) {
              const refId: unknown = disc.evidenceRefIds[k];
              if (typeof refId !== 'string' || !validEvidenceIds.has(refId)) {
                addFinding(findings, VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence, 'blocking', `${dp}.evidenceRefIds[${k}]`, `Discrepancy evidenceRefId "${String(refId)}" is missing, invalid, or superseded.`);
              }
            }
          }
          checkLiteralFlag(disc.createsAuthoritativeReturn, false, `${dp}.createsAuthoritativeReturn`, findings, VanDeliveryConfirmationErrorCode.ReturnAuthorityForbidden, 'P9.11 cannot create authoritative returns.');
          checkLiteralFlag(disc.issuesCreditNote, false, `${dp}.issuesCreditNote`, findings, VanDeliveryConfirmationErrorCode.FinancialAuthorityForbidden, 'P9.11 cannot issue credit notes.');
          checkLiteralFlag(disc.authorizesRefund, false, `${dp}.authorizesRefund`, findings, VanDeliveryConfirmationErrorCode.FinancialAuthorityForbidden, 'P9.11 cannot authorize refunds.');
        }

        if (undelivered !== null && undelivered > 0n) {
          if (ln.discrepancies.length === 0) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.MissingDiscrepancyDetails, 'blocking', `${lp}.discrepancies`, 'undeliveredQty > 0n requires explicit discrepancy classification.');
          } else if (discSum !== undelivered) {
            addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch, 'blocking', `${lp}.discrepancies`, `Sum of discrepancy quantities (${discSum.toString()}) must equal undeliveredQty (${undelivered.toString()}).`);
          }
        } else if (undelivered === 0n && discSum > 0n) {
          addFinding(findings, VanDeliveryConfirmationErrorCode.QuantityReconciliationMismatch, 'blocking', `${lp}.discrepancies`, 'Discrepancy quantities present when undeliveredQty is 0n.');
        }
      }
    }
  }

  // Chronology, version & root non-claims
  const createdAt = checkIsoUtc(c.createdAtUtc, 'confirmation.createdAtUtc', findings);
  const updatedAt = checkIsoUtc(c.updatedAtUtc, 'confirmation.updatedAtUtc', findings);
  if (createdAt !== null && updatedAt !== null && compareIsoUtc(createdAt, updatedAt) > 0) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidChronology, 'blocking', 'confirmation.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  if (typeof c.version !== 'number' || !Number.isSafeInteger(c.version) || c.version < 1) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidVersion, 'blocking', 'confirmation.version', 'Expected safe integer >= 1.');
  }

  checkLiteralFlag(c.approvesDelivery, false, 'confirmation.approvesDelivery', findings, VanDeliveryConfirmationErrorCode.UnsupportedApprovalClaim, 'P9.11 cannot approve delivery.');
  checkLiteralFlag(c.mutatesOrderState, false, 'confirmation.mutatesOrderState', findings, VanDeliveryConfirmationErrorCode.OrderAuthorityForbidden, 'P9.11 cannot mutate order state.');
  checkLiteralFlag(c.postsStock, false, 'confirmation.postsStock', findings, VanDeliveryConfirmationErrorCode.StockAuthorityForbidden, 'P9.11 cannot post stock.');
  checkLiteralFlag(c.createsAuthoritativeReturn, false, 'confirmation.createsAuthoritativeReturn', findings, VanDeliveryConfirmationErrorCode.ReturnAuthorityForbidden, 'P9.11 cannot create authoritative returns.');
  checkLiteralFlag(c.issuesCreditNote, false, 'confirmation.issuesCreditNote', findings, VanDeliveryConfirmationErrorCode.FinancialAuthorityForbidden, 'P9.11 cannot issue credit notes.');
  checkLiteralFlag(c.authorizesRefund, false, 'confirmation.authorizesRefund', findings, VanDeliveryConfirmationErrorCode.FinancialAuthorityForbidden, 'P9.11 cannot authorize refunds.');
  checkLiteralFlag(c.postsFinancials, false, 'confirmation.postsFinancials', findings, VanDeliveryConfirmationErrorCode.FinancialAuthorityForbidden, 'P9.11 cannot post financials.');
  checkLiteralFlag(c.enablesWarehousePosting, false, 'confirmation.enablesWarehousePosting', findings, VanDeliveryConfirmationErrorCode.StockAuthorityForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(c.providesConcurrencySafety, false, 'confirmation.providesConcurrencySafety', findings, VanDeliveryConfirmationErrorCode.NonClaimBoundaryViolation, 'Pure contract provides no concurrency safety.');

  const blocking = findings.filter((f) => f.severity === 'blocking');
  if (blocking.length === 0) {
    return buildResult('READY_FOR_P8_REVALIDATION');
  }
  const onlyMissing = blocking.every((f) => f.code === VanDeliveryConfirmationErrorCode.MissingMandatoryEvidence);
  return buildResult(onlyMissing ? 'INCOMPLETE' : 'BLOCKED');
}

// ---------------------------------------------------------------------------
// Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateDeliveryConfirmationTransition(
  raw: unknown,
  current: VanDeliveryConfirmationRecord,
  ctx: DeliveryConfirmationValidationContext,
): VanDeliveryConfirmationResult<TransitionDeliveryConfirmationRequest> {
  const findings: VanDeliveryConfirmationFinding[] = [];
  if (!scanHostileInput(raw, 'transitionDeliveryConfirmation', findings)) {
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== VAN_DELIVERY_CONFIRMATION_VERSION) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.MalformedInput, 'blocking', 'transitionDeliveryConfirmation.contractVersion', `Expected "${VAN_DELIVERY_CONFIRMATION_VERSION}".`);
  }
  checkStrictId(r.operationId, 'transitionDeliveryConfirmation.operationId', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionDeliveryConfirmation.tenantId', findings);
  if (r.confirmationId !== current.confirmationId) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.ReferenceMismatch, 'blocking', 'transitionDeliveryConfirmation.confirmationId', 'confirmationId mismatch.');
  }
  if (typeof r.expectedVersion !== 'number' || r.expectedVersion !== current.version) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidVersion, 'blocking', 'transitionDeliveryConfirmation.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  checkStrictId(r.requestedByActorId, 'transitionDeliveryConfirmation.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'transitionDeliveryConfirmation.requestedByActorKind', findings);
  const roleOk = typeof r.requestedByRole === 'string' && ACTOR_ROLES.has(r.requestedByRole as DeliveryConfirmationActorRole);
  if (!roleOk) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidStatus, 'blocking', 'transitionDeliveryConfirmation.requestedByRole', 'Invalid role.');
  }
  checkIsoUtc(r.requestedAtUtc, 'transitionDeliveryConfirmation.requestedAtUtc', findings);

  if (DELIVERY_CONFIRMATION_TERMINAL_STATUSES.has(current.status)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.TerminalStateLocked, 'blocking', 'current.status', `Status "${current.status}" is terminal.`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  if (typeof r.targetStatus !== 'string' || !CONFIRMATION_STATUSES.has(r.targetStatus as VanDeliveryConfirmationStatus)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidStatus, 'blocking', 'transitionDeliveryConfirmation.targetStatus', 'Invalid targetStatus.');
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  const rule = DELIVERY_CONFIRMATION_TRANSITION_RULES.find(
    (x) => x.fromStatus === current.status && x.toStatus === r.targetStatus,
  );
  if (!rule) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidTransition, 'blocking', 'transitionDeliveryConfirmation.targetStatus', `Transition "${current.status}" -> "${r.targetStatus}" is not permitted.`);
    return Object.freeze({ ok: false, findings: Object.freeze(findings) });
  }
  if (roleOk && !rule.authorizedRoles.includes(r.requestedByRole as DeliveryConfirmationActorRole)) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidTransition, 'blocking', 'transitionDeliveryConfirmation.requestedByRole', `Role "${String(r.requestedByRole)}" cannot execute this transition.`);
  }
  const reason = checkText(r.reason, 'transitionDeliveryConfirmation.reason', findings, { nullable: true, minLen: 3 });
  if (rule.requiresReason && reason === null) {
    addFinding(findings, VanDeliveryConfirmationErrorCode.InvalidTransition, 'blocking', 'transitionDeliveryConfirmation.reason', `Transition to "${r.targetStatus}" requires a reason.`);
  }
  if (r.targetStatus === 'READY_FOR_P8_REVALIDATION') {
    const evalRes = evaluateVanDeliveryConfirmation(current, ctx);
    for (const bf of evalRes.blockingIssues) findings.push(bf);
  }
  if (findings.length === 0) {
    return Object.freeze({
      ok: true,
      value: raw as TransitionDeliveryConfirmationRequest,
      findings: Object.freeze([] as const),
    });
  }
  return Object.freeze({ ok: false, findings: Object.freeze(findings) });
}
