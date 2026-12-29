/**
 * P9.05 — Pure, Fail-Closed Customer Visit Management Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/customerVisitContracts.ts`:
 * - Hostile-input scanner (`Reflect.ownKeys`, `FORBIDDEN_PROTOTYPE_KEYS`, accessors,
 *   symbols, circular refs, depth/node caps, client-auth/bypass keys).
 * - Strict tenant isolation across visit records, customers, routes, stops,
 *   assignments, evidence artifacts, and offline operation envelopes.
 * - Reuses P9.02 date/timestamp validators, P9.03 identity validators
 *   (`validateDriverAssignmentRef`, `validateSalesmanAssignmentRef`), and P9.04
 *   route/stop types (`ManagedRouteRecord`, `RouteStopDefinition`).
 * - Complete lifecycle transition validation (`PLANNED` .. `CANCELLED`) with
 *   terminal-state locks, completion outcome evidence rules, reschedule window
 *   checks, and `NO_AI` / actor-category enforcement.
 * - Strict offline untrusted-proposal validation (cannot authorize identity,
 *   attendance, sales, stock, or financial actions; detects replay/conflicts).
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, or `new Function`.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type {
  CustomerRefVerificationState,
  ManagedRouteRecord,
  PlannedVisitWindow,
} from './routeTerritoryContracts.ts';
import { ActorKind, type TenantId } from './security.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import type { FleetActorCategory } from './vehicleFleetContracts.ts';
import {
  validateDriverAssignmentRef,
  validateSalesmanAssignmentRef,
  type FleetValidationContext,
} from './vehicleFleetValidators.ts';
import {
  CUSTOMER_VISIT_CONTRACT_VERSION,
  CUSTOMER_VISIT_TRANSITION_RULES,
  CustomerVisitErrorCode,
  MAX_VISIT_EVIDENCE_ITEMS,
  MAX_VISIT_FOLLOW_UPS,
  MAX_VISIT_PRODUCT_INTERESTS,
  MAX_VISIT_REASON_LENGTH,
  MAX_VISIT_SUMMARY_LENGTH,
  MAX_VISIT_TEXT_LENGTH,
  MINUTES_PER_UTC_DAY,
  VISIT_TERMINAL_STATUSES,
  type CreateCustomerVisitRequest,
  type CustomerVisitAuthorityAvailability,
  type CustomerVisitIdempotencyRecord,
  type CustomerVisitRecord,
  type OfflineSyncState,
  type OfflineVisitAction,
  type OfflineVisitOperationEnvelope,
  type OfflineVisitOutcomeResult,
  type TransitionCustomerVisitRequest,
  type VisitEvidenceCaptureMethod,
  type VisitExecutionEvidence,
  type VisitLifecycleStatus,
  type VisitOutcomeCode,
  type VisitPriority,
  type VisitPurpose,
  type VisitTransitionRuleSpec,
} from './customerVisitContracts.ts';

// ---------------------------------------------------------------------------
// Public Result & Validation Context Shapes
// ---------------------------------------------------------------------------

export interface CustomerVisitFinding {
  readonly code: CustomerVisitErrorCode;
  readonly path: string;
  readonly message: string;
}

export type CustomerVisitValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly CustomerVisitFinding[] };

export type CustomerVisitIdempotencyOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay_match'; readonly existing: CustomerVisitIdempotencyRecord }
  | { readonly kind: 'conflict'; readonly finding: CustomerVisitFinding };

export interface CustomerVisitValidationContext {
  readonly expectedTenantId: TenantId;
  readonly currentAsOfDateIso?: string;
  readonly currentAsOfUtc?: string;
  readonly route?: ManagedRouteRecord;
  readonly requireRouteContext?: boolean;
  readonly existingVisits?: readonly CustomerVisitRecord[];
  readonly priorOperationIds?: ReadonlySet<string>;
  readonly priorClientOperationIds?: ReadonlySet<string>;
  readonly priorIdempotencyRecords?: readonly CustomerVisitIdempotencyRecord[];
  readonly requireAvailableAuthorities?: readonly (keyof CustomerVisitAuthorityAvailability)[];
  readonly authorities?: Partial<CustomerVisitAuthorityAvailability>;
}

// ---------------------------------------------------------------------------
// Constants & Closed Sets
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 10_000;

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'forcecomplete',
  'forcecancel',
  'isauthorized',
  'serververified',
  'trustedclient',
  'markorderplaced',
  'authorizesale',
  'posttoledger',
  'enablewarehouseposting',
]);

const VISIT_STATUSES: ReadonlySet<VisitLifecycleStatus> = new Set([
  'PLANNED',
  'ASSIGNED',
  'IN_PROGRESS',
  'COMPLETED',
  'MISSED',
  'SKIPPED',
  'RESCHEDULED',
  'CANCELLED',
]);
const VISIT_PRIORITIES: ReadonlySet<VisitPriority> = new Set(['low', 'normal', 'high', 'urgent']);
const VISIT_PURPOSES: ReadonlySet<VisitPurpose> = new Set([
  'sales_order',
  'delivery_followup',
  'collection_followup',
  'merchandising',
  'relationship_check',
  'return_intake',
  'other',
]);
const OUTCOME_CODES: ReadonlySet<VisitOutcomeCode> = new Set([
  'ORDER_PLACED',
  'NO_ORDER',
  'CUSTOMER_UNAVAILABLE',
  'CUSTOMER_REFUSED',
  'SHOP_CLOSED',
  'CREDIT_OR_COMMERCIAL_ISSUE',
  'RESCHEDULED',
  'OTHER',
]);
const CAPTURE_METHODS: ReadonlySet<VisitEvidenceCaptureMethod> = new Set([
  'manual_entry',
  'device_camera_unverified',
  'client_location_unverified',
  'paper_scan_unverified',
]);
const CUSTOMER_VERIF_STATES: ReadonlySet<CustomerRefVerificationState> = new Set([
  'verified_p5_ref',
  'unverified',
  'unavailable',
]);
const OFFLINE_SYNC_STATES: ReadonlySet<OfflineSyncState> = new Set([
  'PENDING_SYNC',
  'UNDER_SERVER_REVALIDATION',
  'ACCEPTED_PROPOSAL',
  'CONFLICT_DETECTED',
  'REJECTED',
]);
const OFFLINE_ACTIONS: ReadonlySet<OfflineVisitAction> = new Set([
  'CHECK_IN',
  'CHECK_OUT',
  'COMPLETE_VISIT',
  'MARK_MISSED',
  'SKIP_VISIT',
  'PROPOSE_RESCHEDULE',
]);
const ACTOR_CATEGORIES: ReadonlySet<FleetActorCategory> = new Set([
  'fleet_manager',
  'dispatcher',
  'supervisor',
  'inspector',
  'driver',
  'salesman',
  'helper',
]);
const STORAGE_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);
const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function addFinding(
  findings: CustomerVisitFinding[],
  code: CustomerVisitErrorCode,
  path: string,
  message: string,
): void {
  findings.push({ code, path, message });
}

function finalize<T>(
  value: T,
  findings: CustomerVisitFinding[],
): CustomerVisitValidationResult<T> {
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

function compareIsoUtc(a: string, b: string): number {
  const baseA = a.slice(0, 19);
  const baseB = b.slice(0, 19);
  if (baseA < baseB) return -1;
  if (baseA > baseB) return 1;
  const fracA = a.length > 20 ? a.slice(20, -1).padEnd(9, '0') : '000000000';
  const fracB = b.length > 20 ? b.slice(20, -1).padEnd(9, '0') : '000000000';
  if (fracA < fracB) return -1;
  if (fracA > fracB) return 1;
  return 0;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: CustomerVisitFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(
          findings,
          CustomerVisitErrorCode.HostileInput,
          path,
          `Unsupported ${typeof value} rejected.`,
        );
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, CustomerVisitErrorCode.PayloadOversized, path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, CustomerVisitErrorCode.PayloadOversized, path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, CustomerVisitErrorCode.HostileInput, path, 'Circular reference rejected.');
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
      addFinding(findings, CustomerVisitErrorCode.HostileInput, path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, CustomerVisitErrorCode.HostileInput, path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(
          findings,
          CustomerVisitErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key "${key}".`,
        );
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(
          findings,
          CustomerVisitErrorCode.ClientAuthClaimForbidden,
          `${path}.${key}`,
          `Client-controlled authorization/bypass key "${key}" rejected.`,
        );
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, CustomerVisitErrorCode.HostileInput, `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: CustomerVisitFinding[],
  nullable = false,
  code: CustomerVisitErrorCode = CustomerVisitErrorCode.InvalidIdentifier,
): string | null {
  if (value === null && nullable) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    CONTROL_CHAR_RE.test(value) ||
    !STRICT_ID_RE.test(value)
  ) {
    addFinding(findings, code, path, 'Expected strict non-empty ASCII identifier (1..128 chars).');
    return null;
  }
  return value;
}

function checkTenantId(
  value: unknown,
  expectedTenantId: TenantId,
  path: string,
  findings: CustomerVisitFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(
      findings,
      CustomerVisitErrorCode.CrossTenantReference,
      path,
      `Tenant mismatch: expected "${expectedTenantId}".`,
    );
  }
}

function checkText(
  value: unknown,
  path: string,
  findings: CustomerVisitFinding[],
  opts?: {
    readonly nullable?: boolean;
    readonly minLen?: number;
    readonly maxLen?: number;
    readonly oversizedCode?: CustomerVisitErrorCode;
  },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_VISIT_TEXT_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, CustomerVisitErrorCode.MalformedInput, path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(
      findings,
      opts?.oversizedCode ?? CustomerVisitErrorCode.PayloadOversized,
      path,
      `Text length exceeds max (${maxLen}).`,
    );
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, CustomerVisitErrorCode.MalformedInput, path, `Text must be at least ${minLen} characters.`);
    return null;
  }
  return value;
}

function checkSha256(
  value: unknown,
  path: string,
  findings: CustomerVisitFinding[],
): string | null {
  if (typeof value !== 'string' || !SHA256_HEX_RE.test(value)) {
    addFinding(findings, CustomerVisitErrorCode.MalformedInput, path, 'Expected lowercase 64-char SHA-256 hex digest.');
    return null;
  }
  return value;
}

function checkIsoDate(
  value: unknown,
  path: string,
  findings: CustomerVisitFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoDateOnly(value)) {
    addFinding(findings, CustomerVisitErrorCode.InvalidDate, path, 'Expected strict calendar date YYYY-MM-DD.');
    return null;
  }
  return value;
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: CustomerVisitFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, CustomerVisitErrorCode.InvalidTimestamp, path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkPositiveInt(
  value: unknown,
  path: string,
  findings: CustomerVisitFinding[],
  minVal = 1,
): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minVal) {
    addFinding(findings, CustomerVisitErrorCode.InvalidVersion, path, `Expected safe integer >= ${minVal}.`);
    return null;
  }
  return value;
}

function checkContractVersion(
  record: Record<string, unknown>,
  path: string,
  findings: CustomerVisitFinding[],
): void {
  if (record.contractVersion !== CUSTOMER_VISIT_CONTRACT_VERSION) {
    addFinding(
      findings,
      CustomerVisitErrorCode.MalformedInput,
      `${path}.contractVersion`,
      `Expected contractVersion "${CUSTOMER_VISIT_CONTRACT_VERSION}".`,
    );
  }
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: CustomerVisitFinding[],
  code: CustomerVisitErrorCode,
  message: string,
): void {
  if (value !== expected) {
    addFinding(findings, code, path, message);
  }
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: CustomerVisitFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, CustomerVisitErrorCode.AiActorForbidden, path, 'AI agents cannot hold visit authority (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, CustomerVisitErrorCode.MalformedInput, path, 'Invalid ActorKind.');
  }
}

function checkEnumValue<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
  path: string,
  findings: CustomerVisitFinding[],
  code: CustomerVisitErrorCode,
  label: string,
): value is T {
  if (typeof value !== 'string' || !allowed.has(value as T)) {
    addFinding(findings, code, path, `Invalid ${label}.`);
    return false;
  }
  return true;
}

function checkVisitWindow(
  raw: unknown,
  path: string,
  findings: CustomerVisitFinding[],
  nullable = false,
): PlannedVisitWindow | null {
  if (raw === null && nullable) return null;
  if (!isPlainRecord(raw)) {
    addFinding(findings, CustomerVisitErrorCode.InvalidVisitWindow, path, 'Visit window must be a plain object.');
    return null;
  }
  const start = raw.startMinuteUtc;
  const end = raw.endMinuteUtc;
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= MINUTES_PER_UTC_DAY ||
    end <= 0 ||
    end > MINUTES_PER_UTC_DAY ||
    start >= end
  ) {
    addFinding(findings, CustomerVisitErrorCode.InvalidVisitWindow, path, 'Visit window must satisfy 0 <= startMinuteUtc < endMinuteUtc <= 1440.');
    return null;
  }
  return raw as unknown as PlannedVisitWindow;
}

function checkRequiredAuthorities(
  ctx: CustomerVisitValidationContext,
  findings: CustomerVisitFinding[],
): void {
  if (!ctx.requireAvailableAuthorities) return;
  for (const key of ctx.requireAvailableAuthorities) {
    const state = ctx.authorities?.[key] ?? 'unavailable';
    if (state !== 'available') {
      addFinding(
        findings,
        CustomerVisitErrorCode.AuthorityUnavailable,
        `authorities.${key}`,
        `Required authority "${key}" is "${state}"; failing closed.`,
      );
    }
  }
}

function checkIdempotencyFields(
  record: Record<string, unknown>,
  path: string,
  ctx: CustomerVisitValidationContext,
  findings: CustomerVisitFinding[],
): CustomerVisitIdempotencyOutcome {
  const opId = checkStrictId(record.operationId, `${path}.operationId`, findings);
  const idemKey = checkStrictId(record.idempotencyKey, `${path}.idempotencyKey`, findings);
  const digest = checkSha256(record.requestDigestSha256, `${path}.requestDigestSha256`, findings);
  if (opId === null || idemKey === null || digest === null) return { kind: 'fresh' };

  if (ctx.priorIdempotencyRecords && ctx.priorIdempotencyRecords.length > 0) {
    const out = evaluateCustomerVisitIdempotency(
      {
        tenantId: ctx.expectedTenantId,
        operationId: opId as CustomerVisitIdempotencyRecord['operationId'],
        idempotencyKey: idemKey,
        requestDigestSha256: digest,
      },
      ctx.priorIdempotencyRecords,
    );
    if (out.kind === 'conflict') findings.push(out.finding);
    return out;
  }
  if (ctx.priorOperationIds?.has(opId)) {
    const finding: CustomerVisitFinding = {
      code: CustomerVisitErrorCode.DuplicateOperationId,
      path: `${path}.operationId`,
      message: `Duplicate operationId "${opId}" rejected.`,
    };
    findings.push(finding);
    return { kind: 'conflict', finding };
  }
  return { kind: 'fresh' };
}

function toFleetContext(ctx: CustomerVisitValidationContext): FleetValidationContext {
  return {
    expectedTenantId: ctx.expectedTenantId,
    currentAsOfDateIso: ctx.currentAsOfDateIso,
    currentAsOfUtc: ctx.currentAsOfUtc,
  };
}

// ---------------------------------------------------------------------------
// Public Authority & Idempotency Helpers
// ---------------------------------------------------------------------------

export function assertCustomerVisitAuthorityAvailable(
  authority: keyof CustomerVisitAuthorityAvailability,
  ctx: CustomerVisitValidationContext,
): CustomerVisitValidationResult<keyof CustomerVisitAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: CustomerVisitErrorCode.AuthorityUnavailable,
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

export function evaluateCustomerVisitIdempotency(
  incoming: CustomerVisitIdempotencyRecord,
  priorRecords: readonly CustomerVisitIdempotencyRecord[],
): CustomerVisitIdempotencyOutcome {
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
          ? CustomerVisitErrorCode.IdempotencyPayloadConflict
          : CustomerVisitErrorCode.DuplicateOperationId,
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
// Evidence Validator
// ---------------------------------------------------------------------------

export function validateVisitExecutionEvidence(
  raw: unknown,
  ctx: CustomerVisitValidationContext,
  path = 'evidence',
): CustomerVisitValidationResult<VisitExecutionEvidence> {
  const findings: CustomerVisitFinding[] = [];
  if (!scanHostileInput(raw, path, findings)) {
    return finalize(raw as VisitExecutionEvidence, findings);
  }
  const e = raw as Record<string, unknown>;
  const checkIn = checkIsoUtc(e.checkInAtUtc, `${path}.checkInAtUtc`, findings, true);
  const checkOut = checkIsoUtc(e.checkOutAtUtc, `${path}.checkOutAtUtc`, findings, true);
  if (checkIn !== null && checkOut !== null && compareIsoUtc(checkIn, checkOut) > 0) {
    addFinding(findings, CustomerVisitErrorCode.InvalidChronology, `${path}.checkOutAtUtc`, 'checkOutAtUtc cannot precede checkInAtUtc.');
  }
  if (checkIn === null && checkOut !== null) {
    addFinding(findings, CustomerVisitErrorCode.InvalidChronology, `${path}.checkOutAtUtc`, 'checkOutAtUtc requires checkInAtUtc.');
  }

  let outcomeValid = false;
  if (e.outcomeCode !== null) {
    outcomeValid = checkEnumValue(
      e.outcomeCode,
      OUTCOME_CODES,
      `${path}.outcomeCode`,
      findings,
      CustomerVisitErrorCode.InvalidOutcome,
      'outcomeCode',
    );
  }
  checkText(e.outcomeReasonCode, `${path}.outcomeReasonCode`, findings, { nullable: true, maxLen: 64 });
  const otherExpl = checkText(e.otherOutcomeExplanation, `${path}.otherOutcomeExplanation`, findings, {
    nullable: true,
    minLen: 5,
    maxLen: MAX_VISIT_REASON_LENGTH,
  });
  if (outcomeValid && e.outcomeCode === 'OTHER' && otherExpl === null) {
    addFinding(findings, CustomerVisitErrorCode.InvalidOutcome, `${path}.otherOutcomeExplanation`, 'Outcome "OTHER" requires a bounded explanation.');
  }
  if (outcomeValid && e.outcomeCode !== 'OTHER' && otherExpl !== null) {
    addFinding(findings, CustomerVisitErrorCode.InvalidOutcome, `${path}.otherOutcomeExplanation`, 'otherOutcomeExplanation is only valid for outcome "OTHER".');
  }
  checkText(e.interactionSummary, `${path}.interactionSummary`, findings, {
    nullable: true,
    maxLen: MAX_VISIT_SUMMARY_LENGTH,
  });
  checkStrictId(e.orderIntentRefId, `${path}.orderIntentRefId`, findings, true);

  if (!Array.isArray(e.followUps)) {
    addFinding(findings, CustomerVisitErrorCode.MalformedInput, `${path}.followUps`, 'followUps must be an array.');
  } else if (e.followUps.length > MAX_VISIT_FOLLOW_UPS) {
    addFinding(findings, CustomerVisitErrorCode.PayloadOversized, `${path}.followUps`, `Exceeds max followUps (${MAX_VISIT_FOLLOW_UPS}).`);
  } else {
    for (let i = 0; i < e.followUps.length; i += 1) {
      const f: unknown = e.followUps[i];
      const fp = `${path}.followUps[${i}]`;
      if (!isPlainRecord(f)) {
        addFinding(findings, CustomerVisitErrorCode.MalformedInput, fp, 'Follow-up must be a plain object.');
        continue;
      }
      checkStrictId(f.followUpId, `${fp}.followUpId`, findings);
      checkText(f.summary, `${fp}.summary`, findings, { maxLen: MAX_VISIT_REASON_LENGTH });
      checkIsoDate(f.dueDateIso, `${fp}.dueDateIso`, findings);
      checkEnumValue(f.assignedRole, ACTOR_CATEGORIES, `${fp}.assignedRole`, findings, CustomerVisitErrorCode.UnauthorizedActorCategory, 'assignedRole');
    }
  }

  if (!Array.isArray(e.productInterests)) {
    addFinding(findings, CustomerVisitErrorCode.MalformedInput, `${path}.productInterests`, 'productInterests must be an array.');
  } else if (e.productInterests.length > MAX_VISIT_PRODUCT_INTERESTS) {
    addFinding(findings, CustomerVisitErrorCode.PayloadOversized, `${path}.productInterests`, `Exceeds max productInterests (${MAX_VISIT_PRODUCT_INTERESTS}).`);
  } else {
    for (let i = 0; i < e.productInterests.length; i += 1) {
      const pi: unknown = e.productInterests[i];
      const pip = `${path}.productInterests[${i}]`;
      if (!isPlainRecord(pi)) {
        addFinding(findings, CustomerVisitErrorCode.MalformedInput, pip, 'Product interest must be a plain object.');
        continue;
      }
      checkStrictId(pi.interestId, `${pip}.interestId`, findings);
      checkTenantId(pi.tenantId, ctx.expectedTenantId, `${pip}.tenantId`, findings);
      checkStrictId(pi.productId, `${pip}.productId`, findings);
      checkStrictId(pi.unitId, `${pip}.unitId`, findings);
      if (pi.indicatedQty !== null) {
        if (typeof pi.indicatedQty !== 'bigint' || pi.indicatedQty <= 0n || pi.indicatedQty > MAX_INVENTORY_SCALED_QUANTITY) {
          addFinding(findings, CustomerVisitErrorCode.InvalidQuantity, `${pip}.indicatedQty`, 'indicatedQty must be a strictly positive BigInt ScaledQuantity or null.');
        }
      }
      checkText(pi.note, `${pip}.note`, findings, { nullable: true, maxLen: MAX_VISIT_REASON_LENGTH });
    }
  }

  if (!Array.isArray(e.artifacts)) {
    addFinding(findings, CustomerVisitErrorCode.MalformedInput, `${path}.artifacts`, 'artifacts must be an array.');
  } else if (e.artifacts.length > MAX_VISIT_EVIDENCE_ITEMS) {
    addFinding(findings, CustomerVisitErrorCode.PayloadOversized, `${path}.artifacts`, `Exceeds max artifacts (${MAX_VISIT_EVIDENCE_ITEMS}).`);
  } else {
    for (let i = 0; i < e.artifacts.length; i += 1) {
      const art: unknown = e.artifacts[i];
      const ap = `${path}.artifacts[${i}]`;
      if (!isPlainRecord(art)) {
        addFinding(findings, CustomerVisitErrorCode.MalformedInput, ap, 'Artifact must be a plain object.');
        continue;
      }
      checkStrictId(art.evidenceId, `${ap}.evidenceId`, findings);
      checkTenantId(art.tenantId, ctx.expectedTenantId, `${ap}.tenantId`, findings);
      checkEnumValue(art.captureMethod, CAPTURE_METHODS, `${ap}.captureMethod`, findings, CustomerVisitErrorCode.MalformedInput, 'captureMethod');
      checkText(art.referenceCode, `${ap}.referenceCode`, findings, { maxLen: 128 });
      checkSha256(art.digestSha256, `${ap}.digestSha256`, findings);
      checkStrictId(art.capturedByActorId, `${ap}.capturedByActorId`, findings);
      checkIsoUtc(art.capturedAtUtc, `${ap}.capturedAtUtc`, findings);
      if (typeof art.storageAvailability !== 'string' || !STORAGE_STATES.has(art.storageAvailability)) {
        addFinding(findings, CustomerVisitErrorCode.MalformedInput, `${ap}.storageAvailability`, 'Invalid storageAvailability.');
      }
    }
  }

  checkEnumValue(e.captureMethod, CAPTURE_METHODS, `${path}.captureMethod`, findings, CustomerVisitErrorCode.MalformedInput, 'captureMethod');
  checkText(e.provenanceNote, `${path}.provenanceNote`, findings, { maxLen: MAX_VISIT_REASON_LENGTH });

  checkLiteralFlag(e.gpsVerified, false, `${path}.gpsVerified`, findings, CustomerVisitErrorCode.UnverifiedEvidenceClaim, 'GPS verification provider is unavailable; gpsVerified must remain false.');
  checkLiteralFlag(e.physicalPresenceVerified, false, `${path}.physicalPresenceVerified`, findings, CustomerVisitErrorCode.UnverifiedEvidenceClaim, 'Physical presence cannot be claimed verified in P9.05.');
  checkLiteralFlag(e.customerSignatureVerified, false, `${path}.customerSignatureVerified`, findings, CustomerVisitErrorCode.UnverifiedEvidenceClaim, 'Customer signature verification is unavailable; flag must remain false.');
  checkLiteralFlag(e.authorizesOrderOrSale, false, `${path}.authorizesOrderOrSale`, findings, CustomerVisitErrorCode.NonClaimBoundaryViolation, 'Visit evidence never authorizes a P6 order or sale.');

  return finalize(raw as VisitExecutionEvidence, findings);
}

// ---------------------------------------------------------------------------
// Core Visit Record & Lifecycle Validators
// ---------------------------------------------------------------------------

function checkRouteAndStopConsistency(
  v: Record<string, unknown>,
  ctx: CustomerVisitValidationContext,
  findings: CustomerVisitFinding[],
): void {
  const route = ctx.route;
  if (!route) {
    if (ctx.requireRouteContext) {
      addFinding(findings, CustomerVisitErrorCode.MissingRequiredContext, 'context.route', 'Route context is required for visit validation; failing closed.');
    }
    return;
  }
  if (route.tenantId !== ctx.expectedTenantId) {
    addFinding(findings, CustomerVisitErrorCode.CrossTenantReference, 'context.route.tenantId', 'Route belongs to a different tenant.');
    return;
  }
  if (route.routeVersionId !== v.routeVersionId || route.territoryId !== v.territoryId) {
    addFinding(findings, CustomerVisitErrorCode.RouteMismatch, 'visit.routeVersionId', 'Visit routeVersionId/territoryId does not match supplied route.');
    return;
  }
  const stop = route.stops.find((s) => s.stopId === v.routeStopId);
  if (!stop) {
    addFinding(findings, CustomerVisitErrorCode.RouteStopInvalid, 'visit.routeStopId', 'routeStopId does not exist on the supplied route.');
    return;
  }
  if (stop.tenantId !== ctx.expectedTenantId) {
    addFinding(findings, CustomerVisitErrorCode.CrossTenantReference, 'visit.routeStopId', 'Route stop belongs to a different tenant.');
  }
  if (
    stop.partyId !== v.partyId ||
    stop.customerId !== v.customerId ||
    stop.outletId !== v.outletId
  ) {
    addFinding(findings, CustomerVisitErrorCode.CustomerMismatch, 'visit.customerId', 'Visit party/customer/outlet does not match the referenced route stop.');
  }
}

export function validateCustomerVisitRecord(
  raw: unknown,
  ctx: CustomerVisitValidationContext,
): CustomerVisitValidationResult<CustomerVisitRecord> {
  const findings: CustomerVisitFinding[] = [];
  if (!scanHostileInput(raw, 'visit', findings)) {
    return finalize(raw as CustomerVisitRecord, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const v = raw as Record<string, unknown>;
  checkContractVersion(v, 'visit', findings);
  const visitId = checkStrictId(v.visitId, 'visit.visitId', findings);
  checkTenantId(v.tenantId, ctx.expectedTenantId, 'visit.tenantId', findings);
  checkStrictId(v.partyId, 'visit.partyId', findings);
  checkStrictId(v.customerId, 'visit.customerId', findings);
  checkStrictId(v.outletId, 'visit.outletId', findings);

  const verifOk = checkEnumValue(
    v.customerVerificationState,
    CUSTOMER_VERIF_STATES,
    'visit.customerVerificationState',
    findings,
    CustomerVisitErrorCode.CustomerMismatch,
    'customerVerificationState',
  );
  if (verifOk && v.customerVerificationState === 'unverified') {
    addFinding(findings, CustomerVisitErrorCode.CustomerIdentityUnverified, 'visit.customerVerificationState', 'Unverified P5 customer identity rejected.');
  } else if (verifOk && v.customerVerificationState === 'unavailable') {
    addFinding(findings, CustomerVisitErrorCode.CustomerAuthorityUnavailable, 'visit.customerVerificationState', 'Customer identity authority unavailable.');
  }

  checkStrictId(v.territoryId, 'visit.territoryId', findings);
  const routeVersionId = checkStrictId(v.routeVersionId, 'visit.routeVersionId', findings);
  const routeStopId = checkStrictId(v.routeStopId, 'visit.routeStopId', findings);
  const plannedDate = checkIsoDate(v.plannedDateIso, 'visit.plannedDateIso', findings);
  checkVisitWindow(v.plannedWindow, 'visit.plannedWindow', findings);
  checkEnumValue(v.priority, VISIT_PRIORITIES, 'visit.priority', findings, CustomerVisitErrorCode.MalformedInput, 'priority');
  checkEnumValue(v.purpose, VISIT_PURPOSES, 'visit.purpose', findings, CustomerVisitErrorCode.MalformedInput, 'purpose');

  checkRouteAndStopConsistency(v, ctx, findings);

  checkStrictId(v.vanTripId, 'visit.vanTripId', findings, true);
  const vehicleRefId = checkStrictId(v.vehicleRefId, 'visit.vehicleRefId', findings, true);
  checkStrictId(v.linkedFleetAssignmentId, 'visit.linkedFleetAssignmentId', findings, true);

  const fleetCtx = toFleetContext(ctx);
  if (v.driverRef !== null) {
    const dRes = validateDriverAssignmentRef(v.driverRef, fleetCtx, vehicleRefId ?? undefined);
    if (!dRes.ok) {
      for (const f of dRes.findings) {
        addFinding(findings, CustomerVisitErrorCode.InvalidAssignment, f.path, f.message);
      }
    }
  }
  if (v.salesmanRef !== null) {
    const sRes = validateSalesmanAssignmentRef(v.salesmanRef, fleetCtx, vehicleRefId ?? undefined);
    if (!sRes.ok) {
      for (const f of sRes.findings) {
        addFinding(findings, CustomerVisitErrorCode.InvalidAssignment, f.path, f.message);
      }
    }
  }

  const statusOk = checkEnumValue(v.status, VISIT_STATUSES, 'visit.status', findings, CustomerVisitErrorCode.InvalidStatus, 'visit status');
  const statusReason = checkText(v.statusReason, 'visit.statusReason', findings, {
    nullable: true,
    minLen: 3,
    maxLen: MAX_VISIT_REASON_LENGTH,
  });

  if (statusOk && (v.status === 'ASSIGNED' || v.status === 'IN_PROGRESS') && v.driverRef === null && v.salesmanRef === null) {
    addFinding(findings, CustomerVisitErrorCode.InvalidAssignment, 'visit.driverRef', `${v.status} visit requires at least one verified driverRef or salesmanRef.`);
  }

  checkStrictId(v.rescheduledFromVisitId, 'visit.rescheduledFromVisitId', findings, true);
  const rescheduledTo = checkStrictId(v.rescheduledToVisitId, 'visit.rescheduledToVisitId', findings, true);
  const nextDate = checkIsoDate(v.nextPlannedDateIso, 'visit.nextPlannedDateIso', findings, true);
  const nextWindow = checkVisitWindow(v.nextPlannedWindow, 'visit.nextPlannedWindow', findings, true);

  if (statusOk && v.status === 'RESCHEDULED') {
    if (rescheduledTo === null || rescheduledTo === visitId || nextDate === null || nextWindow === null || statusReason === null) {
      addFinding(findings, CustomerVisitErrorCode.InvalidReschedule, 'visit.nextPlannedDateIso', 'RESCHEDULED visit requires new rescheduledToVisitId, nextPlannedDateIso, nextPlannedWindow, and statusReason.');
    } else if (plannedDate !== null && nextDate < plannedDate) {
      addFinding(findings, CustomerVisitErrorCode.InvalidReschedule, 'visit.nextPlannedDateIso', 'Rescheduled date cannot precede original plannedDateIso.');
    }
  }

  let ev: VisitExecutionEvidence | null = null;
  if (v.evidence !== null) {
    const evRes = validateVisitExecutionEvidence(v.evidence, ctx, 'visit.evidence');
    if (!evRes.ok) findings.push(...evRes.findings);
    else ev = evRes.value;
  }
  if (statusOk && v.status === 'COMPLETED') {
    if (!ev || ev.outcomeCode === null || ev.checkInAtUtc === null || ev.checkOutAtUtc === null) {
      addFinding(
        findings,
        CustomerVisitErrorCode.MissingCompletionEvidence,
        'visit.evidence',
        'COMPLETED visit requires evidence with outcomeCode, checkInAtUtc, and checkOutAtUtc.',
      );
    }
  }

  // Duplicate check within supplied context
  if (ctx.existingVisits && visitId !== null) {
    for (const ex of ctx.existingVisits) {
      if (ex.tenantId !== ctx.expectedTenantId) continue;
      if (ex.visitId === visitId) {
        addFinding(findings, CustomerVisitErrorCode.DuplicateVisit, 'visit.visitId', `Duplicate visitId "${visitId}".`);
        break;
      }
      if (
        v.rescheduledFromVisitId === null &&
        ex.status !== 'CANCELLED' &&
        ex.status !== 'RESCHEDULED' &&
        routeVersionId !== null &&
        routeStopId !== null &&
        plannedDate !== null &&
        ex.routeVersionId === routeVersionId &&
        ex.routeStopId === routeStopId &&
        ex.plannedDateIso === plannedDate
      ) {
        addFinding(
          findings,
          CustomerVisitErrorCode.DuplicateVisit,
          'visit.routeStopId',
          `Duplicate non-cancelled visit for (${routeVersionId}, ${routeStopId}, ${plannedDate}).`,
        );
        break;
      }
    }
  }

  checkPositiveInt(v.version, 'visit.version', findings, 1);
  const created = checkIsoUtc(v.createdAtUtc, 'visit.createdAtUtc', findings);
  const updated = checkIsoUtc(v.updatedAtUtc, 'visit.updatedAtUtc', findings);
  if (created !== null && updated !== null && compareIsoUtc(created, updated) > 0) {
    addFinding(findings, CustomerVisitErrorCode.InvalidChronology, 'visit.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }

  checkLiteralFlag(v.hasCanonicalP5EmployeeId, false, 'visit.hasCanonicalP5EmployeeId', findings, CustomerVisitErrorCode.NonClaimBoundaryViolation, 'No canonical P5 EmployeeId exists.');
  checkLiteralFlag(v.ownsOrderOrSalesAuthority, false, 'visit.ownsOrderOrSalesAuthority', findings, CustomerVisitErrorCode.NonClaimBoundaryViolation, 'P9.05 does not own P6 sales/order authority.');
  checkLiteralFlag(v.authorizesAttendanceOrPresence, false, 'visit.authorizesAttendanceOrPresence', findings, CustomerVisitErrorCode.NonClaimBoundaryViolation, 'Visit record never authorizes attendance or physical presence.');
  checkLiteralFlag(v.providesDurableUniqueness, false, 'visit.providesDurableUniqueness', findings, CustomerVisitErrorCode.NonClaimBoundaryViolation, 'Pure contract cannot claim durable uniqueness.');

  return finalize(raw as CustomerVisitRecord, findings);
}

export function validateCreateCustomerVisitRequest(
  raw: unknown,
  ctx: CustomerVisitValidationContext,
): CustomerVisitValidationResult<CreateCustomerVisitRequest> {
  const findings: CustomerVisitFinding[] = [];
  if (!scanHostileInput(raw, 'createVisit', findings)) {
    return finalize(raw as CreateCustomerVisitRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'createVisit', findings);
  checkIdempotencyFields(r, 'createVisit', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'createVisit.tenantId', findings);
  checkStrictId(r.requestedByActorId, 'createVisit.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'createVisit.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'createVisit.requestedByActorCategory', findings, CustomerVisitErrorCode.UnauthorizedActorCategory, 'actor category');
  if (catOk && r.requestedByActorCategory !== 'dispatcher' && r.requestedByActorCategory !== 'supervisor') {
    addFinding(findings, CustomerVisitErrorCode.UnauthorizedActorCategory, 'createVisit.requestedByActorCategory', 'Only dispatcher or supervisor may create planned visits.');
  }
  checkIsoUtc(r.requestedAtUtc, 'createVisit.requestedAtUtc', findings);
  const vRes = validateCustomerVisitRecord(r.visit, ctx);
  if (!vRes.ok) findings.push(...vRes.findings);
  const rawVisitStatus = isPlainRecord(r.visit) ? r.visit.status : undefined;
  if (rawVisitStatus !== 'PLANNED' && rawVisitStatus !== 'ASSIGNED') {
    addFinding(findings, CustomerVisitErrorCode.InvalidStatus, 'createVisit.visit.status', 'New visit must start in PLANNED or ASSIGNED.');
  }
  return finalize(raw as CreateCustomerVisitRequest, findings);
}

export function validateVisitTransitionRequest(
  raw: unknown,
  current: CustomerVisitRecord,
  ctx: CustomerVisitValidationContext,
): CustomerVisitValidationResult<TransitionCustomerVisitRequest> {
  const findings: CustomerVisitFinding[] = [];
  if (!scanHostileInput(raw, 'transitionVisit', findings)) {
    return finalize(raw as TransitionCustomerVisitRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'transitionVisit', findings);
  checkIdempotencyFields(r, 'transitionVisit', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionVisit.tenantId', findings);
  if (r.visitId !== current.visitId) {
    addFinding(findings, CustomerVisitErrorCode.ImmutableFieldViolation, 'transitionVisit.visitId', 'visitId mismatch.');
  }
  const expVer = checkPositiveInt(r.expectedVersion, 'transitionVisit.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== current.version) {
    addFinding(findings, CustomerVisitErrorCode.InvalidVersion, 'transitionVisit.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  checkStrictId(r.requestedByActorId, 'transitionVisit.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'transitionVisit.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'transitionVisit.requestedByActorCategory', findings, CustomerVisitErrorCode.UnauthorizedActorCategory, 'actor category');
  checkIsoUtc(r.requestedAtUtc, 'transitionVisit.requestedAtUtc', findings);

  if (VISIT_TERMINAL_STATUSES.has(current.status)) {
    addFinding(findings, CustomerVisitErrorCode.TerminalStateLocked, 'current.status', `Status "${current.status}" is terminal and immutable.`);
    return finalize(raw as TransitionCustomerVisitRequest, findings);
  }

  const targetOk = checkEnumValue(r.targetStatus, VISIT_STATUSES, 'transitionVisit.targetStatus', findings, CustomerVisitErrorCode.InvalidStatus, 'targetStatus');
  if (!targetOk) return finalize(raw as TransitionCustomerVisitRequest, findings);

  const rule: VisitTransitionRuleSpec | undefined = CUSTOMER_VISIT_TRANSITION_RULES.find(
    (x) => x.fromStatus === current.status && x.toStatus === r.targetStatus,
  );
  if (!rule) {
    addFinding(
      findings,
      r.targetStatus === 'CANCELLED'
        ? CustomerVisitErrorCode.InvalidCancellation
        : CustomerVisitErrorCode.InvalidTransition,
      'transitionVisit.targetStatus',
      `Transition "${current.status}" -> "${r.targetStatus}" is not permitted.`,
    );
    return finalize(raw as TransitionCustomerVisitRequest, findings);
  }

  if (catOk && !rule.authorizedActorCategories.includes(r.requestedByActorCategory as FleetActorCategory)) {
    addFinding(
      findings,
      CustomerVisitErrorCode.UnauthorizedActorCategory,
      'transitionVisit.requestedByActorCategory',
      `Actor category "${r.requestedByActorCategory}" cannot transition "${current.status}" -> "${r.targetStatus}".`,
    );
  }

  const reason = checkText(r.reason, 'transitionVisit.reason', findings, {
    nullable: true,
    minLen: 3,
    maxLen: MAX_VISIT_REASON_LENGTH,
  });
  if (rule.requiresReason && reason === null) {
    addFinding(
      findings,
      r.targetStatus === 'CANCELLED'
        ? CustomerVisitErrorCode.InvalidCancellation
        : r.targetStatus === 'RESCHEDULED'
          ? CustomerVisitErrorCode.InvalidReschedule
          : CustomerVisitErrorCode.MissingCompletionEvidence,
      'transitionVisit.reason',
      `Transition to "${r.targetStatus}" requires a reason.`,
    );
  }

  let ev: VisitExecutionEvidence | null = null;
  if (r.evidence !== null) {
    const evRes = validateVisitExecutionEvidence(r.evidence, ctx, 'transitionVisit.evidence');
    if (!evRes.ok) findings.push(...evRes.findings);
    else ev = evRes.value;
  }
  if (rule.requiresOutcomeEvidence) {
    if (!ev || ev.outcomeCode === null || ev.checkInAtUtc === null || ev.checkOutAtUtc === null) {
      addFinding(
        findings,
        CustomerVisitErrorCode.MissingCompletionEvidence,
        'transitionVisit.evidence',
        'Completing a visit requires outcomeCode, checkInAtUtc, and checkOutAtUtc.',
      );
    }
  }

  if (rule.requiresRescheduleWindow) {
    const nextDate = checkIsoDate(r.nextPlannedDateIso, 'transitionVisit.nextPlannedDateIso', findings);
    const nextWindow = checkVisitWindow(r.nextPlannedWindow, 'transitionVisit.nextPlannedWindow', findings);
    const nextId = checkStrictId(r.rescheduledToVisitId, 'transitionVisit.rescheduledToVisitId', findings);
    if (nextId === current.visitId) {
      addFinding(findings, CustomerVisitErrorCode.InvalidReschedule, 'transitionVisit.rescheduledToVisitId', 'rescheduledToVisitId cannot equal current visitId.');
    }
    if (nextDate !== null && nextWindow !== null) {
      if (nextDate < current.plannedDateIso) {
        addFinding(findings, CustomerVisitErrorCode.InvalidReschedule, 'transitionVisit.nextPlannedDateIso', 'Rescheduled date cannot precede current plannedDateIso.');
      } else if (nextDate === current.plannedDateIso && nextWindow.startMinuteUtc <= current.plannedWindow.startMinuteUtc) {
        addFinding(findings, CustomerVisitErrorCode.InvalidReschedule, 'transitionVisit.nextPlannedWindow', 'Same-day reschedule must move to a strictly later visit window.');
      }
    }
  }

  return finalize(raw as TransitionCustomerVisitRequest, findings);
}

// ---------------------------------------------------------------------------
// Untrusted Offline Visit Operation Envelope Validator
// ---------------------------------------------------------------------------

export function validateOfflineVisitOperation(
  raw: unknown,
  ctx: CustomerVisitValidationContext,
): CustomerVisitValidationResult<OfflineVisitOperationEnvelope> {
  const findings: CustomerVisitFinding[] = [];
  if (!scanHostileInput(raw, 'offlineOp', findings)) {
    return finalize(raw as OfflineVisitOperationEnvelope, findings);
  }
  const op = raw as Record<string, unknown>;
  checkContractVersion(op, 'offlineOp', findings);
  const clientOpId = checkStrictId(op.clientOperationId, 'offlineOp.clientOperationId', findings);
  if (clientOpId !== null && ctx.priorClientOperationIds?.has(clientOpId)) {
    addFinding(findings, CustomerVisitErrorCode.DuplicateOperationId, 'offlineOp.clientOperationId', `Duplicate clientOperationId "${clientOpId}".`);
  }
  checkStrictId(op.visitOperationId, 'offlineOp.visitOperationId', findings);
  checkStrictId(op.idempotencyKey, 'offlineOp.idempotencyKey', findings);
  const digest = checkSha256(op.requestDigestSha256, 'offlineOp.requestDigestSha256', findings);
  checkTenantId(op.tenantId, ctx.expectedTenantId, 'offlineOp.tenantId', findings);
  checkStrictId(op.visitId, 'offlineOp.visitId', findings);
  checkStrictId(op.deviceId, 'offlineOp.deviceId', findings);
  checkIsoUtc(op.capturedAtDeviceUtc, 'offlineOp.capturedAtDeviceUtc', findings);
  checkEnumValue(op.captureMethod, CAPTURE_METHODS, 'offlineOp.captureMethod', findings, CustomerVisitErrorCode.MalformedInput, 'captureMethod');
  const actionOk = checkEnumValue(op.proposedAction, OFFLINE_ACTIONS, 'offlineOp.proposedAction', findings, CustomerVisitErrorCode.MalformedInput, 'proposedAction');
  checkEnumValue(op.syncState, OFFLINE_SYNC_STATES, 'offlineOp.syncState', findings, CustomerVisitErrorCode.InvalidStatus, 'syncState');
  checkStrictId(op.proposedByActorId, 'offlineOp.proposedByActorId', findings);
  checkNonAiActorKind(op.proposedByActorKind, 'offlineOp.proposedByActorKind', findings);

  if (op.proposedEvidence !== null) {
    const evRes = validateVisitExecutionEvidence(op.proposedEvidence, ctx, 'offlineOp.proposedEvidence');
    if (!evRes.ok) findings.push(...evRes.findings);
  }
  if (actionOk && op.proposedAction === 'PROPOSE_RESCHEDULE') {
    checkIsoDate(op.proposedNextDateIso, 'offlineOp.proposedNextDateIso', findings);
    checkVisitWindow(op.proposedNextWindow, 'offlineOp.proposedNextWindow', findings);
    checkText(op.proposedReason, 'offlineOp.proposedReason', findings, { minLen: 3, maxLen: MAX_VISIT_REASON_LENGTH });
  } else {
    checkIsoDate(op.proposedNextDateIso, 'offlineOp.proposedNextDateIso', findings, true);
    checkVisitWindow(op.proposedNextWindow, 'offlineOp.proposedNextWindow', findings, true);
    checkText(op.proposedReason, 'offlineOp.proposedReason', findings, { nullable: true, maxLen: MAX_VISIT_REASON_LENGTH });
  }

  if (!isPlainRecord(op.revalidationChecks)) {
    addFinding(findings, CustomerVisitErrorCode.OfflineProposalViolation, 'offlineOp.revalidationChecks', 'revalidationChecks must be a plain object.');
  } else {
    for (const field of [
      'identityVerified',
      'tenantMatched',
      'routeAndStopMatched',
      'lifecycleTransitionLegal',
      'idempotencyChecked',
      'chronologyValid',
    ]) {
      if (typeof op.revalidationChecks[field] !== 'boolean') {
        addFinding(findings, CustomerVisitErrorCode.OfflineProposalViolation, `offlineOp.revalidationChecks.${field}`, 'Expected boolean.');
      }
    }
  }

  checkLiteralFlag(op.revalidationRequired, true, 'offlineOp.revalidationRequired', findings, CustomerVisitErrorCode.OfflineProposalViolation, 'Offline proposal must require server revalidation.');
  checkLiteralFlag(op.untrustedProposal, true, 'offlineOp.untrustedProposal', findings, CustomerVisitErrorCode.OfflineProposalViolation, 'Offline operation must stay flagged untrustedProposal: true.');
  checkLiteralFlag(op.authorizesIdentity, false, 'offlineOp.authorizesIdentity', findings, CustomerVisitErrorCode.OfflineProposalViolation, 'Offline operation cannot authorize identity.');
  checkLiteralFlag(op.authorizesAttendance, false, 'offlineOp.authorizesAttendance', findings, CustomerVisitErrorCode.OfflineProposalViolation, 'Offline operation cannot authorize attendance.');
  checkLiteralFlag(op.authorizesSales, false, 'offlineOp.authorizesSales', findings, CustomerVisitErrorCode.OfflineProposalViolation, 'Offline operation cannot authorize sales.');
  checkLiteralFlag(op.authorizesStock, false, 'offlineOp.authorizesStock', findings, CustomerVisitErrorCode.OfflineProposalViolation, 'Offline operation cannot authorize stock.');
  checkLiteralFlag(op.authorizesFinancialAction, false, 'offlineOp.authorizesFinancialAction', findings, CustomerVisitErrorCode.OfflineProposalViolation, 'Offline operation cannot authorize financial actions.');
  checkLiteralFlag(op.durableOfflineQueueAvailable, false, 'offlineOp.durableOfflineQueueAvailable', findings, CustomerVisitErrorCode.NonClaimBoundaryViolation, 'No durable offline queue exists yet; flag must remain false.');

  if (
    digest !== null &&
    typeof op.visitOperationId === 'string' &&
    typeof op.idempotencyKey === 'string' &&
    ctx.priorIdempotencyRecords &&
    ctx.priorIdempotencyRecords.length > 0
  ) {
    const idRes = evaluateCustomerVisitIdempotency(
      {
        tenantId: ctx.expectedTenantId,
        operationId: op.visitOperationId as CustomerVisitIdempotencyRecord['operationId'],
        idempotencyKey: op.idempotencyKey,
        requestDigestSha256: digest,
      },
      ctx.priorIdempotencyRecords,
    );
    if (idRes.kind === 'conflict') findings.push(idRes.finding);
  }

  return finalize(raw as OfflineVisitOperationEnvelope, findings);
}

/** Evaluates an offline operation envelope into an explicit non-durable proposal outcome. */
export function evaluateOfflineVisitProposalOutcome(
  raw: unknown,
  ctx: CustomerVisitValidationContext,
): OfflineVisitOutcomeResult {
  const res = validateOfflineVisitOperation(raw, ctx);
  const clientOpId =
    isPlainRecord(raw) && typeof raw.clientOperationId === 'string'
      ? (raw.clientOperationId as OfflineVisitOutcomeResult['clientOperationId'])
      : ('invalid-client-op' as OfflineVisitOutcomeResult['clientOperationId']);
  if (res.ok) {
    return Object.freeze({
      clientOperationId: res.value.clientOperationId,
      outcome: 'ACCEPTED_PROPOSAL',
      reasonCodes: Object.freeze([] as const),
      serverRevalidationRequired: true,
      durablePersistConfirmed: false,
    });
  }
  const hasConflict = res.findings.some(
    (f) =>
      f.code === CustomerVisitErrorCode.DuplicateOperationId ||
      f.code === CustomerVisitErrorCode.IdempotencyPayloadConflict,
  );
  return Object.freeze({
    clientOperationId: clientOpId,
    outcome: hasConflict ? 'CONFLICT_DETECTED' : 'REJECTED',
    reasonCodes: Object.freeze(res.findings.map((f) => f.code)),
    serverRevalidationRequired: true,
    durablePersistConfirmed: false,
  });
}
