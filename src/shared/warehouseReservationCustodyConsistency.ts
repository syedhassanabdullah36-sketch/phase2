/**
 * DISTROVA — P3.10.5 Pure, Deterministic, Non-Persistent Warehouse, Reservation & Custody Consistency.
 *
 * Builds on P3.10.2 (`p3.10.2.v1`), P3.10.3 (`p3.10.3.v1`), and P3.10.4 (`p3.10.4.v1`)
 * without modifying or replacing any P3.3–P3.9 or P3.10.2–P3.10.4 authority.
 *
 * STRICT BOUNDARIES:
 * - Pure, deterministic, read-only, non-persistent consistency assessment ONLY.
 * - Preserves single domain authorities for P3.5 (Reservations), P3.6 (Warehouses),
 *   and P3.7 (Distribution/Transfer/Custody).
 * - Treats missing `warehouseId` on P3.5 `ReservationIdentity`/`ReservationAllocationIdentity`
 *   as an explicit `UNSUPPORTED` limitation; NEVER silently infers or injects `warehouseId`.
 * - Preserves strict separation between physical location, vehicle reference, and
 *   responsible custodian (a vehicle reference is never proof of handover/receipt).
 * - Fails closed on missing/untrusted `TenantContext`, denied/unavailable `WarehouseAccessGrant`,
 *   prototype-pollution keys, circular refs, accessors, and malformed inputs.
 * - Zero `Date.now()`, zero `new Date()`, zero `Math.random()`, zero `.localeCompare()`,
 *   zero `process.env`, zero DB/API/network/filesystem access.
 */

import { AiAuthorityLevel } from './constants.ts';
import { validateBatchIdentifierStrict, type BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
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
import {
  CLASSIFICATION_PRECEDENCE,
  INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  type ReconciliationEnvelopeClassification,
} from './inventoryReconciliationEnvelope.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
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

export const WRCC_CONTRACT_VERSION = 'p3.10.5.v1' as const;
export const MAX_WRCC_FINDINGS = 200 as const;
export const MAX_WRCC_COLLECTION_SIZE = 200 as const;
export const MAX_WRCC_NESTING_DEPTH = 10 as const;
export const MAX_WRCC_TOTAL_NODES = 5_000 as const;
export const MAX_WRCC_TEXT_LENGTH = 512 as const;

export const SUPPORTED_WRCC_SOURCE_VERSIONS = Object.freeze({
  warehouse: Object.freeze(['p3.6.v1']),
  reservation: Object.freeze(['p3.5.v1']),
  custody: Object.freeze(['p3.7.v1', 'p3.7.12.v1']),
  transfer: Object.freeze(['p3.7.v1', 'p3.7.6.v1', 'p3.7.7.v1']),
  handover: Object.freeze(['p3.7.v1', 'p3.7.8.v1', 'p3.7.9.v1']),
});

export interface WrccNonClaims extends CrossDomainIntegrationNonClaims {
  readonly baseIntegrationContractVersion: typeof CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION;
  readonly baseDependencyGraphVersion: typeof DOMAIN_DEPENDENCY_GRAPH_VERSION;
  readonly baseReconciliationEnvelopeVersion: typeof INVENTORY_RECONCILIATION_ENVELOPE_VERSION;
  readonly replacesP35ReservationAuthority: false;
  readonly replacesP36WarehouseAuthority: false;
  readonly replacesP37CustodyAuthority: false;
  readonly infersMissingReservationWarehouseId: false;
  readonly treatsVehicleAsProofOfHandover: false;
  readonly performsAutomaticRepairOrTransfer: false;
}

export const WRCC_NON_CLAIMS: WrccNonClaims = Object.freeze({
  ...CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  baseIntegrationContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  baseDependencyGraphVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
  baseReconciliationEnvelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  replacesP35ReservationAuthority: false,
  replacesP36WarehouseAuthority: false,
  replacesP37CustodyAuthority: false,
  infersMissingReservationWarehouseId: false,
  treatsVehicleAsProofOfHandover: false,
  performsAutomaticRepairOrTransfer: false,
});

// ---------------------------------------------------------------------------
// 2. Finding Codes, Severity & Input Contracts
// ---------------------------------------------------------------------------

export enum WrccFindingCode {
  MalformedInput = 'WRCC_MALFORMED_INPUT',
  UnsafeObjectStructure = 'WRCC_UNSAFE_OBJECT_STRUCTURE',
  PrototypePollutionKey = 'WRCC_PROTOTYPE_POLLUTION_KEY',
  StructureLimitExceeded = 'WRCC_STRUCTURE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'WRCC_COLLECTION_LIMIT_EXCEEDED',
  UnsupportedContractVersion = 'WRCC_UNSUPPORTED_CONTRACT_VERSION',
  InvalidIdentifier = 'WRCC_INVALID_IDENTIFIER',
  MissingTenantContext = 'WRCC_MISSING_TENANT_CONTEXT',
  UntrustedTenantContext = 'WRCC_UNTRUSTED_TENANT_CONTEXT',
  TenantMismatch = 'WRCC_TENANT_MISMATCH',
  WarehouseAccessUnavailable = 'WRCC_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WRCC_WAREHOUSE_ACCESS_DENIED',
  WarehouseMismatch = 'WRCC_WAREHOUSE_MISMATCH',
  MissingReservationWarehouseIdentity = 'WRCC_MISSING_RESERVATION_WAREHOUSE_IDENTITY',
  MissingWarehouseEvidence = 'WRCC_MISSING_WAREHOUSE_EVIDENCE',
  MissingReservationEvidence = 'WRCC_MISSING_RESERVATION_EVIDENCE',
  MissingCustodyEvidence = 'WRCC_MISSING_CUSTODY_EVIDENCE',
  ProductMismatch = 'WRCC_PRODUCT_MISMATCH',
  BatchMismatch = 'WRCC_BATCH_MISMATCH',
  CustodyLocationMismatch = 'WRCC_CUSTODY_LOCATION_MISMATCH',
  CrossTenantCustodyReference = 'WRCC_CROSS_TENANT_CUSTODY_REFERENCE',
  InvalidTransferEndpoints = 'WRCC_INVALID_TRANSFER_ENDPOINTS',
  CrossTenantTransferReference = 'WRCC_CROSS_TENANT_TRANSFER_REFERENCE',
  MissingOrIncompleteHandover = 'WRCC_MISSING_OR_INCOMPLETE_HANDOVER',
  VehicleUsedAsCustodianViolation = 'WRCC_VEHICLE_USED_AS_CUSTODIAN_VIOLATION',
  UnsupportedSourceVersion = 'WRCC_UNSUPPORTED_SOURCE_VERSION',
  ConflictingSourceVersions = 'WRCC_CONFLICTING_SOURCE_VERSIONS',
  DuplicateEvidenceIdentifier = 'WRCC_DUPLICATE_EVIDENCE_IDENTIFIER',
  ConflictingDuplicateEvidence = 'WRCC_CONFLICTING_DUPLICATE_EVIDENCE',
  IncompleteEvidenceMetadata = 'WRCC_INCOMPLETE_EVIDENCE_METADATA',
  StaleEvidence = 'WRCC_STALE_EVIDENCE',
  FutureDatedEvidence = 'WRCC_FUTURE_DATED_EVIDENCE',
  InvalidTimestamp = 'WRCC_INVALID_TIMESTAMP',
  UnverifiedReferenceTime = 'WRCC_UNVERIFIED_REFERENCE_TIME',
  UnverifiedSourceEvidence = 'WRCC_UNVERIFIED_SOURCE_EVIDENCE',
  UnsupportedComparison = 'WRCC_UNSUPPORTED_COMPARISON',
}

export type WrccSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface WrccFinding {
  readonly findingId: string;
  readonly code: WrccFindingCode;
  readonly severity: WrccSeverity;
  readonly classificationImpact: ReconciliationEnvelopeClassification;
  readonly domain: IntegrationSourceDomain | null;
  readonly authoritativeModule: string | null;
  readonly sourceRefId: string | null;
  readonly field: string;
  readonly reason: string;
  readonly missingEvidence: readonly string[];
}

export interface RawWrccProvenance {
  readonly sourceRefId: string;
  readonly schemaVersion: string;
  readonly observedAt?: string | null;
  readonly snapshotId?: string | null;
  readonly isComplete?: boolean | null;
  readonly verified: boolean;
}

export interface RawWarehouseEvidenceRef {
  readonly provenance: RawWrccProvenance;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly status?: 'active' | 'inactive' | 'archived' | null;
  readonly locationZoneCode?: string | null;
}

/**
 * Mirrors P3.5 `ReservationIdentity` / `ReservationAllocationIdentity`.
 * NOTE: Neither upstream interface currently exposes `warehouseId`.
 * It is intentionally optional here and NEVER inferred or injected when absent.
 */
export interface RawReservationEvidenceRef {
  readonly provenance: RawWrccProvenance;
  readonly reservationId: string;
  readonly allocationId?: string | null;
  readonly tenantId: string;
  readonly productId: string;
  readonly batchId?: string | null;
  readonly warehouseId?: string | null;
}

export interface RawCustodyEvidenceRef {
  readonly provenance: RawWrccProvenance;
  readonly custodyRecordId: string;
  readonly tenantId: string;
  readonly locationKind:
    | 'origin_warehouse'
    | 'destination_warehouse'
    | 'in_transit'
    | 'vehicle'
    | 'receiving_inspection'
    | 'quarantine';
  readonly warehouseId?: string | null;
  readonly productId?: string | null;
  readonly batchId?: string | null;
  readonly custodianTenantId?: string | null;
  readonly custodianKind?:
    | 'human_actor'
    | 'assigned_driver'
    | 'authorized_operational_custodian'
    | 'vehicle'
    | null;
  readonly vehicleRefId?: string | null;
}

export interface RawTransferEvidenceRef {
  readonly provenance: RawWrccProvenance;
  readonly transferId: string;
  readonly tenantId: string;
  readonly sourceTenantId: string;
  readonly sourceWarehouseId: string;
  readonly destinationTenantId: string;
  readonly destinationWarehouseId: string;
  readonly productId?: string | null;
  readonly batchId?: string | null;
}

export interface RawHandoverEvidenceRef {
  readonly provenance: RawWrccProvenance;
  readonly handoverRefId: string;
  readonly tenantId: string;
  readonly vehicleRefId?: string | null;
  readonly custodianKind?:
    | 'human_actor'
    | 'assigned_driver'
    | 'authorized_operational_custodian'
    | 'vehicle'
    | null;
  readonly handedOverByActorId?: string | null;
  readonly receivedByActorId?: string | null;
  readonly explicitHandoverConfirmed: boolean;
}

export interface RawWrccAssessmentInput {
  readonly contractVersion: string;
  readonly assessmentId: string;
  readonly tenantId: string;
  readonly declaredWarehouseId?: string | null;
  readonly declaredProductId?: string | null;
  readonly declaredBatchId?: string | null;
  readonly warehouseEvidence?: RawWarehouseEvidenceRef | null;
  readonly reservationEvidence?: RawReservationEvidenceRef | null;
  readonly custodyEvidence?: RawCustodyEvidenceRef | null;
  readonly transferEvidence?: RawTransferEvidenceRef | null;
  readonly handoverEvidence?: RawHandoverEvidenceRef | null;
  readonly duplicateEvidenceRefs?: readonly RawWrccProvenance[] | null;
}

export interface WrccAssessmentOptions {
  readonly tenantContext?: TenantContext | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly referenceTime?: string | null;
  readonly maxAgeMs?: number | null;
  readonly requireExplicitWarehouseScope?: boolean;
  readonly requireTransferEvidence?: boolean;
  readonly requireHandoverEvidence?: boolean;
}

export interface WrccDimensionSummary {
  readonly tenantConsistency: ReconciliationEnvelopeClassification;
  readonly warehouseAndAccess: ReconciliationEnvelopeClassification;
  readonly reservationWarehouseAssociation: ReconciliationEnvelopeClassification;
  readonly reservationProductAndBatch: ReconciliationEnvelopeClassification;
  readonly custodyLocation: ReconciliationEnvelopeClassification;
  readonly transferEndpoints: ReconciliationEnvelopeClassification;
  readonly vehicleAndHandover: ReconciliationEnvelopeClassification;
  readonly provenanceAndVersions: ReconciliationEnvelopeClassification;
}

export interface WrccAssessmentResult {
  readonly ok: boolean;
  readonly classification: ReconciliationEnvelopeClassification;
  readonly contractVersion: typeof WRCC_CONTRACT_VERSION;
  readonly assessmentId: string | null;
  readonly tenantId: TenantId | null;
  readonly warehouseId: WarehouseId | null;
  readonly productId: ProductId | null;
  readonly batchId: BatchId | null;
  readonly dimensionSummary: WrccDimensionSummary;
  readonly findings: readonly WrccFinding[];
  readonly truncatedFindingCount: number;
  readonly missingEvidence: readonly string[];
  readonly unsupportedLimitations: readonly string[];
  readonly provenanceFreshness: Readonly<Record<string, FreshnessStatus>>;
  readonly observations: readonly HistoricalObservationRecord[];
  readonly openBlockers: readonly string[];
  readonly nonClaims: WrccNonClaims;
}

// ---------------------------------------------------------------------------
// 3. Internal Pure Helpers (Zero Date.now, Math.random, localeCompare)
// ---------------------------------------------------------------------------

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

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

function maxClassification(
  a: ReconciliationEnvelopeClassification,
  b: ReconciliationEnvelopeClassification,
): ReconciliationEnvelopeClassification {
  return CLASSIFICATION_PRECEDENCE.indexOf(a) <= CLASSIFICATION_PRECEDENCE.indexOf(b) ? a : b;
}

interface FindingCollector {
  readonly list: WrccFinding[];
  readonly missing: Set<string>;
  truncated: number;
  add: (
    code: WrccFindingCode,
    severity: WrccSeverity,
    classificationImpact: ReconciliationEnvelopeClassification,
    domain: IntegrationSourceDomain | null,
    sourceRefId: string | null,
    field: string,
    reason: string,
    missingEvidence?: readonly string[],
  ) => void;
}

function createFindingCollector(): FindingCollector {
  const list: WrccFinding[] = [];
  const missing = new Set<string>();
  const collector: FindingCollector = {
    list,
    missing,
    truncated: 0,
    add(
      code,
      severity,
      classificationImpact,
      domain,
      sourceRefId,
      field,
      reason,
      missingEvidence = [],
    ) {
      for (let i = 0; i < missingEvidence.length; i += 1) {
        missing.add(missingEvidence[i]);
      }
      if (list.length >= MAX_WRCC_FINDINGS) {
        collector.truncated += 1;
        return;
      }
      const id = `wrcc-f-${String(list.length + 1).padStart(4, '0')}`;
      list.push(
        Object.freeze({
          findingId: id,
          code,
          severity,
          classificationImpact,
          domain,
          authoritativeModule: domain ? INTEGRATED_DOMAIN_AUTHORITIES[domain] : null,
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
    if (totalNodes > MAX_WRCC_TOTAL_NODES) {
      collector.add(
        WrccFindingCode.StructureLimitExceeded,
        'critical',
        'INCONSISTENT',
        null,
        null,
        path,
        `Input exceeds MAX_WRCC_TOTAL_NODES (${MAX_WRCC_TOTAL_NODES}).`,
      );
      ok = false;
      return;
    }
    if (depth > MAX_WRCC_NESTING_DEPTH) {
      collector.add(
        WrccFindingCode.StructureLimitExceeded,
        'critical',
        'INCONSISTENT',
        null,
        null,
        path,
        `Input exceeds MAX_WRCC_NESTING_DEPTH (${MAX_WRCC_NESTING_DEPTH}).`,
      );
      ok = false;
      return;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        collector.add(
          WrccFindingCode.UnsafeObjectStructure,
          'critical',
          'INCONSISTENT',
          null,
          null,
          path,
          `Disallowed primitive type (${typeof value}) in assessment input.`,
        );
        ok = false;
      }
      return;
    }
    const obj = value as object;
    if (activeStack.has(obj)) {
      collector.add(
        WrccFindingCode.UnsafeObjectStructure,
        'critical',
        'INCONSISTENT',
        null,
        null,
        path,
        'Circular JavaScript object reference rejected.',
      );
      ok = false;
      return;
    }
    if (Array.isArray(obj)) {
      if (obj.length > MAX_WRCC_COLLECTION_SIZE) {
        collector.add(
          WrccFindingCode.CollectionLimitExceeded,
          'critical',
          'INCONSISTENT',
          null,
          null,
          path,
          `Array exceeds MAX_WRCC_COLLECTION_SIZE (${MAX_WRCC_COLLECTION_SIZE}).`,
        );
        ok = false;
        return;
      }
      activeStack.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          collector.add(
            WrccFindingCode.UnsafeObjectStructure,
            'critical',
            'INCONSISTENT',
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
        WrccFindingCode.UnsafeObjectStructure,
        'critical',
        'INCONSISTENT',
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
          WrccFindingCode.PrototypePollutionKey,
          'critical',
          'INCONSISTENT',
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
          WrccFindingCode.UnsafeObjectStructure,
          'critical',
          'INCONSISTENT',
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

function defaultDimensions(state: ReconciliationEnvelopeClassification): WrccDimensionSummary {
  return {
    tenantConsistency: state,
    warehouseAndAccess: state,
    reservationWarehouseAssociation: state,
    reservationProductAndBatch: state,
    custodyLocation: state,
    transferEndpoints: state,
    vehicleAndHandover: state,
    provenanceAndVersions: state,
  };
}

function failClosedResult(
  collector: FindingCollector,
  classification: ReconciliationEnvelopeClassification = 'INCONSISTENT',
): WrccAssessmentResult {
  return deepFreeze({
    ok: false,
    classification,
    contractVersion: WRCC_CONTRACT_VERSION,
    assessmentId: null,
    tenantId: null,
    warehouseId: null,
    productId: null,
    batchId: null,
    dimensionSummary: defaultDimensions(classification),
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    missingEvidence: [...collector.missing].sort(compareAscii),
    unsupportedLimitations: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    provenanceFreshness: {},
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: WRCC_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 4. Pure Consistency Assessment Function
// ---------------------------------------------------------------------------

export function assessWarehouseReservationCustodyConsistency(
  rawInput: unknown,
  options: WrccAssessmentOptions = {},
): WrccAssessmentResult {
  const collector = createFindingCollector();
  const unsupportedLimitations: string[] = [...UNSUPPORTED_SOURCE_FIELDS_AND_GAPS];
  const provenanceFreshness: Record<string, FreshnessStatus> = {};

  if (!isPlainObject(rawInput)) {
    collector.add(
      WrccFindingCode.MalformedInput,
      'critical',
      'INCONSISTENT',
      null,
      null,
      '$',
      'Consistency assessment input must be a plain object.',
    );
    return failClosedResult(collector, 'INCONSISTENT');
  }

  if (!inspectObjectSafety(rawInput, collector)) {
    return failClosedResult(collector, 'INCONSISTENT');
  }

  // 1. Contract version & assessment ID
  if (rawInput.contractVersion !== WRCC_CONTRACT_VERSION) {
    collector.add(
      WrccFindingCode.UnsupportedContractVersion,
      'critical',
      'INCONSISTENT',
      null,
      null,
      'contractVersion',
      `Unsupported contractVersion; expected "${WRCC_CONTRACT_VERSION}".`,
    );
  }

  const assessmentId = validateSafeId(rawInput.assessmentId);
  if (!assessmentId) {
    collector.add(
      WrccFindingCode.InvalidIdentifier,
      'critical',
      'INCONSISTENT',
      null,
      null,
      'assessmentId',
      'Invalid or missing assessmentId.',
    );
  }

  const dims = {
    tenantConsistency: 'CONSISTENT' as ReconciliationEnvelopeClassification,
    warehouseAndAccess: 'CONSISTENT' as ReconciliationEnvelopeClassification,
    reservationWarehouseAssociation: 'CONSISTENT' as ReconciliationEnvelopeClassification,
    reservationProductAndBatch: 'CONSISTENT' as ReconciliationEnvelopeClassification,
    custodyLocation: 'CONSISTENT' as ReconciliationEnvelopeClassification,
    transferEndpoints: 'CONSISTENT' as ReconciliationEnvelopeClassification,
    vehicleAndHandover: 'CONSISTENT' as ReconciliationEnvelopeClassification,
    provenanceAndVersions: 'CONSISTENT' as ReconciliationEnvelopeClassification,
  };

  // 2. Fail-closed TenantContext & tenant identity
  const tenantId = validateSafeId(rawInput.tenantId) as TenantId | null;
  if (!tenantId) {
    collector.add(
      WrccFindingCode.InvalidIdentifier,
      'critical',
      'INCONSISTENT',
      null,
      null,
      'tenantId',
      'Invalid or missing tenantId.',
    );
    dims.tenantConsistency = 'INCONSISTENT';
  }

  const tc = options.tenantContext;
  if (!tc) {
    collector.add(
      WrccFindingCode.MissingTenantContext,
      'critical',
      'INCONSISTENT',
      null,
      null,
      'options.tenantContext',
      'Verified TenantContext is required (fail-closed).',
      ['options.tenantContext'],
    );
    dims.tenantConsistency = 'INCONSISTENT';
  } else if (tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped') {
    collector.add(
      WrccFindingCode.UntrustedTenantContext,
      'critical',
      'INCONSISTENT',
      null,
      null,
      'options.tenantContext',
      'TenantContext must come from auth_token with strict_row_scoped isolation.',
    );
    dims.tenantConsistency = 'INCONSISTENT';
  } else if (tenantId && tc.tenantId !== tenantId) {
    collector.add(
      WrccFindingCode.TenantMismatch,
      'critical',
      'INCONSISTENT',
      null,
      null,
      'tenantId',
      `Assessment tenantId "${tenantId}" does not match verified TenantContext "${tc.tenantId}".`,
    );
    dims.tenantConsistency = 'INCONSISTENT';
  }

  // 3. Declared warehouse, product, batch & MW-GAP-10 access grant
  let declaredWarehouseId: WarehouseId | null = null;
  if (rawInput.declaredWarehouseId !== undefined && rawInput.declaredWarehouseId !== null) {
    const whRes = validateWarehouseId(rawInput.declaredWarehouseId, 'declaredWarehouseId');
    if (!whRes.valid) {
      collector.add(
        WrccFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        IntegrationSourceDomain.P36Warehouse,
        null,
        'declaredWarehouseId',
        'Invalid declaredWarehouseId.',
      );
      dims.warehouseAndAccess = 'INCONSISTENT';
    } else {
      declaredWarehouseId = whRes.value;
    }
  } else if (options.requireExplicitWarehouseScope !== false) {
    collector.add(
      WrccFindingCode.MissingWarehouseEvidence,
      'error',
      'UNSUPPORTED',
      IntegrationSourceDomain.P36Warehouse,
      null,
      'declaredWarehouseId',
      'Explicit declaredWarehouseId is required; warehouse scope is never inferred.',
      ['declaredWarehouseId'],
    );
    dims.warehouseAndAccess = maxClassification(dims.warehouseAndAccess, 'UNSUPPORTED');
  }

  const grant = options.warehouseAccessGrant;
  if (grant !== undefined && grant !== null) {
    if (tc && grant.tenantId !== tc.tenantId) {
      collector.add(
        WrccFindingCode.TenantMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P36Warehouse,
        null,
        'options.warehouseAccessGrant.tenantId',
        'WarehouseAccessGrant tenantId does not match verified TenantContext.',
      );
      dims.tenantConsistency = 'INCONSISTENT';
    }
    if (grant.status === 'unavailable') {
      if (declaredWarehouseId) {
        collector.add(
          WrccFindingCode.WarehouseAccessUnavailable,
          'critical',
          'INCONSISTENT',
          IntegrationSourceDomain.P36Warehouse,
          null,
          'options.warehouseAccessGrant',
          'Warehouse access grant is unavailable; fails closed (MW-GAP-10).',
        );
        dims.warehouseAndAccess = 'INCONSISTENT';
      }
    } else if (
      grant.status === 'explicit_allowlist' &&
      declaredWarehouseId &&
      !grant.allowedWarehouseIds.includes(declaredWarehouseId)
    ) {
      collector.add(
        WrccFindingCode.WarehouseAccessDenied,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P36Warehouse,
        null,
        'declaredWarehouseId',
        `Warehouse "${declaredWarehouseId}" is denied by WarehouseAccessGrant allowlist (MW-GAP-10).`,
      );
      dims.warehouseAndAccess = 'INCONSISTENT';
    }
  } else if (options.requireExplicitWarehouseScope !== false && declaredWarehouseId) {
    collector.add(
      WrccFindingCode.WarehouseAccessUnavailable,
      'warning',
      'UNVERIFIED',
      IntegrationSourceDomain.P36Warehouse,
      null,
      'options.warehouseAccessGrant',
      'No WarehouseAccessGrant provided; warehouse authorization cannot be verified (MW-GAP-10).',
      ['options.warehouseAccessGrant'],
    );
    dims.warehouseAndAccess = maxClassification(dims.warehouseAndAccess, 'UNVERIFIED');
  }

  const declaredProductId =
    rawInput.declaredProductId === undefined || rawInput.declaredProductId === null
      ? null
      : (validateSafeId(rawInput.declaredProductId) as ProductId | null);
  let declaredBatchId: BatchId | null = null;
  if (rawInput.declaredBatchId !== undefined && rawInput.declaredBatchId !== null) {
    const bRes = validateBatchIdentifierStrict(rawInput.declaredBatchId, 'declaredBatchId');
    if (!bRes.valid) {
      collector.add(
        WrccFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        IntegrationSourceDomain.P34BatchFefo,
        null,
        'declaredBatchId',
        'Invalid declaredBatchId.',
      );
      dims.reservationProductAndBatch = 'INCONSISTENT';
    } else {
      declaredBatchId = bRes.value as BatchId;
    }
  }

  // 4. Provenance, version, duplicate & freshness validator
  const seenSourceRefs = new Map<string, string>();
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
        WrccFindingCode.MalformedInput,
        'error',
        'INCONSISTENT',
        domain,
        null,
        fieldPrefix,
        `${fieldPrefix} must be a plain object.`,
      );
      dims.provenanceAndVersions = 'INCONSISTENT';
      return null;
    }
    const sourceRefId = validateSafeId(rawProv.sourceRefId);
    const schemaVersion = validateSafeId(rawProv.schemaVersion);
    if (!sourceRefId || !schemaVersion) {
      collector.add(
        WrccFindingCode.InvalidIdentifier,
        'error',
        'INCONSISTENT',
        domain,
        sourceRefId,
        fieldPrefix,
        `${fieldPrefix} requires valid sourceRefId and schemaVersion.`,
      );
      dims.provenanceAndVersions = 'INCONSISTENT';
      return null;
    }

    if (!allowedVersions.includes(schemaVersion)) {
      collector.add(
        WrccFindingCode.UnsupportedSourceVersion,
        'error',
        'INCONSISTENT',
        domain,
        sourceRefId,
        `${fieldPrefix}.schemaVersion`,
        `Unsupported schemaVersion "${schemaVersion}" for ${domain}.`,
      );
      dims.provenanceAndVersions = 'INCONSISTENT';
    }

    if (rawProv.isComplete === false) {
      collector.add(
        WrccFindingCode.IncompleteEvidenceMetadata,
        'warning',
        'INCOMPLETE',
        domain,
        sourceRefId,
        `${fieldPrefix}.isComplete`,
        `${fieldPrefix} marks evidence snapshot incomplete.`,
        [`${fieldPrefix}.completeSnapshot`],
      );
      dims.provenanceAndVersions = maxClassification(dims.provenanceAndVersions, 'INCOMPLETE');
    }

    if (rawProv.verified !== true) {
      collector.add(
        WrccFindingCode.UnverifiedSourceEvidence,
        'warning',
        'UNVERIFIED',
        domain,
        sourceRefId,
        `${fieldPrefix}.verified`,
        `${fieldPrefix} evidence is marked unverified.`,
      );
      dims.provenanceAndVersions = maxClassification(dims.provenanceAndVersions, 'UNVERIFIED');
    }

    const sig = `${schemaVersion}|${String(rawProv.snapshotId ?? 'NO_SNAP')}|${String(rawProv.observedAt ?? 'NO_TS')}`;
    const existingSig = seenSourceRefs.get(sourceRefId);
    if (existingSig !== undefined) {
      if (existingSig !== sig) {
        collector.add(
          WrccFindingCode.ConflictingDuplicateEvidence,
          'critical',
          'INCONSISTENT',
          domain,
          sourceRefId,
          `${fieldPrefix}.sourceRefId`,
          `Duplicate sourceRefId "${sourceRefId}" carries conflicting metadata.`,
        );
        dims.provenanceAndVersions = 'INCONSISTENT';
      } else {
        collector.add(
          WrccFindingCode.DuplicateEvidenceIdentifier,
          'warning',
          'INCOMPLETE',
          domain,
          sourceRefId,
          `${fieldPrefix}.sourceRefId`,
          `Duplicate sourceRefId "${sourceRefId}" encountered.`,
        );
        dims.provenanceAndVersions = maxClassification(dims.provenanceAndVersions, 'INCOMPLETE');
      }
    } else {
      seenSourceRefs.set(sourceRefId, sig);
    }

    let freshness: FreshnessStatus = 'MISSING_TIMESTAMP';
    if (rawProv.observedAt !== undefined && rawProv.observedAt !== null) {
      const ts: { readonly valid: true; readonly value: NormalizedTimestamp } | { readonly valid: false; readonly explanation: string } =
        parseStrictIsoTimestamp(rawProv.observedAt, `${fieldPrefix}.observedAt`);
      if (!ts.valid) {
        collector.add(
          WrccFindingCode.InvalidTimestamp,
          'error',
          'INCONSISTENT',
          domain,
          sourceRefId,
          `${fieldPrefix}.observedAt`,
          `Invalid ISO-8601 observedAt on ${fieldPrefix}.`,
        );
        dims.provenanceAndVersions = 'INCONSISTENT';
      } else if (!refTimeParsed) {
        freshness = 'UNVERIFIED_NO_REFERENCE_TIME';
        collector.add(
          WrccFindingCode.UnverifiedReferenceTime,
          'warning',
          'UNVERIFIED',
          domain,
          sourceRefId,
          `${fieldPrefix}.observedAt`,
          `Freshness cannot be verified for ${fieldPrefix} without options.referenceTime.`,
        );
        dims.provenanceAndVersions = maxClassification(dims.provenanceAndVersions, 'UNVERIFIED');
      } else if (
        !refTimeParsed.valid ||
        typeof options.maxAgeMs !== 'number' ||
        !Number.isFinite(options.maxAgeMs) ||
        options.maxAgeMs < 0
      ) {
        freshness = 'UNVERIFIED_NO_REFERENCE_TIME';
        collector.add(
          WrccFindingCode.InvalidTimestamp,
          'error',
          'INCONSISTENT',
          domain,
          sourceRefId,
          'options.referenceTime',
          'Invalid options.referenceTime or options.maxAgeMs.',
        );
        dims.provenanceAndVersions = 'INCONSISTENT';
      } else if (ts.value.epochMs > refTimeParsed.value.epochMs) {
        freshness = 'FUTURE_DATED';
        collector.add(
          WrccFindingCode.FutureDatedEvidence,
          'error',
          'INCONSISTENT',
          domain,
          sourceRefId,
          `${fieldPrefix}.observedAt`,
          `${fieldPrefix}.observedAt is future-dated relative to referenceTime.`,
        );
        dims.provenanceAndVersions = 'INCONSISTENT';
      } else if (refTimeParsed.value.epochMs - ts.value.epochMs > options.maxAgeMs) {
        freshness = 'STALE';
        collector.add(
          WrccFindingCode.StaleEvidence,
          'warning',
          'UNVERIFIED',
          domain,
          sourceRefId,
          `${fieldPrefix}.observedAt`,
          `${fieldPrefix}.observedAt exceeds maxAgeMs.`,
        );
        dims.provenanceAndVersions = maxClassification(dims.provenanceAndVersions, 'UNVERIFIED');
      } else {
        freshness = 'FRESH';
      }
    } else {
      collector.add(
        WrccFindingCode.IncompleteEvidenceMetadata,
        'warning',
        'INCOMPLETE',
        domain,
        sourceRefId,
        `${fieldPrefix}.observedAt`,
        `${fieldPrefix} is missing observedAt timestamp.`,
        [`${fieldPrefix}.observedAt`],
      );
      dims.provenanceAndVersions = maxClassification(dims.provenanceAndVersions, 'INCOMPLETE');
    }
    provenanceFreshness[sourceRefId] = freshness;
    return sourceRefId;
  };

  // 5. Warehouse evidence (P3.6)
  const whEv = isPlainObject(rawInput.warehouseEvidence)
    ? (rawInput.warehouseEvidence as unknown as RawWarehouseEvidenceRef)
    : null;
  if (!whEv) {
    collector.add(
      WrccFindingCode.MissingWarehouseEvidence,
      'warning',
      'INCOMPLETE',
      IntegrationSourceDomain.P36Warehouse,
      null,
      'warehouseEvidence',
      'P3.6 warehouse evidence is missing.',
      ['warehouseEvidence'],
    );
    dims.warehouseAndAccess = maxClassification(dims.warehouseAndAccess, 'INCOMPLETE');
  } else {
    const whRef = checkProvenance(
      whEv.provenance,
      IntegrationSourceDomain.P36Warehouse,
      SUPPORTED_WRCC_SOURCE_VERSIONS.warehouse,
      'warehouseEvidence.provenance',
    );
    if (tenantId && whEv.tenantId !== tenantId) {
      collector.add(
        WrccFindingCode.TenantMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P36Warehouse,
        whRef,
        'warehouseEvidence.tenantId',
        `Warehouse evidence tenantId "${whEv.tenantId}" mismatches "${tenantId}".`,
      );
      dims.tenantConsistency = 'INCONSISTENT';
    }
    if (declaredWarehouseId && whEv.warehouseId !== declaredWarehouseId) {
      collector.add(
        WrccFindingCode.WarehouseMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P36Warehouse,
        whRef,
        'warehouseEvidence.warehouseId',
        `Warehouse evidence warehouseId "${whEv.warehouseId}" mismatches declared "${declaredWarehouseId}".`,
      );
      dims.warehouseAndAccess = 'INCONSISTENT';
    }
  }

  // 6. Reservation evidence (P3.5) — NEVER infer missing warehouseId!
  const resEv = isPlainObject(rawInput.reservationEvidence)
    ? (rawInput.reservationEvidence as unknown as RawReservationEvidenceRef)
    : null;
  if (!resEv) {
    collector.add(
      WrccFindingCode.MissingReservationEvidence,
      'warning',
      'INCOMPLETE',
      IntegrationSourceDomain.P35Reservation,
      null,
      'reservationEvidence',
      'P3.5 reservation evidence is missing.',
      ['reservationEvidence'],
    );
    dims.reservationWarehouseAssociation = maxClassification(
      dims.reservationWarehouseAssociation,
      'INCOMPLETE',
    );
    dims.reservationProductAndBatch = maxClassification(
      dims.reservationProductAndBatch,
      'INCOMPLETE',
    );
  } else {
    const resRef = checkProvenance(
      resEv.provenance,
      IntegrationSourceDomain.P35Reservation,
      SUPPORTED_WRCC_SOURCE_VERSIONS.reservation,
      'reservationEvidence.provenance',
    );
    if (tenantId && resEv.tenantId !== tenantId) {
      collector.add(
        WrccFindingCode.TenantMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P35Reservation,
        resRef,
        'reservationEvidence.tenantId',
        `Reservation tenantId "${resEv.tenantId}" mismatches "${tenantId}".`,
      );
      dims.tenantConsistency = 'INCONSISTENT';
    }
    if (resEv.warehouseId === undefined || resEv.warehouseId === null) {
      collector.add(
        WrccFindingCode.MissingReservationWarehouseIdentity,
        'warning',
        'UNSUPPORTED',
        IntegrationSourceDomain.P35Reservation,
        resRef,
        'reservationEvidence.warehouseId',
        'P3.5 ReservationIdentity/ReservationAllocationIdentity lacks first-class warehouseId; warehouse association is UNSUPPORTED and never inferred.',
        ['reservationEvidence.warehouseId'],
      );
      dims.reservationWarehouseAssociation = maxClassification(
        dims.reservationWarehouseAssociation,
        'UNSUPPORTED',
      );
    } else if (declaredWarehouseId && resEv.warehouseId !== declaredWarehouseId) {
      collector.add(
        WrccFindingCode.WarehouseMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P35Reservation,
        resRef,
        'reservationEvidence.warehouseId',
        `Reservation warehouseId "${resEv.warehouseId}" mismatches declared "${declaredWarehouseId}".`,
      );
      dims.reservationWarehouseAssociation = 'INCONSISTENT';
    }
    if (declaredProductId && resEv.productId !== declaredProductId) {
      collector.add(
        WrccFindingCode.ProductMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P35Reservation,
        resRef,
        'reservationEvidence.productId',
        `Reservation productId "${resEv.productId}" mismatches declared "${declaredProductId}".`,
      );
      dims.reservationProductAndBatch = 'INCONSISTENT';
    }
    if (declaredBatchId && resEv.batchId && resEv.batchId !== declaredBatchId) {
      collector.add(
        WrccFindingCode.BatchMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P35Reservation,
        resRef,
        'reservationEvidence.batchId',
        `Reservation batchId "${resEv.batchId}" mismatches declared "${declaredBatchId}".`,
      );
      dims.reservationProductAndBatch = 'INCONSISTENT';
    } else if (declaredBatchId && (resEv.batchId === undefined || resEv.batchId === null)) {
      collector.add(
        WrccFindingCode.UnsupportedComparison,
        'info',
        'UNSUPPORTED',
        IntegrationSourceDomain.P35Reservation,
        resRef,
        'reservationEvidence.batchId',
        'Batch comparison is unsupported because reservation evidence lacks batchId.',
        ['reservationEvidence.batchId'],
      );
      dims.reservationProductAndBatch = maxClassification(
        dims.reservationProductAndBatch,
        'UNSUPPORTED',
      );
    }
  }

  // 7. Custody evidence (P3.7)
  const custEv = isPlainObject(rawInput.custodyEvidence)
    ? (rawInput.custodyEvidence as unknown as RawCustodyEvidenceRef)
    : null;
  if (!custEv) {
    collector.add(
      WrccFindingCode.MissingCustodyEvidence,
      'warning',
      'INCOMPLETE',
      IntegrationSourceDomain.P37Distribution,
      null,
      'custodyEvidence',
      'P3.7 custody evidence is missing.',
      ['custodyEvidence'],
    );
    dims.custodyLocation = maxClassification(dims.custodyLocation, 'INCOMPLETE');
  } else {
    const custRef = checkProvenance(
      custEv.provenance,
      IntegrationSourceDomain.P37Distribution,
      SUPPORTED_WRCC_SOURCE_VERSIONS.custody,
      'custodyEvidence.provenance',
    );
    if (tenantId && custEv.tenantId !== tenantId) {
      collector.add(
        WrccFindingCode.CrossTenantCustodyReference,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        custRef,
        'custodyEvidence.tenantId',
        `Cross-tenant custody record tenantId "${custEv.tenantId}" mismatches "${tenantId}".`,
      );
      dims.tenantConsistency = 'INCONSISTENT';
      dims.custodyLocation = 'INCONSISTENT';
    }
    if (tenantId && custEv.custodianTenantId && custEv.custodianTenantId !== tenantId) {
      collector.add(
        WrccFindingCode.CrossTenantCustodyReference,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        custRef,
        'custodyEvidence.custodianTenantId',
        `Cross-tenant custodian reference "${custEv.custodianTenantId}" mismatches "${tenantId}".`,
      );
      dims.tenantConsistency = 'INCONSISTENT';
      dims.custodyLocation = 'INCONSISTENT';
    }
    if (custEv.custodianKind === 'vehicle') {
      collector.add(
        WrccFindingCode.VehicleUsedAsCustodianViolation,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        custRef,
        'custodyEvidence.custodianKind',
        'A vehicle is a physical location reference only and must NEVER be classified as responsible custodian.',
      );
      dims.vehicleAndHandover = 'INCONSISTENT';
    }
    if (
      (custEv.locationKind === 'origin_warehouse' ||
        custEv.locationKind === 'destination_warehouse' ||
        custEv.locationKind === 'receiving_inspection' ||
        custEv.locationKind === 'quarantine') &&
      custEv.warehouseId &&
      declaredWarehouseId &&
      custEv.warehouseId !== declaredWarehouseId
    ) {
      collector.add(
        WrccFindingCode.CustodyLocationMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        custRef,
        'custodyEvidence.warehouseId',
        `Custody physical warehouse "${custEv.warehouseId}" mismatches declared warehouse "${declaredWarehouseId}".`,
      );
      dims.custodyLocation = 'INCONSISTENT';
    }
    if (declaredProductId && custEv.productId && custEv.productId !== declaredProductId) {
      collector.add(
        WrccFindingCode.ProductMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        custRef,
        'custodyEvidence.productId',
        `Custody productId "${custEv.productId}" mismatches declared "${declaredProductId}".`,
      );
      dims.reservationProductAndBatch = 'INCONSISTENT';
    }
    if (declaredBatchId && custEv.batchId && custEv.batchId !== declaredBatchId) {
      collector.add(
        WrccFindingCode.BatchMismatch,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        custRef,
        'custodyEvidence.batchId',
        `Custody batchId "${custEv.batchId}" mismatches declared "${declaredBatchId}".`,
      );
      dims.reservationProductAndBatch = 'INCONSISTENT';
    }
  }

  // 8. Transfer evidence (P3.7)
  const trEv = isPlainObject(rawInput.transferEvidence)
    ? (rawInput.transferEvidence as unknown as RawTransferEvidenceRef)
    : null;
  if (!trEv) {
    if (options.requireTransferEvidence === true) {
      collector.add(
        WrccFindingCode.IncompleteEvidenceMetadata,
        'warning',
        'INCOMPLETE',
        IntegrationSourceDomain.P37Distribution,
        null,
        'transferEvidence',
        'Required transfer evidence is missing.',
        ['transferEvidence'],
      );
      dims.transferEndpoints = maxClassification(dims.transferEndpoints, 'INCOMPLETE');
    }
  } else {
    const trRef = checkProvenance(
      trEv.provenance,
      IntegrationSourceDomain.P37Distribution,
      SUPPORTED_WRCC_SOURCE_VERSIONS.transfer,
      'transferEvidence.provenance',
    );
    if (
      tenantId &&
      (trEv.tenantId !== tenantId ||
        trEv.sourceTenantId !== tenantId ||
        trEv.destinationTenantId !== tenantId)
    ) {
      collector.add(
        WrccFindingCode.CrossTenantTransferReference,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        trRef,
        'transferEvidence',
        'Transfer references cross-tenant source or destination.',
      );
      dims.tenantConsistency = 'INCONSISTENT';
      dims.transferEndpoints = 'INCONSISTENT';
    }
    if (trEv.sourceWarehouseId === trEv.destinationWarehouseId) {
      collector.add(
        WrccFindingCode.InvalidTransferEndpoints,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        trRef,
        'transferEvidence',
        `Transfer sourceWarehouseId and destinationWarehouseId cannot both be "${trEv.sourceWarehouseId}".`,
      );
      dims.transferEndpoints = 'INCONSISTENT';
    }
  }

  // 9. Handover & vehicle evidence (P3.7)
  const hoEv = isPlainObject(rawInput.handoverEvidence)
    ? (rawInput.handoverEvidence as unknown as RawHandoverEvidenceRef)
    : null;
  if (!hoEv) {
    if (options.requireHandoverEvidence === true) {
      collector.add(
        WrccFindingCode.MissingOrIncompleteHandover,
        'warning',
        'INCOMPLETE',
        IntegrationSourceDomain.P37Distribution,
        null,
        'handoverEvidence',
        'Explicit handover evidence is required when requireHandoverEvidence is true.',
        ['handoverEvidence'],
      );
      dims.vehicleAndHandover = maxClassification(dims.vehicleAndHandover, 'INCOMPLETE');
    }
  } else {
    const hoRef = checkProvenance(
      hoEv.provenance,
      IntegrationSourceDomain.P37Distribution,
      SUPPORTED_WRCC_SOURCE_VERSIONS.handover,
      'handoverEvidence.provenance',
    );
    if (tenantId && hoEv.tenantId !== tenantId) {
      collector.add(
        WrccFindingCode.CrossTenantCustodyReference,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        hoRef,
        'handoverEvidence.tenantId',
        `Handover tenantId "${hoEv.tenantId}" mismatches "${tenantId}".`,
      );
      dims.tenantConsistency = 'INCONSISTENT';
      dims.vehicleAndHandover = 'INCONSISTENT';
    }
    if (hoEv.custodianKind === 'vehicle') {
      collector.add(
        WrccFindingCode.VehicleUsedAsCustodianViolation,
        'critical',
        'INCONSISTENT',
        IntegrationSourceDomain.P37Distribution,
        hoRef,
        'handoverEvidence.custodianKind',
        'Vehicle reference alone is never proof of handover or custodian responsibility.',
      );
      dims.vehicleAndHandover = 'INCONSISTENT';
    }
    if (!hoEv.explicitHandoverConfirmed || !hoEv.handedOverByActorId || !hoEv.receivedByActorId) {
      collector.add(
        WrccFindingCode.MissingOrIncompleteHandover,
        'warning',
        'INCOMPLETE',
        IntegrationSourceDomain.P37Distribution,
        hoRef,
        'handoverEvidence',
        'Handover requires explicitHandoverConfirmed=true, handedOverByActorId, and receivedByActorId.',
        ['handoverEvidence.confirmation'],
      );
      dims.vehicleAndHandover = maxClassification(dims.vehicleAndHandover, 'INCOMPLETE');
    }
  }

  // 10. Explicit duplicateEvidenceRefs check
  if (Array.isArray(rawInput.duplicateEvidenceRefs)) {
    const allAllowed = [
      ...SUPPORTED_WRCC_SOURCE_VERSIONS.warehouse,
      ...SUPPORTED_WRCC_SOURCE_VERSIONS.reservation,
      ...SUPPORTED_WRCC_SOURCE_VERSIONS.custody,
      ...SUPPORTED_WRCC_SOURCE_VERSIONS.transfer,
      ...SUPPORTED_WRCC_SOURCE_VERSIONS.handover,
    ];
    for (let i = 0; i < rawInput.duplicateEvidenceRefs.length; i += 1) {
      checkProvenance(
        rawInput.duplicateEvidenceRefs[i],
        IntegrationSourceDomain.P37Distribution,
        allAllowed,
        `duplicateEvidenceRefs[${i}]`,
      );
    }
  }

  // 11. Aggregate classification via deterministic precedence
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
    contractVersion: WRCC_CONTRACT_VERSION,
    assessmentId,
    tenantId,
    warehouseId: declaredWarehouseId,
    productId: declaredProductId,
    batchId: declaredBatchId,
    dimensionSummary: dims,
    findings: collector.list,
    truncatedFindingCount: collector.truncated,
    missingEvidence: [...collector.missing].sort(compareAscii),
    unsupportedLimitations,
    provenanceFreshness,
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: WRCC_NON_CLAIMS,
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

export function serializeWrccResultDeterministically(value: unknown): string {
  return JSON.stringify(canonicalizeForJson(value));
}
