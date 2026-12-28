/**
 * P7.09 — Location-Level Inventory Visibility & Read-Only Reconciliation Contracts.
 *
 * Pure, DB-agnostic, isomorphic read-model and reconciliation contracts
 * combining P7 metadata-only `StockPlacementRecord` references with canonical
 * P3.3 authoritative stock records without creating a second inventory ledger.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` / `StockLedgerRepository` remains SOLE quantity authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE sales demand authority.
 * - NEVER infers authoritative stock quantity from `StockPlacementRecord` metadata.
 * - Missing, stale, incomplete, or ambiguous evidence remains explicitly
 *   `unavailable` / `unknown` / `ambiguous_version` — NEVER silently coerced to `0`.
 * - Reconciliation is strictly read-only: zero automatic correction, adjustment,
 *   stock movement, or posting.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { ProjectedWarehousePositionRecord } from '../../server/modules/core-distribution/inventory/warehouseProjection.ts';
import type { BatchId, BatchLifecycleStatus } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { PackagingId, SerializedRational, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import type {
  InventoryTransactionId,
  StockBalanceRecord,
  StockMovementId,
  StockMovementRecord,
  StockTransactionRecord,
} from './inventory.ts';
import type { AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type {
  WarehouseLocationId,
  WarehouseLocationRecord,
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
} from './warehouseLocationContracts.ts';
import type { StockPlacementId, StockPlacementRecord } from './warehousePutawayContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type {
  StockBatchRef,
  StockExpiryMetadata,
  StockPackagingRef,
} from './warehouseStockDimensions.ts';

export const WAREHOUSE_VISIBILITY_CONTRACT_VERSION = 'p7.09.v1' as const;
export const MAX_VISIBILITY_RECORDS_PER_QUERY = 2_000 as const;

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Open Policies
// ---------------------------------------------------------------------------

export const WAREHOUSE_VISIBILITY_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false as const,
  isInventoryLedger: false as const,
  isReservationAuthority: false as const,
  infersQuantityFromPlacement: false as const,
  coercesMissingDataToZero: false as const,
  autoCorrectsStockOrPlacement: false as const,
  modifiesStockLedger: false as const,
  invokesStockLedgerService: false as const,
  mutatesReservations: false as const,
  isPersisted: false as const,
  liveDatabaseReconciliationVerified: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

// ---------------------------------------------------------------------------
// Error Codes & Explicit Data-Quality Enums
// ---------------------------------------------------------------------------

export enum LocationVisibilityErrorCode {
  MalformedInput = 'WH_VIS_MALFORMED_INPUT',
  HostileInput = 'WH_VIS_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_VIS_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_VIS_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_VIS_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_VIS_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_VIS_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_VIS_PERMISSION_DENIED',
  SourceUnavailable = 'WH_VIS_SOURCE_UNAVAILABLE',
  SourceIncomplete = 'WH_VIS_SOURCE_INCOMPLETE',
  AmbiguousSourceVersion = 'WH_VIS_AMBIGUOUS_SOURCE_VERSION',
}

export type SourceFreshnessStatus = 'fresh' | 'stale' | 'unknown' | 'unavailable';

export type SourceCompletenessStatus = 'complete' | 'incomplete' | 'unavailable';

export type AuthoritativeQuantityState =
  | 'available_from_p3_3'
  | 'unavailable'
  | 'unknown'
  | 'ambiguous_version';

export type LocationReconciliationStatus =
  | 'matched'
  | 'missing_placement_metadata'
  | 'placement_without_stock_evidence'
  | 'cross_warehouse_mismatch'
  | 'location_mismatch'
  | 'duplicate_placement_ref'
  | 'batch_mismatch'
  | 'product_mismatch'
  | 'base_unit_mismatch'
  | 'stale_snapshot'
  | 'incomplete_source'
  | 'ambiguous_source_version'
  | 'source_unavailable'
  | 'cross_tenant_denied';

export type AuthoritativeStockSourceKind =
  | 'p3_3_stock_balance'
  | 'p3_3_warehouse_projection'
  | 'p3_3_combined'
  | 'unavailable';

// ---------------------------------------------------------------------------
// Authoritative P3.3 Input Snapshot Contract (Read-Only Reference)
// ---------------------------------------------------------------------------

export interface AuthoritativeP33StockSnapshot {
  readonly sourceKind: AuthoritativeStockSourceKind;
  readonly tenantId: TenantId;
  readonly sourceVersion: number | null;
  readonly asOfUtc: string | null;
  readonly completeness: SourceCompletenessStatus;
  readonly balances: readonly StockBalanceRecord[];
  readonly projections: readonly ProjectedWarehousePositionRecord[];
  readonly transactions: readonly StockTransactionRecord[];
  readonly movements: readonly StockMovementRecord[];
  readonly isPersistedLiveDb: boolean;
}

export interface LocationVisibilityQueryRequest {
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  /** Caller-supplied strict ISO-8601 UTC reference time (zero system clock). */
  readonly evaluationTimeUtc: string;
  /** Explicit max age in seconds for freshness classification; null = unknown (never guessed). */
  readonly maxFreshnessAgeSecondsPolicy: number | null;
  readonly locations: readonly WarehouseLocationRecord[];
  readonly placements: readonly StockPlacementRecord[];
  readonly batches?: readonly StockBatchRef[];
  readonly packagingRefs?: readonly StockPackagingRef[];
  /** Authoritative P3.3 source snapshot; null = unavailable (fails closed, never zero). */
  readonly authoritativeStockSource: AuthoritativeP33StockSnapshot | null;
  /** Untrusted caller query metadata scanned for forged authority overrides. */
  readonly callerMetadata?: unknown;
}

// ---------------------------------------------------------------------------
// Separated Read-Model Visibility Entries (Zero Quantity Conflation)
// ---------------------------------------------------------------------------

export interface AuthoritativeStockView {
  readonly state: AuthoritativeQuantityState;
  readonly sourceKind: AuthoritativeStockSourceKind;
  readonly sourceVersion: number | null;
  readonly asOfUtc: string | null;
  readonly freshness: SourceFreshnessStatus;
  readonly completeness: SourceCompletenessStatus;
  /** Strictly null unless verified from P3.3 authoritative source; NEVER inferred from placement. */
  readonly onHandQtyScaled: string | null;
  readonly availableQtyScaled: string | null;
  readonly unavailableQtyScaled: string | null;
  readonly linkedTransactionIds: readonly InventoryTransactionId[];
  readonly linkedMovementIds: readonly StockMovementId[];
  readonly inferredFromPlacement: false;
}

export interface PlacementMetadataSummary {
  readonly placementId: StockPlacementId;
  readonly status: StockPlacementRecord['status'];
  readonly version: number;
  readonly updatedAtUtc: string;
  readonly handlingUnitId: StockPlacementRecord['handlingUnitId'];
  readonly receivingSessionId: StockPlacementRecord['receivingSessionId'];
  readonly p33TransactionId: InventoryTransactionId | null;
  readonly p33MovementId: StockMovementId | null;
}

export interface VisibilityBatchExpirySummary {
  readonly batchId: BatchId;
  readonly normalizedBatchNumber: string;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiry: StockExpiryMetadata;
}

export interface VisibilityPackagingSummary {
  readonly packagingId: PackagingId;
  readonly unitId: UnitId;
  readonly baseUnitId: UnitId;
  readonly baseQtyPerPackage: SerializedRational;
  readonly label: string | null;
}

export interface LocationVisibilityEntry {
  readonly key: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly locationId: WarehouseLocationId | null;
  readonly locationCode: string | null;
  readonly locationType: WarehouseLocationType | null;
  readonly storageClass: WarehouseLocationStorageClass | null;
  readonly locationStatus: WarehouseLocationStatus | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId | null;
  readonly batchId: BatchId | null;
  readonly batchExpiry: VisibilityBatchExpirySummary | null;
  readonly packagingRef: VisibilityPackagingSummary | null;
  /** Strictly separated authoritative P3.3 stock view (never inferred from placement). */
  readonly authoritativeStock: AuthoritativeStockView;
  /** Confirmed physical placements (metadata only, unposted). */
  readonly confirmedPlacements: readonly PlacementMetadataSummary[];
  /** Planned-but-unconfirmed placements (metadata only). */
  readonly plannedUnconfirmedPlacements: readonly PlacementMetadataSummary[];
  readonly reconciliationStatuses: readonly LocationReconciliationStatus[];
  readonly unreconciledOrUnknownReason: string | null;
  readonly inferredQuantityFromPlacement: false;
}

export interface LocationReconciliationFinding {
  readonly code: LocationReconciliationStatus;
  readonly severity: 'error' | 'warning' | 'info';
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly locationId: WarehouseLocationId | null;
  readonly productId: ProductId | null;
  readonly batchId: BatchId | null;
  readonly placementIds: readonly StockPlacementId[];
  readonly movementIds: readonly StockMovementId[];
  readonly detail: string;
}

export interface LocationVisibilityAndReconciliationResult {
  readonly ok: boolean;
  readonly code: LocationVisibilityErrorCode | null;
  readonly reason: string;
  readonly contractVersion: typeof WAREHOUSE_VISIBILITY_CONTRACT_VERSION;
  readonly tenantId: TenantId | null;
  readonly warehouseId: WarehouseId | null;
  readonly evaluationTimeUtc: string | null;
  readonly sourceFreshness: SourceFreshnessStatus;
  readonly sourceCompleteness: SourceCompletenessStatus;
  readonly sourceVersion: number | null;
  readonly reconciliationStatus: LocationReconciliationStatus;
  readonly entries: readonly LocationVisibilityEntry[];
  readonly findings: readonly LocationReconciliationFinding[];
  readonly unmatchedP33MovementIds: readonly StockMovementId[];
  readonly duplicatePlacementIds: readonly StockPlacementId[];
  readonly hasConflicts: boolean;
  readonly hasUnavailableData: boolean;
  readonly placementDefinesQuantity: false;
  readonly coercesMissingDataToZero: false;
  readonly autoCorrected: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly liveDatabaseReconciliationVerified: false;
  readonly warehousePostingEnabled: false;
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
}

export interface LocationVisibilityReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_VISIBILITY_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_VISIBILITY_NON_CLAIMS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
