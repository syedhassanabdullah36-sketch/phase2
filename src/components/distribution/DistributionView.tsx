/**
 * Top-level P3.7.11 Distribution Operations Management Workspace.
 *
 * Consumes ONLY verified `/api/distribution` routes via `distributionClient.ts`.
 * - Fires one bounded parallel read-only check per `contextKey` / manual refresh
 *   (zero polling or retry loops).
 * - Purges tenant-scoped state immediately when `contextKey` changes.
 * - Supports English (LTR) and Urdu (RTL) directionality cleanly inside the
 *   workspace shell without touching the top global header contract.
 * - Exposes zero mutation/posting/approval/quarantine-release controls.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Languages, RefreshCw } from 'lucide-react';
import {
  RequestGuard,
  createIdleResourceState,
  createLoadingResourceState,
  getDiagnosticsDomain,
  isDistributionAbortedError,
  listInTransitCustody,
  listReceivingExceptions,
  listTransferPlans,
  resourceStateFromError,
  type DistributionClientOptions,
  type DistributionResourceState,
  type GenericAdvisoryResult,
  type PagedOperationalEnvelope,
} from '../../services/distributionClient.ts';
import {
  DEFAULT_DISTRIBUTION_FILTERS,
  DISTRIBUTION_I18N,
  buildDistributionKpis,
  buildOperationalAlerts,
  resolveDistributionUiCapabilities,
  type DistributionFilterCriteria,
  type DistributionLocale,
  type DistributionPrincipalSummary,
  type DistributionTabId,
  type OperationalAlert,
} from './distributionModel.ts';
import {
  DistributionExceptionsPanel,
  DistributionOverviewPanel,
  DistributionWarehousesPanel,
} from './DistributionOverviewPanels.tsx';
import {
  DistributionReplenishmentPanel,
  DistributionTransfersPanel,
  DistributionVanLoadsPanel,
} from './DistributionPlanningPanels.tsx';
import {
  DistributionReceivingPanel,
  DistributionVehiclesPanel,
} from './DistributionCustodyPanels.tsx';
import { DistributionBlockedMutationsNotice } from './distributionUiHelpers.tsx';

type EnvelopeState = DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;

const TAB_ORDER: readonly DistributionTabId[] = [
  'overview',
  'warehouses',
  'replenishment',
  'transfers',
  'receiving',
  'van-loads',
  'vehicles',
  'exceptions',
];

const EP = {
  transferPlans: '/api/distribution/planning/transfers',
  inTransit: '/api/distribution/custody/in-transit',
  receivingExceptions: '/api/distribution/receiving/exceptions',
  availability: '/api/distribution/diagnostics/availability',
  vanLoads: '/api/distribution/diagnostics/van-loads',
  vehicles: '/api/distribution/diagnostics/vehicles',
  exceptions: '/api/distribution/diagnostics/exceptions',
} as const;

export interface DistributionViewProps {
  contextKey?: string;
  initialTab?: DistributionTabId;
  initialLocale?: DistributionLocale;
  principal?: DistributionPrincipalSummary | null;
  clientOptions?: DistributionClientOptions;
  /** Optional pre-loaded advisory snapshots (used in tests or after session checks). */
  initialAdvisory?: {
    readonly replenishment?: GenericAdvisoryResult | null;
    readonly vanLoad?: GenericAdvisoryResult | null;
    readonly receivingReconciliation?: GenericAdvisoryResult | null;
    readonly vehicleReconciliation?: GenericAdvisoryResult | null;
    readonly offlineRevalidation?: GenericAdvisoryResult | null;
    readonly extraAlerts?: readonly Omit<OperationalAlert, 'id' | 'dismissible'>[];
  };
  /** Optional initial read states for deterministic SSR rendering/tests. */
  initialResourceStates?: Partial<{
    readonly transferPlans: EnvelopeState;
    readonly inTransit: EnvelopeState;
    readonly receivingExceptions: EnvelopeState;
    readonly availabilityDiagnostics: EnvelopeState;
    readonly vanLoadDiagnostics: EnvelopeState;
    readonly vehicleDiagnostics: EnvelopeState;
    readonly exceptionsDiagnostics: EnvelopeState;
  }>;
}

export function DistributionView({
  contextKey = 'anonymous',
  initialTab = 'overview',
  initialLocale = 'en',
  principal = null,
  clientOptions,
  initialAdvisory,
  initialResourceStates,
}: DistributionViewProps) {
  const [activeTab, setActiveTab] = useState<DistributionTabId>(initialTab);
  const [locale, setLocale] = useState<DistributionLocale>(initialLocale);
  const [filters, setFilters] = useState<DistributionFilterCriteria>(DEFAULT_DISTRIBUTION_FILTERS);
  const [loading, setLoading] = useState(false);

  const [transferPlans, setTransferPlans] = useState<EnvelopeState>(
    initialResourceStates?.transferPlans ?? createIdleResourceState(EP.transferPlans),
  );
  const [inTransit, setInTransit] = useState<EnvelopeState>(
    initialResourceStates?.inTransit ?? createIdleResourceState(EP.inTransit),
  );
  const [receivingExceptions, setReceivingExceptions] = useState<EnvelopeState>(
    initialResourceStates?.receivingExceptions ?? createIdleResourceState(EP.receivingExceptions),
  );
  const [availabilityDiagnostics, setAvailabilityDiagnostics] = useState<EnvelopeState>(
    initialResourceStates?.availabilityDiagnostics ?? createIdleResourceState(EP.availability),
  );
  const [vanLoadDiagnostics, setVanLoadDiagnostics] = useState<EnvelopeState>(
    initialResourceStates?.vanLoadDiagnostics ?? createIdleResourceState(EP.vanLoads),
  );
  const [vehicleDiagnostics, setVehicleDiagnostics] = useState<EnvelopeState>(
    initialResourceStates?.vehicleDiagnostics ?? createIdleResourceState(EP.vehicles),
  );
  const [exceptionsDiagnostics, setExceptionsDiagnostics] = useState<EnvelopeState>(
    initialResourceStates?.exceptionsDiagnostics ?? createIdleResourceState(EP.exceptions),
  );

  const guardRef = useRef<RequestGuard>(new RequestGuard());
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const labels = DISTRIBUTION_I18N[locale];
  const capabilities = useMemo(
    () => resolveDistributionUiCapabilities(principal),
    [principal],
  );

  const fetchAllReadStatus = useCallback(async () => {
    const token = guardRef.current.begin();
    setLoading(true);
    setTransferPlans(createLoadingResourceState(EP.transferPlans));
    setInTransit(createLoadingResourceState(EP.inTransit));
    setReceivingExceptions(createLoadingResourceState(EP.receivingExceptions));
    setAvailabilityDiagnostics(createLoadingResourceState(EP.availability));
    setVanLoadDiagnostics(createLoadingResourceState(EP.vanLoads));
    setVehicleDiagnostics(createLoadingResourceState(EP.vehicles));
    setExceptionsDiagnostics(createLoadingResourceState(EP.exceptions));

    const opts: DistributionClientOptions = {
      ...clientOptions,
      signal: token.signal,
    };
    const query = { limit: Math.max(1, Math.min(100, filters.pageSize)) };

    async function runOne(
      endpoint: string,
      fn: () => Promise<{ data: PagedOperationalEnvelope<Record<string, unknown>>; requestId?: string; fetchedAt: string }>,
      setter: (next: EnvelopeState) => void,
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
        if (!token.isCurrent() || isDistributionAbortedError(err)) return;
        setter(resourceStateFromError(endpoint, err));
      }
    }

    await Promise.all([
      runOne(EP.transferPlans, () => listTransferPlans(query, opts), setTransferPlans),
      runOne(EP.inTransit, () => listInTransitCustody(query, opts), setInTransit),
      runOne(EP.receivingExceptions, () => listReceivingExceptions(query, opts), setReceivingExceptions),
      runOne(EP.availability, () => getDiagnosticsDomain('availability', query, opts), setAvailabilityDiagnostics),
      runOne(EP.vanLoads, () => getDiagnosticsDomain('van-loads', query, opts), setVanLoadDiagnostics),
      runOne(EP.vehicles, () => getDiagnosticsDomain('vehicles', query, opts), setVehicleDiagnostics),
      runOne(EP.exceptions, () => getDiagnosticsDomain('exceptions', query, opts), setExceptionsDiagnostics),
    ]);

    if (token.isCurrent()) {
      setLoading(false);
    }
  }, [clientOptions, filters.pageSize]);

  useEffect(() => {
    guardRef.current.reset();
    if (initialResourceStates) return;
    void fetchAllReadStatus();
    return () => {
      guardRef.current.reset();
    };
    // Only re-run when contextKey changes (no accidental request loop on filter keystrokes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey]);

  const allResources = useMemo(
    () => [
      transferPlans,
      inTransit,
      receivingExceptions,
      availabilityDiagnostics,
      vanLoadDiagnostics,
      vehicleDiagnostics,
      exceptionsDiagnostics,
    ],
    [
      transferPlans,
      inTransit,
      receivingExceptions,
      availabilityDiagnostics,
      vanLoadDiagnostics,
      vehicleDiagnostics,
      exceptionsDiagnostics,
    ],
  );

  const kpis = useMemo(
    () =>
      buildDistributionKpis({
        transferPlans,
        inTransit,
        receivingExceptions,
        availabilityDiagnostics,
        vanLoadDiagnostics,
        vehicleDiagnostics,
        exceptionsDiagnostics,
        replenishmentAdvisory: initialAdvisory?.replenishment ?? null,
        vanLoadAdvisory: initialAdvisory?.vanLoad ?? null,
        receivingReconciliation: initialAdvisory?.receivingReconciliation ?? null,
        vehicleReconciliation: initialAdvisory?.vehicleReconciliation ?? null,
      }),
    [
      transferPlans,
      inTransit,
      receivingExceptions,
      availabilityDiagnostics,
      vanLoadDiagnostics,
      vehicleDiagnostics,
      exceptionsDiagnostics,
      initialAdvisory,
    ],
  );

  const alerts = useMemo(
    () =>
      buildOperationalAlerts({
        resources: allResources,
        extraAlerts: initialAdvisory?.extraAlerts,
      }),
    [allResources, initialAdvisory?.extraAlerts],
  );

  function handleTabKeyDown(e: React.KeyboardEvent, idx: number) {
    const forward = labels.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const backward = labels.dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    let nextIdx: number | null = null;
    if (e.key === forward) nextIdx = (idx + 1) % TAB_ORDER.length;
    if (e.key === backward) nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    if (e.key === 'Home') nextIdx = 0;
    if (e.key === 'End') nextIdx = TAB_ORDER.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setActiveTab(TAB_ORDER[nextIdx]);
      tabRefs.current[nextIdx]?.focus();
    }
  }

  return (
    <div dir={labels.dir} lang={locale} className="space-y-6">
      <header className="space-y-3 border-b border-slate-200 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <p className="text-xs font-medium text-slate-500">{labels.pageEyebrow}</p>
            <h1 className="text-2xl font-semibold text-slate-900 tracking-tight text-balance">
              {labels.pageTitle}
            </h1>
            <p className="text-sm text-slate-600 max-w-3xl">{labels.pageSubtitle}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setLocale((prev) => (prev === 'en' ? 'ur' : 'en'))}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap"
            >
              <Languages className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{labels.languageToggle}</span>
            </button>
            <button
              type="button"
              onClick={() => void fetchAllReadStatus()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{labels.refreshAll}</span>
            </button>
          </div>
        </div>
      </header>

      <div
        role="tablist"
        aria-label="Distribution management sections"
        className="flex flex-wrap gap-1 border-b border-slate-200 overflow-x-auto"
      >
        {TAB_ORDER.map((tabId, idx) => {
          const selected = activeTab === tabId;
          return (
            <button
              key={tabId}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`distribution-tab-${tabId}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`distribution-panel-${tabId}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tabId)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={`px-3.5 py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-inset whitespace-nowrap shrink-0 ${
                selected
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              {labels.tabs[tabId]}
            </button>
          );
        })}
      </div>

      <div
        id={`distribution-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`distribution-tab-${activeTab}`}
      >
        {activeTab === 'overview' && (
          <DistributionOverviewPanel
            kpis={kpis}
            resources={allResources}
            alerts={alerts}
            labels={labels}
            loading={loading}
            capabilities={capabilities}
            onNavigateTab={setActiveTab}
            onRetry={() => void fetchAllReadStatus()}
          />
        )}

        {activeTab === 'warehouses' && (
          <DistributionWarehousesPanel
            availabilityState={availabilityDiagnostics}
            labels={labels}
            onRetry={() => void fetchAllReadStatus()}
          />
        )}

        {activeTab === 'replenishment' && (
          <DistributionReplenishmentPanel
            labels={labels}
            advisoryResult={initialAdvisory?.replenishment ?? null}
            capabilities={capabilities}
          />
        )}

        {activeTab === 'transfers' && (
          <DistributionTransfersPanel
            labels={labels}
            transferPlansState={transferPlans}
            inTransitState={inTransit}
            capabilities={capabilities}
            clientOptions={clientOptions}
            onRetry={() => void fetchAllReadStatus()}
          />
        )}

        {activeTab === 'receiving' && (
          <DistributionReceivingPanel
            labels={labels}
            receivingExceptionsState={receivingExceptions}
            receivingReconciliation={initialAdvisory?.receivingReconciliation ?? null}
            onRetry={() => void fetchAllReadStatus()}
          />
        )}

        {activeTab === 'van-loads' && (
          <DistributionVanLoadsPanel
            labels={labels}
            vanLoadDiagnosticsState={vanLoadDiagnostics}
            advisoryResult={initialAdvisory?.vanLoad ?? null}
            onRetry={() => void fetchAllReadStatus()}
          />
        )}

        {activeTab === 'vehicles' && (
          <DistributionVehiclesPanel
            labels={labels}
            vehicleDiagnosticsState={vehicleDiagnostics}
            vehicleReconciliation={initialAdvisory?.vehicleReconciliation ?? null}
            offlineRevalidation={initialAdvisory?.offlineRevalidation ?? null}
            onRetry={() => void fetchAllReadStatus()}
          />
        )}

        {activeTab === 'exceptions' && (
          <DistributionExceptionsPanel
            alerts={alerts}
            filters={filters}
            onChangeFilters={setFilters}
            onResetFilters={() => setFilters(DEFAULT_DISTRIBUTION_FILTERS)}
            exceptionsState={exceptionsDiagnostics}
            onRetry={() => void fetchAllReadStatus()}
          />
        )}
      </div>

      <DistributionBlockedMutationsNotice labels={labels} />
    </div>
  );
}
