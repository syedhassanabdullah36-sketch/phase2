/**
 * Top-level P3.9.12 Management Cost Intelligence Dashboard & Reports workspace.
 *
 * Strictly consumes documented P3.9.11 read-only endpoints via
 * `costIntelligenceClient.ts`:
 * - Fires one bounded parallel read-only status batch per `contextKey` change or
 *   manual refresh (zero polling, zero auto-retries).
 * - Immediately purges all tenant/session-scoped state on `contextKey` change.
 * - Supports English (LTR) and Urdu (RTL) directionality inside the workspace.
 * - Exposes ZERO policy activation, write-off, journal, or posting controls.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Languages, RefreshCw } from 'lucide-react';
import {
  COST_INTELLIGENCE_ENDPOINTS,
  RequestGuard,
  costStateFromError,
  createIdleCostState,
  createLoadingCostState,
  evaluateCogsMarginApi,
  evaluateValuationApi,
  getCostIntelligenceStatus,
  getLiveCogsMargin,
  getLiveReturnsDamage,
  getLiveValuation,
  isCostAbortedError,
  reconcileReturnsDamageApi,
  type CostClientResponse,
  type CostEvaluationEnvelope,
  type CostIntelligenceClientOptions,
  type CostResourceState,
  type CostStatusPayload,
} from '../../services/costIntelligenceClient.ts';
import {
  COST_I18N,
  resolveCostUiCapabilities,
  type CostLocale,
  type CostPrincipalSummary,
  type CostTabId,
} from './costIntelligenceModel.ts';
import { CostOverviewPanel } from './CostOverviewPanel.tsx';
import {
  CostExceptionsPanel,
  CogsMarginReportPanel,
  ReturnsDamageReportPanel,
  ValuationReportPanel,
} from './CostReportsPanels.tsx';

type StatusState = CostResourceState<CostStatusPayload>;
type LiveState = CostResourceState<Record<string, unknown>>;
type EvalState = CostResourceState<CostEvaluationEnvelope>;

const TAB_ORDER: readonly CostTabId[] = [
  'overview',
  'valuation',
  'cogs-margin',
  'returns-damage',
  'exceptions',
];

export interface CostIntelligenceViewInitialStates {
  readonly apiStatus?: StatusState;
  readonly liveValuation?: LiveState;
  readonly liveCogsMargin?: LiveState;
  readonly liveReturnsDamage?: LiveState;
  readonly valuationEval?: EvalState;
  readonly cogsMarginEval?: EvalState;
  readonly returnsDamageEval?: EvalState;
}

export interface CostIntelligenceViewProps {
  contextKey?: string;
  initialTab?: CostTabId;
  initialLocale?: CostLocale;
  principal?: CostPrincipalSummary | null;
  clientOptions?: CostIntelligenceClientOptions;
  /** Optional pre-populated states for deterministic SSR rendering and tests. */
  initialStates?: CostIntelligenceViewInitialStates;
}

export function CostIntelligenceView({
  contextKey = 'anonymous',
  initialTab = 'overview',
  initialLocale = 'en',
  principal = null,
  clientOptions,
  initialStates,
}: CostIntelligenceViewProps) {
  const [activeTab, setActiveTab] = useState<CostTabId>(initialTab);
  const [locale, setLocale] = useState<CostLocale>(initialLocale);
  const [checkingStatus, setCheckingStatus] = useState(false);

  const [apiStatus, setApiStatus] = useState<StatusState>(
    initialStates?.apiStatus ?? createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.status),
  );
  const [liveValuation, setLiveValuation] = useState<LiveState>(
    initialStates?.liveValuation ?? createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.liveValuation),
  );
  const [liveCogsMargin, setLiveCogsMargin] = useState<LiveState>(
    initialStates?.liveCogsMargin ?? createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.liveCogsMargin),
  );
  const [liveReturnsDamage, setLiveReturnsDamage] = useState<LiveState>(
    initialStates?.liveReturnsDamage ??
      createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.liveReturnsDamage),
  );
  const [valuationEval, setValuationEval] = useState<EvalState>(
    initialStates?.valuationEval ??
      createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.evaluateValuation),
  );
  const [cogsMarginEval, setCogsMarginEval] = useState<EvalState>(
    initialStates?.cogsMarginEval ??
      createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin),
  );
  const [returnsDamageEval, setReturnsDamageEval] = useState<EvalState>(
    initialStates?.returnsDamageEval ??
      createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.reconcileReturnsDamage),
  );

  const statusGuardRef = useRef<RequestGuard>(new RequestGuard());
  const evalGuardRef = useRef<RequestGuard>(new RequestGuard());
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const mountedContextRef = useRef<string>(contextKey);

  const labels = COST_I18N[locale];
  const capabilities = useMemo(() => resolveCostUiCapabilities(principal), [principal]);

  const resetAllTenantState = useCallback(() => {
    setApiStatus(createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.status));
    setLiveValuation(createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.liveValuation));
    setLiveCogsMargin(createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.liveCogsMargin));
    setLiveReturnsDamage(createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.liveReturnsDamage));
    setValuationEval(createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.evaluateValuation));
    setCogsMarginEval(createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin));
    setReturnsDamageEval(createIdleCostState(COST_INTELLIGENCE_ENDPOINTS.reconcileReturnsDamage));
  }, []);

  const fetchApiStatus = useCallback(async () => {
    const token = statusGuardRef.current.begin();
    setCheckingStatus(true);
    setApiStatus(createLoadingCostState(COST_INTELLIGENCE_ENDPOINTS.status));
    setLiveValuation(createLoadingCostState(COST_INTELLIGENCE_ENDPOINTS.liveValuation));
    setLiveCogsMargin(createLoadingCostState(COST_INTELLIGENCE_ENDPOINTS.liveCogsMargin));
    setLiveReturnsDamage(createLoadingCostState(COST_INTELLIGENCE_ENDPOINTS.liveReturnsDamage));

    const opts: CostIntelligenceClientOptions = {
      ...clientOptions,
      signal: token.signal,
    };

    async function runCheck<T>(
      endpoint: string,
      fn: () => Promise<CostClientResponse<T>>,
      setter: (next: CostResourceState<T>) => void,
    ) {
      try {
        const res = await fn();
        if (!token.isCurrent()) return;
        setter({
          status: 'loaded',
          data: res.data,
          error: null,
          requestId: res.requestId,
          fetchedAt: res.fetchedAt,
          sourceEndpoint: endpoint,
        });
      } catch (err) {
        if (!token.isCurrent() || isCostAbortedError(err)) return;
        setter(costStateFromError(endpoint, err));
      }
    }

    await Promise.all([
      runCheck(
        COST_INTELLIGENCE_ENDPOINTS.status,
        () => getCostIntelligenceStatus(opts),
        setApiStatus,
      ),
      runCheck(
        COST_INTELLIGENCE_ENDPOINTS.liveValuation,
        () => getLiveValuation(undefined, opts),
        setLiveValuation,
      ),
      runCheck(
        COST_INTELLIGENCE_ENDPOINTS.liveCogsMargin,
        () => getLiveCogsMargin(undefined, opts),
        setLiveCogsMargin,
      ),
      runCheck(
        COST_INTELLIGENCE_ENDPOINTS.liveReturnsDamage,
        () => getLiveReturnsDamage(undefined, opts),
        setLiveReturnsDamage,
      ),
    ]);

    if (token.isCurrent()) {
      setCheckingStatus(false);
    }
  }, [clientOptions]);

  useEffect(() => {
    const contextChanged = mountedContextRef.current !== contextKey;
    mountedContextRef.current = contextKey;

    if (contextChanged) {
      statusGuardRef.current.reset();
      evalGuardRef.current.reset();
      resetAllTenantState();
    }

    if (!initialStates) {
      void fetchApiStatus();
    }

    return () => {
      statusGuardRef.current.reset();
      evalGuardRef.current.reset();
    };
  }, [contextKey, fetchApiStatus, initialStates, resetAllTenantState]);

  const runEvaluation = useCallback(
    async (
      endpoint: string,
      setter: (next: EvalState) => void,
      fn: (opts: CostIntelligenceClientOptions) => Promise<CostClientResponse<CostEvaluationEnvelope>>,
    ) => {
      const token = evalGuardRef.current.begin();
      setter(createLoadingCostState(endpoint));
      try {
        const res = await fn({ ...clientOptions, signal: token.signal });
        if (!token.isCurrent()) return;
        setter({
          status: 'loaded',
          data: res.data,
          error: null,
          requestId: res.requestId,
          fetchedAt: res.fetchedAt,
          sourceEndpoint: endpoint,
        });
      } catch (err) {
        if (!token.isCurrent() || isCostAbortedError(err)) return;
        setter(costStateFromError(endpoint, err));
      }
    },
    [clientOptions],
  );

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const lastIdx = TAB_ORDER.length - 1;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') nextIdx = index === lastIdx ? 0 : index + 1;
    else if (event.key === 'ArrowLeft') nextIdx = index === 0 ? lastIdx : index - 1;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = lastIdx;
    if (nextIdx === null) return;
    event.preventDefault();
    const targetTab = TAB_ORDER[nextIdx];
    setActiveTab(targetTab);
    tabRefs.current[nextIdx]?.focus();
  }

  return (
    <div dir={labels.dir} className="space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="space-y-1.5 min-w-0">
          <p className="text-xs font-medium text-slate-600">{labels.pageEyebrow}</p>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">{labels.pageTitle}</h1>
          <p className="text-sm text-slate-600 max-w-3xl leading-relaxed">{labels.pageSubtitle}</p>
          <p className="text-xs font-medium text-slate-700">
            {labels.readOnlyNotice}
            {capabilities.isAuthenticated && principal?.roleLabel ? (
              <>
                <span aria-hidden="true" className="mx-2 text-slate-300">
                  ·
                </span>
                <span>Role label (non-authoritative): {principal.roleLabel}</span>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setLocale((prev) => (prev === 'en' ? 'ur' : 'en'))}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap shrink-0"
          >
            <Languages className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{labels.languageToggle}</span>
          </button>

          <button
            type="button"
            onClick={() => void fetchApiStatus()}
            disabled={checkingStatus}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 shrink-0 ${checkingStatus ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{labels.refreshStatus}</span>
          </button>
        </div>
      </header>

      <div className="overflow-x-auto border-b border-slate-200">
        <div
          role="tablist"
          aria-label={labels.pageTitle}
          className="flex items-center gap-1 min-w-max pb-px"
        >
          {TAB_ORDER.map((tabId, idx) => {
            const selected = activeTab === tabId;
            return (
              <button
                key={tabId}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`cost-tab-${tabId}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`cost-panel-${tabId}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tabId)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`px-3.5 py-2.5 min-h-[40px] text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                  selected
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                {labels.tabs[tabId]}
              </button>
            );
          })}
        </div>
      </div>

      <section
        id={`cost-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`cost-tab-${activeTab}`}
        className="min-w-0"
      >
        {activeTab === 'overview' && (
          <CostOverviewPanel
            labels={labels}
            locale={locale}
            apiStatus={apiStatus}
            liveValuation={liveValuation}
            liveCogsMargin={liveCogsMargin}
            liveReturnsDamage={liveReturnsDamage}
            valuationEval={valuationEval}
            cogsMarginEval={cogsMarginEval}
            returnsDamageEval={returnsDamageEval}
            onSelectTab={setActiveTab}
            onRetryStatus={() => void fetchApiStatus()}
          />
        )}

        {activeTab === 'valuation' && (
          <ValuationReportPanel
            labels={labels}
            capabilities={capabilities}
            state={valuationEval}
            onEvaluate={(payload) =>
              runEvaluation(
                COST_INTELLIGENCE_ENDPOINTS.evaluateValuation,
                setValuationEval,
                (opts) => evaluateValuationApi(payload, opts),
              )
            }
          />
        )}

        {activeTab === 'cogs-margin' && (
          <CogsMarginReportPanel
            labels={labels}
            capabilities={capabilities}
            state={cogsMarginEval}
            onEvaluate={(payload) =>
              runEvaluation(
                COST_INTELLIGENCE_ENDPOINTS.evaluateCogsMargin,
                setCogsMarginEval,
                (opts) => evaluateCogsMarginApi(payload, opts),
              )
            }
          />
        )}

        {activeTab === 'returns-damage' && (
          <ReturnsDamageReportPanel
            labels={labels}
            capabilities={capabilities}
            state={returnsDamageEval}
            onEvaluate={(payload) =>
              runEvaluation(
                COST_INTELLIGENCE_ENDPOINTS.reconcileReturnsDamage,
                setReturnsDamageEval,
                (opts) => reconcileReturnsDamageApi(payload, opts),
              )
            }
          />
        )}

        {activeTab === 'exceptions' && (
          <CostExceptionsPanel
            labels={labels}
            valuationEval={valuationEval}
            cogsMarginEval={cogsMarginEval}
            returnsDamageEval={returnsDamageEval}
            openBlockers={apiStatus.data?.openBlockers}
          />
        )}
      </section>
    </div>
  );
}
