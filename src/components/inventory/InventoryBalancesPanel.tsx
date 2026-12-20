/**
 * Read-only Stock Balances, Availability & Reconciliation panel (P3.3.6).
 *
 * Guarantees:
 * - Never fabricates a 0 balance when the server returns HTTP 404 or
 *   `exists: false` (explicitly distinguishes absent balance vs real zero).
 * - Converts optional `requestedQty` strictly via `parsePositiveDecimalToScaledString`
 *   (BigInt, QUANTITY_SCALE = 1000, zero floats).
 * - Reconciliation is strictly read-only — NO repair action is exposed.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import {
  InventoryApiError,
  RequestGuard,
  formatInventoryErrorMessage,
  formatScaledInventoryQuantity,
  getInventoryAvailability,
  getInventoryBalance,
  getInventoryReconciliation,
  isInventoryAbortedError,
  parsePositiveDecimalToScaledString,
  type InventoryClientOptions,
  type ProductAvailabilityDto,
  type ProductReconciliationReportDto,
  type ProjectedStockBalanceDto,
  type TenantScopedCache,
} from '../../services/inventoryClient.ts';
import { InventoryInlineError, formatQtyPair } from './inventoryUiHelpers.tsx';

export interface InventoryBalancesPanelProps {
  contextKey: string;
  clientOptions?: InventoryClientOptions;
  refreshSignal: number;
  initialProductId?: string;
  cache: TenantScopedCache<unknown>;
  onAuthFailure: (err: InventoryApiError) => void;
  onRefreshRequested: () => void;
}

interface ProductLookupSnapshot {
  readonly balance: ProjectedStockBalanceDto | null;
  readonly balanceMissing: boolean;
  readonly availability: ProductAvailabilityDto;
  readonly reconciliation: ProductReconciliationReportDto;
}

export function InventoryBalancesPanel({
  contextKey,
  clientOptions,
  refreshSignal,
  initialProductId = '',
  cache,
  onAuthFailure,
  onRefreshRequested,
}: InventoryBalancesPanelProps) {
  const [productIdInput, setProductIdInput] = useState(initialProductId);
  const [requestedQtyInput, setRequestedQtyInput] = useState('');
  const [activeProductId, setActiveProductId] = useState(initialProductId.trim());
  const [validationError, setValidationError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [snapshot, setSnapshot] = useState<ProductLookupSnapshot | null>(null);

  const guardRef = useRef<RequestGuard>(new RequestGuard());

  // Purge tenant-scoped local state and cancel in-flight requests on context switch.
  useEffect(() => {
    guardRef.current.reset();
    setSnapshot(null);
    setError(null);
    setValidationError(null);
    setLoading(false);
    setProductIdInput(initialProductId);
    setActiveProductId(initialProductId.trim());
    setRequestedQtyInput('');
  }, [contextKey, initialProductId]);

  useEffect(() => () => guardRef.current.reset(), []);

  const runLookup = useCallback(
    async (rawProductId: string, rawRequestedQty: string, bypassCache: boolean) => {
      const pid = rawProductId.trim();
      if (pid.length === 0) {
        setValidationError('Enter a product ID to inspect balance, availability, and reconciliation.');
        return;
      }

      let scaledRequested: string | undefined;
      if (rawRequestedQty.trim().length > 0) {
        const parsedQty = parsePositiveDecimalToScaledString(rawRequestedQty);
        if (!parsedQty.valid) {
          setValidationError(parsedQty.message);
          return;
        }
        scaledRequested = parsedQty.scaled;
      }

      setValidationError(null);
      setError(null);

      const cacheKey = `balance:${pid}:${scaledRequested ?? ''}`;
      if (!bypassCache) {
        const cached = cache.get(contextKey, cacheKey) as ProductLookupSnapshot | undefined;
        if (cached) {
          setSnapshot(cached);
          setActiveProductId(pid);
          return;
        }
      }

      const token = guardRef.current.begin();
      setLoading(true);
      setActiveProductId(pid);

      const reqOpts: InventoryClientOptions = { ...clientOptions, signal: token.signal };

      try {
        const [balanceOutcome, availabilityRes, reconciliationRes] = await Promise.all([
          getInventoryBalance(pid, reqOpts)
            .then((res) => ({ missing: false as const, data: res.data }))
            .catch((err) => {
              if (err instanceof InventoryApiError && err.statusCode === 404) {
                return { missing: true as const, data: null };
              }
              throw err;
            }),
          getInventoryAvailability(pid, scaledRequested, reqOpts),
          getInventoryReconciliation(pid, reqOpts),
        ]);

        if (!token.isCurrent()) {
          return;
        }

        const nextSnapshot: ProductLookupSnapshot = {
          balance: balanceOutcome.data,
          balanceMissing: balanceOutcome.missing,
          availability: availabilityRes.data,
          reconciliation: reconciliationRes.data,
        };
        cache.set(contextKey, cacheKey, nextSnapshot);
        setSnapshot(nextSnapshot);
      } catch (err) {
        if (isInventoryAbortedError(err) || !token.isCurrent()) {
          return;
        }
        if (err instanceof InventoryApiError && (err.statusCode === 401 || err.statusCode === 403)) {
          onAuthFailure(err);
          return;
        }
        setError({
          message: formatInventoryErrorMessage(err),
          code: err instanceof InventoryApiError ? err.inventoryCode ?? err.apiCode : undefined,
        });
      } finally {
        if (token.isCurrent()) {
          setLoading(false);
        }
      }
    },
    [cache, clientOptions, contextKey, onAuthFailure],
  );

  // Re-fetch active lookup whenever parent triggers a refresh signal (e.g. after mutation).
  useEffect(() => {
    if (refreshSignal > 0 && activeProductId.length > 0) {
      void runLookup(activeProductId, requestedQtyInput, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void runLookup(productIdInput, requestedQtyInput, true);
  }

  return (
    <div className="space-y-6">
      <section
        aria-label="Stock balance lookup"
        className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
      >
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-900">
            Balance, Availability &amp; Reconciliation Lookup
          </h2>
          <p className="text-xs text-slate-600">
            Derived strictly from the immutable stock ledger (QUANTITY_SCALE = 1000, exact BigInt
            decimal strings). Products with no posted movements report{' '}
            <span className="font-mono">exists: false</span> rather than a fabricated zero balance.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-6 space-y-1">
            <label htmlFor="inv-lookup-product-id" className="block text-xs font-medium text-slate-700">
              Product ID
            </label>
            <input
              id="inv-lookup-product-id"
              type="text"
              value={productIdInput}
              onChange={(e) => {
                setProductIdInput(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder="e.g. prod-001"
              className="w-full px-3 py-2 text-sm font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>

          <div className="md:col-span-3 space-y-1">
            <label htmlFor="inv-lookup-requested-qty" className="block text-xs font-medium text-slate-700">
              Requested Qty (optional, max 3 dp)
            </label>
            <input
              id="inv-lookup-requested-qty"
              type="text"
              inputMode="decimal"
              value={requestedQtyInput}
              onChange={(e) => {
                setRequestedQtyInput(e.target.value);
                if (validationError) setValidationError(null);
              }}
              placeholder="e.g. 12.500"
              className="w-full px-3 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900"
            />
          </div>

          <div className="md:col-span-3 flex items-center gap-2">
            <button
              type="submit"
              disabled={loading}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{loading ? 'Loading…' : 'Inspect Product'}</span>
            </button>
            <button
              type="button"
              disabled={loading || activeProductId.length === 0}
              onClick={() => {
                onRefreshRequested();
                void runLookup(activeProductId, requestedQtyInput, true);
              }}
              aria-label="Refresh product balance"
              className="inline-flex items-center justify-center p-2 text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          </div>
        </form>

        {validationError && <InventoryInlineError message={validationError} />}
        {error && <InventoryInlineError message={error.message} code={error.code} />}
      </section>

      {snapshot && (
        <div className="space-y-6">
          {/* Balance & Availability Summary */}
          <section
            aria-label="Current balance and availability"
            className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Stock Balance · <span className="font-mono">{snapshot.availability.productId}</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  {snapshot.availability.exists
                    ? `Base Unit: ${snapshot.availability.baseUnitId ?? '—'} · Schema v${snapshot.availability.projectionSchemaVersion ?? '—'} · Checkpoint Seq: ${snapshot.availability.asOfSequence ?? '—'}`
                    : 'No projection record exists yet (HTTP 404 on /balances/:productId · exists: false)'}
                </p>
              </div>
              {snapshot.availability.exists && snapshot.availability.isZeroBalance && (
                <span className="text-xs font-medium text-slate-600">
                  Zero Balance (posted history exists)
                </span>
              )}
            </div>

            {!snapshot.availability.exists || snapshot.balanceMissing ? (
              <div className="border border-slate-200 bg-slate-50 rounded-md p-4 space-y-1">
                <p className="text-sm font-medium text-slate-900">
                  No balance record exists for this product
                </p>
                <p className="text-xs text-slate-600">
                  The server returned <span className="font-mono">exists: false</span> because no
                  posted inventory movements have established a balance projection. This is distinct
                  from a real zero balance (<span className="font-mono">0.000</span>).
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="border border-slate-200 rounded-md p-4 space-y-1">
                  <p className="text-xs font-medium text-slate-500">Available Quantity</p>
                  <p className="text-2xl font-semibold font-mono tabular-nums text-emerald-700">
                    {formatScaledInventoryQuantity(snapshot.balance?.availableQty)}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500">
                    Scaled: {snapshot.balance?.availableQty ?? '—'}
                  </p>
                </div>

                <div className="border border-slate-200 rounded-md p-4 space-y-1">
                  <p className="text-xs font-medium text-slate-500">Unavailable Quantity</p>
                  <p className="text-2xl font-semibold font-mono tabular-nums text-amber-700">
                    {formatScaledInventoryQuantity(snapshot.balance?.unavailableQty)}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500">
                    Scaled: {snapshot.balance?.unavailableQty ?? '—'}
                  </p>
                </div>

                <div className="border border-slate-200 rounded-md p-4 space-y-1">
                  <p className="text-xs font-medium text-slate-500">On-Hand Total</p>
                  <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {formatScaledInventoryQuantity(snapshot.balance?.onHandQty)}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500">
                    Scaled: {snapshot.balance?.onHandQty ?? '—'} · Movements:{' '}
                    {snapshot.balance?.processedMovementCount ?? '—'}
                  </p>
                </div>
              </div>
            )}

            {/* Availability check outcome when requestedQty was provided */}
            {snapshot.availability.requestedQty !== null && (
              <div
                className={`border rounded-md px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  snapshot.availability.hasSufficientAvailability
                    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                    : 'border-amber-300 bg-amber-50 text-amber-950'
                }`}
              >
                <div className="space-y-0.5">
                  <p className="font-semibold">
                    Availability Check · Requested{' '}
                    <span className="font-mono tabular-nums">
                      {formatQtyPair(snapshot.availability.requestedQty)}
                    </span>
                  </p>
                  <p className="font-mono text-[11px]">
                    {snapshot.availability.hasSufficientAvailability
                      ? 'Sufficient available stock to fulfill request.'
                      : `Insufficient stock · Shortfall: ${formatQtyPair(snapshot.availability.shortfallQty)} (scaled: ${snapshot.availability.shortfallQty ?? '—'})`}
                  </p>
                </div>
              </div>
            )}
          </section>

          {/* Read-only Reconciliation Report (NO repair button) */}
          <section
            aria-label="Read-only reconciliation report"
            className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                {snapshot.reconciliation.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
                )}
                <h3 className="text-sm font-semibold text-slate-900">
                  Reconciliation Report (Read-Only)
                </h3>
              </div>
              <span className="text-xs font-mono text-slate-500">
                {snapshot.reconciliation.ok ? 'STATUS: OK' : `DISCREPANCIES: ${snapshot.reconciliation.discrepancies.length}`}
                {' · '}
                Checked: {snapshot.reconciliation.checkedAt}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                    <th className="py-2 px-3">Metric</th>
                    <th className="py-2 px-3 text-right whitespace-nowrap">Authoritative Ledger</th>
                    <th className="py-2 px-3 text-right whitespace-nowrap">Derived Projection</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 font-mono tabular-nums text-slate-800">
                  <tr>
                    <td className="py-2 px-3 font-sans text-slate-700">Movement Count</td>
                    <td className="py-2 px-3 text-right">{snapshot.reconciliation.ledgerMovementCount}</td>
                    <td className="py-2 px-3 text-right">
                      {snapshot.reconciliation.projectionMovementCount ?? '—'}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-sans text-slate-700">Max / Checkpoint Seq</td>
                    <td className="py-2 px-3 text-right">
                      {snapshot.reconciliation.ledgerMaxSequence ?? '—'}
                    </td>
                    <td className="py-2 px-3 text-right">
                      {snapshot.reconciliation.projectionLastSequence ?? '—'}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-sans text-slate-700">Available Qty</td>
                    <td className="py-2 px-3 text-right">
                      {formatQtyPair(snapshot.reconciliation.ledgerAvailableQty)}
                    </td>
                    <td className="py-2 px-3 text-right">
                      {formatQtyPair(snapshot.reconciliation.projectionAvailableQty)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-sans text-slate-700">Unavailable Qty</td>
                    <td className="py-2 px-3 text-right">
                      {formatQtyPair(snapshot.reconciliation.ledgerUnavailableQty)}
                    </td>
                    <td className="py-2 px-3 text-right">
                      {formatQtyPair(snapshot.reconciliation.projectionUnavailableQty)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-2 px-3 font-sans text-slate-700">On-Hand Qty</td>
                    <td className="py-2 px-3 text-right">
                      {formatQtyPair(snapshot.reconciliation.ledgerOnHandQty)}
                    </td>
                    <td className="py-2 px-3 text-right">
                      {formatQtyPair(snapshot.reconciliation.projectionOnHandQty)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {snapshot.reconciliation.discrepancies.length > 0 && (
              <div className="space-y-2 pt-2">
                <p className="text-xs font-semibold text-red-900">
                  Detected Discrepancies (repair is intentionally not exposed in the UI)
                </p>
                <div className="overflow-x-auto border border-red-200 rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-red-200 bg-red-50/70 text-red-900 font-medium">
                        <th className="py-2 px-3 whitespace-nowrap">Code</th>
                        <th className="py-2 px-3">Message</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Expected</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Actual</th>
                        <th className="py-2 px-3 text-right whitespace-nowrap">Exact Diff (BigInt)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-red-200 text-red-950">
                      {snapshot.reconciliation.discrepancies.map((d, idx) => (
                        <tr key={`${d.code}-${idx}`}>
                          <td className="py-2 px-3 font-mono whitespace-nowrap">{d.code}</td>
                          <td className="py-2 px-3">{d.message}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap">
                            {d.expected ?? '—'}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap">
                            {d.actual ?? '—'}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-right whitespace-nowrap">
                            {d.difference ?? '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <p className="text-[11px] text-slate-500">
              Projection repair is restricted to authorized backend maintenance workflows and is not
              exposed via HTTP API or UI.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
