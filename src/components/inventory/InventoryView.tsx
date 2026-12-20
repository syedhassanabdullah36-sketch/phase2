/**
 * Top-level Inventory Core view (P3.3.6).
 *
 * Accessible 3-tab shell integrating:
 * - Balances & Reconciliation (read-only)
 * - Ledger & Reversals (immutable history + full reversal)
 * - Post Movements (receipt, issue, adjustment, policy-gated opening stock)
 *
 * Strictly excludes AvailabilityTransfer posting and projection repair UI.
 * Purges all tenant-scoped caches and resets auth/stale state whenever
 * `contextKey` changes. Fails closed on HTTP 401 and HTTP 403.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  InventoryApiError,
  TenantScopedCache,
  formatInventoryErrorMessage,
  type InventoryClientOptions,
  type InventoryMutationResult,
} from '../../services/inventoryClient.ts';
import { InventoryBalancesPanel } from './InventoryBalancesPanel.tsx';
import { InventoryBatchesPanel } from './InventoryBatchesPanel.tsx';
import { InventoryLedgerPanel } from './InventoryLedgerPanel.tsx';
import { InventoryPostingPanel } from './InventoryPostingPanel.tsx';
import {
  InventoryAuthRequiredBanner,
  InventoryForbiddenBanner,
  StaleDataBanner,
} from './inventoryUiHelpers.tsx';

export type InventoryTabId = 'balances' | 'batches' | 'ledger' | 'post';

const INVENTORY_TABS: ReadonlyArray<{ readonly id: InventoryTabId; readonly label: string }> = [
  { id: 'balances', label: 'Balances & Reconciliation' },
  { id: 'batches', label: 'Batches, FEFO & Expiry' },
  { id: 'ledger', label: 'Ledger & Reversals' },
  { id: 'post', label: 'Post Movements' },
];

export interface InventoryViewProps {
  /**
   * Caller-supplied tenant/auth scope token. Changing this key purges all
   * cached balances, drafts, error banners, and aborts in-flight requests.
   */
  contextKey?: string;
  initialTab?: InventoryTabId;
  initialProductId?: string;
  clientOptions?: InventoryClientOptions;
}

export function InventoryView({
  contextKey = 'anonymous',
  initialTab = 'balances',
  initialProductId = '',
  clientOptions,
}: InventoryViewProps) {
  const [activeTab, setActiveTab] = useState<InventoryTabId>(initialTab);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [authError, setAuthError] = useState<{ status: 401 | 403; message: string } | null>(null);
  const [staleReason, setStaleReason] = useState<string | null>(null);
  const [lastCommittedProductId, setLastCommittedProductId] = useState<string>(initialProductId);

  const cacheRef = useRef<TenantScopedCache<unknown>>(new TenantScopedCache<unknown>());
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Reset cache, auth banners, and stale state whenever tenant/auth context changes.
  useEffect(() => {
    cacheRef.current.setContext(contextKey);
    setAuthError(null);
    setStaleReason(null);
    setRefreshSignal(0);
    setLastCommittedProductId(initialProductId);
  }, [contextKey, initialProductId]);

  const handleAuthFailure = useCallback((err: InventoryApiError) => {
    if (err.statusCode === 401) {
      setAuthError({ status: 401, message: formatInventoryErrorMessage(err) });
      return;
    }
    if (err.statusCode === 403) {
      setAuthError({ status: 403, message: formatInventoryErrorMessage(err) });
    }
  }, []);

  const handleMutationCommitted = useCallback((result: InventoryMutationResult) => {
    cacheRef.current.clear();
    const firstProduct = result.movements[0]?.productId;
    if (firstProduct) {
      setLastCommittedProductId(firstProduct);
    }
    const syncWarnings: string[] = [];
    if (result.projectionSync.status === 'failed') {
      syncWarnings.push(
        `product balance projection sync failed (${result.transaction.id})`,
      );
    } else if (result.projectionSync.status === 'not_configured') {
      syncWarnings.push(
        'product balance projection service is not configured on this server',
      );
    }

    if (result.batchProjectionSync?.status === 'failed') {
      syncWarnings.push(
        `batch balance projection sync failed (${result.transaction.id})`,
      );
    } else if (result.batchProjectionSync?.status === 'not_configured') {
      syncWarnings.push(
        'batch balance projection service is not configured on this server',
      );
    }

    if (syncWarnings.length > 0) {
      setStaleReason(
        `Ledger committed (NOT rolled back), but ${syncWarnings.join('; ')}. Refresh reconciliation to verify current totals.`,
      );
    } else {
      setStaleReason(null);
    }
    setRefreshSignal((n) => n + 1);
  }, []);

  const handleManualRefresh = useCallback(() => {
    cacheRef.current.clear();
    setAuthError(null);
    setStaleReason(null);
    setRefreshSignal((n) => n + 1);
  }, []);

  function handleTabKeyDown(e: React.KeyboardEvent, index: number) {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % INVENTORY_TABS.length;
    if (e.key === 'ArrowLeft') nextIndex = (index - 1 + INVENTORY_TABS.length) % INVENTORY_TABS.length;
    if (e.key === 'Home') nextIndex = 0;
    if (e.key === 'End') nextIndex = INVENTORY_TABS.length - 1;
    if (nextIndex !== null) {
      e.preventDefault();
      const target = INVENTORY_TABS[nextIndex];
      setActiveTab(target.id);
      tabRefs.current[nextIndex]?.focus();
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1.5 border-b border-slate-200 pb-4">
        <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">
          Core Distribution · Phase 3.3 / 3.4
        </p>
        <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">Inventory Core</h1>
        <p className="text-sm text-slate-600 max-w-3xl">
          Immutable stock ledger, deterministic balance &amp; batch projections, read-only FEFO
          planning &amp; expiry intelligence, full transaction reversals, and reconciliation.
          Non-production in-memory backend adapters remain active until PostgreSQL persistence is
          provisioned; production authentication middleware is not yet wired.
        </p>
      </header>

      {authError?.status === 401 && (
        <InventoryAuthRequiredBanner message={authError.message} onRetry={handleManualRefresh} />
      )}

      {authError?.status === 403 && (
        <InventoryForbiddenBanner message={authError.message} onRetry={handleManualRefresh} />
      )}

      {staleReason && (
        <StaleDataBanner reason={staleReason} onRefresh={handleManualRefresh} />
      )}

      <div
        role="tablist"
        aria-label="Inventory Core sections"
        className="flex flex-wrap gap-1 border-b border-slate-200"
      >
        {INVENTORY_TABS.map((tab, idx) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`inventory-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`inventory-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-inset whitespace-nowrap ${
                selected
                  ? 'border-slate-900 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div
        id={`inventory-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`inventory-tab-${activeTab}`}
      >
        {activeTab === 'balances' && (
          <InventoryBalancesPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            refreshSignal={refreshSignal}
            initialProductId={lastCommittedProductId}
            cache={cacheRef.current}
            onAuthFailure={handleAuthFailure}
            onRefreshRequested={handleManualRefresh}
          />
        )}
        {activeTab === 'batches' && (
          <InventoryBatchesPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            refreshSignal={refreshSignal}
            initialProductId={lastCommittedProductId}
            cache={cacheRef.current}
            onAuthFailure={handleAuthFailure}
            onRefreshRequested={handleManualRefresh}
          />
        )}
        {activeTab === 'ledger' && (
          <InventoryLedgerPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            refreshSignal={refreshSignal}
            onAuthFailure={handleAuthFailure}
            onMutationCommitted={handleMutationCommitted}
          />
        )}
        {activeTab === 'post' && (
          <InventoryPostingPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            onAuthFailure={handleAuthFailure}
            onMutationCommitted={handleMutationCommitted}
          />
        )}
      </div>
    </div>
  );
}
