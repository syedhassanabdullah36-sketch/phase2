/**
 * DISTROVA — P3.10.6 Pure, Deterministic, Non-Persistent Valuation & Cost Evidence Consistency.
 *
 * Verifies consistency between inventory/custody evidence and P3.9 valuation/cost evidence
 * without recalculating valuation, COGS, or cost layers and without modifying any upstream
 * authority (P3.3–P3.9 or P3.10.2–P3.10.5).
 *
 * STRICT DISTINCTIONS:
 * - Physical FEFO != Financial FIFO (never conflated).
 * - Missing cost evidence != Explicit zero cost (`EXPLICIT_ZERO`).
 * - Unvalued inventory != Zero-valued inventory.
 * - Partial valuation coverage != Complete coverage.
 * - Quantity consistency != Financial correctness.
 * - Zero floating-point math, zero `Date.now()`, zero `new Date()`, zero `Math.random()`,
 *   zero `.localeCompare()`, zero `process.env`, zero DB/API/network/filesystem access.
 */

import { AiAuthorityLevel, PAISA_PER_UNIT, QUANTITY_SCALE } from './constants.ts';
import { validateBatchIdentifierStrict, type BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
} from './costEvidenceContracts.ts';
import {
  COSTING_POLICY_SCHEMA_VERSION,
  CostingMethodId,
} from './costingPolicyArchitecture.ts';
import { COST_LAYER_HISTORY_SCHEMA_VERSION } from './costLayerHistory.ts';
import { BATCH_COST_TRACEABILITY_SCHEMA_VERSION } from './batchCostTraceability.ts';
import { TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION } from './transferVanCostContinuity.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  PRESERVED_OPEN_BLOCKERS,
  UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
  IntegrationSourceDomain,
  type CrossDomainIntegrationNonClaims,
} from './crossDomainIntegrationContracts.ts';
import {
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  HISTORICAL_OBSERVATIONS,
  type HistoricalObservationRecord,
} from './domainDependencyGraph.ts';
import {
  CLASSIFICATION_PRECEDENCE,
  INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  type ReconciliationEnvelopeClassification,
} from './inventoryReconciliationEnvelope.ts';
import { WRCC_CONTRACT_VERSION } from './warehouseReservationCustodyConsistency.ts';
import { MAX_INVENTORY_SCALED_QUANTITY, parseInventoryScaledQuantity } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
  type FreshnessStatus,
} from './inventoryEvidenceContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import { validateWarehouseId, type WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// 1. Version, Bounds & Non-Claims
// ---------------------------------------------------------------------------

export const VCEC_CONTRACT_VERSION = 'p3.10.6.v1' as const;
export const MAX_VCEC_FINDINGS = 200 as const;
export const MAX_VCEC_COLLECTION_SIZE = 200 as const;
export const MAX_VCEC_NESTING_DEPTH = 10 as const;
export const MAX_VCEC_TOTAL_NODES = 5_000 as const;

export const SUPPORTED_VCEC_SOURCE_VERSIONS = Object.freeze({
  inventory: Object.freeze(['p3.7.12.v1', 'p3.8.2.v1']),
  costEvidence: Object.freeze([COST_EVIDENCE_SCHEMA_VERSION]),
  costingPolicy: Object.freeze([COSTING_POLICY_SCHEMA_VERSION]),
  costLayer: Object.freeze([COST_LAYER_HISTORY_SCHEMA_VERSION]),
  batchTraceability: Object.freeze([BATCH_COST_TRACEABILITY_SCHEMA_VERSION]),
  transferContinuity: Object.freeze([TRANSFER_VAN_COST_CONTINUITY_SCHEMA_VERSION]),
  valuation: Object.freeze(['p3.9.8.v1', 'p3.9.10.v1']),
});

export const SUPPORTED_COSTING_METHODS: ReadonlySet<string> = new Set([
  CostingMethodId.FifoFinancial,
  CostingMethodId.MovingWeightedAverage,
  CostingMethodId.SpecificIdentificationBatch,
]);

export interface VcecNonClaims extends CrossDomainIntegrationNonClaims {
  readonly baseIntegrationContractVersion: typeof CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION;
  readonly baseDependencyGraphVersion: typeof DOMAIN_DEPENDENCY_GRAPH_VERSION;
  readonly baseReconciliationEnvelopeVersion: typeof INVENTORY_RECONCILIATION_ENVELOPE_VERSION;
  readonly baseWrccContractVersion: typeof WRCC_CONTRACT_VERSION;
  readonly recalculatesValuationOrCogs: false;
  readonly replacesP39CostAuthorities: false;
  readonly treatsMissingCostAsZeroCost: false;
  readonly equatesPhysicalFefoWithFinancialFifo: false;
  readonly infersCostingTaxDiscountOrRoundingPolicy: false;
  readonly claimsFinancialCorrectnessFromQuantityConsistency: false;
  readonly performsAutomaticRepairOrPosting: false;
}

export const VCEC_NON_CLAIMS: VcecNonClaims = Object.freeze({
  ...CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  baseIntegrationContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  baseDependencyGraphVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
  baseReconciliationEnvelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  baseWrccContractVersion: WRCC_CONTRACT_VERSION,
  recalculatesValuationOrCogs: false,
  replacesP39CostAuthorities: false,
  treatsMissingCostAsZeroCost: false,
  equatesPhysicalFefoWithFinancialFifo: false,
  infersCostingTaxDiscountOrRoundingPolicy: false,
  claimsFinancialCorrectnessFromQuantityConsistency: false,
  performsAutomaticRepairOrPosting: false,
});

// ---------------------------------------------------------------------------
// 2. Finding Codes & Input/Output Contracts
// ---------------------------------------------------------------------------

export enum VcecFindingCode {
  MalformedInput = 'VCEC_MALFORMED_INPUT',
  UnsafeObjectStructure = 'VCEC_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'VCEC_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'VCEC_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'VCEC_COLLECTION_LIMIT_EXCEEDED',
  UnsupportedContractVersion = 'VCEC_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'VCEC_INVALID_IDENTIFIER',
  MissingTenantContext = 'VCEC_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'VCEC_UNTRUSTED_TENANT_CONTEXT',
  TenantMismatch = 'VCEC_TENANT_MISMATCH',
  WarehouseAccessUnavailable = 'VCEC_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'VCEC_WAREHOUSE_ACCESS_DENIED',
  WarehouseMismatch = 'VCEC_WAREHOUSE_MISMATCH',
  ProductMismatch = 'VCEC_PRODUCT_MISMATCH',
  BatchMismatch = 'VCEC_BATCH_MISMATCH',
  UnitMismatch = 'VCEC_UNIT_MISMATCH',
  IncompatibleQuantityRepresentation = 'VCEC_INCOMPATIBLE_QUANTITY_REPRESENTATION',
  IncompatibleMonetaryRepresentation = 'VCEC_INCOMPATIBLE_MONETARY_REPRESENTATION',
  MonetaryOverflow = 'VCEC_MONETARY_OVERFLOW',
  UnsupportedCurrency = 'VCEC_UNSUPPORTED_CURRENCY',
  QuantityCoverageMismatch = 'VCEC_QUANTITY_COVERAGE_MISMATCH',
  PartialValuationCoverage = 'VCEC_PARTIAL_VALUATION_COVERAGE',
  ExplicitUnvaluedInventory = 'VCEC_EXPLICIT_UNVALUED_INVENTORY',
  MissingCostEvidence = 'VCEC_MISSING_COST_EVIDENCE',
  ZeroCostSubstitutionViolation = 'VCEC_ZERO_COST_SUBSTITUTION_VIOLATION',
  DuplicateCostLayer = 'VCEC_DUPLICATE_COST_LAYER',
  ConflictingCostLayer = 'VCEC_CONFLICTING_COST_LAYER',
  CostProvenanceMismatch = 'VCEC_COST_PROVENANCE_MISMATCH',
  BatchTraceabilityViolation = 'VCEC_BATCH_TRACEABILITY_VIOLATION',
  TransferCostDiscontinuity = 'VCEC_TRANSFER_COST_DISCONTINUITY',
  FifoFefoSemanticConfusion = 'VCEC_FIFO_FEFO_SEMANTIC_CONFUSION',
  UnsupportedCostingMethod = 'VCEC_UNSUPPORTED_COSTING_METHOD',
  CostingMethodMismatch = 'VCEC_COSTING_METHOD_MISMATCH',
  UnsupportedSourceVersion = 'VCEC_UNSUPPORTED_SOURCE_VERSION',
  MissingInventoryEvidence = 'VCEC_MISSING_INVENTORY_EVIDENCE',
  MissingValuationEvidence = 'VCEC_MISSING_VALUATION_EVIDENCE',
  IncompleteSnapshotMetadata = 'VCEC_INCOMPLETE_SNAPSHOT_METADATA',
  StaleSnapshotEvidence = 'VCEC_STALE_SNAPSHOT_EVIDENCE',
  FutureDatedEvidence = 'VCEC_FUTURE_DATED_EVIDENCE',
  InvalidTimestamp = 'VCEC_INVALID_TIMESTAMP',
  UnverifiedReferenceTime = 'VCEC_UNVERIFIED_REFERENCE_TIME',
  UnverifiedSourceEvidence = 'VCEC_UNVERIFIED_SOURCE_EVIDENCE',
  UnsupportedComparison = 'VCEC_UNSUPPORTED_COMPARISON',
}

export type VcecSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface VcecFinding {
  readonly findingId: string;
  readonly code: VcecFindingCode;
  readonly severity: VcecSeverity;
  readonly classificationImpact: ReconciliationEnvelopeClassification;
  readonly rule: string;
  readonly domain: IntegrationSourceDomain | null;
  readonly sourceRefId: string | null;
  readonly field: string;
  readonly reason: string;
  readonly missingEvidence: readonly string[];
}

export interface RawVcecProvenance {
  readonly sourceRefId: string;
  readonly schemaVersion: string;
  readonly snapshotId?: string | null;
  readonly observedAt?: string | null;
  readonly isComplete?: boolean | null;
  readonly verified: boolean;
}

export interface RawInventoryQuantityEvidenceRef {
  readonly provenance: RawVcecProvenance;
  readonly tenantId: string;
  readonly warehouseId?: string | null;
  readonly productId: string;
  readonly batchId?: string | null;
  readonly unitId?: string | null;
  readonly quantityScale?: number | null;
  readonly physicalQtyScaled: string;
  readonly usesPhysicalFefo?: boolean;
}

export interface RawCostLayerEvidenceRef {
  readonly layerId: string;
  readonly provenanceRefId: string;
  readonly schemaVersion: string;
  readonly tenantId: string;
  readonly warehouseId?: string | null;
  readonly productId: string;
  readonly batchId?: string | null;
  readonly costingMethod: string;
  readonly costEvidenceState: 'PRESENT' | 'EXPLICIT_ZERO' | 'UNVALUED' | 'MISSING';
  readonly quantityScaled: string;
  readonly amountPaisa?: string | null;
  readonly currency?: string | null;
}

export interface RawTransferCostContinuityRef {
  readonly continuityRefId: string;
  readonly schemaVersion: string;
  readonly tenantId: string;
  readonly sourceWarehouseId: string;
  readonly destinationWarehouseId: string;
  readonly vehicleRefId?: string | null;
  readonly costingMethod: string;
  readonly outgoingValuePaisa?: string | null;
  readonly incomingValuePaisa?: string | null;
  readonly currency?: string | null;
  readonly hasUnexplainedDelta?: boolean;
}

export interface RawValuationEvidenceSummaryRef {
  readonly provenance: RawVcecProvenance;
  readonly tenantId: string;
  readonly warehouseId?: string | null;
  readonly productId: string;
  readonly batchId?: string | null;
  readonly unitId?: string | null;
  readonly currency?: string | null;
  readonly quantityScale?: number | null;
  readonly monetaryScale?: number | null;
  readonly costingMethod: string;
  readonly treatedAsPhysicalFefo?: boolean;
  readonly coverageStatus: 'FULL' | 'PARTIAL' | 'UNVALUED' | 'UNAVAILABLE';
  readonly costEvidenceState: 'PRESENT' | 'EXPLICIT_ZERO' | 'UNVALUED' | 'MISSING';
  readonly valuedQtyScaled: string;
  readonly unvaluedQtyScaled: string;
  readonly physicalQtyScaled: string;
  readonly totalValuedPaisa?: string | null;
  readonly zeroCostAssignedToUnvaluedStock: boolean;
  readonly batchAttributionBasis?:
    | 'BATCH_SPECIFIC_COST_POOL'
    | 'METHOD_POOLED_NOT_BATCH_SPECIFIC'
    | 'UNMATCHED_PHYSICAL_UNVALUED'
    | null;
  readonly expectedLayerProvenanceRefIds?: readonly string[] | null;
}

export interface RawVcecAssessmentInput {
  readonly contractVersion: string;
  readonly assessmentId: string;
  readonly tenantId: string;
  readonly warehouseId?: string | null;
  readonly productId?: string | null;
  readonly batchId?: string | null;
  readonly inventoryEvidence?: RawInventoryQuantityEvidenceRef | null;
  readonly valuationEvidence?: RawValuationEvidenceSummaryRef | null;
  readonly costLayers?: readonly RawCostLayerEvidenceRef[] | null;
  readonly transferContinuity?: RawTransferCostContinuityRef | null;
}

export interface VcecAssessmentOptions {
  readonly tenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly referenceTime?: string | null;
  readonly maxAgeMs?: number | null;
  readonly requireExplicitWarehouseScope?: boolean;
}

export interface VcecDimensionSummary {
  readonly identityScope: ReconciliationEnvelopeClassification;
  readonly quantityConsistency: ReconciliationEnvelopeClassification;
  readonly valuationCoverage: ReconciliationEnvelopeClassification;
  readonly financialEvidenceStatus: ReconciliationEnvelopeClassification;
  readonly costLayersAndProvenance: ReconciliationEnvelopeClassification;
  readonly batchCostTraceability: ReconciliationEnvelopeClassification;
  readonly transferCostContinuity: ReconciliationEnvelopeClassification;
  readonly costingMethodCompatibility: ReconciliationEnvelopeClassification;
  readonly snapshotFreshness: ReconciliationEnvelopeClassification;
}

export interface VcecAssessmentResult {
  readonly ok: boolean;
  readonly classification: ReconciliationEnvelopeClassification;
  readonly contractVersion: typeof VCEC_CONTRACT_VERSION;
  readonly assessmentId: string | null;
  readonly tenantId: TenantId | null;
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId | null;
  readonly batchId: BatchId | null;
  readonly unitId: UnitId | null;
  readonly dimensionSummary: VcecDimensionSummary;
  readonly findings: readonly VcecFinding[];
  readonly truncatedFindingCount: number;
  readonly missingEvidence: readonly string[];
  readonly unsupportedComparisons: readonly string[];
  readonly provenanceFreshness: Readonly<Record<string, FreshnessStatus>>;
  readonly observations: readonly HistoricalObservationRecord[];
  readonly openBlockers: readonly string[];
  readonly nonClaims: VcecNonClaims;
}

// ---------------------------------------------------------------------------
// 3. Internal Pure Helpers (Zero Date.now, Math.random, localeCompare)
// ---------------------------------------------------------------------------

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const NON_NEG_INT_RE = /^\d+$/;

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const seen = new WeakSet<object>();
  const walk = (target: object): void => {
    if (seen.has(target)) return;
    seen.add(target);
    if (!Object.isFrozen(target)) Object.freeze(target);
    const keys = Object.keys(target);
    for (let i = 0; i < keys.length; i += 1) {
      const child = (target as Record<string, unknown>)[keys[i]];
      if (child !== null && typeof child === 'object') walk(child);
    }
  };
  walk(value as unknown as object);
  return value;
}

function validateSafeId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) return null;
  if (!SAFE_ID_RE.test(raw)) return null;
  return raw;
}

function parseExactQty(raw: unknown): { ok: true; value: bigint } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || !NON_NEG_INT_RE.test(raw)) {
    return { ok: false, reason: 'Quantity must be a non-negative integer string (scale=1000, no floats).' };
  }
  const parsed = parseInventoryScaledQuantity(raw);
  if (!parsed.valid || parsed.value < 0n || parsed.value > MAX_INVENTORY_SCALED_QUANTITY) {
    return { ok: false, reason: `Quantity "${raw}" failed exact inventory scale/bounds validation.` };
  }
  return { ok: true, value: parsed.value };
}

function parseExactPaisa(
  raw: unknown,
): { ok: true; value: bigint } | { ok: false; overflow: boolean; reason: string } {
  if (typeof raw !== 'string' || !NON_NEG_INT_RE.test(raw)) {
    return {
      ok: false,
      overflow: false,
      reason: 'Monetary amount must be a non-negative exact paisa integer string (no floats/bigint).',
    };
  }
  const val = BigInt(raw);
  if (val > MAX_COST_PAISA) {
    return {
      ok: false,
      overflow: true,
      reason: `Monetary amount exceeds MAX_COST_PAISA (${MAX_COST_PAISA.toString()}).`,
    };
  }
  return { ok: true, value: val };
}

function maxClassification(
  a: ReconciliationEnvelopeClassification,
  b: ReconciliationEnvelopeClassification,
): ReconciliationEnvelopeClassification {
  return CLASSIFICATION_PRECEDENCE.indexOf(a) <= CLASSIFICATION_PRECEDENCE.indexOf(b) ? a : b;
}

interface FindingCollector {
  readonly list: VcecFinding[];
  readonly missing: Set<string>;
  truncated: number;
  add: (
    code: VcecFindingCode,
    severity: VcecSeverity,
    classificationImpact: ReconciliationEnvelopeClassification,
    rule: string,
    domain: IntegrationSourceDomain | null,
    sourceRefId: string | null,
    field: string,
    reason: string,
    missingEvidence?: readonly string[],
  ) => void;
}

function createFindingCollector(): FindingCollector {
  const list: VcecFinding[] = [];
  const missing = new Set<string>();
  const collector: FindingCollector = {
    list,
    missing,
    truncated: 0,
    add(
      code,
      severity,
      classificationImpact,
      rule,
      domain,
      sourceRefId,
      field,
      reason,
      missingEvidence = [],
    ) {
      for (let i = 0; i < missingEvidence.length; i += 1) missing.add(missingEvidence[i]);
      if (list.length >= MAX_VCEC_FINDINGS) {
        collector.truncated += 1;
        return;
      }
      list.push(
        Object.freeze({
          findingId: `vcec-f-${String(list.length + 1).padStart(4, '0')}`,
          code,
          severity,
          classificationImpact,
          rule,
          domain,
          sourceRefId,
          field,
          reason,
          missingEvidence: Object.freeze([...missingEvidence]),
        }),
      );
    },
  };
  return collector;
}

function inspectObjectSafety(root: unknown, collector: FindingCollector): boolean {
  let ok = true;
  let totalNodes = 0;
  const activeStack = new WeakSet<object>();

  const visit = (value: unknown, path: string, depth: number): void => {
    totalNodes += 1;
    if (totalNodes > MAX_VCEC_TOTAL_NODES) {
      collector.add(
        VcecFindingCode.StructureLimitExceeded,
        'critical',
        'INCONSISTENT',
        'SAFETY_BOUNDS',
        null,
        null,
        path,
        `Input exceeds MAX_VCEC_TOTAL_NODES (${MAX_VCEC_TOTAL_NODES}).`,
      );
      ok = false;
      return;
    }
    if (depth > MAX_VCEC_NESTING_DEPTH) {
      collector.add(
        VcecFindingCode.StructureLimitExceeded,
        'critical',
        'INCONSISTENT',
        'SAFETY_BOUNDS',
        null,
        null,
        path,
        `Input exceeds MAX_VCEC_NESTING_DEPTH (${MAX_VCEC_NESTING_DEPTH}).`,
      );
      ok = false;
      return;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        collector.add(
          VcecFindingCode.UnsafeObjectStructure,
          'critical',
          'INCONSISTENT',
          'SAFETY_PRIMITIVE',
          null,
          null,
          path,
          `Disallowed primitive type (${typeof value}) in valuation consistency input.`,
        );
        ok = false;
      }
      return;
    }
    const obj = value as object;
    if (activeStack.has(obj)) {
      collector.add(
        VcecFindingCode.UnsafeObjectStructure,
        'critical',
        'INCONSISTENT',
        'SAFETY_CYCLE',
        null,
        null,
        path,
        'Circular JavaScript object reference rejected.',
      );
      ok = false;
      return;
    }
    if (Array.isArray(obj)) {
      if (obj.length > MAX_VCEC_COLLECTION_SIZE) {
        collector.add(
          VcecFindingCode.CollectionLimitExceeded,
          'critical',
          'INCONSISTENT',
          'SAFETY_BOUNDS',
          null,
          null,
          path,
          `Array exceeds MAX_VCEC_COLLECTION_SIZE (${MAX_VCEC_COLLECTION_SIZE}).`,
        );
        ok = false;
        return;
      }
      activeStack.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          collector.add(
            VcecFindingCode.UnsafeObjectStructure,
            'critical',
            'INCONSISTENT',
            'SAFETY_ACCESSOR',
            null,
            null,
            `${path}[${i}]`,
            'Accessor property disallowed in array.',
          );
          ok = false;
          continue;
        }
        visit(obj[i], `${path}[${i}]`, depth + 1);
      }
      activeStack.delete(obj);
      return;
    }
    if (!isPlainObject(obj)) {
      collector.add(
        VcecFindingCode.UnsafeObjectStructure,
        'critical',
        'INCONSISTENT',
        'SAFETY_PLAIN_OBJECT',
        null,
        null,
        path,
        'Only plain objects and arrays are permitted.',
      );
      ok = false;
      return;
    }
    activeStack.add(obj);
    const keys = Object.getOwnPropertyNames(obj).sort(compareAscii);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) {
        collector.add(
          VcecFindingCode.PrototypePollutionKey,
          'critical',
          'INCONSISTENT',
          'SAFETY_PROTOTYPE',
          null,
          null,
          `${path}.${k}`,
          `Forbidden prototype-pollution key "${k}" rejected.`,
        );
        ok = false;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        collector.add(
          VcecFindingCode.UnsafeObjectStructure,
          'critical',
          'INCONSISTENT',
          'SAFETY_ACCESSOR',
          null,
          null,
          `${path}.${k}`,
          `Accessor property "${k}" disallowed.`,
        );
        ok = false;
        continue;
      }
      visit(obj[k], `${path}.${k}`, depth + 1);
    }
    activeStack.delete(obj);
  };

  visit(root, '$', 0);
  return ok;
}

function defaultDims(state: ReconciliationEnvelopeClassification): VcecDimensionSummary {
  return {
    identityScope: state,
    quantityConsistency: state,
    valuationCoverage: state,
    financialEvidenceStatus: state,
    costLayersAndProvenance: state,
    batchCostTraceability: state,
    transferCostContinuity: state,
    costingMethodCompatibility: state,
    snapshotFreshness: state,
  };
}

function failClosedResult(
  collector: FindingCollector,
  classification: ReconciliationEnvelopeClassification = 'INCONSISTENT',
): VcecAssessmentResult {
  return deepFreeze({
    ok: false,
    classification,
    contractVersion: VCEC_CONTRACT_VERSION,
    assessmentId: null,
    tenantId: null,
    warehouseId: null,
    productId: null,
    batchId: null,
    unitId: null,
    dimensionSummary: defaultDims(classification),
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    missingEvidence: [...collector.missing].sort(compareAscii),
    unsupportedComparisons: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    provenanceFreshness: {},
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: VCEC_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 4. Pure Assessment Evaluator
// ---------------------------------------------------------------------------

export function assessValuationCostEvidenceConsistency(
  rawInput: unknown,
  options: VcecAssessmentOptions = {},
): VcecAssessmentResult {
  const collector = createFindingCollector();
  const unsupportedComparisons: string[] = [...UNSUPPORTED_SOURCE_FIELDS_AND_GAPS];
  const provenanceFreshness: Record<string, FreshnessStatus> = {};

  if (!isPlainObject(rawInput)) {
    collector.add(
      VcecFindingCode.MalformedInput,
      'critical',
      'INCONSISTENT',
      'INPUT_VALIDATION',
      null,
      null,
      '$',
      'Valuation & cost consistency input must be a plain object.',
    );
    return failClosedResult(collector, 'INCONSISTENT');
  }

  if (!inspectObjectSafety(rawInput, collector)) {
    return failClosedResult(collector, 'INCONSISTENT');
  }

  // 1. Version & Assessment ID
  if (rawInput.contractVersion !== VCEC_CONTRACT_VERSION) {
    collector.add(
      VcecFindingCode.UnsupportedContractVersion,
      'critical',
      'INCONSISTENT',
      'CONTRACT_VERSION',
      null,
      null,
      'contractVersion',
      `Unsupported contractVersion; expected "${VCEC_CONTRACT_VERSION}".`,
    );
  }

  const assessmentId = validateSafeId(rawInput.assessmentId);
  if (!assessmentId) {
    collector.add(
      VcecFindingCode.InvalidIdentifier,
      'critical',
      'INCONSISTENT',
      'ASSESSMENT_ID',
      null,
      null,
      'assessmentId',
      'Invalid or missing assessmentId.',
    );
  }

  const dims = defaultDims('CONSISTENT') as {
    identityScope: ReconciliationEnvelopeClassification;
    quantityConsistency: ReconciliationEnvelopeClassification;
    valuationCoverage: ReconciliationEnvelopeClassification;
    financialEvidenceStatus: ReconciliationEnvelopeClassification;
    costLayersAndProvenance: ReconciliationEnvelopeClassification;
    batchCostTraceability: ReconciliationEnvelopeClassification;
    transferCostContinuity: ReconciliationEnvelopeClassification;
    costingMethodCompatibility: ReconciliationEnvelopeClassification;
    snapshotFreshness: ReconciliationEnvelopeClassification;
  };

  // 2. Fail-closed TenantContext & Scope
  const tenantId = validateSafeId(rawInput.tenantId) as TenantId | null;
  if (!tenantId) {
    collector.add(
      VcecFindingCode.InvalidIdentifier,
      'critical',
      'INCONSISTENT',
      'TENANT_IDENTITY',
      null,
      null,
      'tenantId',
      'Invalid or missing tenantId.',
    );
    dims.identityScope = 'INCONSISTENT';
  }

  const tc = options.tenantContext;
  if (!tc) {
    collector.add(
      VcecFindingCode.MissingTenantContext,
      'critical',
      'INCONSISTENT',
      'TENANT_CONTEXT',
      null,
      null,
      'options.tenantContext',
      'Verified TenantContext is required (fail-closed).',
      ['options.tenantContext'],
    );
    dims.identityScope = 'INCONSISTENT';
  } else if (tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped') {
    collector.add(
      VcecFindingCode.UntrustedTenantContext,
      'critical',
      'INCONSISTENT',
      'TENANT_CONTEXT',
      null,
      null,
      'options.tenantContext',
      'TenantContext must originate from auth_token with strict_row_scoped isolation.',
    );
    dims.identityScope = 'INCONSISTENT';
  } else if (tenantId && tc.tenantId !== tenantId) {
    collector.add(
      VcecFindingCode.TenantMismatch,
      'critical',
      'INCONSISTENT',
      'TENANT_IDENTITY',
      null,
      null,
      'tenantId',
      `Assessment tenantId "${tenantId}" does not match TenantContext "${tc.tenantId}".`,
    );
    dims.identityScope = 'INCONSISTENT';
  }

  let warehouseId: WarehouseId | null = null;
  if (rawInput.warehouseId !== undefined && rawInput.warehouseId !== null) {
    const whRes = validateWarehouseId(rawInput.warehouseId, 'warehouseId');
    if (!whRes.valid) {
      collector.add(
        VcecFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        'WAREHOUSE_IDENTITY',
        IntegrationSourceDomain.P36Warehouse,
        null,
        'warehouseId',
        'Invalid warehouseId.',
      );
      dims.identityScope = 'INCONSISTENT';
    } else {
      warehouseId = whRes.value;
    }
  } else if (options.requireExplicitWarehouseScope !== false) {
    collector.add(
      VcecFindingCode.UnsupportedComparison,
      'warning',
      'UNSUPPORTED',
      'WAREHOUSE_SCOPE',
      IntegrationSourceDomain.P36Warehouse,
      null,
      'warehouseId',
      'Explicit warehouseId is required when requireExplicitWarehouseScope is enabled.',
      ['warehouseId'],
    );
    dims.identityScope = maxClassification(dims.identityScope, 'UNSUPPORTED');
  }

  const grant = options.warehouseAccessGrant;
  if (grant !== undefined && grant !== null) {
    if (tc && grant.tenantId !== tc.tenantId) {
      collector.add(
        VcecFindingCode.TenantMismatch,
        'critical',
        'INCONSISTENT',
        'WAREHOUSE_ACCESS',
        IntegrationSourceDomain.P36Warehouse,
        null,
        'options.warehouseAccessGrant.tenantId',
        'WarehouseAccessGrant tenantId mismatches TenantContext.',
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (grant.status === 'unavailable') {
      if (warehouseId) {
        collector.add(
          VcecFindingCode.WarehouseAccessUnavailable,
          'critical',
          'INCONSISTENT',
          'WAREHOUSE_ACCESS',
          IntegrationSourceDomain.P36Warehouse,
          null,
          'options.warehouseAccessGrant',
          'Warehouse access grant unavailable (MW-GAP-10).',
        );
        dims.identityScope = 'INCONSISTENT';
      }
    } else if (
      grant.status === 'explicit_allowlist' &&
      warehouseId &&
      !grant.allowedWarehouseIds.includes(warehouseId)
    ) {
      collector.add(
        VcecFindingCode.WarehouseAccessDenied,
        'critical',
        'INCONSISTENT',
        'WAREHOUSE_ACCESS',
        IntegrationSourceDomain.P36Warehouse,
        null,
        'warehouseId',
        `Warehouse "${warehouseId}" is not in allowedWarehouseIds (MW-GAP-10).`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
  }

  const productId =
    rawInput.productId === undefined || rawInput.productId === null
      ? null
      : (validateSafeId(rawInput.productId) as ProductId | null);
  let batchId: BatchId | null = null;
  if (rawInput.batchId !== undefined && rawInput.batchId !== null) {
    const bRes = validateBatchIdentifierStrict(rawInput.batchId, 'batchId');
    if (!bRes.valid) {
      collector.add(
        VcecFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        'BATCH_IDENTITY',
        IntegrationSourceDomain.P34BatchFefo,
        null,
        'batchId',
        'Invalid batchId.',
      );
      dims.identityScope = 'INCONSISTENT';
    } else {
      batchId = bRes.value as BatchId;
    }
  }

  // 3. Provenance & Freshness helper (zero Date.now())
  const refTimeParsed =
    options.referenceTime !== undefined && options.referenceTime !== null
      ? parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime')
      : null;

  const checkProvenance = (
    rawProv: unknown,
    domain: IntegrationSourceDomain,
    allowedVersions: readonly string[],
    fieldPrefix: string,
  ): string | null => {
    if (!isPlainObject(rawProv)) {
      collector.add(
        VcecFindingCode.MalformedInput,
        'error',
        'INCONSISTENT',
        'PROVENANCE_CHECK',
        domain,
        null,
        fieldPrefix,
        `${fieldPrefix} must be a plain object.`,
      );
      dims.snapshotFreshness = 'INCONSISTENT';
      return null;
    }
    const sourceRefId = validateSafeId(rawProv.sourceRefId);
    const schemaVersion = validateSafeId(rawProv.schemaVersion);
    if (!sourceRefId || !schemaVersion) {
      collector.add(
        VcecFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        'PROVENANCE_CHECK',
        domain,
        sourceRefId,
        fieldPrefix,
        `${fieldPrefix} requires valid sourceRefId and schemaVersion.`,
      );
      dims.snapshotFreshness = 'INCONSISTENT';
      return null;
    }
    if (!allowedVersions.includes(schemaVersion)) {
      collector.add(
        VcecFindingCode.UnsupportedSourceVersion,
        'error',
        'INCONSISTENT',
        'SOURCE_VERSION',
        domain,
        sourceRefId,
        `${fieldPrefix}.schemaVersion`,
        `Unsupported schemaVersion "${schemaVersion}" for ${domain}.`,
      );
      dims.costingMethodCompatibility = 'INCONSISTENT';
    }
    if (!rawProv.snapshotId) {
      collector.add(
        VcecFindingCode.IncompleteSnapshotMetadata,
        'warning',
        'INCOMPLETE',
        'SNAPSHOT_COMPLETENESS',
        domain,
        sourceRefId,
        `${fieldPrefix}.snapshotId`,
        `${fieldPrefix} lacks snapshotId.`,
        [`${fieldPrefix}.snapshotId`],
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'INCOMPLETE');
    }
    if (rawProv.isComplete === false) {
      collector.add(
        VcecFindingCode.IncompleteSnapshotMetadata,
        'warning',
        'INCOMPLETE',
        'SNAPSHOT_COMPLETENESS',
        domain,
        sourceRefId,
        `${fieldPrefix}.isComplete`,
        `${fieldPrefix} indicates incomplete snapshot.`,
        [`${fieldPrefix}.completeSnapshot`],
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'INCOMPLETE');
    }
    if (rawProv.verified !== true) {
      collector.add(
        VcecFindingCode.UnverifiedSourceEvidence,
        'warning',
        'UNVERIFIED',
        'PROVENANCE_VERIFICATION',
        domain,
        sourceRefId,
        `${fieldPrefix}.verified`,
        `${fieldPrefix} is marked unverified.`,
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'UNVERIFIED');
    }

    let freshness: FreshnessStatus = 'MISSING_TIMESTAMP';
    if (rawProv.observedAt !== undefined && rawProv.observedAt !== null) {
      const ts = parseStrictIsoTimestamp(rawProv.observedAt, `${fieldPrefix}.observedAt`);
      if (!ts.valid) {
        collector.add(
          VcecFindingCode.InvalidTimestamp,
          'error',
          'INCONSISTENT',
          'SNAPSHOT_FRESHNESS',
          domain,
          sourceRefId,
          `${fieldPrefix}.observedAt`,
          `Invalid observedAt timestamp on ${fieldPrefix}.`,
        );
        dims.snapshotFreshness = 'INCONSISTENT';
      } else if (!refTimeParsed) {
        freshness = 'UNVERIFIED_NO_REFERENCE_TIME';
        collector.add(
          VcecFindingCode.UnverifiedReferenceTime,
          'warning',
          'UNVERIFIED',
          'SNAPSHOT_FRESHNESS',
          domain,
          sourceRefId,
          `${fieldPrefix}.observedAt`,
          'Cannot verify freshness without options.referenceTime.',
        );
        dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'UNVERIFIED');
      } else if (
        !refTimeParsed.valid ||
        typeof options.maxAgeMs !== 'number' ||
        !Number.isFinite(options.maxAgeMs) ||
        options.maxAgeMs < 0
      ) {
        freshness = 'UNVERIFIED_NO_REFERENCE_TIME';
        collector.add(
          VcecFindingCode.InvalidTimestamp,
          'error',
          'INCONSISTENT',
          'SNAPSHOT_FRESHNESS',
          domain,
          sourceRefId,
          'options.referenceTime',
          'Invalid options.referenceTime or maxAgeMs.',
        );
        dims.snapshotFreshness = 'INCONSISTENT';
      } else if (ts.value.epochMs > refTimeParsed.value.epochMs) {
        freshness = 'FUTURE_DATED';
        collector.add(
          VcecFindingCode.FutureDatedEvidence,
          'error',
          'INCONSISTENT',
          'SNAPSHOT_FRESHNESS',
          domain,
          sourceRefId,
          `${fieldPrefix}.observedAt`,
          `${fieldPrefix}.observedAt is in the future relative to referenceTime.`,
        );
        dims.snapshotFreshness = 'INCONSISTENT';
      } else if (refTimeParsed.value.epochMs - ts.value.epochMs > options.maxAgeMs) {
        freshness = 'STALE';
        collector.add(
          VcecFindingCode.StaleSnapshotEvidence,
          'warning',
          'UNVERIFIED',
          'SNAPSHOT_FRESHNESS',
          domain,
          sourceRefId,
          `${fieldPrefix}.observedAt`,
          `${fieldPrefix}.observedAt exceeds maxAgeMs.`,
        );
        dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'UNVERIFIED');
      } else {
        freshness = 'FRESH';
      }
    } else {
      collector.add(
        VcecFindingCode.IncompleteSnapshotMetadata,
        'warning',
        'INCOMPLETE',
        'SNAPSHOT_FRESHNESS',
        domain,
        sourceRefId,
        `${fieldPrefix}.observedAt`,
        `${fieldPrefix} lacks observedAt timestamp.`,
        [`${fieldPrefix}.observedAt`],
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'INCOMPLETE');
    }
    provenanceFreshness[sourceRefId] = freshness;
    return sourceRefId;
  };

  // 4. Inventory quantity evidence
  const invEv = isPlainObject(rawInput.inventoryEvidence)
    ? (rawInput.inventoryEvidence as unknown as RawInventoryQuantityEvidenceRef)
    : null;
  let invQty: bigint | null = null;
  let unitId: UnitId | null = null;

  if (!invEv) {
    collector.add(
      VcecFindingCode.MissingInventoryEvidence,
      'warning',
      'INCOMPLETE',
      'INVENTORY_EVIDENCE',
      IntegrationSourceDomain.P37Distribution,
      null,
      'inventoryEvidence',
      'Inventory quantity evidence is missing.',
      ['inventoryEvidence'],
    );
    dims.quantityConsistency = maxClassification(dims.quantityConsistency, 'INCOMPLETE');
  } else {
    const invRef = checkProvenance(
      invEv.provenance,
      IntegrationSourceDomain.P37Distribution,
      SUPPORTED_VCEC_SOURCE_VERSIONS.inventory,
      'inventoryEvidence.provenance',
    );
    if (tenantId && invEv.tenantId !== tenantId) {
      collector.add(
        VcecFindingCode.TenantMismatch,
        'critical',
        'INCONSISTENT',
        'TENANT_IDENTITY',
        IntegrationSourceDomain.P37Distribution,
        invRef,
        'inventoryEvidence.tenantId',
        `Inventory tenantId "${invEv.tenantId}" mismatches "${tenantId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (warehouseId && invEv.warehouseId && invEv.warehouseId !== warehouseId) {
      collector.add(
        VcecFindingCode.WarehouseMismatch,
        'critical',
        'INCONSISTENT',
        'WAREHOUSE_IDENTITY',
        IntegrationSourceDomain.P37Distribution,
        invRef,
        'inventoryEvidence.warehouseId',
        `Inventory warehouseId "${invEv.warehouseId}" mismatches "${warehouseId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (productId && invEv.productId !== productId) {
      collector.add(
        VcecFindingCode.ProductMismatch,
        'critical',
        'INCONSISTENT',
        'PRODUCT_IDENTITY',
        IntegrationSourceDomain.P37Distribution,
        invRef,
        'inventoryEvidence.productId',
        `Inventory productId "${invEv.productId}" mismatches "${productId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (batchId && invEv.batchId && invEv.batchId !== batchId) {
      collector.add(
        VcecFindingCode.BatchMismatch,
        'critical',
        'INCONSISTENT',
        'BATCH_IDENTITY',
        IntegrationSourceDomain.P34BatchFefo,
        invRef,
        'inventoryEvidence.batchId',
        `Inventory batchId "${invEv.batchId}" mismatches "${batchId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (invEv.unitId) unitId = validateSafeId(invEv.unitId) as UnitId | null;
    if (invEv.quantityScale !== undefined && invEv.quantityScale !== null && invEv.quantityScale !== QUANTITY_SCALE) {
      collector.add(
        VcecFindingCode.IncompatibleQuantityRepresentation,
        'critical',
        'INCONSISTENT',
        'QUANTITY_REPRESENTATION',
        IntegrationSourceDomain.P37Distribution,
        invRef,
        'inventoryEvidence.quantityScale',
        `Incompatible quantityScale ${invEv.quantityScale}; expected ${QUANTITY_SCALE}.`,
      );
      dims.quantityConsistency = 'INCONSISTENT';
    }
    const pq = parseExactQty(invEv.physicalQtyScaled);
    if (!pq.ok) {
      collector.add(
        VcecFindingCode.IncompatibleQuantityRepresentation,
        'error',
        'INCONSISTENT',
        'QUANTITY_REPRESENTATION',
        IntegrationSourceDomain.P37Distribution,
        invRef,
        'inventoryEvidence.physicalQtyScaled',
        pq.reason,
      );
      dims.quantityConsistency = 'INCONSISTENT';
    } else {
      invQty = pq.value;
    }
  }

  // 5. Valuation evidence (P3.9.8 / P3.9.10) — no recalculation!
  const valEv = isPlainObject(rawInput.valuationEvidence)
    ? (rawInput.valuationEvidence as unknown as RawValuationEvidenceSummaryRef)
    : null;
  let declaredMethod: string | null = null;

  if (!valEv) {
    collector.add(
      VcecFindingCode.MissingValuationEvidence,
      'warning',
      'INCOMPLETE',
      'VALUATION_EVIDENCE',
      IntegrationSourceDomain.P39CostIntelligence,
      null,
      'valuationEvidence',
      'Valuation evidence is missing; missing cost is NEVER treated as zero cost.',
      ['valuationEvidence'],
    );
    dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
    dims.financialEvidenceStatus = maxClassification(dims.financialEvidenceStatus, 'INCOMPLETE');
  } else {
    const valRef = checkProvenance(
      valEv.provenance,
      IntegrationSourceDomain.P39CostIntelligence,
      SUPPORTED_VCEC_SOURCE_VERSIONS.valuation,
      'valuationEvidence.provenance',
    );
    if (tenantId && valEv.tenantId !== tenantId) {
      collector.add(
        VcecFindingCode.TenantMismatch,
        'critical',
        'INCONSISTENT',
        'TENANT_IDENTITY',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.tenantId',
        `Valuation tenantId "${valEv.tenantId}" mismatches "${tenantId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (warehouseId && valEv.warehouseId && valEv.warehouseId !== warehouseId) {
      collector.add(
        VcecFindingCode.WarehouseMismatch,
        'critical',
        'INCONSISTENT',
        'WAREHOUSE_IDENTITY',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.warehouseId',
        `Valuation warehouseId "${valEv.warehouseId}" mismatches "${warehouseId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (productId && valEv.productId !== productId) {
      collector.add(
        VcecFindingCode.ProductMismatch,
        'critical',
        'INCONSISTENT',
        'PRODUCT_IDENTITY',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.productId',
        `Valuation productId "${valEv.productId}" mismatches "${productId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (batchId && valEv.batchId && valEv.batchId !== batchId) {
      collector.add(
        VcecFindingCode.BatchMismatch,
        'critical',
        'INCONSISTENT',
        'BATCH_IDENTITY',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.batchId',
        `Valuation batchId "${valEv.batchId}" mismatches "${batchId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (unitId && valEv.unitId && valEv.unitId !== unitId) {
      collector.add(
        VcecFindingCode.UnitMismatch,
        'critical',
        'INCONSISTENT',
        'UNIT_IDENTITY',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.unitId',
        `Unit mismatch without conversion rule: "${unitId}" vs "${valEv.unitId}".`,
      );
      dims.quantityConsistency = 'INCONSISTENT';
    }
    if (valEv.currency !== undefined && valEv.currency !== null && valEv.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        VcecFindingCode.UnsupportedCurrency,
        'error',
        'INCONSISTENT',
        'CURRENCY_CHECK',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.currency',
        `Unsupported currency "${valEv.currency}"; expected "${SUPPORTED_COST_CURRENCY}".`,
      );
      dims.financialEvidenceStatus = 'INCONSISTENT';
    }
    if (valEv.quantityScale !== undefined && valEv.quantityScale !== null && valEv.quantityScale !== QUANTITY_SCALE) {
      collector.add(
        VcecFindingCode.IncompatibleQuantityRepresentation,
        'critical',
        'INCONSISTENT',
        'QUANTITY_REPRESENTATION',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.quantityScale',
        `Incompatible valuation quantityScale ${valEv.quantityScale}; expected ${QUANTITY_SCALE}.`,
      );
      dims.quantityConsistency = 'INCONSISTENT';
    }
    if (valEv.monetaryScale !== undefined && valEv.monetaryScale !== null && valEv.monetaryScale !== PAISA_PER_UNIT) {
      collector.add(
        VcecFindingCode.IncompatibleMonetaryRepresentation,
        'critical',
        'INCONSISTENT',
        'MONETARY_REPRESENTATION',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.monetaryScale',
        `Incompatible monetaryScale ${valEv.monetaryScale}; expected ${PAISA_PER_UNIT}.`,
      );
      dims.financialEvidenceStatus = 'INCONSISTENT';
    }

    // Costing method & FIFO vs FEFO semantic check
    if (valEv.costingMethod === 'FEFO' || valEv.treatedAsPhysicalFefo === true) {
      collector.add(
        VcecFindingCode.FifoFefoSemanticConfusion,
        'critical',
        'INCONSISTENT',
        'FIFO_VS_FEFO',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.costingMethod',
        'Physical FEFO must NEVER be treated as a financial costing method.',
      );
      dims.costingMethodCompatibility = 'INCONSISTENT';
    } else if (!SUPPORTED_COSTING_METHODS.has(valEv.costingMethod)) {
      collector.add(
        VcecFindingCode.UnsupportedCostingMethod,
        'error',
        'UNSUPPORTED',
        'COSTING_METHOD',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.costingMethod',
        `Unsupported costing method "${valEv.costingMethod}".`,
      );
      dims.costingMethodCompatibility = maxClassification(
        dims.costingMethodCompatibility,
        'UNSUPPORTED',
      );
    } else {
      declaredMethod = valEv.costingMethod;
    }

    // Zero-cost substitution check
    if (valEv.zeroCostAssignedToUnvaluedStock === true) {
      collector.add(
        VcecFindingCode.ZeroCostSubstitutionViolation,
        'critical',
        'INCONSISTENT',
        'MISSING_VS_ZERO_COST',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.zeroCostAssignedToUnvaluedStock',
        'Missing cost evidence must NEVER be substituted with zero cost.',
      );
      dims.financialEvidenceStatus = 'INCONSISTENT';
    }

    // Exact quantity checks (no floats!)
    const vq = parseExactQty(valEv.valuedQtyScaled);
    const uq = parseExactQty(valEv.unvaluedQtyScaled);
    const pq = parseExactQty(valEv.physicalQtyScaled);

    if (!vq.ok || !uq.ok || !pq.ok) {
      collector.add(
        VcecFindingCode.IncompatibleQuantityRepresentation,
        'error',
        'INCONSISTENT',
        'QUANTITY_REPRESENTATION',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.quantities',
        'Valuation quantities must be exact non-negative integer strings (scale=1000).',
      );
      dims.quantityConsistency = 'INCONSISTENT';
    } else {
      if (vq.value + uq.value !== pq.value) {
        collector.add(
          VcecFindingCode.QuantityCoverageMismatch,
          'critical',
          'INCONSISTENT',
          'VALUATION_QUANTITY_SUM',
          IntegrationSourceDomain.P39CostIntelligence,
          valRef,
          'valuationEvidence.valuedQtyScaled',
          `valuedQty (${vq.value.toString()}) + unvaluedQty (${uq.value.toString()}) !== physicalQty (${pq.value.toString()}).`,
        );
        dims.quantityConsistency = 'INCONSISTENT';
      }
      if (invQty !== null && invQty !== pq.value) {
        collector.add(
          VcecFindingCode.QuantityCoverageMismatch,
          'critical',
          'INCONSISTENT',
          'INVENTORY_VS_VALUATION_QTY',
          IntegrationSourceDomain.P39CostIntelligence,
          valRef,
          'valuationEvidence.physicalQtyScaled',
          `Inventory physicalQty (${invQty.toString()}) !== valuation physicalQty (${pq.value.toString()}).`,
        );
        dims.quantityConsistency = 'INCONSISTENT';
      }
      if (valEv.coverageStatus === 'FULL' && uq.value > 0n) {
        collector.add(
          VcecFindingCode.PartialValuationCoverage,
          'critical',
          'INCONSISTENT',
          'VALUATION_COVERAGE',
          IntegrationSourceDomain.P39CostIntelligence,
          valRef,
          'valuationEvidence.coverageStatus',
          `FULL coverage contradicts unvaluedQtyScaled=${uq.value.toString()} (> 0).`,
        );
        dims.valuationCoverage = 'INCONSISTENT';
      }
    }

    // Monetary & missing-vs-zero semantics
    if (valEv.costEvidenceState === 'MISSING') {
      collector.add(
        VcecFindingCode.MissingCostEvidence,
        'warning',
        'INCOMPLETE',
        'MISSING_VS_ZERO_COST',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.costEvidenceState',
        'Cost evidence is MISSING (distinct from explicit zero cost).',
        ['valuationEvidence.costEvidence'],
      );
      dims.financialEvidenceStatus = maxClassification(dims.financialEvidenceStatus, 'INCOMPLETE');
    } else if (valEv.costEvidenceState === 'EXPLICIT_ZERO') {
      if (valEv.totalValuedPaisa !== '0') {
        collector.add(
          VcecFindingCode.IncompatibleMonetaryRepresentation,
          'critical',
          'INCONSISTENT',
          'MISSING_VS_ZERO_COST',
          IntegrationSourceDomain.P39CostIntelligence,
          valRef,
          'valuationEvidence.totalValuedPaisa',
          'EXPLICIT_ZERO cost evidence requires totalValuedPaisa === "0".',
        );
        dims.financialEvidenceStatus = 'INCONSISTENT';
      }
    } else if (valEv.costEvidenceState === 'UNVALUED') {
      if (valEv.totalValuedPaisa === '0') {
        collector.add(
          VcecFindingCode.ZeroCostSubstitutionViolation,
          'critical',
          'INCONSISTENT',
          'UNVALUED_VS_ZERO',
          IntegrationSourceDomain.P39CostIntelligence,
          valRef,
          'valuationEvidence.totalValuedPaisa',
          'UNVALUED inventory must not be represented as zero paisa.',
        );
        dims.financialEvidenceStatus = 'INCONSISTENT';
      }
      collector.add(
        VcecFindingCode.ExplicitUnvaluedInventory,
        'warning',
        'INCOMPLETE',
        'UNVALUED_VS_ZERO',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.coverageStatus',
        'Inventory is explicitly UNVALUED (not zero-valued).',
      );
      dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
    } else if (valEv.costEvidenceState === 'PRESENT') {
      if (valEv.totalValuedPaisa === undefined || valEv.totalValuedPaisa === null) {
        collector.add(
          VcecFindingCode.MissingCostEvidence,
          'error',
          'INCOMPLETE',
          'MONETARY_PRESENCE',
          IntegrationSourceDomain.P39CostIntelligence,
          valRef,
          'valuationEvidence.totalValuedPaisa',
          'PRESENT cost evidence requires non-null totalValuedPaisa.',
          ['valuationEvidence.totalValuedPaisa'],
        );
        dims.financialEvidenceStatus = maxClassification(dims.financialEvidenceStatus, 'INCOMPLETE');
      } else {
        const m = parseExactPaisa(valEv.totalValuedPaisa);
        if (!m.ok) {
          collector.add(
            m.overflow
              ? VcecFindingCode.MonetaryOverflow
              : VcecFindingCode.IncompatibleMonetaryRepresentation,
            'error',
            'INCONSISTENT',
            'MONETARY_REPRESENTATION',
            IntegrationSourceDomain.P39CostIntelligence,
            valRef,
            'valuationEvidence.totalValuedPaisa',
            m.reason,
          );
          dims.financialEvidenceStatus = 'INCONSISTENT';
        }
      }
    }

    if (valEv.coverageStatus === 'PARTIAL') {
      collector.add(
        VcecFindingCode.PartialValuationCoverage,
        'warning',
        'INCOMPLETE',
        'VALUATION_COVERAGE',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.coverageStatus',
        'Valuation coverage is PARTIAL (not complete).',
      );
      dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
    } else if (valEv.coverageStatus === 'UNVALUED') {
      collector.add(
        VcecFindingCode.ExplicitUnvaluedInventory,
        'warning',
        'INCOMPLETE',
        'VALUATION_COVERAGE',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.coverageStatus',
        'Valuation coverage is UNVALUED (not zero-valued).',
      );
      dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
    } else if (valEv.coverageStatus === 'UNAVAILABLE') {
      collector.add(
        VcecFindingCode.MissingValuationEvidence,
        'warning',
        'INCOMPLETE',
        'VALUATION_COVERAGE',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.coverageStatus',
        'Valuation coverage is UNAVAILABLE.',
        ['valuationEvidence.coverage'],
      );
      dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
    }

    // Batch cost traceability check
    if (declaredMethod === CostingMethodId.SpecificIdentificationBatch) {
      if (!valEv.batchId || valEv.batchAttributionBasis !== 'BATCH_SPECIFIC_COST_POOL') {
        collector.add(
          VcecFindingCode.BatchTraceabilityViolation,
          'error',
          'INCONSISTENT',
          'BATCH_COST_TRACEABILITY',
          IntegrationSourceDomain.P39CostIntelligence,
          valRef,
          'valuationEvidence.batchAttributionBasis',
          'SPECIFIC_IDENTIFICATION_BATCH requires batchId and BATCH_SPECIFIC_COST_POOL attribution.',
        );
        dims.batchCostTraceability = 'INCONSISTENT';
      }
    } else if (valEv.batchAttributionBasis === 'UNMATCHED_PHYSICAL_UNVALUED') {
      collector.add(
        VcecFindingCode.ExplicitUnvaluedInventory,
        'warning',
        'INCOMPLETE',
        'BATCH_COST_TRACEABILITY',
        IntegrationSourceDomain.P39CostIntelligence,
        valRef,
        'valuationEvidence.batchAttributionBasis',
        'Batch is physically present but unmatched/unvalued in cost pools.',
      );
      dims.batchCostTraceability = maxClassification(dims.batchCostTraceability, 'INCOMPLETE');
    }
  }

  // 6. Cost Layers: Identity, Duplicate/Conflict, Provenance & Method Compatibility
  if (Array.isArray(rawInput.costLayers)) {
    const seenLayers = new Map<string, string>();
    const expectedProvs =
      valEv && Array.isArray(valEv.expectedLayerProvenanceRefIds)
        ? new Set(valEv.expectedLayerProvenanceRefIds)
        : null;

    for (let i = 0; i < rawInput.costLayers.length; i += 1) {
      const layer = rawInput.costLayers[i] as RawCostLayerEvidenceRef;
      const field = `costLayers[${i}]`;
      if (!(SUPPORTED_VCEC_SOURCE_VERSIONS.costLayer as readonly string[]).includes(layer.schemaVersion)) {
        collector.add(
          VcecFindingCode.UnsupportedSourceVersion,
          'error',
          'INCONSISTENT',
          'COST_LAYER_VERSION',
          IntegrationSourceDomain.P39CostIntelligence,
          layer.layerId,
          `${field}.schemaVersion`,
          `Unsupported cost-layer schemaVersion "${layer.schemaVersion}".`,
        );
        dims.costLayersAndProvenance = 'INCONSISTENT';
      }
      if (tenantId && layer.tenantId !== tenantId) {
        collector.add(
          VcecFindingCode.TenantMismatch,
          'critical',
          'INCONSISTENT',
          'TENANT_IDENTITY',
          IntegrationSourceDomain.P39CostIntelligence,
          layer.layerId,
          `${field}.tenantId`,
          `Cost layer tenantId "${layer.tenantId}" mismatches "${tenantId}".`,
        );
        dims.identityScope = 'INCONSISTENT';
      }
      if (warehouseId && layer.warehouseId && layer.warehouseId !== warehouseId) {
        collector.add(
          VcecFindingCode.WarehouseMismatch,
          'critical',
          'INCONSISTENT',
          'WAREHOUSE_IDENTITY',
          IntegrationSourceDomain.P39CostIntelligence,
          layer.layerId,
          `${field}.warehouseId`,
          `Cost layer warehouseId "${layer.warehouseId}" mismatches "${warehouseId}".`,
        );
        dims.identityScope = 'INCONSISTENT';
      }
      if (productId && layer.productId !== productId) {
        collector.add(
          VcecFindingCode.ProductMismatch,
          'critical',
          'INCONSISTENT',
          'PRODUCT_IDENTITY',
          IntegrationSourceDomain.P39CostIntelligence,
          layer.layerId,
          `${field}.productId`,
          `Cost layer productId "${layer.productId}" mismatches "${productId}".`,
        );
        dims.identityScope = 'INCONSISTENT';
      }
      if (declaredMethod && layer.costingMethod !== declaredMethod) {
        collector.add(
          VcecFindingCode.CostingMethodMismatch,
          'critical',
          'INCONSISTENT',
          'COSTING_METHOD',
          IntegrationSourceDomain.P39CostIntelligence,
          layer.layerId,
          `${field}.costingMethod`,
          `Cost layer method "${layer.costingMethod}" conflicts with valuation method "${declaredMethod}".`,
        );
        dims.costingMethodCompatibility = 'INCONSISTENT';
      }
      if (expectedProvs && !expectedProvs.has(layer.provenanceRefId)) {
        collector.add(
          VcecFindingCode.CostProvenanceMismatch,
          'critical',
          'INCONSISTENT',
          'COST_PROVENANCE',
          IntegrationSourceDomain.P39CostIntelligence,
          layer.layerId,
          `${field}.provenanceRefId`,
          `Cost layer provenanceRefId "${layer.provenanceRefId}" is not in expected valuation provenance set.`,
        );
        dims.costLayersAndProvenance = 'INCONSISTENT';
      }

      const sig = `${layer.quantityScaled}|${String(layer.amountPaisa ?? 'NULL')}|${layer.provenanceRefId}|${layer.costingMethod}`;
      const prev = seenLayers.get(layer.layerId);
      if (prev !== undefined) {
        if (prev !== sig) {
          collector.add(
            VcecFindingCode.ConflictingCostLayer,
            'critical',
            'INCONSISTENT',
            'COST_LAYER_UNIQUENESS',
            IntegrationSourceDomain.P39CostIntelligence,
            layer.layerId,
            `${field}.layerId`,
            `Duplicate cost layer "${layer.layerId}" has conflicting quantity/amount/provenance/method.`,
          );
          dims.costLayersAndProvenance = 'INCONSISTENT';
        } else {
          collector.add(
            VcecFindingCode.DuplicateCostLayer,
            'warning',
            'INCOMPLETE',
            'COST_LAYER_UNIQUENESS',
            IntegrationSourceDomain.P39CostIntelligence,
            layer.layerId,
            `${field}.layerId`,
            `Duplicate cost layer "${layer.layerId}" detected.`,
          );
          dims.costLayersAndProvenance = maxClassification(
            dims.costLayersAndProvenance,
            'INCOMPLETE',
          );
        }
      } else {
        seenLayers.set(layer.layerId, sig);
      }
    }
  }

  // 7. Transfer & Vehicle Cost Continuity (P3.9.7)
  if (isPlainObject(rawInput.transferContinuity)) {
    const tcEv = rawInput.transferContinuity as unknown as RawTransferCostContinuityRef;
    if (!(SUPPORTED_VCEC_SOURCE_VERSIONS.transferContinuity as readonly string[]).includes(tcEv.schemaVersion)) {
      collector.add(
        VcecFindingCode.UnsupportedSourceVersion,
        'error',
        'INCONSISTENT',
        'TRANSFER_CONTINUITY_VERSION',
        IntegrationSourceDomain.P39CostIntelligence,
        tcEv.continuityRefId,
        'transferContinuity.schemaVersion',
        `Unsupported transfer continuity schemaVersion "${tcEv.schemaVersion}".`,
      );
      dims.transferCostContinuity = 'INCONSISTENT';
    }
    if (tenantId && tcEv.tenantId !== tenantId) {
      collector.add(
        VcecFindingCode.TenantMismatch,
        'critical',
        'INCONSISTENT',
        'TENANT_IDENTITY',
        IntegrationSourceDomain.P39CostIntelligence,
        tcEv.continuityRefId,
        'transferContinuity.tenantId',
        `Transfer continuity tenantId "${tcEv.tenantId}" mismatches "${tenantId}".`,
      );
      dims.identityScope = 'INCONSISTENT';
    }
    if (declaredMethod && tcEv.costingMethod !== declaredMethod) {
      collector.add(
        VcecFindingCode.CostingMethodMismatch,
        'critical',
        'INCONSISTENT',
        'COSTING_METHOD',
        IntegrationSourceDomain.P39CostIntelligence,
        tcEv.continuityRefId,
        'transferContinuity.costingMethod',
        `Transfer continuity method "${tcEv.costingMethod}" mismatches "${declaredMethod}".`,
      );
      dims.costingMethodCompatibility = 'INCONSISTENT';
    }
    if (tcEv.hasUnexplainedDelta === true) {
      collector.add(
        VcecFindingCode.TransferCostDiscontinuity,
        'critical',
        'INCONSISTENT',
        'TRANSFER_COST_CONTINUITY',
        IntegrationSourceDomain.P39CostIntelligence,
        tcEv.continuityRefId,
        'transferContinuity.hasUnexplainedDelta',
        'Transfer/vehicle cost continuity reports an unexplained cost delta.',
      );
      dims.transferCostContinuity = 'INCONSISTENT';
    } else if (
      tcEv.outgoingValuePaisa !== undefined &&
      tcEv.outgoingValuePaisa !== null &&
      tcEv.incomingValuePaisa !== undefined &&
      tcEv.incomingValuePaisa !== null
    ) {
      const outM = parseExactPaisa(tcEv.outgoingValuePaisa);
      const inM = parseExactPaisa(tcEv.incomingValuePaisa);
      if (!outM.ok || !inM.ok) {
        collector.add(
          VcecFindingCode.IncompatibleMonetaryRepresentation,
          'error',
          'INCONSISTENT',
          'TRANSFER_COST_CONTINUITY',
          IntegrationSourceDomain.P39CostIntelligence,
          tcEv.continuityRefId,
          'transferContinuity',
          'Invalid paisa amount in transfer cost continuity.',
        );
        dims.transferCostContinuity = 'INCONSISTENT';
      } else if (outM.value !== inM.value) {
        collector.add(
          VcecFindingCode.TransferCostDiscontinuity,
          'critical',
          'INCONSISTENT',
          'TRANSFER_COST_CONTINUITY',
          IntegrationSourceDomain.P39CostIntelligence,
          tcEv.continuityRefId,
          'transferContinuity.incomingValuePaisa',
          `Transfer/vehicle cost discontinuity: outgoing ${outM.value.toString()} !== incoming ${inM.value.toString()} paisa.`,
        );
        dims.transferCostContinuity = 'INCONSISTENT';
      }
    } else {
      unsupportedComparisons.push(
        'Transfer/vehicle cost continuity comparison lacks outgoingValuePaisa or incomingValuePaisa.',
      );
      collector.add(
        VcecFindingCode.UnsupportedComparison,
        'info',
        'UNSUPPORTED',
        'TRANSFER_COST_CONTINUITY',
        IntegrationSourceDomain.P39CostIntelligence,
        tcEv.continuityRefId,
        'transferContinuity',
        'Transfer cost continuity comparison requires both outgoingValuePaisa and incomingValuePaisa.',
        ['transferContinuity.values'],
      );
      dims.transferCostContinuity = maxClassification(dims.transferCostContinuity, 'UNSUPPORTED');
    }
  }

  // 8. Deterministic Precedence Aggregation
  let classification: ReconciliationEnvelopeClassification = 'CONSISTENT';
  for (const val of Object.values(dims)) {
    classification = maxClassification(classification, val);
  }
  for (let i = 0; i < collector.list.length; i += 1) {
    classification = maxClassification(classification, collector.list[i].classificationImpact);
  }

  return deepFreeze({
    ok: classification === 'CONSISTENT',
    classification,
    contractVersion: VCEC_CONTRACT_VERSION,
    assessmentId,
    tenantId,
    warehouseId,
    productId,
    batchId,
    unitId,
    dimensionSummary: dims,
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    missingEvidence: [...collector.missing].sort(compareAscii),
    unsupportedComparisons,
    provenanceFreshness,
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: VCEC_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 5. Deterministic JSON Serialization Helper
// ---------------------------------------------------------------------------

function canonicalizeForJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeForJson(item));
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort(compareAscii);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const k = sortedKeys[i];
    out[k] = canonicalizeForJson(record[k]);
  }
  return out;
}

export function serializeVcecResultDeterministically(value: unknown): string {
  return JSON.stringify(canonicalizeForJson(value));
}
