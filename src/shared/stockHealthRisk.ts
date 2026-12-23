/**
 * P3.8.4 — Pure, Deterministic, Read-Only Stock Health & Stockout Risk Engine.
 *
 * Strictly pure, deterministic, isomorphic (browser & Node.js safe),
 * non-mutating, DB-agnostic, and free of replenishment, expiry, dead-stock,
 * excess-stock, financial valuation, or AI prediction logic.
 *
 * AUTHORITIES REUSED:
 * - `QUANTITY_SCALE`, `QUANTITY_SCALE_BIGINT`, `AiAuthorityLevel` (`src/shared/constants.ts`)
 * - `ScaledQuantity`, `scaledQuantityToString`, `serializeScaledQuantity` (`src/shared/quantity.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity`, `InventoryErrorCode` (`src/shared/inventory.ts`)
 * - `validateBatchIdentifierStrict` (`src/shared/batchInventory.ts`)
 * - `EvidenceCondition` (`src/shared/planningContracts.ts`)
 * - P3.8.2 contracts (`src/shared/inventoryEvidenceContracts.ts`)
 * - P3.8.3 contracts & BigInt rounding (`src/shared/demandIntelligence.ts`)
 * - `TenantContext`, `TenantId` (`src/shared/security.ts`)
 * - `WarehouseAccessGrant` (`src/shared/securityTenantIsolationContracts.ts`)
 * - `ProductId` (`src/shared/catalogue.ts`), `UnitId` (`src/shared/catalogueTaxonomy.ts`), `WarehouseId` (`src/shared/warehouse.ts`)
 *
 * HARD BOUNDARIES:
 * - Stock availability comes EXCLUSIVELY from P3.6 availability authority
 *   (`WarehouseAvailabilitySnapshot` shape with `availabilityBasis: 'physical_available'`
 *   and `reservationSubtractedOnce: true`) or P3.8.2 validated evidence explicitly
 *   sourced from `'warehouse_availability_planning'` or `'stock_projection'`.
 * - NEVER reconstructs available stock from raw ledger, batch, or reservation records.
 * - NEVER treats missing/unknown/not-provided stock or demand as zero.
 * - NEVER invents coverage thresholds when policy is unconfigured.
 * - NEVER presents P3.8.3 non-calibrated forecasts as verified historical demand.
 * - NEVER emits guaranteed stockout dates or replenishment/reorder recommendations.
 * - Zero `Date.now()`, zero `Math.random()`, zero DB/network/filesystem/env access, zero mutation.
 */

import { validateBatchIdentifierStrict } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
  QUANTITY_SCALE_BIGINT,
} from './constants.ts';
import {
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  DemandRoundingMode,
  divideBigIntRounded,
  type DemandForecast,
  type DemandProfile,
} from './demandIntelligence.ts';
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
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Versions, Constants & Limits
// ---------------------------------------------------------------------------

export const STOCK_HEALTH_RISK_SCHEMA_VERSION = 'p3.8.4.v1' as const;
export const STOCK_HEALTH_RISK_ALGORITHM_VERSION = 'stock-health-risk-v1' as const;

/**
 * Explicitly trusted `sourceSystem` tags for P3.6 availability authority
 * when supplied through a validated P3.8.2 `InventoryEvidenceSnapshot`.
 * Raw ledger, batch, and reservation snapshots are intentionally excluded.
 */
export const TRUSTED_P36_AVAILABILITY_SOURCES: ReadonlySet<string> = new Set([
  'warehouse_availability_planning',
  'stock_projection',
]);

export type StockHealthStatus =
  | 'HEALTHY'
  | 'WATCH'
  | 'LOW'
  | 'CRITICAL_LOW'
  | 'OUT_OF_STOCK'
  | 'UNCONFIGURED_POLICY'
  | 'INSUFFICIENT_DATA'
  | 'UNRELIABLE_EVIDENCE'
  | 'INVALID';

export type StockoutRiskLevel =
  | 'MINIMAL'
  | 'LOW'
  | 'MEDIUM'
  | 'HIGH'
  | 'CRITICAL'
  | 'UNCONFIGURED_POLICY'
  | 'INDETERMINATE';

export type StockCoverageStatus =
  | 'ESTIMATED'
  | 'ZERO_STOCK'
  | 'UNDEFINED_ZERO_DEMAND'
  | 'UNAVAILABLE_NO_AVAILABLE_STOCK'
  | 'UNAVAILABLE_NO_ELIGIBLE_DEMAND'
  | 'INVALID_INPUT';

export type StockEvidenceConfidence =
  | 'HIGH'
  | 'MODERATE'
  | 'LOW'
  | 'UNVERIFIED'
  | 'INVALID';

export type StockDataQualityStatus =
  | 'VALID'
  | 'QUALIFIED'
  | 'INSUFFICIENT_DATA'
  | 'STALE'
  | 'UNRELIABLE_EVIDENCE'
  | 'INVALID';

export type StockDemandBasis =
  | 'verified_caller_history_profile'
  | 'non_calibrated_baseline_forecast'
  | 'none';

export type StockAvailabilityBasis =
  | 'p36_authority_snapshot'
  | 'p382_evidence_p36_sourced'
  | 'unavailable';

export enum StockRiskFindingCode {
  MalformedInput = 'STK_MALFORMED_INPUT',
  UnsafeObjectStructure = 'STK_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'STK_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'STK_STRUCTURE_LIMIT_EXCEEDED',
  InvalidIdentifier = 'STK_INVALID_IDENTIFIER',
  UntrustedTenantContext = 'STK_UNTRUSTED_TENANT_CONTEXT',
  UnverifiableTenantIdentity = 'STK_UNVERIFIABLE_TENANT_IDENTITY',
  CrossTenantEvidence = 'STK_CROSS_TENANT_EVIDENCE',
  ProductMismatch = 'STK_PRODUCT_MISMATCH',
  WarehouseMismatch = 'STK_WAREHOUSE_MISMATCH',
  UnitMismatch = 'STK_UNIT_MISMATCH',
  UnverifiableWarehouseReference = 'STK_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'STK_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  MissingAvailabilityAuthority = 'STK_MISSING_AVAILABILITY_AUTHORITY',
  UntrustedAvailabilityProvenance = 'STK_UNTRUSTED_AVAILABILITY_PROVENANCE',
  InvalidAvailabilitySnapshot = 'STK_INVALID_AVAILABILITY_SNAPSHOT',
  IncompleteAvailabilitySnapshot = 'STK_INCOMPLETE_AVAILABILITY_SNAPSHOT',
  UnavailableStockQuantity = 'STK_UNAVAILABLE_STOCK_QUANTITY',
  NegativeStockQuantity = 'STK_NEGATIVE_STOCK_QUANTITY',
  StaleAvailabilityEvidence = 'STK_STALE_AVAILABILITY_EVIDENCE',
  UnreliableAvailabilityEvidence = 'STK_UNRELIABLE_AVAILABILITY_EVIDENCE',
  FreshnessUnverifiedNoReferenceTime = 'STK_FRESHNESS_UNVERIFIED_NO_REF_TIME',
  MissingEligibleDemand = 'STK_MISSING_ELIGIBLE_DEMAND',
  ZeroDemandRate = 'STK_ZERO_DEMAND_RATE',
  NegativeDemandForbidden = 'STK_NEGATIVE_DEMAND_FORBIDDEN',
  UnreliableDemandEvidence = 'STK_UNRELIABLE_DEMAND_EVIDENCE',
  InsufficientDemandCoverage = 'STK_INSUFFICIENT_DEMAND_COVERAGE',
  NonCalibratedForecastUsed = 'STK_NON_CALIBRATED_FORECAST_USED',
  ForecastDisallowedByPolicy = 'STK_FORECAST_DISALLOWED_BY_POLICY',
  InvalidPolicy = 'STK_INVALID_POLICY',
  UnconfiguredPolicy = 'STK_UNCONFIGURED_POLICY',
  ExplicitZeroStock = 'STK_EXPLICIT_ZERO_STOCK',
  CoverageBelowCritical = 'STK_COVERAGE_BELOW_CRITICAL',
  CoverageBelowLow = 'STK_COVERAGE_BELOW_LOW',
  CoverageBelowWatch = 'STK_COVERAGE_BELOW_WATCH',
  ConflictingInputs = 'STK_CONFLICTING_INPUTS',
  ArithmeticOverflow = 'STK_ARITHMETIC_OVERFLOW',
  InvalidTimestamp = 'STK_INVALID_TIMESTAMP',
  FutureDatedEvidence = 'STK_FUTURE_DATED_EVIDENCE',
}

export interface StockRiskFinding {
  readonly code: StockRiskFindingCode;
  readonly severity: InventoryDataQualitySeverity;
  readonly field: string;
  readonly explanation: string;
  readonly blocksAssessment: boolean;
  readonly sourceRefId: string | null;
}

export interface StockHealthNonClaims {
  readonly isInventoryAuthority: false;
  readonly isAvailabilityCalculator: false;
  readonly isGuaranteedStockoutDate: false;
  readonly isReplenishmentRecommendation: false;
  readonly isExpiryRiskAssessment: false;
  readonly isDeadOrExcessStockAssessment: false;
  readonly isFinancialValuation: false;
  readonly isLiveSalesData: false;
  readonly isPersisted: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const STOCK_HEALTH_NON_CLAIMS: StockHealthNonClaims = Object.freeze({
  isInventoryAuthority: false,
  isAvailabilityCalculator: false,
  isGuaranteedStockoutDate: false,
  isReplenishmentRecommendation: false,
  isExpiryRiskAssessment: false,
  isDeadOrExcessStockAssessment: false,
  isFinancialValuation: false,
  isLiveSalesData: false,
  isPersisted: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Public Input & Policy Contracts
// ---------------------------------------------------------------------------

/**
 * Structural read-only mirror of P3.6 `WarehouseAvailabilitySnapshot`
 * (`server/modules/core-distribution/inventory/warehouseAvailabilityPlanning.ts:240`).
 * Never imports server code into `src/shared/`.
 * Never recomputes `physicalAvailable - reserved`.
 */
export interface P36AvailabilityAuthorityInput {
  readonly ok: true;
  readonly isReadOnly: true;
  readonly executionAuthorized: false;
  readonly mutatedState: false;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId?: UnitId;
  readonly availabilityBasis: 'physical_available';
  readonly reservationSubtractedOnce: true;
  /** Exact scaled integer string (QUANTITY_SCALE = 1000) computed by P3.6. */
  readonly totalNetAvailableQty: string;
  readonly completeness?: {
    readonly isComplete: boolean;
    readonly status?: string;
  };
  /** Optional explicit ISO-8601 snapshot timestamp for freshness checks. */
  readonly asOf?: string | null;
  readonly snapshotRefId?: string | null;
}

export interface StockHealthPolicy {
  readonly policyId: string;
  readonly policyVersion: string;
  /** Non-negative scaled days (QUANTITY_SCALE = 1000). Never defaulted when omitted. */
  readonly criticalDaysThresholdScaled: string | null;
  /** Non-negative scaled days >= criticalDaysThresholdScaled. Never defaulted when omitted. */
  readonly lowDaysThresholdScaled: string | null;
  /** Non-negative scaled days >= lowDaysThresholdScaled. Never defaulted when omitted. */
  readonly watchDaysThresholdScaled: string | null;
  /** Optional minimum demand coverage ratio in basis points (0..10000). */
  readonly minDemandCoverageRatioBps?: number | null;
  /** Explicit opt-in required to use non-calibrated P3.8.3 baseline forecasts (default: false). */
  readonly allowNonCalibratedForecast?: boolean;
  /** Preference when both profile and forecast are provided (default: 'profile'). */
  readonly preferredDemandSource?: 'profile' | 'forecast';
  /** Deterministic BigInt rounding mode reused from P3.8.3 (default: HALF_UP). */
  readonly roundingMode?: DemandRoundingMode;
  /** Optional explicit freshness max age (ms) evaluated against options.referenceTime. */
  readonly maxAvailabilityAgeMs?: number | null;
}

export interface StockHealthEvaluationInput {
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId?: UnitId | null;
  /** Option A: Direct structural P3.6 availability snapshot (read-only). */
  readonly p36AvailabilitySnapshot?: P36AvailabilityAuthorityInput | null;
  /** Option B: Validated P3.8.2 evidence snapshot explicitly sourced from P3.6 authority. */
  readonly inventoryEvidence?: {
    readonly snapshot: InventoryEvidenceSnapshot;
    readonly quality: InventoryDataQuality;
  } | null;
  /** Optional descriptive P3.8.3 demand profile (isForecast: false). */
  readonly demandProfile?: DemandProfile | null;
  /** Optional non-calibrated P3.8.3 baseline forecast (isForecast: true). */
  readonly demandForecast?: DemandForecast | null;
  /** Explicit caller-supplied policy; null/undefined resolves to UNCONFIGURED_POLICY (zero invented defaults). */
  readonly policy?: StockHealthPolicy | null;
}

export interface StockHealthEvaluationOptions {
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
// Public Output Contracts
// ---------------------------------------------------------------------------

export interface ScaledDaysEstimate {
  readonly scaledInteger: string;
  readonly scale: typeof QUANTITY_SCALE;
  readonly decimalString: string;
  readonly wholeDaysFloor: string;
  readonly isEstimate: true;
  readonly isGuaranteedStockoutDate: false;
}

export interface StockCoverageAssessment {
  readonly schemaVersion: typeof STOCK_HEALTH_RISK_SCHEMA_VERSION;
  readonly status: StockCoverageStatus;
  readonly availabilityBasis: StockAvailabilityBasis;
  readonly availableQuantity: NormalizedEvidenceQuantity | null;
  readonly demandBasis: StockDemandBasis;
  readonly dailyDemandRate: NormalizedEvidenceQuantity | null;
  readonly isDemandForecast: boolean;
  readonly isDemandCalibrated: false;
  readonly estimatedDaysOfCoverage: ScaledDaysEstimate | null;
  readonly roundingMode: DemandRoundingMode;
  readonly stockoutTimingPrecision: 'ESTIMATED_DAYS_ONLY_NOT_GUARANTEED';
  readonly note: string;
}

export interface StockoutRiskAssessment {
  readonly schemaVersion: typeof STOCK_HEALTH_RISK_SCHEMA_VERSION;
  readonly riskLevel: StockoutRiskLevel;
  readonly riskBasis:
    | 'factual_zero_stock'
    | 'threshold_critical'
    | 'threshold_low'
    | 'threshold_watch'
    | 'above_watch_threshold'
    | 'unconfigured_policy'
    | 'indeterminate';
  /** Explicitly separated from `riskLevel`. */
  readonly evidenceConfidence: StockEvidenceConfidence;
  readonly dataQualityStatus: StockDataQualityStatus;
  readonly policyStatus: 'CONFIGURED' | 'UNCONFIGURED' | 'INVALID';
  readonly isEstimateOnly: true;
  readonly isGuaranteedStockoutDate: false;
  readonly rationale: string;
}

export interface StockHealthAssessment {
  readonly schemaVersion: typeof STOCK_HEALTH_RISK_SCHEMA_VERSION;
  readonly algorithmVersion: typeof STOCK_HEALTH_RISK_ALGORITHM_VERSION;
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId | null;
  readonly healthStatus: StockHealthStatus;
  /** Evidence quality & confidence kept strictly separate from health/risk severity. */
  readonly dataQualityStatus: StockDataQualityStatus;
  readonly evidenceConfidence: StockEvidenceConfidence;
  readonly policyStatus: 'CONFIGURED' | 'UNCONFIGURED' | 'INVALID';
  readonly appliedPolicyRef: {
    readonly policyId: string;
    readonly policyVersion: string;
    readonly criticalDaysThresholdScaled: string;
    readonly lowDaysThresholdScaled: string;
    readonly watchDaysThresholdScaled: string;
    readonly allowNonCalibratedForecast: boolean;
    readonly preferredDemandSource: 'profile' | 'forecast';
    readonly minDemandCoverageRatioBps: number | null;
    readonly maxAvailabilityAgeMs: number | null;
  } | null;
  readonly coverage: StockCoverageAssessment;
  readonly stockoutRisk: StockoutRiskAssessment;
  readonly sourceProvenance: {
    readonly availabilitySourceRefId: string | null;
    readonly availabilitySourceSystem: string | null;
    readonly availabilityObservedAtUtc: string | null;
    readonly demandEvidenceId: string | null;
    readonly demandSourceRefIds: readonly string[];
    readonly demandAlgorithmVersion: string | null;
    readonly forecastConfidenceCalibration: 'NOT_CALIBRATED' | null;
  };
  readonly severityCounts: Readonly<Record<InventoryDataQualitySeverity, number>>;
  readonly findings: readonly StockRiskFinding[];
  readonly truncatedFindingCount: number;
  readonly limitations: readonly string[];
  readonly nonClaims: StockHealthNonClaims;
}

export interface StockHealthRiskResult {
  readonly ok: boolean;
  readonly assessment: StockHealthAssessment | null;
  readonly dataQualityStatus: StockDataQualityStatus;
  readonly evidenceConfidence: StockEvidenceConfidence;
  readonly findings: readonly StockRiskFinding[];
  readonly truncatedFindingCount: number;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (No Floats, No Getters, No Mutation, No Date.now())
// ---------------------------------------------------------------------------

const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set(Object.values(DemandRoundingMode));
const SEVERITY_RANK: Readonly<Record<InventoryDataQualitySeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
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

function toScaledDaysEstimate(
  scaledDays: bigint,
  wholeDaysFloor: bigint,
): ScaledDaysEstimate | null {
  if (scaledDays < 0n || scaledDays > MAX_INVENTORY_SCALED_QUANTITY) return null;
  const scaled = scaledDays as ScaledQuantity;
  return Object.freeze({
    scaledInteger: serializeScaledQuantity(scaled),
    scale: QUANTITY_SCALE,
    decimalString: scaledQuantityToString(scaled),
    wholeDaysFloor: wholeDaysFloor.toString(),
    isEstimate: true,
    isGuaranteedStockoutDate: false,
  });
}

function scanObjectSafety(
  value: unknown,
  path: string,
  depth: number,
  state: { nodes: number; readonly maxDepth: number; readonly maxCollection: number; readonly maxNodes: number },
  findings: StockRiskFinding[],
  seen = new WeakSet<object>(),
): void {
  if (value === null || typeof value !== 'object') return;
  const obj = value as object;
  if (seen.has(obj)) {
    findings.push({
      code: StockRiskFindingCode.UnsafeObjectStructure,
      severity: 'critical',
      field: path,
      explanation: 'Cyclic object reference detected in input payload.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return;
  }
  if (depth > state.maxDepth) {
    findings.push({
      code: StockRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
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
      code: StockRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
      field: path,
      explanation: `Total node count exceeded maximum limit of ${state.maxNodes}.`,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return;
  }
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      if (obj.length > state.maxCollection) {
        findings.push({
          code: StockRiskFindingCode.StructureLimitExceeded,
          severity: 'critical',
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
            code: StockRiskFindingCode.UnsafeObjectStructure,
            severity: 'critical',
            field: `${path}[${i}]`,
            explanation: 'Accessor property (getter/setter) is forbidden on untrusted input.',
            blocksAssessment: true,
            sourceRefId: null,
          });
          continue;
        }
        scanObjectSafety(desc.value, `${path}[${i}]`, depth + 1, state, findings, seen);
      }
      return;
    }

    if (!isPlainObjectSafe(obj)) {
      findings.push({
        code: StockRiskFindingCode.UnsafeObjectStructure,
        severity: 'critical',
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
        code: StockRiskFindingCode.StructureLimitExceeded,
        severity: 'critical',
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
          code: StockRiskFindingCode.PrototypePollutionKey,
          severity: 'critical',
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
          code: StockRiskFindingCode.UnsafeObjectStructure,
          severity: 'critical',
          field: `${path}.${key}`,
          explanation: 'Accessor property (getter/setter) is forbidden on untrusted input.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        continue;
      }
      scanObjectSafety(desc.value, `${path}.${key}`, depth + 1, state, findings, seen);
    }
  } finally {
    seen.delete(obj);
  }
}

function sortAndCapFindings(
  rawFindings: readonly StockRiskFinding[],
): { readonly findings: readonly StockRiskFinding[]; readonly truncatedCount: number } {
  const dedup = new Map<string, StockRiskFinding>();
  for (const f of rawFindings) {
    const key = JSON.stringify([f.code, f.severity, f.field, f.sourceRefId, f.explanation]);
    dedup.set(key, f);
  }
  const sorted = [...dedup.values()].sort((a, b) => {
    const sr = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sr !== 0) return sr;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    if (a.field !== b.field) return a.field < b.field ? -1 : 1;
    const as = a.sourceRefId ?? '';
    const bs = b.sourceRefId ?? '';
    if (as !== bs) return as < bs ? -1 : 1;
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

function buildSeverityCounts(
  rawFindings: readonly StockRiskFinding[],
): Readonly<Record<InventoryDataQualitySeverity, number>> {
  const counts = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const f of rawFindings) counts[f.severity]++;
  return Object.freeze(counts);
}

// ---------------------------------------------------------------------------
// Primary Pure Stock Health & Stockout Risk Evaluator
// ---------------------------------------------------------------------------

/**
 * Purely evaluate stock health, days-of-coverage estimate, and stockout risk
 * strictly from P3.6-sourced availability and eligible P3.8.3 demand inputs.
 */
export function evaluateStockHealthAndRisk(
  rawInput: unknown,
  options: StockHealthEvaluationOptions = {},
): StockHealthRiskResult {
  const findings: StockRiskFinding[] = [];
  const failEarly = (
    dqStatus: StockDataQualityStatus = 'INVALID',
    conf: StockEvidenceConfidence = 'INVALID',
  ): StockHealthRiskResult => {
    const { findings: sorted, truncatedCount } = sortAndCapFindings(findings);
    return deepFreeze({
      ok: false,
      assessment: null,
      dataQualityStatus: dqStatus,
      evidenceConfidence: conf,
      findings: sorted,
      truncatedFindingCount: truncatedCount,
    });
  };

  // 1. Validate explicit referenceTime (never Date.now())
  let refTime: NormalizedTimestamp | null = null;
  if (options.referenceTime !== undefined && options.referenceTime !== null) {
    const rt = parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime');
    if (!rt.valid) {
      findings.push({
        code: StockRiskFindingCode.InvalidTimestamp,
        severity: 'error',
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

  // 2. Structural safety scan (prototype pollution, accessors, cycles, depth/size limits)
  if (!isPlainObjectSafe(rawInput)) {
    findings.push({
      code: StockRiskFindingCode.MalformedInput,
      severity: 'critical',
      field: 'input',
      explanation: 'Stock health evaluation input must be a plain object.',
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
      maxDepth: options.maxNestingDepth ?? MAX_EVIDENCE_NESTING_DEPTH + 4,
      maxCollection: options.maxCollectionSize ?? Math.max(MAX_EVIDENCE_COLLECTION_SIZE, 1000),
      maxNodes: options.maxTotalNodes ?? Math.max(MAX_EVIDENCE_TOTAL_NODES, 16_000),
    },
    findings,
  );
  if (
    findings.some(
      (f) =>
        f.code === StockRiskFindingCode.PrototypePollutionKey ||
        f.code === StockRiskFindingCode.UnsafeObjectStructure ||
        f.code === StockRiskFindingCode.StructureLimitExceeded,
    )
  ) {
    return failEarly();
  }

  const raw = rawInput as Record<string, unknown>;

  // 3. Core identifiers & trusted tenant boundary
  const aIdRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'assessmentId').value, 'input.assessmentId');
  const assessmentId = aIdRes.valid ? aIdRes.value : null;
  if (!aIdRes.valid) {
    findings.push({
      code: StockRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'input.assessmentId',
      explanation: aIdRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const trustedCtx = options.trustedTenantContext ?? null;
  let trustedTenantId: TenantId | null = null;
  if (!trustedCtx) {
    findings.push({
      code: StockRiskFindingCode.UnverifiableTenantIdentity,
      severity: 'critical',
      field: 'options.trustedTenantContext',
      explanation: 'Trusted auth_token TenantContext is required.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (trustedCtx.source !== 'auth_token') {
    findings.push({
      code: StockRiskFindingCode.UntrustedTenantContext,
      severity: 'critical',
      field: 'options.trustedTenantContext.source',
      explanation: `TenantContext source "${trustedCtx.source}" is untrusted; expected "auth_token".`,
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else {
    const tcRes = validateBatchIdentifierStrict(trustedCtx.tenantId, 'trustedTenantContext.tenantId');
    if (!tcRes.valid) {
      findings.push({
        code: StockRiskFindingCode.UntrustedTenantContext,
        severity: 'critical',
        field: 'options.trustedTenantContext.tenantId',
        explanation: tcRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      trustedTenantId = tcRes.value as TenantId;
    }
  }

  const pTenantRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'tenantId').value, 'input.tenantId');
  if (!pTenantRes.valid) {
    findings.push({
      code: StockRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'input.tenantId',
      explanation: pTenantRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (trustedTenantId && pTenantRes.value !== trustedTenantId) {
    findings.push({
      code: StockRiskFindingCode.CrossTenantEvidence,
      severity: 'critical',
      field: 'input.tenantId',
      explanation: `Input tenantId "${pTenantRes.value}" mismatches trusted tenant "${trustedTenantId}".`,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const prodRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'productId').value, 'input.productId');
  const productId = prodRes.valid ? (prodRes.value as ProductId) : null;
  if (!prodRes.valid) {
    findings.push({
      code: StockRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'input.productId',
      explanation: prodRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const rawUnit = readOwnDataProp(raw, 'baseUnitId').value;
  let baseUnitId: UnitId | null = null;
  if (rawUnit !== null && rawUnit !== undefined) {
    const uRes = validateBatchIdentifierStrict(rawUnit, 'input.baseUnitId');
    if (!uRes.valid) {
      findings.push({
        code: StockRiskFindingCode.InvalidIdentifier,
        severity: 'error',
        field: 'input.baseUnitId',
        explanation: uRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      baseUnitId = uRes.value as UnitId;
    }
  }

  const rawWh = readOwnDataProp(raw, 'warehouseId').value;
  let warehouseId: WarehouseId | null = null;
  if (rawWh !== null && rawWh !== undefined) {
    const whRes = validateBatchIdentifierStrict(rawWh, 'input.warehouseId');
    if (!whRes.valid) {
      findings.push({
        code: StockRiskFindingCode.InvalidIdentifier,
        severity: 'error',
        field: 'input.warehouseId',
        explanation: whRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      warehouseId = whRes.value as WarehouseId;
      const grant = options.warehouseAccessGrant;
      if (!grant || grant.status === 'unavailable') {
        findings.push({
          code: StockRiskFindingCode.UnverifiableWarehouseReference,
          severity: 'warning',
          field: 'input.warehouseId',
          explanation: 'Warehouse reference cannot be authoritatively verified (MW-GAP-10 / grant unavailable).',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (trustedTenantId && grant.tenantId !== trustedTenantId) {
        findings.push({
          code: StockRiskFindingCode.CrossTenantEvidence,
          severity: 'critical',
          field: 'options.warehouseAccessGrant.tenantId',
          explanation: 'Warehouse access grant belongs to a different tenant.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (!grant.allowedWarehouseIds.includes(warehouseId)) {
        findings.push({
          code: StockRiskFindingCode.UnauthorizedWarehouseReference,
          severity: 'critical',
          field: 'input.warehouseId',
          explanation: `Warehouse "${warehouseId}" is outside authorized warehouse access grant.`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      }
    }
  }

  // 4. Policy validation (NEVER invent default coverage thresholds!)
  const rawPolicy = readOwnDataProp(raw, 'policy').value;
  let policyStatus: 'CONFIGURED' | 'UNCONFIGURED' | 'INVALID' = 'UNCONFIGURED';
  let roundingMode: DemandRoundingMode = DemandRoundingMode.HalfUp;
  let allowNonCalibratedForecast = false;
  let preferredDemandSource: 'profile' | 'forecast' = 'profile';
  let minDemandCoverageRatioBps: number | null = null;
  let maxAvailabilityAgeMs: number | null = null;
  let criticalDays: bigint | null = null;
  let lowDays: bigint | null = null;
  let watchDays: bigint | null = null;
  let appliedPolicyRef: StockHealthAssessment['appliedPolicyRef'] = null;

  if (rawPolicy === null || rawPolicy === undefined) {
    findings.push({
      code: StockRiskFindingCode.UnconfiguredPolicy,
      severity: 'info',
      field: 'input.policy',
      explanation: 'No stock health policy provided; thresholds are never invented (UNCONFIGURED_POLICY).',
      blocksAssessment: false,
      sourceRefId: null,
    });
  } else if (!isPlainObjectSafe(rawPolicy)) {
    policyStatus = 'INVALID';
    findings.push({
      code: StockRiskFindingCode.InvalidPolicy,
      severity: 'error',
      field: 'input.policy',
      explanation: 'policy must be a plain object or null.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else {
    const pIdRes = validateBatchIdentifierStrict(readOwnDataProp(rawPolicy, 'policyId').value, 'policy.policyId');
    const pVerRes = validateBatchIdentifierStrict(readOwnDataProp(rawPolicy, 'policyVersion').value, 'policy.policyVersion');
    const rmRaw = readOwnDataProp(rawPolicy, 'roundingMode').value;
    if (rmRaw !== undefined) {
      if (typeof rmRaw !== 'string' || !VALID_ROUNDING_MODES.has(rmRaw)) {
        policyStatus = 'INVALID';
        findings.push({
          code: StockRiskFindingCode.InvalidPolicy,
          severity: 'error',
          field: 'policy.roundingMode',
          explanation: `Invalid roundingMode "${String(rmRaw)}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        roundingMode = rmRaw as DemandRoundingMode;
      }
    }
    const allowFcRaw = readOwnDataProp(rawPolicy, 'allowNonCalibratedForecast').value;
    if (allowFcRaw !== undefined) {
      if (typeof allowFcRaw !== 'boolean') {
        policyStatus = 'INVALID';
        findings.push({
          code: StockRiskFindingCode.InvalidPolicy,
          severity: 'error',
          field: 'policy.allowNonCalibratedForecast',
          explanation: 'allowNonCalibratedForecast must be a boolean.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        allowNonCalibratedForecast = allowFcRaw;
      }
    }
    const prefRaw = readOwnDataProp(rawPolicy, 'preferredDemandSource').value;
    if (prefRaw !== undefined) {
      if (prefRaw !== 'profile' && prefRaw !== 'forecast') {
        policyStatus = 'INVALID';
        findings.push({
          code: StockRiskFindingCode.InvalidPolicy,
          severity: 'error',
          field: 'policy.preferredDemandSource',
          explanation: 'preferredDemandSource must be "profile" or "forecast".',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        preferredDemandSource = prefRaw;
      }
    }
    const minCovRaw = readOwnDataProp(rawPolicy, 'minDemandCoverageRatioBps').value;
    if (minCovRaw !== undefined && minCovRaw !== null) {
      if (typeof minCovRaw !== 'number' || !Number.isInteger(minCovRaw) || minCovRaw < 0 || minCovRaw > 10_000) {
        policyStatus = 'INVALID';
        findings.push({
          code: StockRiskFindingCode.InvalidPolicy,
          severity: 'error',
          field: 'policy.minDemandCoverageRatioBps',
          explanation: 'minDemandCoverageRatioBps must be an integer in [0, 10000].',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        minDemandCoverageRatioBps = minCovRaw;
      }
    }
    const maxAgeRaw = readOwnDataProp(rawPolicy, 'maxAvailabilityAgeMs').value;
    if (maxAgeRaw !== undefined && maxAgeRaw !== null) {
      if (typeof maxAgeRaw !== 'number' || !Number.isFinite(maxAgeRaw) || maxAgeRaw < 0) {
        policyStatus = 'INVALID';
        findings.push({
          code: StockRiskFindingCode.InvalidPolicy,
          severity: 'error',
          field: 'policy.maxAvailabilityAgeMs',
          explanation: 'maxAvailabilityAgeMs must be a non-negative finite number.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        maxAvailabilityAgeMs = maxAgeRaw;
      }
    }

    const critRaw = readOwnDataProp(rawPolicy, 'criticalDaysThresholdScaled').value;
    const lowRaw = readOwnDataProp(rawPolicy, 'lowDaysThresholdScaled').value;
    const watchRaw = readOwnDataProp(rawPolicy, 'watchDaysThresholdScaled').value;
    const allThresholdsNull =
      (critRaw === null || critRaw === undefined) &&
      (lowRaw === null || lowRaw === undefined) &&
      (watchRaw === null || watchRaw === undefined);

    if (!pIdRes.valid || !pVerRes.valid) {
      policyStatus = 'INVALID';
      findings.push({
        code: StockRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'input.policy',
        explanation: 'Configured policy requires valid policyId and policyVersion.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else if (allThresholdsNull) {
      policyStatus = 'UNCONFIGURED';
      findings.push({
        code: StockRiskFindingCode.UnconfiguredPolicy,
        severity: 'info',
        field: 'input.policy',
        explanation: 'Policy omits coverage thresholds; stock health classification remains UNCONFIGURED_POLICY.',
        blocksAssessment: false,
        sourceRefId: null,
      });
    } else {
      const cRes = parseInventoryScaledQuantity(critRaw, { allowNegative: false, fieldName: 'policy.criticalDaysThresholdScaled' });
      const lRes = parseInventoryScaledQuantity(lowRaw, { allowNegative: false, fieldName: 'policy.lowDaysThresholdScaled' });
      const wRes = parseInventoryScaledQuantity(watchRaw, { allowNegative: false, fieldName: 'policy.watchDaysThresholdScaled' });
      if (!cRes.valid || !lRes.valid || !wRes.valid) {
        policyStatus = 'INVALID';
        findings.push({
          code: StockRiskFindingCode.InvalidPolicy,
          severity: 'error',
          field: 'input.policy',
          explanation: 'Coverage thresholds must all be non-negative scaled integer strings (QUANTITY_SCALE = 1000).',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (cRes.value > lRes.value || lRes.value > wRes.value) {
        policyStatus = 'INVALID';
        findings.push({
          code: StockRiskFindingCode.InvalidPolicy,
          severity: 'error',
          field: 'input.policy',
          explanation: 'Thresholds must satisfy critical <= low <= watch.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (policyStatus !== 'INVALID') {
        criticalDays = cRes.value;
        lowDays = lRes.value;
        watchDays = wRes.value;
        policyStatus = 'CONFIGURED';
        appliedPolicyRef = Object.freeze({
          policyId: pIdRes.value,
          policyVersion: pVerRes.value,
          criticalDaysThresholdScaled: serializeScaledQuantity(cRes.value),
          lowDaysThresholdScaled: serializeScaledQuantity(lRes.value),
          watchDaysThresholdScaled: serializeScaledQuantity(wRes.value),
          allowNonCalibratedForecast,
          preferredDemandSource,
          minDemandCoverageRatioBps,
          maxAvailabilityAgeMs,
        });
      }
    }
  }

  // 5. Availability Authority Extraction (EXCLUSIVELY P3.6 snapshot or P3.6-sourced P3.8.2 evidence)
  const rawP36 = readOwnDataProp(raw, 'p36AvailabilitySnapshot').value;
  const rawP382 = readOwnDataProp(raw, 'inventoryEvidence').value;
  let availabilityBasis: StockAvailabilityBasis = 'unavailable';
  let availableQtyScaled: bigint | null = null;
  let availabilitySourceRefId: string | null = null;
  let availabilitySourceSystem: string | null = null;
  let availabilityObservedAt: NormalizedTimestamp | null = null;
  let availabilityIsStale = false;
  let availabilityIsIncomplete = false;
  let availabilityIsUnreliable = false;

  if (rawP36 !== null && rawP36 !== undefined && rawP382 !== null && rawP382 !== undefined) {
    // Both supplied — validate consistency, never silently pick arbitrarily
    if (
      isPlainObjectSafe(rawP36) &&
      isPlainObjectSafe(rawP382) &&
      isPlainObjectSafe(rawP382.snapshot)
    ) {
      const p36Qty = parseInventoryScaledQuantity(rawP36.totalNetAvailableQty, { allowNegative: true });
      const snap = rawP382.snapshot as unknown as InventoryEvidenceSnapshot;
      const availEntry = Array.isArray(snap.entries)
        ? snap.entries.find((e) => e.category === SupportedEvidenceCategory.AvailableQuantity)
        : undefined;
      if (
        p36Qty.valid &&
        availEntry?.availability === EvidenceAvailabilityState.Present &&
        availEntry.value
      ) {
        const evQty = parseScaledQuantityFromEvidence(availEntry.value as NormalizedEvidenceQuantity);
        if (evQty !== p36Qty.value) {
          findings.push({
            code: StockRiskFindingCode.ConflictingInputs,
            severity: 'critical',
            field: 'input.p36AvailabilitySnapshot',
            explanation: `Conflicting available quantities between p36AvailabilitySnapshot (${p36Qty.value}) and inventoryEvidence (${evQty}).`,
            blocksAssessment: true,
            sourceRefId: null,
          });
        }
      }
    }
  }

  if (rawP36 !== null && rawP36 !== undefined) {
    if (!isPlainObjectSafe(rawP36)) {
      findings.push({
        code: StockRiskFindingCode.InvalidAvailabilitySnapshot,
        severity: 'critical',
        field: 'input.p36AvailabilitySnapshot',
        explanation: 'p36AvailabilitySnapshot must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else if (
      rawP36.ok !== true ||
      rawP36.isReadOnly !== true ||
      rawP36.executionAuthorized !== false ||
      rawP36.mutatedState !== false ||
      rawP36.availabilityBasis !== 'physical_available' ||
      rawP36.reservationSubtractedOnce !== true
    ) {
      findings.push({
        code: StockRiskFindingCode.UntrustedAvailabilityProvenance,
        severity: 'critical',
        field: 'input.p36AvailabilitySnapshot',
        explanation: 'Snapshot does not satisfy P3.6 authority invariants (ok: true, isReadOnly: true, executionAuthorized: false, mutatedState: false, availabilityBasis: "physical_available", reservationSubtractedOnce: true).',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      if (trustedTenantId && rawP36.tenantId !== trustedTenantId) {
        findings.push({
          code: StockRiskFindingCode.CrossTenantEvidence,
          severity: 'critical',
          field: 'input.p36AvailabilitySnapshot.tenantId',
          explanation: `P3.6 snapshot tenantId "${String(rawP36.tenantId)}" mismatches trusted tenant "${trustedTenantId}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      }
      if (productId && rawP36.productId !== productId) {
        findings.push({
          code: StockRiskFindingCode.ProductMismatch,
          severity: 'error',
          field: 'input.p36AvailabilitySnapshot.productId',
          explanation: `P3.6 snapshot productId "${String(rawP36.productId)}" mismatches input productId "${productId}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      }
      if (warehouseId !== rawP36.warehouseId) {
        findings.push({
          code: StockRiskFindingCode.WarehouseMismatch,
          severity: 'error',
          field: 'input.p36AvailabilitySnapshot.warehouseId',
          explanation: `P3.6 snapshot warehouseId "${String(rawP36.warehouseId)}" mismatches input warehouseId "${String(warehouseId)}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      }
      if (baseUnitId && rawP36.baseUnitId !== undefined && rawP36.baseUnitId !== baseUnitId) {
        findings.push({
          code: StockRiskFindingCode.UnitMismatch,
          severity: 'error',
          field: 'input.p36AvailabilitySnapshot.baseUnitId',
          explanation: `P3.6 snapshot baseUnitId "${String(rawP36.baseUnitId)}" mismatches input baseUnitId "${baseUnitId}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (!baseUnitId && typeof rawP36.baseUnitId === 'string') {
        baseUnitId = rawP36.baseUnitId as UnitId;
      }

      const comp = rawP36.completeness;
      if (comp && isPlainObjectSafe(comp) && comp.isComplete === false) {
        availabilityIsIncomplete = true;
        findings.push({
          code: StockRiskFindingCode.IncompleteAvailabilitySnapshot,
          severity: 'warning',
          field: 'input.p36AvailabilitySnapshot.completeness',
          explanation: 'P3.6 availability snapshot reports incomplete projection coverage.',
          blocksAssessment: false,
          sourceRefId: null,
        });
      }

      if (rawP36.asOf !== undefined && rawP36.asOf !== null) {
        const tsRes = parseStrictIsoTimestamp(rawP36.asOf, 'p36AvailabilitySnapshot.asOf');
        if (!tsRes.valid) {
          findings.push({
            code: StockRiskFindingCode.InvalidTimestamp,
            severity: 'error',
            field: 'input.p36AvailabilitySnapshot.asOf',
            explanation: tsRes.explanation,
            blocksAssessment: true,
            sourceRefId: null,
          });
        } else {
          availabilityObservedAt = tsRes.value;
        }
      }

      const qtyRes = parseInventoryScaledQuantity(rawP36.totalNetAvailableQty, {
        allowNegative: true,
        fieldName: 'p36AvailabilitySnapshot.totalNetAvailableQty',
      });
      if (!qtyRes.valid) {
        findings.push({
          code:
            qtyRes.code === InventoryErrorCode.QuantityOverflow
              ? StockRiskFindingCode.ArithmeticOverflow
              : StockRiskFindingCode.InvalidAvailabilitySnapshot,
          severity: 'error',
          field: 'input.p36AvailabilitySnapshot.totalNetAvailableQty',
          explanation: qtyRes.message,
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (qtyRes.value < 0n) {
        findings.push({
          code: StockRiskFindingCode.NegativeStockQuantity,
          severity: 'error',
          field: 'input.p36AvailabilitySnapshot.totalNetAvailableQty',
          explanation: 'Negative net available quantity cannot be used for coverage calculation.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        availableQtyScaled = qtyRes.value;
        availabilityBasis = 'p36_authority_snapshot';
        availabilitySourceSystem = 'warehouse_availability_planning';
        availabilitySourceRefId =
          typeof rawP36.snapshotRefId === 'string' && rawP36.snapshotRefId.length > 0
            ? rawP36.snapshotRefId
            : null;
      }
    }
  } else if (rawP382 !== null && rawP382 !== undefined) {
    if (!isPlainObjectSafe(rawP382) || !isPlainObjectSafe(rawP382.snapshot) || !isPlainObjectSafe(rawP382.quality)) {
      findings.push({
        code: StockRiskFindingCode.InvalidAvailabilitySnapshot,
        severity: 'critical',
        field: 'input.inventoryEvidence',
        explanation: 'inventoryEvidence must contain plain snapshot and quality objects from P3.8.2.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      const snap = rawP382.snapshot as unknown as InventoryEvidenceSnapshot;
      const qual = rawP382.quality as unknown as InventoryDataQuality;
      if (snap.schemaVersion !== INVENTORY_EVIDENCE_SCHEMA_VERSION || qual.schemaVersion !== INVENTORY_EVIDENCE_SCHEMA_VERSION) {
        findings.push({
          code: StockRiskFindingCode.InvalidAvailabilitySnapshot,
          severity: 'critical',
          field: 'input.inventoryEvidence.snapshot.schemaVersion',
          explanation: `Expected P3.8.2 schemaVersion "${INVENTORY_EVIDENCE_SCHEMA_VERSION}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        if (qual.status === 'INVALID' || !qual.isUsableDownstream) {
          findings.push({
            code: StockRiskFindingCode.UnreliableAvailabilityEvidence,
            severity: 'error',
            field: 'input.inventoryEvidence.quality',
            explanation: `P3.8.2 evidence quality status is "${qual.status}" (isUsableDownstream: ${String(qual.isUsableDownstream)}).`,
            blocksAssessment: true,
            sourceRefId: null,
          });
        }
        if (qual.freshness?.status === 'STALE') {
          availabilityIsStale = true;
          findings.push({
            code: StockRiskFindingCode.StaleAvailabilityEvidence,
            severity: 'error',
            field: 'input.inventoryEvidence.quality.freshness',
            explanation: 'P3.8.2 evidence snapshot is marked STALE.',
            blocksAssessment: false,
            sourceRefId: null,
          });
        }
        if (snap.tenantIdentitySource !== 'auth_token' || (trustedTenantId && snap.tenantId !== trustedTenantId)) {
          findings.push({
            code: StockRiskFindingCode.CrossTenantEvidence,
            severity: 'critical',
            field: 'input.inventoryEvidence.snapshot.tenantId',
            explanation: 'P3.8.2 evidence tenant does not match trusted auth_token tenant.',
            blocksAssessment: true,
            sourceRefId: null,
          });
        }
        if (productId && snap.productId !== productId) {
          findings.push({
            code: StockRiskFindingCode.ProductMismatch,
            severity: 'error',
            field: 'input.inventoryEvidence.snapshot.productId',
            explanation: `P3.8.2 evidence productId "${snap.productId}" mismatches input productId "${productId}".`,
            blocksAssessment: true,
            sourceRefId: null,
          });
        }
        if (warehouseId !== snap.warehouseId) {
          findings.push({
            code: StockRiskFindingCode.WarehouseMismatch,
            severity: 'error',
            field: 'input.inventoryEvidence.snapshot.warehouseId',
            explanation: `P3.8.2 evidence warehouseId "${String(snap.warehouseId)}" mismatches input warehouseId "${String(warehouseId)}".`,
            blocksAssessment: true,
            sourceRefId: null,
          });
        }

        const availEntry = Array.isArray(snap.entries)
          ? snap.entries.find((e) => e.category === SupportedEvidenceCategory.AvailableQuantity)
          : undefined;
        if (!availEntry || availEntry.availability !== EvidenceAvailabilityState.Present || !availEntry.value) {
          findings.push({
            code: StockRiskFindingCode.UnavailableStockQuantity,
            severity: 'warning',
            field: 'input.inventoryEvidence.entries.available_quantity',
            explanation: `Available quantity is "${availEntry?.availability ?? 'NOT_PROVIDED'}" (never treated as zero).`,
            blocksAssessment: false,
            sourceRefId: null,
          });
        } else if (
          !availEntry.source ||
          !TRUSTED_P36_AVAILABILITY_SOURCES.has(availEntry.source.sourceSystem)
        ) {
          findings.push({
            code: StockRiskFindingCode.UntrustedAvailabilityProvenance,
            severity: 'critical',
            field: 'input.inventoryEvidence.entries.available_quantity.source.sourceSystem',
            explanation: `sourceSystem "${availEntry.source?.sourceSystem ?? 'missing'}" is not an authorized P3.6 availability authority (raw ledger/batch/reservation sources rejected).`,
            blocksAssessment: true,
            sourceRefId: availEntry.source?.sourceRefId ?? null,
          });
        } else {
          if (availEntry.source.condition === EvidenceCondition.Stale) {
            availabilityIsStale = true;
            findings.push({
              code: StockRiskFindingCode.StaleAvailabilityEvidence,
              severity: 'error',
              field: 'input.inventoryEvidence.entries.available_quantity.source.condition',
              explanation: 'Available quantity source is marked STALE.',
              blocksAssessment: false,
              sourceRefId: availEntry.source.sourceRefId,
            });
          } else if (
            availEntry.source.condition === EvidenceCondition.Conflicting ||
            availEntry.source.condition === EvidenceCondition.Missing ||
            availEntry.source.condition === EvidenceCondition.Unknown
          ) {
            availabilityIsUnreliable = true;
            findings.push({
              code: StockRiskFindingCode.UnreliableAvailabilityEvidence,
              severity: 'error',
              field: 'input.inventoryEvidence.entries.available_quantity.source.condition',
              explanation: `Available quantity source condition is "${availEntry.source.condition}".`,
              blocksAssessment: false,
              sourceRefId: availEntry.source.sourceRefId,
            });
          }
          if (!qual.completeness?.isComplete) {
            availabilityIsIncomplete = true;
          }
          try {
            availableQtyScaled = parseScaledQuantityFromEvidence(availEntry.value as NormalizedEvidenceQuantity);
            availabilityBasis = 'p382_evidence_p36_sourced';
            availabilitySourceRefId = availEntry.source.sourceRefId;
            availabilitySourceSystem = availEntry.source.sourceSystem;
            availabilityObservedAt = availEntry.source.observedAt;
          } catch {
            findings.push({
              code: StockRiskFindingCode.InvalidAvailabilitySnapshot,
              severity: 'error',
              field: 'input.inventoryEvidence.entries.available_quantity.value',
              explanation: 'Invalid available_quantity payload in P3.8.2 snapshot.',
              blocksAssessment: true,
              sourceRefId: availEntry.source.sourceRefId,
            });
          }
        }
      }
    }
  } else {
    findings.push({
      code: StockRiskFindingCode.MissingAvailabilityAuthority,
      severity: 'warning',
      field: 'input.p36AvailabilitySnapshot',
      explanation: 'Neither P3.6 availability snapshot nor P3.6-sourced P3.8.2 inventory evidence was provided.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  }

  // Freshness check against explicit referenceTime (never Date.now())
  if (!refTime) {
    findings.push({
      code: StockRiskFindingCode.FreshnessUnverifiedNoReferenceTime,
      severity: 'warning',
      field: 'options.referenceTime',
      explanation: 'No explicit referenceTime supplied; availability freshness/future-date checks unverified.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  } else if (availabilityObservedAt) {
    if (availabilityObservedAt.epochMs > refTime.epochMs + allowedFutureSkewMs) {
      findings.push({
        code: StockRiskFindingCode.FutureDatedEvidence,
        severity: 'error',
        field: 'availability.observedAt',
        explanation: `Availability timestamp (${availabilityObservedAt.utc}) is future-dated relative to referenceTime (${refTime.utc}).`,
        blocksAssessment: true,
        sourceRefId: availabilitySourceRefId,
      });
    } else if (
      maxAvailabilityAgeMs !== null &&
      refTime.epochMs - availabilityObservedAt.epochMs > maxAvailabilityAgeMs
    ) {
      availabilityIsStale = true;
      findings.push({
        code: StockRiskFindingCode.StaleAvailabilityEvidence,
        severity: 'error',
        field: 'availability.observedAt',
        explanation: `Availability age (${refTime.epochMs - availabilityObservedAt.epochMs} ms) exceeds maxAvailabilityAgeMs (${maxAvailabilityAgeMs} ms).`,
        blocksAssessment: false,
        sourceRefId: availabilitySourceRefId,
      });
    }
  }

  // 6. Demand Source Selection & Isolation (P3.8.3 profile vs non-calibrated forecast)
  const rawProf = readOwnDataProp(raw, 'demandProfile').value as DemandProfile | null | undefined;
  const rawFc = readOwnDataProp(raw, 'demandForecast').value as DemandForecast | null | undefined;
  let demandBasis: StockDemandBasis = 'none';
  let dailyDemandScaled: bigint | null = null;
  let demandEvidenceId: string | null = null;
  let demandSourceRefIds: readonly string[] = [];
  let demandAlgorithmVersion: string | null = null;
  let forecastConfidenceCalibration: 'NOT_CALIBRATED' | null = null;
  let demandIsForecast = false;
  let demandIsUnreliable = false;
  let demandIsIncomplete = false;
  let demandHasNegative = false;

  const validateScopeMatch = (obj: Record<string, unknown>, label: string): boolean => {
    let ok = true;
    if (obj.schemaVersion !== DEMAND_INTELLIGENCE_SCHEMA_VERSION) {
      findings.push({
        code: StockRiskFindingCode.InvalidIdentifier,
        severity: 'error',
        field: `${label}.schemaVersion`,
        explanation: `Expected P3.8.3 schemaVersion "${DEMAND_INTELLIGENCE_SCHEMA_VERSION}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      ok = false;
    }
    if (trustedTenantId && obj.tenantId !== trustedTenantId) {
      findings.push({
        code: StockRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        field: `${label}.tenantId`,
        explanation: `${label} tenantId "${String(obj.tenantId)}" mismatches trusted tenant "${trustedTenantId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      ok = false;
    }
    if (productId && obj.productId !== productId) {
      findings.push({
        code: StockRiskFindingCode.ProductMismatch,
        severity: 'error',
        field: `${label}.productId`,
        explanation: `${label} productId "${String(obj.productId)}" mismatches input productId "${productId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      ok = false;
    }
    if (warehouseId !== obj.warehouseId) {
      findings.push({
        code: StockRiskFindingCode.WarehouseMismatch,
        severity: 'error',
        field: `${label}.warehouseId`,
        explanation: `${label} warehouseId "${String(obj.warehouseId)}" mismatches input warehouseId "${String(warehouseId)}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      ok = false;
    }
    if (baseUnitId && obj.baseUnitId !== baseUnitId) {
      findings.push({
        code: StockRiskFindingCode.UnitMismatch,
        severity: 'error',
        field: `${label}.baseUnitId`,
        explanation: `${label} baseUnitId "${String(obj.baseUnitId)}" mismatches input baseUnitId "${baseUnitId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      ok = false;
    }
    return ok;
  };

  const tryUseProfile = (): boolean => {
    if (!rawProf || !isPlainObjectSafe(rawProf)) return false;
    if (!validateScopeMatch(rawProf as unknown as Record<string, unknown>, 'input.demandProfile')) return false;
    if (rawProf.isForecast !== false) {
      findings.push({
        code: StockRiskFindingCode.ConflictingInputs,
        severity: 'critical',
        field: 'input.demandProfile.isForecast',
        explanation: 'DemandProfile must have isForecast === false.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    if (rawProf.quality?.hasUnreliableSources || rawProf.quality?.status === 'UNRELIABLE_EVIDENCE') {
      demandIsUnreliable = true;
      findings.push({
        code: StockRiskFindingCode.UnreliableDemandEvidence,
        severity: 'error',
        field: 'input.demandProfile.quality',
        explanation: 'Demand profile source provenance is unreliable; withheld from coverage calculation.',
        blocksAssessment: false,
        sourceRefId: null,
      });
      return false;
    }
    if (
      minDemandCoverageRatioBps !== null &&
      rawProf.coverage.coverageRatioBps < minDemandCoverageRatioBps
    ) {
      demandIsIncomplete = true;
      findings.push({
        code: StockRiskFindingCode.InsufficientDemandCoverage,
        severity: 'warning',
        field: 'input.demandProfile.coverage',
        explanation: `Demand coverage (${rawProf.coverage.coverageRatioBps} bps) is below policy minimum (${minDemandCoverageRatioBps} bps).`,
        blocksAssessment: false,
        sourceRefId: null,
      });
      return false;
    }
    if (!rawProf.observedDemand?.averageDailyDemand) {
      findings.push({
        code: StockRiskFindingCode.MissingEligibleDemand,
        severity: 'warning',
        field: 'input.demandProfile.observedDemand.averageDailyDemand',
        explanation: 'Demand profile has no eligible averageDailyDemand.',
        blocksAssessment: false,
        sourceRefId: null,
      });
      return false;
    }
    const parsed = parseInventoryScaledQuantity(rawProf.observedDemand.averageDailyDemand.scaledInteger, {
      allowNegative: true,
      fieldName: 'demandProfile.observedDemand.averageDailyDemand',
    });
    if (!parsed.valid) {
      findings.push({
        code: StockRiskFindingCode.MalformedInput,
        severity: 'error',
        field: 'input.demandProfile.observedDemand.averageDailyDemand',
        explanation: parsed.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    if (parsed.value < 0n) {
      demandHasNegative = true;
      findings.push({
        code: StockRiskFindingCode.NegativeDemandForbidden,
        severity: 'error',
        field: 'input.demandProfile.observedDemand.averageDailyDemand',
        explanation: 'Negative daily demand rate is forbidden.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    if (!rawProf.coverage.isCompleteHistory) demandIsIncomplete = true;
    dailyDemandScaled = parsed.value;
    demandBasis = 'verified_caller_history_profile';
    demandEvidenceId = rawProf.evidenceId;
    demandSourceRefIds = rawProf.sourceRefIds;
    demandAlgorithmVersion = rawProf.algorithmVersion;
    demandIsForecast = false;
    forecastConfidenceCalibration = null;
    if (!baseUnitId && rawProf.baseUnitId) baseUnitId = rawProf.baseUnitId;
    return true;
  };

  const tryUseForecast = (): boolean => {
    if (!rawFc || !isPlainObjectSafe(rawFc)) return false;
    if (!validateScopeMatch(rawFc as unknown as Record<string, unknown>, 'input.demandForecast')) return false;
    if (rawFc.isForecast !== true) {
      findings.push({
        code: StockRiskFindingCode.ConflictingInputs,
        severity: 'critical',
        field: 'input.demandForecast.isForecast',
        explanation: 'DemandForecast must have isForecast === true.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    if (!allowNonCalibratedForecast) {
      findings.push({
        code: StockRiskFindingCode.ForecastDisallowedByPolicy,
        severity: 'warning',
        field: 'input.demandForecast',
        explanation: 'Non-calibrated P3.8.3 baseline forecast was withheld because policy.allowNonCalibratedForecast is not true.',
        blocksAssessment: false,
        sourceRefId: null,
      });
      return false;
    }
    if (rawFc.status !== 'GENERATED' || rawFc.pointEstimates.length === 0) {
      if (rawFc.status === 'UNRELIABLE_EVIDENCE') {
        demandIsUnreliable = true;
        findings.push({
          code: StockRiskFindingCode.UnreliableDemandEvidence,
          severity: 'error',
          field: 'input.demandForecast.status',
          explanation: 'Demand forecast status is UNRELIABLE_EVIDENCE.',
          blocksAssessment: false,
          sourceRefId: null,
        });
      } else {
        findings.push({
          code: StockRiskFindingCode.InsufficientDemandCoverage,
          severity: 'warning',
          field: 'input.demandForecast.status',
          explanation: `Demand forecast status is "${rawFc.status}" with no usable point estimates.`,
          blocksAssessment: false,
          sourceRefId: null,
        });
      }
      return false;
    }
    if (
      minDemandCoverageRatioBps !== null &&
      rawFc.historicalCoverage.coverageRatioBps < minDemandCoverageRatioBps
    ) {
      demandIsIncomplete = true;
      findings.push({
        code: StockRiskFindingCode.InsufficientDemandCoverage,
        severity: 'warning',
        field: 'input.demandForecast.historicalCoverage',
        explanation: `Forecast historical coverage (${rawFc.historicalCoverage.coverageRatioBps} bps) is below policy minimum (${minDemandCoverageRatioBps} bps).`,
        blocksAssessment: false,
        sourceRefId: null,
      });
      return false;
    }
    const est = rawFc.pointEstimates[0].estimatedQuantity;
    const parsed = parseInventoryScaledQuantity(est.scaledInteger, {
      allowNegative: true,
      fieldName: 'demandForecast.pointEstimates[0].estimatedQuantity',
    });
    if (!parsed.valid) {
      findings.push({
        code: StockRiskFindingCode.MalformedInput,
        severity: 'error',
        field: 'input.demandForecast.pointEstimates[0]',
        explanation: parsed.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    if (parsed.value < 0n) {
      demandHasNegative = true;
      findings.push({
        code: StockRiskFindingCode.NegativeDemandForbidden,
        severity: 'error',
        field: 'input.demandForecast.pointEstimates[0]',
        explanation: 'Negative forecasted demand rate is forbidden.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    if (!rawFc.historicalCoverage.isCompleteHistory) demandIsIncomplete = true;
    dailyDemandScaled = parsed.value;
    demandBasis = 'non_calibrated_baseline_forecast';
    demandEvidenceId = rawFc.evidenceId;
    demandSourceRefIds = rawFc.sourceRefIds;
    demandAlgorithmVersion = rawFc.algorithmVersion;
    demandIsForecast = true;
    forecastConfidenceCalibration = rawFc.confidenceCalibration;
    if (!baseUnitId && rawFc.baseUnitId) baseUnitId = rawFc.baseUnitId;
    findings.push({
      code: StockRiskFindingCode.NonCalibratedForecastUsed,
      severity: 'warning',
      field: 'input.demandForecast',
      explanation: 'Coverage uses a non-calibrated P3.8.3 baseline forecast (NOT verified historical demand).',
      blocksAssessment: false,
      sourceRefId: null,
    });
    return true;
  };

  if (preferredDemandSource === 'forecast') {
    if (!tryUseForecast()) tryUseProfile();
  } else {
    if (!tryUseProfile()) tryUseForecast();
  }

  // Stop early on hard structural/tenant/authority/scope failures
  const hasBlocking = findings.some((f) => f.blocksAssessment);
  if (hasBlocking || !assessmentId || !trustedTenantId || !productId) {
    return failEarly('INVALID', 'INVALID');
  }

  // 7. Exact BigInt Days-of-Coverage Calculation (zero floats!)
  let coverageStatus: StockCoverageStatus;
  let estimatedDays: ScaledDaysEstimate | null = null;
  let coverageNote: string;

  if (demandHasNegative) {
    coverageStatus = 'INVALID_INPUT';
    coverageNote = 'Negative demand rate is forbidden.';
  } else if (availableQtyScaled === null) {
    coverageStatus = 'UNAVAILABLE_NO_AVAILABLE_STOCK';
    coverageNote = 'Available stock is missing, unknown, or not provided (never treated as zero).';
  } else if (availableQtyScaled === 0n) {
    coverageStatus = 'ZERO_STOCK';
    findings.push({
      code: StockRiskFindingCode.ExplicitZeroStock,
      severity: 'critical',
      field: 'availability.availableQuantity',
      explanation: 'Explicitly verified net available stock is 0.000.',
      blocksAssessment: false,
      sourceRefId: availabilitySourceRefId,
    });
    if (dailyDemandScaled !== null && dailyDemandScaled > 0n) {
      estimatedDays = toScaledDaysEstimate(0n, 0n);
      coverageNote = 'Explicit zero available stock against positive daily demand (0.000 days).';
    } else {
      coverageNote = 'Explicit zero available stock (demand rate absent or zero).';
    }
  } else if (dailyDemandScaled === null) {
    coverageStatus = 'UNAVAILABLE_NO_ELIGIBLE_DEMAND';
    coverageNote = 'No eligible daily demand rate available to compute days of coverage.';
  } else if (dailyDemandScaled === 0n) {
    coverageStatus = 'UNDEFINED_ZERO_DEMAND';
    findings.push({
      code: StockRiskFindingCode.ZeroDemandRate,
      severity: 'info',
      field: 'demand.dailyDemandRate',
      explanation: 'Daily demand rate is explicitly 0.000; days of coverage is undefined (never divided by zero).',
      blocksAssessment: false,
      sourceRefId: null,
    });
    coverageNote = 'Days of coverage is undefined when daily demand rate is zero.';
  } else {
    const scaledDays = divideBigIntRounded(
      availableQtyScaled * QUANTITY_SCALE_BIGINT,
      dailyDemandScaled,
      roundingMode,
    );
    const floorDays = availableQtyScaled / dailyDemandScaled;
    const est = toScaledDaysEstimate(scaledDays, floorDays);
    if (!est) {
      findings.push({
        code: StockRiskFindingCode.ArithmeticOverflow,
        severity: 'critical',
        field: 'coverage.estimatedDaysOfCoverage',
        explanation: 'Estimated days of coverage exceeds MAX_INVENTORY_SCALED_QUANTITY.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly('INVALID', 'INVALID');
    }
    coverageStatus = 'ESTIMATED';
    estimatedDays = est;
    coverageNote = `Estimated ${est.decimalString} days using exact BigInt arithmetic (${roundingMode}); not a guaranteed stockout date.`;
  }

  // 8. Separate Data Quality Status & Evidence Confidence from Risk Severity
  const dataQualityStatus: StockDataQualityStatus =
    availabilityIsUnreliable || demandIsUnreliable
      ? 'UNRELIABLE_EVIDENCE'
      : availabilityIsStale
        ? 'STALE'
        : availableQtyScaled === null || dailyDemandScaled === null || availabilityIsIncomplete || demandIsIncomplete
          ? 'INSUFFICIENT_DATA'
          : !refTime || demandIsForecast
            ? 'QUALIFIED'
            : 'VALID';

  const evidenceConfidence: StockEvidenceConfidence =
    dataQualityStatus === 'UNRELIABLE_EVIDENCE' || dataQualityStatus === 'STALE'
      ? 'LOW'
      : !refTime
        ? 'UNVERIFIED'
        : demandIsForecast || availabilityIsIncomplete || demandIsIncomplete || availableQtyScaled === null || dailyDemandScaled === null
          ? 'MODERATE'
          : 'HIGH';

  // 9. Policy-Gated Stock Health & Stockout Risk Classification
  let healthStatus: StockHealthStatus;
  let riskLevel: StockoutRiskLevel;
  let riskBasis: StockoutRiskAssessment['riskBasis'];
  let rationale: string;

  if (availabilityIsUnreliable || demandIsUnreliable) {
    healthStatus = 'UNRELIABLE_EVIDENCE';
    riskLevel = 'INDETERMINATE';
    riskBasis = 'indeterminate';
    rationale = 'Underlying availability or demand evidence is unreliable; risk classification withheld.';
  } else if (availableQtyScaled === null) {
    healthStatus = 'INSUFFICIENT_DATA';
    riskLevel = 'INDETERMINATE';
    riskBasis = 'indeterminate';
    rationale = 'Available stock could not be verified from P3.6 authority; never assumed healthy or zero.';
  } else if (availableQtyScaled === 0n) {
    healthStatus = 'OUT_OF_STOCK';
    riskLevel = 'CRITICAL';
    riskBasis = 'factual_zero_stock';
    rationale =
      policyStatus === 'CONFIGURED'
        ? 'Verified net available stock is explicitly zero (factual out-of-stock).'
        : 'Verified net available stock is explicitly zero (factual out-of-stock; policy thresholds unconfigured).';
  } else if (estimatedDays === null || coverageStatus !== 'ESTIMATED') {
    healthStatus = 'INSUFFICIENT_DATA';
    riskLevel = 'INDETERMINATE';
    riskBasis = 'indeterminate';
    rationale = coverageNote;
  } else if (policyStatus !== 'CONFIGURED' || criticalDays === null || lowDays === null || watchDays === null) {
    healthStatus = 'UNCONFIGURED_POLICY';
    riskLevel = 'UNCONFIGURED_POLICY';
    riskBasis = 'unconfigured_policy';
    rationale = 'Coverage estimated factually, but no configured policy thresholds exist (never invented).';
  } else {
    const covVal = BigInt(estimatedDays.scaledInteger);
    if (covVal <= criticalDays) {
      healthStatus = 'CRITICAL_LOW';
      riskLevel = 'HIGH';
      riskBasis = 'threshold_critical';
      rationale = `Estimated coverage (${estimatedDays.decimalString} days) is <= criticalDaysThreshold (${scaledQuantityToString(criticalDays as ScaledQuantity)} days).`;
      findings.push({
        code: StockRiskFindingCode.CoverageBelowCritical,
        severity: 'error',
        field: 'coverage.estimatedDaysOfCoverage',
        explanation: rationale,
        blocksAssessment: false,
        sourceRefId: availabilitySourceRefId,
      });
    } else if (covVal <= lowDays) {
      healthStatus = 'LOW';
      riskLevel = 'MEDIUM';
      riskBasis = 'threshold_low';
      rationale = `Estimated coverage (${estimatedDays.decimalString} days) is <= lowDaysThreshold (${scaledQuantityToString(lowDays as ScaledQuantity)} days).`;
      findings.push({
        code: StockRiskFindingCode.CoverageBelowLow,
        severity: 'warning',
        field: 'coverage.estimatedDaysOfCoverage',
        explanation: rationale,
        blocksAssessment: false,
        sourceRefId: availabilitySourceRefId,
      });
    } else if (covVal <= watchDays) {
      healthStatus = 'WATCH';
      riskLevel = 'LOW';
      riskBasis = 'threshold_watch';
      rationale = `Estimated coverage (${estimatedDays.decimalString} days) is <= watchDaysThreshold (${scaledQuantityToString(watchDays as ScaledQuantity)} days).`;
      findings.push({
        code: StockRiskFindingCode.CoverageBelowWatch,
        severity: 'info',
        field: 'coverage.estimatedDaysOfCoverage',
        explanation: rationale,
        blocksAssessment: false,
        sourceRefId: availabilitySourceRefId,
      });
    } else {
      healthStatus = 'HEALTHY';
      riskLevel = 'MINIMAL';
      riskBasis = 'above_watch_threshold';
      rationale = `Estimated coverage (${estimatedDays.decimalString} days) exceeds watchDaysThreshold (${scaledQuantityToString(watchDays as ScaledQuantity)} days).`;
    }
  }

  const limitations: string[] = [
    'Read-only advisory assessment; never authorizes replenishment, transfer, or ledger mutation.',
    'Days of coverage is an estimate derived from constant average/baseline demand, NOT a guaranteed stockout date.',
    'Availability is consumed strictly from P3.6 authority or P3.6-sourced P3.8.2 evidence (never recomputed from raw ledger/batch/reservations).',
    'Excludes expiry risk (P3.8.5), dead/excess stock (P3.8.6), and financial valuation.',
  ];
  if (demandIsForecast) {
    limitations.push('Demand rate comes from a non-calibrated P3.8.3 baseline forecast (confidenceCalibration = "NOT_CALIBRATED").');
  }
  if (policyStatus !== 'CONFIGURED') {
    limitations.push('Policy coverage thresholds are unconfigured; no magic default thresholds were invented.');
  }
  if (!refTime) {
    limitations.push('Freshness/future-date validation was unverified because options.referenceTime was omitted.');
  }

  const { findings: sortedFindings, truncatedCount } = sortAndCapFindings(findings);
  const severityCounts = buildSeverityCounts(findings);

  const coverage: StockCoverageAssessment = {
    schemaVersion: STOCK_HEALTH_RISK_SCHEMA_VERSION,
    status: coverageStatus,
    availabilityBasis,
    availableQuantity: availableQtyScaled !== null ? toNormalizedQty(availableQtyScaled) : null,
    demandBasis,
    dailyDemandRate: dailyDemandScaled !== null ? toNormalizedQty(dailyDemandScaled) : null,
    isDemandForecast: demandIsForecast,
    isDemandCalibrated: false,
    estimatedDaysOfCoverage: estimatedDays,
    roundingMode,
    stockoutTimingPrecision: 'ESTIMATED_DAYS_ONLY_NOT_GUARANTEED',
    note: coverageNote,
  };

  const stockoutRisk: StockoutRiskAssessment = {
    schemaVersion: STOCK_HEALTH_RISK_SCHEMA_VERSION,
    riskLevel,
    riskBasis,
    evidenceConfidence,
    dataQualityStatus,
    policyStatus,
    isEstimateOnly: true,
    isGuaranteedStockoutDate: false,
    rationale,
  };

  const assessment: StockHealthAssessment = deepFreeze({
    schemaVersion: STOCK_HEALTH_RISK_SCHEMA_VERSION,
    algorithmVersion: STOCK_HEALTH_RISK_ALGORITHM_VERSION,
    assessmentId,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    productId,
    warehouseId,
    baseUnitId,
    healthStatus,
    dataQualityStatus,
    evidenceConfidence,
    policyStatus,
    appliedPolicyRef,
    coverage,
    stockoutRisk,
    sourceProvenance: {
      availabilitySourceRefId,
      availabilitySourceSystem,
      availabilityObservedAtUtc: availabilityObservedAt?.utc ?? null,
      demandEvidenceId,
      demandSourceRefIds: [...demandSourceRefIds].sort(),
      demandAlgorithmVersion,
      forecastConfidenceCalibration,
    },
    severityCounts,
    findings: sortedFindings,
    truncatedFindingCount: truncatedCount,
    limitations,
    nonClaims: STOCK_HEALTH_NON_CLAIMS,
  });

  return deepFreeze({
    ok: true,
    assessment,
    dataQualityStatus,
    evidenceConfidence,
    findings: sortedFindings,
    truncatedFindingCount: truncatedCount,
  });
}

/** Produce a strictly JSON-safe object (zero raw BigInt values). */
export function serializeStockHealthAssessmentForJson(
  assessment: StockHealthAssessment,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(assessment)) as Record<string, unknown>;
}
