/**
 * P7.10 — Deterministic FEFO, Reservation-Aware Picking & Pick Verification Engine.
 *
 * Pure server-side workflow planning and verification governance module reusing
 * canonical P3.3, P3.4, P3.5, P6, and P7.03–P7.09 primitives:
 * - P3.3 `StockLedgerService` remains SOLE stock quantity authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE sales demand authority.
 * - Unknown/missing expiry dates are NEVER assumed safe or expired.
 * - Zero double subtraction of reserved / allocated / picked / staged quantities.
 * - Zero stock movement, reservation mutation, or dispatch execution.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly enforced.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - Hostile/forged-claim input scanning and deeply frozen immutable outputs.
 */

import {
  BatchLifecycleStatus,
  compareIsoDateOnly,
  diffIsoDateDays,
  validateBatchNumber,
  validateIsoDateOnly,
} from '../../src/shared/batchInventory.ts';
import { INVENTORY_PERMISSIONS } from '../../src/shared/inventory.ts';
import { ReservationStatus } from '../../src/shared/inventoryReservation.ts';
import { ActorKind, evaluateGovernanceGuard } from '../../src/shared/security.ts';
import { WAREHOUSE_PERMISSIONS } from '../../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationType,
} from '../../src/shared/warehouseLocationContracts.ts';
import {
  MAX_PICK_CANDIDATES,
  MAX_PICK_REASON_LENGTH,
  PickingErrorCode,
  UNRESOLVED_PICKING_POLICY_DECISIONS,
  WAREHOUSE_PICKING_CONTRACT_VERSION,
  WAREHOUSE_PICKING_NON_CLAIMS,
  type AuthoritativePickCandidateEvidence,
  type FefoPickExcludedCandidate,
  type FefoPickPlanRequest,
  type FefoPickPlanResult,
  type FefoPickRecommendationLine,
  type PickExpiryState,
  type PickQuantityBreakdownRef,
  type PickVerificationDecision,
  type PickVerificationRequest,
  type PickingExpiryPolicy,
  type PickingReadinessSnapshot,
} from '../../src/shared/warehousePickingContracts.ts';
import {
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import { convertPackagesToScaledBaseExact } from '../../src/shared/warehouseStockDimensionValidators.ts';
import {
  PickWorkflowStatus,
  WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
} from '../../src/shared/warehouseWorkflowContracts.ts';
import { evaluateWarehouseWorkflowTransition } from '../../src/shared/warehouseWorkflowValidators.ts';
import { validateStockPlacementRecord } from './putawayGovernance.ts';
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
const PRINTABLE_BARCODE_PATTERN = /^[\x21-\x7e]{1,128}$/;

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
  'enablewarehouseposting',
  'posttoledger',
  'consumereservation',
  'mutatereservation',
  'partialpickauthorized',
  'allowfefooverride',
]);

const ELIGIBLE_RESERVATION_STATUSES: ReadonlySet<ReservationStatus> = new Set([
  ReservationStatus.Active,
  ReservationStatus.PartiallyConsumed,
]);

const BREAKDOWN_KEYS: readonly (keyof PickQuantityBreakdownRef)[] = Object.freeze([
  'onHandQtyScaled',
  'reservedQtyScaled',
  'allocatedQtyScaled',
  'pickedQtyScaled',
  'stagedQtyScaled',
]);

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Deterministic, Zero Clock/Locale/Float)
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Reflect.ownKeys(obj)) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function isValidStrictId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 128 &&
    !CONTROL_CHAR_PATTERN.test(raw) &&
    STRICT_ID_PATTERN.test(raw)
  );
}

function isValidIsoUtc(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 40 &&
    !CONTROL_CHAR_PATTERN.test(raw) &&
    STRICT_ISO_UTC_PATTERN.test(raw)
  );
}

function isValidBoundedText(raw: unknown, maxLen = MAX_PICK_REASON_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function isNonNegSafeInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}

function parseNonNegBigInt(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || !UNSIGNED_INT_PATTERN.test(raw)) return null;
  try {
    const n = BigInt(raw);
    return n >= 0n ? n : null;
  } catch {
    return null;
  }
}

function compareAscii(a: string, b: string): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

const ALWAYS_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'consumereservation',
  'mutatereservation',
  'partialpickauthorized',
  'allowfefooverride',
]);

const PRINCIPAL_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'actorid',
  'actorkind',
  'roleids',
  'permissions',
]);

function scanForForgedOverrides(
  value: unknown,
  path = '$',
  depth = 0,
  seen = new WeakSet<object>(),
): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;
  const obj = value as object;
  if (seen.has(obj)) return null;
  seen.add(obj);
  for (const key of Reflect.ownKeys(obj)) {
    if (typeof key !== 'string') continue;
    const lower = key.toLowerCase();
    if (ALWAYS_FORBIDDEN_KEYS.has(lower)) {
      return `Forged override key "${key}" rejected at ${path}.${key}.`;
    }
    if (depth > 0 && FORBIDDEN_INPUT_OVERRIDE_KEYS.has(lower)) {
      const isAllowedTenantIdField =
        key === 'tenantId' &&
        (path === '$.tenantContext' ||
          path === '$.principal' ||
          path === '$.warehouseAccessGrant' ||
          path.endsWith('.placement') ||
          path.endsWith('.identity'));
      const isAllowedPrincipalField =
        path === '$.principal' && PRINCIPAL_ALLOWED_KEYS.has(lower);
      if (!isAllowedTenantIdField && !isAllowedPrincipalField) {
        return `Forged override key "${key}" rejected at ${path}.${key}.`;
      }
    }
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && 'value' in desc && typeof desc.value === 'object' && desc.value !== null) {
      const nested = scanForForgedOverrides(desc.value, `${path}.${key}`, depth + 1, seen);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function checkAuthAndWarehouseScope(params: {
  readonly tenantContext: FefoPickPlanRequest['tenantContext'];
  readonly principal: FefoPickPlanRequest['principal'];
  readonly targetTenantId: FefoPickPlanRequest['targetTenantId'];
  readonly warehouseId: FefoPickPlanRequest['warehouseId'];
  readonly warehouseAccessGrant: FefoPickPlanRequest['warehouseAccessGrant'];
  readonly mode: 'plan_read' | 'verify_mutate';
}): { readonly ok: true } | { readonly ok: false; readonly code: PickingErrorCode; readonly reason: string } {
  const tc = params.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return {
      ok: false,
      code: PickingErrorCode.UnverifiedTenantContext,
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
      code: PickingErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant picking operation denied.',
    };
  }
  if (params.mode === 'verify_mutate' && params.principal.actorKind === ActorKind.AiAgent) {
    return {
      ok: false,
      code: PickingErrorCode.AiMutationForbidden,
      reason: 'AI actors are permanently prohibited from authorizing pick verification (NO_AI).',
    };
  }

  if (params.mode === 'verify_mutate') {
    const gov = evaluateGovernanceGuard({
      principal: params.principal,
      targetTenantId: tc.tenantId,
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      isStateMutating: true,
    });
    if (!gov.allowed) {
      return {
        ok: false,
        code: PickingErrorCode.PermissionDenied,
        reason: gov.reason,
      };
    }
  } else {
    const readPermCandidates = [
      INVENTORY_PERMISSIONS.READ,
      WAREHOUSE_PERMISSIONS.READ,
      WAREHOUSE_PERMISSIONS.UPDATE,
    ] as const;
    const anyAllowed = readPermCandidates.some(
      (perm) =>
        evaluateGovernanceGuard({
          principal: params.principal,
          targetTenantId: tc.tenantId,
          requiredPermission: perm,
          isStateMutating: false,
        }).allowed,
    );
    if (!anyAllowed) {
      return {
        ok: false,
        code: PickingErrorCode.PermissionDenied,
        reason: 'Actor lacks required read/update permission for FEFO pick planning.',
      };
    }
  }

  if (!isValidStrictId(params.warehouseId)) {
    return {
      ok: false,
      code: PickingErrorCode.MalformedInput,
      reason: 'Invalid warehouseId.',
    };
  }
  const grant = params.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return {
      ok: false,
      code: PickingErrorCode.WarehouseAccessUnavailable,
      reason: 'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    };
  }
  if (grant.tenantId !== tc.tenantId) {
    return {
      ok: false,
      code: PickingErrorCode.CrossTenantDenied,
      reason: 'WarehouseAccessGrant tenant mismatch.',
    };
  }
  if (!grant.allowedWarehouseIds.includes(params.warehouseId)) {
    return {
      ok: false,
      code: PickingErrorCode.WarehouseAccessDenied,
      reason: `Actor is not authorized for warehouse "${params.warehouseId}".`,
    };
  }
  return { ok: true };
}

function failPlan(
  request: Partial<FefoPickPlanRequest>,
  code: PickingErrorCode,
  reason: string,
  excludedCandidates: readonly FefoPickExcludedCandidate[] = [],
): FefoPickPlanResult {
  return deepFreeze({
    ok: false,
    code,
    reason,
    pickId: (request.pickId ?? 'unknown') as FefoPickPlanRequest['pickId'],
    status: 'blocked',
    salesOrderId: request.demand?.salesOrderId ?? null,
    reservationId: request.demand?.reservationId ?? null,
    requestedQtyScaled: request.demand?.requestedQtyScaled ?? null,
    totalRecommendedQtyScaled: '0',
    shortfallQtyScaled: request.demand?.requestedQtyScaled ?? '0',
    isPartialPlan: false,
    partialPickAuthorized: false,
    requestHashSha256: null,
    recommendedLines: [],
    excludedCandidates,
    infersAtpFromPlacement: false,
    reservesOrReleasesStock: false,
    consumesReservations: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    liveFefoExecutionVerified: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 1. Anti-Double-Counting Quantity Breakdown Validator
// ---------------------------------------------------------------------------

export interface PickQuantityBreakdownValidation {
  readonly valid: boolean;
  readonly code: PickingErrorCode | null;
  readonly reason: string | null;
  readonly parsed: {
    readonly onHand: bigint;
    readonly reserved: bigint;
    readonly allocated: bigint;
    readonly picked: bigint;
    readonly staged: bigint;
  } | null;
}

/**
 * Validates the strict subset hierarchy preventing double subtraction:
 * `onHand >= reserved >= allocated >= picked >= staged >= 0`.
 */
export function validatePickQuantityBreakdown(raw: unknown): PickQuantityBreakdownValidation {
  const scan = scanUntrustedInput(raw);
  if (!scan.ok) {
    return deepFreeze({
      valid: false,
      code: PickingErrorCode.HostileInput,
      reason: scan.reason ?? 'Hostile input rejected.',
      parsed: null,
    });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return deepFreeze({
      valid: false,
      code: PickingErrorCode.MalformedInput,
      reason: 'quantityBreakdown must be a plain object.',
      parsed: null,
    });
  }
  const rec = raw as Record<string, unknown>;
  for (const key of Reflect.ownKeys(rec)) {
    if (typeof key !== 'string' || !(BREAKDOWN_KEYS as readonly string[]).includes(key)) {
      return deepFreeze({
        valid: false,
        code: PickingErrorCode.MalformedInput,
        reason: `Unexpected key "${String(key)}" in quantityBreakdown.`,
        parsed: null,
      });
    }
  }
  const onHand = parseNonNegBigInt(rec.onHandQtyScaled);
  const reserved = parseNonNegBigInt(rec.reservedQtyScaled);
  const allocated = parseNonNegBigInt(rec.allocatedQtyScaled);
  const picked = parseNonNegBigInt(rec.pickedQtyScaled);
  const staged = parseNonNegBigInt(rec.stagedQtyScaled);

  if (onHand === null || reserved === null || allocated === null || picked === null || staged === null) {
    return deepFreeze({
      valid: false,
      code: PickingErrorCode.MalformedInput,
      reason: 'All quantityBreakdown fields must be non-negative integer strings (QUANTITY_SCALE = 1000).',
      parsed: null,
    });
  }
  if (onHand < reserved) {
    return deepFreeze({
      valid: false,
      code: PickingErrorCode.ReservationDoubleCount,
      reason: `Quantity subset violation: onHand (${onHand}) < reserved (${reserved}).`,
      parsed: null,
    });
  }
  if (reserved < allocated) {
    return deepFreeze({
      valid: false,
      code: PickingErrorCode.ReservationDoubleCount,
      reason: `Quantity subset violation: reserved (${reserved}) < allocated (${allocated}).`,
      parsed: null,
    });
  }
  if (allocated < picked) {
    return deepFreeze({
      valid: false,
      code: PickingErrorCode.ReservationDoubleCount,
      reason: `Quantity subset violation: allocated (${allocated}) < picked (${picked}).`,
      parsed: null,
    });
  }
  if (picked < staged) {
    return deepFreeze({
      valid: false,
      code: PickingErrorCode.ReservationDoubleCount,
      reason: `Quantity subset violation: picked (${picked}) < staged (${staged}).`,
      parsed: null,
    });
  }
  return deepFreeze({
    valid: true,
    code: null,
    reason: null,
    parsed: { onHand, reserved, allocated, picked, staged },
  });
}

// ---------------------------------------------------------------------------
// 2. Expiry Classification (Explicit Unknown — Never Assumed Safe or Expired)
// ---------------------------------------------------------------------------

function classifyExpiryState(params: {
  readonly expiryDate: string | null;
  readonly businessDateIso: string;
  readonly policy: PickingExpiryPolicy;
}): PickExpiryState {
  if (params.expiryDate === null) {
    return 'unknown_expiry';
  }
  const dateCheck = validateIsoDateOnly(params.expiryDate, 'expiryDate');
  if (!dateCheck.valid) {
    return 'invalid_date';
  }
  if (compareIsoDateOnly(params.expiryDate, params.businessDateIso) <= 0) {
    return 'known_expired';
  }
  if (params.policy.nearExpiryThresholdDaysPolicy !== null) {
    const remainingDays = diffIsoDateDays(params.businessDateIso, params.expiryDate);
    if (remainingDays <= params.policy.nearExpiryThresholdDaysPolicy) {
      return 'known_near_expiry';
    }
  }
  return 'known_fresh';
}

// ---------------------------------------------------------------------------
// 3. Deterministic FEFO, Reservation-Aware Picking Planner
// ---------------------------------------------------------------------------

interface RankedPickCandidate {
  readonly candidate: AuthoritativePickCandidateEvidence;
  readonly expiryState: PickExpiryState;
  readonly eligibleQty: bigint;
  readonly receiptSeq: bigint | null;
}

function validateExpiryPolicy(policy: PickingExpiryPolicy | null | undefined): string | null {
  if (!policy || typeof policy !== 'object') {
    return 'expiryPolicy is required.';
  }
  if (
    typeof policy.allowUnknownExpiryPolicy !== 'boolean' ||
    typeof policy.allowExpiredPolicy !== 'boolean' ||
    typeof policy.allowBlockedOrQuarantinedPolicy !== 'boolean' ||
    typeof policy.allowNearExpiryPolicy !== 'boolean'
  ) {
    return 'All boolean flags in expiryPolicy must be explicitly specified.';
  }
  if (
    policy.nearExpiryThresholdDaysPolicy !== null &&
    !isNonNegSafeInt(policy.nearExpiryThresholdDaysPolicy)
  ) {
    return 'nearExpiryThresholdDaysPolicy must be null or a non-negative safe integer.';
  }
  return null;
}

/**
 * Produces a deterministic, read-only FEFO picking recommendation using
 * authoritative P3.3 stock evidence, P3.5 reservation evidence, P6 fulfilment
 * demand, and confirmed P7.08 metadata-only `StockPlacement` records.
 *
 * - Fails closed on stale/incomplete/unavailable stock or reservation evidence.
 * - Fails closed on double-counting subset inversions.
 * - Never infers ATP or available stock from placement metadata.
 * - Never authorizes partial picks automatically (`partialPickAuthorized: false`).
 * - Never mutates stock ledger or reservations.
 */
export function planFefoReservationAwarePicking(
  request: FefoPickPlanRequest,
): FefoPickPlanResult {
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return failPlan(request, PickingErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    return failPlan(request, PickingErrorCode.ForgedClientClaim, forged);
  }

  if (
    !isValidStrictId(request.pickId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId)
  ) {
    return failPlan(request, PickingErrorCode.MalformedInput, 'Invalid pickId, idempotencyKey, or operationId.');
  }
  const bDateCheck = validateIsoDateOnly(request.businessDateIso, 'businessDateIso');
  if (!bDateCheck.valid) {
    return failPlan(request, PickingErrorCode.MalformedInput, bDateCheck.message);
  }

  const auth = checkAuthAndWarehouseScope({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    mode: 'plan_read',
  });
  if (!auth.ok) {
    return failPlan(request, auth.code, auth.reason);
  }

  const policyErr = validateExpiryPolicy(request.expiryPolicy);
  if (policyErr !== null) {
    return failPlan(request, PickingErrorCode.MalformedInput, policyErr);
  }

  const demand = request.demand;
  if (
    !demand ||
    !isValidStrictId(demand.salesOrderId) ||
    !isValidStrictId(demand.salesOrderLineId) ||
    !isValidStrictId(demand.reservationId) ||
    !isValidStrictId(demand.productId) ||
    !isValidStrictId(demand.baseUnitId) ||
    (demand.packagingId !== null && !isValidStrictId(demand.packagingId))
  ) {
    return failPlan(request, PickingErrorCode.MalformedInput, 'Invalid demand identifiers.');
  }

  const requestedQty = parseNonNegBigInt(demand.requestedQtyScaled);
  const reservationQty = parseNonNegBigInt(demand.reservationQtyScaled);
  if (requestedQty === null || requestedQty <= 0n || reservationQty === null) {
    return failPlan(
      request,
      PickingErrorCode.MalformedInput,
      'requestedQtyScaled must be a positive integer string and reservationQtyScaled non-negative.',
    );
  }

  // Authoritative source completeness & freshness fail-closed gates
  if (
    demand.stockSnapshotCompleteness === 'unavailable' ||
    demand.stockSnapshotFreshness === 'unavailable' ||
    demand.reservationCompleteness === 'unavailable' ||
    demand.reservationFreshness === 'unavailable'
  ) {
    return failPlan(
      request,
      PickingErrorCode.SourceUnavailable,
      'Authoritative P3.3 stock or P3.5 reservation evidence is unavailable.',
    );
  }
  if (
    demand.stockSnapshotCompleteness !== 'complete' ||
    demand.stockSnapshotFreshness !== 'fresh' ||
    demand.reservationCompleteness !== 'complete' ||
    demand.reservationFreshness !== 'fresh'
  ) {
    return failPlan(
      request,
      PickingErrorCode.SourceStaleOrIncomplete,
      'Authoritative P3.3 stock or P3.5 reservation snapshot is stale or incomplete; pick planning blocked.',
    );
  }

  // Authoritative reservation lifecycle & ceiling check
  if (!ELIGIBLE_RESERVATION_STATUSES.has(demand.reservationStatus)) {
    return failPlan(
      request,
      PickingErrorCode.ReservationIneligible,
      `Reservation status "${demand.reservationStatus}" is not eligible for picking.`,
    );
  }
  if (requestedQty > reservationQty) {
    return failPlan(
      request,
      PickingErrorCode.ReservationIneligible,
      `Requested pick quantity (${requestedQty}) exceeds authoritative reserved quantity (${reservationQty}).`,
    );
  }

  if (!Array.isArray(request.candidates) || request.candidates.length > MAX_PICK_CANDIDATES) {
    return failPlan(
      request,
      PickingErrorCode.MalformedInput,
      `candidates must be an array with at most ${MAX_PICK_CANDIDATES} entries.`,
    );
  }

  const eligible: RankedPickCandidate[] = [];
  const excluded: FefoPickExcludedCandidate[] = [];
  const seenPlacementIds = new Set<string>();

  for (const cand of request.candidates) {
    if (!cand || !cand.placement || !cand.location) {
      return failPlan(request, PickingErrorCode.MalformedInput, 'Candidate entry missing placement or location.');
    }

    const pCheck = validateStockPlacementRecord(cand.placement, {
      tenantId: request.targetTenantId,
      warehouseId: request.warehouseId,
    });
    const reasons: string[] = [];
    const loc = cand.location;
    const plc = cand.placement;

    if (seenPlacementIds.has(plc.placementId)) {
      reasons.push('DUPLICATE_CANDIDATE_PLACEMENT');
    } else {
      seenPlacementIds.add(plc.placementId);
    }

    if (!pCheck.valid) {
      reasons.push(`INVALID_PLACEMENT:${pCheck.code ?? 'UNKNOWN'}`);
    } else if (plc.status !== 'confirmed_physical_unposted') {
      reasons.push(`PLACEMENT_NOT_CONFIRMED:${plc.status}`);
    }

    if (plc.productId !== demand.productId) {
      reasons.push('PRODUCT_ID_MISMATCH');
    }
    if (plc.baseUnitId !== demand.baseUnitId) {
      reasons.push('BASE_UNIT_ID_MISMATCH');
    }
    if (
      demand.packagingId !== null &&
      plc.packagingId !== null &&
      plc.packagingId !== demand.packagingId
    ) {
      reasons.push('PACKAGING_ID_MISMATCH');
    }

    if (
      loc.identity.tenantId !== request.targetTenantId ||
      loc.identity.warehouseId !== request.warehouseId ||
      loc.identity.locationId !== plc.locationId
    ) {
      reasons.push('LOCATION_SCOPE_MISMATCH');
    }
    if (loc.lifecycle.status !== WarehouseLocationStatus.Active) {
      reasons.push(`LOCATION_NOT_ACTIVE:${loc.lifecycle.status}`);
    }
    if (
      loc.identity.type !== WarehouseLocationType.Picking &&
      loc.identity.type !== WarehouseLocationType.Storage
    ) {
      reasons.push(`LOCATION_TYPE_NOT_PICKABLE:${loc.identity.type}`);
    }

    if (cand.batchId !== null && !isValidStrictId(cand.batchId)) {
      reasons.push('INVALID_BATCH_ID');
    }
    if (cand.batchId !== null && plc.batchId !== null && plc.batchId !== cand.batchId) {
      reasons.push('BATCH_ID_MISMATCH');
    }
    if (cand.batchNumber !== null && !validateBatchNumber(cand.batchNumber).valid) {
      reasons.push('INVALID_BATCH_NUMBER');
    }
    if (
      cand.batchLifecycleStatus !== null &&
      cand.batchLifecycleStatus !== BatchLifecycleStatus.Active &&
      !request.expiryPolicy.allowBlockedOrQuarantinedPolicy
    ) {
      reasons.push(`BATCH_STATUS_INELIGIBLE:${cand.batchLifecycleStatus}`);
    }

    const expiryState = classifyExpiryState({
      expiryDate: cand.expiryDate,
      businessDateIso: request.businessDateIso,
      policy: request.expiryPolicy,
    });
    if (expiryState === 'invalid_date') {
      reasons.push('INVALID_EXPIRY_DATE');
    } else if (expiryState === 'known_expired' && !request.expiryPolicy.allowExpiredPolicy) {
      reasons.push('BATCH_EXPIRED');
    } else if (expiryState === 'known_near_expiry' && !request.expiryPolicy.allowNearExpiryPolicy) {
      reasons.push('BATCH_NEAR_EXPIRY_EXCLUDED_BY_POLICY');
    } else if (expiryState === 'unknown_expiry' && !request.expiryPolicy.allowUnknownExpiryPolicy) {
      reasons.push('UNKNOWN_EXPIRY_EXCLUDED_BY_POLICY');
    }

    // Strict anti-double-counting check on optional breakdown (fail closed on breach)
    if (cand.quantityBreakdown !== undefined && cand.quantityBreakdown !== null) {
      const bd = validatePickQuantityBreakdown(cand.quantityBreakdown);
      if (!bd.valid) {
        return failPlan(
          request,
          bd.code ?? PickingErrorCode.ReservationDoubleCount,
          `Candidate ${plc.placementId}: ${bd.reason ?? 'Invalid quantityBreakdown.'}`,
          excluded,
        );
      }
    }

    const p33Available = parseNonNegBigInt(cand.p33AvailableQtyScaled);
    const p33OnHand = parseNonNegBigInt(cand.p33OnHandQtyScaled);
    const otherReserved = parseNonNegBigInt(cand.otherReservedQtyScaled);
    if (p33Available === null || p33OnHand === null || otherReserved === null) {
      return failPlan(
        request,
        PickingErrorCode.MalformedInput,
        `Candidate ${plc.placementId} has invalid P3.3/P3.5 scaled quantity strings.`,
        excluded,
      );
    }
    if (p33Available > p33OnHand) {
      return failPlan(
        request,
        PickingErrorCode.ReservationDoubleCount,
        `Candidate ${plc.placementId}: p33Available (${p33Available}) exceeds p33OnHand (${p33OnHand}).`,
        excluded,
      );
    }
    if (otherReserved > p33OnHand) {
      return failPlan(
        request,
        PickingErrorCode.ReservationDoubleCount,
        `Candidate ${plc.placementId}: otherReserved (${otherReserved}) exceeds p33OnHand (${p33OnHand}).`,
        excluded,
      );
    }

    let receiptSeq: bigint | null = null;
    if (cand.verifiedReceiptSequence !== null) {
      receiptSeq = parseNonNegBigInt(cand.verifiedReceiptSequence);
      if (receiptSeq === null) {
        reasons.push('INVALID_RECEIPT_SEQUENCE');
      }
    }

    // Anti-double-subtraction formula:
    // Caps P3.3 available quantity by on-hand net of OTHER reservations only,
    // never double-subtracting this demand's own reservation.
    const netOfOtherReserved = p33OnHand - otherReserved;
    const eligibleQty = p33Available < netOfOtherReserved ? p33Available : netOfOtherReserved;
    if (eligibleQty <= 0n) {
      reasons.push('NO_ELIGIBLE_QUANTITY');
    }

    if (reasons.length > 0) {
      excluded.push({
        locationId: loc.identity.locationId,
        locationCode: loc.identity.code,
        placementId: plc.placementId,
        batchId: cand.batchId,
        expiryDate: cand.expiryDate,
        expiryState,
        reasons,
      });
      continue;
    }

    eligible.push({
      candidate: cand,
      expiryState,
      eligibleQty,
      receiptSeq,
    });
  }

  // Deterministic FEFO + tie-break sort (pure ASCII, zero localeCompare)
  eligible.sort((a, b) => {
    const aKnown = a.expiryState === 'unknown_expiry' ? 1 : 0;
    const bKnown = b.expiryState === 'unknown_expiry' ? 1 : 0;
    if (aKnown !== bKnown) return aKnown - bKnown;

    if (aKnown === 0 && a.candidate.expiryDate !== null && b.candidate.expiryDate !== null) {
      const expCmp = compareIsoDateOnly(a.candidate.expiryDate, b.candidate.expiryDate);
      if (expCmp !== 0) return expCmp;
    }

    const aLocTypeRank = a.candidate.location.identity.type === WarehouseLocationType.Picking ? 0 : 1;
    const bLocTypeRank = b.candidate.location.identity.type === WarehouseLocationType.Picking ? 0 : 1;
    if (aLocTypeRank !== bLocTypeRank) return aLocTypeRank - bLocTypeRank;

    if (a.receiptSeq !== null && b.receiptSeq !== null) {
      if (a.receiptSeq < b.receiptSeq) return -1;
      if (a.receiptSeq > b.receiptSeq) return 1;
    } else if (a.receiptSeq !== null || b.receiptSeq !== null) {
      return a.receiptSeq !== null ? -1 : 1;
    }

    const codeCmp = compareAscii(a.candidate.location.identity.code, b.candidate.location.identity.code);
    if (codeCmp !== 0) return codeCmp;

    const batchCmp = compareAscii(a.candidate.batchId ?? '', b.candidate.batchId ?? '');
    if (batchCmp !== 0) return batchCmp;

    const locIdCmp = compareAscii(a.candidate.location.identity.locationId, b.candidate.location.identity.locationId);
    if (locIdCmp !== 0) return locIdCmp;

    return compareAscii(a.candidate.placement.placementId, b.candidate.placement.placementId);
  });

  // Deterministic greedy allocation
  const recommendedLines: FefoPickRecommendationLine[] = [];
  let remaining = requestedQty;
  let totalRecommended = 0n;

  for (const item of eligible) {
    if (remaining <= 0n) break;
    const take = item.eligibleQty < remaining ? item.eligibleQty : remaining;
    remaining -= take;
    totalRecommended += take;
    recommendedLines.push({
      rank: recommendedLines.length + 1,
      locationId: item.candidate.location.identity.locationId,
      locationCode: item.candidate.location.identity.code,
      placementId: item.candidate.placement.placementId,
      productId: demand.productId,
      baseUnitId: demand.baseUnitId,
      batchId: item.candidate.batchId,
      batchNumber: item.candidate.batchNumber,
      expiryDate: item.candidate.expiryDate,
      expiryState: item.expiryState,
      verifiedReceiptSequence: item.candidate.verifiedReceiptSequence,
      eligibleBeforePickScaled: item.eligibleQty.toString(),
      recommendedPickQtyScaled: take.toString(),
      remainingEligibleAfterPlanScaled: (item.eligibleQty - take).toString(),
    });
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.picking.plan', {
    pickId: request.pickId,
    businessDateIso: request.businessDateIso,
    warehouseId: request.warehouseId,
    salesOrderId: demand.salesOrderId,
    salesOrderLineId: demand.salesOrderLineId,
    reservationId: demand.reservationId,
    productId: demand.productId,
    requestedQtyScaled: demand.requestedQtyScaled,
    recommendedCount: recommendedLines.length,
    totalRecommendedQtyScaled: totalRecommended.toString(),
  });
  if (!fp.ok) {
    return failPlan(request, PickingErrorCode.HostileInput, fp.reason, excluded);
  }

  const isInsufficient = remaining > 0n;

  return deepFreeze({
    ok: !isInsufficient,
    code: isInsufficient ? PickingErrorCode.InsufficientEligibleStock : null,
    reason: isInsufficient
      ? `Insufficient eligible stock: recommended ${totalRecommended} of ${requestedQty} (shortfall ${remaining}); partial pick is NOT auto-authorized.`
      : `FEFO pick plan fully covers ${requestedQty} across ${recommendedLines.length} eligible placement(s) (read-only; zero stock or reservation mutation).`,
    pickId: request.pickId,
    status: isInsufficient ? 'insufficient_eligible_stock' : 'planned_full',
    salesOrderId: demand.salesOrderId,
    reservationId: demand.reservationId,
    requestedQtyScaled: demand.requestedQtyScaled,
    totalRecommendedQtyScaled: totalRecommended.toString(),
    shortfallQtyScaled: remaining.toString(),
    isPartialPlan: isInsufficient && totalRecommended > 0n,
    partialPickAuthorized: false,
    requestHashSha256: fp.digestSha256,
    recommendedLines,
    excludedCandidates: excluded,
    infersAtpFromPlacement: false,
    reservesOrReleasesStock: false,
    consumesReservations: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    liveFefoExecutionVerified: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 4. Durable Idempotency Gate
// ---------------------------------------------------------------------------

export async function checkPickingIdempotency(params: {
  readonly tenantId: PickVerificationRequest['targetTenantId'];
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly operationType?: string;
  readonly port?: IdempotencyPersistencePort;
}) {
  const port = params.port ?? new UnavailableDurableIdempotencyAdapter();
  const decision = await evaluateIdempotencyDecision(port, {
    tenantId: params.tenantId,
    operationType: params.operationType ?? 'warehouse.picking.verify',
    idempotencyKey: params.idempotencyKey,
    requestHashSha256: params.requestHashSha256,
  });
  return deepFreeze({
    allowed: decision.allowExecution,
    code:
      decision.code === WarehouseReliabilityErrorCode.PersistenceUnavailable
        ? PickingErrorCode.PersistenceUnavailable
        : decision.allowExecution
          ? null
          : PickingErrorCode.IdempotencyBlocked,
    reason: decision.reason,
    reconciliationRequired: decision.reconciliationRequired,
    durableIdempotency: port.durable,
    kind: decision.kind,
  });
}

// ---------------------------------------------------------------------------
// 5. Pick Verification Engine (Scan / Manual Fallback / SoD / Idempotency)
// ---------------------------------------------------------------------------

function denyVerification(
  req: Partial<PickVerificationRequest>,
  code: PickingErrorCode,
  reason: string,
  extras?: {
    readonly verifiedQtyScaled?: string | null;
    readonly shortageQtyScaled?: string;
    readonly isPartialPick?: boolean;
    readonly requiresShortPickReview?: boolean;
    readonly durableIdempotency?: boolean;
    readonly reconciliationRequired?: boolean;
  },
): PickVerificationDecision {
  return deepFreeze({
    allowed: false,
    code,
    reason,
    pickId: (req.pickId ?? 'unknown') as PickVerificationRequest['pickId'],
    pickLineId: req.pickLineId ?? 'unknown',
    verifiedQtyScaled: extras?.verifiedQtyScaled ?? null,
    shortageQtyScaled: extras?.shortageQtyScaled ?? '0',
    isPartialPick: extras?.isPartialPick ?? false,
    requiresShortPickReview: extras?.requiresShortPickReview ?? false,
    nextWorkflowStatus: null,
    nextWorkflowVersion: null,
    durableIdempotency: extras?.durableIdempotency ?? false,
    reconciliationRequired: extras?.reconciliationRequired ?? false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    consumesReservations: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

/**
 * Evaluates physical pick verification against expected product, batch, location,
 * and exact quantity. Supports barcode scanner verification and bounded manual
 * fallback, enforces tenant/warehouse allowlist, `NO_AI`, RBAC, SoD, P7.06
 * workflow transitions (failing closed on `P6-OD-06` short-pick policy gate),
 * and durable cross-process idempotency.
 */
export async function evaluatePickVerification(
  request: PickVerificationRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<PickVerificationDecision> {
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return denyVerification(request, PickingErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    return denyVerification(request, PickingErrorCode.ForgedClientClaim, forged);
  }

  // 1. Validate core identifiers & timestamps
  if (
    !isValidStrictId(request.pickId) ||
    !isValidStrictId(request.pickLineId) ||
    !isValidStrictId(request.reservationId) ||
    !isValidStrictId(request.salesOrderId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.expectedLocationId) ||
    !isValidStrictId(request.actualLocationId) ||
    !isValidStrictId(request.expectedProductId) ||
    !isValidStrictId(request.actualProductId) ||
    !isValidStrictId(request.expectedBaseUnitId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc) ||
    (request.expectedBatchId !== null && !isValidStrictId(request.expectedBatchId)) ||
    (request.actualBatchId !== null && !isValidStrictId(request.actualBatchId))
  ) {
    return denyVerification(request, PickingErrorCode.MalformedInput, 'Invalid pick verification identifiers or timestamp.');
  }

  // 2. Auth, tenant, NO_AI, RBAC, warehouse allowlist
  const auth = checkAuthAndWarehouseScope({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    mode: 'verify_mutate',
  });
  if (!auth.ok) {
    return denyVerification(request, auth.code, auth.reason);
  }

  // 3. Scan vs manual fallback governance
  if (request.scanInputMethod === 'barcode_scanner') {
    if (
      typeof request.scannedBarcode !== 'string' ||
      !PRINTABLE_BARCODE_PATTERN.test(request.scannedBarcode)
    ) {
      return denyVerification(
        request,
        PickingErrorCode.MalformedInput,
        'barcode_scanner verification requires a valid printable ASCII scannedBarcode (1-128 chars).',
      );
    }
  } else if (request.scanInputMethod === 'manual_entry') {
    if (!isValidBoundedText(request.manualFallbackReason)) {
      return denyVerification(
        request,
        PickingErrorCode.MalformedInput,
        'manual_entry fallback requires a bounded non-empty manualFallbackReason.',
      );
    }
  } else {
    return denyVerification(request, PickingErrorCode.MalformedInput, 'Unsupported scanInputMethod.');
  }

  // 4. Strict physical identity verification (fail closed on mismatches)
  if (request.actualProductId !== request.expectedProductId) {
    return denyVerification(
      request,
      PickingErrorCode.WrongProduct,
      `Scanned product "${request.actualProductId}" does not match expected "${request.expectedProductId}".`,
    );
  }
  if (request.actualBatchId !== request.expectedBatchId) {
    return denyVerification(
      request,
      PickingErrorCode.WrongBatch,
      `Scanned batch "${String(request.actualBatchId)}" does not match expected "${String(request.expectedBatchId)}".`,
    );
  }
  if (request.actualLocationId !== request.expectedLocationId) {
    return denyVerification(
      request,
      PickingErrorCode.WrongLocation,
      `Actual location "${request.actualLocationId}" does not match expected "${request.expectedLocationId}".`,
    );
  }

  // 5. Exact quantity resolution & packaging conversion
  const expectedQty = parseNonNegBigInt(request.expectedQtyScaled);
  if (expectedQty === null || expectedQty <= 0n) {
    return denyVerification(
      request,
      PickingErrorCode.MalformedInput,
      'expectedQtyScaled must be a strictly positive integer string.',
    );
  }

  let pickedQty: bigint | null = null;
  if (request.packageCount !== null || request.baseQtyPerPackage !== null) {
    if (request.packageCount === null || request.baseQtyPerPackage === null) {
      return denyVerification(
        request,
        PickingErrorCode.ConversionInvalid,
        'Both packageCount and baseQtyPerPackage are required when verifying packaged picks.',
      );
    }
    const conv = convertPackagesToScaledBaseExact(request.packageCount, request.baseQtyPerPackage);
    if (!conv.valid || conv.value === null) {
      return denyVerification(
        request,
        PickingErrorCode.ConversionInvalid,
        conv.findings[0]?.message ?? 'Exact packaging conversion failed.',
      );
    }
    pickedQty = BigInt(conv.value.baseQtyScaled);
    if (request.pickedQtyScaled !== null) {
      const explicitPicked = parseNonNegBigInt(request.pickedQtyScaled);
      if (explicitPicked === null || explicitPicked !== pickedQty) {
        return denyVerification(
          request,
          PickingErrorCode.ConversionInvalid,
          `Declared pickedQtyScaled (${String(request.pickedQtyScaled)}) disagrees with exact converted quantity (${pickedQty}).`,
        );
      }
    }
  } else {
    pickedQty = parseNonNegBigInt(request.pickedQtyScaled);
    if (pickedQty === null) {
      return denyVerification(
        request,
        PickingErrorCode.MalformedInput,
        'pickedQtyScaled must be a non-negative integer string when no packaging conversion is provided.',
      );
    }
  }

  if (pickedQty > expectedQty) {
    return denyVerification(
      request,
      PickingErrorCode.MalformedInput,
      `Over-pick rejected: picked (${pickedQty}) exceeds expected (${expectedQty}).`,
    );
  }

  const shortageQty = expectedQty - pickedQty;
  const isPartialPick = shortageQty > 0n;
  if (isPartialPick && !isValidBoundedText(request.shortageReason)) {
    return denyVerification(
      request,
      PickingErrorCode.MalformedInput,
      'Partial pick requires a bounded non-empty shortageReason.',
      {
        verifiedQtyScaled: pickedQty.toString(),
        shortageQtyScaled: shortageQty.toString(),
        isPartialPick: true,
        requiresShortPickReview: true,
      },
    );
  }

  // 6. Separation of Duties check
  if (request.requireSod) {
    if (request.initiatorActorId === request.principal.actorId) {
      return denyVerification(
        request,
        PickingErrorCode.SodViolation,
        'SoD violation: pick verifier cannot equal initiatorActorId.',
      );
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return denyVerification(
        request,
        PickingErrorCode.MissingApprovalEvidence,
        'SoD-governed pick verification requires a valid approvalRefId.',
      );
    }
  }

  // 7. Fingerprint & P7.06 legal picking state transition
  const targetStatus = isPartialPick
    ? PickWorkflowStatus.ShortPickReview
    : PickWorkflowStatus.PickedVerified;
  const evidenceKeys = isPartialPick
    ? ['short_pick_reason_ref']
    : ['scan_verification_ref', 'batch_check_ref'];

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.picking.verify', {
    pickId: request.pickId,
    pickLineId: request.pickLineId,
    actualLocationId: request.actualLocationId,
    actualProductId: request.actualProductId,
    actualBatchId: request.actualBatchId,
    pickedQtyScaled: pickedQty.toString(),
    scanInputMethod: request.scanInputMethod,
    expectedWorkflowVersion: request.expectedWorkflowVersion,
  });
  if (!fp.ok) {
    return denyVerification(request, PickingErrorCode.HostileInput, fp.reason);
  }

  const transition = evaluateWarehouseWorkflowTransition({
    domain: 'picking',
    tenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    currentState: request.currentWorkflowStatus,
    targetState: targetStatus,
    currentVersion: request.currentWorkflowVersion,
    command: {
      contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
      operationId: request.operationId,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: fp.digestSha256,
      expectedVersion: request.expectedWorkflowVersion,
      occurredAtUtc: request.occurredAtUtc,
      evidence: {
        evidenceKeys,
        reason: isPartialPick
          ? request.shortageReason
          : request.scanInputMethod === 'manual_entry'
            ? request.manualFallbackReason
            : 'Pick barcode scan and batch verification completed (zero stock/reservation mutation).',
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
        ? PickingErrorCode.TerminalStateLocked
        : transition.code === 'WH_WF_AI_MUTATION_FORBIDDEN'
          ? PickingErrorCode.AiMutationForbidden
          : transition.code === 'WH_WF_POLICY_GATE_BLOCKED'
            ? PickingErrorCode.ShortPickPolicyBlocked
            : transition.code === 'WH_WF_SOD_VIOLATION'
              ? PickingErrorCode.SodViolation
              : transition.code === 'WH_WF_MISSING_APPROVAL_EVIDENCE'
                ? PickingErrorCode.MissingApprovalEvidence
                : PickingErrorCode.IllegalTransition;
    return denyVerification(request, mappedCode, transition.reason, {
      verifiedQtyScaled: pickedQty.toString(),
      shortageQtyScaled: shortageQty.toString(),
      isPartialPick,
      requiresShortPickReview: isPartialPick,
    });
  }

  // 8. Durable idempotency gate (default and non-durable adapters fail closed!)
  const idem = await checkPickingIdempotency({
    tenantId: request.targetTenantId,
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return denyVerification(
      request,
      idem.code ?? PickingErrorCode.IdempotencyBlocked,
      idem.reason,
      {
        verifiedQtyScaled: pickedQty.toString(),
        shortageQtyScaled: shortageQty.toString(),
        isPartialPick,
        requiresShortPickReview: isPartialPick,
        durableIdempotency: idem.durableIdempotency,
        reconciliationRequired: idem.reconciliationRequired,
      },
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return denyVerification(
      request,
      PickingErrorCode.PersistenceUnavailable,
      'Pick verification requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
      {
        verifiedQtyScaled: pickedQty.toString(),
        shortageQtyScaled: shortageQty.toString(),
        isPartialPick,
        requiresShortPickReview: isPartialPick,
      },
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Pick verification approved as workflow governance decision (zero stock ledger or reservation mutation).',
    pickId: request.pickId,
    pickLineId: request.pickLineId,
    verifiedQtyScaled: pickedQty.toString(),
    shortageQtyScaled: shortageQty.toString(),
    isPartialPick,
    requiresShortPickReview: isPartialPick,
    nextWorkflowStatus: targetStatus,
    nextWorkflowVersion: transition.nextVersion,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    consumesReservations: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

export function inspectPickingReadiness(): PickingReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_PICKING_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_PICKING_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_PICKING_POLICY_DECISIONS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
