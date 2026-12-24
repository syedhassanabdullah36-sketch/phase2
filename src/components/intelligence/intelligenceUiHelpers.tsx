/**
 * Shared accessible UI primitives for the P3.8.11 Inventory Intelligence
 * management dashboard.
 *
 * Design discipline:
 * - Single-elevation flat surfaces (`border border-slate-200 bg-white rounded-lg`).
 * - Zero thick left accent borders, zero decorative pulsing dots, zero static pills.
 * - Metadata rendered as clean unboxed text separated by middle dots (`·`).
 * - Explicit `dir="ltr"` and `tabular-nums` on IDs, routes, timestamps, and quantities.
 */

import {
  AlertTriangle,
  Ban,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Slash,
  Trash2,
} from 'lucide-react';
import {
  BLOCKED_INTELLIGENCE_MUTATIONS,
  formatIntelligenceErrorMessage,
  type IntelligenceEvaluationEnvelope,
  type IntelligenceNonClaims,
  type IntelligenceResourceState,
} from '../../services/intelligenceClient.ts';
import {
  extractFindingsList,
  extractLimitationsList,
  extractProvenanceSummary,
  type DataOriginKind,
  type IntelligenceLabels,
  type IntelligenceLocale,
} from './intelligenceModel.ts';

export function IntelligenceDataOriginLine({
  origin,
  labels,
  fetchedAt,
  sourceEndpoint,
}: {
  origin: DataOriginKind;
  labels: IntelligenceLabels;
  fetchedAt?: string | null;
  sourceEndpoint?: string | null;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600">
      <span className="font-medium text-slate-900">{labels.dataOrigin[origin]}</span>
      {sourceEndpoint && (
        <>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span className="font-mono text-[11px] text-slate-600" dir="ltr">
            {sourceEndpoint}
          </span>
        </>
      )}
      {fetchedAt && (
        <>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span className="font-mono text-[11px] text-slate-500 tabular-nums" dir="ltr">
            {fetchedAt}
          </span>
        </>
      )}
    </p>
  );
}

export function IntelligenceStatusBanner({
  state,
  title,
  onRetry,
}: {
  state: IntelligenceResourceState<unknown>;
  title?: string;
  onRetry?: () => void;
}) {
  if (state.status === 'idle' || state.status === 'loading' || state.status === 'loaded') {
    return null;
  }

  const message = state.error
    ? formatIntelligenceErrorMessage(state.error)
    : 'Data source could not be loaded.';

  if (state.status === 'auth_required_401') {
    return (
      <div role="alert" className="border border-amber-200 bg-amber-50 rounded-lg p-5 space-y-3">
        <div className="flex items-start gap-3">
          <Lock className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-amber-950">
              {title ?? 'Authentication Required (HTTP 401)'}
            </h3>
            <p className="text-sm text-amber-900 max-w-3xl">{message}</p>
            <p className="text-xs text-amber-800 font-mono" dir="ltr">
              {state.sourceEndpoint}
              {state.error?.reasonCode ? ` · ${state.error.reasonCode}` : ''}
            </p>
          </div>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap shrink-0"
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
      <div role="alert" className="border border-red-200 bg-red-50 rounded-lg p-5 space-y-2">
        <div className="flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <h3 className="text-sm font-semibold text-red-950">
              {title ?? 'Access Denied (HTTP 403)'}
            </h3>
            <p className="text-sm text-red-900 max-w-3xl">{message}</p>
            <p className="text-xs text-red-800 font-mono" dir="ltr">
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
              {title ?? 'Persistent Store Unavailable (HTTP 501)'}
            </h3>
            <p className="text-xs text-slate-700 max-w-3xl">
              {message} No rows are fabricated, and missing values are never substituted with zero.
            </p>
            <p className="text-[11px] text-slate-600 font-mono" dir="ltr">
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
                    : 'Request Failed')}
          </h3>
          <p className="text-xs text-amber-900 max-w-3xl">{message}</p>
          <p className="text-[11px] text-amber-800 font-mono" dir="ltr">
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
          className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[40px] text-xs font-medium text-slate-900 bg-white border border-amber-300 hover:bg-amber-100 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </button>
      )}
    </div>
  );
}

export function IntelligenceLoadingSkeleton({
  rows = 3,
  label = 'Loading intelligence status...',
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

export function IntelligenceEmptyState({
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

export function IntelligencePermissionNotice({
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
          <p className="text-xs text-slate-700 max-w-3xl">
            Your verified session does not include the required permission for this view. Role
            names never grant access on their own; server-side authorization remains authoritative.
          </p>
          <p className="text-[11px] text-slate-600 font-mono" dir="ltr">
            Required permission: {permission}
          </p>
        </div>
      </div>
    </div>
  );
}

export function IntelligenceEvidenceComposer({
  id,
  label,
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
  value: string;
  onChange: (next: string) => void;
  onEvaluate: () => void;
  onClear: () => void;
  loading: boolean;
  disabled?: boolean;
  localError?: string | null;
  labels: IntelligenceLabels;
  placeholder: string;
}) {
  return (
    <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-3">
      <div className="space-y-1">
        <label htmlFor={id} className="block text-sm font-semibold text-slate-900">
          {label}
        </label>
        <p className="text-xs text-slate-600">{labels.inputHelperLabel}</p>
      </div>
      <textarea
        id={id}
        dir="ltr"
        rows={6}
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

export function IntelligenceProvenanceRow({
  envelope,
  nestedKey,
  labels,
}: {
  envelope: IntelligenceEvaluationEnvelope;
  nestedKey?: string;
  labels: IntelligenceLabels;
}) {
  const p = extractProvenanceSummary(envelope, nestedKey);
  const nonClaims: IntelligenceNonClaims | undefined = envelope.nonClaims;

  return (
    <div className="border-t border-slate-200 pt-4 space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700">
        <span className="font-semibold text-slate-900">{labels.provenanceLabel}:</span>
        <span className="font-mono text-[11px]" dir="ltr">
          Schema: {p.schemaVersion ?? 'Unavailable'}
        </span>
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <span className="font-mono text-[11px]" dir="ltr">
          Algorithm: {p.algorithmVersion ?? 'Unavailable'}
        </span>
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <span>
          Quality:{' '}
          <strong className={p.isStale ? 'text-amber-800' : 'text-slate-900'}>
            {p.dataQualityStatus ?? 'Unavailable'}
          </strong>
        </span>
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <span>Confidence: {p.evidenceConfidence ?? 'Unavailable'}</span>
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <span>Policy: {p.policyStatus ?? 'Unconfigured / Missing'}</span>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
        <span className="font-semibold text-slate-800">{labels.freshnessLabel}:</span>
        <span className="font-mono text-[11px] tabular-nums" dir="ltr">
          {p.evaluationTime ?? 'Not provided'}
        </span>
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <span>
          Tenant source: {p.tenantIdentitySource ?? 'Verified session'}
        </span>
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <span>
          Persisted: {nonClaims?.isPersisted === true ? 'Yes' : 'No (BLOCKED)'}
        </span>
        {p.isForecastBased && (
          <>
            <span aria-hidden="true" className="text-slate-300">
              ·
            </span>
            <span className="text-amber-800 font-medium">
              {p.isForecastCalibrated ? 'Calibrated Forecast' : 'Uncalibrated · NOT_BACKTESTED'}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

export function IntelligenceFindingsSection({
  envelope,
  nestedKey,
  labels,
}: {
  envelope: IntelligenceEvaluationEnvelope;
  nestedKey?: string;
  labels: IntelligenceLabels;
}) {
  const findings = extractFindingsList(envelope, nestedKey);
  const limitations = extractLimitationsList(envelope, nestedKey);

  if (findings.length === 0 && limitations.length === 0) return null;

  return (
    <div className="space-y-4 border-t border-slate-200 pt-4">
      {findings.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-semibold text-slate-900">
            Findings ({findings.length})
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-600">
                  <th className="py-2 pr-4 font-medium">Code</th>
                  <th className="py-2 pr-4 font-medium">Severity</th>
                  <th className="py-2 pr-4 font-medium">Field</th>
                  <th className="py-2 font-medium">Explanation</th>
                </tr>
              </thead>
              <tbody>
                {findings.map((f, idx) => (
                  <tr
                    key={`${f.code}-${f.field ?? ''}-${idx}`}
                    className="border-b border-slate-100 last:border-b-0"
                  >
                    <td className="py-2 pr-4 font-mono text-[11px] text-slate-900 whitespace-nowrap" dir="ltr">
                      {f.code}
                    </td>
                    <td className="py-2 pr-4 whitespace-nowrap text-slate-800">
                      {f.severity}
                      {f.blocksOperation ? ' (blocking)' : ''}
                    </td>
                    <td className="py-2 pr-4 font-mono text-[11px] text-slate-600 whitespace-nowrap" dir="ltr">
                      {f.field ?? '—'}
                    </td>
                    <td className="py-2 text-slate-700">{f.explanation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {limitations.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-semibold text-slate-900">{labels.limitationsLabel}</h4>
          <ul className="list-disc ps-5 space-y-1 text-xs text-slate-600">
            {limitations.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function IntelligenceBlockedRoutesNotice({
  labels,
  locale,
}: {
  labels: IntelligenceLabels;
  locale: IntelligenceLocale;
}) {
  return (
    <section
      aria-label={labels.restrictedTitle}
      className="border border-slate-200 bg-slate-50 rounded-lg p-5 space-y-3"
    >
      <div className="flex items-start gap-2.5">
        <Ban className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-900">{labels.restrictedTitle}</h2>
          <p className="text-xs text-slate-700 max-w-4xl">
            Durable insight persistence, Production Blockers A &amp; B, P3.5 HIGH-01,
            WAREHOUSE_POSTING_DISABLED, unresolved MW-GAP-10, P2.4 migration reconciliation, Master
            Integration I1–I14 HOLD, and unratified insight-specific RBAC remain active. Zero
            mutation, persistence, or approval buttons exist in this UI.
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
            {BLOCKED_INTELLIGENCE_MUTATIONS.map((item) => (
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
    </section>
  );
}
