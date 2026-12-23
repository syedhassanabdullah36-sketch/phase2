/**
 * P3.7.11 Operational Dashboards for Planning Domains:
 * - Intelligent Replenishment (advisory only)
 * - Warehouse Transfers & In-Transit Custody (zero execute/post actions)
 * - Demand-Aware Van-Load Planning (never reserves or commits stock)
 */

import { useState } from 'react';
import {
  formatDistributionErrorMessage,
  formatScaledInventoryQuantity,
  validatePlanFreshnessApi,
  type DistributionClientOptions,
  type DistributionResourceState,
  type GenericAdvisoryResult,
  type PagedOperationalEnvelope,
} from '../../services/distributionClient.ts';
import type {
  DistributionLabels,
  DistributionUiCapabilities,
} from './distributionModel.ts';
import {
  DistributionEmptyState,
  DistributionLoadingSkeleton,
  DistributionStatusBanner,
} from './distributionUiHelpers.tsx';

function formatSafeQty(raw: unknown): string {
  if (typeof raw === 'string' && /^(0|[1-9][0-9]*)$/.test(raw)) {
    return formatScaledInventoryQuantity(raw);
  }
  return 'Unavailable';
}

export function DistributionReplenishmentPanel({
  labels,
  advisoryResult,
  capabilities,
}: {
  labels: DistributionLabels;
  advisoryResult: GenericAdvisoryResult | null;
  capabilities: DistributionUiCapabilities;
}) {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <div className="text-xs text-amber-800 font-medium">{labels.advisoryBadge}</div>
        <h2 className="text-lg font-semibold text-slate-900">
          Intelligent Replenishment Recommendations
        </h2>
        <p className="text-xs text-slate-600 max-w-3xl">
          Displays advisory replenishment quantities, demand evidence, availability evidence,
          caller-supplied FEFO notes, shortage explanations, and recommendation freshness returned
          by <span className="font-mono" dir="ltr">POST /api/distribution/planning/replenishment</span>.
          Recommendations never post inventory or reserve stock.
        </p>
      </div>

      {!capabilities.isAuthenticated ? (
        <div role="alert" className="border border-amber-200 bg-amber-50 rounded-lg p-4 text-xs text-amber-950">
          Sign in through verified server-side authentication to inspect replenishment recommendations.
        </div>
      ) : !capabilities.canReadReplenishment && !capabilities.canEvaluateReplenishment ? (
        <div role="alert" className="border border-red-200 bg-red-50 rounded-lg p-4 text-xs text-red-900">
          Missing canonical replenishment planning permission (PLANNING_PERMISSIONS.READ_REPLENISHMENT /
          EVALUATE_REPLENISHMENT).
        </div>
      ) : null}

      {advisoryResult ? (
        <section
          aria-label="Replenishment recommendation details"
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Latest Advisory Evaluation · {String(advisoryResult.outcome ?? 'evaluated')}
            </h3>
            <span className="text-[11px] text-slate-500">
              Advisory Only · Inventory Posted: {String(Boolean(advisoryResult.isInventoryPosted))}
            </span>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div>
              <dt className="text-slate-500">Warehouse Ref</dt>
              <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                {String(advisoryResult.warehouseId ?? '—')}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Product Ref</dt>
              <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                {String(advisoryResult.productId ?? '—')}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Recommended Qty</dt>
              <dd className="font-mono text-slate-900 font-semibold mt-0.5 tabular-nums" dir="ltr">
                {formatSafeQty(advisoryResult.recommendedQty ?? advisoryResult.recommendedQuantity)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Recommendation Freshness</dt>
              <dd className="text-slate-900 mt-0.5">
                {String(advisoryResult.freshness ?? advisoryResult.evidenceStatus ?? 'Session snapshot')}
              </dd>
            </div>
          </dl>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100 text-xs">
            <div>
              <p className="font-medium text-slate-700">Demand &amp; Stock Evidence</p>
              <p className="text-slate-600 mt-1">
                {String(advisoryResult.demandEvidence ?? advisoryResult.explanation ?? 'Verified caller-supplied snapshot evidence preserved.')}
              </p>
            </div>
            <div>
              <p className="font-medium text-slate-700">FEFO &amp; Shortage Notes</p>
              <p className="text-slate-600 mt-1">
                {String(advisoryResult.shortageReason ?? advisoryResult.fefoSummary ?? 'No shortage explanation attached to this advisory response.')}
              </p>
            </div>
          </div>
        </section>
      ) : (
        <DistributionEmptyState
          title="No Persistent Replenishment Feed Available"
          description="No server-side replenishment queue endpoint exists in P3.7.10. Advisory replenishment evaluations are stateless POST calls and are never fabricated when absent."
        />
      )}
    </div>
  );
}

export function DistributionTransfersPanel({
  labels,
  transferPlansState,
  inTransitState,
  capabilities,
  clientOptions,
  onRetry,
}: {
  labels: DistributionLabels;
  transferPlansState: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  inTransitState: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  capabilities: DistributionUiCapabilities;
  clientOptions?: DistributionClientOptions;
  onRetry: () => void;
}) {
  const [checkWarehouseId, setCheckWarehouseId] = useState('');
  const [checkPlanId, setCheckPlanId] = useState('');
  const [checkExpectedFp, setCheckExpectedFp] = useState('');
  const [checkPlanRev, setCheckPlanRev] = useState('');
  const [checkCurrentRev, setCheckCurrentRev] = useState('');
  const [freshnessStatus, setFreshnessStatus] = useState<string | null>(null);
  const [freshnessError, setFreshnessError] = useState<string | null>(null);
  const [checkingFreshness, setCheckingFreshness] = useState(false);

  async function handleValidateFreshness(e: React.FormEvent) {
    e.preventDefault();
    setFreshnessStatus(null);
    setFreshnessError(null);
    setCheckingFreshness(true);
    try {
      const res = await validatePlanFreshnessApi(
        {
          warehouseId: checkWarehouseId.trim(),
          planId: checkPlanId.trim(),
          expectedFingerprint: checkExpectedFp.trim(),
          planSnapshotRevision: checkPlanRev.trim(),
          currentSnapshotRevision: checkCurrentRev.trim(),
        },
        clientOptions,
      );
      setFreshnessStatus(
        res.data.fresh
          ? `Fresh · Plan ${res.data.planId} matches revision ${checkCurrentRev.trim()} (advisory only).`
          : `Stale · Plan ${res.data.planId} requires replanning.`,
      );
    } catch (err) {
      setFreshnessError(formatDistributionErrorMessage(err));
    } finally {
      setCheckingFreshness(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-slate-900">
          Transfer Management &amp; In-Transit Custody
        </h2>
        <p className="text-xs text-slate-600 max-w-3xl">
          Read-only visibility into transfer plans and in-transit custody. Executable transfer
          posting (<span className="font-mono" dir="ltr">POST /api/distribution/transfers/execute</span>)
          remains permanently blocked (HTTP 403).
        </p>
      </div>

      {/* Persistent Transfer Plans List */}
      <section aria-label="Transfer plans" className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">Transfer Plans Awaiting Review</h3>
        {transferPlansState.status === 'loading' ? (
          <DistributionLoadingSkeleton rows={3} label={labels.loadingLabel} />
        ) : transferPlansState.status === 'loaded' && transferPlansState.data ? (
          transferPlansState.data.items.length === 0 ? (
            <DistributionEmptyState
              title="No Transfer Plans"
              description="The authoritative transfer-plan repository returned zero rows."
            />
          ) : (
            <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4 font-medium">Transfer Ref</th>
                    <th className="py-2.5 px-4 font-medium">Source → Destination</th>
                    <th className="py-2.5 px-4 font-medium">Product / Qty</th>
                    <th className="py-2.5 px-4 font-medium">Lifecycle State</th>
                    <th className="py-2.5 px-4 font-medium">Freshness</th>
                  </tr>
                </thead>
                <tbody>
                  {transferPlansState.data.items.map((item, idx) => (
                    <tr key={String(item.transferId ?? idx)} className="border-b border-slate-100 last:border-b-0">
                      <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">
                        {String(item.transferId ?? item.planId ?? `plan-${idx}`)}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">
                        {String(item.sourceWarehouseId ?? '—')} → {String(item.destinationWarehouseId ?? '—')}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] tabular-nums" dir="ltr">
                        {String(item.productId ?? '—')} · {formatSafeQty(item.quantity)}
                      </td>
                      <td className="py-2.5 px-4">{String(item.state ?? '—')}</td>
                      <td className="py-2.5 px-4 text-slate-600">{String(item.freshness ?? '—')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <DistributionStatusBanner
            state={transferPlansState}
            title="Transfer Plans Repository Unavailable"
            onRetry={onRetry}
          />
        )}
      </section>

      {/* In-Transit Custody */}
      <section aria-label="In-transit custody" className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">In-Transit Custody Visibility</h3>
        {inTransitState.status === 'loading' ? (
          <DistributionLoadingSkeleton rows={3} label={labels.loadingLabel} />
        ) : inTransitState.status === 'loaded' && inTransitState.data ? (
          inTransitState.data.items.length === 0 ? (
            <DistributionEmptyState
              title="No Active In-Transit Custody Records"
              description="No shipments are currently recorded in transit for this scope."
            />
          ) : (
            <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4 font-medium">Custody Ref</th>
                    <th className="py-2.5 px-4 font-medium">Transfer</th>
                    <th className="py-2.5 px-4 font-medium">Quantity</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {inTransitState.data.items.map((item, idx) => (
                    <tr key={String(item.custodyId ?? idx)} className="border-b border-slate-100 last:border-b-0">
                      <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">
                        {String(item.custodyId ?? `custody-${idx}`)}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">
                        {String(item.transferId ?? '—')}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] tabular-nums" dir="ltr">
                        {formatSafeQty(item.quantity)}
                      </td>
                      <td className="py-2.5 px-4">{String(item.state ?? '—')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <DistributionStatusBanner
            state={inTransitState}
            title="In-Transit Custody Store Unavailable"
            onRetry={onRetry}
          />
        )}
      </section>

      {/* Advisory Plan Freshness Check (Read-Only POST) */}
      {capabilities.canReadTransferPlans && (
        <form
          onSubmit={(e) => void handleValidateFreshness(e)}
          className="border border-slate-200 bg-white rounded-lg p-5 space-y-4"
        >
          <div className="space-y-0.5">
            <h3 className="text-sm font-semibold text-slate-900">
              Validate Plan Freshness (Read-Only Advisory Check)
            </h3>
            <p className="text-xs text-slate-600">
              Calls <span className="font-mono" dir="ltr">POST /api/distribution/planning/freshness/validate</span> to detect stale plan revisions (HTTP 409). Does not execute or post any transfer.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">Warehouse ID</span>
              <input
                type="text"
                dir="ltr"
                required
                value={checkWarehouseId}
                onChange={(e) => setCheckWarehouseId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">Plan ID</span>
              <input
                type="text"
                dir="ltr"
                required
                value={checkPlanId}
                onChange={(e) => setCheckPlanId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">Expected Fingerprint</span>
              <input
                type="text"
                dir="ltr"
                required
                value={checkExpectedFp}
                onChange={(e) => setCheckExpectedFp(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">Plan Snapshot Revision</span>
              <input
                type="text"
                dir="ltr"
                required
                value={checkPlanRev}
                onChange={(e) => setCheckPlanRev(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 font-medium">Current Snapshot Revision</span>
              <input
                type="text"
                dir="ltr"
                required
                value={checkCurrentRev}
                onChange={(e) => setCheckCurrentRev(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={checkingFreshness}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {checkingFreshness ? 'Checking...' : 'Check Plan Freshness'}
          </button>

          {freshnessStatus && (
            <p role="status" className="text-xs text-emerald-800 font-medium">
              {freshnessStatus}
            </p>
          )}
          {freshnessError && (
            <p role="alert" className="text-xs text-amber-900 font-medium">
              {freshnessError}
            </p>
          )}
        </form>
      )}
    </div>
  );
}

export function DistributionVanLoadsPanel({
  labels,
  vanLoadDiagnosticsState,
  advisoryResult,
  onRetry,
}: {
  labels: DistributionLabels;
  vanLoadDiagnosticsState: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  advisoryResult: GenericAdvisoryResult | null;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <div className="text-xs text-amber-800 font-medium">{labels.advisoryBadge}</div>
        <h2 className="text-lg font-semibold text-slate-900">
          Demand-Aware Van-Load Planning
        </h2>
        <p className="text-xs text-slate-600 max-w-3xl">
          Advisory load plans showing vehicle references, capacity evidence, recommended
          quantities, shortage explanations, and plan freshness. Van-load plans do NOT reserve or
          commit stock.
        </p>
      </div>

      {advisoryResult ? (
        <section className="border border-slate-200 bg-white rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Latest Van-Load Plan · {String(advisoryResult.outcome ?? 'evaluated')}
            </h3>
            <span className="text-[11px] text-slate-500">
              Stock Reserved: false · Advisory Only
            </span>
          </div>
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div>
              <dt className="text-slate-500">Vehicle Ref</dt>
              <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                {String(advisoryResult.vehicleRefId ?? advisoryResult.vehicleId ?? '—')}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Source Warehouse</dt>
              <dd className="font-mono text-slate-900 mt-0.5" dir="ltr">
                {String(advisoryResult.sourceWarehouseId ?? '—')}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Recommended Qty</dt>
              <dd className="font-mono text-slate-900 font-semibold mt-0.5 tabular-nums" dir="ltr">
                {formatSafeQty(advisoryResult.totalRecommendedQty ?? advisoryResult.recommendedQty)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Capacity Evidence</dt>
              <dd className="text-slate-900 mt-0.5">
                {String(advisoryResult.capacityStatus ?? 'See advisory payload')}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}

      {vanLoadDiagnosticsState.status === 'loading' ? (
        <DistributionLoadingSkeleton rows={3} label={labels.loadingLabel} />
      ) : vanLoadDiagnosticsState.status === 'loaded' && vanLoadDiagnosticsState.data ? (
        vanLoadDiagnosticsState.data.items.length === 0 ? (
          <DistributionEmptyState
            title="No Persisted Van-Load Records"
            description="The van-load diagnostics endpoint returned zero records for the current scope."
          />
        ) : (
          <div className="overflow-x-auto border border-slate-200 bg-white rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-medium">Plan Ref</th>
                  <th className="py-2.5 px-4 font-medium">Vehicle</th>
                  <th className="py-2.5 px-4 font-medium">Warehouse</th>
                  <th className="py-2.5 px-4 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {vanLoadDiagnosticsState.data.items.map((item, idx) => (
                  <tr key={String(item.planId ?? idx)} className="border-b border-slate-100 last:border-b-0">
                    <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">{String(item.planId ?? idx)}</td>
                    <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">{String(item.vehicleRefId ?? '—')}</td>
                    <td className="py-2.5 px-4 font-mono text-[11px]" dir="ltr">{String(item.sourceWarehouseId ?? '—')}</td>
                    <td className="py-2.5 px-4">{String(item.outcome ?? '—')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <DistributionStatusBanner
          state={vanLoadDiagnosticsState}
          title="Van-Load Diagnostics Source Unavailable"
          onRetry={onRetry}
        />
      )}
    </div>
  );
}
