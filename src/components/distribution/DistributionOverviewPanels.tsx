/**
 * P3.7.11 Overview Dashboard, Warehouse Operations Summary, and
 * Unified Exceptions & Alerts Center panels.
 *
 * Never displays fabricated metrics, fake trends, or zero values for
 * unavailable (501), unauthorized (403), or unauthenticated (401) sources.
 */

import type { DistributionResourceState, PagedOperationalEnvelope } from '../../services/distributionClient.ts';
import {
  ALERT_CATEGORY_LABELS,
  filterAndPaginateAlerts,
  type DistributionFilterCriteria,
  type DistributionKpiItem,
  type DistributionLabels,
  type DistributionUiCapabilities,
  type OperationalAlert,
} from './distributionModel.ts';
import {
  DistributionEmptyState,
  DistributionFilterBar,
  DistributionLoadingSkeleton,
  DistributionStatusBanner,
  formatKpiStatusText,
  severityTextClass,
} from './distributionUiHelpers.tsx';

export function DistributionOverviewPanel({
  kpis,
  resources,
  alerts,
  labels,
  loading,
  capabilities,
  onNavigateTab,
  onRetry,
}: {
  kpis: readonly DistributionKpiItem[];
  resources: readonly DistributionResourceState<unknown>[];
  alerts: readonly OperationalAlert[];
  labels: DistributionLabels;
  loading: boolean;
  capabilities: DistributionUiCapabilities;
  onNavigateTab: (tab: 'exceptions' | 'transfers' | 'receiving' | 'vehicles' | 'warehouses') => void;
  onRetry: () => void;
}) {
  const unavailableCount = resources.filter((r) => r.status === 'unavailable_501').length;
  const authDeniedCount = resources.filter(
    (r) => r.status === 'auth_required_401' || r.status === 'forbidden_403',
  ).length;
  const availableCount = resources.filter((r) => r.status === 'loaded').length;

  return (
    <div className="space-y-8">
      {capabilities.isAiActor && (
        <div role="status" className="border border-slate-300 bg-slate-50 rounded-lg px-4 py-3 text-xs text-slate-800">
          AI Actor Session · Read-only advisory visibility only. Human approval, inspection,
          handover, receiving, unloading, and physical confirmation controls are hidden and
          permanently blocked on the server.
        </div>
      )}

      {/* Honest Data Readiness Summary */}
      <section aria-label="API capability readiness" className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            Management KPI Overview
          </h2>
          <p className="text-xs text-slate-600 tabular-nums">
            <span>{availableCount} available</span>
            <span aria-hidden="true"> · </span>
            <span>{unavailableCount} unavailable (HTTP 501)</span>
            <span aria-hidden="true"> · </span>
            <span>{authDeniedCount} auth/permission blocked</span>
          </p>
        </div>

        {loading ? (
          <DistributionLoadingSkeleton rows={4} label={labels.loadingLabel} />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {kpis.map((kpi) => {
              const isAvailable = kpi.status === 'available' && kpi.value !== null;
              const statusLabel = formatKpiStatusText(kpi.status, labels);
              return (
                <article
                  key={kpi.id}
                  className="border border-slate-200 bg-white rounded-lg p-4 space-y-2 flex flex-col justify-between"
                >
                  <div className="space-y-1">
                    <div className="text-[11px] text-slate-500">
                      <span>
                        {kpi.recordKind === 'advisory'
                          ? labels.advisoryBadge
                          : labels.operationalBadge}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span className={isAvailable ? 'text-emerald-800 font-medium' : 'text-amber-800 font-medium'}>
                        {statusLabel}
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      {labels.kpis[kpi.id]}
                    </h3>
                  </div>

                  <p
                    className={`text-2xl font-semibold tracking-tight tabular-nums ${
                      isAvailable ? 'text-slate-900' : 'text-slate-500'
                    }`}
                  >
                    {isAvailable ? kpi.value : statusLabel}
                  </p>

                  <div className="space-y-1 text-[11px] text-slate-600 pt-2 border-t border-slate-100">
                    <p>{kpi.explanation}</p>
                    <p className="font-mono text-slate-500 truncate" dir="ltr" title={kpi.sourceEndpoint}>
                      {kpi.sourceEndpoint}
                      {kpi.freshness ? ` · ${kpi.freshness}` : ''}
                    </p>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Endpoint Authority Table */}
      <section aria-label="Verified API source status" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">
            Verified Data Source Status
          </h2>
          <button
            type="button"
            onClick={onRetry}
            className="px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap"
          >
            {labels.refreshAll}
          </button>
        </div>

        <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="py-2.5 px-4 font-medium">Endpoint</th>
                <th className="py-2.5 px-4 font-medium">State</th>
                <th className="py-2.5 px-4 font-medium">Details</th>
              </tr>
            </thead>
            <tbody>
              {resources.map((res) => (
                <tr key={res.sourceEndpoint} className="border-b border-slate-100 last:border-b-0">
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-900 whitespace-nowrap" dir="ltr">
                    {res.sourceEndpoint}
                  </td>
                  <td className="py-2.5 px-4 whitespace-nowrap text-slate-700 font-medium">
                    {res.status === 'loaded'
                      ? 'Available'
                      : res.status === 'loading'
                        ? labels.loadingLabel
                        : res.status === 'unavailable_501'
                          ? `${labels.unavailableValue} (501)`
                          : res.status === 'auth_required_401'
                            ? `${labels.authRequiredValue} (401)`
                            : res.status === 'forbidden_403'
                              ? `${labels.accessDeniedValue} (403)`
                              : res.status === 'idle'
                                ? 'Not Checked'
                                : labels.errorValue}
                  </td>
                  <td className="py-2.5 px-4 text-slate-600">
                    {res.status === 'loaded'
                      ? 'Authoritative response received.'
                      : res.error?.message ?? 'Awaiting check.'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Active Exceptions Preview */}
      <section aria-label="Recent alerts preview" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">
            Observed Alerts &amp; Exceptions ({alerts.length})
          </h2>
          <button
            type="button"
            onClick={() => onNavigateTab('exceptions')}
            className="text-xs font-medium text-slate-900 underline underline-offset-4 hover:text-slate-600 cursor-pointer whitespace-nowrap"
          >
            Open Exception Center
          </button>
        </div>

        {alerts.length === 0 ? (
          <DistributionEmptyState
            title="No Alerts Recorded"
            description="No alert conditions were reported from verified endpoints in this session. Unavailable data sources are tracked explicitly above."
          />
        ) : (
          <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-medium">Severity</th>
                  <th className="py-2.5 px-4 font-medium">Category</th>
                  <th className="py-2.5 px-4 font-medium">Resource</th>
                  <th className="py-2.5 px-4 font-medium">Description</th>
                </tr>
              </thead>
              <tbody>
                {alerts.slice(0, 5).map((alert) => (
                  <tr key={alert.id} className="border-b border-slate-100 last:border-b-0">
                    <td className={`py-2.5 px-4 whitespace-nowrap capitalize ${severityTextClass(alert.severity)}`}>
                      {alert.severity}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap text-slate-800">
                      {ALERT_CATEGORY_LABELS[alert.category]}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-700 whitespace-nowrap" dir="ltr">
                      {alert.resourceRef}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">{alert.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function DistributionWarehousesPanel({
  availabilityState,
  labels,
  onRetry,
}: {
  availabilityState: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  labels: DistributionLabels;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-slate-900">Warehouse Operations Diagnostics</h2>
        <p className="text-xs text-slate-600 max-w-3xl">
          Read-only availability diagnostics over <span className="font-mono" dir="ltr">/api/distribution/diagnostics/availability</span>.
          Use the existing Warehouses section in the primary sidebar for registry lookups,
          warehouse-scoped stock projections, and P3.6 FEFO previews.
        </p>
      </div>

      {availabilityState.status === 'loading' ? (
        <DistributionLoadingSkeleton rows={4} label={labels.loadingLabel} />
      ) : availabilityState.status === 'loaded' && availabilityState.data ? (
        availabilityState.data.items.length === 0 ? (
          <DistributionEmptyState
            title="No Warehouse Diagnostics Records"
            description="The authoritative availability diagnostics endpoint returned zero records for the current scope."
          />
        ) : (
          <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-medium">Record</th>
                  <th className="py-2.5 px-4 font-medium">Warehouse</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {availabilityState.data.items.map((item, idx) => (
                  <tr key={String(item.id ?? idx)} className="border-b border-slate-100 last:border-b-0">
                    <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">
                      {String(item.id ?? `item-${idx}`)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">
                      {String(item.warehouseId ?? '—')}
                    </td>
                    <td className="py-2.5 px-4">{String(item.status ?? '—')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <DistributionStatusBanner
          state={availabilityState}
          title="Warehouse Diagnostics Unavailable"
          onRetry={onRetry}
        />
      )}
    </div>
  );
}

export function DistributionExceptionsPanel({
  alerts,
  filters,
  onChangeFilters,
  onResetFilters,
  exceptionsState,
  onRetry,
}: {
  alerts: readonly OperationalAlert[];
  filters: DistributionFilterCriteria;
  onChangeFilters: (next: DistributionFilterCriteria) => void;
  onResetFilters: () => void;
  exceptionsState: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  onRetry: () => void;
}) {
  const { pageItems, total, totalPages, safePage } = filterAndPaginateAlerts(alerts, filters);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-slate-900">Alerts &amp; Exception Center</h2>
        <p className="text-xs text-slate-600 max-w-3xl">
          Unified, deduplicated operational exceptions derived strictly from verified API responses
          and session evaluations. Unresolved exceptions cannot be silently dismissed, and
          unavailable data sources are never shown as healthy.
        </p>
      </div>

      <DistributionStatusBanner
        state={exceptionsState}
        title="Persistent Exceptions Repository Status"
        onRetry={onRetry}
      />

      <DistributionFilterBar
        filters={filters}
        onChange={onChangeFilters}
        onReset={onResetFilters}
        showExceptionFilters
        showWorkflowFilters
      />

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
        <span>
          Showing {pageItems.length} of {total} deduplicated alerts · Page {safePage} of {totalPages}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onChangeFilters({ ...filters, page: Math.max(1, safePage - 1) })}
            className="px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-md disabled:opacity-40 cursor-pointer"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onChangeFilters({ ...filters, page: Math.min(totalPages, safePage + 1) })}
            className="px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-md disabled:opacity-40 cursor-pointer"
          >
            Next
          </button>
        </div>
      </div>

      {pageItems.length === 0 ? (
        <DistributionEmptyState
          title="No Matching Alerts"
          description="No observed alerts match the active filters. Note that unavailable (HTTP 501) data sources still require backend configuration."
          actionLabel="Reset Filters"
          onAction={onResetFilters}
        />
      ) : (
        <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="py-2.5 px-4 font-medium">Severity</th>
                <th className="py-2.5 px-4 font-medium">Category &amp; Kind</th>
                <th className="py-2.5 px-4 font-medium">Resource &amp; Source</th>
                <th className="py-2.5 px-4 font-medium">Description &amp; Next Review Action</th>
                <th className="py-2.5 px-4 font-medium">Freshness</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((alert) => (
                <tr key={alert.id} className="border-b border-slate-100 last:border-b-0 align-top">
                  <td className={`py-3 px-4 whitespace-nowrap capitalize ${severityTextClass(alert.severity)}`}>
                    {alert.severity}
                  </td>
                  <td className="py-3 px-4 space-y-0.5 whitespace-nowrap">
                    <div className="text-slate-900 font-medium">
                      {ALERT_CATEGORY_LABELS[alert.category]}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {alert.recordKind === 'advisory' ? 'Advisory' : 'Operational'}
                    </div>
                  </td>
                  <td className="py-3 px-4 space-y-0.5">
                    <div className="font-mono text-[11px] text-slate-900 break-all" dir="ltr">
                      {alert.resourceRef}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {alert.source}
                      {alert.timestamp ? (
                        <span className="font-mono" dir="ltr"> · {alert.timestamp}</span>
                      ) : null}
                    </div>
                  </td>
                  <td className="py-3 px-4 space-y-1 max-w-md">
                    <p className="text-slate-800">{alert.description}</p>
                    <p className="text-[11px] text-slate-600">
                      Next review: {alert.suggestedAction}
                    </p>
                  </td>
                  <td className="py-3 px-4 text-[11px] text-slate-700 whitespace-nowrap">
                    {alert.freshness}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
