/**
 * P7.10 — FEFO, Reservation-Aware Picking & Pick Verification Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical P3.2, P3.3, P3.4,
 * P3.5, P6, and P7.03–P7.09 identities without duplicating stock or reservation
 * authority.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` remains SOLE stock quantity authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE sales demand authority.
 * - Unknown/missing expiry dates are NEVER assumed safe or expired.
 * - Zero double subtraction of reserved / allocated / picked / staged quantities.
 * - Zero pick plan or pick verification mutates stock or consumes reservations.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId, BatchLifecycleStatus } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { PackagingId, SerializedRational, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { ReservationId, ReservationStatus } from './inventoryReservation.ts';
import type { SalesOrderId, SalesOrderLineId } from './salesOrderContracts.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type { WarehouseLocationId, WarehouseLocationRecord } from './warehouseLocationContracts.ts';
import type {
  SourceCompletenessStatus,
  SourceFreshnessStatus,
} from './warehouseLocationVisibilityContracts.ts';
import type { StockPlacementId, StockPlacementRecord } from './warehousePutawayContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type { PickWorkflowId, PickWorkflowStatus } from './warehouseWorkflowContracts.ts';

export const WAREHOUSE_PICKING_CONTRACT_VERSION = 'p7.10.v1' as const;
export const WAREHOUSE_PICKING_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_PICK_CANDIDATES = 500 as const;
export const MAX_PICK_REASON_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policies
// ---------------------------------------------------------------------------

export const WAREHOUSE_PICKING_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  ownsStockQuantities: false as const,
  isInventoryLedger: false as const,
  isReservationAuthority: false as const,
  reservesOrReleasesStock: false as const,
  consumesReservations: false as const,
  infersAtpFromPlacement: false as const,
  doubleSubtractsReservedAllocatedPicked: false as const,
  modifiesStockLedger: false as const,
  invokesStockLedgerService: false as const,
  mutatesReservations: false as const,
  executesDispatch: false as const,
  isPersisted: false as const,
  liveFefoExecutionVerified: false as const,
  enablesWarehousePosting: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_PICKING_POLICY_DECISIONS = Object.freeze([
  'P6-OD-01_stock_deduction_timing',
  'P6-OD-06_short_pick_and_partial_fulfilment',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
  'unknown_expiry_picking_policy',
  'near_expiry_picking_exclusion_days_policy',
] as const);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum PickingErrorCode {
  MalformedInput = 'WH_PICK_MALFORMED_INPUT',
  HostileInput = 'WH_PICK_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_PICK_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_PICK_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_PICK_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_PICK_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_PICK_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_PICK_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_PICK_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_PICK_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_PICK_MISSING_APPROVAL_EVIDENCE',
  SourceUnavailable = 'WH_PICK_SOURCE_UNAVAILABLE',
  SourceStaleOrIncomplete = 'WH_PICK_SOURCE_STALE_OR_INCOMPLETE',
  ReservationDoubleCount = 'WH_PICK_RESERVATION_DOUBLE_COUNT',
  ReservationIneligible = 'WH_PICK_RESERVATION_INELIGIBLE',
  InsufficientEligibleStock = 'WH_PICK_INSUFFICIENT_ELIGIBLE_STOCK',
  WrongProduct = 'WH_PICK_WRONG_PRODUCT',
  WrongBatch = 'WH_PICK_WRONG_BATCH',
  WrongLocation = 'WH_PICK_WRONG_LOCATION',
  ConversionInvalid = 'WH_PICK_CONVERSION_INVALID',
  IllegalTransition = 'WH_PICK_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'WH_PICK_TERMINAL_STATE_LOCKED',
  ShortPickPolicyBlocked = 'WH_PICK_SHORT_PICK_POLICY_BLOCKED',
  IdempotencyBlocked = 'WH_PICK_IDEMPOTENCY_BLOCKED',
  PersistenceUnavailable = 'WH_PICK_PERSISTENCE_UNAVAILABLE',
}

// ---------------------------------------------------------------------------
// FEFO Policies & Anti-Double-Counting Quantity Breakdown
// ---------------------------------------------------------------------------

export interface PickingExpiryPolicy {
  /** Explicit policy: false excludes unknown/missing expiry (never assumed safe or expired). */
  readonly allowUnknownExpiryPolicy: boolean;
  /** Explicit policy: false excludes expired batches. */
  readonly allowExpiredPolicy: boolean;
  /** Explicit policy: false excludes quarantined/blocked/archived batches. */
  readonly allowBlockedOrQuarantinedPolicy: boolean;
  /** Explicit near-expiry window in days; null = policy unset (never invented). */
  readonly nearExpiryThresholdDaysPolicy: number | null;
  /** Applied only when `nearExpiryThresholdDaysPolicy !== null`. */
  readonly allowNearExpiryPolicy: boolean;
}

/**
 * Explicit subset hierarchy preventing double subtraction (`QUANTITY_SCALE = 1000`):
 * `onHand >= reserved >= allocated >= picked >= staged >= 0`.
 */
export interface PickQuantityBreakdownRef {
  readonly onHandQtyScaled: string;
  readonly reservedQtyScaled: string;
  readonly allocatedQtyScaled: string;
  readonly pickedQtyScaled: string;
  readonly stagedQtyScaled: string;
}

export type PickExpiryState = 'known_fresh' | 'known_near_expiry' | 'known_expired' | 'unknown_expiry' | 'invalid_date';

// ---------------------------------------------------------------------------
// Authoritative Pick Demand & Candidate Inputs
// ---------------------------------------------------------------------------

export interface PickDemandLineInput {
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly reservationId: ReservationId;
  readonly reservationStatus: ReservationStatus;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly requestedQtyScaled: string;
  /** Authoritative P3.5 reserved quantity for this reservation line. */
  readonly reservationQtyScaled: string;
  readonly stockSnapshotCompleteness: SourceCompletenessStatus;
  readonly stockSnapshotFreshness: SourceFreshnessStatus;
  readonly reservationCompleteness: SourceCompletenessStatus;
  readonly reservationFreshness: SourceFreshnessStatus;
}

export interface AuthoritativePickCandidateEvidence {
  readonly placement: StockPlacementRecord;
  readonly location: WarehouseLocationRecord;
  readonly batchId: BatchId | null;
  readonly batchNumber: string | null;
  readonly batchLifecycleStatus: BatchLifecycleStatus | null;
  /** Strict Gregorian `YYYY-MM-DD` or null if unknown. */
  readonly expiryDate: string | null;
  /** Authoritative P3.3 receipt sequence used strictly for deterministic FEFO ties. */
  readonly verifiedReceiptSequence: string | null;
  /** Authoritative P3.3 available quantity for this batch/product (never from placement). */
  readonly p33AvailableQtyScaled: string;
  /** Authoritative P3.3 on-hand quantity for this batch/product (never from placement). */
  readonly p33OnHandQtyScaled: string;
  /** Quantities reserved by OTHER P3.5 reservations (never double-counted with this line). */
  readonly otherReservedQtyScaled: string;
  /** Optional full subset breakdown checked for double-counting invariants. */
  readonly quantityBreakdown?: PickQuantityBreakdownRef | null;
}

export interface FefoPickPlanRequest {
  readonly pickId: PickWorkflowId;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly businessDateIso: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly demand: PickDemandLineInput;
  readonly expiryPolicy: PickingExpiryPolicy;
  readonly candidates: readonly AuthoritativePickCandidateEvidence[];
}

// ---------------------------------------------------------------------------
// FEFO Pick Recommendation Outputs
// ---------------------------------------------------------------------------

export interface FefoPickRecommendationLine {
  readonly rank: number;
  readonly locationId: WarehouseLocationId;
  readonly locationCode: string;
  readonly placementId: StockPlacementId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly batchNumber: string | null;
  readonly expiryDate: string | null;
  readonly expiryState: PickExpiryState;
  readonly verifiedReceiptSequence: string | null;
  readonly eligibleBeforePickScaled: string;
  readonly recommendedPickQtyScaled: string;
  readonly remainingEligibleAfterPlanScaled: string;
}

export interface FefoPickExcludedCandidate {
  readonly locationId: WarehouseLocationId;
  readonly locationCode: string;
  readonly placementId: StockPlacementId;
  readonly batchId: BatchId | null;
  readonly expiryDate: string | null;
  readonly expiryState: PickExpiryState;
  readonly reasons: readonly string[];
}

export interface FefoPickPlanResult {
  readonly ok: boolean;
  readonly code: PickingErrorCode | null;
  readonly reason: string;
  readonly pickId: PickWorkflowId;
  readonly status: 'planned_full' | 'insufficient_eligible_stock' | 'blocked';
  readonly salesOrderId: SalesOrderId | null;
  readonly reservationId: ReservationId | null;
  readonly requestedQtyScaled: string | null;
  readonly totalRecommendedQtyScaled: string;
  readonly shortfallQtyScaled: string;
  readonly isPartialPlan: boolean;
  readonly partialPickAuthorized: false;
  readonly requestHashSha256: string | null;
  readonly recommendedLines: readonly FefoPickRecommendationLine[];
  readonly excludedCandidates: readonly FefoPickExcludedCandidate[];
  readonly infersAtpFromPlacement: false;
  readonly reservesOrReleasesStock: false;
  readonly consumesReservations: false;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly liveFefoExecutionVerified: false;
  readonly warehousePostingEnabled: false;
}

// ---------------------------------------------------------------------------
// Pick Verification Contracts (Scanner + Manual Fallback + SoD + Idempotency)
// ---------------------------------------------------------------------------

export type PickScanInputMethod = 'barcode_scanner' | 'manual_entry';

export interface PickVerificationRequest {
  readonly pickId: PickWorkflowId;
  readonly pickLineId: string;
  readonly reservationId: ReservationId;
  readonly salesOrderId: SalesOrderId;
  readonly currentWorkflowStatus: PickWorkflowStatus;
  readonly currentWorkflowVersion: number;
  readonly expectedWorkflowVersion: number;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly occurredAtUtc: string;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly expectedLocationId: WarehouseLocationId;
  readonly actualLocationId: WarehouseLocationId;
  readonly expectedProductId: ProductId;
  readonly actualProductId: ProductId;
  readonly expectedBatchId: BatchId | null;
  readonly actualBatchId: BatchId | null;
  readonly expectedBaseUnitId: UnitId;
  readonly expectedQtyScaled: string;
  readonly packageCount: string | null;
  readonly baseQtyPerPackage: SerializedRational | null;
  readonly pickedQtyScaled: string | null;
  readonly scanInputMethod: PickScanInputMethod;
  readonly scannedBarcode: string | null;
  readonly manualFallbackReason: string | null;
  readonly shortageReason: string | null;
  readonly initiatorActorId: ActorId;
  readonly approvalRefId: string | null;
  readonly requireSod: boolean;
}

export interface PickVerificationDecision {
  readonly allowed: boolean;
  readonly code: PickingErrorCode | null;
  readonly reason: string;
  readonly pickId: PickWorkflowId;
  readonly pickLineId: string;
  readonly verifiedQtyScaled: string | null;
  readonly shortageQtyScaled: string;
  readonly isPartialPick: boolean;
  readonly requiresShortPickReview: boolean;
  readonly nextWorkflowStatus: PickWorkflowStatus | null;
  readonly nextWorkflowVersion: number | null;
  readonly durableIdempotency: boolean;
  readonly reconciliationRequired: boolean;
  readonly modifiesStockLedger: false;
  readonly invokesStockLedgerService: false;
  readonly consumesReservations: false;
  readonly mutatesReservations: false;
  readonly warehousePostingEnabled: false;
}

export interface PickingReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_PICKING_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_PICKING_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_PICKING_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
