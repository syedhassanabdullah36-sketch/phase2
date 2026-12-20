import type { DomainManifest } from '../shared/index.ts';

interface DomainsViewProps {
  domains: readonly DomainManifest[];
  selectedDomainId: string;
  onSelectDomain: (id: string) => void;
}

export function DomainsView({ domains, selectedDomainId, onSelectDomain }: DomainsViewProps) {
  const active = domains.find((d) => d.id === selectedDomainId) ?? domains[0];

  if (!active) {
    return (
      <div className="border border-slate-200 bg-white rounded-lg p-6 text-sm text-slate-600">
        No domain manifests loaded.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Domain module boundaries
        </h1>
        <p className="text-sm text-slate-600 max-w-2xl">
          Each bounded domain has explicit ownership, route prefix, event namespace, RBAC scope
          prefix, offline synchronization posture, and AI authority classification.
        </p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <nav
          aria-label="Phase 2 domains"
          className="lg:col-span-4 border border-slate-200 bg-white rounded-lg divide-y divide-slate-200"
        >
          {domains.map((domain) => {
            const isSelected = domain.id === active.id;
            return (
              <button
                key={domain.id}
                type="button"
                onClick={() => onSelectDomain(domain.id)}
                className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                  isSelected ? 'bg-slate-900 text-white' : 'text-slate-900 hover:bg-slate-50'
                }`}
              >
                <div className="text-sm font-medium">
                  {domain.order}. {domain.name}
                </div>
                <div
                  className={`text-xs mt-1 font-mono ${
                    isSelected ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {domain.eventNamespace}
                </div>
              </button>
            );
          })}
        </nav>

        <article className="lg:col-span-8 border border-slate-200 bg-white rounded-lg p-6 space-y-6">
          <div className="space-y-2 border-b border-slate-200 pb-5">
            <div className="text-xs text-slate-500">
              Domain {active.order} · {active.ownerRole} · Boundary ready
            </div>
            <h2 className="text-xl font-semibold text-slate-900">{active.name}</h2>
            <p className="text-sm leading-relaxed text-slate-600">{active.summary}</p>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 text-sm">
            <div>
              <dt className="text-xs font-medium text-slate-500">REST route prefix</dt>
              <dd className="mt-1 font-mono text-xs text-slate-900">{active.routePrefix}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">Event namespace</dt>
              <dd className="mt-1 font-mono text-xs text-slate-900">{active.eventNamespace}.*</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">RBAC permission prefix</dt>
              <dd className="mt-1 font-mono text-xs text-slate-900">{active.rbacPrefix}*</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">Offline sync posture</dt>
              <dd className="mt-1 text-xs text-slate-900 font-mono">{active.offlineSyncSupport}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">AI authority level</dt>
              <dd className="mt-1 text-xs text-slate-900">
                {active.aiGovernance.level === 'advisory_only'
                  ? 'Advisory only (human confirmation required)'
                  : 'None (deterministic only)'}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">Unrestricted AI writes</dt>
              <dd className="mt-1 text-xs text-slate-900 font-medium">Prohibited by policy</dd>
            </div>
          </dl>

          <div className="border-t border-slate-200 pt-5 space-y-2">
            <h3 className="text-xs font-semibold text-slate-900">Boundary constraints</h3>
            <ul className="space-y-1.5 text-sm text-slate-600 list-disc pl-5">
              {active.boundaryNotes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        </article>
      </div>
    </div>
  );
}
