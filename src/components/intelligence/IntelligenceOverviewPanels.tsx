/**
 * Overview & Demand Intelligence / Uncalibrated Forecasting panels for P3.8.11.
 * Zero fabricated live KPIs, zero invented historical trends.
 */

import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { INVENTORY_PERMISSIONS } from '../../shared/index.ts';
import type {
  IntelligenceEvaluationEnvelope,
  IntelligenceResourceState,
} from '../../services/intelligenceClient.ts';
import {
  buildOverviewAreaSummaries,
  classifyResponseDataOrigin,
  extractProvenanceSummary,
  formatExactQuantityValue,
  formatResourceStatusLabel,
  parseCallerJsonObject,
  type IntelligenceLabels,
  type IntelligenceLocale,
  type IntelligenceTabId,
  type IntelligenceUiCapabilities,
} from './intelligenceModel.ts';
import {
  IntelligenceBlockedRoutesNotice,
  IntelligenceDataOriginLine,
  IntelligenceEmptyState,
  IntelligenceEvidenceComposer,
  IntelligenceFindingsSection,
  IntelligenceLoadingSkeleton,
  IntelligencePermissionNotice,
  IntelligenceProvenanceRow,
  IntelligenceStatusBanner,
} from './intelligenceUiHelpers.tsx';

function asRec(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

export function IntelligenceOverviewPanel({
  labels,
  locale,
  capabilities,
  persistedInsights,
  persistedRecommendations,
  evaluationStates,
  onSelectTab,
  onRetryStoreStatus,
}: {
  labels: IntelligenceLabels;
  locale: IntelligenceLocale;
  capabilities: IntelligenceUiCapabilities;
  persistedInsights: IntelligenceResourceState<Record<string, unknown>>;
  persistedRecommendations: IntelligenceResourceState<Record<string, unknown>>;
  evaluationStates: {
    demand: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    stockHealth: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    expiryRisk: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    deadStock: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    warehouse: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    recommendations: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
    lifecycle: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  };
  onSelectTab: (tab: IntelligenceTabId) => void;
  onRetryStoreStatus: () => void;
}) {
  const areas = buildOverviewAreaSummaries({ capabilities, states: evaluationStates });

  return (
    <div className="space-y-6">
      <section aria-label={labels.persistedReadsTitle} className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900">{labels.persistedReadsTitle}</h2>
          <p className="text-xs text-slate-600">{labels.noTrendsNotice}</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-900">Stored Insights</h3>
              <span className="text-xs text-slate-600 tabular-nums">
                {formatResourceStatusLabel(persistedInsights.status, labels)}
              </span>
            </div>
            <p className="text-xs text-slate-600 font-mono" dir="ltr">
              GET /api/intelligence/insights
            </p>
            {persistedInsights.status === 'loading' ? (
              <IntelligenceLoadingSkeleton rows={2} label="Checking stored insights..." />
            ) : persistedInsights.status === 'loaded' ? (
              <p className="text-xs text-slate-700">Response received from API.</p>
            ) : persistedInsights.status === 'idle' ? (
              <p className="text-xs text-slate-600">Not checked yet.</p>
            ) : (
              <IntelligenceStatusBanner state={persistedInsights} onRetry={onRetryStoreStatus} />
            )}
          </div>

          <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-slate-900">Stored Recommendations</h3>
              <span className="text-xs text-slate-600 tabular-nums">
                {formatResourceStatusLabel(persistedRecommendations.status, labels)}
              </span>
            </div>
            <p className="text-xs text-slate-600 font-mono" dir="ltr">
              GET /api/intelligence/recommendations
            </p>
            {persistedRecommendations.status === 'loading' ? (
              <IntelligenceLoadingSkeleton rows={2} label="Checking stored recommendations..." />
            ) : persistedRecommendations.status === 'loaded' ? (
              <p className="text-xs text-slate-700">Response received from API.</p>
            ) : persistedRecommendations.status === 'idle' ? (
              <p className="text-xs text-slate-600">Not checked yet.</p>
            ) : (
              <IntelligenceStatusBanner
                state={persistedRecommendations}
                onRetry={onRetryStoreStatus}
              />
            )}
          </div>
        </div>
      </section>

      <section aria-label="Supported Intelligence Workspaces" className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Supported Read-Only Evaluations</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {areas.map((area) => {
            const prov = extractProvenanceSummary(area.state.data);
            return (
              <div
                key={area.tabId}
                className="border border-slate-200 bg-white rounded-lg p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-1.5">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {labels.tabs[area.tabId]}
                  </h3>
                  <p className="text-xs text-slate-600">
                    {area.allowedByPermissions
                      ? formatResourceStatusLabel(area.state.status, labels)
                      : `${labels.accessDeniedLabel} (${area.requiredPermissionLabel})`}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500 break-all" dir="ltr">
                    {area.endpoint}
                  </p>
                  {area.state.status === 'loaded' && (
                    <p className="text-xs text-slate-700">
                      Quality: {prov.dataQualityStatus ?? 'Unavailable'} ·{' '}
                      {labels.dataOrigin[area.originLabelKey]}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onSelectTab(area.tabId)}
                  className="inline-flex items-center justify-between gap-2 px-3 py-2 min-h-[40px] text-xs font-medium text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap"
                >
                  <span>Open Workspace</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <IntelligenceBlockedRoutesNotice labels={labels} locale={locale} />
    </div>
  );
}

export function IntelligenceDemandPanel({
  labels,
  capabilities,
  evidenceState,
  profileState,
  forecastState,
  onRunEvidenceValidate,
  onRunProfile,
  onRunForecast,
}: {
  labels: IntelligenceLabels;
  capabilities: IntelligenceUiCapabilities;
  evidenceState: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  profileState: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  forecastState: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  onRunEvidenceValidate: (payload: Record<string, unknown>) => Promise<void>;
  onRunProfile: (payload: Record<string, unknown>) => Promise<void>;
  onRunForecast: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const [mode, setMode] = useState<'profile' | 'forecast' | 'evidence'>('profile');
  const [rawInput, setRawInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  if (!capabilities.canReadInventoryIntelligence) {
    return (
      <IntelligencePermissionNotice
        permission={INVENTORY_PERMISSIONS.READ}
        featureName="Demand Intelligence & Forecasting"
      />
    );
  }

  const activeState =
    mode === 'evidence' ? evidenceState : mode === 'forecast' ? forecastState : profileState;
  const nestedKey = mode === 'forecast' ? 'forecast' : mode === 'profile' ? 'profile' : undefined;
  const inner = nestedKey && activeState.data ? asRec(activeState.data[nestedKey]) : null;
  const quality = activeState.data ? asRec(activeState.data.quality) : null;

  function handleRun() {
    const parsed = parseCallerJsonObject(rawInput);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    setLocalError(null);
    if (mode === 'evidence') void onRunEvidenceValidate(parsed.value);
    else if (mode === 'forecast') void onRunForecast(parsed.value);
    else void onRunProfile(parsed.value);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Demand mode" className="inline-flex p-1 bg-slate-100 rounded-lg gap-1">
          {(
            [
              ['profile', 'Demand Profile'],
              ['forecast', 'Uncalibrated Forecast'],
              ['evidence', 'Validate Evidence'],
            ] as const
          ).map(([id, text]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              onClick={() => {
                setMode(id);
                setLocalError(null);
              }}
              className={`px-3 py-1.5 min-h-[36px] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                mode === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {text}
            </button>
          ))}
        </div>
        <p className="text-xs text-amber-800 font-medium">
          Forecasts are uncalibrated statistical outputs (NOT_BACKTESTED).
        </p>
      </div>

      <IntelligenceEvidenceComposer
        id="intel-demand-input"
        label={
          mode === 'evidence'
            ? 'Inventory Evidence Snapshot Payload'
            : mode === 'forecast'
              ? 'Demand Evidence & Forecast Policy Payload'
              : 'Demand Evidence Payload'
        }
        value={rawInput}
        onChange={setRawInput}
        onEvaluate={handleRun}
        onClear={() => {
          setRawInput('');
          setLocalError(null);
        }}
        loading={activeState.status === 'loading'}
        localError={localError}
        labels={labels}
        placeholder={
          mode === 'forecast'
            ? '{"evidence": { ... }, "policy": {"method": "simple_moving_average", "horizonDays": 7, "windowSize": 7}, "referenceTime": "2026-06-01T10:00:00.000Z"}'
            : '{"evidence": { ... }, "referenceTime": "2026-06-01T10:00:00.000Z"}'
        }
      />

      {activeState.status === 'loading' && (
        <IntelligenceLoadingSkeleton label="Evaluating demand payload..." />
      )}
      {activeState.status === 'idle' && (
        <IntelligenceEmptyState
          title="No demand evaluation run yet"
          description="Submit caller-supplied evidence to inspect validated data quality, observed vs. missing days, or uncalibrated forecast outputs. No historical sales are fabricated."
        />
      )}
      <IntelligenceStatusBanner state={activeState} />

      {activeState.status === 'loaded' && activeState.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">
              {activeState.data.ok === true
                ? mode === 'forecast'
                  ? 'Uncalibrated Forecast Result'
                  : mode === 'profile'
                    ? 'Demand Profile Result'
                    : 'Evidence Validation Result'
                : 'Qualified / Rejected Evidence Result'}
            </h3>
            <IntelligenceDataOriginLine
              origin={classifyResponseDataOrigin(activeState, mode === 'forecast')}
              labels={labels}
              fetchedAt={activeState.fetchedAt}
              sourceEndpoint={activeState.sourceEndpoint}
            />
          </div>

          {(() => {
            const observedDemand = inner ? asRec(inner.observedDemand) : null;
            const profileCov = inner ? asRec(inner.coverage) : null;
            const forecastCov = inner ? asRec(inner.historicalCoverage) : null;
            const pointEstimates = Array.isArray(inner?.pointEstimates)
              ? (inner.pointEstimates as readonly Record<string, unknown>[])
              : [];
            const firstPoint = pointEstimates.length > 0 ? asRec(pointEstimates[0]) : null;
            const completeness = quality ? asRec(quality.completeness) : null;
            const freshness = quality ? asRec(quality.freshness) : null;
            const unitId = typeof inner?.baseUnitId === 'string' ? inner.baseUnitId : null;

            const observedVal =
              mode === 'evidence'
                ? completeness?.presentCount
                : (quality?.observedDays ?? profileCov?.eligibleDays ?? forecastCov?.eligibleObservationDays);
            const missingVal =
              mode === 'evidence'
                ? completeness?.missingCount
                : (quality?.missingDays ?? profileCov?.missingDays ?? forecastCov?.missingDays);

            const qtyValue =
              mode === 'forecast'
                ? (inner?.totalHorizonEstimate ?? firstPoint?.estimatedQuantity ?? inner?.dailyForecastQuantity)
                : mode === 'profile'
                  ? (observedDemand?.averageDailyDemand ?? inner?.averageDailyDemand)
                  : undefined;

            return (
              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div className="space-y-0.5">
                  <dt className="text-slate-600">Status</dt>
                  <dd className="font-semibold text-slate-900">
                    {mode === 'forecast' && typeof inner?.status === 'string'
                      ? `${inner.status} (${String(inner.backtestStatus ?? 'NOT_BACKTESTED')})`
                      : activeState.data.ok === true
                        ? mode === 'profile' && typeof inner?.classification === 'string'
                          ? `Accepted · ${inner.classification}`
                          : 'Accepted'
                        : 'Rejected / Incomplete'}
                  </dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-slate-600">
                    {mode === 'evidence' ? 'Present Categories' : 'Observed Days'}
                  </dt>
                  <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                    {observedVal !== undefined && observedVal !== null
                      ? String(observedVal)
                      : 'Unavailable'}
                  </dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-slate-600">
                    {mode === 'evidence' ? 'Missing Categories' : 'Missing Days'}
                  </dt>
                  <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                    {missingVal !== undefined && missingVal !== null
                      ? String(missingVal)
                      : 'Unavailable'}
                  </dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-slate-600">
                    {mode === 'evidence'
                      ? 'Freshness Status'
                      : mode === 'forecast'
                        ? 'Total Horizon Estimate'
                        : 'Mean Daily Qty'}
                  </dt>
                  <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                    {mode === 'evidence'
                      ? typeof freshness?.status === 'string'
                        ? freshness.status
                        : 'Unavailable'
                      : formatExactQuantityValue(qtyValue, unitId)}
                  </dd>
                </div>
              </dl>
            );
          })()}

          <IntelligenceProvenanceRow
            envelope={activeState.data}
            nestedKey={nestedKey}
            labels={labels}
          />
          <IntelligenceFindingsSection
            envelope={activeState.data}
            nestedKey={nestedKey}
            labels={labels}
          />
        </div>
      )}
    </div>
  );
}
