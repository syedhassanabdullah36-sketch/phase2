/**
 * Warehouse Planning Preview Panel (P3.6.8 — Read-Only, Non-Persistent).
 *
 * Consumes ONLY the authorized P3.6.7 planning preview endpoints:
 * - GET  /api/warehouses/:warehouseId/inventory/availability/:productId
 * - POST /api/warehouses/:warehouseId/inventory/fefo/plan
 * - POST /api/warehouses/:warehouseId/inventory/reservations/plan
 *
 * Strict boundaries:
 * - Requires explicit warehouse selection.
 * - Performs ZERO independent availability, FEFO, or reservation math in the frontend.
 * - Clearly labels all outputs as non-persistent planning previews (zero state mutation).
 * - Handles HTTP 409 untrusted-data responses explicitly without presenting any allocation.
 * - Preserves exact BigInt scaled quantities (QUANTITY_SCALE = 1000).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  ExpiryBoundaryPolicy,
  validateBatchIdentifierStrict,
  type WarehouseRecord,
} from '../../shared/index.ts';
import {
  RequestGuard,
  WarehouseApiError,
  formatWarehouseErrorMessage,
  getWarehouseAvailability,
  isWarehouseAbortedError,
  parsePositiveDecimalToScaledString,
  planWarehouseFefo,
  planWarehouseReservation,
  validateBusinessDateInput,
  type WarehouseAvailabilitySnapshotDto,
  type WarehouseClientOptions,
  type WarehouseFefoPlanSuccessDto,
  type WarehouseReservationPlanSuccessDto,
} from '../../services/warehouseClient.ts';
import {
  WarehouseInlineError,
  WarehouseNotFoundNotice,
  WarehousePlanningBlockedNotice,
  formatCompletenessStatusLabel,
  formatFreshnessStatusLabel,
  formatPlanningStatusLabel,
  formatWarehouseQuantity,
} from './warehouseUiHelpers.tsx';

export type PlanningMode = 'availability' | 'fefo' | 'reservation';

export interface WarehousePlanningPanelProps {
  contextKey: string;
  clientOptions?: WarehouseClientOptions;
  warehouses: readonly WarehouseRecord[];
  selectedWarehouseId: string;
  initialMode?: PlanningMode;
  onSelectWarehouse: (warehouseId: string) => void;
  onAuthFailure: (err: WarehouseApiError) => void;
}

function AvailabilitySnapshotSection({
  snapshot,
}: {
  snapshot: WarehouseAvailabilitySnapshotDto;
}) {
  return (
    <section
      aria-label="Warehouse availability snapshot"
      className="border border-slate-200 bg-white rounded-md p-5 space-y-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Availability Snapshot (Read-Only · Basis: {snapshot.availabilityBasis})
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Reservations subtracted once: {String(snapshot.reservationSubtractedOnce)} ·
            Execution authorized: {String(snapshot.executionAuthorized)} · Mutated state:{' '}
            {String(snapshot.mutatedState)}
          </p>
        </div>
        <span className="text-xs text-slate-600">
          Completeness: {formatCompletenessStatusLabel(snapshot.completeness.status)}
        </span>
      </div>

      {/* Exact BigInt totals distinguishing physical vs reserved vs net */}
      <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 text-xs">
        <div>
          <dt className="text-slate-500">Physical On-Hand</dt>
          <dd className="font-mono font-semibold text-slate-900 mt-0.5" dir="ltr">
            {formatWarehouseQuantity(snapshot.totalPhysicalOnHandQty)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Physical Available</dt>
          <dd className="font-mono font-semibold text-slate-900 mt-0.5" dir="ltr">
            {formatWarehouseQuantity(snapshot.totalPhysicalAvailableQty)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Blocked / Unavailable</dt>
          <dd className="font-mono font-semibold text-slate-700 mt-0.5" dir="ltr">
            {formatWarehouseQuantity(snapshot.totalBlockedUnavailableQty)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Active Reserved</dt>
          <dd className="font-mono font-semibold text-amber-800 mt-0.5" dir="ltr">
            {formatWarehouseQuantity(snapshot.totalActiveReservedQty)}
          </dd>
        </div>
        <div>
          <dt className="text-slate-500">Net Available</dt>
          <dd className="font-mono font-semibold text-emerald-800 mt-0.5" dir="ltr">
            {formatWarehouseQuantity(snapshot.totalNetAvailableQty)}
          </dd>
        </div>
      </dl>

      <div className="text-[11px] text-slate-600 border-t border-slate-100 pt-3">
        Excluded counts · Legacy unassigned positions:{' '}
        <span className="font-mono" dir="ltr">{snapshot.excludedLegacyPositionCount}</span> · Other
        warehouse positions:{' '}
        <span className="font-mono" dir="ltr">{snapshot.excludedOtherWarehousePositionCount}</span> ·
        Other warehouse reservations:{' '}
        <span className="font-mono" dir="ltr">
          {snapshot.excludedOtherWarehouseReservationCount}
        </span>{' '}
        · Terminal reservations:{' '}
        <span className="font-mono" dir="ltr">{snapshot.excludedTerminalReservationCount}</span>
      </div>

      {snapshot.positions.length > 0 && (
        <div className="overflow-x-auto border border-slate-200 rounded-md">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider text-[11px]">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">Mode / Batch</th>
                <th scope="col" className="px-3 py-2 font-medium text-right">Physical Avail.</th>
                <th scope="col" className="px-3 py-2 font-medium text-right">Unavailable</th>
                <th scope="col" className="px-3 py-2 font-medium text-right">Active Reserved</th>
                <th scope="col" className="px-3 py-2 font-medium text-right">Net Avail.</th>
                <th scope="col" className="px-3 py-2 font-medium">Seq / Freshness</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {snapshot.positions.map((pos) => (
                <tr key={pos.positionKey}>
                  <td className="px-3 py-2 font-mono text-slate-900 whitespace-nowrap" dir="ltr">
                    {pos.trackingMode === 'batch_tracked' ? pos.batchId : 'Non-batch'}
                  </td>
                  <td className="px-3 py-2 font-mono text-right text-slate-900 whitespace-nowrap" dir="ltr">
                    {formatWarehouseQuantity(pos.physicalAvailableQty)}
                  </td>
                  <td className="px-3 py-2 font-mono text-right text-slate-700 whitespace-nowrap" dir="ltr">
                    {formatWarehouseQuantity(pos.blockedUnavailableQty)}
                  </td>
                  <td className="px-3 py-2 font-mono text-right text-amber-800 whitespace-nowrap" dir="ltr">
                    {formatWarehouseQuantity(pos.activeReservedQty)}
                  </td>
                  <td className="px-3 py-2 font-mono text-right text-emerald-800 whitespace-nowrap" dir="ltr">
                    {formatWarehouseQuantity(pos.netAvailableQty)}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-600 whitespace-nowrap" dir="ltr">
                    {pos.lastProcessedSequence}/{pos.latestAuthoritativeSequence} ·{' '}
                    {formatFreshnessStatusLabel(pos.freshnessStatus)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function WarehousePlanningPanel({
  contextKey,
  clientOptions,
  warehouses,
  selectedWarehouseId,
  initialMode = 'availability',
  onSelectWarehouse,
  onAuthFailure,
}: WarehousePlanningPanelProps) {
  const [mode, setMode] = useState<PlanningMode>(initialMode);
  const [productIdInput, setProductIdInput] = useState('');
  const [baseUnitIdInput, setBaseUnitIdInput] = useState('');
  const [requestedQtyInput, setRequestedQtyInput] = useState('');
  const [businessDateInput, setBusinessDateInput] = useState('');
  const [expiryBoundaryPolicy, setExpiryBoundaryPolicy] = useState<ExpiryBoundaryPolicy>(
    ExpiryBoundaryPolicy.OnOrAfter,
  );
  const [expiryTrackingRequired, setExpiryTrackingRequired] = useState(true);
  const [deductActiveReservations, setDeductActiveReservations] = useState(true);

  const [loading, setLoading] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [notFoundMessage, setNotFoundMessage] = useState<string | null>(null);
  const [blockedError, setBlockedError] = useState<WarehouseApiError | null>(null);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);

  const [availabilityResult, setAvailabilityResult] =
    useState<WarehouseAvailabilitySnapshotDto | null>(null);
  const [fefoResult, setFefoResult] = useState<WarehouseFefoPlanSuccessDto | null>(null);
  const [reservationResult, setReservationResult] =
    useState<WarehouseReservationPlanSuccessDto | null>(null);

  const guardRef = useRef<RequestGuard>(new RequestGuard());

  const clearOutputs = useCallback(() => {
    setValidationError(null);
    setNotFoundMessage(null);
    setBlockedError(null);
    setError(null);
    setAvailabilityResult(null);
    setFefoResult(null);
    setReservationResult(null);
  }, []);

  useEffect(() => {
    guardRef.current.reset();
    clearOutputs();
  }, [clearOutputs, contextKey]);

  useEffect(() => {
    const guard = guardRef.current;
    return () => guard.reset();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    clearOutputs();

    if (!selectedWarehouseId) {
      setValidationError('Select an accessible warehouse explicitly before running a planning preview.');
      return;
    }

    const prodCheck = validateBatchIdentifierStrict(productIdInput, 'productId');
    if (!prodCheck.valid) {
      setValidationError(prodCheck.message);
      return;
    }

    const token = guardRef.current.begin();
    setLoading(true);

    try {
      if (mode === 'availability') {
        const res = await getWarehouseAvailability(selectedWarehouseId, prodCheck.value, {
          ...clientOptions,
          signal: token.signal,
        });
        if (!token.isCurrent()) return;
        setAvailabilityResult(res.data);
        return;
      }

      // FEFO & Reservation planning previews require positive exact scaled quantity
      const qtyCheck = parsePositiveDecimalToScaledString(requestedQtyInput);
      if (!qtyCheck.valid) {
        setValidationError(qtyCheck.message);
        return;
      }

      let businessDate: string | undefined;
      if (businessDateInput.trim().length > 0) {
        const dateCheck = validateBusinessDateInput(businessDateInput);
        if (!dateCheck.valid) {
          setValidationError(dateCheck.message);
          return;
        }
        businessDate = dateCheck.date;
      }

      const baseUnitId =
        baseUnitIdInput.trim().length > 0 ? baseUnitIdInput.trim() : undefined;

      if (mode === 'fefo') {
        const res = await planWarehouseFefo(
          selectedWarehouseId,
          {
            productId: prodCheck.value,
            requestedQuantity: qtyCheck.scaled,
            ...(baseUnitId !== undefined ? { baseUnitId } : {}),
            ...(businessDate !== undefined ? { businessDate } : {}),
            policy: {
              expiryBoundaryPolicy,
              expiryTrackingRequired,
            },
            deductActiveReservations,
          },
          { ...clientOptions, signal: token.signal },
        );
        if (!token.isCurrent()) return;
        setFefoResult(res.data);
        return;
      }

      const res = await planWarehouseReservation(
        selectedWarehouseId,
        {
          productId: prodCheck.value,
          requestedQuantity: qtyCheck.scaled,
          ...(baseUnitId !== undefined ? { baseUnitId } : {}),
          ...(businessDate !== undefined ? { businessDate } : {}),
          expiryTrackingRequired,
        },
        { ...clientOptions, signal: token.signal },
      );
      if (!token.isCurrent()) return;
      setReservationResult(res.data);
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
        if (err.statusCode === 409) {
          setBlockedError(err);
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
  }

  return (
    <div className="space-y-6">
      <div className="border border-slate-300 bg-slate-50 rounded-md px-4 py-3 text-xs text-slate-800">
        <strong className="font-semibold text-slate-900">
          Non-Persistent Planning Preview (Read-Only · Zero State Mutation)
        </strong>{' '}
        · All availability, FEFO ordering, and reservation planning results are computed strictly on
        the server. Previews never reserve stock, post ledger entries, or authorize execution.
      </div>

      <section
        aria-labelledby="warehouse-plan-form-heading"
        className="border border-slate-200 bg-white rounded-md p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="warehouse-plan-form-heading" className="text-sm font-semibold text-slate-900">
            Configure Planning Preview
          </h2>
          <div role="radiogroup" aria-label="Planning preview mode" className="flex flex-wrap gap-2">
            {(
              [
                { id: 'availability', label: 'Availability' },
                { id: 'fefo', label: 'FEFO Plan' },
                { id: 'reservation', label: 'Reservation Plan' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={mode === opt.id}
                onClick={() => {
                  setMode(opt.id);
                  clearOutputs();
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap ${
                  mode === opt.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="space-y-1">
              <label
                htmlFor="warehouse-plan-select"
                className="block text-xs font-medium text-slate-700"
              >
                Warehouse <span className="text-red-600">*</span>
              </label>
              <select
                id="warehouse-plan-select"
                value={selectedWarehouseId}
                onChange={(e) => {
                  onSelectWarehouse(e.target.value);
                  clearOutputs();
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
                htmlFor="warehouse-plan-product-id"
                className="block text-xs font-medium text-slate-700"
              >
                Product ID <span className="text-red-600">*</span>
              </label>
              <input
                id="warehouse-plan-product-id"
                type="text"
                dir="ltr"
                value={productIdInput}
                onChange={(e) => setProductIdInput(e.target.value)}
                placeholder="e.g. prod-..."
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
              />
            </div>

            {mode !== 'availability' && (
              <>
                <div className="space-y-1">
                  <label
                    htmlFor="warehouse-plan-qty"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Requested Quantity (decimal, max 3 dp) <span className="text-red-600">*</span>
                  </label>
                  <input
                    id="warehouse-plan-qty"
                    type="text"
                    inputMode="decimal"
                    dir="ltr"
                    value={requestedQtyInput}
                    onChange={(e) => setRequestedQtyInput(e.target.value)}
                    placeholder="e.g. 5.250"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="warehouse-plan-business-date"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Business Date (YYYY-MM-DD)
                  </label>
                  <input
                    id="warehouse-plan-business-date"
                    type="text"
                    dir="ltr"
                    value={businessDateInput}
                    onChange={(e) => setBusinessDateInput(e.target.value)}
                    placeholder="2026-12-20"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="warehouse-plan-base-unit"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Base Unit ID (optional)
                  </label>
                  <input
                    id="warehouse-plan-base-unit"
                    type="text"
                    dir="ltr"
                    value={baseUnitIdInput}
                    onChange={(e) => setBaseUnitIdInput(e.target.value)}
                    placeholder="e.g. unit-ea"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
                  />
                </div>
              </>
            )}

            {mode === 'fefo' && (
              <div className="space-y-1">
                <label
                  htmlFor="warehouse-plan-expiry-boundary"
                  className="block text-xs font-medium text-slate-700"
                >
                  Expiry Boundary Policy
                </label>
                <select
                  id="warehouse-plan-expiry-boundary"
                  value={expiryBoundaryPolicy}
                  onChange={(e) =>
                    setExpiryBoundaryPolicy(e.target.value as ExpiryBoundaryPolicy)
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900"
                >
                  <option value={ExpiryBoundaryPolicy.OnOrAfter}>on_or_after</option>
                  <option value={ExpiryBoundaryPolicy.After}>after</option>
                </select>
              </div>
            )}
          </div>

          {mode !== 'availability' && (
            <div className="flex flex-wrap gap-6 text-xs text-slate-800 pt-1">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={expiryTrackingRequired}
                  onChange={(e) => setExpiryTrackingRequired(e.target.checked)}
                  className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span>Expiry tracking required</span>
              </label>

              {mode === 'fefo' && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deductActiveReservations}
                    onChange={(e) => setDeductActiveReservations(e.target.checked)}
                    className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  <span>Deduct active reservations once</span>
                </label>
              )}
            </div>
          )}

          {validationError && <WarehouseInlineError message={validationError} code="VALIDATION_ERROR" />}
          {notFoundMessage && <WarehouseNotFoundNotice detail={notFoundMessage} />}
          {blockedError && <WarehousePlanningBlockedNotice error={blockedError} />}
          {error && <WarehouseInlineError message={error.message} code={error.code} />}

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
          >
            {loading && <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            <span>
              {loading
                ? 'Running Preview…'
                : mode === 'availability'
                  ? 'Run Availability Preview'
                  : mode === 'fefo'
                    ? 'Run FEFO Plan Preview'
                    : 'Run Reservation Plan Preview'}
            </span>
          </button>
        </form>
      </section>

      {/* Availability Preview Result */}
      {availabilityResult && <AvailabilitySnapshotSection snapshot={availabilityResult} />}

      {/* FEFO Plan Preview Result */}
      {fefoResult && (
        <div className="space-y-4">
          <section
            aria-label="FEFO planning preview result"
            className="border border-slate-200 bg-white rounded-md p-5 space-y-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  FEFO Plan Preview · {formatPlanningStatusLabel(fefoResult.fefoPlan.status)}
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Non-persistent preview · Business date:{' '}
                  <span className="font-mono" dir="ltr">{fefoResult.fefoPlan.businessDate}</span> ·
                  Reservations deducted once: {String(fefoResult.reservationsDeductedOnce)} ·
                  Partial issue authorized: {String(fefoResult.fefoPlan.partialIssueAuthorized)}
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-600" dir="ltr">
                mutatedState: {String(fefoResult.mutatedState)}
              </span>
            </div>

            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <dt className="text-slate-500">Requested Qty</dt>
                <dd className="font-mono font-semibold text-slate-900 mt-0.5" dir="ltr">
                  {formatWarehouseQuantity(fefoResult.fefoPlan.requestedQty)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Planned Allocated</dt>
                <dd className="font-mono font-semibold text-emerald-800 mt-0.5" dir="ltr">
                  {formatWarehouseQuantity(fefoResult.fefoPlan.totalAllocatedQty)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Remaining Unallocated</dt>
                <dd className="font-mono font-semibold text-amber-800 mt-0.5" dir="ltr">
                  {formatWarehouseQuantity(fefoResult.fefoPlan.remainingUnallocatedQty)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Shortfall</dt>
                <dd className="font-semibold text-slate-900 mt-0.5">
                  {fefoResult.fefoPlan.hasShortfall ? 'Yes' : 'No'}
                </dd>
              </div>
            </dl>

            {fefoResult.fefoPlan.allocations.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider text-[11px]">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Rank</th>
                      <th scope="col" className="px-3 py-2 font-medium">Batch</th>
                      <th scope="col" className="px-3 py-2 font-medium">Expiry</th>
                      <th scope="col" className="px-3 py-2 font-medium text-right">Avail. Before</th>
                      <th scope="col" className="px-3 py-2 font-medium text-right">Planned Alloc.</th>
                      <th scope="col" className="px-3 py-2 font-medium text-right">Avail. After</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {fefoResult.fefoPlan.allocations.map((line) => (
                      <tr key={line.batchId}>
                        <td className="px-3 py-2 font-mono text-slate-700" dir="ltr">{line.rank}</td>
                        <td className="px-3 py-2 font-mono text-slate-900 whitespace-nowrap" dir="ltr">
                          {line.batchNumber} · {line.batchId}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap" dir="ltr">
                          {line.expiryDate ?? 'None'}
                        </td>
                        <td className="px-3 py-2 font-mono text-right text-slate-700" dir="ltr">
                          {formatWarehouseQuantity(line.availableBeforeQty)}
                        </td>
                        <td className="px-3 py-2 font-mono text-right font-semibold text-emerald-800" dir="ltr">
                          {formatWarehouseQuantity(line.allocatedQty)}
                        </td>
                        <td className="px-3 py-2 font-mono text-right text-slate-700" dir="ltr">
                          {formatWarehouseQuantity(line.availableAfterPlannedQty)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {fefoResult.fefoPlan.excludedBatches.length > 0 && (
              <div className="space-y-1.5 text-xs">
                <h4 className="font-semibold text-slate-800">
                  Excluded Batches ({fefoResult.fefoPlan.excludedBatches.length})
                </h4>
                <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                  {fefoResult.fefoPlan.excludedBatches.map((ex) => (
                    <li
                      key={ex.batchId}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="font-mono text-slate-900" dir="ltr">
                        {ex.batchNumber} ({ex.batchId})
                      </span>
                      <span className="text-slate-600">{ex.reasons.join(' · ')}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <AvailabilitySnapshotSection snapshot={fefoResult.availabilitySnapshot} />
        </div>
      )}

      {/* Reservation Plan Preview Result */}
      {reservationResult && (
        <div className="space-y-4">
          <section
            aria-label="Reservation planning preview result"
            className="border border-slate-200 bg-white rounded-md p-5 space-y-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Reservation Plan Preview ·{' '}
                  {formatPlanningStatusLabel(reservationResult.reservationPlan.status)}
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Non-persistent preview · Reservation NOT created · Execution authorized:{' '}
                  {String(reservationResult.executionAuthorized)} · Mutated state:{' '}
                  {String(reservationResult.mutatedState)}
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-600" dir="ltr">
                cutoff: {reservationResult.reservationPlan.effectiveExpiryCutoffDate ?? '—'}
              </span>
            </div>

            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <dt className="text-slate-500">Requested Qty</dt>
                <dd className="font-mono font-semibold text-slate-900 mt-0.5" dir="ltr">
                  {formatWarehouseQuantity(reservationResult.reservationPlan.requestedQty)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Planned Allocated</dt>
                <dd className="font-mono font-semibold text-emerald-800 mt-0.5" dir="ltr">
                  {formatWarehouseQuantity(
                    reservationResult.reservationPlan.totalAllocatedQty ??
                      reservationResult.reservationPlan.allocatableQty,
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Shortfall / Unallocated</dt>
                <dd className="font-mono font-semibold text-amber-800 mt-0.5" dir="ltr">
                  {formatWarehouseQuantity(
                    reservationResult.reservationPlan.shortfallQty ??
                      reservationResult.reservationPlan.remainingUnallocatedQty,
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Excluded Terminal Res.</dt>
                <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                  {reservationResult.excludedTerminalReservationCount}
                </dd>
              </div>
            </dl>

            {reservationResult.warehouseAllocations.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider text-[11px]">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Rank</th>
                      <th scope="col" className="px-3 py-2 font-medium">Batch</th>
                      <th scope="col" className="px-3 py-2 font-medium">Expiry</th>
                      <th scope="col" className="px-3 py-2 font-medium text-right">Avail. Before</th>
                      <th scope="col" className="px-3 py-2 font-medium text-right">Planned Alloc.</th>
                      <th scope="col" className="px-3 py-2 font-medium text-right">Avail. After</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {reservationResult.warehouseAllocations.map((line) => (
                      <tr key={line.batchId}>
                        <td className="px-3 py-2 font-mono text-slate-700" dir="ltr">{line.rank}</td>
                        <td className="px-3 py-2 font-mono text-slate-900 whitespace-nowrap" dir="ltr">
                          {line.batchNumber} · {line.batchId}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap" dir="ltr">
                          {line.expiryDate ?? 'None'}
                        </td>
                        <td className="px-3 py-2 font-mono text-right text-slate-700" dir="ltr">
                          {formatWarehouseQuantity(line.availableBeforeQty)}
                        </td>
                        <td className="px-3 py-2 font-mono text-right font-semibold text-emerald-800" dir="ltr">
                          {formatWarehouseQuantity(line.allocatedQty)}
                        </td>
                        <td className="px-3 py-2 font-mono text-right text-slate-700" dir="ltr">
                          {formatWarehouseQuantity(line.availableAfterPlannedQty)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {reservationResult.reservationPlan.issues.length > 0 && (
              <div className="space-y-1.5 text-xs">
                <h4 className="font-semibold text-amber-950">
                  Planning Issues ({reservationResult.reservationPlan.issues.length})
                </h4>
                <ul className="divide-y divide-amber-200 border border-amber-200 bg-amber-50/50 rounded-md">
                  {reservationResult.reservationPlan.issues.map((issue, idx) => (
                    <li key={`${issue.code}-${idx}`} className="px-3 py-2 space-y-0.5">
                      <span className="font-mono text-[11px] text-amber-900" dir="ltr">
                        {issue.code}
                      </span>
                      <p className="text-amber-950">{issue.message}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <AvailabilitySnapshotSection snapshot={reservationResult.availabilitySnapshot} />
        </div>
      )}
    </div>
  );
}
