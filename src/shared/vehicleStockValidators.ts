/**
 * P9.07 — Pure, Fail-Closed Vehicle Stock Visibility & Batch Traceability Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vehicleStockContracts.ts`:
 * - Hostile-input scanner (`Reflect.ownKeys`, `FORBIDDEN_PROTOTYPE_KEYS`, accessors,
 *   symbols, circular refs, depth/node caps, client-auth/posting bypass keys).
 * - Strict tenant, vehicle, product, unit, and batch relationship checks.
 * - Reuses P3.4 `BatchLifecycleStatus`, `ExpiryBoundaryPolicy`, `validateBatchIdentifierStrict`;
 *   P3.3 `MAX_INVENTORY_SCALED_QUANTITY`; P3.7.2-C2 `CAPACITY_DIMENSION_TO_UNIT_DIMENSION`;
 *   P9.02 `isValidIsoDateOnly` / `isValidIsoUtcTimestamp`.
 * - Exact `BigInt` scaled quantity (`QUANTITY_SCALE = 1000`) math & pure integer
 *   calendar day math for expiry classification (zero `Date.now` / `new Date`).
 * - Blocks unknown expiry treated as valid, expired/quarantined/recalled stock
 *   represented as `available_to_view`, duplicate batch lines, conflicting source
 *   observations, invalid aggregations, and all stock posting/adjustment claims.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  validateBatchIdentifierStrict,
} from './batchInventory.ts';
import { UnitDimension, type UnitId } from './catalogueTaxonomy.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import { ActorKind, type TenantId } from './security.ts';
import {
  CAPACITY_DIMENSION_TO_UNIT_DIMENSION,
  type CapacityDimension,
} from './vanLoadPlanningContracts.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import type { VehicleRegistryRecord } from './vehicleFleetContracts.ts';
import {
  MAX_NEAR_EXPIRY_DAYS,
  MAX_VEHICLE_STOCK_LINES,
  MAX_VEHICLE_STOCK_REASON_LENGTH,
  VEHICLE_STOCK_CONTRACT_VERSION,
  VEHICLE_STOCK_RECON_TERMINAL_STATUSES,
  VEHICLE_STOCK_RECON_TRANSITION_RULES,
  VehicleStockErrorCode,
  type StockObservationFreshness,
  type StockObservationSourceAuthority,
  type StockVerificationStatus,
  type TransitionVehicleStockReconRequest,
  type VehicleBatchTraceRef,
  type VehicleExpiryStatus,
  type VehicleStockAuthorityAvailability,
  type VehicleStockClassification,
  type VehicleStockDifferenceKind,
  type VehicleStockIdempotencyRecord,
  type VehicleStockObservationLine,
  type VehicleStockReconActorRole,
  type VehicleStockReconStatus,
  type VehicleStockReconTransitionRule,
  type VehicleStockReconciliationRecord,
  type VehicleStockVisibilitySnapshot,
} from './vehicleStockContracts.ts';

// ---------------------------------------------------------------------------
// Public Result, Aggregation & Validation Context Shapes
// ---------------------------------------------------------------------------

export interface VehicleStockFinding {
  readonly code: VehicleStockErrorCode;
  readonly path: string;
  readonly message: string;
}

export type VehicleStockValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VehicleStockFinding[] };

export type VehicleStockIdempotencyOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay_match'; readonly existing: VehicleStockIdempotencyRecord }
  | { readonly kind: 'conflict'; readonly finding: VehicleStockFinding };

export interface VehicleStockValidationContext {
  readonly expectedTenantId: TenantId;
  readonly currentAsOfUtc?: string;
  readonly currentAsOfBusinessDateIso?: string;
  readonly nearExpiryThresholdDays?: number;
  readonly expiryBoundaryPolicy?: ExpiryBoundaryPolicy;
  readonly vehicle?: VehicleRegistryRecord;
  readonly requireVehicleContext?: boolean;
  readonly knownProductIds?: ReadonlySet<string>;
  readonly requireKnownProducts?: boolean;
  readonly knownUnitIds?: ReadonlySet<string>;
  readonly requireKnownUnits?: boolean;
  /** Optional authoritative batch -> product map to detect cross-product batch reuse. */
  readonly batchToProductMap?: ReadonlyMap<string, string>;
  readonly priorOperationIds?: ReadonlySet<string>;
  readonly priorIdempotencyRecords?: readonly VehicleStockIdempotencyRecord[];
  readonly requireAvailableAuthorities?: readonly (keyof VehicleStockAuthorityAvailability)[];
  readonly authorities?: Partial<VehicleStockAuthorityAvailability>;
}

export interface VehicleStockProductAggregate {
  readonly productId: string;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly totalObservedQty: ScaledQuantity;
  readonly availableToViewQty: ScaledQuantity;
  readonly nonAvailableQty: ScaledQuantity;
  readonly isSellableOrAllocatable: false;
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
  'bypassquarantine',
  'overrideexpiry',
  'overrideaiguard',
  'marksellable',
  'postadjustment',
  'poststock',
  'enablewarehouseposting',
  'enablestockadjustment',
  'forcereconciled',
  'isauthorized',
  'serververified',
  'trustedclient',
]);

const STOCK_CLASSIFICATIONS: ReadonlySet<VehicleStockClassification> = new Set([
  'available_to_view',
  'reserved_reference_held',
  'damaged',
  'quarantined',
  'expired',
  'under_verification',
  'discrepancy_pending',
]);

const EXPIRY_STATUSES: ReadonlySet<VehicleExpiryStatus> = new Set([
  'valid',
  'nearing_expiry',
  'expired',
  'unknown',
]);

const SOURCE_AUTHORITIES: ReadonlySet<StockObservationSourceAuthority> = new Set([
  'P3.3_StockLedgerService',
  'P3.4_BatchFefo',
  'P3.5_ReservationLifecycleService',
  'P7_WarehouseOperations',
  'P9.06_VanLoading',
]);

const VERIFICATION_STATUSES: ReadonlySet<StockVerificationStatus> = new Set([
  'verified_ref',
  'unverified',
  'unavailable',
  'conflicting',
]);

const FRESHNESS_STATES: ReadonlySet<StockObservationFreshness> = new Set([
  'fresh',
  'stale',
  'partial',
  'conflicting',
  'unavailable',
]);

const DIFFERENCE_KINDS: ReadonlySet<VehicleStockDifferenceKind> = new Set([
  'matched',
  'shortage',
  'overage',
  'missing_batch',
  'unexpected_batch',
  'conflicting_observation',
]);

const RECON_STATUSES: ReadonlySet<VehicleStockReconStatus> = new Set([
  'DRAFT',
  'UNDER_REVIEW',
  'DISCREPANCY_OPEN',
  'ESCALATED',
  'RECONCILED_VIEW',
]);

const RECON_ROLES: ReadonlySet<VehicleStockReconActorRole> = new Set([
  'stock_observer',
  'inventory_verifier',
  'supervisor',
  'warehouse_manager',
]);

const BATCH_LIFECYCLE_STATUSES: ReadonlySet<BatchLifecycleStatus> = new Set([
  BatchLifecycleStatus.Active,
  BatchLifecycleStatus.Quarantined,
  BatchLifecycleStatus.Blocked,
  BatchLifecycleStatus.Archived,
]);

const EXPIRY_BOUNDARY_POLICIES: ReadonlySet<ExpiryBoundaryPolicy> = new Set([
  ExpiryBoundaryPolicy.OnOrAfter,
  ExpiryBoundaryPolicy.After,
]);

const CAPACITY_DIMENSIONS: ReadonlySet<CapacityDimension> = new Set([
  'gross_weight',
  'cargo_volume',
  'pallet_positions',
  'custom_limit',
]);

const UNIT_DIMENSIONS: ReadonlySet<UnitDimension> = new Set([
  UnitDimension.Mass,
  UnitDimension.Volume,
  UnitDimension.Length,
  UnitDimension.Area,
  UnitDimension.Count,
]);

const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function addFinding(
  findings: VehicleStockFinding[],
  code: VehicleStockErrorCode,
  path: string,
  message: string,
): void {
  findings.push({ code, path, message });
}

function finalize<T>(
  value: T,
  findings: VehicleStockFinding[],
): VehicleStockValidationResult<T> {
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

function asScaled(v: bigint): ScaledQuantity {
  return v as ScaledQuantity;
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

/** Pure Gregorian calendar date -> integer Julian Day Number (no Date API). */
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

/** Pure expiry derivation — unknown expiry is NEVER treated as valid. */
export function classifyVehicleExpiryStatus(
  expiryDateIso: string | null,
  asOfBusinessDateIso: string | null | undefined,
  nearExpiryThresholdDays = 0,
  boundaryPolicy: ExpiryBoundaryPolicy = ExpiryBoundaryPolicy.OnOrAfter,
): VehicleExpiryStatus {
  if (
    expiryDateIso === null ||
    !isValidIsoDateOnly(expiryDateIso) ||
    !asOfBusinessDateIso ||
    !isValidIsoDateOnly(asOfBusinessDateIso)
  ) {
    return 'unknown';
  }
  const expired =
    boundaryPolicy === ExpiryBoundaryPolicy.After
      ? asOfBusinessDateIso > expiryDateIso
      : asOfBusinessDateIso >= expiryDateIso;
  if (expired) return 'expired';

  if (
    Number.isSafeInteger(nearExpiryThresholdDays) &&
    nearExpiryThresholdDays > 0 &&
    nearExpiryThresholdDays <= MAX_NEAR_EXPIRY_DAYS
  ) {
    const remainingDays = isoDateToJulianDay(expiryDateIso) - isoDateToJulianDay(asOfBusinessDateIso);
    if (remainingDays <= nearExpiryThresholdDays) return 'nearing_expiry';
  }
  return 'valid';
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VehicleStockFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, VehicleStockErrorCode.HostileInput, path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VehicleStockErrorCode.PayloadOversized, path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VehicleStockErrorCode.PayloadOversized, path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VehicleStockErrorCode.HostileInput, path, 'Circular reference rejected.');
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
      addFinding(findings, VehicleStockErrorCode.HostileInput, path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, VehicleStockErrorCode.HostileInput, path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VehicleStockErrorCode.HostileInput, `${path}.${key}`, `Forbidden prototype pollution key "${key}".`);
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, VehicleStockErrorCode.ClientAuthClaimForbidden, `${path}.${key}`, `Client-controlled auth/posting bypass key "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, VehicleStockErrorCode.HostileInput, `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: VehicleStockFinding[],
  nullable = false,
  code: VehicleStockErrorCode = VehicleStockErrorCode.InvalidIdentifier,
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
  findings: VehicleStockFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, VehicleStockErrorCode.CrossTenantReference, path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkText(
  value: unknown,
  path: string,
  findings: VehicleStockFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_VEHICLE_STOCK_REASON_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, VehicleStockErrorCode.MalformedInput, path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, VehicleStockErrorCode.PayloadOversized, path, `Text length exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, VehicleStockErrorCode.MalformedInput, path, `Text must be at least ${minLen} characters.`);
    return null;
  }
  return value;
}

function checkSha256(value: unknown, path: string, findings: VehicleStockFinding[]): string | null {
  if (typeof value !== 'string' || !SHA256_HEX_RE.test(value)) {
    addFinding(findings, VehicleStockErrorCode.MalformedInput, path, 'Expected lowercase 64-char SHA-256 hex digest.');
    return null;
  }
  return value;
}

function checkIsoDate(
  value: unknown,
  path: string,
  findings: VehicleStockFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoDateOnly(value)) {
    addFinding(findings, VehicleStockErrorCode.InvalidDate, path, 'Expected strict calendar date YYYY-MM-DD.');
    return null;
  }
  return value;
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VehicleStockFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VehicleStockErrorCode.InvalidTimestamp, path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkScaledQty(
  value: unknown,
  path: string,
  findings: VehicleStockFinding[],
  opts?: { readonly allowNegative?: boolean },
): bigint | null {
  if (typeof value !== 'bigint') {
    addFinding(findings, VehicleStockErrorCode.InvalidQuantity, path, 'Quantity must be an exact BigInt ScaledQuantity.');
    return null;
  }
  if (!opts?.allowNegative && value < 0n) {
    addFinding(findings, VehicleStockErrorCode.InvalidQuantity, path, 'Quantity cannot be negative.');
    return null;
  }
  const abs = value < 0n ? -value : value;
  if (abs > MAX_INVENTORY_SCALED_QUANTITY) {
    addFinding(findings, VehicleStockErrorCode.QuantityOverflow, path, 'Quantity exceeds MAX_INVENTORY_SCALED_QUANTITY.');
    return null;
  }
  return value;
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: VehicleStockFinding[],
  code: VehicleStockErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, path, message);
}

function checkEnumValue<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
  path: string,
  findings: VehicleStockFinding[],
  code: VehicleStockErrorCode,
  label: string,
): value is T {
  if (typeof value !== 'string' || !allowed.has(value as T)) {
    addFinding(findings, code, path, `Invalid ${label}.`);
    return false;
  }
  return true;
}

function checkNonAiActorKind(value: unknown, path: string, findings: VehicleStockFinding[]): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, VehicleStockErrorCode.AiActorForbidden, path, 'AI agents cannot hold stock reconciliation authority (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VehicleStockErrorCode.MalformedInput, path, 'Invalid ActorKind.');
  }
}

function checkRequiredAuthorities(
  ctx: VehicleStockValidationContext,
  findings: VehicleStockFinding[],
): void {
  if (!ctx.requireAvailableAuthorities) return;
  for (const key of ctx.requireAvailableAuthorities) {
    const state = ctx.authorities?.[key] ?? 'unavailable';
    if (state !== 'available') {
      addFinding(
        findings,
        VehicleStockErrorCode.AuthorityUnavailable,
        `authorities.${key}`,
        `Required authority "${key}" is "${state}"; failing closed.`,
      );
    }
  }
}

function checkKnownMembership(
  id: string | null,
  knownSet: ReadonlySet<string> | undefined,
  required: boolean | undefined,
  path: string,
  code: VehicleStockErrorCode,
  label: string,
  findings: VehicleStockFinding[],
): void {
  if (id === null) return;
  if (!knownSet) {
    if (required) {
      addFinding(findings, VehicleStockErrorCode.AuthorityUnavailable, path, `${label} registry context is required; failing closed.`);
    }
    return;
  }
  if (!knownSet.has(id)) addFinding(findings, code, path, `Unknown ${label} "${id}".`);
}

function checkProvenanceRef(
  raw: unknown,
  path: string,
  expectedTenantId: TenantId,
  findings: VehicleStockFinding[],
): StockObservationSourceAuthority | null {
  if (!isPlainRecord(raw)) {
    addFinding(findings, VehicleStockErrorCode.MissingProvenance, path, 'Provenance reference is required.');
    return null;
  }
  const srcOk = checkEnumValue(raw.sourceAuthority, SOURCE_AUTHORITIES, `${path}.sourceAuthority`, findings, VehicleStockErrorCode.InvalidAuthorityRef, 'sourceAuthority');
  checkTenantId(raw.tenantId, expectedTenantId, `${path}.tenantId`, findings);
  const invTx = checkStrictId(raw.inventoryTransactionId, `${path}.inventoryTransactionId`, findings, true);
  const resId = checkStrictId(raw.reservationId, `${path}.reservationId`, findings, true);
  const loadId = checkStrictId(raw.vanLoadOrderId, `${path}.vanLoadOrderId`, findings, true);
  checkStrictId(raw.vanLoadLineId, `${path}.vanLoadLineId`, findings, true);
  const whId = checkStrictId(raw.warehouseId, `${path}.warehouseId`, findings, true);
  checkStrictId(raw.quarantineCaseId, `${path}.quarantineCaseId`, findings, true);
  checkText(raw.referenceCode, `${path}.referenceCode`, findings, { maxLen: 128 });
  checkIsoUtc(raw.observedAtUtc, `${path}.observedAtUtc`, findings);

  if (invTx === null && resId === null && loadId === null && whId === null) {
    addFinding(findings, VehicleStockErrorCode.MissingProvenance, path, 'Provenance must link at least one P3/P7/P9.06 source identifier.');
  }
  checkLiteralFlag(raw.impliesStockPosted, false, `${path}.impliesStockPosted`, findings, VehicleStockErrorCode.StockPostingForbidden, 'Provenance cannot claim stock has been posted.');
  checkLiteralFlag(raw.enablesStockAdjustment, false, `${path}.enablesStockAdjustment`, findings, VehicleStockErrorCode.StockPostingForbidden, 'Provenance cannot enable stock adjustment.');

  return srcOk ? (raw.sourceAuthority as StockObservationSourceAuthority) : null;
}

// ---------------------------------------------------------------------------
// Public Authority & Idempotency Helpers
// ---------------------------------------------------------------------------

export function assertVehicleStockAuthorityAvailable(
  authority: keyof VehicleStockAuthorityAvailability,
  ctx: VehicleStockValidationContext,
): VehicleStockValidationResult<keyof VehicleStockAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: VehicleStockErrorCode.AuthorityUnavailable,
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

export function evaluateVehicleStockIdempotency(
  incoming: VehicleStockIdempotencyRecord,
  priorRecords: readonly VehicleStockIdempotencyRecord[],
): VehicleStockIdempotencyOutcome {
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
          ? VehicleStockErrorCode.IdempotencyPayloadConflict
          : VehicleStockErrorCode.DuplicateOperationId,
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
// Batch Traceability & Observation Line Validators
// ---------------------------------------------------------------------------

export function validateVehicleBatchTraceRef(
  raw: unknown,
  expectedProductId: string | null,
  ctx: VehicleStockValidationContext,
  path = 'batchTrace',
): VehicleStockValidationResult<VehicleBatchTraceRef> {
  const findings: VehicleStockFinding[] = [];
  if (!scanHostileInput(raw, path, findings)) {
    return finalize(raw as VehicleBatchTraceRef, findings);
  }
  const b = raw as Record<string, unknown>;
  checkStrictId(b.traceId, `${path}.traceId`, findings);
  checkTenantId(b.tenantId, ctx.expectedTenantId, `${path}.tenantId`, findings);
  const productId = checkStrictId(b.productId, `${path}.productId`, findings, false, VehicleStockErrorCode.UnknownProduct);
  if (expectedProductId !== null && productId !== null && productId !== expectedProductId) {
    addFinding(findings, VehicleStockErrorCode.BatchProductMismatch, `${path}.productId`, 'batchTrace.productId does not match observation line productId.');
  }

  let batchIdStr: string | null = null;
  const bRes = validateBatchIdentifierStrict(b.batchId, `${path}.batchId`);
  if (!bRes.valid) {
    addFinding(findings, VehicleStockErrorCode.BatchExpiryInvalid, `${path}.batchId`, bRes.message);
  } else {
    batchIdStr = bRes.value;
    const mappedProd = ctx.batchToProductMap?.get(batchIdStr);
    if (mappedProd !== undefined && productId !== null && mappedProd !== productId) {
      addFinding(findings, VehicleStockErrorCode.BatchProductMismatch, `${path}.batchId`, `Batch "${batchIdStr}" belongs to product "${mappedProd}", not "${productId}".`);
    }
  }

  const mfgDate = checkIsoDate(b.manufacturingDateIso, `${path}.manufacturingDateIso`, findings, true);
  const expDate = checkIsoDate(b.expiryDateIso, `${path}.expiryDateIso`, findings, true);
  if (mfgDate !== null && expDate !== null && mfgDate > expDate) {
    addFinding(findings, VehicleStockErrorCode.BatchExpiryInvalid, `${path}.expiryDateIso`, 'expiryDateIso cannot precede manufacturingDateIso.');
  }

  const expStatusOk = checkEnumValue(b.expiryStatus, EXPIRY_STATUSES, `${path}.expiryStatus`, findings, VehicleStockErrorCode.BatchExpiryInvalid, 'expiryStatus');
  if (b.expiryBoundaryPolicy !== null && !EXPIRY_BOUNDARY_POLICIES.has(b.expiryBoundaryPolicy as ExpiryBoundaryPolicy)) {
    addFinding(findings, VehicleStockErrorCode.BatchExpiryInvalid, `${path}.expiryBoundaryPolicy`, 'Invalid expiryBoundaryPolicy.');
  }

  if (expStatusOk) {
    if (expDate === null && b.expiryStatus !== 'unknown') {
      addFinding(findings, VehicleStockErrorCode.UnknownExpiryTreatedAsValid, `${path}.expiryStatus`, 'Missing expiryDateIso must carry expiryStatus "unknown" (never valid/nearing_expiry/expired).');
    } else if (expDate !== null && ctx.currentAsOfBusinessDateIso && isValidIsoDateOnly(ctx.currentAsOfBusinessDateIso)) {
      const derived = classifyVehicleExpiryStatus(
        expDate,
        ctx.currentAsOfBusinessDateIso,
        ctx.nearExpiryThresholdDays ?? 0,
        ctx.expiryBoundaryPolicy ?? ExpiryBoundaryPolicy.OnOrAfter,
      );
      if (derived === 'expired' && (b.expiryStatus === 'valid' || b.expiryStatus === 'nearing_expiry')) {
        addFinding(findings, VehicleStockErrorCode.ExpiredStockAsAvailable, `${path}.expiryStatus`, 'Expired batch cannot be labeled valid or nearing_expiry.');
      }
      if (derived === 'nearing_expiry' && b.expiryStatus === 'valid') {
        addFinding(findings, VehicleStockErrorCode.BatchExpiryInvalid, `${path}.expiryStatus`, 'Near-expiry batch cannot be labeled valid.');
      }
    }
  }

  if (b.batchLifecycleStatus !== null && !BATCH_LIFECYCLE_STATUSES.has(b.batchLifecycleStatus as BatchLifecycleStatus)) {
    addFinding(findings, VehicleStockErrorCode.BatchExpiryInvalid, `${path}.batchLifecycleStatus`, 'Invalid batchLifecycleStatus.');
  }
  checkStrictId(b.quarantineCaseId, `${path}.quarantineCaseId`, findings, true);
  checkStrictId(b.qualityInspectionId, `${path}.qualityInspectionId`, findings, true);
  checkStrictId(b.recallCaseId, `${path}.recallCaseId`, findings, true);
  checkEnumValue(b.provenanceSource, SOURCE_AUTHORITIES, `${path}.provenanceSource`, findings, VehicleStockErrorCode.InvalidAuthorityRef, 'provenanceSource');
  checkStrictId(b.provenanceRefId, `${path}.provenanceRefId`, findings, false, VehicleStockErrorCode.MissingProvenance);
  checkEnumValue(b.verificationStatus, VERIFICATION_STATUSES, `${path}.verificationStatus`, findings, VehicleStockErrorCode.InvalidStatus, 'verificationStatus');
  checkLiteralFlag(b.isInventedBatchRecord, false, `${path}.isInventedBatchRecord`, findings, VehicleStockErrorCode.NonClaimBoundaryViolation, 'Invented batch records are forbidden.');

  return finalize(raw as VehicleBatchTraceRef, findings);
}

export function validateVehicleStockObservationLine(
  raw: unknown,
  ctx: VehicleStockValidationContext,
  expectedVehicleRefId?: string | null,
  path = 'observation',
): VehicleStockValidationResult<VehicleStockObservationLine> {
  const findings: VehicleStockFinding[] = [];
  if (!scanHostileInput(raw, path, findings)) {
    return finalize(raw as VehicleStockObservationLine, findings);
  }
  const ln = raw as Record<string, unknown>;
  checkStrictId(ln.observationId, `${path}.observationId`, findings);
  checkTenantId(ln.tenantId, ctx.expectedTenantId, `${path}.tenantId`, findings);
  const vehId = checkStrictId(ln.vehicleRefId, `${path}.vehicleRefId`, findings, false, VehicleStockErrorCode.UnknownVehicle);
  if (expectedVehicleRefId && vehId !== null && vehId !== expectedVehicleRefId) {
    addFinding(findings, VehicleStockErrorCode.VehicleMismatch, `${path}.vehicleRefId`, 'Observation vehicleRefId does not match snapshot vehicleRefId.');
  }

  const productId = checkStrictId(ln.productId, `${path}.productId`, findings, false, VehicleStockErrorCode.UnknownProduct);
  checkKnownMembership(productId, ctx.knownProductIds, ctx.requireKnownProducts, `${path}.productId`, VehicleStockErrorCode.UnknownProduct, 'product', findings);

  const unitId = checkStrictId(ln.unitId, `${path}.unitId`, findings, false, VehicleStockErrorCode.UnknownUnit);
  checkKnownMembership(unitId, ctx.knownUnitIds, ctx.requireKnownUnits, `${path}.unitId`, VehicleStockErrorCode.UnknownUnit, 'unit', findings);

  const unitDimOk = checkEnumValue(ln.unitDimension, UNIT_DIMENSIONS, `${path}.unitDimension`, findings, VehicleStockErrorCode.InvalidUnitDimension, 'unitDimension');
  if (ln.capacityDimension !== null) {
    const capOk = checkEnumValue(ln.capacityDimension, CAPACITY_DIMENSIONS, `${path}.capacityDimension`, findings, VehicleStockErrorCode.InvalidUnitDimension, 'capacityDimension');
    if (
      capOk &&
      unitDimOk &&
      !CAPACITY_DIMENSION_TO_UNIT_DIMENSION[ln.capacityDimension as CapacityDimension].includes(
        ln.unitDimension as UnitDimension,
      )
    ) {
      addFinding(findings, VehicleStockErrorCode.InvalidUnitDimension, `${path}.capacityDimension`, `unitDimension "${ln.unitDimension}" is incompatible with capacityDimension "${ln.capacityDimension}".`);
    }
  }

  checkScaledQty(ln.quantity, `${path}.quantity`, findings, { allowNegative: false });
  const classOk = checkEnumValue(ln.classification, STOCK_CLASSIFICATIONS, `${path}.classification`, findings, VehicleStockErrorCode.InvalidClassification, 'stock classification');
  checkEnumValue(ln.verificationStatus, VERIFICATION_STATUSES, `${path}.verificationStatus`, findings, VehicleStockErrorCode.InvalidStatus, 'verificationStatus');
  const srcAuth = checkEnumValue(ln.sourceAuthority, SOURCE_AUTHORITIES, `${path}.sourceAuthority`, findings, VehicleStockErrorCode.InvalidAuthorityRef, 'sourceAuthority')
    ? (ln.sourceAuthority as StockObservationSourceAuthority)
    : null;
  checkIsoUtc(ln.observedAtUtc, `${path}.observedAtUtc`, findings);

  const provSource = checkProvenanceRef(ln.provenance, `${path}.provenance`, ctx.expectedTenantId, findings);
  if (srcAuth !== null && provSource !== null && srcAuth !== provSource) {
    addFinding(findings, VehicleStockErrorCode.InvalidAuthorityRef, `${path}.provenance.sourceAuthority`, 'provenance.sourceAuthority must match line sourceAuthority.');
  }

  if (ln.batchTrace !== null) {
    const btRes = validateVehicleBatchTraceRef(ln.batchTrace, productId, ctx, `${path}.batchTrace`);
    if (!btRes.ok) findings.push(...btRes.findings);
    else if (classOk && ln.classification === 'available_to_view') {
      const bt = btRes.value;
      if (
        bt.batchLifecycleStatus === BatchLifecycleStatus.Quarantined ||
        bt.batchLifecycleStatus === BatchLifecycleStatus.Blocked ||
        bt.quarantineCaseId !== null ||
        bt.recallCaseId !== null
      ) {
        addFinding(findings, VehicleStockErrorCode.QuarantinedStockAsAvailable, `${path}.classification`, 'Quarantined, blocked, or recalled batch cannot be classified as available_to_view.');
      }
      if (bt.expiryStatus === 'expired') {
        addFinding(findings, VehicleStockErrorCode.ExpiredStockAsAvailable, `${path}.classification`, 'Expired batch cannot be classified as available_to_view.');
      }
      if (bt.expiryStatus === 'unknown') {
        addFinding(findings, VehicleStockErrorCode.UnknownExpiryTreatedAsValid, `${path}.classification`, 'Batch with unknown expiry cannot be classified as available_to_view.');
      }
    }
  }

  checkLiteralFlag(ln.isAuthoritativeStockLedger, false, `${path}.isAuthoritativeStockLedger`, findings, VehicleStockErrorCode.StockPostingForbidden, 'Vehicle stock observation is never an authoritative stock ledger.');
  checkLiteralFlag(ln.isSellableOrAllocatable, false, `${path}.isSellableOrAllocatable`, findings, VehicleStockErrorCode.StockPostingForbidden, 'Visibility never equates to sellable or allocatable stock.');
  checkLiteralFlag(ln.impliesStockPosted, false, `${path}.impliesStockPosted`, findings, VehicleStockErrorCode.StockPostingForbidden, 'Stock observation cannot claim stock has been posted.');

  return finalize(raw as VehicleStockObservationLine, findings);
}

// ---------------------------------------------------------------------------
// Visibility Snapshot Validator & Pure BigInt Aggregator
// ---------------------------------------------------------------------------

export function validateVehicleStockVisibilitySnapshot(
  raw: unknown,
  ctx: VehicleStockValidationContext,
): VehicleStockValidationResult<VehicleStockVisibilitySnapshot> {
  const findings: VehicleStockFinding[] = [];
  if (!scanHostileInput(raw, 'snapshot', findings)) {
    return finalize(raw as VehicleStockVisibilitySnapshot, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const s = raw as Record<string, unknown>;
  if (s.contractVersion !== VEHICLE_STOCK_CONTRACT_VERSION) {
    addFinding(findings, VehicleStockErrorCode.MalformedInput, 'snapshot.contractVersion', `Expected "${VEHICLE_STOCK_CONTRACT_VERSION}".`);
  }
  checkStrictId(s.snapshotId, 'snapshot.snapshotId', findings);
  checkTenantId(s.tenantId, ctx.expectedTenantId, 'snapshot.tenantId', findings);
  const vehId = checkStrictId(s.vehicleRefId, 'snapshot.vehicleRefId', findings, false, VehicleStockErrorCode.UnknownVehicle);
  if (ctx.requireVehicleContext && !ctx.vehicle) {
    addFinding(findings, VehicleStockErrorCode.UnknownVehicle, 'context.vehicle', 'Vehicle context is required; failing closed.');
  } else if (ctx.vehicle) {
    if (ctx.vehicle.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VehicleStockErrorCode.CrossTenantReference, 'context.vehicle.tenantId', 'Vehicle belongs to a different tenant.');
    }
    if (vehId !== null && ctx.vehicle.vehicleRef.vehicleRefId !== vehId) {
      addFinding(findings, VehicleStockErrorCode.VehicleMismatch, 'snapshot.vehicleRefId', 'Snapshot vehicleRefId does not match supplied vehicle.');
    }
  }
  checkStrictId(s.vanTripId, 'snapshot.vanTripId', findings, true);
  checkIsoUtc(s.asOfUtc, 'snapshot.asOfUtc', findings);
  checkIsoDate(s.asOfBusinessDateIso, 'snapshot.asOfBusinessDateIso', findings, true);
  checkEnumValue(s.sourceFreshness, FRESHNESS_STATES, 'snapshot.sourceFreshness', findings, VehicleStockErrorCode.InvalidStatus, 'sourceFreshness');

  if (!Array.isArray(s.lines)) {
    addFinding(findings, VehicleStockErrorCode.MalformedInput, 'snapshot.lines', 'lines must be an array.');
  } else if (s.lines.length > MAX_VEHICLE_STOCK_LINES) {
    addFinding(findings, VehicleStockErrorCode.PayloadOversized, 'snapshot.lines', `Exceeds max lines (${MAX_VEHICLE_STOCK_LINES}).`);
  } else {
    const seenObsIds = new Set<string>();
    const seenBatchClass = new Set<string>();
    const byKey = new Map<string, { qty: bigint; expiry: string | null; classif: string; verif: string; source: string }>();

    for (let i = 0; i < s.lines.length; i += 1) {
      const res = validateVehicleStockObservationLine(s.lines[i], ctx, vehId, `snapshot.lines[${i}]`);
      if (!res.ok) {
        findings.push(...res.findings);
        continue;
      }
      const ln = res.value;
      if (seenObsIds.has(ln.observationId)) {
        addFinding(findings, VehicleStockErrorCode.DuplicateBatchLine, `snapshot.lines[${i}].observationId`, `Duplicate observationId "${ln.observationId}".`);
      }
      seenObsIds.add(ln.observationId);

      const batchKey = ln.batchTrace?.batchId ?? '__NO_BATCH__';
      const dupKey = `${ln.vehicleRefId}::${ln.productId}::${ln.unitId}::${batchKey}::${ln.classification}`;
      if (seenBatchClass.has(dupKey)) {
        addFinding(findings, VehicleStockErrorCode.DuplicateBatchLine, `snapshot.lines[${i}]`, `Duplicate batch/classification line (${dupKey}).`);
      }
      seenBatchClass.add(dupKey);

      const obsKey = `${ln.vehicleRefId}::${ln.productId}::${ln.unitId}::${batchKey}`;
      const prior = byKey.get(obsKey);
      const exp = ln.batchTrace?.expiryDateIso ?? null;
      if (!prior) {
        byKey.set(obsKey, {
          qty: ln.quantity,
          expiry: exp,
          classif: ln.classification,
          verif: ln.verificationStatus,
          source: ln.sourceAuthority,
        });
      } else if (
        prior.source !== ln.sourceAuthority &&
        (prior.qty !== ln.quantity || prior.expiry !== exp || prior.verif !== ln.verificationStatus || prior.classif !== ln.classification)
      ) {
        addFinding(findings, VehicleStockErrorCode.ConflictingObservation, `snapshot.lines[${i}]`, `Conflicting source observations for (${obsKey}).`);
      }
    }
  }

  checkLiteralFlag(s.isAuthoritativeStockLedger, false, 'snapshot.isAuthoritativeStockLedger', findings, VehicleStockErrorCode.StockPostingForbidden, 'Snapshot is projection-only, never authoritative ledger.');
  checkLiteralFlag(s.isSellableOrAllocatable, false, 'snapshot.isSellableOrAllocatable', findings, VehicleStockErrorCode.StockPostingForbidden, 'Visibility never implies sellable/allocatable stock.');
  checkLiteralFlag(s.stockPosted, false, 'snapshot.stockPosted', findings, VehicleStockErrorCode.StockPostingForbidden, 'Snapshot cannot claim stock posted.');
  checkLiteralFlag(s.enablesWarehousePosting, false, 'snapshot.enablesWarehousePosting', findings, VehicleStockErrorCode.StockPostingForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(s.providesConcurrencySafety, false, 'snapshot.providesConcurrencySafety', findings, VehicleStockErrorCode.NonClaimBoundaryViolation, 'In-memory contract provides no concurrency safety.');

  return finalize(raw as VehicleStockVisibilitySnapshot, findings);
}

/** Pure exact BigInt aggregator that refuses mixed units or unit dimensions. */
export function aggregateVehicleStockByProduct(
  lines: readonly VehicleStockObservationLine[],
): VehicleStockValidationResult<readonly VehicleStockProductAggregate[]> {
  const findings: VehicleStockFinding[] = [];
  const map = new Map<
    string,
    { unitId: UnitId; unitDimension: UnitDimension; total: bigint; available: bigint; nonAvailable: bigint }
  >();

  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (typeof ln.quantity !== 'bigint' || ln.quantity < 0n) {
      addFinding(findings, VehicleStockErrorCode.InvalidQuantity, `lines[${i}].quantity`, 'Non-negative BigInt quantity required.');
      continue;
    }
    const cur = map.get(ln.productId);
    if (cur && (cur.unitId !== ln.unitId || cur.unitDimension !== ln.unitDimension)) {
      addFinding(findings, VehicleStockErrorCode.QuantityAggregationInvalid, `lines[${i}]`, `Cannot aggregate mismatched units/dimensions for product "${ln.productId}".`);
      continue;
    }
    const nextTotal = (cur?.total ?? 0n) + ln.quantity;
    if (nextTotal > MAX_INVENTORY_SCALED_QUANTITY) {
      addFinding(findings, VehicleStockErrorCode.QuantityOverflow, `lines[${i}].quantity`, 'Aggregated quantity overflow.');
      continue;
    }
    const isAvail = ln.classification === 'available_to_view';
    map.set(ln.productId, {
      unitId: ln.unitId,
      unitDimension: ln.unitDimension,
      total: nextTotal,
      available: (cur?.available ?? 0n) + (isAvail ? ln.quantity : 0n),
      nonAvailable: (cur?.nonAvailable ?? 0n) + (isAvail ? 0n : ln.quantity),
    });
  }

  const out: VehicleStockProductAggregate[] = [];
  for (const [productId, agg] of map.entries()) {
    out.push({
      productId,
      unitId: agg.unitId,
      unitDimension: agg.unitDimension,
      totalObservedQty: asScaled(agg.total),
      availableToViewQty: asScaled(agg.available),
      nonAvailableQty: asScaled(agg.nonAvailable),
      isSellableOrAllocatable: false,
    });
  }
  return finalize(Object.freeze(out), findings);
}

// ---------------------------------------------------------------------------
// Reconciliation & Lifecycle Transition Validators
// ---------------------------------------------------------------------------

export function validateVehicleStockReconciliation(
  raw: unknown,
  ctx: VehicleStockValidationContext,
): VehicleStockValidationResult<VehicleStockReconciliationRecord> {
  const findings: VehicleStockFinding[] = [];
  if (!scanHostileInput(raw, 'recon', findings)) {
    return finalize(raw as VehicleStockReconciliationRecord, findings);
  }
  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== VEHICLE_STOCK_CONTRACT_VERSION) {
    addFinding(findings, VehicleStockErrorCode.MalformedInput, 'recon.contractVersion', `Expected "${VEHICLE_STOCK_CONTRACT_VERSION}".`);
  }
  checkStrictId(r.reconciliationRunId, 'recon.reconciliationRunId', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'recon.tenantId', findings);
  const vehId = checkStrictId(r.vehicleRefId, 'recon.vehicleRefId', findings, false, VehicleStockErrorCode.UnknownVehicle);
  checkStrictId(r.vanTripId, 'recon.vanTripId', findings, true);
  checkEnumValue(r.status, RECON_STATUSES, 'recon.status', findings, VehicleStockErrorCode.InvalidStatus, 'reconciliation status');
  checkText(r.statusReason, 'recon.statusReason', findings, { nullable: true, minLen: 3 });
  checkStrictId(r.preparedByActorId, 'recon.preparedByActorId', findings);
  checkNonAiActorKind(r.preparedByActorKind, 'recon.preparedByActorKind', findings);
  checkStrictId(r.reviewedByActorId, 'recon.reviewedByActorId', findings, true);
  checkIsoUtc(r.asOfUtc, 'recon.asOfUtc', findings);
  checkIsoDate(r.asOfBusinessDateIso, 'recon.asOfBusinessDateIso', findings, true);

  if (!Array.isArray(r.lines) || r.lines.length === 0) {
    addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, 'recon.lines', 'Reconciliation must include at least one line.');
  } else if (r.lines.length > MAX_VEHICLE_STOCK_LINES) {
    addFinding(findings, VehicleStockErrorCode.PayloadOversized, 'recon.lines', `Exceeds max lines (${MAX_VEHICLE_STOCK_LINES}).`);
  } else {
    const seenKeys = new Set<string>();
    for (let i = 0; i < r.lines.length; i += 1) {
      const ln: unknown = r.lines[i];
      const lp = `recon.lines[${i}]`;
      if (!isPlainRecord(ln)) {
        addFinding(findings, VehicleStockErrorCode.MalformedInput, lp, 'Reconciliation line must be a plain object.');
        continue;
      }
      const key = checkStrictId(ln.lineKey, `${lp}.lineKey`, findings);
      if (key !== null) {
        if (seenKeys.has(key)) addFinding(findings, VehicleStockErrorCode.DuplicateBatchLine, `${lp}.lineKey`, `Duplicate lineKey "${key}".`);
        seenKeys.add(key);
      }
      checkTenantId(ln.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
      const lVeh = checkStrictId(ln.vehicleRefId, `${lp}.vehicleRefId`, findings, false, VehicleStockErrorCode.UnknownVehicle);
      if (vehId && lVeh && vehId !== lVeh) {
        addFinding(findings, VehicleStockErrorCode.VehicleMismatch, `${lp}.vehicleRefId`, 'Reconciliation line vehicle mismatch.');
      }
      checkStrictId(ln.productId, `${lp}.productId`, findings, false, VehicleStockErrorCode.UnknownProduct);
      checkStrictId(ln.unitId, `${lp}.unitId`, findings, false, VehicleStockErrorCode.UnknownUnit);
      checkEnumValue(ln.unitDimension, UNIT_DIMENSIONS, `${lp}.unitDimension`, findings, VehicleStockErrorCode.InvalidUnitDimension, 'unitDimension');
      if (ln.batchId !== null) {
        const bRes = validateBatchIdentifierStrict(ln.batchId, `${lp}.batchId`);
        if (!bRes.valid) addFinding(findings, VehicleStockErrorCode.BatchExpiryInvalid, `${lp}.batchId`, bRes.message);
      }

      const exp = checkScaledQty(ln.expectedQty, `${lp}.expectedQty`, findings);
      const obs = checkScaledQty(ln.observedQty, `${lp}.observedQty`, findings);
      const variance = checkScaledQty(ln.varianceQty, `${lp}.varianceQty`, findings, { allowNegative: true });
      const dmg = checkScaledQty(ln.damagedQty, `${lp}.damagedQty`, findings);
      const expired = checkScaledQty(ln.expiredQty, `${lp}.expiredQty`, findings);
      const quar = checkScaledQty(ln.quarantinedQty, `${lp}.quarantinedQty`, findings);

      if (exp !== null && obs !== null && variance !== null && variance !== obs - exp) {
        addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, `${lp}.varianceQty`, 'varianceQty must equal observedQty - expectedQty.');
      }
      if (obs !== null && dmg !== null && expired !== null && quar !== null && dmg + expired + quar > obs) {
        addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, `${lp}.damagedQty`, 'damagedQty + expiredQty + quarantinedQty cannot exceed observedQty.');
      }
      const diffOk = checkEnumValue(ln.differenceKind, DIFFERENCE_KINDS, `${lp}.differenceKind`, findings, VehicleStockErrorCode.InvalidReconciliation, 'differenceKind');
      const reason = checkText(ln.reason, `${lp}.reason`, findings, { nullable: true, minLen: 3 });
      if (diffOk && exp !== null && obs !== null) {
        if (ln.differenceKind === 'matched' && exp !== obs) {
          addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, `${lp}.differenceKind`, 'Line with exp !== obs cannot be marked matched.');
        }
        if (ln.differenceKind === 'missing_batch' && obs !== 0n) {
          addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, `${lp}.differenceKind`, 'missing_batch requires observedQty === 0n.');
        }
        if (ln.differenceKind === 'unexpected_batch' && exp !== 0n) {
          addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, `${lp}.differenceKind`, 'unexpected_batch requires expectedQty === 0n.');
        }
        if (ln.differenceKind !== 'matched' && reason === null) {
          addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, `${lp}.reason`, 'Non-matched reconciliation line requires a reason.');
        }
      }
      if (!Array.isArray(ln.provenanceRefs) || ln.provenanceRefs.length === 0) {
        addFinding(findings, VehicleStockErrorCode.MissingProvenance, `${lp}.provenanceRefs`, 'Reconciliation line requires at least one provenance reference.');
      } else {
        for (let p = 0; p < ln.provenanceRefs.length; p += 1) {
          checkProvenanceRef(ln.provenanceRefs[p], `${lp}.provenanceRefs[${p}]`, ctx.expectedTenantId, findings);
        }
      }
    }
  }

  if (typeof r.version !== 'number' || !Number.isSafeInteger(r.version) || r.version < 1) {
    addFinding(findings, VehicleStockErrorCode.InvalidVersion, 'recon.version', 'Expected safe integer >= 1.');
  }
  const created = checkIsoUtc(r.createdAtUtc, 'recon.createdAtUtc', findings);
  const updated = checkIsoUtc(r.updatedAtUtc, 'recon.updatedAtUtc', findings);
  if (created !== null && updated !== null && compareIsoUtc(created, updated) > 0) {
    addFinding(findings, VehicleStockErrorCode.InvalidTimestamp, 'recon.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }

  checkLiteralFlag(r.stockAdjustmentPosted, false, 'recon.stockAdjustmentPosted', findings, VehicleStockErrorCode.StockPostingForbidden, 'Reconciliation cannot post stock adjustments.');
  checkLiteralFlag(r.enablesStockAdjustment, false, 'recon.enablesStockAdjustment', findings, VehicleStockErrorCode.StockPostingForbidden, 'Reconciliation cannot enable stock adjustments.');
  checkLiteralFlag(r.enablesWarehousePosting, false, 'recon.enablesWarehousePosting', findings, VehicleStockErrorCode.StockPostingForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(r.isAuthoritativeStockLedger, false, 'recon.isAuthoritativeStockLedger', findings, VehicleStockErrorCode.StockPostingForbidden, 'Reconciliation is read/review-only, never authoritative ledger.');

  return finalize(raw as VehicleStockReconciliationRecord, findings);
}

export function validateTransitionVehicleStockReconRequest(
  raw: unknown,
  current: VehicleStockReconciliationRecord,
  ctx: VehicleStockValidationContext,
): VehicleStockValidationResult<TransitionVehicleStockReconRequest> {
  const findings: VehicleStockFinding[] = [];
  if (!scanHostileInput(raw, 'transitionRecon', findings)) {
    return finalize(raw as TransitionVehicleStockReconRequest, findings);
  }
  const r = raw as Record<string, unknown>;
  if (r.contractVersion !== VEHICLE_STOCK_CONTRACT_VERSION) {
    addFinding(findings, VehicleStockErrorCode.MalformedInput, 'transitionRecon.contractVersion', `Expected "${VEHICLE_STOCK_CONTRACT_VERSION}".`);
  }
  const opId = checkStrictId(r.operationId, 'transitionRecon.operationId', findings);
  const idemKey = checkStrictId(r.idempotencyKey, 'transitionRecon.idempotencyKey', findings);
  const digest = checkSha256(r.requestDigestSha256, 'transitionRecon.requestDigestSha256', findings);
  if (opId !== null && idemKey !== null && digest !== null) {
    if (ctx.priorIdempotencyRecords && ctx.priorIdempotencyRecords.length > 0) {
      const idOut = evaluateVehicleStockIdempotency(
        {
          tenantId: ctx.expectedTenantId,
          operationId: opId as VehicleStockIdempotencyRecord['operationId'],
          idempotencyKey: idemKey,
          requestDigestSha256: digest,
        },
        ctx.priorIdempotencyRecords,
      );
      if (idOut.kind === 'conflict') findings.push(idOut.finding);
    } else if (ctx.priorOperationIds?.has(opId)) {
      addFinding(findings, VehicleStockErrorCode.DuplicateOperationId, 'transitionRecon.operationId', `Duplicate operationId "${opId}".`);
    }
  }

  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionRecon.tenantId', findings);
  if (r.reconciliationRunId !== current.reconciliationRunId) {
    addFinding(findings, VehicleStockErrorCode.ImmutableFieldViolation, 'transitionRecon.reconciliationRunId', 'reconciliationRunId mismatch.');
  }
  if (typeof r.expectedVersion !== 'number' || r.expectedVersion !== current.version) {
    addFinding(findings, VehicleStockErrorCode.InvalidVersion, 'transitionRecon.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  const actorId = checkStrictId(r.requestedByActorId, 'transitionRecon.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'transitionRecon.requestedByActorKind', findings);
  const roleOk = checkEnumValue(r.requestedByActorRole, RECON_ROLES, 'transitionRecon.requestedByActorRole', findings, VehicleStockErrorCode.InvalidStatus, 'actor role');
  checkIsoUtc(r.requestedAtUtc, 'transitionRecon.requestedAtUtc', findings);

  if (VEHICLE_STOCK_RECON_TERMINAL_STATUSES.has(current.status)) {
    addFinding(findings, VehicleStockErrorCode.TerminalStateLocked, 'current.status', `Status "${current.status}" is terminal and locked.`);
    return finalize(raw as TransitionVehicleStockReconRequest, findings);
  }

  const targetOk = checkEnumValue(r.targetStatus, RECON_STATUSES, 'transitionRecon.targetStatus', findings, VehicleStockErrorCode.InvalidStatus, 'targetStatus');
  if (!targetOk) return finalize(raw as TransitionVehicleStockReconRequest, findings);

  const rule: VehicleStockReconTransitionRule | undefined = VEHICLE_STOCK_RECON_TRANSITION_RULES.find(
    (x) => x.fromStatus === current.status && x.toStatus === r.targetStatus,
  );
  if (!rule) {
    addFinding(findings, VehicleStockErrorCode.InvalidTransition, 'transitionRecon.targetStatus', `Transition "${current.status}" -> "${r.targetStatus}" is not permitted.`);
    return finalize(raw as TransitionVehicleStockReconRequest, findings);
  }
  if (roleOk && !rule.authorizedRoles.includes(r.requestedByActorRole as VehicleStockReconActorRole)) {
    addFinding(findings, VehicleStockErrorCode.InvalidTransition, 'transitionRecon.requestedByActorRole', `Role "${r.requestedByActorRole}" cannot execute this transition.`);
  }
  if (rule.requiresSodWithPreparer && actorId !== null && actorId === current.preparedByActorId) {
    addFinding(findings, VehicleStockErrorCode.SodViolation, 'transitionRecon.requestedByActorId', 'SoD violated: preparer cannot finalize own reconciliation.');
  }
  const reason = checkText(r.reason, 'transitionRecon.reason', findings, { nullable: true, minLen: 3 });
  if (rule.requiresReason && reason === null) {
    addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, 'transitionRecon.reason', `Transition to "${r.targetStatus}" requires a reason.`);
  }
  if (rule.requiresZeroUnresolvedDiscrepancy) {
    const hasOpen = current.lines.some((ln) => ln.differenceKind !== 'matched' || ln.varianceQty !== 0n);
    if (hasOpen) {
      addFinding(findings, VehicleStockErrorCode.InvalidReconciliation, 'current.lines', 'Unresolved discrepancies block RECONCILED_VIEW.');
    }
  }

  return finalize(raw as TransitionVehicleStockReconRequest, findings);
}
