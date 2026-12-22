/**
 * Shared pure UI helpers and accessible inline feedback components for P3.6.8
 * Warehouse Management UI & Read-Only Inventory Experience.
 *
 * Matches existing DISTROVA Tailwind slate/white tokens and zero-pill metadata
 * discipline (unboxed text separated by middle dots).
 * Preserves exact BigInt scaled quantities (QUANTITY_SCALE = 1000) and RTL
 * directionality for Urdu names alongside `dir="ltr"` for codes/IDs/quantities.
 */

import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Slash,
} from 'lucide-react';
import { WarehouseLifecycleStatus } from '../../shared/index.ts';
import {
  formatScaledInventoryQuantity,
  type WarehouseAggregateFreshnessStatus,
  type WarehouseApiError,
} from '../../services/warehouseClient.ts';

export function formatWarehouseQuantity(scaled: string | null | undefined): string {
  if (scaled === null || scaled === undefined || scaled.length === 0) {
    return '—';
  }
  return formatScaledInventoryQuantity(scaled);
}

export function formatWarehouseLifecycleLabel(status: WarehouseLifecycleStatus): string {
  switch (status) {
    case WarehouseLifecycleStatus.Active:
      return 'Active';
    case WarehouseLifecycleStatus.Inactive:
      return 'Inactive';
  }
}

export function formatFreshnessStatusLabel(status: WarehouseAggregateFreshnessStatus): string {
  switch (status) {
    case 'fresh':
      return 'Fresh';
    case 'stale_behind':
      return 'Stale (Behind Ledger)';
    case 'ahead_conflict':
      return 'Ahead Conflict';
    case 'missing_projection':
      return 'Missing Projection';
    case 'unverifiable':
      return 'Unverifiable';
    case 'mixed':
      return 'Mixed Freshness';
  }
}

export function formatCompletenessStatusLabel(
  status: 'complete' | 'incomplete_missing_projection' | 'unverified',
): string {
  switch (status) {
    case 'complete':
      return 'Complete';
    case 'incomplete_missing_projection':
      return 'Incomplete (Missing Projection)';
    case 'unverified':
      return 'Unverified';
  }
}

export function formatPlanningStatusLabel(status: string): string {
  switch (status) {
    case 'allocated':
      return 'Planned Allocation Complete';
    case 'insufficient_stock':
      return 'Insufficient Eligible Stock';
    case 'no_eligible_stock':
      return 'No Eligible Stock';
    case 'incomplete_projection':
      return 'Blocked · Incomplete Projection';
    case 'stale_projection':
      return 'Blocked · Stale Projection';
    case 'stale_or_unverifiable':
      return 'Blocked · Stale or Unverifiable';
    case 'unresolved_reservations':
      return 'Blocked · Unresolved Reservations';
    case 'missing_batch_record':
      return 'Blocked · Missing Batch Record';
    case 'policy_blocked':
      return 'Blocked by Policy';
    case 'invalid_input':
      return 'Invalid Planning Input';
    case 'ownership_mismatch':
      return 'Ownership Mismatch';
    default:
      return status;
  }
}

export function WarehouseAuthRequiredBanner({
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
            This interface fails closed and never fabricates identities, warehouse lists, or
            client-side tenant headers. Sign in through verified server-side authentication to
            access warehouses.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 whitespace-nowrap"
      >
        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Retry Access Check</span>
      </button>
    </div>
  );
}

export function WarehouseForbiddenBanner({
  message,
  warehouseCode,
  onRetry,
}: {
  message: string;
  warehouseCode?: string;
  onRetry?: () => void;
}) {
  const isAccessUnavailable = warehouseCode === 'WAREHOUSE_ACCESS_UNAVAILABLE';
  return (
    <div
      role="alert"
      className="border border-red-200 bg-red-50/70 rounded-lg p-5 space-y-3"
    >
      <div className="flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-red-950">
            {isAccessUnavailable
              ? 'Warehouse Authorization Scope Unavailable (HTTP 403)'
              : 'Access Forbidden (HTTP 403)'}
          </h2>
          <p className="text-xs text-red-900 max-w-2xl">{message}</p>
          <p className="text-xs text-red-800 max-w-2xl">
            Accessible warehouses are determined strictly on the server. Client-supplied tenant
            IDs or permission lists are never accepted.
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
 * Non-disclosing HTTP 404 notice. Intentionally does not distinguish between
 * nonexistent, cross-tenant, and unauthorized same-tenant warehouses.
 */
export function WarehouseNotFoundNotice({
  detail = 'Warehouse not found or inaccessible.',
}: {
  detail?: string;
}) {
  return (
    <div
      role="alert"
      className="border border-slate-300 bg-slate-50 rounded-md px-4 py-3 text-xs text-slate-900 flex items-start gap-2.5"
    >
      <Slash className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="space-y-0.5">
        <p className="font-semibold">Resource Unavailable (HTTP 404)</p>
        <p className="text-slate-700">{detail}</p>
      </div>
    </div>
  );
}

/**
 * Explicit HTTP 409 blocked-planning alert. Never renders an allocation table
 * or implies zero stock when authoritative evidence is stale, incomplete, or unresolved.
 */
export function WarehousePlanningBlockedNotice({
  error,
}: {
  error: Pick<WarehouseApiError, 'message' | 'planningStatus' | 'issueCodes'>;
}) {
  return (
    <div
      role="alert"
      className="border border-amber-300 bg-amber-50 rounded-md px-4 py-4 text-xs text-amber-950 space-y-2"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <p className="font-semibold">
            Planning Preview Blocked (HTTP 409)
            {error.planningStatus ? ` · ${formatPlanningStatusLabel(error.planningStatus)}` : ''}
          </p>
          <p className="text-amber-900">{error.message}</p>
          <p className="text-amber-800">
            No allocation plan was produced and zero state was mutated. Untrusted, stale,
            incomplete, or unresolved inventory evidence is never treated as zero stock or
            allocatable availability.
          </p>
          {error.issueCodes.length > 0 && (
            <p className="font-mono text-[11px] text-amber-900" dir="ltr">
              Issue Codes: {error.issueCodes.join(' · ')}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export function WarehouseInlineError({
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
      {code && (
        <p className="font-mono text-[11px] text-red-700" dir="ltr">
          Code: {code}
        </p>
      )}
    </div>
  );
}

export function WarehouseTrustStatusSummary({
  availabilityTrusted,
  freshnessStatus,
  completenessStatus,
  hasProjectedPositions,
  trustReason,
}: {
  availabilityTrusted: boolean;
  freshnessStatus: WarehouseAggregateFreshnessStatus;
  completenessStatus: 'complete' | 'incomplete_missing_projection' | 'unverified';
  hasProjectedPositions: boolean;
  trustReason: string | null;
}) {
  if (availabilityTrusted) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex items-start gap-2.5 border border-emerald-200 bg-emerald-50/70 rounded-md px-4 py-3 text-xs text-emerald-950"
      >
        <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-0.5">
          <p className="font-semibold">
            Trusted Projection · Freshness: {formatFreshnessStatusLabel(freshnessStatus)} ·
            Completeness: {formatCompletenessStatusLabel(completenessStatus)}
          </p>
          <p className="text-emerald-900">
            Read-only warehouse-scoped projection verified against authoritative ledger sequence
            checkpoints. Net availability requires the Planning Preview view (reservations are not
            deducted in raw projection positions).
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="flex items-start gap-2.5 border border-amber-300 bg-amber-50 rounded-md px-4 py-3 text-xs text-amber-950"
    >
      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="space-y-1">
        <p className="font-semibold">
          {hasProjectedPositions ? 'Untrusted Projection Data' : 'Unavailable Projection Data'} ·
          Freshness: {formatFreshnessStatusLabel(freshnessStatus)} · Completeness:{' '}
          {formatCompletenessStatusLabel(completenessStatus)}
        </p>
        <p className="text-amber-900">
          {trustReason ??
            'Projection data could not be verified as fresh and complete. Do not treat missing or untrusted data as zero stock.'}
        </p>
      </div>
    </div>
  );
}

/**
 * Informational safety boundary notice documenting unsupported warehouse
 * operations without rendering disabled buttons or fake controls.
 */
export function BlockedWarehouseOperationsNotice() {
  return (
    <section
      aria-label="Unsupported warehouse operations"
      className="border border-slate-200 bg-slate-50 rounded-md p-4 text-xs text-slate-700 space-y-1.5"
    >
      <div className="flex items-start gap-2">
        <Lock className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1">
          <p className="font-semibold text-slate-900">
            Read-Only Inventory &amp; Restricted Lifecycle Boundary
          </p>
          <p>
            Warehouse deactivation, reactivation, updates, and deletion are not exposed. Stock
            posting, adjustments, opening stock, reservation mutations, inter-warehouse transfers,
            and van inventory operations remain blocked pending explicit policy approval and
            production database support.
          </p>
        </div>
      </div>
    </section>
  );
}
