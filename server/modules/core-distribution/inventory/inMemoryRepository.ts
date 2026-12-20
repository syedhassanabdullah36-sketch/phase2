/**
 * EXPLICITLY NON-PRODUCTION in-memory StockLedgerRepository adapter (P3.3.3).
 *
 * Intended strictly for isolated development and deterministic automated tests
 * while PostgreSQL/Drizzle schemas, migrations, and drivers await P2.4/infra
 * reconciliation.
 *
 * EXPLICIT LIMITATIONS (do NOT treat as production ACID guarantees):
 * - Single-process ephemeral memory only; all state is lost on restart.
 * - Async FIFO mutexes serialize concurrent calls inside ONE Node.js event loop
 *   only; they provide ZERO multi-process or distributed locking.
 * - Rollback is simulated via a staged commit buffer applied synchronously at
 *   transaction completion (zero partial writes visible on error).
 * - Does NOT provide durable crash recovery, PostgreSQL UNIQUE indexes,
 *   transactional outbox delivery, or database Row-Level Security (RLS).
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type {
  BatchId,
  BatchLinkedMovementRef,
} from '../../../../src/shared/batchInventory.ts';
import {
  InventoryError,
  InventoryErrorCode,
  InventoryTransactionStatus,
  InventoryTransactionType,
  type InventoryTransactionId,
  type StockMovementId,
  type StockMovementRecord,
  type StockTransactionRecord,
} from '../../../../src/shared/inventory.ts';
import type { TenantId } from '../../../../src/shared/security.ts';
import {
  buildLedgerLockKeyString,
  sortAndDedupeLedgerLocks,
  type LedgerCommitBundle,
  type LedgerIdempotencyRecord,
  type LedgerLockKey,
  type LedgerMovementFilter,
  type LedgerPagedResult,
  type LedgerTransactionFilter,
  type LedgerTransactionSession,
  type StockLedgerRepository,
} from './repository.ts';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Optional fault-injection hook strictly for testing rollback & atomicity
 * under simulated persistence failures.
 */
export interface InMemoryLedgerFaultHooks {
  readonly beforeCommit?: (bundle: LedgerCommitBundle) => void | Promise<void>;
  readonly midCommitAfterMovementIndex?: number;
  readonly midCommitAfterBatchLegIndex?: number;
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

function deepFreezeTx(tx: StockTransactionRecord): StockTransactionRecord {
  return Object.freeze({
    ...tx,
    movementIds: Object.freeze([...tx.movementIds]),
  });
}

function deepFreezeMovement(mv: StockMovementRecord): StockMovementRecord {
  const trace = mv.packagingTrace
    ? Object.freeze({
        ...mv.packagingTrace,
        snapshot: Object.freeze({
          ...mv.packagingTrace.snapshot,
          baseQtyPerPackage: Object.freeze({
            ...mv.packagingTrace.snapshot.baseQtyPerPackage,
          }),
        }),
      })
    : null;
  const warehouseAttribution = mv.warehouseAttribution
    ? mv.warehouseAttribution.mode === 'attributed'
      ? Object.freeze({
          mode: 'attributed' as const,
          warehouseRef: Object.freeze({
            tenantId: mv.warehouseAttribution.warehouseRef.tenantId,
            warehouseId: mv.warehouseAttribution.warehouseRef.warehouseId,
          }),
        })
      : Object.freeze({ mode: 'legacy_unassigned' as const, warehouseRef: null })
    : undefined;
  return Object.freeze({
    ...mv,
    packagingTrace: trace,
    ...(warehouseAttribution !== undefined ? { warehouseAttribution } : {}),
  });
}

function deepFreezeIdempotency(rec: LedgerIdempotencyRecord): LedgerIdempotencyRecord {
  return Object.freeze({ ...rec });
}

function deepFreezeBatchLeg(leg: BatchLinkedMovementRef): BatchLinkedMovementRef {
  return Object.freeze({ ...leg });
}

interface TenantLedgerState {
  readonly transactions: Map<InventoryTransactionId, StockTransactionRecord>;
  readonly transactionOrder: InventoryTransactionId[];
  readonly movements: Map<StockMovementId, StockMovementRecord>;
  readonly movementOrder: StockMovementId[];
  readonly movementIdsByTx: Map<InventoryTransactionId, StockMovementId[]>;
  readonly movementIdsByProduct: Map<ProductId, StockMovementId[]>;
  readonly sequenceByProduct: Map<ProductId, bigint>;
  readonly openingScopeKeys: Set<string>;
  /** Separate immutable index linking originalTransactionId -> reversalTransactionId. */
  readonly reversalIndex: Map<InventoryTransactionId, InventoryTransactionId>;
  /** Immutable batch-linked movement legs (P3.4.3). */
  readonly batchLegsByTx: Map<InventoryTransactionId, BatchLinkedMovementRef[]>;
  readonly batchLegsByMovement: Map<StockMovementId, BatchLinkedMovementRef[]>;
  readonly batchLegsByBatch: Map<BatchId, BatchLinkedMovementRef[]>;
  readonly idempotency: Map<string, LedgerIdempotencyRecord>;
}

function createTenantState(): TenantLedgerState {
  return {
    transactions: new Map(),
    transactionOrder: [],
    movements: new Map(),
    movementOrder: [],
    movementIdsByTx: new Map(),
    movementIdsByProduct: new Map(),
    sequenceByProduct: new Map(),
    openingScopeKeys: new Set(),
    reversalIndex: new Map(),
    batchLegsByTx: new Map(),
    batchLegsByMovement: new Map(),
    batchLegsByBatch: new Map(),
    idempotency: new Map(),
  };
}

function clampPagination(limit?: number, offset?: number): { limit: number; offset: number } {
  const safeLimit =
    limit !== undefined && Number.isInteger(limit) && limit > 0
      ? Math.min(limit, MAX_LIMIT)
      : DEFAULT_LIMIT;
  const safeOffset = offset !== undefined && Number.isInteger(offset) && offset >= 0 ? offset : 0;
  return { limit: safeLimit, offset: safeOffset };
}

export class InMemoryStockLedgerRepository implements StockLedgerRepository {
  /** Explicit safeguard flag identifying this as a non-production test adapter. */
  readonly isNonProductionAdapter = true as const;

  private readonly byTenant = new Map<TenantId, TenantLedgerState>();
  private readonly locks = new Map<string, AsyncMutex>();
  private faultHooks: InMemoryLedgerFaultHooks;

  constructor(options: { readonly faultHooks?: InMemoryLedgerFaultHooks } = {}) {
    this.faultHooks = options.faultHooks ?? {};
  }

  /** Replace fault hooks during automated tests (e.g., to simulate transient failure + retry). */
  setFaultHooks(hooks: InMemoryLedgerFaultHooks): void {
    this.faultHooks = hooks;
  }

  private getTenantState(tenantId: TenantId): TenantLedgerState {
    let state = this.byTenant.get(tenantId);
    if (!state) {
      state = createTenantState();
      this.byTenant.set(tenantId, state);
    }
    return state;
  }

  private getMutex(canonicalKey: string): AsyncMutex {
    let mutex = this.locks.get(canonicalKey);
    if (!mutex) {
      mutex = new AsyncMutex();
      this.locks.set(canonicalKey, mutex);
    }
    return mutex;
  }

  private async acquireLocks(keys: readonly LedgerLockKey[]): Promise<Array<() => void>> {
    const ordered = sortAndDedupeLedgerLocks(keys);
    const releases: Array<() => void> = [];
    try {
      for (const key of ordered) {
        const release = await this.getMutex(buildLedgerLockKeyString(key)).acquire();
        releases.push(release);
      }
      return releases;
    } catch (err) {
      for (let i = releases.length - 1; i >= 0; i -= 1) {
        releases[i]();
      }
      throw err;
    }
  }

  private assertBundleInvariants(bundle: LedgerCommitBundle): void {
    const { transaction, movements, idempotencyRecord, openingStockScopeKeys } = bundle;
    if (transaction.status !== InventoryTransactionStatus.Posted) {
      throw new InventoryError(
        InventoryErrorCode.InvalidTransactionState,
        'Only posted transactions may be committed to the stock ledger.',
      );
    }
    const state = this.getTenantState(transaction.tenantId);

    if (state.transactions.has(transaction.id)) {
      throw new InventoryError(
        InventoryErrorCode.InvariantViolation,
        `Transaction "${transaction.id}" already exists; posted ledger is append-only.`,
      );
    }
    if (state.idempotency.has(idempotencyRecord.scopedKey)) {
      throw new InventoryError(
        InventoryErrorCode.IdempotencyConflict,
        'Idempotency key already committed for this tenant and operation.',
      );
    }
    if (
      transaction.transactionType === InventoryTransactionType.Reversal &&
      transaction.reversesTransactionId !== null &&
      state.reversalIndex.has(transaction.reversesTransactionId)
    ) {
      throw new InventoryError(
        InventoryErrorCode.AlreadyReversed,
        `Transaction "${transaction.reversesTransactionId}" has already been reversed.`,
      );
    }
    for (const scopeKey of openingStockScopeKeys) {
      if (state.openingScopeKeys.has(scopeKey)) {
        throw new InventoryError(
          InventoryErrorCode.OpeningStockAlreadyPosted,
          'Opening stock uniqueness scope key has already been posted.',
        );
      }
    }

    const seenMvIds = new Set<StockMovementId>();
    const seenSequences = new Set<string>();
    for (const mv of movements) {
      if (mv.tenantId !== transaction.tenantId) {
        throw new InventoryError(
          InventoryErrorCode.TenantMismatch,
          'Movement tenantId does not match parent transaction tenantId.',
        );
      }
      if (state.movements.has(mv.id) || seenMvIds.has(mv.id)) {
        throw new InventoryError(
          InventoryErrorCode.InvariantViolation,
          `Movement "${mv.id}" already exists; posted movements are immutable.`,
        );
      }
      seenMvIds.add(mv.id);

      const seqKey = JSON.stringify([mv.productId, mv.sequence]);
      if (seenSequences.has(seqKey)) {
        throw new InventoryError(
          InventoryErrorCode.InvariantViolation,
          'Duplicate (productId, sequence) inside commit bundle.',
        );
      }
      seenSequences.add(seqKey);

      const currentSeq = state.sequenceByProduct.get(mv.productId) ?? 0n;
      if (mv.sequence === null || BigInt(mv.sequence) <= currentSeq) {
        throw new InventoryError(
          InventoryErrorCode.InvariantViolation,
          'Movement sequence must strictly exceed existing committed sequence.',
        );
      }
    }

    // Validate optional batch-linked movement legs (P3.4.3).
    const batchLegs = bundle.batchLegs ?? [];
    if (batchLegs.length > 0) {
      const mvById = new Map<StockMovementId, StockMovementRecord>(
        movements.map((mv) => [mv.id, mv]),
      );
      const seenLegKeys = new Set<string>();
      const sumByMovement = new Map<StockMovementId, bigint>();

      for (const leg of batchLegs) {
        if (leg.tenantId !== transaction.tenantId) {
          throw new InventoryError(
            InventoryErrorCode.TenantMismatch,
            'Batch leg tenantId does not match parent transaction tenantId.',
          );
        }
        const parentMv = mvById.get(leg.movementId);
        if (!parentMv || leg.transactionId !== transaction.id) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Batch leg references unknown movement "${leg.movementId}" in transaction "${transaction.id}".`,
          );
        }
        if (
          leg.productId !== parentMv.productId ||
          leg.baseUnitId !== parentMv.baseUnitId ||
          leg.direction !== parentMv.direction ||
          leg.bucket !== parentMv.bucket
        ) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Batch leg attributes do not match parent movement "${leg.movementId}".`,
          );
        }
        const legKey = JSON.stringify([leg.movementId, leg.batchId]);
        if (seenLegKeys.has(legKey)) {
          throw new InventoryError(
            InventoryErrorCode.ValidationError,
            `Duplicate batch leg for movement "${leg.movementId}" and batch "${leg.batchId}".`,
          );
        }
        seenLegKeys.add(legKey);
        if (!/^\d+$/.test(leg.quantity) || BigInt(leg.quantity) <= 0n) {
          throw new InventoryError(
            InventoryErrorCode.ValidationError,
            `Batch leg quantity must be a strictly positive scaled integer string.`,
          );
        }
        sumByMovement.set(
          leg.movementId,
          (sumByMovement.get(leg.movementId) ?? 0n) + BigInt(leg.quantity),
        );
      }

      for (const [mvId, legSum] of sumByMovement.entries()) {
        const parentMv = mvById.get(mvId)!;
        if (legSum !== BigInt(parentMv.quantity)) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            `Batch leg sum (${legSum.toString()}) does not equal parent movement quantity (${parentMv.quantity}).`,
          );
        }
      }
    }
  }

  private applyBundleWithRollback(bundle: LedgerCommitBundle): void {
    const frozenTx = deepFreezeTx(bundle.transaction);
    const frozenMovements = bundle.movements.map(deepFreezeMovement);
    const frozenBatchLegs = (bundle.batchLegs ?? []).map(deepFreezeBatchLeg);
    const frozenIdem = deepFreezeIdempotency(bundle.idempotencyRecord);
    const state = this.getTenantState(frozenTx.tenantId);

    // Track exact mutations so any simulated mid-commit fault rolls back completely.
    const addedMovementIds: StockMovementId[] = [];
    const addedTxMovements: Array<{ productId: ProductId; movementId: StockMovementId }> = [];
    const addedBatchLegBatches: Array<{ batchId: BatchId; countBefore: number }> = [];
    const addedBatchLegMovements = new Set<StockMovementId>();
    const prevProductSequences = new Map<ProductId, bigint | undefined>();
    let txAdded = false;
    let txBatchLegsAdded = false;
    let idemAdded = false;
    let reversalAddedFor: InventoryTransactionId | null = null;
    const addedOpeningKeys: string[] = [];

    try {
      state.transactions.set(frozenTx.id, frozenTx);
      state.transactionOrder.push(frozenTx.id);
      txAdded = true;

      const txMvIds: StockMovementId[] = [];
      for (let i = 0; i < frozenMovements.length; i += 1) {
        if (this.faultHooks.midCommitAfterMovementIndex === i) {
          throw new Error('Simulated mid-commit persistence failure.');
        }
        const mv = frozenMovements[i];
        state.movements.set(mv.id, mv);
        state.movementOrder.push(mv.id);
        addedMovementIds.push(mv.id);
        txMvIds.push(mv.id);

        let prodList = state.movementIdsByProduct.get(mv.productId);
        if (!prodList) {
          prodList = [];
          state.movementIdsByProduct.set(mv.productId, prodList);
        }
        prodList.push(mv.id);
        addedTxMovements.push({ productId: mv.productId, movementId: mv.id });

        if (!prevProductSequences.has(mv.productId)) {
          prevProductSequences.set(mv.productId, state.sequenceByProduct.get(mv.productId));
        }
        state.sequenceByProduct.set(mv.productId, BigInt(mv.sequence!));
      }
      state.movementIdsByTx.set(frozenTx.id, txMvIds);

      if (frozenBatchLegs.length > 0) {
        const seenBatches = new Set<BatchId>();
        const txLegs: BatchLinkedMovementRef[] = [];
        for (let i = 0; i < frozenBatchLegs.length; i += 1) {
          if (this.faultHooks.midCommitAfterBatchLegIndex === i) {
            throw new Error('Simulated mid-commit batch-leg persistence failure.');
          }
          const leg = frozenBatchLegs[i];
          txLegs.push(leg);

          let mvLegs = state.batchLegsByMovement.get(leg.movementId);
          if (!mvLegs) {
            mvLegs = [];
            state.batchLegsByMovement.set(leg.movementId, mvLegs);
            addedBatchLegMovements.add(leg.movementId);
          }
          mvLegs.push(leg);

          let batchList = state.batchLegsByBatch.get(leg.batchId);
          if (!batchList) {
            batchList = [];
            state.batchLegsByBatch.set(leg.batchId, batchList);
          }
          if (!seenBatches.has(leg.batchId)) {
            seenBatches.add(leg.batchId);
            addedBatchLegBatches.push({ batchId: leg.batchId, countBefore: batchList.length });
          }
          batchList.push(leg);
        }
        state.batchLegsByTx.set(frozenTx.id, txLegs);
        txBatchLegsAdded = true;
      }

      for (const scopeKey of bundle.openingStockScopeKeys) {
        state.openingScopeKeys.add(scopeKey);
        addedOpeningKeys.push(scopeKey);
      }

      if (
        frozenTx.transactionType === InventoryTransactionType.Reversal &&
        frozenTx.reversesTransactionId !== null
      ) {
        state.reversalIndex.set(frozenTx.reversesTransactionId, frozenTx.id);
        reversalAddedFor = frozenTx.reversesTransactionId;
      }

      state.idempotency.set(frozenIdem.scopedKey, frozenIdem);
      idemAdded = true;
    } catch (err) {
      // Exact compensating rollback restoring pre-commit snapshot completely.
      if (idemAdded) {
        state.idempotency.delete(frozenIdem.scopedKey);
      }
      if (reversalAddedFor !== null) {
        state.reversalIndex.delete(reversalAddedFor);
      }
      for (const scopeKey of addedOpeningKeys) {
        state.openingScopeKeys.delete(scopeKey);
      }
      if (txBatchLegsAdded) {
        state.batchLegsByTx.delete(frozenTx.id);
      }
      for (const { batchId, countBefore } of addedBatchLegBatches) {
        const list = state.batchLegsByBatch.get(batchId);
        if (list) {
          list.length = countBefore;
          if (list.length === 0) state.batchLegsByBatch.delete(batchId);
        }
      }
      for (const mvId of addedBatchLegMovements) {
        state.batchLegsByMovement.delete(mvId);
      }
      for (const [productId, prevSeq] of prevProductSequences.entries()) {
        if (prevSeq === undefined) {
          state.sequenceByProduct.delete(productId);
        } else {
          state.sequenceByProduct.set(productId, prevSeq);
        }
      }
      for (const { productId, movementId } of addedTxMovements) {
        const list = state.movementIdsByProduct.get(productId);
        if (list) {
          const idx = list.lastIndexOf(movementId);
          if (idx >= 0) list.splice(idx, 1);
          if (list.length === 0) state.movementIdsByProduct.delete(productId);
        }
      }
      state.movementIdsByTx.delete(frozenTx.id);
      for (let i = addedMovementIds.length - 1; i >= 0; i -= 1) {
        const mvId = addedMovementIds[i];
        state.movements.delete(mvId);
        const ordIdx = state.movementOrder.lastIndexOf(mvId);
        if (ordIdx >= 0) state.movementOrder.splice(ordIdx, 1);
      }
      if (txAdded) {
        state.transactions.delete(frozenTx.id);
        const txIdx = state.transactionOrder.lastIndexOf(frozenTx.id);
        if (txIdx >= 0) state.transactionOrder.splice(txIdx, 1);
      }
      throw err;
    }
  }

  async runInTransaction<T>(
    lockKeys: readonly LedgerLockKey[],
    work: (session: LedgerTransactionSession) => Promise<T>,
  ): Promise<T> {
    const releases = await this.acquireLocks(lockKeys);
    let stagedBundle: LedgerCommitBundle | null = null;

    const session: LedgerTransactionSession = {
      getIdempotencyRecord: async (tenantId, scopedKey) => {
        const rec = this.byTenant.get(tenantId)?.idempotency.get(scopedKey);
        return rec ? deepFreezeIdempotency(rec) : null;
      },

      getPostedTransactionById: async (tenantId, id) => {
        const tx = this.byTenant.get(tenantId)?.transactions.get(id);
        return tx ? deepFreezeTx(tx) : null;
      },

      getPostedMovementsByTransactionId: async (tenantId, transactionId) => {
        return this.getPostedMovementsByTransactionId(tenantId, transactionId);
      },

      getPostedMovementsByProduct: async (tenantId, productId) => {
        return this.getPostedMovementsByProduct(tenantId, productId);
      },

      getNextProductSequence: async (tenantId, productId) => {
        const current = this.byTenant.get(tenantId)?.sequenceByProduct.get(productId) ?? 0n;
        return current + 1n;
      },

      hasOpeningStockPosted: async (tenantId, openingScopeKey) => {
        return this.byTenant.get(tenantId)?.openingScopeKeys.has(openingScopeKey) ?? false;
      },

      findReversalTransactionId: async (tenantId, originalTransactionId) => {
        return this.byTenant.get(tenantId)?.reversalIndex.get(originalTransactionId) ?? null;
      },

      getBatchLegsByTransactionId: async (tenantId, transactionId) => {
        return this.getBatchLegsByTransactionId(tenantId, transactionId);
      },

      getBatchLegsByBatchId: async (tenantId, batchId) => {
        return this.getBatchLegsByBatchId(tenantId, batchId);
      },

      commitPostedBundle: async (bundle) => {
        if (stagedBundle !== null) {
          throw new InventoryError(
            InventoryErrorCode.InvariantViolation,
            'Only one LedgerCommitBundle may be committed per transaction.',
          );
        }
        this.assertBundleInvariants(bundle);
        stagedBundle = bundle;
      },
    };

    try {
      const result = await work(session);
      if (stagedBundle !== null) {
        if (this.faultHooks.beforeCommit) {
          await this.faultHooks.beforeCommit(stagedBundle);
        }
        this.assertBundleInvariants(stagedBundle);
        this.applyBundleWithRollback(stagedBundle);
      }
      return result;
    } finally {
      for (let i = releases.length - 1; i >= 0; i -= 1) {
        releases[i]();
      }
    }
  }

  async getPostedTransactionById(
    tenantId: TenantId,
    id: InventoryTransactionId,
  ): Promise<StockTransactionRecord | null> {
    const tx = this.byTenant.get(tenantId)?.transactions.get(id);
    return tx ? deepFreezeTx(tx) : null;
  }

  async getPostedMovementById(
    tenantId: TenantId,
    id: StockMovementId,
  ): Promise<StockMovementRecord | null> {
    const mv = this.byTenant.get(tenantId)?.movements.get(id);
    return mv ? deepFreezeMovement(mv) : null;
  }

  async listPostedTransactions(
    tenantId: TenantId,
    filter: LedgerTransactionFilter = {},
  ): Promise<LedgerPagedResult<StockTransactionRecord>> {
    const { limit, offset } = clampPagination(filter.limit, filter.offset);
    const state = this.byTenant.get(tenantId);
    if (!state) {
      return { items: [], total: 0, limit, offset };
    }
    const filtered: StockTransactionRecord[] = [];
    for (const id of state.transactionOrder) {
      const tx = state.transactions.get(id);
      if (!tx) continue;
      if (filter.transactionType && tx.transactionType !== filter.transactionType) continue;
      filtered.push(deepFreezeTx(tx));
    }
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      limit,
      offset,
    };
  }

  async listPostedMovements(
    tenantId: TenantId,
    filter: LedgerMovementFilter = {},
  ): Promise<LedgerPagedResult<StockMovementRecord>> {
    const { limit, offset } = clampPagination(filter.limit, filter.offset);
    const state = this.byTenant.get(tenantId);
    if (!state) {
      return { items: [], total: 0, limit, offset };
    }
    const filtered: StockMovementRecord[] = [];
    for (const id of state.movementOrder) {
      const mv = state.movements.get(id);
      if (!mv) continue;
      if (filter.productId && mv.productId !== filter.productId) continue;
      if (filter.transactionId && mv.transactionId !== filter.transactionId) continue;
      filtered.push(deepFreezeMovement(mv));
    }
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      limit,
      offset,
    };
  }

  async getPostedMovementsByTransactionId(
    tenantId: TenantId,
    transactionId: InventoryTransactionId,
  ): Promise<readonly StockMovementRecord[]> {
    const state = this.byTenant.get(tenantId);
    const ids = state?.movementIdsByTx.get(transactionId);
    if (!state || !ids) return [];
    const results: StockMovementRecord[] = [];
    for (const id of ids) {
      const mv = state.movements.get(id);
      if (mv) results.push(deepFreezeMovement(mv));
    }
    return results;
  }

  async getPostedMovementsByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<readonly StockMovementRecord[]> {
    const state = this.byTenant.get(tenantId);
    const ids = state?.movementIdsByProduct.get(productId);
    if (!state || !ids) return [];
    const results: StockMovementRecord[] = [];
    for (const id of ids) {
      const mv = state.movements.get(id);
      if (mv) results.push(deepFreezeMovement(mv));
    }
    return results;
  }

  async findReversalTransactionId(
    tenantId: TenantId,
    originalTransactionId: InventoryTransactionId,
  ): Promise<InventoryTransactionId | null> {
    return this.byTenant.get(tenantId)?.reversalIndex.get(originalTransactionId) ?? null;
  }

  async getBatchLegsByTransactionId(
    tenantId: TenantId,
    transactionId: InventoryTransactionId,
  ): Promise<readonly BatchLinkedMovementRef[]> {
    const legs = this.byTenant.get(tenantId)?.batchLegsByTx.get(transactionId);
    return legs ? legs.map(deepFreezeBatchLeg) : [];
  }

  async getBatchLegsByMovementId(
    tenantId: TenantId,
    movementId: StockMovementId,
  ): Promise<readonly BatchLinkedMovementRef[]> {
    const legs = this.byTenant.get(tenantId)?.batchLegsByMovement.get(movementId);
    return legs ? legs.map(deepFreezeBatchLeg) : [];
  }

  async getBatchLegsByBatchId(
    tenantId: TenantId,
    batchId: BatchId,
  ): Promise<readonly BatchLinkedMovementRef[]> {
    const legs = this.byTenant.get(tenantId)?.batchLegsByBatch.get(batchId);
    return legs ? legs.map(deepFreezeBatchLeg) : [];
  }
}
