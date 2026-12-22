/**
 * Warehouse Inventory Overview Panel (P3.6.8 — Read-Only).
 *
 * Consumes GET /api/warehouses/:warehouseId/inventory/positions?productId=...
 * - Requires explicit warehouse selection and product ID.
 * - Explicitly distinguishes trusted, stale, incomplete, and unavailable data.
 * - Never interprets missing or untrusted projections as zero stock.
 * - Keeps `legacy_unassigned` position counts strictly separate from warehouse positions.
 * - Preserves exact BigInt scaled quantities (QUANTITY_SCALE = 1000).
 * - Zero stock posting, adjustment, transfer, or repair controls.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { validateBatchIdentifierStrict, type WarehouseRecord } from '../../shared/index.ts';
import {
  RequestGuard,
  WarehouseApiError,
  formatWarehouseErrorMessage,
  getWarehouseInventoryPositions,
  isWarehouseAbortedError,
  type WarehouseClientOptions,
  type WarehousePositionsResponseDto,
} from '../../services/warehouseClient.ts';
import {
  WarehouseInlineError,
  WarehouseNotFoundNotice,
  WarehouseTrustStatusSummary,
  formatCompletenessStatusLabel,
  formatFreshnessStatusLabel,
  formatWarehouseQuantity,
} from './warehouseUiHelpers.tsx';

export interface WarehouseInventoryPanelProps {
  contextKey: string;
  clientOptions?: WarehouseClientOptions;
  warehouses: readonly WarehouseRecord[];
  selectedWarehouseId: string;
  onSelectWarehouse: (warehouseId: string) => void;
  onAuthFailure: (err: WarehouseApiError) => void;
}

export function WarehouseInventoryPanel({
  contextKey,
  clientOptions,
  warehouses,
  selectedWarehouseId,
  onSelectWarehouse,
  onAuthFailure,
}: WarehouseInventoryPanelProps) {
  const [productIdInput, setProductIdInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<WarehousePositionsResponseDto | null>(null);
  const [notFoundMessage, setNotFoundMessage] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const guardRef = useRef<RequestGuard>(new RequestGuard());

  useEffect(() => {
    guardRef.current.reset();
    setResult(null);
    setNotFoundMessage(null);
    setError(null);
    setProductIdInput('');
  }, [contextKey]);

  useEffect(() => {
    const guard = guardRef.current;
    return () => guard.reset();
  }, []);

  const loadPositions = useCallback(async () => {
    setError(null);
    setNotFoundMessage(null);
    setResult(null);

    if (!selectedWarehouseId) {
      setError({ message: 'Select an accessible warehouse explicitly before loading inventory positions.' });
      return;
    }

    const prodCheck = validateBatchIdentifierStrict(productIdInput, 'productId');
    if (!prodCheck.valid) {
      setError({ message: prodCheck.message, code: 'VALIDATION_ERROR' });
      return;
    }

    const token = guardRef.current.begin();
    setLoading(true);
    try {
      const res = await getWarehouseInventoryPositions(selectedWarehouseId, prodCheck.value, {
        ...clientOptions,
        signal: token.signal,
      });
      if (!token.isCurrent()) return;
      setResult(res.data);
    } catch (err) {
      if (!token.isCurrent() || isWarehouseAbortedError(err)) return;
      if (err instanceof WarehouseApiError) {
        if (err.statusCode === 401 || err.statusCode === 403) {
          onAuthFailure(err);
          return;
        }
        if (err.statusCode === 404) {
          setNotFoundMessage(formatWarehouseErrorMessage(err));
          return;
        }
        setError({
          message: formatWarehouseErrorMessage(err),
          code: err.warehouseCode ?? err.apiCode,
        });
        return;
      }
      setError({ message: formatWarehouseErrorMessage(err) });
    } finally {
      if (token.isCurrent()) {
        setLoading(false);
      }
    }
  }, [clientOptions, onAuthFailure, productIdInput, selectedWarehouseId]);

  return (
    <div className="space-y-6">
      <section
        aria-labelledby="warehouse-inv-query-heading"
        className="border border-slate-200 bg-white rounded-md p-5 space-y-4"
      >
        <div className="space-y-0.5">
          <h2 id="warehouse-inv-query-heading" className="text-sm font-semibold text-slate-900">
            Warehouse-Scoped Stock Projections (Read-Only)
          </h2>
          <p className="text-xs text-slate-600">
            Displays derived warehouse inventory positions with explicit freshness and completeness
            evidence. Raw projections show physical buckets only (reservations are not netted here).
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadPositions();
          }}
          className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-3 items-end"
        >
          <div className="space-y-1">
            <label
              htmlFor="warehouse-inv-select"
              className="block text-xs font-medium text-slate-700"
            >
              Warehouse <span className="text-red-600">*</span>
            </label>
            <select
              id="warehouse-inv-select"
              value={selectedWarehouseId}
              onChange={(e) => {
                onSelectWarehouse(e.target.value);
                setResult(null);
              }}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
            >
              <option value="">Select a warehouse…</option>
              {warehouses.map((wh) => (
                <option key={wh.identity.id} value={wh.identity.id}>
                  {wh.identity.code} — {wh.identity.nameEn}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="warehouse-inv-product-id"
              className="block text-xs font-medium text-slate-700"
            >
              Product ID <span className="text-red-600">*</span>
            </label>
            <input
              id="warehouse-inv-product-id"
              type="text"
              dir="ltr"
              value={productIdInput}
              onChange={(e) => setProductIdInput(e.target.value)}
              placeholder="e.g. prod-..."
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
          >
            {loading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{loading ? 'Loading…' : 'Load Positions'}</span>
          </button>
        </form>

        {notFoundMessage && <WarehouseNotFoundNotice detail={notFoundMessage} />}
        {error && <WarehouseInlineError message={error.message} code={error.code} />}
      </section>

      {result && (
        <div className="space-y-5">
          <WarehouseTrustStatusSummary
            availabilityTrusted={result.availabilityTrusted}
            freshnessStatus={result.freshnessStatus}
            completenessStatus={result.completeness.status}
            hasProjectedPositions={result.hasProjectedPositions}
            trustReason={result.trustReason}
          />

          {/* Metadata & Legacy Separation (unboxed zero-pill layout) */}
          <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 border border-slate-200 bg-white rounded-md p-4 text-xs">
            <div>
              <dt className="text-slate-500">Freshness</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {formatFreshnessStatusLabel(result.freshnessStatus)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Completeness</dt>
              <dd className="font-semibold text-slate-900 mt-0.5">
                {formatCompletenessStatusLabel(result.completeness.status)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Missing (WH / Product)</dt>
              <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                {result.completeness.missingWarehousePositionCount} /{' '}
                {result.completeness.missingProductPositionCount}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Seq Gaps / Unprocessed</dt>
              <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                {result.completeness.sequenceGapCount} /{' '}
                {result.completeness.unprocessedMovementCount}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Discrepancies</dt>
              <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                {result.discrepancyCount}
              </dd>
            </div>
          </dl>

          {/* Legacy unassigned positions kept strictly separate */}
          <div className="border border-slate-200 bg-slate-50 rounded-md px-4 py-3 text-xs text-slate-700">
            <span className="font-semibold text-slate-900">
              Legacy Unassigned Inventory (Excluded):
            </span>{' '}
            <span className="font-mono" dir="ltr">
              {result.excludedLegacyPositionCount}
            </span>{' '}
            legacy unassigned position(s) exist for this product and are strictly excluded from
            warehouse balances. They are never assigned to any default warehouse.
          </div>

          {/* Positions table — never fabricates zero rows when empty */}
          <section aria-labelledby="warehouse-positions-table-heading" className="space-y-2">
            <h3
              id="warehouse-positions-table-heading"
              className="text-sm font-semibold text-slate-900"
            >
              Warehouse Positions (Physical Buckets · Scale 1000)
            </h3>

            {result.positions.length === 0 ? (
              <div className="border border-amber-200 bg-amber-50/60 rounded-md p-6 text-center space-y-1">
                <p className="text-sm font-medium text-amber-950">
                  No projected positions available for this warehouse and product
                </p>
                <p className="text-xs text-amber-900">
                  Missing projection data is NOT zero stock. Availability remains unavailable until
                  authoritative projections are built and verified.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-md bg-white">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider text-[11px]">
                    <tr>
                      <th scope="col" className="px-4 py-2.5 font-medium">Mode / Batch</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Base Unit</th>
                      <th scope="col" className="px-4 py-2.5 font-medium text-right">Physical Available</th>
                      <th scope="col" className="px-4 py-2.5 font-medium text-right">Unavailable</th>
                      <th scope="col" className="px-4 py-2.5 font-medium text-right">On-Hand</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Checkpoint Seq</th>
                      <th scope="col" className="px-4 py-2.5 font-medium">Freshness &amp; Trust</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {result.positions.map((pos) => {
                      const batchLabel =
                        pos.identity.warehouseScope === 'attributed' &&
                        pos.identity.position.trackingMode === 'batch_tracked'
                          ? pos.identity.position.batchId
                          : 'Non-batch';
                      return (
                        <tr key={pos.positionKey}>
                          <td className="px-4 py-3 font-mono text-slate-900 whitespace-nowrap" dir="ltr">
                            {batchLabel}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-700 whitespace-nowrap" dir="ltr">
                            {pos.baseUnitId}
                          </td>
                          <td className="px-4 py-3 font-mono text-right text-slate-900 whitespace-nowrap" dir="ltr">
                            {pos.isTrusted ? formatWarehouseQuantity(pos.availableQty) : `${formatWarehouseQuantity(pos.availableQty)} (untrusted)`}
                          </td>
                          <td className="px-4 py-3 font-mono text-right text-slate-700 whitespace-nowrap" dir="ltr">
                            {formatWarehouseQuantity(pos.unavailableQty)}
                          </td>
                          <td className="px-4 py-3 font-mono text-right text-slate-900 whitespace-nowrap" dir="ltr">
                            {formatWarehouseQuantity(pos.onHandQty)}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-700 whitespace-nowrap" dir="ltr">
                            {pos.lastProcessedSequence ?? '—'} /{' '}
                            {pos.freshness.authoritativeMaxSequence ?? '—'}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={
                                pos.isTrusted
                                  ? 'font-medium text-emerald-800'
                                  : 'font-medium text-amber-800'
                              }
                            >
                              {formatFreshnessStatusLabel(pos.freshness.status)} ·{' '}
                              {pos.isTrusted ? 'Trusted' : 'Untrusted'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Discrepancies table */}
          {result.discrepancies.length > 0 && (
            <section aria-labelledby="warehouse-discrepancies-heading" className="space-y-2">
              <h3
                id="warehouse-discrepancies-heading"
                className="text-sm font-semibold text-red-950"
              >
                Reconciliation Discrepancies ({result.discrepancies.length})
              </h3>
              <div className="overflow-x-auto border border-red-200 rounded-md bg-white">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-red-50/70 border-b border-red-200 text-red-900 uppercase tracking-wider text-[11px]">
                    <tr>
                      <th scope="col" className="px-4 py-2 font-medium">Code</th>
                      <th scope="col" className="px-4 py-2 font-medium">Message</th>
                      <th scope="col" className="px-4 py-2 font-medium">Expected / Actual</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-red-100">
                    {result.discrepancies.map((d, idx) => (
                      <tr key={`${d.code}-${idx}`}>
                        <td className="px-4 py-2.5 font-mono text-red-900 whitespace-nowrap" dir="ltr">
                          {d.code}
                        </td>
                        <td className="px-4 py-2.5 text-slate-800">{d.message}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-700 whitespace-nowrap" dir="ltr">
                          {d.expected ?? '—'} / {d.actual ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
