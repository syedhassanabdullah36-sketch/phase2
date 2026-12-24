/**
 * Warehouse Intelligence, Business Recommendations & Impact, and Insight
 * Lifecycle panels for P3.8.11.
 * Zero mutation, execution, approval, or persistence affordances.
 */

import { useState } from 'react';
import {
  INVENTORY_PERMISSIONS,
  PLANNING_PERMISSIONS,
  WAREHOUSE_PERMISSIONS,
} from '../../shared/index.ts';
import type {
  IntelligenceEvaluationEnvelope,
  IntelligenceResourceState,
} from '../../services/intelligenceClient.ts';
import {
  classifyResponseDataOrigin,
  formatBasisPoints,
  formatExactPaisaAmount,
  formatExactQuantityValue,
  parseCallerJsonObject,
  type IntelligenceLabels,
  type IntelligenceUiCapabilities,
} from './intelligenceModel.ts';
import {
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

function asStr(raw: unknown): string {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : 'Unavailable';
}

export function IntelligenceWarehousePanel({
  labels,
  capabilities,
  state,
  onEvaluate,
}: {
  labels: IntelligenceLabels;
  capabilities: IntelligenceUiCapabilities;
  state: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  onEvaluate: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const [rawInput, setRawInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  if (!capabilities.canReadWarehouseIntelligence) {
    return (
      <IntelligencePermissionNotice
        permission={WAREHOUSE_PERMISSIONS.READ}
        featureName="Warehouse Intelligence"
      />
    );
  }

  const summary = state.data ? asRec(state.data.summary) : null;
  const assessments = Array.isArray(summary?.warehouseAssessments)
    ? (summary.warehouseAssessments as readonly Record<string, unknown>[])
    : [];
  const distributions = Array.isArray(summary?.distributionAssessments)
    ? (summary.distributionAssessments as readonly Record<string, unknown>[])
    : [];
  const maxShareValues = distributions
    .map((d) => d.maxWarehouseShareBps)
    .filter((v): v is number => typeof v === 'number' && Number.isInteger(v));
  const maxShareBps = maxShareValues.length > 0 ? Math.max(...maxShareValues) : null;
  const distributionSlices = distributions.flatMap((d) => {
    const productId = asStr(d.productId);
    const unitId = typeof d.baseUnitId === 'string' ? d.baseUnitId : null;
    const slices = Array.isArray(d.slices) ? (d.slices as readonly Record<string, unknown>[]) : [];
    return slices.map((s) => ({
      productId,
      unitId,
      warehouseId: asStr(s.warehouseId),
      availableQuantity: s.availableQuantity,
      shareBps: s.shareBps,
    }));
  });

  function handleRun() {
    const parsed = parseCallerJsonObject(rawInput);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    setLocalError(null);
    void onEvaluate(parsed.value);
  }

  return (
    <div className="space-y-5">
      <p className="text-xs text-slate-600">
        MW-GAP-10 active: warehouse authorization is verified per request by the server allowlist.
        Physical capacity, occupancy, and fleet routing are not inferred.
      </p>

      <IntelligenceEvidenceComposer
        id="intel-warehouse-input"
        label="Warehouse Intelligence Evaluation"
        value={rawInput}
        onChange={setRawInput}
        onEvaluate={handleRun}
        onClear={() => {
          setRawInput('');
          setLocalError(null);
        }}
        loading={state.status === 'loading'}
        localError={localError}
        labels={labels}
        placeholder='{"input": { ... }, "referenceTime": "2026-06-01T10:00:00.000Z"}'
      />

      {state.status === 'loading' && (
        <IntelligenceLoadingSkeleton label="Evaluating warehouse intelligence..." />
      )}
      {state.status === 'idle' && (
        <IntelligenceEmptyState
          title="No warehouse intelligence evaluation run yet"
          description="Submit authorized warehouse evidence to compare stock distribution and risk counts with compatible units and explicit time skew checks."
        />
      )}
      <IntelligenceStatusBanner state={state} />

      {state.status === 'loaded' && state.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">Warehouse Intelligence Summary</h3>
            <IntelligenceDataOriginLine
              origin={classifyResponseDataOrigin(state)}
              labels={labels}
              fetchedAt={state.fetchedAt}
              sourceEndpoint={state.sourceEndpoint}
            />
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div className="space-y-0.5">
              <dt className="text-slate-600">Overall Risk Severity</dt>
              <dd className="font-semibold text-slate-900">{asStr(summary?.overallRiskSeverity)}</dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Max Concentration Share</dt>
              <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                {formatBasisPoints(maxShareBps)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Warehouses Evaluated</dt>
              <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                {summary ? String(assessments.length) : 'Unavailable'}
              </dd>
            </div>
          </dl>

          {assessments.length > 0 && (
            <div className="overflow-x-auto border-t border-slate-200 pt-3">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th className="py-2 pr-4 font-medium">Warehouse</th>
                    <th className="py-2 pr-4 font-medium">Health · Risk</th>
                    <th className="py-2 pr-4 text-right font-medium">Products</th>
                    <th className="py-2 pr-4 text-right font-medium">Explicit Zero</th>
                    <th className="py-2 text-right font-medium">Missing Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {assessments.map((wh, idx) => (
                    <tr key={`${String(wh.warehouseId ?? idx)}`} className="border-b border-slate-100 last:border-b-0">
                      <td className="py-2 pr-4 font-mono text-[11px] text-slate-900" dir="ltr">
                        {asStr(wh.warehouseId)}
                      </td>
                      <td className="py-2 pr-4 text-slate-800">
                        {asStr(wh.healthStatus)} · {asStr(wh.riskSeverity)}
                      </td>
                      <td className="py-2 pr-4 text-right font-mono text-[11px] text-slate-900 tabular-nums" dir="ltr">
                        {wh.productCount !== undefined ? String(wh.productCount) : 'Unavailable'}
                      </td>
                      <td className="py-2 pr-4 text-right font-mono text-[11px] text-slate-700 tabular-nums" dir="ltr">
                        {wh.explicitZeroProductCount !== undefined ? String(wh.explicitZeroProductCount) : 'Unavailable'}
                      </td>
                      <td className="py-2 text-right font-mono text-[11px] text-slate-700 tabular-nums" dir="ltr">
                        {wh.missingQuantityProductCount !== undefined ? String(wh.missingQuantityProductCount) : 'Unavailable'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {distributionSlices.length > 0 && (
            <div className="overflow-x-auto border-t border-slate-200 pt-3 space-y-2">
              <h4 className="text-xs font-semibold text-slate-900">Stock Distribution Slices</h4>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th className="py-2 pr-4 font-medium">Product</th>
                    <th className="py-2 pr-4 font-medium">Warehouse</th>
                    <th className="py-2 pr-4 text-right font-medium">Available Qty</th>
                    <th className="py-2 text-right font-medium">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {distributionSlices.map((sl, idx) => (
                    <tr key={`${sl.productId}-${sl.warehouseId}-${idx}`} className="border-b border-slate-100 last:border-b-0">
                      <td className="py-2 pr-4 font-mono text-[11px] text-slate-900" dir="ltr">
                        {sl.productId}
                      </td>
                      <td className="py-2 pr-4 font-mono text-[11px] text-slate-900" dir="ltr">
                        {sl.warehouseId}
                      </td>
                      <td className="py-2 pr-4 text-right font-mono text-[11px] text-slate-900 tabular-nums" dir="ltr">
                        {formatExactQuantityValue(sl.availableQuantity, sl.unitId)}
                      </td>
                      <td className="py-2 text-right font-mono text-[11px] text-slate-700 tabular-nums" dir="ltr">
                        {formatBasisPoints(sl.shareBps)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <IntelligenceProvenanceRow envelope={state.data} nestedKey="summary" labels={labels} />
          <IntelligenceFindingsSection envelope={state.data} nestedKey="summary" labels={labels} />
        </div>
      )}
    </div>
  );
}

export function IntelligenceRecommendationsPanel({
  labels,
  capabilities,
  persistedState,
  evalState,
  onEvaluate,
  onRetryPersisted,
}: {
  labels: IntelligenceLabels;
  capabilities: IntelligenceUiCapabilities;
  persistedState: IntelligenceResourceState<Record<string, unknown>>;
  evalState: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  onEvaluate: (payload: Record<string, unknown>) => Promise<void>;
  onRetryPersisted: () => void;
}) {
  const [rawInput, setRawInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  if (!capabilities.canReadRecommendations) {
    return (
      <IntelligencePermissionNotice
        permission={PLANNING_PERMISSIONS.READ_REPLENISHMENT}
        featureName="Business Recommendations & Impact"
      />
    );
  }

  const assessment = evalState.data ? asRec(evalState.data.assessment) : null;
  const recommendations = Array.isArray(assessment?.recommendations)
    ? (assessment.recommendations as readonly Record<string, unknown>[])
    : [];

  function handleRun() {
    const parsed = parseCallerJsonObject(rawInput);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    setLocalError(null);
    void onEvaluate(parsed.value);
  }

  return (
    <div className="space-y-5">
      <IntelligenceStatusBanner
        state={persistedState}
        title="Stored Recommendations Unavailable (HTTP 501)"
        onRetry={onRetryPersisted}
      />

      <IntelligenceEvidenceComposer
        id="intel-recommendations-input"
        label="Advisory Recommendations & Impact Evaluation"
        value={rawInput}
        onChange={setRawInput}
        onEvaluate={handleRun}
        onClear={() => {
          setRawInput('');
          setLocalError(null);
        }}
        loading={evalState.status === 'loading'}
        localError={localError}
        labels={labels}
        placeholder='{"input": { ... }, "referenceTime": "2026-06-01T10:00:00.000Z"}'
      />

      {evalState.status === 'loading' && (
        <IntelligenceLoadingSkeleton label="Evaluating recommendations..." />
      )}
      {evalState.status === 'idle' && (
        <IntelligenceEmptyState
          title="No recommendation evaluation run yet"
          description="Submit validated P3.8 assessments to inspect advisory recommendations, evidence provenance, and supported or unavailable impact figures. Execution and approval controls are disabled."
        />
      )}
      <IntelligenceStatusBanner state={evalState} />

      {evalState.status === 'loaded' && evalState.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">
              Advisory Recommendations ({recommendations.length})
            </h3>
            <IntelligenceDataOriginLine
              origin={classifyResponseDataOrigin(evalState)}
              labels={labels}
              fetchedAt={evalState.fetchedAt}
              sourceEndpoint={evalState.sourceEndpoint}
            />
          </div>

          {recommendations.length === 0 ? (
            <p className="text-xs text-slate-600">
              No actionable recommendations produced from the supplied payload.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th className="py-2 pr-4 font-medium">Recommendation</th>
                    <th className="py-2 pr-4 font-medium">Priority · Severity</th>
                    <th className="py-2 pr-4 font-medium">Quantity at Risk</th>
                    <th className="py-2 font-medium">Financial Impact</th>
                  </tr>
                </thead>
                <tbody>
                  {recommendations.map((rec, idx) => {
                    const impactEnvelope = asRec(rec.impact);
                    const operational = impactEnvelope ? asRec(impactEnvelope.operationalImpact) : null;
                    const financial =
                      (impactEnvelope ? asRec(impactEnvelope.financialImpact) : null) ??
                      asRec(rec.financialImpact);
                    const qtyAtRisk = operational?.quantityAtRisk ?? rec.quantityAtRisk;
                    const qtyUnit = typeof operational?.unitId === 'string' ? operational.unitId : null;
                    const amountText =
                      financial &&
                      (financial.status === 'VERIFIED_EXPOSURE_CALCULATED' ||
                        financial.status === 'CALCULATED')
                        ? formatExactPaisaAmount(
                            financial.amountPaisa,
                            typeof financial.currency === 'string' ? financial.currency : 'PKR',
                          )
                        : labels.impactUnavailableLabel;
                    return (
                      <tr
                        key={`${String(rec.recommendationId ?? idx)}`}
                        className="border-b border-slate-100 last:border-b-0 align-top"
                      >
                        <td className="py-2.5 pr-4 space-y-0.5">
                          <div className="font-medium text-slate-900">{asStr(rec.title)}</div>
                          <div className="text-[11px] font-mono text-slate-500" dir="ltr">
                            {asStr(rec.actionType)} · {asStr(rec.status)}
                          </div>
                        </td>
                        <td className="py-2.5 pr-4 text-slate-800 whitespace-nowrap">
                          {asStr(rec.priority)} · {asStr(rec.severity)}
                        </td>
                        <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-900 tabular-nums whitespace-nowrap" dir="ltr">
                          {formatExactQuantityValue(qtyAtRisk, qtyUnit)}
                        </td>
                        <td className="py-2.5 text-slate-700 font-mono text-[11px] tabular-nums" dir="ltr">
                          {amountText}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <IntelligenceProvenanceRow envelope={evalState.data} nestedKey="assessment" labels={labels} />
          <IntelligenceFindingsSection envelope={evalState.data} nestedKey="assessment" labels={labels} />
        </div>
      )}
    </div>
  );
}

export function IntelligenceLifecyclePanel({
  labels,
  capabilities,
  persistedInsights,
  identityState,
  classifyState,
  expirationState,
  transitionState,
  onRetryPersisted,
  onDeriveIdentity,
  onClassifyUpdate,
  onEvaluateExpiration,
  onEvaluateTransition,
}: {
  labels: IntelligenceLabels;
  capabilities: IntelligenceUiCapabilities;
  persistedInsights: IntelligenceResourceState<Record<string, unknown>>;
  identityState: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  classifyState: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  expirationState: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  transitionState: IntelligenceResourceState<IntelligenceEvaluationEnvelope>;
  onRetryPersisted: () => void;
  onDeriveIdentity: (payload: Record<string, unknown>) => Promise<void>;
  onClassifyUpdate: (payload: Record<string, unknown>) => Promise<void>;
  onEvaluateExpiration: (payload: Record<string, unknown>) => Promise<void>;
  onEvaluateTransition: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const [mode, setMode] = useState<'identity' | 'classify' | 'expiration' | 'transition'>('identity');
  const [rawInput, setRawInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  if (!capabilities.canReadInventoryIntelligence) {
    return (
      <IntelligencePermissionNotice
        permission={INVENTORY_PERMISSIONS.READ}
        featureName="Insight Lifecycle"
      />
    );
  }

  const activeState =
    mode === 'classify'
      ? classifyState
      : mode === 'expiration'
        ? expirationState
        : mode === 'transition'
          ? transitionState
          : identityState;

  function handleRun() {
    const parsed = parseCallerJsonObject(rawInput);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    setLocalError(null);
    if (mode === 'classify') void onClassifyUpdate(parsed.value);
    else if (mode === 'expiration') void onEvaluateExpiration(parsed.value);
    else if (mode === 'transition') void onEvaluateTransition(parsed.value);
    else void onDeriveIdentity(parsed.value);
  }

  const transitionBlockedForAi = mode === 'transition' && !capabilities.canEvaluateLifecycleDryRun;

  return (
    <div className="space-y-5">
      <IntelligenceStatusBanner
        state={persistedInsights}
        title="Stored Insight History Unavailable (HTTP 501)"
        onRetry={onRetryPersisted}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="Lifecycle evaluator" className="inline-flex flex-wrap p-1 bg-slate-100 rounded-lg gap-1">
          {(
            [
              ['identity', 'Derive Identity'],
              ['classify', 'Classify Update'],
              ['expiration', 'Check Expiration'],
              ['transition', 'Transition Dry-Run'],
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
        <p className="text-xs text-slate-600">
          Non-persistent dry-run only · insight-specific RBAC is unratified.
        </p>
      </div>

      {transitionBlockedForAi ? (
        <div role="alert" className="border border-red-200 bg-red-50 rounded-lg p-5 text-xs text-red-900">
          AI actors are prohibited from evaluating or performing lifecycle transitions (HTTP 403
          AI_EXECUTION_DENIED).
        </div>
      ) : (
        <IntelligenceEvidenceComposer
          id="intel-lifecycle-input"
          label={
            mode === 'classify'
              ? 'Classify Evidence Refresh vs. Supersession'
              : mode === 'expiration'
                ? 'Evaluate Expiration Policy'
                : mode === 'transition'
                  ? 'Dry-Run Lifecycle Transition (Never Persisted)'
                  : 'Derive Deterministic Insight Identity'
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
            mode === 'classify'
              ? '{"existingRecord": { ... }, "incomingSource": { ... }, "evaluationTime": "2026-06-01T11:00:00.000Z"}'
              : mode === 'expiration'
                ? '{"record": { ... }, "policy": { ... }, "evaluationTime": "2026-06-03T10:00:00.000Z"}'
                : mode === 'transition'
                  ? '{"record": { ... }, "request": { ... }, "expirationPolicy": { ... }}'
                  : '{"source": { ... }, "evaluationTime": "2026-06-01T11:00:00.000Z"}'
          }
        />
      )}

      {!transitionBlockedForAi && activeState.status === 'loading' && (
        <IntelligenceLoadingSkeleton label="Evaluating lifecycle contract..." />
      )}
      {!transitionBlockedForAi && activeState.status === 'idle' && (
        <IntelligenceEmptyState
          title="No lifecycle evaluation run yet"
          description="Submit an insight source or historical record to verify deterministic identity, refresh classification, expiration status, or fail-closed transition outcomes."
        />
      )}
      {!transitionBlockedForAi && <IntelligenceStatusBanner state={activeState} />}

      {!transitionBlockedForAi && activeState.status === 'loaded' && activeState.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">Lifecycle Evaluation Outcome</h3>
            <IntelligenceDataOriginLine
              origin={classifyResponseDataOrigin(activeState)}
              labels={labels}
              fetchedAt={activeState.fetchedAt}
              sourceEndpoint={activeState.sourceEndpoint}
            />
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="space-y-0.5">
              <dt className="text-slate-600">Insight ID</dt>
              <dd className="font-mono text-slate-900 break-all" dir="ltr">
                {asStr(
                  activeState.data.insightId ??
                    activeState.data.existingInsightId ??
                    asRec(activeState.data.nextRecord)?.insightId,
                )}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Result</dt>
              <dd className="font-semibold text-slate-900">
                {asStr(
                  activeState.data.decision ??
                    activeState.data.status ??
                    activeState.data.outcome ??
                    (typeof activeState.data.ok === 'boolean'
                      ? activeState.data.ok
                        ? 'DERIVED'
                        : 'REJECTED'
                      : undefined),
                )}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Reason Code</dt>
              <dd className="font-mono text-slate-900" dir="ltr">
                {asStr(activeState.data.reasonCode)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Persisted</dt>
              <dd className="text-slate-900">No (BLOCKED)</dd>
            </div>
          </dl>

          <IntelligenceProvenanceRow envelope={activeState.data} labels={labels} />
          <IntelligenceFindingsSection envelope={activeState.data} labels={labels} />
        </div>
      )}
    </div>
  );
}
