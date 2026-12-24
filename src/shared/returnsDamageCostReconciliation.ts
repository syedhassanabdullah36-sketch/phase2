/**
 * P3.9.10 — Pure, Deterministic, Non-Persistent Returns, Damage & Cost
 * Reconciliation Engine.
 *
 * STRICT SCOPE & BOUNDARIES:
 * - Reconciles verified caller-supplied sales-return, damage, expiry, and
 *   unsellable-stock evidence against original sale/cost provenance and P3.9.8
 *   valuation snapshots (plus optional P3.9.9 COGS/margin cross-check).
 * - Preserves original cost identity, costing-method provenance, batch,
 *   warehouse, and tenant attribution without modifying any upstream authority.
 * - Uses exact BigInt arithmetic exclusively (zero floating-point math).
 * - Separates resalable, quarantined, damaged, and unverified return quantities.
 * - Separates confirmed damage/expiry cost exposure from unverified or unvalued
 *   exposure; NEVER invents missing return costs or loss values.
 * - Prevents double-counting across returns, damage/expiry events, and already-
 *   reflected P3.9.8 valuation snapshot adjustments.
 * - Reports reconciliation discrepancies explicitly; NEVER forces totals to
 *   balance.
 * - ZERO persistence, DB, ORM, schema, migrations, APIs, UI, background jobs,
 *   stock posting, inventory mutation, quarantine mutation, write-offs,
 *   journal entries, financial posting, or permanent policy activation.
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
  COGS_GROSS_MARGIN_SCHEMA_VERSION,
  type CogsGrossMarginOutput,
} from './cogsGrossMarginEngine.ts';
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
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
  type NormalizedEvidenceQuantity,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  INVENTORY_VALUATION_SCHEMA_VERSION,
  ValuationLineStatus,
  type InventoryValuationOutput,
} from './inventoryValuationEngine.ts';
import {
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

export const RETURNS_DAMAGE_RECONCILIATION_SCHEMA_VERSION = 'p3.9.10.v1' as const;

const MAX_QUANTITY_SCALED = MAX_COST_PAISA;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
const SAFE_POOL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@|-]{0,255}$/;
const STRICT_NON_NEG_INT_PATTERN = /^\d+$/;

export interface ReturnsDamageReconciliationNonClaims {
  readonly schemaVersion: typeof RETURNS_DAMAGE_RECONCILIATION_SCHEMA_VERSION;
  readonly isProductionActivated: false;
  readonly isPermanentPolicySelected: false;
  readonly isPersisted: false;
  readonly isStockPosting: false;
  readonly isInventoryMutation: false;
  readonly isQuarantineMutation: false;
  readonly isWriteOffExecuted: false;
  readonly isFinancialPosting: false;
  readonly isJournalEntryGenerated: false;
  readonly isReturnCostInvented: false;
  readonly isLossValueInvented: false;
  readonly isTotalsForcedToBalance: false;
  readonly isBatchAuthority: false;
  readonly isWarehouseAuthority: false;
  readonly isLedgerAuthority: false;
  readonly isReservationAuthority: false;
  readonly isCustodyAuthority: false;
  readonly isValuationAuthority: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const RETURNS_DAMAGE_RECONCILIATION_NON_CLAIMS: ReturnsDamageReconciliationNonClaims =
  Object.freeze({
    schemaVersion: RETURNS_DAMAGE_RECONCILIATION_SCHEMA_VERSION,
    isProductionActivated: false,
    isPermanentPolicySelected: false,
    isPersisted: false,
    isStockPosting: false,
    isInventoryMutation: false,
    isQuarantineMutation: false,
    isWriteOffExecuted: false,
    isFinancialPosting: false,
    isJournalEntryGenerated: false,
    isReturnCostInvented: false,
    isLossValueInvented: false,
    isTotalsForcedToBalance: false,
    isBatchAuthority: false,
    isWarehouseAuthority: false,
    isLedgerAuthority: false,
    isReservationAuthority: false,
    isCustodyAuthority: false,
    isValuationAuthority: false,
    warehousePostingEnabled: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

// ---------------------------------------------------------------------------
// Enums & Finding Codes
// ---------------------------------------------------------------------------

export type OriginalCostSourceKind = 'ORIGINAL_SALE_LINE' | 'VALUATION_POOL_LOT';

export type DamageExpiryEventKind = 'DAMAGE' | 'EXPIRY' | 'UNSELLABLE';

export enum ReconciliationStatus {
  Reconciled = 'RECONCILED',
  Partial = 'PARTIAL',
  Discrepant = 'DISCREPANT',
  Unavailable = 'UNAVAILABLE',
}

export type DiscrepancyReason =
  | 'MISSING_ORIGINAL_COST'
  | 'MISSING_RETURN_COST'
  | 'MISSING_DAMAGE_COST'
  | 'UNMATCHED_RETURN'
  | 'UNMATCHED_DAMAGE'
  | 'UNVERIFIED_RETURN_DISPOSITION'
  | 'STALE_EVIDENCE'
  | 'UNVERIFIED_EVIDENCE'
  | 'CONFLICTING_EVIDENCE'
  | 'UNCONFIRMED_LOSS_EVIDENCE'
  | 'UNVALUED_INVENTORY_POOL'
  | 'PARTIALLY_VALUED_INVENTORY_POOL'
  | 'COST_EXCEEDS_ORIGINAL_BASIS'
  | 'QUANTITY_MISMATCH'
  | 'METHOD_POOLED_NOT_BATCH_SPECIFIC'
  | 'ROLLUP_INCOMPLETE';

export type ReconciliationFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export enum ReconciliationFindingCode {
  MalformedInput = 'RECON_MALFORMED_INPUT',
  UnsafeObjectStructure = 'RECON_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'RECON_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'RECON_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'RECON_COLLECTION_LIMIT_EXCEEDED',
  ActivationForbidden = 'RECON_ACTIVATION_FORBIDDEN',
  InvalidPolicy = 'RECON_INVALID_POLICY',
  SchemaVersionMismatch = 'RECON_SCHEMA_VERSION_MISMATCH',
  MethodContractVersionMismatch = 'RECON_METHOD_CONTRACT_VERSION_MISMATCH',
  UnsupportedMethod = 'RECON_UNSUPPORTED_METHOD',
  PolicySnapshotMismatch = 'RECON_POLICY_SNAPSHOT_MISMATCH',
  ConflictingSnapshot = 'RECON_CONFLICTING_SNAPSHOT',
  MissingTenantContext = 'RECON_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'RECON_UNTRUSTED_TENANT_CONTEXT',
  CrossTenantContext = 'RECON_CROSS_TENANT_CONTEXT',
  UnverifiableWarehouseAccess = 'RECON_UNVERIFIABLE_WAREHOUSE_ACCESS',
  UnauthorizedWarehouseAccess = 'RECON_UNAUTHORIZED_WAREHOUSE_ACCESS',
  InvalidTimestamp = 'RECON_INVALID_TIMESTAMP',
  InvalidIdentifier = 'RECON_INVALID_IDENTIFIER',
  DuplicateIdentifier = 'RECON_DUPLICATE_IDENTIFIER',
  DoubleCountingPrevented = 'RECON_DOUBLE_COUNTING_PREVENTED',
  CurrencyMismatch = 'RECON_CURRENCY_MISMATCH',
  UnitMismatch = 'RECON_UNIT_MISMATCH',
  InvalidQuantity = 'RECON_INVALID_QUANTITY',
  InvalidMonetaryAmount = 'RECON_INVALID_MONETARY_AMOUNT',
  OverflowDetected = 'RECON_OVERFLOW_DETECTED',
  MissingBatchIdentity = 'RECON_MISSING_BATCH_IDENTITY',
  AttributionMismatch = 'RECON_ATTRIBUTION_MISMATCH',
  UnmatchedReturn = 'RECON_UNMATCHED_RETURN',
  UnmatchedDamage = 'RECON_UNMATCHED_DAMAGE',
  ExcessiveReturnQuantity = 'RECON_EXCESSIVE_RETURN_QUANTITY',
  ExcessiveClaimQuantity = 'RECON_EXCESSIVE_CLAIM_QUANTITY',
  DispositionSumMismatch = 'RECON_DISPOSITION_SUM_MISMATCH',
  MissingOriginalCost = 'RECON_MISSING_ORIGINAL_COST',
  MissingReturnCost = 'RECON_MISSING_RETURN_COST',
  MissingDamageCost = 'RECON_MISSING_DAMAGE_COST',
  CostExceedsOriginalBasis = 'RECON_COST_EXCEEDS_ORIGINAL_BASIS',
  StaleEvidence = 'RECON_STALE_EVIDENCE',
  UnverifiedEvidence = 'RECON_UNVERIFIED_EVIDENCE',
  ConflictingEvidence = 'RECON_CONFLICTING_EVIDENCE',
  UnconfirmedLossEvidence = 'RECON_UNCONFIRMED_LOSS_EVIDENCE',
  UnvaluedInventorySource = 'RECON_UNVALUED_INVENTORY_SOURCE',
  EmptySnapshot = 'RECON_EMPTY_SNAPSHOT',
  AlreadyReflectedInSnapshot = 'RECON_ALREADY_REFLECTED_IN_SNAPSHOT',
}

export interface ReconciliationFinding {
  readonly code: ReconciliationFindingCode;
  readonly severity: ReconciliationFindingSeverity;
  readonly field: string;
  readonly recordId: string | null;
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// Input Contracts (Caller-Supplied Immutable Evidence Only)
// ---------------------------------------------------------------------------

export interface ReconciliationPolicyEnvelope {
  readonly policyId: string;
  readonly policyVersion: string;
  readonly currency: SupportedCostCurrency;
  readonly baseUnitId: string;
  readonly method: CostingMethodId;
  readonly methodContractVersion: string;
  readonly costPoolGranularity: CostPoolGranularity;
  readonly tenantId?: string | null;
  /** Must strictly remain `false` in P3.9.10. */
  readonly isActivated: false;
}

export interface RawOriginalCostBasisRecord {
  readonly recordId: string;
  readonly sourceKind: OriginalCostSourceKind | string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly valuationSnapshotId: string;
  readonly valuationSchemaVersion: string;
  readonly poolKey: string;
  readonly method: CostingMethodId | string;
  readonly methodContractVersion: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly originalQuantityScaled: string;
  /** `null` = missing cost basis (NEVER treated as zero). */
  readonly originalCostPaisaInteger: string | null;
  readonly currency: string;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly isConflictingEvidence?: boolean;
}

export interface RawSalesReturnReconciliationEvent {
  readonly returnEventId: string;
  readonly originalRecordId: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly totalReturnedQuantityScaled: string;
  readonly resalableQuantityScaled: string;
  readonly quarantinedQuantityScaled: string;
  readonly damagedQuantityScaled: string;
  readonly unverifiedQuantityScaled: string;
  /** `null` = missing return cost provenance (NEVER invented). */
  readonly originalCostAttributedPaisaInteger: string | null;
  /** Optional link to prevent double-counting with a damage event. */
  readonly linkedDamageEventId?: string | null;
  readonly currency: string;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly isConflictingEvidence?: boolean;
}

export interface RawDamageExpiryEvent {
  readonly damageEventId: string;
  readonly eventKind: DamageExpiryEventKind | string;
  readonly originalRecordId: string;
  readonly tenantId: string;
  readonly productId: string;
  readonly baseUnitId: string;
  readonly warehouseId: string | null;
  readonly batchId: string | null;
  readonly valuationSnapshotId: string;
  readonly poolKey: string;
  readonly affectedQuantityScaled: string;
  /** `null` = unvalued damage/expiry exposure (NEVER coerced to zero). */
  readonly attributedCostPaisaInteger: string | null;
  readonly isAlreadyReflectedInValuationSnapshot: boolean;
  readonly isConfirmedLoss: boolean;
  readonly currency: string;
  readonly effectiveAt: string;
  readonly recordedAt: string;
  readonly sourceRefId: string;
  readonly condition: EvidenceCondition;
  readonly isConflictingEvidence?: boolean;
}

export interface ReturnsDamageReconciliationRequest {
  readonly runId: string;
  readonly policyEnvelope: ReconciliationPolicyEnvelope;
  readonly originalRecords: readonly RawOriginalCostBasisRecord[];
  readonly returnEvents: readonly RawSalesReturnReconciliationEvent[];
  readonly damageExpiryEvents: readonly RawDamageExpiryEvent[];
  /** Optional read-only upstream cross-checks (never mutated). */
  readonly valuationOutput?: InventoryValuationOutput | null;
  readonly cogsReport?: CogsGrossMarginOutput | null;
}

export interface ReturnsDamageReconciliationOptions {
  readonly tenantContext: TenantContext;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly referenceTime: string;
  readonly maxAgeMs: number;
}

// ---------------------------------------------------------------------------
// Output Contracts (Immutable, JSON-Safe, Exact BigInt)
// ---------------------------------------------------------------------------

export interface RecordReconciliationResult {
  readonly recordId: string;
  readonly sourceKind: OriginalCostSourceKind;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly warehouseId: WarehouseId | null;
  readonly batchId: BatchId | null;
  readonly poolKey: string;
  readonly valuationSnapshotId: string;
  readonly status: ReconciliationStatus;
  readonly originalQuantity: NormalizedEvidenceQuantity;
  readonly totalReturnedQuantity: NormalizedEvidenceQuantity;
  readonly resalableReturnedQuantity: NormalizedEvidenceQuantity;
  readonly quarantinedReturnedQuantity: NormalizedEvidenceQuantity;
  readonly damagedReturnedQuantity: NormalizedEvidenceQuantity;
  readonly unverifiedReturnedQuantity: NormalizedEvidenceQuantity;
  readonly netDamageExpiryQuantity: NormalizedEvidenceQuantity;
  readonly alreadyReflectedDamageQuantity: NormalizedEvidenceQuantity;
  readonly remainingAttributedQuantity: NormalizedEvidenceQuantity | null;
  readonly originalCost: NormalizedPaisaAmount | null;
  readonly returnedCostAttributed: NormalizedPaisaAmount | null;
  readonly confirmedDamageCostExposure: NormalizedPaisaAmount;
  readonly unvaluedDamageQuantity: NormalizedEvidenceQuantity;
  readonly alreadyReflectedDamageCost: NormalizedPaisaAmount;
  readonly remainingAttributableCost: NormalizedPaisaAmount | null;
  readonly costDiscrepancyDelta: NormalizedPaisaAmount | null;
  readonly matchedReturnCount: number;
  readonly matchedDamageCount: number;
  readonly linkedDamageDeduplicatedCount: number;
  readonly discrepancyReasons: readonly DiscrepancyReason[];
}

export interface ReconciliationRollup {
  readonly key: string;
  readonly label: string;
  readonly attributionBasis:
    | 'DIRECT_VERIFIED_ATTRIBUTION'
    | 'BATCH_SPECIFIC_COST_POOL'
    | 'METHOD_POOLED_NOT_BATCH_SPECIFIC';
  readonly recordCount: number;
  readonly reconciledRecordCount: number;
  readonly attributionComplete: boolean;
  readonly status: ReconciliationStatus;
  readonly originalQuantity: NormalizedEvidenceQuantity;
  readonly returnedQuantity: NormalizedEvidenceQuantity;
  readonly netDamageExpiryQuantity: NormalizedEvidenceQuantity;
  readonly unvaluedDamageQuantity: NormalizedEvidenceQuantity;
  readonly originalCost: NormalizedPaisaAmount | null;
  readonly returnedCostAttributed: NormalizedPaisaAmount | null;
  readonly confirmedDamageCostExposure: NormalizedPaisaAmount;
  readonly remainingAttributableCost: NormalizedPaisaAmount | null;
  readonly discrepancyReasons: readonly DiscrepancyReason[];
}

export interface ReturnsDamageReconciliationSummary {
  readonly method: CostingMethodId;
  readonly methodContractVersion: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly granularity: CostPoolGranularity;
  readonly currency: SupportedCostCurrency;
  readonly quantityScale: typeof QUANTITY_SCALE;
  readonly overallStatus: ReconciliationStatus;
  readonly originalRecordCount: number;
  readonly matchedReturnCount: number;
  readonly unmatchedReturnCount: number;
  readonly matchedDamageCount: number;
  readonly unmatchedDamageCount: number;
  readonly deduplicatedLinkedDamageCount: number;
  readonly alreadyReflectedDamageEventCount: number;
  readonly reconciledRecordCount: number;
  readonly partialOrDiscrepantRecordCount: number;
  readonly totalOriginalQuantity: NormalizedEvidenceQuantity;
  readonly totalReturnedQuantity: NormalizedEvidenceQuantity;
  readonly totalResalableReturnedQuantity: NormalizedEvidenceQuantity;
  readonly totalQuarantinedReturnedQuantity: NormalizedEvidenceQuantity;
  readonly totalDamagedReturnedQuantity: NormalizedEvidenceQuantity;
  readonly totalUnverifiedReturnedQuantity: NormalizedEvidenceQuantity;
  readonly totalNetDamageExpiryQuantity: NormalizedEvidenceQuantity;
  readonly totalUnvaluedDamageQuantity: NormalizedEvidenceQuantity;
  readonly totalOriginalCost: NormalizedPaisaAmount | null;
  readonly totalReturnedCostAttributed: NormalizedPaisaAmount | null;
  readonly totalConfirmedDamageCostExposure: NormalizedPaisaAmount;
  readonly totalAlreadyReflectedDamageCost: NormalizedPaisaAmount;
  readonly totalRemainingAttributableCost: NormalizedPaisaAmount | null;
  readonly valuationSnapshotVerified: boolean;
  readonly cogsReportVerified: boolean;
  readonly totalsForcedToBalance: false;
  readonly returnOrLossCostInvented: false;
}

export interface ReturnsDamageReconciliationOutput {
  readonly schemaVersion: typeof RETURNS_DAMAGE_RECONCILIATION_SCHEMA_VERSION;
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
  readonly recordResults: readonly RecordReconciliationResult[];
  readonly productRollups: readonly ReconciliationRollup[];
  readonly warehouseRollups: readonly ReconciliationRollup[];
  readonly batchRollups: readonly ReconciliationRollup[];
  readonly summary: ReturnsDamageReconciliationSummary;
  readonly nonClaims: ReturnsDamageReconciliationNonClaims;
}

export interface ReturnsDamageReconciliationResult {
  readonly ok: boolean;
  readonly reconciliation: ReturnsDamageReconciliationOutput | null;
  readonly findings: readonly ReconciliationFinding[];
  readonly truncatedFindingCount: number;
  readonly nonClaims: ReturnsDamageReconciliationNonClaims;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Canonical UTF-16, Hardened Objects)
// ---------------------------------------------------------------------------

function compareUtf16(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function absBigInt(v: bigint): bigint {
  return v < 0n ? -v : v;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

class FindingCollector {
  private readonly items: ReconciliationFinding[] = [];
  private truncated = 0;

  add(
    code: ReconciliationFindingCode,
    severity: ReconciliationFindingSeverity,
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

  toResult(): { findings: readonly ReconciliationFinding[]; truncatedFindingCount: number } {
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

function failResult(collector: FindingCollector): ReturnsDamageReconciliationResult {
  const { findings, truncatedFindingCount } = collector.toResult();
  return deepFreeze({
    ok: false,
    reconciliation: null,
    findings,
    truncatedFindingCount,
    nonClaims: RETURNS_DAMAGE_RECONCILIATION_NON_CLAIMS,
  });
}

/**
 * Active-ancestor cycle detector: rejects true cycles while permitting shared
 * immutable frozen DAG references in P3.9.8/P3.9.9 outputs.
 */
function inspectObjectGraph(root: unknown, collector: FindingCollector): boolean {
  const active = new WeakSet<object>();
  let nodeCount = 0;
  const visit = (value: unknown, depth: number, path: string): boolean => {
    nodeCount += 1;
    if (nodeCount > MAX_COST_EVIDENCE_TOTAL_NODES) {
      collector.add(ReconciliationFindingCode.StructureLimitExceeded, 'critical', path, null, `Node budget ${MAX_COST_EVIDENCE_TOTAL_NODES} exceeded.`);
      return false;
    }
    if (depth > MAX_COST_EVIDENCE_NESTING_DEPTH) {
      collector.add(ReconciliationFindingCode.StructureLimitExceeded, 'critical', path, null, `Depth limit ${MAX_COST_EVIDENCE_NESTING_DEPTH} exceeded.`);
      return false;
    }
    if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint') {
      return true;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        collector.add(ReconciliationFindingCode.MalformedInput, 'critical', path, null, 'Non-finite number is forbidden.');
        return false;
      }
      return true;
    }
    if (typeof value !== 'object') {
      collector.add(ReconciliationFindingCode.UnsafeObjectStructure, 'critical', path, null, `Unsupported value type "${typeof value}".`);
      return false;
    }
    if (active.has(value)) {
      collector.add(ReconciliationFindingCode.UnsafeObjectStructure, 'critical', path, null, 'Circular reference detected.');
      return false;
    }
    active.add(value);
    try {
      if (Array.isArray(value)) {
        if (value.length > MAX_COST_EVIDENCE_COLLECTION_SIZE) {
          collector.add(ReconciliationFindingCode.CollectionLimitExceeded, 'critical', path, null, `Array length exceeds ${MAX_COST_EVIDENCE_COLLECTION_SIZE}.`);
          return false;
        }
        for (let i = 0; i < value.length; i++) {
          const desc = Object.getOwnPropertyDescriptor(value, String(i));
          if (desc && (desc.get || desc.set)) {
            collector.add(ReconciliationFindingCode.UnsafeObjectStructure, 'critical', `${path}[${i}]`, null, 'Accessor property forbidden.');
            return false;
          }
          if (!visit(value[i], depth + 1, `${path}[${i}]`)) return false;
        }
        return true;
      }
      if (!isPlainObject(value)) {
        collector.add(ReconciliationFindingCode.UnsafeObjectStructure, 'critical', path, null, 'Non-plain object/class instance forbidden.');
        return false;
      }
      for (const key of Object.getOwnPropertyNames(value)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          collector.add(ReconciliationFindingCode.PrototypePollutionKey, 'critical', `${path}.${key}`, null, `Prototype-pollution key "${key}" forbidden.`);
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (desc && (desc.get || desc.set)) {
          collector.add(ReconciliationFindingCode.UnsafeObjectStructure, 'critical', `${path}.${key}`, null, 'Accessor property forbidden.');
          return false;
        }
        if (!visit(value[key], depth + 1, `${path}.${key}`)) return false;
      }
      return true;
    } finally {
      active.delete(value);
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
    collector.add(ReconciliationFindingCode.InvalidIdentifier, 'critical', field, recordId, `Invalid identifier for ${field}.`);
    return null;
  }
  return raw;
}

function validatePoolKey(
  raw: unknown,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): string | null {
  if (typeof raw !== 'string' || raw.trim() !== raw || raw.length === 0 || raw.length > MAX_COST_TEXT_FIELD_LENGTH || !SAFE_POOL_KEY_PATTERN.test(raw)) {
    collector.add(ReconciliationFindingCode.InvalidIdentifier, 'critical', field, recordId, `Invalid poolKey for ${field}.`);
    return null;
  }
  return raw;
}

function parseNonNegQuantity(
  raw: unknown,
  allowZero: boolean,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): bigint | null {
  if (typeof raw !== 'string' || !STRICT_NON_NEG_INT_PATTERN.test(raw)) {
    collector.add(ReconciliationFindingCode.InvalidQuantity, 'critical', field, recordId, 'Expected non-negative integer scaled quantity string.');
    return null;
  }
  const v = BigInt(raw);
  if (!allowZero && v === 0n) {
    collector.add(ReconciliationFindingCode.InvalidQuantity, 'critical', field, recordId, 'Quantity must be strictly positive.');
    return null;
  }
  if (v > MAX_QUANTITY_SCALED) {
    collector.add(ReconciliationFindingCode.OverflowDetected, 'critical', field, recordId, 'Quantity exceeds safe bound.');
    return null;
  }
  return v;
}

function parseNonNegPaisa(
  raw: unknown,
  field: string,
  recordId: string | null,
  collector: FindingCollector,
): bigint | null {
  if (typeof raw !== 'string' || !STRICT_NON_NEG_INT_PATTERN.test(raw)) {
    collector.add(ReconciliationFindingCode.InvalidMonetaryAmount, 'critical', field, recordId, 'Expected non-negative integer paisa string.');
    return null;
  }
  const v = BigInt(raw);
  if (v > MAX_COST_PAISA) {
    collector.add(ReconciliationFindingCode.OverflowDetected, 'critical', field, recordId, 'Monetary amount exceeds safe bound.');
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
    collector.add(ReconciliationFindingCode.UnverifiableWarehouseAccess, 'critical', field, recordId, `Missing WarehouseAccessGrant for warehouse "${warehouseId}".`);
    return false;
  }
  if (grant.tenantId !== tenantId) {
    collector.add(ReconciliationFindingCode.CrossTenantContext, 'critical', field, recordId, 'WarehouseAccessGrant tenantId mismatch.');
    return false;
  }
  if (grant.status !== 'explicit_allowlist') {
    collector.add(ReconciliationFindingCode.UnverifiableWarehouseAccess, 'critical', field, recordId, `WarehouseAccessGrant status "${grant.status}" denies access.`);
    return false;
  }
  if (!grant.allowedWarehouseIds.includes(warehouseId)) {
    collector.add(ReconciliationFindingCode.UnauthorizedWarehouseAccess, 'critical', field, recordId, `Warehouse "${warehouseId}" not in allowlist.`);
    return false;
  }
  return true;
}

function addReason(list: DiscrepancyReason[], reason: DiscrepancyReason): void {
  if (!list.includes(reason)) list.push(reason);
}

const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set(['ORIGINAL_SALE_LINE', 'VALUATION_POOL_LOT']);
const VALID_DAMAGE_KINDS: ReadonlySet<string> = new Set(['DAMAGE', 'EXPIRY', 'UNSELLABLE']);
const VALID_CONDITIONS: ReadonlySet<string> = new Set(Object.values(EvidenceCondition));

// ---------------------------------------------------------------------------
// Main Evaluation Entry Point
// ---------------------------------------------------------------------------

export function evaluateReturnsDamageReconciliation(
  request: ReturnsDamageReconciliationRequest,
  options: ReturnsDamageReconciliationOptions,
): ReturnsDamageReconciliationResult {
  const collector = new FindingCollector();

  if (!isPlainObject(request) || !isPlainObject(options)) {
    collector.add(ReconciliationFindingCode.MalformedInput, 'critical', '$', null, 'Request and options must be plain objects.');
    return failResult(collector);
  }
  if (!inspectObjectGraph(request, collector) || !inspectObjectGraph(options, collector)) {
    return failResult(collector);
  }

  // 1. TenantContext verification (auth_token + strict_row_scoped)
  const tc = options.tenantContext;
  if (!isPlainObject(tc)) {
    collector.add(ReconciliationFindingCode.MissingTenantContext, 'critical', 'options.tenantContext', null, 'Verified TenantContext is required.');
    return failResult(collector);
  }
  if (tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped') {
    collector.add(ReconciliationFindingCode.UntrustedTenantContext, 'critical', 'options.tenantContext.source', null, 'TenantContext source must be "auth_token" with strict_row_scoped isolation.');
    return failResult(collector);
  }
  const tenantIdStr = validateSafeId(tc.tenantId, 'options.tenantContext.tenantId', null, collector);
  if (!tenantIdStr) return failResult(collector);
  const tenantId = tenantIdStr as TenantId;

  // 2. Explicit referenceTime & maxAgeMs
  const refParsed = parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime');
  if (!refParsed.valid) {
    collector.add(ReconciliationFindingCode.InvalidTimestamp, 'critical', 'options.referenceTime', null, refParsed.explanation);
    return failResult(collector);
  }
  const evaluatedAt = refParsed.value;
  if (typeof options.maxAgeMs !== 'number' || !Number.isInteger(options.maxAgeMs) || options.maxAgeMs < 0) {
    collector.add(ReconciliationFindingCode.MalformedInput, 'critical', 'options.maxAgeMs', null, 'maxAgeMs must be a non-negative integer.');
    return failResult(collector);
  }
  const maxAgeMs = options.maxAgeMs;
  const grant = options.warehouseAccessGrant ?? null;

  // 3. Policy envelope validation
  const runId = validateSafeId(request.runId, 'request.runId', null, collector);
  const env = request.policyEnvelope;
  if (!runId || !isPlainObject(env)) {
    collector.add(ReconciliationFindingCode.InvalidPolicy, 'critical', 'request.policyEnvelope', null, 'Explicit policyEnvelope is required.');
    return failResult(collector);
  }
  if (env.isActivated !== false) {
    collector.add(ReconciliationFindingCode.ActivationForbidden, 'critical', 'policyEnvelope.isActivated', null, 'Policy activation is forbidden in P3.9.10.');
    return failResult(collector);
  }
  const policyId = validateSafeId(env.policyId, 'policyEnvelope.policyId', null, collector);
  const policyVersion = validateSafeId(env.policyVersion, 'policyEnvelope.policyVersion', null, collector);
  const baseUnitId = validateSafeId(env.baseUnitId, 'policyEnvelope.baseUnitId', null, collector);
  if (!policyId || !policyVersion || !baseUnitId) return failResult(collector);
  if (env.tenantId !== undefined && env.tenantId !== null && env.tenantId !== tenantId) {
    collector.add(ReconciliationFindingCode.CrossTenantContext, 'critical', 'policyEnvelope.tenantId', policyId, 'Policy tenantId mismatch.');
    return failResult(collector);
  }
  if (env.currency !== SUPPORTED_COST_CURRENCY) {
    collector.add(ReconciliationFindingCode.CurrencyMismatch, 'critical', 'policyEnvelope.currency', policyId, `Only ${SUPPORTED_COST_CURRENCY} is supported.`);
    return failResult(collector);
  }
  const method = env.method;
  if (
    method !== CostingMethodId.FifoFinancial &&
    method !== CostingMethodId.MovingWeightedAverage &&
    method !== CostingMethodId.SpecificIdentificationBatch
  ) {
    collector.add(ReconciliationFindingCode.UnsupportedMethod, 'critical', 'policyEnvelope.method', policyId, `Unsupported costing method "${String(method)}".`);
    return failResult(collector);
  }
  const expectedMethodVer = METHOD_CONTRACT_VERSIONS[method];
  if (env.methodContractVersion !== expectedMethodVer) {
    collector.add(ReconciliationFindingCode.MethodContractVersionMismatch, 'critical', 'policyEnvelope.methodContractVersion', policyId, `Expected "${expectedMethodVer}".`);
    return failResult(collector);
  }
  const granularity = env.costPoolGranularity;
  if (
    (method === CostingMethodId.SpecificIdentificationBatch && granularity !== CostPoolGranularity.PerWarehousePerBatch) ||
    (method !== CostingMethodId.SpecificIdentificationBatch &&
      granularity !== CostPoolGranularity.TenantGlobal &&
      granularity !== CostPoolGranularity.PerWarehouse)
  ) {
    collector.add(ReconciliationFindingCode.InvalidPolicy, 'critical', 'policyEnvelope.costPoolGranularity', policyId, `Granularity "${String(granularity)}" invalid for method "${method}".`);
    return failResult(collector);
  }

  // 4. Optional upstream read-only snapshot cross-checks
  const valuationOutput = request.valuationOutput ?? null;
  const cogsReport = request.cogsReport ?? null;
  let valuationSnapshotVerified = false;
  let cogsReportVerified = false;
  const poolStatusByKey = new Map<string, ValuationLineStatus>();

  if (valuationOutput !== null) {
    if (valuationOutput.schemaVersion !== INVENTORY_VALUATION_SCHEMA_VERSION) {
      collector.add(ReconciliationFindingCode.SchemaVersionMismatch, 'critical', 'valuationOutput.schemaVersion', valuationOutput.snapshotId, `Expected "${INVENTORY_VALUATION_SCHEMA_VERSION}".`);
      return failResult(collector);
    }
    if (valuationOutput.tenantId !== tenantId) {
      collector.add(ReconciliationFindingCode.CrossTenantContext, 'critical', 'valuationOutput.tenantId', valuationOutput.snapshotId, 'valuationOutput tenantId mismatch.');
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
      collector.add(ReconciliationFindingCode.ConflictingSnapshot, 'critical', 'valuationOutput', valuationOutput.snapshotId, 'valuationOutput policy/method/granularity/currency conflicts with policyEnvelope.');
      return failResult(collector);
    }
    for (const pv of valuationOutput.poolValuations) {
      poolStatusByKey.set(pv.poolKey, pv.status);
    }
    valuationSnapshotVerified = true;
  }

  if (cogsReport !== null) {
    if (cogsReport.schemaVersion !== COGS_GROSS_MARGIN_SCHEMA_VERSION) {
      collector.add(ReconciliationFindingCode.SchemaVersionMismatch, 'critical', 'cogsReport.schemaVersion', cogsReport.runId, `Expected "${COGS_GROSS_MARGIN_SCHEMA_VERSION}".`);
      return failResult(collector);
    }
    if (cogsReport.tenantId !== tenantId) {
      collector.add(ReconciliationFindingCode.CrossTenantContext, 'critical', 'cogsReport.tenantId', cogsReport.runId, 'cogsReport tenantId mismatch.');
      return failResult(collector);
    }
    if (
      cogsReport.currency !== env.currency ||
      cogsReport.method !== method ||
      cogsReport.methodContractVersion !== expectedMethodVer ||
      cogsReport.policyId !== policyId ||
      cogsReport.policyVersion !== policyVersion ||
      cogsReport.poolGranularity !== granularity
    ) {
      collector.add(ReconciliationFindingCode.ConflictingSnapshot, 'critical', 'cogsReport', cogsReport.runId, 'cogsReport policy/method/granularity/currency conflicts with policyEnvelope.');
      return failResult(collector);
    }
    cogsReportVerified = true;
  }

  // 5. Validate collection types & emptiness
  if (!Array.isArray(request.originalRecords) || !Array.isArray(request.returnEvents) || !Array.isArray(request.damageExpiryEvents)) {
    collector.add(ReconciliationFindingCode.MalformedInput, 'critical', 'request', runId, 'originalRecords, returnEvents, and damageExpiryEvents must be arrays.');
    return failResult(collector);
  }
  if (request.originalRecords.length === 0 && request.returnEvents.length === 0 && request.damageExpiryEvents.length === 0) {
    collector.add(ReconciliationFindingCode.EmptySnapshot, 'error', 'request', runId, 'Snapshot contains no records or events to reconcile.');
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
        collector.add(ReconciliationFindingCode.InvalidIdentifier, 'critical', `${fp}.warehouseId`, recId, whRes.message);
        return null;
      }
      warehouseId = whRes.value.warehouseId;
      if (!validateWarehouseGrant(warehouseId, grant, tenantId, `${fp}.warehouseId`, recId, collector)) {
        return null;
      }
    } else if (granularity !== CostPoolGranularity.TenantGlobal) {
      collector.add(ReconciliationFindingCode.InvalidIdentifier, 'critical', `${fp}.warehouseId`, recId, `${granularity} requires explicit warehouseId.`);
      return null;
    }

    let batchId: BatchId | null = null;
    if (rawBatch !== null && rawBatch !== undefined) {
      const bRes = validateBatchIdentifierStrict(rawBatch, `${fp}.batchId`);
      if (!bRes.valid) {
        collector.add(ReconciliationFindingCode.InvalidIdentifier, 'critical', `${fp}.batchId`, recId, bRes.message);
        return null;
      }
      batchId = bRes.value as BatchId;
    } else if (method === CostingMethodId.SpecificIdentificationBatch) {
      collector.add(ReconciliationFindingCode.MissingBatchIdentity, 'critical', `${fp}.batchId`, recId, 'SPECIFIC_IDENTIFICATION_BATCH strictly requires verified batchId.');
      return null;
    }
    return { warehouseId, batchId };
  };

  // 6. Parse original cost basis records
  interface RecordState {
    recordId: string;
    sourceKind: OriginalCostSourceKind;
    productId: ProductId;
    baseUnitId: UnitId;
    warehouseId: WarehouseId | null;
    batchId: BatchId | null;
    poolKey: string;
    valuationSnapshotId: string;
    origQty: bigint;
    origCost: bigint | null;
    retTotalQty: bigint;
    retResalableQty: bigint;
    retQuarantinedQty: bigint;
    retDamagedQty: bigint;
    retUnverifiedQty: bigint;
    retCostSum: bigint;
    hasMissingRetCost: boolean;
    netDmgQty: bigint;
    alreadyReflectedDmgQty: bigint;
    confirmedDmgCost: bigint;
    unvaluedDmgQty: bigint;
    alreadyReflectedDmgCost: bigint;
    matchedReturnCount: number;
    matchedDamageCount: number;
    dedupLinkedDmgCount: number;
    reasons: DiscrepancyReason[];
  }

  const seenRecordIds = new Set<string>();
  const recordsById = new Map<string, RecordState>();

  for (let i = 0; i < request.originalRecords.length; i++) {
    const raw = request.originalRecords[i];
    const fp = `originalRecords[${i}]`;
    const recordId = validateSafeId(raw.recordId, `${fp}.recordId`, null, collector);
    if (!recordId) return failResult(collector);
    if (seenRecordIds.has(recordId)) {
      collector.add(ReconciliationFindingCode.DuplicateIdentifier, 'critical', `${fp}.recordId`, recordId, `Duplicate recordId "${recordId}".`);
      return failResult(collector);
    }
    seenRecordIds.add(recordId);

    if (typeof raw.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(raw.sourceKind)) {
      collector.add(ReconciliationFindingCode.MalformedInput, 'critical', `${fp}.sourceKind`, recordId, `Unsupported sourceKind "${String(raw.sourceKind)}".`);
      return failResult(collector);
    }
    if (raw.tenantId !== tenantId) {
      collector.add(ReconciliationFindingCode.CrossTenantContext, 'critical', `${fp}.tenantId`, recordId, 'Original record tenantId mismatch.');
      return failResult(collector);
    }
    if (raw.currency !== env.currency) {
      collector.add(ReconciliationFindingCode.CurrencyMismatch, 'critical', `${fp}.currency`, recordId, 'Original record currency mismatch.');
      return failResult(collector);
    }
    if (raw.valuationSchemaVersion !== INVENTORY_VALUATION_SCHEMA_VERSION) {
      collector.add(ReconciliationFindingCode.SchemaVersionMismatch, 'critical', `${fp}.valuationSchemaVersion`, recordId, `Expected "${INVENTORY_VALUATION_SCHEMA_VERSION}".`);
      return failResult(collector);
    }
    if (raw.method !== method || raw.methodContractVersion !== expectedMethodVer || raw.policyId !== policyId || raw.policyVersion !== policyVersion) {
      collector.add(ReconciliationFindingCode.PolicySnapshotMismatch, 'critical', fp, recordId, 'Original record method/policy mismatch.');
      return failResult(collector);
    }
    const snapId = validateSafeId(raw.valuationSnapshotId, `${fp}.valuationSnapshotId`, recordId, collector);
    const poolKey = validatePoolKey(raw.poolKey, `${fp}.poolKey`, recordId, collector);
    const productId = validateSafeId(raw.productId, `${fp}.productId`, recordId, collector);
    const unitId = validateSafeId(raw.baseUnitId, `${fp}.baseUnitId`, recordId, collector);
    const srcId = validateSafeId(raw.sourceRefId, `${fp}.sourceRefId`, recordId, collector);
    if (!snapId || !poolKey || !productId || !unitId || !srcId) return failResult(collector);
    if (unitId !== baseUnitId) {
      collector.add(ReconciliationFindingCode.UnitMismatch, 'critical', `${fp}.baseUnitId`, recordId, 'Original record unit mismatch.');
      return failResult(collector);
    }
    if (valuationOutput !== null && snapId !== valuationOutput.snapshotId) {
      collector.add(ReconciliationFindingCode.ConflictingSnapshot, 'critical', `${fp}.valuationSnapshotId`, recordId, 'Original record snapshot conflicts with supplied P3.9.8 valuationOutput.');
      return failResult(collector);
    }

    const attr = normalizeAttribution(raw.warehouseId, raw.batchId, fp, recordId);
    if (!attr) return failResult(collector);
    const eff = parseStrictIsoTimestamp(raw.effectiveAt, `${fp}.effectiveAt`);
    const rec = parseStrictIsoTimestamp(raw.recordedAt, `${fp}.recordedAt`);
    if (!eff.valid || !rec.valid) {
      collector.add(ReconciliationFindingCode.InvalidTimestamp, 'critical', fp, recordId, 'Invalid ISO-8601 timestamp.');
      return failResult(collector);
    }
    if (!VALID_CONDITIONS.has(raw.condition)) {
      collector.add(ReconciliationFindingCode.MalformedInput, 'critical', `${fp}.condition`, recordId, 'Invalid evidence condition.');
      return failResult(collector);
    }

    const origQty = parseNonNegQuantity(raw.originalQuantityScaled, false, `${fp}.originalQuantityScaled`, recordId, collector);
    if (origQty === null) return failResult(collector);

    const reasons: DiscrepancyReason[] = [];
    let origCost: bigint | null = null;
    if (raw.originalCostPaisaInteger === null || raw.originalCostPaisaInteger === undefined) {
      collector.add(ReconciliationFindingCode.MissingOriginalCost, 'error', `${fp}.originalCostPaisaInteger`, recordId, 'Missing original cost basis; never invented.');
      addReason(reasons, 'MISSING_ORIGINAL_COST');
    } else {
      origCost = parseNonNegPaisa(raw.originalCostPaisaInteger, `${fp}.originalCostPaisaInteger`, recordId, collector);
      if (origCost === null) return failResult(collector);
    }
    if (raw.condition !== EvidenceCondition.Verified) {
      collector.add(ReconciliationFindingCode.UnverifiedEvidence, 'error', fp, recordId, `Original record condition is "${raw.condition}".`);
      addReason(reasons, 'UNVERIFIED_EVIDENCE');
    }
    if (raw.isConflictingEvidence === true) {
      collector.add(ReconciliationFindingCode.ConflictingEvidence, 'error', fp, recordId, 'Conflicting evidence on original cost basis.');
      addReason(reasons, 'CONFLICTING_EVIDENCE');
    }
    if (evaluatedAt.epochMs - eff.value.epochMs > maxAgeMs || evaluatedAt.epochMs - rec.value.epochMs > maxAgeMs) {
      collector.add(ReconciliationFindingCode.StaleEvidence, 'error', fp, recordId, `Original record exceeds maxAgeMs (${maxAgeMs}ms).`);
      addReason(reasons, 'STALE_EVIDENCE');
    }
    if (valuationOutput !== null) {
      const pStatus = poolStatusByKey.get(poolKey);
      if (pStatus === ValuationLineStatus.Unvalued) {
        collector.add(ReconciliationFindingCode.UnvaluedInventorySource, 'error', `${fp}.poolKey`, recordId, `Source P3.9.8 pool "${poolKey}" is UNVALUED.`);
        addReason(reasons, 'UNVALUED_INVENTORY_POOL');
      } else if (pStatus === ValuationLineStatus.PartiallyValued) {
        addReason(reasons, 'PARTIALLY_VALUED_INVENTORY_POOL');
      }
    }

    recordsById.set(recordId, {
      recordId,
      sourceKind: raw.sourceKind as OriginalCostSourceKind,
      productId: productId as ProductId,
      baseUnitId: unitId as UnitId,
      warehouseId: attr.warehouseId,
      batchId: attr.batchId,
      poolKey,
      valuationSnapshotId: snapId,
      origQty,
      origCost,
      retTotalQty: 0n,
      retResalableQty: 0n,
      retQuarantinedQty: 0n,
      retDamagedQty: 0n,
      retUnverifiedQty: 0n,
      retCostSum: 0n,
      hasMissingRetCost: false,
      netDmgQty: 0n,
      alreadyReflectedDmgQty: 0n,
      confirmedDmgCost: 0n,
      unvaluedDmgQty: 0n,
      alreadyReflectedDmgCost: 0n,
      matchedReturnCount: 0,
      matchedDamageCount: 0,
      dedupLinkedDmgCount: 0,
      reasons,
    });
  }

  // 7. Parse sales-return events (track linkedDamageEventIds to prevent double-counting!)
  const seenReturnIds = new Set<string>();
  const linkedDamageIds = new Set<string>();
  let unmatchedReturnCount = 0;
  let matchedReturnCount = 0;

  for (let i = 0; i < request.returnEvents.length; i++) {
    const raw = request.returnEvents[i];
    const fp = `returnEvents[${i}]`;
    const retId = validateSafeId(raw.returnEventId, `${fp}.returnEventId`, null, collector);
    if (!retId) return failResult(collector);
    if (seenReturnIds.has(retId)) {
      collector.add(ReconciliationFindingCode.DuplicateIdentifier, 'critical', `${fp}.returnEventId`, retId, `Duplicate returnEventId "${retId}".`);
      return failResult(collector);
    }
    seenReturnIds.add(retId);

    const origId = validateSafeId(raw.originalRecordId, `${fp}.originalRecordId`, retId, collector);
    const srcId = validateSafeId(raw.sourceRefId, `${fp}.sourceRefId`, retId, collector);
    if (!origId || !srcId) return failResult(collector);
    if (raw.tenantId !== tenantId) {
      collector.add(ReconciliationFindingCode.CrossTenantContext, 'critical', `${fp}.tenantId`, retId, 'Return tenantId mismatch.');
      return failResult(collector);
    }
    if (raw.currency !== env.currency) {
      collector.add(ReconciliationFindingCode.CurrencyMismatch, 'critical', `${fp}.currency`, retId, 'Return currency mismatch.');
      return failResult(collector);
    }
    const attr = normalizeAttribution(raw.warehouseId, raw.batchId, fp, retId);
    if (!attr) return failResult(collector);

    const eff = parseStrictIsoTimestamp(raw.effectiveAt, `${fp}.effectiveAt`);
    const recTs = parseStrictIsoTimestamp(raw.recordedAt, `${fp}.recordedAt`);
    if (!eff.valid || !recTs.valid) {
      collector.add(ReconciliationFindingCode.InvalidTimestamp, 'critical', fp, retId, 'Invalid return timestamp.');
      return failResult(collector);
    }
    if (!VALID_CONDITIONS.has(raw.condition)) {
      collector.add(ReconciliationFindingCode.MalformedInput, 'critical', `${fp}.condition`, retId, 'Invalid return condition.');
      return failResult(collector);
    }

    const totalQ = parseNonNegQuantity(raw.totalReturnedQuantityScaled, false, `${fp}.totalReturnedQuantityScaled`, retId, collector);
    const resQ = parseNonNegQuantity(raw.resalableQuantityScaled, true, `${fp}.resalableQuantityScaled`, retId, collector);
    const quarQ = parseNonNegQuantity(raw.quarantinedQuantityScaled, true, `${fp}.quarantinedQuantityScaled`, retId, collector);
    const dmgQ = parseNonNegQuantity(raw.damagedQuantityScaled, true, `${fp}.damagedQuantityScaled`, retId, collector);
    const unvQ = parseNonNegQuantity(raw.unverifiedQuantityScaled, true, `${fp}.unverifiedQuantityScaled`, retId, collector);
    if (totalQ === null || resQ === null || quarQ === null || dmgQ === null || unvQ === null) return failResult(collector);
    if (resQ + quarQ + dmgQ + unvQ !== totalQ) {
      collector.add(ReconciliationFindingCode.DispositionSumMismatch, 'critical', fp, retId, 'Return disposition buckets do not sum to totalReturnedQuantityScaled.');
      return failResult(collector);
    }

    if (raw.linkedDamageEventId !== undefined && raw.linkedDamageEventId !== null) {
      const ldId = validateSafeId(raw.linkedDamageEventId, `${fp}.linkedDamageEventId`, retId, collector);
      if (!ldId) return failResult(collector);
      linkedDamageIds.add(ldId);
    }

    const rec = recordsById.get(origId);
    if (!rec) {
      collector.add(ReconciliationFindingCode.UnmatchedReturn, 'error', `${fp}.originalRecordId`, retId, `Return references missing originalRecordId "${origId}".`);
      unmatchedReturnCount += 1;
      continue;
    }
    if (raw.productId !== rec.productId || raw.baseUnitId !== rec.baseUnitId || attr.warehouseId !== rec.warehouseId || attr.batchId !== rec.batchId) {
      collector.add(ReconciliationFindingCode.AttributionMismatch, 'critical', fp, retId, 'Return product/unit/warehouse/batch mismatches original record.');
      return failResult(collector);
    }

    matchedReturnCount += 1;
    rec.matchedReturnCount += 1;
    rec.retTotalQty += totalQ;
    rec.retResalableQty += resQ;
    rec.retQuarantinedQty += quarQ;
    rec.retDamagedQty += dmgQ;
    rec.retUnverifiedQty += unvQ;

    if (rec.retTotalQty > rec.origQty) {
      collector.add(ReconciliationFindingCode.ExcessiveReturnQuantity, 'error', fp, retId, `Cumulative return qty (${rec.retTotalQty.toString()}) exceeds original qty (${rec.origQty.toString()}).`);
      addReason(rec.reasons, 'QUANTITY_MISMATCH');
    }
    if (unvQ > 0n) {
      addReason(rec.reasons, 'UNVERIFIED_RETURN_DISPOSITION');
    }
    if (raw.condition !== EvidenceCondition.Verified) {
      collector.add(ReconciliationFindingCode.UnverifiedEvidence, 'error', fp, retId, `Return condition is "${raw.condition}".`);
      addReason(rec.reasons, 'UNVERIFIED_EVIDENCE');
    }
    if (raw.isConflictingEvidence === true) {
      collector.add(ReconciliationFindingCode.ConflictingEvidence, 'error', fp, retId, 'Conflicting evidence on return event.');
      addReason(rec.reasons, 'CONFLICTING_EVIDENCE');
    }
    if (evaluatedAt.epochMs - eff.value.epochMs > maxAgeMs || evaluatedAt.epochMs - recTs.value.epochMs > maxAgeMs) {
      collector.add(ReconciliationFindingCode.StaleEvidence, 'error', fp, retId, `Return event exceeds maxAgeMs (${maxAgeMs}ms).`);
      addReason(rec.reasons, 'STALE_EVIDENCE');
    }
    if (raw.originalCostAttributedPaisaInteger === null || raw.originalCostAttributedPaisaInteger === undefined) {
      collector.add(ReconciliationFindingCode.MissingReturnCost, 'error', `${fp}.originalCostAttributedPaisaInteger`, retId, 'Return lacks original cost attribution; never invented.');
      rec.hasMissingRetCost = true;
      addReason(rec.reasons, 'MISSING_RETURN_COST');
    } else {
      const cAmt = parseNonNegPaisa(raw.originalCostAttributedPaisaInteger, `${fp}.originalCostAttributedPaisaInteger`, retId, collector);
      if (cAmt === null) return failResult(collector);
      rec.retCostSum += cAmt;
      if (rec.retCostSum > MAX_COST_PAISA) {
        collector.add(ReconciliationFindingCode.OverflowDetected, 'critical', fp, retId, 'Cumulative return cost overflow.');
        return failResult(collector);
      }
    }
  }

  // 8. Parse damage / expiry / unsellable events (deduplicating return-linked & snapshot-reflected!)
  const seenDamageIds = new Set<string>();
  let matchedDamageCount = 0;
  let unmatchedDamageCount = 0;
  let deduplicatedLinkedDamageCount = 0;
  let alreadyReflectedEventCount = 0;

  for (let i = 0; i < request.damageExpiryEvents.length; i++) {
    const raw = request.damageExpiryEvents[i];
    const fp = `damageExpiryEvents[${i}]`;
    const dmgId = validateSafeId(raw.damageEventId, `${fp}.damageEventId`, null, collector);
    if (!dmgId) return failResult(collector);
    if (seenDamageIds.has(dmgId)) {
      collector.add(ReconciliationFindingCode.DuplicateIdentifier, 'critical', `${fp}.damageEventId`, dmgId, `Duplicate damageEventId "${dmgId}".`);
      return failResult(collector);
    }
    seenDamageIds.add(dmgId);

    if (typeof raw.eventKind !== 'string' || !VALID_DAMAGE_KINDS.has(raw.eventKind)) {
      collector.add(ReconciliationFindingCode.MalformedInput, 'critical', `${fp}.eventKind`, dmgId, `Unsupported damage eventKind "${String(raw.eventKind)}".`);
      return failResult(collector);
    }
    const origId = validateSafeId(raw.originalRecordId, `${fp}.originalRecordId`, dmgId, collector);
    const snapId = validateSafeId(raw.valuationSnapshotId, `${fp}.valuationSnapshotId`, dmgId, collector);
    const poolKey = validatePoolKey(raw.poolKey, `${fp}.poolKey`, dmgId, collector);
    const srcId = validateSafeId(raw.sourceRefId, `${fp}.sourceRefId`, dmgId, collector);
    if (!origId || !snapId || !poolKey || !srcId) return failResult(collector);

    if (raw.tenantId !== tenantId) {
      collector.add(ReconciliationFindingCode.CrossTenantContext, 'critical', `${fp}.tenantId`, dmgId, 'Damage event tenantId mismatch.');
      return failResult(collector);
    }
    if (raw.currency !== env.currency) {
      collector.add(ReconciliationFindingCode.CurrencyMismatch, 'critical', `${fp}.currency`, dmgId, 'Damage event currency mismatch.');
      return failResult(collector);
    }
    const attr = normalizeAttribution(raw.warehouseId, raw.batchId, fp, dmgId);
    if (!attr) return failResult(collector);
    const eff = parseStrictIsoTimestamp(raw.effectiveAt, `${fp}.effectiveAt`);
    const recTs = parseStrictIsoTimestamp(raw.recordedAt, `${fp}.recordedAt`);
    if (!eff.valid || !recTs.valid) {
      collector.add(ReconciliationFindingCode.InvalidTimestamp, 'critical', fp, dmgId, 'Invalid damage timestamp.');
      return failResult(collector);
    }
    if (!VALID_CONDITIONS.has(raw.condition)) {
      collector.add(ReconciliationFindingCode.MalformedInput, 'critical', `${fp}.condition`, dmgId, 'Invalid damage condition.');
      return failResult(collector);
    }
    const dmgQty = parseNonNegQuantity(raw.affectedQuantityScaled, false, `${fp}.affectedQuantityScaled`, dmgId, collector);
    if (dmgQty === null) return failResult(collector);

    const rec = recordsById.get(origId);
    if (!rec) {
      collector.add(ReconciliationFindingCode.UnmatchedDamage, 'error', `${fp}.originalRecordId`, dmgId, `Damage event references missing originalRecordId "${origId}".`);
      unmatchedDamageCount += 1;
      continue;
    }
    if (
      raw.productId !== rec.productId ||
      raw.baseUnitId !== rec.baseUnitId ||
      attr.warehouseId !== rec.warehouseId ||
      attr.batchId !== rec.batchId ||
      poolKey !== rec.poolKey
    ) {
      collector.add(ReconciliationFindingCode.AttributionMismatch, 'critical', fp, dmgId, 'Damage event attribution mismatches original record.');
      return failResult(collector);
    }
    if (valuationOutput !== null && snapId !== valuationOutput.snapshotId) {
      collector.add(ReconciliationFindingCode.ConflictingSnapshot, 'critical', `${fp}.valuationSnapshotId`, dmgId, 'Damage event valuationSnapshotId conflicts with P3.9.8 valuationOutput.');
      return failResult(collector);
    }

    matchedDamageCount += 1;
    rec.matchedDamageCount += 1;

    // Prevent double-counting when linked to a damaged return!
    if (linkedDamageIds.has(dmgId)) {
      deduplicatedLinkedDamageCount += 1;
      rec.dedupLinkedDmgCount += 1;
      collector.add(ReconciliationFindingCode.DoubleCountingPrevented, 'info', fp, dmgId, `Damage event "${dmgId}" is already linked from a return event; skipped from net subtraction.`);
      continue;
    }

    const dmgCost =
      raw.attributedCostPaisaInteger === null || raw.attributedCostPaisaInteger === undefined
        ? null
        : parseNonNegPaisa(raw.attributedCostPaisaInteger, `${fp}.attributedCostPaisaInteger`, dmgId, collector);
    if (raw.attributedCostPaisaInteger !== null && raw.attributedCostPaisaInteger !== undefined && dmgCost === null) {
      return failResult(collector);
    }

    // Prevent double-counting when already reflected in P3.9.8 valuation snapshot!
    if (raw.isAlreadyReflectedInValuationSnapshot === true) {
      alreadyReflectedEventCount += 1;
      rec.alreadyReflectedDmgQty += dmgQty;
      if (dmgCost !== null) rec.alreadyReflectedDmgCost += dmgCost;
      collector.add(ReconciliationFindingCode.AlreadyReflectedInSnapshot, 'info', fp, dmgId, `Damage event "${dmgId}" is already reflected in P3.9.8 snapshot; tracked separately to prevent double-counting.`);
      continue;
    }

    rec.netDmgQty += dmgQty;
    const isStale = evaluatedAt.epochMs - eff.value.epochMs > maxAgeMs || evaluatedAt.epochMs - recTs.value.epochMs > maxAgeMs;
    const poolUnvalued = valuationOutput !== null && poolStatusByKey.get(poolKey) === ValuationLineStatus.Unvalued;
    let exposureValid = true;

    if (raw.isConfirmedLoss !== true) {
      collector.add(ReconciliationFindingCode.UnconfirmedLossEvidence, 'error', `${fp}.isConfirmedLoss`, dmgId, 'Damage/expiry event lacks confirmed-loss provenance.');
      addReason(rec.reasons, 'UNCONFIRMED_LOSS_EVIDENCE');
      exposureValid = false;
    }
    if (raw.condition !== EvidenceCondition.Verified) {
      collector.add(ReconciliationFindingCode.UnverifiedEvidence, 'error', fp, dmgId, `Damage condition is "${raw.condition}".`);
      addReason(rec.reasons, 'UNVERIFIED_EVIDENCE');
      exposureValid = false;
    }
    if (raw.isConflictingEvidence === true) {
      collector.add(ReconciliationFindingCode.ConflictingEvidence, 'error', fp, dmgId, 'Conflicting damage event evidence.');
      addReason(rec.reasons, 'CONFLICTING_EVIDENCE');
      exposureValid = false;
    }
    if (isStale) {
      collector.add(ReconciliationFindingCode.StaleEvidence, 'error', fp, dmgId, `Damage event exceeds maxAgeMs (${maxAgeMs}ms).`);
      addReason(rec.reasons, 'STALE_EVIDENCE');
      exposureValid = false;
    }
    if (poolUnvalued) {
      collector.add(ReconciliationFindingCode.UnvaluedInventorySource, 'error', `${fp}.poolKey`, dmgId, `Source P3.9.8 pool "${poolKey}" is UNVALUED.`);
      addReason(rec.reasons, 'UNVALUED_INVENTORY_POOL');
      exposureValid = false;
    }
    if (dmgCost === null) {
      collector.add(ReconciliationFindingCode.MissingDamageCost, 'error', `${fp}.attributedCostPaisaInteger`, dmgId, 'Damage/expiry event lacks attributable cost; exposure reported unvalued.');
      addReason(rec.reasons, 'MISSING_DAMAGE_COST');
      exposureValid = false;
    }

    if (exposureValid && dmgCost !== null) {
      rec.confirmedDmgCost += dmgCost;
      if (rec.confirmedDmgCost > MAX_COST_PAISA) {
        collector.add(ReconciliationFindingCode.OverflowDetected, 'critical', fp, dmgId, 'Cumulative damage cost overflow.');
        return failResult(collector);
      }
    } else {
      rec.unvaluedDmgQty += dmgQty;
    }
  }

  // 9. Build record results & rollups (NEVER force totals to balance!)
  const sortedRecords = [...recordsById.values()].sort((a, b) => compareUtf16(a.recordId, b.recordId));
  const recordResults: RecordReconciliationResult[] = [];
  let sumOrigQ = 0n;
  let sumRetQ = 0n;
  let sumResQ = 0n;
  let sumQuarQ = 0n;
  let sumDmgRetQ = 0n;
  let sumUnvRetQ = 0n;
  let sumNetDmgQ = 0n;
  let sumUnvDmgQ = 0n;
  let sumOrigC = 0n;
  let allOrigCHave = sortedRecords.length > 0;
  let sumRetC = 0n;
  let allRetCHave = true;
  let sumConfDmgC = 0n;
  let sumAlreadyRefDmgC = 0n;
  let sumRemC = 0n;
  let allRemCHave = sortedRecords.length > 0;
  let reconciledCount = 0;

  interface RollupAcc {
    key: string;
    label: string;
    basis: ReconciliationRollup['attributionBasis'];
    count: number;
    reconciledCount: number;
    origQ: bigint;
    retQ: bigint;
    netDmgQ: bigint;
    unvDmgQ: bigint;
    origC: bigint;
    allOrigC: boolean;
    retC: bigint;
    allRetC: boolean;
    confDmgC: bigint;
    remC: bigint;
    allRemC: boolean;
    reasons: DiscrepancyReason[];
  }
  const addRollup = (
    map: Map<string, RollupAcc>,
    key: string,
    basis: ReconciliationRollup['attributionBasis'],
    rec: RecordState,
    remC: bigint | null,
    isRec: boolean,
    extraReasons: DiscrepancyReason[],
  ): void => {
    const acc = map.get(key) ?? {
      key,
      label: key,
      basis,
      count: 0,
      reconciledCount: 0,
      origQ: 0n,
      retQ: 0n,
      netDmgQ: 0n,
      unvDmgQ: 0n,
      origC: 0n,
      allOrigC: true,
      retC: 0n,
      allRetC: true,
      confDmgC: 0n,
      remC: 0n,
      allRemC: true,
      reasons: [],
    };
    const isPooled = basis === 'METHOD_POOLED_NOT_BATCH_SPECIFIC';
    acc.count += 1;
    if (isRec && !isPooled) acc.reconciledCount += 1;
    acc.origQ += rec.origQty;
    acc.retQ += rec.retTotalQty;
    acc.netDmgQ += rec.netDmgQty;
    acc.unvDmgQ += rec.unvaluedDmgQty;
    if (isPooled || rec.origCost === null) acc.allOrigC = false;
    else acc.origC += rec.origCost;
    if (isPooled || rec.hasMissingRetCost) acc.allRetC = false;
    else acc.retC += rec.retCostSum;
    if (!isPooled) acc.confDmgC += rec.confirmedDmgCost;
    if (isPooled || remC === null) acc.allRemC = false;
    else acc.remC += remC;
    if (isPooled) addReason(acc.reasons, 'METHOD_POOLED_NOT_BATCH_SPECIFIC');
    else {
      for (const r of extraReasons) addReason(acc.reasons, r);
    }
    map.set(key, acc);
  };
  const productMap = new Map<string, RollupAcc>();
  const warehouseMap = new Map<string, RollupAcc>();
  const batchMap = new Map<string, RollupAcc>();

  for (const rec of sortedRecords) {
    const totalClaimedQ = rec.retTotalQty + rec.netDmgQty;
    let remQ: bigint | null = null;
    if (totalClaimedQ > rec.origQty) {
      collector.add(ReconciliationFindingCode.ExcessiveClaimQuantity, 'error', 'recordResults', rec.recordId, `Total return+damage qty (${totalClaimedQ.toString()}) exceeds original qty (${rec.origQty.toString()}).`);
      addReason(rec.reasons, 'QUANTITY_MISMATCH');
    } else {
      remQ = rec.origQty - totalClaimedQ;
    }

    let remC: bigint | null = null;
    let costDelta: bigint | null = null;
    if (rec.origCost !== null && !rec.hasMissingRetCost && rec.unvaluedDmgQty === 0n) {
      const deducted = rec.retCostSum + rec.confirmedDmgCost;
      if (deducted > rec.origCost) {
        collector.add(ReconciliationFindingCode.CostExceedsOriginalBasis, 'error', 'recordResults', rec.recordId, `Attributed return+damage cost (${deducted.toString()}) exceeds original cost (${rec.origCost.toString()}).`);
        addReason(rec.reasons, 'COST_EXCEEDS_ORIGINAL_BASIS');
        costDelta = rec.origCost - deducted; // negative discrepancy reported explicitly!
      } else {
        remC = rec.origCost - deducted;
        costDelta = 0n;
      }
    }

    let status: ReconciliationStatus;
    if (rec.origCost === null) {
      status = ReconciliationStatus.Unavailable;
    } else if (
      rec.reasons.includes('QUANTITY_MISMATCH') ||
      rec.reasons.includes('COST_EXCEEDS_ORIGINAL_BASIS') ||
      rec.reasons.includes('CONFLICTING_EVIDENCE')
    ) {
      status = ReconciliationStatus.Discrepant;
    } else if (rec.reasons.length > 0) {
      status = ReconciliationStatus.Partial;
    } else {
      status = ReconciliationStatus.Reconciled;
      reconciledCount += 1;
    }

    recordResults.push(
      Object.freeze({
        recordId: rec.recordId,
        sourceKind: rec.sourceKind,
        productId: rec.productId,
        baseUnitId: rec.baseUnitId,
        warehouseId: rec.warehouseId,
        batchId: rec.batchId,
        poolKey: rec.poolKey,
        valuationSnapshotId: rec.valuationSnapshotId,
        status,
        originalQuantity: makeNormalizedQuantity(rec.origQty),
        totalReturnedQuantity: makeNormalizedQuantity(rec.retTotalQty),
        resalableReturnedQuantity: makeNormalizedQuantity(rec.retResalableQty),
        quarantinedReturnedQuantity: makeNormalizedQuantity(rec.retQuarantinedQty),
        damagedReturnedQuantity: makeNormalizedQuantity(rec.retDamagedQty),
        unverifiedReturnedQuantity: makeNormalizedQuantity(rec.retUnverifiedQty),
        netDamageExpiryQuantity: makeNormalizedQuantity(rec.netDmgQty),
        alreadyReflectedDamageQuantity: makeNormalizedQuantity(rec.alreadyReflectedDmgQty),
        remainingAttributedQuantity: remQ === null ? null : makeNormalizedQuantity(remQ),
        originalCost: rec.origCost === null ? null : makeNormalizedPaisa(rec.origCost),
        returnedCostAttributed: rec.hasMissingRetCost ? null : makeNormalizedPaisa(rec.retCostSum),
        confirmedDamageCostExposure: makeNormalizedPaisa(rec.confirmedDmgCost),
        unvaluedDamageQuantity: makeNormalizedQuantity(rec.unvaluedDmgQty),
        alreadyReflectedDamageCost: makeNormalizedPaisa(rec.alreadyReflectedDmgCost),
        remainingAttributableCost: remC === null ? null : makeNormalizedPaisa(remC),
        costDiscrepancyDelta: costDelta === null ? null : makeNormalizedPaisa(costDelta),
        matchedReturnCount: rec.matchedReturnCount,
        matchedDamageCount: rec.matchedDamageCount,
        linkedDamageDeduplicatedCount: rec.dedupLinkedDmgCount,
        discrepancyReasons: Object.freeze([...rec.reasons].sort(compareUtf16)),
      }),
    );

    sumOrigQ += rec.origQty;
    sumRetQ += rec.retTotalQty;
    sumResQ += rec.retResalableQty;
    sumQuarQ += rec.retQuarantinedQty;
    sumDmgRetQ += rec.retDamagedQty;
    sumUnvRetQ += rec.retUnverifiedQty;
    sumNetDmgQ += rec.netDmgQty;
    sumUnvDmgQ += rec.unvaluedDmgQty;
    if (rec.origCost === null) allOrigCHave = false;
    else sumOrigC += rec.origCost;
    if (rec.hasMissingRetCost) allRetCHave = false;
    else sumRetC += rec.retCostSum;
    sumConfDmgC += rec.confirmedDmgCost;
    sumAlreadyRefDmgC += rec.alreadyReflectedDmgCost;
    if (remC === null) allRemCHave = false;
    else sumRemC += remC;

    const isRec = status === ReconciliationStatus.Reconciled;
    addRollup(productMap, rec.productId, 'DIRECT_VERIFIED_ATTRIBUTION', rec, remC, isRec, rec.reasons);
    addRollup(warehouseMap, rec.warehouseId ?? 'UNASSIGNED_TENANT_GLOBAL', 'DIRECT_VERIFIED_ATTRIBUTION', rec, remC, isRec, rec.reasons);
    addRollup(
      batchMap,
      rec.batchId ?? 'UNBATCHED',
      method === CostingMethodId.SpecificIdentificationBatch ? 'BATCH_SPECIFIC_COST_POOL' : 'METHOD_POOLED_NOT_BATCH_SPECIFIC',
      rec,
      remC,
      isRec,
      rec.reasons,
    );
  }

  const finalizeRollups = (map: Map<string, RollupAcc>): readonly ReconciliationRollup[] =>
    Object.freeze(
      [...map.values()]
        .sort((a, b) => compareUtf16(a.key, b.key))
        .map((acc) => {
          const isPooled = acc.basis === 'METHOD_POOLED_NOT_BATCH_SPECIFIC';
          const complete = !isPooled && acc.allOrigC && acc.allRetC && acc.allRemC && acc.reconciledCount === acc.count;
          const outReasons = [...acc.reasons];
          if (!complete && !isPooled && acc.reconciledCount < acc.count) {
            addReason(outReasons, 'ROLLUP_INCOMPLETE');
          }
          const st: ReconciliationStatus = isPooled
            ? ReconciliationStatus.Unavailable
            : complete
              ? ReconciliationStatus.Reconciled
              : acc.reasons.includes('QUANTITY_MISMATCH') || acc.reasons.includes('COST_EXCEEDS_ORIGINAL_BASIS')
                ? ReconciliationStatus.Discrepant
                : ReconciliationStatus.Partial;
          return Object.freeze({
            key: acc.key,
            label: acc.label,
            attributionBasis: acc.basis,
            recordCount: acc.count,
            reconciledRecordCount: acc.reconciledCount,
            attributionComplete: complete,
            status: st,
            originalQuantity: makeNormalizedQuantity(acc.origQ),
            returnedQuantity: makeNormalizedQuantity(acc.retQ),
            netDamageExpiryQuantity: makeNormalizedQuantity(acc.netDmgQ),
            unvaluedDamageQuantity: makeNormalizedQuantity(acc.unvDmgQ),
            originalCost: acc.allOrigC ? makeNormalizedPaisa(acc.origC) : null,
            returnedCostAttributed: acc.allRetC ? makeNormalizedPaisa(acc.retC) : null,
            confirmedDamageCostExposure: makeNormalizedPaisa(acc.confDmgC),
            remainingAttributableCost: complete ? makeNormalizedPaisa(acc.remC) : null,
            discrepancyReasons: Object.freeze(outReasons.sort(compareUtf16)),
          });
        }),
    );

  const partialOrDiscrepant = sortedRecords.length - reconciledCount;
  const overallStatus: ReconciliationStatus =
    sortedRecords.length === 0
      ? ReconciliationStatus.Unavailable
      : unmatchedReturnCount > 0 || unmatchedDamageCount > 0 || collector.hasFatal()
        ? partialOrDiscrepant > 0 || unmatchedReturnCount > 0 || unmatchedDamageCount > 0
          ? ReconciliationStatus.Discrepant
          : ReconciliationStatus.Partial
        : partialOrDiscrepant === 0
          ? ReconciliationStatus.Reconciled
          : ReconciliationStatus.Partial;

  const summary: ReturnsDamageReconciliationSummary = Object.freeze({
    method,
    methodContractVersion: expectedMethodVer,
    policyId,
    policyVersion,
    granularity,
    currency: SUPPORTED_COST_CURRENCY,
    quantityScale: QUANTITY_SCALE,
    overallStatus,
    originalRecordCount: sortedRecords.length,
    matchedReturnCount,
    unmatchedReturnCount,
    matchedDamageCount,
    unmatchedDamageCount,
    deduplicatedLinkedDamageCount,
    alreadyReflectedDamageEventCount: alreadyReflectedEventCount,
    reconciledRecordCount: reconciledCount,
    partialOrDiscrepantRecordCount: partialOrDiscrepant,
    totalOriginalQuantity: makeNormalizedQuantity(sumOrigQ),
    totalReturnedQuantity: makeNormalizedQuantity(sumRetQ),
    totalResalableReturnedQuantity: makeNormalizedQuantity(sumResQ),
    totalQuarantinedReturnedQuantity: makeNormalizedQuantity(sumQuarQ),
    totalDamagedReturnedQuantity: makeNormalizedQuantity(sumDmgRetQ),
    totalUnverifiedReturnedQuantity: makeNormalizedQuantity(sumUnvRetQ),
    totalNetDamageExpiryQuantity: makeNormalizedQuantity(sumNetDmgQ),
    totalUnvaluedDamageQuantity: makeNormalizedQuantity(sumUnvDmgQ),
    totalOriginalCost: allOrigCHave ? makeNormalizedPaisa(sumOrigC) : null,
    totalReturnedCostAttributed: allRetCHave ? makeNormalizedPaisa(sumRetC) : null,
    totalConfirmedDamageCostExposure: makeNormalizedPaisa(sumConfDmgC),
    totalAlreadyReflectedDamageCost: makeNormalizedPaisa(sumAlreadyRefDmgC),
    totalRemainingAttributableCost: allRemCHave ? makeNormalizedPaisa(sumRemC) : null,
    valuationSnapshotVerified,
    cogsReportVerified,
    totalsForcedToBalance: false,
    returnOrLossCostInvented: false,
  });

  const reconciliation: ReturnsDamageReconciliationOutput = Object.freeze({
    schemaVersion: RETURNS_DAMAGE_RECONCILIATION_SCHEMA_VERSION,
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
    recordResults: Object.freeze(recordResults),
    productRollups: finalizeRollups(productMap),
    warehouseRollups: finalizeRollups(warehouseMap),
    batchRollups: finalizeRollups(batchMap),
    summary,
    nonClaims: RETURNS_DAMAGE_RECONCILIATION_NON_CLAIMS,
  });

  const { findings, truncatedFindingCount } = collector.toResult();
  return deepFreeze({
    ok: !collector.hasFatal(),
    reconciliation: collector.hasCritical() ? null : reconciliation,
    findings,
    truncatedFindingCount,
    nonClaims: RETURNS_DAMAGE_RECONCILIATION_NON_CLAIMS,
  });
}

export function serializeReturnsDamageReconciliationForJson(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}
