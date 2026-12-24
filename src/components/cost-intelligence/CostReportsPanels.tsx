/**
 * P3.9.12 — Supported Cost Intelligence Report Panels:
 * 1. ValuationReportPanel (P3.9.8 via POST /api/cost-intelligence/valuation/evaluate)
 * 2. CogsMarginReportPanel (P3.9.9 via POST /api/cost-intelligence/cogs-margin/evaluate)
 * 3. ReturnsDamageReportPanel (P3.9.10 via POST /api/cost-intelligence/returns-damage/reconcile)
 * 4. CostExceptionsPanel (aggregates server findings & discrepant records across loaded reports)
 *
 * Strict invariant: ZERO client-side financial calculations. Every monetary,
 * quantity, ratio, and status value is rendered directly from the server payload.
 */

import { useMemo, useState } from 'react';
import { INVENTORY_PERMISSIONS } from '../../shared/index.ts';
import {
  COST_INTELLIGENCE_ENDPOINTS,
  type CostEvaluationEnvelope,
  type CostResourceState,
} from '../../services/costIntelligenceClient.ts';
import {
  EMPTY_COST_FILTERS,
  asNonEmptyString,
  asRecord,
  classifyMarginTrust,
  classifyReconciliationTrust,
  classifyValuationTrust,
  extractArrayRecords,
  extractCostFindings,
  extractStringArray,
  extractTruncatedFindingCount,
  extractUnresolvedOwnerDecisions,
  formatBasisPointsExact,
  formatExactPaisa,
  formatExactQty,
  formatRationalUnitCost,
  isExplicitZeroValue,
  matchesCostRowFilters,
  parseCallerJsonEnvelope,
  type CostLabels,
  type CostReportFilters,
  type CostUiCapabilities,
  type NormalizedCostFinding,
} from './costIntelligenceModel.ts';
import {
  CostEmptyState,
  CostEvidenceBadge,
  CostFindingsTable,
  CostJsonComposer,
  CostLoadingSkeleton,
  CostMetricCard,
  CostPermissionNotice,
  CostProvenancePanel,
  CostReportFilterBar,
  CostStatusBanner,
} from './costIntelligenceUiHelpers.tsx';

// ============================================================================
// 1. Inventory Valuation Report (P3.9.8)
// ============================================================================

type ValuationDimension = 'products' | 'warehouses' | 'batches' | 'pools';

export function ValuationReportPanel({
  labels,
  capabilities,
  state,
  onEvaluate,
}: {
  labels: CostLabels;
  capabilities: CostUiCapabilities;
  state: CostResourceState<CostEvaluationEnvelope>;
  onEvaluate: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const [inputText, setInputText] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [dimension, setDimension] = useState<ValuationDimension>('products');
  const [filters, setFilters] = useState<CostReportFilters>(EMPTY_COST_FILTERS);

  const valuation = state.status === 'loaded' ? asRecord(state.data?.valuation) : null;
  const recon = asRecord(valuation?.reconciliation);
  const currency = asNonEmptyString(valuation?.currency) ?? 'PKR';
  const components = asRecord(recon?.totalComponentBreakdown);

  const rows = useMemo(() => {
    if (!valuation) return [];
    if (dimension === 'products') return extractArrayRecords(valuation, 'productRollups');
    if (dimension === 'warehouses') return extractArrayRecords(valuation, 'warehouseRollups');
    if (dimension === 'batches') return extractArrayRecords(valuation, 'batchRollups');
    return extractArrayRecords(valuation, 'poolValuations');
  }, [valuation, dimension]);

  const filteredRows = useMemo(
    () => rows.filter((row) => matchesCostRowFilters(row, filters)),
    [rows, filters],
  );

  const ownerDecisions = extractUnresolvedOwnerDecisions(valuation, 'unresolvedOwnerDecisions');

  function handleRun() {
    const parsed = parseCallerJsonEnvelope(inputText);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    setLocalError(null);
    void onEvaluate(parsed.value);
  }

  return (
    <div className="space-y-6">
      {capabilities.isAuthenticated && !capabilities.canReadCostIntelligence ? (
        <CostPermissionNotice
          permission={INVENTORY_PERMISSIONS.READ}
          featureName={labels.tabs.valuation}
        />
      ) : (
        <CostJsonComposer
          id="cost-valuation-input"
          label="Evaluate Inventory Valuation Snapshot (P3.9.8)"
          endpoint={COST_INTELLIGENCE_ENDPOINTS.evaluateValuation}
          value={inputText}
          onChange={setInputText}
          onEvaluate={handleRun}
          onClear={() => {
            setInputText('');
            setLocalError(null);
          }}
          loading={state.status === 'loading'}
          localError={localError}
          labels={labels}
          placeholder='{"request": {...}, "referenceTime": "2026-06-01T10:00:00.000Z", "maxAgeMs": 86400000}'
        />
      )}

      {state.status === 'loading' && (
        <CostLoadingSkeleton rows={4} label="Evaluating inventory valuation snapshot..." />
      )}
      <CostStatusBanner state={state} />

      {state.status === 'idle' && (
        <CostEmptyState
          title="No Valuation Snapshot Evaluated Yet"
          description="Submit a caller-supplied P3.9.8 valuation request envelope above to inspect product, warehouse, batch, and pool rollups. No live database valuation exists in this repository."
        />
      )}

      {state.status === 'loaded' && state.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">{labels.tabs.valuation}</h2>
            <CostEvidenceBadge
              kind={recon ? classifyValuationTrust(recon.coverageStatus) : 'unavailable'}
              labels={labels}
              textOverride={
                recon
                  ? `Coverage: ${String(recon.coverageStatus ?? 'UNKNOWN')} (${formatBasisPointsExact(recon.coverageBasisPoints)})`
                  : 'No Valuation Computed'
              }
            />
          </div>

          {recon && (
            <>
              <p className="text-xs text-slate-600">{labels.summaryScopeLabel}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <CostMetricCard
                  label="Total Valued Value"
                  value={formatExactPaisa(recon.totalValuedValue, currency)}
                  trustKind={classifyValuationTrust(recon.coverageStatus)}
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(recon.totalValuedValue)}
                  subtext={`Pools: ${String(recon.valuedPoolCount ?? '—')} valued / ${String(recon.partiallyValuedPoolCount ?? '—')} partial / ${String(recon.unvaluedPoolCount ?? '—')} unvalued`}
                />
                <CostMetricCard
                  label="Valued Quantity"
                  value={formatExactQty(recon.totalValuedQuantity)}
                  trustKind={classifyValuationTrust(recon.coverageStatus)}
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(recon.totalValuedQuantity)}
                  subtext={`Physical qty: ${formatExactQty(recon.totalPhysicalQuantity)}`}
                />
                <CostMetricCard
                  label="Unvalued Stock Quantity"
                  value={formatExactQty(recon.totalUnvaluedQuantity)}
                  trustKind={
                    isExplicitZeroValue(recon.totalUnvaluedQuantity) ? 'verified' : 'partial'
                  }
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(recon.totalUnvaluedQuantity)}
                  subtext="Zero cost assigned to unvalued: No"
                />
                <CostMetricCard
                  label="Valuation Coverage"
                  value={formatBasisPointsExact(recon.coverageBasisPoints)}
                  trustKind={classifyValuationTrust(recon.coverageStatus)}
                  labels={labels}
                  subtext={`Qty reconcile: ${recon.allPoolsReconcileQuantity === true ? 'Yes' : 'No'} · Val reconcile: ${recon.allPoolsReconcileValue === true ? 'Yes' : 'No'} · FEFO diff: ${String(recon.fefoDivergenceCount ?? '—')}`}
                />
              </div>

              {components && (
                <div className="border border-slate-200 bg-slate-50 rounded-lg p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-900">
                      Exact Cost Component Breakdown
                    </h3>
                    <CostEvidenceBadge
                      kind={components.sumMatchesTotal === true ? 'verified' : 'conflicting'}
                      labels={labels}
                      textOverride={
                        components.sumMatchesTotal === true ? 'Sum Matches Total' : 'Component Mismatch'
                      }
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs tabular-nums" dir="ltr">
                    <div>
                      <span className="block text-[11px] text-slate-600">Source Purchase</span>
                      <span className="font-mono text-slate-900">
                        {formatExactPaisa(components.source_purchase, currency)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-600">Freight / Handling</span>
                      <span className="font-mono text-slate-900">
                        {formatExactPaisa(components.freight_handling, currency)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-600">Discount / Rebate</span>
                      <span className="font-mono text-slate-900">
                        {formatExactPaisa(components.trade_discount_rebate, currency)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-600">Non-Recoverable Tax</span>
                      <span className="font-mono text-slate-900">
                        {formatExactPaisa(components.non_recoverable_tax, currency)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-600">Total</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {formatExactPaisa(components.total, currency)}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Dimension Switcher */}
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Valuation report breakdown">
                {(
                  [
                    ['products', 'By Product'],
                    ['warehouses', 'By Warehouse'],
                    ['batches', 'By Batch'],
                    ['pools', 'Cost Pools'],
                  ] as const
                ).map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={dimension === id}
                    onClick={() => setDimension(id)}
                    className={`px-3 py-1.5 min-h-[40px] text-xs font-medium rounded-md border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap ${
                      dimension === id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {text}
                  </button>
                ))}
              </div>

              <CostReportFilterBar
                idPrefix="val-filter"
                filters={filters}
                onChange={setFilters}
                onReset={() => setFilters(EMPTY_COST_FILTERS)}
                statusOptions={['VALUED', 'PARTIALLY_VALUED', 'UNVALUED']}
                shownCount={filteredRows.length}
                totalCount={rows.length}
                labels={labels}
              />

              {filteredRows.length === 0 ? (
                <CostEmptyState
                  title={rows.length === 0 ? 'Empty Dataset' : 'No Matching Rows'}
                  description={
                    rows.length === 0
                      ? 'The server returned zero valuation rows for this dimension.'
                      : 'Adjust display filters to view returned rows.'
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-600">
                        <th className="py-2 pr-4 font-medium">
                          {dimension === 'products'
                            ? 'Product'
                            : dimension === 'warehouses'
                              ? 'Warehouse'
                              : dimension === 'batches'
                                ? 'Batch / Attribution'
                                : 'Pool Key'}
                        </th>
                        <th className="py-2 pr-4 font-medium">Status</th>
                        <th className="py-2 pr-4 font-medium text-right">Valued Qty</th>
                        <th className="py-2 pr-4 font-medium text-right">Unvalued Qty</th>
                        <th className="py-2 pr-4 font-medium text-right">Valued Amount</th>
                        <th className="py-2 font-medium">Unit Cost / Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row, idx) => (
                        <tr
                          key={`${String(row.poolKey ?? row.productId ?? row.warehouseId ?? row.batchId ?? idx)}-${idx}`}
                          className="border-b border-slate-100 last:border-b-0"
                        >
                          <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-900 whitespace-nowrap" dir="ltr">
                            {dimension === 'products'
                              ? `${String(row.productId ?? '—')} (${String(row.baseUnitId ?? '—')})`
                              : dimension === 'warehouses'
                                ? String(row.warehouseId ?? row.attributionLabel ?? 'Unassigned')
                                : dimension === 'batches'
                                  ? String(row.batchId ?? row.batchLabel ?? 'Pooled')
                                  : String(row.poolKey ?? '—')}
                          </td>
                          <td className="py-2.5 pr-4 whitespace-nowrap">
                            <CostEvidenceBadge
                              kind={classifyValuationTrust(row.status)}
                              labels={labels}
                              textOverride={String(row.status ?? 'UNAVAILABLE')}
                            />
                          </td>
                          <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap" dir="ltr">
                            {formatExactQty(
                              dimension === 'pools' ? row.endingValuedQuantity : row.valuedQuantity,
                            )}
                          </td>
                          <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap" dir="ltr">
                            {formatExactQty(row.unvaluedQuantity)}
                          </td>
                          <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-900" dir="ltr">
                            {formatExactPaisa(
                              dimension === 'pools' ? row.endingValuedValue : row.valuedAmount,
                              currency,
                            )}
                          </td>
                          <td className="py-2.5 text-[11px] text-slate-700 font-mono" dir="ltr">
                            {dimension === 'batches'
                              ? String(row.attributionBasis ?? '—')
                              : dimension === 'warehouses'
                                ? String(row.attributionLabel ?? '—')
                                : formatRationalUnitCost(row.unitCostRational)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {ownerDecisions.length > 0 && (
                <div className="border-t border-slate-200 pt-4 space-y-2">
                  <h4 className="text-xs font-semibold text-slate-900">
                    Unresolved Owner Decisions ({ownerDecisions.length})
                  </h4>
                  <ul className="space-y-1 text-[11px] text-slate-700" dir="ltr">
                    {ownerDecisions.map((od) => (
                      <li
                        key={od.id}
                        className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
                        title={od.optionsSummary ?? undefined}
                      >
                        <span className="font-mono font-semibold text-slate-900">{od.id}</span>
                        {od.topic && <span>{od.topic}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}

          <CostProvenancePanel envelope={state.data} nestedKey="valuation" labels={labels} />
          <CostFindingsTable source="valuation" envelope={state.data} labels={labels} />
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 2. COGS & Gross Margin Report (P3.9.9)
// ============================================================================

type CogsDimension = 'lines' | 'products' | 'warehouses' | 'batches';

export function CogsMarginReportPanel({
  labels,
  capabilities,
  state,
  onEvaluate,
}: {
  labels: CostLabels;
  capabilities: CostUiCapabilities;
  state: CostResourceState<CostEvaluationEnvelope>;
  onEvaluate: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const [inputText, setInputText] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [dimension, setDimension] = useState<CogsDimension>('lines');
  const [filters, setFilters] = useState<CostReportFilters>(EMPTY_COST_FILTERS);

  const report = state.status === 'loaded' ? asRecord(state.data?.report) : null;
  const recon = asRecord(report?.reconciliation);
  const currency = asNonEmptyString(report?.currency) ?? 'PKR';
  const aggregateReasons = extractStringArray(recon, 'aggregateUnavailableReasons');

  const rows = useMemo(() => {
    if (!report) return [];
    if (dimension === 'lines') return extractArrayRecords(report, 'lineEvaluations');
    if (dimension === 'products') return extractArrayRecords(report, 'productRollups');
    if (dimension === 'warehouses') return extractArrayRecords(report, 'warehouseRollups');
    return extractArrayRecords(report, 'batchRollups');
  }, [report, dimension]);

  const filteredRows = useMemo(
    () => rows.filter((row) => matchesCostRowFilters(row, filters)),
    [rows, filters],
  );

  function handleRun() {
    const parsed = parseCallerJsonEnvelope(inputText);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    setLocalError(null);
    void onEvaluate(parsed.value);
  }

  return (
    <div className="space-y-6">
      {capabilities.isAuthenticated && !capabilities.canReadCostIntelligence ? (
        <CostPermissionNotice
          permission={INVENTORY_PERMISSIONS.READ}
          featureName={labels.tabs['cogs-margin']}
        />
      ) : (
        <CostJsonComposer
          id="cost-cogs-input"
          label="Evaluate COGS & Gross Margin Snapshot (P3.9.9)"
          endpoint={COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin}
          value={inputText}
          onChange={setInputText}
          onEvaluate={handleRun}
          onClear={() => {
            setInputText('');
            setLocalError(null);
          }}
          loading={state.status === 'loading'}
          localError={localError}
          labels={labels}
          placeholder='{"request": {...}, "referenceTime": "2026-06-01T10:00:00.000Z", "maxAgeMs": 86400000}'
        />
      )}

      {state.status === 'loading' && (
        <CostLoadingSkeleton rows={4} label="Evaluating COGS and gross margin snapshot..." />
      )}
      <CostStatusBanner state={state} />

      {state.status === 'idle' && (
        <CostEmptyState
          title="No COGS & Gross Margin Snapshot Evaluated Yet"
          description="Submit a caller-supplied P3.9.9 request envelope above. Missing revenue or COGS evidence is always surfaced as Unavailable with its exact reason — never zero."
        />
      )}

      {state.status === 'loaded' && state.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">{labels.tabs['cogs-margin']}</h2>
            <CostEvidenceBadge
              kind={recon ? classifyMarginTrust(recon.aggregateMarginStatus) : 'unavailable'}
              labels={labels}
              textOverride={
                recon
                  ? `Aggregate Margin: ${String(recon.aggregateMarginStatus ?? 'UNAVAILABLE')}`
                  : 'No Report Computed'
              }
            />
          </div>

          {recon && (
            <>
              <p className="text-xs text-slate-600">{labels.summaryScopeLabel}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <CostMetricCard
                  label="Aggregate Net Revenue"
                  value={formatExactPaisa(recon.aggregateNetRevenue, currency)}
                  trustKind={recon.aggregateNetRevenue !== null ? 'verified' : 'unavailable'}
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(recon.aggregateNetRevenue)}
                  subtext={`Coverage: ${formatBasisPointsExact(recon.revenueCoverageBasisPoints)} · Avail subtotal: ${formatExactPaisa(recon.availableRevenueSubtotal, currency)}`}
                />
                <CostMetricCard
                  label="Aggregate Net COGS"
                  value={formatExactPaisa(recon.aggregateNetCogs, currency)}
                  trustKind={recon.aggregateNetCogs !== null ? 'verified' : 'unavailable'}
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(recon.aggregateNetCogs)}
                  subtext={`Coverage: ${formatBasisPointsExact(recon.cogsCoverageBasisPoints)} · Avail subtotal: ${formatExactPaisa(recon.availableCogsSubtotal, currency)}`}
                />
                <CostMetricCard
                  label="Aggregate Gross Profit"
                  value={formatExactPaisa(recon.aggregateGrossProfit, currency)}
                  trustKind={classifyMarginTrust(recon.aggregateMarginStatus)}
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(recon.aggregateGrossProfit)}
                  subtext={`Lines: ${String(recon.marginAvailableLineCount ?? '—')} avail / ${String(recon.marginUnavailableLineCount ?? '—')} unavail`}
                />
                <CostMetricCard
                  label="Aggregate Gross Margin"
                  value={formatBasisPointsExact(recon.aggregateGrossMarginBasisPoints)}
                  trustKind={classifyMarginTrust(recon.aggregateMarginStatus)}
                  labels={labels}
                  isExplicitZero={recon.aggregateGrossMarginBasisPoints === '0'}
                  subtext={`Unmatched sold qty: ${formatExactQty(recon.totalUnmatchedSoldQuantity)}`}
                  reason={
                    aggregateReasons.length > 0
                      ? `Reason: ${aggregateReasons.join(', ')}`
                      : undefined
                  }
                />
              </div>

              {aggregateReasons.length > 0 && (
                <div
                  role="status"
                  className="border border-amber-200 bg-amber-50 rounded-lg p-4 text-xs text-amber-950 space-y-1"
                >
                  <p className="font-semibold">
                    Why aggregate margin cannot be calculated:
                  </p>
                  <p className="font-mono text-[11px]" dir="ltr">
                    {aggregateReasons.join(' · ')}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="COGS report breakdown">
                {(
                  [
                    ['lines', 'Sales Lines'],
                    ['products', 'By Product'],
                    ['warehouses', 'By Warehouse'],
                    ['batches', 'By Batch'],
                  ] as const
                ).map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={dimension === id}
                    onClick={() => setDimension(id)}
                    className={`px-3 py-1.5 min-h-[40px] text-xs font-medium rounded-md border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap ${
                      dimension === id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {text}
                  </button>
                ))}
              </div>

              <CostReportFilterBar
                idPrefix="cogs-filter"
                filters={filters}
                onChange={setFilters}
                onReset={() => setFilters(EMPTY_COST_FILTERS)}
                statusOptions={['AVAILABLE', 'FULL', 'PARTIAL', 'UNAVAILABLE']}
                shownCount={filteredRows.length}
                totalCount={rows.length}
                labels={labels}
              />

              {filteredRows.length === 0 ? (
                <CostEmptyState
                  title={rows.length === 0 ? 'Empty Dataset' : 'No Matching Rows'}
                  description={
                    rows.length === 0
                      ? 'The server returned zero rows for this dimension.'
                      : 'Adjust display filters to view returned rows.'
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-600">
                        <th className="py-2 pr-4 font-medium">
                          {dimension === 'lines' ? 'Invoice Line' : 'Group / Label'}
                        </th>
                        <th className="py-2 pr-4 font-medium">COGS / Margin</th>
                        <th className="py-2 pr-4 font-medium text-right">Net Revenue</th>
                        <th className="py-2 pr-4 font-medium text-right">Net COGS</th>
                        <th className="py-2 pr-4 font-medium text-right">Gross Profit</th>
                        <th className="py-2 pr-4 font-medium text-right">Margin %</th>
                        <th className="py-2 font-medium">Unavailable Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row, idx) => {
                        const reasons = extractStringArray(
                          row,
                          dimension === 'lines' ? 'marginUnavailableReasons' : 'unavailableReasons',
                        );
                        return (
                          <tr
                            key={`${String(row.invoiceLineId ?? row.key ?? idx)}-${idx}`}
                            className="border-b border-slate-100 last:border-b-0"
                          >
                            <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-900 whitespace-nowrap" dir="ltr">
                              {dimension === 'lines'
                                ? `${String(row.invoiceLineId ?? '—')} · ${String(row.productId ?? '—')}`
                                : String(row.label ?? row.key ?? '—')}
                            </td>
                            <td className="py-2.5 pr-4 whitespace-nowrap">
                              <CostEvidenceBadge
                                kind={classifyMarginTrust(row.marginStatus)}
                                labels={labels}
                                textOverride={`${String(row.cogsStatus ?? '—')} / ${String(row.marginStatus ?? '—')}`}
                              />
                            </td>
                            <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap" dir="ltr">
                              {formatExactPaisa(row.netRevenue, currency)}
                            </td>
                            <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap" dir="ltr">
                              {formatExactPaisa(row.netCogs, currency)}
                            </td>
                            <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap" dir="ltr">
                              {formatExactPaisa(row.grossProfit, currency)}
                            </td>
                            <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap" dir="ltr">
                              {formatBasisPointsExact(row.grossMarginBasisPoints)}
                            </td>
                            <td className="py-2.5 text-[11px] font-mono text-amber-900">
                              {reasons.length > 0 ? reasons.join(', ') : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          <CostProvenancePanel envelope={state.data} nestedKey="report" labels={labels} />
          <CostFindingsTable source="cogs-margin" envelope={state.data} labels={labels} />
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 3. Returns & Damage Reconciliation Report (P3.9.10)
// ============================================================================

type ReconDimension = 'records' | 'products' | 'warehouses' | 'batches';

export function ReturnsDamageReportPanel({
  labels,
  capabilities,
  state,
  onEvaluate,
}: {
  labels: CostLabels;
  capabilities: CostUiCapabilities;
  state: CostResourceState<CostEvaluationEnvelope>;
  onEvaluate: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const [inputText, setInputText] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [dimension, setDimension] = useState<ReconDimension>('records');
  const [filters, setFilters] = useState<CostReportFilters>(EMPTY_COST_FILTERS);

  const recon = state.status === 'loaded' ? asRecord(state.data?.reconciliation) : null;
  const summary = asRecord(recon?.summary);
  const currency = asNonEmptyString(recon?.currency) ?? 'PKR';

  const rows = useMemo(() => {
    if (!recon) return [];
    if (dimension === 'records') return extractArrayRecords(recon, 'recordResults');
    if (dimension === 'products') return extractArrayRecords(recon, 'productRollups');
    if (dimension === 'warehouses') return extractArrayRecords(recon, 'warehouseRollups');
    return extractArrayRecords(recon, 'batchRollups');
  }, [recon, dimension]);

  const filteredRows = useMemo(
    () => rows.filter((row) => matchesCostRowFilters(row, filters)),
    [rows, filters],
  );

  function handleRun() {
    const parsed = parseCallerJsonEnvelope(inputText);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    setLocalError(null);
    void onEvaluate(parsed.value);
  }

  return (
    <div className="space-y-6">
      {capabilities.isAuthenticated && !capabilities.canReadCostIntelligence ? (
        <CostPermissionNotice
          permission={INVENTORY_PERMISSIONS.READ}
          featureName={labels.tabs['returns-damage']}
        />
      ) : (
        <CostJsonComposer
          id="cost-returns-input"
          label="Reconcile Returns, Damage & Expiry Exposure (P3.9.10)"
          endpoint={COST_INTELLIGENCE_ENDPOINTS.reconcileReturnsDamage}
          value={inputText}
          onChange={setInputText}
          onEvaluate={handleRun}
          onClear={() => {
            setInputText('');
            setLocalError(null);
          }}
          loading={state.status === 'loading'}
          localError={localError}
          labels={labels}
          placeholder='{"request": {...}, "referenceTime": "2026-06-01T10:00:00.000Z", "maxAgeMs": 86400000}'
        />
      )}

      {state.status === 'loading' && (
        <CostLoadingSkeleton rows={4} label="Reconciling returns and damage evidence..." />
      )}
      <CostStatusBanner state={state} />

      {state.status === 'idle' && (
        <CostEmptyState
          title="No Returns & Damage Reconciliation Run Yet"
          description="Submit a caller-supplied P3.9.10 reconciliation envelope above to inspect return dispositions, confirmed vs unvalued damage/expiry exposure, and discrepancies."
        />
      )}

      {state.status === 'loaded' && state.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">{labels.tabs['returns-damage']}</h2>
            <CostEvidenceBadge
              kind={summary ? classifyReconciliationTrust(summary.overallStatus) : 'unavailable'}
              labels={labels}
              textOverride={
                summary
                  ? `Status: ${String(summary.overallStatus ?? 'UNAVAILABLE')}`
                  : 'No Reconciliation Computed'
              }
            />
          </div>

          {summary && (
            <>
              <p className="text-xs text-slate-600">{labels.summaryScopeLabel}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <CostMetricCard
                  label="Original Cost Basis"
                  value={formatExactPaisa(summary.totalOriginalCost, currency)}
                  trustKind={summary.totalOriginalCost !== null ? 'verified' : 'unavailable'}
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(summary.totalOriginalCost)}
                  subtext={`Returned cost attributed: ${formatExactPaisa(summary.totalReturnedCostAttributed, currency)}`}
                />
                <CostMetricCard
                  label="Confirmed Damage / Expiry Exposure"
                  value={formatExactPaisa(summary.totalConfirmedDamageCostExposure, currency)}
                  trustKind={classifyReconciliationTrust(summary.overallStatus)}
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(summary.totalConfirmedDamageCostExposure)}
                  subtext={`Already reflected: ${formatExactPaisa(summary.totalAlreadyReflectedDamageCost, currency)}`}
                />
                <CostMetricCard
                  label="Unvalued Damage Quantity"
                  value={formatExactQty(summary.totalUnvaluedDamageQuantity)}
                  trustKind={
                    isExplicitZeroValue(summary.totalUnvaluedDamageQuantity) ? 'verified' : 'partial'
                  }
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(summary.totalUnvaluedDamageQuantity)}
                  subtext={`Net damage/expiry qty: ${formatExactQty(summary.totalNetDamageExpiryQuantity)}`}
                />
                <CostMetricCard
                  label="Remaining Attributable Cost"
                  value={formatExactPaisa(summary.totalRemainingAttributableCost, currency)}
                  trustKind={
                    summary.totalRemainingAttributableCost !== null ? 'verified' : 'unavailable'
                  }
                  labels={labels}
                  isExplicitZero={isExplicitZeroValue(summary.totalRemainingAttributableCost)}
                  subtext={`Totals forced to balance: No · Deduplicated: ${String(summary.deduplicatedLinkedDamageCount ?? 0)}`}
                />
              </div>

              {/* Disposition Split */}
              <div className="border border-slate-200 bg-slate-50 rounded-lg p-4 space-y-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  Return Disposition Breakdown &amp; Match Counts
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums" dir="ltr">
                  <div>
                    <span className="block text-[11px] text-slate-600">Resalable</span>
                    <span className="font-mono text-slate-900">
                      {formatExactQty(summary.totalResalableReturnedQuantity)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-600">Quarantined</span>
                    <span className="font-mono text-slate-900">
                      {formatExactQty(summary.totalQuarantinedReturnedQuantity)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-600">Damaged</span>
                    <span className="font-mono text-slate-900">
                      {formatExactQty(summary.totalDamagedReturnedQuantity)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] text-slate-600">Unverified</span>
                    <span className="font-mono text-amber-900">
                      {formatExactQty(summary.totalUnverifiedReturnedQuantity)}
                    </span>
                  </div>
                </div>
                <p className="text-[11px] text-slate-600 pt-1 tabular-nums">
                  Matched returns: {String(summary.matchedReturnCount ?? 0)} · Unmatched returns:{' '}
                  {String(summary.unmatchedReturnCount ?? 0)} · Matched damage:{' '}
                  {String(summary.matchedDamageCount ?? 0)} · Unmatched damage:{' '}
                  {String(summary.unmatchedDamageCount ?? 0)}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Reconciliation breakdown">
                {(
                  [
                    ['records', 'By Record'],
                    ['products', 'By Product'],
                    ['warehouses', 'By Warehouse'],
                    ['batches', 'By Batch'],
                  ] as const
                ).map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={dimension === id}
                    onClick={() => setDimension(id)}
                    className={`px-3 py-1.5 min-h-[40px] text-xs font-medium rounded-md border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap ${
                      dimension === id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {text}
                  </button>
                ))}
              </div>

              <CostReportFilterBar
                idPrefix="rd-filter"
                filters={filters}
                onChange={setFilters}
                onReset={() => setFilters(EMPTY_COST_FILTERS)}
                statusOptions={['RECONCILED', 'PARTIAL', 'DISCREPANT', 'UNAVAILABLE']}
                shownCount={filteredRows.length}
                totalCount={rows.length}
                labels={labels}
              />

              {filteredRows.length === 0 ? (
                <CostEmptyState
                  title={rows.length === 0 ? 'Empty Dataset' : 'No Matching Rows'}
                  description={
                    rows.length === 0
                      ? 'The server returned zero reconciliation rows for this dimension.'
                      : 'Adjust display filters to view returned rows.'
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-600">
                        <th className="py-2 pr-4 font-medium">
                          {dimension === 'records' ? 'Record / Product' : 'Group / Label'}
                        </th>
                        <th className="py-2 pr-4 font-medium">Status</th>
                        <th className="py-2 pr-4 font-medium text-right">Returned Qty</th>
                        <th className="py-2 pr-4 font-medium text-right">Confirmed Exposure</th>
                        <th className="py-2 pr-4 font-medium text-right">Unvalued Dmg Qty</th>
                        <th className="py-2 font-medium">Discrepancy Reasons</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row, idx) => {
                        const reasons = extractStringArray(row, 'discrepancyReasons');
                        return (
                          <tr
                            key={`${String(row.recordId ?? row.key ?? idx)}-${idx}`}
                            className="border-b border-slate-100 last:border-b-0"
                          >
                            <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-900 whitespace-nowrap" dir="ltr">
                              {dimension === 'records'
                                ? `${String(row.recordId ?? '—')} · ${String(row.productId ?? '—')}`
                                : String(row.label ?? row.key ?? '—')}
                            </td>
                            <td className="py-2.5 pr-4 whitespace-nowrap">
                              <CostEvidenceBadge
                                kind={classifyReconciliationTrust(row.status)}
                                labels={labels}
                                textOverride={String(row.status ?? 'UNAVAILABLE')}
                              />
                            </td>
                            <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap" dir="ltr">
                              {formatExactQty(
                                dimension === 'records' ? row.totalReturnedQuantity : row.returnedQuantity,
                              )}
                            </td>
                            <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-900" dir="ltr">
                              {formatExactPaisa(row.confirmedDamageCostExposure, currency)}
                            </td>
                            <td className="py-2.5 pr-4 text-right font-mono tabular-nums whitespace-nowrap" dir="ltr">
                              {formatExactQty(row.unvaluedDamageQuantity)}
                            </td>
                            <td className="py-2.5 text-[11px] font-mono text-amber-900">
                              {reasons.length > 0 ? reasons.join(', ') : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          <CostProvenancePanel envelope={state.data} nestedKey="reconciliation" labels={labels} />
          <CostFindingsTable source="returns-damage" envelope={state.data} labels={labels} />
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 4. Incomplete Evidence & Reconciliation Exceptions Report
// ============================================================================

export function CostExceptionsPanel({
  labels,
  valuationEval,
  cogsMarginEval,
  returnsDamageEval,
  openBlockers,
}: {
  labels: CostLabels;
  valuationEval: CostResourceState<CostEvaluationEnvelope>;
  cogsMarginEval: CostResourceState<CostEvaluationEnvelope>;
  returnsDamageEval: CostResourceState<CostEvaluationEnvelope>;
  openBlockers?: readonly string[];
}) {
  const [sourceFilter, setSourceFilter] = useState<'all' | 'valuation' | 'cogs-margin' | 'returns-damage'>('all');
  const [severityFilter, setSeverityFilter] = useState<string>('');
  const [search, setSearch] = useState('');

  const anyLoaded =
    valuationEval.status === 'loaded' ||
    cogsMarginEval.status === 'loaded' ||
    returnsDamageEval.status === 'loaded';

  const allFindings: readonly NormalizedCostFinding[] = useMemo(() => {
    const out: NormalizedCostFinding[] = [];
    if (valuationEval.status === 'loaded') {
      out.push(...extractCostFindings('valuation', valuationEval.data));
    }
    if (cogsMarginEval.status === 'loaded') {
      out.push(...extractCostFindings('cogs-margin', cogsMarginEval.data));
    }
    if (returnsDamageEval.status === 'loaded') {
      out.push(...extractCostFindings('returns-damage', returnsDamageEval.data));
    }
    return out;
  }, [valuationEval, cogsMarginEval, returnsDamageEval]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allFindings.filter((f) => {
      if (sourceFilter !== 'all' && f.source !== sourceFilter) return false;
      if (severityFilter && f.severity.toLowerCase() !== severityFilter.toLowerCase()) return false;
      if (q.length > 0) {
        const hay = `${f.code} ${f.field ?? ''} ${f.recordId ?? ''} ${f.explanation}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allFindings, sourceFilter, severityFilter, search]);

  const truncatedCount =
    extractTruncatedFindingCount(valuationEval.data) +
    extractTruncatedFindingCount(cogsMarginEval.data) +
    extractTruncatedFindingCount(returnsDamageEval.data);

  return (
    <div className="space-y-6">
      <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h2 className="text-base font-semibold text-slate-900">{labels.tabs.exceptions}</h2>
            <p className="text-xs text-slate-600">
              Consolidates exact server-reported findings across evaluated valuation, COGS/margin,
              and returns/damage snapshots.
            </p>
          </div>
          {truncatedCount > 0 && (
            <CostEvidenceBadge
              kind="partial"
              labels={labels}
              textOverride={`Truncated by server: ${truncatedCount}`}
            />
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <select
            aria-label="Filter exceptions by report source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value as typeof sourceFilter)}
            className="px-3 py-2 min-h-[40px] text-xs bg-white border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
          >
            <option value="all">All report sources</option>
            <option value="valuation">Inventory Valuation (P3.9.8)</option>
            <option value="cogs-margin">COGS &amp; Gross Margin (P3.9.9)</option>
            <option value="returns-damage">Returns &amp; Damage (P3.9.10)</option>
          </select>
          <select
            aria-label="Filter exceptions by severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            className="px-3 py-2 min-h-[40px] text-xs bg-white border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
          >
            <option value="">All severities</option>
            <option value="critical">critical</option>
            <option value="error">error</option>
            <option value="warning">warning</option>
            <option value="info">info</option>
          </select>
          <input
            type="search"
            aria-label="Search exceptions"
            placeholder="Search finding code or explanation..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="px-3 py-2 min-h-[40px] text-xs bg-white border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
          />
        </div>

        {!anyLoaded ? (
          <CostEmptyState
            title="No Snapshots Evaluated Yet"
            description="Run one or more evaluations in the Valuation, COGS & Gross Margin, or Returns & Damage tabs to collect server-reported evidence findings and reconciliation exceptions."
          />
        ) : filtered.length === 0 ? (
          <CostEmptyState
            title={allFindings.length === 0 ? 'Zero Findings Reported' : 'No Matching Exceptions'}
            description={
              allFindings.length === 0
                ? 'The evaluated snapshots reported no evidence quality warnings or reconciliation discrepancies.'
                : 'Adjust the source, severity, or search filter to inspect findings.'
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-600">
                  <th className="py-2 pr-4 font-medium">Source</th>
                  <th className="py-2 pr-4 font-medium">Code</th>
                  <th className="py-2 pr-4 font-medium">Severity</th>
                  <th className="py-2 pr-4 font-medium">Record</th>
                  <th className="py-2 font-medium">Explanation</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((f, idx) => (
                  <tr
                    key={`${f.source}-${f.code}-${f.recordId ?? ''}-${idx}`}
                    className="border-b border-slate-100 last:border-b-0"
                  >
                    <td className="py-2.5 pr-4 whitespace-nowrap font-mono text-[11px] text-slate-600" dir="ltr">
                      {f.source}
                    </td>
                    <td className="py-2.5 pr-4 whitespace-nowrap font-mono text-[11px] text-slate-900" dir="ltr">
                      {f.code}
                    </td>
                    <td
                      className={`py-2.5 pr-4 whitespace-nowrap font-medium ${
                        f.severity === 'critical' || f.severity === 'error'
                          ? 'text-red-800'
                          : f.severity === 'warning'
                            ? 'text-amber-800'
                            : 'text-slate-700'
                      }`}
                    >
                      {f.severity}
                    </td>
                    <td className="py-2.5 pr-4 whitespace-nowrap font-mono text-[11px] text-slate-700" dir="ltr">
                      {f.recordId ?? '—'}
                    </td>
                    <td className="py-2.5 text-slate-700 leading-relaxed">{f.explanation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {openBlockers && openBlockers.length > 0 && (
        <section className="border border-slate-200 bg-slate-50 rounded-lg p-5 space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">
            Server-Reported Open Governance Blockers ({openBlockers.length})
          </h3>
          <ul
            className="list-disc ps-5 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1 text-[11px] font-mono text-slate-700"
            dir="ltr"
          >
            {openBlockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
