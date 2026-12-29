/**
 * P9.04 — Pure, Fail-Closed Route & Territory Management Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/routeTerritoryContracts.ts`:
 * - Hostile-input scanner (`Reflect.ownKeys`, `FORBIDDEN_PROTOTYPE_KEYS`, accessors,
 *   symbols, circular refs, depth/node caps, client-auth/bypass keys).
 * - Strict tenant isolation across root records, territories, routes, stops,
 *   customer mappings, assignments, and evidence refs.
 * - Reuses P9.02 timestamp helpers (`isValidIsoUtcTimestamp`) and P9.03 assignment
 *   validators (`validateAssignmentEffectivePeriod`, `validateDriverAssignmentRef`,
 *   `validateSalesmanAssignmentRef`) without duplicating authority logic.
 * - Territory lifecycle & duplicate normalized code validation.
 * - Route lifecycle, activation prerequisites (active territory in same tenant,
 *   non-empty valid stops, unique stop IDs/sequences, P5 customer verification,
 *   duplicate customer ban unless explicitly allowed by policy).
 * - Customer-to-territory and customer-to-route mapping validation.
 * - Route assignment validation (P9.03 vehicle status/availability/retirement checks,
 *   verified identity refs only, overlapping period detection, reassignment gated by
 *   `P9-OD-04`, silent transfer ban, cancellation checks).
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, or `new Function`.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import type {
  FleetActorCategory,
  FleetAuthorityAvailability,
  VehicleRegistryRecord,
} from './vehicleFleetContracts.ts';
import {
  validateAssignmentEffectivePeriod,
  validateDriverAssignmentRef,
  validateSalesmanAssignmentRef,
  type FleetValidationContext,
} from './vehicleFleetValidators.ts';
import {
  MAX_RT_CODE_LENGTH,
  MAX_RT_EVIDENCE_REFS,
  MAX_RT_STOPS,
  MAX_RT_TEXT_LENGTH,
  MINUTES_PER_UTC_DAY,
  ROUTE_ASSIGNMENT_TRANSITION_RULES,
  ROUTE_TERRITORY_CONTRACT_VERSION,
  ROUTE_TRANSITION_RULES,
  RouteTerritoryErrorCode,
  TERRITORY_TRANSITION_RULES,
  type CancelRouteAssignmentRequest,
  type CreateRouteAssignmentRequest,
  type CreateRouteRequest,
  type CreateTerritoryRequest,
  type CustomerRefVerificationState,
  type CustomerRouteMapping,
  type CustomerTerritoryMapping,
  type ManagedRouteRecord,
  type ManagedRouteStatus,
  type MappingStatus,
  type ReassignRouteRequest,
  type RouteAssignmentRecord,
  type RouteAssignmentStatus,
  type RouteEvidenceKind,
  type RouteStopDefinition,
  type RouteTerritoryAuthorityAvailability,
  type RouteTerritoryEvidenceRef,
  type RouteTerritoryIdempotencyRecord,
  type RouteTransitionDomain,
  type RouteTransitionRuleSpec,
  type TerritoryRecord,
  type TerritoryStatus,
  type TransitionRouteRequest,
  type TransitionTerritoryRequest,
  type UpdateRouteRequest,
  type UpdateTerritoryRequest,
} from './routeTerritoryContracts.ts';

// ---------------------------------------------------------------------------
// Result & Context Shapes
// ---------------------------------------------------------------------------

export interface RouteTerritoryFinding {
  readonly code: RouteTerritoryErrorCode;
  readonly path: string;
  readonly message: string;
}

export type RouteTerritoryValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly RouteTerritoryFinding[] };

export type RouteTerritoryIdempotencyOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay_match'; readonly existing: RouteTerritoryIdempotencyRecord }
  | { readonly kind: 'conflict'; readonly finding: RouteTerritoryFinding };

export interface RouteTerritoryPolicyFlags {
  /** Explicitly allows duplicate customer visits within one route when ratified. */
  readonly allowDuplicateCustomersPerRoute?: boolean;
  /** P9-OD-04: enables route reassignment authority only when explicitly ratified. */
  readonly allowRouteReassignment?: boolean;
}

export interface RouteTerritoryValidationContext {
  readonly expectedTenantId: TenantId;
  readonly currentAsOfUtc?: string;
  readonly existingTerritories?: readonly TerritoryRecord[];
  readonly existingRoutes?: readonly ManagedRouteRecord[];
  readonly existingVehicles?: readonly VehicleRegistryRecord[];
  readonly existingTerritoryMappings?: readonly CustomerTerritoryMapping[];
  readonly existingRouteMappings?: readonly CustomerRouteMapping[];
  readonly existingRouteAssignments?: readonly RouteAssignmentRecord[];
  readonly priorOperationIds?: ReadonlySet<string>;
  readonly priorIdempotencyRecords?: readonly RouteTerritoryIdempotencyRecord[];
  readonly requireAvailableAuthorities?: readonly (keyof RouteTerritoryAuthorityAvailability)[];
  readonly authorities?: Partial<RouteTerritoryAuthorityAvailability>;
  readonly policyFlags?: RouteTerritoryPolicyFlags;
}

// ---------------------------------------------------------------------------
// Constants & Closed Sets
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CODE_RAW_RE = /^[A-Za-z0-9][A-Za-z0-9\s._/-]{0,63}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 10_000;

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'skipconflictcheck',
  'skipp5check',
  'forceactivate',
  'forceassign',
  'isauthorized',
  'serververified',
  'trustedclient',
  'enablewarehouseposting',
  'posttoledger',
]);

const TERRITORY_STATUSES: ReadonlySet<TerritoryStatus> = new Set([
  'draft',
  'active',
  'suspended',
  'retired',
]);
const ROUTE_STATUSES: ReadonlySet<ManagedRouteStatus> = new Set([
  'draft',
  'active',
  'suspended',
  'retired',
]);
const MAPPING_STATUSES: ReadonlySet<MappingStatus> = new Set(['active', 'inactive', 'retired']);
const ROUTE_ASSIGNMENT_STATUSES: ReadonlySet<RouteAssignmentStatus> = new Set([
  'proposed',
  'active',
  'cancelled',
  'superseded',
  'completed',
]);
const TERMINAL_ROUTE_ASSIGNMENT_STATUSES: ReadonlySet<RouteAssignmentStatus> = new Set([
  'cancelled',
  'superseded',
  'completed',
]);
const CUSTOMER_VERIF_STATES: ReadonlySet<CustomerRefVerificationState> = new Set([
  'verified_p5_ref',
  'unverified',
  'unavailable',
]);
const EVIDENCE_KINDS: ReadonlySet<RouteEvidenceKind> = new Set([
  'territory_approval',
  'route_activation_approval',
  'mapping_authorization',
  'suspension_notice',
  'retirement_notice',
  'assignment_approval',
  'reassignment_authorization',
  'cancellation_notice',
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

const TRANSITION_RULES: Readonly<
  Record<RouteTransitionDomain, readonly RouteTransitionRuleSpec[]>
> = Object.freeze({
  territory: TERRITORY_TRANSITION_RULES,
  route: ROUTE_TRANSITION_RULES,
  route_assignment: ROUTE_ASSIGNMENT_TRANSITION_RULES,
});

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function addFinding(
  findings: RouteTerritoryFinding[],
  code: RouteTerritoryErrorCode,
  path: string,
  message: string,
): void {
  findings.push({ code, path, message });
}

function finalize<T>(
  value: T,
  findings: RouteTerritoryFinding[],
): RouteTerritoryValidationResult<T> {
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

function periodsOverlap(
  a: { readonly validFromUtc: string; readonly validUntilUtc: string },
  b: { readonly validFromUtc: string; readonly validUntilUtc: string },
): boolean {
  return (
    compareIsoUtc(a.validFromUtc, b.validUntilUtc) < 0 &&
    compareIsoUtc(b.validFromUtc, a.validUntilUtc) < 0
  );
}

export function normalizeDomainCode(raw: unknown): string | null {
  if (
    typeof raw !== 'string' ||
    raw.trim().length === 0 ||
    raw.length > MAX_RT_CODE_LENGTH ||
    CONTROL_CHAR_RE.test(raw) ||
    !CODE_RAW_RE.test(raw.trim())
  ) {
    return null;
  }
  const norm = raw.trim().replace(/[\s._/-]+/g, '').toUpperCase();
  if (norm.length < 2 || norm.length > MAX_RT_CODE_LENGTH) return null;
  return norm;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: RouteTerritoryFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(
          findings,
          RouteTerritoryErrorCode.HostileInput,
          path,
          `Unsupported ${typeof value} value rejected.`,
        );
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, RouteTerritoryErrorCode.HostileInput, path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, RouteTerritoryErrorCode.HostileInput, path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, RouteTerritoryErrorCode.HostileInput, path, 'Circular reference rejected.');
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
      addFinding(findings, RouteTerritoryErrorCode.HostileInput, path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, RouteTerritoryErrorCode.HostileInput, path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(
          findings,
          RouteTerritoryErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key "${key}".`,
        );
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(
          findings,
          RouteTerritoryErrorCode.ClientAuthClaimForbidden,
          `${path}.${key}`,
          `Client-controlled authorization/bypass key "${key}" rejected.`,
        );
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, RouteTerritoryErrorCode.HostileInput, `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: RouteTerritoryFinding[],
  nullable = false,
  code: RouteTerritoryErrorCode = RouteTerritoryErrorCode.InvalidIdentifier,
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
  findings: RouteTerritoryFinding[],
): void {
  const id = checkStrictId(value, path, findings, false);
  if (id !== null && id !== expectedTenantId) {
    addFinding(
      findings,
      RouteTerritoryErrorCode.CrossTenantReference,
      path,
      `Tenant mismatch: expected "${expectedTenantId}".`,
    );
  }
}

function checkText(
  value: unknown,
  path: string,
  findings: RouteTerritoryFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_RT_TEXT_LENGTH;
  if (
    typeof value !== 'string' ||
    value.trim().length < minLen ||
    value.length > maxLen ||
    CONTROL_CHAR_RE.test(value)
  ) {
    addFinding(
      findings,
      RouteTerritoryErrorCode.MalformedInput,
      path,
      `Expected ${minLen}..${maxLen} printable characters.`,
    );
    return null;
  }
  return value;
}

function checkSha256(
  value: unknown,
  path: string,
  findings: RouteTerritoryFinding[],
): string | null {
  if (typeof value !== 'string' || !SHA256_HEX_RE.test(value)) {
    addFinding(findings, RouteTerritoryErrorCode.MissingEvidence, path, 'Expected lowercase 64-char SHA-256 hex digest.');
    return null;
  }
  return value;
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: RouteTerritoryFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTimestamp, path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkPositiveInt(
  value: unknown,
  path: string,
  findings: RouteTerritoryFinding[],
  minVal = 1,
): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minVal) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidVersion, path, `Expected safe integer >= ${minVal}.`);
    return null;
  }
  return value;
}

function checkContractVersion(
  record: Record<string, unknown>,
  path: string,
  findings: RouteTerritoryFinding[],
): void {
  if (record.contractVersion !== ROUTE_TERRITORY_CONTRACT_VERSION) {
    addFinding(
      findings,
      RouteTerritoryErrorCode.MalformedInput,
      `${path}.contractVersion`,
      `Expected contractVersion "${ROUTE_TERRITORY_CONTRACT_VERSION}".`,
    );
  }
}

function checkFalseFlag(
  value: unknown,
  path: string,
  findings: RouteTerritoryFinding[],
  message: string,
): void {
  if (value !== false) {
    addFinding(findings, RouteTerritoryErrorCode.NonClaimBoundaryViolation, path, message);
  }
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: RouteTerritoryFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, RouteTerritoryErrorCode.AiActorForbidden, path, 'AI agents cannot hold route/territory authority (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, RouteTerritoryErrorCode.MalformedInput, path, 'Invalid ActorKind.');
  }
}

function checkEnumValue<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
  path: string,
  findings: RouteTerritoryFinding[],
  code: RouteTerritoryErrorCode,
  label: string,
): value is T {
  if (typeof value !== 'string' || !allowed.has(value as T)) {
    addFinding(findings, code, path, `Invalid ${label}.`);
    return false;
  }
  return true;
}

function checkRequiredAuthorities(
  ctx: RouteTerritoryValidationContext,
  findings: RouteTerritoryFinding[],
): void {
  if (!ctx.requireAvailableAuthorities) return;
  for (const key of ctx.requireAvailableAuthorities) {
    const state = ctx.authorities?.[key] ?? 'unavailable';
    if (state !== 'available') {
      addFinding(
        findings,
        mapAuthorityErrorCode(key),
        `authorities.${key}`,
        `Required authority "${key}" is "${state}"; failing closed.`,
      );
    }
  }
}

function mapAuthorityErrorCode(
  key: keyof RouteTerritoryAuthorityAvailability,
): RouteTerritoryErrorCode {
  if (key === 'persistenceAuthority') return RouteTerritoryErrorCode.PersistenceUnavailable;
  if (key === 'customerIdentityAuthority') return RouteTerritoryErrorCode.CustomerAuthorityUnavailable;
  if (key === 'vehicleRegistryAuthority') return RouteTerritoryErrorCode.VehicleRegistryUnavailable;
  if (key === 'identityAuthority') return RouteTerritoryErrorCode.IdentityUnavailable;
  return RouteTerritoryErrorCode.MissingEvidence;
}

function checkEvidenceRefs(
  raw: unknown,
  path: string,
  expectedTenantId: TenantId,
  findings: RouteTerritoryFinding[],
): RouteTerritoryEvidenceRef[] {
  if (!Array.isArray(raw) || raw.length > MAX_RT_EVIDENCE_REFS) {
    addFinding(findings, RouteTerritoryErrorCode.MissingEvidence, path, `evidenceRefs must be an array with at most ${MAX_RT_EVIDENCE_REFS} items.`);
    return [];
  }
  const seen = new Set<string>();
  const out: RouteTerritoryEvidenceRef[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    const p = `${path}[${i}]`;
    if (!isPlainRecord(item)) {
      addFinding(findings, RouteTerritoryErrorCode.MissingEvidence, p, 'Evidence entry must be a plain object.');
      continue;
    }
    const id = checkStrictId(item.evidenceId, `${p}.evidenceId`, findings);
    if (id !== null) {
      if (seen.has(id)) {
        addFinding(findings, RouteTerritoryErrorCode.MalformedInput, `${p}.evidenceId`, `Duplicate evidenceId "${id}".`);
      }
      seen.add(id);
    }
    checkTenantId(item.tenantId, expectedTenantId, `${p}.tenantId`, findings);
    checkEnumValue(item.evidenceKind, EVIDENCE_KINDS, `${p}.evidenceKind`, findings, RouteTerritoryErrorCode.MissingEvidence, 'evidenceKind');
    checkText(item.referenceCode, `${p}.referenceCode`, findings, { maxLen: 128 });
    checkSha256(item.digestSha256, `${p}.digestSha256`, findings);
    checkStrictId(item.capturedByActorId, `${p}.capturedByActorId`, findings);
    checkIsoUtc(item.capturedAtUtc, `${p}.capturedAtUtc`, findings);
    if (typeof item.storageAvailability !== 'string' || !STORAGE_STATES.has(item.storageAvailability)) {
      addFinding(findings, RouteTerritoryErrorCode.MissingEvidence, `${p}.storageAvailability`, 'Invalid storageAvailability.');
    }
    checkFalseFlag(item.isCryptographicallyAnchored, `${p}.isCryptographicallyAnchored`, findings, 'Evidence refs are not cryptographically anchored.');
    out.push(item as unknown as RouteTerritoryEvidenceRef);
  }
  return out;
}

function checkIdempotencyFields(
  record: Record<string, unknown>,
  path: string,
  ctx: RouteTerritoryValidationContext,
  findings: RouteTerritoryFinding[],
): RouteTerritoryIdempotencyOutcome {
  const opId = checkStrictId(record.operationId, `${path}.operationId`, findings);
  const idemKey = checkStrictId(record.idempotencyKey, `${path}.idempotencyKey`, findings);
  const digest = checkSha256(record.requestDigestSha256, `${path}.requestDigestSha256`, findings);
  if (opId === null || idemKey === null || digest === null) {
    return { kind: 'fresh' };
  }
  if (ctx.priorIdempotencyRecords && ctx.priorIdempotencyRecords.length > 0) {
    const out = evaluateRouteTerritoryIdempotency(
      {
        tenantId: ctx.expectedTenantId,
        operationId: opId as RouteTerritoryIdempotencyRecord['operationId'],
        idempotencyKey: idemKey,
        requestDigestSha256: digest,
      },
      ctx.priorIdempotencyRecords,
    );
    if (out.kind === 'conflict') findings.push(out.finding);
    return out;
  }
  if (ctx.priorOperationIds?.has(opId)) {
    const finding: RouteTerritoryFinding = {
      code: RouteTerritoryErrorCode.DuplicateOperationId,
      path: `${path}.operationId`,
      message: `Duplicate operationId "${opId}" rejected.`,
    };
    findings.push(finding);
    return { kind: 'conflict', finding };
  }
  return { kind: 'fresh' };
}

function toFleetContext(ctx: RouteTerritoryValidationContext): FleetValidationContext {
  const authorities: Partial<FleetAuthorityAvailability> | undefined = ctx.authorities
    ? {
        identityAuthority: ctx.authorities.identityAuthority,
        persistenceAuthority: ctx.authorities.persistenceAuthority,
        vehicleRegistryAuthority: ctx.authorities.vehicleRegistryAuthority,
        evidenceStorageAuthority: ctx.authorities.evidenceStorageAuthority,
      }
    : undefined;
  return {
    expectedTenantId: ctx.expectedTenantId,
    currentAsOfUtc: ctx.currentAsOfUtc,
    authorities,
  };
}

function checkCustomerVerification(
  state: unknown,
  path: string,
  findings: RouteTerritoryFinding[],
): void {
  const ok = checkEnumValue(
    state,
    CUSTOMER_VERIF_STATES,
    path,
    findings,
    RouteTerritoryErrorCode.InvalidCustomerReference,
    'customerVerificationState',
  );
  if (!ok) return;
  if (state === 'unverified') {
    addFinding(findings, RouteTerritoryErrorCode.CustomerIdentityUnverified, path, 'Unverified P5 customer reference cannot be accepted.');
  } else if (state === 'unavailable') {
    addFinding(findings, RouteTerritoryErrorCode.CustomerAuthorityUnavailable, path, 'P5 customer identity authority unavailable; failing closed.');
  }
}

// ---------------------------------------------------------------------------
// Public Authority & Idempotency Helpers
// ---------------------------------------------------------------------------

export function assertRouteTerritoryAuthorityAvailable(
  authority: keyof RouteTerritoryAuthorityAvailability,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<keyof RouteTerritoryAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: mapAuthorityErrorCode(authority),
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

export function evaluateRouteTerritoryIdempotency(
  incoming: RouteTerritoryIdempotencyRecord,
  priorRecords: readonly RouteTerritoryIdempotencyRecord[],
): RouteTerritoryIdempotencyOutcome {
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
          ? RouteTerritoryErrorCode.IdempotencyPayloadConflict
          : RouteTerritoryErrorCode.DuplicateOperationId,
        path: sameKey ? 'idempotencyKey' : 'operationId',
        message: sameKey
          ? `Idempotency key "${incoming.idempotencyKey}" replayed with mismatched payload or operationId.`
          : `Duplicate operationId "${incoming.operationId}" rejected.`,
      },
    };
  }
  return { kind: 'fresh' };
}

// ---------------------------------------------------------------------------
// 1. Territory Management Validators
// ---------------------------------------------------------------------------

function checkDuplicateTerritoryCode(
  tenantId: TenantId,
  territoryId: string | null,
  normalizedCode: string | null,
  existing: readonly TerritoryRecord[] | undefined,
  path: string,
  findings: RouteTerritoryFinding[],
): void {
  if (!existing || normalizedCode === null) return;
  for (const t of existing) {
    if (t.tenantId !== tenantId) continue;
    if (territoryId !== null && t.territoryId === territoryId) continue;
    if (t.normalizedTerritoryCode === normalizedCode) {
      addFinding(
        findings,
        RouteTerritoryErrorCode.DuplicateTerritoryCode,
        path,
        `Duplicate territory code "${normalizedCode}" within tenant "${tenantId}".`,
      );
      return;
    }
  }
}

export function validateTerritoryRecord(
  raw: unknown,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<TerritoryRecord> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'territory', findings)) {
    return finalize(raw as TerritoryRecord, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const t = raw as Record<string, unknown>;
  checkContractVersion(t, 'territory', findings);
  const territoryId = checkStrictId(t.territoryId, 'territory.territoryId', findings);
  checkTenantId(t.tenantId, ctx.expectedTenantId, 'territory.tenantId', findings);
  const norm = normalizeDomainCode(t.territoryCode);
  if (norm === null) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidCode, 'territory.territoryCode', 'Invalid territoryCode.');
  }
  if (t.normalizedTerritoryCode !== norm) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidCode, 'territory.normalizedTerritoryCode', 'normalizedTerritoryCode must match canonical normalization.');
  }
  checkDuplicateTerritoryCode(ctx.expectedTenantId, territoryId, norm, ctx.existingTerritories, 'territory.territoryCode', findings);
  checkText(t.name, 'territory.name', findings, { maxLen: 128 });
  checkText(t.description, 'territory.description', findings, { nullable: true });
  checkStrictId(t.warehouseId, 'territory.warehouseId', findings);
  const statusOk = checkEnumValue(t.status, TERRITORY_STATUSES, 'territory.status', findings, RouteTerritoryErrorCode.InvalidStatus, 'territory status');
  checkPositiveInt(t.version, 'territory.version', findings, 1);
  const created = checkIsoUtc(t.createdAtUtc, 'territory.createdAtUtc', findings);
  const updated = checkIsoUtc(t.updatedAtUtc, 'territory.updatedAtUtc', findings);
  if (created !== null && updated !== null && compareIsoUtc(created, updated) > 0) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTimestamp, 'territory.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  const retiredAt = checkIsoUtc(t.retiredAtUtc, 'territory.retiredAtUtc', findings, true);
  if (statusOk && t.status === 'retired' && retiredAt === null) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTimestamp, 'territory.retiredAtUtc', 'Retired territory requires retiredAtUtc.');
  }
  if (statusOk && t.status !== 'retired' && retiredAt !== null) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidStatus, 'territory.retiredAtUtc', 'Non-retired territory cannot carry retiredAtUtc.');
  }
  checkEvidenceRefs(t.evidenceRefs, 'territory.evidenceRefs', ctx.expectedTenantId, findings);
  checkFalseFlag(t.providesDurableUniqueness, 'territory.providesDurableUniqueness', findings, 'Pure contract cannot claim durable uniqueness.');
  return finalize(raw as TerritoryRecord, findings);
}

export function validateCreateTerritoryRequest(
  raw: unknown,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<CreateTerritoryRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'createTerritory', findings)) {
    return finalize(raw as CreateTerritoryRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'createTerritory', findings);
  checkIdempotencyFields(r, 'createTerritory', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'createTerritory.tenantId', findings);
  checkStrictId(r.territoryId, 'createTerritory.territoryId', findings);
  const norm = normalizeDomainCode(r.territoryCode);
  if (norm === null) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidCode, 'createTerritory.territoryCode', 'Invalid territoryCode.');
  } else {
    checkDuplicateTerritoryCode(ctx.expectedTenantId, null, norm, ctx.existingTerritories, 'createTerritory.territoryCode', findings);
  }
  checkText(r.name, 'createTerritory.name', findings, { maxLen: 128 });
  checkText(r.description, 'createTerritory.description', findings, { nullable: true });
  checkStrictId(r.warehouseId, 'createTerritory.warehouseId', findings);
  checkEvidenceRefs(r.evidenceRefs, 'createTerritory.evidenceRefs', ctx.expectedTenantId, findings);
  checkStrictId(r.requestedByActorId, 'createTerritory.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'createTerritory.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'createTerritory.requestedByActorCategory', findings, RouteTerritoryErrorCode.UnauthorizedActorCategory, 'actor category');
  if (catOk && r.requestedByActorCategory !== 'supervisor' && r.requestedByActorCategory !== 'fleet_manager') {
    addFinding(findings, RouteTerritoryErrorCode.UnauthorizedActorCategory, 'createTerritory.requestedByActorCategory', 'Only supervisor or fleet_manager may create territories.');
  }
  checkIsoUtc(r.requestedAtUtc, 'createTerritory.requestedAtUtc', findings);
  return finalize(raw as CreateTerritoryRequest, findings);
}

export function validateUpdateTerritoryRequest(
  raw: unknown,
  current: TerritoryRecord,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<UpdateTerritoryRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'updateTerritory', findings)) {
    return finalize(raw as UpdateTerritoryRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'updateTerritory', findings);
  checkIdempotencyFields(r, 'updateTerritory', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'updateTerritory.tenantId', findings);
  if (current.tenantId !== ctx.expectedTenantId) {
    addFinding(findings, RouteTerritoryErrorCode.CrossTenantReference, 'current.tenantId', 'Current territory tenant mismatch.');
  }
  if (current.status === 'retired') {
    addFinding(findings, RouteTerritoryErrorCode.TerminalStateLocked, 'current.status', 'Retired territory is immutable.');
  }
  if (r.territoryId !== current.territoryId) {
    addFinding(findings, RouteTerritoryErrorCode.ImmutableFieldViolation, 'updateTerritory.territoryId', 'territoryId is immutable.');
  }
  const expVer = checkPositiveInt(r.expectedVersion, 'updateTerritory.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== current.version) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidVersion, 'updateTerritory.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  if (r.territoryCode !== undefined) {
    const norm = normalizeDomainCode(r.territoryCode);
    if (norm === null) {
      addFinding(findings, RouteTerritoryErrorCode.InvalidCode, 'updateTerritory.territoryCode', 'Invalid territoryCode.');
    } else {
      checkDuplicateTerritoryCode(ctx.expectedTenantId, current.territoryId, norm, ctx.existingTerritories, 'updateTerritory.territoryCode', findings);
    }
  }
  if (r.name !== undefined) checkText(r.name, 'updateTerritory.name', findings, { maxLen: 128 });
  if (r.description !== undefined) checkText(r.description, 'updateTerritory.description', findings, { nullable: true });
  if (r.warehouseId !== undefined) checkStrictId(r.warehouseId, 'updateTerritory.warehouseId', findings);
  checkText(r.reason, 'updateTerritory.reason', findings, { minLen: 5 });
  checkEvidenceRefs(r.evidenceRefs, 'updateTerritory.evidenceRefs', ctx.expectedTenantId, findings);
  checkStrictId(r.requestedByActorId, 'updateTerritory.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'updateTerritory.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'updateTerritory.requestedByActorCategory', findings, RouteTerritoryErrorCode.UnauthorizedActorCategory, 'actor category');
  if (catOk && r.requestedByActorCategory !== 'supervisor' && r.requestedByActorCategory !== 'fleet_manager') {
    addFinding(findings, RouteTerritoryErrorCode.UnauthorizedActorCategory, 'updateTerritory.requestedByActorCategory', 'Only supervisor or fleet_manager may update territories.');
  }
  checkIsoUtc(r.requestedAtUtc, 'updateTerritory.requestedAtUtc', findings);
  return finalize(raw as UpdateTerritoryRequest, findings);
}

export function validateTransitionTerritoryRequest(
  raw: unknown,
  current: TerritoryRecord,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<TransitionTerritoryRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'transitionTerritory', findings)) {
    return finalize(raw as TransitionTerritoryRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'transitionTerritory', findings);
  checkIdempotencyFields(r, 'transitionTerritory', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionTerritory.tenantId', findings);
  if (r.territoryId !== current.territoryId) {
    addFinding(findings, RouteTerritoryErrorCode.ImmutableFieldViolation, 'transitionTerritory.territoryId', 'territoryId mismatch.');
  }
  const expVer = checkPositiveInt(r.expectedVersion, 'transitionTerritory.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== current.version) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidVersion, 'transitionTerritory.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  checkText(r.reason, 'transitionTerritory.reason', findings, { minLen: 5 });
  const ev = checkEvidenceRefs(r.evidenceRefs, 'transitionTerritory.evidenceRefs', ctx.expectedTenantId, findings);
  const reqBy = checkStrictId(r.requestedByActorId, 'transitionTerritory.requestedByActorId', findings);
  const approver = checkStrictId(r.approverActorId, 'transitionTerritory.approverActorId', findings, true);
  const tr = validateRouteTerritoryTransition({
    domain: 'territory',
    fromStatus: current.status,
    toStatus: String(r.targetStatus),
    actorId: (approver ?? reqBy) as ActorId,
    priorActorId: reqBy as ActorId,
    actorKind: r.requestedByActorKind as ActorKind,
    actorCategory: r.requestedByActorCategory as FleetActorCategory,
    currentVersion: current.version,
    nextVersion: current.version + 1,
    evidenceRefs: ev,
    tenantId: ctx.expectedTenantId,
  });
  if (!tr.ok) findings.push(...tr.findings);
  checkIsoUtc(r.requestedAtUtc, 'transitionTerritory.requestedAtUtc', findings);
  return finalize(raw as TransitionTerritoryRequest, findings);
}

// ---------------------------------------------------------------------------
// 2. Route Stops & Route Management Validators
// ---------------------------------------------------------------------------

export function validateRouteStopDefinitions(
  raw: unknown,
  ctx: RouteTerritoryValidationContext,
  path = 'stops',
): RouteTerritoryValidationResult<readonly RouteStopDefinition[]> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, path, findings)) {
    return finalize(raw as readonly RouteStopDefinition[], findings);
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RT_STOPS) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidStopDefinition, path, `stops must be a non-empty array with at most ${MAX_RT_STOPS} stops.`);
    return finalize(raw as readonly RouteStopDefinition[], findings);
  }

  const seenStopIds = new Set<string>();
  const seenSeq = new Set<number>();
  const seenCustomers = new Set<string>();
  const allowDupCustomer = ctx.policyFlags?.allowDuplicateCustomersPerRoute === true;

  for (let i = 0; i < raw.length; i += 1) {
    const s = raw[i] as Record<string, unknown>;
    const p = `${path}[${i}]`;
    const stopId = checkStrictId(s.stopId, `${p}.stopId`, findings);
    if (stopId !== null) {
      if (seenStopIds.has(stopId)) {
        addFinding(findings, RouteTerritoryErrorCode.DuplicateStopId, `${p}.stopId`, `Duplicate stopId "${stopId}".`);
      }
      seenStopIds.add(stopId);
    }
    checkTenantId(s.tenantId, ctx.expectedTenantId, `${p}.tenantId`, findings);
    const seq = checkPositiveInt(s.sequenceNumber, `${p}.sequenceNumber`, findings, 1);
    if (seq !== null) {
      if (seenSeq.has(seq)) {
        addFinding(findings, RouteTerritoryErrorCode.DuplicateStopSequence, `${p}.sequenceNumber`, `Duplicate sequenceNumber ${seq}.`);
      }
      seenSeq.add(seq);
    }
    checkStrictId(s.partyId, `${p}.partyId`, findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
    const customerId = checkStrictId(s.customerId, `${p}.customerId`, findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
    const outletId = checkStrictId(s.outletId, `${p}.outletId`, findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
    checkCustomerVerification(s.customerVerificationState, `${p}.customerVerificationState`, findings);

    if (customerId !== null && outletId !== null) {
      const custKey = `${customerId}|${outletId}`;
      if (seenCustomers.has(custKey) && !allowDupCustomer) {
        addFinding(
          findings,
          RouteTerritoryErrorCode.DuplicateCustomerInRoute,
          `${p}.customerId`,
          `Duplicate customer/outlet (${customerId}, ${outletId}) in route without explicit policy permission.`,
        );
      }
      seenCustomers.add(custKey);
    }

    if (s.plannedWindow !== null) {
      if (!isPlainRecord(s.plannedWindow)) {
        addFinding(findings, RouteTerritoryErrorCode.InvalidVisitWindow, `${p}.plannedWindow`, 'plannedWindow must be a plain object or null.');
      } else {
        const start = s.plannedWindow.startMinuteUtc;
        const end = s.plannedWindow.endMinuteUtc;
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
          addFinding(findings, RouteTerritoryErrorCode.InvalidVisitWindow, `${p}.plannedWindow`, 'Invalid UTC minute visit window.');
        }
      }
    }
    checkText(s.visitPurposeNote, `${p}.visitPurposeNote`, findings, { nullable: true, maxLen: 128 });
  }

  return finalize(raw as readonly RouteStopDefinition[], findings);
}

function checkDuplicateRouteCode(
  tenantId: TenantId,
  routeVersionId: string | null,
  normalizedCode: string | null,
  existing: readonly ManagedRouteRecord[] | undefined,
  path: string,
  findings: RouteTerritoryFinding[],
): void {
  if (!existing || normalizedCode === null) return;
  for (const r of existing) {
    if (r.tenantId !== tenantId) continue;
    if (r.status === 'retired') continue;
    if (routeVersionId !== null && r.routeVersionId === routeVersionId) continue;
    if (r.normalizedRouteCode === normalizedCode) {
      addFinding(
        findings,
        RouteTerritoryErrorCode.DuplicateRouteCode,
        path,
        `Duplicate active route code "${normalizedCode}" within tenant "${tenantId}".`,
      );
      return;
    }
  }
}

function checkTerritoryForRoute(
  territoryId: string | null,
  territory: TerritoryRecord | undefined,
  expectedTenantId: TenantId,
  requireActive: boolean,
  path: string,
  findings: RouteTerritoryFinding[],
): void {
  if (territoryId === null) return;
  if (!territory) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTerritoryReference, path, `Referenced territory "${territoryId}" not found in supplied context.`);
    return;
  }
  if (territory.tenantId !== expectedTenantId) {
    addFinding(findings, RouteTerritoryErrorCode.CrossTenantReference, path, 'Referenced territory belongs to a different tenant.');
    return;
  }
  if (territory.territoryId !== territoryId) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTerritoryReference, path, 'Territory reference ID mismatch.');
    return;
  }
  if (requireActive && territory.status !== 'active') {
    addFinding(findings, RouteTerritoryErrorCode.TerritoryNotActive, path, `Route activation requires active territory; found "${territory.status}".`);
  }
}

export function validateManagedRouteRecord(
  raw: unknown,
  territory: TerritoryRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<ManagedRouteRecord> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'route', findings)) {
    return finalize(raw as ManagedRouteRecord, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'route', findings);
  const routeVersionId = checkStrictId(r.routeVersionId, 'route.routeVersionId', findings);
  checkStrictId(r.deliveryRouteId, 'route.deliveryRouteId', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'route.tenantId', findings);
  const territoryId = checkStrictId(r.territoryId, 'route.territoryId', findings);
  const norm = normalizeDomainCode(r.routeCode);
  if (norm === null) addFinding(findings, RouteTerritoryErrorCode.InvalidCode, 'route.routeCode', 'Invalid routeCode.');
  if (r.normalizedRouteCode !== norm) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidCode, 'route.normalizedRouteCode', 'normalizedRouteCode must match canonical normalization.');
  }
  const statusOk = checkEnumValue(r.status, ROUTE_STATUSES, 'route.status', findings, RouteTerritoryErrorCode.InvalidStatus, 'route status');
  if (statusOk && r.status !== 'retired') {
    checkDuplicateRouteCode(ctx.expectedTenantId, routeVersionId, norm, ctx.existingRoutes, 'route.routeCode', findings);
  }
  checkTerritoryForRoute(territoryId, territory, ctx.expectedTenantId, statusOk && r.status === 'active', 'route.territoryId', findings);
  checkText(r.name, 'route.name', findings, { maxLen: 128 });
  checkText(r.description, 'route.description', findings, { nullable: true });
  checkPositiveInt(r.versionNumber, 'route.versionNumber', findings, 1);
  checkStrictId(r.supersedesRouteVersionId, 'route.supersedesRouteVersionId', findings, true);
  const stopRes = validateRouteStopDefinitions(r.stops, ctx, 'route.stops');
  if (!stopRes.ok) findings.push(...stopRes.findings);
  checkEvidenceRefs(r.evidenceRefs, 'route.evidenceRefs', ctx.expectedTenantId, findings);
  const created = checkIsoUtc(r.createdAtUtc, 'route.createdAtUtc', findings);
  const updated = checkIsoUtc(r.updatedAtUtc, 'route.updatedAtUtc', findings);
  if (created !== null && updated !== null && compareIsoUtc(created, updated) > 0) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTimestamp, 'route.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  const retiredAt = checkIsoUtc(r.retiredAtUtc, 'route.retiredAtUtc', findings, true);
  if (statusOk && r.status === 'retired' && retiredAt === null) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTimestamp, 'route.retiredAtUtc', 'Retired route requires retiredAtUtc.');
  }
  checkFalseFlag(r.isLiveGpsOrMapBacked, 'route.isLiveGpsOrMapBacked', findings, 'Live GPS/map providers are unavailable.');
  checkFalseFlag(r.providesRouteOptimization, 'route.providesRouteOptimization', findings, 'Route optimization engine is not implemented.');
  checkFalseFlag(r.providesDurableUniqueness, 'route.providesDurableUniqueness', findings, 'Pure contract cannot claim durable uniqueness.');
  return finalize(raw as ManagedRouteRecord, findings);
}

export function validateCreateRouteRequest(
  raw: unknown,
  territory: TerritoryRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<CreateRouteRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'createRoute', findings)) {
    return finalize(raw as CreateRouteRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'createRoute', findings);
  checkIdempotencyFields(r, 'createRoute', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'createRoute.tenantId', findings);
  checkStrictId(r.routeVersionId, 'createRoute.routeVersionId', findings);
  checkStrictId(r.deliveryRouteId, 'createRoute.deliveryRouteId', findings);
  const territoryId = checkStrictId(r.territoryId, 'createRoute.territoryId', findings);
  checkTerritoryForRoute(territoryId, territory, ctx.expectedTenantId, false, 'createRoute.territoryId', findings);
  if (territory && territory.status === 'retired') {
    addFinding(findings, RouteTerritoryErrorCode.TerritoryNotActive, 'createRoute.territoryId', 'Cannot create route under a retired territory.');
  }
  const norm = normalizeDomainCode(r.routeCode);
  if (norm === null) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidCode, 'createRoute.routeCode', 'Invalid routeCode.');
  } else {
    checkDuplicateRouteCode(ctx.expectedTenantId, null, norm, ctx.existingRoutes, 'createRoute.routeCode', findings);
  }
  checkText(r.name, 'createRoute.name', findings, { maxLen: 128 });
  checkText(r.description, 'createRoute.description', findings, { nullable: true });
  const stopsRes = validateRouteStopDefinitions(r.stops, ctx, 'createRoute.stops');
  if (!stopsRes.ok) findings.push(...stopsRes.findings);
  checkEvidenceRefs(r.evidenceRefs, 'createRoute.evidenceRefs', ctx.expectedTenantId, findings);
  checkStrictId(r.requestedByActorId, 'createRoute.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'createRoute.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'createRoute.requestedByActorCategory', findings, RouteTerritoryErrorCode.UnauthorizedActorCategory, 'actor category');
  if (catOk && r.requestedByActorCategory !== 'supervisor' && r.requestedByActorCategory !== 'dispatcher') {
    addFinding(findings, RouteTerritoryErrorCode.UnauthorizedActorCategory, 'createRoute.requestedByActorCategory', 'Only supervisor or dispatcher may create routes.');
  }
  checkIsoUtc(r.requestedAtUtc, 'createRoute.requestedAtUtc', findings);
  return finalize(raw as CreateRouteRequest, findings);
}

export function validateUpdateRouteRequest(
  raw: unknown,
  current: ManagedRouteRecord,
  territory: TerritoryRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<UpdateRouteRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'updateRoute', findings)) {
    return finalize(raw as UpdateRouteRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'updateRoute', findings);
  checkIdempotencyFields(r, 'updateRoute', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'updateRoute.tenantId', findings);
  if (current.status === 'retired') {
    addFinding(findings, RouteTerritoryErrorCode.TerminalStateLocked, 'current.status', 'Retired route is permanently immutable.');
  }
  if (r.routeVersionId !== current.routeVersionId) {
    addFinding(findings, RouteTerritoryErrorCode.ImmutableFieldViolation, 'updateRoute.routeVersionId', 'routeVersionId is immutable.');
  }
  const expVer = checkPositiveInt(r.expectedVersionNumber, 'updateRoute.expectedVersionNumber', findings, 1);
  if (expVer !== null && expVer !== current.versionNumber) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidVersion, 'updateRoute.expectedVersionNumber', `Stale version: expected ${current.versionNumber}.`);
  }
  if (r.territoryId !== undefined) {
    const tId = checkStrictId(r.territoryId, 'updateRoute.territoryId', findings);
    checkTerritoryForRoute(tId, territory, ctx.expectedTenantId, current.status === 'active', 'updateRoute.territoryId', findings);
  }
  if (r.routeCode !== undefined) {
    const norm = normalizeDomainCode(r.routeCode);
    if (norm === null) addFinding(findings, RouteTerritoryErrorCode.InvalidCode, 'updateRoute.routeCode', 'Invalid routeCode.');
    else checkDuplicateRouteCode(ctx.expectedTenantId, current.routeVersionId, norm, ctx.existingRoutes, 'updateRoute.routeCode', findings);
  }
  if (r.name !== undefined) checkText(r.name, 'updateRoute.name', findings, { maxLen: 128 });
  if (r.description !== undefined) checkText(r.description, 'updateRoute.description', findings, { nullable: true });
  if (r.stops !== undefined) {
    const stopRes = validateRouteStopDefinitions(r.stops, ctx, 'updateRoute.stops');
    if (!stopRes.ok) findings.push(...stopRes.findings);
  }
  checkText(r.reason, 'updateRoute.reason', findings, { minLen: 5 });
  checkEvidenceRefs(r.evidenceRefs, 'updateRoute.evidenceRefs', ctx.expectedTenantId, findings);
  checkStrictId(r.requestedByActorId, 'updateRoute.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'updateRoute.requestedByActorKind', findings);
  checkIsoUtc(r.requestedAtUtc, 'updateRoute.requestedAtUtc', findings);
  return finalize(raw as UpdateRouteRequest, findings);
}

export function validateTransitionRouteRequest(
  raw: unknown,
  current: ManagedRouteRecord,
  territory: TerritoryRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<TransitionRouteRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'transitionRoute', findings)) {
    return finalize(raw as TransitionRouteRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'transitionRoute', findings);
  checkIdempotencyFields(r, 'transitionRoute', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionRoute.tenantId', findings);
  if (r.routeVersionId !== current.routeVersionId) {
    addFinding(findings, RouteTerritoryErrorCode.ImmutableFieldViolation, 'transitionRoute.routeVersionId', 'routeVersionId mismatch.');
  }
  const expVer = checkPositiveInt(r.expectedVersionNumber, 'transitionRoute.expectedVersionNumber', findings, 1);
  if (expVer !== null && expVer !== current.versionNumber) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidVersion, 'transitionRoute.expectedVersionNumber', `Stale version: expected ${current.versionNumber}.`);
  }
  checkText(r.reason, 'transitionRoute.reason', findings, { minLen: 5 });
  const ev = checkEvidenceRefs(r.evidenceRefs, 'transitionRoute.evidenceRefs', ctx.expectedTenantId, findings);
  const reqBy = checkStrictId(r.requestedByActorId, 'transitionRoute.requestedByActorId', findings);
  const approver = checkStrictId(r.approverActorId, 'transitionRoute.approverActorId', findings, true);

  if (r.targetStatus === 'active') {
    const tCheckFindings: RouteTerritoryFinding[] = [];
    checkTerritoryForRoute(current.territoryId, territory, ctx.expectedTenantId, true, 'current.territoryId', tCheckFindings);
    const stopRes = validateRouteStopDefinitions(current.stops, ctx, 'current.stops');
    if (tCheckFindings.length > 0 || !stopRes.ok) {
      addFinding(
        findings,
        RouteTerritoryErrorCode.RouteActivationBlocked,
        'transitionRoute.targetStatus',
        'Route activation blocked: territory must be active and all stops must be valid.',
      );
      findings.push(...tCheckFindings);
      if (!stopRes.ok) findings.push(...stopRes.findings);
    }
  }

  const tr = validateRouteTerritoryTransition({
    domain: 'route',
    fromStatus: current.status,
    toStatus: String(r.targetStatus),
    actorId: (approver ?? reqBy) as ActorId,
    priorActorId: reqBy as ActorId,
    actorKind: r.requestedByActorKind as ActorKind,
    actorCategory: r.requestedByActorCategory as FleetActorCategory,
    currentVersion: current.versionNumber,
    nextVersion: current.versionNumber + 1,
    evidenceRefs: ev,
    tenantId: ctx.expectedTenantId,
  });
  if (!tr.ok) findings.push(...tr.findings);
  checkIsoUtc(r.requestedAtUtc, 'transitionRoute.requestedAtUtc', findings);
  return finalize(raw as TransitionRouteRequest, findings);
}

// ---------------------------------------------------------------------------
// 3. Customer Mapping Validators
// ---------------------------------------------------------------------------

export function validateCustomerTerritoryMapping(
  raw: unknown,
  territory: TerritoryRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<CustomerTerritoryMapping> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'customerTerritoryMapping', findings)) {
    return finalize(raw as CustomerTerritoryMapping, findings);
  }
  const m = raw as Record<string, unknown>;
  checkContractVersion(m, 'customerTerritoryMapping', findings);
  const mappingId = checkStrictId(m.mappingId, 'customerTerritoryMapping.mappingId', findings);
  checkTenantId(m.tenantId, ctx.expectedTenantId, 'customerTerritoryMapping.tenantId', findings);
  const territoryId = checkStrictId(m.territoryId, 'customerTerritoryMapping.territoryId', findings);
  checkTerritoryForRoute(territoryId, territory, ctx.expectedTenantId, m.status === 'active', 'customerTerritoryMapping.territoryId', findings);
  checkStrictId(m.partyId, 'customerTerritoryMapping.partyId', findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
  const customerId = checkStrictId(m.customerId, 'customerTerritoryMapping.customerId', findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
  const outletId = checkStrictId(m.outletId, 'customerTerritoryMapping.outletId', findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
  checkCustomerVerification(m.customerVerificationState, 'customerTerritoryMapping.customerVerificationState', findings);
  const periodRes = validateAssignmentEffectivePeriod(m.effectivePeriod, 'customerTerritoryMapping.effectivePeriod');
  if (!periodRes.ok) {
    for (const f of periodRes.findings) {
      addFinding(findings, RouteTerritoryErrorCode.InvalidEffectivePeriod, f.path, f.message);
    }
  }
  const statusOk = checkEnumValue(m.status, MAPPING_STATUSES, 'customerTerritoryMapping.status', findings, RouteTerritoryErrorCode.InvalidStatus, 'mapping status');
  checkPositiveInt(m.version, 'customerTerritoryMapping.version', findings, 1);
  checkFalseFlag(m.isLiveCustomerDirectoryVerified, 'customerTerritoryMapping.isLiveCustomerDirectoryVerified', findings, 'Live customer directory is unavailable.');

  if (statusOk && m.status === 'active' && customerId !== null && outletId !== null && territoryId !== null && periodRes.ok && ctx.existingTerritoryMappings) {
    for (const ex of ctx.existingTerritoryMappings) {
      if (ex.tenantId !== ctx.expectedTenantId || ex.mappingId === mappingId || ex.status !== 'active') continue;
      if (
        ex.territoryId === territoryId &&
        ex.customerId === customerId &&
        ex.outletId === outletId &&
        periodsOverlap(ex.effectivePeriod, periodRes.value)
      ) {
        addFinding(findings, RouteTerritoryErrorCode.DuplicateMapping, 'customerTerritoryMapping', 'Overlapping active customer-to-territory mapping exists.');
        break;
      }
    }
  }
  return finalize(raw as CustomerTerritoryMapping, findings);
}

export function validateCustomerRouteMapping(
  raw: unknown,
  route: ManagedRouteRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<CustomerRouteMapping> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'customerRouteMapping', findings)) {
    return finalize(raw as CustomerRouteMapping, findings);
  }
  const m = raw as Record<string, unknown>;
  checkContractVersion(m, 'customerRouteMapping', findings);
  const mappingId = checkStrictId(m.mappingId, 'customerRouteMapping.mappingId', findings);
  checkTenantId(m.tenantId, ctx.expectedTenantId, 'customerRouteMapping.tenantId', findings);
  const routeVersionId = checkStrictId(m.routeVersionId, 'customerRouteMapping.routeVersionId', findings);
  const territoryId = checkStrictId(m.territoryId, 'customerRouteMapping.territoryId', findings);
  if (!route) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTerritoryReference, 'customerRouteMapping.routeVersionId', 'Referenced route not found in context.');
  } else {
    if (route.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, RouteTerritoryErrorCode.CrossTenantReference, 'customerRouteMapping.routeVersionId', 'Route belongs to a different tenant.');
    }
    if (route.territoryId !== territoryId) {
      addFinding(findings, RouteTerritoryErrorCode.InvalidTerritoryReference, 'customerRouteMapping.territoryId', 'Mapping territoryId does not match route.territoryId.');
    }
  }
  checkStrictId(m.partyId, 'customerRouteMapping.partyId', findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
  const customerId = checkStrictId(m.customerId, 'customerRouteMapping.customerId', findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
  const outletId = checkStrictId(m.outletId, 'customerRouteMapping.outletId', findings, false, RouteTerritoryErrorCode.InvalidCustomerReference);
  checkPositiveInt(m.plannedSequenceNumber, 'customerRouteMapping.plannedSequenceNumber', findings, 1);
  checkCustomerVerification(m.customerVerificationState, 'customerRouteMapping.customerVerificationState', findings);
  const periodRes = validateAssignmentEffectivePeriod(m.effectivePeriod, 'customerRouteMapping.effectivePeriod');
  if (!periodRes.ok) {
    for (const f of periodRes.findings) {
      addFinding(findings, RouteTerritoryErrorCode.InvalidEffectivePeriod, f.path, f.message);
    }
  }
  const statusOk = checkEnumValue(m.status, MAPPING_STATUSES, 'customerRouteMapping.status', findings, RouteTerritoryErrorCode.InvalidStatus, 'mapping status');
  checkPositiveInt(m.version, 'customerRouteMapping.version', findings, 1);
  checkFalseFlag(m.isLiveCustomerDirectoryVerified, 'customerRouteMapping.isLiveCustomerDirectoryVerified', findings, 'Live customer directory is unavailable.');

  if (statusOk && m.status === 'active' && customerId !== null && outletId !== null && routeVersionId !== null && periodRes.ok && ctx.existingRouteMappings) {
    for (const ex of ctx.existingRouteMappings) {
      if (ex.tenantId !== ctx.expectedTenantId || ex.mappingId === mappingId || ex.status !== 'active') continue;
      if (
        ex.routeVersionId === routeVersionId &&
        ex.customerId === customerId &&
        ex.outletId === outletId &&
        periodsOverlap(ex.effectivePeriod, periodRes.value)
      ) {
        addFinding(findings, RouteTerritoryErrorCode.DuplicateMapping, 'customerRouteMapping', 'Overlapping active customer-to-route mapping exists.');
        break;
      }
    }
  }
  return finalize(raw as CustomerRouteMapping, findings);
}

// ---------------------------------------------------------------------------
// 4. Route Assignment Validators (Reusing P9.03 Fleet Checks)
// ---------------------------------------------------------------------------

export function validateRouteAssignmentRecord(
  raw: unknown,
  route: ManagedRouteRecord | undefined,
  vehicle: VehicleRegistryRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<RouteAssignmentRecord> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'routeAssignment', findings)) {
    return finalize(raw as RouteAssignmentRecord, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const a = raw as Record<string, unknown>;
  checkContractVersion(a, 'routeAssignment', findings);
  checkStrictId(a.routeAssignmentId, 'routeAssignment.routeAssignmentId', findings);
  checkTenantId(a.tenantId, ctx.expectedTenantId, 'routeAssignment.tenantId', findings);
  const routeVersionId = checkStrictId(a.routeVersionId, 'routeAssignment.routeVersionId', findings);
  const territoryId = checkStrictId(a.territoryId, 'routeAssignment.territoryId', findings);
  const vehicleRefId = checkStrictId(a.vehicleRefId, 'routeAssignment.vehicleRefId', findings, false, RouteTerritoryErrorCode.VehicleReferenceInvalid);
  checkStrictId(a.linkedFleetAssignmentId, 'routeAssignment.linkedFleetAssignmentId', findings, true);

  if (route) {
    if (route.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, RouteTerritoryErrorCode.CrossTenantReference, 'route.tenantId', 'Route tenant mismatch.');
    }
    if (route.routeVersionId !== routeVersionId || route.territoryId !== territoryId) {
      addFinding(findings, RouteTerritoryErrorCode.InvalidTerritoryReference, 'routeAssignment.routeVersionId', 'Assignment route/territory mismatch.');
    }
    if ((a.status === 'active' || a.status === 'proposed') && route.status !== 'active') {
      addFinding(findings, RouteTerritoryErrorCode.TerritoryNotActive, 'route.status', `Cannot assign non-active route ("${route.status}").`);
    }
  }

  if (vehicle) {
    if (vehicle.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, RouteTerritoryErrorCode.CrossTenantReference, 'vehicle.tenantId', 'Vehicle tenant mismatch.');
    }
    if (vehicle.vehicleRef.vehicleRefId !== vehicleRefId) {
      addFinding(findings, RouteTerritoryErrorCode.VehicleReferenceInvalid, 'routeAssignment.vehicleRefId', 'Vehicle ref mismatch.');
    }
    if (a.status === 'active' || a.status === 'proposed') {
      if (vehicle.status === 'retired' || vehicle.availability === 'retired_permanent') {
        addFinding(findings, RouteTerritoryErrorCode.VehicleRetired, 'routeAssignment.vehicleRefId', 'Retired vehicle cannot be assigned to a route.');
      } else if (vehicle.status !== 'active' || (vehicle.availability !== 'available' && vehicle.availability !== 'assigned')) {
        addFinding(findings, RouteTerritoryErrorCode.VehicleUnavailable, 'routeAssignment.vehicleRefId', `Vehicle unavailable ("${vehicle.status}" / "${vehicle.availability}").`);
      }
    }
  }

  const fleetCtx = toFleetContext(ctx);
  if (a.driverRef !== null) {
    const dRes = validateDriverAssignmentRef(a.driverRef, fleetCtx, vehicleRefId ?? undefined);
    if (!dRes.ok) {
      for (const f of dRes.findings) {
        addFinding(findings, RouteTerritoryErrorCode.IdentityUnavailable, f.path, f.message);
      }
    }
  }
  if (a.salesmanRef !== null) {
    const sRes = validateSalesmanAssignmentRef(a.salesmanRef, fleetCtx, vehicleRefId ?? undefined);
    if (!sRes.ok) {
      for (const f of sRes.findings) {
        addFinding(findings, RouteTerritoryErrorCode.IdentityUnavailable, f.path, f.message);
      }
    }
  }

  const periodRes = validateAssignmentEffectivePeriod(a.effectivePeriod, 'routeAssignment.effectivePeriod');
  if (!periodRes.ok) {
    for (const f of periodRes.findings) {
      addFinding(findings, RouteTerritoryErrorCode.InvalidEffectivePeriod, f.path, f.message);
    }
  }
  const statusOk = checkEnumValue(a.status, ROUTE_ASSIGNMENT_STATUSES, 'routeAssignment.status', findings, RouteTerritoryErrorCode.InvalidStatus, 'route assignment status');
  if (typeof a.isHistorical !== 'boolean') {
    addFinding(findings, RouteTerritoryErrorCode.MalformedInput, 'routeAssignment.isHistorical', 'Expected boolean.');
  } else if (statusOk) {
    const isTerm = TERMINAL_ROUTE_ASSIGNMENT_STATUSES.has(a.status as RouteAssignmentStatus);
    if (a.isHistorical && !isTerm) {
      addFinding(findings, RouteTerritoryErrorCode.ImmutableFieldViolation, 'routeAssignment.isHistorical', 'Active/proposed assignment cannot be marked historical.');
    }
    if (!a.isHistorical && isTerm) {
      addFinding(findings, RouteTerritoryErrorCode.ImmutableFieldViolation, 'routeAssignment.isHistorical', 'Terminal assignment must be marked historical.');
    }
  }

  checkStrictId(a.supersedesRouteAssignmentId, 'routeAssignment.supersedesRouteAssignmentId', findings, true);
  checkStrictId(a.supersededByRouteAssignmentId, 'routeAssignment.supersededByRouteAssignmentId', findings, true);
  const proposedBy = checkStrictId(a.proposedByActorId, 'routeAssignment.proposedByActorId', findings);
  const approvedBy = checkStrictId(a.approvedByActorId, 'routeAssignment.approvedByActorId', findings, true);
  if (statusOk && a.status === 'active') {
    if (approvedBy === null) {
      addFinding(findings, RouteTerritoryErrorCode.SodViolation, 'routeAssignment.approvedByActorId', 'Active route assignment requires independent approver.');
    }
    if (proposedBy !== null && approvedBy !== null && proposedBy === approvedBy) {
      addFinding(findings, RouteTerritoryErrorCode.SodViolation, 'routeAssignment.approvedByActorId', 'Proposer cannot self-approve route assignment.');
    }
  }
  checkStrictId(a.cancelledByActorId, 'routeAssignment.cancelledByActorId', findings, true);
  checkText(a.cancellationReason, 'routeAssignment.cancellationReason', findings, { nullable: true, minLen: 5 });
  checkEvidenceRefs(a.evidenceRefs, 'routeAssignment.evidenceRefs', ctx.expectedTenantId, findings);
  checkPositiveInt(a.version, 'routeAssignment.version', findings, 1);
  checkFalseFlag(a.authorizesLiveTrip, 'routeAssignment.authorizesLiveTrip', findings, 'Route assignment never authorizes a live trip.');
  checkFalseFlag(a.providesConcurrencySafety, 'routeAssignment.providesConcurrencySafety', findings, 'Pure contract cannot claim concurrency safety.');
  return finalize(raw as RouteAssignmentRecord, findings);
}

export function validateNoRouteAssignmentConflicts(
  assignments: readonly RouteAssignmentRecord[],
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<readonly RouteAssignmentRecord[]> {
  const findings: RouteTerritoryFinding[] = [];
  const seenIds = new Set<string>();
  const active = assignments.filter((a) => a.status === 'active' && !a.isHistorical);
  for (let i = 0; i < assignments.length; i += 1) {
    const a = assignments[i];
    if (a.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, RouteTerritoryErrorCode.CrossTenantReference, `assignments[${i}].tenantId`, 'Tenant mismatch.');
    }
    if (seenIds.has(a.routeAssignmentId)) {
      addFinding(findings, RouteTerritoryErrorCode.DuplicateAssignmentId, `assignments[${i}].routeAssignmentId`, `Duplicate routeAssignmentId "${a.routeAssignmentId}".`);
    }
    seenIds.add(a.routeAssignmentId);
  }
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i];
      const b = active[j];
      if (!periodsOverlap(a.effectivePeriod, b.effectivePeriod)) continue;
      if (a.routeVersionId === b.routeVersionId) {
        addFinding(findings, RouteTerritoryErrorCode.OverlappingAssignment, `assignments[${b.routeAssignmentId}]`, 'Overlapping active assignment for the same route.');
      } else if (a.vehicleRefId === b.vehicleRefId) {
        addFinding(findings, RouteTerritoryErrorCode.OverlappingAssignment, `assignments[${b.routeAssignmentId}]`, 'Same vehicle assigned to overlapping active routes.');
      }
    }
  }
  return finalize(assignments, findings);
}

export function validateCreateRouteAssignmentRequest(
  raw: unknown,
  route: ManagedRouteRecord | undefined,
  vehicle: VehicleRegistryRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<CreateRouteAssignmentRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'createRouteAssignment', findings)) {
    return finalize(raw as CreateRouteAssignmentRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'createRouteAssignment', findings);
  checkIdempotencyFields(r, 'createRouteAssignment', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'createRouteAssignment.tenantId', findings);
  checkStrictId(r.requestedByActorId, 'createRouteAssignment.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'createRouteAssignment.requestedByActorKind', findings);
  checkIsoUtc(r.requestedAtUtc, 'createRouteAssignment.requestedAtUtc', findings);
  const aRes = validateRouteAssignmentRecord(r.assignment, route, vehicle, ctx);
  if (!aRes.ok) findings.push(...aRes.findings);
  else if (ctx.existingRouteAssignments) {
    const cRes = validateNoRouteAssignmentConflicts([...ctx.existingRouteAssignments, aRes.value], ctx);
    if (!cRes.ok) findings.push(...cRes.findings);
  }
  return finalize(raw as CreateRouteAssignmentRequest, findings);
}

export function validateReassignRouteRequest(
  raw: unknown,
  previous: RouteAssignmentRecord,
  targetRoute: ManagedRouteRecord | undefined,
  targetVehicle: VehicleRegistryRecord | undefined,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<ReassignRouteRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'reassignRoute', findings)) {
    return finalize(raw as ReassignRouteRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  if (ctx.policyFlags?.allowRouteReassignment !== true) {
    addFinding(
      findings,
      RouteTerritoryErrorCode.PolicyBoundaryBlocked,
      'policyFlags.allowRouteReassignment',
      'Route reassignment blocked pending P9-OD-04 ratification.',
    );
  }
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'reassignRoute', findings);
  checkIdempotencyFields(r, 'reassignRoute', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'reassignRoute.tenantId', findings);
  if (r.previousRouteAssignmentId !== previous.routeAssignmentId) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidReassignment, 'reassignRoute.previousRouteAssignmentId', 'Mismatch with previous assignment.');
  }
  if (r.previousRouteVersionId !== previous.routeVersionId) {
    addFinding(findings, RouteTerritoryErrorCode.SilentTransferForbidden, 'reassignRoute.previousRouteVersionId', 'Previous route mismatch — silent transfer forbidden.');
  }
  const expVer = checkPositiveInt(r.previousExpectedVersion, 'reassignRoute.previousExpectedVersion', findings, 1);
  if (expVer !== null && expVer !== previous.version) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidVersion, 'reassignRoute.previousExpectedVersion', `Stale version: expected ${previous.version}.`);
  }
  if (previous.status !== 'active' || previous.isHistorical) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidReassignment, 'previous.status', 'Only non-historical active assignments can be reassigned.');
  }
  checkText(r.reassignmentReason, 'reassignRoute.reassignmentReason', findings, { minLen: 5 });
  const reqBy = checkStrictId(r.requestedByActorId, 'reassignRoute.requestedByActorId', findings);
  const approver = checkStrictId(r.approverActorId, 'reassignRoute.approverActorId', findings);
  if (reqBy !== null && approver !== null && reqBy === approver) {
    addFinding(findings, RouteTerritoryErrorCode.SodViolation, 'reassignRoute.approverActorId', 'Requester cannot self-approve reassignment.');
  }
  checkNonAiActorKind(r.requestedByActorKind, 'reassignRoute.requestedByActorKind', findings);
  const ev = checkEvidenceRefs(r.evidenceRefs, 'reassignRoute.evidenceRefs', ctx.expectedTenantId, findings);
  if (!ev.some((e) => e.evidenceKind === 'reassignment_authorization')) {
    addFinding(findings, RouteTerritoryErrorCode.MissingEvidence, 'reassignRoute.evidenceRefs', 'Reassignment requires reassignment_authorization evidence.');
  }
  checkIsoUtc(r.requestedAtUtc, 'reassignRoute.requestedAtUtc', findings);
  const repRes = validateRouteAssignmentRecord(r.replacementAssignment, targetRoute, targetVehicle, ctx);
  if (!repRes.ok) findings.push(...repRes.findings);
  else {
    if (repRes.value.routeAssignmentId === previous.routeAssignmentId) {
      addFinding(findings, RouteTerritoryErrorCode.SilentTransferForbidden, 'reassignRoute.replacementAssignment.routeAssignmentId', 'Replacement must use a new routeAssignmentId.');
    }
    if (repRes.value.supersedesRouteAssignmentId !== previous.routeAssignmentId) {
      addFinding(findings, RouteTerritoryErrorCode.InvalidReassignment, 'reassignRoute.replacementAssignment.supersedesRouteAssignmentId', 'Replacement must link supersedesRouteAssignmentId to previous.');
    }
    if (ctx.existingRouteAssignments) {
      const others = ctx.existingRouteAssignments.filter((x) => x.routeAssignmentId !== previous.routeAssignmentId);
      const cRes = validateNoRouteAssignmentConflicts([...others, repRes.value], ctx);
      if (!cRes.ok) findings.push(...cRes.findings);
    }
  }
  return finalize(raw as ReassignRouteRequest, findings);
}

export function validateCancelRouteAssignmentRequest(
  raw: unknown,
  current: RouteAssignmentRecord,
  ctx: RouteTerritoryValidationContext,
): RouteTerritoryValidationResult<CancelRouteAssignmentRequest> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(raw, 'cancelRouteAssignment', findings)) {
    return finalize(raw as CancelRouteAssignmentRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'cancelRouteAssignment', findings);
  checkIdempotencyFields(r, 'cancelRouteAssignment', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'cancelRouteAssignment.tenantId', findings);
  if (r.routeAssignmentId !== current.routeAssignmentId) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidCancellation, 'cancelRouteAssignment.routeAssignmentId', 'Mismatch with current assignment.');
  }
  if (r.routeVersionId !== current.routeVersionId) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidCancellation, 'cancelRouteAssignment.routeVersionId', 'Mismatch with current route.');
  }
  const expVer = checkPositiveInt(r.expectedVersion, 'cancelRouteAssignment.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== current.version) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidVersion, 'cancelRouteAssignment.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  checkText(r.cancellationReason, 'cancelRouteAssignment.cancellationReason', findings, { minLen: 5 });
  const ev = checkEvidenceRefs(r.evidenceRefs, 'cancelRouteAssignment.evidenceRefs', ctx.expectedTenantId, findings);
  const reqBy = checkStrictId(r.requestedByActorId, 'cancelRouteAssignment.requestedByActorId', findings);
  const approver = checkStrictId(r.approverActorId, 'cancelRouteAssignment.approverActorId', findings, true);
  const tr = validateRouteTerritoryTransition({
    domain: 'route_assignment',
    fromStatus: current.status,
    toStatus: 'cancelled',
    actorId: (approver ?? reqBy) as ActorId,
    priorActorId: reqBy as ActorId,
    actorKind: r.requestedByActorKind as ActorKind,
    actorCategory: r.requestedByActorCategory as FleetActorCategory,
    currentVersion: current.version,
    nextVersion: current.version + 1,
    evidenceRefs: ev,
    tenantId: ctx.expectedTenantId,
  });
  if (!tr.ok) findings.push(...tr.findings);
  checkIsoUtc(r.requestedAtUtc, 'cancelRouteAssignment.requestedAtUtc', findings);
  return finalize(raw as CancelRouteAssignmentRequest, findings);
}

// ---------------------------------------------------------------------------
// Lifecycle Transition Guard
// ---------------------------------------------------------------------------

export interface RouteTerritoryTransitionRequest {
  readonly domain: RouteTransitionDomain;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly actorCategory: FleetActorCategory;
  readonly priorActorId?: ActorId | null;
  readonly currentVersion: number;
  readonly nextVersion: number;
  readonly evidenceRefs: readonly RouteTerritoryEvidenceRef[];
  readonly tenantId: TenantId;
}

export function validateRouteTerritoryTransition(
  req: RouteTerritoryTransitionRequest,
): RouteTerritoryValidationResult<RouteTransitionRuleSpec> {
  const findings: RouteTerritoryFinding[] = [];
  if (!scanHostileInput(req, 'transition', findings)) {
    return finalize(null as unknown as RouteTransitionRuleSpec, findings);
  }
  checkNonAiActorKind(req.actorKind, 'transition.actorKind', findings);
  const actorId = checkStrictId(req.actorId, 'transition.actorId', findings);
  checkStrictId(req.tenantId, 'transition.tenantId', findings);
  const curVer = checkPositiveInt(req.currentVersion, 'transition.currentVersion', findings, 1);
  const nextVer = checkPositiveInt(req.nextVersion, 'transition.nextVersion', findings, 2);
  if (curVer !== null && nextVer !== null && nextVer !== curVer + 1) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidVersion, 'transition.nextVersion', `Version must increment ${curVer} -> ${curVer + 1}.`);
  }
  const rules = TRANSITION_RULES[req.domain];
  if (!rules) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidStatus, 'transition.domain', 'Unknown transition domain.');
    return finalize(null as unknown as RouteTransitionRuleSpec, findings);
  }
  const isTerminal =
    ((req.domain === 'territory' || req.domain === 'route') && req.fromStatus === 'retired') ||
    (req.domain === 'route_assignment' && TERMINAL_ROUTE_ASSIGNMENT_STATUSES.has(req.fromStatus as RouteAssignmentStatus));
  if (isTerminal) {
    addFinding(findings, RouteTerritoryErrorCode.TerminalStateLocked, 'transition.fromStatus', `Status "${req.fromStatus}" is terminal and immutable.`);
    return finalize(null as unknown as RouteTransitionRuleSpec, findings);
  }
  const rule = rules.find((x) => x.fromStatus === req.fromStatus && x.toStatus === req.toStatus);
  if (!rule) {
    addFinding(findings, RouteTerritoryErrorCode.InvalidTransition, 'transition.toStatus', `Transition "${req.fromStatus}" -> "${req.toStatus}" not allowed in "${req.domain}".`);
    return finalize(null as unknown as RouteTransitionRuleSpec, findings);
  }
  if (!rule.authorizedActorCategories.includes(req.actorCategory)) {
    addFinding(findings, RouteTerritoryErrorCode.UnauthorizedActorCategory, 'transition.actorCategory', `Actor category "${req.actorCategory}" cannot perform "${req.fromStatus}" -> "${req.toStatus}".`);
  }
  if (rule.requiresSod && req.priorActorId != null && actorId !== null && req.priorActorId === actorId) {
    addFinding(findings, RouteTerritoryErrorCode.SodViolation, 'transition.actorId', 'Segregation of duties violation.');
  }
  const kinds = new Set(
    Array.isArray(req.evidenceRefs)
      ? req.evidenceRefs.filter((e) => e && e.tenantId === req.tenantId).map((e) => e.evidenceKind)
      : [],
  );
  for (const needed of rule.requiredEvidenceKinds) {
    if (!kinds.has(needed)) {
      addFinding(findings, RouteTerritoryErrorCode.MissingEvidence, 'transition.evidenceRefs', `Required evidence kind "${needed}" missing.`);
    }
  }
  return finalize(rule, findings);
}
