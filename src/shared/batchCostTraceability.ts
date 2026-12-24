/**
 * P3.9.6 — Pure, Deterministic, Immutable, Non-Persistent Batch-Level Cost
 * Traceability Layer.
 *
 * STRICT SCOPE & BOUNDARIES:
 * - Connects P3.4 batch identity (`ProductBatchRecord`, `BatchId`), P3.6
 *   warehouse attribution (`WarehouseAttributionRef`, `InventoryPositionIdentity`),
 *   P3.3 ledger references (`InventoryTransactionId`, `StockMovementId`,
 *   `InventoryReferenceType`), P3.5 reservation references (`ReservationId`),
 *   P3.7 transfer/custody references (`TransferId`, `DispatchManifestId`,
 *   `DISPOSITION_BUCKET_KEYS`), P3.9.2 validated cost-evidence snapshots,
 *   P3.9.3 landed-cost allocations, and P3.9.5 cost-layer & cost-history models.
 * - Supports caller-supplied validated snapshots ONLY.
 * - Pure read-only traceability & reconciliation evaluator: NEVER mutates
 *   stock, reservations, batches, cost layers, or existing histories.
 * - NEVER infers batch cost from current stock or physical FEFO order.
 * - NEVER confuses physical FEFO selection with financial costing.
 * - NEVER executes or selects a costing method (FIFO / MWA / Specific Batch).
 * - NEVER computes inventory valuation, COGS, gross margin, or financial posting.
 * - ZERO persistence, DB, ORM, migrations, APIs, UI, or production activation.
 * - ZERO `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero
 *   floating-point arithmetic, zero `process.env`, zero network/fs/DB access.
 */

import {
  AiAuthorityLevel,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
  QUANTITY_SCALE,
} from './constants.ts';
import {
  validateBatchIdentifierStrict,
  validateBatchNumber,
  validateSupplierBatchRef,
  type BatchId,
  type ProductBatchRecord,
} from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  MAX_COST_EVIDENCE_COLLECTION_SIZE,
  MAX_COST_EVIDENCE_FINDINGS,
  MAX_COST_EVIDENCE_NESTING_DEPTH,
  MAX_COST_EVIDENCE_TOTAL_NODES,
  MAX_COST_PAISA,
  MAX_COST_TEXT_FIELD_LENGTH,
  SUPPORTED_COST_CURRENCY,
  normalizeNeutralExactDecimalRate,
  type CostEvidenceQualitySummary,
  type NeutralExactDecimalRate,
  type NormalizedCostEvidenceSnapshot,
  type NormalizedPaisaAmount,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  COSTING_POLICY_OWNER_DECISIONS,
  type UnresolvedOwnerDecision,
} from './costingPolicyArchitecture.ts';
import {
  CostLayerLifecycleStatus,
  type CostLayerCostComponentCategory,
  type CostLayerHistorySnapshotOutput,
  type NormalizedCostLayerRecord,
} from './costLayerHistory.ts';
import {
  DISPOSITION_BUCKET_KEYS,
  type DispositionBucketKey,
} from './custodyContracts.ts';
import {
  InventoryReferenceType,
  type InventoryTransactionId,
  type StockMovementId,
} from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
  type NormalizedEvidenceQuantity,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import type { ReservationId } from './inventoryReservation.ts';
import type { LandedCostAllocationOutput } from './landedCostAllocation.ts';
import {
  asPaisa,
  paisaToDecimalString,
  serializePaisa,
} from './money.ts';
import { EvidenceCondition } from './planningContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { DispatchManifestId, TransferId } from './transferContracts.ts';
import {
  validateInventoryPositionIdentity,
  validateWarehouseAttributionRef,
  type BatchTrackedInventoryPositionIdentity,
  type WarehouseAttributionRef,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const BATCH_COST_TRACEABILITY_SCHEMA_VERSION = 'p3.9.6.v1' as const;

export interface BatchCostTraceabilityNonClaims {
  readonly isPersistentTraceStore: false;
  readonly isDatabaseBacked: false;
  readonly isIdempotencyBacked: false;
  readonly isCostingMethodSelected: false;
  readonly activatedCostingMethod: null;
  readonly isCostingMethodExecuted: false;
  readonly isInventoryValuation: false;
  readonly isCogsOrMarginCalculation: false;
  readonly isFinancialPosting: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isFreeGoodsValued: false;
  readonly isFxConversionPerformed: false;
  readonly isCostInferredFromCurrentStock: false;
  readonly isCostInferredFromFefoOrder: false;
  readonly physicalFefoEqualsFinancialCosting: false;
  readonly isBatchAuthority: false;
  readonly isStockAuthority: false;
  readonly isReservationAuthority: false;
  readonly isWarehouseAuthority: false;
  readonly isTransferCustodyAuthority: false;
  readonly canMutateLedger: false;
  readonly canMutateCostLayers: false;
  readonly canMutateHistory: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const BATCH_COST_TRACEABILITY_NON_CLAIMS: BatchCostTraceabilityNonClaims =
  Object.freeze({
    isPersistentTraceStore: false,
    isDatabaseBacked: false,
    isIdempotencyBacked: false,
    isCostingMethodSelected: false,
    activatedCostingMethod: null,
    isCostingMethodExecuted: false,
    isInventoryValuation: false,
    isCogsOrMarginCalculation: false,
    isFinancialPosting: false,
    isTaxDeterminationOrAdvice: false,
    isFreeGoodsValued: false,
    isFxConversionPerformed: false,
    isCostInferredFromCurrentStock: false,
    isCostInferredFromFefoOrder: false,
    physicalFefoEqualsFinancialCosting: false,
    isBatchAuthority: false,
    isStockAuthority: false,
    isReservationAuthority: false,
    isWarehouseAuthority: false,
    isTransferCustodyAuthority: false,
    canMutateLedger: false,
    canMutateCostLayers: false,
    canMutateHistory: false,
    warehousePostingEnabled: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

// ---------------------------------------------------------------------------
// Enums & Finding Codes
// ---------------------------------------------------------------------------

export enum BatchTraceProvenanceOrigin {
  PurchaseReceiptLinked = 'PURCHASE_RECEIPT_LINKED',
  VerifiedOpeningBalanceLinked = 'VERIFIED_OPENING_BALANCE_LINKED',
  SupersedingCorrection = 'SUPERSEDING_CORRECTION',
}

export enum BatchTraceStatus {
  VerifiedComplete = 'VERIFIED_COMPLETE',
  IncompleteProvenance = 'INCOMPLETE_PROVENANCE',
  ConflictingEvidence = 'CONFLICTING_EVIDENCE',
  StaleEvidence = 'STALE_EVIDENCE',
  Unverifiable = 'UNVERIFIABLE',
}

export enum BatchAdjustmentEvidenceKind {
  ReturnToSupplier = 'RETURN_SUPPLIER',
  ReturnFromCustomer = 'RETURN_CUSTOMER',
  DamageLoss = 'DAMAGE_LOSS',
  ExpiryWriteOffRef = 'EXPIRY_WRITE_OFF_REF',
  CountAdjustmentRef = 'COUNT_ADJUSTMENT_REF',
  OtherDocumentedRef = 'OTHER_DOCUMENTED_REF',
}

export enum BatchTraceEventKind {
  BatchCostLinked = 'BATCH_COST_LINKED',
  LayerAttributionLinked = 'LAYER_ATTRIBUTION_LINKED',
  LandedCostComponentLinked = 'LANDED_COST_COMPONENT_LINKED',
  ReturnEvidenceLinked = 'RETURN_EVIDENCE_LINKED',
  DamageEvidenceLinked = 'DAMAGE_EVIDENCE_LINKED',
  AdjustmentEvidenceLinked = 'ADJUSTMENT_EVIDENCE_LINKED',
  TransferCustodyLinked = 'TRANSFER_CUSTODY_LINKED',
  TraceCorrectedBySupersession = 'TRACE_CORRECTED_BY_SUPERSESSION',
  TraceReversed = 'TRACE_REVERSED',
}

export enum BatchTraceFindingCode {
  MalformedInput = 'BATCH_TRACE_MALFORMED_INPUT',
  UnsafeObjectStructure = 'BATCH_TRACE_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'BATCH_TRACE_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'BATCH_TRACE_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'BATCH_TRACE_COLLECTION_LIMIT_EXCEEDED',
  SchemaVersionMismatch = 'BATCH_TRACE_SCHEMA_VERSION_MISMATCH',
  MissingTenantContext = 'BATCH_TRACE_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'BATCH_TRACE_UNTRUSTED_TENANT_CONTEXT',
  CrossTenantContamination = 'BATCH_TRACE_CROSS_TENANT_CONTAMINATION',
  UnverifiableWarehouseAccess = 'BATCH_TRACE_UNVERIFIABLE_WAREHOUSE_ACCESS',
  UnauthorizedWarehouseAccess = 'BATCH_TRACE_UNAUTHORIZED_WAREHOUSE_ACCESS',
  WarehouseAttributionInvalid = 'BATCH_TRACE_WAREHOUSE_ATTRIBUTION_INVALID',
  CrossWarehouseContamination = 'BATCH_TRACE_CROSS_WAREHOUSE_CONTAMINATION',
  InvalidIdentifier = 'BATCH_TRACE_INVALID_IDENTIFIER',
  InvalidBatchIdentity = 'BATCH_TRACE_INVALID_BATCH_IDENTITY',
  UnverifiedBatchReference = 'BATCH_TRACE_UNVERIFIED_BATCH_REFERENCE',
  BatchProductMismatch = 'BATCH_TRACE_BATCH_PRODUCT_MISMATCH',
  BatchUnitMismatch = 'BATCH_TRACE_BATCH_UNIT_MISMATCH',
  BatchSupplierMismatch = 'BATCH_TRACE_BATCH_SUPPLIER_MISMATCH',
  DuplicateTraceId = 'BATCH_TRACE_DUPLICATE_ID',
  DuplicateBatchRecord = 'BATCH_TRACE_DUPLICATE_BATCH_RECORD',
  ConflictingBatchReference = 'BATCH_TRACE_CONFLICTING_BATCH_REFERENCE',
  InvalidProvenanceOrigin = 'BATCH_TRACE_INVALID_PROVENANCE_ORIGIN',
  CostInferenceForbidden = 'BATCH_TRACE_COST_INFERENCE_FORBIDDEN',
  FefoCostConflationForbidden = 'BATCH_TRACE_FEFO_COST_CONFLATION_FORBIDDEN',
  MissingSupplierProvenance = 'BATCH_TRACE_MISSING_SUPPLIER_PROVENANCE',
  BrokenPurchaseLinkage = 'BATCH_TRACE_BROKEN_PURCHASE_LINKAGE',
  BrokenCostLayerLinkage = 'BATCH_TRACE_BROKEN_COST_LAYER_LINKAGE',
  BrokenHistoryLinkage = 'BATCH_TRACE_BROKEN_HISTORY_LINKAGE',
  BrokenLandedCostLinkage = 'BATCH_TRACE_BROKEN_LANDED_COST_LINKAGE',
  CurrencyMismatch = 'BATCH_TRACE_CURRENCY_MISMATCH',
  InvalidQuantity = 'BATCH_TRACE_INVALID_QUANTITY',
  QuantityConservationFailure = 'BATCH_TRACE_QUANTITY_CONSERVATION_FAILURE',
  InvalidMonetaryAmount = 'BATCH_TRACE_INVALID_MONETARY_AMOUNT',
  OverflowDetected = 'BATCH_TRACE_OVERFLOW_DETECTED',
  CostReconciliationFailure = 'BATCH_TRACE_COST_RECONCILIATION_FAILURE',
  InvalidUnitCostRate = 'BATCH_TRACE_INVALID_UNIT_COST_RATE',
  InvalidTimestamp = 'BATCH_TRACE_INVALID_TIMESTAMP',
  StaleOrUnverifiedEvidence = 'BATCH_TRACE_STALE_OR_UNVERIFIED_EVIDENCE',
  InvalidAdjustmentEvidence = 'BATCH_TRACE_INVALID_ADJUSTMENT_EVIDENCE',
  MissingAdjustmentProvenance = 'BATCH_TRACE_MISSING_ADJUSTMENT_PROVENANCE',
  NonConfirmedLossDisposition = 'BATCH_TRACE_NON_CONFIRMED_LOSS_DISPOSITION',
  DuplicateTraceEvent = 'BATCH_TRACE_DUPLICATE_EVENT',
  OrphanTraceEvent = 'BATCH_TRACE_ORPHAN_EVENT',
  DuplicateEventSequence = 'BATCH_TRACE_DUPLICATE_EVENT_SEQUENCE',
  BrokenTraceEventChain = 'BATCH_TRACE_BROKEN_EVENT_CHAIN',
  CrossTraceContamination = 'BATCH_TRACE_CROSS_TRACE_CONTAMINATION',
  EventQuantityReplayMismatch = 'BATCH_TRACE_EVENT_QUANTITY_REPLAY_MISMATCH',
  InvalidReversalReference = 'BATCH_TRACE_INVALID_REVERSAL_REFERENCE',
  DuplicateReversalForbidden = 'BATCH_TRACE_DUPLICATE_REVERSAL_FORBIDDEN',
  InvalidSupersessionReference = 'BATCH_TRACE_INVALID_SUPERSESSION_REFERENCE',
  SupersessionCycleDetected = 'BATCH_TRACE_SUPERSESSION_CYCLE_DETECTED',
  PhysicalBatchQuantityVariance = 'BATCH_TRACE_PHYSICAL_QUANTITY_VARIANCE',
  FefoSeparationNotice = 'BATCH_TRACE_FEFO_SEPARATION_NOTICE',
  EmptySnapshot = 'BATCH_TRACE_EMPTY_SNAPSHOT',
}

export type BatchTraceFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface BatchTraceFinding {
  readonly code: BatchTraceFindingCode;
  readonly severity: BatchTraceFindingSeverity;
  readonly field: string;
  readonly recordId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// Input & Output Domain Contracts
// ---------------------------------------------------------------------------

export interface BatchCostComponentRefInput {
  readonly componentRefId: string;
  readonly category: CostLayerCostComponentCategory;
  readonly amountPaisaInteger: string;
  readonly currency: string;
  readonly sourceRefId: string;
  readonly sourceComponentId: string | null;
}

export interface PhysicalFefoReferenceInput {
  readonly fefoRank: number | null;
  readonly expiryClassificationRef: string | null;
  /** Must strictly remain `false` (physical FEFO never equals financial cost order). */
  readonly usedAsCostBasis: boolean;
}

export interface RawBatchCostTraceInput {
  readonly traceId: string;
  readonly traceVersion: number;
  readonly provenanceOrigin: BatchTraceProvenanceOrigin | string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string;
  readonly batchNumber: string;
  readonly supplierBatchRef: string | null;
  readonly warehouseId: string;
  readonly warehouseAttribution: WarehouseAttributionRef;
  readonly supplierId: string | null;
  readonly sourceSnapshotId: string | null;
  readonly sourceInvoiceRefId: string | null;
  readonly sourcePurchaseLineId: string | null;
  readonly costLayerIds: readonly string[];
  readonly costHistoryEventIds: readonly string[];
  readonly inventoryTransactionId: string | null;
  readonly stockMovementId: string | null;
  readonly reservationId: string | null;
  readonly transferId: string | null;
  readonly dispatchManifestId: string | null;
  readonly currency: string;
  readonly attributedQuantityScaled: string;
  readonly consumedOrAdjustedQuantityScaled: string;
  readonly remainingAttributedQuantityScaled: string;
  readonly sourceExtendedCostPaisaInteger: string;
  readonly allocatedLandedCostPaisaInteger: string;
  readonly totalAttributedCostBasisPaisaInteger: string;
  readonly sourceUnitCostRateRaw: string | null;
  readonly componentRefs?: readonly BatchCostComponentRefInput[] | null;
  readonly physicalFefoRef?: PhysicalFefoReferenceInput | null;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly supersedesTraceId: string | null;
  readonly supersededByTraceId: string | null;
  readonly reversedByEventId: string | null;
  readonly correctionReasonCode: string | null;
}

export interface RawBatchAdjustmentEvidenceInput {
  readonly adjustmentId: string;
  readonly traceId: string;
  readonly adjustmentKind: BatchAdjustmentEvidenceKind | string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string;
  readonly warehouseId: string;
  readonly inventoryReferenceType: InventoryReferenceType | string;
  readonly dispositionBucket: DispositionBucketKey | string | null;
  readonly originalReceiptOrInvoiceRefId: string | null;
  readonly inventoryTransactionId: string | null;
  readonly stockMovementId: string | null;
  readonly quantityScaled: string;
  readonly currency: string;
  /** Caller-supplied reference cost basis only; `null` when unknown (never inferred). */
  readonly declaredCostBasisPaisaInteger: string | null;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface RawBatchTraceEventInput {
  readonly eventId: string;
  readonly traceId: string;
  readonly eventSequence: number;
  readonly eventKind: BatchTraceEventKind | string;
  readonly previousEventId: string | null;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string;
  readonly warehouseId: string;
  readonly currency: string;
  readonly quantityDeltaScaled: string;
  readonly costDeltaPaisaInteger: string;
  readonly linkedCostLayerId: string | null;
  readonly linkedCostHistoryEventId: string | null;
  readonly linkedAdjustmentId: string | null;
  readonly reversalOfEventId: string | null;
  readonly supersedingTraceId: string | null;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface BatchQuantityComparisonInput {
  readonly comparisonId: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string;
  readonly warehouseId: string;
  readonly physicalBatchOnHandScaled: string;
  readonly sourceRefId: string;
  readonly asOfUtc: string;
}

export interface NormalizedBatchCostComponentRef {
  readonly componentRefId: string;
  readonly category: CostLayerCostComponentCategory;
  readonly amount: NormalizedPaisaAmount;
  readonly sourceRefId: string;
  readonly sourceComponentId: string | null;
  readonly verifiedAgainstAllocation: boolean;
}

export interface NormalizedBatchCostTraceRecord {
  readonly traceId: string;
  readonly traceVersion: number;
  readonly traceStatus: BatchTraceStatus;
  readonly provenanceOrigin: BatchTraceProvenanceOrigin;
  readonly tenantId: TenantId;
  readonly positionIdentity: BatchTrackedInventoryPositionIdentity;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly batchNumber: string;
  readonly supplierBatchRef: string | null;
  readonly warehouseId: WarehouseId;
  readonly warehouseAttribution: WarehouseAttributionRef;
  readonly supplierId: SupplierId | null;
  readonly sourceSnapshotId: string | null;
  readonly sourceInvoiceRefId: string | null;
  readonly sourcePurchaseLineId: string | null;
  readonly costLayerIds: readonly string[];
  readonly costHistoryEventIds: readonly string[];
  readonly inventoryTransactionId: InventoryTransactionId | null;
  readonly stockMovementId: StockMovementId | null;
  readonly reservationId: ReservationId | null;
  readonly transferId: TransferId | null;
  readonly dispatchManifestId: DispatchManifestId | null;
  readonly currency: SupportedCostCurrency;
  readonly attributedQuantity: NormalizedEvidenceQuantity;
  readonly consumedOrAdjustedQuantity: NormalizedEvidenceQuantity;
  readonly remainingAttributedQuantity: NormalizedEvidenceQuantity;
  readonly sourceExtendedCost: NormalizedPaisaAmount;
  readonly allocatedLandedCost: NormalizedPaisaAmount;
  readonly totalAttributedCostBasis: NormalizedPaisaAmount;
  readonly sourceUnitCostRate: NeutralExactDecimalRate | null;
  readonly componentRefs: readonly NormalizedBatchCostComponentRef[];
  readonly physicalFefoRef: Readonly<{
    fefoRank: number | null;
    expiryClassificationRef: string | null;
    usedAsCostBasis: false;
  }> | null;
  readonly effectiveAt: NormalizedTimestamp;
  readonly recordedAt: NormalizedTimestamp;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly supersedesTraceId: string | null;
  readonly supersededByTraceId: string | null;
  readonly reversedByEventId: string | null;
  readonly correctionReasonCode: string | null;
  readonly isAuthoritativeBatchRecord: false;
  readonly isAuthoritativeStockBalance: false;
}

export interface NormalizedBatchAdjustmentEvidence {
  readonly adjustmentId: string;
  readonly traceId: string;
  readonly adjustmentKind: BatchAdjustmentEvidenceKind;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly warehouseId: WarehouseId;
  readonly inventoryReferenceType: InventoryReferenceType;
  readonly dispositionBucket: DispositionBucketKey | null;
  readonly originalReceiptOrInvoiceRefId: string | null;
  readonly inventoryTransactionId: InventoryTransactionId | null;
  readonly stockMovementId: StockMovementId | null;
  readonly quantity: NormalizedEvidenceQuantity;
  readonly currency: SupportedCostCurrency;
  readonly declaredCostBasis: NormalizedPaisaAmount | null;
  readonly effectiveAt: NormalizedTimestamp;
  readonly recordedAt: NormalizedTimestamp;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly isPostedFinancialAdjustment: false;
}

export interface NormalizedBatchTraceEvent {
  readonly eventId: string;
  readonly traceId: string;
  readonly eventSequence: number;
  readonly eventKind: BatchTraceEventKind;
  readonly previousEventId: string | null;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly warehouseId: WarehouseId;
  readonly currency: SupportedCostCurrency;
  readonly quantityDeltaScaled: string;
  readonly costDelta: NormalizedPaisaAmount;
  readonly linkedCostLayerId: string | null;
  readonly linkedCostHistoryEventId: string | null;
  readonly linkedAdjustmentId: string | null;
  readonly reversalOfEventId: string | null;
  readonly supersedingTraceId: string | null;
  readonly effectiveAt: NormalizedTimestamp;
  readonly recordedAt: NormalizedTimestamp;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface BatchQuantityReconciliation {
  readonly comparisonId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly warehouseId: WarehouseId;
  readonly activeTraceCount: number;
  readonly physicalBatchOnHandScaled: string;
  readonly tracedRemainingQuantityScaled: string;
  /** `tracedRemaining - physicalBatchOnHand` (exact BigInt integer string, scale=1000). */
  readonly varianceScaled: string;
  readonly reconcilesExactly: boolean;
  readonly isAuthoritativeStockBalance: false;
}

export interface BatchCostTraceabilityRequest {
  readonly schemaVersion: typeof BATCH_COST_TRACEABILITY_SCHEMA_VERSION;
  readonly traceabilitySnapshotId: string;
  readonly batchRecords: readonly ProductBatchRecord[];
  readonly batchTraces: readonly RawBatchCostTraceInput[];
  readonly adjustmentEvidence?: readonly RawBatchAdjustmentEvidenceInput[];
  readonly traceabilityEvents?: readonly RawBatchTraceEventInput[];
  readonly batchQuantityComparisons?: readonly BatchQuantityComparisonInput[];
  /** Optional validated upstream snapshots for cross-authority linkage verification. */
  readonly costEvidenceSnapshot?: NormalizedCostEvidenceSnapshot | null;
  readonly costEvidenceQuality?: CostEvidenceQualitySummary | null;
  readonly landedCostAllocation?: LandedCostAllocationOutput | null;
  readonly costLayerHistory?: CostLayerHistorySnapshotOutput | null;
  /** Explicit ISO-8601 UTC evaluation reference time (NEVER `Date.now()`). */
  readonly referenceTime: string;
  readonly maxAgeMs?: number | null;
}

export interface BatchCostTraceabilityOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface BatchCostTraceabilityReconciliationSummary {
  readonly verifiedBatchRecordCount: number;
  readonly traceCount: number;
  readonly activeTraceCount: number;
  readonly supersededTraceCount: number;
  readonly reversedTraceCount: number;
  readonly adjustmentEvidenceCount: number;
  readonly traceabilityEventCount: number;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
  readonly totalActiveSourceCost: NormalizedPaisaAmount;
  readonly totalActiveAllocatedLandedCost: NormalizedPaisaAmount;
  readonly totalActiveAttributedCostBasis: NormalizedPaisaAmount;
  readonly totalActiveRemainingQuantityScaled: string;
  readonly allTracesReconcileInternally: boolean;
  readonly allEventChainsValid: boolean;
  readonly inventoryValuationComputed: false;
  readonly cogsComputed: false;
  readonly grossMarginComputed: false;
}

export interface BatchCostTraceabilityOutput {
  readonly schemaVersion: typeof BATCH_COST_TRACEABILITY_SCHEMA_VERSION;
  readonly evaluationRunId: string;
  readonly traceabilitySnapshotId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly currency: SupportedCostCurrency;
  readonly evaluatedAt: NormalizedTimestamp;
  readonly traces: readonly NormalizedBatchCostTraceRecord[];
  readonly adjustmentEvidence: readonly NormalizedBatchAdjustmentEvidence[];
  readonly traceabilityEvents: readonly NormalizedBatchTraceEvent[];
  readonly batchQuantityReconciliations: readonly BatchQuantityReconciliation[];
  readonly reconciliation: BatchCostTraceabilityReconciliationSummary;
  readonly unresolvedOwnerDecisions: readonly UnresolvedOwnerDecision[];
  readonly nonClaims: BatchCostTraceabilityNonClaims;
}

export interface BatchCostTraceabilityResult {
  readonly ok: boolean;
  readonly traceability: BatchCostTraceabilityOutput | null;
  readonly findings: readonly BatchTraceFinding[];
  readonly truncatedFindingCount: number;
  readonly nonClaims: BatchCostTraceabilityNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Canonical UTF-16 Sort, Hardening)
// ---------------------------------------------------------------------------

const STRICT_INT_RE = /^-?\d+$/;
const SAFE_ID_RE = /^[A-Za-z0-9._:/-]+$/;
const SAFE_TEXT_CTRL_RE = /[\u0000-\u001F\u007F]/;

const VALID_ORIGINS = new Set<string>(Object.values(BatchTraceProvenanceOrigin));
const VALID_ADJUSTMENT_KINDS = new Set<string>(Object.values(BatchAdjustmentEvidenceKind));
const VALID_EVENT_KINDS = new Set<string>(Object.values(BatchTraceEventKind));
const VALID_INVENTORY_REF_TYPES = new Set<string>(Object.values(InventoryReferenceType));
const VALID_DISPOSITION_BUCKETS = new Set<string>(DISPOSITION_BUCKET_KEYS);
const VALID_COMPONENT_CATS = new Set<string>([
  'source_purchase',
  'freight_handling',
  'trade_discount_rebate',
  'non_recoverable_tax',
]);

const FORBIDDEN_ORIGIN_TOKENS = new Set<string>([
  'INFERRED_FROM_CURRENT_STOCK',
  'CURRENT_STOCK_SNAPSHOT',
  'FROM_CURRENT_STOCK_SNAPSHOT',
  'INFERRED_FROM_FEFO_ORDER',
  'FEFO_SELECTION_ORDER',
  'FABRICATED_BATCH_COST',
]);

const UNUSABLE_QUALITY_STATUSES = new Set<string>([
  'INVALID',
  'CONFLICTING',
  'STALE',
  'UNVERIFIED',
  'INSUFFICIENT_DATA',
]);

const LOSS_ADJUSTMENT_KINDS = new Set<string>([
  BatchAdjustmentEvidenceKind.DamageLoss,
  BatchAdjustmentEvidenceKind.ExpiryWriteOffRef,
]);

const RETURN_ADJUSTMENT_KINDS = new Set<string>([
  BatchAdjustmentEvidenceKind.ReturnToSupplier,
  BatchAdjustmentEvidenceKind.ReturnFromCustomer,
]);

function compareCanonicalStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_COST_TEXT_FIELD_LENGTH &&
    value.trim() === value &&
    !SAFE_TEXT_CTRL_RE.test(value) &&
    SAFE_ID_RE.test(value)
  );
}

function parseStrictBigIntString(raw: unknown): bigint | null {
  if (typeof raw !== 'string') return null;
  if (raw.trim() !== raw || !STRICT_INT_RE.test(raw) || raw.length > 30) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

function isWithinBounds(val: bigint): boolean {
  return val >= -MAX_COST_PAISA && val <= MAX_COST_PAISA;
}

function formatNormalizedPaisa(value: bigint): NormalizedPaisaAmount {
  const branded = asPaisa(value);
  return {
    paisaInteger: serializePaisa(branded),
    scale: PAISA_PER_UNIT,
    decimals: MONEY_DECIMALS,
    currency: SUPPORTED_COST_CURRENCY,
    majorDecimalString: paisaToDecimalString(branded),
    isNegative: value < 0n,
    isExplicitZero: value === 0n,
  };
}

function formatScaledQty(scaled: bigint): NormalizedEvidenceQuantity {
  const abs = scaled < 0n ? -scaled : scaled;
  const whole = abs / 1000n;
  const frac = (abs % 1000n).toString().padStart(3, '0');
  return {
    scaledInteger: scaled.toString(),
    scale: QUANTITY_SCALE,
    decimalString: `${scaled < 0n ? '-' : ''}${whole}.${frac}`,
    isExplicitZero: scaled === 0n,
  };
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) {
      deepFreeze(obj[i], seen);
    }
  } else {
    for (const key of Object.keys(obj)) {
      deepFreeze((obj as Record<string, unknown>)[key], seen);
    }
  }
  return Object.freeze(value);
}

class FindingCollector {
  readonly findings: BatchTraceFinding[] = [];
  truncatedCount = 0;
  private readonly maxFindings: number;

  constructor(maxFindings = MAX_COST_EVIDENCE_FINDINGS) {
    this.maxFindings = maxFindings;
  }

  add(
    code: BatchTraceFindingCode,
    severity: BatchTraceFindingSeverity,
    field: string,
    recordId: string | null,
    explanation: string,
  ): void {
    if (this.findings.length >= this.maxFindings) {
      this.truncatedCount += 1;
      return;
    }
    this.findings.push({ code, severity, field, recordId, explanation });
  }

  hasBlocking(): boolean {
    return this.findings.some((f) => f.severity === 'critical' || f.severity === 'error');
  }
}

const SEVERITY_ORDER: Readonly<Record<BatchTraceFindingSeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

function sortFindings(findings: readonly BatchTraceFinding[]): BatchTraceFinding[] {
  return [...findings].sort((a, b) => {
    const s = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (s !== 0) return s;
    const c = compareCanonicalStrings(a.code, b.code);
    if (c !== 0) return c;
    const f = compareCanonicalStrings(a.field, b.field);
    if (f !== 0) return f;
    return compareCanonicalStrings(a.recordId ?? '', b.recordId ?? '');
  });
}

function failResult(collector: FindingCollector): BatchCostTraceabilityResult {
  return deepFreeze({
    ok: false,
    traceability: null,
    findings: sortFindings(collector.findings),
    truncatedFindingCount: collector.truncatedCount,
    nonClaims: BATCH_COST_TRACEABILITY_NON_CLAIMS,
  });
}

interface StructureGuardOptions {
  readonly maxDepth: number;
  readonly maxCollectionSize: number;
  readonly maxTotalNodes: number;
}

function inspectObjectSafety(
  root: unknown,
  limits: StructureGuardOptions,
  collector: FindingCollector,
): boolean {
  const activeStack = new WeakSet<object>();
  let nodeCount = 0;

  const visit = (value: unknown, path: string, depth: number): boolean => {
    nodeCount += 1;
    if (nodeCount > limits.maxTotalNodes) {
      collector.add(
        BatchTraceFindingCode.StructureLimitExceeded,
        'critical',
        path,
        null,
        `Total node count exceeded limit (${limits.maxTotalNodes}).`,
      );
      return false;
    }
    if (depth > limits.maxDepth) {
      collector.add(
        BatchTraceFindingCode.StructureLimitExceeded,
        'critical',
        path,
        null,
        `Object nesting depth exceeded limit (${limits.maxDepth}).`,
      );
      return false;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        collector.add(
          BatchTraceFindingCode.UnsafeObjectStructure,
          'critical',
          path,
          null,
          `Disallowed runtime type "${typeof value}" in caller input.`,
        );
        return false;
      }
      if (typeof value === 'number' && !Number.isFinite(value)) {
        collector.add(
          BatchTraceFindingCode.MalformedInput,
          'error',
          path,
          null,
          'Non-finite number (NaN/Infinity) is forbidden.',
        );
        return false;
      }
      return true;
    }
    if (activeStack.has(value)) {
      collector.add(
        BatchTraceFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        null,
        'Circular reference detected in caller input.',
      );
      return false;
    }
    activeStack.add(value);

    if (Array.isArray(value)) {
      if (value.length > limits.maxCollectionSize) {
        collector.add(
          BatchTraceFindingCode.CollectionLimitExceeded,
          'critical',
          path,
          null,
          `Array length ${value.length} exceeded limit (${limits.maxCollectionSize}).`,
        );
        activeStack.delete(value);
        return false;
      }
      for (let i = 0; i < value.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          collector.add(
            BatchTraceFindingCode.UnsafeObjectStructure,
            'critical',
            `${path}[${i}]`,
            null,
            'Accessor getter/setter property is forbidden.',
          );
          activeStack.delete(value);
          return false;
        }
        if (!visit(value[i], `${path}[${i}]`, depth + 1)) {
          activeStack.delete(value);
          return false;
        }
      }
      activeStack.delete(value);
      return true;
    }

    if (!isPlainObject(value)) {
      collector.add(
        BatchTraceFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        null,
        'Non-plain object / class instance is forbidden in caller input.',
      );
      activeStack.delete(value);
      return false;
    }

    const keys = Object.getOwnPropertyNames(value);
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        collector.add(
          BatchTraceFindingCode.PrototypePollutionKey,
          'critical',
          `${path}.${key}`,
          null,
          `Forbidden prototype-pollution key "${key}" detected.`,
        );
        activeStack.delete(value);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        collector.add(
          BatchTraceFindingCode.UnsafeObjectStructure,
          'critical',
          `${path}.${key}`,
          null,
          'Accessor getter/setter property is forbidden.',
        );
        activeStack.delete(value);
        return false;
      }
      if (!visit((value as Record<string, unknown>)[key], `${path}.${key}`, depth + 1)) {
        activeStack.delete(value);
        return false;
      }
    }
    activeStack.delete(value);
    return true;
  };

  return visit(root, 'root', 0);
}

function validateTenantContext(
  ctx: TenantContext | null | undefined,
  collector: FindingCollector,
): TenantId | null {
  if (!ctx || !isPlainObject(ctx)) {
    collector.add(
      BatchTraceFindingCode.MissingTenantContext,
      'critical',
      'options.trustedTenantContext',
      null,
      'Verified auth_token TenantContext is required.',
    );
    return null;
  }
  if (ctx.source !== 'auth_token' || !isValidIdentifier(ctx.tenantId)) {
    collector.add(
      BatchTraceFindingCode.UntrustedTenantContext,
      'critical',
      'options.trustedTenantContext',
      null,
      'TenantContext must originate strictly from verified auth_token with a valid tenantId.',
    );
    return null;
  }
  return ctx.tenantId as TenantId;
}

function validateWarehouseAuthorization(
  referencedWarehouses: readonly WarehouseId[],
  trustedTenantId: TenantId,
  grant: WarehouseAccessGrant | null | undefined,
  collector: FindingCollector,
): void {
  if (referencedWarehouses.length === 0) return;
  const unique = Array.from(new Set(referencedWarehouses)).sort(compareCanonicalStrings);

  if (!grant || !isPlainObject(grant)) {
    collector.add(
      BatchTraceFindingCode.UnverifiableWarehouseAccess,
      'critical',
      'options.warehouseAccessGrant',
      null,
      'MW-GAP-10: Verified WarehouseAccessGrant is required whenever any warehouseId is referenced.',
    );
    return;
  }
  if (
    grant.status !== 'explicit_allowlist' ||
    grant.source !== 'server_verified_allowlist' ||
    !Array.isArray(grant.allowedWarehouseIds)
  ) {
    collector.add(
      BatchTraceFindingCode.UnverifiableWarehouseAccess,
      'critical',
      'options.warehouseAccessGrant',
      null,
      'MW-GAP-10: WarehouseAccessGrant must carry explicit_allowlist from server_verified_allowlist.',
    );
    return;
  }
  if (grant.tenantId !== trustedTenantId) {
    collector.add(
      BatchTraceFindingCode.CrossTenantContamination,
      'critical',
      'options.warehouseAccessGrant.tenantId',
      null,
      'WarehouseAccessGrant tenantId does not match trusted auth_token tenantId.',
    );
    return;
  }

  const allowed = new Set<string>(grant.allowedWarehouseIds);
  for (const whId of unique) {
    if (!allowed.has(whId)) {
      collector.add(
        BatchTraceFindingCode.UnauthorizedWarehouseAccess,
        'critical',
        'options.warehouseAccessGrant.allowedWarehouseIds',
        whId,
        `Warehouse "${whId}" is not permitted by MW-GAP-10 allowlist grant.`,
      );
    }
  }
}

function checkFreshness(
  ts: NormalizedTimestamp,
  refMs: number,
  maxAgeMs: number | null,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): boolean {
  const tsMs = Date.parse(ts.utc);
  if (Number.isNaN(tsMs)) return false;
  if (tsMs > refMs) {
    collector.add(
      BatchTraceFindingCode.InvalidTimestamp,
      'error',
      field,
      recordId,
      `Timestamp "${ts.utc}" is after explicit referenceTime.`,
    );
    return false;
  }
  if (maxAgeMs !== null && refMs - tsMs > maxAgeMs) {
    collector.add(
      BatchTraceFindingCode.StaleOrUnverifiedEvidence,
      'error',
      field,
      recordId,
      `Timestamp "${ts.utc}" exceeds maxAgeMs=${maxAgeMs}.`,
    );
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Primary Pure Evaluator
// ---------------------------------------------------------------------------

/**
 * Validates and reconciles a pure, deterministic, non-persistent batch-level
 * cost traceability snapshot against caller-supplied P3.4 batch records and
 * optional P3.9.2 / P3.9.3 / P3.9.5 validated snapshots.
 */
export function evaluateBatchCostTraceability(
  request: BatchCostTraceabilityRequest,
  options: BatchCostTraceabilityOptions = {},
): BatchCostTraceabilityResult {
  const collector = new FindingCollector();

  const limits: StructureGuardOptions = {
    maxCollectionSize:
      typeof options.maxCollectionSize === 'number' && options.maxCollectionSize > 0
        ? Math.min(options.maxCollectionSize, MAX_COST_EVIDENCE_COLLECTION_SIZE)
        : MAX_COST_EVIDENCE_COLLECTION_SIZE,
    maxDepth:
      typeof options.maxNestingDepth === 'number' && options.maxNestingDepth > 0
        ? Math.min(options.maxNestingDepth, MAX_COST_EVIDENCE_NESTING_DEPTH)
        : MAX_COST_EVIDENCE_NESTING_DEPTH,
    maxTotalNodes:
      typeof options.maxTotalNodes === 'number' && options.maxTotalNodes > 0
        ? Math.min(options.maxTotalNodes, MAX_COST_EVIDENCE_TOTAL_NODES)
        : MAX_COST_EVIDENCE_TOTAL_NODES,
  };

  if (!inspectObjectSafety(request, limits, collector)) {
    return failResult(collector);
  }
  if (!isPlainObject(request)) {
    collector.add(
      BatchTraceFindingCode.MalformedInput,
      'critical',
      'request',
      null,
      'Traceability request must be a plain object.',
    );
    return failResult(collector);
  }

  const req = request as unknown as BatchCostTraceabilityRequest;
  if (req.schemaVersion !== BATCH_COST_TRACEABILITY_SCHEMA_VERSION) {
    collector.add(
      BatchTraceFindingCode.SchemaVersionMismatch,
      'critical',
      'schemaVersion',
      null,
      `Expected schemaVersion "${BATCH_COST_TRACEABILITY_SCHEMA_VERSION}".`,
    );
    return failResult(collector);
  }
  if (!isValidIdentifier(req.traceabilitySnapshotId)) {
    collector.add(
      BatchTraceFindingCode.InvalidIdentifier,
      'error',
      'traceabilitySnapshotId',
      null,
      'traceabilitySnapshotId must be a valid non-empty identifier.',
    );
  }

  const trustedTenantId = validateTenantContext(options.trustedTenantContext, collector);
  if (!trustedTenantId) {
    return failResult(collector);
  }

  // Explicit referenceTime only (NEVER Date.now()).
  const refParsed = parseStrictIsoTimestamp(req.referenceTime, 'referenceTime');
  if (!refParsed.valid) {
    collector.add(
      BatchTraceFindingCode.InvalidTimestamp,
      'critical',
      'referenceTime',
      null,
      `Invalid explicit referenceTime: ${refParsed.explanation}`,
    );
    return failResult(collector);
  }
  const evaluatedAt = refParsed.value;
  const refMs = Date.parse(evaluatedAt.utc);

  let maxAgeMs: number | null = null;
  if (req.maxAgeMs !== null && req.maxAgeMs !== undefined) {
    if (
      typeof req.maxAgeMs !== 'number' ||
      !Number.isInteger(req.maxAgeMs) ||
      req.maxAgeMs < 0
    ) {
      collector.add(
        BatchTraceFindingCode.MalformedInput,
        'error',
        'maxAgeMs',
        null,
        'maxAgeMs must be a non-negative integer or null.',
      );
    } else {
      maxAgeMs = req.maxAgeMs;
    }
  }

  const rawBatchRecords = Array.isArray(req.batchRecords) ? req.batchRecords : null;
  const rawTraces = Array.isArray(req.batchTraces) ? req.batchTraces : null;
  const rawAdjustments =
    req.adjustmentEvidence === undefined ? [] : req.adjustmentEvidence;
  const rawEvents =
    req.traceabilityEvents === undefined ? [] : req.traceabilityEvents;
  const rawComparisons =
    req.batchQuantityComparisons === undefined ? [] : req.batchQuantityComparisons;

  if (!rawBatchRecords || !rawTraces || !Array.isArray(rawAdjustments) || !Array.isArray(rawEvents) || !Array.isArray(rawComparisons)) {
    collector.add(
      BatchTraceFindingCode.MalformedInput,
      'critical',
      'collections',
      null,
      'batchRecords and batchTraces (plus optional adjustmentEvidence/traceabilityEvents/batchQuantityComparisons) must be arrays.',
    );
    return failResult(collector);
  }

  if (rawTraces.length === 0) {
    collector.add(
      BatchTraceFindingCode.EmptySnapshot,
      'error',
      'batchTraces',
      null,
      'Traceability snapshot must contain at least one batch trace record.',
    );
    return failResult(collector);
  }

  // 1. Index and strictly validate P3.4 batch records (never create substitute authority).
  const batchRecordMap = new Map<string, ProductBatchRecord>();
  for (let i = 0; i < rawBatchRecords.length; i += 1) {
    const rec = rawBatchRecords[i];
    if (!isPlainObject(rec) || !isPlainObject((rec as unknown as ProductBatchRecord).identity)) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'error',
        `batchRecords[${i}]`,
        null,
        'Batch record must be a plain ProductBatchRecord with identity.',
      );
      continue;
    }
    const batchRec = rec as unknown as ProductBatchRecord;
    const idCheck = validateBatchIdentifierStrict(batchRec.identity.id, 'identity.id');
    if (!idCheck.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'error',
        `batchRecords[${i}].identity.id`,
        null,
        idCheck.message,
      );
      continue;
    }
    const numCheck = validateBatchNumber(batchRec.identity.batchNumber);
    if (!numCheck.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'error',
        `batchRecords[${i}].identity.batchNumber`,
        idCheck.value,
        numCheck.message,
      );
      continue;
    }
    const supBatchCheck = validateSupplierBatchRef(batchRec.identity.supplierBatchRef);
    if (!supBatchCheck.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'error',
        `batchRecords[${i}].identity.supplierBatchRef`,
        idCheck.value,
        supBatchCheck.message,
      );
      continue;
    }
    if (batchRec.identity.tenantId !== trustedTenantId) {
      collector.add(
        BatchTraceFindingCode.CrossTenantContamination,
        'critical',
        `batchRecords[${i}].identity.tenantId`,
        idCheck.value,
        'P3.4 batch record tenantId does not match trusted auth_token tenantId.',
      );
      continue;
    }
    if (!isValidIdentifier(batchRec.identity.productId) || !isValidIdentifier(batchRec.identity.baseUnitId)) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'error',
        `batchRecords[${i}].identity`,
        idCheck.value,
        'Batch record productId and baseUnitId must be valid identifiers.',
      );
      continue;
    }
    if (batchRecordMap.has(idCheck.value)) {
      collector.add(
        BatchTraceFindingCode.DuplicateBatchRecord,
        'critical',
        `batchRecords[${i}].identity.id`,
        idCheck.value,
        `Duplicate P3.4 batch record id "${idCheck.value}".`,
      );
      continue;
    }
    batchRecordMap.set(idCheck.value, batchRec);
  }

  // 2. Index optional upstream P3.9.2 / P3.9.3 / P3.9.5 snapshots (tenant-checked).
  const referencedWarehouses: WarehouseId[] = [];
  const invoiceMap = new Map<string, { supplierId: SupplierId; warehouseId: WarehouseId | null }>();
  const purchaseLineMap = new Map<
    string,
    {
      supplierId: SupplierId | null;
      supplierInvoiceRefId: string | null;
      productId: ProductId | null;
      baseUnitId: UnitId | null;
      batchId: BatchId | null;
      warehouseId: WarehouseId | null;
    }
  >();
  if (req.costEvidenceQuality !== undefined && req.costEvidenceQuality !== null) {
    if (
      !isPlainObject(req.costEvidenceQuality) ||
      req.costEvidenceQuality.isUsableDownstream !== true ||
      UNUSABLE_QUALITY_STATUSES.has(req.costEvidenceQuality.status)
    ) {
      collector.add(
        BatchTraceFindingCode.StaleOrUnverifiedEvidence,
        'error',
        'costEvidenceQuality',
        null,
        'Supplied P3.9.2 costEvidenceQuality summary is unusable downstream.',
      );
    }
  }
  if (req.costEvidenceSnapshot !== undefined && req.costEvidenceSnapshot !== null) {
    const snap = req.costEvidenceSnapshot;
    if (snap.tenantId !== trustedTenantId || snap.tenantIdentitySource !== 'auth_token') {
      collector.add(
        BatchTraceFindingCode.CrossTenantContamination,
        'critical',
        'costEvidenceSnapshot.tenantId',
        snap.snapshotId ?? null,
        'P3.9.2 snapshot tenantId/source does not match trusted auth_token context.',
      );
    } else {
      if (snap.warehouseId) referencedWarehouses.push(snap.warehouseId);
      for (const inv of snap.supplierInvoices) {
        invoiceMap.set(inv.invoiceRefId, {
          supplierId: inv.supplierId,
          warehouseId: inv.warehouseId,
        });
      }
      for (const pl of snap.purchaseLines) {
        purchaseLineMap.set(pl.lineId, {
          supplierId: pl.supplierId,
          supplierInvoiceRefId: pl.supplierInvoiceRefId,
          productId: pl.linkage.productId,
          baseUnitId: pl.linkage.baseUnitId,
          batchId: pl.linkage.batchId,
          warehouseId: pl.linkage.warehouseId,
        });
      }
    }
  }

  const allocationLineMap = new Map<
    string,
    { batchId: string | null; warehouseId: WarehouseId | null; netPaisa: bigint }
  >();
  const allocationComponentMap = new Map<
    string,
    { category: string; linePaisa: ReadonlyMap<string, bigint> }
  >();
  if (req.landedCostAllocation !== undefined && req.landedCostAllocation !== null) {
    const alloc = req.landedCostAllocation;
    if (alloc.tenantId !== trustedTenantId || alloc.tenantIdentitySource !== 'auth_token') {
      collector.add(
        BatchTraceFindingCode.CrossTenantContamination,
        'critical',
        'landedCostAllocation.tenantId',
        alloc.allocationRunId ?? null,
        'P3.9.3 landedCostAllocation tenantId/source does not match trusted auth_token context.',
      );
    } else if (!alloc.reconciliation.reconcilesExactly) {
      collector.add(
        BatchTraceFindingCode.BrokenLandedCostLinkage,
        'error',
        'landedCostAllocation.reconciliation',
        alloc.allocationRunId ?? null,
        'P3.9.3 landedCostAllocation does not reconcile exactly.',
      );
    } else {
      for (const t of alloc.lineSummaries) {
        const net = parseStrictBigIntString(t.netAllocatedAdjustment.paisaInteger);
        if (net !== null) {
          allocationLineMap.set(t.lineId, {
            batchId: t.batchId,
            warehouseId: t.warehouseId,
            netPaisa: net,
          });
        }
        if (t.warehouseId) referencedWarehouses.push(t.warehouseId);
      }
      for (const comp of alloc.componentAllocations) {
        const lineMap = new Map<string, bigint>();
        for (const la of comp.lineAllocations) {
          const share = parseStrictBigIntString(la.allocatedPaisa.paisaInteger);
          if (share !== null) lineMap.set(la.lineId, share);
        }
        allocationComponentMap.set(`${comp.category}::${comp.sourceComponentId}`, {
          category: comp.category,
          linePaisa: lineMap,
        });
      }
    }
  }

  const layerMap = new Map<string, NormalizedCostLayerRecord>();
  const layerEventSet = new Set<string>();
  const layerEventToLayerMap = new Map<string, string>();
  if (req.costLayerHistory !== undefined && req.costLayerHistory !== null) {
    const clh = req.costLayerHistory;
    if (clh.tenantId !== trustedTenantId || clh.tenantIdentitySource !== 'auth_token') {
      collector.add(
        BatchTraceFindingCode.CrossTenantContamination,
        'critical',
        'costLayerHistory.tenantId',
        clh.historySnapshotId ?? null,
        'P3.9.5 costLayerHistory tenantId/source does not match trusted auth_token context.',
      );
    } else if (!clh.reconciliation.allLayersReconcileInternally || !clh.reconciliation.allHistoryChainsValid) {
      collector.add(
        BatchTraceFindingCode.BrokenCostLayerLinkage,
        'error',
        'costLayerHistory.reconciliation',
        clh.historySnapshotId ?? null,
        'P3.9.5 costLayerHistory reconciliation or chain integrity check failed.',
      );
    } else {
      for (const l of clh.layers) {
        layerMap.set(l.layerId, l);
        if (l.warehouseId) referencedWarehouses.push(l.warehouseId);
      }
      for (const ev of clh.historyEvents) {
        layerEventSet.add(ev.eventId);
        layerEventToLayerMap.set(ev.eventId, ev.layerId);
      }
    }
  }

  // 3. Validate and normalize batch cost trace records.
  const normalizedTraces: NormalizedBatchCostTraceRecord[] = [];
  const traceMap = new Map<string, NormalizedBatchCostTraceRecord>();
  const activeLayerAssignments = new Map<string, string>();
  const seenTraceIds = new Set<string>();

  for (let i = 0; i < rawTraces.length; i += 1) {
    const raw = rawTraces[i];
    if (!isPlainObject(raw)) {
      collector.add(
        BatchTraceFindingCode.MalformedInput,
        'error',
        `batchTraces[${i}]`,
        null,
        'Batch trace record must be a plain object.',
      );
      continue;
    }
    const tr = raw as unknown as RawBatchCostTraceInput;
    const trId = isValidIdentifier(tr.traceId) ? tr.traceId : null;
    if (!trId) {
      collector.add(
        BatchTraceFindingCode.InvalidIdentifier,
        'error',
        `batchTraces[${i}].traceId`,
        null,
        'traceId must be a valid non-empty identifier.',
      );
      continue;
    }
    if (seenTraceIds.has(trId)) {
      collector.add(
        BatchTraceFindingCode.DuplicateTraceId,
        'critical',
        `batchTraces.${trId}.traceId`,
        trId,
        `Duplicate traceId "${trId}".`,
      );
      continue;
    }
    seenTraceIds.add(trId);

    if (typeof tr.traceVersion !== 'number' || !Number.isInteger(tr.traceVersion) || tr.traceVersion < 1) {
      collector.add(
        BatchTraceFindingCode.MalformedInput,
        'error',
        `batchTraces.${trId}.traceVersion`,
        trId,
        'traceVersion must be a positive integer >= 1.',
      );
    }

    if (FORBIDDEN_ORIGIN_TOKENS.has(String(tr.provenanceOrigin))) {
      collector.add(
        BatchTraceFindingCode.CostInferenceForbidden,
        'critical',
        `batchTraces.${trId}.provenanceOrigin`,
        trId,
        `Forbidden inferred/fabricated provenanceOrigin "${String(tr.provenanceOrigin)}". Batch cost may never be inferred from current stock or FEFO order.`,
      );
      continue;
    }
    if (!VALID_ORIGINS.has(String(tr.provenanceOrigin))) {
      collector.add(
        BatchTraceFindingCode.InvalidProvenanceOrigin,
        'error',
        `batchTraces.${trId}.provenanceOrigin`,
        trId,
        `Unsupported provenanceOrigin "${String(tr.provenanceOrigin)}".`,
      );
      continue;
    }
    const provenanceOrigin = tr.provenanceOrigin as BatchTraceProvenanceOrigin;

    if (tr.tenantId !== trustedTenantId) {
      collector.add(
        BatchTraceFindingCode.CrossTenantContamination,
        'critical',
        `batchTraces.${trId}.tenantId`,
        trId,
        'Trace tenantId does not match trusted auth_token tenantId.',
      );
      continue;
    }

    // Strict P3.4 batch identifier validation & authority record cross-check.
    const bIdCheck = validateBatchIdentifierStrict(tr.batchId, 'batchId');
    if (!bIdCheck.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'critical',
        `batchTraces.${trId}.batchId`,
        trId,
        bIdCheck.message,
      );
      continue;
    }
    const batchId = bIdCheck.value as BatchId;

    const bNumCheck = validateBatchNumber(tr.batchNumber);
    if (!bNumCheck.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'error',
        `batchTraces.${trId}.batchNumber`,
        trId,
        bNumCheck.message,
      );
      continue;
    }

    const supRefCheck = validateSupplierBatchRef(tr.supplierBatchRef);
    if (!supRefCheck.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'error',
        `batchTraces.${trId}.supplierBatchRef`,
        trId,
        supRefCheck.message,
      );
      continue;
    }

    const batchAuth = batchRecordMap.get(batchId);
    if (!batchAuth) {
      collector.add(
        BatchTraceFindingCode.UnverifiedBatchReference,
        'critical',
        `batchTraces.${trId}.batchId`,
        trId,
        `Batch "${batchId}" is not present in verified caller-supplied P3.4 batchRecords.`,
      );
      continue;
    }
    if (batchAuth.identity.productId !== tr.productId) {
      collector.add(
        BatchTraceFindingCode.BatchProductMismatch,
        'critical',
        `batchTraces.${trId}.productId`,
        trId,
        `Trace productId "${tr.productId}" does not match P3.4 batch productId "${batchAuth.identity.productId}".`,
      );
      continue;
    }
    if (batchAuth.identity.baseUnitId !== tr.baseUnitId) {
      collector.add(
        BatchTraceFindingCode.BatchUnitMismatch,
        'critical',
        `batchTraces.${trId}.baseUnitId`,
        trId,
        `Trace baseUnitId "${tr.baseUnitId}" does not match P3.4 batch baseUnitId "${batchAuth.identity.baseUnitId}".`,
      );
      continue;
    }
    if (batchAuth.identity.batchNumber !== bNumCheck.value.batchNumber) {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'critical',
        `batchTraces.${trId}.batchNumber`,
        trId,
        `Trace batchNumber "${bNumCheck.value.batchNumber}" does not match P3.4 batchNumber "${batchAuth.identity.batchNumber}".`,
      );
      continue;
    }
    if (batchAuth.identity.supplierBatchRef !== supRefCheck.value) {
      collector.add(
        BatchTraceFindingCode.BatchSupplierMismatch,
        'error',
        `batchTraces.${trId}.supplierBatchRef`,
        trId,
        'Trace supplierBatchRef does not match P3.4 batch supplierBatchRef.',
      );
    }
    if (
      tr.supplierId !== null &&
      batchAuth.identity.supplierId !== null &&
      tr.supplierId !== batchAuth.identity.supplierId
    ) {
      collector.add(
        BatchTraceFindingCode.BatchSupplierMismatch,
        'critical',
        `batchTraces.${trId}.supplierId`,
        trId,
        `Trace supplierId "${tr.supplierId}" conflicts with P3.4 batch supplierId "${batchAuth.identity.supplierId}".`,
      );
    }

    // Strict P3.6 warehouse attribution & canonical batch-tracked position identity.
    const whAttrRes = validateWarehouseAttributionRef(tr.warehouseAttribution);
    if (!whAttrRes.valid) {
      collector.add(
        BatchTraceFindingCode.WarehouseAttributionInvalid,
        'critical',
        `batchTraces.${trId}.warehouseAttribution`,
        trId,
        whAttrRes.message,
      );
      continue;
    }
    if (whAttrRes.value.tenantId !== trustedTenantId) {
      collector.add(
        BatchTraceFindingCode.CrossTenantContamination,
        'critical',
        `batchTraces.${trId}.warehouseAttribution.tenantId`,
        trId,
        'warehouseAttribution tenantId does not match trusted auth_token tenantId.',
      );
      continue;
    }
    if (whAttrRes.value.warehouseId !== tr.warehouseId) {
      collector.add(
        BatchTraceFindingCode.CrossWarehouseContamination,
        'critical',
        `batchTraces.${trId}.warehouseId`,
        trId,
        `Trace warehouseId "${tr.warehouseId}" mismatches warehouseAttribution.warehouseId "${whAttrRes.value.warehouseId}".`,
      );
      continue;
    }

    const posRes = validateInventoryPositionIdentity({
      trackingMode: 'batch_tracked',
      tenantId: trustedTenantId,
      warehouseId: whAttrRes.value.warehouseId,
      productId: tr.productId,
      batchId,
    });
    if (!posRes.valid || posRes.value.trackingMode !== 'batch_tracked') {
      collector.add(
        BatchTraceFindingCode.InvalidBatchIdentity,
        'critical',
        `batchTraces.${trId}.positionIdentity`,
        trId,
        posRes.valid ? 'Expected batch_tracked position identity.' : posRes.message,
      );
      continue;
    }
    const positionIdentity = posRes.value;
    referencedWarehouses.push(positionIdentity.warehouseId);

    // FEFO / financial costing separation enforcement.
    let normalizedFefoRef: NormalizedBatchCostTraceRecord['physicalFefoRef'] = null;
    if (tr.physicalFefoRef !== null && tr.physicalFefoRef !== undefined) {
      if (!isPlainObject(tr.physicalFefoRef)) {
        collector.add(
          BatchTraceFindingCode.MalformedInput,
          'error',
          `batchTraces.${trId}.physicalFefoRef`,
          trId,
          'physicalFefoRef must be a plain object or null.',
        );
      } else if (tr.physicalFefoRef.usedAsCostBasis === true) {
        collector.add(
          BatchTraceFindingCode.FefoCostConflationForbidden,
          'critical',
          `batchTraces.${trId}.physicalFefoRef.usedAsCostBasis`,
          trId,
          'Physical FEFO selection order MUST NEVER be used as financial costing basis.',
        );
      } else {
        normalizedFefoRef = {
          fefoRank:
            typeof tr.physicalFefoRef.fefoRank === 'number' &&
            Number.isInteger(tr.physicalFefoRef.fefoRank) &&
            tr.physicalFefoRef.fefoRank >= 1
              ? tr.physicalFefoRef.fefoRank
              : null,
          expiryClassificationRef:
            typeof tr.physicalFefoRef.expiryClassificationRef === 'string' &&
            tr.physicalFefoRef.expiryClassificationRef.length <= 64
              ? tr.physicalFefoRef.expiryClassificationRef
              : null,
          usedAsCostBasis: false,
        };
        collector.add(
          BatchTraceFindingCode.FefoSeparationNotice,
          'info',
          `batchTraces.${trId}.physicalFefoRef`,
          trId,
          'Physical FEFO metadata recorded for traceability only; financial costing remains strictly decoupled.',
        );
      }
    }

    if (tr.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        BatchTraceFindingCode.CurrencyMismatch,
        'error',
        `batchTraces.${trId}.currency`,
        trId,
        `Unsupported currency "${String(tr.currency)}". Only "${SUPPORTED_COST_CURRENCY}" is supported.`,
      );
      continue;
    }

    // Supplier & purchase provenance verification.
    let traceStatus = BatchTraceStatus.VerifiedComplete;
    if (provenanceOrigin === BatchTraceProvenanceOrigin.PurchaseReceiptLinked) {
      if (!isValidIdentifier(tr.supplierId) || !isValidIdentifier(tr.sourcePurchaseLineId) || !isValidIdentifier(tr.sourceInvoiceRefId)) {
        collector.add(
          BatchTraceFindingCode.MissingSupplierProvenance,
          'error',
          `batchTraces.${trId}`,
          trId,
          'PURCHASE_RECEIPT_LINKED trace requires valid supplierId, sourceInvoiceRefId, and sourcePurchaseLineId.',
        );
        traceStatus = BatchTraceStatus.IncompleteProvenance;
      }
    }
    if (provenanceOrigin === BatchTraceProvenanceOrigin.SupersedingCorrection && !isValidIdentifier(tr.supersedesTraceId)) {
      collector.add(
        BatchTraceFindingCode.InvalidSupersessionReference,
        'error',
        `batchTraces.${trId}.supersedesTraceId`,
        trId,
        'SUPERSEDING_CORRECTION requires non-null supersedesTraceId.',
      );
      traceStatus = BatchTraceStatus.IncompleteProvenance;
    }

    if (req.costEvidenceSnapshot) {
      if (tr.sourceSnapshotId !== null && tr.sourceSnapshotId !== req.costEvidenceSnapshot.snapshotId) {
        collector.add(
          BatchTraceFindingCode.BrokenPurchaseLinkage,
          'error',
          `batchTraces.${trId}.sourceSnapshotId`,
          trId,
          `sourceSnapshotId "${tr.sourceSnapshotId}" does not match supplied P3.9.2 snapshot "${req.costEvidenceSnapshot.snapshotId}".`,
        );
      }
      if (tr.sourceInvoiceRefId !== null) {
        const inv = invoiceMap.get(tr.sourceInvoiceRefId);
        if (!inv) {
          collector.add(
            BatchTraceFindingCode.MissingSupplierProvenance,
            'error',
            `batchTraces.${trId}.sourceInvoiceRefId`,
            trId,
            `Supplier invoice "${tr.sourceInvoiceRefId}" not found in supplied P3.9.2 snapshot.`,
          );
        } else {
          if (tr.supplierId !== null && inv.supplierId !== tr.supplierId) {
            collector.add(
              BatchTraceFindingCode.BatchSupplierMismatch,
              'critical',
              `batchTraces.${trId}.supplierId`,
              trId,
              `Invoice "${tr.sourceInvoiceRefId}" supplierId "${inv.supplierId}" mismatches trace supplierId "${tr.supplierId}".`,
            );
          }
          if (inv.warehouseId !== null && inv.warehouseId !== positionIdentity.warehouseId) {
            collector.add(
              BatchTraceFindingCode.CrossWarehouseContamination,
              'critical',
              `batchTraces.${trId}.warehouseId`,
              trId,
              `Invoice "${tr.sourceInvoiceRefId}" warehouseId "${inv.warehouseId}" mismatches trace warehouseId "${positionIdentity.warehouseId}".`,
            );
          }
        }
      }
      if (tr.sourcePurchaseLineId !== null) {
        const pl = purchaseLineMap.get(tr.sourcePurchaseLineId);
        if (!pl) {
          collector.add(
            BatchTraceFindingCode.BrokenPurchaseLinkage,
            'error',
            `batchTraces.${trId}.sourcePurchaseLineId`,
            trId,
            `Purchase line "${tr.sourcePurchaseLineId}" not found in supplied P3.9.2 snapshot.`,
          );
        } else {
          if (pl.productId !== null && pl.productId !== tr.productId) {
            collector.add(
              BatchTraceFindingCode.BatchProductMismatch,
              'critical',
              `batchTraces.${trId}.productId`,
              trId,
              `Purchase line "${tr.sourcePurchaseLineId}" productId "${pl.productId}" mismatches trace productId "${tr.productId}".`,
            );
          }
          if (pl.baseUnitId !== null && pl.baseUnitId !== tr.baseUnitId) {
            collector.add(
              BatchTraceFindingCode.BatchUnitMismatch,
              'critical',
              `batchTraces.${trId}.baseUnitId`,
              trId,
              `Purchase line "${tr.sourcePurchaseLineId}" baseUnitId "${pl.baseUnitId}" mismatches trace baseUnitId "${tr.baseUnitId}".`,
            );
          }
          if (pl.batchId !== null && pl.batchId !== batchId) {
            collector.add(
              BatchTraceFindingCode.BrokenPurchaseLinkage,
              'critical',
              `batchTraces.${trId}.batchId`,
              trId,
              `Purchase line "${tr.sourcePurchaseLineId}" batchId "${pl.batchId}" mismatches trace batchId "${batchId}".`,
            );
          }
          if (pl.warehouseId !== null && pl.warehouseId !== positionIdentity.warehouseId) {
            collector.add(
              BatchTraceFindingCode.CrossWarehouseContamination,
              'critical',
              `batchTraces.${trId}.warehouseId`,
              trId,
              `Purchase line "${tr.sourcePurchaseLineId}" warehouseId "${pl.warehouseId}" mismatches trace warehouseId "${positionIdentity.warehouseId}".`,
            );
          }
          if (pl.supplierId !== null && tr.supplierId !== null && pl.supplierId !== tr.supplierId) {
            collector.add(
              BatchTraceFindingCode.BatchSupplierMismatch,
              'critical',
              `batchTraces.${trId}.supplierId`,
              trId,
              `Purchase line "${tr.sourcePurchaseLineId}" supplierId "${pl.supplierId}" mismatches trace supplierId "${tr.supplierId}".`,
            );
          }
          if (
            pl.supplierInvoiceRefId !== null &&
            tr.sourceInvoiceRefId !== null &&
            pl.supplierInvoiceRefId !== tr.sourceInvoiceRefId
          ) {
            collector.add(
              BatchTraceFindingCode.BrokenPurchaseLinkage,
              'error',
              `batchTraces.${trId}.sourceInvoiceRefId`,
              trId,
              `Purchase line "${tr.sourcePurchaseLineId}" invoice "${pl.supplierInvoiceRefId}" mismatches trace invoice "${tr.sourceInvoiceRefId}".`,
            );
          }
        }
      }
    }

    // Cost-layer & cost-history linkage verification.
    const costLayerIds = Array.isArray(tr.costLayerIds) ? [...tr.costLayerIds] : [];
    const uniqueLayerIds = new Set<string>();
    for (const lid of costLayerIds) {
      if (!isValidIdentifier(lid)) {
        collector.add(
          BatchTraceFindingCode.InvalidIdentifier,
          'error',
          `batchTraces.${trId}.costLayerIds`,
          trId,
          'Invalid costLayerId.',
        );
        continue;
      }
      if (uniqueLayerIds.has(lid)) {
        collector.add(
          BatchTraceFindingCode.ConflictingBatchReference,
          'error',
          `batchTraces.${trId}.costLayerIds`,
          trId,
          `Duplicate costLayerId "${lid}" inside trace "${trId}".`,
        );
        continue;
      }
      uniqueLayerIds.add(lid);

      if (req.costLayerHistory) {
        const layer = layerMap.get(lid);
        if (!layer) {
          collector.add(
            BatchTraceFindingCode.BrokenCostLayerLinkage,
            'error',
            `batchTraces.${trId}.costLayerIds`,
            trId,
            `Linked cost layer "${lid}" not found in supplied P3.9.5 costLayerHistory.`,
          );
        } else {
          if (
            layer.tenantId !== trustedTenantId ||
            layer.productId !== tr.productId ||
            layer.baseUnitId !== tr.baseUnitId ||
            layer.batchId !== batchId ||
            layer.warehouseId !== positionIdentity.warehouseId
          ) {
            collector.add(
              BatchTraceFindingCode.BrokenCostLayerLinkage,
              'critical',
              `batchTraces.${trId}.costLayerIds`,
              trId,
              `Cost layer "${lid}" attribution does not match trace (tenant/product/unit/batch/warehouse).`,
            );
          }
          if (
            tr.sourcePurchaseLineId !== null &&
            layer.sourcePurchaseLineId !== null &&
            tr.sourcePurchaseLineId !== layer.sourcePurchaseLineId
          ) {
            collector.add(
              BatchTraceFindingCode.BrokenCostLayerLinkage,
              'error',
              `batchTraces.${trId}.sourcePurchaseLineId`,
              trId,
              `Cost layer "${lid}" sourcePurchaseLineId "${layer.sourcePurchaseLineId}" mismatches trace "${tr.sourcePurchaseLineId}".`,
            );
          }
          if (layer.status === CostLayerLifecycleStatus.InvalidDisputed) {
            collector.add(
              BatchTraceFindingCode.BrokenCostLayerLinkage,
              'error',
              `batchTraces.${trId}.costLayerIds`,
              trId,
              `Linked cost layer "${lid}" is marked INVALID_DISPUTED.`,
            );
          }
        }
      }

      // Detect conflicting active traces claiming the exact same (batch, warehouse, layer).
      const isTraceActive = !tr.supersededByTraceId && !tr.reversedByEventId;
      if (isTraceActive) {
        const claimKey = `${batchId}::${positionIdentity.warehouseId}::${lid}`;
        const existingOwner = activeLayerAssignments.get(claimKey);
        if (existingOwner && existingOwner !== trId) {
          collector.add(
            BatchTraceFindingCode.ConflictingBatchReference,
            'critical',
            `batchTraces.${trId}.costLayerIds`,
            trId,
            `Conflicting active trace: layer "${lid}" for batch "${batchId}" in warehouse "${positionIdentity.warehouseId}" is already claimed by "${existingOwner}".`,
          );
          traceStatus = BatchTraceStatus.ConflictingEvidence;
        } else {
          activeLayerAssignments.set(claimKey, trId);
        }
      }
    }

    const costHistoryEventIds = Array.isArray(tr.costHistoryEventIds)
      ? [...tr.costHistoryEventIds]
      : [];
    for (const heid of costHistoryEventIds) {
      if (!isValidIdentifier(heid)) {
        collector.add(
          BatchTraceFindingCode.InvalidIdentifier,
          'error',
          `batchTraces.${trId}.costHistoryEventIds`,
          trId,
          'Invalid costHistoryEventId.',
        );
        continue;
      }
      if (req.costLayerHistory) {
        if (!layerEventSet.has(heid)) {
          collector.add(
            BatchTraceFindingCode.BrokenHistoryLinkage,
            'error',
            `batchTraces.${trId}.costHistoryEventIds`,
            trId,
            `Linked P3.9.5 history event "${heid}" not found.`,
          );
        } else {
          const evLayerId = layerEventToLayerMap.get(heid);
          if (evLayerId && uniqueLayerIds.size > 0 && !uniqueLayerIds.has(evLayerId)) {
            collector.add(
              BatchTraceFindingCode.BrokenHistoryLinkage,
              'critical',
              `batchTraces.${trId}.costHistoryEventIds`,
              trId,
              `History event "${heid}" belongs to layer "${evLayerId}", which is not linked on trace "${trId}".`,
            );
          }
        }
      }
    }

    // Exact BigInt quantity conservation.
    const attrQty = parseStrictBigIntString(tr.attributedQuantityScaled);
    const usedQty = parseStrictBigIntString(tr.consumedOrAdjustedQuantityScaled);
    const remQty = parseStrictBigIntString(tr.remainingAttributedQuantityScaled);
    if (
      attrQty === null ||
      usedQty === null ||
      remQty === null ||
      attrQty < 0n ||
      usedQty < 0n ||
      remQty < 0n ||
      !isWithinBounds(attrQty) ||
      !isWithinBounds(usedQty) ||
      !isWithinBounds(remQty)
    ) {
      collector.add(
        BatchTraceFindingCode.InvalidQuantity,
        'error',
        `batchTraces.${trId}.quantities`,
        trId,
        'Quantities must be valid non-negative bounded BigInt integer strings.',
      );
      continue;
    }
    if (provenanceOrigin === BatchTraceProvenanceOrigin.PurchaseReceiptLinked && attrQty === 0n) {
      collector.add(
        BatchTraceFindingCode.InvalidQuantity,
        'error',
        `batchTraces.${trId}.attributedQuantityScaled`,
        trId,
        'PURCHASE_RECEIPT_LINKED trace requires attributedQuantityScaled > 0.',
      );
    }
    if (usedQty + remQty !== attrQty) {
      collector.add(
        BatchTraceFindingCode.QuantityConservationFailure,
        'critical',
        `batchTraces.${trId}.remainingAttributedQuantityScaled`,
        trId,
        `Quantity conservation failed: consumedOrAdjusted (${usedQty}) + remaining (${remQty}) !== attributed (${attrQty}).`,
      );
    }

    // Exact BigInt monetary reconciliation.
    const srcCost = parseStrictBigIntString(tr.sourceExtendedCostPaisaInteger);
    const landedCost = parseStrictBigIntString(tr.allocatedLandedCostPaisaInteger);
    const totalBasis = parseStrictBigIntString(tr.totalAttributedCostBasisPaisaInteger);
    if (srcCost === null || landedCost === null || totalBasis === null) {
      collector.add(
        BatchTraceFindingCode.InvalidMonetaryAmount,
        'error',
        `batchTraces.${trId}.costs`,
        trId,
        'Monetary cost fields must be strict integer paisa strings.',
      );
      continue;
    }
    if (!isWithinBounds(srcCost) || !isWithinBounds(landedCost) || !isWithinBounds(totalBasis)) {
      collector.add(
        BatchTraceFindingCode.OverflowDetected,
        'critical',
        `batchTraces.${trId}.costs`,
        trId,
        'Monetary amount exceeds MAX_COST_PAISA bounds.',
      );
      continue;
    }
    if (srcCost < 0n || totalBasis < 0n) {
      collector.add(
        BatchTraceFindingCode.InvalidMonetaryAmount,
        'error',
        `batchTraces.${trId}.costs`,
        trId,
        'sourceExtendedCost and totalAttributedCostBasis cannot be negative.',
      );
    }
    if (srcCost + landedCost !== totalBasis) {
      collector.add(
        BatchTraceFindingCode.CostReconciliationFailure,
        'critical',
        `batchTraces.${trId}.totalAttributedCostBasisPaisaInteger`,
        trId,
        `Cost reconciliation failed: source (${srcCost}) + allocatedLanded (${landedCost}) !== totalBasis (${totalBasis}).`,
      );
    }

    // Optional unrounded unit-cost rate preservation (zero paisa rounding).
    let sourceUnitCostRate: NeutralExactDecimalRate | null = null;
    if (tr.sourceUnitCostRateRaw !== null && tr.sourceUnitCostRateRaw !== undefined) {
      const rateRes = normalizeNeutralExactDecimalRate(tr.sourceUnitCostRateRaw, {
        allowNegative: false,
        fieldName: `batchTraces.${trId}.sourceUnitCostRateRaw`,
      });
      if (!rateRes.valid) {
        collector.add(
          BatchTraceFindingCode.InvalidUnitCostRate,
          'error',
          `batchTraces.${trId}.sourceUnitCostRateRaw`,
          trId,
          rateRes.explanation,
        );
      } else {
        sourceUnitCostRate = rateRes.value;
      }
    }

    // Optional component breakdown reconciliation & P3.9.3 cross-verification.
    const componentRefs: NormalizedBatchCostComponentRef[] = [];
    if (Array.isArray(tr.componentRefs) && tr.componentRefs.length > 0) {
      let sumSrcComp = 0n;
      let sumLandedComp = 0n;
      const seenCompRefs = new Set<string>();

      for (let c = 0; c < tr.componentRefs.length; c += 1) {
        const comp = tr.componentRefs[c];
        if (!isPlainObject(comp) || !isValidIdentifier(comp.componentRefId) || !isValidIdentifier(comp.sourceRefId)) {
          collector.add(
            BatchTraceFindingCode.MalformedInput,
            'error',
            `batchTraces.${trId}.componentRefs[${c}]`,
            trId,
            'Component reference must have valid componentRefId and sourceRefId.',
          );
          continue;
        }
        if (seenCompRefs.has(comp.componentRefId)) {
          collector.add(
            BatchTraceFindingCode.ConflictingBatchReference,
            'error',
            `batchTraces.${trId}.componentRefs[${c}].componentRefId`,
            trId,
            `Duplicate componentRefId "${comp.componentRefId}".`,
          );
          continue;
        }
        seenCompRefs.add(comp.componentRefId);

        const compCategory = comp.category;
        if (typeof compCategory !== 'string' || !VALID_COMPONENT_CATS.has(compCategory)) {
          collector.add(
            BatchTraceFindingCode.MalformedInput,
            'error',
            `batchTraces.${trId}.componentRefs[${c}].category`,
            trId,
            `Invalid component category "${String(compCategory)}".`,
          );
          continue;
        }
        const typedCategory = compCategory as CostLayerCostComponentCategory;
        if (comp.currency !== SUPPORTED_COST_CURRENCY) {
          collector.add(
            BatchTraceFindingCode.CurrencyMismatch,
            'error',
            `batchTraces.${trId}.componentRefs[${c}].currency`,
            trId,
            `Component currency "${String(comp.currency)}" does not match "${SUPPORTED_COST_CURRENCY}".`,
          );
          continue;
        }
        const compAmt = parseStrictBigIntString(comp.amountPaisaInteger);
        if (compAmt === null || !isWithinBounds(compAmt)) {
          collector.add(
            BatchTraceFindingCode.InvalidMonetaryAmount,
            'error',
            `batchTraces.${trId}.componentRefs[${c}].amountPaisaInteger`,
            trId,
            'Component amountPaisaInteger must be a bounded integer paisa string.',
          );
          continue;
        }

        const sourceCompId =
          typeof comp.sourceComponentId === 'string' && isValidIdentifier(comp.sourceComponentId)
            ? comp.sourceComponentId
            : null;
        let verifiedAgainstAllocation = false;
        if (
          req.landedCostAllocation &&
          typedCategory !== 'source_purchase' &&
          sourceCompId !== null &&
          tr.sourcePurchaseLineId !== null
        ) {
          const allocComp = allocationComponentMap.get(`${typedCategory}::${sourceCompId}`);
          if (!allocComp) {
            collector.add(
              BatchTraceFindingCode.BrokenLandedCostLinkage,
              'error',
              `batchTraces.${trId}.componentRefs[${c}].sourceComponentId`,
              trId,
              `Allocated component "${typedCategory}::${sourceCompId}" not found in supplied P3.9.3 output.`,
            );
          } else {
            const expectedShare = allocComp.linePaisa.get(tr.sourcePurchaseLineId);
            if (expectedShare === undefined || expectedShare !== compAmt) {
              collector.add(
                BatchTraceFindingCode.BrokenLandedCostLinkage,
                'critical',
                `batchTraces.${trId}.componentRefs[${c}].amountPaisaInteger`,
                trId,
                `Component share (${compAmt}) does not match P3.9.3 allocated share (${expectedShare ?? 'missing'}) for line "${tr.sourcePurchaseLineId}".`,
              );
            } else {
              verifiedAgainstAllocation = true;
            }
          }
        }

        if (typedCategory === 'source_purchase') {
          sumSrcComp += compAmt;
        } else {
          sumLandedComp += compAmt;
        }

        componentRefs.push({
          componentRefId: comp.componentRefId,
          category: typedCategory,
          amount: formatNormalizedPaisa(compAmt),
          sourceRefId: comp.sourceRefId,
          sourceComponentId: sourceCompId,
          verifiedAgainstAllocation,
        });
      }

      if (sumSrcComp !== srcCost || sumLandedComp !== landedCost) {
        collector.add(
          BatchTraceFindingCode.CostReconciliationFailure,
          'critical',
          `batchTraces.${trId}.componentRefs`,
          trId,
          `Component breakdown mismatch: sourceSum=${sumSrcComp} (expected ${srcCost}), landedSum=${sumLandedComp} (expected ${landedCost}).`,
        );
      }
      componentRefs.sort((a, b) => compareCanonicalStrings(a.componentRefId, b.componentRefId));
    }

    // Timestamps & freshness.
    const effParsed = parseStrictIsoTimestamp(tr.effectiveAt, 'effectiveAt');
    const recParsed = parseStrictIsoTimestamp(tr.recordedAt, 'recordedAt');
    if (!effParsed.valid || !recParsed.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidTimestamp,
        'error',
        `batchTraces.${trId}.timestamps`,
        trId,
        'effectiveAt and recordedAt must be strict ISO-8601 UTC timestamps.',
      );
      continue;
    }
    const effOk = checkFreshness(effParsed.value, refMs, maxAgeMs, `batchTraces.${trId}.effectiveAt`, trId, collector);
    const recOk = checkFreshness(recParsed.value, refMs, maxAgeMs, `batchTraces.${trId}.recordedAt`, trId, collector);
    if (!effOk || !recOk) {
      traceStatus = BatchTraceStatus.StaleEvidence;
    }

    if (tr.condition !== EvidenceCondition.Verified) {
      collector.add(
        BatchTraceFindingCode.StaleOrUnverifiedEvidence,
        'error',
        `batchTraces.${trId}.condition`,
        trId,
        `Trace evidence condition must be Verified (received "${String(tr.condition)}").`,
      );
      traceStatus = BatchTraceStatus.Unverifiable;
    }
    if (!isValidIdentifier(tr.sourceRefId)) {
      collector.add(
        BatchTraceFindingCode.InvalidIdentifier,
        'error',
        `batchTraces.${trId}.sourceRefId`,
        trId,
        'sourceRefId must be a valid non-empty identifier.',
      );
    }

    // Validate optional cross-domain reference IDs strictly when non-null.
    const optIds: Array<[string, string | null]> = [
      ['inventoryTransactionId', tr.inventoryTransactionId],
      ['stockMovementId', tr.stockMovementId],
      ['reservationId', tr.reservationId],
      ['transferId', tr.transferId],
      ['dispatchManifestId', tr.dispatchManifestId],
      ['supersedesTraceId', tr.supersedesTraceId],
      ['supersededByTraceId', tr.supersededByTraceId],
      ['reversedByEventId', tr.reversedByEventId],
    ];
    for (const [k, val] of optIds) {
      if (val !== null && !isValidIdentifier(val)) {
        collector.add(
          BatchTraceFindingCode.InvalidIdentifier,
          'error',
          `batchTraces.${trId}.${k}`,
          trId,
          `Invalid optional identifier "${k}".`,
        );
      }
    }

    const normTrace: NormalizedBatchCostTraceRecord = {
      traceId: trId,
      traceVersion: tr.traceVersion,
      traceStatus,
      provenanceOrigin,
      tenantId: trustedTenantId,
      positionIdentity,
      productId: tr.productId as ProductId,
      baseUnitId: tr.baseUnitId as UnitId,
      batchId,
      batchNumber: bNumCheck.value.batchNumber,
      supplierBatchRef: supRefCheck.value,
      warehouseId: positionIdentity.warehouseId,
      warehouseAttribution: whAttrRes.value,
      supplierId: (tr.supplierId ?? null) as SupplierId | null,
      sourceSnapshotId: tr.sourceSnapshotId ?? null,
      sourceInvoiceRefId: tr.sourceInvoiceRefId ?? null,
      sourcePurchaseLineId: tr.sourcePurchaseLineId ?? null,
      costLayerIds: [...uniqueLayerIds].sort(compareCanonicalStrings),
      costHistoryEventIds: [...costHistoryEventIds].sort(compareCanonicalStrings),
      inventoryTransactionId: (tr.inventoryTransactionId ?? null) as InventoryTransactionId | null,
      stockMovementId: (tr.stockMovementId ?? null) as StockMovementId | null,
      reservationId: (tr.reservationId ?? null) as ReservationId | null,
      transferId: (tr.transferId ?? null) as TransferId | null,
      dispatchManifestId: (tr.dispatchManifestId ?? null) as DispatchManifestId | null,
      currency: SUPPORTED_COST_CURRENCY,
      attributedQuantity: formatScaledQty(attrQty),
      consumedOrAdjustedQuantity: formatScaledQty(usedQty),
      remainingAttributedQuantity: formatScaledQty(remQty),
      sourceExtendedCost: formatNormalizedPaisa(srcCost),
      allocatedLandedCost: formatNormalizedPaisa(landedCost),
      totalAttributedCostBasis: formatNormalizedPaisa(totalBasis),
      sourceUnitCostRate,
      componentRefs,
      physicalFefoRef: normalizedFefoRef,
      effectiveAt: effParsed.value,
      recordedAt: recParsed.value,
      sourceRefId: tr.sourceRefId,
      condition: tr.condition,
      supersedesTraceId: tr.supersedesTraceId ?? null,
      supersededByTraceId: tr.supersededByTraceId ?? null,
      reversedByEventId: tr.reversedByEventId ?? null,
      correctionReasonCode: tr.correctionReasonCode ?? null,
      isAuthoritativeBatchRecord: false,
      isAuthoritativeStockBalance: false,
    };

    traceMap.set(trId, normTrace);
    normalizedTraces.push(normTrace);
  }

  normalizedTraces.sort((a, b) => compareCanonicalStrings(a.traceId, b.traceId));

  // Verify symmetric acyclic supersession links across traces.
  for (const t of normalizedTraces) {
    if (t.supersedesTraceId) {
      if (t.supersedesTraceId === t.traceId) {
        collector.add(
          BatchTraceFindingCode.SupersessionCycleDetected,
          'critical',
          `batchTraces.${t.traceId}.supersedesTraceId`,
          t.traceId,
          'Trace cannot supersede itself.',
        );
      } else {
        const target = traceMap.get(t.supersedesTraceId);
        if (!target) {
          collector.add(
            BatchTraceFindingCode.InvalidSupersessionReference,
            'error',
            `batchTraces.${t.traceId}.supersedesTraceId`,
            t.traceId,
            `Superseded trace "${t.supersedesTraceId}" not found.`,
          );
        } else if (target.supersededByTraceId !== t.traceId) {
          collector.add(
            BatchTraceFindingCode.InvalidSupersessionReference,
            'error',
            `batchTraces.${t.traceId}.supersedesTraceId`,
            t.traceId,
            `Asymmetric supersession link: "${target.traceId}".supersededByTraceId !== "${t.traceId}".`,
          );
        }
      }
    }
    if (t.supersededByTraceId) {
      if (t.supersededByTraceId === t.traceId) {
        collector.add(
          BatchTraceFindingCode.SupersessionCycleDetected,
          'critical',
          `batchTraces.${t.traceId}.supersededByTraceId`,
          t.traceId,
          'Trace cannot be superseded by itself.',
        );
      } else {
        const target = traceMap.get(t.supersededByTraceId);
        if (!target) {
          collector.add(
            BatchTraceFindingCode.InvalidSupersessionReference,
            'error',
            `batchTraces.${t.traceId}.supersededByTraceId`,
            t.traceId,
            `Superseding trace "${t.supersededByTraceId}" not found.`,
          );
        } else if (target.supersedesTraceId !== t.traceId) {
          collector.add(
            BatchTraceFindingCode.InvalidSupersessionReference,
            'error',
            `batchTraces.${t.traceId}.supersededByTraceId`,
            t.traceId,
            `Asymmetric supersession link: "${target.traceId}".supersedesTraceId !== "${t.traceId}".`,
          );
        }
      }
    }
  }
  for (const start of normalizedTraces) {
    const visited = new Set<string>([start.traceId]);
    let curr = start.supersedesTraceId;
    while (curr) {
      if (visited.has(curr)) {
        collector.add(
          BatchTraceFindingCode.SupersessionCycleDetected,
          'critical',
          `batchTraces.${start.traceId}.supersedesTraceId`,
          start.traceId,
          `Supersession cycle detected involving trace "${curr}".`,
        );
        break;
      }
      visited.add(curr);
      curr = traceMap.get(curr)?.supersedesTraceId ?? null;
    }
  }

  // 4. Validate batch-level return, damage, expiry & adjustment evidence references.
  const normalizedAdjustments: NormalizedBatchAdjustmentEvidence[] = [];
  const adjustmentMap = new Map<string, NormalizedBatchAdjustmentEvidence>();
  const seenAdjIds = new Set<string>();

  for (let i = 0; i < rawAdjustments.length; i += 1) {
    const raw = rawAdjustments[i];
    if (!isPlainObject(raw)) {
      collector.add(
        BatchTraceFindingCode.MalformedInput,
        'error',
        `adjustmentEvidence[${i}]`,
        null,
        'Adjustment evidence must be a plain object.',
      );
      continue;
    }
    const adj = raw as unknown as RawBatchAdjustmentEvidenceInput;
    const adjId = isValidIdentifier(adj.adjustmentId) ? adj.adjustmentId : null;
    if (!adjId || seenAdjIds.has(adjId)) {
      collector.add(
        BatchTraceFindingCode.InvalidAdjustmentEvidence,
        'error',
        `adjustmentEvidence[${i}].adjustmentId`,
        adjId,
        adjId ? `Duplicate adjustmentId "${adjId}".` : 'Invalid adjustmentId.',
      );
      continue;
    }
    seenAdjIds.add(adjId);

    const targetTrace = traceMap.get(adj.traceId);
    if (!targetTrace) {
      collector.add(
        BatchTraceFindingCode.InvalidAdjustmentEvidence,
        'error',
        `adjustmentEvidence.${adjId}.traceId`,
        adjId,
        `Adjustment references unknown traceId "${String(adj.traceId)}".`,
      );
      continue;
    }
    if (!VALID_ADJUSTMENT_KINDS.has(String(adj.adjustmentKind))) {
      collector.add(
        BatchTraceFindingCode.InvalidAdjustmentEvidence,
        'error',
        `adjustmentEvidence.${adjId}.adjustmentKind`,
        adjId,
        `Unsupported adjustmentKind "${String(adj.adjustmentKind)}".`,
      );
      continue;
    }
    const adjustmentKind = adj.adjustmentKind as BatchAdjustmentEvidenceKind;

    if (
      adj.tenantId !== trustedTenantId ||
      adj.productId !== targetTrace.productId ||
      adj.baseUnitId !== targetTrace.baseUnitId ||
      adj.batchId !== targetTrace.batchId ||
      adj.warehouseId !== targetTrace.warehouseId
    ) {
      collector.add(
        BatchTraceFindingCode.CrossTraceContamination,
        'critical',
        `adjustmentEvidence.${adjId}`,
        adjId,
        `Adjustment "${adjId}" tenant/product/unit/batch/warehouse mismatches trace "${targetTrace.traceId}".`,
      );
      continue;
    }
    if (!VALID_INVENTORY_REF_TYPES.has(String(adj.inventoryReferenceType))) {
      collector.add(
        BatchTraceFindingCode.InvalidAdjustmentEvidence,
        'error',
        `adjustmentEvidence.${adjId}.inventoryReferenceType`,
        adjId,
        `Invalid inventoryReferenceType "${String(adj.inventoryReferenceType)}".`,
      );
      continue;
    }
    if (adj.dispositionBucket !== null && !VALID_DISPOSITION_BUCKETS.has(String(adj.dispositionBucket))) {
      collector.add(
        BatchTraceFindingCode.InvalidAdjustmentEvidence,
        'error',
        `adjustmentEvidence.${adjId}.dispositionBucket`,
        adjId,
        `Invalid dispositionBucket "${String(adj.dispositionBucket)}".`,
      );
      continue;
    }
    if (LOSS_ADJUSTMENT_KINDS.has(adjustmentKind) && adj.dispositionBucket !== 'confirmed_loss') {
      collector.add(
        BatchTraceFindingCode.NonConfirmedLossDisposition,
        'error',
        `adjustmentEvidence.${adjId}.dispositionBucket`,
        adjId,
        `Loss/damage/expiry evidence "${adjId}" requires dispositionBucket="confirmed_loss".`,
      );
    }
    if (RETURN_ADJUSTMENT_KINDS.has(adjustmentKind) && !isValidIdentifier(adj.originalReceiptOrInvoiceRefId)) {
      collector.add(
        BatchTraceFindingCode.MissingAdjustmentProvenance,
        'error',
        `adjustmentEvidence.${adjId}.originalReceiptOrInvoiceRefId`,
        adjId,
        `Return evidence "${adjId}" requires explicit originalReceiptOrInvoiceRefId.`,
      );
    }
    if (adj.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        BatchTraceFindingCode.CurrencyMismatch,
        'error',
        `adjustmentEvidence.${adjId}.currency`,
        adjId,
        `Adjustment currency "${String(adj.currency)}" does not match "${SUPPORTED_COST_CURRENCY}".`,
      );
      continue;
    }

    const adjQty = parseStrictBigIntString(adj.quantityScaled);
    if (adjQty === null || adjQty <= 0n || !isWithinBounds(adjQty)) {
      collector.add(
        BatchTraceFindingCode.InvalidQuantity,
        'error',
        `adjustmentEvidence.${adjId}.quantityScaled`,
        adjId,
        'Adjustment quantityScaled must be a positive bounded integer string.',
      );
      continue;
    }

    let declaredCostBasis: NormalizedPaisaAmount | null = null;
    if (adj.declaredCostBasisPaisaInteger !== null && adj.declaredCostBasisPaisaInteger !== undefined) {
      const cb = parseStrictBigIntString(adj.declaredCostBasisPaisaInteger);
      if (cb === null || cb < 0n || !isWithinBounds(cb)) {
        collector.add(
          BatchTraceFindingCode.InvalidMonetaryAmount,
          'error',
          `adjustmentEvidence.${adjId}.declaredCostBasisPaisaInteger`,
          adjId,
          'declaredCostBasisPaisaInteger must be a non-negative bounded integer paisa string or null.',
        );
        continue;
      }
      declaredCostBasis = formatNormalizedPaisa(cb);
    }

    const effParsed = parseStrictIsoTimestamp(adj.effectiveAt, 'effectiveAt');
    const recParsed = parseStrictIsoTimestamp(adj.recordedAt, 'recordedAt');
    if (!effParsed.valid || !recParsed.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidTimestamp,
        'error',
        `adjustmentEvidence.${adjId}.timestamps`,
        adjId,
        'Adjustment timestamps must be strict ISO-8601 UTC.',
      );
      continue;
    }
    checkFreshness(effParsed.value, refMs, maxAgeMs, `adjustmentEvidence.${adjId}.effectiveAt`, adjId, collector);
    checkFreshness(recParsed.value, refMs, maxAgeMs, `adjustmentEvidence.${adjId}.recordedAt`, adjId, collector);
    if (adj.condition !== EvidenceCondition.Verified) {
      collector.add(
        BatchTraceFindingCode.StaleOrUnverifiedEvidence,
        'error',
        `adjustmentEvidence.${adjId}.condition`,
        adjId,
        `Adjustment evidence condition must be Verified (received "${String(adj.condition)}").`,
      );
    }

    const normAdj: NormalizedBatchAdjustmentEvidence = {
      adjustmentId: adjId,
      traceId: targetTrace.traceId,
      adjustmentKind,
      tenantId: trustedTenantId,
      productId: targetTrace.productId,
      baseUnitId: targetTrace.baseUnitId,
      batchId: targetTrace.batchId,
      warehouseId: targetTrace.warehouseId,
      inventoryReferenceType: adj.inventoryReferenceType as InventoryReferenceType,
      dispositionBucket: (adj.dispositionBucket ?? null) as DispositionBucketKey | null,
      originalReceiptOrInvoiceRefId: adj.originalReceiptOrInvoiceRefId ?? null,
      inventoryTransactionId: (adj.inventoryTransactionId ?? null) as InventoryTransactionId | null,
      stockMovementId: (adj.stockMovementId ?? null) as StockMovementId | null,
      quantity: formatScaledQty(adjQty),
      currency: SUPPORTED_COST_CURRENCY,
      declaredCostBasis,
      effectiveAt: effParsed.value,
      recordedAt: recParsed.value,
      sourceRefId: adj.sourceRefId,
      condition: adj.condition,
      isPostedFinancialAdjustment: false,
    };
    adjustmentMap.set(adjId, normAdj);
    normalizedAdjustments.push(normAdj);
  }
  normalizedAdjustments.sort((a, b) => compareCanonicalStrings(a.adjustmentId, b.adjustmentId));

  // 5. Validate immutable traceability event chains, reversals & quantity replay.
  const normalizedEvents: NormalizedBatchTraceEvent[] = [];
  const eventsByTrace = new Map<string, NormalizedBatchTraceEvent[]>();
  const seenEventIds = new Set<string>();
  const reversedTargets = new Set<string>();

  for (let i = 0; i < rawEvents.length; i += 1) {
    const raw = rawEvents[i];
    if (!isPlainObject(raw)) {
      collector.add(
        BatchTraceFindingCode.MalformedInput,
        'error',
        `traceabilityEvents[${i}]`,
        null,
        'Traceability event must be a plain object.',
      );
      continue;
    }
    const ev = raw as unknown as RawBatchTraceEventInput;
    const evId = isValidIdentifier(ev.eventId) ? ev.eventId : null;
    if (!evId) {
      collector.add(
        BatchTraceFindingCode.InvalidIdentifier,
        'error',
        `traceabilityEvents[${i}].eventId`,
        null,
        'Invalid traceability eventId.',
      );
      continue;
    }
    if (seenEventIds.has(evId)) {
      collector.add(
        BatchTraceFindingCode.DuplicateTraceEvent,
        'critical',
        `traceabilityEvents.${evId}.eventId`,
        evId,
        `Duplicate traceability eventId "${evId}".`,
      );
      continue;
    }
    seenEventIds.add(evId);

    const targetTrace = traceMap.get(ev.traceId);
    if (!targetTrace) {
      collector.add(
        BatchTraceFindingCode.OrphanTraceEvent,
        'error',
        `traceabilityEvents.${evId}.traceId`,
        evId,
        `Event "${evId}" references unknown traceId "${String(ev.traceId)}".`,
      );
      continue;
    }
    if (!VALID_EVENT_KINDS.has(String(ev.eventKind))) {
      collector.add(
        BatchTraceFindingCode.MalformedInput,
        'error',
        `traceabilityEvents.${evId}.eventKind`,
        evId,
        `Unsupported eventKind "${String(ev.eventKind)}".`,
      );
      continue;
    }
    if (
      ev.tenantId !== trustedTenantId ||
      ev.productId !== targetTrace.productId ||
      ev.baseUnitId !== targetTrace.baseUnitId ||
      ev.batchId !== targetTrace.batchId ||
      ev.warehouseId !== targetTrace.warehouseId
    ) {
      collector.add(
        BatchTraceFindingCode.CrossTraceContamination,
        'critical',
        `traceabilityEvents.${evId}`,
        evId,
        `Event "${evId}" tenant/product/unit/batch/warehouse mismatches trace "${targetTrace.traceId}".`,
      );
      continue;
    }
    if (ev.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        BatchTraceFindingCode.CurrencyMismatch,
        'error',
        `traceabilityEvents.${evId}.currency`,
        evId,
        `Event currency "${String(ev.currency)}" does not match "${SUPPORTED_COST_CURRENCY}".`,
      );
      continue;
    }

    const qDelta = parseStrictBigIntString(ev.quantityDeltaScaled);
    const cDelta = parseStrictBigIntString(ev.costDeltaPaisaInteger);
    if (qDelta === null || !isWithinBounds(qDelta)) {
      collector.add(
        BatchTraceFindingCode.InvalidQuantity,
        'error',
        `traceabilityEvents.${evId}.quantityDeltaScaled`,
        evId,
        'Invalid quantityDeltaScaled.',
      );
      continue;
    }
    if (cDelta === null || !isWithinBounds(cDelta)) {
      collector.add(
        BatchTraceFindingCode.InvalidMonetaryAmount,
        'error',
        `traceabilityEvents.${evId}.costDeltaPaisaInteger`,
        evId,
        'Invalid costDeltaPaisaInteger.',
      );
      continue;
    }

    if (ev.linkedAdjustmentId !== null) {
      const linkedAdj = adjustmentMap.get(ev.linkedAdjustmentId);
      if (!linkedAdj || linkedAdj.traceId !== targetTrace.traceId) {
        collector.add(
          BatchTraceFindingCode.InvalidAdjustmentEvidence,
          'error',
          `traceabilityEvents.${evId}.linkedAdjustmentId`,
          evId,
          `Event "${evId}" linkedAdjustmentId "${ev.linkedAdjustmentId}" missing or belongs to another trace.`,
        );
      }
    }
    if (ev.linkedCostLayerId !== null && !targetTrace.costLayerIds.includes(ev.linkedCostLayerId)) {
      collector.add(
        BatchTraceFindingCode.BrokenCostLayerLinkage,
        'error',
        `traceabilityEvents.${evId}.linkedCostLayerId`,
        evId,
        `Event "${evId}" linkedCostLayerId "${ev.linkedCostLayerId}" is not linked on trace "${targetTrace.traceId}".`,
      );
    }

    if (ev.eventKind === BatchTraceEventKind.TraceReversed) {
      if (!ev.reversalOfEventId || !isValidIdentifier(ev.reversalOfEventId)) {
        collector.add(
          BatchTraceFindingCode.InvalidReversalReference,
          'error',
          `traceabilityEvents.${evId}.reversalOfEventId`,
          evId,
          'TRACE_REVERSED event requires valid reversalOfEventId.',
        );
      } else if (ev.reversalOfEventId === evId) {
        collector.add(
          BatchTraceFindingCode.InvalidReversalReference,
          'critical',
          `traceabilityEvents.${evId}.reversalOfEventId`,
          evId,
          'Event cannot reverse itself.',
        );
      } else if (reversedTargets.has(ev.reversalOfEventId)) {
        collector.add(
          BatchTraceFindingCode.DuplicateReversalForbidden,
          'critical',
          `traceabilityEvents.${evId}.reversalOfEventId`,
          evId,
          `Event "${ev.reversalOfEventId}" has already been reversed.`,
        );
      } else {
        reversedTargets.add(ev.reversalOfEventId);
      }
    }

    const effParsed = parseStrictIsoTimestamp(ev.effectiveAt, 'effectiveAt');
    const recParsed = parseStrictIsoTimestamp(ev.recordedAt, 'recordedAt');
    if (!effParsed.valid || !recParsed.valid) {
      collector.add(
        BatchTraceFindingCode.InvalidTimestamp,
        'error',
        `traceabilityEvents.${evId}.timestamps`,
        evId,
        'Event timestamps must be strict ISO-8601 UTC.',
      );
      continue;
    }
    checkFreshness(effParsed.value, refMs, maxAgeMs, `traceabilityEvents.${evId}.effectiveAt`, evId, collector);
    checkFreshness(recParsed.value, refMs, maxAgeMs, `traceabilityEvents.${evId}.recordedAt`, evId, collector);

    if (ev.condition !== EvidenceCondition.Verified) {
      collector.add(
        BatchTraceFindingCode.StaleOrUnverifiedEvidence,
        'error',
        `traceabilityEvents.${evId}.condition`,
        evId,
        `Event condition must be Verified (received "${String(ev.condition)}").`,
      );
    }

    const normEv: NormalizedBatchTraceEvent = {
      eventId: evId,
      traceId: targetTrace.traceId,
      eventSequence: ev.eventSequence,
      eventKind: ev.eventKind as BatchTraceEventKind,
      previousEventId: ev.previousEventId ?? null,
      tenantId: trustedTenantId,
      productId: targetTrace.productId,
      baseUnitId: targetTrace.baseUnitId,
      batchId: targetTrace.batchId,
      warehouseId: targetTrace.warehouseId,
      currency: SUPPORTED_COST_CURRENCY,
      quantityDeltaScaled: qDelta.toString(),
      costDelta: formatNormalizedPaisa(cDelta),
      linkedCostLayerId: ev.linkedCostLayerId ?? null,
      linkedCostHistoryEventId: ev.linkedCostHistoryEventId ?? null,
      linkedAdjustmentId: ev.linkedAdjustmentId ?? null,
      reversalOfEventId: ev.reversalOfEventId ?? null,
      supersedingTraceId: ev.supersedingTraceId ?? null,
      effectiveAt: effParsed.value,
      recordedAt: recParsed.value,
      sourceRefId: ev.sourceRefId,
      condition: ev.condition,
    };

    const bucket = eventsByTrace.get(targetTrace.traceId) ?? [];
    bucket.push(normEv);
    eventsByTrace.set(targetTrace.traceId, bucket);
    normalizedEvents.push(normEv);
  }

  let allEventChainsValid = true;
  for (const [traceId, evs] of eventsByTrace.entries()) {
    const tr = traceMap.get(traceId);
    if (!tr) continue;
    evs.sort((a, b) => {
      if (a.eventSequence !== b.eventSequence) return a.eventSequence - b.eventSequence;
      return compareCanonicalStrings(a.eventId, b.eventId);
    });
    const localIds = new Set(evs.map((e) => e.eventId));
    const seenSeq = new Set<number>();
    let prevId: string | null = null;
    let runningQty = 0n;
    const attrQty = BigInt(tr.attributedQuantity.scaledInteger);
    const declaredRem = BigInt(tr.remainingAttributedQuantity.scaledInteger);

    for (const e of evs) {
      if (seenSeq.has(e.eventSequence)) {
        collector.add(
          BatchTraceFindingCode.DuplicateEventSequence,
          'critical',
          `traceabilityEvents.${e.eventId}.eventSequence`,
          e.eventId,
          `Duplicate eventSequence ${e.eventSequence} on trace "${traceId}".`,
        );
        allEventChainsValid = false;
      } else {
        seenSeq.add(e.eventSequence);
      }
      if (e.previousEventId !== prevId) {
        collector.add(
          BatchTraceFindingCode.BrokenTraceEventChain,
          'error',
          `traceabilityEvents.${e.eventId}.previousEventId`,
          e.eventId,
          `Expected previousEventId="${prevId ?? 'null'}", received "${e.previousEventId ?? 'null'}".`,
        );
        allEventChainsValid = false;
      }
      prevId = e.eventId;

      if (e.eventKind === BatchTraceEventKind.TraceReversed && e.reversalOfEventId && !localIds.has(e.reversalOfEventId)) {
        collector.add(
          BatchTraceFindingCode.InvalidReversalReference,
          'error',
          `traceabilityEvents.${e.eventId}.reversalOfEventId`,
          e.eventId,
          `Reversal target "${e.reversalOfEventId}" not found on trace "${traceId}".`,
        );
        allEventChainsValid = false;
      }

      runningQty += BigInt(e.quantityDeltaScaled);
      if (runningQty < 0n || runningQty > attrQty) {
        collector.add(
          BatchTraceFindingCode.EventQuantityReplayMismatch,
          'critical',
          `traceabilityEvents.${e.eventId}.quantityDeltaScaled`,
          e.eventId,
          `Replayed quantity (${runningQty}) outside [0, ${attrQty}] on trace "${traceId}".`,
        );
        allEventChainsValid = false;
      }
    }

    if (!tr.supersededByTraceId && !tr.reversedByEventId && runningQty !== declaredRem) {
      collector.add(
        BatchTraceFindingCode.EventQuantityReplayMismatch,
        'error',
        `batchTraces.${traceId}.remainingAttributedQuantity`,
        traceId,
        `Replayed event quantity (${runningQty}) mismatches remainingAttributedQuantity (${declaredRem}).`,
      );
      allEventChainsValid = false;
    }

    if (tr.reversedByEventId && !localIds.has(tr.reversedByEventId)) {
      collector.add(
        BatchTraceFindingCode.InvalidReversalReference,
        'error',
        `batchTraces.${traceId}.reversedByEventId`,
        traceId,
        `Trace reversedByEventId "${tr.reversedByEventId}" not found in trace events.`,
      );
      allEventChainsValid = false;
    }
  }

  normalizedEvents.sort((a, b) => {
    const c1 = compareCanonicalStrings(a.traceId, b.traceId);
    if (c1 !== 0) return c1;
    if (a.eventSequence !== b.eventSequence) return a.eventSequence - b.eventSequence;
    return compareCanonicalStrings(a.eventId, b.eventId);
  });

  // 6. Optional read-only batch physical quantity vs traced remaining quantity check.
  const batchQuantityReconciliations: BatchQuantityReconciliation[] = [];
  for (let i = 0; i < rawComparisons.length; i += 1) {
    const raw = rawComparisons[i];
    if (!isPlainObject(raw)) {
      collector.add(
        BatchTraceFindingCode.MalformedInput,
        'error',
        `batchQuantityComparisons[${i}]`,
        null,
        'Comparison must be a plain object.',
      );
      continue;
    }
    const cmp = raw as unknown as BatchQuantityComparisonInput;
    if (cmp.tenantId !== trustedTenantId) {
      collector.add(
        BatchTraceFindingCode.CrossTenantContamination,
        'critical',
        `batchQuantityComparisons[${i}].tenantId`,
        cmp.comparisonId,
        'Comparison tenantId mismatch.',
      );
      continue;
    }
    if (!isValidIdentifier(cmp.warehouseId)) {
      collector.add(
        BatchTraceFindingCode.InvalidIdentifier,
        'error',
        `batchQuantityComparisons[${i}].warehouseId`,
        cmp.comparisonId,
        'Invalid warehouseId.',
      );
      continue;
    }
    referencedWarehouses.push(cmp.warehouseId as WarehouseId);
    const physQty = parseStrictBigIntString(cmp.physicalBatchOnHandScaled);
    if (physQty === null || physQty < 0n || !isWithinBounds(physQty)) {
      collector.add(
        BatchTraceFindingCode.InvalidQuantity,
        'error',
        `batchQuantityComparisons[${i}].physicalBatchOnHandScaled`,
        cmp.comparisonId,
        'Invalid physicalBatchOnHandScaled.',
      );
      continue;
    }
    let traceSum = 0n;
    let activeMatches = 0;
    for (const t of normalizedTraces) {
      if (
        !t.supersededByTraceId &&
        !t.reversedByEventId &&
        t.productId === cmp.productId &&
        t.baseUnitId === cmp.baseUnitId &&
        t.batchId === cmp.batchId &&
        t.warehouseId === cmp.warehouseId
      ) {
        traceSum += BigInt(t.remainingAttributedQuantity.scaledInteger);
        activeMatches += 1;
      }
    }
    const variance = traceSum - physQty;
    if (variance !== 0n) {
      collector.add(
        BatchTraceFindingCode.PhysicalBatchQuantityVariance,
        'warning',
        `batchQuantityComparisons.${cmp.comparisonId}`,
        cmp.comparisonId,
        `Active traced batch quantity (${traceSum}) differs from physical batch stock (${physQty}) by ${variance} scaled units.`,
      );
    }
    batchQuantityReconciliations.push({
      comparisonId: cmp.comparisonId,
      productId: cmp.productId as ProductId,
      baseUnitId: cmp.baseUnitId as UnitId,
      batchId: cmp.batchId as BatchId,
      warehouseId: cmp.warehouseId as WarehouseId,
      activeTraceCount: activeMatches,
      physicalBatchOnHandScaled: physQty.toString(),
      tracedRemainingQuantityScaled: traceSum.toString(),
      varianceScaled: variance.toString(),
      reconcilesExactly: variance === 0n,
      isAuthoritativeStockBalance: false,
    });
  }
  batchQuantityReconciliations.sort((a, b) =>
    compareCanonicalStrings(a.comparisonId, b.comparisonId),
  );

  // 7. MW-GAP-10 warehouse authorization across ALL referenced warehouses.
  validateWarehouseAuthorization(
    referencedWarehouses,
    trustedTenantId,
    options.warehouseAccessGrant,
    collector,
  );

  if (collector.hasBlocking()) {
    return failResult(collector);
  }

  // 8. Compute exact BigInt summary totals (zero valuation/COGS/margin).
  let activeCount = 0;
  let supersededCount = 0;
  let reversedCount = 0;
  let totalSrc = 0n;
  let totalLanded = 0n;
  let totalBasis = 0n;
  let totalRemQty = 0n;

  for (const t of normalizedTraces) {
    if (t.supersededByTraceId) {
      supersededCount += 1;
    } else if (t.reversedByEventId) {
      reversedCount += 1;
    } else {
      activeCount += 1;
      totalSrc += BigInt(t.sourceExtendedCost.paisaInteger);
      totalLanded += BigInt(t.allocatedLandedCost.paisaInteger);
      totalBasis += BigInt(t.totalAttributedCostBasis.paisaInteger);
      totalRemQty += BigInt(t.remainingAttributedQuantity.scaledInteger);
    }
  }

  if (
    !isWithinBounds(totalSrc) ||
    !isWithinBounds(totalLanded) ||
    !isWithinBounds(totalBasis) ||
    !isWithinBounds(totalRemQty)
  ) {
    collector.add(
      BatchTraceFindingCode.OverflowDetected,
      'critical',
      'reconciliation',
      null,
      'Aggregate active batch trace totals exceeded MAX_COST_PAISA bounds.',
    );
    return failResult(collector);
  }

  const seed = [
    BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
    trustedTenantId,
    req.traceabilitySnapshotId,
    evaluatedAt.utc,
    normalizedTraces.map((t) => `${t.traceId}:v${t.traceVersion}`).join(','),
    normalizedAdjustments.map((a) => a.adjustmentId).join(','),
    normalizedEvents.map((e) => `${e.eventId}@${e.eventSequence}`).join(','),
  ].join('|');
  const evaluationRunId = `bct-${fnv1aHex(seed)}${fnv1aHex(seed.split('').reverse().join(''))}`;

  const output: BatchCostTraceabilityOutput = {
    schemaVersion: BATCH_COST_TRACEABILITY_SCHEMA_VERSION,
    evaluationRunId,
    traceabilitySnapshotId: req.traceabilitySnapshotId,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    currency: SUPPORTED_COST_CURRENCY,
    evaluatedAt,
    traces: normalizedTraces,
    adjustmentEvidence: normalizedAdjustments,
    traceabilityEvents: normalizedEvents,
    batchQuantityReconciliations,
    reconciliation: {
      verifiedBatchRecordCount: batchRecordMap.size,
      traceCount: normalizedTraces.length,
      activeTraceCount: activeCount,
      supersededTraceCount: supersededCount,
      reversedTraceCount: reversedCount,
      adjustmentEvidenceCount: normalizedAdjustments.length,
      traceabilityEventCount: normalizedEvents.length,
      currency: SUPPORTED_COST_CURRENCY,
      quantityScale: QUANTITY_SCALE,
      totalActiveSourceCost: formatNormalizedPaisa(totalSrc),
      totalActiveAllocatedLandedCost: formatNormalizedPaisa(totalLanded),
      totalActiveAttributedCostBasis: formatNormalizedPaisa(totalBasis),
      totalActiveRemainingQuantityScaled: totalRemQty.toString(),
      allTracesReconcileInternally: true,
      allEventChainsValid,
      inventoryValuationComputed: false,
      cogsComputed: false,
      grossMarginComputed: false,
    },
    unresolvedOwnerDecisions: COSTING_POLICY_OWNER_DECISIONS,
    nonClaims: BATCH_COST_TRACEABILITY_NON_CLAIMS,
  };

  return deepFreeze({
    ok: true,
    traceability: output,
    findings: sortFindings(collector.findings),
    truncatedFindingCount: collector.truncatedCount,
    nonClaims: BATCH_COST_TRACEABILITY_NON_CLAIMS,
  });
}

/** Strict JSON-safe serialization helper (all BigInt values are exact decimal strings). */
export function serializeBatchCostTraceabilityForJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
