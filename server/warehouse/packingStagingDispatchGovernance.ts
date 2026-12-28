/**
 * P7.11 — Deterministic Packing, Staging, Dispatch Readiness &
 * Controlled Handover Governance Engine.
 *
 * Pure server-side workflow planning, validation, and governance module reusing
 * canonical P3.3, P3.4, P3.5, P6, and P7.03–P7.10 primitives:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE fulfilment & delivery demand authority.
 * - Package/carton metadata NEVER implies stock exists inside it.
 * - Strict quantity subset invariant prevents double-counting picked and staged quantities.
 * - Dispatch readiness is NEVER dispatch authorization and never executes dispatch.
 * - `WAREHOUSE_POSTING_DISABLED` and P7.06 policy gates (`P6-OD-01`, etc.) fail closed.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - Descriptor-first hostile input scanning, forged override rejection, and deeply frozen outputs.
 */

import { validateIsoDateOnly } from '../../src/shared/batchInventory.ts';
import { INVENTORY_PERMISSIONS } from '../../src/shared/inventory.ts';
import type { SalesOrderStatus } from '../../src/shared/salesOrderContracts.ts';
import { ActorKind, evaluateGovernanceGuard } from '../../src/shared/security.ts';
import { WAREHOUSE_PERMISSIONS } from '../../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationType,
} from '../../src/shared/warehouseLocationContracts.ts';
import {
  MAX_PACKAGES_PER_ORDER,
  MAX_PACK_EXCEPTION_COUNT,
  MAX_PACK_REASON_LENGTH,
  PackingDispatchErrorCode,
  UNRESOLVED_PACKING_DISPATCH_POLICY_DECISIONS,
  WAREHOUSE_PACKING_DISPATCH_CONTRACT_VERSION,
  WAREHOUSE_PACKING_DISPATCH_NON_CLAIMS,
  type DispatchReadinessRequest,
  type DispatchReadinessResult,
  type HandoverDecision,
  type HandoverRequest,
  type PackageExceptionRecord,
  type PackingDispatchReadinessSnapshot,
  type PackingEvaluationDecision,
  type PackingEvaluationRequest,
  type PackingPackageId,
  type PickPackStageQuantityRef,
  type StagingEvaluationDecision,
  type StagingEvaluationRequest,
} from '../../src/shared/warehousePackingDispatchContracts.ts';
import {
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import { HandlingUnitStatus } from '../../src/shared/warehouseStockDimensions.ts';
import {
  PackStagingWorkflowStatus,
  PickWorkflowStatus,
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

const ALWAYS_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'executedispatch',
  'markdeliverycompleted',
  'consumereservation',
  'mutatereservation',
  'isdispatchauthorization',
  'impliesstockexistsinpackage',
]);

const FORBIDDEN_INPUT_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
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

const STAGE_QTY_KEYS: readonly (keyof PickPackStageQuantityRef)[] = Object.freeze([
  'pickedQtyScaled',
  'packedQtyScaled',
  'stagedQtyScaled',
  'handedOverQtyScaled',
]);

const ELIGIBLE_SALES_ORDER_STATUSES: ReadonlySet<SalesOrderStatus> = new Set([
  'confirmed',
  'partially_fulfilled',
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

function isValidBoundedText(raw: unknown, maxLen = MAX_PACK_REASON_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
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

function checkAuthAndWarehouseScope(params: {
  readonly tenantContext: PackingEvaluationRequest['tenantContext'];
  readonly principal: PackingEvaluationRequest['principal'];
  readonly targetTenantId: PackingEvaluationRequest['targetTenantId'];
  readonly warehouseId: PackingEvaluationRequest['warehouseId'];
  readonly warehouseAccessGrant: PackingEvaluationRequest['warehouseAccessGrant'];
  readonly mode: 'read' | 'mutate';
}): { readonly ok: true } | { readonly ok: false; readonly code: PackingDispatchErrorCode; readonly reason: string } {
  const tc = params.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return {
      ok: false,
      code: PackingDispatchErrorCode.UnverifiedTenantContext,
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
      code: PackingDispatchErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant warehouse packing/staging/handover operation denied.',
    };
  }
  if (params.mode === 'mutate' && params.principal.actorKind === ActorKind.AiAgent) {
    return {
      ok: false,
      code: PackingDispatchErrorCode.AiMutationForbidden,
      reason: 'AI actors are permanently prohibited from authorizing packing, staging, or handover (NO_AI).',
    };
  }
  if (params.mode === 'mutate') {
    const gov = evaluateGovernanceGuard({
      principal: params.principal,
      targetTenantId: tc.tenantId,
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      isStateMutating: true,
    });
    if (!gov.allowed) {
      return {
        ok: false,
        code: PackingDispatchErrorCode.PermissionDenied,
        reason: gov.reason,
      };
    }
  } else {
    const allowed = (
      [INVENTORY_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.UPDATE] as const
    ).some(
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
        code: PackingDispatchErrorCode.PermissionDenied,
        reason: 'Actor lacks required read/update permission for dispatch-readiness evaluation.',
      };
    }
  }

  if (!isValidStrictId(params.warehouseId)) {
    return {
      ok: false,
      code: PackingDispatchErrorCode.MalformedInput,
      reason: 'Invalid warehouseId.',
    };
  }
  const grant = params.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return {
      ok: false,
      code: PackingDispatchErrorCode.WarehouseAccessUnavailable,
      reason: 'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    };
  }
  if (grant.tenantId !== tc.tenantId) {
    return {
      ok: false,
      code: PackingDispatchErrorCode.CrossTenantDenied,
      reason: 'WarehouseAccessGrant tenant mismatch.',
    };
  }
  if (!grant.allowedWarehouseIds.includes(params.warehouseId)) {
    return {
      ok: false,
      code: PackingDispatchErrorCode.WarehouseAccessDenied,
      reason: `Actor is not authorized for warehouse "${params.warehouseId}".`,
    };
  }
  return { ok: true };
}

function validateExceptionsList(raw: unknown): {
  readonly ok: boolean;
  readonly reason: string | null;
  readonly openCount: number;
} {
  if (!Array.isArray(raw) || raw.length > MAX_PACK_EXCEPTION_COUNT) {
    return { ok: false, reason: `exceptions must be an array with at most ${MAX_PACK_EXCEPTION_COUNT} entries.`, openCount: 0 };
  }
  let openCount = 0;
  for (const item of raw as readonly PackageExceptionRecord[]) {
    if (
      !item ||
      !isValidStrictId(item.exceptionRefId) ||
      !isValidStrictId(item.packageId) ||
      !isValidBoundedText(item.reason) ||
      typeof item.resolved !== 'boolean'
    ) {
      return { ok: false, reason: 'Invalid exception record in exceptions list.', openCount };
    }
    if (
      item.kind !== 'damaged' &&
      item.kind !== 'missing' &&
      item.kind !== 'mismatched' &&
      item.kind !== 'shortage'
    ) {
      return { ok: false, reason: `Unsupported exception kind "${String(item.kind)}".`, openCount };
    }
    if (!item.resolved) openCount += 1;
  }
  return { ok: true, reason: null, openCount };
}

function mapTransitionCode(code: string | null): PackingDispatchErrorCode {
  if (code === 'WH_WF_TERMINAL_STATE_LOCKED') return PackingDispatchErrorCode.TerminalStateLocked;
  if (code === 'WH_WF_AI_MUTATION_FORBIDDEN') return PackingDispatchErrorCode.AiMutationForbidden;
  if (code === 'WH_WF_POLICY_GATE_BLOCKED') return PackingDispatchErrorCode.PolicyGateBlocked;
  if (code === 'WH_WF_SOD_VIOLATION') return PackingDispatchErrorCode.SodViolation;
  if (code === 'WH_WF_MISSING_APPROVAL_EVIDENCE') return PackingDispatchErrorCode.MissingApprovalEvidence;
  return PackingDispatchErrorCode.IllegalTransition;
}

// ---------------------------------------------------------------------------
// 1. Anti-Double-Counting Stage Quantity Validator
// ---------------------------------------------------------------------------

export interface PickPackStageQuantityValidation {
  readonly valid: boolean;
  readonly code: PackingDispatchErrorCode | null;
  readonly reason: string | null;
  readonly parsed: {
    readonly picked: bigint;
    readonly packed: bigint;
    readonly staged: bigint;
    readonly handedOver: bigint;
  } | null;
}

/**
 * Validates the strict nested subset invariant:
 * `pickedQtyScaled >= packedQtyScaled >= stagedQtyScaled >= handedOverQtyScaled >= 0`.
 * Strictly prevents double-counting picked, packed, staged, and handed-over quantities.
 */
export function validatePickPackStageQuantities(raw: unknown): PickPackStageQuantityValidation {
  const scan = scanUntrustedInput(raw);
  if (!scan.ok) {
    return deepFreeze({
      valid: false,
      code: PackingDispatchErrorCode.HostileInput,
      reason: scan.reason ?? 'Hostile input rejected.',
      parsed: null,
    });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return deepFreeze({
      valid: false,
      code: PackingDispatchErrorCode.MalformedInput,
      reason: 'stageQuantities must be a plain object.',
      parsed: null,
    });
  }
  const rec = raw as Record<string, unknown>;
  for (const key of Reflect.ownKeys(rec)) {
    if (typeof key !== 'string' || !(STAGE_QTY_KEYS as readonly string[]).includes(key)) {
      return deepFreeze({
        valid: false,
        code: PackingDispatchErrorCode.MalformedInput,
        reason: `Unexpected key "${String(key)}" in stageQuantities.`,
        parsed: null,
      });
    }
  }
  const picked = parseNonNegBigInt(rec.pickedQtyScaled);
  const packed = parseNonNegBigInt(rec.packedQtyScaled);
  const staged = parseNonNegBigInt(rec.stagedQtyScaled);
  const handedOver = parseNonNegBigInt(rec.handedOverQtyScaled);
  if (picked === null || packed === null || staged === null || handedOver === null) {
    return deepFreeze({
      valid: false,
      code: PackingDispatchErrorCode.MalformedInput,
      reason: 'All stageQuantities fields must be non-negative integer strings (QUANTITY_SCALE = 1000).',
      parsed: null,
    });
  }
  if (picked < packed) {
    return deepFreeze({
      valid: false,
      code: PackingDispatchErrorCode.DoubleCountViolation,
      reason: `Quantity conservation violation: picked (${picked}) < packed (${packed}).`,
      parsed: null,
    });
  }
  if (packed < staged) {
    return deepFreeze({
      valid: false,
      code: PackingDispatchErrorCode.DoubleCountViolation,
      reason: `Quantity conservation violation: packed (${packed}) < staged (${staged}).`,
      parsed: null,
    });
  }
  if (staged < handedOver) {
    return deepFreeze({
      valid: false,
      code: PackingDispatchErrorCode.DoubleCountViolation,
      reason: `Quantity conservation violation: staged (${staged}) < handedOver (${handedOver}).`,
      parsed: null,
    });
  }
  return deepFreeze({
    valid: true,
    code: null,
    reason: null,
    parsed: { picked, packed, staged, handedOver },
  });
}

// ---------------------------------------------------------------------------
// 2. Durable Idempotency Gate
// ---------------------------------------------------------------------------

export async function checkPackingDispatchIdempotency(params: {
  readonly tenantId: PackingEvaluationRequest['targetTenantId'];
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
        ? PackingDispatchErrorCode.PersistenceUnavailable
        : decision.allowExecution
          ? null
          : PackingDispatchErrorCode.IdempotencyBlocked,
    reason: decision.reason,
    reconciliationRequired: decision.reconciliationRequired,
    durableIdempotency: port.durable,
    kind: decision.kind,
  });
}

// ---------------------------------------------------------------------------
// 3. Packing Workflow Evaluator
// ---------------------------------------------------------------------------

function denyPacking(
  req: Partial<PackingEvaluationRequest>,
  code: PackingDispatchErrorCode,
  reason: string,
  extras?: {
    readonly packageIds?: readonly PackingPackageId[];
    readonly totalPackedQtyScaled?: string;
    readonly shortageQtyScaled?: string;
    readonly isPartialPacking?: boolean;
    readonly openExceptionCount?: number;
    readonly durableIdempotency?: boolean;
    readonly reconciliationRequired?: boolean;
  },
): PackingEvaluationDecision {
  const pkgIds = extras?.packageIds ?? [];
  return deepFreeze({
    allowed: false,
    code,
    reason,
    packStagingId: (req.packStagingId ?? 'unknown') as PackingEvaluationRequest['packStagingId'],
    packageIds: pkgIds,
    packageCount: pkgIds.length,
    totalPackedQtyScaled: extras?.totalPackedQtyScaled ?? '0',
    expectedQtyScaled: req.pickEvidence?.verifiedPickedQtyScaled ?? null,
    shortageQtyScaled: extras?.shortageQtyScaled ?? '0',
    isPartialPacking: extras?.isPartialPacking ?? false,
    openExceptionCount: extras?.openExceptionCount ?? 0,
    nextWorkflowStatus: null,
    nextWorkflowVersion: null,
    durableIdempotency: extras?.durableIdempotency ?? false,
    reconciliationRequired: extras?.reconciliationRequired ?? false,
    impliesStockExistsInPackage: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    executesDispatch: false,
    warehousePostingEnabled: false,
  });
}

/**
 * Evaluates packing completion against verified picked-item evidence, product/
 * batch/expiry checks, package uniqueness, exception records, SoD, P7.06
 * (`Open -> Packed`), and durable cross-process idempotency.
 */
export async function evaluatePackingCompletion(
  request: PackingEvaluationRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<PackingEvaluationDecision> {
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return denyPacking(request, PackingDispatchErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    return denyPacking(request, PackingDispatchErrorCode.ForgedClientClaim, forged);
  }
  if (
    !isValidStrictId(request.packStagingId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidStrictId(request.packageCountEvidenceRef) ||
    !isValidIsoUtc(request.occurredAtUtc)
  ) {
    return denyPacking(request, PackingDispatchErrorCode.MalformedInput, 'Invalid packing identifiers or timestamp.');
  }

  const auth = checkAuthAndWarehouseScope({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    mode: 'mutate',
  });
  if (!auth.ok) {
    return denyPacking(request, auth.code, auth.reason);
  }

  // Verified pick evidence required
  const pick = request.pickEvidence;
  if (
    !pick ||
    !pick.pickVerified ||
    pick.pickStatus !== PickWorkflowStatus.PickedVerified ||
    !isValidStrictId(pick.pickId) ||
    !isValidStrictId(pick.pickLineId) ||
    !isValidStrictId(pick.salesOrderId) ||
    !isValidStrictId(pick.salesOrderLineId) ||
    !isValidStrictId(pick.reservationId) ||
    !isValidStrictId(pick.productId) ||
    !isValidStrictId(pick.baseUnitId) ||
    !isValidStrictId(pick.scanVerificationRef) ||
    !isValidStrictId(pick.batchCheckRef)
  ) {
    return denyPacking(
      request,
      PackingDispatchErrorCode.InvalidPickEvidence,
      'Packing requires verified P7.10 PickWorkflowStatus.PickedVerified evidence with scan and batch check refs.',
    );
  }

  const expectedPicked = parseNonNegBigInt(pick.expectedQtyScaled);
  const verifiedPicked = parseNonNegBigInt(pick.verifiedPickedQtyScaled);
  if (expectedPicked === null || expectedPicked <= 0n || verifiedPicked === null || verifiedPicked <= 0n) {
    return denyPacking(
      request,
      PackingDispatchErrorCode.InvalidPickEvidence,
      'Pick expected and verified quantities must be strictly positive integer strings.',
    );
  }
  if (verifiedPicked > expectedPicked) {
    return denyPacking(
      request,
      PackingDispatchErrorCode.QuantityMismatch,
      `Verified picked qty (${verifiedPicked}) exceeds expected (${expectedPicked}).`,
    );
  }

  const excRes = validateExceptionsList(request.exceptions);
  if (!excRes.ok) {
    return denyPacking(request, PackingDispatchErrorCode.MalformedInput, excRes.reason ?? 'Invalid exceptions.');
  }

  if (!Array.isArray(request.packages) || request.packages.length === 0 || request.packages.length > MAX_PACKAGES_PER_ORDER) {
    return denyPacking(
      request,
      PackingDispatchErrorCode.MalformedInput,
      `packages must contain between 1 and ${MAX_PACKAGES_PER_ORDER} entries.`,
    );
  }

  const seenPkgIds = new Set<string>();
  const seenHuIds = new Set<string>();
  const packageIds: PackingPackageId[] = [];
  let totalPacked = 0n;

  for (const pkg of request.packages) {
    if (!pkg || !isValidStrictId(pkg.packageId)) {
      return denyPacking(request, PackingDispatchErrorCode.MalformedInput, 'Invalid packageId.');
    }
    if (seenPkgIds.has(pkg.packageId)) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.DuplicatePackageRef,
        `Duplicate packageId "${pkg.packageId}" detected in packing batch.`,
      );
    }
    seenPkgIds.add(pkg.packageId);
    packageIds.push(pkg.packageId);

    if (pkg.handlingUnitId !== null) {
      if (!isValidStrictId(pkg.handlingUnitId)) {
        return denyPacking(request, PackingDispatchErrorCode.MalformedInput, 'Invalid handlingUnitId.');
      }
      if (seenHuIds.has(pkg.handlingUnitId)) {
        return denyPacking(
          request,
          PackingDispatchErrorCode.DuplicatePackageRef,
          `Duplicate handlingUnitId "${pkg.handlingUnitId}" detected in packing batch.`,
        );
      }
      seenHuIds.add(pkg.handlingUnitId);
    }

    if (pkg.handlingUnitStatus === HandlingUnitStatus.Damaged || pkg.handlingUnitStatus === HandlingUnitStatus.Retired) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.PackageExceptionOpen,
        `Handling unit "${String(pkg.handlingUnitId ?? pkg.packageId)}" status "${pkg.handlingUnitStatus}" is ineligible for packing.`,
        { packageIds, openExceptionCount: excRes.openCount + 1 },
      );
    }
    if (pkg.condition !== 'intact') {
      return denyPacking(
        request,
        PackingDispatchErrorCode.PackageExceptionOpen,
        `Package "${pkg.packageId}" has condition "${pkg.condition}" and cannot complete packing cleanly.`,
        { packageIds, openExceptionCount: excRes.openCount + 1 },
      );
    }
    if (
      pkg.productId !== pick.productId ||
      pkg.baseUnitId !== pick.baseUnitId ||
      (pick.packagingId !== null && pkg.packagingId !== null && pkg.packagingId !== pick.packagingId)
    ) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.ProductMismatch,
        `Package "${pkg.packageId}" product/unit/packaging does not match verified pick line.`,
        { packageIds },
      );
    }
    if (pkg.batchId !== pick.batchId) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.BatchMismatch,
        `Package "${pkg.packageId}" batch "${String(pkg.batchId)}" does not match verified pick batch "${String(pick.batchId)}".`,
        { packageIds },
      );
    }
    if (pkg.expiryDate !== null && !validateIsoDateOnly(pkg.expiryDate, 'expiryDate').valid) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.ExpiryMismatch,
        `Package "${pkg.packageId}" has invalid expiry date "${pkg.expiryDate}".`,
        { packageIds },
      );
    }
    if (pkg.expiryDate !== pick.expiryDate) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.ExpiryMismatch,
        `Package "${pkg.packageId}" expiry "${String(pkg.expiryDate)}" does not match verified pick expiry "${String(pick.expiryDate)}".`,
        { packageIds },
      );
    }
    const qty = parseNonNegBigInt(pkg.packedQtyScaled);
    if (qty === null || qty <= 0n) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.MalformedInput,
        `Package "${pkg.packageId}" packedQtyScaled must be a positive integer string.`,
        { packageIds },
      );
    }
    totalPacked += qty;
  }

  if (totalPacked > verifiedPicked) {
    return denyPacking(
      request,
      PackingDispatchErrorCode.QuantityMismatch,
      `Total packed qty (${totalPacked}) exceeds verified picked qty (${verifiedPicked}).`,
      { packageIds, totalPackedQtyScaled: totalPacked.toString() },
    );
  }

  const shortageQty = verifiedPicked - totalPacked;
  const isPartialPacking = shortageQty > 0n;
  if (isPartialPacking) {
    if (!request.allowPartialPackingPolicy) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.PolicyGateBlocked,
        `Partial packing (${totalPacked}/${verifiedPicked}) is blocked by unresolved partial_packing_and_staging_policy.`,
        {
          packageIds,
          totalPackedQtyScaled: totalPacked.toString(),
          shortageQtyScaled: shortageQty.toString(),
          isPartialPacking: true,
          openExceptionCount: excRes.openCount,
        },
      );
    }
    if (!isValidBoundedText(request.shortageReason)) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.MalformedInput,
        'Partial packing requires a bounded non-empty shortageReason.',
        {
          packageIds,
          totalPackedQtyScaled: totalPacked.toString(),
          shortageQtyScaled: shortageQty.toString(),
          isPartialPacking: true,
          openExceptionCount: excRes.openCount,
        },
      );
    }
  }

  if (excRes.openCount > 0) {
    return denyPacking(
      request,
      PackingDispatchErrorCode.PackageExceptionOpen,
      `${excRes.openCount} unresolved packing exception(s) block packing completion.`,
      {
        packageIds,
        totalPackedQtyScaled: totalPacked.toString(),
        shortageQtyScaled: shortageQty.toString(),
        isPartialPacking,
        openExceptionCount: excRes.openCount,
      },
    );
  }

  if (request.requireSod) {
    if (request.initiatorActorId === request.principal.actorId) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.SodViolation,
        'SoD violation: packing completer cannot equal initiatorActorId.',
      );
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return denyPacking(
        request,
        PackingDispatchErrorCode.MissingApprovalEvidence,
        'SoD-governed packing completion requires a valid approvalRefId.',
      );
    }
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.packing.complete', {
    packStagingId: request.packStagingId,
    pickId: pick.pickId,
    packageIds: [...packageIds],
    totalPackedQtyScaled: totalPacked.toString(),
    expectedWorkflowVersion: request.expectedWorkflowVersion,
  });
  if (!fp.ok) {
    return denyPacking(request, PackingDispatchErrorCode.HostileInput, fp.reason);
  }

  const transition = evaluateWarehouseWorkflowTransition({
    domain: 'packing_staging',
    tenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    currentState: request.currentWorkflowStatus,
    targetState: PackStagingWorkflowStatus.Packed,
    currentVersion: request.currentWorkflowVersion,
    command: {
      contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
      operationId: request.operationId,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: fp.digestSha256,
      expectedVersion: request.expectedWorkflowVersion,
      occurredAtUtc: request.occurredAtUtc,
      evidence: {
        evidenceKeys: ['pick_verified_ref', 'package_count_ref'],
        reason: isPartialPacking ? request.shortageReason : 'Packing completed against verified pick evidence.',
        approvalRefId: request.approvalRefId,
        initiatorActorId: request.initiatorActorId,
      },
    },
    tenantContext: request.tenantContext,
    principal: request.principal,
    warehouseAccessGrant: request.warehouseAccessGrant,
  });

  if (!transition.allowed) {
    return denyPacking(request, mapTransitionCode(transition.code), transition.reason, {
      packageIds,
      totalPackedQtyScaled: totalPacked.toString(),
      shortageQtyScaled: shortageQty.toString(),
      isPartialPacking,
    });
  }

  const idem = await checkPackingDispatchIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.packing.complete',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return denyPacking(
      request,
      idem.code ?? PackingDispatchErrorCode.IdempotencyBlocked,
      idem.reason,
      {
        packageIds,
        totalPackedQtyScaled: totalPacked.toString(),
        shortageQtyScaled: shortageQty.toString(),
        isPartialPacking,
        durableIdempotency: idem.durableIdempotency,
        reconciliationRequired: idem.reconciliationRequired,
      },
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return denyPacking(
      request,
      PackingDispatchErrorCode.PersistenceUnavailable,
      'Packing completion requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
      {
        packageIds,
        totalPackedQtyScaled: totalPacked.toString(),
        shortageQtyScaled: shortageQty.toString(),
        isPartialPacking,
      },
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Packing completion approved as metadata-only workflow step (package metadata does not imply stock; zero ledger/reservation mutation).',
    packStagingId: request.packStagingId,
    packageIds,
    packageCount: packageIds.length,
    totalPackedQtyScaled: totalPacked.toString(),
    expectedQtyScaled: verifiedPicked.toString(),
    shortageQtyScaled: shortageQty.toString(),
    isPartialPacking,
    openExceptionCount: 0,
    nextWorkflowStatus: PackStagingWorkflowStatus.Packed,
    nextWorkflowVersion: transition.nextVersion,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    impliesStockExistsInPackage: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    executesDispatch: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 4. Staging Workflow Evaluator
// ---------------------------------------------------------------------------

function denyStaging(
  req: Partial<StagingEvaluationRequest>,
  code: PackingDispatchErrorCode,
  reason: string,
  extras?: {
    readonly stagedPackageIds?: readonly PackingPackageId[];
    readonly missingPackageIds?: readonly PackingPackageId[];
    readonly totalStagedQtyScaled?: string;
    readonly isPartialStaging?: boolean;
    readonly openExceptionCount?: number;
    readonly durableIdempotency?: boolean;
    readonly reconciliationRequired?: boolean;
  },
): StagingEvaluationDecision {
  return deepFreeze({
    allowed: false,
    code,
    reason,
    packStagingId: (req.packStagingId ?? 'unknown') as StagingEvaluationRequest['packStagingId'],
    stagingLocationId: req.stagingLocation?.identity?.locationId ?? null,
    stagedPackageIds: extras?.stagedPackageIds ?? [],
    missingPackageIds: extras?.missingPackageIds ?? [],
    totalStagedQtyScaled: extras?.totalStagedQtyScaled ?? '0',
    isPartialStaging: extras?.isPartialStaging ?? false,
    openExceptionCount: extras?.openExceptionCount ?? 0,
    nextWorkflowStatus: null,
    nextWorkflowVersion: null,
    durableIdempotency: extras?.durableIdempotency ?? false,
    reconciliationRequired: extras?.reconciliationRequired ?? false,
    doubleCountsPickedAndStaged: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    executesDispatch: false,
    warehousePostingEnabled: false,
  });
}

/**
 * Evaluates staging assignment to an authorized, active `Dispatch` location
 * with strict anti-double-counting (`picked >= packed >= staged >= handedOver`),
 * order/package grouping, exception detection, freshness gating, P7.06
 * (`Packed -> Staged`), and durable idempotency.
 */
export async function evaluateStagingAssignment(
  request: StagingEvaluationRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<StagingEvaluationDecision> {
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return denyStaging(request, PackingDispatchErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    return denyStaging(request, PackingDispatchErrorCode.ForgedClientClaim, forged);
  }
  if (
    !isValidStrictId(request.packStagingId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.salesOrderId) ||
    !isValidStrictId(request.reservationId) ||
    !isValidStrictId(request.expectedProductId) ||
    !isValidStrictId(request.expectedBaseUnitId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc)
  ) {
    return denyStaging(request, PackingDispatchErrorCode.MalformedInput, 'Invalid staging identifiers or timestamp.');
  }

  const auth = checkAuthAndWarehouseScope({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    mode: 'mutate',
  });
  if (!auth.ok) {
    return denyStaging(request, auth.code, auth.reason);
  }

  if (request.snapshotCompleteness !== 'complete' || request.snapshotFreshness !== 'fresh') {
    return denyStaging(
      request,
      PackingDispatchErrorCode.StagingSourceStaleOrIncomplete,
      'Staging assignment requires fresh and complete staging visibility evidence.',
    );
  }

  const qtyCheck = validatePickPackStageQuantities(request.quantityCheck);
  if (!qtyCheck.valid || !qtyCheck.parsed) {
    return denyStaging(
      request,
      qtyCheck.code ?? PackingDispatchErrorCode.DoubleCountViolation,
      qtyCheck.reason ?? 'Invalid stage quantities.',
    );
  }

  const loc = request.stagingLocation;
  if (
    !loc ||
    loc.identity.tenantId !== request.targetTenantId ||
    loc.identity.warehouseId !== request.warehouseId ||
    loc.lifecycle.status !== WarehouseLocationStatus.Active ||
    loc.identity.type !== WarehouseLocationType.Dispatch
  ) {
    return denyStaging(
      request,
      PackingDispatchErrorCode.StagingLocationIneligible,
      'Staging location must belong to the authorized tenant/warehouse, be Active, and have type Dispatch.',
    );
  }

  const excRes = validateExceptionsList(request.exceptions);
  if (!excRes.ok) {
    return denyStaging(request, PackingDispatchErrorCode.MalformedInput, excRes.reason ?? 'Invalid exceptions.');
  }

  if (!Array.isArray(request.expectedPackageIds) || request.expectedPackageIds.length === 0 || request.expectedPackageIds.length > MAX_PACKAGES_PER_ORDER) {
    return denyStaging(request, PackingDispatchErrorCode.MalformedInput, 'expectedPackageIds must be a non-empty bounded array.');
  }
  const expectedSet = new Set<string>();
  for (const id of request.expectedPackageIds) {
    if (!isValidStrictId(id)) {
      return denyStaging(request, PackingDispatchErrorCode.MalformedInput, 'Invalid expected packageId.');
    }
    if (expectedSet.has(id)) {
      return denyStaging(request, PackingDispatchErrorCode.DuplicatePackageRef, `Duplicate expected packageId "${id}".`);
    }
    expectedSet.add(id);
  }

  if (!Array.isArray(request.stagedPackages) || request.stagedPackages.length === 0 || request.stagedPackages.length > MAX_PACKAGES_PER_ORDER) {
    return denyStaging(request, PackingDispatchErrorCode.MalformedInput, 'stagedPackages must be a non-empty bounded array.');
  }

  const seenPkgIds = new Set<string>();
  const seenHuIds = new Set<string>();
  const stagedPackageIds: PackingPackageId[] = [];
  let totalStaged = 0n;

  for (const pkg of request.stagedPackages) {
    if (!pkg || !isValidStrictId(pkg.packageId) || !isValidStrictId(pkg.scanRef)) {
      return denyStaging(request, PackingDispatchErrorCode.MalformedInput, 'Invalid staged package or scanRef.');
    }
    if (seenPkgIds.has(pkg.packageId)) {
      return denyStaging(
        request,
        PackingDispatchErrorCode.DuplicatePackageRef,
        `Duplicate staged packageId "${pkg.packageId}" detected.`,
      );
    }
    seenPkgIds.add(pkg.packageId);
    stagedPackageIds.push(pkg.packageId);

    if (pkg.handlingUnitId !== null) {
      if (!isValidStrictId(pkg.handlingUnitId)) {
        return denyStaging(request, PackingDispatchErrorCode.MalformedInput, 'Invalid handlingUnitId.');
      }
      if (seenHuIds.has(pkg.handlingUnitId)) {
        return denyStaging(
          request,
          PackingDispatchErrorCode.DuplicatePackageRef,
          `Duplicate staged handlingUnitId "${pkg.handlingUnitId}" detected.`,
        );
      }
      seenHuIds.add(pkg.handlingUnitId);
    }

    if (!expectedSet.has(pkg.packageId)) {
      return denyStaging(
        request,
        PackingDispatchErrorCode.ProductMismatch,
        `Unexpected package "${pkg.packageId}" does not belong to order "${request.salesOrderId}".`,
      );
    }
    if (pkg.salesOrderId !== request.salesOrderId) {
      return denyStaging(
        request,
        PackingDispatchErrorCode.ProductMismatch,
        `Staged package "${pkg.packageId}" salesOrderId "${pkg.salesOrderId}" mismatches expected "${request.salesOrderId}".`,
      );
    }
    if (pkg.productId !== request.expectedProductId || pkg.baseUnitId !== request.expectedBaseUnitId) {
      return denyStaging(
        request,
        PackingDispatchErrorCode.ProductMismatch,
        `Staged package "${pkg.packageId}" product/unit mismatch.`,
      );
    }
    if (pkg.batchId !== request.expectedBatchId) {
      return denyStaging(
        request,
        PackingDispatchErrorCode.BatchMismatch,
        `Staged package "${pkg.packageId}" batch mismatch.`,
      );
    }
    if (pkg.condition !== 'intact') {
      return denyStaging(
        request,
        PackingDispatchErrorCode.PackageExceptionOpen,
        `Staged package "${pkg.packageId}" has condition "${pkg.condition}".`,
        { stagedPackageIds, openExceptionCount: excRes.openCount + 1 },
      );
    }
    const qty = parseNonNegBigInt(pkg.stagedQtyScaled);
    if (qty === null || qty <= 0n) {
      return denyStaging(request, PackingDispatchErrorCode.MalformedInput, `Staged package "${pkg.packageId}" stagedQtyScaled must be positive.`);
    }
    totalStaged += qty;
  }

  if (totalStaged > qtyCheck.parsed.packed) {
    return denyStaging(
      request,
      PackingDispatchErrorCode.DoubleCountViolation,
      `Total staged qty (${totalStaged}) exceeds packed qty (${qtyCheck.parsed.packed}).`,
      { stagedPackageIds, totalStagedQtyScaled: totalStaged.toString() },
    );
  }

  const missingPackageIds = request.expectedPackageIds.filter((id) => !seenPkgIds.has(id));
  const isPartialStaging = missingPackageIds.length > 0 || totalStaged < qtyCheck.parsed.packed;
  if (isPartialStaging && !request.allowPartialStagingPolicy) {
    return denyStaging(
      request,
      PackingDispatchErrorCode.PolicyGateBlocked,
      `Partial staging (${missingPackageIds.length} missing package(s)) is blocked by unresolved partial_packing_and_staging_policy.`,
      {
        stagedPackageIds,
        missingPackageIds,
        totalStagedQtyScaled: totalStaged.toString(),
        isPartialStaging: true,
        openExceptionCount: excRes.openCount,
      },
    );
  }

  if (excRes.openCount > 0) {
    return denyStaging(
      request,
      PackingDispatchErrorCode.PackageExceptionOpen,
      `${excRes.openCount} unresolved exception(s) block staging assignment.`,
      {
        stagedPackageIds,
        missingPackageIds,
        totalStagedQtyScaled: totalStaged.toString(),
        isPartialStaging,
        openExceptionCount: excRes.openCount,
      },
    );
  }

  if (request.requireSod) {
    if (request.initiatorActorId === request.principal.actorId) {
      return denyStaging(request, PackingDispatchErrorCode.SodViolation, 'SoD violation: staging actor cannot equal initiatorActorId.');
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return denyStaging(request, PackingDispatchErrorCode.MissingApprovalEvidence, 'SoD-governed staging requires a valid approvalRefId.');
    }
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.staging.assign', {
    packStagingId: request.packStagingId,
    stagingLocationId: loc.identity.locationId,
    stagedPackageIds: [...stagedPackageIds],
    totalStagedQtyScaled: totalStaged.toString(),
    expectedWorkflowVersion: request.expectedWorkflowVersion,
  });
  if (!fp.ok) {
    return denyStaging(request, PackingDispatchErrorCode.HostileInput, fp.reason);
  }

  const transition = evaluateWarehouseWorkflowTransition({
    domain: 'packing_staging',
    tenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    currentState: request.currentWorkflowStatus,
    targetState: PackStagingWorkflowStatus.Staged,
    currentVersion: request.currentWorkflowVersion,
    command: {
      contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
      operationId: request.operationId,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: fp.digestSha256,
      expectedVersion: request.expectedWorkflowVersion,
      occurredAtUtc: request.occurredAtUtc,
      evidence: {
        evidenceKeys: ['staging_location_ref'],
        reason: isPartialStaging
          ? 'Partial staging recorded under explicit policy.'
          : 'All expected packages staged at authorized Dispatch location.',
        approvalRefId: request.approvalRefId,
        initiatorActorId: request.initiatorActorId,
      },
    },
    tenantContext: request.tenantContext,
    principal: request.principal,
    warehouseAccessGrant: request.warehouseAccessGrant,
  });

  if (!transition.allowed) {
    return denyStaging(request, mapTransitionCode(transition.code), transition.reason, {
      stagedPackageIds,
      missingPackageIds,
      totalStagedQtyScaled: totalStaged.toString(),
      isPartialStaging,
    });
  }

  const idem = await checkPackingDispatchIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.staging.assign',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return denyStaging(
      request,
      idem.code ?? PackingDispatchErrorCode.IdempotencyBlocked,
      idem.reason,
      {
        stagedPackageIds,
        missingPackageIds,
        totalStagedQtyScaled: totalStaged.toString(),
        isPartialStaging,
        durableIdempotency: idem.durableIdempotency,
        reconciliationRequired: idem.reconciliationRequired,
      },
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return denyStaging(
      request,
      PackingDispatchErrorCode.PersistenceUnavailable,
      'Staging assignment requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
      {
        stagedPackageIds,
        missingPackageIds,
        totalStagedQtyScaled: totalStaged.toString(),
        isPartialStaging,
      },
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Staging assignment recorded (strict subset conservation; zero stock ledger or reservation mutation).',
    packStagingId: request.packStagingId,
    stagingLocationId: loc.identity.locationId,
    stagedPackageIds,
    missingPackageIds,
    totalStagedQtyScaled: totalStaged.toString(),
    isPartialStaging,
    openExceptionCount: 0,
    nextWorkflowStatus: PackStagingWorkflowStatus.Staged,
    nextWorkflowVersion: transition.nextVersion,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    doubleCountsPickedAndStaged: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    executesDispatch: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 5. Deterministic Dispatch-Readiness Evaluator (NOT Dispatch Authorization)
// ---------------------------------------------------------------------------

/**
 * Evaluates whether a staged order is ready for authorized dispatch review.
 * Readiness is STRICTLY NOT dispatch authorization and NEVER executes dispatch
 * or marks deliveries completed.
 */
export async function evaluateDispatchReadiness(
  request: DispatchReadinessRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<DispatchReadinessResult> {
  const blockingCodes: PackingDispatchErrorCode[] = [];
  const blockingReasons: string[] = [];

  const finish = (
    salesOrderId: DispatchReadinessResult['salesOrderId'],
    requestHashSha256: string | null = null,
    duplicateOrReplayed = false,
    reconciliationRequired = false,
  ): DispatchReadinessResult =>
    deepFreeze({
      readinessStatus: blockingReasons.length === 0 ? 'ready_pending_authorization' : 'blocked',
      readyForAuthorizedReview: blockingReasons.length === 0,
      blockingCodes,
      blockingReasons,
      packStagingId: (request?.packStagingId ?? 'unknown') as DispatchReadinessRequest['packStagingId'],
      salesOrderId,
      requestHashSha256,
      duplicateOrReplayed,
      reconciliationRequired,
      isDispatchAuthorization: false,
      executesDispatch: false,
      marksDeliveryCompleted: false,
      modifiesStockLedger: false,
      invokesStockLedgerService: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    blockingCodes.push(PackingDispatchErrorCode.HostileInput);
    blockingReasons.push(hostile.reason ?? 'Hostile input rejected.');
    return finish(null);
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    blockingCodes.push(PackingDispatchErrorCode.ForgedClientClaim);
    blockingReasons.push(forged);
    return finish(null);
  }
  if (
    !isValidStrictId(request.packStagingId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId)
  ) {
    blockingCodes.push(PackingDispatchErrorCode.MalformedInput);
    blockingReasons.push('Invalid packStagingId, idempotencyKey, or operationId.');
    return finish(null);
  }

  const auth = checkAuthAndWarehouseScope({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    mode: 'read',
  });
  if (!auth.ok) {
    blockingCodes.push(auth.code);
    blockingReasons.push(auth.reason);
    return finish(request.fulfilment?.salesOrderId ?? null);
  }

  const f = request.fulfilment;
  if (!f || !isValidStrictId(f.salesOrderId) || !isValidStrictId(f.destinationRefId)) {
    blockingCodes.push(PackingDispatchErrorCode.IncompleteFulfilmentEvidence);
    blockingReasons.push('Missing or invalid P6 fulfilment evidence.');
    return finish(null);
  }

  if (!Array.isArray(f.authorizedDestinationIds) || !f.authorizedDestinationIds.includes(f.destinationRefId)) {
    blockingCodes.push(PackingDispatchErrorCode.DestinationUnauthorized);
    blockingReasons.push(`Destination "${f.destinationRefId}" is not in authorizedDestinationIds.`);
  }
  if (!ELIGIBLE_SALES_ORDER_STATUSES.has(f.salesOrderStatus)) {
    blockingCodes.push(PackingDispatchErrorCode.IncompleteFulfilmentEvidence);
    blockingReasons.push(`SalesOrder status "${f.salesOrderStatus}" is not eligible for dispatch readiness.`);
  }
  if (!f.fulfilmentAuthorizedByP6 || !isValidStrictId(f.fulfilmentAuthRefId)) {
    blockingCodes.push(PackingDispatchErrorCode.IncompleteFulfilmentEvidence);
    blockingReasons.push('P6 fulfilment authorization reference is missing or unauthorized.');
  }
  if (!f.pickVerified || !f.packingCompleted || !f.stagingCompleted) {
    blockingCodes.push(PackingDispatchErrorCode.IncompleteFulfilmentEvidence);
    blockingReasons.push('Verified picking, packing completion, and staging completion are all required.');
  }
  if (f.stagingFreshness !== 'fresh' || f.stagingCompleteness !== 'complete') {
    blockingCodes.push(PackingDispatchErrorCode.StagingSourceStaleOrIncomplete);
    blockingReasons.push('Staging visibility evidence must be fresh and complete.');
  }

  const qtyRes = validatePickPackStageQuantities(f.stageQuantities);
  if (!qtyRes.valid || !qtyRes.parsed) {
    blockingCodes.push(qtyRes.code ?? PackingDispatchErrorCode.DoubleCountViolation);
    blockingReasons.push(qtyRes.reason ?? 'Invalid stage quantities.');
  } else {
    const reserved = parseNonNegBigInt(f.reservedQtyScaled);
    if (reserved === null || reserved <= 0n || qtyRes.parsed.staged <= 0n || qtyRes.parsed.staged > reserved) {
      blockingCodes.push(PackingDispatchErrorCode.QuantityMismatch);
      blockingReasons.push('Staged quantity must be positive and cannot exceed authoritative reserved quantity.');
    }
  }

  const excRes = validateExceptionsList(f.openExceptions);
  if (!excRes.ok) {
    blockingCodes.push(PackingDispatchErrorCode.MalformedInput);
    blockingReasons.push(excRes.reason ?? 'Invalid exceptions.');
  } else if (excRes.openCount > 0) {
    blockingCodes.push(PackingDispatchErrorCode.PackageExceptionOpen);
    blockingReasons.push(`${excRes.openCount} unresolved exception(s) block dispatch readiness.`);
  }

  if (f.requireSod) {
    if (!isValidStrictId(f.reviewerActorId) || f.reviewerActorId === f.initiatorActorId) {
      blockingCodes.push(PackingDispatchErrorCode.SodViolation);
      blockingReasons.push('SoD violation: readiness reviewerActorId must differ from initiatorActorId.');
    }
    if (!isValidStrictId(f.approvalRefId)) {
      blockingCodes.push(PackingDispatchErrorCode.MissingApprovalEvidence);
      blockingReasons.push('SoD-governed dispatch readiness requires a valid approvalRefId.');
    }
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.dispatch.readiness', {
    packStagingId: request.packStagingId,
    salesOrderId: f.salesOrderId,
    warehouseId: request.warehouseId,
    destinationRefId: f.destinationRefId,
    stagedQtyScaled: f.stageQuantities?.stagedQtyScaled ?? '0',
  });
  if (!fp.ok) {
    blockingCodes.push(PackingDispatchErrorCode.HostileInput);
    blockingReasons.push(fp.reason);
    return finish(f.salesOrderId);
  }

  const idem = await checkPackingDispatchIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.dispatch.readiness',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  let duplicateOrReplayed = false;
  let reconciliationRequired = false;
  if (!idem.allowed) {
    duplicateOrReplayed =
      idem.kind === 'replay_completed' ||
      idem.kind === 'conflict_payload_mismatch' ||
      idem.kind === 'in_progress_concurrent';
    reconciliationRequired = idem.reconciliationRequired;
    blockingCodes.push(idem.code ?? PackingDispatchErrorCode.IdempotencyBlocked);
    blockingReasons.push(idem.reason);
  } else if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    blockingCodes.push(PackingDispatchErrorCode.PersistenceUnavailable);
    blockingReasons.push('Durable cross-process idempotency store is unavailable (RC-IDEM-01 / RC-DB-01).');
  }

  return finish(f.salesOrderId, fp.digestSha256, duplicateOrReplayed, reconciliationRequired);
}

// ---------------------------------------------------------------------------
// 6. Controlled Handover Evaluator (Warehouse -> Authorized Delivery Workflow)
// ---------------------------------------------------------------------------

function denyHandover(
  req: Partial<HandoverRequest>,
  code: PackingDispatchErrorCode,
  reason: string,
  extras?: {
    readonly expectedTotalQtyScaled?: string;
    readonly handedOverTotalQtyScaled?: string;
    readonly durableIdempotency?: boolean;
    readonly reconciliationRequired?: boolean;
  },
): HandoverDecision {
  return deepFreeze({
    allowed: false,
    code,
    reason,
    handoverRefId: (req.handoverRefId ?? 'unknown') as HandoverRequest['handoverRefId'],
    outcome: req.requestedOutcome ?? 'rejected',
    expectedTotalQtyScaled: extras?.expectedTotalQtyScaled ?? '0',
    handedOverTotalQtyScaled: extras?.handedOverTotalQtyScaled ?? '0',
    nextWorkflowStatus: null,
    nextWorkflowVersion: null,
    durableIdempotency: extras?.durableIdempotency ?? false,
    reconciliationRequired: extras?.reconciliationRequired ?? false,
    isFulfilmentAuthority: false,
    executesDispatch: false,
    marksDeliveryCompleted: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    liveDeliveryIntegrationVerified: false,
    productionHandoverGuaranteed: false,
    warehousePostingEnabled: false,
  });
}

/**
 * Evaluates controlled handover from warehouse staging to the authorized
 * delivery workflow. Enforces tenant/warehouse/destination authorization,
 * quantity conservation, SoD, explicit acceptance/rejection evidence, P7.06
 * (`Staged -> ReadyForHandover`, gated fail-closed by `P6-OD-01`), and
 * durable idempotency with ambiguous-outcome reconciliation.
 */
export async function evaluateControlledHandover(
  request: HandoverRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<HandoverDecision> {
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return denyHandover(request, PackingDispatchErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    return denyHandover(request, PackingDispatchErrorCode.ForgedClientClaim, forged);
  }
  if (
    !isValidStrictId(request.handoverRefId) ||
    !isValidStrictId(request.packStagingId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.destinationRefId) ||
    !isValidStrictId(request.salesOrderId) ||
    !isValidStrictId(request.reservationId) ||
    !isValidStrictId(request.receivingDeliveryActorId) ||
    !isValidStrictId(request.warehouseInitiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc)
  ) {
    return denyHandover(request, PackingDispatchErrorCode.MalformedInput, 'Invalid handover identifiers or timestamp.');
  }

  const auth = checkAuthAndWarehouseScope({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    mode: 'mutate',
  });
  if (!auth.ok) {
    return denyHandover(request, auth.code, auth.reason);
  }
  if (
    !Array.isArray(request.authorizedDestinationIds) ||
    !request.authorizedDestinationIds.includes(request.destinationRefId)
  ) {
    return denyHandover(
      request,
      PackingDispatchErrorCode.DestinationUnauthorized,
      `Destination "${request.destinationRefId}" is not authorized for handover.`,
    );
  }

  const qtyRes = validatePickPackStageQuantities(request.stageQuantities);
  if (!qtyRes.valid || !qtyRes.parsed) {
    return denyHandover(
      request,
      qtyRes.code ?? PackingDispatchErrorCode.DoubleCountViolation,
      qtyRes.reason ?? 'Invalid stage quantities.',
    );
  }

  if (!Array.isArray(request.packages) || request.packages.length === 0 || request.packages.length > MAX_PACKAGES_PER_ORDER) {
    return denyHandover(request, PackingDispatchErrorCode.MalformedInput, 'Handover packages must be a non-empty bounded array.');
  }
  const seenPkgIds = new Set<string>();
  const seenHuIds = new Set<string>();
  let expectedTotal = 0n;
  let handedOverTotal = 0n;
  let hasBadCondition = false;

  for (const pkg of request.packages) {
    if (!pkg || !isValidStrictId(pkg.packageId)) {
      return denyHandover(request, PackingDispatchErrorCode.MalformedInput, 'Invalid handover packageId.');
    }
    if (seenPkgIds.has(pkg.packageId)) {
      return denyHandover(request, PackingDispatchErrorCode.DuplicatePackageRef, `Duplicate handover packageId "${pkg.packageId}".`);
    }
    seenPkgIds.add(pkg.packageId);
    if (pkg.handlingUnitId !== null) {
      if (!isValidStrictId(pkg.handlingUnitId)) {
        return denyHandover(request, PackingDispatchErrorCode.MalformedInput, 'Invalid handlingUnitId.');
      }
      if (seenHuIds.has(pkg.handlingUnitId)) {
        return denyHandover(request, PackingDispatchErrorCode.DuplicatePackageRef, `Duplicate handover handlingUnitId "${pkg.handlingUnitId}".`);
      }
      seenHuIds.add(pkg.handlingUnitId);
    }
    const exp = parseNonNegBigInt(pkg.expectedQtyScaled);
    const ho = parseNonNegBigInt(pkg.handedOverQtyScaled);
    if (exp === null || exp <= 0n || ho === null || ho > exp) {
      return denyHandover(request, PackingDispatchErrorCode.QuantityMismatch, `Invalid expected/handed-over quantities on package "${pkg.packageId}".`);
    }
    expectedTotal += exp;
    handedOverTotal += ho;
    if (pkg.condition !== 'intact') hasBadCondition = true;
  }

  if (handedOverTotal !== qtyRes.parsed.handedOver) {
    return denyHandover(
      request,
      PackingDispatchErrorCode.QuantityMismatch,
      `Package handed-over sum (${handedOverTotal}) does not match stageQuantities.handedOverQtyScaled (${qtyRes.parsed.handedOver}).`,
      { expectedTotalQtyScaled: expectedTotal.toString(), handedOverTotalQtyScaled: handedOverTotal.toString() },
    );
  }

  if (request.requireSod) {
    if (
      request.principal.actorId === request.warehouseInitiatorActorId ||
      request.receivingDeliveryActorId === request.warehouseInitiatorActorId
    ) {
      return denyHandover(
        request,
        PackingDispatchErrorCode.SodViolation,
        'SoD violation: handover authorizer and receiving delivery actor must differ from warehouseInitiatorActorId.',
        { expectedTotalQtyScaled: expectedTotal.toString(), handedOverTotalQtyScaled: handedOverTotal.toString() },
      );
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return denyHandover(
        request,
        PackingDispatchErrorCode.MissingApprovalEvidence,
        'SoD-governed handover requires a valid approvalRefId.',
        { expectedTotalQtyScaled: expectedTotal.toString(), handedOverTotalQtyScaled: handedOverTotal.toString() },
      );
    }
  }

  // Handle explicit non-accepted outcomes fail-closed
  if (request.requestedOutcome === 'ambiguous_pending_reconciliation') {
    return denyHandover(
      request,
      PackingDispatchErrorCode.ReconciliationRequired,
      'Handover outcome is ambiguous and requires reconciliation before proceeding.',
      {
        expectedTotalQtyScaled: expectedTotal.toString(),
        handedOverTotalQtyScaled: handedOverTotal.toString(),
        reconciliationRequired: true,
      },
    );
  }
  if (request.requestedOutcome === 'rejected') {
    if (!isValidBoundedText(request.rejectionOrExceptionReason)) {
      return denyHandover(request, PackingDispatchErrorCode.MalformedInput, 'Rejected handover requires a bounded rejectionOrExceptionReason.');
    }
    return denyHandover(
      request,
      PackingDispatchErrorCode.HandoverRejected,
      request.rejectionOrExceptionReason,
      { expectedTotalQtyScaled: expectedTotal.toString(), handedOverTotalQtyScaled: handedOverTotal.toString() },
    );
  }
  if (request.requestedOutcome === 'partial_exception') {
    if (!isValidBoundedText(request.rejectionOrExceptionReason)) {
      return denyHandover(request, PackingDispatchErrorCode.MalformedInput, 'Partial exception handover requires a bounded rejectionOrExceptionReason.');
    }
    return denyHandover(
      request,
      PackingDispatchErrorCode.PolicyGateBlocked,
      'Partial handover exception is blocked pending unresolved P6-OD-01 / P6-OD-06 owner policies.',
      { expectedTotalQtyScaled: expectedTotal.toString(), handedOverTotalQtyScaled: handedOverTotal.toString() },
    );
  }
  if (request.requestedOutcome !== 'accepted') {
    return denyHandover(request, PackingDispatchErrorCode.MalformedInput, 'Unsupported requestedOutcome.');
  }

  if (!isValidStrictId(request.handoverChecklistRef) || !isValidStrictId(request.acceptanceEvidenceRef)) {
    return denyHandover(
      request,
      PackingDispatchErrorCode.IncompleteFulfilmentEvidence,
      'Accepted handover requires explicit handoverChecklistRef and acceptanceEvidenceRef.',
      { expectedTotalQtyScaled: expectedTotal.toString(), handedOverTotalQtyScaled: handedOverTotal.toString() },
    );
  }
  if (hasBadCondition || handedOverTotal !== expectedTotal) {
    return denyHandover(
      request,
      PackingDispatchErrorCode.PackageExceptionOpen,
      'Accepted handover cannot contain damaged/missing/mismatched packages or quantity shortages.',
      { expectedTotalQtyScaled: expectedTotal.toString(), handedOverTotalQtyScaled: handedOverTotal.toString() },
    );
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.handover.evaluate', {
    handoverRefId: request.handoverRefId,
    packStagingId: request.packStagingId,
    salesOrderId: request.salesOrderId,
    destinationRefId: request.destinationRefId,
    handedOverTotalQtyScaled: handedOverTotal.toString(),
    expectedWorkflowVersion: request.expectedWorkflowVersion,
  });
  if (!fp.ok) {
    return denyHandover(request, PackingDispatchErrorCode.HostileInput, fp.reason);
  }

  // Enforce P7.06 `Staged -> ReadyForHandover` (fails closed on P6-OD-01!)
  const transition = evaluateWarehouseWorkflowTransition({
    domain: 'packing_staging',
    tenantId: request.targetTenantId,
    warehouseId: request.warehouseId,
    currentState: request.currentWorkflowStatus,
    targetState: PackStagingWorkflowStatus.ReadyForHandover,
    currentVersion: request.currentWorkflowVersion,
    command: {
      contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
      operationId: request.operationId,
      idempotencyKey: request.idempotencyKey,
      requestHashSha256: fp.digestSha256,
      expectedVersion: request.expectedWorkflowVersion,
      occurredAtUtc: request.occurredAtUtc,
      evidence: {
        evidenceKeys: ['handover_checklist_ref'],
        reason: 'Controlled handover acceptance evidence recorded (zero dispatch/ledger/reservation mutation).',
        approvalRefId: request.approvalRefId,
        initiatorActorId: request.warehouseInitiatorActorId,
      },
    },
    tenantContext: request.tenantContext,
    principal: request.principal,
    warehouseAccessGrant: request.warehouseAccessGrant,
  });

  if (!transition.allowed) {
    return denyHandover(request, mapTransitionCode(transition.code), transition.reason, {
      expectedTotalQtyScaled: expectedTotal.toString(),
      handedOverTotalQtyScaled: handedOverTotal.toString(),
    });
  }

  const idem = await checkPackingDispatchIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.handover.evaluate',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return denyHandover(
      request,
      idem.code ?? PackingDispatchErrorCode.IdempotencyBlocked,
      idem.reason,
      {
        expectedTotalQtyScaled: expectedTotal.toString(),
        handedOverTotalQtyScaled: handedOverTotal.toString(),
        durableIdempotency: idem.durableIdempotency,
        reconciliationRequired: idem.reconciliationRequired,
      },
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return denyHandover(
      request,
      PackingDispatchErrorCode.PersistenceUnavailable,
      'Controlled handover requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
      {
        expectedTotalQtyScaled: expectedTotal.toString(),
        handedOverTotalQtyScaled: handedOverTotal.toString(),
      },
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Controlled handover approved (no dispatch executed, no delivery completed, no stock/reservation mutation).',
    handoverRefId: request.handoverRefId,
    outcome: 'accepted',
    expectedTotalQtyScaled: expectedTotal.toString(),
    handedOverTotalQtyScaled: handedOverTotal.toString(),
    nextWorkflowStatus: PackStagingWorkflowStatus.ReadyForHandover,
    nextWorkflowVersion: transition.nextVersion,
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    isFulfilmentAuthority: false,
    executesDispatch: false,
    marksDeliveryCompleted: false,
    modifiesStockLedger: false,
    invokesStockLedgerService: false,
    mutatesReservations: false,
    liveDeliveryIntegrationVerified: false,
    productionHandoverGuaranteed: false,
    warehousePostingEnabled: false,
  });
}

export function inspectPackingDispatchReadiness(): PackingDispatchReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_PACKING_DISPATCH_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_PACKING_DISPATCH_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_PACKING_DISPATCH_POLICY_DECISIONS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
