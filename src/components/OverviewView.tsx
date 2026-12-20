import { RefreshCw } from 'lucide-react';
import type { FoundationOverviewResponse, HealthCheckResponse } from '../shared/index.ts';

interface OverviewViewProps {
  health: HealthCheckResponse | null;
  foundation: FoundationOverviewResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSelectDomain: (domainId: string) => void;
}

export function OverviewView({
  health,
  foundation,
  loading,
  error,
  onRetry,
  onSelectDomain,
}: OverviewViewProps) {
  if (error) {
    return (
      <div className="border border-red-200 bg-red-50/60 rounded-lg p-6">
        <h2 className="text-base font-semibold text-red-900">Unable to load foundation status</h2>
        <p className="mt-1 text-sm text-red-800">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          Retry Request
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 [text-wrap:balance]">
          Modular-monolith foundation for Phase 2
        </h1>
        <p className="text-sm leading-relaxed text-slate-600 max-w-2xl">
          Integration-ready TypeScript, Vite, and Express baseline defining five bounded domains,
          deterministic BigInt paisa and scaled-quantity arithmetic, and dual-database Drizzle
          configuration skeletons. No Phase 1 tables or business logic are duplicated here.
        </p>
      </section>

      <section className="border border-slate-200 bg-white rounded-lg overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">Monetary Precision</p>
            <p className="mt-2 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {loading && !health ? '—' : 'BigInt · paisa'}
            </p>
            <p className="mt-1 text-xs text-slate-500">1.00 unit = 100n integer minor units</p>
          </div>
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">Quantity Scale</p>
            <p className="mt-2 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {loading && !health ? '—' : String(health?.precision.quantityScale ?? 1000)}
            </p>
            <p className="mt-1 text-xs text-slate-500">Fixed-point 3 decimal places</p>
          </div>
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">Bounded Domains</p>
            <p className="mt-2 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {loading && !foundation ? '—' : String(foundation?.domains.length ?? 5)}
            </p>
            <p className="mt-1 text-xs text-slate-500">Explicit route and event ownership</p>
          </div>
          <div className="p-5">
            <p className="text-xs font-medium text-slate-500">AI Authority Policy</p>
            <p className="mt-2 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {loading && !health ? '—' : (health?.aiAuthorityMode ?? 'advisory_only')}
            </p>
            <p className="mt-1 text-xs text-slate-500">Human approval required for writes</p>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-base font-semibold text-slate-900">Phase 2 domain boundaries</h2>
          <span className="text-xs text-slate-500">Select a row to inspect ownership rules</span>
        </div>

        <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4 whitespace-nowrap">Domain</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Route Prefix</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Offline Posture</th>
                <th className="py-2.5 px-4 whitespace-nowrap">AI Authority</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {loading && !foundation
                ? Array.from({ length: 5 }).map((_, idx) => (
                    <tr key={idx}>
                      <td className="py-3 px-4">
                        <div className="h-4 w-44 bg-slate-100 rounded" />
                      </td>
                      <td className="py-3 px-4">
                        <div className="h-4 w-40 bg-slate-100 rounded" />
                      </td>
                      <td className="py-3 px-4">
                        <div className="h-4 w-28 bg-slate-100 rounded" />
                      </td>
                      <td className="py-3 px-4">
                        <div className="h-4 w-24 bg-slate-100 rounded" />
                      </td>
                    </tr>
                  ))
                : foundation?.domains.map((domain) => (
                    <tr
                      key={domain.id}
                      onClick={() => onSelectDomain(domain.id)}
                      className="hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">
                          {domain.order}. {domain.name}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">{domain.ownerRole}</div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                        {domain.routePrefix}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {formatSyncPosture(domain.offlineSyncSupport)}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {domain.aiGovernance.level === 'advisory_only'
                          ? 'Advisory only'
                          : 'None (deterministic)'}
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Dual-database configuration status</h2>
        <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4 whitespace-nowrap">Engine & Role</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Config Path</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Connection Status</th>
                <th className="py-2.5 px-4">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {health?.databases.map((db) => (
                <tr key={db.engine}>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <div className="font-medium text-slate-900 capitalize">{db.engine}</div>
                    <div className="text-xs text-slate-500 capitalize">{db.role}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                    {db.drizzleConfigPath}
                  </td>
                  <td className="py-3 px-4 text-xs font-medium text-amber-800 whitespace-nowrap">
                    Not connected (unverified)
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600">{db.note}</td>
                </tr>
              ))}
              {!health && !loading && (
                <tr>
                  <td colSpan={4} className="py-4 px-4 text-sm text-slate-500">
                    Database status unavailable.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function formatSyncPosture(value: 'queued_idempotent' | 'read_cache_only' | 'authoritative_only'): string {
  switch (value) {
    case 'queued_idempotent':
      return 'Queued idempotent sync';
    case 'read_cache_only':
      return 'Read cache only';
    case 'authoritative_only':
      return 'Authoritative only';
  }
}
