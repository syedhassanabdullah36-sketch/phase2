/**
 * P3.9.8 — Pure, Deterministic, Policy-Parameterized Inventory Valuation Engine.
 *
 * STRICT SCOPE & BOUNDARIES:
 * - Pure, immutable, deterministic, non-persistent calculation engine over
 *   caller-supplied inventory snapshots, ordered movement history, and
 *   explicit P3.9.4 costing policy configurations.
 * - Supports `FIFO_FINANCIAL`, `MOVING_WEIGHTED_AVERAGE`, and
 *   `SPECIFIC_IDENTIFICATION_BATCH` strictly within the contract bounds
 *   established by P3.9.4 without selecting or activating any permanent or
 *   production accounting policy.
 * - Reuses verified P3.3–P3.7 and P3.9.2–P3.9.7 authorities without modifying
 *   them or introducing duplicate authorities.
 * - Uses exact BigInt arithmetic exclusively (zero floating-point math).
 * - Reports valued, partially valued, and unvalued quantities separately;
 *   NEVER silently assigns zero cost to missing, unverified, stale,
 *   conflicting, or unmatched stock.
 * - NEVER invents opening balances or missing historical cost layers.
 * - Strictly separates physical FEFO picking order from financial FIFO costing.
 * - ZERO persistence, DB, ORM, migrations, APIs, UI, production activation,
 *   ledger mutation, cost-layer mutation, COGS, gross margin, accounting
 *   journals, financial posting, free-goods valuation, or inferred tax
 *   recoverability.
 * - ZERO `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero
 *   floating-point arithmetic, zero `process.env`, zero network/fs/DB access.
 */

import {
  AiAuthorityLevel,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
  QUANTITY_SCALE,
  QUANTITY_SCALE_BIGINT,
} from './constants.ts';
import {
  validateBatchIdentifierStrict,
  type BatchId,
} from './batchInventory.ts';
import type { BatchCostTraceabilityOutput } from './batchCostTraceability.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  MAX_COST_EVIDENCE_COLLECTION_SIZE,
  MAX_COST_EVIDENCE_FINDINGS,
  MAX_COST_EVIDENCE_NESTING_DEPTH,
  MAX_COST_EVIDENCE_TOTAL_NODES,
  MAX_COST_PAISA,
  MAX_COST_TEXT_FIELD_LENGTH,
  SUPPORTED_COST_CURRENCY,
  TaxRecoverabilityStatus,
  type CostEvidenceQualitySummary,
  type NormalizedCostEvidenceSnapshot,
  type NormalizedPaisaAmount,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  COSTING_POLICY_OWNER_DECISIONS,
  COSTING_POLICY_SCHEMA_VERSION,
  CostingMethodId,
  CostPoolGranularity,
  MAX_EXPLICIT_UNIT_COST_DECIMALS,
  METHOD_CONTRACT_VERSIONS,
  MIN_EXPLICIT_UNIT_COST_DECIMALS,
  TieBreakOrderingRule,
  UnitCostPrecisionStrategy,
  type CostingPolicyConfig,
  type UnresolvedOwnerDecision,
} from './costingPolicyArchitecture.ts';
import type {
  CostLayerCostComponentCategory,
  CostLayerHistorySnapshotOutput,
} from './costLayerHistory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
  type NormalizedEvidenceQuantity,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  ResidualDistributionPolicy,
  type LandedCostAllocationOutput,
} from './landedCostAllocation.ts';
import {
  RoundingMode,
  asPaisa,
  paisaToDecimalString,
  serializePaisa,
} from './money.ts';
import { EvidenceCondition } from './planningContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { TransferVanCostContinuityOutput } from './transferVanCostContinuity.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const INVENTORY_VALUATION_SCHEMA_VERSION = 'p3.9.8.v1' as const;

export const COST_COMPONENT_CATEGORIES: readonly CostLayerCostComponentCategory[] =
  Object.freeze([
    'source_purchase',
    'freight_handling',
    'trade_discount_rebate',
    'non_recoverable_tax',
  ]);

const COST_COMPONENT_CATEGORY_SET: ReadonlySet<string> = new Set(
  COST_COMPONENT_CATEGORIES,
);

const MAX_QUANTITY_SCALED = MAX_COST_PAISA;
const BASIS_POINTS_SCALE = 10_000n;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
const STRICT_INTEGER_PATTERN = /^-?\d+$/;
const STRICT_POSITIVE_OR_ZERO_INT_PATTERN = /^\d+$/;

export interface InventoryValuationNonClaims {
  readonly schemaVersion: typeof INVENTORY_VALUATION_SCHEMA_VERSION;
  readonly isProductionActivated: false;
  readonly isPermanentPolicySelected: false;
  readonly isPersisted: false;
  readonly isAuthoritativeStockBalance: false;
  readonly isAuthoritativeFinancialLedger: false;
  readonly isCogsOrMarginCalculation: false;
  readonly isFinancialPosting: false;
  readonly isZeroAssignedToUnvaluedStock: false;
  readonly isOpeningBalanceInvented: false;
  readonly physicalFefoEqualsFinancialFifo: false;
  readonly isTaxRecoverabilityInferred: false;
  readonly isFreeGoodsValued: false;
  readonly isBatchAuthority: false;
  readonly isWarehouseAuthority: false;
  readonly isTransferCustodyAuthority: false;
  readonly canMutateLedger: false;
  readonly canMutateCostLayers: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const INVENTORY_VALUATION_NON_CLAIMS: InventoryValuationNonClaims =
  Object.freeze({
    schemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
    isProductionActivated: false,
    isPermanentPolicySelected: false,
    isPersisted: false,
    isAuthoritativeStockBalance: false,
    isAuthoritativeFinancialLedger: false,
    isCogsOrMarginCalculation: false,
    isFinancialPosting: false,
    isZeroAssignedToUnvaluedStock: false,
    isOpeningBalanceInvented: false,
    physicalFefoEqualsFinancialFifo: false,
    isTaxRecoverabilityInferred: false,
    isFreeGoodsValued: false,
    isBatchAuthority: false,
    isWarehouseAuthority: false,
    isTransferCustodyAuthority: false,
    canMutateLedger: false,
    canMutateCostLayers: false,
    warehousePostingEnabled: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

// ---------------------------------------------------------------------------
// Enums & Finding Codes
// ---------------------------------------------------------------------------

export enum ValuationMovementKind {
  OpeningBalance = 'OPENING_BALANCE',
  PurchaseReceipt = 'PURCHASE_RECEIPT',
  Issue = 'ISSUE',
  ReturnIn = 'RETURN_IN',
  TransferOut = 'TRANSFER_OUT',
  TransferIn = 'TRANSFER_IN',
  DamageLoss = 'DAMAGE_LOSS',
  CountAdjustIn = 'COUNT_ADJUST_IN',
  CountAdjustOut = 'COUNT_ADJUST_OUT',
}

export enum ValuationLineStatus {
  Valued = 'VALUED',
  PartiallyValued = 'PARTIALLY_VALUED',
  Unvalued = 'UNVALUED',
}

export enum ValuationCoverageStatus {
  Full = 'FULL',
  Partial = 'PARTIAL',
  None = 'NONE',
}

export type ValuationFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export enum InventoryValuationFindingCode {
  MalformedInput = 'VALUATION_MALFORMED_INPUT',
  UnsafeObjectStructure = 'VALUATION_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'VALUATION_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'VALUATION_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'VALUATION_COLLECTION_LIMIT_EXCEEDED',
  ActivationForbidden = 'VALUATION_ACTIVATION_FORBIDDEN',
  MissingPolicy = 'VALUATION_MISSING_POLICY',
  InvalidPolicy = 'VALUATION_INVALID_POLICY',
  SchemaVersionMismatch = 'VALUATION_SCHEMA_VERSION_MISMATCH',
  MethodContractVersionMismatch = 'VALUATION_METHOD_CONTRACT_VERSION_MISMATCH',
  UnsupportedMethod = 'VALUATION_UNSUPPORTED_METHOD',
  FefoNotACostingMethod = 'VALUATION_FEFO_NOT_A_COSTING_METHOD',
  AllocationNotACostingMethod = 'VALUATION_ALLOCATION_NOT_A_COSTING_METHOD',
  FefoConflationForbidden = 'VALUATION_FEFO_CONFLATION_FORBIDDEN',
  FefoDivergenceAdvisory = 'VALUATION_FEFO_DIVERGENCE_ADVISORY',
  ConflictingConfiguration = 'VALUATION_CONFLICTING_CONFIGURATION',
  MissingPrecisionPolicy = 'VALUATION_MISSING_PRECISION_POLICY',
  InvalidRoundingPolicy = 'VALUATION_INVALID_ROUNDING_POLICY',
  MissingResidualPolicy = 'VALUATION_MISSING_RESIDUAL_POLICY',
  RoundingRemainderRejected = 'VALUATION_ROUNDING_REMAINDER_REJECTED',
  FreeGoodsPolicyBlocked = 'VALUATION_FREE_GOODS_POLICY_BLOCKED',
  TaxInferenceForbidden = 'VALUATION_TAX_INFERENCE_FORBIDDEN',
  MissingTenantContext = 'VALUATION_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'VALUATION_UNTRUSTED_TENANT_CONTEXT',
  CrossTenantContext = 'VALUATION_CROSS_TENANT_CONTEXT',
  UnverifiableWarehouseAccess = 'VALUATION_UNVERIFIABLE_WAREHOUSE_ACCESS',
  UnauthorizedWarehouseAccess = 'VALUATION_UNAUTHORIZED_WAREHOUSE_ACCESS',
  InvalidTimestamp = 'VALUATION_INVALID_TIMESTAMP',
  InvalidIdentifier = 'VALUATION_INVALID_IDENTIFIER',
  DuplicateIdentifier = 'VALUATION_DUPLICATE_IDENTIFIER',
  CurrencyMismatch = 'VALUATION_CURRENCY_MISMATCH',
  UnitMismatch = 'VALUATION_UNIT_MISMATCH',
  InvalidQuantity = 'VALUATION_INVALID_QUANTITY',
  InvalidMonetaryAmount = 'VALUATION_INVALID_MONETARY_AMOUNT',
  OverflowDetected = 'VALUATION_OVERFLOW_DETECTED',
  ComponentSumMismatch = 'VALUATION_COMPONENT_SUM_MISMATCH',
  DuplicateLedgerSequence = 'VALUATION_DUPLICATE_LEDGER_SEQUENCE',
  MissingLedgerSequence = 'VALUATION_MISSING_LEDGER_SEQUENCE',
  MissingOpeningBalance = 'VALUATION_MISSING_OPENING_BALANCE',
  InsufficientHistoricalEvidence = 'VALUATION_INSUFFICIENT_HISTORICAL_EVIDENCE',
  MissingCostEvidence = 'VALUATION_MISSING_COST_EVIDENCE',
  StaleCostEvidence = 'VALUATION_STALE_COST_EVIDENCE',
  UnverifiedCostEvidence = 'VALUATION_UNVERIFIED_COST_EVIDENCE',
  ConflictingCostEvidence = 'VALUATION_CONFLICTING_COST_EVIDENCE',
  MissingBatchIdentity = 'VALUATION_MISSING_BATCH_IDENTITY',
  NegativeRunningQuantity = 'VALUATION_NEGATIVE_RUNNING_QUANTITY',
  NegativeRunningValue = 'VALUATION_NEGATIVE_RUNNING_VALUE',
  TransferContinuityMismatch = 'VALUATION_TRANSFER_CONTINUITY_MISMATCH',
  UpstreamReconciliationMismatch = 'VALUATION_UPSTREAM_RECONCILIATION_MISMATCH',
  UnvaluedPhysicalStock = 'VALUATION_UNVALUED_PHYSICAL_STOCK',
  PartiallyValuedPool = 'VALUATION_PARTIALLY_VALUED_POOL',
  PrecisionDriftAbsorbed = 'VALUATION_PRECISION_DRIFT_ABSORBED',
  EmptySnapshot = 'VALUATION_EMPTY_SNAPSHOT',
  IncompleteDamageLossProvenance = 'VALUATION_INCOMPLETE_DAMAGE_LOSS_PROVENANCE',
  IncompleteReturnProvenance = 'VALUATION_INCOMPLETE_RETURN_PROVENANCE',
}

export interface InventoryValuationFinding {
  readonly code: InventoryValuationFindingCode;
  readonly severity: ValuationFindingSeverity;
  readonly field: string;
  readonly recordId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// Input Contracts (Caller-Supplied Snapshots Only)
// ---------------------------------------------------------------------------

export interface ValuationComponentInput {
  readonly componentRefId: string;
  readonly category: CostLayerCostComponentCategory;
  readonly amountPaisaInteger: string;
  readonly currency: string;
  readonly sourceRefId: string;
}

export interface RawOpeningBalanceConfirmation {
  readonly openingId: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly status: 'CONFIRMED_ZERO' | 'PRESENT' | 'UNKNOWN';
  readonly quantityScaled: string | null;
  readonly extendedCostPaisaInteger: string | null;
  readonly currency: string;
  readonly ledgerSequence: number | null;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly components?: readonly ValuationComponentInput[] | null;
}

export interface RawValuationMovementEvent {
  readonly eventId: string;
  readonly kind: ValuationMovementKind | string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly quantityScaled: string;
  readonly extendedCostPaisaInteger: string | null;
  readonly currency: string;
  readonly ledgerSequence: number | null;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly components?: readonly ValuationComponentInput[] | null;
  readonly originalReceiptRefId?: string | null;
  readonly transferContinuityId?: string | null;
  readonly isFreeGoodsScheme?: boolean;
  readonly taxRecoverabilityStatus?: TaxRecoverabilityStatus | string | null;
  readonly isConfirmedLoss?: boolean;
  readonly isConflictingEvidence?: boolean;
  readonly physicalFefoOrderRank?: number | null;
}

export interface RawPhysicalSnapshotLine {
  readonly lineId: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly physicalQuantityScaled: string;
  readonly condition: EvidenceCondition;
  readonly sourceRefId: string;
  readonly physicalFefoOrderRank?: number | null;
}

export interface InventoryValuationPolicyEnvelope {
  readonly policy: CostingPolicyConfig;
  /** Must strictly remain `false` in P3.9.8 (no permanent policy activation). */
  readonly isActivated: false;
}

export interface InventoryValuationRequest {
  readonly snapshotId: string;
  readonly policyEnvelope: InventoryValuationPolicyEnvelope;
  readonly openingBalances: readonly RawOpeningBalanceConfirmation[];
  readonly movements: readonly RawValuationMovementEvent[];
  readonly physicalSnapshotLines?: readonly RawPhysicalSnapshotLine[] | null;
  /** Optional read-only upstream snapshot cross-checks (never mutated). */
  readonly costEvidenceSnapshot?: NormalizedCostEvidenceSnapshot | null;
  readonly costEvidenceQuality?: CostEvidenceQualitySummary | null;
  readonly landedCostAllocation?: LandedCostAllocationOutput | null;
  readonly costLayerHistory?: CostLayerHistorySnapshotOutput | null;
  readonly batchCostTraceability?: BatchCostTraceabilityOutput | null;
  readonly transferVanCostContinuity?: TransferVanCostContinuityOutput | null;
}

export interface InventoryValuationOptions {
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly referenceTime: string;
  readonly maxAgeMs: number;
  readonly allowLegacyUnassignedAccess?: boolean;
}

// ---------------------------------------------------------------------------
// Output Contracts (Immutable, JSON-Safe, Exact BigInt)
// ---------------------------------------------------------------------------

export interface ExactRationalUnitCost {
  readonly numeratorPaisaTimesQtyScale: string;
  readonly denominatorQtyScaled: string;
  readonly reducedNumerator: string;
  readonly reducedDenominator: string;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
}

export interface CostComponentTotals {
  readonly source_purchase: NormalizedPaisaAmount;
  readonly freight_handling: NormalizedPaisaAmount;
  readonly trade_discount_rebate: NormalizedPaisaAmount;
  readonly non_recoverable_tax: NormalizedPaisaAmount;
  readonly total: NormalizedPaisaAmount;
  readonly sumMatchesTotal: boolean;
}

export interface PoolValuationLayerSnapshot {
  readonly layerEventId: string;
  readonly ledgerSequence: number | null;
  readonly effectiveAt: NormalizedTimestamp;
  readonly batchId: BatchId | null;
  readonly sourceRefId: string;
  readonly remainingQuantity: NormalizedEvidenceQuantity;
  readonly remainingValue: NormalizedPaisaAmount;
  readonly unitCostRational: ExactRationalUnitCost | null;
  readonly physicalFefoOrderRank: number | null;
}

export interface InventoryPoolValuation {
  readonly poolKey: string;
  readonly method: CostingMethodId;
  readonly granularity: CostPoolGranularity;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId | null;
  readonly batchId: BatchId | null;
  readonly status: ValuationLineStatus;
  readonly openingQuantity: NormalizedEvidenceQuantity;
  readonly openingValue: NormalizedPaisaAmount;
  readonly totalInflowQuantity: NormalizedEvidenceQuantity;
  readonly totalInflowValue: NormalizedPaisaAmount;
  readonly totalOutflowQuantity: NormalizedEvidenceQuantity;
  readonly totalOutflowValue: NormalizedPaisaAmount;
  readonly endingValuedQuantity: NormalizedEvidenceQuantity;
  readonly endingValuedValue: NormalizedPaisaAmount;
  readonly physicalQuantity: NormalizedEvidenceQuantity | null;
  readonly unvaluedQuantity: NormalizedEvidenceQuantity;
  readonly excessValuedOverPhysicalQuantity: NormalizedEvidenceQuantity;
  readonly unitCostRational: ExactRationalUnitCost | null;
  readonly componentTotals: CostComponentTotals;
  readonly openFifoLayers: readonly PoolValuationLayerSnapshot[];
  readonly precisionDriftAbsorbedPaisa: NormalizedPaisaAmount;
  readonly fefoDivergenceObserved: boolean;
  readonly quantityReconciles: boolean;
  readonly valueReconciles: boolean;
  readonly hasSufficientHistory: boolean;
}

export interface ProductValuationRollup {
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly status: ValuationLineStatus;
  readonly poolCount: number;
  readonly valuedQuantity: NormalizedEvidenceQuantity;
  readonly unvaluedQuantity: NormalizedEvidenceQuantity;
  readonly valuedAmount: NormalizedPaisaAmount;
  readonly componentTotals: CostComponentTotals;
  readonly unitCostRational: ExactRationalUnitCost | null;
}

export interface WarehouseValuationRollup {
  readonly warehouseId: WarehouseId | null;
  readonly attributionLabel: string;
  readonly status: ValuationLineStatus;
  readonly poolCount: number;
  readonly valuedQuantity: NormalizedEvidenceQuantity;
  readonly unvaluedQuantity: NormalizedEvidenceQuantity;
  readonly valuedAmount: NormalizedPaisaAmount;
  readonly componentTotals: CostComponentTotals;
}

export interface BatchValuationRollup {
  readonly batchId: BatchId | null;
  readonly batchLabel: string;
  readonly attributionBasis:
    | 'BATCH_SPECIFIC_COST_POOL'
    | 'METHOD_POOLED_NOT_BATCH_SPECIFIC'
    | 'UNMATCHED_PHYSICAL_UNVALUED';
  readonly status: ValuationLineStatus;
  readonly valuedQuantity: NormalizedEvidenceQuantity;
  readonly unvaluedQuantity: NormalizedEvidenceQuantity;
  readonly valuedAmount: NormalizedPaisaAmount | null;
  readonly componentTotals: CostComponentTotals | null;
}

export interface InventoryValuationReconciliationSummary {
  readonly method: CostingMethodId;
  readonly methodContractVersion: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly granularity: CostPoolGranularity;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
  readonly poolCount: number;
  readonly valuedPoolCount: number;
  readonly partiallyValuedPoolCount: number;
  readonly unvaluedPoolCount: number;
  readonly coverageStatus: ValuationCoverageStatus;
  /** Exact integer basis points (0..10000) computed via BigInt floor division. */
  readonly coverageBasisPoints: string;
  readonly totalOpeningQuantity: NormalizedEvidenceQuantity;
  readonly totalOpeningValue: NormalizedPaisaAmount;
  readonly totalInflowQuantity: NormalizedEvidenceQuantity;
  readonly totalInflowValue: NormalizedPaisaAmount;
  readonly totalOutflowQuantity: NormalizedEvidenceQuantity;
  readonly totalOutflowValue: NormalizedPaisaAmount;
  readonly totalValuedQuantity: NormalizedEvidenceQuantity;
  readonly totalValuedValue: NormalizedPaisaAmount;
  readonly totalUnvaluedQuantity: NormalizedEvidenceQuantity;
  readonly totalPhysicalQuantity: NormalizedEvidenceQuantity | null;
  readonly totalComponentBreakdown: CostComponentTotals;
  readonly totalPrecisionDriftAbsorbed: NormalizedPaisaAmount;
  readonly allPoolsReconcileQuantity: boolean;
  readonly allPoolsReconcileValue: boolean;
  readonly allComponentSumsMatch: boolean;
  readonly fefoDivergenceCount: number;
  readonly zeroCostAssignedToUnvaluedStock: false;
  readonly cogsComputed: false;
  readonly grossMarginComputed: false;
}

export interface InventoryValuationOutput {
  readonly schemaVersion: typeof INVENTORY_VALUATION_SCHEMA_VERSION;
  readonly snapshotId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly currency: SupportedCostCurrency;
  readonly evaluatedAt: NormalizedTimestamp;
  readonly method: CostingMethodId;
  readonly methodContractVersion: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly poolGranularity: CostPoolGranularity;
  readonly unitCostPrecisionStrategy: UnitCostPrecisionStrategy;
  readonly explicitUnitCostDecimalPlaces: number | null;
  readonly explicitRoundingMode: RoundingMode | null;
  readonly residualPolicy: ResidualDistributionPolicy;
  readonly poolValuations: readonly InventoryPoolValuation[];
  readonly productRollups: readonly ProductValuationRollup[];
  readonly warehouseRollups: readonly WarehouseValuationRollup[];
  readonly batchRollups: readonly BatchValuationRollup[];
  readonly reconciliation: InventoryValuationReconciliationSummary;
  readonly unresolvedOwnerDecisions: readonly UnresolvedOwnerDecision[];
  readonly nonClaims: InventoryValuationNonClaims;
}

export interface InventoryValuationResult {
  readonly ok: boolean;
  readonly valuation: InventoryValuationOutput | null;
  readonly findings: readonly InventoryValuationFinding[];
  readonly truncatedFindingCount: number;
  readonly nonClaims: InventoryValuationNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Canonical UTF-16, Hardened Objects)
// ---------------------------------------------------------------------------

interface ComponentMap {
  source_purchase: bigint;
  freight_handling: bigint;
  trade_discount_rebate: bigint;
  non_recoverable_tax: bigint;
}

function emptyComponentMap(): ComponentMap {
  return {
    source_purchase: 0n,
    freight_handling: 0n,
    trade_discount_rebate: 0n,
    non_recoverable_tax: 0n,
  };
}

function cloneComponentMap(src: ComponentMap): ComponentMap {
  return {
    source_purchase: src.source_purchase,
    freight_handling: src.freight_handling,
    trade_discount_rebate: src.trade_discount_rebate,
    non_recoverable_tax: src.non_recoverable_tax,
  };
}

function sumComponentMap(c: ComponentMap): bigint {
  return (
    c.source_purchase +
    c.freight_handling +
    c.trade_discount_rebate +
    c.non_recoverable_tax
  );
}

function addComponentMapInto(target: ComponentMap, delta: ComponentMap): void {
  target.source_purchase += delta.source_purchase;
  target.freight_handling += delta.freight_handling;
  target.trade_discount_rebate += delta.trade_discount_rebate;
  target.non_recoverable_tax += delta.non_recoverable_tax;
}

function subtractComponentMapInto(target: ComponentMap, delta: ComponentMap): void {
  target.source_purchase -= delta.source_purchase;
  target.freight_handling -= delta.freight_handling;
  target.trade_discount_rebate -= delta.trade_discount_rebate;
  target.non_recoverable_tax -= delta.non_recoverable_tax;
}

function compareUtf16(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function absBigInt(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = absBigInt(a);
  let y = absBigInt(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function pow10BigInt(exp: number): bigint {
  let out = 1n;
  for (let i = 0; i < exp; i++) {
    out *= 10n;
  }
  return out;
}

function divideBigIntWithRounding(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode,
): bigint {
  if (denominator <= 0n) {
    throw new RangeError('Denominator must be strictly positive.');
  }
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n) {
    return quotient;
  }
  if (mode === RoundingMode.Trunc) {
    return quotient;
  }
  if (mode === RoundingMode.Floor) {
    return numerator < 0n ? quotient - 1n : quotient;
  }
  // HALF_UP (ties away from zero, matching src/shared/money.ts)
  const absRem = absBigInt(remainder);
  if (absRem * 2n >= denominator) {
    return numerator < 0n ? quotient - 1n : quotient + 1n;
  }
  return quotient;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

function makeNormalizedPaisa(value: bigint): NormalizedPaisaAmount {
  const branded = asPaisa(value);
  return Object.freeze({
    paisaInteger: serializePaisa(branded),
    scale: PAISA_PER_UNIT,
    decimals: MONEY_DECIMALS,
    currency: SUPPORTED_COST_CURRENCY,
    majorDecimalString: paisaToDecimalString(branded),
    isNegative: value < 0n,
    isExplicitZero: value === 0n,
  });
}

function formatScaledQuantityDecimal(scaled: bigint): string {
  const neg = scaled < 0n;
  const abs = absBigInt(scaled);
  const whole = abs / QUANTITY_SCALE_BIGINT;
  const frac = (abs % QUANTITY_SCALE_BIGINT).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

function makeNormalizedQuantity(scaled: bigint): NormalizedEvidenceQuantity {
  return Object.freeze({
    scaledInteger: scaled.toString(),
    scale: QUANTITY_SCALE,
    decimalString: formatScaledQuantityDecimal(scaled),
    isExplicitZero: scaled === 0n,
  });
}

function makeComponentTotals(c: ComponentMap): CostComponentTotals {
  const total = sumComponentMap(c);
  return Object.freeze({
    source_purchase: makeNormalizedPaisa(c.source_purchase),
    freight_handling: makeNormalizedPaisa(c.freight_handling),
    trade_discount_rebate: makeNormalizedPaisa(c.trade_discount_rebate),
    non_recoverable_tax: makeNormalizedPaisa(c.non_recoverable_tax),
    total: makeNormalizedPaisa(total),
    sumMatchesTotal: sumComponentMap(c) === total,
  });
}

function makeExactRationalUnitCost(
  totalValuePaisa: bigint,
  qtyScaled: bigint,
): ExactRationalUnitCost | null {
  if (qtyScaled <= 0n) {
    return null;
  }
  const num = totalValuePaisa * QUANTITY_SCALE_BIGINT;
  const den = qtyScaled;
  const g = gcdBigInt(num, den);
  return Object.freeze({
    numeratorPaisaTimesQtyScale: num.toString(),
    denominatorQtyScaled: den.toString(),
    reducedNumerator: (num / g).toString(),
    reducedDenominator: (den / g).toString(),
    currency: SUPPORTED_COST_CURRENCY,
    quantityScale: QUANTITY_SCALE,
  });
}

class FindingCollector {
  private readonly items: InventoryValuationFinding[] = [];
  private truncated = 0;

  add(
    code: InventoryValuationFindingCode,
    severity: ValuationFindingSeverity,
    field: string,
    recordId: string | null,
    explanation: string,
  ): void {
    if (this.items.length < MAX_COST_EVIDENCE_FINDINGS) {
      this.items.push(
        Object.freeze({ code, severity, field, recordId, explanation }),
      );
    } else {
      this.truncated += 1;
    }
  }

  hasFatal(): boolean {
    return this.items.some(
      (f) => f.severity === 'critical' || f.severity === 'error',
    );
  }

  hasCritical(): boolean {
    return this.items.some((f) => f.severity === 'critical');
  }

  toResult(): {
    findings: readonly InventoryValuationFinding[];
    truncatedFindingCount: number;
  } {
    const sorted = [...this.items].sort((a, b) => {
      const c1 = compareUtf16(a.code, b.code);
      if (c1 !== 0) return c1;
      const c2 = compareUtf16(a.field, b.field);
      if (c2 !== 0) return c2;
      const c3 = compareUtf16(a.recordId ?? '', b.recordId ?? '');
      if (c3 !== 0) return c3;
      return compareUtf16(a.explanation, b.explanation);
    });
    return {
      findings: Object.freeze(sorted),
      truncatedFindingCount: this.truncated,
    };
  }
}

function failResult(
  collector: FindingCollector,
): InventoryValuationResult {
  const { findings, truncatedFindingCount } = collector.toResult();
  return deepFreeze({
    ok: false,
    valuation: null,
    findings,
    truncatedFindingCount,
    nonClaims: INVENTORY_VALUATION_NON_CLAIMS,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function inspectObjectGraph(
  root: unknown,
  collector: FindingCollector,
): boolean {
  const seen = new WeakSet<object>();
  let nodeCount = 0;

  const visit = (value: unknown, depth: number, path: string): boolean => {
    nodeCount += 1;
    if (nodeCount > MAX_COST_EVIDENCE_TOTAL_NODES) {
      collector.add(
        InventoryValuationFindingCode.StructureLimitExceeded,
        'critical',
        path,
        null,
        `Input exceeds maximum node budget (${MAX_COST_EVIDENCE_TOTAL_NODES}).`,
      );
      return false;
    }
    if (depth > MAX_COST_EVIDENCE_NESTING_DEPTH) {
      collector.add(
        InventoryValuationFindingCode.StructureLimitExceeded,
        'critical',
        path,
        null,
        `Input exceeds maximum nesting depth (${MAX_COST_EVIDENCE_NESTING_DEPTH}).`,
      );
      return false;
    }
    if (value === null || value === undefined) {
      return true;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        collector.add(
          InventoryValuationFindingCode.MalformedInput,
          'critical',
          path,
          null,
          'Non-finite number (NaN/Infinity) is forbidden.',
        );
        return false;
      }
      return true;
    }
    if (
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      return true;
    }
    if (typeof value !== 'object') {
      collector.add(
        InventoryValuationFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        null,
        `Unsupported value type "${typeof value}" in valuation input.`,
      );
      return false;
    }
    if (seen.has(value)) {
      collector.add(
        InventoryValuationFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        null,
        'Circular reference detected in valuation input.',
      );
      return false;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      if (value.length > MAX_COST_EVIDENCE_COLLECTION_SIZE) {
        collector.add(
          InventoryValuationFindingCode.CollectionLimitExceeded,
          'critical',
          path,
          null,
          `Array length ${value.length} exceeds limit ${MAX_COST_EVIDENCE_COLLECTION_SIZE}.`,
        );
        return false;
      }
      for (let i = 0; i < value.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(value, String(i));
        if (desc && (desc.get || desc.set)) {
          collector.add(
            InventoryValuationFindingCode.UnsafeObjectStructure,
            'critical',
            `${path}[${i}]`,
            null,
            'Accessor properties (getters/setters) are forbidden.',
          );
          return false;
        }
        if (!visit(value[i], depth + 1, `${path}[${i}]`)) {
          return false;
        }
      }
      return true;
    }

    if (!isPlainObject(value)) {
      collector.add(
        InventoryValuationFindingCode.UnsafeObjectStructure,
        'critical',
        path,
        null,
        'Non-plain class instance or exotic object is forbidden.',
      );
      return false;
    }

    const keys = Object.getOwnPropertyNames(value);
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        collector.add(
          InventoryValuationFindingCode.PrototypePollutionKey,
          'critical',
          `${path}.${key}`,
          null,
          `Forbidden prototype-pollution key "${key}" detected.`,
        );
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get || desc.set)) {
        collector.add(
          InventoryValuationFindingCode.UnsafeObjectStructure,
          'critical',
          `${path}.${key}`,
          null,
          'Accessor properties (getters/setters) are forbidden.',
        );
        return false;
      }
      if (!visit(value[key], depth + 1, `${path}.${key}`)) {
        return false;
      }
    }
    return true;
  };

  return visit(root, 0, '$');
}

function validateSafeId(
  raw: unknown,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): string | null {
  if (typeof raw !== 'string') {
    collector.add(
      InventoryValuationFindingCode.InvalidIdentifier,
      'critical',
      field,
      recordId,
      `Expected string identifier for ${field}.`,
    );
    return null;
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_COST_TEXT_FIELD_LENGTH ||
    trimmed !== raw ||
    !SAFE_ID_PATTERN.test(trimmed)
  ) {
    collector.add(
      InventoryValuationFindingCode.InvalidIdentifier,
      'critical',
      field,
      recordId,
      `Invalid identifier format for ${field}: "${raw}".`,
    );
    return null;
  }
  return trimmed;
}

function parseStrictScaledQuantity(
  raw: unknown,
  allowZero: boolean,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): bigint | null {
  if (typeof raw !== 'string' || !STRICT_POSITIVE_OR_ZERO_INT_PATTERN.test(raw)) {
    collector.add(
      InventoryValuationFindingCode.InvalidQuantity,
      'critical',
      field,
      recordId,
      `Expected non-negative integer scaled quantity string (scale=${QUANTITY_SCALE}).`,
    );
    return null;
  }
  const val = BigInt(raw);
  if (!allowZero && val === 0n) {
    collector.add(
      InventoryValuationFindingCode.InvalidQuantity,
      'critical',
      field,
      recordId,
      'Quantity must be strictly positive.',
    );
    return null;
  }
  if (val > MAX_QUANTITY_SCALED) {
    collector.add(
      InventoryValuationFindingCode.OverflowDetected,
      'critical',
      field,
      recordId,
      `Scaled quantity exceeds maximum safe bound (${MAX_QUANTITY_SCALED.toString()}).`,
    );
    return null;
  }
  return val;
}

function parseStrictPaisaInteger(
  raw: unknown,
  allowNegative: boolean,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): bigint | null {
  if (typeof raw !== 'string' || !STRICT_INTEGER_PATTERN.test(raw)) {
    collector.add(
      InventoryValuationFindingCode.InvalidMonetaryAmount,
      'critical',
      field,
      recordId,
      'Expected exact integer paisa string.',
    );
    return null;
  }
  const val = BigInt(raw);
  if (!allowNegative && val < 0n) {
    collector.add(
      InventoryValuationFindingCode.InvalidMonetaryAmount,
      'critical',
      field,
      recordId,
      'Monetary amount must not be negative here.',
    );
    return null;
  }
  if (absBigInt(val) > MAX_COST_PAISA) {
    collector.add(
      InventoryValuationFindingCode.OverflowDetected,
      'critical',
      field,
      recordId,
      `Monetary amount exceeds maximum safe bound (${MAX_COST_PAISA.toString()}).`,
    );
    return null;
  }
  return val;
}

function checkBoundedPaisa(
  val: bigint,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): boolean {
  if (absBigInt(val) > MAX_COST_PAISA) {
    collector.add(
      InventoryValuationFindingCode.OverflowDetected,
      'critical',
      field,
      recordId,
      `Intermediate monetary value exceeds maximum safe bound (${MAX_COST_PAISA.toString()}).`,
    );
    return false;
  }
  return true;
}

function validateAndParseComponents(
  rawComponents: unknown,
  expectedTotalPaisa: bigint,
  field: string,
  recordId: string | null,
  policy: CostingPolicyConfig,
  collector: FindingCollector,
): ComponentMap | null {
  if (rawComponents === undefined || rawComponents === null) {
    return {
      source_purchase: expectedTotalPaisa,
      freight_handling: 0n,
      trade_discount_rebate: 0n,
      non_recoverable_tax: 0n,
    };
  }
  if (!Array.isArray(rawComponents)) {
    collector.add(
      InventoryValuationFindingCode.MalformedInput,
      'critical',
      field,
      recordId,
      'Components must be an array when supplied.',
    );
    return null;
  }
  if (rawComponents.length > MAX_COST_EVIDENCE_COLLECTION_SIZE) {
    collector.add(
      InventoryValuationFindingCode.CollectionLimitExceeded,
      'critical',
      field,
      recordId,
      'Components array exceeds collection size limit.',
    );
    return null;
  }

  const seenRefs = new Set<string>();
  const map = emptyComponentMap();
  for (let i = 0; i < rawComponents.length; i++) {
    const item = rawComponents[i];
    const itemField = `${field}[${i}]`;
    if (!isPlainObject(item)) {
      collector.add(
        InventoryValuationFindingCode.MalformedInput,
        'critical',
        itemField,
        recordId,
        'Each cost component entry must be a plain object.',
      );
      return null;
    }
    const refId = validateSafeId(
      item.componentRefId,
      `${itemField}.componentRefId`,
      recordId,
      collector,
    );
    const sourceRefId = validateSafeId(
      item.sourceRefId,
      `${itemField}.sourceRefId`,
      recordId,
      collector,
    );
    if (!refId || !sourceRefId) {
      return null;
    }
    if (seenRefs.has(refId)) {
      collector.add(
        InventoryValuationFindingCode.DuplicateIdentifier,
        'critical',
        `${itemField}.componentRefId`,
        recordId,
        `Duplicate componentRefId "${refId}".`,
      );
      return null;
    }
    seenRefs.add(refId);

    if (item.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        InventoryValuationFindingCode.CurrencyMismatch,
        'critical',
        `${itemField}.currency`,
        recordId,
        `Expected currency ${SUPPORTED_COST_CURRENCY}, received "${String(item.currency)}".`,
      );
      return null;
    }

    if (
      typeof item.category !== 'string' ||
      !COST_COMPONENT_CATEGORY_SET.has(item.category)
    ) {
      collector.add(
        InventoryValuationFindingCode.MalformedInput,
        'critical',
        `${itemField}.category`,
        recordId,
        `Unsupported cost component category "${String(item.category)}".`,
      );
      return null;
    }
    const category = item.category as CostLayerCostComponentCategory;

    if (
      category === 'non_recoverable_tax' &&
      policy.taxCapitalizationPolicy !== 'EXCLUDE_UNLESS_EXPLICITLY_NON_RECOVERABLE'
    ) {
      collector.add(
        InventoryValuationFindingCode.TaxInferenceForbidden,
        'critical',
        itemField,
        recordId,
        'Tax component capitalization is forbidden when policy does not explicitly allow verified NON_RECOVERABLE tax.',
      );
      return null;
    }

    const allowNeg = category === 'trade_discount_rebate';
    const amount = parseStrictPaisaInteger(
      item.amountPaisaInteger,
      allowNeg,
      `${itemField}.amountPaisaInteger`,
      recordId,
      collector,
    );
    if (amount === null) {
      return null;
    }
    map[category] += amount;
    if (!checkBoundedPaisa(map[category], itemField, recordId, collector)) {
      return null;
    }
  }

  const sum = sumComponentMap(map);
  if (sum !== expectedTotalPaisa) {
    collector.add(
      InventoryValuationFindingCode.ComponentSumMismatch,
      'critical',
      field,
      recordId,
      `Component sum (${sum.toString()}) does not equal extended cost (${expectedTotalPaisa.toString()}).`,
    );
    return null;
  }
  return map;
}

/**
 * Proportionally allocate a consumed monetary total across component balances
 * while strictly conserving sum(consumedComponents) === consumeAmountPaisa and
 * never allowing a component to drift below its exact remaining balance.
 */
function consumeComponentsProportionally(
  available: ComponentMap,
  availableTotal: bigint,
  consumeTotal: bigint,
  isExhausting: boolean,
  roundingMode: RoundingMode | null,
  residualPolicy: ResidualDistributionPolicy,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): ComponentMap | null {
  if (isExhausting || availableTotal === consumeTotal) {
    return cloneComponentMap(available);
  }
  if (availableTotal === 0n) {
    if (consumeTotal === 0n) {
      return emptyComponentMap();
    }
    collector.add(
      InventoryValuationFindingCode.NegativeRunningValue,
      'critical',
      field,
      recordId,
      'Cannot consume non-zero value from a zero-value component map.',
    );
    return null;
  }

  const activeCategories = COST_COMPONENT_CATEGORIES.filter(
    (cat) => available[cat] !== 0n,
  );
  if (activeCategories.length === 1) {
    const out = emptyComponentMap();
    out[activeCategories[0]] = consumeTotal;
    return out;
  }

  const out = emptyComponentMap();
  const shares: { category: CostLayerCostComponentCategory; base: bigint; remainder: bigint; weightAbs: bigint }[] = [];
  let sumBase = 0n;
  let anyNonZeroRemainder = false;

  for (const cat of activeCategories) {
    const compVal = available[cat];
    const num = compVal * consumeTotal;
    const base = num / availableTotal;
    const rem = num % availableTotal;
    if (rem !== 0n) {
      anyNonZeroRemainder = true;
    }
    out[cat] = base;
    sumBase += base;
    shares.push({
      category: cat,
      base,
      remainder: absBigInt(rem),
      weightAbs: absBigInt(compVal),
    });
  }

  let leftover = consumeTotal - sumBase;
  if (leftover !== 0n || (anyNonZeroRemainder && residualPolicy === ResidualDistributionPolicy.ExactOnlyNoRounding)) {
    if (residualPolicy === ResidualDistributionPolicy.ExactOnlyNoRounding) {
      collector.add(
        InventoryValuationFindingCode.RoundingRemainderRejected,
        'error',
        field,
        recordId,
        'Component proportional split leaves a non-zero remainder under EXACT_ONLY_NO_ROUNDING.',
      );
      return null;
    }
  }

  if (leftover !== 0n) {
    const step = leftover > 0n ? 1n : -1n;
    const sortedCanonical = [...shares].sort((a, b) =>
      compareUtf16(a.category, b.category),
    );
    let ordered: typeof shares;
    if (residualPolicy === ResidualDistributionPolicy.LargestRemainderCanonicalLineId) {
      ordered = [...shares].sort((a, b) => {
        if (b.remainder !== a.remainder) {
          return b.remainder > a.remainder ? 1 : -1;
        }
        return compareUtf16(a.category, b.category);
      });
    } else if (
      residualPolicy === ResidualDistributionPolicy.RemainderToLargestWeightLineId
    ) {
      ordered = [...shares].sort((a, b) => {
        if (b.weightAbs !== a.weightAbs) {
          return b.weightAbs > a.weightAbs ? 1 : -1;
        }
        return compareUtf16(a.category, b.category);
      });
    } else if (
      residualPolicy === ResidualDistributionPolicy.RemainderToFirstCanonicalLineId
    ) {
      ordered = sortedCanonical;
    } else {
      ordered = [...sortedCanonical].reverse();
    }

    let idx = 0;
    const useOneSlot =
      residualPolicy !== ResidualDistributionPolicy.LargestRemainderCanonicalLineId;
    while (leftover !== 0n) {
      const target = ordered[useOneSlot ? 0 : idx % ordered.length];
      out[target.category] += step;
      leftover -= step;
      idx += 1;
    }
  }

  // Silence unused-parameter lint without altering explicit rounding signature.
  void roundingMode;
  return out;
}

// ---------------------------------------------------------------------------
// Policy & Security Validation
// ---------------------------------------------------------------------------

const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set([
  RoundingMode.HalfUp,
  RoundingMode.Floor,
  RoundingMode.Trunc,
]);

const VALID_RESIDUAL_POLICIES: ReadonlySet<string> = new Set([
  ResidualDistributionPolicy.ExactOnlyNoRounding,
  ResidualDistributionPolicy.LargestRemainderCanonicalLineId,
  ResidualDistributionPolicy.RemainderToLargestWeightLineId,
  ResidualDistributionPolicy.RemainderToFirstCanonicalLineId,
  ResidualDistributionPolicy.RemainderToLastCanonicalLineId,
]);

function validatePolicyEnvelope(
  envelope: unknown,
  tenantId: TenantId,
  collector: FindingCollector,
): CostingPolicyConfig | null {
  if (!isPlainObject(envelope)) {
    collector.add(
      InventoryValuationFindingCode.MissingPolicy,
      'critical',
      'policyEnvelope',
      null,
      'Explicit caller-supplied policyEnvelope is required.',
    );
    return null;
  }
  if (envelope.isActivated !== false) {
    collector.add(
      InventoryValuationFindingCode.ActivationForbidden,
      'critical',
      'policyEnvelope.isActivated',
      null,
      'Policy activation is forbidden in P3.9.8; isActivated must strictly be false.',
    );
    return null;
  }
  const rawPolicy = envelope.policy;
  if (!isPlainObject(rawPolicy)) {
    collector.add(
      InventoryValuationFindingCode.MissingPolicy,
      'critical',
      'policyEnvelope.policy',
      null,
      'Explicit CostingPolicyConfig is required.',
    );
    return null;
  }
  if (rawPolicy.schemaVersion !== COSTING_POLICY_SCHEMA_VERSION) {
    collector.add(
      InventoryValuationFindingCode.SchemaVersionMismatch,
      'critical',
      'policyEnvelope.policy.schemaVersion',
      null,
      `Expected policy schemaVersion "${COSTING_POLICY_SCHEMA_VERSION}".`,
    );
    return null;
  }

  const policyId = validateSafeId(
    rawPolicy.policyId,
    'policyEnvelope.policy.policyId',
    null,
    collector,
  );
  const policyVersion = validateSafeId(
    rawPolicy.policyVersion,
    'policyEnvelope.policy.policyVersion',
    null,
    collector,
  );
  const baseUnitId = validateSafeId(
    rawPolicy.baseUnitId,
    'policyEnvelope.policy.baseUnitId',
    null,
    collector,
  );
  if (!policyId || !policyVersion || !baseUnitId) {
    return null;
  }

  if (
    rawPolicy.tenantId !== undefined &&
    rawPolicy.tenantId !== null &&
    rawPolicy.tenantId !== tenantId
  ) {
    collector.add(
      InventoryValuationFindingCode.CrossTenantContext,
      'critical',
      'policyEnvelope.policy.tenantId',
      policyId,
      'Policy tenantId does not match verified auth_token TenantContext.',
    );
    return null;
  }

  if (rawPolicy.currency !== SUPPORTED_COST_CURRENCY) {
    collector.add(
      InventoryValuationFindingCode.CurrencyMismatch,
      'critical',
      'policyEnvelope.policy.currency',
      policyId,
      `Unsupported currency "${String(rawPolicy.currency)}"; only ${SUPPORTED_COST_CURRENCY} is supported.`,
    );
    return null;
  }

  const rawMethod = rawPolicy.method;
  if (typeof rawMethod !== 'string') {
    collector.add(
      InventoryValuationFindingCode.UnsupportedMethod,
      'critical',
      'policyEnvelope.policy.method',
      policyId,
      'Explicit costing method string is required.',
    );
    return null;
  }
  const upperMethod = rawMethod.toUpperCase();
  if (upperMethod === 'FEFO' || upperMethod.includes('FEFO')) {
    collector.add(
      InventoryValuationFindingCode.FefoNotACostingMethod,
      'critical',
      'policyEnvelope.policy.method',
      policyId,
      'Physical FEFO picking order is NOT a financial costing method.',
    );
    return null;
  }
  if (
    upperMethod === 'LANDED_COST_ALLOCATION' ||
    upperMethod.includes('ALLOCATION')
  ) {
    collector.add(
      InventoryValuationFindingCode.AllocationNotACostingMethod,
      'critical',
      'policyEnvelope.policy.method',
      policyId,
      'Landed-cost allocation (P3.9.3) is NOT a financial costing method.',
    );
    return null;
  }
  if (
    rawMethod !== CostingMethodId.FifoFinancial &&
    rawMethod !== CostingMethodId.MovingWeightedAverage &&
    rawMethod !== CostingMethodId.SpecificIdentificationBatch
  ) {
    collector.add(
      InventoryValuationFindingCode.UnsupportedMethod,
      'critical',
      'policyEnvelope.policy.method',
      policyId,
      `Unsupported costing method "${rawMethod}".`,
    );
    return null;
  }
  const method = rawMethod as CostingMethodId;

  const expectedContractVersion = METHOD_CONTRACT_VERSIONS[method];
  if (rawPolicy.methodContractVersion !== expectedContractVersion) {
    collector.add(
      InventoryValuationFindingCode.MethodContractVersionMismatch,
      'critical',
      'policyEnvelope.policy.methodContractVersion',
      policyId,
      `Expected methodContractVersion "${expectedContractVersion}" for ${method}.`,
    );
    return null;
  }

  // Physical FEFO separation check
  const fefoSep = rawPolicy.physicalFefoSeparation;
  if (
    !isPlainObject(fefoSep) ||
    fefoSep.physicalPickingAuthority !== 'P3_4_FEFO_AUTHORITY' ||
    fefoSep.assumeFefoEqualsFinancialCostOrder !== false
  ) {
    collector.add(
      InventoryValuationFindingCode.FefoConflationForbidden,
      'critical',
      'policyEnvelope.policy.physicalFefoSeparation',
      policyId,
      'Policy must explicitly keep physical FEFO separate from financial costing order.',
    );
    return null;
  }

  // Free goods & tax capitalization guards
  if (rawPolicy.freeGoodsPolicy !== 'UNCONFIGURED_REJECT') {
    collector.add(
      InventoryValuationFindingCode.FreeGoodsPolicyBlocked,
      'critical',
      'policyEnvelope.policy.freeGoodsPolicy',
      policyId,
      'Free-goods valuation remains blocked pending owner decision OD-05.',
    );
    return null;
  }
  if (
    rawPolicy.taxCapitalizationPolicy !== 'UNCONFIGURED_REJECT' &&
    rawPolicy.taxCapitalizationPolicy !==
      'EXCLUDE_UNLESS_EXPLICITLY_NON_RECOVERABLE'
  ) {
    collector.add(
      InventoryValuationFindingCode.TaxInferenceForbidden,
      'critical',
      'policyEnvelope.policy.taxCapitalizationPolicy',
      policyId,
      'Invalid taxCapitalizationPolicy; tax recoverability may never be inferred.',
    );
    return null;
  }

  // Granularity & method-specific config blocks
  const granularity = rawPolicy.costPoolGranularity;
  const hasFifo = rawPolicy.fifoConfig !== undefined && rawPolicy.fifoConfig !== null;
  const hasMwa =
    rawPolicy.movingWeightedAverageConfig !== undefined &&
    rawPolicy.movingWeightedAverageConfig !== null;
  const hasBatch =
    rawPolicy.specificBatchConfig !== undefined &&
    rawPolicy.specificBatchConfig !== null;

  if (method === CostingMethodId.FifoFinancial) {
    if (
      granularity !== CostPoolGranularity.TenantGlobal &&
      granularity !== CostPoolGranularity.PerWarehouse
    ) {
      collector.add(
        InventoryValuationFindingCode.ConflictingConfiguration,
        'critical',
        'policyEnvelope.policy.costPoolGranularity',
        policyId,
        'FIFO_FINANCIAL supports only TENANT_GLOBAL or PER_WAREHOUSE granularity.',
      );
      return null;
    }
    if (!hasFifo || hasMwa || hasBatch || !isPlainObject(rawPolicy.fifoConfig)) {
      collector.add(
        InventoryValuationFindingCode.ConflictingConfiguration,
        'critical',
        'policyEnvelope.policy.fifoConfig',
        policyId,
        'FIFO_FINANCIAL requires fifoConfig only.',
      );
      return null;
    }
    if (
      rawPolicy.fifoConfig.layerExhaustionMode !== 'EXACT_CONSUME_FIFO_ORDER' ||
      rawPolicy.fifoConfig.allowNegativeLayerBalance !== false ||
      rawPolicy.fifoConfig.requireLedgerSequenceMonotonicity !== true
    ) {
      collector.add(
        InventoryValuationFindingCode.InvalidPolicy,
        'critical',
        'policyEnvelope.policy.fifoConfig',
        policyId,
        'Invalid fifoConfig invariants.',
      );
      return null;
    }
  } else if (method === CostingMethodId.MovingWeightedAverage) {
    if (
      granularity !== CostPoolGranularity.TenantGlobal &&
      granularity !== CostPoolGranularity.PerWarehouse
    ) {
      collector.add(
        InventoryValuationFindingCode.ConflictingConfiguration,
        'critical',
        'policyEnvelope.policy.costPoolGranularity',
        policyId,
        'MOVING_WEIGHTED_AVERAGE forbids PER_WAREHOUSE_PER_BATCH granularity.',
      );
      return null;
    }
    if (
      !hasMwa ||
      hasFifo ||
      hasBatch ||
      !isPlainObject(rawPolicy.movingWeightedAverageConfig)
    ) {
      collector.add(
        InventoryValuationFindingCode.ConflictingConfiguration,
        'critical',
        'policyEnvelope.policy.movingWeightedAverageConfig',
        policyId,
        'MOVING_WEIGHTED_AVERAGE requires movingWeightedAverageConfig only.',
      );
      return null;
    }
    const driftMode = rawPolicy.movingWeightedAverageConfig.driftProtectionMode;
    if (
      rawPolicy.movingWeightedAverageConfig.recalculationTrigger !==
        'ON_COST_BEARING_RECEIPT' ||
      (driftMode !== 'EXACT_RATIONAL_INTERNAL' &&
        driftMode !== 'EXPLICIT_SCALE_BOUNDED') ||
      rawPolicy.movingWeightedAverageConfig.allowNegativePoolBalance !== false
    ) {
      collector.add(
        InventoryValuationFindingCode.InvalidPolicy,
        'critical',
        'policyEnvelope.policy.movingWeightedAverageConfig',
        policyId,
        'Invalid movingWeightedAverageConfig invariants.',
      );
      return null;
    }
  } else {
    if (granularity !== CostPoolGranularity.PerWarehousePerBatch) {
      collector.add(
        InventoryValuationFindingCode.ConflictingConfiguration,
        'critical',
        'policyEnvelope.policy.costPoolGranularity',
        policyId,
        'SPECIFIC_IDENTIFICATION_BATCH strictly requires PER_WAREHOUSE_PER_BATCH granularity.',
      );
      return null;
    }
    if (
      !hasBatch ||
      hasFifo ||
      hasMwa ||
      !isPlainObject(rawPolicy.specificBatchConfig)
    ) {
      collector.add(
        InventoryValuationFindingCode.ConflictingConfiguration,
        'critical',
        'policyEnvelope.policy.specificBatchConfig',
        policyId,
        'SPECIFIC_IDENTIFICATION_BATCH requires specificBatchConfig only.',
      );
      return null;
    }
    if (
      rawPolicy.specificBatchConfig.requireMandatoryBatchIdOnAllMovements !== true ||
      rawPolicy.specificBatchConfig.allowUnbatchedFallback !== false ||
      rawPolicy.specificBatchConfig.requireBatchIdMatchWithP34 !== true ||
      rawPolicy.specificBatchConfig.allowCrossBatchCostPooling !== false
    ) {
      collector.add(
        InventoryValuationFindingCode.InvalidPolicy,
        'critical',
        'policyEnvelope.policy.specificBatchConfig',
        policyId,
        'Invalid specificBatchConfig invariants.',
      );
      return null;
    }
  }

  // Precision, rounding, residual policy checks
  const precisionStrategy = rawPolicy.unitCostPrecisionStrategy;
  if (
    precisionStrategy !== UnitCostPrecisionStrategy.ExactRationalUnrounded &&
    precisionStrategy !== UnitCostPrecisionStrategy.FixedScaleBigIntExplicit
  ) {
    collector.add(
      InventoryValuationFindingCode.MissingPrecisionPolicy,
      'critical',
      'policyEnvelope.policy.unitCostPrecisionStrategy',
      policyId,
      'Explicit unitCostPrecisionStrategy is required.',
    );
    return null;
  }

  const decPlaces = rawPolicy.explicitUnitCostDecimalPlaces;
  const roundingMode = rawPolicy.explicitRoundingMode;
  const residualPolicy = rawPolicy.residualPolicy;

  if (
    typeof residualPolicy !== 'string' ||
    !VALID_RESIDUAL_POLICIES.has(residualPolicy)
  ) {
    collector.add(
      InventoryValuationFindingCode.MissingResidualPolicy,
      'critical',
      'policyEnvelope.policy.residualPolicy',
      policyId,
      'Explicit valid residualPolicy is required.',
    );
    return null;
  }

  if (precisionStrategy === UnitCostPrecisionStrategy.FixedScaleBigIntExplicit) {
    if (
      typeof decPlaces !== 'number' ||
      !Number.isInteger(decPlaces) ||
      decPlaces < MIN_EXPLICIT_UNIT_COST_DECIMALS ||
      decPlaces > MAX_EXPLICIT_UNIT_COST_DECIMALS
    ) {
      collector.add(
        InventoryValuationFindingCode.MissingPrecisionPolicy,
        'critical',
        'policyEnvelope.policy.explicitUnitCostDecimalPlaces',
        policyId,
        `FIXED_SCALE_BIGINT_EXPLICIT requires integer decimal places between ${MIN_EXPLICIT_UNIT_COST_DECIMALS} and ${MAX_EXPLICIT_UNIT_COST_DECIMALS}.`,
      );
      return null;
    }
    if (
      typeof roundingMode !== 'string' ||
      !VALID_ROUNDING_MODES.has(roundingMode)
    ) {
      collector.add(
        InventoryValuationFindingCode.InvalidRoundingPolicy,
        'critical',
        'policyEnvelope.policy.explicitRoundingMode',
        policyId,
        'FIXED_SCALE_BIGINT_EXPLICIT requires an explicit valid RoundingMode.',
      );
      return null;
    }
  } else {
    if (roundingMode !== null && (typeof roundingMode !== 'string' || !VALID_ROUNDING_MODES.has(roundingMode))) {
      collector.add(
        InventoryValuationFindingCode.InvalidRoundingPolicy,
        'critical',
        'policyEnvelope.policy.explicitRoundingMode',
        policyId,
        'explicitRoundingMode must be null or a valid RoundingMode.',
      );
      return null;
    }
    if (decPlaces !== null && (typeof decPlaces !== 'number' || !Number.isInteger(decPlaces) || decPlaces < MIN_EXPLICIT_UNIT_COST_DECIMALS || decPlaces > MAX_EXPLICIT_UNIT_COST_DECIMALS)) {
      collector.add(
        InventoryValuationFindingCode.MissingPrecisionPolicy,
        'critical',
        'policyEnvelope.policy.explicitUnitCostDecimalPlaces',
        policyId,
        'explicitUnitCostDecimalPlaces must be null or within 2..18.',
      );
      return null;
    }
  }

  // MWA drift mode cross-check
  if (
    method === CostingMethodId.MovingWeightedAverage &&
    isPlainObject(rawPolicy.movingWeightedAverageConfig) &&
    rawPolicy.movingWeightedAverageConfig.driftProtectionMode ===
      'EXPLICIT_SCALE_BOUNDED' &&
    precisionStrategy !== UnitCostPrecisionStrategy.FixedScaleBigIntExplicit
  ) {
    collector.add(
      InventoryValuationFindingCode.ConflictingConfiguration,
      'critical',
      'policyEnvelope.policy.movingWeightedAverageConfig.driftProtectionMode',
      policyId,
      'EXPLICIT_SCALE_BOUNDED drift protection requires FIXED_SCALE_BIGINT_EXPLICIT precision strategy.',
    );
    return null;
  }

  const tieBreak = rawPolicy.tieBreakOrdering;
  if (
    tieBreak !== TieBreakOrderingRule.LedgerSequenceAsc &&
    tieBreak !== TieBreakOrderingRule.EffectiveAtThenLedgerSequenceAsc
  ) {
    collector.add(
      InventoryValuationFindingCode.InvalidPolicy,
      'critical',
      'policyEnvelope.policy.tieBreakOrdering',
      policyId,
      'Explicit valid tieBreakOrdering rule is required.',
    );
    return null;
  }

  return rawPolicy as unknown as CostingPolicyConfig;
}

function validateWarehouseAccess(
  warehouseId: WarehouseId | null,
  grant: WarehouseAccessGrant | null | undefined,
  allowLegacyUnassigned: boolean,
  tenantId: TenantId,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): boolean {
  if (warehouseId === null) {
    if (!allowLegacyUnassigned) {
      return true;
    }
    return true;
  }
  if (!grant) {
    collector.add(
      InventoryValuationFindingCode.UnverifiableWarehouseAccess,
      'critical',
      field,
      recordId,
      `Missing MW-GAP-10 WarehouseAccessGrant for warehouse "${warehouseId}".`,
    );
    return false;
  }
  if (grant.tenantId !== tenantId) {
    collector.add(
      InventoryValuationFindingCode.CrossTenantContext,
      'critical',
      field,
      recordId,
      'WarehouseAccessGrant tenantId does not match auth_token TenantContext.',
    );
    return false;
  }
  if (grant.status !== 'explicit_allowlist') {
    collector.add(
      InventoryValuationFindingCode.UnverifiableWarehouseAccess,
      'critical',
      field,
      recordId,
      `WarehouseAccessGrant status "${grant.status}" does not authorize warehouse "${warehouseId}".`,
    );
    return false;
  }
  if (!grant.allowedWarehouseIds.includes(warehouseId)) {
    collector.add(
      InventoryValuationFindingCode.UnauthorizedWarehouseAccess,
      'critical',
      field,
      recordId,
      `Warehouse "${warehouseId}" is not included in explicit WarehouseAccessGrant allowlist.`,
    );
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Pool State Types
// ---------------------------------------------------------------------------

interface FifoLayer {
  readonly layerEventId: string;
  readonly ledgerSequence: number | null;
  readonly effectiveAt: NormalizedTimestamp;
  readonly batchId: BatchId | null;
  readonly sourceRefId: string;
  readonly physicalFefoOrderRank: number | null;
  remainingQty: bigint;
  remainingValue: bigint;
  components: ComponentMap;
}

interface PoolState {
  readonly poolKey: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId | null;
  readonly batchId: BatchId | null;
  openingQty: bigint;
  openingValue: bigint;
  totalInflowQty: bigint;
  totalInflowValue: bigint;
  totalOutflowQty: bigint;
  totalOutflowValue: bigint;
  runningQty: bigint;
  runningValue: bigint;
  components: ComponentMap;
  fifoLayers: FifoLayer[];
  precisionDriftAbsorbedPaisa: bigint;
  fefoDivergenceObserved: boolean;
  hasSufficientHistory: boolean;
  hasUnvaluedEvent: boolean;
  physicalQty: bigint | null;
  hasPhysicalLine: boolean;
  lastMovementAtEpochMs: number | null;
  seenOpening: boolean;
  openingStatus: 'NONE' | 'CONFIRMED_ZERO' | 'PRESENT' | 'UNKNOWN';
}

function makePoolKey(
  granularity: CostPoolGranularity,
  productId: string,
  warehouseId: string | null,
  batchId: string | null,
): string {
  if (granularity === CostPoolGranularity.TenantGlobal) {
    return `${productId}`;
  }
  if (granularity === CostPoolGranularity.PerWarehouse) {
    return `${productId}|${warehouseId ?? 'UNASSIGNED'}`;
  }
  return `${productId}|${warehouseId ?? 'UNASSIGNED'}|${batchId ?? 'UNBATCHED'}`;
}

function getOrCreatePool(
  pools: Map<string, PoolState>,
  poolKey: string,
  productId: ProductId,
  baseUnitId: UnitId,
  warehouseId: WarehouseId | null,
  batchId: BatchId | null,
): PoolState {
  const existing = pools.get(poolKey);
  if (existing) return existing;
  const created: PoolState = {
    poolKey,
    productId,
    baseUnitId,
    warehouseId,
    batchId,
    openingQty: 0n,
    openingValue: 0n,
    totalInflowQty: 0n,
    totalInflowValue: 0n,
    totalOutflowQty: 0n,
    totalOutflowValue: 0n,
    runningQty: 0n,
    runningValue: 0n,
    components: emptyComponentMap(),
    fifoLayers: [],
    precisionDriftAbsorbedPaisa: 0n,
    fefoDivergenceObserved: false,
    hasSufficientHistory: false,
    hasUnvaluedEvent: false,
    physicalQty: null,
    hasPhysicalLine: false,
    lastMovementAtEpochMs: null,
    seenOpening: false,
    openingStatus: 'NONE',
  };
  pools.set(poolKey, created);
  return created;
}

function computePoolIssueCost(
  poolValuePaisa: bigint,
  poolQtyScaled: bigint,
  issueQtyScaled: bigint,
  policy: CostingPolicyConfig,
  field: string,
  recordId: string,
  collector: FindingCollector,
): { costPaisa: bigint; driftAbsorbed: bigint } | null {
  if (issueQtyScaled === poolQtyScaled) {
    return { costPaisa: poolValuePaisa, driftAbsorbed: 0n };
  }
  if (poolQtyScaled <= 0n) {
    collector.add(
      InventoryValuationFindingCode.NegativeRunningQuantity,
      'critical',
      field,
      recordId,
      'Cannot compute unit cost from a non-positive quantity.',
    );
    return null;
  }

  if (
    policy.unitCostPrecisionStrategy ===
    UnitCostPrecisionStrategy.FixedScaleBigIntExplicit
  ) {
    const scalePow = pow10BigInt(policy.explicitUnitCostDecimalPlaces!);
    const mode = policy.explicitRoundingMode!;
    const unitRateScaled = divideBigIntWithRounding(
      poolValuePaisa * scalePow,
      poolQtyScaled,
      mode,
    );
    let issueCost = divideBigIntWithRounding(
      unitRateScaled * issueQtyScaled,
      scalePow,
      mode,
    );
    let drift = 0n;
    if (issueCost > poolValuePaisa) {
      drift = issueCost - poolValuePaisa;
      issueCost = poolValuePaisa;
    } else if (issueCost < 0n && poolValuePaisa >= 0n) {
      drift = -issueCost;
      issueCost = 0n;
    }
    if (!checkBoundedPaisa(issueCost, field, recordId, collector)) {
      return null;
    }
    return { costPaisa: issueCost, driftAbsorbed: drift };
  }

  // EXACT_RATIONAL_UNROUNDED
  const numerator = poolValuePaisa * issueQtyScaled;
  const remainder = numerator % poolQtyScaled;
  if (remainder !== 0n) {
    if (policy.residualPolicy === ResidualDistributionPolicy.ExactOnlyNoRounding) {
      collector.add(
        InventoryValuationFindingCode.RoundingRemainderRejected,
        'error',
        field,
        recordId,
        `Non-exact fractional paisa remainder (${remainder.toString()}/${poolQtyScaled.toString()}) rejected under EXACT_ONLY_NO_ROUNDING.`,
      );
      return null;
    }
    if (policy.explicitRoundingMode === null) {
      collector.add(
        InventoryValuationFindingCode.InvalidRoundingPolicy,
        'error',
        field,
        recordId,
        'Non-exact division requires an explicit RoundingMode.',
      );
      return null;
    }
    const costPaisa = divideBigIntWithRounding(
      numerator,
      poolQtyScaled,
      policy.explicitRoundingMode,
    );
    if (!checkBoundedPaisa(costPaisa, field, recordId, collector)) {
      return null;
    }
    return { costPaisa, driftAbsorbed: 0n };
  }
  const costPaisa = numerator / poolQtyScaled;
  if (!checkBoundedPaisa(costPaisa, field, recordId, collector)) {
    return null;
  }
  return { costPaisa, driftAbsorbed: 0n };
}

// ---------------------------------------------------------------------------
// Validated Movement Internal Representation
// ---------------------------------------------------------------------------

interface ValidatedOpening {
  openingId: string;
  poolKey: string;
  productId: ProductId;
  baseUnitId: UnitId;
  warehouseId: WarehouseId | null;
  batchId: BatchId | null;
  status: 'CONFIRMED_ZERO' | 'PRESENT' | 'UNKNOWN';
  qtyScaled: bigint | null;
  extendedCostPaisa: bigint | null;
  components: ComponentMap | null;
  ledgerSequence: number | null;
  effectiveAt: NormalizedTimestamp;
  recordedAt: NormalizedTimestamp;
  sourceRefId: string;
  condition: EvidenceCondition;
}

interface ValidatedMovement {
  eventId: string;
  kind: ValuationMovementKind;
  poolKey: string;
  productId: ProductId;
  baseUnitId: UnitId;
  warehouseId: WarehouseId | null;
  batchId: BatchId | null;
  qtyScaled: bigint;
  extendedCostPaisa: bigint | null;
  components: ComponentMap | null;
  ledgerSequence: number | null;
  effectiveAt: NormalizedTimestamp;
  recordedAt: NormalizedTimestamp;
  sourceRefId: string;
  condition: EvidenceCondition;
  originalReceiptRefId: string | null;
  transferContinuityId: string | null;
  isConfirmedLoss: boolean;
  physicalFefoOrderRank: number | null;
}

const VALID_MOVEMENT_KINDS: ReadonlySet<string> = new Set(
  Object.values(ValuationMovementKind),
);

const VALID_EVIDENCE_CONDITIONS: ReadonlySet<string> = new Set(
  Object.values(EvidenceCondition),
);

// ---------------------------------------------------------------------------
// Main Evaluation Entry Point
// ---------------------------------------------------------------------------

export function evaluateInventoryValuationSnapshot(
  request: InventoryValuationRequest,
  options: InventoryValuationOptions,
): InventoryValuationResult {
  const collector = new FindingCollector();

  // 1. Structural & prototype-pollution hardening
  if (!isPlainObject(request) || !isPlainObject(options)) {
    collector.add(
      InventoryValuationFindingCode.MalformedInput,
      'critical',
      '$',
      null,
      'Both request and options must be plain objects.',
    );
    return failResult(collector);
  }
  if (
    !inspectObjectGraph(request, collector) ||
    !inspectObjectGraph(options, collector)
  ) {
    return failResult(collector);
  }

  // 2. TenantContext verification (auth_token only)
  const tc = options.tenantContext;
  if (!isPlainObject(tc)) {
    collector.add(
      InventoryValuationFindingCode.MissingTenantContext,
      'critical',
      'options.tenantContext',
      null,
      'Verified TenantContext is required.',
    );
    return failResult(collector);
  }
  if (tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped') {
    collector.add(
      InventoryValuationFindingCode.UntrustedTenantContext,
      'critical',
      'options.tenantContext.source',
      null,
      'TenantContext source must strictly be "auth_token" with strict_row_scoped isolation.',
    );
    return failResult(collector);
  }
  const tenantIdStr = validateSafeId(
    tc.tenantId,
    'options.tenantContext.tenantId',
    null,
    collector,
  );
  if (!tenantIdStr) {
    return failResult(collector);
  }
  const tenantId = tenantIdStr as TenantId;

  // 3. Explicit referenceTime & maxAgeMs (zero Date.now())
  const refTimeParsed = parseStrictIsoTimestamp(
    options.referenceTime,
    'options.referenceTime',
  );
  if (!refTimeParsed.valid) {
    collector.add(
      InventoryValuationFindingCode.InvalidTimestamp,
      'critical',
      'options.referenceTime',
      null,
      refTimeParsed.explanation,
    );
    return failResult(collector);
  }
  const evaluatedAt = refTimeParsed.value;
  if (
    typeof options.maxAgeMs !== 'number' ||
    !Number.isInteger(options.maxAgeMs) ||
    options.maxAgeMs < 0
  ) {
    collector.add(
      InventoryValuationFindingCode.MalformedInput,
      'critical',
      'options.maxAgeMs',
      null,
      'maxAgeMs must be a non-negative integer.',
    );
    return failResult(collector);
  }
  const maxAgeMs = options.maxAgeMs;
  const allowLegacyUnassigned = options.allowLegacyUnassignedAccess === true;

  // 4. Snapshot ID & policy envelope validation
  const snapshotId = validateSafeId(
    request.snapshotId,
    'request.snapshotId',
    null,
    collector,
  );
  const policy = validatePolicyEnvelope(
    request.policyEnvelope,
    tenantId,
    collector,
  );
  if (!snapshotId || !policy) {
    return failResult(collector);
  }

  const warehouseGrant = options.warehouseAccessGrant ?? null;

  // 5. Optional upstream read-only snapshot cross-checks (tenant & reconciliation)
  if (request.costEvidenceSnapshot != null) {
    if (request.costEvidenceSnapshot.tenantId !== tenantId) {
      collector.add(
        InventoryValuationFindingCode.CrossTenantContext,
        'critical',
        'request.costEvidenceSnapshot.tenantId',
        snapshotId,
        'costEvidenceSnapshot tenantId does not match auth_token TenantContext.',
      );
      return failResult(collector);
    }
  }
  if (request.costEvidenceQuality != null) {
    if (request.costEvidenceQuality.status === 'INVALID' || request.costEvidenceQuality.status === 'CONFLICTING') {
      collector.add(
        InventoryValuationFindingCode.ConflictingCostEvidence,
        'error',
        'request.costEvidenceQuality.status',
        snapshotId,
        `Upstream cost evidence quality is "${request.costEvidenceQuality.status}".`,
      );
    }
  }
  if (request.landedCostAllocation != null) {
    if (request.landedCostAllocation.tenantId !== tenantId) {
      collector.add(
        InventoryValuationFindingCode.CrossTenantContext,
        'critical',
        'request.landedCostAllocation.tenantId',
        snapshotId,
        'landedCostAllocation tenantId does not match auth_token TenantContext.',
      );
      return failResult(collector);
    }
    if (request.landedCostAllocation.reconciliation?.reconcilesExactly === false) {
      collector.add(
        InventoryValuationFindingCode.UpstreamReconciliationMismatch,
        'error',
        'request.landedCostAllocation.reconciliation',
        snapshotId,
        'Upstream landedCostAllocation did not fully reconcile.',
      );
    }
  }
  if (request.costLayerHistory != null) {
    if (request.costLayerHistory.tenantId !== tenantId) {
      collector.add(
        InventoryValuationFindingCode.CrossTenantContext,
        'critical',
        'request.costLayerHistory.tenantId',
        snapshotId,
        'costLayerHistory tenantId does not match auth_token TenantContext.',
      );
      return failResult(collector);
    }
    if (
      !request.costLayerHistory.reconciliation.allLayersReconcileInternally ||
      !request.costLayerHistory.reconciliation.allHistoryChainsValid
    ) {
      collector.add(
        InventoryValuationFindingCode.UpstreamReconciliationMismatch,
        'error',
        'request.costLayerHistory.reconciliation',
        snapshotId,
        'Upstream costLayerHistory has unreconciled quantity or cost totals.',
      );
    }
  }
  if (request.batchCostTraceability != null) {
    if (request.batchCostTraceability.tenantId !== tenantId) {
      collector.add(
        InventoryValuationFindingCode.CrossTenantContext,
        'critical',
        'request.batchCostTraceability.tenantId',
        snapshotId,
        'batchCostTraceability tenantId does not match auth_token TenantContext.',
      );
      return failResult(collector);
    }
    if (
      !request.batchCostTraceability.reconciliation.allTracesReconcileInternally ||
      !request.batchCostTraceability.reconciliation.allEventChainsValid
    ) {
      collector.add(
        InventoryValuationFindingCode.UpstreamReconciliationMismatch,
        'error',
        'request.batchCostTraceability.reconciliation',
        snapshotId,
        'Upstream batchCostTraceability has unreconciled quantity or cost totals.',
      );
    }
  }
  if (request.transferVanCostContinuity != null) {
    if (request.transferVanCostContinuity.tenantId !== tenantId) {
      collector.add(
        InventoryValuationFindingCode.CrossTenantContext,
        'critical',
        'request.transferVanCostContinuity.tenantId',
        snapshotId,
        'transferVanCostContinuity tenantId does not match auth_token TenantContext.',
      );
      return failResult(collector);
    }
    if (
      !request.transferVanCostContinuity.reconciliation.allLinesReconcileQuantity ||
      !request.transferVanCostContinuity.reconciliation.allLinesReconcileCost
    ) {
      collector.add(
        InventoryValuationFindingCode.TransferContinuityMismatch,
        'error',
        'request.transferVanCostContinuity.reconciliation',
        snapshotId,
        'Upstream transferVanCostContinuity has unreconciled lines.',
      );
    }
  }

  // Build map of verified transfer continuity lines when supplied
  const transferContinuityById = new Map<string, bigint>();
  if (request.transferVanCostContinuity != null) {
    for (const rec of request.transferVanCostContinuity.records) {
      if (rec.supersededByContinuityId !== null || rec.reversalOfContinuityId !== null) {
        continue;
      }
      let sumOrig = 0n;
      for (const line of rec.lines) {
        sumOrig += BigInt(line.originalTotalCostBasis.paisaInteger);
      }
      transferContinuityById.set(rec.continuityId, sumOrig);
    }
  }

  // 6. Validate collections existence & emptiness
  if (
    !Array.isArray(request.openingBalances) ||
    !Array.isArray(request.movements)
  ) {
    collector.add(
      InventoryValuationFindingCode.MalformedInput,
      'critical',
      'request',
      snapshotId,
      'openingBalances and movements must be arrays.',
    );
    return failResult(collector);
  }
  const physicalLinesInput =
    request.physicalSnapshotLines === undefined ||
    request.physicalSnapshotLines === null
      ? null
      : request.physicalSnapshotLines;
  if (physicalLinesInput !== null && !Array.isArray(physicalLinesInput)) {
    collector.add(
      InventoryValuationFindingCode.MalformedInput,
      'critical',
      'request.physicalSnapshotLines',
      snapshotId,
      'physicalSnapshotLines must be an array when supplied.',
    );
    return failResult(collector);
  }
  if (
    request.openingBalances.length === 0 &&
    request.movements.length === 0 &&
    (physicalLinesInput === null || physicalLinesInput.length === 0)
  ) {
    collector.add(
      InventoryValuationFindingCode.EmptySnapshot,
      'error',
      'request',
      snapshotId,
      'Snapshot contains no opening balances, movements, or physical lines.',
    );
    return failResult(collector);
  }

  // Helper to validate warehouse & batch attribution per policy granularity
  const normalizeWarehouseAndBatch = (
    rawWh: unknown,
    rawBatch: unknown,
    fieldPrefix: string,
    recordId: string,
  ): { warehouseId: WarehouseId | null; batchId: BatchId | null } | null => {
    let warehouseId: WarehouseId | null = null;
    if (rawWh !== null && rawWh !== undefined) {
      const whRes = validateWarehouseAttributionRef({
        tenantId,
        warehouseId: rawWh,
      });
      if (!whRes.valid) {
        collector.add(
          InventoryValuationFindingCode.InvalidIdentifier,
          'critical',
          `${fieldPrefix}.warehouseId`,
          recordId,
          whRes.message,
        );
        return null;
      }
      warehouseId = whRes.value.warehouseId;
      if (
        !validateWarehouseAccess(
          warehouseId,
          warehouseGrant,
          allowLegacyUnassigned,
          tenantId,
          `${fieldPrefix}.warehouseId`,
          recordId,
          collector,
        )
      ) {
        return null;
      }
    } else if (
      policy.costPoolGranularity === CostPoolGranularity.PerWarehouse ||
      policy.costPoolGranularity === CostPoolGranularity.PerWarehousePerBatch
    ) {
      collector.add(
        InventoryValuationFindingCode.InvalidIdentifier,
        'critical',
        `${fieldPrefix}.warehouseId`,
        recordId,
        `${policy.costPoolGranularity} requires an explicit warehouseId.`,
      );
      return null;
    }

    let batchId: BatchId | null = null;
    if (rawBatch !== null && rawBatch !== undefined) {
      const bRes = validateBatchIdentifierStrict(
        rawBatch,
        `${fieldPrefix}.batchId`,
      );
      if (!bRes.valid) {
        collector.add(
          InventoryValuationFindingCode.InvalidIdentifier,
          'critical',
          `${fieldPrefix}.batchId`,
          recordId,
          bRes.message,
        );
        return null;
      }
      batchId = bRes.value as BatchId;
    } else if (policy.method === CostingMethodId.SpecificIdentificationBatch) {
      collector.add(
        InventoryValuationFindingCode.MissingBatchIdentity,
        'critical',
        `${fieldPrefix}.batchId`,
        recordId,
        'SPECIFIC_IDENTIFICATION_BATCH strictly requires verified batchId on every record (zero unbatched fallback).',
      );
      return null;
    }

    return { warehouseId, batchId };
  };

  // 7. Parse & validate opening balances
  const seenOpeningIds = new Set<string>();
  const seenOpeningPools = new Set<string>();
  const validatedOpenings: ValidatedOpening[] = [];

  for (let i = 0; i < request.openingBalances.length; i++) {
    const raw = request.openingBalances[i];
    const fp = `request.openingBalances[${i}]`;
    const openingId = validateSafeId(raw.openingId, `${fp}.openingId`, null, collector);
    if (!openingId) return failResult(collector);
    if (seenOpeningIds.has(openingId)) {
      collector.add(
        InventoryValuationFindingCode.DuplicateIdentifier,
        'critical',
        `${fp}.openingId`,
        openingId,
        `Duplicate openingId "${openingId}".`,
      );
      return failResult(collector);
    }
    seenOpeningIds.add(openingId);

    if (raw.tenantId !== tenantId) {
      collector.add(
        InventoryValuationFindingCode.CrossTenantContext,
        'critical',
        `${fp}.tenantId`,
        openingId,
        'Opening balance tenantId does not match verified auth_token TenantContext.',
      );
      return failResult(collector);
    }
    if (raw.currency !== policy.currency) {
      collector.add(
        InventoryValuationFindingCode.CurrencyMismatch,
        'critical',
        `${fp}.currency`,
        openingId,
        `Opening balance currency "${raw.currency}" does not match policy currency "${policy.currency}".`,
      );
      return failResult(collector);
    }
    const productId = validateSafeId(raw.productId, `${fp}.productId`, openingId, collector);
    const baseUnitId = validateSafeId(raw.baseUnitId, `${fp}.baseUnitId`, openingId, collector);
    const sourceRefId = validateSafeId(raw.sourceRefId, `${fp}.sourceRefId`, openingId, collector);
    if (!productId || !baseUnitId || !sourceRefId) return failResult(collector);
    if (baseUnitId !== policy.baseUnitId) {
      collector.add(
        InventoryValuationFindingCode.UnitMismatch,
        'critical',
        `${fp}.baseUnitId`,
        openingId,
        `Opening balance unit "${baseUnitId}" does not match policy baseUnitId "${policy.baseUnitId}".`,
      );
      return failResult(collector);
    }

    const attr = normalizeWarehouseAndBatch(
      raw.warehouseId,
      raw.batchId,
      fp,
      openingId,
    );
    if (!attr) return failResult(collector);

    const effRes = parseStrictIsoTimestamp(raw.effectiveAt, `${fp}.effectiveAt`);
    const recRes = parseStrictIsoTimestamp(raw.recordedAt, `${fp}.recordedAt`);
    if (!effRes.valid || !recRes.valid) {
      collector.add(
        InventoryValuationFindingCode.InvalidTimestamp,
        'critical',
        fp,
        openingId,
        'Opening balance timestamps must be strict ISO-8601 UTC strings.',
      );
      return failResult(collector);
    }
    if (!VALID_EVIDENCE_CONDITIONS.has(raw.condition)) {
      collector.add(
        InventoryValuationFindingCode.MalformedInput,
        'critical',
        `${fp}.condition`,
        openingId,
        `Invalid evidence condition "${String(raw.condition)}".`,
      );
      return failResult(collector);
    }
    if (
      raw.status !== 'CONFIRMED_ZERO' &&
      raw.status !== 'PRESENT' &&
      raw.status !== 'UNKNOWN'
    ) {
      collector.add(
        InventoryValuationFindingCode.MalformedInput,
        'critical',
        `${fp}.status`,
        openingId,
        `Invalid opening balance status "${String(raw.status)}".`,
      );
      return failResult(collector);
    }

    const poolKey = makePoolKey(
      policy.costPoolGranularity,
      productId,
      attr.warehouseId,
      attr.batchId,
    );
    if (seenOpeningPools.has(poolKey)) {
      collector.add(
        InventoryValuationFindingCode.DuplicateIdentifier,
        'critical',
        fp,
        openingId,
        `Duplicate opening balance record for pool "${poolKey}".`,
      );
      return failResult(collector);
    }
    seenOpeningPools.add(poolKey);

    let qtyScaled: bigint | null = null;
    let extendedCostPaisa: bigint | null = null;
    let components: ComponentMap | null = null;

    if (raw.status === 'CONFIRMED_ZERO') {
      qtyScaled = 0n;
      extendedCostPaisa = 0n;
      components = emptyComponentMap();
    } else if (raw.status === 'PRESENT') {
      qtyScaled = parseStrictScaledQuantity(
        raw.quantityScaled,
        true,
        `${fp}.quantityScaled`,
        openingId,
        collector,
      );
      extendedCostPaisa = parseStrictPaisaInteger(
        raw.extendedCostPaisaInteger,
        false,
        `${fp}.extendedCostPaisaInteger`,
        openingId,
        collector,
      );
      if (qtyScaled === null || extendedCostPaisa === null) {
        return failResult(collector);
      }
      if (qtyScaled === 0n && extendedCostPaisa !== 0n) {
        collector.add(
          InventoryValuationFindingCode.InvalidMonetaryAmount,
          'critical',
          fp,
          openingId,
          'Zero opening quantity cannot carry non-zero opening cost value.',
        );
        return failResult(collector);
      }
      components = validateAndParseComponents(
        raw.components,
        extendedCostPaisa,
        `${fp}.components`,
        openingId,
        policy,
        collector,
      );
      if (!components) return failResult(collector);
    }

    if (
      raw.ledgerSequence !== null &&
      raw.ledgerSequence !== undefined &&
      (!Number.isSafeInteger(raw.ledgerSequence) || raw.ledgerSequence < 0)
    ) {
      collector.add(
        InventoryValuationFindingCode.InvalidPolicy,
        'critical',
        `${fp}.ledgerSequence`,
        openingId,
        'ledgerSequence must be a non-negative safe integer.',
      );
      return failResult(collector);
    }

    validatedOpenings.push({
      openingId,
      poolKey,
      productId: productId as ProductId,
      baseUnitId: baseUnitId as UnitId,
      warehouseId: attr.warehouseId,
      batchId: attr.batchId,
      status: raw.status,
      qtyScaled,
      extendedCostPaisa,
      components,
      ledgerSequence: raw.ledgerSequence ?? null,
      effectiveAt: effRes.value,
      recordedAt: recRes.value,
      sourceRefId,
      condition: raw.condition,
    });
  }

  // 8. Parse & validate movement events
  const seenEventIds = new Set<string>();
  const seenLedgerSeqByPool = new Set<string>();
  const validatedMovements: ValidatedMovement[] = [];

  for (let i = 0; i < request.movements.length; i++) {
    const raw = request.movements[i];
    const fp = `request.movements[${i}]`;
    const eventId = validateSafeId(raw.eventId, `${fp}.eventId`, null, collector);
    if (!eventId) return failResult(collector);
    if (seenEventIds.has(eventId)) {
      collector.add(
        InventoryValuationFindingCode.DuplicateIdentifier,
        'critical',
        `${fp}.eventId`,
        eventId,
        `Duplicate movement eventId "${eventId}".`,
      );
      return failResult(collector);
    }
    seenEventIds.add(eventId);

    if (typeof raw.kind !== 'string' || !VALID_MOVEMENT_KINDS.has(raw.kind)) {
      collector.add(
        InventoryValuationFindingCode.MalformedInput,
        'critical',
        `${fp}.kind`,
        eventId,
        `Unsupported movement kind "${String(raw.kind)}".`,
      );
      return failResult(collector);
    }
    const kind = raw.kind as ValuationMovementKind;

    if (raw.tenantId !== tenantId) {
      collector.add(
        InventoryValuationFindingCode.CrossTenantContext,
        'critical',
        `${fp}.tenantId`,
        eventId,
        'Movement tenantId does not match verified auth_token TenantContext.',
      );
      return failResult(collector);
    }
    if (raw.currency !== policy.currency) {
      collector.add(
        InventoryValuationFindingCode.CurrencyMismatch,
        'critical',
        `${fp}.currency`,
        eventId,
        `Movement currency "${raw.currency}" does not match policy currency "${policy.currency}".`,
      );
      return failResult(collector);
    }
    const productId = validateSafeId(raw.productId, `${fp}.productId`, eventId, collector);
    const baseUnitId = validateSafeId(raw.baseUnitId, `${fp}.baseUnitId`, eventId, collector);
    const sourceRefId = validateSafeId(raw.sourceRefId, `${fp}.sourceRefId`, eventId, collector);
    if (!productId || !baseUnitId || !sourceRefId) return failResult(collector);
    if (baseUnitId !== policy.baseUnitId) {
      collector.add(
        InventoryValuationFindingCode.UnitMismatch,
        'critical',
        `${fp}.baseUnitId`,
        eventId,
        `Movement unit "${baseUnitId}" does not match policy baseUnitId "${policy.baseUnitId}".`,
      );
      return failResult(collector);
    }

    if (raw.isFreeGoodsScheme === true) {
      collector.add(
        InventoryValuationFindingCode.FreeGoodsPolicyBlocked,
        'critical',
        `${fp}.isFreeGoodsScheme`,
        eventId,
        'Free-goods scheme valuation is blocked pending owner decision OD-05.',
      );
      return failResult(collector);
    }
    if (
      raw.taxRecoverabilityStatus !== undefined &&
      raw.taxRecoverabilityStatus !== null &&
      raw.taxRecoverabilityStatus !== TaxRecoverabilityStatus.NonRecoverable &&
      raw.taxRecoverabilityStatus !== TaxRecoverabilityStatus.Recoverable &&
      raw.taxRecoverabilityStatus !== TaxRecoverabilityStatus.PartiallyRecoverable &&
      raw.taxRecoverabilityStatus !== TaxRecoverabilityStatus.Unknown &&
      raw.taxRecoverabilityStatus !== TaxRecoverabilityStatus.NotProvided &&
      raw.taxRecoverabilityStatus !== TaxRecoverabilityStatus.NotApplicable
    ) {
      collector.add(
        InventoryValuationFindingCode.TaxInferenceForbidden,
        'critical',
        `${fp}.taxRecoverabilityStatus`,
        eventId,
        `Invalid taxRecoverabilityStatus "${String(raw.taxRecoverabilityStatus)}".`,
      );
      return failResult(collector);
    }
    if (
      raw.isConflictingEvidence === true
    ) {
      collector.add(
        InventoryValuationFindingCode.ConflictingCostEvidence,
        'error',
        fp,
        eventId,
        'Conflicting cost evidence detected on movement event; failing closed.',
      );
    }

    const attr = normalizeWarehouseAndBatch(
      raw.warehouseId,
      raw.batchId,
      fp,
      eventId,
    );
    if (!attr) return failResult(collector);

    const effRes = parseStrictIsoTimestamp(raw.effectiveAt, `${fp}.effectiveAt`);
    const recRes = parseStrictIsoTimestamp(raw.recordedAt, `${fp}.recordedAt`);
    if (!effRes.valid || !recRes.valid) {
      collector.add(
        InventoryValuationFindingCode.InvalidTimestamp,
        'critical',
        fp,
        eventId,
        'Movement timestamps must be strict ISO-8601 UTC strings.',
      );
      return failResult(collector);
    }
    if (!VALID_EVIDENCE_CONDITIONS.has(raw.condition)) {
      collector.add(
        InventoryValuationFindingCode.MalformedInput,
        'critical',
        `${fp}.condition`,
        eventId,
        `Invalid evidence condition "${String(raw.condition)}".`,
      );
      return failResult(collector);
    }

    if (
      raw.ledgerSequence === null ||
      raw.ledgerSequence === undefined
    ) {
      if (policy.method === CostingMethodId.FifoFinancial) {
        collector.add(
          InventoryValuationFindingCode.MissingLedgerSequence,
          'critical',
          `${fp}.ledgerSequence`,
          eventId,
          'FIFO_FINANCIAL requires monotonic ledgerSequence on every movement event.',
        );
        return failResult(collector);
      }
    } else if (!Number.isSafeInteger(raw.ledgerSequence) || raw.ledgerSequence < 0) {
      collector.add(
        InventoryValuationFindingCode.InvalidPolicy,
        'critical',
        `${fp}.ledgerSequence`,
        eventId,
        'ledgerSequence must be a non-negative safe integer.',
      );
      return failResult(collector);
    }

    const poolKey = makePoolKey(
      policy.costPoolGranularity,
      productId,
      attr.warehouseId,
      attr.batchId,
    );
    if (raw.ledgerSequence !== null && raw.ledgerSequence !== undefined) {
      const seqKey = `${poolKey}#${raw.ledgerSequence}`;
      if (seenLedgerSeqByPool.has(seqKey)) {
        collector.add(
          InventoryValuationFindingCode.DuplicateLedgerSequence,
          'critical',
          `${fp}.ledgerSequence`,
          eventId,
          `Duplicate ledgerSequence ${raw.ledgerSequence} in pool "${poolKey}".`,
        );
        return failResult(collector);
      }
      seenLedgerSeqByPool.add(seqKey);
    }

    const qtyScaled = parseStrictScaledQuantity(
      raw.quantityScaled,
      false,
      `${fp}.quantityScaled`,
      eventId,
      collector,
    );
    if (qtyScaled === null) return failResult(collector);

    let extendedCostPaisa: bigint | null = null;
    let components: ComponentMap | null = null;
    if (raw.extendedCostPaisaInteger !== null && raw.extendedCostPaisaInteger !== undefined) {
      extendedCostPaisa = parseStrictPaisaInteger(
        raw.extendedCostPaisaInteger,
        false,
        `${fp}.extendedCostPaisaInteger`,
        eventId,
        collector,
      );
      if (extendedCostPaisa === null) return failResult(collector);
      components = validateAndParseComponents(
        raw.components,
        extendedCostPaisa,
        `${fp}.components`,
        eventId,
        policy,
        collector,
      );
      if (!components) return failResult(collector);
    }

    if (kind === ValuationMovementKind.DamageLoss && raw.isConfirmedLoss !== true) {
      collector.add(
        InventoryValuationFindingCode.IncompleteDamageLossProvenance,
        'error',
        `${fp}.isConfirmedLoss`,
        eventId,
        'DAMAGE_LOSS movement requires explicit confirmed-loss provenance.',
      );
    }
    if (
      kind === ValuationMovementKind.ReturnIn &&
      (typeof raw.originalReceiptRefId !== 'string' ||
        raw.originalReceiptRefId.trim().length === 0)
    ) {
      collector.add(
        InventoryValuationFindingCode.IncompleteReturnProvenance,
        'error',
        `${fp}.originalReceiptRefId`,
        eventId,
        'RETURN_IN movement requires explicit originalReceiptRefId provenance.',
      );
    }

    validatedMovements.push({
      eventId,
      kind,
      poolKey,
      productId: productId as ProductId,
      baseUnitId: baseUnitId as UnitId,
      warehouseId: attr.warehouseId,
      batchId: attr.batchId,
      qtyScaled,
      extendedCostPaisa,
      components,
      ledgerSequence: raw.ledgerSequence ?? null,
      effectiveAt: effRes.value,
      recordedAt: recRes.value,
      sourceRefId,
      condition: raw.condition,
      originalReceiptRefId: raw.originalReceiptRefId ?? null,
      transferContinuityId: raw.transferContinuityId ?? null,
      isConfirmedLoss: raw.isConfirmedLoss === true,
      physicalFefoOrderRank:
        typeof raw.physicalFefoOrderRank === 'number' &&
        Number.isSafeInteger(raw.physicalFefoOrderRank)
          ? raw.physicalFefoOrderRank
          : null,
    });
  }

  // 9. Canonical deterministic sort of movements (input-order independent!)
  validatedMovements.sort((a, b) => {
    if (policy.tieBreakOrdering === TieBreakOrderingRule.EffectiveAtThenLedgerSequenceAsc) {
      const tCmp = compareUtf16(a.effectiveAt.utc, b.effectiveAt.utc);
      if (tCmp !== 0) return tCmp;
    }
    const sa = a.ledgerSequence ?? Number.MAX_SAFE_INTEGER;
    const sb = b.ledgerSequence ?? Number.MAX_SAFE_INTEGER;
    if (sa !== sb) return sa - sb;
    return compareUtf16(a.eventId, b.eventId);
  });

  // Sort openings deterministically
  validatedOpenings.sort((a, b) => {
    const pk = compareUtf16(a.poolKey, b.poolKey);
    if (pk !== 0) return pk;
    return compareUtf16(a.openingId, b.openingId);
  });

  // 10. Initialize pools from opening balance confirmations
  const pools = new Map<string, PoolState>();
  const refEpochMs = evaluatedAt.epochMs;

  for (const op of validatedOpenings) {
    const pool = getOrCreatePool(
      pools,
      op.poolKey,
      op.productId,
      op.baseUnitId,
      op.warehouseId,
      op.batchId,
    );
    pool.seenOpening = true;
    pool.openingStatus = op.status;
    pool.lastMovementAtEpochMs = op.effectiveAt.epochMs;

    if (
      refEpochMs - op.effectiveAt.epochMs > maxAgeMs ||
      refEpochMs - op.recordedAt.epochMs > maxAgeMs
    ) {
      collector.add(
        InventoryValuationFindingCode.StaleCostEvidence,
        'error',
        'openingBalances',
        op.openingId,
        `Opening balance evidence exceeds maxAgeMs (${maxAgeMs}ms).`,
      );
      pool.hasUnvaluedEvent = true;
    }
    if (op.condition !== EvidenceCondition.Verified) {
      collector.add(
        InventoryValuationFindingCode.UnverifiedCostEvidence,
        'error',
        'openingBalances',
        op.openingId,
        `Opening balance condition is "${op.condition}" (must be verified).`,
      );
      pool.hasUnvaluedEvent = true;
    }

    if (op.status === 'UNKNOWN') {
      collector.add(
        InventoryValuationFindingCode.MissingOpeningBalance,
        'error',
        'openingBalances',
        op.openingId,
        `Opening balance for pool "${op.poolKey}" is UNKNOWN; never treated as zero.`,
      );
      pool.hasSufficientHistory = false;
      pool.hasUnvaluedEvent = true;
    } else if (op.status === 'CONFIRMED_ZERO') {
      pool.hasSufficientHistory = true;
    } else if (
      op.status === 'PRESENT' &&
      op.qtyScaled !== null &&
      op.extendedCostPaisa !== null &&
      op.components !== null
    ) {
      pool.openingQty = op.qtyScaled;
      pool.openingValue = op.extendedCostPaisa;
      pool.runningQty = op.qtyScaled;
      pool.runningValue = op.extendedCostPaisa;
      pool.components = cloneComponentMap(op.components);
      pool.hasSufficientHistory = true;
      if (op.qtyScaled > 0n && policy.method === CostingMethodId.FifoFinancial) {
        pool.fifoLayers.push({
          layerEventId: op.openingId,
          ledgerSequence: op.ledgerSequence,
          effectiveAt: op.effectiveAt,
          batchId: op.batchId,
          sourceRefId: op.sourceRefId,
          physicalFefoOrderRank: null,
          remainingQty: op.qtyScaled,
          remainingValue: op.extendedCostPaisa,
          components: cloneComponentMap(op.components),
        });
      }
    }
  }

  // Track paired transfer outgoing costs (keyed by transferContinuityId)
  const transferOutCosts = new Map<
    string,
    { qtyScaled: bigint; valuePaisa: bigint; components: ComponentMap; sourcePoolKey: string }
  >();
  let fefoDivergenceCount = 0;

  // 11. Replay ordered movements deterministically
  for (const ev of validatedMovements) {
    const pool = getOrCreatePool(
      pools,
      ev.poolKey,
      ev.productId,
      ev.baseUnitId,
      ev.warehouseId,
      ev.batchId,
    );

    if (!pool.seenOpening && ev.kind !== ValuationMovementKind.OpeningBalance) {
      collector.add(
        InventoryValuationFindingCode.InsufficientHistoricalEvidence,
        'error',
        'movements',
        ev.eventId,
        `Pool "${ev.poolKey}" lacks explicit opening balance confirmation (CONFIRMED_ZERO or PRESENT).`,
      );
      pool.hasSufficientHistory = false;
      pool.hasUnvaluedEvent = true;
    }

    // Freshness & condition checks
    if (
      refEpochMs - ev.effectiveAt.epochMs > maxAgeMs ||
      refEpochMs - ev.recordedAt.epochMs > maxAgeMs
    ) {
      collector.add(
        InventoryValuationFindingCode.StaleCostEvidence,
        'error',
        'movements',
        ev.eventId,
        `Movement "${ev.eventId}" exceeds maxAgeMs (${maxAgeMs}ms).`,
      );
      pool.hasUnvaluedEvent = true;
    }
    if (ev.condition !== EvidenceCondition.Verified) {
      collector.add(
        InventoryValuationFindingCode.UnverifiedCostEvidence,
        'error',
        'movements',
        ev.eventId,
        `Movement "${ev.eventId}" has condition "${ev.condition}" (must be verified).`,
      );
      pool.hasUnvaluedEvent = true;
    }

    pool.lastMovementAtEpochMs = ev.effectiveAt.epochMs;

    const isInflow =
      ev.kind === ValuationMovementKind.OpeningBalance ||
      ev.kind === ValuationMovementKind.PurchaseReceipt ||
      ev.kind === ValuationMovementKind.ReturnIn ||
      ev.kind === ValuationMovementKind.TransferIn ||
      ev.kind === ValuationMovementKind.CountAdjustIn;

    if (isInflow) {
      let inflowValue = ev.extendedCostPaisa;
      let inflowComponents = ev.components;

      if (ev.kind === ValuationMovementKind.TransferIn) {
        if (ev.transferContinuityId && transferOutCosts.has(ev.transferContinuityId)) {
          const outRef = transferOutCosts.get(ev.transferContinuityId)!;
          if (outRef.qtyScaled !== ev.qtyScaled) {
            collector.add(
              InventoryValuationFindingCode.TransferContinuityMismatch,
              'error',
              'movements',
              ev.eventId,
              `TRANSFER_IN quantity (${ev.qtyScaled.toString()}) does not match TRANSFER_OUT quantity (${outRef.qtyScaled.toString()}) for continuity "${ev.transferContinuityId}".`,
            );
            pool.hasUnvaluedEvent = true;
          } else if (
            inflowValue !== null &&
            inflowValue !== outRef.valuePaisa
          ) {
            collector.add(
              InventoryValuationFindingCode.TransferContinuityMismatch,
              'error',
              'movements',
              ev.eventId,
              `TRANSFER_IN cost (${inflowValue.toString()}) diverges from paired TRANSFER_OUT cost (${outRef.valuePaisa.toString()}).`,
            );
            pool.hasUnvaluedEvent = true;
          } else {
            inflowValue = outRef.valuePaisa;
            inflowComponents = cloneComponentMap(outRef.components);
          }
        } else if (
          ev.transferContinuityId &&
          transferContinuityById.has(ev.transferContinuityId) &&
          inflowValue !== null &&
          transferContinuityById.get(ev.transferContinuityId) !== inflowValue
        ) {
          collector.add(
            InventoryValuationFindingCode.TransferContinuityMismatch,
            'error',
            'movements',
            ev.eventId,
            `TRANSFER_IN cost (${inflowValue.toString()}) mismatches P3.9.7 continuity record "${ev.transferContinuityId}".`,
          );
          pool.hasUnvaluedEvent = true;
        }
      }

      if (inflowValue === null || inflowComponents === null) {
        collector.add(
          InventoryValuationFindingCode.MissingCostEvidence,
          'error',
          'movements',
          ev.eventId,
          `Inflow movement "${ev.eventId}" (${ev.kind}) is missing explicit cost evidence; zero cost is NEVER assumed.`,
        );
        pool.hasUnvaluedEvent = true;
        // Do NOT add unvalued qty into valued pool balance!
        continue;
      }

      const nextQty = pool.runningQty + ev.qtyScaled;
      const nextVal = pool.runningValue + inflowValue;
      if (
        nextQty > MAX_QUANTITY_SCALED ||
        !checkBoundedPaisa(nextVal, 'movements', ev.eventId, collector)
      ) {
        return failResult(collector);
      }

      if (ev.kind === ValuationMovementKind.OpeningBalance) {
        pool.openingQty += ev.qtyScaled;
        pool.openingValue += inflowValue;
        pool.seenOpening = true;
        pool.hasSufficientHistory = true;
      } else {
        pool.totalInflowQty += ev.qtyScaled;
        pool.totalInflowValue += inflowValue;
      }
      pool.runningQty = nextQty;
      pool.runningValue = nextVal;
      addComponentMapInto(pool.components, inflowComponents);

      if (policy.method === CostingMethodId.FifoFinancial) {
        pool.fifoLayers.push({
          layerEventId: ev.eventId,
          ledgerSequence: ev.ledgerSequence,
          effectiveAt: ev.effectiveAt,
          batchId: ev.batchId,
          sourceRefId: ev.sourceRefId,
          physicalFefoOrderRank: ev.physicalFefoOrderRank,
          remainingQty: ev.qtyScaled,
          remainingValue: inflowValue,
          components: cloneComponentMap(inflowComponents),
        });
      }
    } else {
      // Outflow: ISSUE, TRANSFER_OUT, DAMAGE_LOSS, COUNT_ADJUST_OUT
      if (ev.qtyScaled > pool.runningQty) {
        collector.add(
          InventoryValuationFindingCode.NegativeRunningQuantity,
          'critical',
          'movements',
          ev.eventId,
          `Outflow "${ev.eventId}" quantity (${ev.qtyScaled.toString()}) exceeds pool balance (${pool.runningQty.toString()}).`,
        );
        return failResult(collector);
      }

      let consumedValueTotal = 0n;
      const consumedComponentsTotal = emptyComponentMap();

      if (policy.method === CostingMethodId.FifoFinancial) {
        let remainingToIssue = ev.qtyScaled;
        while (remainingToIssue > 0n) {
          const oldest = pool.fifoLayers[0];
          if (!oldest) {
            collector.add(
              InventoryValuationFindingCode.NegativeRunningQuantity,
              'critical',
              'movements',
              ev.eventId,
              'FIFO layer queue exhausted unexpectedly.',
            );
            return failResult(collector);
          }

          // Strict physical FEFO vs financial FIFO separation diagnostic
          if (
            (ev.batchId !== null &&
              oldest.batchId !== null &&
              ev.batchId !== oldest.batchId) ||
            (ev.physicalFefoOrderRank !== null &&
              oldest.physicalFefoOrderRank !== null &&
              ev.physicalFefoOrderRank !== oldest.physicalFefoOrderRank)
          ) {
            if (!pool.fefoDivergenceObserved) {
              pool.fefoDivergenceObserved = true;
              fefoDivergenceCount += 1;
            }
            collector.add(
              InventoryValuationFindingCode.FefoDivergenceAdvisory,
              'info',
              'movements',
              ev.eventId,
              `Financial FIFO consumed layer "${oldest.layerEventId}" (batch=${oldest.batchId ?? 'null'}) while physical movement referenced batch=${ev.batchId ?? 'null'}; FEFO and financial FIFO remain strictly decoupled.`,
            );
          }

          const takeQty =
            remainingToIssue >= oldest.remainingQty
              ? oldest.remainingQty
              : remainingToIssue;
          const exhaustingLayer = takeQty === oldest.remainingQty;
          const layerCost = computePoolIssueCost(
            oldest.remainingValue,
            oldest.remainingQty,
            takeQty,
            policy,
            'movements',
            ev.eventId,
            collector,
          );
          if (!layerCost) {
            return failResult(collector);
          }
          const layerComp = consumeComponentsProportionally(
            oldest.components,
            oldest.remainingValue,
            layerCost.costPaisa,
            exhaustingLayer,
            policy.explicitRoundingMode,
            policy.residualPolicy,
            'movements',
            ev.eventId,
            collector,
          );
          if (!layerComp) {
            return failResult(collector);
          }

          oldest.remainingQty -= takeQty;
          oldest.remainingValue -= layerCost.costPaisa;
          subtractComponentMapInto(oldest.components, layerComp);
          if (oldest.remainingQty === 0n) {
            pool.fifoLayers.shift();
          }
          pool.precisionDriftAbsorbedPaisa += layerCost.driftAbsorbed;
          consumedValueTotal += layerCost.costPaisa;
          addComponentMapInto(consumedComponentsTotal, layerComp);
          remainingToIssue -= takeQty;
        }
      } else {
        // MOVING_WEIGHTED_AVERAGE or SPECIFIC_IDENTIFICATION_BATCH
        const exhaustingPool = ev.qtyScaled === pool.runningQty;
        const poolCost = computePoolIssueCost(
          pool.runningValue,
          pool.runningQty,
          ev.qtyScaled,
          policy,
          'movements',
          ev.eventId,
          collector,
        );
        if (!poolCost) {
          return failResult(collector);
        }
        const poolComp = consumeComponentsProportionally(
          pool.components,
          pool.runningValue,
          poolCost.costPaisa,
          exhaustingPool,
          policy.explicitRoundingMode,
          policy.residualPolicy,
          'movements',
          ev.eventId,
          collector,
        );
        if (!poolComp) {
          return failResult(collector);
        }
        pool.precisionDriftAbsorbedPaisa += poolCost.driftAbsorbed;
        consumedValueTotal = poolCost.costPaisa;
        addComponentMapInto(consumedComponentsTotal, poolComp);
      }

      if (consumedValueTotal > pool.runningValue && pool.runningValue >= 0n) {
        collector.add(
          InventoryValuationFindingCode.NegativeRunningValue,
          'critical',
          'movements',
          ev.eventId,
          `Outflow value (${consumedValueTotal.toString()}) exceeds pool value (${pool.runningValue.toString()}).`,
        );
        return failResult(collector);
      }

      pool.totalOutflowQty += ev.qtyScaled;
      pool.totalOutflowValue += consumedValueTotal;
      pool.runningQty -= ev.qtyScaled;
      pool.runningValue -= consumedValueTotal;
      subtractComponentMapInto(pool.components, consumedComponentsTotal);

      if (
        ev.kind === ValuationMovementKind.TransferOut &&
        ev.transferContinuityId
      ) {
        if (transferOutCosts.has(ev.transferContinuityId)) {
          collector.add(
            InventoryValuationFindingCode.DuplicateIdentifier,
            'critical',
            'movements.transferContinuityId',
            ev.eventId,
            `Duplicate TRANSFER_OUT for transferContinuityId "${ev.transferContinuityId}".`,
          );
          return failResult(collector);
        }
        transferOutCosts.set(ev.transferContinuityId, {
          qtyScaled: ev.qtyScaled,
          valuePaisa: consumedValueTotal,
          components: cloneComponentMap(consumedComponentsTotal),
          sourcePoolKey: ev.poolKey,
        });
      }
    }
  }

  // 12. Optional physical snapshot comparison (reports unvalued stock separately!)
  const seenPhysicalLineIds = new Set<string>();
  const physicalLinesByBatch = new Map<
    string,
    { batchId: BatchId | null; qty: bigint }
  >();
  let totalPhysicalQty: bigint | null = null;

  if (physicalLinesInput !== null) {
    totalPhysicalQty = 0n;
    for (let i = 0; i < physicalLinesInput.length; i++) {
      const raw = physicalLinesInput[i];
      const fp = `request.physicalSnapshotLines[${i}]`;
      const lineId = validateSafeId(raw.lineId, `${fp}.lineId`, null, collector);
      if (!lineId) return failResult(collector);
      if (seenPhysicalLineIds.has(lineId)) {
        collector.add(
          InventoryValuationFindingCode.DuplicateIdentifier,
          'critical',
          `${fp}.lineId`,
          lineId,
          `Duplicate physical snapshot lineId "${lineId}".`,
        );
        return failResult(collector);
      }
      seenPhysicalLineIds.add(lineId);

      if (raw.tenantId !== tenantId) {
        collector.add(
          InventoryValuationFindingCode.CrossTenantContext,
          'critical',
          `${fp}.tenantId`,
          lineId,
          'Physical snapshot line tenantId does not match auth_token TenantContext.',
        );
        return failResult(collector);
      }
      if (raw.baseUnitId !== policy.baseUnitId) {
        collector.add(
          InventoryValuationFindingCode.UnitMismatch,
          'critical',
          `${fp}.baseUnitId`,
          lineId,
          `Physical snapshot line unit "${raw.baseUnitId}" does not match policy baseUnitId "${policy.baseUnitId}".`,
        );
        return failResult(collector);
      }
      const productId = validateSafeId(raw.productId, `${fp}.productId`, lineId, collector);
      if (!productId) return failResult(collector);
      const attr = normalizeWarehouseAndBatch(
        raw.warehouseId,
        raw.batchId,
        fp,
        lineId,
      );
      if (!attr) return failResult(collector);

      const physQty = parseStrictScaledQuantity(
        raw.physicalQuantityScaled,
        true,
        `${fp}.physicalQuantityScaled`,
        lineId,
        collector,
      );
      if (physQty === null) return failResult(collector);
      totalPhysicalQty += physQty;

      const poolKey = makePoolKey(
        policy.costPoolGranularity,
        productId,
        attr.warehouseId,
        attr.batchId,
      );
      const pool = getOrCreatePool(
        pools,
        poolKey,
        productId as ProductId,
        raw.baseUnitId as UnitId,
        attr.warehouseId,
        attr.batchId,
      );
      pool.physicalQty = (pool.physicalQty ?? 0n) + physQty;
      pool.hasPhysicalLine = true;

      if (policy.method !== CostingMethodId.SpecificIdentificationBatch) {
        const bKey = attr.batchId ?? 'UNBATCHED';
        const prev = physicalLinesByBatch.get(bKey);
        if (prev) {
          prev.qty += physQty;
        } else {
          physicalLinesByBatch.set(bKey, { batchId: attr.batchId, qty: physQty });
        }
      }
    }
  }

  // 13. Build immutable pool valuations & exact reconciliation checks
  const sortedPools = [...pools.values()].sort((a, b) =>
    compareUtf16(a.poolKey, b.poolKey),
  );

  const poolValuations: InventoryPoolValuation[] = [];
  let sumOpeningQty = 0n;
  let sumOpeningVal = 0n;
  let sumInflowQty = 0n;
  let sumInflowVal = 0n;
  let sumOutflowQty = 0n;
  let sumOutflowVal = 0n;
  let sumValuedQty = 0n;
  let sumValuedVal = 0n;
  let sumUnvaluedQty = 0n;
  let sumDrift = 0n;
  const globalComponents = emptyComponentMap();
  let allQtyReconcile = true;
  let allValReconcile = true;
  let allCompMatch = true;
  let valuedPoolCount = 0;
  let partiallyValuedPoolCount = 0;
  let unvaluedPoolCount = 0;

  const productAgg = new Map<
    string,
    {
      productId: ProductId;
      baseUnitId: UnitId;
      poolCount: number;
      valuedQty: bigint;
      unvaluedQty: bigint;
      valuedVal: bigint;
      components: ComponentMap;
    }
  >();
  const whAgg = new Map<
    string,
    {
      warehouseId: WarehouseId | null;
      attributionLabel: string;
      poolCount: number;
      valuedQty: bigint;
      unvaluedQty: bigint;
      valuedVal: bigint;
      components: ComponentMap;
    }
  >();
  const batchValuations: BatchValuationRollup[] = [];

  for (const pool of sortedPools) {
    const expectedQty = pool.openingQty + pool.totalInflowQty - pool.totalOutflowQty;
    const expectedVal = pool.openingValue + pool.totalInflowValue - pool.totalOutflowValue;
    const qtyOk = expectedQty === pool.runningQty;
    const valOk = expectedVal === pool.runningValue;
    const compSum = sumComponentMap(pool.components);
    const compOk = compSum === pool.runningValue;
    if (!qtyOk) allQtyReconcile = false;
    if (!valOk) allValReconcile = false;
    if (!compOk) allCompMatch = false;

    let unvaluedQty = 0n;
    let excessValuedQty = 0n;
    if (pool.hasPhysicalLine && pool.physicalQty !== null) {
      if (pool.physicalQty > pool.runningQty) {
        unvaluedQty = pool.physicalQty - pool.runningQty;
        collector.add(
          InventoryValuationFindingCode.UnvaluedPhysicalStock,
          'warning',
          'physicalSnapshotLines',
          pool.poolKey,
          `Pool "${pool.poolKey}" has ${unvaluedQty.toString()} scaled units of physical stock without verified cost basis; NEVER assigned zero cost.`,
        );
      } else if (pool.runningQty > pool.physicalQty) {
        excessValuedQty = pool.runningQty - pool.physicalQty;
      }
    }

    let status: ValuationLineStatus;
    if (!pool.hasSufficientHistory || (pool.runningQty === 0n && unvaluedQty > 0n)) {
      status = ValuationLineStatus.Unvalued;
      unvaluedPoolCount += 1;
    } else if (unvaluedQty > 0n || pool.hasUnvaluedEvent) {
      status = ValuationLineStatus.PartiallyValued;
      partiallyValuedPoolCount += 1;
      collector.add(
        InventoryValuationFindingCode.PartiallyValuedPool,
        'warning',
        'poolValuations',
        pool.poolKey,
        `Pool "${pool.poolKey}" is only partially valued.`,
      );
    } else {
      status = ValuationLineStatus.Valued;
      valuedPoolCount += 1;
    }

    if (pool.precisionDriftAbsorbedPaisa !== 0n) {
      collector.add(
        InventoryValuationFindingCode.PrecisionDriftAbsorbed,
        'info',
        'poolValuations',
        pool.poolKey,
        `Pool "${pool.poolKey}" absorbed ${pool.precisionDriftAbsorbedPaisa.toString()} paisa of explicit rounding drift.`,
      );
    }

    const compTotals = makeComponentTotals(pool.components);
    const openLayers: PoolValuationLayerSnapshot[] = pool.fifoLayers.map((l) =>
      Object.freeze({
        layerEventId: l.layerEventId,
        ledgerSequence: l.ledgerSequence,
        effectiveAt: l.effectiveAt,
        batchId: l.batchId,
        sourceRefId: l.sourceRefId,
        remainingQuantity: makeNormalizedQuantity(l.remainingQty),
        remainingValue: makeNormalizedPaisa(l.remainingValue),
        unitCostRational: makeExactRationalUnitCost(
          l.remainingValue,
          l.remainingQty,
        ),
        physicalFefoOrderRank: l.physicalFefoOrderRank,
      }),
    );

    poolValuations.push(
      Object.freeze({
        poolKey: pool.poolKey,
        method: policy.method,
        granularity: policy.costPoolGranularity,
        productId: pool.productId,
        baseUnitId: pool.baseUnitId,
        warehouseId: pool.warehouseId,
        batchId: pool.batchId,
        status,
        openingQuantity: makeNormalizedQuantity(pool.openingQty),
        openingValue: makeNormalizedPaisa(pool.openingValue),
        totalInflowQuantity: makeNormalizedQuantity(pool.totalInflowQty),
        totalInflowValue: makeNormalizedPaisa(pool.totalInflowValue),
        totalOutflowQuantity: makeNormalizedQuantity(pool.totalOutflowQty),
        totalOutflowValue: makeNormalizedPaisa(pool.totalOutflowValue),
        endingValuedQuantity: makeNormalizedQuantity(pool.runningQty),
        endingValuedValue: makeNormalizedPaisa(pool.runningValue),
        physicalQuantity:
          pool.physicalQty === null
            ? null
            : makeNormalizedQuantity(pool.physicalQty),
        unvaluedQuantity: makeNormalizedQuantity(unvaluedQty),
        excessValuedOverPhysicalQuantity: makeNormalizedQuantity(excessValuedQty),
        unitCostRational: makeExactRationalUnitCost(
          pool.runningValue,
          pool.runningQty,
        ),
        componentTotals: compTotals,
        openFifoLayers: Object.freeze(openLayers),
        precisionDriftAbsorbedPaisa: makeNormalizedPaisa(
          pool.precisionDriftAbsorbedPaisa,
        ),
        fefoDivergenceObserved: pool.fefoDivergenceObserved,
        quantityReconciles: qtyOk,
        valueReconciles: valOk,
        hasSufficientHistory: pool.hasSufficientHistory,
      }),
    );

    sumOpeningQty += pool.openingQty;
    sumOpeningVal += pool.openingValue;
    sumInflowQty += pool.totalInflowQty;
    sumInflowVal += pool.totalInflowValue;
    sumOutflowQty += pool.totalOutflowQty;
    sumOutflowVal += pool.totalOutflowValue;
    sumValuedQty += pool.runningQty;
    sumValuedVal += pool.runningValue;
    sumUnvaluedQty += unvaluedQty;
    sumDrift += pool.precisionDriftAbsorbedPaisa;
    addComponentMapInto(globalComponents, pool.components);

    // Product rollup
    const pAgg = productAgg.get(pool.productId) ?? {
      productId: pool.productId,
      baseUnitId: pool.baseUnitId,
      poolCount: 0,
      valuedQty: 0n,
      unvaluedQty: 0n,
      valuedVal: 0n,
      components: emptyComponentMap(),
    };
    pAgg.poolCount += 1;
    pAgg.valuedQty += pool.runningQty;
    pAgg.unvaluedQty += unvaluedQty;
    pAgg.valuedVal += pool.runningValue;
    addComponentMapInto(pAgg.components, pool.components);
    productAgg.set(pool.productId, pAgg);

    // Warehouse rollup
    const wKey = pool.warehouseId ?? 'UNASSIGNED_TENANT_GLOBAL';
    const wAgg = whAgg.get(wKey) ?? {
      warehouseId: pool.warehouseId,
      attributionLabel: wKey,
      poolCount: 0,
      valuedQty: 0n,
      unvaluedQty: 0n,
      valuedVal: 0n,
      components: emptyComponentMap(),
    };
    wAgg.poolCount += 1;
    wAgg.valuedQty += pool.runningQty;
    wAgg.unvaluedQty += unvaluedQty;
    wAgg.valuedVal += pool.runningValue;
    addComponentMapInto(wAgg.components, pool.components);
    whAgg.set(wKey, wAgg);

    if (policy.method === CostingMethodId.SpecificIdentificationBatch) {
      batchValuations.push(
        Object.freeze({
          batchId: pool.batchId,
          batchLabel: pool.batchId ?? 'UNBATCHED',
          attributionBasis: 'BATCH_SPECIFIC_COST_POOL',
          status,
          valuedQuantity: makeNormalizedQuantity(pool.runningQty),
          unvaluedQuantity: makeNormalizedQuantity(unvaluedQty),
          valuedAmount: makeNormalizedPaisa(pool.runningValue),
          componentTotals: compTotals,
        }),
      );
    }
  }

  // For pooled FIFO/MWA methods, never fabricate batch-specific valuations
  if (policy.method !== CostingMethodId.SpecificIdentificationBatch) {
    const sortedBatchKeys = [...physicalLinesByBatch.keys()].sort(compareUtf16);
    for (const bk of sortedBatchKeys) {
      const entry = physicalLinesByBatch.get(bk)!;
      batchValuations.push(
        Object.freeze({
          batchId: entry.batchId,
          batchLabel: bk,
          attributionBasis: 'METHOD_POOLED_NOT_BATCH_SPECIFIC',
          status: ValuationLineStatus.Unvalued,
          valuedQuantity: makeNormalizedQuantity(0n),
          unvaluedQuantity: makeNormalizedQuantity(entry.qty),
          valuedAmount: null,
          componentTotals: null,
        }),
      );
    }
  }

  const productRollups: ProductValuationRollup[] = [...productAgg.values()]
    .sort((a, b) => compareUtf16(a.productId, b.productId))
    .map((p) => {
      const st =
        p.valuedQty === 0n && p.unvaluedQty > 0n
          ? ValuationLineStatus.Unvalued
          : p.unvaluedQty > 0n
            ? ValuationLineStatus.PartiallyValued
            : ValuationLineStatus.Valued;
      return Object.freeze({
        productId: p.productId,
        baseUnitId: p.baseUnitId,
        status: st,
        poolCount: p.poolCount,
        valuedQuantity: makeNormalizedQuantity(p.valuedQty),
        unvaluedQuantity: makeNormalizedQuantity(p.unvaluedQty),
        valuedAmount: makeNormalizedPaisa(p.valuedVal),
        componentTotals: makeComponentTotals(p.components),
        unitCostRational: makeExactRationalUnitCost(p.valuedVal, p.valuedQty),
      });
    });

  const warehouseRollups: WarehouseValuationRollup[] = [...whAgg.values()]
    .sort((a, b) => compareUtf16(a.attributionLabel, b.attributionLabel))
    .map((w) => {
      const st =
        w.valuedQty === 0n && w.unvaluedQty > 0n
          ? ValuationLineStatus.Unvalued
          : w.unvaluedQty > 0n
            ? ValuationLineStatus.PartiallyValued
            : ValuationLineStatus.Valued;
      return Object.freeze({
        warehouseId: w.warehouseId,
        attributionLabel: w.attributionLabel,
        status: st,
        poolCount: w.poolCount,
        valuedQuantity: makeNormalizedQuantity(w.valuedQty),
        unvaluedQuantity: makeNormalizedQuantity(w.unvaluedQty),
        valuedAmount: makeNormalizedPaisa(w.valuedVal),
        componentTotals: makeComponentTotals(w.components),
      });
    });

  const totalAccountedQty = sumValuedQty + sumUnvaluedQty;
  const coverageBps =
    totalAccountedQty === 0n
      ? unvaluedPoolCount > 0
        ? 0n
        : BASIS_POINTS_SCALE
      : (sumValuedQty * BASIS_POINTS_SCALE) / totalAccountedQty;
  const coverageStatus: ValuationCoverageStatus =
    coverageBps === BASIS_POINTS_SCALE && unvaluedPoolCount === 0 && partiallyValuedPoolCount === 0
      ? ValuationCoverageStatus.Full
      : coverageBps === 0n
        ? ValuationCoverageStatus.None
        : ValuationCoverageStatus.Partial;

  const reconciliation: InventoryValuationReconciliationSummary = Object.freeze({
    method: policy.method,
    methodContractVersion: policy.methodContractVersion,
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    granularity: policy.costPoolGranularity,
    currency: SUPPORTED_COST_CURRENCY,
    quantityScale: QUANTITY_SCALE,
    poolCount: poolValuations.length,
    valuedPoolCount,
    partiallyValuedPoolCount,
    unvaluedPoolCount,
    coverageStatus,
    coverageBasisPoints: coverageBps.toString(),
    totalOpeningQuantity: makeNormalizedQuantity(sumOpeningQty),
    totalOpeningValue: makeNormalizedPaisa(sumOpeningVal),
    totalInflowQuantity: makeNormalizedQuantity(sumInflowQty),
    totalInflowValue: makeNormalizedPaisa(sumInflowVal),
    totalOutflowQuantity: makeNormalizedQuantity(sumOutflowQty),
    totalOutflowValue: makeNormalizedPaisa(sumOutflowVal),
    totalValuedQuantity: makeNormalizedQuantity(sumValuedQty),
    totalValuedValue: makeNormalizedPaisa(sumValuedVal),
    totalUnvaluedQuantity: makeNormalizedQuantity(sumUnvaluedQty),
    totalPhysicalQuantity:
      totalPhysicalQty === null ? null : makeNormalizedQuantity(totalPhysicalQty),
    totalComponentBreakdown: makeComponentTotals(globalComponents),
    totalPrecisionDriftAbsorbed: makeNormalizedPaisa(sumDrift),
    allPoolsReconcileQuantity: allQtyReconcile,
    allPoolsReconcileValue: allValReconcile,
    allComponentSumsMatch: allCompMatch,
    fefoDivergenceCount,
    zeroCostAssignedToUnvaluedStock: false,
    cogsComputed: false,
    grossMarginComputed: false,
  });

  const valuation: InventoryValuationOutput = Object.freeze({
    schemaVersion: INVENTORY_VALUATION_SCHEMA_VERSION,
    snapshotId,
    tenantId,
    tenantIdentitySource: 'auth_token',
    currency: SUPPORTED_COST_CURRENCY,
    evaluatedAt,
    method: policy.method,
    methodContractVersion: policy.methodContractVersion,
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    poolGranularity: policy.costPoolGranularity,
    unitCostPrecisionStrategy: policy.unitCostPrecisionStrategy,
    explicitUnitCostDecimalPlaces: policy.explicitUnitCostDecimalPlaces,
    explicitRoundingMode: policy.explicitRoundingMode,
    residualPolicy: policy.residualPolicy,
    poolValuations: Object.freeze(poolValuations),
    productRollups: Object.freeze(productRollups),
    warehouseRollups: Object.freeze(warehouseRollups),
    batchRollups: Object.freeze(batchValuations),
    reconciliation,
    unresolvedOwnerDecisions: COSTING_POLICY_OWNER_DECISIONS,
    nonClaims: INVENTORY_VALUATION_NON_CLAIMS,
  });

  const { findings, truncatedFindingCount } = collector.toResult();
  return deepFreeze({
    ok: !collector.hasFatal(),
    valuation: collector.hasCritical() ? null : valuation,
    findings,
    truncatedFindingCount,
    nonClaims: INVENTORY_VALUATION_NON_CLAIMS,
  });
}

export function serializeInventoryValuationForJson(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}
