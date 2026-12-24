/**
 * P3.9.3 — Pure, Deterministic, Policy-Parameterized Landed-Cost Allocation Engine.
 *
 * STRICT SCOPE & BOUNDARIES:
 * - Consumes caller-supplied P3.9.2 `NormalizedCostEvidenceSnapshot` records.
 * - Performs exact BigInt-based landed-cost allocation ONLY for explicitly
 *   authorized eligible components, target lines, allocation basis, and
 *   explicit residual-distribution policy.
 * - Reuses `allocatePaisaByWeights`, `sumPaisa`, `paisaFromInteger`,
 *   `paisaToDecimalString`, `serializePaisa` (`src/shared/money.ts`) and
 *   P3.9.2 / P3.8.2 / P3.7.3 security & evidence primitives verbatim.
 * - NEVER selects a permanent accounting policy or costing method (FIFO, MWA,
 *   Specific Batch).
 * - NEVER creates cost layers, inventory valuation, COGS, gross margin, tax
 *   determinations, free-goods valuation, FX conversions, or financial postings.
 * - NEVER rounds per-unit allocated deltas to paisa; expresses exact per-unit
 *   deltas losslessly as reduced BigInt rational fractions.
 * - ZERO `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero
 *   floating-point arithmetic, zero `process.env`, zero network/fs/DB access,
 *   zero mutation of caller inputs.
 */

import {
  AiAuthorityLevel,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
  QUANTITY_SCALE,
  QUANTITY_SCALE_BIGINT,
} from './constants.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  CostEvidenceAvailabilityState,
  MAX_COST_EVIDENCE_COLLECTION_SIZE,
  MAX_COST_EVIDENCE_FINDINGS,
  MAX_COST_EVIDENCE_NESTING_DEPTH,
  MAX_COST_EVIDENCE_TOTAL_NODES,
  MAX_COST_PAISA,
  MAX_COST_TEXT_FIELD_LENGTH,
  SUPPORTED_COST_CURRENCY,
  TaxRecoverabilityStatus,
  normalizeNeutralExactDecimalRate,
  parseNeutralDecimalToBigIntParts,
  parsePaisaFromCostEvidence,
  type CostEvidenceQualitySummary,
  type CostEvidenceSourceProvenance,
  type DiscountTiming,
  type NeutralExactDecimalRate,
  type NormalizedCostEvidenceSnapshot,
  type NormalizedFreightHandlingEvidence,
  type NormalizedPaisaAmount,
  type NormalizedPurchaseLineCostEvidence,
  type NormalizedTaxComponentEvidence,
  type NormalizedTradeDiscountRebateEvidence,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseScaledQuantityFromEvidence,
  parseStrictIsoTimestamp,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  allocatePaisaByWeights,
  asPaisa,
  paisaFromInteger,
  paisaToDecimalString,
  serializePaisa,
  sumPaisa,
  type PaisaAmount,
} from './money.ts';
import { EvidenceCondition } from './planningContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Safety Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const LANDED_COST_ALLOCATION_SCHEMA_VERSION = 'p3.9.3.v1' as const;

/**
 * Safety bound for scaled rational/weight numerator arithmetic to prevent
 * unbounded BigInt memory growth (DoS guard only — NOT an accounting limit).
 */
export const MAX_ALLOCATION_WEIGHT_SCALED_DIGITS = 48 as const;

export interface LandedCostAllocationNonClaims {
  readonly isAccountingPolicyRatified: false;
  readonly costingMethodSelected: null;
  readonly unitCostPrecisionScaleSelected: false;
  readonly isInventoryValuation: false;
  readonly isCostLayerCreated: false;
  readonly isCogsOrMarginCalculation: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isFreeGoodsValued: false;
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

export const LANDED_COST_ALLOCATION_NON_CLAIMS: LandedCostAllocationNonClaims = Object.freeze({
  isAccountingPolicyRatified: false,
  costingMethodSelected: null,
  unitCostPrecisionScaleSelected: false,
  isInventoryValuation: false,
  isCostLayerCreated: false,
  isCogsOrMarginCalculation: false,
  isTaxDeterminationOrAdvice: false,
  isFreeGoodsValued: false,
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
// Enums & Policy Contracts (All Explicitly Caller-Supplied — Zero Defaults)
// ---------------------------------------------------------------------------

export enum AllocationBasis {
  Quantity = 'QUANTITY',
  ExtendedPurchaseValue = 'EXTENDED_PURCHASE_VALUE',
  Weight = 'WEIGHT',
  Volume = 'VOLUME',
}

export enum ResidualDistributionPolicy {
  /** Fails closed if any component cannot be divided evenly with zero remainder. */
  ExactOnlyNoRounding = 'EXACT_ONLY_NO_ROUNDING',
  /**
   * Reuses `allocatePaisaByWeights` (largest-remainder) on lines pre-sorted by
   * ascending canonical UTF-16 code-unit `lineId` (input-order independent).
   */
  LargestRemainderCanonicalLineId = 'LARGEST_REMAINDER_CANONICAL_LINE_ID',
  /** Assigns full remainder to highest-weight line; ties broken by ascending `lineId`. */
  RemainderToLargestWeightLineId = 'REMAINDER_TO_LARGEST_WEIGHT_LINE_ID',
  /** Assigns full remainder to first positive-weight line in ascending `lineId` order. */
  RemainderToFirstCanonicalLineId = 'REMAINDER_TO_FIRST_CANONICAL_LINE_ID',
  /** Assigns full remainder to last positive-weight line in ascending `lineId` order. */
  RemainderToLastCanonicalLineId = 'REMAINDER_TO_LAST_CANONICAL_LINE_ID',
}

export enum ZeroWeightLinePolicy {
  Reject = 'REJECT',
  ExcludeKeepZero = 'EXCLUDE_KEEP_ZERO',
}

export enum NegativeComponentPolicy {
  Reject = 'REJECT',
  AllowExplicitSignedComponent = 'ALLOW_EXPLICIT_SIGNED_COMPONENT',
}

export enum EligibleComponentCategory {
  FreightHandling = 'freight_handling',
  TradeDiscountRebate = 'trade_discount_rebate',
  NonRecoverableTax = 'non_recoverable_tax',
}

export enum AllocationComponentSign {
  Addition = 'ADDITION',
  Deduction = 'DEDUCTION',
}

export enum LandedCostFindingCode {
  MalformedInput = 'LANDED_COST_MALFORMED_INPUT',
  UnsafeObjectStructure = 'LANDED_COST_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'LANDED_COST_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'LANDED_COST_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'LANDED_COST_COLLECTION_LIMIT_EXCEEDED',
  SchemaVersionMismatch = 'LANDED_COST_SCHEMA_VERSION_MISMATCH',
  UntrustedTenantContext = 'LANDED_COST_UNTRUSTED_TENANT_CONTEXT',
  MissingTenantContext = 'LANDED_COST_MISSING_TENANT_CONTEXT',
  CrossTenantContext = 'LANDED_COST_CROSS_TENANT_CONTEXT',
  UnverifiableWarehouseAccess = 'LANDED_COST_UNVERIFIABLE_WAREHOUSE_ACCESS',
  UnauthorizedWarehouseAccess = 'LANDED_COST_UNAUTHORIZED_WAREHOUSE_ACCESS',
  InvalidPolicy = 'LANDED_COST_INVALID_POLICY',
  MissingResidualPolicy = 'LANDED_COST_MISSING_RESIDUAL_POLICY',
  InvalidResidualPolicy = 'LANDED_COST_INVALID_RESIDUAL_POLICY',
  ResidualPolicyRequiredForExact = 'LANDED_COST_RESIDUAL_POLICY_REQUIRED',
  UnsupportedComponentCategory = 'LANDED_COST_UNSUPPORTED_COMPONENT_CATEGORY',
  DiscountPolicyNotAuthorized = 'LANDED_COST_DISCOUNT_POLICY_NOT_AUTHORIZED',
  DiscountTimingNotAuthorized = 'LANDED_COST_DISCOUNT_TIMING_NOT_AUTHORIZED',
  TaxPolicyNotAuthorized = 'LANDED_COST_TAX_POLICY_NOT_AUTHORIZED',
  TaxRecoverabilityNotAllowed = 'LANDED_COST_TAX_RECOVERABILITY_NOT_ALLOWED',
  NegativeComponentForbidden = 'LANDED_COST_NEGATIVE_COMPONENT_FORBIDDEN',
  ZeroComponentForbidden = 'LANDED_COST_ZERO_COMPONENT_FORBIDDEN',
  ComponentNotFound = 'LANDED_COST_COMPONENT_NOT_FOUND',
  DuplicateEligibleComponent = 'LANDED_COST_DUPLICATE_ELIGIBLE_COMPONENT',
  MissingComponentAmount = 'LANDED_COST_MISSING_COMPONENT_AMOUNT',
  UnverifiedEvidence = 'LANDED_COST_UNVERIFIED_EVIDENCE',
  SnapshotQualityUnusable = 'LANDED_COST_SNAPSHOT_QUALITY_UNUSABLE',
  EmptyTargetLines = 'LANDED_COST_EMPTY_TARGET_LINES',
  EmptyEligibleComponents = 'LANDED_COST_EMPTY_ELIGIBLE_COMPONENTS',
  DuplicateTargetLine = 'LANDED_COST_DUPLICATE_TARGET_LINE',
  TargetLineNotFound = 'LANDED_COST_TARGET_LINE_NOT_FOUND',
  LinkageMismatch = 'LANDED_COST_LINKAGE_MISMATCH',
  CurrencyMismatch = 'LANDED_COST_CURRENCY_MISMATCH',
  UnitMismatch = 'LANDED_COST_UNIT_MISMATCH',
  MissingAllocationBasis = 'LANDED_COST_MISSING_ALLOCATION_BASIS',
  InvalidAllocationBasisValue = 'LANDED_COST_INVALID_ALLOCATION_BASIS_VALUE',
  ZeroWeightLineRejected = 'LANDED_COST_ZERO_WEIGHT_LINE_REJECTED',
  ZeroTotalAllocationWeight = 'LANDED_COST_ZERO_TOTAL_ALLOCATION_WEIGHT',
  NegativeBasisValue = 'LANDED_COST_NEGATIVE_BASIS_VALUE',
  OverflowDetected = 'LANDED_COST_OVERFLOW_DETECTED',
  InvalidTimestamp = 'LANDED_COST_INVALID_TIMESTAMP',
  ReconciliationFailure = 'LANDED_COST_RECONCILIATION_FAILURE',
  InconsistentDeclaredTotal = 'LANDED_COST_INCONSISTENT_DECLARED_TOTAL',
  InvalidDeclaredSign = 'LANDED_COST_INVALID_DECLARED_SIGN',
}

export type LandedCostFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface LandedCostFinding {
  readonly code: LandedCostFindingCode;
  readonly severity: LandedCostFindingSeverity;
  readonly field: string;
  readonly recordId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// Caller Input Interfaces
// ---------------------------------------------------------------------------

export interface PhysicalMeasureInput {
  readonly valueDecimal: string;
  readonly unitId: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
}

export interface TargetLineAllocationSpec {
  readonly lineId: string;
  /** Required when `allocationPolicy.basis === AllocationBasis.Weight`. */
  readonly weightMeasure?: PhysicalMeasureInput | null;
  /** Required when `allocationPolicy.basis === AllocationBasis.Volume`. */
  readonly volumeMeasure?: PhysicalMeasureInput | null;
}

export interface EligibleComponentSpec {
  readonly category: EligibleComponentCategory | string;
  /** References `componentId` (freight), `discountId` (discount), or `taxComponentId` (tax). */
  readonly sourceComponentId: string;
  /** Explicit sign: `ADDITION` adds to landed cost; `DEDUCTION` reduces landed cost. */
  readonly sign: AllocationComponentSign;
  /**
   * Optional explicit target subset (must be a non-empty subset of declared
   * `targetLineSpecs` and compatible with component `linkedPurchaseLineIds`).
   */
  readonly targetLineIds?: readonly string[] | null;
  /**
   * Optional caller-declared expected component total (integer paisa string)
   * verified for exact consistency against the P3.9.2 evidence record amount.
   */
  readonly expectedAmountPaisaInteger?: string | null;
  readonly expectedCurrency?: string | null;
}

export interface LandedCostAllocationPolicy {
  readonly policyId: string;
  readonly policyVersion: string;
  readonly basis: AllocationBasis;
  /** Required when `basis === AllocationBasis.Weight`. Zero implicit unit conversion. */
  readonly expectedWeightUnitId?: string | null;
  /** Required when `basis === AllocationBasis.Volume`. Zero implicit unit conversion. */
  readonly expectedVolumeUnitId?: string | null;
  /** Required when `basis === AllocationBasis.Quantity`. Must match all target lines. */
  readonly expectedQuantityUnitId?: string | null;
  /** Explicitly governs remainder distribution; NEVER defaulted or silently invented. */
  readonly residualDistribution: ResidualDistributionPolicy;
  readonly zeroWeightLinePolicy: ZeroWeightLinePolicy;
  readonly negativeComponentPolicy: NegativeComponentPolicy;
  readonly allowZeroAmountComponent: boolean;
  readonly allowTradeDiscounts: boolean;
  /** Required when `allowTradeDiscounts === true`. */
  readonly allowedDiscountTimings?: readonly DiscountTiming[] | null;
  /**
   * Must be explicitly `true` to allocate tax records whose P3.9.2
   * `recoverabilityStatus` is strictly `NON_RECOVERABLE`. Never infers status.
   */
  readonly allowExplicitlyNonRecoverableTax: boolean;
  /** Optional policy-level tenant assertion (must match verified `auth_token` context). */
  readonly tenantId?: string | null;
  /** Optional cap on component absolute magnitude (integer paisa string, <= MAX_COST_PAISA). */
  readonly maxComponentMagnitudePaisa?: string | null;
}

export interface LandedCostAllocationRequest {
  readonly schemaVersion: typeof LANDED_COST_ALLOCATION_SCHEMA_VERSION;
  readonly evidenceSnapshot: NormalizedCostEvidenceSnapshot;
  /** Optional P3.9.2 quality summary; if supplied and unusable, fails closed. */
  readonly evidenceQuality?: CostEvidenceQualitySummary | null;
  readonly policy: LandedCostAllocationPolicy;
  readonly eligibleComponents: readonly EligibleComponentSpec[];
  readonly targetLineSpecs: readonly TargetLineAllocationSpec[];
  /** Optional caller-supplied declared net total to cross-check exact reconciliation. */
  readonly expectedNetTotalPaisaInteger?: string | null;
  /** Explicit ISO-8601 UTC timestamp (NEVER `Date.now()`). */
  readonly referenceTime: string;
}

export interface LandedCostAllocationOptions {
  /** Authoritative verified auth context (`source: 'auth_token'`). Required. */
  readonly trustedTenantContext?: TenantContext | null;
  /** Explicit server-side warehouse grant (`MW-GAP-10`). Required if any warehouseId is referenced. */
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

// ---------------------------------------------------------------------------
// Output Interfaces (Exact BigInt Strings, Zero Float, Zero Premature Rounding)
// ---------------------------------------------------------------------------

/**
 * Lossless exact BigInt rational representation for per-unit landed-cost delta:
 *   allocatedPaisaPerBaseUnit = numeratorPaisaScaled / denominatorScaledQuantity
 * where `numeratorPaisaScaled = netAllocatedPaisa * 1000` and
 * `denominatorScaledQuantity = paidQuantityScaledInteger` (QUANTITY_SCALE = 1000),
 * reduced by BigInt GCD. NEVER rounded to paisa or converted to float.
 */
export interface ExactUnitAdjustmentRatio {
  readonly numeratorPaisaScaled: string;
  readonly denominatorScaledQuantity: string;
  readonly reducedNumerator: string;
  readonly reducedDenominator: string;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
  readonly precisionStatus: 'EXACT_RATIONAL_UNROUNDED_UNIT_DELTA';
}

export interface ComponentLineAllocation {
  readonly lineId: string;
  readonly weightInteger: string;
  readonly weightTotalInteger: string;
  readonly isZeroWeightExcluded: boolean;
  readonly exactFloorSharePaisa: string;
  readonly remainderNumerator: string;
  readonly residualAdjustmentPaisa: string;
  readonly allocatedPaisa: NormalizedPaisaAmount;
}

export interface ComponentAllocationResult {
  readonly category: EligibleComponentCategory;
  readonly sourceComponentId: string;
  readonly sourceRefId: string;
  readonly sign: AllocationComponentSign;
  readonly currency: SupportedCostCurrency;
  readonly originalEvidenceAmount: NormalizedPaisaAmount;
  readonly signedComponentAmount: NormalizedPaisaAmount;
  readonly basis: AllocationBasis;
  readonly basisUnitId: string;
  readonly totalWeightInteger: string;
  readonly residualPolicyApplied: ResidualDistributionPolicy;
  readonly exactDivisionWithoutResidual: boolean;
  readonly totalResidualAdjustedPaisa: string;
  readonly allocatedSumPaisa: NormalizedPaisaAmount;
  readonly reconciliationDeltaPaisa: string;
  readonly reconcilesExactly: boolean;
  readonly lineAllocations: readonly ComponentLineAllocation[];
}

export interface TargetLineAllocationSummary {
  readonly lineId: string;
  readonly basisUnitId: string;
  readonly weightInteger: string;
  readonly productId: string | null;
  readonly batchId: string | null;
  readonly warehouseId: WarehouseId | null;
  readonly allocatedAdditions: NormalizedPaisaAmount;
  readonly allocatedDeductions: NormalizedPaisaAmount;
  readonly netAllocatedAdjustment: NormalizedPaisaAmount;
  readonly exactUnitNetAdjustmentRatio: ExactUnitAdjustmentRatio | null;
  readonly unitAdjustmentUnavailableReason:
    | null
    | 'MISSING_PAID_QUANTITY'
    | 'ZERO_PAID_QUANTITY';
  readonly componentCount: number;
}

export interface LandedCostReconciliationSummary {
  readonly currency: SupportedCostCurrency;
  readonly totalAdditions: NormalizedPaisaAmount;
  readonly totalDeductions: NormalizedPaisaAmount;
  readonly netComponentTotal: NormalizedPaisaAmount;
  readonly sumOfLineAdditions: NormalizedPaisaAmount;
  readonly sumOfLineDeductions: NormalizedPaisaAmount;
  readonly sumOfLineNetAdjustments: NormalizedPaisaAmount;
  readonly overallReconciliationDeltaPaisa: string;
  readonly reconcilesExactly: boolean;
  readonly componentReconciliationFailures: number;
}

export interface LandedCostAllocationOutput {
  readonly schemaVersion: typeof LANDED_COST_ALLOCATION_SCHEMA_VERSION;
  readonly allocationRunId: string;
  readonly sourceSnapshotId: string;
  readonly sourceSnapshotSchemaVersion: typeof COST_EVIDENCE_SCHEMA_VERSION;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly currency: SupportedCostCurrency;
  readonly evaluatedAt: NormalizedTimestamp;
  readonly policy: Readonly<{
    policyId: string;
    policyVersion: string;
    basis: AllocationBasis;
    basisUnitId: string;
    residualDistribution: ResidualDistributionPolicy;
    zeroWeightLinePolicy: ZeroWeightLinePolicy;
    negativeComponentPolicy: NegativeComponentPolicy;
    allowZeroAmountComponent: boolean;
    allowTradeDiscounts: boolean;
    allowedDiscountTimings: readonly DiscountTiming[];
    allowExplicitlyNonRecoverableTax: boolean;
    maxComponentMagnitudePaisa: string | null;
  }>;
  readonly componentAllocations: readonly ComponentAllocationResult[];
  readonly lineSummaries: readonly TargetLineAllocationSummary[];
  readonly reconciliation: LandedCostReconciliationSummary;
  readonly nonClaims: LandedCostAllocationNonClaims;
}

export interface LandedCostAllocationResult {
  readonly ok: boolean;
  readonly allocation: LandedCostAllocationOutput | null;
  readonly findings: readonly LandedCostFinding[];
  readonly truncatedFindingCount: number;
  readonly nonClaims: LandedCostAllocationNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Helpers (Zero Float, Canonical UTF-16 Ordering, Cycle Guard)
// ---------------------------------------------------------------------------

const STRICT_INT_RE = /^-?\d+$/;
const SAFE_ID_RE = /^[A-Za-z0-9._:/-]+$/;
const SAFE_TEXT_CTRL_RE = /[\u0000-\u001F\u007F]/;

const ALLOCATION_BASES = new Set<string>(Object.values(AllocationBasis));
const RESIDUAL_POLICIES = new Set<string>(Object.values(ResidualDistributionPolicy));
const ZERO_WEIGHT_POLICIES = new Set<string>(Object.values(ZeroWeightLinePolicy));
const NEGATIVE_POLICIES = new Set<string>(Object.values(NegativeComponentPolicy));
const COMPONENT_SIGNS = new Set<string>(Object.values(AllocationComponentSign));
const DISCOUNT_TIMINGS = new Set<string>(['ON_INVOICE', 'OFF_INVOICE', 'UNKNOWN', 'NOT_PROVIDED']);

const UNUSABLE_QUALITY_STATUSES = new Set<string>([
  'INVALID',
  'CONFLICTING',
  'STALE',
  'UNVERIFIED',
  'INSUFFICIENT_DATA',
]);

function compareCanonicalStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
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
  let result = 1n;
  for (let i = 0; i < exp; i++) {
    result *= 10n;
  }
  return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  const obj = value as unknown as object;
  if (seen.has(obj)) {
    return value;
  }
  seen.add(obj);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      deepFreeze(value[i], seen);
    }
  } else {
    const keys = Object.keys(value as Record<string, unknown>);
    for (let i = 0; i < keys.length; i++) {
      deepFreeze((value as Record<string, unknown>)[keys[i]], seen);
    }
  }
  return Object.freeze(value);
}

function formatNormalizedPaisa(value: bigint): NormalizedPaisaAmount {
  const branded: PaisaAmount = asPaisa(value);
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

function isWithinPaisaBounds(value: bigint): boolean {
  return value >= -MAX_COST_PAISA && value <= MAX_COST_PAISA;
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

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function buildDeterministicRunId(
  tenantId: string,
  snapshotId: string,
  policyId: string,
  policyVersion: string,
  basis: string,
  residualDistribution: string,
  componentKeys: readonly string[],
  lineIds: readonly string[],
  referenceTimeUtc: string,
): string {
  const canonicalPayload = [
    LANDED_COST_ALLOCATION_SCHEMA_VERSION,
    tenantId,
    snapshotId,
    policyId,
    policyVersion,
    basis,
    residualDistribution,
    referenceTimeUtc,
    `c:${componentKeys.join(',')}`,
    `l:${lineIds.join(',')}`,
  ].join('|');
  const h1 = fnv1aHex(canonicalPayload);
  const h2 = fnv1aHex(`rev:${canonicalPayload.split('').reverse().join('')}`);
  return `lca-${h1}${h2}`;
}

function parseStrictBigIntString(raw: unknown): bigint | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed !== raw || !STRICT_INT_RE.test(trimmed)) return null;
  if (trimmed.length > 30) return null;
  try {
    return BigInt(trimmed);
  } catch {
    return null;
  }
}

interface FindingCollector {
  readonly findings: LandedCostFinding[];
  truncatedCount: number;
  add: (
    code: LandedCostFindingCode,
    severity: LandedCostFindingSeverity,
    field: string,
    recordId: string | null,
    explanation: string,
  ) => void;
  hasBlocking: () => boolean;
}

function createFindingCollector(): FindingCollector {
  const findings: LandedCostFinding[] = [];
  let truncatedCount = 0;
  return {
    findings,
    get truncatedCount() {
      return truncatedCount;
    },
    add(code, severity, field, recordId, explanation) {
      if (findings.length >= MAX_COST_EVIDENCE_FINDINGS) {
        truncatedCount += 1;
        return;
      }
      findings.push({ code, severity, field, recordId, explanation });
    },
    hasBlocking() {
      return findings.some((f) => f.severity === 'critical' || f.severity === 'error');
    },
  };
}

function inspectObjectGraph(
  root: unknown,
  path: string,
  maxDepth: number,
  maxNodes: number,
  collector: FindingCollector,
): boolean {
  let visitedNodes = 0;
  const activeStack = new WeakSet<object>();

  function walk(node: unknown, currentPath: string, depth: number): boolean {
    if (node === null || typeof node !== 'object') {
      return true;
    }
    visitedNodes += 1;
    if (visitedNodes > maxNodes) {
      collector.add(
        LandedCostFindingCode.StructureLimitExceeded,
        'critical',
        currentPath,
        null,
        `Input exceeded max node count (${maxNodes}).`,
      );
      return false;
    }
    if (depth > maxDepth) {
      collector.add(
        LandedCostFindingCode.StructureLimitExceeded,
        'critical',
        currentPath,
        null,
        `Input exceeded max nesting depth (${maxDepth}).`,
      );
      return false;
    }

    const obj = node as object;
    if (activeStack.has(obj)) {
      collector.add(
        LandedCostFindingCode.UnsafeObjectStructure,
        'critical',
        currentPath,
        null,
        'Circular reference detected in input.',
      );
      return false;
    }

    if (Array.isArray(node)) {
      activeStack.add(obj);
      for (let i = 0; i < node.length; i++) {
        if (!walk(node[i], `${currentPath}[${i}]`, depth + 1)) {
          activeStack.delete(obj);
          return false;
        }
      }
      activeStack.delete(obj);
      return true;
    }

    if (!isPlainObject(node)) {
      collector.add(
        LandedCostFindingCode.UnsafeObjectStructure,
        'critical',
        currentPath,
        null,
        'Non-plain object / class instance detected in input.',
      );
      return false;
    }

    const ownKeys = Object.getOwnPropertyNames(node);
    activeStack.add(obj);
    for (let i = 0; i < ownKeys.length; i++) {
      const key = ownKeys[i];
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        collector.add(
          LandedCostFindingCode.PrototypePollutionKey,
          'critical',
          `${currentPath}.${key}`,
          null,
          `Forbidden prototype-pollution key "${key}" detected.`,
        );
        activeStack.delete(obj);
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc || desc.get || desc.set) {
        collector.add(
          LandedCostFindingCode.UnsafeObjectStructure,
          'critical',
          `${currentPath}.${key}`,
          null,
          `Accessor getter/setter property "${key}" is forbidden.`,
        );
        activeStack.delete(obj);
        return false;
      }
      if (!walk(desc.value, `${currentPath}.${key}`, depth + 1)) {
        activeStack.delete(obj);
        return false;
      }
    }
    activeStack.delete(obj);
    return true;
  }

  return walk(root, path, 0);
}

function failResult(collector: FindingCollector): LandedCostAllocationResult {
  const sorted = [...collector.findings].sort((a, b) => {
    const c1 = compareCanonicalStrings(a.code, b.code);
    if (c1 !== 0) return c1;
    const c2 = compareCanonicalStrings(a.field, b.field);
    if (c2 !== 0) return c2;
    return compareCanonicalStrings(a.recordId ?? '', b.recordId ?? '');
  });
  return deepFreeze({
    ok: false,
    allocation: null,
    findings: sorted,
    truncatedFindingCount: collector.truncatedCount,
    nonClaims: LANDED_COST_ALLOCATION_NON_CLAIMS,
  });
}

function validateWarehouseAuthorization(
  referencedWarehouses: readonly WarehouseId[],
  tenantId: TenantId,
  grant: WarehouseAccessGrant | null | undefined,
  collector: FindingCollector,
): boolean {
  if (referencedWarehouses.length === 0) {
    return true;
  }
  if (!grant || !isPlainObject(grant)) {
    collector.add(
      LandedCostFindingCode.UnverifiableWarehouseAccess,
      'critical',
      'options.warehouseAccessGrant',
      null,
      'MW-GAP-10: Explicit warehouse access grant is required when any warehouseId is referenced.',
    );
    return false;
  }
  if (grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    collector.add(
      LandedCostFindingCode.UnverifiableWarehouseAccess,
      'critical',
      'options.warehouseAccessGrant',
      null,
      `MW-GAP-10: Warehouse grant status "${String(grant.status)}" / source "${String(grant.source)}" is not authorized.`,
    );
    return false;
  }
  if (grant.tenantId !== tenantId) {
    collector.add(
      LandedCostFindingCode.CrossTenantContext,
      'critical',
      'options.warehouseAccessGrant.tenantId',
      null,
      'Warehouse access grant tenantId does not match verified auth_token tenantId.',
    );
    return false;
  }
  const allowSet = new Set<string>(
    Array.isArray(grant.allowedWarehouseIds) ? grant.allowedWarehouseIds : [],
  );
  let ok = true;
  const uniqueSorted = [...new Set(referencedWarehouses)].sort(compareCanonicalStrings);
  for (const wh of uniqueSorted) {
    if (!allowSet.has(wh)) {
      collector.add(
        LandedCostFindingCode.UnauthorizedWarehouseAccess,
        'critical',
        'warehouseId',
        wh,
        `Warehouse "${wh}" is not authorized in the verified warehouse allowlist (MW-GAP-10).`,
      );
      ok = false;
    }
  }
  return ok;
}

interface ResolvedTargetLine {
  readonly lineId: string;
  readonly record: NormalizedPurchaseLineCostEvidence;
  readonly weightRawDecimal: NeutralExactDecimalRate | null;
  readonly weightUnitId: string;
  weightInteger: bigint;
  readonly paidQuantityScaled: bigint | null;
}

interface ResolvedEligibleComponent {
  readonly category: EligibleComponentCategory;
  readonly sourceComponentId: string;
  readonly sourceRefId: string;
  readonly sign: AllocationComponentSign;
  readonly originalEvidenceAmount: NormalizedPaisaAmount;
  readonly originalUnsignedPaisa: bigint;
  readonly signedPaisa: bigint;
  readonly warehouseId: WarehouseId | null;
  readonly linkedPurchaseLineIds: readonly string[];
  readonly targetLineIds: readonly string[];
}

function buildExactUnitRatio(
  netAllocatedPaisa: bigint,
  paidQuantityScaled: bigint,
): ExactUnitAdjustmentRatio {
  const numScaled = netAllocatedPaisa * QUANTITY_SCALE_BIGINT;
  const denScaled = paidQuantityScaled;
  const g = gcdBigInt(numScaled, denScaled);
  return {
    numeratorPaisaScaled: numScaled.toString(),
    denominatorScaledQuantity: denScaled.toString(),
    reducedNumerator: (numScaled / g).toString(),
    reducedDenominator: (denScaled / g).toString(),
    currency: SUPPORTED_COST_CURRENCY,
    quantityScale: QUANTITY_SCALE,
    precisionStatus: 'EXACT_RATIONAL_UNROUNDED_UNIT_DELTA',
  };
}

function allocateSingleComponentExact(
  component: ResolvedEligibleComponent,
  orderedLines: readonly ResolvedTargetLine[],
  policy: LandedCostAllocationPolicy,
  basisUnitId: string,
  collector: FindingCollector,
): ComponentAllocationResult | null {
  const targetIdSet = new Set(component.targetLineIds);
  const participating = orderedLines.filter((l) => targetIdSet.has(l.lineId));

  // Separate zero-weight lines according to explicit policy.
  const activeLines: ResolvedTargetLine[] = [];
  for (const line of participating) {
    if (line.weightInteger === 0n) {
      if (policy.zeroWeightLinePolicy === ZeroWeightLinePolicy.Reject) {
        collector.add(
          LandedCostFindingCode.ZeroWeightLineRejected,
          'error',
          `components.${component.sourceComponentId}.targetLines`,
          line.lineId,
          `Target line "${line.lineId}" has zero allocation weight and policy forbids zero-weight lines.`,
        );
        return null;
      }
      continue;
    }
    activeLines.push(line);
  }

  let totalWeight = 0n;
  for (const line of activeLines) {
    totalWeight += line.weightInteger;
  }

  if (activeLines.length === 0 || totalWeight <= 0n) {
    collector.add(
      LandedCostFindingCode.ZeroTotalAllocationWeight,
      'error',
      `components.${component.sourceComponentId}`,
      component.sourceComponentId,
      'Sum of positive allocation weights across target lines must be greater than zero.',
    );
    return null;
  }

  // Guard digit growth on numerator multiplication (absTotal * maxWeight).
  const signedTotal = component.signedPaisa;
  const isNegative = signedTotal < 0n;
  const absTotal = absBigInt(signedTotal);
  const maxWeight = activeLines.reduce((m, l) => (l.weightInteger > m ? l.weightInteger : m), 0n);
  if ((absTotal * maxWeight).toString().length > MAX_ALLOCATION_WEIGHT_SCALED_DIGITS + 24) {
    collector.add(
      LandedCostFindingCode.OverflowDetected,
      'critical',
      `components.${component.sourceComponentId}`,
      component.sourceComponentId,
      'Intermediate allocation numerator exceeds safe BigInt precision bound.',
    );
    return null;
  }

  // Compute exact floor shares and remainders for every active line.
  const activeIndexByLineId = new Map<string, number>();
  const floorAbsShares: bigint[] = [];
  const remainders: bigint[] = [];
  let sumFloorAbs = 0n;

  for (let i = 0; i < activeLines.length; i++) {
    const line = activeLines[i];
    activeIndexByLineId.set(line.lineId, i);
    const numerator = absTotal * line.weightInteger;
    const base = numerator / totalWeight;
    const rem = numerator % totalWeight;
    floorAbsShares.push(base);
    remainders.push(rem);
    sumFloorAbs += base;
  }

  const leftoverAbs = absTotal - sumFloorAbs;
  const exactDivisionWithoutResidual = leftoverAbs === 0n;

  // Enforce explicit residual distribution policy — NEVER invent one silently.
  const finalAbsShares = [...floorAbsShares];

  if (!exactDivisionWithoutResidual) {
    switch (policy.residualDistribution) {
      case ResidualDistributionPolicy.ExactOnlyNoRounding: {
        collector.add(
          LandedCostFindingCode.ResidualPolicyRequiredForExact,
          'error',
          `components.${component.sourceComponentId}`,
          component.sourceComponentId,
          `Component "${component.sourceComponentId}" leaves non-zero remainder (${leftoverAbs} paisa) under EXACT_ONLY_NO_ROUNDING policy; an explicit residual distribution policy is required.`,
        );
        return null;
      }
      case ResidualDistributionPolicy.LargestRemainderCanonicalLineId: {
        // Reuse repo's `allocatePaisaByWeights` verbatim on canonically sorted lines!
        const weights = activeLines.map((l) => l.weightInteger);
        const delegated = allocatePaisaByWeights(asPaisa(absTotal), weights);
        for (let i = 0; i < delegated.length; i++) {
          finalAbsShares[i] = delegated[i];
        }
        break;
      }
      case ResidualDistributionPolicy.RemainderToLargestWeightLineId: {
        let bestIdx = 0;
        for (let i = 1; i < activeLines.length; i++) {
          // Ties broken by ascending canonical lineId (`activeLines` is already sorted ascending).
          if (activeLines[i].weightInteger > activeLines[bestIdx].weightInteger) {
            bestIdx = i;
          }
        }
        finalAbsShares[bestIdx] += leftoverAbs;
        break;
      }
      case ResidualDistributionPolicy.RemainderToFirstCanonicalLineId: {
        finalAbsShares[0] += leftoverAbs;
        break;
      }
      case ResidualDistributionPolicy.RemainderToLastCanonicalLineId: {
        finalAbsShares[activeLines.length - 1] += leftoverAbs;
        break;
      }
      default: {
        collector.add(
          LandedCostFindingCode.InvalidResidualPolicy,
          'critical',
          'policy.residualDistribution',
          component.sourceComponentId,
          'Unsupported residual distribution policy.',
        );
        return null;
      }
    }
  }

  // Convert back to signed paisa amounts & construct line allocation records.
  const lineAllocations: ComponentLineAllocation[] = [];
  const brandedShares: PaisaAmount[] = [];
  let totalResidualAdjustedAbs = 0n;

  for (const line of participating) {
    const activeIdx = activeIndexByLineId.get(line.lineId);
    if (activeIdx === undefined) {
      brandedShares.push(asPaisa(0n));
      lineAllocations.push({
        lineId: line.lineId,
        weightInteger: '0',
        weightTotalInteger: totalWeight.toString(),
        isZeroWeightExcluded: true,
        exactFloorSharePaisa: '0',
        remainderNumerator: '0',
        residualAdjustmentPaisa: '0',
        allocatedPaisa: formatNormalizedPaisa(0n),
      });
      continue;
    }

    const baseAbs = floorAbsShares[activeIdx];
    const finalAbs = finalAbsShares[activeIdx];
    const adjAbs = finalAbs - baseAbs;
    totalResidualAdjustedAbs += absBigInt(adjAbs);

    const signedBase = isNegative && baseAbs !== 0n ? -baseAbs : baseAbs;
    const signedFinal = isNegative && finalAbs !== 0n ? -finalAbs : finalAbs;
    const signedAdj = signedFinal - signedBase;

    if (!isWithinPaisaBounds(signedFinal)) {
      collector.add(
        LandedCostFindingCode.OverflowDetected,
        'critical',
        `components.${component.sourceComponentId}.lines.${line.lineId}`,
        line.lineId,
        'Allocated line amount exceeded signed 64-bit BIGINT paisa bound.',
      );
      return null;
    }

    brandedShares.push(asPaisa(signedFinal));
    lineAllocations.push({
      lineId: line.lineId,
      weightInteger: line.weightInteger.toString(),
      weightTotalInteger: totalWeight.toString(),
      isZeroWeightExcluded: false,
      exactFloorSharePaisa: signedBase.toString(),
      remainderNumerator: remainders[activeIdx].toString(),
      residualAdjustmentPaisa: signedAdj.toString(),
      allocatedPaisa: formatNormalizedPaisa(signedFinal),
    });
  }

  // Exact reconciliation check using `sumPaisa` from `src/shared/money.ts`.
  const allocatedSum = sumPaisa(brandedShares);
  const delta = allocatedSum - signedTotal;
  const reconcilesExactly = delta === 0n;

  if (!reconcilesExactly || !isWithinPaisaBounds(allocatedSum)) {
    collector.add(
      LandedCostFindingCode.ReconciliationFailure,
      'critical',
      `components.${component.sourceComponentId}`,
      component.sourceComponentId,
      `Exact reconciliation failed for component "${component.sourceComponentId}": delta=${delta} paisa.`,
    );
    return null;
  }

  return {
    category: component.category,
    sourceComponentId: component.sourceComponentId,
    sourceRefId: component.sourceRefId,
    sign: component.sign,
    currency: SUPPORTED_COST_CURRENCY,
    originalEvidenceAmount: component.originalEvidenceAmount,
    signedComponentAmount: formatNormalizedPaisa(signedTotal),
    basis: policy.basis,
    basisUnitId,
    totalWeightInteger: totalWeight.toString(),
    residualPolicyApplied: policy.residualDistribution,
    exactDivisionWithoutResidual,
    totalResidualAdjustedPaisa: (isNegative && totalResidualAdjustedAbs !== 0n
      ? -totalResidualAdjustedAbs
      : totalResidualAdjustedAbs
    ).toString(),
    allocatedSumPaisa: formatNormalizedPaisa(allocatedSum),
    reconciliationDeltaPaisa: delta.toString(),
    reconcilesExactly,
    lineAllocations,
  };
}

function verifySourceProvenance(
  source: CostEvidenceSourceProvenance | null | undefined,
  trustedTenantId: TenantId,
  recordId: string,
  fieldPath: string,
  collector: FindingCollector,
): boolean {
  if (!source || !isPlainObject(source)) {
    collector.add(
      LandedCostFindingCode.UnverifiedEvidence,
      'error',
      fieldPath,
      recordId,
      'Missing source provenance record.',
    );
    return false;
  }
  if (source.tenantId !== trustedTenantId) {
    collector.add(
      LandedCostFindingCode.CrossTenantContext,
      'critical',
      `${fieldPath}.tenantId`,
      recordId,
      'Source provenance tenantId does not match verified auth_token tenantId.',
    );
    return false;
  }
  if (source.condition !== EvidenceCondition.Verified) {
    collector.add(
      LandedCostFindingCode.UnverifiedEvidence,
      'error',
      `${fieldPath}.condition`,
      recordId,
      `Evidence condition must be "${EvidenceCondition.Verified}", received "${String(source.condition)}".`,
    );
    return false;
  }
  if (!isValidIdentifier(source.sourceRefId)) {
    collector.add(
      LandedCostFindingCode.UnverifiedEvidence,
      'error',
      `${fieldPath}.sourceRefId`,
      recordId,
      'Missing or invalid sourceRefId.',
    );
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Public Entry Point: Pure Deterministic Landed-Cost Allocation Engine
// ---------------------------------------------------------------------------

export function allocateLandedCosts(
  request: unknown,
  options: LandedCostAllocationOptions = {},
): LandedCostAllocationResult {
  const collector = createFindingCollector();

  // 1. Validate bounds options safely.
  const maxCollectionSize =
    typeof options.maxCollectionSize === 'number' &&
    Number.isSafeInteger(options.maxCollectionSize) &&
    options.maxCollectionSize > 0 &&
    options.maxCollectionSize <= MAX_COST_EVIDENCE_COLLECTION_SIZE
      ? options.maxCollectionSize
      : MAX_COST_EVIDENCE_COLLECTION_SIZE;
  const maxNestingDepth =
    typeof options.maxNestingDepth === 'number' &&
    Number.isSafeInteger(options.maxNestingDepth) &&
    options.maxNestingDepth > 0 &&
    options.maxNestingDepth <= MAX_COST_EVIDENCE_NESTING_DEPTH
      ? options.maxNestingDepth
      : MAX_COST_EVIDENCE_NESTING_DEPTH;
  const maxTotalNodes =
    typeof options.maxTotalNodes === 'number' &&
    Number.isSafeInteger(options.maxTotalNodes) &&
    options.maxTotalNodes > 0 &&
    options.maxTotalNodes <= MAX_COST_EVIDENCE_TOTAL_NODES
      ? options.maxTotalNodes
      : MAX_COST_EVIDENCE_TOTAL_NODES;

  // 2. Inspect input object graph for prototype pollution, getters, cycles, depth/nodes.
  if (!isPlainObject(request)) {
    collector.add(
      LandedCostFindingCode.MalformedInput,
      'critical',
      'request',
      null,
      'Allocation request must be a plain object.',
    );
    return failResult(collector);
  }
  if (!inspectObjectGraph(request, 'request', maxNestingDepth, maxTotalNodes, collector)) {
    return failResult(collector);
  }

  const req = request as unknown as LandedCostAllocationRequest;

  // 3. Schema version check.
  if (req.schemaVersion !== LANDED_COST_ALLOCATION_SCHEMA_VERSION) {
    collector.add(
      LandedCostFindingCode.SchemaVersionMismatch,
      'critical',
      'request.schemaVersion',
      null,
      `Expected schemaVersion "${LANDED_COST_ALLOCATION_SCHEMA_VERSION}".`,
    );
    return failResult(collector);
  }

  // 4. Verified auth_token tenant context (NEVER trust payload tenantId).
  const ctx = options.trustedTenantContext;
  if (!ctx || !isPlainObject(ctx)) {
    collector.add(
      LandedCostFindingCode.MissingTenantContext,
      'critical',
      'options.trustedTenantContext',
      null,
      'Verified TenantContext (source: auth_token) is required.',
    );
    return failResult(collector);
  }
  if (ctx.source !== 'auth_token' || !isValidIdentifier(ctx.tenantId)) {
    collector.add(
      LandedCostFindingCode.UntrustedTenantContext,
      'critical',
      'options.trustedTenantContext',
      null,
      `TenantContext must originate from "auth_token", received "${String(ctx.source)}".`,
    );
    return failResult(collector);
  }
  const trustedTenantId = ctx.tenantId as TenantId;

  // 5. Explicit referenceTime (zero Date.now()).
  const refTimeParsed = parseStrictIsoTimestamp(req.referenceTime, 'request.referenceTime');
  if (!refTimeParsed.valid) {
    collector.add(
      LandedCostFindingCode.InvalidTimestamp,
      'error',
      'request.referenceTime',
      null,
      refTimeParsed.explanation,
    );
    return failResult(collector);
  }
  const evaluatedAt = refTimeParsed.value;

  // 6. Validate P3.9.2 evidenceSnapshot & optional quality gate.
  const snapshot = req.evidenceSnapshot;
  if (!isPlainObject(snapshot)) {
    collector.add(
      LandedCostFindingCode.MalformedInput,
      'critical',
      'request.evidenceSnapshot',
      null,
      'evidenceSnapshot must be a validated P3.9.2 NormalizedCostEvidenceSnapshot plain object.',
    );
    return failResult(collector);
  }
  if (snapshot.schemaVersion !== COST_EVIDENCE_SCHEMA_VERSION) {
    collector.add(
      LandedCostFindingCode.SchemaVersionMismatch,
      'critical',
      'evidenceSnapshot.schemaVersion',
      null,
      `Expected evidenceSnapshot.schemaVersion "${COST_EVIDENCE_SCHEMA_VERSION}".`,
    );
    return failResult(collector);
  }
  if (snapshot.tenantIdentitySource !== 'auth_token' || snapshot.tenantId !== trustedTenantId) {
    collector.add(
      LandedCostFindingCode.CrossTenantContext,
      'critical',
      'evidenceSnapshot.tenantId',
      typeof snapshot.snapshotId === 'string' ? snapshot.snapshotId : null,
      'evidenceSnapshot tenantId or tenantIdentitySource does not match verified auth_token context.',
    );
    return failResult(collector);
  }
  if (snapshot.currency !== SUPPORTED_COST_CURRENCY) {
    collector.add(
      LandedCostFindingCode.CurrencyMismatch,
      'critical',
      'evidenceSnapshot.currency',
      typeof snapshot.snapshotId === 'string' ? snapshot.snapshotId : null,
      `Only "${SUPPORTED_COST_CURRENCY}" is supported without FX conversion; received "${String(snapshot.currency)}".`,
    );
    return failResult(collector);
  }
  if (!isValidIdentifier(snapshot.snapshotId)) {
    collector.add(
      LandedCostFindingCode.MalformedInput,
      'error',
      'evidenceSnapshot.snapshotId',
      null,
      'evidenceSnapshot.snapshotId must be a valid non-empty identifier.',
    );
    return failResult(collector);
  }

  // Optional quality summary gate (fail closed if caller supplies an unusable quality result).
  if (req.evidenceQuality !== undefined && req.evidenceQuality !== null) {
    if (!isPlainObject(req.evidenceQuality)) {
      collector.add(
        LandedCostFindingCode.MalformedInput,
        'error',
        'request.evidenceQuality',
        null,
        'evidenceQuality must be a plain object when provided.',
      );
      return failResult(collector);
    }
    if (
      req.evidenceQuality.isUsableDownstream !== true ||
      UNUSABLE_QUALITY_STATUSES.has(String(req.evidenceQuality.status))
    ) {
      collector.add(
        LandedCostFindingCode.SnapshotQualityUnusable,
        'error',
        'request.evidenceQuality',
        snapshot.snapshotId,
        `Evidence snapshot quality status "${String(req.evidenceQuality.status)}" (isUsableDownstream=${String(req.evidenceQuality.isUsableDownstream)}) is not usable for landed-cost allocation.`,
      );
      return failResult(collector);
    }
  }

  // 7. Validate explicit allocation policy (ZERO silent defaults).
  const policy = req.policy;
  if (!isPlainObject(policy)) {
    collector.add(
      LandedCostFindingCode.InvalidPolicy,
      'critical',
      'request.policy',
      null,
      'An explicit allocation policy plain object is required.',
    );
    return failResult(collector);
  }
  if (!isValidIdentifier(policy.policyId) || !isValidIdentifier(policy.policyVersion)) {
    collector.add(
      LandedCostFindingCode.InvalidPolicy,
      'error',
      'policy.policyId',
      null,
      'policyId and policyVersion must be valid non-empty identifiers.',
    );
  }
  if (policy.tenantId !== undefined && policy.tenantId !== null && policy.tenantId !== trustedTenantId) {
    collector.add(
      LandedCostFindingCode.CrossTenantContext,
      'critical',
      'policy.tenantId',
      null,
      'Policy tenantId does not match verified auth_token tenantId.',
    );
    return failResult(collector);
  }
  if (!ALLOCATION_BASES.has(String(policy.basis))) {
    collector.add(
      LandedCostFindingCode.InvalidPolicy,
      'critical',
      'policy.basis',
      null,
      `Unsupported or missing allocation basis "${String(policy.basis)}".`,
    );
  }
  if (policy.residualDistribution === undefined || policy.residualDistribution === null) {
    collector.add(
      LandedCostFindingCode.MissingResidualPolicy,
      'critical',
      'policy.residualDistribution',
      null,
      'Explicit residualDistribution policy is required; rounding/residual handling is never invented.',
    );
  } else if (!RESIDUAL_POLICIES.has(String(policy.residualDistribution))) {
    collector.add(
      LandedCostFindingCode.InvalidResidualPolicy,
      'critical',
      'policy.residualDistribution',
      null,
      `Invalid residualDistribution policy "${String(policy.residualDistribution)}".`,
    );
  }
  if (!ZERO_WEIGHT_POLICIES.has(String(policy.zeroWeightLinePolicy))) {
    collector.add(
      LandedCostFindingCode.InvalidPolicy,
      'critical',
      'policy.zeroWeightLinePolicy',
      null,
      'Explicit zeroWeightLinePolicy is required.',
    );
  }
  if (!NEGATIVE_POLICIES.has(String(policy.negativeComponentPolicy))) {
    collector.add(
      LandedCostFindingCode.InvalidPolicy,
      'critical',
      'policy.negativeComponentPolicy',
      null,
      'Explicit negativeComponentPolicy is required.',
    );
  }
  if (typeof policy.allowZeroAmountComponent !== 'boolean') {
    collector.add(
      LandedCostFindingCode.InvalidPolicy,
      'critical',
      'policy.allowZeroAmountComponent',
      null,
      'Explicit boolean allowZeroAmountComponent is required.',
    );
  }
  if (typeof policy.allowTradeDiscounts !== 'boolean') {
    collector.add(
      LandedCostFindingCode.InvalidPolicy,
      'critical',
      'policy.allowTradeDiscounts',
      null,
      'Explicit boolean allowTradeDiscounts is required.',
    );
  }
  if (typeof policy.allowExplicitlyNonRecoverableTax !== 'boolean') {
    collector.add(
      LandedCostFindingCode.InvalidPolicy,
      'critical',
      'policy.allowExplicitlyNonRecoverableTax',
      null,
      'Explicit boolean allowExplicitlyNonRecoverableTax is required.',
    );
  }

  let allowedDiscountTimings: DiscountTiming[] = [];
  if (policy.allowTradeDiscounts === true) {
    if (!Array.isArray(policy.allowedDiscountTimings) || policy.allowedDiscountTimings.length === 0) {
      collector.add(
        LandedCostFindingCode.DiscountPolicyNotAuthorized,
        'error',
        'policy.allowedDiscountTimings',
        null,
        'allowTradeDiscounts=true requires explicit non-empty allowedDiscountTimings.',
      );
    } else {
      const seenT = new Set<string>();
      for (const timing of policy.allowedDiscountTimings) {
        if (!DISCOUNT_TIMINGS.has(String(timing))) {
          collector.add(
            LandedCostFindingCode.InvalidPolicy,
            'error',
            'policy.allowedDiscountTimings',
            null,
            `Invalid discount timing "${String(timing)}".`,
          );
        } else if (!seenT.has(timing)) {
          seenT.add(timing);
          allowedDiscountTimings.push(timing);
        }
      }
      allowedDiscountTimings.sort(compareCanonicalStrings);
    }
  }

  let maxComponentMagnitude = MAX_COST_PAISA;
  let maxComponentMagnitudeOut: string | null = null;
  if (
    policy.maxComponentMagnitudePaisa !== undefined &&
    policy.maxComponentMagnitudePaisa !== null
  ) {
    const parsedMax = parseStrictBigIntString(policy.maxComponentMagnitudePaisa);
    if (parsedMax === null || parsedMax < 0n || parsedMax > MAX_COST_PAISA) {
      collector.add(
        LandedCostFindingCode.InvalidPolicy,
        'error',
        'policy.maxComponentMagnitudePaisa',
        null,
        'maxComponentMagnitudePaisa must be a non-negative integer paisa string <= MAX_COST_PAISA.',
      );
    } else {
      maxComponentMagnitude = parsedMax;
      maxComponentMagnitudeOut = parsedMax.toString();
    }
  }

  let expectedBasisUnitId: string | null = null;
  if (policy.basis === AllocationBasis.Quantity) {
    if (!isValidIdentifier(policy.expectedQuantityUnitId)) {
      collector.add(
        LandedCostFindingCode.UnitMismatch,
        'error',
        'policy.expectedQuantityUnitId',
        null,
        'QUANTITY basis requires an explicit expectedQuantityUnitId to prevent unit mixing.',
      );
    } else {
      expectedBasisUnitId = policy.expectedQuantityUnitId;
    }
  } else if (policy.basis === AllocationBasis.ExtendedPurchaseValue) {
    expectedBasisUnitId = SUPPORTED_COST_CURRENCY;
  } else if (policy.basis === AllocationBasis.Weight) {
    if (!isValidIdentifier(policy.expectedWeightUnitId)) {
      collector.add(
        LandedCostFindingCode.UnitMismatch,
        'error',
        'policy.expectedWeightUnitId',
        null,
        'WEIGHT basis requires an explicit expectedWeightUnitId.',
      );
    } else {
      expectedBasisUnitId = policy.expectedWeightUnitId;
    }
  } else if (policy.basis === AllocationBasis.Volume) {
    if (!isValidIdentifier(policy.expectedVolumeUnitId)) {
      collector.add(
        LandedCostFindingCode.UnitMismatch,
        'error',
        'policy.expectedVolumeUnitId',
        null,
        'VOLUME basis requires an explicit expectedVolumeUnitId.',
      );
    } else {
      expectedBasisUnitId = policy.expectedVolumeUnitId;
    }
  }

  if (collector.hasBlocking()) {
    return failResult(collector);
  }

  // 8. Validate collection presence & bounds.
  const targetSpecs = req.targetLineSpecs;
  const eligibleSpecs = req.eligibleComponents;
  if (!Array.isArray(targetSpecs) || targetSpecs.length === 0) {
    collector.add(
      LandedCostFindingCode.EmptyTargetLines,
      'error',
      'request.targetLineSpecs',
      null,
      'At least one target purchase line is required.',
    );
    return failResult(collector);
  }
  if (targetSpecs.length > maxCollectionSize) {
    collector.add(
      LandedCostFindingCode.CollectionLimitExceeded,
      'critical',
      'request.targetLineSpecs',
      null,
      `targetLineSpecs exceeded max collection size (${maxCollectionSize}).`,
    );
    return failResult(collector);
  }
  if (!Array.isArray(eligibleSpecs) || eligibleSpecs.length === 0) {
    collector.add(
      LandedCostFindingCode.EmptyEligibleComponents,
      'error',
      'request.eligibleComponents',
      null,
      'At least one explicitly authorized eligible component is required.',
    );
    return failResult(collector);
  }
  if (eligibleSpecs.length > maxCollectionSize) {
    collector.add(
      LandedCostFindingCode.CollectionLimitExceeded,
      'critical',
      'request.eligibleComponents',
      null,
      `eligibleComponents exceeded max collection size (${maxCollectionSize}).`,
    );
    return failResult(collector);
  }

  // Index P3.9.2 snapshot collections.
  const purchaseLinesArr = Array.isArray(snapshot.purchaseLines) ? snapshot.purchaseLines : [];
  const freightArr = Array.isArray(snapshot.freightHandling) ? snapshot.freightHandling : [];
  const discountsArr = Array.isArray(snapshot.discountsRebates) ? snapshot.discountsRebates : [];
  const taxesArr = Array.isArray(snapshot.taxComponents) ? snapshot.taxComponents : [];
  const freeGoodsArr = Array.isArray(snapshot.freeGoodsSchemes) ? snapshot.freeGoodsSchemes : [];

  if (
    purchaseLinesArr.length > maxCollectionSize ||
    freightArr.length > maxCollectionSize ||
    discountsArr.length > maxCollectionSize ||
    taxesArr.length > maxCollectionSize ||
    freeGoodsArr.length > maxCollectionSize
  ) {
    collector.add(
      LandedCostFindingCode.CollectionLimitExceeded,
      'critical',
      'evidenceSnapshot',
      snapshot.snapshotId,
      `Evidence snapshot collection exceeded max size (${maxCollectionSize}).`,
    );
    return failResult(collector);
  }

  const purchaseLineMap = new Map<string, NormalizedPurchaseLineCostEvidence>();
  for (const pl of purchaseLinesArr) {
    if (isPlainObject(pl) && isValidIdentifier(pl.lineId)) {
      purchaseLineMap.set(pl.lineId, pl as unknown as NormalizedPurchaseLineCostEvidence);
    }
  }
  const freightMap = new Map<string, NormalizedFreightHandlingEvidence>();
  for (const fh of freightArr) {
    if (isPlainObject(fh) && isValidIdentifier(fh.componentId)) {
      freightMap.set(fh.componentId, fh as unknown as NormalizedFreightHandlingEvidence);
    }
  }
  const discountMap = new Map<string, NormalizedTradeDiscountRebateEvidence>();
  for (const dr of discountsArr) {
    if (isPlainObject(dr) && isValidIdentifier(dr.discountId)) {
      discountMap.set(dr.discountId, dr as unknown as NormalizedTradeDiscountRebateEvidence);
    }
  }
  const taxMap = new Map<string, NormalizedTaxComponentEvidence>();
  for (const tc of taxesArr) {
    if (isPlainObject(tc) && isValidIdentifier(tc.taxComponentId)) {
      taxMap.set(tc.taxComponentId, tc as unknown as NormalizedTaxComponentEvidence);
    }
  }

  // 9. Resolve & validate target lines + collect referenced warehouses.
  const referencedWarehouses: WarehouseId[] = [];
  if (snapshot.warehouseId !== null && snapshot.warehouseId !== undefined) {
    referencedWarehouses.push(snapshot.warehouseId);
  }

  const seenTargetIds = new Set<string>();
  const resolvedLines: ResolvedTargetLine[] = [];
  let maxPhysicalFracDigits = 0;

  for (let i = 0; i < targetSpecs.length; i++) {
    const spec = targetSpecs[i];
    if (!isPlainObject(spec) || !isValidIdentifier(spec.lineId)) {
      collector.add(
        LandedCostFindingCode.MalformedInput,
        'error',
        `targetLineSpecs[${i}].lineId`,
        null,
        'Each targetLineSpec requires a valid lineId.',
      );
      continue;
    }
    if (seenTargetIds.has(spec.lineId)) {
      collector.add(
        LandedCostFindingCode.DuplicateTargetLine,
        'error',
        `targetLineSpecs[${i}].lineId`,
        spec.lineId,
        `Duplicate target line "${spec.lineId}".`,
      );
      continue;
    }
    seenTargetIds.add(spec.lineId);

    const pl = purchaseLineMap.get(spec.lineId);
    if (!pl) {
      collector.add(
        LandedCostFindingCode.TargetLineNotFound,
        'error',
        `targetLineSpecs[${i}].lineId`,
        spec.lineId,
        `Target purchase line "${spec.lineId}" was not found in evidenceSnapshot.purchaseLines.`,
      );
      continue;
    }

    if (pl.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        LandedCostFindingCode.CurrencyMismatch,
        'error',
        `purchaseLines.${pl.lineId}.currency`,
        pl.lineId,
        `Purchase line currency "${String(pl.currency)}" does not match "${SUPPORTED_COST_CURRENCY}".`,
      );
      continue;
    }

    verifySourceProvenance(
      pl.source,
      trustedTenantId,
      pl.lineId,
      `purchaseLines.${pl.lineId}.source`,
      collector,
    );

    if (pl.linkage?.warehouseId !== null && pl.linkage?.warehouseId !== undefined) {
      referencedWarehouses.push(pl.linkage.warehouseId);
    }

    // Parse paid quantity if present (for exact rational unit delta).
    let paidQtyScaled: bigint | null = null;
    if (
      pl.paidQuantity &&
      pl.paidQuantity.availability === CostEvidenceAvailabilityState.Present &&
      pl.paidQuantity.value
    ) {
      try {
        paidQtyScaled = parseScaledQuantityFromEvidence(pl.paidQuantity.value);
      } catch (err) {
        collector.add(
          LandedCostFindingCode.InvalidAllocationBasisValue,
          'error',
          `purchaseLines.${pl.lineId}.paidQuantity`,
          pl.lineId,
          err instanceof Error ? err.message : 'Invalid paidQuantity evidence.',
        );
        continue;
      }
    }

    let weightRawDecimal: NeutralExactDecimalRate | null = null;
    let weightInteger = 0n;
    const basisUnitId = expectedBasisUnitId as string;

    if (policy.basis === AllocationBasis.Quantity) {
      const lineUnit = pl.linkage?.baseUnitId as UnitId | null;
      if (!lineUnit) {
        collector.add(
          LandedCostFindingCode.UnitMismatch,
          'error',
          `purchaseLines.${pl.lineId}.linkage.baseUnitId`,
          pl.lineId,
          'QUANTITY basis requires non-null linkage.baseUnitId on every target line.',
        );
        continue;
      }
      if (lineUnit !== basisUnitId) {
        collector.add(
          LandedCostFindingCode.UnitMismatch,
          'error',
          `purchaseLines.${pl.lineId}.linkage.baseUnitId`,
          pl.lineId,
          `Unit "${lineUnit}" does not match expected QUANTITY basis unit "${basisUnitId}".`,
        );
        continue;
      }
      if (paidQtyScaled === null) {
        collector.add(
          LandedCostFindingCode.MissingAllocationBasis,
          'error',
          `purchaseLines.${pl.lineId}.paidQuantity`,
          pl.lineId,
          `Target line "${pl.lineId}" is missing PRESENT paidQuantity for QUANTITY allocation basis.`,
        );
        continue;
      }
      if (paidQtyScaled < 0n) {
        collector.add(
          LandedCostFindingCode.NegativeBasisValue,
          'error',
          `purchaseLines.${pl.lineId}.paidQuantity`,
          pl.lineId,
          'Negative paidQuantity is forbidden as an allocation basis.',
        );
        continue;
      }
      weightInteger = paidQtyScaled;
    } else if (policy.basis === AllocationBasis.ExtendedPurchaseValue) {
      if (
        !pl.extendedLineAmount ||
        pl.extendedLineAmount.availability !== CostEvidenceAvailabilityState.Present ||
        !pl.extendedLineAmount.value
      ) {
        collector.add(
          LandedCostFindingCode.MissingAllocationBasis,
          'error',
          `purchaseLines.${pl.lineId}.extendedLineAmount`,
          pl.lineId,
          `Target line "${pl.lineId}" is missing PRESENT extendedLineAmount for EXTENDED_PURCHASE_VALUE basis.`,
        );
        continue;
      }
      if (pl.extendedLineAmount.value.currency !== SUPPORTED_COST_CURRENCY) {
        collector.add(
          LandedCostFindingCode.CurrencyMismatch,
          'error',
          `purchaseLines.${pl.lineId}.extendedLineAmount.currency`,
          pl.lineId,
          `Currency "${String(pl.extendedLineAmount.value.currency)}" does not match "${SUPPORTED_COST_CURRENCY}".`,
        );
        continue;
      }
      let amt: bigint;
      try {
        amt = parsePaisaFromCostEvidence(pl.extendedLineAmount.value);
      } catch (err) {
        collector.add(
          LandedCostFindingCode.InvalidAllocationBasisValue,
          'error',
          `purchaseLines.${pl.lineId}.extendedLineAmount`,
          pl.lineId,
          err instanceof Error ? err.message : 'Invalid extendedLineAmount.',
        );
        continue;
      }
      if (amt < 0n) {
        collector.add(
          LandedCostFindingCode.NegativeBasisValue,
          'error',
          `purchaseLines.${pl.lineId}.extendedLineAmount`,
          pl.lineId,
          'Negative extendedLineAmount is forbidden as an allocation basis.',
        );
        continue;
      }
      weightInteger = amt;
    } else {
      // WEIGHT or VOLUME — strictly caller-supplied verified physical measure with matching unit.
      const measure =
        policy.basis === AllocationBasis.Weight ? spec.weightMeasure : spec.volumeMeasure;
      const measureField =
        policy.basis === AllocationBasis.Weight ? 'weightMeasure' : 'volumeMeasure';
      if (!measure || !isPlainObject(measure)) {
        collector.add(
          LandedCostFindingCode.MissingAllocationBasis,
          'error',
          `targetLineSpecs[${i}].${measureField}`,
          spec.lineId,
          `Target line "${spec.lineId}" requires verified ${measureField} for ${policy.basis} basis.`,
        );
        continue;
      }
      if (measure.condition !== EvidenceCondition.Verified) {
        collector.add(
          LandedCostFindingCode.UnverifiedEvidence,
          'error',
          `targetLineSpecs[${i}].${measureField}.condition`,
          spec.lineId,
          `${measureField} must have condition "${EvidenceCondition.Verified}".`,
        );
        continue;
      }
      if (!isValidIdentifier(measure.sourceRefId)) {
        collector.add(
          LandedCostFindingCode.UnverifiedEvidence,
          'error',
          `targetLineSpecs[${i}].${measureField}.sourceRefId`,
          spec.lineId,
          `${measureField} requires a valid sourceRefId.`,
        );
        continue;
      }
      if (!isValidIdentifier(measure.unitId) || measure.unitId !== basisUnitId) {
        collector.add(
          LandedCostFindingCode.UnitMismatch,
          'error',
          `targetLineSpecs[${i}].${measureField}.unitId`,
          spec.lineId,
          `${measureField} unit "${String(measure.unitId)}" does not match expected unit "${basisUnitId}". Zero implicit unit conversion is performed.`,
        );
        continue;
      }
      const norm = normalizeNeutralExactDecimalRate(measure.valueDecimal, {
        allowNegative: false,
        fieldName: `targetLineSpecs[${i}].${measureField}.valueDecimal`,
      });
      if (!norm.valid) {
        collector.add(
          norm.code === 'COST_NEGATIVE_RATE_FORBIDDEN'
            ? LandedCostFindingCode.NegativeBasisValue
            : LandedCostFindingCode.InvalidAllocationBasisValue,
          'error',
          `targetLineSpecs[${i}].${measureField}.valueDecimal`,
          spec.lineId,
          norm.explanation,
        );
        continue;
      }
      if (norm.value.fractionalDigitCount > maxPhysicalFracDigits) {
        maxPhysicalFracDigits = norm.value.fractionalDigitCount;
      }
      weightRawDecimal = norm.value;
    }

    resolvedLines.push({
      lineId: spec.lineId,
      record: pl,
      weightRawDecimal,
      weightUnitId: basisUnitId,
      weightInteger,
      paidQuantityScaled: paidQtyScaled,
    });
  }

  // Scale exact decimal weight/volume measures to a common integer exponent (zero float).
  if (
    policy.basis === AllocationBasis.Weight ||
    policy.basis === AllocationBasis.Volume
  ) {
    for (const line of resolvedLines) {
      if (line.weightRawDecimal) {
        const parts = parseNeutralDecimalToBigIntParts(line.weightRawDecimal);
        const shift = maxPhysicalFracDigits - parts.fractionalDigitCount;
        line.weightInteger = parts.scaledBigInt * pow10BigInt(shift);
      }
    }
  }

  // Sort canonically by ascending UTF-16 code-unit `lineId` (100% input-order independent).
  resolvedLines.sort((a, b) => compareCanonicalStrings(a.lineId, b.lineId));
  const canonicalAllLineIds = resolvedLines.map((l) => l.lineId);

  // 10. Resolve & validate explicitly authorized eligible components.
  const resolvedComponents: ResolvedEligibleComponent[] = [];
  const seenCompKeys = new Set<string>();

  for (let i = 0; i < eligibleSpecs.length; i++) {
    const spec = eligibleSpecs[i];
    if (!isPlainObject(spec) || !isValidIdentifier(spec.sourceComponentId)) {
      collector.add(
        LandedCostFindingCode.MalformedInput,
        'error',
        `eligibleComponents[${i}].sourceComponentId`,
        null,
        'Each eligibleComponent spec requires a valid sourceComponentId.',
      );
      continue;
    }

    if (
      spec.category !== EligibleComponentCategory.FreightHandling &&
      spec.category !== EligibleComponentCategory.TradeDiscountRebate &&
      spec.category !== EligibleComponentCategory.NonRecoverableTax
    ) {
      collector.add(
        LandedCostFindingCode.UnsupportedComponentCategory,
        'error',
        `eligibleComponents[${i}].category`,
        spec.sourceComponentId,
        `Component category "${String(spec.category)}" is not supported (free-goods valuation and uncategorized components are excluded).`,
      );
      continue;
    }

    if (!COMPONENT_SIGNS.has(String(spec.sign))) {
      collector.add(
        LandedCostFindingCode.InvalidDeclaredSign,
        'error',
        `eligibleComponents[${i}].sign`,
        spec.sourceComponentId,
        `Component sign must be ADDITION or DEDUCTION; received "${String(spec.sign)}".`,
      );
      continue;
    }

    const dedupeKey = `${spec.category}:${spec.sourceComponentId}`;
    if (seenCompKeys.has(dedupeKey)) {
      collector.add(
        LandedCostFindingCode.DuplicateEligibleComponent,
        'error',
        `eligibleComponents[${i}].sourceComponentId`,
        spec.sourceComponentId,
        `Duplicate eligible component "${dedupeKey}".`,
      );
      continue;
    }
    seenCompKeys.add(dedupeKey);

    if (
      spec.expectedCurrency !== undefined &&
      spec.expectedCurrency !== null &&
      spec.expectedCurrency !== SUPPORTED_COST_CURRENCY
    ) {
      collector.add(
        LandedCostFindingCode.CurrencyMismatch,
        'error',
        `eligibleComponents[${i}].expectedCurrency`,
        spec.sourceComponentId,
        `Expected currency "${String(spec.expectedCurrency)}" does not match "${SUPPORTED_COST_CURRENCY}".`,
      );
      continue;
    }

    let sourceRefId = '';
    let amountField:
      | NormalizedFreightHandlingEvidence['amount']
      | NormalizedTradeDiscountRebateEvidence['amount']
      | NormalizedTaxComponentEvidence['amount'];
    let recordCurrency: string;
    let warehouseId: WarehouseId | null = null;
    let linkedPurchaseLineIds: readonly string[] = [];

    if (spec.category === EligibleComponentCategory.FreightHandling) {
      const rec = freightMap.get(spec.sourceComponentId);
      if (!rec) {
        collector.add(
          LandedCostFindingCode.ComponentNotFound,
          'error',
          `eligibleComponents[${i}]`,
          spec.sourceComponentId,
          `Freight/handling component "${spec.sourceComponentId}" not found in evidenceSnapshot.freightHandling.`,
        );
        continue;
      }
      if (!verifySourceProvenance(rec.source, trustedTenantId, rec.componentId, `freightHandling.${rec.componentId}.source`, collector)) {
        continue;
      }
      sourceRefId = rec.source.sourceRefId;
      amountField = rec.amount;
      recordCurrency = rec.currency;
      warehouseId = rec.warehouseId;
      linkedPurchaseLineIds = rec.linkedPurchaseLineIds;
    } else if (spec.category === EligibleComponentCategory.TradeDiscountRebate) {
      if (!policy.allowTradeDiscounts) {
        collector.add(
          LandedCostFindingCode.DiscountPolicyNotAuthorized,
          'error',
          `eligibleComponents[${i}]`,
          spec.sourceComponentId,
          'Trade discount/rebate allocation requires policy.allowTradeDiscounts = true.',
        );
        continue;
      }
      const rec = discountMap.get(spec.sourceComponentId);
      if (!rec) {
        collector.add(
          LandedCostFindingCode.ComponentNotFound,
          'error',
          `eligibleComponents[${i}]`,
          spec.sourceComponentId,
          `Discount/rebate component "${spec.sourceComponentId}" not found in evidenceSnapshot.discountsRebates.`,
        );
        continue;
      }
      if (!allowedDiscountTimings.includes(rec.timing)) {
        collector.add(
          LandedCostFindingCode.DiscountTimingNotAuthorized,
          'error',
          `discountsRebates.${rec.discountId}.timing`,
          rec.discountId,
          `Discount timing "${rec.timing}" is not authorized by policy.allowedDiscountTimings.`,
        );
        continue;
      }
      if (!verifySourceProvenance(rec.source, trustedTenantId, rec.discountId, `discountsRebates.${rec.discountId}.source`, collector)) {
        continue;
      }
      sourceRefId = rec.source.sourceRefId;
      amountField = rec.amount;
      recordCurrency = rec.currency;
      warehouseId = rec.warehouseId;
      linkedPurchaseLineIds = rec.linkedPurchaseLineIds;
    } else {
      // NonRecoverableTax — strictly explicit recoverability ONLY.
      if (!policy.allowExplicitlyNonRecoverableTax) {
        collector.add(
          LandedCostFindingCode.TaxPolicyNotAuthorized,
          'error',
          `eligibleComponents[${i}]`,
          spec.sourceComponentId,
          'Allocating non-recoverable tax requires policy.allowExplicitlyNonRecoverableTax = true.',
        );
        continue;
      }
      const rec = taxMap.get(spec.sourceComponentId);
      if (!rec) {
        collector.add(
          LandedCostFindingCode.ComponentNotFound,
          'error',
          `eligibleComponents[${i}]`,
          spec.sourceComponentId,
          `Tax component "${spec.sourceComponentId}" not found in evidenceSnapshot.taxComponents.`,
        );
        continue;
      }
      if (rec.recoverabilityStatus !== TaxRecoverabilityStatus.NonRecoverable) {
        collector.add(
          LandedCostFindingCode.TaxRecoverabilityNotAllowed,
          'error',
          `taxComponents.${rec.taxComponentId}.recoverabilityStatus`,
          rec.taxComponentId,
          `Tax recoverabilityStatus must be explicitly "${TaxRecoverabilityStatus.NonRecoverable}", received "${rec.recoverabilityStatus}". Recoverability is never inferred.`,
        );
        continue;
      }
      if (!verifySourceProvenance(rec.source, trustedTenantId, rec.taxComponentId, `taxComponents.${rec.taxComponentId}.source`, collector)) {
        continue;
      }
      sourceRefId = rec.source.sourceRefId;
      amountField = rec.amount;
      recordCurrency = rec.currency;
      warehouseId = rec.warehouseId;
      linkedPurchaseLineIds = rec.linkedPurchaseLineIds;
    }

    if (warehouseId !== null && warehouseId !== undefined) {
      referencedWarehouses.push(warehouseId);
    }

    if (recordCurrency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        LandedCostFindingCode.CurrencyMismatch,
        'error',
        `eligibleComponents[${i}].currency`,
        spec.sourceComponentId,
        `Component currency "${String(recordCurrency)}" does not match "${SUPPORTED_COST_CURRENCY}".`,
      );
      continue;
    }

    if (
      !amountField ||
      amountField.availability !== CostEvidenceAvailabilityState.Present ||
      !amountField.value
    ) {
      collector.add(
        LandedCostFindingCode.MissingComponentAmount,
        'error',
        `eligibleComponents[${i}].amount`,
        spec.sourceComponentId,
        `Component "${spec.sourceComponentId}" does not have a PRESENT monetary paisa amount (missing/unknown/rate-only amounts are not fabricated).`,
      );
      continue;
    }

    if (amountField.value.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        LandedCostFindingCode.CurrencyMismatch,
        'error',
        `eligibleComponents[${i}].amount.currency`,
        spec.sourceComponentId,
        `Component amount currency "${String(amountField.value.currency)}" does not match "${SUPPORTED_COST_CURRENCY}".`,
      );
      continue;
    }

    let rawPaisaBigInt: bigint;
    try {
      rawPaisaBigInt = parsePaisaFromCostEvidence(amountField.value);
    } catch (err) {
      collector.add(
        LandedCostFindingCode.OverflowDetected,
        'error',
        `eligibleComponents[${i}].amount`,
        spec.sourceComponentId,
        err instanceof Error ? err.message : 'Invalid component paisa amount.',
      );
      continue;
    }

    if (
      spec.expectedAmountPaisaInteger !== undefined &&
      spec.expectedAmountPaisaInteger !== null
    ) {
      const expectedAmt = parseStrictBigIntString(spec.expectedAmountPaisaInteger);
      if (expectedAmt === null || expectedAmt !== rawPaisaBigInt) {
        collector.add(
          LandedCostFindingCode.InconsistentDeclaredTotal,
          'error',
          `eligibleComponents[${i}].expectedAmountPaisaInteger`,
          spec.sourceComponentId,
          `Declared expectedAmountPaisaInteger "${String(spec.expectedAmountPaisaInteger)}" does not match evidence record amount "${rawPaisaBigInt}".`,
        );
        continue;
      }
    }

    if (absBigInt(rawPaisaBigInt) > maxComponentMagnitude) {
      collector.add(
        LandedCostFindingCode.OverflowDetected,
        'critical',
        `eligibleComponents[${i}].amount`,
        spec.sourceComponentId,
        `Component magnitude ${absBigInt(rawPaisaBigInt)} exceeds policy/system cap ${maxComponentMagnitude}.`,
      );
      continue;
    }

    if (rawPaisaBigInt < 0n && policy.negativeComponentPolicy !== NegativeComponentPolicy.AllowExplicitSignedComponent) {
      collector.add(
        LandedCostFindingCode.NegativeComponentForbidden,
        'error',
        `eligibleComponents[${i}].amount`,
        spec.sourceComponentId,
        `Negative component amount (${rawPaisaBigInt} paisa) is forbidden under negativeComponentPolicy "${policy.negativeComponentPolicy}".`,
      );
      continue;
    }

    if (rawPaisaBigInt === 0n && !policy.allowZeroAmountComponent) {
      collector.add(
        LandedCostFindingCode.ZeroComponentForbidden,
        'error',
        `eligibleComponents[${i}].amount`,
        spec.sourceComponentId,
        'Zero-amount component is forbidden by policy.allowZeroAmountComponent = false.',
      );
      continue;
    }

    // Determine effective signed impact:
    // ADDITION keeps raw sign; DEDUCTION negates raw sign (so positive discount becomes negative delta).
    const signedPaisa =
      spec.sign === AllocationComponentSign.Deduction ? -rawPaisaBigInt : rawPaisaBigInt;

    // Validate target subset compatibility with component linkage & declared targets.
    let targetLineIds: string[];
    if (spec.targetLineIds !== undefined && spec.targetLineIds !== null) {
      if (!Array.isArray(spec.targetLineIds) || spec.targetLineIds.length === 0) {
        collector.add(
          LandedCostFindingCode.EmptyTargetLines,
          'error',
          `eligibleComponents[${i}].targetLineIds`,
          spec.sourceComponentId,
          'Explicit targetLineIds must be a non-empty array when supplied.',
        );
        continue;
      }
      const seenSub = new Set<string>();
      let subOk = true;
      for (const tid of spec.targetLineIds) {
        if (!isValidIdentifier(tid) || !seenTargetIds.has(tid)) {
          collector.add(
            LandedCostFindingCode.TargetLineNotFound,
            'error',
            `eligibleComponents[${i}].targetLineIds`,
            spec.sourceComponentId,
            `Component target line "${String(tid)}" is not declared in request.targetLineSpecs.`,
          );
          subOk = false;
        } else if (seenSub.has(tid)) {
          collector.add(
            LandedCostFindingCode.DuplicateTargetLine,
            'error',
            `eligibleComponents[${i}].targetLineIds`,
            spec.sourceComponentId,
            `Duplicate component target line "${tid}".`,
          );
          subOk = false;
        } else {
          seenSub.add(tid);
        }
      }
      if (!subOk) continue;
      targetLineIds = [...seenSub].sort(compareCanonicalStrings);
    } else {
      targetLineIds = [...canonicalAllLineIds];
    }

    if (Array.isArray(linkedPurchaseLineIds) && linkedPurchaseLineIds.length > 0) {
      const linkedSet = new Set(linkedPurchaseLineIds);
      const mismatch = targetLineIds.find((tid) => !linkedSet.has(tid));
      if (mismatch) {
        collector.add(
          LandedCostFindingCode.LinkageMismatch,
          'error',
          `eligibleComponents[${i}].targetLineIds`,
          spec.sourceComponentId,
          `Target line "${mismatch}" is not in component's verified linkedPurchaseLineIds.`,
        );
        continue;
      }
    }

    resolvedComponents.push({
      category: spec.category,
      sourceComponentId: spec.sourceComponentId,
      sourceRefId,
      sign: spec.sign as AllocationComponentSign,
      originalEvidenceAmount: amountField.value,
      originalUnsignedPaisa: rawPaisaBigInt,
      signedPaisa,
      warehouseId,
      linkedPurchaseLineIds,
      targetLineIds,
    });
  }

  // Sort components canonically by (category, sourceComponentId) for deterministic order.
  resolvedComponents.sort((a, b) => {
    const c = compareCanonicalStrings(a.category, b.category);
    if (c !== 0) return c;
    return compareCanonicalStrings(a.sourceComponentId, b.sourceComponentId);
  });

  // 11. MW-GAP-10 Warehouse access authorization check.
  validateWarehouseAuthorization(
    referencedWarehouses,
    trustedTenantId,
    options.warehouseAccessGrant,
    collector,
  );

  if (collector.hasBlocking()) {
    return failResult(collector);
  }

  // 12. Allocate each component deterministically & accumulate per-line totals.
  const basisUnitId = expectedBasisUnitId as string;
  const componentAllocations: ComponentAllocationResult[] = [];

  const lineAdditionsMap = new Map<string, bigint>();
  const lineDeductionsMap = new Map<string, bigint>();
  const lineCompCountMap = new Map<string, number>();

  for (const line of resolvedLines) {
    lineAdditionsMap.set(line.lineId, 0n);
    lineDeductionsMap.set(line.lineId, 0n);
    lineCompCountMap.set(line.lineId, 0);
  }

  let totalAdditions = 0n;
  let totalDeductions = 0n;

  for (const comp of resolvedComponents) {
    const alloc = allocateSingleComponentExact(
      comp,
      resolvedLines,
      policy,
      basisUnitId,
      collector,
    );
    if (!alloc) {
      return failResult(collector);
    }
    componentAllocations.push(alloc);

    if (comp.signedPaisa >= 0n) {
      totalAdditions += comp.signedPaisa;
    } else {
      totalDeductions += -comp.signedPaisa;
    }

    for (const la of alloc.lineAllocations) {
      const val = BigInt(la.allocatedPaisa.paisaInteger);
      if (val >= 0n) {
        lineAdditionsMap.set(la.lineId, (lineAdditionsMap.get(la.lineId) ?? 0n) + val);
      } else {
        lineDeductionsMap.set(la.lineId, (lineDeductionsMap.get(la.lineId) ?? 0n) + -val);
      }
      lineCompCountMap.set(la.lineId, (lineCompCountMap.get(la.lineId) ?? 0) + 1);
    }
  }

  if (!isWithinPaisaBounds(totalAdditions) || !isWithinPaisaBounds(totalDeductions)) {
    collector.add(
      LandedCostFindingCode.OverflowDetected,
      'critical',
      'reconciliation',
      null,
      'Aggregate additions or deductions exceeded signed 64-bit BIGINT paisa bound.',
    );
    return failResult(collector);
  }

  const netComponentTotal = totalAdditions - totalDeductions;
  if (!isWithinPaisaBounds(netComponentTotal)) {
    collector.add(
      LandedCostFindingCode.OverflowDetected,
      'critical',
      'reconciliation.netComponentTotal',
      null,
      'Net component total exceeded signed 64-bit BIGINT paisa bound.',
    );
    return failResult(collector);
  }

  // Optional declared net total cross-check.
  if (
    req.expectedNetTotalPaisaInteger !== undefined &&
    req.expectedNetTotalPaisaInteger !== null
  ) {
    const expectedNet = parseStrictBigIntString(req.expectedNetTotalPaisaInteger);
    if (expectedNet === null || expectedNet !== netComponentTotal) {
      collector.add(
        LandedCostFindingCode.InconsistentDeclaredTotal,
        'error',
        'request.expectedNetTotalPaisaInteger',
        null,
        `Declared expectedNetTotalPaisaInteger "${String(req.expectedNetTotalPaisaInteger)}" does not equal computed net component total "${netComponentTotal}".`,
      );
      return failResult(collector);
    }
  }

  // 13. Build per-line summaries with exact rational per-unit deltas (zero rounding!).
  const lineSummaries: TargetLineAllocationSummary[] = [];
  let sumLineAdd = 0n;
  let sumLineDed = 0n;
  let sumLineNet = 0n;

  for (const line of resolvedLines) {
    const add = lineAdditionsMap.get(line.lineId) ?? 0n;
    const ded = lineDeductionsMap.get(line.lineId) ?? 0n;
    const net = add - ded;

    if (!isWithinPaisaBounds(add) || !isWithinPaisaBounds(ded) || !isWithinPaisaBounds(net)) {
      collector.add(
        LandedCostFindingCode.OverflowDetected,
        'critical',
        `lineSummaries.${line.lineId}`,
        line.lineId,
        'Per-line accumulated total exceeded signed 64-bit BIGINT paisa bound.',
      );
      return failResult(collector);
    }

    sumLineAdd += add;
    sumLineDed += ded;
    sumLineNet += net;

    let ratio: ExactUnitAdjustmentRatio | null = null;
    let unavailableReason: TargetLineAllocationSummary['unitAdjustmentUnavailableReason'] = null;
    if (line.paidQuantityScaled === null) {
      unavailableReason = 'MISSING_PAID_QUANTITY';
    } else if (line.paidQuantityScaled === 0n) {
      unavailableReason = 'ZERO_PAID_QUANTITY';
    } else {
      ratio = buildExactUnitRatio(net, line.paidQuantityScaled);
    }

    lineSummaries.push({
      lineId: line.lineId,
      basisUnitId: line.weightUnitId,
      weightInteger: line.weightInteger.toString(),
      productId: line.record.linkage.productId,
      batchId: line.record.linkage.batchId,
      warehouseId: line.record.linkage.warehouseId,
      allocatedAdditions: formatNormalizedPaisa(add),
      allocatedDeductions: formatNormalizedPaisa(ded),
      netAllocatedAdjustment: formatNormalizedPaisa(net),
      exactUnitNetAdjustmentRatio: ratio,
      unitAdjustmentUnavailableReason: unavailableReason,
      componentCount: lineCompCountMap.get(line.lineId) ?? 0,
    });
  }

  const overallDelta = sumLineNet - netComponentTotal;
  const componentReconciliationFailures = componentAllocations.filter(
    (c) => !c.reconcilesExactly,
  ).length;
  const reconcilesExactly =
    overallDelta === 0n &&
    sumLineAdd === totalAdditions &&
    sumLineDed === totalDeductions &&
    componentReconciliationFailures === 0;

  if (!reconcilesExactly) {
    collector.add(
      LandedCostFindingCode.ReconciliationFailure,
      'critical',
      'reconciliation',
      null,
      `Overall reconciliation failed: delta=${overallDelta} paisa.`,
    );
    return failResult(collector);
  }

  const allocationRunId = buildDeterministicRunId(
    trustedTenantId,
    snapshot.snapshotId,
    policy.policyId,
    policy.policyVersion,
    policy.basis,
    policy.residualDistribution,
    resolvedComponents.map((c) => `${c.category}:${c.sourceComponentId}:${c.sign}`),
    canonicalAllLineIds,
    evaluatedAt.utc,
  );

  const output: LandedCostAllocationOutput = {
    schemaVersion: LANDED_COST_ALLOCATION_SCHEMA_VERSION,
    allocationRunId,
    sourceSnapshotId: snapshot.snapshotId,
    sourceSnapshotSchemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    currency: SUPPORTED_COST_CURRENCY,
    evaluatedAt,
    policy: {
      policyId: policy.policyId,
      policyVersion: policy.policyVersion,
      basis: policy.basis,
      basisUnitId,
      residualDistribution: policy.residualDistribution,
      zeroWeightLinePolicy: policy.zeroWeightLinePolicy,
      negativeComponentPolicy: policy.negativeComponentPolicy,
      allowZeroAmountComponent: policy.allowZeroAmountComponent,
      allowTradeDiscounts: policy.allowTradeDiscounts,
      allowedDiscountTimings,
      allowExplicitlyNonRecoverableTax: policy.allowExplicitlyNonRecoverableTax,
      maxComponentMagnitudePaisa: maxComponentMagnitudeOut,
    },
    componentAllocations,
    lineSummaries,
    reconciliation: {
      currency: SUPPORTED_COST_CURRENCY,
      totalAdditions: formatNormalizedPaisa(totalAdditions),
      totalDeductions: formatNormalizedPaisa(totalDeductions),
      netComponentTotal: formatNormalizedPaisa(netComponentTotal),
      sumOfLineAdditions: formatNormalizedPaisa(sumLineAdd),
      sumOfLineDeductions: formatNormalizedPaisa(sumLineDed),
      sumOfLineNetAdjustments: formatNormalizedPaisa(sumLineNet),
      overallReconciliationDeltaPaisa: overallDelta.toString(),
      reconcilesExactly,
      componentReconciliationFailures,
    },
    nonClaims: LANDED_COST_ALLOCATION_NON_CLAIMS,
  };

  return deepFreeze({
    ok: true,
    allocation: output,
    findings: [],
    truncatedFindingCount: collector.truncatedCount,
    nonClaims: LANDED_COST_ALLOCATION_NON_CLAIMS,
  });
}

/** Strict JSON-safe clone helper (all BigInt values are already exact decimal strings). */
export function serializeLandedCostAllocationForJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

/** Convenience helper validating & parsing a paisa integer string cleanly via `money.ts`. */
export function parseAllocatedPaisa(amount: NormalizedPaisaAmount): PaisaAmount {
  return paisaFromInteger(amount.paisaInteger);
}
