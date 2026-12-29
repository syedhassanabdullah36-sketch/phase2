/**
 * P9.08 — Pure, Fail-Closed Pre-Trip Readiness Validators & Evaluator.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/preTripReadinessContracts.ts`:
 * - Hostile-input scanner (`Reflect.ownKeys`, `FORBIDDEN_PROTOTYPE_KEYS`, accessors,
 *   symbols, circular refs, depth/node caps, client-auth/dispatch bypass keys).
 * - Strict tenant isolation across assessment, policy, vehicle, personnel,
 *   route, visits, loading request, stock snapshot, and evidence docs.
 * - Reuses P9.03 `validateDriverAssignmentRef` / `validateSalesmanAssignmentRef`
 *   and P9.02 `isValidIsoDateOnly` / `isValidIsoUtcTimestamp`.
 * - Pure UTC epoch-seconds math for stale-evidence checks (zero `Date.now`/`new Date`).
 * - Unknown checklist requirements fail closed — never silently pass.
 * - `READY_ASSESSMENT` NEVER authorizes dispatch or posts stock.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { CustomerVisitRecord } from './customerVisitContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { ManagedRouteRecord } from './routeTerritoryContracts.ts';
import { ActorKind, type TenantId } from './security.ts';
import type { VanLoadingRequest, VanLoadingStatus } from './vanLoadingContracts.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import type {
  VehicleAvailabilityState,
  VehicleRegistryRecord,
  VehicleRegistryStatus,
} from './vehicleFleetContracts.ts';
import {
  validateDriverAssignmentRef,
  validateSalesmanAssignmentRef,
  type FleetValidationContext,
} from './vehicleFleetValidators.ts';
import type {
  VehicleStockReconciliationRecord,
  VehicleStockVisibilitySnapshot,
} from './vehicleStockContracts.ts';
import {
  MAX_EVIDENCE_AGE_MINUTES_CAP,
  MAX_READINESS_DEFECTS,
  MAX_READINESS_EVIDENCE_REFS,
  MAX_READINESS_HISTORY_ENTRIES,
  MAX_READINESS_ITEMS,
  MAX_READINESS_REASON_LENGTH,
  MAX_READINESS_VISITS,
  PRE_TRIP_READINESS_CONTRACT_VERSION,
  PRE_TRIP_READINESS_TERMINAL_STATUSES,
  PRE_TRIP_READINESS_TRANSITION_RULES,
  PreTripReadinessErrorCode,
  type ChecklistOutcome,
  type PreTripReadinessAssessment,
  type PreTripReadinessAuthorityAvailability,
  type PreTripReadinessIdempotencyRecord,
  type PreTripReadinessStatus,
  type ReadinessActorCategory,
  type ReadinessDomain,
  type ReadinessIssueSeverity,
  type ReadinessPolicyContext,
  type ReadinessTransitionRuleSpec,
  type SafetyChecklistItemCode,
  type TransitionPreTripReadinessRequest,
} from './preTripReadinessContracts.ts';

// ---------------------------------------------------------------------------
// Public Result, Evaluation & Context Shapes
// ---------------------------------------------------------------------------

export interface PreTripReadinessFinding {
  readonly code: PreTripReadinessErrorCode;
  readonly domain: ReadinessDomain;
  readonly severity: ReadinessIssueSeverity;
  readonly path: string;
  readonly message: string;
}

export type PreTripReadinessValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly PreTripReadinessFinding[] };

export type PreTripReadinessIdempotencyOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay_match'; readonly existing: PreTripReadinessIdempotencyRecord }
  | { readonly kind: 'conflict'; readonly finding: PreTripReadinessFinding };

export interface PreTripReadinessValidationContext {
  readonly expectedTenantId: TenantId;
  readonly currentAsOfDateIso: string;
  readonly currentAsOfUtc: string;
  readonly policy?: ReadinessPolicyContext;
  readonly vehicle?: VehicleRegistryRecord;
  readonly requireVehicleContext?: boolean;
  readonly route?: ManagedRouteRecord;
  readonly requireRouteContext?: boolean;
  readonly plannedVisits?: readonly CustomerVisitRecord[];
  readonly loadingRequest?: VanLoadingRequest;
  readonly requireLoadingContext?: boolean;
  readonly stockSnapshot?: VehicleStockVisibilitySnapshot;
  readonly stockReconciliation?: VehicleStockReconciliationRecord;
  readonly priorOperationIds?: ReadonlySet<string>;
  readonly priorIdempotencyRecords?: readonly PreTripReadinessIdempotencyRecord[];
  readonly requireAvailableAuthorities?: readonly (keyof PreTripReadinessAuthorityAvailability)[];
  readonly authorities?: Partial<PreTripReadinessAuthorityAvailability>;
}

export interface PreTripReadinessEvaluation {
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly computedStatus: PreTripReadinessStatus;
  readonly blockingIssues: readonly PreTripReadinessFinding[];
  readonly warnings: readonly PreTripReadinessFinding[];
  readonly isReadyAssessment: boolean;
  readonly authorizesDispatch: false;
  readonly isLiveInspection: false;
  readonly stockPosted: false;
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
  'bypasssod',
  'overrideaiguard',
  'authorizedispatch',
  'forcedispatch',
  'forceready',
  'poststock',
  'enablewarehouseposting',
  'isauthorized',
  'serververified',
  'trustedclient',
  'skipreadiness',
]);

const READINESS_STATUSES: ReadonlySet<PreTripReadinessStatus> = new Set([
  'NOT_ASSESSED',
  'INCOMPLETE',
  'BLOCKED',
  'READY_FOR_REVIEW',
  'READY_ASSESSMENT',
]);

const SAFETY_ITEM_CODES: ReadonlySet<SafetyChecklistItemCode> = new Set([
  'brakes',
  'lights',
  'tires',
  'fire_extinguisher',
  'first_aid_kit',
  'mirrors_visibility',
  'seatbelts',
  'cargo_restraint',
]);

const CHECKLIST_OUTCOMES: ReadonlySet<ChecklistOutcome> = new Set([
  'pass',
  'fail',
  'not_checked',
  'unknown',
]);

const ACTOR_CATEGORIES: ReadonlySet<ReadinessActorCategory> = new Set([
  'fleet_manager',
  'dispatcher',
  'supervisor',
  'inspector',
  'driver',
  'salesman',
  'helper',
  'warehouse_manager',
  'inventory_verifier',
]);

const VEHICLE_STATUSES: ReadonlySet<VehicleRegistryStatus> = new Set([
  'draft',
  'active',
  'maintenance',
  'inactive',
  'retired',
]);

const BLOCKED_VEHICLE_AVAILABILITIES: ReadonlySet<VehicleAvailabilityState> = new Set([
  'maintenance_hold',
  'readiness_blocked',
  'inactive_hold',
  'retired_permanent',
  'unknown',
]);

const LOADING_STATUSES: ReadonlySet<VanLoadingStatus> = new Set([
  'DRAFT',
  'REQUESTED',
  'APPROVED_REFERENCE_PENDING',
  'LOADING',
  'LOADED',
  'VERIFIED',
  'DISCREPANCY_REVIEW',
  'READY_FOR_DISPATCH',
  'CANCELLED',
  'REJECTED',
]);

const VERIF_STATES: ReadonlySet<string> = new Set(['verified_actor_ref', 'unverified', 'unavailable']);
const ADAPTER_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);
const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

// ---------------------------------------------------------------------------
// Internal Helpers (Zero Date API)
// ---------------------------------------------------------------------------

function addFinding(
  findings: PreTripReadinessFinding[],
  code: PreTripReadinessErrorCode,
  domain: ReadinessDomain,
  severity: ReadinessIssueSeverity,
  path: string,
  message: string,
): void {
  findings.push({ code, domain, severity, path, message });
}

function finalize<T>(
  value: T,
  findings: PreTripReadinessFinding[],
): PreTripReadinessValidationResult<T> {
  const blocking = findings.filter((f) => f.severity === 'blocking');
  if (blocking.length === 0 && findings.length === 0) {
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
  findings: PreTripReadinessFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, PreTripReadinessErrorCode.HostileInput, 'policy', 'blocking', path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, PreTripReadinessErrorCode.PayloadOversized, 'policy', 'blocking', path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, PreTripReadinessErrorCode.PayloadOversized, 'policy', 'blocking', path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, PreTripReadinessErrorCode.HostileInput, 'policy', 'blocking', path, 'Circular reference rejected.');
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
      addFinding(findings, PreTripReadinessErrorCode.HostileInput, 'policy', 'blocking', path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, PreTripReadinessErrorCode.HostileInput, 'policy', 'blocking', path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, PreTripReadinessErrorCode.HostileInput, 'policy', 'blocking', `${path}.${key}`, `Forbidden prototype pollution key "${key}".`);
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, PreTripReadinessErrorCode.ClientAuthClaimForbidden, 'policy', 'blocking', `${path}.${key}`, `Client-controlled bypass key "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, PreTripReadinessErrorCode.HostileInput, 'policy', 'blocking', `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  domain: ReadinessDomain,
  path: string,
  findings: PreTripReadinessFinding[],
  nullable = false,
  code: PreTripReadinessErrorCode = PreTripReadinessErrorCode.InvalidIdentifier,
): string | null {
  if (value === null && nullable) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    CONTROL_CHAR_RE.test(value) ||
    !STRICT_ID_RE.test(value)
  ) {
    addFinding(findings, code, domain, 'blocking', path, 'Expected strict non-empty ASCII identifier.');
    return null;
  }
  return value;
}

function checkTenantId(
  value: unknown,
  expectedTenantId: TenantId,
  domain: ReadinessDomain,
  path: string,
  findings: PreTripReadinessFinding[],
): void {
  const id = checkStrictId(value, domain, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, PreTripReadinessErrorCode.CrossTenantReference, domain, 'blocking', path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkText(
  value: unknown,
  domain: ReadinessDomain,
  path: string,
  findings: PreTripReadinessFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_READINESS_REASON_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, domain, 'blocking', path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, PreTripReadinessErrorCode.PayloadOversized, domain, 'blocking', path, `Text exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, domain, 'blocking', path, `Text must be at least ${minLen} chars.`);
    return null;
  }
  return value;
}

function checkSha256(
  value: unknown,
  domain: ReadinessDomain,
  path: string,
  findings: PreTripReadinessFinding[],
): void {
  if (typeof value !== 'string' || !SHA256_HEX_RE.test(value)) {
    addFinding(findings, PreTripReadinessErrorCode.DocumentInvalid, domain, 'blocking', path, 'Expected lowercase 64-char SHA-256 hex digest.');
  }
}

function checkIsoUtc(
  value: unknown,
  domain: ReadinessDomain,
  path: string,
  findings: PreTripReadinessFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidTimestamp, domain, 'blocking', path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  domain: ReadinessDomain,
  path: string,
  findings: PreTripReadinessFinding[],
  code: PreTripReadinessErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, domain, 'blocking', path, message);
}

function checkNonAiActorKind(
  value: unknown,
  domain: ReadinessDomain,
  path: string,
  findings: PreTripReadinessFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, PreTripReadinessErrorCode.AiActorForbidden, domain, 'blocking', path, 'AI agents cannot hold readiness authority (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, domain, 'blocking', path, 'Invalid ActorKind.');
  }
}

function checkRequiredAuthorities(
  ctx: PreTripReadinessValidationContext,
  findings: PreTripReadinessFinding[],
): void {
  if (!ctx.requireAvailableAuthorities) return;
  for (const key of ctx.requireAvailableAuthorities) {
    const state = ctx.authorities?.[key] ?? 'unavailable';
    if (state !== 'available') {
      addFinding(
        findings,
        PreTripReadinessErrorCode.AuthorityUnavailable,
        'policy',
        'blocking',
        `authorities.${key}`,
        `Required authority "${key}" is "${state}"; failing closed.`,
      );
    }
  }
}

function checkDocumentRef(
  raw: unknown,
  domain: ReadinessDomain,
  path: string,
  ctx: PreTripReadinessValidationContext,
  findings: PreTripReadinessFinding[],
): boolean {
  if (!isPlainRecord(raw)) {
    addFinding(findings, PreTripReadinessErrorCode.DocumentInvalid, domain, 'blocking', path, 'Document reference must be a plain object.');
    return false;
  }
  checkStrictId(raw.evidenceRefId, domain, `${path}.evidenceRefId`, findings, false, PreTripReadinessErrorCode.DocumentInvalid);
  checkTenantId(raw.tenantId, ctx.expectedTenantId, domain, `${path}.tenantId`, findings);
  checkText(raw.documentKind, domain, `${path}.documentKind`, findings, { maxLen: 64 });
  checkText(raw.referenceCode, domain, `${path}.referenceCode`, findings, { maxLen: 128 });
  checkSha256(raw.digestSha256, domain, `${path}.digestSha256`, findings);
  const capturedUtc = checkIsoUtc(raw.capturedAtUtc, domain, `${path}.capturedAtUtc`, findings);
  if (raw.validUntilDateIso !== null) {
    if (!isValidIsoDateOnly(raw.validUntilDateIso)) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidDate, domain, 'blocking', `${path}.validUntilDateIso`, 'Expected strict YYYY-MM-DD date.');
    } else if (isValidIsoDateOnly(ctx.currentAsOfDateIso) && raw.validUntilDateIso < ctx.currentAsOfDateIso) {
      addFinding(findings, PreTripReadinessErrorCode.DocumentExpired, domain, 'blocking', `${path}.validUntilDateIso`, `Document expired on ${raw.validUntilDateIso}.`);
    }
  }
  if (typeof raw.verificationState !== 'string' || !VERIF_STATES.has(raw.verificationState)) {
    addFinding(findings, PreTripReadinessErrorCode.DocumentInvalid, domain, 'blocking', `${path}.verificationState`, 'Invalid verificationState.');
  } else if (raw.verificationState !== 'verified_actor_ref') {
    addFinding(findings, PreTripReadinessErrorCode.MissingMandatoryEvidence, domain, 'blocking', `${path}.verificationState`, `Document verificationState "${raw.verificationState}" is not verified.`);
  }
  if (typeof raw.storageAvailability !== 'string' || !ADAPTER_STATES.has(raw.storageAvailability)) {
    addFinding(findings, PreTripReadinessErrorCode.DocumentInvalid, domain, 'blocking', `${path}.storageAvailability`, 'Invalid storageAvailability.');
  }
  checkLiteralFlag(raw.isLiveVerified, false, domain, `${path}.isLiveVerified`, findings, PreTripReadinessErrorCode.NonClaimBoundaryViolation, 'Documents are not live-verified in P9.08.');

  if (
    capturedUtc !== null &&
    isValidIsoUtcTimestamp(ctx.currentAsOfUtc) &&
    ctx.policy !== undefined &&
    Number.isSafeInteger(ctx.policy.maxEvidenceAgeMinutes) &&
    ctx.policy.maxEvidenceAgeMinutes > 0
  ) {
    const ageSec = isoUtcToEpochSeconds(ctx.currentAsOfUtc) - isoUtcToEpochSeconds(capturedUtc);
    if (ageSec < 0) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidChronology, domain, 'blocking', `${path}.capturedAtUtc`, 'Evidence timestamp cannot be in the future relative to currentAsOfUtc.');
    } else if (ageSec > ctx.policy.maxEvidenceAgeMinutes * 60) {
      addFinding(findings, PreTripReadinessErrorCode.StaleEvidence, domain, 'blocking', `${path}.capturedAtUtc`, `Evidence is older than maxEvidenceAgeMinutes (${ctx.policy.maxEvidenceAgeMinutes}).`);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Public Authority & Idempotency Helpers
// ---------------------------------------------------------------------------

export function assertPreTripReadinessAuthorityAvailable(
  authority: keyof PreTripReadinessAuthorityAvailability,
  ctx: PreTripReadinessValidationContext,
): PreTripReadinessValidationResult<keyof PreTripReadinessAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: PreTripReadinessErrorCode.AuthorityUnavailable,
          domain: 'policy' as const,
          severity: 'blocking' as const,
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

export function evaluatePreTripReadinessIdempotency(
  incoming: PreTripReadinessIdempotencyRecord,
  priorRecords: readonly PreTripReadinessIdempotencyRecord[],
): PreTripReadinessIdempotencyOutcome {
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
          ? PreTripReadinessErrorCode.IdempotencyPayloadConflict
          : PreTripReadinessErrorCode.DuplicateOperationId,
        domain: 'policy',
        severity: 'blocking',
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
// Comprehensive Readiness Evaluation Engine (Pure, Fail-Closed)
// ---------------------------------------------------------------------------

export function evaluatePreTripReadiness(
  raw: unknown,
  ctx: PreTripReadinessValidationContext,
): PreTripReadinessEvaluation {
  const findings: PreTripReadinessFinding[] = [];
  const rawId =
    isPlainRecord(raw) && typeof raw.assessmentId === 'string'
      ? raw.assessmentId
      : 'invalid-assessment';

  if (!scanHostileInput(raw, 'assessment', findings)) {
    return Object.freeze({
      assessmentId: rawId,
      tenantId: ctx.expectedTenantId,
      computedStatus: 'BLOCKED',
      blockingIssues: Object.freeze(findings),
      warnings: Object.freeze([] as const),
      isReadyAssessment: false,
      authorizesDispatch: false,
      isLiveInspection: false,
      stockPosted: false,
      warehousePostingEnabled: false,
    });
  }

  checkRequiredAuthorities(ctx, findings);

  // Policy context is mandatory (fail closed when missing or invalid)
  if (!ctx.policy) {
    addFinding(findings, PreTripReadinessErrorCode.MissingPolicyContext, 'policy', 'blocking', 'context.policy', 'ReadinessPolicyContext is required; failing closed.');
  } else {
    if (ctx.policy.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, PreTripReadinessErrorCode.CrossTenantReference, 'policy', 'blocking', 'context.policy.tenantId', 'Policy tenant mismatch.');
    }
    if (
      !Number.isSafeInteger(ctx.policy.maxEvidenceAgeMinutes) ||
      ctx.policy.maxEvidenceAgeMinutes < 1 ||
      ctx.policy.maxEvidenceAgeMinutes > MAX_EVIDENCE_AGE_MINUTES_CAP
    ) {
      addFinding(findings, PreTripReadinessErrorCode.MissingPolicyContext, 'policy', 'blocking', 'context.policy.maxEvidenceAgeMinutes', 'Invalid maxEvidenceAgeMinutes.');
    }
    if (!ctx.policy.policyRatified) {
      addFinding(findings, PreTripReadinessErrorCode.MissingPolicyContext, 'policy', 'blocking', 'context.policy.policyRatified', 'Unratified readiness policy blocks READY_ASSESSMENT.');
    }
    for (let i = 0; i < ctx.policy.requiredSafetyItems.length; i += 1) {
      const reqItem = ctx.policy.requiredSafetyItems[i];
      if (!SAFETY_ITEM_CODES.has(reqItem)) {
        addFinding(findings, PreTripReadinessErrorCode.UnknownChecklistRequirement, 'policy', 'blocking', `context.policy.requiredSafetyItems[${i}]`, `Unknown checklist requirement "${String(reqItem)}".`);
      }
    }
  }

  const a = raw as Record<string, unknown>;
  if (a.contractVersion !== PRE_TRIP_READINESS_CONTRACT_VERSION) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'policy', 'blocking', 'assessment.contractVersion', `Expected "${PRE_TRIP_READINESS_CONTRACT_VERSION}".`);
  }
  checkStrictId(a.assessmentId, 'policy', 'assessment.assessmentId', findings);
  checkTenantId(a.tenantId, ctx.expectedTenantId, 'policy', 'assessment.tenantId', findings);
  checkStrictId(a.vanTripId, 'policy', 'assessment.vanTripId', findings);

  const tripStart = checkIsoUtc(a.plannedTripStartUtc, 'policy', 'assessment.plannedTripStartUtc', findings);
  const tripEnd = checkIsoUtc(a.plannedTripEndUtc, 'policy', 'assessment.plannedTripEndUtc', findings);
  if (tripStart !== null && tripEnd !== null && compareIsoUtc(tripStart, tripEnd) >= 0) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidChronology, 'policy', 'blocking', 'assessment.plannedTripEndUtc', 'plannedTripEndUtc must be strictly after plannedTripStartUtc.');
  }
  checkIsoUtc(a.assessedAtUtc, 'policy', 'assessment.assessedAtUtc', findings);
  checkStrictId(a.assessedByActorId, 'policy', 'assessment.assessedByActorId', findings);
  checkNonAiActorKind(a.assessedByActorKind, 'policy', 'assessment.assessedByActorKind', findings);
  checkStrictId(a.reviewedByActorId, 'policy', 'assessment.reviewedByActorId', findings, true);
  if (typeof a.status !== 'string' || !READINESS_STATUSES.has(a.status as PreTripReadinessStatus)) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidStatus, 'policy', 'blocking', 'assessment.status', 'Invalid readiness status.');
  }
  checkText(a.statusReason, 'policy', 'assessment.statusReason', findings, { nullable: true, minLen: 3 });
  checkStrictId(a.supersedesAssessmentId, 'policy', 'assessment.supersedesAssessmentId', findings, true);

  if (!Array.isArray(a.reassessmentHistory)) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'policy', 'blocking', 'assessment.reassessmentHistory', 'reassessmentHistory must be an array.');
  } else if (a.reassessmentHistory.length > MAX_READINESS_HISTORY_ENTRIES) {
    addFinding(findings, PreTripReadinessErrorCode.PayloadOversized, 'policy', 'blocking', 'assessment.reassessmentHistory', 'reassessmentHistory exceeds cap.');
  } else {
    for (let i = 0; i < a.reassessmentHistory.length; i += 1) {
      const h: unknown = a.reassessmentHistory[i];
      if (!isPlainRecord(h)) {
        addFinding(findings, PreTripReadinessErrorCode.InvalidReassessment, 'policy', 'blocking', `assessment.reassessmentHistory[${i}]`, 'History entry must be a plain object.');
        continue;
      }
      const pId = checkStrictId(h.priorAssessmentId, 'policy', `assessment.reassessmentHistory[${i}].priorAssessmentId`, findings);
      if (pId !== null && pId === a.assessmentId) {
        addFinding(findings, PreTripReadinessErrorCode.InvalidReassessment, 'policy', 'blocking', `assessment.reassessmentHistory[${i}].priorAssessmentId`, 'Assessment cannot supersede itself.');
      }
      checkIsoUtc(h.supersededAtUtc, 'policy', `assessment.reassessmentHistory[${i}].supersededAtUtc`, findings);
      checkText(h.reason, 'policy', `assessment.reassessmentHistory[${i}].reason`, findings, { minLen: 3 });
    }
  }

  // 1. Vehicle Readiness
  let vehicleRefId: string | null = null;
  if (!isPlainRecord(a.vehicle)) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'vehicle', 'blocking', 'assessment.vehicle', 'vehicle section is required.');
  } else {
    const v = a.vehicle;
    vehicleRefId = checkStrictId(v.vehicleRefId, 'vehicle', 'assessment.vehicle.vehicleRefId', findings);
    checkStrictId(v.readinessCheckId, 'vehicle', 'assessment.vehicle.readinessCheckId', findings, true);
    if (typeof v.registryStatus !== 'string' || !VEHICLE_STATUSES.has(v.registryStatus as VehicleRegistryStatus)) {
      addFinding(findings, PreTripReadinessErrorCode.VehicleUnavailable, 'vehicle', 'blocking', 'assessment.vehicle.registryStatus', 'Invalid vehicle status.');
    } else if (v.registryStatus !== 'active') {
      addFinding(findings, PreTripReadinessErrorCode.VehicleUnavailable, 'vehicle', 'blocking', 'assessment.vehicle.registryStatus', `Vehicle status "${v.registryStatus}" blocks readiness.`);
    }
    if (typeof v.availabilityState !== 'string' || BLOCKED_VEHICLE_AVAILABILITIES.has(v.availabilityState as VehicleAvailabilityState)) {
      addFinding(findings, PreTripReadinessErrorCode.VehicleUnavailable, 'vehicle', 'blocking', 'assessment.vehicle.availabilityState', `Vehicle availability "${String(v.availabilityState)}" blocks readiness.`);
    }
    if (ctx.requireVehicleContext && !ctx.vehicle) {
      addFinding(findings, PreTripReadinessErrorCode.VehicleUnavailable, 'vehicle', 'blocking', 'context.vehicle', 'Vehicle registry context is required.');
    } else if (ctx.vehicle) {
      if (ctx.vehicle.tenantId !== ctx.expectedTenantId) {
        addFinding(findings, PreTripReadinessErrorCode.CrossTenantReference, 'vehicle', 'blocking', 'context.vehicle.tenantId', 'Vehicle tenant mismatch.');
      }
      if (vehicleRefId !== null && ctx.vehicle.vehicleRef.vehicleRefId !== vehicleRefId) {
        addFinding(findings, PreTripReadinessErrorCode.VehicleUnavailable, 'vehicle', 'blocking', 'assessment.vehicle.vehicleRefId', 'Vehicle ID mismatch with registry.');
      }
      if (ctx.vehicle.status !== 'active' || BLOCKED_VEHICLE_AVAILABILITIES.has(ctx.vehicle.availability)) {
        addFinding(findings, PreTripReadinessErrorCode.VehicleUnavailable, 'vehicle', 'blocking', 'context.vehicle.status', 'Registry vehicle is unavailable/retired.');
      }
    }

    if (v.registrationDoc === null) {
      addFinding(findings, PreTripReadinessErrorCode.MissingMandatoryEvidence, 'vehicle', 'blocking', 'assessment.vehicle.registrationDoc', 'Registration document reference is mandatory.');
    } else {
      checkDocumentRef(v.registrationDoc, 'vehicle', 'assessment.vehicle.registrationDoc', ctx, findings);
    }
    if (v.maintenanceInspectionDoc === null) {
      addFinding(findings, PreTripReadinessErrorCode.MissingMandatoryEvidence, 'vehicle', 'blocking', 'assessment.vehicle.maintenanceInspectionDoc', 'Maintenance/inspection document reference is mandatory.');
    } else {
      checkDocumentRef(v.maintenanceInspectionDoc, 'vehicle', 'assessment.vehicle.maintenanceInspectionDoc', ctx, findings);
    }
    if (v.capacityCompatible !== true) {
      addFinding(findings, PreTripReadinessErrorCode.CapacityIncompatible, 'vehicle', 'blocking', 'assessment.vehicle.capacityCompatible', 'Vehicle capacity is not confirmed compatible.');
    }

    if (!Array.isArray(v.activeBlockingDefects)) {
      addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'vehicle', 'blocking', 'assessment.vehicle.activeBlockingDefects', 'activeBlockingDefects must be an array.');
    } else if (v.activeBlockingDefects.length > MAX_READINESS_DEFECTS) {
      addFinding(findings, PreTripReadinessErrorCode.PayloadOversized, 'vehicle', 'blocking', 'assessment.vehicle.activeBlockingDefects', 'Exceeds max defects.');
    } else if (v.activeBlockingDefects.length > 0) {
      addFinding(findings, PreTripReadinessErrorCode.VehicleDefectBlocked, 'vehicle', 'blocking', 'assessment.vehicle.activeBlockingDefects', `${v.activeBlockingDefects.length} active blocking defect(s) prevent readiness.`);
    }

    if (!Array.isArray(v.safetyChecklist) || v.safetyChecklist.length > MAX_READINESS_ITEMS) {
      addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'vehicle', 'blocking', 'assessment.vehicle.safetyChecklist', 'Invalid safetyChecklist array.');
    } else {
      const seenItems = new Map<string, string>();
      for (let i = 0; i < v.safetyChecklist.length; i += 1) {
        const it: unknown = v.safetyChecklist[i];
        const ip = `assessment.vehicle.safetyChecklist[${i}]`;
        if (!isPlainRecord(it)) {
          addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'vehicle', 'blocking', ip, 'Checklist item must be plain object.');
          continue;
        }
        if (typeof it.itemCode !== 'string' || !SAFETY_ITEM_CODES.has(it.itemCode as SafetyChecklistItemCode)) {
          addFinding(findings, PreTripReadinessErrorCode.UnknownChecklistRequirement, 'vehicle', 'blocking', `${ip}.itemCode`, `Unknown safety checklist item "${String(it.itemCode)}".`);
          continue;
        }
        if (seenItems.has(it.itemCode)) {
          addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'vehicle', 'blocking', `${ip}.itemCode`, `Duplicate safety item "${it.itemCode}".`);
          continue;
        }
        if (typeof it.outcome !== 'string' || !CHECKLIST_OUTCOMES.has(it.outcome as ChecklistOutcome)) {
          addFinding(findings, PreTripReadinessErrorCode.SafetyCheckFailed, 'vehicle', 'blocking', `${ip}.outcome`, 'Invalid checklist outcome.');
          continue;
        }
        seenItems.set(it.itemCode, it.outcome);
        if (it.outcome !== 'pass') {
          addFinding(
            findings,
            PreTripReadinessErrorCode.SafetyCheckFailed,
            'vehicle',
            it.mandatory === true ? 'blocking' : 'warning',
            `${ip}.outcome`,
            `Safety item "${it.itemCode}" outcome is "${it.outcome}".`,
          );
        }
      }
      if (ctx.policy) {
        for (const reqCode of ctx.policy.requiredSafetyItems) {
          if (SAFETY_ITEM_CODES.has(reqCode) && seenItems.get(reqCode) !== 'pass') {
            addFinding(
              findings,
              PreTripReadinessErrorCode.SafetyCheckFailed,
              'vehicle',
              'blocking',
              `assessment.vehicle.safetyChecklist`,
              `Required policy safety item "${reqCode}" missing or not passed.`,
            );
          }
        }
      }
    }
  }

  // 2. Personnel Readiness
  if (!isPlainRecord(a.personnel)) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'personnel', 'blocking', 'assessment.personnel', 'personnel section is required.');
  } else {
    const p = a.personnel;
    const fleetCtx: FleetValidationContext = {
      expectedTenantId: ctx.expectedTenantId,
      currentAsOfDateIso: ctx.currentAsOfDateIso,
      currentAsOfUtc: ctx.currentAsOfUtc,
    };
    if (p.driverRef === null) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidPersonnelAssignment, 'personnel', 'blocking', 'assessment.personnel.driverRef', 'Verified driverRef is mandatory.');
    } else {
      const dRes = validateDriverAssignmentRef(p.driverRef, fleetCtx, vehicleRefId ?? undefined);
      if (!dRes.ok) {
        for (const f of dRes.findings) {
          addFinding(findings, PreTripReadinessErrorCode.InvalidPersonnelAssignment, 'personnel', 'blocking', f.path, f.message);
        }
      }
    }
    if (p.requireSalesmanAssignment === true && p.salesmanRef === null) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidPersonnelAssignment, 'personnel', 'blocking', 'assessment.personnel.salesmanRef', 'Salesman assignment is required.');
    } else if (p.salesmanRef !== null) {
      const sRes = validateSalesmanAssignmentRef(p.salesmanRef, fleetCtx, vehicleRefId ?? undefined);
      if (!sRes.ok) {
        for (const f of sRes.findings) {
          addFinding(findings, PreTripReadinessErrorCode.InvalidPersonnelAssignment, 'personnel', 'blocking', f.path, f.message);
        }
      }
    }
    const fromUtc = checkIsoUtc(p.assignmentValidFromUtc, 'personnel', 'assessment.personnel.assignmentValidFromUtc', findings);
    const untilUtc = checkIsoUtc(p.assignmentValidUntilUtc, 'personnel', 'assessment.personnel.assignmentValidUntilUtc', findings);
    if (fromUtc !== null && untilUtc !== null && compareIsoUtc(fromUtc, untilUtc) >= 0) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidChronology, 'personnel', 'blocking', 'assessment.personnel.assignmentValidUntilUtc', 'Assignment validity end must follow start.');
    }
    if (fromUtc !== null && untilUtc !== null && tripStart !== null && tripEnd !== null) {
      if (compareIsoUtc(fromUtc, tripStart) > 0 || compareIsoUtc(untilUtc, tripEnd) < 0) {
        addFinding(findings, PreTripReadinessErrorCode.InvalidPersonnelAssignment, 'personnel', 'blocking', 'assessment.personnel.assignmentValidFromUtc', 'Personnel assignment does not cover planned trip window.');
      }
    }
    if (!Array.isArray(p.qualificationDocs)) {
      addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'personnel', 'blocking', 'assessment.personnel.qualificationDocs', 'qualificationDocs must be an array.');
    } else {
      if (ctx.policy?.requireQualificationDocs && p.qualificationDocs.length === 0) {
        addFinding(findings, PreTripReadinessErrorCode.MissingMandatoryEvidence, 'personnel', 'blocking', 'assessment.personnel.qualificationDocs', 'Policy requires verified qualification documents.');
      }
      for (let i = 0; i < p.qualificationDocs.length; i += 1) {
        checkDocumentRef(p.qualificationDocs[i], 'personnel', `assessment.personnel.qualificationDocs[${i}]`, ctx, findings);
      }
    }
    checkLiteralFlag(p.hasCanonicalP5EmployeeId, false, 'personnel', 'assessment.personnel.hasCanonicalP5EmployeeId', findings, PreTripReadinessErrorCode.NonClaimBoundaryViolation, 'No canonical P5 EmployeeId exists.');
    checkLiteralFlag(p.isLiveHrDirectoryBacked, false, 'personnel', 'assessment.personnel.isLiveHrDirectoryBacked', findings, PreTripReadinessErrorCode.NonClaimBoundaryViolation, 'No live HR directory exists.');
  }

  // 3. Route Readiness
  if (!isPlainRecord(a.route)) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'route', 'blocking', 'assessment.route', 'route section is required.');
  } else {
    const rt = a.route;
    const terrId = checkStrictId(rt.territoryId, 'route', 'assessment.route.territoryId', findings, false, PreTripReadinessErrorCode.InvalidRouteReference);
    const routeVerId = checkStrictId(rt.routeVersionId, 'route', 'assessment.route.routeVersionId', findings, false, PreTripReadinessErrorCode.InvalidRouteReference);
    if (!Array.isArray(rt.plannedVisitIds) || rt.plannedVisitIds.length > MAX_READINESS_VISITS) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidRouteReference, 'route', 'blocking', 'assessment.route.plannedVisitIds', 'Invalid plannedVisitIds array.');
    } else if (ctx.plannedVisits) {
      const visitMap = new Map<string, CustomerVisitRecord>();
      for (const v of ctx.plannedVisits) visitMap.set(v.visitId, v);
      for (let i = 0; i < rt.plannedVisitIds.length; i += 1) {
        const vid: unknown = rt.plannedVisitIds[i];
        const vRec = typeof vid === 'string' ? visitMap.get(vid) : undefined;
        if (!vRec) {
          addFinding(findings, PreTripReadinessErrorCode.InvalidRouteReference, 'route', 'blocking', `assessment.route.plannedVisitIds[${i}]`, `Planned visit "${String(vid)}" not found in supplied visits.`);
        } else if (vRec.tenantId !== ctx.expectedTenantId) {
          addFinding(findings, PreTripReadinessErrorCode.CrossTenantReference, 'route', 'blocking', `assessment.route.plannedVisitIds[${i}]`, 'Planned visit tenant mismatch.');
        } else if (routeVerId && vRec.routeVersionId !== routeVerId) {
          addFinding(findings, PreTripReadinessErrorCode.InvalidRouteReference, 'route', 'blocking', `assessment.route.plannedVisitIds[${i}]`, 'Planned visit does not match routeVersionId.');
        }
      }
    }
    if (rt.routeVehicleCompatible !== true) {
      addFinding(findings, PreTripReadinessErrorCode.RouteVehicleIncompatible, 'route', 'blocking', 'assessment.route.routeVehicleCompatible', 'Route/vehicle compatibility not confirmed.');
    }
    if (rt.routeInformationComplete !== true) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidRouteReference, 'route', 'blocking', 'assessment.route.routeInformationComplete', 'Route information is incomplete.');
    }
    if (rt.routeStatusVerified !== true) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidRouteReference, 'route', 'blocking', 'assessment.route.routeStatusVerified', 'Route status not verified.');
    }
    if (ctx.requireRouteContext && !ctx.route) {
      addFinding(findings, PreTripReadinessErrorCode.InvalidRouteReference, 'route', 'blocking', 'context.route', 'Route context is required.');
    } else if (ctx.route) {
      if (ctx.route.tenantId !== ctx.expectedTenantId) {
        addFinding(findings, PreTripReadinessErrorCode.CrossTenantReference, 'route', 'blocking', 'context.route.tenantId', 'Route tenant mismatch.');
      }
      if ((routeVerId && ctx.route.routeVersionId !== routeVerId) || (terrId && ctx.route.territoryId !== terrId)) {
        addFinding(findings, PreTripReadinessErrorCode.InvalidRouteReference, 'route', 'blocking', 'assessment.route.routeVersionId', 'Route/territory mismatch with supplied route.');
      }
      if (ctx.route.status !== 'active') {
        addFinding(findings, PreTripReadinessErrorCode.InvalidRouteReference, 'route', 'blocking', 'context.route.status', `Route status "${ctx.route.status}" is not active.`);
      }
    }
  }

  // 4. Stock & Loading Readiness
  if (!isPlainRecord(a.stockAndLoading)) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'stock_loading', 'blocking', 'assessment.stockAndLoading', 'stockAndLoading section is required.');
  } else {
    const sl = a.stockAndLoading;
    const loadId = checkStrictId(sl.loadRequestId, 'stock_loading', 'assessment.stockAndLoading.loadRequestId', findings, true);
    if (sl.loadingStatus !== null && (typeof sl.loadingStatus !== 'string' || !LOADING_STATUSES.has(sl.loadingStatus as VanLoadingStatus))) {
      addFinding(findings, PreTripReadinessErrorCode.IncompleteLoadingVerification, 'stock_loading', 'blocking', 'assessment.stockAndLoading.loadingStatus', 'Invalid loadingStatus.');
    }
    if (sl.loadingVerificationComplete !== true || (sl.loadingStatus !== 'VERIFIED' && sl.loadingStatus !== 'READY_FOR_DISPATCH')) {
      addFinding(findings, PreTripReadinessErrorCode.IncompleteLoadingVerification, 'stock_loading', 'blocking', 'assessment.stockAndLoading.loadingVerificationComplete', 'Loading verification must be complete (VERIFIED or READY_FOR_DISPATCH).');
    }
    if (ctx.requireLoadingContext && !ctx.loadingRequest) {
      addFinding(findings, PreTripReadinessErrorCode.IncompleteLoadingVerification, 'stock_loading', 'blocking', 'context.loadingRequest', 'Loading request context is required.');
    } else if (ctx.loadingRequest) {
      if (ctx.loadingRequest.tenantId !== ctx.expectedTenantId) {
        addFinding(findings, PreTripReadinessErrorCode.CrossTenantReference, 'stock_loading', 'blocking', 'context.loadingRequest.tenantId', 'Loading request tenant mismatch.');
      }
      if (loadId && ctx.loadingRequest.loadRequestId !== loadId) {
        addFinding(findings, PreTripReadinessErrorCode.IncompleteLoadingVerification, 'stock_loading', 'blocking', 'assessment.stockAndLoading.loadRequestId', 'loadRequestId mismatch with context.');
      }
      if (ctx.loadingRequest.status !== 'VERIFIED' && ctx.loadingRequest.status !== 'READY_FOR_DISPATCH') {
        addFinding(findings, PreTripReadinessErrorCode.IncompleteLoadingVerification, 'stock_loading', 'blocking', 'context.loadingRequest.status', `Loading status "${ctx.loadingRequest.status}" is not verified.`);
      }
    }
    if (ctx.stockSnapshot && ctx.stockSnapshot.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, PreTripReadinessErrorCode.CrossTenantReference, 'stock_loading', 'blocking', 'context.stockSnapshot.tenantId', 'Stock snapshot tenant mismatch.');
    }
    if (ctx.stockReconciliation && ctx.stockReconciliation.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, PreTripReadinessErrorCode.CrossTenantReference, 'stock_loading', 'blocking', 'context.stockReconciliation.tenantId', 'Stock reconciliation tenant mismatch.');
    }
    if (typeof sl.unresolvedMandatoryDiscrepancies !== 'number' || !Number.isSafeInteger(sl.unresolvedMandatoryDiscrepancies) || sl.unresolvedMandatoryDiscrepancies < 0) {
      addFinding(findings, PreTripReadinessErrorCode.UnresolvedStockDiscrepancy, 'stock_loading', 'blocking', 'assessment.stockAndLoading.unresolvedMandatoryDiscrepancies', 'Expected non-negative safe integer.');
    } else if (sl.unresolvedMandatoryDiscrepancies > 0) {
      addFinding(findings, PreTripReadinessErrorCode.UnresolvedStockDiscrepancy, 'stock_loading', 'blocking', 'assessment.stockAndLoading.unresolvedMandatoryDiscrepancies', `${sl.unresolvedMandatoryDiscrepancies} unresolved mandatory stock discrepancy(ies).`);
    }
    if (sl.missingStockWarning === true) {
      addFinding(findings, PreTripReadinessErrorCode.UnresolvedStockDiscrepancy, 'stock_loading', 'warning', 'assessment.stockAndLoading.missingStockWarning', 'Missing stock warning present.');
    }
    if (sl.damagedStockWarning === true) {
      addFinding(findings, PreTripReadinessErrorCode.UnresolvedStockDiscrepancy, 'stock_loading', 'warning', 'assessment.stockAndLoading.damagedStockWarning', 'Damaged stock warning present.');
    }
    if (sl.expiredStockWarning === true) {
      addFinding(findings, PreTripReadinessErrorCode.UnresolvedStockDiscrepancy, 'stock_loading', 'warning', 'assessment.stockAndLoading.expiredStockWarning', 'Expired stock warning present.');
    }
    if (sl.quarantinedStockWarning === true) {
      addFinding(findings, PreTripReadinessErrorCode.UnresolvedStockDiscrepancy, 'stock_loading', 'warning', 'assessment.stockAndLoading.quarantinedStockWarning', 'Quarantined stock warning present.');
    }
    checkLiteralFlag(sl.createsStockAuthority, false, 'stock_loading', 'assessment.stockAndLoading.createsStockAuthority', findings, PreTripReadinessErrorCode.StockAuthorityForbidden, 'Readiness cannot create stock authority.');
    checkLiteralFlag(sl.determinesSellableInventory, false, 'stock_loading', 'assessment.stockAndLoading.determinesSellableInventory', findings, PreTripReadinessErrorCode.StockAuthorityForbidden, 'Readiness cannot determine sellable inventory.');
  }

  // Root evidenceRefs & non-claims
  if (!Array.isArray(a.evidenceRefs)) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'policy', 'blocking', 'assessment.evidenceRefs', 'evidenceRefs must be an array.');
  } else if (a.evidenceRefs.length > MAX_READINESS_EVIDENCE_REFS) {
    addFinding(findings, PreTripReadinessErrorCode.PayloadOversized, 'policy', 'blocking', 'assessment.evidenceRefs', 'evidenceRefs exceeds cap.');
  } else {
    for (let i = 0; i < a.evidenceRefs.length; i += 1) {
      checkDocumentRef(a.evidenceRefs[i], 'policy', `assessment.evidenceRefs[${i}]`, ctx, findings);
    }
  }

  if (typeof a.version !== 'number' || !Number.isSafeInteger(a.version) || a.version < 1) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidVersion, 'policy', 'blocking', 'assessment.version', 'Expected safe integer >= 1.');
  }
  checkLiteralFlag(a.authorizesDispatch, false, 'policy', 'assessment.authorizesDispatch', findings, PreTripReadinessErrorCode.DispatchAuthorizationForbidden, 'READY_ASSESSMENT never authorizes dispatch.');
  checkLiteralFlag(a.isLiveInspection, false, 'policy', 'assessment.isLiveInspection', findings, PreTripReadinessErrorCode.NonClaimBoundaryViolation, 'No live inspection exists in P9.08.');
  checkLiteralFlag(a.stockPosted, false, 'policy', 'assessment.stockPosted', findings, PreTripReadinessErrorCode.StockAuthorityForbidden, 'Readiness never posts stock.');
  checkLiteralFlag(a.enablesWarehousePosting, false, 'policy', 'assessment.enablesWarehousePosting', findings, PreTripReadinessErrorCode.StockAuthorityForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(a.providesConcurrencySafety, false, 'policy', 'assessment.providesConcurrencySafety', findings, PreTripReadinessErrorCode.NonClaimBoundaryViolation, 'Pure contract provides no concurrency safety.');

  const blocking = findings.filter((f) => f.severity === 'blocking');
  const warnings = findings.filter((f) => f.severity === 'warning');
  const warningsBlock = ctx.policy !== undefined && !ctx.policy.allowReadyWithWarnings && warnings.length > 0;

  let computedStatus: PreTripReadinessStatus;
  if (blocking.length > 0 || warningsBlock) {
    const onlyIncomplete =
      blocking.length > 0 &&
      blocking.every(
        (f) =>
          f.code === PreTripReadinessErrorCode.MissingMandatoryEvidence ||
          f.code === PreTripReadinessErrorCode.IncompleteLoadingVerification,
      );
    computedStatus = onlyIncomplete ? 'INCOMPLETE' : 'BLOCKED';
  } else if (a.status === 'READY_FOR_REVIEW' || a.status === 'READY_ASSESSMENT') {
    computedStatus = a.status;
  } else {
    computedStatus = 'READY_FOR_REVIEW';
  }

  return Object.freeze({
    assessmentId: rawId,
    tenantId: ctx.expectedTenantId,
    computedStatus,
    blockingIssues: Object.freeze(blocking),
    warnings: Object.freeze(warnings),
    isReadyAssessment: computedStatus === 'READY_ASSESSMENT' && blocking.length === 0 && !warningsBlock,
    authorizesDispatch: false,
    isLiveInspection: false,
    stockPosted: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateTransitionPreTripReadinessRequest(
  raw: unknown,
  current: PreTripReadinessAssessment,
  ctx: PreTripReadinessValidationContext,
): PreTripReadinessValidationResult<TransitionPreTripReadinessRequest> {
  const findings: PreTripReadinessFinding[] = [];
  if (!scanHostileInput(raw, 'transitionReadiness', findings)) {
    return finalize(raw as TransitionPreTripReadinessRequest, findings);
  }
  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== PRE_TRIP_READINESS_CONTRACT_VERSION) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'policy', 'blocking', 'transitionReadiness.contractVersion', `Expected "${PRE_TRIP_READINESS_CONTRACT_VERSION}".`);
  }
  const opId = checkStrictId(r.operationId, 'policy', 'transitionReadiness.operationId', findings);
  const idemKey = checkStrictId(r.idempotencyKey, 'policy', 'transitionReadiness.idempotencyKey', findings);
  const digest = typeof r.requestDigestSha256 === 'string' && SHA256_HEX_RE.test(r.requestDigestSha256) ? r.requestDigestSha256 : null;
  if (digest === null) {
    addFinding(findings, PreTripReadinessErrorCode.MalformedInput, 'policy', 'blocking', 'transitionReadiness.requestDigestSha256', 'Expected lowercase 64-char SHA-256 hex digest.');
  }
  if (opId !== null && idemKey !== null && digest !== null) {
    if (ctx.priorIdempotencyRecords && ctx.priorIdempotencyRecords.length > 0) {
      const idOut = evaluatePreTripReadinessIdempotency(
        {
          tenantId: ctx.expectedTenantId,
          operationId: opId as PreTripReadinessIdempotencyRecord['operationId'],
          idempotencyKey: idemKey,
          requestDigestSha256: digest,
        },
        ctx.priorIdempotencyRecords,
      );
      if (idOut.kind === 'conflict') findings.push(idOut.finding);
    } else if (ctx.priorOperationIds?.has(opId)) {
      addFinding(findings, PreTripReadinessErrorCode.DuplicateOperationId, 'policy', 'blocking', 'transitionReadiness.operationId', `Duplicate operationId "${opId}".`);
    }
  }
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'policy', 'transitionReadiness.tenantId', findings);
  if (r.assessmentId !== current.assessmentId) {
    addFinding(findings, PreTripReadinessErrorCode.ImmutableFieldViolation, 'policy', 'blocking', 'transitionReadiness.assessmentId', 'assessmentId mismatch.');
  }
  if (typeof r.expectedVersion !== 'number' || r.expectedVersion !== current.version) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidVersion, 'policy', 'blocking', 'transitionReadiness.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  const actorId = checkStrictId(r.requestedByActorId, 'policy', 'transitionReadiness.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'policy', 'transitionReadiness.requestedByActorKind', findings);
  const catOk = typeof r.requestedByActorCategory === 'string' && ACTOR_CATEGORIES.has(r.requestedByActorCategory as ReadinessActorCategory);
  if (!catOk) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidStatus, 'policy', 'blocking', 'transitionReadiness.requestedByActorCategory', 'Invalid actor category.');
  }
  checkIsoUtc(r.requestedAtUtc, 'policy', 'transitionReadiness.requestedAtUtc', findings);

  if (PRE_TRIP_READINESS_TERMINAL_STATUSES.has(current.status)) {
    addFinding(findings, PreTripReadinessErrorCode.TerminalStateLocked, 'policy', 'blocking', 'current.status', `Status "${current.status}" is terminal; reassess using a new assessmentId with supersedesAssessmentId.`);
    return finalize(raw as TransitionPreTripReadinessRequest, findings);
  }

  if (typeof r.targetStatus !== 'string' || !READINESS_STATUSES.has(r.targetStatus as PreTripReadinessStatus)) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidStatus, 'policy', 'blocking', 'transitionReadiness.targetStatus', 'Invalid targetStatus.');
    return finalize(raw as TransitionPreTripReadinessRequest, findings);
  }

  const rule: ReadinessTransitionRuleSpec | undefined = PRE_TRIP_READINESS_TRANSITION_RULES.find(
    (x) => x.fromStatus === current.status && x.toStatus === r.targetStatus,
  );
  if (!rule) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidTransition, 'policy', 'blocking', 'transitionReadiness.targetStatus', `Transition "${current.status}" -> "${r.targetStatus}" is not permitted.`);
    return finalize(raw as TransitionPreTripReadinessRequest, findings);
  }
  if (catOk && !rule.authorizedActorCategories.includes(r.requestedByActorCategory as ReadinessActorCategory)) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidTransition, 'policy', 'blocking', 'transitionReadiness.requestedByActorCategory', `Actor category "${String(r.requestedByActorCategory)}" cannot execute this transition.`);
  }
  if (rule.requiresSodWithAssessor && actorId !== null && actorId === current.assessedByActorId) {
    addFinding(findings, PreTripReadinessErrorCode.SodViolation, 'policy', 'blocking', 'transitionReadiness.requestedByActorId', 'SoD violated: assessor cannot self-approve READY_ASSESSMENT.');
  }
  const reason = checkText(r.reason, 'policy', 'transitionReadiness.reason', findings, { nullable: true, minLen: 3 });
  if (rule.requiresReason && reason === null) {
    addFinding(findings, PreTripReadinessErrorCode.InvalidTransition, 'policy', 'blocking', 'transitionReadiness.reason', `Transition to "${r.targetStatus}" requires a reason.`);
  }
  if (rule.requiresZeroBlockingIssues) {
    const ev = evaluatePreTripReadiness(current, ctx);
    for (const bf of ev.blockingIssues) findings.push(bf);
    if (ctx.policy && !ctx.policy.allowReadyWithWarnings && ev.warnings.length > 0) {
      addFinding(findings, PreTripReadinessErrorCode.UnresolvedStockDiscrepancy, 'stock_loading', 'blocking', 'assessment.warnings', 'Policy disallows READY_ASSESSMENT with active warnings.');
    }
  }

  return finalize(raw as TransitionPreTripReadinessRequest, findings);
}
