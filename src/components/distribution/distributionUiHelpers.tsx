/**
 * Shared accessible UI primitives for P3.7.11 Distribution Management UI.
 *
 * Design discipline:
 * - Single-elevation flat surfaces (`border border-slate-200 bg-white`).
 * - Zero thick left accent borders, zero decorative pulsing dots, zero static pills.
 * - Metadata rendered as clean unboxed text separated by middle dots (`·`).
 * - Tabular numerals and explicit `dir="ltr"` on IDs, endpoints, codes, and quantities.
 */

import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Slash,
} from 'lucide-react';
import {
  BLOCKED_DISTRIBUTION_MUTATIONS,
  formatDistributionErrorMessage,
  type DistributionResourceState,
} from '../../services/distributionClient.ts';
import {
  ALERT_CATEGORY_LABELS,
  ALL_ALERT_CATEGORIES,
  type AlertSeverity,
  type DistributionFilterCriteria,
  type DistributionLabels,
} from './distributionModel.ts';

export function formatKpiStatusText(
  status: string,
  labels: DistributionLabels,
): string {
  switch (status) {
    case 'available':
      return 'Verified';
    case 'loading':
      return labels.loadingLabel;
    case 'unavailable':
      return labels.unavailableValue;
    case 'denied':
      return labels.accessDeniedValue;
    case 'auth_required':
      return labels.authRequiredValue;
    case 'stale':
      return 'Stale Evidence';
    default:
      return labels.errorValue;
  }
}

export function severityTextClass(severity: AlertSeverity): string {
  switch (severity) {
    case 'critical':
      return 'text-red-800 font-semibold';
    case 'high':
      return 'text-red-700 font-semibold';
    case 'warning':
      return 'text-amber-800 font-medium';
    case 'info':
      return 'text-slate-700 font-medium';
  }
}

export function DistributionStatusBanner({
  state,
  title,
  onRetry,
}: {
  state: DistributionResourceState<unknown>;
  title?: string;
  onRetry?: () => void;
}) {
  if (state.status === 'idle' || state.status === 'loading' || state.status === 'loaded') {
    return null;
  }

  const message = state.error
    ? formatDistributionErrorMessage(state.error)
    : 'Data source could not be loaded.';

  if (state.status === 'auth_required_401') {
    return (
      <div
        role="alert"
        className="border border-amber-200 bg-amber-50 rounded-lg p-5 space-y-3"
      >
        <div className="flex items-start gap-3">
          <Lock className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-amber-950">
              {title ?? 'Authentication Required (HTTP 401)'}
            </h3>
            <p className="text-sm text-amber-900 max-w-3xl">{message}</p>
            <p className="text-xs text-amber-800 font-mono" dir="ltr">
              Source: {state.sourceEndpoint}
            </p>
          </div>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Retry Check</span>
          </button>
        )}
      </div>
    );
  }

  if (state.status === 'forbidden_403') {
    return (
      <div
        role="alert"
        className="border border-red-200 bg-red-50 rounded-lg p-5 space-y-2.5"
      >
        <div className="flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-red-950">
              {title ?? 'Access Denied (HTTP 403)'}
            </h3>
            <p className="text-sm text-red-900 max-w-3xl">{message}</p>
            <p className="text-xs text-red-800 font-mono" dir="ltr">
              Source: {state.sourceEndpoint}
              {state.error?.reasonCode ? ` · Reason: ${state.error.reasonCode}` : ''}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (state.status === 'unavailable_501') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="border border-slate-300 bg-slate-50 rounded-lg p-4 space-y-1.5"
      >
        <div className="flex items-start gap-3">
          <Slash className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-slate-900">
              {title ?? 'Authoritative Source Unavailable (HTTP 501)'}
            </h3>
            <p className="text-xs text-slate-700 max-w-3xl">
              {message} This view does not fabricate rows, substitute zero values, or mark missing
              data as healthy.
            </p>
            <p className="text-[11px] text-slate-600 font-mono" dir="ltr">
              Endpoint: {state.sourceEndpoint}
              {state.error?.reasonCode ? ` · ${state.error.reasonCode}` : ''}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="border border-amber-300 bg-amber-50 rounded-lg p-4 space-y-2"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-4 h-4 text-amber-800 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1 min-w-0">
          <h3 className="text-sm font-semibold text-amber-950">
            {title ??
              (state.status === 'conflict_409'
                ? 'Conflict or Stale Evidence (HTTP 409)'
                : state.status === 'malformed_response'
                  ? 'Malformed API Response'
                  : state.status === 'network_error'
                    ? 'Network Error'
                    : 'Request Failed')}
          </h3>
          <p className="text-xs text-amber-900 max-w-3xl">{message}</p>
          <p className="text-[11px] text-amber-800 font-mono" dir="ltr">
            Endpoint: {state.sourceEndpoint}
            {state.error?.requestId ? ` · Request ID: ${state.error.requestId}` : ''}
          </p>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-amber-300 hover:bg-amber-100 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </button>
      )}
    </div>
  );
}

export function DistributionLoadingSkeleton({
  rows = 4,
  label = 'Loading distribution data...',
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="border border-slate-200 bg-white rounded-lg p-4 space-y-3"
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="grid grid-cols-12 gap-3 items-center py-1.5 border-b border-slate-100 last:border-b-0">
          <div className="col-span-4 h-4 bg-slate-200 rounded animate-pulse" />
          <div className="col-span-3 h-4 bg-slate-100 rounded animate-pulse" />
          <div className="col-span-3 h-4 bg-slate-100 rounded animate-pulse" />
          <div className="col-span-2 h-4 bg-slate-200 rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}

export function DistributionEmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="border border-slate-200 bg-white rounded-lg px-6 py-8 text-center space-y-2.5">
      <CheckCircle2 className="w-5 h-5 text-slate-400 mx-auto" aria-hidden="true" />
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <p className="text-xs text-slate-600 max-w-lg mx-auto">{description}</p>
      {actionLabel && onAction && (
        <div className="pt-1">
          <button
            type="button"
            onClick={onAction}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap"
          >
            {actionLabel}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Unified operational filter bar (zero client-side tenant selector!).
 */
export function DistributionFilterBar({
  filters,
  onChange,
  onReset,
  showExceptionFilters = false,
  showWorkflowFilters = true,
}: {
  filters: DistributionFilterCriteria;
  onChange: (next: DistributionFilterCriteria) => void;
  onReset: () => void;
  showExceptionFilters?: boolean;
  showWorkflowFilters?: boolean;
}) {
  return (
    <fieldset className="border border-slate-200 bg-white rounded-lg p-4 space-y-3">
      <legend className="text-xs font-semibold text-slate-700 px-1">
        Operational Filters (Tenant derived from verified session)
      </legend>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <label className="space-y-1 text-xs">
          <span className="text-slate-600 font-medium">Warehouse Reference</span>
          <input
            type="text"
            dir="ltr"
            value={filters.warehouseId}
            onChange={(e) => onChange({ ...filters, warehouseId: e.target.value, page: 1 })}
            placeholder="e.g. wh-main"
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 font-mono"
          />
        </label>

        <label className="space-y-1 text-xs">
          <span className="text-slate-600 font-medium">Vehicle Reference</span>
          <input
            type="text"
            dir="ltr"
            value={filters.vehicleId}
            onChange={(e) => onChange({ ...filters, vehicleId: e.target.value, page: 1 })}
            placeholder="e.g. veh-01"
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 font-mono"
          />
        </label>

        {showExceptionFilters && (
          <>
            <label className="space-y-1 text-xs">
              <span className="text-slate-600 font-medium">Exception Category</span>
              <select
                value={filters.category}
                onChange={(e) => onChange({ ...filters, category: e.target.value, page: 1 })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
              >
                <option value="">All categories</option>
                {ALL_ALERT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {ALERT_CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="text-slate-600 font-medium">Severity</span>
              <select
                value={filters.severity}
                onChange={(e) => onChange({ ...filters, severity: e.target.value, page: 1 })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
              >
                <option value="">All severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="warning">Warning</option>
                <option value="info">Info</option>
              </select>
            </label>
          </>
        )}

        {showWorkflowFilters && (
          <>
            <label className="space-y-1 text-xs">
              <span className="text-slate-600 font-medium">Transfer State</span>
              <select
                value={filters.transferState}
                onChange={(e) => onChange({ ...filters, transferState: e.target.value, page: 1 })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
              >
                <option value="">Any state</option>
                <option value="draft">Draft</option>
                <option value="pending_review">Pending Review</option>
                <option value="in_transit">In Transit</option>
                <option value="stale">Stale</option>
              </select>
            </label>

            <label className="space-y-1 text-xs">
              <span className="text-slate-600 font-medium">Receiving State</span>
              <select
                value={filters.receivingState}
                onChange={(e) => onChange({ ...filters, receivingState: e.target.value, page: 1 })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
              >
                <option value="">Any state</option>
                <option value="pending_inspection">Pending Inspection</option>
                <option value="discrepancy">Discrepancy</option>
                <option value="quarantined">Quarantined</option>
              </select>
            </label>
          </>
        )}

        <label className="space-y-1 text-xs">
          <span className="text-slate-600 font-medium">Planning Freshness</span>
          <input
            type="text"
            value={filters.freshness}
            onChange={(e) => onChange({ ...filters, freshness: e.target.value, page: 1 })}
            placeholder="e.g. stale, unavailable"
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
          />
        </label>

        <label className="space-y-1 text-xs">
          <span className="text-slate-600 font-medium">Page Size (1–100)</span>
          <select
            value={String(filters.pageSize)}
            onChange={(e) =>
              onChange({
                ...filters,
                pageSize: Math.max(1, Math.min(100, Number.parseInt(e.target.value, 10) || 25)),
                page: 1,
              })
            }
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 font-mono"
          >
            <option value="10">10</option>
            <option value="25">25</option>
            <option value="50">50</option>
            <option value="100">100</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5">
            <span className="text-slate-600">From</span>
            <input
              type="date"
              dir="ltr"
              value={filters.dateFrom}
              onChange={(e) => onChange({ ...filters, dateFrom: e.target.value, page: 1 })}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 font-mono"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-slate-600">To</span>
            <input
              type="date"
              dir="ltr"
              value={filters.dateTo}
              onChange={(e) => onChange({ ...filters, dateTo: e.target.value, page: 1 })}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 font-mono"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={onReset}
          className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap"
        >
          Reset Filters
        </button>
      </div>
    </fieldset>
  );
}

/**
 * Governance panel listing permanently blocked mutations and open blockers.
 * Intentionally renders ZERO executable mutation buttons.
 */
export function DistributionBlockedMutationsNotice({
  labels,
}: {
  labels: DistributionLabels;
}) {
  return (
    <section
      aria-label={labels.blockedNoticeTitle}
      className="border border-slate-200 bg-slate-50 rounded-lg p-5 space-y-3"
    >
      <div className="flex items-start gap-2.5">
        <Ban className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-900">{labels.blockedNoticeTitle}</h2>
          <p className="text-xs text-slate-700 max-w-4xl">
            Production enablement remains blocked. Active guards: WAREHOUSE_POSTING_DISABLED,
            Production Blocker A, Production Blocker B, HIGH-01, and MW-GAP-10. No UI control posts
            inventory, commits reservations, executes transfers, releases quarantine, or mutates
            physical custody.
          </p>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-slate-600">
              <th className="py-2 pr-4 font-medium">Blocked Operation</th>
              <th className="py-2 pr-4 font-medium">API Route (HTTP 403)</th>
              <th className="py-2 font-medium">Active Guard</th>
            </tr>
          </thead>
          <tbody>
            {BLOCKED_DISTRIBUTION_MUTATIONS.map((item) => (
              <tr key={item.path} className="border-b border-slate-100 last:border-b-0">
                <td className="py-1.5 pr-4 text-slate-900 whitespace-nowrap">{item.label}</td>
                <td className="py-1.5 pr-4 font-mono text-[11px] text-slate-700 whitespace-nowrap" dir="ltr">
                  POST {item.path}
                </td>
                <td className="py-1.5 font-mono text-[11px] text-red-800 whitespace-nowrap" dir="ltr">
                  {item.guard}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
