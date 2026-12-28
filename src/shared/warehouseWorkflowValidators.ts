/**
 * P7.06 — Deterministic Validators, Cross-Domain Invariants & State-Machine
 * Evaluators for Warehouse Operational Workflows.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - Descriptor-first hostile-input scanning (`Reflect.ownKeys`, prototype
 *   pollution rejection, getter/setter rejection, Symbol-key rejection,
 *   active-path `WeakSet` cycle detection permitting shared acyclic DAG objects).
 * - Deeply frozen outputs; zero mutation of caller inputs.
 * - Zero stock quantity changes, zero reservation mutations, zero sales-demand
 *   modifications. `WAREHOUSE_POSTING_DISABLED` & unresolved policy gates fail closed.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { ActorKind, evaluateGovernanceGuard } from './security.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';
import {
  CountInspectionWorkflowStatus,
  MAX_EVIDENCE_KEYS,
  MAX_ID_LENGTH,
  MAX_REASON_LENGTH,
  PACK_STAGING_TERMINALS,
  PACK_STAGING_TRANSITIONS,
  PICK_WORKFLOW_TERMINALS,
  PICK_WORKFLOW_TRANSITIONS,
  PUTAWAY_WORKFLOW_TERMINALS,
  PUTAWAY_WORKFLOW_TRANSITIONS,
  PackStagingWorkflowStatus,
  PickWorkflowStatus,
  PutawayWorkflowStatus,
  RECEIVING_WORKFLOW_TERMINALS,
  RECEIVING_WORKFLOW_TRANSITIONS,
  ReceivingWorkflowStatus,
  TRANSFER_WORKFLOW_TERMINALS,
  TRANSFER_WORKFLOW_TRANSITIONS,
  TransferWorkflowStatus,
  WAREHOUSE_TASK_TERMINALS,
  WAREHOUSE_TASK_TRANSITIONS,
  WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
  WarehouseTaskKind,
  WarehouseTaskStatus,
  WarehouseWorkflowErrorCode,
  type WarehouseQuantitySubsetRef,
  type WarehouseWorkflowCommandEnvelope,
  type WarehouseWorkflowDomain,
  type WarehouseWorkflowRef,
  type WorkflowTransitionEvaluation,
  type WorkflowTransitionRequest,
  type WorkflowTransitionRule,
} from './warehouseWorkflowContracts.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_SHA256_PATTERN = /^[a-f0-9]{64}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const UNSIGNED_INT_PATTERN = /^\d+$/;
const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 10_000;

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const FORBIDDEN_COMMAND_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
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
]);

const NON_CLAIM_FALSE_KEYS = [
  'changesStockQuantities',
  'mutatesReservations',
  'modifiesSalesDemand',
  'isInventoryLedger',
  'isReservationAuthority',
  'isPersisted',
  'enablesWarehousePosting',
] as const;

const BASE_REF_KEYS = [
  'contractVersion',
  'domainId',
  'aiAuthorityLevel',
  ...NON_CLAIM_FALSE_KEYS,
  'soleStockAuthority',
  'soleReservationAuthority',
  'soleSalesDemandAuthority',
  'tenantId',
  'warehouseId',
  'version',
  'createdAtUtc',
  'updatedAtUtc',
  'kind',
] as const;

const REF_ALLOWED_KEYS: Readonly<Record<WarehouseWorkflowRef['kind'], ReadonlySet<string>>> =
  Object.freeze({
    warehouse_task: new Set([
      ...BASE_REF_KEYS,
      'taskId',
      'taskKind',
      'status',
      'assigneeActorId',
      'locationId',
      'relatedSalesOrderId',
      'relatedReceivingSessionId',
      'relatedTransferId',
    ]),
    receiving: new Set([
      ...BASE_REF_KEYS,
      'receivingSessionId',
      'status',
      'receivingLocationId',
      'productId',
      'batchId',
    ]),
    putaway: new Set([
      ...BASE_REF_KEYS,
      'putawayId',
      'status',
      'receivingSessionId',
      'sourceLocationId',
      'targetLocationId',
      'handlingUnitId',
    ]),
    picking: new Set([
      ...BASE_REF_KEYS,
      'pickId',
      'status',
      'salesOrderId',
      'reservationId',
      'productId',
      'batchId',
      'locationId',
    ]),
    packing_staging: new Set([
      ...BASE_REF_KEYS,
      'packStagingId',
      'status',
      'pickId',
      'salesOrderId',
      'reservationId',
      'stagingLocationId',
      'handlingUnitId',
    ]),
    transfer: new Set([
      ...BASE_REF_KEYS,
      'transferId',
      'status',
      'sourceWarehouseId',
      'destinationWarehouseId',
    ]),
    count_inspection: new Set([
      ...BASE_REF_KEYS,
      'countId',
      'status',
      'locationId',
      'productId',
      'batchId',
      'blindCount',
    ]),
  });

const COMMAND_KEYS = new Set([
  'contractVersion',
  'operationId',
  'idempotencyKey',
  'requestHashSha256',
  'expectedVersion',
  'occurredAtUtc',
  'evidence',
]);

const EVIDENCE_KEYS = new Set(['evidenceKeys', 'reason', 'approvalRefId', 'initiatorActorId']);
const SUBSET_KEYS = new Set(['reservedScaled', 'allocatedScaled', 'pickedOrStagedScaled']);

const VALID_TASK_KINDS = new Set<string>(Object.values(WarehouseTaskKind));
const VALID_TASK_STATUSES = new Set<string>(Object.values(WarehouseTaskStatus));
const VALID_RECEIVING_STATUSES = new Set<string>(Object.values(ReceivingWorkflowStatus));
const VALID_PUTAWAY_STATUSES = new Set<string>(Object.values(PutawayWorkflowStatus));
const VALID_PICK_STATUSES = new Set<string>(Object.values(PickWorkflowStatus));
const VALID_PACK_STATUSES = new Set<string>(Object.values(PackStagingWorkflowStatus));
const VALID_TRANSFER_STATUSES = new Set<string>(Object.values(TransferWorkflowStatus));
const VALID_COUNT_STATUSES = new Set<string>(Object.values(CountInspectionWorkflowStatus));

interface MachineSpec {
  readonly states: ReadonlySet<string>;
  readonly terminals: ReadonlySet<string>;
  readonly transitions: readonly WorkflowTransitionRule<string>[];
}

const STATE_MACHINES: Readonly<Record<WarehouseWorkflowDomain, MachineSpec>> = Object.freeze({
  warehouse_task: {
    states: VALID_TASK_STATUSES,
    terminals: WAREHOUSE_TASK_TERMINALS as ReadonlySet<string>,
    transitions: WAREHOUSE_TASK_TRANSITIONS as readonly WorkflowTransitionRule<string>[],
  },
  receiving: {
    states: VALID_RECEIVING_STATUSES,
    terminals: RECEIVING_WORKFLOW_TERMINALS as ReadonlySet<string>,
    transitions: RECEIVING_WORKFLOW_TRANSITIONS as readonly WorkflowTransitionRule<string>[],
  },
  putaway: {
    states: VALID_PUTAWAY_STATUSES,
    terminals: PUTAWAY_WORKFLOW_TERMINALS as ReadonlySet<string>,
    transitions: PUTAWAY_WORKFLOW_TRANSITIONS as readonly WorkflowTransitionRule<string>[],
  },
  picking: {
    states: VALID_PICK_STATUSES,
    terminals: PICK_WORKFLOW_TERMINALS as ReadonlySet<string>,
    transitions: PICK_WORKFLOW_TRANSITIONS as readonly WorkflowTransitionRule<string>[],
  },
  packing_staging: {
    states: VALID_PACK_STATUSES,
    terminals: PACK_STAGING_TERMINALS as ReadonlySet<string>,
    transitions: PACK_STAGING_TRANSITIONS as readonly WorkflowTransitionRule<string>[],
  },
  transfer: {
    states: VALID_TRANSFER_STATUSES,
    terminals: TRANSFER_WORKFLOW_TERMINALS as ReadonlySet<string>,
    transitions: TRANSFER_WORKFLOW_TRANSITIONS as readonly WorkflowTransitionRule<string>[],
  },
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidStrictId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_ID_LENGTH &&
    !CONTROL_CHAR_PATTERN.test(value) &&
    STRICT_ID_PATTERN.test(value)
  );
}

function isValidIsoUtc(value: unknown): value is string {
  return typeof value === 'string' && STRICT_ISO_UTC_PATTERN.test(value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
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

interface ScanOutcome {
  readonly ok: boolean;
  readonly code: WarehouseWorkflowErrorCode | null;
  readonly reason: string | null;
}

function scanHostile(
  root: unknown,
  forbiddenKeysLower: ReadonlySet<string> | null = null,
): ScanOutcome {
  const active = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, depth: number): ScanOutcome => {
    if (value === null || typeof value !== 'object') return { ok: true, code: null, reason: null };
    visited += 1;
    if (visited > MAX_SCAN_NODES || depth > MAX_SCAN_DEPTH) {
      return { ok: false, code: WarehouseWorkflowErrorCode.HostileInput, reason: 'Depth or node bound exceeded.' };
    }
    if (active.has(value as object)) {
      return { ok: false, code: WarehouseWorkflowErrorCode.HostileInput, reason: 'Circular reference rejected.' };
    }
    active.add(value as object);
    try {
      const proto = Object.getPrototypeOf(value);
      const isArr = Array.isArray(value);
      if (!isArr && proto !== Object.prototype && proto !== null) {
        return { ok: false, code: WarehouseWorkflowErrorCode.HostileInput, reason: 'Non-plain prototype rejected.' };
      }
      for (const key of Reflect.ownKeys(value as object)) {
        if (typeof key === 'symbol') {
          return { ok: false, code: WarehouseWorkflowErrorCode.HostileInput, reason: 'Symbol key rejected.' };
        }
        if (FORBIDDEN_PROTO_KEYS.has(key)) {
          return { ok: false, code: WarehouseWorkflowErrorCode.HostileInput, reason: `Forbidden key "${key}" rejected.` };
        }
        if (forbiddenKeysLower && forbiddenKeysLower.has(key.toLowerCase())) {
          return {
            ok: false,
            code: WarehouseWorkflowErrorCode.ForgedClientClaim,
            reason: `Disallowed client override key "${key}" rejected.`,
          };
        }
        const desc = Object.getOwnPropertyDescriptor(value as object, key);
        if (!desc || desc.get || desc.set) {
          return { ok: false, code: WarehouseWorkflowErrorCode.HostileInput, reason: `Accessor "${key}" rejected.` };
        }
        if (!isArr || (key !== 'length' && UNSIGNED_INT_PATTERN.test(key))) {
          const child = walk(desc.value, depth + 1);
          if (!child.ok) return child;
        }
      }
      return { ok: true, code: null, reason: null };
    } finally {
      active.delete(value as object);
    }
  };

  return walk(root, 0);
}

function hasUnknownKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Quantity Subset Anti-Double-Counting Invariant
// ---------------------------------------------------------------------------

export interface SimpleValidationResult<TValue> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly code: WarehouseWorkflowErrorCode | null;
  readonly reason: string | null;
}

/**
 * Enforces `reservedScaled >= allocatedScaled >= pickedOrStagedScaled >= 0`
 * using exact `BigInt` decimal strings (`QUANTITY_SCALE = 1000`). Prevents
 * treating allocated or picked/staged quantities as independent deductions
 * on top of reserved quantity.
 */
export function validateWarehouseQuantitySubsetInvariant(
  raw: unknown,
): SimpleValidationResult<WarehouseQuantitySubsetRef> {
  const scan = scanHostile(raw);
  if (!scan.ok) return deepFreeze({ valid: false, value: null, code: scan.code, reason: scan.reason });
  if (!isPlainObject(raw)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'quantitySubsets must be a plain object.' });
  }
  const unknown = hasUnknownKeys(raw, SUBSET_KEYS);
  if (unknown) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.UnknownField, reason: `Unknown field "${unknown}".` });
  }
  const r = raw.reservedScaled;
  const a = raw.allocatedScaled;
  const p = raw.pickedOrStagedScaled;
  if (
    typeof r !== 'string' || !UNSIGNED_INT_PATTERN.test(r) || r.length > 24 ||
    typeof a !== 'string' || !UNSIGNED_INT_PATTERN.test(a) || a.length > 24 ||
    typeof p !== 'string' || !UNSIGNED_INT_PATTERN.test(p) || p.length > 24
  ) {
    return deepFreeze({
      valid: false,
      value: null,
      code: WarehouseWorkflowErrorCode.MalformedInput,
      reason: 'Quantity subsets must be non-negative integer decimal strings (QUANTITY_SCALE=1000).',
    });
  }
  const reserved = BigInt(r);
  const allocated = BigInt(a);
  const pickedOrStaged = BigInt(p);
  if (allocated > reserved) {
    return deepFreeze({
      valid: false,
      value: null,
      code: WarehouseWorkflowErrorCode.DoubleCountViolation,
      reason: 'allocatedScaled cannot exceed reservedScaled (allocated is a subset of reserved).',
    });
  }
  if (pickedOrStaged > allocated) {
    return deepFreeze({
      valid: false,
      value: null,
      code: WarehouseWorkflowErrorCode.DoubleCountViolation,
      reason: 'pickedOrStagedScaled cannot exceed allocatedScaled (picked/staged is a subset of allocated).',
    });
  }
  return deepFreeze({
    valid: true,
    value: { reservedScaled: reserved.toString(), allocatedScaled: allocated.toString(), pickedOrStagedScaled: pickedOrStaged.toString() },
    code: null,
    reason: null,
  });
}

// ---------------------------------------------------------------------------
// 2. Workflow Reference Record Validator (All 7 Minimal Ref Kinds)
// ---------------------------------------------------------------------------

export function validateWarehouseWorkflowRecord(
  raw: unknown,
  expectedScope?: { readonly tenantId?: string; readonly warehouseId?: string },
): SimpleValidationResult<WarehouseWorkflowRef> {
  const scan = scanHostile(raw);
  if (!scan.ok) return deepFreeze({ valid: false, value: null, code: scan.code, reason: scan.reason });
  if (!isPlainObject(raw)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'Workflow record must be a plain object.' });
  }
  const kind = raw.kind;
  if (typeof kind !== 'string' || !(kind in REF_ALLOWED_KEYS)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'Unsupported workflow kind.' });
  }
  const allowed = REF_ALLOWED_KEYS[kind as WarehouseWorkflowRef['kind']];
  const unknown = hasUnknownKeys(raw, allowed);
  if (unknown) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.UnknownField, reason: `Unknown field "${unknown}" on "${kind}".` });
  }
  if (raw.contractVersion !== WAREHOUSE_WORKFLOW_CONTRACT_VERSION) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: `Expected contractVersion "${WAREHOUSE_WORKFLOW_CONTRACT_VERSION}".` });
  }
  if (raw.domainId !== DomainId.CoreDistribution) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.NonClaimViolated, reason: 'domainId must be core-distribution.' });
  }
  if (raw.aiAuthorityLevel !== AiAuthorityLevel.None) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.AiMutationForbidden, reason: 'aiAuthorityLevel must be none (NO_AI).' });
  }
  for (const flag of NON_CLAIM_FALSE_KEYS) {
    if (raw[flag] !== false) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.NonClaimViolated, reason: `${flag} must strictly be false.` });
    }
  }
  if (
    raw.soleStockAuthority !== WAREHOUSE_AUTHORITY_MAP.soleStockAuthority ||
    raw.soleReservationAuthority !== WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority ||
    raw.soleSalesDemandAuthority !== WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority
  ) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.NonClaimViolated, reason: 'Authoritative ownership pointers must match canonical authorities.' });
  }
  if (!isValidStrictId(raw.tenantId) || !isValidStrictId(raw.warehouseId)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'Invalid tenantId or warehouseId.' });
  }
  if (expectedScope?.tenantId && raw.tenantId !== expectedScope.tenantId) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.CrossTenantMismatch, reason: 'Record tenantId does not match expected tenant scope.' });
  }
  if (expectedScope?.warehouseId && raw.warehouseId !== expectedScope.warehouseId) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.WarehouseMismatch, reason: 'Record warehouseId does not match expected warehouse scope.' });
  }
  if (!isNonNegativeSafeInt(raw.version)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'version must be a non-negative safe integer.' });
  }
  if (!isValidIsoUtc(raw.createdAtUtc) || !isValidIsoUtc(raw.updatedAtUtc)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'Timestamps must be strict ISO-8601 UTC.' });
  }
  if ((raw.updatedAtUtc as string) < (raw.createdAtUtc as string)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'updatedAtUtc cannot precede createdAtUtc.' });
  }

  const checkOptionalId = (v: unknown): boolean => v === null || isValidStrictId(v);

  if (kind === 'warehouse_task') {
    if (
      !isValidStrictId(raw.taskId) ||
      typeof raw.taskKind !== 'string' || !VALID_TASK_KINDS.has(raw.taskKind) ||
      typeof raw.status !== 'string' || !VALID_TASK_STATUSES.has(raw.status) ||
      !checkOptionalId(raw.assigneeActorId) ||
      !checkOptionalId(raw.locationId) ||
      !checkOptionalId(raw.relatedSalesOrderId) ||
      !checkOptionalId(raw.relatedReceivingSessionId) ||
      !checkOptionalId(raw.relatedTransferId)
    ) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.InvalidState, reason: 'Invalid warehouse_task fields or status.' });
    }
  } else if (kind === 'receiving') {
    if (
      !isValidStrictId(raw.receivingSessionId) ||
      typeof raw.status !== 'string' || !VALID_RECEIVING_STATUSES.has(raw.status) ||
      !checkOptionalId(raw.receivingLocationId) ||
      !checkOptionalId(raw.productId) ||
      !checkOptionalId(raw.batchId)
    ) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.InvalidState, reason: 'Invalid receiving workflow fields or status.' });
    }
  } else if (kind === 'putaway') {
    if (
      !isValidStrictId(raw.putawayId) ||
      typeof raw.status !== 'string' || !VALID_PUTAWAY_STATUSES.has(raw.status) ||
      !checkOptionalId(raw.receivingSessionId) ||
      !checkOptionalId(raw.sourceLocationId) ||
      !isValidStrictId(raw.targetLocationId) ||
      !checkOptionalId(raw.handlingUnitId)
    ) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.InvalidState, reason: 'Invalid putaway workflow fields or status.' });
    }
  } else if (kind === 'picking') {
    if (
      !isValidStrictId(raw.pickId) ||
      typeof raw.status !== 'string' || !VALID_PICK_STATUSES.has(raw.status) ||
      !isValidStrictId(raw.salesOrderId) ||
      !isValidStrictId(raw.reservationId) ||
      !isValidStrictId(raw.productId) ||
      !checkOptionalId(raw.batchId) ||
      !checkOptionalId(raw.locationId)
    ) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.InvalidState, reason: 'Invalid picking workflow fields or status.' });
    }
  } else if (kind === 'packing_staging') {
    if (
      !isValidStrictId(raw.packStagingId) ||
      typeof raw.status !== 'string' || !VALID_PACK_STATUSES.has(raw.status) ||
      !isValidStrictId(raw.pickId) ||
      !isValidStrictId(raw.salesOrderId) ||
      !isValidStrictId(raw.reservationId) ||
      !checkOptionalId(raw.stagingLocationId) ||
      !checkOptionalId(raw.handlingUnitId)
    ) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.InvalidState, reason: 'Invalid packing_staging workflow fields or status.' });
    }
  } else if (kind === 'transfer') {
    if (
      !isValidStrictId(raw.transferId) ||
      typeof raw.status !== 'string' || !VALID_TRANSFER_STATUSES.has(raw.status) ||
      !isValidStrictId(raw.sourceWarehouseId) ||
      !isValidStrictId(raw.destinationWarehouseId)
    ) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.InvalidState, reason: 'Invalid transfer workflow fields or status.' });
    }
    if (raw.sourceWarehouseId === raw.destinationWarehouseId) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.WarehouseMismatch, reason: 'Transfer sourceWarehouseId and destinationWarehouseId must differ.' });
    }
    if (raw.warehouseId !== raw.sourceWarehouseId && raw.warehouseId !== raw.destinationWarehouseId) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.WarehouseMismatch, reason: 'Transfer warehouseId must match source or destination warehouse.' });
    }
  } else if (kind === 'count_inspection') {
    if (
      !isValidStrictId(raw.countId) ||
      typeof raw.status !== 'string' || !VALID_COUNT_STATUSES.has(raw.status) ||
      !checkOptionalId(raw.locationId) ||
      !checkOptionalId(raw.productId) ||
      !checkOptionalId(raw.batchId) ||
      typeof raw.blindCount !== 'boolean'
    ) {
      return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.InvalidState, reason: 'Invalid count_inspection workflow fields or status.' });
    }
  }

  return deepFreeze({
    valid: true,
    value: { ...(raw as unknown as WarehouseWorkflowRef) },
    code: null,
    reason: null,
  });
}

// ---------------------------------------------------------------------------
// 3. Command Envelope Validator
// ---------------------------------------------------------------------------

export function validateWarehouseCommandEnvelope(
  raw: unknown,
): SimpleValidationResult<WarehouseWorkflowCommandEnvelope> {
  const scan = scanHostile(raw, FORBIDDEN_COMMAND_OVERRIDE_KEYS);
  if (!scan.ok) return deepFreeze({ valid: false, value: null, code: scan.code, reason: scan.reason });
  if (!isPlainObject(raw)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'command must be a plain object.' });
  }
  const unknown = hasUnknownKeys(raw, COMMAND_KEYS);
  if (unknown) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.UnknownField, reason: `Unknown command field "${unknown}".` });
  }
  if (raw.contractVersion !== WAREHOUSE_WORKFLOW_CONTRACT_VERSION) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: `Expected contractVersion "${WAREHOUSE_WORKFLOW_CONTRACT_VERSION}".` });
  }
  if (!isValidStrictId(raw.operationId) || !isValidStrictId(raw.idempotencyKey)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'Invalid operationId or idempotencyKey.' });
  }
  if (typeof raw.requestHashSha256 !== 'string' || !STRICT_SHA256_PATTERN.test(raw.requestHashSha256)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'requestHashSha256 must be 64 lowercase hex chars.' });
  }
  if (!isNonNegativeSafeInt(raw.expectedVersion)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'expectedVersion must be a non-negative safe integer.' });
  }
  if (!isValidIsoUtc(raw.occurredAtUtc)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'occurredAtUtc must be strict ISO-8601 UTC.' });
  }
  if (!isPlainObject(raw.evidence)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'command.evidence must be a plain object.' });
  }
  const unknownEv = hasUnknownKeys(raw.evidence, EVIDENCE_KEYS);
  if (unknownEv) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.UnknownField, reason: `Unknown evidence field "${unknownEv}".` });
  }
  const keys = raw.evidence.evidenceKeys;
  if (!Array.isArray(keys) || keys.length > MAX_EVIDENCE_KEYS || !keys.every((k) => isValidStrictId(k))) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: `evidenceKeys must be an array of at most ${MAX_EVIDENCE_KEYS} valid identifiers.` });
  }
  const reason = raw.evidence.reason;
  if (
    reason !== null &&
    (typeof reason !== 'string' || reason.length === 0 || reason.length > MAX_REASON_LENGTH || CONTROL_CHAR_PATTERN.test(reason))
  ) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: `evidence.reason must be null or 1-${MAX_REASON_LENGTH} printable chars.` });
  }
  if (raw.evidence.approvalRefId !== null && !isValidStrictId(raw.evidence.approvalRefId)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'Invalid approvalRefId.' });
  }
  if (raw.evidence.initiatorActorId !== null && !isValidStrictId(raw.evidence.initiatorActorId)) {
    return deepFreeze({ valid: false, value: null, code: WarehouseWorkflowErrorCode.MalformedInput, reason: 'Invalid initiatorActorId.' });
  }

  return deepFreeze({
    valid: true,
    value: {
      contractVersion: WAREHOUSE_WORKFLOW_CONTRACT_VERSION,
      operationId: raw.operationId,
      idempotencyKey: raw.idempotencyKey,
      requestHashSha256: raw.requestHashSha256,
      expectedVersion: raw.expectedVersion,
      occurredAtUtc: raw.occurredAtUtc,
      evidence: {
        evidenceKeys: [...keys],
        reason: reason as string | null,
        approvalRefId: raw.evidence.approvalRefId as string | null,
        initiatorActorId: raw.evidence.initiatorActorId as string | null,
      },
    },
    code: null,
    reason: null,
  });
}

// ---------------------------------------------------------------------------
// 4. Universal Deterministic State-Machine Transition Evaluator
// ---------------------------------------------------------------------------

function denyTransition<TState extends string>(
  req: WorkflowTransitionRequest<TState>,
  code: WarehouseWorkflowErrorCode,
  reason: string,
  rule: WorkflowTransitionRule<string> | null = null,
): WorkflowTransitionEvaluation {
  return deepFreeze({
    allowed: false,
    code,
    reason,
    domain: req.domain,
    from: req.currentState,
    to: req.targetState,
    nextVersion: null,
    isTerminalTarget: rule ? rule.isTerminalTarget : false,
    requiredPermission: rule ? rule.requiredPermission : null,
    idempotencyExpectation: rule ? rule.idempotencyExpectation : null,
    policyGate: rule ? rule.policyGate : null,
    changesStockQuantities: false,
    mutatesReservations: false,
    modifiesSalesDemand: false,
  });
}

/**
 * Evaluates a workflow transition strictly and deterministically across all 6
 * operational state machines. Fails closed on:
 * - Unknown domain/state, malformed/hostile command, forged overrides
 * - Terminal-state mutation, illegal edge
 * - Unverified tenant context, cross-tenant mismatch, AI actor mutation
 * - Missing RBAC permission, unavailable/unauthorized WarehouseAccessGrant
 *   (requiring BOTH source and destination warehouses on transfers)
 * - Missing required transition evidence
 * - Separation of Duties violations or missing approval reference
 * - Optimistic version mismatch
 * - Quantity subset double-counting violation
 * - Unresolved owner policy gates & `WAREHOUSE_POSTING_DISABLED`
 */
export function evaluateWarehouseWorkflowTransition<TState extends string>(
  req: WorkflowTransitionRequest<TState>,
): WorkflowTransitionEvaluation {
  if (!req || !(req.domain in STATE_MACHINES)) {
    return denyTransition(req, WarehouseWorkflowErrorCode.MalformedInput, 'Unknown workflow domain.');
  }
  const machine = STATE_MACHINES[req.domain];

  const cmdRes = validateWarehouseCommandEnvelope(req.command);
  if (!cmdRes.valid || !cmdRes.value) {
    return denyTransition(
      req,
      cmdRes.code ?? WarehouseWorkflowErrorCode.MalformedInput,
      cmdRes.reason ?? 'Invalid command envelope.',
    );
  }
  const cmd = cmdRes.value;

  if (req.quantitySubsets != null) {
    const subsetRes = validateWarehouseQuantitySubsetInvariant(req.quantitySubsets);
    if (!subsetRes.valid) {
      return denyTransition(
        req,
        subsetRes.code ?? WarehouseWorkflowErrorCode.DoubleCountViolation,
        subsetRes.reason ?? 'Quantity subset invariant violated.',
      );
    }
  }

  if (!machine.states.has(req.currentState) || !machine.states.has(req.targetState)) {
    return denyTransition(req, WarehouseWorkflowErrorCode.InvalidState, 'Unsupported source or target state.');
  }
  if (machine.terminals.has(req.currentState)) {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.TerminalStateLocked,
      `Terminal state "${req.currentState}" cannot transition to "${req.targetState}".`,
    );
  }
  const rule = machine.transitions.find(
    (t) => t.from === req.currentState && t.to === req.targetState,
  );
  if (!rule) {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.IllegalTransition,
      `Illegal "${req.domain}" transition: "${req.currentState}" -> "${req.targetState}".`,
    );
  }

  // Tenant context & cross-tenant checks
  const tc = req.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.UnverifiedTenantContext,
      'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
      rule,
    );
  }
  if (req.tenantId !== tc.tenantId || req.principal?.tenantId !== tc.tenantId) {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.CrossTenantMismatch,
      'Cross-tenant workflow transition denied.',
      rule,
    );
  }

  // NO_AI & RBAC
  if (req.principal.actorKind === ActorKind.AiAgent) {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.AiMutationForbidden,
      'AI actors are permanently forbidden from executing warehouse workflow transitions (NO_AI).',
      rule,
    );
  }
  const gov = evaluateGovernanceGuard({
    principal: req.principal,
    targetTenantId: req.tenantId,
    requiredPermission: rule.requiredPermission,
    isStateMutating: true,
  });
  if (!gov.allowed) {
    return denyTransition(req, WarehouseWorkflowErrorCode.PermissionDenied, gov.reason, rule);
  }

  // Warehouse allowlist (dual-warehouse check mandatory for transfers)
  const grant = req.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.WarehouseAccessUnavailable,
      'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
      rule,
    );
  }
  if (grant.tenantId !== tc.tenantId) {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.CrossTenantMismatch,
      'WarehouseAccessGrant tenant mismatch.',
      rule,
    );
  }
  const allowedWh = new Set(grant.allowedWarehouseIds);
  if (!allowedWh.has(req.warehouseId)) {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.WarehouseAccessDenied,
      `Actor lacks access to warehouse "${req.warehouseId}".`,
      rule,
    );
  }
  if (rule.requiresDualWarehouseAuth) {
    if (!isValidStrictId(req.secondaryWarehouseId) || req.secondaryWarehouseId === req.warehouseId) {
      return denyTransition(
        req,
        WarehouseWorkflowErrorCode.WarehouseMismatch,
        'Transfer transition requires a distinct valid secondaryWarehouseId.',
        rule,
      );
    }
    if (!allowedWh.has(req.secondaryWarehouseId)) {
      return denyTransition(
        req,
        WarehouseWorkflowErrorCode.WarehouseAccessDenied,
        `Actor lacks access to transfer counterparty warehouse "${req.secondaryWarehouseId}".`,
        rule,
      );
    }
  }

  // Optimistic version check
  if (!isNonNegativeSafeInt(req.currentVersion) || cmd.expectedVersion !== req.currentVersion) {
    return denyTransition(
      req,
      WarehouseWorkflowErrorCode.VersionConflict,
      `Version conflict: expected ${cmd.expectedVersion}, current is ${req.currentVersion}.`,
      rule,
    );
  }

  // Required evidence check
  const providedEvidence = new Set(cmd.evidence.evidenceKeys);
  for (const needed of rule.requiredEvidence) {
    if (!providedEvidence.has(needed)) {
      return denyTransition(
        req,
        WarehouseWorkflowErrorCode.MissingEvidence,
        `Missing required evidence key "${needed}" for "${req.currentState}" -> "${req.targetState}".`,
        rule,
      );
    }
  }

  // Separation of Duties check
  if (rule.sodOperation !== null) {
    if (!cmd.evidence.initiatorActorId) {
      return denyTransition(
        req,
        WarehouseWorkflowErrorCode.SodViolation,
        `SoD operation "${rule.sodOperation}" requires evidence.initiatorActorId.`,
        rule,
      );
    }
    if (cmd.evidence.initiatorActorId === req.principal.actorId) {
      return denyTransition(
        req,
        WarehouseWorkflowErrorCode.SodViolation,
        `Self-approval denied for "${rule.sodOperation}".`,
        rule,
      );
    }
    if (!cmd.evidence.approvalRefId) {
      return denyTransition(
        req,
        WarehouseWorkflowErrorCode.MissingApprovalEvidence,
        `SoD operation "${rule.sodOperation}" requires evidence.approvalRefId.`,
        rule,
      );
    }
  }

  // Unresolved owner policy gate / WAREHOUSE_POSTING_DISABLED fail-closed check
  if (rule.policyGate !== null) {
    return denyTransition(
      req,
      rule.policyGate === 'WAREHOUSE_POSTING_DISABLED'
        ? WarehouseWorkflowErrorCode.PostingDisabled
        : WarehouseWorkflowErrorCode.PolicyGateBlocked,
      `Transition "${req.currentState}" -> "${req.targetState}" is blocked by active gate "${rule.policyGate}".`,
      rule,
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Legal "${req.domain}" transition "${req.currentState}" -> "${req.targetState}" verified (metadata-only; zero stock/reservation/demand mutation).`,
    domain: req.domain,
    from: req.currentState,
    to: req.targetState,
    nextVersion: req.currentVersion + 1,
    isTerminalTarget: rule.isTerminalTarget,
    requiredPermission: rule.requiredPermission,
    idempotencyExpectation: rule.idempotencyExpectation,
    policyGate: null,
    changesStockQuantities: false,
    mutatesReservations: false,
    modifiesSalesDemand: false,
  });
}
