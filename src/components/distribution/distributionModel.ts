/**
 * Pure, deterministic UI derivation model for P3.7.11 Management UI,
 * Operational Dashboards & Intelligent Alerts.
 *
 * Invariants:
 * - Zero competing business/planning/FEFO engines.
 * - Unavailable (501), unauthorized (403), unauthenticated (401), or errored
 *   sources NEVER resolve to zero (`0`) or "healthy".
 * - Role-aware UI visibility mirrors canonical `*_PERMISSIONS` constants and
 *   always blocks AI actors from human-only coordination/approval affordances.
 *   UI hiding is UX guidance only — the server remains strictly authoritative.
 * - Alert normalization deduplicates deterministically across repeated renders
 *   and never invents alerts or silently dismisses unresolved exceptions.
 */

import {
  ActorKind,
  CUSTODY_PERMISSIONS,
  INVENTORY_PERMISSIONS,
  PLANNING_PERMISSIONS,
  TRANSFER_PERMISSIONS,
  VAN_LOAD_PERMISSIONS,
  type PermissionCode,
} from '../../shared/index.ts';
import type {
  DistributionResourceState,
  GenericAdvisoryResult,
  PagedOperationalEnvelope,
} from '../../services/distributionClient.ts';

// ============================================================================
// A. Localization (English & Urdu RTL)
// ============================================================================

export type DistributionLocale = 'en' | 'ur';

export interface DistributionLabels {
  readonly dir: 'ltr' | 'rtl';
  readonly pageEyebrow: string;
  readonly pageTitle: string;
  readonly pageSubtitle: string;
  readonly refreshAll: string;
  readonly languageToggle: string;
  readonly advisoryBadge: string;
  readonly operationalBadge: string;
  readonly unavailableValue: string;
  readonly accessDeniedValue: string;
  readonly authRequiredValue: string;
  readonly errorValue: string;
  readonly loadingLabel: string;
  readonly blockedNoticeTitle: string;
  readonly tabs: Readonly<Record<DistributionTabId, string>>;
  readonly kpis: Readonly<Record<DistributionKpiId, string>>;
}

export type DistributionTabId =
  | 'overview'
  | 'warehouses'
  | 'replenishment'
  | 'transfers'
  | 'receiving'
  | 'van-loads'
  | 'vehicles'
  | 'exceptions';

export type DistributionKpiId =
  | 'replenishment_recommendations'
  | 'transfer_plans_review'
  | 'in_transit_quantities'
  | 'pending_receiving_inspections'
  | 'receiving_discrepancies'
  | 'van_load_readiness'
  | 'vehicle_stock_discrepancies'
  | 'outstanding_returns'
  | 'unresolved_exceptions';

export const DISTRIBUTION_I18N: Readonly<Record<DistributionLocale, DistributionLabels>> = Object.freeze({
  en: {
    dir: 'ltr',
    pageEyebrow: 'Core Distribution · Phase 3.7',
    pageTitle: 'Distribution Operations',
    pageSubtitle:
      'Read-only management dashboards, advisory planning visibility, custody coordination reviews, and exception diagnostics over the secured /api/distribution boundary. Physical posting and inventory mutations remain blocked.',
    refreshAll: 'Refresh Status',
    languageToggle: 'اردو (RTL)',
    advisoryBadge: 'Advisory Only',
    operationalBadge: 'Operational Record',
    unavailableValue: 'Unavailable',
    accessDeniedValue: 'Access Denied',
    authRequiredValue: 'Sign-In Required',
    errorValue: 'Error',
    loadingLabel: 'Loading...',
    blockedNoticeTitle: 'Restricted Operations & Active Production Blockers',
    tabs: {
      overview: 'Overview',
      warehouses: 'Warehouses',
      replenishment: 'Replenishment',
      transfers: 'Transfers',
      receiving: 'Receiving',
      'van-loads': 'Van Loads',
      vehicles: 'Vehicles & Returns',
      exceptions: 'Exceptions & Alerts',
    },
    kpis: {
      replenishment_recommendations: 'Replenishment Recommendations',
      transfer_plans_review: 'Transfer Plans Awaiting Review',
      in_transit_quantities: 'In-Transit Quantities',
      pending_receiving_inspections: 'Pending Receiving Inspections',
      receiving_discrepancies: 'Receiving Discrepancies',
      van_load_readiness: 'Van-Load Readiness',
      vehicle_stock_discrepancies: 'Vehicle Stock Discrepancies',
      outstanding_returns: 'Outstanding Returns',
      unresolved_exceptions: 'Unresolved Exceptions',
    },
  },
  ur: {
    dir: 'rtl',
    pageEyebrow: 'بنیادی تقسیم · مرحلہ 3.7',
    pageTitle: 'تقسیم کے آپریشنز',
    pageSubtitle:
      'محفوظ /api/distribution باؤنڈری کے ذریعے انتظامی ڈیش بورڈز، مشاورتی منصوبہ بندی، کسٹڈی جائزہ اور استثنیٰ کی تشخیص۔ اسٹاک پوسٹنگ اور انوینٹری تبدیلیاں فی الحال بلاک ہیں۔',
    refreshAll: 'تازہ کریں',
    languageToggle: 'English (LTR)',
    advisoryBadge: 'صرف مشاورتی',
    operationalBadge: 'آپریشنل ریکارڈ',
    unavailableValue: 'دستیاب نہیں',
    accessDeniedValue: 'رسائی مسترد',
    authRequiredValue: 'لاگ ان درکار',
    errorValue: 'خرابی',
    loadingLabel: 'لوڈ ہو رہا ہے...',
    blockedNoticeTitle: 'ممنوعہ آپریشنز اور فعال پروڈکشن بلاکرز',
    tabs: {
      overview: 'جائزہ',
      warehouses: 'گودام',
      replenishment: 'بحالی اسٹاک',
      transfers: 'ٹرانسفرز',
      receiving: 'وصولی اور معائنہ',
      'van-loads': 'وین لوڈنگ',
      vehicles: 'گاڑیاں اور واپسی',
      exceptions: 'استثنیٰ اور الرٹس',
    },
    kpis: {
      replenishment_recommendations: 'بحالی کی سفارشات',
      transfer_plans_review: 'زیر جائزہ ٹرانسفر منصوبے',
      in_transit_quantities: 'راستے میں مقدار',
      pending_receiving_inspections: 'زیر التواء وصولی معائنے',
      receiving_discrepancies: 'وصولی کے تضادات',
      van_load_readiness: 'وین لوڈ تیاری',
      vehicle_stock_discrepancies: 'گاڑی کے اسٹاک کے تضادات',
      outstanding_returns: 'واجب الادا واپسی',
      unresolved_exceptions: 'غیر حل شدہ استثنیٰ',
    },
  },
});

// ============================================================================
// B. Role & Permission-Aware UI Visibility Matrix
// (Never trusts roleIds strings; strictly checks canonical PermissionCode values
//  and ActorKind. Server remains authoritative.)
// ============================================================================

export interface DistributionPrincipalSummary {
  readonly actorId?: string;
  readonly actorKind: ActorKind;
  readonly roleLabel?: string;
  readonly permissions: readonly PermissionCode[];
}

export interface DistributionUiCapabilities {
  readonly isAuthenticated: boolean;
  readonly isAiActor: boolean;
  readonly canReadDiagnostics: boolean;
  readonly canReadReplenishment: boolean;
  readonly canEvaluateReplenishment: boolean;
  readonly canReadTransferPlans: boolean;
  readonly canEvaluateTransferPlans: boolean;
  readonly canReadTransfers: boolean;
  readonly canCoordinateTransferDispatch: boolean;
  readonly canReadCustody: boolean;
  readonly canCoordinateHandover: boolean;
  readonly canCoordinateReceiving: boolean;
  readonly canCoordinateInspection: boolean;
  readonly canReadVanLoads: boolean;
  readonly canEvaluateVanLoads: boolean;
  /** Always false while P3.7.5 blockers remain active. */
  readonly canExecuteMutations: false;
}

export function resolveDistributionUiCapabilities(
  principal?: DistributionPrincipalSummary | null,
): DistributionUiCapabilities {
  if (!principal) {
    return Object.freeze({
      isAuthenticated: false,
      isAiActor: false,
      canReadDiagnostics: false,
      canReadReplenishment: false,
      canEvaluateReplenishment: false,
      canReadTransferPlans: false,
      canEvaluateTransferPlans: false,
      canReadTransfers: false,
      canCoordinateTransferDispatch: false,
      canReadCustody: false,
      canCoordinateHandover: false,
      canCoordinateReceiving: false,
      canCoordinateInspection: false,
      canReadVanLoads: false,
      canEvaluateVanLoads: false,
      canExecuteMutations: false,
    });
  }

  const perms = new Set<PermissionCode>(principal.permissions);
  const isAi = principal.actorKind === ActorKind.AiAgent;

  return Object.freeze({
    isAuthenticated: true,
    isAiActor: isAi,
    canReadDiagnostics: perms.has(INVENTORY_PERMISSIONS.READ),
    canReadReplenishment: perms.has(PLANNING_PERMISSIONS.READ_REPLENISHMENT),
    canEvaluateReplenishment: perms.has(PLANNING_PERMISSIONS.EVALUATE_REPLENISHMENT),
    canReadTransferPlans: perms.has(PLANNING_PERMISSIONS.READ_TRANSFER_PLAN),
    canEvaluateTransferPlans: perms.has(PLANNING_PERMISSIONS.EVALUATE_TRANSFER_PLAN),
    canReadTransfers: perms.has(TRANSFER_PERMISSIONS.READ),
    // AI actors are permanently denied human coordination/approval controls
    canCoordinateTransferDispatch: !isAi && perms.has(TRANSFER_PERMISSIONS.DISPATCH),
    canReadCustody: perms.has(CUSTODY_PERMISSIONS.READ),
    canCoordinateHandover: !isAi && perms.has(CUSTODY_PERMISSIONS.HANDOVER),
    canCoordinateReceiving: !isAi && perms.has(TRANSFER_PERMISSIONS.RECEIVE),
    canCoordinateInspection: !isAi && perms.has(CUSTODY_PERMISSIONS.INSPECT),
    canReadVanLoads: perms.has(VAN_LOAD_PERMISSIONS.READ_VAN_LOAD_PLAN),
    canEvaluateVanLoads: perms.has(VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN),
    canExecuteMutations: false,
  });
}

// ============================================================================
// C. Verified Dashboard KPI Definitions (NO False Zeros!)
// ============================================================================

export type DistributionKpiStatus =
  | 'available'
  | 'unavailable'
  | 'denied'
  | 'auth_required'
  | 'error'
  | 'stale'
  | 'loading';

export interface DistributionKpiItem {
  readonly id: DistributionKpiId;
  readonly recordKind: 'operational' | 'advisory';
  readonly value: string | null;
  readonly status: DistributionKpiStatus;
  readonly sourceEndpoint: string;
  readonly freshness: string | null;
  readonly explanation: string;
}

export interface DistributionSnapshotBundle {
  readonly transferPlans: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  readonly inTransit: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  readonly receivingExceptions: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  readonly availabilityDiagnostics: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  readonly vanLoadDiagnostics: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  readonly vehicleDiagnostics: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  readonly exceptionsDiagnostics: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>;
  readonly replenishmentAdvisory?: GenericAdvisoryResult | null;
  readonly vanLoadAdvisory?: GenericAdvisoryResult | null;
  readonly receivingReconciliation?: GenericAdvisoryResult | null;
  readonly vehicleReconciliation?: GenericAdvisoryResult | null;
  readonly freshnessValidation?: { readonly fresh: boolean; readonly planId: string } | null;
}

function mapResourceStatusToKpiStatus(
  state: DistributionResourceState<unknown>,
): DistributionKpiStatus {
  switch (state.status) {
    case 'loaded':
      return 'available';
    case 'loading':
      return 'loading';
    case 'unavailable_501':
      return 'unavailable';
    case 'auth_required_401':
      return 'auth_required';
    case 'forbidden_403':
      return 'denied';
    case 'conflict_409':
      return 'stale';
    default:
      return 'error';
  }
}

function countFromEnvelope(
  state: DistributionResourceState<PagedOperationalEnvelope<Record<string, unknown>>>,
  fallbackExplanation: string,
): { value: string | null; status: DistributionKpiStatus; freshness: string | null; explanation: string } {
  if (state.status === 'loaded' && state.data) {
    return {
      value: String(state.data.total),
      status: 'available',
      freshness: state.data.freshness ?? state.data.asOf ?? state.fetchedAt,
      explanation: `${state.data.source ?? 'Verified API response'}`,
    };
  }
  const status = mapResourceStatusToKpiStatus(state);
  return {
    value: null,
    status,
    freshness: null,
    explanation: state.error?.message ?? fallbackExplanation,
  };
}

export function buildDistributionKpis(bundle: DistributionSnapshotBundle): readonly DistributionKpiItem[] {
  const repVal =
    bundle.replenishmentAdvisory && typeof bundle.replenishmentAdvisory.outcome === 'string'
      ? bundle.replenishmentAdvisory.outcome
      : null;

  const vanLoadState = countFromEnvelope(
    bundle.vanLoadDiagnostics,
    'Persistent van-load readiness source is unavailable.',
  );

  const transferPlansState = countFromEnvelope(
    bundle.transferPlans,
    'Persistent transfer-plan repository is not configured (HTTP 501).',
  );
  const transferPlanStatus: DistributionKpiStatus =
    bundle.freshnessValidation?.fresh === false && transferPlansState.status === 'available'
      ? 'stale'
      : transferPlansState.status;

  const inTransitState = countFromEnvelope(
    bundle.inTransit,
    'Persistent in-transit custody store is not configured (HTTP 501).',
  );

  const receivingExcState = countFromEnvelope(
    bundle.receivingExceptions,
    'Persistent receiving-exception store is not configured (HTTP 501).',
  );

  const vehicleState = countFromEnvelope(
    bundle.vehicleDiagnostics,
    'Persistent vehicle-custody diagnostics store is not configured (HTTP 501).',
  );

  const exceptionsState = countFromEnvelope(
    bundle.exceptionsDiagnostics,
    'Persistent operational exceptions store is not configured (HTTP 501).',
  );

  const recReconDiscrepancies =
    bundle.receivingReconciliation && Array.isArray(bundle.receivingReconciliation.discrepancies)
      ? String(bundle.receivingReconciliation.discrepancies.length)
      : receivingExcState.value;

  const vehReconDiscrepancies =
    bundle.vehicleReconciliation && Array.isArray(bundle.vehicleReconciliation.discrepancies)
      ? String(bundle.vehicleReconciliation.discrepancies.length)
      : vehicleState.value;

  return Object.freeze([
    {
      id: 'replenishment_recommendations',
      recordKind: 'advisory',
      value: repVal,
      status: repVal ? 'available' : mapResourceStatusToKpiStatus(bundle.availabilityDiagnostics),
      sourceEndpoint: 'POST /api/distribution/planning/replenishment',
      freshness: repVal ? 'Session advisory evaluation' : null,
      explanation: repVal
        ? 'Advisory evaluation result (non-persistent).'
        : 'No verified replenishment evaluation loaded in this session.',
    },
    {
      id: 'transfer_plans_review',
      recordKind: 'advisory',
      value: transferPlansState.value,
      status: transferPlanStatus,
      sourceEndpoint: 'GET /api/distribution/planning/transfers',
      freshness: transferPlansState.freshness,
      explanation: transferPlansState.explanation,
    },
    {
      id: 'in_transit_quantities',
      recordKind: 'operational',
      value: inTransitState.value,
      status: inTransitState.status,
      sourceEndpoint: 'GET /api/distribution/custody/in-transit',
      freshness: inTransitState.freshness,
      explanation: inTransitState.explanation,
    },
    {
      id: 'pending_receiving_inspections',
      recordKind: 'operational',
      value: receivingExcState.value,
      status: receivingExcState.status,
      sourceEndpoint: 'GET /api/distribution/receiving/exceptions',
      freshness: receivingExcState.freshness,
      explanation: receivingExcState.explanation,
    },
    {
      id: 'receiving_discrepancies',
      recordKind: 'operational',
      value: recReconDiscrepancies,
      status:
        bundle.receivingReconciliation && Array.isArray(bundle.receivingReconciliation.discrepancies)
          ? 'available'
          : receivingExcState.status,
      sourceEndpoint: 'GET /api/distribution/receiving/exceptions',
      freshness: receivingExcState.freshness,
      explanation:
        bundle.receivingReconciliation && Array.isArray(bundle.receivingReconciliation.discrepancies)
          ? 'Derived from session receiving reconciliation check.'
          : receivingExcState.explanation,
    },
    {
      id: 'van_load_readiness',
      recordKind: 'advisory',
      value:
        bundle.vanLoadAdvisory && typeof bundle.vanLoadAdvisory.outcome === 'string'
          ? bundle.vanLoadAdvisory.outcome
          : vanLoadState.value,
      status:
        bundle.vanLoadAdvisory && typeof bundle.vanLoadAdvisory.outcome === 'string'
          ? 'available'
          : vanLoadState.status,
      sourceEndpoint: 'GET /api/distribution/diagnostics/van-loads',
      freshness: vanLoadState.freshness,
      explanation:
        bundle.vanLoadAdvisory && typeof bundle.vanLoadAdvisory.outcome === 'string'
          ? 'Advisory van-load planning evaluation (stock not reserved).'
          : vanLoadState.explanation,
    },
    {
      id: 'vehicle_stock_discrepancies',
      recordKind: 'operational',
      value: vehReconDiscrepancies,
      status:
        bundle.vehicleReconciliation && Array.isArray(bundle.vehicleReconciliation.discrepancies)
          ? 'available'
          : vehicleState.status,
      sourceEndpoint: 'GET /api/distribution/diagnostics/vehicles',
      freshness: vehicleState.freshness,
      explanation:
        bundle.vehicleReconciliation && Array.isArray(bundle.vehicleReconciliation.discrepancies)
          ? 'Derived from session vehicle stock conservation check.'
          : vehicleState.explanation,
    },
    {
      id: 'outstanding_returns',
      recordKind: 'operational',
      value: null,
      status:
        vehicleState.status === 'auth_required' || vehicleState.status === 'denied'
          ? vehicleState.status
          : 'unavailable',
      sourceEndpoint: 'GET /api/distribution/vehicles/:vehicleRefId/custody',
      freshness: null,
      explanation: 'No persistent returns queue endpoint is configured on the server.',
    },
    {
      id: 'unresolved_exceptions',
      recordKind: 'operational',
      value: exceptionsState.value,
      status: exceptionsState.status,
      sourceEndpoint: 'GET /api/distribution/diagnostics/exceptions',
      freshness: exceptionsState.freshness,
      explanation: exceptionsState.explanation,
    },
  ]);
}

// ============================================================================
// D. Unified Alert & Exception Center (Zero Fabrication, Deterministic Dedupe)
// ============================================================================

export type AlertSeverity = 'critical' | 'high' | 'warning' | 'info';

export type AlertCategory =
  | 'replenishment_shortage'
  | 'stale_transfer_plan'
  | 'transfer_custody_discrepancy'
  | 'receiving_discrepancy'
  | 'inspection_exception'
  | 'vehicle_capacity_issue'
  | 'van_load_shortage'
  | 'vehicle_stock_discrepancy'
  | 'return_reconciliation_issue'
  | 'offline_operation_conflict'
  | 'authorization_rejection'
  | 'unavailable_authoritative_data';

export const ALL_ALERT_CATEGORIES: readonly AlertCategory[] = Object.freeze([
  'replenishment_shortage',
  'stale_transfer_plan',
  'transfer_custody_discrepancy',
  'receiving_discrepancy',
  'inspection_exception',
  'vehicle_capacity_issue',
  'van_load_shortage',
  'vehicle_stock_discrepancy',
  'return_reconciliation_issue',
  'offline_operation_conflict',
  'authorization_rejection',
  'unavailable_authoritative_data',
]);

export const ALERT_CATEGORY_LABELS: Readonly<Record<AlertCategory, string>> = Object.freeze({
  replenishment_shortage: 'Replenishment Shortage',
  stale_transfer_plan: 'Stale Transfer Plan',
  transfer_custody_discrepancy: 'Transfer Custody Discrepancy',
  receiving_discrepancy: 'Receiving Discrepancy',
  inspection_exception: 'Inspection Exception',
  vehicle_capacity_issue: 'Vehicle Capacity Issue',
  van_load_shortage: 'Van-Load Shortage',
  vehicle_stock_discrepancy: 'Vehicle Stock Discrepancy',
  return_reconciliation_issue: 'Return Reconciliation Issue',
  offline_operation_conflict: 'Offline Operation Conflict',
  authorization_rejection: 'Authorization Rejection',
  unavailable_authoritative_data: 'Unavailable Authoritative Data',
});

export interface OperationalAlert {
  readonly id: string;
  readonly severity: AlertSeverity;
  readonly category: AlertCategory;
  readonly resourceRef: string;
  readonly description: string;
  readonly source: string;
  readonly timestamp: string | null;
  readonly freshness: string;
  readonly suggestedAction: string;
  readonly recordKind: 'operational' | 'advisory';
  readonly warehouseId?: string;
  readonly vehicleId?: string;
  readonly transferState?: string;
  readonly receivingState?: string;
  readonly dismissible: false;
}

const SEVERITY_RANK: Readonly<Record<AlertSeverity, number>> = {
  critical: 0,
  high: 1,
  warning: 2,
  info: 3,
};

function makeAlertId(category: AlertCategory, resourceRef: string, source: string, code: string): string {
  return `${category}|${resourceRef}|${source}|${code}`;
}

export function buildOperationalAlerts(params: {
  readonly resources: readonly DistributionResourceState<unknown>[];
  readonly extraAlerts?: readonly Omit<OperationalAlert, 'id' | 'dismissible'>[];
  readonly referenceTimestamp?: string | null;
}): readonly OperationalAlert[] {
  const dedupe = new Map<string, OperationalAlert>();
  const ts = params.referenceTimestamp ?? null;

  for (const res of params.resources) {
    if (res.status === 'unavailable_501') {
      const id = makeAlertId('unavailable_authoritative_data', res.sourceEndpoint, res.sourceEndpoint, '501');
      dedupe.set(id, {
        id,
        severity: 'warning',
        category: 'unavailable_authoritative_data',
        resourceRef: res.sourceEndpoint,
        description:
          res.error?.message ?? 'Authoritative persistent repository is not configured (HTTP 501).',
        source: 'P3.7.10 /api/distribution',
        timestamp: ts,
        freshness: 'Unavailable (not zero, not healthy)',
        suggestedAction: 'Configure the authoritative persistent repository before treating this domain as live.',
        recordKind: 'operational',
        dismissible: false,
      });
    } else if (res.status === 'auth_required_401' || res.status === 'forbidden_403') {
      const code = res.error?.reasonCode ?? String(res.error?.statusCode ?? res.status);
      const id = makeAlertId('authorization_rejection', res.sourceEndpoint, res.sourceEndpoint, code);
      dedupe.set(id, {
        id,
        severity: 'high',
        category: 'authorization_rejection',
        resourceRef: res.sourceEndpoint,
        description:
          res.error?.message ??
          (res.status === 'auth_required_401'
            ? 'Unauthenticated access rejected (HTTP 401).'
            : 'Unauthorized access rejected (HTTP 403).'),
        source: 'P3.7.10 /api/distribution',
        timestamp: ts,
        freshness: 'Enforced on last check',
        suggestedAction:
          res.status === 'auth_required_401'
            ? 'Verify server-side authentication session.'
            : 'Review role permissions and MW-GAP-10 warehouse allowlist grants on the server.',
        recordKind: 'operational',
        dismissible: false,
      });
    } else if (res.status === 'conflict_409') {
      const id = makeAlertId('stale_transfer_plan', res.sourceEndpoint, res.sourceEndpoint, '409');
      dedupe.set(id, {
        id,
        severity: 'high',
        category: 'stale_transfer_plan',
        resourceRef: res.sourceEndpoint,
        description: res.error?.message ?? 'Planning or operation conflict detected (HTTP 409).',
        source: 'P3.7.10 /api/distribution',
        timestamp: ts,
        freshness: 'Stale / conflict',
        suggestedAction: 'Re-evaluate advisory plan against the latest authoritative snapshot revision.',
        recordKind: 'advisory',
        dismissible: false,
      });
    } else if (res.status === 'malformed_response' || res.status === 'network_error' || res.status === 'server_error') {
      const code = res.error?.apiCode ?? res.status;
      const id = makeAlertId('unavailable_authoritative_data', res.sourceEndpoint, res.sourceEndpoint, code);
      dedupe.set(id, {
        id,
        severity: 'high',
        category: 'unavailable_authoritative_data',
        resourceRef: res.sourceEndpoint,
        description: res.error?.message ?? 'Failed to retrieve authoritative data.',
        source: 'P3.7.10 /api/distribution',
        timestamp: ts,
        freshness: 'Unverifiable',
        suggestedAction: 'Inspect API availability and retry after verifying response schema.',
        recordKind: 'operational',
        dismissible: false,
      });
    }
  }

  for (const raw of params.extraAlerts ?? []) {
    const id = makeAlertId(raw.category, raw.resourceRef, raw.source, raw.description.slice(0, 48));
    if (!dedupe.has(id)) {
      dedupe.set(id, {
        ...raw,
        id,
        dismissible: false,
      });
    }
  }

  return Object.freeze(
    Array.from(dedupe.values()).sort((a, b) => {
      const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
      if (sevDiff !== 0) return sevDiff;
      const catDiff = a.category.localeCompare(b.category);
      if (catDiff !== 0) return catDiff;
      return a.id.localeCompare(b.id);
    }),
  );
}

export interface DistributionFilterCriteria {
  readonly warehouseId: string;
  readonly vehicleId: string;
  readonly transferState: string;
  readonly receivingState: string;
  readonly category: string;
  readonly severity: string;
  readonly freshness: string;
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly page: number;
  readonly pageSize: number;
}

export const DEFAULT_DISTRIBUTION_FILTERS: DistributionFilterCriteria = Object.freeze({
  warehouseId: '',
  vehicleId: '',
  transferState: '',
  receivingState: '',
  category: '',
  severity: '',
  freshness: '',
  dateFrom: '',
  dateTo: '',
  page: 1,
  pageSize: 25,
});

export function filterAndPaginateAlerts(
  alerts: readonly OperationalAlert[],
  filters: DistributionFilterCriteria,
): {
  readonly filtered: readonly OperationalAlert[];
  readonly pageItems: readonly OperationalAlert[];
  readonly total: number;
  readonly totalPages: number;
  readonly safePage: number;
} {
  const safePageSize = Math.max(1, Math.min(100, filters.pageSize || 25));
  const whQuery = filters.warehouseId.trim().toLowerCase();
  const vehQuery = filters.vehicleId.trim().toLowerCase();
  const trQuery = filters.transferState.trim().toLowerCase();
  const recQuery = filters.receivingState.trim().toLowerCase();
  const freshQuery = filters.freshness.trim().toLowerCase();

  const filtered = alerts.filter((alert) => {
    if (filters.category && alert.category !== filters.category) return false;
    if (filters.severity && alert.severity !== filters.severity) return false;
    if (whQuery && !(alert.warehouseId?.toLowerCase().includes(whQuery) || alert.resourceRef.toLowerCase().includes(whQuery))) {
      return false;
    }
    if (vehQuery && !(alert.vehicleId?.toLowerCase().includes(vehQuery) || alert.resourceRef.toLowerCase().includes(vehQuery))) {
      return false;
    }
    if (trQuery && !(alert.transferState?.toLowerCase() === trQuery)) return false;
    if (recQuery && !(alert.receivingState?.toLowerCase() === recQuery)) return false;
    if (freshQuery && !alert.freshness.toLowerCase().includes(freshQuery)) return false;
    if (filters.dateFrom && alert.timestamp && alert.timestamp.slice(0, 10) < filters.dateFrom) return false;
    if (filters.dateTo && alert.timestamp && alert.timestamp.slice(0, 10) > filters.dateTo) return false;
    return true;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const safePage = Math.max(1, Math.min(totalPages, filters.page || 1));
  const start = (safePage - 1) * safePageSize;
  const pageItems = filtered.slice(start, start + safePageSize);

  return {
    filtered,
    pageItems,
    total,
    totalPages,
    safePage,
  };
}
