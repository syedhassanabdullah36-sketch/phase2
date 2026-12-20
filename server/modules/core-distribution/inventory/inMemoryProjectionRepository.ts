/**
 * EXPLICITLY NON-PRODUCTION in-memory StockBalanceProjectionRepository adapter (P3.3.4).
 *
 * Intended strictly for isolated development and deterministic automated tests
 * while PostgreSQL/Drizzle schemas, migrations, and drivers await infra/P2.4
 * reconciliation.
 *
 * EXPLICIT LIMITATIONS (do NOT treat as production ACID guarantees):
 * - Single-process ephemeral memory only; lost on restart.
 * - Async FIFO mutexes serialize calls per (tenantId, productId) inside ONE
 *   Node.js process only — ZERO multi-process or distributed locking.
 * - Does NOT provide durable crash recovery, MVCC REPEATABLE READ snapshots
 *   across ledger and projection stores, PostgreSQL UNIQUE constraints, or RLS.
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import {
  InventoryError,
  InventoryErrorCode,
  type StockMovementId,
} from '../../../../src/shared/inventory.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import {
  PROJECTION_NAME,
  type ProcessedMovementMarker,
  type ProjectedStockBalanceRecord,
  type ProjectionCommitBundle,
  type ProjectionRebuildBundle,
  type ProjectionRebuildRecord,
  type ProjectionTransactionSession,
  type StockBalanceProjectionRepository,
} from './projectionRepository.ts';

export interface InMemoryProjectionFaultHooks {
  readonly beforeCommit?: () => void | Promise<void>;
  readonly failAfterMarkerIndex?: number;
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  async acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.tail;
    this.tail = prev.then(() => next);
    await prev;
    return release;
  }
}

function freezeBalance(rec: ProjectedStockBalanceRecord): ProjectedStockBalanceRecord {
  return Object.freeze({ ...rec });
}

function freezeMarker(rec: ProcessedMovementMarker): ProcessedMovementMarker {
  return Object.freeze({ ...rec });
}

function freezeRebuild(rec: ProjectionRebuildRecord): ProjectionRebuildRecord {
  return Object.freeze({
    ...rec,
    repairedFromDiscrepancies: Object.freeze([...rec.repairedFromDiscrepancies]),
  });
}

function productKey(tenantId: TenantId, productId: ProductId): string {
  return JSON.stringify([PROJECTION_NAME, tenantId, productId]);
}

interface TenantProjectionState {
  readonly balances: Map<ProductId, ProjectedStockBalanceRecord>;
  /** Keyed by productId -> list of processed movement markers (detects duplicate test injection). */
  readonly markersByProduct: Map<ProductId, ProcessedMovementMarker[]>;
  readonly rebuildHistoryByProduct: Map<ProductId, ProjectionRebuildRecord[]>;
}

function createTenantState(): TenantProjectionState {
  return {
    balances: new Map(),
    markersByProduct: new Map(),
    rebuildHistoryByProduct: new Map(),
  };
}

export class InMemoryStockBalanceProjectionRepository implements StockBalanceProjectionRepository {
  /** Explicit safeguard flag identifying this as a non-production test adapter. */
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, TenantProjectionState>();
  private readonly locks = new Map<string, AsyncMutex>();
  private faultHooks: InMemoryProjectionFaultHooks;

  constructor(options: { readonly faultHooks?: InMemoryProjectionFaultHooks } = {}) {
    this.faultHooks = options.faultHooks ?? {};
  }

  setFaultHooks(hooks: InMemoryProjectionFaultHooks): void {
    this.faultHooks = hooks;
  }

  /**
   * TEST-ONLY helper simulating corrupted projection storage so reconciliation
   * tests can verify drift, negative quantity, stale checkpoint, duplicate marker,
   * and schema version mismatch detection without touching the ledger.
   */
  __testOnlyOverwriteBalance(balance: ProjectedStockBalanceRecord): void {
    const state = this.getTenantState(balance.tenantId);
    state.balances.set(balance.productId, freezeBalance(balance));
  }

  /** TEST-ONLY helper simulating a duplicate processed-movement marker in storage. */
  __testOnlyInjectProcessedMarker(marker: ProcessedMovementMarker): void {
    const state = this.getTenantState(marker.tenantId);
    const list = state.markersByProduct.get(marker.productId) ?? [];
    list.push(freezeMarker(marker));
    state.markersByProduct.set(marker.productId, list);
  }

  private getTenantState(tenantId: TenantId): TenantProjectionState {
    let state = this.byTenant.get(tenantId);
    if (!state) {
      state = createTenantState();
      this.byTenant.set(tenantId, state);
    }
    return state;
  }

  private getMutex(key: string): AsyncMutex {
    let mutex = this.locks.get(key);
    if (!mutex) {
      mutex = new AsyncMutex();
      this.locks.set(key, mutex);
    }
    return mutex;
  }

  private applyIncrementalWithRollback(bundle: ProjectionCommitBundle): void {
    const { balance, processedMarkers } = bundle;
    const state = this.getTenantState(balance.tenantId);

    const prevBalance = state.balances.get(balance.productId);
    const existingMarkers = state.markersByProduct.get(balance.productId) ?? [];
    const existingIdSet = new Set(existingMarkers.map((m) => m.movementId));

    for (const marker of processedMarkers) {
      if (marker.tenantId !== balance.tenantId || marker.productId !== balance.productId) {
        throw new InventoryError(
          InventoryErrorCode.TenantMismatch,
          'Processed marker scope does not match projection balance scope.',
        );
      }
      if (existingIdSet.has(marker.movementId)) {
        throw new InventoryError(
          InventoryErrorCode.InvariantViolation,
          `Movement "${marker.movementId}" was already applied to projection.`,
        );
      }
      existingIdSet.add(marker.movementId);
    }

    const addedCount = processedMarkers.length;
    const nextMarkers = [...existingMarkers];

    try {
      for (let i = 0; i < processedMarkers.length; i += 1) {
        if (this.faultHooks.failAfterMarkerIndex === i) {
          throw new Error('Simulated mid-projection persistence failure.');
        }
        nextMarkers.push(freezeMarker(processedMarkers[i]));
      }
      state.markersByProduct.set(balance.productId, nextMarkers);
      state.balances.set(balance.productId, freezeBalance(balance));
    } catch (err) {
      // Exact rollback: neither checkpoint, balance, nor markers advance on failure.
      if (prevBalance) {
        state.balances.set(balance.productId, prevBalance);
      } else {
        state.balances.delete(balance.productId);
      }
      state.markersByProduct.set(balance.productId, existingMarkers);
      if (existingMarkers.length === 0 && addedCount >= 0) {
        state.markersByProduct.delete(balance.productId);
      }
      throw err;
    }
  }

  private applyRebuildWithRollback(bundle: ProjectionRebuildBundle): void {
    const { balance, processedMarkers, rebuildRecord } = bundle;
    const state = this.getTenantState(rebuildRecord.tenantId);

    const prevBalance = state.balances.get(rebuildRecord.productId);
    const prevMarkers = state.markersByProduct.get(rebuildRecord.productId);
    const prevHistory = state.rebuildHistoryByProduct.get(rebuildRecord.productId) ?? [];

    try {
      const freshMarkers: ProcessedMovementMarker[] = [];
      const seen = new Set<StockMovementId>();
      for (let i = 0; i < processedMarkers.length; i += 1) {
        if (this.faultHooks.failAfterMarkerIndex === i) {
          throw new Error('Simulated mid-rebuild persistence failure.');
        }
        const m = processedMarkers[i];
        if (seen.has(m.movementId)) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Duplicate movement "${m.movementId}" detected during rebuild commit.`,
          );
        }
        seen.add(m.movementId);
        freshMarkers.push(freezeMarker(m));
      }

      if (balance === null) {
        state.balances.delete(rebuildRecord.productId);
      } else {
        state.balances.set(rebuildRecord.productId, freezeBalance(balance));
      }
      if (freshMarkers.length === 0) {
        state.markersByProduct.delete(rebuildRecord.productId);
      } else {
        state.markersByProduct.set(rebuildRecord.productId, freshMarkers);
      }
      state.rebuildHistoryByProduct.set(rebuildRecord.productId, [
        ...prevHistory,
        freezeRebuild(rebuildRecord),
      ]);
    } catch (err) {
      if (prevBalance) {
        state.balances.set(rebuildRecord.productId, prevBalance);
      } else {
        state.balances.delete(rebuildRecord.productId);
      }
      if (prevMarkers) {
        state.markersByProduct.set(rebuildRecord.productId, prevMarkers);
      } else {
        state.markersByProduct.delete(rebuildRecord.productId);
      }
      state.rebuildHistoryByProduct.set(rebuildRecord.productId, prevHistory);
      throw err;
    }
  }

  async runInProjectionTransaction<T>(
    tenantId: TenantId,
    productId: ProductId,
    work: (session: ProjectionTransactionSession) => Promise<T>,
  ): Promise<T> {
    const release = await this.getMutex(productKey(tenantId, productId)).acquire();
    let stagedIncremental: ProjectionCommitBundle | null = null;
    let stagedRebuild: ProjectionRebuildBundle | null = null;

    const session: ProjectionTransactionSession = {
      getBalance: async (tId, pId) => {
        const bal = this.byTenant.get(tId)?.balances.get(pId);
        return bal ? freezeBalance(bal) : null;
      },

      hasProcessedMovement: async (tId, pId, movementId) => {
        const list = this.byTenant.get(tId)?.markersByProduct.get(pId);
        return list ? list.some((m) => m.movementId === movementId) : false;
      },

      getProcessedMovementIds: async (tId, pId) => {
        const list = this.byTenant.get(tId)?.markersByProduct.get(pId);
        return list ? list.map((m) => m.movementId) : [];
      },

      commitIncremental: async (bundle) => {
        if (stagedIncremental || stagedRebuild) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            'Only one projection commit bundle may be staged per transaction.',
          );
        }
        stagedIncremental = bundle;
      },

      replaceForRebuild: async (bundle) => {
        if (stagedIncremental || stagedRebuild) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            'Only one projection commit bundle may be staged per transaction.',
          );
        }
        stagedRebuild = bundle;
      },
    };

    try {
      const result = await work(session);
      if (stagedIncremental || stagedRebuild) {
        if (this.faultHooks.beforeCommit) {
          await this.faultHooks.beforeCommit();
        }
        if (stagedIncremental) {
          this.applyIncrementalWithRollback(stagedIncremental);
        } else if (stagedRebuild) {
          this.applyRebuildWithRollback(stagedRebuild);
        }
      }
      return result;
    } finally {
      release();
    }
  }

  async getBalance(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<ProjectedStockBalanceRecord | null> {
    const bal = this.byTenant.get(tenantId)?.balances.get(productId);
    return bal ? freezeBalance(bal) : null;
  }

  async listBalances(tenantId: TenantId): Promise<readonly ProjectedStockBalanceRecord[]> {
    const state = this.byTenant.get(tenantId);
    if (!state) return [];
    return [...state.balances.values()]
      .sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0))
      .map(freezeBalance);
  }

  async getProcessedMovementIds(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly StockMovementId[]> {
    const list = this.byTenant.get(tenantId)?.markersByProduct.get(productId);
    return list ? list.map((m) => m.movementId) : [];
  }

  async getProcessedMarkerCount(
    tenantId: TenantId,
    productId: ProductId,
    movementId: StockMovementId,
  ): Promise<number> {
    const list = this.byTenant.get(tenantId)?.markersByProduct.get(productId);
    if (!list) return 0;
    let count = 0;
    for (const m of list) {
      if (m.movementId === movementId) count += 1;
    }
    return count;
  }

  async getRebuildHistory(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly ProjectionRebuildRecord[]> {
    const list = this.byTenant.get(tenantId)?.rebuildHistoryByProduct.get(productId);
    return list ? list.map(freezeRebuild) : [];
  }
}
