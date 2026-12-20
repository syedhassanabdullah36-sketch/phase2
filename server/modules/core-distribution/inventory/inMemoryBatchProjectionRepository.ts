/**
 * EXPLICITLY NON-PRODUCTION in-memory BatchBalanceProjectionRepository adapter (P3.4.4).
 *
 * Reuses P3.4.3 canonical lock ordering (`sortAndDedupeLedgerLocks` &
 * `buildLedgerLockKeyString`) rather than introducing a second lock-ordering
 * framework.
 *
 * EXPLICIT LIMITATIONS (do NOT treat as production ACID guarantees):
 * - Single-process ephemeral memory only; all state is lost on restart.
 * - Async FIFO mutexes serialize calls inside ONE Node.js event loop only;
 *   they provide ZERO multi-process or distributed locking guarantees.
 * - Rollback is simulated via synchronous compensating state restoration inside
 *   `try/catch` (no durable WAL, crash recovery, MVCC REPEATABLE READ snapshots
 *   across ledger and projection stores, PostgreSQL UNIQUE constraints, or RLS).
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type { BatchId } from '../../../../src/shared/batchInventory.ts';
import {
  InventoryError,
  InventoryErrorCode,
  type StockMovementId,
} from '../../../../src/shared/inventory.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import {
  BATCH_PROJECTION_NAME,
  type BatchBalanceProjectionRepository,
  type BatchProcessedMovementMarker,
  type BatchProjectionCommitBundle,
  type BatchProjectionRebuildBundle,
  type BatchProjectionRebuildRecord,
  type BatchProjectionTransactionSession,
  type ProjectedBatchBalanceRecord,
} from './batchProjectionRepository.ts';
import {
  buildLedgerLockKeyString,
  sortAndDedupeLedgerLocks,
  type LedgerLockKey,
} from './repository.ts';

export interface InMemoryBatchProjectionFaultHooks {
  readonly beforeCommit?: () => void | Promise<void>;
  readonly failAfterBalanceWriteBeforeCheckpoint?: boolean;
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

function freezeBalance(rec: ProjectedBatchBalanceRecord): ProjectedBatchBalanceRecord {
  return Object.freeze({ ...rec });
}

function freezeMarker(rec: BatchProcessedMovementMarker): BatchProcessedMovementMarker {
  return Object.freeze({ ...rec });
}

function freezeRebuild(rec: BatchProjectionRebuildRecord): BatchProjectionRebuildRecord {
  return Object.freeze({
    ...rec,
    repairedFromDiscrepancies: Object.freeze([...rec.repairedFromDiscrepancies]),
  });
}

function batchCompositeKey(productId: ProductId, batchId: BatchId): string {
  return JSON.stringify([BATCH_PROJECTION_NAME, productId, batchId]);
}

interface TenantBatchProjectionState {
  readonly balances: Map<string, ProjectedBatchBalanceRecord>;
  readonly markersByBatchKey: Map<string, BatchProcessedMovementMarker[]>;
  readonly rebuildHistoryByBatchKey: Map<string, BatchProjectionRebuildRecord[]>;
}

function createTenantState(): TenantBatchProjectionState {
  return {
    balances: new Map(),
    markersByBatchKey: new Map(),
    rebuildHistoryByBatchKey: new Map(),
  };
}

export class InMemoryBatchBalanceProjectionRepository
  implements BatchBalanceProjectionRepository
{
  /** Explicit safeguard flag identifying this as a non-production test adapter. */
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, TenantBatchProjectionState>();
  private readonly locks = new Map<string, AsyncMutex>();
  private faultHooks: InMemoryBatchProjectionFaultHooks;

  constructor(options: { readonly faultHooks?: InMemoryBatchProjectionFaultHooks } = {}) {
    this.faultHooks = options.faultHooks ?? {};
  }

  setFaultHooks(hooks: InMemoryBatchProjectionFaultHooks): void {
    this.faultHooks = hooks;
  }

  /**
   * TEST-ONLY helper simulating corrupted projection storage (drift, negative
   * qty, corrupted checkpoint, wrong identity/schema version) without touching
   * the authoritative ledger.
   */
  __testOnlyOverwriteBalance(balance: ProjectedBatchBalanceRecord): void {
    const state = this.getTenantState(balance.tenantId);
    state.balances.set(batchCompositeKey(balance.productId, balance.batchId), freezeBalance(balance));
  }

  /** TEST-ONLY helper removing a projection record while keeping markers (corrupted state). */
  __testOnlyDeleteBalanceOnly(tenantId: TenantId, productId: ProductId, batchId: BatchId): void {
    this.byTenant.get(tenantId)?.balances.delete(batchCompositeKey(productId, batchId));
  }

  /** TEST-ONLY helper injecting a duplicate or unexpected processed-movement marker. */
  __testOnlyInjectProcessedMarker(marker: BatchProcessedMovementMarker): void {
    const state = this.getTenantState(marker.tenantId);
    const key = batchCompositeKey(marker.productId, marker.batchId);
    const list = state.markersByBatchKey.get(key) ?? [];
    list.push(freezeMarker(marker));
    state.markersByBatchKey.set(key, list);
  }

  /** TEST-ONLY helper inspecting currently allocated lock count (release verification). */
  __testOnlyGetActiveLockCount(): number {
    return this.activeLockCount;
  }

  private activeLockCount = 0;

  private getTenantState(tenantId: TenantId): TenantBatchProjectionState {
    let state = this.byTenant.get(tenantId);
    if (!state) {
      state = createTenantState();
      this.byTenant.set(tenantId, state);
    }
    return state;
  }

  private getMutex(lockKeyString: string): AsyncMutex {
    let mutex = this.locks.get(lockKeyString);
    if (!mutex) {
      mutex = new AsyncMutex();
      this.locks.set(lockKeyString, mutex);
    }
    return mutex;
  }

  private applyIncrementalWithRollback(bundle: BatchProjectionCommitBundle): void {
    const { balance, processedMarkers } = bundle;
    const state = this.getTenantState(balance.tenantId);
    const key = batchCompositeKey(balance.productId, balance.batchId);

    const prevBalance = state.balances.get(key);
    const prevMarkers = state.markersByBatchKey.get(key) ?? [];
    const existingIdSet = new Set(prevMarkers.map((m) => m.movementId));

    for (const marker of processedMarkers) {
      if (
        marker.tenantId !== balance.tenantId ||
        marker.productId !== balance.productId ||
        marker.batchId !== balance.batchId
      ) {
        throw new InventoryError(
          InventoryErrorCode.TenantMismatch,
          'Processed marker scope does not match batch projection balance scope.',
        );
      }
      if (existingIdSet.has(marker.movementId)) {
        throw new InventoryError(
          InventoryErrorCode.InvariantViolation,
          `Movement "${marker.movementId}" was already applied to batch projection "${balance.batchId}".`,
        );
      }
      existingIdSet.add(marker.movementId);
    }

    const nextMarkers = [...prevMarkers];

    try {
      // Stage balance write first so simulated post-balance/pre-checkpoint fault tests real rollback.
      state.balances.set(key, freezeBalance(balance));
      if (this.faultHooks.failAfterBalanceWriteBeforeCheckpoint) {
        throw new Error('Simulated failure after balance write before checkpoint commit.');
      }

      for (let i = 0; i < processedMarkers.length; i += 1) {
        if (this.faultHooks.failAfterMarkerIndex === i) {
          throw new Error('Simulated mid-batch-projection marker persistence failure.');
        }
        nextMarkers.push(freezeMarker(processedMarkers[i]));
      }
      state.markersByBatchKey.set(key, nextMarkers);
    } catch (err) {
      // Exact compensating rollback: neither balance, checkpoint, nor markers advance on failure.
      if (prevBalance) {
        state.balances.set(key, prevBalance);
      } else {
        state.balances.delete(key);
      }
      if (prevMarkers.length > 0) {
        state.markersByBatchKey.set(key, prevMarkers);
      } else {
        state.markersByBatchKey.delete(key);
      }
      throw err;
    }
  }

  private applyRebuildWithRollback(bundle: BatchProjectionRebuildBundle): void {
    const { balance, processedMarkers, rebuildRecord } = bundle;
    const state = this.getTenantState(rebuildRecord.tenantId);
    const key = batchCompositeKey(rebuildRecord.productId, rebuildRecord.batchId);

    const prevBalance = state.balances.get(key);
    const prevMarkers = state.markersByBatchKey.get(key);
    const prevHistory = state.rebuildHistoryByBatchKey.get(key) ?? [];

    try {
      if (balance !== null) {
        if (
          balance.tenantId !== rebuildRecord.tenantId ||
          balance.productId !== rebuildRecord.productId ||
          balance.batchId !== rebuildRecord.batchId
        ) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            'Rebuild balance scope does not match rebuildRecord scope.',
          );
        }
        state.balances.set(key, freezeBalance(balance));
      } else {
        state.balances.delete(key);
      }

      if (this.faultHooks.failAfterBalanceWriteBeforeCheckpoint) {
        throw new Error('Simulated rebuild failure after balance replacement before markers commit.');
      }

      const freshMarkers: BatchProcessedMovementMarker[] = [];
      const seen = new Set<StockMovementId>();
      for (let i = 0; i < processedMarkers.length; i += 1) {
        if (this.faultHooks.failAfterMarkerIndex === i) {
          throw new Error('Simulated mid-batch-rebuild marker persistence failure.');
        }
        const m = processedMarkers[i];
        if (
          m.tenantId !== rebuildRecord.tenantId ||
          m.productId !== rebuildRecord.productId ||
          m.batchId !== rebuildRecord.batchId
        ) {
          throw new InventoryError(
            InventoryErrorCode.TenantMismatch,
            'Rebuild marker scope does not match rebuildRecord scope.',
          );
        }
        if (seen.has(m.movementId)) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Duplicate movement "${m.movementId}" detected during batch rebuild commit.`,
          );
        }
        seen.add(m.movementId);
        freshMarkers.push(freezeMarker(m));
      }

      if (freshMarkers.length === 0) {
        state.markersByBatchKey.delete(key);
      } else {
        state.markersByBatchKey.set(key, freshMarkers);
      }
      state.rebuildHistoryByBatchKey.set(key, [...prevHistory, freezeRebuild(rebuildRecord)]);
    } catch (err) {
      if (prevBalance) {
        state.balances.set(key, prevBalance);
      } else {
        state.balances.delete(key);
      }
      if (prevMarkers) {
        state.markersByBatchKey.set(key, prevMarkers);
      } else {
        state.markersByBatchKey.delete(key);
      }
      state.rebuildHistoryByBatchKey.set(key, prevHistory);
      throw err;
    }
  }

  async runInBatchProjectionTransaction<T>(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
    work: (session: BatchProjectionTransactionSession) => Promise<T>,
  ): Promise<T> {
    // Reuse P3.4.3 canonical lock sorting (`product` -> `batch`) to avoid deadlock & duplication.
    const lockKeys: readonly LedgerLockKey[] = sortAndDedupeLedgerLocks([
      { scope: 'product', tenantId, resourceId: productId },
      { scope: 'batch', tenantId, resourceId: batchId },
    ]);
    const releases: Array<() => void> = [];
    for (const key of lockKeys) {
      const release = await this.getMutex(buildLedgerLockKeyString(key)).acquire();
      this.activeLockCount += 1;
      releases.push(() => {
        this.activeLockCount -= 1;
        release();
      });
    }

    let stagedIncremental: BatchProjectionCommitBundle | null = null;
    let stagedRebuild: BatchProjectionRebuildBundle | null = null;

    const session: BatchProjectionTransactionSession = {
      getBalance: async (tId, pId, bId) => {
        const bal = this.byTenant.get(tId)?.balances.get(batchCompositeKey(pId, bId));
        return bal ? freezeBalance(bal) : null;
      },

      hasProcessedMovement: async (tId, pId, bId, movementId) => {
        const list = this.byTenant.get(tId)?.markersByBatchKey.get(batchCompositeKey(pId, bId));
        return list ? list.some((m) => m.movementId === movementId) : false;
      },

      getProcessedMarkers: async (tId, pId, bId) => {
        const list = this.byTenant.get(tId)?.markersByBatchKey.get(batchCompositeKey(pId, bId));
        return list ? list.map(freezeMarker) : [];
      },

      commitIncremental: async (bundle) => {
        if (stagedIncremental || stagedRebuild) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            'Only one batch projection commit bundle may be staged per transaction.',
          );
        }
        stagedIncremental = bundle;
      },

      replaceForRebuild: async (bundle) => {
        if (stagedIncremental || stagedRebuild) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            'Only one batch projection commit bundle may be staged per transaction.',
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
      for (let i = releases.length - 1; i >= 0; i -= 1) {
        releases[i]();
      }
    }
  }

  async getBalance(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<ProjectedBatchBalanceRecord | null> {
    const bal = this.byTenant.get(tenantId)?.balances.get(batchCompositeKey(productId, batchId));
    return bal ? freezeBalance(bal) : null;
  }

  async listBalancesByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly ProjectedBatchBalanceRecord[]> {
    const state = this.byTenant.get(tenantId);
    if (!state) return [];
    return [...state.balances.values()]
      .filter((b) => b.productId === productId)
      .sort((a, b) => (a.batchId < b.batchId ? -1 : a.batchId > b.batchId ? 1 : 0))
      .map(freezeBalance);
  }

  async listBalancesByTenant(tenantId: TenantId): Promise<readonly ProjectedBatchBalanceRecord[]> {
    const state = this.byTenant.get(tenantId);
    if (!state) return [];
    return [...state.balances.values()]
      .sort((a, b) => {
        if (a.productId !== b.productId) return a.productId < b.productId ? -1 : 1;
        return a.batchId < b.batchId ? -1 : a.batchId > b.batchId ? 1 : 0;
      })
      .map(freezeBalance);
  }

  async getProcessedMarkers(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<readonly BatchProcessedMovementMarker[]> {
    const list = this.byTenant.get(tenantId)?.markersByBatchKey.get(batchCompositeKey(productId, batchId));
    return list ? list.map(freezeMarker) : [];
  }

  async getRebuildHistory(
    tenantId: TenantId,
    productId: ProductId,
    batchId: BatchId,
  ): Promise<readonly BatchProjectionRebuildRecord[]> {
    const list = this.byTenant
      .get(tenantId)
      ?.rebuildHistoryByBatchKey.get(batchCompositeKey(productId, batchId));
    return list ? list.map(freezeRebuild) : [];
  }
}
