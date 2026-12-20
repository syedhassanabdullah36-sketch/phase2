/**
 * Database-independent StockBalanceProjectionRepository port interface (P3.3.4).
 *
 * SCOPE BOUNDARIES:
 * - Read-optimized derived balance projection ONLY.
 * - The P3.3.3 stock ledger remains the SOLE authoritative source of stock history.
 * - No edits or deletes to authoritative ledger records.
 * - No reservations, multi-warehouse, batch/FEFO, or allocation semantics.
 *
 * FUTURE POSTGRESQL/DRIZZLE ADAPTER REQUIREMENTS:
 * - PRIMARY KEY (tenant_id, product_id) on stock_balance_projections.
 * - UNIQUE (tenant_id, projection_name, movement_id) on processed_movements.
 * - CHECK (on_hand_qty = available_qty + unavailable_qty).
 * - CHECK (available_qty >= 0 AND unavailable_qty >= 0) while NegativeStockPolicy.Deny holds.
 * - Execute incremental updates and checkpoint advancement inside ONE ACID transaction
 *   with row-level lock (`SELECT ... FOR UPDATE`) per (tenant_id, product_id).
 * - Execute full rebuilds under a consistent `REPEATABLE READ` snapshot (or explicit
 *   `sequence <= snapshotMaxSequence` boundary) paired with advisory lock coordination
 *   against concurrent incremental workers.
 * - Enforce PostgreSQL Row-Level Security (RLS) using verified tenant claims.
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { StockBalanceRecord, StockMovementId } from '../../../../src/shared/inventory.ts';
import type { ActorId, TenantId } from '../../../../src/shared/security.ts';

export const PROJECTION_NAME = 'core_stock_balance_v1' as const;
export const PROJECTION_SCHEMA_VERSION = 1 as const;

export interface ProjectedStockBalanceRecord extends StockBalanceRecord {
  readonly projectionName: string;
  readonly projectionSchemaVersion: number;
  readonly lastProcessedMovementId: StockMovementId | null;
  /** Monotonic BigInt ledger sequence string of the last processed movement. */
  readonly lastProcessedSequence: string | null;
  readonly processedMovementCount: number;
  readonly lastRebuildId: string | null;
  readonly lastRebuildSourceMaxSequence: string | null;
  readonly lastRepairReason: string | null;
}

export interface ProcessedMovementMarker {
  readonly tenantId: TenantId;
  readonly projectionName: string;
  readonly productId: ProductId;
  readonly movementId: StockMovementId;
  readonly transactionId: string;
  readonly sequence: string;
  readonly processedAt: string;
}

export interface ProjectionRebuildRecord {
  readonly rebuildId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly projectionName: string;
  readonly projectionSchemaVersion: number;
  readonly sourceMaxSequence: string | null;
  readonly processedMovementCount: number;
  readonly previousBalanceVersion: number | null;
  readonly repairedFromDiscrepancies: readonly string[];
  readonly repairReason: string | null;
  readonly rebuiltAt: string;
  readonly rebuiltBy: ActorId;
}

export interface ProjectionCommitBundle {
  readonly balance: ProjectedStockBalanceRecord;
  readonly processedMarkers: readonly ProcessedMovementMarker[];
}

export interface ProjectionRebuildBundle {
  /** Null only when authoritative ledger has zero posted movements for the product. */
  readonly balance: ProjectedStockBalanceRecord | null;
  readonly processedMarkers: readonly ProcessedMovementMarker[];
  readonly rebuildRecord: ProjectionRebuildRecord;
}

export interface ProjectionTransactionSession {
  getBalance(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<ProjectedStockBalanceRecord | null>;

  hasProcessedMovement(
    tenantId: TenantId,
    productId: ProductId,
    movementId: StockMovementId,
  ): Promise<boolean>;

  getProcessedMovementIds(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly StockMovementId[]>;

  /** Atomically commit incremental balance update, checkpoint, and processed markers. */
  commitIncremental(bundle: ProjectionCommitBundle): Promise<void>;

  /**
   * Atomically replace a product's projection state, processed-movement set,
   * and append a traceable rebuild record from a clean reconstruction.
   */
  replaceForRebuild(bundle: ProjectionRebuildBundle): Promise<void>;
}

export interface StockBalanceProjectionRepository {
  /** Serialize and execute projection reads/writes atomically for one (tenantId, productId). */
  runInProjectionTransaction<T>(
    tenantId: TenantId,
    productId: ProductId,
    work: (session: ProjectionTransactionSession) => Promise<T>,
  ): Promise<T>;

  getBalance(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<ProjectedStockBalanceRecord | null>;

  listBalances(tenantId: TenantId): Promise<readonly ProjectedStockBalanceRecord[]>;

  getProcessedMovementIds(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly StockMovementId[]>;

  getProcessedMarkerCount(
    tenantId: TenantId,
    productId: ProductId,
    movementId: StockMovementId,
  ): Promise<number>;

  getRebuildHistory(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly ProjectionRebuildRecord[]>;
}
