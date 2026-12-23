/**
 * Pure, Deterministic Recommendation & Business Impact Engine
 * for DISTROVA Phase 2 (P3.8.8).
 *
 * DB-agnostic, isomorphic, strictly read-only, non-mutating, advisory-only.
 *
 * Reuses established DISTROVA authorities without duplication:
 * - P3.8.2 (`inventoryEvidenceContracts.ts`): `NormalizedEvidenceQuantity`,
 *   `InventoryDataQualitySeverity`, `parseStrictIsoTimestamp`, `parseScaledQuantityFromEvidence`
 * - P3.8.3 (`demandIntelligence.ts`): `DemandForecast` (non-calibrated isolation)
 * - P3.8.4 (`stockHealthRisk.ts`): `StockHealthAssessment`, `STOCK_HEALTH_RISK_SCHEMA_VERSION`
 * - P3.8.5 (`expiryBatchRisk.ts`): `ExpiryRiskAssessment`, `EXPIRY_BATCH_RISK_SCHEMA_VERSION`
 * - P3.8.6 (`deadStockExcessIntelligence.ts`): `DeadStockExcessAssessment`, `DEAD_STOCK_EXCESS_SCHEMA_VERSION`
 * - P3.8.7 (`warehouseIntelligence.ts`): `WarehouseIntelligenceSummary`, `WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION`
 * - P3.7.4 (`planningContracts.ts`, `replenishmentRecommendationRules.ts`, `transferQuantityPlanning.ts`):
 *   `PlanningOutcome`, `ReplenishmentRecommendationResult`, `TransferQuantityPlanResult`, `EvidenceCondition`
 * - Precision & Security (`constants.ts`, `money.ts`, `inventory.ts`, `security.ts`, `warehouse.ts`,
 *   `batchInventory.ts`, `securityTenantIsolationContracts.ts`):
 *   `QUANTITY_SCALE`, `MAX_INVENTORY_SCALED_QUANTITY`, `RoundingMode`, `paisaFromInteger`,
 *   `multiplyPaisaByScaledQuantity`, `paisaToDecimalString`, `AiAuthorityLevel`, `TenantContext`,
 *   `WarehouseAccessGrant`
 *
 * STRICT SCOPE BOUNDARIES (P3.8.8):
 * - Converts validated P3.8.4–P3.8.7 intelligence assessments (and optional caller-supplied
 *   P3.7.4 planning results + verified cost evidence) into deterministic, explainable,
 *   advisory-only recommendations and strictly bounded business-impact assessments.
 * - ZERO execution, ledger posting, reservations, PO/transfer creation, autonomous approval,
 *   duplicate planning/availability/demand/expiry/dead-stock calculations, AI/LLM calls,
 *   database/ORM, persistence, HTTP routes, UI, schedulers, or notifications.
 * - ZERO invented weights, thresholds, priorities, unit costs, prices, margins, or savings.
 * - NEVER calls `Date.now()`, `Math.random()`, `localeCompare()`, or reads system timezone.
 * - Preserves `WAREHOUSE_POSTING_DISABLED`, `MW-GAP-10`, Production Blockers A & B, `HIGH-01`.
 */

import {
  validateBatchIdentifierStrict,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import {
  DEAD_STOCK_EXCESS_SCHEMA_VERSION,
  type DeadStockExcessAssessment,
} from './deadStockExcessIntelligence.ts';
import {
  DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  type DemandForecast,
} from './demandIntelligence.ts';
import {
  EXPIRY_BATCH_RISK_SCHEMA_VERSION,
  type ExpiryRiskAssessment,
} from './expiryBatchRisk.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  parseScaledQuantityFromEvidence,
  parseStrictIsoTimestamp,
  type InventoryDataQualitySeverity,
  type NormalizedEvidenceQuantity,
} from './inventoryEvidenceContracts.ts';
import {
  multiplyPaisaByScaledQuantity,
  paisaFromInteger,
  paisaToDecimalString,
  RoundingMode,
  type PaisaAmount,
} from './money.ts';
import { EvidenceCondition, PlanningOutcome } from './planningContracts.ts';
import type { ReplenishmentRecommendationResult } from './replenishmentRecommendationRules.ts';
import type {
  TenantContext,
  TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import {
  STOCK_HEALTH_RISK_SCHEMA_VERSION,
  type StockHealthAssessment,
} from './stockHealthRisk.ts';
import type { TransferQuantityPlanResult } from './transferQuantityPlanning.ts';
import type { WarehouseId } from './warehouse.ts';
import {
  WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION,
  type WarehouseIntelligenceSummary,
} from './warehouseIntelligence.ts';

// ---------------------------------------------------------------------------
// Versions, Bounds & Safety Constants
// ---------------------------------------------------------------------------

export const RECOMMENDATION_ENGINE_SCHEMA_VERSION = 'p3.8.8.v1' as const;
export const RECOMMENDATION_ENGINE_ALGORITHM_VERSION = 'recommendation-impact-engine-v1' as const;

export const MAX_SOURCE_ASSESSMENTS = 100 as const;
export const MAX_VALUATION_RECORDS = 100 as const;
export const MAX_RECOMMENDATIONS = 200 as const;
const MAX_FINDINGS = 200;
const MAX_COLLECTION_SIZE_DEFAULT = 250;
const MAX_NESTING_DEPTH_DEFAULT = 20;
const MAX_TOTAL_NODES_DEFAULT = 15_000;
const MAX_EXPOSURE_PAISA = 9_000_000_000_000_000_000n;
const MAX_SAFE_STRING_LEN = 256;

const DANGEROUS_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const ISO_CURRENCY_PATTERN = /^[A-Z]{3}$/;

export const TRUSTED_VALUATION_SOURCES: ReadonlySet<string> = new Set([
  'verified_cost_master',
  'erp_valuation_ledger',
  'caller_verified_cost_evidence',
]);

// ---------------------------------------------------------------------------
// Public Enums & Status Types
// ---------------------------------------------------------------------------

export type RecommendationPriority =
  | 'P1_CRITICAL'
  | 'P2_HIGH'
  | 'P3_MEDIUM'
  | 'P4_LOW'
  | 'UNPRIORITIZED_POLICY_REQUIRED'
  | 'QUALIFIED_REVIEW_ONLY';

export type RecommendationActionType =
  | 'REVIEW_STOCKOUT_RISK'
  | 'REQUEST_REPLENISHMENT_PLAN_EVALUATION'
  | 'REVIEW_EXPIRED_BATCHES'
  | 'REVIEW_NEAR_EXPIRY_BATCHES'
  | 'INVESTIGATE_DEAD_STOCK'
  | 'INVESTIGATE_SLOW_MOVING_STOCK'
  | 'INVESTIGATE_EXCESS_INVENTORY'
  | 'EVALUATE_WAREHOUSE_DISTRIBUTION_IMBALANCE'
  | 'REQUEST_TRANSFER_PLAN_EVALUATION'
  | 'QUALIFIED_EVIDENCE_REVIEW';

export type RecommendationStatus =
  | 'ADVISORY_READY'
  | 'QUALIFIED_NON_ACTIONABLE'
  | 'BLOCKED_EVIDENCE';

export type RecommendationSeverity =
  | 'CRITICAL'
  | 'HIGH'
  | 'MEDIUM'
  | 'LOW'
  | 'INFO'
  | 'INDETERMINATE';

export type RecommendationDataQualityStatus =
  | 'VALID'
  | 'QUALIFIED'
  | 'STALE'
  | 'INSUFFICIENT_DATA'
  | 'UNRELIABLE_EVIDENCE'
  | 'INVALID';

export type RecommendationEvidenceConfidence =
  | 'HIGH'
  | 'MODERATE'
  | 'LOW'
  | 'UNVERIFIED'
  | 'INVALID';

export type BusinessImpactStatus =
  | 'VERIFIED_FINANCIAL_AND_OPERATIONAL'
  | 'OPERATIONAL_ONLY_NO_VALUATION'
  | 'NOT_ASSESSABLE'
  | 'UNCONFIGURED_POLICY';

export type FinancialImpactStatus =
  | 'VERIFIED_EXPOSURE_CALCULATED'
  | 'NOT_ASSESSABLE_MISSING_VALUATION'
  | 'NOT_ASSESSABLE_MISSING_QUANTITY'
  | 'NOT_ASSESSABLE_UNIT_MISMATCH'
  | 'NOT_ASSESSABLE_SCOPE_MISMATCH'
  | 'NOT_ASSESSABLE_STALE_OR_UNRELIABLE'
  | 'NOT_ASSESSABLE_UNCONFIGURED_POLICY'
  | 'NOT_ASSESSABLE_OVERFLOW';

export type RecommendationSourceDomain =
  | 'p383_demand_forecast'
  | 'p384_stock_health'
  | 'p385_expiry_risk'
  | 'p386_dead_stock_excess'
  | 'p387_warehouse_intelligence'
  | 'p374_replenishment_plan'
  | 'p374_transfer_plan';

export enum RecommendationEngineFindingCode {
  MalformedInput = 'REC_MALFORMED_INPUT',
  UnsafeObjectStructure = 'REC_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'REC_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'REC_STRUCTURE_LIMIT_EXCEEDED',
  InvalidIdentifier = 'REC_INVALID_IDENTIFIER',
  UntrustedTenantContext = 'REC_UNTRUSTED_TENANT_CONTEXT',
  UnverifiableTenantIdentity = 'REC_UNVERIFIABLE_TENANT_IDENTITY',
  CrossTenantEvidence = 'REC_CROSS_TENANT_EVIDENCE',
  UnverifiableWarehouseReference = 'REC_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'REC_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  ScopeMismatch = 'REC_SCOPE_MISMATCH',
  UnitMismatch = 'REC_UNIT_MISMATCH',
  InvalidSourceAssessment = 'REC_INVALID_SOURCE_ASSESSMENT',
  StaleSourceEvidence = 'REC_STALE_SOURCE_EVIDENCE',
  IncompleteOrMissingSourceEvidence = 'REC_INCOMPLETE_OR_MISSING_SOURCE_EVIDENCE',
  UnreliableSourceEvidence = 'REC_UNRELIABLE_SOURCE_EVIDENCE',
  NonCalibratedForecastQualified = 'REC_NON_CALIBRATED_FORECAST_QUALIFIED',
  DuplicateFindingMerged = 'REC_DUPLICATE_FINDING_MERGED',
  ContradictoryRecommendations = 'REC_CONTRADICTORY_RECOMMENDATIONS',
  InvalidPolicy = 'REC_INVALID_POLICY',
  UnconfiguredPrioritizationPolicy = 'REC_UNCONFIGURED_PRIORITIZATION_POLICY',
  UnconfiguredFinancialPolicy = 'REC_UNCONFIGURED_FINANCIAL_POLICY',
  MissingFinancialValuation = 'REC_MISSING_FINANCIAL_VALUATION',
  UntrustedValuationSource = 'REC_UNTRUSTED_VALUATION_SOURCE',
  InvalidValuationRecord = 'REC_INVALID_VALUATION_RECORD',
  DuplicateValuationRecord = 'REC_DUPLICATE_VALUATION_RECORD',
  ConflictingValuationRecords = 'REC_CONFLICTING_VALUATION_RECORDS',
  InvalidPlanningHandoff = 'REC_INVALID_PLANNING_HANDOFF',
  InvalidTimestamp = 'REC_INVALID_TIMESTAMP',
  FutureDatedEvidence = 'REC_FUTURE_DATED_EVIDENCE',
  ArithmeticOverflow = 'REC_ARITHMETIC_OVERFLOW',
}

// ---------------------------------------------------------------------------
// Non-Claims & Governance Contract
// ---------------------------------------------------------------------------

export interface RecommendationNonClaims {
  readonly isAutonomousApproval: false;
  readonly isExecutableAction: false;
  readonly requiresHumanApproval: true;
  readonly isStockLedgerMutation: false;
  readonly isFinancialPosting: false;
  readonly isPurchaseOrderCreated: false;
  readonly isTransferCreated: false;
  readonly isReplenishmentPlannerAuthority: false;
  readonly isAvailabilityCalculator: false;
  readonly isForecastGenerator: false;
  readonly isExpiryClassifier: false;
  readonly isDeadOrExcessCalculator: false;
  readonly isWarehouseIntelligenceAuthority: false;
  readonly isLlmOrAiGenerated: false;
  readonly isPersisted: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const RECOMMENDATION_NON_CLAIMS: RecommendationNonClaims = Object.freeze({
  isAutonomousApproval: false,
  isExecutableAction: false,
  requiresHumanApproval: true,
  isStockLedgerMutation: false,
  isFinancialPosting: false,
  isPurchaseOrderCreated: false,
  isTransferCreated: false,
  isReplenishmentPlannerAuthority: false,
  isAvailabilityCalculator: false,
  isForecastGenerator: false,
  isExpiryClassifier: false,
  isDeadOrExcessCalculator: false,
  isWarehouseIntelligenceAuthority: false,
  isLlmOrAiGenerated: false,
  isPersisted: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Input & Policy Contracts
// ---------------------------------------------------------------------------

export interface RecommendationPriorityWeights {
  readonly criticalSeverityWeight: number;
  readonly highSeverityWeight: number;
  readonly mediumSeverityWeight: number;
  readonly lowSeverityWeight: number;
  readonly expiryRiskBonus: number;
  readonly stockoutRiskBonus: number;
  readonly distributionImbalanceBonus: number;
  readonly deadOrExcessBonus: number;
}

export interface RecommendationPriorityThresholds {
  readonly p1CriticalMinScore: number;
  readonly p2HighMinScore: number;
  readonly p3MediumMinScore: number;
}

export interface RecommendationPolicy {
  readonly policyId: string;
  readonly policyVersion: string;
  /** Explicit caller approval for computing monetary exposure from verified valuations. */
  readonly allowFinancialImpactCalculation: boolean;
  /** Explicit opt-in for generating qualified recommendations backed by non-calibrated forecasts. */
  readonly allowNonCalibratedForecastRecommendations: boolean;
  /** Optional freshness threshold (ms) checked against explicit `options.referenceTime`. */
  readonly maxEvidenceAgeMs?: number | null;
  /** Required when `allowFinancialImpactCalculation: true` — zero invented defaults. */
  readonly financialRoundingMode: RoundingMode | null;
  /** Must be null when unconfigured — zero invented weights. */
  readonly priorityWeights: RecommendationPriorityWeights | null;
  /** Must be null when unconfigured — zero invented thresholds. */
  readonly priorityThresholds: RecommendationPriorityThresholds | null;
  /** Optional deterministic action-type tie-break precedence (first = highest). */
  readonly actionTypeTieBreakOrder?: readonly RecommendationActionType[] | null;
}

export interface VerifiedFinancialValuationInput {
  readonly valuationId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  /** Warehouse-specific cost or null for tenant-wide product standard cost. */
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId;
  /** 3-letter uppercase ISO-4217 code (e.g. "PKR", "USD"). */
  readonly currency: string;
  readonly valuationBasis: 'unit_cost' | 'carrying_value_basis' | 'disposal_cost_basis';
  /** Exact integer paisa string (e.g. "25000" for 250.00 major units) — NO floats. */
  readonly unitCostPaisa: string;
  readonly sourceRefId: string;
  readonly sourceSystem: string;
  readonly observedAt: string;
  readonly condition: EvidenceCondition;
}

export interface RecommendationEngineInput {
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly stockHealthAssessments?: readonly StockHealthAssessment[];
  readonly expiryRiskAssessments?: readonly ExpiryRiskAssessment[];
  readonly deadStockExcessAssessments?: readonly DeadStockExcessAssessment[];
  readonly warehouseIntelligenceSummaries?: readonly WarehouseIntelligenceSummary[];
  readonly demandForecasts?: readonly DemandForecast[];
  /** Optional pre-evaluated P3.7.4 replenishment results (attached read-only, never recalculated). */
  readonly replenishmentPlanResults?: readonly ReplenishmentRecommendationResult[];
  /** Optional pre-evaluated P3.7.4 transfer plan results (attached read-only, never recalculated). */
  readonly transferPlanResults?: readonly TransferQuantityPlanResult[];
  /** Optional verified financial valuation evidence (never invented when absent). */
  readonly verifiedValuations?: readonly VerifiedFinancialValuationInput[];
  readonly policy?: RecommendationPolicy | null;
}

export interface RecommendationEngineOptions {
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

export interface RecommendationEngineFinding {
  readonly code: RecommendationEngineFindingCode;
  readonly severity: InventoryDataQualitySeverity;
  readonly tenantId: string | null;
  readonly productId: string | null;
  readonly warehouseId: string | null;
  readonly field: string;
  readonly explanation: string;
  readonly blocksAssessment: boolean;
  readonly sourceRefId: string | null;
}

export interface RecommendationEvidence {
  readonly sourceDomain: RecommendationSourceDomain;
  readonly sourceAssessmentId: string;
  readonly sourceSchemaVersion: string;
  readonly sourceAlgorithmVersion: string | null;
  readonly tenantId: TenantId;
  readonly productId: ProductId | null;
  readonly warehouseId: WarehouseId | null;
  readonly batchId: BatchId | null;
  readonly sourceFindingCodes: readonly string[];
  readonly sourceRefIds: readonly string[];
  readonly dataQualityStatus: string;
  readonly evidenceConfidence: string;
  readonly isForecastBased: boolean;
  readonly isForecastCalibrated: false;
  readonly observedAtUtc: string | null;
}

export interface OperationalImpactAssessment {
  readonly quantityAtRisk: NormalizedEvidenceQuantity | null;
  readonly unitId: UnitId | null;
  readonly affectedWarehouseCount: number | null;
  readonly affectedBatchCount: number | null;
  readonly estimatedDaysOfCoverage: string | null;
  readonly isEstimateOnly: true;
  readonly basisDescription: string;
}

export interface FinancialImpactAssessment {
  readonly status: FinancialImpactStatus;
  readonly currency: string | null;
  readonly exposureBasis:
    | 'at_risk_cost_exposure'
    | 'excess_carrying_exposure'
    | 'expired_cost_exposure'
    | 'unavailable';
  readonly unitCostPaisa: string | null;
  readonly amountPaisa: string | null;
  readonly amountDecimalString: string | null;
  readonly roundingMode: RoundingMode | null;
  readonly valuationSourceRefId: string | null;
  readonly valuationSourceSystem: string | null;
  readonly isVerifiedCostBasis: boolean;
  /** Hard boundary: never claims speculative savings, margin, revenue, or loss guarantees. */
  readonly isProjectedSavingsOrMargin: false;
  readonly disclaimer: string;
}

export interface BusinessImpactAssessment {
  readonly status: BusinessImpactStatus;
  readonly operationalImpact: OperationalImpactAssessment;
  readonly financialImpact: FinancialImpactAssessment;
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
}

export interface RecommendationPlanningHandoff {
  readonly authority: 'p374_replenishment_rules' | 'p374_transfer_quantity_planning' | null;
  readonly planId: string | null;
  readonly outcome: PlanningOutcome | null;
  readonly recommendedQty: string | null;
  readonly requiresHumanReview: true;
  readonly isExecuted: false;
  readonly isDuplicatedCalculation: false;
}

export interface InventoryRecommendation {
  readonly recommendationId: string;
  readonly actionType: RecommendationActionType;
  readonly status: RecommendationStatus;
  readonly priority: RecommendationPriority;
  readonly priorityScore: number | null;
  readonly priorityRank: number;
  readonly severity: RecommendationSeverity;
  readonly confidence: RecommendationEvidenceConfidence;
  readonly dataQualityStatus: RecommendationDataQualityStatus;
  readonly tenantId: TenantId;
  readonly productId: ProductId | null;
  readonly warehouseId: WarehouseId | null;
  readonly batchIds: readonly BatchId[];
  readonly title: string;
  readonly rationale: string;
  readonly evidence: readonly RecommendationEvidence[];
  readonly impact: BusinessImpactAssessment;
  readonly planningHandoff: RecommendationPlanningHandoff;
  readonly constraints: readonly string[];
  readonly dependencies: readonly string[];
  readonly missingEvidence: readonly string[];
  readonly conflictingRecommendationIds: readonly string[];
  readonly isForecastBased: boolean;
  readonly isForecastCalibrated: false;
  readonly requiresHumanApproval: true;
  readonly isExecutable: false;
  readonly nonClaims: RecommendationNonClaims;
}

export interface RecommendationContradiction {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly recommendationIds: readonly string[];
  readonly actionTypes: readonly RecommendationActionType[];
  readonly reason: string;
}

export interface RecommendationAssessment {
  readonly schemaVersion: typeof RECOMMENDATION_ENGINE_SCHEMA_VERSION;
  readonly algorithmVersion: typeof RECOMMENDATION_ENGINE_ALGORITHM_VERSION;
  readonly assessmentId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly policyStatus: 'CONFIGURED' | 'PARTIAL_UNCONFIGURED' | 'UNCONFIGURED' | 'INVALID';
  readonly appliedPolicyRef: {
    readonly policyId: string;
    readonly policyVersion: string;
    readonly allowFinancialImpactCalculation: boolean;
    readonly allowNonCalibratedForecastRecommendations: boolean;
    readonly maxEvidenceAgeMs: number | null;
    readonly financialRoundingMode: RoundingMode | null;
    readonly priorityWeightsConfigured: boolean;
    readonly priorityThresholdsConfigured: boolean;
  } | null;
  readonly overallDataQualityStatus: RecommendationDataQualityStatus;
  readonly overallEvidenceConfidence: RecommendationEvidenceConfidence;
  readonly recommendationCount: number;
  readonly actionableAdvisoryCount: number;
  readonly qualifiedNonActionableCount: number;
  readonly suppressedDuplicateCount: number;
  readonly contradictionCount: number;
  readonly recommendations: readonly InventoryRecommendation[];
  readonly contradictions: readonly RecommendationContradiction[];
  readonly severityCounts: Readonly<Record<InventoryDataQualitySeverity, number>>;
  readonly findings: readonly RecommendationEngineFinding[];
  readonly truncatedFindingCount: number;
  readonly limitations: readonly string[];
  readonly nonClaims: RecommendationNonClaims;
}

export interface RecommendationEngineResult {
  readonly ok: boolean;
  readonly assessment: RecommendationAssessment | null;
  readonly overallDataQualityStatus: RecommendationDataQualityStatus;
  readonly overallEvidenceConfidence: RecommendationEvidenceConfidence;
  readonly findings: readonly RecommendationEngineFinding[];
  readonly truncatedFindingCount: number;
}

// ---------------------------------------------------------------------------
// Pure Internal Helpers (No Floats, No Getters, No Date.now(), No Mutation)
// ---------------------------------------------------------------------------

function readOwnDataProp(
  obj: Record<string, unknown>,
  key: string,
): { readonly present: boolean; readonly isAccessor: boolean; readonly value: unknown } {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc) return { present: false, isAccessor: false, value: undefined };
  if ('get' in desc || 'set' in desc) return { present: true, isAccessor: true, value: undefined };
  return { present: true, isAccessor: false, value: desc.value };
}

function isPlainObjectSafe(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function compareStringsOrdinal(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) deepFreeze(obj[i], seen);
  } else {
    for (const key of Object.keys(obj)) {
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (desc && 'value' in desc) deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function scanObjectSafety(
  root: unknown,
  rootPath: string,
  limits: { maxCollectionSize: number; maxNestingDepth: number; maxTotalNodes: number },
  findings: RecommendationEngineFinding[],
): boolean {
  let nodes = 0;
  const activeStack = new WeakSet<object>();

  function visit(val: unknown, path: string, depth: number): boolean {
    if (val === null || typeof val !== 'object') {
      if (typeof val === 'function' || typeof val === 'symbol') {
        findings.push({
          code: RecommendationEngineFindingCode.UnsafeObjectStructure,
          severity: 'error',
          tenantId: null,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: `Disallowed value type "${typeof val}" detected.`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return false;
      }
      return true;
    }

    nodes += 1;
    if (nodes > limits.maxTotalNodes) {
      findings.push({
        code: RecommendationEngineFindingCode.StructureLimitExceeded,
        severity: 'error',
        tenantId: null,
        productId: null,
        warehouseId: null,
        field: path,
        explanation: `Input node count exceeded maxTotalNodes (${limits.maxTotalNodes}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    if (depth > limits.maxNestingDepth) {
      findings.push({
        code: RecommendationEngineFindingCode.StructureLimitExceeded,
        severity: 'error',
        tenantId: null,
        productId: null,
        warehouseId: null,
        field: path,
        explanation: `Nesting depth exceeded maxNestingDepth (${limits.maxNestingDepth}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }

    const obj = val as object;
    if (activeStack.has(obj)) {
      findings.push({
        code: RecommendationEngineFindingCode.UnsafeObjectStructure,
        severity: 'error',
        tenantId: null,
        productId: null,
        warehouseId: null,
        field: path,
        explanation: 'Cyclic object reference detected in input.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }

    activeStack.add(obj);
    try {
      if (Array.isArray(obj)) {
        if (obj.length > limits.maxCollectionSize) {
          findings.push({
            code: RecommendationEngineFindingCode.StructureLimitExceeded,
            severity: 'error',
            tenantId: null,
            productId: null,
            warehouseId: null,
            field: path,
            explanation: `Array length ${obj.length} exceeds maxCollectionSize (${limits.maxCollectionSize}).`,
            blocksAssessment: true,
            sourceRefId: null,
          });
          return false;
        }
        for (let i = 0; i < obj.length; i++) {
          const desc = Object.getOwnPropertyDescriptor(obj, i);
          if (!desc) continue;
          if ('get' in desc || 'set' in desc) {
            findings.push({
              code: RecommendationEngineFindingCode.UnsafeObjectStructure,
              severity: 'error',
              tenantId: null,
              productId: null,
              warehouseId: null,
              field: `${path}[${i}]`,
              explanation: 'Accessor/getter property detected on array element.',
              blocksAssessment: true,
              sourceRefId: null,
            });
            return false;
          }
          if (!visit(desc.value, `${path}[${i}]`, depth + 1)) return false;
        }
        return true;
      }

      if (!isPlainObjectSafe(obj)) {
        findings.push({
          code: RecommendationEngineFindingCode.UnsafeObjectStructure,
          severity: 'error',
          tenantId: null,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'Non-plain object instance (e.g. Date, RegExp, Map, Set, class) rejected.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return false;
      }

      const keys = Object.getOwnPropertyNames(obj);
      for (const key of keys) {
        if (DANGEROUS_KEYS.has(key)) {
          findings.push({
            code: RecommendationEngineFindingCode.PrototypePollutionKey,
            severity: 'critical',
            tenantId: null,
            productId: null,
            warehouseId: null,
            field: `${path}.${key}`,
            explanation: `Forbidden prototype-pollution key "${key}" detected.`,
            blocksAssessment: true,
            sourceRefId: null,
          });
          return false;
        }
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        if (!desc) continue;
        if ('get' in desc || 'set' in desc) {
          findings.push({
            code: RecommendationEngineFindingCode.UnsafeObjectStructure,
            severity: 'error',
            tenantId: null,
            productId: null,
            warehouseId: null,
            field: `${path}.${key}`,
            explanation: `Accessor/getter property "${key}" rejected without invocation.`,
            blocksAssessment: true,
            sourceRefId: null,
          });
          return false;
        }
        if (!visit(desc.value, `${path}.${key}`, depth + 1)) return false;
      }
      return true;
    } finally {
      activeStack.delete(obj);
    }
  }

  return visit(root, rootPath, 0);
}

/** Deterministic FNV-1a 64-bit hex digest using exact BigInt math (pure, isomorphic, no crypto). */
function deterministicRecId(canonicalKey: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < canonicalKey.length; i++) {
    hash ^= BigInt(canonicalKey.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return `rec-${hash.toString(16).padStart(16, '0')}`;
}

function validateSafeString(raw: unknown, maxLen = MAX_SAFE_STRING_LEN): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > maxLen) return null;
  if (raw !== raw.trim()) return null;
  if (/[\u0000-\u001F\u007F]/.test(raw)) return null;
  return raw;
}

function capFindings(
  findings: RecommendationEngineFinding[],
): { readonly capped: readonly RecommendationEngineFinding[]; readonly truncated: number } {
  const sorted = findings.slice().sort((a, b) => {
    const s = compareStringsOrdinal(a.severity, b.severity);
    if (s !== 0) return s;
    const c = compareStringsOrdinal(a.code, b.code);
    if (c !== 0) return c;
    const t = compareStringsOrdinal(a.tenantId ?? '', b.tenantId ?? '');
    if (t !== 0) return t;
    const w = compareStringsOrdinal(a.warehouseId ?? '', b.warehouseId ?? '');
    if (w !== 0) return w;
    const p = compareStringsOrdinal(a.productId ?? '', b.productId ?? '');
    if (p !== 0) return p;
    return compareStringsOrdinal(a.field, b.field);
  });
  if (sorted.length <= MAX_FINDINGS) {
    return { capped: sorted, truncated: 0 };
  }
  return { capped: sorted.slice(0, MAX_FINDINGS), truncated: sorted.length - MAX_FINDINGS };
}

function countSeverities(
  findings: readonly RecommendationEngineFinding[],
): Readonly<Record<InventoryDataQualitySeverity, number>> {
  let critical = 0;
  let error = 0;
  let warning = 0;
  let info = 0;
  for (const f of findings) {
    if (f.severity === 'critical') critical += 1;
    else if (f.severity === 'error') error += 1;
    else if (f.severity === 'warning') warning += 1;
    else info += 1;
  }
  return { critical, error, warning, info };
}

const SEVERITY_RANK: Readonly<Record<RecommendationSeverity, number>> = {
  CRITICAL: 5,
  HIGH: 4,
  MEDIUM: 3,
  LOW: 2,
  INFO: 1,
  INDETERMINATE: 0,
};

const DATA_QUALITY_RANK: Readonly<Record<RecommendationDataQualityStatus, number>> = {
  INVALID: 6,
  UNRELIABLE_EVIDENCE: 5,
  STALE: 4,
  INSUFFICIENT_DATA: 3,
  QUALIFIED: 2,
  VALID: 1,
};

const CONFIDENCE_RANK: Readonly<Record<RecommendationEvidenceConfidence, number>> = {
  INVALID: 5,
  UNVERIFIED: 4,
  LOW: 3,
  MODERATE: 2,
  HIGH: 1,
};

function worsenQuality(
  a: RecommendationDataQualityStatus,
  b: RecommendationDataQualityStatus,
): RecommendationDataQualityStatus {
  return DATA_QUALITY_RANK[b] > DATA_QUALITY_RANK[a] ? b : a;
}

function worsenConfidence(
  a: RecommendationEvidenceConfidence,
  b: RecommendationEvidenceConfidence,
): RecommendationEvidenceConfidence {
  return CONFIDENCE_RANK[b] > CONFIDENCE_RANK[a] ? b : a;
}

function maxSeverity(a: RecommendationSeverity, b: RecommendationSeverity): RecommendationSeverity {
  return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a;
}

function mapUpstreamQuality(q: string | null | undefined): RecommendationDataQualityStatus {
  if (q === 'VALID') return 'VALID';
  if (q === 'QUALIFIED') return 'QUALIFIED';
  if (q === 'STALE') return 'STALE';
  if (q === 'INSUFFICIENT_DATA') return 'INSUFFICIENT_DATA';
  if (q === 'UNRELIABLE_EVIDENCE') return 'UNRELIABLE_EVIDENCE';
  return 'INVALID';
}

function mapUpstreamConfidence(c: string | null | undefined): RecommendationEvidenceConfidence {
  if (c === 'HIGH') return 'HIGH';
  if (c === 'MODERATE') return 'MODERATE';
  if (c === 'LOW') return 'LOW';
  if (c === 'UNVERIFIED') return 'UNVERIFIED';
  return 'INVALID';
}

function mapRiskSeverity(s: string | null | undefined): RecommendationSeverity {
  if (s === 'CRITICAL') return 'CRITICAL';
  if (s === 'HIGH') return 'HIGH';
  if (s === 'MEDIUM') return 'MEDIUM';
  if (s === 'LOW') return 'LOW';
  if (s === 'NONE') return 'INFO';
  return 'INDETERMINATE';
}

function isNonNegativeSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function isPositiveSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function isValidRoundingMode(v: unknown): v is RoundingMode {
  return v === RoundingMode.HalfUp || v === RoundingMode.Floor || v === RoundingMode.Trunc;
}

const VALID_ACTION_TYPES: ReadonlySet<string> = new Set<RecommendationActionType>([
  'REVIEW_STOCKOUT_RISK',
  'REQUEST_REPLENISHMENT_PLAN_EVALUATION',
  'REVIEW_EXPIRED_BATCHES',
  'REVIEW_NEAR_EXPIRY_BATCHES',
  'INVESTIGATE_DEAD_STOCK',
  'INVESTIGATE_SLOW_MOVING_STOCK',
  'INVESTIGATE_EXCESS_INVENTORY',
  'EVALUATE_WAREHOUSE_DISTRIBUTION_IMBALANCE',
  'REQUEST_TRANSFER_PLAN_EVALUATION',
  'QUALIFIED_EVIDENCE_REVIEW',
]);

const DEFAULT_TIE_BREAK_ORDER: readonly RecommendationActionType[] = Object.freeze([
  'REVIEW_EXPIRED_BATCHES',
  'REVIEW_STOCKOUT_RISK',
  'REQUEST_REPLENISHMENT_PLAN_EVALUATION',
  'REVIEW_NEAR_EXPIRY_BATCHES',
  'REQUEST_TRANSFER_PLAN_EVALUATION',
  'EVALUATE_WAREHOUSE_DISTRIBUTION_IMBALANCE',
  'INVESTIGATE_DEAD_STOCK',
  'INVESTIGATE_EXCESS_INVENTORY',
  'INVESTIGATE_SLOW_MOVING_STOCK',
  'QUALIFIED_EVIDENCE_REVIEW',
]);

// ---------------------------------------------------------------------------
// Internal Candidate & Valuation Structures
// ---------------------------------------------------------------------------

interface ValidatedValuation {
  readonly valuationId: string;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId;
  readonly currency: string;
  readonly valuationBasis: 'unit_cost' | 'carrying_value_basis' | 'disposal_cost_basis';
  readonly unitCostPaisa: PaisaAmount;
  readonly sourceRefId: string;
  readonly sourceSystem: string;
  readonly observedAtUtc: string;
  readonly observedAtMs: number;
  readonly isStale: boolean;
  readonly isReliable: boolean;
}

interface CandidateDraft {
  readonly actionType: RecommendationActionType;
  readonly status: RecommendationStatus;
  readonly severity: RecommendationSeverity;
  readonly confidence: RecommendationEvidenceConfidence;
  readonly dataQualityStatus: RecommendationDataQualityStatus;
  readonly tenantId: TenantId;
  readonly productId: ProductId | null;
  readonly warehouseId: WarehouseId | null;
  readonly batchIds: BatchId[];
  readonly title: string;
  readonly rationale: string;
  readonly evidence: RecommendationEvidence[];
  readonly quantityAtRisk: NormalizedEvidenceQuantity | null;
  readonly unitId: UnitId | null;
  readonly affectedWarehouseCount: number | null;
  readonly affectedBatchCount: number | null;
  readonly estimatedDaysOfCoverage: string | null;
  readonly basisDescription: string;
  readonly exposureBasis:
    | 'at_risk_cost_exposure'
    | 'excess_carrying_exposure'
    | 'expired_cost_exposure'
    | 'unavailable';
  readonly planningHandoff: RecommendationPlanningHandoff;
  readonly constraints: string[];
  readonly dependencies: string[];
  readonly missingEvidence: string[];
  readonly assumptions: string[];
  readonly limitations: string[];
  readonly isForecastBased: boolean;
  readonly bonusKey: 'expiry' | 'stockout' | 'distribution' | 'dead_excess' | 'none';
}

interface NormalizedPolicy {
  readonly policyId: string;
  readonly policyVersion: string;
  readonly allowFinancialImpactCalculation: boolean;
  readonly allowNonCalibratedForecastRecommendations: boolean;
  readonly maxEvidenceAgeMs: number | null;
  readonly financialRoundingMode: RoundingMode | null;
  readonly priorityWeights: RecommendationPriorityWeights | null;
  readonly priorityThresholds: RecommendationPriorityThresholds | null;
  readonly actionTypeTieBreakOrder: readonly RecommendationActionType[];
}

// ---------------------------------------------------------------------------
// Main Engine
// ---------------------------------------------------------------------------

export function evaluateRecommendationsAndImpact(
  input: unknown,
  options: RecommendationEngineOptions = {},
): RecommendationEngineResult {
  const findings: RecommendationEngineFinding[] = [];

  const failEarly = (
    dq: RecommendationDataQualityStatus = 'INVALID',
    conf: RecommendationEvidenceConfidence = 'INVALID',
  ): RecommendationEngineResult => {
    const { capped, truncated } = capFindings(findings);
    return deepFreeze({
      ok: false,
      assessment: null,
      overallDataQualityStatus: dq,
      overallEvidenceConfidence: conf,
      findings: capped,
      truncatedFindingCount: truncated,
    });
  };

  // 1. Safe limits & structural safety scan (zero getter invocation)
  const limits = {
    maxCollectionSize:
      options && isPlainObjectSafe(options) && isPositiveSafeInt(options.maxCollectionSize)
        ? Math.min(options.maxCollectionSize, 1000)
        : MAX_COLLECTION_SIZE_DEFAULT,
    maxNestingDepth:
      options && isPlainObjectSafe(options) && isPositiveSafeInt(options.maxNestingDepth)
        ? Math.min(options.maxNestingDepth, 40)
        : MAX_NESTING_DEPTH_DEFAULT,
    maxTotalNodes:
      options && isPlainObjectSafe(options) && isPositiveSafeInt(options.maxTotalNodes)
        ? Math.min(options.maxTotalNodes, 50_000)
        : MAX_TOTAL_NODES_DEFAULT,
  };

  if (!isPlainObjectSafe(options)) {
    findings.push({
      code: RecommendationEngineFindingCode.MalformedInput,
      severity: 'error',
      tenantId: null,
      productId: null,
      warehouseId: null,
      field: 'options',
      explanation: 'Options must be a plain object.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }
  if (!scanObjectSafety(input, 'input', limits, findings)) return failEarly();
  if (!scanObjectSafety(options, 'options', limits, findings)) return failEarly();

  if (!isPlainObjectSafe(input)) {
    findings.push({
      code: RecommendationEngineFindingCode.MalformedInput,
      severity: 'error',
      tenantId: null,
      productId: null,
      warehouseId: null,
      field: 'input',
      explanation: 'Input must be a plain object.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }

  // 2. Trusted tenant context & assessmentId
  const assessmentIdRaw = readOwnDataProp(input, 'assessmentId').value;
  const assessmentIdRes = validateBatchIdentifierStrict(assessmentIdRaw, 'input.assessmentId');
  if (!assessmentIdRes.valid) {
    findings.push({
      code: RecommendationEngineFindingCode.InvalidIdentifier,
      severity: 'error',
      tenantId: null,
      productId: null,
      warehouseId: null,
      field: 'input.assessmentId',
      explanation: assessmentIdRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }
  const assessmentId = assessmentIdRes.value;

  const tenantRaw = readOwnDataProp(input, 'tenantId').value;
  const tenantIdRes = validateBatchIdentifierStrict(tenantRaw, 'input.tenantId');
  if (!tenantIdRes.valid) {
    findings.push({
      code: RecommendationEngineFindingCode.UnverifiableTenantIdentity,
      severity: 'critical',
      tenantId: null,
      productId: null,
      warehouseId: null,
      field: 'input.tenantId',
      explanation: tenantIdRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }
  const safeTenantId = tenantIdRes.value as TenantId;

  const ctx = readOwnDataProp(options as Record<string, unknown>, 'trustedTenantContext').value;
  if (!isPlainObjectSafe(ctx)) {
    findings.push({
      code: RecommendationEngineFindingCode.UntrustedTenantContext,
      severity: 'critical',
      tenantId: safeTenantId,
      productId: null,
      warehouseId: null,
      field: 'options.trustedTenantContext',
      explanation: 'Trusted auth-derived TenantContext is required.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }
  const ctxSource = readOwnDataProp(ctx, 'source').value;
  const ctxTenantId = readOwnDataProp(ctx, 'tenantId').value;
  if (ctxSource !== 'auth_token') {
    findings.push({
      code: RecommendationEngineFindingCode.UntrustedTenantContext,
      severity: 'critical',
      tenantId: safeTenantId,
      productId: null,
      warehouseId: null,
      field: 'options.trustedTenantContext.source',
      explanation: `Untrusted tenant context source "${String(ctxSource)}"; only "auth_token" is accepted.`,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }
  if (ctxTenantId !== safeTenantId) {
    findings.push({
      code: RecommendationEngineFindingCode.CrossTenantEvidence,
      severity: 'critical',
      tenantId: safeTenantId,
      productId: null,
      warehouseId: null,
      field: 'input.tenantId',
      explanation: 'Input tenantId does not match trustedTenantContext.tenantId.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }

  // 3. Explicit WarehouseAccessGrant (MW-GAP-10 fail-closed)
  const grantRaw = readOwnDataProp(options as Record<string, unknown>, 'warehouseAccessGrant').value;
  let allowedWarehouses: ReadonlySet<string> | null = null;
  let grantAvailable = false;
  if (grantRaw !== undefined && grantRaw !== null) {
    if (!isPlainObjectSafe(grantRaw)) {
      findings.push({
        code: RecommendationEngineFindingCode.UnverifiableWarehouseReference,
        severity: 'critical',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'options.warehouseAccessGrant',
        explanation: 'warehouseAccessGrant must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const gTenant = readOwnDataProp(grantRaw, 'tenantId').value;
    const gStatus = readOwnDataProp(grantRaw, 'status').value;
    if (gTenant !== safeTenantId) {
      findings.push({
        code: RecommendationEngineFindingCode.CrossTenantEvidence,
        severity: 'critical',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'options.warehouseAccessGrant.tenantId',
        explanation: 'warehouseAccessGrant tenantId does not match trusted tenant.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    if (gStatus === 'explicit_allowlist') {
      const ids = readOwnDataProp(grantRaw, 'allowedWarehouseIds').value;
      if (!Array.isArray(ids)) {
        findings.push({
          code: RecommendationEngineFindingCode.UnverifiableWarehouseReference,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'options.warehouseAccessGrant.allowedWarehouseIds',
          explanation: 'allowedWarehouseIds must be an array.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const set = new Set<string>();
      for (const id of ids) {
        if (typeof id === 'string') set.add(id);
      }
      allowedWarehouses = set;
      grantAvailable = true;
    }
  }

  const checkWarehouseAuth = (whId: WarehouseId | null, field: string): boolean => {
    if (whId === null) return true;
    if (!grantAvailable || !allowedWarehouses) {
      findings.push({
        code: RecommendationEngineFindingCode.UnverifiableWarehouseReference,
        severity: 'critical',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: whId,
        field,
        explanation: `Warehouse "${whId}" cannot be verified without an explicit WarehouseAccessGrant (MW-GAP-10).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    if (!allowedWarehouses.has(whId)) {
      findings.push({
        code: RecommendationEngineFindingCode.UnauthorizedWarehouseReference,
        severity: 'critical',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: whId,
        field,
        explanation: `Warehouse "${whId}" is not authorized by the caller's WarehouseAccessGrant.`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return false;
    }
    return true;
  };

  // 4. Explicit referenceTime (never Date.now())
  let refTime: { readonly utc: string; readonly epochMs: number } | null = null;
  const refTimeRaw = readOwnDataProp(options as Record<string, unknown>, 'referenceTime').value;
  if (refTimeRaw !== undefined && refTimeRaw !== null) {
    const parsedRef = parseStrictIsoTimestamp(refTimeRaw, 'options.referenceTime');
    if (!parsedRef.valid) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidTimestamp,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'options.referenceTime',
        explanation: parsedRef.explanation,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    refTime = { utc: parsedRef.value.utc, epochMs: parsedRef.value.epochMs };
  }
  const allowedFutureSkewMsRaw = readOwnDataProp(
    options as Record<string, unknown>,
    'allowedFutureSkewMs',
  ).value;
  const allowedFutureSkewMs = isNonNegativeSafeInt(allowedFutureSkewMsRaw)
    ? allowedFutureSkewMsRaw
    : 0;

  // 5. Strict Policy Validation (zero invented defaults)
  let policy: NormalizedPolicy | null = null;
  let policyStatus: RecommendationAssessment['policyStatus'] = 'UNCONFIGURED';
  const rawPolicy = readOwnDataProp(input, 'policy').value;
  if (rawPolicy === undefined || rawPolicy === null) {
    policyStatus = 'UNCONFIGURED';
    findings.push({
      code: RecommendationEngineFindingCode.UnconfiguredPrioritizationPolicy,
      severity: 'warning',
      tenantId: safeTenantId,
      productId: null,
      warehouseId: null,
      field: 'input.policy',
      explanation:
        'No recommendation policy supplied; priorities remain unconfigured and financial exposure calculation is disabled.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  } else {
    if (!isPlainObjectSafe(rawPolicy)) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidPolicy,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.policy',
        explanation: 'policy must be a plain object or null.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const pId = validateBatchIdentifierStrict(
      readOwnDataProp(rawPolicy, 'policyId').value,
      'input.policy.policyId',
    );
    const pVer = validateSafeString(readOwnDataProp(rawPolicy, 'policyVersion').value, 64);
    if (!pId.valid || !pVer) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidPolicy,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.policy',
        explanation: 'policy requires valid policyId and policyVersion.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const allowFin = readOwnDataProp(rawPolicy, 'allowFinancialImpactCalculation').value;
    const allowFc = readOwnDataProp(rawPolicy, 'allowNonCalibratedForecastRecommendations').value;
    if (typeof allowFin !== 'boolean' || typeof allowFc !== 'boolean') {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidPolicy,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.policy',
        explanation:
          'allowFinancialImpactCalculation and allowNonCalibratedForecastRecommendations must be booleans.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    const maxAgeRaw = readOwnDataProp(rawPolicy, 'maxEvidenceAgeMs').value;
    let maxEvidenceAgeMs: number | null = null;
    if (maxAgeRaw !== undefined && maxAgeRaw !== null) {
      if (!isNonNegativeSafeInt(maxAgeRaw)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPolicy,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'input.policy.maxEvidenceAgeMs',
          explanation: 'maxEvidenceAgeMs must be a non-negative safe integer or null.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      maxEvidenceAgeMs = maxAgeRaw;
    }

    const finRoundRaw = readOwnDataProp(rawPolicy, 'financialRoundingMode').value;
    let financialRoundingMode: RoundingMode | null = null;
    if (finRoundRaw !== undefined && finRoundRaw !== null) {
      if (!isValidRoundingMode(finRoundRaw)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPolicy,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'input.policy.financialRoundingMode',
          explanation: 'financialRoundingMode must be HALF_UP, FLOOR, TRUNC, or null.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      financialRoundingMode = finRoundRaw;
    }
    if (allowFin && financialRoundingMode === null) {
      findings.push({
        code: RecommendationEngineFindingCode.UnconfiguredFinancialPolicy,
        severity: 'warning',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.policy.financialRoundingMode',
        explanation:
          'Financial impact enabled without explicit financialRoundingMode; monetary calculation stays NOT_ASSESSABLE_UNCONFIGURED_POLICY.',
        blocksAssessment: false,
        sourceRefId: null,
      });
    }

    let priorityWeights: RecommendationPriorityWeights | null = null;
    const rawWeights = readOwnDataProp(rawPolicy, 'priorityWeights').value;
    if (rawWeights !== undefined && rawWeights !== null) {
      if (!isPlainObjectSafe(rawWeights)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPolicy,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'input.policy.priorityWeights',
          explanation: 'priorityWeights must be a plain object or null.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const wKeys = [
        'criticalSeverityWeight',
        'highSeverityWeight',
        'mediumSeverityWeight',
        'lowSeverityWeight',
        'expiryRiskBonus',
        'stockoutRiskBonus',
        'distributionImbalanceBonus',
        'deadOrExcessBonus',
      ] as const;
      const parsedW: Record<string, number> = {};
      for (const k of wKeys) {
        const v = readOwnDataProp(rawWeights, k).value;
        if (!isNonNegativeSafeInt(v) || v > 10_000) {
          findings.push({
            code: RecommendationEngineFindingCode.InvalidPolicy,
            severity: 'error',
            tenantId: safeTenantId,
            productId: null,
            warehouseId: null,
            field: `input.policy.priorityWeights.${k}`,
            explanation: `${k} must be an integer between 0 and 10000.`,
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        parsedW[k] = v;
      }
      priorityWeights = parsedW as unknown as RecommendationPriorityWeights;
    }

    let priorityThresholds: RecommendationPriorityThresholds | null = null;
    const rawThresh = readOwnDataProp(rawPolicy, 'priorityThresholds').value;
    if (rawThresh !== undefined && rawThresh !== null) {
      if (!isPlainObjectSafe(rawThresh)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPolicy,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'input.policy.priorityThresholds',
          explanation: 'priorityThresholds must be a plain object or null.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const p1 = readOwnDataProp(rawThresh, 'p1CriticalMinScore').value;
      const p2 = readOwnDataProp(rawThresh, 'p2HighMinScore').value;
      const p3 = readOwnDataProp(rawThresh, 'p3MediumMinScore').value;
      if (!isNonNegativeSafeInt(p1) || !isNonNegativeSafeInt(p2) || !isNonNegativeSafeInt(p3)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPolicy,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'input.policy.priorityThresholds',
          explanation: 'Priority thresholds must be non-negative safe integers.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (!(p1 > p2 && p2 > p3)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPolicy,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'input.policy.priorityThresholds',
          explanation: 'Priority thresholds must strictly satisfy p1CriticalMinScore > p2HighMinScore > p3MediumMinScore.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      priorityThresholds = {
        p1CriticalMinScore: p1,
        p2HighMinScore: p2,
        p3MediumMinScore: p3,
      };
    }

    let tieBreakOrder: readonly RecommendationActionType[] = DEFAULT_TIE_BREAK_ORDER;
    const rawTieBreak = readOwnDataProp(rawPolicy, 'actionTypeTieBreakOrder').value;
    if (rawTieBreak !== undefined && rawTieBreak !== null) {
      if (!Array.isArray(rawTieBreak)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPolicy,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'input.policy.actionTypeTieBreakOrder',
          explanation: 'actionTypeTieBreakOrder must be an array of RecommendationActionType.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const seen = new Set<string>();
      const order: RecommendationActionType[] = [];
      for (const entry of rawTieBreak) {
        if (typeof entry !== 'string' || !VALID_ACTION_TYPES.has(entry) || seen.has(entry)) {
          findings.push({
            code: RecommendationEngineFindingCode.InvalidPolicy,
            severity: 'error',
            tenantId: safeTenantId,
            productId: null,
            warehouseId: null,
            field: 'input.policy.actionTypeTieBreakOrder',
            explanation: `Invalid or duplicate action type "${String(entry)}" in actionTypeTieBreakOrder.`,
            blocksAssessment: true,
            sourceRefId: null,
          });
          return failEarly();
        }
        seen.add(entry);
        order.push(entry as RecommendationActionType);
      }
      for (const fallback of DEFAULT_TIE_BREAK_ORDER) {
        if (!seen.has(fallback)) order.push(fallback);
      }
      tieBreakOrder = order;
    }

    policy = {
      policyId: pId.value,
      policyVersion: pVer,
      allowFinancialImpactCalculation: allowFin,
      allowNonCalibratedForecastRecommendations: allowFc,
      maxEvidenceAgeMs,
      financialRoundingMode,
      priorityWeights,
      priorityThresholds,
      actionTypeTieBreakOrder: tieBreakOrder,
    };

    const hasPriority = priorityWeights !== null && priorityThresholds !== null;
    const hasFin = !allowFin || financialRoundingMode !== null;
    if (hasPriority && hasFin) {
      policyStatus = 'CONFIGURED';
    } else {
      policyStatus = 'PARTIAL_UNCONFIGURED';
      if (!hasPriority) {
        findings.push({
          code: RecommendationEngineFindingCode.UnconfiguredPrioritizationPolicy,
          severity: 'warning',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: 'input.policy',
          explanation:
            'Priority weights or thresholds are unconfigured; recommendations stay UNPRIORITIZED_POLICY_REQUIRED.',
          blocksAssessment: false,
          sourceRefId: null,
        });
      }
    }
  }

  // 6. Validate optional Verified Financial Valuation Evidence
  const valuations: ValidatedValuation[] = [];
  const valSeenIds = new Set<string>();
  const valByScope = new Map<string, ValidatedValuation>();
  const rawVals = readOwnDataProp(input, 'verifiedValuations').value;
  if (rawVals !== undefined && rawVals !== null) {
    if (!Array.isArray(rawVals)) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidValuationRecord,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.verifiedValuations',
        explanation: 'verifiedValuations must be an array.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    if (rawVals.length > MAX_VALUATION_RECORDS) {
      findings.push({
        code: RecommendationEngineFindingCode.StructureLimitExceeded,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.verifiedValuations',
        explanation: `verifiedValuations exceeds MAX_VALUATION_RECORDS (${MAX_VALUATION_RECORDS}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let i = 0; i < rawVals.length; i++) {
      const rv = rawVals[i];
      const path = `input.verifiedValuations[${i}]`;
      if (!isPlainObjectSafe(rv)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidValuationRecord,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'Valuation record must be a plain object.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const vIdRes = validateBatchIdentifierStrict(readOwnDataProp(rv, 'valuationId').value, `${path}.valuationId`);
      const vTenRes = validateBatchIdentifierStrict(readOwnDataProp(rv, 'tenantId').value, `${path}.tenantId`);
      const vProdRes = validateBatchIdentifierStrict(readOwnDataProp(rv, 'productId').value, `${path}.productId`);
      const vUnitRes = validateBatchIdentifierStrict(readOwnDataProp(rv, 'baseUnitId').value, `${path}.baseUnitId`);
      const vSrcRef = validateBatchIdentifierStrict(readOwnDataProp(rv, 'sourceRefId').value, `${path}.sourceRefId`);
      const vSrcSys = validateSafeString(readOwnDataProp(rv, 'sourceSystem').value, 64);
      const vCurr = readOwnDataProp(rv, 'currency').value;
      const vBasis = readOwnDataProp(rv, 'valuationBasis').value;
      const vCostRaw = readOwnDataProp(rv, 'unitCostPaisa').value;
      const vCond = readOwnDataProp(rv, 'condition').value;
      const vWhRaw = readOwnDataProp(rv, 'warehouseId').value;

      if (!vIdRes.valid || !vTenRes.valid || !vProdRes.valid || !vUnitRes.valid || !vSrcRef.valid || !vSrcSys) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidValuationRecord,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'Valuation record has invalid identifier or sourceSystem.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (valSeenIds.has(vIdRes.value)) {
        findings.push({
          code: RecommendationEngineFindingCode.DuplicateValuationRecord,
          severity: 'error',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: null,
          field: `${path}.valuationId`,
          explanation: `Duplicate valuationId "${vIdRes.value}".`,
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      valSeenIds.add(vIdRes.value);

      if (vTenRes.value !== safeTenantId) {
        findings.push({
          code: RecommendationEngineFindingCode.CrossTenantEvidence,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: null,
          field: `${path}.tenantId`,
          explanation: `Cross-tenant valuation record "${vIdRes.value}" rejected.`,
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      let vWhId: WarehouseId | null = null;
      if (vWhRaw !== null && vWhRaw !== undefined) {
        const wRes = validateBatchIdentifierStrict(vWhRaw, `${path}.warehouseId`);
        if (!wRes.valid) {
          findings.push({
            code: RecommendationEngineFindingCode.InvalidIdentifier,
            severity: 'error',
            tenantId: safeTenantId,
            productId: vProdRes.value,
            warehouseId: null,
            field: `${path}.warehouseId`,
            explanation: wRes.message,
            blocksAssessment: true,
            sourceRefId: vSrcRef.value,
          });
          return failEarly();
        }
        vWhId = wRes.value as WarehouseId;
        if (!checkWarehouseAuth(vWhId, `${path}.warehouseId`)) return failEarly();
      }
      if (!TRUSTED_VALUATION_SOURCES.has(vSrcSys)) {
        findings.push({
          code: RecommendationEngineFindingCode.UntrustedValuationSource,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: `${path}.sourceSystem`,
          explanation: `Untrusted valuation sourceSystem "${vSrcSys}".`,
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      if (typeof vCurr !== 'string' || !ISO_CURRENCY_PATTERN.test(vCurr)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidValuationRecord,
          severity: 'error',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: `${path}.currency`,
          explanation: 'Valuation currency must be a 3-letter uppercase ISO-4217 code.',
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      if (vBasis !== 'unit_cost' && vBasis !== 'carrying_value_basis' && vBasis !== 'disposal_cost_basis') {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidValuationRecord,
          severity: 'error',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: `${path}.valuationBasis`,
          explanation: 'Invalid valuationBasis.',
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      if (typeof vCostRaw !== 'string' || !/^\d+$/.test(vCostRaw)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidValuationRecord,
          severity: 'error',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: `${path}.unitCostPaisa`,
          explanation: 'unitCostPaisa must be a non-negative base-10 integer string (no floats).',
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      let unitCostPaisa: PaisaAmount;
      try {
        unitCostPaisa = paisaFromInteger(vCostRaw);
      } catch {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidValuationRecord,
          severity: 'error',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: `${path}.unitCostPaisa`,
          explanation: 'Unable to parse unitCostPaisa as exact integer paisa.',
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      if (unitCostPaisa > MAX_EXPOSURE_PAISA) {
        findings.push({
          code: RecommendationEngineFindingCode.ArithmeticOverflow,
          severity: 'error',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: `${path}.unitCostPaisa`,
          explanation: 'unitCostPaisa exceeds supported safe upper bound.',
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      const tsRes = parseStrictIsoTimestamp(readOwnDataProp(rv, 'observedAt').value, `${path}.observedAt`);
      if (!tsRes.valid) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidTimestamp,
          severity: 'error',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: `${path}.observedAt`,
          explanation: tsRes.explanation,
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      if (refTime && tsRes.value.epochMs > refTime.epochMs + allowedFutureSkewMs) {
        findings.push({
          code: RecommendationEngineFindingCode.FutureDatedEvidence,
          severity: 'error',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: `${path}.observedAt`,
          explanation: 'Valuation observedAt is future-dated relative to referenceTime.',
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      const isStale =
        vCond === EvidenceCondition.Stale ||
        Boolean(
          refTime &&
            policy &&
            policy.maxEvidenceAgeMs !== null &&
            refTime.epochMs - tsRes.value.epochMs > policy.maxEvidenceAgeMs,
        );
      const isReliable = vCond === EvidenceCondition.Verified && !isStale;
      const scopeKey = `${vProdRes.value}::${vWhId ?? '*'}::${vBasis}`;
      const existing = valByScope.get(scopeKey);
      if (existing) {
        findings.push({
          code: RecommendationEngineFindingCode.ConflictingValuationRecords,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: vProdRes.value,
          warehouseId: vWhId,
          field: path,
          explanation: `Conflicting valuation records for same product/warehouse/basis (${existing.valuationId} vs ${vIdRes.value}).`,
          blocksAssessment: true,
          sourceRefId: vSrcRef.value,
        });
        return failEarly();
      }
      const vv: ValidatedValuation = {
        valuationId: vIdRes.value,
        tenantId: safeTenantId,
        productId: vProdRes.value as ProductId,
        warehouseId: vWhId,
        baseUnitId: vUnitRes.value as UnitId,
        currency: vCurr,
        valuationBasis: vBasis,
        unitCostPaisa,
        sourceRefId: vSrcRef.value,
        sourceSystem: vSrcSys,
        observedAtUtc: tsRes.value.utc,
        observedAtMs: tsRes.value.epochMs,
        isStale,
        isReliable,
      };
      valuations.push(vv);
      valByScope.set(scopeKey, vv);
    }
  }

  // Helper to resolve validated valuation for a recommendation
  const resolveValuation = (
    productId: ProductId | null,
    warehouseId: WarehouseId | null,
    basis: 'unit_cost' | 'carrying_value_basis' | 'disposal_cost_basis',
  ): ValidatedValuation | null => {
    if (!productId) return null;
    if (warehouseId !== null) {
      const exact = valByScope.get(`${productId}::${warehouseId}::${basis}`);
      if (exact) return exact;
      if (basis !== 'unit_cost') {
        const exactUnit = valByScope.get(`${productId}::${warehouseId}::unit_cost`);
        if (exactUnit) return exactUnit;
      }
    }
    const tenantWide = valByScope.get(`${productId}::*::${basis}`);
    if (tenantWide) return tenantWide;
    if (basis !== 'unit_cost') {
      return valByScope.get(`${productId}::*::unit_cost`) ?? null;
    }
    return null;
  };

  // 7. Collect optional P3.7.4 pre-evaluated planning handoffs (NEVER recalculated)
  const replanByScope = new Map<string, ReplenishmentRecommendationResult>();
  const rawReplan = readOwnDataProp(input, 'replenishmentPlanResults').value;
  if (rawReplan !== undefined && rawReplan !== null) {
    if (!Array.isArray(rawReplan) || rawReplan.length > MAX_SOURCE_ASSESSMENTS) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidPlanningHandoff,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.replenishmentPlanResults',
        explanation: `replenishmentPlanResults must be an array (<= ${MAX_SOURCE_ASSESSMENTS}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let i = 0; i < rawReplan.length; i++) {
      const rp = rawReplan[i];
      const path = `input.replenishmentPlanResults[${i}]`;
      if (!isPlainObjectSafe(rp)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPlanningHandoff,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'ReplenishmentRecommendationResult must be a plain object.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const dest = readOwnDataProp(rp, 'destinationWarehouse').value;
      const pos = readOwnDataProp(rp, 'position').value;
      if (!isPlainObjectSafe(dest) || !isPlainObjectSafe(pos)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPlanningHandoff,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'ReplenishmentRecommendationResult requires destinationWarehouse and position.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (readOwnDataProp(dest, 'tenantId').value !== safeTenantId) {
        findings.push({
          code: RecommendationEngineFindingCode.CrossTenantEvidence,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: `${path}.destinationWarehouse.tenantId`,
          explanation: 'Cross-tenant P3.7.4 replenishment plan result rejected.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const whId = readOwnDataProp(dest, 'warehouseId').value as WarehouseId;
      const prodId = readOwnDataProp(pos, 'productId').value as ProductId;
      if (typeof whId !== 'string' || typeof prodId !== 'string') {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPlanningHandoff,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'Invalid warehouseId or productId in P3.7.4 replenishment plan result.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (!checkWarehouseAuth(whId, `${path}.destinationWarehouse.warehouseId`)) return failEarly();
      replanByScope.set(`${prodId}::${whId}`, rp as unknown as ReplenishmentRecommendationResult);
    }
  }

  const transferByScope = new Map<string, TransferQuantityPlanResult>();
  const rawTransfers = readOwnDataProp(input, 'transferPlanResults').value;
  if (rawTransfers !== undefined && rawTransfers !== null) {
    if (!Array.isArray(rawTransfers) || rawTransfers.length > MAX_SOURCE_ASSESSMENTS) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidPlanningHandoff,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.transferPlanResults',
        explanation: `transferPlanResults must be an array (<= ${MAX_SOURCE_ASSESSMENTS}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let i = 0; i < rawTransfers.length; i++) {
      const tp = rawTransfers[i];
      const path = `input.transferPlanResults[${i}]`;
      if (!isPlainObjectSafe(tp)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPlanningHandoff,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'TransferQuantityPlanResult must be a plain object.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const src = readOwnDataProp(tp, 'sourceWarehouse').value;
      const dst = readOwnDataProp(tp, 'destinationWarehouse').value;
      const pos = readOwnDataProp(tp, 'position').value;
      if (!isPlainObjectSafe(src) || !isPlainObjectSafe(dst) || !isPlainObjectSafe(pos)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidPlanningHandoff,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'TransferQuantityPlanResult requires sourceWarehouse, destinationWarehouse, and position.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (
        readOwnDataProp(src, 'tenantId').value !== safeTenantId ||
        readOwnDataProp(dst, 'tenantId').value !== safeTenantId
      ) {
        findings.push({
          code: RecommendationEngineFindingCode.CrossTenantEvidence,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'Cross-tenant P3.7.4 transfer plan result rejected.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const srcWh = readOwnDataProp(src, 'warehouseId').value as WarehouseId;
      const dstWh = readOwnDataProp(dst, 'warehouseId').value as WarehouseId;
      const prodId = readOwnDataProp(pos, 'productId').value as ProductId;
      if (!checkWarehouseAuth(srcWh, `${path}.sourceWarehouse.warehouseId`)) return failEarly();
      if (!checkWarehouseAuth(dstWh, `${path}.destinationWarehouse.warehouseId`)) return failEarly();
      transferByScope.set(`${prodId}::${dstWh}`, tp as unknown as TransferQuantityPlanResult);
    }
  }

  // Helper to check staleness of an assessment timestamp against referenceTime & policy
  const isTimestampStale = (isoStr: string | null | undefined): boolean => {
    if (!isoStr || !refTime || !policy || policy.maxEvidenceAgeMs === null) return false;
    const parsed = parseStrictIsoTimestamp(isoStr, 'source.observedAt');
    if (!parsed.valid) return false;
    return refTime.epochMs - parsed.value.epochMs > policy.maxEvidenceAgeMs;
  };

  const candidates: CandidateDraft[] = [];
  const noHandoff: RecommendationPlanningHandoff = {
    authority: null,
    planId: null,
    outcome: null,
    recommendedQty: null,
    requiresHumanReview: true,
    isExecuted: false,
    isDuplicatedCalculation: false,
  };

  // 8. Consume P3.8.4 Stock Health Assessments
  const rawSH = readOwnDataProp(input, 'stockHealthAssessments').value;
  if (rawSH !== undefined && rawSH !== null) {
    if (!Array.isArray(rawSH) || rawSH.length > MAX_SOURCE_ASSESSMENTS) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidSourceAssessment,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.stockHealthAssessments',
        explanation: `stockHealthAssessments must be an array (<= ${MAX_SOURCE_ASSESSMENTS}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let i = 0; i < rawSH.length; i++) {
      const sh = rawSH[i] as Record<string, unknown>;
      const path = `input.stockHealthAssessments[${i}]`;
      if (!isPlainObjectSafe(sh)) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidSourceAssessment,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'StockHealthAssessment must be a plain object.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (readOwnDataProp(sh, 'schemaVersion').value !== STOCK_HEALTH_RISK_SCHEMA_VERSION) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidSourceAssessment,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: `${path}.schemaVersion`,
          explanation: `Expected schemaVersion "${STOCK_HEALTH_RISK_SCHEMA_VERSION}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const shTenant = readOwnDataProp(sh, 'tenantId').value;
      const shId = validateSafeString(readOwnDataProp(sh, 'assessmentId').value, 128);
      const shProd = readOwnDataProp(sh, 'productId').value as ProductId;
      const shWh = (readOwnDataProp(sh, 'warehouseId').value ?? null) as WarehouseId | null;
      const shUnit = (readOwnDataProp(sh, 'baseUnitId').value ?? null) as UnitId | null;
      if (!shId || typeof shProd !== 'string') {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidSourceAssessment,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: 'StockHealthAssessment missing assessmentId or productId.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      if (shTenant !== safeTenantId) {
        findings.push({
          code: RecommendationEngineFindingCode.CrossTenantEvidence,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: shProd,
          warehouseId: shWh,
          field: `${path}.tenantId`,
          explanation: `Cross-tenant StockHealthAssessment "${shId}" rejected.`,
          blocksAssessment: true,
          sourceRefId: shId,
        });
        return failEarly();
      }
      if (!checkWarehouseAuth(shWh, `${path}.warehouseId`)) return failEarly();

      const a = sh as unknown as StockHealthAssessment;
      let dq = mapUpstreamQuality(a.dataQualityStatus);
      let conf = mapUpstreamConfidence(a.evidenceConfidence);
      const obsAt = a.sourceProvenance?.availabilityObservedAtUtc ?? null;
      const stale = dq === 'STALE' || isTimestampStale(obsAt);
      if (stale) {
        dq = worsenQuality(dq, 'STALE');
        findings.push({
          code: RecommendationEngineFindingCode.StaleSourceEvidence,
          severity: 'warning',
          tenantId: safeTenantId,
          productId: shProd,
          warehouseId: shWh,
          field: path,
          explanation: `StockHealthAssessment "${shId}" is stale; recommendation downgraded to qualified review.`,
          blocksAssessment: false,
          sourceRefId: shId,
        });
      }
      const isForecast = Boolean(a.coverage?.isDemandForecast);
      if (isForecast) {
        findings.push({
          code: RecommendationEngineFindingCode.NonCalibratedForecastQualified,
          severity: 'warning',
          tenantId: safeTenantId,
          productId: shProd,
          warehouseId: shWh,
          field: `${path}.coverage.isDemandForecast`,
          explanation: `StockHealthAssessment "${shId}" relies on a non-calibrated forecast estimate.`,
          blocksAssessment: false,
          sourceRefId: shId,
        });
      }

      const srcRefIds = [
        ...(a.sourceProvenance?.availabilitySourceRefId ? [a.sourceProvenance.availabilitySourceRefId] : []),
        ...(a.sourceProvenance?.demandSourceRefIds ?? []),
      ];
      const srcCodes = (a.findings ?? []).map((f) => f.code);
      const ev: RecommendationEvidence = {
        sourceDomain: 'p384_stock_health',
        sourceAssessmentId: shId,
        sourceSchemaVersion: a.schemaVersion,
        sourceAlgorithmVersion: a.algorithmVersion,
        tenantId: safeTenantId,
        productId: shProd,
        warehouseId: shWh,
        batchId: null,
        sourceFindingCodes: srcCodes,
        sourceRefIds: srcRefIds,
        dataQualityStatus: dq,
        evidenceConfidence: conf,
        isForecastBased: isForecast,
        isForecastCalibrated: false,
        observedAtUtc: obsAt,
      };

      const riskLevel = a.stockoutRisk?.riskLevel;
      const healthStatus = a.healthStatus;
      const attachedReplan = shWh ? replanByScope.get(`${shProd}::${shWh}`) ?? null : null;
      const isQualifiedOnly =
        dq === 'INVALID' ||
        dq === 'UNRELIABLE_EVIDENCE' ||
        dq === 'STALE' ||
        dq === 'INSUFFICIENT_DATA' ||
        (isForecast && !(policy?.allowNonCalibratedForecastRecommendations === true));

      if (dq === 'INVALID' || dq === 'UNRELIABLE_EVIDENCE' || dq === 'INSUFFICIENT_DATA') {
        findings.push({
          code:
            dq === 'INSUFFICIENT_DATA'
              ? RecommendationEngineFindingCode.IncompleteOrMissingSourceEvidence
              : RecommendationEngineFindingCode.UnreliableSourceEvidence,
          severity: 'warning',
          tenantId: safeTenantId,
          productId: shProd,
          warehouseId: shWh,
          field: path,
          explanation: `StockHealthAssessment "${shId}" has status ${dq}; emitting QUALIFIED_NON_ACTIONABLE review only.`,
          blocksAssessment: false,
          sourceRefId: shId,
        });
        candidates.push({
          actionType: 'QUALIFIED_EVIDENCE_REVIEW',
          status: 'QUALIFIED_NON_ACTIONABLE',
          severity: 'INDETERMINATE',
          confidence: conf,
          dataQualityStatus: dq,
          tenantId: safeTenantId,
          productId: shProd,
          warehouseId: shWh,
          batchIds: [],
          title: `Qualified review required for stock health evidence (${shProd})`,
          rationale: `Source StockHealthAssessment "${shId}" reported ${dq}; no actionable stockout recommendation may be issued without verified evidence.`,
          evidence: [ev],
          quantityAtRisk: null,
          unitId: shUnit,
          affectedWarehouseCount: shWh ? 1 : null,
          affectedBatchCount: null,
          estimatedDaysOfCoverage: a.coverage?.estimatedDaysOfCoverage?.decimalString ?? null,
          basisDescription: 'Insufficient or unreliable upstream stock-health evidence.',
          exposureBasis: 'unavailable',
          planningHandoff: noHandoff,
          constraints: ['Non-actionable until verified evidence is supplied.'],
          dependencies: ['P3.6 verified warehouse availability snapshot', 'P3.8.3 verified demand profile'],
          missingEvidence: ['Fresh, complete stock health evidence'],
          assumptions: [],
          limitations: [...(a.limitations ?? [])],
          isForecastBased: isForecast,
          bonusKey: 'none',
        });
        continue;
      }

      if (
        healthStatus === 'OUT_OF_STOCK' ||
        healthStatus === 'CRITICAL_LOW' ||
        healthStatus === 'LOW' ||
        healthStatus === 'WATCH' ||
        riskLevel === 'CRITICAL' ||
        riskLevel === 'HIGH' ||
        riskLevel === 'MEDIUM'
      ) {
        const mappedSev: RecommendationSeverity =
          healthStatus === 'OUT_OF_STOCK' || healthStatus === 'CRITICAL_LOW' || riskLevel === 'CRITICAL'
            ? 'CRITICAL'
            : healthStatus === 'LOW' || riskLevel === 'HIGH'
              ? 'HIGH'
              : 'MEDIUM';
        const actionType: RecommendationActionType =
          mappedSev === 'CRITICAL' || mappedSev === 'HIGH'
            ? 'REQUEST_REPLENISHMENT_PLAN_EVALUATION'
            : 'REVIEW_STOCKOUT_RISK';

        const handoff: RecommendationPlanningHandoff = attachedReplan
          ? {
              authority: 'p374_replenishment_rules',
              planId: attachedReplan.planId ?? null,
              outcome: attachedReplan.outcome,
              recommendedQty: attachedReplan.recommendedQty,
              requiresHumanReview: true,
              isExecuted: false,
              isDuplicatedCalculation: false,
            }
          : {
              authority: actionType === 'REQUEST_REPLENISHMENT_PLAN_EVALUATION' ? 'p374_replenishment_rules' : null,
              planId: null,
              outcome: null,
              recommendedQty: null,
              requiresHumanReview: true,
              isExecuted: false,
              isDuplicatedCalculation: false,
            };

        const missing: string[] = [];
        if (!attachedReplan && actionType === 'REQUEST_REPLENISHMENT_PLAN_EVALUATION') {
          missing.push('P3.7.4 replenishment evaluation not yet attached');
        }
        if (isForecast) missing.push('Verified historical demand profile (forecast is NOT_CALIBRATED)');

        candidates.push({
          actionType,
          status: isQualifiedOnly ? 'QUALIFIED_NON_ACTIONABLE' : 'ADVISORY_READY',
          severity: mappedSev,
          confidence: conf,
          dataQualityStatus: dq,
          tenantId: safeTenantId,
          productId: shProd,
          warehouseId: shWh,
          batchIds: [],
          title:
            actionType === 'REQUEST_REPLENISHMENT_PLAN_EVALUATION'
              ? `Request P3.7.4 replenishment evaluation for ${shProd}`
              : `Review stockout risk for ${shProd}`,
          rationale: `P3.8.4 StockHealthAssessment "${shId}" reported healthStatus=${healthStatus}, riskLevel=${riskLevel}${isForecast ? ' (backed by non-calibrated forecast estimate)' : ''}.`,
          evidence: [ev],
          quantityAtRisk: a.coverage?.availableQuantity ?? null,
          unitId: shUnit,
          affectedWarehouseCount: shWh ? 1 : null,
          affectedBatchCount: null,
          estimatedDaysOfCoverage: a.coverage?.estimatedDaysOfCoverage?.decimalString ?? null,
          basisDescription:
            'Operational availability at risk from P3.8.4 stock-health assessment; coverage days are estimates only.',
          exposureBasis: 'at_risk_cost_exposure',
          planningHandoff: handoff,
          constraints: [
            'Advisory only; requires human approval before any planning or execution.',
            'WAREHOUSE_POSTING_DISABLED remains active.',
            'Do not feed non-calibrated DemandForecast into P3.7.4 DemandObservationInput.',
          ],
          dependencies: ['P3.7.4 Replenishment Recommendation Authority', 'Explicit human approval'],
          missingEvidence: missing,
          assumptions: isForecast ? ['Coverage relies on caller-supplied non-calibrated forecast estimate.'] : [],
          limitations: [
            'Estimated days of coverage are not guaranteed stockout dates.',
            ...(a.limitations ?? []),
          ],
          isForecastBased: isForecast,
          bonusKey: 'stockout',
        });
      }
    }
  }

  // 9. Consume P3.8.5 Expiry & Batch Risk Assessments (no duplicate expiry classification)
  const rawExp = readOwnDataProp(input, 'expiryRiskAssessments').value;
  if (rawExp !== undefined && rawExp !== null) {
    if (!Array.isArray(rawExp) || rawExp.length > MAX_SOURCE_ASSESSMENTS) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidSourceAssessment,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.expiryRiskAssessments',
        explanation: `expiryRiskAssessments must be an array (<= ${MAX_SOURCE_ASSESSMENTS}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let i = 0; i < rawExp.length; i++) {
      const exp = rawExp[i] as Record<string, unknown>;
      const path = `input.expiryRiskAssessments[${i}]`;
      if (!isPlainObjectSafe(exp) || readOwnDataProp(exp, 'schemaVersion').value !== EXPIRY_BATCH_RISK_SCHEMA_VERSION) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidSourceAssessment,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: `Expected valid ExpiryRiskAssessment with schemaVersion "${EXPIRY_BATCH_RISK_SCHEMA_VERSION}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const a = exp as unknown as ExpiryRiskAssessment;
      if (a.tenantId !== safeTenantId) {
        findings.push({
          code: RecommendationEngineFindingCode.CrossTenantEvidence,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          field: `${path}.tenantId`,
          explanation: `Cross-tenant ExpiryRiskAssessment "${a.assessmentId}" rejected.`,
          blocksAssessment: true,
          sourceRefId: a.assessmentId,
        });
        return failEarly();
      }
      if (!checkWarehouseAuth(a.warehouseId, `${path}.warehouseId`)) return failEarly();

      let dq = mapUpstreamQuality(a.overallDataQualityStatus);
      const conf = mapUpstreamConfidence(a.overallEvidenceConfidence);
      const earliestObs =
        a.batchAssessments.find((b) => b.sourceProvenance?.expiryObservedAtUtc)?.sourceProvenance.expiryObservedAtUtc ??
        null;
      if (dq === 'STALE' || isTimestampStale(earliestObs)) {
        dq = worsenQuality(dq, 'STALE');
        findings.push({
          code: RecommendationEngineFindingCode.StaleSourceEvidence,
          severity: 'warning',
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          field: path,
          explanation: `ExpiryRiskAssessment "${a.assessmentId}" is stale.`,
          blocksAssessment: false,
          sourceRefId: a.assessmentId,
        });
      }
      const isQualifiedOnly =
        dq === 'INVALID' || dq === 'UNRELIABLE_EVIDENCE' || dq === 'STALE' || dq === 'INSUFFICIENT_DATA';

      if ((a.summary?.expiredBatchCount ?? 0) > 0) {
        const expiredBatches = a.batchAssessments
          .filter((b) => b.expiryStatus === 'EXPIRED' || b.riskSeverity === 'CRITICAL')
          .map((b) => b.batchId)
          .sort(compareStringsOrdinal);
        const ev: RecommendationEvidence = {
          sourceDomain: 'p385_expiry_risk',
          sourceAssessmentId: a.assessmentId,
          sourceSchemaVersion: a.schemaVersion,
          sourceAlgorithmVersion: a.algorithmVersion,
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          batchId: expiredBatches[0] ?? null,
          sourceFindingCodes: (a.findings ?? []).map((f) => f.code),
          sourceRefIds: a.batchAssessments
            .filter((b) => expiredBatches.includes(b.batchId))
            .map((b) => b.sourceProvenance?.expirySourceRefId)
            .filter((x): x is string => typeof x === 'string'),
          dataQualityStatus: dq,
          evidenceConfidence: conf,
          isForecastBased: false,
          isForecastCalibrated: false,
          observedAtUtc: earliestObs,
        };
        const missing: string[] = [];
        if (a.summary.hasUnquantifiedRiskBatches) missing.push('Verified batch quantities for all expired batches');
        candidates.push({
          actionType: 'REVIEW_EXPIRED_BATCHES',
          status: isQualifiedOnly ? 'QUALIFIED_NON_ACTIONABLE' : 'ADVISORY_READY',
          severity: 'CRITICAL',
          confidence: conf,
          dataQualityStatus: dq,
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          batchIds: expiredBatches,
          title: `Review ${a.summary.expiredBatchCount} expired batch(es) for ${a.productId}`,
          rationale: `P3.8.5 ExpiryRiskAssessment "${a.assessmentId}" flagged ${a.summary.expiredBatchCount} expired batch(es). Reused directly without recalculation.`,
          evidence: [ev],
          quantityAtRisk: a.summary.expiredVerifiedQuantity ?? null,
          unitId: a.baseUnitId,
          affectedWarehouseCount: a.warehouseId ? 1 : null,
          affectedBatchCount: a.summary.expiredBatchCount,
          estimatedDaysOfCoverage: null,
          basisDescription: 'Verified expired batch quantities from P3.8.5 (excluding unquantified batches).',
          exposureBasis: 'expired_cost_exposure',
          planningHandoff: noHandoff,
          constraints: [
            'Advisory only; do not post write-offs or quarantine mutations automatically.',
            'WAREHOUSE_POSTING_DISABLED remains active.',
          ],
          dependencies: ['P3.4 quarantine/expiry authority', 'Explicit human approval'],
          missingEvidence: missing,
          assumptions: [],
          limitations: [...(a.limitations ?? [])],
          isForecastBased: false,
          bonusKey: 'expiry',
        });
      }

      const nearCount =
        (a.summary?.criticalNearExpiryBatchCount ?? 0) + (a.summary?.expiringSoonBatchCount ?? 0);
      if (nearCount > 0) {
        const nearBatches = a.batchAssessments
          .filter(
            (b) =>
              b.expiryStatus === 'CRITICAL_NEAR_EXPIRY' || b.expiryStatus === 'EXPIRING_SOON',
          )
          .map((b) => b.batchId)
          .sort(compareStringsOrdinal);
        const ev: RecommendationEvidence = {
          sourceDomain: 'p385_expiry_risk',
          sourceAssessmentId: a.assessmentId,
          sourceSchemaVersion: a.schemaVersion,
          sourceAlgorithmVersion: a.algorithmVersion,
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          batchId: nearBatches[0] ?? null,
          sourceFindingCodes: (a.findings ?? []).map((f) => f.code),
          sourceRefIds: a.batchAssessments
            .filter((b) => nearBatches.includes(b.batchId))
            .map((b) => b.sourceProvenance?.expirySourceRefId)
            .filter((x): x is string => typeof x === 'string'),
          dataQualityStatus: dq,
          evidenceConfidence: conf,
          isForecastBased: false,
          isForecastCalibrated: false,
          observedAtUtc: earliestObs,
        };
        const missing: string[] = [];
        if (a.summary.hasUnquantifiedRiskBatches) missing.push('Verified batch quantities for all near-expiry batches');
        candidates.push({
          actionType: 'REVIEW_NEAR_EXPIRY_BATCHES',
          status: isQualifiedOnly ? 'QUALIFIED_NON_ACTIONABLE' : 'ADVISORY_READY',
          severity: (a.summary.criticalNearExpiryBatchCount ?? 0) > 0 ? 'HIGH' : 'MEDIUM',
          confidence: conf,
          dataQualityStatus: dq,
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          batchIds: nearBatches,
          title: `Review ${nearCount} near-expiry batch(es) for ${a.productId}`,
          rationale: `P3.8.5 ExpiryRiskAssessment "${a.assessmentId}" flagged ${a.summary.criticalNearExpiryBatchCount} critical near-expiry and ${a.summary.expiringSoonBatchCount} expiring-soon batch(es).`,
          evidence: [ev],
          quantityAtRisk: a.summary.nearExpiryVerifiedQuantity ?? null,
          unitId: a.baseUnitId,
          affectedWarehouseCount: a.warehouseId ? 1 : null,
          affectedBatchCount: nearCount,
          estimatedDaysOfCoverage: null,
          basisDescription: 'Verified near-expiry batch quantities from P3.8.5.',
          exposureBasis: 'at_risk_cost_exposure',
          planningHandoff: noHandoff,
          constraints: [
            'Advisory only; FEFO execution remains owned by P3.4.',
            'Requires explicit human review.',
          ],
          dependencies: ['P3.4 FEFO allocation authority'],
          missingEvidence: missing,
          assumptions: [],
          limitations: [...(a.limitations ?? [])],
          isForecastBased: false,
          bonusKey: 'expiry',
        });
      }
    }
  }

  // 10. Consume P3.8.6 Dead Stock & Excess Inventory Assessments
  const rawDse = readOwnDataProp(input, 'deadStockExcessAssessments').value;
  if (rawDse !== undefined && rawDse !== null) {
    if (!Array.isArray(rawDse) || rawDse.length > MAX_SOURCE_ASSESSMENTS) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidSourceAssessment,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.deadStockExcessAssessments',
        explanation: `deadStockExcessAssessments must be an array (<= ${MAX_SOURCE_ASSESSMENTS}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let i = 0; i < rawDse.length; i++) {
      const dse = rawDse[i] as Record<string, unknown>;
      const path = `input.deadStockExcessAssessments[${i}]`;
      if (!isPlainObjectSafe(dse) || readOwnDataProp(dse, 'schemaVersion').value !== DEAD_STOCK_EXCESS_SCHEMA_VERSION) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidSourceAssessment,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: `Expected valid DeadStockExcessAssessment with schemaVersion "${DEAD_STOCK_EXCESS_SCHEMA_VERSION}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const a = dse as unknown as DeadStockExcessAssessment;
      if (a.tenantId !== safeTenantId) {
        findings.push({
          code: RecommendationEngineFindingCode.CrossTenantEvidence,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          field: `${path}.tenantId`,
          explanation: `Cross-tenant DeadStockExcessAssessment "${a.assessmentId}" rejected.`,
          blocksAssessment: true,
          sourceRefId: a.assessmentId,
        });
        return failEarly();
      }
      if (!checkWarehouseAuth(a.warehouseId, `${path}.warehouseId`)) return failEarly();

      let dq = mapUpstreamQuality(a.overallDataQualityStatus);
      const conf = mapUpstreamConfidence(a.overallEvidenceConfidence);
      const obsAt = a.sourceProvenance?.availabilityObservedAtUtc ?? null;
      if (dq === 'STALE' || isTimestampStale(obsAt)) {
        dq = worsenQuality(dq, 'STALE');
        findings.push({
          code: RecommendationEngineFindingCode.StaleSourceEvidence,
          severity: 'warning',
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          field: path,
          explanation: `DeadStockExcessAssessment "${a.assessmentId}" is stale.`,
          blocksAssessment: false,
          sourceRefId: a.assessmentId,
        });
      }
      const srcRefIds = [
        ...(a.sourceProvenance?.availabilitySourceRefId ? [a.sourceProvenance.availabilitySourceRefId] : []),
        ...(a.sourceProvenance?.movementSourceRefIds ?? []),
        ...(a.sourceProvenance?.demandSourceRefIds ?? []),
      ];
      const baseEv: RecommendationEvidence = {
        sourceDomain: 'p386_dead_stock_excess',
        sourceAssessmentId: a.assessmentId,
        sourceSchemaVersion: a.schemaVersion,
        sourceAlgorithmVersion: a.algorithmVersion,
        tenantId: safeTenantId,
        productId: a.productId,
        warehouseId: a.warehouseId,
        batchId: null,
        sourceFindingCodes: (a.findings ?? []).map((f) => f.code),
        sourceRefIds: srcRefIds,
        dataQualityStatus: dq,
        evidenceConfidence: conf,
        isForecastBased: Boolean(a.excessInventory?.isDemandForecast || a.slowMoving?.isVelocityFromForecast),
        isForecastCalibrated: false,
        observedAtUtc: obsAt,
      };
      const isQualifiedOnly =
        dq === 'INVALID' || dq === 'UNRELIABLE_EVIDENCE' || dq === 'STALE' || dq === 'INSUFFICIENT_DATA';

      if (
        a.deadStock?.status === 'POTENTIAL_DEAD_STOCK' &&
        a.deadStock.isVerifiedInactivity === true
      ) {
        candidates.push({
          actionType: 'INVESTIGATE_DEAD_STOCK',
          status: isQualifiedOnly ? 'QUALIFIED_NON_ACTIONABLE' : 'ADVISORY_READY',
          severity: mapRiskSeverity(a.deadStock.riskSeverity),
          confidence: mapUpstreamConfidence(a.deadStock.evidenceConfidence),
          dataQualityStatus: worsenQuality(dq, mapUpstreamQuality(a.deadStock.dataQualityStatus)),
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          batchIds: [],
          title: `Investigate potential dead stock for ${a.productId}`,
          rationale: `P3.8.6 "${a.assessmentId}" reported POTENTIAL_DEAD_STOCK backed by verified inactivity (${a.deadStock.inactivityBasis}).`,
          evidence: [baseEv],
          quantityAtRisk: a.deadStock.availableQuantity ?? null,
          unitId: a.baseUnitId,
          affectedWarehouseCount: a.warehouseId ? 1 : null,
          affectedBatchCount: null,
          estimatedDaysOfCoverage: null,
          basisDescription: 'Verified inactive available quantity from P3.8.6 dead-stock assessment.',
          exposureBasis: 'excess_carrying_exposure',
          planningHandoff: noHandoff,
          constraints: ['Advisory investigation only; no automatic write-off or clearance.'],
          dependencies: ['Human inventory review'],
          missingEvidence: [],
          assumptions: [],
          limitations: [...(a.limitations ?? [])],
          isForecastBased: false,
          bonusKey: 'dead_excess',
        });
      }

      if (a.slowMoving?.status === 'SLOW_MOVING') {
        const fc = Boolean(a.slowMoving.isVelocityFromForecast);
        if (fc) {
          findings.push({
            code: RecommendationEngineFindingCode.NonCalibratedForecastQualified,
            severity: 'warning',
            tenantId: safeTenantId,
            productId: a.productId,
            warehouseId: a.warehouseId,
            field: `${path}.slowMoving.isVelocityFromForecast`,
            explanation: `Slow-moving finding "${a.assessmentId}" uses non-calibrated forecast velocity.`,
            blocksAssessment: false,
            sourceRefId: a.assessmentId,
          });
        }
        candidates.push({
          actionType: 'INVESTIGATE_SLOW_MOVING_STOCK',
          status:
            isQualifiedOnly || (fc && !(policy?.allowNonCalibratedForecastRecommendations === true))
              ? 'QUALIFIED_NON_ACTIONABLE'
              : 'ADVISORY_READY',
          severity: mapRiskSeverity(a.slowMoving.riskSeverity),
          confidence: mapUpstreamConfidence(a.slowMoving.evidenceConfidence),
          dataQualityStatus: worsenQuality(dq, mapUpstreamQuality(a.slowMoving.dataQualityStatus)),
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          batchIds: [],
          title: `Investigate slow-moving inventory for ${a.productId}`,
          rationale: `P3.8.6 "${a.assessmentId}" reported SLOW_MOVING (${a.slowMoving.assessmentBasis}).`,
          evidence: [{ ...baseEv, isForecastBased: fc }],
          quantityAtRisk: a.deadStock?.availableQuantity ?? null,
          unitId: a.baseUnitId,
          affectedWarehouseCount: a.warehouseId ? 1 : null,
          affectedBatchCount: null,
          estimatedDaysOfCoverage: null,
          basisDescription: 'Slow-moving assessment from P3.8.6.',
          exposureBasis: 'excess_carrying_exposure',
          planningHandoff: noHandoff,
          constraints: ['Advisory investigation only; no automatic markdown or transfer.'],
          dependencies: ['Commercial and operations review'],
          missingEvidence: fc ? ['Verified historical movement velocity'] : [],
          assumptions: fc ? ['Uses non-calibrated forecast velocity estimate.'] : [],
          limitations: [...(a.limitations ?? [])],
          isForecastBased: fc,
          bonusKey: 'dead_excess',
        });
      }

      if (a.excessInventory?.status === 'POTENTIAL_EXCESS') {
        const fc = Boolean(a.excessInventory.isDemandForecast);
        if (fc) {
          findings.push({
            code: RecommendationEngineFindingCode.NonCalibratedForecastQualified,
            severity: 'warning',
            tenantId: safeTenantId,
            productId: a.productId,
            warehouseId: a.warehouseId,
            field: `${path}.excessInventory.isDemandForecast`,
            explanation: `Excess-inventory finding "${a.assessmentId}" uses non-calibrated forecast demand.`,
            blocksAssessment: false,
            sourceRefId: a.assessmentId,
          });
        }
        candidates.push({
          actionType: 'INVESTIGATE_EXCESS_INVENTORY',
          status:
            isQualifiedOnly || (fc && !(policy?.allowNonCalibratedForecastRecommendations === true))
              ? 'QUALIFIED_NON_ACTIONABLE'
              : 'ADVISORY_READY',
          severity: mapRiskSeverity(a.excessInventory.riskSeverity),
          confidence: mapUpstreamConfidence(a.excessInventory.evidenceConfidence),
          dataQualityStatus: worsenQuality(dq, mapUpstreamQuality(a.excessInventory.dataQualityStatus)),
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          batchIds: [],
          title: `Investigate excess inventory for ${a.productId}`,
          rationale: `P3.8.6 "${a.assessmentId}" reported POTENTIAL_EXCESS (${a.excessInventory.excessBasis}).`,
          evidence: [{ ...baseEv, isForecastBased: fc }],
          quantityAtRisk: a.excessInventory.estimatedExcessQuantity ?? null,
          unitId: a.baseUnitId,
          affectedWarehouseCount: a.warehouseId ? 1 : null,
          affectedBatchCount: null,
          estimatedDaysOfCoverage: a.excessInventory.estimatedDaysOfCoverage?.decimalString ?? null,
          basisDescription: 'Estimated excess quantity above caller-configured P3.8.6 threshold.',
          exposureBasis: 'excess_carrying_exposure',
          planningHandoff: noHandoff,
          constraints: ['Advisory only; does not authorize transfers or liquidation.'],
          dependencies: ['Human review', 'Optional P3.7.4 transfer evaluation'],
          missingEvidence: fc ? ['Verified historical demand rate'] : [],
          assumptions: fc ? ['Excess coverage relies on non-calibrated forecast demand.'] : [],
          limitations: [...(a.limitations ?? [])],
          isForecastBased: fc,
          bonusKey: 'dead_excess',
        });
      }
    }
  }

  // 11. Consume P3.8.7 Warehouse Intelligence Summaries
  const rawWhi = readOwnDataProp(input, 'warehouseIntelligenceSummaries').value;
  if (rawWhi !== undefined && rawWhi !== null) {
    if (!Array.isArray(rawWhi) || rawWhi.length > MAX_SOURCE_ASSESSMENTS) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidSourceAssessment,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.warehouseIntelligenceSummaries',
        explanation: `warehouseIntelligenceSummaries must be an array (<= ${MAX_SOURCE_ASSESSMENTS}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let i = 0; i < rawWhi.length; i++) {
      const ws = rawWhi[i] as Record<string, unknown>;
      const path = `input.warehouseIntelligenceSummaries[${i}]`;
      if (!isPlainObjectSafe(ws) || readOwnDataProp(ws, 'schemaVersion').value !== WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidSourceAssessment,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: `Expected valid WarehouseIntelligenceSummary with schemaVersion "${WAREHOUSE_INTELLIGENCE_SCHEMA_VERSION}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const a = ws as unknown as WarehouseIntelligenceSummary;
      if (a.tenantId !== safeTenantId) {
        findings.push({
          code: RecommendationEngineFindingCode.CrossTenantEvidence,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: `${path}.tenantId`,
          explanation: `Cross-tenant WarehouseIntelligenceSummary "${a.assessmentId}" rejected.`,
          blocksAssessment: true,
          sourceRefId: a.assessmentId,
        });
        return failEarly();
      }
      for (const dist of a.distributionAssessments ?? []) {
        if (dist.dominantWarehouseId && !checkWarehouseAuth(dist.dominantWarehouseId, `${path}.distributionAssessments.dominantWarehouseId`)) {
          return failEarly();
        }
        if (dist.status !== 'HIGH_CONCENTRATION') continue;
        const dq = mapUpstreamQuality(dist.dataQualityStatus);
        const conf = mapUpstreamConfidence(dist.evidenceConfidence);
        const isQualifiedOnly =
          dq === 'INVALID' || dq === 'UNRELIABLE_EVIDENCE' || dq === 'STALE' || dq === 'INSUFFICIENT_DATA';
        const attachedTransfer = dist.dominantWarehouseId
          ? transferByScope.get(`${dist.productId}::${dist.dominantWarehouseId}`) ?? null
          : null;
        const actionType: RecommendationActionType = attachedTransfer
          ? 'REQUEST_TRANSFER_PLAN_EVALUATION'
          : 'EVALUATE_WAREHOUSE_DISTRIBUTION_IMBALANCE';
        const ev: RecommendationEvidence = {
          sourceDomain: 'p387_warehouse_intelligence',
          sourceAssessmentId: a.assessmentId,
          sourceSchemaVersion: a.schemaVersion,
          sourceAlgorithmVersion: a.algorithmVersion,
          tenantId: safeTenantId,
          productId: dist.productId,
          warehouseId: dist.dominantWarehouseId,
          batchId: null,
          sourceFindingCodes: (a.findings ?? [])
            .filter((f) => f.productId === dist.productId)
            .map((f) => f.code),
          sourceRefIds: [a.assessmentId],
          dataQualityStatus: dq,
          evidenceConfidence: conf,
          isForecastBased: false,
          isForecastCalibrated: false,
          observedAtUtc: dist.slices[0]?.observedAtUtc ?? null,
        };
        const handoff: RecommendationPlanningHandoff = attachedTransfer
          ? {
              authority: 'p374_transfer_quantity_planning',
              planId: attachedTransfer.planId ?? null,
              outcome: attachedTransfer.outcome,
              recommendedQty: attachedTransfer.quantities?.recommendedTransferQty ?? null,
              requiresHumanReview: true,
              isExecuted: false,
              isDuplicatedCalculation: false,
            }
          : {
              authority: 'p374_transfer_quantity_planning',
              planId: null,
              outcome: null,
              recommendedQty: null,
              requiresHumanReview: true,
              isExecuted: false,
              isDuplicatedCalculation: false,
            };
        candidates.push({
          actionType,
          status: isQualifiedOnly ? 'QUALIFIED_NON_ACTIONABLE' : 'ADVISORY_READY',
          severity: mapRiskSeverity(dist.riskSeverity),
          confidence: conf,
          dataQualityStatus: dq,
          tenantId: safeTenantId,
          productId: dist.productId,
          warehouseId: dist.dominantWarehouseId,
          batchIds: [],
          title: `Evaluate warehouse concentration for ${dist.productId}`,
          rationale: `P3.8.7 "${a.assessmentId}" reported HIGH_CONCENTRATION (${dist.maxWarehouseShareBps ?? 'n/a'} bps vs policy ${dist.appliedMaxSingleWarehouseShareBps ?? 'n/a'} bps) across ${dist.comparableWarehouseCount} comparable warehouses.`,
          evidence: [ev],
          quantityAtRisk: null,
          unitId: dist.baseUnitId,
          affectedWarehouseCount: dist.comparableWarehouseCount,
          affectedBatchCount: null,
          estimatedDaysOfCoverage: null,
          basisDescription: 'Multi-warehouse stock concentration assessment from P3.8.7; physical capacity is not assessed.',
          exposureBasis: 'unavailable',
          planningHandoff: handoff,
          constraints: [
            'Physical warehouse capacity/utilization is NOT assessed.',
            'Advisory only; transfer execution requires P3.7.4 planning and human approval.',
          ],
          dependencies: ['P3.7.4 Inter-Warehouse Transfer Quantity Planning Authority'],
          missingEvidence: attachedTransfer ? [] : ['P3.7.4 transfer quantity plan evaluation'],
          assumptions: [],
          limitations: [...(a.limitations ?? [])],
          isForecastBased: false,
          bonusKey: 'distribution',
        });
      }
    }
  }

  // 12. Consume standalone non-calibrated DemandForecast inputs (strictly qualified)
  const rawFc = readOwnDataProp(input, 'demandForecasts').value;
  if (rawFc !== undefined && rawFc !== null) {
    if (!Array.isArray(rawFc) || rawFc.length > MAX_SOURCE_ASSESSMENTS) {
      findings.push({
        code: RecommendationEngineFindingCode.InvalidSourceAssessment,
        severity: 'error',
        tenantId: safeTenantId,
        productId: null,
        warehouseId: null,
        field: 'input.demandForecasts',
        explanation: `demandForecasts must be an array (<= ${MAX_SOURCE_ASSESSMENTS}).`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let i = 0; i < rawFc.length; i++) {
      const fc = rawFc[i] as Record<string, unknown>;
      const path = `input.demandForecasts[${i}]`;
      if (!isPlainObjectSafe(fc) || readOwnDataProp(fc, 'schemaVersion').value !== DEMAND_INTELLIGENCE_SCHEMA_VERSION) {
        findings.push({
          code: RecommendationEngineFindingCode.InvalidSourceAssessment,
          severity: 'error',
          tenantId: safeTenantId,
          productId: null,
          warehouseId: null,
          field: path,
          explanation: `Expected valid DemandForecast with schemaVersion "${DEMAND_INTELLIGENCE_SCHEMA_VERSION}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const a = fc as unknown as DemandForecast;
      if (a.tenantId !== safeTenantId) {
        findings.push({
          code: RecommendationEngineFindingCode.CrossTenantEvidence,
          severity: 'critical',
          tenantId: safeTenantId,
          productId: a.productId,
          warehouseId: a.warehouseId,
          field: `${path}.tenantId`,
          explanation: `Cross-tenant DemandForecast "${a.evidenceId}" rejected.`,
          blocksAssessment: true,
          sourceRefId: a.evidenceId,
        });
        return failEarly();
      }
      if (!checkWarehouseAuth(a.warehouseId, `${path}.warehouseId`)) return failEarly();
      findings.push({
        code: RecommendationEngineFindingCode.NonCalibratedForecastQualified,
        severity: 'warning',
        tenantId: safeTenantId,
        productId: a.productId,
        warehouseId: a.warehouseId,
        field: path,
        explanation: `DemandForecast "${a.evidenceId}" is NOT_BACKTESTED / NOT_CALIBRATED; treated strictly as qualified estimate.`,
        blocksAssessment: false,
        sourceRefId: a.evidenceId,
      });
      candidates.push({
        actionType: 'QUALIFIED_EVIDENCE_REVIEW',
        status: 'QUALIFIED_NON_ACTIONABLE',
        severity: 'INFO',
        confidence: 'UNVERIFIED',
        dataQualityStatus: 'QUALIFIED',
        tenantId: safeTenantId,
        productId: a.productId,
        warehouseId: a.warehouseId,
        batchIds: [],
        title: `Non-calibrated demand forecast review for ${a.productId}`,
        rationale: `DemandForecast "${a.evidenceId}" (${a.method}, horizon=${a.horizonDays}d) is NOT_BACKTESTED and NOT_CALIBRATED; cannot trigger verified operational recommendations alone.`,
        evidence: [
          {
            sourceDomain: 'p383_demand_forecast',
            sourceAssessmentId: a.evidenceId,
            sourceSchemaVersion: a.schemaVersion,
            sourceAlgorithmVersion: a.algorithmVersion,
            tenantId: safeTenantId,
            productId: a.productId,
            warehouseId: a.warehouseId,
            batchId: null,
            sourceFindingCodes: [],
            sourceRefIds: [...(a.sourceRefIds ?? [])],
            dataQualityStatus: 'QUALIFIED',
            evidenceConfidence: 'UNVERIFIED',
            isForecastBased: true,
            isForecastCalibrated: false,
            observedAtUtc: null,
          },
        ],
        quantityAtRisk: a.totalHorizonEstimate ?? null,
        unitId: a.baseUnitId,
        affectedWarehouseCount: a.warehouseId ? 1 : null,
        affectedBatchCount: null,
        estimatedDaysOfCoverage: null,
        basisDescription: 'Non-calibrated forecast horizon estimate only (NOT_BACKTESTED).',
        exposureBasis: 'unavailable',
        planningHandoff: noHandoff,
        constraints: ['Cannot be cast into P3.7.4 DemandObservationInput.', 'Not calibrated or backtested.'],
        dependencies: ['Verified historical demand observations'],
        missingEvidence: ['Backtested, calibrated forecast model'],
        assumptions: ['Forecast values are unverified statistical estimates.'],
        limitations: [...(a.limitations ?? [])],
        isForecastBased: true,
        bonusKey: 'none',
      });
    }
  }

  // 13. Deduplicate overlapping candidates by canonical scope + actionType + sorted batchIds
  const dedupMap = new Map<string, CandidateDraft>();
  let suppressedDuplicateCount = 0;
  for (const c of candidates) {
    const batchKey = c.batchIds.slice().sort(compareStringsOrdinal).join(',');
    const dedupKey = `${c.tenantId}|${c.productId ?? '*'}|${c.warehouseId ?? '*'}|${c.actionType}|${batchKey}`;
    const existing = dedupMap.get(dedupKey);
    if (!existing) {
      dedupMap.set(dedupKey, c);
    } else {
      suppressedDuplicateCount += 1;
      findings.push({
        code: RecommendationEngineFindingCode.DuplicateFindingMerged,
        severity: 'info',
        tenantId: c.tenantId,
        productId: c.productId,
        warehouseId: c.warehouseId,
        field: 'recommendations',
        explanation: `Merged overlapping ${c.actionType} recommendation into single deduplicated entry.`,
        blocksAssessment: false,
        sourceRefId: c.evidence[0]?.sourceAssessmentId ?? null,
      });
      // Merge evidence & preserve most conservative quality/confidence and highest severity
      const mergedEv = [...existing.evidence];
      for (const ev of c.evidence) {
        if (
          !mergedEv.some(
            (e) => e.sourceDomain === ev.sourceDomain && e.sourceAssessmentId === ev.sourceAssessmentId,
          )
        ) {
          mergedEv.push(ev);
        }
      }
      dedupMap.set(dedupKey, {
        ...existing,
        status:
          existing.status === 'QUALIFIED_NON_ACTIONABLE' || c.status === 'QUALIFIED_NON_ACTIONABLE'
            ? 'QUALIFIED_NON_ACTIONABLE'
            : existing.status,
        severity: maxSeverity(existing.severity, c.severity),
        confidence: worsenConfidence(existing.confidence, c.confidence),
        dataQualityStatus: worsenQuality(existing.dataQualityStatus, c.dataQualityStatus),
        evidence: mergedEv,
        quantityAtRisk: existing.quantityAtRisk ?? c.quantityAtRisk,
        constraints: Array.from(new Set([...existing.constraints, ...c.constraints])).sort(compareStringsOrdinal),
        dependencies: Array.from(new Set([...existing.dependencies, ...c.dependencies])).sort(compareStringsOrdinal),
        missingEvidence: Array.from(new Set([...existing.missingEvidence, ...c.missingEvidence])).sort(compareStringsOrdinal),
        assumptions: Array.from(new Set([...existing.assumptions, ...c.assumptions])).sort(compareStringsOrdinal),
        limitations: Array.from(new Set([...existing.limitations, ...c.limitations])).sort(compareStringsOrdinal),
        isForecastBased: existing.isForecastBased || c.isForecastBased,
      });
    }
  }

  // 14. Score, compute business impact, assign stable IDs & prioritize
  const computeScoreAndPriority = (
    draft: CandidateDraft,
  ): { readonly score: number | null; readonly priority: RecommendationPriority } => {
    if (draft.status === 'QUALIFIED_NON_ACTIONABLE' || draft.status === 'BLOCKED_EVIDENCE') {
      return { score: null, priority: 'QUALIFIED_REVIEW_ONLY' };
    }
    if (!policy || !policy.priorityWeights || !policy.priorityThresholds) {
      return { score: null, priority: 'UNPRIORITIZED_POLICY_REQUIRED' };
    }
    const w = policy.priorityWeights;
    let base = 0;
    if (draft.severity === 'CRITICAL') base = w.criticalSeverityWeight;
    else if (draft.severity === 'HIGH') base = w.highSeverityWeight;
    else if (draft.severity === 'MEDIUM') base = w.mediumSeverityWeight;
    else if (draft.severity === 'LOW') base = w.lowSeverityWeight;

    let bonus = 0;
    if (draft.bonusKey === 'expiry') bonus = w.expiryRiskBonus;
    else if (draft.bonusKey === 'stockout') bonus = w.stockoutRiskBonus;
    else if (draft.bonusKey === 'distribution') bonus = w.distributionImbalanceBonus;
    else if (draft.bonusKey === 'dead_excess') bonus = w.deadOrExcessBonus;

    const score = base + bonus;
    const t = policy.priorityThresholds;
    if (score >= t.p1CriticalMinScore) return { score, priority: 'P1_CRITICAL' };
    if (score >= t.p2HighMinScore) return { score, priority: 'P2_HIGH' };
    if (score >= t.p3MediumMinScore) return { score, priority: 'P3_MEDIUM' };
    return { score, priority: 'P4_LOW' };
  };

  const buildImpact = (draft: CandidateDraft): BusinessImpactAssessment => {
    const operationalImpact: OperationalImpactAssessment = {
      quantityAtRisk: draft.quantityAtRisk,
      unitId: draft.unitId,
      affectedWarehouseCount: draft.affectedWarehouseCount,
      affectedBatchCount: draft.affectedBatchCount,
      estimatedDaysOfCoverage: draft.estimatedDaysOfCoverage,
      isEstimateOnly: true,
      basisDescription: draft.basisDescription,
    };

    const unavailableFin = (
      status: FinancialImpactStatus,
      disclaimer: string,
    ): FinancialImpactAssessment => ({
      status,
      currency: null,
      exposureBasis: 'unavailable',
      unitCostPaisa: null,
      amountPaisa: null,
      amountDecimalString: null,
      roundingMode: null,
      valuationSourceRefId: null,
      valuationSourceSystem: null,
      isVerifiedCostBasis: false,
      isProjectedSavingsOrMargin: false,
      disclaimer,
    });

    if (draft.exposureBasis === 'unavailable') {
      return {
        status: draft.quantityAtRisk ? 'OPERATIONAL_ONLY_NO_VALUATION' : 'NOT_ASSESSABLE',
        operationalImpact,
        financialImpact: unavailableFin(
          'NOT_ASSESSABLE_MISSING_QUANTITY',
          'No monetary exposure basis applies to this recommendation without verified at-risk quantity.',
        ),
        assumptions: [...draft.assumptions],
        limitations: [...draft.limitations],
      };
    }

    if (!policy || !policy.allowFinancialImpactCalculation || policy.financialRoundingMode === null) {
      return {
        status: draft.quantityAtRisk ? 'UNCONFIGURED_POLICY' : 'NOT_ASSESSABLE',
        operationalImpact,
        financialImpact: unavailableFin(
          'NOT_ASSESSABLE_UNCONFIGURED_POLICY',
          'Financial exposure calculation requires explicit policy opt-in and financialRoundingMode.',
        ),
        assumptions: [...draft.assumptions],
        limitations: [...draft.limitations],
      };
    }

    if (!draft.quantityAtRisk || !draft.unitId) {
      return {
        status: 'NOT_ASSESSABLE',
        operationalImpact,
        financialImpact: unavailableFin(
          'NOT_ASSESSABLE_MISSING_QUANTITY',
          'Verified quantity at risk is absent; financial impact cannot be calculated.',
        ),
        assumptions: [...draft.assumptions],
        limitations: [...draft.limitations],
      };
    }

    const basisPref: 'unit_cost' | 'carrying_value_basis' | 'disposal_cost_basis' =
      draft.exposureBasis === 'expired_cost_exposure'
        ? 'disposal_cost_basis'
        : draft.exposureBasis === 'excess_carrying_exposure'
          ? 'carrying_value_basis'
          : 'unit_cost';
    const val = resolveValuation(draft.productId, draft.warehouseId, basisPref);
    if (!val) {
      findings.push({
        code: RecommendationEngineFindingCode.MissingFinancialValuation,
        severity: 'info',
        tenantId: draft.tenantId,
        productId: draft.productId,
        warehouseId: draft.warehouseId,
        field: 'verifiedValuations',
        explanation: `No verified valuation evidence for product "${draft.productId}"; financial impact reported as NOT_ASSESSABLE_MISSING_VALUATION.`,
        blocksAssessment: false,
        sourceRefId: null,
      });
      return {
        status: 'OPERATIONAL_ONLY_NO_VALUATION',
        operationalImpact,
        financialImpact: unavailableFin(
          'NOT_ASSESSABLE_MISSING_VALUATION',
          'No verified cost/valuation evidence supplied; monetary figures are never invented.',
        ),
        assumptions: [...draft.assumptions],
        limitations: [...draft.limitations, 'Monetary impact unavailable due to missing verified valuation.'],
      };
    }
    if (val.baseUnitId !== draft.unitId) {
      return {
        status: 'OPERATIONAL_ONLY_NO_VALUATION',
        operationalImpact,
        financialImpact: unavailableFin(
          'NOT_ASSESSABLE_UNIT_MISMATCH',
          `Valuation unit "${val.baseUnitId}" does not match quantity unit "${draft.unitId}".`,
        ),
        assumptions: [...draft.assumptions],
        limitations: [...draft.limitations],
      };
    }
    if (!val.isReliable) {
      return {
        status: 'OPERATIONAL_ONLY_NO_VALUATION',
        operationalImpact,
        financialImpact: unavailableFin(
          'NOT_ASSESSABLE_STALE_OR_UNRELIABLE',
          `Valuation "${val.valuationId}" is stale or unverified; monetary calculation withheld.`,
        ),
        assumptions: [...draft.assumptions],
        limitations: [...draft.limitations],
      };
    }

    const scaledQty = parseScaledQuantityFromEvidence(draft.quantityAtRisk);
    if (scaledQty < 0n || scaledQty > MAX_INVENTORY_SCALED_QUANTITY) {
      return {
        status: 'NOT_ASSESSABLE',
        operationalImpact,
        financialImpact: unavailableFin(
          'NOT_ASSESSABLE_OVERFLOW',
          'Quantity at risk is negative or exceeds MAX_INVENTORY_SCALED_QUANTITY.',
        ),
        assumptions: [...draft.assumptions],
        limitations: [...draft.limitations],
      };
    }

    const exposurePaisa = multiplyPaisaByScaledQuantity(
      val.unitCostPaisa,
      scaledQty,
      policy.financialRoundingMode,
    );
    if (exposurePaisa < 0n || exposurePaisa > MAX_EXPOSURE_PAISA) {
      findings.push({
        code: RecommendationEngineFindingCode.ArithmeticOverflow,
        severity: 'error',
        tenantId: draft.tenantId,
        productId: draft.productId,
        warehouseId: draft.warehouseId,
        field: 'financialImpact.amountPaisa',
        explanation: 'Calculated financial exposure exceeds safe upper bound.',
        blocksAssessment: false,
        sourceRefId: val.sourceRefId,
      });
      return {
        status: 'OPERATIONAL_ONLY_NO_VALUATION',
        operationalImpact,
        financialImpact: unavailableFin(
          'NOT_ASSESSABLE_OVERFLOW',
          'Calculated monetary exposure exceeded safe BigInt upper bound.',
        ),
        assumptions: [...draft.assumptions],
        limitations: [...draft.limitations],
      };
    }

    return {
      status: 'VERIFIED_FINANCIAL_AND_OPERATIONAL',
      operationalImpact,
      financialImpact: {
        status: 'VERIFIED_EXPOSURE_CALCULATED',
        currency: val.currency,
        exposureBasis: draft.exposureBasis,
        unitCostPaisa: val.unitCostPaisa.toString(),
        amountPaisa: exposurePaisa.toString(),
        amountDecimalString: paisaToDecimalString(exposurePaisa),
        roundingMode: policy.financialRoundingMode,
        valuationSourceRefId: val.sourceRefId,
        valuationSourceSystem: val.sourceSystem,
        isVerifiedCostBasis: true,
        isProjectedSavingsOrMargin: false,
        disclaimer:
          'Calculated strictly from verified caller-supplied unit cost in exact integer paisa (QUANTITY_SCALE = 1000). Not a guaranteed loss, margin, or savings claim.',
      },
      assumptions: [
        ...draft.assumptions,
        `Uses verified ${val.valuationBasis} (${val.sourceRefId}) with ${policy.financialRoundingMode} rounding.`,
      ],
      limitations: [...draft.limitations],
    };
  };

  const tieBreakMap = new Map<RecommendationActionType, number>();
  const tieOrder = policy?.actionTypeTieBreakOrder ?? DEFAULT_TIE_BREAK_ORDER;
  tieOrder.forEach((act, idx) => tieBreakMap.set(act, idx));

  const builtUnsorted: Array<{ rec: Omit<InventoryRecommendation, 'priorityRank' | 'conflictingRecommendationIds'>; draft: CandidateDraft }> = [];
  for (const draft of dedupMap.values()) {
    const sortedEvidence = draft.evidence.slice().sort((a, b) => {
      const d = compareStringsOrdinal(a.sourceDomain, b.sourceDomain);
      if (d !== 0) return d;
      return compareStringsOrdinal(a.sourceAssessmentId, b.sourceAssessmentId);
    });
    const sortedBatches = draft.batchIds.slice().sort(compareStringsOrdinal);
    const canonicalKey = [
      RECOMMENDATION_ENGINE_SCHEMA_VERSION,
      draft.tenantId,
      draft.productId ?? '*',
      draft.warehouseId ?? '*',
      draft.actionType,
      sortedBatches.join(','),
      sortedEvidence.map((e) => `${e.sourceDomain}:${e.sourceAssessmentId}`).join(','),
    ].join('|');
    const recId = deterministicRecId(canonicalKey);
    const { score, priority } = computeScoreAndPriority(draft);
    const impact = buildImpact(draft);

    builtUnsorted.push({
      draft,
      rec: {
        recommendationId: recId,
        actionType: draft.actionType,
        status: draft.status,
        priority,
        priorityScore: score,
        severity: draft.severity,
        confidence: draft.confidence,
        dataQualityStatus: draft.dataQualityStatus,
        tenantId: draft.tenantId,
        productId: draft.productId,
        warehouseId: draft.warehouseId,
        batchIds: sortedBatches,
        title: draft.title,
        rationale: draft.rationale,
        evidence: sortedEvidence,
        impact,
        planningHandoff: draft.planningHandoff,
        constraints: draft.constraints,
        dependencies: draft.dependencies,
        missingEvidence: draft.missingEvidence,
        isForecastBased: draft.isForecastBased,
        isForecastCalibrated: false,
        requiresHumanApproval: true,
        isExecutable: false,
        nonClaims: RECOMMENDATION_NON_CLAIMS,
      },
    });
  }

  // Deterministic ordering:
  // 1) ADVISORY_READY before QUALIFIED_NON_ACTIONABLE
  // 2) priorityScore DESC (nulls last)
  // 3) severity rank DESC
  // 4) tie-break actionType precedence ASC
  // 5) productId ASC, warehouseId ASC, recommendationId ASC
  builtUnsorted.sort((a, b) => {
    const stA = a.rec.status === 'ADVISORY_READY' ? 0 : 1;
    const stB = b.rec.status === 'ADVISORY_READY' ? 0 : 1;
    if (stA !== stB) return stA - stB;

    const scA = a.rec.priorityScore;
    const scB = b.rec.priorityScore;
    if (scA !== null && scB !== null && scA !== scB) return scB - scA;
    if (scA !== null && scB === null) return -1;
    if (scA === null && scB !== null) return 1;

    const svDiff = SEVERITY_RANK[b.rec.severity] - SEVERITY_RANK[a.rec.severity];
    if (svDiff !== 0) return svDiff;

    const tbA = tieBreakMap.get(a.rec.actionType) ?? 999;
    const tbB = tieBreakMap.get(b.rec.actionType) ?? 999;
    if (tbA !== tbB) return tbA - tbB;

    const pDiff = compareStringsOrdinal(a.rec.productId ?? '', b.rec.productId ?? '');
    if (pDiff !== 0) return pDiff;
    const wDiff = compareStringsOrdinal(a.rec.warehouseId ?? '', b.rec.warehouseId ?? '');
    if (wDiff !== 0) return wDiff;
    return compareStringsOrdinal(a.rec.recommendationId, b.rec.recommendationId);
  });

  if (builtUnsorted.length > MAX_RECOMMENDATIONS) {
    findings.push({
      code: RecommendationEngineFindingCode.StructureLimitExceeded,
      severity: 'error',
      tenantId: safeTenantId,
      productId: null,
      warehouseId: null,
      field: 'recommendations',
      explanation: `Generated recommendation count (${builtUnsorted.length}) exceeded MAX_RECOMMENDATIONS (${MAX_RECOMMENDATIONS}).`,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }

  // 15. Contradiction detection (e.g. replenishment/stockout vs dead/excess for same product+warehouse)
  const SHORTAGE_ACTIONS: ReadonlySet<RecommendationActionType> = new Set([
    'REVIEW_STOCKOUT_RISK',
    'REQUEST_REPLENISHMENT_PLAN_EVALUATION',
  ]);
  const SURPLUS_ACTIONS: ReadonlySet<RecommendationActionType> = new Set([
    'INVESTIGATE_DEAD_STOCK',
    'INVESTIGATE_EXCESS_INVENTORY',
  ]);
  const byScope = new Map<string, Array<typeof builtUnsorted[number]['rec']>>();
  for (const item of builtUnsorted) {
    if (!item.rec.productId) continue;
    const k = `${item.rec.tenantId}|${item.rec.productId}|${item.rec.warehouseId ?? '*'}`;
    const arr = byScope.get(k) ?? [];
    arr.push(item.rec);
    byScope.set(k, arr);
  }
  const conflictIdsByRec = new Map<string, Set<string>>();
  const contradictions: RecommendationContradiction[] = [];
  for (const [, recs] of byScope.entries()) {
    const shortages = recs.filter((r) => SHORTAGE_ACTIONS.has(r.actionType));
    const surpluses = recs.filter((r) => SURPLUS_ACTIONS.has(r.actionType));
    if (shortages.length > 0 && surpluses.length > 0) {
      const involved = [...shortages, ...surpluses];
      const ids = involved.map((r) => r.recommendationId).sort(compareStringsOrdinal);
      const actions = Array.from(new Set(involved.map((r) => r.actionType))).sort(compareStringsOrdinal);
      for (const r of involved) {
        const set = conflictIdsByRec.get(r.recommendationId) ?? new Set<string>();
        for (const other of ids) {
          if (other !== r.recommendationId) set.add(other);
        }
        conflictIdsByRec.set(r.recommendationId, set);
      }
      contradictions.push({
        tenantId: involved[0].tenantId,
        productId: involved[0].productId!,
        warehouseId: involved[0].warehouseId,
        recommendationIds: ids,
        actionTypes: actions,
        reason:
          'Simultaneous shortage/replenishment and dead-stock/excess recommendations detected for the same tenant/product/warehouse scope; human reconciliation required.',
      });
      findings.push({
        code: RecommendationEngineFindingCode.ContradictoryRecommendations,
        severity: 'warning',
        tenantId: involved[0].tenantId,
        productId: involved[0].productId,
        warehouseId: involved[0].warehouseId,
        field: 'contradictions',
        explanation: `Contradictory recommendations (${actions.join(', ')}) for product "${involved[0].productId}".`,
        blocksAssessment: false,
        sourceRefId: null,
      });
    }
  }
  contradictions.sort((a, b) => {
    const p = compareStringsOrdinal(a.productId, b.productId);
    if (p !== 0) return p;
    return compareStringsOrdinal(a.warehouseId ?? '', b.warehouseId ?? '');
  });

  const finalRecommendations: InventoryRecommendation[] = builtUnsorted.map((item, idx) => ({
    ...item.rec,
    priorityRank: idx + 1,
    conflictingRecommendationIds: Array.from(conflictIdsByRec.get(item.rec.recommendationId) ?? []).sort(
      compareStringsOrdinal,
    ),
  }));

  // 16. Overall data-quality & confidence rollups (strictly separated from severity/priority)
  let overallDQ: RecommendationDataQualityStatus = 'VALID';
  let overallConf: RecommendationEvidenceConfidence = 'HIGH';
  for (const r of finalRecommendations) {
    overallDQ = worsenQuality(overallDQ, r.dataQualityStatus);
    overallConf = worsenConfidence(overallConf, r.confidence);
  }
  if (finalRecommendations.length === 0) {
    overallDQ = 'VALID';
    overallConf = 'HIGH';
  }

  const actionableAdvisoryCount = finalRecommendations.filter((r) => r.status === 'ADVISORY_READY').length;
  const qualifiedNonActionableCount = finalRecommendations.filter(
    (r) => r.status === 'QUALIFIED_NON_ACTIONABLE',
  ).length;

  const { capped, truncated } = capFindings(findings);
  const limitations: string[] = [
    'All recommendations are strictly advisory and require explicit human approval before any planning or execution.',
    'WAREHOUSE_POSTING_DISABLED, Production Blockers A & B, P3.5 HIGH-01, MW-GAP-10, P2.4 reconciliation, and Master Integration I1–I14 HOLD remain active.',
    'Monetary impact is calculated solely from verified caller-supplied unit cost evidence in exact integer paisa (QUANTITY_SCALE = 1000).',
    'Non-calibrated DemandForecast estimates are never treated as verified demand or fed into P3.7.4 DemandObservationInput.',
  ];

  const assessment: RecommendationAssessment = {
    schemaVersion: RECOMMENDATION_ENGINE_SCHEMA_VERSION,
    algorithmVersion: RECOMMENDATION_ENGINE_ALGORITHM_VERSION,
    assessmentId,
    tenantId: safeTenantId,
    tenantIdentitySource: 'auth_token',
    policyStatus,
    appliedPolicyRef: policy
      ? {
          policyId: policy.policyId,
          policyVersion: policy.policyVersion,
          allowFinancialImpactCalculation: policy.allowFinancialImpactCalculation,
          allowNonCalibratedForecastRecommendations: policy.allowNonCalibratedForecastRecommendations,
          maxEvidenceAgeMs: policy.maxEvidenceAgeMs,
          financialRoundingMode: policy.financialRoundingMode,
          priorityWeightsConfigured: policy.priorityWeights !== null,
          priorityThresholdsConfigured: policy.priorityThresholds !== null,
        }
      : null,
    overallDataQualityStatus: overallDQ,
    overallEvidenceConfidence: overallConf,
    recommendationCount: finalRecommendations.length,
    actionableAdvisoryCount,
    qualifiedNonActionableCount,
    suppressedDuplicateCount,
    contradictionCount: contradictions.length,
    recommendations: finalRecommendations,
    contradictions,
    severityCounts: countSeverities(capped),
    findings: capped,
    truncatedFindingCount: truncated,
    limitations,
    nonClaims: RECOMMENDATION_NON_CLAIMS,
  };

  return deepFreeze({
    ok: true,
    assessment,
    overallDataQualityStatus: overallDQ,
    overallEvidenceConfidence: overallConf,
    findings: capped,
    truncatedFindingCount: truncated,
  });
}

/** Strictly JSON-safe serializer (converts any unexpected bigint to decimal string). */
export function serializeRecommendationAssessmentForJson(
  assessment: RecommendationAssessment,
): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(assessment, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  ) as Record<string, unknown>;
}
