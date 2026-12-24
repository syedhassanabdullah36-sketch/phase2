/**
 * P3.9.12 — Cost Intelligence Management Overview Panel.
 *
 * Displays:
 * - Honest live-read status (`GET /status`, and HTTP 501 for live DB reads)
 * - Management summary cards strictly sourced from P3.9.8–P3.9.10 evaluations
 *   (never fabricating zero KPIs when evaluations have not run or lack evidence)
 * - Quick navigation to the 4 report tabs
 * - Blocked policy activation, posting, and mutation register
 */

import { ArrowRight } from 'lucide-react';
import type {
  CostEvaluationEnvelope,
  CostResourceState,
  CostStatusPayload,
} from '../../services/costIntelligenceClient.ts';
import {
  asNonEmptyString,
  asRecord,
  classifyMarginTrust,
  classifyReconciliationTrust,
  classifyValuationTrust,
  extractCostFindings,
  extractStringArray,
  extractTruncatedFindingCount,
  formatBasisPointsExact,
  formatCostResourceStatusLabel,
  formatExactPaisa,
  formatExactQty,
  isExplicitZeroValue,
  type CostLabels,
  type CostLocale,
  type CostTabId,
} from './costIntelligenceModel.ts';
import {
  CostBlockedRoutesSection,
  CostEvidenceBadge,
  CostLoadingSkeleton,
  CostMetricCard,
  CostStatusBanner,
} from './costIntelligenceUiHelpers.tsx';

export function CostOverviewPanel({
  labels,
  locale,
  apiStatus,
  liveValuation,
  liveCogsMargin,
  liveReturnsDamage,
  valuationEval,
  cogsMarginEval,
  returnsDamageEval,
  onSelectTab,
  onRetryStatus,
}: {
  labels: CostLabels;
  locale: CostLocale;
  apiStatus: CostResourceState<CostStatusPayload>;
  liveValuation: CostResourceState<Record<string, unknown>>;
  liveCogsMargin: CostResourceState<Record<string, unknown>>;
  liveReturnsDamage: CostResourceState<Record<string, unknown>>;
  valuationEval: CostResourceState<CostEvaluationEnvelope>;
  cogsMarginEval: CostResourceState<CostEvaluationEnvelope>;
  returnsDamageEval: CostResourceState<CostEvaluationEnvelope>;
  onSelectTab: (tab: CostTabId) => void;
  onRetryStatus: () => void;
}) {
  // Valuation KPIs from server-provided P3.9.8 snapshot
  const valPayload = valuationEval.status === 'loaded' ? asRecord(valuationEval.data?.valuation) : null;
  const valRecon = asRecord(valPayload?.reconciliation);
  const valCurrency = asNonEmptyString(valPayload?.currency) ?? 'PKR';

  // COGS & Gross Margin KPIs from server-provided P3.9.9 snapshot
  const cogsPayload = cogsMarginEval.status === 'loaded' ? asRecord(cogsMarginEval.data?.report) : null;
  const cogsRecon = asRecord(cogsPayload?.reconciliation);
  const cogsUnavailableReasons = extractStringArray(cogsRecon, 'aggregateUnavailableReasons');

  // Returns & Damage KPIs from server-provided P3.9.10 snapshot
  const rdPayload =
    returnsDamageEval.status === 'loaded' ? asRecord(returnsDamageEval.data?.reconciliation) : null;
  const rdSummary = asRecord(rdPayload?.summary);
  const rdCurrency = asNonEmptyString(rdPayload?.currency) ?? 'PKR';

  // Combined exception count across loaded evaluations (pure count of server findings)
  const valFindings = valuationEval.status === 'loaded' ? extractCostFindings('valuation', valuationEval.data) : [];
  const cogsFindings = cogsMarginEval.status === 'loaded' ? extractCostFindings('cogs-margin', cogsMarginEval.data) : [];
  const rdFindings = returnsDamageEval.status === 'loaded' ? extractCostFindings('returns-damage', returnsDamageEval.data) : [];
  const allFindings = [...valFindings, ...cogsFindings, ...rdFindings];
  const anyEvalLoaded =
    valuationEval.status === 'loaded' ||
    cogsMarginEval.status === 'loaded' ||
    returnsDamageEval.status === 'loaded';
  const blockingFindingsCount = allFindings.filter(
    (f) => f.severity === 'critical' || f.severity === 'error',
  ).length;
  const warningFindingsCount = allFindings.filter((f) => f.severity === 'warning').length;
  const truncatedTotal =
    extractTruncatedFindingCount(valuationEval.data) +
    extractTruncatedFindingCount(cogsMarginEval.data) +
    extractTruncatedFindingCount(returnsDamageEval.data);

  const liveCards = [
    { label: 'Live Inventory Valuation', endpoint: 'GET /api/cost-intelligence/valuation', state: liveValuation },
    { label: 'Live COGS & Gross Margin', endpoint: 'GET /api/cost-intelligence/cogs-margin', state: liveCogsMargin },
    { label: 'Live Returns & Damage', endpoint: 'GET /api/cost-intelligence/returns-damage', state: liveReturnsDamage },
  ];

  const reportLinks: ReadonlyArray<{ tab: CostTabId; title: string; endpoint: string; state: CostResourceState<CostEvaluationEnvelope> }> = [
    {
      tab: 'valuation',
      title: labels.tabs.valuation,
      endpoint: 'POST /api/cost-intelligence/valuation/evaluate',
      state: valuationEval,
    },
    {
      tab: 'cogs-margin',
      title: labels.tabs['cogs-margin'],
      endpoint: 'POST /api/cost-intelligence/cogs-margin/evaluate',
      state: cogsMarginEval,
    },
    {
      tab: 'returns-damage',
      title: labels.tabs['returns-damage'],
      endpoint: 'POST /api/cost-intelligence/returns-damage/reconcile',
      state: returnsDamageEval,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Executive Snapshot Summary Cards */}
      <section aria-label={labels.summaryScopeLabel} className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">Cost Intelligence Snapshot</h2>
          <span className="text-xs text-slate-600">{labels.summaryScopeLabel}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <CostMetricCard
            label="Total Valued Inventory"
            value={valRecon ? formatExactPaisa(valRecon.totalValuedValue, valCurrency) : 'Unavailable'}
            trustKind={valRecon ? classifyValuationTrust(valRecon.coverageStatus) : 'awaiting'}
            labels={labels}
            isExplicitZero={valRecon ? isExplicitZeroValue(valRecon.totalValuedValue) : false}
            subtext={
              valRecon
                ? `Coverage: ${formatBasisPointsExact(valRecon.coverageBasisPoints)} (${String(valRecon.coverageStatus ?? 'UNKNOWN')}) · Unvalued qty: ${formatExactQty(valRecon.totalUnvaluedQuantity)}`
                : undefined
            }
            reason={
              !valRecon
                ? valuationEval.status === 'loaded'
                  ? 'Valuation output missing or rejected with validation findings.'
                  : 'Run an Inventory Valuation snapshot evaluation (no live DB store).'
                : undefined
            }
          />

          <CostMetricCard
            label="Aggregate Gross Margin"
            value={
              cogsRecon
                ? formatBasisPointsExact(cogsRecon.aggregateGrossMarginBasisPoints)
                : 'Unavailable'
            }
            trustKind={cogsRecon ? classifyMarginTrust(cogsRecon.aggregateMarginStatus) : 'awaiting'}
            labels={labels}
            isExplicitZero={
              cogsRecon ? cogsRecon.aggregateGrossMarginBasisPoints === '0' : false
            }
            subtext={
              cogsRecon
                ? `COGS cov: ${formatBasisPointsExact(cogsRecon.cogsCoverageBasisPoints)} · Rev cov: ${formatBasisPointsExact(cogsRecon.revenueCoverageBasisPoints)}`
                : undefined
            }
            reason={
              !cogsRecon
                ? cogsMarginEval.status === 'loaded'
                  ? 'COGS/margin output missing or rejected with validation findings.'
                  : 'Run a COGS & Gross Margin snapshot evaluation (no live DB store).'
                : cogsUnavailableReasons.length > 0
                  ? `Unavailable reasons: ${cogsUnavailableReasons.join(', ')}`
                  : undefined
            }
          />

          <CostMetricCard
            label="Confirmed Damage / Expiry Exposure"
            value={
              rdSummary
                ? formatExactPaisa(rdSummary.totalConfirmedDamageCostExposure, rdCurrency)
                : 'Unavailable'
            }
            trustKind={rdSummary ? classifyReconciliationTrust(rdSummary.overallStatus) : 'awaiting'}
            labels={labels}
            isExplicitZero={
              rdSummary ? isExplicitZeroValue(rdSummary.totalConfirmedDamageCostExposure) : false
            }
            subtext={
              rdSummary
                ? `Status: ${String(rdSummary.overallStatus ?? 'UNKNOWN')} · Unvalued dmg qty: ${formatExactQty(rdSummary.totalUnvaluedDamageQuantity)}`
                : undefined
            }
            reason={
              !rdSummary
                ? returnsDamageEval.status === 'loaded'
                  ? 'Reconciliation output missing or rejected with validation findings.'
                  : 'Run a Returns & Damage reconciliation evaluation (no live DB store).'
                : undefined
            }
          />

          <CostMetricCard
            label="Evidence Findings & Exceptions"
            value={anyEvalLoaded ? String(allFindings.length) : 'Unavailable'}
            trustKind={
              !anyEvalLoaded
                ? 'awaiting'
                : blockingFindingsCount > 0
                  ? 'conflicting'
                  : warningFindingsCount > 0
                    ? 'partial'
                    : 'verified'
            }
            labels={labels}
            isExplicitZero={anyEvalLoaded && allFindings.length === 0}
            subtext={
              anyEvalLoaded
                ? `Critical/Error: ${blockingFindingsCount} · Warning: ${warningFindingsCount}${truncatedTotal > 0 ? ` · Truncated: ${truncatedTotal}` : ''}`
                : undefined
            }
            reason={
              !anyEvalLoaded
                ? 'No snapshot evaluations have been run in this session.'
                : undefined
            }
          />
        </div>
      </section>

      {/* Report Navigation Cards */}
      <section aria-label="Supported Read-Only Reports" className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Supported Read-Only Reports</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {reportLinks.map((item) => (
            <div
              key={item.tab}
              className="border border-slate-200 bg-white rounded-lg p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">{item.title}</h3>
                  <CostEvidenceBadge
                    kind={item.state.status === 'loaded' ? 'verified' : 'awaiting'}
                    labels={labels}
                    textOverride={formatCostResourceStatusLabel(item.state.status, labels)}
                  />
                </div>
                <p className="text-[11px] font-mono text-slate-600 break-all" dir="ltr">
                  {item.endpoint}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectTab(item.tab)}
                className="inline-flex items-center justify-between gap-2 px-3.5 py-2 min-h-[40px] text-xs font-medium text-slate-900 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
              >
                <span>Open Report</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Live Database Read Status (Honest HTTP 501 / Auth Status) */}
      <section aria-label={labels.liveReadsTitle} className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900">{labels.liveReadsTitle}</h2>
          <p className="text-xs text-slate-600 max-w-4xl leading-relaxed">{labels.liveReadsNotice}</p>
        </div>

        {apiStatus.status === 'loading' ? (
          <CostLoadingSkeleton rows={2} label="Checking cost API capability status..." />
        ) : apiStatus.status !== 'loaded' && apiStatus.status !== 'idle' ? (
          <CostStatusBanner state={apiStatus} onRetry={onRetryStatus} />
        ) : apiStatus.status === 'loaded' && apiStatus.data ? (
          <div className="border border-slate-200 bg-white rounded-lg p-4 text-xs text-slate-700 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold text-slate-900">GET /api/cost-intelligence/status</span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              Live DB Backed:{' '}
              <strong>{apiStatus.data.nonClaims?.liveDatabaseBacked === true ? 'Yes' : 'No'}</strong>
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              Policy Activated:{' '}
              <strong>{apiStatus.data.nonClaims?.costingPolicyActivated === true ? 'Yes' : 'No'}</strong>
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              Financial Posting:{' '}
              <strong>{apiStatus.data.nonClaims?.financialPostingEnabled === true ? 'Enabled' : 'Disabled'}</strong>
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              Financial RBAC Ratified:{' '}
              <strong>{apiStatus.data.nonClaims?.financialRbacRatified === true ? 'Yes' : 'No (OD-10)'}</strong>
            </span>
          </div>
        ) : null}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {liveCards.map((card) => (
            <div
              key={card.endpoint}
              className="border border-slate-200 bg-white rounded-lg p-4 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">{card.label}</h3>
                <span className="text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                  {formatCostResourceStatusLabel(card.state.status, labels)}
                </span>
              </div>
              <p className="text-[11px] font-mono text-slate-600 break-all" dir="ltr">
                {card.endpoint}
              </p>
              {card.state.status === 'loading' ? (
                <CostLoadingSkeleton rows={1} label={`Checking ${card.label}...`} />
              ) : card.state.status === 'idle' ? (
                <p className="text-xs text-slate-600">Not checked yet.</p>
              ) : card.state.status === 'loaded' ? (
                <p className="text-xs text-slate-700">Response received from API.</p>
              ) : (
                <CostStatusBanner state={card.state} onRetry={onRetryStatus} />
              )}
            </div>
          ))}
        </div>
      </section>

      <CostBlockedRoutesSection
        labels={labels}
        locale={locale}
        openBlockers={apiStatus.data?.openBlockers}
      />
    </div>
  );
}
