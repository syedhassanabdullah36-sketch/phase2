/**
 * Database-independent BatchBalanceProjectionRepository port interface (P3.4.4).
 *
 * SCOPE BOUNDARIES:
 * - Read-optimized derived batch-level stock balance projection ONLY.
 * - The P3.3/P3.4.3 immutable stock ledger remains the SOLE authoritative source
 *   of stock history and batch-linked movement legs.
 * - Never modifies or deletes authoritative ledger records or posts movements.
 * - Does NOT implement FEFO allocation, expiry automation, quarantine/release
 *   workflows, AvailabilityTransfer posting, reservations, or multi-warehouse.
 *
 * FUTURE POSTGRESQL/DRIZZLE ADAPTER REQUIREMENTS:
 * - PRIMARY KEY (tenant_id, product_id, batch_id) on batch_balance_projections.
 * - UNIQUE (tenant_id, projection_name, batch_id, movement_id) on
 *   batch_processed_movements.
 * - COMPOSITE FK (tenant_id, product_id, batch_id) REFERENCES
 *   product_batches(tenant_id, product_id, id).
 * - CHECK (on_hand_qty = available_qty + unavailable_qty).
 * - CHECK (available_qty >= 0 AND unavailable_qty >= 0) while NegativeStockPolicy.Deny holds.
 * - Execute incremental updates and checkpoint advancement inside ONE ACID transaction
 *   with row-level lock (`SELECT ... FOR UPDATE`) per (tenant_id, product_id, batch_id).
 * - Execute full rebuilds under a consistent `REPEATABLE READ` snapshot (or explicit
 *   `sequence <= sourceMaxSequence` boundary) with advisory lock coordination.
 * - Enforce PostgreSQL Row-Level Security (RLS) using verified tenant claims.
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { UnitId } from '../../../../src/shared/catalogueTaxonomy.ts';
import type { BatchId } from '../../../../src/shared/batchInventory.ts';
import type { InventoryTransactionId, StockMovementId } from '../../../../src/shared/inventory.ts';
import type { ActorId, TenantId } from '../../../../src/shared/security.ts';

export const BATCH_PROJECTION_NAME = 'core_batch_stock_balance_v1' as const;
export const BATCH_PROJECTION_SCHEMA_VERSION = 1 as const;

export interface ProjectedBatchBalanceRecord {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly baseUnitId: UnitId;
  /** Non-negative scaled integer string (QUANTITY_SCALE = 1000). */
  readonly availableQty: string;
  /** Non-negative scaled integer string (QUANTITY_SCALE = 1000). */
  readonly unavailableQty: string;
  /** Derived exact BigInt sum: availableQty + unavailableQty. */
  readonly onHandQty: string;
  readonly projectionName: string;
  readonly projectionSchemaVersion: number;
  readonly lastProcessedMovementId: StockMovementId | null;
  /** Monotonic BigInt parent ledger movement sequence string. */
  readonly lastProcessedSequence: string | null;
  readonly lastTransactionId: InventoryTransactionId | null;
  readonly processedMovementCount: number;
  readonly lastRebuildId: string | null;
  readonly lastRebuildSourceMaxSequence: string | null;
  readonly lastRepairReason: string | null;
  readonly version: number;
  readonly updatedAt: string;
  readonly updatedBy: ActorId;
}

export interface BatchProcessedMovementMarker {
  readonly tenantId: TenantId;
  readonly projectionName: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly movementId: StockMovementId;
  readonly transactionId: InventoryTransactionId;
  /** Authoritative parent ledger movement sequence string. */
  readonly sequence: string;
  readonly processedAt: string;
}

export interface BatchProjectionRebuildRecord {
  readonly rebuildId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly projectionName: string;
  readonly projectionSchemaVersion: number;
  /** Explicit upper sequence cutoff applied during rebuild (null if no movements in scope). */
  readonly sourceMaxSequence: string | null;
  readonly requestedUpToSequence: string | null;
  readonly processedMovementCount: number;
  readonly previousBalanceVersion: number | null;
  readonly repairedFromDiscrepancies: readonly string[];
  readonly repairReason: string | null;
  readonly rebuiltAt: string;
  readonly rebuiltBy: ActorId;
}

export interface BatchProjectionCommitBundle {
  readonly balance: ProjectedBatchBalanceRecord;
  readonly processedMarkers: readonly BatchProcessedMovementMarker[];
}

export interface BatchProjectionRebuildBundle {
  /** Null only when authoritative ledger has zero posted batch legs for this batch up to cutoff. */
  readonly balance: ProjectedBatchBalanceRecord | null;
  readonly processedMarkers: readonly BatchProcessedMovementMarker[];
  readonly rebuildRecord: BatchProjectionRebuildRecord;
}

export interface BatchProjectionTransactionSession {
  getBalance(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<ProjectedBatchBalanceRecord | null>;

  hasProcessedMovement(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
    movementId: StockMovementId,
  ): Promise<boolean>;

  getProcessedMarkers(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<readonly BatchProcessedMovementMarker[]>;

  /** Atomically commit incremental batch balance update, checkpoint, and processed markers. */
  commitIncremental(bundle: BatchProjectionCommitBundle): Promise<void>;

  /**
   * Atomically replace a batch's projection state, processed-movement markers,
   * and append a traceable rebuild record from a clean reconstruction.
   */
  replaceForRebuild(bundle: BatchProjectionRebuildBundle): Promise<void>;
}

export interface BatchBalanceProjectionRepository {
  /**
   * Serialize and execute projection reads/writes atomically for one
   * `(tenantId, productId, batchId)` using canonical P3.4.3 lock ordering.
   */
  runInBatchProjectionTransaction<T>(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
    work: (session: BatchProjectionTransactionSession) => Promise<T>,
  ): Promise<T>;

  getBalance(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<ProjectedBatchBalanceRecord | null>;

  listBalancesByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly ProjectedBatchBalanceRecord[]>;

  listBalancesByTenant(tenantId: TenantId): Promise<readonly ProjectedBatchBalanceRecord[]>;

  getProcessedMarkers(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<readonly BatchProcessedMovementMarker[]>;

  getRebuildHistory(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<readonly BatchProjectionRebuildRecord[]>;
}
