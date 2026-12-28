/**
 * DISTROVA — P6.12: Order Fulfilment, Picking & Stock Allocation Foundation.
 *
 * Module Version: `p6.12.v1`
 *
 * CRITICAL AUTHORITY & INFRASTRUCTURE BOUNDARY (VERIFIED):
 * - Pure deterministic fulfilment eligibility, FEFO batch allocation planning,
 *   picking-list generation, reservation-reference verification, readiness
 *   evaluation, snapshot integrity verification, and a strictly fail-closed
 *   execution boundary.
 * - Reuses P3.4 (`BatchLifecycleStatus`, `ExpiryBoundaryPolicy`,
 *   `ExpiryClassification`, `compareIsoDateOnly`, `deriveExpiryClassification`,
 *   `validateBatchIdentifierStrict`, `validateIsoDateOnly`), P3.5
 *   (`ReservationStatus`, `TERMINAL_RESERVATION_STATUSES`), P6.02
 *   (`P6_OWNER_DECISION_REGISTER`, `SALES_ORDER_TRANSITIONS`,
 *   `SALES_PROVISIONAL_PERMISSIONS`), and P6.07 (`TransactionalUnitOfWork`,
 *   `createCanonicalLockKey`, `sortAndDedupeCanonicalLocks`).
 * - Planned allocation is NEVER a posted stock movement and NEVER consumes a
 *   P3.5 reservation. Stock ledger authority stays strictly in P3.3.
 * - Live PostgreSQL ACID (`RC-DB-01`, `P2.4`), shared P3.3/P3.5 transactions
 *   (`P3_5_HIGH_01_UNRESOLVED`), warehouse posting (`WAREHOUSE_POSTING_DISABLED`),
 *   and owner decisions (`P6-OD-01`, `P6-OD-06`, `P6-OD-09`) remain unresolved.
 * - Therefore `SalesOrderFulfilmentCoordinator.executeFulfilmentPlan` ALWAYS
 *   fails closed before any mutation.
 */

import {
  BatchLifecycleStatus,
  compareIsoDateOnly,
  deriveExpiryClassification,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from '../../src/shared/batchInventory.ts';
import type { ProductId } from '../../src/shared/catalogue.ts';
import type { UnitId } from '../../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../../src/shared/constants.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../../src/shared/inventory.ts';
import {
  ReservationStatus,
  TERMINAL_RESERVATION_STATUSES,
  type ReservationId,
} from '../../src/shared/inventoryReservation.ts';
import type { CustomerLifecycleStatus } from '../../src/shared/relationshipLifecycleArchitectureContracts.ts';
import type { PartyLifecycleStatus } from '../../src/shared/partyIdentityContracts.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  SALES_ORDER_TRANSITIONS,
  SALES_PROVISIONAL_PERMISSIONS,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOrderStatus,
} from '../../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../../src/shared/warehouse.ts';
import {
  createCanonicalLockKey,
  sortAndDedupeCanonicalLocks,
  type CanonicalLockKey,
  type TransactionalUnitOfWork,
  type UnitOfWorkAtomicityClaim,
  type UnitOfWorkDriverKind,
} from '../db/unitOfWork.ts';

export const ORDER_FULFILMENT_VERSION = 'p6.12.v1' as const;
export const FULFILMENT_INTEGRITY_ALGORITHM = 'canonical-json-fnv1a64x2' as const;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ID_LENGTH = 128;
const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_NODES = 25_000;

export type FulfilmentPlanningStatus =
  | 'FULL_ALLOCATION_PLANNED'
  | 'PARTIAL_ALLOCATION_PLANNED'
  | 'NOT_READY_SHORTAGE_OR_BLOCKED'
  | 'REJECTED';

export type FulfilmentReasonCode =
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'TENANT_MISMATCH'
  | 'AI_ACTOR_FORBIDDEN'
  | 'PERMISSION_DENIED'
  | 'WAREHOUSE_ACCESS_DENIED'
  | 'INVALID_INPUT'
  | 'UNSAFE_OBJECT_STRUCTURE'
  | 'ORDER_NOT_ELIGIBLE'
  | 'CUSTOMER_NOT_ELIGIBLE'
  | 'DUPLICATE_ORDER_LINE'
  | 'DUPLICATE_BATCH_INPUT'
  | 'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN'
  | 'PRODUCT_OR_UNIT_MISMATCH'
  | 'INVALID_LINE_QUANTITY'
  | 'RESERVATION_MISSING'
  | 'RESERVATION_SCOPE_MISMATCH'
  | 'RESERVATION_TERMINAL_OR_EXPIRED'
  | 'RESERVATION_EXCEEDS_ORDER_LINE'
  | 'INVENTORY_PROJECTION_INCOMPLETE'
  | 'INVENTORY_SNAPSHOT_STALE'
  | 'EXPIRY_POLICY_REQUIRED'
  | 'MISSING_EXPIRY_EVIDENCE'
  | 'BATCH_LIFECYCLE_EXCLUDED'
  | 'BATCH_EXPIRED_EXCLUDED'
  | 'BATCH_NEAR_EXPIRY_EXCLUDED'
  | 'BATCH_NEAR_EXPIRY_HELD_FOR_REVIEW'
  | 'SHORTAGE_PARTIAL_ALLOCATION'
  | 'SHORTAGE_ZERO_ALLOCATION'
  | 'PARTIAL_ALLOCATION_DISALLOWED'
  | 'SNAPSHOT_VERSION_UNSUPPORTED'
  | 'SNAPSHOT_INTEGRITY_MISMATCH'
  | 'SNAPSHOT_RECOMPUTATION_MISMATCH'
  | 'SNAPSHOT_NOT_IMMUTABLE'
  | 'NO_AUTHORITATIVE_DATABASE'
  | 'SHARED_TX_PARTICIPATION_UNAVAILABLE'
  | 'POLICY_GATE_UNRESOLVED'
  | 'WAREHOUSE_POSTING_DISABLED';

export interface FulfilmentDiagnostic {
  readonly code: FulfilmentReasonCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly path: string;
  readonly message: string;
}

export interface FulfilmentOrderLineInput {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly orderedQty: bigint;
  readonly alreadyDispatchedQty: bigint;
  readonly cancelledQty: bigint;
  readonly reservationId: ReservationId | null;
}

export interface FulfilmentReservationEvidenceInput {
  readonly reservationId: ReservationId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly status: ReservationStatus;
  readonly version: number;
  readonly remainingQty: bigint;
  readonly expiresAtIso: string | null;
}

export interface FulfilmentBatchStockInput {
  readonly batchId: BatchId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly lifecycleStatus: BatchLifecycleStatus;
  /** Authoritative ISO date-only YYYY-MM-DD or null when unknown/non-expiring. Never invented. */
  readonly expiryDate: string | null;
  readonly lotReference: string | null;
  /** Available quantity already verified against authoritative inventory snapshot. */
  readonly availableQty: bigint;
}

export interface FulfilmentInventorySnapshotInput {
  readonly snapshotId: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly capturedAtIso: string;
  readonly isProjectionComplete: boolean;
  readonly batches: readonly FulfilmentBatchStockInput[];
}

export interface FulfilmentExpiryPolicyInput {
  readonly businessDate: string;
  readonly boundaryPolicy: ExpiryBoundaryPolicy;
  readonly nearExpiryThresholdDays: number | null;
  /** Explicit caller policy: true = allow, false = exclude, null = hold for review. */
  readonly allowNearExpiryAllocation: boolean | null;
  /** If true, batches with expiryDate === null are excluded rather than ranked last. */
  readonly requireExpiryDate: boolean;
}

export interface FulfilmentPlanningRequest {
  readonly planId: string;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly orderVersion: number;
  readonly orderStatus: SalesOrderStatus;
  readonly partyLifecycleStatus: PartyLifecycleStatus;
  readonly customerLifecycleStatus: CustomerLifecycleStatus;
  readonly fulfilmentWarehouseId: WarehouseId;
  readonly evaluatedAtIso: string;
  readonly maxInventoryAgeSeconds: number;
  readonly allowPartialAllocation: boolean;
  readonly expiryPolicy: FulfilmentExpiryPolicyInput | null;
  readonly lines: readonly FulfilmentOrderLineInput[];
  readonly reservations: readonly FulfilmentReservationEvidenceInput[];
  readonly inventorySnapshot: FulfilmentInventorySnapshotInput;
}

export interface PickAllocationLeg {
  readonly pickSequence: number;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly reservationId: ReservationId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly lotReference: string | null;
  readonly expiryDate: string | null;
  readonly expiryClassification: ExpiryClassification;
  readonly pickQty: bigint;
  readonly lotTraceStatus: 'verified_expiry' | 'verified_no_expiry_date';
}

export interface LineAllocationPlan {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId;
  readonly reservationId: ReservationId | null;
  readonly orderedQty: bigint;
  readonly alreadyDispatchedQty: bigint;
  readonly cancelledQty: bigint;
  readonly remainingOrderQty: bigint;
  readonly reservationRemainingQty: bigint;
  readonly plannedAllocatedQty: bigint;
  readonly shortageQty: bigint;
  readonly status: 'FULLY_ALLOCATED' | 'PARTIALLY_ALLOCATED' | 'UNALLOCATED';
  readonly exceptionCodes: readonly FulfilmentReasonCode[];
}

export interface SerializedPickAllocationLeg {
  readonly pickSequence: number;
  readonly salesOrderLineId: string;
  readonly reservationId: string;
  readonly warehouseId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string;
  readonly lotReference: string | null;
  readonly expiryDate: string | null;
  readonly expiryClassification: ExpiryClassification;
  readonly pickQtyScaled: string;
  readonly lotTraceStatus: 'verified_expiry' | 'verified_no_expiry_date';
}

export interface SerializedLineAllocationPlan {
  readonly salesOrderLineId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string;
  readonly reservationId: string | null;
  readonly orderedQtyScaled: string;
  readonly alreadyDispatchedQtyScaled: string;
  readonly cancelledQtyScaled: string;
  readonly remainingOrderQtyScaled: string;
  readonly reservationRemainingQtyScaled: string;
  readonly plannedAllocatedQtyScaled: string;
  readonly shortageQtyScaled: string;
  readonly status: 'FULLY_ALLOCATED' | 'PARTIALLY_ALLOCATED' | 'UNALLOCATED';
  readonly exceptionCodes: readonly FulfilmentReasonCode[];
}

export interface ImmutableFulfilmentPlanSnapshot {
  readonly version: typeof ORDER_FULFILMENT_VERSION;
  readonly integrityAlgorithm: typeof FULFILMENT_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly planId: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly isImmutable: true;
  readonly isStockMovementPosted: false;
  readonly isReservationConsumed: false;
  readonly isWarehousePostingEnabled: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly concurrencyGuaranteed: false;
  readonly status: FulfilmentPlanningStatus;
  readonly header: {
    readonly tenantId: string;
    readonly salesOrderId: string;
    readonly orderVersion: number;
    readonly orderStatus: SalesOrderStatus;
    readonly fulfilmentWarehouseId: string;
    readonly inventorySnapshotId: string;
    readonly inventoryCapturedAtIso: string;
    readonly evaluatedAtIso: string;
    readonly allowPartialAllocation: boolean;
  };
  readonly linePlans: readonly SerializedLineAllocationPlan[];
  readonly pickingList: readonly SerializedPickAllocationLeg[];
  readonly totals: {
    readonly totalRemainingOrderQtyScaled: string;
    readonly totalPlannedAllocatedQtyScaled: string;
    readonly totalShortageQtyScaled: string;
    readonly totalPickLegs: number;
  };
  readonly unmetPrerequisites: readonly string[];
}

export interface FulfilmentPlanningResult {
  readonly ok: boolean;
  readonly status: FulfilmentPlanningStatus;
  readonly isFulfilmentExecutionReady: false;
  readonly isStockMovementPosted: false;
  readonly isReservationConsumed: false;
  readonly isWarehousePostingEnabled: false;
  readonly isPolicyRatified: false;
  readonly isProductionAuthorized: false;
  readonly concurrencyGuaranteed: false;
  readonly snapshot: ImmutableFulfilmentPlanSnapshot | null;
  readonly linePlans: readonly LineAllocationPlan[];
  readonly pickingList: readonly PickAllocationLeg[];
  readonly unmetPrerequisites: readonly string[];
  readonly diagnostics: readonly FulfilmentDiagnostic[];
}

export interface FulfilmentSnapshotVerificationResult {
  readonly valid: boolean;
  readonly version: string | null;
  readonly diagnostics: readonly FulfilmentDiagnostic[];
}

export interface FulfilmentExecutionPorts {
  readonly stockLedger: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly reservation: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly salesOrder: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly idempotency: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
  readonly auditOutbox: { readonly supportsSharedUnitOfWorkTx?: boolean } | null;
}

export interface ExecuteFulfilmentPlanCommand {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly planSnapshot: ImmutableFulfilmentPlanSnapshot;
  readonly idempotencyKey: string;
  /** Explicitly ignored; P6-OD-01/06/09 cannot be ratified by callers. */
  readonly ownerRatificationClaim?: boolean;
}

export interface FulfilmentExecutionResult {
  readonly ok: false;
  readonly status: 'blocked_no_atomic_transaction' | 'blocked_unresolved_policy' | 'rejected';
  readonly code: FulfilmentReasonCode;
  readonly message: string;
  readonly blockedDecisionIds: readonly ('P6-OD-01' | 'P6-OD-06' | 'P6-OD-09')[];
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly realPostgresVerified: false;
  readonly isProductionSafe: false;
  readonly isWarehousePostingEnabled: false;
  readonly isStockMovementPosted: false;
  readonly isReservationConsumed: false;
  readonly mutationsPerformed: false;
  readonly canonicalLockOrder: readonly CanonicalLockKey[];
}

// ---------------------------------------------------------------------------
// Internal pure helpers
// ---------------------------------------------------------------------------

function utf16Compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidTrimmedId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw === raw.trim() &&
    raw.length <= MAX_ID_LENGTH &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function parseIsoUtcSeconds(iso: string): bigint | null {
  if (!STRICT_ISO_UTC_PATTERN.test(iso)) return null;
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

function diag(
  code: FulfilmentReasonCode,
  severity: FulfilmentDiagnostic['severity'],
  path: string,
  message: string,
): FulfilmentDiagnostic {
  return Object.freeze({ code, severity, path, message });
}

function scanHostileInput(
  value: unknown,
  path: string,
  diagnostics: FulfilmentDiagnostic[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { count: 0 },
): void {
  if (depth > MAX_SCAN_DEPTH) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Input nesting exceeds safe depth.'));
    return;
  }
  counter.count += 1;
  if (counter.count > MAX_SCAN_NODES) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Input graph exceeds safe node bound.'));
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Circular object reference rejected.'));
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc || desc.get || desc.set) {
        diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', `${path}[${i}]`, 'Sparse or accessor array rejected.'));
        return;
      }
      scanHostileInput(desc.value, `${path}[${i}]`, diagnostics, seen, depth + 1, counter);
    }
    return;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Only plain data objects and arrays are accepted.'));
    return;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) {
      diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, `Forbidden key "${String(key)}" rejected.`));
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get || desc.set) {
      diagnostics.push(diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', `${path}.${key}`, 'Accessor properties are rejected.'));
      return;
    }
    scanHostileInput(desc.value, `${path}.${key}`, diagnostics, seen, depth + 1, counter);
  }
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
  const keys = Object.keys(obj).sort(utf16Compare);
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

function rejectPlan(diagnostics: readonly FulfilmentDiagnostic[]): FulfilmentPlanningResult {
  return deepFreeze({
    ok: false,
    status: 'REJECTED',
    isFulfilmentExecutionReady: false,
    isStockMovementPosted: false,
    isReservationConsumed: false,
    isWarehousePostingEnabled: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    snapshot: null,
    linePlans: [],
    pickingList: [],
    unmetPrerequisites: ['PLANNING_INPUT_REJECTED'],
    diagnostics,
  });
}

function collectExecutionPrerequisites(): string[] {
  return [
    'P6-OD-01_UNRESOLVED',
    'P6-OD-06_UNRESOLVED',
    'P6-OD-09_UNRESOLVED',
    'RC-DB-01_NO_AUTHORITATIVE_POSTGRES',
    'P3_5_HIGH_01_DISJOINT_LEDGER_RESERVATION_TX',
    'WAREHOUSE_POSTING_DISABLED',
  ];
}

function validateAuthAndWarehouse(params: {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
}): FulfilmentDiagnostic | null {
  if (
    !params.tenantContext ||
    params.tenantContext.source !== 'auth_token' ||
    params.tenantContext.isolationMode !== 'strict_row_scoped'
  ) {
    return diag(
      'UNVERIFIED_TENANT_CONTEXT',
      'blocking',
      'tenantContext',
      'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
    );
  }
  if (params.tenantContext.tenantId !== params.targetTenantId) {
    return diag(
      'TENANT_MISMATCH',
      'blocking',
      'targetTenantId',
      'targetTenantId does not match verified TenantContext.tenantId.',
    );
  }
  if (params.principal?.actorKind === ActorKind.AiAgent) {
    return diag(
      'AI_ACTOR_FORBIDDEN',
      'blocking',
      'principal.actorKind',
      'AI actors are forbidden from fulfilment planning mutations and stock allocation execution (NO_AI).',
    );
  }
  const guard = evaluateGovernanceGuard({
    principal: params.principal,
    targetTenantId: params.targetTenantId,
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.DISPATCH_EXECUTE,
    isStateMutating: false,
  });
  if (!guard.allowed) {
    const code: FulfilmentReasonCode =
      params.principal.tenantId !== params.targetTenantId ? 'TENANT_MISMATCH' : 'PERMISSION_DENIED';
    return diag(code, 'blocking', 'principal', guard.reason);
  }
  const grant = params.warehouseAccessGrant;
  if (
    !grant ||
    grant.status !== 'explicit_allowlist' ||
    grant.source !== 'server_verified_allowlist' ||
    grant.tenantId !== params.targetTenantId ||
    !grant.allowedWarehouseIds.includes(params.warehouseId)
  ) {
    return diag(
      'WAREHOUSE_ACCESS_DENIED',
      'blocking',
      'warehouseAccessGrant',
      'Missing or non-matching server-verified WarehouseAccessGrant (MW_GAP_10).',
    );
  }
  return null;
}

/**
 * Construct canonical P6.05 lock keys for a fulfilment plan without duplicating
 * P6.07 lock-tier ranking rules.
 */
export function buildFulfilmentLockKeys(params: {
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly salesOrderId: SalesOrderId;
  readonly warehouseId: WarehouseId;
  readonly pickingList: readonly {
    readonly reservationId: string;
    readonly productId: string;
    readonly batchId: string;
  }[];
}): readonly CanonicalLockKey[] {
  const keys: CanonicalLockKey[] = [
    createCanonicalLockKey('idempotency', params.tenantId, `sales_fulfil:${params.idempotencyKey}`),
    createCanonicalLockKey('sales_order', params.tenantId, params.salesOrderId),
  ];
  for (const leg of params.pickingList) {
    keys.push(createCanonicalLockKey('reservation', params.tenantId, leg.reservationId));
    keys.push(
      createCanonicalLockKey('product', params.tenantId, `${params.warehouseId}:${leg.productId}`),
    );
    keys.push(
      createCanonicalLockKey(
        'batch',
        params.tenantId,
        `${params.warehouseId}:${leg.productId}:${leg.batchId}`,
      ),
    );
  }
  return sortAndDedupeCanonicalLocks(keys);
}

// ---------------------------------------------------------------------------
// 1. Pure Deterministic Fulfilment, FEFO Allocation & Picking Planner
// ---------------------------------------------------------------------------

/**
 * Deterministically evaluate fulfilment eligibility, verify P3.5 reservation
 * references, classify batch expiry via P3.4, sort eligible stock in FEFO order
 * (with explicit tie-breaking and missing-expiry rules), allocate without
 * exceeding verified available or reserved stock, and emit an immutable,
 * recomputation-verifiable picking list and plan snapshot.
 *
 * ZERO stock movements are posted. ZERO reservations are consumed.
 */
export function planOrderFulfilmentAndPicking(
  request: FulfilmentPlanningRequest,
): FulfilmentPlanningResult {
  const diagnostics: FulfilmentDiagnostic[] = [];
  scanHostileInput(request, 'request', diagnostics);
  if (diagnostics.length > 0) {
    return rejectPlan(diagnostics);
  }

  // 1. Auth, TenantContext, NO_AI, WarehouseAccessGrant
  const authErr = validateAuthAndWarehouse({
    principal: request.principal,
    tenantContext: request.tenantContext,
    warehouseAccessGrant: request.warehouseAccessGrant,
    targetTenantId: request.targetTenantId,
    warehouseId: request.fulfilmentWarehouseId,
  });
  if (authErr) {
    return rejectPlan([authErr]);
  }

  // 2. Basic IDs, timestamps & bounds
  if (
    !isValidTrimmedId(request.planId) ||
    !isValidTrimmedId(request.targetTenantId) ||
    !isValidTrimmedId(request.salesOrderId) ||
    !isValidTrimmedId(request.fulfilmentWarehouseId) ||
    !Number.isSafeInteger(request.orderVersion) ||
    request.orderVersion < 1 ||
    !Number.isSafeInteger(request.maxInventoryAgeSeconds) ||
    request.maxInventoryAgeSeconds < 0 ||
    typeof request.allowPartialAllocation !== 'boolean'
  ) {
    return rejectPlan([
      diag('INVALID_INPUT', 'blocking', 'request', 'Invalid plan identifiers, orderVersion, maxInventoryAgeSeconds, or allowPartialAllocation.'),
    ]);
  }

  const evalSec = parseIsoUtcSeconds(request.evaluatedAtIso);
  if (evalSec === null) {
    return rejectPlan([
      diag('INVALID_INPUT', 'blocking', 'evaluatedAtIso', 'evaluatedAtIso must be a valid strict ISO-8601 UTC timestamp.'),
    ]);
  }

  // 3. Fulfilment eligibility against P6.02 SALES_ORDER_TRANSITIONS
  const canDispatch = SALES_ORDER_TRANSITIONS.some(
    (r) => r.from === request.orderStatus && (r.to === 'partially_fulfilled' || r.to === 'fulfilled'),
  );
  if (!canDispatch) {
    return rejectPlan([
      diag(
        'ORDER_NOT_ELIGIBLE',
        'blocking',
        'orderStatus',
        `Order status "${request.orderStatus}" is not eligible for fulfilment (must be "confirmed" or "partially_fulfilled").`,
      ),
    ]);
  }
  if (request.partyLifecycleStatus !== 'active' || request.customerLifecycleStatus !== 'active') {
    return rejectPlan([
      diag(
        'CUSTOMER_NOT_ELIGIBLE',
        'blocking',
        'partyLifecycleStatus',
        `Fulfilment requires active party and customer lifecycle (party=${request.partyLifecycleStatus}, customer=${request.customerLifecycleStatus}).`,
      ),
    ]);
  }

  // 4. Inventory snapshot ownership, completeness & freshness
  const inv = request.inventorySnapshot;
  if (!inv || !isValidTrimmedId(inv.snapshotId)) {
    return rejectPlan([diag('INVENTORY_PROJECTION_INCOMPLETE', 'blocking', 'inventorySnapshot', 'Inventory snapshot is missing or malformed.')]);
  }
  if (inv.tenantId !== request.targetTenantId) {
    return rejectPlan([diag('TENANT_MISMATCH', 'blocking', 'inventorySnapshot.tenantId', 'Inventory snapshot belongs to a different tenant.')]);
  }
  if (inv.warehouseId !== request.fulfilmentWarehouseId) {
    return rejectPlan([
      diag(
        'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN',
        'blocking',
        'inventorySnapshot.warehouseId',
        'Inventory snapshot warehouse does not match order fulfilmentWarehouseId.',
      ),
    ]);
  }
  if (inv.isProjectionComplete !== true) {
    return rejectPlan([
      diag('INVENTORY_PROJECTION_INCOMPLETE', 'blocking', 'inventorySnapshot.isProjectionComplete', 'Inventory projection is incomplete (P3.4-I4).'),
    ]);
  }
  const snapSec = parseIsoUtcSeconds(inv.capturedAtIso);
  if (
    snapSec === null ||
    snapSec > evalSec ||
    evalSec - snapSec > BigInt(request.maxInventoryAgeSeconds)
  ) {
    return rejectPlan([
      diag('INVENTORY_SNAPSHOT_STALE', 'blocking', 'inventorySnapshot.capturedAtIso', 'Inventory snapshot is stale, future-dated, or has an invalid timestamp.'),
    ]);
  }

  // 5. Expiry policy validation (zero invented defaults)
  const expPol = request.expiryPolicy;
  if (expPol !== null) {
    const bdCheck = validateIsoDateOnly(expPol.businessDate, 'expiryPolicy.businessDate');
    if (
      !bdCheck.valid ||
      (expPol.boundaryPolicy !== ExpiryBoundaryPolicy.OnOrAfter &&
        expPol.boundaryPolicy !== ExpiryBoundaryPolicy.After) ||
      (expPol.nearExpiryThresholdDays !== null &&
        (!Number.isSafeInteger(expPol.nearExpiryThresholdDays) || expPol.nearExpiryThresholdDays < 0)) ||
      (expPol.allowNearExpiryAllocation !== null && typeof expPol.allowNearExpiryAllocation !== 'boolean') ||
      typeof expPol.requireExpiryDate !== 'boolean'
    ) {
      return rejectPlan([diag('EXPIRY_POLICY_REQUIRED', 'blocking', 'expiryPolicy', 'Invalid expiryPolicy configuration.')]);
    }
  }

  // 6. Validate order lines (reject duplicates, cross-tenant, cross-warehouse, invalid qty)
  if (!Array.isArray(request.lines) || request.lines.length === 0) {
    return rejectPlan([diag('INVALID_INPUT', 'blocking', 'lines', 'At least one order line is required.')]);
  }
  const seenLineIds = new Set<string>();
  const validLines: FulfilmentOrderLineInput[] = [];
  for (let i = 0; i < request.lines.length; i += 1) {
    const line = request.lines[i];
    const lp = `lines[${i}]`;
    if (
      !isValidTrimmedId(line.salesOrderLineId) ||
      !isValidTrimmedId(line.productId) ||
      !isValidTrimmedId(line.baseUnitId)
    ) {
      diagnostics.push(diag('INVALID_INPUT', 'blocking', lp, 'Line IDs must be valid non-empty strings.'));
      continue;
    }
    if (seenLineIds.has(line.salesOrderLineId)) {
      diagnostics.push(diag('DUPLICATE_ORDER_LINE', 'blocking', `${lp}.salesOrderLineId`, `Duplicate order line "${line.salesOrderLineId}".`));
      continue;
    }
    seenLineIds.add(line.salesOrderLineId);
    if (line.tenantId !== request.targetTenantId) {
      diagnostics.push(diag('TENANT_MISMATCH', 'blocking', `${lp}.tenantId`, 'Order line belongs to a different tenant.'));
      continue;
    }
    if (line.warehouseId !== request.fulfilmentWarehouseId) {
      diagnostics.push(
        diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', `${lp}.warehouseId`, 'Line warehouse does not match order fulfilmentWarehouseId.'),
      );
      continue;
    }
    if (
      typeof line.orderedQty !== 'bigint' ||
      typeof line.alreadyDispatchedQty !== 'bigint' ||
      typeof line.cancelledQty !== 'bigint' ||
      line.orderedQty <= 0n ||
      line.alreadyDispatchedQty < 0n ||
      line.cancelledQty < 0n ||
      line.orderedQty > MAX_INVENTORY_SCALED_QUANTITY ||
      line.alreadyDispatchedQty + line.cancelledQty > line.orderedQty
    ) {
      diagnostics.push(diag('INVALID_LINE_QUANTITY', 'blocking', lp, 'Invalid or inconsistent BigInt line quantities.'));
      continue;
    }
    validLines.push(line);
  }
  if (diagnostics.some((d) => d.severity === 'blocking')) {
    return rejectPlan(diagnostics);
  }

  // 7. Index & validate P3.5 reservation evidence (without consuming)
  const reservationsById = new Map<string, FulfilmentReservationEvidenceInput>();
  for (let i = 0; i < request.reservations.length; i += 1) {
    const r = request.reservations[i];
    if (!isValidTrimmedId(r.reservationId)) {
      return rejectPlan([diag('INVALID_INPUT', 'blocking', `reservations[${i}].reservationId`, 'Invalid reservationId.')]);
    }
    if (r.tenantId !== request.targetTenantId) {
      return rejectPlan([diag('TENANT_MISMATCH', 'blocking', `reservations[${i}].tenantId`, 'Reservation belongs to a different tenant.')]);
    }
    if (reservationsById.has(r.reservationId)) {
      return rejectPlan([diag('INVALID_INPUT', 'blocking', `reservations[${i}].reservationId`, `Duplicate reservation "${r.reservationId}".`)]);
    }
    reservationsById.set(r.reservationId, r);
  }

  // 8. Validate & classify batches in inventory snapshot, creating remaining-pool map
  interface EligibleBatchPool {
    readonly batchId: BatchId;
    readonly productId: ProductId;
    readonly baseUnitId: UnitId;
    readonly warehouseId: WarehouseId;
    readonly expiryDate: string | null;
    readonly lotReference: string | null;
    readonly expiryClassification: ExpiryClassification;
    remainingQty: bigint;
  }

  const seenBatchKeys = new Set<string>();
  const batchPools: EligibleBatchPool[] = [];

  for (let i = 0; i < inv.batches.length; i += 1) {
    const b = inv.batches[i];
    const bp = `inventorySnapshot.batches[${i}]`;
    const bIdCheck = validateBatchIdentifierStrict(b.batchId, `${bp}.batchId`);
    if (!bIdCheck.valid || !isValidTrimmedId(b.productId) || !isValidTrimmedId(b.baseUnitId)) {
      return rejectPlan([diag('INVALID_INPUT', 'blocking', bp, 'Batch identity fields are invalid.')]);
    }
    if (b.tenantId !== request.targetTenantId) {
      return rejectPlan([diag('TENANT_MISMATCH', 'blocking', `${bp}.tenantId`, 'Batch belongs to a different tenant.')]);
    }
    if (b.warehouseId !== request.fulfilmentWarehouseId) {
      return rejectPlan([
        diag('CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN', 'blocking', `${bp}.warehouseId`, 'Batch warehouse does not match order fulfilmentWarehouseId.'),
      ]);
    }
    const batchKey = `${b.warehouseId}:${b.productId}:${b.baseUnitId}:${b.batchId}`;
    if (seenBatchKeys.has(batchKey)) {
      return rejectPlan([diag('DUPLICATE_BATCH_INPUT', 'blocking', `${bp}.batchId`, `Duplicate batch "${b.batchId}" for SKU.`)]);
    }
    seenBatchKeys.add(batchKey);
    if (typeof b.availableQty !== 'bigint' || b.availableQty < 0n || b.availableQty > MAX_INVENTORY_SCALED_QUANTITY) {
      return rejectPlan([diag('INVALID_LINE_QUANTITY', 'blocking', `${bp}.availableQty`, 'Batch availableQty must be a non-negative bounded BigInt.')]);
    }
    if (b.expiryDate !== null) {
      const expRes = validateIsoDateOnly(b.expiryDate, `${bp}.expiryDate`);
      if (!expRes.valid) {
        return rejectPlan([diag('INVALID_INPUT', 'blocking', `${bp}.expiryDate`, expRes.message)]);
      }
    }

    if (b.lifecycleStatus !== BatchLifecycleStatus.Active) {
      diagnostics.push(
        diag('BATCH_LIFECYCLE_EXCLUDED', 'info', bp, `Batch "${b.batchId}" excluded due to status "${b.lifecycleStatus}".`),
      );
      continue;
    }

    let classification = ExpiryClassification.NoExpiry;
    if (b.expiryDate === null) {
      if (!expPol) {
        diagnostics.push(
          diag('MISSING_EXPIRY_EVIDENCE', 'warning', `${bp}.expiryDate`, `Batch "${b.batchId}" has no expiryDate evidence; ranked last by batchId.`),
        );
      } else if (expPol.requireExpiryDate) {
        diagnostics.push(
          diag('MISSING_EXPIRY_EVIDENCE', 'warning', `${bp}.expiryDate`, `Batch "${b.batchId}" excluded because expiryDate is required by policy.`),
        );
        continue;
      } else {
        diagnostics.push(
          diag('MISSING_EXPIRY_EVIDENCE', 'info', `${bp}.expiryDate`, `Batch "${b.batchId}" lacks expiryDate; ranked deterministically after expiring batches.`),
        );
      }
    } else {
      if (!expPol) {
        diagnostics.push(
          diag('EXPIRY_POLICY_REQUIRED', 'blocking', 'expiryPolicy', `Batch "${b.batchId}" carries expiryDate "${b.expiryDate}" and requires explicit expiryPolicy.`),
        );
        return rejectPlan(diagnostics);
      }
      const expCheck = deriveExpiryClassification({
        expiryDate: b.expiryDate,
        businessDate: expPol.businessDate,
        boundaryPolicy: expPol.boundaryPolicy,
        nearExpiryThresholdDays: expPol.nearExpiryThresholdDays,
      });
      if (!expCheck.valid) {
        diagnostics.push(diag('EXPIRY_POLICY_REQUIRED', 'blocking', bp, expCheck.message));
        return rejectPlan(diagnostics);
      }
      classification = expCheck.value.classification;
      if (classification === ExpiryClassification.Expired) {
        diagnostics.push(
          diag('BATCH_EXPIRED_EXCLUDED', 'info', bp, `Batch "${b.batchId}" expired on ${b.expiryDate} and is excluded.`),
        );
        continue;
      }
      if (classification === ExpiryClassification.NearExpiry) {
        if (expPol.allowNearExpiryAllocation === false) {
          diagnostics.push(
            diag('BATCH_NEAR_EXPIRY_EXCLUDED', 'info', bp, `Near-expiry batch "${b.batchId}" excluded per caller policy.`),
          );
          continue;
        }
        if (expPol.allowNearExpiryAllocation === null) {
          diagnostics.push(
            diag('BATCH_NEAR_EXPIRY_HELD_FOR_REVIEW', 'warning', bp, `Near-expiry batch "${b.batchId}" held for human review.`),
          );
          continue;
        }
      }
    }

    if (b.availableQty > 0n) {
      batchPools.push({
        batchId: b.batchId,
        productId: b.productId,
        baseUnitId: b.baseUnitId,
        warehouseId: b.warehouseId,
        expiryDate: b.expiryDate,
        lotReference: b.lotReference ?? null,
        expiryClassification: classification,
        remainingQty: b.availableQty,
      });
    }
  }

  // Deterministic FEFO sort: expiryDate ASC (dated before undated), tie-break batchId ASC (UTF-16)
  batchPools.sort((a, b) => {
    if (a.expiryDate !== null && b.expiryDate !== null) {
      const cmp = compareIsoDateOnly(a.expiryDate, b.expiryDate);
      if (cmp !== 0) return cmp;
    } else if (a.expiryDate !== null) {
      return -1;
    } else if (b.expiryDate !== null) {
      return 1;
    }
    return utf16Compare(a.batchId, b.batchId);
  });

  // Deterministic line processing order (UTF-16 salesOrderLineId ASC)
  const orderedLines = [...validLines].sort((a, b) =>
    utf16Compare(a.salesOrderLineId, b.salesOrderLineId),
  );

  const linePlans: LineAllocationPlan[] = [];
  const pickingList: PickAllocationLeg[] = [];
  const unmetPrerequisites = collectExecutionPrerequisites();

  let hasAnyShortage = false;
  let hasAnyBlockingLineError = false;
  let pickSequence = 0;

  for (const line of orderedLines) {
    const remainingOrderQty = line.orderedQty - line.alreadyDispatchedQty - line.cancelledQty;
    const exceptionCodes: FulfilmentReasonCode[] = [];

    if (remainingOrderQty === 0n) {
      linePlans.push({
        salesOrderLineId: line.salesOrderLineId,
        productId: line.productId,
        baseUnitId: line.baseUnitId,
        warehouseId: line.warehouseId,
        reservationId: line.reservationId,
        orderedQty: line.orderedQty,
        alreadyDispatchedQty: line.alreadyDispatchedQty,
        cancelledQty: line.cancelledQty,
        remainingOrderQty: 0n,
        reservationRemainingQty: 0n,
        plannedAllocatedQty: 0n,
        shortageQty: 0n,
        status: 'FULLY_ALLOCATED',
        exceptionCodes: [],
      });
      continue;
    }

    // Validate P3.5 reservation reference for this line
    let resRemaining = 0n;
    const resRef = line.reservationId ? reservationsById.get(line.reservationId) ?? null : null;
    if (!line.reservationId || !resRef) {
      exceptionCodes.push('RESERVATION_MISSING');
      diagnostics.push(
        diag('RESERVATION_MISSING', 'blocking', `line:${line.salesOrderLineId}`, 'Active P3.5 reservation reference is missing.'),
      );
      hasAnyBlockingLineError = true;
    } else if (
      resRef.tenantId !== request.targetTenantId ||
      resRef.warehouseId !== line.warehouseId ||
      resRef.salesOrderId !== request.salesOrderId ||
      resRef.salesOrderLineId !== line.salesOrderLineId
    ) {
      exceptionCodes.push('RESERVATION_SCOPE_MISMATCH');
      diagnostics.push(
        diag('RESERVATION_SCOPE_MISMATCH', 'blocking', `line:${line.salesOrderLineId}`, 'Reservation does not match order line tenant/warehouse/order scope.'),
      );
      hasAnyBlockingLineError = true;
    } else if (resRef.productId !== line.productId || resRef.baseUnitId !== line.baseUnitId) {
      exceptionCodes.push('PRODUCT_OR_UNIT_MISMATCH');
      diagnostics.push(
        diag('PRODUCT_OR_UNIT_MISMATCH', 'blocking', `line:${line.salesOrderLineId}`, 'Reservation productId/baseUnitId does not match order line.'),
      );
      hasAnyBlockingLineError = true;
    } else {
      const expSec = resRef.expiresAtIso !== null ? parseIsoUtcSeconds(resRef.expiresAtIso) : null;
      const isExpiredByTime = resRef.expiresAtIso !== null && (expSec === null || evalSec >= expSec);
      if (TERMINAL_RESERVATION_STATUSES.has(resRef.status) || isExpiredByTime) {
        exceptionCodes.push('RESERVATION_TERMINAL_OR_EXPIRED');
        diagnostics.push(
          diag('RESERVATION_TERMINAL_OR_EXPIRED', 'blocking', `line:${line.salesOrderLineId}`, `Reservation "${resRef.reservationId}" is terminal or expired (status="${resRef.status}").`),
        );
        hasAnyBlockingLineError = true;
      } else if (typeof resRef.remainingQty !== 'bigint' || resRef.remainingQty < 0n) {
        exceptionCodes.push('INVALID_LINE_QUANTITY');
        diagnostics.push(
          diag('INVALID_LINE_QUANTITY', 'blocking', `line:${line.salesOrderLineId}`, 'Reservation remainingQty must be a non-negative BigInt.'),
        );
        hasAnyBlockingLineError = true;
      } else if (resRef.remainingQty > remainingOrderQty) {
        exceptionCodes.push('RESERVATION_EXCEEDS_ORDER_LINE');
        diagnostics.push(
          diag('RESERVATION_EXCEEDS_ORDER_LINE', 'blocking', `line:${line.salesOrderLineId}`, 'Reservation remainingQty exceeds remaining order line quantity.'),
        );
        hasAnyBlockingLineError = true;
      } else {
        resRemaining = resRef.remainingQty;
      }
    }

    // Never allocate more than min(remainingOrderQty, verified reservation remainingQty, eligible batch pool)
    const maxAllocForLine = resRemaining < remainingOrderQty ? resRemaining : remainingOrderQty;
    let stillNeeded = maxAllocForLine;
    let allocated = 0n;

    if (stillNeeded > 0n && !exceptionCodes.includes('RESERVATION_MISSING') && !exceptionCodes.includes('RESERVATION_SCOPE_MISMATCH') && !exceptionCodes.includes('PRODUCT_OR_UNIT_MISMATCH') && !exceptionCodes.includes('RESERVATION_TERMINAL_OR_EXPIRED')) {
      for (const pool of batchPools) {
        if (stillNeeded === 0n) break;
        if (
          pool.remainingQty <= 0n ||
          pool.warehouseId !== line.warehouseId ||
          pool.productId !== line.productId ||
          pool.baseUnitId !== line.baseUnitId
        ) {
          continue;
        }
        const take = pool.remainingQty < stillNeeded ? pool.remainingQty : stillNeeded;
        pool.remainingQty -= take;
        stillNeeded -= take;
        allocated += take;
        pickSequence += 1;
        pickingList.push({
          pickSequence,
          salesOrderLineId: line.salesOrderLineId,
          reservationId: line.reservationId!,
          warehouseId: pool.warehouseId,
          productId: pool.productId,
          baseUnitId: pool.baseUnitId,
          batchId: pool.batchId,
          lotReference: pool.lotReference,
          expiryDate: pool.expiryDate,
          expiryClassification: pool.expiryClassification,
          pickQty: take,
          lotTraceStatus: pool.expiryDate !== null ? 'verified_expiry' : 'verified_no_expiry_date',
        });
      }
    }

    const shortageQty = remainingOrderQty - allocated;
    let lineStatus: LineAllocationPlan['status'] = 'FULLY_ALLOCATED';
    if (shortageQty > 0n) {
      hasAnyShortage = true;
      if (allocated === 0n) {
        lineStatus = 'UNALLOCATED';
        exceptionCodes.push('SHORTAGE_ZERO_ALLOCATION');
      } else {
        lineStatus = 'PARTIALLY_ALLOCATED';
        exceptionCodes.push('SHORTAGE_PARTIAL_ALLOCATION');
      }
      if (!request.allowPartialAllocation) {
        exceptionCodes.push('PARTIAL_ALLOCATION_DISALLOWED');
        diagnostics.push(
          diag('PARTIAL_ALLOCATION_DISALLOWED', 'blocking', `line:${line.salesOrderLineId}`, `Line has shortage of ${shortageQty.toString()} scaled units and partial allocation is disallowed.`),
        );
      } else {
        diagnostics.push(
          diag(
            allocated === 0n ? 'SHORTAGE_ZERO_ALLOCATION' : 'SHORTAGE_PARTIAL_ALLOCATION',
            'warning',
            `line:${line.salesOrderLineId}`,
            `Line shortage of ${shortageQty.toString()} scaled units preserved without altering orderedQty.`,
          ),
        );
      }
    }

    linePlans.push({
      salesOrderLineId: line.salesOrderLineId,
      productId: line.productId,
      baseUnitId: line.baseUnitId,
      warehouseId: line.warehouseId,
      reservationId: line.reservationId,
      orderedQty: line.orderedQty,
      alreadyDispatchedQty: line.alreadyDispatchedQty,
      cancelledQty: line.cancelledQty,
      remainingOrderQty,
      reservationRemainingQty: resRemaining,
      plannedAllocatedQty: allocated,
      shortageQty,
      status: lineStatus,
      exceptionCodes,
    });
  }

  let status: FulfilmentPlanningStatus;
  if (hasAnyBlockingLineError || (hasAnyShortage && !request.allowPartialAllocation)) {
    status = 'NOT_READY_SHORTAGE_OR_BLOCKED';
    if (hasAnyShortage && !request.allowPartialAllocation) {
      unmetPrerequisites.push('PARTIAL_ALLOCATION_DISALLOWED_SHORTAGE');
    }
    if (hasAnyBlockingLineError) {
      unmetPrerequisites.push('RESERVATION_EVIDENCE_INVALID');
    }
  } else if (hasAnyShortage) {
    status = 'PARTIAL_ALLOCATION_PLANNED';
    unmetPrerequisites.push('ORDER_SHORTAGE_REMAINING');
  } else {
    status = 'FULL_ALLOCATION_PLANNED';
  }

  const totalRemaining = linePlans.reduce((acc, l) => acc + l.remainingOrderQty, 0n);
  const totalAllocated = linePlans.reduce((acc, l) => acc + l.plannedAllocatedQty, 0n);
  const totalShortage = linePlans.reduce((acc, l) => acc + l.shortageQty, 0n);

  const unsignedSnapshot: Omit<ImmutableFulfilmentPlanSnapshot, 'integrityDigest'> = {
    version: ORDER_FULFILMENT_VERSION,
    integrityAlgorithm: FULFILMENT_INTEGRITY_ALGORITHM,
    planId: request.planId,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    isImmutable: true,
    isStockMovementPosted: false,
    isReservationConsumed: false,
    isWarehousePostingEnabled: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    status,
    header: {
      tenantId: request.targetTenantId,
      salesOrderId: request.salesOrderId,
      orderVersion: request.orderVersion,
      orderStatus: request.orderStatus,
      fulfilmentWarehouseId: request.fulfilmentWarehouseId,
      inventorySnapshotId: inv.snapshotId,
      inventoryCapturedAtIso: inv.capturedAtIso,
      evaluatedAtIso: request.evaluatedAtIso,
      allowPartialAllocation: request.allowPartialAllocation,
    },
    linePlans: linePlans.map((l) => ({
      salesOrderLineId: l.salesOrderLineId,
      productId: l.productId,
      baseUnitId: l.baseUnitId,
      warehouseId: l.warehouseId,
      reservationId: l.reservationId,
      orderedQtyScaled: l.orderedQty.toString(),
      alreadyDispatchedQtyScaled: l.alreadyDispatchedQty.toString(),
      cancelledQtyScaled: l.cancelledQty.toString(),
      remainingOrderQtyScaled: l.remainingOrderQty.toString(),
      reservationRemainingQtyScaled: l.reservationRemainingQty.toString(),
      plannedAllocatedQtyScaled: l.plannedAllocatedQty.toString(),
      shortageQtyScaled: l.shortageQty.toString(),
      status: l.status,
      exceptionCodes: [...l.exceptionCodes],
    })),
    pickingList: pickingList.map((p) => ({
      pickSequence: p.pickSequence,
      salesOrderLineId: p.salesOrderLineId,
      reservationId: p.reservationId,
      warehouseId: p.warehouseId,
      productId: p.productId,
      baseUnitId: p.baseUnitId,
      batchId: p.batchId,
      lotReference: p.lotReference,
      expiryDate: p.expiryDate,
      expiryClassification: p.expiryClassification,
      pickQtyScaled: p.pickQty.toString(),
      lotTraceStatus: p.lotTraceStatus,
    })),
    totals: {
      totalRemainingOrderQtyScaled: totalRemaining.toString(),
      totalPlannedAllocatedQtyScaled: totalAllocated.toString(),
      totalShortageQtyScaled: totalShortage.toString(),
      totalPickLegs: pickingList.length,
    },
    unmetPrerequisites,
  };

  const snapshot: ImmutableFulfilmentPlanSnapshot = deepFreeze({
    ...unsignedSnapshot,
    integrityDigest: computeCanonicalDigest(unsignedSnapshot),
  });

  return deepFreeze({
    ok: status === 'FULL_ALLOCATION_PLANNED' || status === 'PARTIAL_ALLOCATION_PLANNED',
    status,
    isFulfilmentExecutionReady: false,
    isStockMovementPosted: false,
    isReservationConsumed: false,
    isWarehousePostingEnabled: false,
    isPolicyRatified: false,
    isProductionAuthorized: false,
    concurrencyGuaranteed: false,
    snapshot,
    linePlans,
    pickingList,
    unmetPrerequisites,
    diagnostics,
  });
}

/**
 * Verify fulfilment plan snapshot integrity digest, non-claim invariants, AND
 * exact BigInt conservation across linePlans, pickingList, and totals.
 */
export function verifyFulfilmentPlanSnapshot(
  snapshot: unknown,
): FulfilmentSnapshotVerificationResult {
  const diagnostics: FulfilmentDiagnostic[] = [];
  scanHostileInput(snapshot, 'snapshot', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(snapshot)) {
    return deepFreeze({
      valid: false,
      version: null,
      diagnostics:
        diagnostics.length > 0
          ? diagnostics
          : [diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot must be a plain object.')],
    });
  }

  const version = typeof snapshot.version === 'string' ? snapshot.version : null;
  if (version !== ORDER_FULFILMENT_VERSION) {
    return deepFreeze({
      valid: false,
      version,
      diagnostics: [
        diag('SNAPSHOT_VERSION_UNSUPPORTED', 'blocking', 'snapshot.version', `Unsupported version "${String(version)}".`),
      ],
    });
  }

  if (snapshot.integrityAlgorithm !== FULFILMENT_INTEGRITY_ALGORITHM) {
    diagnostics.push(
      diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityAlgorithm', 'Unsupported integrity algorithm.'),
    );
  }
  if (snapshot.isImmutable !== true) {
    diagnostics.push(
      diag('SNAPSHOT_NOT_IMMUTABLE', 'blocking', 'snapshot.isImmutable', 'Snapshot must declare isImmutable: true.'),
    );
  }
  if (
    snapshot.isStockMovementPosted !== false ||
    snapshot.isReservationConsumed !== false ||
    snapshot.isWarehousePostingEnabled !== false ||
    snapshot.isPolicyRatified !== false ||
    snapshot.isProductionAuthorized !== false ||
    snapshot.concurrencyGuaranteed !== false
  ) {
    diagnostics.push(
      diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot', 'Snapshot cannot claim posted stock, consumed reservation, or production authorization.'),
    );
  }
  if (snapshot.domainId !== DomainId.CoreDistribution || snapshot.aiAuthorityLevel !== AiAuthorityLevel.None) {
    diagnostics.push(
      diag('AI_ACTOR_FORBIDDEN', 'blocking', 'snapshot.aiAuthorityLevel', 'Snapshot must preserve NO_AI on CoreDistribution.'),
    );
  }

  const header = snapshot.header;
  const linePlans = snapshot.linePlans;
  const pickingList = snapshot.pickingList;
  const totals = snapshot.totals;
  const unmetPrerequisites = snapshot.unmetPrerequisites;
  if (
    !isPlainObject(header) ||
    !Array.isArray(linePlans) ||
    !Array.isArray(pickingList) ||
    !isPlainObject(totals) ||
    !Array.isArray(unmetPrerequisites)
  ) {
    diagnostics.push(diag('INVALID_INPUT', 'blocking', 'snapshot', 'Snapshot missing required sections.'));
    return deepFreeze({ valid: false, version, diagnostics });
  }

  const claimedDigest = snapshot.integrityDigest;
  if (typeof claimedDigest !== 'string' || claimedDigest.length !== 32) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Invalid integrityDigest format.'));
  } else {
    const unsigned = {
      version: snapshot.version,
      integrityAlgorithm: snapshot.integrityAlgorithm,
      planId: snapshot.planId,
      domainId: snapshot.domainId,
      aiAuthorityLevel: snapshot.aiAuthorityLevel,
      isImmutable: snapshot.isImmutable,
      isStockMovementPosted: snapshot.isStockMovementPosted,
      isReservationConsumed: snapshot.isReservationConsumed,
      isWarehousePostingEnabled: snapshot.isWarehousePostingEnabled,
      isPolicyRatified: snapshot.isPolicyRatified,
      isProductionAuthorized: snapshot.isProductionAuthorized,
      concurrencyGuaranteed: snapshot.concurrencyGuaranteed,
      status: snapshot.status,
      header,
      linePlans,
      pickingList,
      totals,
      unmetPrerequisites,
    };
    if (computeCanonicalDigest(unsigned) !== claimedDigest) {
      diagnostics.push(
        diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'snapshot.integrityDigest', 'Snapshot integrityDigest mismatch.'),
      );
    }
  }

  // Exact BigInt conservation recomputation (catches forged-digest tampering)
  const picksByLine = new Map<string, bigint>();
  let totalPickQty = 0n;
  for (let i = 0; i < pickingList.length; i += 1) {
    const leg = pickingList[i];
    if (
      !isPlainObject(leg) ||
      typeof leg.salesOrderLineId !== 'string' ||
      typeof leg.pickQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(leg.pickQtyScaled)
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `pickingList[${i}]`, 'Malformed pick leg.'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    const q = BigInt(leg.pickQtyScaled);
    if (q <= 0n) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `pickingList[${i}]`, 'Pick qty must be strictly positive.'));
    }
    picksByLine.set(leg.salesOrderLineId, (picksByLine.get(leg.salesOrderLineId) ?? 0n) + q);
    totalPickQty += q;
  }

  let sumRem = 0n;
  let sumAlloc = 0n;
  let sumShort = 0n;
  for (let i = 0; i < linePlans.length; i += 1) {
    const lp = linePlans[i];
    if (
      !isPlainObject(lp) ||
      typeof lp.salesOrderLineId !== 'string' ||
      typeof lp.orderedQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.orderedQtyScaled) ||
      typeof lp.alreadyDispatchedQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.alreadyDispatchedQtyScaled) ||
      typeof lp.cancelledQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.cancelledQtyScaled) ||
      typeof lp.remainingOrderQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.remainingOrderQtyScaled) ||
      typeof lp.reservationRemainingQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.reservationRemainingQtyScaled) ||
      typeof lp.plannedAllocatedQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.plannedAllocatedQtyScaled) ||
      typeof lp.shortageQtyScaled !== 'string' ||
      !UNSIGNED_INT_PATTERN.test(lp.shortageQtyScaled)
    ) {
      diagnostics.push(diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, 'Malformed line plan.'));
      return deepFreeze({ valid: false, version, diagnostics });
    }
    const ord = BigInt(lp.orderedQtyScaled);
    const disp = BigInt(lp.alreadyDispatchedQtyScaled);
    const canc = BigInt(lp.cancelledQtyScaled);
    const rem = BigInt(lp.remainingOrderQtyScaled);
    const resRem = BigInt(lp.reservationRemainingQtyScaled);
    const alloc = BigInt(lp.plannedAllocatedQtyScaled);
    const short = BigInt(lp.shortageQtyScaled);
    const pickSum = picksByLine.get(lp.salesOrderLineId) ?? 0n;

    if (
      ord - disp - canc !== rem ||
      alloc !== pickSum ||
      alloc > rem ||
      alloc > resRem ||
      rem - alloc !== short
    ) {
      diagnostics.push(
        diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', `linePlans[${i}]`, `Line "${lp.salesOrderLineId}" failed exact BigInt conservation.`),
      );
    }
    sumRem += rem;
    sumAlloc += alloc;
    sumShort += short;
  }

  if (
    totals.totalRemainingOrderQtyScaled !== sumRem.toString() ||
    totals.totalPlannedAllocatedQtyScaled !== sumAlloc.toString() ||
    totals.totalShortageQtyScaled !== sumShort.toString() ||
    totals.totalPickLegs !== pickingList.length ||
    totalPickQty !== sumAlloc
  ) {
    diagnostics.push(
      diag('SNAPSHOT_RECOMPUTATION_MISMATCH', 'blocking', 'snapshot.totals', 'Plan totals do not reconcile with linePlans and pickingList.'),
    );
  }

  return deepFreeze({ valid: diagnostics.length === 0, version, diagnostics });
}

// ---------------------------------------------------------------------------
// 2. Strictly Fail-Closed Fulfilment Execution Boundary
// ---------------------------------------------------------------------------

/**
 * Execution boundary for consuming a fulfilment plan against P3.3/P3.5.
 *
 * ALWAYS fails closed with zero mutations in P6.12 because:
 * - No live PostgreSQL ACID transaction exists (`RC-DB-01`, `P2.4`).
 * - P3.3 `StockLedger` and P3.5 `Reservation` remain disjoint (`P3_5_HIGH_01_UNRESOLVED`).
 * - `P6-OD-01`, `P6-OD-06`, and `P6-OD-09` remain `UNRESOLVED_POLICY_REQUIRED`.
 * - `WAREHOUSE_POSTING_DISABLED` remains enforced.
 */
export class SalesOrderFulfilmentCoordinator {
  private readonly uow: TransactionalUnitOfWork;
  private readonly ports: FulfilmentExecutionPorts;

  constructor(uow: TransactionalUnitOfWork, ports: FulfilmentExecutionPorts) {
    this.uow = uow;
    this.ports = ports;
  }

  async executeFulfilmentPlan(cmd: ExecuteFulfilmentPlanCommand): Promise<FulfilmentExecutionResult> {
    const base = {
      ok: false as const,
      driverKind: this.uow.getDriverKind(),
      atomicityClaim: this.uow.getAtomicityClaim(),
      realPostgresVerified: false as const,
      isProductionSafe: false as const,
      isWarehousePostingEnabled: false as const,
      isStockMovementPosted: false as const,
      isReservationConsumed: false as const,
      mutationsPerformed: false as const,
    };

    // 1. Validate snapshot integrity first so tampered plans are always rejected
    const verify = verifyFulfilmentPlanSnapshot(cmd.planSnapshot);
    if (!verify.valid) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: verify.diagnostics[0]?.code ?? 'SNAPSHOT_INTEGRITY_MISMATCH',
        message: 'Fulfilment plan snapshot failed integrity verification.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    const whId = cmd.planSnapshot.header.fulfilmentWarehouseId as WarehouseId;
    const authErr = validateAuthAndWarehouse({
      principal: cmd.principal,
      tenantContext: cmd.tenantContext,
      warehouseAccessGrant: cmd.warehouseAccessGrant,
      targetTenantId: cmd.targetTenantId,
      warehouseId: whId,
    });
    if (authErr) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: authErr.code,
        message: authErr.message,
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (cmd.planSnapshot.header.tenantId !== cmd.targetTenantId) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: 'TENANT_MISMATCH',
        message: 'Fulfilment plan tenantId does not match targetTenantId.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    if (!isValidTrimmedId(cmd.idempotencyKey)) {
      return deepFreeze({
        ...base,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'idempotencyKey must be a valid trimmed non-empty string.',
        blockedDecisionIds: [],
        canonicalLockOrder: [],
      });
    }

    const canonicalLockOrder = buildFulfilmentLockKeys({
      tenantId: cmd.targetTenantId,
      idempotencyKey: cmd.idempotencyKey,
      salesOrderId: cmd.planSnapshot.header.salesOrderId as SalesOrderId,
      warehouseId: whId,
      pickingList: cmd.planSnapshot.pickingList,
    });

    // 2. Database availability gate
    if (this.uow.getDriverKind() === 'unconfigured_postgres') {
      return deepFreeze({
        ...base,
        status: 'blocked_no_atomic_transaction',
        code: 'NO_AUTHORITATIVE_DATABASE',
        message: 'Authoritative PostgreSQL database is unavailable (RC-DB-01 / P2.4). Zero stock movements posted.',
        blockedDecisionIds: [],
        canonicalLockOrder,
      });
    }

    // 3. Shared-TX port participation gate
    const allBound =
      this.ports.stockLedger?.supportsSharedUnitOfWorkTx === true &&
      this.ports.reservation?.supportsSharedUnitOfWorkTx === true &&
      this.ports.salesOrder?.supportsSharedUnitOfWorkTx === true &&
      this.ports.idempotency?.supportsSharedUnitOfWorkTx === true &&
      this.ports.auditOutbox?.supportsSharedUnitOfWorkTx === true;
    if (!allBound) {
      return deepFreeze({
        ...base,
        status: 'blocked_no_atomic_transaction',
        code: 'SHARED_TX_PARTICIPATION_UNAVAILABLE',
        message:
          'P3.3 stockLedger and P3.5 reservation do not participate in a shared UnitOfWork transaction (P3_5_HIGH_01_UNRESOLVED). Zero stock consumed.',
        blockedDecisionIds: [],
        canonicalLockOrder,
      });
    }

    // 4. Policy gate (caller ownerRatificationClaim strictly ignored)
    const blocked: ('P6-OD-01' | 'P6-OD-06' | 'P6-OD-09')[] = [];
    if (P6_OWNER_DECISION_REGISTER['P6-OD-01'].status === 'UNRESOLVED_POLICY_REQUIRED') {
      blocked.push('P6-OD-01');
    }
    if (P6_OWNER_DECISION_REGISTER['P6-OD-06'].status === 'UNRESOLVED_POLICY_REQUIRED') {
      blocked.push('P6-OD-06');
    }
    if (P6_OWNER_DECISION_REGISTER['P6-OD-09'].status === 'UNRESOLVED_POLICY_REQUIRED') {
      blocked.push('P6-OD-09');
    }
    if (blocked.length > 0) {
      return deepFreeze({
        ...base,
        status: 'blocked_unresolved_policy',
        code: 'POLICY_GATE_UNRESOLVED',
        message: 'Fulfilment execution blocked by unresolved P6-OD-01/06/09 (caller ratification flags ignored).',
        blockedDecisionIds: blocked,
        canonicalLockOrder,
      });
    }

    // 5. Hard warehouse posting disablement (no production stock posting in P6.12)
    return deepFreeze({
      ...base,
      status: 'blocked_no_atomic_transaction',
      code: 'WAREHOUSE_POSTING_DISABLED',
      message: 'Live warehouse posting and reservation consumption are disabled in P6.12.',
      blockedDecisionIds: [],
      canonicalLockOrder,
    });
  }
}
