/**
 * P3.8.6 — Pure, Deterministic, Read-Only Dead Stock & Excess Inventory Intelligence.
 *
 * Strictly pure, deterministic, isomorphic (browser & Node.js safe),
 * non-mutating, DB-agnostic, and free of inventory posting, ledger mutation,
 * FEFO/expiry duplication, financial valuation, working-capital impact,
 * replenishment/disposal recommendations, or AI prediction logic.
 *
 * AUTHORITIES REUSED:
 * - `QUANTITY_SCALE`, `QUANTITY_SCALE_BIGINT`, `AiAuthorityLevel` (`src/shared/constants.ts`)
 * - `ScaledQuantity`, `scaledQuantityToString`, `serializeScaledQuantity` (`src/shared/quantity.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity`, `InventoryErrorCode` (`src/shared/inventory.ts`)
 * - `compareIsoDateOnly`, `diffIsoDateDays`, `resolveBusinessDateForTimezone`,
 *   `validateBatchIdentifierStrict`, `validateIsoDateOnly` (`src/shared/batchInventory.ts`)
 * - `EvidenceCondition` (`src/shared/planningContracts.ts`)
 * - P3.8.2 evidence primitives (`src/shared/inventoryEvidenceContracts.ts`)
 * - P3.8.3 demand contracts & exact BigInt rounding (`src/shared/demandIntelligence.ts`)
 * - P3.8.4 P3.6 availability source allowlist & `StockHealthAssessment` (`src/shared/stockHealthRisk.ts`)
 * - P3.8.5 `ExpiryRiskAssessment` reference (`src/shared/expiryBatchRisk.ts`)
 * - `TenantContext`, `TenantId` (`src/shared/security.ts`)
 * - `WarehouseAccessGrant` (`src/shared/securityTenantIsolationContracts.ts`)
 * - `ProductId` (`src/shared/catalogue.ts`), `UnitId` (`src/shared/catalogueTaxonomy.ts`), `WarehouseId` (`src/shared/warehouse.ts`)
 *
 * HARD BOUNDARIES:
 * - NEVER infers dead stock merely because current demand is zero, missing, or unavailable.
 * - Distinguishes verified historical inactivity from absent, incomplete, or unreliable movement history.
 * - NEVER infers excess inventory without verified available stock and an explicitly supported demand/coverage or cap basis.
 * - NEVER treats non-calibrated forecasts as verified demand.
 * - NEVER invents inactivity periods, slow-moving thresholds, excess thresholds, safety-stock rules, or coverage targets.
 * - NEVER duplicates stock availability, ledger, batch, reservation, FEFO, demand, or P3.8.5 expiry classification calculations.
 * - NEVER computes financial loss, valuation, or working-capital impact.
 * - Zero `Date.now()`, zero `Math.random()`, zero DB/network/filesystem/env access, zero mutation.
 */

import {
  compareIsoDateOnly,
  diffIsoDateDays,
  resolveBusinessDateForTimezone,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
} from './batchInventory.ts';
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
  EXPIRY_BATCH_RISK_SCHEMA_VERSION,
  type ExpiryDataQualityStatus,
  type ExpiryEvidenceConfidence,
  type ExpiryRiskAssessment,
  type ExpiryRiskSeverity,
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
  validateObservationWindow,
  type InventoryDataQuality,
  type InventoryDataQualitySeverity,
  type InventoryEvidenceSnapshot,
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
import {
  STOCK_HEALTH_RISK_SCHEMA_VERSION,
  TRUSTED_P36_AVAILABILITY_SOURCES,
  type P36AvailabilityAuthorityInput,
  type StockHealthAssessment,
} from './stockHealthRisk.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Versions, Constants & Status Types
// ---------------------------------------------------------------------------

export const DEAD_STOCK_EXCESS_SCHEMA_VERSION = 'p3.8.6.v1' as const;
export const DEAD_STOCK_EXCESS_ALGORITHM_VERSION = 'dead-stock-excess-v1' as const;

export const MAX_MOVEMENT_HISTORY_RECORDS = 50 as const;

/**
 * Explicitly trusted `sourceSystem` tags for caller-supplied historical
 * movement / outbound sales records. Untrusted or unverified sources are
 * excluded from verified inactivity claims.
 */
export const TRUSTED_MOVEMENT_HISTORY_SOURCES: ReadonlySet<string> = new Set([
  'verified_sales_history',
  'verified_outbound_history',
  'stock_ledger_projection',
]);

export type MovementHistorySemanticType =
  | 'verified_historical_sales_or_demand'
  | 'verified_outbound_movement';

export type DeadStockStatus =
  | 'POTENTIAL_DEAD_STOCK'
  | 'ACTIVE_MOVEMENT'
  | 'NO_STOCK_ON_HAND'
  | 'UNAVAILABLE_NO_AVAILABLE_STOCK'
  | 'ABSENT_MOVEMENT_HISTORY'
  | 'INCOMPLETE_MOVEMENT_HISTORY'
  | 'UNRELIABLE_EVIDENCE'
  | 'STALE_EVIDENCE'
  | 'UNCONFIGURED_POLICY'
  | 'INDETERMINATE';

export type SlowMovingStatus =
  | 'SLOW_MOVING'
  | 'NORMAL_MOVEMENT'
  | 'ZERO_MOVEMENT_SEE_DEAD_STOCK'
  | 'NO_STOCK_ON_HAND'
  | 'UNAVAILABLE_NO_AVAILABLE_STOCK'
  | 'ABSENT_MOVEMENT_HISTORY'
  | 'INSUFFICIENT_DEMAND_EVIDENCE'
  | 'UNRELIABLE_EVIDENCE'
  | 'STALE_EVIDENCE'
  | 'UNCONFIGURED_POLICY'
  | 'INDETERMINATE';

export type ExcessInventoryStatus =
  | 'POTENTIAL_EXCESS'
  | 'WITHIN_TARGET'
  | 'NO_STOCK_ON_HAND'
  | 'UNAVAILABLE_NO_AVAILABLE_STOCK'
  | 'UNAVAILABLE_NO_DEMAND_BASIS'
  | 'UNRELIABLE_EVIDENCE'
  | 'STALE_EVIDENCE'
  | 'UNCONFIGURED_POLICY'
  | 'INDETERMINATE';

export type MovementRiskSeverity =
  | 'HIGH'
  | 'MEDIUM'
  | 'LOW'
  | 'NONE'
  | 'UNCONFIGURED_POLICY'
  | 'INDETERMINATE';

export type MovementDataQualityStatus =
  | 'VALID'
  | 'QUALIFIED'
  | 'INSUFFICIENT_DATA'
  | 'STALE'
  | 'UNRELIABLE_EVIDENCE'
  | 'INVALID';

export type MovementEvidenceConfidence =
  | 'HIGH'
  | 'MODERATE'
  | 'LOW'
  | 'UNVERIFIED'
  | 'INVALID';

export type EvaluationDateSemantics =
  | 'date_only'
  | 'timestamp_resolved_to_timezone';

export type MovementAvailabilityBasis =
  | 'p36_authority_snapshot'
  | 'p382_evidence_p36_sourced'
  | 'p384_stock_health_assessment'
  | 'unavailable';

export type ExcessDemandBasis =
  | 'verified_caller_history_profile'
  | 'non_calibrated_baseline_forecast'
  | 'p384_stock_health_coverage'
  | 'none';

export enum InventoryMovementRiskFindingCode {
  MalformedInput = 'DSE_MALFORMED_INPUT',
  UnsafeObjectStructure = 'DSE_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'DSE_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'DSE_STRUCTURE_LIMIT_EXCEEDED',
  InvalidIdentifier = 'DSE_INVALID_IDENTIFIER',
  UntrustedTenantContext = 'DSE_UNTRUSTED_TENANT_CONTEXT',
  UnverifiableTenantIdentity = 'DSE_UNVERIFIABLE_TENANT_IDENTITY',
  CrossTenantEvidence = 'DSE_CROSS_TENANT_EVIDENCE',
  ProductMismatch = 'DSE_PRODUCT_MISMATCH',
  WarehouseMismatch = 'DSE_WAREHOUSE_MISMATCH',
  UnitMismatch = 'DSE_UNIT_MISMATCH',
  UnverifiableWarehouseReference = 'DSE_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'DSE_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  MissingEvaluationDate = 'DSE_MISSING_EVALUATION_DATE',
  InvalidEvaluationDate = 'DSE_INVALID_EVALUATION_DATE',
  ConflictingEvaluationDate = 'DSE_CONFLICTING_EVALUATION_DATE',
  InvalidTimezone = 'DSE_INVALID_TIMEZONE',
  InvalidTimestamp = 'DSE_INVALID_TIMESTAMP',
  FutureDatedEvidence = 'DSE_FUTURE_DATED_EVIDENCE',
  FreshnessUnverifiedNoReferenceTime = 'DSE_FRESHNESS_UNVERIFIED_NO_REF_TIME',
  MissingAvailabilityAuthority = 'DSE_MISSING_AVAILABILITY_AUTHORITY',
  UntrustedAvailabilityProvenance = 'DSE_UNTRUSTED_AVAILABILITY_PROVENANCE',
  InvalidAvailabilitySnapshot = 'DSE_INVALID_AVAILABILITY_SNAPSHOT',
  IncompleteAvailabilitySnapshot = 'DSE_INCOMPLETE_AVAILABILITY_SNAPSHOT',
  UnavailableStockQuantity = 'DSE_UNAVAILABLE_STOCK_QUANTITY',
  NegativeStockQuantity = 'DSE_NEGATIVE_STOCK_QUANTITY',
  StaleAvailabilityEvidence = 'DSE_STALE_AVAILABILITY_EVIDENCE',
  UnreliableAvailabilityEvidence = 'DSE_UNRELIABLE_AVAILABILITY_EVIDENCE',
  ExplicitZeroStock = 'DSE_EXPLICIT_ZERO_STOCK',
  AbsentMovementHistory = 'DSE_ABSENT_MOVEMENT_HISTORY',
  IncompleteMovementHistory = 'DSE_INCOMPLETE_MOVEMENT_HISTORY',
  UntrustedMovementSource = 'DSE_UNTRUSTED_MOVEMENT_SOURCE',
  InvalidMovementHistory = 'DSE_INVALID_MOVEMENT_HISTORY',
  StaleMovementHistory = 'DSE_STALE_MOVEMENT_HISTORY',
  UnreliableMovementHistory = 'DSE_UNRELIABLE_MOVEMENT_HISTORY',
  DuplicateMovementEvidence = 'DSE_DUPLICATE_MOVEMENT_EVIDENCE',
  ConflictingMovementEvidence = 'DSE_CONFLICTING_MOVEMENT_EVIDENCE',
  DemandZeroWithoutMovementHistory = 'DSE_DEMAND_ZERO_WITHOUT_MOVEMENT_HISTORY',
  MissingEligibleDemand = 'DSE_MISSING_ELIGIBLE_DEMAND',
  ZeroDemandRate = 'DSE_ZERO_DEMAND_RATE',
  NegativeDemandForbidden = 'DSE_NEGATIVE_DEMAND_FORBIDDEN',
  UnreliableDemandEvidence = 'DSE_UNRELIABLE_DEMAND_EVIDENCE',
  InsufficientDemandCoverage = 'DSE_INSUFFICIENT_DEMAND_COVERAGE',
  NonCalibratedForecastUsed = 'DSE_NON_CALIBRATED_FORECAST_USED',
  ForecastDisallowedByPolicy = 'DSE_FORECAST_DISALLOWED_BY_POLICY',
  InvalidPolicy = 'DSE_INVALID_POLICY',
  UnconfiguredDeadStockPolicy = 'DSE_UNCONFIGURED_DEAD_STOCK_POLICY',
  UnconfiguredSlowMovingPolicy = 'DSE_UNCONFIGURED_SLOW_MOVING_POLICY',
  UnconfiguredExcessPolicy = 'DSE_UNCONFIGURED_EXCESS_POLICY',
  PotentialDeadStockDetected = 'DSE_POTENTIAL_DEAD_STOCK_DETECTED',
  SlowMovingStockDetected = 'DSE_SLOW_MOVING_STOCK_DETECTED',
  PotentialExcessDetected = 'DSE_POTENTIAL_EXCESS_DETECTED',
  InvalidStockHealthReference = 'DSE_INVALID_STOCK_HEALTH_REFERENCE',
  InvalidExpiryReference = 'DSE_INVALID_EXPIRY_REFERENCE',
  ExpiryReferenceScopeMismatch = 'DSE_EXPIRY_REFERENCE_SCOPE_MISMATCH',
  ExpiryReferenceDateMismatch = 'DSE_EXPIRY_REFERENCE_DATE_MISMATCH',
  ConflictingInputs = 'DSE_CONFLICTING_INPUTS',
  ArithmeticOverflow = 'DSE_ARITHMETIC_OVERFLOW',
}

export interface InventoryMovementRiskFinding {
  readonly code: InventoryMovementRiskFindingCode;
  readonly severity: InventoryDataQualitySeverity;
  readonly field: string;
  readonly explanation: string;
  readonly blocksAssessment: boolean;
  readonly sourceRefId: string | null;
}

export interface DeadStockExcessNonClaims {
  readonly isInventoryAuthority: false;
  readonly isAvailabilityCalculator: false;
  readonly isDemandEngine: false;
  readonly isExpiryClassifier: false;
  readonly isFinancialValuation: false;
  readonly isWorkingCapitalImpact: false;
  readonly isReplenishmentRecommendation: false;
  readonly isDisposalRecommendation: false;
  readonly isPersisted: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const DEAD_STOCK_EXCESS_NON_CLAIMS: DeadStockExcessNonClaims = Object.freeze({
  isInventoryAuthority: false,
  isAvailabilityCalculator: false,
  isDemandEngine: false,
  isExpiryClassifier: false,
  isFinancialValuation: false,
  isWorkingCapitalImpact: false,
  isReplenishmentRecommendation: false,
  isDisposalRecommendation: false,
  isPersisted: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Input & Policy Contracts
// ---------------------------------------------------------------------------

export interface MovementHistorySourceInput {
  readonly sourceRefId: string;
  readonly sourceSystem: string;
  readonly sourceRevision?: string | null;
  readonly tenantId: TenantId;
  readonly observedAt: string;
  readonly condition: EvidenceCondition;
}

export interface MovementHistoryEvidenceInput {
  readonly recordId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId?: UnitId | null;
  readonly availabilityState: EvidenceAvailabilityState;
  readonly semanticType?: MovementHistorySemanticType | null;
  readonly observationWindow?: ObservationWindow | null;
  /** Last verified outbound/sales movement date (`YYYY-MM-DD`), or `null` if none in window. */
  readonly lastMovementDate?: string | null;
  /** Explicit scaled integer string (QUANTITY_SCALE = 1000) for outbound movement quantity in window. */
  readonly outboundQuantityInWindow?: {
    readonly scaledInteger: string;
    readonly scale: typeof QUANTITY_SCALE;
  } | null;
  /** Explicit non-negative integer count of outbound movements in window. */
  readonly movementCountInWindow?: number | null;
  /** Explicit flag indicating zero unobserved gaps over `observationWindow`. */
  readonly hasCompleteHistory?: boolean | null;
  readonly source?: MovementHistorySourceInput | null;
  readonly note?: string | null;
}

export interface DeadStockExcessPolicy {
  readonly policyId: string;
  readonly policyVersion: string;
  /**
   * Explicit dead-stock inactivity threshold in positive integer calendar days.
   * Must be `null` when unconfigured — ZERO invented defaults.
   */
  readonly deadStockInactivityThresholdDays: number | null;
  /**
   * Optional slow-moving inactivity threshold in positive integer calendar days.
   * Must be strictly less than `deadStockInactivityThresholdDays` when both are set.
   */
  readonly slowMovingInactivityThresholdDays?: number | null;
  /**
   * Optional slow-moving daily velocity ceiling (scaled integer string, QUANTITY_SCALE = 1000).
   */
  readonly slowMovingMaxDailyVelocityScaled?: string | null;
  /**
   * Optional minimum verified window span in days required before flagging slow-moving velocity.
   */
  readonly slowMovingMinWindowDays?: number | null;
  /**
   * Optional excess coverage threshold in positive scaled days (QUANTITY_SCALE = 1000).
   * Must be `null` when unconfigured — ZERO invented defaults.
   */
  readonly excessCoverageThresholdDaysScaled?: string | null;
  /**
   * Optional explicit maximum stock quantity cap (scaled integer string >= 0, QUANTITY_SCALE = 1000).
   */
  readonly excessQuantityCapScaled?: string | null;
  /** Explicit minimum demand coverage ratio in basis points (0..10000). */
  readonly minDemandCoverageRatioBps?: number | null;
  /** Explicit opt-in required to use non-calibrated P3.8.3 baseline forecasts for excess/velocity (default: false). */
  readonly allowNonCalibratedForecastForExcess?: boolean;
  /** Deterministic BigInt rounding mode reused from P3.8.3 (default: HALF_UP). */
  readonly roundingMode?: DemandRoundingMode;
  /** Optional explicit freshness max age (ms) evaluated against explicit referenceTime. */
  readonly maxEvidenceAgeMs?: number | null;
}

export interface DeadStockExcessEvaluationInput {
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId?: UnitId | null;
  /** Explicit date-only `YYYY-MM-DD` evaluation date (never system clock). */
  readonly evaluationDate?: string | null;
  /** Alternative explicit instant + IANA timezone (resolved via P3.4 helper). */
  readonly evaluationTime?: {
    readonly instantIso: string;
    readonly timezone: string;
  } | null;
  /** Option A: Direct structural P3.6 availability snapshot (read-only). */
  readonly p36AvailabilitySnapshot?: P36AvailabilityAuthorityInput | null;
  /** Option B: Validated P3.8.2 evidence snapshot explicitly sourced from P3.6 authority. */
  readonly inventoryEvidence?: {
    readonly snapshot: InventoryEvidenceSnapshot;
    readonly quality: InventoryDataQuality;
  } | null;
  /** Optional validated P3.8.4 stock health assessment (reused read-only without recomputing coverage). */
  readonly stockHealthAssessment?: StockHealthAssessment | null;
  /** Optional explicit verified historical movement/sales record. */
  readonly movementHistory?: MovementHistoryEvidenceInput | null;
  /** Optional array of movement history records (used to detect duplicates/conflicts deterministically). */
  readonly movementHistoryRecords?: readonly MovementHistoryEvidenceInput[];
  /** Optional descriptive P3.8.3 demand profile (isForecast: false). */
  readonly demandProfile?: DemandProfile | null;
  /** Optional non-calibrated P3.8.3 baseline forecast (isForecast: true). */
  readonly demandForecast?: DemandForecast | null;
  /** Optional P3.8.5 expiry risk assessment (reused read-only; ZERO duplicate expiry logic). */
  readonly expiryRiskAssessment?: ExpiryRiskAssessment | null;
  /** Explicit caller-supplied policy; null/undefined preserves UNCONFIGURED_POLICY. */
  readonly policy?: DeadStockExcessPolicy | null;
}

export interface DeadStockExcessEvaluationOptions {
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

export interface ScaledDaysValue {
  readonly scaledInteger: string;
  readonly scale: typeof QUANTITY_SCALE;
  readonly decimalString: string;
  readonly wholeDaysFloor: string;
  readonly isEstimate: true;
}

export interface DeadStockAssessment {
  readonly schemaVersion: typeof DEAD_STOCK_EXCESS_SCHEMA_VERSION;
  readonly status: DeadStockStatus;
  readonly riskSeverity: MovementRiskSeverity;
  readonly dataQualityStatus: MovementDataQualityStatus;
  readonly evidenceConfidence: MovementEvidenceConfidence;
  readonly isVerifiedInactivity: boolean;
  /** Hard invariant: dead stock is never inferred solely from zero/missing demand. */
  readonly isAssumedDeadFromZeroDemand: false;
  readonly inactivityBasis:
    | 'verified_last_movement_date'
    | 'verified_zero_movement_full_window'
    | 'none';
  readonly daysSinceLastMovement: number | null;
  readonly verifiedInactiveWindowDays: number | null;
  readonly lastMovementDate: string | null;
  readonly observationWindow: ObservationWindow | null;
  readonly outboundQuantityInWindow: NormalizedEvidenceQuantity | null;
  readonly movementCountInWindow: number | null;
  readonly movementSemanticType: MovementHistorySemanticType | null;
  readonly availableQuantity: NormalizedEvidenceQuantity | null;
  readonly appliedInactivityThresholdDays: number | null;
  readonly sourceRefIds: readonly string[];
  readonly rationale: string;
}

export interface SlowMovingStockAssessment {
  readonly schemaVersion: typeof DEAD_STOCK_EXCESS_SCHEMA_VERSION;
  readonly status: SlowMovingStatus;
  readonly riskSeverity: MovementRiskSeverity;
  readonly dataQualityStatus: MovementDataQualityStatus;
  readonly evidenceConfidence: MovementEvidenceConfidence;
  readonly assessmentBasis:
    | 'verified_movement_inactivity_band'
    | 'verified_daily_demand_velocity'
    | 'both_inactivity_and_velocity'
    | 'non_calibrated_forecast_velocity'
    | 'none';
  readonly daysSinceLastMovement: number | null;
  readonly dailyVelocityRate: NormalizedEvidenceQuantity | null;
  readonly isVelocityFromForecast: boolean;
  readonly isForecastCalibrated: false;
  readonly appliedSlowMovingInactivityDays: number | null;
  readonly appliedMaxDailyVelocity: NormalizedEvidenceQuantity | null;
  readonly sourceRefIds: readonly string[];
  readonly rationale: string;
}

export interface ExcessInventoryAssessment {
  readonly schemaVersion: typeof DEAD_STOCK_EXCESS_SCHEMA_VERSION;
  readonly status: ExcessInventoryStatus;
  readonly riskSeverity: MovementRiskSeverity;
  readonly dataQualityStatus: MovementDataQualityStatus;
  readonly evidenceConfidence: MovementEvidenceConfidence;
  readonly excessBasis:
    | 'coverage_threshold'
    | 'quantity_cap'
    | 'both_coverage_and_quantity_cap'
    | 'none';
  readonly availabilityBasis: MovementAvailabilityBasis;
  readonly availableQuantity: NormalizedEvidenceQuantity | null;
  readonly demandBasis: ExcessDemandBasis;
  readonly dailyDemandRate: NormalizedEvidenceQuantity | null;
  readonly isDemandForecast: boolean;
  readonly isDemandCalibrated: false;
  readonly estimatedDaysOfCoverage: ScaledDaysValue | null;
  readonly targetCoverageThresholdDays: {
    readonly scaledInteger: string;
    readonly scale: typeof QUANTITY_SCALE;
    readonly decimalString: string;
  } | null;
  readonly targetMaxStockQuantity: NormalizedEvidenceQuantity | null;
  readonly excessQuantityByCoverage: NormalizedEvidenceQuantity | null;
  readonly excessQuantityByCap: NormalizedEvidenceQuantity | null;
  readonly estimatedExcessQuantity: NormalizedEvidenceQuantity | null;
  readonly roundingMode: DemandRoundingMode;
  readonly sourceRefIds: readonly string[];
  readonly rationale: string;
}

export interface DeadStockExcessExpiryReference {
  readonly status: 'ATTACHED' | 'NOT_PROVIDED' | 'SCOPE_MISMATCH' | 'INVALID_REFERENCE';
  readonly assessmentId: string | null;
  readonly schemaVersion: typeof EXPIRY_BATCH_RISK_SCHEMA_VERSION | null;
  readonly evaluationBusinessDate: string | null;
  readonly overallRiskSeverity: ExpiryRiskSeverity | null;
  readonly overallDataQualityStatus: ExpiryDataQualityStatus | null;
  readonly overallEvidenceConfidence: ExpiryEvidenceConfidence | null;
  readonly expiredBatchCount: number | null;
  readonly criticalNearExpiryBatchCount: number | null;
  readonly expiringSoonBatchCount: number | null;
  readonly unknownExpiryBatchCount: number | null;
  readonly hasUnquantifiedRiskBatches: boolean | null;
  /** Always true: P3.8.5 expiry findings are reused without duplicate calculation. */
  readonly isReusedWithoutRecalculation: true;
}

export interface DeadStockExcessAssessment {
  readonly schemaVersion: typeof DEAD_STOCK_EXCESS_SCHEMA_VERSION;
  readonly algorithmVersion: typeof DEAD_STOCK_EXCESS_ALGORITHM_VERSION;
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId | null;
  readonly evaluationBusinessDate: string;
  readonly dateSemantics: EvaluationDateSemantics;
  readonly evaluationTimezone: string | null;
  readonly policyStatus: 'CONFIGURED' | 'PARTIAL_UNCONFIGURED' | 'UNCONFIGURED' | 'INVALID';
  readonly appliedPolicyRef: {
    readonly policyId: string;
    readonly policyVersion: string;
    readonly deadStockInactivityThresholdDays: number | null;
    readonly slowMovingInactivityThresholdDays: number | null;
    readonly slowMovingMaxDailyVelocityScaled: string | null;
    readonly slowMovingMinWindowDays: number | null;
    readonly excessCoverageThresholdDaysScaled: string | null;
    readonly excessQuantityCapScaled: string | null;
    readonly minDemandCoverageRatioBps: number | null;
    readonly allowNonCalibratedForecastForExcess: boolean;
    readonly roundingMode: DemandRoundingMode;
    readonly maxEvidenceAgeMs: number | null;
  } | null;
  readonly overallRiskSeverity: MovementRiskSeverity;
  readonly overallDataQualityStatus: MovementDataQualityStatus;
  readonly overallEvidenceConfidence: MovementEvidenceConfidence;
  readonly deadStock: DeadStockAssessment;
  readonly slowMoving: SlowMovingStockAssessment;
  readonly excessInventory: ExcessInventoryAssessment;
  readonly expiryReference: DeadStockExcessExpiryReference;
  readonly sourceProvenance: {
    readonly availabilitySourceRefId: string | null;
    readonly availabilitySourceSystem: string | null;
    readonly availabilityObservedAtUtc: string | null;
    readonly movementSourceRefIds: readonly string[];
    readonly demandEvidenceId: string | null;
    readonly demandSourceRefIds: readonly string[];
    readonly demandAlgorithmVersion: string | null;
    readonly forecastConfidenceCalibration: 'NOT_CALIBRATED' | null;
    readonly stockHealthAssessmentId: string | null;
    readonly expiryRiskAssessmentId: string | null;
  };
  readonly severityCounts: Readonly<Record<InventoryDataQualitySeverity, number>>;
  readonly findings: readonly InventoryMovementRiskFinding[];
  readonly truncatedFindingCount: number;
  readonly limitations: readonly string[];
  readonly nonClaims: DeadStockExcessNonClaims;
}

export interface DeadStockExcessEvaluationResult {
  readonly ok: boolean;
  readonly assessment: DeadStockExcessAssessment | null;
  readonly overallDataQualityStatus: MovementDataQualityStatus;
  readonly overallEvidenceConfidence: MovementEvidenceConfidence;
  readonly findings: readonly InventoryMovementRiskFinding[];
  readonly truncatedFindingCount: number;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (No Floats, No Getters, No Mutation, No Date.now())
// ---------------------------------------------------------------------------

const VALID_ROUNDING_MODES: ReadonlySet<string> = new Set(Object.values(DemandRoundingMode));
const VALID_EVIDENCE_CONDITIONS: ReadonlySet<string> = new Set(Object.values(EvidenceCondition));
const VALID_AVAILABILITY_STATES: ReadonlySet<string> = new Set(Object.values(EvidenceAvailabilityState));
const VALID_MOVEMENT_SEMANTICS: ReadonlySet<string> = new Set<string>([
  'verified_historical_sales_or_demand',
  'verified_outbound_movement',
]);
const SAFE_TIMEZONE_RE = /^[A-Za-z0-9_+\-/]{1,64}$/;

const SEVERITY_RANK: Readonly<Record<InventoryDataQualitySeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

const RISK_SEVERITY_RANK: Readonly<Record<MovementRiskSeverity, number>> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
  INDETERMINATE: 3,
  UNCONFIGURED_POLICY: 4,
  NONE: 5,
};

const QUALITY_STATUS_RANK: Readonly<Record<MovementDataQualityStatus, number>> = {
  INVALID: 0,
  UNRELIABLE_EVIDENCE: 1,
  STALE: 2,
  INSUFFICIENT_DATA: 3,
  QUALIFIED: 4,
  VALID: 5,
};

const CONFIDENCE_RANK: Readonly<Record<MovementEvidenceConfidence, number>> = {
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
  findings: InventoryMovementRiskFinding[],
  activeStack = new WeakSet<object>(),
): void {
  if (value === null || typeof value !== 'object') return;
  const obj = value as object;
  if (activeStack.has(obj)) {
    findings.push({
      code: InventoryMovementRiskFindingCode.UnsafeObjectStructure,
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
      code: InventoryMovementRiskFindingCode.StructureLimitExceeded,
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
      code: InventoryMovementRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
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
          code: InventoryMovementRiskFindingCode.StructureLimitExceeded,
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
            code: InventoryMovementRiskFindingCode.UnsafeObjectStructure,
            severity: 'critical',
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
        code: InventoryMovementRiskFindingCode.UnsafeObjectStructure,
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
        code: InventoryMovementRiskFindingCode.StructureLimitExceeded,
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
          code: InventoryMovementRiskFindingCode.PrototypePollutionKey,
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
          code: InventoryMovementRiskFindingCode.UnsafeObjectStructure,
          severity: 'critical',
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
    // Allow immutable shared singletons (e.g. DEMAND_NON_CLAIMS) while still blocking cycles.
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

function toScaledDaysValue(scaledDays: bigint): ScaledDaysValue | null {
  if (scaledDays < 0n || scaledDays > MAX_INVENTORY_SCALED_QUANTITY) return null;
  const scaled = scaledDays as ScaledQuantity;
  return Object.freeze({
    scaledInteger: serializeScaledQuantity(scaled),
    scale: QUANTITY_SCALE,
    decimalString: scaledQuantityToString(scaled),
    wholeDaysFloor: (scaledDays / QUANTITY_SCALE_BIGINT).toString(),
    isEstimate: true,
  });
}

function worstRisk(values: readonly MovementRiskSeverity[]): MovementRiskSeverity {
  let best: MovementRiskSeverity = 'NONE';
  for (const v of values) {
    if (RISK_SEVERITY_RANK[v] < RISK_SEVERITY_RANK[best]) best = v;
  }
  return best;
}

function worstQuality(values: readonly MovementDataQualityStatus[]): MovementDataQualityStatus {
  let best: MovementDataQualityStatus = 'VALID';
  for (const v of values) {
    if (QUALITY_STATUS_RANK[v] < QUALITY_STATUS_RANK[best]) best = v;
  }
  return best;
}

function worstConfidence(values: readonly MovementEvidenceConfidence[]): MovementEvidenceConfidence {
  let best: MovementEvidenceConfidence = 'HIGH';
  for (const v of values) {
    if (CONFIDENCE_RANK[v] < CONFIDENCE_RANK[best]) best = v;
  }
  return best;
}

function sortAndCapFindings(
  rawFindings: readonly InventoryMovementRiskFinding[],
): { readonly findings: readonly InventoryMovementRiskFinding[]; readonly truncatedCount: number } {
  const dedup = new Map<string, InventoryMovementRiskFinding>();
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

function countSeverities(
  rawFindings: readonly InventoryMovementRiskFinding[],
): Record<InventoryDataQualitySeverity, number> {
  const counts = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const f of rawFindings) counts[f.severity]++;
  return counts;
}

function validatePositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Number.isSafeInteger(value) && value >= 1;
}

function validateNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Number.isSafeInteger(value) && value >= 0;
}

function checkTimezoneValid(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !SAFE_TIMEZONE_RE.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function parseScaledQtyObj(
  raw: unknown,
  fieldName: string,
): { readonly valid: true; readonly value: bigint } | { readonly valid: false; readonly message: string } {
  if (!isPlainObjectSafe(raw)) {
    return { valid: false, message: `${fieldName} must be a plain object { scaledInteger: string, scale: 1000 }.` };
  }
  const scaleProp = readOwnDataProp(raw, 'scale').value;
  const intProp = readOwnDataProp(raw, 'scaledInteger').value;
  if (scaleProp !== QUANTITY_SCALE) {
    return { valid: false, message: `${fieldName}.scale must equal ${QUANTITY_SCALE}.` };
  }
  const parsed = parseInventoryScaledQuantity(intProp, {
    allowNegative: false,
    fieldName: `${fieldName}.scaledInteger`,
  });
  if (!parsed.valid) {
    return { valid: false, message: parsed.message };
  }
  return { valid: true, value: parsed.value };
}

function isObjectRecordEqual(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(canonicalizeForCompare(a)) === JSON.stringify(canonicalizeForCompare(b));
  } catch {
    return false;
  }
}

function canonicalizeForCompare(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalizeForCompare);
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) {
    sorted[k] = canonicalizeForCompare(obj[k]);
  }
  return sorted;
}

// ---------------------------------------------------------------------------
// Internal Policy & Component Parsers
// ---------------------------------------------------------------------------

interface ParsedPolicy {
  readonly status: 'CONFIGURED' | 'PARTIAL_UNCONFIGURED' | 'UNCONFIGURED' | 'INVALID';
  readonly policyId: string | null;
  readonly policyVersion: string | null;
  readonly deadStockInactivityThresholdDays: number | null;
  readonly slowMovingInactivityThresholdDays: number | null;
  readonly slowMovingMaxDailyVelocityScaled: bigint | null;
  readonly slowMovingMinWindowDays: number | null;
  readonly excessCoverageThresholdDaysScaled: bigint | null;
  readonly excessQuantityCapScaled: bigint | null;
  readonly minDemandCoverageRatioBps: number | null;
  readonly allowNonCalibratedForecastForExcess: boolean;
  readonly roundingMode: DemandRoundingMode;
  readonly maxEvidenceAgeMs: number | null;
}

function parsePolicy(
  rawPolicy: unknown,
  findings: InventoryMovementRiskFinding[],
): ParsedPolicy {
  const empty: ParsedPolicy = {
    status: 'UNCONFIGURED',
    policyId: null,
    policyVersion: null,
    deadStockInactivityThresholdDays: null,
    slowMovingInactivityThresholdDays: null,
    slowMovingMaxDailyVelocityScaled: null,
    slowMovingMinWindowDays: null,
    excessCoverageThresholdDaysScaled: null,
    excessQuantityCapScaled: null,
    minDemandCoverageRatioBps: null,
    allowNonCalibratedForecastForExcess: false,
    roundingMode: DemandRoundingMode.HalfUp,
    maxEvidenceAgeMs: null,
  };

  if (rawPolicy === undefined || rawPolicy === null) {
    return empty;
  }
  if (!isPlainObjectSafe(rawPolicy)) {
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidPolicy,
      severity: 'error',
      field: 'policy',
      explanation: 'policy must be a plain object when provided.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return { ...empty, status: 'INVALID' };
  }

  let invalid = false;
  const pIdRes = validateBatchIdentifierStrict(readOwnDataProp(rawPolicy, 'policyId').value, 'policy.policyId');
  if (!pIdRes.valid) {
    invalid = true;
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidPolicy,
      severity: 'error',
      field: 'policy.policyId',
      explanation: pIdRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }
  const pVerRes = validateBatchIdentifierStrict(
    readOwnDataProp(rawPolicy, 'policyVersion').value,
    'policy.policyVersion',
  );
  if (!pVerRes.valid) {
    invalid = true;
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidPolicy,
      severity: 'error',
      field: 'policy.policyVersion',
      explanation: pVerRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const rawDeadDays = readOwnDataProp(rawPolicy, 'deadStockInactivityThresholdDays').value;
  let deadStockInactivityThresholdDays: number | null = null;
  if (rawDeadDays !== null && rawDeadDays !== undefined) {
    if (!validatePositiveInt(rawDeadDays)) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.deadStockInactivityThresholdDays',
        explanation: 'deadStockInactivityThresholdDays must be a positive safe integer (>= 1) or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      deadStockInactivityThresholdDays = rawDeadDays;
    }
  }

  const rawSlowDays = readOwnDataProp(rawPolicy, 'slowMovingInactivityThresholdDays').value;
  let slowMovingInactivityThresholdDays: number | null = null;
  if (rawSlowDays !== null && rawSlowDays !== undefined) {
    if (!validatePositiveInt(rawSlowDays)) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.slowMovingInactivityThresholdDays',
        explanation: 'slowMovingInactivityThresholdDays must be a positive safe integer (>= 1) or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      slowMovingInactivityThresholdDays = rawSlowDays;
    }
  }

  if (
    deadStockInactivityThresholdDays !== null &&
    slowMovingInactivityThresholdDays !== null &&
    slowMovingInactivityThresholdDays >= deadStockInactivityThresholdDays
  ) {
    invalid = true;
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidPolicy,
      severity: 'error',
      field: 'policy.slowMovingInactivityThresholdDays',
      explanation:
        `slowMovingInactivityThresholdDays (${slowMovingInactivityThresholdDays}) must be strictly less than ` +
        `deadStockInactivityThresholdDays (${deadStockInactivityThresholdDays}).`,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const rawSlowVel = readOwnDataProp(rawPolicy, 'slowMovingMaxDailyVelocityScaled').value;
  let slowMovingMaxDailyVelocityScaled: bigint | null = null;
  if (rawSlowVel !== null && rawSlowVel !== undefined) {
    const parsed = parseInventoryScaledQuantity(rawSlowVel, {
      allowNegative: false,
      fieldName: 'policy.slowMovingMaxDailyVelocityScaled',
    });
    if (!parsed.valid) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.slowMovingMaxDailyVelocityScaled',
        explanation: parsed.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      slowMovingMaxDailyVelocityScaled = parsed.value;
    }
  }

  const rawSlowMinWin = readOwnDataProp(rawPolicy, 'slowMovingMinWindowDays').value;
  let slowMovingMinWindowDays: number | null = null;
  if (rawSlowMinWin !== null && rawSlowMinWin !== undefined) {
    if (!validatePositiveInt(rawSlowMinWin)) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.slowMovingMinWindowDays',
        explanation: 'slowMovingMinWindowDays must be a positive safe integer (>= 1) or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      slowMovingMinWindowDays = rawSlowMinWin;
    }
  }

  const rawExcessDays = readOwnDataProp(rawPolicy, 'excessCoverageThresholdDaysScaled').value;
  let excessCoverageThresholdDaysScaled: bigint | null = null;
  if (rawExcessDays !== null && rawExcessDays !== undefined) {
    const parsed = parseInventoryScaledQuantity(rawExcessDays, {
      allowNegative: false,
      fieldName: 'policy.excessCoverageThresholdDaysScaled',
    });
    if (!parsed.valid || parsed.value <= 0n) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.excessCoverageThresholdDaysScaled',
        explanation: !parsed.valid
          ? parsed.message
          : 'excessCoverageThresholdDaysScaled must be strictly greater than zero.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      excessCoverageThresholdDaysScaled = parsed.value;
    }
  }

  const rawExcessCap = readOwnDataProp(rawPolicy, 'excessQuantityCapScaled').value;
  let excessQuantityCapScaled: bigint | null = null;
  if (rawExcessCap !== null && rawExcessCap !== undefined) {
    const parsed = parseInventoryScaledQuantity(rawExcessCap, {
      allowNegative: false,
      fieldName: 'policy.excessQuantityCapScaled',
    });
    if (!parsed.valid) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.excessQuantityCapScaled',
        explanation: parsed.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      excessQuantityCapScaled = parsed.value;
    }
  }

  const rawMinCov = readOwnDataProp(rawPolicy, 'minDemandCoverageRatioBps').value;
  let minDemandCoverageRatioBps: number | null = null;
  if (rawMinCov !== null && rawMinCov !== undefined) {
    if (!validateNonNegativeInt(rawMinCov) || rawMinCov > 10_000) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.minDemandCoverageRatioBps',
        explanation: 'minDemandCoverageRatioBps must be an integer between 0 and 10000.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      minDemandCoverageRatioBps = rawMinCov;
    }
  }

  const rawAllowForecast = readOwnDataProp(rawPolicy, 'allowNonCalibratedForecastForExcess').value;
  if (rawAllowForecast !== undefined && typeof rawAllowForecast !== 'boolean') {
    invalid = true;
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidPolicy,
      severity: 'error',
      field: 'policy.allowNonCalibratedForecastForExcess',
      explanation: 'allowNonCalibratedForecastForExcess must be a boolean when provided.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  }
  const allowNonCalibratedForecastForExcess = rawAllowForecast === true;

  const rawRounding = readOwnDataProp(rawPolicy, 'roundingMode').value;
  let roundingMode = DemandRoundingMode.HalfUp;
  if (rawRounding !== undefined) {
    if (typeof rawRounding !== 'string' || !VALID_ROUNDING_MODES.has(rawRounding)) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.roundingMode',
        explanation: `Unsupported roundingMode "${String(rawRounding)}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      roundingMode = rawRounding as DemandRoundingMode;
    }
  }

  const rawMaxAge = readOwnDataProp(rawPolicy, 'maxEvidenceAgeMs').value;
  let maxEvidenceAgeMs: number | null = null;
  if (rawMaxAge !== null && rawMaxAge !== undefined) {
    if (typeof rawMaxAge !== 'number' || !Number.isFinite(rawMaxAge) || rawMaxAge < 0) {
      invalid = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidPolicy,
        severity: 'error',
        field: 'policy.maxEvidenceAgeMs',
        explanation: 'maxEvidenceAgeMs must be a finite non-negative number or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      maxEvidenceAgeMs = rawMaxAge;
    }
  }

  if (invalid) {
    return { ...empty, status: 'INVALID' };
  }

  const hasDead = deadStockInactivityThresholdDays !== null;
  const hasSlow = slowMovingInactivityThresholdDays !== null || slowMovingMaxDailyVelocityScaled !== null;
  const hasExcess = excessCoverageThresholdDaysScaled !== null || excessQuantityCapScaled !== null;
  const status =
    hasDead && hasSlow && hasExcess
      ? 'CONFIGURED'
      : hasDead || hasSlow || hasExcess
        ? 'PARTIAL_UNCONFIGURED'
        : 'UNCONFIGURED';

  return {
    status,
    policyId: pIdRes.valid ? pIdRes.value : null,
    policyVersion: pVerRes.valid ? pVerRes.value : null,
    deadStockInactivityThresholdDays,
    slowMovingInactivityThresholdDays,
    slowMovingMaxDailyVelocityScaled,
    slowMovingMinWindowDays,
    excessCoverageThresholdDaysScaled,
    excessQuantityCapScaled,
    minDemandCoverageRatioBps,
    allowNonCalibratedForecastForExcess,
    roundingMode,
    maxEvidenceAgeMs,
  };
}

// ---------------------------------------------------------------------------
// Primary Pure Engine
// ---------------------------------------------------------------------------

/**
 * Pure, deterministic, read-only dead-stock, slow-moving and excess-inventory
 * assessment engine. Zero system clock reads, zero DB/network/env calls,
 * zero mutation of caller inputs, zero duplicate authority calculations.
 */
export function evaluateDeadStockAndExcessInventory(
  rawInput: unknown,
  options: DeadStockExcessEvaluationOptions = {},
): DeadStockExcessEvaluationResult {
  const findings: InventoryMovementRiskFinding[] = [];
  const limitations: string[] = [
    'Read-only advisory assessment; does not mutate ledger, stock balances, reservations, or batch registries.',
    'Does not calculate financial loss, inventory valuation, or working-capital impact.',
    'Does not issue purchase, transfer, replenishment, or disposal recommendations.',
    'Live sales history, durable movement projections, and owner-approved aging/excess thresholds are absent in this repository.',
  ];

  const failEarly = (
    status: MovementDataQualityStatus = 'INVALID',
    confidence: MovementEvidenceConfidence = 'INVALID',
  ): DeadStockExcessEvaluationResult => {
    const { findings: sorted, truncatedCount } = sortAndCapFindings(findings);
    return {
      ok: false,
      assessment: null,
      overallDataQualityStatus: status,
      overallEvidenceConfidence: confidence,
      findings: sorted,
      truncatedFindingCount: truncatedCount,
    };
  };

  // 1. Structural safety scan (prototype pollution, accessors, cycles, bounds)
  if (!isPlainObjectSafe(rawInput)) {
    findings.push({
      code: InventoryMovementRiskFindingCode.MalformedInput,
      severity: 'critical',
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
      maxCollection: options.maxCollectionSize ?? Math.max(MAX_EVIDENCE_COLLECTION_SIZE, 500),
      maxNodes: options.maxTotalNodes ?? Math.max(MAX_EVIDENCE_TOTAL_NODES, 12_000),
    },
    findings,
  );
  if (
    findings.some(
      (f) =>
        f.code === InventoryMovementRiskFindingCode.PrototypePollutionKey ||
        f.code === InventoryMovementRiskFindingCode.UnsafeObjectStructure ||
        f.code === InventoryMovementRiskFindingCode.StructureLimitExceeded,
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
        code: InventoryMovementRiskFindingCode.InvalidTimestamp,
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

  // 3. Core identifiers & trusted tenant context
  const assessmentIdRes = validateBatchIdentifierStrict(
    readOwnDataProp(raw, 'assessmentId').value,
    'input.assessmentId',
  );
  if (!assessmentIdRes.valid) {
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidIdentifier,
      severity: 'error',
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
      code: InventoryMovementRiskFindingCode.UnverifiableTenantIdentity,
      severity: 'critical',
      field: 'options.trustedTenantContext',
      explanation: 'Trusted auth_token TenantContext is required.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (trustedCtx.source !== 'auth_token') {
    findings.push({
      code: InventoryMovementRiskFindingCode.UntrustedTenantContext,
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
        code: InventoryMovementRiskFindingCode.UntrustedTenantContext,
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

  const tenantRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'tenantId').value, 'input.tenantId');
  const tenantId = tenantRes.valid ? (tenantRes.value as TenantId) : null;
  if (!tenantRes.valid) {
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'input.tenantId',
      explanation: tenantRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (trustedTenantId && tenantId !== trustedTenantId) {
    findings.push({
      code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
      severity: 'critical',
      field: 'input.tenantId',
      explanation: `Payload tenantId "${tenantId}" does not match trusted tenant "${trustedTenantId}".`,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const productRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'productId').value, 'input.productId');
  const productId = productRes.valid ? (productRes.value as ProductId) : null;
  if (!productRes.valid) {
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'input.productId',
      explanation: productRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  const rawBaseUnit = readOwnDataProp(raw, 'baseUnitId').value;
  let baseUnitId: UnitId | null = null;
  if (rawBaseUnit !== undefined && rawBaseUnit !== null) {
    const unitRes = validateBatchIdentifierStrict(rawBaseUnit, 'input.baseUnitId');
    if (!unitRes.valid) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidIdentifier,
        severity: 'error',
        field: 'input.baseUnitId',
        explanation: unitRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      baseUnitId = unitRes.value as UnitId;
    }
  }

  const rawWh = readOwnDataProp(raw, 'warehouseId').value;
  let warehouseId: WarehouseId | null = null;
  if (rawWh !== undefined && rawWh !== null) {
    const whRes = validateBatchIdentifierStrict(rawWh, 'input.warehouseId');
    if (!whRes.valid) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidIdentifier,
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
          code: InventoryMovementRiskFindingCode.UnverifiableWarehouseReference,
          severity: 'warning',
          field: 'input.warehouseId',
          explanation: 'Warehouse reference cannot be authoritatively verified (MW-GAP-10 / grant unavailable).',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (trustedTenantId && grant.tenantId !== trustedTenantId) {
        findings.push({
          code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
          severity: 'critical',
          field: 'options.warehouseAccessGrant.tenantId',
          explanation: 'Warehouse access grant belongs to a different tenant.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (!grant.allowedWarehouseIds.includes(warehouseId)) {
        findings.push({
          code: InventoryMovementRiskFindingCode.UnauthorizedWarehouseReference,
          severity: 'critical',
          field: 'input.warehouseId',
          explanation: `Warehouse "${warehouseId}" is outside authorized warehouse access grant.`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      }
    }
  }

  // 4. Explicit evaluation business date / instant (reuses P3.4 helper; zero Date.now())
  const rawEvalDate = readOwnDataProp(raw, 'evaluationDate').value;
  const rawEvalTime = readOwnDataProp(raw, 'evaluationTime').value;
  let evaluationBusinessDate: string | null = null;
  let dateSemantics: EvaluationDateSemantics = 'date_only';
  let evaluationTimezone: string | null = null;

  let resolvedFromDate: string | null = null;
  if (rawEvalDate !== undefined && rawEvalDate !== null) {
    const dRes = validateIsoDateOnly(rawEvalDate, 'input.evaluationDate');
    if (!dRes.valid) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidEvaluationDate,
        severity: 'error',
        field: 'input.evaluationDate',
        explanation: dRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      resolvedFromDate = dRes.value;
    }
  }

  let resolvedFromTime: string | null = null;
  if (rawEvalTime !== undefined && rawEvalTime !== null) {
    if (!isPlainObjectSafe(rawEvalTime)) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidEvaluationDate,
        severity: 'error',
        field: 'input.evaluationTime',
        explanation: 'evaluationTime must be a plain object { instantIso, timezone }.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      const instantRes = parseStrictIsoTimestamp(
        readOwnDataProp(rawEvalTime, 'instantIso').value,
        'input.evaluationTime.instantIso',
      );
      const rawTz = readOwnDataProp(rawEvalTime, 'timezone').value;
      if (!instantRes.valid) {
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidEvaluationDate,
          severity: 'error',
          field: 'input.evaluationTime.instantIso',
          explanation: instantRes.explanation,
          blocksAssessment: true,
          sourceRefId: null,
        });
      }
      if (!checkTimezoneValid(rawTz)) {
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidTimezone,
          severity: 'error',
          field: 'input.evaluationTime.timezone',
          explanation: `Invalid or missing IANA timezone "${String(rawTz)}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      }
      if (instantRes.valid && checkTimezoneValid(rawTz)) {
        const tzDate = resolveBusinessDateForTimezone(instantRes.value.utc, rawTz);
        if (!tzDate.valid) {
          findings.push({
            code: InventoryMovementRiskFindingCode.InvalidEvaluationDate,
            severity: 'error',
            field: 'input.evaluationTime',
            explanation: tzDate.message,
            blocksAssessment: true,
            sourceRefId: null,
          });
        } else {
          resolvedFromTime = tzDate.value;
          evaluationTimezone = rawTz;
          if (!refTime) {
            refTime = instantRes.value;
          }
        }
      }
    }
  }

  if (resolvedFromDate && resolvedFromTime && resolvedFromDate !== resolvedFromTime) {
    findings.push({
      code: InventoryMovementRiskFindingCode.ConflictingEvaluationDate,
      severity: 'error',
      field: 'input.evaluationDate',
      explanation:
        `evaluationDate (${resolvedFromDate}) conflicts with evaluationTime business date (${resolvedFromTime}).`,
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (resolvedFromTime) {
    evaluationBusinessDate = resolvedFromTime;
    dateSemantics = 'timestamp_resolved_to_timezone';
  } else if (resolvedFromDate) {
    evaluationBusinessDate = resolvedFromDate;
    dateSemantics = 'date_only';
  } else if (!findings.some((f) => f.code === InventoryMovementRiskFindingCode.InvalidEvaluationDate)) {
    findings.push({
      code: InventoryMovementRiskFindingCode.MissingEvaluationDate,
      severity: 'error',
      field: 'input.evaluationDate',
      explanation: 'Explicit evaluationDate (YYYY-MM-DD) or evaluationTime ({ instantIso, timezone }) is required.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  if (!refTime) {
    findings.push({
      code: InventoryMovementRiskFindingCode.FreshnessUnverifiedNoReferenceTime,
      severity: 'warning',
      field: 'options.referenceTime',
      explanation: 'No explicit referenceTime supplied; timestamp freshness/future-date checks are unverified.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  }

  // 5. Policy validation (zero invented defaults)
  const policy = parsePolicy(readOwnDataProp(raw, 'policy').value, findings);

  // Stop immediately if blocking identity / security / date / policy errors occurred
  if (findings.some((f) => f.blocksAssessment)) {
    return failEarly();
  }

  const evalDate = evaluationBusinessDate!;
  const safeTenantId = tenantId!;
  const safeProductId = productId!;
  const safeAssessmentId = assessmentIdRes.valid ? assessmentIdRes.value : '';

  // 6. Resolve verified available stock (reusing P3.6, P3.8.2, or P3.8.4 — zero recomputation!)
  let availabilityBasis: MovementAvailabilityBasis = 'unavailable';
  let availableQtyScaled: bigint | null = null;
  let availabilityIsStale = false;
  let availabilityIsUnreliable = false;
  let availabilityIsIncomplete = false;
  let availabilitySourceRefId: string | null = null;
  let availabilitySourceSystem: string | null = null;
  let availabilityObservedAtUtc: string | null = null;
  let availabilityQualityNote: string | null = null;

  const rawP36 = readOwnDataProp(raw, 'p36AvailabilitySnapshot').value;
  if (rawP36 !== undefined && rawP36 !== null) {
    if (!isPlainObjectSafe(rawP36)) {
      availabilityIsUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidAvailabilitySnapshot,
        severity: 'error',
        field: 'p36AvailabilitySnapshot',
        explanation: 'p36AvailabilitySnapshot must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      const snap = rawP36;
      const snapRef =
        typeof readOwnDataProp(snap, 'snapshotRefId').value === 'string'
          ? (readOwnDataProp(snap, 'snapshotRefId').value as string)
          : null;
      const okFlag = readOwnDataProp(snap, 'ok').value;
      const readOnlyFlag = readOwnDataProp(snap, 'isReadOnly').value;
      const execAuthFlag = readOwnDataProp(snap, 'executionAuthorized').value;
      const mutatedFlag = readOwnDataProp(snap, 'mutatedState').value;
      const basisFlag = readOwnDataProp(snap, 'availabilityBasis').value;
      const subOnceFlag = readOwnDataProp(snap, 'reservationSubtractedOnce').value;
      const snapTenant = readOwnDataProp(snap, 'tenantId').value;
      const snapProduct = readOwnDataProp(snap, 'productId').value;
      const snapWh = readOwnDataProp(snap, 'warehouseId').value;
      const snapUnit = readOwnDataProp(snap, 'baseUnitId').value;

      let validSnap = true;
      if (
        okFlag !== true ||
        readOnlyFlag !== true ||
        execAuthFlag !== false ||
        mutatedFlag !== false ||
        basisFlag !== 'physical_available' ||
        subOnceFlag !== true
      ) {
        validSnap = false;
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidAvailabilitySnapshot,
          severity: 'error',
          field: 'p36AvailabilitySnapshot',
          explanation:
            'P3.6 availability snapshot failed authority invariants (ok: true, isReadOnly: true, executionAuthorized: false, mutatedState: false, availabilityBasis: "physical_available", reservationSubtractedOnce: true).',
          blocksAssessment: true,
          sourceRefId: snapRef,
        });
      }
      if (snapTenant !== safeTenantId) {
        validSnap = false;
        findings.push({
          code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
          severity: 'critical',
          field: 'p36AvailabilitySnapshot.tenantId',
          explanation: 'P3.6 availability snapshot tenantId does not match assessment tenantId.',
          blocksAssessment: true,
          sourceRefId: snapRef,
        });
      }
      if (snapProduct !== safeProductId) {
        validSnap = false;
        findings.push({
          code: InventoryMovementRiskFindingCode.ProductMismatch,
          severity: 'error',
          field: 'p36AvailabilitySnapshot.productId',
          explanation: 'P3.6 availability snapshot productId does not match assessment productId.',
          blocksAssessment: true,
          sourceRefId: snapRef,
        });
      }
      if (warehouseId !== null && snapWh !== warehouseId) {
        validSnap = false;
        findings.push({
          code: InventoryMovementRiskFindingCode.WarehouseMismatch,
          severity: 'error',
          field: 'p36AvailabilitySnapshot.warehouseId',
          explanation: 'P3.6 availability snapshot warehouseId does not match assessment warehouseId.',
          blocksAssessment: true,
          sourceRefId: snapRef,
        });
      }
      if (baseUnitId !== null && snapUnit !== undefined && snapUnit !== baseUnitId) {
        validSnap = false;
        findings.push({
          code: InventoryMovementRiskFindingCode.UnitMismatch,
          severity: 'error',
          field: 'p36AvailabilitySnapshot.baseUnitId',
          explanation: 'P3.6 availability snapshot baseUnitId does not match assessment baseUnitId.',
          blocksAssessment: true,
          sourceRefId: snapRef,
        });
      }

      const rawNet = readOwnDataProp(snap, 'totalNetAvailableQty').value;
      const parsedNet = parseInventoryScaledQuantity(rawNet, {
        allowNegative: false,
        fieldName: 'p36AvailabilitySnapshot.totalNetAvailableQty',
      });
      if (!parsedNet.valid) {
        validSnap = false;
        findings.push({
          code:
            parsedNet.code === InventoryErrorCode.NegativeStockForbidden
              ? InventoryMovementRiskFindingCode.NegativeStockQuantity
              : InventoryMovementRiskFindingCode.InvalidAvailabilitySnapshot,
          severity: 'error',
          field: 'p36AvailabilitySnapshot.totalNetAvailableQty',
          explanation: parsedNet.message,
          blocksAssessment: true,
          sourceRefId: snapRef,
        });
      }

      const rawComp = readOwnDataProp(snap, 'completeness').value;
      if (isPlainObjectSafe(rawComp) && readOwnDataProp(rawComp, 'isComplete').value === false) {
        availabilityIsIncomplete = true;
        findings.push({
          code: InventoryMovementRiskFindingCode.IncompleteAvailabilitySnapshot,
          severity: 'warning',
          field: 'p36AvailabilitySnapshot.completeness',
          explanation: 'P3.6 availability snapshot reports incomplete projection.',
          blocksAssessment: false,
          sourceRefId: snapRef,
        });
      }

      const rawAsOf = readOwnDataProp(snap, 'asOf').value;
      if (rawAsOf !== undefined && rawAsOf !== null) {
        const tsRes = parseStrictIsoTimestamp(rawAsOf, 'p36AvailabilitySnapshot.asOf');
        if (!tsRes.valid) {
          validSnap = false;
          findings.push({
            code: InventoryMovementRiskFindingCode.InvalidTimestamp,
            severity: 'error',
            field: 'p36AvailabilitySnapshot.asOf',
            explanation: tsRes.explanation,
            blocksAssessment: true,
            sourceRefId: snapRef,
          });
        } else {
          availabilityObservedAtUtc = tsRes.value.utc;
          if (refTime && tsRes.value.epochMs > refTime.epochMs + allowedFutureSkewMs) {
            validSnap = false;
            findings.push({
              code: InventoryMovementRiskFindingCode.FutureDatedEvidence,
              severity: 'error',
              field: 'p36AvailabilitySnapshot.asOf',
              explanation: `Availability snapshot asOf (${tsRes.value.utc}) is future-dated relative to referenceTime (${refTime.utc}).`,
              blocksAssessment: true,
              sourceRefId: snapRef,
            });
          } else if (
            refTime &&
            policy.maxEvidenceAgeMs !== null &&
            refTime.epochMs - tsRes.value.epochMs > policy.maxEvidenceAgeMs
          ) {
            availabilityIsStale = true;
            findings.push({
              code: InventoryMovementRiskFindingCode.StaleAvailabilityEvidence,
              severity: 'warning',
              field: 'p36AvailabilitySnapshot.asOf',
              explanation: `Availability snapshot age (${refTime.epochMs - tsRes.value.epochMs}ms) exceeds maxEvidenceAgeMs (${policy.maxEvidenceAgeMs}ms).`,
              blocksAssessment: false,
              sourceRefId: snapRef,
            });
          }
        }
      }

      if (validSnap && parsedNet.valid) {
        availabilityBasis = 'p36_authority_snapshot';
        availableQtyScaled = parsedNet.value;
        availabilitySourceRefId = snapRef;
        availabilitySourceSystem = 'warehouse_availability_planning';
      } else {
        availabilityIsUnreliable = true;
      }
    }
  }

  // Option B: Validated P3.8.2 inventoryEvidence
  const rawInvEv = readOwnDataProp(raw, 'inventoryEvidence').value;
  if (rawInvEv !== undefined && rawInvEv !== null) {
    if (!isPlainObjectSafe(rawInvEv)) {
      availabilityIsUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidAvailabilitySnapshot,
        severity: 'error',
        field: 'inventoryEvidence',
        explanation: 'inventoryEvidence must be a plain object { snapshot, quality }.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      const snap = readOwnDataProp(rawInvEv, 'snapshot').value;
      const qual = readOwnDataProp(rawInvEv, 'quality').value;
      if (!isPlainObjectSafe(snap) || !isPlainObjectSafe(qual)) {
        availabilityIsUnreliable = true;
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidAvailabilitySnapshot,
          severity: 'error',
          field: 'inventoryEvidence',
          explanation: 'inventoryEvidence.snapshot and inventoryEvidence.quality must be plain objects.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        const snapId =
          typeof readOwnDataProp(snap, 'snapshotId').value === 'string'
            ? (readOwnDataProp(snap, 'snapshotId').value as string)
            : null;
        if (readOwnDataProp(snap, 'schemaVersion').value !== INVENTORY_EVIDENCE_SCHEMA_VERSION) {
          findings.push({
            code: InventoryMovementRiskFindingCode.InvalidAvailabilitySnapshot,
            severity: 'error',
            field: 'inventoryEvidence.snapshot.schemaVersion',
            explanation: `Expected schemaVersion "${INVENTORY_EVIDENCE_SCHEMA_VERSION}".`,
            blocksAssessment: true,
            sourceRefId: snapId,
          });
        } else if (readOwnDataProp(snap, 'tenantId').value !== safeTenantId) {
          findings.push({
            code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
            severity: 'critical',
            field: 'inventoryEvidence.snapshot.tenantId',
            explanation: 'P3.8.2 evidence tenantId does not match assessment tenantId.',
            blocksAssessment: true,
            sourceRefId: snapId,
          });
        } else if (readOwnDataProp(snap, 'productId').value !== safeProductId) {
          findings.push({
            code: InventoryMovementRiskFindingCode.ProductMismatch,
            severity: 'error',
            field: 'inventoryEvidence.snapshot.productId',
            explanation: 'P3.8.2 evidence productId does not match assessment productId.',
            blocksAssessment: true,
            sourceRefId: snapId,
          });
        } else if (
          warehouseId !== null &&
          readOwnDataProp(snap, 'warehouseId').value !== warehouseId
        ) {
          findings.push({
            code: InventoryMovementRiskFindingCode.WarehouseMismatch,
            severity: 'error',
            field: 'inventoryEvidence.snapshot.warehouseId',
            explanation: 'P3.8.2 evidence warehouseId does not match assessment warehouseId.',
            blocksAssessment: true,
            sourceRefId: snapId,
          });
        } else if (readOwnDataProp(qual, 'status').value === 'INVALID' || readOwnDataProp(qual, 'isUsableDownstream').value !== true) {
          availabilityIsUnreliable = true;
          findings.push({
            code: InventoryMovementRiskFindingCode.UnreliableAvailabilityEvidence,
            severity: 'error',
            field: 'inventoryEvidence.quality',
            explanation: 'P3.8.2 inventory evidence is marked INVALID or not usable downstream.',
            blocksAssessment: true,
            sourceRefId: snapId,
          });
        } else {
          const entries = readOwnDataProp(snap, 'entries').value;
          const availEntry = Array.isArray(entries)
            ? entries.find(
                (e) =>
                  isPlainObjectSafe(e) &&
                  readOwnDataProp(e, 'category').value === SupportedEvidenceCategory.AvailableQuantity,
              )
            : undefined;
          if (!availEntry || !isPlainObjectSafe(availEntry)) {
            if (availableQtyScaled === null) {
              availabilityQualityNote = 'P3.8.2 snapshot contains no available_quantity entry.';
            }
          } else {
            const availState = readOwnDataProp(availEntry, 'availability').value;
            const entrySource = readOwnDataProp(availEntry, 'source').value;
            const entrySrcSystem = isPlainObjectSafe(entrySource)
              ? readOwnDataProp(entrySource, 'sourceSystem').value
              : null;
            const entrySrcRef = isPlainObjectSafe(entrySource) && typeof readOwnDataProp(entrySource, 'sourceRefId').value === 'string'
              ? (readOwnDataProp(entrySource, 'sourceRefId').value as string)
              : snapId;
            const entryCond = isPlainObjectSafe(entrySource)
              ? readOwnDataProp(entrySource, 'condition').value
              : null;

            if (typeof entrySrcSystem !== 'string' || !TRUSTED_P36_AVAILABILITY_SOURCES.has(entrySrcSystem)) {
              availabilityIsUnreliable = true;
              findings.push({
                code: InventoryMovementRiskFindingCode.UntrustedAvailabilityProvenance,
                severity: 'critical',
                field: 'inventoryEvidence.entries.available_quantity.source.sourceSystem',
                explanation: `Untrusted availability sourceSystem "${String(entrySrcSystem)}"; only P3.6 authority sources are allowed.`,
                blocksAssessment: true,
                sourceRefId: entrySrcRef,
              });
            } else if (availState === EvidenceAvailabilityState.Present) {
              if (entryCond === EvidenceCondition.Stale || readOwnDataProp(qual, 'status').value === 'STALE') {
                availabilityIsStale = true;
                findings.push({
                  code: InventoryMovementRiskFindingCode.StaleAvailabilityEvidence,
                  severity: 'warning',
                  field: 'inventoryEvidence.entries.available_quantity',
                  explanation: 'P3.8.2 available_quantity evidence is marked STALE.',
                  blocksAssessment: false,
                  sourceRefId: entrySrcRef,
                });
              } else if (
                entryCond === EvidenceCondition.Conflicting ||
                entryCond === EvidenceCondition.Missing ||
                entryCond === EvidenceCondition.Unknown
              ) {
                availabilityIsUnreliable = true;
                findings.push({
                  code: InventoryMovementRiskFindingCode.UnreliableAvailabilityEvidence,
                  severity: 'error',
                  field: 'inventoryEvidence.entries.available_quantity.source.condition',
                  explanation: `P3.8.2 available_quantity condition "${String(entryCond)}" is unreliable.`,
                  blocksAssessment: false,
                  sourceRefId: entrySrcRef,
                });
              } else if (entryCond === EvidenceCondition.Incomplete) {
                availabilityIsIncomplete = true;
              }

              const valObj = readOwnDataProp(availEntry, 'value').value;
              try {
                const parsedQty = parseScaledQuantityFromEvidence(valObj as NormalizedEvidenceQuantity);
                if (availableQtyScaled !== null && availableQtyScaled !== parsedQty) {
                  findings.push({
                    code: InventoryMovementRiskFindingCode.ConflictingInputs,
                    severity: 'critical',
                    field: 'inventoryEvidence.entries.available_quantity.value',
                    explanation:
                      `Conflicting available stock between P3.6 snapshot (${availableQtyScaled.toString()}) and P3.8.2 evidence (${parsedQty.toString()}).`,
                    blocksAssessment: true,
                    sourceRefId: entrySrcRef,
                  });
                } else if (availableQtyScaled === null) {
                  availabilityBasis = 'p382_evidence_p36_sourced';
                  availableQtyScaled = parsedQty;
                  availabilitySourceRefId = entrySrcRef;
                  availabilitySourceSystem = entrySrcSystem;
                  const obsAt = isPlainObjectSafe(entrySource) ? readOwnDataProp(entrySource, 'observedAt').value : null;
                  if (isPlainObjectSafe(obsAt) && typeof readOwnDataProp(obsAt, 'utc').value === 'string') {
                    availabilityObservedAtUtc = readOwnDataProp(obsAt, 'utc').value as string;
                  }
                }
              } catch (err) {
                findings.push({
                  code: InventoryMovementRiskFindingCode.InvalidAvailabilitySnapshot,
                  severity: 'error',
                  field: 'inventoryEvidence.entries.available_quantity.value',
                  explanation: err instanceof Error ? err.message : 'Invalid normalized quantity in P3.8.2 evidence.',
                  blocksAssessment: true,
                  sourceRefId: entrySrcRef,
                });
              }
            } else {
              availabilityQualityNote = `P3.8.2 available_quantity availability state is "${String(availState)}" (never coerced to zero).`;
            }
          }
        }
      }
    }
  }

  // Option C: Reuse validated P3.8.4 StockHealthAssessment (read-only cross-check & coverage reuse)
  let stockHealthAssessmentId: string | null = null;
  let p384CoverageDays: ScaledDaysValue | null = null;
  let p384DailyDemandScaled: bigint | null = null;
  let p384IsDemandForecast = false;
  let p384DemandQualityStatus: MovementDataQualityStatus | null = null;

  const rawStockHealth = readOwnDataProp(raw, 'stockHealthAssessment').value;
  if (rawStockHealth !== undefined && rawStockHealth !== null) {
    if (!isPlainObjectSafe(rawStockHealth)) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidStockHealthReference,
        severity: 'error',
        field: 'stockHealthAssessment',
        explanation: 'stockHealthAssessment must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      const shId =
        typeof readOwnDataProp(rawStockHealth, 'assessmentId').value === 'string'
          ? (readOwnDataProp(rawStockHealth, 'assessmentId').value as string)
          : null;
      const shSchema = readOwnDataProp(rawStockHealth, 'schemaVersion').value;
      const shTenant = readOwnDataProp(rawStockHealth, 'tenantId').value;
      const shProduct = readOwnDataProp(rawStockHealth, 'productId').value;
      const shWh = readOwnDataProp(rawStockHealth, 'warehouseId').value;
      const shUnit = readOwnDataProp(rawStockHealth, 'baseUnitId').value;
      const shHealth = readOwnDataProp(rawStockHealth, 'healthStatus').value;
      const shQual = readOwnDataProp(rawStockHealth, 'dataQualityStatus').value;
      const shNonClaims = readOwnDataProp(rawStockHealth, 'nonClaims').value;

      if (shSchema !== STOCK_HEALTH_RISK_SCHEMA_VERSION) {
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidStockHealthReference,
          severity: 'error',
          field: 'stockHealthAssessment.schemaVersion',
          explanation: `Expected schemaVersion "${STOCK_HEALTH_RISK_SCHEMA_VERSION}".`,
          blocksAssessment: true,
          sourceRefId: shId,
        });
      } else if (shTenant !== safeTenantId) {
        findings.push({
          code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
          severity: 'critical',
          field: 'stockHealthAssessment.tenantId',
          explanation: 'P3.8.4 stockHealthAssessment tenantId does not match assessment tenantId.',
          blocksAssessment: true,
          sourceRefId: shId,
        });
      } else if (shProduct !== safeProductId) {
        findings.push({
          code: InventoryMovementRiskFindingCode.ProductMismatch,
          severity: 'error',
          field: 'stockHealthAssessment.productId',
          explanation: 'P3.8.4 stockHealthAssessment productId does not match assessment productId.',
          blocksAssessment: true,
          sourceRefId: shId,
        });
      } else if (warehouseId !== null && shWh !== warehouseId) {
        findings.push({
          code: InventoryMovementRiskFindingCode.WarehouseMismatch,
          severity: 'error',
          field: 'stockHealthAssessment.warehouseId',
          explanation: 'P3.8.4 stockHealthAssessment warehouseId does not match assessment warehouseId.',
          blocksAssessment: true,
          sourceRefId: shId,
        });
      } else if (baseUnitId !== null && shUnit !== null && shUnit !== undefined && shUnit !== baseUnitId) {
        findings.push({
          code: InventoryMovementRiskFindingCode.UnitMismatch,
          severity: 'error',
          field: 'stockHealthAssessment.baseUnitId',
          explanation: 'P3.8.4 stockHealthAssessment baseUnitId does not match assessment baseUnitId.',
          blocksAssessment: true,
          sourceRefId: shId,
        });
      } else if (
        !isPlainObjectSafe(shNonClaims) ||
        readOwnDataProp(shNonClaims, 'isInventoryAuthority').value !== false ||
        readOwnDataProp(shNonClaims, 'isAvailabilityCalculator').value !== false
      ) {
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidStockHealthReference,
          severity: 'error',
          field: 'stockHealthAssessment.nonClaims',
          explanation: 'P3.8.4 stockHealthAssessment nonClaims invariants failed.',
          blocksAssessment: true,
          sourceRefId: shId,
        });
      } else if (shHealth === 'INVALID' || shQual === 'INVALID') {
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidStockHealthReference,
          severity: 'error',
          field: 'stockHealthAssessment.healthStatus',
          explanation: 'P3.8.4 stockHealthAssessment is INVALID and cannot be consumed.',
          blocksAssessment: true,
          sourceRefId: shId,
        });
      } else {
        stockHealthAssessmentId = shId;
        const cov = readOwnDataProp(rawStockHealth, 'coverage').value;
        if (isPlainObjectSafe(cov)) {
          const shAvailObj = readOwnDataProp(cov, 'availableQuantity').value;
          if (isPlainObjectSafe(shAvailObj)) {
            const parsedShQty = parseScaledQtyObj(shAvailObj, 'stockHealthAssessment.coverage.availableQuantity');
            if (parsedShQty.valid) {
              if (availableQtyScaled !== null && availableQtyScaled !== parsedShQty.value) {
                findings.push({
                  code: InventoryMovementRiskFindingCode.ConflictingInputs,
                  severity: 'critical',
                  field: 'stockHealthAssessment.coverage.availableQuantity',
                  explanation:
                    `Conflicting available stock between primary availability (${availableQtyScaled.toString()}) and P3.8.4 stockHealthAssessment (${parsedShQty.value.toString()}).`,
                  blocksAssessment: true,
                  sourceRefId: shId,
                });
              } else if (availableQtyScaled === null && readOwnDataProp(cov, 'availabilityBasis').value !== 'unavailable') {
                availabilityBasis = 'p384_stock_health_assessment';
                availableQtyScaled = parsedShQty.value;
                availabilitySourceRefId = shId;
                availabilitySourceSystem = 'p384_stock_health_assessment';
              }
            }
          }
          const shDailyObj = readOwnDataProp(cov, 'dailyDemandRate').value;
          if (isPlainObjectSafe(shDailyObj)) {
            const parsedDaily = parseScaledQtyObj(shDailyObj, 'stockHealthAssessment.coverage.dailyDemandRate');
            if (parsedDaily.valid) {
              p384DailyDemandScaled = parsedDaily.value;
            }
          }
          p384IsDemandForecast = readOwnDataProp(cov, 'isDemandForecast').value === true;
          p384DemandQualityStatus = (shQual as MovementDataQualityStatus) ?? null;

          const shEstDays = readOwnDataProp(cov, 'estimatedDaysOfCoverage').value;
          if (isPlainObjectSafe(shEstDays)) {
            const parsedEst = parseScaledQtyObj(
              shEstDays,
              'stockHealthAssessment.coverage.estimatedDaysOfCoverage',
            );
            if (parsedEst.valid) {
              p384CoverageDays = toScaledDaysValue(parsedEst.value);
            }
          }
        }
      }
    }
  }

  // Stop if any blocking availability/conflict/security errors occurred
  if (findings.some((f) => f.blocksAssessment)) {
    return failEarly();
  }

  if (availableQtyScaled === null && !availabilityIsUnreliable) {
    findings.push({
      code: InventoryMovementRiskFindingCode.MissingAvailabilityAuthority,
      severity: 'warning',
      field: 'availability',
      explanation:
        availabilityQualityNote ??
        'No verified P3.6 availability snapshot supplied; available stock is unavailable (never assumed zero).',
      blocksAssessment: false,
      sourceRefId: availabilitySourceRefId,
    });
  } else if (availableQtyScaled === 0n) {
    findings.push({
      code: InventoryMovementRiskFindingCode.ExplicitZeroStock,
      severity: 'info',
      field: 'availability',
      explanation: 'Verified available stock is explicitly zero (0.000).',
      blocksAssessment: false,
      sourceRefId: availabilitySourceRefId,
    });
  }

  // 7. Parse & validate P3.8.5 ExpiryRiskAssessment reference (read-only reuse, zero recalculation)
  const rawExpiry = readOwnDataProp(raw, 'expiryRiskAssessment').value;
  let expiryReference: DeadStockExcessExpiryReference;
  let expiryRiskAssessmentId: string | null = null;
  if (rawExpiry === undefined || rawExpiry === null) {
    expiryReference = {
      status: 'NOT_PROVIDED',
      assessmentId: null,
      schemaVersion: null,
      evaluationBusinessDate: null,
      overallRiskSeverity: null,
      overallDataQualityStatus: null,
      overallEvidenceConfidence: null,
      expiredBatchCount: null,
      criticalNearExpiryBatchCount: null,
      expiringSoonBatchCount: null,
      unknownExpiryBatchCount: null,
      hasUnquantifiedRiskBatches: null,
      isReusedWithoutRecalculation: true,
    };
  } else if (!isPlainObjectSafe(rawExpiry)) {
    findings.push({
      code: InventoryMovementRiskFindingCode.InvalidExpiryReference,
      severity: 'warning',
      field: 'expiryRiskAssessment',
      explanation: 'expiryRiskAssessment must be a plain object; ignored.',
      blocksAssessment: false,
      sourceRefId: null,
    });
    expiryReference = {
      status: 'INVALID_REFERENCE',
      assessmentId: null,
      schemaVersion: null,
      evaluationBusinessDate: null,
      overallRiskSeverity: null,
      overallDataQualityStatus: null,
      overallEvidenceConfidence: null,
      expiredBatchCount: null,
      criticalNearExpiryBatchCount: null,
      expiringSoonBatchCount: null,
      unknownExpiryBatchCount: null,
      hasUnquantifiedRiskBatches: null,
      isReusedWithoutRecalculation: true,
    };
  } else {
    const expId =
      typeof readOwnDataProp(rawExpiry, 'assessmentId').value === 'string'
        ? (readOwnDataProp(rawExpiry, 'assessmentId').value as string)
        : null;
    const expSchema = readOwnDataProp(rawExpiry, 'schemaVersion').value;
    const expTenant = readOwnDataProp(rawExpiry, 'tenantId').value;
    const expProduct = readOwnDataProp(rawExpiry, 'productId').value;
    const expWh = readOwnDataProp(rawExpiry, 'warehouseId').value;
    const expEvalDate = readOwnDataProp(rawExpiry, 'evaluationBusinessDate').value;
    const expNonClaims = readOwnDataProp(rawExpiry, 'nonClaims').value;
    const expSummary = readOwnDataProp(rawExpiry, 'summary').value;

    if (
      expSchema !== EXPIRY_BATCH_RISK_SCHEMA_VERSION ||
      !isPlainObjectSafe(expNonClaims) ||
      readOwnDataProp(expNonClaims, 'isFefoAuthority').value !== false ||
      readOwnDataProp(expNonClaims, 'isDisposalRecommendation').value !== false ||
      !isPlainObjectSafe(expSummary)
    ) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidExpiryReference,
        severity: 'error',
        field: 'expiryRiskAssessment',
        explanation: 'expiryRiskAssessment failed schemaVersion/nonClaims/summary invariants.',
        blocksAssessment: true,
        sourceRefId: expId,
      });
      return failEarly();
    }
    if (expTenant !== safeTenantId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        field: 'expiryRiskAssessment.tenantId',
        explanation: 'P3.8.5 expiryRiskAssessment tenantId does not match assessment tenantId.',
        blocksAssessment: true,
        sourceRefId: expId,
      });
      return failEarly();
    }
    if (expProduct !== safeProductId || (warehouseId !== null && expWh !== warehouseId)) {
      findings.push({
        code: InventoryMovementRiskFindingCode.ExpiryReferenceScopeMismatch,
        severity: 'warning',
        field: 'expiryRiskAssessment',
        explanation: 'P3.8.5 expiryRiskAssessment productId/warehouseId does not match assessment scope; not attached.',
        blocksAssessment: false,
        sourceRefId: expId,
      });
      expiryReference = {
        status: 'SCOPE_MISMATCH',
        assessmentId: expId,
        schemaVersion: EXPIRY_BATCH_RISK_SCHEMA_VERSION,
        evaluationBusinessDate: typeof expEvalDate === 'string' ? expEvalDate : null,
        overallRiskSeverity: null,
        overallDataQualityStatus: null,
        overallEvidenceConfidence: null,
        expiredBatchCount: null,
        criticalNearExpiryBatchCount: null,
        expiringSoonBatchCount: null,
        unknownExpiryBatchCount: null,
        hasUnquantifiedRiskBatches: null,
        isReusedWithoutRecalculation: true,
      };
    } else {
      if (typeof expEvalDate === 'string' && expEvalDate !== evalDate) {
        findings.push({
          code: InventoryMovementRiskFindingCode.ExpiryReferenceDateMismatch,
          severity: 'warning',
          field: 'expiryRiskAssessment.evaluationBusinessDate',
          explanation: `P3.8.5 expiry evaluation date (${expEvalDate}) differs from current evaluationBusinessDate (${evalDate}).`,
          blocksAssessment: false,
          sourceRefId: expId,
        });
      }
      expiryRiskAssessmentId = expId;
      expiryReference = {
        status: 'ATTACHED',
        assessmentId: expId,
        schemaVersion: EXPIRY_BATCH_RISK_SCHEMA_VERSION,
        evaluationBusinessDate: typeof expEvalDate === 'string' ? expEvalDate : null,
        overallRiskSeverity: (readOwnDataProp(rawExpiry, 'overallRiskSeverity').value as ExpiryRiskSeverity) ?? null,
        overallDataQualityStatus:
          (readOwnDataProp(rawExpiry, 'overallDataQualityStatus').value as ExpiryDataQualityStatus) ?? null,
        overallEvidenceConfidence:
          (readOwnDataProp(rawExpiry, 'overallEvidenceConfidence').value as ExpiryEvidenceConfidence) ?? null,
        expiredBatchCount:
          typeof readOwnDataProp(expSummary, 'expiredBatchCount').value === 'number'
            ? (readOwnDataProp(expSummary, 'expiredBatchCount').value as number)
            : null,
        criticalNearExpiryBatchCount:
          typeof readOwnDataProp(expSummary, 'criticalNearExpiryBatchCount').value === 'number'
            ? (readOwnDataProp(expSummary, 'criticalNearExpiryBatchCount').value as number)
            : null,
        expiringSoonBatchCount:
          typeof readOwnDataProp(expSummary, 'expiringSoonBatchCount').value === 'number'
            ? (readOwnDataProp(expSummary, 'expiringSoonBatchCount').value as number)
            : null,
        unknownExpiryBatchCount:
          typeof readOwnDataProp(expSummary, 'unknownExpiryBatchCount').value === 'number'
            ? (readOwnDataProp(expSummary, 'unknownExpiryBatchCount').value as number)
            : null,
        hasUnquantifiedRiskBatches:
          typeof readOwnDataProp(expSummary, 'hasUnquantifiedRiskBatches').value === 'boolean'
            ? (readOwnDataProp(expSummary, 'hasUnquantifiedRiskBatches').value as boolean)
            : null,
        isReusedWithoutRecalculation: true,
      };
    }
  }

  // 8. Validate movement history evidence (distinguish verified inactivity from absent/unreliable history)
  const rawMovSingle = readOwnDataProp(raw, 'movementHistory').value;
  const rawMovList = readOwnDataProp(raw, 'movementHistoryRecords').value;
  const rawMovementCandidates: unknown[] = [];
  if (rawMovSingle !== undefined && rawMovSingle !== null) {
    rawMovementCandidates.push(rawMovSingle);
  }
  if (rawMovList !== undefined && rawMovList !== null) {
    if (!Array.isArray(rawMovList)) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
        severity: 'error',
        field: 'movementHistoryRecords',
        explanation: 'movementHistoryRecords must be an array when provided.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    if (rawMovList.length > MAX_MOVEMENT_HISTORY_RECORDS) {
      findings.push({
        code: InventoryMovementRiskFindingCode.StructureLimitExceeded,
        severity: 'critical',
        field: 'movementHistoryRecords',
        explanation: `movementHistoryRecords length (${rawMovList.length}) exceeds maximum limit of ${MAX_MOVEMENT_HISTORY_RECORDS}.`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (const item of rawMovList) rawMovementCandidates.push(item);
  }

  const seenMovRecordIds = new Map<string, unknown>();
  const seenMovSourceRefs = new Map<string, unknown>();
  let movPresent = false;
  let movUnreliable = false;
  let movStale = false;
  let movIncomplete = false;
  let movLastDate: string | null = null;
  let movWindow: ObservationWindow | null = null;
  let movOutboundQty: NormalizedEvidenceQuantity | null = null;
  let movCount: number | null = null;
  let movSemanticType: MovementHistorySemanticType | null = null;
  let movHasCompleteHistory = false;
  const movementSourceRefIds: string[] = [];

  for (let idx = 0; idx < rawMovementCandidates.length; idx++) {
    const rec = rawMovementCandidates[idx];
    const fieldPrefix = idx === 0 && rawMovSingle !== undefined && rawMovSingle !== null
      ? 'movementHistory'
      : `movementHistoryRecords[${idx}]`;
    if (!isPlainObjectSafe(rec)) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
        severity: 'error',
        field: fieldPrefix,
        explanation: 'Movement history record must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }

    const recIdRes = validateBatchIdentifierStrict(
      readOwnDataProp(rec, 'recordId').value,
      `${fieldPrefix}.recordId`,
    );
    if (!recIdRes.valid) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
        severity: 'error',
        field: `${fieldPrefix}.recordId`,
        explanation: recIdRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const recId = recIdRes.value;

    const recTenant = readOwnDataProp(rec, 'tenantId').value;
    const recProduct = readOwnDataProp(rec, 'productId').value;
    const recWh = readOwnDataProp(rec, 'warehouseId').value;
    const recUnit = readOwnDataProp(rec, 'baseUnitId').value;

    if (recTenant !== safeTenantId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        field: `${fieldPrefix}.tenantId`,
        explanation: 'Movement history tenantId does not match assessment tenantId.',
        blocksAssessment: true,
        sourceRefId: recId,
      });
      return failEarly();
    }
    if (recProduct !== safeProductId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.ProductMismatch,
        severity: 'error',
        field: `${fieldPrefix}.productId`,
        explanation: 'Movement history productId does not match assessment productId.',
        blocksAssessment: true,
        sourceRefId: recId,
      });
      return failEarly();
    }
    if (warehouseId !== null && recWh !== warehouseId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.WarehouseMismatch,
        severity: 'error',
        field: `${fieldPrefix}.warehouseId`,
        explanation: 'Movement history warehouseId does not match assessment warehouseId.',
        blocksAssessment: true,
        sourceRefId: recId,
      });
      return failEarly();
    }
    if (baseUnitId !== null && recUnit !== undefined && recUnit !== null && recUnit !== baseUnitId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.UnitMismatch,
        severity: 'error',
        field: `${fieldPrefix}.baseUnitId`,
        explanation: 'Movement history baseUnitId does not match assessment baseUnitId.',
        blocksAssessment: true,
        sourceRefId: recId,
      });
      return failEarly();
    }

    // Duplicate & conflict checks by recordId
    if (seenMovRecordIds.has(recId)) {
      const prior = seenMovRecordIds.get(recId);
      if (isObjectRecordEqual(prior, rec)) {
        findings.push({
          code: InventoryMovementRiskFindingCode.DuplicateMovementEvidence,
          severity: 'warning',
          field: `${fieldPrefix}.recordId`,
          explanation: `Duplicate identical movement history record "${recId}" ignored.`,
          blocksAssessment: false,
          sourceRefId: recId,
        });
        continue;
      }
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.ConflictingMovementEvidence,
        severity: 'error',
        field: `${fieldPrefix}.recordId`,
        explanation: `Conflicting movement history records share recordId "${recId}".`,
        blocksAssessment: false,
        sourceRefId: recId,
      });
      continue;
    }
    seenMovRecordIds.set(recId, rec);

    const rawAvailState = readOwnDataProp(rec, 'availabilityState').value;
    if (typeof rawAvailState !== 'string' || !VALID_AVAILABILITY_STATES.has(rawAvailState)) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
        severity: 'error',
        field: `${fieldPrefix}.availabilityState`,
        explanation: `Invalid movement history availabilityState "${String(rawAvailState)}".`,
        blocksAssessment: true,
        sourceRefId: recId,
      });
      return failEarly();
    }

    if (rawAvailState !== EvidenceAvailabilityState.Present) {
      findings.push({
        code: InventoryMovementRiskFindingCode.AbsentMovementHistory,
        severity: 'info',
        field: `${fieldPrefix}.availabilityState`,
        explanation: `Movement history availabilityState is "${rawAvailState}"; historical inactivity cannot be inferred.`,
        blocksAssessment: false,
        sourceRefId: recId,
      });
      continue;
    }

    const rawSem = readOwnDataProp(rec, 'semanticType').value;
    if (typeof rawSem !== 'string' || !VALID_MOVEMENT_SEMANTICS.has(rawSem)) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
        severity: 'error',
        field: `${fieldPrefix}.semanticType`,
        explanation: `Unsupported movement history semanticType "${String(rawSem)}".`,
        blocksAssessment: false,
        sourceRefId: recId,
      });
      continue;
    }

    const rawSrc = readOwnDataProp(rec, 'source').value;
    if (!isPlainObjectSafe(rawSrc)) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.UntrustedMovementSource,
        severity: 'error',
        field: `${fieldPrefix}.source`,
        explanation: 'Verified movement history requires explicit source provenance.',
        blocksAssessment: false,
        sourceRefId: recId,
      });
      continue;
    }

    const srcRefRes = validateBatchIdentifierStrict(
      readOwnDataProp(rawSrc, 'sourceRefId').value,
      `${fieldPrefix}.source.sourceRefId`,
    );
    const srcSystem = readOwnDataProp(rawSrc, 'sourceSystem').value;
    const srcTenant = readOwnDataProp(rawSrc, 'tenantId').value;
    const srcCond = readOwnDataProp(rawSrc, 'condition').value;
    const srcObservedRaw = readOwnDataProp(rawSrc, 'observedAt').value;

    if (!srcRefRes.valid) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
        severity: 'error',
        field: `${fieldPrefix}.source.sourceRefId`,
        explanation: srcRefRes.message,
        blocksAssessment: false,
        sourceRefId: recId,
      });
      continue;
    }
    const srcRefId = srcRefRes.value;
    if (seenMovSourceRefs.has(srcRefId)) {
      const prior = seenMovSourceRefs.get(srcRefId);
      if (isObjectRecordEqual(prior, rec)) {
        findings.push({
          code: InventoryMovementRiskFindingCode.DuplicateMovementEvidence,
          severity: 'warning',
          field: `${fieldPrefix}.source.sourceRefId`,
          explanation: `Duplicate identical movement history sourceRefId "${srcRefId}" ignored.`,
          blocksAssessment: false,
          sourceRefId: srcRefId,
        });
        continue;
      }
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.ConflictingMovementEvidence,
        severity: 'error',
        field: `${fieldPrefix}.source.sourceRefId`,
        explanation: `Conflicting movement history records share sourceRefId "${srcRefId}".`,
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
      continue;
    }
    seenMovSourceRefs.set(srcRefId, rec);
    movementSourceRefIds.push(srcRefId);

    if (srcTenant !== safeTenantId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        field: `${fieldPrefix}.source.tenantId`,
        explanation: 'Movement history source tenantId does not match assessment tenantId.',
        blocksAssessment: true,
        sourceRefId: srcRefId,
      });
      return failEarly();
    }
    if (typeof srcSystem !== 'string' || !TRUSTED_MOVEMENT_HISTORY_SOURCES.has(srcSystem)) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.UntrustedMovementSource,
        severity: 'warning',
        field: `${fieldPrefix}.source.sourceSystem`,
        explanation: `Untrusted movement history sourceSystem "${String(srcSystem)}"; excluded from verified inactivity claims.`,
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
      continue;
    }
    if (typeof srcCond !== 'string' || !VALID_EVIDENCE_CONDITIONS.has(srcCond)) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
        severity: 'error',
        field: `${fieldPrefix}.source.condition`,
        explanation: `Invalid EvidenceCondition "${String(srcCond)}".`,
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
      continue;
    }

    const srcTs = parseStrictIsoTimestamp(srcObservedRaw, `${fieldPrefix}.source.observedAt`);
    if (!srcTs.valid) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.InvalidTimestamp,
        severity: 'error',
        field: `${fieldPrefix}.source.observedAt`,
        explanation: srcTs.explanation,
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
      continue;
    }
    if (refTime && srcTs.value.epochMs > refTime.epochMs + allowedFutureSkewMs) {
      findings.push({
        code: InventoryMovementRiskFindingCode.FutureDatedEvidence,
        severity: 'error',
        field: `${fieldPrefix}.source.observedAt`,
        explanation: `Movement history observedAt (${srcTs.value.utc}) is future-dated relative to referenceTime (${refTime.utc}).`,
        blocksAssessment: true,
        sourceRefId: srcRefId,
      });
      return failEarly();
    }
    if (
      refTime &&
      policy.maxEvidenceAgeMs !== null &&
      refTime.epochMs - srcTs.value.epochMs > policy.maxEvidenceAgeMs
    ) {
      movStale = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.StaleMovementHistory,
        severity: 'warning',
        field: `${fieldPrefix}.source.observedAt`,
        explanation: `Movement history age (${refTime.epochMs - srcTs.value.epochMs}ms) exceeds maxEvidenceAgeMs (${policy.maxEvidenceAgeMs}ms).`,
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
    }

    if (srcCond === EvidenceCondition.Stale) {
      movStale = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.StaleMovementHistory,
        severity: 'warning',
        field: `${fieldPrefix}.source.condition`,
        explanation: 'Movement history evidence condition is STALE.',
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
    } else if (
      srcCond === EvidenceCondition.Conflicting ||
      srcCond === EvidenceCondition.Missing ||
      srcCond === EvidenceCondition.Unknown
    ) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.UnreliableMovementHistory,
        severity: 'error',
        field: `${fieldPrefix}.source.condition`,
        explanation: `Movement history evidence condition "${srcCond}" is unreliable.`,
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
    } else if (srcCond === EvidenceCondition.Incomplete) {
      movIncomplete = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.IncompleteMovementHistory,
        severity: 'warning',
        field: `${fieldPrefix}.source.condition`,
        explanation: 'Movement history evidence condition is INCOMPLETE.',
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
    }

    const rawWin = readOwnDataProp(rec, 'observationWindow').value;
    let recWindow: ObservationWindow | null = null;
    if (rawWin !== undefined && rawWin !== null) {
      const wRes = validateObservationWindow(rawWin, `${fieldPrefix}.observationWindow`);
      if (!wRes.valid) {
        movUnreliable = true;
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
          severity: 'error',
          field: `${fieldPrefix}.observationWindow`,
          explanation: wRes.explanation,
          blocksAssessment: false,
          sourceRefId: srcRefId,
        });
        continue;
      }
      recWindow = wRes.value;
      if (compareIsoDateOnly(recWindow.endDate, evalDate) > 0) {
        findings.push({
          code: InventoryMovementRiskFindingCode.FutureDatedEvidence,
          severity: 'error',
          field: `${fieldPrefix}.observationWindow.endDate`,
          explanation: `Movement history window endDate (${recWindow.endDate}) is after evaluationBusinessDate (${evalDate}).`,
          blocksAssessment: true,
          sourceRefId: srcRefId,
        });
        return failEarly();
      }
    }

    const rawLastDate = readOwnDataProp(rec, 'lastMovementDate').value;
    let recLastDate: string | null = null;
    if (rawLastDate !== undefined && rawLastDate !== null) {
      const lRes = validateIsoDateOnly(rawLastDate, `${fieldPrefix}.lastMovementDate`);
      if (!lRes.valid) {
        movUnreliable = true;
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
          severity: 'error',
          field: `${fieldPrefix}.lastMovementDate`,
          explanation: lRes.message,
          blocksAssessment: false,
          sourceRefId: srcRefId,
        });
        continue;
      }
      recLastDate = lRes.value;
      if (compareIsoDateOnly(recLastDate, evalDate) > 0) {
        findings.push({
          code: InventoryMovementRiskFindingCode.FutureDatedEvidence,
          severity: 'error',
          field: `${fieldPrefix}.lastMovementDate`,
          explanation: `lastMovementDate (${recLastDate}) is after evaluationBusinessDate (${evalDate}).`,
          blocksAssessment: true,
          sourceRefId: srcRefId,
        });
        return failEarly();
      }
    }

    const rawOutQty = readOwnDataProp(rec, 'outboundQuantityInWindow').value;
    let recOutQty: NormalizedEvidenceQuantity | null = null;
    if (rawOutQty !== undefined && rawOutQty !== null) {
      const qRes = parseScaledQtyObj(rawOutQty, `${fieldPrefix}.outboundQuantityInWindow`);
      if (!qRes.valid) {
        movUnreliable = true;
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
          severity: 'error',
          field: `${fieldPrefix}.outboundQuantityInWindow`,
          explanation: qRes.message,
          blocksAssessment: false,
          sourceRefId: srcRefId,
        });
        continue;
      }
      recOutQty = toNormalizedQty(qRes.value);
    }

    const rawMovCount = readOwnDataProp(rec, 'movementCountInWindow').value;
    let recMovCount: number | null = null;
    if (rawMovCount !== undefined && rawMovCount !== null) {
      if (!validateNonNegativeInt(rawMovCount)) {
        movUnreliable = true;
        findings.push({
          code: InventoryMovementRiskFindingCode.InvalidMovementHistory,
          severity: 'error',
          field: `${fieldPrefix}.movementCountInWindow`,
          explanation: 'movementCountInWindow must be a non-negative integer or null.',
          blocksAssessment: false,
          sourceRefId: srcRefId,
        });
        continue;
      }
      recMovCount = rawMovCount;
    }

    const recComplete = readOwnDataProp(rec, 'hasCompleteHistory').value === true;
    if (!recComplete) {
      movIncomplete = true;
    }

    // Internal consistency: explicit zero quantity vs positive movement count
    if (recOutQty && recOutQty.isExplicitZero && recMovCount !== null && recMovCount > 0) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.ConflictingMovementEvidence,
        severity: 'error',
        field: `${fieldPrefix}.movementCountInWindow`,
        explanation: 'outboundQuantityInWindow is explicit zero while movementCountInWindow is positive.',
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
      continue;
    }
    if (recOutQty && !recOutQty.isExplicitZero && recMovCount === 0) {
      movUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.ConflictingMovementEvidence,
        severity: 'error',
        field: `${fieldPrefix}.outboundQuantityInWindow`,
        explanation: 'outboundQuantityInWindow is positive while movementCountInWindow is zero.',
        blocksAssessment: false,
        sourceRefId: srcRefId,
      });
      continue;
    }

    // Cross-record conflict check
    if (movPresent) {
      if (
        (recLastDate !== null && movLastDate !== null && recLastDate !== movLastDate) ||
        (recOutQty !== null && movOutboundQty !== null && recOutQty.scaledInteger !== movOutboundQty.scaledInteger) ||
        (recMovCount !== null && movCount !== null && recMovCount !== movCount)
      ) {
        movUnreliable = true;
        findings.push({
          code: InventoryMovementRiskFindingCode.ConflictingMovementEvidence,
          severity: 'error',
          field: fieldPrefix,
          explanation: 'Multiple movement history records supply conflicting dates, quantities, or counts.',
          blocksAssessment: false,
          sourceRefId: srcRefId,
        });
        continue;
      }
    }

    movPresent = true;
    movLastDate = recLastDate ?? movLastDate;
    movWindow = recWindow ?? movWindow;
    movOutboundQty = recOutQty ?? movOutboundQty;
    movCount = recMovCount ?? movCount;
    movSemanticType = rawSem as MovementHistorySemanticType;
    movHasCompleteHistory = recComplete;
  }

  // 9. Validate demand evidence (P3.8.3 profile / forecast — strictly isolated)
  let demandEvidenceId: string | null = null;
  let demandSourceRefIds: string[] = [];
  let demandAlgorithmVersion: string | null = null;
  let forecastConfidenceCalibration: 'NOT_CALIBRATED' | null = null;
  let selectedDemandBasis: ExcessDemandBasis = 'none';
  let selectedDailyDemandScaled: bigint | null = null;
  let selectedIsForecast = false;
  let demandIsUnreliable = false;
  let demandCoverageRatioBps: number | null = null;
  let demandWindowDays: number | null = null;
  let demandExplicitZero = false;

  const rawProfile = readOwnDataProp(raw, 'demandProfile').value;
  if (rawProfile !== undefined && rawProfile !== null) {
    if (!isPlainObjectSafe(rawProfile)) {
      demandIsUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
        severity: 'error',
        field: 'demandProfile',
        explanation: 'demandProfile must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const pEvId =
      typeof readOwnDataProp(rawProfile, 'evidenceId').value === 'string'
        ? (readOwnDataProp(rawProfile, 'evidenceId').value as string)
        : null;
    if (readOwnDataProp(rawProfile, 'schemaVersion').value !== DEMAND_INTELLIGENCE_SCHEMA_VERSION) {
      findings.push({
        code: InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
        severity: 'error',
        field: 'demandProfile.schemaVersion',
        explanation: `Expected schemaVersion "${DEMAND_INTELLIGENCE_SCHEMA_VERSION}".`,
        blocksAssessment: true,
        sourceRefId: pEvId,
      });
      return failEarly();
    }
    if (readOwnDataProp(rawProfile, 'isForecast').value !== false) {
      findings.push({
        code: InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
        severity: 'critical',
        field: 'demandProfile.isForecast',
        explanation: 'DemandProfile must have isForecast === false.',
        blocksAssessment: true,
        sourceRefId: pEvId,
      });
      return failEarly();
    }
    if (readOwnDataProp(rawProfile, 'tenantId').value !== safeTenantId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        field: 'demandProfile.tenantId',
        explanation: 'demandProfile tenantId does not match assessment tenantId.',
        blocksAssessment: true,
        sourceRefId: pEvId,
      });
      return failEarly();
    }
    if (readOwnDataProp(rawProfile, 'productId').value !== safeProductId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.ProductMismatch,
        severity: 'error',
        field: 'demandProfile.productId',
        explanation: 'demandProfile productId does not match assessment productId.',
        blocksAssessment: true,
        sourceRefId: pEvId,
      });
      return failEarly();
    }
    if (warehouseId !== null && readOwnDataProp(rawProfile, 'warehouseId').value !== warehouseId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.WarehouseMismatch,
        severity: 'error',
        field: 'demandProfile.warehouseId',
        explanation: 'demandProfile warehouseId does not match assessment warehouseId.',
        blocksAssessment: true,
        sourceRefId: pEvId,
      });
      return failEarly();
    }
    if (baseUnitId !== null && readOwnDataProp(rawProfile, 'baseUnitId').value !== baseUnitId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.UnitMismatch,
        severity: 'error',
        field: 'demandProfile.baseUnitId',
        explanation: 'demandProfile baseUnitId does not match assessment baseUnitId.',
        blocksAssessment: true,
        sourceRefId: pEvId,
      });
      return failEarly();
    }

    demandEvidenceId = pEvId;
    demandAlgorithmVersion =
      typeof readOwnDataProp(rawProfile, 'algorithmVersion').value === 'string'
        ? (readOwnDataProp(rawProfile, 'algorithmVersion').value as string)
        : null;
    const srcRefs = readOwnDataProp(rawProfile, 'sourceRefIds').value;
    if (Array.isArray(srcRefs)) {
      demandSourceRefIds = srcRefs.filter((s): s is string => typeof s === 'string').slice().sort();
    }

    const pQual = readOwnDataProp(rawProfile, 'quality').value;
    const pQualStatus = isPlainObjectSafe(pQual) ? readOwnDataProp(pQual, 'status').value : null;
    const pClass = readOwnDataProp(rawProfile, 'classification').value;
    const pCov = readOwnDataProp(rawProfile, 'coverage').value;
    if (isPlainObjectSafe(pCov)) {
      const ratio = readOwnDataProp(pCov, 'coverageRatioBps').value;
      const totDays = readOwnDataProp(pCov, 'windowTotalDays').value;
      if (typeof ratio === 'number') demandCoverageRatioBps = ratio;
      if (typeof totDays === 'number') demandWindowDays = totDays;
    }

    if (
      pQualStatus === 'INVALID' ||
      pQualStatus === 'UNRELIABLE_EVIDENCE' ||
      pClass === 'UNRELIABLE_EVIDENCE'
    ) {
      demandIsUnreliable = true;
      findings.push({
        code: InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
        severity: 'warning',
        field: 'demandProfile.quality.status',
        explanation: `DemandProfile quality/classification is "${String(pQualStatus ?? pClass)}"; excluded from excess/velocity calculations.`,
        blocksAssessment: false,
        sourceRefId: pEvId,
      });
    } else if (
      policy.minDemandCoverageRatioBps !== null &&
      demandCoverageRatioBps !== null &&
      demandCoverageRatioBps < policy.minDemandCoverageRatioBps
    ) {
      findings.push({
        code: InventoryMovementRiskFindingCode.InsufficientDemandCoverage,
        severity: 'warning',
        field: 'demandProfile.coverage.coverageRatioBps',
        explanation: `DemandProfile coverage (${demandCoverageRatioBps} bps) is below required policy minimum (${policy.minDemandCoverageRatioBps} bps).`,
        blocksAssessment: false,
        sourceRefId: pEvId,
      });
    } else {
      const obs = readOwnDataProp(rawProfile, 'observedDemand').value;
      const avgObj = isPlainObjectSafe(obs) ? readOwnDataProp(obs, 'averageDailyDemand').value : null;
      if (avgObj !== null && avgObj !== undefined) {
        const parsedAvg = parseScaledQtyObj(avgObj, 'demandProfile.observedDemand.averageDailyDemand');
        if (!parsedAvg.valid) {
          const isNeg =
            isPlainObjectSafe(avgObj) &&
            typeof readOwnDataProp(avgObj, 'scaledInteger').value === 'string' &&
            (readOwnDataProp(avgObj, 'scaledInteger').value as string).trim().startsWith('-');
          findings.push({
            code: isNeg
              ? InventoryMovementRiskFindingCode.NegativeDemandForbidden
              : InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
            severity: 'error',
            field: 'demandProfile.observedDemand.averageDailyDemand',
            explanation: parsedAvg.message,
            blocksAssessment: true,
            sourceRefId: pEvId,
          });
          return failEarly();
        }
        selectedDemandBasis = 'verified_caller_history_profile';
        selectedDailyDemandScaled = parsedAvg.value;
        selectedIsForecast = false;
        if (parsedAvg.value === 0n) {
          demandExplicitZero = true;
        }
      }
    }
  }

  // Fallback to non-calibrated forecast ONLY if no verified profile rate selected and policy allows
  const rawForecast = readOwnDataProp(raw, 'demandForecast').value;
  if (rawForecast !== undefined && rawForecast !== null) {
    if (!isPlainObjectSafe(rawForecast)) {
      findings.push({
        code: InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
        severity: 'error',
        field: 'demandForecast',
        explanation: 'demandForecast must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const fEvId =
      typeof readOwnDataProp(rawForecast, 'evidenceId').value === 'string'
        ? (readOwnDataProp(rawForecast, 'evidenceId').value as string)
        : null;
    if (readOwnDataProp(rawForecast, 'schemaVersion').value !== DEMAND_INTELLIGENCE_SCHEMA_VERSION) {
      findings.push({
        code: InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
        severity: 'error',
        field: 'demandForecast.schemaVersion',
        explanation: `Expected schemaVersion "${DEMAND_INTELLIGENCE_SCHEMA_VERSION}".`,
        blocksAssessment: true,
        sourceRefId: fEvId,
      });
      return failEarly();
    }
    if (readOwnDataProp(rawForecast, 'isForecast').value !== true) {
      findings.push({
        code: InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
        severity: 'critical',
        field: 'demandForecast.isForecast',
        explanation: 'DemandForecast must have isForecast === true.',
        blocksAssessment: true,
        sourceRefId: fEvId,
      });
      return failEarly();
    }
    if (readOwnDataProp(rawForecast, 'tenantId').value !== safeTenantId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        field: 'demandForecast.tenantId',
        explanation: 'demandForecast tenantId does not match assessment tenantId.',
        blocksAssessment: true,
        sourceRefId: fEvId,
      });
      return failEarly();
    }
    if (readOwnDataProp(rawForecast, 'productId').value !== safeProductId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.ProductMismatch,
        severity: 'error',
        field: 'demandForecast.productId',
        explanation: 'demandForecast productId does not match assessment productId.',
        blocksAssessment: true,
        sourceRefId: fEvId,
      });
      return failEarly();
    }
    if (warehouseId !== null && readOwnDataProp(rawForecast, 'warehouseId').value !== warehouseId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.WarehouseMismatch,
        severity: 'error',
        field: 'demandForecast.warehouseId',
        explanation: 'demandForecast warehouseId does not match assessment warehouseId.',
        blocksAssessment: true,
        sourceRefId: fEvId,
      });
      return failEarly();
    }
    if (baseUnitId !== null && readOwnDataProp(rawForecast, 'baseUnitId').value !== baseUnitId) {
      findings.push({
        code: InventoryMovementRiskFindingCode.UnitMismatch,
        severity: 'error',
        field: 'demandForecast.baseUnitId',
        explanation: 'demandForecast baseUnitId does not match assessment baseUnitId.',
        blocksAssessment: true,
        sourceRefId: fEvId,
      });
      return failEarly();
    }

    if (selectedDailyDemandScaled === null && !demandIsUnreliable) {
      const fStatus = readOwnDataProp(rawForecast, 'status').value;
      if (fStatus !== 'GENERATED') {
        findings.push({
          code: InventoryMovementRiskFindingCode.MissingEligibleDemand,
          severity: 'warning',
          field: 'demandForecast.status',
          explanation: `DemandForecast status is "${String(fStatus)}"; no forecast estimate available.`,
          blocksAssessment: false,
          sourceRefId: fEvId,
        });
      } else if (!policy.allowNonCalibratedForecastForExcess) {
        findings.push({
          code: InventoryMovementRiskFindingCode.ForecastDisallowedByPolicy,
          severity: 'warning',
          field: 'demandForecast',
          explanation:
            'Non-calibrated P3.8.3 forecast is withheld because policy.allowNonCalibratedForecastForExcess is not true.',
          blocksAssessment: false,
          sourceRefId: fEvId,
        });
      } else {
        const fTot = readOwnDataProp(rawForecast, 'totalHorizonEstimate').value;
        const fHorizon = readOwnDataProp(rawForecast, 'horizonDays').value;
        if (fTot !== null && fTot !== undefined && validatePositiveInt(fHorizon)) {
          const parsedTot = parseScaledQtyObj(fTot, 'demandForecast.totalHorizonEstimate');
          if (!parsedTot.valid) {
            findings.push({
              code: InventoryMovementRiskFindingCode.UnreliableDemandEvidence,
              severity: 'error',
              field: 'demandForecast.totalHorizonEstimate',
              explanation: parsedTot.message,
              blocksAssessment: true,
              sourceRefId: fEvId,
            });
            return failEarly();
          }
          const avgForecast = divideBigIntRounded(
            parsedTot.value,
            BigInt(fHorizon),
            policy.roundingMode,
          );
          demandEvidenceId = fEvId;
          demandAlgorithmVersion =
            typeof readOwnDataProp(rawForecast, 'algorithmVersion').value === 'string'
              ? (readOwnDataProp(rawForecast, 'algorithmVersion').value as string)
              : null;
          forecastConfidenceCalibration = 'NOT_CALIBRATED';
          const srcRefs = readOwnDataProp(rawForecast, 'sourceRefIds').value;
          if (Array.isArray(srcRefs)) {
            demandSourceRefIds = srcRefs.filter((s): s is string => typeof s === 'string').slice().sort();
          }
          selectedDemandBasis = 'non_calibrated_baseline_forecast';
          selectedDailyDemandScaled = avgForecast;
          selectedIsForecast = true;
          if (avgForecast === 0n) {
            demandExplicitZero = true;
          }
          findings.push({
            code: InventoryMovementRiskFindingCode.NonCalibratedForecastUsed,
            severity: 'warning',
            field: 'demandForecast',
            explanation:
              'Non-calibrated P3.8.3 baseline forecast used as an explicit estimate (NOT verified demand).',
            blocksAssessment: false,
            sourceRefId: fEvId,
          });
        }
      }
    }
  }

  // Fallback to P3.8.4 coverage daily demand if no P3.8.3 profile/forecast rate was selected
  if (selectedDailyDemandScaled === null && p384DailyDemandScaled !== null && !demandIsUnreliable) {
    if (p384IsDemandForecast && !policy.allowNonCalibratedForecastForExcess) {
      findings.push({
        code: InventoryMovementRiskFindingCode.ForecastDisallowedByPolicy,
        severity: 'warning',
        field: 'stockHealthAssessment.coverage',
        explanation:
          'P3.8.4 coverage used a non-calibrated forecast; withheld because policy.allowNonCalibratedForecastForExcess is not true.',
        blocksAssessment: false,
        sourceRefId: stockHealthAssessmentId,
      });
    } else if (
      p384DemandQualityStatus === 'UNRELIABLE_EVIDENCE' ||
      p384DemandQualityStatus === 'INVALID'
    ) {
      demandIsUnreliable = true;
    } else {
      selectedDemandBasis = 'p384_stock_health_coverage';
      selectedDailyDemandScaled = p384DailyDemandScaled;
      selectedIsForecast = p384IsDemandForecast;
      if (p384IsDemandForecast) {
        forecastConfidenceCalibration = 'NOT_CALIBRATED';
        findings.push({
          code: InventoryMovementRiskFindingCode.NonCalibratedForecastUsed,
          severity: 'warning',
          field: 'stockHealthAssessment.coverage',
          explanation: 'P3.8.4 coverage relied on a non-calibrated baseline forecast (NOT verified demand).',
          blocksAssessment: false,
          sourceRefId: stockHealthAssessmentId,
        });
      }
      if (p384DailyDemandScaled === 0n) {
        demandExplicitZero = true;
      }
    }
  }

  // Explicit safeguard warning: zero demand without verified movement history
  if (demandExplicitZero && !movPresent) {
    findings.push({
      code: InventoryMovementRiskFindingCode.DemandZeroWithoutMovementHistory,
      severity: 'warning',
      field: 'deadStock',
      explanation:
        'Current demand rate is zero, but no verified historical movement record was supplied; dead stock will NOT be inferred.',
      blocksAssessment: false,
      sourceRefId: demandEvidenceId,
    });
  }

  const baseFreshnessDegraded = refTime === null;

  // 10. Assess Dead Stock (NEVER inferred from zero/missing demand alone)
  const daysSinceLastMovement =
    movLastDate !== null ? diffIsoDateDays(movLastDate, evalDate) : null;
  const movWindowSpanDays =
    movWindow !== null ? diffIsoDateDays(movWindow.startDate, movWindow.endDate) + 1 : null;
  const verifiedZeroMovementInFullWindow =
    movPresent &&
    !movUnreliable &&
    !movIncomplete &&
    movHasCompleteHistory &&
    movLastDate === null &&
    movWindow !== null &&
    movWindowSpanDays !== null &&
    movOutboundQty !== null &&
    movOutboundQty.isExplicitZero &&
    (movCount === null || movCount === 0);

  let deadStatus: DeadStockStatus;
  let deadSeverity: MovementRiskSeverity;
  let deadQuality: MovementDataQualityStatus;
  let deadConfidence: MovementEvidenceConfidence;
  let isVerifiedInactivity = false;
  let inactivityBasis: DeadStockAssessment['inactivityBasis'] = 'none';
  let verifiedInactiveWindowDays: number | null = null;
  let deadRationale: string;

  if (availabilityIsUnreliable) {
    deadStatus = 'UNRELIABLE_EVIDENCE';
    deadSeverity = 'INDETERMINATE';
    deadQuality = 'UNRELIABLE_EVIDENCE';
    deadConfidence = 'LOW';
    deadRationale = 'Stock availability evidence is unreliable; dead-stock risk cannot be assessed.';
  } else if (availableQtyScaled === null) {
    deadStatus = 'UNAVAILABLE_NO_AVAILABLE_STOCK';
    deadSeverity = 'INDETERMINATE';
    deadQuality = 'INSUFFICIENT_DATA';
    deadConfidence = 'LOW';
    deadRationale = 'Available stock quantity is unavailable (never assumed zero); dead-stock risk is indeterminate.';
  } else if (availableQtyScaled === 0n) {
    deadStatus = 'NO_STOCK_ON_HAND';
    deadSeverity = 'NONE';
    deadQuality = baseFreshnessDegraded ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
    deadConfidence = availabilityIsStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
    deadRationale = 'Verified available stock is explicitly zero (0.000); no dead stock held on hand.';
  } else if (movUnreliable) {
    deadStatus = 'UNRELIABLE_EVIDENCE';
    deadSeverity = 'INDETERMINATE';
    deadQuality = 'UNRELIABLE_EVIDENCE';
    deadConfidence = 'LOW';
    deadRationale = 'Supplied movement history is untrusted, conflicting, or unreliable; dead stock cannot be inferred.';
  } else if (!movPresent) {
    deadStatus = 'ABSENT_MOVEMENT_HISTORY';
    deadSeverity = 'INDETERMINATE';
    deadQuality = 'INSUFFICIENT_DATA';
    deadConfidence = 'LOW';
    deadRationale = demandExplicitZero
      ? 'Zero demand alone does NOT prove dead stock; verified historical movement evidence is absent.'
      : 'Verified historical movement evidence is absent; dead stock cannot be inferred.';
  } else if (movStale) {
    deadStatus = 'STALE_EVIDENCE';
    deadSeverity = 'INDETERMINATE';
    deadQuality = 'STALE';
    deadConfidence = 'LOW';
    deadRationale = 'Movement history evidence is stale; verified inactivity cannot be confirmed.';
  } else if (movIncomplete || !movHasCompleteHistory) {
    deadStatus = 'INCOMPLETE_MOVEMENT_HISTORY';
    deadSeverity = 'INDETERMINATE';
    deadQuality = 'INSUFFICIENT_DATA';
    deadConfidence = 'LOW';
    deadRationale = 'Movement history has unobserved gaps (incomplete); verified inactivity cannot be claimed.';
  } else if (policy.deadStockInactivityThresholdDays === null) {
    deadStatus = 'UNCONFIGURED_POLICY';
    deadSeverity = 'UNCONFIGURED_POLICY';
    deadQuality = baseFreshnessDegraded || availabilityIsIncomplete ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
    deadConfidence = availabilityIsStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'MODERATE';
    deadRationale = 'Verified movement history is present, but policy.deadStockInactivityThresholdDays is unconfigured.';
    findings.push({
      code: InventoryMovementRiskFindingCode.UnconfiguredDeadStockPolicy,
      severity: 'info',
      field: 'policy.deadStockInactivityThresholdDays',
      explanation: 'Dead-stock inactivity threshold is unconfigured; no default period is invented.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  } else if (daysSinceLastMovement !== null) {
    inactivityBasis = 'verified_last_movement_date';
    verifiedInactiveWindowDays = daysSinceLastMovement;
    if (daysSinceLastMovement >= policy.deadStockInactivityThresholdDays) {
      isVerifiedInactivity = true;
      deadStatus = 'POTENTIAL_DEAD_STOCK';
      deadSeverity = 'HIGH';
      deadQuality = baseFreshnessDegraded || availabilityIsIncomplete ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
      deadConfidence = availabilityIsStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
      deadRationale = `Positive stock with verified ${daysSinceLastMovement} days since last movement (>= policy threshold ${policy.deadStockInactivityThresholdDays} days).`;
      findings.push({
        code: InventoryMovementRiskFindingCode.PotentialDeadStockDetected,
        severity: 'warning',
        field: 'deadStock',
        explanation: deadRationale,
        blocksAssessment: false,
        sourceRefId: movementSourceRefIds[0] ?? null,
      });
    } else {
      deadStatus = 'ACTIVE_MOVEMENT';
      deadSeverity = 'LOW';
      deadQuality = baseFreshnessDegraded || availabilityIsIncomplete ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
      deadConfidence = availabilityIsStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
      deadRationale = `Last verified movement was ${daysSinceLastMovement} days ago (< dead-stock threshold ${policy.deadStockInactivityThresholdDays} days).`;
    }
  } else if (verifiedZeroMovementInFullWindow && movWindowSpanDays !== null) {
    inactivityBasis = 'verified_zero_movement_full_window';
    verifiedInactiveWindowDays = movWindowSpanDays;
    if (movWindowSpanDays >= policy.deadStockInactivityThresholdDays) {
      isVerifiedInactivity = true;
      deadStatus = 'POTENTIAL_DEAD_STOCK';
      deadSeverity = 'HIGH';
      deadQuality = baseFreshnessDegraded || availabilityIsIncomplete ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
      deadConfidence = availabilityIsStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
      deadRationale = `Complete ${movWindowSpanDays}-day verified movement window recorded zero outbound movement (>= policy threshold ${policy.deadStockInactivityThresholdDays} days).`;
      findings.push({
        code: InventoryMovementRiskFindingCode.PotentialDeadStockDetected,
        severity: 'warning',
        field: 'deadStock',
        explanation: deadRationale,
        blocksAssessment: false,
        sourceRefId: movementSourceRefIds[0] ?? null,
      });
    } else {
      deadStatus = 'INDETERMINATE';
      deadSeverity = 'INDETERMINATE';
      deadQuality = 'INSUFFICIENT_DATA';
      deadConfidence = 'LOW';
      deadRationale = `Complete zero-movement window spans only ${movWindowSpanDays} days (< required threshold ${policy.deadStockInactivityThresholdDays} days); inactivity beyond window is unknown.`;
    }
  } else {
    deadStatus = 'INDETERMINATE';
    deadSeverity = 'INDETERMINATE';
    deadQuality = 'INSUFFICIENT_DATA';
    deadConfidence = 'LOW';
    deadRationale = 'Movement history lacks both lastMovementDate and explicit zero-movement full-window confirmation.';
  }

  const deadStock: DeadStockAssessment = {
    schemaVersion: DEAD_STOCK_EXCESS_SCHEMA_VERSION,
    status: deadStatus,
    riskSeverity: deadSeverity,
    dataQualityStatus: deadQuality,
    evidenceConfidence: deadConfidence,
    isVerifiedInactivity,
    isAssumedDeadFromZeroDemand: false,
    inactivityBasis,
    daysSinceLastMovement,
    verifiedInactiveWindowDays,
    lastMovementDate: movLastDate,
    observationWindow: movWindow,
    outboundQuantityInWindow: movOutboundQty,
    movementCountInWindow: movCount,
    movementSemanticType: movSemanticType,
    availableQuantity: availableQtyScaled !== null ? toNormalizedQty(availableQtyScaled) : null,
    appliedInactivityThresholdDays: policy.deadStockInactivityThresholdDays,
    sourceRefIds: Object.freeze([...movementSourceRefIds].sort()),
    rationale: deadRationale,
  };

  // 11. Assess Slow-Moving Stock (policy-gated by inactivity band and/or daily velocity)
  let slowStatus: SlowMovingStatus;
  let slowSeverity: MovementRiskSeverity;
  let slowQuality: MovementDataQualityStatus;
  let slowConfidence: MovementEvidenceConfidence;
  let slowBasis: SlowMovingStockAssessment['assessmentBasis'] = 'none';
  let slowRationale: string;

  const hasSlowInactivityRule = policy.slowMovingInactivityThresholdDays !== null;
  const hasSlowVelocityRule = policy.slowMovingMaxDailyVelocityScaled !== null;

  if (availabilityIsUnreliable) {
    slowStatus = 'UNRELIABLE_EVIDENCE';
    slowSeverity = 'INDETERMINATE';
    slowQuality = 'UNRELIABLE_EVIDENCE';
    slowConfidence = 'LOW';
    slowRationale = 'Stock availability evidence is unreliable; slow-moving status cannot be assessed.';
  } else if (availableQtyScaled === null) {
    slowStatus = 'UNAVAILABLE_NO_AVAILABLE_STOCK';
    slowSeverity = 'INDETERMINATE';
    slowQuality = 'INSUFFICIENT_DATA';
    slowConfidence = 'LOW';
    slowRationale = 'Available stock quantity is unavailable; slow-moving status is indeterminate.';
  } else if (availableQtyScaled === 0n) {
    slowStatus = 'NO_STOCK_ON_HAND';
    slowSeverity = 'NONE';
    slowQuality = baseFreshnessDegraded ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
    slowConfidence = availabilityIsStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
    slowRationale = 'Verified available stock is explicitly zero (0.000).';
  } else if (deadStatus === 'POTENTIAL_DEAD_STOCK') {
    slowStatus = 'ZERO_MOVEMENT_SEE_DEAD_STOCK';
    slowSeverity = 'MEDIUM';
    slowQuality = deadQuality;
    slowConfidence = deadConfidence;
    slowBasis = 'verified_movement_inactivity_band';
    slowRationale = 'Stock already met the stricter dead-stock inactivity threshold; see deadStock assessment.';
  } else if (!hasSlowInactivityRule && !hasSlowVelocityRule) {
    slowStatus = 'UNCONFIGURED_POLICY';
    slowSeverity = 'UNCONFIGURED_POLICY';
    slowQuality = baseFreshnessDegraded ? 'QUALIFIED' : 'VALID';
    slowConfidence = baseFreshnessDegraded ? 'UNVERIFIED' : 'MODERATE';
    slowRationale = 'No slow-moving policy threshold (inactivity days or max daily velocity) is configured.';
    findings.push({
      code: InventoryMovementRiskFindingCode.UnconfiguredSlowMovingPolicy,
      severity: 'info',
      field: 'policy.slowMovingInactivityThresholdDays',
      explanation: 'Slow-moving thresholds are unconfigured; no default thresholds are invented.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  } else {
    const inactivityEvaluated =
      hasSlowInactivityRule &&
      movPresent &&
      !movUnreliable &&
      !movStale &&
      !movIncomplete &&
      movHasCompleteHistory &&
      daysSinceLastMovement !== null;
    const inactivityHit =
      inactivityEvaluated &&
      daysSinceLastMovement! >= policy.slowMovingInactivityThresholdDays!;

    const velocityWindowOk =
      policy.slowMovingMinWindowDays === null ||
      (demandWindowDays !== null && demandWindowDays >= policy.slowMovingMinWindowDays);
    const velocityEvaluated =
      hasSlowVelocityRule &&
      !demandIsUnreliable &&
      selectedDailyDemandScaled !== null &&
      velocityWindowOk;
    const velocityHit =
      velocityEvaluated &&
      selectedDailyDemandScaled! <= policy.slowMovingMaxDailyVelocityScaled!;

    if (!inactivityEvaluated && !velocityEvaluated) {
      if (movUnreliable || demandIsUnreliable) {
        slowStatus = 'UNRELIABLE_EVIDENCE';
        slowQuality = 'UNRELIABLE_EVIDENCE';
      } else if (movStale) {
        slowStatus = 'STALE_EVIDENCE';
        slowQuality = 'STALE';
      } else if (hasSlowInactivityRule && !movPresent) {
        slowStatus = 'ABSENT_MOVEMENT_HISTORY';
        slowQuality = 'INSUFFICIENT_DATA';
      } else {
        slowStatus = 'INSUFFICIENT_DEMAND_EVIDENCE';
        slowQuality = 'INSUFFICIENT_DATA';
      }
      slowSeverity = 'INDETERMINATE';
      slowConfidence = 'LOW';
      slowRationale = 'Required verified movement history or eligible demand velocity is unavailable to evaluate configured slow-moving policy.';
    } else {
      if (inactivityEvaluated && velocityEvaluated) {
        slowBasis = selectedIsForecast ? 'non_calibrated_forecast_velocity' : 'both_inactivity_and_velocity';
      } else if (inactivityEvaluated) {
        slowBasis = 'verified_movement_inactivity_band';
      } else {
        slowBasis = selectedIsForecast ? 'non_calibrated_forecast_velocity' : 'verified_daily_demand_velocity';
      }

      if (inactivityHit || velocityHit) {
        slowStatus = 'SLOW_MOVING';
        slowSeverity = 'MEDIUM';
        slowQuality = baseFreshnessDegraded || availabilityIsIncomplete ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
        slowConfidence =
          availabilityIsStale
            ? 'LOW'
            : baseFreshnessDegraded
              ? 'UNVERIFIED'
              : selectedIsForecast && !inactivityHit
                ? 'MODERATE'
                : 'HIGH';
        slowRationale = inactivityHit && velocityHit
          ? `Stock meets both slow-moving inactivity (${daysSinceLastMovement} >= ${policy.slowMovingInactivityThresholdDays} days) and daily velocity (<= policy cap) thresholds.`
          : inactivityHit
            ? `Last verified movement was ${daysSinceLastMovement} days ago (>= slow-moving threshold ${policy.slowMovingInactivityThresholdDays} days).`
            : `Daily velocity (${toNormalizedQty(selectedDailyDemandScaled!)?.decimalString}) is at or below policy cap (${toNormalizedQty(policy.slowMovingMaxDailyVelocityScaled!)?.decimalString})${selectedIsForecast ? ' (non-calibrated forecast estimate)' : ''}.`;
        findings.push({
          code: InventoryMovementRiskFindingCode.SlowMovingStockDetected,
          severity: 'info',
          field: 'slowMoving',
          explanation: slowRationale,
          blocksAssessment: false,
          sourceRefId: movementSourceRefIds[0] ?? demandEvidenceId ?? null,
        });
      } else {
        slowStatus = 'NORMAL_MOVEMENT';
        slowSeverity = 'LOW';
        slowQuality = baseFreshnessDegraded || availabilityIsIncomplete ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
        slowConfidence =
          availabilityIsStale
            ? 'LOW'
            : baseFreshnessDegraded
              ? 'UNVERIFIED'
              : selectedIsForecast
                ? 'MODERATE'
                : 'HIGH';
        slowRationale = 'Stock movement/velocity does not breach configured slow-moving thresholds.';
      }
    }
  }

  const slowMoving: SlowMovingStockAssessment = {
    schemaVersion: DEAD_STOCK_EXCESS_SCHEMA_VERSION,
    status: slowStatus,
    riskSeverity: slowSeverity,
    dataQualityStatus: slowQuality,
    evidenceConfidence: slowConfidence,
    assessmentBasis: slowBasis,
    daysSinceLastMovement,
    dailyVelocityRate: selectedDailyDemandScaled !== null ? toNormalizedQty(selectedDailyDemandScaled) : null,
    isVelocityFromForecast: selectedIsForecast,
    isForecastCalibrated: false,
    appliedSlowMovingInactivityDays: policy.slowMovingInactivityThresholdDays,
    appliedMaxDailyVelocity:
      policy.slowMovingMaxDailyVelocityScaled !== null
        ? toNormalizedQty(policy.slowMovingMaxDailyVelocityScaled)
        : null,
    sourceRefIds: Object.freeze([...new Set([...movementSourceRefIds, ...demandSourceRefIds])].sort()),
    rationale: slowRationale,
  };

  // 12. Assess Excess Inventory (requires verified available stock + explicit policy + demand/cap basis)
  let excessStatus: ExcessInventoryStatus;
  let excessSeverity: MovementRiskSeverity;
  let excessQuality: MovementDataQualityStatus;
  let excessConfidence: MovementEvidenceConfidence;
  let excessBasis: ExcessInventoryAssessment['excessBasis'] = 'none';
  let estimatedDaysOfCoverage: ScaledDaysValue | null = null;
  let excessQuantityByCoverage: NormalizedEvidenceQuantity | null = null;
  let excessQuantityByCap: NormalizedEvidenceQuantity | null = null;
  let estimatedExcessQuantity: NormalizedEvidenceQuantity | null = null;
  let excessRationale: string;

  const hasCovRule = policy.excessCoverageThresholdDaysScaled !== null;
  const hasCapRule = policy.excessQuantityCapScaled !== null;

  if (availabilityIsUnreliable) {
    excessStatus = 'UNRELIABLE_EVIDENCE';
    excessSeverity = 'INDETERMINATE';
    excessQuality = 'UNRELIABLE_EVIDENCE';
    excessConfidence = 'LOW';
    excessRationale = 'Stock availability evidence is unreliable; excess inventory cannot be assessed.';
  } else if (availableQtyScaled === null) {
    excessStatus = 'UNAVAILABLE_NO_AVAILABLE_STOCK';
    excessSeverity = 'INDETERMINATE';
    excessQuality = 'INSUFFICIENT_DATA';
    excessConfidence = 'LOW';
    excessRationale = 'Available stock quantity is unavailable (never assumed zero); excess inventory cannot be inferred.';
  } else if (availableQtyScaled === 0n) {
    excessStatus = 'NO_STOCK_ON_HAND';
    excessSeverity = 'NONE';
    excessQuality = baseFreshnessDegraded ? 'QUALIFIED' : availabilityIsStale ? 'STALE' : 'VALID';
    excessConfidence = availabilityIsStale ? 'LOW' : baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH';
    excessRationale = 'Verified available stock is explicitly zero (0.000); no excess stock held.';
  } else if (!hasCovRule && !hasCapRule) {
    excessStatus = 'UNCONFIGURED_POLICY';
    excessSeverity = 'UNCONFIGURED_POLICY';
    excessQuality = baseFreshnessDegraded ? 'QUALIFIED' : 'VALID';
    excessConfidence = baseFreshnessDegraded ? 'UNVERIFIED' : 'MODERATE';
    excessRationale = 'No excess coverage threshold or quantity cap policy is configured.';
    findings.push({
      code: InventoryMovementRiskFindingCode.UnconfiguredExcessPolicy,
      severity: 'info',
      field: 'policy.excessCoverageThresholdDaysScaled',
      explanation: 'Excess-inventory thresholds are unconfigured; no default coverage target or cap is invented.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  } else {
    let capEvaluated = false;
    let capExceeded = false;
    let capExcessBigInt: bigint | null = null;

    if (hasCapRule) {
      capEvaluated = true;
      const cap = policy.excessQuantityCapScaled!;
      capExcessBigInt = availableQtyScaled > cap ? availableQtyScaled - cap : 0n;
      capExceeded = availableQtyScaled > cap;
      excessQuantityByCap = toNormalizedQty(capExcessBigInt);
    }

    let covEvaluated = false;
    let covExceeded = false;
    let covExcessBigInt: bigint | null = null;

    if (hasCovRule) {
      if (demandIsUnreliable) {
        // Explicit unreliable demand: cannot evaluate coverage basis
      } else if (selectedDailyDemandScaled === null) {
        if (!hasCapRule) {
          findings.push({
            code: InventoryMovementRiskFindingCode.MissingEligibleDemand,
            severity: 'warning',
            field: 'excessInventory',
            explanation: 'Excess coverage threshold is configured, but no eligible demand rate is available.',
            blocksAssessment: false,
            sourceRefId: null,
          });
        }
      } else if (selectedDailyDemandScaled === 0n) {
        findings.push({
          code: InventoryMovementRiskFindingCode.ZeroDemandRate,
          severity: 'warning',
          field: 'excessInventory.dailyDemandRate',
          explanation: 'Daily demand rate is zero; coverage days are undefined and excess coverage cannot be divided by zero.',
          blocksAssessment: false,
          sourceRefId: demandEvidenceId,
        });
      } else {
        // Reuse P3.8.4 coverage days if available and aligned; otherwise compute exact BigInt coverage days
        if (
          p384CoverageDays !== null &&
          selectedDemandBasis === 'p384_stock_health_coverage'
        ) {
          estimatedDaysOfCoverage = p384CoverageDays;
        } else {
          const numerator = availableQtyScaled * QUANTITY_SCALE_BIGINT;
          const covScaled = divideBigIntRounded(numerator, selectedDailyDemandScaled, policy.roundingMode);
          estimatedDaysOfCoverage = toScaledDaysValue(covScaled);
          if (!estimatedDaysOfCoverage) {
            findings.push({
              code: InventoryMovementRiskFindingCode.ArithmeticOverflow,
              severity: 'error',
              field: 'excessInventory.estimatedDaysOfCoverage',
              explanation: 'Estimated days of coverage exceeded MAX_INVENTORY_SCALED_QUANTITY.',
              blocksAssessment: true,
              sourceRefId: demandEvidenceId,
            });
            return failEarly();
          }
        }

        const targetQtyBigInt = divideBigIntRounded(
          selectedDailyDemandScaled * policy.excessCoverageThresholdDaysScaled!,
          QUANTITY_SCALE_BIGINT,
          policy.roundingMode,
        );
        if (targetQtyBigInt > MAX_INVENTORY_SCALED_QUANTITY) {
          findings.push({
            code: InventoryMovementRiskFindingCode.ArithmeticOverflow,
            severity: 'error',
            field: 'excessInventory.excessQuantityByCoverage',
            explanation: 'Target stock quantity exceeded MAX_INVENTORY_SCALED_QUANTITY.',
            blocksAssessment: true,
            sourceRefId: demandEvidenceId,
          });
          return failEarly();
        }
        covExcessBigInt = availableQtyScaled > targetQtyBigInt ? availableQtyScaled - targetQtyBigInt : 0n;
        const covDaysBigInt = BigInt(estimatedDaysOfCoverage.scaledInteger);
        covExceeded = covDaysBigInt > policy.excessCoverageThresholdDaysScaled!;
        excessQuantityByCoverage = toNormalizedQty(covExcessBigInt);
        covEvaluated = true;
      }
    }

    if (!capEvaluated && !covEvaluated) {
      if (demandIsUnreliable) {
        excessStatus = 'UNRELIABLE_EVIDENCE';
        excessQuality = 'UNRELIABLE_EVIDENCE';
        excessRationale = 'Demand evidence is unreliable; excess inventory cannot be inferred.';
      } else {
        excessStatus = 'UNAVAILABLE_NO_DEMAND_BASIS';
        excessQuality = 'INSUFFICIENT_DATA';
        excessRationale = 'Verified demand/coverage basis is unavailable or zero; excess inventory cannot be inferred.';
      }
      excessSeverity = 'INDETERMINATE';
      excessConfidence = 'LOW';
    } else {
      excessBasis =
        capEvaluated && covEvaluated
          ? 'both_coverage_and_quantity_cap'
          : covEvaluated
            ? 'coverage_threshold'
            : 'quantity_cap';

      const largestExcess =
        covExcessBigInt !== null && capExcessBigInt !== null
          ? (covExcessBigInt >= capExcessBigInt ? covExcessBigInt : capExcessBigInt)
          : (covExcessBigInt ?? capExcessBigInt ?? 0n);
      estimatedExcessQuantity = toNormalizedQty(largestExcess);

      const isExcess = covExceeded || capExceeded;
      excessStatus = isExcess ? 'POTENTIAL_EXCESS' : 'WITHIN_TARGET';
      excessSeverity = isExcess ? (covExceeded && capExceeded ? 'HIGH' : 'MEDIUM') : 'LOW';
      excessQuality =
        availabilityIsStale
          ? 'STALE'
          : baseFreshnessDegraded || availabilityIsIncomplete
            ? 'QUALIFIED'
            : 'VALID';
      excessConfidence =
        availabilityIsStale
          ? 'LOW'
          : baseFreshnessDegraded
            ? 'UNVERIFIED'
            : covEvaluated && selectedIsForecast && !capExceeded
              ? 'MODERATE'
              : 'HIGH';
      excessRationale = isExcess
        ? `Verified available stock (${toNormalizedQty(availableQtyScaled)?.decimalString}) exceeds configured ${excessBasis.replace(/_/g, ' ')} target by ${estimatedExcessQuantity?.decimalString ?? '0.000'} units${covEvaluated && selectedIsForecast ? ' (coverage uses non-calibrated forecast estimate)' : ''}.`
        : `Verified available stock is within configured ${excessBasis.replace(/_/g, ' ')} target.`;

      if (isExcess) {
        findings.push({
          code: InventoryMovementRiskFindingCode.PotentialExcessDetected,
          severity: 'warning',
          field: 'excessInventory',
          explanation: excessRationale,
          blocksAssessment: false,
          sourceRefId: demandEvidenceId ?? availabilitySourceRefId,
        });
      }
    }
  }

  const excessInventory: ExcessInventoryAssessment = {
    schemaVersion: DEAD_STOCK_EXCESS_SCHEMA_VERSION,
    status: excessStatus,
    riskSeverity: excessSeverity,
    dataQualityStatus: excessQuality,
    evidenceConfidence: excessConfidence,
    excessBasis,
    availabilityBasis,
    availableQuantity: availableQtyScaled !== null ? toNormalizedQty(availableQtyScaled) : null,
    demandBasis: selectedDemandBasis,
    dailyDemandRate: selectedDailyDemandScaled !== null ? toNormalizedQty(selectedDailyDemandScaled) : null,
    isDemandForecast: selectedIsForecast,
    isDemandCalibrated: false,
    estimatedDaysOfCoverage,
    targetCoverageThresholdDays:
      policy.excessCoverageThresholdDaysScaled !== null
        ? {
            scaledInteger: policy.excessCoverageThresholdDaysScaled.toString(),
            scale: QUANTITY_SCALE,
            decimalString: scaledQuantityToString(policy.excessCoverageThresholdDaysScaled as ScaledQuantity),
          }
        : null,
    targetMaxStockQuantity:
      policy.excessQuantityCapScaled !== null
        ? toNormalizedQty(policy.excessQuantityCapScaled)
        : null,
    excessQuantityByCoverage,
    excessQuantityByCap,
    estimatedExcessQuantity,
    roundingMode: policy.roundingMode,
    sourceRefIds: Object.freeze(
      [...new Set([availabilitySourceRefId, ...demandSourceRefIds].filter((v): v is string => !!v))].sort(),
    ),
    rationale: excessRationale,
  };

  // 13. Deterministic overall rollups (strictly separating risk severity from data quality & confidence)
  const overallRiskSeverity = worstRisk([
    deadStock.riskSeverity,
    slowMoving.riskSeverity,
    excessInventory.riskSeverity,
  ]);
  const overallDataQualityStatus = worstQuality([
    deadStock.dataQualityStatus,
    slowMoving.dataQualityStatus,
    excessInventory.dataQualityStatus,
    baseFreshnessDegraded ? 'QUALIFIED' : 'VALID',
  ]);
  const overallEvidenceConfidence = worstConfidence([
    deadStock.evidenceConfidence,
    slowMoving.evidenceConfidence,
    excessInventory.evidenceConfidence,
    baseFreshnessDegraded ? 'UNVERIFIED' : 'HIGH',
  ]);

  const { findings: sortedFindings, truncatedCount } = sortAndCapFindings(findings);
  const assessment: DeadStockExcessAssessment = deepFreeze({
    schemaVersion: DEAD_STOCK_EXCESS_SCHEMA_VERSION,
    algorithmVersion: DEAD_STOCK_EXCESS_ALGORITHM_VERSION,
    assessmentId: safeAssessmentId,
    tenantId: safeTenantId,
    tenantIdentitySource: 'auth_token',
    productId: safeProductId,
    warehouseId,
    baseUnitId,
    evaluationBusinessDate: evalDate,
    dateSemantics,
    evaluationTimezone,
    policyStatus: policy.status,
    appliedPolicyRef:
      policy.policyId && policy.policyVersion
        ? {
            policyId: policy.policyId,
            policyVersion: policy.policyVersion,
            deadStockInactivityThresholdDays: policy.deadStockInactivityThresholdDays,
            slowMovingInactivityThresholdDays: policy.slowMovingInactivityThresholdDays,
            slowMovingMaxDailyVelocityScaled:
              policy.slowMovingMaxDailyVelocityScaled !== null
                ? policy.slowMovingMaxDailyVelocityScaled.toString()
                : null,
            slowMovingMinWindowDays: policy.slowMovingMinWindowDays,
            excessCoverageThresholdDaysScaled:
              policy.excessCoverageThresholdDaysScaled !== null
                ? policy.excessCoverageThresholdDaysScaled.toString()
                : null,
            excessQuantityCapScaled:
              policy.excessQuantityCapScaled !== null
                ? policy.excessQuantityCapScaled.toString()
                : null,
            minDemandCoverageRatioBps: policy.minDemandCoverageRatioBps,
            allowNonCalibratedForecastForExcess: policy.allowNonCalibratedForecastForExcess,
            roundingMode: policy.roundingMode,
            maxEvidenceAgeMs: policy.maxEvidenceAgeMs,
          }
        : null,
    overallRiskSeverity,
    overallDataQualityStatus,
    overallEvidenceConfidence,
    deadStock,
    slowMoving,
    excessInventory,
    expiryReference,
    sourceProvenance: {
      availabilitySourceRefId,
      availabilitySourceSystem,
      availabilityObservedAtUtc,
      movementSourceRefIds: Object.freeze([...new Set(movementSourceRefIds)].sort()),
      demandEvidenceId,
      demandSourceRefIds: Object.freeze([...demandSourceRefIds].sort()),
      demandAlgorithmVersion,
      forecastConfidenceCalibration,
      stockHealthAssessmentId,
      expiryRiskAssessmentId,
    },
    severityCounts: countSeverities(findings),
    findings: sortedFindings,
    truncatedFindingCount: truncatedCount,
    limitations: Object.freeze(limitations),
    nonClaims: DEAD_STOCK_EXCESS_NON_CLAIMS,
  });

  return Object.freeze({
    ok: true,
    assessment,
    overallDataQualityStatus,
    overallEvidenceConfidence,
    findings: sortedFindings,
    truncatedFindingCount: truncatedCount,
  });
}

/**
 * Produce a strictly JSON-safe representation of a DeadStockExcessAssessment
 * (zero raw BigInt values).
 */
export function serializeDeadStockExcessAssessmentForJson(
  assessment: DeadStockExcessAssessment,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(assessment)) as Record<string, unknown>;
}
