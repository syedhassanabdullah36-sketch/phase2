/**
 * Shared accessible UI primitives for the P3.9.12 Cost Intelligence Dashboard
 * and Reports, aligned directly with the P3.8.11 flat single-elevation design.
 */

import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Filter,
  HelpCircle,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Slash,
  Trash2,
  X,
} from 'lucide-react';
import {
  BLOCKED_COST_MUTATIONS,
  formatCostErrorMessage,
  type CostEvaluationEnvelope,
  type CostResourceState,
} from '../../services/costIntelligenceClient.ts';
import {
  extractCostFindings,
  extractCostProvenance,
  extractTruncatedFindingCount,
  type CostLabels,
  type CostLocale,
  type CostReportFilters,
  type EvidenceTrustKind,
} from './costIntelligenceModel.ts';

export function CostEvidenceBadge({
  kind,
  labels,
  textOverride,
}: {
  kind: EvidenceTrustKind;
  labels: CostLabels;
  textOverride?: string;
}) {
  const styles: Record<EvidenceTrustKind, string> = {
    verified: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    partial: 'border-amber-200 bg-amber-50 text-amber-900',
    conflicting: 'border-red-200 bg-red-50 text-red-900',
    unavailable: 'border-slate-300 bg-slate-100 text-slate-800',
    awaiting: 'border-slate-200 bg-slate-50 text-slate-600',
  };

  const Icon =
    kind === 'verified'
      ? CheckCircle2
      : kind === 'partial'
        ? AlertTriangle
        : kind === 'conflicting'
          ? ShieldAlert
          : kind === 'unavailable'
            ? Slash
            : HelpCircle;

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium border rounded whitespace-nowrap shrink-0 ${styles[kind]}`}
    >
      <Icon className="w-3 h-3 shrink-0" aria-hidden="true" />
      <span>{textOverride ?? labels.trustLabels[kind]}</span>
    </span>
  );
}

export function CostMetricCard({
  label,
  value,
  trustKind,
  labels,
  subtext,
  reason,
  isExplicitZero,
}: {
  label: string;
  value: string;
  trustKind: EvidenceTrustKind;
  labels: CostLabels;
  subtext?: string | null;
  reason?: string | null;
  isExplicitZero?: boolean;
}) {
  const isUnavailable = value === 'Unavailable';
  return (
    <div className="border border-slate-200 bg-white rounded-lg p-4 space-y-2 min-w-0 flex flex-col justify-between">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-slate-600 leading-snug">{label}</span>
        <CostEvidenceBadge kind={isUnavailable ? 'unavailable' : trustKind} labels={labels} />
      </div>
      <div className="space-y-1 min-w-0">
        <p
          dir="ltr"
          className={`text-base sm:text-lg font-semibold tracking-tight tabular-nums break-words ${
            isUnavailable ? 'text-slate-500 italic' : 'text-slate-900'
          }`}
        >
          {value}
        </p>
        {isExplicitZero && !isUnavailable && (
          <p className="text-[11px] font-medium text-slate-700">{labels.explicitZeroLabel}</p>
        )}
        {subtext && (
          <p className="text-[11px] text-slate-600 leading-relaxed tabular-nums">{subtext}</p>
        )}
        {reason && (
          <p className="text-[11px] text-amber-900 leading-relaxed">{reason}</p>
        )}
      </div>
    </div>
  );
}

export function CostStatusBanner({
  state,
  title,
  onRetry,
}: {
  state: CostResourceState<unknown>;
  title?: string;
  onRetry?: () => void;
}) {
  if (state.status === 'idle' || state.status === 'loading' || state.status === 'loaded') {
    return null;
  }

  const message = state.error
    ? formatCostErrorMessage(state.error)
    : 'Cost intelligence data source could not be loaded.';

  if (state.status === 'auth_required_401') {
    return (
      <div role="alert" className="border border-amber-200 bg-amber-50 rounded-lg p-4 space-y-3">
        <div className="flex items-start gap-3">
          <Lock className="w-4 h-4 text-amber-800 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-amber-950">
              {title ?? 'Authentication Required (HTTP 401)'}
            </h3>
            <p className="text-xs text-amber-900 max-w-3xl leading-relaxed">{message}</p>
            <p className="text-[11px] text-amber-800 font-mono break-all" dir="ltr">
              {state.sourceEndpoint}
              {state.error?.reasonCode ? ` · ${state.error.reasonCode}` : ''}
            </p>
          </div>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        )}
      </div>
    );
  }

  if (state.status === 'forbidden_403') {
    return (
      <div role="alert" className="border border-red-200 bg-red-50 rounded-lg p-4 space-y-1.5">
        <div className="flex items-start gap-3">
          <ShieldAlert className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-red-950">
              {title ?? 'Access Denied (HTTP 403)'}
            </h3>
            <p className="text-xs text-red-900 max-w-3xl leading-relaxed">{message}</p>
            <p className="text-[11px] text-red-800 font-mono break-all" dir="ltr">
              {state.sourceEndpoint}
              {state.error?.reasonCode ? ` · ${state.error.reasonCode}` : ''}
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
              {title ?? 'Live Cost Data Unavailable (HTTP 501)'}
            </h3>
            <p className="text-xs text-slate-700 max-w-3xl leading-relaxed">
              {message} Missing values are never substituted with zero.
            </p>
            <p className="text-[11px] text-slate-600 font-mono break-all" dir="ltr">
              {state.sourceEndpoint}
              {state.error?.reasonCode ? ` · ${state.error.reasonCode}` : ''}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div role="alert" className="border border-amber-300 bg-amber-50 rounded-lg p-4 space-y-2">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-4 h-4 text-amber-800 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1 min-w-0">
          <h3 className="text-sm font-semibold text-amber-950">
            {title ??
              (state.status === 'validation_400'
                ? 'Validation Error (HTTP 400)'
                : state.status === 'malformed_response'
                  ? 'Invalid or Partial API Response'
                  : state.status === 'network_error'
                    ? 'Network Error'
                    : 'Server Error (HTTP 500)')}
          </h3>
          <p className="text-xs text-amber-900 max-w-3xl leading-relaxed">{message}</p>
          <p className="text-[11px] text-amber-800 font-mono break-all" dir="ltr">
            {state.sourceEndpoint}
            {state.error?.reasonCode ? ` · ${state.error.reasonCode}` : ''}
            {state.error?.requestId ? ` · Request ID: ${state.error.requestId}` : ''}
          </p>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-medium text-slate-900 bg-white border border-amber-300 hover:bg-amber-100 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </button>
      )}
    </div>
  );
}

export function CostLoadingSkeleton({
  rows = 3,
  label = 'Loading cost intelligence...',
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="border border-slate-200 bg-white rounded-lg p-5 space-y-3"
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="grid grid-cols-12 gap-3 items-center py-1.5 border-b border-slate-100 last:border-b-0"
        >
          <div className="col-span-4 h-4 bg-slate-200 rounded animate-pulse" />
          <div className="col-span-4 h-4 bg-slate-100 rounded animate-pulse" />
          <div className="col-span-4 h-4 bg-slate-200 rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}

export function CostEmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="border border-slate-200 bg-white rounded-lg px-6 py-8 text-center space-y-2">
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <p className="text-xs text-slate-600 max-w-lg mx-auto leading-relaxed">{description}</p>
    </div>
  );
}

export function CostPermissionNotice({
  permission,
  featureName,
}: {
  permission: string;
  featureName: string;
}) {
  return (
    <div role="status" className="border border-slate-300 bg-slate-50 rounded-lg p-5 space-y-1.5">
      <div className="flex items-start gap-3">
        <Lock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1 min-w-0">
          <h3 className="text-sm font-semibold text-slate-900">
            Permission Required for {featureName}
          </h3>
          <p className="text-xs text-slate-700 max-w-3xl leading-relaxed">
            Your verified session does not include the required permission for this report. Role
            names never grant access on their own; server-side tenant and warehouse authorization
            remain authoritative.
          </p>
          <p className="text-[11px] text-slate-600 font-mono" dir="ltr">
            Required permission: {permission}
          </p>
        </div>
      </div>
    </div>
  );
}

export function CostJsonComposer({
  id,
  label,
  endpoint,
  value,
  onChange,
  onEvaluate,
  onClear,
  loading,
  disabled,
  localError,
  labels,
  placeholder,
}: {
  id: string;
  label: string;
  endpoint: string;
  value: string;
  onChange: (next: string) => void;
  onEvaluate: () => void;
  onClear: () => void;
  loading: boolean;
  disabled?: boolean;
  localError?: string | null;
  labels: CostLabels;
  placeholder: string;
}) {
  return (
    <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="space-y-0.5">
          <label htmlFor={id} className="block text-sm font-semibold text-slate-900">
            {label}
          </label>
          <p className="text-xs text-slate-600">{labels.inputHelperLabel}</p>
        </div>
        <span className="text-[11px] font-mono text-slate-600 whitespace-nowrap" dir="ltr">
          POST {endpoint}
        </span>
      </div>
      <textarea
        id={id}
        dir="ltr"
        rows={5}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled || loading}
        className="w-full px-3 py-2.5 text-xs font-mono text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 disabled:opacity-60 resize-y"
      />
      {localError && (
        <p role="alert" className="text-xs text-red-800 font-medium">
          {localError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onEvaluate}
          disabled={disabled || loading}
          className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap shrink-0"
        >
          <Play className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{loading ? labels.loadingLabel : labels.runEvaluation}</span>
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={disabled || loading || value.length === 0}
          className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{labels.clearInput}</span>
        </button>
      </div>
    </div>
  );
}

export function CostProvenancePanel({
  envelope,
  nestedKey,
  labels,
}: {
  envelope: CostEvaluationEnvelope;
  nestedKey: 'valuation' | 'report' | 'reconciliation';
  labels: CostLabels;
}) {
  const p = extractCostProvenance(envelope, nestedKey);
  if (!p) return null;

  return (
    <div className="border-t border-slate-200 pt-4 space-y-2 text-xs">
      <h4 className="font-semibold text-slate-900">{labels.provenanceTitle}</h4>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700">
        <span className="font-mono text-[11px]" dir="ltr">
          Schema: {p.schemaVersion ?? 'Unavailable'}
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span className="font-mono text-[11px]" dir="ltr">
          Method: {p.method ?? 'Unavailable'}
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span className="font-mono text-[11px]" dir="ltr">
          Contract: {p.methodContractVersion ?? 'Unavailable'}
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span className="font-mono text-[11px]" dir="ltr">
          Policy: {p.policyId ?? 'Unavailable'} ({p.policyVersion ?? '—'})
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span className="font-mono text-[11px]" dir="ltr">
          Granularity: {p.poolGranularity ?? 'Unavailable'}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
        <span className="font-mono text-[11px] tabular-nums" dir="ltr">
          Snapshot/Run: {p.runOrSnapshotId ?? 'Unavailable'}
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span className="font-mono text-[11px] tabular-nums" dir="ltr">
          Evaluated: {p.evaluatedAt ?? 'Unavailable'}
        </span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>Currency: {p.currency ?? 'Unavailable'}</span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>Tenant source: {p.tenantIdentitySource ?? 'Verified session'}</span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>Persisted: {p.isPersisted ? 'Yes' : 'No (BLOCKED)'}</span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>Policy Active: {p.isProductionActivated ? 'Yes' : 'No (Inactive)'}</span>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <span>Financial Posting: {p.isFinancialPosting ? 'Yes' : 'No (Blocked)'}</span>
      </div>
    </div>
  );
}

export function CostFindingsTable({
  source,
  envelope,
  labels,
}: {
  source: 'valuation' | 'cogs-margin' | 'returns-damage';
  envelope: CostEvaluationEnvelope;
  labels: CostLabels;
}) {
  const findings = extractCostFindings(source, envelope);
  const truncated = extractTruncatedFindingCount(envelope);

  return (
    <div className="border-t border-slate-200 pt-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-slate-900">
          {labels.findingsTitle} ({findings.length})
        </h4>
        {truncated > 0 && (
          <span className="text-[11px] font-medium text-amber-900">
            Truncated findings omitted by server cap: {truncated}
          </span>
        )}
      </div>

      {findings.length === 0 ? (
        <p className="text-xs text-slate-600">{labels.noFindingsLabel}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-600">
                <th className="py-2 pr-4 font-medium">Code</th>
                <th className="py-2 pr-4 font-medium">Severity</th>
                <th className="py-2 pr-4 font-medium">Record</th>
                <th className="py-2 pr-4 font-medium">Field</th>
                <th className="py-2 font-medium">Explanation</th>
              </tr>
            </thead>
            <tbody>
              {findings.map((f, idx) => (
                <tr
                  key={`${f.code}-${f.recordId ?? ''}-${f.field ?? ''}-${idx}`}
                  className="border-b border-slate-100 last:border-b-0"
                >
                  <td className="py-2 pr-4 font-mono text-[11px] text-slate-900 whitespace-nowrap" dir="ltr">
                    {f.code}
                  </td>
                  <td
                    className={`py-2 pr-4 whitespace-nowrap font-medium ${
                      f.severity === 'critical' || f.severity === 'error'
                        ? 'text-red-800'
                        : f.severity === 'warning'
                          ? 'text-amber-800'
                          : 'text-slate-700'
                    }`}
                  >
                    {f.severity}
                  </td>
                  <td className="py-2 pr-4 font-mono text-[11px] text-slate-700 whitespace-nowrap" dir="ltr">
                    {f.recordId ?? '—'}
                  </td>
                  <td className="py-2 pr-4 font-mono text-[11px] text-slate-600 whitespace-nowrap" dir="ltr">
                    {f.field ?? '—'}
                  </td>
                  <td className="py-2 text-slate-700 leading-relaxed">{f.explanation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function CostReportFilterBar({
  idPrefix,
  filters,
  onChange,
  onReset,
  statusOptions,
  shownCount,
  totalCount,
  labels,
}: {
  idPrefix: string;
  filters: CostReportFilters;
  onChange: (next: CostReportFilters) => void;
  onReset: () => void;
  statusOptions: readonly string[];
  shownCount: number;
  totalCount: number;
  labels: CostLabels;
}) {
  const hasFilters =
    filters.search.length > 0 ||
    filters.productId.length > 0 ||
    filters.warehouseId.length > 0 ||
    filters.batchId.length > 0 ||
    filters.status.length > 0;

  return (
    <div className="border border-slate-200 bg-slate-50 rounded-lg p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
          <Filter className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
          <span>Display Filters</span>
        </div>
        <span className="text-[11px] text-slate-600 tabular-nums">
          Showing {shownCount} of {totalCount} server-returned rows
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <input
          id={`${idPrefix}-search`}
          type="search"
          aria-label="Search rows"
          placeholder="Search ID or label..."
          value={filters.search}
          onChange={(e) => onChange({ ...filters, search: e.target.value })}
          className="px-3 py-2 min-h-[40px] text-xs bg-white border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
        />
        <input
          id={`${idPrefix}-product`}
          type="text"
          aria-label="Filter by Product ID"
          placeholder="Product ID"
          value={filters.productId}
          onChange={(e) => onChange({ ...filters, productId: e.target.value })}
          className="px-3 py-2 min-h-[40px] text-xs bg-white border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
        />
        <input
          id={`${idPrefix}-warehouse`}
          type="text"
          aria-label="Filter by Warehouse ID"
          placeholder="Warehouse ID"
          value={filters.warehouseId}
          onChange={(e) => onChange({ ...filters, warehouseId: e.target.value })}
          className="px-3 py-2 min-h-[40px] text-xs bg-white border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
        />
        <input
          id={`${idPrefix}-batch`}
          type="text"
          aria-label="Filter by Batch ID"
          placeholder="Batch ID"
          value={filters.batchId}
          onChange={(e) => onChange({ ...filters, batchId: e.target.value })}
          className="px-3 py-2 min-h-[40px] text-xs bg-white border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
        />
        <div className="flex items-center gap-2">
          <select
            id={`${idPrefix}-status`}
            aria-label="Filter by Status"
            value={filters.status}
            onChange={(e) => onChange({ ...filters, status: e.target.value })}
            className="flex-1 min-w-0 px-2.5 py-2 min-h-[40px] text-xs bg-white border border-slate-300 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
          >
            <option value="">All statuses</option>
            {statusOptions.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
          {hasFilters && (
            <button
              type="button"
              onClick={onReset}
              aria-label="Clear filters"
              className="inline-flex items-center justify-center p-2 min-h-[40px] min-w-[40px] text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 shrink-0"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <p className="text-[11px] text-slate-600 leading-relaxed">{labels.filterDisclaimer}</p>
    </div>
  );
}

export function CostBlockedRoutesSection({
  labels,
  locale,
  openBlockers,
}: {
  labels: CostLabels;
  locale: CostLocale;
  openBlockers?: readonly string[];
}) {
  return (
    <section
      aria-label={labels.blockedTitle}
      className="border border-slate-200 bg-slate-50 rounded-lg p-5 space-y-4"
    >
      <div className="flex items-start gap-2.5">
        <Ban className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-900">{labels.blockedTitle}</h2>
          <p className="text-xs text-slate-700 max-w-4xl leading-relaxed">{labels.blockedNotice}</p>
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
            {BLOCKED_COST_MUTATIONS.map((item) => (
              <tr key={item.path} className="border-b border-slate-100 last:border-b-0">
                <td className="py-2 pr-4 text-slate-900 whitespace-nowrap">
                  {locale === 'ur' ? item.labelUr : item.labelEn}
                </td>
                <td className="py-2 pr-4 font-mono text-[11px] text-slate-700 whitespace-nowrap" dir="ltr">
                  POST {item.path}
                </td>
                <td className="py-2 font-mono text-[11px] text-red-800 whitespace-nowrap" dir="ltr">
                  {item.guard}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {openBlockers && openBlockers.length > 0 && (
        <div className="space-y-1.5 border-t border-slate-200 pt-3">
          <h3 className="text-xs font-semibold text-slate-900">
            Active Server-Reported Blockers ({openBlockers.length})
          </h3>
          <ul className="list-disc ps-5 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1 text-[11px] font-mono text-slate-700" dir="ltr">
            {openBlockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
