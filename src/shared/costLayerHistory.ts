/**
 * P3.9.5 — Pure, Deterministic, Immutable, Non-Persistent Cost-Layer &
 * Cost-History Domain Model.
 *
 * STRICT SCOPE & BOUNDARIES:
 * - Defines versioned cost-layer identity, attribution, quantity/cost
 *   conservation, immutable history-event chains, reversal/supersession
 *   references, and read-only physical-vs-layer quantity reconciliation.
 * - Reuses verified P3.9.2 (`costEvidenceContracts.ts`), P3.9.3
 *   (`landedCostAllocation.ts`), P3.9.4 (`costingPolicyArchitecture.ts`),
 *   P3.3 (`inventory.ts`), P3.4 (`batchInventory.ts`), `money.ts`,
 *   `inventoryEvidenceContracts.ts`, `security.ts`, and
 *   `securityTenantIsolationContracts.ts` without duplicating or modifying any
 *   existing authority.
 * - Clearly distinguishes physical stock quantities (P3.3 authority) from
 *   cost-layer quantities (caller-supplied historical trace).
 * - NEVER fabricates historical cost layers from current stock snapshots.
 * - NEVER executes FIFO, moving weighted-average, or specific-identification
 *   costing; NEVER computes inventory valuation, COGS, or gross margin.
 * - NEVER selects or activates an accounting policy.
 * - ZERO persistence, DB, ORM, migrations, APIs, UI, or ledger mutation.
 * - ZERO `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero
 *   floating-point arithmetic, zero `process.env`, zero network/fs/DB access,
 *   zero mutation of caller inputs.
 */

import {
  AiAuthorityLevel,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
  QUANTITY_SCALE,
} from './constants.ts';
import { validateBatchIdentifierStrict, type BatchId } from './batchInventory.ts';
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
  normalizeNeutralExactDecimalRate,
  type CostEvidenceQualitySummary,
  type NeutralExactDecimalRate,
  type NormalizedCostEvidenceSnapshot,
  type NormalizedPaisaAmount,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { LandedCostAllocationOutput } from './landedCostAllocation.ts';
import {
  COSTING_POLICY_OWNER_DECISIONS,
  CostingMethodId,
  METHOD_CONTRACT_VERSIONS,
  type UnresolvedOwnerDecision,
} from './costingPolicyArchitecture.ts';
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
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const COST_LAYER_HISTORY_SCHEMA_VERSION = 'p3.9.5.v1' as const;

export interface CostLayerNonClaims {
  readonly isPersistentCostLayerStore: false;
  readonly isDatabaseBacked: false;
  readonly isIdempotencyBacked: false;
  readonly isAccountingPolicySelected: false;
  readonly activatedCostingMethod: null;
  readonly isCostingMethodExecuted: false;
  readonly isInventoryValuation: false;
  readonly isCogsOrMarginCalculation: false;
  readonly isFinancialPosting: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isFreeGoodsValued: false;
  readonly isFxConversionPerformed: false;
  readonly isFabricatedFromCurrentStock: false;
  readonly isStockAuthority: false;
  readonly isBatchAuthority: false;
  readonly isReservationAuthority: false;
  readonly isWarehouseAuthority: false;
  readonly isTransferCustodyAuthority: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const COST_LAYER_NON_CLAIMS: CostLayerNonClaims = Object.freeze({
  isPersistentCostLayerStore: false,
  isDatabaseBacked: false,
  isIdempotencyBacked: false,
  isAccountingPolicySelected: false,
  activatedCostingMethod: null,
  isCostingMethodExecuted: false,
  isInventoryValuation: false,
  isCogsOrMarginCalculation: false,
  isFinancialPosting: false,
  isTaxDeterminationOrAdvice: false,
  isFreeGoodsValued: false,
  isFxConversionPerformed: false,
  isFabricatedFromCurrentStock: false,
  isStockAuthority: false,
  isBatchAuthority: false,
  isReservationAuthority: false,
  isWarehouseAuthority: false,
  isTransferCustodyAuthority: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Enums & Finding Codes
// ---------------------------------------------------------------------------

export enum CostLayerLifecycleStatus {
  Open = 'OPEN',
  PartiallyConsumed = 'PARTIALLY_CONSUMED',
  Exhausted = 'EXHAUSTED',
  Superseded = 'SUPERSEDED',
  Reversed = 'REVERSED',
  InvalidDisputed = 'INVALID_DISPUTED',
}

export enum CostLayerOriginKind {
  PurchaseReceipt = 'PURCHASE_RECEIPT',
  VerifiedOpeningBalance = 'VERIFIED_OPENING_BALANCE',
  SupersedingCorrection = 'SUPERSEDING_CORRECTION',
}

export enum CostLayerHistoryEventKind {
  LayerCreated = 'LAYER_CREATED',
  ConsumptionRecorded = 'CONSUMPTION_RECORDED',
  LandedCostAdjustmentLinked = 'LANDED_COST_ADJUSTMENT_LINKED',
  LayerReversed = 'LAYER_REVERSED',
  LayerCorrectedBySupersession = 'LAYER_CORRECTED_BY_SUPERSESSION',
  LayerExhausted = 'LAYER_EXHAUSTED',
  ReturnReferenceLinked = 'RETURN_REFERENCE_LINKED',
}

export type CostLayerCostComponentCategory =
  | 'source_purchase'
  | 'freight_handling'
  | 'trade_discount_rebate'
  | 'non_recoverable_tax';

export enum CostLayerFindingCode {
  MalformedInput = 'COST_LAYER_MALFORMED_INPUT',
  UnsafeObjectStructure = 'COST_LAYER_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'COST_LAYER_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'COST_LAYER_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'COST_LAYER_COLLECTION_LIMIT_EXCEEDED',
  SchemaVersionMismatch = 'COST_LAYER_SCHEMA_VERSION_MISMATCH',
  UntrustedTenantContext = 'COST_LAYER_UNTRUSTED_TENANT_CONTEXT',
  MissingTenantContext = 'COST_LAYER_MISSING_TENANT_CONTEXT',
  CrossTenantContext = 'COST_LAYER_CROSS_TENANT_CONTEXT',
  UnverifiableWarehouseAccess = 'COST_LAYER_UNVERIFIABLE_WAREHOUSE_ACCESS',
  UnauthorizedWarehouseAccess = 'COST_LAYER_UNAUTHORIZED_WAREHOUSE_ACCESS',
  InvalidIdentifier = 'COST_LAYER_INVALID_IDENTIFIER',
  InvalidBatchIdentifier = 'COST_LAYER_INVALID_BATCH_IDENTIFIER',
  DuplicateLayerIdentity = 'COST_LAYER_DUPLICATE_IDENTITY',
  InvalidOriginKind = 'COST_LAYER_INVALID_ORIGIN_KIND',
  FabricatedHistoryForbidden = 'COST_LAYER_FABRICATED_HISTORY_FORBIDDEN',
  ActivationForbidden = 'COST_LAYER_ACTIVATION_FORBIDDEN',
  InvalidPolicyReference = 'COST_LAYER_INVALID_POLICY_REFERENCE',
  MissingSourceLinkage = 'COST_LAYER_MISSING_SOURCE_LINKAGE',
  BrokenSourceLinkage = 'COST_LAYER_BROKEN_SOURCE_LINKAGE',
  CurrencyMismatch = 'COST_LAYER_CURRENCY_MISMATCH',
  UnitMismatch = 'COST_LAYER_UNIT_MISMATCH',
  InvalidQuantity = 'COST_LAYER_INVALID_QUANTITY',
  QuantityConservationFailure = 'COST_LAYER_QUANTITY_CONSERVATION_FAILURE',
  InvalidMonetaryAmount = 'COST_LAYER_INVALID_MONETARY_AMOUNT',
  OverflowDetected = 'COST_LAYER_OVERFLOW_DETECTED',
  CostReconciliationFailure = 'COST_LAYER_COST_RECONCILIATION_FAILURE',
  InvalidUnitCostRate = 'COST_LAYER_INVALID_UNIT_COST_RATE',
  InvalidTimestamp = 'COST_LAYER_INVALID_TIMESTAMP',
  StaleOrUnverifiedEvidence = 'COST_LAYER_STALE_OR_UNVERIFIED_EVIDENCE',
  InvalidLifecycleStatus = 'COST_LAYER_INVALID_LIFECYCLE_STATUS',
  DuplicateHistoryEvent = 'COST_LAYER_DUPLICATE_HISTORY_EVENT',
  OrphanHistoryEvent = 'COST_LAYER_ORPHAN_HISTORY_EVENT',
  BrokenHistoryChain = 'COST_LAYER_BROKEN_HISTORY_CHAIN',
  DuplicateEventSequence = 'COST_LAYER_DUPLICATE_EVENT_SEQUENCE',
  CrossLayerContamination = 'COST_LAYER_CROSS_LAYER_CONTAMINATION',
  InvalidReversalReference = 'COST_LAYER_INVALID_REVERSAL_REFERENCE',
  DuplicateReversalForbidden = 'COST_LAYER_DUPLICATE_REVERSAL_FORBIDDEN',
  InvalidSupersessionReference = 'COST_LAYER_INVALID_SUPERSESSION_REFERENCE',
  SupersessionCycleDetected = 'COST_LAYER_SUPERSESSION_CYCLE_DETECTED',
  HistoryQuantityReplayMismatch = 'COST_LAYER_HISTORY_QUANTITY_REPLAY_MISMATCH',
  PhysicalStockVariance = 'COST_LAYER_PHYSICAL_STOCK_VARIANCE',
  EmptySnapshot = 'COST_LAYER_EMPTY_SNAPSHOT',
}

export type CostLayerFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface CostLayerFinding {
  readonly code: CostLayerFindingCode;
  readonly severity: CostLayerFindingSeverity;
  readonly field: string;
  readonly recordId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// Core Immutable Domain Contracts (Caller-Supplied Input & Normalized Output)
// ---------------------------------------------------------------------------

export interface CostLayerPolicyReference {
  readonly policyId: string;
  readonly policyVersion: string;
  readonly methodContractId: CostingMethodId | null;
  readonly methodContractVersion: string | null;
  /** Must strictly remain `false` in P3.9.5 (reference only, never activation). */
  readonly isActivated: false;
}

export interface CostLayerComponentEntry {
  readonly componentRefId: string;
  readonly category: CostLayerCostComponentCategory;
  readonly amountPaisaInteger: string;
  readonly currency: SupportedCostCurrency;
  readonly sourceRefId: string;
}

export interface RawCostLayerInput {
  readonly layerId: string;
  readonly layerVersion: number;
  readonly originKind: CostLayerOriginKind | string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string | null;
  readonly warehouseId: string | null;
  readonly sourceSnapshotId: string | null;
  readonly sourcePurchaseLineId: string | null;
  readonly sourceInvoiceRefId: string | null;
  readonly inventoryTransactionId: string | null;
  readonly stockMovementId: string | null;
  readonly ledgerSequence: number | null;
  readonly policyReference: CostLayerPolicyReference;
  readonly currency: string;
  readonly originalQuantityScaled: string;
  readonly remainingQuantityScaled: string;
  readonly sourceExtendedCostPaisaInteger: string;
  readonly allocatedLandedCostPaisaInteger: string;
  readonly totalLayerCostBasisPaisaInteger: string;
  readonly sourceUnitCostRateRaw: string | null;
  readonly componentBreakdown?: readonly CostLayerComponentEntry[] | null;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly status: CostLayerLifecycleStatus;
  readonly supersedesLayerId: string | null;
  readonly supersededByLayerId: string | null;
  readonly reversedByEventId: string | null;
  readonly correctionReasonCode: string | null;
}

export interface NormalizedCostLayerRecord {
  readonly layerId: string;
  readonly layerVersion: number;
  readonly originKind: CostLayerOriginKind;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly warehouseId: WarehouseId | null;
  readonly sourceSnapshotId: string | null;
  readonly sourcePurchaseLineId: string | null;
  readonly sourceInvoiceRefId: string | null;
  readonly inventoryTransactionId: InventoryTransactionId | null;
  readonly stockMovementId: StockMovementId | null;
  readonly ledgerSequence: number | null;
  readonly policyReference: CostLayerPolicyReference;
  readonly currency: SupportedCostCurrency;
  readonly originalQuantity: NormalizedEvidenceQuantity;
  readonly remainingQuantity: NormalizedEvidenceQuantity;
  readonly consumedOrReducedQuantity: NormalizedEvidenceQuantity;
  readonly sourceExtendedCost: NormalizedPaisaAmount;
  readonly allocatedLandedCost: NormalizedPaisaAmount;
  readonly totalLayerCostBasis: NormalizedPaisaAmount;
  readonly sourceUnitCostRate: NeutralExactDecimalRate | null;
  readonly componentBreakdown: readonly Readonly<{
    componentRefId: string;
    category: CostLayerCostComponentCategory;
    amount: NormalizedPaisaAmount;
    sourceRefId: string;
  }>[];
  readonly effectiveAt: NormalizedTimestamp;
  readonly recordedAt: NormalizedTimestamp;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly status: CostLayerLifecycleStatus;
  readonly supersedesLayerId: string | null;
  readonly supersededByLayerId: string | null;
  readonly reversedByEventId: string | null;
  readonly correctionReasonCode: string | null;
  readonly isAuthoritativeStockBalance: false;
}

export interface RawCostLayerHistoryEvent {
  readonly eventId: string;
  readonly layerId: string;
  readonly eventSequence: number;
  readonly eventKind: CostLayerHistoryEventKind;
  readonly previousEventId: string | null;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string | null;
  readonly warehouseId: string | null;
  readonly currency: string;
  readonly quantityDeltaScaled: string;
  readonly costDeltaPaisaInteger: string;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly reversalOfEventId: string | null;
  readonly supersedingLayerId: string | null;
}

export interface NormalizedCostLayerHistoryEvent {
  readonly eventId: string;
  readonly layerId: string;
  readonly eventSequence: number;
  readonly eventKind: CostLayerHistoryEventKind;
  readonly previousEventId: string | null;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly warehouseId: WarehouseId | null;
  readonly currency: SupportedCostCurrency;
  readonly quantityDeltaScaled: string;
  readonly costDelta: NormalizedPaisaAmount;
  readonly effectiveAt: NormalizedTimestamp;
  readonly recordedAt: NormalizedTimestamp;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly reversalOfEventId: string | null;
  readonly supersedingLayerId: string | null;
}

export interface PhysicalStockComparisonInput {
  readonly comparisonId: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly batchId: string | null;
  readonly warehouseId: string | null;
  readonly physicalOnHandScaled: string;
  readonly sourceRefId: string;
  readonly asOfUtc: string;
}

export interface PhysicalVsLayerReconciliation {
  readonly comparisonId: string;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly warehouseId: WarehouseId | null;
  readonly activeLayerCount: number;
  readonly physicalStockQuantityScaled: string;
  readonly costLayerRemainingQuantityScaled: string;
  /** `costLayerRemaining - physicalStock` (exact BigInt integer string, scale=1000). */
  readonly varianceScaled: string;
  readonly reconcilesExactly: boolean;
  readonly isAuthoritativeStockBalance: false;
}

export interface CostLayerHistorySnapshotRequest {
  readonly schemaVersion: typeof COST_LAYER_HISTORY_SCHEMA_VERSION;
  readonly historySnapshotId: string;
  readonly layers: readonly RawCostLayerInput[];
  readonly historyEvents: readonly RawCostLayerHistoryEvent[];
  readonly physicalStockComparisons?: readonly PhysicalStockComparisonInput[];
  /** Optional upstream P3.9.2 snapshot for purchase-line linkage verification. */
  readonly costEvidenceSnapshot?: NormalizedCostEvidenceSnapshot | null;
  readonly costEvidenceQuality?: CostEvidenceQualitySummary | null;
  /** Optional upstream P3.9.3 landed-cost allocation for reconciliation verification. */
  readonly landedCostAllocation?: LandedCostAllocationOutput | null;
  /** Explicit ISO-8601 UTC evaluation reference time (NEVER `Date.now()`). */
  readonly referenceTime: string;
  readonly maxAgeMs?: number | null;
}

export interface CostLayerHistoryEvaluationOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface CostLayerReconciliationSummary {
  readonly layerCount: number;
  readonly activeLayerCount: number;
  readonly exhaustedLayerCount: number;
  readonly supersededLayerCount: number;
  readonly reversedLayerCount: number;
  readonly historyEventCount: number;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
  readonly totalActiveSourceCost: NormalizedPaisaAmount;
  readonly totalActiveAllocatedLandedCost: NormalizedPaisaAmount;
  readonly totalActiveLayerCostBasis: NormalizedPaisaAmount;
  readonly allLayersReconcileInternally: boolean;
  readonly allHistoryChainsValid: boolean;
  readonly inventoryValuationComputed: false;
  readonly cogsComputed: false;
}

export interface CostLayerHistorySnapshotOutput {
  readonly schemaVersion: typeof COST_LAYER_HISTORY_SCHEMA_VERSION;
  readonly evaluationRunId: string;
  readonly historySnapshotId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly currency: SupportedCostCurrency;
  readonly evaluatedAt: NormalizedTimestamp;
  readonly layers: readonly NormalizedCostLayerRecord[];
  readonly historyEvents: readonly NormalizedCostLayerHistoryEvent[];
  readonly physicalReconciliations: readonly PhysicalVsLayerReconciliation[];
  readonly reconciliation: CostLayerReconciliationSummary;
  readonly unresolvedOwnerDecisions: readonly UnresolvedOwnerDecision[];
  readonly nonClaims: CostLayerNonClaims;
}

export interface CostLayerHistoryEvaluationResult {
  readonly ok: boolean;
  readonly snapshot: CostLayerHistorySnapshotOutput | null;
  readonly findings: readonly CostLayerFinding[];
  readonly truncatedFindingCount: number;
  readonly nonClaims: CostLayerNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Canonical UTF-16 Sort, Cycle Guard)
// ---------------------------------------------------------------------------

const STRICT_INT_RE = /^-?\d+$/;
const SAFE_ID_RE = /^[A-Za-z0-9._:/-]+$/;
const SAFE_TEXT_CTRL_RE = /[\u0000-\u001F\u007F]/;

const VALID_ORIGINS = new Set<string>(Object.values(CostLayerOriginKind));
const VALID_STATUSES = new Set<string>(Object.values(CostLayerLifecycleStatus));
const VALID_EVENT_KINDS = new Set<string>(Object.values(CostLayerHistoryEventKind));
const VALID_METHODS = new Set<string>(Object.values(CostingMethodId));
const VALID_COMPONENT_CATS = new Set<string>([
  'source_purchase',
  'freight_handling',
  'trade_discount_rebate',
  'non_recoverable_tax',
]);
const FABRICATED_ORIGIN_TOKENS = new Set<string>([
  'FROM_CURRENT_STOCK_SNAPSHOT',
  'CURRENT_STOCK_SNAPSHOT',
  'FABRICATED_OPENING',
  'INFERRED_STOCK_PROJECTION',
  'STOCK_PROJECTION_INFERRED',
]);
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

function formatNormalizedQuantity(scaled: bigint): NormalizedEvidenceQuantity {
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

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== 'object' || value === null) return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) deepFreeze(value[i], seen);
  } else {
    for (const k of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[k], seen);
    }
  }
  return Object.freeze(value);
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

interface FindingCollector {
  readonly findings: CostLayerFinding[];
  readonly truncatedCount: number;
  add: (
    code: CostLayerFindingCode,
    severity: CostLayerFindingSeverity,
    field: string,
    recordId: string | null,
    explanation: string,
  ) => void;
  hasBlocking: () => boolean;
}

function createFindingCollector(): FindingCollector {
  const findings: CostLayerFinding[] = [];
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

function sortFindings(findings: readonly CostLayerFinding[]): CostLayerFinding[] {
  return [...findings].sort((a, b) => {
    const c1 = compareCanonicalStrings(a.code, b.code);
    if (c1 !== 0) return c1;
    const c2 = compareCanonicalStrings(a.field, b.field);
    if (c2 !== 0) return c2;
    return compareCanonicalStrings(a.recordId ?? '', b.recordId ?? '');
  });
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
    if (node === null || typeof node !== 'object') return true;
    visitedNodes += 1;
    if (visitedNodes > maxNodes) {
      collector.add(
        CostLayerFindingCode.StructureLimitExceeded,
        'critical',
        currentPath,
        null,
        `Input exceeded max node count (${maxNodes}).`,
      );
      return false;
    }
    if (depth > maxDepth) {
      collector.add(
        CostLayerFindingCode.StructureLimitExceeded,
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
        CostLayerFindingCode.UnsafeObjectStructure,
        'critical',
        currentPath,
        null,
        'Circular reference detected.',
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
        CostLayerFindingCode.UnsafeObjectStructure,
        'critical',
        currentPath,
        null,
        'Non-plain object / class instance detected.',
      );
      return false;
    }
    activeStack.add(obj);
    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        collector.add(
          CostLayerFindingCode.PrototypePollutionKey,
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
          CostLayerFindingCode.UnsafeObjectStructure,
          'critical',
          `${currentPath}.${key}`,
          null,
          `Accessor getter/setter "${key}" is forbidden.`,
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

function validateWarehouseAuthorization(
  warehouses: readonly WarehouseId[],
  tenantId: TenantId,
  grant: WarehouseAccessGrant | null | undefined,
  collector: FindingCollector,
): void {
  if (warehouses.length === 0) return;
  if (!grant || !isPlainObject(grant)) {
    collector.add(
      CostLayerFindingCode.UnverifiableWarehouseAccess,
      'critical',
      'options.warehouseAccessGrant',
      null,
      'MW-GAP-10: Explicit warehouseAccessGrant required whenever warehouseId is referenced.',
    );
    return;
  }
  if (grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    collector.add(
      CostLayerFindingCode.UnverifiableWarehouseAccess,
      'critical',
      'options.warehouseAccessGrant',
      null,
      `MW-GAP-10: Warehouse grant status "${String(grant.status)}" / source "${String(grant.source)}" is not authorized.`,
    );
    return;
  }
  if (grant.tenantId !== tenantId) {
    collector.add(
      CostLayerFindingCode.CrossTenantContext,
      'critical',
      'options.warehouseAccessGrant.tenantId',
      null,
      'Warehouse grant tenantId does not match verified auth_token tenantId.',
    );
    return;
  }
  const allowSet = new Set<string>(
    Array.isArray(grant.allowedWarehouseIds) ? grant.allowedWarehouseIds : [],
  );
  for (const wh of [...new Set(warehouses)].sort(compareCanonicalStrings)) {
    if (!allowSet.has(wh)) {
      collector.add(
        CostLayerFindingCode.UnauthorizedWarehouseAccess,
        'critical',
        'warehouseId',
        wh,
        `Warehouse "${wh}" is not authorized in verified allowlist (MW-GAP-10).`,
      );
    }
  }
}

function failResult(collector: FindingCollector): CostLayerHistoryEvaluationResult {
  return deepFreeze({
    ok: false,
    snapshot: null,
    findings: sortFindings(collector.findings),
    truncatedFindingCount: collector.truncatedCount,
    nonClaims: COST_LAYER_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// Public Entry Point: Pure Cost-Layer & Cost-History Evaluation
// ---------------------------------------------------------------------------

export function evaluateCostLayerHistorySnapshot(
  request: unknown,
  options: CostLayerHistoryEvaluationOptions = {},
): CostLayerHistoryEvaluationResult {
  const collector = createFindingCollector();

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

  if (!isPlainObject(request)) {
    collector.add(CostLayerFindingCode.MalformedInput, 'critical', 'request', null, 'Request must be a plain object.');
    return failResult(collector);
  }
  if (!inspectObjectGraph(request, 'request', maxNestingDepth, maxTotalNodes, collector)) {
    return failResult(collector);
  }

  const req = request as unknown as CostLayerHistorySnapshotRequest;

  if (req.schemaVersion !== COST_LAYER_HISTORY_SCHEMA_VERSION) {
    collector.add(
      CostLayerFindingCode.SchemaVersionMismatch,
      'critical',
      'request.schemaVersion',
      null,
      `Expected schemaVersion "${COST_LAYER_HISTORY_SCHEMA_VERSION}".`,
    );
    return failResult(collector);
  }
  if (!isValidIdentifier(req.historySnapshotId)) {
    collector.add(
      CostLayerFindingCode.InvalidIdentifier,
      'error',
      'request.historySnapshotId',
      null,
      'historySnapshotId must be a valid non-empty identifier.',
    );
    return failResult(collector);
  }

  // Verified auth_token TenantContext.
  const ctx = options.trustedTenantContext;
  if (!ctx || !isPlainObject(ctx)) {
    collector.add(CostLayerFindingCode.MissingTenantContext, 'critical', 'options.trustedTenantContext', null, 'Verified auth_token TenantContext is required.');
    return failResult(collector);
  }
  if (ctx.source !== 'auth_token' || !isValidIdentifier(ctx.tenantId)) {
    collector.add(CostLayerFindingCode.UntrustedTenantContext, 'critical', 'options.trustedTenantContext', null, `TenantContext source must be "auth_token", received "${String(ctx.source)}".`);
    return failResult(collector);
  }
  const trustedTenantId = ctx.tenantId as TenantId;

  // Explicit referenceTime (zero Date.now()).
  const refParsed = parseStrictIsoTimestamp(req.referenceTime, 'request.referenceTime');
  if (!refParsed.valid) {
    collector.add(CostLayerFindingCode.InvalidTimestamp, 'error', 'request.referenceTime', null, refParsed.explanation);
    return failResult(collector);
  }
  const evaluatedAt = refParsed.value;
  const maxAgeMs =
    typeof req.maxAgeMs === 'number' && Number.isSafeInteger(req.maxAgeMs) && req.maxAgeMs >= 0
      ? req.maxAgeMs
      : null;

  // Optional upstream P3.9.2 quality gate.
  if (req.costEvidenceQuality !== undefined && req.costEvidenceQuality !== null) {
    if (
      !isPlainObject(req.costEvidenceQuality) ||
      req.costEvidenceQuality.isUsableDownstream !== true ||
      UNUSABLE_QUALITY_STATUSES.has(String(req.costEvidenceQuality.status))
    ) {
      collector.add(
        CostLayerFindingCode.StaleOrUnverifiedEvidence,
        'error',
        'request.costEvidenceQuality',
        null,
        `Upstream costEvidenceQuality "${String(req.costEvidenceQuality?.status)}" is not usable.`,
      );
    }
  }

  // Optional upstream P3.9.2 purchase line lookup index.
  const purchaseLineIds = new Set<string>();
  const referencedWarehouses: WarehouseId[] = [];
  if (req.costEvidenceSnapshot !== undefined && req.costEvidenceSnapshot !== null) {
    const snap = req.costEvidenceSnapshot;
    if (!isPlainObject(snap) || snap.tenantId !== trustedTenantId || snap.tenantIdentitySource !== 'auth_token') {
      collector.add(CostLayerFindingCode.CrossTenantContext, 'critical', 'request.costEvidenceSnapshot.tenantId', null, 'Upstream costEvidenceSnapshot tenant mismatch.');
    } else {
      if (snap.warehouseId) referencedWarehouses.push(snap.warehouseId);
      if (Array.isArray(snap.purchaseLines)) {
        for (const pl of snap.purchaseLines) {
          if (isPlainObject(pl) && typeof pl.lineId === 'string') {
            purchaseLineIds.add(pl.lineId);
          }
        }
      }
    }
  }

  // Optional upstream P3.9.3 landed-cost allocation cross-check.
  if (req.landedCostAllocation !== undefined && req.landedCostAllocation !== null) {
    const lca = req.landedCostAllocation;
    if (!isPlainObject(lca) || lca.tenantId !== trustedTenantId || lca.tenantIdentitySource !== 'auth_token') {
      collector.add(CostLayerFindingCode.CrossTenantContext, 'critical', 'request.landedCostAllocation.tenantId', null, 'Upstream landedCostAllocation tenant mismatch.');
    } else if (lca.reconciliation?.reconcilesExactly !== true || lca.reconciliation?.overallReconciliationDeltaPaisa !== '0') {
      collector.add(CostLayerFindingCode.CostReconciliationFailure, 'critical', 'request.landedCostAllocation.reconciliation', null, 'Upstream P3.9.3 allocation does not reconcile exactly.');
    }
  }

  // Validate collections.
  if (!Array.isArray(req.layers) || req.layers.length === 0) {
    collector.add(CostLayerFindingCode.EmptySnapshot, 'error', 'request.layers', null, 'At least one cost layer record is required.');
    return failResult(collector);
  }
  if (req.layers.length > maxCollectionSize) {
    collector.add(CostLayerFindingCode.CollectionLimitExceeded, 'critical', 'request.layers', null, `layers exceeded max collection size (${maxCollectionSize}).`);
    return failResult(collector);
  }
  const rawEvents = req.historyEvents ?? [];
  if (!Array.isArray(rawEvents)) {
    collector.add(CostLayerFindingCode.MalformedInput, 'error', 'request.historyEvents', null, 'historyEvents must be an array.');
    return failResult(collector);
  }
  if (rawEvents.length > maxCollectionSize) {
    collector.add(CostLayerFindingCode.CollectionLimitExceeded, 'critical', 'request.historyEvents', null, `historyEvents exceeded max collection size (${maxCollectionSize}).`);
    return failResult(collector);
  }
  const rawComparisons = req.physicalStockComparisons ?? [];
  if (!Array.isArray(rawComparisons)) {
    collector.add(CostLayerFindingCode.MalformedInput, 'error', 'request.physicalStockComparisons', null, 'physicalStockComparisons must be an array.');
    return failResult(collector);
  }
  if (rawComparisons.length > maxCollectionSize) {
    collector.add(CostLayerFindingCode.CollectionLimitExceeded, 'critical', 'request.physicalStockComparisons', null, `physicalStockComparisons exceeded max collection size (${maxCollectionSize}).`);
    return failResult(collector);
  }

  // 1. Validate & normalize cost layers.
  const seenLayerIds = new Set<string>();
  const layerMap = new Map<string, NormalizedCostLayerRecord>();
  const normalizedLayers: NormalizedCostLayerRecord[] = [];

  for (let i = 0; i < req.layers.length; i++) {
    const raw = req.layers[i];
    if (!isPlainObject(raw)) {
      collector.add(CostLayerFindingCode.MalformedInput, 'error', `layers[${i}]`, null, 'Each layer must be a plain object.');
      continue;
    }
    const l = raw as unknown as RawCostLayerInput;

    if (!isValidIdentifier(l.layerId)) {
      collector.add(CostLayerFindingCode.InvalidIdentifier, 'error', `layers[${i}].layerId`, null, 'Invalid layerId.');
      continue;
    }
    if (seenLayerIds.has(l.layerId)) {
      collector.add(CostLayerFindingCode.DuplicateLayerIdentity, 'critical', `layers[${i}].layerId`, l.layerId, `Duplicate layerId "${l.layerId}".`);
      continue;
    }
    seenLayerIds.add(l.layerId);

    if (typeof l.layerVersion !== 'number' || !Number.isSafeInteger(l.layerVersion) || l.layerVersion < 1) {
      collector.add(CostLayerFindingCode.MalformedInput, 'error', `layers.${l.layerId}.layerVersion`, l.layerId, 'layerVersion must be a positive safe integer.');
      continue;
    }

    // Origin check — reject fabricated-from-current-stock layers explicitly.
    const originUpper = String(l.originKind ?? '').toUpperCase();
    if (FABRICATED_ORIGIN_TOKENS.has(originUpper)) {
      collector.add(CostLayerFindingCode.FabricatedHistoryForbidden, 'critical', `layers.${l.layerId}.originKind`, l.layerId, `Fabricated layer origin "${String(l.originKind)}" is forbidden.`);
      continue;
    }
    if (!VALID_ORIGINS.has(String(l.originKind))) {
      collector.add(CostLayerFindingCode.InvalidOriginKind, 'error', `layers.${l.layerId}.originKind`, l.layerId, `Invalid originKind "${String(l.originKind)}".`);
      continue;
    }
    const originKind = l.originKind as CostLayerOriginKind;

    // Tenant isolation.
    if (l.tenantId !== trustedTenantId) {
      collector.add(CostLayerFindingCode.CrossTenantContext, 'critical', `layers.${l.layerId}.tenantId`, l.layerId, 'Layer tenantId does not match auth_token tenantId.');
      continue;
    }

    // Product / Unit / Batch / Warehouse attribution.
    if (!isValidIdentifier(l.productId) || !isValidIdentifier(l.baseUnitId)) {
      collector.add(CostLayerFindingCode.InvalidIdentifier, 'error', `layers.${l.layerId}`, l.layerId, 'productId and baseUnitId must be valid identifiers.');
      continue;
    }
    let batchId: BatchId | null = null;
    if (l.batchId !== null && l.batchId !== undefined) {
      const bRes = validateBatchIdentifierStrict(l.batchId, `layers.${l.layerId}.batchId`);
      if (!bRes.valid) {
        collector.add(CostLayerFindingCode.InvalidBatchIdentifier, 'error', `layers.${l.layerId}.batchId`, l.layerId, bRes.message);
        continue;
      }
      batchId = bRes.value as BatchId;
    }
    let warehouseId: WarehouseId | null = null;
    if (l.warehouseId !== null && l.warehouseId !== undefined) {
      if (!isValidIdentifier(l.warehouseId)) {
        collector.add(CostLayerFindingCode.InvalidIdentifier, 'error', `layers.${l.layerId}.warehouseId`, l.layerId, 'Invalid warehouseId.');
        continue;
      }
      warehouseId = l.warehouseId as WarehouseId;
      referencedWarehouses.push(warehouseId);
    }

    // Source purchase/evidence linkage.
    if (originKind === CostLayerOriginKind.PurchaseReceipt && !isValidIdentifier(l.sourcePurchaseLineId)) {
      collector.add(CostLayerFindingCode.MissingSourceLinkage, 'error', `layers.${l.layerId}.sourcePurchaseLineId`, l.layerId, 'PURCHASE_RECEIPT layer requires sourcePurchaseLineId.');
    }
    if (
      purchaseLineIds.size > 0 &&
      l.sourcePurchaseLineId &&
      !purchaseLineIds.has(l.sourcePurchaseLineId)
    ) {
      collector.add(CostLayerFindingCode.BrokenSourceLinkage, 'error', `layers.${l.layerId}.sourcePurchaseLineId`, l.layerId, `sourcePurchaseLineId "${l.sourcePurchaseLineId}" not found in supplied costEvidenceSnapshot.`);
    }
    if (originKind === CostLayerOriginKind.SupersedingCorrection && !isValidIdentifier(l.supersedesLayerId)) {
      collector.add(CostLayerFindingCode.InvalidSupersessionReference, 'error', `layers.${l.layerId}.supersedesLayerId`, l.layerId, 'SUPERSEDING_CORRECTION layer requires supersedesLayerId.');
    }

    // Explicit method/policy reference — NEVER activates a method!
    if (!isPlainObject(l.policyReference)) {
      collector.add(CostLayerFindingCode.InvalidPolicyReference, 'error', `layers.${l.layerId}.policyReference`, l.layerId, 'policyReference must be a plain object.');
      continue;
    }
    const pr = l.policyReference;
    if (pr.isActivated !== false) {
      collector.add(CostLayerFindingCode.ActivationForbidden, 'critical', `layers.${l.layerId}.policyReference.isActivated`, l.layerId, 'policyReference.isActivated must strictly be false; P3.9.5 never activates a costing method.');
      continue;
    }
    if (!isValidIdentifier(pr.policyId) || !isValidIdentifier(pr.policyVersion)) {
      collector.add(CostLayerFindingCode.InvalidPolicyReference, 'error', `layers.${l.layerId}.policyReference`, l.layerId, 'policyId and policyVersion must be valid identifiers.');
    }
    if (pr.methodContractId !== null) {
      if (!VALID_METHODS.has(String(pr.methodContractId))) {
        collector.add(CostLayerFindingCode.InvalidPolicyReference, 'error', `layers.${l.layerId}.policyReference.methodContractId`, l.layerId, `Unknown methodContractId "${String(pr.methodContractId)}".`);
      } else if (pr.methodContractVersion !== METHOD_CONTRACT_VERSIONS[pr.methodContractId]) {
        collector.add(CostLayerFindingCode.InvalidPolicyReference, 'error', `layers.${l.layerId}.policyReference.methodContractVersion`, l.layerId, `Expected methodContractVersion "${METHOD_CONTRACT_VERSIONS[pr.methodContractId]}".`);
      }
    }

    // Currency check.
    if (l.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(CostLayerFindingCode.CurrencyMismatch, 'critical', `layers.${l.layerId}.currency`, l.layerId, `Only "${SUPPORTED_COST_CURRENCY}" is supported without FX conversion.`);
      continue;
    }

    // Quantities & conservation (original >= remaining >= 0).
    const origQty = parseStrictBigIntString(l.originalQuantityScaled);
    const remQty = parseStrictBigIntString(l.remainingQuantityScaled);
    if (origQty === null || origQty < 0n || !isWithinBounds(origQty)) {
      collector.add(CostLayerFindingCode.InvalidQuantity, 'error', `layers.${l.layerId}.originalQuantityScaled`, l.layerId, 'Invalid or out-of-bounds originalQuantityScaled.');
      continue;
    }
    if (originKind === CostLayerOriginKind.PurchaseReceipt && origQty === 0n) {
      collector.add(CostLayerFindingCode.InvalidQuantity, 'error', `layers.${l.layerId}.originalQuantityScaled`, l.layerId, 'PURCHASE_RECEIPT layer originalQuantityScaled must be strictly positive.');
      continue;
    }
    if (remQty === null || remQty < 0n || !isWithinBounds(remQty)) {
      collector.add(CostLayerFindingCode.InvalidQuantity, 'error', `layers.${l.layerId}.remainingQuantityScaled`, l.layerId, 'Invalid or out-of-bounds remainingQuantityScaled.');
      continue;
    }
    if (remQty > origQty) {
      collector.add(CostLayerFindingCode.QuantityConservationFailure, 'critical', `layers.${l.layerId}.remainingQuantityScaled`, l.layerId, `remainingQuantity (${remQty}) exceeds originalQuantity (${origQty}).`);
      continue;
    }

    // Exact monetary totals & component breakdown reconciliation.
    const srcCost = parseStrictBigIntString(l.sourceExtendedCostPaisaInteger);
    const landedCost = parseStrictBigIntString(l.allocatedLandedCostPaisaInteger);
    const totalBasis = parseStrictBigIntString(l.totalLayerCostBasisPaisaInteger);
    if (
      srcCost === null || srcCost < 0n || !isWithinBounds(srcCost) ||
      landedCost === null || !isWithinBounds(landedCost) ||
      totalBasis === null || !isWithinBounds(totalBasis)
    ) {
      collector.add(CostLayerFindingCode.OverflowDetected, 'critical', `layers.${l.layerId}.cost`, l.layerId, 'Layer monetary cost invalid or out of MAX_COST_PAISA bounds.');
      continue;
    }
    if (srcCost + landedCost !== totalBasis) {
      collector.add(
        CostLayerFindingCode.CostReconciliationFailure,
        'critical',
        `layers.${l.layerId}.totalLayerCostBasisPaisaInteger`,
        l.layerId,
        `Exact cost reconciliation failed: source(${srcCost}) + landed(${landedCost}) !== totalBasis(${totalBasis}).`,
      );
      continue;
    }

    const normBreakdown: Array<{
      componentRefId: string;
      category: CostLayerCostComponentCategory;
      amount: NormalizedPaisaAmount;
      sourceRefId: string;
    }> = [];
    if (l.componentBreakdown !== undefined && l.componentBreakdown !== null) {
      if (!Array.isArray(l.componentBreakdown)) {
        collector.add(CostLayerFindingCode.MalformedInput, 'error', `layers.${l.layerId}.componentBreakdown`, l.layerId, 'componentBreakdown must be an array.');
      } else if (l.componentBreakdown.length > maxCollectionSize) {
        collector.add(CostLayerFindingCode.CollectionLimitExceeded, 'critical', `layers.${l.layerId}.componentBreakdown`, l.layerId, 'componentBreakdown exceeded max collection size.');
      } else {
        let sumSrc = 0n;
        let sumLanded = 0n;
        let breakdownOk = true;
        for (const c of l.componentBreakdown) {
          if (!isPlainObject(c) || !isValidIdentifier(c.componentRefId) || !isValidIdentifier(c.sourceRefId) || !VALID_COMPONENT_CATS.has(String(c.category))) {
            collector.add(CostLayerFindingCode.MalformedInput, 'error', `layers.${l.layerId}.componentBreakdown`, l.layerId, 'Malformed componentBreakdown entry.');
            breakdownOk = false;
            continue;
          }
          if (c.currency !== SUPPORTED_COST_CURRENCY) {
            collector.add(CostLayerFindingCode.CurrencyMismatch, 'error', `layers.${l.layerId}.componentBreakdown`, l.layerId, 'Component breakdown currency mismatch.');
            breakdownOk = false;
            continue;
          }
          const amt = parseStrictBigIntString(c.amountPaisaInteger);
          if (amt === null || !isWithinBounds(amt)) {
            collector.add(CostLayerFindingCode.InvalidMonetaryAmount, 'error', `layers.${l.layerId}.componentBreakdown`, l.layerId, 'Invalid component amountPaisaInteger.');
            breakdownOk = false;
            continue;
          }
          if (c.category === 'source_purchase') sumSrc += amt;
          else sumLanded += amt;
          normBreakdown.push({
            componentRefId: c.componentRefId,
            category: c.category as CostLayerCostComponentCategory,
            amount: formatNormalizedPaisa(amt),
            sourceRefId: c.sourceRefId,
          });
        }
        if (breakdownOk && normBreakdown.length > 0 && (sumSrc !== srcCost || sumLanded !== landedCost)) {
          collector.add(
            CostLayerFindingCode.CostReconciliationFailure,
            'critical',
            `layers.${l.layerId}.componentBreakdown`,
            l.layerId,
            `Component breakdown mismatch: sumSrc(${sumSrc}) vs src(${srcCost}), sumLanded(${sumLanded}) vs landed(${landedCost}).`,
          );
        }
      }
    }

    // Preserved raw unit cost rate (zero rounding to paisa!).
    let normUnitCost: NeutralExactDecimalRate | null = null;
    if (l.sourceUnitCostRateRaw !== null && l.sourceUnitCostRateRaw !== undefined) {
      const rateRes = normalizeNeutralExactDecimalRate(l.sourceUnitCostRateRaw, {
        allowNegative: false,
        fieldName: `layers.${l.layerId}.sourceUnitCostRateRaw`,
      });
      if (!rateRes.valid) {
        collector.add(CostLayerFindingCode.InvalidUnitCostRate, 'error', `layers.${l.layerId}.sourceUnitCostRateRaw`, l.layerId, rateRes.explanation);
        continue;
      }
      normUnitCost = rateRes.value;
    }

    // Timestamps & freshness.
    const effParsed = parseStrictIsoTimestamp(l.effectiveAt, `layers.${l.layerId}.effectiveAt`);
    const recParsed = parseStrictIsoTimestamp(l.recordedAt, `layers.${l.layerId}.recordedAt`);
    if (!effParsed.valid || !recParsed.valid) {
      collector.add(CostLayerFindingCode.InvalidTimestamp, 'error', `layers.${l.layerId}`, l.layerId, 'Invalid effectiveAt or recordedAt timestamp.');
      continue;
    }
    if (maxAgeMs !== null && evaluatedAt.epochMs - recParsed.value.epochMs > maxAgeMs) {
      collector.add(CostLayerFindingCode.StaleOrUnverifiedEvidence, 'error', `layers.${l.layerId}.recordedAt`, l.layerId, `Layer recordedAt exceeds maxAgeMs (${maxAgeMs}).`);
    }
    if (!isValidIdentifier(l.sourceRefId)) {
      collector.add(CostLayerFindingCode.MissingSourceLinkage, 'error', `layers.${l.layerId}.sourceRefId`, l.layerId, 'Invalid sourceRefId.');
    }
    if (l.condition !== EvidenceCondition.Verified) {
      collector.add(CostLayerFindingCode.StaleOrUnverifiedEvidence, 'error', `layers.${l.layerId}.condition`, l.layerId, `Layer condition must be VERIFIED, received "${String(l.condition)}".`);
    }
    if (!VALID_STATUSES.has(String(l.status))) {
      collector.add(CostLayerFindingCode.InvalidLifecycleStatus, 'error', `layers.${l.layerId}.status`, l.layerId, `Invalid status "${String(l.status)}".`);
      continue;
    }

    // Lifecycle status vs quantity/link consistency.
    if (l.status === CostLayerLifecycleStatus.Open && (remQty !== origQty || origQty === 0n)) {
      collector.add(CostLayerFindingCode.InvalidLifecycleStatus, 'error', `layers.${l.layerId}.status`, l.layerId, 'OPEN layer must have remainingQuantity === originalQuantity > 0.');
    } else if (l.status === CostLayerLifecycleStatus.PartiallyConsumed && (remQty <= 0n || remQty >= origQty)) {
      collector.add(CostLayerFindingCode.InvalidLifecycleStatus, 'error', `layers.${l.layerId}.status`, l.layerId, 'PARTIALLY_CONSUMED layer must have 0 < remainingQuantity < originalQuantity.');
    } else if (l.status === CostLayerLifecycleStatus.Exhausted && remQty !== 0n) {
      collector.add(CostLayerFindingCode.InvalidLifecycleStatus, 'error', `layers.${l.layerId}.status`, l.layerId, 'EXHAUSTED layer must have remainingQuantity === 0.');
    } else if (l.status === CostLayerLifecycleStatus.Superseded && !isValidIdentifier(l.supersededByLayerId)) {
      collector.add(CostLayerFindingCode.InvalidSupersessionReference, 'error', `layers.${l.layerId}.supersededByLayerId`, l.layerId, 'SUPERSEDED layer requires supersededByLayerId.');
    } else if (l.status === CostLayerLifecycleStatus.Reversed && !isValidIdentifier(l.reversedByEventId)) {
      collector.add(CostLayerFindingCode.InvalidReversalReference, 'error', `layers.${l.layerId}.reversedByEventId`, l.layerId, 'REVERSED layer requires reversedByEventId.');
    }

    const record: NormalizedCostLayerRecord = {
      layerId: l.layerId,
      layerVersion: l.layerVersion,
      originKind,
      tenantId: trustedTenantId,
      productId: l.productId as ProductId,
      baseUnitId: l.baseUnitId as UnitId,
      batchId,
      warehouseId,
      sourceSnapshotId: l.sourceSnapshotId,
      sourcePurchaseLineId: l.sourcePurchaseLineId,
      sourceInvoiceRefId: l.sourceInvoiceRefId,
      inventoryTransactionId: l.inventoryTransactionId as InventoryTransactionId | null,
      stockMovementId: l.stockMovementId as StockMovementId | null,
      ledgerSequence: l.ledgerSequence,
      policyReference: {
        policyId: pr.policyId,
        policyVersion: pr.policyVersion,
        methodContractId: pr.methodContractId,
        methodContractVersion: pr.methodContractVersion,
        isActivated: false,
      },
      currency: SUPPORTED_COST_CURRENCY,
      originalQuantity: formatNormalizedQuantity(origQty),
      remainingQuantity: formatNormalizedQuantity(remQty),
      consumedOrReducedQuantity: formatNormalizedQuantity(origQty - remQty),
      sourceExtendedCost: formatNormalizedPaisa(srcCost),
      allocatedLandedCost: formatNormalizedPaisa(landedCost),
      totalLayerCostBasis: formatNormalizedPaisa(totalBasis),
      sourceUnitCostRate: normUnitCost,
      componentBreakdown: normBreakdown.sort((a, b) => compareCanonicalStrings(a.componentRefId, b.componentRefId)),
      effectiveAt: effParsed.value,
      recordedAt: recParsed.value,
      sourceRefId: l.sourceRefId,
      condition: l.condition,
      status: l.status,
      supersedesLayerId: l.supersedesLayerId,
      supersededByLayerId: l.supersededByLayerId,
      reversedByEventId: l.reversedByEventId,
      correctionReasonCode: l.correctionReasonCode,
      isAuthoritativeStockBalance: false,
    };
    layerMap.set(record.layerId, record);
    normalizedLayers.push(record);
  }

  normalizedLayers.sort((a, b) => compareCanonicalStrings(a.layerId, b.layerId));

  // 2. Validate supersession symmetry & acyclicity across layers.
  for (const layer of normalizedLayers) {
    if (layer.supersedesLayerId !== null) {
      if (layer.supersedesLayerId === layer.layerId) {
        collector.add(CostLayerFindingCode.SupersessionCycleDetected, 'critical', `layers.${layer.layerId}.supersedesLayerId`, layer.layerId, 'Layer cannot supersede itself.');
      } else {
        const target = layerMap.get(layer.supersedesLayerId);
        if (!target) {
          collector.add(CostLayerFindingCode.InvalidSupersessionReference, 'error', `layers.${layer.layerId}.supersedesLayerId`, layer.layerId, `Referenced superseded layer "${layer.supersedesLayerId}" not found.`);
        } else if (target.supersededByLayerId !== layer.layerId) {
          collector.add(CostLayerFindingCode.InvalidSupersessionReference, 'error', `layers.${layer.layerId}.supersedesLayerId`, layer.layerId, `Asymmetric supersession link: "${target.layerId}" does not point supersededByLayerId to "${layer.layerId}".`);
        } else if (target.productId !== layer.productId || target.baseUnitId !== layer.baseUnitId) {
          collector.add(CostLayerFindingCode.CrossLayerContamination, 'critical', `layers.${layer.layerId}.supersedesLayerId`, layer.layerId, 'Superseding layer productId/baseUnitId must match superseded layer.');
        }
      }
    }
    if (layer.supersededByLayerId !== null) {
      const next = layerMap.get(layer.supersededByLayerId);
      if (!next) {
        collector.add(CostLayerFindingCode.InvalidSupersessionReference, 'error', `layers.${layer.layerId}.supersededByLayerId`, layer.layerId, `Referenced superseding layer "${layer.supersededByLayerId}" not found.`);
      } else if (next.supersedesLayerId !== layer.layerId) {
        collector.add(CostLayerFindingCode.InvalidSupersessionReference, 'error', `layers.${layer.layerId}.supersededByLayerId`, layer.layerId, `Asymmetric supersession link: "${next.layerId}" does not point supersedesLayerId to "${layer.layerId}".`);
      }
    }
    // Walk supersession chain for cycles.
    const visited = new Set<string>([layer.layerId]);
    let cur = layer.supersededByLayerId;
    while (cur !== null) {
      if (visited.has(cur)) {
        collector.add(CostLayerFindingCode.SupersessionCycleDetected, 'critical', `layers.${layer.layerId}.supersededByLayerId`, layer.layerId, 'Cycle detected in layer supersession chain.');
        break;
      }
      visited.add(cur);
      cur = layerMap.get(cur)?.supersededByLayerId ?? null;
    }
  }

  // 3. Validate history events, chain continuity, cross-layer isolation & replay conservation.
  const seenEventIds = new Set<string>();
  const eventsByLayer = new Map<string, NormalizedCostLayerHistoryEvent[]>();
  const normalizedEvents: NormalizedCostLayerHistoryEvent[] = [];
  const reversedEventIds = new Set<string>();

  for (let i = 0; i < rawEvents.length; i++) {
    const raw = rawEvents[i];
    if (!isPlainObject(raw)) {
      collector.add(CostLayerFindingCode.MalformedInput, 'error', `historyEvents[${i}]`, null, 'History event must be a plain object.');
      continue;
    }
    const ev = raw as unknown as RawCostLayerHistoryEvent;
    if (!isValidIdentifier(ev.eventId)) {
      collector.add(CostLayerFindingCode.InvalidIdentifier, 'error', `historyEvents[${i}].eventId`, null, 'Invalid eventId.');
      continue;
    }
    if (seenEventIds.has(ev.eventId)) {
      collector.add(CostLayerFindingCode.DuplicateHistoryEvent, 'critical', `historyEvents[${i}].eventId`, ev.eventId, `Duplicate history eventId "${ev.eventId}".`);
      continue;
    }
    seenEventIds.add(ev.eventId);

    const targetLayer = layerMap.get(ev.layerId);
    if (!targetLayer) {
      collector.add(CostLayerFindingCode.OrphanHistoryEvent, 'error', `historyEvents.${ev.eventId}.layerId`, ev.eventId, `History event references unknown layerId "${String(ev.layerId)}".`);
      continue;
    }
    if (ev.tenantId !== trustedTenantId || ev.tenantId !== targetLayer.tenantId) {
      collector.add(CostLayerFindingCode.CrossTenantContext, 'critical', `historyEvents.${ev.eventId}.tenantId`, ev.eventId, 'History event tenant mismatch.');
      continue;
    }
    // Strict cross-layer contamination guard.
    if (
      ev.productId !== targetLayer.productId ||
      ev.baseUnitId !== targetLayer.baseUnitId ||
      ev.batchId !== targetLayer.batchId ||
      ev.warehouseId !== targetLayer.warehouseId
    ) {
      collector.add(
        CostLayerFindingCode.CrossLayerContamination,
        'critical',
        `historyEvents.${ev.eventId}`,
        ev.eventId,
        `History event attribution (product/unit/batch/warehouse) does not match target layer "${targetLayer.layerId}".`,
      );
      continue;
    }
    if (ev.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(CostLayerFindingCode.CurrencyMismatch, 'critical', `historyEvents.${ev.eventId}.currency`, ev.eventId, 'History event currency must be PKR.');
      continue;
    }
    if (!VALID_EVENT_KINDS.has(String(ev.eventKind))) {
      collector.add(CostLayerFindingCode.MalformedInput, 'error', `historyEvents.${ev.eventId}.eventKind`, ev.eventId, `Invalid eventKind "${String(ev.eventKind)}".`);
      continue;
    }
    if (typeof ev.eventSequence !== 'number' || !Number.isSafeInteger(ev.eventSequence) || ev.eventSequence < 1) {
      collector.add(CostLayerFindingCode.MalformedInput, 'error', `historyEvents.${ev.eventId}.eventSequence`, ev.eventId, 'eventSequence must be a positive safe integer.');
      continue;
    }
    const qDelta = parseStrictBigIntString(ev.quantityDeltaScaled);
    const cDelta = parseStrictBigIntString(ev.costDeltaPaisaInteger);
    if (qDelta === null || !isWithinBounds(qDelta) || cDelta === null || !isWithinBounds(cDelta)) {
      collector.add(CostLayerFindingCode.OverflowDetected, 'critical', `historyEvents.${ev.eventId}`, ev.eventId, 'History event quantityDelta or costDelta invalid/out-of-bounds.');
      continue;
    }
    const effP = parseStrictIsoTimestamp(ev.effectiveAt, `historyEvents.${ev.eventId}.effectiveAt`);
    const recP = parseStrictIsoTimestamp(ev.recordedAt, `historyEvents.${ev.eventId}.recordedAt`);
    if (!effP.valid || !recP.valid) {
      collector.add(CostLayerFindingCode.InvalidTimestamp, 'error', `historyEvents.${ev.eventId}`, ev.eventId, 'Invalid event timestamps.');
      continue;
    }
    if (ev.condition !== EvidenceCondition.Verified) {
      collector.add(CostLayerFindingCode.StaleOrUnverifiedEvidence, 'error', `historyEvents.${ev.eventId}.condition`, ev.eventId, 'History event condition must be VERIFIED.');
    }
    if (ev.eventKind === CostLayerHistoryEventKind.LayerReversed) {
      if (!isValidIdentifier(ev.reversalOfEventId)) {
        collector.add(CostLayerFindingCode.InvalidReversalReference, 'error', `historyEvents.${ev.eventId}.reversalOfEventId`, ev.eventId, 'LAYER_REVERSED event requires reversalOfEventId.');
      } else if (ev.reversalOfEventId === ev.eventId) {
        collector.add(CostLayerFindingCode.InvalidReversalReference, 'critical', `historyEvents.${ev.eventId}.reversalOfEventId`, ev.eventId, 'Event cannot reverse itself.');
      } else if (reversedEventIds.has(ev.reversalOfEventId)) {
        collector.add(CostLayerFindingCode.DuplicateReversalForbidden, 'critical', `historyEvents.${ev.eventId}.reversalOfEventId`, ev.eventId, `Event "${ev.reversalOfEventId}" is already reversed.`);
      } else {
        reversedEventIds.add(ev.reversalOfEventId);
      }
    }
    if (ev.eventKind === CostLayerHistoryEventKind.LayerCorrectedBySupersession) {
      if (!isValidIdentifier(ev.supersedingLayerId) || !layerMap.has(ev.supersedingLayerId)) {
        collector.add(CostLayerFindingCode.InvalidSupersessionReference, 'error', `historyEvents.${ev.eventId}.supersedingLayerId`, ev.eventId, 'LAYER_CORRECTED_BY_SUPERSESSION event requires an existing supersedingLayerId.');
      }
    }

    const normEv: NormalizedCostLayerHistoryEvent = {
      eventId: ev.eventId,
      layerId: targetLayer.layerId,
      eventSequence: ev.eventSequence,
      eventKind: ev.eventKind,
      previousEventId: ev.previousEventId,
      tenantId: trustedTenantId,
      productId: targetLayer.productId,
      baseUnitId: targetLayer.baseUnitId,
      batchId: targetLayer.batchId,
      warehouseId: targetLayer.warehouseId,
      currency: SUPPORTED_COST_CURRENCY,
      quantityDeltaScaled: qDelta.toString(),
      costDelta: formatNormalizedPaisa(cDelta),
      effectiveAt: effP.value,
      recordedAt: recP.value,
      sourceRefId: ev.sourceRefId,
      condition: ev.condition,
      reversalOfEventId: ev.reversalOfEventId,
      supersedingLayerId: ev.supersedingLayerId,
    };
    const bucket = eventsByLayer.get(targetLayer.layerId) ?? [];
    bucket.push(normEv);
    eventsByLayer.set(targetLayer.layerId, bucket);
    normalizedEvents.push(normEv);
  }

  // Verify per-layer causal chain, reversal target locality, and quantity replay conservation.
  let allHistoryChainsValid = true;
  for (const [layerId, evs] of eventsByLayer.entries()) {
    const layer = layerMap.get(layerId);
    if (!layer) continue;
    evs.sort((a, b) => {
      if (a.eventSequence !== b.eventSequence) return a.eventSequence - b.eventSequence;
      return compareCanonicalStrings(a.eventId, b.eventId);
    });

    const localIds = new Set(evs.map((e) => e.eventId));
    const seenSeq = new Set<number>();
    let prevId: string | null = null;
    let runningQty = 0n;
    const origQty = BigInt(layer.originalQuantity.scaledInteger);
    const declaredRem = BigInt(layer.remainingQuantity.scaledInteger);

    for (const e of evs) {
      if (seenSeq.has(e.eventSequence)) {
        collector.add(CostLayerFindingCode.DuplicateEventSequence, 'critical', `historyEvents.${e.eventId}.eventSequence`, e.eventId, `Duplicate eventSequence ${e.eventSequence} on layer "${layerId}".`);
        allHistoryChainsValid = false;
      } else {
        seenSeq.add(e.eventSequence);
      }
      if (e.previousEventId !== prevId) {
        collector.add(CostLayerFindingCode.BrokenHistoryChain, 'error', `historyEvents.${e.eventId}.previousEventId`, e.eventId, `Expected previousEventId="${prevId ?? 'null'}", received "${e.previousEventId ?? 'null'}".`);
        allHistoryChainsValid = false;
      }
      prevId = e.eventId;

      if (e.eventKind === CostLayerHistoryEventKind.LayerReversed && e.reversalOfEventId && !localIds.has(e.reversalOfEventId)) {
        collector.add(CostLayerFindingCode.InvalidReversalReference, 'error', `historyEvents.${e.eventId}.reversalOfEventId`, e.eventId, `Reversal target "${e.reversalOfEventId}" not found on layer "${layerId}".`);
        allHistoryChainsValid = false;
      }

      runningQty += BigInt(e.quantityDeltaScaled);
      if (runningQty < 0n || runningQty > origQty) {
        collector.add(CostLayerFindingCode.HistoryQuantityReplayMismatch, 'critical', `historyEvents.${e.eventId}.quantityDeltaScaled`, e.eventId, `Replayed quantity (${runningQty}) outside [0, ${origQty}] on layer "${layerId}".`);
        allHistoryChainsValid = false;
      }
    }

    if (
      layer.status !== CostLayerLifecycleStatus.Superseded &&
      layer.status !== CostLayerLifecycleStatus.Reversed &&
      runningQty !== declaredRem
    ) {
      collector.add(
        CostLayerFindingCode.HistoryQuantityReplayMismatch,
        'error',
        `layers.${layerId}.remainingQuantity`,
        layerId,
        `Replayed history quantity (${runningQty}) does not match declared remainingQuantity (${declaredRem}).`,
      );
      allHistoryChainsValid = false;
    }

    if (layer.status === CostLayerLifecycleStatus.Reversed && layer.reversedByEventId && !localIds.has(layer.reversedByEventId)) {
      collector.add(CostLayerFindingCode.InvalidReversalReference, 'error', `layers.${layerId}.reversedByEventId`, layerId, `Layer reversedByEventId "${layer.reversedByEventId}" not found in layer's history events.`);
      allHistoryChainsValid = false;
    }
  }

  normalizedEvents.sort((a, b) => {
    const c1 = compareCanonicalStrings(a.layerId, b.layerId);
    if (c1 !== 0) return c1;
    if (a.eventSequence !== b.eventSequence) return a.eventSequence - b.eventSequence;
    return compareCanonicalStrings(a.eventId, b.eventId);
  });

  // 4. Optional read-only physical stock vs cost-layer remaining quantity reconciliation.
  const physicalReconciliations: PhysicalVsLayerReconciliation[] = [];
  for (let i = 0; i < rawComparisons.length; i++) {
    const raw = rawComparisons[i];
    if (!isPlainObject(raw)) {
      collector.add(CostLayerFindingCode.MalformedInput, 'error', `physicalStockComparisons[${i}]`, null, 'Comparison must be a plain object.');
      continue;
    }
    const cmp = raw as unknown as PhysicalStockComparisonInput;
    if (cmp.tenantId !== trustedTenantId) {
      collector.add(CostLayerFindingCode.CrossTenantContext, 'critical', `physicalStockComparisons[${i}].tenantId`, cmp.comparisonId, 'Comparison tenantId mismatch.');
      continue;
    }
    let cmpWh: WarehouseId | null = null;
    if (cmp.warehouseId !== null && cmp.warehouseId !== undefined) {
      if (!isValidIdentifier(cmp.warehouseId)) {
        collector.add(CostLayerFindingCode.InvalidIdentifier, 'error', `physicalStockComparisons[${i}].warehouseId`, cmp.comparisonId, 'Invalid warehouseId.');
        continue;
      }
      cmpWh = cmp.warehouseId as WarehouseId;
      referencedWarehouses.push(cmpWh);
    }
    const physQty = parseStrictBigIntString(cmp.physicalOnHandScaled);
    if (physQty === null || physQty < 0n || !isWithinBounds(physQty)) {
      collector.add(CostLayerFindingCode.InvalidQuantity, 'error', `physicalStockComparisons[${i}].physicalOnHandScaled`, cmp.comparisonId, 'Invalid physicalOnHandScaled.');
      continue;
    }
    let layerSum = 0n;
    let activeMatches = 0;
    for (const l of normalizedLayers) {
      const isActive =
        l.status === CostLayerLifecycleStatus.Open ||
        l.status === CostLayerLifecycleStatus.PartiallyConsumed;
      if (
        isActive &&
        l.productId === cmp.productId &&
        l.baseUnitId === cmp.baseUnitId &&
        l.batchId === cmp.batchId &&
        l.warehouseId === cmpWh
      ) {
        layerSum += BigInt(l.remainingQuantity.scaledInteger);
        activeMatches += 1;
      }
    }
    const variance = layerSum - physQty;
    if (variance !== 0n) {
      collector.add(
        CostLayerFindingCode.PhysicalStockVariance,
        'warning',
        `physicalStockComparisons.${cmp.comparisonId}`,
        cmp.comparisonId,
        `Active cost-layer remaining quantity (${layerSum}) differs from physical stock (${physQty}) by ${variance} scaled units.`,
      );
    }
    physicalReconciliations.push({
      comparisonId: cmp.comparisonId,
      productId: cmp.productId as ProductId,
      baseUnitId: cmp.baseUnitId as UnitId,
      batchId: cmp.batchId as BatchId | null,
      warehouseId: cmpWh,
      activeLayerCount: activeMatches,
      physicalStockQuantityScaled: physQty.toString(),
      costLayerRemainingQuantityScaled: layerSum.toString(),
      varianceScaled: variance.toString(),
      reconcilesExactly: variance === 0n,
      isAuthoritativeStockBalance: false,
    });
  }
  physicalReconciliations.sort((a, b) => compareCanonicalStrings(a.comparisonId, b.comparisonId));

  // 5. MW-GAP-10 warehouse authorization check across all referenced warehouses.
  validateWarehouseAuthorization(
    referencedWarehouses,
    trustedTenantId,
    options.warehouseAccessGrant,
    collector,
  );

  if (collector.hasBlocking()) {
    return failResult(collector);
  }

  // 6. Compute aggregate active-layer cost component totals (exact BigInt; zero valuation/COGS).
  let activeCount = 0;
  let exhaustedCount = 0;
  let supersededCount = 0;
  let reversedCount = 0;
  let totalSrc = 0n;
  let totalLanded = 0n;
  let totalBasis = 0n;

  for (const l of normalizedLayers) {
    if (l.status === CostLayerLifecycleStatus.Open || l.status === CostLayerLifecycleStatus.PartiallyConsumed) {
      activeCount += 1;
      totalSrc += BigInt(l.sourceExtendedCost.paisaInteger);
      totalLanded += BigInt(l.allocatedLandedCost.paisaInteger);
      totalBasis += BigInt(l.totalLayerCostBasis.paisaInteger);
    } else if (l.status === CostLayerLifecycleStatus.Exhausted) {
      exhaustedCount += 1;
    } else if (l.status === CostLayerLifecycleStatus.Superseded) {
      supersededCount += 1;
    } else if (l.status === CostLayerLifecycleStatus.Reversed) {
      reversedCount += 1;
    }
  }

  if (!isWithinBounds(totalSrc) || !isWithinBounds(totalLanded) || !isWithinBounds(totalBasis)) {
    collector.add(CostLayerFindingCode.OverflowDetected, 'critical', 'reconciliation', null, 'Aggregate active-layer cost totals exceeded MAX_COST_PAISA.');
    return failResult(collector);
  }

  const seed = [
    COST_LAYER_HISTORY_SCHEMA_VERSION,
    trustedTenantId,
    req.historySnapshotId,
    evaluatedAt.utc,
    normalizedLayers.map((l) => `${l.layerId}:v${l.layerVersion}`).join(','),
    normalizedEvents.map((e) => `${e.eventId}@${e.eventSequence}`).join(','),
  ].join('|');
  const evaluationRunId = `clh-${fnv1aHex(seed)}${fnv1aHex(seed.split('').reverse().join(''))}`;

  const output: CostLayerHistorySnapshotOutput = {
    schemaVersion: COST_LAYER_HISTORY_SCHEMA_VERSION,
    evaluationRunId,
    historySnapshotId: req.historySnapshotId,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    currency: SUPPORTED_COST_CURRENCY,
    evaluatedAt,
    layers: normalizedLayers,
    historyEvents: normalizedEvents,
    physicalReconciliations,
    reconciliation: {
      layerCount: normalizedLayers.length,
      activeLayerCount: activeCount,
      exhaustedLayerCount: exhaustedCount,
      supersededLayerCount: supersededCount,
      reversedLayerCount: reversedCount,
      historyEventCount: normalizedEvents.length,
      currency: SUPPORTED_COST_CURRENCY,
      quantityScale: QUANTITY_SCALE,
      totalActiveSourceCost: formatNormalizedPaisa(totalSrc),
      totalActiveAllocatedLandedCost: formatNormalizedPaisa(totalLanded),
      totalActiveLayerCostBasis: formatNormalizedPaisa(totalBasis),
      allLayersReconcileInternally: true,
      allHistoryChainsValid,
      inventoryValuationComputed: false,
      cogsComputed: false,
    },
    unresolvedOwnerDecisions: COSTING_POLICY_OWNER_DECISIONS,
    nonClaims: COST_LAYER_NON_CLAIMS,
  };

  return deepFreeze({
    ok: true,
    snapshot: output,
    findings: sortFindings(collector.findings),
    truncatedFindingCount: collector.truncatedCount,
    nonClaims: COST_LAYER_NON_CLAIMS,
  });
}

/** Strict JSON-safe serialization helper (all BigInt values are exact decimal strings). */
export function serializeCostLayerHistoryForJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}
