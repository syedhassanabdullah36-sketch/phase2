/**
 * P3.8.3 — Pure, Deterministic Demand Intelligence & Forecasting Foundation.
 *
 * Strictly pure, deterministic, isomorphic (browser & Node.js safe),
 * non-mutating, DB-agnostic, and free of monetary/cost calculations.
 *
 * AUTHORITIES REUSED:
 * - `QUANTITY_SCALE`, `QUANTITY_SCALE_BIGINT`, `AiAuthorityLevel` (`src/shared/constants.ts`)
 * - `ScaledQuantity`, `scaledQuantityToString`, `serializeScaledQuantity` (`src/shared/quantity.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity`, `InventoryErrorCode` (`src/shared/inventory.ts`)
 * - `validateBatchIdentifierStrict`, `validateIsoDateOnly`, `compareIsoDateOnly`, `diffIsoDateDays` (`src/shared/batchInventory.ts`)
 * - `EvidenceCondition` (`src/shared/planningContracts.ts`)
 * - P3.8.2 evidence primitives (`src/shared/inventoryEvidenceContracts.ts`)
 * - `TenantContext`, `TenantId` (`src/shared/security.ts`)
 * - `WarehouseAccessGrant` (`src/shared/securityTenantIsolationContracts.ts`)
 * - `ProductId` (`src/shared/catalogue.ts`), `UnitId` (`src/shared/catalogueTaxonomy.ts`), `WarehouseId` (`src/shared/warehouse.ts`)
 *
 * HARD BOUNDARIES:
 * - Accepts ONLY explicitly supplied historical demand observations.
 * - Never queries or invents live sales/PO/invoice data.
 * - Never treats inventory movements as sales demand without verified authority.
 * - Never treats missing observation days as zero demand.
 * - Never fabricates supplier lead times, seasonality, business calendars, or confidence percentages.
 * - Zero `Date.now()`, zero `Math.random()`, zero DB/network/filesystem/env access, zero mutation.
 */

import {
  compareIsoDateOnly,
  diffIsoDateDays,
  validateBatchIdentifierStrict,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
  QUANTITY_SCALE_BIGINT,
} from './constants.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
} from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  MAX_DATA_QUALITY_FINDINGS,
  MAX_EVIDENCE_COLLECTION_SIZE,
  MAX_EVIDENCE_NESTING_DEPTH,
  MAX_EVIDENCE_TOTAL_NODES,
  normalizeEvidenceQuantity,
  parseScaledQuantityFromEvidence,
  parseStrictIsoTimestamp,
  validateObservationWindow,
  type EvidenceSourceProvenance,
  type InventoryDataQualitySeverity,
  type NormalizedEvidenceQuantity,
  type NormalizedTimestamp,
  type ObservationWindow,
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

export const DEMAND_INTELLIGENCE_SCHEMA_VERSION = 'p3.8.3.v1' as const;
export const DEMAND_PROFILE_ALGORITHM_VERSION = 'demand-profile-v1' as const;
export const DEMAND_FORECAST_ALGORITHM_VERSIONS = Object.freeze({
  SIMPLE_MOVING_AVERAGE: 'sma-v1' as const,
  WEIGHTED_MOVING_AVERAGE: 'wma-v1' as const,
  EXPONENTIAL_SMOOTHING: 'ses-v1' as const,
});

export const MAX_DEMAND_OBSERVATIONS = 730 as const;
export const MAX_DEMAND_WINDOW_DAYS = 730 as const;
export const MAX_FORECAST_HORIZON_DAYS = 90 as const;
export const BASIS_POINTS_SCALE = 10_000n;
const MS_PER_DAY = 86_400_000;

export enum DemandPeriodStatus {
  Observed = 'OBSERVED',
  ZeroDemand = 'ZERO_DEMAND',
  Missing = 'MISSING',
  Excluded = 'EXCLUDED',
}

export enum DemandClassification {
  Stable = 'STABLE',
  Increasing = 'INCREASING',
  Decreasing = 'DECREASING',
  Volatile = 'VOLATILE',
  InsufficientData = 'INSUFFICIENT_DATA',
  UnreliableEvidence = 'UNRELIABLE_EVIDENCE',
}

export enum DemandRoundingMode {
  HalfUp = 'HALF_UP',
  Floor = 'FLOOR',
  Ceil = 'CEIL',
  Trunc = 'TRUNC',
}

export enum DemandForecastMethod {
  SimpleMovingAverage = 'SIMPLE_MOVING_AVERAGE',
  WeightedMovingAverage = 'WEIGHTED_MOVING_AVERAGE',
  ExponentialSmoothing = 'EXPONENTIAL_SMOOTHING',
}

export type ExponentialSmoothingInit = 'FIRST_OBSERVATION' | 'MEAN_OF_FIRST_WINDOW';

export type DemandQualityStatus =
  | 'VALID'
  | 'QUALIFIED'
  | 'INSUFFICIENT_DATA'
  | 'UNRELIABLE_EVIDENCE'
  | 'INVALID';

export type ForecastQualityQualification =
  | 'QUALIFIED_BASELINE'
  | 'LOW_COVERAGE_BASELINE'
  | 'INSUFFICIENT_DATA'
  | 'UNRELIABLE_EVIDENCE';

export type DemandConfidenceCalibration = 'NOT_CALIBRATED';

export enum DemandFindingCode {
  MalformedInput = 'DMD_MALFORMED_INPUT',
  UnsafeObjectStructure = 'DMD_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'DMD_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'DMD_STRUCTURE_LIMIT_EXCEEDED',
  InvalidSchemaVersion = 'DMD_INVALID_SCHEMA_VERSION',
  InvalidIdentifier = 'DMD_INVALID_IDENTIFIER',
  InvalidSemanticType = 'DMD_INVALID_SEMANTIC_TYPE',
  UntrustedTenantContext = 'DMD_UNTRUSTED_TENANT_CONTEXT',
  UnverifiableTenantIdentity = 'DMD_UNVERIFIABLE_TENANT_IDENTITY',
  CrossTenantEvidence = 'DMD_CROSS_TENANT_EVIDENCE',
  ProductMismatch = 'DMD_PRODUCT_MISMATCH',
  WarehouseMismatch = 'DMD_WAREHOUSE_MISMATCH',
  UnverifiableWarehouseReference = 'DMD_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'DMD_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  UnverifiableProductReference = 'DMD_UNVERIFIABLE_PRODUCT_REFERENCE',
  UnitMismatch = 'DMD_UNIT_MISMATCH',
  TimezoneMismatch = 'DMD_TIMEZONE_MISMATCH',
  InvalidObservationWindow = 'DMD_INVALID_OBSERVATION_WINDOW',
  PeriodOutOfWindow = 'DMD_PERIOD_OUT_OF_WINDOW',
  DuplicatePeriod = 'DMD_DUPLICATE_PERIOD',
  OverlappingPeriod = 'DMD_OVERLAPPING_PERIOD',
  InvalidPeriodStatus = 'DMD_INVALID_PERIOD_STATUS',
  InvalidQuantity = 'DMD_INVALID_QUANTITY',
  NegativeQuantityForbidden = 'DMD_NEGATIVE_QUANTITY_FORBIDDEN',
  QuantityOverflow = 'DMD_QUANTITY_OVERFLOW',
  InvalidQuantityScale = 'DMD_INVALID_QUANTITY_SCALE',
  ZeroStatusQuantityMismatch = 'DMD_ZERO_STATUS_QUANTITY_MISMATCH',
  ValueProvidedForUnavailable = 'DMD_VALUE_PROVIDED_FOR_UNAVAILABLE',
  InvalidTimestamp = 'DMD_INVALID_TIMESTAMP',
  FutureDatedEvidence = 'DMD_FUTURE_DATED_EVIDENCE',
  MissingSourceProvenance = 'DMD_MISSING_SOURCE_PROVENANCE',
  UnreliableSourceCondition = 'DMD_UNRELIABLE_SOURCE_CONDITION',
  ConflictingSourceProvenance = 'DMD_CONFLICTING_SOURCE_PROVENANCE',
  MissingCoverageGap = 'DMD_MISSING_COVERAGE_GAP',
  InsufficientHistory = 'DMD_INSUFFICIENT_HISTORY',
  InvalidForecastPolicy = 'DMD_INVALID_FORECAST_POLICY',
  InvalidClassificationThresholds = 'DMD_INVALID_CLASSIFICATION_THRESHOLDS',
  FreshnessUnverifiedNoReferenceTime = 'DMD_FRESHNESS_UNVERIFIED_NO_REF_TIME',
  ArithmeticOverflow = 'DMD_ARITHMETIC_OVERFLOW',
  NonDailyPeriodInForecast = 'DMD_NON_DAILY_PERIOD_IN_FORECAST',
}

export interface DemandFinding {
  readonly code: DemandFindingCode;
  readonly severity: InventoryDataQualitySeverity;
  readonly field: string;
  readonly explanation: string;
  readonly blocksCalculation: boolean;
  readonly sourceRefId: string | null;
}

export interface DemandNonClaims {
  readonly isInventoryAuthority: false;
  readonly isLiveSalesData: false;
  readonly isStatisticallyValidatedPrediction: false;
  readonly isSeasonalityAssessed: false;
  readonly isFinancialValuation: false;
  readonly isReplenishmentRecommendation: false;
  readonly isPersisted: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const DEMAND_NON_CLAIMS: DemandNonClaims = Object.freeze({
  isInventoryAuthority: false,
  isLiveSalesData: false,
  isStatisticallyValidatedPrediction: false,
  isSeasonalityAssessed: false,
  isFinancialValuation: false,
  isReplenishmentRecommendation: false,
  isPersisted: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Core Public Contracts
// ---------------------------------------------------------------------------

export interface DemandObservationRecord {
  readonly observationId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId;
  readonly period: ObservationWindow;
  readonly dayCount: number;
  readonly semanticType: 'caller_supplied_historical_demand';
  readonly status: DemandPeriodStatus;
  readonly quantity: NormalizedEvidenceQuantity | null;
  readonly source: EvidenceSourceProvenance | null;
  readonly exclusionReason: string | null;
}

export interface DemandEvidence {
  readonly schemaVersion: typeof DEMAND_INTELLIGENCE_SCHEMA_VERSION;
  readonly p382EvidenceSchemaVersion: typeof INVENTORY_EVIDENCE_SCHEMA_VERSION;
  readonly evidenceId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId;
  readonly observationWindow: ObservationWindow;
  readonly generatedAt: NormalizedTimestamp;
  readonly observations: readonly DemandObservationRecord[];
  readonly sourceProvenanceIndex: Readonly<Record<string, EvidenceSourceProvenance>>;
  readonly nonClaims: DemandNonClaims;
}

export interface DemandQualityAssessment {
  readonly schemaVersion: typeof DEMAND_INTELLIGENCE_SCHEMA_VERSION;
  readonly evidenceId: string | null;
  readonly status: DemandQualityStatus;
  readonly severityCounts: Readonly<Record<InventoryDataQualitySeverity, number>>;
  readonly windowTotalDays: number;
  readonly observedDays: number;
  readonly explicitZeroDemandDays: number;
  readonly eligibleObservationDays: number;
  readonly missingPeriodCount: number;
  readonly missingDays: number;
  readonly excludedPeriodCount: number;
  readonly excludedDays: number;
  readonly coverageRatioBps: number;
  readonly isCompleteHistory: boolean;
  readonly hasUnreliableSources: boolean;
  readonly isFreshnessVerified: boolean;
  readonly findings: readonly DemandFinding[];
  readonly truncatedFindingCount: number;
  readonly isUsableForProfile: boolean;
  readonly isUsableForForecast: boolean;
  readonly nonClaims: DemandNonClaims;
}

export interface DemandDateRange {
  readonly startDate: string;
  readonly endDate: string;
  readonly dayCount: number;
}

export interface DemandDailyPoint {
  readonly date: string;
  readonly status: DemandPeriodStatus;
  readonly quantity: NormalizedEvidenceQuantity | null;
  readonly sourceRefId: string | null;
}

export interface DemandWeeklyBucket {
  readonly weekIndex: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly bucketDayCount: number;
  readonly observedDays: number;
  readonly explicitZeroDemandDays: number;
  readonly missingDays: number;
  readonly excludedDays: number;
  readonly totalObservedDemand: NormalizedEvidenceQuantity;
  readonly isCompleteWeek: boolean;
}

export interface DemandVariabilitySummary {
  readonly varianceMethod: 'sample' | 'population';
  readonly standardDeviation: NormalizedEvidenceQuantity | null;
  readonly coefficientOfVariationBps: number | null;
  readonly minDailyDemand: NormalizedEvidenceQuantity | null;
  readonly maxDailyDemand: NormalizedEvidenceQuantity | null;
}

export interface DemandClassificationThresholds {
  /** Minimum eligible observation days required before classifying trend/volatility (default: 6). */
  readonly minClassificationDays: number;
  /** Minimum coverage ratio in basis points (0..10000) required for reliable classification (default: 5000 = 50%). */
  readonly minCoverageRatioBps: number;
  /** CV threshold in basis points above which demand is classified VOLATILE (default: 5000 = 0.50). */
  readonly volatileCvThresholdBps: number;
  /** Split-half mean percentage change threshold in basis points for INCREASING/DECREASING (default: 1500 = 15%). */
  readonly trendChangeThresholdBps: number;
}

export const DEFAULT_DEMAND_CLASSIFICATION_THRESHOLDS: DemandClassificationThresholds = Object.freeze({
  minClassificationDays: 6,
  minCoverageRatioBps: 5_000,
  volatileCvThresholdBps: 5_000,
  trendChangeThresholdBps: 1_500,
});

export interface DemandProfile {
  readonly schemaVersion: typeof DEMAND_INTELLIGENCE_SCHEMA_VERSION;
  readonly algorithmVersion: typeof DEMAND_PROFILE_ALGORITHM_VERSION;
  readonly evidenceId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId;
  readonly observationWindow: ObservationWindow;
  readonly roundingMode: DemandRoundingMode;
  /** Hard boundary: DemandProfile is strictly descriptive and never a forecast. */
  readonly isForecast: false;
  readonly observedDemand: {
    readonly totalObservedDemand: NormalizedEvidenceQuantity;
    readonly eligibleObservationDays: number;
    readonly positiveDemandDays: number;
    readonly explicitZeroDemandDays: number;
    readonly averageDailyDemand: NormalizedEvidenceQuantity | null;
    readonly dailyPoints: readonly DemandDailyPoint[];
    readonly weeklyBuckets: readonly DemandWeeklyBucket[];
  };
  /** Explicitly isolated placeholder confirming no estimates are mixed into observed demand. */
  readonly estimatedDemand: null;
  readonly missingPeriods: {
    readonly periodCount: number;
    readonly dayCount: number;
    readonly ranges: readonly DemandDateRange[];
  };
  readonly excludedPeriods: {
    readonly periodCount: number;
    readonly dayCount: number;
    readonly entries: readonly {
      readonly observationId: string;
      readonly startDate: string;
      readonly endDate: string;
      readonly dayCount: number;
      readonly exclusionReason: string | null;
    }[];
  };
  readonly variability: DemandVariabilitySummary;
  readonly trend: {
    readonly firstHalfMean: NormalizedEvidenceQuantity | null;
    readonly secondHalfMean: NormalizedEvidenceQuantity | null;
    readonly changeBps: number | null;
    readonly method: 'split_half_mean_delta';
  };
  readonly coverage: {
    readonly windowTotalDays: number;
    readonly eligibleDays: number;
    readonly missingDays: number;
    readonly excludedDays: number;
    readonly coverageRatioBps: number;
    readonly isCompleteHistory: boolean;
  };
  readonly classification: DemandClassification;
  readonly classificationReason: string;
  readonly appliedThresholds: DemandClassificationThresholds;
  readonly seasonalityStatus: 'NOT_ASSESSED_INSUFFICIENT_HISTORY';
  readonly quality: DemandQualityAssessment;
  readonly sourceRefIds: readonly string[];
  readonly limitations: readonly string[];
  readonly nonClaims: DemandNonClaims;
}

export type DemandForecastPolicy =
  | {
      readonly method: DemandForecastMethod.SimpleMovingAverage;
      readonly horizonDays: number;
      readonly windowSize: number;
      readonly minObservations?: number;
      readonly minCoverageRatioBps?: number;
      readonly roundingMode?: DemandRoundingMode;
    }
  | {
      readonly method: DemandForecastMethod.WeightedMovingAverage;
      readonly horizonDays: number;
      readonly windowSize: number;
      /** Explicit positive integer weights ordered oldest -> newest (length must equal windowSize). */
      readonly weights: readonly number[];
      readonly minObservations?: number;
      readonly minCoverageRatioBps?: number;
      readonly roundingMode?: DemandRoundingMode;
    }
  | {
      readonly method: DemandForecastMethod.ExponentialSmoothing;
      readonly horizonDays: number;
      /** Explicit smoothing factor in basis points (1..9999, representing alpha = alphaBps / 10000). */
      readonly alphaBps: number;
      readonly initialization: ExponentialSmoothingInit;
      readonly initWindowSize?: number;
      readonly minObservations?: number;
      readonly minCoverageRatioBps?: number;
      readonly roundingMode?: DemandRoundingMode;
    };

export interface DemandForecastPoint {
  readonly dayOffset: number;
  readonly targetDate: string;
  readonly estimatedQuantity: NormalizedEvidenceQuantity;
}

export interface DemandForecast {
  readonly schemaVersion: typeof DEMAND_INTELLIGENCE_SCHEMA_VERSION;
  readonly method: DemandForecastMethod;
  readonly algorithmVersion:
    | typeof DEMAND_FORECAST_ALGORITHM_VERSIONS.SIMPLE_MOVING_AVERAGE
    | typeof DEMAND_FORECAST_ALGORITHM_VERSIONS.WEIGHTED_MOVING_AVERAGE
    | typeof DEMAND_FORECAST_ALGORITHM_VERSIONS.EXPONENTIAL_SMOOTHING;
  readonly evidenceId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId;
  readonly observationWindow: ObservationWindow;
  readonly roundingMode: DemandRoundingMode;
  /** Hard boundary: DemandForecast is strictly isolated from P3.7.4-A DemandObservationInput. */
  readonly isForecast: true;
  readonly isStatisticallyValidated: false;
  readonly backtestStatus: 'NOT_BACKTESTED';
  readonly confidenceCalibration: DemandConfidenceCalibration;
  readonly horizonDays: number;
  readonly status: 'GENERATED' | 'INSUFFICIENT_DATA' | 'UNRELIABLE_EVIDENCE';
  readonly qualityQualification: ForecastQualityQualification;
  readonly historicalCoverage: {
    readonly windowTotalDays: number;
    readonly eligibleObservationDays: number;
    readonly missingDays: number;
    readonly excludedDays: number;
    readonly coverageRatioBps: number;
    readonly isCompleteHistory: boolean;
  };
  readonly appliedParameters: Readonly<Record<string, string | number | readonly number[]>>;
  readonly pointEstimates: readonly DemandForecastPoint[];
  readonly totalHorizonEstimate: NormalizedEvidenceQuantity | null;
  readonly sourceRefIds: readonly string[];
  readonly quality: DemandQualityAssessment;
  readonly uncertaintyNote: string;
  readonly limitations: readonly string[];
  readonly nonClaims: DemandNonClaims;
}

export interface DemandValidationOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly verifiedProductIds?: readonly string[];
  /** Explicit ISO-8601 reference time for freshness/future checks (never Date.now()). */
  readonly referenceTime?: string | null;
  readonly allowedFutureSkewMs?: number;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

export interface DemandEvidenceValidationResult {
  readonly ok: boolean;
  readonly evidence: DemandEvidence | null;
  readonly quality: DemandQualityAssessment;
}

export interface DemandProfileOptions {
  readonly roundingMode?: DemandRoundingMode;
  readonly varianceMethod?: 'sample' | 'population';
  readonly thresholds?: Partial<DemandClassificationThresholds>;
}

export interface DemandProfileResult {
  readonly ok: boolean;
  readonly profile: DemandProfile | null;
  readonly quality: DemandQualityAssessment;
}

export interface DemandForecastResult {
  readonly ok: boolean;
  readonly forecast: DemandForecast | null;
  readonly quality: DemandQualityAssessment;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Exact BigInt Math, Zero Floats, Zero Date.now())
// ---------------------------------------------------------------------------

const VALID_PERIOD_STATUSES: ReadonlySet<string> = new Set(Object.values(DemandPeriodStatus));
const VALID_EVIDENCE_CONDITIONS: ReadonlySet<string> = new Set(Object.values(EvidenceCondition));
const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set(Object.values(DemandRoundingMode));
const VALID_FORECAST_METHODS: ReadonlySet<string> = new Set(Object.values(DemandForecastMethod));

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

function addIsoDays(isoDate: string, daysToAdd: number): string {
  const [y, m, d] = isoDate.split('-').map((p) => Number.parseInt(p, 10));
  const ms = Date.UTC(y, m - 1, d) + daysToAdd * MS_PER_DAY;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Deterministic exact BigInt integer division with explicit rounding mode.
 * Zero floating-point arithmetic.
 */
export function divideBigIntRounded(
  numerator: bigint,
  denominator: bigint,
  mode: DemandRoundingMode,
): bigint {
  if (denominator <= 0n) {
    throw new RangeError('Denominator must be strictly positive.');
  }
  const q = numerator / denominator;
  const r = numerator % denominator;
  if (r === 0n) return q;

  const absR = r < 0n ? -r : r;
  const isNegative = numerator < 0n;

  switch (mode) {
    case DemandRoundingMode.Trunc:
      return q;
    case DemandRoundingMode.Floor:
      return isNegative ? q - 1n : q;
    case DemandRoundingMode.Ceil:
      return isNegative ? q : q + 1n;
    case DemandRoundingMode.HalfUp: {
      const doubled = absR * 2n;
      if (doubled >= denominator) {
        return isNegative ? q - 1n : q + 1n;
      }
      return q;
    }
  }
}

/** Exact integer floor square root of a non-negative BigInt via Newton's method. */
function isqrtBigInt(n: bigint): bigint {
  if (n < 0n) throw new RangeError('Cannot compute sqrt of negative BigInt.');
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

/**
 * Compute rounded `sqrt(numerator / denominator)` strictly in BigInt.
 * `HALF_UP` checks `(2r + 1)^2 * denominator <= 4 * numerator`.
 */
function sqrtRationalRounded(
  numerator: bigint,
  denominator: bigint,
  mode: DemandRoundingMode,
): bigint {
  if (numerator === 0n) return 0n;
  if (numerator < 0n || denominator <= 0n) {
    throw new RangeError('Invalid rational input for integer square root.');
  }
  const floorVal = isqrtBigInt(numerator / denominator);
  if (floorVal * floorVal * denominator === numerator) {
    return floorVal;
  }
  switch (mode) {
    case DemandRoundingMode.Floor:
    case DemandRoundingMode.Trunc:
      return floorVal;
    case DemandRoundingMode.Ceil:
      return floorVal + 1n;
    case DemandRoundingMode.HalfUp: {
      const twoRPlus1 = 2n * floorVal + 1n;
      return twoRPlus1 * twoRPlus1 * denominator <= 4n * numerator ? floorVal + 1n : floorVal;
    }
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

function scanObjectSafety(
  value: unknown,
  path: string,
  depth: number,
  state: { nodes: number; readonly maxDepth: number; readonly maxCollection: number; readonly maxNodes: number },
  findings: DemandFinding[],
  seen = new WeakSet<object>(),
): void {
  if (value === null || typeof value !== 'object') return;
  const obj = value as object;
  if (seen.has(obj)) {
    findings.push({
      code: DemandFindingCode.UnsafeObjectStructure,
      severity: 'critical',
      field: path,
      explanation: 'Cyclic object reference detected in input payload.',
      blocksCalculation: true,
      sourceRefId: null,
    });
    return;
  }
  if (depth > state.maxDepth) {
    findings.push({
      code: DemandFindingCode.StructureLimitExceeded,
      severity: 'critical',
      field: path,
      explanation: `Nesting depth exceeded maximum limit of ${state.maxDepth}.`,
      blocksCalculation: true,
      sourceRefId: null,
    });
    return;
  }
  state.nodes++;
  if (state.nodes > state.maxNodes) {
    findings.push({
      code: DemandFindingCode.StructureLimitExceeded,
      severity: 'critical',
      field: path,
      explanation: `Total node count exceeded maximum limit of ${state.maxNodes}.`,
      blocksCalculation: true,
      sourceRefId: null,
    });
    return;
  }
  seen.add(obj);

  if (Array.isArray(obj)) {
    if (obj.length > state.maxCollection) {
      findings.push({
        code: DemandFindingCode.StructureLimitExceeded,
        severity: 'critical',
        field: path,
        explanation: `Array length ${obj.length} exceeded maximum limit of ${state.maxCollection}.`,
        blocksCalculation: true,
        sourceRefId: null,
      });
      return;
    }
    for (let i = 0; i < obj.length; i++) {
      const desc = Object.getOwnPropertyDescriptor(obj, String(i));
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        findings.push({
          code: DemandFindingCode.UnsafeObjectStructure,
          severity: 'critical',
          field: `${path}[${i}]`,
          explanation: 'Accessor property (getter/setter) is forbidden on untrusted input.',
          blocksCalculation: true,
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
      code: DemandFindingCode.UnsafeObjectStructure,
      severity: 'critical',
      field: path,
      explanation: 'Only plain JSON-like objects are accepted (class instances, Dates, Maps, Sets rejected).',
      blocksCalculation: true,
      sourceRefId: null,
    });
    return;
  }

  const keys = Object.getOwnPropertyNames(obj);
  if (keys.length > state.maxCollection) {
    findings.push({
      code: DemandFindingCode.StructureLimitExceeded,
      severity: 'critical',
      field: path,
      explanation: `Object key count ${keys.length} exceeded maximum limit of ${state.maxCollection}.`,
      blocksCalculation: true,
      sourceRefId: null,
    });
    return;
  }
  for (const key of keys) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      findings.push({
        code: DemandFindingCode.PrototypePollutionKey,
        severity: 'critical',
        field: `${path}.${key}`,
        explanation: `Forbidden prototype-pollution key "${key}" rejected.`,
        blocksCalculation: true,
        sourceRefId: null,
      });
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc) continue;
    if (typeof desc.get === 'function' || typeof desc.set === 'function') {
      findings.push({
        code: DemandFindingCode.UnsafeObjectStructure,
        severity: 'critical',
        field: `${path}.${key}`,
        explanation: 'Accessor property (getter/setter) is forbidden on untrusted input.',
        blocksCalculation: true,
        sourceRefId: null,
      });
      continue;
    }
    scanObjectSafety(desc.value, `${path}.${key}`, depth + 1, state, findings, seen);
  }
}

const SEVERITY_RANK: Readonly<Record<InventoryDataQualitySeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

function sortAndCapFindings(
  rawFindings: readonly DemandFinding[],
): { readonly findings: readonly DemandFinding[]; readonly truncatedCount: number } {
  const dedup = new Map<string, DemandFinding>();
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

function buildDemandQuality(params: {
  readonly evidenceId: string | null;
  readonly rawFindings: readonly DemandFinding[];
  readonly windowTotalDays: number;
  readonly observedDays: number;
  readonly explicitZeroDemandDays: number;
  readonly missingPeriodCount: number;
  readonly missingDays: number;
  readonly excludedPeriodCount: number;
  readonly excludedDays: number;
  readonly hasUnreliableSources: boolean;
  readonly isFreshnessVerified: boolean;
}): DemandQualityAssessment {
  const { findings, truncatedCount } = sortAndCapFindings(params.rawFindings);
  const severityCounts = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const f of params.rawFindings) {
    severityCounts[f.severity]++;
  }
  const eligibleObservationDays = params.observedDays + params.explicitZeroDemandDays;
  const coverageRatioBps =
    params.windowTotalDays > 0
      ? Number(
          divideBigIntRounded(
            BigInt(eligibleObservationDays) * BASIS_POINTS_SCALE,
            BigInt(params.windowTotalDays),
            DemandRoundingMode.HalfUp,
          ),
        )
      : 0;
  const isCompleteHistory =
    params.windowTotalDays > 0 &&
    eligibleObservationDays === params.windowTotalDays &&
    params.missingDays === 0 &&
    params.excludedDays === 0;

  const hasInvalid = params.rawFindings.some(
    (f) =>
      f.severity === 'critical' ||
      (f.severity === 'error' &&
        f.code !== DemandFindingCode.UnreliableSourceCondition &&
        f.code !== DemandFindingCode.MissingCoverageGap &&
        f.code !== DemandFindingCode.InsufficientHistory),
  );
  const hasUnreliable = params.hasUnreliableSources;
  const hasInsufficient = eligibleObservationDays === 0 || params.missingDays > 0;
  const hasWarning = severityCounts.warning > 0 || !isCompleteHistory || !params.isFreshnessVerified;

  // Deterministic precedence: INVALID > UNRELIABLE_EVIDENCE > INSUFFICIENT_DATA > QUALIFIED > VALID
  let status: DemandQualityStatus;
  if (hasInvalid) status = 'INVALID';
  else if (hasUnreliable) status = 'UNRELIABLE_EVIDENCE';
  else if (hasInsufficient) status = 'INSUFFICIENT_DATA';
  else if (hasWarning) status = 'QUALIFIED';
  else status = 'VALID';

  const hasBlocking = params.rawFindings.some((f) => f.blocksCalculation);
  return deepFreeze({
    schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
    evidenceId: params.evidenceId,
    status,
    severityCounts,
    windowTotalDays: params.windowTotalDays,
    observedDays: params.observedDays,
    explicitZeroDemandDays: params.explicitZeroDemandDays,
    eligibleObservationDays,
    missingPeriodCount: params.missingPeriodCount,
    missingDays: params.missingDays,
    excludedPeriodCount: params.excludedPeriodCount,
    excludedDays: params.excludedDays,
    coverageRatioBps,
    isCompleteHistory,
    hasUnreliableSources: hasUnreliable,
    isFreshnessVerified: params.isFreshnessVerified,
    findings,
    truncatedFindingCount: truncatedCount,
    isUsableForProfile: !hasBlocking && status !== 'INVALID',
    isUsableForForecast:
      !hasBlocking && status !== 'INVALID' && status !== 'UNRELIABLE_EVIDENCE' && eligibleObservationDays > 0,
    nonClaims: DEMAND_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 1. Validate & Normalize Caller-Supplied Demand Evidence
// ---------------------------------------------------------------------------

/**
 * Purely validate and normalize caller-supplied historical demand evidence.
 * Reuses P3.8.2 timestamp, window, quantity, and tenant-trust conventions.
 * Never treats missing periods as zero demand or inventory movements as sales.
 */
export function validateDemandEvidence(
  rawInput: unknown,
  options: DemandValidationOptions = {},
): DemandEvidenceValidationResult {
  const findings: DemandFinding[] = [];
  const emptyQuality = (extra: Partial<Parameters<typeof buildDemandQuality>[0]> = {}) =>
    buildDemandQuality({
      evidenceId: null,
      rawFindings: findings,
      windowTotalDays: 0,
      observedDays: 0,
      explicitZeroDemandDays: 0,
      missingPeriodCount: 0,
      missingDays: 0,
      excludedPeriodCount: 0,
      excludedDays: 0,
      hasUnreliableSources: false,
      isFreshnessVerified: false,
      ...extra,
    });

  let refTime: NormalizedTimestamp | null = null;
  if (options.referenceTime !== undefined && options.referenceTime !== null) {
    const rt = parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime');
    if (!rt.valid) {
      findings.push({
        code: DemandFindingCode.InvalidTimestamp,
        severity: 'error',
        field: 'options.referenceTime',
        explanation: rt.explanation,
        blocksCalculation: true,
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

  // 1. Structural safety scan
  if (!isPlainObjectSafe(rawInput)) {
    findings.push({
      code: DemandFindingCode.MalformedInput,
      severity: 'critical',
      field: 'demandEvidence',
      explanation: 'Demand evidence payload must be a plain object.',
      blocksCalculation: true,
      sourceRefId: null,
    });
    return { ok: false, evidence: null, quality: emptyQuality() };
  }

  scanObjectSafety(
    rawInput,
    'demandEvidence',
    0,
    {
      nodes: 0,
      maxDepth: options.maxNestingDepth ?? MAX_EVIDENCE_NESTING_DEPTH,
      maxCollection: options.maxCollectionSize ?? Math.max(MAX_EVIDENCE_COLLECTION_SIZE, MAX_DEMAND_OBSERVATIONS),
      maxNodes: options.maxTotalNodes ?? Math.max(MAX_EVIDENCE_TOTAL_NODES, 12_000),
    },
    findings,
  );
  if (
    findings.some(
      (f) =>
        f.code === DemandFindingCode.PrototypePollutionKey ||
        f.code === DemandFindingCode.UnsafeObjectStructure ||
        f.code === DemandFindingCode.StructureLimitExceeded,
    )
  ) {
    return { ok: false, evidence: null, quality: emptyQuality() };
  }

  const raw = rawInput as Record<string, unknown>;

  // 2. Schema version & core identifiers
  const schemaVersion = readOwnDataProp(raw, 'schemaVersion').value;
  if (schemaVersion !== DEMAND_INTELLIGENCE_SCHEMA_VERSION) {
    findings.push({
      code: DemandFindingCode.InvalidSchemaVersion,
      severity: 'critical',
      field: 'demandEvidence.schemaVersion',
      explanation: `Expected schemaVersion "${DEMAND_INTELLIGENCE_SCHEMA_VERSION}".`,
      blocksCalculation: true,
      sourceRefId: null,
    });
  }

  const evIdRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'evidenceId').value, 'demandEvidence.evidenceId');
  const evidenceId = evIdRes.valid ? evIdRes.value : null;
  if (!evIdRes.valid) {
    findings.push({
      code: DemandFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'demandEvidence.evidenceId',
      explanation: evIdRes.message,
      blocksCalculation: true,
      sourceRefId: null,
    });
  }

  // 3. Trusted tenant boundary (matching P3.8.2)
  const trustedCtx = options.trustedTenantContext ?? null;
  let trustedTenantId: TenantId | null = null;
  if (!trustedCtx) {
    findings.push({
      code: DemandFindingCode.UnverifiableTenantIdentity,
      severity: 'critical',
      field: 'options.trustedTenantContext',
      explanation: 'Trusted auth_token TenantContext is required.',
      blocksCalculation: true,
      sourceRefId: null,
    });
  } else if (trustedCtx.source !== 'auth_token') {
    findings.push({
      code: DemandFindingCode.UntrustedTenantContext,
      severity: 'critical',
      field: 'options.trustedTenantContext.source',
      explanation: `TenantContext source "${trustedCtx.source}" is untrusted; expected "auth_token".`,
      blocksCalculation: true,
      sourceRefId: null,
    });
  } else {
    const tcRes = validateBatchIdentifierStrict(trustedCtx.tenantId, 'trustedTenantContext.tenantId');
    if (!tcRes.valid) {
      findings.push({
        code: DemandFindingCode.UntrustedTenantContext,
        severity: 'critical',
        field: 'options.trustedTenantContext.tenantId',
        explanation: tcRes.message,
        blocksCalculation: true,
        sourceRefId: null,
      });
    } else {
      trustedTenantId = tcRes.value as TenantId;
    }
  }

  const payloadTenantRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'tenantId').value, 'demandEvidence.tenantId');
  if (!payloadTenantRes.valid) {
    findings.push({
      code: DemandFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'demandEvidence.tenantId',
      explanation: payloadTenantRes.message,
      blocksCalculation: true,
      sourceRefId: null,
    });
  } else if (trustedTenantId && payloadTenantRes.value !== trustedTenantId) {
    findings.push({
      code: DemandFindingCode.CrossTenantEvidence,
      severity: 'critical',
      field: 'demandEvidence.tenantId',
      explanation: `Payload tenantId "${payloadTenantRes.value}" does not match trusted tenant "${trustedTenantId}".`,
      blocksCalculation: true,
      sourceRefId: null,
    });
  }

  // 4. Product, Warehouse (MW-GAP-10) & BaseUnit scope
  const prodRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'productId').value, 'demandEvidence.productId');
  const productId = prodRes.valid ? (prodRes.value as ProductId) : null;
  if (!prodRes.valid) {
    findings.push({
      code: DemandFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'demandEvidence.productId',
      explanation: prodRes.message,
      blocksCalculation: true,
      sourceRefId: null,
    });
  } else if (options.verifiedProductIds !== undefined) {
    if (!options.verifiedProductIds.includes(productId!)) {
      findings.push({
        code: DemandFindingCode.UnverifiableProductReference,
        severity: 'error',
        field: 'demandEvidence.productId',
        explanation: `Product "${productId}" was not found in verifiedProductIds allowlist.`,
        blocksCalculation: true,
        sourceRefId: null,
      });
    }
  } else {
    findings.push({
      code: DemandFindingCode.UnverifiableProductReference,
      severity: 'warning',
      field: 'demandEvidence.productId',
      explanation: 'Product existence could not be independently verified (no verifiedProductIds allowlist provided).',
      blocksCalculation: false,
      sourceRefId: null,
    });
  }

  const unitRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'baseUnitId').value, 'demandEvidence.baseUnitId');
  const baseUnitId = unitRes.valid ? (unitRes.value as UnitId) : null;
  if (!unitRes.valid) {
    findings.push({
      code: DemandFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'demandEvidence.baseUnitId',
      explanation: unitRes.message,
      blocksCalculation: true,
      sourceRefId: null,
    });
  }

  const rawWh = readOwnDataProp(raw, 'warehouseId').value;
  let warehouseId: WarehouseId | null = null;
  if (rawWh !== null && rawWh !== undefined) {
    const whRes = validateBatchIdentifierStrict(rawWh, 'demandEvidence.warehouseId');
    if (!whRes.valid) {
      findings.push({
        code: DemandFindingCode.InvalidIdentifier,
        severity: 'error',
        field: 'demandEvidence.warehouseId',
        explanation: whRes.message,
        blocksCalculation: true,
        sourceRefId: null,
      });
    } else {
      warehouseId = whRes.value as WarehouseId;
      const grant = options.warehouseAccessGrant;
      if (!grant || grant.status === 'unavailable') {
        findings.push({
          code: DemandFindingCode.UnverifiableWarehouseReference,
          severity: 'warning',
          field: 'demandEvidence.warehouseId',
          explanation: 'Warehouse reference cannot be authoritatively verified (MW-GAP-10 / grant unavailable).',
          blocksCalculation: true,
          sourceRefId: null,
        });
      } else if (trustedTenantId && grant.tenantId !== trustedTenantId) {
        findings.push({
          code: DemandFindingCode.CrossTenantEvidence,
          severity: 'critical',
          field: 'options.warehouseAccessGrant.tenantId',
          explanation: 'Warehouse access grant belongs to a different tenant.',
          blocksCalculation: true,
          sourceRefId: null,
        });
      } else if (!grant.allowedWarehouseIds.includes(warehouseId)) {
        findings.push({
          code: DemandFindingCode.UnauthorizedWarehouseReference,
          severity: 'critical',
          field: 'demandEvidence.warehouseId',
          explanation: `Warehouse "${warehouseId}" is outside authorized warehouse access grant.`,
          blocksCalculation: true,
          sourceRefId: null,
        });
      }
    }
  }

  // 5. Window & generation timestamp
  const winRes = validateObservationWindow(readOwnDataProp(raw, 'observationWindow').value, 'demandEvidence.observationWindow');
  let observationWindow: ObservationWindow | null = null;
  let windowTotalDays = 0;
  if (!winRes.valid) {
    findings.push({
      code: DemandFindingCode.InvalidObservationWindow,
      severity: 'error',
      field: 'demandEvidence.observationWindow',
      explanation: winRes.explanation,
      blocksCalculation: true,
      sourceRefId: null,
    });
  } else {
    const spanDays = diffIsoDateDays(winRes.value.startDate, winRes.value.endDate) + 1;
    if (spanDays <= 0 || spanDays > MAX_DEMAND_WINDOW_DAYS) {
      findings.push({
        code: DemandFindingCode.InvalidObservationWindow,
        severity: 'error',
        field: 'demandEvidence.observationWindow',
        explanation: `Observation window span (${spanDays} days) must be between 1 and ${MAX_DEMAND_WINDOW_DAYS} days.`,
        blocksCalculation: true,
        sourceRefId: null,
      });
    } else {
      observationWindow = winRes.value;
      windowTotalDays = spanDays;
    }
  }

  const genRes = parseStrictIsoTimestamp(readOwnDataProp(raw, 'generatedAt').value, 'demandEvidence.generatedAt');
  let generatedAt: NormalizedTimestamp | null = null;
  if (!genRes.valid) {
    findings.push({
      code: DemandFindingCode.InvalidTimestamp,
      severity: 'error',
      field: 'demandEvidence.generatedAt',
      explanation: genRes.explanation,
      blocksCalculation: true,
      sourceRefId: null,
    });
  } else {
    generatedAt = genRes.value;
    if (refTime && generatedAt.epochMs > refTime.epochMs + allowedFutureSkewMs) {
      findings.push({
        code: DemandFindingCode.FutureDatedEvidence,
        severity: 'error',
        field: 'demandEvidence.generatedAt',
        explanation: `generatedAt (${generatedAt.utc}) is future-dated relative to referenceTime (${refTime.utc}).`,
        blocksCalculation: true,
        sourceRefId: null,
      });
    }
  }

  if (!refTime) {
    findings.push({
      code: DemandFindingCode.FreshnessUnverifiedNoReferenceTime,
      severity: 'warning',
      field: 'options.referenceTime',
      explanation: 'No explicit referenceTime supplied; future-date/freshness checks could not be verified.',
      blocksCalculation: false,
      sourceRefId: null,
    });
  }

  // 6. Validate individual demand observations
  const rawObs = readOwnDataProp(raw, 'observations').value;
  const normalizedObs: DemandObservationRecord[] = [];
  const sourceIndex: Record<string, EvidenceSourceProvenance> = {};
  const seenObsIds = new Set<string>();
  let hasUnreliableSources = false;

  if (!Array.isArray(rawObs)) {
    findings.push({
      code: DemandFindingCode.MalformedInput,
      severity: 'critical',
      field: 'demandEvidence.observations',
      explanation: 'observations must be an array.',
      blocksCalculation: true,
      sourceRefId: null,
    });
  } else if (rawObs.length > MAX_DEMAND_OBSERVATIONS) {
    findings.push({
      code: DemandFindingCode.StructureLimitExceeded,
      severity: 'critical',
      field: 'demandEvidence.observations',
      explanation: `observations length (${rawObs.length}) exceeds maximum limit of ${MAX_DEMAND_OBSERVATIONS}.`,
      blocksCalculation: true,
      sourceRefId: null,
    });
  } else {
    for (let i = 0; i < rawObs.length; i++) {
      const obsRaw = rawObs[i];
      const prefix = `demandEvidence.observations[${i}]`;
      if (!isPlainObjectSafe(obsRaw)) {
        findings.push({
          code: DemandFindingCode.MalformedInput,
          severity: 'error',
          field: prefix,
          explanation: 'Each observation must be a plain object.',
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }

      const oIdRes = validateBatchIdentifierStrict(readOwnDataProp(obsRaw, 'observationId').value, `${prefix}.observationId`);
      if (!oIdRes.valid) {
        findings.push({
          code: DemandFindingCode.InvalidIdentifier,
          severity: 'error',
          field: `${prefix}.observationId`,
          explanation: oIdRes.message,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }
      if (seenObsIds.has(oIdRes.value)) {
        findings.push({
          code: DemandFindingCode.DuplicatePeriod,
          severity: 'error',
          field: `${prefix}.observationId`,
          explanation: `Duplicate observationId "${oIdRes.value}".`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }
      seenObsIds.add(oIdRes.value);

      // Strict semantic gate: reject inventory movements, forecasts, or synthetic data as sales demand
      const semType = readOwnDataProp(obsRaw, 'semanticType').value;
      if (semType !== 'caller_supplied_historical_demand') {
        findings.push({
          code: DemandFindingCode.InvalidSemanticType,
          severity: 'critical',
          field: `${prefix}.semanticType`,
          explanation: `semanticType "${String(semType)}" rejected; only "caller_supplied_historical_demand" is permitted (inventory movements and forecasts cannot be treated as historical demand).`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }

      // Scope checks (tenant, product, warehouse, unit)
      const oTenantRes = validateBatchIdentifierStrict(readOwnDataProp(obsRaw, 'tenantId').value, `${prefix}.tenantId`);
      if (!oTenantRes.valid || (trustedTenantId && oTenantRes.value !== trustedTenantId)) {
        findings.push({
          code: !oTenantRes.valid ? DemandFindingCode.InvalidIdentifier : DemandFindingCode.CrossTenantEvidence,
          severity: !oTenantRes.valid ? 'error' : 'critical',
          field: `${prefix}.tenantId`,
          explanation: !oTenantRes.valid
            ? oTenantRes.message
            : `Observation tenantId "${oTenantRes.value}" mismatches trusted tenant "${trustedTenantId}".`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }

      const oProdRes = validateBatchIdentifierStrict(readOwnDataProp(obsRaw, 'productId').value, `${prefix}.productId`);
      if (!oProdRes.valid || (productId && oProdRes.value !== productId)) {
        findings.push({
          code: !oProdRes.valid ? DemandFindingCode.InvalidIdentifier : DemandFindingCode.ProductMismatch,
          severity: 'error',
          field: `${prefix}.productId`,
          explanation: !oProdRes.valid
            ? oProdRes.message
            : `Observation productId "${oProdRes.value}" mismatches envelope productId "${productId}".`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }

      const oUnitRes = validateBatchIdentifierStrict(readOwnDataProp(obsRaw, 'baseUnitId').value, `${prefix}.baseUnitId`);
      if (!oUnitRes.valid || (baseUnitId && oUnitRes.value !== baseUnitId)) {
        findings.push({
          code: !oUnitRes.valid ? DemandFindingCode.InvalidIdentifier : DemandFindingCode.UnitMismatch,
          severity: 'error',
          field: `${prefix}.baseUnitId`,
          explanation: !oUnitRes.valid
            ? oUnitRes.message
            : `Observation baseUnitId "${oUnitRes.value}" mismatches envelope baseUnitId "${baseUnitId}".`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }

      const oWhRaw = readOwnDataProp(obsRaw, 'warehouseId').value;
      const oWh: string | null = oWhRaw === undefined ? null : (oWhRaw as string | null);
      if (oWh !== null && typeof oWh !== 'string') {
        findings.push({
          code: DemandFindingCode.InvalidIdentifier,
          severity: 'error',
          field: `${prefix}.warehouseId`,
          explanation: 'Observation warehouseId must be a string or null.',
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }
      if (oWh !== warehouseId) {
        findings.push({
          code: DemandFindingCode.WarehouseMismatch,
          severity: 'error',
          field: `${prefix}.warehouseId`,
          explanation: `Observation warehouseId "${String(oWh)}" mismatches envelope warehouseId "${String(warehouseId)}".`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }

      // Period window check
      const pRes = validateObservationWindow(readOwnDataProp(obsRaw, 'period').value, `${prefix}.period`);
      if (!pRes.valid) {
        findings.push({
          code: DemandFindingCode.InvalidObservationWindow,
          severity: 'error',
          field: `${prefix}.period`,
          explanation: pRes.explanation,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }
      if (observationWindow && pRes.value.timezone !== observationWindow.timezone) {
        findings.push({
          code: DemandFindingCode.TimezoneMismatch,
          severity: 'error',
          field: `${prefix}.period.timezone`,
          explanation: `Observation timezone "${pRes.value.timezone}" mismatches envelope timezone "${observationWindow.timezone}".`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }
      if (
        observationWindow &&
        (compareIsoDateOnly(pRes.value.startDate, observationWindow.startDate) < 0 ||
          compareIsoDateOnly(pRes.value.endDate, observationWindow.endDate) > 0)
      ) {
        findings.push({
          code: DemandFindingCode.PeriodOutOfWindow,
          severity: 'error',
          field: `${prefix}.period`,
          explanation: `Period ${pRes.value.startDate}..${pRes.value.endDate} falls outside envelope window ${observationWindow.startDate}..${observationWindow.endDate}.`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }

      const dayCount = diffIsoDateDays(pRes.value.startDate, pRes.value.endDate) + 1;

      // Status & quantity semantics
      const rawStatus = readOwnDataProp(obsRaw, 'status').value;
      if (typeof rawStatus !== 'string' || !VALID_PERIOD_STATUSES.has(rawStatus)) {
        findings.push({
          code: DemandFindingCode.InvalidPeriodStatus,
          severity: 'error',
          field: `${prefix}.status`,
          explanation: `Invalid period status "${String(rawStatus)}".`,
          blocksCalculation: true,
          sourceRefId: null,
        });
        continue;
      }
      const status = rawStatus as DemandPeriodStatus;
      const rawQty = readOwnDataProp(obsRaw, 'quantity').value;
      const rawReason = readOwnDataProp(obsRaw, 'exclusionReason').value;
      const exclusionReason = typeof rawReason === 'string' && rawReason.length > 0 ? rawReason : null;

      // Provenance validation
      let normalizedSource: EvidenceSourceProvenance | null = null;
      const rawSrc = readOwnDataProp(obsRaw, 'source').value;
      if (rawSrc !== null && rawSrc !== undefined) {
        if (!isPlainObjectSafe(rawSrc)) {
          findings.push({
            code: DemandFindingCode.MissingSourceProvenance,
            severity: 'error',
            field: `${prefix}.source`,
            explanation: 'source provenance must be a plain object.',
            blocksCalculation: true,
            sourceRefId: null,
          });
        } else {
          const sRef = validateBatchIdentifierStrict(readOwnDataProp(rawSrc, 'sourceRefId').value, `${prefix}.source.sourceRefId`);
          const sSys = validateBatchIdentifierStrict(readOwnDataProp(rawSrc, 'sourceSystem').value, `${prefix}.source.sourceSystem`);
          const sTen = validateBatchIdentifierStrict(readOwnDataProp(rawSrc, 'tenantId').value, `${prefix}.source.tenantId`);
          const sObs = parseStrictIsoTimestamp(readOwnDataProp(rawSrc, 'observedAt').value, `${prefix}.source.observedAt`);
          const sCond = readOwnDataProp(rawSrc, 'condition').value;
          const sRevRaw = readOwnDataProp(rawSrc, 'sourceRevision').value;
          const sRev = typeof sRevRaw === 'string' && sRevRaw.length > 0 ? sRevRaw : null;

          if (!sRef.valid || !sSys.valid || !sTen.valid || !sObs.valid) {
            findings.push({
              code: !sObs.valid ? DemandFindingCode.InvalidTimestamp : DemandFindingCode.MissingSourceProvenance,
              severity: 'error',
              field: `${prefix}.source`,
              explanation: !sObs.valid ? sObs.explanation : 'Source provenance requires valid sourceRefId, sourceSystem, and tenantId.',
              blocksCalculation: true,
              sourceRefId: sRef.valid ? sRef.value : null,
            });
          } else if (typeof sCond !== 'string' || !VALID_EVIDENCE_CONDITIONS.has(sCond)) {
            findings.push({
              code: DemandFindingCode.MissingSourceProvenance,
              severity: 'error',
              field: `${prefix}.source.condition`,
              explanation: `Invalid EvidenceCondition "${String(sCond)}".`,
              blocksCalculation: true,
              sourceRefId: sRef.value,
            });
          } else {
            if (trustedTenantId && sTen.value !== trustedTenantId) {
              findings.push({
                code: DemandFindingCode.CrossTenantEvidence,
                severity: 'critical',
                field: `${prefix}.source.tenantId`,
                explanation: `Source provenance tenant "${sTen.value}" mismatches trusted tenant "${trustedTenantId}".`,
                blocksCalculation: true,
                sourceRefId: sRef.value,
              });
            }
            if (refTime && sObs.value.epochMs > refTime.epochMs + allowedFutureSkewMs) {
              findings.push({
                code: DemandFindingCode.FutureDatedEvidence,
                severity: 'error',
                field: `${prefix}.source.observedAt`,
                explanation: `Source observedAt (${sObs.value.utc}) is future-dated relative to referenceTime (${refTime.utc}).`,
                blocksCalculation: true,
                sourceRefId: sRef.value,
              });
            }
            const prov: EvidenceSourceProvenance = Object.freeze({
              sourceRefId: sRef.value,
              sourceSystem: sSys.value,
              sourceRevision: sRev,
              tenantId: sTen.value as TenantId,
              observedAt: sObs.value,
              condition: sCond as EvidenceCondition,
              isAuthoritativeClaim: false,
            });
            const existing = sourceIndex[prov.sourceRefId];
            if (existing) {
              const conflict =
                existing.sourceSystem !== prov.sourceSystem ||
                existing.sourceRevision !== prov.sourceRevision ||
                existing.tenantId !== prov.tenantId ||
                existing.observedAt.utc !== prov.observedAt.utc ||
                existing.condition !== prov.condition;
              if (conflict) {
                findings.push({
                  code: DemandFindingCode.ConflictingSourceProvenance,
                  severity: 'critical',
                  field: `${prefix}.source.sourceRefId`,
                  explanation: `Conflicting provenance metadata detected for sourceRefId "${prov.sourceRefId}".`,
                  blocksCalculation: true,
                  sourceRefId: prov.sourceRefId,
                });
              }
            } else {
              sourceIndex[prov.sourceRefId] = prov;
            }
            if (
              prov.condition === EvidenceCondition.Conflicting ||
              prov.condition === EvidenceCondition.Stale ||
              prov.condition === EvidenceCondition.Missing ||
              prov.condition === EvidenceCondition.Unknown
            ) {
              hasUnreliableSources = true;
              findings.push({
                code: DemandFindingCode.UnreliableSourceCondition,
                severity: 'error',
                field: `${prefix}.source.condition`,
                explanation: `Source "${prov.sourceRefId}" has unreliable condition "${prov.condition}".`,
                blocksCalculation: false,
                sourceRefId: prov.sourceRefId,
              });
            }
            normalizedSource = prov;
          }
        }
      } else if (status === DemandPeriodStatus.Observed || status === DemandPeriodStatus.ZeroDemand) {
        findings.push({
          code: DemandFindingCode.MissingSourceProvenance,
          severity: 'error',
          field: `${prefix}.source`,
          explanation: `${status} demand observation requires explicit source provenance.`,
          blocksCalculation: true,
          sourceRefId: null,
        });
      }

      let normalizedQty: NormalizedEvidenceQuantity | null = null;
      if (status === DemandPeriodStatus.Missing || status === DemandPeriodStatus.Excluded) {
        if (rawQty !== null && rawQty !== undefined) {
          findings.push({
            code: DemandFindingCode.ValueProvidedForUnavailable,
            severity: 'error',
            field: `${prefix}.quantity`,
            explanation: `Period marked ${status} must not carry a quantity (missing/excluded is never treated as zero).`,
            blocksCalculation: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
          continue;
        }
      } else {
        const qRes = normalizeEvidenceQuantity(rawQty, `${prefix}.quantity`);
        if (!qRes.valid) {
          const code =
            qRes.code === 'EVID_NEGATIVE_QUANTITY_FORBIDDEN'
              ? DemandFindingCode.NegativeQuantityForbidden
              : qRes.code === 'EVID_QUANTITY_OVERFLOW'
                ? DemandFindingCode.QuantityOverflow
                : qRes.code === 'EVID_INVALID_QUANTITY_SCALE'
                  ? DemandFindingCode.InvalidQuantityScale
                  : DemandFindingCode.InvalidQuantity;
          findings.push({
            code,
            severity: 'error',
            field: `${prefix}.quantity`,
            explanation: qRes.explanation,
            blocksCalculation: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
          continue;
        }
        if (status === DemandPeriodStatus.ZeroDemand && !qRes.value.isExplicitZero) {
          findings.push({
            code: DemandFindingCode.ZeroStatusQuantityMismatch,
            severity: 'error',
            field: `${prefix}.quantity`,
            explanation: 'ZERO_DEMAND observation must carry exact scaledInteger "0".',
            blocksCalculation: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
          continue;
        }
        normalizedQty = qRes.value;
      }

      normalizedObs.push({
        observationId: oIdRes.value,
        tenantId: oTenantRes.value as TenantId,
        productId: oProdRes.value as ProductId,
        warehouseId: warehouseId,
        baseUnitId: oUnitRes.value as UnitId,
        period: pRes.value,
        dayCount,
        semanticType: 'caller_supplied_historical_demand',
        status,
        quantity: normalizedQty,
        source: normalizedSource,
        exclusionReason,
      });
    }
  }

  // 7. Sort chronologically & reject duplicate/overlapping periods
  const sortedObs = [...normalizedObs].sort((a, b) => {
    const sc = compareIsoDateOnly(a.period.startDate, b.period.startDate);
    if (sc !== 0) return sc;
    const ec = compareIsoDateOnly(a.period.endDate, b.period.endDate);
    if (ec !== 0) return ec;
    return a.observationId < b.observationId ? -1 : a.observationId > b.observationId ? 1 : 0;
  });

  for (let i = 1; i < sortedObs.length; i++) {
    const prev = sortedObs[i - 1];
    const curr = sortedObs[i];
    if (compareIsoDateOnly(prev.period.endDate, curr.period.startDate) >= 0) {
      const isExactDup =
        prev.period.startDate === curr.period.startDate &&
        prev.period.endDate === curr.period.endDate;
      findings.push({
        code: isExactDup ? DemandFindingCode.DuplicatePeriod : DemandFindingCode.OverlappingPeriod,
        severity: 'error',
        field: `demandEvidence.observations.${curr.observationId}`,
        explanation: isExactDup
          ? `Duplicate observation period ${curr.period.startDate}..${curr.period.endDate} matches "${prev.observationId}".`
          : `Observation period ${curr.period.startDate}..${curr.period.endDate} overlaps "${prev.observationId}" (${prev.period.startDate}..${prev.period.endDate}).`,
        blocksCalculation: true,
        sourceRefId: curr.source?.sourceRefId ?? null,
      });
    }
  }

  // 8. Compute exact day-level coverage (explicit missing + implicit uncovered gaps)
  let observedDays = 0;
  let explicitZeroDemandDays = 0;
  let explicitMissingPeriodCount = 0;
  let explicitMissingDays = 0;
  let excludedPeriodCount = 0;
  let excludedDays = 0;
  let coveredDays = 0;

  for (const obs of sortedObs) {
    coveredDays += obs.dayCount;
    if (obs.status === DemandPeriodStatus.Observed) {
      if (obs.quantity?.isExplicitZero) {
        explicitZeroDemandDays += obs.dayCount;
      } else {
        observedDays += obs.dayCount;
      }
    } else if (obs.status === DemandPeriodStatus.ZeroDemand) {
      explicitZeroDemandDays += obs.dayCount;
    } else if (obs.status === DemandPeriodStatus.Missing) {
      explicitMissingPeriodCount++;
      explicitMissingDays += obs.dayCount;
    } else if (obs.status === DemandPeriodStatus.Excluded) {
      excludedPeriodCount++;
      excludedDays += obs.dayCount;
    }
  }

  const implicitGapDays =
    observationWindow && windowTotalDays > coveredDays ? windowTotalDays - coveredDays : 0;
  const totalMissingDays = explicitMissingDays + implicitGapDays;
  const missingPeriodCount = explicitMissingPeriodCount + (implicitGapDays > 0 ? 1 : 0);

  if (totalMissingDays > 0) {
    findings.push({
      code: DemandFindingCode.MissingCoverageGap,
      severity: 'warning',
      field: 'demandEvidence.observations',
      explanation: `Observation window has ${totalMissingDays} missing day(s) (never treated as zero demand).`,
      blocksCalculation: false,
      sourceRefId: null,
    });
  }

  const quality = buildDemandQuality({
    evidenceId,
    rawFindings: findings,
    windowTotalDays,
    observedDays,
    explicitZeroDemandDays,
    missingPeriodCount,
    missingDays: totalMissingDays,
    excludedPeriodCount,
    excludedDays,
    hasUnreliableSources,
    isFreshnessVerified: refTime !== null,
  });

  if (
    !evidenceId ||
    !trustedTenantId ||
    !productId ||
    !baseUnitId ||
    !observationWindow ||
    !generatedAt ||
    quality.status === 'INVALID'
  ) {
    return { ok: false, evidence: null, quality };
  }

  const sortedSourceIndex: Record<string, EvidenceSourceProvenance> = {};
  for (const k of Object.keys(sourceIndex).sort()) {
    sortedSourceIndex[k] = sourceIndex[k];
  }

  const evidence: DemandEvidence = deepFreeze({
    schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
    p382EvidenceSchemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
    evidenceId,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    productId,
    warehouseId,
    baseUnitId,
    observationWindow,
    generatedAt,
    observations: sortedObs,
    sourceProvenanceIndex: sortedSourceIndex,
    nonClaims: DEMAND_NON_CLAIMS,
  });

  return { ok: quality.isUsableForProfile, evidence, quality };
}

// ---------------------------------------------------------------------------
// Internal Helper: Build Deterministic Daily Series & Missing Ranges
// ---------------------------------------------------------------------------

interface DailySlot {
  readonly date: string;
  readonly status: DemandPeriodStatus;
  readonly quantityScaled: bigint | null;
  readonly sourceRefId: string | null;
  readonly isDailySource: boolean;
}

function expandToDailySlots(evidence: DemandEvidence): {
  readonly slots: readonly DailySlot[];
  readonly missingRanges: readonly DemandDateRange[];
  readonly allEligibleAreDaily: boolean;
} {
  const { startDate, endDate } = evidence.observationWindow;
  const totalDays = diffIsoDateDays(startDate, endDate) + 1;
  const byDate = new Map<string, DailySlot>();
  let allEligibleAreDaily = true;

  for (const obs of evidence.observations) {
    const isEligible =
      obs.status === DemandPeriodStatus.Observed || obs.status === DemandPeriodStatus.ZeroDemand;
    if (isEligible && obs.dayCount > 1) {
      allEligibleAreDaily = false;
    }
    const perDayQty =
      isEligible && obs.quantity
        ? obs.dayCount === 1
          ? parseScaledQuantityFromEvidence(obs.quantity)
          : null
        : null;

    for (let d = 0; d < obs.dayCount; d++) {
      const dateStr = addIsoDays(obs.period.startDate, d);
      byDate.set(dateStr, {
        date: dateStr,
        status: obs.status,
        quantityScaled: perDayQty,
        sourceRefId: obs.source?.sourceRefId ?? null,
        isDailySource: obs.dayCount === 1,
      });
    }
  }

  const slots: DailySlot[] = [];
  const missingRanges: DemandDateRange[] = [];
  let gapStart: string | null = null;
  let gapLen = 0;

  for (let i = 0; i < totalDays; i++) {
    const dateStr = addIsoDays(startDate, i);
    const slot = byDate.get(dateStr) ?? {
      date: dateStr,
      status: DemandPeriodStatus.Missing,
      quantityScaled: null,
      sourceRefId: null,
      isDailySource: false,
    };
    slots.push(slot);

    if (slot.status === DemandPeriodStatus.Missing) {
      if (!gapStart) gapStart = dateStr;
      gapLen++;
    } else if (gapStart) {
      missingRanges.push({
        startDate: gapStart,
        endDate: addIsoDays(gapStart, gapLen - 1),
        dayCount: gapLen,
      });
      gapStart = null;
      gapLen = 0;
    }
  }
  if (gapStart) {
    missingRanges.push({
      startDate: gapStart,
      endDate: addIsoDays(gapStart, gapLen - 1),
      dayCount: gapLen,
    });
  }

  return { slots, missingRanges, allEligibleAreDaily };
}

function resolveThresholds(
  input?: Partial<DemandClassificationThresholds>,
): { readonly valid: true; readonly value: DemandClassificationThresholds } | { readonly valid: false; readonly explanation: string } {
  const merged: DemandClassificationThresholds = {
    minClassificationDays: input?.minClassificationDays ?? DEFAULT_DEMAND_CLASSIFICATION_THRESHOLDS.minClassificationDays,
    minCoverageRatioBps: input?.minCoverageRatioBps ?? DEFAULT_DEMAND_CLASSIFICATION_THRESHOLDS.minCoverageRatioBps,
    volatileCvThresholdBps: input?.volatileCvThresholdBps ?? DEFAULT_DEMAND_CLASSIFICATION_THRESHOLDS.volatileCvThresholdBps,
    trendChangeThresholdBps: input?.trendChangeThresholdBps ?? DEFAULT_DEMAND_CLASSIFICATION_THRESHOLDS.trendChangeThresholdBps,
  };
  if (!Number.isInteger(merged.minClassificationDays) || merged.minClassificationDays < 2) {
    return { valid: false, explanation: 'minClassificationDays must be an integer >= 2.' };
  }
  if (!Number.isInteger(merged.minCoverageRatioBps) || merged.minCoverageRatioBps < 0 || merged.minCoverageRatioBps > 10_000) {
    return { valid: false, explanation: 'minCoverageRatioBps must be an integer in [0, 10000].' };
  }
  if (!Number.isInteger(merged.volatileCvThresholdBps) || merged.volatileCvThresholdBps < 0) {
    return { valid: false, explanation: 'volatileCvThresholdBps must be a non-negative integer.' };
  }
  if (!Number.isInteger(merged.trendChangeThresholdBps) || merged.trendChangeThresholdBps < 0) {
    return { valid: false, explanation: 'trendChangeThresholdBps must be a non-negative integer.' };
  }
  return { valid: true, value: Object.freeze(merged) };
}

// ---------------------------------------------------------------------------
// 2. Build Deterministic Descriptive Demand Profile (isForecast: false)
// ---------------------------------------------------------------------------

/**
 * Compute a deterministic, descriptive `DemandProfile` from validated
 * `DemandEvidence` and its `DemandQualityAssessment`.
 * Never mixes estimates into observed demand and never counts missing days as zero.
 */
export function buildDemandProfile(
  evidence: DemandEvidence,
  quality: DemandQualityAssessment,
  options: DemandProfileOptions = {},
): DemandProfileResult {
  const roundingMode = options.roundingMode ?? DemandRoundingMode.HalfUp;
  if (!VALID_ROUNDING_MODES.has(roundingMode)) {
    const f: DemandFinding = {
      code: DemandFindingCode.MalformedInput,
      severity: 'error',
      field: 'options.roundingMode',
      explanation: `Invalid roundingMode "${String(roundingMode)}".`,
      blocksCalculation: true,
      sourceRefId: null,
    };
    return {
      ok: false,
      profile: null,
      quality: buildDemandQuality({
        evidenceId: evidence.evidenceId,
        rawFindings: [...quality.findings, f],
        windowTotalDays: quality.windowTotalDays,
        observedDays: quality.observedDays,
        explicitZeroDemandDays: quality.explicitZeroDemandDays,
        missingPeriodCount: quality.missingPeriodCount,
        missingDays: quality.missingDays,
        excludedPeriodCount: quality.excludedPeriodCount,
        excludedDays: quality.excludedDays,
        hasUnreliableSources: quality.hasUnreliableSources,
        isFreshnessVerified: quality.isFreshnessVerified,
      }),
    };
  }

  const thRes = resolveThresholds(options.thresholds);
  if (!thRes.valid) {
    const f: DemandFinding = {
      code: DemandFindingCode.InvalidClassificationThresholds,
      severity: 'error',
      field: 'options.thresholds',
      explanation: thRes.explanation,
      blocksCalculation: true,
      sourceRefId: null,
    };
    return {
      ok: false,
      profile: null,
      quality: buildDemandQuality({
        evidenceId: evidence.evidenceId,
        rawFindings: [...quality.findings, f],
        windowTotalDays: quality.windowTotalDays,
        observedDays: quality.observedDays,
        explicitZeroDemandDays: quality.explicitZeroDemandDays,
        missingPeriodCount: quality.missingPeriodCount,
        missingDays: quality.missingDays,
        excludedPeriodCount: quality.excludedPeriodCount,
        excludedDays: quality.excludedDays,
        hasUnreliableSources: quality.hasUnreliableSources,
        isFreshnessVerified: quality.isFreshnessVerified,
      }),
    };
  }
  const thresholds = thRes.value;
  const varianceMethod = options.varianceMethod ?? 'sample';

  if (!quality.isUsableForProfile || quality.status === 'INVALID') {
    return { ok: false, profile: null, quality };
  }

  // Exact BigInt total across eligible observations (works for both daily & multi-day periods)
  let totalScaled = 0n;
  let eligibleObservationDays = 0;
  let positiveDemandDays = 0;
  let explicitZeroDemandDays = 0;
  const excludedEntries: {
    readonly observationId: string;
    readonly startDate: string;
    readonly endDate: string;
    readonly dayCount: number;
    readonly exclusionReason: string | null;
  }[] = [];

  for (const obs of evidence.observations) {
    if (obs.status === DemandPeriodStatus.Excluded) {
      excludedEntries.push({
        observationId: obs.observationId,
        startDate: obs.period.startDate,
        endDate: obs.period.endDate,
        dayCount: obs.dayCount,
        exclusionReason: obs.exclusionReason,
      });
      continue;
    }
    if (obs.status === DemandPeriodStatus.Observed || obs.status === DemandPeriodStatus.ZeroDemand) {
      const qtyScaled = obs.quantity ? parseScaledQuantityFromEvidence(obs.quantity) : 0n;
      totalScaled += qtyScaled;
      if (totalScaled > MAX_INVENTORY_SCALED_QUANTITY) {
        const f: DemandFinding = {
          code: DemandFindingCode.ArithmeticOverflow,
          severity: 'critical',
          field: 'observedDemand.totalObservedDemand',
          explanation: 'Total observed demand exceeds MAX_INVENTORY_SCALED_QUANTITY.',
          blocksCalculation: true,
          sourceRefId: obs.source?.sourceRefId ?? null,
        };
        return {
          ok: false,
          profile: null,
          quality: buildDemandQuality({
            evidenceId: evidence.evidenceId,
            rawFindings: [...quality.findings, f],
            windowTotalDays: quality.windowTotalDays,
            observedDays: quality.observedDays,
            explicitZeroDemandDays: quality.explicitZeroDemandDays,
            missingPeriodCount: quality.missingPeriodCount,
            missingDays: quality.missingDays,
            excludedPeriodCount: quality.excludedPeriodCount,
            excludedDays: quality.excludedDays,
            hasUnreliableSources: quality.hasUnreliableSources,
            isFreshnessVerified: quality.isFreshnessVerified,
          }),
        };
      }
      eligibleObservationDays += obs.dayCount;
      if (qtyScaled === 0n) explicitZeroDemandDays += obs.dayCount;
      else positiveDemandDays += obs.dayCount;
    }
  }

  const totalObservedDemand = toNormalizedQty(totalScaled)!;
  const avgDailyScaled =
    eligibleObservationDays > 0
      ? divideBigIntRounded(totalScaled, BigInt(eligibleObservationDays), roundingMode)
      : null;
  const averageDailyDemand = avgDailyScaled !== null ? toNormalizedQty(avgDailyScaled) : null;

  const { slots, missingRanges, allEligibleAreDaily } = expandToDailySlots(evidence);
  const dailyPoints: DemandDailyPoint[] = slots.map((s) => ({
    date: s.date,
    status: s.status,
    quantity: s.quantityScaled !== null ? toNormalizedQty(s.quantityScaled) : null,
    sourceRefId: s.sourceRefId,
  }));

  // Weekly aggregation anchored strictly to observationWindow.startDate (7-day blocks; no invented calendar)
  const weeklyBuckets: DemandWeeklyBucket[] = [];
  for (let startIdx = 0; startIdx < slots.length; startIdx += 7) {
    const slice = slots.slice(startIdx, startIdx + 7);
    let wObs = 0;
    let wZero = 0;
    let wMiss = 0;
    let wExcl = 0;
    let wSum = 0n;
    for (const s of slice) {
      if (s.status === DemandPeriodStatus.Observed) {
        if (s.quantityScaled === 0n) wZero++;
        else wObs++;
        if (s.quantityScaled !== null) wSum += s.quantityScaled;
      } else if (s.status === DemandPeriodStatus.ZeroDemand) {
        wZero++;
      } else if (s.status === DemandPeriodStatus.Missing) {
        wMiss++;
      } else {
        wExcl++;
      }
    }
    weeklyBuckets.push({
      weekIndex: Math.floor(startIdx / 7) + 1,
      startDate: slice[0].date,
      endDate: slice[slice.length - 1].date,
      bucketDayCount: slice.length,
      observedDays: wObs,
      explicitZeroDemandDays: wZero,
      missingDays: wMiss,
      excludedDays: wExcl,
      totalObservedDemand: toNormalizedQty(wSum) ?? toNormalizedQty(0n)!,
      isCompleteWeek: wObs + wZero === slice.length,
    });
  }

  // Exact BigInt variability & split-half trend (daily-resolution eligible values only)
  const eligibleDailyValues: bigint[] = [];
  if (allEligibleAreDaily) {
    for (const s of slots) {
      if (
        (s.status === DemandPeriodStatus.Observed || s.status === DemandPeriodStatus.ZeroDemand) &&
        s.quantityScaled !== null
      ) {
        eligibleDailyValues.push(s.quantityScaled);
      }
    }
  }

  let stdDevScaled: bigint | null = null;
  let cvBps: number | null = null;
  let minVal: bigint | null = null;
  let maxVal: bigint | null = null;

  if (eligibleDailyValues.length > 0) {
    minVal = eligibleDailyValues[0];
    maxVal = eligibleDailyValues[0];
    let exactSum = 0n;
    for (const v of eligibleDailyValues) {
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
      exactSum += v;
    }
    const n = BigInt(eligibleDailyValues.length);
    const denomCount = varianceMethod === 'sample' ? n - 1n : n;
    if (denomCount > 0n) {
      // Exact integer variance: sum((n * x_i - sum)^2) / (n^2 * denomCount)
      let sumSq = 0n;
      for (const v of eligibleDailyValues) {
        const diff = n * v - exactSum;
        sumSq += diff * diff;
      }
      stdDevScaled = sqrtRationalRounded(sumSq, n * n * denomCount, roundingMode);
      const exactMean = divideBigIntRounded(exactSum, n, roundingMode);
      if (exactMean > 0n) {
        cvBps = Number(divideBigIntRounded(stdDevScaled * BASIS_POINTS_SCALE, exactMean, roundingMode));
      }
    } else if (eligibleDailyValues.length === 1) {
      stdDevScaled = 0n;
      cvBps = exactSum > 0n ? 0 : null;
    }
  }

  // Split-half trend (exact BigInt)
  let firstHalfMeanScaled: bigint | null = null;
  let secondHalfMeanScaled: bigint | null = null;
  let trendChangeBps: number | null = null;
  if (eligibleDailyValues.length >= thresholds.minClassificationDays) {
    const halfLen = Math.floor(eligibleDailyValues.length / 2);
    const first = eligibleDailyValues.slice(0, halfLen);
    const second = eligibleDailyValues.slice(eligibleDailyValues.length - halfLen);
    let sum1 = 0n;
    let sum2 = 0n;
    for (const v of first) sum1 += v;
    for (const v of second) sum2 += v;
    firstHalfMeanScaled = divideBigIntRounded(sum1, BigInt(halfLen), roundingMode);
    secondHalfMeanScaled = divideBigIntRounded(sum2, BigInt(halfLen), roundingMode);
    if (firstHalfMeanScaled > 0n) {
      trendChangeBps = Number(
        divideBigIntRounded(
          (secondHalfMeanScaled - firstHalfMeanScaled) * BASIS_POINTS_SCALE,
          firstHalfMeanScaled,
          roundingMode,
        ),
      );
    } else if (secondHalfMeanScaled === 0n) {
      trendChangeBps = 0;
    }
  }

  // Deterministic classification
  let classification: DemandClassification;
  let classificationReason: string;
  if (quality.hasUnreliableSources) {
    classification = DemandClassification.UnreliableEvidence;
    classificationReason = 'Source provenance contains unreliable conditions (conflicting, stale, missing, or unknown).';
  } else if (
    !allEligibleAreDaily ||
    eligibleDailyValues.length < thresholds.minClassificationDays ||
    quality.coverageRatioBps < thresholds.minCoverageRatioBps
  ) {
    classification = DemandClassification.InsufficientData;
    classificationReason = !allEligibleAreDaily
      ? 'Multi-day aggregated periods cannot be used for daily variability/trend classification.'
      : `Eligible observation days (${eligibleDailyValues.length}) or coverage (${quality.coverageRatioBps} bps) is below minimum threshold (${thresholds.minClassificationDays} days / ${thresholds.minCoverageRatioBps} bps).`;
  } else if (cvBps !== null && cvBps > thresholds.volatileCvThresholdBps) {
    classification = DemandClassification.Volatile;
    classificationReason = `Coefficient of variation (${cvBps} bps) exceeds volatileCvThresholdBps (${thresholds.volatileCvThresholdBps} bps).`;
  } else if (trendChangeBps !== null && trendChangeBps >= thresholds.trendChangeThresholdBps) {
    classification = DemandClassification.Increasing;
    classificationReason = `Second-half mean increased by ${trendChangeBps} bps (>= ${thresholds.trendChangeThresholdBps} bps).`;
  } else if (trendChangeBps !== null && trendChangeBps <= -thresholds.trendChangeThresholdBps) {
    classification = DemandClassification.Decreasing;
    classificationReason = `Second-half mean decreased by ${trendChangeBps} bps (<= -${thresholds.trendChangeThresholdBps} bps).`;
  } else if (
    firstHalfMeanScaled === 0n &&
    secondHalfMeanScaled !== null &&
    secondHalfMeanScaled > 0n
  ) {
    classification = DemandClassification.Increasing;
    classificationReason = 'Demand rose from zero baseline in first half to positive mean in second half.';
  } else {
    classification = DemandClassification.Stable;
    classificationReason = 'Demand variation and split-half delta remain within configured stability thresholds.';
  }

  const limitations: string[] = [
    'Derived strictly from caller-supplied historical demand observations (no live sales/invoice source exists).',
    'Missing and excluded periods are never converted to zero demand.',
    'Seasonality is not assessed without multi-cycle verified history.',
    `Rounding mode "${roundingMode}" applied to derived fractional scaled quantities (QUANTITY_SCALE = ${QUANTITY_SCALE}).`,
  ];
  if (!quality.isCompleteHistory) {
    limitations.push(`Incomplete window coverage: ${quality.coverageRatioBps / 100}% (${quality.missingDays} missing, ${quality.excludedDays} excluded day(s)).`);
  }
  if (!quality.isFreshnessVerified) {
    limitations.push('Freshness/future-date validation was unverified (no explicit referenceTime provided).');
  }
  if (!allEligibleAreDaily) {
    limitations.push('Contains multi-day aggregated observations; daily variability, weekly split, and trend are withheld.');
  }

  const profile: DemandProfile = deepFreeze({
    schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
    algorithmVersion: DEMAND_PROFILE_ALGORITHM_VERSION,
    evidenceId: evidence.evidenceId,
    tenantId: evidence.tenantId,
    productId: evidence.productId,
    warehouseId: evidence.warehouseId,
    baseUnitId: evidence.baseUnitId,
    observationWindow: evidence.observationWindow,
    roundingMode,
    isForecast: false,
    observedDemand: {
      totalObservedDemand,
      eligibleObservationDays,
      positiveDemandDays,
      explicitZeroDemandDays,
      averageDailyDemand,
      dailyPoints,
      weeklyBuckets,
    },
    estimatedDemand: null,
    missingPeriods: {
      periodCount: quality.missingPeriodCount,
      dayCount: quality.missingDays,
      ranges: missingRanges,
    },
    excludedPeriods: {
      periodCount: excludedEntries.length,
      dayCount: quality.excludedDays,
      entries: excludedEntries,
    },
    variability: {
      varianceMethod,
      standardDeviation: stdDevScaled !== null ? toNormalizedQty(stdDevScaled) : null,
      coefficientOfVariationBps: cvBps,
      minDailyDemand: minVal !== null ? toNormalizedQty(minVal) : null,
      maxDailyDemand: maxVal !== null ? toNormalizedQty(maxVal) : null,
    },
    trend: {
      firstHalfMean: firstHalfMeanScaled !== null ? toNormalizedQty(firstHalfMeanScaled) : null,
      secondHalfMean: secondHalfMeanScaled !== null ? toNormalizedQty(secondHalfMeanScaled) : null,
      changeBps: trendChangeBps,
      method: 'split_half_mean_delta',
    },
    coverage: {
      windowTotalDays: quality.windowTotalDays,
      eligibleDays: eligibleObservationDays,
      missingDays: quality.missingDays,
      excludedDays: quality.excludedDays,
      coverageRatioBps: quality.coverageRatioBps,
      isCompleteHistory: quality.isCompleteHistory,
    },
    classification,
    classificationReason,
    appliedThresholds: thresholds,
    seasonalityStatus: 'NOT_ASSESSED_INSUFFICIENT_HISTORY',
    quality,
    sourceRefIds: Object.keys(evidence.sourceProvenanceIndex),
    limitations,
    nonClaims: DEMAND_NON_CLAIMS,
  });

  return { ok: true, profile, quality };
}

// ---------------------------------------------------------------------------
// 3. Transparent Deterministic Baseline Forecasting (isForecast: true)
// ---------------------------------------------------------------------------

/**
 * Generate a strictly isolated, non-calibrated statistical baseline forecast
 * (`isForecast: true`) over verified daily caller-supplied historical demand.
 * Returns `INSUFFICIENT_DATA` / `UNRELIABLE_EVIDENCE` with empty estimates when
 * evidence does not meet policy requirements.
 */
export function generateDemandForecast(
  evidence: DemandEvidence,
  quality: DemandQualityAssessment,
  policy: DemandForecastPolicy,
): DemandForecastResult {
  const invalidResult = (code: DemandFindingCode, field: string, explanation: string): DemandForecastResult => {
    const f: DemandFinding = {
      code,
      severity: 'error',
      field,
      explanation,
      blocksCalculation: true,
      sourceRefId: null,
    };
    return {
      ok: false,
      forecast: null,
      quality: buildDemandQuality({
        evidenceId: evidence.evidenceId,
        rawFindings: [...quality.findings, f],
        windowTotalDays: quality.windowTotalDays,
        observedDays: quality.observedDays,
        explicitZeroDemandDays: quality.explicitZeroDemandDays,
        missingPeriodCount: quality.missingPeriodCount,
        missingDays: quality.missingDays,
        excludedPeriodCount: quality.excludedPeriodCount,
        excludedDays: quality.excludedDays,
        hasUnreliableSources: quality.hasUnreliableSources,
        isFreshnessVerified: quality.isFreshnessVerified,
      }),
    };
  };

  if (!isPlainObjectSafe(policy) || !VALID_FORECAST_METHODS.has(policy.method)) {
    return invalidResult(DemandFindingCode.InvalidForecastPolicy, 'policy.method', 'Unsupported or malformed forecast method.');
  }
  const roundingMode = policy.roundingMode ?? DemandRoundingMode.HalfUp;
  if (!VALID_ROUNDING_MODES.has(roundingMode)) {
    return invalidResult(DemandFindingCode.InvalidForecastPolicy, 'policy.roundingMode', `Invalid roundingMode "${String(roundingMode)}".`);
  }
  if (!Number.isInteger(policy.horizonDays) || policy.horizonDays < 1 || policy.horizonDays > MAX_FORECAST_HORIZON_DAYS) {
    return invalidResult(
      DemandFindingCode.InvalidForecastPolicy,
      'policy.horizonDays',
      `horizonDays must be an integer between 1 and ${MAX_FORECAST_HORIZON_DAYS}.`,
    );
  }
  const minCoverageRatioBps = policy.minCoverageRatioBps ?? 5_000;
  if (!Number.isInteger(minCoverageRatioBps) || minCoverageRatioBps < 0 || minCoverageRatioBps > 10_000) {
    return invalidResult(
      DemandFindingCode.InvalidForecastPolicy,
      'policy.minCoverageRatioBps',
      'minCoverageRatioBps must be an integer in [0, 10000].',
    );
  }

  // Validate method-specific explicit parameters (zero invented weights/alpha!)
  let requiredObs = 1;
  let algorithmVersion: DemandForecast['algorithmVersion'];
  let appliedParameters: Record<string, string | number | readonly number[]> = {};

  if (policy.method === DemandForecastMethod.SimpleMovingAverage) {
    if (!Number.isInteger(policy.windowSize) || policy.windowSize < 1 || policy.windowSize > MAX_DEMAND_WINDOW_DAYS) {
      return invalidResult(DemandFindingCode.InvalidForecastPolicy, 'policy.windowSize', 'SMA windowSize must be a positive integer.');
    }
    requiredObs = Math.max(policy.windowSize, policy.minObservations ?? policy.windowSize);
    algorithmVersion = DEMAND_FORECAST_ALGORITHM_VERSIONS.SIMPLE_MOVING_AVERAGE;
    appliedParameters = { windowSize: policy.windowSize, minObservations: requiredObs, minCoverageRatioBps };
  } else if (policy.method === DemandForecastMethod.WeightedMovingAverage) {
    if (!Number.isInteger(policy.windowSize) || policy.windowSize < 1 || policy.windowSize > MAX_DEMAND_WINDOW_DAYS) {
      return invalidResult(DemandFindingCode.InvalidForecastPolicy, 'policy.windowSize', 'WMA windowSize must be a positive integer.');
    }
    if (!Array.isArray(policy.weights) || policy.weights.length !== policy.windowSize) {
      return invalidResult(
        DemandFindingCode.InvalidForecastPolicy,
        'policy.weights',
        'WMA requires explicit weights array matching windowSize (no default weights invented).',
      );
    }
    let wSum = 0;
    for (let i = 0; i < policy.weights.length; i++) {
      const w = policy.weights[i];
      if (!Number.isInteger(w) || w <= 0) {
        return invalidResult(
          DemandFindingCode.InvalidForecastPolicy,
          `policy.weights[${i}]`,
          'Each WMA weight must be a strictly positive integer.',
        );
      }
      wSum += w;
    }
    if (!Number.isSafeInteger(wSum) || wSum <= 0) {
      return invalidResult(DemandFindingCode.InvalidForecastPolicy, 'policy.weights', 'Sum of WMA weights exceeds safe integer range.');
    }
    requiredObs = Math.max(policy.windowSize, policy.minObservations ?? policy.windowSize);
    algorithmVersion = DEMAND_FORECAST_ALGORITHM_VERSIONS.WEIGHTED_MOVING_AVERAGE;
    appliedParameters = {
      windowSize: policy.windowSize,
      weights: Object.freeze([...policy.weights]),
      weightSum: wSum,
      minObservations: requiredObs,
      minCoverageRatioBps,
    };
  } else {
    if (!Number.isInteger(policy.alphaBps) || policy.alphaBps < 1 || policy.alphaBps > 9_999) {
      return invalidResult(
        DemandFindingCode.InvalidForecastPolicy,
        'policy.alphaBps',
        'SES requires explicit alphaBps integer in [1, 9999] (no default alpha invented).',
      );
    }
    if (policy.initialization !== 'FIRST_OBSERVATION' && policy.initialization !== 'MEAN_OF_FIRST_WINDOW') {
      return invalidResult(
        DemandFindingCode.InvalidForecastPolicy,
        'policy.initialization',
        'SES requires explicit initialization mode ("FIRST_OBSERVATION" or "MEAN_OF_FIRST_WINDOW").',
      );
    }
    const initWin =
      policy.initialization === 'MEAN_OF_FIRST_WINDOW'
        ? policy.initWindowSize ?? 0
        : 1;
    if (
      policy.initialization === 'MEAN_OF_FIRST_WINDOW' &&
      (!Number.isInteger(initWin) || initWin < 1 || initWin > MAX_DEMAND_WINDOW_DAYS)
    ) {
      return invalidResult(
        DemandFindingCode.InvalidForecastPolicy,
        'policy.initWindowSize',
        'SES MEAN_OF_FIRST_WINDOW requires explicit positive integer initWindowSize.',
      );
    }
    requiredObs = Math.max(initWin, policy.minObservations ?? initWin);
    algorithmVersion = DEMAND_FORECAST_ALGORITHM_VERSIONS.EXPONENTIAL_SMOOTHING;
    appliedParameters = {
      alphaBps: policy.alphaBps,
      initialization: policy.initialization,
      initWindowSize: initWin,
      minObservations: requiredObs,
      minCoverageRatioBps,
    };
  }

  if (quality.status === 'INVALID' || !quality.isUsableForProfile) {
    return { ok: false, forecast: null, quality };
  }

  const baseLimitations: string[] = [
    'Caller-supplied baseline heuristic only — NOT a statistically validated prediction or live sales forecast.',
    'Confidence percentages are NOT calibrated (confidenceCalibration = "NOT_CALIBRATED").',
    'Missing and excluded observation periods are omitted (never imputed as zero).',
    'Seasonality, promotions, holidays, and stockout censoring are NOT modeled.',
    `Rounding mode "${roundingMode}" applied using exact BigInt arithmetic (QUANTITY_SCALE = ${QUANTITY_SCALE}).`,
  ];

  // Unreliable source provenance blocks forecast generation (never fabricates estimates)
  if (quality.hasUnreliableSources) {
    const forecast: DemandForecast = deepFreeze({
      schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
      method: policy.method,
      algorithmVersion,
      evidenceId: evidence.evidenceId,
      tenantId: evidence.tenantId,
      productId: evidence.productId,
      warehouseId: evidence.warehouseId,
      baseUnitId: evidence.baseUnitId,
      observationWindow: evidence.observationWindow,
      roundingMode,
      isForecast: true,
      isStatisticallyValidated: false,
      backtestStatus: 'NOT_BACKTESTED',
      confidenceCalibration: 'NOT_CALIBRATED',
      horizonDays: policy.horizonDays,
      status: 'UNRELIABLE_EVIDENCE',
      qualityQualification: 'UNRELIABLE_EVIDENCE',
      historicalCoverage: {
        windowTotalDays: quality.windowTotalDays,
        eligibleObservationDays: quality.eligibleObservationDays,
        missingDays: quality.missingDays,
        excludedDays: quality.excludedDays,
        coverageRatioBps: quality.coverageRatioBps,
        isCompleteHistory: quality.isCompleteHistory,
      },
      appliedParameters,
      pointEstimates: [],
      totalHorizonEstimate: null,
      sourceRefIds: Object.keys(evidence.sourceProvenanceIndex),
      quality,
      uncertaintyNote: 'Forecast withheld because source provenance contains unreliable evidence conditions.',
      limitations: baseLimitations,
      nonClaims: DEMAND_NON_CLAIMS,
    });
    return { ok: false, forecast, quality };
  }

  const { slots, allEligibleAreDaily } = expandToDailySlots(evidence);
  if (!allEligibleAreDaily) {
    return invalidResult(
      DemandFindingCode.NonDailyPeriodInForecast,
      'demandEvidence.observations',
      'Baseline daily forecasts require daily-resolution eligible observations (multi-day aggregates cannot be disambiguated).',
    );
  }

  const series: bigint[] = [];
  for (const s of slots) {
    if (
      (s.status === DemandPeriodStatus.Observed || s.status === DemandPeriodStatus.ZeroDemand) &&
      s.quantityScaled !== null
    ) {
      series.push(s.quantityScaled);
    }
  }

  if (series.length < requiredObs || quality.coverageRatioBps < minCoverageRatioBps) {
    const f: DemandFinding = {
      code: DemandFindingCode.InsufficientHistory,
      severity: 'error',
      field: 'demandEvidence.observations',
      explanation: `Eligible observations (${series.length}) or coverage (${quality.coverageRatioBps} bps) insufficient for forecast policy (requires >= ${requiredObs} obs and >= ${minCoverageRatioBps} bps).`,
      blocksCalculation: false,
      sourceRefId: null,
    };
    const insQuality = buildDemandQuality({
      evidenceId: evidence.evidenceId,
      rawFindings: [...quality.findings, f],
      windowTotalDays: quality.windowTotalDays,
      observedDays: quality.observedDays,
      explicitZeroDemandDays: quality.explicitZeroDemandDays,
      missingPeriodCount: quality.missingPeriodCount,
      missingDays: quality.missingDays,
      excludedPeriodCount: quality.excludedPeriodCount,
      excludedDays: quality.excludedDays,
      hasUnreliableSources: quality.hasUnreliableSources,
      isFreshnessVerified: quality.isFreshnessVerified,
    });
    const forecast: DemandForecast = deepFreeze({
      schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
      method: policy.method,
      algorithmVersion,
      evidenceId: evidence.evidenceId,
      tenantId: evidence.tenantId,
      productId: evidence.productId,
      warehouseId: evidence.warehouseId,
      baseUnitId: evidence.baseUnitId,
      observationWindow: evidence.observationWindow,
      roundingMode,
      isForecast: true,
      isStatisticallyValidated: false,
      backtestStatus: 'NOT_BACKTESTED',
      confidenceCalibration: 'NOT_CALIBRATED',
      horizonDays: policy.horizonDays,
      status: 'INSUFFICIENT_DATA',
      qualityQualification: 'INSUFFICIENT_DATA',
      historicalCoverage: {
        windowTotalDays: quality.windowTotalDays,
        eligibleObservationDays: quality.eligibleObservationDays,
        missingDays: quality.missingDays,
        excludedDays: quality.excludedDays,
        coverageRatioBps: quality.coverageRatioBps,
        isCompleteHistory: quality.isCompleteHistory,
      },
      appliedParameters,
      pointEstimates: [],
      totalHorizonEstimate: null,
      sourceRefIds: Object.keys(evidence.sourceProvenanceIndex),
      quality: insQuality,
      uncertaintyNote: 'Insufficient verified observation history; no artificial forecast generated.',
      limitations: baseLimitations,
      nonClaims: DEMAND_NON_CLAIMS,
    });
    return { ok: false, forecast, quality: insQuality };
  }

  // Exact BigInt baseline level computation
  let levelScaled: bigint;
  if (policy.method === DemandForecastMethod.SimpleMovingAverage) {
    const windowSlice = series.slice(series.length - policy.windowSize);
    let sum = 0n;
    for (const v of windowSlice) sum += v;
    levelScaled = divideBigIntRounded(sum, BigInt(policy.windowSize), roundingMode);
  } else if (policy.method === DemandForecastMethod.WeightedMovingAverage) {
    const windowSlice = series.slice(series.length - policy.windowSize);
    let wSum = 0n;
    let totalWeight = 0n;
    for (let i = 0; i < windowSlice.length; i++) {
      const w = BigInt(policy.weights[i]);
      wSum += windowSlice[i] * w;
      totalWeight += w;
    }
    levelScaled = divideBigIntRounded(wSum, totalWeight, roundingMode);
  } else {
    const alpha = BigInt(policy.alphaBps);
    const oneMinusAlpha = BASIS_POINTS_SCALE - alpha;
    let smoothed: bigint;
    let startIdx: number;
    if (policy.initialization === 'FIRST_OBSERVATION') {
      smoothed = series[0];
      startIdx = 1;
    } else {
      const k = policy.initWindowSize!;
      let initSum = 0n;
      for (let i = 0; i < k; i++) initSum += series[i];
      smoothed = divideBigIntRounded(initSum, BigInt(k), roundingMode);
      startIdx = k;
    }
    for (let i = startIdx; i < series.length; i++) {
      smoothed = divideBigIntRounded(
        alpha * series[i] + oneMinusAlpha * smoothed,
        BASIS_POINTS_SCALE,
        roundingMode,
      );
    }
    levelScaled = smoothed;
  }

  const levelNorm = toNormalizedQty(levelScaled);
  const totalHorizonScaled = levelScaled * BigInt(policy.horizonDays);
  const totalHorizonNorm = toNormalizedQty(totalHorizonScaled);
  if (!levelNorm || !totalHorizonNorm) {
    return invalidResult(
      DemandFindingCode.ArithmeticOverflow,
      'forecast.totalHorizonEstimate',
      'Forecast estimate exceeds MAX_INVENTORY_SCALED_QUANTITY.',
    );
  }

  const pointEstimates: DemandForecastPoint[] = [];
  for (let h = 1; h <= policy.horizonDays; h++) {
    pointEstimates.push({
      dayOffset: h,
      targetDate: addIsoDays(evidence.observationWindow.endDate, h),
      estimatedQuantity: levelNorm,
    });
  }

  const qualification: ForecastQualityQualification = quality.isCompleteHistory
    ? 'QUALIFIED_BASELINE'
    : 'LOW_COVERAGE_BASELINE';

  const forecast: DemandForecast = deepFreeze({
    schemaVersion: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
    method: policy.method,
    algorithmVersion,
    evidenceId: evidence.evidenceId,
    tenantId: evidence.tenantId,
    productId: evidence.productId,
    warehouseId: evidence.warehouseId,
    baseUnitId: evidence.baseUnitId,
    observationWindow: evidence.observationWindow,
    roundingMode,
    isForecast: true,
    isStatisticallyValidated: false,
    backtestStatus: 'NOT_BACKTESTED',
    confidenceCalibration: 'NOT_CALIBRATED',
    horizonDays: policy.horizonDays,
    status: 'GENERATED',
    qualityQualification: qualification,
    historicalCoverage: {
      windowTotalDays: quality.windowTotalDays,
      eligibleObservationDays: quality.eligibleObservationDays,
      missingDays: quality.missingDays,
      excludedDays: quality.excludedDays,
      coverageRatioBps: quality.coverageRatioBps,
      isCompleteHistory: quality.isCompleteHistory,
    },
    appliedParameters,
    pointEstimates,
    totalHorizonEstimate: totalHorizonNorm,
    sourceRefIds: Object.keys(evidence.sourceProvenanceIndex),
    quality,
    uncertaintyNote: quality.isCompleteHistory
      ? 'Flat baseline level projection with no calibrated prediction interval (NOT_CALIBRATED).'
      : 'Flat baseline level projection computed over incomplete historical coverage; uncertainty is unquantified (NOT_CALIBRATED).',
    limitations: quality.isCompleteHistory
      ? baseLimitations
      : [
          ...baseLimitations,
          `Incomplete historical coverage (${quality.coverageRatioBps / 100}%): ${quality.missingDays} missing, ${quality.excludedDays} excluded day(s).`,
        ],
    nonClaims: DEMAND_NON_CLAIMS,
  });

  return { ok: true, forecast, quality };
}

/** Produce a strictly JSON-safe object (zero raw BigInt values). */
export function serializeDemandOutputForJson<T extends DemandEvidence | DemandProfile | DemandForecast>(
  output: T,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(output)) as Record<string, unknown>;
}

/** Exact conversion helper reusing P3.8.2 quantity boundary. */
export { parseScaledQuantityFromEvidence, QUANTITY_SCALE_BIGINT };
