/**
 * P7.15 — Deterministic Customer/Supplier Returns & Reverse Logistics
 * Governance Engine.
 *
 * Pure server-side workflow governance module reusing canonical P3.3, P3.4,
 * P3.5, P4, P5, P6, and P7.03–P7.14 foundations:
 * - P5 remains SOLE party identity authority.
 * - P6 remains SOLE sales/order/return demand authority.
 * - P3.3 `StockLedgerService` remains SOLE stock ledger and movement authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - Zero stock receipt posting, write-off, refund, credit note, supplier
 *   financial settlement, or reservation mutation.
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
} from '../../src/shared/batchInventory.ts';
import {
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  MAX_INVENTORY_SCALED_QUANTITY,
} from '../../src/shared/inventory.ts';
import { ActorKind, evaluateGovernanceGuard, type PermissionCode } from '../../src/shared/security.ts';
import { WAREHOUSE_PERMISSIONS } from '../../src/shared/warehouse.ts';
import {
  WarehouseLocationStatus,
  WarehouseLocationType,
} from '../../src/shared/warehouseLocationContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import {
  MAX_RETURN_INSPECTION_OUTCOMES,
  MAX_RETURN_REASON_LENGTH,
  ReturnGovErrorCode,
  UNRESOLVED_RETURN_POLICY_DECISIONS,
  WAREHOUSE_RETURN_CONTRACT_VERSION,
  WAREHOUSE_RETURN_NON_CLAIMS,
  type FinancialMutationGuardResult,
  type ForbiddenFinancialActionKind,
  type ReturnCanonicalBindingRef,
  type ReturnDispositionProposalDecision,
  type ReturnDispositionProposalRequest,
  type ReturnGovReadinessSnapshot,
  type ReturnQuantityAccountingRef,
  type ReturnReceiptAndInspectionDecision,
  type ReturnReceiptAndInspectionRequest,
  type ReturnSessionStatus,
  type ReturnStockClassification,
  type ReturnedStockPickabilityResult,
} from '../../src/shared/warehouseReturnContracts.ts';
import {
  classifyBatchExpiryDeterministic,
  evaluateFefoBatchEligibility,
} from './batchQualityGovernance.ts';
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
  'postsstockreceipt',
  'executeswriteoff',
  'issuerefund',
  'issuesrefund',
  'issuecreditnote',
  'issuescreditnote',
  'executesuppliersettlement',
  'executesupplierfinancialsettlement',
  'makestockpickable',
  'consumereservation',
  'mutatereservation',
  'allowsaireturnmutations',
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

const QUANTITY_KEYS: readonly (keyof ReturnQuantityAccountingRef)[] = Object.freeze([
  'expectedQtyScaled',
  'previouslyReceivedQtyScaled',
  'physicallyReceivedQtyScaled',
  'inspectedQtyScaled',
  'acceptedQtyScaled',
  'rejectedQtyScaled',
  'discrepantQtyScaled',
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

function isValidBoundedText(raw: unknown, maxLen = MAX_RETURN_REASON_LENGTH): raw is string {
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
    if (n < 0n || n > MAX_INVENTORY_SCALED_QUANTITY) return null;
    return n;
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
  readonly tenantContext: ReturnReceiptAndInspectionRequest['tenantContext'];
  readonly principal: ReturnReceiptAndInspectionRequest['principal'];
  readonly targetTenantId: ReturnReceiptAndInspectionRequest['targetTenantId'];
  readonly warehouseAccessGrant: ReturnReceiptAndInspectionRequest['warehouseAccessGrant'];
  readonly warehouseIds: readonly string[];
  readonly requiredPermissions: readonly PermissionCode[];
}): { readonly ok: true } | { readonly ok: false; readonly code: ReturnGovErrorCode; readonly reason: string } {
  const tc = params.tenantContext;
  if (
    !tc ||
    tc.source !== 'auth_token' ||
    tc.isolationMode !== 'strict_row_scoped' ||
    !isValidStrictId(tc.tenantId)
  ) {
    return {
      ok: false,
      code: ReturnGovErrorCode.UnverifiedTenantContext,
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
      code: ReturnGovErrorCode.CrossTenantDenied,
      reason: 'Cross-tenant return workflow operation denied.',
    };
  }
  if (params.principal.actorKind === ActorKind.AiAgent) {
    return {
      ok: false,
      code: ReturnGovErrorCode.AiMutationForbidden,
      reason: 'AI actors are permanently prohibited from mutating returns or authorizing dispositions (NO_AI).',
    };
  }
  const allowed = params.requiredPermissions.some(
    (perm) =>
      evaluateGovernanceGuard({
        principal: params.principal,
        targetTenantId: tc.tenantId,
        requiredPermission: perm,
        isStateMutating: true,
      }).allowed,
  );
  if (!allowed) {
    return {
      ok: false,
      code: ReturnGovErrorCode.PermissionDenied,
      reason: `Actor lacks required permission (${params.requiredPermissions.join(' | ')}).`,
    };
  }

  const grant = params.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return {
      ok: false,
      code: ReturnGovErrorCode.UpstreamAuthUnavailable,
      reason: 'Upstream server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
    };
  }
  if (grant.tenantId !== tc.tenantId) {
    return { ok: false, code: ReturnGovErrorCode.CrossTenantDenied, reason: 'WarehouseAccessGrant tenant mismatch.' };
  }
  const allowedWh = new Set<string>(grant.allowedWarehouseIds);
  for (const wh of params.warehouseIds) {
    if (!isValidStrictId(wh)) {
      return { ok: false, code: ReturnGovErrorCode.MalformedInput, reason: `Invalid warehouseId "${String(wh)}".` };
    }
    if (!allowedWh.has(wh)) {
      return {
        ok: false,
        code: ReturnGovErrorCode.WarehouseAccessDenied,
        reason: `Actor is not authorized for warehouse "${wh}".`,
      };
    }
  }
  return { ok: true };
}

function validateCanonicalBinding(
  binding: ReturnCanonicalBindingRef | null | undefined,
): string | null {
  if (!binding) return 'ReturnCanonicalBindingRef is required.';
  if (
    !isValidStrictId(binding.partyId) ||
    !isValidStrictId(binding.productId) ||
    !isValidStrictId(binding.baseUnitId)
  ) {
    return 'Canonical partyId, productId, and baseUnitId are required.';
  }
  if (binding.flowKind === 'customer_return') {
    if (!isValidStrictId(binding.customerId)) {
      return 'Customer return requires canonical P5 customerId.';
    }
    if (!isValidStrictId(binding.salesOrderId) && !isValidStrictId(binding.salesReturnId)) {
      return 'Customer return requires an original P6 salesOrderId or salesReturnId reference.';
    }
  } else if (binding.flowKind === 'supplier_return') {
    if (!isValidStrictId(binding.supplierId)) {
      return 'Supplier return requires canonical P5/catalogue supplierId.';
    }
    if (!isValidStrictId(binding.purchaseOrderId) && !isValidStrictId(binding.goodsReceiptId)) {
      return 'Supplier return requires an original P4 purchaseOrderId or goodsReceiptId reference.';
    }
  } else {
    return `Unknown return flowKind "${String((binding as { flowKind?: unknown }).flowKind)}".`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Exact Scaled Quantity Conservation & Anti-Double-Counting
// ---------------------------------------------------------------------------

export interface ReturnQuantityValidationResult {
  readonly valid: boolean;
  readonly code: ReturnGovErrorCode | null;
  readonly reason: string | null;
  readonly parsed: {
    readonly expected: bigint;
    readonly previouslyReceived: bigint;
    readonly physicallyReceived: bigint;
    readonly inspected: bigint;
    readonly accepted: bigint;
    readonly rejected: bigint;
    readonly discrepant: bigint;
    readonly uninspected: bigint;
    readonly remainingExpected: bigint;
  } | null;
}

/**
 * Enforces exact `BigInt` quantity conservation (`QUANTITY_SCALE = 1000`):
 * - `expected > 0`
 * - `previouslyReceived + physicallyReceived <= expected`
 * - `inspected <= physicallyReceived`
 * - `accepted + rejected + discrepant === inspected`
 * - `uninspected = physicallyReceived - inspected` (strictly non-pickable)
 */
export function validateReturnQuantityConservation(
  raw: unknown,
): ReturnQuantityValidationResult {
  const scan = scanUntrustedInput(raw);
  if (!scan.ok) {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.HostileInput,
      reason: scan.reason ?? 'Hostile input.',
      parsed: null,
    });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.MalformedInput,
      reason: 'quantities must be a plain object.',
      parsed: null,
    });
  }
  const rec = raw as Record<string, unknown>;
  for (const key of Reflect.ownKeys(rec)) {
    if (typeof key !== 'string' || !(QUANTITY_KEYS as readonly string[]).includes(key)) {
      return deepFreeze({
        valid: false,
        code: ReturnGovErrorCode.MalformedInput,
        reason: `Unexpected key "${String(key)}" in quantities.`,
        parsed: null,
      });
    }
  }
  if (typeof rec.overlapFlagDetected !== 'boolean') {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.MalformedInput,
      reason: 'overlapFlagDetected must be a boolean.',
      parsed: null,
    });
  }
  if (rec.overlapFlagDetected) {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.BucketDoubleCount,
      reason: 'Overlap detected across return quantity buckets (double-counting rejected).',
      parsed: null,
    });
  }

  const expected = parseNonNegBigInt(rec.expectedQtyScaled);
  const previouslyReceived = parseNonNegBigInt(rec.previouslyReceivedQtyScaled);
  const physicallyReceived = parseNonNegBigInt(rec.physicallyReceivedQtyScaled);
  const inspected = parseNonNegBigInt(rec.inspectedQtyScaled);
  const accepted = parseNonNegBigInt(rec.acceptedQtyScaled);
  const rejected = parseNonNegBigInt(rec.rejectedQtyScaled);
  const discrepant = parseNonNegBigInt(rec.discrepantQtyScaled);

  if (
    expected === null ||
    previouslyReceived === null ||
    physicallyReceived === null ||
    inspected === null ||
    accepted === null ||
    rejected === null ||
    discrepant === null
  ) {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.QuantityConservationViolation,
      reason: 'All return quantity fields must be non-negative integer strings within MAX_INVENTORY_SCALED_QUANTITY.',
      parsed: null,
    });
  }
  if (expected <= 0n) {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.QuantityConservationViolation,
      reason: 'expectedQtyScaled must be strictly positive.',
      parsed: null,
    });
  }
  if (previouslyReceived + physicallyReceived > expected) {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.QuantityConservationViolation,
      reason: `Total received (${previouslyReceived + physicallyReceived}) exceeds expected (${expected}).`,
      parsed: null,
    });
  }
  if (inspected > physicallyReceived) {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.QuantityConservationViolation,
      reason: `inspected (${inspected}) cannot exceed physicallyReceived (${physicallyReceived}).`,
      parsed: null,
    });
  }
  const outcomeSum = accepted + rejected + discrepant;
  if (outcomeSum !== inspected) {
    return deepFreeze({
      valid: false,
      code: ReturnGovErrorCode.QuantityConservationViolation,
      reason: `accepted(${accepted}) + rejected(${rejected}) + discrepant(${discrepant}) = ${outcomeSum} !== inspected(${inspected}).`,
      parsed: null,
    });
  }

  return deepFreeze({
    valid: true,
    code: null,
    reason: null,
    parsed: {
      expected,
      previouslyReceived,
      physicallyReceived,
      inspected,
      accepted,
      rejected,
      discrepant,
      uninspected: physicallyReceived - inspected,
      remainingExpected: expected - previouslyReceived - physicallyReceived,
    },
  });
}

// ---------------------------------------------------------------------------
// 2. Returned Stock Pickability Guard & Financial Authority Separation
// ---------------------------------------------------------------------------

/**
 * Guarantees returned, uninspected, quarantined, damaged, expired, recalled,
 * or rejected stock can NEVER automatically become pickable in P7.
 */
export function evaluateReturnedStockPickability(params: {
  readonly classification: ReturnStockClassification;
  readonly uninspectedQtyScaled: string;
  readonly batchLifecycleStatus: BatchLifecycleStatus | null;
  readonly referenceBusinessDateIso: string;
  readonly expiryDate: string | null;
}): ReturnedStockPickabilityResult {
  const reasons: string[] = [];
  const uninspected = parseNonNegBigInt(params.uninspectedQtyScaled);
  if (uninspected === null || uninspected > 0n) {
    reasons.push('UNINSPECTED_RETURN_STOCK_NON_PICKABLE');
    return deepFreeze({
      pickable: false,
      code: ReturnGovErrorCode.UninspectedPickableForbidden,
      reasons,
    });
  }
  if (params.classification === 'quarantine') {
    reasons.push('QUARANTINED_RETURN_STOCK_NON_PICKABLE');
    return deepFreeze({
      pickable: false,
      code: ReturnGovErrorCode.QuarantinedPickableForbidden,
      reasons,
    });
  }
  if (params.classification !== 'saleable') {
    reasons.push(`CLASSIFICATION_NON_PICKABLE:${params.classification}`);
    return deepFreeze({
      pickable: false,
      code: ReturnGovErrorCode.QuarantinedPickableForbidden,
      reasons,
    });
  }

  const fefo = evaluateFefoBatchEligibility({
    batchLifecycleStatus: params.batchLifecycleStatus ?? BatchLifecycleStatus.Quarantined,
    condition: 'saleable_active',
    referenceBusinessDateIso: params.referenceBusinessDateIso,
    expiryDate: params.expiryDate,
  });
  if (!fefo.pickable) {
    reasons.push(...fefo.reasons);
    return deepFreeze({
      pickable: false,
      code: ReturnGovErrorCode.QuarantinedPickableForbidden,
      reasons,
    });
  }

  // Even inspected saleable returns remain blocked until P6-OD-07 and posting gate clear
  reasons.push('PENDING_P6_OD_07_AND_WAREHOUSE_POSTING_DISABLED');
  return deepFreeze({
    pickable: false,
    code: ReturnGovErrorCode.PolicyGateBlocked,
    reasons,
  });
}

/**
 * Permanently prohibits P7 warehouse workflows from issuing refunds,
 * credit notes, or supplier financial settlements.
 */
export function rejectFinancialMutationInWarehouse(
  action: ForbiddenFinancialActionKind,
): FinancialMutationGuardResult {
  return deepFreeze({
    allowed: false,
    code: ReturnGovErrorCode.FinancialMutationForbidden,
    action,
    owningAuthority:
      action === 'supplier_settlement'
        ? 'Finance_Settlement_Authority'
        : 'P6_SalesOrderManagement',
    reason: `P7 warehouse governance cannot execute "${action}". Financial settlements remain outside warehouse authority.`,
  });
}

// ---------------------------------------------------------------------------
// 3. Durable Idempotency Gate
// ---------------------------------------------------------------------------

export async function checkReturnIdempotency(params: {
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
        ? ReturnGovErrorCode.PersistenceUnavailable
        : decision.reconciliationRequired
          ? ReturnGovErrorCode.ReconciliationRequired
          : decision.allowExecution
            ? null
            : ReturnGovErrorCode.IdempotencyBlocked,
    reason: decision.reason,
    reconciliationRequired: decision.reconciliationRequired,
    durableIdempotency: port.durable,
    kind: decision.kind,
  });
}

// ---------------------------------------------------------------------------
// 4. Return Receipt & Inspection Workflow Evaluator
// ---------------------------------------------------------------------------

export async function evaluateReturnReceiptAndInspection(
  request: ReturnReceiptAndInspectionRequest,
  existingOfflineSubmissionIds: readonly string[] = [],
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<ReturnReceiptAndInspectionDecision> {
  const deny = (
    code: ReturnGovErrorCode,
    reason: string,
    durableIdempotency = false,
    reconciliationRequired = false,
  ): ReturnReceiptAndInspectionDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      sessionId: (request?.sessionId ?? 'unknown') as ReturnReceiptAndInspectionRequest['sessionId'],
      returnLineId: (request?.returnLineId ?? 'unknown') as ReturnReceiptAndInspectionRequest['returnLineId'],
      flowKind: request?.binding?.flowKind ?? 'customer_return',
      resultingStatus: 'discrepancy',
      uninspectedQtyScaled: '0',
      remainingExpectedQtyScaled: '0',
      quarantinedQtyScaled: '0',
      durableIdempotency,
      reconciliationRequired,
      blindRetryPermitted: false,
      makesStockPickable: false,
      postsStockReceipt: false,
      issuesRefund: false,
      issuesCreditNote: false,
      executesSupplierFinancialSettlement: false,
      mutatesReservations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(ReturnGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(ReturnGovErrorCode.ForgedClientClaim, forged);

  if (request.priorAttemptAmbiguous === true) {
    return deny(
      ReturnGovErrorCode.ReconciliationRequired,
      'Prior return submission outcome is ambiguous; blind retry is forbidden until reconciliation completes.',
      idempotencyPort.durable,
      true,
    );
  }

  if (
    !isValidStrictId(request.sessionId) ||
    !isValidStrictId(request.returnLineId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.receivedByActorId) ||
    !isValidIsoUtc(request.occurredAtUtc) ||
    (request.notes !== null && !isValidBoundedText(request.notes))
  ) {
    return deny(ReturnGovErrorCode.MalformedInput, 'Invalid return session/line identifiers, actor, timestamp, or notes.');
  }

  if (request.isOfflineCaptured) {
    if (!isValidStrictId(request.offlineSubmissionId)) {
      return deny(
        ReturnGovErrorCode.MalformedInput,
        'Offline-captured return submission requires a valid offlineSubmissionId for replay protection.',
      );
    }
    if (existingOfflineSubmissionIds.includes(request.offlineSubmissionId)) {
      return deny(
        ReturnGovErrorCode.DuplicateOfflineReplay,
        `Duplicate offlineSubmissionId "${request.offlineSubmissionId}" replay rejected.`,
      );
    }
  }

  const whIds = [request.destinationWarehouseId];
  if (request.sourceWarehouseId !== null) whIds.push(request.sourceWarehouseId);

  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseIds: whIds,
    requiredPermissions: [WAREHOUSE_PERMISSIONS.UPDATE, INVENTORY_PERMISSIONS.WRITE],
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  const bindingErr = validateCanonicalBinding(request.binding);
  if (bindingErr !== null) return deny(ReturnGovErrorCode.InvalidPartyOrTransactionBinding, bindingErr);

  const qtyRes = validateReturnQuantityConservation(request.quantities);
  if (!qtyRes.valid || !qtyRes.parsed) {
    return deny(qtyRes.code ?? ReturnGovErrorCode.QuantityConservationViolation, qtyRes.reason ?? 'Invalid return quantities.');
  }

  if (
    !Array.isArray(request.inspectionOutcomes) ||
    request.inspectionOutcomes.length > MAX_RETURN_INSPECTION_OUTCOMES
  ) {
    return deny(ReturnGovErrorCode.MalformedInput, `inspectionOutcomes must be an array with <= ${MAX_RETURN_INSPECTION_OUTCOMES} entries.`);
  }

  let outcomesSum = 0n;
  let quarantinedSum = 0n;
  let hasDiscrepancyClass = qtyRes.parsed.discrepant > 0n;
  const seenInspIds = new Set<string>();

  for (const outcome of request.inspectionOutcomes) {
    if (
      !outcome ||
      !isValidStrictId(outcome.inspectionId) ||
      !isValidStrictId(outcome.inspectedByActorId) ||
      !isValidIsoUtc(outcome.inspectedAtUtc) ||
      !isValidBoundedText(outcome.findingsSummary) ||
      !isValidStrictId(outcome.evidenceRefId)
    ) {
      return deny(ReturnGovErrorCode.MissingInspectionEvidence, 'Every inspection outcome requires valid actor, timestamp, findings, and evidenceRefId.');
    }
    if (seenInspIds.has(outcome.inspectionId)) {
      return deny(ReturnGovErrorCode.MalformedInput, `Duplicate inspectionId "${outcome.inspectionId}".`);
    }
    seenInspIds.add(outcome.inspectionId);

    if (request.requireInspectionSod && outcome.inspectedByActorId === request.receivedByActorId) {
      return deny(
        ReturnGovErrorCode.SodViolation,
        'SoD violation: return inspector must differ from receivedByActorId.',
      );
    }

    const q = parseNonNegBigInt(outcome.quantityScaled);
    if (q === null || q <= 0n) {
      return deny(ReturnGovErrorCode.QuantityConservationViolation, 'Inspection outcome quantityScaled must be strictly positive.');
    }
    outcomesSum += q;

    const loc = outcome.destinationLocation;
    if (
      !loc ||
      loc.identity.tenantId !== request.targetTenantId ||
      loc.identity.warehouseId !== request.destinationWarehouseId ||
      loc.lifecycle.status !== WarehouseLocationStatus.Active ||
      loc.identity.type === WarehouseLocationType.Group
    ) {
      return deny(
        ReturnGovErrorCode.LocationIneligible,
        'Inspection destination location must be Active, non-Group, and inside the authorized tenant/warehouse.',
      );
    }
    if (
      (outcome.classification === 'quarantine' ||
        outcome.classification === 'damaged' ||
        outcome.classification === 'expired' ||
        outcome.classification === 'recalled') &&
      loc.identity.type !== WarehouseLocationType.Quarantine
    ) {
      return deny(
        ReturnGovErrorCode.LocationIneligible,
        `Classification "${outcome.classification}" requires an Active WarehouseLocationType.Quarantine location.`,
      );
    }

    // P7.13 expiry integration: never allow Expired / unknown_expiry / invalid_date to be marked 'saleable'
    const expCheck = classifyBatchExpiryDeterministic({
      referenceBusinessDateIso: outcome.referenceBusinessDateIso,
      expiryDate: outcome.expiryDate,
      nearExpiryThresholdDaysPolicy: null,
      policyApprovedByOwner: false,
    });
    if (
      outcome.classification === 'saleable' &&
      (expCheck.status === ExpiryClassification.Expired ||
        expCheck.status === 'unknown_expiry' ||
        expCheck.status === 'invalid_date')
    ) {
      return deny(
        ReturnGovErrorCode.ExpiryClassificationMismatch,
        `Cannot classify batch as "saleable" when expiry status is "${expCheck.status}" (P7.13 guard).`,
      );
    }

    if (outcome.classification !== 'saleable') {
      quarantinedSum += q;
      if (outcome.classification === 'damaged' || outcome.classification === 'expired' || outcome.classification === 'recalled' || outcome.classification === 'rejected') {
        hasDiscrepancyClass = true;
      }
    }
  }

  if (outcomesSum !== qtyRes.parsed.inspected) {
    return deny(
      ReturnGovErrorCode.QuantityConservationViolation,
      `Sum of inspection outcome quantities (${outcomesSum}) !== inspectedQtyScaled (${qtyRes.parsed.inspected}).`,
    );
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.return.receive_inspect', {
    sessionId: request.sessionId,
    returnLineId: request.returnLineId,
    offlineSubmissionId: request.offlineSubmissionId,
    flowKind: request.binding.flowKind,
    partyId: request.binding.partyId,
    productId: request.binding.productId,
    physicallyReceivedQtyScaled: request.quantities.physicallyReceivedQtyScaled,
    inspectedQtyScaled: request.quantities.inspectedQtyScaled,
  });
  if (!fp.ok) return deny(ReturnGovErrorCode.HostileInput, fp.reason);

  const idem = await checkReturnIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.return.receive_inspect',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return deny(
      idem.code ?? ReturnGovErrorCode.IdempotencyBlocked,
      idem.reason,
      idem.durableIdempotency,
      idem.reconciliationRequired,
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(
      ReturnGovErrorCode.PersistenceUnavailable,
      'Return receipt/inspection requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
    );
  }

  let resultingStatus: ReturnSessionStatus;
  if (qtyRes.parsed.uninspected > 0n && qtyRes.parsed.inspected === 0n) {
    resultingStatus = 'received_uninspected';
  } else if (hasDiscrepancyClass) {
    resultingStatus = 'discrepancy';
  } else if (qtyRes.parsed.remainingExpected > 0n) {
    resultingStatus = 'partially_received';
  } else if (qtyRes.parsed.uninspected > 0n) {
    resultingStatus = 'inspecting';
  } else {
    resultingStatus = 'inspected_pending_disposition';
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Return receipt and inspection evidence accepted (zero stock posting, zero financial mutation, not pickable).',
    sessionId: request.sessionId,
    returnLineId: request.returnLineId,
    flowKind: request.binding.flowKind,
    resultingStatus,
    uninspectedQtyScaled: qtyRes.parsed.uninspected.toString(),
    remainingExpectedQtyScaled: qtyRes.parsed.remainingExpected.toString(),
    quarantinedQtyScaled: quarantinedSum.toString(),
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    blindRetryPermitted: false,
    makesStockPickable: false,
    postsStockReceipt: false,
    issuesRefund: false,
    issuesCreditNote: false,
    executesSupplierFinancialSettlement: false,
    mutatesReservations: false,
    warehousePostingEnabled: false,
  });
}

// ---------------------------------------------------------------------------
// 5. Non-Posting Return Disposition Proposal (P3.3 Reference Only, NO_AI)
// ---------------------------------------------------------------------------

export async function evaluateReturnDispositionProposal(
  request: ReturnDispositionProposalRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
): Promise<ReturnDispositionProposalDecision> {
  const deny = (
    code: ReturnGovErrorCode,
    reason: string,
    durableIdempotency = false,
    reconciliationRequired = false,
  ): ReturnDispositionProposalDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      proposalId: (request?.proposalId ?? 'unknown') as ReturnDispositionProposalRequest['proposalId'],
      sessionId: (request?.sessionId ?? 'unknown') as ReturnDispositionProposalRequest['sessionId'],
      authorityTarget: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
      referenceType: InventoryReferenceType.Return,
      action: request?.action ?? 'hold_quarantine',
      proposedQtyScaled: request?.proposedQtyScaled ?? '0',
      postingStatus: 'rejected',
      durableIdempotency,
      reconciliationRequired,
      blindRetryPermitted: false,
      postsStockReceipt: false,
      executesWriteOff: false,
      issuesRefund: false,
      issuesCreditNote: false,
      executesSupplierFinancialSettlement: false,
      mutatesReservations: false,
      allowsAiReturnMutations: false,
      warehousePostingEnabled: false,
    });

  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) return deny(ReturnGovErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.');
  const forged = scanForForgedOverrides(request);
  if (forged !== null) return deny(ReturnGovErrorCode.ForgedClientClaim, forged);

  if (request.priorAttemptAmbiguous === true) {
    return deny(
      ReturnGovErrorCode.ReconciliationRequired,
      'Prior disposition proposal outcome is ambiguous; blind retry is forbidden until reconciliation completes.',
      idempotencyPort.durable,
      true,
    );
  }

  if (
    !isValidStrictId(request.proposalId) ||
    !isValidStrictId(request.sessionId) ||
    !isValidStrictId(request.returnLineId) ||
    !isValidStrictId(request.idempotencyKey) ||
    !isValidStrictId(request.operationId) ||
    !isValidStrictId(request.inspectionId) ||
    !isValidStrictId(request.inspectorActorId) ||
    !isValidStrictId(request.initiatorActorId) ||
    !isValidIsoUtc(request.occurredAtUtc) ||
    !isValidBoundedText(request.reason)
  ) {
    return deny(ReturnGovErrorCode.MalformedInput, 'Invalid return disposition proposal identifiers, timestamp, or reason.');
  }

  const requiredPermissions: readonly PermissionCode[] =
    request.action === 'restock_to_saleable'
      ? [BATCH_PERMISSIONS.RELEASE_QUARANTINE, INVENTORY_PERMISSIONS.ADJUST]
      : request.action === 'hold_quarantine'
        ? [BATCH_PERMISSIONS.QUARANTINE]
        : [BATCH_PERMISSIONS.BLOCK, INVENTORY_PERMISSIONS.ADJUST];

  const auth = checkAuthAndWarehouses({
    tenantContext: request.tenantContext,
    principal: request.principal,
    targetTenantId: request.targetTenantId,
    warehouseAccessGrant: request.warehouseAccessGrant,
    warehouseIds: [request.warehouseId],
    requiredPermissions,
  });
  if (!auth.ok) return deny(auth.code, auth.reason);

  const bindingErr = validateCanonicalBinding(request.binding);
  if (bindingErr !== null) return deny(ReturnGovErrorCode.InvalidPartyOrTransactionBinding, bindingErr);

  const approverId = request.principal.actorId;
  if (approverId === request.initiatorActorId || approverId === request.inspectorActorId) {
    return deny(
      ReturnGovErrorCode.SodViolation,
      'SoD violation: disposition approver must differ from both inspector and initiator.',
    );
  }
  if (!isValidStrictId(request.approvalRefId)) {
    return deny(
      ReturnGovErrorCode.MissingApprovalEvidence,
      'Return disposition proposal requires a valid approvalRefId.',
    );
  }

  const qty = parseNonNegBigInt(request.proposedQtyScaled);
  if (qty === null || qty <= 0n) {
    return deny(ReturnGovErrorCode.QuantityConservationViolation, 'proposedQtyScaled must be strictly positive.');
  }

  // Unresolved policy gates (fail closed)
  if (request.action === 'restock_to_saleable') {
    return deny(
      ReturnGovErrorCode.PolicyGateBlocked,
      'Restock-to-saleable disposition is blocked pending unresolved P6-OD-07_return_and_quarantine_release.',
    );
  }
  if (request.action === 'destroy_write_off' && !request.ownerWriteOffPolicyApproved) {
    return deny(
      ReturnGovErrorCode.PolicyGateBlocked,
      'Destroy/write-off proposal is blocked pending owner write-off policy approval.',
    );
  }
  if (request.action === 'return_to_supplier_dispatch' && !request.ownerSupplierReturnPolicyApproved) {
    return deny(
      ReturnGovErrorCode.PolicyGateBlocked,
      'Supplier return dispatch proposal is blocked pending unresolved supplier_return_claim_and_settlement_policy.',
    );
  }

  const fp = computeCanonicalRequestFingerprintSha256('warehouse.return.propose_disposition', {
    proposalId: request.proposalId,
    sessionId: request.sessionId,
    returnLineId: request.returnLineId,
    action: request.action,
    proposedQtyScaled: request.proposedQtyScaled,
  });
  if (!fp.ok) return deny(ReturnGovErrorCode.HostileInput, fp.reason);

  const idem = await checkReturnIdempotency({
    tenantId: request.targetTenantId,
    operationType: 'warehouse.return.propose_disposition',
    idempotencyKey: request.idempotencyKey,
    requestHashSha256: fp.digestSha256,
    port: idempotencyPort,
  });
  if (!idem.allowed) {
    return deny(
      idem.code ?? ReturnGovErrorCode.IdempotencyBlocked,
      idem.reason,
      idem.durableIdempotency,
      idem.reconciliationRequired,
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(
      ReturnGovErrorCode.PersistenceUnavailable,
      'Return disposition proposal requires a durable, cross-process safe idempotency store (RC-IDEM-01 / RC-DB-01).',
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Non-posting return disposition proposal generated for P3.3 StockLedgerService review (WAREHOUSE_POSTING_DISABLED; zero stock or financial mutation).',
    proposalId: request.proposalId,
    sessionId: request.sessionId,
    authorityTarget: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
    referenceType: InventoryReferenceType.Return,
    action: request.action,
    proposedQtyScaled: request.proposedQtyScaled,
    postingStatus: 'blocked_warehouse_posting_disabled',
    durableIdempotency: idem.durableIdempotency,
    reconciliationRequired: false,
    blindRetryPermitted: false,
    postsStockReceipt: false,
    executesWriteOff: false,
    issuesRefund: false,
    issuesCreditNote: false,
    executesSupplierFinancialSettlement: false,
    mutatesReservations: false,
    allowsAiReturnMutations: false,
    warehousePostingEnabled: false,
  });
}

export function inspectReturnGovernanceReadiness(): ReturnGovReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_RETURN_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_RETURN_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_RETURN_POLICY_DECISIONS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
  });
}
