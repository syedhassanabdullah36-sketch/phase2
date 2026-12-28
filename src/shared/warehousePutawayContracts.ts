/**
 * P7.08 — Putaway Planning, Location Capacity & Metadata-Only Stock Placement Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.2, P3.3, P3.4,
 * and P7.03–P7.07 identities without creating a second inventory authority.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` remains the SOLE stock ledger & quantity authority.
 * - P3.5 `ReservationLifecycleService` remains the SOLE reservation authority.
 * - P6 Sales & Order Management remains the SOLE sales demand authority.
 * - `StockPlacementRecord` is operational metadata ONLY — it NEVER stores
 *   authoritative on-hand/reserved/available quantities or implies sellable stock.
 * - Unknown location capacity (`null`) is NEVER treated as unlimited.
 * - Zero product dimensions, weights, volumes, or conversion factors are invented.
 * - Zero production capacity guarantee exists without durable shared transactions.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId, BatchLifecycleStatus } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { PackagingId, SerializedRational, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { ReceivingSessionId } from './goodsReceiptReceivingContracts.ts';
import type { InventoryTransactionId, StockMovementId } from './inventory.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type {
  CapacitySemantics,
  WarehouseLocationId,
  WarehouseLocationRecord,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
} from './warehouseLocationContracts.ts';
import type { ReceivingPlanStatus } from './warehouseReceivingContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type { HandlingUnitId } from './warehouseStockDimensions.ts';
import type { PutawayWorkflowId, PutawayWorkflowStatus } from './warehouseWorkflowContracts.ts';

export const WAREHOUSE_PUTAWAY_CONTRACT_VERSION = 'p7.08.v1' as const;
export const WAREHOUSE_PUTAWAY_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_PUTAWAY_CANDIDATE_LOCATIONS = 500 as const;
export const MAX_PUTAWAY_REASON_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Branded Identifier for Metadata-Only Stock Placement Reference
// ---------------------------------------------------------------------------

declare const stockPlacementIdBrand: unique symbol;

export type StockPlacementId = string & { readonly [stockPlacementIdBrand]: true };

export function asStockPlacementId(value: string): StockPlacementId {
  return value as StockPlacementId;
}

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policies
// ---------------------------------------------------------------------------

export const WAREHOUSE_PUTAWAY_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false as const,
  isInventoryLedger: false as const,
  isReservationAuthority: false as const,
  impliesStockExistsAtLocation: false as const,
  isAvailableInventory: false as const,
  isInventoryPosted: false as const,
  modifiesStockLedger: false as const,
  invokesStockLedgerService: false as const,
  mutatesReservations: false as const,
  executesPhysicalMovement: false as const,
  isPersisted: false as const,
  isDurableIdempotencyBacked: false as const,
  capacityGuaranteedInProduction: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_PUTAWAY_POLICY_DECISIONS = Object.freeze([
  'location_capacity_enforcement_mode',
  'location_deactivation_with_active_placement_metadata',
  'cross_storage_class_override_approval',
  'putaway_same_location_batch_mixing_policy',
  'putaway_manual_override_sod_policy',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum PutawayErrorCode {
  MalformedInput = 'WH_PUT_MALFORMED_INPUT',
  HostileInput = 'WH_PUT_HOSTILE_INPUT',
  UnknownField = 'WH_PUT_UNKNOWN_FIELD',
  ForgedClientClaim = 'WH_PUT_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_PUT_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_PUT_CROSS_TENANT_DENIED',
  WarehouseMismatch = 'WH_PUT_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'WH_PUT_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_PUT_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_PUT_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_PUT_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_PUT_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_PUT_MISSING_APPROVAL_EVIDENCE',
  ReceivingNotEligible = 'WH_PUT_RECEIVING_NOT_ELIGIBLE',
  InvalidLocation = 'WH_PUT_INVALID_LOCATION',
  LocationIneligible = 'WH_PUT_LOCATION_INELIGIBLE',
  StorageClassMismatch = 'WH_PUT_STORAGE_CLASS_MISMATCH',
  BatchExpiryIncompatible = 'WH_PUT_BATCH_EXPIRY_INCOMPATIBLE',
  PackagingConversionInvalid = 'WH_PUT_PACKAGING_CONVERSION_INVALID',
  CapacityOverflow = 'WH_PUT_CAPACITY_OVERFLOW',
  CapacityUnknownBlocked = 'WH_PUT_CAPACITY_UNKNOWN_BLOCKED',
  CapacityUnitMismatch = 'WH_PUT_CAPACITY_UNIT_MISMATCH',
  ConcurrentCapacityUnsafe = 'WH_PUT_CONCURRENT_CAPACITY_UNSAFE',
  NoEligibleLocation = 'WH_PUT_NO_ELIGIBLE_LOCATION',
  ManualOverrideDenied = 'WH_PUT_MANUAL_OVERRIDE_DENIED',
  IllegalTransition = 'WH_PUT_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'WH_PUT_TERMINAL_STATE_LOCKED',
  NonClaimViolated = 'WH_PUT_NON_CLAIM_VIOLATED',
  ForbiddenQuantityField = 'WH_PUT_FORBIDDEN_QUANTITY_FIELD',
  IdempotencyBlocked = 'WH_PUT_IDEMPOTENCY_BLOCKED',
  PersistenceUnavailable = 'WH_PUT_PERSISTENCE_UNAVAILABLE',
  ReconciliationMismatch = 'WH_PUT_RECONCILIATION_MISMATCH',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
}

// ---------------------------------------------------------------------------
// Putaway Intent, Occupancy Snapshot & Capacity Evaluation
// ---------------------------------------------------------------------------

export type PutawayIntent =
  | 'saleable_storage'
  | 'picking_replenishment'
  | 'quarantine_hold'
  | 'dispatch_staging';

export type CapacityEvaluationStatus =
  | 'fits'
  | 'overflow'
  | 'unknown_capacity'
  | 'partially_bounded_fits'
  | 'partially_bounded_overflow'
  | 'unit_mismatch'
  | 'missing_dimension_measurement';

/**
 * Caller-supplied conservative occupancy snapshot for capacity checking.
 * NEVER treated as authoritative on-hand stock or a durable lock.
 */
export interface LocationOccupancySnapshot {
  readonly locationId: WarehouseLocationId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  /** Base unit of existing units in this location (required when units are tracked). */
  readonly baseUnitId: UnitId | null;
  readonly occupiedUnitsScaled: string | null;
  readonly occupiedWeightGrams: string | null;
  readonly occupiedCartons: number | null;
  /** Conservative in-flight/planned putaway load already targeting this location. */
  readonly pendingPutawayUnitsScaled: string | null;
  readonly pendingPutawayWeightGrams: string | null;
  readonly pendingPutawayCartons: number | null;
  /** Distinct batch IDs currently placed here (used only when batch-mixing policy is explicit). */
  readonly existingBatchIds?: readonly BatchId[];
  readonly existingProductIds?: readonly ProductId[];
  readonly snapshotVersion: number;
  /** Strictly false unless backed by a verified ACID shared transaction in production. */
  readonly durableSharedTxVerified: boolean;
}

export interface IncomingDimensionMeasurements {
  readonly baseUnitId: UnitId;
  readonly unitsScaled: string;
  /** Optional caller-supplied physical weight in grams — NEVER invented from product metadata. */
  readonly weightGrams: string | null;
  /** Optional caller-supplied carton count — NEVER inferred without explicit packaging count. */
  readonly cartonCount: number | null;
}

export interface LocationCapacityEvaluation {
  readonly locationId: WarehouseLocationId;
  readonly status: CapacityEvaluationStatus;
  readonly capacitySemantics: CapacitySemantics;
  readonly withinKnownBounds: boolean;
  readonly unknownBoundsPresent: boolean;
  readonly projectedUnitsScaled: string | null;
  readonly projectedWeightGrams: string | null;
  readonly projectedCartons: number | null;
  readonly maxUnitsScaled: string | null;
  readonly maxWeightGrams: string | null;
  readonly maxCartons: number | null;
  readonly concurrentCapacitySafe: false;
  readonly capacityGuaranteedInProduction: false;
  readonly reasons: readonly string[];
}

// ---------------------------------------------------------------------------
// Putaway Input & Recommendation Outputs
// ---------------------------------------------------------------------------

export interface PutawayReceivedGoodsInput {
  readonly receivingSessionId: ReceivingSessionId;
  readonly receivingStatus: ReceivingPlanStatus;
  readonly unresolvedDiscrepancyCount: number;
  readonly expectedLineId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  /** Optional exact rational conversion via P7.04 `convertPackagesToScaledBaseExact`. */
  readonly packageCount: string | null;
  readonly baseQtyPerPackage: SerializedRational | null;
  /** Explicit scaled base quantity (required when packageCount is null). */
  readonly quantityScaled: string | null;
  /** Explicit physical weight in grams if measured; null if unknown (never invented). */
  readonly weightGrams: string | null;
  /** Explicit carton count if applicable; null if unknown (never invented). */
  readonly cartonCount: number | null;
  readonly batchId: BatchId | null;
  readonly batchNumber: string | null;
  readonly batchLifecycleStatus: BatchLifecycleStatus | null;
  readonly expiryDate: string | null;
  readonly requiresBatchAndExpiry: boolean;
  readonly isDamagedOrQuarantined: boolean;
  readonly isExpired: boolean;
  readonly requiredStorageClass: WarehouseLocationStorageClass;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly sourceReceivingLocationId: WarehouseLocationId | null;
}

export interface PutawayCandidateEvaluation {
  readonly locationId: WarehouseLocationId;
  readonly locationCode: string;
  readonly locationType: WarehouseLocationType;
  readonly storageClass: WarehouseLocationStorageClass;
  readonly eligible: boolean;
  readonly matchRankKey: string;
  readonly capacity: LocationCapacityEvaluation;
  readonly reasons: readonly string[];
  readonly explainsSelection: readonly string[];
}

export interface ManualLocationSelectionPolicy {
  readonly selectedLocationId: WarehouseLocationId;
  readonly approvalRefId: string | null;
  readonly reason: string;
}

export interface PutawayPlanRequest {
  readonly putawayId: PutawayWorkflowId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly correlationId: string;
  readonly planningDateIso: string;
  readonly intent: PutawayIntent;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly receivedGoods: PutawayReceivedGoodsInput;
  readonly candidateLocations: readonly WarehouseLocationRecord[];
  readonly occupancySnapshots: readonly LocationOccupancySnapshot[];
  /** Explicit policy: false (default fail-closed) rejects unknown-capacity locations. */
  readonly allowUnknownCapacityPolicy: boolean;
  /** Explicit policy: false (default fail-closed) blocks mixing distinct batches in one location. */
  readonly allowBatchMixingPolicy: boolean;
  /** Explicit policy: when true, requires `durableSharedTxVerified` on occupancy snapshots. */
  readonly requireDurableSharedTxForCapacity: boolean;
  readonly manualSelection?: ManualLocationSelectionPolicy | null;
}

export interface PutawayPlanResult {
  readonly ok: boolean;
  readonly code: PutawayErrorCode | null;
  readonly reason: string;
  readonly putawayId: PutawayWorkflowId;
  readonly intent: PutawayIntent;
  readonly resolvedQuantityScaled: string | null;
  readonly requestHashSha256: string | null;
  readonly idempotencyKey: string;
  readonly selectionMode: 'deterministic_auto' | 'manual_selected' | 'none';
  readonly recommendedLocationId: WarehouseLocationId | null;
  readonly recommendedLocationCode: string | null;
  readonly eligibleCandidates: readonly PutawayCandidateEvaluation[];
  readonly rejectedCandidates: readonly PutawayCandidateEvaluation[];
  readonly noEligibleLocationReason: string | null;
  readonly capacityGuaranteedInProduction: false;
  readonly ownsStockQuantities: false;
  readonly isInventoryLedger: false;
  readonly impliesStockExistsAtLocation: false;
  readonly isAvailableInventory: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// Metadata-Only StockPlacement Reference (Zero Stock Quantities!)
// ---------------------------------------------------------------------------

export type StockPlacementStatus = 'planned' | 'confirmed_physical_unposted';

export interface P33PlacementReconciliationRef {
  readonly transactionId: InventoryTransactionId | null;
  readonly movementId: StockMovementId | null;
  readonly expectedWarehouseAttributionMode: 'attributed' | 'legacy_unassigned';
}

/**
 * Metadata-only placement pointer. STRICTLY FORBIDS authoritative on-hand,
 * available, unavailable, reserved, or allocated quantities.
 */
export interface StockPlacementRecord {
  readonly contractVersion: typeof WAREHOUSE_PUTAWAY_CONTRACT_VERSION;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly ownsStockQuantities: false;
  readonly isInventoryLedger: false;
  readonly isReservationAuthority: false;
  readonly impliesStockExistsAtLocation: false;
  readonly isAvailableInventory: false;
  readonly isInventoryPosted: false;
  readonly isPersisted: false;
  readonly enablesWarehousePosting: false;
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly placementId: StockPlacementId;
  readonly status: StockPlacementStatus;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly locationId: WarehouseLocationId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly batchId: BatchId | null;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly putawayId: PutawayWorkflowId | null;
  readonly receivingSessionId: ReceivingSessionId | null;
  readonly p33ReconciliationRef: P33PlacementReconciliationRef | null;
  readonly plannedByActorId: ActorId;
  readonly confirmedByActorId: ActorId | null;
  readonly confirmationApprovalRefId: string | null;
  readonly placementScanRef: string | null;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
}

export interface PutawayConfirmationRequest {
  readonly plannedPlacement: StockPlacementRecord;
  readonly targetLocation: WarehouseLocationRecord;
  readonly currentWorkflowStatus: PutawayWorkflowStatus;
  readonly currentWorkflowVersion: number;
  readonly expectedWorkflowVersion: number;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly placementScanRef: string;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly requireSod: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
}

export interface PutawayConfirmationDecision {
  readonly allowed: boolean;
  readonly code: PutawayErrorCode | null;
  readonly reason: string;
  readonly confirmedPlacement: StockPlacementRecord | null;
  readonly nextWorkflowStatus: PutawayWorkflowStatus | null;
  readonly nextWorkflowVersion: number | null;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly mutatesReservations: false;
  readonly isAvailableInventory: false;
  readonly warehousePostingEnabled: false;
}

export interface StockPlacementReconciliationResult {
  readonly matched: boolean;
  readonly code: PutawayErrorCode | null;
  readonly discrepancies: readonly string[];
  readonly placementDefinesQuantity: false;
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
}

export interface PutawayReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_PUTAWAY_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_PUTAWAY_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_PUTAWAY_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
