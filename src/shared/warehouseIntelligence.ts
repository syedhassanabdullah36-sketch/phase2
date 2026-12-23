/**
 * P3.8.7 — Pure, Deterministic, Read-Only Warehouse Intelligence Engine.
 *
 * Strictly pure, deterministic, isomorphic (browser & Node.js safe),
 * non-mutating, DB-agnostic, and free of warehouse registry/RBAC replacement,
 * ledger/FEFO/reservation/availability recalculation, capacity/utilization
 * guessing, route/fleet intelligence, financial valuation, or AI predictions.
 *
 * AUTHORITIES REUSED:
 * - `AiAuthorityLevel`, `QUANTITY_SCALE` (`src/shared/constants.ts`)
 * - `scaledQuantityToString`, `serializeScaledQuantity`, `type ScaledQuantity` (`src/shared/quantity.ts`)
 * - `InventoryErrorCode`, `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity` (`src/shared/inventory.ts`)
 * - `validateBatchIdentifierStrict` (`src/shared/batchInventory.ts`)
 * - `WarehouseLifecycleStatus`, `type WarehouseId` (`src/shared/warehouse.ts`)
 * - `type ProductId` (`src/shared/catalogue.ts`), `type UnitId` (`src/shared/catalogueTaxonomy.ts`)
 * - `EvidenceCondition` (`src/shared/planningContracts.ts`)
 * - P3.8.2 evidence primitives (`src/shared/inventoryEvidenceContracts.ts`)
 * - P3.8.3 `DemandRoundingMode`, `divideBigIntRounded`, `type DemandProfile` (`src/shared/demandIntelligence.ts`)
 * - P3.8.4 `STOCK_HEALTH_RISK_SCHEMA_VERSION`, `TRUSTED_P36_AVAILABILITY_SOURCES`,
 *   `type P36AvailabilityAuthorityInput`, `type StockHealthAssessment` (`src/shared/stockHealthRisk.ts`)
 * - P3.8.5 `EXPIRY_BATCH_RISK_SCHEMA_VERSION`, `type ExpiryRiskAssessment` (`src/shared/expiryBatchRisk.ts`)
 * - P3.8.6 `DEAD_STOCK_EXCESS_SCHEMA_VERSION`, `type DeadStockExcessAssessment` (`src/shared/deadStockExcessIntelligence.ts`)
 * - `type TenantContext`, `type TenantId` (`src/shared/security.ts`)
 * - `type WarehouseAccessGrant` (`src/shared/securityTenantIsolationContracts.ts`)
 *
 * HARD BOUNDARIES:
 * - P3.6 warehouse identity, tenant scope, and availability authorities remain authoritative.
 * - NEVER reconstructs available stock from raw ledger, batch, or reservation records.
 * - NEVER treats missing warehouse data as zero stock.
 * - NEVER uses tenant-wide or product-wide aggregates as warehouse-level evidence.
 * - NEVER compares warehouses with incompatible units, scope, evaluation time, or provenance.
 * - NEVER infers physical capacity, utilization, storage occupancy, or constraints.
 * - NEVER invents concentration thresholds, minimum stock policies, or target ratios.
 * - NEVER labels a warehouse operationally unhealthy solely due to low stock without supported demand/risk context.
 * - Zero `Date.now()`, zero `Math.random()`, zero DB/network/filesystem/env access, zero mutation.
 */

import { validateBatchIdentifierStrict } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
} from './constants.ts';
import {
  DEAD_STOCK_EXCESS_SCHEMA_VERSION,
  type DeadStockExcessAssessment,
} from './deadStockExcessIntelligence.ts';
import {
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  DemandRoundingMode,
  divideBigIntRounded,
  type DemandProfile,
} from './demandIntelligence.ts';
import {
  EXPIRY_BATCH_RISK_SCHEMA_VERSION,
  type ExpiryRiskAssessment,
} from './expiryBatchRisk.ts';
import {
  InventoryErrorCode,
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import {
  EvidenceAvailabilityState,
  FORBIDDEN_PROTOTYPE_KEYS,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  MAX_DATA_QUALITY_FINDINGS,
  MAX_EVIDENCE_COLLECTION_SIZE,
  MAX_EVIDENCE_NESTING_DEPTH,
  MAX_EVIDENCE_TOTAL_NODES,
  parseScaledQuantityFromEvidence,
  parseStrictIsoTimestamp,
  SupportedEvidenceCategory,
  type InventoryDataQuality,
  type InventoryDataQualitySeverity,
  type InventoryEvidenceSnapshot,
  type NormalizedEvidenceQuantity,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import { EvidenceCondition } from './planningContracts.ts';
import {
  scaledQuantityToString,
  serializeScaledQuantity,
  type ScaledQuantity,
} from './quantity.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import {
  STOCK_HEALTH_RISK_SCHEMA_VERSION,
  TRUSTED_P36_AVAILABILITY_SOURCES,
  type P36AvailabilityAuthorityInput,
  type StockHealthAssessment,
} from './stockHealthRisk.ts';
import {
  WarehouseLifecycleStatus,
  type WarehouseId,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Versions, Constants & Status Types
// ---------------------------------------------------------------------------

export const WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION = 'p3.8.7.v1' as const;
export const WAREHOUSE_INTELLIGENCE_ALGORITHM_VERSION = 'warehouse-intelligence-v1' as const;

export const MAX_WAREHOUSE_RECORDS = 100 as const;
export const MAX_PRODUCT_POSITION_RECORDS = 500 as const;
const BASIS_POINTS_SCALE = 10_000n;

export type WarehouseEvidenceScopeLevel =
  | 'warehouse'
  | 'tenant_aggregate'
  | 'product_aggregate';

export type WarehouseHealthStatus =
  | 'HEALTHY'
  | 'WATCH_QUALIFIED'
  | 'RISK_ELEVATED'
  | 'CRITICAL_RISK'
  | 'NO_STOCK_ON_HAND'
  | 'INSUFFICIENT_DATA'
  | 'UNRELIABLE_EVIDENCE'
  | 'UNCONFIGURED_POLICY'
  | 'INVALID';

export type WarehouseDistributionStatus =
  | 'WITHIN_CONCENTRATION_POLICY'
  | 'HIGH_CONCENTRATION'
  | 'SINGLE_WAREHOUSE_ONLY'
  | 'NO_STOCK_ALL_WAREHOUSES'
  | 'UNCONFIGURED_POLICY'
  | 'NOT_COMPARABLE_UNIT_MISMATCH'
  | 'NOT_COMPARABLE_TIME_SKEW'
  | 'NOT_COMPARABLE_PROVENANCE'
  | 'INSUFFICIENT_DATA';

export type WarehouseRiskSeverity =
  | 'CRITICAL'
  | 'HIGH'
  | 'MEDIUM'
  | 'LOW'
  | 'NONE'
  | 'UNCONFIGURED_POLICY'
  | 'INDETERMINATE';

export type WarehouseDataQualityStatus =
  | 'VALID'
  | 'QUALIFIED'
  | 'INSUFFICIENT_DATA'
  | 'STALE'
  | 'UNRELIABLE_EVIDENCE'
  | 'INVALID';

export type WarehouseEvidenceConfidence =
  | 'HIGH'
  | 'MODERATE'
  | 'LOW'
  | 'UNVERIFIED'
  | 'INVALID';

export enum WarehouseRiskFindingCode {
  MalformedInput = 'WHI_MALFORMED_INPUT',
  UnsafeObjectStructure = 'WHI_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'WHI_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'WHI_STRUCTURE_LIMIT_EXCEEDED',
  InvalidIdentifier = 'WHI_INVALID_IDENTIFIER',
  UntrustedTenantContext = 'WHI_UNTRUSTED_TENANT_CONTEXT',
  UnverifiableTenantIdentity = 'WHI_UNVERIFIABLE_TENANT_IDENTITY',
  CrossTenantEvidence = 'WHI_CROSS_TENANT_EVIDENCE',
  UnverifiableWarehouseReference = 'WHI_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'WHI_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  WarehouseMismatch = 'WHI_WAREHOUSE_MISMATCH',
  ProductMismatch = 'WHI_PRODUCT_MISMATCH',
  UnitMismatch = 'WHI_UNIT_MISMATCH',
  NonWarehouseScopeRejected = 'WHI_NON_WAREHOUSE_SCOPE_REJECTED',
  DuplicateWarehouseEvidence = 'WHI_DUPLICATE_WAREHOUSE_EVIDENCE',
  DuplicateProductEvidence = 'WHI_DUPLICATE_PRODUCT_EVIDENCE',
  ConflictingEvidence = 'WHI_CONFLICTING_EVIDENCE',
  InvalidTimestamp = 'WHI_INVALID_TIMESTAMP',
  FutureDatedEvidence = 'WHI_FUTURE_DATED_EVIDENCE',
  FreshnessUnverifiedNoReferenceTime = 'WHI_FRESHNESS_UNVERIFIED_NO_REF_TIME',
  StaleWarehouseEvidence = 'WHI_STALE_WAREHOUSE_EVIDENCE',
  IncompleteWarehouseEvidence = 'WHI_INCOMPLETE_WAREHOUSE_EVIDENCE',
  MissingWarehouseEvidence = 'WHI_MISSING_WAREHOUSE_EVIDENCE',
  UntrustedAvailabilityProvenance = 'WHI_UNTRUSTED_AVAILABILITY_PROVENANCE',
  InvalidAvailabilitySnapshot = 'WHI_INVALID_AVAILABILITY_SNAPSHOT',
  NegativeStockQuantity = 'WHI_NEGATIVE_STOCK_QUANTITY',
  ExplicitZeroStock = 'WHI_EXPLICIT_ZERO_STOCK',
  LowStockWithoutDemandContext = 'WHI_LOW_STOCK_WITHOUT_DEMAND_CONTEXT',
  ComparisonTimeSkewExceeded = 'WHI_COMPARISON_TIME_SKEW_EXCEEDED',
  ComparisonUnitMismatch = 'WHI_COMPARISON_UNIT_MISMATCH',
  ComparisonProvenanceIncompatible = 'WHI_COMPARISON_PROVENANCE_INCOMPATIBLE',
  HighWarehouseConcentration = 'WHI_HIGH_WAREHOUSE_CONCENTRATION',
  InvalidPolicy = 'WHI_INVALID_POLICY',
  UnconfiguredDistributionPolicy = 'WHI_UNCONFIGURED_DISTRIBUTION_POLICY',
  UnconfiguredHealthPolicy = 'WHI_UNCONFIGURED_HEALTH_POLICY',
  InvalidDownstreamAssessment = 'WHI_INVALID_DOWNSTREAM_ASSESSMENT',
  InactiveWarehouseObserved = 'WHI_INACTIVE_WAREHOUSE_OBSERVED',
  ArithmeticOverflow = 'WHI_ARITHMETIC_OVERFLOW',
}

export interface WarehouseRiskFinding {
  readonly code: WarehouseRiskFindingCode;
  readonly severity: InventoryDataQualitySeverity;
  readonly warehouseId: string | null;
  readonly productId: string | null;
  readonly field: string;
  readonly explanation: string;
  readonly blocksAssessment: boolean;
  readonly sourceRefId: string | null;
}

export interface WarehouseIntelligenceNonClaims {
  readonly isWarehouseRegistryAuthority: false;
  readonly isInventoryAuthority: false;
  readonly isAvailabilityCalculator: false;
  readonly isCapacityOrUtilizationAssessment: false;
  readonly isExpiryClassifier: false;
  readonly isDeadOrExcessCalculator: false;
  readonly isReplenishmentRecommendation: false;
  readonly isRedistributionRecommendation: false;
  readonly isRouteOrFleetIntelligence: false;
  readonly isFinancialValuation: false;
  readonly isPersisted: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const WAREHOUSE_INTELLIGENCE_NON_CLAIMS: WarehouseIntelligenceNonClaims = Object.freeze({
  isWarehouseRegistryAuthority: false,
  isInventoryAuthority: false,
  isAvailabilityCalculator: false,
  isCapacityOrUtilizationAssessment: false,
  isExpiryClassifier: false,
  isDeadOrExcessCalculator: false,
  isReplenishmentRecommendation: false,
  isRedistributionRecommendation: false,
  isRouteOrFleetIntelligence: false,
  isFinancialValuation: false,
  isPersisted: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Input & Policy Contracts
// ---------------------------------------------------------------------------

export interface WarehouseIntelligencePolicy {
  readonly policyId: string;
  readonly policyVersion: string;
  /**
   * Maximum allowable share (in basis points, 1..10000) of a product's
   * comparable multi-warehouse stock held in a single warehouse.
   * Must be `null` when unconfigured — ZERO invented defaults.
   */
  readonly maxSingleWarehouseShareBps: number | null;
  /**
   * Optional maximum allowed timestamp skew (ms) across warehouses when
   * comparing distribution for the same product.
   */
  readonly maxSnapshotTimeSkewMs?: number | null;
  /** Optional explicit freshness max age (ms) evaluated against explicit referenceTime. */
  readonly maxEvidenceAgeMs?: number | null;
  /** Optional count of elevated/high-risk products triggering warehouse RISK_ELEVATED. */
  readonly elevatedRiskProductCountThreshold?: number | null;
  /** Deterministic BigInt rounding mode reused from P3.8.3 (default: HALF_UP). */
  readonly roundingMode?: DemandRoundingMode;
}

export interface WarehouseProductPositionInput {
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Explicit scope tag. Non-warehouse aggregates are rejected. */
  readonly scopeLevel: WarehouseEvidenceScopeLevel;
  /** Option A: Direct structural P3.6 availability snapshot (read-only). */
  readonly p36AvailabilitySnapshot?: P36AvailabilityAuthorityInput | null;
  /** Option B: Validated P3.8.2 evidence snapshot explicitly sourced from P3.6 authority. */
  readonly inventoryEvidence?: {
    readonly snapshot: InventoryEvidenceSnapshot;
    readonly quality: InventoryDataQuality;
  } | null;
  /** Optional validated P3.8.4 StockHealthAssessment (reused read-only). */
  readonly stockHealthAssessment?: StockHealthAssessment | null;
  /** Optional validated P3.8.5 ExpiryRiskAssessment (reused read-only). */
  readonly expiryRiskAssessment?: ExpiryRiskAssessment | null;
  /** Optional validated P3.8.6 DeadStockExcessAssessment (reused read-only). */
  readonly deadStockExcessAssessment?: DeadStockExcessAssessment | null;
  /** Optional validated P3.8.3 DemandProfile (used only to avoid false low-stock alarm). */
  readonly demandProfile?: DemandProfile | null;
}

export interface WarehouseEvidenceInput {
  readonly warehouseId: WarehouseId;
  readonly tenantId: TenantId;
  readonly lifecycleStatus?: WarehouseLifecycleStatus | null;
  readonly evidenceAvailability: EvidenceAvailabilityState;
  readonly sourceSystem?: string | null;
  readonly asOf?: string | null;
  readonly products: readonly WarehouseProductPositionInput[];
}

export interface WarehouseIntelligenceInput {
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly warehouses: readonly WarehouseEvidenceInput[];
  readonly policy?: WarehouseIntelligencePolicy | null;
}

export interface WarehouseIntelligenceOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  /** Explicit ISO-8601 reference time for freshness/future checks (never Date.now()). */
  readonly referenceTime?: string | null;
  readonly allowedFutureSkewMs?: number;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

// ---------------------------------------------------------------------------
// Output Contracts
// ---------------------------------------------------------------------------

export interface WarehouseProductRiskSummary {
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly availabilityBasis:
    | 'p36_authority_snapshot'
    | 'p382_evidence_p36_sourced'
    | 'p384_stock_health_assessment'
    | 'unavailable';
  readonly availableQuantity: NormalizedEvidenceQuantity | null;
  readonly observedAtUtc: string | null;
  readonly sourceSystem: string | null;
  readonly sourceRefId: string | null;
  readonly hasDemandSupport: boolean;
  readonly stockHealthStatus: StockHealthAssessment['healthStatus'] | null;
  readonly stockoutRiskLevel: StockHealthAssessment['stockoutRisk']['riskLevel'] | null;
  readonly expiryRiskSeverity: ExpiryRiskAssessment['overallRiskSeverity'] | null;
  readonly deadStockStatus: DeadStockExcessAssessment['deadStock']['status'] | null;
  readonly excessInventoryStatus: DeadStockExcessAssessment['excessInventory']['status'] | null;
  readonly isReusedWithoutRecalculation: true;
  readonly isLowStockWithoutDemandSupport: boolean;
}

export interface WarehouseHealthAssessment {
  readonly schemaVersion: typeof WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION;
  readonly warehouseId: WarehouseId;
  readonly tenantId: TenantId;
  readonly lifecycleStatus: WarehouseLifecycleStatus | null;
  readonly evidenceAvailability: EvidenceAvailabilityState;
  readonly healthStatus: WarehouseHealthStatus;
  readonly riskSeverity: WarehouseRiskSeverity;
  readonly dataQualityStatus: WarehouseDataQualityStatus;
  readonly evidenceConfidence: WarehouseEvidenceConfidence;
  readonly productCount: number;
  readonly quantifiedProductCount: number;
  readonly missingQuantityProductCount: number;
  readonly explicitZeroProductCount: number;
  readonly criticalStockoutProductCount: number;
  readonly lowStockProductCount: number;
  readonly lowStockWithoutDemandCount: number;
  readonly expiryRiskProductCount: number;
  readonly deadStockProductCount: number;
  readonly excessStockProductCount: number;
  readonly asOfUtc: string | null;
  readonly productSummaries: readonly WarehouseProductRiskSummary[];
  /** Always false: physical capacity/utilization/occupancy are never inferred. */
  readonly isCapacityAssessed: false;
  readonly rationale: string;
}

export interface WarehouseDistributionSlice {
  readonly warehouseId: WarehouseId;
  readonly availableQuantity: NormalizedEvidenceQuantity;
  readonly shareBps: number;
  readonly observedAtUtc: string | null;
  readonly sourceSystem: string | null;
  readonly exceedsPolicyThreshold: boolean | null;
}

export interface WarehouseDistributionAssessment {
  readonly schemaVersion: typeof WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId | null;
  readonly status: WarehouseDistributionStatus;
  readonly riskSeverity: WarehouseRiskSeverity;
  readonly dataQualityStatus: WarehouseDataQualityStatus;
  readonly evidenceConfidence: WarehouseEvidenceConfidence;
  readonly comparableWarehouseCount: number;
  readonly excludedWarehouseCount: number;
  readonly totalComparableQuantity: NormalizedEvidenceQuantity | null;
  readonly maxWarehouseShareBps: number | null;
  readonly dominantWarehouseId: WarehouseId | null;
  readonly appliedMaxSingleWarehouseShareBps: number | null;
  readonly maxObservedTimeSkewMs: number | null;
  readonly slices: readonly WarehouseDistributionSlice[];
  readonly roundingMode: DemandRoundingMode;
  readonly rationale: string;
}

export interface WarehouseIntelligenceSummary {
  readonly schemaVersion: typeof WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION;
  readonly algorithmVersion: typeof WAREHOUSE_INTELLIGENCE_ALGORITHM_VERSION;
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly policyStatus: 'CONFIGURED' | 'PARTIAL_UNCONFIGURED' | 'UNCONFIGURED' | 'INVALID';
  readonly appliedPolicyRef: {
    readonly policyId: string;
    readonly policyVersion: string;
    readonly maxSingleWarehouseShareBps: number | null;
    readonly maxSnapshotTimeSkewMs: number | null;
    readonly maxEvidenceAgeMs: number | null;
    readonly elevatedRiskProductCountThreshold: number | null;
    readonly roundingMode: DemandRoundingMode;
  } | null;
  readonly overallRiskSeverity: WarehouseRiskSeverity;
  readonly overallDataQualityStatus: WarehouseDataQualityStatus;
  readonly overallEvidenceConfidence: WarehouseEvidenceConfidence;
  readonly warehouseCount: number;
  readonly assessedWarehouseCount: number;
  readonly missingWarehouseCount: number;
  readonly comparableProductCount: number;
  readonly warehouseAssessments: readonly WarehouseHealthAssessment[];
  readonly distributionAssessments: readonly WarehouseDistributionAssessment[];
  readonly severityCounts: Readonly<Record<InventoryDataQualitySeverity, number>>;
  readonly findings: readonly WarehouseRiskFinding[];
  readonly truncatedFindingCount: number;
  readonly limitations: readonly string[];
  readonly nonClaims: WarehouseIntelligenceNonClaims;
}

export interface WarehouseIntelligenceResult {
  readonly ok: boolean;
  readonly summary: WarehouseIntelligenceSummary | null;
  readonly overallDataQualityStatus: WarehouseDataQualityStatus;
  readonly overallEvidenceConfidence: WarehouseEvidenceConfidence;
  readonly findings: readonly WarehouseRiskFinding[];
  readonly truncatedFindingCount: number;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (No Floats, No Getters, No Mutation, No Date.now())
// ---------------------------------------------------------------------------

const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set(Object.values(DemandRoundingMode));
const VALID_AVAILABILITY_STATES: ReadonlySet<string> = new Set(Object.values(EvidenceAvailabilityState));
const VALID_LIFECYCLE_STATUSES: ReadonlySet<string> = new Set(Object.values(WarehouseLifecycleStatus));
const VALID_SCOPE_LEVELS: ReadonlySet<string> = new Set<string>([
  'warehouse',
  'tenant_aggregate',
  'product_aggregate',
]);

const SEVERITY_RANK: Readonly<Record<InventoryDataQualitySeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

const RISK_RANK: Readonly<Record<WarehouseRiskSeverity, number>> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
  INDETERMINATE: 4,
  UNCONFIGURED_POLICY: 5,
  NONE: 6,
};

const QUALITY_RANK: Readonly<Record<WarehouseDataQualityStatus, number>> = {
  INVALID: 0,
  UNRELIABLE_EVIDENCE: 1,
  STALE: 2,
  INSUFFICIENT_DATA: 3,
  QUALIFIED: 4,
  VALID: 5,
};

const CONFIDENCE_RANK: Readonly<Record<WarehouseEvidenceConfidence, number>> = {
  INVALID: 0,
  LOW: 1,
  UNVERIFIED: 2,
  MODERATE: 3,
  HIGH: 4,
};

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) deepFreeze(item, seen);
  } else {
    for (const key of Object.keys(obj)) {
      deepFreeze((obj as Record<string, unknown>)[key], seen);
    }
  }
  return Object.freeze(value);
}

function isPlainObjectSafe(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function readOwnDataProp(
  obj: Record<string, unknown>,
  key: string,
): { readonly present: boolean; readonly safe: boolean; readonly value: unknown } {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc) return { present: false, safe: true, value: undefined };
  if (typeof desc.get === 'function' || typeof desc.set === 'function') {
    return { present: true, safe: false, value: undefined };
  }
  return { present: true, safe: true, value: desc.value };
}

function scanObjectSafety(
  value: unknown,
  path: string,
  depth: number,
  state: { nodes: number; readonly maxDepth: number; readonly maxCollection: number; readonly maxNodes: number },
  findings: WarehouseRiskFinding[],
  activeStack = new WeakSet<object>(),
): void {
  if (value === null || typeof value !== 'object') return;
  const obj = value as object;
  if (activeStack.has(obj)) {
    findings.push({
      code: WarehouseRiskFindingCode.UnsafeObjectStructure,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: path,
      explanation: 'Cyclic object reference detected in input payload.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return;
  }
  if (depth > state.maxDepth) {
    findings.push({
      code: WarehouseRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: path,
      explanation: `Nesting depth exceeded maximum limit of ${state.maxDepth}.`,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return;
  }
  state.nodes++;
  if (state.nodes > state.maxNodes) {
    findings.push({
      code: WarehouseRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: path,
      explanation: `Total node count exceeded maximum limit of ${state.maxNodes}.`,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return;
  }

  activeStack.add(obj);
  try {
    if (Array.isArray(obj)) {
      if (obj.length > state.maxCollection) {
        findings.push({
          code: WarehouseRiskFindingCode.StructureLimitExceeded,
          severity: 'critical',
          warehouseId: null,
          productId: null,
          field: path,
          explanation: `Array length ${obj.length} exceeded maximum limit of ${state.maxCollection}.`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return;
      }
      for (let i = 0; i < obj.length; i++) {
        const desc = Object.getOwnPropertyDescriptor(obj, String(i));
        if (!desc) continue;
        if (typeof desc.get === 'function' || typeof desc.set === 'function') {
          findings.push({
            code: WarehouseRiskFindingCode.UnsafeObjectStructure,
            severity: 'critical',
            warehouseId: null,
            productId: null,
            field: `${path}[${i}]`,
            explanation: 'Accessor property (getter/setter) is forbidden on untrusted input.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          continue;
        }
        scanObjectSafety(desc.value, `${path}[${i}]`, depth + 1, state, findings, activeStack);
      }
      return;
    }

    if (!isPlainObjectSafe(obj)) {
      findings.push({
        code: WarehouseRiskFindingCode.UnsafeObjectStructure,
        severity: 'critical',
        warehouseId: null,
        productId: null,
        field: path,
        explanation: 'Only plain JSON-like objects are accepted (class instances, Dates, Maps, Sets rejected).',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return;
    }

    const keys = Object.getOwnPropertyNames(obj);
    if (keys.length > state.maxCollection) {
      findings.push({
        code: WarehouseRiskFindingCode.StructureLimitExceeded,
        severity: 'critical',
        warehouseId: null,
        productId: null,
        field: path,
        explanation: `Object key count ${keys.length} exceeded maximum limit of ${state.maxCollection}.`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return;
    }
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        findings.push({
          code: WarehouseRiskFindingCode.PrototypePollutionKey,
          severity: 'critical',
          warehouseId: null,
          productId: null,
          field: `${path}.${key}`,
          explanation: `Forbidden prototype-pollution key "${key}" rejected.`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        findings.push({
          code: WarehouseRiskFindingCode.UnsafeObjectStructure,
          severity: 'critical',
          warehouseId: null,
          productId: null,
          field: `${path}.${key}`,
          explanation: 'Accessor property (getter/setter) is forbidden on untrusted input.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        continue;
      }
      scanObjectSafety(desc.value, `${path}.${key}`, depth + 1, state, findings, activeStack);
    }
  } finally {
    // Allow immutable shared singletons while rejecting genuine cyclic graphs.
    activeStack.delete(obj);
  }
}

function toNormalizedQty(value: bigint): NormalizedEvidenceQuantity | null {
  if (value < 0n || value > MAX_INVENTORY_SCALED_QUANTITY) return null;
  const scaled = value as ScaledQuantity;
  return Object.freeze({
    scaledInteger: serializeScaledQuantity(scaled),
    scale: QUANTITY_SCALE,
    decimalString: scaledQuantityToString(scaled),
    isExplicitZero: value === 0n,
  });
}

function worstRisk(values: readonly WarehouseRiskSeverity[]): WarehouseRiskSeverity {
  let best: WarehouseRiskSeverity = 'NONE';
  for (const v of values) {
    if (RISK_RANK[v] < RISK_RANK[best]) best = v;
  }
  return best;
}

function worstQuality(values: readonly WarehouseDataQualityStatus[]): WarehouseDataQualityStatus {
  let best: WarehouseDataQualityStatus = 'VALID';
  for (const v of values) {
    if (QUALITY_RANK[v] < QUALITY_RANK[best]) best = v;
  }
  return best;
}

function worstConfidence(values: readonly WarehouseEvidenceConfidence[]): WarehouseEvidenceConfidence {
  let best: WarehouseEvidenceConfidence = 'HIGH';
  for (const v of values) {
    if (CONFIDENCE_RANK[v] < CONFIDENCE_RANK[best]) best = v;
  }
  return best;
}

function sortAndCapFindings(
  rawFindings: readonly WarehouseRiskFinding[],
): { readonly findings: readonly WarehouseRiskFinding[]; readonly truncatedCount: number } {
  const dedup = new Map<string, WarehouseRiskFinding>();
  for (const f of rawFindings) {
    const key = JSON.stringify([f.code, f.severity, f.warehouseId, f.productId, f.field, f.sourceRefId, f.explanation]);
    dedup.set(key, f);
  }
  const sorted = [...dedup.values()].sort((a, b) => {
    const sr = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sr !== 0) return sr;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    const aw = a.warehouseId ?? '';
    const bw = b.warehouseId ?? '';
    if (aw !== bw) return aw < bw ? -1 : 1;
    const ap = a.productId ?? '';
    const bp = b.productId ?? '';
    if (ap !== bp) return ap < bp ? -1 : 1;
    if (a.field !== b.field) return a.field < b.field ? -1 : 1;
    return a.explanation < b.explanation ? -1 : a.explanation > b.explanation ? 1 : 0;
  });
  if (sorted.length <= MAX_DATA_QUALITY_FINDINGS) {
    return { findings: Object.freeze(sorted), truncatedCount: 0 };
  }
  return {
    findings: Object.freeze(sorted.slice(0, MAX_DATA_QUALITY_FINDINGS)),
    truncatedCount: sorted.length - MAX_DATA_QUALITY_FINDINGS,
  };
}

function countSeverities(rawFindings: readonly WarehouseRiskFinding[]): Record<InventoryDataQualitySeverity, number> {
  const counts = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const f of rawFindings) counts[f.severity]++;
  return counts;
}

interface ParsedPolicy {
  readonly status: 'CONFIGURED' | 'PARTIAL_UNCONFIGURED' | 'UNCONFIGURED' | 'INVALID';
  readonly policyId: string | null;
  readonly policyVersion: string | null;
  readonly maxSingleWarehouseShareBps: number | null;
  readonly maxSnapshotTimeSkewMs: number | null;
  readonly maxEvidenceAgeMs: number | null;
  readonly elevatedRiskProductCountThreshold: number | null;
  readonly roundingMode: DemandRoundingMode;
}

function parsePolicy(rawPolicy: unknown, findings: WarehouseRiskFinding[]): ParsedPolicy {
  const empty: ParsedPolicy = {
    status: 'UNCONFIGURED',
    policyId: null,
    policyVersion: null,
    maxSingleWarehouseShareBps: null,
    maxSnapshotTimeSkewMs: null,
    maxEvidenceAgeMs: null,
    elevatedRiskProductCountThreshold: null,
    roundingMode: DemandRoundingMode.HalfUp,
  };
  if (rawPolicy === undefined || rawPolicy === null) return empty;
  if (!isPlainObjectSafe(rawPolicy)) {
    findings.push({
      code: WarehouseRiskFindingCode.InvalidPolicy,
      severity: 'error',
      warehouseId: null,
      productId: null,
      field: 'policy',
      explanation: 'policy must be a plain object when provided.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return { ...empty, status: 'INVALID' };
  }

  let invalid = false;
  const pIdRes = validateBatchIdentifierStrict(readOwnDataProp(rawPolicy, 'policyId').value, 'policy.policyId');
  const pVerRes = validateBatchIdentifierStrict(readOwnDataProp(rawPolicy, 'policyVersion').value, 'policy.policyVersion');
  if (!pIdRes.valid || !pVerRes.valid) {
    invalid = true;
    findings.push({
      code: WarehouseRiskFindingCode.InvalidPolicy,
      severity: 'error',
      warehouseId: null,
      productId: null,
      field: 'policy',
      explanation: 'policyId and policyVersion must be valid non-empty identifiers.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const rawShare = readOwnDataProp(rawPolicy, 'maxSingleWarehouseShareBps').value;
  let maxSingleWarehouseShareBps: number | null = null;
  if (rawShare !== null && rawShare !== undefined) {
    if (typeof rawShare !== 'number' || !Number.isInteger(rawShare) || rawShare < 1 || rawShare > 10_000) {
      invalid = true;
      findings.push({
        code: WarehouseRiskFindingCode.InvalidPolicy,
        severity: 'error',
        warehouseId: null,
        productId: null,
        field: 'policy.maxSingleWarehouseShareBps',
        explanation: 'maxSingleWarehouseShareBps must be an integer between 1 and 10000 or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      maxSingleWarehouseShareBps = rawShare;
    }
  }

  const rawSkew = readOwnDataProp(rawPolicy, 'maxSnapshotTimeSkewMs').value;
  let maxSnapshotTimeSkewMs: number | null = null;
  if (rawSkew !== null && rawSkew !== undefined) {
    if (typeof rawSkew !== 'number' || !Number.isFinite(rawSkew) || rawSkew < 0) {
      invalid = true;
      findings.push({
        code: WarehouseRiskFindingCode.InvalidPolicy,
        severity: 'error',
        warehouseId: null,
        productId: null,
        field: 'policy.maxSnapshotTimeSkewMs',
        explanation: 'maxSnapshotTimeSkewMs must be a finite non-negative number or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      maxSnapshotTimeSkewMs = rawSkew;
    }
  }

  const rawMaxAge = readOwnDataProp(rawPolicy, 'maxEvidenceAgeMs').value;
  let maxEvidenceAgeMs: number | null = null;
  if (rawMaxAge !== null && rawMaxAge !== undefined) {
    if (typeof rawMaxAge !== 'number' || !Number.isFinite(rawMaxAge) || rawMaxAge < 0) {
      invalid = true;
      findings.push({
        code: WarehouseRiskFindingCode.InvalidPolicy,
        severity: 'error',
        warehouseId: null,
        productId: null,
        field: 'policy.maxEvidenceAgeMs',
        explanation: 'maxEvidenceAgeMs must be a finite non-negative number or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      maxEvidenceAgeMs = rawMaxAge;
    }
  }

  const rawElevated = readOwnDataProp(rawPolicy, 'elevatedRiskProductCountThreshold').value;
  let elevatedRiskProductCountThreshold: number | null = null;
  if (rawElevated !== null && rawElevated !== undefined) {
    if (typeof rawElevated !== 'number' || !Number.isInteger(rawElevated) || rawElevated < 1) {
      invalid = true;
      findings.push({
        code: WarehouseRiskFindingCode.InvalidPolicy,
        severity: 'error',
        warehouseId: null,
        productId: null,
        field: 'policy.elevatedRiskProductCountThreshold',
        explanation: 'elevatedRiskProductCountThreshold must be a positive integer or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      elevatedRiskProductCountThreshold = rawElevated;
    }
  }

  const rawRound = readOwnDataProp(rawPolicy, 'roundingMode').value;
  let roundingMode = DemandRoundingMode.HalfUp;
  if (rawRound !== undefined) {
    if (typeof rawRound !== 'string' || !VALID_ROUNDING_MODES.has(rawRound)) {
      invalid = true;
      findings.push({
        code: WarehouseRiskFindingCode.InvalidPolicy,
        severity: 'error',
        warehouseId: null,
        productId: null,
        field: 'policy.roundingMode',
        explanation: `Unsupported roundingMode "${String(rawRound)}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      roundingMode = rawRound as DemandRoundingMode;
    }
  }

  if (invalid) return { ...empty, status: 'INVALID' };
  const hasDist = maxSingleWarehouseShareBps !== null;
  const hasHealth = elevatedRiskProductCountThreshold !== null;
  return {
    status: hasDist && hasHealth ? 'CONFIGURED' : hasDist || hasHealth ? 'PARTIAL_UNCONFIGURED' : 'UNCONFIGURED',
    policyId: pIdRes.valid ? pIdRes.value : null,
    policyVersion: pVerRes.valid ? pVerRes.value : null,
    maxSingleWarehouseShareBps,
    maxSnapshotTimeSkewMs,
    maxEvidenceAgeMs,
    elevatedRiskProductCountThreshold,
    roundingMode,
  };
}

// ---------------------------------------------------------------------------
// Primary Pure Engine
// ---------------------------------------------------------------------------

interface ComparableProductEntry {
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly availableQtyScaled: bigint;
  readonly observedAtMs: number | null;
  readonly observedAtUtc: string | null;
  readonly sourceSystem: string | null;
  readonly isStale: boolean;
  readonly isIncomplete: boolean;
  readonly isReliable: boolean;
}

/**
 * Pure, deterministic, read-only warehouse intelligence engine.
 * Zero system clock reads, zero DB/network/env access, zero mutation,
 * zero duplicate availability/expiry/dead-stock/demand calculations.
 */
export function evaluateWarehouseIntelligence(
  rawInput: unknown,
  options: WarehouseIntelligenceOptions = {},
): WarehouseIntelligenceResult {
  const findings: WarehouseRiskFinding[] = [];
  const limitations: string[] = [
    'Read-only advisory assessment; does not replace P3.6 warehouse registry, access control, or availability authorities.',
    'Does not infer physical capacity, utilization, storage occupancy, or route/fleet constraints.',
    'Does not issue replenishment, purchase, transfer, or redistribution recommendations.',
    'Warehouse distribution comparisons require compatible units, scope, evaluation time, and trusted provenance.',
  ];

  const failEarly = (
    status: WarehouseDataQualityStatus = 'INVALID',
    confidence: WarehouseEvidenceConfidence = 'INVALID',
  ): WarehouseIntelligenceResult => {
    const { findings: sorted, truncatedCount } = sortAndCapFindings(findings);
    return {
      ok: false,
      summary: null,
      overallDataQualityStatus: status,
      overallEvidenceConfidence: confidence,
      findings: sorted,
      truncatedFindingCount: truncatedCount,
    };
  };

  // 1. Structural safety scan
  if (!isPlainObjectSafe(rawInput)) {
    findings.push({
      code: WarehouseRiskFindingCode.MalformedInput,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: 'input',
      explanation: 'Evaluation input must be a plain object.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }

  scanObjectSafety(
    rawInput,
    'input',
    0,
    {
      nodes: 0,
      maxDepth: options.maxNestingDepth ?? MAX_EVIDENCE_NESTING_DEPTH,
      maxCollection: options.maxCollectionSize ?? Math.max(MAX_EVIDENCE_COLLECTION_SIZE, MAX_PRODUCT_POSITION_RECORDS),
      maxNodes: options.maxTotalNodes ?? Math.max(MAX_EVIDENCE_TOTAL_NODES, 20_000),
    },
    findings,
  );
  if (
    findings.some(
      (f) =>
        f.code === WarehouseRiskFindingCode.PrototypePollutionKey ||
        f.code === WarehouseRiskFindingCode.UnsafeObjectStructure ||
        f.code === WarehouseRiskFindingCode.StructureLimitExceeded,
    )
  ) {
    return failEarly();
  }

  const raw = rawInput as Record<string, unknown>;

  // 2. Explicit reference time (never Date.now())
  let refTime: NormalizedTimestamp | null = null;
  if (options.referenceTime !== undefined && options.referenceTime !== null) {
    const rt = parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime');
    if (!rt.valid) {
      findings.push({
        code: WarehouseRiskFindingCode.InvalidTimestamp,
        severity: 'error',
        warehouseId: null,
        productId: null,
        field: 'options.referenceTime',
        explanation: rt.explanation,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      refTime = rt.value;
    }
  }
  const allowedFutureSkewMs =
    typeof options.allowedFutureSkewMs === 'number' &&
    Number.isFinite(options.allowedFutureSkewMs) &&
    options.allowedFutureSkewMs >= 0
      ? options.allowedFutureSkewMs
      : 0;

  if (!refTime) {
    findings.push({
      code: WarehouseRiskFindingCode.FreshnessUnverifiedNoReferenceTime,
      severity: 'warning',
      warehouseId: null,
      productId: null,
      field: 'options.referenceTime',
      explanation: 'No explicit referenceTime supplied; freshness and future-date checks are unverified.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  }

  // 3. Core identity & trusted auth_token TenantContext
  const assessmentIdRes = validateBatchIdentifierStrict(
    readOwnDataProp(raw, 'assessmentId').value,
    'input.assessmentId',
  );
  if (!assessmentIdRes.valid) {
    findings.push({
      code: WarehouseRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      warehouseId: null,
      productId: null,
      field: 'input.assessmentId',
      explanation: assessmentIdRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const trustedCtx = options.trustedTenantContext ?? null;
  let trustedTenantId: TenantId | null = null;
  if (!trustedCtx) {
    findings.push({
      code: WarehouseRiskFindingCode.UnverifiableTenantIdentity,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: 'options.trustedTenantContext',
      explanation: 'Trusted auth_token TenantContext is required.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (trustedCtx.source !== 'auth_token') {
    findings.push({
      code: WarehouseRiskFindingCode.UntrustedTenantContext,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: 'options.trustedTenantContext.source',
      explanation: `TenantContext source "${trustedCtx.source}" is untrusted; expected "auth_token".`,
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else {
    const tcRes = validateBatchIdentifierStrict(trustedCtx.tenantId, 'trustedTenantContext.tenantId');
    if (!tcRes.valid) {
      findings.push({
        code: WarehouseRiskFindingCode.UntrustedTenantContext,
        severity: 'critical',
        warehouseId: null,
        productId: null,
        field: 'options.trustedTenantContext.tenantId',
        explanation: tcRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      trustedTenantId = tcRes.value as TenantId;
    }
  }

  const tenantRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'tenantId').value, 'input.tenantId');
  const tenantId = tenantRes.valid ? (tenantRes.value as TenantId) : null;
  if (!tenantRes.valid) {
    findings.push({
      code: WarehouseRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      warehouseId: null,
      productId: null,
      field: 'input.tenantId',
      explanation: tenantRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (trustedTenantId && tenantId !== trustedTenantId) {
    findings.push({
      code: WarehouseRiskFindingCode.CrossTenantEvidence,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: 'input.tenantId',
      explanation: `Payload tenantId "${tenantId}" does not match trusted tenant "${trustedTenantId}".`,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  // 4. Policy validation (zero invented defaults)
  const policy = parsePolicy(readOwnDataProp(raw, 'policy').value, findings);

  // 5. Warehouses array guard
  const rawWarehouses = readOwnDataProp(raw, 'warehouses').value;
  if (!Array.isArray(rawWarehouses)) {
    findings.push({
      code: WarehouseRiskFindingCode.MalformedInput,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: 'input.warehouses',
      explanation: 'warehouses must be an array.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }
  if (rawWarehouses.length > MAX_WAREHOUSE_RECORDS) {
    findings.push({
      code: WarehouseRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
      warehouseId: null,
      productId: null,
      field: 'input.warehouses',
      explanation: `warehouses length (${rawWarehouses.length}) exceeds maximum limit of ${MAX_WAREHOUSE_RECORDS}.`,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }

  if (findings.some((f) => f.blocksAssessment)) {
    return failEarly();
  }

  const safeTenantId = tenantId!;
  const safeAssessmentId = assessmentIdRes.valid ? assessmentIdRes.value : '';
  const grant = options.warehouseAccessGrant;
  const baseFreshnessDegraded = refTime === null;

  // 6. Process each warehouse deterministically
  const seenWarehouseIds = new Set<string>();
  const warehouseAssessments: WarehouseHealthAssessment[] = [];
  const entriesByProduct = new Map<string, ComparableProductEntry[]>();
  let totalProductsProcessed = 0;

  for (let wi = 0; wi < rawWarehouses.length; wi++) {
    const rawWh = rawWarehouses[wi];
    const whPath = `input.warehouses[${wi}]`;
    if (!isPlainObjectSafe(rawWh)) {
      findings.push({
        code: WarehouseRiskFindingCode.MalformedInput,
        severity: 'error',
        warehouseId: null,
        productId: null,
        field: whPath,
        explanation: 'Each warehouse entry must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }

    const whIdRes = validateBatchIdentifierStrict(readOwnDataProp(rawWh, 'warehouseId').value, `${whPath}.warehouseId`);
    if (!whIdRes.valid) {
      findings.push({
        code: WarehouseRiskFindingCode.InvalidIdentifier,
        severity: 'error',
        warehouseId: null,
        productId: null,
        field: `${whPath}.warehouseId`,
        explanation: whIdRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const whId = whIdRes.value as WarehouseId;

    if (seenWarehouseIds.has(whId)) {
      findings.push({
        code: WarehouseRiskFindingCode.DuplicateWarehouseEvidence,
        severity: 'critical',
        warehouseId: whId,
        productId: null,
        field: `${whPath}.warehouseId`,
        explanation: `Duplicate warehouse evidence entry for warehouse "${whId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    seenWarehouseIds.add(whId);

    const whTenant = readOwnDataProp(rawWh, 'tenantId').value;
    if (whTenant !== safeTenantId) {
      findings.push({
        code: WarehouseRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        warehouseId: whId,
        productId: null,
        field: `${whPath}.tenantId`,
        explanation: `Warehouse "${whId}" tenantId "${String(whTenant)}" does not match trusted tenant "${safeTenantId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }

    // MW-GAP-10 fail-closed warehouse access grant check
    if (!grant || grant.status === 'unavailable') {
      findings.push({
        code: WarehouseRiskFindingCode.UnverifiableWarehouseReference,
        severity: 'warning',
        warehouseId: whId,
        productId: null,
        field: `${whPath}.warehouseId`,
        explanation: `Warehouse "${whId}" cannot be authoritatively verified (MW-GAP-10 / grant unavailable).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    if (grant.tenantId !== safeTenantId) {
      findings.push({
        code: WarehouseRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        warehouseId: whId,
        productId: null,
        field: 'options.warehouseAccessGrant.tenantId',
        explanation: 'Warehouse access grant belongs to a different tenant.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    if (!grant.allowedWarehouseIds.includes(whId)) {
      findings.push({
        code: WarehouseRiskFindingCode.UnauthorizedWarehouseReference,
        severity: 'critical',
        warehouseId: whId,
        productId: null,
        field: `${whPath}.warehouseId`,
        explanation: `Warehouse "${whId}" is outside authorized warehouse access grant.`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }

    const rawLife = readOwnDataProp(rawWh, 'lifecycleStatus').value;
    let lifecycleStatus: WarehouseLifecycleStatus | null = null;
    if (rawLife !== undefined && rawLife !== null) {
      if (typeof rawLife !== 'string' || !VALID_LIFECYCLE_STATUSES.has(rawLife)) {
        findings.push({
          code: WarehouseRiskFindingCode.InvalidIdentifier,
          severity: 'error',
          warehouseId: whId,
          productId: null,
          field: `${whPath}.lifecycleStatus`,
          explanation: `Invalid WarehouseLifecycleStatus "${String(rawLife)}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      lifecycleStatus = rawLife as WarehouseLifecycleStatus;
      if (lifecycleStatus === WarehouseLifecycleStatus.Inactive) {
        findings.push({
          code: WarehouseRiskFindingCode.InactiveWarehouseObserved,
          severity: 'info',
          warehouseId: whId,
          productId: null,
          field: `${whPath}.lifecycleStatus`,
          explanation: `Warehouse "${whId}" has lifecycleStatus "inactive".`,
          blocksAssessment: false,
          sourceRefId: null,
        });
      }
    }

    const rawAvailState = readOwnDataProp(rawWh, 'evidenceAvailability').value;
    if (typeof rawAvailState !== 'string' || !VALID_AVAILABILITY_STATES.has(rawAvailState)) {
      findings.push({
        code: WarehouseRiskFindingCode.MalformedInput,
        severity: 'error',
        warehouseId: whId,
        productId: null,
        field: `${whPath}.evidenceAvailability`,
        explanation: `Invalid evidenceAvailability "${String(rawAvailState)}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const evidenceAvailability = rawAvailState as EvidenceAvailabilityState;

    let whAsOfUtc: string | null = null;
    let whAsOfMs: number | null = null;
    let whStale = false;
    const rawAsOf = readOwnDataProp(rawWh, 'asOf').value;
    if (rawAsOf !== undefined && rawAsOf !== null) {
      const tsRes = parseStrictIsoTimestamp(rawAsOf, `${whPath}.asOf`);
      if (!tsRes.valid) {
        findings.push({
          code: WarehouseRiskFindingCode.InvalidTimestamp,
          severity: 'error',
          warehouseId: whId,
          productId: null,
          field: `${whPath}.asOf`,
          explanation: tsRes.explanation,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      whAsOfUtc = tsRes.value.utc;
      whAsOfMs = tsRes.value.epochMs;
      if (refTime && whAsOfMs > refTime.epochMs + allowedFutureSkewMs) {
        findings.push({
          code: WarehouseRiskFindingCode.FutureDatedEvidence,
          severity: 'error',
          warehouseId: whId,
          productId: null,
          field: `${whPath}.asOf`,
          explanation: `Warehouse asOf (${whAsOfUtc}) is future-dated relative to referenceTime (${refTime.utc}).`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (refTime && policy.maxEvidenceAgeMs !== null && refTime.epochMs - whAsOfMs > policy.maxEvidenceAgeMs) {
        whStale = true;
        findings.push({
          code: WarehouseRiskFindingCode.StaleWarehouseEvidence,
          severity: 'warning',
          warehouseId: whId,
          productId: null,
          field: `${whPath}.asOf`,
          explanation: `Warehouse evidence age (${refTime.epochMs - whAsOfMs}ms) exceeds maxEvidenceAgeMs (${policy.maxEvidenceAgeMs}ms).`,
          blocksAssessment: false,
          sourceRefId: null,
        });
      }
    }

    if (evidenceAvailability !== EvidenceAvailabilityState.Present) {
      findings.push({
        code: WarehouseRiskFindingCode.MissingWarehouseEvidence,
        severity: 'warning',
        warehouseId: whId,
        productId: null,
        field: `${whPath}.evidenceAvailability`,
        explanation: `Warehouse "${whId}" evidence is "${evidenceAvailability}" (never treated as zero stock).`,
        blocksAssessment: false,
        sourceRefId: null,
      });
      warehouseAssessments.push({
        schemaVersion: WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
        warehouseId: whId,
        tenantId: safeTenantId,
        lifecycleStatus,
        evidenceAvailability,
        healthStatus: 'INSUFFICIENT_DATA',
        riskSeverity: 'INDETERMINATE',
        dataQualityStatus: 'INSUFFICIENT_DATA',
        evidenceConfidence: 'LOW',
        productCount: 0,
        quantifiedProductCount: 0,
        missingQuantityProductCount: 0,
        explicitZeroProductCount: 0,
        criticalStockoutProductCount: 0,
        lowStockProductCount: 0,
        lowStockWithoutDemandCount: 0,
        expiryRiskProductCount: 0,
        deadStockProductCount: 0,
        excessStockProductCount: 0,
        asOfUtc: whAsOfUtc,
        productSummaries: Object.freeze([]),
        isCapacityAssessed: false,
        rationale: `Warehouse evidence state is "${evidenceAvailability}"; zero stock is NOT inferred.`,
      });
      continue;
    }

    const rawProducts = readOwnDataProp(rawWh, 'products').value;
    if (!Array.isArray(rawProducts)) {
      findings.push({
        code: WarehouseRiskFindingCode.MalformedInput,
        severity: 'error',
        warehouseId: whId,
        productId: null,
        field: `${whPath}.products`,
        explanation: 'products must be an array.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }

    const seenProductsInWh = new Set<string>();
    const productSummaries: WarehouseProductRiskSummary[] = [];
    let whUnreliable = false;
    let whIncomplete = false;
    let quantifiedProductCount = 0;
    let missingQuantityProductCount = 0;
    let explicitZeroProductCount = 0;
    let criticalStockoutProductCount = 0;
    let lowStockProductCount = 0;
    let lowStockWithoutDemandCount = 0;
    let expiryRiskProductCount = 0;
    let deadStockProductCount = 0;
    let excessStockProductCount = 0;

    for (let pi = 0; pi < rawProducts.length; pi++) {
      totalProductsProcessed++;
      if (totalProductsProcessed > MAX_PRODUCT_POSITION_RECORDS) {
        findings.push({
          code: WarehouseRiskFindingCode.StructureLimitExceeded,
          severity: 'critical',
          warehouseId: whId,
          productId: null,
          field: `${whPath}.products[${pi}]`,
          explanation: `Total product position records exceeded maximum limit of ${MAX_PRODUCT_POSITION_RECORDS}.`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const rawPos = rawProducts[pi];
      const posPath = `${whPath}.products[${pi}]`;
      if (!isPlainObjectSafe(rawPos)) {
        findings.push({
          code: WarehouseRiskFindingCode.MalformedInput,
          severity: 'error',
          warehouseId: whId,
          productId: null,
          field: posPath,
          explanation: 'Product position entry must be a plain object.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }

      const posWh = readOwnDataProp(rawPos, 'warehouseId').value;
      const prodRes = validateBatchIdentifierStrict(readOwnDataProp(rawPos, 'productId').value, `${posPath}.productId`);
      const unitRes = validateBatchIdentifierStrict(readOwnDataProp(rawPos, 'baseUnitId').value, `${posPath}.baseUnitId`);
      const scopeLevel = readOwnDataProp(rawPos, 'scopeLevel').value;

      if (!prodRes.valid || !unitRes.valid) {
        findings.push({
          code: WarehouseRiskFindingCode.InvalidIdentifier,
          severity: 'error',
          warehouseId: whId,
          productId: null,
          field: posPath,
          explanation: 'productId and baseUnitId must be valid identifiers.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const prodId = prodRes.value as ProductId;
      const unitId = unitRes.value as UnitId;

      if (posWh !== whId) {
        findings.push({
          code: WarehouseRiskFindingCode.WarehouseMismatch,
          severity: 'critical',
          warehouseId: whId,
          productId: prodId,
          field: `${posPath}.warehouseId`,
          explanation: `Product position warehouseId "${String(posWh)}" does not match parent warehouse "${whId}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (typeof scopeLevel !== 'string' || !VALID_SCOPE_LEVELS.has(scopeLevel)) {
        findings.push({
          code: WarehouseRiskFindingCode.MalformedInput,
          severity: 'error',
          warehouseId: whId,
          productId: prodId,
          field: `${posPath}.scopeLevel`,
          explanation: `Invalid scopeLevel "${String(scopeLevel)}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (scopeLevel !== 'warehouse') {
        findings.push({
          code: WarehouseRiskFindingCode.NonWarehouseScopeRejected,
          severity: 'critical',
          warehouseId: whId,
          productId: prodId,
          field: `${posPath}.scopeLevel`,
          explanation: `Scope "${scopeLevel}" cannot be used as warehouse-level evidence for warehouse "${whId}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }

      if (seenProductsInWh.has(prodId)) {
        findings.push({
          code: WarehouseRiskFindingCode.DuplicateProductEvidence,
          severity: 'critical',
          warehouseId: whId,
          productId: prodId,
          field: `${posPath}.productId`,
          explanation: `Duplicate product evidence for "${prodId}" in warehouse "${whId}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      seenProductsInWh.add(prodId);

      // Resolve availability strictly from P3.6, P3.8.2 (P3.6-sourced), or P3.8.4 (no recalculation)
      let availBasis: WarehouseProductRiskSummary['availabilityBasis'] = 'unavailable';
      let availQtyScaled: bigint | null = null;
      let posObsAtUtc: string | null = whAsOfUtc;
      let posObsAtMs: number | null = whAsOfMs;
      let posSourceSystem: string | null = null;
      let posSourceRefId: string | null = null;
      let posStale = whStale;
      let posIncomplete = false;
      let posUnreliable = false;

      const rawP36 = readOwnDataProp(rawPos, 'p36AvailabilitySnapshot').value;
      if (rawP36 !== undefined && rawP36 !== null) {
        if (!isPlainObjectSafe(rawP36)) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidAvailabilitySnapshot,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.p36AvailabilitySnapshot`,
            explanation: 'p36AvailabilitySnapshot must be a plain object.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        const snapRef = typeof readOwnDataProp(rawP36, 'snapshotRefId').value === 'string'
          ? (readOwnDataProp(rawP36, 'snapshotRefId').value as string)
          : null;
        if (
          readOwnDataProp(rawP36, 'ok').value !== true ||
          readOwnDataProp(rawP36, 'isReadOnly').value !== true ||
          readOwnDataProp(rawP36, 'executionAuthorized').value !== false ||
          readOwnDataProp(rawP36, 'mutatedState').value !== false ||
          readOwnDataProp(rawP36, 'availabilityBasis').value !== 'physical_available' ||
          readOwnDataProp(rawP36, 'reservationSubtractedOnce').value !== true
        ) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidAvailabilitySnapshot,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.p36AvailabilitySnapshot`,
            explanation: 'P3.6 snapshot authority invariants failed.',
            blocksAssessment: true,
            sourceRefId: snapRef,
          });
          return failEarly();
        }
        if (readOwnDataProp(rawP36, 'tenantId').value !== safeTenantId) {
          findings.push({
            code: WarehouseRiskFindingCode.CrossTenantEvidence,
            severity: 'critical',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.p36AvailabilitySnapshot.tenantId`,
            explanation: 'P3.6 snapshot tenantId mismatch.',
            blocksAssessment: true,
            sourceRefId: snapRef,
          });
          return failEarly();
        }
        if (readOwnDataProp(rawP36, 'warehouseId').value !== whId) {
          findings.push({
            code: WarehouseRiskFindingCode.WarehouseMismatch,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.p36AvailabilitySnapshot.warehouseId`,
            explanation: 'P3.6 snapshot warehouseId mismatch.',
            blocksAssessment: true,
            sourceRefId: snapRef,
          });
          return failEarly();
        }
        if (readOwnDataProp(rawP36, 'productId').value !== prodId) {
          findings.push({
            code: WarehouseRiskFindingCode.ProductMismatch,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.p36AvailabilitySnapshot.productId`,
            explanation: 'P3.6 snapshot productId mismatch.',
            blocksAssessment: true,
            sourceRefId: snapRef,
          });
          return failEarly();
        }
        const snapUnit = readOwnDataProp(rawP36, 'baseUnitId').value;
        if (snapUnit !== undefined && snapUnit !== unitId) {
          findings.push({
            code: WarehouseRiskFindingCode.UnitMismatch,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.p36AvailabilitySnapshot.baseUnitId`,
            explanation: `P3.6 snapshot unit "${String(snapUnit)}" mismatches position unit "${unitId}".`,
            blocksAssessment: true,
            sourceRefId: snapRef,
          });
          return failEarly();
        }
        const parsedNet = parseInventoryScaledQuantity(
          readOwnDataProp(rawP36, 'totalNetAvailableQty').value,
          { allowNegative: false, fieldName: `${posPath}.p36AvailabilitySnapshot.totalNetAvailableQty` },
        );
        if (!parsedNet.valid) {
          findings.push({
            code: parsedNet.code === InventoryErrorCode.NegativeStockForbidden
              ? WarehouseRiskFindingCode.NegativeStockQuantity
              : WarehouseRiskFindingCode.InvalidAvailabilitySnapshot,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.p36AvailabilitySnapshot.totalNetAvailableQty`,
            explanation: parsedNet.message,
            blocksAssessment: true,
            sourceRefId: snapRef,
          });
          return failEarly();
        }
        const comp = readOwnDataProp(rawP36, 'completeness').value;
        if (isPlainObjectSafe(comp) && readOwnDataProp(comp, 'isComplete').value === false) {
          posIncomplete = true;
          findings.push({
            code: WarehouseRiskFindingCode.IncompleteWarehouseEvidence,
            severity: 'warning',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.p36AvailabilitySnapshot.completeness`,
            explanation: 'P3.6 snapshot reports incomplete projection.',
            blocksAssessment: false,
            sourceRefId: snapRef,
          });
        }
        const snapAsOf = readOwnDataProp(rawP36, 'asOf').value;
        if (snapAsOf !== undefined && snapAsOf !== null) {
          const tsRes = parseStrictIsoTimestamp(snapAsOf, `${posPath}.p36AvailabilitySnapshot.asOf`);
          if (!tsRes.valid) {
            findings.push({
              code: WarehouseRiskFindingCode.InvalidTimestamp,
              severity: 'error',
              warehouseId: whId,
              productId: prodId,
              field: `${posPath}.p36AvailabilitySnapshot.asOf`,
              explanation: tsRes.explanation,
              blocksAssessment: true,
              sourceRefId: snapRef,
            });
            return failEarly();
          }
          posObsAtUtc = tsRes.value.utc;
          posObsAtMs = tsRes.value.epochMs;
          if (refTime && posObsAtMs > refTime.epochMs + allowedFutureSkewMs) {
            findings.push({
              code: WarehouseRiskFindingCode.FutureDatedEvidence,
              severity: 'error',
              warehouseId: whId,
              productId: prodId,
              field: `${posPath}.p36AvailabilitySnapshot.asOf`,
              explanation: `P3.6 snapshot asOf (${posObsAtUtc}) is future-dated relative to referenceTime (${refTime.utc}).`,
              blocksAssessment: true,
              sourceRefId: snapRef,
            });
            return failEarly();
          }
          if (refTime && policy.maxEvidenceAgeMs !== null && refTime.epochMs - posObsAtMs > policy.maxEvidenceAgeMs) {
            posStale = true;
            findings.push({
              code: WarehouseRiskFindingCode.StaleWarehouseEvidence,
              severity: 'warning',
              warehouseId: whId,
              productId: prodId,
              field: `${posPath}.p36AvailabilitySnapshot.asOf`,
              explanation: `P3.6 snapshot age exceeds maxEvidenceAgeMs (${policy.maxEvidenceAgeMs}ms).`,
              blocksAssessment: false,
              sourceRefId: snapRef,
            });
          }
        }
        availBasis = 'p36_authority_snapshot';
        availQtyScaled = parsedNet.value;
        posSourceSystem = 'warehouse_availability_planning';
        posSourceRefId = snapRef;
      }

      // Option B: P3.8.2 evidence snapshot (must be warehouse-scoped and P3.6-sourced)
      const rawInvEv = readOwnDataProp(rawPos, 'inventoryEvidence').value;
      if (rawInvEv !== undefined && rawInvEv !== null) {
        if (!isPlainObjectSafe(rawInvEv)) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidAvailabilitySnapshot,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.inventoryEvidence`,
            explanation: 'inventoryEvidence must be a plain object { snapshot, quality }.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        const snap = readOwnDataProp(rawInvEv, 'snapshot').value;
        const qual = readOwnDataProp(rawInvEv, 'quality').value;
        if (!isPlainObjectSafe(snap) || !isPlainObjectSafe(qual)) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidAvailabilitySnapshot,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.inventoryEvidence`,
            explanation: 'inventoryEvidence.snapshot and quality must be plain objects.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        const snapId = typeof readOwnDataProp(snap, 'snapshotId').value === 'string'
          ? (readOwnDataProp(snap, 'snapshotId').value as string)
          : null;
        if (readOwnDataProp(snap, 'schemaVersion').value !== INVENTORY_EVIDENCE_SCHEMA_VERSION) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidAvailabilitySnapshot,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.inventoryEvidence.snapshot.schemaVersion`,
            explanation: `Expected schemaVersion "${INVENTORY_EVIDENCE_SCHEMA_VERSION}".`,
            blocksAssessment: true,
            sourceRefId: snapId,
          });
          return failEarly();
        }
        if (readOwnDataProp(snap, 'tenantId').value !== safeTenantId) {
          findings.push({
            code: WarehouseRiskFindingCode.CrossTenantEvidence,
            severity: 'critical',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.inventoryEvidence.snapshot.tenantId`,
            explanation: 'P3.8.2 evidence tenantId mismatch.',
            blocksAssessment: true,
            sourceRefId: snapId,
          });
          return failEarly();
        }
        const snapWh = readOwnDataProp(snap, 'warehouseId').value;
        if (snapWh === null || snapWh === undefined) {
          findings.push({
            code: WarehouseRiskFindingCode.NonWarehouseScopeRejected,
            severity: 'critical',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.inventoryEvidence.snapshot.warehouseId`,
            explanation: 'Tenant-wide P3.8.2 evidence (warehouseId: null) cannot be used as warehouse-level evidence.',
            blocksAssessment: true,
            sourceRefId: snapId,
          });
          return failEarly();
        }
        if (snapWh !== whId) {
          findings.push({
            code: WarehouseRiskFindingCode.WarehouseMismatch,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.inventoryEvidence.snapshot.warehouseId`,
            explanation: `P3.8.2 evidence warehouseId "${String(snapWh)}" mismatches "${whId}".`,
            blocksAssessment: true,
            sourceRefId: snapId,
          });
          return failEarly();
        }
        if (readOwnDataProp(snap, 'productId').value !== prodId) {
          findings.push({
            code: WarehouseRiskFindingCode.ProductMismatch,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.inventoryEvidence.snapshot.productId`,
            explanation: 'P3.8.2 evidence productId mismatch.',
            blocksAssessment: true,
            sourceRefId: snapId,
          });
          return failEarly();
        }
        const qStatus = readOwnDataProp(qual, 'status').value;
        if (qStatus === 'INVALID' || readOwnDataProp(qual, 'isUsableDownstream').value !== true) {
          posUnreliable = true;
          findings.push({
            code: WarehouseRiskFindingCode.InvalidAvailabilitySnapshot,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.inventoryEvidence.quality`,
            explanation: 'P3.8.2 evidence is INVALID or not usable downstream.',
            blocksAssessment: true,
            sourceRefId: snapId,
          });
          return failEarly();
        }
        if (qStatus === 'STALE') posStale = true;
        if (qStatus === 'INSUFFICIENT_DATA') posIncomplete = true;
        const entries = readOwnDataProp(snap, 'entries').value;
        const availEntry = Array.isArray(entries)
          ? entries.find((e) => isPlainObjectSafe(e) && readOwnDataProp(e, 'category').value === SupportedEvidenceCategory.AvailableQuantity)
          : undefined;
        if (availEntry && isPlainObjectSafe(availEntry)) {
          const entrySrc = readOwnDataProp(availEntry, 'source').value;
          const entrySrcSys = isPlainObjectSafe(entrySrc) ? readOwnDataProp(entrySrc, 'sourceSystem').value : null;
          const entrySrcRef = isPlainObjectSafe(entrySrc) && typeof readOwnDataProp(entrySrc, 'sourceRefId').value === 'string'
            ? (readOwnDataProp(entrySrc, 'sourceRefId').value as string)
            : snapId;
          const entryCond = isPlainObjectSafe(entrySrc) ? readOwnDataProp(entrySrc, 'condition').value : null;
          if (typeof entrySrcSys !== 'string' || !TRUSTED_P36_AVAILABILITY_SOURCES.has(entrySrcSys)) {
            findings.push({
              code: WarehouseRiskFindingCode.UntrustedAvailabilityProvenance,
              severity: 'critical',
              warehouseId: whId,
              productId: prodId,
              field: `${posPath}.inventoryEvidence.entries.available_quantity.source.sourceSystem`,
              explanation: `Untrusted sourceSystem "${String(entrySrcSys)}"; only P3.6 authority sources allowed.`,
              blocksAssessment: true,
              sourceRefId: entrySrcRef,
            });
            return failEarly();
          }
          if (entryCond === EvidenceCondition.Conflicting || entryCond === EvidenceCondition.Missing || entryCond === EvidenceCondition.Unknown) {
            posUnreliable = true;
          } else if (entryCond === EvidenceCondition.Stale) {
            posStale = true;
          } else if (entryCond === EvidenceCondition.Incomplete) {
            posIncomplete = true;
          }
          if (readOwnDataProp(availEntry, 'availability').value === EvidenceAvailabilityState.Present) {
            const parsedQty = parseScaledQuantityFromEvidence(
              readOwnDataProp(availEntry, 'value').value as NormalizedEvidenceQuantity,
            );
            if (availQtyScaled !== null && availQtyScaled !== parsedQty) {
              findings.push({
                code: WarehouseRiskFindingCode.ConflictingEvidence,
                severity: 'critical',
                warehouseId: whId,
                productId: prodId,
                field: `${posPath}.inventoryEvidence`,
                explanation: `Conflicting available stock between P3.6 snapshot (${availQtyScaled.toString()}) and P3.8.2 evidence (${parsedQty.toString()}).`,
                blocksAssessment: true,
                sourceRefId: entrySrcRef,
              });
              return failEarly();
            }
            if (availQtyScaled === null) {
              availBasis = 'p382_evidence_p36_sourced';
              availQtyScaled = parsedQty;
              posSourceSystem = entrySrcSys;
              posSourceRefId = entrySrcRef;
              const obs = isPlainObjectSafe(entrySrc) ? readOwnDataProp(entrySrc, 'observedAt').value : null;
              if (isPlainObjectSafe(obs) && typeof readOwnDataProp(obs, 'utc').value === 'string') {
                posObsAtUtc = readOwnDataProp(obs, 'utc').value as string;
              }
              if (isPlainObjectSafe(obs) && typeof readOwnDataProp(obs, 'epochMs').value === 'number') {
                posObsAtMs = readOwnDataProp(obs, 'epochMs').value as number;
              }
            }
          }
        }
      }

      // Reuse P3.8.4 StockHealthAssessment
      let stockHealthStatus: StockHealthAssessment['healthStatus'] | null = null;
      let stockoutRiskLevel: StockHealthAssessment['stockoutRisk']['riskLevel'] | null = null;
      let hasDemandSupport = false;
      const rawSh = readOwnDataProp(rawPos, 'stockHealthAssessment').value;
      if (rawSh !== undefined && rawSh !== null) {
        if (
          !isPlainObjectSafe(rawSh) ||
          readOwnDataProp(rawSh, 'schemaVersion').value !== STOCK_HEALTH_RISK_SCHEMA_VERSION ||
          readOwnDataProp(rawSh, 'tenantId').value !== safeTenantId ||
          readOwnDataProp(rawSh, 'warehouseId').value !== whId ||
          readOwnDataProp(rawSh, 'productId').value !== prodId
        ) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidDownstreamAssessment,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.stockHealthAssessment`,
            explanation: 'P3.8.4 StockHealthAssessment failed schemaVersion/tenant/warehouse/product invariants.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        const shUnit = readOwnDataProp(rawSh, 'baseUnitId').value;
        if (shUnit !== null && shUnit !== undefined && shUnit !== unitId) {
          findings.push({
            code: WarehouseRiskFindingCode.UnitMismatch,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.stockHealthAssessment.baseUnitId`,
            explanation: 'P3.8.4 StockHealthAssessment baseUnitId mismatch.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        const shNon = readOwnDataProp(rawSh, 'nonClaims').value;
        if (!isPlainObjectSafe(shNon) || readOwnDataProp(shNon, 'isInventoryAuthority').value !== false) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidDownstreamAssessment,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.stockHealthAssessment.nonClaims`,
            explanation: 'P3.8.4 StockHealthAssessment nonClaims invariants failed.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        stockHealthStatus = readOwnDataProp(rawSh, 'healthStatus').value as StockHealthAssessment['healthStatus'];
        const riskObj = readOwnDataProp(rawSh, 'stockoutRisk').value;
        stockoutRiskLevel = isPlainObjectSafe(riskObj)
          ? (readOwnDataProp(riskObj, 'riskLevel').value as StockHealthAssessment['stockoutRisk']['riskLevel'])
          : null;
        const covObj = readOwnDataProp(rawSh, 'coverage').value;
        if (isPlainObjectSafe(covObj)) {
          if (readOwnDataProp(covObj, 'demandBasis').value !== 'none') {
            hasDemandSupport = true;
          }
          const shAvail = readOwnDataProp(covObj, 'availableQuantity').value;
          if (isPlainObjectSafe(shAvail) && readOwnDataProp(covObj, 'availabilityBasis').value !== 'unavailable') {
            const parsedSh = parseScaledQuantityFromEvidence(shAvail as unknown as NormalizedEvidenceQuantity);
            if (availQtyScaled !== null && availQtyScaled !== parsedSh) {
              findings.push({
                code: WarehouseRiskFindingCode.ConflictingEvidence,
                severity: 'critical',
                warehouseId: whId,
                productId: prodId,
                field: `${posPath}.stockHealthAssessment`,
                explanation: 'Conflicting available stock between primary availability and P3.8.4 StockHealthAssessment.',
                blocksAssessment: true,
                sourceRefId: null,
              });
              return failEarly();
            }
            if (availQtyScaled === null) {
              availBasis = 'p384_stock_health_assessment';
              availQtyScaled = parsedSh;
              posSourceSystem = 'p384_stock_health_assessment';
              posSourceRefId = typeof readOwnDataProp(rawSh, 'assessmentId').value === 'string'
                ? (readOwnDataProp(rawSh, 'assessmentId').value as string)
                : null;
            }
          }
        }
      }

      // Check optional P3.8.3 DemandProfile strictly for demand support context
      const rawDp = readOwnDataProp(rawPos, 'demandProfile').value;
      if (rawDp !== undefined && rawDp !== null) {
        if (
          !isPlainObjectSafe(rawDp) ||
          readOwnDataProp(rawDp, 'schemaVersion').value !== DEMAND_INTELLIGENCE_SCHEMA_VERSION ||
          readOwnDataProp(rawDp, 'tenantId').value !== safeTenantId ||
          readOwnDataProp(rawDp, 'productId').value !== prodId ||
          readOwnDataProp(rawDp, 'isForecast').value !== false
        ) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidDownstreamAssessment,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.demandProfile`,
            explanation: 'DemandProfile failed schemaVersion/tenant/product/isForecast invariants.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        const dpWh = readOwnDataProp(rawDp, 'warehouseId').value;
        if (dpWh !== whId) {
          findings.push({
            code: WarehouseRiskFindingCode.WarehouseMismatch,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.demandProfile.warehouseId`,
            explanation: 'DemandProfile must match warehouse scope.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        if (readOwnDataProp(rawDp, 'baseUnitId').value !== unitId) {
          findings.push({
            code: WarehouseRiskFindingCode.UnitMismatch,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.demandProfile.baseUnitId`,
            explanation: 'DemandProfile baseUnitId mismatch.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        const dpQual = readOwnDataProp(rawDp, 'quality').value;
        if (isPlainObjectSafe(dpQual) && readOwnDataProp(dpQual, 'status').value !== 'UNRELIABLE_EVIDENCE' && readOwnDataProp(dpQual, 'status').value !== 'INVALID') {
          const obs = readOwnDataProp(rawDp, 'observedDemand').value;
          if (isPlainObjectSafe(obs) && readOwnDataProp(obs, 'averageDailyDemand').value !== null) {
            hasDemandSupport = true;
          }
        }
      }

      // Reuse P3.8.5 ExpiryRiskAssessment read-only (zero duplicate expiry logic)
      let expiryRiskSeverity: ExpiryRiskAssessment['overallRiskSeverity'] | null = null;
      const rawExp = readOwnDataProp(rawPos, 'expiryRiskAssessment').value;
      if (rawExp !== undefined && rawExp !== null) {
        if (
          !isPlainObjectSafe(rawExp) ||
          readOwnDataProp(rawExp, 'schemaVersion').value !== EXPIRY_BATCH_RISK_SCHEMA_VERSION ||
          readOwnDataProp(rawExp, 'tenantId').value !== safeTenantId ||
          readOwnDataProp(rawExp, 'warehouseId').value !== whId ||
          readOwnDataProp(rawExp, 'productId').value !== prodId
        ) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidDownstreamAssessment,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.expiryRiskAssessment`,
            explanation: 'P3.8.5 ExpiryRiskAssessment failed schemaVersion/tenant/warehouse/product invariants.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        expiryRiskSeverity = readOwnDataProp(rawExp, 'overallRiskSeverity').value as ExpiryRiskAssessment['overallRiskSeverity'];
        if (expiryRiskSeverity === 'CRITICAL' || expiryRiskSeverity === 'HIGH' || expiryRiskSeverity === 'MEDIUM') {
          expiryRiskProductCount++;
        }
      }

      // Reuse P3.8.6 DeadStockExcessAssessment read-only (zero duplicate dead-stock/excess logic)
      let deadStockStatus: DeadStockExcessAssessment['deadStock']['status'] | null = null;
      let excessInventoryStatus: DeadStockExcessAssessment['excessInventory']['status'] | null = null;
      const rawDse = readOwnDataProp(rawPos, 'deadStockExcessAssessment').value;
      if (rawDse !== undefined && rawDse !== null) {
        if (
          !isPlainObjectSafe(rawDse) ||
          readOwnDataProp(rawDse, 'schemaVersion').value !== DEAD_STOCK_EXCESS_SCHEMA_VERSION ||
          readOwnDataProp(rawDse, 'tenantId').value !== safeTenantId ||
          readOwnDataProp(rawDse, 'warehouseId').value !== whId ||
          readOwnDataProp(rawDse, 'productId').value !== prodId
        ) {
          findings.push({
            code: WarehouseRiskFindingCode.InvalidDownstreamAssessment,
            severity: 'error',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.deadStockExcessAssessment`,
            explanation: 'P3.8.6 DeadStockExcessAssessment failed schemaVersion/tenant/warehouse/product invariants.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        const deadObj = readOwnDataProp(rawDse, 'deadStock').value;
        const excObj = readOwnDataProp(rawDse, 'excessInventory').value;
        deadStockStatus = isPlainObjectSafe(deadObj)
          ? (readOwnDataProp(deadObj, 'status').value as DeadStockExcessAssessment['deadStock']['status'])
          : null;
        excessInventoryStatus = isPlainObjectSafe(excObj)
          ? (readOwnDataProp(excObj, 'status').value as DeadStockExcessAssessment['excessInventory']['status'])
          : null;
        if (deadStockStatus === 'POTENTIAL_DEAD_STOCK') deadStockProductCount++;
        if (excessInventoryStatus === 'POTENTIAL_EXCESS') excessStockProductCount++;
      }

      // Tally quantities & enforce low-stock-without-demand safeguard
      let isLowStockWithoutDemandSupport = false;
      if (availQtyScaled === null) {
        missingQuantityProductCount++;
      } else {
        quantifiedProductCount++;
        if (availQtyScaled === 0n) {
          explicitZeroProductCount++;
          findings.push({
            code: WarehouseRiskFindingCode.ExplicitZeroStock,
            severity: 'info',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.availability`,
            explanation: `Explicit zero available stock (0.000) for "${prodId}" in warehouse "${whId}".`,
            blocksAssessment: false,
            sourceRefId: posSourceRefId,
          });
        }
        const list = entriesByProduct.get(prodId) ?? [];
        list.push({
          warehouseId: whId,
          productId: prodId,
          baseUnitId: unitId,
          availableQtyScaled: availQtyScaled,
          observedAtMs: posObsAtMs,
          observedAtUtc: posObsAtUtc,
          sourceSystem: posSourceSystem,
          isStale: posStale,
          isIncomplete: posIncomplete,
          isReliable: !posUnreliable,
        });
        entriesByProduct.set(prodId, list);
      }

      if (stockHealthStatus === 'OUT_OF_STOCK' || stockHealthStatus === 'CRITICAL_LOW') {
        if (hasDemandSupport || stockHealthStatus === 'OUT_OF_STOCK') {
          criticalStockoutProductCount++;
        } else {
          isLowStockWithoutDemandSupport = true;
          lowStockWithoutDemandCount++;
        }
      } else if (stockHealthStatus === 'LOW') {
        if (hasDemandSupport) {
          lowStockProductCount++;
        } else {
          isLowStockWithoutDemandSupport = true;
          lowStockWithoutDemandCount++;
          findings.push({
            code: WarehouseRiskFindingCode.LowStockWithoutDemandContext,
            severity: 'info',
            warehouseId: whId,
            productId: prodId,
            field: `${posPath}.stockHealthAssessment`,
            explanation: `Product "${prodId}" in warehouse "${whId}" reports LOW stock without supported demand; warehouse is NOT marked unhealthy solely from low stock.`,
            blocksAssessment: false,
            sourceRefId: posSourceRefId,
          });
        }
      }

      if (posUnreliable) whUnreliable = true;
      if (posIncomplete) whIncomplete = true;
      if (posStale) whStale = true;

      productSummaries.push({
        productId: prodId,
        baseUnitId: unitId,
        availabilityBasis: availBasis,
        availableQuantity: availQtyScaled !== null ? toNormalizedQty(availQtyScaled) : null,
        observedAtUtc: posObsAtUtc,
        sourceSystem: posSourceSystem,
        sourceRefId: posSourceRefId,
        hasDemandSupport,
        stockHealthStatus,
        stockoutRiskLevel,
        expiryRiskSeverity,
        deadStockStatus,
        excessInventoryStatus,
        isReusedWithoutRecalculation: true,
        isLowStockWithoutDemandSupport,
      });
    }

    // Deterministic per-product sort
    productSummaries.sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0));

    // Per-warehouse health rollup (never marks unhealthy solely from low stock w/o demand support)
    const elevatedCount =
      criticalStockoutProductCount + lowStockProductCount + expiryRiskProductCount + deadStockProductCount + excessStockProductCount;

    let whHealth: WarehouseHealthStatus;
    let whRisk: WarehouseRiskSeverity;
    let whQuality: WarehouseDataQualityStatus;
    let whConfidence: WarehouseEvidenceConfidence;
    let whRationale: string;

    if (whUnreliable) {
      whHealth = 'UNRELIABLE_EVIDENCE';
      whRisk = 'INDETERMINATE';
      whQuality = 'UNRELIABLE_EVIDENCE';
      whConfidence = 'LOW';
      whRationale = `Warehouse "${whId}" contains unreliable evidence.`;
    } else if (rawProducts.length === 0 || (quantifiedProductCount === 0 && missingQuantityProductCount > 0)) {
      whHealth = 'INSUFFICIENT_DATA';
      whRisk = 'INDETERMINATE';
      whQuality = 'INSUFFICIENT_DATA';
      whConfidence = 'LOW';
      whRationale = `Warehouse "${whId}" lacks quantified product availability evidence (never inferred as zero).`;
    } else if (quantifiedProductCount > 0 && explicitZeroProductCount === quantifiedProductCount && missingQuantityProductCount === 0) {
      whHealth = 'NO_STOCK_ON_HAND';
      whRisk = 'NONE';
      whQuality = whStale ? 'STALE' : baseFreshnessDegraded ? 'QUALIFIED' : 'VALID';
      whConfidence = whStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
      whRationale = `All ${quantifiedProductCount} quantified products in warehouse "${whId}" have explicit zero stock.`;
    } else if (criticalStockoutProductCount > 0 || productSummaries.some((p) => p.expiryRiskSeverity === 'CRITICAL')) {
      whHealth = 'CRITICAL_RISK';
      whRisk = 'CRITICAL';
      whQuality = whStale ? 'STALE' : whIncomplete || baseFreshnessDegraded || missingQuantityProductCount > 0 ? 'QUALIFIED' : 'VALID';
      whConfidence = whStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
      whRationale = `Warehouse "${whId}" has critical stockout or expiry findings from upstream P3.8.4/P3.8.5 assessments.`;
    } else if (
      policy.elevatedRiskProductCountThreshold !== null &&
      elevatedCount >= policy.elevatedRiskProductCountThreshold
    ) {
      whHealth = 'RISK_ELEVATED';
      whRisk = 'HIGH';
      whQuality = whStale ? 'STALE' : whIncomplete || baseFreshnessDegraded || missingQuantityProductCount > 0 ? 'QUALIFIED' : 'VALID';
      whConfidence = whStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
      whRationale = `Warehouse "${whId}" has ${elevatedCount} elevated-risk findings (>= policy threshold ${policy.elevatedRiskProductCountThreshold}).`;
    } else if (lowStockWithoutDemandCount > 0 && elevatedCount === 0) {
      whHealth = 'WATCH_QUALIFIED';
      whRisk = 'LOW';
      whQuality = 'QUALIFIED';
      whConfidence = whStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'MODERATE';
      whRationale = `Low stock observed for ${lowStockWithoutDemandCount} product(s) without supported demand; NOT classified as unhealthy.`;
    } else if (elevatedCount > 0 && policy.elevatedRiskProductCountThreshold === null) {
      whHealth = 'UNCONFIGURED_POLICY';
      whRisk = 'UNCONFIGURED_POLICY';
      whQuality = whStale ? 'STALE' : whIncomplete || baseFreshnessDegraded ? 'QUALIFIED' : 'VALID';
      whConfidence = whStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'MODERATE';
      whRationale = `Warehouse "${whId}" has ${elevatedCount} risk signal(s), but elevatedRiskProductCountThreshold is unconfigured.`;
      findings.push({
        code: WarehouseRiskFindingCode.UnconfiguredHealthPolicy,
        severity: 'info',
        warehouseId: whId,
        productId: null,
        field: 'policy.elevatedRiskProductCountThreshold',
        explanation: 'Warehouse health escalation threshold is unconfigured; no default threshold is invented.',
        blocksAssessment: false,
        sourceRefId: null,
      });
    } else {
      whHealth = 'HEALTHY';
      whRisk = 'LOW';
      whQuality = whStale ? 'STALE' : whIncomplete || baseFreshnessDegraded || missingQuantityProductCount > 0 ? 'QUALIFIED' : 'VALID';
      whConfidence = whStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
      whRationale = `Warehouse "${whId}" shows no critical/elevated stock risk findings across evaluated products.`;
    }

    warehouseAssessments.push({
      schemaVersion: WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
      warehouseId: whId,
      tenantId: safeTenantId,
      lifecycleStatus,
      evidenceAvailability,
      healthStatus: whHealth,
      riskSeverity: whRisk,
      dataQualityStatus: whQuality,
      evidenceConfidence: whConfidence,
      productCount: rawProducts.length,
      quantifiedProductCount,
      missingQuantityProductCount,
      explicitZeroProductCount,
      criticalStockoutProductCount,
      lowStockProductCount,
      lowStockWithoutDemandCount,
      expiryRiskProductCount,
      deadStockProductCount,
      excessStockProductCount,
      asOfUtc: whAsOfUtc,
      productSummaries: Object.freeze(productSummaries),
      isCapacityAssessed: false,
      rationale: whRationale,
    });
  }

  // Deterministic ordering by warehouseId asc
  warehouseAssessments.sort((a, b) => (a.warehouseId < b.warehouseId ? -1 : a.warehouseId > b.warehouseId ? 1 : 0));

  // 7. Cross-warehouse distribution & concentration comparisons (strictly compatible evidence only)
  const distributionAssessments: WarehouseDistributionAssessment[] = [];
  const sortedProductIds = [...entriesByProduct.keys()].sort();

  for (const prodId of sortedProductIds) {
    const entries = [...(entriesByProduct.get(prodId) ?? [])].sort((a, b) =>
      a.warehouseId < b.warehouseId ? -1 : a.warehouseId > b.warehouseId ? 1 : 0,
    );
    const units = new Set(entries.map((e) => e.baseUnitId));
    if (units.size > 1) {
      findings.push({
        code: WarehouseRiskFindingCode.ComparisonUnitMismatch,
        severity: 'warning',
        warehouseId: null,
        productId: prodId,
        field: 'distribution',
        explanation: `Product "${prodId}" has incompatible baseUnitIds (${[...units].sort().join(', ')}) across warehouses; comparison refused.`,
        blocksAssessment: false,
        sourceRefId: null,
      });
      distributionAssessments.push({
        schemaVersion: WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
        productId: prodId as ProductId,
        baseUnitId: null,
        status: 'NOT_COMPARABLE_UNIT_MISMATCH',
        riskSeverity: 'INDETERMINATE',
        dataQualityStatus: 'QUALIFIED',
        evidenceConfidence: 'LOW',
        comparableWarehouseCount: 0,
        excludedWarehouseCount: entries.length,
        totalComparableQuantity: null,
        maxWarehouseShareBps: null,
        dominantWarehouseId: null,
        appliedMaxSingleWarehouseShareBps: policy.maxSingleWarehouseShareBps,
        maxObservedTimeSkewMs: null,
        slices: Object.freeze([]),
        roundingMode: policy.roundingMode,
        rationale: `Warehouses report mixed units (${[...units].sort().join(', ')}) for "${prodId}"; cannot sum or compare.`,
      });
      continue;
    }

    const commonUnit = entries[0].baseUnitId;
    const reliableEntries = entries.filter((e) => e.isReliable && e.sourceSystem !== null);
    if (reliableEntries.length !== entries.length) {
      findings.push({
        code: WarehouseRiskFindingCode.ComparisonProvenanceIncompatible,
        severity: 'warning',
        warehouseId: null,
        productId: prodId,
        field: 'distribution',
        explanation: `Product "${prodId}" has unreliable or missing provenance across warehouses; comparison withheld.`,
        blocksAssessment: false,
        sourceRefId: null,
      });
      distributionAssessments.push({
        schemaVersion: WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
        productId: prodId as ProductId,
        baseUnitId: commonUnit,
        status: 'NOT_COMPARABLE_PROVENANCE',
        riskSeverity: 'INDETERMINATE',
        dataQualityStatus: 'UNRELIABLE_EVIDENCE',
        evidenceConfidence: 'LOW',
        comparableWarehouseCount: 0,
        excludedWarehouseCount: entries.length,
        totalComparableQuantity: null,
        maxWarehouseShareBps: null,
        dominantWarehouseId: null,
        appliedMaxSingleWarehouseShareBps: policy.maxSingleWarehouseShareBps,
        maxObservedTimeSkewMs: null,
        slices: Object.freeze([]),
        roundingMode: policy.roundingMode,
        rationale: 'Incompatible or unreliable provenance prevents cross-warehouse distribution comparison.',
      });
      continue;
    }

    // Time skew check across warehouses
    const timestamps = reliableEntries
      .map((e) => e.observedAtMs)
      .filter((t): t is number => t !== null);
    let maxSkewMs: number | null = null;
    if (timestamps.length >= 2) {
      const minTs = Math.min(...timestamps);
      const maxTs = Math.max(...timestamps);
      maxSkewMs = maxTs - minTs;
    }
    if (
      reliableEntries.length >= 2 &&
      policy.maxSnapshotTimeSkewMs !== null &&
      (timestamps.length < reliableEntries.length || (maxSkewMs !== null && maxSkewMs > policy.maxSnapshotTimeSkewMs))
    ) {
      findings.push({
        code: WarehouseRiskFindingCode.ComparisonTimeSkewExceeded,
        severity: 'warning',
        warehouseId: null,
        productId: prodId,
        field: 'distribution',
        explanation:
          timestamps.length < reliableEntries.length
            ? `Missing timestamps prevent verifying maxSnapshotTimeSkewMs (${policy.maxSnapshotTimeSkewMs}ms) for "${prodId}".`
            : `Snapshot time skew (${maxSkewMs}ms) exceeds maxSnapshotTimeSkewMs (${policy.maxSnapshotTimeSkewMs}ms) for "${prodId}".`,
        blocksAssessment: false,
        sourceRefId: null,
      });
      distributionAssessments.push({
        schemaVersion: WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
        productId: prodId as ProductId,
        baseUnitId: commonUnit,
        status: 'NOT_COMPARABLE_TIME_SKEW',
        riskSeverity: 'INDETERMINATE',
        dataQualityStatus: 'QUALIFIED',
        evidenceConfidence: 'LOW',
        comparableWarehouseCount: 0,
        excludedWarehouseCount: reliableEntries.length,
        totalComparableQuantity: null,
        maxWarehouseShareBps: null,
        dominantWarehouseId: null,
        appliedMaxSingleWarehouseShareBps: policy.maxSingleWarehouseShareBps,
        maxObservedTimeSkewMs: maxSkewMs,
        slices: Object.freeze([]),
        roundingMode: policy.roundingMode,
        rationale: 'Evaluation timestamps are missing or exceed configured maxSnapshotTimeSkewMs.',
      });
      continue;
    }

    // Exact BigInt total sum with overflow check
    let totalQty = 0n;
    for (const e of reliableEntries) {
      if (totalQty > MAX_INVENTORY_SCALED_QUANTITY - e.availableQtyScaled) {
        findings.push({
          code: WarehouseRiskFindingCode.ArithmeticOverflow,
          severity: 'error',
          warehouseId: null,
          productId: prodId,
          field: 'distribution.totalComparableQuantity',
          explanation: `Total comparable quantity for "${prodId}" exceeded MAX_INVENTORY_SCALED_QUANTITY.`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      totalQty += e.availableQtyScaled;
    }

    const anyStale = reliableEntries.some((e) => e.isStale);
    const anyIncomplete = reliableEntries.some((e) => e.isIncomplete);

    if (totalQty === 0n) {
      distributionAssessments.push({
        schemaVersion: WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
        productId: prodId as ProductId,
        baseUnitId: commonUnit,
        status: 'NO_STOCK_ALL_WAREHOUSES',
        riskSeverity: 'NONE',
        dataQualityStatus: anyStale ? 'STALE' : baseFreshnessDegraded ? 'QUALIFIED' : 'VALID',
        evidenceConfidence: anyStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH',
        comparableWarehouseCount: reliableEntries.length,
        excludedWarehouseCount: 0,
        totalComparableQuantity: toNormalizedQty(0n),
        maxWarehouseShareBps: null,
        dominantWarehouseId: null,
        appliedMaxSingleWarehouseShareBps: policy.maxSingleWarehouseShareBps,
        maxObservedTimeSkewMs: maxSkewMs,
        slices: Object.freeze([]),
        roundingMode: policy.roundingMode,
        rationale: 'All comparable warehouses hold explicit zero stock for this product.',
      });
      continue;
    }

    // Compute exact BigInt share in basis points per warehouse
    let maxShareBps = -1;
    let dominantWhId: WarehouseId | null = null;
    const slices: WarehouseDistributionSlice[] = reliableEntries.map((e) => {
      const shareBps = Number(
        divideBigIntRounded(e.availableQtyScaled * BASIS_POINTS_SCALE, totalQty, policy.roundingMode),
      );
      if (shareBps > maxShareBps) {
        maxShareBps = shareBps;
        dominantWhId = e.warehouseId;
      }
      const exceeds =
        policy.maxSingleWarehouseShareBps !== null
          ? shareBps > policy.maxSingleWarehouseShareBps
          : null;
      return {
        warehouseId: e.warehouseId,
        availableQuantity: toNormalizedQty(e.availableQtyScaled)!,
        shareBps,
        observedAtUtc: e.observedAtUtc,
        sourceSystem: e.sourceSystem,
        exceedsPolicyThreshold: exceeds,
      };
    });

    let distStatus: WarehouseDistributionStatus;
    let distRisk: WarehouseRiskSeverity;
    let distRationale: string;

    if (reliableEntries.length === 1) {
      distStatus = 'SINGLE_WAREHOUSE_ONLY';
      distRisk = 'LOW';
      distRationale = `Only one warehouse ("${reliableEntries[0].warehouseId}") has comparable verified stock for "${prodId}".`;
    } else if (policy.maxSingleWarehouseShareBps === null) {
      distStatus = 'UNCONFIGURED_POLICY';
      distRisk = 'UNCONFIGURED_POLICY';
      distRationale = `Distribution calculated across ${reliableEntries.length} warehouses, but maxSingleWarehouseShareBps is unconfigured.`;
      findings.push({
        code: WarehouseRiskFindingCode.UnconfiguredDistributionPolicy,
        severity: 'info',
        warehouseId: null,
        productId: prodId,
        field: 'policy.maxSingleWarehouseShareBps',
        explanation: 'Concentration threshold is unconfigured; no default distribution ratio is invented.',
        blocksAssessment: false,
        sourceRefId: null,
      });
    } else if (maxShareBps > policy.maxSingleWarehouseShareBps) {
      distStatus = 'HIGH_CONCENTRATION';
      distRisk = 'MEDIUM';
      distRationale = `Warehouse "${dominantWhId}" holds ${maxShareBps} bps (> policy max ${policy.maxSingleWarehouseShareBps} bps) of comparable stock for "${prodId}".`;
      findings.push({
        code: WarehouseRiskFindingCode.HighWarehouseConcentration,
        severity: 'warning',
        warehouseId: dominantWhId,
        productId: prodId,
        field: 'distribution',
        explanation: distRationale,
        blocksAssessment: false,
        sourceRefId: null,
      });
    } else {
      distStatus = 'WITHIN_CONCENTRATION_POLICY';
      distRisk = 'LOW';
      distRationale = `Max single-warehouse concentration is ${maxShareBps} bps (<= policy max ${policy.maxSingleWarehouseShareBps} bps).`;
    }

    distributionAssessments.push({
      schemaVersion: WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
      productId: prodId as ProductId,
      baseUnitId: commonUnit,
      status: distStatus,
      riskSeverity: distRisk,
      dataQualityStatus: anyStale ? 'STALE' : anyIncomplete || baseFreshnessDegraded ? 'QUALIFIED' : 'VALID',
      evidenceConfidence: anyStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH',
      comparableWarehouseCount: reliableEntries.length,
      excludedWarehouseCount: 0,
      totalComparableQuantity: toNormalizedQty(totalQty),
      maxWarehouseShareBps: maxShareBps >= 0 ? maxShareBps : null,
      dominantWarehouseId: dominantWhId,
      appliedMaxSingleWarehouseShareBps: policy.maxSingleWarehouseShareBps,
      maxObservedTimeSkewMs: maxSkewMs,
      slices: Object.freeze(slices),
      roundingMode: policy.roundingMode,
      rationale: distRationale,
    });
  }

  // 8. Deterministic overall rollups
  const assessedWarehouseCount = warehouseAssessments.filter(
    (w) => w.evidenceAvailability === EvidenceAvailabilityState.Present,
  ).length;
  const missingWarehouseCount = warehouseAssessments.length - assessedWarehouseCount;

  const overallRiskSeverity = worstRisk([
    ...warehouseAssessments.map((w) => w.riskSeverity),
    ...distributionAssessments.map((d) => d.riskSeverity),
  ]);
  const overallDataQualityStatus = worstQuality([
    ...warehouseAssessments.map((w) => w.dataQualityStatus),
    ...distributionAssessments.map((d) => d.dataQualityStatus),
    baseFreshnessDegraded ? 'QUALIFIED' : 'VALID',
    warehouseAssessments.length === 0 ? 'INSUFFICIENT_DATA' : 'VALID',
  ]);
  const overallEvidenceConfidence = worstConfidence([
    ...warehouseAssessments.map((w) => w.evidenceConfidence),
    ...distributionAssessments.map((d) => d.evidenceConfidence),
    baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH',
    warehouseAssessments.length === 0 ? 'LOW' : 'HIGH',
  ]);

  const { findings: sortedFindings, truncatedCount } = sortAndCapFindings(findings);
  const summary: WarehouseIntelligenceSummary = deepFreeze({
    schemaVersion: WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
    algorithmVersion: WAREHOUSE_INTELLIGENCE_ALGORITHM_VERSION,
    assessmentId: safeAssessmentId,
    tenantId: safeTenantId,
    tenantIdentitySource: 'auth_token',
    policyStatus: policy.status,
    appliedPolicyRef:
      policy.policyId && policy.policyVersion
        ? {
            policyId: policy.policyId,
            policyVersion: policy.policyVersion,
            maxSingleWarehouseShareBps: policy.maxSingleWarehouseShareBps,
            maxSnapshotTimeSkewMs: policy.maxSnapshotTimeSkewMs,
            maxEvidenceAgeMs: policy.maxEvidenceAgeMs,
            elevatedRiskProductCountThreshold: policy.elevatedRiskProductCountThreshold,
            roundingMode: policy.roundingMode,
          }
        : null,
    overallRiskSeverity,
    overallDataQualityStatus,
    overallEvidenceConfidence,
    warehouseCount: warehouseAssessments.length,
    assessedWarehouseCount,
    missingWarehouseCount,
    comparableProductCount: distributionAssessments.filter((d) => d.comparableWarehouseCount >= 2).length,
    warehouseAssessments: Object.freeze(warehouseAssessments),
    distributionAssessments: Object.freeze(distributionAssessments),
    severityCounts: countSeverities(findings),
    findings: sortedFindings,
    truncatedFindingCount: truncatedCount,
    limitations: Object.freeze(limitations),
    nonClaims: WAREHOUSE_INTELLIGENCE_NON_CLAIMS,
  });

  return Object.freeze({
    ok: true,
    summary,
    overallDataQualityStatus,
    overallEvidenceConfidence,
    findings: sortedFindings,
    truncatedFindingCount: truncatedCount,
  });
}

/** Produce a strictly JSON-safe representation of a WarehouseIntelligenceSummary (zero raw BigInt). */
export function serializeWarehouseIntelligenceForJson(
  summary: WarehouseIntelligenceSummary,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(summary)) as Record<string, unknown>;
}
