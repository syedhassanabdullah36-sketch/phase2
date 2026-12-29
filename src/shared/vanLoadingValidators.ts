/**
 * P9.06 — Pure, Fail-Closed Warehouse-to-Van Loading Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vanLoadingContracts.ts`:
 * - Hostile-input scanner (`Reflect.ownKeys`, `FORBIDDEN_PROTOTYPE_KEYS`, accessors,
 *   symbols, circular refs, depth/node caps, client-auth/posting bypass keys).
 * - Strict tenant isolation across requests, tasks, lines, operator refs,
 *   evidence refs, P3 stock/reservation refs, P7 execution refs, vehicles, and routes.
 * - Exact `BigInt` scaled quantity (`QUANTITY_SCALE = 1000`) math ONLY — zero
 *   floating-point arithmetic on stock quantities or capacity checks.
 * - Reuses `validateBatchIdentifierStrict` (P3.4), `MAX_INVENTORY_SCALED_QUANTITY` (P3.3),
 *   `FORBIDDEN_PROTOTYPE_KEYS`, `isValidIsoDateOnly` / `isValidIsoUtcTimestamp` (P9.02).
 * - Complete lifecycle transition validation (`DRAFT` .. `REJECTED`) with SoD,
 *   approval refs, silent-substitution detection, completed-evidence cancellation lock,
 *   terminal-state locks, and `NO_AI`.
 * - Pure dispatch-readiness validation (`assessLoadingDispatchReadiness`) that NEVER
 *   posts stock or authorizes dispatch.
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, or `new Function`.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { validateBatchIdentifierStrict } from './batchInventory.ts';
import { UnitDimension, type UnitId } from './catalogueTaxonomy.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ManagedRouteRecord } from './routeTerritoryContracts.ts';
import { ActorKind, type TenantId } from './security.ts';
import {
  CAPACITY_DIMENSION_TO_UNIT_DIMENSION,
  type CapacityDimension,
} from './vanLoadPlanningContracts.ts';
import type { VanLoadLineId } from './vanSalesContracts.ts';
import { isValidIsoDateOnly, isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import type { VehicleRegistryRecord } from './vehicleFleetContracts.ts';
import {
  MAX_LOADING_CAPACITY_MEASURES_PER_LINE,
  MAX_LOADING_EVIDENCE_ITEMS,
  MAX_LOADING_LINES,
  MAX_LOADING_REASON_LENGTH,
  MAX_LOADING_TEXT_LENGTH,
  VAN_LOADING_CONTRACT_VERSION,
  VAN_LOADING_TERMINAL_STATUSES,
  VAN_LOADING_TRANSITION_RULES,
  VanLoadingErrorCode,
  type BatchVerificationStatus,
  type ExpiryVerificationStatus,
  type LoadingActorCategory,
  type LoadingDiscrepancyKind,
  type LoadingEvidencePhase,
  type LoadingStockAuthoritySource,
  type LoadingTransitionRuleSpec,
  type TransitionVanLoadingRequest,
  type VanLoadingAuthorityAvailability,
  type VanLoadingCapacityCheckEntry,
  type VanLoadingIdempotencyRecord,
  type VanLoadingLine,
  type VanLoadingLineDiscrepancySummary,
  type VanLoadingRequest,
  type VanLoadingStatus,
  type VanLoadingTask,
} from './vanLoadingContracts.ts';

// ---------------------------------------------------------------------------
// Public Result, Readiness & Validation Context Shapes
// ---------------------------------------------------------------------------

export interface VanLoadingFinding {
  readonly code: VanLoadingErrorCode;
  readonly path: string;
  readonly message: string;
}

export type VanLoadingValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanLoadingFinding[] };

export type VanLoadingIdempotencyOutcome =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay_match'; readonly existing: VanLoadingIdempotencyRecord }
  | { readonly kind: 'conflict'; readonly finding: VanLoadingFinding };

export interface VanLoadingValidationContext {
  readonly expectedTenantId: TenantId;
  readonly currentAsOfDateIso?: string;
  readonly currentAsOfUtc?: string;
  readonly knownWarehouseIds?: ReadonlySet<string>;
  readonly requireKnownWarehouses?: boolean;
  readonly knownProductIds?: ReadonlySet<string>;
  readonly requireKnownProducts?: boolean;
  readonly knownUnitIds?: ReadonlySet<string>;
  readonly requireKnownUnits?: boolean;
  readonly vehicle?: VehicleRegistryRecord;
  readonly requireVehicleContext?: boolean;
  readonly route?: ManagedRouteRecord;
  readonly requireRouteContext?: boolean;
  readonly allowCrossWarehouseLoading?: boolean;
  readonly task?: VanLoadingTask;
  readonly priorOperationIds?: ReadonlySet<string>;
  readonly priorIdempotencyRecords?: readonly VanLoadingIdempotencyRecord[];
  readonly requireAvailableAuthorities?: readonly (keyof VanLoadingAuthorityAvailability)[];
  readonly authorities?: Partial<VanLoadingAuthorityAvailability>;
}

export interface LoadingDispatchReadinessAssessment {
  readonly loadRequestId: string;
  readonly tenantId: TenantId;
  readonly isReadyForDispatch: boolean;
  readonly totalRequestedQty: ScaledQuantity;
  readonly totalLoadedQty: ScaledQuantity;
  readonly totalDamagedQty: ScaledQuantity;
  readonly totalSubstitutedQty: ScaledQuantity;
  readonly totalVarianceQty: ScaledQuantity;
  readonly hasAnyDiscrepancy: boolean;
  readonly batchAndExpiryAllVerified: boolean;
  readonly routeVehicleCompatible: boolean;
  readonly lineSummaries: readonly VanLoadingLineDiscrepancySummary[];
  readonly capacityChecks: readonly VanLoadingCapacityCheckEntry[];
  readonly blockingReasons: readonly VanLoadingFinding[];
  readonly isDispatchAuthorization: false;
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
  'forceready',
  'forcedispatch',
  'poststock',
  'stockpostedflag',
  'enablewarehouseposting',
  'authorizedispatch',
  'isauthorized',
  'serververified',
  'trustedclient',
  'posttoledger',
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

const BATCH_VERIF_STATES: ReadonlySet<BatchVerificationStatus> = new Set([
  'not_applicable',
  'verified_ref',
  'unverified',
  'unavailable',
]);

const EXPIRY_VERIF_STATES: ReadonlySet<ExpiryVerificationStatus> = new Set([
  'not_applicable',
  'verified_ref',
  'unverified',
  'unavailable',
  'expired_blocked',
]);

const DISCREPANCY_KINDS: ReadonlySet<LoadingDiscrepancyKind> = new Set([
  'none',
  'shortage',
  'excess',
  'damaged',
  'substituted',
]);

const EVIDENCE_PHASES: ReadonlySet<LoadingEvidencePhase> = new Set([
  'planned',
  'actual',
  'verification',
  'cancellation',
]);

const ACTOR_CATEGORIES: ReadonlySet<LoadingActorCategory> = new Set([
  'fleet_manager',
  'dispatcher',
  'supervisor',
  'inspector',
  'driver',
  'salesman',
  'helper',
  'warehouse_operator',
  'warehouse_manager',
  'inventory_verifier',
]);

const STOCK_SOURCES: ReadonlySet<LoadingStockAuthoritySource> = new Set([
  'P3.3_StockLedgerService',
  'P3.5_ReservationLifecycleService',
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

const ADAPTER_STATES: ReadonlySet<string> = new Set(['available', 'unavailable', 'unverified']);
const IDENTITY_STATES: ReadonlySet<string> = new Set(['verified_actor_ref', 'unverified', 'unavailable']);
const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);

const BLOCKED_VEHICLE_AVAILABILITIES: ReadonlySet<string> = new Set([
  'maintenance_hold',
  'readiness_blocked',
  'inactive_hold',
  'retired_permanent',
  'unknown',
]);

const POST_LOADING_NON_CANCELLABLE_STATUSES: ReadonlySet<VanLoadingStatus> = new Set([
  'LOADED',
  'VERIFIED',
  'DISCREPANCY_REVIEW',
]);

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function addFinding(
  findings: VanLoadingFinding[],
  code: VanLoadingErrorCode,
  path: string,
  message: string,
): void {
  findings.push({ code, path, message });
}

function finalize<T>(
  value: T,
  findings: VanLoadingFinding[],
): VanLoadingValidationResult<T> {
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

function asScaled(v: bigint): ScaledQuantity {
  return v as ScaledQuantity;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VanLoadingFinding[],
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(findings, VanLoadingErrorCode.HostileInput, path, `Unsupported ${typeof value} rejected.`);
        return false;
      }
      return true;
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VanLoadingErrorCode.PayloadOversized, path, 'Max node limit exceeded.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanLoadingErrorCode.PayloadOversized, path, 'Max depth exceeded.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VanLoadingErrorCode.HostileInput, path, 'Circular reference rejected.');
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
      addFinding(findings, VanLoadingErrorCode.HostileInput, path, 'Non-plain prototype rejected.');
      return false;
    }
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key === 'symbol') {
        addFinding(findings, VanLoadingErrorCode.HostileInput, path, 'Symbol key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanLoadingErrorCode.HostileInput, `${path}.${key}`, `Forbidden prototype pollution key "${key}".`);
        return false;
      }
      if (CLIENT_BYPASS_KEYS.has(key.toLowerCase())) {
        addFinding(findings, VanLoadingErrorCode.ClientAuthClaimForbidden, `${path}.${key}`, `Client-controlled auth/posting bypass key "${key}" rejected.`);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(findings, VanLoadingErrorCode.HostileInput, `${path}.${key}`, `Accessor "${key}" rejected.`);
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
  findings: VanLoadingFinding[],
  nullable = false,
  code: VanLoadingErrorCode = VanLoadingErrorCode.InvalidIdentifier,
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
  findings: VanLoadingFinding[],
): void {
  const id = checkStrictId(value, path, findings);
  if (id !== null && id !== expectedTenantId) {
    addFinding(findings, VanLoadingErrorCode.CrossTenantReference, path, `Tenant mismatch: expected "${expectedTenantId}".`);
  }
}

function checkText(
  value: unknown,
  path: string,
  findings: VanLoadingFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_LOADING_TEXT_LENGTH;
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    addFinding(findings, VanLoadingErrorCode.MalformedInput, path, 'Expected printable string.');
    return null;
  }
  if (value.length > maxLen) {
    addFinding(findings, VanLoadingErrorCode.PayloadOversized, path, `Text length exceeds max (${maxLen}).`);
    return null;
  }
  if (value.trim().length < minLen) {
    addFinding(findings, VanLoadingErrorCode.MalformedInput, path, `Text must be at least ${minLen} characters.`);
    return null;
  }
  return value;
}

function checkSha256(value: unknown, path: string, findings: VanLoadingFinding[]): string | null {
  if (typeof value !== 'string' || !SHA256_HEX_RE.test(value)) {
    addFinding(findings, VanLoadingErrorCode.MalformedInput, path, 'Expected lowercase 64-char SHA-256 hex digest.');
    return null;
  }
  return value;
}

function checkIsoDate(
  value: unknown,
  path: string,
  findings: VanLoadingFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoDateOnly(value)) {
    addFinding(findings, VanLoadingErrorCode.InvalidDate, path, 'Expected strict calendar date YYYY-MM-DD.');
    return null;
  }
  return value;
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VanLoadingFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(findings, VanLoadingErrorCode.InvalidTimestamp, path, 'Expected strict UTC ISO-8601 timestamp ending in Z.');
    return null;
  }
  return value;
}

function checkPositiveInt(
  value: unknown,
  path: string,
  findings: VanLoadingFinding[],
  minVal = 1,
): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minVal) {
    addFinding(findings, VanLoadingErrorCode.InvalidVersion, path, `Expected safe integer >= ${minVal}.`);
    return null;
  }
  return value;
}

function checkScaledQty(
  value: unknown,
  path: string,
  findings: VanLoadingFinding[],
  opts: { readonly strictlyPositive?: boolean },
): bigint | null {
  if (typeof value !== 'bigint') {
    addFinding(findings, VanLoadingErrorCode.InvalidQuantity, path, 'Quantity must be an exact BigInt ScaledQuantity (no floating-point numbers).');
    return null;
  }
  if (opts.strictlyPositive ? value <= 0n : value < 0n) {
    addFinding(
      findings,
      VanLoadingErrorCode.InvalidQuantity,
      path,
      opts.strictlyPositive ? 'Quantity must be strictly positive (> 0n).' : 'Quantity cannot be negative (< 0n).',
    );
    return null;
  }
  if (value > MAX_INVENTORY_SCALED_QUANTITY) {
    addFinding(findings, VanLoadingErrorCode.QuantityOverflow, path, 'Quantity exceeds MAX_INVENTORY_SCALED_QUANTITY.');
    return null;
  }
  return value;
}

function checkContractVersion(
  record: Record<string, unknown>,
  path: string,
  findings: VanLoadingFinding[],
): void {
  if (record.contractVersion !== VAN_LOADING_CONTRACT_VERSION) {
    addFinding(findings, VanLoadingErrorCode.MalformedInput, `${path}.contractVersion`, `Expected contractVersion "${VAN_LOADING_CONTRACT_VERSION}".`);
  }
}

function checkLiteralFlag(
  value: unknown,
  expected: boolean,
  path: string,
  findings: VanLoadingFinding[],
  code: VanLoadingErrorCode,
  message: string,
): void {
  if (value !== expected) addFinding(findings, code, path, message);
}

function checkNonAiActorKind(value: unknown, path: string, findings: VanLoadingFinding[]): void {
  if (value === ActorKind.AiAgent) {
    addFinding(findings, VanLoadingErrorCode.AiActorForbidden, path, 'AI agents cannot hold loading authority (NO_AI).');
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VanLoadingErrorCode.MalformedInput, path, 'Invalid ActorKind.');
  }
}

function checkEnumValue<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
  path: string,
  findings: VanLoadingFinding[],
  code: VanLoadingErrorCode,
  label: string,
): value is T {
  if (typeof value !== 'string' || !allowed.has(value as T)) {
    addFinding(findings, code, path, `Invalid ${label}.`);
    return false;
  }
  return true;
}

function checkRequiredAuthorities(
  ctx: VanLoadingValidationContext,
  findings: VanLoadingFinding[],
): void {
  if (!ctx.requireAvailableAuthorities) return;
  for (const key of ctx.requireAvailableAuthorities) {
    const state = ctx.authorities?.[key] ?? 'unavailable';
    if (state !== 'available') {
      addFinding(
        findings,
        VanLoadingErrorCode.AuthorityUnavailable,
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
  errorCode: VanLoadingErrorCode,
  label: string,
  findings: VanLoadingFinding[],
): void {
  if (id === null) return;
  if (!knownSet) {
    if (required) {
      addFinding(findings, VanLoadingErrorCode.AuthorityUnavailable, path, `${label} registry context is required; failing closed.`);
    }
    return;
  }
  if (!knownSet.has(id)) {
    addFinding(findings, errorCode, path, `Unknown ${label} "${id}".`);
  }
}

function checkEvidenceArray(
  raw: unknown,
  path: string,
  expectedTenantId: TenantId,
  findings: VanLoadingFinding[],
): void {
  if (!Array.isArray(raw)) {
    addFinding(findings, VanLoadingErrorCode.MalformedInput, path, 'Evidence list must be an array.');
    return;
  }
  if (raw.length > MAX_LOADING_EVIDENCE_ITEMS) {
    addFinding(findings, VanLoadingErrorCode.PayloadOversized, path, `Exceeds max evidence items (${MAX_LOADING_EVIDENCE_ITEMS}).`);
    return;
  }
  for (let i = 0; i < raw.length; i += 1) {
    const ev: unknown = raw[i];
    const ep = `${path}[${i}]`;
    if (!isPlainRecord(ev)) {
      addFinding(findings, VanLoadingErrorCode.MalformedInput, ep, 'Evidence ref must be a plain object.');
      continue;
    }
    checkStrictId(ev.evidenceId, `${ep}.evidenceId`, findings);
    checkTenantId(ev.tenantId, expectedTenantId, `${ep}.tenantId`, findings);
    checkEnumValue(ev.phase, EVIDENCE_PHASES, `${ep}.phase`, findings, VanLoadingErrorCode.MalformedInput, 'evidence phase');
    checkText(ev.referenceCode, `${ep}.referenceCode`, findings, { maxLen: 128 });
    checkSha256(ev.digestSha256, `${ep}.digestSha256`, findings);
    checkStrictId(ev.capturedByActorId, `${ep}.capturedByActorId`, findings);
    checkIsoUtc(ev.capturedAtUtc, `${ep}.capturedAtUtc`, findings);
    if (typeof ev.storageAvailability !== 'string' || !ADAPTER_STATES.has(ev.storageAvailability)) {
      addFinding(findings, VanLoadingErrorCode.MalformedInput, `${ep}.storageAvailability`, 'Invalid storageAvailability.');
    }
    checkLiteralFlag(
      ev.isCryptographicallyAnchored,
      false,
      `${ep}.isCryptographicallyAnchored`,
      findings,
      VanLoadingErrorCode.NonClaimBoundaryViolation,
      'Evidence refs cannot claim cryptographic anchoring in P9.06.',
    );
  }
}

function checkWarehouseExecutionRef(
  raw: unknown,
  path: string,
  expectedTenantId: TenantId,
  expectedWarehouseId: string | null,
  findings: VanLoadingFinding[],
): void {
  if (!isPlainRecord(raw)) {
    addFinding(findings, VanLoadingErrorCode.InvalidAuthorityRef, path, 'warehouseExecutionRef must be a plain object.');
    return;
  }
  if (raw.sourceAuthority !== 'P7_WarehouseOperations') {
    addFinding(
      findings,
      VanLoadingErrorCode.InvalidAuthorityRef,
      `${path}.sourceAuthority`,
      'warehouseExecutionRef.sourceAuthority must be P7_WarehouseOperations.',
    );
  }
  checkTenantId(raw.tenantId, expectedTenantId, `${path}.tenantId`, findings);
  const whId = checkStrictId(raw.warehouseId, `${path}.warehouseId`, findings, false, VanLoadingErrorCode.UnknownWarehouse);
  if (expectedWarehouseId !== null && whId !== null && whId !== expectedWarehouseId) {
    addFinding(findings, VanLoadingErrorCode.UnknownWarehouse, `${path}.warehouseId`, 'warehouseExecutionRef.warehouseId does not match request warehouseId.');
  }
  checkStrictId(raw.packStagingId, `${path}.packStagingId`, findings, true);
  checkStrictId(raw.handoverRefId, `${path}.handoverRefId`, findings, true);
  checkStrictId(raw.packageId, `${path}.packageId`, findings, true);
  checkStrictId(raw.handlingUnitId, `${path}.handlingUnitId`, findings, true);
  checkStrictId(raw.manifestId, `${path}.manifestId`, findings, true);
  checkStrictId(raw.vanLoadPlanId, `${path}.vanLoadPlanId`, findings, true);
  checkLiteralFlag(raw.enablesWarehousePosting, false, `${path}.enablesWarehousePosting`, findings, VanLoadingErrorCode.StockPostingForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');
}

function checkStockMovementRef(
  raw: unknown,
  path: string,
  expectedTenantId: TenantId,
  findings: VanLoadingFinding[],
): void {
  if (!isPlainRecord(raw)) {
    addFinding(findings, VanLoadingErrorCode.InvalidAuthorityRef, path, 'stockMovementRef must be a plain object.');
    return;
  }
  const srcOk = checkEnumValue(raw.sourceAuthority, STOCK_SOURCES, `${path}.sourceAuthority`, findings, VanLoadingErrorCode.InvalidAuthorityRef, 'stock sourceAuthority');
  checkTenantId(raw.tenantId, expectedTenantId, `${path}.tenantId`, findings);
  const txId = checkStrictId(raw.inventoryTransactionId, `${path}.inventoryTransactionId`, findings, true);
  const resId = checkStrictId(raw.reservationId, `${path}.reservationId`, findings, true);
  if (srcOk && raw.sourceAuthority === 'P3.3_StockLedgerService' && txId === null) {
    addFinding(findings, VanLoadingErrorCode.InvalidAuthorityRef, `${path}.inventoryTransactionId`, 'P3.3 reference requires inventoryTransactionId.');
  }
  if (srcOk && raw.sourceAuthority === 'P3.5_ReservationLifecycleService' && resId === null) {
    addFinding(findings, VanLoadingErrorCode.InvalidAuthorityRef, `${path}.reservationId`, 'P3.5 reference requires reservationId.');
  }
  if (typeof raw.verificationState !== 'string' || !ADAPTER_STATES.has(raw.verificationState)) {
    addFinding(findings, VanLoadingErrorCode.InvalidAuthorityRef, `${path}.verificationState`, 'Invalid verificationState.');
  }
  checkLiteralFlag(raw.impliesStockPosted, false, `${path}.impliesStockPosted`, findings, VanLoadingErrorCode.StockPostingForbidden, 'Loading contract cannot claim stock has been posted.');
}

function checkOperatorRef(
  raw: unknown,
  path: string,
  expectedTenantId: TenantId,
  vehicleRefId: string | null,
  findings: VanLoadingFinding[],
): void {
  if (!isPlainRecord(raw)) {
    addFinding(findings, VanLoadingErrorCode.InvalidOperator, path, 'assignedOperator must be a plain object.');
    return;
  }
  const actorId = checkStrictId(raw.actorId, `${path}.actorId`, findings, false, VanLoadingErrorCode.InvalidOperator);
  checkNonAiActorKind(raw.actorKind, `${path}.actorKind`, findings);
  checkEnumValue(raw.actorCategory, ACTOR_CATEGORIES, `${path}.actorCategory`, findings, VanLoadingErrorCode.UnauthorizedActorCategory, 'operator actorCategory');
  checkTenantId(raw.tenantId, expectedTenantId, `${path}.tenantId`, findings);
  if (typeof raw.verificationState !== 'string' || !IDENTITY_STATES.has(raw.verificationState)) {
    addFinding(findings, VanLoadingErrorCode.InvalidOperator, `${path}.verificationState`, 'Invalid operator verificationState.');
  } else if (raw.verificationState !== 'verified_actor_ref') {
    addFinding(findings, VanLoadingErrorCode.InvalidOperator, `${path}.verificationState`, 'Operator identity must be verified_actor_ref.');
  }
  if (vehicleRefId !== null && actorId !== null && actorId === vehicleRefId) {
    addFinding(findings, VanLoadingErrorCode.InvalidOperator, `${path}.actorId`, 'Vehicle identifier cannot serve as loading operator identity.');
  }
  checkLiteralFlag(raw.hasCanonicalP5EmployeeId, false, `${path}.hasCanonicalP5EmployeeId`, findings, VanLoadingErrorCode.NonClaimBoundaryViolation, 'No canonical P5 EmployeeId exists.');
  checkLiteralFlag(raw.isLiveHrDirectoryBacked, false, `${path}.isLiveHrDirectoryBacked`, findings, VanLoadingErrorCode.NonClaimBoundaryViolation, 'No live HR directory exists.');
}

function checkVehicleAndRouteContext(
  warehouseId: string | null,
  vehicleRefId: string | null,
  routeVersionId: string | null,
  territoryId: string | null,
  ctx: VanLoadingValidationContext,
  findings: VanLoadingFinding[],
): boolean {
  let compatible = true;
  if (!ctx.vehicle) {
    if (ctx.requireVehicleContext) {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.UnknownVehicle, 'context.vehicle', 'Vehicle registry context is required; failing closed.');
    }
  } else {
    if (ctx.vehicle.tenantId !== ctx.expectedTenantId) {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.CrossTenantReference, 'context.vehicle.tenantId', 'Vehicle belongs to a different tenant.');
    }
    if (vehicleRefId !== null && ctx.vehicle.vehicleRef.vehicleRefId !== vehicleRefId) {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.UnknownVehicle, 'request.vehicleRefId', 'vehicleRefId does not match supplied vehicle record.');
    }
    if (ctx.vehicle.status !== 'active' || BLOCKED_VEHICLE_AVAILABILITIES.has(ctx.vehicle.availability)) {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.VehicleUnavailable, 'context.vehicle.status', `Vehicle is not available for loading (status="${ctx.vehicle.status}", availability="${ctx.vehicle.availability}").`);
    }
    if (!ctx.allowCrossWarehouseLoading && warehouseId !== null && ctx.vehicle.homeWarehouseId !== warehouseId) {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.RouteVehicleIncompatible, 'request.warehouseId', 'Vehicle homeWarehouseId does not match loading warehouseId.');
    }
  }

  if (!ctx.route) {
    if (ctx.requireRouteContext) {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.UnknownRoute, 'context.route', 'Route context is required; failing closed.');
    }
  } else {
    if (ctx.route.tenantId !== ctx.expectedTenantId) {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.CrossTenantReference, 'context.route.tenantId', 'Route belongs to a different tenant.');
    }
    if (
      (routeVersionId !== null && ctx.route.routeVersionId !== routeVersionId) ||
      (territoryId !== null && ctx.route.territoryId !== territoryId)
    ) {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.UnknownRoute, 'request.routeVersionId', 'Route/territory does not match supplied route record.');
    }
    if (ctx.route.status !== 'active') {
      compatible = false;
      addFinding(findings, VanLoadingErrorCode.RouteVehicleIncompatible, 'context.route.status', `Route is not active (status="${ctx.route.status}").`);
    }
  }

  return compatible;
}

function checkIdempotencyFields(
  record: Record<string, unknown>,
  path: string,
  ctx: VanLoadingValidationContext,
  findings: VanLoadingFinding[],
): VanLoadingIdempotencyOutcome {
  const opId = checkStrictId(record.operationId, `${path}.operationId`, findings);
  const idemKey = checkStrictId(record.idempotencyKey, `${path}.idempotencyKey`, findings);
  const digest = checkSha256(record.requestDigestSha256, `${path}.requestDigestSha256`, findings);
  if (opId === null || idemKey === null || digest === null) return { kind: 'fresh' };

  if (ctx.priorIdempotencyRecords && ctx.priorIdempotencyRecords.length > 0) {
    const out = evaluateVanLoadingIdempotency(
      {
        tenantId: ctx.expectedTenantId,
        operationId: opId as VanLoadingIdempotencyRecord['operationId'],
        idempotencyKey: idemKey,
        requestDigestSha256: digest,
      },
      ctx.priorIdempotencyRecords,
    );
    if (out.kind === 'conflict') findings.push(out.finding);
    return out;
  }
  if (ctx.priorOperationIds?.has(opId)) {
    const finding: VanLoadingFinding = {
      code: VanLoadingErrorCode.DuplicateOperationId,
      path: `${path}.operationId`,
      message: `Duplicate operationId "${opId}" rejected.`,
    };
    findings.push(finding);
    return { kind: 'conflict', finding };
  }
  return { kind: 'fresh' };
}

function checkCapacityAgainstVehicle(
  lines: readonly VanLoadingLine[],
  ctx: VanLoadingValidationContext,
  findings: VanLoadingFinding[],
): VanLoadingCapacityCheckEntry[] {
  const checks: VanLoadingCapacityCheckEntry[] = [];
  if (!ctx.vehicle) return checks;

  const totals = new Map<CapacityDimension, { unitId: UnitId; total: bigint }>();
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (let j = 0; j < line.capacityMeasures.length; j += 1) {
      const m = line.capacityMeasures[j];
      const existing = totals.get(m.dimension);
      if (existing && existing.unitId !== m.unitId) {
        addFinding(
          findings,
          VanLoadingErrorCode.CapacityUnitMismatch,
          `lines[${i}].capacityMeasures[${j}].unitId`,
          `Conflicting units for capacity dimension "${m.dimension}".`,
        );
        continue;
      }
      const nextTotal = (existing?.total ?? 0n) + m.measuredTotal;
      if (nextTotal > MAX_INVENTORY_SCALED_QUANTITY) {
        addFinding(
          findings,
          VanLoadingErrorCode.QuantityOverflow,
          `lines[${i}].capacityMeasures[${j}].measuredTotal`,
          `Aggregate capacity total for "${m.dimension}" overflows max scaled quantity.`,
        );
        continue;
      }
      totals.set(m.dimension, { unitId: m.unitId, total: nextTotal });
    }
  }

  for (const [dim, agg] of totals.entries()) {
    const limit = ctx.vehicle.capacityEntries.find((c) => c.dimension === dim);
    if (!limit) {
      addFinding(
        findings,
        VanLoadingErrorCode.CapacityDimensionMissing,
        `capacity.${dim}`,
        `Vehicle has no declared capacity limit for dimension "${dim}".`,
      );
      continue;
    }
    if (limit.unitId !== agg.unitId) {
      addFinding(
        findings,
        VanLoadingErrorCode.CapacityUnitMismatch,
        `capacity.${dim}`,
        `Load measure unit "${agg.unitId}" does not match vehicle capacity unit "${limit.unitId}".`,
      );
      continue;
    }
    const exceeded = agg.total > limit.maxCapacity;
    if (exceeded) {
      addFinding(
        findings,
        VanLoadingErrorCode.CapacityExceeded,
        `capacity.${dim}`,
        `Measured load exceeds vehicle max capacity on dimension "${dim}".`,
      );
    }
    checks.push({
      dimension: dim,
      unitId: agg.unitId,
      maxCapacity: limit.maxCapacity,
      totalMeasuredLoad: asScaled(agg.total),
      exceeded,
    });
  }

  return checks;
}

// ---------------------------------------------------------------------------
// Public Authority & Idempotency Helpers
// ---------------------------------------------------------------------------

export function assertVanLoadingAuthorityAvailable(
  authority: keyof VanLoadingAuthorityAvailability,
  ctx: VanLoadingValidationContext,
): VanLoadingValidationResult<keyof VanLoadingAuthorityAvailability> {
  const state = ctx.authorities?.[authority] ?? 'unavailable';
  if (state !== 'available') {
    return Object.freeze({
      ok: false,
      findings: Object.freeze([
        {
          code: VanLoadingErrorCode.AuthorityUnavailable,
          path: `authorities.${authority}`,
          message: `Authority "${authority}" is "${state}"; failing closed.`,
        },
      ]),
    });
  }
  return Object.freeze({ ok: true, value: authority, findings: Object.freeze([] as const) });
}

export function evaluateVanLoadingIdempotency(
  incoming: VanLoadingIdempotencyRecord,
  priorRecords: readonly VanLoadingIdempotencyRecord[],
): VanLoadingIdempotencyOutcome {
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
          ? VanLoadingErrorCode.IdempotencyPayloadConflict
          : VanLoadingErrorCode.DuplicateOperationId,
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
// Loading Lines Validator
// ---------------------------------------------------------------------------

export function validateVanLoadingLines(
  rawLines: unknown,
  ctx: VanLoadingValidationContext,
  path = 'lines',
): VanLoadingValidationResult<readonly VanLoadingLine[]> {
  const findings: VanLoadingFinding[] = [];
  if (!scanHostileInput(rawLines, path, findings)) {
    return finalize(rawLines as readonly VanLoadingLine[], findings);
  }
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    addFinding(findings, VanLoadingErrorCode.MalformedInput, path, 'Loading request must include at least one line.');
    return finalize([] as const, findings);
  }
  if (rawLines.length > MAX_LOADING_LINES) {
    addFinding(findings, VanLoadingErrorCode.PayloadOversized, path, `Exceeds max loading lines (${MAX_LOADING_LINES}).`);
    return finalize([] as const, findings);
  }

  const seenLineIds = new Set<string>();
  const seenCombos = new Set<string>();

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw: unknown = rawLines[i];
    const lp = `${path}[${i}]`;
    if (!isPlainRecord(raw)) {
      addFinding(findings, VanLoadingErrorCode.MalformedInput, lp, 'Loading line must be a plain object.');
      continue;
    }
    const lineId = checkStrictId(raw.loadLineId, `${lp}.loadLineId`, findings);
    if (lineId !== null) {
      if (seenLineIds.has(lineId)) {
        addFinding(findings, VanLoadingErrorCode.DuplicateLine, `${lp}.loadLineId`, `Duplicate loadLineId "${lineId}".`);
      }
      seenLineIds.add(lineId);
    }

    checkTenantId(raw.tenantId, ctx.expectedTenantId, `${lp}.tenantId`, findings);
    const productId = checkStrictId(raw.productId, `${lp}.productId`, findings, false, VanLoadingErrorCode.UnknownProduct);
    checkKnownMembership(productId, ctx.knownProductIds, ctx.requireKnownProducts, `${lp}.productId`, VanLoadingErrorCode.UnknownProduct, 'product', findings);

    const unitId = checkStrictId(raw.unitId, `${lp}.unitId`, findings, false, VanLoadingErrorCode.UnknownUnit);
    checkKnownMembership(unitId, ctx.knownUnitIds, ctx.requireKnownUnits, `${lp}.unitId`, VanLoadingErrorCode.UnknownUnit, 'unit', findings);

    const reqQty = checkScaledQty(raw.requestedQty, `${lp}.requestedQty`, findings, { strictlyPositive: true });
    const loadQty = checkScaledQty(raw.loadedQty, `${lp}.loadedQty`, findings, { strictlyPositive: false });
    const dmgQty = checkScaledQty(raw.damagedQty, `${lp}.damagedQty`, findings, { strictlyPositive: false });
    const subQty = checkScaledQty(raw.substitutedQty, `${lp}.substitutedQty`, findings, { strictlyPositive: false });

    if (loadQty !== null && dmgQty !== null && subQty !== null) {
      if (dmgQty > loadQty) {
        addFinding(findings, VanLoadingErrorCode.QuantityMismatch, `${lp}.damagedQty`, 'damagedQty cannot exceed loadedQty.');
      }
      if (subQty > loadQty) {
        addFinding(findings, VanLoadingErrorCode.QuantityMismatch, `${lp}.substitutedQty`, 'substitutedQty cannot exceed loadedQty.');
      }
      if (dmgQty + subQty > loadQty) {
        addFinding(findings, VanLoadingErrorCode.QuantityMismatch, `${lp}.damagedQty`, 'damagedQty + substitutedQty cannot exceed loadedQty.');
      }
    }

    const subProdId = checkStrictId(raw.substitutedProductId, `${lp}.substitutedProductId`, findings, true, VanLoadingErrorCode.UnknownProduct);
    if (subQty !== null && subQty > 0n) {
      if (subProdId === null) {
        addFinding(findings, VanLoadingErrorCode.DiscrepancyClassificationInvalid, `${lp}.substitutedProductId`, 'substitutedQty > 0 requires substitutedProductId.');
      } else {
        checkKnownMembership(subProdId, ctx.knownProductIds, ctx.requireKnownProducts, `${lp}.substitutedProductId`, VanLoadingErrorCode.UnknownProduct, 'substituted product', findings);
        if (productId !== null && subProdId === productId) {
          addFinding(findings, VanLoadingErrorCode.DiscrepancyClassificationInvalid, `${lp}.substitutedProductId`, 'substitutedProductId must differ from requested productId.');
        }
      }
    } else if (subQty === 0n && subProdId !== null) {
      addFinding(findings, VanLoadingErrorCode.DiscrepancyClassificationInvalid, `${lp}.substitutedProductId`, 'substitutedProductId must be null when substitutedQty is 0n.');
    }

    const discOk = checkEnumValue(raw.discrepancyKind, DISCREPANCY_KINDS, `${lp}.discrepancyKind`, findings, VanLoadingErrorCode.DiscrepancyClassificationInvalid, 'discrepancyKind');
    const discReason = checkText(raw.discrepancyReason, `${lp}.discrepancyReason`, findings, {
      nullable: true,
      minLen: 3,
      maxLen: MAX_LOADING_REASON_LENGTH,
    });

    if (discOk && reqQty !== null && loadQty !== null && dmgQty !== null && subQty !== null) {
      const expectedDisc: LoadingDiscrepancyKind =
        dmgQty > 0n
          ? 'damaged'
          : subQty > 0n
            ? 'substituted'
            : loadQty < reqQty
              ? 'shortage'
              : loadQty > reqQty
                ? 'excess'
                : 'none';
      if (raw.discrepancyKind !== expectedDisc) {
        addFinding(
          findings,
          VanLoadingErrorCode.DiscrepancyClassificationInvalid,
          `${lp}.discrepancyKind`,
          `Expected discrepancyKind "${expectedDisc}" from exact BigInt quantities, got "${raw.discrepancyKind}".`,
        );
      }
      if (expectedDisc !== 'none' && discReason === null) {
        addFinding(findings, VanLoadingErrorCode.DiscrepancyClassificationInvalid, `${lp}.discrepancyReason`, `Discrepancy "${expectedDisc}" requires a reason.`);
      }
    }

    // Batch & Expiry checks
    let batchIdStr: string | null = null;
    if (raw.batchId !== null) {
      const bRes = validateBatchIdentifierStrict(raw.batchId, `${lp}.batchId`);
      if (!bRes.valid) {
        addFinding(findings, VanLoadingErrorCode.BatchExpiryInvalid, `${lp}.batchId`, bRes.message);
      } else {
        batchIdStr = bRes.value;
      }
    }

    const batchVerOk = checkEnumValue(raw.batchVerificationStatus, BATCH_VERIF_STATES, `${lp}.batchVerificationStatus`, findings, VanLoadingErrorCode.BatchExpiryInvalid, 'batchVerificationStatus');
    if (batchVerOk) {
      if (raw.batchId !== null && raw.batchVerificationStatus === 'not_applicable') {
        addFinding(findings, VanLoadingErrorCode.BatchExpiryInvalid, `${lp}.batchVerificationStatus`, 'batchVerificationStatus cannot be not_applicable when batchId is present.');
      }
      if (raw.batchId === null && raw.batchVerificationStatus !== 'not_applicable') {
        addFinding(findings, VanLoadingErrorCode.BatchExpiryInvalid, `${lp}.batchVerificationStatus`, 'batchVerificationStatus must be not_applicable when batchId is null.');
      }
    }

    const expiryDate = checkIsoDate(raw.expiryDateIso, `${lp}.expiryDateIso`, findings, true);
    const expVerOk = checkEnumValue(raw.expiryVerificationStatus, EXPIRY_VERIF_STATES, `${lp}.expiryVerificationStatus`, findings, VanLoadingErrorCode.BatchExpiryInvalid, 'expiryVerificationStatus');
    if (expVerOk) {
      if (raw.expiryDateIso !== null && raw.expiryVerificationStatus === 'not_applicable') {
        addFinding(findings, VanLoadingErrorCode.BatchExpiryInvalid, `${lp}.expiryVerificationStatus`, 'expiryVerificationStatus cannot be not_applicable when expiryDateIso is present.');
      }
      if (raw.expiryDateIso === null && raw.expiryVerificationStatus !== 'not_applicable') {
        addFinding(findings, VanLoadingErrorCode.BatchExpiryInvalid, `${lp}.expiryVerificationStatus`, 'expiryVerificationStatus must be not_applicable when expiryDateIso is null.');
      }
      if (
        expiryDate !== null &&
        ctx.currentAsOfDateIso !== undefined &&
        isValidIsoDateOnly(ctx.currentAsOfDateIso) &&
        expiryDate < ctx.currentAsOfDateIso &&
        raw.expiryVerificationStatus === 'verified_ref'
      ) {
        addFinding(findings, VanLoadingErrorCode.ExpiredBatchBlocked, `${lp}.expiryVerificationStatus`, 'Expired batch cannot be marked verified_ref.');
      }
    }

    // Duplicate (productId, unitId, batchId) detection
    if (productId !== null && unitId !== null) {
      const comboKey = `${productId}::${unitId}::${batchIdStr ?? '__NO_BATCH__'}`;
      if (seenCombos.has(comboKey)) {
        addFinding(findings, VanLoadingErrorCode.DuplicateLine, lp, `Duplicate loading line for product/unit/batch combination (${comboKey}).`);
      }
      seenCombos.add(comboKey);
    }

    // Capacity measurements per line
    if (!Array.isArray(raw.capacityMeasures)) {
      addFinding(findings, VanLoadingErrorCode.MalformedInput, `${lp}.capacityMeasures`, 'capacityMeasures must be an array.');
    } else if (raw.capacityMeasures.length > MAX_LOADING_CAPACITY_MEASURES_PER_LINE) {
      addFinding(findings, VanLoadingErrorCode.PayloadOversized, `${lp}.capacityMeasures`, `Exceeds max capacity measures (${MAX_LOADING_CAPACITY_MEASURES_PER_LINE}).`);
    } else {
      const seenDims = new Set<string>();
      for (let j = 0; j < raw.capacityMeasures.length; j += 1) {
        const m: unknown = raw.capacityMeasures[j];
        const mp = `${lp}.capacityMeasures[${j}]`;
        if (!isPlainRecord(m)) {
          addFinding(findings, VanLoadingErrorCode.MalformedInput, mp, 'Capacity measure must be a plain object.');
          continue;
        }
        const dimOk = checkEnumValue(m.dimension, CAPACITY_DIMENSIONS, `${mp}.dimension`, findings, VanLoadingErrorCode.CapacityDimensionMissing, 'capacity dimension');
        if (dimOk) {
          if (seenDims.has(m.dimension as string)) {
            addFinding(findings, VanLoadingErrorCode.DuplicateLine, `${mp}.dimension`, `Duplicate capacity dimension "${m.dimension}" on line.`);
          }
          seenDims.add(m.dimension as string);
        }
        const mUnit = checkStrictId(m.unitId, `${mp}.unitId`, findings, false, VanLoadingErrorCode.UnknownUnit);
        checkKnownMembership(mUnit, ctx.knownUnitIds, ctx.requireKnownUnits, `${mp}.unitId`, VanLoadingErrorCode.UnknownUnit, 'capacity measure unit', findings);
        if (typeof m.unitDimension !== 'string' || !UNIT_DIMENSIONS.has(m.unitDimension as UnitDimension)) {
          addFinding(findings, VanLoadingErrorCode.CapacityUnitMismatch, `${mp}.unitDimension`, 'Invalid unitDimension.');
        } else if (dimOk && !CAPACITY_DIMENSION_TO_UNIT_DIMENSION[m.dimension as CapacityDimension].includes(m.unitDimension as UnitDimension)) {
          addFinding(findings, VanLoadingErrorCode.CapacityUnitMismatch, `${mp}.unitDimension`, `unitDimension "${m.unitDimension}" is incompatible with capacity dimension "${m.dimension}".`);
        }
        checkScaledQty(m.measuredTotal, `${mp}.measuredTotal`, findings, { strictlyPositive: false });
      }
    }

    if (raw.stockMovementRef !== null) {
      checkStockMovementRef(raw.stockMovementRef, `${lp}.stockMovementRef`, ctx.expectedTenantId, findings);
    }
  }

  return finalize(rawLines as readonly VanLoadingLine[], findings);
}

// ---------------------------------------------------------------------------
// Core Request, Task & Transition Validators
// ---------------------------------------------------------------------------

export function validateVanLoadingRequest(
  raw: unknown,
  ctx: VanLoadingValidationContext,
): VanLoadingValidationResult<VanLoadingRequest> {
  const findings: VanLoadingFinding[] = [];
  if (!scanHostileInput(raw, 'loadingRequest', findings)) {
    return finalize(raw as VanLoadingRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'loadingRequest', findings);
  checkStrictId(r.loadRequestId, 'loadingRequest.loadRequestId', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'loadingRequest.tenantId', findings);
  checkStrictId(r.vanTripId, 'loadingRequest.vanTripId', findings, true);

  const whId = checkStrictId(r.warehouseId, 'loadingRequest.warehouseId', findings, false, VanLoadingErrorCode.UnknownWarehouse);
  checkKnownMembership(whId, ctx.knownWarehouseIds, ctx.requireKnownWarehouses, 'loadingRequest.warehouseId', VanLoadingErrorCode.UnknownWarehouse, 'warehouse', findings);

  const vehId = checkStrictId(r.vehicleRefId, 'loadingRequest.vehicleRefId', findings, false, VanLoadingErrorCode.UnknownVehicle);
  const routeId = checkStrictId(r.routeVersionId, 'loadingRequest.routeVersionId', findings, false, VanLoadingErrorCode.UnknownRoute);
  const terrId = checkStrictId(r.territoryId, 'loadingRequest.territoryId', findings, false, VanLoadingErrorCode.UnknownRoute);

  checkVehicleAndRouteContext(whId, vehId, routeId, terrId, ctx, findings);

  if (!isPlainRecord(r.loadingWindow)) {
    addFinding(findings, VanLoadingErrorCode.InvalidLoadingWindow, 'loadingRequest.loadingWindow', 'loadingWindow must be a plain object.');
  } else {
    const startUtc = checkIsoUtc(r.loadingWindow.startUtc, 'loadingRequest.loadingWindow.startUtc', findings);
    const endUtc = checkIsoUtc(r.loadingWindow.endUtc, 'loadingRequest.loadingWindow.endUtc', findings);
    if (startUtc !== null && endUtc !== null && compareIsoUtc(startUtc, endUtc) >= 0) {
      addFinding(findings, VanLoadingErrorCode.InvalidLoadingWindow, 'loadingRequest.loadingWindow.endUtc', 'loadingWindow endUtc must be strictly after startUtc.');
    }
  }

  const lineRes = validateVanLoadingLines(r.lines, ctx, 'loadingRequest.lines');
  if (!lineRes.ok) findings.push(...lineRes.findings);
  else checkCapacityAgainstVehicle(lineRes.value, ctx, findings);

  const statusOk = checkEnumValue(r.status, LOADING_STATUSES, 'loadingRequest.status', findings, VanLoadingErrorCode.InvalidStatus, 'loading status');
  checkText(r.statusReason, 'loadingRequest.statusReason', findings, { nullable: true, minLen: 3, maxLen: MAX_LOADING_REASON_LENGTH });
  checkStrictId(r.approvalRefId, 'loadingRequest.approvalRefId', findings, true);
  checkStrictId(r.requestedByActorId, 'loadingRequest.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'loadingRequest.requestedByActorKind', findings);
  checkStrictId(r.approvedByActorId, 'loadingRequest.approvedByActorId', findings, true);
  checkStrictId(r.verifiedByActorId, 'loadingRequest.verifiedByActorId', findings, true);

  checkEvidenceArray(r.evidenceRefs, 'loadingRequest.evidenceRefs', ctx.expectedTenantId, findings);
  if (r.warehouseExecutionRef !== null) {
    checkWarehouseExecutionRef(r.warehouseExecutionRef, 'loadingRequest.warehouseExecutionRef', ctx.expectedTenantId, whId, findings);
  }

  if (statusOk && (r.status === 'VERIFIED' || r.status === 'READY_FOR_DISPATCH') && lineRes.ok) {
    for (let i = 0; i < lineRes.value.length; i += 1) {
      const ln = lineRes.value[i];
      if (ln.batchVerificationStatus === 'unverified' || ln.batchVerificationStatus === 'unavailable') {
        addFinding(findings, VanLoadingErrorCode.UnverifiedBatchOrExpiry, `loadingRequest.lines[${i}].batchVerificationStatus`, 'Unverified batch cannot be represented as verified.');
      }
      if (ln.expiryVerificationStatus === 'unverified' || ln.expiryVerificationStatus === 'unavailable') {
        addFinding(findings, VanLoadingErrorCode.UnverifiedBatchOrExpiry, `loadingRequest.lines[${i}].expiryVerificationStatus`, 'Unverified expiry cannot be represented as verified.');
      }
      if (ln.expiryVerificationStatus === 'expired_blocked') {
        addFinding(findings, VanLoadingErrorCode.ExpiredBatchBlocked, `loadingRequest.lines[${i}].expiryVerificationStatus`, 'Expired batch blocks verified/ready status.');
      }
    }
  }

  checkPositiveInt(r.version, 'loadingRequest.version', findings, 1);
  const created = checkIsoUtc(r.createdAtUtc, 'loadingRequest.createdAtUtc', findings);
  const updated = checkIsoUtc(r.updatedAtUtc, 'loadingRequest.updatedAtUtc', findings);
  if (created !== null && updated !== null && compareIsoUtc(created, updated) > 0) {
    addFinding(findings, VanLoadingErrorCode.InvalidChronology, 'loadingRequest.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }

  checkLiteralFlag(r.stockPosted, false, 'loadingRequest.stockPosted', findings, VanLoadingErrorCode.StockPostingForbidden, 'Loading contract cannot claim stock has been posted.');
  checkLiteralFlag(r.enablesWarehousePosting, false, 'loadingRequest.enablesWarehousePosting', findings, VanLoadingErrorCode.StockPostingForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');
  checkLiteralFlag(r.isDispatchAuthorization, false, 'loadingRequest.isDispatchAuthorization', findings, VanLoadingErrorCode.DispatchAuthorizationForbidden, 'Loading request is not a dispatch authorization.');
  checkLiteralFlag(r.providesDurableUniqueness, false, 'loadingRequest.providesDurableUniqueness', findings, VanLoadingErrorCode.NonClaimBoundaryViolation, 'Pure contract cannot claim durable uniqueness.');

  return finalize(raw as VanLoadingRequest, findings);
}

export function validateVanLoadingTask(
  raw: unknown,
  ctx: VanLoadingValidationContext,
  expectedVehicleRefId?: string | null,
): VanLoadingValidationResult<VanLoadingTask> {
  const findings: VanLoadingFinding[] = [];
  if (!scanHostileInput(raw, 'loadingTask', findings)) {
    return finalize(raw as VanLoadingTask, findings);
  }
  const t = raw as Record<string, unknown>;
  checkContractVersion(t, 'loadingTask', findings);
  checkStrictId(t.taskId, 'loadingTask.taskId', findings);
  checkStrictId(t.loadRequestId, 'loadingTask.loadRequestId', findings);
  checkTenantId(t.tenantId, ctx.expectedTenantId, 'loadingTask.tenantId', findings);
  checkWarehouseExecutionRef(t.warehouseExecutionRef, 'loadingTask.warehouseExecutionRef', ctx.expectedTenantId, null, findings);

  if (t.assignedOperator !== null) {
    checkOperatorRef(t.assignedOperator, 'loadingTask.assignedOperator', ctx.expectedTenantId, expectedVehicleRefId ?? null, findings);
  }

  const statusOk = checkEnumValue(t.status, LOADING_STATUSES, 'loadingTask.status', findings, VanLoadingErrorCode.InvalidStatus, 'task status');
  checkEvidenceArray(t.plannedEvidenceRefs, 'loadingTask.plannedEvidenceRefs', ctx.expectedTenantId, findings);
  checkEvidenceArray(t.actualEvidenceRefs, 'loadingTask.actualEvidenceRefs', ctx.expectedTenantId, findings);
  if (typeof t.hasCompletedPhysicalEvidence !== 'boolean') {
    addFinding(findings, VanLoadingErrorCode.MalformedInput, 'loadingTask.hasCompletedPhysicalEvidence', 'Expected boolean.');
  }
  const cancelReason = checkText(t.cancellationReason, 'loadingTask.cancellationReason', findings, {
    nullable: true,
    minLen: 3,
    maxLen: MAX_LOADING_REASON_LENGTH,
  });
  if (statusOk && t.status === 'CANCELLED') {
    if (cancelReason === null) {
      addFinding(findings, VanLoadingErrorCode.InvalidCancellation, 'loadingTask.cancellationReason', 'Cancelled task requires cancellationReason.');
    }
    if (t.hasCompletedPhysicalEvidence === true || (Array.isArray(t.actualEvidenceRefs) && t.actualEvidenceRefs.length > 0)) {
      addFinding(findings, VanLoadingErrorCode.InvalidCancellation, 'loadingTask.hasCompletedPhysicalEvidence', 'Cancellation cannot rewrite or erase completed physical loading evidence.');
    }
  }

  checkPositiveInt(t.version, 'loadingTask.version', findings, 1);
  const created = checkIsoUtc(t.createdAtUtc, 'loadingTask.createdAtUtc', findings);
  const updated = checkIsoUtc(t.updatedAtUtc, 'loadingTask.updatedAtUtc', findings);
  if (created !== null && updated !== null && compareIsoUtc(created, updated) > 0) {
    addFinding(findings, VanLoadingErrorCode.InvalidChronology, 'loadingTask.updatedAtUtc', 'updatedAtUtc cannot precede createdAtUtc.');
  }
  checkLiteralFlag(t.stockPosted, false, 'loadingTask.stockPosted', findings, VanLoadingErrorCode.StockPostingForbidden, 'Loading task cannot claim stock has been posted.');
  checkLiteralFlag(t.enablesWarehousePosting, false, 'loadingTask.enablesWarehousePosting', findings, VanLoadingErrorCode.StockPostingForbidden, 'WAREHOUSE_POSTING_DISABLED remains active.');

  return finalize(raw as VanLoadingTask, findings);
}

// ---------------------------------------------------------------------------
// Dispatch Readiness Assessment (Pure Validation — NOT Dispatch Authorization)
// ---------------------------------------------------------------------------

export function assessLoadingDispatchReadiness(
  request: VanLoadingRequest,
  ctx: VanLoadingValidationContext,
): LoadingDispatchReadinessAssessment {
  const blocking: VanLoadingFinding[] = [];
  const reqRes = validateVanLoadingRequest(request, ctx);
  if (!reqRes.ok) blocking.push(...reqRes.findings);

  const routeVehicleCompatible = !blocking.some(
    (f) =>
      f.code === VanLoadingErrorCode.RouteVehicleIncompatible ||
      f.code === VanLoadingErrorCode.VehicleUnavailable ||
      f.code === VanLoadingErrorCode.UnknownVehicle ||
      f.code === VanLoadingErrorCode.UnknownRoute,
  );

  let totalReq = 0n;
  let totalLoad = 0n;
  let totalDmg = 0n;
  let totalSub = 0n;
  let hasAnyDiscrepancy = false;
  let batchAndExpiryAllVerified = true;

  const lineSummaries: VanLoadingLineDiscrepancySummary[] = [];
  for (let i = 0; i < request.lines.length; i += 1) {
    const ln = request.lines[i];
    if (typeof ln.requestedQty === 'bigint') totalReq += ln.requestedQty;
    if (typeof ln.loadedQty === 'bigint') totalLoad += ln.loadedQty;
    if (typeof ln.damagedQty === 'bigint') totalDmg += ln.damagedQty;
    if (typeof ln.substitutedQty === 'bigint') totalSub += ln.substitutedQty;

    const variance =
      typeof ln.loadedQty === 'bigint' && typeof ln.requestedQty === 'bigint'
        ? ln.loadedQty - ln.requestedQty
        : 0n;
    if (ln.discrepancyKind !== 'none' || variance !== 0n || ln.damagedQty > 0n || ln.substitutedQty > 0n) {
      hasAnyDiscrepancy = true;
    }

    const batchVerified =
      ln.batchVerificationStatus === 'not_applicable' ||
      ln.batchVerificationStatus === 'verified_ref';
    const expiryVerified =
      ln.expiryVerificationStatus === 'not_applicable' ||
      ln.expiryVerificationStatus === 'verified_ref';

    if (!batchVerified) {
      batchAndExpiryAllVerified = false;
      blocking.push({
        code: VanLoadingErrorCode.UnverifiedBatchOrExpiry,
        path: `lines[${i}].batchVerificationStatus`,
        message: `Batch verification state "${ln.batchVerificationStatus}" blocks dispatch readiness.`,
      });
    }
    if (!expiryVerified) {
      batchAndExpiryAllVerified = false;
      blocking.push({
        code:
          ln.expiryVerificationStatus === 'expired_blocked'
            ? VanLoadingErrorCode.ExpiredBatchBlocked
            : VanLoadingErrorCode.UnverifiedBatchOrExpiry,
        path: `lines[${i}].expiryVerificationStatus`,
        message: `Expiry verification state "${ln.expiryVerificationStatus}" blocks dispatch readiness.`,
      });
    }

    lineSummaries.push({
      loadLineId: ln.loadLineId,
      productId: ln.productId,
      unitId: ln.unitId,
      batchId: ln.batchId,
      requestedQty: ln.requestedQty,
      loadedQty: ln.loadedQty,
      varianceQty: asScaled(variance),
      damagedQty: ln.damagedQty,
      substitutedQty: ln.substitutedQty,
      discrepancyKind: ln.discrepancyKind,
      batchVerified,
      expiryVerified,
    });
  }

  if (hasAnyDiscrepancy) {
    blocking.push({
      code: VanLoadingErrorCode.UnresolvedDiscrepancy,
      path: 'lines',
      message: 'Unresolved loading discrepancies block dispatch readiness.',
    });
  }

  if (request.status !== 'VERIFIED' && request.status !== 'READY_FOR_DISPATCH') {
    blocking.push({
      code: VanLoadingErrorCode.IncompleteVerification,
      path: 'status',
      message: `Dispatch readiness requires status VERIFIED or READY_FOR_DISPATCH (got "${request.status}").`,
    });
  }
  if (request.verifiedByActorId === null) {
    blocking.push({
      code: VanLoadingErrorCode.IncompleteVerification,
      path: 'verifiedByActorId',
      message: 'Dispatch readiness requires verifiedByActorId.',
    });
  }
  if (request.warehouseExecutionRef === null) {
    blocking.push({
      code: VanLoadingErrorCode.MissingEvidence,
      path: 'warehouseExecutionRef',
      message: 'Dispatch readiness requires a P7 warehouseExecutionRef.',
    });
  }
  if (!request.evidenceRefs.some((e) => e.phase === 'actual' || e.phase === 'verification')) {
    blocking.push({
      code: VanLoadingErrorCode.MissingEvidence,
      path: 'evidenceRefs',
      message: 'Dispatch readiness requires actual or verification loading evidence.',
    });
  }
  if (!ctx.vehicle) {
    blocking.push({
      code: VanLoadingErrorCode.UnknownVehicle,
      path: 'context.vehicle',
      message: 'Vehicle capacity validation requires vehicle registry context.',
    });
  }

  const capFindings: VanLoadingFinding[] = [];
  const capacityChecks = checkCapacityAgainstVehicle(request.lines, ctx, capFindings);
  for (const cf of capFindings) {
    if (!blocking.some((b) => b.code === cf.code && b.path === cf.path)) {
      blocking.push(cf);
    }
  }

  return Object.freeze({
    loadRequestId: request.loadRequestId,
    tenantId: request.tenantId,
    isReadyForDispatch: blocking.length === 0,
    totalRequestedQty: asScaled(totalReq),
    totalLoadedQty: asScaled(totalLoad),
    totalDamagedQty: asScaled(totalDmg),
    totalSubstitutedQty: asScaled(totalSub),
    totalVarianceQty: asScaled(totalLoad - totalReq),
    hasAnyDiscrepancy,
    batchAndExpiryAllVerified,
    routeVehicleCompatible,
    lineSummaries: Object.freeze(lineSummaries),
    capacityChecks: Object.freeze(capacityChecks),
    blockingReasons: Object.freeze(blocking),
    isDispatchAuthorization: false,
    stockPosted: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateTransitionVanLoadingRequest(
  raw: unknown,
  current: VanLoadingRequest,
  ctx: VanLoadingValidationContext,
): VanLoadingValidationResult<TransitionVanLoadingRequest> {
  const findings: VanLoadingFinding[] = [];
  if (!scanHostileInput(raw, 'transitionLoading', findings)) {
    return finalize(raw as TransitionVanLoadingRequest, findings);
  }
  checkRequiredAuthorities(ctx, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'transitionLoading', findings);
  checkIdempotencyFields(r, 'transitionLoading', ctx, findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'transitionLoading.tenantId', findings);
  if (r.loadRequestId !== current.loadRequestId) {
    addFinding(findings, VanLoadingErrorCode.ImmutableFieldViolation, 'transitionLoading.loadRequestId', 'loadRequestId mismatch.');
  }
  const expVer = checkPositiveInt(r.expectedVersion, 'transitionLoading.expectedVersion', findings, 1);
  if (expVer !== null && expVer !== current.version) {
    addFinding(findings, VanLoadingErrorCode.InvalidVersion, 'transitionLoading.expectedVersion', `Stale version: expected ${current.version}.`);
  }
  const actorId = checkStrictId(r.requestedByActorId, 'transitionLoading.requestedByActorId', findings);
  checkNonAiActorKind(r.requestedByActorKind, 'transitionLoading.requestedByActorKind', findings);
  const catOk = checkEnumValue(r.requestedByActorCategory, ACTOR_CATEGORIES, 'transitionLoading.requestedByActorCategory', findings, VanLoadingErrorCode.UnauthorizedActorCategory, 'actor category');
  checkIsoUtc(r.requestedAtUtc, 'transitionLoading.requestedAtUtc', findings);
  const approvalRef = checkStrictId(r.approvalRefId, 'transitionLoading.approvalRefId', findings, true);
  checkEvidenceArray(r.evidenceRefs, 'transitionLoading.evidenceRefs', ctx.expectedTenantId, findings);

  if (VAN_LOADING_TERMINAL_STATUSES.has(current.status)) {
    addFinding(findings, VanLoadingErrorCode.TerminalStateLocked, 'current.status', `Status "${current.status}" is terminal and locked.`);
    return finalize(raw as TransitionVanLoadingRequest, findings);
  }

  const targetOk = checkEnumValue(r.targetStatus, LOADING_STATUSES, 'transitionLoading.targetStatus', findings, VanLoadingErrorCode.InvalidStatus, 'targetStatus');
  if (!targetOk) return finalize(raw as TransitionVanLoadingRequest, findings);

  if (r.targetStatus === 'CANCELLED' && POST_LOADING_NON_CANCELLABLE_STATUSES.has(current.status)) {
    addFinding(findings, VanLoadingErrorCode.InvalidCancellation, 'transitionLoading.targetStatus', `Cannot cancel from "${current.status}" after loading completed.`);
    return finalize(raw as TransitionVanLoadingRequest, findings);
  }

  const rule: LoadingTransitionRuleSpec | undefined = VAN_LOADING_TRANSITION_RULES.find(
    (x) => x.fromStatus === current.status && x.toStatus === r.targetStatus,
  );
  if (!rule) {
    addFinding(
      findings,
      r.targetStatus === 'CANCELLED' ? VanLoadingErrorCode.InvalidCancellation : VanLoadingErrorCode.InvalidTransition,
      'transitionLoading.targetStatus',
      `Transition "${current.status}" -> "${r.targetStatus}" is not permitted.`,
    );
    return finalize(raw as TransitionVanLoadingRequest, findings);
  }

  if (catOk && !rule.authorizedActorCategories.includes(r.requestedByActorCategory as LoadingActorCategory)) {
    addFinding(
      findings,
      VanLoadingErrorCode.UnauthorizedActorCategory,
      'transitionLoading.requestedByActorCategory',
      `Actor category "${r.requestedByActorCategory}" cannot transition "${current.status}" -> "${r.targetStatus}".`,
    );
  }

  if (rule.requiresSodWithActor && actorId !== null && actorId === current.requestedByActorId) {
    addFinding(findings, VanLoadingErrorCode.SodViolation, 'transitionLoading.requestedByActorId', 'Separation of duties violated: actor cannot approve/verify/cancel own loading request.');
  }

  const reason = checkText(r.reason, 'transitionLoading.reason', findings, {
    nullable: true,
    minLen: 3,
    maxLen: MAX_LOADING_REASON_LENGTH,
  });
  if (rule.requiresReason && reason === null) {
    addFinding(
      findings,
      r.targetStatus === 'CANCELLED' ? VanLoadingErrorCode.InvalidCancellation : VanLoadingErrorCode.MissingEvidence,
      'transitionLoading.reason',
      `Transition to "${r.targetStatus}" requires a reason.`,
    );
  }
  if (rule.requiresApprovalRef && approvalRef === null) {
    addFinding(findings, VanLoadingErrorCode.MissingEvidence, 'transitionLoading.approvalRefId', `Transition to "${r.targetStatus}" requires an approvalRefId.`);
  }

  // Cancellation cannot rewrite completed physical evidence
  if (r.targetStatus === 'CANCELLED') {
    const hasTaskEvidence =
      ctx.task !== undefined &&
      (ctx.task.hasCompletedPhysicalEvidence || ctx.task.actualEvidenceRefs.length > 0);
    const hasLoadedQty = current.lines.some((ln) => ln.loadedQty > 0n);
    if (hasTaskEvidence || hasLoadedQty) {
      addFinding(
        findings,
        VanLoadingErrorCode.InvalidCancellation,
        'transitionLoading.targetStatus',
        'Cancellation cannot rewrite completed physical loading evidence.',
      );
    }
  }

  // Check updatedLines for silent substitution of requestedQty or immutable line identity
  let effectiveLines = current.lines;
  if (r.updatedLines !== null) {
    const updRes = validateVanLoadingLines(r.updatedLines, ctx, 'transitionLoading.updatedLines');
    if (!updRes.ok) {
      findings.push(...updRes.findings);
    } else {
      const priorById = new Map<VanLoadLineId, VanLoadingLine>();
      for (const pl of current.lines) priorById.set(pl.loadLineId, pl);
      for (let i = 0; i < updRes.value.length; i += 1) {
        const ul = updRes.value[i];
        const prev = priorById.get(ul.loadLineId);
        if (!prev) {
          addFinding(findings, VanLoadingErrorCode.ImmutableFieldViolation, `transitionLoading.updatedLines[${i}].loadLineId`, 'Cannot inject new line during loading transition.');
          continue;
        }
        if (ul.requestedQty !== prev.requestedQty) {
          addFinding(findings, VanLoadingErrorCode.SilentQuantitySubstitution, `transitionLoading.updatedLines[${i}].requestedQty`, 'requestedQty cannot be silently substituted to match loadedQty.');
        }
        if (ul.productId !== prev.productId || ul.unitId !== prev.unitId || ul.batchId !== prev.batchId) {
          addFinding(findings, VanLoadingErrorCode.ImmutableFieldViolation, `transitionLoading.updatedLines[${i}]`, 'Line productId, unitId, and batchId are immutable during transition.');
        }
      }
      if (updRes.value.length !== current.lines.length) {
        addFinding(findings, VanLoadingErrorCode.ImmutableFieldViolation, 'transitionLoading.updatedLines', 'Loading line count cannot shrink or grow during transition.');
      }
      effectiveLines = updRes.value;
    }
  }

  if (rule.requiresCompleteVerification) {
    const nextRequest: VanLoadingRequest = {
      ...current,
      lines: effectiveLines,
      status: r.targetStatus === 'READY_FOR_DISPATCH' ? 'READY_FOR_DISPATCH' : 'VERIFIED',
      verifiedByActorId: current.verifiedByActorId ?? (actorId as VanLoadingRequest['verifiedByActorId']),
      evidenceRefs: Array.isArray(r.evidenceRefs) && r.evidenceRefs.length > 0
        ? (r.evidenceRefs as VanLoadingRequest['evidenceRefs'])
        : current.evidenceRefs,
    };
    const readiness = assessLoadingDispatchReadiness(nextRequest, ctx);
    if (!readiness.isReadyForDispatch) {
      for (const bf of readiness.blockingReasons) {
        addFinding(findings, bf.code, bf.path, bf.message);
      }
    }
  }

  return finalize(raw as TransitionVanLoadingRequest, findings);
}
