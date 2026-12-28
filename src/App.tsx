/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import {
  Boxes,
  Calculator,
  FileCode2,
  GitBranch,
  LayoutGrid,
  LineChart,
  Menu,
  Package,
  Receipt,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Truck,
  Warehouse,
  X,
} from 'lucide-react';
import {
  DomainId,
  type ApiResponse,
  type FoundationOverviewResponse,
  type HealthCheckResponse,
} from './shared/index.ts';
import { OverviewView } from './components/OverviewView.tsx';
import { DomainsView } from './components/DomainsView.tsx';
import { PrecisionMathView } from './components/PrecisionMathView.tsx';
import { ContractsView } from './components/ContractsView.tsx';
import { CompatibilityView } from './components/CompatibilityView.tsx';
import { CatalogueView } from './components/catalogue/CatalogueView.tsx';
import { InventoryView } from './components/inventory/InventoryView.tsx';
import { WarehousesView } from './components/warehouses/WarehousesView.tsx';
import { DistributionView } from './components/distribution/DistributionView.tsx';
import { IntelligenceView } from './components/intelligence/IntelligenceView.tsx';
import { CostIntelligenceView } from './components/cost-intelligence/CostIntelligenceView.tsx';
import { SalesCommandCentreView } from './components/sales-command-centre/SalesCommandCentreView.tsx';

type NavSection =
  | 'overview'
  | 'catalogue'
  | 'inventory'
  | 'warehouses'
  | 'distribution'
  | 'intelligence'
  | 'cost-intelligence'
  | 'sales-command-centre'
  | 'domains'
  | 'precision'
  | 'contracts'
  | 'compatibility';

const NAV_ITEMS: readonly {
  readonly id: NavSection;
  readonly label: string;
  readonly icon: typeof LayoutGrid;
}[] = [
  { id: 'overview', label: 'Overview', icon: LayoutGrid },
  { id: 'catalogue', label: 'Catalogue', icon: Package },
  { id: 'inventory', label: 'Inventory', icon: Boxes },
  { id: 'warehouses', label: 'Warehouses', icon: Warehouse },
  { id: 'distribution', label: 'Distribution', icon: Truck },
  { id: 'intelligence', label: 'Intelligence', icon: LineChart },
  { id: 'cost-intelligence', label: 'Cost Intelligence', icon: Receipt },
  { id: 'sales-command-centre', label: 'Sales Centre', icon: TrendingUp },
  { id: 'domains', label: 'Domains', icon: GitBranch },
  { id: 'precision', label: 'Precision Math', icon: Calculator },
  { id: 'contracts', label: 'API & Events', icon: FileCode2 },
  { id: 'compatibility', label: 'Compatibility', icon: ShieldCheck },
];

export default function App() {
  const [section, setSection] = useState<NavSection>('overview');
  const [selectedDomainId, setSelectedDomainId] = useState<string>(DomainId.CoreDistribution);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [health, setHealth] = useState<HealthCheckResponse | null>(null);
  const [foundation, setFoundation] = useState<FoundationOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchFoundationState = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [healthRes, foundationRes] = await Promise.all([
        fetch('/api/health'),
        fetch('/api/v1/foundation'),
      ]);

      if (!healthRes.ok || !foundationRes.ok) {
        throw new Error(
          `Backend responded with HTTP ${healthRes.status} / ${foundationRes.status}.`,
        );
      }

      const healthJson = (await healthRes.json()) as ApiResponse<HealthCheckResponse>;
      const foundationJson = (await foundationRes.json()) as ApiResponse<FoundationOverviewResponse>;

      if (!healthJson.ok || !foundationJson.ok) {
        throw new Error('Backend returned an unexpected error envelope.');
      }

      setHealth(healthJson.data);
      setFoundation(foundationJson.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to reach the Express foundation API endpoints.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchFoundationState();
  }, [fetchFoundationState]);

  const activeNavLabel = NAV_ITEMS.find((item) => item.id === section)?.label ?? 'Overview';

  function handleSelectSection(next: NavSection) {
    setSection(next);
    setMobileMenuOpen(false);
  }

  function handleSelectDomainFromOverview(domainId: string) {
    setSelectedDomainId(domainId);
    setSection('domains');
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-60 shrink-0 bg-white border-r border-slate-200">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            DISTROVA
          </span>
        </div>
        <nav aria-label="Foundation navigation" className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectSection(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="px-5 py-4 border-t border-slate-200 text-xs text-slate-500">
          Phase 2 · P1 Foundation
        </div>
      </aside>

      {/* Mobile navigation overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/30"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-64 max-w-[80vw] bg-white border-r border-slate-200 flex flex-col">
            <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-base font-bold tracking-tight text-slate-900">DISTROVA</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 text-slate-600 hover:text-slate-900 rounded-md cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav aria-label="Mobile navigation" className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelectSection(item.id)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded-md cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 whitespace-nowrap">Phase 2 Foundation</span>
              <span className="text-slate-300" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-slate-900 whitespace-nowrap">{activeNavLabel}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void fetchFoundationState()}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Health</span>
          </button>
        </header>

        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {section === 'overview' && (
            <OverviewView
              health={health}
              foundation={foundation}
              loading={loading}
              error={error}
              onRetry={() => void fetchFoundationState()}
              onSelectDomain={handleSelectDomainFromOverview}
            />
          )}

          {section === 'catalogue' && <CatalogueView />}

          {section === 'inventory' && <InventoryView />}

          {section === 'warehouses' && <WarehousesView />}

          {section === 'distribution' && <DistributionView />}

          {section === 'intelligence' && <IntelligenceView />}

          {section === 'cost-intelligence' && <CostIntelligenceView />}

          {section === 'sales-command-centre' && <SalesCommandCentreView />}

          {section === 'domains' && (
            <DomainsView
              domains={foundation?.domains ?? []}
              selectedDomainId={selectedDomainId}
              onSelectDomain={setSelectedDomainId}
            />
          )}

          {section === 'precision' && <PrecisionMathView />}

          {section === 'contracts' && <ContractsView />}

          {section === 'compatibility' && (
            <CompatibilityView
              rules={foundation?.rules ?? []}
              pendingReconciliations={foundation?.pendingReconciliations ?? []}
              dependencies={foundation?.dependencies ?? []}
              uninstalledDatabasePackages={foundation?.uninstalledDatabasePackages ?? []}
              loading={loading}
            />
          )}
        </main>
      </div>
    </div>
  );
}
