/**
 * Shared pure UI helpers and accessible inline feedback components for P3.3.6
 * Inventory Core views. Matches existing Tailwind slate/white tokens and
 * zero-pill metadata discipline (unboxed text separated by middle dots).
 */

import { AlertTriangle, CheckCircle2, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import {
  InventoryReferenceType,
  InventoryTransactionType,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
} from '../../shared/index.ts';
import {
  formatScaledInventoryQuantity,
  type ProjectionSyncOutcome,
} from '../../services/inventoryClient.ts';

export function formatTransactionTypeLabel(type: InventoryTransactionType): string {
  switch (type) {
    case InventoryTransactionType.OpeningStock:
      return 'Opening Stock';
    case InventoryTransactionType.Receipt:
      return 'Receipt';
    case InventoryTransactionType.Issue:
      return 'Issue';
    case InventoryTransactionType.Adjustment:
      return 'Adjustment';
    case InventoryTransactionType.AvailabilityTransfer:
      return 'Availability Transfer';
    case InventoryTransactionType.Reversal:
      return 'Reversal';
  }
}

export function formatMovementTypeLabel(type: StockMovementType): string {
  switch (type) {
    case StockMovementType.OpeningStock:
      return 'Opening Stock';
    case StockMovementType.Receipt:
      return 'Receipt';
    case StockMovementType.Issue:
      return 'Issue';
    case StockMovementType.AdjustmentIn:
      return 'Adjustment In';
    case StockMovementType.AdjustmentOut:
      return 'Adjustment Out';
    case StockMovementType.AvailabilityOut:
      return 'Availability Out';
    case StockMovementType.AvailabilityIn:
      return 'Availability In';
    case StockMovementType.Reversal:
      return 'Reversal';
  }
}

export function formatDirectionLabel(direction: StockMovementDirection): string {
  return direction === StockMovementDirection.In ? 'IN' : 'OUT';
}

export function formatBucketLabel(bucket: StockBucket): string {
  return bucket === StockBucket.Available ? 'Available' : 'Unavailable';
}

export function formatReferenceTypeLabel(refType: InventoryReferenceType): string {
  switch (refType) {
    case InventoryReferenceType.Opening:
      return 'Opening';
    case InventoryReferenceType.Manual:
      return 'Manual';
    case InventoryReferenceType.Grn:
      return 'GRN';
    case InventoryReferenceType.Order:
      return 'Order';
    case InventoryReferenceType.Return:
      return 'Return';
    case InventoryReferenceType.Count:
      return 'Stock Count';
    case InventoryReferenceType.Reversal:
      return 'Reversal';
  }
}

export function formatQtyPair(scaled: string | null | undefined): string {
  if (scaled === null || scaled === undefined || scaled.length === 0) {
    return '—';
  }
  return formatScaledInventoryQuantity(scaled);
}

export function InventoryAuthRequiredBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="border border-amber-200 bg-amber-50/70 rounded-lg p-6 space-y-3"
    >
      <div className="flex items-start gap-3">
        <Lock className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-amber-950">
            Authentication Required (HTTP 401)
          </h2>
          <p className="text-sm text-amber-900 max-w-2xl">{message}</p>
          <p className="text-xs text-amber-800 max-w-2xl">
            This interface fails closed and never fabricates identities, balances, or client-side
            tenant headers. Connect verified server-side authentication middleware to enable live
            inventory queries and postings.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
      >
        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Retry API Check</span>
      </button>
    </div>
  );
}

export function InventoryForbiddenBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="border border-red-200 bg-red-50/70 rounded-lg p-5 space-y-3"
    >
      <div className="flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-red-950">
            Access Denied by Policy (HTTP 403)
          </h2>
          <p className="text-xs text-red-900 max-w-2xl">{message}</p>
          <p className="text-xs text-red-800 max-w-2xl">
            AI actors, unauthorized roles, and mismatched tenant contexts are blocked by the
            server governance guard.
          </p>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-red-300 hover:bg-red-50 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2 whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Recheck Access</span>
        </button>
      )}
    </div>
  );
}

/**
 * Explicitly distinguishes authoritative ledger commit outcome from derived
 * balance projection catch-up outcome. Warns visibly when projection sync fails.
 */
export function ProjectionSyncNotice({
  projectionSync,
}: {
  projectionSync: ProjectionSyncOutcome;
}) {
  if (projectionSync.status === 'synced') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-start gap-2.5 border border-emerald-200 bg-emerald-50/70 rounded-md px-3.5 py-2.5 text-xs text-emerald-950"
      >
        <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <span className="font-semibold">Balance projection synchronized</span>
          {projectionSync.syncedProductIds.length > 0 && (
            <span className="text-emerald-800 font-mono">
              {' '}
              · Products: {projectionSync.syncedProductIds.join(', ')}
            </span>
          )}
        </div>
      </div>
    );
  }

  if (projectionSync.status === 'not_configured') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-start gap-2.5 border border-slate-200 bg-slate-50 rounded-md px-3.5 py-2.5 text-xs text-slate-800"
      >
        <AlertTriangle className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <span className="font-semibold">Projection not configured</span>
          <span className="text-slate-600">
            {' '}
            · Ledger transaction committed authoritatively, but no balance projection service is
            attached on this server.
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 border border-amber-300 bg-amber-50 rounded-md px-3.5 py-2.5 text-xs text-amber-950"
    >
      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="space-y-0.5">
        <p className="font-semibold">
          Ledger committed, but balance projection sync failed (balances may be stale)
        </p>
        <p className="text-amber-900">
          Do not re-post the transaction. The immutable ledger entry is saved. Refresh reconciliation
          or check server logs for details.
          {projectionSync.error ? ` Detail: ${projectionSync.error}` : ''}
        </p>
      </div>
    </div>
  );
}

export function StaleDataBanner({
  reason,
  onRefresh,
  refreshing,
}: {
  reason: string;
  onRefresh: () => void;
  refreshing?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 rounded-md px-4 py-3 text-xs text-amber-950"
    >
      <div className="flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
        <span>
          <strong className="font-semibold">Displayed data may be stale</strong> · {reason}
        </span>
      </div>
      <button
        type="button"
        disabled={refreshing}
        onClick={onRefresh}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span>Refresh</span>
      </button>
    </div>
  );
}

export function InventoryInlineError({
  message,
  code,
}: {
  message: string;
  code?: string;
}) {
  return (
    <div
      role="alert"
      className="border border-red-200 bg-red-50/70 rounded-md px-4 py-3 text-xs text-red-900 space-y-0.5"
    >
      <p className="font-medium">{message}</p>
      {code && <p className="font-mono text-[11px] text-red-700">Code: {code}</p>}
    </div>
  );
}
