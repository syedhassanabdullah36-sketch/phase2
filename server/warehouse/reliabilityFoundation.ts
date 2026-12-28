/**
 * P7.05 — Server-Side Shared Transactions, Security, Audit, Idempotency &
 * Reliability Foundation.
 *
 * Reuses existing verified authorities without modifying protected P3–P6 or
 * P7.02–P7.04 files:
 * - `server/db/unitOfWork.ts` (P6.07 `TransactionalUnitOfWork`, 7-tier lock order)
 * - `server/modules/core-distribution/inventory/repository.ts` (`LedgerLockKey`)
 * - `src/shared/security.ts` (`ActorKind`, `evaluateGovernanceGuard`)
 * - `src/shared/securityTenantIsolationContracts.ts` (`WarehouseAccessGrant`)
 * - `src/shared/warehouseReliabilityContracts.ts` (P7.05 contracts & non-claims)
 *
 * HONESTY & SAFETY BOUNDARIES:
 * - Zero PostgreSQL driver, schema, migration, or live DB exists (`RC-DB-01`).
 * - Default idempotency, audit, and outbox adapters are explicitly fail-closed
 *   and report `durable: false` / `durablyRecorded: false`.
 * - In-memory deduplication is NEVER claimed as durable idempotency.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly enforced on all mutations.
 * - Zero `Date.now`, `new Date`, `Math.random`, `process.env`, `localStorage`,
 *   `.localeCompare`, `parseFloat`, `.toFixed`, `eval`, or `new Function`.
 */

import { createHash } from 'node:crypto';

import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type TenantId,
} from '../../src/shared/security.ts';
import type { WarehouseId } from '../../src/shared/warehouse.ts';
import {
  ALLOWED_OUTBOX_TRANSITIONS,
  MAX_AUDIT_SUMMARY_LENGTH,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_OUTBOX_ATTEMPTS_LIMIT,
  MAX_RELIABILITY_PAYLOAD_BYTES,
  SOD_REQUIRED_OPERATIONS,
  WAREHOUSE_AUTHORITY_MAP,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WAREHOUSE_RELIABILITY_CONTRACT_VERSION,
  WAREHOUSE_REQUEST_HASH_ALGORITHM,
  WarehouseReliabilityErrorCode,
  type AuditSinkPort,
  type DurableIdempotencyIdentity,
  type IdempotencyDecision,
  type IdempotencyPersistencePort,
  type OptimisticVersionCheckResult,
  type OutboxDeliveryStatus,
  type TransactionRecoveryPlan,
  type TransactionalOutboxPort,
  type TransactionalOutboxRecord,
  type WarehouseAuditEvent,
  type WarehouseAuditOutcome,
  type WarehouseCommandAuthRequest,
  type WarehouseCommandAuthResult,
  type WarehouseOperationalLockScope,
  type WarehouseReliabilityReadinessSnapshot,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import {
  buildCanonicalLockKeyString,
  createCanonicalLockKey,
  mapLedgerLockKeyToCanonical,
  sortAndDedupeCanonicalLocks,
  type CanonicalLockKey,
  type CanonicalLockScope,
  type TransactionalUnitOfWork,
  type UowFailureResult,
} from '../db/unitOfWork.ts';
import type { LedgerLockKey } from '../modules/core-distribution/inventory/repository.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const UNSIGNED_INT_PATTERN = /^\d+$/;

const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 10_000;

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * Client-supplied fields that could forge server-derived identity, tenant,
 * permissions, approvals, warehouse access, or safety gates.
 */
const FORBIDDEN_CLIENT_CLAIM_KEYS: ReadonlySet<string> = new Set([
  'tenantid',
  'tenantcontext',
  'actorid',
  'actorkind',
  'principal',
  'authprincipal',
  'roleid',
  'roleids',
  'roles',
  'permission',
  'permissions',
  'warehouseaccessgrant',
  'allowedwarehouseids',
  'bypassauth',
  'bypassrbac',
  'bypasssod',
  'bypassapproval',
  'isapproved',
  'approvedby',
  'overrideaiguard',
  'skipidempotency',
  'enablewarehouseposting',
  'realpostgresverified',
]);

/**
 * Keys forbidden inside audit events and sanitized summaries to prevent
 * credential, token, secret, raw payload, or sensitive PII leakage.
 */
const FORBIDDEN_SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'password',
  'passcode',
  'secret',
  'clientsecret',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'sessiontoken',
  'authorization',
  'cookie',
  'setcookie',
  'apikey',
  'privatekey',
  'signingkey',
  'ssn',
  'cnic',
  'taxid',
  'creditcard',
  'cardnumber',
  'cvv',
  'rawpayload',
  'requestbody',
  'headers',
]);

const SECRET_VALUE_PATTERNS: readonly RegExp[] = Object.freeze([
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\bsk-[A-Za-z0-9]{16,}/,
  /\bAIza[A-Za-z0-9_-]{20,}/,
  /\bghp_[A-Za-z0-9]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidStrictId(value: unknown): value is string {
  return typeof value === 'string' && !CONTROL_CHAR_PATTERN.test(value) && STRICT_ID_PATTERN.test(value);
}

function isValidIsoUtc(value: unknown): value is string {
  return typeof value === 'string' && STRICT_ISO_UTC_PATTERN.test(value);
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

function hasSecretPattern(text: string): boolean {
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

export interface HostileScanResult {
  readonly ok: boolean;
  readonly code: WarehouseReliabilityErrorCode | null;
  readonly reason: string | null;
}

/**
 * Descriptor-first hostile-input scanner rejecting prototype pollution,
 * accessors, Symbol keys, non-plain prototypes, cycles (allowing shared
 * acyclic DAG objects), excessive depth/nodes, and optional forbidden keys.
 */
export function scanUntrustedInput(
  root: unknown,
  forbiddenKeysLower: ReadonlySet<string> | null = null,
  forbiddenCode: WarehouseReliabilityErrorCode = WarehouseReliabilityErrorCode.ForgedClientClaim,
): HostileScanResult {
  const active = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, depth: number): HostileScanResult => {
    if (value === null || typeof value !== 'object') {
      return { ok: true, code: null, reason: null };
    }
    visited += 1;
    if (visited > MAX_SCAN_NODES || depth > MAX_SCAN_DEPTH) {
      return {
        ok: false,
        code: WarehouseReliabilityErrorCode.HostileInput,
        reason: 'Payload exceeds allowed depth or node limit.',
      };
    }
    if (active.has(value as object)) {
      return {
        ok: false,
        code: WarehouseReliabilityErrorCode.HostileInput,
        reason: 'Circular reference rejected.',
      };
    }
    active.add(value as object);
    try {
      const proto = Object.getPrototypeOf(value);
      const isArr = Array.isArray(value);
      if (!isArr && proto !== Object.prototype && proto !== null) {
        return {
          ok: false,
          code: WarehouseReliabilityErrorCode.HostileInput,
          reason: 'Non-plain prototype rejected.',
        };
      }
      for (const key of Reflect.ownKeys(value as object)) {
        if (typeof key === 'symbol') {
          return {
            ok: false,
            code: WarehouseReliabilityErrorCode.HostileInput,
            reason: 'Symbol key rejected.',
          };
        }
        if (FORBIDDEN_PROTO_KEYS.has(key)) {
          return {
            ok: false,
            code: WarehouseReliabilityErrorCode.HostileInput,
            reason: `Forbidden prototype key "${key}" rejected.`,
          };
        }
        if (forbiddenKeysLower && forbiddenKeysLower.has(key.toLowerCase())) {
          return {
            ok: false,
            code: forbiddenCode,
            reason: `Disallowed key "${key}" rejected.`,
          };
        }
        const desc = Object.getOwnPropertyDescriptor(value as object, key);
        if (!desc || desc.get || desc.set) {
          return {
            ok: false,
            code: WarehouseReliabilityErrorCode.HostileInput,
            reason: `Accessor property "${key}" rejected.`,
          };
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

// ---------------------------------------------------------------------------
// 1. Canonical Deterministic SHA-256 Request Fingerprinting
// ---------------------------------------------------------------------------

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Non-finite number is not permitted in canonical request payload.');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = Object.create(null);
    for (const k of keys) {
      const v = value[k];
      if (v !== undefined) {
        sorted[k] = canonicalizeValue(v);
      }
    }
    return sorted;
  }
  throw new Error('Unsupported value type in canonical request payload.');
}

export type FingerprintResult =
  | {
      readonly ok: true;
      readonly algorithm: typeof WAREHOUSE_REQUEST_HASH_ALGORITHM;
      readonly digestSha256: string;
      readonly canonicalByteLength: number;
    }
  | {
      readonly ok: false;
      readonly code: WarehouseReliabilityErrorCode;
      readonly reason: string;
    };

/**
 * Computes a deterministic SHA-256 fingerprint over sorted canonical JSON.
 * Rejects hostile inputs, non-finite numbers, undefined-only root, and payloads
 * exceeding `MAX_RELIABILITY_PAYLOAD_BYTES`.
 */
export function computeCanonicalRequestFingerprintSha256(
  operationType: string,
  payload: unknown,
): FingerprintResult {
  if (!isValidStrictId(operationType)) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.MalformedInput,
      reason: 'operationType must be a strict printable identifier.',
    };
  }
  const scan = scanUntrustedInput(payload, null);
  if (!scan.ok) {
    return {
      ok: false,
      code: scan.code ?? WarehouseReliabilityErrorCode.HostileInput,
      reason: scan.reason ?? 'Hostile payload rejected.',
    };
  }
  if (payload === undefined) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.MalformedInput,
      reason: 'payload must not be undefined.',
    };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify({
      op: operationType,
      payload: canonicalizeValue(payload),
    });
  } catch (err) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.MalformedInput,
      reason: err instanceof Error ? err.message : 'Unable to canonicalize payload.',
    };
  }
  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength > MAX_RELIABILITY_PAYLOAD_BYTES) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.MalformedInput,
      reason: `Canonical payload exceeds ${MAX_RELIABILITY_PAYLOAD_BYTES} bytes.`,
    };
  }
  const digest = createHash('sha256').update(serialized, 'utf8').digest('hex');
  return Object.freeze({
    ok: true,
    algorithm: WAREHOUSE_REQUEST_HASH_ALGORITHM,
    digestSha256: digest,
    canonicalByteLength: byteLength,
  });
}

// ---------------------------------------------------------------------------
// 2. Security, Tenant Isolation, Warehouse Scope & SoD Guard
// ---------------------------------------------------------------------------

function denyAuth(
  code: WarehouseReliabilityErrorCode,
  reason: string,
  tenantId: TenantId | null = null,
  sodChecked = false,
): WarehouseCommandAuthResult {
  return deepFreeze({
    allowed: false,
    code,
    reason,
    tenantId,
    authorizedWarehouseIds: [],
    sodChecked,
    productionAuthVerified: false,
    rbacMatrixRatified: false,
  });
}

/**
 * Fail-closed server-side authorization guard combining:
 * - Server-derived `auth_token` + `strict_row_scoped` tenant context
 * - Client-forged identity/authority claim rejection inside `clientPayload`
 * - `NO_AI` denial on all mutations (reusing `evaluateGovernanceGuard`)
 * - Deny-by-default RBAC permission check
 * - Warehouse allowlist scoping (`MW-GAP-10`, including dual-warehouse transfers)
 * - Separation of Duties (SoD) and explicit approval reference on governed ops
 */
export function evaluateWarehouseCommandAuthAndSoD(
  request: WarehouseCommandAuthRequest,
): WarehouseCommandAuthResult {
  if (!request || typeof request !== 'object') {
    return denyAuth(WarehouseReliabilityErrorCode.MalformedInput, 'Authorization request must be an object.');
  }

  // 1. Reject client-forged identity, role, permission, or bypass claims inside payload
  if (request.clientPayload !== undefined) {
    const scan = scanUntrustedInput(
      request.clientPayload,
      FORBIDDEN_CLIENT_CLAIM_KEYS,
      WarehouseReliabilityErrorCode.ForgedClientClaim,
    );
    if (!scan.ok) {
      return denyAuth(
        scan.code ?? WarehouseReliabilityErrorCode.ForgedClientClaim,
        scan.reason ?? 'Forbidden client claim rejected.',
      );
    }
  }

  // 2. Server-derived tenant context only
  const tc = request.tenantContext;
  if (!tc || tc.source !== 'auth_token' || tc.isolationMode !== 'strict_row_scoped' || !isValidStrictId(tc.tenantId)) {
    return denyAuth(
      WarehouseReliabilityErrorCode.UnverifiedTenantContext,
      'Requires server-verified auth_token TenantContext with strict_row_scoped isolation.',
    );
  }

  // 3. Principal identity & cross-tenant alignment
  const p = request.principal;
  if (!p || !isValidStrictId(p.actorId) || !isValidStrictId(p.tenantId) || !isValidStrictId(request.targetTenantId)) {
    return denyAuth(WarehouseReliabilityErrorCode.MalformedInput, 'Invalid principal or targetTenantId.', tc.tenantId);
  }
  if (p.tenantId !== tc.tenantId || request.targetTenantId !== tc.tenantId) {
    return denyAuth(
      WarehouseReliabilityErrorCode.CrossTenantDenied,
      'Cross-tenant access denied: principal, tenantContext, and targetTenantId must match.',
      tc.tenantId,
    );
  }

  // 4. AI actor mutation denial + RBAC via existing canonical evaluateGovernanceGuard
  if (p.actorKind === ActorKind.AiAgent && request.isStateMutating) {
    return denyAuth(
      WarehouseReliabilityErrorCode.AiMutationForbidden,
      'AI actors are permanently prohibited from mutating warehouse, stock, reservation, or financial state.',
      tc.tenantId,
    );
  }
  const gov = evaluateGovernanceGuard({
    principal: p,
    targetTenantId: request.targetTenantId,
    requiredPermission: request.requiredPermission,
    isStateMutating: request.isStateMutating,
  });
  if (!gov.allowed) {
    return denyAuth(WarehouseReliabilityErrorCode.PermissionDenied, gov.reason, tc.tenantId);
  }

  // 5. Fail-closed warehouse access grant (MW-GAP-10)
  if (!isValidStrictId(request.warehouseId)) {
    return denyAuth(WarehouseReliabilityErrorCode.MalformedInput, 'Invalid warehouseId.', tc.tenantId);
  }
  if (request.secondaryWarehouseId != null && !isValidStrictId(request.secondaryWarehouseId)) {
    return denyAuth(WarehouseReliabilityErrorCode.MalformedInput, 'Invalid secondaryWarehouseId.', tc.tenantId);
  }
  const grant = request.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return denyAuth(
      WarehouseReliabilityErrorCode.WarehouseAccessUnavailable,
      'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10 fail-closed).',
      tc.tenantId,
    );
  }
  if (grant.tenantId !== tc.tenantId) {
    return denyAuth(
      WarehouseReliabilityErrorCode.CrossTenantDenied,
      'WarehouseAccessGrant tenantId does not match verified TenantContext.',
      tc.tenantId,
    );
  }
  const allowedSet = new Set(grant.allowedWarehouseIds);
  if (!allowedSet.has(request.warehouseId)) {
    return denyAuth(
      WarehouseReliabilityErrorCode.WarehouseAccessDenied,
      `Actor is not authorized for warehouse "${request.warehouseId}".`,
      tc.tenantId,
    );
  }
  const authorizedWarehouses: WarehouseId[] = [request.warehouseId];
  if (request.secondaryWarehouseId != null) {
    if (!allowedSet.has(request.secondaryWarehouseId)) {
      return denyAuth(
        WarehouseReliabilityErrorCode.WarehouseAccessDenied,
        `Actor is not authorized for secondary warehouse "${request.secondaryWarehouseId}".`,
        tc.tenantId,
      );
    }
    if (request.secondaryWarehouseId !== request.warehouseId) {
      authorizedWarehouses.push(request.secondaryWarehouseId);
    }
  }

  // 6. Separation of Duties (SoD) & approval evidence check on governed operations
  let sodChecked = false;
  if (request.sodOperation != null) {
    if (!SOD_REQUIRED_OPERATIONS.has(request.sodOperation)) {
      return denyAuth(WarehouseReliabilityErrorCode.MalformedInput, 'Unknown SoD operation.', tc.tenantId, true);
    }
    sodChecked = true;
    if (!isValidStrictId(request.initiatorActorId)) {
      return denyAuth(
        WarehouseReliabilityErrorCode.SodViolation,
        `SoD operation "${request.sodOperation}" requires a valid initiatorActorId.`,
        tc.tenantId,
        true,
      );
    }
    if (request.initiatorActorId === p.actorId) {
      return denyAuth(
        WarehouseReliabilityErrorCode.SodViolation,
        `Self-approval denied for SoD operation "${request.sodOperation}" (approver cannot equal initiator).`,
        tc.tenantId,
        true,
      );
    }
    if (!isValidStrictId(request.approvalRefId)) {
      return denyAuth(
        WarehouseReliabilityErrorCode.MissingApprovalEvidence,
        `SoD operation "${request.sodOperation}" requires a server-verified approvalRefId.`,
        tc.tenantId,
        true,
      );
    }
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Authorized within verified tenant, warehouse, RBAC, and SoD scope (provisional until P6-OD-09 ratification).',
    tenantId: tc.tenantId,
    authorizedWarehouseIds: authorizedWarehouses,
    sodChecked,
    productionAuthVerified: false,
    rbacMatrixRatified: false,
  });
}

// ---------------------------------------------------------------------------
// 3. Durable Idempotency Decision Engine & Fail-Closed Adapter
// ---------------------------------------------------------------------------

export function validateIdempotencyIdentity(
  identity: DurableIdempotencyIdentity,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!isValidStrictId(identity.tenantId)) return { ok: false, reason: 'Invalid tenantId.' };
  if (!isValidStrictId(identity.operationType)) return { ok: false, reason: 'Invalid operationType.' };
  if (
    typeof identity.idempotencyKey !== 'string' ||
    identity.idempotencyKey.length === 0 ||
    identity.idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH ||
    identity.idempotencyKey !== identity.idempotencyKey.trim() ||
    CONTROL_CHAR_PATTERN.test(identity.idempotencyKey)
  ) {
    return { ok: false, reason: `idempotencyKey must be 1-${MAX_IDEMPOTENCY_KEY_LENGTH} trimmed printable chars.` };
  }
  if (typeof identity.requestHashSha256 !== 'string' || !STRICT_SHA256_HEX_PATTERN.test(identity.requestHashSha256)) {
    return { ok: false, reason: 'requestHashSha256 must be a 64-character lowercase hex SHA-256 digest.' };
  }
  return { ok: true };
}

/**
 * Deterministic idempotency state evaluation. Never auto-retries ambiguous
 * commits, never overwrites conflicting payloads, never double-executes
 * concurrent in-progress requests, and fails closed when persistence is down.
 */
export async function evaluateIdempotencyDecision(
  port: IdempotencyPersistencePort,
  identity: DurableIdempotencyIdentity,
): Promise<IdempotencyDecision> {
  const idCheck = validateIdempotencyIdentity(identity);
  if (!idCheck.ok) {
    return deepFreeze({
      kind: 'invalid_input',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: WarehouseReliabilityErrorCode.InvalidIdempotencyKey,
      reason: idCheck.reason,
      existingRecord: null,
    });
  }

  const lookup = await port.lookup(identity.tenantId, identity.operationType, identity.idempotencyKey);
  if (lookup.status === 'unavailable') {
    return deepFreeze({
      kind: 'persistence_unavailable',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: WarehouseReliabilityErrorCode.PersistenceUnavailable,
      reason: lookup.reason,
      existingRecord: null,
    });
  }
  if (lookup.status === 'not_found') {
    return deepFreeze({
      kind: 'new_execution',
      allowExecution: true,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: null,
      reason: 'No existing idempotency record found; requires atomic unique insert inside shared transaction.',
      existingRecord: null,
    });
  }

  const rec = lookup.record;
  if (rec.tenantId !== identity.tenantId) {
    return deepFreeze({
      kind: 'cross_tenant_denied',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: WarehouseReliabilityErrorCode.CrossTenantDenied,
      reason: 'Existing idempotency record belongs to a different tenant.',
      existingRecord: null,
    });
  }
  if (
    rec.operationType !== identity.operationType ||
    rec.idempotencyKey !== identity.idempotencyKey
  ) {
    return deepFreeze({
      kind: 'conflict_payload_mismatch',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: WarehouseReliabilityErrorCode.IdempotencyPayloadConflict,
      reason: 'Returned idempotency record does not match requested operationType/idempotencyKey.',
      existingRecord: null,
    });
  }
  if (rec.requestHashSha256 !== identity.requestHashSha256) {
    return deepFreeze({
      kind: 'conflict_payload_mismatch',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: WarehouseReliabilityErrorCode.IdempotencyPayloadConflict,
      reason: 'Idempotency key reused with a different canonical request payload.',
      existingRecord: rec,
    });
  }
  if (rec.status === 'commit_ambiguous') {
    return deepFreeze({
      kind: 'ambiguous_outcome_reconciliation_required',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: true,
      code: WarehouseReliabilityErrorCode.IdempotencyAmbiguousOutcome,
      reason: 'Prior execution ended in commit_ambiguous state. Auto-retry is forbidden; reconcile before resend.',
      existingRecord: rec,
    });
  }
  if (rec.status === 'in_progress') {
    return deepFreeze({
      kind: 'in_progress_concurrent',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: WarehouseReliabilityErrorCode.IdempotencyInProgress,
      reason: 'Matching request is currently in progress; concurrent duplicate execution blocked.',
      existingRecord: rec,
    });
  }
  if (rec.status === 'completed') {
    return deepFreeze({
      kind: 'replay_completed',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: null,
      reason: 'Matching completed idempotent request found; return stored outcome without re-executing.',
      existingRecord: rec,
    });
  }
  // failed_terminal: fail closed without re-executing
  if (rec.status === 'failed_terminal') {
    return deepFreeze({
      kind: 'replay_completed',
      allowExecution: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code: null,
      reason: 'Matching terminally failed idempotent request found; return stored failure without re-executing.',
      existingRecord: rec,
    });
  }
  // failed_retryable (confirmed rollback): caller must explicitly issue fresh execution with same key
  return deepFreeze({
    kind: 'new_execution',
    allowExecution: true,
    autoRetryAllowed: false,
    reconciliationRequired: false,
    code: null,
    reason: 'Prior attempt rolled back cleanly (failed_retryable); controlled re-execution permitted inside shared transaction.',
    existingRecord: rec,
  });
}

export class UnavailableDurableIdempotencyAdapter implements IdempotencyPersistencePort {
  readonly adapterKind = 'unconfigured_durable_idempotency' as const;
  readonly durable = false as const;
  readonly crossProcessSafe = false as const;
  readonly realPostgresVerified = false as const;

  async lookup(): Promise<{ readonly status: 'unavailable'; readonly reason: string }> {
    return Object.freeze({
      status: 'unavailable',
      reason: 'Durable cross-process idempotency store is unavailable (RC-IDEM-01 / RC-DB-01).',
    });
  }
}

// ---------------------------------------------------------------------------
// 4. Immutable Audit Event & Transactional Outbox Helpers + Fail-Closed Ports
// ---------------------------------------------------------------------------

export interface BuildAuditEventInput {
  readonly auditEventId: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId | null;
  readonly actorId: ActorId | null;
  readonly actorKind: ActorKind | null;
  readonly operationType: string;
  readonly operationId: string;
  readonly idempotencyKey: string | null;
  readonly correlationId: string;
  readonly subjectType: string;
  readonly subjectId: string | null;
  readonly outcome: WarehouseAuditOutcome;
  readonly rejectionCode: string | null;
  readonly approvalRefId: string | null;
  readonly ledgerTransactionId: string | null;
  readonly occurredAtUtc: string;
  readonly sanitizedSummary: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type BuildAuditEventResult =
  | { readonly ok: true; readonly event: WarehouseAuditEvent }
  | { readonly ok: false; readonly code: WarehouseReliabilityErrorCode; readonly reason: string };

/**
 * Builds an immutable, frozen audit event after rejecting sensitive credential,
 * token, secret, or raw-payload keys and secret-like token strings.
 * Always initializes `durablyRecorded: false` until a verified durable sink persists it.
 */
export function buildWarehouseAuditEvent(input: BuildAuditEventInput): BuildAuditEventResult {
  if (!isValidStrictId(input.auditEventId) || !isValidStrictId(input.tenantId) || !isValidStrictId(input.operationId)) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.InvalidAuditEvent,
      reason: 'auditEventId, tenantId, and operationId must be strict identifiers.',
    };
  }
  if (!isValidStrictId(input.operationType) || !isValidStrictId(input.correlationId) || !isValidStrictId(input.subjectType)) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.InvalidAuditEvent,
      reason: 'operationType, correlationId, and subjectType must be strict identifiers.',
    };
  }
  if (!isValidIsoUtc(input.occurredAtUtc)) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.InvalidAuditEvent,
      reason: 'occurredAtUtc must be strict ISO-8601 UTC.',
    };
  }
  if (
    typeof input.sanitizedSummary !== 'string' ||
    input.sanitizedSummary.length === 0 ||
    input.sanitizedSummary.length > MAX_AUDIT_SUMMARY_LENGTH ||
    CONTROL_CHAR_PATTERN.test(input.sanitizedSummary) ||
    hasSecretPattern(input.sanitizedSummary)
  ) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.SensitiveDataLeakBlocked,
      reason: 'Audit summary is malformed or matches a forbidden secret/token pattern.',
    };
  }
  if (input.metadata !== undefined) {
    const scan = scanUntrustedInput(
      input.metadata,
      FORBIDDEN_SENSITIVE_KEYS,
      WarehouseReliabilityErrorCode.SensitiveDataLeakBlocked,
    );
    if (!scan.ok) {
      return {
        ok: false,
        code: scan.code ?? WarehouseReliabilityErrorCode.SensitiveDataLeakBlocked,
        reason: scan.reason ?? 'Sensitive metadata key blocked from audit event.',
      };
    }
    const serialized = JSON.stringify(input.metadata);
    if (hasSecretPattern(serialized)) {
      return {
        ok: false,
        code: WarehouseReliabilityErrorCode.SensitiveDataLeakBlocked,
        reason: 'Audit metadata contains a forbidden secret/token pattern.',
      };
    }
  }

  return deepFreeze({
    ok: true,
    event: {
      contractVersion: WAREHOUSE_RELIABILITY_CONTRACT_VERSION,
      auditEventId: input.auditEventId,
      tenantId: input.tenantId,
      warehouseId: input.warehouseId,
      actorId: input.actorId,
      actorKind: input.actorKind,
      operationType: input.operationType,
      operationId: input.operationId,
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      outcome: input.outcome,
      rejectionCode: input.rejectionCode,
      approvalRefId: input.approvalRefId,
      ledgerTransactionId: input.ledgerTransactionId,
      occurredAtUtc: input.occurredAtUtc,
      sanitizedSummary: input.sanitizedSummary,
      durablyRecorded: false,
      isTamperEvidentDbBacked: false,
      secretRedactionApplied: true,
    },
  });
}

export function validateOutboxTransition(
  current: TransactionalOutboxRecord,
  nextStatus: OutboxDeliveryStatus,
  nextAttemptAtUtc: string | null,
): { readonly ok: true; readonly record: TransactionalOutboxRecord } | { readonly ok: false; readonly code: WarehouseReliabilityErrorCode; readonly reason: string } {
  if (!Number.isInteger(current.maxAttempts) || current.maxAttempts < 1 || current.maxAttempts > MAX_OUTBOX_ATTEMPTS_LIMIT) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.InvalidOutboxTransition,
      reason: `maxAttempts must be an integer between 1 and ${MAX_OUTBOX_ATTEMPTS_LIMIT}.`,
    };
  }
  const allowed = ALLOWED_OUTBOX_TRANSITIONS[current.status];
  if (!allowed.includes(nextStatus)) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.InvalidOutboxTransition,
      reason: `Illegal outbox transition "${current.status}" -> "${nextStatus}".`,
    };
  }
  const nextAttempts = nextStatus === 'leased' ? current.attemptCount + 1 : current.attemptCount;
  if (nextStatus === 'leased' && nextAttempts > current.maxAttempts) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.InvalidOutboxTransition,
      reason: `Outbox record "${current.outboxId}" exceeded maxAttempts (${current.maxAttempts}); transition to dead_letter instead.`,
    };
  }
  if (nextStatus === 'retry_scheduled' && !isValidIsoUtc(nextAttemptAtUtc)) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.InvalidOutboxTransition,
      reason: 'retry_scheduled requires a valid ISO-8601 UTC nextAttemptAtUtc.',
    };
  }
  return deepFreeze({
    ok: true,
    record: {
      ...current,
      status: nextStatus,
      attemptCount: nextAttempts,
      nextAttemptAtUtc: nextStatus === 'published' || nextStatus === 'dead_letter' ? null : nextAttemptAtUtc,
    },
  });
}

export class UnavailableAuditSinkAdapter implements AuditSinkPort {
  readonly adapterKind = 'unconfigured_audit_sink' as const;
  readonly durable = false as const;
  readonly realPostgresVerified = false as const;

  async append(): Promise<{ readonly ok: false; readonly durablyRecorded: false; readonly reason: string }> {
    return Object.freeze({
      ok: false,
      durablyRecorded: false,
      reason: 'Persisted append-only audit sink is unavailable (NO_PERSISTED_AUDIT_SINK).',
    });
  }
}

export class UnavailableTransactionalOutboxAdapter implements TransactionalOutboxPort {
  readonly adapterKind = 'unconfigured_transactional_outbox' as const;
  readonly durable = false as const;
  readonly realPostgresVerified = false as const;

  async enqueueInSameTransaction(): Promise<{ readonly ok: false; readonly durablyRecorded: false; readonly reason: string }> {
    return Object.freeze({
      ok: false,
      durablyRecorded: false,
      reason: 'Transactional outbox persistence is unavailable (RC-DB-01).',
    });
  }
}

// ---------------------------------------------------------------------------
// 5. Canonical Lock Plan, Optimistic Concurrency & Recovery Classification
// ---------------------------------------------------------------------------

export interface WarehouseOperationalLockRef {
  readonly scope: WarehouseOperationalLockScope;
  readonly tenantId: TenantId;
  readonly resourceId: string;
}

const OP_LOCK_ORDER: Readonly<Record<WarehouseOperationalLockScope, number>> = Object.freeze({
  warehouse_document: 0,
  warehouse_location: 1,
  warehouse_task: 2,
  cycle_count: 3,
  handling_unit: 4,
});

export interface WarehouseCanonicalLockPlan {
  /** P6.07 tiers 0–5 (idempotency, approval, credit, invoice_seq, sales_order, reservation). */
  readonly preOperationalCanonicalLocks: readonly CanonicalLockKey[];
  /** P7 operational locks positioned strictly between P6.07 tier 5 and tier 6. */
  readonly operationalLocks: readonly WarehouseOperationalLockRef[];
  /** P6.07 tier 6 (stock_reversal, product, batch), including mapped P3.3 LedgerLockKeys. */
  readonly ledgerTierCanonicalLocks: readonly CanonicalLockKey[];
  /** Full deterministic acquisition order string keys across all segments. */
  readonly deterministicOrderKeys: readonly string[];
}

/**
 * Builds a single deadlock-free acquisition plan reusing P6.07
 * `createCanonicalLockKey`, `mapLedgerLockKeyToCanonical`, and
 * `sortAndDedupeCanonicalLocks` verbatim without modifying `unitOfWork.ts` or P3.3.
 */
export function buildWarehouseCanonicalLockPlan(input: {
  readonly tenantId: TenantId;
  readonly canonicalLocks?: readonly { readonly scope: CanonicalLockScope; readonly resourceId: string }[];
  readonly ledgerLocks?: readonly LedgerLockKey[];
  readonly operationalLocks?: readonly WarehouseOperationalLockRef[];
}): { readonly ok: true; readonly plan: WarehouseCanonicalLockPlan } | { readonly ok: false; readonly code: WarehouseReliabilityErrorCode; readonly reason: string } {
  if (!isValidStrictId(input.tenantId)) {
    return {
      ok: false,
      code: WarehouseReliabilityErrorCode.InvalidLockScope,
      reason: 'Invalid tenantId for lock plan.',
    };
  }

  const collectedCanonical: CanonicalLockKey[] = [];
  for (const item of input.canonicalLocks ?? []) {
    if (!isValidStrictId(item.resourceId)) {
      return {
        ok: false,
        code: WarehouseReliabilityErrorCode.InvalidLockScope,
        reason: `Invalid resourceId for scope "${item.scope}".`,
      };
    }
    collectedCanonical.push(createCanonicalLockKey(item.scope, input.tenantId, item.resourceId));
  }
  for (const ledgerKey of input.ledgerLocks ?? []) {
    if (ledgerKey.tenantId !== input.tenantId) {
      return {
        ok: false,
        code: WarehouseReliabilityErrorCode.CrossTenantDenied,
        reason: 'LedgerLockKey tenantId does not match lock plan tenantId.',
      };
    }
    collectedCanonical.push(mapLedgerLockKeyToCanonical(ledgerKey));
  }

  const dedupedCanonical = sortAndDedupeCanonicalLocks(collectedCanonical);
  const preOp = dedupedCanonical.filter((k) => k.tier < 6);
  const ledgerTier = dedupedCanonical.filter((k) => k.tier === 6);

  const opMap = new Map<string, WarehouseOperationalLockRef>();
  for (const opLock of input.operationalLocks ?? []) {
    if (opLock.tenantId !== input.tenantId) {
      return {
        ok: false,
        code: WarehouseReliabilityErrorCode.CrossTenantDenied,
        reason: 'Operational lock tenantId does not match lock plan tenantId.',
      };
    }
    if (!isValidStrictId(opLock.resourceId)) {
      return {
        ok: false,
        code: WarehouseReliabilityErrorCode.InvalidLockScope,
        reason: `Invalid resourceId for operational lock scope "${opLock.scope}".`,
      };
    }
    const key = `5.5.${OP_LOCK_ORDER[opLock.scope]}:${JSON.stringify([opLock.scope, opLock.tenantId, opLock.resourceId])}`;
    if (!opMap.has(key)) {
      opMap.set(key, Object.freeze({ ...opLock }));
    }
  }
  const sortedOpEntries = [...opMap.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const sortedOpLocks = sortedOpEntries.map(([, ref]) => ref);

  const deterministicOrderKeys = [
    ...preOp.map((k) => buildCanonicalLockKeyString(k)),
    ...sortedOpEntries.map(([k]) => k),
    ...ledgerTier.map((k) => buildCanonicalLockKeyString(k)),
  ];

  return deepFreeze({
    ok: true,
    plan: {
      preOperationalCanonicalLocks: preOp,
      operationalLocks: sortedOpLocks,
      ledgerTierCanonicalLocks: ledgerTier,
      deterministicOrderKeys,
    },
  });
}

export function evaluateOptimisticVersionCheck(
  expectedVersion: unknown,
  currentVersion: unknown,
): OptimisticVersionCheckResult {
  if (
    typeof expectedVersion !== 'number' ||
    !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 0 ||
    typeof currentVersion !== 'number' ||
    !Number.isSafeInteger(currentVersion) ||
    currentVersion < 0
  ) {
    return deepFreeze({
      valid: false,
      code: WarehouseReliabilityErrorCode.MalformedInput,
      expectedVersion: null,
      currentVersion: null,
      reason: 'Versions must be non-negative safe integers.',
    });
  }
  if (expectedVersion !== currentVersion) {
    return deepFreeze({
      valid: false,
      code: WarehouseReliabilityErrorCode.VersionConflict,
      expectedVersion,
      currentVersion,
      reason: `Stale version conflict: expected ${expectedVersion}, current is ${currentVersion}.`,
    });
  }
  return deepFreeze({
    valid: true,
    code: null,
    expectedVersion,
    currentVersion,
    reason: 'Optimistic version matches current authoritative version.',
  });
}

/**
 * Classifies P6.07 `UnitOfWorkFailureResult` into explicit recovery behavior.
 * CRITICAL RULE: `COMMIT_FAILED` or any discarded-connection failure after work
 * began MUST NEVER be automatically retried (`reconcile_before_resend`).
 */
export function classifyTransactionFailureForRecovery(
  failure: UowFailureResult,
): TransactionRecoveryPlan {
  if (
    failure.code === 'NO_AUTHORITATIVE_DATABASE' ||
    failure.code === 'UNVERIFIED_TENANT_CONTEXT' ||
    failure.code === 'AI_ACTOR_MUTATION_FORBIDDEN' ||
    failure.code === 'CROSS_TENANT_HANDLE_ACCESS' ||
    failure.code === 'NESTED_TRANSACTION_FORBIDDEN' ||
    failure.code === 'INVALID_SCOPE_INPUT' ||
    failure.code === 'INVALID_LOCK_KEY_TIER' ||
    failure.code === 'TRANSACTION_NOT_ACTIVE'
  ) {
    return deepFreeze({
      directive: 'fail_closed_no_retry',
      autoRetryAllowed: false,
      reconciliationRequired: false,
      code:
        failure.code === 'NO_AUTHORITATIVE_DATABASE'
          ? WarehouseReliabilityErrorCode.PersistenceUnavailable
          : WarehouseReliabilityErrorCode.TransactionFailed,
      reason: failure.message,
    });
  }

  // Commit failure or unconfirmed rollback after work may have hit DB: NEVER auto-retry!
  if (
    failure.code === 'COMMIT_FAILED' ||
    failure.code === 'ROLLBACK_FAILED' ||
    (!failure.rolledBack && failure.connectionDiscarded && failure.code !== 'BEGIN_FAILED')
  ) {
    return deepFreeze({
      directive: 'reconcile_before_resend',
      autoRetryAllowed: false,
      reconciliationRequired: true,
      code: WarehouseReliabilityErrorCode.CommitAmbiguous,
      reason: 'Transaction commit/rollback outcome is ambiguous. Auto-retry is forbidden; reconcile idempotency and P3.3 ledger state before resend.',
    });
  }

  // Clean confirmed rollback + non-discarded connection + retryable error
  if (failure.rolledBack && !failure.connectionDiscarded && failure.retryable) {
    return deepFreeze({
      directive: 'retry_safe_with_fresh_read',
      autoRetryAllowed: true,
      reconciliationRequired: false,
      code: WarehouseReliabilityErrorCode.TransactionFailed,
      reason: 'Clean rollback on retryable contention error; caller may retry with a fresh authoritative read.',
    });
  }

  return deepFreeze({
    directive: 'fail_closed_no_retry',
    autoRetryAllowed: false,
    reconciliationRequired: false,
    code: WarehouseReliabilityErrorCode.TransactionFailed,
    reason: failure.message,
  });
}

// ---------------------------------------------------------------------------
// 6. Fail-Closed Reliability Coordinator (Wraps P6.07 TransactionalUnitOfWork)
// ---------------------------------------------------------------------------

export interface WarehouseReliabilityCoordinatorDeps {
  readonly unitOfWork: TransactionalUnitOfWork;
  readonly idempotencyPort?: IdempotencyPersistencePort;
  readonly auditSink?: AuditSinkPort;
  readonly outboxPort?: TransactionalOutboxPort;
}

export class WarehouseReliabilityCoordinator {
  private readonly unitOfWork: TransactionalUnitOfWork;
  private readonly idempotencyPort: IdempotencyPersistencePort;
  private readonly auditSink: AuditSinkPort;
  private readonly outboxPort: TransactionalOutboxPort;

  constructor(deps: WarehouseReliabilityCoordinatorDeps) {
    this.unitOfWork = deps.unitOfWork;
    this.idempotencyPort = deps.idempotencyPort ?? new UnavailableDurableIdempotencyAdapter();
    this.auditSink = deps.auditSink ?? new UnavailableAuditSinkAdapter();
    this.outboxPort = deps.outboxPort ?? new UnavailableTransactionalOutboxAdapter();
  }

  inspectReadiness(): WarehouseReliabilityReadinessSnapshot {
    return deepFreeze({
      contractVersion: WAREHOUSE_RELIABILITY_CONTRACT_VERSION,
      authorities: WAREHOUSE_AUTHORITY_MAP,
      unitOfWorkDriverKind: this.unitOfWork.getDriverKind(),
      unitOfWorkAtomicityClaim: this.unitOfWork.getAtomicityClaim(),
      idempotencyDurable: this.idempotencyPort.durable,
      idempotencyCrossProcessSafe: this.idempotencyPort.crossProcessSafe,
      auditDurable: this.auditSink.durable,
      outboxDurable: this.outboxPort.durable,
      realPostgresVerified: false,
      productionAuthVerified: false,
      rbacMatrixRatified: false,
      warehousePostingEnabled: false,
      readyForProductionWrites: false,
      openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
    });
  }

  /**
   * Fails closed for all mutating warehouse operations while
   * `WAREHOUSE_POSTING_DISABLED`, `RC-DB-01`, `RC-IDEM-01`, or
   * `NO_PERSISTED_AUDIT_SINK` remain active. Always runs full auth, tenant,
   * forged-claim, NO_AI, SoD, and SHA-256 fingerprint validation first.
   */
  async evaluateGuardedMutationGate(params: {
    readonly auth: WarehouseCommandAuthRequest;
    readonly operationId: string;
    readonly operationType: string;
    readonly idempotencyKey: string;
    readonly correlationId: string;
    readonly subjectType: string;
    readonly subjectId: string | null;
    readonly occurredAtUtc: string;
    readonly auditEventId: string;
    readonly payload: unknown;
  }): Promise<{
    readonly allowed: false;
    readonly code: WarehouseReliabilityErrorCode;
    readonly reason: string;
    readonly requestHashSha256: string | null;
    readonly auditEvent: WarehouseAuditEvent | null;
    readonly auditDurablyRecorded: boolean;
    readonly reconciliationRequired: false;
    readonly warehousePostingEnabled: false;
    readonly realPostgresVerified: false;
  }> {
    const authRes = evaluateWarehouseCommandAuthAndSoD({
      ...params.auth,
      isStateMutating: true,
      clientPayload: params.payload,
    });

    const fp = computeCanonicalRequestFingerprintSha256(params.operationType, params.payload);
    const requestHashSha256 = fp.ok ? fp.digestSha256 : null;

    let code: WarehouseReliabilityErrorCode;
    let reason: string;
    let outcome: WarehouseAuditOutcome;

    if (!authRes.allowed) {
      code = authRes.code ?? WarehouseReliabilityErrorCode.PermissionDenied;
      reason = authRes.reason;
      outcome = 'denied';
    } else if (!fp.ok) {
      code = fp.code;
      reason = fp.reason;
      outcome = 'denied';
    } else {
      // Mandatory fail-closed gate while WAREHOUSE_POSTING_DISABLED holds
      code = WarehouseReliabilityErrorCode.PostingDisabled;
      reason =
        'Warehouse mutating operation blocked: WAREHOUSE_POSTING_DISABLED remains active pending RC-DB-01, P3_5_HIGH_01, RC-IDEM-01, NO_PERSISTED_AUDIT_SINK, and owner policy sign-off.';
      outcome = 'blocked_mutation';
    }

    const auditBuilt = buildWarehouseAuditEvent({
      auditEventId: params.auditEventId,
      tenantId: params.auth.tenantContext?.tenantId ?? 'unknown',
      warehouseId: params.auth.warehouseId ?? null,
      actorId: params.auth.principal?.actorId ?? null,
      actorKind: params.auth.principal?.actorKind ?? null,
      operationType: params.operationType,
      operationId: params.operationId,
      idempotencyKey: isValidStrictId(params.idempotencyKey) ? params.idempotencyKey : null,
      correlationId: params.correlationId,
      subjectType: params.subjectType,
      subjectId: params.subjectId,
      outcome,
      rejectionCode: code,
      approvalRefId: params.auth.approvalRefId ?? null,
      ledgerTransactionId: null,
      occurredAtUtc: params.occurredAtUtc,
      sanitizedSummary: `Guarded command ${outcome} (${code})`,
    });

    let auditEvent: WarehouseAuditEvent | null = null;
    let auditDurablyRecorded = false;
    if (auditBuilt.ok) {
      const appendRes = await this.auditSink.append(auditBuilt.event);
      auditDurablyRecorded = appendRes.ok && appendRes.durablyRecorded && this.auditSink.durable;
      auditEvent = deepFreeze({
        ...auditBuilt.event,
        durablyRecorded: auditDurablyRecorded,
      });
    }

    return deepFreeze({
      allowed: false,
      code,
      reason,
      requestHashSha256,
      auditEvent,
      auditDurablyRecorded,
      reconciliationRequired: false,
      warehousePostingEnabled: false,
      realPostgresVerified: false,
    });
  }

  getOutboxDurability(): { readonly durable: boolean; readonly adapterKind: string } {
    return Object.freeze({
      durable: this.outboxPort.durable,
      adapterKind: this.outboxPort.adapterKind,
    });
  }

  getIdempotencyPort(): IdempotencyPersistencePort {
    return this.idempotencyPort;
  }
}
