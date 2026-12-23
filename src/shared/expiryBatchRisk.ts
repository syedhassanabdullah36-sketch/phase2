/**
 * P3.8.5 — Pure, Deterministic, Read-Only Expiry & Batch Risk Intelligence.
 *
 * Strictly pure, deterministic, isomorphic (browser & Node.js safe),
 * non-mutating, DB-agnostic, and free of FEFO allocation, batch registry
 * mutation, disposal/write-off actions, financial loss, or AI predictions.
 *
 * AUTHORITIES REUSED:
 * - `QUANTITY_SCALE`, `AiAuthorityLevel` (`src/shared/constants.ts`)
 * - `ScaledQuantity`, `scaledQuantityToString`, `serializeScaledQuantity` (`src/shared/quantity.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity`, `InventoryErrorCode` (`src/shared/inventory.ts`)
 * - `BatchLifecycleStatus`, `ExpiryBoundaryPolicy`, `ExpiryClassification`,
 *   `compareIsoDateOnly`, `deriveExpiryClassification`, `diffIsoDateDays`,
 *   `resolveBusinessDateForTimezone`, `validateBatchIdentifierStrict`,
 *   `validateIsoDateOnly`, `type BatchId` (`src/shared/batchInventory.ts`)
 * - `EvidenceCondition` (`src/shared/planningContracts.ts`)
 * - P3.8.2 evidence primitives (`src/shared/inventoryEvidenceContracts.ts`)
 * - `TenantContext`, `TenantId` (`src/shared/security.ts`)
 * - `WarehouseAccessGrant` (`src/shared/securityTenantIsolationContracts.ts`)
 * - `ProductId` (`src/shared/catalogue.ts`), `UnitId` (`src/shared/catalogueTaxonomy.ts`), `WarehouseId` (`src/shared/warehouse.ts`)
 *
 * HARD BOUNDARIES:
 * - P3.4 batch identity & FEFO authority (`batchInventory.ts`, `expiryIntelligence.ts`,
 *   `fefoAllocation.ts`) remain strictly authoritative.
 * - Missing expiry date is NEVER interpreted as non-expiring.
 * - NEVER invents near-expiry thresholds when policy is unconfigured.
 * - NEVER reconstructs stock availability or FEFO ordering.
 * - NEVER infers financial loss, wastage value, or disposal actions.
 * - Zero `Date.now()`, zero `Math.random()`, zero DB/network/filesystem/env access, zero mutation.
 */

import {
  BatchLifecycleStatus,
  compareIsoDateOnly,
  deriveExpiryClassification,
  diffIsoDateDays,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  resolveBusinessDateForTimezone,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
} from './constants.ts';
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
  parseStrictIsoTimestamp,
  SupportedEvidenceCategory,
  type EvidenceSourceProvenance,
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
// Versions, Constants & Status Types
// ---------------------------------------------------------------------------

export const EXPIRY_BATCH_RISK_SCHEMA_VERSION = 'p3.8.5.v1' as const;
export const EXPIRY_BATCH_RISK_ALGORITHM_VERSION = 'expiry-batch-risk-v1' as const;

export const MAX_BATCH_RISK_ITEMS = 500 as const;

/** Verified batch-level quantity source systems. */
export const TRUSTED_BATCH_QUANTITY_SOURCES: ReadonlySet<string> = new Set([
  'batch_projection',
  'warehouse_availability_planning',
  'stock_projection',
]);

export type BatchExpiryIntelligenceStatus =
  | 'EXPIRED'
  | 'CRITICAL_NEAR_EXPIRY'
  | 'EXPIRING_SOON'
  | 'NOT_YET_AT_RISK'
  | 'UNKNOWN_EXPIRY'
  | 'INVALID_EXPIRY'
  | 'UNCONFIGURED_THRESHOLD'
  | 'UNRELIABLE_EVIDENCE';

export type ExpiryRiskSeverity =
  | 'CRITICAL'
  | 'HIGH'
  | 'MEDIUM'
  | 'LOW'
  | 'UNCONFIGURED_POLICY'
  | 'INDETERMINATE';

export type ExpiryEvidenceConfidence =
  | 'HIGH'
  | 'MODERATE'
  | 'LOW'
  | 'UNVERIFIED'
  | 'INVALID';

export type ExpiryDataQualityStatus =
  | 'VALID'
  | 'QUALIFIED'
  | 'INSUFFICIENT_DATA'
  | 'STALE'
  | 'UNRELIABLE_EVIDENCE'
  | 'INVALID';

export type BatchQuantityEvidenceStatus =
  | 'VERIFIED_BATCH_QUANTITY'
  | 'UNVERIFIED_PROVENANCE'
  | 'MISSING_QUANTITY';

export type EvaluationDateSemantics =
  | 'date_only'
  | 'timestamp_resolved_to_timezone';

export enum ExpiryRiskFindingCode {
  MalformedInput = 'EXP_MALFORMED_INPUT',
  UnsafeObjectStructure = 'EXP_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'EXP_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'EXP_STRUCTURE_LIMIT_EXCEEDED',
  InvalidIdentifier = 'EXP_INVALID_IDENTIFIER',
  UntrustedTenantContext = 'EXP_UNTRUSTED_TENANT_CONTEXT',
  UnverifiableTenantIdentity = 'EXP_UNVERIFIABLE_TENANT_IDENTITY',
  CrossTenantEvidence = 'EXP_CROSS_TENANT_EVIDENCE',
  ProductMismatch = 'EXP_PRODUCT_MISMATCH',
  WarehouseMismatch = 'EXP_WAREHOUSE_MISMATCH',
  UnitMismatch = 'EXP_UNIT_MISMATCH',
  UnverifiableWarehouseReference = 'EXP_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'EXP_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  MissingEvaluationDate = 'EXP_MISSING_EVALUATION_DATE',
  InvalidEvaluationDate = 'EXP_INVALID_EVALUATION_DATE',
  ConflictingEvaluationDate = 'EXP_CONFLICTING_EVALUATION_DATE',
  InvalidTimezone = 'EXP_INVALID_TIMEZONE',
  InvalidExpiryDate = 'EXP_INVALID_EXPIRY_DATE',
  MissingExpiryDate = 'EXP_MISSING_EXPIRY_DATE',
  InvalidManufacturingDate = 'EXP_INVALID_MANUFACTURING_DATE',
  InvalidDateRange = 'EXP_INVALID_DATE_RANGE',
  InvalidLifecycleStatus = 'EXP_INVALID_LIFECYCLE_STATUS',
  DuplicateBatchEvidence = 'EXP_DUPLICATE_BATCH_EVIDENCE',
  ConflictingBatchEvidence = 'EXP_CONFLICTING_BATCH_EVIDENCE',
  MissingSourceProvenance = 'EXP_MISSING_SOURCE_PROVENANCE',
  UnreliableSourceCondition = 'EXP_UNRELIABLE_SOURCE_CONDITION',
  StaleBatchEvidence = 'EXP_STALE_BATCH_EVIDENCE',
  FutureDatedEvidence = 'EXP_FUTURE_DATED_EVIDENCE',
  FreshnessUnverifiedNoReferenceTime = 'EXP_FRESHNESS_UNVERIFIED_NO_REF_TIME',
  InvalidBatchQuantity = 'EXP_INVALID_BATCH_QUANTITY',
  UnverifiedBatchQuantity = 'EXP_UNVERIFIED_BATCH_QUANTITY',
  MissingBatchQuantity = 'EXP_MISSING_BATCH_QUANTITY',
  InvalidPolicy = 'EXP_INVALID_POLICY',
  UnconfiguredThresholdPolicy = 'EXP_UNCONFIGURED_THRESHOLD_POLICY',
  BatchExpired = 'EXP_BATCH_EXPIRED',
  BatchCriticalNearExpiry = 'EXP_BATCH_CRITICAL_NEAR_EXPIRY',
  BatchExpiringSoon = 'EXP_BATCH_EXPIRING_SOON',
  BatchNotActiveLifecycle = 'EXP_BATCH_NOT_ACTIVE_LIFECYCLE',
  ArithmeticOverflow = 'EXP_ARITHMETIC_OVERFLOW',
  EmptyBatchInput = 'EXP_EMPTY_BATCH_INPUT',
}

export interface ExpiryRiskFinding {
  readonly code: ExpiryRiskFindingCode;
  readonly severity: InventoryDataQualitySeverity;
  readonly batchId: string | null;
  readonly field: string;
  readonly explanation: string;
  readonly blocksAssessment: boolean;
  readonly sourceRefId: string | null;
}

export interface ExpiryRiskNonClaims {
  readonly isFefoAuthority: false;
  readonly isBatchRegistryAuthority: false;
  readonly isInventoryAuthority: false;
  readonly isAvailabilityCalculator: false;
  readonly isFinancialValuation: false;
  readonly isWastageLossEstimate: false;
  readonly isDisposalRecommendation: false;
  readonly isPersisted: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const EXPIRY_RISK_NON_CLAIMS: ExpiryRiskNonClaims = Object.freeze({
  isFefoAuthority: false,
  isBatchRegistryAuthority: false,
  isInventoryAuthority: false,
  isAvailabilityCalculator: false,
  isFinancialValuation: false,
  isWastageLossEstimate: false,
  isDisposalRecommendation: false,
  isPersisted: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

// ---------------------------------------------------------------------------
// Input & Policy Contracts
// ---------------------------------------------------------------------------

export interface ExpiryRiskPolicy {
  readonly policyId: string;
  readonly policyVersion: string;
  /** Explicit P3.4 boundary rule (`on_or_after` | `after`). */
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  /**
   * Explicit near-expiry threshold in non-negative integer calendar days.
   * Must be `null` when unconfigured — NO magic default is invented.
   */
  readonly nearExpiryThresholdDays: number | null;
  /**
   * Optional stricter critical near-expiry threshold (must be <= nearExpiryThresholdDays).
   * Must be `null` when unconfigured.
   */
  readonly criticalExpiryThresholdDays?: number | null;
  /** Optional explicit max age (ms) for freshness verification against explicit referenceTime. */
  readonly maxEvidenceAgeMs?: number | null;
}

export interface BatchQuantityEvidenceInput {
  /** Exact scaled integer string (QUANTITY_SCALE = 1000). */
  readonly scaledInteger: string;
  readonly scale: typeof QUANTITY_SCALE;
  readonly source: {
    readonly sourceRefId: string;
    readonly sourceSystem: string;
    readonly sourceRevision?: string | null;
    readonly tenantId: TenantId;
    readonly observedAt: string;
    readonly condition: EvidenceCondition;
  };
}

export interface BatchExpiryInputItem {
  readonly batchId: BatchId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId?: UnitId | null;
  readonly lifecycleStatus: BatchLifecycleStatus;
  /** Strict calendar date `YYYY-MM-DD`, or `null` (NEVER treated as non-expiring). */
  readonly expiryDate: string | null;
  readonly manufacturingDate?: string | null;
  /** Optional verified batch-level quantity with explicit provenance. */
  readonly quantityEvidence?: BatchQuantityEvidenceInput | null;
  /** Optional source provenance for the batch expiry record itself. */
  readonly source?: {
    readonly sourceRefId: string;
    readonly sourceSystem: string;
    readonly sourceRevision?: string | null;
    readonly tenantId: TenantId;
    readonly observedAt: string;
    readonly condition: EvidenceCondition;
  } | null;
}

export interface ExpiryRiskEvaluationInput {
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
  /** Direct caller-supplied batch expiry evidence items. */
  readonly batches?: readonly BatchExpiryInputItem[];
  /** Optional validated P3.8.2 evidence snapshots carrying `batch_expiry` entries. */
  readonly inventoryEvidenceSnapshots?: readonly {
    readonly snapshot: InventoryEvidenceSnapshot;
    readonly quality: InventoryDataQuality;
  }[];
  /** Explicit caller-supplied policy; null/undefined preserves UNCONFIGURED_POLICY. */
  readonly policy?: ExpiryRiskPolicy | null;
}

export interface ExpiryRiskEvaluationOptions {
  readonly trustedTenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  /** Optional explicit ISO-8601 reference time for freshness/future checks (never Date.now()). */
  readonly referenceTime?: string | null;
  readonly allowedFutureSkewMs?: number;
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
}

// ---------------------------------------------------------------------------
// Output Contracts
// ---------------------------------------------------------------------------

export interface ShelfLifeAssessment {
  readonly expiryDate: string | null;
  readonly manufacturingDate: string | null;
  readonly evaluationBusinessDate: string;
  readonly dateSemantics: EvaluationDateSemantics;
  readonly evaluationTimezone: string | null;
  readonly daysUntilExpiry: number | null;
  readonly totalShelfLifeDays: number | null;
  readonly isExpired: boolean | null;
  readonly isMissingExpiry: boolean;
  /** Always false: missing expiry is never assumed non-expiring. */
  readonly isAssumedNonExpiring: false;
  readonly boundaryPolicy: ExpiryBoundaryPolicy;
}

export interface BatchExpiryAssessment {
  readonly batchId: BatchId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId | null;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiryStatus: BatchExpiryIntelligenceStatus;
  readonly p34ExpiryClassification: ExpiryClassification | null;
  readonly riskSeverity: ExpiryRiskSeverity;
  readonly dataQualityStatus: ExpiryDataQualityStatus;
  readonly evidenceConfidence: ExpiryEvidenceConfidence;
  readonly shelfLife: ShelfLifeAssessment;
  readonly quantityStatus: BatchQuantityEvidenceStatus;
  readonly verifiedQuantity: NormalizedEvidenceQuantity | null;
  readonly sourceProvenance: {
    readonly expirySourceRefId: string | null;
    readonly expirySourceSystem: string | null;
    readonly expiryObservedAtUtc: string | null;
    readonly quantitySourceRefId: string | null;
    readonly quantitySourceSystem: string | null;
    readonly quantityObservedAtUtc: string | null;
  };
  readonly rationale: string;
}

export interface ExpiryRiskSummary {
  readonly totalBatchCount: number;
  readonly expiredBatchCount: number;
  readonly criticalNearExpiryBatchCount: number;
  readonly expiringSoonBatchCount: number;
  readonly notYetAtRiskBatchCount: number;
  readonly unknownExpiryBatchCount: number;
  readonly unconfiguredThresholdBatchCount: number;
  readonly unreliableBatchCount: number;
  readonly verifiedQuantityBatchCount: number;
  readonly missingQuantityBatchCount: number;
  readonly expiredVerifiedQuantity: NormalizedEvidenceQuantity | null;
  readonly nearExpiryVerifiedQuantity: NormalizedEvidenceQuantity | null;
  readonly totalVerifiedQuantity: NormalizedEvidenceQuantity | null;
  readonly hasUnquantifiedRiskBatches: boolean;
}

export interface ExpiryRiskAssessment {
  readonly schemaVersion: typeof EXPIRY_BATCH_RISK_SCHEMA_VERSION;
  readonly algorithmVersion: typeof EXPIRY_BATCH_RISK_ALGORITHM_VERSION;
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
    readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
    readonly nearExpiryThresholdDays: number | null;
    readonly criticalExpiryThresholdDays: number | null;
    readonly maxEvidenceAgeMs: number | null;
  } | null;
  readonly overallRiskSeverity: ExpiryRiskSeverity;
  readonly overallDataQualityStatus: ExpiryDataQualityStatus;
  readonly overallEvidenceConfidence: ExpiryEvidenceConfidence;
  /** Deterministically ordered by (expiryDate nulls last, daysUntilExpiry asc, batchId asc). */
  readonly batchAssessments: readonly BatchExpiryAssessment[];
  readonly summary: ExpiryRiskSummary;
  readonly severityCounts: Readonly<Record<InventoryDataQualitySeverity, number>>;
  readonly findings: readonly ExpiryRiskFinding[];
  readonly truncatedFindingCount: number;
  readonly limitations: readonly string[];
  readonly nonClaims: ExpiryRiskNonClaims;
}

export interface ExpiryRiskEvaluationResult {
  readonly ok: boolean;
  readonly assessment: ExpiryRiskAssessment | null;
  readonly overallDataQualityStatus: ExpiryDataQualityStatus;
  readonly overallEvidenceConfidence: ExpiryEvidenceConfidence;
  readonly findings: readonly ExpiryRiskFinding[];
  readonly truncatedFindingCount: number;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Active-Stack Cycle Guard, No Floats, No Date.now())
// ---------------------------------------------------------------------------

const VALID_LIFECYCLE_STATUSES: ReadonlySet<string> = new Set(Object.values(BatchLifecycleStatus));
const VALID_BOUNDARY_POLICIES: ReadonlySet<string> = new Set(Object.values(ExpiryBoundaryPolicy));
const VALID_EVIDENCE_CONDITIONS: ReadonlySet<string> = new Set(Object.values(EvidenceCondition));
const SEVERITY_RANK: Readonly<Record<InventoryDataQualitySeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};
const RISK_RANK: Readonly<Record<ExpiryRiskSeverity, number>> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  INDETERMINATE: 3,
  UNCONFIGURED_POLICY: 4,
  LOW: 5,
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

function scanObjectSafety(
  value: unknown,
  path: string,
  depth: number,
  state: { nodes: number; readonly maxDepth: number; readonly maxCollection: number; readonly maxNodes: number },
  findings: ExpiryRiskFinding[],
  seen = new WeakSet<object>(),
): void {
  if (value === null || typeof value !== 'object') return;
  const obj = value as object;
  if (seen.has(obj)) {
    findings.push({
      code: ExpiryRiskFindingCode.UnsafeObjectStructure,
      severity: 'critical',
      batchId: null,
      field: path,
      explanation: 'Cyclic object reference detected in input payload.',
      blocksAssessment: true,
      sourceRefId: null,
    });
    return;
  }
  if (depth > state.maxDepth) {
    findings.push({
      code: ExpiryRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
      batchId: null,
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
      code: ExpiryRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
      batchId: null,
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
          code: ExpiryRiskFindingCode.StructureLimitExceeded,
          severity: 'critical',
          batchId: null,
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
            code: ExpiryRiskFindingCode.UnsafeObjectStructure,
            severity: 'critical',
            batchId: null,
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
        code: ExpiryRiskFindingCode.UnsafeObjectStructure,
        severity: 'critical',
        batchId: null,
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
        code: ExpiryRiskFindingCode.StructureLimitExceeded,
        severity: 'critical',
        batchId: null,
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
          code: ExpiryRiskFindingCode.PrototypePollutionKey,
          severity: 'critical',
          batchId: null,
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
          code: ExpiryRiskFindingCode.UnsafeObjectStructure,
          severity: 'critical',
          batchId: null,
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
  rawFindings: readonly ExpiryRiskFinding[],
): { readonly findings: readonly ExpiryRiskFinding[]; readonly truncatedCount: number } {
  const dedup = new Map<string, ExpiryRiskFinding>();
  for (const f of rawFindings) {
    const key = JSON.stringify([f.code, f.severity, f.batchId, f.field, f.sourceRefId, f.explanation]);
    dedup.set(key, f);
  }
  const sorted = [...dedup.values()].sort((a, b) => {
    const sr = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sr !== 0) return sr;
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    const ab = a.batchId ?? '';
    const bb = b.batchId ?? '';
    if (ab !== bb) return ab < bb ? -1 : 1;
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
  rawFindings: readonly ExpiryRiskFinding[],
): Readonly<Record<InventoryDataQualitySeverity, number>> {
  const counts = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const f of rawFindings) counts[f.severity]++;
  return Object.freeze(counts);
}

// ---------------------------------------------------------------------------
// Primary Pure Expiry & Batch Risk Evaluator
// ---------------------------------------------------------------------------

/**
 * Purely evaluate batch expiry, remaining shelf life, and expiry risk over
 * validated caller-supplied batch evidence and/or P3.8.2 evidence snapshots.
 * Reuses P3.4 `deriveExpiryClassification`, `resolveBusinessDateForTimezone`,
 * `validateIsoDateOnly`, and `diffIsoDateDays` directly.
 */
export function evaluateExpiryAndBatchRisk(
  rawInput: unknown,
  options: ExpiryRiskEvaluationOptions = {},
): ExpiryRiskEvaluationResult {
  const findings: ExpiryRiskFinding[] = [];
  const failEarly = (
    dqStatus: ExpiryDataQualityStatus = 'INVALID',
    conf: ExpiryEvidenceConfidence = 'INVALID',
  ): ExpiryRiskEvaluationResult => {
    const { findings: sorted, truncatedCount } = sortAndCapFindings(findings);
    return deepFreeze({
      ok: false,
      assessment: null,
      overallDataQualityStatus: dqStatus,
      overallEvidenceConfidence: conf,
      findings: sorted,
      truncatedFindingCount: truncatedCount,
    });
  };

  // 1. Structural safety scan
  if (!isPlainObjectSafe(rawInput)) {
    findings.push({
      code: ExpiryRiskFindingCode.MalformedInput,
      severity: 'critical',
      batchId: null,
      field: 'input',
      explanation: 'Expiry risk evaluation input must be a plain object.',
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
      maxCollection: options.maxCollectionSize ?? Math.max(MAX_EVIDENCE_COLLECTION_SIZE, MAX_BATCH_RISK_ITEMS),
      maxNodes: options.maxTotalNodes ?? Math.max(MAX_EVIDENCE_TOTAL_NODES, 16_000),
    },
    findings,
  );
  if (
    findings.some(
      (f) =>
        f.code === ExpiryRiskFindingCode.PrototypePollutionKey ||
        f.code === ExpiryRiskFindingCode.UnsafeObjectStructure ||
        f.code === ExpiryRiskFindingCode.StructureLimitExceeded,
    )
  ) {
    return failEarly();
  }

  const raw = rawInput as Record<string, unknown>;

  // 2. Core identifiers & trusted tenant boundary
  const aIdRes = validateBatchIdentifierStrict(readOwnDataProp(raw, 'assessmentId').value, 'input.assessmentId');
  const assessmentId = aIdRes.valid ? aIdRes.value : null;
  if (!aIdRes.valid) {
    findings.push({
      code: ExpiryRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      batchId: null,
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
      code: ExpiryRiskFindingCode.UnverifiableTenantIdentity,
      severity: 'critical',
      batchId: null,
      field: 'options.trustedTenantContext',
      explanation: 'Trusted auth_token TenantContext is required.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (trustedCtx.source !== 'auth_token') {
    findings.push({
      code: ExpiryRiskFindingCode.UntrustedTenantContext,
      severity: 'critical',
      batchId: null,
      field: 'options.trustedTenantContext.source',
      explanation: `TenantContext source "${trustedCtx.source}" is untrusted; expected "auth_token".`,
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else {
    const tcRes = validateBatchIdentifierStrict(trustedCtx.tenantId, 'trustedTenantContext.tenantId');
    if (!tcRes.valid) {
      findings.push({
        code: ExpiryRiskFindingCode.UntrustedTenantContext,
        severity: 'critical',
        batchId: null,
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
      code: ExpiryRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      batchId: null,
      field: 'input.tenantId',
      explanation: pTenantRes.message,
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else if (trustedTenantId && pTenantRes.value !== trustedTenantId) {
    findings.push({
      code: ExpiryRiskFindingCode.CrossTenantEvidence,
      severity: 'critical',
      batchId: null,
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
      code: ExpiryRiskFindingCode.InvalidIdentifier,
      severity: 'error',
      batchId: null,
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
        code: ExpiryRiskFindingCode.InvalidIdentifier,
        severity: 'error',
        batchId: null,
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
        code: ExpiryRiskFindingCode.InvalidIdentifier,
        severity: 'error',
        batchId: null,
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
          code: ExpiryRiskFindingCode.UnverifiableWarehouseReference,
          severity: 'warning',
          batchId: null,
          field: 'input.warehouseId',
          explanation: 'Warehouse reference cannot be authoritatively verified (MW-GAP-10 / grant unavailable).',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (trustedTenantId && grant.tenantId !== trustedTenantId) {
        findings.push({
          code: ExpiryRiskFindingCode.CrossTenantEvidence,
          severity: 'critical',
          batchId: null,
          field: 'options.warehouseAccessGrant.tenantId',
          explanation: 'Warehouse access grant belongs to a different tenant.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (!grant.allowedWarehouseIds.includes(warehouseId)) {
        findings.push({
          code: ExpiryRiskFindingCode.UnauthorizedWarehouseReference,
          severity: 'critical',
          batchId: null,
          field: 'input.warehouseId',
          explanation: `Warehouse "${warehouseId}" is outside authorized warehouse access grant.`,
          blocksAssessment: true,
          sourceRefId: null,
        });
      }
    }
  }

  // 3. Explicit Evaluation Date/Time Resolution (ZERO system clock!)
  const rawEvalDate = readOwnDataProp(raw, 'evaluationDate').value;
  const rawEvalTime = readOwnDataProp(raw, 'evaluationTime').value;
  let evalBusinessDate: string | null = null;
  let dateSemantics: EvaluationDateSemantics = 'date_only';
  let evalTimezone: string | null = null;
  let resolvedFromTime: string | null = null;

  if (rawEvalDate !== null && rawEvalDate !== undefined) {
    const dRes = validateIsoDateOnly(rawEvalDate, 'input.evaluationDate');
    if (!dRes.valid) {
      findings.push({
        code: ExpiryRiskFindingCode.InvalidEvaluationDate,
        severity: 'error',
        batchId: null,
        field: 'input.evaluationDate',
        explanation: dRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      evalBusinessDate = dRes.value;
      dateSemantics = 'date_only';
    }
  }

  if (rawEvalTime !== null && rawEvalTime !== undefined) {
    if (!isPlainObjectSafe(rawEvalTime)) {
      findings.push({
        code: ExpiryRiskFindingCode.InvalidEvaluationDate,
        severity: 'error',
        batchId: null,
        field: 'input.evaluationTime',
        explanation: 'evaluationTime must be a plain object { instantIso, timezone }.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      const tzRes = resolveBusinessDateForTimezone(
        readOwnDataProp(rawEvalTime, 'instantIso').value,
        readOwnDataProp(rawEvalTime, 'timezone').value,
      );
      if (!tzRes.valid) {
        findings.push({
          code:
            tzRes.code === 'TIMEZONE_REQUIRED' || tzRes.code === 'INVALID_TIMEZONE'
              ? ExpiryRiskFindingCode.InvalidTimezone
              : ExpiryRiskFindingCode.InvalidEvaluationDate,
          severity: 'error',
          batchId: null,
          field: 'input.evaluationTime',
          explanation: tzRes.message,
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        resolvedFromTime = tzRes.value;
        evalTimezone = readOwnDataProp(rawEvalTime, 'timezone').value as string;
        if (evalBusinessDate !== null && evalBusinessDate !== resolvedFromTime) {
          findings.push({
            code: ExpiryRiskFindingCode.ConflictingEvaluationDate,
            severity: 'error',
            batchId: null,
            field: 'input.evaluationTime',
            explanation: `evaluationDate (${evalBusinessDate}) conflicts with evaluationTime resolved date (${resolvedFromTime} in ${evalTimezone}).`,
            blocksAssessment: true,
            sourceRefId: null,
          });
        } else if (evalBusinessDate === null) {
          evalBusinessDate = resolvedFromTime;
          dateSemantics = 'timestamp_resolved_to_timezone';
        }
      }
    }
  }

  if (evalBusinessDate === null && !findings.some((f) => f.code === ExpiryRiskFindingCode.InvalidEvaluationDate || f.code === ExpiryRiskFindingCode.InvalidTimezone)) {
    findings.push({
      code: ExpiryRiskFindingCode.MissingEvaluationDate,
      severity: 'error',
      batchId: null,
      field: 'input.evaluationDate',
      explanation: 'Explicit evaluationDate (YYYY-MM-DD) or evaluationTime ({ instantIso, timezone }) is required (system clock is never used).',
      blocksAssessment: true,
      sourceRefId: null,
    });
  }

  // Reference time for freshness/future checks (never Date.now())
  let refTime: NormalizedTimestamp | null = null;
  const rawRefTime = options.referenceTime ?? (isPlainObjectSafe(rawEvalTime) ? (readOwnDataProp(rawEvalTime, 'instantIso').value as string | null) : null);
  if (rawRefTime !== undefined && rawRefTime !== null) {
    const rt = parseStrictIsoTimestamp(rawRefTime, 'options.referenceTime');
    if (!rt.valid) {
      findings.push({
        code: ExpiryRiskFindingCode.InvalidEvaluationDate,
        severity: 'error',
        batchId: null,
        field: 'options.referenceTime',
        explanation: rt.explanation,
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      refTime = rt.value;
    }
  } else {
    findings.push({
      code: ExpiryRiskFindingCode.FreshnessUnverifiedNoReferenceTime,
      severity: 'warning',
      batchId: null,
      field: 'options.referenceTime',
      explanation: 'No explicit referenceTime supplied; evidence freshness/future-date checks unverified.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  }
  const allowedFutureSkewMs =
    typeof options.allowedFutureSkewMs === 'number' &&
    Number.isFinite(options.allowedFutureSkewMs) &&
    options.allowedFutureSkewMs >= 0
      ? options.allowedFutureSkewMs
      : 0;

  // 4. Policy Validation (ZERO invented near-expiry thresholds!)
  const rawPolicy = readOwnDataProp(raw, 'policy').value;
  let policyStatus: ExpiryRiskAssessment['policyStatus'] = 'UNCONFIGURED';
  let boundaryPolicy: ExpiryBoundaryPolicy = ExpiryBoundaryPolicy.OnOrAfter;
  let nearThresholdDays: number | null = null;
  let criticalThresholdDays: number | null = null;
  let maxEvidenceAgeMs: number | null = null;
  let appliedPolicyRef: ExpiryRiskAssessment['appliedPolicyRef'] = null;

  if (rawPolicy === null || rawPolicy === undefined) {
    findings.push({
      code: ExpiryRiskFindingCode.UnconfiguredThresholdPolicy,
      severity: 'info',
      batchId: null,
      field: 'input.policy',
      explanation: 'No expiry risk policy supplied; near-expiry thresholds are never invented (proposed safe boundary rule: on_or_after).',
      blocksAssessment: false,
      sourceRefId: null,
    });
  } else if (!isPlainObjectSafe(rawPolicy)) {
    policyStatus = 'INVALID';
    findings.push({
      code: ExpiryRiskFindingCode.InvalidPolicy,
      severity: 'error',
      batchId: null,
      field: 'input.policy',
      explanation: 'policy must be a plain object or null.',
      blocksAssessment: true,
      sourceRefId: null,
    });
  } else {
    const pIdRes = validateBatchIdentifierStrict(readOwnDataProp(rawPolicy, 'policyId').value, 'policy.policyId');
    const pVerRes = validateBatchIdentifierStrict(readOwnDataProp(rawPolicy, 'policyVersion').value, 'policy.policyVersion');
    const bpRaw = readOwnDataProp(rawPolicy, 'expiryBoundaryPolicy').value;
    const nearRaw = readOwnDataProp(rawPolicy, 'nearExpiryThresholdDays').value;
    const critRaw = readOwnDataProp(rawPolicy, 'criticalExpiryThresholdDays').value;
    const ageRaw = readOwnDataProp(rawPolicy, 'maxEvidenceAgeMs').value;

    if (!pIdRes.valid || !pVerRes.valid) {
      policyStatus = 'INVALID';
      findings.push({
        code: ExpiryRiskFindingCode.InvalidPolicy,
        severity: 'error',
        batchId: null,
        field: 'input.policy',
        explanation: 'Configured policy requires valid policyId and policyVersion.',
        blocksAssessment: true,
        sourceRefId: null,
      });
    }
    if (typeof bpRaw !== 'string' || !VALID_BOUNDARY_POLICIES.has(bpRaw)) {
      policyStatus = 'INVALID';
      findings.push({
        code: ExpiryRiskFindingCode.InvalidPolicy,
        severity: 'error',
        batchId: null,
        field: 'policy.expiryBoundaryPolicy',
        explanation: 'expiryBoundaryPolicy must be "on_or_after" or "after".',
        blocksAssessment: true,
        sourceRefId: null,
      });
    } else {
      boundaryPolicy = bpRaw as ExpiryBoundaryPolicy;
    }
    if (nearRaw !== null && nearRaw !== undefined) {
      if (typeof nearRaw !== 'number' || !Number.isInteger(nearRaw) || nearRaw < 0) {
        policyStatus = 'INVALID';
        findings.push({
          code: ExpiryRiskFindingCode.InvalidPolicy,
          severity: 'error',
          batchId: null,
          field: 'policy.nearExpiryThresholdDays',
          explanation: 'nearExpiryThresholdDays must be a non-negative integer or null.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        nearThresholdDays = nearRaw;
      }
    }
    if (critRaw !== null && critRaw !== undefined) {
      if (typeof critRaw !== 'number' || !Number.isInteger(critRaw) || critRaw < 0) {
        policyStatus = 'INVALID';
        findings.push({
          code: ExpiryRiskFindingCode.InvalidPolicy,
          severity: 'error',
          batchId: null,
          field: 'policy.criticalExpiryThresholdDays',
          explanation: 'criticalExpiryThresholdDays must be a non-negative integer or null.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else if (nearThresholdDays === null || critRaw > nearThresholdDays) {
        policyStatus = 'INVALID';
        findings.push({
          code: ExpiryRiskFindingCode.InvalidPolicy,
          severity: 'error',
          batchId: null,
          field: 'policy.criticalExpiryThresholdDays',
          explanation: 'criticalExpiryThresholdDays requires nearExpiryThresholdDays and must be <= nearExpiryThresholdDays.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        criticalThresholdDays = critRaw;
      }
    }
    if (ageRaw !== null && ageRaw !== undefined) {
      if (typeof ageRaw !== 'number' || !Number.isFinite(ageRaw) || ageRaw < 0) {
        policyStatus = 'INVALID';
        findings.push({
          code: ExpiryRiskFindingCode.InvalidPolicy,
          severity: 'error',
          batchId: null,
          field: 'policy.maxEvidenceAgeMs',
          explanation: 'maxEvidenceAgeMs must be a non-negative finite number or null.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        maxEvidenceAgeMs = ageRaw;
      }
    }
    if (policyStatus !== 'INVALID' && pIdRes.valid && pVerRes.valid) {
      policyStatus = nearThresholdDays !== null ? 'CONFIGURED' : 'PARTIAL_UNCONFIGURED';
      if (nearThresholdDays === null) {
        findings.push({
          code: ExpiryRiskFindingCode.UnconfiguredThresholdPolicy,
          severity: 'info',
          batchId: null,
          field: 'policy.nearExpiryThresholdDays',
          explanation: 'Policy configures boundary rule but leaves nearExpiryThresholdDays null (never invented).',
          blocksAssessment: false,
          sourceRefId: null,
        });
      }
      appliedPolicyRef = Object.freeze({
        policyId: pIdRes.value,
        policyVersion: pVerRes.value,
        expiryBoundaryPolicy: boundaryPolicy,
        nearExpiryThresholdDays: nearThresholdDays,
        criticalExpiryThresholdDays: criticalThresholdDays,
        maxEvidenceAgeMs,
      });
    }
  }

  // Stop early on hard top-level errors
  if (
    findings.some((f) => f.blocksAssessment) ||
    !assessmentId ||
    !trustedTenantId ||
    !productId ||
    !evalBusinessDate
  ) {
    return failEarly('INVALID', 'INVALID');
  }

  // 5. Collect normalized candidate entries from direct `batches` and/or P3.8.2 snapshots
  const candidates: BatchExpiryInputItem[] = [];
  const rawBatches = readOwnDataProp(raw, 'batches').value;
  if (rawBatches !== undefined && rawBatches !== null) {
    if (!Array.isArray(rawBatches)) {
      findings.push({
        code: ExpiryRiskFindingCode.MalformedInput,
        severity: 'critical',
        batchId: null,
        field: 'input.batches',
        explanation: 'batches must be an array.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (const item of rawBatches) {
      if (!isPlainObjectSafe(item)) {
        findings.push({
          code: ExpiryRiskFindingCode.MalformedInput,
          severity: 'error',
          batchId: null,
          field: 'input.batches[]',
          explanation: 'Each batch item must be a plain object.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      candidates.push(item as unknown as BatchExpiryInputItem);
    }
  }

  const rawSnapshots = readOwnDataProp(raw, 'inventoryEvidenceSnapshots').value;
  if (rawSnapshots !== undefined && rawSnapshots !== null) {
    if (!Array.isArray(rawSnapshots)) {
      findings.push({
        code: ExpiryRiskFindingCode.MalformedInput,
        severity: 'critical',
        batchId: null,
        field: 'input.inventoryEvidenceSnapshots',
        explanation: 'inventoryEvidenceSnapshots must be an array.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return failEarly();
    }
    for (let sIdx = 0; sIdx < rawSnapshots.length; sIdx++) {
      const wrap = rawSnapshots[sIdx];
      if (!isPlainObjectSafe(wrap) || !isPlainObjectSafe(wrap.snapshot) || !isPlainObjectSafe(wrap.quality)) {
        findings.push({
          code: ExpiryRiskFindingCode.MalformedInput,
          severity: 'error',
          batchId: null,
          field: `input.inventoryEvidenceSnapshots[${sIdx}]`,
          explanation: 'Each entry must contain plain P3.8.2 snapshot and quality objects.',
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const snap = wrap.snapshot as unknown as InventoryEvidenceSnapshot;
      const qual = wrap.quality as unknown as InventoryDataQuality;
      if (snap.schemaVersion !== INVENTORY_EVIDENCE_SCHEMA_VERSION || qual.schemaVersion !== INVENTORY_EVIDENCE_SCHEMA_VERSION) {
        findings.push({
          code: ExpiryRiskFindingCode.MalformedInput,
          severity: 'critical',
          batchId: null,
          field: `input.inventoryEvidenceSnapshots[${sIdx}].snapshot.schemaVersion`,
          explanation: `Expected P3.8.2 schemaVersion "${INVENTORY_EVIDENCE_SCHEMA_VERSION}".`,
          blocksAssessment: true,
          sourceRefId: null,
        });
        return failEarly();
      }
      const batchEntry = snap.entries.find((e) => e.category === SupportedEvidenceCategory.BatchExpiry);
      if (!batchEntry || batchEntry.availability !== EvidenceAvailabilityState.Present || !batchEntry.value) {
        continue;
      }
      const payload = batchEntry.value as {
        readonly batchId: BatchId;
        readonly lifecycleStatus: BatchLifecycleStatus;
        readonly expiryDate: string | null;
      };
      const src = batchEntry.source as EvidenceSourceProvenance | null;
      candidates.push({
        batchId: payload.batchId,
        tenantId: snap.tenantId,
        productId: snap.productId,
        warehouseId: snap.warehouseId,
        baseUnitId: baseUnitId,
        lifecycleStatus: payload.lifecycleStatus,
        expiryDate: payload.expiryDate,
        manufacturingDate: null,
        quantityEvidence: null,
        source: src
          ? {
              sourceRefId: src.sourceRefId,
              sourceSystem: src.sourceSystem,
              sourceRevision: src.sourceRevision,
              tenantId: src.tenantId,
              observedAt: src.observedAt.utc,
              condition: src.condition,
            }
          : null,
      });
    }
  }

  if (candidates.length === 0) {
    findings.push({
      code: ExpiryRiskFindingCode.EmptyBatchInput,
      severity: 'warning',
      batchId: null,
      field: 'input.batches',
      explanation: 'No batch expiry evidence items provided.',
      blocksAssessment: false,
      sourceRefId: null,
    });
  }
  if (candidates.length > MAX_BATCH_RISK_ITEMS) {
    findings.push({
      code: ExpiryRiskFindingCode.StructureLimitExceeded,
      severity: 'critical',
      batchId: null,
      field: 'input.batches',
      explanation: `Batch item count (${candidates.length}) exceeds limit ${MAX_BATCH_RISK_ITEMS}.`,
      blocksAssessment: true,
      sourceRefId: null,
    });
    return failEarly();
  }

  // 6. Evaluate each batch deterministically (reject duplicates, preserve P3.4 rules)
  const seenBatchIds = new Set<string>();
  const batchAssessments: BatchExpiryAssessment[] = [];

  let expiredQtySum = 0n;
  let nearQtySum = 0n;
  let totalQtySum = 0n;
  let expiredCount = 0;
  let criticalNearCount = 0;
  let expiringSoonCount = 0;
  let notYetCount = 0;
  let unknownExpiryCount = 0;
  let unconfThresholdCount = 0;
  let unreliableCount = 0;
  let verifiedQtyCount = 0;
  let missingQtyCount = 0;
  let hasUnquantifiedRisk = false;

  const parseProv = (
    rawProv: unknown,
    field: string,
    batchId: string,
  ): {
    readonly refId: string | null;
    readonly system: string | null;
    readonly observedAt: NormalizedTimestamp | null;
    readonly condition: EvidenceCondition | null;
    readonly valid: boolean;
    readonly unreliable: boolean;
    readonly stale: boolean;
  } => {
    if (rawProv === null || rawProv === undefined) {
      return { refId: null, system: null, observedAt: null, condition: null, valid: false, unreliable: false, stale: false };
    }
    if (!isPlainObjectSafe(rawProv)) {
      findings.push({
        code: ExpiryRiskFindingCode.MissingSourceProvenance,
        severity: 'error',
        batchId,
        field,
        explanation: 'Source provenance must be a plain object.',
        blocksAssessment: true,
        sourceRefId: null,
      });
      return { refId: null, system: null, observedAt: null, condition: null, valid: false, unreliable: true, stale: false };
    }
    const rRef = validateBatchIdentifierStrict(rawProv.sourceRefId, `${field}.sourceRefId`);
    const rSys = validateBatchIdentifierStrict(rawProv.sourceSystem, `${field}.sourceSystem`);
    const rTen = validateBatchIdentifierStrict(rawProv.tenantId, `${field}.tenantId`);
    const rObs = parseStrictIsoTimestamp(rawProv.observedAt, `${field}.observedAt`);
    const rCond = rawProv.condition;

    if (!rRef.valid || !rSys.valid || !rTen.valid || !rObs.valid || typeof rCond !== 'string' || !VALID_EVIDENCE_CONDITIONS.has(rCond)) {
      findings.push({
        code: ExpiryRiskFindingCode.MissingSourceProvenance,
        severity: 'error',
        batchId,
        field,
        explanation: 'Source provenance requires valid sourceRefId, sourceSystem, tenantId, ISO-8601 observedAt, and EvidenceCondition.',
        blocksAssessment: true,
        sourceRefId: rRef.valid ? rRef.value : null,
      });
      return { refId: rRef.valid ? rRef.value : null, system: rSys.valid ? rSys.value : null, observedAt: null, condition: null, valid: false, unreliable: true, stale: false };
    }

    if (rTen.value !== trustedTenantId) {
      findings.push({
        code: ExpiryRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        batchId,
        field: `${field}.tenantId`,
        explanation: `Source provenance tenant "${rTen.value}" mismatches trusted tenant "${trustedTenantId}".`,
        blocksAssessment: true,
        sourceRefId: rRef.value,
      });
      return { refId: rRef.value, system: rSys.value, observedAt: rObs.value, condition: rCond as EvidenceCondition, valid: false, unreliable: true, stale: false };
    }

    let stale = false;
    let unreliable = false;
    if (refTime) {
      if (rObs.value.epochMs > refTime.epochMs + allowedFutureSkewMs) {
        findings.push({
          code: ExpiryRiskFindingCode.FutureDatedEvidence,
          severity: 'error',
          batchId,
          field: `${field}.observedAt`,
          explanation: `observedAt (${rObs.value.utc}) is future-dated relative to referenceTime (${refTime.utc}).`,
          blocksAssessment: true,
          sourceRefId: rRef.value,
        });
      } else if (maxEvidenceAgeMs !== null && refTime.epochMs - rObs.value.epochMs > maxEvidenceAgeMs) {
        stale = true;
        findings.push({
          code: ExpiryRiskFindingCode.StaleBatchEvidence,
          severity: 'error',
          batchId,
          field: `${field}.observedAt`,
          explanation: `Evidence age (${refTime.epochMs - rObs.value.epochMs} ms) exceeds maxEvidenceAgeMs (${maxEvidenceAgeMs} ms).`,
          blocksAssessment: false,
          sourceRefId: rRef.value,
        });
      }
    }
    if (rCond === EvidenceCondition.Stale) {
      stale = true;
      findings.push({
        code: ExpiryRiskFindingCode.StaleBatchEvidence,
        severity: 'error',
        batchId,
        field: `${field}.condition`,
        explanation: `Source "${rRef.value}" is marked STALE.`,
        blocksAssessment: false,
        sourceRefId: rRef.value,
      });
    } else if (
      rCond === EvidenceCondition.Conflicting ||
      rCond === EvidenceCondition.Missing ||
      rCond === EvidenceCondition.Unknown
    ) {
      unreliable = true;
      findings.push({
        code: ExpiryRiskFindingCode.UnreliableSourceCondition,
        severity: 'error',
        batchId,
        field: `${field}.condition`,
        explanation: `Source "${rRef.value}" has unreliable condition "${rCond}".`,
        blocksAssessment: false,
        sourceRefId: rRef.value,
      });
    }

    return {
      refId: rRef.value,
      system: rSys.value,
      observedAt: rObs.value,
      condition: rCond as EvidenceCondition,
      valid: true,
      unreliable,
      stale,
    };
  };

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    const prefix = `input.batches[${i}]`;
    const bIdRes = validateBatchIdentifierStrict(item.batchId, `${prefix}.batchId`);
    if (!bIdRes.valid) {
      findings.push({
        code: ExpiryRiskFindingCode.InvalidIdentifier,
        severity: 'error',
        batchId: null,
        field: `${prefix}.batchId`,
        explanation: bIdRes.message,
        blocksAssessment: true,
        sourceRefId: null,
      });
      continue;
    }
    const batchId = bIdRes.value as BatchId;
    if (seenBatchIds.has(batchId)) {
      findings.push({
        code: ExpiryRiskFindingCode.DuplicateBatchEvidence,
        severity: 'error',
        batchId,
        field: `${prefix}.batchId`,
        explanation: `Duplicate batch evidence entry for batchId "${batchId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      continue;
    }
    seenBatchIds.add(batchId);

    // Scope checks
    if (item.tenantId !== trustedTenantId) {
      findings.push({
        code: ExpiryRiskFindingCode.CrossTenantEvidence,
        severity: 'critical',
        batchId,
        field: `${prefix}.tenantId`,
        explanation: `Batch tenantId "${String(item.tenantId)}" mismatches trusted tenant "${trustedTenantId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      continue;
    }
    if (item.productId !== productId) {
      findings.push({
        code: ExpiryRiskFindingCode.ProductMismatch,
        severity: 'error',
        batchId,
        field: `${prefix}.productId`,
        explanation: `Batch productId "${String(item.productId)}" mismatches input productId "${productId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      continue;
    }
    if (item.warehouseId !== warehouseId) {
      findings.push({
        code: ExpiryRiskFindingCode.WarehouseMismatch,
        severity: 'error',
        batchId,
        field: `${prefix}.warehouseId`,
        explanation: `Batch warehouseId "${String(item.warehouseId)}" mismatches input warehouseId "${String(warehouseId)}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      continue;
    }
    if (baseUnitId && item.baseUnitId && item.baseUnitId !== baseUnitId) {
      findings.push({
        code: ExpiryRiskFindingCode.UnitMismatch,
        severity: 'error',
        batchId,
        field: `${prefix}.baseUnitId`,
        explanation: `Batch baseUnitId "${String(item.baseUnitId)}" mismatches input baseUnitId "${baseUnitId}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      continue;
    }
    if (typeof item.lifecycleStatus !== 'string' || !VALID_LIFECYCLE_STATUSES.has(item.lifecycleStatus)) {
      findings.push({
        code: ExpiryRiskFindingCode.InvalidLifecycleStatus,
        severity: 'error',
        batchId,
        field: `${prefix}.lifecycleStatus`,
        explanation: `Invalid BatchLifecycleStatus "${String(item.lifecycleStatus)}".`,
        blocksAssessment: true,
        sourceRefId: null,
      });
      continue;
    }
    if (item.lifecycleStatus !== BatchLifecycleStatus.Active) {
      findings.push({
        code: ExpiryRiskFindingCode.BatchNotActiveLifecycle,
        severity: 'info',
        batchId,
        field: `${prefix}.lifecycleStatus`,
        explanation: `Batch lifecycleStatus is "${item.lifecycleStatus}" (non-active).`,
        blocksAssessment: false,
        sourceRefId: null,
      });
    }

    // Provenance for batch expiry record
    const expProv = parseProv(item.source, `${prefix}.source`, batchId);

    // Date validations (expiryDate: null is UNKNOWN_EXPIRY, NEVER non-expiring!)
    let validExpiryDate: string | null = null;
    let expiryInvalid = false;
    if (item.expiryDate !== null && item.expiryDate !== undefined) {
      const eRes = validateIsoDateOnly(item.expiryDate, `${prefix}.expiryDate`);
      if (!eRes.valid) {
        expiryInvalid = true;
        findings.push({
          code: ExpiryRiskFindingCode.InvalidExpiryDate,
          severity: 'error',
          batchId,
          field: `${prefix}.expiryDate`,
          explanation: eRes.message,
          blocksAssessment: true,
          sourceRefId: expProv.refId,
        });
      } else {
        validExpiryDate = eRes.value;
      }
    }

    let validMfgDate: string | null = null;
    if (item.manufacturingDate !== null && item.manufacturingDate !== undefined) {
      const mRes = validateIsoDateOnly(item.manufacturingDate, `${prefix}.manufacturingDate`);
      if (!mRes.valid) {
        findings.push({
          code: ExpiryRiskFindingCode.InvalidManufacturingDate,
          severity: 'error',
          batchId,
          field: `${prefix}.manufacturingDate`,
          explanation: mRes.message,
          blocksAssessment: true,
          sourceRefId: expProv.refId,
        });
      } else {
        validMfgDate = mRes.value;
      }
    }

    if (validMfgDate && validExpiryDate && compareIsoDateOnly(validMfgDate, validExpiryDate) > 0) {
      findings.push({
        code: ExpiryRiskFindingCode.InvalidDateRange,
        severity: 'error',
        batchId,
        field: `${prefix}.expiryDate`,
        explanation: `manufacturingDate (${validMfgDate}) cannot be after expiryDate (${validExpiryDate}).`,
        blocksAssessment: true,
        sourceRefId: expProv.refId,
      });
    }

    // Quantity provenance validation (NEVER invent zero!)
    let qtyStatus: BatchQuantityEvidenceStatus = 'MISSING_QUANTITY';
    let verifiedQty: NormalizedEvidenceQuantity | null = null;
    let qtyScaled: bigint | null = null;
    let qtyProv = { refId: null as string | null, system: null as string | null, observedAt: null as NormalizedTimestamp | null, unreliable: false, stale: false };

    if (item.quantityEvidence !== null && item.quantityEvidence !== undefined) {
      if (!isPlainObjectSafe(item.quantityEvidence)) {
        findings.push({
          code: ExpiryRiskFindingCode.InvalidBatchQuantity,
          severity: 'error',
          batchId,
          field: `${prefix}.quantityEvidence`,
          explanation: 'quantityEvidence must be a plain object.',
          blocksAssessment: true,
          sourceRefId: null,
        });
      } else {
        if (item.quantityEvidence.scale !== QUANTITY_SCALE) {
          findings.push({
            code: ExpiryRiskFindingCode.InvalidBatchQuantity,
            severity: 'error',
            batchId,
            field: `${prefix}.quantityEvidence.scale`,
            explanation: `scale must strictly equal ${QUANTITY_SCALE}.`,
            blocksAssessment: true,
            sourceRefId: null,
          });
        } else {
          const qp = parseInventoryScaledQuantity(item.quantityEvidence.scaledInteger, {
            allowNegative: false,
            fieldName: `${prefix}.quantityEvidence.scaledInteger`,
          });
          if (!qp.valid) {
            findings.push({
              code:
                qp.code === InventoryErrorCode.QuantityOverflow
                  ? ExpiryRiskFindingCode.ArithmeticOverflow
                  : ExpiryRiskFindingCode.InvalidBatchQuantity,
              severity: 'error',
              batchId,
              field: `${prefix}.quantityEvidence.scaledInteger`,
              explanation: qp.message,
              blocksAssessment: true,
              sourceRefId: null,
            });
          } else {
            const parsedQP = parseProv(item.quantityEvidence.source, `${prefix}.quantityEvidence.source`, batchId);
            qtyProv = {
              refId: parsedQP.refId,
              system: parsedQP.system,
              observedAt: parsedQP.observedAt,
              unreliable: parsedQP.unreliable,
              stale: parsedQP.stale,
            };
            if (parsedQP.valid && parsedQP.system && TRUSTED_BATCH_QUANTITY_SOURCES.has(parsedQP.system) && !parsedQP.unreliable) {
              qtyStatus = 'VERIFIED_BATCH_QUANTITY';
              qtyScaled = qp.value;
              verifiedQty = toNormalizedQty(qp.value);
              verifiedQtyCount++;
              totalQtySum += qp.value;
              if (totalQtySum > MAX_INVENTORY_SCALED_QUANTITY) {
                findings.push({
                  code: ExpiryRiskFindingCode.ArithmeticOverflow,
                  severity: 'critical',
                  batchId,
                  field: 'summary.totalVerifiedQuantity',
                  explanation: 'Summed verified batch quantities exceed MAX_INVENTORY_SCALED_QUANTITY.',
                  blocksAssessment: true,
                  sourceRefId: parsedQP.refId,
                });
                return failEarly();
              }
            } else {
              qtyStatus = 'UNVERIFIED_PROVENANCE';
              findings.push({
                code: ExpiryRiskFindingCode.UnverifiedBatchQuantity,
                severity: 'warning',
                batchId,
                field: `${prefix}.quantityEvidence.source.sourceSystem`,
                explanation: `Batch quantity source "${parsedQP.system ?? 'missing'}" is not an authorized batch projection source; excluded from verified totals.`,
                blocksAssessment: false,
                sourceRefId: parsedQP.refId,
              });
            }
          }
        }
      }
    } else {
      missingQtyCount++;
      findings.push({
        code: ExpiryRiskFindingCode.MissingBatchQuantity,
        severity: 'info',
        batchId,
        field: `${prefix}.quantityEvidence`,
        explanation: 'No batch-level quantity evidence provided; batch expiry assessed without quantity impact.',
        blocksAssessment: false,
        sourceRefId: expProv.refId,
      });
    }

    // Derive shelf life & classification reusing P3.4 `deriveExpiryClassification`
    let expiryStatus: BatchExpiryIntelligenceStatus;
    let p34Class: ExpiryClassification | null = null;
    let riskSeverity: ExpiryRiskSeverity;
    let daysUntilExpiry: number | null = null;
    let totalShelfLifeDays: number | null = null;
    let isExpired: boolean | null = null;
    let rationale: string;

    const batchUnreliable = expProv.unreliable || qtyProv.unreliable;
    const batchStale = expProv.stale || qtyProv.stale;

    if (expiryInvalid) {
      expiryStatus = 'INVALID_EXPIRY';
      riskSeverity = 'INDETERMINATE';
      rationale = 'Invalid expiryDate format or impossible calendar date.';
    } else if (batchUnreliable) {
      expiryStatus = 'UNRELIABLE_EVIDENCE';
      riskSeverity = 'INDETERMINATE';
      unreliableCount++;
      rationale = 'Source provenance condition is unreliable (conflicting, missing, or unknown).';
    } else if (validExpiryDate === null) {
      // Missing expiry is NEVER interpreted as non-expiring!
      expiryStatus = 'UNKNOWN_EXPIRY';
      riskSeverity = 'INDETERMINATE';
      unknownExpiryCount++;
      rationale = 'Missing expiry date; NEVER interpreted as non-expiring.';
      findings.push({
        code: ExpiryRiskFindingCode.MissingExpiryDate,
        severity: 'warning',
        batchId,
        field: `${prefix}.expiryDate`,
        explanation: `Batch "${batchId}" is missing expiryDate (never treated as non-expiring).`,
        blocksAssessment: false,
        sourceRefId: expProv.refId,
      });
    } else {
      if (validMfgDate) {
        totalShelfLifeDays = diffIsoDateDays(validMfgDate, validExpiryDate);
      }
      // Always compute factual daysUntilExpiry & isExpired via P3.4 helper
      const factualCheck = deriveExpiryClassification({
        expiryDate: validExpiryDate,
        businessDate: evalBusinessDate,
        boundaryPolicy,
        nearExpiryThresholdDays: nearThresholdDays,
      });
      if (factualCheck.valid) {
        daysUntilExpiry = factualCheck.value.daysUntilExpiry;
        isExpired = factualCheck.value.isExpired;
        p34Class = factualCheck.value.classification;
      } else {
        // `POLICY_NOT_CONFIGURED` occurs only when unexpired and nearExpiryThresholdDays is null
        daysUntilExpiry = diffIsoDateDays(evalBusinessDate, validExpiryDate);
        isExpired = boundaryPolicy === ExpiryBoundaryPolicy.OnOrAfter ? daysUntilExpiry <= 0 : daysUntilExpiry < 0;
        p34Class = null;
      }

      if (isExpired) {
        expiryStatus = 'EXPIRED';
        riskSeverity = 'CRITICAL';
        expiredCount++;
        if (qtyScaled !== null) expiredQtySum += qtyScaled;
        else hasUnquantifiedRisk = true;
        rationale = `Batch expired under "${boundaryPolicy}" boundary policy (daysUntilExpiry = ${daysUntilExpiry}).`;
        findings.push({
          code: ExpiryRiskFindingCode.BatchExpired,
          severity: 'critical',
          batchId,
          field: `${prefix}.expiryDate`,
          explanation: rationale,
          blocksAssessment: false,
          sourceRefId: expProv.refId,
        });
      } else if (nearThresholdDays === null) {
        expiryStatus = 'UNCONFIGURED_THRESHOLD';
        riskSeverity = 'UNCONFIGURED_POLICY';
        unconfThresholdCount++;
        rationale = `Unexpired (${daysUntilExpiry} day(s) remaining), but nearExpiryThresholdDays is unconfigured.`;
      } else if (criticalThresholdDays !== null && daysUntilExpiry! <= criticalThresholdDays) {
        expiryStatus = 'CRITICAL_NEAR_EXPIRY';
        riskSeverity = 'HIGH';
        criticalNearCount++;
        if (qtyScaled !== null) nearQtySum += qtyScaled;
        else hasUnquantifiedRisk = true;
        rationale = `${daysUntilExpiry} day(s) remaining <= criticalExpiryThresholdDays (${criticalThresholdDays}).`;
        findings.push({
          code: ExpiryRiskFindingCode.BatchCriticalNearExpiry,
          severity: 'error',
          batchId,
          field: `${prefix}.expiryDate`,
          explanation: rationale,
          blocksAssessment: false,
          sourceRefId: expProv.refId,
        });
      } else if (daysUntilExpiry! <= nearThresholdDays) {
        expiryStatus = 'EXPIRING_SOON';
        riskSeverity = 'MEDIUM';
        expiringSoonCount++;
        if (qtyScaled !== null) nearQtySum += qtyScaled;
        else hasUnquantifiedRisk = true;
        rationale = `${daysUntilExpiry} day(s) remaining <= nearExpiryThresholdDays (${nearThresholdDays}).`;
        findings.push({
          code: ExpiryRiskFindingCode.BatchExpiringSoon,
          severity: 'warning',
          batchId,
          field: `${prefix}.expiryDate`,
          explanation: rationale,
          blocksAssessment: false,
          sourceRefId: expProv.refId,
        });
      } else {
        expiryStatus = 'NOT_YET_AT_RISK';
        riskSeverity = 'LOW';
        notYetCount++;
        rationale = `${daysUntilExpiry} day(s) remaining exceeds nearExpiryThresholdDays (${nearThresholdDays}).`;
      }
    }

    const bDqStatus: ExpiryDataQualityStatus = expiryInvalid
      ? 'INVALID'
      : batchUnreliable
        ? 'UNRELIABLE_EVIDENCE'
        : batchStale
          ? 'STALE'
          : validExpiryDate === null || qtyStatus !== 'VERIFIED_BATCH_QUANTITY'
            ? 'INSUFFICIENT_DATA'
            : !refTime || !expProv.valid
              ? 'QUALIFIED'
              : 'VALID';

    const bConfidence: ExpiryEvidenceConfidence =
      bDqStatus === 'INVALID'
        ? 'INVALID'
        : bDqStatus === 'UNRELIABLE_EVIDENCE' || bDqStatus === 'STALE' || validExpiryDate === null
          ? 'LOW'
          : !refTime || !expProv.valid
            ? 'UNVERIFIED'
            : qtyStatus !== 'VERIFIED_BATCH_QUANTITY'
              ? 'MODERATE'
              : 'HIGH';

    batchAssessments.push({
      batchId,
      tenantId: item.tenantId,
      productId: item.productId,
      warehouseId: item.warehouseId,
      baseUnitId: item.baseUnitId ?? baseUnitId,
      lifecycleStatus: item.lifecycleStatus,
      expiryStatus,
      p34ExpiryClassification: p34Class,
      riskSeverity,
      dataQualityStatus: bDqStatus,
      evidenceConfidence: bConfidence,
      shelfLife: {
        expiryDate: validExpiryDate,
        manufacturingDate: validMfgDate,
        evaluationBusinessDate: evalBusinessDate,
        dateSemantics,
        evaluationTimezone: evalTimezone,
        daysUntilExpiry,
        totalShelfLifeDays,
        isExpired,
        isMissingExpiry: validExpiryDate === null,
        isAssumedNonExpiring: false,
        boundaryPolicy,
      },
      quantityStatus: qtyStatus,
      verifiedQuantity: verifiedQty,
      sourceProvenance: {
        expirySourceRefId: expProv.refId,
        expirySourceSystem: expProv.system,
        expiryObservedAtUtc: expProv.observedAt?.utc ?? null,
        quantitySourceRefId: qtyProv.refId,
        quantitySourceSystem: qtyProv.system,
        quantityObservedAtUtc: qtyProv.observedAt?.utc ?? null,
      },
      rationale,
    });
  }

  // Stop early on any blocking errors (invalid dates, duplicates, scope mismatches, etc.)
  if (findings.some((f) => f.blocksAssessment)) {
    return failEarly('INVALID', 'INVALID');
  }

  // Deterministic ordering: expiryDate asc (nulls last), daysUntilExpiry asc, batchId asc
  const sortedBatches = [...batchAssessments].sort((a, b) => {
    const ae = a.shelfLife.expiryDate;
    const be = b.shelfLife.expiryDate;
    if (ae !== be) {
      if (ae === null) return 1;
      if (be === null) return -1;
      return compareIsoDateOnly(ae, be);
    }
    return a.batchId < b.batchId ? -1 : a.batchId > b.batchId ? 1 : 0;
  });

  // Overall risk & separate data quality/confidence
  let overallRiskSeverity: ExpiryRiskSeverity = sortedBatches.length === 0 ? 'INDETERMINATE' : 'LOW';
  for (const b of sortedBatches) {
    if (RISK_RANK[b.riskSeverity] < RISK_RANK[overallRiskSeverity]) {
      overallRiskSeverity = b.riskSeverity;
    }
  }

  const dqRank: Readonly<Record<ExpiryDataQualityStatus, number>> = {
    INVALID: 0,
    UNRELIABLE_EVIDENCE: 1,
    STALE: 2,
    INSUFFICIENT_DATA: 3,
    QUALIFIED: 4,
    VALID: 5,
  };
  let overallDq: ExpiryDataQualityStatus = sortedBatches.length === 0 ? 'INSUFFICIENT_DATA' : 'VALID';
  for (const b of sortedBatches) {
    if (dqRank[b.dataQualityStatus] < dqRank[overallDq]) {
      overallDq = b.dataQualityStatus;
    }
  }
  if (!refTime && dqRank.QUALIFIED < dqRank[overallDq]) {
    overallDq = 'QUALIFIED';
  }

  const confRank: Readonly<Record<ExpiryEvidenceConfidence, number>> = {
    INVALID: 0,
    LOW: 1,
    UNVERIFIED: 2,
    MODERATE: 3,
    HIGH: 4,
  };
  let overallConf: ExpiryEvidenceConfidence = sortedBatches.length === 0 ? 'UNVERIFIED' : 'HIGH';
  for (const b of sortedBatches) {
    if (confRank[b.evidenceConfidence] < confRank[overallConf]) {
      overallConf = b.evidenceConfidence;
    }
  }
  if (!refTime && confRank.UNVERIFIED < confRank[overallConf]) {
    overallConf = 'UNVERIFIED';
  }

  const limitations: string[] = [
    'Read-only advisory expiry & batch-risk assessment; P3.4 batch identity and FEFO remain strictly authoritative.',
    'Missing expiry date is NEVER interpreted as non-expiring.',
    'No financial loss, wastage value, disposal, write-off, or transfer actions are computed or authorized.',
    `Evaluation used explicit "${dateSemantics}" semantics (business date ${evalBusinessDate}; system clock never read).`,
  ];
  if (nearThresholdDays === null) {
    limitations.push('nearExpiryThresholdDays is unconfigured; no magic default thresholds were invented.');
  }
  if (missingQtyCount > 0) {
    limitations.push(`${missingQtyCount} batch(es) lacked verified batch-level quantity evidence (never imputed as zero).`);
  }
  if (!refTime) {
    limitations.push('Evidence freshness/future-date checks were unverified because no explicit referenceTime was supplied.');
  }

  const { findings: sortedFindings, truncatedCount } = sortAndCapFindings(findings);
  const severityCounts = buildSeverityCounts(findings);

  const assessment: ExpiryRiskAssessment = deepFreeze({
    schemaVersion: EXPIRY_BATCH_RISK_SCHEMA_VERSION,
    algorithmVersion: EXPIRY_BATCH_RISK_ALGORITHM_VERSION,
    assessmentId,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    productId,
    warehouseId,
    baseUnitId,
    evaluationBusinessDate: evalBusinessDate,
    dateSemantics,
    evaluationTimezone: evalTimezone,
    policyStatus,
    appliedPolicyRef,
    overallRiskSeverity,
    overallDataQualityStatus: overallDq,
    overallEvidenceConfidence: overallConf,
    batchAssessments: sortedBatches,
    summary: {
      totalBatchCount: sortedBatches.length,
      expiredBatchCount: expiredCount,
      criticalNearExpiryBatchCount: criticalNearCount,
      expiringSoonBatchCount: expiringSoonCount,
      notYetAtRiskBatchCount: notYetCount,
      unknownExpiryBatchCount: unknownExpiryCount,
      unconfiguredThresholdBatchCount: unconfThresholdCount,
      unreliableBatchCount: unreliableCount,
      verifiedQuantityBatchCount: verifiedQtyCount,
      missingQuantityBatchCount: missingQtyCount,
      expiredVerifiedQuantity: verifiedQtyCount > 0 ? toNormalizedQty(expiredQtySum) : null,
      nearExpiryVerifiedQuantity: verifiedQtyCount > 0 ? toNormalizedQty(nearQtySum) : null,
      totalVerifiedQuantity: verifiedQtyCount > 0 ? toNormalizedQty(totalQtySum) : null,
      hasUnquantifiedRiskBatches: hasUnquantifiedRisk,
    },
    severityCounts,
    findings: sortedFindings,
    truncatedFindingCount: truncatedCount,
    limitations,
    nonClaims: EXPIRY_RISK_NON_CLAIMS,
  });

  return deepFreeze({
    ok: true,
    assessment,
    overallDataQualityStatus: overallDq,
    overallEvidenceConfidence: overallConf,
    findings: sortedFindings,
    truncatedFindingCount: truncatedCount,
  });
}

/** Produce a strictly JSON-safe object (zero raw BigInt values). */
export function serializeExpiryRiskAssessmentForJson(
  assessment: ExpiryRiskAssessment,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(assessment)) as Record<string, unknown>;
}
