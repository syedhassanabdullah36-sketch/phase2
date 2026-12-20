/**
 * Database-independent StockLedgerRepository port interface (P3.3.3).
 *
 * SCOPE BOUNDARIES:
 * - Append-only immutable transaction and movement ledger ONLY.
 * - No edit/delete methods on posted records; corrections require separate
 *   traceable reversal transactions.
 * - No independent StockBalanceRecord projection store (P3.3.4 owns balances).
 *
 * FUTURE POSTGRESQL/DRIZZLE ADAPTER REQUIREMENTS:
 * - Execute `runInTransaction` inside a real ACID transaction (BEGIN/COMMIT/ROLLBACK).
 * - Acquire row/advisory locks in deterministic sorted lock-key order to prevent
 *   deadlocks across multi-movement transactions.
 * - Enforce durable constraints:
 *     UNIQUE (tenant_id, operation, idempotency_key)
 *     UNIQUE (tenant_id, product_id, sequence)
 *     UNIQUE (tenant_id, product_id) WHERE transaction_type = 'opening_stock'
 *     UNIQUE (tenant_id, reverses_transaction_id) WHERE reverses_transaction_id IS NOT NULL
 *     CHECK (quantity > 0)
 * - Enforce PostgreSQL Row-Level Security (RLS) on every table using verified
 *   tenant claims.
 * - Persist domain events to a transactional outbox table inside the same ACID
 *   transaction (never rely solely on in-process event publication).
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type {
  BatchId,
  BatchLinkedMovementRef,
} from '../../../../src/shared/batchInventory.ts';
import type {
  InventoryPostingId,
  InventoryTransactionId,
  InventoryTransactionType,
  StockMovementId,
  StockMovementRecord,
  StockTransactionRecord,
} from '../../../../src/shared/inventory.ts';
import type { TenantId } from '../../../../src/shared/security.ts';

export interface LedgerLockKey {
  /**
   * Canonical lock ordering prefix so acquisition always follows a global
   * total order across idempotency, reversal, product, and batch scopes
   * (deadlock-free).
   */
  readonly scope: 'idempotency' | 'reversal' | 'product' | 'batch';
  readonly tenantId: TenantId;
  readonly resourceId: string;
}

/** Deterministic global lock key string with hierarchical namespace prefix. */
export function buildLedgerLockKeyString(key: LedgerLockKey): string {
  const rank =
    key.scope === 'idempotency'
      ? '0'
      : key.scope === 'reversal'
        ? '1'
        : key.scope === 'product'
          ? '2'
          : '3';
  return `${rank}:${JSON.stringify([key.scope, key.tenantId, key.resourceId])}`;
}

/** Sort and deduplicate lock keys into a single total acquisition order. */
export function sortAndDedupeLedgerLocks(keys: readonly LedgerLockKey[]): readonly LedgerLockKey[] {
  const byCanonical = new Map<string, LedgerLockKey>();
  for (const key of keys) {
    const canonical = buildLedgerLockKeyString(key);
    if (!byCanonical.has(canonical)) {
      byCanonical.set(canonical, key);
    }
  }
  return [...byCanonical.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, key]) => key);
}

/**
 * Durable idempotency record shape compatible with `server/db/types.ts`
 * `IdempotencyRecordContract`.
 */
export interface LedgerIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operation: string;
  readonly idempotencyKey: string;
  readonly scopedKey: string;
  readonly requestHash: string;
  readonly transactionId: InventoryTransactionId;
  readonly postingId: InventoryPostingId;
  readonly responsePayloadJson: string;
  readonly createdAt: string;
}

export interface LedgerTransactionFilter {
  readonly transactionType?: InventoryTransactionType;
  readonly limit?: number;
  readonly offset?: number;
}

export interface LedgerMovementFilter {
  readonly productId?: ProductId;
  readonly transactionId?: InventoryTransactionId;
  readonly limit?: number;
  readonly offset?: number;
}

export interface LedgerPagedResult<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

/**
 * Single atomic commit payload for a posted inventory transaction.
 * Either the entire bundle commits together, or nothing is persisted.
 */
export interface LedgerCommitBundle {
  readonly transaction: StockTransactionRecord;
  readonly movements: readonly StockMovementRecord[];
  /** Optional batch-linked movement legs committed atomically with parent movements (P3.4.3). */
  readonly batchLegs?: readonly BatchLinkedMovementRef[];
  readonly idempotencyRecord: LedgerIdempotencyRecord;
  readonly openingStockScopeKeys: readonly string[];
}

/**
 * Scoped transactional view passed into `StockLedgerRepository.runInTransaction`.
 * Reads reflect committed state plus any prior work inside the locked boundary.
 */
export interface LedgerTransactionSession {
  getIdempotencyRecord(
    tenantId: TenantId,
    scopedKey: string,
  ): Promise<LedgerIdempotencyRecord | null>;

  getPostedTransactionById(
    tenantId: TenantId,
    id: InventoryTransactionId,
  ): Promise<StockTransactionRecord | null>;

  getPostedMovementsByTransactionId(
    tenantId: TenantId,
    transactionId: InventoryTransactionId,
  ): Promise<readonly StockMovementRecord[]>;

  getPostedMovementsByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly StockMovementRecord[]>;

  getNextProductSequence(tenantId: TenantId, productId: ProductId): Promise<bigint>;

  hasOpeningStockPosted(tenantId: TenantId, openingScopeKey: string): Promise<boolean>;

  findReversalTransactionId(
    tenantId: TenantId,
    originalTransactionId: InventoryTransactionId,
  ): Promise<InventoryTransactionId | null>;

  getBatchLegsByTransactionId(
    tenantId: TenantId,
    transactionId: InventoryTransactionId,
  ): Promise<readonly BatchLinkedMovementRef[]>;

  getBatchLegsByBatchId(
    tenantId: TenantId,
    batchId: BatchId,
  ): Promise<readonly BatchLinkedMovementRef[]>;

  /**
   * Stage and atomically persist the complete posted transaction, its immutable
   * movements, optional batch-linked movement legs, opening-stock uniqueness
   * markers, reversal index link, and idempotency record together.
   */
  commitPostedBundle(bundle: LedgerCommitBundle): Promise<void>;
}

/**
 * Append-only immutable stock ledger repository port.
 * Intentionally provides NO update or delete operations on posted records.
 */
export interface StockLedgerRepository {
  /** Execute `work` inside an atomic, lock-ordered transaction boundary. */
  runInTransaction<T>(
    lockKeys: readonly LedgerLockKey[],
    work: (session: LedgerTransactionSession) => Promise<T>,
  ): Promise<T>;

  getPostedTransactionById(
    tenantId: TenantId,
    id: InventoryTransactionId,
  ): Promise<StockTransactionRecord | null>;

  getPostedMovementById(
    tenantId: TenantId,
    id: StockMovementId,
  ): Promise<StockMovementRecord | null>;

  listPostedTransactions(
    tenantId: TenantId,
    filter?: LedgerTransactionFilter,
  ): Promise<LedgerPagedResult<StockTransactionRecord>>;

  listPostedMovements(
    tenantId: TenantId,
    filter?: LedgerMovementFilter,
  ): Promise<LedgerPagedResult<StockMovementRecord>>;

  getPostedMovementsByTransactionId(
    tenantId: TenantId,
    transactionId: InventoryTransactionId,
  ): Promise<readonly StockMovementRecord[]>;

  getPostedMovementsByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly StockMovementRecord[]>;

  findReversalTransactionId(
    tenantId: TenantId,
    originalTransactionId: InventoryTransactionId,
  ): Promise<InventoryTransactionId | null>;

  getBatchLegsByTransactionId(
    tenantId: TenantId,
    transactionId: InventoryTransactionId,
  ): Promise<readonly BatchLinkedMovementRef[]>;

  getBatchLegsByMovementId(
    tenantId: TenantId,
    movementId: StockMovementId,
  ): Promise<readonly BatchLinkedMovementRef[]>;

  getBatchLegsByBatchId(
    tenantId: TenantId,
    batchId: BatchId,
  ): Promise<readonly BatchLinkedMovementRef[]>;
}
