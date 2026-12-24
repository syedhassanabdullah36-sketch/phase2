/**
 * P3.9.2 — Versioned Cost Evidence Contracts, Provenance & Data-Quality Validators.
 *
 * Strictly isolated, pure, deterministic, isomorphic (browser & Node.js safe),
 * non-mutating, non-persistent, and DB-agnostic.
 *
 * AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `AiAuthorityLevel`, `MONEY_DECIMALS`, `PAISA_PER_UNIT`, `QUANTITY_SCALE` (`./constants.ts`)
 * - `paisaFromInteger`, `paisaToDecimalString`, `serializePaisa`, `type PaisaAmount` (`./money.ts`)
 * - `type ScaledQuantity` (`./quantity.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY`, `type InventoryTransactionId`, `type StockMovementId` (`./inventory.ts`)
 * - `type ProductId`, `type SupplierId` (`./catalogue.ts`)
 * - `type UnitId` (`./catalogueTaxonomy.ts`)
 * - `validateBatchIdentifierStrict`, `validateIsoDateOnly`, `type BatchId` (`./batchInventory.ts`)
 * - `type WarehouseId` (`./warehouse.ts`)
 * - `EvidenceCondition` (`./planningContracts.ts`)
 * - `type TenantContext`, `type TenantId` (`./security.ts`)
 * - `type WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `FORBIDDEN_PROTOTYPE_KEYS`, `normalizeEvidenceQuantity`, `parseStrictIsoTimestamp`,
 *   `type NormalizedEvidenceQuantity`, `type NormalizedTimestamp` (`./inventoryEvidenceContracts.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P3.9.2):
 * - Contracts, provenance, neutral exact monetary/rate representations, and pure
 *   deterministic validators ONLY.
 * - ZERO database, ORM, migrations, persistence, idempotency backing, API routes,
 *   UI, cost allocation, cost layers, rounding, residual calculations, inventory
 *   valuation, COGS, gross margin, or financial posting.
 * - ZERO costing policy selected (no FIFO, no moving weighted-average, no
 *   specific-batch identification).
 * - ZERO fixed unit-cost precision scale invented: unit costs and percentage rates
 *   use `NeutralExactDecimalRate` to preserve exact raw caller strings without
 *   premature rounding to paisa.
 * - ZERO `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero
 *   `process.env`, zero network/fs/DB access, zero mutation of inputs.
 */

import {
  AiAuthorityLevel,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
} from './constants.ts';
import {
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  type InventoryTransactionId,
  type StockMovementId,
} from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  normalizeEvidenceQuantity,
  parseStrictIsoTimestamp,
  type NormalizedEvidenceQuantity,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  paisaFromInteger,
  paisaToDecimalString,
  serializePaisa,
  type PaisaAmount,
} from './money.ts';
import { EvidenceCondition } from './planningContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Currency, Safety Bounds & Non-Claims
// ---------------------------------------------------------------------------

export const COST_EVIDENCE_SCHEMA_VERSION = 'p3.9.2.v1' as const;

/**
 * Only repository-verified reporting currency convention (`MONEY_DECIMALS = 2`,
 * `PAISA_PER_UNIT = 100`, matching P3.8.8/P3.8.12 PKR paisa evidence).
 * Non-PKR currencies fail closed without inventing FX conversion.
 */
export const SUPPORTED_COST_CURRENCY = 'PKR' as const;
export type SupportedCostCurrency = typeof SUPPORTED_COST_CURRENCY;

/**
 * Signed 64-bit PostgreSQL BIGINT limit aligned with `MAX_INVENTORY_SCALED_QUANTITY`.
 * Bounds integer paisa amounts strictly within `[-MAX_COST_PAISA, MAX_COST_PAISA]`.
 */
export const MAX_COST_PAISA = MAX_INVENTORY_SCALED_QUANTITY;

/**
 * Structural input-safety bounds for `NeutralExactDecimalRate` (DoS/memory guard
 * ONLY — NOT an accounting unit-cost precision policy or fixed rounding scale).
 */
export const MAX_NEUTRAL_DECIMAL_INTEGER_DIGITS = 18 as const;
export const MAX_NEUTRAL_DECIMAL_FRACTIONAL_DIGITS = 18 as const;

export const MAX_COST_EVIDENCE_NESTING_DEPTH = 12 as const;
export const MAX_COST_EVIDENCE_COLLECTION_SIZE = 200 as const;
export const MAX_COST_EVIDENCE_TOTAL_NODES = 2_500 as const;
export const MAX_COST_EVIDENCE_FINDINGS = 150 as const;
export const MAX_COST_TEXT_FIELD_LENGTH = 256 as const;

export interface CostEvidenceNonClaims {
  readonly isAccountingPolicyRatified: false;
  readonly costingMethodSelected: null;
  readonly unitCostPrecisionScaleSelected: false;
  readonly isAllocationPerformed: false;
  readonly isRoundingPerformed: false;
  readonly isValuationResult: false;
  readonly isCogsOrMarginCalculation: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isFxConversionPerformed: false;
  readonly isInventoryAuthority: false;
  readonly isBatchAuthority: false;
  readonly isPersisted: false;
  readonly isIdempotencyBacked: false;
  readonly isInventoryPosted: false;
  readonly isFinancialPosting: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const COST_EVIDENCE_NON_CLAIMS: CostEvidenceNonClaims = Object.freeze({
  isAccountingPolicyRatified: false,
  costingMethodSelected: null,
  unitCostPrecisionScaleSelected: false,
  isAllocationPerformed: false,
  isRoundingPerformed: false,
  isValuationResult: false,
  isCogsOrMarginCalculation: false,
  isTaxDeterminationOrAdvice: false,
  isFxConversionPerformed: false,
  isInventoryAuthority: false,
  isBatchAuthority: false,
  isPersisted: false,
  isIdempotencyBacked: false,
  isInventoryPosted: false,
  isFinancialPosting: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Explicit Availability, Quality, Recoverability & Category Enums/Types
// ---------------------------------------------------------------------------

/** Explicit value presence semantics — NEVER collapses missing/unknown into zero. */
export enum CostEvidenceAvailabilityState {
  Present = 'PRESENT',
  Missing = 'MISSING',
  Unknown = 'UNKNOWN',
  NotProvided = 'NOT_PROVIDED',
  NotApplicable = 'NOT_APPLICABLE',
}

/** Explicit tax recoverability status — NEVER inferred or defaulted. */
export enum TaxRecoverabilityStatus {
  Recoverable = 'RECOVERABLE',
  NonRecoverable = 'NON_RECOVERABLE',
  PartiallyRecoverable = 'PARTIALLY_RECOVERABLE',
  Unknown = 'UNKNOWN',
  NotProvided = 'NOT_PROVIDED',
  NotApplicable = 'NOT_APPLICABLE',
}

export enum CostEvidenceCategory {
  SupplierInvoiceRef = 'supplier_invoice_ref',
  PurchaseLineCost = 'purchase_line_cost',
  FreightHandling = 'freight_handling',
  TradeDiscountRebate = 'trade_discount_rebate',
  FreeGoodsScheme = 'free_goods_scheme',
  TaxComponent = 'tax_component',
}

export type FreightHandlingComponentKind =
  | 'freight'
  | 'handling'
  | 'loading'
  | 'unloading'
  | 'insurance'
  | 'customs_non_recoverable'
  | 'other_documented_charge';

export type DiscountRebateKind =
  | 'on_invoice_trade_discount'
  | 'off_invoice_rebate'
  | 'volume_scheme_rebate'
  | 'promotional_allowance'
  | 'other_documented_discount';

export type DiscountTiming = 'ON_INVOICE' | 'OFF_INVOICE' | 'UNKNOWN' | 'NOT_PROVIDED';

export type TaxComponentKind =
  | 'gst'
  | 'vat'
  | 'sales_tax'
  | 'excise_duty'
  | 'customs_duty'
  | 'withholding_tax'
  | 'other_documented_tax';

export type CostDataQualityStatus =
  | 'INVALID'
  | 'CONFLICTING'
  | 'STALE'
  | 'UNVERIFIED'
  | 'INSUFFICIENT_DATA'
  | 'QUALIFIED'
  | 'VALID';

export type CostDataQualitySeverity = 'critical' | 'error' | 'warning' | 'info';

export type CostFreshnessStatus =
  | 'FRESH'
  | 'STALE'
  | 'FUTURE_DATED'
  | 'UNVERIFIED_NO_REFERENCE_TIME'
  | 'UNVERIFIED_NO_MAX_AGE'
  | 'MISSING_TIMESTAMP';

export enum CostEvidenceFindingCode {
  MalformedInput = 'COST_MALFORMED_INPUT',
  UnsafeObjectStructure = 'COST_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'COST_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'COST_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'COST_COLLECTION_LIMIT_EXCEEDED',
  SchemaVersionMismatch = 'COST_SCHEMA_VERSION_MISMATCH',
  InvalidIdentifier = 'COST_INVALID_IDENTIFIER',
  InvalidTextField = 'COST_INVALID_TEXT_FIELD',
  InvalidEnum = 'COST_INVALID_ENUM',
  UntrustedTenantContext = 'COST_UNTRUSTED_TENANT_CONTEXT',
  MissingTenantContext = 'COST_MISSING_TENANT_CONTEXT',
  CrossTenantEvidence = 'COST_CROSS_TENANT_EVIDENCE',
  UnverifiableWarehouseReference = 'COST_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'COST_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  MissingCurrency = 'COST_MISSING_CURRENCY',
  UnsupportedCurrency = 'COST_UNSUPPORTED_CURRENCY',
  CurrencyMismatch = 'COST_CURRENCY_MISMATCH',
  UnitMismatch = 'COST_UNIT_MISMATCH',
  InvalidPaisaAmount = 'COST_INVALID_PAISA_AMOUNT',
  PaisaOverflow = 'COST_PAISA_OVERFLOW',
  NegativeAmountForbidden = 'COST_NEGATIVE_AMOUNT_FORBIDDEN',
  InvalidDecimalRate = 'COST_INVALID_DECIMAL_RATE',
  DecimalBoundsExceeded = 'COST_DECIMAL_BOUNDS_EXCEEDED',
  NegativeRateForbidden = 'COST_NEGATIVE_RATE_FORBIDDEN',
  InvalidQuantity = 'COST_INVALID_QUANTITY',
  InvalidTimestamp = 'COST_INVALID_TIMESTAMP',
  InvalidDate = 'COST_INVALID_DATE',
  TimestampOrderInvalid = 'COST_TIMESTAMP_ORDER_INVALID',
  StaleEvidence = 'COST_STALE_EVIDENCE',
  FutureDatedEvidence = 'COST_FUTURE_DATED_EVIDENCE',
  FreshnessUnverified = 'COST_FRESHNESS_UNVERIFIED',
  MissingProvenance = 'COST_MISSING_PROVENANCE',
  UnverifiedEvidence = 'COST_UNVERIFIED_EVIDENCE',
  MissingEvidence = 'COST_MISSING_EVIDENCE',
  UnknownEvidence = 'COST_UNKNOWN_EVIDENCE',
  NotProvidedEvidence = 'COST_NOT_PROVIDED_EVIDENCE',
  UnknownTaxRecoverability = 'COST_UNKNOWN_TAX_RECOVERABILITY',
  UnconfiguredSchemeCostPolicy = 'COST_UNCONFIGURED_SCHEME_POLICY',
  DuplicateReference = 'COST_DUPLICATE_REFERENCE',
  ConflictingEvidence = 'COST_CONFLICTING_EVIDENCE',
  BrokenLinkageReference = 'COST_BROKEN_LINKAGE_REFERENCE',
  EmptySnapshot = 'COST_EMPTY_SNAPSHOT',
  MissingValueForPresentState = 'COST_MISSING_VALUE_FOR_PRESENT_STATE',
  UnexpectedValueForNonPresentState = 'COST_UNEXPECTED_VALUE_FOR_NON_PRESENT_STATE',
}

export interface CostEvidenceFinding {
  readonly code: CostEvidenceFindingCode;
  readonly severity: CostDataQualitySeverity;
  readonly category: CostEvidenceCategory | null;
  readonly recordId: string | null;
  readonly field: string;
  readonly explanation: string;
  readonly blocksSnapshot: boolean;
  readonly sourceRefId: string | null;
}

// ---------------------------------------------------------------------------
// Exact Neutral Monetary & Unit-Cost Rate Representations
// ---------------------------------------------------------------------------

/**
 * Exact integer paisa representation (`100 paisa = 1 PKR`) for extended / line
 * monetary totals ONLY. Reuses `PaisaAmount` primitives from `src/shared/money.ts`.
 * Raw JS `number` inputs are strictly rejected to prevent float drift.
 */
export interface NormalizedPaisaAmount {
  readonly paisaInteger: string;
  readonly scale: typeof PAISA_PER_UNIT;
  readonly decimals: typeof MONEY_DECIMALS;
  readonly currency: SupportedCostCurrency;
  readonly majorDecimalString: string;
  readonly isNegative: boolean;
  readonly isExplicitZero: boolean;
}

/**
 * Neutral, unrounded exact decimal representation for unit costs, tax rates,
 * and discount rates when accounting precision scale is unresolved.
 *
 * Preserves the exact caller-supplied decimal string without rounding to paisa
 * and without inventing a fixed global unit-cost scale.
 */
export interface NeutralExactDecimalRate {
  readonly raw: string;
  readonly canonicalDecimal: string;
  readonly integerDigits: string;
  readonly fractionalDigits: string;
  readonly fractionalDigitCount: number;
  readonly isNegative: boolean;
  readonly isExplicitZero: boolean;
  readonly precisionStatus: 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED';
}

export interface CostEvidenceSourceProvenance {
  readonly sourceRefId: string;
  readonly sourceSystem: string;
  readonly sourceRevision: string | null;
  readonly tenantId: TenantId;
  readonly observedAt: NormalizedTimestamp;
  readonly effectiveAt: NormalizedTimestamp | null;
  readonly recordedAt: NormalizedTimestamp | null;
  readonly condition: EvidenceCondition;
  readonly isAuthoritativeClaim: false;
}

// ---------------------------------------------------------------------------
// Value Wrapper Distinguishing Present (incl. Explicit Zero) vs Non-Present
// ---------------------------------------------------------------------------

export interface CostEvidenceField<TValue> {
  readonly availability: CostEvidenceAvailabilityState;
  readonly value: TValue | null;
}

// ---------------------------------------------------------------------------
// Normalized Domain Evidence Records (Immutable, Strictly Caller-Supplied)
// ---------------------------------------------------------------------------

export interface InventoryAuthorityLinkage {
  readonly productId: ProductId | null;
  readonly baseUnitId: UnitId | null;
  readonly batchId: BatchId | null;
  readonly warehouseId: WarehouseId | null;
  readonly inventoryTransactionId: InventoryTransactionId | null;
  readonly stockMovementId: StockMovementId | null;
}

export interface NormalizedSupplierInvoiceRef {
  readonly recordId: string;
  readonly invoiceRefId: string;
  readonly supplierId: SupplierId;
  readonly invoiceNumber: string;
  readonly invoiceDate: string; // strict YYYY-MM-DD
  readonly currency: SupportedCostCurrency;
  readonly totalAmount: CostEvidenceField<NormalizedPaisaAmount>;
  readonly warehouseId: WarehouseId | null;
  readonly source: CostEvidenceSourceProvenance;
}

export interface NormalizedPurchaseLineCostEvidence {
  readonly recordId: string;
  readonly lineId: string;
  readonly supplierInvoiceRefId: string | null;
  readonly supplierId: SupplierId | null;
  readonly linkage: InventoryAuthorityLinkage;
  readonly currency: SupportedCostCurrency;
  readonly paidQuantity: CostEvidenceField<NormalizedEvidenceQuantity>;
  readonly extendedLineAmount: CostEvidenceField<NormalizedPaisaAmount>;
  readonly unitCostRate: CostEvidenceField<NeutralExactDecimalRate>;
  readonly source: CostEvidenceSourceProvenance;
}

export interface NormalizedFreightHandlingEvidence {
  readonly recordId: string;
  readonly componentId: string;
  readonly componentKind: FreightHandlingComponentKind;
  readonly currency: SupportedCostCurrency;
  readonly amount: CostEvidenceField<NormalizedPaisaAmount>;
  readonly linkedInvoiceRefIds: readonly string[];
  readonly linkedPurchaseLineIds: readonly string[];
  readonly warehouseId: WarehouseId | null;
  readonly source: CostEvidenceSourceProvenance;
}

export interface NormalizedTradeDiscountRebateEvidence {
  readonly recordId: string;
  readonly discountId: string;
  readonly discountKind: DiscountRebateKind;
  readonly timing: DiscountTiming;
  readonly currency: SupportedCostCurrency;
  readonly amount: CostEvidenceField<NormalizedPaisaAmount>;
  readonly rateRaw: CostEvidenceField<NeutralExactDecimalRate>;
  readonly linkedInvoiceRefIds: readonly string[];
  readonly linkedPurchaseLineIds: readonly string[];
  readonly supplierId: SupplierId | null;
  readonly warehouseId: WarehouseId | null;
  readonly source: CostEvidenceSourceProvenance;
}

export interface NormalizedFreeGoodsSchemeEvidence {
  readonly recordId: string;
  readonly schemeId: string;
  readonly schemeRefCode: string | null;
  readonly linkage: InventoryAuthorityLinkage;
  readonly freeQuantity: CostEvidenceField<NormalizedEvidenceQuantity>;
  readonly triggerPaidQuantity: CostEvidenceField<NormalizedEvidenceQuantity>;
  readonly linkedPurchaseLineIds: readonly string[];
  /** Policy is intentionally unresolved — NEVER picks dilution vs zero-cost vs rebate. */
  readonly costTreatmentPolicyStatus: 'UNCONFIGURED_POLICY';
  readonly source: CostEvidenceSourceProvenance;
}

export interface NormalizedTaxComponentEvidence {
  readonly recordId: string;
  readonly taxComponentId: string;
  readonly taxKind: TaxComponentKind;
  readonly currency: SupportedCostCurrency;
  readonly amount: CostEvidenceField<NormalizedPaisaAmount>;
  readonly rateRaw: CostEvidenceField<NeutralExactDecimalRate>;
  /** Strictly caller-supplied — NEVER inferred or defaulted. */
  readonly recoverabilityStatus: TaxRecoverabilityStatus;
  readonly authorityOrRuleRef: string | null;
  readonly linkedInvoiceRefIds: readonly string[];
  readonly linkedPurchaseLineIds: readonly string[];
  readonly warehouseId: WarehouseId | null;
  readonly source: CostEvidenceSourceProvenance;
}

export interface CostEvidenceCompletenessSummary {
  readonly totalRecords: number;
  readonly supplierInvoiceCount: number;
  readonly purchaseLineCount: number;
  readonly freightHandlingCount: number;
  readonly discountRebateCount: number;
  readonly freeGoodsSchemeCount: number;
  readonly taxComponentCount: number;
  readonly explicitZeroFieldCount: number;
  readonly missingFieldCount: number;
  readonly unknownFieldCount: number;
  readonly notProvidedFieldCount: number;
  readonly notApplicableFieldCount: number;
  readonly unknownTaxRecoverabilityCount: number;
}

export interface CostEvidenceFreshnessSummary {
  readonly status: CostFreshnessStatus;
  readonly referenceTimeUtc: string | null;
  readonly maxAgeMs: number | null;
  readonly oldestObservedAtUtc: string | null;
  readonly newestObservedAtUtc: string | null;
  readonly staleRecordCount: number;
  readonly futureDatedRecordCount: number;
}

export interface CostEvidenceQualitySummary {
  readonly schemaVersion: typeof COST_EVIDENCE_SCHEMA_VERSION;
  readonly snapshotId: string | null;
  readonly status: CostDataQualityStatus;
  readonly severityCounts: Readonly<Record<CostDataQualitySeverity, number>>;
  readonly completeness: CostEvidenceCompletenessSummary;
  readonly freshness: CostEvidenceFreshnessSummary;
  readonly findings: readonly CostEvidenceFinding[];
  readonly truncatedFindingCount: number;
  readonly isUsableDownstream: boolean;
  readonly nonClaims: CostEvidenceNonClaims;
}

export interface NormalizedCostEvidenceSnapshot {
  readonly schemaVersion: typeof COST_EVIDENCE_SCHEMA_VERSION;
  readonly snapshotId: string;
  /** Derived exclusively from verified `options.trustedTenantContext` (auth_token). */
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly currency: SupportedCostCurrency;
  readonly warehouseId: WarehouseId | null;
  readonly capturedAt: NormalizedTimestamp;
  readonly supplierInvoices: readonly NormalizedSupplierInvoiceRef[];
  readonly purchaseLines: readonly NormalizedPurchaseLineCostEvidence[];
  readonly freightHandling: readonly NormalizedFreightHandlingEvidence[];
  readonly discountsRebates: readonly NormalizedTradeDiscountRebateEvidence[];
  readonly freeGoodsSchemes: readonly NormalizedFreeGoodsSchemeEvidence[];
  readonly taxComponents: readonly NormalizedTaxComponentEvidence[];
  readonly nonClaims: CostEvidenceNonClaims;
}

export interface CostEvidenceValidationOptions {
  /** Authoritative verified auth context (`source: 'auth_token'`). Required. */
  readonly trustedTenantContext?: TenantContext | null;
  /** Explicit server-side warehouse grant (`MW-GAP-10`). Required if any warehouseId is referenced. */
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  /** Explicit ISO-8601 evaluation reference time (NEVER `Date.now()`). */
  readonly referenceTime?: string | null;
  /** Optional explicit max age (ms) for freshness checks. */
  readonly maxAgeMs?: number | null;
  /** Optional allowed future clock skew (ms); defaults to `0`. */
  readonly allowedFutureSkewMs?: number;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface CostEvidenceValidationResult {
  readonly ok: boolean;
  readonly snapshot: NormalizedCostEvidenceSnapshot | null;
  readonly quality: CostEvidenceQualitySummary;
  readonly findings: readonly CostEvidenceFinding[];
  readonly nonClaims: CostEvidenceNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Zero Mutation, Active-Stack Cycle Guard)
// ---------------------------------------------------------------------------

const STRICT_INT_RE = /^-?\d+$/;
const NEUTRAL_DECIMAL_RE = /^(-?)(\d+)(?:\.(\d+))?$/;
const SAFE_TEXT_CTRL_RE = /[\u0000-\u001F\u007F]/;

const FREIGHT_KINDS: ReadonlySet<string> = new Set([
  'freight',
  'handling',
  'loading',
  'unloading',
  'insurance',
  'customs_non_recoverable',
  'other_documented_charge',
]);

const DISCOUNT_KINDS: ReadonlySet<string> = new Set([
  'on_invoice_trade_discount',
  'off_invoice_rebate',
  'volume_scheme_rebate',
  'promotional_allowance',
  'other_documented_discount',
]);

const DISCOUNT_TIMINGS: ReadonlySet<string> = new Set([
  'ON_INVOICE',
  'OFF_INVOICE',
  'UNKNOWN',
  'NOT_PROVIDED',
]);

const TAX_KINDS: ReadonlySet<string> = new Set([
  'gst',
  'vat',
  'sales_tax',
  'excise_duty',
  'customs_duty',
  'withholding_tax',
  'other_documented_tax',
]);

const AVAILABILITY_STATES: ReadonlySet<string> = new Set(
  Object.values(CostEvidenceAvailabilityState),
);

const TAX_RECOVERABILITY_STATES: ReadonlySet<string> = new Set(
  Object.values(TaxRecoverabilityStatus),
);

const EVIDENCE_CONDITIONS: ReadonlySet<string> = new Set(Object.values(EvidenceCondition));

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObjectSafe(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function readOwnDataProp(
  obj: Record<string, unknown>,
  key: string,
): { readonly safe: true; readonly exists: boolean; readonly value: unknown } | { readonly safe: false } {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc) return { safe: true, exists: false, value: undefined };
  if (desc.get || desc.set) return { safe: false };
  return { safe: true, exists: true, value: desc.value };
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const seen = new WeakSet<object>();
  const stack: object[] = [value as unknown as object];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (!Object.isFrozen(cur)) Object.freeze(cur);
    for (const key of Object.keys(cur)) {
      const desc = Object.getOwnPropertyDescriptor(cur, key);
      if (desc && 'value' in desc && desc.value !== null && typeof desc.value === 'object') {
        stack.push(desc.value as object);
      }
    }
  }
  return value;
}

function scanObjectSafety(
  root: unknown,
  maxDepth: number,
  maxCollectionSize: number,
  maxTotalNodes: number,
): { readonly ok: true } | { readonly ok: false; readonly code: CostEvidenceFindingCode; readonly field: string; readonly explanation: string } {
  const activeStack = new WeakSet<object>();
  let totalNodes = 0;

  function visit(node: unknown, depth: number, path: string): { readonly ok: true } | { readonly ok: false; readonly code: CostEvidenceFindingCode; readonly field: string; readonly explanation: string } {
    totalNodes += 1;
    if (totalNodes > maxTotalNodes) {
      return {
        ok: false,
        code: CostEvidenceFindingCode.StructureLimitExceeded,
        field: path,
        explanation: `Input exceeds maximum total node limit (${maxTotalNodes}).`,
      };
    }
    if (node === null || typeof node !== 'object') return { ok: true };
    if (depth > maxDepth) {
      return {
        ok: false,
        code: CostEvidenceFindingCode.StructureLimitExceeded,
        field: path,
        explanation: `Input exceeds maximum nesting depth (${maxDepth}).`,
      };
    }
    if (activeStack.has(node)) {
      return {
        ok: false,
        code: CostEvidenceFindingCode.UnsafeObjectStructure,
        field: path,
        explanation: 'Circular object reference detected.',
      };
    }
    activeStack.add(node);
    try {
      if (Array.isArray(node)) {
        if (node.length > maxCollectionSize) {
          return {
            ok: false,
            code: CostEvidenceFindingCode.CollectionLimitExceeded,
            field: path,
            explanation: `Array length (${node.length}) exceeds maximum allowed (${maxCollectionSize}).`,
          };
        }
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, String(i));
          if (desc && (desc.get || desc.set)) {
            return {
              ok: false,
              code: CostEvidenceFindingCode.UnsafeObjectStructure,
              field: `${path}[${i}]`,
              explanation: 'Accessor/getter property forbidden on array element.',
            };
          }
          const sub = visit(node[i], depth + 1, `${path}[${i}]`);
          if (!sub.ok) return sub;
        }
        return { ok: true };
      }
      if (!isPlainObjectSafe(node)) {
        return {
          ok: false,
          code: CostEvidenceFindingCode.UnsafeObjectStructure,
          field: path,
          explanation: 'Only plain objects and JSON primitives are permitted.',
        };
      }
      const keys = Object.getOwnPropertyNames(node);
      if (keys.length > maxCollectionSize) {
        return {
          ok: false,
          code: CostEvidenceFindingCode.CollectionLimitExceeded,
          field: path,
          explanation: `Object key count (${keys.length}) exceeds maximum allowed (${maxCollectionSize}).`,
        };
      }
      for (const k of keys) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) {
          return {
            ok: false,
            code: CostEvidenceFindingCode.PrototypePollutionKey,
            field: `${path}.${k}`,
            explanation: `Forbidden prototype-pollution key "${k}" detected.`,
          };
        }
        const desc = Object.getOwnPropertyDescriptor(node, k);
        if (!desc || desc.get || desc.set) {
          return {
            ok: false,
            code: CostEvidenceFindingCode.UnsafeObjectStructure,
            field: `${path}.${k}`,
            explanation: `Accessor/getter property forbidden at "${path}.${k}".`,
          };
        }
        const sub = visit(desc.value, depth + 1, `${path}.${k}`);
        if (!sub.ok) return sub;
      }
      return { ok: true };
    } finally {
      activeStack.delete(node);
    }
  }

  return visit(root, 0, 'snapshot');
}

function canonicalStableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStableJson).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort(compareAscii);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStableJson(rec[k])}`).join(',')}}`;
}

// ---------------------------------------------------------------------------
// Public Exact Neutral Monetary & Rate Parsers (Zero Float, Zero Rounding)
// ---------------------------------------------------------------------------

/**
 * Parse and validate an exact integer paisa amount reusing `paisaFromInteger`
 * and `paisaToDecimalString` from `src/shared/money.ts`.
 * Rejects JS `number`, floats, whitespace-padded strings, and overflow.
 */
export function normalizePaisaEvidenceAmount(
  raw: unknown,
  options: {
    readonly expectedCurrency?: SupportedCostCurrency;
    readonly allowNegative?: boolean;
    readonly fieldName?: string;
  } = {},
):
  | { readonly valid: true; readonly value: NormalizedPaisaAmount }
  | { readonly valid: false; readonly code: CostEvidenceFindingCode; readonly explanation: string } {
  const field = options.fieldName ?? 'amount';
  const expectedCurrency = options.expectedCurrency ?? SUPPORTED_COST_CURRENCY;
  const allowNegative = options.allowNegative ?? false;

  if (!isPlainObjectSafe(raw)) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.InvalidPaisaAmount,
      explanation: `${field} must be a plain object { paisaInteger: string, currency: "${SUPPORTED_COST_CURRENCY}" } (raw numbers/floats rejected).`,
    };
  }

  const curProp = readOwnDataProp(raw, 'currency');
  const intProp = readOwnDataProp(raw, 'paisaInteger');
  const scaleProp = readOwnDataProp(raw, 'scale');
  if (!curProp.safe || !intProp.safe || !scaleProp.safe) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.UnsafeObjectStructure,
      explanation: `${field} contains unsafe accessor properties.`,
    };
  }

  if (scaleProp.exists && scaleProp.value !== PAISA_PER_UNIT) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.InvalidPaisaAmount,
      explanation: `${field}.scale must strictly equal ${PAISA_PER_UNIT} when supplied.`,
    };
  }

  if (typeof curProp.value !== 'string' || curProp.value.length === 0) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.MissingCurrency,
      explanation: `${field}.currency is required and must be "${SUPPORTED_COST_CURRENCY}".`,
    };
  }
  if (curProp.value !== SUPPORTED_COST_CURRENCY) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.UnsupportedCurrency,
      explanation: `${field}.currency "${curProp.value}" is unsupported; only "${SUPPORTED_COST_CURRENCY}" is verified.`,
    };
  }
  if (curProp.value !== expectedCurrency) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.CurrencyMismatch,
      explanation: `${field}.currency "${curProp.value}" does not match snapshot currency "${expectedCurrency}".`,
    };
  }

  if (typeof intProp.value !== 'string' || !STRICT_INT_RE.test(intProp.value)) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.InvalidPaisaAmount,
      explanation: `${field}.paisaInteger must be a strict base-10 integer string with no whitespace, decimals, or JS numbers.`,
    };
  }

  let parsed: PaisaAmount;
  try {
    parsed = paisaFromInteger(intProp.value);
  } catch {
    return {
      valid: false,
      code: CostEvidenceFindingCode.InvalidPaisaAmount,
      explanation: `${field}.paisaInteger could not be parsed as an exact BigInt paisa value.`,
    };
  }

  if (parsed < 0n && !allowNegative) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.NegativeAmountForbidden,
      explanation: `${field}.paisaInteger cannot be negative.`,
    };
  }
  if (parsed > MAX_COST_PAISA || parsed < -MAX_COST_PAISA) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.PaisaOverflow,
      explanation: `${field}.paisaInteger exceeds safe signed 64-bit BIGINT bound (±${MAX_COST_PAISA.toString()}).`,
    };
  }

  return {
    valid: true,
    value: Object.freeze({
      paisaInteger: serializePaisa(parsed),
      scale: PAISA_PER_UNIT,
      decimals: MONEY_DECIMALS,
      currency: SUPPORTED_COST_CURRENCY,
      majorDecimalString: paisaToDecimalString(parsed),
      isNegative: parsed < 0n,
      isExplicitZero: parsed === 0n,
    }),
  };
}

/**
 * Parse a `NormalizedPaisaAmount` back into an exact branded `PaisaAmount` (`bigint`).
 */
export function parsePaisaFromCostEvidence(amount: NormalizedPaisaAmount): PaisaAmount {
  if (amount.scale !== PAISA_PER_UNIT || amount.currency !== SUPPORTED_COST_CURRENCY) {
    throw new RangeError(`Unsupported cost evidence currency/scale: ${amount.currency}/${String(amount.scale)}.`);
  }
  if (!STRICT_INT_RE.test(amount.paisaInteger)) {
    throw new RangeError(`Invalid paisaInteger string: "${amount.paisaInteger}".`);
  }
  const parsed = paisaFromInteger(amount.paisaInteger);
  if (parsed > MAX_COST_PAISA || parsed < -MAX_COST_PAISA) {
    throw new RangeError('PaisaAmount exceeds MAX_COST_PAISA bound.');
  }
  return parsed;
}

/**
 * Parse and validate a neutral exact decimal rate string (unit cost, discount
 * rate, or tax rate) WITHOUT rounding to paisa and WITHOUT inventing an
 * accounting precision scale.
 */
export function normalizeNeutralExactDecimalRate(
  raw: unknown,
  options: {
    readonly allowNegative?: boolean;
    readonly fieldName?: string;
  } = {},
):
  | { readonly valid: true; readonly value: NeutralExactDecimalRate }
  | { readonly valid: false; readonly code: CostEvidenceFindingCode; readonly explanation: string } {
  const field = options.fieldName ?? 'rate';
  const allowNegative = options.allowNegative ?? false;

  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.InvalidDecimalRate,
      explanation: `${field} must be a non-empty exact decimal string with no leading/trailing whitespace (raw JS numbers/floats rejected).`,
    };
  }

  const match = NEUTRAL_DECIMAL_RE.exec(raw);
  if (!match) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.InvalidDecimalRate,
      explanation: `${field} "${raw}" is not a valid exact decimal string (scientific notation, commas, and symbols rejected).`,
    };
  }

  const [, sign, rawInt, rawFrac = ''] = match;
  const trimmedInt = rawInt.replace(/^0+(?=\d)/, '');
  const trimmedFrac = rawFrac.replace(/0+$/, '');

  if (trimmedInt.length > MAX_NEUTRAL_DECIMAL_INTEGER_DIGITS) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.DecimalBoundsExceeded,
      explanation: `${field} integer digits (${trimmedInt.length}) exceed safety bound (${MAX_NEUTRAL_DECIMAL_INTEGER_DIGITS}).`,
    };
  }
  if (rawFrac.length > MAX_NEUTRAL_DECIMAL_FRACTIONAL_DIGITS) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.DecimalBoundsExceeded,
      explanation: `${field} fractional digits (${rawFrac.length}) exceed safety bound (${MAX_NEUTRAL_DECIMAL_FRACTIONAL_DIGITS}).`,
    };
  }

  const isZero = trimmedInt === '0' && trimmedFrac.length === 0;
  const isNegative = sign === '-' && !isZero;
  if (isNegative && !allowNegative) {
    return {
      valid: false,
      code: CostEvidenceFindingCode.NegativeRateForbidden,
      explanation: `${field} cannot be negative.`,
    };
  }

  const canonicalDecimal = isZero
    ? '0'
    : `${isNegative ? '-' : ''}${trimmedInt}${trimmedFrac.length > 0 ? `.${trimmedFrac}` : ''}`;

  // Verify lossless BigInt parseability without altering fractional precision
  void BigInt(`${isNegative ? '-' : ''}${trimmedInt}${trimmedFrac}`);

  return {
    valid: true,
    value: Object.freeze({
      raw,
      canonicalDecimal,
      integerDigits: trimmedInt,
      fractionalDigits: trimmedFrac,
      fractionalDigitCount: trimmedFrac.length,
      isNegative,
      isExplicitZero: isZero,
      precisionStatus: 'EXACT_RAW_UNROUNDED_SCALE_UNRESOLVED',
    }),
  };
}

/**
 * Losslessly extract exact BigInt numerator & decimal digit count from a
 * `NeutralExactDecimalRate` (`value = scaledBigInt / 10^fractionalDigitCount`).
 * Performs ZERO rounding or scale conversion.
 */
export function parseNeutralDecimalToBigIntParts(rate: NeutralExactDecimalRate): {
  readonly scaledBigInt: bigint;
  readonly fractionalDigitCount: number;
} {
  const checked = normalizeNeutralExactDecimalRate(rate.raw, {
    allowNegative: true,
    fieldName: 'rate.raw',
  });
  if (!checked.valid) {
    throw new RangeError(checked.explanation);
  }
  const combined = `${checked.value.isNegative ? '-' : ''}${checked.value.integerDigits}${checked.value.fractionalDigits}`;
  return {
    scaledBigInt: BigInt(combined),
    fractionalDigitCount: checked.value.fractionalDigitCount,
  };
}

/**
 * JSON-safe deep serializer converting any accidental bigint cleanly to string
 * without mutating the source snapshot.
 */
export function serializeCostEvidenceForJson(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString(10);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(serializeCostEvidenceForJson);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    out[key] = serializeCostEvidenceForJson((value as Record<string, unknown>)[key]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Primary Pure Validator: Cost Evidence Snapshot & Provenance
// ---------------------------------------------------------------------------

/**
 * Validate and normalize a caller-supplied cost-evidence snapshot.
 *
 * - Strictly derives tenant identity from `options.trustedTenantContext` (`auth_token`).
 * - Enforces `WarehouseAccessGrant` (`MW-GAP-10`) fail-closed whenever any
 *   warehouseId is referenced.
 * - Preserves exact raw monetary values (`PaisaAmount` for totals, neutral
 *   unrounded decimals for unit costs/rates) and `QUANTITY_SCALE = 1000`.
 * - Performs ZERO allocation, rounding, costing policy selection, valuation,
 *   COGS, margin, persistence, or idempotency claims.
 */
export function validateAndNormalizeCostEvidenceSnapshot(
  rawSnapshot: unknown,
  options: CostEvidenceValidationOptions = {},
): CostEvidenceValidationResult {
  const findings: CostEvidenceFinding[] = [];
  let truncatedFindingCount = 0;

  const pushFinding = (f: CostEvidenceFinding) => {
    if (findings.length >= MAX_COST_EVIDENCE_FINDINGS) {
      truncatedFindingCount += 1;
      return;
    }
    findings.push(Object.freeze(f));
  };

  let explicitZeroFieldCount = 0;
  let missingFieldCount = 0;
  let unknownFieldCount = 0;
  let notProvidedFieldCount = 0;
  let notApplicableFieldCount = 0;
  let unknownTaxRecoverabilityCount = 0;
  let staleRecordCount = 0;
  let futureDatedRecordCount = 0;
  let oldestMs: number | null = null;
  let newestMs: number | null = null;
  let missingTimestampCount = 0;

  const buildResult = (
    snapshot: NormalizedCostEvidenceSnapshot | null,
    snapshotId: string | null,
    refTimeUtc: string | null,
    maxAgeMs: number | null,
    counts: {
      supplierInvoiceCount: number;
      purchaseLineCount: number;
      freightHandlingCount: number;
      discountRebateCount: number;
      freeGoodsSchemeCount: number;
      taxComponentCount: number;
    },
  ): CostEvidenceValidationResult => {
    const severityCounts: Record<CostDataQualitySeverity, number> = {
      critical: 0,
      error: 0,
      warning: 0,
      info: 0,
    };
    let hasBlocking = false;
    let hasConflicting = false;
    let hasStale = false;
    let hasUnverified = false;
    let hasInsufficient = false;
    let hasQualified = false;

    for (const f of findings) {
      severityCounts[f.severity] += 1;
      if (f.blocksSnapshot || f.severity === 'critical' || f.severity === 'error') {
        hasBlocking = true;
      }
      if (f.code === CostEvidenceFindingCode.ConflictingEvidence) hasConflicting = true;
      if (
        f.code === CostEvidenceFindingCode.StaleEvidence ||
        f.code === CostEvidenceFindingCode.FutureDatedEvidence
      ) {
        hasStale = true;
      }
      if (f.code === CostEvidenceFindingCode.UnverifiedEvidence) hasUnverified = true;
      if (
        f.code === CostEvidenceFindingCode.MissingEvidence ||
        f.code === CostEvidenceFindingCode.UnknownEvidence ||
        f.code === CostEvidenceFindingCode.EmptySnapshot ||
        f.code === CostEvidenceFindingCode.UnknownTaxRecoverability
      ) {
        hasInsufficient = true;
      }
      if (
        f.code === CostEvidenceFindingCode.NotProvidedEvidence ||
        f.code === CostEvidenceFindingCode.UnconfiguredSchemeCostPolicy ||
        f.code === CostEvidenceFindingCode.FreshnessUnverified ||
        f.code === CostEvidenceFindingCode.DuplicateReference
      ) {
        hasQualified = true;
      }
    }

    const totalRecords =
      counts.supplierInvoiceCount +
      counts.purchaseLineCount +
      counts.freightHandlingCount +
      counts.discountRebateCount +
      counts.freeGoodsSchemeCount +
      counts.taxComponentCount;

    let status: CostDataQualityStatus = 'VALID';
    if (snapshot === null || hasBlocking) {
      status = hasConflicting ? 'CONFLICTING' : 'INVALID';
    } else if (hasConflicting) {
      status = 'CONFLICTING';
    } else if (hasStale) {
      status = 'STALE';
    } else if (hasUnverified) {
      status = 'UNVERIFIED';
    } else if (hasInsufficient) {
      status = 'INSUFFICIENT_DATA';
    } else if (hasQualified) {
      status = 'QUALIFIED';
    }

    let freshnessStatus: CostFreshnessStatus = 'UNVERIFIED_NO_REFERENCE_TIME';
    if (missingTimestampCount > 0) {
      freshnessStatus = 'MISSING_TIMESTAMP';
    } else if (futureDatedRecordCount > 0) {
      freshnessStatus = 'FUTURE_DATED';
    } else if (staleRecordCount > 0) {
      freshnessStatus = 'STALE';
    } else if (refTimeUtc === null) {
      freshnessStatus = 'UNVERIFIED_NO_REFERENCE_TIME';
    } else if (maxAgeMs === null) {
      freshnessStatus = 'UNVERIFIED_NO_MAX_AGE';
    } else {
      freshnessStatus = 'FRESH';
    }

    const isUsableDownstream = snapshot !== null && !hasBlocking && !hasConflicting;

    return deepFreeze({
      ok: isUsableDownstream,
      snapshot: isUsableDownstream ? snapshot : null,
      quality: {
        schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
        snapshotId,
        status,
        severityCounts,
        completeness: {
          totalRecords,
          ...counts,
          explicitZeroFieldCount,
          missingFieldCount,
          unknownFieldCount,
          notProvidedFieldCount,
          notApplicableFieldCount,
          unknownTaxRecoverabilityCount,
        },
        freshness: {
          status: freshnessStatus,
          referenceTimeUtc: refTimeUtc,
          maxAgeMs,
          oldestObservedAtUtc: oldestMs !== null ? new Date(oldestMs).toISOString() : null,
          newestObservedAtUtc: newestMs !== null ? new Date(newestMs).toISOString() : null,
          staleRecordCount,
          futureDatedRecordCount,
        },
        findings,
        truncatedFindingCount,
        isUsableDownstream,
        nonClaims: COST_EVIDENCE_NON_CLAIMS,
      },
      findings,
      nonClaims: COST_EVIDENCE_NON_CLAIMS,
    });
  };

  const zeroCounts = {
    supplierInvoiceCount: 0,
    purchaseLineCount: 0,
    freightHandlingCount: 0,
    discountRebateCount: 0,
    freeGoodsSchemeCount: 0,
    taxComponentCount: 0,
  };

  // 1. Validate trustedTenantContext strictly (never trust payload.tenantId)
  const ctx = options.trustedTenantContext;
  if (!ctx || typeof ctx !== 'object') {
    pushFinding({
      code: CostEvidenceFindingCode.MissingTenantContext,
      severity: 'critical',
      category: null,
      recordId: null,
      field: 'options.trustedTenantContext',
      explanation: 'Verified auth_token TenantContext is required; payload tenantId is never trusted.',
      blocksSnapshot: true,
      sourceRefId: null,
    });
    return buildResult(null, null, null, null, zeroCounts);
  }
  if (ctx.source !== 'auth_token' || typeof ctx.tenantId !== 'string' || ctx.tenantId.trim().length === 0) {
    pushFinding({
      code: CostEvidenceFindingCode.UntrustedTenantContext,
      severity: 'critical',
      category: null,
      recordId: null,
      field: 'options.trustedTenantContext',
      explanation: 'TenantContext must originate from verified auth_token with a non-empty tenantId.',
      blocksSnapshot: true,
      sourceRefId: null,
    });
    return buildResult(null, null, null, null, zeroCounts);
  }
  const trustedTenantId = ctx.tenantId as TenantId;

  // 2. Structural safety scan (prototype pollution, getters, cycles, depth, size)
  const maxDepth = options.maxNestingDepth ?? MAX_COST_EVIDENCE_NESTING_DEPTH;
  const maxCol = options.maxCollectionSize ?? MAX_COST_EVIDENCE_COLLECTION_SIZE;
  const maxNodes = options.maxTotalNodes ?? MAX_COST_EVIDENCE_TOTAL_NODES;

  const safety = scanObjectSafety(rawSnapshot, maxDepth, maxCol, maxNodes);
  if (!safety.ok) {
    pushFinding({
      code: safety.code,
      severity: 'critical',
      category: null,
      recordId: null,
      field: safety.field,
      explanation: safety.explanation,
      blocksSnapshot: true,
      sourceRefId: null,
    });
    return buildResult(null, null, null, null, zeroCounts);
  }

  if (!isPlainObjectSafe(rawSnapshot)) {
    pushFinding({
      code: CostEvidenceFindingCode.MalformedInput,
      severity: 'critical',
      category: null,
      recordId: null,
      field: 'snapshot',
      explanation: 'Cost evidence snapshot must be a plain JSON object.',
      blocksSnapshot: true,
      sourceRefId: null,
    });
    return buildResult(null, null, null, null, zeroCounts);
  }

  // 3. Explicit referenceTime & freshness settings (zero Date.now())
  let refTime: NormalizedTimestamp | null = null;
  if (options.referenceTime !== undefined && options.referenceTime !== null) {
    const rt = parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime');
    if (!rt.valid) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidTimestamp,
        severity: 'error',
        category: null,
        recordId: null,
        field: 'options.referenceTime',
        explanation: rt.explanation,
        blocksSnapshot: true,
        sourceRefId: null,
      });
    } else {
      refTime = rt.value;
    }
  }
  const maxAgeMs =
    options.maxAgeMs !== undefined && options.maxAgeMs !== null
      ? options.maxAgeMs
      : null;
  if (maxAgeMs !== null && (typeof maxAgeMs !== 'number' || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0)) {
    pushFinding({
      code: CostEvidenceFindingCode.MalformedInput,
      severity: 'error',
      category: null,
      recordId: null,
      field: 'options.maxAgeMs',
      explanation: 'options.maxAgeMs must be a non-negative safe integer when supplied.',
      blocksSnapshot: true,
      sourceRefId: null,
    });
  }
  const validMaxAgeMs =
    maxAgeMs !== null && typeof maxAgeMs === 'number' && Number.isSafeInteger(maxAgeMs) && maxAgeMs >= 0
      ? maxAgeMs
      : null;
  const futureSkewMs =
    typeof options.allowedFutureSkewMs === 'number' &&
    Number.isSafeInteger(options.allowedFutureSkewMs) &&
    options.allowedFutureSkewMs >= 0
      ? options.allowedFutureSkewMs
      : 0;

  // Helpers scoped to validation run
  const checkStrictId = (
    raw: unknown,
    field: string,
    category: CostEvidenceCategory | null,
    recordId: string | null,
    required: boolean,
  ): string | null => {
    if (raw === undefined || raw === null) {
      if (required) {
        pushFinding({
          code: CostEvidenceFindingCode.InvalidIdentifier,
          severity: 'error',
          category,
          recordId,
          field,
          explanation: `${field} is required.`,
          blocksSnapshot: true,
          sourceRefId: null,
        });
      }
      return null;
    }
    const res = validateBatchIdentifierStrict(raw, field);
    if (!res.valid) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidIdentifier,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: res.message,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return null;
    }
    return res.value;
  };

  const checkOptionalText = (
    raw: unknown,
    field: string,
    category: CostEvidenceCategory | null,
    recordId: string | null,
    required: boolean,
  ): string | null => {
    if (raw === undefined || raw === null) {
      if (required) {
        pushFinding({
          code: CostEvidenceFindingCode.InvalidTextField,
          severity: 'error',
          category,
          recordId,
          field,
          explanation: `${field} is required.`,
          blocksSnapshot: true,
          sourceRefId: null,
        });
      }
      return null;
    }
    if (
      typeof raw !== 'string' ||
      raw.length === 0 ||
      raw.length > MAX_COST_TEXT_FIELD_LENGTH ||
      raw !== raw.trim() ||
      SAFE_TEXT_CTRL_RE.test(raw)
    ) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidTextField,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `${field} must be a trimmed non-empty string (1–${MAX_COST_TEXT_FIELD_LENGTH} chars, no control chars).`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return null;
    }
    return raw;
  };

  const checkWarehouseGrant = (
    whId: WarehouseId | null,
    field: string,
    category: CostEvidenceCategory | null,
    recordId: string | null,
  ) => {
    if (whId === null) return;
    const grant = options.warehouseAccessGrant;
    if (!grant || grant.status !== 'explicit_allowlist') {
      pushFinding({
        code: CostEvidenceFindingCode.UnverifiableWarehouseReference,
        severity: 'critical',
        category,
        recordId,
        field,
        explanation: `Warehouse "${whId}" cannot be verified without an explicit WarehouseAccessGrant (MW-GAP-10).`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return;
    }
    if (grant.tenantId !== trustedTenantId) {
      pushFinding({
        code: CostEvidenceFindingCode.CrossTenantEvidence,
        severity: 'critical',
        category,
        recordId,
        field,
        explanation: 'WarehouseAccessGrant tenantId does not match verified TenantContext.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return;
    }
    if (!grant.allowedWarehouseIds.includes(whId)) {
      pushFinding({
        code: CostEvidenceFindingCode.UnauthorizedWarehouseReference,
        severity: 'critical',
        category,
        recordId,
        field,
        explanation: `Warehouse "${whId}" is not authorized by WarehouseAccessGrant.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
    }
  };

  const checkSourceProvenance = (
    raw: unknown,
    field: string,
    category: CostEvidenceCategory,
    recordId: string | null,
  ): CostEvidenceSourceProvenance | null => {
    if (!isPlainObjectSafe(raw)) {
      missingTimestampCount += 1;
      pushFinding({
        code: CostEvidenceFindingCode.MissingProvenance,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `${field} provenance object is required.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return null;
    }
    const sourceRefId = checkStrictId(raw.sourceRefId, `${field}.sourceRefId`, category, recordId, true);
    const sourceSystem = checkStrictId(raw.sourceSystem, `${field}.sourceSystem`, category, recordId, true);
    const sourceRevision = checkOptionalText(raw.sourceRevision, `${field}.sourceRevision`, category, recordId, false);
    const srcTenant = checkStrictId(raw.tenantId, `${field}.tenantId`, category, recordId, true);
    if (srcTenant !== null && srcTenant !== trustedTenantId) {
      pushFinding({
        code: CostEvidenceFindingCode.CrossTenantEvidence,
        severity: 'critical',
        category,
        recordId,
        field: `${field}.tenantId`,
        explanation: `Source provenance tenantId "${srcTenant}" does not match verified auth_token tenantId.`,
        blocksSnapshot: true,
        sourceRefId,
      });
    }

    const condRaw = raw.condition;
    if (typeof condRaw !== 'string' || !EVIDENCE_CONDITIONS.has(condRaw)) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidEnum,
        severity: 'error',
        category,
        recordId,
        field: `${field}.condition`,
        explanation: `${field}.condition must be a valid EvidenceCondition.`,
        blocksSnapshot: true,
        sourceRefId,
      });
      return null;
    }
    const condition = condRaw as EvidenceCondition;
    if (condition !== EvidenceCondition.Verified) {
      pushFinding({
        code:
          condition === EvidenceCondition.Conflicting
            ? CostEvidenceFindingCode.ConflictingEvidence
            : condition === EvidenceCondition.Stale
              ? CostEvidenceFindingCode.StaleEvidence
              : CostEvidenceFindingCode.UnverifiedEvidence,
        severity: condition === EvidenceCondition.Conflicting ? 'error' : 'warning',
        category,
        recordId,
        field: `${field}.condition`,
        explanation: `Source evidence condition is "${condition}" (not VERIFIED).`,
        blocksSnapshot: condition === EvidenceCondition.Conflicting,
        sourceRefId,
      });
    }

    const obsRes = parseStrictIsoTimestamp(raw.observedAt, `${field}.observedAt`);
    let observedAt: NormalizedTimestamp | null = null;
    if (!obsRes.valid) {
      missingTimestampCount += 1;
      pushFinding({
        code: CostEvidenceFindingCode.InvalidTimestamp,
        severity: 'error',
        category,
        recordId,
        field: `${field}.observedAt`,
        explanation: obsRes.explanation,
        blocksSnapshot: true,
        sourceRefId,
      });
    } else {
      observedAt = obsRes.value;
      if (oldestMs === null || observedAt.epochMs < oldestMs) oldestMs = observedAt.epochMs;
      if (newestMs === null || observedAt.epochMs > newestMs) newestMs = observedAt.epochMs;

      if (refTime !== null) {
        if (observedAt.epochMs > refTime.epochMs + futureSkewMs) {
          futureDatedRecordCount += 1;
          pushFinding({
            code: CostEvidenceFindingCode.FutureDatedEvidence,
            severity: 'warning',
            category,
            recordId,
            field: `${field}.observedAt`,
            explanation: `observedAt (${observedAt.utc}) is after referenceTime (${refTime.utc}).`,
            blocksSnapshot: false,
            sourceRefId,
          });
        } else if (validMaxAgeMs !== null && refTime.epochMs - observedAt.epochMs > validMaxAgeMs) {
          staleRecordCount += 1;
          pushFinding({
            code: CostEvidenceFindingCode.StaleEvidence,
            severity: 'warning',
            category,
            recordId,
            field: `${field}.observedAt`,
            explanation: `observedAt (${observedAt.utc}) exceeds maxAgeMs (${validMaxAgeMs}).`,
            blocksSnapshot: false,
            sourceRefId,
          });
        }
      } else {
        pushFinding({
          code: CostEvidenceFindingCode.FreshnessUnverified,
          severity: 'info',
          category,
          recordId,
          field: `${field}.observedAt`,
          explanation: 'No explicit referenceTime supplied; freshness cannot be verified.',
          blocksSnapshot: false,
          sourceRefId,
        });
      }
    }

    let effectiveAt: NormalizedTimestamp | null = null;
    if (raw.effectiveAt !== undefined && raw.effectiveAt !== null) {
      const effRes = parseStrictIsoTimestamp(raw.effectiveAt, `${field}.effectiveAt`);
      if (!effRes.valid) {
        pushFinding({
          code: CostEvidenceFindingCode.InvalidTimestamp,
          severity: 'error',
          category,
          recordId,
          field: `${field}.effectiveAt`,
          explanation: effRes.explanation,
          blocksSnapshot: true,
          sourceRefId,
        });
      } else {
        effectiveAt = effRes.value;
      }
    }

    let recordedAt: NormalizedTimestamp | null = null;
    if (raw.recordedAt !== undefined && raw.recordedAt !== null) {
      const recRes = parseStrictIsoTimestamp(raw.recordedAt, `${field}.recordedAt`);
      if (!recRes.valid) {
        pushFinding({
          code: CostEvidenceFindingCode.InvalidTimestamp,
          severity: 'error',
          category,
          recordId,
          field: `${field}.recordedAt`,
          explanation: recRes.explanation,
          blocksSnapshot: true,
          sourceRefId,
        });
      } else {
        recordedAt = recRes.value;
      }
    }

    if (effectiveAt && recordedAt && recordedAt.epochMs < effectiveAt.epochMs) {
      pushFinding({
        code: CostEvidenceFindingCode.TimestampOrderInvalid,
        severity: 'warning',
        category,
        recordId,
        field: `${field}.recordedAt`,
        explanation: `recordedAt (${recordedAt.utc}) precedes effectiveAt (${effectiveAt.utc}).`,
        blocksSnapshot: false,
        sourceRefId,
      });
    }

    if (!sourceRefId || !sourceSystem || !observedAt) return null;
    return Object.freeze({
      sourceRefId,
      sourceSystem,
      sourceRevision,
      tenantId: trustedTenantId,
      observedAt,
      effectiveAt,
      recordedAt,
      condition,
      isAuthoritativeClaim: false,
    });
  };

  const checkCurrency = (
    raw: unknown,
    field: string,
    category: CostEvidenceCategory,
    recordId: string | null,
    expected: SupportedCostCurrency,
  ): SupportedCostCurrency => {
    if (raw === undefined || raw === null) {
      pushFinding({
        code: CostEvidenceFindingCode.MissingCurrency,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `${field} is required.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return expected;
    }
    if (raw !== SUPPORTED_COST_CURRENCY) {
      pushFinding({
        code:
          typeof raw === 'string' && raw.length > 0
            ? CostEvidenceFindingCode.UnsupportedCurrency
            : CostEvidenceFindingCode.MissingCurrency,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `Unsupported currency "${String(raw)}"; only "${SUPPORTED_COST_CURRENCY}" is verified without FX conversion.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return expected;
    }
    if (raw !== expected) {
      pushFinding({
        code: CostEvidenceFindingCode.CurrencyMismatch,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `Currency "${raw}" mismatches snapshot currency "${expected}".`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
    }
    return SUPPORTED_COST_CURRENCY;
  };

  const checkFieldEnvelope = <T>(
    raw: unknown,
    field: string,
    category: CostEvidenceCategory,
    recordId: string | null,
    parsePresent: (val: unknown) => { readonly valid: true; readonly value: T; readonly isExplicitZero: boolean } | { readonly valid: false; readonly code: CostEvidenceFindingCode; readonly explanation: string },
  ): CostEvidenceField<T> => {
    if (!isPlainObjectSafe(raw)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `${field} must be a plain field envelope { availability, value }.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return Object.freeze({ availability: CostEvidenceAvailabilityState.Missing, value: null });
    }
    const availRaw = raw.availability;
    if (typeof availRaw !== 'string' || !AVAILABILITY_STATES.has(availRaw)) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidEnum,
        severity: 'error',
        category,
        recordId,
        field: `${field}.availability`,
        explanation: `${field}.availability must be a valid CostEvidenceAvailabilityState.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return Object.freeze({ availability: CostEvidenceAvailabilityState.Unknown, value: null });
    }
    const availability = availRaw as CostEvidenceAvailabilityState;
    const val = raw.value;

    if (availability !== CostEvidenceAvailabilityState.Present) {
      if (val !== undefined && val !== null) {
        pushFinding({
          code: CostEvidenceFindingCode.UnexpectedValueForNonPresentState,
          severity: 'error',
          category,
          recordId,
          field: `${field}.value`,
          explanation: `${field}.value must be null when availability is "${availability}".`,
          blocksSnapshot: true,
          sourceRefId: null,
        });
      }
      if (availability === CostEvidenceAvailabilityState.Missing) {
        missingFieldCount += 1;
        pushFinding({
          code: CostEvidenceFindingCode.MissingEvidence,
          severity: 'warning',
          category,
          recordId,
          field,
          explanation: `${field} is explicitly MISSING (never treated as zero).`,
          blocksSnapshot: false,
          sourceRefId: null,
        });
      } else if (availability === CostEvidenceAvailabilityState.Unknown) {
        unknownFieldCount += 1;
        pushFinding({
          code: CostEvidenceFindingCode.UnknownEvidence,
          severity: 'warning',
          category,
          recordId,
          field,
          explanation: `${field} is explicitly UNKNOWN (never treated as zero).`,
          blocksSnapshot: false,
          sourceRefId: null,
        });
      } else if (availability === CostEvidenceAvailabilityState.NotProvided) {
        notProvidedFieldCount += 1;
        pushFinding({
          code: CostEvidenceFindingCode.NotProvidedEvidence,
          severity: 'info',
          category,
          recordId,
          field,
          explanation: `${field} is NOT_PROVIDED.`,
          blocksSnapshot: false,
          sourceRefId: null,
        });
      } else {
        notApplicableFieldCount += 1;
      }
      return Object.freeze({ availability, value: null });
    }

    if (val === undefined || val === null) {
      pushFinding({
        code: CostEvidenceFindingCode.MissingValueForPresentState,
        severity: 'error',
        category,
        recordId,
        field: `${field}.value`,
        explanation: `${field}.value is required when availability is PRESENT.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return Object.freeze({ availability: CostEvidenceAvailabilityState.Missing, value: null });
    }

    const parsed = parsePresent(val);
    if (!parsed.valid) {
      pushFinding({
        code: parsed.code,
        severity: 'error',
        category,
        recordId,
        field: `${field}.value`,
        explanation: parsed.explanation,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return Object.freeze({ availability: CostEvidenceAvailabilityState.Missing, value: null });
    }
    if (parsed.isExplicitZero) explicitZeroFieldCount += 1;
    return Object.freeze({ availability, value: parsed.value });
  };

  const checkIdArray = (
    raw: unknown,
    field: string,
    category: CostEvidenceCategory,
    recordId: string | null,
  ): readonly string[] => {
    if (raw === undefined || raw === null) return Object.freeze([]);
    if (!Array.isArray(raw)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `${field} must be an array of identifier strings.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return Object.freeze([]);
    }
    const out: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const id = checkStrictId(raw[i], `${field}[${i}]`, category, recordId, true);
      if (id !== null) out.push(id);
    }
    return Object.freeze([...out].sort(compareAscii));
  };

  // 4. Snapshot header checks
  if (rawSnapshot.schemaVersion !== COST_EVIDENCE_SCHEMA_VERSION) {
    pushFinding({
      code: CostEvidenceFindingCode.SchemaVersionMismatch,
      severity: 'error',
      category: null,
      recordId: null,
      field: 'snapshot.schemaVersion',
      explanation: `Expected schemaVersion "${COST_EVIDENCE_SCHEMA_VERSION}".`,
      blocksSnapshot: true,
      sourceRefId: null,
    });
  }
  const snapshotId = checkStrictId(rawSnapshot.snapshotId, 'snapshot.snapshotId', null, null, true);

  // Payload tenantId is NEVER trusted; reject if explicitly supplied and mismatched
  if (rawSnapshot.tenantId !== undefined && rawSnapshot.tenantId !== null) {
    if (typeof rawSnapshot.tenantId !== 'string' || rawSnapshot.tenantId !== trustedTenantId) {
      pushFinding({
        code: CostEvidenceFindingCode.CrossTenantEvidence,
        severity: 'critical',
        category: null,
        recordId: null,
        field: 'snapshot.tenantId',
        explanation: 'Caller payload tenantId does not match verified auth_token TenantContext.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
    }
  }

  const snapshotCurrency = checkCurrency(
    rawSnapshot.currency,
    'snapshot.currency',
    CostEvidenceCategory.PurchaseLineCost,
    snapshotId,
    SUPPORTED_COST_CURRENCY,
  );

  const snapshotWarehouseId = checkStrictId(
    rawSnapshot.warehouseId,
    'snapshot.warehouseId',
    null,
    snapshotId,
    false,
  ) as WarehouseId | null;
  checkWarehouseGrant(snapshotWarehouseId, 'snapshot.warehouseId', null, snapshotId);

  const capturedAtRes = parseStrictIsoTimestamp(rawSnapshot.capturedAt, 'snapshot.capturedAt');
  let capturedAt: NormalizedTimestamp | null = null;
  if (!capturedAtRes.valid) {
    missingTimestampCount += 1;
    pushFinding({
      code: CostEvidenceFindingCode.InvalidTimestamp,
      severity: 'error',
      category: null,
      recordId: snapshotId,
      field: 'snapshot.capturedAt',
      explanation: capturedAtRes.explanation,
      blocksSnapshot: true,
      sourceRefId: null,
    });
  } else {
    capturedAt = capturedAtRes.value;
  }

  const readArraySection = (key: string): readonly unknown[] => {
    const val = rawSnapshot[key];
    if (val === undefined || val === null) return [];
    if (!Array.isArray(val)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category: null,
        recordId: snapshotId,
        field: `snapshot.${key}`,
        explanation: `snapshot.${key} must be an array when supplied.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return [];
    }
    return val;
  };

  const rawInvoices = readArraySection('supplierInvoices');
  const rawLines = readArraySection('purchaseLines');
  const rawFreight = readArraySection('freightHandling');
  const rawDiscounts = readArraySection('discountsRebates');
  const rawFreeGoods = readArraySection('freeGoodsSchemes');
  const rawTaxes = readArraySection('taxComponents');

  const counts = {
    supplierInvoiceCount: rawInvoices.length,
    purchaseLineCount: rawLines.length,
    freightHandlingCount: rawFreight.length,
    discountRebateCount: rawDiscounts.length,
    freeGoodsSchemeCount: rawFreeGoods.length,
    taxComponentCount: rawTaxes.length,
  };

  // Duplicate/conflict tracking STRICTLY within this caller snapshot (no persistence/idempotency claims)
  const trackDuplicateOrConflict = (
    map: Map<string, string>,
    id: string,
    normalizedRecord: unknown,
    category: CostEvidenceCategory,
    field: string,
  ) => {
    const fingerprint = canonicalStableJson(normalizedRecord);
    const prev = map.get(id);
    if (prev !== undefined) {
      if (prev === fingerprint) {
        pushFinding({
          code: CostEvidenceFindingCode.DuplicateReference,
          severity: 'warning',
          category,
          recordId: id,
          field,
          explanation: `Duplicate reference "${id}" within snapshot (no durable idempotency semantics assumed).`,
          blocksSnapshot: false,
          sourceRefId: null,
        });
      } else {
        pushFinding({
          code: CostEvidenceFindingCode.ConflictingEvidence,
          severity: 'error',
          category,
          recordId: id,
          field,
          explanation: `Conflicting records share identifier "${id}" with differing payloads.`,
          blocksSnapshot: true,
          sourceRefId: null,
        });
      }
    } else {
      map.set(id, fingerprint);
    }
  };

  // Parse helpers for amounts, rates, quantities
  const parsePaisa = (val: unknown) => {
    const r = normalizePaisaEvidenceAmount(val, {
      expectedCurrency: snapshotCurrency,
      allowNegative: false,
    });
    if (!r.valid) return r;
    return { valid: true as const, value: r.value, isExplicitZero: r.value.isExplicitZero };
  };
  const parseRate = (val: unknown) => {
    const r = normalizeNeutralExactDecimalRate(val, { allowNegative: false });
    if (!r.valid) return r;
    return { valid: true as const, value: r.value, isExplicitZero: r.value.isExplicitZero };
  };
  const parseQty = (val: unknown) => {
    const r = normalizeEvidenceQuantity(val);
    if (!r.valid) {
      return {
        valid: false as const,
        code: CostEvidenceFindingCode.InvalidQuantity,
        explanation: r.explanation,
      };
    }
    return { valid: true as const, value: r.value, isExplicitZero: r.value.isExplicitZero };
  };

  const checkLinkage = (
    raw: unknown,
    field: string,
    category: CostEvidenceCategory,
    recordId: string | null,
  ): InventoryAuthorityLinkage => {
    if (!isPlainObjectSafe(raw)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `${field} linkage object is required.`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
      return Object.freeze({
        productId: null,
        baseUnitId: null,
        batchId: null,
        warehouseId: null,
        inventoryTransactionId: null,
        stockMovementId: null,
      });
    }
    const productId = checkStrictId(raw.productId, `${field}.productId`, category, recordId, false) as ProductId | null;
    const baseUnitId = checkStrictId(raw.baseUnitId, `${field}.baseUnitId`, category, recordId, false) as UnitId | null;
    const batchId = checkStrictId(raw.batchId, `${field}.batchId`, category, recordId, false) as BatchId | null;
    const warehouseId = checkStrictId(raw.warehouseId, `${field}.warehouseId`, category, recordId, false) as WarehouseId | null;
    const inventoryTransactionId = checkStrictId(raw.inventoryTransactionId, `${field}.inventoryTransactionId`, category, recordId, false) as InventoryTransactionId | null;
    const stockMovementId = checkStrictId(raw.stockMovementId, `${field}.stockMovementId`, category, recordId, false) as StockMovementId | null;

    checkWarehouseGrant(warehouseId, `${field}.warehouseId`, category, recordId);

    return Object.freeze({
      productId,
      baseUnitId,
      batchId,
      warehouseId,
      inventoryTransactionId,
      stockMovementId,
    });
  };

  // 5. Parse Supplier Invoices
  const invoiceMap = new Map<string, string>();
  const invoiceByRef = new Map<string, NormalizedSupplierInvoiceRef>();
  const supplierInvoices: NormalizedSupplierInvoiceRef[] = [];

  for (let i = 0; i < rawInvoices.length; i += 1) {
    const row = rawInvoices[i];
    const base = `snapshot.supplierInvoices[${i}]`;
    if (!isPlainObjectSafe(row)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category: CostEvidenceCategory.SupplierInvoiceRef,
        recordId: null,
        field: base,
        explanation: 'Supplier invoice entry must be a plain object.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const invoiceRefId = checkStrictId(row.invoiceRefId, `${base}.invoiceRefId`, CostEvidenceCategory.SupplierInvoiceRef, null, true);
    const supplierId = checkStrictId(row.supplierId, `${base}.supplierId`, CostEvidenceCategory.SupplierInvoiceRef, invoiceRefId, true) as SupplierId | null;
    const invoiceNumber = checkOptionalText(row.invoiceNumber, `${base}.invoiceNumber`, CostEvidenceCategory.SupplierInvoiceRef, invoiceRefId, true);
    const invDateRes = validateIsoDateOnly(row.invoiceDate, `${base}.invoiceDate`);
    if (!invDateRes.valid) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidDate,
        severity: 'error',
        category: CostEvidenceCategory.SupplierInvoiceRef,
        recordId: invoiceRefId,
        field: `${base}.invoiceDate`,
        explanation: invDateRes.message,
        blocksSnapshot: true,
        sourceRefId: null,
      });
    }
    const currency = checkCurrency(row.currency, `${base}.currency`, CostEvidenceCategory.SupplierInvoiceRef, invoiceRefId, snapshotCurrency);
    const totalAmount = checkFieldEnvelope(row.totalAmount, `${base}.totalAmount`, CostEvidenceCategory.SupplierInvoiceRef, invoiceRefId, parsePaisa);
    const warehouseId = checkStrictId(row.warehouseId, `${base}.warehouseId`, CostEvidenceCategory.SupplierInvoiceRef, invoiceRefId, false) as WarehouseId | null;
    checkWarehouseGrant(warehouseId, `${base}.warehouseId`, CostEvidenceCategory.SupplierInvoiceRef, invoiceRefId);
    const source = checkSourceProvenance(row.source, `${base}.source`, CostEvidenceCategory.SupplierInvoiceRef, invoiceRefId);

    if (invoiceRefId && supplierId && invoiceNumber && invDateRes.valid && source) {
      const normalized: NormalizedSupplierInvoiceRef = Object.freeze({
        recordId: invoiceRefId,
        invoiceRefId,
        supplierId,
        invoiceNumber,
        invoiceDate: invDateRes.value,
        currency,
        totalAmount,
        warehouseId,
        source,
      });
      trackDuplicateOrConflict(invoiceMap, invoiceRefId, normalized, CostEvidenceCategory.SupplierInvoiceRef, `${base}.invoiceRefId`);
      invoiceByRef.set(invoiceRefId, normalized);
      supplierInvoices.push(normalized);
    }
  }

  // Track product -> unit consistency across snapshot (NO conversion engine!)
  const productUnits = new Map<string, UnitId>();
  const checkProductUnitConsistency = (
    productId: ProductId | null,
    unitId: UnitId | null,
    field: string,
    category: CostEvidenceCategory,
    recordId: string | null,
  ) => {
    if (!productId || !unitId) return;
    const prev = productUnits.get(productId);
    if (prev && prev !== unitId) {
      pushFinding({
        code: CostEvidenceFindingCode.UnitMismatch,
        severity: 'error',
        category,
        recordId,
        field,
        explanation: `Product "${productId}" references conflicting base units ("${prev}" vs "${unitId}").`,
        blocksSnapshot: true,
        sourceRefId: null,
      });
    } else {
      productUnits.set(productId, unitId);
    }
  };

  // 6. Parse Purchase Lines
  const lineMap = new Map<string, string>();
  const lineIdSet = new Set<string>();
  const purchaseLines: NormalizedPurchaseLineCostEvidence[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const row = rawLines[i];
    const base = `snapshot.purchaseLines[${i}]`;
    if (!isPlainObjectSafe(row)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category: CostEvidenceCategory.PurchaseLineCost,
        recordId: null,
        field: base,
        explanation: 'Purchase line entry must be a plain object.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const lineId = checkStrictId(row.lineId, `${base}.lineId`, CostEvidenceCategory.PurchaseLineCost, null, true);
    const supplierInvoiceRefId = checkStrictId(row.supplierInvoiceRefId, `${base}.supplierInvoiceRefId`, CostEvidenceCategory.PurchaseLineCost, lineId, false);
    const supplierId = checkStrictId(row.supplierId, `${base}.supplierId`, CostEvidenceCategory.PurchaseLineCost, lineId, false) as SupplierId | null;
    const linkage = checkLinkage(row.linkage, `${base}.linkage`, CostEvidenceCategory.PurchaseLineCost, lineId);
    checkProductUnitConsistency(linkage.productId, linkage.baseUnitId, `${base}.linkage.baseUnitId`, CostEvidenceCategory.PurchaseLineCost, lineId);
    const currency = checkCurrency(row.currency, `${base}.currency`, CostEvidenceCategory.PurchaseLineCost, lineId, snapshotCurrency);
    const paidQuantity = checkFieldEnvelope(row.paidQuantity, `${base}.paidQuantity`, CostEvidenceCategory.PurchaseLineCost, lineId, parseQty);
    const extendedLineAmount = checkFieldEnvelope(row.extendedLineAmount, `${base}.extendedLineAmount`, CostEvidenceCategory.PurchaseLineCost, lineId, parsePaisa);
    const unitCostRate = checkFieldEnvelope(row.unitCostRate, `${base}.unitCostRate`, CostEvidenceCategory.PurchaseLineCost, lineId, parseRate);
    const source = checkSourceProvenance(row.source, `${base}.source`, CostEvidenceCategory.PurchaseLineCost, lineId);

    if (supplierInvoiceRefId) {
      const linkedInv = invoiceByRef.get(supplierInvoiceRefId);
      if (linkedInv && supplierId && linkedInv.supplierId !== supplierId) {
        pushFinding({
          code: CostEvidenceFindingCode.ConflictingEvidence,
          severity: 'error',
          category: CostEvidenceCategory.PurchaseLineCost,
          recordId: lineId,
          field: `${base}.supplierId`,
          explanation: `Purchase line supplierId "${supplierId}" conflicts with linked invoice supplierId "${linkedInv.supplierId}".`,
          blocksSnapshot: true,
          sourceRefId: source?.sourceRefId ?? null,
        });
      }
    }

    if (lineId && source) {
      const normalized: NormalizedPurchaseLineCostEvidence = Object.freeze({
        recordId: lineId,
        lineId,
        supplierInvoiceRefId,
        supplierId,
        linkage,
        currency,
        paidQuantity,
        extendedLineAmount,
        unitCostRate,
        source,
      });
      trackDuplicateOrConflict(lineMap, lineId, normalized, CostEvidenceCategory.PurchaseLineCost, `${base}.lineId`);
      lineIdSet.add(lineId);
      purchaseLines.push(normalized);
    }
  }

  // 7. Parse Freight & Handling (NO allocation)
  const freightMap = new Map<string, string>();
  const freightHandling: NormalizedFreightHandlingEvidence[] = [];

  for (let i = 0; i < rawFreight.length; i += 1) {
    const row = rawFreight[i];
    const base = `snapshot.freightHandling[${i}]`;
    if (!isPlainObjectSafe(row)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category: CostEvidenceCategory.FreightHandling,
        recordId: null,
        field: base,
        explanation: 'Freight/handling entry must be a plain object.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const componentId = checkStrictId(row.componentId, `${base}.componentId`, CostEvidenceCategory.FreightHandling, null, true);
    if (typeof row.componentKind !== 'string' || !FREIGHT_KINDS.has(row.componentKind)) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidEnum,
        severity: 'error',
        category: CostEvidenceCategory.FreightHandling,
        recordId: componentId,
        field: `${base}.componentKind`,
        explanation: 'Invalid freight/handling componentKind.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const currency = checkCurrency(row.currency, `${base}.currency`, CostEvidenceCategory.FreightHandling, componentId, snapshotCurrency);
    const amount = checkFieldEnvelope(row.amount, `${base}.amount`, CostEvidenceCategory.FreightHandling, componentId, parsePaisa);
    const linkedInvoiceRefIds = checkIdArray(row.linkedInvoiceRefIds, `${base}.linkedInvoiceRefIds`, CostEvidenceCategory.FreightHandling, componentId);
    const linkedPurchaseLineIds = checkIdArray(row.linkedPurchaseLineIds, `${base}.linkedPurchaseLineIds`, CostEvidenceCategory.FreightHandling, componentId);
    const warehouseId = checkStrictId(row.warehouseId, `${base}.warehouseId`, CostEvidenceCategory.FreightHandling, componentId, false) as WarehouseId | null;
    checkWarehouseGrant(warehouseId, `${base}.warehouseId`, CostEvidenceCategory.FreightHandling, componentId);
    const source = checkSourceProvenance(row.source, `${base}.source`, CostEvidenceCategory.FreightHandling, componentId);

    if (componentId && source) {
      const normalized: NormalizedFreightHandlingEvidence = Object.freeze({
        recordId: componentId,
        componentId,
        componentKind: row.componentKind as FreightHandlingComponentKind,
        currency,
        amount,
        linkedInvoiceRefIds,
        linkedPurchaseLineIds,
        warehouseId,
        source,
      });
      trackDuplicateOrConflict(freightMap, componentId, normalized, CostEvidenceCategory.FreightHandling, `${base}.componentId`);
      freightHandling.push(normalized);
    }
  }

  // 8. Parse Trade Discounts & Rebates (NO netting/allocation)
  const discountMap = new Map<string, string>();
  const discountsRebates: NormalizedTradeDiscountRebateEvidence[] = [];

  for (let i = 0; i < rawDiscounts.length; i += 1) {
    const row = rawDiscounts[i];
    const base = `snapshot.discountsRebates[${i}]`;
    if (!isPlainObjectSafe(row)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category: CostEvidenceCategory.TradeDiscountRebate,
        recordId: null,
        field: base,
        explanation: 'Discount/rebate entry must be a plain object.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const discountId = checkStrictId(row.discountId, `${base}.discountId`, CostEvidenceCategory.TradeDiscountRebate, null, true);
    if (typeof row.discountKind !== 'string' || !DISCOUNT_KINDS.has(row.discountKind)) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidEnum,
        severity: 'error',
        category: CostEvidenceCategory.TradeDiscountRebate,
        recordId: discountId,
        field: `${base}.discountKind`,
        explanation: 'Invalid discountKind.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    if (typeof row.timing !== 'string' || !DISCOUNT_TIMINGS.has(row.timing)) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidEnum,
        severity: 'error',
        category: CostEvidenceCategory.TradeDiscountRebate,
        recordId: discountId,
        field: `${base}.timing`,
        explanation: 'Invalid discount timing.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const currency = checkCurrency(row.currency, `${base}.currency`, CostEvidenceCategory.TradeDiscountRebate, discountId, snapshotCurrency);
    const amount = checkFieldEnvelope(row.amount, `${base}.amount`, CostEvidenceCategory.TradeDiscountRebate, discountId, parsePaisa);
    const rateRaw = checkFieldEnvelope(row.rateRaw, `${base}.rateRaw`, CostEvidenceCategory.TradeDiscountRebate, discountId, parseRate);
    const linkedInvoiceRefIds = checkIdArray(row.linkedInvoiceRefIds, `${base}.linkedInvoiceRefIds`, CostEvidenceCategory.TradeDiscountRebate, discountId);
    const linkedPurchaseLineIds = checkIdArray(row.linkedPurchaseLineIds, `${base}.linkedPurchaseLineIds`, CostEvidenceCategory.TradeDiscountRebate, discountId);
    const supplierId = checkStrictId(row.supplierId, `${base}.supplierId`, CostEvidenceCategory.TradeDiscountRebate, discountId, false) as SupplierId | null;
    const warehouseId = checkStrictId(row.warehouseId, `${base}.warehouseId`, CostEvidenceCategory.TradeDiscountRebate, discountId, false) as WarehouseId | null;
    checkWarehouseGrant(warehouseId, `${base}.warehouseId`, CostEvidenceCategory.TradeDiscountRebate, discountId);
    const source = checkSourceProvenance(row.source, `${base}.source`, CostEvidenceCategory.TradeDiscountRebate, discountId);

    if (discountId && source) {
      const normalized: NormalizedTradeDiscountRebateEvidence = Object.freeze({
        recordId: discountId,
        discountId,
        discountKind: row.discountKind as DiscountRebateKind,
        timing: row.timing as DiscountTiming,
        currency,
        amount,
        rateRaw,
        linkedInvoiceRefIds,
        linkedPurchaseLineIds,
        supplierId,
        warehouseId,
        source,
      });
      trackDuplicateOrConflict(discountMap, discountId, normalized, CostEvidenceCategory.TradeDiscountRebate, `${base}.discountId`);
      discountsRebates.push(normalized);
    }
  }

  // 9. Parse Free-Goods Schemes (NO dilution or zero-cost policy assumed)
  const schemeMap = new Map<string, string>();
  const freeGoodsSchemes: NormalizedFreeGoodsSchemeEvidence[] = [];

  for (let i = 0; i < rawFreeGoods.length; i += 1) {
    const row = rawFreeGoods[i];
    const base = `snapshot.freeGoodsSchemes[${i}]`;
    if (!isPlainObjectSafe(row)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category: CostEvidenceCategory.FreeGoodsScheme,
        recordId: null,
        field: base,
        explanation: 'Free-goods scheme entry must be a plain object.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const schemeId = checkStrictId(row.schemeId, `${base}.schemeId`, CostEvidenceCategory.FreeGoodsScheme, null, true);
    const schemeRefCode = checkOptionalText(row.schemeRefCode, `${base}.schemeRefCode`, CostEvidenceCategory.FreeGoodsScheme, schemeId, false);
    const linkage = checkLinkage(row.linkage, `${base}.linkage`, CostEvidenceCategory.FreeGoodsScheme, schemeId);
    checkProductUnitConsistency(linkage.productId, linkage.baseUnitId, `${base}.linkage.baseUnitId`, CostEvidenceCategory.FreeGoodsScheme, schemeId);
    const freeQuantity = checkFieldEnvelope(row.freeQuantity, `${base}.freeQuantity`, CostEvidenceCategory.FreeGoodsScheme, schemeId, parseQty);
    const triggerPaidQuantity = checkFieldEnvelope(row.triggerPaidQuantity, `${base}.triggerPaidQuantity`, CostEvidenceCategory.FreeGoodsScheme, schemeId, parseQty);
    const linkedPurchaseLineIds = checkIdArray(row.linkedPurchaseLineIds, `${base}.linkedPurchaseLineIds`, CostEvidenceCategory.FreeGoodsScheme, schemeId);
    const source = checkSourceProvenance(row.source, `${base}.source`, CostEvidenceCategory.FreeGoodsScheme, schemeId);

    pushFinding({
      code: CostEvidenceFindingCode.UnconfiguredSchemeCostPolicy,
      severity: 'info',
      category: CostEvidenceCategory.FreeGoodsScheme,
      recordId: schemeId,
      field: `${base}.costTreatmentPolicyStatus`,
      explanation: 'Free-goods cost treatment policy is unresolved (no dilution, zero-cost layer, or rebate assumption made).',
      blocksSnapshot: false,
      sourceRefId: source?.sourceRefId ?? null,
    });

    if (schemeId && source) {
      const normalized: NormalizedFreeGoodsSchemeEvidence = Object.freeze({
        recordId: schemeId,
        schemeId,
        schemeRefCode,
        linkage,
        freeQuantity,
        triggerPaidQuantity,
        linkedPurchaseLineIds,
        costTreatmentPolicyStatus: 'UNCONFIGURED_POLICY',
        source,
      });
      trackDuplicateOrConflict(schemeMap, schemeId, normalized, CostEvidenceCategory.FreeGoodsScheme, `${base}.schemeId`);
      freeGoodsSchemes.push(normalized);
    }
  }

  // 10. Parse Tax Components (recoverability NEVER inferred or defaulted)
  const taxMap = new Map<string, string>();
  const taxComponents: NormalizedTaxComponentEvidence[] = [];

  for (let i = 0; i < rawTaxes.length; i += 1) {
    const row = rawTaxes[i];
    const base = `snapshot.taxComponents[${i}]`;
    if (!isPlainObjectSafe(row)) {
      pushFinding({
        code: CostEvidenceFindingCode.MalformedInput,
        severity: 'error',
        category: CostEvidenceCategory.TaxComponent,
        recordId: null,
        field: base,
        explanation: 'Tax component entry must be a plain object.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const taxComponentId = checkStrictId(row.taxComponentId, `${base}.taxComponentId`, CostEvidenceCategory.TaxComponent, null, true);
    if (typeof row.taxKind !== 'string' || !TAX_KINDS.has(row.taxKind)) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidEnum,
        severity: 'error',
        category: CostEvidenceCategory.TaxComponent,
        recordId: taxComponentId,
        field: `${base}.taxKind`,
        explanation: 'Invalid taxKind.',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    if (typeof row.recoverabilityStatus !== 'string' || !TAX_RECOVERABILITY_STATES.has(row.recoverabilityStatus)) {
      pushFinding({
        code: CostEvidenceFindingCode.InvalidEnum,
        severity: 'error',
        category: CostEvidenceCategory.TaxComponent,
        recordId: taxComponentId,
        field: `${base}.recoverabilityStatus`,
        explanation: 'recoverabilityStatus must be explicitly supplied (never inferred).',
        blocksSnapshot: true,
        sourceRefId: null,
      });
      continue;
    }
    const recoverabilityStatus = row.recoverabilityStatus as TaxRecoverabilityStatus;
    if (
      recoverabilityStatus === TaxRecoverabilityStatus.Unknown ||
      recoverabilityStatus === TaxRecoverabilityStatus.NotProvided
    ) {
      unknownTaxRecoverabilityCount += 1;
      pushFinding({
        code: CostEvidenceFindingCode.UnknownTaxRecoverability,
        severity: 'warning',
        category: CostEvidenceCategory.TaxComponent,
        recordId: taxComponentId,
        field: `${base}.recoverabilityStatus`,
        explanation: `Tax recoverability is "${recoverabilityStatus}"; tax capitalization/exclusion cannot be assumed.`,
        blocksSnapshot: false,
        sourceRefId: null,
      });
    } else if (recoverabilityStatus === TaxRecoverabilityStatus.NotApplicable) {
      notApplicableFieldCount += 1;
    }
    const currency = checkCurrency(row.currency, `${base}.currency`, CostEvidenceCategory.TaxComponent, taxComponentId, snapshotCurrency);
    const amount = checkFieldEnvelope(row.amount, `${base}.amount`, CostEvidenceCategory.TaxComponent, taxComponentId, parsePaisa);
    const rateRaw = checkFieldEnvelope(row.rateRaw, `${base}.rateRaw`, CostEvidenceCategory.TaxComponent, taxComponentId, parseRate);
    const authorityOrRuleRef = checkOptionalText(row.authorityOrRuleRef, `${base}.authorityOrRuleRef`, CostEvidenceCategory.TaxComponent, taxComponentId, false);
    const linkedInvoiceRefIds = checkIdArray(row.linkedInvoiceRefIds, `${base}.linkedInvoiceRefIds`, CostEvidenceCategory.TaxComponent, taxComponentId);
    const linkedPurchaseLineIds = checkIdArray(row.linkedPurchaseLineIds, `${base}.linkedPurchaseLineIds`, CostEvidenceCategory.TaxComponent, taxComponentId);
    const warehouseId = checkStrictId(row.warehouseId, `${base}.warehouseId`, CostEvidenceCategory.TaxComponent, taxComponentId, false) as WarehouseId | null;
    checkWarehouseGrant(warehouseId, `${base}.warehouseId`, CostEvidenceCategory.TaxComponent, taxComponentId);
    const source = checkSourceProvenance(row.source, `${base}.source`, CostEvidenceCategory.TaxComponent, taxComponentId);

    if (taxComponentId && source) {
      const normalized: NormalizedTaxComponentEvidence = Object.freeze({
        recordId: taxComponentId,
        taxComponentId,
        taxKind: row.taxKind as TaxComponentKind,
        currency,
        amount,
        rateRaw,
        recoverabilityStatus,
        authorityOrRuleRef,
        linkedInvoiceRefIds,
        linkedPurchaseLineIds,
        warehouseId,
        source,
      });
      trackDuplicateOrConflict(taxMap, taxComponentId, normalized, CostEvidenceCategory.TaxComponent, `${base}.taxComponentId`);
      taxComponents.push(normalized);
    }
  }

  // 11. Intra-snapshot linkage diagnostics (warn only if external/unattached ref)
  const checkLinks = (
    invIds: readonly string[],
    lineIds: readonly string[],
    category: CostEvidenceCategory,
    recordId: string,
  ) => {
    for (const id of invIds) {
      if (invoiceByRef.size > 0 && !invoiceByRef.has(id)) {
        pushFinding({
          code: CostEvidenceFindingCode.BrokenLinkageReference,
          severity: 'warning',
          category,
          recordId,
          field: 'linkedInvoiceRefIds',
          explanation: `Referenced invoice "${id}" is not present in this snapshot.`,
          blocksSnapshot: false,
          sourceRefId: null,
        });
      }
    }
    for (const id of lineIds) {
      if (lineIdSet.size > 0 && !lineIdSet.has(id)) {
        pushFinding({
          code: CostEvidenceFindingCode.BrokenLinkageReference,
          severity: 'warning',
          category,
          recordId,
          field: 'linkedPurchaseLineIds',
          explanation: `Referenced purchase line "${id}" is not present in this snapshot.`,
          blocksSnapshot: false,
          sourceRefId: null,
        });
      }
    }
  };

  for (const f of freightHandling) checkLinks(f.linkedInvoiceRefIds, f.linkedPurchaseLineIds, CostEvidenceCategory.FreightHandling, f.componentId);
  for (const d of discountsRebates) checkLinks(d.linkedInvoiceRefIds, d.linkedPurchaseLineIds, CostEvidenceCategory.TradeDiscountRebate, d.discountId);
  for (const s of freeGoodsSchemes) checkLinks([], s.linkedPurchaseLineIds, CostEvidenceCategory.FreeGoodsScheme, s.schemeId);
  for (const t of taxComponents) checkLinks(t.linkedInvoiceRefIds, t.linkedPurchaseLineIds, CostEvidenceCategory.TaxComponent, t.taxComponentId);

  const totalParsed =
    supplierInvoices.length +
    purchaseLines.length +
    freightHandling.length +
    discountsRebates.length +
    freeGoodsSchemes.length +
    taxComponents.length;

  if (totalParsed === 0) {
    pushFinding({
      code: CostEvidenceFindingCode.EmptySnapshot,
      severity: 'warning',
      category: null,
      recordId: snapshotId,
      field: 'snapshot',
      explanation: 'Snapshot contains zero valid cost-evidence records.',
      blocksSnapshot: false,
      sourceRefId: null,
    });
  }

  if (!snapshotId || !capturedAt) {
    return buildResult(null, snapshotId, refTime?.utc ?? null, validMaxAgeMs, counts);
  }

  const sortByRecordId = <T extends { readonly recordId: string }>(arr: T[]): readonly T[] =>
    Object.freeze([...arr].sort((a, b) => compareAscii(a.recordId, b.recordId)));

  const snapshot: NormalizedCostEvidenceSnapshot = Object.freeze({
    schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
    snapshotId,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    currency: snapshotCurrency,
    warehouseId: snapshotWarehouseId,
    capturedAt,
    supplierInvoices: sortByRecordId(supplierInvoices),
    purchaseLines: sortByRecordId(purchaseLines),
    freightHandling: sortByRecordId(freightHandling),
    discountsRebates: sortByRecordId(discountsRebates),
    freeGoodsSchemes: sortByRecordId(freeGoodsSchemes),
    taxComponents: sortByRecordId(taxComponents),
    nonClaims: COST_EVIDENCE_NON_CLAIMS,
  });

  return buildResult(snapshot, snapshotId, refTime?.utc ?? null, validMaxAgeMs, counts);
}
