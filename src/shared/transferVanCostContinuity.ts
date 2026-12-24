/**
 * P3.9.7 — Pure, Deterministic, Immutable, Non-Persistent Transfer & Van Cost
 * Continuity Layer.
 *
 * STRICT SCOPE & BOUNDARIES:
 * - Validates and reconciles caller-supplied cost continuity across warehouse-to-
 *   warehouse transfers, warehouse-to-van loading, van-to-warehouse returns,
 *   in-transit custody transitions, partial movements/receiving, multi-batch
 *   transfers, shortages, excesses, damage, rejected quantities, and documented
 *   correction/supersession references.
 * - Reuses verified P3.3–P3.7 and P3.9.2–P3.9.6 authorities without creating
 *   any parallel transfer, custody, batch, reservation, warehouse, or ledger
 *   authority.
 * - Distinguishes physical quantity discrepancies from financial cost
 *   discrepancies.
 * - Preserves exact BigInt monetary (`PKR` paisa) and quantity (`scale=1000`)
 *   representations and raw unrounded source unit-cost rates.
 * - NEVER recalculates, replaces, or infers original cost, loss valuation,
 *   write-offs, rounding, or residual policies.
 * - ZERO persistence, DB, ORM, migrations, APIs, UI, production activation,
 *   costing-method execution/selection, valuation, COGS, margin, or posting.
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
  type BatchId,
} from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import type {
  BatchCostTraceabilityOutput,
  NormalizedBatchCostTraceRecord,
} from './batchCostTraceability.ts';
import {
  MAX_COST_EVIDENCE_COLLECTION_SIZE,
  MAX_COST_EVIDENCE_FINDINGS,
  MAX_COST_EVIDENCE_NESTING_DEPTH,
  MAX_COST_EVIDENCE_TOTAL_NODES,
  MAX_COST_PAISA,
  MAX_COST_TEXT_FIELD_LENGTH,
  SUPPORTED_COST_CURRENCY,
  normalizeNeutralExactDecimalRate,
  type NeutralExactDecimalRate,
  type NormalizedPaisaAmount,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  COSTING_POLICY_OWNER_DECISIONS,
  type UnresolvedOwnerDecision,
} from './costingPolicyArchitecture.ts';
import type {
  CostLayerCostComponentCategory,
  CostLayerHistorySnapshotOutput,
  NormalizedCostLayerRecord,
} from './costLayerHistory.ts';
import {
  CustodyStage,
  DISPOSITION_BUCKET_KEYS,
  type CustodyChainId,
  type CustodyRecordId,
  type DispositionBucketKey,
  type TransitRefId,
  type VehicleRefId,
} from './custodyContracts.ts';
import type { InventoryTransactionId, StockMovementId } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
  type NormalizedEvidenceQuantity,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  asPaisa,
  paisaToDecimalString,
  serializePaisa,
} from './money.ts';
import { EvidenceCondition } from './planningContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import {
  TransferLifecycleStatus,
  type CustodianRefId,
  type DispatchManifestId,
  type TransferAllocationId,
  type TransferDiscrepancyId,
  type TransferId,
  type TransferLineId,
  type TransferReceiptId,
} from './transferContracts.ts';
import type { VanLoadPlanId } from './vanLoadPlanningContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION = 'p3.9.7.v1' as const;

export interface TransferVanCostContinuityNonClaims {
  readonly isPersistentContinuityStore: false;
  readonly isDatabaseBacked: false;
  readonly isIdempotencyBacked: false;
  readonly isTransferAuthority: false;
  readonly isCustodyAuthority: false;
  readonly isBatchAuthority: false;
  readonly isWarehouseAuthority: false;
  readonly isStockAuthority: false;
  readonly isReservationAuthority: false;
  readonly isCostingMethodSelected: false;
  readonly activatedCostingMethod: null;
  readonly isCostingMethodExecuted: false;
  readonly isInventoryValuation: false;
  readonly isCogsOrMarginCalculation: false;
  readonly isLossValuationInferred: false;
  readonly isWriteOffPosted: false;
  readonly isRoundingOrResidualPolicyInvented: false;
  readonly isFinancialPosting: false;
  readonly canCreateTransfer: false;
  readonly canMutateCustody: false;
  readonly canMutateLedger: false;
  readonly canMutateReservations: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const TRANSFER_VAN_COST_CONTINUITY_NON_CLAIMS: TransferVanCostContinuityNonClaims =
  Object.freeze({
    isPersistentContinuityStore: false,
    isDatabaseBacked: false,
    isIdempotencyBacked: false,
    isTransferAuthority: false,
    isCustodyAuthority: false,
    isBatchAuthority: false,
    isWarehouseAuthority: false,
    isStockAuthority: false,
    isReservationAuthority: false,
    isCostingMethodSelected: false,
    activatedCostingMethod: null,
    isCostingMethodExecuted: false,
    isInventoryValuation: false,
    isCogsOrMarginCalculation: false,
    isLossValuationInferred: false,
    isWriteOffPosted: false,
    isRoundingOrResidualPolicyInvented: false,
    isFinancialPosting: false,
    canCreateTransfer: false,
    canMutateCustody: false,
    canMutateLedger: false,
    canMutateReservations: false,
    warehousePostingEnabled: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

// ---------------------------------------------------------------------------
// Enums & Finding Codes
// ---------------------------------------------------------------------------

export enum CostContinuityMovementKind {
  WarehouseToWarehouse = 'WAREHOUSE_TO_WAREHOUSE',
  WarehouseToVan = 'WAREHOUSE_TO_VAN',
  VanToWarehouse = 'VAN_TO_WAREHOUSE',
  InTransitCustodyTransfer = 'IN_TRANSIT_CUSTODY_TRANSFER',
  ReturnToOrigin = 'RETURN_TO_ORIGIN',
}

export enum ContinuityDiscrepancyKind {
  Shortage = 'shortage',
  Excess = 'excess',
  DamagedStock = 'damaged_stock',
  ExpiredStock = 'expired_stock',
  Rejected = 'rejected',
  WrongBatchOrProduct = 'wrong_batch_or_product_identity',
  OtherDocumented = 'other_documented_discrepancy',
}

export enum ContinuityFindingCode {
  MalformedInput = 'CONTINUITY_MALFORMED_INPUT',
  UnsafeObjectStructure = 'CONTINUITY_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'CONTINUITY_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'CONTINUITY_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'CONTINUITY_COLLECTION_LIMIT_EXCEEDED',
  SchemaVersionMismatch = 'CONTINUITY_SCHEMA_VERSION_MISMATCH',
  MissingTenantContext = 'CONTINUITY_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'CONTINUITY_UNTRUSTED_TENANT_CONTEXT',
  CrossTenantContamination = 'CONTINUITY_CROSS_TENANT_CONTAMINATION',
  UnverifiableWarehouseAccess = 'CONTINUITY_UNVERIFIABLE_WAREHOUSE_ACCESS',
  UnauthorizedWarehouseAccess = 'CONTINUITY_UNAUTHORIZED_WAREHOUSE_ACCESS',
  WarehouseAttributionInvalid = 'CONTINUITY_WAREHOUSE_ATTRIBUTION_INVALID',
  InvalidMovementKind = 'CONTINUITY_INVALID_MOVEMENT_KIND',
  InvalidRouteIdentity = 'CONTINUITY_INVALID_ROUTE_IDENTITY',
  InvalidIdentifier = 'CONTINUITY_INVALID_IDENTIFIER',
  InvalidBatchIdentity = 'CONTINUITY_INVALID_BATCH_IDENTITY',
  DuplicateTransferId = 'CONTINUITY_DUPLICATE_TRANSFER_ID',
  DuplicateContinuityId = 'CONTINUITY_DUPLICATE_CONTINUITY_ID',
  DuplicateLineId = 'CONTINUITY_DUPLICATE_LINE_ID',
  DuplicateCustodyRecord = 'CONTINUITY_DUPLICATE_CUSTODY_RECORD',
  DuplicateCustodySequence = 'CONTINUITY_DUPLICATE_CUSTODY_SEQUENCE',
  DuplicateDiscrepancyId = 'CONTINUITY_DUPLICATE_DISCREPANCY_ID',
  CustodyChainGap = 'CONTINUITY_CUSTODY_CHAIN_GAP',
  CustodyIdentityMismatch = 'CONTINUITY_CUSTODY_IDENTITY_MISMATCH',
  CustodyCostMutationForbidden = 'CONTINUITY_CUSTODY_COST_MUTATION_FORBIDDEN',
  InvalidCustodyStage = 'CONTINUITY_INVALID_CUSTODY_STAGE',
  MissingSourceProvenance = 'CONTINUITY_MISSING_SOURCE_PROVENANCE',
  ProvenanceMutationForbidden = 'CONTINUITY_PROVENANCE_MUTATION_FORBIDDEN',
  BrokenCostLayerLinkage = 'CONTINUITY_BROKEN_COST_LAYER_LINKAGE',
  BrokenBatchTraceLinkage = 'CONTINUITY_BROKEN_BATCH_TRACE_LINKAGE',
  CurrencyMismatch = 'CONTINUITY_CURRENCY_MISMATCH',
  InvalidQuantity = 'CONTINUITY_INVALID_QUANTITY',
  QuantityConservationFailure = 'CONTINUITY_QUANTITY_CONSERVATION_FAILURE',
  InvalidMonetaryAmount = 'CONTINUITY_INVALID_MONETARY_AMOUNT',
  OverflowDetected = 'CONTINUITY_OVERFLOW_DETECTED',
  CostReconciliationFailure = 'CONTINUITY_COST_RECONCILIATION_FAILURE',
  ComponentReconciliationFailure = 'CONTINUITY_COMPONENT_RECONCILIATION_FAILURE',
  InvalidUnitCostRate = 'CONTINUITY_INVALID_UNIT_COST_RATE',
  InvalidTimestamp = 'CONTINUITY_INVALID_TIMESTAMP',
  StaleOrUnverifiedEvidence = 'CONTINUITY_STALE_OR_UNVERIFIED_EVIDENCE',
  InvalidDiscrepancyRef = 'CONTINUITY_INVALID_DISCREPANCY_REF',
  PhysicalQuantityDiscrepancy = 'CONTINUITY_PHYSICAL_QUANTITY_DISCREPANCY',
  ExcessPhysicalUncosted = 'CONTINUITY_EXCESS_PHYSICAL_UNCOSTED',
  NonConfirmedLossDisposition = 'CONTINUITY_NON_CONFIRMED_LOSS_DISPOSITION',
  FinancialCostDiscrepancy = 'CONTINUITY_FINANCIAL_COST_DISCREPANCY',
  InvalidSupersessionReference = 'CONTINUITY_INVALID_SUPERSESSION_REFERENCE',
  SupersessionCycleDetected = 'CONTINUITY_SUPERSESSION_CYCLE_DETECTED',
  InvalidReversalReference = 'CONTINUITY_INVALID_REVERSAL_REFERENCE',
  DuplicateReversalForbidden = 'CONTINUITY_DUPLICATE_REVERSAL_FORBIDDEN',
  EmptySnapshot = 'CONTINUITY_EMPTY_SNAPSHOT',
}

export type ContinuityFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface ContinuityFinding {
  readonly code: ContinuityFindingCode;
  readonly severity: ContinuityFindingSeverity;
  readonly field: string;
  readonly recordId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// Input & Output Domain Contracts
// ---------------------------------------------------------------------------

export interface ContinuityComponentRefInput {
  readonly componentRefId: string;
  readonly category: CostLayerCostComponentCategory;
  readonly amountPaisaInteger: string;
  readonly currency: string;
  readonly sourceRefId: string;
}

export interface RawContinuityLineInput {
  readonly transferLineId: string;
  readonly transferAllocationId: string | null;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string;
  /** Original warehouse where cost provenance was recorded (NEVER silently replaced). */
  readonly originWarehouseId: string;
  readonly sourceCostLayerId: string | null;
  readonly sourceBatchTraceId: string | null;
  readonly sourceSupplierId: string | null;
  readonly sourceInvoiceRefId: string | null;
  readonly sourcePurchaseLineId: string | null;
  readonly currency: string;
  readonly dispatchedQuantityScaled: string;
  readonly acceptedReceivedQuantityScaled: string;
  readonly inTransitQuantityScaled: string;
  readonly pendingInspectionQuantityScaled: string;
  readonly quarantinedQuantityScaled: string;
  readonly rejectedPendingReturnQuantityScaled: string;
  readonly returnedToOriginQuantityScaled: string;
  readonly damageOrConfirmedLossQuantityScaled: string;
  readonly shortageQuantityScaled: string;
  readonly excessQuantityScaled: string;
  readonly originalSourceExtendedCostPaisaInteger: string;
  readonly originalAllocatedLandedCostPaisaInteger: string;
  readonly originalTotalCostBasisPaisaInteger: string;
  readonly originalUnitCostRateRaw: string | null;
  readonly destinationAttributedCostBasisPaisaInteger: string;
  readonly inTransitRetainedCostBasisPaisaInteger: string;
  readonly returnedToOriginCostBasisPaisaInteger: string;
  /** Explicit unallocated/discrepancy basis held pending owner decision (never inferred write-off). */
  readonly unallocatedDiscrepancyCostBasisPaisaInteger: string;
  readonly componentRefs?: readonly ContinuityComponentRefInput[] | null;
  readonly inventoryTransactionId: string | null;
  readonly stockMovementId: string | null;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface RawContinuityCustodyStepInput {
  readonly custodyRecordId: string;
  readonly custodyChainId: string;
  readonly transferLineId: string | null;
  readonly custodySequence: number;
  readonly previousCustodyRecordId: string | null;
  readonly stage: CustodyStage | string;
  readonly tenantId: string;
  readonly manifestId: string | null;
  /** Responsible human/entity custodian ID (separate from physical vehicle). */
  readonly custodianRefId: string;
  /** Physical vehicle location reference only (NEVER a custodian). */
  readonly vehicleRefId: string | null;
  readonly transitRefId: string | null;
  readonly warehouseId: string | null;
  readonly quantityScaled: string;
  readonly carriedCostBasisPaisaInteger: string;
  readonly currency: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface RawContinuityDiscrepancyInput {
  readonly discrepancyId: string;
  readonly transferLineId: string;
  readonly kind: ContinuityDiscrepancyKind | string;
  readonly dispositionBucket: DispositionBucketKey | string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string;
  readonly quantityScaled: string;
  readonly receiptId: string | null;
  readonly occurredAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface RawTransferContinuityRecordInput {
  readonly continuityId: string;
  readonly continuityVersion: number;
  readonly transferId: string;
  readonly movementKind: CostContinuityMovementKind | string;
  readonly transferStatus: TransferLifecycleStatus | string;
  readonly tenantId: string;
  readonly sourceWarehouseAttribution: WarehouseAttributionRef | null;
  readonly destinationWarehouseAttribution: WarehouseAttributionRef | null;
  /** Original dispatch origin warehouse for `RETURN_TO_ORIGIN` verification. */
  readonly originalOriginWarehouseId: string | null;
  readonly manifestId: string | null;
  readonly receiptId: string | null;
  readonly vanLoadPlanId: string | null;
  readonly vehicleRefId: string | null;
  readonly transitRefId: string | null;
  readonly custodyChainId: string | null;
  readonly originalReceiptOrTransferRefId: string | null;
  readonly lines: readonly RawContinuityLineInput[];
  readonly custodySteps?: readonly RawContinuityCustodyStepInput[];
  readonly discrepancies?: readonly RawContinuityDiscrepancyInput[];
  readonly supersedesContinuityId: string | null;
  readonly supersededByContinuityId: string | null;
  readonly reversalOfContinuityId: string | null;
  readonly correctionReasonCode: string | null;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface TransferVanCostContinuityRequest {
  readonly schemaVersion: typeof TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION;
  readonly continuitySnapshotId: string;
  readonly records: readonly RawTransferContinuityRecordInput[];
  /** Optional upstream P3.9.5 snapshot for original cost-layer verification. */
  readonly costLayerHistory?: CostLayerHistorySnapshotOutput | null;
  /** Optional upstream P3.9.6 snapshot for batch-cost traceability verification. */
  readonly batchCostTraceability?: BatchCostTraceabilityOutput | null;
  /** Explicit ISO-8601 UTC evaluation reference time (NEVER `Date.now()`). */
  readonly referenceTime: string;
  readonly maxAgeMs?: number | null;
}

export interface TransferVanCostContinuityOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface NormalizedContinuityLine {
  readonly transferLineId: TransferLineId;
  readonly transferAllocationId: TransferAllocationId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly originWarehouseId: WarehouseId;
  readonly sourceCostLayerId: string | null;
  readonly sourceBatchTraceId: string | null;
  readonly sourceSupplierId: SupplierId | null;
  readonly sourceInvoiceRefId: string | null;
  readonly sourcePurchaseLineId: string | null;
  readonly currency: SupportedCostCurrency;
  readonly dispatchedQuantity: NormalizedEvidenceQuantity;
  readonly acceptedReceivedQuantity: NormalizedEvidenceQuantity;
  readonly inTransitQuantity: NormalizedEvidenceQuantity;
  readonly pendingInspectionQuantity: NormalizedEvidenceQuantity;
  readonly quarantinedQuantity: NormalizedEvidenceQuantity;
  readonly rejectedPendingReturnQuantity: NormalizedEvidenceQuantity;
  readonly returnedToOriginQuantity: NormalizedEvidenceQuantity;
  readonly damageOrConfirmedLossQuantity: NormalizedEvidenceQuantity;
  readonly shortageQuantity: NormalizedEvidenceQuantity;
  readonly excessQuantity: NormalizedEvidenceQuantity;
  readonly hasPhysicalDiscrepancy: boolean;
  readonly originalSourceExtendedCost: NormalizedPaisaAmount;
  readonly originalAllocatedLandedCost: NormalizedPaisaAmount;
  readonly originalTotalCostBasis: NormalizedPaisaAmount;
  readonly originalUnitCostRate: NeutralExactDecimalRate | null;
  readonly destinationAttributedCostBasis: NormalizedPaisaAmount;
  readonly inTransitRetainedCostBasis: NormalizedPaisaAmount;
  readonly returnedToOriginCostBasis: NormalizedPaisaAmount;
  readonly unallocatedDiscrepancyCostBasis: NormalizedPaisaAmount;
  readonly hasFinancialCostDiscrepancy: boolean;
  readonly componentRefs: readonly Readonly<{
    componentRefId: string;
    category: CostLayerCostComponentCategory;
    amount: NormalizedPaisaAmount;
    sourceRefId: string;
  }>[];
  readonly verifiedAgainstCostLayer: boolean;
  readonly verifiedAgainstBatchTrace: boolean;
  readonly inventoryTransactionId: InventoryTransactionId | null;
  readonly stockMovementId: StockMovementId | null;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly lossValuationComputed: false;
  readonly writeOffPosted: false;
}

export interface NormalizedContinuityCustodyStep {
  readonly custodyRecordId: CustodyRecordId;
  readonly custodyChainId: CustodyChainId;
  readonly transferLineId: TransferLineId | null;
  readonly custodySequence: number;
  readonly previousCustodyRecordId: CustodyRecordId | null;
  readonly stage: CustodyStage;
  readonly tenantId: TenantId;
  readonly manifestId: DispatchManifestId | null;
  readonly custodianRefId: CustodianRefId;
  readonly vehicleRefId: VehicleRefId | null;
  readonly transitRefId: TransitRefId | null;
  readonly warehouseId: WarehouseId | null;
  readonly quantity: NormalizedEvidenceQuantity;
  readonly carriedCostBasis: NormalizedPaisaAmount;
  readonly currency: SupportedCostCurrency;
  readonly occurredAt: NormalizedTimestamp;
  readonly recordedAt: NormalizedTimestamp;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface NormalizedContinuityDiscrepancy {
  readonly discrepancyId: TransferDiscrepancyId;
  readonly transferLineId: TransferLineId;
  readonly kind: ContinuityDiscrepancyKind;
  readonly dispositionBucket: DispositionBucketKey;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  readonly quantity: NormalizedEvidenceQuantity;
  readonly receiptId: TransferReceiptId | null;
  readonly occurredAt: NormalizedTimestamp;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly isPhysicalDiscrepancy: true;
  readonly isLossValuationInferred: false;
  readonly isWriteOffPosted: false;
}

export interface NormalizedTransferContinuityRecord {
  readonly continuityId: string;
  readonly continuityVersion: number;
  readonly transferId: TransferId;
  readonly movementKind: CostContinuityMovementKind;
  readonly transferStatus: TransferLifecycleStatus;
  readonly tenantId: TenantId;
  readonly sourceWarehouseAttribution: WarehouseAttributionRef | null;
  readonly destinationWarehouseAttribution: WarehouseAttributionRef | null;
  readonly originalOriginWarehouseId: WarehouseId | null;
  readonly manifestId: DispatchManifestId | null;
  readonly receiptId: TransferReceiptId | null;
  readonly vanLoadPlanId: VanLoadPlanId | null;
  readonly vehicleRefId: VehicleRefId | null;
  readonly transitRefId: TransitRefId | null;
  readonly custodyChainId: CustodyChainId | null;
  readonly originalReceiptOrTransferRefId: string | null;
  readonly lines: readonly NormalizedContinuityLine[];
  readonly custodySteps: readonly NormalizedContinuityCustodyStep[];
  readonly discrepancies: readonly NormalizedContinuityDiscrepancy[];
  readonly supersedesContinuityId: string | null;
  readonly supersededByContinuityId: string | null;
  readonly reversalOfContinuityId: string | null;
  readonly correctionReasonCode: string | null;
  readonly effectiveAt: NormalizedTimestamp;
  readonly recordedAt: NormalizedTimestamp;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly allCustodyChainsValid: boolean;
  readonly isAuthoritativeTransferRecord: false;
  readonly isAuthoritativeCustodyRecord: false;
}

export interface TransferVanContinuityReconciliationSummary {
  readonly recordCount: number;
  readonly activeRecordCount: number;
  readonly supersededRecordCount: number;
  readonly reversedRecordCount: number;
  readonly lineCount: number;
  readonly custodyStepCount: number;
  readonly discrepancyCount: number;
  readonly physicalDiscrepancyLineCount: number;
  readonly financialCostDiscrepancyLineCount: number;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
  readonly totalActiveDispatchedQuantityScaled: string;
  readonly totalActiveAcceptedQuantityScaled: string;
  readonly totalActiveOriginalCostBasis: NormalizedPaisaAmount;
  readonly totalActiveDestinationCostBasis: NormalizedPaisaAmount;
  readonly totalActiveInTransitCostBasis: NormalizedPaisaAmount;
  readonly totalActiveReturnedCostBasis: NormalizedPaisaAmount;
  readonly totalActiveUnallocatedDiscrepancyCostBasis: NormalizedPaisaAmount;
  readonly allLinesReconcileQuantity: boolean;
  readonly allLinesReconcileCost: boolean;
  readonly allCustodyChainsValid: boolean;
  readonly inventoryValuationComputed: false;
  readonly cogsComputed: false;
  readonly lossValuationInferred: false;
}

export interface TransferVanCostContinuityOutput {
  readonly schemaVersion: typeof TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION;
  readonly evaluationRunId: string;
  readonly continuitySnapshotId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly currency: SupportedCostCurrency;
  readonly evaluatedAt: NormalizedTimestamp;
  readonly records: readonly NormalizedTransferContinuityRecord[];
  readonly reconciliation: TransferVanContinuityReconciliationSummary;
  readonly unresolvedOwnerDecisions: readonly UnresolvedOwnerDecision[];
  readonly nonClaims: TransferVanCostContinuityNonClaims;
}

export interface TransferVanCostContinuityResult {
  readonly ok: boolean;
  readonly continuity: TransferVanCostContinuityOutput | null;
  readonly findings: readonly ContinuityFinding[];
  readonly truncatedFindingCount: number;
  readonly nonClaims: TransferVanCostContinuityNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Canonical UTF-16 Sort, Object Hardening)
// ---------------------------------------------------------------------------

const STRICT_INT_RE = /^-?\d+$/;
const SAFE_ID_RE = /^[A-Za-z0-9._:/-]+$/;
const SAFE_TEXT_CTRL_RE = /[\u0000-\u001F\u007F]/;

const VALID_MOVEMENT_KINDS = new Set<string>(Object.values(CostContinuityMovementKind));
const VALID_TRANSFER_STATUSES = new Set<string>(Object.values(TransferLifecycleStatus));
const VALID_CUSTODY_STAGES = new Set<string>(Object.values(CustodyStage));
const VALID_DISCREPANCY_KINDS = new Set<string>(Object.values(ContinuityDiscrepancyKind));
const VALID_DISPOSITION_BUCKETS = new Set<string>(DISPOSITION_BUCKET_KEYS);
const VALID_COMPONENT_CATS = new Set<string>([
  'source_purchase',
  'freight_handling',
  'trade_discount_rebate',
  'non_recoverable_tax',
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
    for (let i = 0; i < obj.length; i += 1) deepFreeze(obj[i], seen);
  } else {
    for (const key of Object.keys(obj)) {
      deepFreeze((obj as Record<string, unknown>)[key], seen);
    }
  }
  return Object.freeze(value);
}

class FindingCollector {
  readonly findings: ContinuityFinding[] = [];
  truncatedCount = 0;
  private readonly maxFindings: number;

  constructor(maxFindings = MAX_COST_EVIDENCE_FINDINGS) {
    this.maxFindings = maxFindings;
  }

  add(
    code: ContinuityFindingCode,
    severity: ContinuityFindingSeverity,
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

const SEVERITY_ORDER: Readonly<Record<ContinuityFindingSeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

function sortFindings(findings: readonly ContinuityFinding[]): ContinuityFinding[] {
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

function failResult(collector: FindingCollector): TransferVanCostContinuityResult {
  return deepFreeze({
    ok: false,
    continuity: null,
    findings: sortFindings(collector.findings),
    truncatedFindingCount: collector.truncatedCount,
    nonClaims: TRANSFER_VAN_COST_CONTINUITY_NON_CLAIMS,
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
      collector.add(ContinuityFindingCode.StructureLimitExceeded, 'critical', path, null, `Total node count exceeded limit (${limits.maxTotalNodes}).`);
      return false;
    }
    if (depth > limits.maxDepth) {
      collector.add(ContinuityFindingCode.StructureLimitExceeded, 'critical', path, null, `Nesting depth exceeded limit (${limits.maxDepth}).`);
      return false;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        collector.add(ContinuityFindingCode.UnsafeObjectStructure, 'critical', path, null, `Disallowed runtime type "${typeof value}".`);
        return false;
      }
      if (typeof value === 'number' && !Number.isFinite(value)) {
        collector.add(ContinuityFindingCode.MalformedInput, 'error', path, null, 'Non-finite number (NaN/Infinity) is forbidden.');
        return false;
      }
      return true;
    }
    if (activeStack.has(value)) {
      collector.add(ContinuityFindingCode.UnsafeObjectStructure, 'critical', path, null, 'Circular reference detected.');
      return false;
    }
    activeStack.add(value);
    if (Array.isArray(value)) {
      if (value.length > limits.maxCollectionSize) {
        collector.add(ContinuityFindingCode.CollectionLimitExceeded, 'critical', path, null, `Array length ${value.length} exceeded limit (${limits.maxCollectionSize}).`);
        activeStack.delete(value);
        return false;
      }
      for (let i = 0; i < value.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          collector.add(ContinuityFindingCode.UnsafeObjectStructure, 'critical', `${path}[${i}]`, null, 'Accessor getter/setter forbidden.');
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
      collector.add(ContinuityFindingCode.UnsafeObjectStructure, 'critical', path, null, 'Non-plain object / class instance forbidden.');
      activeStack.delete(value);
      return false;
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        collector.add(ContinuityFindingCode.PrototypePollutionKey, 'critical', `${path}.${key}`, null, `Forbidden prototype-pollution key "${key}".`);
        activeStack.delete(value);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        collector.add(ContinuityFindingCode.UnsafeObjectStructure, 'critical', `${path}.${key}`, null, 'Accessor getter/setter forbidden.');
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
    collector.add(ContinuityFindingCode.MissingTenantContext, 'critical', 'options.trustedTenantContext', null, 'Verified auth_token TenantContext is required.');
    return null;
  }
  if (ctx.source !== 'auth_token' || !isValidIdentifier(ctx.tenantId)) {
    collector.add(ContinuityFindingCode.UntrustedTenantContext, 'critical', 'options.trustedTenantContext', null, 'TenantContext must originate strictly from verified auth_token.');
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
    collector.add(ContinuityFindingCode.UnverifiableWarehouseAccess, 'critical', 'options.warehouseAccessGrant', null, 'MW-GAP-10: Verified WarehouseAccessGrant is required whenever any warehouseId is referenced.');
    return;
  }
  if (
    grant.status !== 'explicit_allowlist' ||
    grant.source !== 'server_verified_allowlist' ||
    !Array.isArray(grant.allowedWarehouseIds)
  ) {
    collector.add(ContinuityFindingCode.UnverifiableWarehouseAccess, 'critical', 'options.warehouseAccessGrant', null, 'MW-GAP-10: WarehouseAccessGrant must carry explicit_allowlist from server_verified_allowlist.');
    return;
  }
  if (grant.tenantId !== trustedTenantId) {
    collector.add(ContinuityFindingCode.CrossTenantContamination, 'critical', 'options.warehouseAccessGrant.tenantId', null, 'WarehouseAccessGrant tenantId mismatches trusted auth_token tenantId.');
    return;
  }
  const allowed = new Set<string>(grant.allowedWarehouseIds);
  for (const whId of unique) {
    if (!allowed.has(whId)) {
      collector.add(ContinuityFindingCode.UnauthorizedWarehouseAccess, 'critical', 'options.warehouseAccessGrant.allowedWarehouseIds', whId, `Warehouse "${whId}" is not permitted by MW-GAP-10 allowlist grant.`);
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
): void {
  const tsMs = Date.parse(ts.utc);
  if (Number.isNaN(tsMs)) return;
  if (tsMs > refMs) {
    collector.add(ContinuityFindingCode.InvalidTimestamp, 'error', field, recordId, `Timestamp "${ts.utc}" is after explicit referenceTime.`);
    return;
  }
  if (maxAgeMs !== null && refMs - tsMs > maxAgeMs) {
    collector.add(ContinuityFindingCode.StaleOrUnverifiedEvidence, 'error', field, recordId, `Timestamp "${ts.utc}" exceeds maxAgeMs=${maxAgeMs}.`);
  }
}

// ---------------------------------------------------------------------------
// Primary Pure Evaluator
// ---------------------------------------------------------------------------

/**
 * Validates and reconciles transfer, van-load, in-transit custody, receiving,
 * discrepancy, and return-to-origin cost continuity over caller-supplied
 * validated snapshots only.
 */
export function evaluateTransferVanCostContinuity(
  request: TransferVanCostContinuityRequest,
  options: TransferVanCostContinuityOptions = {},
): TransferVanCostContinuityResult {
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

  if (!inspectObjectSafety(request, limits, collector)) return failResult(collector);
  if (!isPlainObject(request)) {
    collector.add(ContinuityFindingCode.MalformedInput, 'critical', 'request', null, 'Continuity request must be a plain object.');
    return failResult(collector);
  }

  const req = request as unknown as TransferVanCostContinuityRequest;
  if (req.schemaVersion !== TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION) {
    collector.add(ContinuityFindingCode.SchemaVersionMismatch, 'critical', 'schemaVersion', null, `Expected schemaVersion "${TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION}".`);
    return failResult(collector);
  }
  if (!isValidIdentifier(req.continuitySnapshotId)) {
    collector.add(ContinuityFindingCode.InvalidIdentifier, 'error', 'continuitySnapshotId', null, 'continuitySnapshotId must be a valid non-empty identifier.');
  }

  const trustedTenantId = validateTenantContext(options.trustedTenantContext, collector);
  if (!trustedTenantId) return failResult(collector);

  // Explicit referenceTime only (NEVER Date.now()).
  const refParsed = parseStrictIsoTimestamp(req.referenceTime, 'referenceTime');
  if (!refParsed.valid) {
    collector.add(ContinuityFindingCode.InvalidTimestamp, 'critical', 'referenceTime', null, `Invalid explicit referenceTime: ${refParsed.explanation}`);
    return failResult(collector);
  }
  const evaluatedAt = refParsed.value;
  const refMs = Date.parse(evaluatedAt.utc);

  let maxAgeMs: number | null = null;
  if (req.maxAgeMs !== null && req.maxAgeMs !== undefined) {
    if (typeof req.maxAgeMs !== 'number' || !Number.isInteger(req.maxAgeMs) || req.maxAgeMs < 0) {
      collector.add(ContinuityFindingCode.MalformedInput, 'error', 'maxAgeMs', null, 'maxAgeMs must be a non-negative integer or null.');
    } else {
      maxAgeMs = req.maxAgeMs;
    }
  }

  if (!Array.isArray(req.records)) {
    collector.add(ContinuityFindingCode.MalformedInput, 'critical', 'records', null, 'records must be an array.');
    return failResult(collector);
  }
  if (req.records.length === 0) {
    collector.add(ContinuityFindingCode.EmptySnapshot, 'error', 'records', null, 'Continuity snapshot must contain at least one transfer/van record.');
    return failResult(collector);
  }

  // 1. Index optional upstream P3.9.5 cost-layer and P3.9.6 batch-trace snapshots.
  const referencedWarehouses: WarehouseId[] = [];
  const layerMap = new Map<string, NormalizedCostLayerRecord>();
  if (req.costLayerHistory !== undefined && req.costLayerHistory !== null) {
    const clh = req.costLayerHistory;
    if (clh.tenantId !== trustedTenantId || clh.tenantIdentitySource !== 'auth_token') {
      collector.add(ContinuityFindingCode.CrossTenantContamination, 'critical', 'costLayerHistory.tenantId', clh.historySnapshotId ?? null, 'P3.9.5 costLayerHistory tenantId/source mismatch.');
    } else {
      for (const l of clh.layers) {
        layerMap.set(l.layerId, l);
        if (l.warehouseId) referencedWarehouses.push(l.warehouseId);
      }
    }
  }

  const traceMap = new Map<string, NormalizedBatchCostTraceRecord>();
  if (req.batchCostTraceability !== undefined && req.batchCostTraceability !== null) {
    const bct = req.batchCostTraceability;
    if (bct.tenantId !== trustedTenantId || bct.tenantIdentitySource !== 'auth_token') {
      collector.add(ContinuityFindingCode.CrossTenantContamination, 'critical', 'batchCostTraceability.tenantId', bct.traceabilitySnapshotId ?? null, 'P3.9.6 batchCostTraceability tenantId/source mismatch.');
    } else {
      for (const t of bct.traces) {
        traceMap.set(t.traceId, t);
        referencedWarehouses.push(t.warehouseId);
      }
    }
  }

  // 2. Validate each transfer / van / custody continuity record.
  const normalizedRecords: NormalizedTransferContinuityRecord[] = [];
  const recordMap = new Map<string, NormalizedTransferContinuityRecord>();
  const seenContinuityIds = new Set<string>();
  const activeTransferIds = new Map<string, string>();
  const reversedTargets = new Set<string>();

  for (let r = 0; r < req.records.length; r += 1) {
    const rawRec = req.records[r];
    if (!isPlainObject(rawRec)) {
      collector.add(ContinuityFindingCode.MalformedInput, 'error', `records[${r}]`, null, 'Continuity record must be a plain object.');
      continue;
    }
    const rec = rawRec as unknown as RawTransferContinuityRecordInput;
    const cId = isValidIdentifier(rec.continuityId) ? rec.continuityId : null;
    if (!cId) {
      collector.add(ContinuityFindingCode.InvalidIdentifier, 'error', `records[${r}].continuityId`, null, 'Invalid continuityId.');
      continue;
    }
    if (seenContinuityIds.has(cId)) {
      collector.add(ContinuityFindingCode.DuplicateContinuityId, 'critical', `records.${cId}.continuityId`, cId, `Duplicate continuityId "${cId}".`);
      continue;
    }
    seenContinuityIds.add(cId);

    if (typeof rec.continuityVersion !== 'number' || !Number.isInteger(rec.continuityVersion) || rec.continuityVersion < 1) {
      collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.continuityVersion`, cId, 'continuityVersion must be a positive integer >= 1.');
    }
    if (!isValidIdentifier(rec.transferId)) {
      collector.add(ContinuityFindingCode.InvalidIdentifier, 'error', `records.${cId}.transferId`, cId, 'Invalid transferId.');
      continue;
    }
    if (rec.tenantId !== trustedTenantId) {
      collector.add(ContinuityFindingCode.CrossTenantContamination, 'critical', `records.${cId}.tenantId`, cId, 'Record tenantId does not match trusted auth_token tenantId.');
      continue;
    }

    const mvKind = rec.movementKind;
    if (typeof mvKind !== 'string' || !VALID_MOVEMENT_KINDS.has(mvKind)) {
      collector.add(ContinuityFindingCode.InvalidMovementKind, 'error', `records.${cId}.movementKind`, cId, `Unsupported movementKind "${String(mvKind)}".`);
      continue;
    }
    const movementKind = mvKind as CostContinuityMovementKind;

    const tStatus = rec.transferStatus;
    if (typeof tStatus !== 'string' || !VALID_TRANSFER_STATUSES.has(tStatus)) {
      collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.transferStatus`, cId, `Unsupported transferStatus "${String(tStatus)}".`);
      continue;
    }
    const transferStatus = tStatus as TransferLifecycleStatus;

    // Duplicate active transferId detection (superseded/reversed records may share transferId).
    const isActiveRecord = !rec.supersededByContinuityId && !rec.reversalOfContinuityId;
    if (isActiveRecord) {
      const prior = activeTransferIds.get(rec.transferId);
      if (prior && prior !== cId) {
        collector.add(ContinuityFindingCode.DuplicateTransferId, 'critical', `records.${cId}.transferId`, cId, `Duplicate active continuity record for transferId "${rec.transferId}" (already owned by "${prior}").`);
      } else {
        activeTransferIds.set(rec.transferId, cId);
      }
    }

    // Warehouse attribution & route-identity validation.
    let srcAttr: WarehouseAttributionRef | null = null;
    if (rec.sourceWarehouseAttribution !== null && rec.sourceWarehouseAttribution !== undefined) {
      const res = validateWarehouseAttributionRef(rec.sourceWarehouseAttribution);
      if (!res.valid) {
        collector.add(ContinuityFindingCode.WarehouseAttributionInvalid, 'critical', `records.${cId}.sourceWarehouseAttribution`, cId, res.message);
        continue;
      }
      if (res.value.tenantId !== trustedTenantId) {
        collector.add(ContinuityFindingCode.CrossTenantContamination, 'critical', `records.${cId}.sourceWarehouseAttribution.tenantId`, cId, 'Source warehouse attribution tenantId mismatch.');
        continue;
      }
      srcAttr = res.value;
      referencedWarehouses.push(srcAttr.warehouseId);
    }

    let dstAttr: WarehouseAttributionRef | null = null;
    if (rec.destinationWarehouseAttribution !== null && rec.destinationWarehouseAttribution !== undefined) {
      const res = validateWarehouseAttributionRef(rec.destinationWarehouseAttribution);
      if (!res.valid) {
        collector.add(ContinuityFindingCode.WarehouseAttributionInvalid, 'critical', `records.${cId}.destinationWarehouseAttribution`, cId, res.message);
        continue;
      }
      if (res.value.tenantId !== trustedTenantId) {
        collector.add(ContinuityFindingCode.CrossTenantContamination, 'critical', `records.${cId}.destinationWarehouseAttribution.tenantId`, cId, 'Destination warehouse attribution tenantId mismatch.');
        continue;
      }
      dstAttr = res.value;
      referencedWarehouses.push(dstAttr.warehouseId);
    }

    let origWhId: WarehouseId | null = null;
    if (rec.originalOriginWarehouseId !== null && rec.originalOriginWarehouseId !== undefined) {
      if (!isValidIdentifier(rec.originalOriginWarehouseId)) {
        collector.add(ContinuityFindingCode.InvalidIdentifier, 'error', `records.${cId}.originalOriginWarehouseId`, cId, 'Invalid originalOriginWarehouseId.');
      } else {
        origWhId = rec.originalOriginWarehouseId as WarehouseId;
        referencedWarehouses.push(origWhId);
      }
    }

    // Scenario-specific route identity rules.
    if (movementKind === CostContinuityMovementKind.WarehouseToWarehouse) {
      if (!srcAttr || !dstAttr) {
        collector.add(ContinuityFindingCode.InvalidRouteIdentity, 'error', `records.${cId}`, cId, 'WAREHOUSE_TO_WAREHOUSE requires both source and destination warehouse attributions.');
      } else if (srcAttr.warehouseId === dstAttr.warehouseId) {
        collector.add(ContinuityFindingCode.InvalidRouteIdentity, 'error', `records.${cId}`, cId, 'WAREHOUSE_TO_WAREHOUSE source and destination warehouses cannot be identical.');
      }
    } else if (movementKind === CostContinuityMovementKind.WarehouseToVan) {
      if (!srcAttr || !isValidIdentifier(rec.vehicleRefId) || !isValidIdentifier(rec.vanLoadPlanId)) {
        collector.add(ContinuityFindingCode.InvalidRouteIdentity, 'error', `records.${cId}`, cId, 'WAREHOUSE_TO_VAN requires sourceWarehouseAttribution, vehicleRefId, and vanLoadPlanId.');
      }
    } else if (movementKind === CostContinuityMovementKind.VanToWarehouse) {
      if (!dstAttr || !isValidIdentifier(rec.vehicleRefId)) {
        collector.add(ContinuityFindingCode.InvalidRouteIdentity, 'error', `records.${cId}`, cId, 'VAN_TO_WAREHOUSE requires destinationWarehouseAttribution and vehicleRefId.');
      }
    } else if (movementKind === CostContinuityMovementKind.InTransitCustodyTransfer) {
      if (!isValidIdentifier(rec.transitRefId) || !isValidIdentifier(rec.manifestId) || !isValidIdentifier(rec.custodyChainId)) {
        collector.add(ContinuityFindingCode.InvalidRouteIdentity, 'error', `records.${cId}`, cId, 'IN_TRANSIT_CUSTODY_TRANSFER requires transitRefId, manifestId, and custodyChainId.');
      }
    } else if (movementKind === CostContinuityMovementKind.ReturnToOrigin) {
      if (!dstAttr || !origWhId || dstAttr.warehouseId !== origWhId || !isValidIdentifier(rec.originalReceiptOrTransferRefId)) {
        collector.add(ContinuityFindingCode.InvalidRouteIdentity, 'error', `records.${cId}`, cId, 'RETURN_TO_ORIGIN requires destinationWarehouseAttribution matching originalOriginWarehouseId plus originalReceiptOrTransferRefId.');
      }
    }

    // Reversal self/double guard.
    if (rec.reversalOfContinuityId !== null && rec.reversalOfContinuityId !== undefined) {
      if (!isValidIdentifier(rec.reversalOfContinuityId)) {
        collector.add(ContinuityFindingCode.InvalidReversalReference, 'error', `records.${cId}.reversalOfContinuityId`, cId, 'Invalid reversalOfContinuityId.');
      } else if (rec.reversalOfContinuityId === cId) {
        collector.add(ContinuityFindingCode.InvalidReversalReference, 'critical', `records.${cId}.reversalOfContinuityId`, cId, 'Record cannot reverse itself.');
      } else if (reversedTargets.has(rec.reversalOfContinuityId)) {
        collector.add(ContinuityFindingCode.DuplicateReversalForbidden, 'critical', `records.${cId}.reversalOfContinuityId`, cId, `Continuity record "${rec.reversalOfContinuityId}" has already been reversed.`);
      } else {
        reversedTargets.add(rec.reversalOfContinuityId);
      }
    }

    // Timestamps & freshness.
    const effParsed = parseStrictIsoTimestamp(rec.effectiveAt, 'effectiveAt');
    const recParsed = parseStrictIsoTimestamp(rec.recordedAt, 'recordedAt');
    if (!effParsed.valid || !recParsed.valid) {
      collector.add(ContinuityFindingCode.InvalidTimestamp, 'error', `records.${cId}.timestamps`, cId, 'effectiveAt and recordedAt must be strict ISO-8601 UTC timestamps.');
      continue;
    }
    checkFreshness(effParsed.value, refMs, maxAgeMs, `records.${cId}.effectiveAt`, cId, collector);
    checkFreshness(recParsed.value, refMs, maxAgeMs, `records.${cId}.recordedAt`, cId, collector);

    if (rec.condition !== EvidenceCondition.Verified) {
      collector.add(ContinuityFindingCode.StaleOrUnverifiedEvidence, 'error', `records.${cId}.condition`, cId, `Record evidence condition must be Verified (received "${String(rec.condition)}").`);
    }

    // Validate movement lines (multi-batch, multi-layer, exact qty & cost conservation).
    const rawLines = Array.isArray(rec.lines) ? rec.lines : [];
    if (rawLines.length === 0) {
      collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.lines`, cId, 'Continuity record must contain at least one line.');
    }

    const normalizedLines: NormalizedContinuityLine[] = [];
    const lineMap = new Map<string, NormalizedContinuityLine>();
    const seenLineIds = new Set<string>();

    for (let li = 0; li < rawLines.length; li += 1) {
      const rl = rawLines[li];
      if (!isPlainObject(rl)) {
        collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.lines[${li}]`, cId, 'Line must be a plain object.');
        continue;
      }
      const line = rl as unknown as RawContinuityLineInput;
      const lineId = isValidIdentifier(line.transferLineId) ? line.transferLineId : null;
      if (!lineId) {
        collector.add(ContinuityFindingCode.InvalidIdentifier, 'error', `records.${cId}.lines[${li}].transferLineId`, cId, 'Invalid transferLineId.');
        continue;
      }
      if (seenLineIds.has(lineId)) {
        collector.add(ContinuityFindingCode.DuplicateLineId, 'critical', `records.${cId}.lines.${lineId}`, lineId, `Duplicate transferLineId "${lineId}" in continuity "${cId}".`);
        continue;
      }
      seenLineIds.add(lineId);

      const batchCheck = validateBatchIdentifierStrict(line.batchId, 'batchId');
      if (!batchCheck.valid) {
        collector.add(ContinuityFindingCode.InvalidBatchIdentity, 'critical', `records.${cId}.lines.${lineId}.batchId`, lineId, batchCheck.message);
        continue;
      }
      const batchId = batchCheck.value as BatchId;

      if (!isValidIdentifier(line.productId) || !isValidIdentifier(line.baseUnitId) || !isValidIdentifier(line.originWarehouseId)) {
        collector.add(ContinuityFindingCode.InvalidIdentifier, 'error', `records.${cId}.lines.${lineId}`, lineId, 'productId, baseUnitId, and originWarehouseId must be valid identifiers.');
        continue;
      }
      referencedWarehouses.push(line.originWarehouseId as WarehouseId);

      if (line.currency !== SUPPORTED_COST_CURRENCY) {
        collector.add(ContinuityFindingCode.CurrencyMismatch, 'error', `records.${cId}.lines.${lineId}.currency`, lineId, `Unsupported currency "${String(line.currency)}".`);
        continue;
      }

      // Parse all exact BigInt quantities (QUANTITY_SCALE = 1000).
      const qNames = [
        ['dispatched', line.dispatchedQuantityScaled],
        ['accepted', line.acceptedReceivedQuantityScaled],
        ['inTransit', line.inTransitQuantityScaled],
        ['pendingInspection', line.pendingInspectionQuantityScaled],
        ['quarantined', line.quarantinedQuantityScaled],
        ['rejectedPendingReturn', line.rejectedPendingReturnQuantityScaled],
        ['returnedToOrigin', line.returnedToOriginQuantityScaled],
        ['damageOrConfirmedLoss', line.damageOrConfirmedLossQuantityScaled],
        ['shortage', line.shortageQuantityScaled],
        ['excess', line.excessQuantityScaled],
      ] as const;

      const parsedQty = new Map<string, bigint>();
      let qtyOk = true;
      for (const [k, rawQ] of qNames) {
        const v = parseStrictBigIntString(rawQ);
        if (v === null || v < 0n || !isWithinBounds(v)) {
          collector.add(ContinuityFindingCode.InvalidQuantity, 'error', `records.${cId}.lines.${lineId}.${k}QuantityScaled`, lineId, `Invalid non-negative bounded quantity "${k}".`);
          qtyOk = false;
        } else {
          parsedQty.set(k, v);
        }
      }
      if (!qtyOk) continue;

      const qDisp = parsedQty.get('dispatched')!;
      const qAcc = parsedQty.get('accepted')!;
      const qTransit = parsedQty.get('inTransit')!;
      const qPending = parsedQty.get('pendingInspection')!;
      const qQuar = parsedQty.get('quarantined')!;
      const qRej = parsedQty.get('rejectedPendingReturn')!;
      const qRet = parsedQty.get('returnedToOrigin')!;
      const qDmg = parsedQty.get('damageOrConfirmedLoss')!;
      const qShort = parsedQty.get('shortage')!;
      const qExcess = parsedQty.get('excess')!;

      if (qDisp === 0n) {
        collector.add(ContinuityFindingCode.InvalidQuantity, 'error', `records.${cId}.lines.${lineId}.dispatchedQuantityScaled`, lineId, 'dispatchedQuantityScaled must be > 0.');
      }

      const qtySum = qAcc + qTransit + qPending + qQuar + qRej + qRet + qDmg + qShort;
      if (qtySum !== qDisp) {
        collector.add(
          ContinuityFindingCode.QuantityConservationFailure,
          'critical',
          `records.${cId}.lines.${lineId}.quantities`,
          lineId,
          `Source-to-destination quantity mismatch: accounted=${qtySum} !== dispatched=${qDisp} (excess=${qExcess} tracked separately).`,
        );
      }

      const hasPhysicalDiscrepancy = qShort > 0n || qExcess > 0n || qDmg > 0n || qRej > 0n || qQuar > 0n;
      if (qShort > 0n || qDmg > 0n || qRej > 0n) {
        collector.add(
          ContinuityFindingCode.PhysicalQuantityDiscrepancy,
          'warning',
          `records.${cId}.lines.${lineId}`,
          lineId,
          `Physical quantity discrepancy recorded (shortage=${qShort}, damage/loss=${qDmg}, rejected=${qRej}). Loss valuation is NOT inferred.`,
        );
      }
      if (qExcess > 0n) {
        collector.add(
          ContinuityFindingCode.ExcessPhysicalUncosted,
          'warning',
          `records.${cId}.lines.${lineId}.excessQuantityScaled`,
          lineId,
          `Excess received quantity (${qExcess} scaled units) carries NO inferred cost basis and does not inflate source cost.`,
        );
      }

      // Parse all exact BigInt monetary amounts (`PKR` paisa).
      const mNames = [
        ['originalSource', line.originalSourceExtendedCostPaisaInteger],
        ['originalLanded', line.originalAllocatedLandedCostPaisaInteger],
        ['originalTotal', line.originalTotalCostBasisPaisaInteger],
        ['destinationAttributed', line.destinationAttributedCostBasisPaisaInteger],
        ['inTransitRetained', line.inTransitRetainedCostBasisPaisaInteger],
        ['returnedToOrigin', line.returnedToOriginCostBasisPaisaInteger],
        ['unallocatedDiscrepancy', line.unallocatedDiscrepancyCostBasisPaisaInteger],
      ] as const;

      const parsedMoney = new Map<string, bigint>();
      let moneyOk = true;
      for (const [k, rawM] of mNames) {
        const v = parseStrictBigIntString(rawM);
        if (v === null) {
          collector.add(ContinuityFindingCode.InvalidMonetaryAmount, 'error', `records.${cId}.lines.${lineId}.${k}`, lineId, `Invalid integer paisa string "${k}".`);
          moneyOk = false;
        } else if (!isWithinBounds(v)) {
          collector.add(ContinuityFindingCode.OverflowDetected, 'critical', `records.${cId}.lines.${lineId}.${k}`, lineId, `Monetary field "${k}" exceeds MAX_COST_PAISA bounds.`);
          moneyOk = false;
        } else {
          parsedMoney.set(k, v);
        }
      }
      if (!moneyOk) continue;

      const cOrigSrc = parsedMoney.get('originalSource')!;
      const cOrigLanded = parsedMoney.get('originalLanded')!;
      const cOrigTotal = parsedMoney.get('originalTotal')!;
      const cDest = parsedMoney.get('destinationAttributed')!;
      const cInTr = parsedMoney.get('inTransitRetained')!;
      const cRet = parsedMoney.get('returnedToOrigin')!;
      const cUnalloc = parsedMoney.get('unallocatedDiscrepancy')!;

      if (cOrigSrc < 0n || cOrigTotal < 0n || cDest < 0n || cInTr < 0n || cRet < 0n || cUnalloc < 0n) {
        collector.add(ContinuityFindingCode.InvalidMonetaryAmount, 'error', `records.${cId}.lines.${lineId}.costs`, lineId, 'Cost basis fields (other than signed landed adjustments) cannot be negative.');
      }

      if (cOrigSrc + cOrigLanded !== cOrigTotal) {
        collector.add(ContinuityFindingCode.CostReconciliationFailure, 'critical', `records.${cId}.lines.${lineId}.originalTotalCostBasisPaisaInteger`, lineId, `Original source (${cOrigSrc}) + landed (${cOrigLanded}) !== originalTotal (${cOrigTotal}).`);
      }

      const destTotal = cDest + cInTr + cRet + cUnalloc;
      const hasFinancialCostDiscrepancy = destTotal !== cOrigTotal;
      if (hasFinancialCostDiscrepancy) {
        collector.add(
          ContinuityFindingCode.FinancialCostDiscrepancy,
          'critical',
          `records.${cId}.lines.${lineId}.costConservation`,
          lineId,
          `Financial cost conservation failed: destination(${cDest}) + inTransit(${cInTr}) + returned(${cRet}) + unallocated(${cUnalloc}) = ${destTotal} !== originalTotal(${cOrigTotal}).`,
        );
      }

      // Preserve raw unrounded unit cost rate.
      let origUnitRate: NeutralExactDecimalRate | null = null;
      if (line.originalUnitCostRateRaw !== null && line.originalUnitCostRateRaw !== undefined) {
        const rateRes = normalizeNeutralExactDecimalRate(line.originalUnitCostRateRaw, {
          allowNegative: false,
          fieldName: `records.${cId}.lines.${lineId}.originalUnitCostRateRaw`,
        });
        if (!rateRes.valid) {
          collector.add(ContinuityFindingCode.InvalidUnitCostRate, 'error', `records.${cId}.lines.${lineId}.originalUnitCostRateRaw`, lineId, rateRes.explanation);
        } else {
          origUnitRate = rateRes.value;
        }
      }

      // Cross-verify against P3.9.5 cost layer (proving original provenance & cost are never silently replaced).
      let verifiedAgainstCostLayer = false;
      if (req.costLayerHistory && line.sourceCostLayerId !== null) {
        const layer = layerMap.get(line.sourceCostLayerId);
        if (!layer) {
          collector.add(ContinuityFindingCode.BrokenCostLayerLinkage, 'error', `records.${cId}.lines.${lineId}.sourceCostLayerId`, lineId, `Cost layer "${line.sourceCostLayerId}" not found in supplied P3.9.5 snapshot.`);
        } else {
          if (
            layer.tenantId !== trustedTenantId ||
            layer.productId !== line.productId ||
            layer.baseUnitId !== line.baseUnitId ||
            layer.batchId !== batchId
          ) {
            collector.add(ContinuityFindingCode.ProvenanceMutationForbidden, 'critical', `records.${cId}.lines.${lineId}.sourceCostLayerId`, lineId, `Cost layer "${layer.layerId}" identity (tenant/product/unit/batch) does not match transfer line.`);
          } else if (
            layer.warehouseId !== null &&
            layer.warehouseId !== line.originWarehouseId
          ) {
            collector.add(ContinuityFindingCode.ProvenanceMutationForbidden, 'critical', `records.${cId}.lines.${lineId}.originWarehouseId`, lineId, `Transfer originWarehouseId "${line.originWarehouseId}" conflicts with cost layer warehouseId "${layer.warehouseId}".`);
          } else if (
            origUnitRate !== null &&
            layer.sourceUnitCostRate !== null &&
            origUnitRate.canonicalDecimal !== layer.sourceUnitCostRate.canonicalDecimal
          ) {
            collector.add(ContinuityFindingCode.ProvenanceMutationForbidden, 'critical', `records.${cId}.lines.${lineId}.originalUnitCostRateRaw`, lineId, `Original unit cost rate (${origUnitRate.canonicalDecimal}) silently altered from cost layer rate (${layer.sourceUnitCostRate.canonicalDecimal}).`);
          } else {
            verifiedAgainstCostLayer = true;
          }
        }
      }

      // Cross-verify against P3.9.6 batch cost trace.
      let verifiedAgainstBatchTrace = false;
      if (req.batchCostTraceability && line.sourceBatchTraceId !== null) {
        const trace = traceMap.get(line.sourceBatchTraceId);
        if (!trace) {
          collector.add(ContinuityFindingCode.BrokenBatchTraceLinkage, 'error', `records.${cId}.lines.${lineId}.sourceBatchTraceId`, lineId, `Batch trace "${line.sourceBatchTraceId}" not found in supplied P3.9.6 snapshot.`);
        } else if (
          trace.tenantId !== trustedTenantId ||
          trace.productId !== line.productId ||
          trace.baseUnitId !== line.baseUnitId ||
          trace.batchId !== batchId ||
          trace.warehouseId !== line.originWarehouseId
        ) {
          collector.add(ContinuityFindingCode.ProvenanceMutationForbidden, 'critical', `records.${cId}.lines.${lineId}.sourceBatchTraceId`, lineId, `Batch trace "${trace.traceId}" attribution mismatches transfer line origin provenance.`);
        } else if (
          line.sourceSupplierId !== null &&
          trace.supplierId !== null &&
          line.sourceSupplierId !== trace.supplierId
        ) {
          collector.add(ContinuityFindingCode.ProvenanceMutationForbidden, 'critical', `records.${cId}.lines.${lineId}.sourceSupplierId`, lineId, `Supplier provenance "${line.sourceSupplierId}" conflicts with batch trace supplier "${trace.supplierId}".`);
        } else {
          verifiedAgainstBatchTrace = true;
        }
      }

      if (!line.sourceCostLayerId && !line.sourceBatchTraceId && !line.sourcePurchaseLineId && !line.sourceInvoiceRefId) {
        collector.add(ContinuityFindingCode.MissingSourceProvenance, 'error', `records.${cId}.lines.${lineId}`, lineId, 'Transfer line lacks all original cost provenance references (layer/trace/purchaseLine/invoice).');
      }

      // Optional original component breakdown reconciliation.
      const componentRefs: Array<{
        componentRefId: string;
        category: CostLayerCostComponentCategory;
        amount: NormalizedPaisaAmount;
        sourceRefId: string;
      }> = [];
      if (Array.isArray(line.componentRefs) && line.componentRefs.length > 0) {
        let sumSrc = 0n;
        let sumLanded = 0n;
        const seenComps = new Set<string>();
        for (let ci = 0; ci < line.componentRefs.length; ci += 1) {
          const comp = line.componentRefs[ci];
          if (!isPlainObject(comp) || !isValidIdentifier(comp.componentRefId) || !isValidIdentifier(comp.sourceRefId)) {
            collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.lines.${lineId}.componentRefs[${ci}]`, lineId, 'Component ref requires valid componentRefId and sourceRefId.');
            continue;
          }
          if (seenComps.has(comp.componentRefId)) {
            collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.lines.${lineId}.componentRefs[${ci}]`, lineId, `Duplicate componentRefId "${comp.componentRefId}".`);
            continue;
          }
          seenComps.add(comp.componentRefId);
          const compCat = comp.category;
          if (typeof compCat !== 'string' || !VALID_COMPONENT_CATS.has(compCat)) {
            collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.lines.${lineId}.componentRefs[${ci}].category`, lineId, `Invalid component category "${String(compCat)}".`);
            continue;
          }
          if (comp.currency !== SUPPORTED_COST_CURRENCY) {
            collector.add(ContinuityFindingCode.CurrencyMismatch, 'error', `records.${cId}.lines.${lineId}.componentRefs[${ci}].currency`, lineId, 'Component currency mismatch.');
            continue;
          }
          const amt = parseStrictBigIntString(comp.amountPaisaInteger);
          if (amt === null || !isWithinBounds(amt)) {
            collector.add(ContinuityFindingCode.InvalidMonetaryAmount, 'error', `records.${cId}.lines.${lineId}.componentRefs[${ci}].amountPaisaInteger`, lineId, 'Invalid component paisa amount.');
            continue;
          }
          if (compCat === 'source_purchase') sumSrc += amt;
          else sumLanded += amt;
          componentRefs.push({
            componentRefId: comp.componentRefId,
            category: compCat as CostLayerCostComponentCategory,
            amount: formatNormalizedPaisa(amt),
            sourceRefId: comp.sourceRefId,
          });
        }
        if (sumSrc !== cOrigSrc || sumLanded !== cOrigLanded) {
          collector.add(ContinuityFindingCode.ComponentReconciliationFailure, 'critical', `records.${cId}.lines.${lineId}.componentRefs`, lineId, `Component sums (source=${sumSrc}, landed=${sumLanded}) do not match original line totals (source=${cOrigSrc}, landed=${cOrigLanded}).`);
        }
        componentRefs.sort((a, b) => compareCanonicalStrings(a.componentRefId, b.componentRefId));
      }

      if (line.condition !== EvidenceCondition.Verified) {
        collector.add(ContinuityFindingCode.StaleOrUnverifiedEvidence, 'error', `records.${cId}.lines.${lineId}.condition`, lineId, `Line evidence condition must be Verified (received "${String(line.condition)}").`);
      }

      const normLine: NormalizedContinuityLine = {
        transferLineId: lineId as TransferLineId,
        transferAllocationId: (line.transferAllocationId ?? null) as TransferAllocationId | null,
        productId: line.productId as ProductId,
        baseUnitId: line.baseUnitId as UnitId,
        batchId,
        originWarehouseId: line.originWarehouseId as WarehouseId,
        sourceCostLayerId: line.sourceCostLayerId ?? null,
        sourceBatchTraceId: line.sourceBatchTraceId ?? null,
        sourceSupplierId: (line.sourceSupplierId ?? null) as SupplierId | null,
        sourceInvoiceRefId: line.sourceInvoiceRefId ?? null,
        sourcePurchaseLineId: line.sourcePurchaseLineId ?? null,
        currency: SUPPORTED_COST_CURRENCY,
        dispatchedQuantity: formatScaledQty(qDisp),
        acceptedReceivedQuantity: formatScaledQty(qAcc),
        inTransitQuantity: formatScaledQty(qTransit),
        pendingInspectionQuantity: formatScaledQty(qPending),
        quarantinedQuantity: formatScaledQty(qQuar),
        rejectedPendingReturnQuantity: formatScaledQty(qRej),
        returnedToOriginQuantity: formatScaledQty(qRet),
        damageOrConfirmedLossQuantity: formatScaledQty(qDmg),
        shortageQuantity: formatScaledQty(qShort),
        excessQuantity: formatScaledQty(qExcess),
        hasPhysicalDiscrepancy,
        originalSourceExtendedCost: formatNormalizedPaisa(cOrigSrc),
        originalAllocatedLandedCost: formatNormalizedPaisa(cOrigLanded),
        originalTotalCostBasis: formatNormalizedPaisa(cOrigTotal),
        originalUnitCostRate: origUnitRate,
        destinationAttributedCostBasis: formatNormalizedPaisa(cDest),
        inTransitRetainedCostBasis: formatNormalizedPaisa(cInTr),
        returnedToOriginCostBasis: formatNormalizedPaisa(cRet),
        unallocatedDiscrepancyCostBasis: formatNormalizedPaisa(cUnalloc),
        hasFinancialCostDiscrepancy,
        componentRefs,
        verifiedAgainstCostLayer,
        verifiedAgainstBatchTrace,
        inventoryTransactionId: (line.inventoryTransactionId ?? null) as InventoryTransactionId | null,
        stockMovementId: (line.stockMovementId ?? null) as StockMovementId | null,
        sourceRefId: line.sourceRefId,
        condition: line.condition,
        lossValuationComputed: false,
        writeOffPosted: false,
      };
      lineMap.set(lineId, normLine);
      normalizedLines.push(normLine);
    }
    normalizedLines.sort((a, b) => compareCanonicalStrings(a.transferLineId, b.transferLineId));

    // Validate in-transit custody chain continuity.
    const rawSteps = Array.isArray(rec.custodySteps) ? rec.custodySteps : [];
    const normalizedSteps: NormalizedContinuityCustodyStep[] = [];
    const seenStepIds = new Set<string>();
    let allCustodyChainsValid = true;

    for (let si = 0; si < rawSteps.length; si += 1) {
      const rs = rawSteps[si];
      if (!isPlainObject(rs)) {
        collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.custodySteps[${si}]`, cId, 'Custody step must be a plain object.');
        allCustodyChainsValid = false;
        continue;
      }
      const step = rs as unknown as RawContinuityCustodyStepInput;
      const stepId = isValidIdentifier(step.custodyRecordId) ? step.custodyRecordId : null;
      if (!stepId || seenStepIds.has(stepId)) {
        collector.add(ContinuityFindingCode.DuplicateCustodyRecord, 'critical', `records.${cId}.custodySteps[${si}].custodyRecordId`, stepId, stepId ? `Duplicate custodyRecordId "${stepId}".` : 'Invalid custodyRecordId.');
        allCustodyChainsValid = false;
        continue;
      }
      seenStepIds.add(stepId);

      if (step.tenantId !== trustedTenantId) {
        collector.add(ContinuityFindingCode.CrossTenantContamination, 'critical', `records.${cId}.custodySteps.${stepId}.tenantId`, stepId, 'Custody step tenantId mismatch.');
        allCustodyChainsValid = false;
        continue;
      }
      if (!isValidIdentifier(step.custodyChainId) || !isValidIdentifier(step.custodianRefId)) {
        collector.add(ContinuityFindingCode.CustodyIdentityMismatch, 'error', `records.${cId}.custodySteps.${stepId}`, stepId, 'custodyChainId and custodianRefId must be valid identifiers.');
        allCustodyChainsValid = false;
        continue;
      }
      if (rec.custodyChainId && step.custodyChainId !== rec.custodyChainId) {
        collector.add(ContinuityFindingCode.CustodyIdentityMismatch, 'error', `records.${cId}.custodySteps.${stepId}.custodyChainId`, stepId, `Step custodyChainId "${step.custodyChainId}" mismatches record custodyChainId "${rec.custodyChainId}".`);
        allCustodyChainsValid = false;
      }
      if (typeof step.stage !== 'string' || !VALID_CUSTODY_STAGES.has(step.stage)) {
        collector.add(ContinuityFindingCode.InvalidCustodyStage, 'error', `records.${cId}.custodySteps.${stepId}.stage`, stepId, `Invalid CustodyStage "${String(step.stage)}".`);
        allCustodyChainsValid = false;
        continue;
      }
      if (step.currency !== SUPPORTED_COST_CURRENCY) {
        collector.add(ContinuityFindingCode.CurrencyMismatch, 'error', `records.${cId}.custodySteps.${stepId}.currency`, stepId, 'Custody step currency mismatch.');
        allCustodyChainsValid = false;
        continue;
      }
      if (step.warehouseId !== null && step.warehouseId !== undefined) {
        if (!isValidIdentifier(step.warehouseId)) {
          collector.add(ContinuityFindingCode.InvalidIdentifier, 'error', `records.${cId}.custodySteps.${stepId}.warehouseId`, stepId, 'Invalid custody step warehouseId.');
          allCustodyChainsValid = false;
          continue;
        }
        referencedWarehouses.push(step.warehouseId as WarehouseId);
      }

      const sq = parseStrictBigIntString(step.quantityScaled);
      const sc = parseStrictBigIntString(step.carriedCostBasisPaisaInteger);
      if (sq === null || sq < 0n || !isWithinBounds(sq)) {
        collector.add(ContinuityFindingCode.InvalidQuantity, 'error', `records.${cId}.custodySteps.${stepId}.quantityScaled`, stepId, 'Invalid custody step quantityScaled.');
        allCustodyChainsValid = false;
        continue;
      }
      if (sc === null || sc < 0n || !isWithinBounds(sc)) {
        collector.add(ContinuityFindingCode.InvalidMonetaryAmount, 'error', `records.${cId}.custodySteps.${stepId}.carriedCostBasisPaisaInteger`, stepId, 'Invalid custody step carriedCostBasisPaisaInteger.');
        allCustodyChainsValid = false;
        continue;
      }

      // Cost must NEVER silently mutate across custody handovers when bound to a transfer line.
      if (step.transferLineId !== null) {
        const boundLine = lineMap.get(step.transferLineId);
        if (!boundLine) {
          collector.add(ContinuityFindingCode.CustodyIdentityMismatch, 'error', `records.${cId}.custodySteps.${stepId}.transferLineId`, stepId, `Custody step references unknown transferLineId "${step.transferLineId}".`);
          allCustodyChainsValid = false;
        } else if (sc !== BigInt(boundLine.originalTotalCostBasis.paisaInteger)) {
          collector.add(
            ContinuityFindingCode.CustodyCostMutationForbidden,
            'critical',
            `records.${cId}.custodySteps.${stepId}.carriedCostBasisPaisaInteger`,
            stepId,
            `Custody handover cost basis (${sc}) silently diverged from original line cost basis (${boundLine.originalTotalCostBasis.paisaInteger}).`,
          );
          allCustodyChainsValid = false;
        }
      }

      const occParsed = parseStrictIsoTimestamp(step.occurredAt, 'occurredAt');
      const rParsed = parseStrictIsoTimestamp(step.recordedAt, 'recordedAt');
      if (!occParsed.valid || !rParsed.valid) {
        collector.add(ContinuityFindingCode.InvalidTimestamp, 'error', `records.${cId}.custodySteps.${stepId}.timestamps`, stepId, 'Custody step timestamps must be strict ISO-8601 UTC.');
        allCustodyChainsValid = false;
        continue;
      }
      checkFreshness(occParsed.value, refMs, maxAgeMs, `records.${cId}.custodySteps.${stepId}.occurredAt`, stepId, collector);
      checkFreshness(rParsed.value, refMs, maxAgeMs, `records.${cId}.custodySteps.${stepId}.recordedAt`, stepId, collector);

      normalizedSteps.push({
        custodyRecordId: stepId as CustodyRecordId,
        custodyChainId: step.custodyChainId as CustodyChainId,
        transferLineId: (step.transferLineId ?? null) as TransferLineId | null,
        custodySequence: step.custodySequence,
        previousCustodyRecordId: (step.previousCustodyRecordId ?? null) as CustodyRecordId | null,
        stage: step.stage as CustodyStage,
        tenantId: trustedTenantId,
        manifestId: (step.manifestId ?? null) as DispatchManifestId | null,
        custodianRefId: step.custodianRefId as CustodianRefId,
        vehicleRefId: (step.vehicleRefId ?? null) as VehicleRefId | null,
        transitRefId: (step.transitRefId ?? null) as TransitRefId | null,
        warehouseId: (step.warehouseId ?? null) as WarehouseId | null,
        quantity: formatScaledQty(sq),
        carriedCostBasis: formatNormalizedPaisa(sc),
        currency: SUPPORTED_COST_CURRENCY,
        occurredAt: occParsed.value,
        recordedAt: rParsed.value,
        sourceRefId: step.sourceRefId,
        condition: step.condition,
      });
    }

    // Verify unbroken causal custody chain per (custodyChainId).
    const stepsByChain = new Map<string, NormalizedContinuityCustodyStep[]>();
    for (const s of normalizedSteps) {
      const bucket = stepsByChain.get(s.custodyChainId) ?? [];
      bucket.push(s);
      stepsByChain.set(s.custodyChainId, bucket);
    }
    for (const [chainId, chainSteps] of stepsByChain.entries()) {
      chainSteps.sort((a, b) => {
        if (a.custodySequence !== b.custodySequence) return a.custodySequence - b.custodySequence;
        return compareCanonicalStrings(a.custodyRecordId, b.custodyRecordId);
      });
      const seenSeq = new Set<number>();
      let prevId: string | null = null;
      for (const cs of chainSteps) {
        if (seenSeq.has(cs.custodySequence)) {
          collector.add(ContinuityFindingCode.DuplicateCustodySequence, 'critical', `records.${cId}.custodySteps.${cs.custodyRecordId}.custodySequence`, cs.custodyRecordId, `Duplicate custodySequence ${cs.custodySequence} in chain "${chainId}".`);
          allCustodyChainsValid = false;
        } else {
          seenSeq.add(cs.custodySequence);
        }
        if (cs.previousCustodyRecordId !== prevId) {
          collector.add(ContinuityFindingCode.CustodyChainGap, 'error', `records.${cId}.custodySteps.${cs.custodyRecordId}.previousCustodyRecordId`, cs.custodyRecordId, `Custody chain gap in "${chainId}": expected previous="${prevId ?? 'null'}", got "${cs.previousCustodyRecordId ?? 'null'}".`);
          allCustodyChainsValid = false;
        }
        prevId = cs.custodyRecordId;
      }
    }
    normalizedSteps.sort((a, b) => {
      const c1 = compareCanonicalStrings(a.custodyChainId, b.custodyChainId);
      if (c1 !== 0) return c1;
      if (a.custodySequence !== b.custodySequence) return a.custodySequence - b.custodySequence;
      return compareCanonicalStrings(a.custodyRecordId, b.custodyRecordId);
    });

    // Validate receiving discrepancies (physical only — never infers loss valuation).
    const rawDiscrepancies = Array.isArray(rec.discrepancies) ? rec.discrepancies : [];
    const normalizedDiscrepancies: NormalizedContinuityDiscrepancy[] = [];
    const seenDiscIds = new Set<string>();
    for (let di = 0; di < rawDiscrepancies.length; di += 1) {
      const rd = rawDiscrepancies[di];
      if (!isPlainObject(rd)) {
        collector.add(ContinuityFindingCode.MalformedInput, 'error', `records.${cId}.discrepancies[${di}]`, cId, 'Discrepancy must be a plain object.');
        continue;
      }
      const d = rd as unknown as RawContinuityDiscrepancyInput;
      const dId = isValidIdentifier(d.discrepancyId) ? d.discrepancyId : null;
      if (!dId || seenDiscIds.has(dId)) {
        collector.add(ContinuityFindingCode.DuplicateDiscrepancyId, 'error', `records.${cId}.discrepancies[${di}].discrepancyId`, dId, dId ? `Duplicate discrepancyId "${dId}".` : 'Invalid discrepancyId.');
        continue;
      }
      seenDiscIds.add(dId);

      const boundLine = lineMap.get(d.transferLineId);
      if (!boundLine) {
        collector.add(ContinuityFindingCode.InvalidDiscrepancyRef, 'error', `records.${cId}.discrepancies.${dId}.transferLineId`, dId, `Discrepancy references unknown transferLineId "${String(d.transferLineId)}".`);
        continue;
      }
      if (
        d.tenantId !== trustedTenantId ||
        d.productId !== boundLine.productId ||
        d.baseUnitId !== boundLine.baseUnitId ||
        d.batchId !== boundLine.batchId
      ) {
        collector.add(ContinuityFindingCode.CrossTenantContamination, 'critical', `records.${cId}.discrepancies.${dId}`, dId, `Discrepancy "${dId}" mismatches transfer line identity.`);
        continue;
      }
      if (typeof d.kind !== 'string' || !VALID_DISCREPANCY_KINDS.has(d.kind)) {
        collector.add(ContinuityFindingCode.InvalidDiscrepancyRef, 'error', `records.${cId}.discrepancies.${dId}.kind`, dId, `Invalid discrepancy kind "${String(d.kind)}".`);
        continue;
      }
      if (typeof d.dispositionBucket !== 'string' || !VALID_DISPOSITION_BUCKETS.has(d.dispositionBucket)) {
        collector.add(ContinuityFindingCode.InvalidDiscrepancyRef, 'error', `records.${cId}.discrepancies.${dId}.dispositionBucket`, dId, `Invalid dispositionBucket "${String(d.dispositionBucket)}".`);
        continue;
      }
      if (
        (d.kind === ContinuityDiscrepancyKind.DamagedStock || d.kind === ContinuityDiscrepancyKind.ExpiredStock) &&
        d.dispositionBucket !== 'confirmed_loss' &&
        d.dispositionBucket !== 'quarantined' &&
        d.dispositionBucket !== 'rejected_pending_return'
      ) {
        collector.add(ContinuityFindingCode.NonConfirmedLossDisposition, 'error', `records.${cId}.discrepancies.${dId}.dispositionBucket`, dId, `Discrepancy "${dId}" (${d.kind}) must sit in confirmed_loss, quarantined, or rejected_pending_return.`);
      }
      const dq = parseStrictBigIntString(d.quantityScaled);
      if (dq === null || dq <= 0n || !isWithinBounds(dq)) {
        collector.add(ContinuityFindingCode.InvalidQuantity, 'error', `records.${cId}.discrepancies.${dId}.quantityScaled`, dId, 'Discrepancy quantityScaled must be positive bounded integer string.');
        continue;
      }
      const occParsed = parseStrictIsoTimestamp(d.occurredAt, 'occurredAt');
      if (!occParsed.valid) {
        collector.add(ContinuityFindingCode.InvalidTimestamp, 'error', `records.${cId}.discrepancies.${dId}.occurredAt`, dId, 'Invalid discrepancy occurredAt timestamp.');
        continue;
      }
      normalizedDiscrepancies.push({
        discrepancyId: dId as TransferDiscrepancyId,
        transferLineId: boundLine.transferLineId,
        kind: d.kind as ContinuityDiscrepancyKind,
        dispositionBucket: d.dispositionBucket as DispositionBucketKey,
        tenantId: trustedTenantId,
        productId: boundLine.productId,
        baseUnitId: boundLine.baseUnitId,
        batchId: boundLine.batchId,
        quantity: formatScaledQty(dq),
        receiptId: (d.receiptId ?? null) as TransferReceiptId | null,
        occurredAt: occParsed.value,
        sourceRefId: d.sourceRefId,
        condition: d.condition,
        isPhysicalDiscrepancy: true,
        isLossValuationInferred: false,
        isWriteOffPosted: false,
      });
    }
    normalizedDiscrepancies.sort((a, b) => compareCanonicalStrings(a.discrepancyId, b.discrepancyId));

    const normRec: NormalizedTransferContinuityRecord = {
      continuityId: cId,
      continuityVersion: rec.continuityVersion,
      transferId: rec.transferId as TransferId,
      movementKind,
      transferStatus,
      tenantId: trustedTenantId,
      sourceWarehouseAttribution: srcAttr,
      destinationWarehouseAttribution: dstAttr,
      originalOriginWarehouseId: origWhId,
      manifestId: (rec.manifestId ?? null) as DispatchManifestId | null,
      receiptId: (rec.receiptId ?? null) as TransferReceiptId | null,
      vanLoadPlanId: (rec.vanLoadPlanId ?? null) as VanLoadPlanId | null,
      vehicleRefId: (rec.vehicleRefId ?? null) as VehicleRefId | null,
      transitRefId: (rec.transitRefId ?? null) as TransitRefId | null,
      custodyChainId: (rec.custodyChainId ?? null) as CustodyChainId | null,
      originalReceiptOrTransferRefId: rec.originalReceiptOrTransferRefId ?? null,
      lines: normalizedLines,
      custodySteps: normalizedSteps,
      discrepancies: normalizedDiscrepancies,
      supersedesContinuityId: rec.supersedesContinuityId ?? null,
      supersededByContinuityId: rec.supersededByContinuityId ?? null,
      reversalOfContinuityId: rec.reversalOfContinuityId ?? null,
      correctionReasonCode: rec.correctionReasonCode ?? null,
      effectiveAt: effParsed.value,
      recordedAt: recParsed.value,
      sourceRefId: rec.sourceRefId,
      condition: rec.condition,
      allCustodyChainsValid,
      isAuthoritativeTransferRecord: false,
      isAuthoritativeCustodyRecord: false,
    };
    recordMap.set(cId, normRec);
    normalizedRecords.push(normRec);
  }
  normalizedRecords.sort((a, b) => compareCanonicalStrings(a.continuityId, b.continuityId));

  // 3. Verify symmetric acyclic supersession links across records.
  for (const r of normalizedRecords) {
    if (r.supersedesContinuityId) {
      if (r.supersedesContinuityId === r.continuityId) {
        collector.add(ContinuityFindingCode.SupersessionCycleDetected, 'critical', `records.${r.continuityId}.supersedesContinuityId`, r.continuityId, 'Record cannot supersede itself.');
      } else {
        const target = recordMap.get(r.supersedesContinuityId);
        if (!target) {
          collector.add(ContinuityFindingCode.InvalidSupersessionReference, 'error', `records.${r.continuityId}.supersedesContinuityId`, r.continuityId, `Superseded record "${r.supersedesContinuityId}" not found.`);
        } else if (target.supersededByContinuityId !== r.continuityId) {
          collector.add(ContinuityFindingCode.InvalidSupersessionReference, 'error', `records.${r.continuityId}.supersedesContinuityId`, r.continuityId, `Asymmetric supersession link: "${target.continuityId}".supersededByContinuityId !== "${r.continuityId}".`);
        }
      }
    }
    if (r.supersededByContinuityId) {
      if (r.supersededByContinuityId === r.continuityId) {
        collector.add(ContinuityFindingCode.SupersessionCycleDetected, 'critical', `records.${r.continuityId}.supersededByContinuityId`, r.continuityId, 'Record cannot be superseded by itself.');
      } else {
        const target = recordMap.get(r.supersededByContinuityId);
        if (!target) {
          collector.add(ContinuityFindingCode.InvalidSupersessionReference, 'error', `records.${r.continuityId}.supersededByContinuityId`, r.continuityId, `Superseding record "${r.supersededByContinuityId}" not found.`);
        } else if (target.supersedesContinuityId !== r.continuityId) {
          collector.add(ContinuityFindingCode.InvalidSupersessionReference, 'error', `records.${r.continuityId}.supersededByContinuityId`, r.continuityId, `Asymmetric supersession link: "${target.continuityId}".supersedesContinuityId !== "${r.continuityId}".`);
        }
      }
    }
  }
  for (const start of normalizedRecords) {
    const visited = new Set<string>([start.continuityId]);
    let curr = start.supersedesContinuityId;
    while (curr) {
      if (visited.has(curr)) {
        collector.add(ContinuityFindingCode.SupersessionCycleDetected, 'critical', `records.${start.continuityId}.supersedesContinuityId`, start.continuityId, `Supersession cycle detected involving "${curr}".`);
        break;
      }
      visited.add(curr);
      curr = recordMap.get(curr)?.supersedesContinuityId ?? null;
    }
  }

  // 4. MW-GAP-10 warehouse authorization across ALL referenced warehouses.
  validateWarehouseAuthorization(
    referencedWarehouses,
    trustedTenantId,
    options.warehouseAccessGrant,
    collector,
  );

  if (collector.hasBlocking()) return failResult(collector);

  // 5. Aggregate exact BigInt reconciliation totals across active records.
  let activeRecordCount = 0;
  let supersededRecordCount = 0;
  let reversedRecordCount = 0;
  let lineCount = 0;
  let custodyStepCount = 0;
  let discrepancyCount = 0;
  let physicalDiscrepancyLineCount = 0;
  let financialCostDiscrepancyLineCount = 0;
  let totDispQty = 0n;
  let totAccQty = 0n;
  let totOrigCost = 0n;
  let totDestCost = 0n;
  let totInTrCost = 0n;
  let totRetCost = 0n;
  let totUnallocCost = 0n;
  let allCustodyOk = true;

  for (const rec of normalizedRecords) {
    lineCount += rec.lines.length;
    custodyStepCount += rec.custodySteps.length;
    discrepancyCount += rec.discrepancies.length;
    if (!rec.allCustodyChainsValid) allCustodyOk = false;

    if (rec.supersededByContinuityId) {
      supersededRecordCount += 1;
      continue;
    }
    if (rec.reversalOfContinuityId) {
      reversedRecordCount += 1;
      continue;
    }
    activeRecordCount += 1;
    for (const l of rec.lines) {
      if (l.hasPhysicalDiscrepancy) physicalDiscrepancyLineCount += 1;
      if (l.hasFinancialCostDiscrepancy) financialCostDiscrepancyLineCount += 1;
      totDispQty += BigInt(l.dispatchedQuantity.scaledInteger);
      totAccQty += BigInt(l.acceptedReceivedQuantity.scaledInteger);
      totOrigCost += BigInt(l.originalTotalCostBasis.paisaInteger);
      totDestCost += BigInt(l.destinationAttributedCostBasis.paisaInteger);
      totInTrCost += BigInt(l.inTransitRetainedCostBasis.paisaInteger);
      totRetCost += BigInt(l.returnedToOriginCostBasis.paisaInteger);
      totUnallocCost += BigInt(l.unallocatedDiscrepancyCostBasis.paisaInteger);
    }
  }

  if (
    !isWithinBounds(totDispQty) ||
    !isWithinBounds(totAccQty) ||
    !isWithinBounds(totOrigCost) ||
    !isWithinBounds(totDestCost) ||
    !isWithinBounds(totInTrCost) ||
    !isWithinBounds(totRetCost) ||
    !isWithinBounds(totUnallocCost)
  ) {
    collector.add(ContinuityFindingCode.OverflowDetected, 'critical', 'reconciliation', null, 'Aggregate continuity totals exceeded MAX_COST_PAISA bounds.');
    return failResult(collector);
  }

  const seed = [
    TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
    trustedTenantId,
    req.continuitySnapshotId,
    evaluatedAt.utc,
    normalizedRecords.map((r) => `${r.continuityId}:v${r.continuityVersion}`).join(','),
  ].join('|');
  const evaluationRunId = `tvcc-${fnv1aHex(seed)}${fnv1aHex(seed.split('').reverse().join(''))}`;

  const output: TransferVanCostContinuityOutput = {
    schemaVersion: TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION,
    evaluationRunId,
    continuitySnapshotId: req.continuitySnapshotId,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    currency: SUPPORTED_COST_CURRENCY,
    evaluatedAt,
    records: normalizedRecords,
    reconciliation: {
      recordCount: normalizedRecords.length,
      activeRecordCount,
      supersededRecordCount,
      reversedRecordCount,
      lineCount,
      custodyStepCount,
      discrepancyCount,
      physicalDiscrepancyLineCount,
      financialCostDiscrepancyLineCount,
      currency: SUPPORTED_COST_CURRENCY,
      quantityScale: QUANTITY_SCALE,
      totalActiveDispatchedQuantityScaled: totDispQty.toString(),
      totalActiveAcceptedQuantityScaled: totAccQty.toString(),
      totalActiveOriginalCostBasis: formatNormalizedPaisa(totOrigCost),
      totalActiveDestinationCostBasis: formatNormalizedPaisa(totDestCost),
      totalActiveInTransitCostBasis: formatNormalizedPaisa(totInTrCost),
      totalActiveReturnedCostBasis: formatNormalizedPaisa(totRetCost),
      totalActiveUnallocatedDiscrepancyCostBasis: formatNormalizedPaisa(totUnallocCost),
      allLinesReconcileQuantity: true,
      allLinesReconcileCost: financialCostDiscrepancyLineCount === 0,
      allCustodyChainsValid: allCustodyOk,
      inventoryValuationComputed: false,
      cogsComputed: false,
      lossValuationInferred: false,
    },
    unresolvedOwnerDecisions: COSTING_POLICY_OWNER_DECISIONS,
    nonClaims: TRANSFER_VAN_COST_CONTINUITY_NON_CLAIMS,
  };

  return deepFreeze({
    ok: true,
    continuity: output,
    findings: sortFindings(collector.findings),
    truncatedFindingCount: collector.truncatedCount,
    nonClaims: TRANSFER_VAN_COST_CONTINUITY_NON_CLAIMS,
  });
}

/** Strict JSON-safe serialization helper (all BigInt values are exact decimal strings). */
export function serializeTransferVanCostContinuityForJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
