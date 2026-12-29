/**
 * P9.09 — Pure, Fail-Closed Mobile Van Sales Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vanMobileSalesContracts.ts`:
 * - Hostile-input scanner (`Reflect.ownKeys`, `FORBIDDEN_PROTOTYPE_KEYS`, accessors,
 *   symbols, circular refs, depth/node caps, client bypass keys).
 * - Strict tenant isolation across session, readiness, route, visit, customer,
 *   eligibility, pricing, scheme, credit, cart lines, and offline proposals.
 * - Reuses P3.7.2-C2 `CAPACITY_DIMENSION_TO_UNIT_DIMENSION`, P9.02
 *   `isValidIsoUtcTimestamp`, and P9.03 `validateDriverAssignmentRef` /
 *   `validateSalesmanAssignmentRef`.
 * - Pure UTC epoch-seconds math for quotation/credit/scheme staleness & expiry
 *   (zero `Date.now` / `new Date`).
 * - Exact `BigInt` scaled quantity and integer paisa checks (zero float arithmetic).
 * - Offline operations remain untrusted proposals with strict dependency checks.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { UnitDimension } from './catalogueTaxonomy.ts';
import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import type { CustomerVisitRecord, OfflineSyncState } from './customerVisitContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { PreTripReadinessAssessment } from './preTripReadinessContracts.ts';
import type { ManagedRouteRecord } from './routeTerritoryContracts.ts';
import type { CreditDecisionOutcome } from './salesCreditEngine.ts';
import { ActorKind, type TenantId } from './security.ts';
import {
  CAPACITY_DIMENSION_TO_UNIT_DIMENSION,
  type CapacityDimension,
} from './vanLoadPlanningContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  validateDriverAssignmentRef,
  validateSalesmanAssignmentRef,
  type FleetValidationContext,
} from './vehicleFleetValidators.ts';
import {
  CUSTOMER_INTERACTION_TERMINAL_STATUSES,
  MAX_MOBILE_SALES_CART_LINES,
  MAX_MOBILE_SALES_DEPS,
  MAX_MOBILE_SALES_REASON_LENGTH,
  MAX_MOBILE_SALES_REJECTION_REASONS,
  MAX_MOBILE_SALES_SCHEMES_PER_LINE,
  MAX_QUOTE_AGE_MINUTES_CAP,
  MOBILE_SALES_INTERACTION_TRANSITION_RULES,
  MOBILE_SALES_INTENT_TRANSITION_RULES,
  MOBILE_SALES_SESSION_TERMINAL_STATUSES,
  MOBILE_SALES_SESSION_TRANSITION_RULES,
  ORDER_INTENT_TERMINAL_STATUSES,
  VAN_MOBILE_SALES_CONTRACT_VERSION,
  VanMobileSalesErrorCode,
  type CustomerEligibilityStatus,
  type CustomerInteractionOutcome,
  type CustomerInteractionStatus,
  type CustomerSalesInteraction,
  type LineValidationStatus,
  type MobileSalesActorCategory,
  type MobileSalesAuthorityAvailability,
  type MobileSalesIdempotencyRecord,
  type MobileSalesOrderIntent,
  type MobileSalesSession,
  type MobileSalesSessionStatus,
  type MobileSalesTransitionRequest,
  type MobileSalesTransitionRuleSpec,
  type OfflineMobileSalesOpKind,
  type OfflineMobileSalesOperation,
  type OfflineReconciliationOutcome,
  type OrderIntentStatus,
  type SchemeEligibilityStatus,
} from './vanMobileSalesContracts.ts';

// ---------------------------------------------------------------------------
// Public Result & Context Shapes
// ---------------------------------------------------------------------------

export interface VanMobileSalesFinding {
  readonly code: VanMobileSalesErrorCode;
  readonly path: string;
  readonly message: string;
}

export type VanMobileSalesValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanMobileSalesFinding[] };

export type VanMobileSalesIdempotencyOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay_match'; readonly existing: MobileSalesIdempotencyRecord }
  | { readonly kind: 'conflict'; readonly finding: VanMobileSalesFinding };

export interface MobileSalesValidationContext {
  readonly expectedTenantId: TenantId;
  readonly currentAsOfUtc: string;
  readonly maxQuoteAgeMinutes?: number;
  readonly allowSimulationPricing?: boolean;
  readonly allowSimulationCredit?: boolean;
  readonly knownProductIds?: ReadonlySet<string>;
  readonly knownUnitIds?: ReadonlySet<string>;
  readonly readinessAssessment?: PreTripReadinessAssessment;
  readonly requireReadinessContext?: boolean;
  readonly route?: ManagedRouteRecord;
  readonly requireRouteContext?: boolean;
  readonly session?: MobileSalesSession;
  readonly requireSessionContext?: boolean;
  readonly visit?: CustomerVisitRecord;
  readonly requireVisitContext?: boolean;
  readonly interaction?: CustomerSalesInteraction;
  readonly requireInteractionContext?: boolean;
  readonly knownPriorOperationIds?: ReadonlySet<string>;
  readonly priorIdempotencyRecords?: readonly MobileSalesIdempotencyRecord[];
  readonly requireAvailableAuthorities?: readonly (keyof MobileSalesAuthorityAvailability)[];
  readonly authorities?: Partial<MobileSalesAuthorityAvailability>;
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
  'createorder',
  'postorder',
  'authorizep6order',
  'authorizepricing',
  'authorizediscount',
  'authorizecredit',
  'allocatestock',
  'reservestock',
  'postpayment',
  'postfinancials',
  'enablewarehouseposting',
  'skipreadiness',
  'forceactive',
  'forcesubmit',
  'serververified',
  'trustedclient',
]);

const SESSION_STATUSES: ReadonlySet<MobileSalesSessionStatus> = new Set([
  'DRAFT',
  'READY_FOR_SALES',
  'ACTIVE',
  'PAUSED',
  'CLOSED',
  'CANCELLED',
]);

const INTERACTION_STATUSES: ReadonlySet<CustomerInteractionStatus> = new Set([
  'PLANNED',
  'OPEN',
  'COMPLETED',
  'NO_SALE',
  'DEFERRED',
  'CANCELLED',
]);

const INTERACTION_OUTCOMES: ReadonlySet<CustomerInteractionOutcome> = new Set([
  'ORDER_INTENT_CAPTURED',
  'NO_ORDER',
  'CUSTOMER_INELIGIBLE',
  'CREDIT_BLOCKED',
  'PRICING_UNAVAILABLE',
  'CUSTOMER_UNAVAILABLE',
  'OTHER',
]);

const INTENT_STATUSES: ReadonlySet<OrderIntentStatus> = new Set([
  'DRAFT',
  'VALIDATED_INTENT',
  'SUBMITTED_FOR_P6_REVIEW',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
]);

const ELIGIBILITY_STATUSES: ReadonlySet<CustomerEligibilityStatus> = new Set([
  'eligible',
  'ineligible',
  'hold',
  'unknown',
]);

const SCHEME_STATUSES: ReadonlySet<SchemeEligibilityStatus> = new Set([
  'eligible',
  'ineligible',
  'pending_policy',
  'unknown',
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

const LINE_VAL_STATUSES: ReadonlySet<LineValidationStatus> = new Set(['valid_intent', 'rejected']);

const UNIT_DIMENSIONS: ReadonlySet<UnitDimension> = new Set([
  'count',
  'mass',
  'volume',
  'length',
  'area',
] as unknown as UnitDimension[]);

const OFFLINE_OP_KINDS: ReadonlySet<OfflineMobileSalesOpKind> = new Set([
  'OPEN_SESSION',
  'START_INTERACTION',
  'ADD_CART_LINE',
  'UPDATE_CART_LINE',
  'SUBMIT_ORDER_INTENT',
  'CLOSE_INTERACTION',
  'CLOSE_SESSION',
]);

const OFFLINE_SYNC_STATES: ReadonlySet<OfflineSyncState> = new Set([
  'PENDING_SYNC',
  'UNDER_SERVER_REVALIDATION',
  'ACCEPTED_PROPOSAL',
  'CONFLICT_DETECTED',
  'REJECTED',
]);

const OFFLINE_OUTCOMES: ReadonlySet<OfflineReconciliationOutcome> = new Set([
  'ACCEPTED_PROPOSAL',
  'CONFLICT_DETECTED',
  'REJECTED',
]);

const ACTOR_CATEGORIES: ReadonlySet<MobileSalesActorCategory> = new Set([
  'salesman',
  'driver',
  'supervisor',
  'dispatcher',
  'fleet_manager',
]);

const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Date API, Zero Float Arithmetic)
// ---------------------------------------------------------------------------

function addFinding(
  findings: VanMobileSalesFinding[],
  code: VanMobileSalesErrorCode,
  path: string,
  message: string,
): void {
  findings.push({ code, path, message });
}

function finalize<T>(
  value: T,
  findings: VanMobileSalesFinding[],
): VanMobileSalesValidationResult<T> {
  if (findings.length === 0) {
    return Object.freeze({ ok: true, value, findings: Object.freeze([] as const) });
  }
  return Object.freeze({ ok: false, findings: Object.freeze(findings) });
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

/** Pure UTC ISO-8601 string -> integer epoch seconds (no Date API). */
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
  findings: VanMobileSalesFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, VanMobileSalesErrorCode.HostileInput, path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VanMobileSalesErrorCode.PayloadOversized, path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanMobileSalesErrorCode.PayloadOversized, path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VanMobileSalesErrorCode.HostileInput, path, 'Circular reference rejected.');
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
      addFinding(findings, VanMobileSalesErrorCode.HostileInput, path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, VanMobileSalesErrorCode.HostileInput, path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanMobileSalesErrorCode.HostileInput, `${path}.${key}`, `Forbidden prototype key "${key}".`);
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, VanMobileSalesErrorCode.ClientAuthClaimForbidden, `${path}.${key}`, `Client-controlled bypass key "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, VanMobileSalesErrorCode.HostileInput, `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: VanMobileSalesFinding[],
  nullable = false,
  code: VanMobileSalesErrorCode = VanMobileSalesErrorCode.InvalidIdentifier,
): string | null {
  if (value === null && nullable) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    CONTROL_CHAR_RE.test(value) ||
    !STRICT_ID_RE.test(value)
  ) {
    addFinding(findings, code, path, 'Expected strict non-empty ASCII identifier.');
    return null;
  }
  return value;
}

function checkTenantId(
  value: unknown,
  expectedTenantId: TenantId,
  path: string,
  findings: VanMobileSalesFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, VanMobileSalesErrorCode.CrossTenantReference, path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VanMobileSalesFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidTimestamp, path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkText(
  value: unknown,
  path: string,
  findings: VanMobileSalesFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_MOBILE_SALES_REASON_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, VanMobileSalesErrorCode.PayloadOversized, path, `Text exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, path, `Text must be at least ${minLen} chars.`);
    return null;
  }
  return value;
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: VanMobileSalesFinding[],
  code: VanMobileSalesErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, path, message);
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: VanMobileSalesFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, VanMobileSalesErrorCode.AiActorForbidden, path, 'AI agents cannot hold mobile sales authority (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, path, 'Invalid ActorKind.');
  }
}

function checkRequiredAuthorities(
  ctx: MobileSalesValidationContext,
  findings: VanMobileSalesFinding[],
): void {
  if (!ctx.requireAvailableAuthorities) return;
  for (const key of ctx.requireAvailableAuthorities) {
    const state = ctx.authorities?.[key] ?? 'unavailable';
    if (state !== 'available') {
      addFinding(
        findings,
        VanMobileSalesErrorCode.AuthorityUnavailable,
        `authorities.${key}`,
        `Required authority "${key}" is "${state}"; failing closed.`,
      );
    }
  }
}

function checkBigIntAmount(
  value: unknown,
  path: string,
  findings: VanMobileSalesFinding[],
  opts: { readonly strictlyPositive: boolean; readonly code: VanMobileSalesErrorCode },
): bigint | null {
  if (typeof value !== 'bigint') {
    addFinding(findings, opts.code, path, 'Expected exact BigInt value (never float).');
    return null;
  }
  if (opts.strictlyPositive ? value <= 0n : value < 0n) {
    addFinding(
      findings,
      opts.code,
      path,
      opts.strictlyPositive ? 'Value must be strictly > 0n.' : 'Value must be >= 0n.',
    );
    return null;
  }
  return value;
}

function checkQuoteWindow(
  capturedUtc: string | null,
  validUntilUtc: string | null,
  path: string,
  ctx: MobileSalesValidationContext,
  findings: VanMobileSalesFinding[],
): void {
  if (capturedUtc === null || validUntilUtc === null) return;
  if (compareIsoUtc(capturedUtc, validUntilUtc) >= 0) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidChronology, `${path}.validUntilUtc`, 'validUntilUtc must follow capturedAtUtc.');
    return;
  }
  if (!isValidIsoUtcTimestamp(ctx.currentAsOfUtc)) return;
  if (compareIsoUtc(ctx.currentAsOfUtc, validUntilUtc) > 0) {
    addFinding(findings, VanMobileSalesErrorCode.ExpiredQuotation, `${path}.validUntilUtc`, 'Referenced quotation/decision has expired.');
  }
  const ageSec = isoUtcToEpochSeconds(ctx.currentAsOfUtc) - isoUtcToEpochSeconds(capturedUtc);
  if (ageSec < 0) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidChronology, `${path}.capturedAtUtc`, 'Captured timestamp cannot be in the future.');
    return;
  }
  const maxAgeMin = ctx.maxQuoteAgeMinutes;
  if (maxAgeMin !== undefined) {
    if (!Number.isSafeInteger(maxAgeMin) || maxAgeMin < 1 || maxAgeMin > MAX_QUOTE_AGE_MINUTES_CAP) {
      addFinding(findings, VanMobileSalesErrorCode.MissingAuthorityContext, 'context.maxQuoteAgeMinutes', 'Invalid maxQuoteAgeMinutes.');
    } else if (ageSec > maxAgeMin * 60) {
      addFinding(findings, VanMobileSalesErrorCode.StaleQuotation, `${path}.capturedAtUtc`, `Reference exceeds maxQuoteAgeMinutes (${maxAgeMin}).`);
    }
  }
}

// ---------------------------------------------------------------------------
// Authority Availability & Idempotency Helpers
// ---------------------------------------------------------------------------

export function assertMobileSalesAuthorityAvailable(
  authority: keyof MobileSalesAuthorityAvailability,
  ctx: MobileSalesValidationContext,
): VanMobileSalesValidationResult<keyof MobileSalesAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: VanMobileSalesErrorCode.AuthorityUnavailable,
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

export function evaluateMobileSalesIdempotency(
  incoming: MobileSalesIdempotencyRecord,
  priorRecords: readonly MobileSalesIdempotencyRecord[],
): VanMobileSalesIdempotencyOutcome {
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
          ? VanMobileSalesErrorCode.IdempotencyPayloadConflict
          : VanMobileSalesErrorCode.DuplicateOperationId,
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
// 1. Mobile Sales Session Validator
// ---------------------------------------------------------------------------

export function validateMobileSalesSession(
  raw: unknown,
  ctx: MobileSalesValidationContext,
): VanMobileSalesValidationResult<MobileSalesSession> {
  const findings: VanMobileSalesFinding[] = [];
  if (!scanHostileInput(raw, 'session', findings)) {
    return finalize(raw as MobileSalesSession, findings);
  }
  checkRequiredAuthorities(ctx, findings);

  const s = raw as Record<string, unknown>;
  if (s.contractVersion !== VAN_MOBILE_SALES_CONTRACT_VERSION) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'session.contractVersion', `Expected "${VAN_MOBILE_SALES_CONTRACT_VERSION}".`);
  }
  checkStrictId(s.sessionId, 'session.sessionId', findings);
  checkTenantId(s.tenantId, ctx.expectedTenantId, 'session.tenantId', findings);
  const vanTripId = checkStrictId(s.vanTripId, 'session.vanTripId', findings);
  const vehicleRefId = checkStrictId(s.vehicleRefId, 'session.vehicleRefId', findings, false, VanMobileSalesErrorCode.InvalidVehicleReference);
  const territoryId = checkStrictId(s.territoryId, 'session.territoryId', findings, false, VanMobileSalesErrorCode.InvalidRouteReference);
  const routeVerId = checkStrictId(s.routeVersionId, 'session.routeVersionId', findings, false, VanMobileSalesErrorCode.InvalidRouteReference);

  const fleetCtx: FleetValidationContext = {
    expectedTenantId: ctx.expectedTenantId,
    currentAsOfDateIso: isValidIsoUtcTimestamp(ctx.currentAsOfUtc) ? ctx.currentAsOfUtc.slice(0, 10) : '2026-01-01',
    currentAsOfUtc: ctx.currentAsOfUtc,
  };
  const smRes = validateSalesmanAssignmentRef(s.salesmanRef, fleetCtx, vehicleRefId ?? undefined);
  if (!smRes.ok) {
    for (const f of smRes.findings) {
      addFinding(findings, VanMobileSalesErrorCode.InvalidPersonnelAssignment, f.path, f.message);
    }
  }
  if (s.driverRef !== null) {
    const drRes = validateDriverAssignmentRef(s.driverRef, fleetCtx, vehicleRefId ?? undefined);
    if (!drRes.ok) {
      for (const f of drRes.findings) {
        addFinding(findings, VanMobileSalesErrorCode.InvalidPersonnelAssignment, f.path, f.message);
      }
    }
  }

  // P9.08 readiness evidence (mandatory for READY_FOR_SALES / ACTIVE / PAUSED / CLOSED)
  const status = s.status;
  const requiresReady =
    status === 'READY_FOR_SALES' || status === 'ACTIVE' || status === 'PAUSED' || status === 'CLOSED';
  if (typeof status !== 'string' || !SESSION_STATUSES.has(status as MobileSalesSessionStatus)) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, 'session.status', 'Invalid session status.');
  }
  if (s.readinessRef === null) {
    if (requiresReady || ctx.requireReadinessContext) {
      addFinding(findings, VanMobileSalesErrorCode.MissingReadinessEvidence, 'session.readinessRef', 'P9.08 readiness assessment reference is required.');
    }
  } else if (!isPlainRecord(s.readinessRef)) {
    addFinding(findings, VanMobileSalesErrorCode.MissingReadinessEvidence, 'session.readinessRef', 'readinessRef must be a plain object.');
  } else {
    const rr = s.readinessRef;
    const refId = checkStrictId(rr.assessmentId, 'session.readinessRef.assessmentId', findings);
    checkTenantId(rr.tenantId, ctx.expectedTenantId, 'session.readinessRef.tenantId', findings);
    if (vanTripId && rr.vanTripId !== vanTripId) {
      addFinding(findings, VanMobileSalesErrorCode.ReadinessNotReady, 'session.readinessRef.vanTripId', 'Readiness reference vanTripId mismatch.');
    }
    checkIsoUtc(rr.assessedAtUtc, 'session.readinessRef.assessedAtUtc', findings);
    if (requiresReady && rr.status !== 'READY_ASSESSMENT') {
      addFinding(findings, VanMobileSalesErrorCode.ReadinessNotReady, 'session.readinessRef.status', `Readiness status "${String(rr.status)}" is not READY_ASSESSMENT.`);
    }
    checkLiteralFlag(rr.authorizesDispatch, false, 'session.readinessRef.authorizesDispatch', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'P9.08 readiness never authorizes dispatch.');
    if (ctx.requireReadinessContext && !ctx.readinessAssessment) {
      addFinding(findings, VanMobileSalesErrorCode.MissingReadinessEvidence, 'context.readinessAssessment', 'Supplied P9.08 readinessAssessment context is required.');
    } else if (ctx.readinessAssessment) {
      if (ctx.readinessAssessment.tenantId !== ctx.expectedTenantId) {
        addFinding(findings, VanMobileSalesErrorCode.CrossTenantReference, 'context.readinessAssessment.tenantId', 'Readiness context tenant mismatch.');
      }
      if (refId && ctx.readinessAssessment.assessmentId !== refId) {
        addFinding(findings, VanMobileSalesErrorCode.ReadinessNotReady, 'context.readinessAssessment.assessmentId', 'Readiness assessment ID mismatch.');
      }
      if (requiresReady && ctx.readinessAssessment.status !== 'READY_ASSESSMENT') {
        addFinding(findings, VanMobileSalesErrorCode.ReadinessNotReady, 'context.readinessAssessment.status', 'Context readiness assessment is not READY_ASSESSMENT.');
      }
    }
  }

  if (ctx.requireRouteContext && !ctx.route) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidRouteReference, 'context.route', 'Route context is required.');
  } else if (ctx.route) {
    if (ctx.route.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VanMobileSalesErrorCode.CrossTenantReference, 'context.route.tenantId', 'Route tenant mismatch.');
    }
    if ((routeVerId && ctx.route.routeVersionId !== routeVerId) || (territoryId && ctx.route.territoryId !== territoryId)) {
      addFinding(findings, VanMobileSalesErrorCode.InvalidRouteReference, 'session.routeVersionId', 'Route/territory mismatch with supplied route context.');
    }
    if (ctx.route.status !== 'active') {
      addFinding(findings, VanMobileSalesErrorCode.InvalidRouteReference, 'context.route.status', `Route status "${ctx.route.status}" is not active.`);
    }
  }

  const startedAt = checkIsoUtc(s.startedAtUtc, 'session.startedAtUtc', findings);
  const endedAt = checkIsoUtc(s.endedAtUtc, 'session.endedAtUtc', findings, true);
  if (startedAt !== null && endedAt !== null && compareIsoUtc(startedAt, endedAt) > 0) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidChronology, 'session.endedAtUtc', 'endedAtUtc cannot precede startedAtUtc.');
  }
  if (status === 'CLOSED' && endedAt === null) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidChronology, 'session.endedAtUtc', 'CLOSED session requires endedAtUtc.');
  }
  checkText(s.statusReason, 'session.statusReason', findings, { nullable: true, minLen: 3 });
  checkText(s.provenanceRef, 'session.provenanceRef', findings, { minLen: 2, maxLen: 128 });
  if (typeof s.version !== 'number' || !Number.isSafeInteger(s.version) || s.version < 1) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidVersion, 'session.version', 'Expected safe integer >= 1.');
  }

  checkLiteralFlag(s.authoritativeOrderCreated, false, 'session.authoritativeOrderCreated', findings, VanMobileSalesErrorCode.OrderAuthorityForbidden, 'Mobile sales session cannot create authoritative P6 orders.');
  checkLiteralFlag(s.authorizesDispatch, false, 'session.authorizesDispatch', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'Session does not authorize dispatch.');
  checkLiteralFlag(s.stockAllocatedOrReserved, false, 'session.stockAllocatedOrReserved', findings, VanMobileSalesErrorCode.StockAuthorityForbidden, 'Session cannot allocate or reserve stock.');
  checkLiteralFlag(s.paymentOrFinancialPosted, false, 'session.paymentOrFinancialPosted', findings, VanMobileSalesErrorCode.FinancialPostingForbidden, 'Session cannot post payments or financials.');
  checkLiteralFlag(s.providesConcurrencySafety, false, 'session.providesConcurrencySafety', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'Pure contract provides no concurrency safety.');

  return finalize(raw as MobileSalesSession, findings);
}

// ---------------------------------------------------------------------------
// 2. Customer Sales Interaction Validator
// ---------------------------------------------------------------------------

export function validateCustomerSalesInteraction(
  raw: unknown,
  ctx: MobileSalesValidationContext,
): VanMobileSalesValidationResult<CustomerSalesInteraction> {
  const findings: VanMobileSalesFinding[] = [];
  if (!scanHostileInput(raw, 'interaction', findings)) {
    return finalize(raw as CustomerSalesInteraction, findings);
  }
  checkRequiredAuthorities(ctx, findings);

  const it = raw as Record<string, unknown>;
  if (it.contractVersion !== VAN_MOBILE_SALES_CONTRACT_VERSION) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'interaction.contractVersion', `Expected "${VAN_MOBILE_SALES_CONTRACT_VERSION}".`);
  }
  checkStrictId(it.interactionId, 'interaction.interactionId', findings);
  checkTenantId(it.tenantId, ctx.expectedTenantId, 'interaction.tenantId', findings);
  const sessionId = checkStrictId(it.sessionId, 'interaction.sessionId', findings, false, VanMobileSalesErrorCode.SessionMismatch);
  const visitId = checkStrictId(it.visitId, 'interaction.visitId', findings, false, VanMobileSalesErrorCode.InvalidVisitReference);
  const routeVerId = checkStrictId(it.routeVersionId, 'interaction.routeVersionId', findings, false, VanMobileSalesErrorCode.InvalidRouteReference);
  const partyId = checkStrictId(it.partyId, 'interaction.partyId', findings, false, VanMobileSalesErrorCode.CustomerMismatch);
  const customerId = checkStrictId(it.customerId, 'interaction.customerId', findings, false, VanMobileSalesErrorCode.CustomerMismatch);
  const outletId = checkStrictId(it.outletId, 'interaction.outletId', findings, false, VanMobileSalesErrorCode.CustomerMismatch);

  if (it.customerVerificationState !== 'verified_p5_ref') {
    addFinding(findings, VanMobileSalesErrorCode.CustomerIdentityUnverified, 'interaction.customerVerificationState', 'Customer must carry verified_p5_ref.');
  }

  if (ctx.requireSessionContext && !ctx.session) {
    addFinding(findings, VanMobileSalesErrorCode.SessionMismatch, 'context.session', 'Session context is required.');
  } else if (ctx.session) {
    if (ctx.session.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VanMobileSalesErrorCode.CrossTenantReference, 'context.session.tenantId', 'Session tenant mismatch.');
    }
    if (sessionId && ctx.session.sessionId !== sessionId) {
      addFinding(findings, VanMobileSalesErrorCode.SessionMismatch, 'interaction.sessionId', 'Interaction sessionId does not match context session.');
    }
    if (routeVerId && ctx.session.routeVersionId !== routeVerId) {
      addFinding(findings, VanMobileSalesErrorCode.InvalidRouteReference, 'interaction.routeVersionId', 'Interaction routeVersionId mismatches session.');
    }
  }

  if (ctx.requireVisitContext && !ctx.visit) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidVisitReference, 'context.visit', 'P9.05 visit context is required.');
  } else if (ctx.visit) {
    if (ctx.visit.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VanMobileSalesErrorCode.CrossTenantReference, 'context.visit.tenantId', 'Visit tenant mismatch.');
    }
    if (visitId && ctx.visit.visitId !== visitId) {
      addFinding(findings, VanMobileSalesErrorCode.InvalidVisitReference, 'interaction.visitId', 'Visit ID mismatch.');
    }
    if (partyId && ctx.visit.partyId !== partyId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'interaction.partyId', 'partyId mismatches P9.05 visit.');
    }
    if (customerId && ctx.visit.customerId !== customerId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'interaction.customerId', 'customerId mismatches P9.05 visit.');
    }
    if (outletId && ctx.visit.outletId !== outletId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'interaction.outletId', 'outletId mismatches P9.05 visit.');
    }
    if (routeVerId && ctx.visit.routeVersionId !== routeVerId) {
      addFinding(findings, VanMobileSalesErrorCode.InvalidRouteReference, 'interaction.routeVersionId', 'routeVersionId mismatches P9.05 visit.');
    }
  }

  if (it.eligibilityRef === null) {
    addFinding(findings, VanMobileSalesErrorCode.CustomerIneligible, 'interaction.eligibilityRef', 'Customer eligibility reference is required.');
  } else if (!isPlainRecord(it.eligibilityRef)) {
    addFinding(findings, VanMobileSalesErrorCode.CustomerIneligible, 'interaction.eligibilityRef', 'eligibilityRef must be a plain object.');
  } else {
    const er = it.eligibilityRef;
    checkStrictId(er.eligibilityRefId, 'interaction.eligibilityRef.eligibilityRefId', findings);
    checkTenantId(er.tenantId, ctx.expectedTenantId, 'interaction.eligibilityRef.tenantId', findings);
    if (partyId && er.partyId !== partyId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'interaction.eligibilityRef.partyId', 'Eligibility partyId mismatch.');
    }
    if (customerId && er.customerId !== customerId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'interaction.eligibilityRef.customerId', 'Eligibility customerId mismatch.');
    }
    if (outletId && er.outletId !== outletId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'interaction.eligibilityRef.outletId', 'Eligibility outletId mismatch.');
    }
    if (typeof er.status !== 'string' || !ELIGIBILITY_STATUSES.has(er.status as CustomerEligibilityStatus)) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerIneligible, 'interaction.eligibilityRef.status', 'Invalid eligibility status.');
    } else if (er.status !== 'eligible' && it.outcome === 'ORDER_INTENT_CAPTURED') {
      addFinding(findings, VanMobileSalesErrorCode.CustomerIneligible, 'interaction.eligibilityRef.status', `Customer eligibility "${er.status}" blocks order intent.`);
    }
    if (er.authoritySource !== 'P5_P6_Reference') {
      addFinding(findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'interaction.eligibilityRef.authoritySource', 'Expected P5_P6_Reference.');
    }
    const eCap = checkIsoUtc(er.assessedAtUtc, 'interaction.eligibilityRef.assessedAtUtc', findings);
    const eExp = checkIsoUtc(er.validUntilUtc, 'interaction.eligibilityRef.validUntilUtc', findings);
    checkQuoteWindow(eCap, eExp, 'interaction.eligibilityRef', ctx, findings);
    checkLiteralFlag(er.isAuthoritativeDecision, false, 'interaction.eligibilityRef.isAuthoritativeDecision', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'P9.09 eligibility ref is not an authoritative P5/P6 decision.');
  }

  if (typeof it.status !== 'string' || !INTERACTION_STATUSES.has(it.status as CustomerInteractionStatus)) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, 'interaction.status', 'Invalid interaction status.');
  }
  if (it.outcome !== null && (typeof it.outcome !== 'string' || !INTERACTION_OUTCOMES.has(it.outcome as CustomerInteractionOutcome))) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, 'interaction.outcome', 'Invalid interaction outcome.');
  }
  const startedAt = checkIsoUtc(it.startedAtUtc, 'interaction.startedAtUtc', findings);
  const endedAt = checkIsoUtc(it.endedAtUtc, 'interaction.endedAtUtc', findings, true);
  if (startedAt !== null && endedAt !== null && compareIsoUtc(startedAt, endedAt) > 0) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidChronology, 'interaction.endedAtUtc', 'endedAtUtc cannot precede startedAtUtc.');
  }
  checkText(it.statusReason, 'interaction.statusReason', findings, { nullable: true, minLen: 3 });
  if (typeof it.version !== 'number' || !Number.isSafeInteger(it.version) || it.version < 1) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidVersion, 'interaction.version', 'Expected safe integer >= 1.');
  }

  checkLiteralFlag(it.authoritativeOrderCreated, false, 'interaction.authoritativeOrderCreated', findings, VanMobileSalesErrorCode.OrderAuthorityForbidden, 'Interaction cannot create authoritative P6 orders.');
  checkLiteralFlag(it.authorizesCommercialTerms, false, 'interaction.authorizesCommercialTerms', findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'Interaction cannot authorize commercial terms.');
  checkLiteralFlag(it.isLiveGpsBacked, false, 'interaction.isLiveGpsBacked', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'No live GPS exists in P9.09.');

  return finalize(raw as CustomerSalesInteraction, findings);
}

// ---------------------------------------------------------------------------
// 3. Mobile Sales Order Intent & Cart Validator
// ---------------------------------------------------------------------------

export function validateMobileSalesOrderIntent(
  raw: unknown,
  ctx: MobileSalesValidationContext,
): VanMobileSalesValidationResult<MobileSalesOrderIntent> {
  const findings: VanMobileSalesFinding[] = [];
  if (!scanHostileInput(raw, 'orderIntent', findings)) {
    return finalize(raw as MobileSalesOrderIntent, findings);
  }
  checkRequiredAuthorities(ctx, findings);

  const oi = raw as Record<string, unknown>;
  if (oi.contractVersion !== VAN_MOBILE_SALES_CONTRACT_VERSION) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'orderIntent.contractVersion', `Expected "${VAN_MOBILE_SALES_CONTRACT_VERSION}".`);
  }
  checkStrictId(oi.orderIntentId, 'orderIntent.orderIntentId', findings);
  checkStrictId(oi.cartId, 'orderIntent.cartId', findings);
  checkTenantId(oi.tenantId, ctx.expectedTenantId, 'orderIntent.tenantId', findings);
  const sessionId = checkStrictId(oi.sessionId, 'orderIntent.sessionId', findings, false, VanMobileSalesErrorCode.SessionMismatch);
  const interactionId = checkStrictId(oi.interactionId, 'orderIntent.interactionId', findings);
  const partyId = checkStrictId(oi.partyId, 'orderIntent.partyId', findings, false, VanMobileSalesErrorCode.CustomerMismatch);
  const customerId = checkStrictId(oi.customerId, 'orderIntent.customerId', findings, false, VanMobileSalesErrorCode.CustomerMismatch);
  const outletId = checkStrictId(oi.outletId, 'orderIntent.outletId', findings, false, VanMobileSalesErrorCode.CustomerMismatch);

  if (oi.saleMode !== 'cash' && oi.saleMode !== 'credit') {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'orderIntent.saleMode', 'saleMode must be "cash" or "credit".');
  }
  if (oi.currency !== SUPPORTED_COST_CURRENCY) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidCurrency, 'orderIntent.currency', `Only "${SUPPORTED_COST_CURRENCY}" is currently supported.`);
  }
  if (typeof oi.status !== 'string' || !INTENT_STATUSES.has(oi.status as OrderIntentStatus)) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, 'orderIntent.status', 'Invalid orderIntent status.');
  }
  const requiresCommercialRefs =
    oi.status === 'VALIDATED_INTENT' || oi.status === 'SUBMITTED_FOR_P6_REVIEW';

  if (ctx.requireSessionContext && !ctx.session) {
    addFinding(findings, VanMobileSalesErrorCode.SessionMismatch, 'context.session', 'Session context required.');
  } else if (ctx.session) {
    if (ctx.session.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VanMobileSalesErrorCode.CrossTenantReference, 'context.session.tenantId', 'Session tenant mismatch.');
    }
    if (sessionId && ctx.session.sessionId !== sessionId) {
      addFinding(findings, VanMobileSalesErrorCode.SessionMismatch, 'orderIntent.sessionId', 'sessionId mismatch.');
    }
  }

  if (ctx.requireInteractionContext && !ctx.interaction) {
    addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'context.interaction', 'Interaction context required.');
  } else if (ctx.interaction) {
    if (ctx.interaction.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VanMobileSalesErrorCode.CrossTenantReference, 'context.interaction.tenantId', 'Interaction tenant mismatch.');
    }
    if (interactionId && ctx.interaction.interactionId !== interactionId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'orderIntent.interactionId', 'interactionId mismatch.');
    }
    if (partyId && ctx.interaction.partyId !== partyId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'orderIntent.partyId', 'partyId mismatches interaction.');
    }
    if (customerId && ctx.interaction.customerId !== customerId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'orderIntent.customerId', 'customerId mismatches interaction.');
    }
    if (outletId && ctx.interaction.outletId !== outletId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'orderIntent.outletId', 'outletId mismatches interaction.');
    }
  }

  // Authoritative P6 order link MUST remain null in P9.09
  if (oi.linkedP6SalesOrderId !== null) {
    addFinding(findings, VanMobileSalesErrorCode.OrderAuthorityForbidden, 'orderIntent.linkedP6SalesOrderId', 'P9.09 order intent cannot carry a created P6 SalesOrderId.');
  }
  checkStrictId(oi.linkedVanSaleRequestId, 'orderIntent.linkedVanSaleRequestId', findings, true);

  // P6 Credit Decision Reference
  if (oi.creditRef === null) {
    if (oi.saleMode === 'credit' && requiresCommercialRefs) {
      addFinding(findings, VanMobileSalesErrorCode.InvalidCreditReference, 'orderIntent.creditRef', 'Credit sale intent requires a P6 credit decision reference.');
    }
  } else if (!isPlainRecord(oi.creditRef)) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidCreditReference, 'orderIntent.creditRef', 'creditRef must be a plain object.');
  } else {
    const cr = oi.creditRef;
    checkStrictId(cr.creditRefId, 'orderIntent.creditRef.creditRefId', findings, false, VanMobileSalesErrorCode.InvalidCreditReference);
    checkTenantId(cr.tenantId, ctx.expectedTenantId, 'orderIntent.creditRef.tenantId', findings);
    if (partyId && cr.partyId !== partyId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'orderIntent.creditRef.partyId', 'Credit ref partyId mismatch.');
    }
    if (customerId && cr.customerId !== customerId) {
      addFinding(findings, VanMobileSalesErrorCode.CustomerMismatch, 'orderIntent.creditRef.customerId', 'Credit ref customerId mismatch.');
    }
    if (cr.currency !== oi.currency) {
      addFinding(findings, VanMobileSalesErrorCode.InvalidCurrency, 'orderIntent.creditRef.currency', 'Credit ref currency mismatch.');
    }
    if (typeof cr.decisionOutcome !== 'string' || !CREDIT_OUTCOMES.has(cr.decisionOutcome as CreditDecisionOutcome)) {
      addFinding(findings, VanMobileSalesErrorCode.InvalidCreditReference, 'orderIntent.creditRef.decisionOutcome', 'Invalid CreditDecisionOutcome.');
    } else if (requiresCommercialRefs && oi.saleMode === 'credit') {
      const outcome = cr.decisionOutcome as CreditDecisionOutcome;
      if (!APPROVED_CREDIT_OUTCOMES.has(outcome)) {
        addFinding(findings, VanMobileSalesErrorCode.CreditBlocked, 'orderIntent.creditRef.decisionOutcome', `Credit outcome "${outcome}" blocks order intent.`);
      } else if (!ctx.allowSimulationCredit) {
        addFinding(findings, VanMobileSalesErrorCode.CreditBlocked, 'orderIntent.creditRef.decisionOutcome', 'Simulation credit approval cannot authorize live intent without explicit allowSimulationCredit.');
      }
    }
    checkBigIntAmount(cr.referencedExposurePaisa, 'orderIntent.creditRef.referencedExposurePaisa', findings, {
      strictlyPositive: false,
      code: VanMobileSalesErrorCode.InvalidCreditReference,
    });
    const cCap = checkIsoUtc(cr.capturedAtUtc, 'orderIntent.creditRef.capturedAtUtc', findings);
    const cExp = checkIsoUtc(cr.validUntilUtc, 'orderIntent.creditRef.validUntilUtc', findings);
    checkQuoteWindow(cCap, cExp, 'orderIntent.creditRef', ctx, findings);
    checkLiteralFlag(cr.authorizesCredit, false, 'orderIntent.creditRef.authorizesCredit', findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'P9.09 credit ref cannot authorize credit.');
  }

  // Cart Lines
  if (!Array.isArray(oi.lines)) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'orderIntent.lines', 'lines must be an array.');
  } else if (oi.lines.length === 0 && requiresCommercialRefs) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'orderIntent.lines', 'Validated/submitted order intent requires at least 1 line.');
  } else if (oi.lines.length > MAX_MOBILE_SALES_CART_LINES) {
    addFinding(findings, VanMobileSalesErrorCode.PayloadOversized, 'orderIntent.lines', `lines exceeds max (${MAX_MOBILE_SALES_CART_LINES}).`);
  } else {
    const seenLineIds = new Set<string>();
    const seenDupKeys = new Set<string>();
    for (let i = 0; i < oi.lines.length; i += 1) {
      const lp = `orderIntent.lines[${i}]`;
      const ln: unknown = oi.lines[i];
      if (!isPlainRecord(ln)) {
        addFinding(findings, VanMobileSalesErrorCode.MalformedInput, lp, 'Cart line must be a plain object.');
        continue;
      }
      const lineId = checkStrictId(ln.cartLineId, `${lp}.cartLineId`, findings);
      if (lineId !== null) {
        if (seenLineIds.has(lineId)) {
          addFinding(findings, VanMobileSalesErrorCode.DuplicateCartLine, `${lp}.cartLineId`, `Duplicate cartLineId "${lineId}".`);
        }
        seenLineIds.add(lineId);
      }
      checkTenantId(ln.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      const productId = checkStrictId(ln.productId, `${lp}.productId`, findings, false, VanMobileSalesErrorCode.InvalidProduct);
      if (productId !== null && ctx.knownProductIds && !ctx.knownProductIds.has(productId)) {
        addFinding(findings, VanMobileSalesErrorCode.InvalidProduct, `${lp}.productId`, `Unknown product "${productId}".`);
      }
      const unitId = checkStrictId(ln.unitId, `${lp}.unitId`, findings, false, VanMobileSalesErrorCode.InvalidUnitDimension);
      if (unitId !== null && ctx.knownUnitIds && !ctx.knownUnitIds.has(unitId)) {
        addFinding(findings, VanMobileSalesErrorCode.InvalidUnitDimension, `${lp}.unitId`, `Unknown unit "${unitId}".`);
      }
      const unitDimOk =
        typeof ln.unitDimension === 'string' && UNIT_DIMENSIONS.has(ln.unitDimension as UnitDimension);
      if (!unitDimOk) {
        addFinding(findings, VanMobileSalesErrorCode.InvalidUnitDimension, `${lp}.unitDimension`, 'Invalid UnitDimension.');
      } else if (ln.capacityDimension !== null) {
        const capDims = CAPACITY_DIMENSION_TO_UNIT_DIMENSION[ln.capacityDimension as CapacityDimension];
        if (!capDims || !capDims.includes(ln.unitDimension as UnitDimension)) {
          addFinding(findings, VanMobileSalesErrorCode.InvalidUnitDimension, `${lp}.capacityDimension`, 'UnitDimension incompatible with CapacityDimension.');
        }
      }

      checkBigIntAmount(ln.quantity, `${lp}.quantity`, findings, {
        strictlyPositive: true,
        code: VanMobileSalesErrorCode.InvalidQuantity,
      });

      // Canonical duplicate product+unit combination check
      const canonicalDupKey = productId !== null && unitId !== null ? `${productId}::${unitId}` : null;
      if (typeof ln.duplicateLineKey !== 'string' || ln.duplicateLineKey.length === 0) {
        addFinding(findings, VanMobileSalesErrorCode.DuplicateCartLine, `${lp}.duplicateLineKey`, 'duplicateLineKey is required.');
      } else if (canonicalDupKey !== null && ln.duplicateLineKey !== canonicalDupKey) {
        addFinding(findings, VanMobileSalesErrorCode.DuplicateCartLine, `${lp}.duplicateLineKey`, `Expected canonical key "${canonicalDupKey}".`);
      } else {
        if (seenDupKeys.has(ln.duplicateLineKey)) {
          addFinding(findings, VanMobileSalesErrorCode.DuplicateCartLine, `${lp}.duplicateLineKey`, `Duplicate product/unit cart line "${ln.duplicateLineKey}".`);
        }
        seenDupKeys.add(ln.duplicateLineKey);
      }

      if (typeof ln.lineValidationStatus !== 'string' || !LINE_VAL_STATUSES.has(ln.lineValidationStatus as LineValidationStatus)) {
        addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, `${lp}.lineValidationStatus`, 'Invalid lineValidationStatus.');
      }
      if (!Array.isArray(ln.rejectionReasons) || ln.rejectionReasons.length > MAX_MOBILE_SALES_REJECTION_REASONS) {
        addFinding(findings, VanMobileSalesErrorCode.MalformedInput, `${lp}.rejectionReasons`, 'Invalid rejectionReasons array.');
      }

      // P6 Pricing Quotation Reference
      if (ln.pricingRef === null) {
        if (requiresCommercialRefs) {
          addFinding(findings, VanMobileSalesErrorCode.MissingPricingReference, `${lp}.pricingRef`, 'P6 pricing quotation reference is required.');
        }
      } else if (!isPlainRecord(ln.pricingRef)) {
        addFinding(findings, VanMobileSalesErrorCode.MissingPricingReference, `${lp}.pricingRef`, 'pricingRef must be a plain object.');
      } else {
        const pr = ln.pricingRef;
        checkStrictId(pr.priceSnapshotId, `${lp}.pricingRef.priceSnapshotId`, findings, false, VanMobileSalesErrorCode.PricingMismatch);
        checkStrictId(pr.taxSnapshotId, `${lp}.pricingRef.taxSnapshotId`, findings, true, VanMobileSalesErrorCode.PricingMismatch);
        checkTenantId(pr.tenantId, ctx.expectedTenantId, `${lp}.pricingRef.tenantId`, findings);
        if (productId && pr.productId !== productId) {
          addFinding(findings, VanMobileSalesErrorCode.PricingMismatch, `${lp}.pricingRef.productId`, 'Pricing ref productId mismatch.');
        }
        if (unitId && pr.unitId !== unitId) {
          addFinding(findings, VanMobileSalesErrorCode.PricingMismatch, `${lp}.pricingRef.unitId`, 'Pricing ref unitId mismatch.');
        }
        if (unitDimOk && pr.unitDimension !== ln.unitDimension) {
          addFinding(findings, VanMobileSalesErrorCode.PricingMismatch, `${lp}.pricingRef.unitDimension`, 'Pricing ref unitDimension mismatch.');
        }
        if (pr.currency !== oi.currency) {
          addFinding(findings, VanMobileSalesErrorCode.InvalidCurrency, `${lp}.pricingRef.currency`, 'Pricing ref currency mismatch.');
        }
        checkBigIntAmount(pr.quotedUnitPricePaisa, `${lp}.pricingRef.quotedUnitPricePaisa`, findings, {
          strictlyPositive: false,
          code: VanMobileSalesErrorCode.PricingMismatch,
        });
        if (typeof pr.quoteDigestSha256 !== 'string' || !SHA256_HEX_RE.test(pr.quoteDigestSha256)) {
          addFinding(findings, VanMobileSalesErrorCode.PricingMismatch, `${lp}.pricingRef.quoteDigestSha256`, 'Expected lowercase 64-char SHA-256 hex digest.');
        }
        if (requiresCommercialRefs && pr.isPolicyRatified !== true && !ctx.allowSimulationPricing) {
          addFinding(findings, VanMobileSalesErrorCode.PricingMismatch, `${lp}.pricingRef.isPolicyRatified`, 'Unratified pricing quotation rejected.');
        }
        const pCap = checkIsoUtc(pr.capturedAtUtc, `${lp}.pricingRef.capturedAtUtc`, findings);
        const pExp = checkIsoUtc(pr.validUntilUtc, `${lp}.pricingRef.validUntilUtc`, findings);
        checkQuoteWindow(pCap, pExp, `${lp}.pricingRef`, ctx, findings);
        checkLiteralFlag(pr.authorizesPricing, false, `${lp}.pricingRef.authorizesPricing`, findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'P9.09 pricing ref cannot authorize pricing.');
      }

      // P6 Scheme / Discount Eligibility References
      if (!Array.isArray(ln.schemeRefs) || ln.schemeRefs.length > MAX_MOBILE_SALES_SCHEMES_PER_LINE) {
        addFinding(findings, VanMobileSalesErrorCode.InvalidSchemeReference, `${lp}.schemeRefs`, 'Invalid schemeRefs array.');
      } else {
        for (let j = 0; j < ln.schemeRefs.length; j += 1) {
          const sp = `${lp}.schemeRefs[${j}]`;
          const sr: unknown = ln.schemeRefs[j];
          if (!isPlainRecord(sr)) {
            addFinding(findings, VanMobileSalesErrorCode.InvalidSchemeReference, sp, 'Scheme ref must be a plain object.');
            continue;
          }
          checkStrictId(sr.schemeRefId, `${sp}.schemeRefId`, findings, false, VanMobileSalesErrorCode.InvalidSchemeReference);
          checkStrictId(sr.schemeRuleId, `${sp}.schemeRuleId`, findings, true, VanMobileSalesErrorCode.InvalidSchemeReference);
          checkStrictId(sr.schemeApplicationId, `${sp}.schemeApplicationId`, findings, true, VanMobileSalesErrorCode.InvalidSchemeReference);
          checkStrictId(sr.discountSnapshotId, `${sp}.discountSnapshotId`, findings, true, VanMobileSalesErrorCode.InvalidSchemeReference);
          if (sr.schemeRuleId === null && sr.schemeApplicationId === null && sr.discountSnapshotId === null) {
            addFinding(findings, VanMobileSalesErrorCode.InvalidSchemeReference, sp, 'Scheme ref must cite at least one P6 scheme/discount identifier.');
          }
          checkTenantId(sr.tenantId, ctx.expectedTenantId, `${sp}.tenantId`, findings);
          if (productId && sr.productId !== productId) {
            addFinding(findings, VanMobileSalesErrorCode.InvalidSchemeReference, `${sp}.productId`, 'Scheme ref productId mismatch.');
          }
          if (sr.currency !== oi.currency) {
            addFinding(findings, VanMobileSalesErrorCode.InvalidCurrency, `${sp}.currency`, 'Scheme ref currency mismatch.');
          }
          if (typeof sr.eligibilityStatus !== 'string' || !SCHEME_STATUSES.has(sr.eligibilityStatus as SchemeEligibilityStatus)) {
            addFinding(findings, VanMobileSalesErrorCode.InvalidSchemeReference, `${sp}.eligibilityStatus`, 'Invalid scheme eligibilityStatus.');
          } else if (requiresCommercialRefs && sr.eligibilityStatus !== 'eligible') {
            addFinding(findings, VanMobileSalesErrorCode.InvalidSchemeReference, `${sp}.eligibilityStatus`, `Scheme status "${sr.eligibilityStatus}" cannot apply.`);
          }
          checkBigIntAmount(sr.referencedDiscountPaisa, `${sp}.referencedDiscountPaisa`, findings, {
            strictlyPositive: false,
            code: VanMobileSalesErrorCode.InvalidSchemeReference,
          });
          const sCap = checkIsoUtc(sr.capturedAtUtc, `${sp}.capturedAtUtc`, findings);
          const sExp = checkIsoUtc(sr.validUntilUtc, `${sp}.validUntilUtc`, findings);
          checkQuoteWindow(sCap, sExp, sp, ctx, findings);
          checkLiteralFlag(sr.authorizesDiscount, false, `${sp}.authorizesDiscount`, findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'P9.09 scheme ref cannot authorize discounts.');
        }
      }
    }
  }

  if (!Array.isArray(oi.rejectionReasons) || oi.rejectionReasons.length > MAX_MOBILE_SALES_REJECTION_REASONS) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'orderIntent.rejectionReasons', 'Invalid rejectionReasons array.');
  }
  const cAt = checkIsoUtc(oi.createdAtUtc, 'orderIntent.createdAtUtc', findings);
  const uAt = checkIsoUtc(oi.updatedAtUtc, 'orderIntent.updatedAtUtc', findings);
  if (cAt !== null && uAt !== null && compareIsoUtc(cAt, uAt) > 0) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidChronology, 'orderIntent.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  if (typeof oi.version !== 'number' || !Number.isSafeInteger(oi.version) || oi.version < 1) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidVersion, 'orderIntent.version', 'Expected safe integer >= 1.');
  }

  checkLiteralFlag(oi.isAuthoritativeP6Order, false, 'orderIntent.isAuthoritativeP6Order', findings, VanMobileSalesErrorCode.OrderAuthorityForbidden, 'Order intent is NOT an authoritative P6 order.');
  checkLiteralFlag(oi.authoritativeOrderCreated, false, 'orderIntent.authoritativeOrderCreated', findings, VanMobileSalesErrorCode.OrderAuthorityForbidden, 'Order intent cannot create P6 orders.');
  checkLiteralFlag(oi.pricingAuthorized, false, 'orderIntent.pricingAuthorized', findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'Order intent cannot authorize pricing.');
  checkLiteralFlag(oi.discountAuthorized, false, 'orderIntent.discountAuthorized', findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'Order intent cannot authorize discounts.');
  checkLiteralFlag(oi.creditAuthorized, false, 'orderIntent.creditAuthorized', findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'Order intent cannot authorize credit.');
  checkLiteralFlag(oi.stockAllocatedOrReserved, false, 'orderIntent.stockAllocatedOrReserved', findings, VanMobileSalesErrorCode.StockAuthorityForbidden, 'Order intent cannot allocate or reserve stock.');
  checkLiteralFlag(oi.paymentOrFinancialPosted, false, 'orderIntent.paymentOrFinancialPosted', findings, VanMobileSalesErrorCode.FinancialPostingForbidden, 'Order intent cannot post payments or financials.');
  checkLiteralFlag(oi.enablesWarehousePosting, false, 'orderIntent.enablesWarehousePosting', findings, VanMobileSalesErrorCode.StockAuthorityForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(oi.providesConcurrencySafety, false, 'orderIntent.providesConcurrencySafety', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'Pure contract provides no concurrency safety.');

  return finalize(raw as MobileSalesOrderIntent, findings);
}

// ---------------------------------------------------------------------------
// 4. Untrusted Offline Mobile Sales Operation Validator
// ---------------------------------------------------------------------------

export function validateOfflineMobileSalesOperation(
  raw: unknown,
  ctx: MobileSalesValidationContext,
): VanMobileSalesValidationResult<OfflineMobileSalesOperation> {
  const findings: VanMobileSalesFinding[] = [];
  if (!scanHostileInput(raw, 'offlineOp', findings)) {
    return finalize(raw as OfflineMobileSalesOperation, findings);
  }
  const op = raw as Record<string, unknown>;
  if (op.contractVersion !== VAN_MOBILE_SALES_CONTRACT_VERSION) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'offlineOp.contractVersion', `Expected "${VAN_MOBILE_SALES_CONTRACT_VERSION}".`);
  }
  checkStrictId(op.clientOperationId, 'offlineOp.clientOperationId', findings);
  const opId = checkStrictId(op.operationId, 'offlineOp.operationId', findings);
  const idemKey = checkStrictId(op.idempotencyKey, 'offlineOp.idempotencyKey', findings);
  const digest = typeof op.requestDigestSha256 === 'string' && SHA256_HEX_RE.test(op.requestDigestSha256) ? op.requestDigestSha256 : null;
  if (digest === null) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'offlineOp.requestDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
  }
  if (opId !== null && idemKey !== null && digest !== null && ctx.priorIdempotencyRecords && ctx.priorIdempotencyRecords.length > 0) {
    const idOut = evaluateMobileSalesIdempotency(
      {
        tenantId: ctx.expectedTenantId,
        operationId: opId as MobileSalesIdempotencyRecord['operationId'],
        idempotencyKey: idemKey,
        requestDigestSha256: digest,
      },
      ctx.priorIdempotencyRecords,
    );
    if (idOut.kind === 'conflict') findings.push(idOut.finding);
  }

  checkTenantId(op.tenantId, ctx.expectedTenantId, 'offlineOp.tenantId', findings);
  checkStrictId(op.sessionId, 'offlineOp.sessionId', findings, false, VanMobileSalesErrorCode.SessionMismatch);
  checkStrictId(op.deviceId, 'offlineOp.deviceId', findings);
  const localUtc = checkIsoUtc(op.localTimestampUtc, 'offlineOp.localTimestampUtc', findings);
  if (localUtc !== null && isValidIsoUtcTimestamp(ctx.currentAsOfUtc) && compareIsoUtc(localUtc, ctx.currentAsOfUtc) > 0) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidChronology, 'offlineOp.localTimestampUtc', 'Device local timestamp cannot be in the future.');
  }

  if (!Array.isArray(op.dependsOnOperationIds) || op.dependsOnOperationIds.length > MAX_MOBILE_SALES_DEPS) {
    addFinding(findings, VanMobileSalesErrorCode.OfflineDependencyViolation, 'offlineOp.dependsOnOperationIds', 'Invalid dependsOnOperationIds array.');
  } else {
    const seenDeps = new Set<string>();
    for (let i = 0; i < op.dependsOnOperationIds.length; i += 1) {
      const dep = checkStrictId(op.dependsOnOperationIds[i], `offlineOp.dependsOnOperationIds[${i}]`, findings, false, VanMobileSalesErrorCode.OfflineDependencyViolation);
      if (dep === null) continue;
      if (opId !== null && dep === opId) {
        addFinding(findings, VanMobileSalesErrorCode.OfflineDependencyViolation, `offlineOp.dependsOnOperationIds[${i}]`, 'Operation cannot depend on itself.');
      }
      if (seenDeps.has(dep)) {
        addFinding(findings, VanMobileSalesErrorCode.OfflineDependencyViolation, `offlineOp.dependsOnOperationIds[${i}]`, `Duplicate dependency "${dep}".`);
      }
      seenDeps.add(dep);
      if (ctx.knownPriorOperationIds && !ctx.knownPriorOperationIds.has(dep)) {
        addFinding(findings, VanMobileSalesErrorCode.OfflineDependencyViolation, `offlineOp.dependsOnOperationIds[${i}]`, `Missing dependency operation "${dep}".`);
      }
    }
  }

  if (typeof op.operationKind !== 'string' || !OFFLINE_OP_KINDS.has(op.operationKind as OfflineMobileSalesOpKind)) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'offlineOp.operationKind', 'Invalid offline operationKind.');
  }
  if (typeof op.syncState !== 'string' || !OFFLINE_SYNC_STATES.has(op.syncState as OfflineSyncState)) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, 'offlineOp.syncState', 'Invalid syncState.');
  }
  checkStrictId(op.proposedByActorId, 'offlineOp.proposedByActorId', findings);
  checkNonAiActorKind(op.proposedByActorKind, 'offlineOp.proposedByActorKind', findings);
  if (op.reconciliationOutcome !== null && (typeof op.reconciliationOutcome !== 'string' || !OFFLINE_OUTCOMES.has(op.reconciliationOutcome as OfflineReconciliationOutcome))) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, 'offlineOp.reconciliationOutcome', 'Invalid reconciliationOutcome.');
  }
  if (!Array.isArray(op.rejectionReasons) || op.rejectionReasons.length > MAX_MOBILE_SALES_REJECTION_REASONS) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, 'offlineOp.rejectionReasons', 'Invalid rejectionReasons array.');
  }

  checkLiteralFlag(op.serverRevalidationRequired, true, 'offlineOp.serverRevalidationRequired', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'Offline operations always require server revalidation.');
  checkLiteralFlag(op.untrustedProposal, true, 'offlineOp.untrustedProposal', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'Offline operations remain untrusted proposals.');
  checkLiteralFlag(op.authorizesOrder, false, 'offlineOp.authorizesOrder', findings, VanMobileSalesErrorCode.OrderAuthorityForbidden, 'Offline proposal cannot authorize orders.');
  checkLiteralFlag(op.authorizesPricing, false, 'offlineOp.authorizesPricing', findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'Offline proposal cannot authorize pricing.');
  checkLiteralFlag(op.authorizesDiscount, false, 'offlineOp.authorizesDiscount', findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'Offline proposal cannot authorize discounts.');
  checkLiteralFlag(op.authorizesCredit, false, 'offlineOp.authorizesCredit', findings, VanMobileSalesErrorCode.CommercialAuthorityForbidden, 'Offline proposal cannot authorize credit.');
  checkLiteralFlag(op.allocatesStock, false, 'offlineOp.allocatesStock', findings, VanMobileSalesErrorCode.StockAuthorityForbidden, 'Offline proposal cannot allocate stock.');
  checkLiteralFlag(op.postsFinancials, false, 'offlineOp.postsFinancials', findings, VanMobileSalesErrorCode.FinancialPostingForbidden, 'Offline proposal cannot post financials.');
  checkLiteralFlag(op.durableOfflineQueueAvailable, false, 'offlineOp.durableOfflineQueueAvailable', findings, VanMobileSalesErrorCode.NonClaimBoundaryViolation, 'No durable offline queue exists in P9.09.');

  return finalize(raw as OfflineMobileSalesOperation, findings);
}

// ---------------------------------------------------------------------------
// 5. Generic Lifecycle Transition Validators
// ---------------------------------------------------------------------------

function validateTransition<TStatus extends string>(
  raw: unknown,
  currentEntityId: string,
  currentStatus: TStatus,
  currentVersion: number,
  terminalSet: ReadonlySet<TStatus>,
  rules: readonly MobileSalesTransitionRuleSpec<TStatus>[],
  validStatuses: ReadonlySet<TStatus>,
  ctx: MobileSalesValidationContext,
  rootName: string,
): VanMobileSalesValidationResult<MobileSalesTransitionRequest<TStatus>> {
  const findings: VanMobileSalesFinding[] = [];
  if (!scanHostileInput(raw, rootName, findings)) {
    return finalize(raw as MobileSalesTransitionRequest<TStatus>, findings);
  }
  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== VAN_MOBILE_SALES_CONTRACT_VERSION) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, `${rootName}.contractVersion`, `Expected "${VAN_MOBILE_SALES_CONTRACT_VERSION}".`);
  }
  const opId = checkStrictId(r.operationId, `${rootName}.operationId`, findings);
  const idemKey = checkStrictId(r.idempotencyKey, `${rootName}.idempotencyKey`, findings);
  const digest = typeof r.requestDigestSha256 === 'string' && SHA256_HEX_RE.test(r.requestDigestSha256) ? r.requestDigestSha256 : null;
  if (digest === null) {
    addFinding(findings, VanMobileSalesErrorCode.MalformedInput, `${rootName}.requestDigestSha256`, 'Expected lowercase 64-char SHA-256 hex digest.');
  }
  if (opId !== null && idemKey !== null && digest !== null && ctx.priorIdempotencyRecords && ctx.priorIdempotencyRecords.length > 0) {
    const idOut = evaluateMobileSalesIdempotency(
      {
        tenantId: ctx.expectedTenantId,
        operationId: opId as MobileSalesIdempotencyRecord['operationId'],
        idempotencyKey: idemKey,
        requestDigestSha256: digest,
      },
      ctx.priorIdempotencyRecords,
    );
    if (idOut.kind === 'conflict') findings.push(idOut.finding);
  }
  checkTenantId(r.tenantId, ctx.expectedTenantId, `${rootName}.tenantId`, findings);
  if (r.targetEntityId !== currentEntityId) {
    addFinding(findings, VanMobileSalesErrorCode.ImmutableFieldViolation, `${rootName}.targetEntityId`, 'targetEntityId mismatch.');
  }
  if (typeof r.expectedVersion !== 'number' || r.expectedVersion !== currentVersion) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidVersion, `${rootName}.expectedVersion`, `Stale version: expected ${currentVersion}.`);
  }
  checkStrictId(r.requestedByActorId, `${rootName}.requestedByActorId`, findings);
  checkNonAiActorKind(r.requestedByActorKind, `${rootName}.requestedByActorKind`, findings);
  const catOk = typeof r.requestedByActorCategory === 'string' && ACTOR_CATEGORIES.has(r.requestedByActorCategory as MobileSalesActorCategory);
  if (!catOk) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, `${rootName}.requestedByActorCategory`, 'Invalid actor category.');
  }
  checkIsoUtc(r.requestedAtUtc, `${rootName}.requestedAtUtc`, findings);

  if (terminalSet.has(currentStatus)) {
    addFinding(findings, VanMobileSalesErrorCode.TerminalStateLocked, `${rootName}.currentStatus`, `Status "${currentStatus}" is terminal.`);
    return finalize(raw as MobileSalesTransitionRequest<TStatus>, findings);
  }
  if (typeof r.targetStatus !== 'string' || !validStatuses.has(r.targetStatus as TStatus)) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidStatus, `${rootName}.targetStatus`, 'Invalid targetStatus.');
    return finalize(raw as MobileSalesTransitionRequest<TStatus>, findings);
  }
  const rule = rules.find((x) => x.fromStatus === currentStatus && x.toStatus === r.targetStatus);
  if (!rule) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidTransition, `${rootName}.targetStatus`, `Transition "${currentStatus}" -> "${r.targetStatus}" is not permitted.`);
    return finalize(raw as MobileSalesTransitionRequest<TStatus>, findings);
  }
  if (catOk && !rule.authorizedActorCategories.includes(r.requestedByActorCategory as MobileSalesActorCategory)) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidTransition, `${rootName}.requestedByActorCategory`, `Actor category "${String(r.requestedByActorCategory)}" cannot execute this transition.`);
  }
  const reason = checkText(r.reason, `${rootName}.reason`, findings, { nullable: true, minLen: 3 });
  if (rule.requiresReason && reason === null) {
    addFinding(findings, VanMobileSalesErrorCode.InvalidTransition, `${rootName}.reason`, `Transition to "${r.targetStatus}" requires a reason.`);
  }
  return finalize(raw as MobileSalesTransitionRequest<TStatus>, findings);
}

export function validateSessionTransition(
  raw: unknown,
  current: MobileSalesSession,
  ctx: MobileSalesValidationContext,
): VanMobileSalesValidationResult<MobileSalesTransitionRequest<MobileSalesSessionStatus>> {
  return validateTransition(
    raw,
    current.sessionId,
    current.status,
    current.version,
    MOBILE_SALES_SESSION_TERMINAL_STATUSES,
    MOBILE_SALES_SESSION_TRANSITION_RULES,
    SESSION_STATUSES,
    ctx,
    'transitionSession',
  );
}

export function validateInteractionTransition(
  raw: unknown,
  current: CustomerSalesInteraction,
  ctx: MobileSalesValidationContext,
): VanMobileSalesValidationResult<MobileSalesTransitionRequest<CustomerInteractionStatus>> {
  return validateTransition(
    raw,
    current.interactionId,
    current.status,
    current.version,
    CUSTOMER_INTERACTION_TERMINAL_STATUSES,
    MOBILE_SALES_INTERACTION_TRANSITION_RULES,
    INTERACTION_STATUSES,
    ctx,
    'transitionInteraction',
  );
}

export function validateOrderIntentTransition(
  raw: unknown,
  current: MobileSalesOrderIntent,
  ctx: MobileSalesValidationContext,
): VanMobileSalesValidationResult<MobileSalesTransitionRequest<OrderIntentStatus>> {
  const res = validateTransition(
    raw,
    current.orderIntentId,
    current.status,
    current.version,
    ORDER_INTENT_TERMINAL_STATUSES,
    MOBILE_SALES_INTENT_TRANSITION_RULES,
    INTENT_STATUSES,
    ctx,
    'transitionOrderIntent',
  );
  if (!res.ok) return res;
  if (res.value.targetStatus === 'VALIDATED_INTENT' || res.value.targetStatus === 'SUBMITTED_FOR_P6_REVIEW') {
    const check = validateMobileSalesOrderIntent({ ...current, status: res.value.targetStatus }, ctx);
    if (!check.ok) {
      return Object.freeze({ ok: false, findings: check.findings });
    }
  }
  return res;
}
