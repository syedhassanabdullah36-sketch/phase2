/**
 * P3.9.9 — Pure, Deterministic, Non-Persistent COGS & Gross Margin Intelligence Engine.
 *
 * STRICT SCOPE & BOUNDARIES:
 * - Pure, immutable, deterministic, non-persistent calculation engine over
 *   verified caller-supplied sales/invoice lines, explicit returns/adjustments,
 *   and verified P3.9.8 inventory valuation/COGS attribution evidence.
 * - Reuses P3.3–P3.9.8 authorities without duplicating or modifying them.
 * - Uses exact BigInt arithmetic exclusively (zero floating-point math).
 * - Preserves costing-method identity (`FIFO_FINANCIAL`,
 *   `MOVING_WEIGHTED_AVERAGE`, `SPECIFIC_IDENTIFICATION_BATCH`) and full
 *   valuation provenance without selecting or activating any permanent policy.
 * - Computes gross profit and gross margin ONLY when both revenue and COGS
 *   evidence are complete, verified, fresh, non-conflicting, and properly
 *   attributed. Missing values are NEVER treated as zero.
 * - ZERO persistence, DB, ORM, migrations, APIs, UI, background jobs,
 *   financial journals, ledger posting, stock mutation, accounting entries,
 *   tax inference, discount allocation inference, or free-goods valuation.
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
  type NormalizedPaisaAmount,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  CostingMethodId,
  CostPoolGranularity,
  METHOD_CONTRACT_VERSIONS,
} from './costingPolicyArchitecture.ts';
import type { CostLayerCostComponentCategory } from './costLayerHistory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
  type NormalizedEvidenceQuantity,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  COST_COMPONENT_CATEGORIES,
  INVENTORY_VALUATION_SCHEMA_VERSION,
  ValuationLineStatus,
  type InventoryValuationOutput,
} from './inventoryValuationEngine.ts';
import {
  RoundingMode,
  asPaisa,
  paisaToDecimalString,
  serializePaisa,
} from './money.ts';
import { EvidenceCondition } from './planningContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const COGS_GROSS_MARGIN_SCHEMA_VERSION = 'p3.9.9.v1' as const;

const BASIS_POINTS_SCALE = 10_000n;
const MAX_QUANTITY_SCALED = MAX_COST_PAISA;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
const SAFE_POOL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@|-]{0,255}$/;
const STRICT_INT_PATTERN = /^-?\d+$/;
const STRICT_NON_NEG_INT_PATTERN = /^\d+$/;
const COMPONENT_CATEGORY_SET: ReadonlySet<string> = new Set(COST_COMPONENT_CATEGORIES);

export interface CogsGrossMarginNonClaims {
  readonly schemaVersion: typeof COGS_GROSS_MARGIN_SCHEMA_VERSION;
  readonly isProductionActivated: false;
  readonly isPermanentPolicySelected: false;
  readonly isPersisted: false;
  readonly isAuthoritativeSalesLedger: false;
  readonly isAuthoritativeFinancialLedger: false;
  readonly isFinancialPosting: false;
  readonly isJournalEntryGenerated: false;
  readonly isZeroAssignedToMissingRevenueOrCost: false;
  readonly isTaxTreatmentInferred: false;
  readonly isDiscountAllocationInferred: false;
  readonly isFreeGoodsValued: false;
  readonly isBatchAuthority: false;
  readonly isWarehouseAuthority: false;
  readonly isValuationAuthority: false;
  readonly canMutateLedger: false;
  readonly canMutateStock: false;
  readonly canMutateCostLayers: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const COGS_GROSS_MARGIN_NON_CLAIMS: CogsGrossMarginNonClaims =
  Object.freeze({
    schemaVersion: COGS_GROSS_MARGIN_SCHEMA_VERSION,
    isProductionActivated: false,
    isPermanentPolicySelected: false,
    isPersisted: false,
    isAuthoritativeSalesLedger: false,
    isAuthoritativeFinancialLedger: false,
    isFinancialPosting: false,
    isJournalEntryGenerated: false,
    isZeroAssignedToMissingRevenueOrCost: false,
    isTaxTreatmentInferred: false,
    isDiscountAllocationInferred: false,
    isFreeGoodsValued: false,
    isBatchAuthority: false,
    isWarehouseAuthority: false,
    isValuationAuthority: false,
    canMutateLedger: false,
    canMutateStock: false,
    canMutateCostLayers: false,
    warehousePostingEnabled: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

// ---------------------------------------------------------------------------
// Enums & Finding Codes
// ---------------------------------------------------------------------------

export type RevenueAdjustmentKind =
  | 'TRADE_DISCOUNT'
  | 'PROMOTIONAL_SCHEME'
  | 'REBATE'
  | 'PRICE_CORRECTION';

export type SalesTaxTreatmentStatus =
  | 'EXCLUDED_SALES_TAX'
  | 'INCLUDED_SALES_TAX'
  | 'UNKNOWN'
  | 'NOT_PROVIDED'
  | 'NOT_APPLICABLE';

export enum LineCogsStatus {
  Full = 'FULL',
  Partial = 'PARTIAL',
  Unavailable = 'UNAVAILABLE',
}

export enum LineRevenueStatus {
  Available = 'AVAILABLE',
  Unavailable = 'UNAVAILABLE',
}

export enum MarginAvailabilityStatus {
  Available = 'AVAILABLE',
  Unavailable = 'UNAVAILABLE',
}

export type MarginUnavailableReason =
  | 'MISSING_REVENUE_EVIDENCE'
  | 'MISSING_COGS_EVIDENCE'
  | 'PARTIAL_COGS_COVERAGE'
  | 'UNVALUED_INVENTORY_POOL'
  | 'PARTIALLY_VALUED_INVENTORY_POOL'
  | 'UNMATCHED_SALES_QUANTITY'
  | 'INCOMPLETE_RETURN_REVERSAL'
  | 'STALE_EVIDENCE'
  | 'UNVERIFIED_EVIDENCE'
  | 'CONFLICTING_EVIDENCE'
  | 'TAX_TREATMENT_AMBIGUOUS'
  | 'NON_POSITIVE_NET_REVENUE'
  | 'MISSING_ROUNDING_MODE'
  | 'METHOD_POOLED_NOT_BATCH_SPECIFIC'
  | 'ROLLUP_CONTAINS_UNAVAILABLE_LINES';

export type CogsFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export enum CogsMarginFindingCode {
  MalformedInput = 'COGS_MALFORMED_INPUT',
  UnsafeObjectStructure = 'COGS_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'COGS_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'COGS_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'COGS_COLLECTION_LIMIT_EXCEEDED',
  ActivationForbidden = 'COGS_ACTIVATION_FORBIDDEN',
  InvalidPolicy = 'COGS_INVALID_POLICY',
  SchemaVersionMismatch = 'COGS_SCHEMA_VERSION_MISMATCH',
  MethodContractVersionMismatch = 'COGS_METHOD_CONTRACT_VERSION_MISMATCH',
  UnsupportedMethod = 'COGS_UNSUPPORTED_METHOD',
  PolicyMismatch = 'COGS_POLICY_MISMATCH',
  MissingTenantContext = 'COGS_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'COGS_UNTRUSTED_TENANT_CONTEXT',
  CrossTenantContext = 'COGS_CROSS_TENANT_CONTEXT',
  UnverifiableWarehouseAccess = 'COGS_UNVERIFIABLE_WAREHOUSE_ACCESS',
  UnauthorizedWarehouseAccess = 'COGS_UNAUTHORIZED_WAREHOUSE_ACCESS',
  InvalidTimestamp = 'COGS_INVALID_TIMESTAMP',
  InvalidIdentifier = 'COGS_INVALID_IDENTIFIER',
  DuplicateIdentifier = 'COGS_DUPLICATE_IDENTIFIER',
  DuplicateAdjustment = 'COGS_DUPLICATE_ADJUSTMENT',
  CurrencyMismatch = 'COGS_CURRENCY_MISMATCH',
  UnitMismatch = 'COGS_UNIT_MISMATCH',
  InvalidQuantity = 'COGS_INVALID_QUANTITY',
  InvalidMonetaryAmount = 'COGS_INVALID_MONETARY_AMOUNT',
  OverflowDetected = 'COGS_OVERFLOW_DETECTED',
  MissingBatchIdentity = 'COGS_MISSING_BATCH_IDENTITY',
  FreeGoodsPolicyBlocked = 'COGS_FREE_GOODS_POLICY_BLOCKED',
  TaxTreatmentAmbiguous = 'COGS_TAX_TREATMENT_AMBIGUOUS',
  DiscountPolicyBlocked = 'COGS_DISCOUNT_POLICY_BLOCKED',
  ReturnPolicyBlocked = 'COGS_RETURN_POLICY_BLOCKED',
  InvalidReturnLink = 'COGS_INVALID_RETURN_LINK',
  ReturnQuantityExceeded = 'COGS_RETURN_QUANTITY_EXCEEDED',
  IncompleteReturnReversal = 'COGS_INCOMPLETE_RETURN_REVERSAL',
  OrphanCogsAttribution = 'COGS_ORPHAN_ATTRIBUTION',
  QuantityMismatch = 'COGS_QUANTITY_MISMATCH',
  AttributionMismatch = 'COGS_ATTRIBUTION_MISMATCH',
  ComponentSumMismatch = 'COGS_COMPONENT_SUM_MISMATCH',
  MissingRevenueEvidence = 'COGS_MISSING_REVENUE_EVIDENCE',
  MissingCogsEvidence = 'COGS_MISSING_COGS_EVIDENCE',
  PartialCogsEvidence = 'COGS_PARTIAL_COGS_EVIDENCE',
  StaleEvidence = 'COGS_STALE_EVIDENCE',
  UnverifiedEvidence = 'COGS_UNVERIFIED_EVIDENCE',
  ConflictingEvidence = 'COGS_CONFLICTING_EVIDENCE',
  UnvaluedInventorySource = 'COGS_UNVALUED_INVENTORY_SOURCE',
  EmptySnapshot = 'COGS_EMPTY_SNAPSHOT',
  MarginUnavailable = 'COGS_MARGIN_UNAVAILABLE',
}

export interface CogsMarginFinding {
  readonly code: CogsMarginFindingCode;
  readonly severity: CogsFindingSeverity;
  readonly field: string;
  readonly recordId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// Input Contracts (Caller-Supplied Evidence Only)
// ---------------------------------------------------------------------------

export interface CogsMarginPolicyEnvelope {
  readonly policyId: string;
  readonly policyVersion: string;
  readonly currency: SupportedCostCurrency;
  readonly baseUnitId: string;
  readonly method: CostingMethodId;
  readonly methodContractVersion: string;
  readonly costPoolGranularity: CostPoolGranularity;
  readonly roundingMode: RoundingMode | null;
  readonly freeGoodsPolicy: 'UNCONFIGURED_REJECT';
  readonly taxTreatmentPolicy:
    | 'UNCONFIGURED_REJECT'
    | 'EXCLUDE_EXPLICIT_TAX_FROM_REVENUE';
  readonly discountPolicy:
    | 'UNCONFIGURED_REJECT'
    | 'REQUIRE_EXPLICIT_LINE_ALLOCATION';
  readonly returnPolicy:
    | 'UNCONFIGURED_REJECT'
    | 'REQUIRE_ORIGINAL_INVOICE_LINE_LINK';
  readonly tenantId?: string | null;
  /** Must strictly remain `false` in P3.9.9. */
  readonly isActivated: false;
}

export interface RawRevenueAdjustmentInput {
  readonly adjustmentId: string;
  readonly kind: RevenueAdjustmentKind | string;
  readonly amountPaisaInteger: string;
  readonly currency: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly isAuthorizedByPolicy: boolean;
}

export interface RawSalesInvoiceLine {
  readonly invoiceLineId: string;
  readonly invoiceId: string;
  readonly orderRefId: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly soldQuantityScaled: string;
  /** `null` = missing revenue evidence (NEVER coerced to zero). */
  readonly grossLineRevenuePaisaInteger: string | null;
  readonly currency: string;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly isFreeGoodsScheme?: boolean;
  readonly isConflictingEvidence?: boolean;
  readonly taxAmountPaisaInteger?: string | null;
  readonly taxTreatmentStatus?: SalesTaxTreatmentStatus | string | null;
  readonly adjustments?: readonly RawRevenueAdjustmentInput[] | null;
}

export interface RawSalesReturnLine {
  readonly returnLineId: string;
  readonly originalInvoiceLineId: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly returnedQuantityScaled: string;
  readonly revenueReversalPaisaInteger: string | null;
  readonly cogsReversalPaisaInteger: string | null;
  readonly currency: string;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly isConflictingEvidence?: boolean;
}

export interface RawCogsAttributionLine {
  readonly attributionId: string;
  readonly invoiceLineId: string;
  readonly valuationSnapshotId: string;
  readonly valuationSchemaVersion: string;
  readonly method: CostingMethodId | string;
  readonly methodContractVersion: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly poolKey: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly costedQuantityScaled: string;
  /** `null` = missing cost evidence (NEVER coerced to zero). */
  readonly cogsAmountPaisaInteger: string | null;
  readonly currency: string;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly componentBreakdown?: Partial<
    Record<CostLayerCostComponentCategory, string>
  > | null;
  readonly isConflictingEvidence?: boolean;
}

export interface CogsGrossMarginRequest {
  readonly runId: string;
  readonly policyEnvelope: CogsMarginPolicyEnvelope;
  readonly invoiceLines: readonly RawSalesInvoiceLine[];
  readonly returnLines?: readonly RawSalesReturnLine[] | null;
  readonly cogsAttributions: readonly RawCogsAttributionLine[];
  /** Optional read-only P3.9.8 valuation snapshot cross-check (never mutated). */
  readonly valuationOutput?: InventoryValuationOutput | null;
}

export interface CogsGrossMarginOptions {
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly referenceTime: string;
  readonly maxAgeMs: number;
  readonly allowLegacyUnassignedAccess?: boolean;
}

// ---------------------------------------------------------------------------
// Output Contracts (Immutable, JSON-Safe, Exact BigInt)
// ---------------------------------------------------------------------------

export interface CogsComponentBreakdown {
  readonly source_purchase: NormalizedPaisaAmount;
  readonly freight_handling: NormalizedPaisaAmount;
  readonly trade_discount_rebate: NormalizedPaisaAmount;
  readonly non_recoverable_tax: NormalizedPaisaAmount;
  readonly total: NormalizedPaisaAmount;
  readonly sumMatchesTotal: boolean;
}

export interface EvaluatedSalesLineMargin {
  readonly invoiceLineId: string;
  readonly invoiceId: string;
  readonly orderRefId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId | null;
  readonly batchId: BatchId | null;
  readonly soldQuantity: NormalizedEvidenceQuantity;
  readonly returnedQuantity: NormalizedEvidenceQuantity;
  readonly netSoldQuantity: NormalizedEvidenceQuantity;
  readonly costedQuantity: NormalizedEvidenceQuantity;
  readonly unmatchedSoldQuantity: NormalizedEvidenceQuantity;
  readonly revenueStatus: LineRevenueStatus;
  readonly cogsStatus: LineCogsStatus;
  readonly marginStatus: MarginAvailabilityStatus;
  readonly grossRevenue: NormalizedPaisaAmount | null;
  readonly netAdjustments: NormalizedPaisaAmount;
  readonly returnRevenueReversal: NormalizedPaisaAmount | null;
  readonly netRevenue: NormalizedPaisaAmount | null;
  readonly grossCogs: NormalizedPaisaAmount | null;
  readonly returnCogsReversal: NormalizedPaisaAmount | null;
  readonly netCogs: NormalizedPaisaAmount | null;
  readonly grossProfit: NormalizedPaisaAmount | null;
  /** Exact integer basis points (e.g., 2500 = 25.00%) or `null` when unavailable. */
  readonly grossMarginBasisPoints: string | null;
  readonly valuationProvenanceIds: readonly string[];
  readonly valuationSnapshotIds: readonly string[];
  readonly componentBreakdown: CogsComponentBreakdown | null;
  readonly marginUnavailableReasons: readonly MarginUnavailableReason[];
}

export interface CogsMarginRollup {
  readonly key: string;
  readonly label: string;
  readonly attributionBasis:
    | 'DIRECT_VERIFIED_ATTRIBUTION'
    | 'BATCH_SPECIFIC_COST_POOL'
    | 'METHOD_POOLED_NOT_BATCH_SPECIFIC';
  readonly lineCount: number;
  readonly availableMarginLineCount: number;
  readonly unavailableMarginLineCount: number;
  readonly netSoldQuantity: NormalizedEvidenceQuantity;
  readonly costedQuantity: NormalizedEvidenceQuantity;
  readonly unmatchedSoldQuantity: NormalizedEvidenceQuantity;
  readonly revenueStatus: LineRevenueStatus;
  readonly cogsStatus: LineCogsStatus;
  readonly marginStatus: MarginAvailabilityStatus;
  readonly netRevenue: NormalizedPaisaAmount | null;
  readonly netCogs: NormalizedPaisaAmount | null;
  readonly grossProfit: NormalizedPaisaAmount | null;
  readonly grossMarginBasisPoints: string | null;
  readonly availableRevenueSubtotal: NormalizedPaisaAmount;
  readonly availableCogsSubtotal: NormalizedPaisaAmount;
  readonly unavailableReasons: readonly MarginUnavailableReason[];
}

export interface CogsGrossMarginReconciliationSummary {
  readonly method: CostingMethodId;
  readonly methodContractVersion: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly granularity: CostPoolGranularity;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
  readonly invoiceLineCount: number;
  readonly returnLineCount: number;
  readonly cogsAttributionCount: number;
  readonly revenueAvailableLineCount: number;
  readonly cogsFullLineCount: number;
  readonly cogsPartialLineCount: number;
  readonly cogsUnavailableLineCount: number;
  readonly marginAvailableLineCount: number;
  readonly marginUnavailableLineCount: number;
  readonly totalSoldQuantity: NormalizedEvidenceQuantity;
  readonly totalReturnedQuantity: NormalizedEvidenceQuantity;
  readonly totalNetSoldQuantity: NormalizedEvidenceQuantity;
  readonly totalCostedQuantity: NormalizedEvidenceQuantity;
  readonly totalUnmatchedSoldQuantity: NormalizedEvidenceQuantity;
  readonly revenueCoverageBasisPoints: string;
  readonly cogsCoverageBasisPoints: string;
  readonly availableRevenueSubtotal: NormalizedPaisaAmount;
  readonly availableCogsSubtotal: NormalizedPaisaAmount;
  readonly aggregateMarginStatus: MarginAvailabilityStatus;
  readonly aggregateNetRevenue: NormalizedPaisaAmount | null;
  readonly aggregateNetCogs: NormalizedPaisaAmount | null;
  readonly aggregateGrossProfit: NormalizedPaisaAmount | null;
  readonly aggregateGrossMarginBasisPoints: string | null;
  readonly aggregateUnavailableReasons: readonly MarginUnavailableReason[];
  readonly valuationSnapshotVerified: boolean;
  readonly allQuantityAccountingReconciles: boolean;
  readonly missingValuesTreatedAsZero: false;
}

export interface CogsGrossMarginOutput {
  readonly schemaVersion: typeof COGS_GROSS_MARGIN_SCHEMA_VERSION;
  readonly runId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly currency: SupportedCostCurrency;
  readonly evaluatedAt: NormalizedTimestamp;
  readonly method: CostingMethodId;
  readonly methodContractVersion: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly poolGranularity: CostPoolGranularity;
  readonly roundingMode: RoundingMode | null;
  readonly lineEvaluations: readonly EvaluatedSalesLineMargin[];
  readonly productRollups: readonly CogsMarginRollup[];
  readonly warehouseRollups: readonly CogsMarginRollup[];
  readonly batchRollups: readonly CogsMarginRollup[];
  readonly reconciliation: CogsGrossMarginReconciliationSummary;
  readonly nonClaims: CogsGrossMarginNonClaims;
}

export interface CogsGrossMarginResult {
  readonly ok: boolean;
  readonly report: CogsGrossMarginOutput | null;
  readonly findings: readonly CogsMarginFinding[];
  readonly truncatedFindingCount: number;
  readonly nonClaims: CogsGrossMarginNonClaims;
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

function emptyComponents(): ComponentMap {
  return {
    source_purchase: 0n,
    freight_handling: 0n,
    trade_discount_rebate: 0n,
    non_recoverable_tax: 0n,
  };
}

function addComponentsInto(target: ComponentMap, src: ComponentMap): void {
  target.source_purchase += src.source_purchase;
  target.freight_handling += src.freight_handling;
  target.trade_discount_rebate += src.trade_discount_rebate;
  target.non_recoverable_tax += src.non_recoverable_tax;
}

function sumComponents(c: ComponentMap): bigint {
  return (
    c.source_purchase +
    c.freight_handling +
    c.trade_discount_rebate +
    c.non_recoverable_tax
  );
}

function compareUtf16(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function absBigInt(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function divideWithRounding(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode,
): bigint {
  const q = numerator / denominator;
  const r = numerator % denominator;
  if (r === 0n) return q;
  if (mode === RoundingMode.Trunc) return q;
  if (mode === RoundingMode.Floor) return numerator < 0n ? q - 1n : q;
  return absBigInt(r) * 2n >= denominator ? (numerator < 0n ? q - 1n : q + 1n) : q;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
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

function makeNormalizedQuantity(scaled: bigint): NormalizedEvidenceQuantity {
  const neg = scaled < 0n;
  const abs = absBigInt(scaled);
  const whole = abs / QUANTITY_SCALE_BIGINT;
  const frac = (abs % QUANTITY_SCALE_BIGINT).toString().padStart(3, '0');
  return Object.freeze({
    scaledInteger: scaled.toString(),
    scale: QUANTITY_SCALE,
    decimalString: `${neg ? '-' : ''}${whole}.${frac}`,
    isExplicitZero: scaled === 0n,
  });
}

function makeComponentBreakdown(c: ComponentMap, expected: bigint): CogsComponentBreakdown {
  const total = sumComponents(c);
  return Object.freeze({
    source_purchase: makeNormalizedPaisa(c.source_purchase),
    freight_handling: makeNormalizedPaisa(c.freight_handling),
    trade_discount_rebate: makeNormalizedPaisa(c.trade_discount_rebate),
    non_recoverable_tax: makeNormalizedPaisa(c.non_recoverable_tax),
    total: makeNormalizedPaisa(total),
    sumMatchesTotal: total === expected,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

class FindingCollector {
  private readonly items: CogsMarginFinding[] = [];
  private truncated = 0;

  add(
    code: CogsMarginFindingCode,
    severity: CogsFindingSeverity,
    field: string,
    recordId: string | null,
    explanation: string,
  ): void {
    if (this.items.length < MAX_COST_EVIDENCE_FINDINGS) {
      this.items.push(Object.freeze({ code, severity, field, recordId, explanation }));
    } else {
      this.truncated += 1;
    }
  }

  hasCritical(): boolean {
    return this.items.some((f) => f.severity === 'critical');
  }

  hasFatal(): boolean {
    return this.items.some((f) => f.severity === 'critical' || f.severity === 'error');
  }

  toResult(): { findings: readonly CogsMarginFinding[]; truncatedFindingCount: number } {
    const sorted = [...this.items].sort(
      (a, b) =>
        compareUtf16(a.code, b.code) ||
        compareUtf16(a.field, b.field) ||
        compareUtf16(a.recordId ?? '', b.recordId ?? '') ||
        compareUtf16(a.explanation, b.explanation),
    );
    return { findings: Object.freeze(sorted), truncatedFindingCount: this.truncated };
  }
}

function failResult(collector: FindingCollector): CogsGrossMarginResult {
  const { findings, truncatedFindingCount } = collector.toResult();
  return deepFreeze({
    ok: false,
    report: null,
    findings,
    truncatedFindingCount,
    nonClaims: COGS_GROSS_MARGIN_NON_CLAIMS,
  });
}

function inspectObjectGraph(root: unknown, collector: FindingCollector): boolean {
  const seen = new WeakSet<object>();
  let nodeCount = 0;
  const visit = (value: unknown, depth: number, path: string): boolean => {
    nodeCount += 1;
    if (nodeCount > MAX_COST_EVIDENCE_TOTAL_NODES) {
      collector.add(CogsMarginFindingCode.StructureLimitExceeded, 'critical', path, null, `Node budget ${MAX_COST_EVIDENCE_TOTAL_NODES} exceeded.`);
      return false;
    }
    if (depth > MAX_COST_EVIDENCE_NESTING_DEPTH) {
      collector.add(CogsMarginFindingCode.StructureLimitExceeded, 'critical', path, null, `Depth limit ${MAX_COST_EVIDENCE_NESTING_DEPTH} exceeded.`);
      return false;
    }
    if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint') {
      return true;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        collector.add(CogsMarginFindingCode.MalformedInput, 'critical', path, null, 'Non-finite number is forbidden.');
        return false;
      }
      return true;
    }
    if (typeof value !== 'object') {
      collector.add(CogsMarginFindingCode.UnsafeObjectStructure, 'critical', path, null, `Unsupported value type "${typeof value}".`);
      return false;
    }
    if (seen.has(value)) {
      collector.add(CogsMarginFindingCode.UnsafeObjectStructure, 'critical', path, null, 'Circular reference detected.');
      return false;
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        if (value.length > MAX_COST_EVIDENCE_COLLECTION_SIZE) {
          collector.add(CogsMarginFindingCode.CollectionLimitExceeded, 'critical', path, null, `Array length exceeds ${MAX_COST_EVIDENCE_COLLECTION_SIZE}.`);
          return false;
        }
        for (let i = 0; i < value.length; i++) {
          const desc = Object.getOwnPropertyDescriptor(value, String(i));
          if (desc && (desc.get || desc.set)) {
            collector.add(CogsMarginFindingCode.UnsafeObjectStructure, 'critical', `${path}[${i}]`, null, 'Accessor property forbidden.');
            return false;
          }
          if (!visit(value[i], depth + 1, `${path}[${i}]`)) return false;
        }
        return true;
      }
      if (!isPlainObject(value)) {
        collector.add(CogsMarginFindingCode.UnsafeObjectStructure, 'critical', path, null, 'Non-plain object/class instance forbidden.');
        return false;
      }
      for (const key of Object.getOwnPropertyNames(value)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          collector.add(CogsMarginFindingCode.PrototypePollutionKey, 'critical', `${path}.${key}`, null, `Prototype-pollution key "${key}" forbidden.`);
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (desc && (desc.get || desc.set)) {
          collector.add(CogsMarginFindingCode.UnsafeObjectStructure, 'critical', `${path}.${key}`, null, 'Accessor property forbidden.');
          return false;
        }
        if (!visit(value[key], depth + 1, `${path}.${key}`)) return false;
      }
      return true;
    } finally {
      seen.delete(value);
    }
  };
  return visit(root, 0, '$');
}

function validateSafeId(
  raw: unknown,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): string | null {
  if (typeof raw !== 'string' || raw.trim() !== raw || raw.length === 0 || raw.length > MAX_COST_TEXT_FIELD_LENGTH || !SAFE_ID_PATTERN.test(raw)) {
    collector.add(CogsMarginFindingCode.InvalidIdentifier, 'critical', field, recordId, `Invalid identifier for ${field}.`);
    return null;
  }
  return raw;
}

function parseQuantity(
  raw: unknown,
  allowZero: boolean,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): bigint | null {
  if (typeof raw !== 'string' || !STRICT_NON_NEG_INT_PATTERN.test(raw)) {
    collector.add(CogsMarginFindingCode.InvalidQuantity, 'critical', field, recordId, 'Expected non-negative integer scaled quantity string.');
    return null;
  }
  const v = BigInt(raw);
  if (!allowZero && v === 0n) {
    collector.add(CogsMarginFindingCode.InvalidQuantity, 'critical', field, recordId, 'Quantity must be strictly positive.');
    return null;
  }
  if (v > MAX_QUANTITY_SCALED) {
    collector.add(CogsMarginFindingCode.OverflowDetected, 'critical', field, recordId, 'Scaled quantity exceeds safe bound.');
    return null;
  }
  return v;
}

function parsePaisa(
  raw: unknown,
  allowNegative: boolean,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): bigint | null {
  if (typeof raw !== 'string' || !STRICT_INT_PATTERN.test(raw)) {
    collector.add(CogsMarginFindingCode.InvalidMonetaryAmount, 'critical', field, recordId, 'Expected exact integer paisa string.');
    return null;
  }
  const v = BigInt(raw);
  if (!allowNegative && v < 0n) {
    collector.add(CogsMarginFindingCode.InvalidMonetaryAmount, 'critical', field, recordId, 'Monetary amount must be non-negative.');
    return null;
  }
  if (absBigInt(v) > MAX_COST_PAISA) {
    collector.add(CogsMarginFindingCode.OverflowDetected, 'critical', field, recordId, 'Monetary amount exceeds safe bound.');
    return null;
  }
  return v;
}

function validateWarehouseGrant(
  warehouseId: WarehouseId | null,
  grant: WarehouseAccessGrant | null | undefined,
  tenantId: TenantId,
  field: string,
  recordId: string,
  collector: FindingCollector,
): boolean {
  if (warehouseId === null) return true;
  if (!grant) {
    collector.add(CogsMarginFindingCode.UnverifiableWarehouseAccess, 'critical', field, recordId, `Missing WarehouseAccessGrant for warehouse "${warehouseId}".`);
    return false;
  }
  if (grant.tenantId !== tenantId) {
    collector.add(CogsMarginFindingCode.CrossTenantContext, 'critical', field, recordId, 'WarehouseAccessGrant tenantId mismatch.');
    return false;
  }
  if (grant.status !== 'explicit_allowlist') {
    collector.add(CogsMarginFindingCode.UnverifiableWarehouseAccess, 'critical', field, recordId, `WarehouseAccessGrant status "${grant.status}" denies access.`);
    return false;
  }
  if (!grant.allowedWarehouseIds.includes(warehouseId)) {
    collector.add(CogsMarginFindingCode.UnauthorizedWarehouseAccess, 'critical', field, recordId, `Warehouse "${warehouseId}" not in allowlist.`);
    return false;
  }
  return true;
}

function addReason(list: MarginUnavailableReason[], reason: MarginUnavailableReason): void {
  if (!list.includes(reason)) list.push(reason);
}

const VALID_ADJUSTMENT_KINDS: ReadonlySet<string> = new Set([
  'TRADE_DISCOUNT',
  'PROMOTIONAL_SCHEME',
  'REBATE',
  'PRICE_CORRECTION',
]);

const VALID_TAX_STATUSES: ReadonlySet<string> = new Set([
  'EXCLUDED_SALES_TAX',
  'INCLUDED_SALES_TAX',
  'UNKNOWN',
  'NOT_PROVIDED',
  'NOT_APPLICABLE',
]);

const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set([
  RoundingMode.HalfUp,
  RoundingMode.Floor,
  RoundingMode.Trunc,
]);

const VALID_CONDITIONS: ReadonlySet<string> = new Set(Object.values(EvidenceCondition));

// ---------------------------------------------------------------------------
// Main Evaluation Entry Point
// ---------------------------------------------------------------------------

export function evaluateCogsAndGrossMargin(
  request: CogsGrossMarginRequest,
  options: CogsGrossMarginOptions,
): CogsGrossMarginResult {
  const collector = new FindingCollector();

  // 1. Structural hardening
  if (!isPlainObject(request) || !isPlainObject(options)) {
    collector.add(CogsMarginFindingCode.MalformedInput, 'critical', '$', null, 'Request and options must be plain objects.');
    return failResult(collector);
  }
  if (!inspectObjectGraph(request, collector) || !inspectObjectGraph(options, collector)) {
    return failResult(collector);
  }

  // 2. Verified TenantContext (auth_token + strict_row_scoped only)
  const tc = options.tenantContext;
  if (!isPlainObject(tc)) {
    collector.add(CogsMarginFindingCode.MissingTenantContext, 'critical', 'options.tenantContext', null, 'Verified TenantContext is required.');
    return failResult(collector);
  }
  if (tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped') {
    collector.add(CogsMarginFindingCode.UntrustedTenantContext, 'critical', 'options.tenantContext.source', null, 'TenantContext source must be "auth_token" with strict_row_scoped isolation.');
    return failResult(collector);
  }
  const tenantIdStr = validateSafeId(tc.tenantId, 'options.tenantContext.tenantId', null, collector);
  if (!tenantIdStr) return failResult(collector);
  const tenantId = tenantIdStr as TenantId;

  // 3. Explicit referenceTime & maxAgeMs (zero Date.now())
  const refParsed = parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime');
  if (!refParsed.valid) {
    collector.add(CogsMarginFindingCode.InvalidTimestamp, 'critical', 'options.referenceTime', null, refParsed.explanation);
    return failResult(collector);
  }
  const evaluatedAt = refParsed.value;
  if (typeof options.maxAgeMs !== 'number' || !Number.isInteger(options.maxAgeMs) || options.maxAgeMs < 0) {
    collector.add(CogsMarginFindingCode.MalformedInput, 'critical', 'options.maxAgeMs', null, 'maxAgeMs must be a non-negative integer.');
    return failResult(collector);
  }
  const maxAgeMs = options.maxAgeMs;
  const grant = options.warehouseAccessGrant ?? null;

  // 4. Policy envelope validation (never activate policy!)
  const runId = validateSafeId(request.runId, 'request.runId', null, collector);
  const env = request.policyEnvelope;
  if (!runId || !isPlainObject(env)) {
    collector.add(CogsMarginFindingCode.InvalidPolicy, 'critical', 'request.policyEnvelope', null, 'Explicit policyEnvelope is required.');
    return failResult(collector);
  }
  if (env.isActivated !== false) {
    collector.add(CogsMarginFindingCode.ActivationForbidden, 'critical', 'request.policyEnvelope.isActivated', null, 'Policy activation is forbidden in P3.9.9.');
    return failResult(collector);
  }
  const policyId = validateSafeId(env.policyId, 'policyEnvelope.policyId', null, collector);
  const policyVersion = validateSafeId(env.policyVersion, 'policyEnvelope.policyVersion', null, collector);
  const baseUnitId = validateSafeId(env.baseUnitId, 'policyEnvelope.baseUnitId', null, collector);
  if (!policyId || !policyVersion || !baseUnitId) return failResult(collector);

  if (env.tenantId !== undefined && env.tenantId !== null && env.tenantId !== tenantId) {
    collector.add(CogsMarginFindingCode.CrossTenantContext, 'critical', 'policyEnvelope.tenantId', policyId, 'Policy tenantId mismatch.');
    return failResult(collector);
  }
  if (env.currency !== SUPPORTED_COST_CURRENCY) {
    collector.add(CogsMarginFindingCode.CurrencyMismatch, 'critical', 'policyEnvelope.currency', policyId, `Only ${SUPPORTED_COST_CURRENCY} is supported.`);
    return failResult(collector);
  }
  const method = env.method;
  if (
    method !== CostingMethodId.FifoFinancial &&
    method !== CostingMethodId.MovingWeightedAverage &&
    method !== CostingMethodId.SpecificIdentificationBatch
  ) {
    collector.add(CogsMarginFindingCode.UnsupportedMethod, 'critical', 'policyEnvelope.method', policyId, `Unsupported costing method "${String(method)}".`);
    return failResult(collector);
  }
  const expectedMethodVer = METHOD_CONTRACT_VERSIONS[method];
  if (env.methodContractVersion !== expectedMethodVer) {
    collector.add(CogsMarginFindingCode.MethodContractVersionMismatch, 'critical', 'policyEnvelope.methodContractVersion', policyId, `Expected methodContractVersion "${expectedMethodVer}".`);
    return failResult(collector);
  }
  const granularity = env.costPoolGranularity;
  if (
    (method === CostingMethodId.SpecificIdentificationBatch && granularity !== CostPoolGranularity.PerWarehousePerBatch) ||
    (method !== CostingMethodId.SpecificIdentificationBatch &&
      granularity !== CostPoolGranularity.TenantGlobal &&
      granularity !== CostPoolGranularity.PerWarehouse)
  ) {
    collector.add(CogsMarginFindingCode.InvalidPolicy, 'critical', 'policyEnvelope.costPoolGranularity', policyId, `Granularity "${String(granularity)}" invalid for method "${method}".`);
    return failResult(collector);
  }
  if (env.roundingMode !== null && (typeof env.roundingMode !== 'string' || !VALID_ROUNDING_MODES.has(env.roundingMode))) {
    collector.add(CogsMarginFindingCode.InvalidPolicy, 'critical', 'policyEnvelope.roundingMode', policyId, 'Invalid roundingMode.');
    return failResult(collector);
  }
  if (env.freeGoodsPolicy !== 'UNCONFIGURED_REJECT') {
    collector.add(CogsMarginFindingCode.FreeGoodsPolicyBlocked, 'critical', 'policyEnvelope.freeGoodsPolicy', policyId, 'Free-goods valuation remains blocked pending OD-05.');
    return failResult(collector);
  }
  if (env.taxTreatmentPolicy !== 'UNCONFIGURED_REJECT' && env.taxTreatmentPolicy !== 'EXCLUDE_EXPLICIT_TAX_FROM_REVENUE') {
    collector.add(CogsMarginFindingCode.TaxTreatmentAmbiguous, 'critical', 'policyEnvelope.taxTreatmentPolicy', policyId, 'Invalid taxTreatmentPolicy.');
    return failResult(collector);
  }
  if (env.discountPolicy !== 'UNCONFIGURED_REJECT' && env.discountPolicy !== 'REQUIRE_EXPLICIT_LINE_ALLOCATION') {
    collector.add(CogsMarginFindingCode.DiscountPolicyBlocked, 'critical', 'policyEnvelope.discountPolicy', policyId, 'Invalid discountPolicy.');
    return failResult(collector);
  }
  if (env.returnPolicy !== 'UNCONFIGURED_REJECT' && env.returnPolicy !== 'REQUIRE_ORIGINAL_INVOICE_LINE_LINK') {
    collector.add(CogsMarginFindingCode.ReturnPolicyBlocked, 'critical', 'policyEnvelope.returnPolicy', policyId, 'Invalid returnPolicy.');
    return failResult(collector);
  }

  // 5. Optional read-only P3.9.8 valuation snapshot cross-check
  const valuationOutput = request.valuationOutput ?? null;
  let valuationSnapshotVerified = false;
  const poolStatusByKey = new Map<string, ValuationLineStatus>();
  if (valuationOutput !== null) {
    if (valuationOutput.schemaVersion !== INVENTORY_VALUATION_SCHEMA_VERSION) {
      collector.add(CogsMarginFindingCode.SchemaVersionMismatch, 'critical', 'valuationOutput.schemaVersion', valuationOutput.snapshotId, `Expected P3.9.8 schemaVersion "${INVENTORY_VALUATION_SCHEMA_VERSION}".`);
      return failResult(collector);
    }
    if (valuationOutput.tenantId !== tenantId) {
      collector.add(CogsMarginFindingCode.CrossTenantContext, 'critical', 'valuationOutput.tenantId', valuationOutput.snapshotId, 'valuationOutput tenantId mismatch.');
      return failResult(collector);
    }
    if (
      valuationOutput.currency !== env.currency ||
      valuationOutput.method !== method ||
      valuationOutput.methodContractVersion !== expectedMethodVer ||
      valuationOutput.policyId !== policyId ||
      valuationOutput.policyVersion !== policyVersion ||
      valuationOutput.poolGranularity !== granularity
    ) {
      collector.add(CogsMarginFindingCode.PolicyMismatch, 'critical', 'valuationOutput', valuationOutput.snapshotId, 'valuationOutput method/policy/granularity/currency mismatches request policyEnvelope.');
      return failResult(collector);
    }
    for (const pv of valuationOutput.poolValuations) {
      poolStatusByKey.set(pv.poolKey, pv.status);
    }
    valuationSnapshotVerified = true;
  }

  // 6. Collections validation
  if (!Array.isArray(request.invoiceLines) || !Array.isArray(request.cogsAttributions)) {
    collector.add(CogsMarginFindingCode.MalformedInput, 'critical', 'request', runId, 'invoiceLines and cogsAttributions must be arrays.');
    return failResult(collector);
  }
  const returnLinesInput = request.returnLines ?? [];
  if (!Array.isArray(returnLinesInput)) {
    collector.add(CogsMarginFindingCode.MalformedInput, 'critical', 'request.returnLines', runId, 'returnLines must be an array when supplied.');
    return failResult(collector);
  }
  if (request.invoiceLines.length === 0) {
    collector.add(CogsMarginFindingCode.EmptySnapshot, 'error', 'request.invoiceLines', runId, 'At least one invoice line is required.');
    return failResult(collector);
  }

  const normalizeAttribution = (
    rawWh: unknown,
    rawBatch: unknown,
    fp: string,
    recId: string,
  ): { warehouseId: WarehouseId | null; batchId: BatchId | null } | null => {
    let warehouseId: WarehouseId | null = null;
    if (rawWh !== null && rawWh !== undefined) {
      const whRes = validateWarehouseAttributionRef({ tenantId, warehouseId: rawWh });
      if (!whRes.valid) {
        collector.add(CogsMarginFindingCode.InvalidIdentifier, 'critical', `${fp}.warehouseId`, recId, whRes.message);
        return null;
      }
      warehouseId = whRes.value.warehouseId;
      if (!validateWarehouseGrant(warehouseId, grant, tenantId, `${fp}.warehouseId`, recId, collector)) {
        return null;
      }
    } else if (granularity !== CostPoolGranularity.TenantGlobal) {
      collector.add(CogsMarginFindingCode.InvalidIdentifier, 'critical', `${fp}.warehouseId`, recId, `${granularity} requires explicit warehouseId.`);
      return null;
    }

    let batchId: BatchId | null = null;
    if (rawBatch !== null && rawBatch !== undefined) {
      const bRes = validateBatchIdentifierStrict(rawBatch, `${fp}.batchId`);
      if (!bRes.valid) {
        collector.add(CogsMarginFindingCode.InvalidIdentifier, 'critical', `${fp}.batchId`, recId, bRes.message);
        return null;
      }
      batchId = bRes.value as BatchId;
    } else if (method === CostingMethodId.SpecificIdentificationBatch) {
      collector.add(CogsMarginFindingCode.MissingBatchIdentity, 'critical', `${fp}.batchId`, recId, 'SPECIFIC_IDENTIFICATION_BATCH strictly requires verified batchId.');
      return null;
    }
    return { warehouseId, batchId };
  };

  // 7. Parse invoice lines
  interface ParsedInvoice {
    invoiceLineId: string;
    invoiceId: string;
    orderRefId: string;
    productId: ProductId;
    baseUnitId: UnitId;
    warehouseId: WarehouseId | null;
    batchId: BatchId | null;
    soldQty: bigint;
    grossRevenue: bigint | null;
    netAdjustments: bigint;
    reasons: MarginUnavailableReason[];
    revenueOk: boolean;
  }

  const seenInvoiceLineIds = new Set<string>();
  const seenAdjustmentIds = new Set<string>();
  const invoicesById = new Map<string, ParsedInvoice>();

  for (let i = 0; i < request.invoiceLines.length; i++) {
    const raw = request.invoiceLines[i];
    const fp = `invoiceLines[${i}]`;
    const invoiceLineId = validateSafeId(raw.invoiceLineId, `${fp}.invoiceLineId`, null, collector);
    if (!invoiceLineId) return failResult(collector);
    if (seenInvoiceLineIds.has(invoiceLineId)) {
      collector.add(CogsMarginFindingCode.DuplicateIdentifier, 'critical', `${fp}.invoiceLineId`, invoiceLineId, `Duplicate invoiceLineId "${invoiceLineId}".`);
      return failResult(collector);
    }
    seenInvoiceLineIds.add(invoiceLineId);

    const invoiceId = validateSafeId(raw.invoiceId, `${fp}.invoiceId`, invoiceLineId, collector);
    const orderRefId = validateSafeId(raw.orderRefId, `${fp}.orderRefId`, invoiceLineId, collector);
    const productId = validateSafeId(raw.productId, `${fp}.productId`, invoiceLineId, collector);
    const lineUnit = validateSafeId(raw.baseUnitId, `${fp}.baseUnitId`, invoiceLineId, collector);
    const sourceRefId = validateSafeId(raw.sourceRefId, `${fp}.sourceRefId`, invoiceLineId, collector);
    if (!invoiceId || !orderRefId || !productId || !lineUnit || !sourceRefId) return failResult(collector);

    if (raw.tenantId !== tenantId) {
      collector.add(CogsMarginFindingCode.CrossTenantContext, 'critical', `${fp}.tenantId`, invoiceLineId, 'Invoice line tenantId mismatch.');
      return failResult(collector);
    }
    if (raw.currency !== env.currency) {
      collector.add(CogsMarginFindingCode.CurrencyMismatch, 'critical', `${fp}.currency`, invoiceLineId, 'Invoice line currency mismatch.');
      return failResult(collector);
    }
    if (lineUnit !== baseUnitId) {
      collector.add(CogsMarginFindingCode.UnitMismatch, 'critical', `${fp}.baseUnitId`, invoiceLineId, 'Invoice line unit mismatch.');
      return failResult(collector);
    }
    if (raw.isFreeGoodsScheme === true) {
      collector.add(CogsMarginFindingCode.FreeGoodsPolicyBlocked, 'critical', `${fp}.isFreeGoodsScheme`, invoiceLineId, 'Free-goods schemes are blocked pending OD-05.');
      return failResult(collector);
    }

    const attr = normalizeAttribution(raw.warehouseId, raw.batchId, fp, invoiceLineId);
    if (!attr) return failResult(collector);

    const eff = parseStrictIsoTimestamp(raw.effectiveAt, `${fp}.effectiveAt`);
    const rec = parseStrictIsoTimestamp(raw.recordedAt, `${fp}.recordedAt`);
    if (!eff.valid || !rec.valid) {
      collector.add(CogsMarginFindingCode.InvalidTimestamp, 'critical', fp, invoiceLineId, 'Invalid ISO-8601 timestamp.');
      return failResult(collector);
    }
    if (!VALID_CONDITIONS.has(raw.condition)) {
      collector.add(CogsMarginFindingCode.MalformedInput, 'critical', `${fp}.condition`, invoiceLineId, 'Invalid evidence condition.');
      return failResult(collector);
    }

    const soldQty = parseQuantity(raw.soldQuantityScaled, false, `${fp}.soldQuantityScaled`, invoiceLineId, collector);
    if (soldQty === null) return failResult(collector);

    const reasons: MarginUnavailableReason[] = [];
    let revenueOk = true;

    if (raw.isConflictingEvidence === true) {
      collector.add(CogsMarginFindingCode.ConflictingEvidence, 'error', fp, invoiceLineId, 'Conflicting invoice line evidence.');
      addReason(reasons, 'CONFLICTING_EVIDENCE');
      revenueOk = false;
    }
    if (raw.condition !== EvidenceCondition.Verified) {
      collector.add(CogsMarginFindingCode.UnverifiedEvidence, 'error', fp, invoiceLineId, `Invoice line condition is "${raw.condition}".`);
      addReason(reasons, 'UNVERIFIED_EVIDENCE');
      revenueOk = false;
    }
    if (evaluatedAt.epochMs - eff.value.epochMs > maxAgeMs || evaluatedAt.epochMs - rec.value.epochMs > maxAgeMs) {
      collector.add(CogsMarginFindingCode.StaleEvidence, 'error', fp, invoiceLineId, `Invoice line exceeds maxAgeMs (${maxAgeMs}ms).`);
      addReason(reasons, 'STALE_EVIDENCE');
      revenueOk = false;
    }

    let grossRevenue: bigint | null = null;
    if (raw.grossLineRevenuePaisaInteger === null || raw.grossLineRevenuePaisaInteger === undefined) {
      collector.add(CogsMarginFindingCode.MissingRevenueEvidence, 'error', `${fp}.grossLineRevenuePaisaInteger`, invoiceLineId, 'Missing gross revenue evidence; never treated as zero.');
      addReason(reasons, 'MISSING_REVENUE_EVIDENCE');
      revenueOk = false;
    } else {
      grossRevenue = parsePaisa(raw.grossLineRevenuePaisaInteger, false, `${fp}.grossLineRevenuePaisaInteger`, invoiceLineId, collector);
      if (grossRevenue === null) return failResult(collector);
    }

    // Tax treatment strict checks (never infer!)
    const hasTaxAmt = raw.taxAmountPaisaInteger !== undefined && raw.taxAmountPaisaInteger !== null;
    let taxAmt = 0n;
    if (hasTaxAmt) {
      const parsedTax = parsePaisa(raw.taxAmountPaisaInteger, false, `${fp}.taxAmountPaisaInteger`, invoiceLineId, collector);
      if (parsedTax === null) return failResult(collector);
      taxAmt = parsedTax;
    }
    if (raw.taxTreatmentStatus !== undefined && raw.taxTreatmentStatus !== null) {
      if (typeof raw.taxTreatmentStatus !== 'string' || !VALID_TAX_STATUSES.has(raw.taxTreatmentStatus)) {
        collector.add(CogsMarginFindingCode.TaxTreatmentAmbiguous, 'critical', `${fp}.taxTreatmentStatus`, invoiceLineId, 'Invalid taxTreatmentStatus.');
        return failResult(collector);
      }
      if (
        raw.taxTreatmentStatus === 'UNKNOWN' ||
        raw.taxTreatmentStatus === 'NOT_PROVIDED' ||
        raw.taxTreatmentStatus === 'INCLUDED_SALES_TAX'
      ) {
        collector.add(CogsMarginFindingCode.TaxTreatmentAmbiguous, 'error', `${fp}.taxTreatmentStatus`, invoiceLineId, `Ambiguous/unconfigured tax treatment "${raw.taxTreatmentStatus}" — tax extraction never inferred.`);
        addReason(reasons, 'TAX_TREATMENT_AMBIGUOUS');
        revenueOk = false;
      } else if (
        raw.taxTreatmentStatus === 'EXCLUDED_SALES_TAX' &&
        taxAmt > 0n &&
        env.taxTreatmentPolicy !== 'EXCLUDE_EXPLICIT_TAX_FROM_REVENUE'
      ) {
        collector.add(CogsMarginFindingCode.TaxTreatmentAmbiguous, 'error', `${fp}.taxTreatmentStatus`, invoiceLineId, 'Excluded sales tax requires explicit taxTreatmentPolicy.');
        addReason(reasons, 'TAX_TREATMENT_AMBIGUOUS');
        revenueOk = false;
      }
    } else if (hasTaxAmt && taxAmt > 0n) {
      collector.add(CogsMarginFindingCode.TaxTreatmentAmbiguous, 'error', `${fp}.taxAmountPaisaInteger`, invoiceLineId, 'Non-zero tax amount without explicit taxTreatmentStatus.');
      addReason(reasons, 'TAX_TREATMENT_AMBIGUOUS');
      revenueOk = false;
    }

    // Explicit revenue adjustments (discounts, schemes, rebates, price corrections)
    let netAdjustments = 0n;
    if (raw.adjustments !== undefined && raw.adjustments !== null) {
      if (!Array.isArray(raw.adjustments)) {
        collector.add(CogsMarginFindingCode.MalformedInput, 'critical', `${fp}.adjustments`, invoiceLineId, 'adjustments must be an array.');
        return failResult(collector);
      }
      for (let j = 0; j < raw.adjustments.length; j++) {
        const adj = raw.adjustments[j];
        const afp = `${fp}.adjustments[${j}]`;
        if (!isPlainObject(adj)) {
          collector.add(CogsMarginFindingCode.MalformedInput, 'critical', afp, invoiceLineId, 'Adjustment must be a plain object.');
          return failResult(collector);
        }
        const adjId = validateSafeId(adj.adjustmentId, `${afp}.adjustmentId`, invoiceLineId, collector);
        const adjSrc = validateSafeId(adj.sourceRefId, `${afp}.sourceRefId`, invoiceLineId, collector);
        if (!adjId || !adjSrc) return failResult(collector);
        if (seenAdjustmentIds.has(adjId)) {
          collector.add(CogsMarginFindingCode.DuplicateAdjustment, 'critical', `${afp}.adjustmentId`, adjId, `Duplicate adjustmentId "${adjId}" (double-counting prevented).`);
          return failResult(collector);
        }
        seenAdjustmentIds.add(adjId);
        if (typeof adj.kind !== 'string' || !VALID_ADJUSTMENT_KINDS.has(adj.kind)) {
          collector.add(CogsMarginFindingCode.MalformedInput, 'critical', `${afp}.kind`, adjId, `Unsupported adjustment kind "${String(adj.kind)}".`);
          return failResult(collector);
        }
        if (adj.currency !== env.currency) {
          collector.add(CogsMarginFindingCode.CurrencyMismatch, 'critical', `${afp}.currency`, adjId, 'Adjustment currency mismatch.');
          return failResult(collector);
        }
        if (env.discountPolicy !== 'REQUIRE_EXPLICIT_LINE_ALLOCATION' || adj.isAuthorizedByPolicy !== true) {
          collector.add(CogsMarginFindingCode.DiscountPolicyBlocked, 'critical', afp, adjId, 'Revenue adjustment is unauthorized under current discountPolicy.');
          return failResult(collector);
        }
        if (adj.condition !== EvidenceCondition.Verified) {
          collector.add(CogsMarginFindingCode.UnverifiedEvidence, 'error', afp, adjId, 'Adjustment evidence must be verified.');
          addReason(reasons, 'UNVERIFIED_EVIDENCE');
          revenueOk = false;
        }
        const adjAmt = parsePaisa(adj.amountPaisaInteger, true, `${afp}.amountPaisaInteger`, adjId, collector);
        if (adjAmt === null) return failResult(collector);
        if ((adj.kind === 'TRADE_DISCOUNT' || adj.kind === 'PROMOTIONAL_SCHEME' || adj.kind === 'REBATE') && adjAmt > 0n) {
          collector.add(CogsMarginFindingCode.InvalidMonetaryAmount, 'critical', `${afp}.amountPaisaInteger`, adjId, `${adj.kind} adjustment must be zero or negative.`);
          return failResult(collector);
        }
        netAdjustments += adjAmt;
        if (absBigInt(netAdjustments) > MAX_COST_PAISA) {
          collector.add(CogsMarginFindingCode.OverflowDetected, 'critical', afp, adjId, 'Cumulative adjustments overflow safe bound.');
          return failResult(collector);
        }
      }
    }

    invoicesById.set(invoiceLineId, {
      invoiceLineId,
      invoiceId,
      orderRefId,
      productId: productId as ProductId,
      baseUnitId: lineUnit as UnitId,
      warehouseId: attr.warehouseId,
      batchId: attr.batchId,
      soldQty,
      grossRevenue,
      netAdjustments,
      reasons,
      revenueOk,
    });
  }

  // 8. Parse explicit returns (linked strictly to originalInvoiceLineId)
  const seenReturnIds = new Set<string>();
  const returnsByInvoiceLine = new Map<
    string,
    {
      qty: bigint;
      revReversal: bigint;
      cogsReversal: bigint;
      hasMissingRevReversal: boolean;
      hasMissingCogsReversal: boolean;
      hasBadEvidence: boolean;
    }
  >();

  for (let i = 0; i < returnLinesInput.length; i++) {
    const raw = returnLinesInput[i];
    const fp = `returnLines[${i}]`;
    const returnLineId = validateSafeId(raw.returnLineId, `${fp}.returnLineId`, null, collector);
    if (!returnLineId) return failResult(collector);
    if (seenReturnIds.has(returnLineId)) {
      collector.add(CogsMarginFindingCode.DuplicateIdentifier, 'critical', `${fp}.returnLineId`, returnLineId, `Duplicate returnLineId "${returnLineId}".`);
      return failResult(collector);
    }
    seenReturnIds.add(returnLineId);

    if (env.returnPolicy !== 'REQUIRE_ORIGINAL_INVOICE_LINE_LINK') {
      collector.add(CogsMarginFindingCode.ReturnPolicyBlocked, 'critical', fp, returnLineId, 'Returns blocked when returnPolicy is UNCONFIGURED_REJECT.');
      return failResult(collector);
    }
    const origId = validateSafeId(raw.originalInvoiceLineId, `${fp}.originalInvoiceLineId`, returnLineId, collector);
    const srcId = validateSafeId(raw.sourceRefId, `${fp}.sourceRefId`, returnLineId, collector);
    if (!origId || !srcId) return failResult(collector);
    const orig = invoicesById.get(origId);
    if (!orig) {
      collector.add(CogsMarginFindingCode.InvalidReturnLink, 'critical', `${fp}.originalInvoiceLineId`, returnLineId, `Return references unknown originalInvoiceLineId "${origId}".`);
      return failResult(collector);
    }
    if (raw.tenantId !== tenantId) {
      collector.add(CogsMarginFindingCode.CrossTenantContext, 'critical', `${fp}.tenantId`, returnLineId, 'Return tenantId mismatch.');
      return failResult(collector);
    }
    if (raw.currency !== env.currency) {
      collector.add(CogsMarginFindingCode.CurrencyMismatch, 'critical', `${fp}.currency`, returnLineId, 'Return currency mismatch.');
      return failResult(collector);
    }
    const attr = normalizeAttribution(raw.warehouseId, raw.batchId, fp, returnLineId);
    if (!attr) return failResult(collector);
    if (raw.productId !== orig.productId || raw.baseUnitId !== orig.baseUnitId || attr.warehouseId !== orig.warehouseId || attr.batchId !== orig.batchId) {
      collector.add(CogsMarginFindingCode.AttributionMismatch, 'critical', fp, returnLineId, 'Return attribution does not match original invoice line.');
      return failResult(collector);
    }
    const eff = parseStrictIsoTimestamp(raw.effectiveAt, `${fp}.effectiveAt`);
    const rec = parseStrictIsoTimestamp(raw.recordedAt, `${fp}.recordedAt`);
    if (!eff.valid || !rec.valid) {
      collector.add(CogsMarginFindingCode.InvalidTimestamp, 'critical', fp, returnLineId, 'Invalid return timestamp.');
      return failResult(collector);
    }
    const retQty = parseQuantity(raw.returnedQuantityScaled, false, `${fp}.returnedQuantityScaled`, returnLineId, collector);
    if (retQty === null) return failResult(collector);

    const acc = returnsByInvoiceLine.get(origId) ?? {
      qty: 0n,
      revReversal: 0n,
      cogsReversal: 0n,
      hasMissingRevReversal: false,
      hasMissingCogsReversal: false,
      hasBadEvidence: false,
    };
    acc.qty += retQty;
    if (acc.qty > orig.soldQty) {
      collector.add(CogsMarginFindingCode.ReturnQuantityExceeded, 'critical', fp, returnLineId, `Cumulative return quantity (${acc.qty.toString()}) exceeds sold quantity (${orig.soldQty.toString()}).`);
      return failResult(collector);
    }
    if (raw.condition !== EvidenceCondition.Verified || raw.isConflictingEvidence === true) {
      collector.add(CogsMarginFindingCode.ConflictingEvidence, 'error', fp, returnLineId, 'Return evidence is unverified or conflicting.');
      acc.hasBadEvidence = true;
    }
    if (raw.revenueReversalPaisaInteger === null || raw.revenueReversalPaisaInteger === undefined) {
      collector.add(CogsMarginFindingCode.IncompleteReturnReversal, 'error', `${fp}.revenueReversalPaisaInteger`, returnLineId, 'Missing return revenue reversal amount.');
      acc.hasMissingRevReversal = true;
    } else {
      const rv = parsePaisa(raw.revenueReversalPaisaInteger, false, `${fp}.revenueReversalPaisaInteger`, returnLineId, collector);
      if (rv === null) return failResult(collector);
      acc.revReversal += rv;
    }
    if (raw.cogsReversalPaisaInteger === null || raw.cogsReversalPaisaInteger === undefined) {
      collector.add(CogsMarginFindingCode.IncompleteReturnReversal, 'error', `${fp}.cogsReversalPaisaInteger`, returnLineId, 'Missing return COGS reversal amount.');
      acc.hasMissingCogsReversal = true;
    } else {
      const cv = parsePaisa(raw.cogsReversalPaisaInteger, false, `${fp}.cogsReversalPaisaInteger`, returnLineId, collector);
      if (cv === null) return failResult(collector);
      acc.cogsReversal += cv;
    }
    returnsByInvoiceLine.set(origId, acc);
  }

  // 9. Parse P3.9.8 COGS attribution lines
  const seenAttrIds = new Set<string>();
  const attrsByInvoiceLine = new Map<
    string,
    {
      qty: bigint;
      cost: bigint;
      hasMissingCost: boolean;
      hasBadEvidence: boolean;
      hasUnvaluedPool: boolean;
      hasPartiallyValuedPool: boolean;
      hasStale: boolean;
      hasConflict: boolean;
      components: ComponentMap;
      hasComponents: boolean;
      provenanceIds: string[];
      snapshotIds: string[];
    }
  >();

  for (let i = 0; i < request.cogsAttributions.length; i++) {
    const raw = request.cogsAttributions[i];
    const fp = `cogsAttributions[${i}]`;
    const attrId = validateSafeId(raw.attributionId, `${fp}.attributionId`, null, collector);
    if (!attrId) return failResult(collector);
    if (seenAttrIds.has(attrId)) {
      collector.add(CogsMarginFindingCode.DuplicateIdentifier, 'critical', `${fp}.attributionId`, attrId, `Duplicate attributionId "${attrId}".`);
      return failResult(collector);
    }
    seenAttrIds.add(attrId);

    const invId = validateSafeId(raw.invoiceLineId, `${fp}.invoiceLineId`, attrId, collector);
    const snapId = validateSafeId(raw.valuationSnapshotId, `${fp}.valuationSnapshotId`, attrId, collector);
    const poolKey =
      typeof raw.poolKey === 'string' &&
      raw.poolKey.trim() === raw.poolKey &&
      raw.poolKey.length > 0 &&
      raw.poolKey.length <= MAX_COST_TEXT_FIELD_LENGTH &&
      SAFE_POOL_KEY_PATTERN.test(raw.poolKey)
        ? raw.poolKey
        : null;
    if (!poolKey) {
      collector.add(CogsMarginFindingCode.InvalidIdentifier, 'critical', `${fp}.poolKey`, attrId, 'Invalid poolKey format.');
      return failResult(collector);
    }
    const srcId = validateSafeId(raw.sourceRefId, `${fp}.sourceRefId`, attrId, collector);
    if (!invId || !snapId || !poolKey || !srcId) return failResult(collector);

    const inv = invoicesById.get(invId);
    if (!inv) {
      collector.add(CogsMarginFindingCode.OrphanCogsAttribution, 'critical', `${fp}.invoiceLineId`, attrId, `COGS attribution references unknown invoiceLineId "${invId}".`);
      return failResult(collector);
    }
    if (raw.tenantId !== tenantId) {
      collector.add(CogsMarginFindingCode.CrossTenantContext, 'critical', `${fp}.tenantId`, attrId, 'COGS attribution tenantId mismatch.');
      return failResult(collector);
    }
    if (raw.valuationSchemaVersion !== INVENTORY_VALUATION_SCHEMA_VERSION) {
      collector.add(CogsMarginFindingCode.SchemaVersionMismatch, 'critical', `${fp}.valuationSchemaVersion`, attrId, `Expected P3.9.8 schemaVersion "${INVENTORY_VALUATION_SCHEMA_VERSION}".`);
      return failResult(collector);
    }
    if (
      raw.method !== method ||
      raw.methodContractVersion !== expectedMethodVer ||
      raw.policyId !== policyId ||
      raw.policyVersion !== policyVersion ||
      raw.currency !== env.currency
    ) {
      collector.add(CogsMarginFindingCode.PolicyMismatch, 'critical', fp, attrId, 'COGS attribution policy/method/version/currency mismatch.');
      return failResult(collector);
    }
    if (valuationOutput !== null && snapId !== valuationOutput.snapshotId) {
      collector.add(CogsMarginFindingCode.PolicyMismatch, 'critical', `${fp}.valuationSnapshotId`, attrId, 'COGS attribution valuationSnapshotId does not match supplied P3.9.8 valuationOutput.');
      return failResult(collector);
    }
    const attr = normalizeAttribution(raw.warehouseId, raw.batchId, fp, attrId);
    if (!attr) return failResult(collector);
    if (
      raw.productId !== inv.productId ||
      raw.baseUnitId !== inv.baseUnitId ||
      attr.warehouseId !== inv.warehouseId ||
      attr.batchId !== inv.batchId
    ) {
      collector.add(CogsMarginFindingCode.AttributionMismatch, 'critical', fp, attrId, 'COGS attribution product/unit/warehouse/batch mismatch with invoice line.');
      return failResult(collector);
    }
    const eff = parseStrictIsoTimestamp(raw.effectiveAt, `${fp}.effectiveAt`);
    const rec = parseStrictIsoTimestamp(raw.recordedAt, `${fp}.recordedAt`);
    if (!eff.valid || !rec.valid) {
      collector.add(CogsMarginFindingCode.InvalidTimestamp, 'critical', fp, attrId, 'Invalid attribution timestamp.');
      return failResult(collector);
    }
    const cQty = parseQuantity(raw.costedQuantityScaled, false, `${fp}.costedQuantityScaled`, attrId, collector);
    if (cQty === null) return failResult(collector);

    const bucket = attrsByInvoiceLine.get(invId) ?? {
      qty: 0n,
      cost: 0n,
      hasMissingCost: false,
      hasBadEvidence: false,
      hasUnvaluedPool: false,
      hasPartiallyValuedPool: false,
      hasStale: false,
      hasConflict: false,
      components: emptyComponents(),
      hasComponents: false,
      provenanceIds: [],
      snapshotIds: [],
    };
    bucket.qty += cQty;
    if (bucket.qty > inv.soldQty) {
      collector.add(CogsMarginFindingCode.QuantityMismatch, 'critical', fp, attrId, `Costed quantity (${bucket.qty.toString()}) exceeds sold quantity (${inv.soldQty.toString()}).`);
      return failResult(collector);
    }
    bucket.provenanceIds.push(attrId);
    if (!bucket.snapshotIds.includes(snapId)) bucket.snapshotIds.push(snapId);

    if (raw.condition !== EvidenceCondition.Verified) {
      collector.add(CogsMarginFindingCode.UnverifiedEvidence, 'error', fp, attrId, `COGS attribution condition is "${raw.condition}".`);
      bucket.hasBadEvidence = true;
    }
    if (raw.isConflictingEvidence === true) {
      collector.add(CogsMarginFindingCode.ConflictingEvidence, 'error', fp, attrId, 'Conflicting COGS attribution evidence.');
      bucket.hasConflict = true;
    }
    if (evaluatedAt.epochMs - eff.value.epochMs > maxAgeMs || evaluatedAt.epochMs - rec.value.epochMs > maxAgeMs) {
      collector.add(CogsMarginFindingCode.StaleEvidence, 'error', fp, attrId, `COGS attribution exceeds maxAgeMs (${maxAgeMs}ms).`);
      bucket.hasStale = true;
    }

    if (valuationOutput !== null) {
      const pStatus = poolStatusByKey.get(poolKey);
      if (pStatus === ValuationLineStatus.Unvalued) {
        collector.add(CogsMarginFindingCode.UnvaluedInventorySource, 'error', `${fp}.poolKey`, attrId, `Source P3.9.8 pool "${poolKey}" is UNVALUED.`);
        bucket.hasUnvaluedPool = true;
      } else if (pStatus === ValuationLineStatus.PartiallyValued) {
        collector.add(CogsMarginFindingCode.PartialCogsEvidence, 'warning', `${fp}.poolKey`, attrId, `Source P3.9.8 pool "${poolKey}" is PARTIALLY_VALUED.`);
        bucket.hasPartiallyValuedPool = true;
      }
    }

    if (raw.cogsAmountPaisaInteger === null || raw.cogsAmountPaisaInteger === undefined) {
      collector.add(CogsMarginFindingCode.MissingCogsEvidence, 'error', `${fp}.cogsAmountPaisaInteger`, attrId, 'Missing COGS amount; never treated as zero.');
      bucket.hasMissingCost = true;
    } else {
      const cAmt = parsePaisa(raw.cogsAmountPaisaInteger, false, `${fp}.cogsAmountPaisaInteger`, attrId, collector);
      if (cAmt === null) return failResult(collector);
      bucket.cost += cAmt;
      if (bucket.cost > MAX_COST_PAISA) {
        collector.add(CogsMarginFindingCode.OverflowDetected, 'critical', fp, attrId, 'Cumulative COGS exceeds safe bound.');
        return failResult(collector);
      }
      if (raw.componentBreakdown !== undefined && raw.componentBreakdown !== null) {
        if (!isPlainObject(raw.componentBreakdown)) {
          collector.add(CogsMarginFindingCode.MalformedInput, 'critical', `${fp}.componentBreakdown`, attrId, 'componentBreakdown must be a plain object.');
          return failResult(collector);
        }
        const local = emptyComponents();
        for (const [k, v] of Object.entries(raw.componentBreakdown)) {
          if (!COMPONENT_CATEGORY_SET.has(k)) {
            collector.add(CogsMarginFindingCode.MalformedInput, 'critical', `${fp}.componentBreakdown.${k}`, attrId, `Unsupported component category "${k}".`);
            return failResult(collector);
          }
          if (v === undefined || v === null) continue;
          const cat = k as CostLayerCostComponentCategory;
          const parsed = parsePaisa(v, cat === 'trade_discount_rebate', `${fp}.componentBreakdown.${k}`, attrId, collector);
          if (parsed === null) return failResult(collector);
          local[cat] = parsed;
        }
        if (sumComponents(local) !== cAmt) {
          collector.add(CogsMarginFindingCode.ComponentSumMismatch, 'critical', `${fp}.componentBreakdown`, attrId, 'COGS component breakdown does not equal cogsAmountPaisaInteger.');
          return failResult(collector);
        }
        addComponentsInto(bucket.components, local);
        bucket.hasComponents = true;
      }
    }
    attrsByInvoiceLine.set(invId, bucket);
  }

  // 10. Evaluate each invoice line deterministically
  const sortedInvoices = [...invoicesById.values()].sort((a, b) =>
    compareUtf16(a.invoiceLineId, b.invoiceLineId),
  );

  const lineEvaluations: EvaluatedSalesLineMargin[] = [];
  let totalSoldQty = 0n;
  let totalReturnedQty = 0n;
  let totalCostedQty = 0n;
  let totalUnmatchedQty = 0n;
  let revAvailLines = 0;
  let cogsFullLines = 0;
  let cogsPartialLines = 0;
  let cogsUnavailLines = 0;
  let marginAvailLines = 0;
  let marginUnavailLines = 0;
  let availRevSubtotal = 0n;
  let availCogsSubtotal = 0n;
  const globalReasons: MarginUnavailableReason[] = [];

  interface RollupAcc {
    key: string;
    label: string;
    attributionBasis: CogsMarginRollup['attributionBasis'];
    lineCount: number;
    availMarginCount: number;
    unavailMarginCount: number;
    netSoldQty: bigint;
    costedQty: bigint;
    unmatchedQty: bigint;
    allRevOk: boolean;
    allCogsFull: boolean;
    anyCogsPartialOrFull: boolean;
    allMarginOk: boolean;
    netRevSum: bigint;
    netCogsSum: bigint;
    availRevSub: bigint;
    availCogsSub: bigint;
    reasons: MarginUnavailableReason[];
  }
  const addRollup = (
    map: Map<string, RollupAcc>,
    key: string,
    label: string,
    basis: CogsMarginRollup['attributionBasis'],
    line: {
      netSoldQty: bigint;
      costedQty: bigint;
      unmatchedQty: bigint;
      revOk: boolean;
      cogsStatus: LineCogsStatus;
      marginOk: boolean;
      netRev: bigint | null;
      netCogs: bigint | null;
      reasons: MarginUnavailableReason[];
    },
  ): void => {
    const acc = map.get(key) ?? {
      key,
      label,
      attributionBasis: basis,
      lineCount: 0,
      availMarginCount: 0,
      unavailMarginCount: 0,
      netSoldQty: 0n,
      costedQty: 0n,
      unmatchedQty: 0n,
      allRevOk: true,
      allCogsFull: true,
      anyCogsPartialOrFull: false,
      allMarginOk: true,
      netRevSum: 0n,
      netCogsSum: 0n,
      availRevSub: 0n,
      availCogsSub: 0n,
      reasons: [],
    };
    acc.lineCount += 1;
    acc.netSoldQty += line.netSoldQty;
    acc.costedQty += line.costedQty;
    acc.unmatchedQty += line.unmatchedQty;
    if (!line.revOk) acc.allRevOk = false;
    if (line.cogsStatus !== LineCogsStatus.Full) acc.allCogsFull = false;
    if (line.cogsStatus !== LineCogsStatus.Unavailable) acc.anyCogsPartialOrFull = true;
    if (line.marginOk) {
      acc.availMarginCount += 1;
    } else {
      acc.unavailMarginCount += 1;
      acc.allMarginOk = false;
    }
    if (line.netRev !== null) {
      acc.netRevSum += line.netRev;
      acc.availRevSub += line.netRev;
    }
    if (line.netCogs !== null) {
      acc.netCogsSum += line.netCogs;
      acc.availCogsSub += line.netCogs;
    }
    for (const r of line.reasons) addReason(acc.reasons, r);
    map.set(key, acc);
  };

  const productMap = new Map<string, RollupAcc>();
  const warehouseMap = new Map<string, RollupAcc>();
  const batchMap = new Map<string, RollupAcc>();

  for (const inv of sortedInvoices) {
    const ret = returnsByInvoiceLine.get(inv.invoiceLineId);
    const attr = attrsByInvoiceLine.get(inv.invoiceLineId);
    const returnedQty = ret?.qty ?? 0n;
    const netSoldQty = inv.soldQty - returnedQty;
    const costedQty = attr?.qty ?? 0n;
    const unmatchedQty = inv.soldQty > costedQty ? inv.soldQty - costedQty : 0n;

    totalSoldQty += inv.soldQty;
    totalReturnedQty += returnedQty;
    totalCostedQty += costedQty;
    totalUnmatchedQty += unmatchedQty;

    const reasons = [...inv.reasons];
    let revenueOk = inv.revenueOk;
    if (ret?.hasMissingRevReversal || ret?.hasBadEvidence) {
      revenueOk = false;
      addReason(reasons, 'INCOMPLETE_RETURN_REVERSAL');
    }
    const netRevenue =
      revenueOk && inv.grossRevenue !== null
        ? inv.grossRevenue + inv.netAdjustments - (ret?.revReversal ?? 0n)
        : null;

    let cogsStatus = LineCogsStatus.Unavailable;
    let netCogs: bigint | null = null;
    if (!attr || costedQty === 0n) {
      addReason(reasons, 'MISSING_COGS_EVIDENCE');
    } else {
      if (attr.hasBadEvidence) addReason(reasons, 'UNVERIFIED_EVIDENCE');
      if (attr.hasConflict) addReason(reasons, 'CONFLICTING_EVIDENCE');
      if (attr.hasStale) addReason(reasons, 'STALE_EVIDENCE');
      if (attr.hasUnvaluedPool) addReason(reasons, 'UNVALUED_INVENTORY_POOL');
      if (attr.hasPartiallyValuedPool) addReason(reasons, 'PARTIALLY_VALUED_INVENTORY_POOL');
      if (attr.hasMissingCost) addReason(reasons, 'MISSING_COGS_EVIDENCE');
      if (ret?.hasMissingCogsReversal || ret?.hasBadEvidence) addReason(reasons, 'INCOMPLETE_RETURN_REVERSAL');
      if (unmatchedQty > 0n) addReason(reasons, 'UNMATCHED_SALES_QUANTITY');

      const hasLineCogsError =
        attr.hasBadEvidence ||
        attr.hasConflict ||
        attr.hasStale ||
        attr.hasUnvaluedPool ||
        attr.hasMissingCost ||
        Boolean(ret?.hasMissingCogsReversal) ||
        Boolean(ret?.hasBadEvidence);

      if (hasLineCogsError) {
        cogsStatus = unmatchedQty > 0n || !attr.hasMissingCost ? LineCogsStatus.Partial : LineCogsStatus.Unavailable;
        if (unmatchedQty > 0n) addReason(reasons, 'PARTIAL_COGS_COVERAGE');
      } else if (unmatchedQty > 0n) {
        cogsStatus = LineCogsStatus.Partial;
        addReason(reasons, 'PARTIAL_COGS_COVERAGE');
      } else {
        cogsStatus = LineCogsStatus.Full;
        netCogs = attr.cost - (ret?.cogsReversal ?? 0n);
      }
    }

    if (revenueOk && netRevenue !== null) {
      revAvailLines += 1;
      availRevSubtotal += netRevenue;
    }
    if (cogsStatus === LineCogsStatus.Full && netCogs !== null) {
      cogsFullLines += 1;
      availCogsSubtotal += netCogs;
    } else if (cogsStatus === LineCogsStatus.Partial) {
      cogsPartialLines += 1;
    } else {
      cogsUnavailLines += 1;
    }

    let marginStatus = MarginAvailabilityStatus.Unavailable;
    let grossProfit: bigint | null = null;
    let grossMarginBps: string | null = null;
    if (revenueOk && netRevenue !== null && cogsStatus === LineCogsStatus.Full && netCogs !== null) {
      grossProfit = netRevenue - netCogs;
      if (netRevenue <= 0n) {
        addReason(reasons, 'NON_POSITIVE_NET_REVENUE');
      } else if (env.roundingMode === null) {
        addReason(reasons, 'MISSING_ROUNDING_MODE');
      } else {
        grossMarginBps = divideWithRounding(
          grossProfit * BASIS_POINTS_SCALE,
          netRevenue,
          env.roundingMode,
        ).toString();
        marginStatus = MarginAvailabilityStatus.Available;
      }
    }

    if (marginStatus === MarginAvailabilityStatus.Available) {
      marginAvailLines += 1;
    } else {
      marginUnavailLines += 1;
      for (const r of reasons) addReason(globalReasons, r);
      collector.add(
        CogsMarginFindingCode.MarginUnavailable,
        'warning',
        'lineEvaluations',
        inv.invoiceLineId,
        `Gross margin unavailable: ${reasons.join(', ')}.`,
      );
    }

    lineEvaluations.push(
      Object.freeze({
        invoiceLineId: inv.invoiceLineId,
        invoiceId: inv.invoiceId,
        orderRefId: inv.orderRefId,
        productId: inv.productId,
        baseUnitId: inv.baseUnitId,
        warehouseId: inv.warehouseId,
        batchId: inv.batchId,
        soldQuantity: makeNormalizedQuantity(inv.soldQty),
        returnedQuantity: makeNormalizedQuantity(returnedQty),
        netSoldQuantity: makeNormalizedQuantity(netSoldQty),
        costedQuantity: makeNormalizedQuantity(costedQty),
        unmatchedSoldQuantity: makeNormalizedQuantity(unmatchedQty),
        revenueStatus: revenueOk ? LineRevenueStatus.Available : LineRevenueStatus.Unavailable,
        cogsStatus,
        marginStatus,
        grossRevenue: inv.grossRevenue === null ? null : makeNormalizedPaisa(inv.grossRevenue),
        netAdjustments: makeNormalizedPaisa(inv.netAdjustments),
        returnRevenueReversal:
          ret && !ret.hasMissingRevReversal ? makeNormalizedPaisa(ret.revReversal) : ret ? null : makeNormalizedPaisa(0n),
        netRevenue: netRevenue === null ? null : makeNormalizedPaisa(netRevenue),
        grossCogs: attr && !attr.hasMissingCost ? makeNormalizedPaisa(attr.cost) : null,
        returnCogsReversal:
          ret && !ret.hasMissingCogsReversal ? makeNormalizedPaisa(ret.cogsReversal) : ret ? null : makeNormalizedPaisa(0n),
        netCogs: netCogs === null ? null : makeNormalizedPaisa(netCogs),
        grossProfit: grossProfit === null ? null : makeNormalizedPaisa(grossProfit),
        grossMarginBasisPoints: grossMarginBps,
        valuationProvenanceIds: Object.freeze([...(attr?.provenanceIds ?? [])].sort(compareUtf16)),
        valuationSnapshotIds: Object.freeze([...(attr?.snapshotIds ?? [])].sort(compareUtf16)),
        componentBreakdown:
          attr && attr.hasComponents && !attr.hasMissingCost
            ? makeComponentBreakdown(attr.components, attr.cost)
            : null,
        marginUnavailableReasons: Object.freeze([...reasons].sort(compareUtf16)),
      }),
    );

    const rInput = {
      netSoldQty,
      costedQty,
      unmatchedQty,
      revOk: revenueOk && netRevenue !== null,
      cogsStatus,
      marginOk: marginStatus === MarginAvailabilityStatus.Available,
      netRev: netRevenue,
      netCogs,
      reasons,
    };
    addRollup(productMap, inv.productId, inv.productId, 'DIRECT_VERIFIED_ATTRIBUTION', rInput);
    const wKey = inv.warehouseId ?? 'UNASSIGNED_TENANT_GLOBAL';
    addRollup(warehouseMap, wKey, wKey, 'DIRECT_VERIFIED_ATTRIBUTION', rInput);
    if (method === CostingMethodId.SpecificIdentificationBatch) {
      const bKey = inv.batchId ?? 'UNBATCHED';
      addRollup(batchMap, bKey, bKey, 'BATCH_SPECIFIC_COST_POOL', rInput);
    } else {
      const bKey = inv.batchId ?? 'UNBATCHED';
      addRollup(batchMap, bKey, bKey, 'METHOD_POOLED_NOT_BATCH_SPECIFIC', {
        ...rInput,
        cogsStatus: LineCogsStatus.Unavailable,
        marginOk: false,
        netCogs: null,
        reasons: ['METHOD_POOLED_NOT_BATCH_SPECIFIC'],
      });
    }
  }

  const finalizeRollups = (map: Map<string, RollupAcc>): readonly CogsMarginRollup[] =>
    Object.freeze(
      [...map.values()]
        .sort((a, b) => compareUtf16(a.key, b.key))
        .map((acc) => {
          const isBatchPooled = acc.attributionBasis === 'METHOD_POOLED_NOT_BATCH_SPECIFIC';
          const canComputeMargin =
            !isBatchPooled &&
            acc.allMarginOk &&
            acc.allRevOk &&
            acc.allCogsFull &&
            acc.netRevSum > 0n &&
            env.roundingMode !== null;
          const outReasons = [...acc.reasons];
          if (!canComputeMargin && acc.unavailMarginCount > 0 && !isBatchPooled) {
            addReason(outReasons, 'ROLLUP_CONTAINS_UNAVAILABLE_LINES');
          }
          if (!canComputeMargin && acc.allRevOk && acc.netRevSum <= 0n && !isBatchPooled) {
            addReason(outReasons, 'NON_POSITIVE_NET_REVENUE');
          }
          const gp = canComputeMargin ? acc.netRevSum - acc.netCogsSum : null;
          const bps =
            gp !== null && env.roundingMode !== null
              ? divideWithRounding(gp * BASIS_POINTS_SCALE, acc.netRevSum, env.roundingMode).toString()
              : null;
          return Object.freeze({
            key: acc.key,
            label: acc.label,
            attributionBasis: acc.attributionBasis,
            lineCount: acc.lineCount,
            availableMarginLineCount: acc.availMarginCount,
            unavailableMarginLineCount: acc.unavailMarginCount,
            netSoldQuantity: makeNormalizedQuantity(acc.netSoldQty),
            costedQuantity: makeNormalizedQuantity(acc.costedQty),
            unmatchedSoldQuantity: makeNormalizedQuantity(acc.unmatchedQty),
            revenueStatus: acc.allRevOk ? LineRevenueStatus.Available : LineRevenueStatus.Unavailable,
            cogsStatus: isBatchPooled
              ? LineCogsStatus.Unavailable
              : acc.allCogsFull
                ? LineCogsStatus.Full
                : acc.anyCogsPartialOrFull
                  ? LineCogsStatus.Partial
                  : LineCogsStatus.Unavailable,
            marginStatus: canComputeMargin ? MarginAvailabilityStatus.Available : MarginAvailabilityStatus.Unavailable,
            netRevenue: acc.allRevOk ? makeNormalizedPaisa(acc.netRevSum) : null,
            netCogs: !isBatchPooled && acc.allCogsFull ? makeNormalizedPaisa(acc.netCogsSum) : null,
            grossProfit: gp === null ? null : makeNormalizedPaisa(gp),
            grossMarginBasisPoints: bps,
            availableRevenueSubtotal: makeNormalizedPaisa(acc.availRevSub),
            availableCogsSubtotal: makeNormalizedPaisa(acc.availCogsSub),
            unavailableReasons: Object.freeze(outReasons.sort(compareUtf16)),
          });
        }),
    );

  const lineCountBig = BigInt(sortedInvoices.length);
  const revCovBps = ((BigInt(revAvailLines) * BASIS_POINTS_SCALE) / lineCountBig).toString();
  const cogsCovBps = totalSoldQty > 0n ? ((totalCostedQty * BASIS_POINTS_SCALE) / totalSoldQty).toString() : '0';

  const canAggMargin =
    marginUnavailLines === 0 &&
    revAvailLines === sortedInvoices.length &&
    cogsFullLines === sortedInvoices.length &&
    availRevSubtotal > 0n &&
    env.roundingMode !== null;
  const aggGp = canAggMargin ? availRevSubtotal - availCogsSubtotal : null;
  const aggBps =
    aggGp !== null && env.roundingMode !== null
      ? divideWithRounding(aggGp * BASIS_POINTS_SCALE, availRevSubtotal, env.roundingMode).toString()
      : null;

  const reconciliation: CogsGrossMarginReconciliationSummary = Object.freeze({
    method,
    methodContractVersion: expectedMethodVer,
    policyId,
    policyVersion,
    granularity,
    currency: SUPPORTED_COST_CURRENCY,
    quantityScale: QUANTITY_SCALE,
    invoiceLineCount: sortedInvoices.length,
    returnLineCount: returnLinesInput.length,
    cogsAttributionCount: request.cogsAttributions.length,
    revenueAvailableLineCount: revAvailLines,
    cogsFullLineCount: cogsFullLines,
    cogsPartialLineCount: cogsPartialLines,
    cogsUnavailableLineCount: cogsUnavailLines,
    marginAvailableLineCount: marginAvailLines,
    marginUnavailableLineCount: marginUnavailLines,
    totalSoldQuantity: makeNormalizedQuantity(totalSoldQty),
    totalReturnedQuantity: makeNormalizedQuantity(totalReturnedQty),
    totalNetSoldQuantity: makeNormalizedQuantity(totalSoldQty - totalReturnedQty),
    totalCostedQuantity: makeNormalizedQuantity(totalCostedQty),
    totalUnmatchedSoldQuantity: makeNormalizedQuantity(totalUnmatchedQty),
    revenueCoverageBasisPoints: revCovBps,
    cogsCoverageBasisPoints: cogsCovBps,
    availableRevenueSubtotal: makeNormalizedPaisa(availRevSubtotal),
    availableCogsSubtotal: makeNormalizedPaisa(availCogsSubtotal),
    aggregateMarginStatus: canAggMargin ? MarginAvailabilityStatus.Available : MarginAvailabilityStatus.Unavailable,
    aggregateNetRevenue: revAvailLines === sortedInvoices.length ? makeNormalizedPaisa(availRevSubtotal) : null,
    aggregateNetCogs: cogsFullLines === sortedInvoices.length ? makeNormalizedPaisa(availCogsSubtotal) : null,
    aggregateGrossProfit: aggGp === null ? null : makeNormalizedPaisa(aggGp),
    aggregateGrossMarginBasisPoints: aggBps,
    aggregateUnavailableReasons: Object.freeze([...globalReasons].sort(compareUtf16)),
    valuationSnapshotVerified,
    allQuantityAccountingReconciles: totalCostedQty + totalUnmatchedQty === totalSoldQty,
    missingValuesTreatedAsZero: false,
  });

  const report: CogsGrossMarginOutput = Object.freeze({
    schemaVersion: COGS_GROSS_MARGIN_SCHEMA_VERSION,
    runId,
    tenantId,
    tenantIdentitySource: 'auth_token',
    currency: SUPPORTED_COST_CURRENCY,
    evaluatedAt,
    method,
    methodContractVersion: expectedMethodVer,
    policyId,
    policyVersion,
    poolGranularity: granularity,
    roundingMode: env.roundingMode,
    lineEvaluations: Object.freeze(lineEvaluations),
    productRollups: finalizeRollups(productMap),
    warehouseRollups: finalizeRollups(warehouseMap),
    batchRollups: finalizeRollups(batchMap),
    reconciliation,
    nonClaims: COGS_GROSS_MARGIN_NON_CLAIMS,
  });

  const { findings, truncatedFindingCount } = collector.toResult();
  return deepFreeze({
    ok: !collector.hasFatal(),
    report: collector.hasCritical() ? null : report,
    findings,
    truncatedFindingCount,
    nonClaims: COGS_GROSS_MARGIN_NON_CLAIMS,
  });
}

export function serializeCogsGrossMarginForJson(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}
