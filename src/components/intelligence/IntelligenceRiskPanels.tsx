/**
 * Stock Health, Expiry & Batch Risk, and Dead Stock / Excess panels for P3.8.11.
 * Strict read-only presentation of P3.8.10 evaluation responses with BigInt-safe formatting.
 */

import { useState } from 'react';
import { INVENTORY_PERMISSIONS } from '../../shared/index.ts';
import type {
  IntelligenceEvaluationEnvelope,
  IntelligenceResourceState,
} from '../../services/intelligenceClient.ts';
import {
  classifyResponseDataOrigin,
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

export function IntelligenceStockHealthPanel({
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

  if (!capabilities.canReadInventoryIntelligence) {
    return (
      <IntelligencePermissionNotice
        permission={INVENTORY_PERMISSIONS.READ}
        featureName="Stock Health & Stockout Risk"
      />
    );
  }

  const assessment = state.data ? asRec(state.data.assessment) : null;
  const coverage = assessment ? asRec(assessment.coverage) : null;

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
      <IntelligenceEvidenceComposer
        id="intel-stock-health-input"
        label="Stock Health & Stockout Risk Evaluation"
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

      {state.status === 'loading' && <IntelligenceLoadingSkeleton label="Evaluating stock health..." />}
      {state.status === 'idle' && (
        <IntelligenceEmptyState
          title="No stock health evaluation run yet"
          description="Submit P3.6 availability and eligible demand evidence to inspect stock health classification, days of coverage, and stockout risk findings."
        />
      )}
      <IntelligenceStatusBanner state={state} />

      {state.status === 'loaded' && state.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">Stock Health Assessment</h3>
            <IntelligenceDataOriginLine
              origin={classifyResponseDataOrigin(state)}
              labels={labels}
              fetchedAt={state.fetchedAt}
              sourceEndpoint={state.sourceEndpoint}
            />
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div className="space-y-0.5">
              <dt className="text-slate-600">Health · Stockout Risk</dt>
              <dd className="font-semibold text-slate-900">
                {asStr(assessment?.healthStatus)} · {asStr(asRec(assessment?.stockoutRisk)?.riskLevel)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Product / Warehouse</dt>
              <dd className="font-mono text-slate-900" dir="ltr">
                {asStr(assessment?.productId)} / {asStr(assessment?.warehouseId)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Available Qty</dt>
              <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                {formatExactQuantityValue(
                  coverage?.availableQuantity ??
                    assessment?.availableQuantity ??
                    assessment?.effectiveAvailableQuantity,
                  typeof assessment?.baseUnitId === 'string' ? assessment.baseUnitId : null,
                )}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Estimated Days of Coverage</dt>
              <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                {asStr(
                  asRec(coverage?.estimatedDaysOfCoverage)?.decimalString ??
                    coverage?.daysOfCoverageScaled ??
                    assessment?.daysOfCoverage,
                )}
              </dd>
            </div>
          </dl>

          <IntelligenceProvenanceRow envelope={state.data} nestedKey="assessment" labels={labels} />
          <IntelligenceFindingsSection envelope={state.data} nestedKey="assessment" labels={labels} />
        </div>
      )}
    </div>
  );
}

export function IntelligenceExpiryRiskPanel({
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

  if (!capabilities.canReadInventoryIntelligence) {
    return (
      <IntelligencePermissionNotice
        permission={INVENTORY_PERMISSIONS.READ}
        featureName="Expiry & Batch Risk Intelligence"
      />
    );
  }

  const assessment = state.data ? asRec(state.data.assessment) : null;
  const batches = Array.isArray(assessment?.batchAssessments)
    ? (assessment.batchAssessments as readonly Record<string, unknown>[])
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
      <IntelligenceEvidenceComposer
        id="intel-expiry-input"
        label="Expiry & Batch Risk Evaluation"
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

      {state.status === 'loading' && <IntelligenceLoadingSkeleton label="Evaluating batch expiry risk..." />}
      {state.status === 'idle' && (
        <IntelligenceEmptyState
          title="No expiry risk evaluation run yet"
          description="Submit batch-scoped evidence to inspect expiry classifications, date semantics, and exact scaled batch quantities."
        />
      )}
      <IntelligenceStatusBanner state={state} />

      {state.status === 'loaded' && state.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">Expiry &amp; Batch Risk Assessment</h3>
            <IntelligenceDataOriginLine
              origin={classifyResponseDataOrigin(state)}
              labels={labels}
              fetchedAt={state.fetchedAt}
              sourceEndpoint={state.sourceEndpoint}
            />
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div className="space-y-0.5">
              <dt className="text-slate-600">Business Date</dt>
              <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                {asStr(assessment?.evaluationBusinessDate)}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Date Semantics</dt>
              <dd className="text-slate-900">{asStr(assessment?.dateSemantics)}</dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-slate-600">Evaluated Batches</dt>
              <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                {assessment ? String(batches.length) : 'Unavailable'}
              </dd>
            </div>
          </dl>

          {batches.length > 0 && (
            <div className="overflow-x-auto border-t border-slate-200 pt-3">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th className="py-2 pr-4 font-medium">Batch ID</th>
                    <th className="py-2 pr-4 font-medium">Risk Class</th>
                    <th className="py-2 pr-4 font-medium">Expiry Date</th>
                    <th className="py-2 text-right font-medium">Quantity</th>
                  </tr>
                </thead>
                <tbody>
                  {batches.map((b, idx) => {
                    const shelf = asRec(b.shelfLife);
                    const unitId =
                      typeof b.baseUnitId === 'string'
                        ? b.baseUnitId
                        : typeof assessment?.baseUnitId === 'string'
                          ? assessment.baseUnitId
                          : null;
                    return (
                      <tr key={`${String(b.batchId ?? idx)}`} className="border-b border-slate-100 last:border-b-0">
                        <td className="py-2 pr-4 font-mono text-[11px] text-slate-900" dir="ltr">
                          {asStr(b.batchId)}
                        </td>
                        <td className="py-2 pr-4 text-slate-800">
                          {asStr(b.expiryStatus ?? b.riskSeverity ?? b.expiryRiskStatus ?? b.riskLevel)}
                        </td>
                        <td className="py-2 pr-4 font-mono text-[11px] text-slate-600 tabular-nums" dir="ltr">
                          {asStr(shelf?.expiryDate ?? b.expiryDate)}
                        </td>
                        <td className="py-2 text-right font-mono text-[11px] text-slate-900 tabular-nums" dir="ltr">
                          {formatExactQuantityValue(
                            b.verifiedQuantity ?? b.quantity ?? b.availableQuantity,
                            unitId,
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <IntelligenceProvenanceRow envelope={state.data} nestedKey="assessment" labels={labels} />
          <IntelligenceFindingsSection envelope={state.data} nestedKey="assessment" labels={labels} />
        </div>
      )}
    </div>
  );
}

export function IntelligenceDeadStockPanel({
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

  if (!capabilities.canReadInventoryIntelligence) {
    return (
      <IntelligencePermissionNotice
        permission={INVENTORY_PERMISSIONS.READ}
        featureName="Dead Stock & Excess Inventory"
      />
    );
  }

  const assessment = state.data ? asRec(state.data.assessment) : null;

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
      <IntelligenceEvidenceComposer
        id="intel-dead-stock-input"
        label="Dead Stock & Excess Inventory Evaluation"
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

      {state.status === 'loading' && <IntelligenceLoadingSkeleton label="Evaluating movement and excess..." />}
      {state.status === 'idle' && (
        <IntelligenceEmptyState
          title="No dead stock or excess evaluation run yet"
          description="Submit validated stock, movement, and policy inputs to inspect slow-moving, dead-stock, or excess inventory findings without inferring financial write-downs."
        />
      )}
      <IntelligenceStatusBanner state={state} />

      {state.status === 'loaded' && state.data && (
        <div className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">Dead Stock &amp; Excess Assessment</h3>
            <IntelligenceDataOriginLine
              origin={classifyResponseDataOrigin(state)}
              labels={labels}
              fetchedAt={state.fetchedAt}
              sourceEndpoint={state.sourceEndpoint}
            />
          </div>

          {(() => {
            const deadStock = asRec(assessment?.deadStock);
            const slowMoving = asRec(assessment?.slowMoving);
            const excess = asRec(assessment?.excessInventory);
            const unitId = typeof assessment?.baseUnitId === 'string' ? assessment.baseUnitId : null;
            return (
              <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                <div className="space-y-0.5">
                  <dt className="text-slate-600">Business Date</dt>
                  <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                    {asStr(assessment?.evaluationBusinessDate)}
                  </dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-slate-600">Dead · Slow · Excess</dt>
                  <dd className="font-semibold text-slate-900">
                    {deadStock || slowMoving || excess
                      ? `${asStr(deadStock?.status)} · ${asStr(slowMoving?.status)} · ${asStr(excess?.status)}`
                      : asStr(assessment?.movementRiskStatus ?? assessment?.classification)}
                  </dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-slate-600">Excess Quantity</dt>
                  <dd className="font-mono text-slate-900 tabular-nums" dir="ltr">
                    {formatExactQuantityValue(
                      excess?.estimatedExcessQuantity ?? assessment?.excessQuantity,
                      unitId,
                    )}
                  </dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="text-slate-600">Financial Write-Down</dt>
                  <dd className="text-slate-700">{labels.impactUnavailableLabel}</dd>
                </div>
              </dl>
            );
          })()}

          <IntelligenceProvenanceRow envelope={state.data} nestedKey="assessment" labels={labels} />
          <IntelligenceFindingsSection envelope={state.data} nestedKey="assessment" labels={labels} />
        </div>
      )}
    </div>
  );
}
