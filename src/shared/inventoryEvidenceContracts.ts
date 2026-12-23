/**
 * P3.8.2 — Versioned Inventory Evidence Contracts & Data Quality Validators.
 *
 * Strictly pure, deterministic, isomorphic (browser & Node.js safe),
 * non-mutating, and DB-agnostic.
 *
 * AUTHORITIES REUSED:
 * - `QUANTITY_SCALE`, `AiAuthorityLevel` (`src/shared/constants.ts`)
 * - `ScaledQuantity`, `scaledQuantityToString`, `serializeScaledQuantity` (`src/shared/quantity.ts`)
 * - `parseInventoryScaledQuantity`, `MAX_INVENTORY_SCALED_QUANTITY`, `InventoryErrorCode` (`src/shared/inventory.ts`)
 * - `validateBatchIdentifierStrict`, `validateIsoDateOnly`, `BatchLifecycleStatus`, `BatchId` (`src/shared/batchInventory.ts`)
 * - `ProductId` (`src/shared/catalogue.ts`)
 * - `WarehouseId` (`src/shared/warehouse.ts`)
 * - `EvidenceCondition` (`src/shared/planningContracts.ts`)
 * - `TenantContext`, `TenantId` (`src/shared/security.ts`)
 * - `WarehouseAccessGrant` (`src/shared/securityTenantIsolationContracts.ts`)
 *
 * HARD BOUNDARIES:
 * - NOT an inventory ledger, stock balance, FEFO, reservation, availability,
 *   forecasting, demand, expiry prediction, recommendation, or valuation engine.
 * - Explicitly EXCLUDES unsupported sales, purchase, invoice, cost, valuation,
 *   COGS, supplier lead-time, and durable historical evidence categories.
 * - Zero `Date.now()`, zero DB/network/filesystem/env access, zero mutation.
 */

import {
  AiAuthorityLevel,
  QUANTITY_SCALE,
  type DomainId,
} from './constants.ts';
import {
  BatchLifecycleStatus,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import {
  InventoryErrorCode,
  parseInventoryScaledQuantity,
} from './inventory.ts';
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
// Schema Version, Limits & Supported Categories
// ---------------------------------------------------------------------------

export const INVENTORY_EVIDENCE_SCHEMA_VERSION = 'p3.8.2.v1' as const;

export const MAX_EVIDENCE_NESTING_DEPTH = 10 as const;
export const MAX_EVIDENCE_COLLECTION_SIZE = 200 as const;
export const MAX_EVIDENCE_TOTAL_NODES = 2_000 as const;
export const MAX_DATA_QUALITY_FINDINGS = 100 as const;

export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export enum EvidenceAvailabilityState {
  Present = 'PRESENT',
  Missing = 'MISSING',
  Unknown = 'UNKNOWN',
  NotProvided = 'NOT_PROVIDED',
  NotApplicable = 'NOT_APPLICABLE',
}

/**
 * Only evidence categories confirmed by P3.8.1 and existing P3.3–P3.7 contracts.
 * Sales, purchase, invoice, cost, valuation, supplier lead-time, and durable
 * historical series are explicitly excluded.
 */
export enum SupportedEvidenceCategory {
  AvailableQuantity = 'available_quantity',
  ReservedQuantity = 'reserved_quantity',
  BatchExpiry = 'batch_expiry',
  WarehouseLocation = 'warehouse_location',
  SourceFreshness = 'source_freshness',
}

export const SUPPORTED_EVIDENCE_CATEGORIES: readonly SupportedEvidenceCategory[] = Object.freeze([
  SupportedEvidenceCategory.AvailableQuantity,
  SupportedEvidenceCategory.ReservedQuantity,
  SupportedEvidenceCategory.BatchExpiry,
  SupportedEvidenceCategory.WarehouseLocation,
  SupportedEvidenceCategory.SourceFreshness,
]);

export const EXCLUDED_EVIDENCE_CATEGORIES: ReadonlySet<string> = new Set([
  'sales',
  'sales_order',
  'sales_history',
  'purchase',
  'purchase_order',
  'invoice',
  'revenue',
  'cost',
  'unit_cost',
  'selling_price',
  'price',
  'valuation',
  'cogs',
  'margin',
  'supplier_lead_time',
  'lead_time',
  'reorder_point',
  'safety_stock_history',
  'durable_history',
  'demand_forecast',
]);

// ---------------------------------------------------------------------------
// Data Quality Status, Finding Codes & Separate Assessment Dimensions
// ---------------------------------------------------------------------------

export type InventoryDataQualityStatus =
  | 'VALID'
  | 'QUALIFIED'
  | 'INSUFFICIENT_DATA'
  | 'STALE'
  | 'INVALID';

export type InventoryDataQualitySeverity = 'critical' | 'error' | 'warning' | 'info';

export type FreshnessStatus =
  | 'FRESH'
  | 'STALE'
  | 'UNVERIFIED_NO_REFERENCE_TIME'
  | 'MISSING_TIMESTAMP'
  | 'FUTURE_DATED';

export type EvidenceConfidenceBasis =
  | 'unverified_caller_supplied'
  | 'trusted_boundary_partial'
  | 'trusted_boundary_complete';

export enum InventoryEvidenceFindingCode {
  MalformedInput = 'EVID_MALFORMED_INPUT',
  UnsafeObjectStructure = 'EVID_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'EVID_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'EVID_STRUCTURE_LIMIT_EXCEEDED',
  InvalidSchemaVersion = 'EVID_INVALID_SCHEMA_VERSION',
  InvalidIdentifier = 'EVID_INVALID_IDENTIFIER',
  UntrustedTenantContext = 'EVID_UNTRUSTED_TENANT_CONTEXT',
  UnverifiableTenantIdentity = 'EVID_UNVERIFIABLE_TENANT_IDENTITY',
  CrossTenantEvidence = 'EVID_CROSS_TENANT_EVIDENCE',
  UnverifiableWarehouseReference = 'EVID_UNVERIFIABLE_WAREHOUSE_REFERENCE',
  UnauthorizedWarehouseReference = 'EVID_UNAUTHORIZED_WAREHOUSE_REFERENCE',
  UnverifiableProductReference = 'EVID_UNVERIFIABLE_PRODUCT_REFERENCE',
  UnverifiableBatchReference = 'EVID_UNVERIFIABLE_BATCH_REFERENCE',
  UnsupportedEvidenceCategory = 'EVID_UNSUPPORTED_EVIDENCE_CATEGORY',
  UnknownEvidenceCategory = 'EVID_UNKNOWN_EVIDENCE_CATEGORY',
  InvalidAvailabilityState = 'EVID_INVALID_AVAILABILITY_STATE',
  MissingValueForPresent = 'EVID_MISSING_VALUE_FOR_PRESENT',
  ValueProvidedForUnavailable = 'EVID_VALUE_PROVIDED_FOR_UNAVAILABLE',
  InvalidNotApplicableUsage = 'EVID_INVALID_NOT_APPLICABLE_USAGE',
  InvalidQuantity = 'EVID_INVALID_QUANTITY',
  NegativeQuantityForbidden = 'EVID_NEGATIVE_QUANTITY_FORBIDDEN',
  QuantityOverflow = 'EVID_QUANTITY_OVERFLOW',
  InvalidQuantityScale = 'EVID_INVALID_QUANTITY_SCALE',
  InvalidTimestamp = 'EVID_INVALID_TIMESTAMP',
  InvalidObservationWindow = 'EVID_INVALID_OBSERVATION_WINDOW',
  FutureDatedEvidence = 'EVID_FUTURE_DATED_EVIDENCE',
  StaleEvidence = 'EVID_STALE_EVIDENCE',
  FreshnessUnverifiedNoReferenceTime = 'EVID_FRESHNESS_UNVERIFIED_NO_REF_TIME',
  MissingSourceProvenance = 'EVID_MISSING_SOURCE_PROVENANCE',
  DuplicateSourceReference = 'EVID_DUPLICATE_SOURCE_REFERENCE',
  ConflictingSourceProvenance = 'EVID_CONFLICTING_SOURCE_PROVENANCE',
  ConflictingEvidenceValue = 'EVID_CONFLICTING_EVIDENCE_VALUE',
  IncompleteEvidence = 'EVID_INCOMPLETE_EVIDENCE',
  MissingEvidenceItem = 'EVID_MISSING_EVIDENCE_ITEM',
  UnknownEvidenceItem = 'EVID_UNKNOWN_EVIDENCE_ITEM',
  NotProvidedEvidenceItem = 'EVID_NOT_PROVIDED_EVIDENCE_ITEM',
  InvalidBatchExpiryPayload = 'EVID_INVALID_BATCH_EXPIRY_PAYLOAD',
  InvalidWarehouseLocationPayload = 'EVID_INVALID_WAREHOUSE_LOCATION_PAYLOAD',
  InvalidFreshnessPayload = 'EVID_INVALID_FRESHNESS_PAYLOAD',
}

export interface InventoryDataQualityFinding {
  readonly code: InventoryEvidenceFindingCode;
  readonly severity: InventoryDataQualitySeverity;
  readonly field: string;
  readonly explanation: string;
  readonly blocksDownstreamUse: boolean;
  readonly sourceRefId: string | null;
}

export interface EvidenceCompletenessSummary {
  readonly presentCount: number;
  readonly explicitZeroCount: number;
  readonly missingCount: number;
  readonly unknownCount: number;
  readonly notProvidedCount: number;
  readonly notApplicableCount: number;
  readonly totalCategories: number;
  readonly isComplete: boolean;
}

export interface EvidenceFreshnessSummary {
  readonly status: FreshnessStatus;
  readonly referenceTimeUtc: string | null;
  readonly oldestObservedAtUtc: string | null;
  readonly maxAgeMs: number | null;
  readonly isCallerTimestampTrustedProof: false;
}

export interface InventoryEvidenceNonClaims {
  readonly isInventoryAuthority: false;
  readonly isFinancialValuation: false;
  readonly isForecast: false;
  readonly isPersisted: false;
  readonly isInventoryPosted: false;
  readonly canMutateLedger: false;
  readonly warehousePostingEnabled: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const INVENTORY_EVIDENCE_NON_CLAIMS: InventoryEvidenceNonClaims = Object.freeze({
  isInventoryAuthority: false,
  isFinancialValuation: false,
  isForecast: false,
  isPersisted: false,
  isInventoryPosted: false,
  canMutateLedger: false,
  warehousePostingEnabled: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export interface InventoryDataQuality {
  readonly schemaVersion: typeof INVENTORY_EVIDENCE_SCHEMA_VERSION;
  readonly snapshotId: string | null;
  readonly status: InventoryDataQualityStatus;
  readonly severityCounts: Readonly<Record<InventoryDataQualitySeverity, number>>;
  readonly completeness: EvidenceCompletenessSummary;
  readonly freshness: EvidenceFreshnessSummary;
  readonly confidenceBasis: EvidenceConfidenceBasis;
  readonly findings: readonly InventoryDataQualityFinding[];
  readonly truncatedFindingCount: number;
  readonly isUsableDownstream: boolean;
  readonly nonClaims: InventoryEvidenceNonClaims;
}

// ---------------------------------------------------------------------------
// Exact JSON-Safe Quantity, Timestamp & Provenance Contracts
// ---------------------------------------------------------------------------

/**
 * JSON-safe exact scaled quantity representation (QUANTITY_SCALE = 1000).
 * Never uses JS floating-point `number` values.
 */
export interface NormalizedEvidenceQuantity {
  readonly scaledInteger: string;
  readonly scale: typeof QUANTITY_SCALE;
  readonly decimalString: string;
  readonly isExplicitZero: boolean;
}

export interface NormalizedTimestamp {
  /** Original raw ISO-8601 timestamp string preserved for provenance. */
  readonly raw: string;
  /** Canonical UTC ISO-8601 representation (`YYYY-MM-DDTHH:MM:SS.sssZ`). */
  readonly utc: string;
  readonly epochMs: number;
}

export interface ObservationWindow {
  readonly startDate: string;
  readonly endDate: string;
  readonly timezone: string;
}

export interface EvidenceSourceProvenance {
  readonly sourceRefId: string;
  readonly sourceSystem: string;
  readonly sourceRevision: string | null;
  readonly tenantId: TenantId;
  readonly observedAt: NormalizedTimestamp;
  readonly condition: EvidenceCondition;
  readonly isAuthoritativeClaim: false;
}

export interface BatchExpiryEvidencePayload {
  readonly batchId: BatchId;
  readonly lifecycleStatus: BatchLifecycleStatus;
  readonly expiryDate: string | null;
}

export interface WarehouseLocationEvidencePayload {
  readonly warehouseId: WarehouseId;
  readonly locationId: string | null;
}

export interface SourceFreshnessEvidencePayload {
  readonly declaredRevision: string | null;
  readonly declaredCondition: EvidenceCondition;
  readonly declaredObservedAt: NormalizedTimestamp;
}

export type EvidencePayloadByCategory = {
  readonly [SupportedEvidenceCategory.AvailableQuantity]: NormalizedEvidenceQuantity;
  readonly [SupportedEvidenceCategory.ReservedQuantity]: NormalizedEvidenceQuantity;
  readonly [SupportedEvidenceCategory.BatchExpiry]: BatchExpiryEvidencePayload;
  readonly [SupportedEvidenceCategory.WarehouseLocation]: WarehouseLocationEvidencePayload;
  readonly [SupportedEvidenceCategory.SourceFreshness]: SourceFreshnessEvidencePayload;
};

export interface NormalizedEvidenceEntry<
  TCategory extends SupportedEvidenceCategory = SupportedEvidenceCategory,
> {
  readonly category: TCategory;
  readonly availability: EvidenceAvailabilityState;
  readonly value: EvidencePayloadByCategory[TCategory] | null;
  readonly source: EvidenceSourceProvenance | null;
  readonly note: string | null;
}

export interface InventoryEvidenceSnapshot {
  readonly schemaVersion: typeof INVENTORY_EVIDENCE_SCHEMA_VERSION;
  readonly snapshotId: string;
  readonly tenantId: TenantId;
  readonly tenantIdentitySource: 'auth_token';
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly isBatchTracked: boolean;
  readonly generatedAt: NormalizedTimestamp;
  readonly observationWindow: ObservationWindow | null;
  readonly entries: readonly NormalizedEvidenceEntry[];
  readonly sourceProvenanceIndex: Readonly<Record<string, EvidenceSourceProvenance>>;
  readonly nonClaims: InventoryEvidenceNonClaims;
  readonly qualitySummaryRef: {
    readonly status: InventoryDataQualityStatus;
    readonly isComplete: boolean;
    readonly freshnessStatus: FreshnessStatus;
    readonly findingCount: number;
  };
}

// ---------------------------------------------------------------------------
// Input & Options Contracts
// ---------------------------------------------------------------------------

export interface InventoryEvidenceValidationOptions {
  /** Trusted tenant context derived outside the payload (must have source: 'auth_token'). */
  readonly trustedTenantContext?: TenantContext | null;
  /** Optional server-verified warehouse access grant (MW-GAP-10 fails closed if unavailable). */
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  /** Optional authoritative allowlist of verified product IDs for this tenant. */
  readonly verifiedProductIds?: readonly string[];
  /** Optional authoritative allowlist of verified batch IDs for this product/tenant. */
  readonly verifiedBatchIds?: readonly string[];
  /** Explicit ISO-8601 reference time for freshness and future-date checks (never Date.now()). */
  readonly referenceTime?: string | null;
  /** Maximum acceptable age in milliseconds for freshness evaluation. */
  readonly maxAgeMs?: number | null;
  /** Optional override for allowed future clock skew in milliseconds (default 0). */
  readonly allowedFutureSkewMs?: number;
  /** Optional bounding overrides. */
  readonly maxCollectionSize?: number;
  readonly maxNestingDepth?: number;
  readonly maxTotalNodes?: number;
  /** Explicit flag indicating caller's domain context (advisory only). */
  readonly domainId?: DomainId;
}

export interface InventoryEvidenceValidationResult {
  readonly ok: boolean;
  readonly snapshot: InventoryEvidenceSnapshot | null;
  readonly quality: InventoryDataQuality;
}

// ---------------------------------------------------------------------------
// Pure Internal Guards (No Getters, No Mutation, Bounded Traversal)
// ---------------------------------------------------------------------------

const STRICT_ISO_TIMESTAMP_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/;

const SAFE_TIMEZONE_RE = /^[A-Za-z0-9_+\-/]{1,64}$/;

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

interface StructureScanState {
  nodesVisited: number;
  readonly maxDepth: number;
  readonly maxCollectionSize: number;
  readonly maxTotalNodes: number;
}

function scanObjectSafety(
  value: unknown,
  path: string,
  depth: number,
  state: StructureScanState,
  findings: InventoryDataQualityFinding[],
  seen = new WeakSet<object>(),
): void {
  if (value === null || typeof value !== 'object') return;
  const obj = value as object;
  if (seen.has(obj)) {
    findings.push({
      code: InventoryEvidenceFindingCode.UnsafeObjectStructure,
      severity: 'critical',
      field: path,
      explanation: 'Cyclic object reference detected in input payload.',
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
    return;
  }
  if (depth > state.maxDepth) {
    findings.push({
      code: InventoryEvidenceFindingCode.StructureLimitExceeded,
      severity: 'critical',
      field: path,
      explanation: `Nesting depth exceeded maximum limit of ${state.maxDepth}.`,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
    return;
  }
  state.nodesVisited++;
  if (state.nodesVisited > state.maxTotalNodes) {
    findings.push({
      code: InventoryEvidenceFindingCode.StructureLimitExceeded,
      severity: 'critical',
      field: path,
      explanation: `Total node count exceeded maximum limit of ${state.maxTotalNodes}.`,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
    return;
  }
  seen.add(obj);

  if (Array.isArray(obj)) {
    if (obj.length > state.maxCollectionSize) {
      findings.push({
        code: InventoryEvidenceFindingCode.StructureLimitExceeded,
        severity: 'critical',
        field: path,
        explanation: `Array length ${obj.length} exceeded maximum limit of ${state.maxCollectionSize}.`,
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
      return;
    }
    for (let i = 0; i < obj.length; i++) {
      const desc = Object.getOwnPropertyDescriptor(obj, String(i));
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        findings.push({
          code: InventoryEvidenceFindingCode.UnsafeObjectStructure,
          severity: 'critical',
          field: `${path}[${i}]`,
          explanation: 'Accessor property (getter/setter) is forbidden on untrusted input.',
          blocksDownstreamUse: true,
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
      code: InventoryEvidenceFindingCode.UnsafeObjectStructure,
      severity: 'critical',
      field: path,
      explanation: 'Only plain JSON-like objects are accepted (class instances, Dates, Maps, Sets rejected).',
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
    return;
  }

  const keys = Object.getOwnPropertyNames(obj);
  if (keys.length > state.maxCollectionSize) {
    findings.push({
      code: InventoryEvidenceFindingCode.StructureLimitExceeded,
      severity: 'critical',
      field: path,
      explanation: `Object key count ${keys.length} exceeded maximum limit of ${state.maxCollectionSize}.`,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
    return;
  }
  for (const key of keys) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      findings.push({
        code: InventoryEvidenceFindingCode.PrototypePollutionKey,
        severity: 'critical',
        field: `${path}.${key}`,
        explanation: `Forbidden prototype-pollution key "${key}" rejected.`,
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc) continue;
    if (typeof desc.get === 'function' || typeof desc.set === 'function') {
      findings.push({
        code: InventoryEvidenceFindingCode.UnsafeObjectStructure,
        severity: 'critical',
        field: `${path}.${key}`,
        explanation: 'Accessor property (getter/setter) is forbidden on untrusted input.',
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
      continue;
    }
    scanObjectSafety(desc.value, `${path}.${key}`, depth + 1, state, findings, seen);
  }
}

// ---------------------------------------------------------------------------
// Public Pure Parsers & Serialization Boundaries
// ---------------------------------------------------------------------------

/**
 * Strictly parse and normalize an ISO-8601 timestamp with explicit timezone
 * (`Z` or `±HH:MM`) while preserving the original raw string.
 * Reuses `validateIsoDateOnly` from `src/shared/batchInventory.ts`.
 */
export function parseStrictIsoTimestamp(
  raw: unknown,
  fieldName = 'timestamp',
):
  | { readonly valid: true; readonly value: NormalizedTimestamp }
  | { readonly valid: false; readonly explanation: string } {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) {
    return { valid: false, explanation: `${fieldName} must be a non-empty ISO-8601 string with explicit timezone.` };
  }
  const match = STRICT_ISO_TIMESTAMP_RE.exec(raw);
  if (!match) {
    return {
      valid: false,
      explanation: `${fieldName} must match strict ISO-8601 format (YYYY-MM-DDTHH:MM:SS(.sss)?(Z|±HH:MM)).`,
    };
  }
  const [, datePart, hhStr, mmStr, ssStr, fracStr = '', tzPart, tzSign, tzHourStr, tzMinStr] = match;
  const dateCheck = validateIsoDateOnly(datePart, `${fieldName}.date`);
  if (!dateCheck.valid) {
    return { valid: false, explanation: `${fieldName} contains impossible calendar date "${datePart}".` };
  }
  const hh = Number(hhStr);
  const mm = Number(mmStr);
  const ss = Number(ssStr);
  if (hh > 23 || mm > 59 || ss > 59) {
    return { valid: false, explanation: `${fieldName} contains out-of-range time component.` };
  }

  let offsetMinutes = 0;
  if (tzPart !== 'Z') {
    const tzH = Number(tzHourStr);
    const tzM = Number(tzMinStr);
    if (tzH > 14 || tzM > 59 || (tzH === 14 && tzM > 0)) {
      return { valid: false, explanation: `${fieldName} contains invalid timezone offset "${tzPart}".` };
    }
    offsetMinutes = (tzH * 60 + tzM) * (tzSign === '-' ? -1 : 1);
  }

  const [y, mo, d] = datePart.split('-').map(Number);
  const ms = Number(fracStr.padEnd(3, '0'));
  const epochMs = Date.UTC(y, mo - 1, d, hh, mm, ss, ms) - offsetMinutes * 60_000;
  if (!Number.isFinite(epochMs)) {
    return { valid: false, explanation: `${fieldName} could not be converted to a finite UTC instant.` };
  }

  return {
    valid: true,
    value: Object.freeze({
      raw,
      utc: new Date(epochMs).toISOString(),
      epochMs,
    }),
  };
}

/**
 * Validate an observation window with strict calendar dates and `startDate <= endDate`.
 */
export function validateObservationWindow(
  raw: unknown,
  fieldName = 'observationWindow',
):
  | { readonly valid: true; readonly value: ObservationWindow }
  | { readonly valid: false; readonly explanation: string } {
  if (!isPlainObjectSafe(raw)) {
    return { valid: false, explanation: `${fieldName} must be a plain object.` };
  }
  const startProp = readOwnDataProp(raw, 'startDate');
  const endProp = readOwnDataProp(raw, 'endDate');
  const tzProp = readOwnDataProp(raw, 'timezone');
  if (!startProp.safe || !endProp.safe || !tzProp.safe) {
    return { valid: false, explanation: `${fieldName} contains unsafe accessor properties.` };
  }
  const startRes = validateIsoDateOnly(startProp.value, `${fieldName}.startDate`);
  if (!startRes.valid) return { valid: false, explanation: startRes.message };
  const endRes = validateIsoDateOnly(endProp.value, `${fieldName}.endDate`);
  if (!endRes.valid) return { valid: false, explanation: endRes.message };
  if (startRes.value > endRes.value) {
    return {
      valid: false,
      explanation: `${fieldName}.startDate (${startRes.value}) cannot be after endDate (${endRes.value}).`,
    };
  }
  if (typeof tzProp.value !== 'string' || !SAFE_TIMEZONE_RE.test(tzProp.value)) {
    return { valid: false, explanation: `${fieldName}.timezone must be a valid non-empty timezone identifier.` };
  }
  return {
    valid: true,
    value: Object.freeze({
      startDate: startRes.value,
      endDate: endRes.value,
      timezone: tzProp.value,
    }),
  };
}

/**
 * Validate and normalize a quantity evidence object using `parseInventoryScaledQuantity`
 * (`QUANTITY_SCALE = 1000`, rejects floats/numbers/negatives/overflow).
 */
export function normalizeEvidenceQuantity(
  raw: unknown,
  fieldName = 'quantity',
):
  | { readonly valid: true; readonly value: NormalizedEvidenceQuantity }
  | { readonly valid: false; readonly code: InventoryEvidenceFindingCode; readonly explanation: string } {
  if (!isPlainObjectSafe(raw)) {
    return {
      valid: false,
      code: InventoryEvidenceFindingCode.InvalidQuantity,
      explanation: `${fieldName} must be a plain object { scaledInteger: string, scale: 1000 } (raw numbers/floats rejected).`,
    };
  }
  const scaleProp = readOwnDataProp(raw, 'scale');
  const intProp = readOwnDataProp(raw, 'scaledInteger');
  if (!scaleProp.safe || !intProp.safe) {
    return {
      valid: false,
      code: InventoryEvidenceFindingCode.UnsafeObjectStructure,
      explanation: `${fieldName} contains unsafe accessor properties.`,
    };
  }
  if (scaleProp.value !== QUANTITY_SCALE) {
    return {
      valid: false,
      code: InventoryEvidenceFindingCode.InvalidQuantityScale,
      explanation: `${fieldName}.scale must strictly equal ${QUANTITY_SCALE}.`,
    };
  }
  const parsed = parseInventoryScaledQuantity(intProp.value, {
    allowNegative: false,
    fieldName: `${fieldName}.scaledInteger`,
  });
  if (!parsed.valid) {
    const code =
      parsed.code === InventoryErrorCode.NegativeStockForbidden
        ? InventoryEvidenceFindingCode.NegativeQuantityForbidden
        : parsed.code === InventoryErrorCode.QuantityOverflow
          ? InventoryEvidenceFindingCode.QuantityOverflow
          : InventoryEvidenceFindingCode.InvalidQuantity;
    return { valid: false, code, explanation: parsed.message };
  }
  return {
    valid: true,
    value: Object.freeze({
      scaledInteger: serializeScaledQuantity(parsed.value),
      scale: QUANTITY_SCALE,
      decimalString: scaledQuantityToString(parsed.value),
      isExplicitZero: parsed.value === 0n,
    }),
  };
}

/** Parse a normalized JSON-safe evidence quantity back to exact `ScaledQuantity` (`bigint`). */
export function parseScaledQuantityFromEvidence(
  qty: NormalizedEvidenceQuantity,
): ScaledQuantity {
  if (qty.scale !== QUANTITY_SCALE) {
    throw new RangeError(`Expected QUANTITY_SCALE=${QUANTITY_SCALE}, received ${String(qty.scale)}.`);
  }
  const res = parseInventoryScaledQuantity(qty.scaledInteger, {
    allowNegative: false,
    fieldName: 'evidence.scaledInteger',
  });
  if (!res.valid) {
    throw new RangeError(res.message);
  }
  return res.value;
}

/** Produce a strictly JSON-safe representation (zero raw BigInt values). */
export function serializeEvidenceSnapshotForJson(
  snapshot: InventoryEvidenceSnapshot,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Deterministic Finding Aggregation & Quality Builder
// ---------------------------------------------------------------------------

const SEVERITY_RANK: Readonly<Record<InventoryDataQualitySeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

const VALID_EVIDENCE_CONDITIONS: ReadonlySet<string> = new Set(Object.values(EvidenceCondition));
const VALID_BATCH_STATUSES: ReadonlySet<string> = new Set(Object.values(BatchLifecycleStatus));
const VALID_AVAILABILITY_STATES: ReadonlySet<string> = new Set(
  Object.values(EvidenceAvailabilityState),
);
const VALID_CATEGORIES: ReadonlySet<string> = new Set(SUPPORTED_EVIDENCE_CATEGORIES);

function sortAndCapFindings(
  rawFindings: readonly InventoryDataQualityFinding[],
): { readonly findings: readonly InventoryDataQualityFinding[]; readonly truncatedCount: number } {
  const dedup = new Map<string, InventoryDataQualityFinding>();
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

function buildQuality(params: {
  readonly snapshotId: string | null;
  readonly rawFindings: readonly InventoryDataQualityFinding[];
  readonly completeness: EvidenceCompletenessSummary;
  readonly freshness: EvidenceFreshnessSummary;
  readonly confidenceBasis: EvidenceConfidenceBasis;
}): InventoryDataQuality {
  const { findings, truncatedCount } = sortAndCapFindings(params.rawFindings);
  const severityCounts = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const f of params.rawFindings) {
    severityCounts[f.severity]++;
  }

  const hasInvalid = params.rawFindings.some(
    (f) =>
      f.severity === 'critical' ||
      (f.severity === 'error' &&
        f.code !== InventoryEvidenceFindingCode.StaleEvidence &&
        f.code !== InventoryEvidenceFindingCode.IncompleteEvidence &&
        f.code !== InventoryEvidenceFindingCode.MissingEvidenceItem &&
        f.code !== InventoryEvidenceFindingCode.UnknownEvidenceItem &&
        f.code !== InventoryEvidenceFindingCode.NotProvidedEvidenceItem),
  );
  const hasStale =
    params.freshness.status === 'STALE' ||
    params.rawFindings.some((f) => f.code === InventoryEvidenceFindingCode.StaleEvidence);
  const hasInsufficient =
    !params.completeness.isComplete ||
    params.completeness.missingCount > 0 ||
    params.completeness.unknownCount > 0 ||
    params.completeness.notProvidedCount > 0;
  const hasWarning = severityCounts.warning > 0 || params.freshness.status !== 'FRESH';

  // Deterministic precedence: INVALID > STALE > INSUFFICIENT_DATA > QUALIFIED > VALID
  let status: InventoryDataQualityStatus;
  if (hasInvalid) status = 'INVALID';
  else if (hasStale) status = 'STALE';
  else if (hasInsufficient) status = 'INSUFFICIENT_DATA';
  else if (hasWarning) status = 'QUALIFIED';
  else status = 'VALID';

  const hasBlockingFinding = params.rawFindings.some((f) => f.blocksDownstreamUse);
  return deepFreeze({
    schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
    snapshotId: params.snapshotId,
    status,
    severityCounts,
    completeness: params.completeness,
    freshness: params.freshness,
    confidenceBasis: params.confidenceBasis,
    findings,
    truncatedFindingCount: truncatedCount,
    isUsableDownstream: !hasBlockingFinding && status !== 'INVALID',
    nonClaims: INVENTORY_EVIDENCE_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// Primary Pure Validator & Normalizer
// ---------------------------------------------------------------------------

/**
 * Purely validate and normalize an untrusted inventory evidence snapshot payload.
 * Never mutates input, never reads system clock (`Date.now()`), never accesses
 * database/network/filesystem, and never silently substitutes missing data with zero.
 */
export function validateAndNormalizeInventoryEvidenceSnapshot(
  rawInput: unknown,
  options: InventoryEvidenceValidationOptions = {},
): InventoryEvidenceValidationResult {
  const findings: InventoryDataQualityFinding[] = [];
  const emptyCompleteness: EvidenceCompletenessSummary = {
    presentCount: 0,
    explicitZeroCount: 0,
    missingCount: 0,
    unknownCount: 0,
    notProvidedCount: 0,
    notApplicableCount: 0,
    totalCategories: SUPPORTED_EVIDENCE_CATEGORIES.length,
    isComplete: false,
  };

  let refTime: NormalizedTimestamp | null = null;
  if (options.referenceTime !== undefined && options.referenceTime !== null) {
    const rt = parseStrictIsoTimestamp(options.referenceTime, 'options.referenceTime');
    if (!rt.valid) {
      findings.push({
        code: InventoryEvidenceFindingCode.InvalidTimestamp,
        severity: 'error',
        field: 'options.referenceTime',
        explanation: rt.explanation,
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
    } else {
      refTime = rt.value;
    }
  }

  const maxAgeMs =
    typeof options.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs) && options.maxAgeMs >= 0
      ? options.maxAgeMs
      : null;
  const allowedFutureSkewMs =
    typeof options.allowedFutureSkewMs === 'number' &&
    Number.isFinite(options.allowedFutureSkewMs) &&
    options.allowedFutureSkewMs >= 0
      ? options.allowedFutureSkewMs
      : 0;

  const emptyFreshness: EvidenceFreshnessSummary = {
    status: refTime ? 'MISSING_TIMESTAMP' : 'UNVERIFIED_NO_REFERENCE_TIME',
    referenceTimeUtc: refTime?.utc ?? null,
    oldestObservedAtUtc: null,
    maxAgeMs,
    isCallerTimestampTrustedProof: false,
  };

  // 1. Structural safety scan (prototype pollution, accessors, cycles, depth/size limits)
  if (!isPlainObjectSafe(rawInput)) {
    findings.push({
      code: InventoryEvidenceFindingCode.MalformedInput,
      severity: 'critical',
      field: 'snapshot',
      explanation: 'Snapshot payload must be a plain object.',
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
    return {
      ok: false,
      snapshot: null,
      quality: buildQuality({
        snapshotId: null,
        rawFindings: findings,
        completeness: emptyCompleteness,
        freshness: emptyFreshness,
        confidenceBasis: 'unverified_caller_supplied',
      }),
    };
  }

  const scanState: StructureScanState = {
    nodesVisited: 0,
    maxDepth: options.maxNestingDepth ?? MAX_EVIDENCE_NESTING_DEPTH,
    maxCollectionSize: options.maxCollectionSize ?? MAX_EVIDENCE_COLLECTION_SIZE,
    maxTotalNodes: options.maxTotalNodes ?? MAX_EVIDENCE_TOTAL_NODES,
  };
  scanObjectSafety(rawInput, 'snapshot', 0, scanState, findings);

  if (
    findings.some(
      (f) =>
        f.code === InventoryEvidenceFindingCode.PrototypePollutionKey ||
        f.code === InventoryEvidenceFindingCode.UnsafeObjectStructure ||
        f.code === InventoryEvidenceFindingCode.StructureLimitExceeded,
    )
  ) {
    return {
      ok: false,
      snapshot: null,
      quality: buildQuality({
        snapshotId: null,
        rawFindings: findings,
        completeness: emptyCompleteness,
        freshness: emptyFreshness,
        confidenceBasis: 'unverified_caller_supplied',
      }),
    };
  }

  const raw = rawInput as Record<string, unknown>;

  // 2. Schema version & core identifiers
  const schemaVer = readOwnDataProp(raw, 'schemaVersion').value;
  if (schemaVer !== INVENTORY_EVIDENCE_SCHEMA_VERSION) {
    findings.push({
      code: InventoryEvidenceFindingCode.InvalidSchemaVersion,
      severity: 'critical',
      field: 'snapshot.schemaVersion',
      explanation: `Expected schemaVersion "${INVENTORY_EVIDENCE_SCHEMA_VERSION}".`,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  }

  const snapIdRes = validateBatchIdentifierStrict(
    readOwnDataProp(raw, 'snapshotId').value,
    'snapshot.snapshotId',
  );
  const snapshotId = snapIdRes.valid ? snapIdRes.value : null;
  if (!snapIdRes.valid) {
    findings.push({
      code: InventoryEvidenceFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'snapshot.snapshotId',
      explanation: snapIdRes.message,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  }

  // 3. Trusted tenant boundary (never trust payload tenantId alone!)
  const trustedCtx = options.trustedTenantContext ?? null;
  let trustedTenantId: TenantId | null = null;
  if (!trustedCtx) {
    findings.push({
      code: InventoryEvidenceFindingCode.UnverifiableTenantIdentity,
      severity: 'critical',
      field: 'options.trustedTenantContext',
      explanation: 'Trusted auth_token TenantContext is required; payload tenantId alone is never authoritative.',
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  } else if (trustedCtx.source !== 'auth_token') {
    findings.push({
      code: InventoryEvidenceFindingCode.UntrustedTenantContext,
      severity: 'critical',
      field: 'options.trustedTenantContext.source',
      explanation: `TenantContext source "${trustedCtx.source}" is untrusted; expected "auth_token".`,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  } else {
    const tcId = validateBatchIdentifierStrict(trustedCtx.tenantId, 'trustedTenantContext.tenantId');
    if (!tcId.valid) {
      findings.push({
        code: InventoryEvidenceFindingCode.UntrustedTenantContext,
        severity: 'critical',
        field: 'options.trustedTenantContext.tenantId',
        explanation: tcId.message,
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
    } else {
      trustedTenantId = tcId.value as TenantId;
    }
  }

  const payloadTenantRes = validateBatchIdentifierStrict(
    readOwnDataProp(raw, 'tenantId').value,
    'snapshot.tenantId',
  );
  if (!payloadTenantRes.valid) {
    findings.push({
      code: InventoryEvidenceFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'snapshot.tenantId',
      explanation: payloadTenantRes.message,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  } else if (trustedTenantId && payloadTenantRes.value !== trustedTenantId) {
    findings.push({
      code: InventoryEvidenceFindingCode.CrossTenantEvidence,
      severity: 'critical',
      field: 'snapshot.tenantId',
      explanation: `Payload tenantId "${payloadTenantRes.value}" does not match trusted tenant "${trustedTenantId}".`,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  }

  // 4. Product & optional Warehouse reference validation
  const prodRes = validateBatchIdentifierStrict(
    readOwnDataProp(raw, 'productId').value,
    'snapshot.productId',
  );
  const productId = prodRes.valid ? (prodRes.value as ProductId) : null;
  if (!prodRes.valid) {
    findings.push({
      code: InventoryEvidenceFindingCode.InvalidIdentifier,
      severity: 'error',
      field: 'snapshot.productId',
      explanation: prodRes.message,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  } else if (options.verifiedProductIds !== undefined) {
    if (!options.verifiedProductIds.includes(productId!)) {
      findings.push({
        code: InventoryEvidenceFindingCode.UnverifiableProductReference,
        severity: 'error',
        field: 'snapshot.productId',
        explanation: `Product "${productId}" was not found in verified product allowlist.`,
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
    }
  } else {
    findings.push({
      code: InventoryEvidenceFindingCode.UnverifiableProductReference,
      severity: 'warning',
      field: 'snapshot.productId',
      explanation: 'Product existence could not be independently verified (no verifiedProductIds allowlist provided).',
      blocksDownstreamUse: false,
      sourceRefId: null,
    });
  }

  const rawWh = readOwnDataProp(raw, 'warehouseId').value;
  let warehouseId: WarehouseId | null = null;
  if (rawWh !== null && rawWh !== undefined) {
    const whRes = validateBatchIdentifierStrict(rawWh, 'snapshot.warehouseId');
    if (!whRes.valid) {
      findings.push({
        code: InventoryEvidenceFindingCode.InvalidIdentifier,
        severity: 'error',
        field: 'snapshot.warehouseId',
        explanation: whRes.message,
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
    } else {
      warehouseId = whRes.value as WarehouseId;
      const grant = options.warehouseAccessGrant;
      if (!grant || grant.status === 'unavailable') {
        findings.push({
          code: InventoryEvidenceFindingCode.UnverifiableWarehouseReference,
          severity: 'warning',
          field: 'snapshot.warehouseId',
          explanation: 'Warehouse reference cannot be authoritatively verified (MW-GAP-10 / grant unavailable).',
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
      } else if (trustedTenantId && grant.tenantId !== trustedTenantId) {
        findings.push({
          code: InventoryEvidenceFindingCode.CrossTenantEvidence,
          severity: 'critical',
          field: 'options.warehouseAccessGrant.tenantId',
          explanation: 'Warehouse access grant belongs to a different tenant.',
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
      } else if (!grant.allowedWarehouseIds.includes(warehouseId)) {
        findings.push({
          code: InventoryEvidenceFindingCode.UnauthorizedWarehouseReference,
          severity: 'critical',
          field: 'snapshot.warehouseId',
          explanation: `Warehouse "${warehouseId}" is outside authorized warehouse access grant.`,
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
      }
    }
  }

  const rawBatchTracked = readOwnDataProp(raw, 'isBatchTracked').value;
  if (typeof rawBatchTracked !== 'boolean') {
    findings.push({
      code: InventoryEvidenceFindingCode.MalformedInput,
      severity: 'error',
      field: 'snapshot.isBatchTracked',
      explanation: 'isBatchTracked must be an explicit boolean.',
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  }
  const isBatchTracked = rawBatchTracked === true;

  // 5. Generation timestamp & observation window (separate from source observedAt)
  const genRes = parseStrictIsoTimestamp(readOwnDataProp(raw, 'generatedAt').value, 'snapshot.generatedAt');
  let generatedAt: NormalizedTimestamp | null = null;
  if (!genRes.valid) {
    findings.push({
      code: InventoryEvidenceFindingCode.InvalidTimestamp,
      severity: 'error',
      field: 'snapshot.generatedAt',
      explanation: genRes.explanation,
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  } else {
    generatedAt = genRes.value;
    if (refTime && generatedAt.epochMs > refTime.epochMs + allowedFutureSkewMs) {
      findings.push({
        code: InventoryEvidenceFindingCode.FutureDatedEvidence,
        severity: 'error',
        field: 'snapshot.generatedAt',
        explanation: `generatedAt (${generatedAt.utc}) is in the future relative to referenceTime (${refTime.utc}).`,
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
    }
  }

  const rawWin = readOwnDataProp(raw, 'observationWindow').value;
  let observationWindow: ObservationWindow | null = null;
  if (rawWin !== null && rawWin !== undefined) {
    const winRes = validateObservationWindow(rawWin, 'snapshot.observationWindow');
    if (!winRes.valid) {
      findings.push({
        code: InventoryEvidenceFindingCode.InvalidObservationWindow,
        severity: 'error',
        field: 'snapshot.observationWindow',
        explanation: winRes.explanation,
        blocksDownstreamUse: true,
        sourceRefId: null,
      });
    } else {
      observationWindow = winRes.value;
    }
  }

  // 6. Validate entries array, unsupported categories, provenance & duplicates
  const rawEntries = readOwnDataProp(raw, 'entries').value;
  const normalizedEntries: NormalizedEvidenceEntry[] = [];
  const sourceIndex: Record<string, EvidenceSourceProvenance> = {};
  const categorySeen = new Map<string, string>(); // category -> canonical payload fingerprint
  let presentCount = 0;
  let explicitZeroCount = 0;
  let missingCount = 0;
  let unknownCount = 0;
  let notProvidedCount = 0;
  let notApplicableCount = 0;
  let oldestObserved: NormalizedTimestamp | null = null;
  let anyFutureDated = false;
  let anyStale = false;
  let missingTimestamp = false;
  const seenCategories = new Set<string>();

  if (!Array.isArray(rawEntries)) {
    findings.push({
      code: InventoryEvidenceFindingCode.MalformedInput,
      severity: 'critical',
      field: 'snapshot.entries',
      explanation: 'entries must be an array.',
      blocksDownstreamUse: true,
      sourceRefId: null,
    });
  } else {
    for (let i = 0; i < rawEntries.length; i++) {
      const entryRaw = rawEntries[i];
      const fieldPrefix = `snapshot.entries[${i}]`;
      if (!isPlainObjectSafe(entryRaw)) {
        findings.push({
          code: InventoryEvidenceFindingCode.MalformedInput,
          severity: 'error',
          field: fieldPrefix,
          explanation: 'Each evidence entry must be a plain object.',
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
        continue;
      }

      const rawCat = readOwnDataProp(entryRaw, 'category').value;
      if (typeof rawCat !== 'string' || rawCat.length === 0) {
        findings.push({
          code: InventoryEvidenceFindingCode.UnknownEvidenceCategory,
          severity: 'error',
          field: `${fieldPrefix}.category`,
          explanation: 'category must be a non-empty string.',
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
        continue;
      }
      if (EXCLUDED_EVIDENCE_CATEGORIES.has(rawCat)) {
        findings.push({
          code: InventoryEvidenceFindingCode.UnsupportedEvidenceCategory,
          severity: 'critical',
          field: `${fieldPrefix}.category`,
          explanation: `Evidence category "${rawCat}" is explicitly unsupported in P3.8.2 (no verified repository source).`,
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
        continue;
      }
      if (!VALID_CATEGORIES.has(rawCat)) {
        findings.push({
          code: InventoryEvidenceFindingCode.UnknownEvidenceCategory,
          severity: 'error',
          field: `${fieldPrefix}.category`,
          explanation: `Unknown evidence category "${rawCat}".`,
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
        continue;
      }

      const cat = rawCat as SupportedEvidenceCategory;
      seenCategories.add(cat);

      const rawAvail = readOwnDataProp(entryRaw, 'availability').value;
      if (typeof rawAvail !== 'string' || !VALID_AVAILABILITY_STATES.has(rawAvail)) {
        findings.push({
          code: InventoryEvidenceFindingCode.InvalidAvailabilityState,
          severity: 'error',
          field: `${fieldPrefix}.availability`,
          explanation: `Invalid availability state "${String(rawAvail)}".`,
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
        continue;
      }
      const avail = rawAvail as EvidenceAvailabilityState;
      const rawValue = readOwnDataProp(entryRaw, 'value').value;
      const rawNote = readOwnDataProp(entryRaw, 'note').value;
      const note = typeof rawNote === 'string' && rawNote.length > 0 ? rawNote : null;

      // Source provenance validation
      let normalizedSource: EvidenceSourceProvenance | null = null;
      const rawSource = readOwnDataProp(entryRaw, 'source').value;
      if (rawSource !== null && rawSource !== undefined) {
        if (!isPlainObjectSafe(rawSource)) {
          findings.push({
            code: InventoryEvidenceFindingCode.MissingSourceProvenance,
            severity: 'error',
            field: `${fieldPrefix}.source`,
            explanation: 'source provenance must be a plain object.',
            blocksDownstreamUse: true,
            sourceRefId: null,
          });
        } else {
          const sRefIdRes = validateBatchIdentifierStrict(
            readOwnDataProp(rawSource, 'sourceRefId').value,
            `${fieldPrefix}.source.sourceRefId`,
          );
          const sSysRes = validateBatchIdentifierStrict(
            readOwnDataProp(rawSource, 'sourceSystem').value,
            `${fieldPrefix}.source.sourceSystem`,
          );
          const sTenRes = validateBatchIdentifierStrict(
            readOwnDataProp(rawSource, 'tenantId').value,
            `${fieldPrefix}.source.tenantId`,
          );
          const sObsRes = parseStrictIsoTimestamp(
            readOwnDataProp(rawSource, 'observedAt').value,
            `${fieldPrefix}.source.observedAt`,
          );
          const sCondRaw = readOwnDataProp(rawSource, 'condition').value;
          const sRevRaw = readOwnDataProp(rawSource, 'sourceRevision').value;
          const sRev = typeof sRevRaw === 'string' && sRevRaw.length > 0 ? sRevRaw : null;

          if (!sRefIdRes.valid || !sSysRes.valid || !sTenRes.valid || !sObsRes.valid) {
            findings.push({
              code: !sObsRes.valid
                ? InventoryEvidenceFindingCode.InvalidTimestamp
                : InventoryEvidenceFindingCode.MissingSourceProvenance,
              severity: 'error',
              field: `${fieldPrefix}.source`,
              explanation: !sObsRes.valid
                ? sObsRes.explanation
                : 'Source provenance requires valid sourceRefId, sourceSystem, and tenantId.',
              blocksDownstreamUse: true,
              sourceRefId: sRefIdRes.valid ? sRefIdRes.value : null,
            });
          } else if (typeof sCondRaw !== 'string' || !VALID_EVIDENCE_CONDITIONS.has(sCondRaw)) {
            findings.push({
              code: InventoryEvidenceFindingCode.MissingSourceProvenance,
              severity: 'error',
              field: `${fieldPrefix}.source.condition`,
              explanation: `Invalid EvidenceCondition "${String(sCondRaw)}".`,
              blocksDownstreamUse: true,
              sourceRefId: sRefIdRes.value,
            });
          } else {
            if (trustedTenantId && sTenRes.value !== trustedTenantId) {
              findings.push({
                code: InventoryEvidenceFindingCode.CrossTenantEvidence,
                severity: 'critical',
                field: `${fieldPrefix}.source.tenantId`,
                explanation: `Source provenance tenant "${sTenRes.value}" mismatches trusted tenant "${trustedTenantId}".`,
                blocksDownstreamUse: true,
                sourceRefId: sRefIdRes.value,
              });
            }
            const prov: EvidenceSourceProvenance = Object.freeze({
              sourceRefId: sRefIdRes.value,
              sourceSystem: sSysRes.value,
              sourceRevision: sRev,
              tenantId: sTenRes.value as TenantId,
              observedAt: sObsRes.value,
              condition: sCondRaw as EvidenceCondition,
              isAuthoritativeClaim: false,
            });

            const existing = sourceIndex[prov.sourceRefId];
            if (existing) {
              const isConflict =
                existing.sourceSystem !== prov.sourceSystem ||
                existing.sourceRevision !== prov.sourceRevision ||
                existing.tenantId !== prov.tenantId ||
                existing.observedAt.utc !== prov.observedAt.utc ||
                existing.condition !== prov.condition;
              findings.push({
                code: isConflict
                  ? InventoryEvidenceFindingCode.ConflictingSourceProvenance
                  : InventoryEvidenceFindingCode.DuplicateSourceReference,
                severity: isConflict ? 'critical' : 'warning',
                field: `${fieldPrefix}.source.sourceRefId`,
                explanation: isConflict
                  ? `Conflicting provenance metadata detected for sourceRefId "${prov.sourceRefId}".`
                  : `Duplicate sourceRefId "${prov.sourceRefId}" referenced multiple times.`,
                blocksDownstreamUse: isConflict,
                sourceRefId: prov.sourceRefId,
              });
            } else {
              sourceIndex[prov.sourceRefId] = prov;
            }

            if (!oldestObserved || prov.observedAt.epochMs < oldestObserved.epochMs) {
              oldestObserved = prov.observedAt;
            }
            if (refTime) {
              if (prov.observedAt.epochMs > refTime.epochMs + allowedFutureSkewMs) {
                anyFutureDated = true;
                findings.push({
                  code: InventoryEvidenceFindingCode.FutureDatedEvidence,
                  severity: 'error',
                  field: `${fieldPrefix}.source.observedAt`,
                  explanation: `observedAt (${prov.observedAt.utc}) is future-dated relative to referenceTime (${refTime.utc}).`,
                  blocksDownstreamUse: true,
                  sourceRefId: prov.sourceRefId,
                });
              } else if (maxAgeMs !== null && refTime.epochMs - prov.observedAt.epochMs > maxAgeMs) {
                anyStale = true;
                findings.push({
                  code: InventoryEvidenceFindingCode.StaleEvidence,
                  severity: 'error',
                  field: `${fieldPrefix}.source.observedAt`,
                  explanation: `Evidence age (${refTime.epochMs - prov.observedAt.epochMs} ms) exceeds maxAgeMs (${maxAgeMs} ms).`,
                  blocksDownstreamUse: true,
                  sourceRefId: prov.sourceRefId,
                });
              }
            }
            if (prov.condition === EvidenceCondition.Stale) {
              anyStale = true;
              findings.push({
                code: InventoryEvidenceFindingCode.StaleEvidence,
                severity: 'error',
                field: `${fieldPrefix}.source.condition`,
                explanation: `Source "${prov.sourceRefId}" is explicitly marked STALE.`,
                blocksDownstreamUse: true,
                sourceRefId: prov.sourceRefId,
              });
            }
            normalizedSource = prov;
          }
        }
      } else if (avail === EvidenceAvailabilityState.Present) {
        missingTimestamp = true;
        findings.push({
          code: InventoryEvidenceFindingCode.MissingSourceProvenance,
          severity: 'error',
          field: `${fieldPrefix}.source`,
          explanation: 'PRESENT evidence requires explicit source provenance and observedAt timestamp.',
          blocksDownstreamUse: true,
          sourceRefId: null,
        });
      }

      // Availability semantics enforcement
      if (avail !== EvidenceAvailabilityState.Present) {
        if (rawValue !== null && rawValue !== undefined) {
          findings.push({
            code: InventoryEvidenceFindingCode.ValueProvidedForUnavailable,
            severity: 'error',
            field: `${fieldPrefix}.value`,
            explanation: `Evidence marked ${avail} must not carry a value (missing is never converted to zero).`,
            blocksDownstreamUse: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        }
        if (avail === EvidenceAvailabilityState.NotApplicable) {
          const validNa =
            (cat === SupportedEvidenceCategory.BatchExpiry && !isBatchTracked) ||
            (cat === SupportedEvidenceCategory.WarehouseLocation && warehouseId === null);
          if (!validNa) {
            findings.push({
              code: InventoryEvidenceFindingCode.InvalidNotApplicableUsage,
              severity: 'error',
              field: `${fieldPrefix}.availability`,
              explanation: `NOT_APPLICABLE is not semantically valid for "${cat}" in this snapshot context.`,
              blocksDownstreamUse: true,
              sourceRefId: normalizedSource?.sourceRefId ?? null,
            });
          } else {
            notApplicableCount++;
          }
        } else if (avail === EvidenceAvailabilityState.Missing) {
          missingCount++;
          findings.push({
            code: InventoryEvidenceFindingCode.MissingEvidenceItem,
            severity: 'error',
            field: `${fieldPrefix}.category`,
            explanation: `Evidence category "${cat}" is MISSING (never treated as zero).`,
            blocksDownstreamUse: false,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        } else if (avail === EvidenceAvailabilityState.Unknown) {
          unknownCount++;
          findings.push({
            code: InventoryEvidenceFindingCode.UnknownEvidenceItem,
            severity: 'warning',
            field: `${fieldPrefix}.category`,
            explanation: `Evidence category "${cat}" is UNKNOWN (never treated as zero).`,
            blocksDownstreamUse: false,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        } else if (avail === EvidenceAvailabilityState.NotProvided) {
          notProvidedCount++;
          findings.push({
            code: InventoryEvidenceFindingCode.NotProvidedEvidenceItem,
            severity: 'warning',
            field: `${fieldPrefix}.category`,
            explanation: `Evidence category "${cat}" is NOT_PROVIDED (never treated as zero).`,
            blocksDownstreamUse: false,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        }
        normalizedEntries.push({ category: cat, availability: avail, value: null, source: normalizedSource, note });
        continue;
      }

      // PRESENT requires non-null valid payload matching category
      if (rawValue === null || rawValue === undefined) {
        findings.push({
          code: InventoryEvidenceFindingCode.MissingValueForPresent,
          severity: 'error',
          field: `${fieldPrefix}.value`,
          explanation: `Evidence marked PRESENT for "${cat}" requires a non-null value.`,
          blocksDownstreamUse: true,
          sourceRefId: normalizedSource?.sourceRefId ?? null,
        });
        continue;
      }

      let normalizedVal: EvidencePayloadByCategory[SupportedEvidenceCategory] | null = null;
      if (
        cat === SupportedEvidenceCategory.AvailableQuantity ||
        cat === SupportedEvidenceCategory.ReservedQuantity
      ) {
        const qRes = normalizeEvidenceQuantity(rawValue, `${fieldPrefix}.value`);
        if (!qRes.valid) {
          findings.push({
            code: qRes.code,
            severity: 'error',
            field: `${fieldPrefix}.value`,
            explanation: qRes.explanation,
            blocksDownstreamUse: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        } else {
          normalizedVal = qRes.value;
          if (qRes.value.isExplicitZero) explicitZeroCount++;
        }
      } else if (cat === SupportedEvidenceCategory.BatchExpiry) {
        if (!isPlainObjectSafe(rawValue)) {
          findings.push({
            code: InventoryEvidenceFindingCode.InvalidBatchExpiryPayload,
            severity: 'error',
            field: `${fieldPrefix}.value`,
            explanation: 'batch_expiry payload must be a plain object.',
            blocksDownstreamUse: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        } else {
          const bIdRes = validateBatchIdentifierStrict(
            readOwnDataProp(rawValue, 'batchId').value,
            `${fieldPrefix}.value.batchId`,
          );
          const bStatus = readOwnDataProp(rawValue, 'lifecycleStatus').value;
          const bExpRaw = readOwnDataProp(rawValue, 'expiryDate').value;
          let bExp: string | null = null;
          let expOk = true;
          if (bExpRaw !== null && bExpRaw !== undefined) {
            const expCheck = validateIsoDateOnly(bExpRaw, `${fieldPrefix}.value.expiryDate`);
            if (!expCheck.valid) expOk = false;
            else bExp = expCheck.value;
          }
          if (!bIdRes.valid || typeof bStatus !== 'string' || !VALID_BATCH_STATUSES.has(bStatus) || !expOk) {
            findings.push({
              code: InventoryEvidenceFindingCode.InvalidBatchExpiryPayload,
              severity: 'error',
              field: `${fieldPrefix}.value`,
              explanation: 'batch_expiry requires valid batchId, lifecycleStatus, and optional calendar-valid YYYY-MM-DD expiryDate.',
              blocksDownstreamUse: true,
              sourceRefId: normalizedSource?.sourceRefId ?? null,
            });
          } else {
            if (options.verifiedBatchIds !== undefined && !options.verifiedBatchIds.includes(bIdRes.value)) {
              findings.push({
                code: InventoryEvidenceFindingCode.UnverifiableBatchReference,
                severity: 'error',
                field: `${fieldPrefix}.value.batchId`,
                explanation: `Batch "${bIdRes.value}" was not found in verified batch allowlist.`,
                blocksDownstreamUse: true,
                sourceRefId: normalizedSource?.sourceRefId ?? null,
              });
            }
            normalizedVal = Object.freeze({
              batchId: bIdRes.value as BatchId,
              lifecycleStatus: bStatus as BatchLifecycleStatus,
              expiryDate: bExp,
            });
          }
        }
      } else if (cat === SupportedEvidenceCategory.WarehouseLocation) {
        if (!isPlainObjectSafe(rawValue)) {
          findings.push({
            code: InventoryEvidenceFindingCode.InvalidWarehouseLocationPayload,
            severity: 'error',
            field: `${fieldPrefix}.value`,
            explanation: 'warehouse_location payload must be a plain object.',
            blocksDownstreamUse: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        } else {
          const whRes = validateBatchIdentifierStrict(
            readOwnDataProp(rawValue, 'warehouseId').value,
            `${fieldPrefix}.value.warehouseId`,
          );
          const locRaw = readOwnDataProp(rawValue, 'locationId').value;
          const locId = typeof locRaw === 'string' && locRaw.length > 0 ? locRaw : null;
          if (!whRes.valid) {
            findings.push({
              code: InventoryEvidenceFindingCode.InvalidWarehouseLocationPayload,
              severity: 'error',
              field: `${fieldPrefix}.value.warehouseId`,
              explanation: whRes.message,
              blocksDownstreamUse: true,
              sourceRefId: normalizedSource?.sourceRefId ?? null,
            });
          } else {
            if (warehouseId && whRes.value !== warehouseId) {
              findings.push({
                code: InventoryEvidenceFindingCode.ConflictingEvidenceValue,
                severity: 'error',
                field: `${fieldPrefix}.value.warehouseId`,
                explanation: `Entry warehouseId "${whRes.value}" conflicts with snapshot warehouseId "${warehouseId}".`,
                blocksDownstreamUse: true,
                sourceRefId: normalizedSource?.sourceRefId ?? null,
              });
            }
            normalizedVal = Object.freeze({
              warehouseId: whRes.value as WarehouseId,
              locationId: locId,
            });
          }
        }
      } else if (cat === SupportedEvidenceCategory.SourceFreshness) {
        if (!isPlainObjectSafe(rawValue)) {
          findings.push({
            code: InventoryEvidenceFindingCode.InvalidFreshnessPayload,
            severity: 'error',
            field: `${fieldPrefix}.value`,
            explanation: 'source_freshness payload must be a plain object.',
            blocksDownstreamUse: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        } else {
          const dCond = readOwnDataProp(rawValue, 'declaredCondition').value;
          const dObsRes = parseStrictIsoTimestamp(
            readOwnDataProp(rawValue, 'declaredObservedAt').value,
            `${fieldPrefix}.value.declaredObservedAt`,
          );
          const dRevRaw = readOwnDataProp(rawValue, 'declaredRevision').value;
          const dRev = typeof dRevRaw === 'string' && dRevRaw.length > 0 ? dRevRaw : null;
          if (typeof dCond !== 'string' || !VALID_EVIDENCE_CONDITIONS.has(dCond) || !dObsRes.valid) {
            findings.push({
              code: InventoryEvidenceFindingCode.InvalidFreshnessPayload,
              severity: 'error',
              field: `${fieldPrefix}.value`,
              explanation: 'source_freshness requires valid declaredCondition and declaredObservedAt.',
              blocksDownstreamUse: true,
              sourceRefId: normalizedSource?.sourceRefId ?? null,
            });
          } else {
            normalizedVal = Object.freeze({
              declaredRevision: dRev,
              declaredCondition: dCond as EvidenceCondition,
              declaredObservedAt: dObsRes.value,
            });
          }
        }
      }

      if (normalizedVal) {
        const valFp = JSON.stringify(normalizedVal);
        const prevFp = categorySeen.get(cat);
        if (prevFp !== undefined && prevFp !== valFp) {
          findings.push({
            code: InventoryEvidenceFindingCode.ConflictingEvidenceValue,
            severity: 'error',
            field: `${fieldPrefix}.value`,
            explanation: `Conflicting PRESENT values detected for category "${cat}".`,
            blocksDownstreamUse: true,
            sourceRefId: normalizedSource?.sourceRefId ?? null,
          });
        } else {
          categorySeen.set(cat, valFp);
        }
        presentCount++;
        normalizedEntries.push({
          category: cat,
          availability: avail,
          value: normalizedVal,
          source: normalizedSource,
          note,
        });
      }
    }
  }

  for (const cat of SUPPORTED_EVIDENCE_CATEGORIES) {
    if (!seenCategories.has(cat)) {
      notProvidedCount++;
      findings.push({
        code: InventoryEvidenceFindingCode.IncompleteEvidence,
        severity: 'warning',
        field: `snapshot.entries.${cat}`,
        explanation: `Supported evidence category "${cat}" was not included in snapshot.`,
        blocksDownstreamUse: false,
        sourceRefId: null,
      });
    }
  }

  if (!refTime) {
    findings.push({
      code: InventoryEvidenceFindingCode.FreshnessUnverifiedNoReferenceTime,
      severity: 'warning',
      field: 'options.referenceTime',
      explanation: 'No explicit referenceTime provided; freshness cannot be verified from caller timestamps alone.',
      blocksDownstreamUse: false,
      sourceRefId: null,
    });
  }

  const freshnessStatus: FreshnessStatus = anyFutureDated
    ? 'FUTURE_DATED'
    : anyStale
      ? 'STALE'
      : missingTimestamp
        ? 'MISSING_TIMESTAMP'
        : !refTime
          ? 'UNVERIFIED_NO_REFERENCE_TIME'
          : 'FRESH';

  const completeness: EvidenceCompletenessSummary = {
    presentCount,
    explicitZeroCount,
    missingCount,
    unknownCount,
    notProvidedCount,
    notApplicableCount,
    totalCategories: SUPPORTED_EVIDENCE_CATEGORIES.length,
    isComplete:
      seenCategories.size === SUPPORTED_EVIDENCE_CATEGORIES.length &&
      missingCount === 0 &&
      unknownCount === 0 &&
      notProvidedCount === 0,
  };

  const confidenceBasis: EvidenceConfidenceBasis =
    !trustedTenantId
      ? 'unverified_caller_supplied'
      : options.verifiedProductIds !== undefined &&
          (warehouseId === null || options.warehouseAccessGrant?.status === 'explicit_allowlist')
        ? 'trusted_boundary_complete'
        : 'trusted_boundary_partial';

  const quality = buildQuality({
    snapshotId,
    rawFindings: findings,
    completeness,
    freshness: {
      status: freshnessStatus,
      referenceTimeUtc: refTime?.utc ?? null,
      oldestObservedAtUtc: oldestObserved?.utc ?? null,
      maxAgeMs,
      isCallerTimestampTrustedProof: false,
    },
    confidenceBasis,
  });

  if (
    !snapshotId ||
    !trustedTenantId ||
    !productId ||
    !generatedAt ||
    quality.status === 'INVALID'
  ) {
    return {
      ok: false,
      snapshot: null,
      quality,
    };
  }

  // Deterministic sort of entries by (category, sourceRefId)
  const sortedEntries = [...normalizedEntries].sort((a, b) => {
    if (a.category !== b.category) return a.category < b.category ? -1 : 1;
    const as = a.source?.sourceRefId ?? '';
    const bs = b.source?.sourceRefId ?? '';
    return as < bs ? -1 : as > bs ? 1 : 0;
  });

  const sortedSourceIndex: Record<string, EvidenceSourceProvenance> = {};
  for (const k of Object.keys(sourceIndex).sort()) {
    sortedSourceIndex[k] = sourceIndex[k];
  }

  const snapshot: InventoryEvidenceSnapshot = deepFreeze({
    schemaVersion: INVENTORY_EVIDENCE_SCHEMA_VERSION,
    snapshotId,
    tenantId: trustedTenantId,
    tenantIdentitySource: 'auth_token',
    productId,
    warehouseId,
    isBatchTracked,
    generatedAt,
    observationWindow,
    entries: sortedEntries,
    sourceProvenanceIndex: sortedSourceIndex,
    nonClaims: INVENTORY_EVIDENCE_NON_CLAIMS,
    qualitySummaryRef: {
      status: quality.status,
      isComplete: quality.completeness.isComplete,
      freshnessStatus: quality.freshness.status,
      findingCount: quality.findings.length + quality.truncatedFindingCount,
    },
  });

  return {
    ok: quality.isUsableDownstream,
    snapshot,
    quality,
  };
}
