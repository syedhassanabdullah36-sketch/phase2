/**
 * P9.16 — Van Stock Reconciliation Contracts for DISTROVA Van Sales.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts defining deterministic,
 * exact-integer (`BigInt` `ScaledQuantity`, `QUANTITY_SCALE = 1000`) reconciliation
 * across warehouse-to-van loading, van stock observations, mobile sales declarations,
 * delivery outcomes, customer returns, damage/loss declarations, physical stock
 * counts, and previous reconciliation snapshots.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Quantities & Bounds: `ScaledQuantity` (`./quantity.ts`),
 *   `QUANTITY_DECIMALS`, `QUANTITY_SCALE`, `AiAuthorityLevel`, `DomainId` (`./constants.ts`),
 *   `MAX_INVENTORY_SCALED_QUANTITY` (`./inventory.ts`)
 * - P3 Catalogue / Batch / Fleet / Warehouse: `ProductId` (`./catalogue.ts`),
 *   `UnitDimension`, `UnitId` (`./catalogueTaxonomy.ts`), `BatchId` (`./batchInventory.ts`),
 *   `VehicleRefId` (`./custodyContracts.ts`), `WarehouseId` (`./warehouse.ts`)
 * - P7 Authority Map: `WAREHOUSE_AUTHORITY_MAP` (`./warehouseReliabilityContracts.ts`)
 * - P8 Delivery Lock: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`) (`./deliveryContracts.ts`)
 * - P9.02: `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`), `AdapterAvailabilityState`,
 *   `ReconciliationClassification`, `VanLoadOrderId`, `VanStockConditionBucket`,
 *   `VanStockReconciliationId`, `VanStockReconciliationStatus`, `VanTripId`
 * - P9.06 / P9.07 / P9.09 / P9.11 / P9.13 / P9.15 upstream refs:
 *   `LoadingTaskId`, `VehicleStockObservationId`, `VehicleStockReconciliationRunId`,
 *   `MobileSalesOrderIntentId`, `VanDeliveryConfirmationId`, `VanCustomerReturnId`,
 *   `VanOfflineOperationId`
 *
 * RECONCILIATION EQUATIONS (EXACT INTEGER / BIGINT ONLY):
 *   Expected closing stock =
 *       Opening stock
 *     + Authoritatively confirmed loading
 *     + Authoritatively confirmed verified stock receipts (including verified returns)
 *     - Authoritatively confirmed stock issues
 *     - Authoritatively confirmed sales consumption
 *     - Other authoritatively confirmed verified stock outflows
 *
 *   Variance = Observed physical stock - Expected closing stock
 *
 * Unverified driver declarations, offline acknowledgements, delivery failures,
 * and pending customer returns are tracked SEPARATELY and are NEVER treated as
 * authoritative stock movements.
 *
 * STRICT NON-CLAIMS:
 * - Decision-support evidence ONLY — NEVER an authoritative stock ledger or posting service.
 * - Preserves P3.3 stock authority, P3.5 reservation authority, P7 warehouse authority,
 *   P8 delivery/reverse-logistics authority, P6 sales/financial authority,
 *   `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, and `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  DomainId,
  QUANTITY_DECIMALS,
  QUANTITY_SCALE,
} from './constants.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { VanCustomerReturnId } from './vanCustomerReturnsContracts.ts';
import type { VanDeliveryConfirmationId } from './vanDeliveryConfirmationContracts.ts';
import type { LoadingTaskId } from './vanLoadingContracts.ts';
import type { MobileSalesOrderIntentId } from './vanMobileSalesContracts.ts';
import type { VanOfflineOperationId } from './vanOfflineSyncContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type ReconciliationClassification,
  type VanLoadOrderId,
  type VanStockConditionBucket,
  type VanStockReconciliationId,
  type VanStockReconciliationStatus,
  type VanTripId,
} from './vanSalesContracts.ts';
import type {
  VehicleStockObservationId,
  VehicleStockReconciliationRunId,
} from './vehicleStockContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

export const VAN_STOCK_RECON_CONTRACT_VERSION = 'p9.16.v1' as const;
export const VAN_STOCK_RECON_QUANTITY_SCALE = QUANTITY_SCALE;
export const VAN_STOCK_RECON_QUANTITY_DECIMALS = QUANTITY_DECIMALS;
export const MAX_RECON_SCALED_QUANTITY = MAX_INVENTORY_SCALED_QUANTITY;
export const MAX_RECON_LINES = 500 as const;
export const MAX_RECON_SOURCE_ENTRIES_PER_LINE = 200 as const;
export const MAX_RECON_EVIDENCE_PER_SOURCE = 20 as const;
export const MAX_RECON_TEXT_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Branded P9.16 Identifiers
// ---------------------------------------------------------------------------

declare const vanStockReconSessionIdBrand: unique symbol;
declare const vanStockReconLineIdBrand: unique symbol;
declare const vanStockReconSourceRefIdBrand: unique symbol;
declare const vanStockReconEvidenceIdBrand: unique symbol;
declare const vanStockReconSnapshotIdBrand: unique symbol;
declare const vanStockReconReviewIdBrand: unique symbol;

export type VanStockReconSessionId = string & { readonly [vanStockReconSessionIdBrand]: true };
export type VanStockReconLineId = string & { readonly [vanStockReconLineIdBrand]: true };
export type VanStockReconSourceRefId = string & { readonly [vanStockReconSourceRefIdBrand]: true };
export type VanStockReconEvidenceId = string & { readonly [vanStockReconEvidenceIdBrand]: true };
export type VanStockReconSnapshotId = string & { readonly [vanStockReconSnapshotIdBrand]: true };
export type VanStockReconReviewId = string & { readonly [vanStockReconReviewIdBrand]: true };

export const asVanStockReconSessionId = (v: string): VanStockReconSessionId =>
  v as VanStockReconSessionId;
export const asVanStockReconLineId = (v: string): VanStockReconLineId => v as VanStockReconLineId;
export const asVanStockReconSourceRefId = (v: string): VanStockReconSourceRefId =>
  v as VanStockReconSourceRefId;
export const asVanStockReconEvidenceId = (v: string): VanStockReconEvidenceId =>
  v as VanStockReconEvidenceId;
export const asVanStockReconSnapshotId = (v: string): VanStockReconSnapshotId =>
  v as VanStockReconSnapshotId;
export const asVanStockReconReviewId = (v: string): VanStockReconReviewId =>
  v as VanStockReconReviewId;

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Authority Boundaries
// ---------------------------------------------------------------------------

export interface VanStockReconNonClaims {
  readonly domainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly deliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly proposedVanSalesLockSubTier: typeof VAN_SALES_LOCK_SUB_TIER_PROPOSED;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly soleReservationAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority;
  readonly soleSalesDemandAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority;
  readonly isAuthoritativeStockLedger: false;
  readonly postsStockMovements: false;
  readonly adjustsInventoryBalances: false;
  readonly createsStockReceipts: false;
  readonly reversesWarehousePostings: false;
  readonly autoApprovesShortagesOrSurpluses: false;
  readonly convertsDriverDeclarationsToMovements: false;
  readonly convertsReconciliationToFinancialCharges: false;
  readonly authorizesEmployeeSettlementDeductions: false;
  readonly bypassesBatchExpiryOrQuarantineGovernance: false;
  readonly treatsDeliveryFailureAsPhysicalReturn: false;
  readonly isLiveReconciliation: false;
  readonly isPersisted: false;
  readonly enablesWarehousePosting: false;
}

export const VAN_STOCK_RECON_NON_CLAIMS: VanStockReconNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  deliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  isAuthoritativeStockLedger: false as const,
  postsStockMovements: false as const,
  adjustsInventoryBalances: false as const,
  createsStockReceipts: false as const,
  reversesWarehousePostings: false as const,
  autoApprovesShortagesOrSurpluses: false as const,
  convertsDriverDeclarationsToMovements: false as const,
  convertsReconciliationToFinancialCharges: false as const,
  authorizesEmployeeSettlementDeductions: false as const,
  bypassesBatchExpiryOrQuarantineGovernance: false as const,
  treatsDeliveryFailureAsPhysicalReturn: false as const,
  isLiveReconciliation: false as const,
  isPersisted: false as const,
  enablesWarehousePosting: false as const,
});

export const VAN_STOCK_RECON_PERMISSIONS = Object.freeze({
  RECON_VIEW: `${DomainId.CoreDistribution}:van:stock_recon:view` as PermissionCode,
  RECON_PREPARE: `${DomainId.CoreDistribution}:van:stock_recon:prepare` as PermissionCode,
  RECON_REVIEW: `${DomainId.CoreDistribution}:van:stock_recon:review` as PermissionCode,
  RECON_ESCALATE: `${DomainId.CoreDistribution}:van:stock_recon:escalate` as PermissionCode,
});

// ---------------------------------------------------------------------------
// Verification Tiers, Source Kinds & Condition Semantics
// ---------------------------------------------------------------------------

export const VAN_STOCK_VERIFICATION_TIERS = Object.freeze([
  'declared',
  'acknowledged',
  'verified_ref',
  'authoritative_confirmed',
] as const);

export type VanStockVerificationTier = (typeof VAN_STOCK_VERIFICATION_TIERS)[number];

export const VAN_STOCK_SOURCE_KINDS = Object.freeze([
  'opening_snapshot',
  'warehouse_loading',
  'verified_stock_receipt',
  'authoritative_stock_issue',
  'authoritative_sales_consumption',
  'other_verified_outflow',
  'mobile_sale_declaration',
  'delivery_outcome_declaration',
  'customer_return_declaration',
  'verified_customer_return',
  'damage_declaration',
  'loss_declaration',
  'physical_count',
  'previous_reconciliation_snapshot',
] as const);

export type VanStockSourceKind = (typeof VAN_STOCK_SOURCE_KINDS)[number];

/** Sources that MUST come from authoritative upstream verification to affect expected stock. */
export const AUTHORITATIVE_EXPECTED_STOCK_SOURCE_KINDS: ReadonlySet<VanStockSourceKind> =
  new Set<VanStockSourceKind>([
    'opening_snapshot',
    'warehouse_loading',
    'verified_stock_receipt',
    'verified_customer_return',
    'authoritative_stock_issue',
    'authoritative_sales_consumption',
    'other_verified_outflow',
  ]);

/** Sources that represent unverified declarations or separate physical/condition records. */
export const NON_AUTHORITATIVE_DECLARATION_SOURCE_KINDS: ReadonlySet<VanStockSourceKind> =
  new Set<VanStockSourceKind>([
    'mobile_sale_declaration',
    'delivery_outcome_declaration',
    'customer_return_declaration',
    'damage_declaration',
    'loss_declaration',
  ]);

export const VAN_STOCK_RECON_EVIDENCE_KINDS = Object.freeze([
  'loading_sheet_ref',
  'warehouse_handover_ref',
  'physical_count_sheet_ref',
  'delivery_pod_ref',
  'return_handover_ref',
  'damage_photo_or_report_ref',
  'stock_ledger_query_ref',
  'previous_recon_snapshot_ref',
] as const);

export type VanStockReconEvidenceKind = (typeof VAN_STOCK_RECON_EVIDENCE_KINDS)[number];

// ---------------------------------------------------------------------------
// Discrepancy Classifications (All 14 Required)
// ---------------------------------------------------------------------------

export const VAN_STOCK_DISCREPANCY_KINDS = Object.freeze([
  'exact_match',
  'shortage',
  'surplus',
  'unverified_movement',
  'missing_source_evidence',
  'duplicate_source_declaration',
  'batch_mismatch',
  'unit_mismatch',
  'expiry_discrepancy',
  'damaged_stock_discrepancy',
  'return_verification_pending',
  'conflicting_authoritative_references',
  'incomplete_reconciliation',
  'unresolved_discrepancy',
] as const);

export type VanStockDiscrepancyKind = (typeof VAN_STOCK_DISCREPANCY_KINDS)[number];

// ---------------------------------------------------------------------------
// Reconciliation Session Lifecycle & Roles
// ---------------------------------------------------------------------------

export const VAN_STOCK_RECON_LIFECYCLE_STATUSES = Object.freeze([
  'DRAFT',
  'IN_PROGRESS',
  'PENDING_EVIDENCE',
  'DISCREPANCY_OPEN',
  'PENDING_REVIEW',
  'ESCALATED',
  'BALANCED_EVIDENCE',
  'CANCELLED',
] as const);

export type VanStockReconLifecycleStatus = (typeof VAN_STOCK_RECON_LIFECYCLE_STATUSES)[number];

export const VAN_STOCK_RECON_TERMINAL_STATUSES: ReadonlySet<VanStockReconLifecycleStatus> =
  new Set<VanStockReconLifecycleStatus>(['ESCALATED', 'BALANCED_EVIDENCE', 'CANCELLED']);

export const VAN_STOCK_RECON_TRANSITION_RULES: Readonly<
  Record<VanStockReconLifecycleStatus, readonly VanStockReconLifecycleStatus[]>
> = Object.freeze({
  DRAFT: Object.freeze(['IN_PROGRESS', 'CANCELLED'] as const),
  IN_PROGRESS: Object.freeze([
    'PENDING_EVIDENCE',
    'DISCREPANCY_OPEN',
    'PENDING_REVIEW',
    'CANCELLED',
  ] as const),
  PENDING_EVIDENCE: Object.freeze(['IN_PROGRESS', 'DISCREPANCY_OPEN', 'ESCALATED', 'CANCELLED'] as const),
  DISCREPANCY_OPEN: Object.freeze(['PENDING_REVIEW', 'ESCALATED', 'CANCELLED'] as const),
  PENDING_REVIEW: Object.freeze(['DISCREPANCY_OPEN', 'ESCALATED', 'BALANCED_EVIDENCE'] as const),
  ESCALATED: Object.freeze([] as const),
  BALANCED_EVIDENCE: Object.freeze([] as const),
  CANCELLED: Object.freeze([] as const),
});

export type VanStockReconActorRole =
  | 'van_operator'
  | 'inventory_verifier'
  | 'supervisor'
  | 'warehouse_manager'
  | 'auditor';

export const VAN_STOCK_RECON_TRANSITION_ROLES: ReadonlySet<VanStockReconActorRole> =
  new Set<VanStockReconActorRole>(['inventory_verifier', 'supervisor', 'warehouse_manager']);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum VanStockReconErrorCode {
  AuthorityUnavailable = 'VSR_AUTHORITY_UNAVAILABLE',
  MalformedInput = 'VSR_MALFORMED_INPUT',
  HostileInput = 'VSR_HOSTILE_INPUT',
  PostingBypassForbidden = 'VSR_POSTING_BYPASS_FORBIDDEN',
  NonClaimBoundaryBreach = 'VSR_NON_CLAIM_BOUNDARY_BREACH',
  AiActorForbidden = 'VSR_AI_ACTOR_FORBIDDEN',
  TenantMismatch = 'VSR_TENANT_MISMATCH',
  VehicleMismatch = 'VSR_VEHICLE_MISMATCH',
  DuplicateLine = 'VSR_DUPLICATE_LINE',
  DuplicateSourceRef = 'VSR_DUPLICATE_SOURCE_REF',
  ProductMismatch = 'VSR_PRODUCT_MISMATCH',
  BatchMismatch = 'VSR_BATCH_MISMATCH',
  BatchTraceabilityRequired = 'VSR_BATCH_TRACEABILITY_REQUIRED',
  ExpiryMismatch = 'VSR_EXPIRY_MISMATCH',
  UnitMismatch = 'VSR_UNIT_MISMATCH',
  InvalidUnitDimension = 'VSR_INVALID_UNIT_DIMENSION',
  InvalidQuantityType = 'VSR_INVALID_QUANTITY_TYPE',
  QuantityOverflow = 'VSR_QUANTITY_OVERFLOW',
  NegativeQuantityForbidden = 'VSR_NEGATIVE_QUANTITY_FORBIDDEN',
  NegativePhysicalCount = 'VSR_NEGATIVE_PHYSICAL_COUNT',
  InvalidTimestamp = 'VSR_INVALID_TIMESTAMP',
  InvalidChronology = 'VSR_INVALID_CHRONOLOGY',
  MissingEvidence = 'VSR_MISSING_EVIDENCE',
  UnverifiedAsAuthoritative = 'VSR_UNVERIFIED_AS_AUTHORITATIVE',
  ConflictingSourceVersions = 'VSR_CONFLICTING_SOURCE_VERSIONS',
  SupersededOrReplayedSource = 'VSR_SUPERSEDED_OR_REPLAYED_SOURCE',
  InconsistentSnapshot = 'VSR_INCONSISTENT_SNAPSHOT',
  ConditionBucketConflict = 'VSR_CONDITION_BUCKET_CONFLICT',
  DeliveryFailureAsReturnForbidden = 'VSR_DELIVERY_FAILURE_AS_RETURN_FORBIDDEN',
  IllegalTransition = 'VSR_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'VSR_TERMINAL_STATE_LOCKED',
  StaleVersion = 'VSR_STALE_VERSION',
  UnauthorizedTransitionRole = 'VSR_UNAUTHORIZED_TRANSITION_ROLE',
  MissingTransitionReason = 'VSR_MISSING_TRANSITION_REASON',
  UnresolvedCannotBalance = 'VSR_UNRESOLVED_CANNOT_BALANCE',
  LineLimitExceeded = 'VSR_LINE_LIMIT_EXCEEDED',
}

// ---------------------------------------------------------------------------
// Core Reconciliation Contracts
// ---------------------------------------------------------------------------

export interface VanStockReconAuthorityAvailability {
  readonly stockLedgerAdapter: AdapterAvailabilityState;
  readonly reservationAdapter: AdapterAvailabilityState;
  readonly warehouseExecutionAdapter: AdapterAvailabilityState;
  readonly deliveryAdapter: AdapterAvailabilityState;
  readonly salesOrderAdapter: AdapterAvailabilityState;
  readonly offlineSyncAdapter: AdapterAvailabilityState;
  readonly auditSinkAdapter: AdapterAvailabilityState;
  readonly isReconciliationPostingEnabled: false;
  readonly reason: string | null;
}

export interface VanStockReconEvidenceRef {
  readonly evidenceId: VanStockReconEvidenceId;
  readonly tenantId: TenantId;
  readonly kind: VanStockReconEvidenceKind;
  readonly referenceId: string;
  readonly digestSha256: string;
  readonly capturedAtUtc: string;
  readonly isVerifiedRef: boolean;
}

export interface VanStockReconSourceEntry {
  readonly sourceRefId: VanStockReconSourceRefId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId;
  readonly skuCode: string;
  readonly batchId: BatchId | null;
  readonly expiryDateIso: string | null;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly conditionBucket: VanStockConditionBucket;
  readonly sourceKind: VanStockSourceKind;
  readonly verificationTier: VanStockVerificationTier;
  readonly sourceVersion: number;
  readonly isSuperseded: boolean;
  readonly isReplayedDuplicate: boolean;
  /** Exact non-negative scaled integer quantity (`QUANTITY_SCALE = 1000`). */
  readonly quantityScaled: ScaledQuantity;
  readonly observedAtUtc: string;
  readonly evidenceRefs: readonly VanStockReconEvidenceRef[];
  /** Optional typed upstream authority/workflow links (no parallel identity system). */
  readonly vanLoadOrderId?: VanLoadOrderId | null;
  readonly loadingTaskId?: LoadingTaskId | null;
  readonly stockObservationId?: VehicleStockObservationId | null;
  readonly mobileSalesOrderIntentId?: MobileSalesOrderIntentId | null;
  readonly deliveryConfirmationId?: VanDeliveryConfirmationId | null;
  readonly customerReturnId?: VanCustomerReturnId | null;
  readonly offlineOperationId?: VanOfflineOperationId | null;
  readonly previousReconRunId?: VehicleStockReconciliationRunId | null;
  /** Optional flag marking a delivery outcome as failed delivery (MUST NOT be treated as physical return). */
  readonly isDeliveryFailureOutcome?: boolean;
  readonly authoritativeRefDigestSha256?: string | null;
}

export interface VanStockReconLineInput {
  readonly lineId: VanStockReconLineId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly productId: ProductId;
  readonly skuCode: string;
  readonly batchId: BatchId | null;
  readonly batchTraceabilityRequired: boolean;
  readonly expiryDateIso: string | null;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly conditionBucket: VanStockConditionBucket;
  readonly sources: readonly VanStockReconSourceEntry[];
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface VanStockReconLineResult {
  readonly lineId: VanStockReconLineId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly productId: ProductId;
  readonly skuCode: string;
  readonly batchId: BatchId | null;
  readonly expiryDateIso: string | null;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly conditionBucket: VanStockConditionBucket;
  /** Authoritative / verified-only components feeding Expected Closing Stock. */
  readonly openingStockQty: ScaledQuantity;
  readonly confirmedLoadingQty: ScaledQuantity;
  readonly verifiedStockReceiptsQty: ScaledQuantity;
  readonly verifiedCustomerReturnsQty: ScaledQuantity;
  readonly authoritativeStockIssuesQty: ScaledQuantity;
  readonly authoritativeSalesConsumptionQty: ScaledQuantity;
  readonly otherVerifiedOutflowsQty: ScaledQuantity;
  /** Unverified / declared / pending totals — kept STRICTLY SEPARATE from expected stock. */
  readonly declaredSalesQty: ScaledQuantity;
  readonly declaredDeliveryOutcomeQty: ScaledQuantity;
  readonly pendingCustomerReturnQty: ScaledQuantity;
  readonly declaredDamageQty: ScaledQuantity;
  readonly declaredLossQty: ScaledQuantity;
  /** Computed exact BigInt results (`null` when inputs are incomplete). */
  readonly expectedClosingQty: ScaledQuantity | null;
  readonly observedPhysicalClosingQty: ScaledQuantity | null;
  /** Signed variance = Observed physical stock - Expected closing stock. */
  readonly varianceQty: ScaledQuantity | null;
  readonly discrepancyClassifications: readonly VanStockDiscrepancyKind[];
  readonly isBalancedEvidence: boolean;
  readonly mapsToVanStockReconciliationStatus: VanStockReconciliationStatus;
  readonly mapsToClassification: ReconciliationClassification;
  readonly postsStockMovements: false;
  readonly autoResolved: false;
}

export interface VanStockReconReviewMetadata {
  readonly reviewId: VanStockReconReviewId;
  readonly reviewerActorId: ActorId | null;
  readonly reviewerRole: VanStockReconActorRole | null;
  readonly escalatedToActorId: ActorId | null;
  readonly escalationReason: string | null;
  readonly reviewedAtUtc: string | null;
  readonly notes: string | null;
}

export interface VanStockReconSnapshotRef {
  readonly snapshotId: VanStockReconSnapshotId;
  readonly reconciliationId: VanStockReconciliationId;
  readonly sessionId: VanStockReconSessionId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly version: number;
  readonly snapshotDigestSha256: string;
  readonly capturedAtUtc: string;
  readonly isAuthoritativeStockSnapshot: false;
}

export interface VanStockReconSessionRecord {
  readonly contractVersion: typeof VAN_STOCK_RECON_CONTRACT_VERSION;
  readonly sessionId: VanStockReconSessionId;
  readonly reconciliationId: VanStockReconciliationId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly vehicleRefId: VehicleRefId;
  readonly warehouseId: WarehouseId | null;
  readonly version: number;
  readonly status: VanStockReconLifecycleStatus;
  readonly previousSnapshotRef: VanStockReconSnapshotRef | null;
  readonly openingCapturedAtUtc: string;
  readonly closingCapturedAtUtc: string;
  readonly preparedByActorId: ActorId;
  readonly preparedByActorKind: ActorKind;
  readonly lines: readonly VanStockReconLineInput[];
  readonly review: VanStockReconReviewMetadata | null;
  readonly authorityNonClaims: VanStockReconNonClaims;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface TransitionVanStockReconRequest {
  readonly sessionId: VanStockReconSessionId;
  readonly tenantId: TenantId;
  readonly fromStatus: VanStockReconLifecycleStatus;
  readonly toStatus: VanStockReconLifecycleStatus;
  readonly expectedVersion: number;
  readonly currentVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly actorRole: VanStockReconActorRole;
  readonly hasUnresolvedDiscrepancies: boolean;
  readonly hasIncompleteLines: boolean;
  readonly transitionAtUtc: string;
  readonly reason: string;
}

export interface VanStockReconGroupTotal {
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly conditionBucket: VanStockConditionBucket;
  readonly expectedClosingQty: ScaledQuantity | null;
  readonly observedPhysicalClosingQty: ScaledQuantity | null;
  readonly varianceQty: ScaledQuantity | null;
  readonly lineCount: number;
  readonly discrepancyKinds: readonly VanStockDiscrepancyKind[];
}

export interface VanStockReconSummary {
  readonly contractVersion: typeof VAN_STOCK_RECON_CONTRACT_VERSION;
  readonly sessionId: VanStockReconSessionId;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly totalLines: number;
  readonly balancedLines: number;
  readonly incompleteLines: number;
  readonly discrepancyLines: number;
  readonly countsByDiscrepancyKind: Readonly<Record<VanStockDiscrepancyKind, number>>;
  readonly groupTotals: readonly VanStockReconGroupTotal[];
  readonly overallStatus: VanStockReconLifecycleStatus;
  readonly isAuthoritativeStockBalance: false;
  readonly postsStockMovements: false;
  readonly adjustsInventoryBalances: false;
  readonly authorizesFinancialCharges: false;
  readonly authorityNonClaims: VanStockReconNonClaims;
}
