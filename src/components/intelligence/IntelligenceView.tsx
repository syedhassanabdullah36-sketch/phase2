/**
 * Top-level P3.8.11 Inventory Intelligence Management Dashboard.
 *
 * Consumes ONLY verified `/api/intelligence/*` routes via `intelligenceClient.ts`.
 * - Fires one bounded parallel read-only store-status check per `contextKey` /
 *   manual refresh (zero polling or retry loops).
 * - Purges tenant-scoped state immediately when `contextKey` changes.
 * - Supports English (LTR) and Urdu (RTL) directionality inside the workspace
 *   shell without altering the global header contract.
 * - Exposes zero persistence, mutation, posting, execution, or approval buttons.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Languages, RefreshCw } from 'lucide-react';
import {
  DEFAULT_INTELLIGENCE_PAGE_LIMIT,
  RequestGuard,
  classifyInsightUpdateApi,
  createIdleIntelligenceState,
  createLoadingIntelligenceState,
  deriveInsightIdentityApi,
  evaluateDeadStockExcessApi,
  evaluateDemandForecastApi,
  evaluateDemandProfileApi,
  evaluateExpiryRiskApi,
  evaluateInsightExpirationApi,
  evaluateInsightTransitionApi,
  evaluateRecommendationsApi,
  evaluateStockHealthApi,
  evaluateWarehouseIntelligenceApi,
  intelligenceStateFromError,
  isIntelligenceAbortedError,
  listInsights,
  listRecommendations,
  validateEvidenceApi,
  type IntelligenceClientOptions,
  type IntelligenceClientResponse,
  type IntelligenceEvaluationEnvelope,
  type IntelligenceResourceState,
} from '../../services/intelligenceClient.ts';
import {
  INTELLIGENCE_I18N,
  resolveIntelligenceUiCapabilities,
  type IntelligenceLocale,
  type IntelligencePrincipalSummary,
  type IntelligenceTabId,
} from './intelligenceModel.ts';
import {
  IntelligenceDemandPanel,
  IntelligenceOverviewPanel,
} from './IntelligenceOverviewPanels.tsx';
import {
  IntelligenceDeadStockPanel,
  IntelligenceExpiryRiskPanel,
  IntelligenceStockHealthPanel,
} from './IntelligenceRiskPanels.tsx';
import {
  IntelligenceLifecyclePanel,
  IntelligenceRecommendationsPanel,
  IntelligenceWarehousePanel,
} from './IntelligenceOperationsPanels.tsx';

type PersistedState = IntelligenceResourceState<Record<string, unknown>>;
type EvalState = IntelligenceResourceState<IntelligenceEvaluationEnvelope>;

const TAB_ORDER: readonly IntelligenceTabId[] = [
  'overview',
  'demand',
  'stock-health',
  'expiry-risk',
  'dead-stock',
  'warehouses',
  'recommendations',
  'lifecycle',
];

const EP = {
  persistedInsights: '/api/intelligence/insights',
  persistedRecommendations: '/api/intelligence/recommendations',
  evidenceValidate: '/api/intelligence/evidence/validate',
  demandProfile: '/api/intelligence/demand/profile',
  demandForecast: '/api/intelligence/demand/forecast',
  stockHealth: '/api/intelligence/stock-health/evaluate',
  expiryRisk: '/api/intelligence/expiry-risk/evaluate',
  deadStock: '/api/intelligence/dead-stock-excess/evaluate',
  warehouse: '/api/intelligence/warehouse/evaluate',
  recommendations: '/api/intelligence/recommendations/evaluate',
  lifecycleIdentity: '/api/intelligence/lifecycle/identity',
  lifecycleClassify: '/api/intelligence/lifecycle/classify-update',
  lifecycleExpiration: '/api/intelligence/lifecycle/expiration/evaluate',
  lifecycleTransition: '/api/intelligence/lifecycle/transition/evaluate',
} as const;

export interface IntelligenceViewInitialStates {
  readonly persistedInsights?: PersistedState;
  readonly persistedRecommendations?: PersistedState;
  readonly evidenceValidate?: EvalState;
  readonly demandProfile?: EvalState;
  readonly demandForecast?: EvalState;
  readonly stockHealth?: EvalState;
  readonly expiryRisk?: EvalState;
  readonly deadStock?: EvalState;
  readonly warehouse?: EvalState;
  readonly recommendations?: EvalState;
  readonly lifecycleIdentity?: EvalState;
  readonly lifecycleClassify?: EvalState;
  readonly lifecycleExpiration?: EvalState;
  readonly lifecycleTransition?: EvalState;
}

export interface IntelligenceViewProps {
  contextKey?: string;
  initialTab?: IntelligenceTabId;
  initialLocale?: IntelligenceLocale;
  principal?: IntelligencePrincipalSummary | null;
  clientOptions?: IntelligenceClientOptions;
  /** Optional pre-populated states for deterministic SSR rendering and tests. */
  initialStates?: IntelligenceViewInitialStates;
}

export function IntelligenceView({
  contextKey = 'anonymous',
  initialTab = 'overview',
  initialLocale = 'en',
  principal = null,
  clientOptions,
  initialStates,
}: IntelligenceViewProps) {
  const [activeTab, setActiveTab] = useState<IntelligenceTabId>(initialTab);
  const [locale, setLocale] = useState<IntelligenceLocale>(initialLocale);
  const [checkingStore, setCheckingStore] = useState(false);

  const [persistedInsights, setPersistedInsights] = useState<PersistedState>(
    initialStates?.persistedInsights ?? createIdleIntelligenceState(EP.persistedInsights),
  );
  const [persistedRecommendations, setPersistedRecommendations] = useState<PersistedState>(
    initialStates?.persistedRecommendations ??
      createIdleIntelligenceState(EP.persistedRecommendations),
  );
  const [evidenceValidate, setEvidenceValidate] = useState<EvalState>(
    initialStates?.evidenceValidate ?? createIdleIntelligenceState(EP.evidenceValidate),
  );
  const [demandProfile, setDemandProfile] = useState<EvalState>(
    initialStates?.demandProfile ?? createIdleIntelligenceState(EP.demandProfile),
  );
  const [demandForecast, setDemandForecast] = useState<EvalState>(
    initialStates?.demandForecast ?? createIdleIntelligenceState(EP.demandForecast),
  );
  const [stockHealth, setStockHealth] = useState<EvalState>(
    initialStates?.stockHealth ?? createIdleIntelligenceState(EP.stockHealth),
  );
  const [expiryRisk, setExpiryRisk] = useState<EvalState>(
    initialStates?.expiryRisk ?? createIdleIntelligenceState(EP.expiryRisk),
  );
  const [deadStock, setDeadStock] = useState<EvalState>(
    initialStates?.deadStock ?? createIdleIntelligenceState(EP.deadStock),
  );
  const [warehouse, setWarehouse] = useState<EvalState>(
    initialStates?.warehouse ?? createIdleIntelligenceState(EP.warehouse),
  );
  const [recommendations, setRecommendations] = useState<EvalState>(
    initialStates?.recommendations ?? createIdleIntelligenceState(EP.recommendations),
  );
  const [lifecycleIdentity, setLifecycleIdentity] = useState<EvalState>(
    initialStates?.lifecycleIdentity ?? createIdleIntelligenceState(EP.lifecycleIdentity),
  );
  const [lifecycleClassify, setLifecycleClassify] = useState<EvalState>(
    initialStates?.lifecycleClassify ?? createIdleIntelligenceState(EP.lifecycleClassify),
  );
  const [lifecycleExpiration, setLifecycleExpiration] = useState<EvalState>(
    initialStates?.lifecycleExpiration ?? createIdleIntelligenceState(EP.lifecycleExpiration),
  );
  const [lifecycleTransition, setLifecycleTransition] = useState<EvalState>(
    initialStates?.lifecycleTransition ?? createIdleIntelligenceState(EP.lifecycleTransition),
  );

  const storeGuardRef = useRef<RequestGuard>(new RequestGuard());
  const evalGuardRef = useRef<RequestGuard>(new RequestGuard());
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const mountedContextRef = useRef<string>(contextKey);

  const labels = INTELLIGENCE_I18N[locale];
  const capabilities = useMemo(
    () => resolveIntelligenceUiCapabilities(principal),
    [principal],
  );

  const resetAllTenantState = useCallback(() => {
    setPersistedInsights(createIdleIntelligenceState(EP.persistedInsights));
    setPersistedRecommendations(createIdleIntelligenceState(EP.persistedRecommendations));
    setEvidenceValidate(createIdleIntelligenceState(EP.evidenceValidate));
    setDemandProfile(createIdleIntelligenceState(EP.demandProfile));
    setDemandForecast(createIdleIntelligenceState(EP.demandForecast));
    setStockHealth(createIdleIntelligenceState(EP.stockHealth));
    setExpiryRisk(createIdleIntelligenceState(EP.expiryRisk));
    setDeadStock(createIdleIntelligenceState(EP.deadStock));
    setWarehouse(createIdleIntelligenceState(EP.warehouse));
    setRecommendations(createIdleIntelligenceState(EP.recommendations));
    setLifecycleIdentity(createIdleIntelligenceState(EP.lifecycleIdentity));
    setLifecycleClassify(createIdleIntelligenceState(EP.lifecycleClassify));
    setLifecycleExpiration(createIdleIntelligenceState(EP.lifecycleExpiration));
    setLifecycleTransition(createIdleIntelligenceState(EP.lifecycleTransition));
  }, []);

  const fetchStoreStatus = useCallback(async () => {
    const token = storeGuardRef.current.begin();
    setCheckingStore(true);
    setPersistedInsights(createLoadingIntelligenceState(EP.persistedInsights));
    setPersistedRecommendations(createLoadingIntelligenceState(EP.persistedRecommendations));

    const opts: IntelligenceClientOptions = {
      ...clientOptions,
      signal: token.signal,
    };
    const query = { limit: DEFAULT_INTELLIGENCE_PAGE_LIMIT };

    async function runPersistedCheck(
      endpoint: string,
      fn: () => Promise<IntelligenceClientResponse<Record<string, unknown>>>,
      setter: (next: PersistedState) => void,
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
        if (!token.isCurrent() || isIntelligenceAbortedError(err)) return;
        setter(intelligenceStateFromError(endpoint, err));
      }
    }

    await Promise.all([
      runPersistedCheck(
        EP.persistedInsights,
        () => listInsights(query, opts),
        setPersistedInsights,
      ),
      runPersistedCheck(
        EP.persistedRecommendations,
        () => listRecommendations(query, opts),
        setPersistedRecommendations,
      ),
    ]);

    if (token.isCurrent()) {
      setCheckingStore(false);
    }
  }, [clientOptions]);

  useEffect(() => {
    const contextChanged = mountedContextRef.current !== contextKey;
    mountedContextRef.current = contextKey;

    if (contextChanged) {
      storeGuardRef.current.reset();
      evalGuardRef.current.reset();
      resetAllTenantState();
    }

    if (!initialStates) {
      void fetchStoreStatus();
    }

    return () => {
      storeGuardRef.current.reset();
      evalGuardRef.current.reset();
    };
  }, [contextKey, fetchStoreStatus, initialStates, resetAllTenantState]);

  const runEvaluation = useCallback(
    async (
      endpoint: string,
      setter: (next: EvalState) => void,
      fn: (opts: IntelligenceClientOptions) => Promise<IntelligenceClientResponse<IntelligenceEvaluationEnvelope>>,
    ) => {
      const token = evalGuardRef.current.begin();
      setter(createLoadingIntelligenceState(endpoint));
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
        if (!token.isCurrent() || isIntelligenceAbortedError(err)) return;
        setter(intelligenceStateFromError(endpoint, err));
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
            onClick={() => void fetchStoreStatus()}
            disabled={checkingStore}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 shrink-0 ${checkingStore ? 'animate-spin' : ''}`}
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
                id={`intel-tab-${tabId}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`intel-panel-${tabId}`}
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
        id={`intel-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`intel-tab-${activeTab}`}
        className="min-w-0"
      >
        {activeTab === 'overview' && (
          <IntelligenceOverviewPanel
            labels={labels}
            locale={locale}
            capabilities={capabilities}
            persistedInsights={persistedInsights}
            persistedRecommendations={persistedRecommendations}
            evaluationStates={{
              demand: demandProfile,
              stockHealth,
              expiryRisk,
              deadStock,
              warehouse,
              recommendations,
              lifecycle: lifecycleIdentity,
            }}
            onSelectTab={setActiveTab}
            onRetryStoreStatus={() => void fetchStoreStatus()}
          />
        )}

        {activeTab === 'demand' && (
          <IntelligenceDemandPanel
            labels={labels}
            capabilities={capabilities}
            evidenceState={evidenceValidate}
            profileState={demandProfile}
            forecastState={demandForecast}
            onRunEvidenceValidate={(payload) =>
              runEvaluation(EP.evidenceValidate, setEvidenceValidate, (opts) =>
                validateEvidenceApi(payload, opts),
              )
            }
            onRunProfile={(payload) =>
              runEvaluation(EP.demandProfile, setDemandProfile, (opts) =>
                evaluateDemandProfileApi(payload, opts),
              )
            }
            onRunForecast={(payload) =>
              runEvaluation(EP.demandForecast, setDemandForecast, (opts) =>
                evaluateDemandForecastApi(payload, opts),
              )
            }
          />
        )}

        {activeTab === 'stock-health' && (
          <IntelligenceStockHealthPanel
            labels={labels}
            capabilities={capabilities}
            state={stockHealth}
            onEvaluate={(payload) =>
              runEvaluation(EP.stockHealth, setStockHealth, (opts) =>
                evaluateStockHealthApi(payload, opts),
              )
            }
          />
        )}

        {activeTab === 'expiry-risk' && (
          <IntelligenceExpiryRiskPanel
            labels={labels}
            capabilities={capabilities}
            state={expiryRisk}
            onEvaluate={(payload) =>
              runEvaluation(EP.expiryRisk, setExpiryRisk, (opts) =>
                evaluateExpiryRiskApi(payload, opts),
              )
            }
          />
        )}

        {activeTab === 'dead-stock' && (
          <IntelligenceDeadStockPanel
            labels={labels}
            capabilities={capabilities}
            state={deadStock}
            onEvaluate={(payload) =>
              runEvaluation(EP.deadStock, setDeadStock, (opts) =>
                evaluateDeadStockExcessApi(payload, opts),
              )
            }
          />
        )}

        {activeTab === 'warehouses' && (
          <IntelligenceWarehousePanel
            labels={labels}
            capabilities={capabilities}
            state={warehouse}
            onEvaluate={(payload) =>
              runEvaluation(EP.warehouse, setWarehouse, (opts) =>
                evaluateWarehouseIntelligenceApi(payload, opts),
              )
            }
          />
        )}

        {activeTab === 'recommendations' && (
          <IntelligenceRecommendationsPanel
            labels={labels}
            capabilities={capabilities}
            persistedState={persistedRecommendations}
            evalState={recommendations}
            onEvaluate={(payload) =>
              runEvaluation(EP.recommendations, setRecommendations, (opts) =>
                evaluateRecommendationsApi(payload, opts),
              )
            }
            onRetryPersisted={() => void fetchStoreStatus()}
          />
        )}

        {activeTab === 'lifecycle' && (
          <IntelligenceLifecyclePanel
            labels={labels}
            capabilities={capabilities}
            persistedInsights={persistedInsights}
            identityState={lifecycleIdentity}
            classifyState={lifecycleClassify}
            expirationState={lifecycleExpiration}
            transitionState={lifecycleTransition}
            onRetryPersisted={() => void fetchStoreStatus()}
            onDeriveIdentity={(payload) =>
              runEvaluation(EP.lifecycleIdentity, setLifecycleIdentity, (opts) =>
                deriveInsightIdentityApi(payload, opts),
              )
            }
            onClassifyUpdate={(payload) =>
              runEvaluation(EP.lifecycleClassify, setLifecycleClassify, (opts) =>
                classifyInsightUpdateApi(payload, opts),
              )
            }
            onEvaluateExpiration={(payload) =>
              runEvaluation(EP.lifecycleExpiration, setLifecycleExpiration, (opts) =>
                evaluateInsightExpirationApi(payload, opts),
              )
            }
            onEvaluateTransition={(payload) =>
              runEvaluation(EP.lifecycleTransition, setLifecycleTransition, (opts) =>
                evaluateInsightTransitionApi(payload, opts),
              )
            }
          />
        )}
      </section>
    </div>
  );
}
