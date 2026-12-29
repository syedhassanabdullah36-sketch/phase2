/**
 * P9.03 — Deterministic, Pure Vehicle Registry & Fleet Assignment Validators.
 *
 * DB-agnostic, isomorphic, fail-closed validators implementing P9.01 and P9.02
 * conventions over `src/shared/vehicleFleetContracts.ts`:
 * - Hostile-input scanner (`Reflect.ownKeys`, `FORBIDDEN_PROTOTYPE_KEYS`, accessors,
 *   symbols, circular refs, depth/node caps, client-auth/bypass key bans).
 * - Zero mutation of input objects (caller-frozen objects stay untouched).
 * - Strict tenant isolation across root records and every nested ref/evidence entry.
 * - Explicit identity verification checks (`NO_AI`, `vehicleRefId !== actorId`,
 *   rejects missing/malformed/unverified/unavailable identity refs, NO fake `EmployeeId`).
 * - Exact `BigInt` `ScaledQuantity` (`QUANTITY_SCALE = 1000`) strictly positive
 *   capacity checks plus `CAPACITY_DIMENSION_TO_UNIT_DIMENSION` unit validation.
 * - Explicit vehicle status, availability, retirement, duplicate active registration,
 *   overlapping interval, duplicate active assignment, silent vehicle transfer, and
 *   conflicting active trip checks.
 * - Complete transition guard enforcing `VEHICLE_REGISTRY_TRANSITION_RULES` and
 *   `FLEET_ASSIGNMENT_TRANSITION_RULES` (source/target, preconditions, required
 *   evidence kinds, actor category, SoD, version `+1`, terminal lock, idempotency).
 * - Pure validation ONLY — never claims durable uniqueness or concurrency safety.
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, or `new Function`.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { UnitDimension } from './catalogueTaxonomy.ts';
import {
  validateResponsibleCustodian,
  validateVehicleCustodyReference,
} from './custodyContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import {
  CAPACITY_DIMENSION_TO_UNIT_DIMENSION,
  type CapacityDimension,
} from './vanLoadPlanningContracts.ts';
import type { VanTripStatus } from './vanSalesContracts.ts';
import {
  isValidIsoDateOnly,
  isValidIsoUtcTimestamp,
} from './vanSalesValidators.ts';
import {
  FLEET_ASSIGNMENT_TRANSITION_RULES,
  MAX_CAPACITY_ENTRIES,
  MAX_FLEET_EVIDENCE_REFS,
  MAX_FLEET_TEXT_LENGTH,
  MAX_VEHICLE_REG_LENGTH,
  VEHICLE_FLEET_CONTRACT_VERSION,
  VEHICLE_REGISTRY_TRANSITION_RULES,
  VehicleFleetErrorCode,
  type AssignmentEffectivePeriod,
  type CancelFleetAssignmentRequest,
  type CreateFleetAssignmentRequest,
  type CreateVehicleRequest,
  type DeactivateVehicleRequest,
  type DriverAssignmentRef,
  type FleetActiveTripSnapshot,
  type FleetActorCategory,
  type FleetAssignmentStatus,
  type FleetAuthorityAvailability,
  type FleetEvidenceKind,
  type FleetIdempotencyRecord,
  type FleetIdentityVerificationState,
  type FleetTransitionDomain,
  type FleetTransitionRuleSpec,
  type FleetVehicleAssignment,
  type ReassignVehicleRequest,
  type RetireVehicleRequest,
  type SalesmanAssignmentRef,
  type UpdateVehicleRequest,
  type VehicleAvailabilityState,
  type VehicleCapacityEntry,
  type VehicleCategory,
  type VehicleFleetEvidenceRef,
  type VehicleRegistrationReference,
  type VehicleRegistryRecord,
  type VehicleRegistryStatus,
} from './vehicleFleetContracts.ts';

// ---------------------------------------------------------------------------
// Public Result & Validation Context Shapes
// ---------------------------------------------------------------------------

export interface VehicleFleetFinding {
  readonly code: VehicleFleetErrorCode;
  readonly path: string;
  readonly message: string;
}

export type VehicleFleetValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VehicleFleetFinding[] };

export type FleetIdempotencyOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay_match'; readonly existing: FleetIdempotencyRecord }
  | { readonly kind: 'conflict'; readonly finding: VehicleFleetFinding };

export interface FleetPolicyFlags {
  /** P9-OD-02: multiple concurrent salesmen on same vehicle only when explicitly ratified. */
  readonly allowMultipleSalesmenPerVehicle?: boolean;
  /** P9-OD-03: multiple non-overlapping active trips per vehicle per day only when ratified. */
  readonly allowMultipleTripsPerVehiclePerDay?: boolean;
  /** P7 posting restriction must remain true. */
  readonly warehousePostingDisabled?: boolean;
}

export interface FleetValidationContext {
  readonly expectedTenantId: TenantId;
  readonly currentAsOfDateIso?: string;
  readonly currentAsOfUtc?: string;
  readonly existingVehicles?: readonly VehicleRegistryRecord[];
  readonly existingAssignments?: readonly FleetVehicleAssignment[];
  readonly existingActiveTrips?: readonly FleetActiveTripSnapshot[];
  readonly priorOperationIds?: ReadonlySet<string>;
  readonly priorIdempotencyRecords?: readonly FleetIdempotencyRecord[];
  readonly requireAvailableAuthorities?: readonly (keyof FleetAuthorityAvailability)[];
  readonly authorities?: Partial<FleetAuthorityAvailability>;
  readonly policyFlags?: FleetPolicyFlags;
}

// ---------------------------------------------------------------------------
// Constants & Closed Sets
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const REG_RAW_RE = /^[A-Za-z0-9][A-Za-z0-9\s._/-]{0,63}$/;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 10_000;
const MAX_BIGINT_TEXT_LEN = 32;

const CLIENT_AUTH_OR_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'overrideretired',
  'skipconflictcheck',
  'skipidentitycheck',
  'forceassign',
  'forceauthorize',
  'isauthorized',
  'serververified',
  'trustedclient',
  'enablewarehouseposting',
  'posttoledger',
  'roleoverride',
  'permissionoverride',
]);

const VEHICLE_CATEGORIES: ReadonlySet<VehicleCategory> = new Set([
  'van_cargo',
  'van_chilled',
  'pickup_light',
  'truck_medium',
  'motorbike_courier',
  'three_wheeler',
  'other',
]);

const REGISTRY_STATUSES: ReadonlySet<VehicleRegistryStatus> = new Set([
  'draft',
  'active',
  'maintenance',
  'inactive',
  'retired',
]);

const AVAILABILITY_STATES: ReadonlySet<VehicleAvailabilityState> = new Set([
  'available',
  'assigned',
  'in_trip',
  'maintenance_hold',
  'readiness_blocked',
  'inactive_hold',
  'retired_permanent',
  'unknown',
]);

const ASSIGNMENT_STATUSES: ReadonlySet<FleetAssignmentStatus> = new Set([
  'proposed',
  'active',
  'completed',
  'superseded',
  'cancelled',
  'revoked',
]);

const TERMINAL_ASSIGNMENT_STATUSES: ReadonlySet<FleetAssignmentStatus> = new Set([
  'completed',
  'superseded',
  'cancelled',
  'revoked',
]);

const EVIDENCE_KINDS: ReadonlySet<FleetEvidenceKind> = new Set([
  'registration_document',
  'inspection_certificate',
  'capacity_specification',
  'maintenance_work_order',
  'deactivation_notice',
  'retirement_certificate',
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

const IDENTITY_STATES: ReadonlySet<FleetIdentityVerificationState> = new Set([
  'verified_actor_ref',
  'unverified',
  'unavailable',
]);

const CAPACITY_DIMENSIONS: ReadonlySet<CapacityDimension> = new Set([
  'gross_weight',
  'cargo_volume',
  'pallet_positions',
  'custom_limit',
]);

const UNIT_DIMENSIONS: ReadonlySet<UnitDimension> = new Set([
  UnitDimension.Count,
  UnitDimension.Mass,
  UnitDimension.Volume,
  UnitDimension.Length,
  UnitDimension.Area,
]);

const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

const STORAGE_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);
const CREW_ROLES: ReadonlySet<string> = new Set(['driver', 'salesman', 'helper']);
const ACTIVE_TRIP_CONFLICT_STATUSES: ReadonlySet<VanTripStatus> = new Set([
  'loading',
  'stock_verified',
  'dispatched',
  'in_progress',
  'returning',
]);

const ASSIGNABLE_AVAILABILITY_STATES: ReadonlySet<VehicleAvailabilityState> = new Set([
  'available',
  'assigned',
]);

const ALL_TRANSITION_RULES: Readonly<
  Record<FleetTransitionDomain, readonly FleetTransitionRuleSpec[]>
> = Object.freeze({
  vehicle_registry: VEHICLE_REGISTRY_TRANSITION_RULES,
  fleet_assignment: FLEET_ASSIGNMENT_TRANSITION_RULES,
});

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function addFinding(
  findings: VehicleFleetFinding[],
  code: VehicleFleetErrorCode,
  path: string,
  message: string,
): void {
  findings.push({ code, path, message });
}

function finalize<T>(
  value: T,
  findings: VehicleFleetFinding[],
): VehicleFleetValidationResult<T> {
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

function periodsOverlap(a: AssignmentEffectivePeriod, b: AssignmentEffectivePeriod): boolean {
  return (
    compareIsoUtc(a.validFromUtc, b.validUntilUtc) < 0 &&
    compareIsoUtc(b.validFromUtc, a.validUntilUtc) < 0
  );
}

/**
 * Pure deterministic vehicle registration normalization (uppercase ASCII,
 * strips whitespace/hyphens/underscores/slashes/dots). Returns `null` if invalid.
 */
export function normalizeVehicleRegistration(raw: unknown): string | null {
  if (
    typeof raw !== 'string' ||
    raw.trim().length === 0 ||
    raw.length > MAX_VEHICLE_REG_LENGTH ||
    CONTROL_CHAR_RE.test(raw) ||
    !REG_RAW_RE.test(raw.trim())
  ) {
    return null;
  }
  const normalized = raw.trim().replace(/[\s._/-]+/g, '').toUpperCase();
  if (normalized.length < 2 || normalized.length > MAX_VEHICLE_REG_LENGTH) return null;
  return normalized;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VehicleFleetFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(
          findings,
          VehicleFleetErrorCode.HostileInput,
          path,
          `Unsupported ${typeof value} value rejected.`,
        );
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VehicleFleetErrorCode.HostileInput, path, 'Input exceeds max node limit.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VehicleFleetErrorCode.HostileInput, path, 'Input exceeds max nesting depth.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VehicleFleetErrorCode.HostileInput, path, 'Circular reference rejected.');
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
      addFinding(findings, VehicleFleetErrorCode.HostileInput, path, 'Non-plain object prototype rejected.');
      return false;
    }

    const keys = Reflect.ownKeys(value);
    for (const key of keys) {
      if (typeof key === 'symbol') {
        addFinding(findings, VehicleFleetErrorCode.HostileInput, path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(
          findings,
          VehicleFleetErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key "${key}" rejected.`,
        );
        return false;
      }
      if (CLIENT_AUTH_OR_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(
          findings,
          VehicleFleetErrorCode.ClientAuthClaimForbidden,
          `${path}.${key}`,
          `Client-controlled authorization or bypass key "${key}" rejected.`,
        );
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(
          findings,
          VehicleFleetErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property "${key}" rejected.`,
        );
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
  findings: VehicleFleetFinding[],
  nullable = false,
  code: VehicleFleetErrorCode = VehicleFleetErrorCode.InvalidIdentifier,
): string | null {
  if (value === null && nullable) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    CONTROL_CHAR_RE.test(value) ||
    !STRICT_ID_RE.test(value)
  ) {
    addFinding(findings, code, path, 'Identifier must be a strict non-empty ASCII token (1..128 chars).');
    return null;
  }
  return value;
}

function checkTenantId(
  value: unknown,
  expectedTenantId: TenantId,
  path: string,
  findings: VehicleFleetFinding[],
): void {
  const id = checkStrictId(value, path, findings, false);
  if (id !== null && id !== expectedTenantId) {
    addFinding(
      findings,
      VehicleFleetErrorCode.CrossTenantReference,
      path,
      `Tenant mismatch: expected "${expectedTenantId}".`,
    );
  }
}

function checkText(
  value: unknown,
  path: string,
  findings: VehicleFleetFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_FLEET_TEXT_LENGTH;
  if (
    typeof value !== 'string' ||
    value.trim().length < minLen ||
    value.length > maxLen ||
    CONTROL_CHAR_RE.test(value)
  ) {
    addFinding(
      findings,
      VehicleFleetErrorCode.MalformedInput,
      path,
      `Text must be ${minLen}..${maxLen} printable characters.`,
    );
    return null;
  }
  return value;
}

function checkSha256(
  value: unknown,
  path: string,
  findings: VehicleFleetFinding[],
): string | null {
  if (typeof value !== 'string' || !SHA256_HEX_RE.test(value)) {
    addFinding(
      findings,
      VehicleFleetErrorCode.MissingEvidence,
      path,
      'Expected lowercase 64-character SHA-256 hex digest.',
    );
    return null;
  }
  return value;
}

function checkIsoDate(
  value: unknown,
  path: string,
  findings: VehicleFleetFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoDateOnly(value)) {
    addFinding(findings, VehicleFleetErrorCode.InvalidDate, path, 'Expected strict calendar date YYYY-MM-DD.');
    return null;
  }
  return value;
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VehicleFleetFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VehicleFleetErrorCode.InvalidTimestamp, path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkPositiveInt(
  value: unknown,
  path: string,
  findings: VehicleFleetFinding[],
  minVal = 1,
): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minVal) {
    addFinding(findings, VehicleFleetErrorCode.InvalidVersion, path, `Expected safe integer >= ${minVal}.`);
    return null;
  }
  return value;
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: VehicleFleetFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, VehicleFleetErrorCode.AiActorForbidden, path, 'AI agents cannot hold fleet or assignment authority (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VehicleFleetErrorCode.IdentityInvalid, path, 'Invalid ActorKind.');
  }
}

function checkContractVersion(
  record: Record<string, unknown>,
  path: string,
  findings: VehicleFleetFinding[],
): void {
  if (record.contractVersion !== VEHICLE_FLEET_CONTRACT_VERSION) {
    addFinding(
      findings,
      VehicleFleetErrorCode.MalformedInput,
      `${path}.contractVersion`,
      `Expected contractVersion "${VEHICLE_FLEET_CONTRACT_VERSION}".`,
    );
  }
}

function checkFalseFlag(
  value: unknown,
  path: string,
  findings: VehicleFleetFinding[],
  message: string,
): void {
  if (value !== false) {
    addFinding(findings, VehicleFleetErrorCode.NonClaimBoundaryViolation, path, message);
  }
}

function checkEnumValue<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
  path: string,
  findings: VehicleFleetFinding[],
  code: VehicleFleetErrorCode,
  label: string,
): value is T {
  if (typeof value !== 'string' || !allowed.has(value as T)) {
    addFinding(findings, code, path, `Invalid ${label}.`);
    return false;
  }
  return true;
}

function checkRequiredAuthorities(
  ctx: FleetValidationContext,
  findings: VehicleFleetFinding[],
): void {
  if (!ctx.requireAvailableAuthorities) return;
  for (const key of ctx.requireAvailableAuthorities) {
    const state = ctx.authorities?.[key] ?? 'unavailable';
    if (state !== 'available') {
      const code =
        key === 'identityAuthority'
          ? VehicleFleetErrorCode.IdentityAuthorityUnavailable
          : key === 'persistenceAuthority'
            ? VehicleFleetErrorCode.PersistenceAuthorityUnavailable
            : key === 'vehicleRegistryAuthority'
              ? VehicleFleetErrorCode.RegistryAuthorityUnavailable
              : VehicleFleetErrorCode.MissingEvidence;
      addFinding(
        findings,
        code,
        `authorities.${key}`,
        `Required authority "${key}" is "${state}"; request fails closed.`,
      );
    }
  }
}

function checkEvidenceRefs(
  raw: unknown,
  path: string,
  expectedTenantId: TenantId,
  findings: VehicleFleetFinding[],
): VehicleFleetEvidenceRef[] {
  if (!Array.isArray(raw) || raw.length > MAX_FLEET_EVIDENCE_REFS) {
    addFinding(
      findings,
      VehicleFleetErrorCode.MissingEvidence,
      path,
      `evidenceRefs must be an array with at most ${MAX_FLEET_EVIDENCE_REFS} entries.`,
    );
    return [];
  }
  const seen = new Set<string>();
  const valid: VehicleFleetEvidenceRef[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item: unknown = raw[i];
    const p = `${path}[${i}]`;
    if (!isPlainRecord(item)) {
      addFinding(findings, VehicleFleetErrorCode.MissingEvidence, p, 'Evidence entry must be a plain object.');
      continue;
    }
    const id = checkStrictId(item.evidenceId, `${p}.evidenceId`, findings);
    if (id !== null) {
      if (seen.has(id)) {
        addFinding(findings, VehicleFleetErrorCode.MalformedInput, `${p}.evidenceId`, `Duplicate evidenceId "${id}".`);
      }
      seen.add(id);
    }
    checkTenantId(item.tenantId, expectedTenantId, `${p}.tenantId`, findings);
    checkEnumValue(item.evidenceKind, EVIDENCE_KINDS, `${p}.evidenceKind`, findings, VehicleFleetErrorCode.MissingEvidence, 'evidenceKind');
    checkText(item.referenceCode, `${p}.referenceCode`, findings, { maxLen: 128 });
    checkSha256(item.digestSha256, `${p}.digestSha256`, findings);
    checkStrictId(item.capturedByActorId, `${p}.capturedByActorId`, findings, false, VehicleFleetErrorCode.IdentityInvalid);
    checkIsoUtc(item.capturedAtUtc, `${p}.capturedAtUtc`, findings);
    if (typeof item.storageAvailability !== 'string' || !STORAGE_STATES.has(item.storageAvailability)) {
      addFinding(findings, VehicleFleetErrorCode.MissingEvidence, `${p}.storageAvailability`, 'Invalid storageAvailability.');
    }
    checkFalseFlag(
      item.isCryptographicallyAnchored,
      `${p}.isCryptographicallyAnchored`,
      findings,
      'Evidence refs in P9.03 are not cryptographically anchored.',
    );
    valid.push(item as unknown as VehicleFleetEvidenceRef);
  }
  return valid;
}

function checkIdempotencyFields(
  record: Record<string, unknown>,
  path: string,
  ctx: FleetValidationContext,
  findings: VehicleFleetFinding[],
): FleetIdempotencyOutcome {
  const opId = checkStrictId(record.operationId, `${path}.operationId`, findings);
  const idemKey = checkStrictId(record.idempotencyKey, `${path}.idempotencyKey`, findings);
  const digest = checkSha256(record.requestDigestSha256, `${path}.requestDigestSha256`, findings);
  if (opId === null || idemKey === null || digest === null) {
    return { kind: 'fresh' };
  }

  if (ctx.priorIdempotencyRecords && ctx.priorIdempotencyRecords.length > 0) {
    const outcome = evaluateFleetIdempotency(
      {
        tenantId: ctx.expectedTenantId,
        operationId: opId as FleetIdempotencyRecord['operationId'],
        idempotencyKey: idemKey,
        requestDigestSha256: digest,
      },
      ctx.priorIdempotencyRecords,
    );
    if (outcome.kind === 'conflict') {
      findings.push(outcome.finding);
    }
    return outcome;
  }

  if (ctx.priorOperationIds?.has(opId)) {
    const finding: VehicleFleetFinding = {
      code: VehicleFleetErrorCode.DuplicateOperationId,
      path: `${path}.operationId`,
      message: `Duplicate operationId "${opId}" rejected.`,
    };
    findings.push(finding);
    return { kind: 'conflict', finding };
  }

  return { kind: 'fresh' };
}

function getAssignmentActorId(a: FleetVehicleAssignment): ActorId | null {
  if (a.role === 'driver') return a.driverRef?.driverActorId ?? null;
  if (a.role === 'salesman') return a.salesmanRef?.salesmanActorId ?? null;
  return a.helperActorId ?? null;
}

// ---------------------------------------------------------------------------
// Public Authority & Idempotency Helpers
// ---------------------------------------------------------------------------

export function assertFleetAuthorityAvailable(
  authority: keyof FleetAuthorityAvailability,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<keyof FleetAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    const code =
      authority === 'identityAuthority'
        ? VehicleFleetErrorCode.IdentityAuthorityUnavailable
        : authority === 'persistenceAuthority'
          ? VehicleFleetErrorCode.PersistenceAuthorityUnavailable
          : authority === 'vehicleRegistryAuthority'
            ? VehicleFleetErrorCode.RegistryAuthorityUnavailable
            : VehicleFleetErrorCode.MissingEvidence;
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code,
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

export function evaluateFleetIdempotency(
  incoming: FleetIdempotencyRecord,
  priorRecords: readonly FleetIdempotencyRecord[],
): FleetIdempotencyOutcome {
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
          ? VehicleFleetErrorCode.IdempotencyPayloadConflict
          : VehicleFleetErrorCode.DuplicateOperationId,
        path: sameKey ? 'idempotencyKey' : 'operationId',
        message: sameKey
          ? `Idempotency key "${incoming.idempotencyKey}" replayed with mismatched payload digest or operationId.`
          : `Duplicate operationId "${incoming.operationId}" rejected.`,
      },
    };
  }
  return { kind: 'fresh' };
}

// ---------------------------------------------------------------------------
// Vehicle Registration & Capacity Validators
// ---------------------------------------------------------------------------

export function validateVehicleRegistrationRef(
  raw: unknown,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<VehicleRegistrationReference> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'registrationRef', findings)) {
    return finalize(raw as VehicleRegistrationReference, findings);
  }
  const r = raw as Record<string, unknown>;
  checkStrictId(r.registrationRefId, 'registrationRef.registrationRefId', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'registrationRef.tenantId', findings);

  const normalizedFromRaw = normalizeVehicleRegistration(r.rawRegistrationNumber);
  if (normalizedFromRaw === null) {
    addFinding(
      findings,
      VehicleFleetErrorCode.InvalidRegistration,
      'registrationRef.rawRegistrationNumber',
      'rawRegistrationNumber is malformed or empty.',
    );
  }
  if (
    typeof r.normalizedRegistrationNumber !== 'string' ||
    r.normalizedRegistrationNumber !== normalizedFromRaw
  ) {
    addFinding(
      findings,
      VehicleFleetErrorCode.InvalidRegistration,
      'registrationRef.normalizedRegistrationNumber',
      'normalizedRegistrationNumber must match canonical normalization of rawRegistrationNumber.',
    );
  }
  checkText(r.issuingJurisdiction, 'registrationRef.issuingJurisdiction', findings, { maxLen: 64 });
  const validUntil = checkIsoDate(r.validUntilDateIso, 'registrationRef.validUntilDateIso', findings, true);
  if (validUntil !== null && ctx.currentAsOfDateIso && isValidIsoDateOnly(ctx.currentAsOfDateIso)) {
    if (validUntil < ctx.currentAsOfDateIso) {
      addFinding(
        findings,
        VehicleFleetErrorCode.InvalidRegistration,
        'registrationRef.validUntilDateIso',
        `Vehicle registration expired (${validUntil} < ${ctx.currentAsOfDateIso}).`,
      );
    }
  }
  checkFalseFlag(
    r.isLiveRegistryVerified,
    'registrationRef.isLiveRegistryVerified',
    findings,
    'Live external vehicle registry verification is unavailable; flag must remain false.',
  );
  return finalize(raw as VehicleRegistrationReference, findings);
}

export function validateVehicleCapacityEntries(
  raw: unknown,
  path = 'capacityEntries',
): VehicleFleetValidationResult<readonly VehicleCapacityEntry[]> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, path, findings)) {
    return finalize(raw as readonly VehicleCapacityEntry[], findings);
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CAPACITY_ENTRIES) {
    addFinding(
      findings,
      VehicleFleetErrorCode.InvalidCapacityValue,
      path,
      `capacityEntries must be a non-empty array with at most ${MAX_CAPACITY_ENTRIES} entries.`,
    );
    return finalize(raw as readonly VehicleCapacityEntry[], findings);
  }
  const seenKeys = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i] as Record<string, unknown>;
    const p = `${path}[${i}]`;
    const dimOk = checkEnumValue(
      entry.dimension,
      CAPACITY_DIMENSIONS,
      `${p}.dimension`,
      findings,
      VehicleFleetErrorCode.InvalidCapacityUnit,
      'capacity dimension',
    );
    const unitId = checkStrictId(entry.unitId, `${p}.unitId`, findings, false, VehicleFleetErrorCode.InvalidCapacityUnit);
    checkText(entry.unitCode, `${p}.unitCode`, findings, { maxLen: 32 });
    const unitDimOk = checkEnumValue(
      entry.unitDimension,
      UNIT_DIMENSIONS,
      `${p}.unitDimension`,
      findings,
      VehicleFleetErrorCode.InvalidCapacityUnit,
      'unitDimension',
    );
    if (dimOk && unitDimOk) {
      const allowedDims = CAPACITY_DIMENSION_TO_UNIT_DIMENSION[entry.dimension as CapacityDimension];
      if (!allowedDims.includes(entry.unitDimension as UnitDimension)) {
        addFinding(
          findings,
          VehicleFleetErrorCode.InvalidCapacityUnit,
          `${p}.unitDimension`,
          `UnitDimension "${entry.unitDimension}" is incompatible with capacity dimension "${entry.dimension}".`,
        );
      }
    }
    if (dimOk && unitId !== null) {
      const dupKey = `${entry.dimension}|${unitId}`;
      if (seenKeys.has(dupKey)) {
        addFinding(
          findings,
          VehicleFleetErrorCode.DuplicateCapacityDimension,
          p,
          `Duplicate capacity entry for (${entry.dimension}, ${unitId}).`,
        );
      }
      seenKeys.add(dupKey);
    }
    if (typeof entry.maxCapacity !== 'bigint') {
      addFinding(
        findings,
        VehicleFleetErrorCode.InvalidCapacityValue,
        `${p}.maxCapacity`,
        'maxCapacity must be an exact BigInt ScaledQuantity (floats, numbers, and strings rejected).',
      );
    } else if (entry.maxCapacity <= 0n) {
      addFinding(
        findings,
        VehicleFleetErrorCode.InvalidCapacityValue,
        `${p}.maxCapacity`,
        'maxCapacity must be strictly greater than zero.',
      );
    } else if (
      entry.maxCapacity > MAX_INVENTORY_SCALED_QUANTITY ||
      entry.maxCapacity.toString().length > MAX_BIGINT_TEXT_LEN
    ) {
      addFinding(
        findings,
        VehicleFleetErrorCode.InvalidCapacityValue,
        `${p}.maxCapacity`,
        'maxCapacity exceeds MAX_INVENTORY_SCALED_QUANTITY.',
      );
    }
  }
  return finalize(raw as readonly VehicleCapacityEntry[], findings);
}

// ---------------------------------------------------------------------------
// Vehicle Registry Record & Lifecycle Request Validators
// ---------------------------------------------------------------------------

function checkNoDuplicateActiveRegistration(
  tenantId: TenantId,
  vehicleRefId: string | null,
  normalizedReg: string | null,
  existingVehicles: readonly VehicleRegistryRecord[] | undefined,
  path: string,
  findings: VehicleFleetFinding[],
): void {
  if (!existingVehicles || normalizedReg === null) return;
  for (const existing of existingVehicles) {
    if (existing.tenantId !== tenantId) continue;
    if (existing.status === 'retired') continue;
    if (vehicleRefId !== null && existing.vehicleRef.vehicleRefId === vehicleRefId) continue;
    if (existing.registrationRef.normalizedRegistrationNumber === normalizedReg) {
      addFinding(
        findings,
        VehicleFleetErrorCode.DuplicateRegistration,
        path,
        `Active registration "${normalizedReg}" already belongs to vehicle "${existing.vehicleRef.vehicleRefId}".`,
      );
      return;
    }
  }
}

export function validateVehicleRegistryRecord(
  raw: unknown,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<VehicleRegistryRecord> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'vehicle', findings)) {
    return finalize(raw as VehicleRegistryRecord, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const v = raw as Record<string, unknown>;
  checkContractVersion(v, 'vehicle', findings);
  checkStrictId(v.registryRecordId, 'vehicle.registryRecordId', findings);
  checkTenantId(v.tenantId, ctx.expectedTenantId, 'vehicle.tenantId', findings);

  const vRefRes = validateVehicleCustodyReference(v.vehicleRef, ctx.expectedTenantId);
  const vehicleRefId = vRefRes.valid ? vRefRes.value.vehicleRefId : null;
  if (!vRefRes.valid) {
    addFinding(findings, VehicleFleetErrorCode.InvalidIdentifier, 'vehicle.vehicleRef', vRefRes.message);
  }

  const regRes = validateVehicleRegistrationRef(v.registrationRef, ctx);
  if (!regRes.ok) findings.push(...regRes.findings);

  checkEnumValue(v.category, VEHICLE_CATEGORIES, 'vehicle.category', findings, VehicleFleetErrorCode.MalformedInput, 'vehicle category');
  checkStrictId(v.homeWarehouseId, 'vehicle.homeWarehouseId', findings);

  const capRes = validateVehicleCapacityEntries(v.capacityEntries, 'vehicle.capacityEntries');
  if (!capRes.ok) findings.push(...capRes.findings);

  const statusOk = checkEnumValue(v.status, REGISTRY_STATUSES, 'vehicle.status', findings, VehicleFleetErrorCode.InvalidStatus, 'vehicle status');
  const availOk = checkEnumValue(v.availability, AVAILABILITY_STATES, 'vehicle.availability', findings, VehicleFleetErrorCode.InvalidStatus, 'vehicle availability');
  if (statusOk && availOk) {
    if (v.status === 'retired' && v.availability !== 'retired_permanent') {
      addFinding(findings, VehicleFleetErrorCode.VehicleRetired, 'vehicle.availability', 'Retired vehicle must have availability "retired_permanent".');
    }
    if (v.status === 'inactive' && v.availability !== 'inactive_hold') {
      addFinding(findings, VehicleFleetErrorCode.VehicleUnavailable, 'vehicle.availability', 'Inactive vehicle must have availability "inactive_hold".');
    }
    if (v.status === 'maintenance' && v.availability !== 'maintenance_hold') {
      addFinding(findings, VehicleFleetErrorCode.VehicleUnavailable, 'vehicle.availability', 'Maintenance vehicle must have availability "maintenance_hold".');
    }
  }
  if (statusOk && v.status !== 'retired' && regRes.ok) {
    checkNoDuplicateActiveRegistration(
      ctx.expectedTenantId,
      vehicleRefId,
      regRes.value.normalizedRegistrationNumber,
      ctx.existingVehicles,
      'vehicle.registrationRef.normalizedRegistrationNumber',
      findings,
    );
  }

  checkStrictId(v.activeReadinessCheckId, 'vehicle.activeReadinessCheckId', findings, true);
  checkEvidenceRefs(v.evidenceRefs, 'vehicle.evidenceRefs', ctx.expectedTenantId, findings);
  checkPositiveInt(v.historicalAssignmentCount, 'vehicle.historicalAssignmentCount', findings, 0);
  checkPositiveInt(v.version, 'vehicle.version', findings, 1);

  const created = checkIsoUtc(v.createdAtUtc, 'vehicle.createdAtUtc', findings);
  const updated = checkIsoUtc(v.updatedAtUtc, 'vehicle.updatedAtUtc', findings);
  if (created !== null && updated !== null && compareIsoUtc(created, updated) > 0) {
    addFinding(findings, VehicleFleetErrorCode.InvalidTimestamp, 'vehicle.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  const retiredAt = checkIsoUtc(v.retiredAtUtc, 'vehicle.retiredAtUtc', findings, true);
  if (statusOk && v.status === 'retired' && retiredAt === null) {
    addFinding(findings, VehicleFleetErrorCode.InvalidTimestamp, 'vehicle.retiredAtUtc', 'Retired vehicle requires retiredAtUtc.');
  }
  if (statusOk && v.status !== 'retired' && retiredAt !== null) {
    addFinding(findings, VehicleFleetErrorCode.InvalidStatus, 'vehicle.retiredAtUtc', 'Non-retired vehicle cannot have retiredAtUtc.');
  }

  checkFalseFlag(v.isLiveVehicleRegistryBacked, 'vehicle.isLiveVehicleRegistryBacked', findings, 'Live vehicle registry is unavailable.');
  checkFalseFlag(v.providesDurableUniqueness, 'vehicle.providesDurableUniqueness', findings, 'In-memory vehicle record cannot claim durable uniqueness.');

  return finalize(raw as VehicleRegistryRecord, findings);
}

export function validateCreateVehicleRequest(
  raw: unknown,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<CreateVehicleRequest> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'createVehicle', findings)) {
    return finalize(raw as CreateVehicleRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'createVehicle', findings);
  checkIdempotencyFields(r, 'createVehicle', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'createVehicle.tenantId', findings);
  const vRefRes = validateVehicleCustodyReference(r.vehicleRef, ctx.expectedTenantId);
  if (!vRefRes.valid) {
    addFinding(findings, VehicleFleetErrorCode.InvalidIdentifier, 'createVehicle.vehicleRef', vRefRes.message);
  }
  const regRes = validateVehicleRegistrationRef(r.registrationRef, ctx);
  if (!regRes.ok) findings.push(...regRes.findings);
  if (regRes.ok) {
    checkNoDuplicateActiveRegistration(
      ctx.expectedTenantId,
      null,
      regRes.value.normalizedRegistrationNumber,
      ctx.existingVehicles,
      'createVehicle.registrationRef.normalizedRegistrationNumber',
      findings,
    );
  }
  checkEnumValue(r.category, VEHICLE_CATEGORIES, 'createVehicle.category', findings, VehicleFleetErrorCode.MalformedInput, 'vehicle category');
  checkStrictId(r.homeWarehouseId, 'createVehicle.homeWarehouseId', findings);
  const capRes = validateVehicleCapacityEntries(r.capacityEntries, 'createVehicle.capacityEntries');
  if (!capRes.ok) findings.push(...capRes.findings);
  checkEvidenceRefs(r.evidenceRefs, 'createVehicle.evidenceRefs', ctx.expectedTenantId, findings);
  checkStrictId(r.requestedByActorId, 'createVehicle.requestedByActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  checkNonAiActorKind(r.requestedByActorKind, 'createVehicle.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'createVehicle.requestedByActorCategory', findings, VehicleFleetErrorCode.UnauthorizedActorCategory, 'actor category');
  if (catOk && r.requestedByActorCategory !== 'fleet_manager' && r.requestedByActorCategory !== 'supervisor') {
    addFinding(findings, VehicleFleetErrorCode.UnauthorizedActorCategory, 'createVehicle.requestedByActorCategory', 'Only fleet_manager or supervisor may create vehicle records.');
  }
  checkIsoUtc(r.requestedAtUtc, 'createVehicle.requestedAtUtc', findings);
  return finalize(raw as CreateVehicleRequest, findings);
}

export function validateUpdateVehicleRequest(
  raw: unknown,
  currentVehicle: VehicleRegistryRecord,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<UpdateVehicleRequest> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'updateVehicle', findings)) {
    return finalize(raw as UpdateVehicleRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'updateVehicle', findings);
  checkIdempotencyFields(r, 'updateVehicle', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'updateVehicle.tenantId', findings);
  if (currentVehicle.tenantId !== ctx.expectedTenantId) {
    addFinding(findings, VehicleFleetErrorCode.CrossTenantReference, 'currentVehicle.tenantId', 'Current vehicle tenant mismatch.');
  }
  if (currentVehicle.status === 'retired') {
    addFinding(findings, VehicleFleetErrorCode.TerminalStateLocked, 'currentVehicle.status', 'Retired vehicle is permanently immutable and cannot be updated.');
  }
  checkStrictId(r.registryRecordId, 'updateVehicle.registryRecordId', findings);
  checkStrictId(r.vehicleRefId, 'updateVehicle.vehicleRefId', findings);
  if (r.vehicleRefId !== currentVehicle.vehicleRef.vehicleRefId) {
    addFinding(findings, VehicleFleetErrorCode.InvalidIdentifier, 'updateVehicle.vehicleRefId', 'Target vehicleRefId does not match currentVehicle.');
  }
  const expVer = checkPositiveInt(r.expectedVersion, 'updateVehicle.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== currentVehicle.version) {
    addFinding(findings, VehicleFleetErrorCode.InvalidVersion, 'updateVehicle.expectedVersion', `Stale version: expected ${currentVehicle.version}, got ${expVer}.`);
  }
  if (r.registrationRef !== undefined) {
    const regRes = validateVehicleRegistrationRef(r.registrationRef, ctx);
    if (!regRes.ok) findings.push(...regRes.findings);
    else {
      checkNoDuplicateActiveRegistration(
        ctx.expectedTenantId,
        currentVehicle.vehicleRef.vehicleRefId,
        regRes.value.normalizedRegistrationNumber,
        ctx.existingVehicles,
        'updateVehicle.registrationRef.normalizedRegistrationNumber',
        findings,
      );
    }
  }
  if (r.category !== undefined) {
    checkEnumValue(r.category, VEHICLE_CATEGORIES, 'updateVehicle.category', findings, VehicleFleetErrorCode.MalformedInput, 'vehicle category');
  }
  if (r.homeWarehouseId !== undefined) {
    checkStrictId(r.homeWarehouseId, 'updateVehicle.homeWarehouseId', findings);
  }
  if (r.capacityEntries !== undefined) {
    const capRes = validateVehicleCapacityEntries(r.capacityEntries, 'updateVehicle.capacityEntries');
    if (!capRes.ok) findings.push(...capRes.findings);
  }
  checkEvidenceRefs(r.evidenceRefs, 'updateVehicle.evidenceRefs', ctx.expectedTenantId, findings);
  checkText(r.reason, 'updateVehicle.reason', findings, { minLen: 5 });
  checkStrictId(r.requestedByActorId, 'updateVehicle.requestedByActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  checkNonAiActorKind(r.requestedByActorKind, 'updateVehicle.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'updateVehicle.requestedByActorCategory', findings, VehicleFleetErrorCode.UnauthorizedActorCategory, 'actor category');
  if (catOk && r.requestedByActorCategory !== 'fleet_manager' && r.requestedByActorCategory !== 'supervisor') {
    addFinding(findings, VehicleFleetErrorCode.UnauthorizedActorCategory, 'updateVehicle.requestedByActorCategory', 'Only fleet_manager or supervisor may update vehicle records.');
  }
  checkIsoUtc(r.requestedAtUtc, 'updateVehicle.requestedAtUtc', findings);
  return finalize(raw as UpdateVehicleRequest, findings);
}

export function validateDeactivateVehicleRequest(
  raw: unknown,
  currentVehicle: VehicleRegistryRecord,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<DeactivateVehicleRequest> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'deactivateVehicle', findings)) {
    return finalize(raw as DeactivateVehicleRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'deactivateVehicle', findings);
  checkIdempotencyFields(r, 'deactivateVehicle', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'deactivateVehicle.tenantId', findings);
  const expVer = checkPositiveInt(r.expectedVersion, 'deactivateVehicle.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== currentVehicle.version) {
    addFinding(findings, VehicleFleetErrorCode.InvalidVersion, 'deactivateVehicle.expectedVersion', `Stale version: expected ${currentVehicle.version}.`);
  }
  checkStrictId(r.registryRecordId, 'deactivateVehicle.registryRecordId', findings);
  checkStrictId(r.vehicleRefId, 'deactivateVehicle.vehicleRefId', findings);
  if (r.targetStatus !== 'maintenance' && r.targetStatus !== 'inactive') {
    addFinding(findings, VehicleFleetErrorCode.InvalidTransition, 'deactivateVehicle.targetStatus', 'targetStatus must be "maintenance" or "inactive".');
  } else {
    const trans = validateFleetTransition({
      domain: 'vehicle_registry',
      fromStatus: currentVehicle.status,
      toStatus: r.targetStatus,
      actorId: r.requestedByActorId as ActorId,
      actorKind: r.requestedByActorKind as ActorKind,
      actorCategory: r.requestedByActorCategory as FleetActorCategory,
      currentVersion: currentVehicle.version,
      nextVersion: currentVehicle.version + 1,
      evidenceRefs: Array.isArray(r.evidenceRefs) ? (r.evidenceRefs as VehicleFleetEvidenceRef[]) : [],
      tenantId: ctx.expectedTenantId,
    });
    if (!trans.ok) findings.push(...trans.findings);
  }
  checkText(r.reason, 'deactivateVehicle.reason', findings, { minLen: 5 });
  checkEvidenceRefs(r.evidenceRefs, 'deactivateVehicle.evidenceRefs', ctx.expectedTenantId, findings);
  if (ctx.existingActiveTrips?.some((t) => t.tenantId === ctx.expectedTenantId && t.vehicleRefId === currentVehicle.vehicleRef.vehicleRefId && ACTIVE_TRIP_CONFLICT_STATUSES.has(t.status))) {
    addFinding(findings, VehicleFleetErrorCode.ConflictingActiveTrip, 'deactivateVehicle.vehicleRefId', 'Cannot deactivate vehicle while an active trip is in progress.');
  }
  checkIsoUtc(r.requestedAtUtc, 'deactivateVehicle.requestedAtUtc', findings);
  return finalize(raw as DeactivateVehicleRequest, findings);
}

export function validateRetireVehicleRequest(
  raw: unknown,
  currentVehicle: VehicleRegistryRecord,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<RetireVehicleRequest> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'retireVehicle', findings)) {
    return finalize(raw as RetireVehicleRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'retireVehicle', findings);
  checkIdempotencyFields(r, 'retireVehicle', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'retireVehicle.tenantId', findings);
  checkStrictId(r.registryRecordId, 'retireVehicle.registryRecordId', findings);
  checkStrictId(r.vehicleRefId, 'retireVehicle.vehicleRefId', findings);
  const expVer = checkPositiveInt(r.expectedVersion, 'retireVehicle.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== currentVehicle.version) {
    addFinding(findings, VehicleFleetErrorCode.InvalidVersion, 'retireVehicle.expectedVersion', `Stale version: expected ${currentVehicle.version}.`);
  }
  const reqBy = checkStrictId(r.requestedByActorId, 'retireVehicle.requestedByActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  const approver = checkStrictId(r.approverActorId, 'retireVehicle.approverActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  const trans = validateFleetTransition({
    domain: 'vehicle_registry',
    fromStatus: currentVehicle.status,
    toStatus: 'retired',
    actorId: approver as ActorId,
    priorActorId: reqBy as ActorId,
    actorKind: r.requestedByActorKind as ActorKind,
    actorCategory: r.requestedByActorCategory as FleetActorCategory,
    currentVersion: currentVehicle.version,
    nextVersion: currentVehicle.version + 1,
    evidenceRefs: Array.isArray(r.evidenceRefs) ? (r.evidenceRefs as VehicleFleetEvidenceRef[]) : [],
    tenantId: ctx.expectedTenantId,
  });
  if (!trans.ok) findings.push(...trans.findings);

  checkText(r.reason, 'retireVehicle.reason', findings, { minLen: 5 });
  checkEvidenceRefs(r.evidenceRefs, 'retireVehicle.evidenceRefs', ctx.expectedTenantId, findings);

  if (ctx.existingAssignments?.some((a) => a.tenantId === ctx.expectedTenantId && a.vehicleRefId === currentVehicle.vehicleRef.vehicleRefId && a.status === 'active')) {
    addFinding(findings, VehicleFleetErrorCode.DuplicateActiveAssignment, 'retireVehicle.vehicleRefId', 'Cannot retire vehicle while active assignments exist.');
  }
  if (ctx.existingActiveTrips?.some((t) => t.tenantId === ctx.expectedTenantId && t.vehicleRefId === currentVehicle.vehicleRef.vehicleRefId && ACTIVE_TRIP_CONFLICT_STATUSES.has(t.status))) {
    addFinding(findings, VehicleFleetErrorCode.ConflictingActiveTrip, 'retireVehicle.vehicleRefId', 'Cannot retire vehicle while an active trip exists.');
  }
  checkIsoUtc(r.requestedAtUtc, 'retireVehicle.requestedAtUtc', findings);
  return finalize(raw as RetireVehicleRequest, findings);
}

// ---------------------------------------------------------------------------
// Driver, Salesman & Effective Period Validators
// ---------------------------------------------------------------------------

export function validateAssignmentEffectivePeriod(
  raw: unknown,
  path = 'effectivePeriod',
): VehicleFleetValidationResult<AssignmentEffectivePeriod> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, path, findings)) {
    return finalize(raw as AssignmentEffectivePeriod, findings);
  }
  const p = raw as Record<string, unknown>;
  const from = checkIsoUtc(p.validFromUtc, `${path}.validFromUtc`, findings);
  const until = checkIsoUtc(p.validUntilUtc, `${path}.validUntilUtc`, findings);
  if (from !== null && until !== null && compareIsoUtc(from, until) >= 0) {
    addFinding(
      findings,
      VehicleFleetErrorCode.InvalidEffectivePeriod,
      `${path}.validUntilUtc`,
      'validUntilUtc must be strictly after validFromUtc.',
    );
  }
  return finalize(raw as AssignmentEffectivePeriod, findings);
}

function validatePersonnelRef(
  raw: unknown,
  role: 'driver' | 'salesman',
  vehicleRefId: string | null,
  ctx: FleetValidationContext,
  path: string,
  findings: VehicleFleetFinding[],
): ActorId | null {
  if (!isPlainRecord(raw)) {
    addFinding(findings, VehicleFleetErrorCode.IdentityInvalid, path, `${role}Ref must be a plain object.`);
    return null;
  }
  const refIdField = role === 'driver' ? 'driverAssignmentRefId' : 'salesmanAssignmentRefId';
  const actorField = role === 'driver' ? 'driverActorId' : 'salesmanActorId';
  const kindField = role === 'driver' ? 'driverActorKind' : 'salesmanActorKind';

  checkStrictId(raw[refIdField], `${path}.${refIdField}`, findings, false, VehicleFleetErrorCode.IdentityInvalid);
  checkTenantId(raw.tenantId, ctx.expectedTenantId, `${path}.tenantId`, findings);
  const actorId = checkStrictId(raw[actorField], `${path}.${actorField}`, findings, false, VehicleFleetErrorCode.IdentityInvalid);
  checkNonAiActorKind(raw[kindField], `${path}.${kindField}`, findings);

  const custRes = validateResponsibleCustodian(raw.custodianRef, ctx.expectedTenantId);
  if (!custRes.valid) {
    addFinding(findings, VehicleFleetErrorCode.VehicleAsCustodianForbidden, `${path}.custodianRef`, custRes.message);
  }
  if (vehicleRefId !== null && actorId !== null && vehicleRefId === actorId) {
    addFinding(findings, VehicleFleetErrorCode.VehicleAsCustodianForbidden, `${path}.${actorField}`, 'Vehicle identifier cannot serve as driver/salesman identity.');
  }
  checkText(raw.externalUnresolvedHrRef, `${path}.externalUnresolvedHrRef`, findings, { nullable: true, maxLen: 128 });
  const idStateOk = checkEnumValue(
    raw.identityVerificationState,
    IDENTITY_STATES,
    `${path}.identityVerificationState`,
    findings,
    VehicleFleetErrorCode.IdentityInvalid,
    'identityVerificationState',
  );
  if (idStateOk) {
    if (raw.identityVerificationState === 'unverified') {
      addFinding(findings, VehicleFleetErrorCode.IdentityUnverified, `${path}.identityVerificationState`, 'Unverified identity reference cannot be accepted.');
    }
    if (raw.identityVerificationState === 'unavailable') {
      addFinding(findings, VehicleFleetErrorCode.IdentityAuthorityUnavailable, `${path}.identityVerificationState`, 'Identity verification is unavailable; failing closed.');
    }
  }
  checkFalseFlag(raw.hasCanonicalP5EmployeeId, `${path}.hasCanonicalP5EmployeeId`, findings, 'No canonical P5 EmployeeId exists; flag must remain false.');
  checkFalseFlag(raw.isLiveHrDirectoryBacked, `${path}.isLiveHrDirectoryBacked`, findings, 'Live HR directory does not exist; flag must remain false.');
  return actorId;
}

export function validateDriverAssignmentRef(
  raw: unknown,
  ctx: FleetValidationContext,
  vehicleRefId?: string,
): VehicleFleetValidationResult<DriverAssignmentRef> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'driverRef', findings)) {
    return finalize(raw as DriverAssignmentRef, findings);
  }
  validatePersonnelRef(raw, 'driver', vehicleRefId ?? null, ctx, 'driverRef', findings);
  return finalize(raw as DriverAssignmentRef, findings);
}

export function validateSalesmanAssignmentRef(
  raw: unknown,
  ctx: FleetValidationContext,
  vehicleRefId?: string,
): VehicleFleetValidationResult<SalesmanAssignmentRef> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'salesmanRef', findings)) {
    return finalize(raw as SalesmanAssignmentRef, findings);
  }
  validatePersonnelRef(raw, 'salesman', vehicleRefId ?? null, ctx, 'salesmanRef', findings);
  return finalize(raw as SalesmanAssignmentRef, findings);
}

// ---------------------------------------------------------------------------
// Fleet Assignment & Conflict Validators
// ---------------------------------------------------------------------------

export function validateFleetVehicleAssignment(
  raw: unknown,
  ctx: FleetValidationContext,
  vehicle?: VehicleRegistryRecord,
): VehicleFleetValidationResult<FleetVehicleAssignment> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'assignment', findings)) {
    return finalize(raw as FleetVehicleAssignment, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const a = raw as Record<string, unknown>;
  checkContractVersion(a, 'assignment', findings);
  checkStrictId(a.assignmentId, 'assignment.assignmentId', findings);
  checkTenantId(a.tenantId, ctx.expectedTenantId, 'assignment.tenantId', findings);
  const vehicleRefId = checkStrictId(a.vehicleRefId, 'assignment.vehicleRefId', findings);
  checkStrictId(a.vanTripId, 'assignment.vanTripId', findings, true);

  const roleOk = typeof a.role === 'string' && CREW_ROLES.has(a.role);
  if (!roleOk) {
    addFinding(findings, VehicleFleetErrorCode.RoleResponsibilityMismatch, 'assignment.role', 'Invalid crew role.');
  }
  if (typeof a.isPrimaryCustodian !== 'boolean') {
    addFinding(findings, VehicleFleetErrorCode.MalformedInput, 'assignment.isPrimaryCustodian', 'Expected boolean.');
  }

  let primaryActorId: ActorId | null = null;
  if (a.role === 'driver') {
    if (a.driverRef === null || a.salesmanRef !== null || a.helperActorId !== null) {
      addFinding(findings, VehicleFleetErrorCode.RoleResponsibilityMismatch, 'assignment.driverRef', 'Driver assignment requires driverRef and forbids salesmanRef/helperActorId.');
    } else {
      primaryActorId = validatePersonnelRef(a.driverRef, 'driver', vehicleRefId, ctx, 'assignment.driverRef', findings);
    }
  } else if (a.role === 'salesman') {
    if (a.salesmanRef === null || a.driverRef !== null || a.helperActorId !== null) {
      addFinding(findings, VehicleFleetErrorCode.RoleResponsibilityMismatch, 'assignment.salesmanRef', 'Salesman assignment requires salesmanRef and forbids driverRef/helperActorId.');
    } else {
      primaryActorId = validatePersonnelRef(a.salesmanRef, 'salesman', vehicleRefId, ctx, 'assignment.salesmanRef', findings);
    }
    if (a.isPrimaryCustodian === true) {
      addFinding(findings, VehicleFleetErrorCode.RoleResponsibilityMismatch, 'assignment.isPrimaryCustodian', 'Salesman role should not hold primary vehicle custodian flag.');
    }
  } else if (a.role === 'helper') {
    if (a.driverRef !== null || a.salesmanRef !== null || a.helperActorId === null) {
      addFinding(findings, VehicleFleetErrorCode.RoleResponsibilityMismatch, 'assignment.helperActorId', 'Helper assignment requires helperActorId and forbids driverRef/salesmanRef.');
    } else {
      primaryActorId = checkStrictId(a.helperActorId, 'assignment.helperActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
      checkNonAiActorKind(a.helperActorKind, 'assignment.helperActorKind', findings);
      const custRes = validateResponsibleCustodian(a.helperCustodianRef, ctx.expectedTenantId);
      if (!custRes.valid) {
        addFinding(findings, VehicleFleetErrorCode.VehicleAsCustodianForbidden, 'assignment.helperCustodianRef', custRes.message);
      }
      if (vehicleRefId !== null && primaryActorId !== null && vehicleRefId === primaryActorId) {
        addFinding(findings, VehicleFleetErrorCode.VehicleAsCustodianForbidden, 'assignment.helperActorId', 'Vehicle identifier cannot serve as helper identity.');
      }
    }
  }

  const periodRes = validateAssignmentEffectivePeriod(a.effectivePeriod, 'assignment.effectivePeriod');
  if (!periodRes.ok) findings.push(...periodRes.findings);

  const statusOk = checkEnumValue(a.status, ASSIGNMENT_STATUSES, 'assignment.status', findings, VehicleFleetErrorCode.InvalidStatus, 'assignment status');
  if (typeof a.isHistorical !== 'boolean') {
    addFinding(findings, VehicleFleetErrorCode.MalformedInput, 'assignment.isHistorical', 'Expected boolean.');
  } else if (statusOk) {
    const isTerminal = TERMINAL_ASSIGNMENT_STATUSES.has(a.status as FleetAssignmentStatus);
    if (a.isHistorical && (a.status === 'active' || a.status === 'proposed')) {
      addFinding(findings, VehicleFleetErrorCode.HistoricalRecordImmutable, 'assignment.isHistorical', 'Historical assignment record cannot carry active/proposed status.');
    }
    if (!a.isHistorical && isTerminal) {
      addFinding(findings, VehicleFleetErrorCode.HistoricalRecordImmutable, 'assignment.isHistorical', 'Terminal assignment record must be marked isHistorical: true.');
    }
  }

  checkStrictId(a.supersedesAssignmentId, 'assignment.supersedesAssignmentId', findings, true);
  checkStrictId(a.supersededByAssignmentId, 'assignment.supersededByAssignmentId', findings, true);
  const proposedBy = checkStrictId(a.proposedByActorId, 'assignment.proposedByActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  const approvedBy = checkStrictId(a.approvedByActorId, 'assignment.approvedByActorId', findings, true, VehicleFleetErrorCode.IdentityInvalid);
  checkStrictId(a.cancelledByActorId, 'assignment.cancelledByActorId', findings, true, VehicleFleetErrorCode.IdentityInvalid);
  checkText(a.cancellationReason, 'assignment.cancellationReason', findings, { nullable: true, minLen: 5 });

  if (statusOk && a.status === 'active') {
    if (approvedBy === null) {
      addFinding(findings, VehicleFleetErrorCode.SodViolation, 'assignment.approvedByActorId', 'Active assignment requires independent approver.');
    }
    if (proposedBy !== null && approvedBy !== null && proposedBy === approvedBy) {
      addFinding(findings, VehicleFleetErrorCode.SodViolation, 'assignment.approvedByActorId', 'Proposer cannot self-approve an assignment.');
    }
    if (primaryActorId !== null && approvedBy !== null && primaryActorId === approvedBy) {
      addFinding(findings, VehicleFleetErrorCode.SodViolation, 'assignment.approvedByActorId', 'Assigned person cannot self-approve their own assignment.');
    }
  }

  checkEvidenceRefs(a.evidenceRefs, 'assignment.evidenceRefs', ctx.expectedTenantId, findings);
  checkPositiveInt(a.version, 'assignment.version', findings, 1);

  checkFalseFlag(a.hasCanonicalP5EmployeeId, 'assignment.hasCanonicalP5EmployeeId', findings, 'No canonical P5 EmployeeId exists.');
  checkFalseFlag(a.isLiveHrDirectoryBacked, 'assignment.isLiveHrDirectoryBacked', findings, 'Live HR directory is unavailable.');
  checkFalseFlag(a.authorizesLiveTrip, 'assignment.authorizesLiveTrip', findings, 'Assignment acceptance never equals an authorized live trip.');
  checkFalseFlag(a.providesConcurrencySafety, 'assignment.providesConcurrencySafety', findings, 'In-memory assignment cannot claim concurrency safety.');

  // Vehicle operational/availability checks
  if (vehicle) {
    if (vehicle.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VehicleFleetErrorCode.CrossTenantReference, 'vehicle.tenantId', 'Vehicle tenant mismatch.');
    }
    if (statusOk && (a.status === 'proposed' || a.status === 'active')) {
      if (vehicle.status === 'retired' || vehicle.availability === 'retired_permanent') {
        addFinding(findings, VehicleFleetErrorCode.VehicleRetired, 'assignment.vehicleRefId', 'Retired vehicle cannot receive new or active assignments.');
      } else if (vehicle.status !== 'active') {
        addFinding(findings, VehicleFleetErrorCode.VehicleUnavailable, 'assignment.vehicleRefId', `Vehicle status "${vehicle.status}" cannot accept new or active assignments.`);
      } else if (!ASSIGNABLE_AVAILABILITY_STATES.has(vehicle.availability)) {
        addFinding(findings, VehicleFleetErrorCode.VehicleUnavailable, 'assignment.vehicleRefId', `Vehicle availability "${vehicle.availability}" blocks assignment.`);
      }
    }
  }

  return finalize(raw as FleetVehicleAssignment, findings);
}

export function validateNoFleetAssignmentConflicts(
  assignments: readonly FleetVehicleAssignment[],
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<readonly FleetVehicleAssignment[]> {
  const findings: VehicleFleetFinding[] = [];
  const seenIds = new Set<string>();
  const active = assignments.filter((a) => a.status === 'active' && !a.isHistorical);
  const allowMultiSalesmen = ctx.policyFlags?.allowMultipleSalesmenPerVehicle === true;
  const allowMultiTrips = ctx.policyFlags?.allowMultipleTripsPerVehiclePerDay === true;

  for (let i = 0; i < assignments.length; i += 1) {
    const a = assignments[i];
    if (a.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VehicleFleetErrorCode.CrossTenantReference, `assignments[${i}].tenantId`, 'Tenant mismatch.');
    }
    if (seenIds.has(a.assignmentId)) {
      addFinding(findings, VehicleFleetErrorCode.DuplicateAssignmentId, `assignments[${i}].assignmentId`, `Duplicate assignmentId "${a.assignmentId}".`);
    }
    seenIds.add(a.assignmentId);
  }

  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i];
      const b = active[j];
      if (!periodsOverlap(a.effectivePeriod, b.effectivePeriod)) continue;

      const actorA = getAssignmentActorId(a);
      const actorB = getAssignmentActorId(b);

      if (a.vehicleRefId === b.vehicleRefId && a.isPrimaryCustodian && b.isPrimaryCustodian) {
        addFinding(
          findings,
          VehicleFleetErrorCode.DuplicateActiveAssignment,
          `assignments[${b.assignmentId}]`,
          `Duplicate active primary custodian assignment on vehicle "${b.vehicleRefId}".`,
        );
      } else if (
        a.vehicleRefId === b.vehicleRefId &&
        actorA !== null &&
        actorA === actorB &&
        a.role === b.role
      ) {
        addFinding(
          findings,
          VehicleFleetErrorCode.OverlappingAssignmentInterval,
          `assignments[${b.assignmentId}]`,
          'Overlapping assignment interval for same vehicle, actor, and role.',
        );
      } else if (
        a.vehicleRefId === b.vehicleRefId &&
        a.role === 'salesman' &&
        b.role === 'salesman' &&
        actorA !== actorB &&
        !allowMultiSalesmen
      ) {
        addFinding(
          findings,
          VehicleFleetErrorCode.PolicyBoundaryBlocked,
          `assignments[${b.assignmentId}]`,
          'Multiple concurrent salesmen per vehicle blocked pending P9-OD-02 ratification.',
        );
      }

      if (
        actorA !== null &&
        actorA === actorB &&
        a.vehicleRefId !== b.vehicleRefId &&
        a.role === 'driver' &&
        b.role === 'driver'
      ) {
        addFinding(
          findings,
          VehicleFleetErrorCode.OverlappingAssignmentInterval,
          `assignments[${b.assignmentId}]`,
          'Same driver cannot be actively assigned to two different vehicles in overlapping intervals.',
        );
      }
    }
  }

  // Conflicting active trips check
  if (ctx.existingActiveTrips) {
    const activeTrips = ctx.existingActiveTrips.filter(
      (t) => t.tenantId === ctx.expectedTenantId && ACTIVE_TRIP_CONFLICT_STATUSES.has(t.status),
    );
    for (const a of active) {
      for (const t of activeTrips) {
        if (t.vehicleRefId !== a.vehicleRefId) continue;
        if (a.vanTripId === t.vanTripId) continue;
        const tripPeriod: AssignmentEffectivePeriod = {
          validFromUtc: t.windowStartUtc,
          validUntilUtc: t.windowEndUtc,
        };
        if (periodsOverlap(a.effectivePeriod, tripPeriod)) {
          addFinding(
            findings,
            VehicleFleetErrorCode.ConflictingActiveTrip,
            `assignments[${a.assignmentId}]`,
            `Assignment conflicts with active trip "${t.vanTripId}" on vehicle "${t.vehicleRefId}".`,
          );
        } else if (
          a.effectivePeriod.validFromUtc.slice(0, 10) === t.plannedDateIso &&
          !allowMultiTrips
        ) {
          addFinding(
            findings,
            VehicleFleetErrorCode.PolicyBoundaryBlocked,
            `assignments[${a.assignmentId}]`,
            'Multiple same-day active trips per vehicle blocked pending P9-OD-03 ratification.',
          );
        }
      }
    }
  }

  return finalize(assignments, findings);
}

// ---------------------------------------------------------------------------
// Assignment Creation, Reassignment & Cancellation Request Validators
// ---------------------------------------------------------------------------

export function validateCreateFleetAssignmentRequest(
  raw: unknown,
  vehicle: VehicleRegistryRecord,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<CreateFleetAssignmentRequest> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'createAssignment', findings)) {
    return finalize(raw as CreateFleetAssignmentRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'createAssignment', findings);
  checkIdempotencyFields(r, 'createAssignment', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'createAssignment.tenantId', findings);
  checkStrictId(r.requestedByActorId, 'createAssignment.requestedByActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  checkNonAiActorKind(r.requestedByActorKind, 'createAssignment.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'createAssignment.requestedByActorCategory', findings, VehicleFleetErrorCode.UnauthorizedActorCategory, 'actor category');
  if (catOk && r.requestedByActorCategory !== 'dispatcher' && r.requestedByActorCategory !== 'supervisor') {
    addFinding(findings, VehicleFleetErrorCode.UnauthorizedActorCategory, 'createAssignment.requestedByActorCategory', 'Only dispatcher or supervisor may create vehicle assignments.');
  }
  checkIsoUtc(r.requestedAtUtc, 'createAssignment.requestedAtUtc', findings);

  const asnRes = validateFleetVehicleAssignment(r.assignment, ctx, vehicle);
  if (!asnRes.ok) {
    findings.push(...asnRes.findings);
  } else if (ctx.existingAssignments && ctx.existingAssignments.length > 0) {
    const conflictRes = validateNoFleetAssignmentConflicts(
      [...ctx.existingAssignments, asnRes.value],
      ctx,
    );
    if (!conflictRes.ok) findings.push(...conflictRes.findings);
  } else if (ctx.existingActiveTrips && ctx.existingActiveTrips.length > 0) {
    const conflictRes = validateNoFleetAssignmentConflicts([asnRes.value], ctx);
    if (!conflictRes.ok) findings.push(...conflictRes.findings);
  }

  return finalize(raw as CreateFleetAssignmentRequest, findings);
}

export function validateReassignVehicleRequest(
  raw: unknown,
  previousAssignment: FleetVehicleAssignment,
  targetVehicle: VehicleRegistryRecord,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<ReassignVehicleRequest> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'reassign', findings)) {
    return finalize(raw as ReassignVehicleRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'reassign', findings);
  checkIdempotencyFields(r, 'reassign', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'reassign.tenantId', findings);
  checkStrictId(r.previousAssignmentId, 'reassign.previousAssignmentId', findings);
  if (r.previousAssignmentId !== previousAssignment.assignmentId) {
    addFinding(findings, VehicleFleetErrorCode.InvalidReassignment, 'reassign.previousAssignmentId', 'Does not match previousAssignment.assignmentId.');
  }
  checkStrictId(r.previousVehicleRefId, 'reassign.previousVehicleRefId', findings);
  if (r.previousVehicleRefId !== previousAssignment.vehicleRefId) {
    addFinding(findings, VehicleFleetErrorCode.SilentVehicleTransferForbidden, 'reassign.previousVehicleRefId', 'Previous vehicle reference mismatch — silent transfer prohibited.');
  }
  const expVer = checkPositiveInt(r.previousExpectedVersion, 'reassign.previousExpectedVersion', findings, 1);
  if (expVer !== null && expVer !== previousAssignment.version) {
    addFinding(findings, VehicleFleetErrorCode.InvalidVersion, 'reassign.previousExpectedVersion', `Stale previous assignment version: expected ${previousAssignment.version}.`);
  }
  if (previousAssignment.status !== 'active' || previousAssignment.isHistorical) {
    addFinding(findings, VehicleFleetErrorCode.InvalidReassignment, 'previousAssignment.status', 'Only non-historical active assignments can be reassigned.');
  }
  checkText(r.reassignmentReason, 'reassign.reassignmentReason', findings, { minLen: 5 });
  const reqBy = checkStrictId(r.requestedByActorId, 'reassign.requestedByActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  const approver = checkStrictId(r.approverActorId, 'reassign.approverActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  if (reqBy !== null && approver !== null && reqBy === approver) {
    addFinding(findings, VehicleFleetErrorCode.SodViolation, 'reassign.approverActorId', 'Reassignment requester cannot self-approve.');
  }
  checkNonAiActorKind(r.requestedByActorKind, 'reassign.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'reassign.requestedByActorCategory', findings, VehicleFleetErrorCode.UnauthorizedActorCategory, 'actor category');
  if (catOk && r.requestedByActorCategory !== 'dispatcher' && r.requestedByActorCategory !== 'supervisor') {
    addFinding(findings, VehicleFleetErrorCode.UnauthorizedActorCategory, 'reassign.requestedByActorCategory', 'Only dispatcher or supervisor may reassign vehicles.');
  }
  const ev = checkEvidenceRefs(r.evidenceRefs, 'reassign.evidenceRefs', ctx.expectedTenantId, findings);
  if (!ev.some((e) => e.evidenceKind === 'reassignment_authorization')) {
    addFinding(findings, VehicleFleetErrorCode.MissingEvidence, 'reassign.evidenceRefs', 'Reassignment requires a reassignment_authorization evidence ref.');
  }
  checkIsoUtc(r.requestedAtUtc, 'reassign.requestedAtUtc', findings);

  const repRes = validateFleetVehicleAssignment(r.replacementAssignment, ctx, targetVehicle);
  if (!repRes.ok) {
    findings.push(...repRes.findings);
  } else {
    const rep = repRes.value;
    if (rep.assignmentId === previousAssignment.assignmentId) {
      addFinding(
        findings,
        VehicleFleetErrorCode.SilentVehicleTransferForbidden,
        'reassign.replacementAssignment.assignmentId',
        'Active assignment cannot be silently mutated onto another vehicle; replacement must use a new assignmentId.',
      );
    }
    if (rep.supersedesAssignmentId !== previousAssignment.assignmentId) {
      addFinding(
        findings,
        VehicleFleetErrorCode.InvalidReassignment,
        'reassign.replacementAssignment.supersedesAssignmentId',
        'replacementAssignment.supersedesAssignmentId must link back to previousAssignmentId.',
      );
    }
    if (ctx.existingAssignments) {
      const others = ctx.existingAssignments.filter((a) => a.assignmentId !== previousAssignment.assignmentId);
      const conflictRes = validateNoFleetAssignmentConflicts([...others, rep], ctx);
      if (!conflictRes.ok) findings.push(...conflictRes.findings);
    }
  }

  return finalize(raw as ReassignVehicleRequest, findings);
}

export function validateCancelFleetAssignmentRequest(
  raw: unknown,
  currentAssignment: FleetVehicleAssignment,
  ctx: FleetValidationContext,
): VehicleFleetValidationResult<CancelFleetAssignmentRequest> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(raw, 'cancelAssignment', findings)) {
    return finalize(raw as CancelFleetAssignmentRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'cancelAssignment', findings);
  checkIdempotencyFields(r, 'cancelAssignment', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'cancelAssignment.tenantId', findings);
  checkStrictId(r.assignmentId, 'cancelAssignment.assignmentId', findings);
  if (r.assignmentId !== currentAssignment.assignmentId) {
    addFinding(findings, VehicleFleetErrorCode.InvalidCancellation, 'cancelAssignment.assignmentId', 'Does not match currentAssignment.assignmentId.');
  }
  checkStrictId(r.vehicleRefId, 'cancelAssignment.vehicleRefId', findings);
  if (r.vehicleRefId !== currentAssignment.vehicleRefId) {
    addFinding(findings, VehicleFleetErrorCode.InvalidCancellation, 'cancelAssignment.vehicleRefId', 'Does not match currentAssignment.vehicleRefId.');
  }
  const expVer = checkPositiveInt(r.expectedVersion, 'cancelAssignment.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== currentAssignment.version) {
    addFinding(findings, VehicleFleetErrorCode.InvalidVersion, 'cancelAssignment.expectedVersion', `Stale version: expected ${currentAssignment.version}.`);
  }
  if (currentAssignment.isHistorical || TERMINAL_ASSIGNMENT_STATUSES.has(currentAssignment.status)) {
    addFinding(findings, VehicleFleetErrorCode.HistoricalRecordImmutable, 'currentAssignment.status', 'Terminal or historical assignment cannot be cancelled.');
  }
  checkText(r.cancellationReason, 'cancelAssignment.cancellationReason', findings, { minLen: 5 });
  if (r.targetStatus !== 'cancelled' && r.targetStatus !== 'revoked') {
    addFinding(findings, VehicleFleetErrorCode.InvalidCancellation, 'cancelAssignment.targetStatus', 'targetStatus must be "cancelled" or "revoked".');
  } else {
    const reqBy = checkStrictId(r.requestedByActorId, 'cancelAssignment.requestedByActorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
    const approver = checkStrictId(r.approverActorId, 'cancelAssignment.approverActorId', findings, true, VehicleFleetErrorCode.IdentityInvalid);
    const trans = validateFleetTransition({
      domain: 'fleet_assignment',
      fromStatus: currentAssignment.status,
      toStatus: r.targetStatus,
      actorId: (approver ?? reqBy) as ActorId,
      priorActorId: reqBy as ActorId,
      actorKind: r.requestedByActorKind as ActorKind,
      actorCategory: r.requestedByActorCategory as FleetActorCategory,
      currentVersion: currentAssignment.version,
      nextVersion: currentAssignment.version + 1,
      evidenceRefs: Array.isArray(r.evidenceRefs) ? (r.evidenceRefs as VehicleFleetEvidenceRef[]) : [],
      tenantId: ctx.expectedTenantId,
    });
    if (!trans.ok) findings.push(...trans.findings);
  }
  checkEvidenceRefs(r.evidenceRefs, 'cancelAssignment.evidenceRefs', ctx.expectedTenantId, findings);
  checkIsoUtc(r.requestedAtUtc, 'cancelAssignment.requestedAtUtc', findings);

  if (
    r.targetStatus === 'cancelled' &&
    currentAssignment.status === 'active' &&
    currentAssignment.vanTripId !== null &&
    ctx.existingActiveTrips?.some(
      (t) =>
        t.tenantId === ctx.expectedTenantId &&
        t.vanTripId === currentAssignment.vanTripId &&
        ACTIVE_TRIP_CONFLICT_STATUSES.has(t.status),
    )
  ) {
    addFinding(
      findings,
      VehicleFleetErrorCode.ConflictingActiveTrip,
      'cancelAssignment.assignmentId',
      'Cannot cancel an active assignment linked to an active trip in custody.',
    );
  }

  return finalize(raw as CancelFleetAssignmentRequest, findings);
}

// ---------------------------------------------------------------------------
// Explicit Lifecycle State Machine Transition Validator
// ---------------------------------------------------------------------------

export interface FleetTransitionRequest {
  readonly domain: FleetTransitionDomain;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly actorCategory: FleetActorCategory;
  readonly priorActorId?: ActorId | null;
  readonly currentVersion: number;
  readonly nextVersion: number;
  readonly evidenceRefs: readonly VehicleFleetEvidenceRef[];
  readonly tenantId: TenantId;
}

export function validateFleetTransition(
  req: FleetTransitionRequest,
): VehicleFleetValidationResult<FleetTransitionRuleSpec> {
  const findings: VehicleFleetFinding[] = [];
  if (!scanHostileInput(req, 'transition', findings)) {
    return finalize(null as unknown as FleetTransitionRuleSpec, findings);
  }
  checkNonAiActorKind(req.actorKind, 'transition.actorKind', findings);
  const actorId = checkStrictId(req.actorId, 'transition.actorId', findings, false, VehicleFleetErrorCode.IdentityInvalid);
  checkStrictId(req.tenantId, 'transition.tenantId', findings);
  const curVer = checkPositiveInt(req.currentVersion, 'transition.currentVersion', findings, 1);
  const nextVer = checkPositiveInt(req.nextVersion, 'transition.nextVersion', findings, 2);
  if (curVer !== null && nextVer !== null && nextVer !== curVer + 1) {
    addFinding(
      findings,
      VehicleFleetErrorCode.InvalidVersion,
      'transition.nextVersion',
      `Version must increment by exactly 1 (${curVer} -> ${curVer + 1}).`,
    );
  }

  const rules = ALL_TRANSITION_RULES[req.domain];
  if (!rules) {
    addFinding(findings, VehicleFleetErrorCode.InvalidStatus, 'transition.domain', 'Unknown fleet transition domain.');
    return finalize(null as unknown as FleetTransitionRuleSpec, findings);
  }

  const validSourceStates = new Set(rules.map((r) => r.fromStatus));
  const terminalKnown =
    (req.domain === 'vehicle_registry' && req.fromStatus === 'retired') ||
    (req.domain === 'fleet_assignment' && TERMINAL_ASSIGNMENT_STATUSES.has(req.fromStatus as FleetAssignmentStatus));

  if (terminalKnown) {
    addFinding(
      findings,
      VehicleFleetErrorCode.TerminalStateLocked,
      'transition.fromStatus',
      `Status "${req.fromStatus}" in "${req.domain}" is terminal and immutable.`,
    );
    return finalize(null as unknown as FleetTransitionRuleSpec, findings);
  }

  if (!validSourceStates.has(req.fromStatus)) {
    addFinding(
      findings,
      VehicleFleetErrorCode.InvalidStatus,
      'transition.fromStatus',
      `Unknown source status "${req.fromStatus}" in "${req.domain}".`,
    );
    return finalize(null as unknown as FleetTransitionRuleSpec, findings);
  }

  const rule = rules.find((r) => r.fromStatus === req.fromStatus && r.toStatus === req.toStatus);
  if (!rule) {
    addFinding(
      findings,
      VehicleFleetErrorCode.InvalidTransition,
      'transition.toStatus',
      `Transition "${req.fromStatus}" -> "${req.toStatus}" is not permitted in "${req.domain}".`,
    );
    return finalize(null as unknown as FleetTransitionRuleSpec, findings);
  }

  if (!rule.authorizedActorCategories.includes(req.actorCategory)) {
    addFinding(
      findings,
      VehicleFleetErrorCode.UnauthorizedActorCategory,
      'transition.actorCategory',
      `Actor category "${req.actorCategory}" is not authorized for "${req.fromStatus}" -> "${req.toStatus}".`,
    );
  }

  if (rule.requiresSod && req.priorActorId != null && actorId !== null && req.priorActorId === actorId) {
    addFinding(
      findings,
      VehicleFleetErrorCode.SodViolation,
      'transition.actorId',
      `Transition "${req.fromStatus}" -> "${req.toStatus}" requires segregation of duties (different actor).`,
    );
  }

  const providedKinds = new Set(
    Array.isArray(req.evidenceRefs)
      ? req.evidenceRefs
          .filter((e) => e && e.tenantId === req.tenantId)
          .map((e) => e.evidenceKind)
      : [],
  );
  for (const needed of rule.requiredEvidenceKinds) {
    if (!providedKinds.has(needed)) {
      addFinding(
        findings,
        VehicleFleetErrorCode.MissingEvidence,
        'transition.evidenceRefs',
        `Transition "${req.fromStatus}" -> "${req.toStatus}" requires evidence kind "${needed}".`,
      );
    }
  }

  return finalize(rule, findings);
}
