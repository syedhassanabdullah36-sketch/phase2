/**
 * DISTROVA — P6.10: Stock Reservation & Concurrency Safety Integration Boundary.
 *
 * Module Version: `p6.10.v1`
 *
 * CRITICAL INFRASTRUCTURE & AUTHORITY REALITY (VERIFIED):
 * - P6.07 `TransactionalUnitOfWork` currently defaults to `UnavailablePostgresDriverAdapter`
 *   (`NO_AUTHORITATIVE_DATABASE`, `realPostgresVerified: false`).
 * - P3.3 `StockLedgerRepository.runInTransaction` and P3.5 `ReservationRepository` are
 *   DISJOINT repository boundaries today; P3.5.6 `ReservationLedgerCoordinator` defaults to
 *   `status: 'blocked_no_atomic_transaction'` and its local two-step mode explicitly sets
 *   `atomicityGuaranteed: false` / `isProductionSafe: false`.
 * - Therefore, NO live PostgreSQL ACID reservation, NO P3.3/P3.5 shared-TX wiring, NO
 *   in-memory production fallback, and NO warehouse posting enablement exists here.
 *
 * WHAT THIS MODULE PROVIDES:
 * - A strictly fail-closed, transaction-bound orchestration boundary that enforces:
 *   1. Server-verified `auth_token` TenantContext, `evaluateGovernanceGuard`, `NO_AI`, and
 *      explicit `WarehouseAccessGrant` (`MW_GAP_10`).
 *   2. Authoritative `P6-OD-01` / `P6-OD-06` policy gates (unbypassable by caller flags).
 *   3. Mandatory `supportsSharedUnitOfWorkTx === true` port contract for P3.3/P3.5 adapters
 *      (fails closed with `SHARED_TX_PARTICIPATION_UNAVAILABLE` otherwise).
 *   4. Canonical P6.05 lock acquisition order via P6.07 `TransactionalUnitOfWork`.
 *   5. Durable idempotency check first inside `TxHandle`, authoritative locked stock read,
 *      freshness & completeness checks, exact `BigInt` (`QUANTITY_SCALE = 1000`) math,
 *      P3.5 `ReservationStatus` / `TERMINAL_RESERVATION_STATUSES` / transition enforcement,
 *      safe partial/full release without duplicate restoration, and honest ambiguous-commit reporting.
 */

import type { ProductId } from '../../src/shared/catalogue.ts';
import type { UnitId } from '../../src/shared/catalogueTaxonomy.ts';
import type { BatchId } from '../../src/shared/batchInventory.ts';
import {
  ALLOWED_RESERVATION_TRANSITIONS,
  RESERVATION_PERMISSIONS,
  ReservationStatus,
  TERMINAL_RESERVATION_STATUSES,
  type ReservationId,
} from '../../src/shared/inventoryReservation.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../../src/shared/inventory.ts';
import { addQuantity, subtractQuantity, type ScaledQuantity } from '../../src/shared/quantity.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  type SalesOrderId,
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
  type CanonicalLockKey,
  type TransactionalUnitOfWork,
  type TxHandle,
  type UnitOfWorkAtomicityClaim,
  type UnitOfWorkDriverKind,
} from '../db/unitOfWork.ts';

export const SALES_STOCK_RESERVATION_VERSION = 'p6.10.v1' as const;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const MAX_ID_LENGTH = 128;

export type ReservationExecutionMode =
  | 'enforce_production_safety'
  | 'controlled_interface_test_only';

export type StockReservationErrorCode =
  | 'NO_AUTHORITATIVE_DATABASE'
  | 'SHARED_TX_PARTICIPATION_UNAVAILABLE'
  | 'POLICY_GATE_UNRESOLVED'
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'TENANT_MISMATCH'
  | 'AI_ACTOR_FORBIDDEN'
  | 'PERMISSION_DENIED'
  | 'WAREHOUSE_ACCESS_DENIED'
  | 'INVALID_INPUT'
  | 'ORDER_NOT_ELIGIBLE'
  | 'PROJECTION_INCOMPLETE'
  | 'STALE_STOCK_EVIDENCE'
  | 'INSUFFICIENT_AVAILABLE_STOCK'
  | 'IDEMPOTENCY_CONFLICT'
  | 'RESERVATION_NOT_FOUND'
  | 'RESERVATION_VERSION_CONFLICT'
  | 'RESERVATION_TERMINAL_STATE'
  | 'INVALID_RESERVATION_TRANSITION'
  | 'RELEASE_EXCEEDS_REMAINING'
  | 'STOCK_PORT_ERROR'
  | 'TRANSACTION_COMMIT_AMBIGUOUS'
  | 'TRANSACTION_ROLLED_BACK';

export interface LockedAvailableStockEvidence {
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly availableQty: ScaledQuantity;
  readonly isProjectionComplete: boolean;
  readonly capturedAtIso: string;
  readonly sourceRef: string;
}

export interface LockedReservationSnapshot {
  readonly reservationId: ReservationId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly salesOrderId: SalesOrderId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly status: ReservationStatus;
  readonly version: number;
  readonly reservedQty: ScaledQuantity;
  readonly consumedQty: ScaledQuantity;
  readonly releasedQty: ScaledQuantity;
  readonly remainingQty: ScaledQuantity;
}

export interface ReservationIdempotencyRecordInput {
  readonly tenantId: TenantId;
  readonly operation: 'sales_reserve_stock' | 'sales_release_stock';
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
}

export type ReservationIdempotencyCheckOutcome =
  | { readonly status: 'new' }
  | { readonly status: 'replayed'; readonly resultRefId: string }
  | { readonly status: 'conflict' };

/**
 * Shared-transaction participant ports.
 *
 * Existing in-memory P3.3 / P3.5 repositories do NOT implement `supportsSharedUnitOfWorkTx: true`.
 * Passing missing ports or a port with `supportsSharedUnitOfWorkTx !== true` causes this
 * coordinator to FAIL CLOSED with `SHARED_TX_PARTICIPATION_UNAVAILABLE`.
 */
export interface SharedTxIdempotencyPort {
  readonly supportsSharedUnitOfWorkTx: true;
  checkAndAcquire(
    tx: TxHandle,
    input: ReservationIdempotencyRecordInput,
  ): Promise<ReservationIdempotencyCheckOutcome>;
  recordResult(
    tx: TxHandle,
    input: ReservationIdempotencyRecordInput,
    resultRefId: string,
  ): Promise<void>;
}

export interface SharedTxLockedStockReaderPort {
  readonly supportsSharedUnitOfWorkTx: true;
  readLockedAvailability(
    tx: TxHandle,
    scope: {
      readonly tenantId: TenantId;
      readonly warehouseId: WarehouseId;
      readonly productId: ProductId;
      readonly baseUnitId: UnitId;
    },
  ): Promise<LockedAvailableStockEvidence | null>;
}

export interface SharedTxReservationPort {
  readonly supportsSharedUnitOfWorkTx: true;
  createCommitmentInTx(
    tx: TxHandle,
    input: {
      readonly reservationId: ReservationId;
      readonly tenantId: TenantId;
      readonly warehouseId: WarehouseId;
      readonly salesOrderId: SalesOrderId;
      readonly productId: ProductId;
      readonly baseUnitId: UnitId;
      readonly quantity: ScaledQuantity;
      readonly batchIds: readonly BatchId[];
      readonly idempotencyKey: string;
      readonly occurredAtIso: string;
    },
  ): Promise<LockedReservationSnapshot>;
  getForUpdateInTx(
    tx: TxHandle,
    scope: { readonly tenantId: TenantId; readonly reservationId: ReservationId },
  ): Promise<LockedReservationSnapshot | null>;
  applyReleaseInTx(
    tx: TxHandle,
    input: {
      readonly tenantId: TenantId;
      readonly reservationId: ReservationId;
      readonly expectedVersion: number;
      readonly releaseQty: ScaledQuantity;
      readonly nextStatus: ReservationStatus;
      readonly reason: string;
      readonly idempotencyKey: string;
      readonly occurredAtIso: string;
    },
  ): Promise<LockedReservationSnapshot>;
}

export interface SharedTxStockLedgerPort {
  readonly supportsSharedUnitOfWorkTx: true;
  /**
   * Placeholder for coordinated ledger-side write sharing the exact same `TxHandle`
   * (zero warehouse posting enabled in P6.10).
   */
  recordReservationLinkInTx(
    tx: TxHandle,
    input: {
      readonly tenantId: TenantId;
      readonly warehouseId: WarehouseId;
      readonly productId: ProductId;
      readonly reservationId: ReservationId;
      readonly salesOrderId: SalesOrderId;
      readonly direction: 'reserve' | 'release';
      readonly quantity: ScaledQuantity;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly ledgerLinkRefId: string }>;
}

export interface SharedTxAuditOutboxPort {
  readonly supportsSharedUnitOfWorkTx: true;
  appendInTx(
    tx: TxHandle,
    event: {
      readonly eventType: string;
      readonly tenantId: TenantId;
      readonly actorId: string;
      readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
      readonly salesOrderId: SalesOrderId;
      readonly reservationId: ReservationId;
      readonly correlationId: string;
      readonly occurredAtIso: string;
    },
  ): Promise<{ readonly auditRefId: string }>;
}

export interface StockReservationTxPorts {
  readonly idempotency: SharedTxIdempotencyPort | null;
  readonly stockReader: SharedTxLockedStockReaderPort | null;
  readonly reservation: SharedTxReservationPort | null;
  readonly stockLedger: SharedTxStockLedgerPort | null;
  readonly auditOutbox: SharedTxAuditOutboxPort | null;
}

export interface BaseReservationCommand {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly salesOrderId: SalesOrderId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly reservationId: ReservationId;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly correlationId: string;
  readonly occurredAtIso: string;
  readonly executionMode?: ReservationExecutionMode;
  /** Explicitly ignored; P6-OD-01/06 cannot be ratified by caller flags. */
  readonly ownerRatificationClaim?: boolean;
}

export interface ReserveStockForOrderCommand extends BaseReservationCommand {
  readonly orderStatus: SalesOrderStatus;
  readonly requestedQty: ScaledQuantity;
  readonly batchIds: readonly BatchId[];
  readonly maxEvidenceAgeSeconds: number;
}

export interface ReleaseReservationCommand extends BaseReservationCommand {
  readonly expectedVersion: number;
  readonly releaseQty: ScaledQuantity;
  readonly targetStatus: ReservationStatus.Released | ReservationStatus.Cancelled;
  readonly reason: string;
}

export interface StockReservationResult {
  readonly ok: boolean;
  readonly status:
    | 'reserved_test_only'
    | 'released_test_only'
    | 'replayed'
    | 'blocked_no_atomic_transaction'
    | 'blocked_unresolved_policy'
    | 'rejected';
  readonly code: StockReservationErrorCode | 'OK';
  readonly message: string;
  readonly replayed: boolean;
  readonly outcomeAmbiguous: boolean;
  readonly connectionDiscarded: boolean;
  readonly blockedDecisionIds: readonly ('P6-OD-01' | 'P6-OD-06')[];
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly realPostgresVerified: false;
  readonly isProductionSafe: false;
  readonly isWarehousePostingEnabled: false;
  readonly sharedTxParticipants: {
    readonly reservationPortBound: boolean;
    readonly stockLedgerPortBound: boolean;
  };
  readonly reservation: LockedReservationSnapshot | null;
  readonly orderedLocks: readonly CanonicalLockKey[];
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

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

function isTransitionAllowed(from: ReservationStatus, to: ReservationStatus): boolean {
  if (TERMINAL_RESERVATION_STATUSES.has(from)) {
    return false;
  }
  return ALLOWED_RESERVATION_TRANSITIONS.some((rule) => rule.from === from && rule.to === to);
}

class ReservationAbortError extends Error {
  readonly code: StockReservationErrorCode;
  readonly resultStatus: StockReservationResult['status'];
  constructor(
    code: StockReservationErrorCode,
    message: string,
    resultStatus: StockReservationResult['status'] = 'rejected',
  ) {
    super(message);
    this.name = 'ReservationAbortError';
    this.code = code;
    this.resultStatus = resultStatus;
  }
}

function freezeResult(result: StockReservationResult): StockReservationResult {
  return Object.freeze({
    ...result,
    blockedDecisionIds: Object.freeze([...result.blockedDecisionIds]),
    sharedTxParticipants: Object.freeze({ ...result.sharedTxParticipants }),
    reservation: result.reservation ? Object.freeze({ ...result.reservation }) : null,
    orderedLocks: Object.freeze([...result.orderedLocks]),
  });
}

// ---------------------------------------------------------------------------
// Transaction-Bound Reservation Coordinator
// ---------------------------------------------------------------------------

export class SalesStockReservationCoordinator {
  private readonly uow: TransactionalUnitOfWork;
  private readonly ports: StockReservationTxPorts;

  constructor(uow: TransactionalUnitOfWork, ports: StockReservationTxPorts) {
    this.uow = uow;
    this.ports = ports;
  }

  private buildBaseResult(
    overrides: Partial<StockReservationResult> &
      Pick<StockReservationResult, 'ok' | 'status' | 'code' | 'message'>,
  ): StockReservationResult {
    return freezeResult({
      replayed: false,
      outcomeAmbiguous: false,
      connectionDiscarded: false,
      blockedDecisionIds: [],
      driverKind: this.uow.getDriverKind(),
      atomicityClaim: this.uow.getAtomicityClaim(),
      realPostgresVerified: false,
      isProductionSafe: false,
      isWarehousePostingEnabled: false,
      sharedTxParticipants: {
        reservationPortBound: this.ports.reservation?.supportsSharedUnitOfWorkTx === true,
        stockLedgerPortBound: this.ports.stockLedger?.supportsSharedUnitOfWorkTx === true,
      },
      reservation: null,
      orderedLocks: [],
      ...overrides,
    });
  }

  private checkPortsAndRuntime(
    mode: ReservationExecutionMode,
  ): StockReservationResult | null {
    // Unconfigured default PG adapter ALWAYS fails closed regardless of mode.
    if (this.uow.getDriverKind() === 'unconfigured_postgres') {
      return this.buildBaseResult({
        ok: false,
        status: 'blocked_no_atomic_transaction',
        code: 'NO_AUTHORITATIVE_DATABASE',
        message:
          'Authoritative PostgreSQL database is not configured (RC-DB-01 / P2.4). Reservations fail closed.',
      });
    }

    const allPortsBound =
      this.ports.idempotency?.supportsSharedUnitOfWorkTx === true &&
      this.ports.stockReader?.supportsSharedUnitOfWorkTx === true &&
      this.ports.reservation?.supportsSharedUnitOfWorkTx === true &&
      this.ports.stockLedger?.supportsSharedUnitOfWorkTx === true &&
      this.ports.auditOutbox?.supportsSharedUnitOfWorkTx === true;

    if (!allPortsBound) {
      return this.buildBaseResult({
        ok: false,
        status: 'blocked_no_atomic_transaction',
        code: 'SHARED_TX_PARTICIPATION_UNAVAILABLE',
        message:
          'One or more P3.3/P3.5/idempotency/audit ports do not support shared UnitOfWork transactions. Non-atomic two-step execution is disabled.',
      });
    }

    if (mode === 'enforce_production_safety') {
      const blocked: ('P6-OD-01' | 'P6-OD-06')[] = [];
      if (P6_OWNER_DECISION_REGISTER['P6-OD-01'].status === 'UNRESOLVED_POLICY_REQUIRED') {
        blocked.push('P6-OD-01');
      }
      if (P6_OWNER_DECISION_REGISTER['P6-OD-06'].status === 'UNRESOLVED_POLICY_REQUIRED') {
        blocked.push('P6-OD-06');
      }
      if (blocked.length > 0) {
        return this.buildBaseResult({
          ok: false,
          status: 'blocked_unresolved_policy',
          code: 'POLICY_GATE_UNRESOLVED',
          message:
            'Stock reservation policy gates P6-OD-01/P6-OD-06 remain UNRESOLVED_POLICY_REQUIRED (caller flags ignored).',
          blockedDecisionIds: blocked,
        });
      }
    }

    return null;
  }

  private validateCommonSecurityAndIds(
    cmd: BaseReservationCommand,
    requiredPermission: typeof RESERVATION_PERMISSIONS.CREATE | typeof RESERVATION_PERMISSIONS.RELEASE,
  ): StockReservationResult | null {
    if (
      !cmd.tenantContext ||
      cmd.tenantContext.source !== 'auth_token' ||
      cmd.tenantContext.isolationMode !== 'strict_row_scoped'
    ) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'UNVERIFIED_TENANT_CONTEXT',
        message: 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
      });
    }
    if (cmd.tenantContext.tenantId !== cmd.targetTenantId) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'TENANT_MISMATCH',
        message: 'targetTenantId does not match verified TenantContext.tenantId.',
      });
    }
    if (cmd.principal?.actorKind === ActorKind.AiAgent) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'AI_ACTOR_FORBIDDEN',
        message: 'AI actors cannot reserve, consume, or release stock (NO_AI).',
      });
    }
    const guard = evaluateGovernanceGuard({
      principal: cmd.principal,
      targetTenantId: cmd.targetTenantId,
      requiredPermission,
      isStateMutating: true,
    });
    if (!guard.allowed) {
      const code: StockReservationErrorCode =
        cmd.principal.tenantId !== cmd.targetTenantId ? 'TENANT_MISMATCH' : 'PERMISSION_DENIED';
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code,
        message: guard.reason,
      });
    }

    // Fail-closed WarehouseAccessGrant (MW_GAP_10)
    const grant = cmd.warehouseAccessGrant;
    if (
      !grant ||
      grant.status !== 'explicit_allowlist' ||
      grant.source !== 'server_verified_allowlist' ||
      grant.tenantId !== cmd.targetTenantId ||
      !grant.allowedWarehouseIds.includes(cmd.warehouseId)
    ) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'WAREHOUSE_ACCESS_DENIED',
        message: 'Missing or non-matching server-verified WarehouseAccessGrant (MW_GAP_10).',
      });
    }

    if (
      !isValidTrimmedId(cmd.targetTenantId) ||
      !isValidTrimmedId(cmd.warehouseId) ||
      !isValidTrimmedId(cmd.salesOrderId) ||
      !isValidTrimmedId(cmd.productId) ||
      !isValidTrimmedId(cmd.baseUnitId) ||
      !isValidTrimmedId(cmd.reservationId) ||
      !isValidTrimmedId(cmd.idempotencyKey) ||
      !isValidTrimmedId(cmd.correlationId)
    ) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'All identity, idempotency, and correlation fields must be valid trimmed non-empty strings.',
      });
    }

    if (typeof cmd.requestHashSha256 !== 'string' || !SHA256_HEX_PATTERN.test(cmd.requestHashSha256)) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'requestHashSha256 must be a 64-character lowercase hex SHA-256 string.',
      });
    }

    if (parseIsoUtcSeconds(cmd.occurredAtIso) === null) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'occurredAtIso must be a valid strict ISO-8601 UTC timestamp.',
      });
    }

    return null;
  }

  /**
   * Reserve stock for a confirmed sales order inside a single transaction-scoped
   * UnitOfWork boundary with canonical P6.05 lock ordering.
   */
  async reserveForOrder(cmd: ReserveStockForOrderCommand): Promise<StockReservationResult> {
    const mode: ReservationExecutionMode = cmd.executionMode ?? 'enforce_production_safety';
    if (mode !== 'enforce_production_safety' && mode !== 'controlled_interface_test_only') {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'Invalid executionMode.',
      });
    }

    const securityErr = this.validateCommonSecurityAndIds(cmd, RESERVATION_PERMISSIONS.CREATE);
    if (securityErr) return securityErr;

    const gateErr = this.checkPortsAndRuntime(mode);
    if (gateErr) return gateErr;

    if (cmd.orderStatus !== 'confirmed') {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'ORDER_NOT_ELIGIBLE',
        message: `Stock reservation requires order status "confirmed" (received "${cmd.orderStatus}").`,
      });
    }

    if (
      typeof cmd.requestedQty !== 'bigint' ||
      cmd.requestedQty <= 0n ||
      cmd.requestedQty > MAX_INVENTORY_SCALED_QUANTITY
    ) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'requestedQty must be a positive BigInt scaled quantity within bounds.',
      });
    }

    if (
      !Number.isSafeInteger(cmd.maxEvidenceAgeSeconds) ||
      cmd.maxEvidenceAgeSeconds < 0
    ) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'maxEvidenceAgeSeconds must be a non-negative safe integer.',
      });
    }

    const lockKeys: CanonicalLockKey[] = [
      createCanonicalLockKey('idempotency', cmd.targetTenantId, `sales_reserve_stock:${cmd.idempotencyKey}`),
      createCanonicalLockKey('sales_order', cmd.targetTenantId, cmd.salesOrderId),
      createCanonicalLockKey('reservation', cmd.targetTenantId, cmd.reservationId),
      createCanonicalLockKey('product', cmd.targetTenantId, `${cmd.warehouseId}:${cmd.productId}`),
      ...cmd.batchIds.map((batchId) =>
        createCanonicalLockKey('batch', cmd.targetTenantId, `${cmd.warehouseId}:${cmd.productId}:${batchId}`),
      ),
    ];

    const idemInput: ReservationIdempotencyRecordInput = {
      tenantId: cmd.targetTenantId,
      operation: 'sales_reserve_stock',
      idempotencyKey: cmd.idempotencyKey,
      requestHashSha256: cmd.requestHashSha256,
    };

    const uowRes = await this.uow.runInTransaction(
      {
        tenantContext: cmd.tenantContext,
        actorId: cmd.principal.actorId,
        actorKind: cmd.principal.actorKind,
        correlationId: cmd.correlationId,
        lockKeys,
      },
      async (tx) => {
        const idem = await this.ports.idempotency!.checkAndAcquire(tx, idemInput);
        if (idem.status === 'conflict') {
          throw new ReservationAbortError(
            'IDEMPOTENCY_CONFLICT',
            'Idempotency key already used with a different requestHashSha256.',
          );
        }
        if (idem.status === 'replayed') {
          return { replayed: true as const, reservation: null };
        }

        const stock = await this.ports.stockReader!.readLockedAvailability(tx, {
          tenantId: cmd.targetTenantId,
          warehouseId: cmd.warehouseId,
          productId: cmd.productId,
          baseUnitId: cmd.baseUnitId,
        });

        if (!stock) {
          throw new ReservationAbortError(
            'PROJECTION_INCOMPLETE',
            'Authoritative locked stock evidence is unavailable.',
          );
        }
        if (
          stock.tenantId !== cmd.targetTenantId ||
          stock.warehouseId !== cmd.warehouseId ||
          stock.productId !== cmd.productId ||
          stock.baseUnitId !== cmd.baseUnitId
        ) {
          throw new ReservationAbortError(
            'TENANT_MISMATCH',
            'Locked stock evidence identity does not match requested scope.',
          );
        }
        if (stock.isProjectionComplete !== true) {
          throw new ReservationAbortError(
            'PROJECTION_INCOMPLETE',
            'Stock projection is incomplete (P3.4-I4).',
          );
        }

        const nowSec = parseIsoUtcSeconds(cmd.occurredAtIso)!;
        const capSec = parseIsoUtcSeconds(stock.capturedAtIso);
        if (capSec === null || capSec > nowSec || nowSec - capSec > BigInt(cmd.maxEvidenceAgeSeconds)) {
          throw new ReservationAbortError(
            'STALE_STOCK_EVIDENCE',
            'Authoritative stock evidence is stale, future-dated, or has an invalid timestamp.',
          );
        }

        if (stock.availableQty < cmd.requestedQty) {
          throw new ReservationAbortError(
            'INSUFFICIENT_AVAILABLE_STOCK',
            `Requested quantity exceeds authoritative available stock.`,
          );
        }

        const created = await this.ports.reservation!.createCommitmentInTx(tx, {
          reservationId: cmd.reservationId,
          tenantId: cmd.targetTenantId,
          warehouseId: cmd.warehouseId,
          salesOrderId: cmd.salesOrderId,
          productId: cmd.productId,
          baseUnitId: cmd.baseUnitId,
          quantity: cmd.requestedQty,
          batchIds: [...cmd.batchIds],
          idempotencyKey: cmd.idempotencyKey,
          occurredAtIso: cmd.occurredAtIso,
        });

        await this.ports.stockLedger!.recordReservationLinkInTx(tx, {
          tenantId: cmd.targetTenantId,
          warehouseId: cmd.warehouseId,
          productId: cmd.productId,
          reservationId: created.reservationId,
          salesOrderId: cmd.salesOrderId,
          direction: 'reserve',
          quantity: cmd.requestedQty,
          idempotencyKey: cmd.idempotencyKey,
        });

        await this.ports.auditOutbox!.appendInTx(tx, {
          eventType: 'sales.stock_reservation.created',
          tenantId: cmd.targetTenantId,
          actorId: cmd.principal.actorId,
          actorKind: cmd.principal.actorKind as Exclude<ActorKind, ActorKind.AiAgent>,
          salesOrderId: cmd.salesOrderId,
          reservationId: created.reservationId,
          correlationId: cmd.correlationId,
          occurredAtIso: cmd.occurredAtIso,
        });

        await this.ports.idempotency!.recordResult(tx, idemInput, created.reservationId);
        return { replayed: false as const, reservation: created };
      },
    );

    if (!uowRes.ok) {
      const cause = uowRes.cause;
      if (cause instanceof ReservationAbortError) {
        return this.buildBaseResult({
          ok: false,
          status: cause.resultStatus,
          code: cause.code,
          message: cause.message,
          connectionDiscarded: uowRes.connectionDiscarded,
        });
      }
      const isAmbiguousCommit = uowRes.code === 'COMMIT_FAILED';
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: isAmbiguousCommit ? 'TRANSACTION_COMMIT_AMBIGUOUS' : 'TRANSACTION_ROLLED_BACK',
        message: uowRes.message,
        outcomeAmbiguous: isAmbiguousCommit,
        connectionDiscarded: uowRes.connectionDiscarded,
      });
    }

    return this.buildBaseResult({
      ok: true,
      status: uowRes.value.replayed ? 'replayed' : 'reserved_test_only',
      code: 'OK',
      message: uowRes.value.replayed
        ? 'Reservation command replayed idempotently.'
        : 'Reservation executed inside controlled test-double transaction (NOT live PostgreSQL).',
      replayed: uowRes.value.replayed,
      reservation: uowRes.value.reservation,
      orderedLocks: uowRes.orderedLocks,
    });
  }

  /**
   * Release or cancel remaining quantity of an active/partially-consumed reservation
   * inside one transaction-scoped UnitOfWork boundary, preventing duplicate restoration.
   */
  async releaseReservation(cmd: ReleaseReservationCommand): Promise<StockReservationResult> {
    const mode: ReservationExecutionMode = cmd.executionMode ?? 'enforce_production_safety';
    if (mode !== 'enforce_production_safety' && mode !== 'controlled_interface_test_only') {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'Invalid executionMode.',
      });
    }

    const securityErr = this.validateCommonSecurityAndIds(cmd, RESERVATION_PERMISSIONS.RELEASE);
    if (securityErr) return securityErr;

    const gateErr = this.checkPortsAndRuntime(mode);
    if (gateErr) return gateErr;

    if (
      cmd.targetStatus !== ReservationStatus.Released &&
      cmd.targetStatus !== ReservationStatus.Cancelled
    ) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_RESERVATION_TRANSITION',
        message: 'Release targetStatus must be "released" or "cancelled".',
      });
    }

    if (!Number.isSafeInteger(cmd.expectedVersion) || cmd.expectedVersion < 1) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'expectedVersion must be a positive safe integer.',
      });
    }

    if (
      typeof cmd.releaseQty !== 'bigint' ||
      cmd.releaseQty <= 0n ||
      cmd.releaseQty > MAX_INVENTORY_SCALED_QUANTITY
    ) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'releaseQty must be a positive BigInt scaled quantity.',
      });
    }

    if (!isValidTrimmedId(cmd.reason)) {
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: 'INVALID_INPUT',
        message: 'A non-empty release reason is required.',
      });
    }

    const lockKeys: CanonicalLockKey[] = [
      createCanonicalLockKey('idempotency', cmd.targetTenantId, `sales_release_stock:${cmd.idempotencyKey}`),
      createCanonicalLockKey('sales_order', cmd.targetTenantId, cmd.salesOrderId),
      createCanonicalLockKey('reservation', cmd.targetTenantId, cmd.reservationId),
      createCanonicalLockKey('product', cmd.targetTenantId, `${cmd.warehouseId}:${cmd.productId}`),
    ];

    const idemInput: ReservationIdempotencyRecordInput = {
      tenantId: cmd.targetTenantId,
      operation: 'sales_release_stock',
      idempotencyKey: cmd.idempotencyKey,
      requestHashSha256: cmd.requestHashSha256,
    };

    const uowRes = await this.uow.runInTransaction(
      {
        tenantContext: cmd.tenantContext,
        actorId: cmd.principal.actorId,
        actorKind: cmd.principal.actorKind,
        correlationId: cmd.correlationId,
        lockKeys,
      },
      async (tx) => {
        const idem = await this.ports.idempotency!.checkAndAcquire(tx, idemInput);
        if (idem.status === 'conflict') {
          throw new ReservationAbortError(
            'IDEMPOTENCY_CONFLICT',
            'Idempotency key already used with a different requestHashSha256.',
          );
        }
        if (idem.status === 'replayed') {
          return { replayed: true as const, reservation: null };
        }

        const current = await this.ports.reservation!.getForUpdateInTx(tx, {
          tenantId: cmd.targetTenantId,
          reservationId: cmd.reservationId,
        });
        if (!current) {
          throw new ReservationAbortError('RESERVATION_NOT_FOUND', 'Reservation not found in tenant scope.');
        }
        if (
          current.tenantId !== cmd.targetTenantId ||
          current.warehouseId !== cmd.warehouseId ||
          current.salesOrderId !== cmd.salesOrderId ||
          current.productId !== cmd.productId ||
          current.baseUnitId !== cmd.baseUnitId
        ) {
          throw new ReservationAbortError(
            'TENANT_MISMATCH',
            'Reservation identity does not match requested release scope.',
          );
        }
        if (current.version !== cmd.expectedVersion) {
          throw new ReservationAbortError(
            'RESERVATION_VERSION_CONFLICT',
            `Expected reservation version ${cmd.expectedVersion} (found ${current.version}).`,
          );
        }
        if (TERMINAL_RESERVATION_STATUSES.has(current.status)) {
          throw new ReservationAbortError(
            'RESERVATION_TERMINAL_STATE',
            `Cannot release terminal reservation in status "${current.status}".`,
          );
        }
        if (cmd.releaseQty > current.remainingQty) {
          throw new ReservationAbortError(
            'RELEASE_EXCEEDS_REMAINING',
            'Requested releaseQty exceeds remaining reservation quantity.',
          );
        }

        const remainingAfter = subtractQuantity(current.remainingQty, cmd.releaseQty);
        const nextStatus = remainingAfter === 0n ? cmd.targetStatus : current.status;
        if (remainingAfter === 0n && !isTransitionAllowed(current.status, nextStatus)) {
          throw new ReservationAbortError(
            'INVALID_RESERVATION_TRANSITION',
            `Transition "${current.status}" -> "${nextStatus}" is forbidden by P3.5.`,
          );
        }

        // Verify conservation invariant prior to mutation
        const accounted = addQuantity(
          addQuantity(current.consumedQty, current.releasedQty),
          current.remainingQty,
        );
        if (accounted !== current.reservedQty) {
          throw new ReservationAbortError(
            'STOCK_PORT_ERROR',
            'Reservation quantity conservation invariant failed.',
          );
        }

        const updated = await this.ports.reservation!.applyReleaseInTx(tx, {
          tenantId: cmd.targetTenantId,
          reservationId: cmd.reservationId,
          expectedVersion: cmd.expectedVersion,
          releaseQty: cmd.releaseQty,
          nextStatus,
          reason: cmd.reason,
          idempotencyKey: cmd.idempotencyKey,
          occurredAtIso: cmd.occurredAtIso,
        });

        await this.ports.stockLedger!.recordReservationLinkInTx(tx, {
          tenantId: cmd.targetTenantId,
          warehouseId: cmd.warehouseId,
          productId: cmd.productId,
          reservationId: updated.reservationId,
          salesOrderId: cmd.salesOrderId,
          direction: 'release',
          quantity: cmd.releaseQty,
          idempotencyKey: cmd.idempotencyKey,
        });

        await this.ports.auditOutbox!.appendInTx(tx, {
          eventType: 'sales.stock_reservation.released',
          tenantId: cmd.targetTenantId,
          actorId: cmd.principal.actorId,
          actorKind: cmd.principal.actorKind as Exclude<ActorKind, ActorKind.AiAgent>,
          salesOrderId: cmd.salesOrderId,
          reservationId: updated.reservationId,
          correlationId: cmd.correlationId,
          occurredAtIso: cmd.occurredAtIso,
        });

        await this.ports.idempotency!.recordResult(tx, idemInput, updated.reservationId);
        return { replayed: false as const, reservation: updated };
      },
    );

    if (!uowRes.ok) {
      const cause = uowRes.cause;
      if (cause instanceof ReservationAbortError) {
        return this.buildBaseResult({
          ok: false,
          status: cause.resultStatus,
          code: cause.code,
          message: cause.message,
          connectionDiscarded: uowRes.connectionDiscarded,
        });
      }
      const isAmbiguousCommit = uowRes.code === 'COMMIT_FAILED';
      return this.buildBaseResult({
        ok: false,
        status: 'rejected',
        code: isAmbiguousCommit ? 'TRANSACTION_COMMIT_AMBIGUOUS' : 'TRANSACTION_ROLLED_BACK',
        message: uowRes.message,
        outcomeAmbiguous: isAmbiguousCommit,
        connectionDiscarded: uowRes.connectionDiscarded,
      });
    }

    return this.buildBaseResult({
      ok: true,
      status: uowRes.value.replayed ? 'replayed' : 'released_test_only',
      code: 'OK',
      message: uowRes.value.replayed
        ? 'Release command replayed idempotently.'
        : 'Release executed inside controlled test-double transaction (NOT live PostgreSQL).',
      replayed: uowRes.value.replayed,
      reservation: uowRes.value.reservation,
      orderedLocks: uowRes.orderedLocks,
    });
  }
}
