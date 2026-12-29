/**
 * P8.17 — Delivery Command Centre & Operational Analytics Contracts.
 *
 * Pure, DB-agnostic, immutable, versioned, tenant-scoped read-model contracts
 * providing read-only operational visibility across P8.09–P8.16 delivery
 * operations without becoming a transactional, inventory, identity, or
 * financial posting authority.
 *
 * REPOSITORY TRUTH & STRICT NON-CLAIMS:
 * - NO live PostgreSQL, SQLite, streaming analytics store, GPS telemetry,
 *   distance/ETA provider, or authenticated query endpoint exists.
 * - Reuses P7.17 `MetricValue`, `AnalyticsSourceEnvelope`, `SourceQualityReport`,
 *   `DataAvailabilityState`, `DataFreshnessState`, and `MetricStatus`.
 * - Missing/unavailable source datasets NEVER coerce to `0` — they remain
 *   explicitly `unavailable` with `value: null`.
 * - Zero GPS, ETA, distance, or financial-posting fabrication.
 * - Alerts are strictly advisory; zero automatic assignment, approval, stock
 *   movement, receipt, refund, or settlement capability.
 * - `NO_AI` enforced for all consequential access/decisions.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { SupportedCostCurrency } from './costEvidenceContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type CollectionDeclarationId,
  type DeliveryAttemptId,
  type DeliveryReconciliationStatus,
  type DeliveryStopStatus,
  type DeliveryTripId,
  type DeliveryTripStatus,
  type DeliveryTripStopId,
  type DriverSettlementId,
  type PodRecordId,
  type PodStatus,
} from './deliveryContracts.ts';
import type { DeliveryOfflineReplayStatus } from './deliveryOfflineContracts.ts';
import type { ReconciliationVarianceCategory } from './deliveryReconciliationContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import type { DriverAssignmentRefId } from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type {
  AnalyticsSourceEnvelope,
  MetricStatus,
  MetricValue,
  SourceQualityReport,
} from './warehouseCommandCentreContracts.ts';

export const DELIVERY_COMMAND_CENTRE_VERSION = 'p8.17.v1' as const;
export const DELIVERY_COMMAND_CENTRE_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_DELIVERY_ANALYTICS_RECORDS_PER_SOURCE = 2_000 as const;

export const DELIVERY_COMMAND_CENTRE_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  isReadOnlyAnalytics: true as const,
  liveDatabaseBacked: false as const,
  realTimeVerified: false as const,
  hasGpsTelemetry: false as const,
  hasEtaOrDistanceProvider: false as const,
  hasFinancialPostingAuthority: false as const,
  mutatesSourceRecords: false as const,
  mutatesInventoryOrReservations: false as const,
  issuesReceiptOrRefundOrSettlement: false as const,
  interpretsUnavailableAsZero: false as const,
  autoAssignsOrApprovesAlerts: false as const,
  enablesWarehousePosting: false as const,
  mutatesP3P5P6P7Authority: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
});

export const REQUIRED_LIVE_COMMAND_CENTRE_ADAPTERS = Object.freeze([
  'postgresql_read_replica_or_projected_views',
  'tenant_scoped_authenticated_query_api_MW_GAP_10',
  'p6_payment_receipt_and_ar_read_model_adapter',
  'p7_warehouse_return_receipt_read_model_adapter',
  'durable_offline_queue_backlog_adapter',
  'optional_gps_telematics_provider_not_present',
] as const);

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryCommandCentreErrorCode {
  AuthUnavailable = 'DLV_CCX_AUTH_UNAVAILABLE',
  PermissionDenied = 'DLV_CCX_PERMISSION_DENIED',
  AiActorForbidden = 'DLV_CCX_AI_ACTOR_FORBIDDEN',
  UntrustedClientClaim = 'DLV_CCX_UNTRUSTED_CLIENT_CLAIM',
  CrossTenantDenied = 'DLV_CCX_CROSS_TENANT_DENIED',
  InvalidWindow = 'DLV_CCX_INVALID_WINDOW',
  InvalidAmount = 'DLV_CCX_INVALID_AMOUNT',
  FloatingPointForbidden = 'DLV_CCX_FLOATING_POINT_FORBIDDEN',
  CurrencyMismatch = 'DLV_CCX_CURRENCY_MISMATCH',
  InvalidQuantity = 'DLV_CCX_INVALID_QUANTITY',
  DuplicateRecordDetected = 'DLV_CCX_DUPLICATE_RECORD',
  SourceLimitExceeded = 'DLV_CCX_SOURCE_LIMIT_EXCEEDED',
  StaleSourceData = 'DLV_CCX_STALE_SOURCE_DATA',
  SourceUnavailable = 'DLV_CCX_SOURCE_UNAVAILABLE',
  ConflictingSourceSnapshot = 'DLV_CCX_CONFLICTING_SNAPSHOT',
}

export interface DeliveryCommandCentreIssue {
  readonly code: DeliveryCommandCentreErrorCode;
  readonly severity: 'error' | 'warning';
  readonly sourceId: string | null;
  readonly message: string;
}

// ---------------------------------------------------------------------------
// Metric Definition Wrapper (Explicit Numerator, Denominator, Unit)
// ---------------------------------------------------------------------------

export type DeliveryMetricUnit =
  | 'count'
  | 'basis_points'
  | 'scaled_qty_1000'
  | 'paisa_pkr';

export type DeliveryRatioAvailability = MetricStatus | 'not_applicable';

export interface DeliveryRatioMetric {
  readonly metricId: string;
  readonly status: DeliveryRatioAvailability;
  readonly numerator: bigint | null;
  readonly denominator: bigint | null;
  readonly unit: 'basis_points';
  /** Exact integer basis points (`numerator * 10000n / denominator`), null if unavailable/N/A. */
  readonly basisPoints: number | null;
  readonly reason: string | null;
}

// ---------------------------------------------------------------------------
// Read-Model Input Record Contracts (Tenant-Scoped, Event-Time Tagged)
// ---------------------------------------------------------------------------

export type DeliveryOutcomeBucket =
  | 'delivered'
  | 'partial'
  | 'failed'
  | 'rescheduled'
  | 'cancelled_pre_dispatch'
  | 'unresolved';

export interface DeliveryTripAnalyticsRecord {
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly status: DeliveryTripStatus;
  readonly plannedStopCount: number;
  readonly completedStopCount: number;
  readonly assignmentRefId: DriverAssignmentRefId | null;
  readonly driverActorId: ActorId | null;
  readonly vehicleRefId: VehicleRefId | null;
  readonly hasUnresolvedException: boolean;
  readonly isDelayed: boolean;
  readonly eventOccurredAtUtc: string;
}

export interface DeliveryStopAnalyticsRecord {
  readonly stopId: DeliveryTripStopId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly status: DeliveryStopStatus;
  readonly outcomeBucket: DeliveryOutcomeBucket;
  readonly latestAttemptId: DeliveryAttemptId | null;
  readonly podRecordId: PodRecordId | null;
  readonly podStatus: PodStatus | null;
  readonly isDisputed: boolean;
  readonly eventOccurredAtUtc: string;
}

export interface DeliveryAttemptAnalyticsRecord {
  readonly attemptId: DeliveryAttemptId;
  readonly stopId: DeliveryTripStopId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly attemptNumber: number;
  readonly outcomeBucket: DeliveryOutcomeBucket;
  readonly isReplayedDuplicate: boolean;
  readonly eventOccurredAtUtc: string;
}

export interface PodAnalyticsRecord {
  readonly podRecordId: PodRecordId;
  readonly stopId: DeliveryTripStopId;
  readonly attemptId: DeliveryAttemptId;
  readonly tenantId: TenantId;
  readonly status: PodStatus;
  readonly eventOccurredAtUtc: string;
}

export interface ReturnAnalyticsRecord {
  readonly returnRecordId: string;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly driverDeclaredReturnQty: ScaledQuantity;
  /** Null when warehouse physical receipt has NOT occurred. */
  readonly warehousePhysicallyReceivedReturnQty: ScaledQuantity | null;
  readonly disputedQty: ScaledQuantity;
  readonly unresolvedQty: ScaledQuantity;
  readonly eventOccurredAtUtc: string;
}

export interface CollectionAnalyticsRecord {
  readonly declarationId: CollectionDeclarationId;
  readonly tripId: DeliveryTripId;
  readonly settlementId: DriverSettlementId | null;
  readonly tenantId: TenantId;
  readonly currency: SupportedCostCurrency;
  readonly expectedAmountPaisa: PaisaAmount;
  readonly declaredAmountPaisa: PaisaAmount;
  readonly verifiedAmountPaisa: PaisaAmount | null;
  /** Strictly null while P6 posting authority is unavailable. */
  readonly postedAmountPaisa: PaisaAmount | null;
  readonly eventOccurredAtUtc: string;
}

export interface ReconciliationAnalyticsRecord {
  readonly reconciliationId: string;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly status: DeliveryReconciliationStatus;
  readonly unresolvedVarianceCount: number;
  readonly varianceCategories: readonly ReconciliationVarianceCategory[];
  readonly eventOccurredAtUtc: string;
}

export interface OfflineOpAnalyticsRecord {
  readonly operationId: string;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly replayStatus: DeliveryOfflineReplayStatus;
  readonly blocked: boolean;
  readonly eventOccurredAtUtc: string;
}

export interface DriverVehicleWorkloadRecord {
  readonly assignmentRefId: DriverAssignmentRefId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly driverActorId: ActorId;
  readonly vehicleRefId: VehicleRefId;
  readonly authoritativeRefVerified: boolean;
  readonly assignedStopCount: number;
  readonly eventOccurredAtUtc: string;
}

// ---------------------------------------------------------------------------
// Query Input & Source Bundle
// ---------------------------------------------------------------------------

export interface DeliveryCommandCentreSources {
  readonly trips: AnalyticsSourceEnvelope<DeliveryTripAnalyticsRecord>;
  readonly stops: AnalyticsSourceEnvelope<DeliveryStopAnalyticsRecord>;
  readonly attempts: AnalyticsSourceEnvelope<DeliveryAttemptAnalyticsRecord>;
  readonly pods: AnalyticsSourceEnvelope<PodAnalyticsRecord>;
  readonly returns: AnalyticsSourceEnvelope<ReturnAnalyticsRecord>;
  readonly collections: AnalyticsSourceEnvelope<CollectionAnalyticsRecord>;
  readonly reconciliations: AnalyticsSourceEnvelope<ReconciliationAnalyticsRecord>;
  readonly offlineOps: AnalyticsSourceEnvelope<OfflineOpAnalyticsRecord>;
  readonly assignments: AnalyticsSourceEnvelope<DriverVehicleWorkloadRecord>;
}

export interface DeliveryCommandCentreAuthContext {
  readonly authResolverAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly untrustedClientClaims?: {
    readonly assertedTenantId?: string;
    readonly assertedRoleIds?: readonly string[];
    readonly bypassAuth?: boolean;
  } | null;
}

export interface ComputeDeliveryCommandCentreInput {
  readonly calculationId: string;
  readonly tenantId: TenantId;
  readonly windowStartUtc: string;
  readonly windowEndUtc: string;
  /** Explicit reporting cutoff timestamp (event time vs reporting time). */
  readonly reportingAsOfUtc: string;
  readonly maxFreshnessAgeSeconds: number;
  readonly p6PaymentsPostingAvailable: boolean;
  readonly sources: DeliveryCommandCentreSources;
  readonly auth: DeliveryCommandCentreAuthContext;
}

// ---------------------------------------------------------------------------
// Advisory Alerts (Zero Automatic Assignment / Approval / Posting)
// ---------------------------------------------------------------------------

export type DeliveryAlertCategory =
  | 'delayed_or_unresolved_trips'
  | 'failed_or_partial_concentration'
  | 'missing_or_unverified_pod'
  | 'return_quantity_discrepancy'
  | 'cash_collection_variance'
  | 'reconciliation_exception'
  | 'offline_replay_backlog_or_blocked'
  | 'stale_or_unavailable_source_data';

export type DeliveryAlertSeverity = 'info' | 'warning' | 'critical';

export interface DeliveryAdvisoryAlert {
  readonly alertId: string;
  readonly category: DeliveryAlertCategory;
  readonly severity: DeliveryAlertSeverity;
  readonly sourceId: string;
  readonly message: string;
  readonly advisoryOnly: true;
  readonly autoActionTaken: false;
}

// ---------------------------------------------------------------------------
// Separated Read-Model Summaries & Snapshot Output
// ---------------------------------------------------------------------------

export interface DeliveryExecutionMetrics {
  readonly totalTrips: MetricValue<bigint>;
  readonly delayedTrips: MetricValue<bigint>;
  readonly unresolvedTrips: MetricValue<bigint>;
  readonly totalPlannedStops: MetricValue<bigint>;
  readonly deliveredStops: MetricValue<bigint>;
  readonly partialStops: MetricValue<bigint>;
  readonly failedStops: MetricValue<bigint>;
  readonly rescheduledStops: MetricValue<bigint>;
  readonly cancelledPreDispatchStops: MetricValue<bigint>;
  readonly unresolvedStops: MetricValue<bigint>;
  readonly disputedStops: MetricValue<bigint>;
  readonly uniqueAttempts: MetricValue<bigint>;
  readonly excludedReplayedAttempts: MetricValue<bigint>;
  /** Numerator: verified delivered stops (excludes unresolved/partial/failed/rescheduled/disputed). Denominator: eligible planned stops (excludes cancelled_pre_dispatch). */
  readonly cleanDeliveryCompletionRate: DeliveryRatioMetric;
}

export interface PodEvidenceMetrics {
  readonly totalPods: MetricValue<bigint>;
  readonly verifiedPods: MetricValue<bigint>;
  readonly missingOrUnverifiedPods: MetricValue<bigint>;
  readonly disputedOrRejectedPods: MetricValue<bigint>;
  readonly podVerificationRate: DeliveryRatioMetric;
}

export interface ReturnSummaryMetrics {
  readonly totalDriverDeclaredReturnQty: MetricValue<bigint>;
  readonly totalWarehousePhysicallyReceivedReturnQty: MetricValue<bigint>;
  readonly totalDisputedReturnQty: MetricValue<bigint>;
  readonly totalUnresolvedReturnQty: MetricValue<bigint>;
  readonly declaredMinusReceivedDeltaQty: MetricValue<bigint>;
}

export interface CollectionSummaryMetrics {
  readonly currency: SupportedCostCurrency | null;
  readonly totalExpectedPaisa: MetricValue<bigint>;
  readonly totalDeclaredPaisa: MetricValue<bigint>;
  readonly totalVerifiedPaisa: MetricValue<bigint>;
  readonly totalPostedPaisa: MetricValue<bigint>;
  /** Exact BigInt paisa: Declared - Verified. */
  readonly declaredMinusVerifiedVariancePaisa: MetricValue<bigint>;
}

export interface ReconciliationSummaryMetrics {
  readonly totalReconciliations: MetricValue<bigint>;
  readonly balancedCount: MetricValue<bigint>;
  readonly unresolvedDiscrepancyCount: MetricValue<bigint>;
  readonly incompleteCount: MetricValue<bigint>;
  readonly totalUnresolvedVariances: MetricValue<bigint>;
}

export interface OfflineBacklogMetrics {
  readonly totalOfflineOps: MetricValue<bigint>;
  readonly awaitingReplayCount: MetricValue<bigint>;
  readonly blockedOrConflictedCount: MetricValue<bigint>;
  readonly interruptedCount: MetricValue<bigint>;
  readonly retryExhaustedCount: MetricValue<bigint>;
}

export interface DriverWorkloadSummaryItem {
  readonly driverActorId: ActorId;
  readonly vehicleRefId: VehicleRefId;
  readonly verifiedTripCount: bigint;
  readonly assignedStopCount: bigint;
}

export interface WorkloadVisibilityMetrics {
  readonly status: MetricStatus;
  readonly verifiedAssignments: readonly DriverWorkloadSummaryItem[] | null;
  readonly unverifiedAssignmentCount: bigint | null;
  readonly reason: string | null;
}

export interface UnavailableExternalTelemetry {
  readonly gpsTelemetry: 'unavailable';
  readonly etaProvider: 'unavailable';
  readonly distanceProvider: 'unavailable';
}

export interface DeliveryCommandCentreSnapshot {
  readonly contractVersion: typeof DELIVERY_COMMAND_CENTRE_VERSION;
  readonly calculationId: string;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly tenantId: TenantId;
  readonly windowStartUtc: string;
  readonly windowEndUtc: string;
  readonly reportingAsOfUtc: string;
  readonly authorized: boolean;
  readonly sourceQualityReports: readonly SourceQualityReport[];
  readonly execution: DeliveryExecutionMetrics;
  readonly podEvidence: PodEvidenceMetrics;
  readonly returns: ReturnSummaryMetrics;
  readonly collections: CollectionSummaryMetrics;
  readonly reconciliations: ReconciliationSummaryMetrics;
  readonly offlineBacklog: OfflineBacklogMetrics;
  readonly workload: WorkloadVisibilityMetrics;
  readonly externalTelemetry: UnavailableExternalTelemetry;
  readonly advisoryAlerts: readonly DeliveryAdvisoryAlert[];
  readonly issues: readonly DeliveryCommandCentreIssue[];
  readonly requiredLiveAdapters: readonly string[];
  readonly isReadOnlyAnalytics: true;
  readonly liveDatabaseBacked: false;
  readonly realTimeVerified: false;
  readonly hasGpsTelemetry: false;
  readonly hasEtaOrDistanceProvider: false;
  readonly hasFinancialPostingAuthority: false;
  readonly mutatesSourceRecords: false;
  readonly mutatesInventoryOrReservations: false;
  readonly issuesReceiptOrRefundOrSettlement: false;
  readonly interpretsUnavailableAsZero: false;
  readonly autoAssignsOrApprovesAlerts: false;
  readonly enablesWarehousePosting: false;
  readonly mutatesP3P5P6P7Authority: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
}
