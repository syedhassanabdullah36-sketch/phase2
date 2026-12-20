/**
 * Immutable Ledger History & Full Reversal panel (P3.3.6).
 *
 * Guarantees:
 * - Displays posted transactions and movements faithfully with explicit
 *   `direction` (`IN` | `OUT`), positive decimal + scaled integer quantities,
 *   bucket, sequence, and reversal links.
 * - Reversal submits ONLY the original transaction ID and mandatory `reason`
 *   to the server (never computes reversal quantities in the browser).
 * - Uses inline confirmation, double-submit guard, and stable idempotency key
 *   per draft attempt (rotated after success or draft modification).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import {
  InventoryTransactionType,
  type StockMovementRecord,
  type StockTransactionRecord,
} from '../../shared/index.ts';
import {
  InventoryApiError,
  RequestGuard,
  formatInventoryErrorMessage,
  formatScaledInventoryQuantity,
  generateIdempotencyKey,
  getInventoryTransaction,
  isInventoryAbortedError,
  listInventoryMovements,
  listInventoryTransactions,
  reverseInventoryTransaction,
  type InventoryClientOptions,
  type InventoryMutationResult,
  type InventoryTransactionDetailDto,
} from '../../services/inventoryClient.ts';
import {
  InventoryInlineError,
  ProjectionSyncNotice,
  formatBucketLabel,
  formatDirectionLabel,
  formatMovementTypeLabel,
  formatReferenceTypeLabel,
  formatTransactionTypeLabel,
} from './inventoryUiHelpers.tsx';

export interface InventoryLedgerPanelProps {
  contextKey: string;
  clientOptions?: InventoryClientOptions;
  refreshSignal: number;
  onAuthFailure: (err: InventoryApiError) => void;
  onMutationCommitted: (result: InventoryMutationResult) => void;
}

const PAGE_SIZE = 25;

export function InventoryLedgerPanel({
  contextKey,
  clientOptions,
  refreshSignal,
  onAuthFailure,
  onMutationCommitted,
}: InventoryLedgerPanelProps) {
  const [txTypeFilter, setTxTypeFilter] = useState<string>('');
  const [txOffset, setTxOffset] = useState(0);
  const [transactions, setTransactions] = useState<readonly StockTransactionRecord[]>([]);
  const [txTotal, setTxTotal] = useState(0);
  const [loadingTx, setLoadingTx] = useState(false);
  const [txError, setTxError] = useState<{ message: string; code?: string } | null>(null);

  const [selectedDetail, setSelectedDetail] = useState<InventoryTransactionDetailDto | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<{ message: string; code?: string } | null>(null);

  const [productFilter, setProductFilter] = useState('');
  const [appliedProductFilter, setAppliedProductFilter] = useState('');
  const [movOffset, setMovOffset] = useState(0);
  const [movements, setMovements] = useState<readonly StockMovementRecord[]>([]);
  const [movTotal, setMovTotal] = useState(0);
  const [loadingMov, setLoadingMov] = useState(false);
  const [movError, setMovError] = useState<{ message: string; code?: string } | null>(null);

  // Inline full reversal state
  const [reversalTargetId, setReversalTargetId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [reversalRefId, setReversalRefId] = useState('');
  const [reversalConfirmOpen, setReversalConfirmOpen] = useState(false);
  const [reversalKey, setReversalKey] = useState<string>(() => generateIdempotencyKey());
  const [reversalSubmitting, setReversalSubmitting] = useState(false);
  const [reversalError, setReversalError] = useState<{ message: string; code?: string } | null>(
    null,
  );
  const [reversalSuccess, setReversalSuccess] = useState<InventoryMutationResult | null>(null);

  const txGuardRef = useRef(new RequestGuard());
  const detailGuardRef = useRef(new RequestGuard());
  const movGuardRef = useRef(new RequestGuard());

  // Reset all tenant-scoped state & abort active requests on context switch.
  useEffect(() => {
    txGuardRef.current.reset();
    detailGuardRef.current.reset();
    movGuardRef.current.reset();
    setTransactions([]);
    setTxTotal(0);
    setTxOffset(0);
    setTxError(null);
    setSelectedDetail(null);
    setDetailError(null);
    setMovements([]);
    setMovTotal(0);
    setMovOffset(0);
    setMovError(null);
    setProductFilter('');
    setAppliedProductFilter('');
    setReversalTargetId(null);
    setReversalReason('');
    setReversalRefId('');
    setReversalConfirmOpen(false);
    setReversalError(null);
    setReversalSuccess(null);
    setReversalKey(generateIdempotencyKey());
  }, [contextKey]);

  useEffect(
    () => () => {
      txGuardRef.current.reset();
      detailGuardRef.current.reset();
      movGuardRef.current.reset();
    },
    [],
  );

  const loadTransactions = useCallback(async () => {
    const token = txGuardRef.current.begin();
    setLoadingTx(true);
    setTxError(null);
    try {
      const res = await listInventoryTransactions(
        {
          ...(txTypeFilter ? { transactionType: txTypeFilter as InventoryTransactionType } : {}),
          limit: PAGE_SIZE,
          offset: txOffset,
        },
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) return;
      setTransactions(res.data.items);
      setTxTotal(res.data.total);
    } catch (err) {
      if (isInventoryAbortedError(err) || !token.isCurrent()) return;
      if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
        onAuthFailure(err);
        return;
      }
      setTxError({
        message: formatInventoryErrorMessage(err),
        code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
      });
    } finally {
      if (token.isCurrent()) setLoadingTx(false);
    }
  }, [clientOptions, onAuthFailure, txOffset, txTypeFilter]);

  const loadMovements = useCallback(async () => {
    const token = movGuardRef.current.begin();
    setLoadingMov(true);
    setMovError(null);
    try {
      const res = await listInventoryMovements(
        {
          ...(appliedProductFilter ? { productId: appliedProductFilter } : {}),
          limit: PAGE_SIZE,
          offset: movOffset,
        },
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) return;
      setMovements(res.data.items);
      setMovTotal(res.data.total);
    } catch (err) {
      if (isInventoryAbortedError(err) || !token.isCurrent()) return;
      if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
        onAuthFailure(err);
        return;
      }
      setMovError({
        message: formatInventoryErrorMessage(err),
        code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
      });
    } finally {
      if (token.isCurrent()) setLoadingMov(false);
    }
  }, [appliedProductFilter, clientOptions, movOffset, onAuthFailure]);

  const loadDetail = useCallback(
    async (txId: string) => {
      const token = detailGuardRef.current.begin();
      setLoadingDetail(true);
      setDetailError(null);
      try {
        const res = await getInventoryTransaction(txId, {
          ...clientOptions,
          signal: token.signal,
        });
        if (!token.isCurrent()) return;
        setSelectedDetail(res.data);
      } catch (err) {
        if (isInventoryAbortedError(err) || !token.isCurrent()) return;
        if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
          onAuthFailure(err);
          return;
        }
        setDetailError({
          message: formatInventoryErrorMessage(err),
          code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
        });
      } finally {
        if (token.isCurrent()) setLoadingDetail(false);
      }
    },
    [clientOptions, onAuthFailure],
  );

  useEffect(() => {
    void loadTransactions();
  }, [loadTransactions, contextKey, refreshSignal]);

  useEffect(() => {
    void loadMovements();
  }, [loadMovements, contextKey, refreshSignal]);

  function openReversal(txId: string) {
    setReversalTargetId(txId);
    setReversalReason('');
    setReversalRefId('');
    setReversalConfirmOpen(false);
    setReversalError(null);
    setReversalSuccess(null);
    setReversalKey(generateIdempotencyKey());
  }

  async function handleConfirmReversal() {
    if (!reversalTargetId || reversalSubmitting) return;
    const trimmedReason = reversalReason.trim();
    if (trimmedReason.length === 0) {
      setReversalError({ message: 'A reason is required to post a full transaction reversal.' });
      return;
    }

    setReversalSubmitting(true);
    setReversalError(null);
    try {
      const res = await reverseInventoryTransaction(
        reversalTargetId,
        {
          reason: trimmedReason,
          ...(reversalRefId.trim().length > 0 ? { referenceId: reversalRefId.trim() } : {}),
        },
        reversalKey,
        clientOptions,
      );
      setReversalSuccess(res.data);
      setReversalConfirmOpen(false);
      setReversalKey(generateIdempotencyKey());
      onMutationCommitted(res.data);
      void loadTransactions();
      void loadMovements();
      void loadDetail(res.data.transaction.id);
    } catch (err) {
      if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
        onAuthFailure(err);
        return;
      }
      // Keep the same idempotency key so an explicit user retry of the identical draft is safe.
      setReversalError({
        message: formatInventoryErrorMessage(err),
        code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
      });
    } finally {
      setReversalSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Posted Transactions */}
      <section
        aria-label="Posted inventory transactions"
        className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-slate-900">Posted Transactions</h2>
            <p className="text-xs text-slate-500">
              Append-only immutable history · Total: {txTotal}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="inv-tx-type-filter" className="sr-only">
              Filter by transaction type
            </label>
            <select
              id="inv-tx-type-filter"
              value={txTypeFilter}
              onChange={(e) => {
                setTxTypeFilter(e.target.value);
                setTxOffset(0);
              }}
              className="px-3 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            >
              <option value="">All transaction types</option>
              <option value={InventoryTransactionType.Receipt}>Receipt</option>
              <option value={InventoryTransactionType.Issue}>Issue</option>
              <option value={InventoryTransactionType.Adjustment}>Adjustment</option>
              <option value={InventoryTransactionType.OpeningStock}>Opening Stock</option>
              <option value={InventoryTransactionType.Reversal}>Reversal</option>
            </select>
            <button
              type="button"
              disabled={loadingTx}
              onClick={() => void loadTransactions()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingTx ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {txError && <InventoryInlineError message={txError.message} code={txError.code} />}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                <th className="py-2 px-3 whitespace-nowrap">Transaction ID</th>
                <th className="py-2 px-3 whitespace-nowrap">Type</th>
                <th className="py-2 px-3 whitespace-nowrap">Reference</th>
                <th className="py-2 px-3">Reason</th>
                <th className="py-2 px-3 whitespace-nowrap">Posted At</th>
                <th className="py-2 px-3 text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {loadingTx && transactions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-3 text-center text-slate-500">
                    Loading posted transactions…
                  </td>
                </tr>
              ) : transactions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-3 text-center text-slate-500">
                    No posted transactions found for the current filter.
                  </td>
                </tr>
              ) : (
                transactions.map((tx) => {
                  const isReversal = tx.transactionType === InventoryTransactionType.Reversal;
                  return (
                    <tr key={tx.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3 font-mono text-slate-900 whitespace-nowrap">
                        {tx.id}
                      </td>
                      <td className="py-2.5 px-3 text-slate-800 whitespace-nowrap">
                        {formatTransactionTypeLabel(tx.transactionType)}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                        {formatReferenceTypeLabel(tx.referenceType)}
                        {tx.referenceId ? ` · ${tx.referenceId}` : ''}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 max-w-xs truncate">
                        {tx.reason ?? '—'}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {tx.postedAt ?? tx.occurredAt}
                      </td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => void loadDetail(tx.id)}
                          className="text-xs font-medium text-slate-900 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 rounded"
                        >
                          Inspect
                        </button>
                        {!isReversal && (
                          <button
                            type="button"
                            onClick={() => openReversal(tx.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-amber-800 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 rounded"
                          >
                            <RotateCcw className="w-3 h-3" aria-hidden="true" />
                            <span>Reverse</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-600">
          <span>
            Showing {transactions.length === 0 ? 0 : txOffset + 1}–{txOffset + transactions.length} of{' '}
            {txTotal}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={txOffset === 0 || loadingTx}
              onClick={() => setTxOffset(Math.max(0, txOffset - PAGE_SIZE))}
              className="px-3 py-1 border border-slate-300 rounded-md bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={txOffset + transactions.length >= txTotal || loadingTx}
              onClick={() => setTxOffset(txOffset + PAGE_SIZE)}
              className="px-3 py-1 border border-slate-300 rounded-md bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {/* Inline Full Reversal Panel */}
      {reversalTargetId && (
        <section
          aria-label="Full transaction reversal"
          className="border border-amber-300 bg-amber-50/60 rounded-lg p-5 space-y-4"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-amber-950">
              Full Reversal · <span className="font-mono">{reversalTargetId}</span>
            </h3>
            <p className="text-xs text-amber-900">
              Posts an exact opposing reversal transaction on the server using the original
              transaction reference. Quantities are never calculated in the browser. Duplicate
              reversals are rejected with HTTP 409.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="inv-rev-reason" className="block text-xs font-medium text-amber-950">
                Reversal Reason (required)
              </label>
              <input
                id="inv-rev-reason"
                type="text"
                value={reversalReason}
                disabled={reversalSubmitting}
                onChange={(e) => {
                  setReversalReason(e.target.value);
                  setReversalConfirmOpen(false);
                  setReversalKey(generateIdempotencyKey());
                }}
                placeholder="e.g. Entered against wrong supplier GRN"
                className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-amber-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-600/20 focus:border-amber-700"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="inv-rev-ref" className="block text-xs font-medium text-amber-950">
                External Reference ID (optional)
              </label>
              <input
                id="inv-rev-ref"
                type="text"
                value={reversalRefId}
                disabled={reversalSubmitting}
                onChange={(e) => {
                  setReversalRefId(e.target.value);
                  setReversalConfirmOpen(false);
                  setReversalKey(generateIdempotencyKey());
                }}
                placeholder="e.g. rev-ticket-104"
                className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-amber-300 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-600/20 focus:border-amber-700"
              />
            </div>
          </div>

          <p className="text-[11px] font-mono text-amber-800">
            Idempotency-Key: {reversalKey}
          </p>

          {reversalError && (
            <InventoryInlineError message={reversalError.message} code={reversalError.code} />
          )}

          {reversalSuccess && (
            <div className="space-y-2">
              <div
                role="status"
                className="border border-emerald-200 bg-emerald-50/80 rounded-md px-3.5 py-2.5 text-xs text-emerald-950"
              >
                <span className="font-semibold">
                  {reversalSuccess.replayed
                    ? 'Idempotent replay returned existing reversal'
                    : 'Full reversal posted'}
                </span>{' '}
                · <span className="font-mono">{reversalSuccess.transaction.id}</span>
              </div>
              <ProjectionSyncNotice projectionSync={reversalSuccess.projectionSync} />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {!reversalConfirmOpen ? (
              <button
                type="button"
                disabled={reversalSubmitting || reversalSuccess !== null}
                onClick={() => {
                  if (reversalReason.trim().length === 0) {
                    setReversalError({ message: 'Enter a reversal reason before continuing.' });
                    return;
                  }
                  setReversalError(null);
                  setReversalConfirmOpen(true);
                }}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                Review Full Reversal
              </button>
            ) : (
              <button
                type="button"
                disabled={reversalSubmitting}
                onClick={() => void handleConfirmReversal()}
                className="px-4 py-2 text-xs font-medium text-white bg-amber-800 hover:bg-amber-900 rounded-md transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                {reversalSubmitting ? 'Posting Reversal…' : 'Confirm & Post Reversal'}
              </button>
            )}
            <button
              type="button"
              disabled={reversalSubmitting}
              onClick={() => setReversalTargetId(null)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              Close
            </button>
          </div>
        </section>
      )}

      {/* Selected Transaction Detail */}
      {(loadingDetail || detailError || selectedDetail) && (
        <section
          aria-label="Transaction detail"
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Transaction Detail
              {selectedDetail ? ` · ${selectedDetail.transaction.id}` : ''}
            </h3>
            {selectedDetail && (
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>

          {loadingDetail && <p className="text-xs text-slate-500">Loading transaction detail…</p>}
          {detailError && (
            <InventoryInlineError message={detailError.message} code={detailError.code} />
          )}

          {selectedDetail && (
            <div className="space-y-4">
              <p className="text-xs font-mono text-slate-700">
                Type: {formatTransactionTypeLabel(selectedDetail.transaction.transactionType)} ·
                Posting ID: {selectedDetail.transaction.postingId ?? '—'} · Actor:{' '}
                {selectedDetail.transaction.actorId}
                {selectedDetail.transaction.reversesTransactionId
                  ? ` · Reverses: ${selectedDetail.transaction.reversesTransactionId}`
                  : ''}
              </p>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                      <th className="py-2 px-3 whitespace-nowrap">Seq</th>
                      <th className="py-2 px-3 whitespace-nowrap">Product ID</th>
                      <th className="py-2 px-3 whitespace-nowrap">Movement Type</th>
                      <th className="py-2 px-3 whitespace-nowrap">Dir</th>
                      <th className="py-2 px-3 whitespace-nowrap">Bucket</th>
                      <th className="py-2 px-3 text-right whitespace-nowrap">Quantity</th>
                      <th className="py-2 px-3 whitespace-nowrap">Base Unit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 font-mono tabular-nums text-slate-800">
                    {selectedDetail.movements.map((m) => (
                      <tr key={m.id}>
                        <td className="py-2 px-3 whitespace-nowrap">{m.sequence ?? '—'}</td>
                        <td className="py-2 px-3 whitespace-nowrap">{m.productId}</td>
                        <td className="py-2 px-3 font-sans whitespace-nowrap">
                          {formatMovementTypeLabel(m.movementType)}
                        </td>
                        <td className="py-2 px-3 font-semibold whitespace-nowrap">
                          {formatDirectionLabel(m.direction)}
                        </td>
                        <td className="py-2 px-3 font-sans whitespace-nowrap">
                          {formatBucketLabel(m.bucket)}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          {formatScaledInventoryQuantity(m.quantity)}{' '}
                          <span className="text-[11px] text-slate-500">({m.quantity})</span>
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">{m.baseUnitId}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Posted Movements History */}
      <section
        aria-label="Posted stock movements"
        className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-slate-900">Posted Movements</h2>
            <p className="text-xs text-slate-500">
              Explicit positive magnitudes paired with direction (IN / OUT) · Total: {movTotal}
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedProductFilter(productFilter.trim());
              setMovOffset(0);
            }}
            className="flex items-center gap-2"
          >
            <label htmlFor="inv-mov-product-filter" className="sr-only">
              Filter movements by product ID
            </label>
            <input
              id="inv-mov-product-filter"
              type="text"
              value={productFilter}
              onChange={(e) => setProductFilter(e.target.value)}
              placeholder="Filter by product ID"
              className="px-3 py-1.5 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
            <button
              type="submit"
              className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
            >
              Apply
            </button>
          </form>
        </div>

        {movError && <InventoryInlineError message={movError.message} code={movError.code} />}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                <th className="py-2 px-3 whitespace-nowrap">Seq</th>
                <th className="py-2 px-3 whitespace-nowrap">Transaction ID</th>
                <th className="py-2 px-3 whitespace-nowrap">Product ID</th>
                <th className="py-2 px-3 whitespace-nowrap">Movement</th>
                <th className="py-2 px-3 whitespace-nowrap">Dir</th>
                <th className="py-2 px-3 whitespace-nowrap">Bucket</th>
                <th className="py-2 px-3 text-right whitespace-nowrap">Quantity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-mono tabular-nums text-slate-800">
              {loadingMov && movements.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 px-3 text-center font-sans text-slate-500">
                    Loading movements…
                  </td>
                </tr>
              ) : movements.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 px-3 text-center font-sans text-slate-500">
                    No posted movements found.
                  </td>
                </tr>
              ) : (
                movements.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2 px-3 whitespace-nowrap">{m.sequence ?? '—'}</td>
                    <td className="py-2 px-3 whitespace-nowrap">{m.transactionId}</td>
                    <td className="py-2 px-3 whitespace-nowrap">{m.productId}</td>
                    <td className="py-2 px-3 font-sans whitespace-nowrap">
                      {formatMovementTypeLabel(m.movementType)}
                    </td>
                    <td className="py-2 px-3 font-semibold whitespace-nowrap">
                      {formatDirectionLabel(m.direction)}
                    </td>
                    <td className="py-2 px-3 font-sans whitespace-nowrap">
                      {formatBucketLabel(m.bucket)}
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {formatScaledInventoryQuantity(m.quantity)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-600">
          <span>
            Showing {movements.length === 0 ? 0 : movOffset + 1}–{movOffset + movements.length} of{' '}
            {movTotal}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={movOffset === 0 || loadingMov}
              onClick={() => setMovOffset(Math.max(0, movOffset - PAGE_SIZE))}
              className="px-3 py-1 border border-slate-300 rounded-md bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={movOffset + movements.length >= movTotal || loadingMov}
              onClick={() => setMovOffset(movOffset + PAGE_SIZE)}
              className="px-3 py-1 border border-slate-300 rounded-md bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
