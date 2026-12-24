/**
 * DISTROVA — P3.10.4 Pure, Deterministic, Non-Persistent Inventory Reconciliation Envelope.
 *
 * Correlates verified caller-supplied evidence slices from:
 * - P3.7 (`p3.7.12.v1`): distribution, transfer & custody reconciliation
 * - P3.8 (`p3.8.2.v1`–`p3.8.9.v1`): read-only inventory intelligence
 * - P3.9 (`p3.9.8.v1`–`p3.9.10.v1`): non-persistent valuation & cost intelligence
 *
 * STRICT BOUNDARIES:
 * - Builds on P3.10.2 (`p3.10.2.v1`) and P3.10.3 (`p3.10.3.v1`) without modifying either.
 * - Integration and consistency-assessment layer ONLY; replaces no domain authority.
 * - Preserves original source evidence without silently normalizing away material differences.
 * - Uses exact BigInt string quantities and paisa amounts; NEVER uses floating-point math.
 * - Never interprets missing/unvalued valuation as zero cost.
 * - Never conflates financial FIFO with physical FEFO.
 * - Never fabricates missing snapshot IDs, timestamps, warehouse IDs, or conversions.
 * - Zero `Date.now()`, zero `new Date()`, zero `Math.random()`, zero `.localeCompare()`,
 *   zero `process.env`, zero DB/API/network/filesystem access.
 */

import { AiAuthorityLevel, PAISA_PER_UNIT, QUANTITY_SCALE } from './constants.ts';
import { validateBatchIdentifierStrict, type BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  INTEGRATED_DOMAIN_AUTHORITIES,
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
import { MAX_INVENTORY_SCALED_QUANTITY, parseInventoryScaledQuantity } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  INVENTORY_EVIDENCE_SCHEMA_VERSION,
  parseStrictIsoTimestamp,
  type FreshnessStatus,
  type NormalizedTimestamp,
} from './inventoryEvidenceContracts.ts';
import type { TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import { validateWarehouseId, type WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// 1. Version, Bounds & Non-Claims
// ---------------------------------------------------------------------------

export const INVENTORY_RECONCILIATION_ENVELOPE_VERSION = 'p3.10.4.v1' as const;
export const MAX_RECON_COLLECTION_SIZE = 200 as const;
export const MAX_RECON_NESTING_DEPTH = 10 as const;
export const MAX_RECON_TOTAL_NODES = 5_000 as const;
export const MAX_RECON_FINDINGS = 200 as const;
export const MAX_RECON_TEXT_LENGTH = 512 as const;

export const SUPPORTED_RECONCILIATION_SOURCE_VERSIONS = Object.freeze({
  distribution: Object.freeze(['p3.7.12.v1']),
  intelligence: Object.freeze([
    INVENTORY_EVIDENCE_SCHEMA_VERSION,
    'p3.8.4.v1',
    'p3.8.5.v1',
    'p3.8.6.v1',
    'p3.8.7.v1',
    'p3.8.8.v1',
    'p3.8.9.v1',
  ]),
  valuation: Object.freeze(['p3.9.8.v1', 'p3.9.9.v1', 'p3.9.10.v1']),
});

export interface InventoryReconciliationEnvelopeNonClaims
  extends CrossDomainIntegrationNonClaims {
  readonly baseIntegrationContractVersion: typeof CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION;
  readonly baseDependencyGraphVersion: typeof DOMAIN_DEPENDENCY_GRAPH_VERSION;
  readonly replacesP37Reconciliation: false;
  readonly replacesP38Intelligence: false;
  readonly replacesP39Valuation: false;
  readonly performsAutomaticRepair: false;
  readonly equatesFinancialFifoWithPhysicalFefo: false;
  readonly treatsMissingValuationAsZeroCost: false;
  readonly claimsRealTimeCrossStoreSnapshot: false;
}

export const INVENTORY_RECONCILIATION_ENVELOPE_NON_CLAIMS: InventoryReconciliationEnvelopeNonClaims =
  Object.freeze({
    ...CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
    baseIntegrationContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
    baseDependencyGraphVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
    replacesP37Reconciliation: false,
    replacesP38Intelligence: false,
    replacesP39Valuation: false,
    performsAutomaticRepair: false,
    equatesFinancialFifoWithPhysicalFefo: false,
    treatsMissingValuationAsZeroCost: false,
    claimsRealTimeCrossStoreSnapshot: false,
  });

// ---------------------------------------------------------------------------
// 2. Classifications, Precedence & Finding Codes
// ---------------------------------------------------------------------------

export type ReconciliationEnvelopeClassification =
  | 'INCONSISTENT'
  | 'UNVERIFIED'
  | 'UNSUPPORTED'
  | 'INCOMPLETE'
  | 'CONSISTENT';

/**
 * Deterministic precedence order (highest severity first).
 * An envelope is labeled CONSISTENT only if no finding triggers a higher rank.
 */
export const CLASSIFICATION_PRECEDENCE: readonly ReconciliationEnvelopeClassification[] =
  Object.freeze(['INCONSISTENT', 'UNVERIFIED', 'UNSUPPORTED', 'INCOMPLETE', 'CONSISTENT']);

export enum ReconciliationEnvelopeFindingCode {
  MalformedInput = 'IRE_MALFORMED_INPUT',
  UnsafeObjectStructure = 'IRE_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'IRE_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'IRE_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'IRE_COLLECTION_LIMIT_EXCEEDED',
  UnsupportedEnvelopeVersion = 'IRE_UNSUPPORTED_ENVELOPE_VERSION',
  InvalidIdentifier = 'IRE_INVALID_IDENTIFIER',
  MissingTenantContext = 'IRE_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'IRE_UNTRUSTED_TENANT_CONTEXT',
  TenantMismatch = 'IRE_TENANT_MISMATCH',
  WarehouseAccessUnavailable = 'IRE_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'IRE_WAREHOUSE_ACCESS_DENIED',
  WarehouseMismatch = 'IRE_WAREHOUSE_MISMATCH',
  ProductMismatch = 'IRE_PRODUCT_MISMATCH',
  BatchMismatch = 'IRE_BATCH_MISMATCH',
  QuantityMismatch = 'IRE_QUANTITY_MISMATCH',
  UnitMismatch = 'IRE_UNIT_MISMATCH',
  InvalidQuantityValue = 'IRE_INVALID_QUANTITY_VALUE',
  InvalidMonetaryValue = 'IRE_INVALID_MONETARY_VALUE',
  MonetaryOverflow = 'IRE_MONETARY_OVERFLOW',
  UnsupportedCurrency = 'IRE_UNSUPPORTED_CURRENCY',
  CustodyInconsistency = 'IRE_CUSTODY_INCONSISTENCY',
  MissingInventoryEvidence = 'IRE_MISSING_INVENTORY_EVIDENCE',
  MissingIntelligenceEvidence = 'IRE_MISSING_INTELLIGENCE_EVIDENCE',
  MissingValuationEvidence = 'IRE_MISSING_VALUATION_EVIDENCE',
  PartialValuationCoverage = 'IRE_PARTIAL_VALUATION_COVERAGE',
  ExplicitUnvaluedStock = 'IRE_EXPLICIT_UNVALUED_STOCK',
  MissingValuationCoercedToZero = 'IRE_MISSING_VALUATION_COERCED_TO_ZERO',
  FifoFefoConflationDetected = 'IRE_FIFO_FEFO_CONFLATION_DETECTED',
  UnsupportedSourceVersion = 'IRE_UNSUPPORTED_SOURCE_VERSION',
  ConflictingSourceVersions = 'IRE_CONFLICTING_SOURCE_VERSIONS',
  DuplicateEvidenceRef = 'IRE_DUPLICATE_EVIDENCE_REF',
  ConflictingDuplicateEvidence = 'IRE_CONFLICTING_DUPLICATE_EVIDENCE',
  IncompleteSnapshotMetadata = 'IRE_INCOMPLETE_SNAPSHOT_METADATA',
  StaleSnapshotEvidence = 'IRE_STALE_SNAPSHOT_EVIDENCE',
  FutureDatedEvidence = 'IRE_FUTURE_DATED_EVIDENCE',
  InvalidTimestamp = 'IRE_INVALID_TIMESTAMP',
  UnverifiedReferenceTime = 'IRE_UNVERIFIED_REFERENCE_TIME',
  UnverifiedSourceEvidence = 'IRE_UNVERIFIED_SOURCE_EVIDENCE',
  UnsupportedComparison = 'IRE_UNSUPPORTED_COMPARISON',
}

export type ReconciliationFindingSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface ReconciliationEnvelopeFinding {
  readonly code: ReconciliationEnvelopeFindingCode;
  readonly severity: ReconciliationFindingSeverity;
  readonly classificationImpact: ReconciliationEnvelopeClassification;
  readonly field: string;
  readonly sourceDomains: readonly IntegrationSourceDomain[];
  readonly explanation: string;
}

// ---------------------------------------------------------------------------
// 3. Raw & Normalized Evidence Slice Contracts (Faithful to P3.7/P3.8/P3.9)
// ---------------------------------------------------------------------------

export interface RawEvidenceProvenanceMeta {
  readonly sourceRefId: string;
  readonly schemaVersion: string;
  readonly snapshotId?: string | null;
  readonly observedAt?: string | null;
  readonly isComplete?: boolean | null;
  readonly verified: boolean;
}

export interface RawDistributionEvidenceSlice {
  readonly provenance: RawEvidenceProvenanceMeta;
  readonly tenantId: string;
  /** P3.7.12 DistributionReconciliationReport does NOT expose top-level warehouseId/productId/unitId; optional here only if caller provides verified custody detail. */
  readonly warehouseId?: string | null;
  readonly productId?: string | null;
  readonly batchId?: string | null;
  readonly unitId?: string | null;
  readonly reportStatus: 'reconciled_advisory' | 'discrepancies_detected' | 'blocked_security_or_invalid_input';
  readonly conservationVerified: boolean;
  readonly nonSellableExcludedFromAvailable?: boolean;
  readonly custodyLocationState?: 'CONSISTENT' | 'CONFLICTING' | 'UNAVAILABLE';
  readonly custodyTotalQtyScaled?: string | null;
  readonly unresolvedDiscrepancyCount: number;
  readonly reportFingerprint?: string | null;
}

export interface RawIntelligenceEvidenceSlice {
  readonly provenance: RawEvidenceProvenanceMeta;
  readonly tenantId: string;
  readonly productId: string;
  readonly warehouseId?: string | null;
  readonly batchId?: string | null;
  readonly unitId?: string | null;
  readonly availableQtyScaled?: string | null;
  readonly reservedQtyScaled?: string | null;
  readonly isBatchTracked?: boolean;
  readonly qualityStatus: 'verified' | 'partial' | 'unavailable' | 'conflicting' | 'invalid';
  readonly isComplete: boolean;
  readonly freshnessStatus?: FreshnessStatus | null;
  readonly declaredLocationId?: string | null;
}

export interface RawValuationEvidenceSlice {
  readonly provenance: RawEvidenceProvenanceMeta;
  readonly tenantId: string;
  readonly productId?: string | null;
  readonly warehouseId?: string | null;
  readonly batchId?: string | null;
  readonly unitId?: string | null;
  readonly currency?: string | null;
  readonly costingMethod?: 'FIFO_FINANCIAL' | 'MOVING_WEIGHTED_AVERAGE' | 'SPECIFIC_IDENTIFICATION_BATCH' | null;
  readonly coverageStatus: 'FULL' | 'PARTIAL' | 'UNVALUED' | 'UNAVAILABLE';
  readonly valuedQtyScaled?: string | null;
  readonly unvaluedQtyScaled?: string | null;
  readonly physicalQtyScaled?: string | null;
  readonly totalValuedPaisa?: string | null;
  readonly zeroCostAssignedToUnvaluedStock: boolean;
  readonly treatedAsPhysicalFefo?: boolean;
  readonly fefoDivergenceCount?: number | null;
}

export interface RawInventoryReconciliationEnvelope {
  readonly envelopeVersion: string;
  readonly envelopeId: string;
  readonly tenantId: string;
  readonly warehouseId?: string | null;
  readonly productId?: string | null;
  readonly batchId?: string | null;
  readonly unitId?: string | null;
  readonly distributionEvidence?: RawDistributionEvidenceSlice | null;
  readonly intelligenceEvidence?: RawIntelligenceEvidenceSlice | null;
  readonly valuationEvidence?: RawValuationEvidenceSlice | null;
  readonly duplicateEvidenceEntries?: readonly RawEvidenceProvenanceMeta[] | null;
}

export interface InventoryReconciliationValidationOptions {
  readonly tenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly referenceTime?: string | null;
  readonly maxAgeMs?: number | null;
  readonly requireAllThreeDomains?: boolean;
  readonly requireExplicitWarehouseScope?: boolean;
}

export interface DimensionCheckSummary {
  readonly tenantIdentity: ReconciliationEnvelopeClassification;
  readonly warehouseIdentity: ReconciliationEnvelopeClassification;
  readonly productIdentity: ReconciliationEnvelopeClassification;
  readonly batchIdentity: ReconciliationEnvelopeClassification;
  readonly quantityAndUnit: ReconciliationEnvelopeClassification;
  readonly custodyConsistency: ReconciliationEnvelopeClassification;
  readonly valuationCoverage: ReconciliationEnvelopeClassification;
  readonly snapshotFreshness: ReconciliationEnvelopeClassification;
  readonly sourceVersioning: ReconciliationEnvelopeClassification;
}

export interface NormalizedProvenanceMeta {
  readonly sourceRefId: string;
  readonly schemaVersion: string;
  readonly snapshotId: string | null;
  readonly observedAt: NormalizedTimestamp | null;
  readonly isComplete: boolean | null;
  readonly verified: boolean;
  readonly freshness: FreshnessStatus;
}

export interface InventoryReconciliationEnvelopeResult {
  readonly ok: boolean;
  readonly classification: ReconciliationEnvelopeClassification;
  readonly envelopeVersion: typeof INVENTORY_RECONCILIATION_ENVELOPE_VERSION;
  readonly envelopeId: string | null;
  readonly tenantId: TenantId | null;
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId | null;
  readonly batchId: BatchId | null;
  readonly unitId: UnitId | null;
  readonly dimensionChecks: DimensionCheckSummary;
  readonly preservedSources: {
    readonly distribution: RawDistributionEvidenceSlice | null;
    readonly intelligence: RawIntelligenceEvidenceSlice | null;
    readonly valuation: RawValuationEvidenceSlice | null;
  };
  readonly provenance: {
    readonly distribution: NormalizedProvenanceMeta | null;
    readonly intelligence: NormalizedProvenanceMeta | null;
    readonly valuation: NormalizedProvenanceMeta | null;
  };
  readonly domainAuthorities: typeof INTEGRATED_DOMAIN_AUTHORITIES;
  readonly findings: readonly ReconciliationEnvelopeFinding[];
  readonly truncatedFindingCount: number;
  readonly unsupportedComparisons: readonly string[];
  readonly observations: readonly HistoricalObservationRecord[];
  readonly unsupportedSourceGaps: readonly string[];
  readonly openBlockers: readonly string[];
  readonly nonClaims: InventoryReconciliationEnvelopeNonClaims;
}

// ---------------------------------------------------------------------------
// 4. Internal Pure Helpers (Zero Date.now, Math.random, localeCompare)
// ---------------------------------------------------------------------------

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const SIGNED_INT_RE = /^-?\d+$/;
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

function deepCloneSafe<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => deepCloneSafe(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  const keys = Object.getOwnPropertyNames(value).sort(compareAscii);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    out[k] = deepCloneSafe((value as Record<string, unknown>)[k]);
  }
  return out as T;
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

function validateSafeText(raw: unknown, maxLen: number = MAX_RECON_TEXT_LENGTH): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxLen) return null;
  if (raw !== raw.trim() || CONTROL_CHAR_RE.test(raw)) return null;
  return raw;
}

function parseScaledQtyExact(raw: unknown): { ok: true; value: bigint } | { ok: false; reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'Quantity must be an exact decimal-scaled integer string (no float/bigint coercion).' };
  }
  if (!SIGNED_INT_RE.test(raw)) {
    return { ok: false, reason: `Invalid integer quantity string "${raw}".` };
  }
  const parsed = parseInventoryScaledQuantity(raw);
  if (!parsed.valid) {
    return { ok: false, reason: `Quantity "${raw}" rejected by inventory scale validator.` };
  }
  if (parsed.value < 0n) {
    return { ok: false, reason: 'Negative quantity is not allowed in reconciliation evidence.' };
  }
  if (parsed.value > MAX_INVENTORY_SCALED_QUANTITY) {
    return { ok: false, reason: 'Quantity exceeds MAX_INVENTORY_SCALED_QUANTITY.' };
  }
  return { ok: true, value: parsed.value };
}

function parsePaisaExact(
  raw: unknown,
): { ok: true; value: bigint } | { ok: false; overflow: boolean; reason: string } {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      overflow: false,
      reason: 'Monetary amount must be an exact paisa integer string (no float/bigint coercion).',
    };
  }
  if (!NON_NEG_INT_RE.test(raw)) {
    return {
      ok: false,
      overflow: false,
      reason: `Invalid non-negative paisa integer string "${raw}".`,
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
  readonly list: ReconciliationEnvelopeFinding[];
  truncated: number;
  add: (
    code: ReconciliationEnvelopeFindingCode,
    severity: ReconciliationFindingSeverity,
    classificationImpact: ReconciliationEnvelopeClassification,
    field: string,
    sourceDomains: readonly IntegrationSourceDomain[],
    explanation: string,
  ) => void;
}

function createFindingCollector(): FindingCollector {
  const list: ReconciliationEnvelopeFinding[] = [];
  const collector: FindingCollector = {
    list,
    truncated: 0,
    add(code, severity, classificationImpact, field, sourceDomains, explanation) {
      if (list.length >= MAX_RECON_FINDINGS) {
        collector.truncated += 1;
        return;
      }
      list.push(
        Object.freeze({
          code,
          severity,
          classificationImpact,
          field,
          sourceDomains: Object.freeze([...sourceDomains]),
          explanation,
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
    if (totalNodes > MAX_RECON_TOTAL_NODES) {
      collector.add(
        ReconciliationEnvelopeFindingCode.StructureLimitExceeded,
        'critical',
        'INCONSISTENT',
        path,
        [],
        `Envelope input exceeds MAX_RECON_TOTAL_NODES (${MAX_RECON_TOTAL_NODES}).`,
      );
      ok = false;
      return;
    }
    if (depth > MAX_RECON_NESTING_DEPTH) {
      collector.add(
        ReconciliationEnvelopeFindingCode.StructureLimitExceeded,
        'critical',
        'INCONSISTENT',
        path,
        [],
        `Envelope input exceeds MAX_RECON_NESTING_DEPTH (${MAX_RECON_NESTING_DEPTH}).`,
      );
      ok = false;
      return;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        collector.add(
          ReconciliationEnvelopeFindingCode.UnsafeObjectStructure,
          'critical',
          'INCONSISTENT',
          path,
          [],
          `Disallowed primitive type (${typeof value}) in reconciliation envelope.`,
        );
        ok = false;
      }
      return;
    }
    const obj = value as object;
    if (activeStack.has(obj)) {
      collector.add(
        ReconciliationEnvelopeFindingCode.UnsafeObjectStructure,
        'critical',
        'INCONSISTENT',
        path,
        [],
        'Circular JavaScript object reference rejected.',
      );
      ok = false;
      return;
    }
    if (Array.isArray(obj)) {
      if (obj.length > MAX_RECON_COLLECTION_SIZE) {
        collector.add(
          ReconciliationEnvelopeFindingCode.CollectionLimitExceeded,
          'critical',
          'INCONSISTENT',
          path,
          [],
          `Array exceeds MAX_RECON_COLLECTION_SIZE (${MAX_RECON_COLLECTION_SIZE}).`,
        );
        ok = false;
        return;
      }
      activeStack.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          collector.add(
            ReconciliationEnvelopeFindingCode.UnsafeObjectStructure,
            'critical',
            'INCONSISTENT',
            `${path}[${i}]`,
            [],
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
        ReconciliationEnvelopeFindingCode.UnsafeObjectStructure,
        'critical',
        'INCONSISTENT',
        path,
        [],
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
          ReconciliationEnvelopeFindingCode.PrototypePollutionKey,
          'critical',
          'INCONSISTENT',
          `${path}.${k}`,
          [],
          `Forbidden prototype-pollution key "${k}" rejected.`,
        );
        ok = false;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        collector.add(
          ReconciliationEnvelopeFindingCode.UnsafeObjectStructure,
          'critical',
          'INCONSISTENT',
          `${path}.${k}`,
          [],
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

function defaultDimensions(state: ReconciliationEnvelopeClassification): DimensionCheckSummary {
  return {
    tenantIdentity: state,
    warehouseIdentity: state,
    productIdentity: state,
    batchIdentity: state,
    quantityAndUnit: state,
    custodyConsistency: state,
    valuationCoverage: state,
    snapshotFreshness: state,
    sourceVersioning: state,
  };
}

function failClosedResult(
  collector: FindingCollector,
  classification: ReconciliationEnvelopeClassification = 'INCONSISTENT',
): InventoryReconciliationEnvelopeResult {
  return deepFreeze({
    ok: false,
    classification,
    envelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
    envelopeId: null,
    tenantId: null,
    warehouseId: null,
    productId: null,
    batchId: null,
    unitId: null,
    dimensionChecks: defaultDimensions(classification),
    preservedSources: {
      distribution: null,
      intelligence: null,
      valuation: null,
    },
    provenance: {
      distribution: null,
      intelligence: null,
      valuation: null,
    },
    domainAuthorities: INTEGRATED_DOMAIN_AUTHORITIES,
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    unsupportedComparisons: [],
    observations: HISTORICAL_OBSERVATIONS,
    unsupportedSourceGaps: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: INVENTORY_RECONCILIATION_ENVELOPE_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 5. Pure Reconciliation Envelope Evaluator
// ---------------------------------------------------------------------------

export function evaluateInventoryReconciliationEnvelope(
  rawInput: unknown,
  options: InventoryReconciliationValidationOptions = {},
): InventoryReconciliationEnvelopeResult {
  const collector = createFindingCollector();
  const unsupportedComparisons: string[] = [];

  if (!isPlainObject(rawInput)) {
    collector.add(
      ReconciliationEnvelopeFindingCode.MalformedInput,
      'critical',
      'INCONSISTENT',
      '$',
      [],
      'Reconciliation envelope input must be a plain object.',
    );
    return failClosedResult(collector, 'INCONSISTENT');
  }

  if (!inspectObjectSafety(rawInput, collector)) {
    return failClosedResult(collector, 'INCONSISTENT');
  }

  // 1. Version & Envelope Identity
  if (rawInput.envelopeVersion !== INVENTORY_RECONCILIATION_ENVELOPE_VERSION) {
    collector.add(
      ReconciliationEnvelopeFindingCode.UnsupportedEnvelopeVersion,
      'critical',
      'INCONSISTENT',
      'envelopeVersion',
      [],
      `Unsupported envelopeVersion; expected "${INVENTORY_RECONCILIATION_ENVELOPE_VERSION}".`,
    );
  }

  const envelopeId = validateSafeId(rawInput.envelopeId);
  if (!envelopeId) {
    collector.add(
      ReconciliationEnvelopeFindingCode.InvalidIdentifier,
      'critical',
      'INCONSISTENT',
      'envelopeId',
      [],
      'Invalid or missing envelopeId.',
    );
  }

  const dims: {
    tenantIdentity: ReconciliationEnvelopeClassification;
    warehouseIdentity: ReconciliationEnvelopeClassification;
    productIdentity: ReconciliationEnvelopeClassification;
    batchIdentity: ReconciliationEnvelopeClassification;
    quantityAndUnit: ReconciliationEnvelopeClassification;
    custodyConsistency: ReconciliationEnvelopeClassification;
    valuationCoverage: ReconciliationEnvelopeClassification;
    snapshotFreshness: ReconciliationEnvelopeClassification;
    sourceVersioning: ReconciliationEnvelopeClassification;
  } = defaultDimensions('CONSISTENT');

  // 2. Fail-Closed Tenant Context & Identity
  const envelopeTenantId = validateSafeId(rawInput.tenantId) as TenantId | null;
  if (!envelopeTenantId) {
    collector.add(
      ReconciliationEnvelopeFindingCode.InvalidIdentifier,
      'critical',
      'INCONSISTENT',
      'tenantId',
      [],
      'Invalid or missing envelope tenantId.',
    );
    dims.tenantIdentity = 'INCONSISTENT';
  }

  const tc = options.tenantContext;
  if (!tc) {
    collector.add(
      ReconciliationEnvelopeFindingCode.MissingTenantContext,
      'critical',
      'INCONSISTENT',
      'options.tenantContext',
      [],
      'Verified TenantContext is required (fail-closed).',
    );
    dims.tenantIdentity = 'INCONSISTENT';
  } else if (tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped') {
    collector.add(
      ReconciliationEnvelopeFindingCode.UntrustedTenantContext,
      'critical',
      'INCONSISTENT',
      'options.tenantContext',
      [],
      'TenantContext must originate from auth_token with strict_row_scoped isolation.',
    );
    dims.tenantIdentity = 'INCONSISTENT';
  } else if (envelopeTenantId && tc.tenantId !== envelopeTenantId) {
    collector.add(
      ReconciliationEnvelopeFindingCode.TenantMismatch,
      'critical',
      'INCONSISTENT',
      'tenantId',
      [],
      `Envelope tenantId "${envelopeTenantId}" does not match verified TenantContext "${tc.tenantId}".`,
    );
    dims.tenantIdentity = 'INCONSISTENT';
  }

  // 3. Optional Envelope Top-Level Identities
  let envelopeWarehouseId: WarehouseId | null = null;
  if (rawInput.warehouseId !== undefined && rawInput.warehouseId !== null) {
    const whRes = validateWarehouseId(rawInput.warehouseId, 'warehouseId');
    if (!whRes.valid) {
      collector.add(
        ReconciliationEnvelopeFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        'warehouseId',
        [],
        'Invalid envelope warehouseId.',
      );
      dims.warehouseIdentity = 'INCONSISTENT';
    } else {
      envelopeWarehouseId = whRes.value;
    }
  }

  const grant = options.warehouseAccessGrant;
  if (options.requireExplicitWarehouseScope === true && !envelopeWarehouseId) {
    collector.add(
      ReconciliationEnvelopeFindingCode.WarehouseAccessUnavailable,
      'error',
      'UNSUPPORTED',
      'warehouseId',
      [],
      'Explicit warehouseId is required when requireExplicitWarehouseScope is enabled.',
    );
    dims.warehouseIdentity = maxClassification(dims.warehouseIdentity, 'UNSUPPORTED');
  }
  if (grant !== undefined && grant !== null) {
    if (tc && grant.tenantId !== tc.tenantId) {
      collector.add(
        ReconciliationEnvelopeFindingCode.TenantMismatch,
        'critical',
        'INCONSISTENT',
        'options.warehouseAccessGrant.tenantId',
        [],
        'WarehouseAccessGrant tenantId does not match verified TenantContext.',
      );
      dims.tenantIdentity = 'INCONSISTENT';
    }
    if (grant.status === 'unavailable') {
      if (envelopeWarehouseId) {
        collector.add(
          ReconciliationEnvelopeFindingCode.WarehouseAccessUnavailable,
          'critical',
          'INCONSISTENT',
          'warehouseId',
          [],
          'Warehouse access grants are unavailable; cannot authorize scoped warehouse (MW-GAP-10).',
        );
        dims.warehouseIdentity = 'INCONSISTENT';
      }
    } else if (
      grant.status === 'explicit_allowlist' &&
      envelopeWarehouseId &&
      !grant.allowedWarehouseIds.includes(envelopeWarehouseId)
    ) {
      collector.add(
        ReconciliationEnvelopeFindingCode.WarehouseAccessDenied,
        'critical',
        'INCONSISTENT',
        'warehouseId',
        [],
        `Warehouse "${envelopeWarehouseId}" is not authorized by the supplied WarehouseAccessGrant (MW-GAP-10).`,
      );
      dims.warehouseIdentity = 'INCONSISTENT';
    }
  }

  const envelopeProductId =
    rawInput.productId === undefined || rawInput.productId === null
      ? null
      : (validateSafeId(rawInput.productId) as ProductId | null);
  if (rawInput.productId !== undefined && rawInput.productId !== null && !envelopeProductId) {
    collector.add(
      ReconciliationEnvelopeFindingCode.InvalidIdentifier,
      'error',
      'INCONSISTENT',
      'productId',
      [],
      'Invalid envelope productId.',
    );
    dims.productIdentity = 'INCONSISTENT';
  }

  let envelopeBatchId: BatchId | null = null;
  if (rawInput.batchId !== undefined && rawInput.batchId !== null) {
    const bRes = validateBatchIdentifierStrict(rawInput.batchId, 'batchId');
    if (!bRes.valid) {
      collector.add(
        ReconciliationEnvelopeFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        'batchId',
        [],
        'Invalid envelope batchId.',
      );
      dims.batchIdentity = 'INCONSISTENT';
    } else {
      envelopeBatchId = bRes.value as BatchId;
    }
  }

  const envelopeUnitId =
    rawInput.unitId === undefined || rawInput.unitId === null
      ? null
      : (validateSafeId(rawInput.unitId) as UnitId | null);
  if (rawInput.unitId !== undefined && rawInput.unitId !== null && !envelopeUnitId) {
    collector.add(
      ReconciliationEnvelopeFindingCode.InvalidIdentifier,
      'error',
      'INCONSISTENT',
      'unitId',
      [],
      'Invalid envelope unitId.',
    );
    dims.quantityAndUnit = 'INCONSISTENT';
  }

  // 4. Preserve Raw Source Slices (Zero Mutation)
  const distSlice = isPlainObject(rawInput.distributionEvidence)
    ? (deepCloneSafe(rawInput.distributionEvidence) as unknown as RawDistributionEvidenceSlice)
    : null;
  const intelSlice = isPlainObject(rawInput.intelligenceEvidence)
    ? (deepCloneSafe(rawInput.intelligenceEvidence) as unknown as RawIntelligenceEvidenceSlice)
    : null;
  const valSlice = isPlainObject(rawInput.valuationEvidence)
    ? (deepCloneSafe(rawInput.valuationEvidence) as unknown as RawValuationEvidenceSlice)
    : null;

  const requireAll = options.requireAllThreeDomains !== false;

  if (requireAll && !distSlice) {
    collector.add(
      ReconciliationEnvelopeFindingCode.MissingInventoryEvidence,
      'warning',
      'INCOMPLETE',
      'distributionEvidence',
      [IntegrationSourceDomain.P37Distribution],
      'P3.7 distribution/custody evidence slice is missing.',
    );
    dims.custodyConsistency = maxClassification(dims.custodyConsistency, 'INCOMPLETE');
  }
  if (requireAll && !intelSlice) {
    collector.add(
      ReconciliationEnvelopeFindingCode.MissingIntelligenceEvidence,
      'warning',
      'INCOMPLETE',
      'intelligenceEvidence',
      [IntegrationSourceDomain.P38Intelligence],
      'P3.8 inventory intelligence evidence slice is missing.',
    );
    dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'INCOMPLETE');
  }
  if (requireAll && !valSlice) {
    collector.add(
      ReconciliationEnvelopeFindingCode.MissingValuationEvidence,
      'warning',
      'INCOMPLETE',
      'valuationEvidence',
      [IntegrationSourceDomain.P39CostIntelligence],
      'P3.9 valuation/cost evidence slice is missing; missing valuation is NOT zero cost.',
    );
    dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
  }

  // 5. Provenance, Versioning, Freshness & Duplicate Detection Helper
  const seenSourceRefs = new Map<string, string>(); // sourceRefId -> schemaVersion|snapshotId
  const refTimeParsed =
    options.referenceTime !== undefined && options.referenceTime !== null
      ? parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime')
      : null;

  const validateProvenance = (
    rawProv: unknown,
    domain: IntegrationSourceDomain,
    allowedVersions: readonly string[],
    fieldPrefix: string,
  ): NormalizedProvenanceMeta | null => {
    if (!isPlainObject(rawProv)) {
      collector.add(
        ReconciliationEnvelopeFindingCode.MalformedInput,
        'error',
        'INCONSISTENT',
        fieldPrefix,
        [domain],
        `${fieldPrefix} must be a plain object.`,
      );
      dims.sourceVersioning = 'INCONSISTENT';
      return null;
    }

    const sourceRefId = validateSafeId(rawProv.sourceRefId);
    const schemaVersion = validateSafeId(rawProv.schemaVersion);
    if (!sourceRefId || !schemaVersion) {
      collector.add(
        ReconciliationEnvelopeFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        fieldPrefix,
        [domain],
        `${fieldPrefix} requires valid sourceRefId and schemaVersion.`,
      );
      dims.sourceVersioning = 'INCONSISTENT';
      return null;
    }

    if (!allowedVersions.includes(schemaVersion)) {
      collector.add(
        ReconciliationEnvelopeFindingCode.UnsupportedSourceVersion,
        'error',
        'INCONSISTENT',
        `${fieldPrefix}.schemaVersion`,
        [domain],
        `Unsupported source schemaVersion "${schemaVersion}" for ${domain}.`,
      );
      dims.sourceVersioning = 'INCONSISTENT';
    }

    const snapshotId =
      rawProv.snapshotId === undefined || rawProv.snapshotId === null
        ? null
        : validateSafeText(rawProv.snapshotId, 128);
    if (!snapshotId) {
      collector.add(
        ReconciliationEnvelopeFindingCode.IncompleteSnapshotMetadata,
        'warning',
        'INCOMPLETE',
        `${fieldPrefix}.snapshotId`,
        [domain],
        `${fieldPrefix} lacks snapshotId metadata.`,
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'INCOMPLETE');
    }

    const isComplete =
      typeof rawProv.isComplete === 'boolean' ? rawProv.isComplete : null;
    if (isComplete === false) {
      collector.add(
        ReconciliationEnvelopeFindingCode.IncompleteSnapshotMetadata,
        'warning',
        'INCOMPLETE',
        `${fieldPrefix}.isComplete`,
        [domain],
        `${fieldPrefix} reports an incomplete snapshot.`,
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'INCOMPLETE');
    }

    const verified = rawProv.verified === true;
    if (!verified) {
      collector.add(
        ReconciliationEnvelopeFindingCode.UnverifiedSourceEvidence,
        'warning',
        'UNVERIFIED',
        `${fieldPrefix}.verified`,
        [domain],
        `${fieldPrefix} source evidence is marked unverified.`,
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'UNVERIFIED');
    }

    // Duplicate & conflicting duplicate detection
    const signature = `${schemaVersion}|${snapshotId ?? 'NO_SNAP'}|${String(rawProv.observedAt ?? 'NO_TS')}`;
    const existingSig = seenSourceRefs.get(sourceRefId);
    if (existingSig !== undefined) {
      if (existingSig !== signature) {
        collector.add(
          ReconciliationEnvelopeFindingCode.ConflictingDuplicateEvidence,
          'critical',
          'INCONSISTENT',
          `${fieldPrefix}.sourceRefId`,
          [domain],
          `Duplicate sourceRefId "${sourceRefId}" has conflicting schemaVersion/snapshot/timestamp metadata.`,
        );
        dims.sourceVersioning = 'INCONSISTENT';
      } else {
        collector.add(
          ReconciliationEnvelopeFindingCode.DuplicateEvidenceRef,
          'warning',
          'INCOMPLETE',
          `${fieldPrefix}.sourceRefId`,
          [domain],
          `Duplicate sourceRefId "${sourceRefId}" detected in envelope.`,
        );
        dims.sourceVersioning = maxClassification(dims.sourceVersioning, 'INCOMPLETE');
      }
    } else {
      seenSourceRefs.set(sourceRefId, signature);
    }

    // Timestamp & Freshness (zero Date.now())
    let observedAt: NormalizedTimestamp | null = null;
    let freshness: FreshnessStatus = 'MISSING_TIMESTAMP';
    if (rawProv.observedAt !== undefined && rawProv.observedAt !== null) {
      const ts = parseStrictIsoTimestamp(rawProv.observedAt, `${fieldPrefix}.observedAt`);
      if (!ts.valid) {
        collector.add(
          ReconciliationEnvelopeFindingCode.InvalidTimestamp,
          'error',
          'INCONSISTENT',
          `${fieldPrefix}.observedAt`,
          [domain],
          `Invalid ISO-8601 observedAt timestamp on ${fieldPrefix}.`,
        );
        dims.snapshotFreshness = 'INCONSISTENT';
      } else {
        observedAt = ts.value;
        if (!refTimeParsed) {
          freshness = 'UNVERIFIED_NO_REFERENCE_TIME';
          collector.add(
            ReconciliationEnvelopeFindingCode.UnverifiedReferenceTime,
            'warning',
            'UNVERIFIED',
            `${fieldPrefix}.observedAt`,
            [domain],
            `Cannot verify freshness for ${fieldPrefix} without options.referenceTime.`,
          );
          dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'UNVERIFIED');
        } else if (!refTimeParsed.valid || typeof options.maxAgeMs !== 'number' || !Number.isFinite(options.maxAgeMs) || options.maxAgeMs < 0) {
          freshness = 'UNVERIFIED_NO_REFERENCE_TIME';
          collector.add(
            ReconciliationEnvelopeFindingCode.InvalidTimestamp,
            'error',
            'INCONSISTENT',
            'options.referenceTime',
            [domain],
            'Invalid options.referenceTime or options.maxAgeMs.',
          );
          dims.snapshotFreshness = 'INCONSISTENT';
        } else if (observedAt.epochMs > refTimeParsed.value.epochMs) {
          freshness = 'FUTURE_DATED';
          collector.add(
            ReconciliationEnvelopeFindingCode.FutureDatedEvidence,
            'error',
            'INCONSISTENT',
            `${fieldPrefix}.observedAt`,
            [domain],
            `${fieldPrefix}.observedAt is in the future relative to referenceTime.`,
          );
          dims.snapshotFreshness = 'INCONSISTENT';
        } else if (refTimeParsed.value.epochMs - observedAt.epochMs > options.maxAgeMs) {
          freshness = 'STALE';
          collector.add(
            ReconciliationEnvelopeFindingCode.StaleSnapshotEvidence,
            'warning',
            'UNVERIFIED',
            `${fieldPrefix}.observedAt`,
            [domain],
            `${fieldPrefix}.observedAt exceeds maxAgeMs relative to referenceTime.`,
          );
          dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'UNVERIFIED');
        } else {
          freshness = 'FRESH';
        }
      }
    } else {
      collector.add(
        ReconciliationEnvelopeFindingCode.IncompleteSnapshotMetadata,
        'warning',
        'INCOMPLETE',
        `${fieldPrefix}.observedAt`,
        [domain],
        `${fieldPrefix} lacks observedAt timestamp metadata.`,
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'INCOMPLETE');
    }

    return {
      sourceRefId,
      schemaVersion,
      snapshotId,
      observedAt,
      isComplete,
      verified,
      freshness,
    };
  };

  const distProv = distSlice
    ? validateProvenance(
        distSlice.provenance,
        IntegrationSourceDomain.P37Distribution,
        SUPPORTED_RECONCILIATION_SOURCE_VERSIONS.distribution,
        'distributionEvidence.provenance',
      )
    : null;
  const intelProv = intelSlice
    ? validateProvenance(
        intelSlice.provenance,
        IntegrationSourceDomain.P38Intelligence,
        SUPPORTED_RECONCILIATION_SOURCE_VERSIONS.intelligence,
        'intelligenceEvidence.provenance',
      )
    : null;
  const valProv = valSlice
    ? validateProvenance(
        valSlice.provenance,
        IntegrationSourceDomain.P39CostIntelligence,
        SUPPORTED_RECONCILIATION_SOURCE_VERSIONS.valuation,
        'valuationEvidence.provenance',
      )
    : null;

  // Explicit duplicateEvidenceEntries check
  if (Array.isArray(rawInput.duplicateEvidenceEntries)) {
    for (let i = 0; i < rawInput.duplicateEvidenceEntries.length; i += 1) {
      validateProvenance(
        rawInput.duplicateEvidenceEntries[i],
        IntegrationSourceDomain.P37Distribution,
        [
          ...SUPPORTED_RECONCILIATION_SOURCE_VERSIONS.distribution,
          ...SUPPORTED_RECONCILIATION_SOURCE_VERSIONS.intelligence,
          ...SUPPORTED_RECONCILIATION_SOURCE_VERSIONS.valuation,
        ],
        `duplicateEvidenceEntries[${i}]`,
      );
    }
  }

  // Detect conflicting schema major versions inside same domain family (e.g., if provenance declared conflicting versions)
  if (distSlice && intelSlice && distProv && intelProv && distProv.schemaVersion === intelProv.schemaVersion) {
    collector.add(
      ReconciliationEnvelopeFindingCode.ConflictingSourceVersions,
      'critical',
      'INCONSISTENT',
      'provenance.schemaVersion',
      [IntegrationSourceDomain.P37Distribution, IntegrationSourceDomain.P38Intelligence],
      'Distribution and intelligence slices unexpectedly share identical schemaVersion.',
    );
    dims.sourceVersioning = 'INCONSISTENT';
  }

  // 6. Cross-Domain Identity Consistency (Tenant, Warehouse, Product, Batch)
  const checkIdentityMatch = <T extends string>(
    label: string,
    values: { domain: IntegrationSourceDomain; value: T | null | undefined }[],
    findingCode: ReconciliationEnvelopeFindingCode,
    dimKey: 'tenantIdentity' | 'warehouseIdentity' | 'productIdentity' | 'batchIdentity',
  ): void => {
    const present = values.filter(
      (entry): entry is { domain: IntegrationSourceDomain; value: T } =>
        entry.value !== undefined && entry.value !== null,
    );
    if (present.length >= 2) {
      const first = present[0].value;
      for (let i = 1; i < present.length; i += 1) {
        if (present[i].value !== first) {
          collector.add(
            findingCode,
            'critical',
            'INCONSISTENT',
            label,
            [present[0].domain, present[i].domain],
            `Cross-domain ${label} mismatch: "${first}" (${present[0].domain}) vs "${present[i].value}" (${present[i].domain}).`,
          );
          dims[dimKey] = 'INCONSISTENT';
        }
      }
    } else if (values.length >= 2 && present.length < 2) {
      const msg = `${label} comparison is unsupported because fewer than two source slices expose ${label}.`;
      unsupportedComparisons.push(msg);
      collector.add(
        ReconciliationEnvelopeFindingCode.UnsupportedComparison,
        'info',
        'UNSUPPORTED',
        label,
        values.map((v) => v.domain),
        msg,
      );
      dims[dimKey] = maxClassification(dims[dimKey], 'UNSUPPORTED');
    }
  };

  const tenantEntries: { domain: IntegrationSourceDomain; value: string | null | undefined }[] = [];
  if (envelopeTenantId) {
    tenantEntries.push({ domain: IntegrationSourceDomain.P37Distribution, value: envelopeTenantId });
  }
  if (distSlice) {
    tenantEntries.push({ domain: IntegrationSourceDomain.P37Distribution, value: distSlice.tenantId });
  }
  if (intelSlice) {
    tenantEntries.push({ domain: IntegrationSourceDomain.P38Intelligence, value: intelSlice.tenantId });
  }
  if (valSlice) {
    tenantEntries.push({ domain: IntegrationSourceDomain.P39CostIntelligence, value: valSlice.tenantId });
  }
  // Direct check against envelopeTenantId across all slices
  if (envelopeTenantId) {
    for (const item of tenantEntries) {
      if (item.value && item.value !== envelopeTenantId) {
        collector.add(
          ReconciliationEnvelopeFindingCode.TenantMismatch,
          'critical',
          'INCONSISTENT',
          'tenantId',
          [item.domain],
          `Source slice tenantId "${item.value}" (${item.domain}) does not match envelope tenantId "${envelopeTenantId}".`,
        );
        dims.tenantIdentity = 'INCONSISTENT';
      }
    }
  }

  checkIdentityMatch(
    'warehouseId',
    [
      ...(distSlice ? [{ domain: IntegrationSourceDomain.P37Distribution, value: distSlice.warehouseId }] : []),
      ...(intelSlice ? [{ domain: IntegrationSourceDomain.P38Intelligence, value: intelSlice.warehouseId }] : []),
      ...(valSlice ? [{ domain: IntegrationSourceDomain.P39CostIntelligence, value: valSlice.warehouseId }] : []),
    ],
    ReconciliationEnvelopeFindingCode.WarehouseMismatch,
    'warehouseIdentity',
  );
  if (envelopeWarehouseId) {
    for (const [dom, wid] of [
      [IntegrationSourceDomain.P37Distribution, distSlice?.warehouseId],
      [IntegrationSourceDomain.P38Intelligence, intelSlice?.warehouseId],
      [IntegrationSourceDomain.P39CostIntelligence, valSlice?.warehouseId],
    ] as const) {
      if (wid && wid !== envelopeWarehouseId) {
        collector.add(
          ReconciliationEnvelopeFindingCode.WarehouseMismatch,
          'critical',
          'INCONSISTENT',
          'warehouseId',
          [dom],
          `Source slice warehouseId "${wid}" (${dom}) conflicts with envelope warehouseId "${envelopeWarehouseId}".`,
        );
        dims.warehouseIdentity = 'INCONSISTENT';
      }
    }
  }

  checkIdentityMatch(
    'productId',
    [
      ...(distSlice ? [{ domain: IntegrationSourceDomain.P37Distribution, value: distSlice.productId }] : []),
      ...(intelSlice ? [{ domain: IntegrationSourceDomain.P38Intelligence, value: intelSlice.productId }] : []),
      ...(valSlice ? [{ domain: IntegrationSourceDomain.P39CostIntelligence, value: valSlice.productId }] : []),
    ],
    ReconciliationEnvelopeFindingCode.ProductMismatch,
    'productIdentity',
  );

  checkIdentityMatch(
    'batchId',
    [
      ...(distSlice ? [{ domain: IntegrationSourceDomain.P37Distribution, value: distSlice.batchId }] : []),
      ...(intelSlice ? [{ domain: IntegrationSourceDomain.P38Intelligence, value: intelSlice.batchId }] : []),
      ...(valSlice ? [{ domain: IntegrationSourceDomain.P39CostIntelligence, value: valSlice.batchId }] : []),
    ],
    ReconciliationEnvelopeFindingCode.BatchMismatch,
    'batchIdentity',
  );

  // 7. Unit & Exact BigInt Quantity Consistency
  const unitEntries = [
    ...(distSlice && distSlice.unitId ? [{ domain: IntegrationSourceDomain.P37Distribution, unitId: distSlice.unitId }] : []),
    ...(intelSlice && intelSlice.unitId ? [{ domain: IntegrationSourceDomain.P38Intelligence, unitId: intelSlice.unitId }] : []),
    ...(valSlice && valSlice.unitId ? [{ domain: IntegrationSourceDomain.P39CostIntelligence, unitId: valSlice.unitId }] : []),
  ];
  if (unitEntries.length >= 2) {
    const firstUnit = unitEntries[0].unitId;
    for (let i = 1; i < unitEntries.length; i += 1) {
      if (unitEntries[i].unitId !== firstUnit) {
        collector.add(
          ReconciliationEnvelopeFindingCode.UnitMismatch,
          'critical',
          'INCONSISTENT',
          'unitId',
          [unitEntries[0].domain, unitEntries[i].domain],
          `Unit mismatch without authorized conversion rule: "${firstUnit}" vs "${unitEntries[i].unitId}".`,
        );
        dims.quantityAndUnit = 'INCONSISTENT';
      }
    }
  } else if (unitEntries.length < 2) {
    const msg = 'unitId comparison is unsupported because fewer than two source slices specify unitId.';
    unsupportedComparisons.push(msg);
    collector.add(
      ReconciliationEnvelopeFindingCode.UnsupportedComparison,
      'info',
      'UNSUPPORTED',
      'unitId',
      unitEntries.map((u) => u.domain),
      msg,
    );
    dims.quantityAndUnit = maxClassification(dims.quantityAndUnit, 'UNSUPPORTED');
  }

  let distQty: bigint | null = null;
  if (distSlice && distSlice.custodyTotalQtyScaled !== undefined && distSlice.custodyTotalQtyScaled !== null) {
    const q = parseScaledQtyExact(distSlice.custodyTotalQtyScaled);
    if (!q.ok) {
      collector.add(
        ReconciliationEnvelopeFindingCode.InvalidQuantityValue,
        'error',
        'INCONSISTENT',
        'distributionEvidence.custodyTotalQtyScaled',
        [IntegrationSourceDomain.P37Distribution],
        q.reason,
      );
      dims.quantityAndUnit = 'INCONSISTENT';
    } else {
      distQty = q.value;
    }
  }

  let intelTotalQty: bigint | null = null;
  if (intelSlice && (intelSlice.availableQtyScaled !== undefined || intelSlice.reservedQtyScaled !== undefined)) {
    const aRaw = intelSlice.availableQtyScaled;
    const rRaw = intelSlice.reservedQtyScaled;
    let aVal = 0n;
    let rVal = 0n;
    let valid = false;
    if (aRaw !== undefined && aRaw !== null) {
      const qa = parseScaledQtyExact(aRaw);
      if (!qa.ok) {
        collector.add(
          ReconciliationEnvelopeFindingCode.InvalidQuantityValue,
          'error',
          'INCONSISTENT',
          'intelligenceEvidence.availableQtyScaled',
          [IntegrationSourceDomain.P38Intelligence],
          qa.reason,
        );
        dims.quantityAndUnit = 'INCONSISTENT';
      } else {
        aVal = qa.value;
        valid = true;
      }
    }
    if (rRaw !== undefined && rRaw !== null) {
      const qr = parseScaledQtyExact(rRaw);
      if (!qr.ok) {
        collector.add(
          ReconciliationEnvelopeFindingCode.InvalidQuantityValue,
          'error',
          'INCONSISTENT',
          'intelligenceEvidence.reservedQtyScaled',
          [IntegrationSourceDomain.P38Intelligence],
          qr.reason,
        );
        dims.quantityAndUnit = 'INCONSISTENT';
      } else {
        rVal = qr.value;
        valid = true;
      }
    }
    if (valid) intelTotalQty = aVal + rVal;
  }

  let valPhysQty: bigint | null = null;
  let valValuedQty: bigint | null = null;
  let valUnvaluedQty: bigint | null = null;

  if (valSlice) {
    if (valSlice.valuedQtyScaled !== undefined && valSlice.valuedQtyScaled !== null) {
      const q = parseScaledQtyExact(valSlice.valuedQtyScaled);
      if (!q.ok) {
        collector.add(
          ReconciliationEnvelopeFindingCode.InvalidQuantityValue,
          'error',
          'INCONSISTENT',
          'valuationEvidence.valuedQtyScaled',
          [IntegrationSourceDomain.P39CostIntelligence],
          q.reason,
        );
        dims.valuationCoverage = 'INCONSISTENT';
      } else {
        valValuedQty = q.value;
      }
    }
    if (valSlice.unvaluedQtyScaled !== undefined && valSlice.unvaluedQtyScaled !== null) {
      const q = parseScaledQtyExact(valSlice.unvaluedQtyScaled);
      if (!q.ok) {
        collector.add(
          ReconciliationEnvelopeFindingCode.InvalidQuantityValue,
          'error',
          'INCONSISTENT',
          'valuationEvidence.unvaluedQtyScaled',
          [IntegrationSourceDomain.P39CostIntelligence],
          q.reason,
        );
        dims.valuationCoverage = 'INCONSISTENT';
      } else {
        valUnvaluedQty = q.value;
      }
    }
    if (valSlice.physicalQtyScaled !== undefined && valSlice.physicalQtyScaled !== null) {
      const q = parseScaledQtyExact(valSlice.physicalQtyScaled);
      if (!q.ok) {
        collector.add(
          ReconciliationEnvelopeFindingCode.InvalidQuantityValue,
          'error',
          'INCONSISTENT',
          'valuationEvidence.physicalQtyScaled',
          [IntegrationSourceDomain.P39CostIntelligence],
          q.reason,
        );
        dims.quantityAndUnit = 'INCONSISTENT';
      } else {
        valPhysQty = q.value;
      }
    }
  }

  // Compare exact quantities across available domains (scale = QUANTITY_SCALE = 1000)
  const qtyPoints: { domain: IntegrationSourceDomain; qty: bigint }[] = [];
  if (distQty !== null) qtyPoints.push({ domain: IntegrationSourceDomain.P37Distribution, qty: distQty });
  if (intelTotalQty !== null) qtyPoints.push({ domain: IntegrationSourceDomain.P38Intelligence, qty: intelTotalQty });
  if (valPhysQty !== null) qtyPoints.push({ domain: IntegrationSourceDomain.P39CostIntelligence, qty: valPhysQty });

  if (qtyPoints.length >= 2) {
    const base = qtyPoints[0];
    for (let i = 1; i < qtyPoints.length; i += 1) {
      if (qtyPoints[i].qty !== base.qty) {
        collector.add(
          ReconciliationEnvelopeFindingCode.QuantityMismatch,
          'critical',
          'INCONSISTENT',
          'quantity',
          [base.domain, qtyPoints[i].domain],
          `Exact scaled quantity mismatch (scale=${QUANTITY_SCALE}): ${base.qty.toString()} (${base.domain}) vs ${qtyPoints[i].qty.toString()} (${qtyPoints[i].domain}).`,
        );
        dims.quantityAndUnit = 'INCONSISTENT';
      }
    }
  }

  // 8. Custody / Distribution Consistency
  if (distSlice) {
    if (distSlice.reportStatus === 'blocked_security_or_invalid_input') {
      collector.add(
        ReconciliationEnvelopeFindingCode.CustodyInconsistency,
        'critical',
        'INCONSISTENT',
        'distributionEvidence.reportStatus',
        [IntegrationSourceDomain.P37Distribution],
        'P3.7.12 report is blocked_security_or_invalid_input.',
      );
      dims.custodyConsistency = 'INCONSISTENT';
    } else if (
      distSlice.reportStatus === 'discrepancies_detected' ||
      !distSlice.conservationVerified ||
      distSlice.unresolvedDiscrepancyCount > 0 ||
      distSlice.custodyLocationState === 'CONFLICTING'
    ) {
      collector.add(
        ReconciliationEnvelopeFindingCode.CustodyInconsistency,
        'error',
        'INCONSISTENT',
        'distributionEvidence.custody',
        [IntegrationSourceDomain.P37Distribution],
        'Distribution custody/conservation discrepancy detected.',
      );
      dims.custodyConsistency = 'INCONSISTENT';
    } else if (distSlice.custodyLocationState === 'UNAVAILABLE') {
      const msg = 'Custody location comparison is unsupported because distribution custody location is unavailable.';
      unsupportedComparisons.push(msg);
      collector.add(
        ReconciliationEnvelopeFindingCode.UnsupportedComparison,
        'info',
        'UNSUPPORTED',
        'distributionEvidence.custodyLocationState',
        [IntegrationSourceDomain.P37Distribution],
        msg,
      );
      dims.custodyConsistency = maxClassification(dims.custodyConsistency, 'UNSUPPORTED');
    }
  }

  // 9. P3.8 Quality Status Reflection
  if (intelSlice) {
    if (intelSlice.qualityStatus === 'conflicting' || intelSlice.qualityStatus === 'invalid') {
      collector.add(
        ReconciliationEnvelopeFindingCode.CustodyInconsistency,
        'error',
        'INCONSISTENT',
        'intelligenceEvidence.qualityStatus',
        [IntegrationSourceDomain.P38Intelligence],
        `P3.8 intelligence reports qualityStatus="${intelSlice.qualityStatus}".`,
      );
      dims.snapshotFreshness = 'INCONSISTENT';
    } else if (intelSlice.qualityStatus === 'partial' || !intelSlice.isComplete) {
      collector.add(
        ReconciliationEnvelopeFindingCode.IncompleteSnapshotMetadata,
        'warning',
        'INCOMPLETE',
        'intelligenceEvidence.qualityStatus',
        [IntegrationSourceDomain.P38Intelligence],
        'P3.8 intelligence evidence is partial or incomplete.',
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'INCOMPLETE');
    } else if (intelSlice.qualityStatus === 'unavailable') {
      collector.add(
        ReconciliationEnvelopeFindingCode.UnverifiedSourceEvidence,
        'warning',
        'UNVERIFIED',
        'intelligenceEvidence.qualityStatus',
        [IntegrationSourceDomain.P38Intelligence],
        'P3.8 intelligence evidence is unavailable.',
      );
      dims.snapshotFreshness = maxClassification(dims.snapshotFreshness, 'UNVERIFIED');
    }
  }

  // 10. Valuation Coverage, Missing vs Zero, Currency & FIFO vs FEFO Guards
  if (valSlice) {
    if (valSlice.currency !== undefined && valSlice.currency !== null && valSlice.currency !== SUPPORTED_COST_CURRENCY) {
      collector.add(
        ReconciliationEnvelopeFindingCode.UnsupportedCurrency,
        'error',
        'INCONSISTENT',
        'valuationEvidence.currency',
        [IntegrationSourceDomain.P39CostIntelligence],
        `Unsupported currency "${valSlice.currency}"; expected "${SUPPORTED_COST_CURRENCY}".`,
      );
      dims.valuationCoverage = 'INCONSISTENT';
    }

    if (valSlice.zeroCostAssignedToUnvaluedStock === true) {
      collector.add(
        ReconciliationEnvelopeFindingCode.MissingValuationCoercedToZero,
        'critical',
        'INCONSISTENT',
        'valuationEvidence.zeroCostAssignedToUnvaluedStock',
        [IntegrationSourceDomain.P39CostIntelligence],
        'Missing valuation must NEVER be assigned zero cost.',
      );
      dims.valuationCoverage = 'INCONSISTENT';
    }

    if (valSlice.treatedAsPhysicalFefo === true) {
      collector.add(
        ReconciliationEnvelopeFindingCode.FifoFefoConflationDetected,
        'critical',
        'INCONSISTENT',
        'valuationEvidence.treatedAsPhysicalFefo',
        [IntegrationSourceDomain.P39CostIntelligence, IntegrationSourceDomain.P34BatchFefo],
        'Financial costing method (FIFO/MWA/SPECIFIC) must NEVER be conflated with physical FEFO.',
      );
      dims.valuationCoverage = 'INCONSISTENT';
    }

    if (valSlice.totalValuedPaisa !== undefined && valSlice.totalValuedPaisa !== null) {
      const m = parsePaisaExact(valSlice.totalValuedPaisa);
      if (!m.ok) {
        collector.add(
          m.overflow
            ? ReconciliationEnvelopeFindingCode.MonetaryOverflow
            : ReconciliationEnvelopeFindingCode.InvalidMonetaryValue,
          'error',
          'INCONSISTENT',
          'valuationEvidence.totalValuedPaisa',
          [IntegrationSourceDomain.P39CostIntelligence],
          m.reason,
        );
        dims.valuationCoverage = 'INCONSISTENT';
      }
    }

    if (valSlice.coverageStatus === 'PARTIAL') {
      collector.add(
        ReconciliationEnvelopeFindingCode.PartialValuationCoverage,
        'warning',
        'INCOMPLETE',
        'valuationEvidence.coverageStatus',
        [IntegrationSourceDomain.P39CostIntelligence],
        'Inventory is only partially valued; missing cost evidence is preserved (not zeroed).',
      );
      dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
    } else if (valSlice.coverageStatus === 'UNVALUED') {
      collector.add(
        ReconciliationEnvelopeFindingCode.ExplicitUnvaluedStock,
        'warning',
        'INCOMPLETE',
        'valuationEvidence.coverageStatus',
        [IntegrationSourceDomain.P39CostIntelligence],
        'Stock is explicitly unvalued (no zero-cost substitution).',
      );
      dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
    } else if (valSlice.coverageStatus === 'UNAVAILABLE') {
      collector.add(
        ReconciliationEnvelopeFindingCode.MissingValuationEvidence,
        'warning',
        'INCOMPLETE',
        'valuationEvidence.coverageStatus',
        [IntegrationSourceDomain.P39CostIntelligence],
        'Valuation coverage is unavailable.',
      );
      dims.valuationCoverage = maxClassification(dims.valuationCoverage, 'INCOMPLETE');
    } else if (
      valSlice.coverageStatus === 'FULL' &&
      valUnvaluedQty !== null &&
      valUnvaluedQty > 0n
    ) {
      collector.add(
        ReconciliationEnvelopeFindingCode.PartialValuationCoverage,
        'critical',
        'INCONSISTENT',
        'valuationEvidence.unvaluedQtyScaled',
        [IntegrationSourceDomain.P39CostIntelligence],
        `Valuation claims FULL coverage but unvaluedQtyScaled is ${valUnvaluedQty.toString()} (> 0).`,
      );
      dims.valuationCoverage = 'INCONSISTENT';
    }

    if (
      valValuedQty !== null &&
      valUnvaluedQty !== null &&
      valPhysQty !== null &&
      valValuedQty + valUnvaluedQty !== valPhysQty
    ) {
      collector.add(
        ReconciliationEnvelopeFindingCode.QuantityMismatch,
        'critical',
        'INCONSISTENT',
        'valuationEvidence.quantitySum',
        [IntegrationSourceDomain.P39CostIntelligence],
        `valuedQty (${valValuedQty.toString()}) + unvaluedQty (${valUnvaluedQty.toString()}) !== physicalQty (${valPhysQty.toString()}).`,
      );
      dims.valuationCoverage = 'INCONSISTENT';
    }
  }

  // 11. Aggregate Classification via Deterministic Precedence
  let classification: ReconciliationEnvelopeClassification = 'CONSISTENT';
  for (const dimValue of Object.values(dims)) {
    classification = maxClassification(classification, dimValue);
  }
  for (let i = 0; i < collector.list.length; i += 1) {
    classification = maxClassification(classification, collector.list[i].classificationImpact);
  }

  return deepFreeze({
    ok: classification === 'CONSISTENT',
    classification,
    envelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
    envelopeId,
    tenantId: envelopeTenantId,
    warehouseId: envelopeWarehouseId,
    productId: envelopeProductId,
    batchId: envelopeBatchId,
    unitId: envelopeUnitId,
    dimensionChecks: dims,
    preservedSources: {
      distribution: distSlice,
      intelligence: intelSlice,
      valuation: valSlice,
    },
    provenance: {
      distribution: distProv,
      intelligence: intelProv,
      valuation: valProv,
    },
    domainAuthorities: INTEGRATED_DOMAIN_AUTHORITIES,
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    unsupportedComparisons,
    observations: HISTORICAL_OBSERVATIONS,
    unsupportedSourceGaps: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: INVENTORY_RECONCILIATION_ENVELOPE_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 6. Deterministic JSON Serialization Helper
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

export function serializeReconciliationEnvelopeDeterministically(value: unknown): string {
  return JSON.stringify(canonicalizeForJson(value));
}

export const ENVELOPE_MONETARY_SCALE = PAISA_PER_UNIT;
export const ENVELOPE_QUANTITY_SCALE = QUANTITY_SCALE;
export type EnvelopeCurrency = SupportedCostCurrency;
