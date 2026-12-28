/**
 * P7.13 — Deterministic Batch, Expiry, Quarantine, Damage, Recall Traceability
 * & Disposition Governance Engine.
 *
 * Pure server-side workflow governance module reusing canonical P3.3, P3.4,
 * P3.5, P6, and P7.03–P7.12 foundations:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger and movement authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE demand/fulfilment authority.
 * - Zero stock posting, zero quarantine-posting, zero write-offs, zero reservation mutations.
 * - `WAREHOUSE_POSTING_DISABLED` and unresolved owner policies fail closed.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - Hostile input scanning, forged override rejection, and deeply frozen outputs.
 */

import {
  BATCH_PERMISSIONS,
  BatchLifecycleStatus,
  ExpiryClassification,
  compareIsoDateOnly,
  diffIsoDateDays,
  validateIsoDateOnly,
} from '../../src/shared/batchInventory.ts';
import { INVENTORY_PERMISSIONS } from '../../src/shared/inventory.ts';
import { ActorKind, evaluateGovernanceGuard, type PermissionCode } from '../../src/shared/security.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationType,
} from '../../src/shared/warehouseLocationContracts.ts';
import {
  MAX_QUALITY_REASON_LENGTH,
  MAX_TRACEABILITY_RECORDS,
  QualityGovErrorCode,
  UNRESOLVED_QUALITY_POLICY_DECISIONS,
  WAREHOUSE_QUALITY_CONTRACT_VERSION,
  WAREHOUSE_QUALITY_NON_CLAIMS,
  type BatchBucketProjectionRef,
  type BatchConditionKind,
  type BatchRecallTraceabilityRequest,
  type BatchRecallTraceabilityResult,
  type DispositionRecommendationDecision,
  type DispositionRecommendationRequest,
  type ExpiryClassificationRequest,
  type ExpiryClassificationResult,
  type InspectionEvidenceRecord,
  type QualityGovReadinessSnapshot,
  type QuarantinePlacementDecision,
  type QuarantinePlacementRequest,
  type QuarantineReleaseDecision,
  type QuarantineReleaseRequest,
} from '../../src/shared/warehouseQualityContracts.ts';
import {
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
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

const ALWAYS_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'postsquarantinemovement',
  'executeswriteoff',
  'allowsaistockdisposition',
  'consumereservation',
  'mutatereservation',
  'releasesquarantinewithoutpolicy',
]);

const FORBIDDEN_NESTED_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'actorid',
  'actorkind',
  'principal',
  'roleids',
  'permissions',
  'warehouseaccessgrant',
]);

const PRINCIPAL_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'actorid',
  'actorkind',
  'roleids',
  'permissions',
]);

const BUCKET_KEYS: readonly (keyof BatchBucketProjectionRef)[] = Object.freeze([
  'totalOnHandQtyScaled',
  'availableQtyScaled',
  'reservedQtyScaled',
  'inTransitQtyScaled',
  'quarantinedQtyScaled',
  'damagedQtyScaled',
  'overlapFlagDetected',
]);

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Clock / Locale / Float)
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

function isValidBoundedText(raw: unknown, maxLen = MAX_QUALITY_REASON_LENGTH): raw is string {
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

function sortedUnique<T extends string>(items: Iterable<T>): T[] {
  return [...new Set(items)].sort(compareAscii);
}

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
    if (depth > 0 && FORBIDDEN_NESTED_KEYS.has(lower)) {
      const isAllowedTenantId =
        key === 'tenantId' &&
        (path === '$.tenantContext' ||
          path === '$.principal' ||
          path === '$.warehouseAccessGrant' ||
          path.endsWith('.identity'));
      const isAllowedPrincipalField =
        path === '$.principal' && PRINCIPAL_ALLOWED_KEYS.has(lower);
      if (!isAllowedTenantId && !isAllowedPrincipalField) {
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

function checkAuthAndWarehouses(params: {
  readonly tenantContext: QuarantinePlacementRequest['tenantContext'];
  readonly principal: QuarantinePlacementRequest['principal'];
  readonly targetTenantId: QuarantinePlacementRequest['targetTenantId'];
  readonly warehouseAccessGrant: QuarantinePlacementRequest['warehouseAccessGrant'];
  readonly warehouseIds: readonly string[];
  readonly mode: 'read' | 'mutate';
  readonly requiredPermission?: PermissionCode;
}): { readonly ok: true } | { readonly ok: false; readonly code: QualityGovErrorCode; readonly reason: string } {
  const tc = params.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return {
      ok: false,
      code: QualityGovErrorCode.UnverifiedTenantContext,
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
      code: QualityGovErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant quality/quarantine operation denied.',
    };
  }
  if (params.mode === 'mutate') {
    if (params.principal.actorKind === ActorKind.AiAgent) {
      return {
        ok: false,
        code: QualityGovErrorCode.AiMutationForbidden,
        reason: 'AI actors are permanently prohibited from authorizing quarantine, release, or stock disposition (NO_AI).',
      };
    }
    const gov = evaluateGovernanceGuard({
      principal: params.principal,
      targetTenantId: tc.tenantId,
      requiredPermission: params.requiredPermission ?? BATCH_PERMISSIONS.QUARANTINE,
      isStateMutating: true,
    });
    if (!gov.allowed) {
      return { ok: false, code: QualityGovErrorCode.PermissionDenied, reason: gov.reason };
    }
  } else {
    const allowed = ([BATCH_PERMISSIONS.READ, INVENTORY_PERMISSIONS.READ] as const).some(
      (perm) =>
        evaluateGovernanceGuard({
          principal: params.principal,
          targetTenantId: tc.tenantId,
          requiredPermission: perm,
          isStateMutating: false,
        }).allowed,
    );
    if (!allowed) {
      return {
        ok: false,
        code: QualityGovErrorCode.PermissionDenied,
        reason: 'Actor lacks required read permission for batch recall traceability.',
      };
    }
  }

  const grant = params.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return {
      ok: false,
      code: QualityGovErrorCode.WarehouseAccessUnavailable,
      reason: 'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    };
  }
  if (grant.tenantId !== tc.tenantId) {
    return { ok: false, code: QualityGovErrorCode.CrossTenantDenied, reason: 'WarehouseAccessGrant tenant mismatch.' };
  }
  const allowedWh = new Set<string>(grant.allowedWarehouseIds);
  for (const wh of params.warehouseIds) {
    if (!isValidStrictId(wh)) {
      return { ok: false, code: QualityGovErrorCode.MalformedInput, reason: `Invalid warehouseId "${String(wh)}".` };
    }
    if (!allowedWh.has(wh)) {
      return { ok: false, code: QualityGovErrorCode.WarehouseAccessDenied, reason: `Actor is not authorized for warehouse "${wh}".` };
    }
  }
  return { ok: true };
}

function validateInspectionEvidence(
  insp: InspectionEvidenceRecord | null | undefined,
  batchId: string,
  productId: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (
    !insp ||
    !isValidStrictId(insp.inspectionId) ||
    !isValidStrictId(insp.inspectedByActorId) ||
    !isValidIsoUtc(insp.inspectedAtUtc) ||
    !isValidBoundedText(insp.findingsSummary) ||
    !isValidStrictId(insp.evidenceRefId)
  ) {
    return { ok: false, reason: 'Valid InspectionEvidenceRecord with actor, timestamp, findings, and evidenceRefId is required.' };
  }
  if (insp.batchId !== batchId || insp.productId !== productId) {
    return { ok: false, reason: 'Inspection evidence batchId/productId does not match target batch.' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 1. Anti-Double-Counting Bucket Projection Validator
// ---------------------------------------------------------------------------

export interface BucketProjectionValidationResult {
  readonly valid: boolean;
  readonly code: QualityGovErrorCode | null;
  readonly reason: string | null;
  readonly parsed: {
    readonly totalOnHand: bigint;
    readonly available: bigint;
    readonly reserved: bigint;
    readonly inTransit: bigint;
    readonly quarantined: bigint;
    readonly damaged: bigint;
  } | null;
}

/**
 * Prevents duplicate quantity representation across on-hand, reserved,
 * in-transit, quarantined, and damaged projections:
 * `available + reserved + quarantined + damaged === totalOnHand`.
 * `inTransit` is tracked separately and NEVER merged into on-hand buckets.
 */
export function validateBatchBucketProjectionNoDoubleCount(
  raw: unknown,
): BucketProjectionValidationResult {
  const scan = scanUntrustedInput(raw);
  if (!scan.ok) {
    return deepFreeze({ valid: false, code: QualityGovErrorCode.HostileInput, reason: scan.reason ?? 'Hostile input.', parsed: null });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return deepFreeze({ valid: false, code: QualityGovErrorCode.MalformedInput, reason: 'bucketProjection must be a plain object.', parsed: null });
  }
  const rec = raw as Record<string, unknown>;
  for (const key of Reflect.ownKeys(rec)) {
    if (typeof key !== 'string' || !(BUCKET_KEYS as readonly string[]).includes(key)) {
      return deepFreeze({ valid: false, code: QualityGovErrorCode.MalformedInput, reason: `Unexpected key "${String(key)}" in bucketProjection.`, parsed: null });
    }
  }
  if (typeof rec.overlapFlagDetected !== 'boolean') {
    return deepFreeze({ valid: false, code: QualityGovErrorCode.MalformedInput, reason: 'overlapFlagDetected must be a boolean.', parsed: null });
  }
  if (rec.overlapFlagDetected) {
    return deepFreeze({
      valid: false,
      code: QualityGovErrorCode.BucketDoubleCount,
      reason: 'Overlap detected across on-hand, reserved, in-transit, quarantined, or damaged projections.',
      parsed: null,
    });
  }
  const totalOnHand = parseNonNegBigInt(rec.totalOnHandQtyScaled);
  const available = parseNonNegBigInt(rec.availableQtyScaled);
  const reserved = parseNonNegBigInt(rec.reservedQtyScaled);
  const inTransit = parseNonNegBigInt(rec.inTransitQtyScaled);
  const quarantined = parseNonNegBigInt(rec.quarantinedQtyScaled);
  const damaged = parseNonNegBigInt(rec.damagedQtyScaled);

  if (
    totalOnHand === null ||
    available === null ||
    reserved === null ||
    inTransit === null ||
    quarantined === null ||
    damaged === null
  ) {
    return deepFreeze({
      valid: false,
      code: QualityGovErrorCode.MalformedInput,
      reason: 'All bucketProjection quantity fields must be non-negative integer strings (QUANTITY_SCALE = 1000).',
      parsed: null,
    });
  }

  const bucketSum = available + reserved + quarantined + damaged;
  if (bucketSum !== totalOnHand) {
    return deepFreeze({
      valid: false,
      code: QualityGovErrorCode.BucketDoubleCount,
      reason: `Bucket conservation violation: available(${available}) + reserved(${reserved}) + quarantined(${quarantined}) + damaged(${damaged}) = ${bucketSum} !== totalOnHand(${totalOnHand}).`,
      parsed: null,
    });
  }

  return deepFreeze({
    valid: true,
    code: null,
    reason: null,
    parsed: { totalOnHand, available, reserved, inTransit, quarantined, damaged },
  });
}

// ---------------------------------------------------------------------------
// 2. Timezone-Safe Deterministic Expiry Classification
// ---------------------------------------------------------------------------

/**
 * Classifies batch expiry deterministically using explicit strict Gregorian
 * `YYYY-MM-DD` date-only semantics (zero `Date.now`, zero local timezone).
 * - Unknown/null expiry is explicitly `'unknown_expiry'` (never assumed safe).
 * - Invalid calendar date is `'invalid_date'`.
 * - Near-expiry thresholds are NEVER invented; non-null unapproved thresholds
 *   fail closed with `WH_QUAL_POLICY_GATE_BLOCKED`.
 */
export function classifyBatchExpiryDeterministic(
  request: ExpiryClassificationRequest,
): ExpiryClassificationResult {
  const scan = scanUntrustedInput(request);
  if (!scan.ok) {
    return deepFreeze({
      ok: false,
      code: QualityGovErrorCode.HostileInput,
      reason: scan.reason ?? 'Hostile input rejected.',
      status: 'invalid_date',
      remainingDays: null,
      nearExpiryPolicyUnresolved: true,
      assumedSafe: false,
      isPickableByExpiry: false,
    });
  }
  const refCheck = validateIsoDateOnly(request.referenceBusinessDateIso, 'referenceBusinessDateIso');
  if (!refCheck.valid) {
    return deepFreeze({
      ok: false,
      code: QualityGovErrorCode.InvalidExpiryDate,
      reason: refCheck.message,
      status: 'invalid_date',
      remainingDays: null,
      nearExpiryPolicyUnresolved: request.nearExpiryThresholdDaysPolicy === null || !request.policyApprovedByOwner,
      assumedSafe: false,
      isPickableByExpiry: false,
    });
  }

  if (request.nearExpiryThresholdDaysPolicy !== null) {
    if (!isNonNegSafeInt(request.nearExpiryThresholdDaysPolicy)) {
      return deepFreeze({
        ok: false,
        code: QualityGovErrorCode.MalformedInput,
        reason: 'nearExpiryThresholdDaysPolicy must be null or a non-negative safe integer.',
        status: 'invalid_date',
        remainingDays: null,
        nearExpiryPolicyUnresolved: true,
        assumedSafe: false,
        isPickableByExpiry: false,
      });
    }
    if (!request.policyApprovedByOwner) {
      return deepFreeze({
        ok: false,
        code: QualityGovErrorCode.PolicyGateBlocked,
        reason: 'Near-expiry threshold is not owner-approved (unresolved near_expiry_threshold_days_policy).',
        status: 'invalid_date',
        remainingDays: null,
        nearExpiryPolicyUnresolved: true,
        assumedSafe: false,
        isPickableByExpiry: false,
      });
    }
  }

  if (request.expiryDate === null) {
    return deepFreeze({
      ok: true,
      code: null,
      reason: 'Expiry date is missing/unknown; never assumed safe or non-expiring.',
      status: 'unknown_expiry',
      remainingDays: null,
      nearExpiryPolicyUnresolved: request.nearExpiryThresholdDaysPolicy === null,
      assumedSafe: false,
      isPickableByExpiry: false,
    });
  }

  const expCheck = validateIsoDateOnly(request.expiryDate, 'expiryDate');
  if (!expCheck.valid) {
    return deepFreeze({
      ok: false,
      code: QualityGovErrorCode.InvalidExpiryDate,
      reason: expCheck.message,
      status: 'invalid_date',
      remainingDays: null,
      nearExpiryPolicyUnresolved: request.nearExpiryThresholdDaysPolicy === null,
      assumedSafe: false,
      isPickableByExpiry: false,
    });
  }

  const remainingDays = diffIsoDateDays(request.referenceBusinessDateIso, request.expiryDate);
  if (compareIsoDateOnly(request.expiryDate, request.referenceBusinessDateIso) <= 0) {
    return deepFreeze({
      ok: true,
      code: null,
      reason: `Batch expired on ${request.expiryDate} relative to ${request.referenceBusinessDateIso}.`,
      status: ExpiryClassification.Expired,
      remainingDays,
      nearExpiryPolicyUnresolved: request.nearExpiryThresholdDaysPolicy === null,
      assumedSafe: false,
      isPickableByExpiry: false,
    });
  }

  if (
    request.nearExpiryThresholdDaysPolicy !== null &&
    request.policyApprovedByOwner &&
    remainingDays <= request.nearExpiryThresholdDaysPolicy
  ) {
    return deepFreeze({
      ok: true,
      code: null,
      reason: `Batch has ${remainingDays} day(s) remaining (<= approved ${request.nearExpiryThresholdDaysPolicy}-day threshold).`,
      status: ExpiryClassification.NearExpiry,
      remainingDays,
      nearExpiryPolicyUnresolved: false,
      assumedSafe: false,
      isPickableByExpiry: false,
    });
  }

  return deepFreeze({
    ok: true,
    code: null,
    reason:
      request.nearExpiryThresholdDaysPolicy === null
        ? `Batch expires in ${remainingDays} day(s); near-expiry threshold policy remains unresolved.`
        : `Batch expires in ${remainingDays} day(s) (> approved ${request.nearExpiryThresholdDaysPolicy}-day threshold).`,
    status: ExpiryClassification.Fresh,
    remainingDays,
    nearExpiryPolicyUnresolved: request.nearExpiryThresholdDaysPolicy === null,
    assumedSafe: false,
    isPickableByExpiry: true,
  });
}

// ---------------------------------------------------------------------------
// 3. FEFO Eligibility Compatibility Guard
// ---------------------------------------------------------------------------

export function evaluateFefoBatchEligibility(params: {
  readonly batchLifecycleStatus: BatchLifecycleStatus;
  readonly condition: BatchConditionKind;
  readonly referenceBusinessDateIso: string;
  readonly expiryDate: string | null;
  readonly nearExpiryThresholdDaysPolicy?: number | null;
  readonly policyApprovedByOwner?: boolean;
}): { readonly pickable: boolean; readonly reasons: readonly string[] } {
  const reasons: string[] = [];
  if (params.batchLifecycleStatus !== BatchLifecycleStatus.Active) {
    reasons.push(`BATCH_LIFECYCLE_INELIGIBLE:${params.batchLifecycleStatus}`);
  }
  if (params.condition !== 'saleable_active') {
    reasons.push(`BATCH_CONDITION_INELIGIBLE:${params.condition}`);
  }
  const exp = classifyBatchExpiryDeterministic({
    referenceBusinessDateIso: params.referenceBusinessDateIso,
    expiryDate: params.expiryDate,
    nearExpiryThresholdDaysPolicy: params.nearExpiryThresholdDaysPolicy ?? null,
    policyApprovedByOwner: params.policyApprovedByOwner ?? false,
  });
  if (!exp.isPickableByExpiry) {
    reasons.push(`EXPIRY_INELIGIBLE:${exp.status}`);
  }
  return deepFreeze({ pickable: reasons.length === 0, reasons });
}

// ---------------------------------------------------------------------------
// 4. Durable Idempotency Gate
// ---------------------------------------------------------------------------

export async function checkQualityIdempotency(params: {
  readonly tenantId: string;
  readonly operationType: string;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly port?: IdempotencyPersistencePort;
}) {
  const port = params.port ?? new UnavailableDurableIdempotencyAdapter();
  const decision = await evaluateIdempotencyDecision(port, {
    tenantId: params.tenantId,
    operationType: params.operationType,
    idempotencyKey: params.idempotencyKey,
    requestHashSha256: params.requestHashSha256,
  });
  return deepFreeze({
    allowed: decision.allowExecution,
    code:
      decision.code === WarehouseReliabilityErrorCode.PersistenceUnavailable
        ? QualityGovErrorCode.PersistenceUnavailable
        : decision.allowExecution
          ? null
          : QualityGovErrorCode.IdempotencyBlocked,
    reason: decision.reason,
    reconciliationRequired: decision.reconciliationRequired,
    durableIdempotency: port.durable,
    kind: decision.kind,
  });
}

// ---------------------------------------------------------------------------
// 5. Quarantine Placement & Release Governance
// ---------------------------------------------------------------------------

export async function evaluateQuarantinePlacement(
  request: QuarantinePlacementRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<QuarantinePlacementDecision> {
  const deny = (
    code: QualityGovErrorCode,
    reason: string,
    durableIdempotency = false,
    reconciliationRequired = false,
  ): QuarantinePlacementDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      quarantineCaseId: (request?.quarantineCaseId ?? 'unknown') as QuarantinePlacementRequest['quarantineCaseId'],
      quarantineLocationId: request?.quarantineLocation?.identity?.locationId ?? null,
      affectedQtyScaled: request?.affectedQtyScaled ?? '0',
      fefoEligibleAfterQuarantine: false,
      durableIdempotency,
      reconciliationRequired,
      postsQuarantineMovement: false,
      modifiesStockLedger: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(QualityGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(QualityGovErrorCode.ForgedClientClaim, forged);

  if (
    !isValidStrictId(request.quarantineCaseId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.batchId) ||
    !isValidStrictId(request.productId) ||
    !isValidStrictId(request.baseUnitId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc) ||
    !isValidBoundedText(request.reason)
  ) {
    return deny(QualityGovErrorCode.MalformedInput, 'Invalid quarantine placement identifiers, timestamp, or reason.');
  }

  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseIds: [request.warehouseId],
    mode: 'mutate',
    requiredPermission: BATCH_PERMISSIONS.QUARANTINE,
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  const loc = request.quarantineLocation;
  if (
    !loc ||
    loc.identity.tenantId !== request.targetTenantId ||
    loc.identity.warehouseId !== request.warehouseId ||
    loc.lifecycle.status !== WarehouseLocationStatus.Active ||
    loc.identity.type !== WarehouseLocationType.Quarantine
  ) {
    return deny(
      QualityGovErrorCode.LocationIneligible,
      'Quarantine placement requires an Active WarehouseLocationType.Quarantine location in the authorized tenant/warehouse.',
    );
  }

  const insp = validateInspectionEvidence(request.inspection, request.batchId, request.productId);
  if (!insp.ok) return deny(QualityGovErrorCode.MissingInspectionEvidence, insp.reason);

  const bucket = validateBatchBucketProjectionNoDoubleCount(request.bucketProjection);
  if (!bucket.valid || !bucket.parsed) {
    return deny(bucket.code ?? QualityGovErrorCode.BucketDoubleCount, bucket.reason ?? 'Bucket projection invalid.');
  }
  const affected = parseNonNegBigInt(request.affectedQtyScaled);
  if (affected === null || affected <= 0n || affected > bucket.parsed.totalOnHand) {
    return deny(
      QualityGovErrorCode.QuantityConservationViolation,
      'affectedQtyScaled must be positive and cannot exceed totalOnHandQtyScaled.',
    );
  }

  if (request.requireSod) {
    if (request.initiatorActorId === request.principal.actorId) {
      return deny(QualityGovErrorCode.SodViolation, 'SoD violation: quarantine authorizer cannot equal initiatorActorId.');
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return deny(QualityGovErrorCode.MissingApprovalEvidence, 'SoD-governed quarantine placement requires approvalRefId.');
    }
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.quality.quarantine_place', {
    quarantineCaseId: request.quarantineCaseId,
    batchId: request.batchId,
    locationId: loc.identity.locationId,
    affectedQtyScaled: request.affectedQtyScaled,
  });
  if (!fp.ok) return deny(QualityGovErrorCode.HostileInput, fp.reason);

  const idem = await checkQualityIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.quality.quarantine_place',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return deny(idem.code ?? QualityGovErrorCode.IdempotencyBlocked, idem.reason, idem.durableIdempotency, idem.reconciliationRequired);
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(QualityGovErrorCode.PersistenceUnavailable, 'Quarantine placement requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).');
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Quarantine placement workflow approved (metadata/inspection only; zero stock ledger posting or reservation mutation).',
    quarantineCaseId: request.quarantineCaseId,
    quarantineLocationId: loc.identity.locationId,
    affectedQtyScaled: request.affectedQtyScaled,
    fefoEligibleAfterQuarantine: false,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    postsQuarantineMovement: false,
    modifiesStockLedger: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

export async function evaluateQuarantineRelease(
  request: QuarantineReleaseRequest,
  _idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<QuarantineReleaseDecision> {
  const deny = (code: QualityGovErrorCode, reason: string): QuarantineReleaseDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      quarantineCaseId: (request?.quarantineCaseId ?? 'unknown') as QuarantineReleaseRequest['quarantineCaseId'],
      destinationLocationId: request?.destinationLocation?.identity?.locationId ?? null,
      durableIdempotency: false,
      reconciliationRequired: false,
      releasesQuarantineWithoutPolicy: false,
      modifiesStockLedger: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(QualityGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(QualityGovErrorCode.ForgedClientClaim, forged);

  if (
    !isValidStrictId(request.quarantineCaseId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.batchId) ||
    !isValidStrictId(request.productId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc) ||
    !isValidBoundedText(request.reason)
  ) {
    return deny(QualityGovErrorCode.MalformedInput, 'Invalid quarantine release identifiers, timestamp, or reason.');
  }

  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseIds: [request.warehouseId],
    mode: 'mutate',
    requiredPermission: BATCH_PERMISSIONS.RELEASE_QUARANTINE,
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  if (request.initiatorActorId === request.principal.actorId) {
    return deny(QualityGovErrorCode.SodViolation, 'SoD violation: quarantine releaser cannot equal initiatorActorId.');
  }
  if (!isValidStrictId(request.approvalRefId)) {
    return deny(QualityGovErrorCode.MissingApprovalEvidence, 'Quarantine release requires an approvalRefId.');
  }

  const insp = validateInspectionEvidence(request.inspection, request.batchId, request.productId);
  if (!insp.ok) return deny(QualityGovErrorCode.MissingInspectionEvidence, insp.reason);

  const loc = request.destinationLocation;
  if (
    !loc ||
    loc.identity.tenantId !== request.targetTenantId ||
    loc.identity.warehouseId !== request.warehouseId ||
    loc.lifecycle.status !== WarehouseLocationStatus.Active ||
    (loc.identity.type !== WarehouseLocationType.Storage && loc.identity.type !== WarehouseLocationType.Picking)
  ) {
    return deny(QualityGovErrorCode.LocationIneligible, 'Quarantine release destination must be an Active Storage/Picking location.');
  }

  const bucket = validateBatchBucketProjectionNoDoubleCount(request.bucketProjection);
  if (!bucket.valid || !bucket.parsed) {
    return deny(bucket.code ?? QualityGovErrorCode.BucketDoubleCount, bucket.reason ?? 'Bucket projection invalid.');
  }
  const relQty = parseNonNegBigInt(request.releaseQtyScaled);
  if (relQty === null || relQty <= 0n || relQty > bucket.parsed.quarantined) {
    return deny(QualityGovErrorCode.QuantityConservationViolation, 'releaseQtyScaled must be positive and cannot exceed quarantinedQtyScaled.');
  }

  // Always fails closed until unresolved P6-OD-07 owner policy & posting gate are ratified
  return deny(
    QualityGovErrorCode.PolicyGateBlocked,
    'Quarantine release is blocked pending unresolved P6-OD-07_return_and_quarantine_release and WAREHOUSE_POSTING_DISABLED.',
  );
}

// ---------------------------------------------------------------------------
// 6. Disposition Recommendation Governance (NO_AI, Zero Auto-Write-Off)
// ---------------------------------------------------------------------------

export async function evaluateDispositionRecommendation(
  request: DispositionRecommendationRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<DispositionRecommendationDecision> {
  const deny = (
    code: QualityGovErrorCode,
    reason: string,
    durableIdempotency = false,
    reconciliationRequired = false,
  ): DispositionRecommendationDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      recommendationId: (request?.recommendationId ?? 'unknown') as DispositionRecommendationRequest['recommendationId'],
      recommendedAction: request?.recommendedAction ?? 'hold_quarantine',
      quantityScaled: request?.quantityScaled ?? '0',
      durableIdempotency,
      reconciliationRequired,
      executesWriteOff: false,
      modifiesStockLedger: false,
      mutatesReservations: false,
      allowsAiStockDisposition: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(QualityGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(QualityGovErrorCode.ForgedClientClaim, forged);

  if (
    !isValidStrictId(request.recommendationId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.batchId) ||
    !isValidStrictId(request.productId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc) ||
    !isValidBoundedText(request.reason)
  ) {
    return deny(QualityGovErrorCode.MalformedInput, 'Invalid disposition identifiers, timestamp, or reason.');
  }

  const requiredPermission =
    request.recommendedAction === 'release_to_saleable'
      ? BATCH_PERMISSIONS.RELEASE_QUARANTINE
      : request.recommendedAction === 'hold_quarantine'
        ? BATCH_PERMISSIONS.QUARANTINE
        : BATCH_PERMISSIONS.BLOCK;

  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseIds: [request.warehouseId],
    mode: 'mutate',
    requiredPermission,
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  if (request.initiatorActorId === request.principal.actorId) {
    return deny(QualityGovErrorCode.SodViolation, 'SoD violation: disposition recommender cannot equal initiatorActorId.');
  }
  if (!isValidStrictId(request.approvalRefId)) {
    return deny(QualityGovErrorCode.MissingApprovalEvidence, 'Disposition recommendation requires an approvalRefId.');
  }

  const insp = validateInspectionEvidence(request.inspection, request.batchId, request.productId);
  if (!insp.ok) return deny(QualityGovErrorCode.MissingInspectionEvidence, insp.reason);

  const bucket = validateBatchBucketProjectionNoDoubleCount(request.bucketProjection);
  if (!bucket.valid || !bucket.parsed) {
    return deny(bucket.code ?? QualityGovErrorCode.BucketDoubleCount, bucket.reason ?? 'Bucket projection invalid.');
  }
  const qty = parseNonNegBigInt(request.quantityScaled);
  if (qty === null || qty <= 0n || qty > bucket.parsed.totalOnHand) {
    return deny(QualityGovErrorCode.QuantityConservationViolation, 'Disposition quantityScaled must be positive and <= totalOnHandQtyScaled.');
  }

  if (request.recommendedAction === 'release_to_saleable') {
    return deny(QualityGovErrorCode.PolicyGateBlocked, 'Release-to-saleable disposition is blocked pending P6-OD-07_return_and_quarantine_release.');
  }
  if (request.recommendedAction === 'destroy_write_off' && !request.ownerWriteOffPolicyApproved) {
    return deny(
      QualityGovErrorCode.PolicyGateBlocked,
      'Destroy/write-off recommendation is blocked pending unresolved damage_writeoff_approval_threshold_policy.',
    );
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.quality.disposition_recommend', {
    recommendationId: request.recommendationId,
    batchId: request.batchId,
    recommendedAction: request.recommendedAction,
    quantityScaled: request.quantityScaled,
  });
  if (!fp.ok) return deny(QualityGovErrorCode.HostileInput, fp.reason);

  const idem = await checkQualityIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.quality.disposition_recommend',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return deny(idem.code ?? QualityGovErrorCode.IdempotencyBlocked, idem.reason, idem.durableIdempotency, idem.reconciliationRequired);
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(QualityGovErrorCode.PersistenceUnavailable, 'Disposition recommendation requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).');
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Disposition recommendation "${request.recommendedAction}" recorded for owner execution (no write-off or stock ledger mutation performed).`,
    recommendationId: request.recommendationId,
    recommendedAction: request.recommendedAction,
    quantityScaled: request.quantityScaled,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    executesWriteOff: false,
    modifiesStockLedger: false,
    mutatesReservations: false,
    allowsAiStockDisposition: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 7. Affected-Batch Recall Traceability Impact Evaluator (Read-Only)
// ---------------------------------------------------------------------------

export function evaluateRecallTraceabilityImpact(
  request: BatchRecallTraceabilityRequest,
): BatchRecallTraceabilityResult {
  const fail = (code: QualityGovErrorCode, reason: string): BatchRecallTraceabilityResult =>
    deepFreeze({
      ok: false,
      code,
      reason,
      recallCaseId: (request?.recallCaseId ?? 'unknown') as BatchRecallTraceabilityRequest['recallCaseId'],
      batchId: (request?.batchId ?? 'unknown') as BatchRecallTraceabilityRequest['batchId'],
      affectedWarehouseIds: [],
      affectedLocationIds: [],
      affectedSalesOrderIds: [],
      affectedReservationIds: [],
      affectedTransferIds: [],
      affectedSupplierIds: [],
      totalAffectedOnHandQtyScaled: '0',
      totalAffectedInTransitQtyScaled: '0',
      fefoPickable: false,
      modifiesStockLedger: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return fail(QualityGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return fail(QualityGovErrorCode.ForgedClientClaim, forged);

  if (
    !isValidStrictId(request.recallCaseId) ||
    !isValidStrictId(request.batchId) ||
    !isValidStrictId(request.productId)
  ) {
    return fail(QualityGovErrorCode.MalformedInput, 'Invalid recall traceability identifiers.');
  }

  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseIds: request.authorizedWarehouseIds,
    mode: 'read',
  });
  if (!auth.ok) return fail(auth.code, auth.reason);

  if (!Array.isArray(request.records) || request.records.length > MAX_TRACEABILITY_RECORDS) {
    return fail(QualityGovErrorCode.MalformedInput, `records must be an array with at most ${MAX_TRACEABILITY_RECORDS} entries.`);
  }

  const allowedWhSet = new Set<string>(request.authorizedWarehouseIds);
  const seenRefs = new Set<string>();
  const whIds: BatchRecallTraceabilityResult['affectedWarehouseIds'][number][] = [];
  const locIds: BatchRecallTraceabilityResult['affectedLocationIds'][number][] = [];
  const soIds: BatchRecallTraceabilityResult['affectedSalesOrderIds'][number][] = [];
  const resIds: BatchRecallTraceabilityResult['affectedReservationIds'][number][] = [];
  const xferIds: BatchRecallTraceabilityResult['affectedTransferIds'][number][] = [];
  const supIds: BatchRecallTraceabilityResult['affectedSupplierIds'][number][] = [];
  let onHandSum = 0n;
  let inTransitSum = 0n;

  for (const r of request.records) {
    if (!r || !isValidStrictId(r.traceRefId) || !isValidStrictId(r.warehouseId)) {
      return fail(QualityGovErrorCode.MalformedInput, 'Invalid traceability link record.');
    }
    if (seenRefs.has(r.traceRefId)) {
      return fail(QualityGovErrorCode.DuplicateTraceabilityRef, `Duplicate traceRefId "${r.traceRefId}".`);
    }
    seenRefs.add(r.traceRefId);
    if (!allowedWhSet.has(r.warehouseId)) {
      return fail(QualityGovErrorCode.WarehouseAccessDenied, `Traceability record "${r.traceRefId}" references unauthorized warehouse "${r.warehouseId}".`);
    }
    const qty = parseNonNegBigInt(r.quantityScaled);
    if (qty === null) {
      return fail(QualityGovErrorCode.MalformedInput, `Invalid quantityScaled on traceability record "${r.traceRefId}".`);
    }
    if (r.isInTransit) {
      inTransitSum += qty;
    } else {
      onHandSum += qty;
    }
    whIds.push(r.warehouseId);
    if (r.locationId !== null) locIds.push(r.locationId);
    if (r.salesOrderId !== null) soIds.push(r.salesOrderId);
    if (r.reservationId !== null) resIds.push(r.reservationId);
    if (r.transferId !== null) xferIds.push(r.transferId);
    if (r.supplierId !== null) supIds.push(r.supplierId);
  }

  const fefo = evaluateFefoBatchEligibility({
    batchLifecycleStatus: request.batchLifecycleStatus,
    condition: request.condition,
    referenceBusinessDateIso: request.referenceBusinessDateIso,
    expiryDate: request.expiryDate,
  });

  return deepFreeze({
    ok: true,
    code: null,
    reason: 'Affected-batch recall traceability computed (read-only; zero stock or reservation mutation).',
    recallCaseId: request.recallCaseId,
    batchId: request.batchId,
    affectedWarehouseIds: sortedUnique(whIds),
    affectedLocationIds: sortedUnique(locIds),
    affectedSalesOrderIds: sortedUnique(soIds),
    affectedReservationIds: sortedUnique(resIds),
    affectedTransferIds: sortedUnique(xferIds),
    affectedSupplierIds: sortedUnique(supIds),
    totalAffectedOnHandQtyScaled: onHandSum.toString(),
    totalAffectedInTransitQtyScaled: inTransitSum.toString(),
    fefoPickable: fefo.pickable,
    modifiesStockLedger: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

export function inspectQualityGovernanceReadiness(): QualityGovReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_QUALITY_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_QUALITY_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_QUALITY_POLICY_DECISIONS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
