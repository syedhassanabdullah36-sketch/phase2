/**
 * P7.08 — Deterministic Putaway Planner, Location Capacity Evaluator &
 * Metadata-Only Stock Placement Governance Engine.
 *
 * Pure server-side workflow planning and validation engine.
 * - ZERO P3.3 `StockLedgerService` calls or inventory mutations.
 * - ZERO P3.5 reservation mutations.
 * - ZERO database drivers, migrations, HTTP routes, or live stock posting.
 * - ZERO invented dimensions, weights, volumes, or conversion factors.
 * - Unknown capacity (`null`) is NEVER treated as unlimited.
 * - `StockPlacementRecord` NEVER stores authoritative quantities or implies
 *   available/posted inventory.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly enforced.
 */

import {
  BatchLifecycleStatus,
  compareIsoDateOnly,
  validateBatchNumber,
  validateIsoDateOnly,
} from '../../src/shared/batchInventory.ts';
import { AiAuthorityLevel, DomainId } from '../../src/shared/constants.ts';
import {
  resolveMovementWarehouseAttribution,
  type StockMovementRecord,
  type StockTransactionRecord,
} from '../../src/shared/inventory.ts';
import { ActorKind, evaluateGovernanceGuard } from '../../src/shared/security.ts';
import { WAREHOUSE_PERMISSIONS } from '../../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationStorageClass,
  WarehouseLocationType,
  classifyLocationCapacitySemantics,
  type WarehouseLocationRecord,
} from '../../src/shared/warehouseLocationContracts.ts';
import { evaluateLocationPlacementEligibility } from '../../src/shared/warehouseLocationValidators.ts';
import {
  MAX_PUTAWAY_CANDIDATE_LOCATIONS,
  MAX_PUTAWAY_REASON_LENGTH,
  PutawayErrorCode,
  UNRESOLVED_PUTAWAY_POLICY_DECISIONS,
  WAREHOUSE_PUTAWAY_CONTRACT_VERSION,
  WAREHOUSE_PUTAWAY_NON_CLAIMS,
  type IncomingDimensionMeasurements,
  type LocationCapacityEvaluation,
  type LocationOccupancySnapshot,
  type P33PlacementReconciliationRef,
  type PutawayCandidateEvaluation,
  type PutawayConfirmationDecision,
  type PutawayConfirmationRequest,
  type PutawayIntent,
  type PutawayPlanRequest,
  type PutawayPlanResult,
  type PutawayReadinessSnapshot,
  type StockPlacementId,
  type StockPlacementReconciliationResult,
  type StockPlacementRecord,
} from '../../src/shared/warehousePutawayContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import { convertPackagesToScaledBaseExact } from '../../src/shared/warehouseStockDimensionValidators.ts';
import {
  PutawayWorkflowStatus,
  WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
} from '../../src/shared/warehouseWorkflowContracts.ts';
import { evaluateWarehouseWorkflowTransition } from '../../src/shared/warehouseWorkflowValidators.ts';
import {
  UnavailableDurableIdempotencyAdapter,
  computeCanonicalRequestFingerprintSha256,
  evaluateIdempotencyDecision,
  scanUntrustedInput,
} from './reliabilityFoundation.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const UNSIGNED_INT_PATTERN = /^\d+$/;

const FORBIDDEN_INPUT_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'actorid',
  'actorkind',
  'principal',
  'roleids',
  'permissions',
  'warehouseaccessgrant',
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'isapproved',
  'approvedby',
  'enablewarehouseposting',
  'posttoledger',
  'durablesharedtxverified',
]);

const FORBIDDEN_PLACEMENT_QUANTITY_KEYS: ReadonlySet<string> = new Set([
  'onhandqty',
  'onhandquantity',
  'availableqty',
  'availablequantity',
  'unavailableqty',
  'unavailablequantity',
  'reservedqty',
  'reservedquantity',
  'allocatedqty',
  'allocatedquantity',
  'pickedqty',
  'stagedqty',
  'balance',
  'stockqty',
  'stockquantity',
  'quantity',
  'quantityscaled',
]);

const ALLOWED_PLACEMENT_KEYS: ReadonlySet<string> = new Set([
  'contractVersion',
  'domainId',
  'aiAuthorityLevel',
  'ownsStockQuantities',
  'isInventoryLedger',
  'isReservationAuthority',
  'impliesStockExistsAtLocation',
  'isAvailableInventory',
  'isInventoryPosted',
  'isPersisted',
  'enablesWarehousePosting',
  'soleStockAuthority',
  'placementId',
  'status',
  'tenantId',
  'warehouseId',
  'locationId',
  'productId',
  'baseUnitId',
  'packagingId',
  'batchId',
  'handlingUnitId',
  'putawayId',
  'receivingSessionId',
  'p33ReconciliationRef',
  'plannedByActorId',
  'confirmedByActorId',
  'confirmationApprovalRefId',
  'placementScanRef',
  'version',
  'createdAtUtc',
  'updatedAtUtc',
]);

const ALLOWED_RECON_REF_KEYS: ReadonlySet<string> = new Set([
  'transactionId',
  'movementId',
  'expectedWarehouseAttributionMode',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidStrictId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    !CONTROL_CHAR_PATTERN.test(value) &&
    STRICT_ID_PATTERN.test(value)
  );
}

function isValidIsoUtc(value: unknown): value is string {
  return typeof value === 'string' && STRICT_ISO_UTC_PATTERN.test(value);
}

function parseNonNegBigInt(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 24 || !UNSIGNED_INT_PATTERN.test(raw)) {
    return null;
  }
  return BigInt(raw);
}

function isNonNegSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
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

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function checkAuthAndWarehouseScope(
  params: Pick<
    PutawayPlanRequest,
    'tenantContext' | 'principal' | 'targetTenantId' | 'warehouseId' | 'warehouseAccessGrant'
  >,
): { readonly ok: true } | { readonly ok: false; readonly code: PutawayErrorCode; readonly reason: string } {
  const tc = params.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return {
      ok: false,
      code: PutawayErrorCode.UnverifiedTenantContext,
      reason: 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
    };
  }
  if (
    !params.principal ||
    !isValidStrictId(params.principal.actorId) ||
    params.principal.tenantId !== tc.tenantId ||
    params.targetTenantId !== tc.tenantId
  ) {
    return {
      ok: false,
      code: PutawayErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant putaway operation denied.',
    };
  }
  if (params.principal.actorKind === ActorKind.AiAgent) {
    return {
      ok: false,
      code: PutawayErrorCode.AiMutationForbidden,
      reason: 'AI actors are permanently prohibited from authorizing putaway or placement confirmation (NO_AI).',
    };
  }
  const gov = evaluateGovernanceGuard({
    principal: params.principal,
    targetTenantId: tc.tenantId,
    requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
    isStateMutating: true,
  });
  if (!gov.allowed) {
    return {
      ok: false,
      code: PutawayErrorCode.PermissionDenied,
      reason: gov.reason,
    };
  }
  if (!isValidStrictId(params.warehouseId)) {
    return {
      ok: false,
      code: PutawayErrorCode.WarehouseMismatch,
      reason: 'Invalid warehouseId.',
    };
  }
  const grant = params.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return {
      ok: false,
      code: PutawayErrorCode.WarehouseAccessUnavailable,
      reason: 'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    };
  }
  if (grant.tenantId !== tc.tenantId) {
    return {
      ok: false,
      code: PutawayErrorCode.CrossTenantDenied,
      reason: 'WarehouseAccessGrant tenant mismatch.',
    };
  }
  if (!grant.allowedWarehouseIds.includes(params.warehouseId)) {
    return {
      ok: false,
      code: PutawayErrorCode.WarehouseAccessDenied,
      reason: `Actor is not authorized for warehouse "${params.warehouseId}".`,
    };
  }
  return { ok: true };
}

function failPlan(
  request: Partial<PutawayPlanRequest>,
  code: PutawayErrorCode,
  reason: string,
  resolvedQuantityScaled: string | null = null,
): PutawayPlanResult {
  return deepFreeze({
    ok: false,
    code,
    reason,
    putawayId: (request.putawayId ?? 'unknown') as PutawayPlanRequest['putawayId'],
    intent: request.intent ?? 'saleable_storage',
    resolvedQuantityScaled,
    requestHashSha256: null,
    idempotencyKey: request.idempotencyKey ?? '',
    selectionMode: 'none',
    recommendedLocationId: null,
    recommendedLocationCode: null,
    eligibleCandidates: [],
    rejectedCandidates: [],
    noEligibleLocationReason: reason,
    capacityGuaranteedInProduction: false,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    impliesStockExistsAtLocation: false,
    isAvailableInventory: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 1. Exact Location Capacity Evaluator (Conservative, Zero Invented Bounds)
// ---------------------------------------------------------------------------

/**
 * Evaluates optional location capacity against incoming measurements and an
 * optional conservative occupancy snapshot.
 * - Never treats `null` capacity as unlimited.
 * - Never invents missing product weight, carton count, or conversion factors.
 * - Never assumes an empty location when occupancy is unknown (`null`).
 * - Always reports `concurrentCapacitySafe: false` & `capacityGuaranteedInProduction: false`.
 */
export function evaluateLocationCapacity(params: {
  readonly location: WarehouseLocationRecord;
  readonly incoming: IncomingDimensionMeasurements;
  readonly occupancy: LocationOccupancySnapshot | null;
}): LocationCapacityEvaluation {
  const { location, incoming, occupancy } = params;
  const capacitySemantics = classifyLocationCapacitySemantics(location.capacity);
  const reasons: string[] = [];

  const maxUnits = parseNonNegBigInt(location.capacity.maxUnitsScaled);
  const maxWeight = parseNonNegBigInt(location.capacity.maxWeightGrams);
  const maxCartons =
    location.capacity.maxCartons !== null &&
    Number.isSafeInteger(location.capacity.maxCartons) &&
    location.capacity.maxCartons > 0
      ? location.capacity.maxCartons
      : null;

  const incomingUnits = parseNonNegBigInt(incoming.unitsScaled);
  const incomingWeight = incoming.weightGrams === null ? null : parseNonNegBigInt(incoming.weightGrams);
  const incomingCartons =
    incoming.cartonCount === null
      ? null
      : isNonNegSafeInt(incoming.cartonCount)
        ? incoming.cartonCount
        : null;

  if (capacitySemantics === 'unknown') {
    reasons.push('CAPACITY_UNKNOWN_NEVER_UNLIMITED');
    return deepFreeze({
      locationId: location.identity.locationId,
      status: 'unknown_capacity',
      capacitySemantics,
      withinKnownBounds: false,
      unknownBoundsPresent: true,
      projectedUnitsScaled: null,
      projectedWeightGrams: null,
      projectedCartons: null,
      maxUnitsScaled: location.capacity.maxUnitsScaled,
      maxWeightGrams: location.capacity.maxWeightGrams,
      maxCartons,
      concurrentCapacitySafe: false,
      capacityGuaranteedInProduction: false,
      reasons,
    });
  }

  // Ownership mismatch on occupancy snapshot fails closed conservatively
  if (
    occupancy !== null &&
    (occupancy.locationId !== location.identity.locationId ||
      occupancy.tenantId !== location.identity.tenantId ||
      occupancy.warehouseId !== location.identity.warehouseId)
  ) {
    reasons.push('OCCUPANCY_SCOPE_MISMATCH');
    return deepFreeze({
      locationId: location.identity.locationId,
      status: 'unit_mismatch',
      capacitySemantics,
      withinKnownBounds: false,
      unknownBoundsPresent: capacitySemantics === 'partially_bounded',
      projectedUnitsScaled: null,
      projectedWeightGrams: null,
      projectedCartons: null,
      maxUnitsScaled: location.capacity.maxUnitsScaled,
      maxWeightGrams: location.capacity.maxWeightGrams,
      maxCartons,
      concurrentCapacitySafe: false,
      capacityGuaranteedInProduction: false,
      reasons,
    });
  }

  let hasOverflow = false;
  let hasMissingMeasurement = false;
  let hasUnknownOccupancy = false;
  let hasUnitMismatch = false;
  let projectedUnits: string | null = null;
  let projectedWeight: string | null = null;
  let projectedCartons: number | null = null;

  // Units capacity check (exact BigInt)
  if (maxUnits !== null) {
    if (incomingUnits === null) {
      hasMissingMeasurement = true;
      reasons.push('INCOMING_UNITS_MISSING_OR_INVALID');
    } else if (!occupancy || occupancy.occupiedUnitsScaled === null) {
      hasUnknownOccupancy = true;
      reasons.push('OCCUPIED_UNITS_UNKNOWN');
    } else if (occupancy.baseUnitId !== null && occupancy.baseUnitId !== incoming.baseUnitId) {
      hasUnitMismatch = true;
      reasons.push(`CAPACITY_BASE_UNIT_MISMATCH:${occupancy.baseUnitId}!=${incoming.baseUnitId}`);
    } else {
      const occ = parseNonNegBigInt(occupancy.occupiedUnitsScaled);
      const pend =
        occupancy.pendingPutawayUnitsScaled === null
          ? 0n
          : parseNonNegBigInt(occupancy.pendingPutawayUnitsScaled);
      if (occ === null || pend === null) {
        hasUnknownOccupancy = true;
        reasons.push('OCCUPIED_OR_PENDING_UNITS_INVALID');
      } else {
        const proj = occ + pend + incomingUnits;
        projectedUnits = proj.toString();
        if (proj > maxUnits) {
          hasOverflow = true;
          reasons.push(`UNIT_CAPACITY_OVERFLOW:${proj}>${maxUnits}`);
        }
      }
    }
  }

  // Weight capacity check (exact BigInt grams — never invented)
  if (maxWeight !== null) {
    if (incomingWeight === null) {
      hasMissingMeasurement = true;
      reasons.push('INCOMING_WEIGHT_MEASUREMENT_MISSING');
    } else if (!occupancy || occupancy.occupiedWeightGrams === null) {
      hasUnknownOccupancy = true;
      reasons.push('OCCUPIED_WEIGHT_UNKNOWN');
    } else {
      const occW = parseNonNegBigInt(occupancy.occupiedWeightGrams);
      const pendW =
        occupancy.pendingPutawayWeightGrams === null
          ? 0n
          : parseNonNegBigInt(occupancy.pendingPutawayWeightGrams);
      if (occW === null || pendW === null) {
        hasUnknownOccupancy = true;
        reasons.push('OCCUPIED_OR_PENDING_WEIGHT_INVALID');
      } else {
        const projW = occW + pendW + incomingWeight;
        projectedWeight = projW.toString();
        if (projW > maxWeight) {
          hasOverflow = true;
          reasons.push(`WEIGHT_CAPACITY_OVERFLOW:${projW}>${maxWeight}`);
        }
      }
    }
  }

  // Carton capacity check (safe integer — never inferred)
  if (maxCartons !== null) {
    if (incomingCartons === null) {
      hasMissingMeasurement = true;
      reasons.push('INCOMING_CARTON_COUNT_MISSING');
    } else if (!occupancy || occupancy.occupiedCartons === null) {
      hasUnknownOccupancy = true;
      reasons.push('OCCUPIED_CARTONS_UNKNOWN');
    } else if (
      !isNonNegSafeInt(occupancy.occupiedCartons) ||
      (occupancy.pendingPutawayCartons !== null && !isNonNegSafeInt(occupancy.pendingPutawayCartons))
    ) {
      hasUnknownOccupancy = true;
      reasons.push('OCCUPIED_OR_PENDING_CARTONS_INVALID');
    } else {
      const projC = occupancy.occupiedCartons + (occupancy.pendingPutawayCartons ?? 0) + incomingCartons;
      projectedCartons = projC;
      if (projC > maxCartons) {
        hasOverflow = true;
        reasons.push(`CARTON_CAPACITY_OVERFLOW:${projC}>${maxCartons}`);
      }
    }
  }

  let status: LocationCapacityEvaluation['status'];
  let withinKnownBounds = false;
  if (hasUnitMismatch) {
    status = 'unit_mismatch';
  } else if (hasOverflow) {
    status = capacitySemantics === 'bounded' ? 'overflow' : 'partially_bounded_overflow';
  } else if (hasMissingMeasurement) {
    status = 'missing_dimension_measurement';
  } else if (hasUnknownOccupancy) {
    status = 'unknown_capacity';
  } else if (capacitySemantics === 'bounded') {
    status = 'fits';
    withinKnownBounds = true;
  } else {
    status = 'partially_bounded_fits';
    withinKnownBounds = true;
  }

  if (occupancy && !occupancy.durableSharedTxVerified) {
    reasons.push('CONCURRENT_CAPACITY_NOT_DURABLY_VERIFIED');
  }

  return deepFreeze({
    locationId: location.identity.locationId,
    status,
    capacitySemantics,
    withinKnownBounds,
    unknownBoundsPresent: capacitySemantics !== 'bounded' || hasUnknownOccupancy,
    projectedUnitsScaled: projectedUnits,
    projectedWeightGrams: projectedWeight,
    projectedCartons,
    maxUnitsScaled: location.capacity.maxUnitsScaled,
    maxWeightGrams: location.capacity.maxWeightGrams,
    maxCartons,
    concurrentCapacitySafe: false,
    capacityGuaranteedInProduction: false,
    reasons,
  });
}

// ---------------------------------------------------------------------------
// 2. Single-Location Eligibility Evaluator (Reuses P7.03 Eligibility)
// ---------------------------------------------------------------------------

function mapPutawayIntentToLocationIntent(
  intent: PutawayIntent,
): 'storage_putaway' | 'picking' | 'dispatch_staging' | 'quarantine' {
  if (intent === 'saleable_storage') return 'storage_putaway';
  if (intent === 'picking_replenishment') return 'picking';
  if (intent === 'dispatch_staging') return 'dispatch_staging';
  return 'quarantine';
}

export function evaluatePutawayLocationEligibility(params: {
  readonly location: WarehouseLocationRecord;
  readonly expectedTenantId: PutawayPlanRequest['targetTenantId'];
  readonly expectedWarehouseId: PutawayPlanRequest['warehouseId'];
  readonly intent: PutawayIntent;
  readonly requiredStorageClass: WarehouseLocationStorageClass;
  readonly incoming: IncomingDimensionMeasurements;
  readonly batchId: PutawayPlanRequest['receivedGoods']['batchId'];
  readonly productId: PutawayPlanRequest['receivedGoods']['productId'];
  readonly occupancy: LocationOccupancySnapshot | null;
  readonly allowUnknownCapacityPolicy: boolean;
  readonly allowBatchMixingPolicy: boolean;
  readonly requireDurableSharedTxForCapacity: boolean;
}): PutawayCandidateEvaluation {
  const { location, intent, occupancy } = params;
  const reasons: string[] = [];
  const explains: string[] = [];

  // Reuse P7.03 location type/status/tenant/warehouse/storageClass eligibility
  const p703 = evaluateLocationPlacementEligibility({
    location,
    expectedTenantId: params.expectedTenantId,
    expectedWarehouseId: params.expectedWarehouseId,
    intent: mapPutawayIntentToLocationIntent(intent),
    requiredStorageClass: params.requiredStorageClass,
  });
  reasons.push(...p703.reasons);

  // Explicit guard: never recommend blocked/inactive/group/receiving/dispatch/quarantine for ordinary storage
  if (
    (intent === 'saleable_storage' || intent === 'picking_replenishment') &&
    location.identity.type !== WarehouseLocationType.Storage &&
    location.identity.type !== WarehouseLocationType.Picking
  ) {
    const tag = `ORDINARY_STORAGE_EXCLUDES_TYPE:${location.identity.type}`;
    if (!reasons.includes(tag)) reasons.push(tag);
  }
  if (location.lifecycle.status !== WarehouseLocationStatus.Active) {
    const tag = `LOCATION_NOT_ACTIVE:${location.lifecycle.status}`;
    if (!reasons.includes(tag)) reasons.push(tag);
  }

  // Batch mixing policy check (conservative fail-closed)
  let affinityRank = '1'; // 0 = same batch/product, 1 = clean/empty, 2 = different existing product/batch
  if (occupancy && occupancy.existingBatchIds && occupancy.existingBatchIds.length > 0) {
    const sameBatch = params.batchId !== null && occupancy.existingBatchIds.includes(params.batchId);
    const hasOtherBatch =
      params.batchId === null || occupancy.existingBatchIds.some((b) => b !== params.batchId);
    if (hasOtherBatch && !params.allowBatchMixingPolicy) {
      reasons.push('BATCH_MIXING_DISALLOWED_BY_POLICY');
    } else if (sameBatch && !hasOtherBatch) {
      affinityRank = '0';
      explains.push('SAME_BATCH_AFFINITY');
    } else if (hasOtherBatch) {
      affinityRank = '2';
    }
  } else if (occupancy && occupancy.existingProductIds && occupancy.existingProductIds.length > 0) {
    if (
      occupancy.existingProductIds.length === 1 &&
      occupancy.existingProductIds[0] === params.productId
    ) {
      affinityRank = '0';
      explains.push('SAME_PRODUCT_AFFINITY');
    } else {
      affinityRank = '2';
    }
  }

  // Capacity evaluation
  const capacity = evaluateLocationCapacity({
    location,
    incoming: params.incoming,
    occupancy,
  });

  if (capacity.status === 'overflow' || capacity.status === 'partially_bounded_overflow') {
    reasons.push('CAPACITY_OVERFLOW');
  } else if (capacity.status === 'unit_mismatch') {
    reasons.push('CAPACITY_UNIT_MISMATCH');
  } else if (capacity.status === 'missing_dimension_measurement') {
    reasons.push('CAPACITY_DIMENSION_MEASUREMENT_MISSING');
  } else if (capacity.status === 'unknown_capacity') {
    if (!params.allowUnknownCapacityPolicy) {
      reasons.push('CAPACITY_UNKNOWN_BLOCKED_BY_POLICY');
    } else {
      explains.push('CAPACITY_UNKNOWN_PERMITTED_BY_EXPLICIT_POLICY');
    }
  } else if (capacity.status === 'fits') {
    explains.push('CAPACITY_BOUNDED_FITS');
  } else if (capacity.status === 'partially_bounded_fits') {
    explains.push('CAPACITY_PARTIALLY_BOUNDED_FITS');
  }

  if (
    params.requireDurableSharedTxForCapacity &&
    (!occupancy || !occupancy.durableSharedTxVerified)
  ) {
    reasons.push('CONCURRENT_CAPACITY_REQUIRES_DURABLE_SHARED_TX');
  }

  const preferredType =
    intent === 'saleable_storage'
      ? WarehouseLocationType.Storage
      : intent === 'picking_replenishment'
        ? WarehouseLocationType.Picking
        : intent === 'quarantine_hold'
          ? WarehouseLocationType.Quarantine
          : WarehouseLocationType.Dispatch;
  const typeRank = location.identity.type === preferredType ? '0' : '1';
  if (typeRank === '0') explains.push(`PREFERRED_TYPE:${preferredType}`);

  const capRank =
    capacity.status === 'fits'
      ? '0'
      : capacity.status === 'partially_bounded_fits'
        ? '1'
        : '2';

  if (
    params.requiredStorageClass !== WarehouseLocationStorageClass.Unspecified &&
    location.identity.storageClass === params.requiredStorageClass
  ) {
    explains.push(`EXACT_STORAGE_CLASS:${location.identity.storageClass}`);
  }

  const matchRankKey = `${typeRank}:${capRank}:${affinityRank}:${location.identity.code}:${location.identity.locationId}`;

  return deepFreeze({
    locationId: location.identity.locationId,
    locationCode: location.identity.code,
    locationType: location.identity.type,
    storageClass: location.identity.storageClass,
    eligible: reasons.length === 0,
    matchRankKey,
    capacity,
    reasons,
    explainsSelection: explains,
  });
}

// ---------------------------------------------------------------------------
// 3. Deterministic Putaway Planner (Auto + Manual Selection Boundaries)
// ---------------------------------------------------------------------------

/**
 * Computes deterministic, explainable putaway location recommendations for
 * received goods. Never mutates P3.3 ledger, never invents product dimensions
 * or capacity bounds, and fails closed on unresolved discrepancies or unsafe
 * storage/batch/capacity conditions.
 */
export function planPutawayRecommendations(
  request: PutawayPlanRequest,
): PutawayPlanResult {
  if (!request || typeof request !== 'object') {
    return failPlan({}, PutawayErrorCode.MalformedInput, 'Putaway plan request must be an object.');
  }

  // 1. Hostile-input & forged override check on untrusted payloads
  const goodsScan = scanUntrustedInput(
    request.receivedGoods,
    FORBIDDEN_INPUT_OVERRIDE_KEYS,
    PutawayErrorCode.ForgedClientClaim as unknown as WarehouseReliabilityErrorCode,
  );
  if (!goodsScan.ok) {
    return failPlan(
      request,
      goodsScan.code === WarehouseReliabilityErrorCode.HostileInput
        ? PutawayErrorCode.HostileInput
        : PutawayErrorCode.ForgedClientClaim,
      goodsScan.reason ?? 'Hostile or forged receivedGoods payload rejected.',
    );
  }
  if (request.manualSelection != null) {
    const manualScan = scanUntrustedInput(
      request.manualSelection,
      FORBIDDEN_INPUT_OVERRIDE_KEYS,
      PutawayErrorCode.ForgedClientClaim as unknown as WarehouseReliabilityErrorCode,
    );
    if (!manualScan.ok) {
      return failPlan(
        request,
        manualScan.code === WarehouseReliabilityErrorCode.HostileInput
          ? PutawayErrorCode.HostileInput
          : PutawayErrorCode.ForgedClientClaim,
        manualScan.reason ?? 'Hostile or forged manualSelection payload rejected.',
      );
    }
  }

  // 2. Strict IDs & planning date (no system clock)
  if (
    !isValidStrictId(request.putawayId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.correlationId)
  ) {
    return failPlan(
      request,
      PutawayErrorCode.MalformedInput,
      'Invalid putawayId, idempotencyKey, operationId, or correlationId.',
    );
  }
  const dateCheck = validateIsoDateOnly(request.planningDateIso, 'planningDateIso');
  if (!dateCheck.valid) {
    return failPlan(request, PutawayErrorCode.MalformedInput, dateCheck.message);
  }

  // 3. Server-verified tenant, NO_AI, RBAC & WarehouseAccessGrant (MW-GAP-10)
  const auth = checkAuthAndWarehouseScope(request);
  if (!auth.ok) {
    return failPlan(request, auth.code, auth.reason);
  }

  // 4. Validate received goods reference & discrepancy/expiry/quarantine boundaries
  const g = request.receivedGoods;
  if (
    !g ||
    !isValidStrictId(g.receivingSessionId) ||
    !isValidStrictId(g.expectedLineId) ||
    !isValidStrictId(g.productId) ||
    !isValidStrictId(g.baseUnitId)
  ) {
    return failPlan(request, PutawayErrorCode.MalformedInput, 'Invalid receivedGoods identifiers.');
  }

  const isOrdinaryPutaway =
    request.intent === 'saleable_storage' || request.intent === 'picking_replenishment';

  if (isOrdinaryPutaway) {
    if (g.unresolvedDiscrepancyCount > 0) {
      return failPlan(
        request,
        PutawayErrorCode.ReceivingNotEligible,
        `Cannot plan ordinary putaway while ${g.unresolvedDiscrepancyCount} receiving discrepancy(ies) remain unresolved.`,
      );
    }
    if (g.receivingStatus !== 'inspected' && g.receivingStatus !== 'accepted_pending_posting') {
      return failPlan(
        request,
        PutawayErrorCode.ReceivingNotEligible,
        `Receiving status "${g.receivingStatus}" is not eligible for ordinary putaway.`,
      );
    }
    if (g.isDamagedOrQuarantined || g.isExpired) {
      return failPlan(
        request,
        PutawayErrorCode.BatchExpiryIncompatible,
        'Damaged, quarantined, or expired goods cannot be put away into ordinary storage or picking; use quarantine_hold.',
      );
    }
    if (
      g.batchLifecycleStatus !== null &&
      g.batchLifecycleStatus !== BatchLifecycleStatus.Active
    ) {
      return failPlan(
        request,
        PutawayErrorCode.BatchExpiryIncompatible,
        `Batch lifecycle status "${g.batchLifecycleStatus}" is ineligible for ordinary storage or picking.`,
      );
    }
  }

  // Batch & expiry format verification
  if (g.requiresBatchAndExpiry && (g.batchNumber === null || g.expiryDate === null)) {
    return failPlan(
      request,
      PutawayErrorCode.BatchExpiryIncompatible,
      'Batch number and expiry date are required for this product.',
    );
  }
  if (g.batchNumber !== null) {
    const bn = validateBatchNumber(g.batchNumber);
    if (!bn.valid) {
      return failPlan(request, PutawayErrorCode.BatchExpiryIncompatible, bn.message);
    }
  }
  if (g.expiryDate !== null) {
    const ed = validateIsoDateOnly(g.expiryDate, 'expiryDate');
    if (!ed.valid) {
      return failPlan(request, PutawayErrorCode.BatchExpiryIncompatible, ed.message);
    }
    if (isOrdinaryPutaway && compareIsoDateOnly(g.expiryDate, request.planningDateIso) <= 0) {
      return failPlan(
        request,
        PutawayErrorCode.BatchExpiryIncompatible,
        `Goods expired on "${g.expiryDate}" relative to planning date "${request.planningDateIso}" cannot enter ordinary storage.`,
      );
    }
  }

  // 5. Exact quantity resolution via P7.04 rational conversion when provided
  let resolvedQty: bigint;
  if (g.packageCount !== null || g.baseQtyPerPackage !== null) {
    if (g.packageCount === null || g.baseQtyPerPackage === null) {
      return failPlan(
        request,
        PutawayErrorCode.PackagingConversionInvalid,
        'Both packageCount and baseQtyPerPackage must be provided together.',
      );
    }
    const conv = convertPackagesToScaledBaseExact(g.packageCount, g.baseQtyPerPackage);
    if (!conv.valid || !conv.value) {
      return failPlan(
        request,
        PutawayErrorCode.PackagingConversionInvalid,
        conv.findings[0]?.message ?? 'Exact rational package conversion failed.',
      );
    }
    resolvedQty = BigInt(conv.value.baseQtyScaled);
  } else {
    const parsedQty = parseNonNegBigInt(g.quantityScaled);
    if (parsedQty === null || parsedQty <= 0n) {
      return failPlan(
        request,
        PutawayErrorCode.PackagingConversionInvalid,
        'Positive scaled base quantity is required when package conversion is omitted.',
      );
    }
    resolvedQty = parsedQty;
  }

  // 6. Validate candidate location bounds & index occupancy snapshots
  if (!Array.isArray(request.candidateLocations) || request.candidateLocations.length > MAX_PUTAWAY_CANDIDATE_LOCATIONS) {
    return failPlan(
      request,
      PutawayErrorCode.MalformedInput,
      `candidateLocations must contain 0-${MAX_PUTAWAY_CANDIDATE_LOCATIONS} locations.`,
    );
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.putaway.plan', {
    putawayId: request.putawayId,
    intent: request.intent,
    planningDateIso: request.planningDateIso,
    receivedGoods: g,
    manualSelection: request.manualSelection ?? null,
    allowUnknownCapacityPolicy: request.allowUnknownCapacityPolicy,
    allowBatchMixingPolicy: request.allowBatchMixingPolicy,
    requireDurableSharedTxForCapacity: request.requireDurableSharedTxForCapacity,
  });
  if (!fp.ok) {
    return failPlan(request, PutawayErrorCode.HostileInput, fp.reason, resolvedQty.toString());
  }

  const occupancyByLocId = new Map<string, LocationOccupancySnapshot>();
  for (const snap of request.occupancySnapshots ?? []) {
    occupancyByLocId.set(snap.locationId, snap);
  }

  const incoming: IncomingDimensionMeasurements = {
    baseUnitId: g.baseUnitId,
    unitsScaled: resolvedQty.toString(),
    weightGrams: g.weightGrams,
    cartonCount: g.cartonCount,
  };

  const eligible: PutawayCandidateEvaluation[] = [];
  const rejected: PutawayCandidateEvaluation[] = [];
  const evalByLocId = new Map<string, PutawayCandidateEvaluation>();

  for (const loc of request.candidateLocations) {
    const ev = evaluatePutawayLocationEligibility({
      location: loc,
      expectedTenantId: request.targetTenantId,
      expectedWarehouseId: request.warehouseId,
      intent: request.intent,
      requiredStorageClass: g.requiredStorageClass,
      incoming,
      batchId: g.batchId,
      productId: g.productId,
      occupancy: occupancyByLocId.get(loc.identity.locationId) ?? null,
      allowUnknownCapacityPolicy: request.allowUnknownCapacityPolicy,
      allowBatchMixingPolicy: request.allowBatchMixingPolicy,
      requireDurableSharedTxForCapacity: request.requireDurableSharedTxForCapacity,
    });
    evalByLocId.set(loc.identity.locationId, ev);
    if (ev.eligible) eligible.push(ev);
    else rejected.push(ev);
  }

  // Deterministic ASCII sort independent of input array order
  eligible.sort((a, b) => asciiCompare(a.matchRankKey, b.matchRankKey));
  rejected.sort((a, b) => asciiCompare(a.matchRankKey, b.matchRankKey));

  // 7. Manual selection handling (must still satisfy eligibility & authorization)
  if (request.manualSelection != null) {
    const ms = request.manualSelection;
    if (
      !isValidStrictId(ms.selectedLocationId) ||
      typeof ms.reason !== 'string' ||
      ms.reason.trim().length === 0 ||
      ms.reason.length > MAX_PUTAWAY_REASON_LENGTH
    ) {
      return failPlan(
        request,
        PutawayErrorCode.ManualOverrideDenied,
        'Manual location selection requires a valid selectedLocationId and bounded non-empty reason.',
        resolvedQty.toString(),
      );
    }
    const chosen = evalByLocId.get(ms.selectedLocationId);
    if (!chosen) {
      return failPlan(
        request,
        PutawayErrorCode.InvalidLocation,
        `Manually selected location "${ms.selectedLocationId}" was not found in candidateLocations.`,
        resolvedQty.toString(),
      );
    }
    if (!chosen.eligible) {
      return deepFreeze({
        ok: false,
        code: PutawayErrorCode.ManualOverrideDenied,
        reason: `Manual location "${chosen.locationCode}" is ineligible: ${chosen.reasons.join(', ')}.`,
        putawayId: request.putawayId,
        intent: request.intent,
        resolvedQuantityScaled: resolvedQty.toString(),
        requestHashSha256: fp.digestSha256,
        idempotencyKey: request.idempotencyKey,
        selectionMode: 'none',
        recommendedLocationId: null,
        recommendedLocationCode: null,
        eligibleCandidates: eligible,
        rejectedCandidates: rejected,
        noEligibleLocationReason: chosen.reasons.join(', '),
        capacityGuaranteedInProduction: false,
        ownsStockQuantities: false,
        isInventoryLedger: false,
        impliesStockExistsAtLocation: false,
        isAvailableInventory: false,
        modifiesStockLedger: false,
        invokesStockLedgerService: false,
        warehousePostingEnabled: false,
      });
    }
    return deepFreeze({
      ok: true,
      code: null,
      reason: `Manual location "${chosen.locationCode}" validated within tenant, warehouse, storage, and capacity boundaries (metadata-only; zero stock movement).`,
      putawayId: request.putawayId,
      intent: request.intent,
      resolvedQuantityScaled: resolvedQty.toString(),
      requestHashSha256: fp.digestSha256,
      idempotencyKey: request.idempotencyKey,
      selectionMode: 'manual_selected',
      recommendedLocationId: chosen.locationId,
      recommendedLocationCode: chosen.locationCode,
      eligibleCandidates: eligible,
      rejectedCandidates: rejected,
      noEligibleLocationReason: null,
      capacityGuaranteedInProduction: false,
      ownsStockQuantities: false,
      isInventoryLedger: false,
      impliesStockExistsAtLocation: false,
      isAvailableInventory: false,
      modifiesStockLedger: false,
      invokesStockLedgerService: false,
      warehousePostingEnabled: false,
    });
  }

  // 8. Automatic deterministic recommendation
  if (eligible.length === 0) {
    const summaryReasons = [
      ...new Set(rejected.flatMap((r) => r.reasons)),
    ].sort(asciiCompare);
    const noReason =
      summaryReasons.length > 0
        ? `No eligible location found (${summaryReasons.join(', ')}).`
        : 'No candidate locations were provided.';
    return deepFreeze({
      ok: false,
      code: PutawayErrorCode.NoEligibleLocation,
      reason: noReason,
      putawayId: request.putawayId,
      intent: request.intent,
      resolvedQuantityScaled: resolvedQty.toString(),
      requestHashSha256: fp.digestSha256,
      idempotencyKey: request.idempotencyKey,
      selectionMode: 'none',
      recommendedLocationId: null,
      recommendedLocationCode: null,
      eligibleCandidates: [],
      rejectedCandidates: rejected,
      noEligibleLocationReason: noReason,
      capacityGuaranteedInProduction: false,
      ownsStockQuantities: false,
      isInventoryLedger: false,
      impliesStockExistsAtLocation: false,
      isAvailableInventory: false,
      modifiesStockLedger: false,
      invokesStockLedgerService: false,
      warehousePostingEnabled: false,
    });
  }

  const best = eligible[0];
  return deepFreeze({
    ok: true,
    code: null,
    reason: `Recommended "${best.locationCode}" (${best.explainsSelection.join(', ')}) — unposted metadata-only plan.`,
    putawayId: request.putawayId,
    intent: request.intent,
    resolvedQuantityScaled: resolvedQty.toString(),
    requestHashSha256: fp.digestSha256,
    idempotencyKey: request.idempotencyKey,
    selectionMode: 'deterministic_auto',
    recommendedLocationId: best.locationId,
    recommendedLocationCode: best.locationCode,
    eligibleCandidates: eligible,
    rejectedCandidates: rejected,
    noEligibleLocationReason: null,
    capacityGuaranteedInProduction: false,
    ownsStockQuantities: false,
    isInventoryLedger: false,
    impliesStockExistsAtLocation: false,
    isAvailableInventory: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 4. Metadata-Only StockPlacement Builder & Validator
// ---------------------------------------------------------------------------

export function buildPlannedStockPlacement(params: {
  readonly placementId: StockPlacementId;
  readonly plan: PutawayPlanResult;
  readonly request: PutawayPlanRequest;
  readonly createdAtUtc: string;
  readonly p33ReconciliationRef?: P33PlacementReconciliationRef | null;
}):
  | { readonly ok: true; readonly placement: StockPlacementRecord }
  | { readonly ok: false; readonly code: PutawayErrorCode; readonly reason: string } {
  if (!params.plan.ok || !params.plan.recommendedLocationId) {
    return deepFreeze({
      ok: false,
      code: PutawayErrorCode.NoEligibleLocation,
      reason: 'Planned StockPlacement requires a successful putaway plan with a recommended location.',
    });
  }
  if (!isValidStrictId(params.placementId) || !isValidIsoUtc(params.createdAtUtc)) {
    return deepFreeze({
      ok: false,
      code: PutawayErrorCode.MalformedInput,
      reason: 'Invalid placementId or createdAtUtc.',
    });
  }
  const g = params.request.receivedGoods;
  return deepFreeze({
    ok: true,
    placement: {
      contractVersion: WAREHOUSE_PUTAWAY_CONTRACT_VERSION,
      domainId: DomainId.CoreDistribution,
      aiAuthorityLevel: AiAuthorityLevel.None,
      ownsStockQuantities: false,
      isInventoryLedger: false,
      isReservationAuthority: false,
      impliesStockExistsAtLocation: false,
      isAvailableInventory: false,
      isInventoryPosted: false,
      isPersisted: false,
      enablesWarehousePosting: false,
      soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
      placementId: params.placementId,
      status: 'planned',
      tenantId: params.request.targetTenantId,
      warehouseId: params.request.warehouseId,
      locationId: params.plan.recommendedLocationId,
      productId: g.productId,
      baseUnitId: g.baseUnitId,
      packagingId: g.packagingId,
      batchId: g.batchId,
      handlingUnitId: g.handlingUnitId,
      putawayId: params.request.putawayId,
      receivingSessionId: g.receivingSessionId,
      p33ReconciliationRef: params.p33ReconciliationRef ?? null,
      plannedByActorId: params.request.principal.actorId,
      confirmedByActorId: null,
      confirmationApprovalRefId: null,
      placementScanRef: null,
      version: 1,
      createdAtUtc: params.createdAtUtc,
      updatedAtUtc: params.createdAtUtc,
    },
  });
}

/**
 * Strictly validates a metadata-only `StockPlacementRecord`.
 * Rejects any authoritative quantity field (`onHandQty`, `availableQty`,
 * `reservedQty`, etc.), unknown keys, hostile inputs, violated non-claims,
 * and cross-tenant/cross-warehouse mismatches.
 */
export function validateStockPlacementRecord(
  raw: unknown,
  expectedScope?: { readonly tenantId?: string; readonly warehouseId?: string },
): {
  readonly valid: boolean;
  readonly value: StockPlacementRecord | null;
  readonly code: PutawayErrorCode | null;
  readonly reason: string | null;
} {
  const qtyScan = scanUntrustedInput(
    raw,
    FORBIDDEN_PLACEMENT_QUANTITY_KEYS,
    PutawayErrorCode.ForbiddenQuantityField as unknown as WarehouseReliabilityErrorCode,
  );
  if (!qtyScan.ok) {
    return deepFreeze({
      valid: false,
      value: null,
      code:
        qtyScan.code === WarehouseReliabilityErrorCode.HostileInput
          ? PutawayErrorCode.HostileInput
          : PutawayErrorCode.ForbiddenQuantityField,
      reason: qtyScan.reason ?? 'Forbidden quantity field or hostile input in StockPlacement.',
    });
  }
  if (!isPlainObject(raw)) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.MalformedInput,
      reason: 'StockPlacementRecord must be a plain object.',
    });
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_PLACEMENT_KEYS.has(key)) {
      return deepFreeze({
        valid: false,
        value: null,
        code: PutawayErrorCode.UnknownField,
        reason: `Unknown field "${key}" rejected on StockPlacementRecord.`,
      });
    }
  }
  if (raw.contractVersion !== WAREHOUSE_PUTAWAY_CONTRACT_VERSION) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.MalformedInput,
      reason: `Expected contractVersion "${WAREHOUSE_PUTAWAY_CONTRACT_VERSION}".`,
    });
  }
  if (raw.domainId !== DomainId.CoreDistribution) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.NonClaimViolated,
      reason: 'domainId must be core-distribution.',
    });
  }
  if (raw.aiAuthorityLevel !== AiAuthorityLevel.None) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.AiMutationForbidden,
      reason: 'aiAuthorityLevel must be none (NO_AI).',
    });
  }
  for (const flag of [
    'ownsStockQuantities',
    'isInventoryLedger',
    'isReservationAuthority',
    'impliesStockExistsAtLocation',
    'isAvailableInventory',
    'isInventoryPosted',
    'isPersisted',
    'enablesWarehousePosting',
  ] as const) {
    if (raw[flag] !== false) {
      return deepFreeze({
        valid: false,
        value: null,
        code: PutawayErrorCode.NonClaimViolated,
        reason: `${flag} must strictly be false.`,
      });
    }
  }
  if (raw.soleStockAuthority !== WAREHOUSE_AUTHORITY_MAP.soleStockAuthority) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.NonClaimViolated,
      reason: `soleStockAuthority must be "${WAREHOUSE_AUTHORITY_MAP.soleStockAuthority}".`,
    });
  }
  if (
    !isValidStrictId(raw.placementId) ||
    !isValidStrictId(raw.tenantId) ||
    !isValidStrictId(raw.warehouseId) ||
    !isValidStrictId(raw.locationId) ||
    !isValidStrictId(raw.productId) ||
    !isValidStrictId(raw.baseUnitId) ||
    !isValidStrictId(raw.plannedByActorId)
  ) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.MalformedInput,
      reason: 'Required StockPlacement identifiers are invalid.',
    });
  }
  if (expectedScope?.tenantId && raw.tenantId !== expectedScope.tenantId) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.CrossTenantDenied,
      reason: 'StockPlacement tenantId does not match expected tenant scope.',
    });
  }
  if (expectedScope?.warehouseId && raw.warehouseId !== expectedScope.warehouseId) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.WarehouseMismatch,
      reason: 'StockPlacement warehouseId does not match expected warehouse scope.',
    });
  }
  for (const optId of ['packagingId', 'batchId', 'handlingUnitId', 'putawayId', 'receivingSessionId', 'confirmationApprovalRefId', 'placementScanRef', 'confirmedByActorId'] as const) {
    if (raw[optId] !== null && !isValidStrictId(raw[optId])) {
      return deepFreeze({
        valid: false,
        value: null,
        code: PutawayErrorCode.MalformedInput,
        reason: `Optional identifier "${optId}" is invalid.`,
      });
    }
  }
  if (raw.p33ReconciliationRef !== null) {
    if (!isPlainObject(raw.p33ReconciliationRef)) {
      return deepFreeze({
        valid: false,
        value: null,
        code: PutawayErrorCode.MalformedInput,
        reason: 'p33ReconciliationRef must be null or a plain object.',
      });
    }
    for (const k of Object.keys(raw.p33ReconciliationRef)) {
      if (!ALLOWED_RECON_REF_KEYS.has(k)) {
        return deepFreeze({
          valid: false,
          value: null,
          code: PutawayErrorCode.UnknownField,
          reason: `Unknown field "${k}" on p33ReconciliationRef.`,
        });
      }
    }
    const mode = raw.p33ReconciliationRef.expectedWarehouseAttributionMode;
    if (mode !== 'attributed' && mode !== 'legacy_unassigned') {
      return deepFreeze({
        valid: false,
        value: null,
        code: PutawayErrorCode.MalformedInput,
        reason: 'expectedWarehouseAttributionMode must be "attributed" or "legacy_unassigned".',
      });
    }
    if (
      (raw.p33ReconciliationRef.transactionId !== null && !isValidStrictId(raw.p33ReconciliationRef.transactionId)) ||
      (raw.p33ReconciliationRef.movementId !== null && !isValidStrictId(raw.p33ReconciliationRef.movementId))
    ) {
      return deepFreeze({
        valid: false,
        value: null,
        code: PutawayErrorCode.MalformedInput,
        reason: 'Invalid transactionId or movementId in p33ReconciliationRef.',
      });
    }
  }
  if (raw.status !== 'planned' && raw.status !== 'confirmed_physical_unposted') {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.MalformedInput,
      reason: 'status must be "planned" or "confirmed_physical_unposted".',
    });
  }
  if (raw.status === 'planned' && (raw.confirmedByActorId !== null || raw.placementScanRef !== null)) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.NonClaimViolated,
      reason: 'Planned placement cannot carry confirmedByActorId or placementScanRef.',
    });
  }
  if (raw.status === 'confirmed_physical_unposted' && (raw.confirmedByActorId === null || raw.placementScanRef === null)) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.NonClaimViolated,
      reason: 'Confirmed physical placement requires both confirmedByActorId and placementScanRef.',
    });
  }
  if (!isNonNegSafeInt(raw.version) || raw.version < 1) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.MalformedInput,
      reason: 'version must be a positive safe integer.',
    });
  }
  if (!isValidIsoUtc(raw.createdAtUtc) || !isValidIsoUtc(raw.updatedAtUtc)) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.MalformedInput,
      reason: 'createdAtUtc and updatedAtUtc must be strict ISO-8601 UTC.',
    });
  }
  if ((raw.updatedAtUtc as string) < (raw.createdAtUtc as string)) {
    return deepFreeze({
      valid: false,
      value: null,
      code: PutawayErrorCode.MalformedInput,
      reason: 'updatedAtUtc cannot precede createdAtUtc.',
    });
  }

  return deepFreeze({
    valid: true,
    value: { ...(raw as unknown as StockPlacementRecord) },
    code: null,
    reason: null,
  });
}

// ---------------------------------------------------------------------------
// 5. Idempotency Gate & Putaway Confirmation (P7.05 + P7.06 + SoD)
// ---------------------------------------------------------------------------

export async function checkPutawayIdempotency(params: {
  readonly tenantId: PutawayPlanRequest['targetTenantId'];
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly operationType?: string;
  readonly port?: IdempotencyPersistencePort;
}) {
  const port = params.port ?? new UnavailableDurableIdempotencyAdapter();
  const decision = await evaluateIdempotencyDecision(port, {
    tenantId: params.tenantId,
    operationType: params.operationType ?? 'warehouse.putaway.confirm',
    idempotencyKey: params.idempotencyKey,
    requestHashSha256: params.requestHashSha256,
  });
  return deepFreeze({
    allowed: decision.allowExecution,
    code:
      decision.code === WarehouseReliabilityErrorCode.PersistenceUnavailable
        ? PutawayErrorCode.PersistenceUnavailable
        : decision.allowExecution
          ? null
          : PutawayErrorCode.IdempotencyBlocked,
    reason: decision.reason,
    reconciliationRequired: decision.reconciliationRequired,
    durableIdempotency: port.durable,
    kind: decision.kind,
  });
}

function denyConfirmation(
  code: PutawayErrorCode,
  reason: string,
  durableIdempotency = false,
  reconciliationRequired = false,
): PutawayConfirmationDecision {
  return deepFreeze({
    allowed: false,
    code,
    reason,
    confirmedPlacement: null,
    nextWorkflowStatus: null,
    nextWorkflowVersion: null,
    durableIdempotency,
    reconciliationRequired,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    isAvailableInventory: false,
    warehousePostingEnabled: false,
  });
}

/**
 * Evaluates confirmation of a physical placement (metadata-only, unposted).
 * Reuses P7.06 `evaluateWarehouseWorkflowTransition` (`putaway: InProgress -> Completed`),
 * P7.05 idempotency gating, tenant/warehouse allowlist, `NO_AI`, and SoD checks.
 * Fails closed when idempotency durability cannot be guaranteed.
 */
export async function evaluatePutawayConfirmation(
  request: PutawayConfirmationRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<PutawayConfirmationDecision> {
  // 1. Validate planned placement metadata
  const pCheck = validateStockPlacementRecord(request.plannedPlacement, {
    tenantId: request.tenantContext?.tenantId,
    warehouseId: request.plannedPlacement?.warehouseId,
  });
  if (!pCheck.valid || !pCheck.value) {
    return denyConfirmation(pCheck.code ?? PutawayErrorCode.MalformedInput, pCheck.reason ?? 'Invalid StockPlacement.');
  }
  const planned = pCheck.value;
  if (planned.status !== 'planned') {
    return denyConfirmation(
      PutawayErrorCode.TerminalStateLocked,
      'Only planned StockPlacement records can be confirmed.',
    );
  }

  // 2. Auth, tenant, NO_AI, RBAC, warehouse allowlist
  const auth = checkAuthAndWarehouseScope({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: planned.tenantId,
    warehouseId: planned.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
  });
  if (!auth.ok) {
    return denyConfirmation(auth.code, auth.reason);
  }

  // 3. Verify target location still matches ownership & is active/placeable
  const loc = request.targetLocation;
  if (
    !loc ||
    loc.identity.locationId !== planned.locationId ||
    loc.identity.tenantId !== planned.tenantId ||
    loc.identity.warehouseId !== planned.warehouseId
  ) {
    return denyConfirmation(
      PutawayErrorCode.InvalidLocation,
      'Target location does not match planned placement identity/tenant/warehouse.',
    );
  }
  if (
    loc.lifecycle.status !== WarehouseLocationStatus.Active ||
    loc.identity.type === WarehouseLocationType.Group
  ) {
    return denyConfirmation(
      PutawayErrorCode.LocationIneligible,
      `Target location "${loc.identity.code}" (${loc.identity.type}/${loc.lifecycle.status}) is not active/placeable.`,
    );
  }

  // 4. Separation of Duties when required by policy
  if (request.requireSod) {
    if (!isValidStrictId(request.initiatorActorId) || request.initiatorActorId === request.principal.actorId) {
      return denyConfirmation(
        PutawayErrorCode.SodViolation,
        'SoD violation: putaway confirmer cannot equal initiatorActorId.',
      );
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return denyConfirmation(
        PutawayErrorCode.MissingApprovalEvidence,
        'SoD-governed putaway confirmation requires a valid approvalRefId.',
      );
    }
  }

  // 5. Fingerprint & P7.06 legal putaway state transition (`InProgress -> Completed`)
  const fp = computeCanonicalRequestFingerprintSha256('warehouse.putaway.confirm', {
    placementId: planned.placementId,
    locationId: planned.locationId,
    placementScanRef: request.placementScanRef,
    expectedWorkflowVersion: request.expectedWorkflowVersion,
  });
  if (!fp.ok) {
    return denyConfirmation(PutawayErrorCode.HostileInput, fp.reason);
  }

  const transition = evaluateWarehouseWorkflowTransition({
    domain: 'putaway',
    tenantId: planned.tenantId,
    warehouseId: planned.warehouseId,
    currentState: request.currentWorkflowStatus,
    targetState: PutawayWorkflowStatus.Completed,
    currentVersion: request.currentWorkflowVersion,
    command: {
      contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
      operationId: request.operationId,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: fp.digestSha256,
      expectedVersion: request.expectedWorkflowVersion,
      occurredAtUtc: request.occurredAtUtc,
      evidence: {
        evidenceKeys: ['target_location_ref', 'placement_scan_ref'],
        reason: 'Physical placement scan verified (metadata-only; unposted).',
        approvalRefId: request.approvalRefId,
        initiatorActorId: request.initiatorActorId,
      },
    },
    tenantContext: request.tenantContext,
    principal: request.principal,
    warehouseAccessGrant: request.warehouseAccessGrant,
  });

  if (!transition.allowed) {
    const mappedCode =
      transition.code === 'WH_WF_TERMINAL_STATE_LOCKED'
        ? PutawayErrorCode.TerminalStateLocked
        : transition.code === 'WH_WF_AI_MUTATION_FORBIDDEN'
          ? PutawayErrorCode.AiMutationForbidden
          : PutawayErrorCode.IllegalTransition;
    return denyConfirmation(mappedCode, transition.reason);
  }

  // 6. Durable idempotency gate (default and non-durable adapters fail closed!)
  const idem = await checkPutawayIdempotency({
    tenantId: planned.tenantId,
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return denyConfirmation(
      idem.code ?? PutawayErrorCode.IdempotencyBlocked,
      idem.reason,
      idem.durableIdempotency,
      idem.reconciliationRequired,
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return denyConfirmation(
      PutawayErrorCode.PersistenceUnavailable,
      'Putaway confirmation requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
      false,
      false,
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Physical placement confirmed as metadata-only unposted record (zero stock ledger or reservation mutation).',
    confirmedPlacement: {
      ...planned,
      status: 'confirmed_physical_unposted',
      confirmedByActorId: request.principal.actorId,
      confirmationApprovalRefId: request.approvalRefId,
      placementScanRef: request.placementScanRef,
      version: planned.version + 1,
      updatedAtUtc: request.occurredAtUtc,
    },
    nextWorkflowStatus: PutawayWorkflowStatus.Completed,
    nextWorkflowVersion: transition.nextVersion,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    isAvailableInventory: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 6. P3.3 Stock Ledger Reconciliation Helper (Read-Only, Zero Authority)
// ---------------------------------------------------------------------------

/**
 * Reconciles metadata-only `StockPlacementRecord` references against canonical
 * P3.3 `StockTransactionRecord` and `StockMovementRecord`.
 * Never asserts or derives stock quantities from placement metadata.
 */
export function reconcileStockPlacementWithP33Movement(params: {
  readonly placement: StockPlacementRecord;
  readonly transaction: StockTransactionRecord;
  readonly movement: StockMovementRecord;
}): StockPlacementReconciliationResult {
  const { placement, transaction, movement } = params;
  const discrepancies: string[] = [];

  if (placement.tenantId !== transaction.tenantId || placement.tenantId !== movement.tenantId) {
    discrepancies.push('TENANT_MISMATCH');
  }
  if (movement.transactionId !== transaction.id) {
    discrepancies.push('MOVEMENT_TRANSACTION_ID_MISMATCH');
  }
  if (placement.productId !== movement.productId) {
    discrepancies.push('PRODUCT_ID_MISMATCH');
  }
  if (placement.baseUnitId !== movement.baseUnitId) {
    discrepancies.push('BASE_UNIT_ID_MISMATCH');
  }

  const ref = placement.p33ReconciliationRef;
  if (ref) {
    if (ref.transactionId !== null && ref.transactionId !== transaction.id) {
      discrepancies.push('RECON_TRANSACTION_ID_MISMATCH');
    }
    if (ref.movementId !== null && ref.movementId !== movement.id) {
      discrepancies.push('RECON_MOVEMENT_ID_MISMATCH');
    }
    const attr = resolveMovementWarehouseAttribution(movement);
    if (attr.mode !== ref.expectedWarehouseAttributionMode) {
      discrepancies.push(`WAREHOUSE_ATTRIBUTION_MODE_MISMATCH:${attr.mode}!=${ref.expectedWarehouseAttributionMode}`);
    } else if (
      attr.mode === 'attributed' &&
      (attr.warehouseRef.tenantId !== placement.tenantId ||
        attr.warehouseRef.warehouseId !== placement.warehouseId)
    ) {
      discrepancies.push('WAREHOUSE_ATTRIBUTION_SCOPE_MISMATCH');
    }
  } else {
    const attr = resolveMovementWarehouseAttribution(movement);
    if (
      attr.mode === 'attributed' &&
      (attr.warehouseRef.tenantId !== placement.tenantId ||
        attr.warehouseRef.warehouseId !== placement.warehouseId)
    ) {
      discrepancies.push('WAREHOUSE_ATTRIBUTION_SCOPE_MISMATCH');
    }
  }

  return deepFreeze({
    matched: discrepancies.length === 0,
    code: discrepancies.length === 0 ? null : PutawayErrorCode.ReconciliationMismatch,
    discrepancies,
    placementDefinesQuantity: false,
    soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  });
}

export function inspectPutawayReadiness(): PutawayReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_PUTAWAY_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_PUTAWAY_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_PUTAWAY_POLICY_DECISIONS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
