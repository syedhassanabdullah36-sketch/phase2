/**
 * Top-level Warehouse Management View (P3.6.8).
 *
 * Accessible 3-tab shell consuming the existing P3.6.7 `/api/warehouses` API:
 * - Registry (list, details lookup, create)
 * - Inventory Overview (read-only warehouse-scoped projections)
 * - Planning Preview (read-only, non-persistent availability / FEFO / reservation plans)
 *
 * Security invariants:
 * - Fails closed on HTTP 401 and HTTP 403.
 * - Never sends client-selected tenant IDs or permission lists.
 * - Purges tenant-scoped state and resets selections whenever `contextKey` changes.
 * - Never exposes deactivation, reactivation, update, delete, posting, reservation
 *   mutation, inter-warehouse transfer, or van inventory controls.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WarehouseRecord } from '../../shared/index.ts';
import {
  RequestGuard,
  WarehouseApiError,
  formatWarehouseErrorMessage,
  isWarehouseAbortedError,
  listWarehouses,
  type WarehouseClientOptions,
} from '../../services/warehouseClient.ts';
import { WarehouseInventoryPanel } from './WarehouseInventoryPanel.tsx';
import { WarehousePlanningPanel, type PlanningMode } from './WarehousePlanningPanel.tsx';
import { WarehouseRegistryPanel } from './WarehouseRegistryPanel.tsx';
import {
  BlockedWarehouseOperationsNotice,
  WarehouseAuthRequiredBanner,
  WarehouseForbiddenBanner,
} from './warehouseUiHelpers.tsx';

export type WarehouseTabId = 'registry' | 'inventory' | 'planning';

const WAREHOUSE_TABS: ReadonlyArray<{ readonly id: WarehouseTabId; readonly label: string }> = [
  { id: 'registry', label: 'Registry' },
  { id: 'inventory', label: 'Inventory Overview' },
  { id: 'planning', label: 'Planning Preview' },
];

export interface WarehousesViewProps {
  /**
   * Caller-supplied tenant/auth scope token. Changing this key purges loaded
   * warehouse lists, selections, and auth error state and cancels in-flight requests.
   */
  contextKey?: string;
  initialTab?: WarehouseTabId;
  initialSelectedWarehouseId?: string;
  initialPlanningMode?: PlanningMode;
  clientOptions?: WarehouseClientOptions;
}

export function WarehousesView({
  contextKey = 'anonymous',
  initialTab = 'registry',
  initialSelectedWarehouseId = '',
  initialPlanningMode = 'availability',
  clientOptions,
}: WarehousesViewProps) {
  const [activeTab, setActiveTab] = useState<WarehouseTabId>(initialTab);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>(initialSelectedWarehouseId);
  const [warehouses, setWarehouses] = useState<readonly WarehouseRecord[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<WarehouseApiError | null>(null);
  const [authError, setAuthError] = useState<{
    status: 401 | 403;
    message: string;
    warehouseCode?: string;
  } | null>(null);

  const listGuardRef = useRef<RequestGuard>(new RequestGuard());
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleAuthFailure = useCallback((err: WarehouseApiError) => {
    if (err.statusCode === 401) {
      setAuthError({ status: 401, message: formatWarehouseErrorMessage(err) });
      return;
    }
    if (err.statusCode === 403) {
      setAuthError({
        status: 403,
        message: formatWarehouseErrorMessage(err),
        warehouseCode: err.warehouseCode,
      });
    }
  }, []);

  const fetchWarehouses = useCallback(async () => {
    const token = listGuardRef.current.begin();
    setListLoading(true);
    setListError(null);
    setAuthError(null);

    try {
      const res = await listWarehouses({
        ...clientOptions,
        signal: token.signal,
      });
      if (!token.isCurrent()) return;
      setWarehouses(res.data.items);
    } catch (err) {
      if (!token.isCurrent() || isWarehouseAbortedError(err)) return;
      setWarehouses([]);
      if (err instanceof WarehouseApiError) {
        if (err.statusCode === 401 || err.statusCode === 403) {
          handleAuthFailure(err);
          setListError(err);
          return;
        }
        setListError(err);
        return;
      }
      setListError(
        new WarehouseApiError({
          message: formatWarehouseErrorMessage(err),
          statusCode: 0,
          apiCode: 'NETWORK_ERROR',
        }),
      );
    } finally {
      if (token.isCurrent()) {
        setListLoading(false);
      }
    }
  }, [clientOptions, handleAuthFailure]);

  // Reset state on contextKey switch and fetch authorized warehouse list on client mount.
  useEffect(() => {
    listGuardRef.current.reset();
    setWarehouses([]);
    setSelectedWarehouseId(initialSelectedWarehouseId);
    setListError(null);
    setAuthError(null);
    void fetchWarehouses();
  }, [contextKey, fetchWarehouses, initialSelectedWarehouseId]);

  useEffect(() => {
    const guard = listGuardRef.current;
    return () => guard.reset();
  }, []);

  const handleInspectInventory = useCallback((warehouseId: string) => {
    setSelectedWarehouseId(warehouseId);
    setActiveTab('inventory');
  }, []);

  const handlePreviewPlanning = useCallback((warehouseId: string) => {
    setSelectedWarehouseId(warehouseId);
    setActiveTab('planning');
  }, []);

  function handleTabKeyDown(e: React.KeyboardEvent, index: number) {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % WAREHOUSE_TABS.length;
    if (e.key === 'ArrowLeft')
      nextIndex = (index - 1 + WAREHOUSE_TABS.length) % WAREHOUSE_TABS.length;
    if (e.key === 'Home') nextIndex = 0;
    if (e.key === 'End') nextIndex = WAREHOUSE_TABS.length - 1;
    if (nextIndex !== null) {
      e.preventDefault();
      const target = WAREHOUSE_TABS[nextIndex];
      setActiveTab(target.id);
      tabRefs.current[nextIndex]?.focus();
    }
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1.5 border-b border-slate-200 pb-4">
        <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">
          Core Distribution · Phase 3.6
        </p>
        <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">Warehouses</h1>
        <p className="text-sm text-slate-600 max-w-3xl">
          Authorized warehouse registry, read-only warehouse-scoped stock projections, and
          non-persistent availability, FEFO, and reservation planning previews. Access fails closed
          without verified server-side authentication and warehouse permissions.
        </p>
      </header>

      {authError?.status === 401 && (
        <WarehouseAuthRequiredBanner
          message={authError.message}
          onRetry={() => void fetchWarehouses()}
        />
      )}

      {authError?.status === 403 && (
        <WarehouseForbiddenBanner
          message={authError.message}
          warehouseCode={authError.warehouseCode}
          onRetry={() => void fetchWarehouses()}
        />
      )}

      <div
        role="tablist"
        aria-label="Warehouse sections"
        className="flex flex-wrap gap-1 border-b border-slate-200"
      >
        {WAREHOUSE_TABS.map((tab, idx) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`warehouse-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`warehouse-panel-${tab.id}`}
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
        id={`warehouse-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`warehouse-tab-${activeTab}`}
      >
        {activeTab === 'registry' && (
          <WarehouseRegistryPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            warehouses={warehouses}
            listLoading={listLoading}
            listError={listError}
            selectedWarehouseId={selectedWarehouseId}
            onRefreshList={() => void fetchWarehouses()}
            onSelectWarehouse={setSelectedWarehouseId}
            onInspectInventory={handleInspectInventory}
            onPreviewPlanning={handlePreviewPlanning}
            onAuthFailure={handleAuthFailure}
          />
        )}

        {activeTab === 'inventory' && (
          <WarehouseInventoryPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            warehouses={warehouses}
            selectedWarehouseId={selectedWarehouseId}
            onSelectWarehouse={setSelectedWarehouseId}
            onAuthFailure={handleAuthFailure}
          />
        )}

        {activeTab === 'planning' && (
          <WarehousePlanningPanel
            contextKey={contextKey}
            clientOptions={clientOptions}
            warehouses={warehouses}
            selectedWarehouseId={selectedWarehouseId}
            initialMode={initialPlanningMode}
            onSelectWarehouse={setSelectedWarehouseId}
            onAuthFailure={handleAuthFailure}
          />
        )}
      </div>

      <BlockedWarehouseOperationsNotice />
    </div>
  );
}
