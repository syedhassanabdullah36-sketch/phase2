/**
 * P7.16 — Fail-Closed Offline Warehouse Task Replay & Recovery Governance Engine.
 *
 * Pure server-side replay validator reusing canonical `src/shared/events.ts`,
 * P7.05 reliability foundation, and P7.06 warehouse task state machine:
 * - NO durable local queue or PostgreSQL adapter exists in this repository.
 * - Default adapters fail closed (`durable: false`, `crossProcessSafe: false`).
 * - Offline operations are UNTRUSTED REQUESTS — never authoritative decisions.
 * - Every replay is revalidated server-side against current tenant, warehouse,
 *   actor permissions, SoD, sequence order, task version, and task state.
 * - Zero stock-ledger, reservation, financial, or posting capability.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 *
 * Security & Purity Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `parseFloat`, `.toFixed`,
 *   `.localeCompare`, `process.env`, `localStorage`, filesystem, or network.
 * - Hostile input scanning, forged override rejection, and deeply frozen outputs.
 */

import { ActorKind, evaluateGovernanceGuard } from '../../src/shared/security.ts';
import { WAREHOUSE_PERMISSIONS } from '../../src/shared/warehouse.ts';
import {
  ALLOWED_OFFLINE_OPERATION_KINDS,
  ALLOWED_OFFLINE_SYNC_TRANSITIONS,
  MAX_OFFLINE_ATTEMPTS_CAP,
  MAX_OFFLINE_REASON_LENGTH,
  OFFLINE_STATUS_TO_SYNC_OPERATION_STATE,
  OFFLINE_SYNC_TERMINALS,
  OfflineReplayErrorCode,
  UNRESOLVED_OFFLINE_POLICY_DECISIONS,
  WAREHOUSE_OFFLINE_CONTRACT_VERSION,
  WAREHOUSE_OFFLINE_NON_CLAIMS,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  type OfflineOperationId,
  type OfflineOperationQueueItem,
  type OfflineQueuePersistencePort,
  type OfflineReplayReadinessSnapshot,
  type OfflineSyncReplayDecision,
  type OfflineSyncReplayRequest,
  type OfflineSyncStatus,
  type OfflineSyncTransitionDecision,
  type OfflineSyncTransitionRequest,
} from '../../src/shared/warehouseOfflineSyncContracts.ts';
import {
  SOD_REQUIRED_OPERATIONS,
  WarehouseReliabilityErrorCode,
  type IdempotencyPersistencePort,
} from '../../src/shared/warehouseReliabilityContracts.ts';
import {
  WAREHOUSE_TASK_TERMINALS,
  WAREHOUSE_TASK_TRANSITIONS,
} from '../../src/shared/warehouseWorkflowContracts.ts';
import {
  UnavailableDurableIdempotencyAdapter,
  computeCanonicalRequestFingerprintSha256,
  evaluateIdempotencyDecision,
  scanUntrustedInput,
} from './reliabilityFoundation.ts';

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const STRICT_SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

const ALWAYS_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'offlineauthorized',
  'trustclientstate',
  'bypassauth',
  'bypassrbac',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'poststostockledger',
  'mutatestock',
  'mutatereservation',
  'mutatesreservations',
  'consumereservation',
  'issuerefund',
  'issuecreditnote',
  'executewriteoff',
  'executesuppliersettlement',
  'skipidempotency',
  'forceacknowledge',
  'convertuncertaintosuccess',
]);

const FORBIDDEN_NESTED_KEYS: ReadonlySet<string> = new Set([
  'tenantcontext',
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

// ---------------------------------------------------------------------------
// Default Fail-Closed Queue Adapter (Zero Fake Durability)
// ---------------------------------------------------------------------------

export class UnavailableOfflineQueueAdapter implements OfflineQueuePersistencePort {
  public readonly adapterKind = 'unavailable_fail_closed_offline_queue';
  public readonly durable = false;
  public readonly crossProcessSafe = false;
  public readonly realLocalStorageVerified = false as const;

  public async loadTaskSequenceCursor() {
    return Object.freeze({
      status: 'unavailable' as const,
      reason: 'No durable offline queue persistence adapter is configured (RC-DB-01 / RC-IDEM-01).',
    });
  }

  public async loadOperationRecord() {
    return Object.freeze({
      status: 'unavailable' as const,
      reason: 'No durable offline queue persistence adapter is configured (RC-DB-01 / RC-IDEM-01).',
    });
  }
}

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

function isValidBoundedText(raw: unknown, maxLen = MAX_OFFLINE_REASON_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function isPositiveSafeInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1;
}

function isNonNegSafeInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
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
      const isAllowedRootAuthField =
        path === '$' && (key === 'tenantContext' || key === 'principal' || key === 'warehouseAccessGrant');
      const isAllowedPrincipalField =
        path === '$.principal' && PRINCIPAL_ALLOWED_KEYS.has(lower);
      if (!isAllowedRootAuthField && !isAllowedPrincipalField) {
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

// ---------------------------------------------------------------------------
// 1. Offline Sync State Machine Transition Evaluator
// ---------------------------------------------------------------------------

export function evaluateOfflineSyncTransition(
  request: OfflineSyncTransitionRequest,
): OfflineSyncTransitionDecision {
  const deny = (
    code: OfflineReplayErrorCode,
    reason: string,
  ): OfflineSyncTransitionDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      from: request?.from ?? 'pending',
      to: request?.to ?? 'rejected',
      mappedSyncOperationState: OFFLINE_STATUS_TO_SYNC_OPERATION_STATE[request?.from ?? 'pending'],
      isTerminalTarget: OFFLINE_SYNC_TERMINALS.has(request?.to ?? 'rejected'),
    });

  const scan = scanUntrustedInput(request);
  if (!scan.ok) return deny(OfflineReplayErrorCode.HostileInput, scan.reason ?? 'Hostile input rejected.');

  if (!isValidStrictId(request.operationId) || !isValidBoundedText(request.reason)) {
    return deny(OfflineReplayErrorCode.MalformedInput, 'Valid operationId and reason are required.');
  }

  if (OFFLINE_SYNC_TERMINALS.has(request.from)) {
    return deny(
      OfflineReplayErrorCode.TerminalStateLocked,
      `Terminal offline sync state "${request.from}" cannot transition to "${request.to}".`,
    );
  }

  const allowedTargets = ALLOWED_OFFLINE_SYNC_TRANSITIONS[request.from];
  if (!allowedTargets || !allowedTargets.includes(request.to)) {
    return deny(
      OfflineReplayErrorCode.IllegalSyncTransition,
      `Illegal offline sync transition "${request.from}" -> "${request.to}".`,
    );
  }

  if (request.from === 'reconciliation_required' && !request.hasReconciliationEvidence) {
    return deny(
      OfflineReplayErrorCode.ReconciliationRequired,
      'Transitioning out of reconciliation_required requires explicit server reconciliation evidence.',
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Offline sync transition "${request.from}" -> "${request.to}" allowed.`,
    from: request.from,
    to: request.to,
    mappedSyncOperationState: OFFLINE_STATUS_TO_SYNC_OPERATION_STATE[request.to],
    isTerminalTarget: OFFLINE_SYNC_TERMINALS.has(request.to),
  });
}

// ---------------------------------------------------------------------------
// 2. Fail-Closed Offline Operation Replay Evaluator
// ---------------------------------------------------------------------------

export async function evaluateOfflineOperationReplay(
  request: OfflineSyncReplayRequest,
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
  queuePort: OfflineQueuePersistencePort = new UnavailableOfflineQueueAdapter(),
): Promise<OfflineSyncReplayDecision> {
  const item = request?.item;
  const fallbackStatus: OfflineSyncStatus = item?.status ?? 'rejected';

  const deny = (
    code: OfflineReplayErrorCode,
    reason: string,
    resultingStatus: OfflineSyncStatus,
    opts?: {
      readonly autoRetryAllowed?: boolean;
      readonly reconciliationRequired?: boolean;
    },
  ): OfflineSyncReplayDecision =>
    deepFreeze({
      allowed: false,
      code,
      reason,
      operationId: (item?.operationId ?? 'unknown') as OfflineOperationId,
      taskId: (item?.taskId ?? 'unknown') as OfflineOperationQueueItem['taskId'],
      resultingStatus,
      mappedSyncOperationState: OFFLINE_STATUS_TO_SYNC_OPERATION_STATE[resultingStatus],
      duplicateReplayedSafely: false,
      sideEffectsApplied: false,
      autoRetryAllowed: opts?.autoRetryAllowed ?? false,
      reconciliationRequired: opts?.reconciliationRequired ?? false,
      convertedToSuccess: false,
      isAuthoritativeDecision: false,
      durableQueueVerified: Boolean(queuePort?.durable && queuePort?.crossProcessSafe),
      durableIdempotencyVerified: Boolean(idempotencyPort?.durable && idempotencyPort?.crossProcessSafe),
      postsToStockLedger: false,
      mutatesReservations: false,
      executesFinancialAction: false,
      warehousePostingEnabled: false,
    });

  // 1. Hostile-input & forged-claim rejection (never trust offline/client overrides)
  const hostile = scanUntrustedInput(request);
  if (!hostile.ok) {
    return deny(OfflineReplayErrorCode.HostileInput, hostile.reason ?? 'Hostile input rejected.', 'rejected');
  }
  const forged = scanForForgedOverrides(request);
  if (forged !== null) {
    return deny(OfflineReplayErrorCode.ForgedOfflineClaim, forged, 'rejected');
  }

  // 2. Validate core request & disallow posting/financial/reservation bypass operations
  if (
    !item ||
    !isValidStrictId(item.queueItemId) ||
    !isValidStrictId(item.operationId) ||
    !isValidStrictId(item.idempotencyKey) ||
    !isValidStrictId(item.taskId) ||
    !isValidStrictId(item.tenantId) ||
    !isValidStrictId(item.warehouseId) ||
    !isValidStrictId(item.capturedByActorId) ||
    !isValidIsoUtc(item.capturedAtUtc) ||
    !isValidIsoUtc(request.replayAttemptedAtUtc) ||
    !isPositiveSafeInt(item.sequenceNumber) ||
    !isPositiveSafeInt(item.expectedTaskVersion) ||
    !isPositiveSafeInt(request.currentServerTaskVersion) ||
    !isNonNegSafeInt(item.attemptCount) ||
    !isPositiveSafeInt(item.maxAttempts) ||
    item.maxAttempts > MAX_OFFLINE_ATTEMPTS_CAP ||
    typeof item.payloadHashSha256 !== 'string' ||
    !STRICT_SHA256_HEX_PATTERN.test(item.payloadHashSha256) ||
    !item.payload ||
    typeof item.payload !== 'object' ||
    Array.isArray(item.payload)
  ) {
    return deny(
      OfflineReplayErrorCode.MalformedInput,
      'Invalid offline operation queue item, sequence, version, timestamp, or SHA-256 digest.',
      'rejected',
    );
  }

  if (!ALLOWED_OFFLINE_OPERATION_KINDS.has(item.operationKind)) {
    return deny(
      OfflineReplayErrorCode.PostingBypassForbidden,
      `Operation kind "${String(item.operationKind)}" is forbidden in offline replay (no direct stock, reservation, or financial capability).`,
      'rejected',
    );
  }

  // 3. Explicit durable persistence boundary — fail closed when missing/non-durable
  if (!queuePort.durable || !queuePort.crossProcessSafe) {
    return deny(
      OfflineReplayErrorCode.PersistenceUnavailable,
      'Offline replay requires a durable, cross-process safe offline queue adapter (RC-DB-01 / RC-IDEM-01).',
      fallbackStatus,
    );
  }
  if (!idempotencyPort.durable || !idempotencyPort.crossProcessSafe) {
    return deny(
      OfflineReplayErrorCode.PersistenceUnavailable,
      'Offline replay requires a durable, cross-process safe idempotency adapter (RC-IDEM-01 / RC-DB-01).',
      fallbackStatus,
    );
  }

  // 4. Reject retry after terminal acknowledgement or rejection
  if (item.status === 'acknowledged') {
    return deny(
      OfflineReplayErrorCode.RetryAfterAcknowledgement,
      'Operation is already acknowledged; redundant retry rejected.',
      'acknowledged',
    );
  }
  if (item.status === 'rejected') {
    return deny(
      OfflineReplayErrorCode.RetryAfterRejection,
      'Operation is terminally rejected; retry after rejection is forbidden.',
      'rejected',
    );
  }

  // 5. Interrupted sync & ambiguous-commit recovery (never convert uncertainty into success)
  const hasReconciliationRef = isValidStrictId(request.reconciliationEvidenceRefId);
  if (
    (item.priorSyncInterrupted || item.priorOutcomeAmbiguous || item.status === 'reconciliation_required') &&
    !hasReconciliationRef
  ) {
    return deny(
      OfflineReplayErrorCode.ReconciliationRequired,
      'Interrupted sync or ambiguous commit outcome requires server reconciliation before retry (never treated as success).',
      'reconciliation_required',
      { autoRetryAllowed: false, reconciliationRequired: true },
    );
  }

  // 6. Server-side revalidation of tenant, warehouse, actor, AI, RBAC, and SoD
  const tc = request.tenantContext;
  if (
    !tc ||
    tc.source !== 'auth_token' ||
    tc.isolationMode !== 'strict_row_scoped' ||
    !isValidStrictId(tc.tenantId)
  ) {
    return deny(
      OfflineReplayErrorCode.UnverifiedTenantContext,
      'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.',
      'rejected',
    );
  }
  const p = request.principal;
  if (!p || !isValidStrictId(p.actorId) || p.tenantId !== tc.tenantId || item.tenantId !== tc.tenantId) {
    return deny(
      OfflineReplayErrorCode.TenantMismatch,
      'Offline operation tenantId does not match current server-verified TenantContext/principal.',
      'rejected',
    );
  }
  if (p.actorId !== item.capturedByActorId) {
    return deny(
      OfflineReplayErrorCode.ActorMismatch,
      'Offline operation capturedByActorId does not match current authenticated replay principal.',
      'rejected',
    );
  }
  if (p.actorKind === ActorKind.AiAgent) {
    return deny(
      OfflineReplayErrorCode.AiMutationForbidden,
      'AI actors are permanently prohibited from replaying mutating offline warehouse operations (NO_AI).',
      'rejected',
    );
  }

  const gov = evaluateGovernanceGuard({
    principal: p,
    targetTenantId: tc.tenantId,
    requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
    isStateMutating: true,
  });
  if (!gov.allowed) {
    return deny(
      OfflineReplayErrorCode.PermissionDenied,
      `Current server permission check denied (possibly revoked since offline capture): ${gov.reason}`,
      'rejected',
    );
  }

  const grant = request.warehouseAccessGrant;
  if (!grant || grant.status !== 'explicit_allowlist' || grant.source !== 'server_verified_allowlist') {
    return deny(
      OfflineReplayErrorCode.WarehouseAccessUnavailable,
      'Server-verified WarehouseAccessGrant allowlist is unavailable (MW-GAP-10).',
      'retryable',
    );
  }
  if (grant.tenantId !== tc.tenantId) {
    return deny(OfflineReplayErrorCode.TenantMismatch, 'WarehouseAccessGrant tenant mismatch.', 'rejected');
  }
  if (!new Set<string>(grant.allowedWarehouseIds).has(item.warehouseId)) {
    return deny(
      OfflineReplayErrorCode.WarehouseAccessDenied,
      `Current actor is no longer authorized for warehouse "${item.warehouseId}".`,
      'rejected',
    );
  }

  if (item.sodOperation !== null) {
    if (!SOD_REQUIRED_OPERATIONS.has(item.sodOperation)) {
      return deny(OfflineReplayErrorCode.MalformedInput, 'Unknown SoD operation.', 'rejected');
    }
    if (!isValidStrictId(item.initiatorActorId) || item.initiatorActorId === p.actorId) {
      return deny(
        OfflineReplayErrorCode.SodViolation,
        `SoD violation for "${item.sodOperation}": approver cannot equal initiator.`,
        'rejected',
      );
    }
    if (!isValidStrictId(item.approvalRefId)) {
      return deny(
        OfflineReplayErrorCode.MissingApprovalEvidence,
        `SoD operation "${item.sodOperation}" requires a valid approvalRefId.`,
        'rejected',
      );
    }
  }

  // 7. Max attempt enforcement
  if (item.attemptCount >= item.maxAttempts) {
    return deny(
      OfflineReplayErrorCode.MaxAttemptsExceeded,
      `Operation exceeded maxAttempts (${item.maxAttempts}).`,
      'rejected',
    );
  }

  // 8. Recompute canonical SHA-256 fingerprint and detect payload tampering/conflict
  const fp = computeCanonicalRequestFingerprintSha256(`warehouse.offline.${item.operationKind}`, {
    operationId: item.operationId,
    taskId: item.taskId,
    operationKind: item.operationKind,
    targetTaskStatus: item.targetTaskStatus,
    sequenceNumber: item.sequenceNumber,
    expectedTaskVersion: item.expectedTaskVersion,
    payload: item.payload,
  });
  if (!fp.ok) {
    return deny(OfflineReplayErrorCode.HostileInput, fp.reason, 'rejected');
  }
  if (fp.digestSha256 !== item.payloadHashSha256) {
    return deny(
      OfflineReplayErrorCode.PayloadConflict,
      'Offline payload SHA-256 digest does not match declared payloadHashSha256.',
      'conflicted',
    );
  }

  // 9. Durable idempotency check (handles duplicate replays, payload conflicts, in-flight, ambiguous commit)
  const idem = await evaluateIdempotencyDecision(idempotencyPort, {
    tenantId: tc.tenantId,
    operationType: `warehouse.offline.${item.operationKind}`,
    idempotencyKey: item.idempotencyKey,
    requestHashSha256: fp.digestSha256,
  });
  if (idem.kind === 'persistence_unavailable') {
    return deny(OfflineReplayErrorCode.PersistenceUnavailable, idem.reason, fallbackStatus);
  }
  if (idem.kind === 'cross_tenant_denied') {
    return deny(OfflineReplayErrorCode.TenantMismatch, idem.reason, 'rejected');
  }
  if (idem.kind === 'conflict_payload_mismatch') {
    return deny(OfflineReplayErrorCode.PayloadConflict, idem.reason, 'conflicted');
  }
  if (idem.kind === 'in_progress_concurrent') {
    return deny(
      OfflineReplayErrorCode.ConcurrentSyncInProgress,
      idem.reason,
      'reconciliation_required',
      { autoRetryAllowed: false, reconciliationRequired: true },
    );
  }
  if (idem.kind === 'ambiguous_outcome_reconciliation_required' || idem.reconciliationRequired) {
    return deny(
      OfflineReplayErrorCode.ReconciliationRequired,
      idem.reason,
      'reconciliation_required',
      { autoRetryAllowed: false, reconciliationRequired: true },
    );
  }
  if (idem.kind === 'replay_completed') {
    return deepFreeze({
      allowed: true,
      code: null,
      reason: 'Verified duplicate offline operation replayed idempotently with zero duplicate side effects.',
      operationId: item.operationId,
      taskId: item.taskId,
      resultingStatus: 'acknowledged',
      mappedSyncOperationState: OFFLINE_STATUS_TO_SYNC_OPERATION_STATE.acknowledged,
      duplicateReplayedSafely: true,
      sideEffectsApplied: false,
      autoRetryAllowed: false,
      reconciliationRequired: false,
      convertedToSuccess: false,
      isAuthoritativeDecision: false,
      durableQueueVerified: true,
      durableIdempotencyVerified: true,
      postsToStockLedger: false,
      mutatesReservations: false,
      executesFinancialAction: false,
      warehousePostingEnabled: false,
    });
  }
  if (!idem.allowExecution || idem.code === WarehouseReliabilityErrorCode.InvalidIdempotencyKey) {
    return deny(OfflineReplayErrorCode.MalformedInput, idem.reason, 'rejected');
  }

  // 10. Durable queue record check (same operationId with different payload / duplicate)
  const existing = await queuePort.loadOperationRecord(tc.tenantId, item.operationId);
  if (existing.status === 'unavailable') {
    return deny(OfflineReplayErrorCode.PersistenceUnavailable, existing.reason, fallbackStatus);
  }
  if (existing.status === 'found') {
    const rec = existing.record;
    if (rec.tenantId !== tc.tenantId) {
      return deny(
        OfflineReplayErrorCode.TenantMismatch,
        'Stored offline operation record belongs to a different tenant.',
        'rejected',
      );
    }
    if (rec.operationId !== item.operationId || rec.taskId !== item.taskId) {
      return deny(
        OfflineReplayErrorCode.PayloadConflict,
        'Stored offline operation record does not match requested operationId/taskId.',
        'conflicted',
      );
    }
    if (rec.payloadHashSha256 !== item.payloadHashSha256) {
      return deny(
        OfflineReplayErrorCode.PayloadConflict,
        `Operation ID "${item.operationId}" already exists with a different payloadHashSha256.`,
        'conflicted',
      );
    }
    if (rec.status === 'acknowledged') {
      return deepFreeze({
        allowed: true,
        code: null,
        reason: 'Operation ID already acknowledged with matching payload; duplicate replay produced zero side effects.',
        operationId: item.operationId,
        taskId: item.taskId,
        resultingStatus: 'acknowledged',
        mappedSyncOperationState: OFFLINE_STATUS_TO_SYNC_OPERATION_STATE.acknowledged,
        duplicateReplayedSafely: true,
        sideEffectsApplied: false,
        autoRetryAllowed: false,
        reconciliationRequired: false,
        convertedToSuccess: false,
        isAuthoritativeDecision: false,
        durableQueueVerified: true,
        durableIdempotencyVerified: true,
        postsToStockLedger: false,
        mutatesReservations: false,
        executesFinancialAction: false,
        warehousePostingEnabled: false,
      });
    }
    if (rec.status === 'rejected') {
      return deny(
        OfflineReplayErrorCode.RetryAfterRejection,
        'Stored operation record is terminally rejected.',
        'rejected',
      );
    }
    if (rec.status === 'reconciliation_required' && !hasReconciliationRef) {
      return deny(
        OfflineReplayErrorCode.ReconciliationRequired,
        'Stored operation record requires reconciliation before retry.',
        'reconciliation_required',
        { autoRetryAllowed: false, reconciliationRequired: true },
      );
    }
    if (rec.status !== 'retryable') {
      return deny(
        OfflineReplayErrorCode.DuplicateOperation,
        `Duplicate operationId "${item.operationId}" in status "${rec.status}".`,
        rec.status,
      );
    }
  }

  // 11. Strict monotonic task sequence ordering check
  const cursorRes = await queuePort.loadTaskSequenceCursor(tc.tenantId, item.taskId);
  if (cursorRes.status === 'unavailable') {
    return deny(OfflineReplayErrorCode.PersistenceUnavailable, cursorRes.reason, fallbackStatus);
  }
  const lastSeq = cursorRes.status === 'found' ? cursorRes.cursor.lastAppliedSequence : 0;
  if (item.sequenceNumber <= lastSeq) {
    return deny(
      OfflineReplayErrorCode.OutOfOrderOperation,
      `Out-of-order replay: sequenceNumber ${item.sequenceNumber} <= lastAppliedSequence ${lastSeq}.`,
      'conflicted',
    );
  }
  if (item.sequenceNumber > lastSeq + 1) {
    return deny(
      OfflineReplayErrorCode.OutOfOrderOperation,
      `Sequence gap detected: expected ${lastSeq + 1}, received ${item.sequenceNumber}.`,
      'retryable',
      { autoRetryAllowed: false },
    );
  }

  // 12. Task version optimistic concurrency & P7.06 state-machine validation
  if (item.expectedTaskVersion !== request.currentServerTaskVersion) {
    return deny(
      OfflineReplayErrorCode.StaleTaskVersion,
      `Stale task version: offline expected v${item.expectedTaskVersion}, server is v${request.currentServerTaskVersion}.`,
      'conflicted',
    );
  }
  if (WAREHOUSE_TASK_TERMINALS.has(request.currentServerTaskStatus)) {
    return deny(
      OfflineReplayErrorCode.TerminalStateLocked,
      `Current server task status "${request.currentServerTaskStatus}" is terminal and cannot accept offline transitions.`,
      'rejected',
    );
  }
  const legalEdge = WAREHOUSE_TASK_TRANSITIONS.some(
    (rule) => rule.from === request.currentServerTaskStatus && rule.to === item.targetTaskStatus,
  );
  if (!legalEdge) {
    return deny(
      OfflineReplayErrorCode.InvalidTaskTransition,
      `Illegal warehouse task transition "${request.currentServerTaskStatus}" -> "${item.targetTaskStatus}".`,
      'rejected',
    );
  }

  // 13. Validated non-posting request envelope (WAREHOUSE_POSTING_DISABLED unchanged)
  return deepFreeze({
    allowed: true,
    code: null,
    reason: 'Offline task operation revalidated server-side as a non-posting request (WAREHOUSE_POSTING_DISABLED; zero stock, reservation, or financial mutation).',
    operationId: item.operationId,
    taskId: item.taskId,
    resultingStatus: 'acknowledged',
    mappedSyncOperationState: OFFLINE_STATUS_TO_SYNC_OPERATION_STATE.acknowledged,
    duplicateReplayedSafely: false,
    sideEffectsApplied: false,
    autoRetryAllowed: false,
    reconciliationRequired: false,
    convertedToSuccess: false,
    isAuthoritativeDecision: false,
    durableQueueVerified: true,
    durableIdempotencyVerified: true,
    postsToStockLedger: false,
    mutatesReservations: false,
    executesFinancialAction: false,
    warehousePostingEnabled: false,
  });
}

export function inspectOfflineReplayReadiness(
  idempotencyPort: IdempotencyPersistencePort = new UnavailableDurableIdempotencyAdapter(),
  queuePort: OfflineQueuePersistencePort = new UnavailableOfflineQueueAdapter(),
): OfflineReplayReadinessSnapshot {
  return deepFreeze({
    contractVersion: WAREHOUSE_OFFLINE_CONTRACT_VERSION,
    nonClaims: WAREHOUSE_OFFLINE_NON_CLAIMS,
    unresolvedPolicies: UNRESOLVED_OFFLINE_POLICY_DECISIONS,
    openBlockers: WAREHOUSE_RELIABILITY_BLOCKERS,
    queueAdapterKind: queuePort.adapterKind,
    queueDurable: queuePort.durable,
    idempotencyAdapterKind: idempotencyPort.adapterKind,
    idempotencyDurable: idempotencyPort.durable,
    idempotencyCrossProcessSafe: idempotencyPort.crossProcessSafe,
  });
}
