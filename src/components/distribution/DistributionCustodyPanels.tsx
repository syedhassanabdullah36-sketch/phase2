/**
 * P3.7.11 Operational Dashboards for Custody Domains:
 * - Receiving & Inspection (never implies inventory balances were updated)
 * - Vehicle Stock, Customer Returns, Unloading & Offline Revalidation
 *   (zero physical stock movement controls)
 */

import type {
  DistributionResourceState,
  GenericAdvisoryResult,
  PagedOperationalEnvelope,
} from '../../services/distributionClient.ts';
import { formatScaledInventoryQuantity } from '../../services/distributionClient.ts';
import type { DistributionLabels } from './distributionModel.ts';
import {
  DistributionEmptyState,
  DistributionLoadingSkeleton,
  DistributionStatusBanner,
} from './distributionUiHelpers.tsx';

function fmtQty(raw: unknown): string {
  if (typeof raw === 'string' && /^(0|[1-9][0-9]*)$/.test(raw)) {
    return formatScaledInventoryQuantity(raw);
  }
  return 'Unavailable';
}

export function DistributionReceivingPanel({
  labels,
  receivingExceptionsState,
  receivingReconciliation,
  onRetry,
}: {
  labels: DistributionLabels;
  receivingExceptionsState: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  receivingReconciliation: GenericAdvisoryResult | null;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-slate-900">
          Receiving &amp; Inspection Coordination
        </h2>
        <p className="text-xs text-slate-600 max-w-3xl">
          Tracks receiving proposals, expected versus observed quantities, inspection outcomes,
          accepted/rejected/quarantined allocations, and missing inspection evidence. Receiving
          coordination does NOT update inventory balances.
        </p>
      </div>

      {receivingReconciliation && (
        <section
          aria-label="Receiving reconciliation summary"
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Receiving Reconciliation Summary
            </h3>
            <span className="text-[11px] text-slate-500">
              Inventory Balances Updated: false
            </span>
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div>
              <dt className="text-slate-500">Expected Qty</dt>
              <dd className="font-mono text-slate-900 mt-0.5 tabular-nums" dir="ltr">
                {fmtQty(receivingReconciliation.expectedQty)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Observed Qty</dt>
              <dd className="font-mono text-slate-900 mt-0.5 tabular-nums" dir="ltr">
                {fmtQty(receivingReconciliation.observedQty)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Accepted / Rejected / Quarantined</dt>
              <dd className="font-mono text-slate-900 mt-0.5 tabular-nums" dir="ltr">
                {fmtQty(receivingReconciliation.acceptedQty)} / {fmtQty(receivingReconciliation.rejectedQty)} / {fmtQty(receivingReconciliation.quarantinedQty)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Discrepancies</dt>
              <dd className="font-mono text-amber-800 font-semibold mt-0.5 tabular-nums" dir="ltr">
                {Array.isArray(receivingReconciliation.discrepancies)
                  ? receivingReconciliation.discrepancies.length
                  : 'Unavailable'}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {receivingExceptionsState.status === 'loading' ? (
        <DistributionLoadingSkeleton rows={3} label={labels.loadingLabel} />
      ) : receivingExceptionsState.status === 'loaded' && receivingExceptionsState.data ? (
        receivingExceptionsState.data.items.length === 0 ? (
          <DistributionEmptyState
            title="No Open Receiving Exceptions"
            description="No receiving discrepancies or missing inspection evidence records were returned for this scope."
          />
        ) : (
          <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-medium">Exception Ref</th>
                  <th className="py-2.5 px-4 font-medium">Expected vs Observed</th>
                  <th className="py-2.5 px-4 font-medium">Accepted / Rejected / Quarantined</th>
                  <th className="py-2.5 px-4 font-medium">Evidence Status</th>
                </tr>
              </thead>
              <tbody>
                {receivingExceptionsState.data.items.map((item, idx) => (
                  <tr key={String(item.id ?? idx)} className="border-b border-slate-100 last:border-b-0">
                    <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">
                      {String(item.id ?? `exc-${idx}`)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] tabular-nums" dir="ltr">
                      {fmtQty(item.expectedQty)} / {fmtQty(item.observedQty)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] tabular-nums" dir="ltr">
                      {fmtQty(item.acceptedQty)} / {fmtQty(item.rejectedQty)} / {fmtQty(item.quarantinedQty)}
                    </td>
                    <td className="py-2.5 px-4">{String(item.inspectionStatus ?? 'Missing evidence')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <DistributionStatusBanner
          state={receivingExceptionsState}
          title="Receiving Exceptions Store Unavailable"
          onRetry={onRetry}
        />
      )}
    </div>
  );
}

export function DistributionVehiclesPanel({
  labels,
  vehicleDiagnosticsState,
  vehicleReconciliation,
  offlineRevalidation,
  onRetry,
}: {
  labels: DistributionLabels;
  vehicleDiagnosticsState: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  vehicleReconciliation: GenericAdvisoryResult | null;
  offlineRevalidation: GenericAdvisoryResult | null;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-slate-900">
          Vehicle Stock, Returns &amp; Offline Handover
        </h2>
        <p className="text-xs text-slate-600 max-w-3xl">
          Visibility into vehicle custody, handover status, customer returns proposals, unloading
          proposals, offline revalidation outcomes, and stock reconciliation discrepancies. Physical
          handover, unloading, and return postings remain permanently blocked (HTTP 403).
        </p>
      </div>

      {vehicleReconciliation && (
        <section
          aria-label="Vehicle stock conservation reconciliation"
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Vehicle Stock Conservation Check
            </h3>
            <span className="text-[11px] text-slate-500">
              Inventory Posted: false · Warehouse Posting Enabled: false
            </span>
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <dt className="text-slate-500">Conservation Status</dt>
              <dd className="text-slate-900 font-semibold mt-0.5">
                {vehicleReconciliation.allConserved === true
                  ? 'Conserved (advisory check)'
                  : vehicleReconciliation.allConserved === false
                    ? 'Discrepancy detected'
                    : 'Unverifiable'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Discrepancy Count</dt>
              <dd className="font-mono text-slate-900 mt-0.5 tabular-nums" dir="ltr">
                {Array.isArray(vehicleReconciliation.discrepancies)
                  ? vehicleReconciliation.discrepancies.length
                  : 'Unavailable'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Authority</dt>
              <dd className="text-slate-700 mt-0.5">P3.7.9 advisory reconciliation</dd>
            </div>
          </dl>
        </section>
      )}

      {offlineRevalidation && (
        <section
          aria-label="Offline operation revalidation outcome"
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-2 text-xs"
        >
          <h3 className="text-sm font-semibold text-slate-900">
            Latest Offline Revalidation Outcome
          </h3>
          <p className="text-slate-800">
            Outcome: <span className="font-mono" dir="ltr">{String(offlineRevalidation.outcome ?? 'unknown')}</span>
            <span aria-hidden="true"> · </span>
            <span>Provisional Offline: {String(Boolean(offlineRevalidation.isProvisionalOffline))}</span>
            <span aria-hidden="true"> · </span>
            <span>Overwrites Online Authority: false</span>
          </p>
        </section>
      )}

      {vehicleDiagnosticsState.status === 'loading' ? (
        <DistributionLoadingSkeleton rows={3} label={labels.loadingLabel} />
      ) : vehicleDiagnosticsState.status === 'loaded' && vehicleDiagnosticsState.data ? (
        vehicleDiagnosticsState.data.items.length === 0 ? (
          <DistributionEmptyState
            title="No Vehicle Custody Records"
            description="No active vehicle stock or return proposal records were returned for this scope."
          />
        ) : (
          <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-medium">Vehicle Ref</th>
                  <th className="py-2.5 px-4 font-medium">Custody Status</th>
                  <th className="py-2.5 px-4 font-medium">Handover / Returns</th>
                  <th className="py-2.5 px-4 font-medium">Discrepancy</th>
                </tr>
              </thead>
              <tbody>
                {vehicleDiagnosticsState.data.items.map((item, idx) => (
                  <tr key={String(item.vehicleRefId ?? idx)} className="border-b border-slate-100 last:border-b-0">
                    <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">
                      {String(item.vehicleRefId ?? `veh-${idx}`)}
                    </td>
                    <td className="py-2.5 px-4">{String(item.custodyStatus ?? '—')}</td>
                    <td className="py-2.5 px-4">{String(item.handoverStatus ?? '—')}</td>
                    <td className="py-2.5 px-4 font-mono text-[11px] tabular-nums" dir="ltr">
                      {fmtQty(item.discrepancyQty)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <DistributionStatusBanner
          state={vehicleDiagnosticsState}
          title="Vehicle Custody & Returns Store Unavailable"
          onRetry={onRetry}
        />
      )}
    </div>
  );
}
