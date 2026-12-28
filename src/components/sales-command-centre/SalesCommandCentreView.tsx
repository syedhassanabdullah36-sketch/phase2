/**
 * P6.17 — Distributor Sales Command Centre UI (Read-Only).
 *
 * - Queries `/api/sales-command-centre/status` on mount and manual Refresh.
 * - Never displays fabricated figures, fake charts, or hardcoded business rows.
 * - Renders explicit `Unavailable` states whenever live PostgreSQL sources are
 *   not connected (never substituting zero for missing data).
 * - Exposes zero mutation, confirmation, invoicing, or posting controls.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type {
  CommandCentreException,
  ExceptionSeverity,
  SalesCommandCentreReadModel,
} from '../../../server/sales/salesCommandCentre.ts';
import type { SalesCommandCentreStatusPayload } from '../../../server/sales/salesCommandCentreRouter.ts';

type TabId = 'overview' | 'orders' | 'fulfilment' | 'credit' | 'exceptions';
type SeverityFilter = 'all' | ExceptionSeverity;

interface ApiEnvelope {
  readonly ok: boolean;
  readonly data?: SalesCommandCentreStatusPayload;
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
  };
}

export interface SalesCommandCentreViewProps {
  /** Optional read-model snapshot for controlled tests / deterministic preview. */
  readonly initialReadModel?: SalesCommandCentreReadModel | null;
}

const TABS: readonly { readonly id: TabId; readonly label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'orders', label: 'Orders' },
  { id: 'fulfilment', label: 'Fulfilment' },
  { id: 'credit', label: 'Credit' },
  { id: 'exceptions', label: 'Exceptions' },
];

function formatPkrFromPaisa(paisaStr: string | null): string {
  if (paisaStr === null) return 'Unavailable';
  const negative = paisaStr.startsWith('-');
  const absStr = negative ? paisaStr.slice(1) : paisaStr;
  const padded = absStr.padStart(3, '0');
  const rupees = padded.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const paisa = padded.slice(-2);
  return `${negative ? '-' : ''}PKR ${rupees}.${paisa}`;
}

function formatScaledQty(scaledStr: string | null): string {
  if (scaledStr === null) return 'Unavailable';
  const negative = scaledStr.startsWith('-');
  const absStr = negative ? scaledStr.slice(1) : scaledStr;
  const padded = absStr.padStart(4, '0');
  const whole = padded.slice(0, -3).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = padded.slice(-3);
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

function severityTextClass(severity: ExceptionSeverity): string {
  if (severity === 'critical') return 'text-red-700 font-semibold';
  if (severity === 'high') return 'text-amber-700 font-semibold';
  if (severity === 'medium') return 'text-slate-800 font-medium';
  return 'text-slate-600';
}

export function SalesCommandCentreView({ initialReadModel = null }: SalesCommandCentreViewProps) {
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [loading, setLoading] = useState(initialReadModel === null);
  const [statusData, setStatusData] = useState<SalesCommandCentreStatusPayload | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const readModel = initialReadModel;

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    setStatusError(null);
    try {
      const res = await fetch('/api/sales-command-centre/status');
      const body = (await res.json()) as ApiEnvelope;
      if (!res.ok || !body.ok || !body.data) {
        setStatusData(null);
        setStatusError(
          body.error?.message ??
            `Access restricted or unavailable (HTTP ${res.status}).`,
        );
        return;
      }
      setStatusData(body.data);
    } catch {
      setStatusData(null);
      setStatusError('Unable to reach the read-only sales command centre endpoint.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialReadModel === null) {
      void fetchStatus();
    }
  }, [fetchStatus, initialReadModel]);

  const filteredExceptions = useMemo<readonly CommandCentreException[]>(() => {
    if (!readModel) return [];
    const q = searchQuery.trim().toLowerCase();
    return readModel.exceptions.items.filter((ex) => {
      if (severityFilter !== 'all' && ex.severity !== severityFilter) return false;
      if (!q) return true;
      return (
        ex.affectedEntityId.toLowerCase().includes(q) ||
        ex.reasonCode.toLowerCase().includes(q) ||
        ex.summary.toLowerCase().includes(q) ||
        ex.source.toLowerCase().includes(q)
      );
    });
  }, [readModel, severityFilter, searchQuery]);

  const summaryItems = [
    {
      label: 'Net sales',
      value: readModel ? formatPkrFromPaisa(readModel.salesOverview.totalSalesNetPaisa) : 'Unavailable',
      meta: readModel
        ? `${readModel.provenance.orders.freshness} · ${readModel.provenance.orders.asOfIso ?? 'No timestamp'}`
        : 'Source not connected',
    },
    {
      label: 'Orders in window',
      value:
        readModel && readModel.salesOverview.orderCount !== null
          ? String(readModel.salesOverview.orderCount)
          : 'Unavailable',
      meta: readModel
        ? `Confirmed ${readModel.salesOverview.confirmedOrderCount ?? '—'} · Pending ${readModel.salesOverview.pendingOrderCount ?? '—'}`
        : 'No authoritative feed',
    },
    {
      label: 'Authoritative receivables',
      value: readModel
        ? formatPkrFromPaisa(readModel.customerCredit.totalAuthoritativeReceivablesPaisa)
        : 'Unavailable',
      meta: 'AR ledger evidence only',
    },
    {
      label: 'Pending stock reservations',
      value: readModel
        ? formatScaledQty(readModel.fulfilmentAndInventory.totalPendingReservationQtyScaled)
        : 'Unavailable',
      meta: 'Stock authority: P3.3 Stock Ledger',
    },
  ];

  const sourceRows = [
    {
      name: 'Orders & Lifecycle',
      availability: readModel ? readModel.provenance.orders.availability : statusData?.sources.orders ?? 'UNAVAILABLE',
      freshness: readModel ? readModel.provenance.orders.freshness : 'unavailable',
      asOf: readModel?.provenance.orders.asOfIso ?? '—',
    },
    {
      name: 'Customer Credit & AR Ledger',
      availability: readModel ? readModel.provenance.credit.availability : statusData?.sources.credit ?? 'UNAVAILABLE',
      freshness: readModel ? readModel.provenance.credit.freshness : 'unavailable',
      asOf: readModel?.provenance.credit.asOfIso ?? '—',
    },
    {
      name: 'Warehouses & P3.3 Stock Ledger',
      availability: readModel
        ? readModel.provenance.warehouses.availability
        : statusData?.sources.warehouses ?? 'UNAVAILABLE',
      freshness: readModel ? readModel.provenance.warehouses.freshness : 'unavailable',
      asOf: readModel?.provenance.warehouses.asOfIso ?? '—',
    },
    {
      name: 'Invoices & Governance Holds',
      availability: readModel
        ? readModel.provenance.invoices.availability
        : statusData?.sources.invoices ?? 'UNAVAILABLE',
      freshness: readModel ? readModel.provenance.invoices.freshness : 'unavailable',
      asOf: readModel?.provenance.invoices.asOfIso ?? '—',
    },
    {
      name: 'Offline Sync Conflicts',
      availability: readModel
        ? readModel.provenance.syncConflicts.availability
        : statusData?.sources.offlineSync ?? 'UNAVAILABLE',
      freshness: readModel ? readModel.provenance.syncConflicts.freshness : 'unavailable',
      asOf: readModel?.provenance.syncConflicts.asOfIso ?? '—',
    },
  ];

  return (
    <div className="space-y-8">
      {/* Header & Read-Only Scope Notice */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-slate-200 pb-6">
        <div className="space-y-2 max-w-2xl">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Sales Command Centre
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Read-only operational visibility across orders, fulfilment, customer credit, invoices,
            and exceptions. Missing data is shown as Unavailable rather than zero.
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span>Read-only view</span>
            <span aria-hidden="true">·</span>
            <span>Currency PKR</span>
            <span aria-hidden="true">·</span>
            <span>Quantity scale 1,000</span>
            <span aria-hidden="true">·</span>
            <span>Stock authority: P3.3 Ledger</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void fetchStatus()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Live Source Status Banner (quiet hairline surface, no thick left stripe) */}
      {statusError && !readModel && (
        <div
          role="status"
          className="border border-slate-200 bg-white rounded-md px-5 py-4 text-sm text-slate-700"
        >
          <p className="font-medium text-slate-900">Live sales sources unavailable</p>
          <p className="mt-1 text-slate-600">{statusError}</p>
        </div>
      )}

      {statusData && !readModel && (
        <div
          role="status"
          className="border border-slate-200 bg-white rounded-md px-5 py-4 text-sm text-slate-700"
        >
          <p className="font-medium text-slate-900">Persistence not connected</p>
          <p className="mt-1 text-slate-600">{statusData.unavailableReason}</p>
        </div>
      )}

      {/* Segmented Workspace Navigation */}
      <div
        role="tablist"
        aria-label="Sales command centre sections"
        className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto w-fit max-w-full"
      >
        {TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Top KPI Strip (single elevation, flat hairline borders) */}
      <section aria-label="Sales summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {summaryItems.map((item) => (
          <div key={item.label} className="bg-white border border-slate-200 rounded-md p-5">
            <p className="text-xs text-slate-500">{item.label}</p>
            <p className="mt-2 text-lg font-semibold text-slate-900 font-mono tabular-nums">
              {item.value}
            </p>
            <p className="mt-1.5 text-xs text-slate-500">{item.meta}</p>
          </div>
        ))}
      </section>

      {/* Tab Content */}
      {activeTab === 'overview' && (
        <section className="space-y-6">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Source freshness and provenance</h2>
            <div className="mt-3 overflow-x-auto bg-white border border-slate-200 rounded-md">
              <table className="w-full text-left text-sm border-collapse">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Source</th>
                    <th className="py-2.5 px-4">Availability</th>
                    <th className="py-2.5 px-4">Freshness</th>
                    <th className="py-2.5 px-4 text-right">As Of (UTC)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sourceRows.map((row) => (
                    <tr key={row.name} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 text-slate-900">{row.name}</td>
                      <td className="py-2.5 px-4 text-xs font-medium text-slate-700">
                        {row.availability === 'AVAILABLE' ? 'Available' : 'Unavailable'}
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-600 capitalize">
                        {row.freshness}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs text-slate-600 tabular-nums">
                        {row.asOf}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h2 className="text-base font-semibold text-slate-900">Invoice status distribution</h2>
            {!readModel || !readModel.salesOverview.invoiceStatusDistribution ? (
              <p className="mt-2 text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
                Invoice status distribution is unavailable until authoritative billing persistence
                is connected. Tax (P6-OD-04) and numbering (P6-OD-05) remain on governance hold.
              </p>
            ) : Object.keys(readModel.salesOverview.invoiceStatusDistribution).length === 0 ? (
              <p className="mt-2 text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
                No invoices recorded in the selected reporting window.
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto bg-white border border-slate-200 rounded-md">
                <table className="w-full text-left text-sm border-collapse">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <tr>
                      <th className="py-2.5 px-4">Invoice Status</th>
                      <th className="py-2.5 px-4 text-right">Count</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {Object.entries(readModel.salesOverview.invoiceStatusDistribution).map(
                      ([status, count]) => (
                        <tr key={status} className="hover:bg-slate-50">
                          <td className="py-2.5 px-4 text-slate-900">{status}</td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                            {count}
                          </td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {activeTab === 'orders' && (
        <section className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Order pipeline</h2>
          {!readModel || !readModel.orderOperations.orders ? (
            <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
              Order pipeline data is unavailable. No placeholder orders are displayed.
            </p>
          ) : readModel.orderOperations.orders.items.length === 0 ? (
            <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
              No sales orders found in the selected reporting window.
            </p>
          ) : (
            <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
              <table className="w-full text-left text-sm border-collapse">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Order</th>
                    <th className="py-2.5 px-4">Customer</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Net Total</th>
                    <th className="py-2.5 px-4 text-right">Fulfilled / Ordered</th>
                    <th className="py-2.5 px-4">Review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {readModel.orderOperations.orders.items.map((o) => (
                    <tr key={o.salesOrderId} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-900">{o.salesOrderId}</td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-600">{o.customerId}</td>
                      <td className="py-2.5 px-4 text-xs text-slate-800">
                        {o.status}
                        {!o.isValidP6Status ? ' (Unrecognized)' : ''}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-slate-900">
                        {formatPkrFromPaisa(o.netTotalPaisa)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-slate-600">
                        {formatScaledQty(o.fulfilledQtyScaled)} / {formatScaledQty(o.orderedQtyScaled)}
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-700">
                        {o.needsAttention ? 'Attention required' : 'Nominal'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeTab === 'fulfilment' && (
        <section className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Fulfilment and warehouse visibility</h2>
          <p className="text-xs text-slate-500">
            Stock availability is sourced solely from the P3.3 Stock Ledger and is never derived
            from sales dashboard projections.
          </p>
          {!readModel || !readModel.fulfilmentAndInventory.warehouses ? (
            <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
              Warehouse and reservation availability is unavailable until authoritative sources are
              connected.
            </p>
          ) : readModel.fulfilmentAndInventory.warehouses.items.length === 0 ? (
            <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
              No warehouse visibility records returned.
            </p>
          ) : (
            <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
              <table className="w-full text-left text-sm border-collapse">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Warehouse</th>
                    <th className="py-2.5 px-4">Stock Status</th>
                    <th className="py-2.5 px-4 text-right">Ledger Available Qty</th>
                    <th className="py-2.5 px-4 text-right">Pending Reservation Qty</th>
                    <th className="py-2.5 px-4 text-right">Ledger As Of</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {readModel.fulfilmentAndInventory.warehouses.items.map((w) => (
                    <tr key={w.warehouseId} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-900">{w.warehouseId}</td>
                      <td className="py-2.5 px-4 text-xs text-slate-700">
                        {w.availabilityStatus === 'AVAILABLE' ? 'Available' : 'Unavailable'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-slate-900">
                        {formatScaledQty(w.stockLedgerAvailableQtyScaled)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-slate-600">
                        {formatScaledQty(w.reservationPendingQtyScaled)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-slate-600">
                        {w.stockLedgerAsOfIso ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeTab === 'credit' && (
        <section className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Customer and credit visibility</h2>
          <p className="text-xs text-slate-500">
            Authoritative receivables come exclusively from AR ledger evidence and verified P6.09
            credit exposure snapshots.
          </p>
          {!readModel || !readModel.customerCredit.customers ? (
            <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
              Customer credit and receivables visibility is unavailable until authoritative ledger
              and P6.09 evidence sources are connected.
            </p>
          ) : readModel.customerCredit.customers.items.length === 0 ? (
            <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
              No customer credit summaries returned.
            </p>
          ) : (
            <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
              <table className="w-full text-left text-sm border-collapse">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Customer</th>
                    <th className="py-2.5 px-4">Hold Status</th>
                    <th className="py-2.5 px-4 text-right">AR Balance</th>
                    <th className="py-2.5 px-4 text-right">Credit Limit</th>
                    <th className="py-2.5 px-4">Credit Snapshot</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {readModel.customerCredit.customers.items.map((c) => (
                    <tr key={c.customerId} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-900">{c.customerId}</td>
                      <td className="py-2.5 px-4 text-xs text-slate-700">
                        {c.customerRestrictedOrHeld ? 'Restricted / Hold' : 'Active'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-slate-900">
                        {formatPkrFromPaisa(c.authoritativeLedgerBalancePaisa)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums text-slate-600">
                        {formatPkrFromPaisa(c.creditLimitPaisa)}
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-700">
                        {c.creditOutcome ?? 'Missing / Invalid'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {activeTab === 'exceptions' && (
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">Prioritized exception queue</h2>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter exceptions"
                  aria-label="Filter exceptions"
                  className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
                />
              </div>
              <select
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value as SeverityFilter)}
                aria-label="Filter by severity"
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/10"
              >
                <option value="all">All severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
          </div>

          {!readModel ? (
            <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
              Exception queue is unavailable until live read-model sources are connected. No alerts
              are fabricated from missing data.
            </p>
          ) : filteredExceptions.length === 0 ? (
            <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-md px-5 py-4">
              No exceptions match the current filter.
            </p>
          ) : (
            <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
              <table className="w-full text-left text-sm border-collapse">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Severity</th>
                    <th className="py-2.5 px-4">Entity</th>
                    <th className="py-2.5 px-4">Reason</th>
                    <th className="py-2.5 px-4">Source</th>
                    <th className="py-2.5 px-4">Recommended Review</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredExceptions.map((ex) => (
                    <tr key={ex.exceptionId} className="hover:bg-slate-50">
                      <td className={`py-2.5 px-4 text-xs capitalize ${severityTextClass(ex.severity)}`}>
                        {ex.severity}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-900">
                        {ex.affectedEntityId}
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-800">{ex.summary}</td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-500">{ex.source}</td>
                      <td className="py-2.5 px-4 text-xs text-slate-600">{ex.recommendedAction}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
