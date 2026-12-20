import type { DependencyVersionEntry } from '../shared/index.ts';

interface CompatibilityViewProps {
  rules: readonly string[];
  pendingReconciliations: readonly string[];
  dependencies: readonly DependencyVersionEntry[];
  uninstalledDatabasePackages: readonly string[];
  loading: boolean;
}

export function CompatibilityView({
  rules,
  pendingReconciliations,
  dependencies,
  uninstalledDatabasePackages,
  loading,
}: CompatibilityViewProps) {
  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Compatibility and reconciliation notes
        </h1>
        <p className="text-sm text-slate-600 max-w-2xl">
          Existing dependency versions were preserved unchanged. Items below reflect live server
          inspection of <span className="font-mono text-xs text-slate-800">package.json</span> and{' '}
          <span className="font-mono text-xs text-slate-800">node_modules</span> rather than static
          estimates.
        </p>
      </header>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Pending reference reconciliations</h2>
        <div className="border border-slate-200 bg-white rounded-lg p-5">
          {pendingReconciliations.length === 0 ? (
            <p className="text-sm text-slate-500">
              {loading ? 'Loading reconciliation items…' : 'No reconciliation items reported.'}
            </p>
          ) : (
            <ul className="space-y-2 text-sm text-slate-700 list-disc pl-5">
              {pendingReconciliations.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Mandatory foundation rules</h2>
        <div className="border border-slate-200 bg-white rounded-lg p-5">
          {rules.length === 0 ? (
            <p className="text-sm text-slate-500">
              {loading ? 'Loading foundation rules…' : 'Foundation rules unavailable.'}
            </p>
          ) : (
            <ul className="space-y-2 text-sm text-slate-700 list-disc pl-5">
              {rules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            Workspace dependencies (live server report)
          </h2>
          <span className="text-xs text-slate-500">
            Declared ranges vs resolved installed versions
          </span>
        </div>

        <div className="border border-slate-200 bg-white rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4 whitespace-nowrap">Package</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Category</th>
                <th className="py-2.5 px-4 text-right whitespace-nowrap">Declared Range</th>
                <th className="py-2.5 px-4 text-right whitespace-nowrap">Installed Version</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {dependencies.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-4 px-4 text-sm text-slate-500">
                    {loading
                      ? 'Reading package metadata from server…'
                      : 'Package metadata unavailable.'}
                  </td>
                </tr>
              ) : (
                dependencies.map((pkg) => (
                  <tr key={`${pkg.group}-${pkg.name}`}>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-900 whitespace-nowrap">
                      {pkg.name}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600 capitalize whitespace-nowrap">
                      {pkg.group}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
                      {pkg.declaredRange}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-xs text-slate-900 whitespace-nowrap">
                      {pkg.installedVersion ?? 'Unverified / not installed'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {uninstalledDatabasePackages.length > 0 && (
          <div className="border border-slate-200 bg-white rounded-lg p-4 space-y-1.5">
            <h3 className="text-xs font-semibold text-slate-900">
              ORM and database drivers not installed
            </h3>
            <p className="text-xs leading-relaxed text-slate-600">
              Verified absent from <span className="font-mono">package.json</span> and{' '}
              <span className="font-mono">node_modules</span>:{' '}
              <span className="font-mono text-slate-800">
                {uninstalledDatabasePackages.join(', ')}
              </span>
              . None are installed until exact versions from the original DISTROVA repository are
              supplied.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
