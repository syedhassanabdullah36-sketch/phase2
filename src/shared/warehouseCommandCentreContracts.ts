/**
 * P7.17 — Read-Only Warehouse Command Centre & Operational Analytics Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.3, P3.4, P3.5,
 * P6, and P7.03–P7.16 identities without creating any competing stock balance,
 * reservation, demand, or live-data authority.
 *
 * REPOSITORY TRUTH & STRICT NON-CLAIMS:
 * - NO live PostgreSQL, SQLite, or real-time streaming analytics store exists (`RC-DB-01`).
 * - Analytics are strictly READ-ONLY; zero posting, adjustment, reservation,
 *   financial, or workflow-state mutation capability.
 * - Never derives authoritative stock balances from dashboard aggregates.
 * - Never double-counts reserved, allocated, picked, staged, or in-transit quantities.
 * - Never coerces missing/unavailable data to `0`.
 * - Never presents estimated/stale/conflicting metrics as verified facts.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchLifecycleStatus, ExpiryClassification } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { CycleCountVarianceKind } from './warehouseCycleCountContracts.ts';
import type { OfflineSyncStatus } from './warehouseOfflineSyncContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type {
  WarehouseTaskId,
  WarehouseTaskKind,
  WarehouseTaskStatus,
} from './warehouseWorkflowContracts.ts';

export const WAREHOUSE_COMMAND_CENTRE_CONTRACT_VERSION = 'p7.17.v1' as const;
export const WAREHOUSE_COMMAND_CENTRE_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_ANALYTICS_RECORDS_PER_SOURCE = 2_000 as const;

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policies
// ---------------------------------------------------------------------------

export const WAREHOUSE_COMMAND_CENTRE_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  isReadOnlyAnalytics: true as const,
  ownsStockBalances: false as const,
  derivesAuthoritativeStockBalances: false as const,
  mutatesStockLedger: false as const,
  mutatesReservations: false as const,
  mutatesDemand: false as const,
  mutatesWorkflowState: false as const,
  executesFinancialAction: false as const,
  interpretsMissingAsZero: false as const,
  presentsEstimatesAsFacts: false as const,
  doubleCountsBuckets: false as const,
  liveDatabaseBacked: false as const,
  realTimeVerified: false as const,
  allowsAiMutations: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  soleWarehouseWorkflowAuthority: 'P7_WarehouseOperations' as const,
});

export const UNRESOLVED_COMMAND_CENTRE_POLICY_DECISIONS = Object.freeze([
  'analytics_freshness_sla_seconds_policy',
  'task_overdue_threshold_seconds_policy',
  'near_expiry_threshold_days_policy',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P7-OD-03_cycle_count_variance_approval_thresholds',
  'RC-DB-01_no_live_postgresql_driver_or_schema',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum CommandCentreErrorCode {
  MalformedInput = 'WH_CCX_MALFORMED_INPUT',
  HostileInput = 'WH_CCX_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_CCX_FORGED_CLIENT_CLAIM',
  MutationForbidden = 'WH_CCX_MUTATION_FORBIDDEN',
  UnverifiedTenantContext = 'WH_CCX_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_CCX_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_CCX_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_CCX_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_CCX_PERMISSION_DENIED',
  DuplicateRecord = 'WH_CCX_DUPLICATE_RECORD',
  InvalidWorkflowState = 'WH_CCX_INVALID_WORKFLOW_STATE',
  ConflictingSnapshot = 'WH_CCX_CONFLICTING_SNAPSHOT',
  BucketDoubleCount = 'WH_CCX_BUCKET_DOUBLE_COUNT',
  QuantityOutOfRange = 'WH_CCX_QUANTITY_OUT_OF_RANGE',
  InvalidTimestamp = 'WH_CCX_INVALID_TIMESTAMP',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
}

// ---------------------------------------------------------------------------
// Data Quality, Freshness & Metric Wrapper Semantics
// ---------------------------------------------------------------------------

export type DataAvailabilityState =
  | 'available'
  | 'empty'
  | 'partial'
  | 'stale'
  | 'unavailable'
  | 'conflicting';

export type DataFreshnessState = 'fresh' | 'stale' | 'unknown' | 'unavailable';

export type MetricStatus =
  | 'verified'
  | 'partial'
  | 'stale'
  | 'unavailable'
  | 'conflicting';

/**
 * Explicit metric envelope distinguishing verified values (including genuine `0`)
 * from missing, stale, partial, or conflicting data (`value: null`).
 */
export interface MetricValue<T> {
  readonly status: MetricStatus;
  readonly value: T | null;
  readonly reason: string | null;
}

export interface AnalyticsSourceEnvelope<TRecord> {
  readonly sourceId: string;
  readonly tenantId: TenantId;
  readonly availability: 'available' | 'partial' | 'unavailable';
  readonly snapshotId: string | null;
  readonly snapshotVersion: number | null;
  readonly lastVerifiedUpdatedAtUtc: string | null;
  readonly conflictingSnapshotDetected: boolean;
  readonly isAuthoritativeLiveDb: false;
  /** `null` when unavailable; `[]` ONLY when genuinely empty. */
  readonly records: readonly TRecord[] | null;
}

export interface SourceQualityReport {
  readonly sourceId: string;
  readonly availability: DataAvailabilityState;
  readonly freshness: DataFreshnessState;
  readonly snapshotId: string | null;
  readonly snapshotVersion: number | null;
  readonly lastVerifiedUpdatedAtUtc: string | null;
  readonly ageSeconds: number | null;
  /** `null` when source is unavailable; `0` ONLY when genuinely empty. */
  readonly recordCount: number | null;
  readonly isEmpty: boolean | null;
  readonly conflictsDetected: boolean;
  readonly isAuthoritativeLiveDb: false;
}

// ---------------------------------------------------------------------------
// Input Record Shapes (Read-Only Operational Projections)
// ---------------------------------------------------------------------------

export interface CommandCentreTaskRecord {
  readonly taskId: WarehouseTaskId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly taskKind: WarehouseTaskKind;
  readonly status: WarehouseTaskStatus;
  /** Workflow-specific state validated against canonical P7.06 enum for `taskKind`. */
  readonly workflowState: string;
  readonly createdAtUtc: string | null;
  readonly startedAtUtc: string | null;
  readonly completedAtUtc: string | null;
  readonly dueAtUtc: string | null;
  readonly isConflicted: boolean;
  readonly offlineSyncStatus: OfflineSyncStatus | null;
}

export type CommandCentreExceptionCategory =
  | 'batch_expiry_alert'
  | 'quarantined_stock'
  | 'damaged_stock'
  | 'recall_exception'
  | 'cycle_count_discrepancy'
  | 'reconciliation_unresolved';

export interface CommandCentreExceptionRecord {
  readonly exceptionId: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly category: CommandCentreExceptionCategory;
  readonly expiryClassification: ExpiryClassification | null;
  readonly batchLifecycleStatus: BatchLifecycleStatus | null;
  readonly varianceKind: CycleCountVarianceKind | null;
  readonly quantityScaled: string | null;
  readonly resolved: boolean;
  readonly createdAtUtc: string | null;
  readonly overlapFlagDetected: boolean;
}

/**
 * Non-authoritative operational bucket projection (exact scaled BigInt strings).
 * Enforces `reserved >= allocated >= picked >= staged >= 0` and keeps
 * `inTransit`, `quarantined`, and `damaged` explicitly separate.
 */
export interface CommandCentreBucketProjectionRecord {
  readonly projectionId: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly reservedQtyScaled: string;
  readonly allocatedQtyScaled: string;
  readonly pickedQtyScaled: string;
  readonly stagedQtyScaled: string;
  readonly inTransitQtyScaled: string;
  readonly quarantinedQtyScaled: string;
  readonly damagedQtyScaled: string;
  readonly overlapFlagDetected: boolean;
}

// ---------------------------------------------------------------------------
// Query Request & Command Centre Snapshot Output
// ---------------------------------------------------------------------------

export interface CommandCentreQueryRequest {
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly requestedWarehouseIds: readonly WarehouseId[];
  /** Strict ISO-8601 UTC reference time (zero system clock). */
  readonly evaluationTimeUtc: string;
  /** Explicit freshness SLA in seconds; `null` leaves freshness `'unknown'` (never guessed). */
  readonly maxFreshnessAgeSecondsPolicy: number | null;
  readonly tasksSource: AnalyticsSourceEnvelope<CommandCentreTaskRecord>;
  readonly exceptionsSource: AnalyticsSourceEnvelope<CommandCentreExceptionRecord>;
  readonly quantitiesSource: AnalyticsSourceEnvelope<CommandCentreBucketProjectionRecord>;
}

export interface OperationalOverviewMetrics {
  readonly tasksByWorkflowKind: MetricValue<Readonly<Record<WarehouseTaskKind, number>>>;
  readonly tasksByStatus: MetricValue<Readonly<Record<WarehouseTaskStatus, number>>>;
  readonly receivingWorkloadCount: MetricValue<number>;
  readonly putawayWorkloadCount: MetricValue<number>;
  readonly pickingWorkloadCount: MetricValue<number>;
  readonly packingDispatchWorkloadCount: MetricValue<number>;
  readonly transferWorkloadCount: MetricValue<number>;
  readonly cycleCountWorkloadCount: MetricValue<number>;
  readonly pendingCount: MetricValue<number>;
  readonly blockedCount: MetricValue<number>;
  readonly conflictedCount: MetricValue<number>;
  readonly overdueCount: MetricValue<number>;
}

export interface ExceptionVisibilityMetrics {
  readonly expiryAlertsCount: MetricValue<number>;
  readonly quarantinedExceptionsCount: MetricValue<number>;
  readonly damagedExceptionsCount: MetricValue<number>;
  readonly recallExceptionsCount: MetricValue<number>;
  readonly cycleCountDiscrepanciesCount: MetricValue<number>;
  readonly unresolvedReconciliationCount: MetricValue<number>;
  readonly reservedQtyScaled: MetricValue<string>;
  readonly allocatedQtyScaled: MetricValue<string>;
  readonly pickedQtyScaled: MetricValue<string>;
  readonly stagedQtyScaled: MetricValue<string>;
  readonly inTransitQtyScaled: MetricValue<string>;
  readonly quarantinedQtyScaled: MetricValue<string>;
  readonly damagedQtyScaled: MetricValue<string>;
}

export interface OperationalPerformanceMetrics {
  readonly completedTaskCount: MetricValue<number>;
  readonly backlogTaskCount: MetricValue<number>;
  /** Exact integer basis points (`completed * 10000 / total`); zero floats. */
  readonly completionRateBasisPoints: MetricValue<number>;
  /** Exact integer floor average of open task ages in seconds (valid timestamps only). */
  readonly averageOpenTaskAgeSeconds: MetricValue<number>;
  /** Exact integer floor average of `completedAt - startedAt` in seconds (valid timestamps only). */
  readonly averageProcessingDurationSeconds: MetricValue<number>;
  readonly excludedInvalidTimestampCount: number;
  readonly workloadByWarehouse: MetricValue<Readonly<Record<string, number>>>;
}

export interface WarehouseCommandCentreSnapshot {
  readonly ok: boolean;
  readonly code: CommandCentreErrorCode | null;
  readonly reason: string;
  readonly contractVersion: typeof WAREHOUSE_COMMAND_CENTRE_CONTRACT_VERSION;
  readonly evaluationTimeUtc: string;
  readonly authorizedWarehouseIds: readonly WarehouseId[];
  readonly overview: OperationalOverviewMetrics | null;
  readonly exceptions: ExceptionVisibilityMetrics | null;
  readonly performance: OperationalPerformanceMetrics | null;
  readonly dataQuality: readonly SourceQualityReport[];
  readonly isReadOnly: true;
  readonly derivesAuthoritativeStockBalances: false;
  readonly mutatesStockLedger: false;
  readonly mutatesReservations: false;
  readonly mutatesDemand: false;
  readonly mutatesWorkflowState: false;
  readonly liveDatabaseBacked: false;
  readonly warehousePostingEnabled: false;
}

export interface CommandCentreReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_COMMAND_CENTRE_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_COMMAND_CENTRE_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_COMMAND_CENTRE_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
