/**
 * P7.09 — Read-Only Location-Level Inventory Visibility & Deterministic
 * Reconciliation Engine.
 *
 * Combines P7 metadata-only `StockPlacementRecord` references with canonical
 * P3.3 authoritative stock records strictly in read-only mode.
 *
 * GUARANTEES:
 * - P3.3 `StockLedgerService` remains the SOLE stock quantity authority.
 * - NEVER infers stock quantities from `StockPlacementRecord` metadata.
 * - Missing, stale, incomplete, or ambiguous evidence stays explicitly
 *   `unavailable` / `unknown` / `ambiguous_version` — NEVER coerced to `0`.
 * - Zero automatic corrections, adjustments, movements, reservations, or posting.
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `eval`, or `new Function`.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 */

import type { ProjectedWarehousePositionRecord } from '../modules/core-distribution/inventory/warehouseProjection.ts';
import type { BatchId } from '../../src/shared/batchInventory.ts';
import type { ProductId } from '../../src/shared/catalogue.ts';
import type { UnitId } from '../../src/shared/catalogueTaxonomy.ts';
import {
  INVENTORY_PERMISSIONS,
  resolveMovementWarehouseAttribution,
  type InventoryTransactionId,
  type StockBalanceRecord,
  type StockMovementId,
  type StockMovementRecord,
  type StockTransactionRecord,
} from '../../src/shared/inventory.ts';
import { evaluateGovernanceGuard } from '../../src/shared/security.ts';
import { WAREHOUSE_PERMISSIONS } from '../../src/shared/warehouse.ts';
import type {
  WarehouseLocationId,
  WarehouseLocationRecord,
} from '../../src/shared/warehouseLocationContracts.ts';
import {
  LocationVisibilityErrorCode,
  WAREHOUSE_VISIBILITY_CONTRACT_VERSION,
  WAREHOUSE_VISIBILITY_NON_CLAIMS,
  MAX_VISIBILITY_RECORDS_PER_QUERY,
  type AuthoritativeQuantityState,
  type AuthoritativeStockSourceKind,
  type AuthoritativeStockView,
  type LocationReconciliationFinding,
  type LocationReconciliationStatus,
  type LocationVisibilityAndReconciliationResult,
  type LocationVisibilityEntry,
  type LocationVisibilityQueryRequest,
  type LocationVisibilityReadinessSnapshot,
  type PlacementMetadataSummary,
  type SourceCompletenessStatus,
  type SourceFreshnessStatus,
} from '../../src/shared/warehouseLocationVisibilityContracts.ts';
import type { StockPlacementId, StockPlacementRecord } from '../../src/shared/warehousePutawayContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import type { StockBatchRef, StockPackagingRef } from '../../src/shared/warehouseStockDimensions.ts';
import { validateStockPlacementRecord } from './putawayGovernance.ts';
import { scanUntrustedInput } from './reliabilityFoundation.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_ISO_UTC_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/;

const FORBIDDEN_CALLER_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'actorid',
  'actorkind',
  'principal',
  'roleids',
  'permissions',
  'warehouseaccessgrant',
  'bypassauth',
  'overrideauthority',
  'autocorrect',
  'enablewarehouseposting',
  'livedatabasereconciliationverified',
]);

function isValidStrictId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    !CONTROL_CHAR_PATTERN.test(value) &&
    STRICT_ID_PATTERN.test(value)
  );
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  for (const key of Reflect.ownKeys(value as object)) {
    const desc = Object.getOwnPropertyDescriptor(value as object, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

/**
 * Pure Gregorian ISO-8601 UTC parser converting `YYYY-MM-DDTHH:MM:SS(.f*)Z`
 * into integer epoch seconds without using `new Date()` or `Date.now()`.
 */
function parseIsoUtcToEpochSeconds(iso: string): bigint | null {
  const m = STRICT_ISO_UTC_PATTERN.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > maxDay) return null;

  // Howard Hinnant civil-to-days algorithm (exact integer arithmetic)
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = month + (month > 2 ? -3 : 9);
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const daysSinceEpoch = BigInt(era * 146097 + doe - 719468);
  return daysSinceEpoch * 86400n + BigInt(hour * 3600 + minute * 60 + second);
}

/**
 * Deterministic freshness classifier using explicit caller-supplied timestamps
 * and explicit policy threshold. Never invents a default staleness SLA.
 */
export function evaluateSnapshotFreshness(params: {
  readonly asOfUtc: string | null;
  readonly evaluationTimeUtc: string;
  readonly maxFreshnessAgeSecondsPolicy: number | null;
}): SourceFreshnessStatus {
  if (params.asOfUtc === null) return 'unknown';
  const asOfSec = parseIsoUtcToEpochSeconds(params.asOfUtc);
  const evalSec = parseIsoUtcToEpochSeconds(params.evaluationTimeUtc);
  if (asOfSec === null || evalSec === null) return 'unknown';
  // Snapshot claiming future timestamp relative to evaluation time is untrusted/unknown
  if (asOfSec > evalSec) return 'unknown';
  if (
    params.maxFreshnessAgeSecondsPolicy === null ||
    !Number.isSafeInteger(params.maxFreshnessAgeSecondsPolicy) ||
    params.maxFreshnessAgeSecondsPolicy < 0
  ) {
    return 'unknown';
  }
  const age = evalSec - asOfSec;
  return age <= BigInt(params.maxFreshnessAgeSecondsPolicy) ? 'fresh' : 'stale';
}

function failResult(params: {
  readonly code: LocationVisibilityErrorCode;
  readonly reason: string;
  readonly tenantId?: LocationVisibilityQueryRequest['targetTenantId'] | null;
  readonly warehouseId?: LocationVisibilityQueryRequest['warehouseId'] | null;
  readonly evaluationTimeUtc?: string | null;
  readonly reconciliationStatus?: LocationReconciliationStatus;
}): LocationVisibilityAndReconciliationResult {
  return deepFreeze({
    ok: false,
    code: params.code,
    reason: params.reason,
    contractVersion: WAREHOUSE_VISIBILITY_CONTRACT_VERSION,
    tenantId: params.tenantId ?? null,
    warehouseId: params.warehouseId ?? null,
    evaluationTimeUtc: params.evaluationTimeUtc ?? null,
    sourceFreshness: 'unavailable',
    sourceCompleteness: 'unavailable',
    sourceVersion: null,
    reconciliationStatus: params.reconciliationStatus ?? 'source_unavailable',
    entries: [],
    findings: [],
    unmatchedP33MovementIds: [],
    duplicatePlacementIds: [],
    hasConflicts: params.reconciliationStatus === 'cross_tenant_denied',
    hasUnavailableData: true,
    placementDefinesQuantity: false,
    coercesMissingDataToZero: false,
    autoCorrected: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    liveDatabaseReconciliationVerified: false,
    warehousePostingEnabled: false,
    soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  });
}

function toPlacementSummary(p: StockPlacementRecord): PlacementMetadataSummary {
  return {
    placementId: p.placementId,
    status: p.status,
    version: p.version,
    updatedAtUtc: p.updatedAtUtc,
    handlingUnitId: p.handlingUnitId,
    receivingSessionId: p.receivingSessionId,
    p33TransactionId: p.p33ReconciliationRef?.transactionId ?? null,
    p33MovementId: p.p33ReconciliationRef?.movementId ?? null,
  };
}

function pickOverallReconciliationStatus(
  statuses: ReadonlySet<LocationReconciliationStatus>,
): LocationReconciliationStatus {
  const priority: readonly LocationReconciliationStatus[] = [
    'cross_tenant_denied',
    'ambiguous_source_version',
    'source_unavailable',
    'cross_warehouse_mismatch',
    'location_mismatch',
    'duplicate_placement_ref',
    'product_mismatch',
    'batch_mismatch',
    'base_unit_mismatch',
    'incomplete_source',
    'stale_snapshot',
    'placement_without_stock_evidence',
    'missing_placement_metadata',
    'matched',
  ];
  for (const s of priority) {
    if (statuses.has(s)) return s;
  }
  return 'matched';
}

interface EntryBucket {
  readonly key: string;
  readonly locationId: WarehouseLocationId | null;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  baseUnitId: UnitId | null;
  confirmedPlacements: StockPlacementRecord[];
  plannedPlacements: StockPlacementRecord[];
  movements: StockMovementRecord[];
  statuses: Set<LocationReconciliationStatus>;
  reasons: Set<string>;
}

/**
 * Builds deterministic, strictly read-only location-level inventory visibility
 * entries and reconciliation findings combining P7 `StockPlacementRecord`
 * metadata with authoritative P3.3 stock records.
 */
export function buildLocationInventoryVisibilityAndReconciliation(
  request: LocationVisibilityQueryRequest,
): LocationVisibilityAndReconciliationResult {
  if (!request || typeof request !== 'object') {
    return failResult({
      code: LocationVisibilityErrorCode.MalformedInput,
      reason: 'Visibility query request must be an object.',
    });
  }

  // 1. Scan untrusted callerMetadata for hostile structures or forged authority overrides
  if (request.callerMetadata !== undefined) {
    const scan = scanUntrustedInput(
      request.callerMetadata,
      FORBIDDEN_CALLER_OVERRIDE_KEYS,
      LocationVisibilityErrorCode.ForgedClientClaim as unknown as WarehouseReliabilityErrorCode,
    );
    if (!scan.ok) {
      return failResult({
        code:
          scan.code === WarehouseReliabilityErrorCode.HostileInput
            ? LocationVisibilityErrorCode.HostileInput
            : LocationVisibilityErrorCode.ForgedClientClaim,
        reason: scan.reason ?? 'Forged or hostile callerMetadata rejected.',
      });
    }
  }

  // 2. Validate evaluationTimeUtc & freshness policy
  if (typeof request.evaluationTimeUtc !== 'string' || parseIsoUtcToEpochSeconds(request.evaluationTimeUtc) === null) {
    return failResult({
      code: LocationVisibilityErrorCode.MalformedInput,
      reason: 'evaluationTimeUtc must be a valid strict ISO-8601 UTC timestamp.',
    });
  }
  if (
    request.maxFreshnessAgeSecondsPolicy !== null &&
    (!Number.isSafeInteger(request.maxFreshnessAgeSecondsPolicy) || request.maxFreshnessAgeSecondsPolicy < 0)
  ) {
    return failResult({
      code: LocationVisibilityErrorCode.MalformedInput,
      reason: 'maxFreshnessAgeSecondsPolicy must be null or a non-negative safe integer.',
      evaluationTimeUtc: request.evaluationTimeUtc,
    });
  }

  // 3. Server-verified tenant context, cross-tenant denial, RBAC & WarehouseAccessGrant
  const tc = request.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return failResult({
      code: LocationVisibilityErrorCode.UnverifiedTenantContext,
      reason: 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
      evaluationTimeUtc: request.evaluationTimeUtc,
    });
  }
  if (
    !request.principal ||
    !isValidStrictId(request.principal.actorId) ||
    request.principal.tenantId !== tc.tenantId ||
    request.targetTenantId !== tc.tenantId
  ) {
    return failResult({
      code: LocationVisibilityErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant visibility query denied.',
      tenantId: tc.tenantId,
      evaluationTimeUtc: request.evaluationTimeUtc,
      reconciliationStatus: 'cross_tenant_denied',
    });
  }

  const invRead = evaluateGovernanceGuard({
    principal: request.principal,
    targetTenantId: tc.tenantId,
    requiredPermission: INVENTORY_PERMISSIONS.READ,
    isStateMutating: false,
  });
  const whRead = evaluateGovernanceGuard({
    principal: request.principal,
    targetTenantId: tc.tenantId,
    requiredPermission: WAREHOUSE_PERMISSIONS.READ,
    isStateMutating: false,
  });
  if (!invRead.allowed && !whRead.allowed) {
    return failResult({
      code: LocationVisibilityErrorCode.PermissionDenied,
      reason: 'Actor lacks inventory:read or warehouse:read permission.',
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      evaluationTimeUtc: request.evaluationTimeUtc,
    });
  }

  const grant = request.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return failResult({
      code: LocationVisibilityErrorCode.WarehouseAccessUnavailable,
      reason: 'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      evaluationTimeUtc: request.evaluationTimeUtc,
    });
  }
  if (grant.tenantId !== tc.tenantId) {
    return failResult({
      code: LocationVisibilityErrorCode.CrossTenantDenied,
      reason: 'WarehouseAccessGrant tenant mismatch.',
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      evaluationTimeUtc: request.evaluationTimeUtc,
      reconciliationStatus: 'cross_tenant_denied',
    });
  }
  if (!isValidStrictId(request.warehouseId) || !grant.allowedWarehouseIds.includes(request.warehouseId)) {
    return failResult({
      code: LocationVisibilityErrorCode.WarehouseAccessDenied,
      reason: `Actor is not authorized for warehouse "${request.warehouseId}".`,
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      evaluationTimeUtc: request.evaluationTimeUtc,
    });
  }

  // 4. Collection bounds checks
  if (
    !Array.isArray(request.locations) ||
    !Array.isArray(request.placements) ||
    request.locations.length > MAX_VISIBILITY_RECORDS_PER_QUERY ||
    request.placements.length > MAX_VISIBILITY_RECORDS_PER_QUERY
  ) {
    return failResult({
      code: LocationVisibilityErrorCode.MalformedInput,
      reason: `locations and placements must be arrays bounded to ${MAX_VISIBILITY_RECORDS_PER_QUERY} items.`,
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      evaluationTimeUtc: request.evaluationTimeUtc,
    });
  }

  // 5. Cross-tenant verification on authoritative P3.3 source
  const src = request.authoritativeStockSource;
  if (src !== null) {
    if (src.tenantId !== tc.tenantId) {
      return failResult({
        code: LocationVisibilityErrorCode.CrossTenantDenied,
        reason: 'Authoritative P3.3 stock source belongs to another tenant.',
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        evaluationTimeUtc: request.evaluationTimeUtc,
        reconciliationStatus: 'cross_tenant_denied',
      });
    }
    for (const b of src.balances) {
      if (b.tenantId !== tc.tenantId) {
        return failResult({
          code: LocationVisibilityErrorCode.CrossTenantDenied,
          reason: `StockBalanceRecord for product "${b.productId}" belongs to another tenant.`,
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          evaluationTimeUtc: request.evaluationTimeUtc,
          reconciliationStatus: 'cross_tenant_denied',
        });
      }
    }
    for (const p of src.projections) {
      const projTenantId =
        p.identity.warehouseScope === 'attributed'
          ? p.identity.position.tenantId
          : p.identity.tenantId;
      if (projTenantId !== tc.tenantId) {
        return failResult({
          code: LocationVisibilityErrorCode.CrossTenantDenied,
          reason: `ProjectedWarehousePositionRecord "${p.positionKey}" belongs to another tenant.`,
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          evaluationTimeUtc: request.evaluationTimeUtc,
          reconciliationStatus: 'cross_tenant_denied',
        });
      }
    }
    for (const tx of src.transactions) {
      if (tx.tenantId !== tc.tenantId) {
        return failResult({
          code: LocationVisibilityErrorCode.CrossTenantDenied,
          reason: `StockTransactionRecord "${tx.id}" belongs to another tenant.`,
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          evaluationTimeUtc: request.evaluationTimeUtc,
          reconciliationStatus: 'cross_tenant_denied',
        });
      }
    }
    for (const mv of src.movements) {
      if (mv.tenantId !== tc.tenantId) {
        return failResult({
          code: LocationVisibilityErrorCode.CrossTenantDenied,
          reason: `StockMovementRecord "${mv.id}" belongs to another tenant.`,
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          evaluationTimeUtc: request.evaluationTimeUtc,
          reconciliationStatus: 'cross_tenant_denied',
        });
      }
    }
  }

  // 6. Index locations, batches, packaging, and P3.3 records
  const findings: LocationReconciliationFinding[] = [];
  const overallStatuses = new Set<LocationReconciliationStatus>();
  const duplicatePlacementIdSet = new Set<StockPlacementId>();
  const unmatchedMovementIdSet = new Set<StockMovementId>();

  const locationById = new Map<string, WarehouseLocationRecord>();
  for (const loc of request.locations) {
    if (loc.identity.tenantId !== tc.tenantId) {
      return failResult({
        code: LocationVisibilityErrorCode.CrossTenantDenied,
        reason: `Location "${loc.identity.locationId}" belongs to another tenant.`,
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        evaluationTimeUtc: request.evaluationTimeUtc,
        reconciliationStatus: 'cross_tenant_denied',
      });
    }
    locationById.set(loc.identity.locationId, loc);
  }

  const batchById = new Map<string, StockBatchRef>();
  for (const b of request.batches ?? []) {
    if (b.tenantId === tc.tenantId) batchById.set(b.batchId, b);
  }

  const packagingById = new Map<string, StockPackagingRef>();
  for (const pkg of request.packagingRefs ?? []) {
    if (pkg.tenantId === tc.tenantId) packagingById.set(pkg.packagingId, pkg);
  }

  const sourceKind: AuthoritativeStockSourceKind = src ? src.sourceKind : 'unavailable';
  const sourceCompleteness: SourceCompletenessStatus = src ? src.completeness : 'unavailable';
  const sourceVersion: number | null = src ? src.sourceVersion : null;
  const sourceFreshness: SourceFreshnessStatus =
    !src || src.sourceKind === 'unavailable'
      ? 'unavailable'
      : evaluateSnapshotFreshness({
          asOfUtc: src.asOfUtc,
          evaluationTimeUtc: request.evaluationTimeUtc,
          maxFreshnessAgeSecondsPolicy: request.maxFreshnessAgeSecondsPolicy,
        });

  if (!src || src.sourceKind === 'unavailable' || src.completeness === 'unavailable') {
    overallStatuses.add('source_unavailable');
    findings.push({
      code: 'source_unavailable',
      severity: 'error',
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      locationId: null,
      productId: null,
      batchId: null,
      placementIds: [],
      movementIds: [],
      detail: 'Authoritative P3.3 stock source is unavailable; quantities remain strictly null (never coerced to zero).',
    });
  } else if (src.completeness === 'incomplete') {
    overallStatuses.add('incomplete_source');
    findings.push({
      code: 'incomplete_source',
      severity: 'warning',
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      locationId: null,
      productId: null,
      batchId: null,
      placementIds: [],
      movementIds: [],
      detail: 'Authoritative P3.3 source snapshot is incomplete; reconciliation cannot assert full coverage.',
    });
  }

  if (sourceFreshness === 'stale') {
    overallStatuses.add('stale_snapshot');
    findings.push({
      code: 'stale_snapshot',
      severity: 'warning',
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      locationId: null,
      productId: null,
      batchId: null,
      placementIds: [],
      movementIds: [],
      detail: `Authoritative P3.3 snapshot (asOf "${src?.asOfUtc ?? 'null'}") exceeds maxFreshnessAgeSecondsPolicy (${request.maxFreshnessAgeSecondsPolicy}s).`,
    });
  }

  // Index P3.3 records & detect ambiguous/conflicting versions
  const balanceByProduct = new Map<string, StockBalanceRecord>();
  const projectionByProductAndBatch = new Map<string, ProjectedWarehousePositionRecord>();
  const txById = new Map<string, StockTransactionRecord>();
  const movementById = new Map<string, StockMovementRecord>();
  const ambiguousProductIds = new Set<string>();

  if (src) {
    if (src.sourceVersion !== null && (!Number.isSafeInteger(src.sourceVersion) || src.sourceVersion < 0)) {
      overallStatuses.add('ambiguous_source_version');
      findings.push({
        code: 'ambiguous_source_version',
        severity: 'error',
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        locationId: null,
        productId: null,
        batchId: null,
        placementIds: [],
        movementIds: [],
        detail: 'Authoritative sourceVersion is invalid or negative.',
      });
    }

    for (const tx of src.transactions) {
      if (txById.has(tx.id)) {
        overallStatuses.add('ambiguous_source_version');
      }
      txById.set(tx.id, tx);
    }

    for (const mv of src.movements) {
      if (movementById.has(mv.id)) {
        overallStatuses.add('ambiguous_source_version');
        ambiguousProductIds.add(mv.productId);
        findings.push({
          code: 'ambiguous_source_version',
          severity: 'error',
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          locationId: null,
          productId: mv.productId,
          batchId: null,
          placementIds: [],
          movementIds: [mv.id],
          detail: `Duplicate P3.3 movementId "${mv.id}" detected in snapshot.`,
        });
      }
      movementById.set(mv.id, mv);
    }

    for (const b of src.balances) {
      if (balanceByProduct.has(b.productId)) {
        overallStatuses.add('ambiguous_source_version');
        ambiguousProductIds.add(b.productId);
        findings.push({
          code: 'ambiguous_source_version',
          severity: 'error',
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          locationId: null,
          productId: b.productId,
          batchId: null,
          placementIds: [],
          movementIds: [],
          detail: `Conflicting duplicate StockBalanceRecord for product "${b.productId}".`,
        });
      }
      balanceByProduct.set(b.productId, b);
    }

    for (const proj of src.projections) {
      const id = proj.identity;
      if (id.warehouseScope === 'attributed' && id.position.warehouseId !== request.warehouseId) {
        continue;
      }
      const pId = id.warehouseScope === 'attributed' ? id.position.productId : id.productId;
      const bId = id.warehouseScope === 'attributed' ? id.position.batchId : id.batchId;
      const key = `${pId}\0${bId ?? ''}`;
      if (projectionByProductAndBatch.has(key)) {
        overallStatuses.add('ambiguous_source_version');
        ambiguousProductIds.add(pId);
        findings.push({
          code: 'ambiguous_source_version',
          severity: 'error',
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          locationId: null,
          productId: pId,
          batchId: bId,
          placementIds: [],
          movementIds: [],
          detail: `Conflicting duplicate warehouse projection for "${key}".`,
        });
      }
      projectionByProductAndBatch.set(key, proj);

      // Cross-check balance vs projection disagreement (single-warehouse batch-less exact comparison)
      const bal = balanceByProduct.get(pId);
      if (bal && bId === null) {
        if (bal.baseUnitId !== proj.baseUnitId) {
          overallStatuses.add('base_unit_mismatch');
          ambiguousProductIds.add(pId);
          findings.push({
            code: 'base_unit_mismatch',
            severity: 'error',
            tenantId: tc.tenantId,
            warehouseId: request.warehouseId,
            locationId: null,
            productId: pId,
            batchId: null,
            placementIds: [],
            movementIds: [],
            detail: `Balance baseUnitId ("${bal.baseUnitId}") disagrees with projection baseUnitId ("${proj.baseUnitId}").`,
          });
        }
        if (
          id.warehouseScope === 'legacy_unassigned' &&
          (bal.onHandQty !== proj.onHandQty ||
            bal.availableQty !== proj.availableQty ||
            bal.unavailableQty !== proj.unavailableQty)
        ) {
          overallStatuses.add('ambiguous_source_version');
          ambiguousProductIds.add(pId);
          findings.push({
            code: 'ambiguous_source_version',
            severity: 'error',
            tenantId: tc.tenantId,
            warehouseId: request.warehouseId,
            locationId: null,
            productId: pId,
            batchId: null,
            placementIds: [],
            movementIds: [],
            detail: `P3.3 balance (${bal.onHandQty}) conflicts with projection (${proj.onHandQty}) for product "${pId}".`,
          });
        }
      }
    }
  }

  // 7. Bucket placements & validate duplicates, scope, batch/product/unit mismatches
  const buckets = new Map<string, EntryBucket>();
  const getBucket = (
    locationId: WarehouseLocationId | null,
    productId: ProductId,
    batchId: BatchId | null,
    baseUnitId: UnitId | null,
  ): EntryBucket => {
    const key = `${request.warehouseId}\0${locationId ?? ''}\0${productId}\0${batchId ?? ''}`;
    let b = buckets.get(key);
    if (!b) {
      b = {
        key,
        locationId,
        productId,
        batchId,
        baseUnitId,
        confirmedPlacements: [],
        plannedPlacements: [],
        movements: [],
        statuses: new Set(),
        reasons: new Set(),
      };
      buckets.set(key, b);
    } else if (b.baseUnitId === null && baseUnitId !== null) {
      b.baseUnitId = baseUnitId;
    }
    return b;
  };

  const seenPlacementIds = new Set<string>();
  const seenConfirmedHuKey = new Map<string, StockPlacementId>();
  const matchedMovementIds = new Set<string>();

  for (const rawPlacement of request.placements) {
    // Reject cross-tenant placements fail closed
    if (rawPlacement.tenantId !== tc.tenantId) {
      return failResult({
        code: LocationVisibilityErrorCode.CrossTenantDenied,
        reason: `StockPlacementRecord "${rawPlacement.placementId}" belongs to another tenant.`,
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        evaluationTimeUtc: request.evaluationTimeUtc,
        reconciliationStatus: 'cross_tenant_denied',
      });
    }

    const pVal = validateStockPlacementRecord(rawPlacement, { tenantId: tc.tenantId });
    if (!pVal.valid || !pVal.value) {
      return failResult({
        code: LocationVisibilityErrorCode.MalformedInput,
        reason: `Invalid StockPlacementRecord "${rawPlacement.placementId}": ${pVal.reason ?? 'validation failed'}.`,
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        evaluationTimeUtc: request.evaluationTimeUtc,
      });
    }
    const placement = pVal.value;

    // Duplicate placementId detection
    if (seenPlacementIds.has(placement.placementId)) {
      duplicatePlacementIdSet.add(placement.placementId);
      overallStatuses.add('duplicate_placement_ref');
      findings.push({
        code: 'duplicate_placement_ref',
        severity: 'error',
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        locationId: placement.locationId,
        productId: placement.productId,
        batchId: placement.batchId,
        placementIds: [placement.placementId],
        movementIds: [],
        detail: `Duplicate placementId "${placement.placementId}" detected.`,
      });
      continue;
    }
    seenPlacementIds.add(placement.placementId);

    const bucket = getBucket(
      placement.locationId,
      placement.productId,
      placement.batchId,
      placement.baseUnitId,
    );

    if (placement.status === 'confirmed_physical_unposted') {
      bucket.confirmedPlacements.push(placement);
      if (placement.handlingUnitId !== null) {
        const huKey = `${placement.warehouseId}\0${placement.locationId}\0${placement.productId}\0${placement.batchId ?? ''}\0${placement.handlingUnitId}`;
        const prev = seenConfirmedHuKey.get(huKey);
        if (prev) {
          duplicatePlacementIdSet.add(placement.placementId);
          overallStatuses.add('duplicate_placement_ref');
          bucket.statuses.add('duplicate_placement_ref');
          bucket.reasons.add(`Duplicate confirmed handlingUnit placement "${placement.handlingUnitId}"`);
          findings.push({
            code: 'duplicate_placement_ref',
            severity: 'error',
            tenantId: tc.tenantId,
            warehouseId: request.warehouseId,
            locationId: placement.locationId,
            productId: placement.productId,
            batchId: placement.batchId,
            placementIds: [prev, placement.placementId],
            movementIds: [],
            detail: `Multiple confirmed placements reference identical handling unit "${placement.handlingUnitId}" at location "${placement.locationId}".`,
          });
        } else {
          seenConfirmedHuKey.set(huKey, placement.placementId);
        }
      }
    } else {
      bucket.plannedPlacements.push(placement);
    }

    // Cross-warehouse mismatch check on placement
    if (placement.warehouseId !== request.warehouseId) {
      overallStatuses.add('cross_warehouse_mismatch');
      bucket.statuses.add('cross_warehouse_mismatch');
      bucket.reasons.add(`Placement warehouse "${placement.warehouseId}" != queried warehouse "${request.warehouseId}"`);
      findings.push({
        code: 'cross_warehouse_mismatch',
        severity: 'error',
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        locationId: placement.locationId,
        productId: placement.productId,
        batchId: placement.batchId,
        placementIds: [placement.placementId],
        movementIds: [],
        detail: `Placement "${placement.placementId}" belongs to warehouse "${placement.warehouseId}", expected "${request.warehouseId}".`,
      });
    }

    // Location existence & warehouse ownership check
    const loc = locationById.get(placement.locationId);
    if (!loc) {
      overallStatuses.add('location_mismatch');
      bucket.statuses.add('location_mismatch');
      bucket.reasons.add(`Location "${placement.locationId}" not found in warehouse location set`);
      findings.push({
        code: 'location_mismatch',
        severity: 'error',
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        locationId: placement.locationId,
        productId: placement.productId,
        batchId: placement.batchId,
        placementIds: [placement.placementId],
        movementIds: [],
        detail: `Placement "${placement.placementId}" references missing location "${placement.locationId}".`,
      });
    } else if (loc.identity.warehouseId !== placement.warehouseId || loc.identity.warehouseId !== request.warehouseId) {
      overallStatuses.add('cross_warehouse_mismatch');
      bucket.statuses.add('cross_warehouse_mismatch');
      bucket.reasons.add(`Location "${loc.identity.code}" belongs to warehouse "${loc.identity.warehouseId}"`);
      findings.push({
        code: 'cross_warehouse_mismatch',
        severity: 'error',
        tenantId: tc.tenantId,
        warehouseId: request.warehouseId,
        locationId: placement.locationId,
        productId: placement.productId,
        batchId: placement.batchId,
        placementIds: [placement.placementId],
        movementIds: [],
        detail: `Location "${loc.identity.locationId}" warehouse "${loc.identity.warehouseId}" conflicts with placement/query warehouse.`,
      });
    }

    // Batch/product/baseUnit consistency vs StockBatchRef
    if (placement.batchId !== null) {
      const batchRef = batchById.get(placement.batchId);
      if (batchRef) {
        if (batchRef.productId !== placement.productId) {
          overallStatuses.add('product_mismatch');
          bucket.statuses.add('product_mismatch');
          bucket.reasons.add(`Batch "${placement.batchId}" belongs to product "${batchRef.productId}", not "${placement.productId}"`);
          findings.push({
            code: 'product_mismatch',
            severity: 'error',
            tenantId: tc.tenantId,
            warehouseId: request.warehouseId,
            locationId: placement.locationId,
            productId: placement.productId,
            batchId: placement.batchId,
            placementIds: [placement.placementId],
            movementIds: [],
            detail: `Batch/product mismatch on placement "${placement.placementId}".`,
          });
        }
        if (batchRef.baseUnitId !== placement.baseUnitId) {
          overallStatuses.add('base_unit_mismatch');
          bucket.statuses.add('base_unit_mismatch');
          bucket.reasons.add(`Batch baseUnitId "${batchRef.baseUnitId}" != placement baseUnitId "${placement.baseUnitId}"`);
          findings.push({
            code: 'base_unit_mismatch',
            severity: 'error',
            tenantId: tc.tenantId,
            warehouseId: request.warehouseId,
            locationId: placement.locationId,
            productId: placement.productId,
            batchId: placement.batchId,
            placementIds: [placement.placementId],
            movementIds: [],
            detail: `Batch baseUnitId mismatch on placement "${placement.placementId}".`,
          });
        }
      }
    }

    // Packaging product/baseUnit check
    if (placement.packagingId !== null) {
      const pkgRef = packagingById.get(placement.packagingId);
      if (pkgRef && (pkgRef.productId !== placement.productId || pkgRef.baseUnitId !== placement.baseUnitId)) {
        overallStatuses.add('product_mismatch');
        bucket.statuses.add('product_mismatch');
        bucket.reasons.add(`Packaging "${placement.packagingId}" product/baseUnit mismatches placement`);
        findings.push({
          code: 'product_mismatch',
          severity: 'error',
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          locationId: placement.locationId,
          productId: placement.productId,
          batchId: placement.batchId,
          placementIds: [placement.placementId],
          movementIds: [],
          detail: `Packaging metadata mismatch on placement "${placement.placementId}".`,
        });
      }
    }

    // Reconcile confirmed placement against P3.3 evidence
    if (placement.status === 'confirmed_physical_unposted') {
      const p33Ref = placement.p33ReconciliationRef;
      let matchedMovement: StockMovementRecord | undefined;
      if (p33Ref?.movementId) {
        matchedMovement = movementById.get(p33Ref.movementId);
      } else if (src) {
        matchedMovement = src.movements.find(
          (mv) =>
            mv.productId === placement.productId &&
            mv.baseUnitId === placement.baseUnitId &&
            resolveMovementWarehouseAttribution(mv).mode === 'attributed' &&
            resolveMovementWarehouseAttribution(mv).warehouseRef?.warehouseId === placement.warehouseId,
        );
      }

      if (matchedMovement) {
        matchedMovementIds.add(matchedMovement.id);
        bucket.movements.push(matchedMovement);

        if (matchedMovement.productId !== placement.productId) {
          overallStatuses.add('product_mismatch');
          bucket.statuses.add('product_mismatch');
          findings.push({
            code: 'product_mismatch',
            severity: 'error',
            tenantId: tc.tenantId,
            warehouseId: request.warehouseId,
            locationId: placement.locationId,
            productId: placement.productId,
            batchId: placement.batchId,
            placementIds: [placement.placementId],
            movementIds: [matchedMovement.id],
            detail: `Placement product "${placement.productId}" mismatches P3.3 movement product "${matchedMovement.productId}".`,
          });
        }
        if (matchedMovement.baseUnitId !== placement.baseUnitId) {
          overallStatuses.add('base_unit_mismatch');
          bucket.statuses.add('base_unit_mismatch');
          findings.push({
            code: 'base_unit_mismatch',
            severity: 'error',
            tenantId: tc.tenantId,
            warehouseId: request.warehouseId,
            locationId: placement.locationId,
            productId: placement.productId,
            batchId: placement.batchId,
            placementIds: [placement.placementId],
            movementIds: [matchedMovement.id],
            detail: `Placement baseUnitId "${placement.baseUnitId}" mismatches P3.3 movement baseUnitId "${matchedMovement.baseUnitId}".`,
          });
        }
        const attr = resolveMovementWarehouseAttribution(matchedMovement);
        if (
          attr.mode === 'attributed' &&
          attr.warehouseRef.warehouseId !== placement.warehouseId
        ) {
          overallStatuses.add('cross_warehouse_mismatch');
          bucket.statuses.add('cross_warehouse_mismatch');
          findings.push({
            code: 'cross_warehouse_mismatch',
            severity: 'error',
            tenantId: tc.tenantId,
            warehouseId: request.warehouseId,
            locationId: placement.locationId,
            productId: placement.productId,
            batchId: placement.batchId,
            placementIds: [placement.placementId],
            movementIds: [matchedMovement.id],
            detail: `P3.3 movement "${matchedMovement.id}" attributed to "${attr.warehouseRef.warehouseId}", placement is in "${placement.warehouseId}".`,
          });
        }
      } else if (src && src.sourceKind !== 'unavailable') {
        overallStatuses.add('placement_without_stock_evidence');
        bucket.statuses.add('placement_without_stock_evidence');
        bucket.reasons.add('Confirmed placement has no matching P3.3 authoritative movement evidence');
        findings.push({
          code: 'placement_without_stock_evidence',
          severity: 'warning',
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          locationId: placement.locationId,
          productId: placement.productId,
          batchId: placement.batchId,
          placementIds: [placement.placementId],
          movementIds: p33Ref?.movementId ? [p33Ref.movementId] : [],
          detail: `Confirmed placement "${placement.placementId}" has no matching P3.3 movement evidence; quantity remains unknown (never zero).`,
        });
      }
    }
  }

  // 8. Detect authoritative P3.3 movements in this warehouse lacking confirmed placement metadata
  if (src && src.sourceKind !== 'unavailable') {
    for (const mv of src.movements) {
      const attr = resolveMovementWarehouseAttribution(mv);
      if (attr.mode === 'attributed' && attr.warehouseRef.warehouseId !== request.warehouseId) {
        continue;
      }
      if (!matchedMovementIds.has(mv.id)) {
        unmatchedMovementIdSet.add(mv.id);
        overallStatuses.add('missing_placement_metadata');
        const bucket = getBucket(null, mv.productId, null, mv.baseUnitId);
        bucket.movements.push(mv);
        bucket.statuses.add('missing_placement_metadata');
        bucket.reasons.add(`P3.3 movement "${mv.id}" has no matching confirmed StockPlacementRecord`);
        findings.push({
          code: 'missing_placement_metadata',
          severity: 'warning',
          tenantId: tc.tenantId,
          warehouseId: request.warehouseId,
          locationId: null,
          productId: mv.productId,
          batchId: null,
          placementIds: [],
          movementIds: [mv.id],
          detail: `Authoritative P3.3 movement "${mv.id}" lacks confirmed placement metadata.`,
        });
      }
    }
  }

  // 9. Build strictly separated read-model entries (zero quantity inference!)
  const entries: LocationVisibilityEntry[] = [];
  for (const bucket of buckets.values()) {
    const loc = bucket.locationId ? locationById.get(bucket.locationId) ?? null : null;
    const batchRef = bucket.batchId ? batchById.get(bucket.batchId) ?? null : null;
    const firstPkgId =
      bucket.confirmedPlacements[0]?.packagingId ??
      bucket.plannedPlacements[0]?.packagingId ??
      null;
    const pkgRef = firstPkgId ? packagingById.get(firstPkgId) ?? null : null;

    const proj = projectionByProductAndBatch.get(`${bucket.productId}\0${bucket.batchId ?? ''}`) ?? null;
    const bal = balanceByProduct.get(bucket.productId) ?? null;

    const linkedTxIds = [
      ...new Set(bucket.movements.map((m) => m.transactionId)),
    ].sort(asciiCompare) as InventoryTransactionId[];
    const linkedMvIds = [
      ...new Set(bucket.movements.map((m) => m.id)),
    ].sort(asciiCompare) as StockMovementId[];

    let authState: AuthoritativeQuantityState;
    let onHandQtyScaled: string | null = null;
    let availableQtyScaled: string | null = null;
    let unavailableQtyScaled: string | null = null;

    if (!src || src.sourceKind === 'unavailable' || sourceCompleteness === 'unavailable') {
      authState = 'unavailable';
      bucket.statuses.add('source_unavailable');
    } else if (ambiguousProductIds.has(bucket.productId)) {
      authState = 'ambiguous_version';
      bucket.statuses.add('ambiguous_source_version');
    } else if (bucket.statuses.has('placement_without_stock_evidence')) {
      authState = 'unknown';
    } else if (proj) {
      authState = 'available_from_p3_3';
      onHandQtyScaled = proj.onHandQty;
      availableQtyScaled = proj.availableQty;
      unavailableQtyScaled = proj.unavailableQty;
    } else if (bal) {
      authState = 'available_from_p3_3';
      onHandQtyScaled = bal.onHandQty;
      availableQtyScaled = bal.availableQty;
      unavailableQtyScaled = bal.unavailableQty;
    } else {
      authState = 'unknown';
    }

    if (sourceFreshness === 'stale') bucket.statuses.add('stale_snapshot');
    if (sourceCompleteness === 'incomplete') bucket.statuses.add('incomplete_source');

    if (bucket.statuses.size === 0) {
      bucket.statuses.add('matched');
    }
    const sortedStatuses = [...bucket.statuses].sort(asciiCompare) as LocationReconciliationStatus[];

    const authoritativeStock: AuthoritativeStockView = {
      state: authState,
      sourceKind,
      sourceVersion,
      asOfUtc: src?.asOfUtc ?? null,
      freshness: sourceFreshness,
      completeness: sourceCompleteness,
      onHandQtyScaled,
      availableQtyScaled,
      unavailableQtyScaled,
      linkedTransactionIds: linkedTxIds,
      linkedMovementIds: linkedMvIds,
      inferredFromPlacement: false,
    };

    entries.push({
      key: bucket.key,
      tenantId: tc.tenantId,
      warehouseId: request.warehouseId,
      locationId: bucket.locationId,
      locationCode: loc?.identity.code ?? null,
      locationType: loc?.identity.type ?? null,
      storageClass: loc?.identity.storageClass ?? null,
      locationStatus: loc?.lifecycle.status ?? null,
      productId: bucket.productId,
      baseUnitId: bucket.baseUnitId,
      batchId: bucket.batchId,
      batchExpiry: batchRef
        ? {
            batchId: batchRef.batchId,
            normalizedBatchNumber: batchRef.normalizedBatchNumber,
            lifecycleStatus: batchRef.lifecycleStatus,
            expiry: batchRef.expiry,
          }
        : null,
      packagingRef: pkgRef
        ? {
            packagingId: pkgRef.packagingId,
            unitId: pkgRef.unitId,
            baseUnitId: pkgRef.baseUnitId,
            baseQtyPerPackage: pkgRef.baseQtyPerPackage,
            label: pkgRef.label,
          }
        : null,
      authoritativeStock,
      confirmedPlacements: bucket.confirmedPlacements
        .map(toPlacementSummary)
        .sort((a, b) => asciiCompare(a.placementId, b.placementId)),
      plannedUnconfirmedPlacements: bucket.plannedPlacements
        .map(toPlacementSummary)
        .sort((a, b) => asciiCompare(a.placementId, b.placementId)),
      reconciliationStatuses: sortedStatuses,
      unreconciledOrUnknownReason:
        bucket.reasons.size > 0
          ? [...bucket.reasons].sort(asciiCompare).join('; ')
          : authState !== 'available_from_p3_3'
            ? `Authoritative P3.3 quantity is "${authState}" (never inferred from placement metadata or coerced to zero).`
            : null,
      inferredQuantityFromPlacement: false,
    });
  }

  entries.sort((a, b) => asciiCompare(a.key, b.key));
  findings.sort((a, b) =>
    asciiCompare(
      `${a.code}\0${a.locationId ?? ''}\0${a.productId ?? ''}\0${a.detail}`,
      `${b.code}\0${b.locationId ?? ''}\0${b.productId ?? ''}\0${b.detail}`,
    ),
  );

  const reconciliationStatus = pickOverallReconciliationStatus(overallStatuses);
  const hasConflicts = findings.some((f) => f.severity === 'error');
  const hasUnavailableData =
    sourceFreshness === 'unavailable' ||
    sourceFreshness === 'unknown' ||
    sourceCompleteness !== 'complete' ||
    entries.some((e) => e.authoritativeStock.state !== 'available_from_p3_3');

  return deepFreeze({
    ok: true,
    code: null,
    reason:
      reconciliationStatus === 'matched'
        ? 'Read-only visibility built cleanly; placement metadata aligns with P3.3 evidence (zero quantity inferred from placement).'
        : `Read-only visibility built with reconciliation status "${reconciliationStatus}" (zero automatic corrections executed).`,
    contractVersion: WAREHOUSE_VISIBILITY_CONTRACT_VERSION,
    tenantId: tc.tenantId,
    warehouseId: request.warehouseId,
    evaluationTimeUtc: request.evaluationTimeUtc,
    sourceFreshness,
    sourceCompleteness,
    sourceVersion,
    reconciliationStatus,
    entries,
    findings,
    unmatchedP33MovementIds: [...unmatchedMovementIdSet].sort(asciiCompare) as StockMovementId[],
    duplicatePlacementIds: [...duplicatePlacementIdSet].sort(asciiCompare) as StockPlacementId[],
    hasConflicts,
    hasUnavailableData,
    placementDefinesQuantity: false,
    coercesMissingDataToZero: false,
    autoCorrected: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    liveDatabaseReconciliationVerified: false,
    warehousePostingEnabled: false,
    soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  });
}

export function inspectLocationVisibilityReadiness(): LocationVisibilityReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_VISIBILITY_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_VISIBILITY_NON_CLAIMS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
