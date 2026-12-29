/**
 * P9.15 — Pure, Fail-Closed Offline Persistence & Synchronization Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators over
 * `src/shared/vanOfflineSyncContracts.ts`:
 * - Hostile-input scanning (prototype pollution, accessors, symbols, circular refs,
 *   depth/node overflows, client posting/auth/durability bypass keys).
 * - Operation envelope integrity, stable IDs, tenant/device isolation, SHA-256
 *   payload mutation detection, duplicate replay checks, retry bounds, superseded
 *   and unknown-commit-outcome guards, and strict server ack validation.
 * - Dependency-graph validation (missing deps, DFS cycle detection, cross-tenant
 *   deps, topological replay order, replay-before-dependency-ack blocking, and
 *   out-of-order / duplicate sequence detection).
 * - Transition guards enforcing terminal state locks, non-retryable failure locks,
 *   actor/role checks, non-AI gating, stale version rejection, and reason capture.
 * - Checkpoint validation rejecting expired, cross-scope, or gap-skipping records.
 * - Deterministic non-mutating batch summary builder with strict non-claims.
 * - Zero `Date.now`, `new Date`, `Math.random`, DOM, or Node I/O.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import {
  MAX_OFFLINE_BATCH_OPERATIONS,
  MAX_OFFLINE_CHECKPOINT_IDS,
  MAX_OFFLINE_DEPENDENCIES_PER_OP,
  MAX_OFFLINE_GRAPH_NODES,
  MAX_OFFLINE_RETRIES_CAP,
  MAX_OFFLINE_SEQUENCE_NUMBER,
  MAX_OFFLINE_TEXT_LENGTH,
  SUPPORTED_VAN_OFFLINE_PAYLOAD_VERSIONS,
  VAN_OFFLINE_ALLOWED_TRANSITION_ROLES,
  VAN_OFFLINE_CONFLICT_KINDS,
  VAN_OFFLINE_FAILURE_KINDS,
  VAN_OFFLINE_LIFECYCLE_STATUSES,
  VAN_OFFLINE_NON_RETRYABLE_FAILURE_KINDS,
  VAN_OFFLINE_OPERATION_TYPE_SET,
  VAN_OFFLINE_SYNC_CONTRACT_VERSION,
  VAN_OFFLINE_SYNC_NON_CLAIMS,
  VAN_OFFLINE_TERMINAL_STATUSES,
  VAN_OFFLINE_TRANSITION_RULES,
  VAN_OFFLINE_UNRESOLVED_STATUSES,
  VanOfflineSyncErrorCode,
  type TransitionOfflineOperationRequest,
  type VanOfflineAuthorityAvailability,
  type VanOfflineBatchId,
  type VanOfflineCheckpointRecord,
  type VanOfflineConflictKind,
  type VanOfflineLifecycleStatus,
  type VanOfflineOperationEnvelope,
  type VanOfflineOperationId,
  type VanOfflineSyncBatchSummary,
} from './vanOfflineSyncContracts.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';

// ---------------------------------------------------------------------------
// Public Result, Context & Graph Output Types
// ---------------------------------------------------------------------------

export interface VanOfflineSyncFinding {
  readonly code: VanOfflineSyncErrorCode;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanOfflineSyncResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanOfflineSyncFinding[] };

export interface VanOfflinePriorOperationRef {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly payloadDigestSha256: string;
  readonly status: VanOfflineLifecycleStatus;
}

export interface VanOfflineOperationValidationContext {
  readonly expectedTenantId: string;
  readonly expectedDeviceId?: string;
  readonly expectedSessionId?: string;
  readonly expectedVanTripId?: string;
  readonly currentAsOfUtc: string;
  /** Maps `operationId -> prior recorded operation` for duplicate/mutation checks. */
  readonly priorOperationsById?: ReadonlyMap<string, VanOfflinePriorOperationRef>;
  /** Maps `idempotencyKey -> prior recorded operation` for key-reuse checks. */
  readonly priorOperationsByIdempotencyKey?: ReadonlyMap<string, VanOfflinePriorOperationRef>;
  readonly enforceExpiry?: boolean;
}

export interface VanOfflineDependencyGraphContext {
  readonly expectedTenantId: string;
  readonly expectedDeviceId?: string;
  readonly expectedSessionId?: string;
  /** Already-acknowledged operation IDs outside the current batch (optional). */
  readonly externallyAcknowledgedIds?: ReadonlySet<string>;
  /** Expected sequence numbers already acknowledged before this batch (optional). */
  readonly lastAcknowledgedSequence?: number;
  readonly requireContiguousSequence?: boolean;
}

export interface VanOfflineDependencyGraphResult {
  readonly topologicalOrderIds: readonly VanOfflineOperationId[];
  readonly totalOperations: number;
  readonly isAcyclic: true;
  readonly hasOutOfOrderReplay: false;
}

export interface VanOfflineCheckpointContext {
  readonly expectedTenantId: string;
  readonly expectedDeviceId: string;
  readonly expectedSessionId: string;
  readonly currentAsOfUtc: string;
  readonly knownOperations: readonly VanOfflineOperationEnvelope[];
}

export interface VanOfflineTransitionOutcome {
  readonly operationId: VanOfflineOperationId;
  readonly fromStatus: VanOfflineLifecycleStatus;
  readonly toStatus: VanOfflineLifecycleStatus;
  readonly nextVersion: number;
  readonly isTerminalTarget: boolean;
}

// ---------------------------------------------------------------------------
// Internal Constants & Pure Helpers
// ---------------------------------------------------------------------------

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
const SAFE_ID_REGEX = /^[A-Za-z0-9._:-]{3,128}$/;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 2_000;

const CLIENT_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypassauthentication',
  'bypasssod',
  'bypassidempotency',
  'skiprevalidation',
  'skipservervalidation',
  'forceresolveconflict',
  'autoresolveconflict',
  'markpersisted',
  'markdurable',
  'executestockmovement',
  'createstokemovement',
  'createstockmovement',
  'createsalesorder',
  'approvecredit',
  'approvediscount',
  'postreceipt',
  'postexpense',
  'createreturn',
  'approvedelivery',
  'overrideauthority',
  'enablewarehouseposting',
  'exactonceguaranteed',
  'isauthoritative',
  'islivesync',
  'clienttimestampauthoritative',
  'treatlocalackasserver',
  'forcelocalackaccepted',
]);

const REQUIRED_NON_CLAIM_FALSE_KEYS: readonly (keyof typeof VAN_OFFLINE_SYNC_NON_CLAIMS)[] = [
  'isDurableStorageImplemented',
  'providesExactlyOnceExecution',
  'isLiveSynchronization',
  'authorizesStockMovements',
  'createsAuthoritativeSalesOrders',
  'approvesCreditOrDiscounts',
  'postsReceiptsOrExpenses',
  'createsAuthoritativeReturns',
  'approvesDeliveryConfirmations',
  'bypassesAuthentication',
  'bypassesServerIdempotency',
  'treatsClientTimestampAsAuthoritative',
  'treatsLocalAckAsServerAcceptance',
  'autoResolvesBusinessConflicts',
  'enablesWarehousePosting',
  'providesConcurrencySafety',
  'isPersisted',
];

function addFinding(
  findings: VanOfflineSyncFinding[],
  code: VanOfflineSyncErrorCode,
  path: string,
  message: string,
  severity: 'blocking' | 'warning' = 'blocking',
): void {
  findings.push({ code, severity, path, message });
}

function finalize<T>(value: T, findings: VanOfflineSyncFinding[]): VanOfflineSyncResult<T> {
  const hasBlocking = findings.some((f) => f.severity === 'blocking');
  if (hasBlocking) {
    return Object.freeze({ ok: false as const, findings: Object.freeze([...findings]) });
  }
  const emptyFindings: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, findings: emptyFindings });
}

function isNonEmptySafeString(value: unknown, maxLen: number = MAX_OFFLINE_TEXT_LENGTH): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxLen &&
    !CONTROL_CHAR_REGEX.test(value)
  );
}

function isSafeIdentifier(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_REGEX.test(value);
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_REGEX.test(value);
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafePositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pure UTC ISO-8601 (`YYYY-MM-DDTHH:mm:ss(.sss)?Z`) to epoch milliseconds
 * WITHOUT `Date.now()` or `new Date()`.
 */
function parseIsoUtcEpochMs(iso: string): number | null {
  if (!isValidIsoUtcTimestamp(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const msStr = match[7] ?? '0';
  const ms = Number(msStr.padEnd(3, '0'));

  // Days from civil date (Howard Hinnant's algorithm, pure integer math)
  const yAdj = month <= 2 ? year - 1 : year;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const mAdj = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mAdj + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const daysSinceEpoch = era * 146097 + doe - 719468;

  const totalSeconds = daysSinceEpoch * 86_400 + hour * 3_600 + minute * 60 + second;
  return totalSeconds * 1_000 + ms;
}

function compareStringsLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Hostile-input scanner inspecting own keys descriptors without triggering
 * getter traps, rejecting prototype pollution, symbols, circular refs,
 * depth/node overflows, and authority/durability bypass keys.
 */
function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VanOfflineSyncFinding[],
): boolean {
  let nodeCount = 0;
  const seen = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.HostileInput,
        path,
        `Input exceeds maximum nesting depth (${MAX_SCAN_DEPTH}).`,
      );
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.HostileInput,
        path,
        `Forbidden value type '${typeof node}' detected.`,
      );
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') {
      return;
    }
    if (seen.has(node)) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.HostileInput,
        path,
        'Circular reference detected in input.',
      );
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.HostileInput,
        path,
        `Input exceeds maximum node count (${MAX_SCAN_NODES}).`,
      );
      ok = false;
      return;
    }

    seen.add(node);

    const ownSymbols = Object.getOwnPropertySymbols(node);
    if (ownSymbols.length > 0) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.HostileInput,
        path,
        'Symbol keys are forbidden in offline sync inputs.',
      );
      ok = false;
      return;
    }

    const keys = Object.getOwnPropertyNames(node);
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype key '${key}' detected.`,
        );
        ok = false;
        return;
      }

      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (CLIENT_BYPASS_KEYS.has(normalizedKey)) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.BypassClaimForbidden,
          `${path}.${key}`,
          `Forbidden client bypass/authority key '${key}' detected.`,
        );
        ok = false;
        return;
      }

      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (!descriptor) continue;
      if (typeof descriptor.get === 'function' || typeof descriptor.set === 'function') {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property '${key}' is forbidden (getter/setter trap guard).`,
        );
        ok = false;
        return;
      }

      // Skip array length / non-index metadata when iterating arrays
      if (Array.isArray(node) && key === 'length') continue;

      visit(descriptor.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
  }

  visit(root, rootPath, 0);
  return ok;
}

function validateNonClaims(
  nonClaims: unknown,
  path: string,
  findings: VanOfflineSyncFinding[],
): void {
  if (!isRecord(nonClaims)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.NonClaimBoundaryBreach,
      path,
      'authorityNonClaims object is required.',
    );
    return;
  }
  for (const key of REQUIRED_NON_CLAIM_FALSE_KEYS) {
    if (nonClaims[key] !== false) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.NonClaimBoundaryBreach,
        `${path}.${key}`,
        `Non-claim invariant '${key}' must strictly be false.`,
      );
    }
  }
  if (nonClaims.warehousePostingFlag !== 'WAREHOUSE_POSTING_DISABLED') {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.NonClaimBoundaryBreach,
      `${path}.warehousePostingFlag`,
      "warehousePostingFlag must remain 'WAREHOUSE_POSTING_DISABLED'.",
    );
  }
  if (nonClaims.aiAuthorityLevel !== VAN_OFFLINE_SYNC_NON_CLAIMS.aiAuthorityLevel) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.AiActorForbidden,
      `${path}.aiAuthorityLevel`,
      'aiAuthorityLevel must remain AiAuthorityLevel.None.',
    );
  }
}

function validateServerAckRef(
  ack: unknown,
  op: {
    readonly operationId: string;
    readonly tenantId: string;
    readonly payloadDigestSha256: string;
  },
  path: string,
  findings: VanOfflineSyncFinding[],
): void {
  if (!isRecord(ack)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidServerAck,
      path,
      'serverAckRef must be an object.',
    );
    return;
  }
  if (!isSafeIdentifier(ack.ackId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidServerAck,
      `${path}.ackId`,
      'ackId must be a valid safe identifier.',
    );
  }
  if (ack.isLocalQueueAck !== false) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.LocalAckAsServerAcceptance,
      `${path}.isLocalQueueAck`,
      'Local queue acknowledgement must never be treated as authoritative server acceptance.',
    );
  }
  if (ack.serverRevalidated !== true) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidServerAck,
      `${path}.serverRevalidated`,
      'Server acknowledgement must assert serverRevalidated === true.',
    );
  }
  if (ack.operationId !== op.operationId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidServerAck,
      `${path}.operationId`,
      'serverAckRef.operationId does not match operation envelope operationId.',
    );
  }
  if (ack.tenantId !== op.tenantId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.TenantMismatch,
      `${path}.tenantId`,
      'serverAckRef.tenantId does not match operation envelope tenantId.',
    );
  }
  if (ack.payloadDigestSha256 !== op.payloadDigestSha256) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.PayloadMutationConflict,
      `${path}.payloadDigestSha256`,
      'serverAckRef.payloadDigestSha256 does not match operation envelope digest.',
    );
  }
  if (!isSafePositiveInt(ack.serverSequenceRef)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidServerAck,
      `${path}.serverSequenceRef`,
      'serverSequenceRef must be a positive safe integer.',
    );
  }
  if (!isValidIsoUtcTimestamp(ack.serverAcknowledgedAtUtc)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidTimestamp,
      `${path}.serverAcknowledgedAtUtc`,
      'serverAcknowledgedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
}

function validateConflictRecord(
  conflict: unknown,
  opTenantId: string,
  opId: string,
  path: string,
  findings: VanOfflineSyncFinding[],
): void {
  if (!isRecord(conflict)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      path,
      'Conflict record must be an object.',
    );
    return;
  }
  if (!isSafeIdentifier(conflict.conflictId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      `${path}.conflictId`,
      'conflictId must be a valid safe identifier.',
    );
  }
  if (conflict.operationId !== opId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      `${path}.operationId`,
      'Conflict operationId must match enclosing operationId.',
    );
  }
  if (conflict.tenantId !== opTenantId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.TenantMismatch,
      `${path}.tenantId`,
      'Conflict tenantId must match enclosing tenantId.',
    );
  }
  if (!(VAN_OFFLINE_CONFLICT_KINDS as readonly string[]).includes(conflict.kind as string)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      `${path}.kind`,
      `Unsupported conflict kind '${String(conflict.kind)}'.`,
    );
  }
  if (conflict.autoResolved !== false) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.ConflictAutoResolutionForbidden,
      `${path}.autoResolved`,
      'Business conflicts must never be auto-resolved offline.',
    );
  }
  const validResolutionStates = new Set([
    'unresolved',
    'pending_server_revalidation',
    'escalated',
  ]);
  if (!validResolutionStates.has(conflict.resolutionState as string)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.ConflictAutoResolutionForbidden,
      `${path}.resolutionState`,
      `Invalid conflict resolutionState '${String(conflict.resolutionState)}'.`,
    );
  }
  if (!isValidIsoUtcTimestamp(conflict.detectedAtUtc)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidTimestamp,
      `${path}.detectedAtUtc`,
      'detectedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (!isNonEmptySafeString(conflict.detail)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      `${path}.detail`,
      'Conflict detail must be a non-empty safe string.',
    );
  }
}

// ---------------------------------------------------------------------------
// 1. Authority Availability Guard (Fail-Closed)
// ---------------------------------------------------------------------------

export function assertOfflineSyncAuthorityAvailable(
  availability: unknown,
): VanOfflineSyncResult<VanOfflineAuthorityAvailability> {
  const findings: VanOfflineSyncFinding[] = [];
  if (!scanHostileInput(availability, 'availability', findings)) {
    return finalize(null as unknown as VanOfflineAuthorityAvailability, findings);
  }
  if (!isRecord(availability)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.AuthorityUnavailable,
      'availability',
      'Authority availability descriptor must be an object.',
    );
    return finalize(null as unknown as VanOfflineAuthorityAvailability, findings);
  }

  const adapterKeys = [
    'offlineQueueAdapter',
    'idempotencyStoreAdapter',
    'syncTransportAdapter',
    'serverAuthAdapter',
    'checkpointStoreAdapter',
    'auditSinkAdapter',
  ] as const;

  for (const key of adapterKeys) {
    const state = availability[key];
    if (state !== 'available') {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.AuthorityUnavailable,
        `availability.${key}`,
        `Required offline sync adapter '${key}' is '${String(state)}' (must be 'available').`,
      );
    }
  }

  if (availability.isOfflineSyncAuthorityReady !== false) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.NonClaimBoundaryBreach,
      'availability.isOfflineSyncAuthorityReady',
      'Pure P9.15 layer must never claim live offline sync authority readiness.',
    );
  }

  return finalize(availability as unknown as VanOfflineAuthorityAvailability, findings);
}

// ---------------------------------------------------------------------------
// 2. Single Offline Operation Validator
// ---------------------------------------------------------------------------

export function validateOfflineOperation(
  operation: unknown,
  context: VanOfflineOperationValidationContext,
): VanOfflineSyncResult<VanOfflineOperationEnvelope> {
  const findings: VanOfflineSyncFinding[] = [];
  if (!scanHostileInput(operation, 'operation', findings)) {
    return finalize(null as unknown as VanOfflineOperationEnvelope, findings);
  }
  if (!isRecord(operation)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation',
      'Offline operation must be an object.',
    );
    return finalize(null as unknown as VanOfflineOperationEnvelope, findings);
  }

  if (operation.contractVersion !== VAN_OFFLINE_SYNC_CONTRACT_VERSION) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.contractVersion',
      `contractVersion must equal '${VAN_OFFLINE_SYNC_CONTRACT_VERSION}'.`,
    );
  }

  if (!isSafeIdentifier(operation.operationId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.operationId',
      'operationId must be a stable safe identifier.',
    );
  }
  if (!isSafeIdentifier(operation.idempotencyKey)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidIdempotencyKey,
      'operation.idempotencyKey',
      'idempotencyKey must be a stable safe identifier.',
    );
  }
  if (!isSafeIdentifier(operation.tenantId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.tenantId',
      'tenantId must be a valid safe identifier.',
    );
  } else if (operation.tenantId !== context.expectedTenantId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.TenantMismatch,
      'operation.tenantId',
      `Operation tenantId '${operation.tenantId}' does not match expected '${context.expectedTenantId}'.`,
    );
  }

  if (!isSafeIdentifier(operation.deviceId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.deviceId',
      'deviceId must be a valid safe identifier.',
    );
  } else if (context.expectedDeviceId && operation.deviceId !== context.expectedDeviceId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.DeviceMismatch,
      'operation.deviceId',
      `Operation deviceId '${operation.deviceId}' does not match expected '${context.expectedDeviceId}'.`,
    );
  }

  if (!isSafeIdentifier(operation.sessionId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.sessionId',
      'sessionId must be a valid safe identifier.',
    );
  } else if (context.expectedSessionId && operation.sessionId !== context.expectedSessionId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.SessionMismatch,
      'operation.sessionId',
      `Operation sessionId '${operation.sessionId}' does not match expected '${context.expectedSessionId}'.`,
    );
  }

  if (!isSafeIdentifier(operation.vanTripId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.vanTripId',
      'vanTripId must be a valid safe identifier.',
    );
  } else if (context.expectedVanTripId && operation.vanTripId !== context.expectedVanTripId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.vanTripId',
      `Operation vanTripId '${operation.vanTripId}' does not match expected '${context.expectedVanTripId}'.`,
    );
  }

  if (!isSafeIdentifier(operation.actorId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.actorId',
      'actorId must be a valid safe identifier.',
    );
  }
  if (operation.actorKind === ActorKind.AiAgent) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.AiActorForbidden,
      'operation.actorKind',
      'AI agents are forbidden from authoring or replaying van offline operations.',
    );
  } else if (
    operation.actorKind !== ActorKind.HumanUser &&
    operation.actorKind !== ActorKind.ServiceAccount
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.actorKind',
      `Invalid actorKind '${String(operation.actorKind)}'.`,
    );
  }

  if (!VAN_OFFLINE_OPERATION_TYPE_SET.has(operation.operationType as string)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.UnsupportedOperationType,
      'operation.operationType',
      `Unsupported operationType '${String(operation.operationType)}'.`,
    );
  }

  if (
    !(SUPPORTED_VAN_OFFLINE_PAYLOAD_VERSIONS as readonly number[]).includes(
      operation.payloadVersion as number,
    )
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.UnsupportedPayloadVersion,
      'operation.payloadVersion',
      `Unsupported payloadVersion '${String(operation.payloadVersion)}'.`,
    );
  }

  if (!isSha256Hex(operation.payloadDigestSha256)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidDigest,
      'operation.payloadDigestSha256',
      'payloadDigestSha256 must be a lowercase 64-character SHA-256 hex digest.',
    );
  }

  if (
    !isSafePositiveInt(operation.clientSequenceNumber) ||
    operation.clientSequenceNumber > MAX_OFFLINE_SEQUENCE_NUMBER
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidSequenceNumber,
      'operation.clientSequenceNumber',
      `clientSequenceNumber must be an integer between 1 and ${MAX_OFFLINE_SEQUENCE_NUMBER}.`,
    );
  }

  if (!isSafeNonNegativeInt(operation.expectedAggregateVersion)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.expectedAggregateVersion',
      'expectedAggregateVersion must be a non-negative safe integer.',
    );
  }

  if (!Array.isArray(operation.dependsOnOperationIds)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.dependsOnOperationIds',
      'dependsOnOperationIds must be an array.',
    );
  } else {
    if (operation.dependsOnOperationIds.length > MAX_OFFLINE_DEPENDENCIES_PER_OP) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.GraphLimitExceeded,
        'operation.dependsOnOperationIds',
        `dependsOnOperationIds exceeds max (${MAX_OFFLINE_DEPENDENCIES_PER_OP}).`,
      );
    }
    const seenDeps = new Set<string>();
    operation.dependsOnOperationIds.forEach((depId, idx) => {
      if (!isSafeIdentifier(depId)) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.MalformedInput,
          `operation.dependsOnOperationIds[${idx}]`,
          'Dependency operationId must be a valid safe identifier.',
        );
      } else if (depId === operation.operationId) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.DependencyCycle,
          `operation.dependsOnOperationIds[${idx}]`,
          'Operation cannot depend on itself.',
        );
      } else if (seenDeps.has(depId)) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.MalformedInput,
          `operation.dependsOnOperationIds[${idx}]`,
          `Duplicate dependency '${depId}' detected.`,
        );
      } else {
        seenDeps.add(depId);
      }
    });
  }

  if (operation.clientOrderIsAuthoritative !== false) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.ClientTimestampAuthoritative,
      'operation.clientOrderIsAuthoritative',
      'Client sequence ordering and timestamps must never be treated as authoritative.',
    );
  }

  const createdMs = isValidIsoUtcTimestamp(operation.clientCreatedAtUtc)
    ? parseIsoUtcEpochMs(operation.clientCreatedAtUtc)
    : null;
  if (createdMs === null) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidTimestamp,
      'operation.clientCreatedAtUtc',
      'clientCreatedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }

  const expiresMs = isValidIsoUtcTimestamp(operation.expiresAtUtc)
    ? parseIsoUtcEpochMs(operation.expiresAtUtc)
    : null;
  if (expiresMs === null) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidTimestamp,
      'operation.expiresAtUtc',
      'expiresAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }

  const asOfMs = parseIsoUtcEpochMs(context.currentAsOfUtc);
  if (asOfMs === null) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidTimestamp,
      'context.currentAsOfUtc',
      'context.currentAsOfUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }

  if (createdMs !== null && expiresMs !== null && expiresMs <= createdMs) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidChronology,
      'operation.expiresAtUtc',
      'expiresAtUtc must be strictly after clientCreatedAtUtc.',
    );
  }

  if (operation.syncedAtUtc !== null) {
    const syncedMs = isValidIsoUtcTimestamp(operation.syncedAtUtc)
      ? parseIsoUtcEpochMs(operation.syncedAtUtc)
      : null;
    if (syncedMs === null) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.InvalidTimestamp,
        'operation.syncedAtUtc',
        'syncedAtUtc must be null or a valid ISO-8601 UTC timestamp.',
      );
    } else if (createdMs !== null && syncedMs < createdMs) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.InvalidChronology,
        'operation.syncedAtUtc',
        'syncedAtUtc must not precede clientCreatedAtUtc.',
      );
    }
  }

  const status = operation.status as VanOfflineLifecycleStatus;
  if (!(VAN_OFFLINE_LIFECYCLE_STATUSES as readonly string[]).includes(status)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.status',
      `Invalid offline lifecycle status '${String(operation.status)}'.`,
    );
  }

  if (
    context.enforceExpiry !== false &&
    expiresMs !== null &&
    asOfMs !== null &&
    asOfMs > expiresMs &&
    VAN_OFFLINE_UNRESOLVED_STATUSES.has(status)
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.OperationExpired,
      'operation.expiresAtUtc',
      'Unresolved operation has exceeded its expiration timestamp.',
    );
  }

  // Retry bounds
  if (
    !isSafeNonNegativeInt(operation.maxRetries) ||
    operation.maxRetries > MAX_OFFLINE_RETRIES_CAP
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidRetryBounds,
      'operation.maxRetries',
      `maxRetries must be between 0 and ${MAX_OFFLINE_RETRIES_CAP}.`,
    );
  }
  if (!isSafeNonNegativeInt(operation.retryCount)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidRetryBounds,
      'operation.retryCount',
      'retryCount must be a non-negative safe integer.',
    );
  } else if (
    isSafeNonNegativeInt(operation.maxRetries) &&
    operation.retryCount > operation.maxRetries
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidRetryBounds,
      'operation.retryCount',
      `retryCount (${operation.retryCount}) exceeds maxRetries (${operation.maxRetries}).`,
    );
  }

  const failureKind = operation.failureKind as string;
  if (!(VAN_OFFLINE_FAILURE_KINDS as readonly string[]).includes(failureKind)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.failureKind',
      `Invalid failureKind '${String(operation.failureKind)}'.`,
    );
  } else if (
    status === 'RETRY_WAIT' &&
    VAN_OFFLINE_NON_RETRYABLE_FAILURE_KINDS.has(
      failureKind as (typeof VAN_OFFLINE_FAILURE_KINDS)[number],
    )
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.NonRetryableInRetryWait,
      'operation.failureKind',
      `Non-retryable failure '${failureKind}' cannot enter RETRY_WAIT.`,
    );
  }

  if (status === 'UNKNOWN_COMMIT_OUTCOME' && operation.serverAckRef !== null) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.UnknownOutcomeTreatedAsSuccess,
      'operation.serverAckRef',
      'UNKNOWN_COMMIT_OUTCOME operations must never carry a serverAckRef as if committed.',
    );
  }

  if (status === 'ACKNOWLEDGED_SERVER_REF') {
    if (operation.serverAckRef === null || operation.serverAckRef === undefined) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.InvalidServerAck,
        'operation.serverAckRef',
        'ACKNOWLEDGED_SERVER_REF requires a valid serverAckRef.',
      );
    } else {
      validateServerAckRef(
        operation.serverAckRef,
        {
          operationId: String(operation.operationId),
          tenantId: String(operation.tenantId),
          payloadDigestSha256: String(operation.payloadDigestSha256),
        },
        'operation.serverAckRef',
        findings,
      );
    }
  } else if (operation.serverAckRef !== null && operation.serverAckRef !== undefined) {
    if (status === 'UNKNOWN_COMMIT_OUTCOME') {
      // Already flagged above.
    } else {
      validateServerAckRef(
        operation.serverAckRef,
        {
          operationId: String(operation.operationId),
          tenantId: String(operation.tenantId),
          payloadDigestSha256: String(operation.payloadDigestSha256),
        },
        'operation.serverAckRef',
        findings,
      );
    }
  }

  if (operation.supersedesOperationId !== null && operation.supersedesOperationId !== undefined) {
    if (!isSafeIdentifier(operation.supersedesOperationId)) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.MalformedInput,
        'operation.supersedesOperationId',
        'supersedesOperationId must be null or a valid safe identifier.',
      );
    } else if (operation.supersedesOperationId === operation.operationId) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.MalformedInput,
        'operation.supersedesOperationId',
        'Operation cannot supersede itself.',
      );
    }
  }

  if (!Array.isArray(operation.conflictRefs)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operation.conflictRefs',
      'conflictRefs must be an array.',
    );
  } else {
    operation.conflictRefs.forEach((c, idx) => {
      validateConflictRecord(
        c,
        String(operation.tenantId),
        String(operation.operationId),
        `operation.conflictRefs[${idx}]`,
        findings,
      );
    });
  }

  validateNonClaims(operation.authorityNonClaims, 'operation.authorityNonClaims', findings);

  // Prior-record checks: duplicate ID, payload mutation, tenant/device substitution, superseded replay
  const opIdStr = typeof operation.operationId === 'string' ? operation.operationId : '';
  const idemStr = typeof operation.idempotencyKey === 'string' ? operation.idempotencyKey : '';
  const priorById = context.priorOperationsById?.get(opIdStr);
  const priorByKey = context.priorOperationsByIdempotencyKey?.get(idemStr);

  const checkPrior = (prior: VanOfflinePriorOperationRef, sourceLabel: string): void => {
    if (prior.status === 'SUPERSEDED') {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.SupersededReplayForbidden,
        sourceLabel,
        `Operation '${prior.operationId}' has been superseded and cannot be replayed.`,
      );
    }
    if (prior.tenantId !== operation.tenantId) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.TenantMismatch,
        sourceLabel,
        `Tenant substitution detected against prior record '${prior.operationId}'.`,
      );
    }
    if (prior.deviceId !== operation.deviceId) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.DeviceMismatch,
        sourceLabel,
        `Device substitution detected against prior record '${prior.operationId}'.`,
      );
    }
    if (prior.payloadDigestSha256 !== operation.payloadDigestSha256) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.PayloadMutationConflict,
        sourceLabel,
        `Payload mutation detected for '${prior.operationId}' (digest mismatch against prior record).`,
      );
    } else if (status !== 'ACKNOWLEDGED_SERVER_REF') {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.DuplicateOperation,
        sourceLabel,
        `Duplicate operation '${prior.operationId}' detected with matching digest.`,
      );
    }
  };

  if (priorById) {
    checkPrior(priorById, 'context.priorOperationsById');
  }
  if (priorByKey && (!priorById || priorByKey.operationId !== priorById.operationId)) {
    checkPrior(priorByKey, 'context.priorOperationsByIdempotencyKey');
  }

  return finalize(operation as unknown as VanOfflineOperationEnvelope, findings);
}

// ---------------------------------------------------------------------------
// 3. Dependency Graph & Replay Order Validator
// ---------------------------------------------------------------------------

export function validateOfflineDependencyGraphAndReplayOrder(
  operations: readonly VanOfflineOperationEnvelope[],
  context: VanOfflineDependencyGraphContext,
): VanOfflineSyncResult<VanOfflineDependencyGraphResult> {
  const findings: VanOfflineSyncFinding[] = [];
  if (!Array.isArray(operations)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operations',
      'operations must be an array.',
    );
    return finalize(null as unknown as VanOfflineDependencyGraphResult, findings);
  }
  if (operations.length > MAX_OFFLINE_GRAPH_NODES) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.GraphLimitExceeded,
      'operations',
      `Operation batch exceeds maximum graph nodes (${MAX_OFFLINE_GRAPH_NODES}).`,
    );
    return finalize(null as unknown as VanOfflineDependencyGraphResult, findings);
  }

  const byId = new Map<string, VanOfflineOperationEnvelope>();
  const sequenceToOpId = new Map<number, string>();
  const externalAck = context.externallyAcknowledgedIds ?? new Set<string>();

  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i];
    if (!scanHostileInput(op, `operations[${i}]`, findings)) {
      return finalize(null as unknown as VanOfflineDependencyGraphResult, findings);
    }
    if (op.tenantId !== context.expectedTenantId) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.CrossTenantDependency,
        `operations[${i}].tenantId`,
        `Operation '${op.operationId}' belongs to tenant '${op.tenantId}', expected '${context.expectedTenantId}'.`,
      );
    }
    if (context.expectedDeviceId && op.deviceId !== context.expectedDeviceId) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.DeviceMismatch,
        `operations[${i}].deviceId`,
        `Operation '${op.operationId}' belongs to device '${op.deviceId}', expected '${context.expectedDeviceId}'.`,
      );
    }
    if (context.expectedSessionId && op.sessionId !== context.expectedSessionId) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.SessionMismatch,
        `operations[${i}].sessionId`,
        `Operation '${op.operationId}' belongs to session '${op.sessionId}', expected '${context.expectedSessionId}'.`,
      );
    }
    if (byId.has(op.operationId)) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.DuplicateOperation,
        `operations[${i}].operationId`,
        `Duplicate operationId '${op.operationId}' in replay batch.`,
      );
    } else {
      byId.set(op.operationId, op);
    }

    if (sequenceToOpId.has(op.clientSequenceNumber)) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.DuplicateSequenceNumber,
        `operations[${i}].clientSequenceNumber`,
        `Duplicate clientSequenceNumber ${op.clientSequenceNumber} in replay batch.`,
      );
    } else {
      sequenceToOpId.set(op.clientSequenceNumber, op.operationId);
    }
  }

  // Check missing dependencies, cross-tenant refs, and superseded/unacked deps
  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i];
    if (op.status === 'SUPERSEDED' && op.dependsOnOperationIds.length >= 0) {
      // Allow superseded to sit in history, but flag if replayed (handled below).
    }
    for (let d = 0; d < op.dependsOnOperationIds.length; d += 1) {
      const depId = op.dependsOnOperationIds[d];
      if (depId === op.operationId) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.DependencyCycle,
          `operations[${i}].dependsOnOperationIds[${d}]`,
          `Operation '${op.operationId}' depends on itself.`,
        );
        continue;
      }
      const dep = byId.get(depId);
      if (!dep) {
        if (!externalAck.has(depId)) {
          addFinding(
            findings,
            VanOfflineSyncErrorCode.MissingDependency,
            `operations[${i}].dependsOnOperationIds[${d}]`,
            `Dependency '${depId}' required by '${op.operationId}' is missing.`,
          );
        }
        continue;
      }
      if (dep.tenantId !== op.tenantId) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.CrossTenantDependency,
          `operations[${i}].dependsOnOperationIds[${d}]`,
          `Operation '${op.operationId}' depends on cross-tenant operation '${depId}'.`,
        );
      }
      if (
        (op.status === 'PROCESSING' || op.status === 'ACKNOWLEDGED_SERVER_REF') &&
        dep.status !== 'ACKNOWLEDGED_SERVER_REF'
      ) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.DependencyNotAcknowledged,
          `operations[${i}].dependsOnOperationIds[${d}]`,
          `Operation '${op.operationId}' (${op.status}) cannot execute before dependency '${depId}' (${dep.status}) is ACKNOWLEDGED_SERVER_REF.`,
        );
      }
    }
  }

  // DFS cycle detection + deterministic topological order
  const color = new Map<string, 0 | 1 | 2>(); // 0 = unvisited, 1 = visiting, 2 = done
  const sortedIds = [...byId.keys()].sort(compareStringsLex);
  const topoOrder: VanOfflineOperationId[] = [];
  let hasCycle = false;

  const visitDfs = (id: string): void => {
    color.set(id, 1);
    const node = byId.get(id);
    if (node) {
      const sortedDeps = [...node.dependsOnOperationIds].sort(compareStringsLex);
      for (const depId of sortedDeps) {
        if (!byId.has(depId)) continue;
        const depColor = color.get(depId) ?? 0;
        if (depColor === 1) {
          hasCycle = true;
          addFinding(
            findings,
            VanOfflineSyncErrorCode.DependencyCycle,
            `operations.${id}.dependsOnOperationIds`,
            `Dependency cycle detected involving '${id}' -> '${depId}'.`,
          );
        } else if (depColor === 0) {
          visitDfs(depId);
        }
      }
    }
    color.set(id, 2);
    if (node) {
      topoOrder.push(node.operationId);
    }
  };

  for (const id of sortedIds) {
    if ((color.get(id) ?? 0) === 0) {
      visitDfs(id);
    }
  }

  // Sequence order check: input replay array must be strictly increasing if replayed,
  // and contiguous from lastAcknowledgedSequence + 1 when requested.
  for (let i = 1; i < operations.length; i += 1) {
    if (operations[i].clientSequenceNumber < operations[i - 1].clientSequenceNumber) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.OutOfOrderReplay,
        `operations[${i}].clientSequenceNumber`,
        `Out-of-order replay: sequence ${operations[i].clientSequenceNumber} follows ${operations[i - 1].clientSequenceNumber}.`,
      );
    }
  }

  if (context.requireContiguousSequence && operations.length > 0) {
    const startExpected = (context.lastAcknowledgedSequence ?? 0) + 1;
    const seqs = operations
      .map((o) => o.clientSequenceNumber)
      .sort((a, b) => a - b);
    if (seqs[0] !== startExpected) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.OutOfOrderReplay,
        'operations[0].clientSequenceNumber',
        `Sequence gap: expected starting sequence ${startExpected}, received ${seqs[0]}.`,
      );
    }
    for (let i = 1; i < seqs.length; i += 1) {
      if (seqs[i] !== seqs[i - 1] + 1) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.OutOfOrderReplay,
          `operations[${i}].clientSequenceNumber`,
          `Sequence gap detected between ${seqs[i - 1]} and ${seqs[i]}.`,
        );
      }
    }
  }

  // Ensure dependencies do not have a strictly higher sequence number than dependents
  const posById = new Map<string, number>();
  operations.forEach((o, idx) => posById.set(o.operationId, idx));
  for (const op of operations) {
    const opPos = posById.get(op.operationId) ?? -1;
    for (const depId of op.dependsOnOperationIds) {
      const depPos = posById.get(depId);
      if (depPos !== undefined && depPos > opPos) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.OutOfOrderReplay,
          `operations.${op.operationId}.dependsOnOperationIds`,
          `Operation '${op.operationId}' appears at index ${opPos} before its dependency '${depId}' at index ${depPos}.`,
        );
      }
    }
  }

  if (hasCycle) {
    return finalize(null as unknown as VanOfflineDependencyGraphResult, findings);
  }

  return finalize(
    Object.freeze({
      topologicalOrderIds: Object.freeze(topoOrder),
      totalOperations: operations.length,
      isAcyclic: true as const,
      hasOutOfOrderReplay: false as const,
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 4. Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export function validateOfflineOperationTransition(
  request: unknown,
  expectedTenantId: string,
): VanOfflineSyncResult<VanOfflineTransitionOutcome> {
  const findings: VanOfflineSyncFinding[] = [];
  if (!scanHostileInput(request, 'request', findings)) {
    return finalize(null as unknown as VanOfflineTransitionOutcome, findings);
  }
  if (!isRecord(request)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'request',
      'Transition request must be an object.',
    );
    return finalize(null as unknown as VanOfflineTransitionOutcome, findings);
  }

  const req = request as unknown as TransitionOfflineOperationRequest;

  if (!isSafeIdentifier(req.operationId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'request.operationId',
      'operationId must be a valid safe identifier.',
    );
  }
  if (req.tenantId !== expectedTenantId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.TenantMismatch,
      'request.tenantId',
      `Transition tenantId '${String(req.tenantId)}' does not match expected '${expectedTenantId}'.`,
    );
  }
  if (req.actorKind === ActorKind.AiAgent) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.AiActorForbidden,
      'request.actorKind',
      'AI agents are forbidden from transitioning offline sync operations.',
    );
  }
  if (!VAN_OFFLINE_ALLOWED_TRANSITION_ROLES.has(req.actorRole)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.UnauthorizedTransitionRole,
      'request.actorRole',
      `Actor role '${String(req.actorRole)}' is not authorized to transition offline operations.`,
    );
  }
  if (!isNonEmptySafeString(req.reason)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MissingTransitionReason,
      'request.reason',
      'Transition reason must be a non-empty safe string.',
    );
  }
  if (!isValidIsoUtcTimestamp(req.transitionAtUtc)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidTimestamp,
      'request.transitionAtUtc',
      'transitionAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (
    !isSafeNonNegativeInt(req.expectedVersion) ||
    !isSafeNonNegativeInt(req.currentVersion)
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'request.expectedVersion',
      'expectedVersion and currentVersion must be non-negative safe integers.',
    );
  } else if (req.expectedVersion !== req.currentVersion) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.StaleVersion,
      'request.expectedVersion',
      `Stale version: expected ${req.expectedVersion}, current ${req.currentVersion}.`,
    );
  }

  if (!(VAN_OFFLINE_LIFECYCLE_STATUSES as readonly string[]).includes(req.fromStatus)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'request.fromStatus',
      `Invalid fromStatus '${String(req.fromStatus)}'.`,
    );
  }
  if (!(VAN_OFFLINE_LIFECYCLE_STATUSES as readonly string[]).includes(req.toStatus)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'request.toStatus',
      `Invalid toStatus '${String(req.toStatus)}'.`,
    );
  }

  if (VAN_OFFLINE_TERMINAL_STATUSES.has(req.fromStatus)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.TerminalStateLocked,
      'request.fromStatus',
      `Terminal status '${req.fromStatus}' cannot transition to '${req.toStatus}'.`,
    );
  } else if (
    (VAN_OFFLINE_LIFECYCLE_STATUSES as readonly string[]).includes(req.fromStatus) &&
    !VAN_OFFLINE_TRANSITION_RULES[req.fromStatus].includes(req.toStatus)
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.IllegalTransition,
      'request.toStatus',
      `Illegal transition from '${req.fromStatus}' to '${req.toStatus}'.`,
    );
  }

  if (
    req.toStatus === 'RETRY_WAIT' &&
    VAN_OFFLINE_NON_RETRYABLE_FAILURE_KINDS.has(req.failureKind)
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.NonRetryableInRetryWait,
      'request.failureKind',
      `Non-retryable failure '${req.failureKind}' cannot transition to RETRY_WAIT.`,
    );
  }

  if (req.toStatus === 'ACKNOWLEDGED_SERVER_REF' && req.hasValidServerAck !== true) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidServerAck,
      'request.hasValidServerAck',
      'Transitioning to ACKNOWLEDGED_SERVER_REF requires hasValidServerAck === true.',
    );
  }

  return finalize(
    Object.freeze({
      operationId: req.operationId,
      fromStatus: req.fromStatus,
      toStatus: req.toStatus,
      nextVersion: req.currentVersion + 1,
      isTerminalTarget: VAN_OFFLINE_TERMINAL_STATUSES.has(req.toStatus),
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 5. Checkpoint Validator
// ---------------------------------------------------------------------------

export function validateOfflineCheckpoint(
  checkpoint: unknown,
  context: VanOfflineCheckpointContext,
): VanOfflineSyncResult<VanOfflineCheckpointRecord> {
  const findings: VanOfflineSyncFinding[] = [];
  if (!scanHostileInput(checkpoint, 'checkpoint', findings)) {
    return finalize(null as unknown as VanOfflineCheckpointRecord, findings);
  }
  if (!isRecord(checkpoint)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'checkpoint',
      'Checkpoint record must be an object.',
    );
    return finalize(null as unknown as VanOfflineCheckpointRecord, findings);
  }

  if (!isSafeIdentifier(checkpoint.checkpointId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'checkpoint.checkpointId',
      'checkpointId must be a valid safe identifier.',
    );
  }
  if (checkpoint.tenantId !== context.expectedTenantId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.TenantMismatch,
      'checkpoint.tenantId',
      `Checkpoint tenantId '${String(checkpoint.tenantId)}' does not match expected '${context.expectedTenantId}'.`,
    );
  }
  if (checkpoint.deviceId !== context.expectedDeviceId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.DeviceMismatch,
      'checkpoint.deviceId',
      `Checkpoint deviceId '${String(checkpoint.deviceId)}' does not match expected '${context.expectedDeviceId}'.`,
    );
  }
  if (checkpoint.sessionId !== context.expectedSessionId) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.SessionMismatch,
      'checkpoint.sessionId',
      `Checkpoint sessionId '${String(checkpoint.sessionId)}' does not match expected '${context.expectedSessionId}'.`,
    );
  }
  if (checkpoint.isDurableCheckpoint !== false) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.CheckpointDurableClaimForbidden,
      'checkpoint.isDurableCheckpoint',
      'Pure P9.15 layer must never claim durable checkpoints.',
    );
  }
  if (
    !isSafeNonNegativeInt(checkpoint.lastAcknowledgedSequence) ||
    checkpoint.lastAcknowledgedSequence > MAX_OFFLINE_SEQUENCE_NUMBER
  ) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidSequenceNumber,
      'checkpoint.lastAcknowledgedSequence',
      'lastAcknowledgedSequence must be a valid non-negative safe integer.',
    );
  }

  const capturedMs = isValidIsoUtcTimestamp(checkpoint.capturedAtUtc)
    ? parseIsoUtcEpochMs(checkpoint.capturedAtUtc)
    : null;
  const expiresMs = isValidIsoUtcTimestamp(checkpoint.expiresAtUtc)
    ? parseIsoUtcEpochMs(checkpoint.expiresAtUtc)
    : null;
  const asOfMs = parseIsoUtcEpochMs(context.currentAsOfUtc);

  if (capturedMs === null) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidTimestamp,
      'checkpoint.capturedAtUtc',
      'capturedAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (expiresMs === null) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidTimestamp,
      'checkpoint.expiresAtUtc',
      'expiresAtUtc must be a valid ISO-8601 UTC timestamp.',
    );
  }
  if (capturedMs !== null && expiresMs !== null && expiresMs <= capturedMs) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.InvalidChronology,
      'checkpoint.expiresAtUtc',
      'Checkpoint expiresAtUtc must be strictly after capturedAtUtc.',
    );
  }
  if (expiresMs !== null && asOfMs !== null && asOfMs > expiresMs) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.CheckpointExpired,
      'checkpoint.expiresAtUtc',
      'Checkpoint has expired.',
    );
  }

  const ackIds = Array.isArray(checkpoint.acknowledgedOperationIds)
    ? checkpoint.acknowledgedOperationIds
    : null;
  const unresIds = Array.isArray(checkpoint.unresolvedOperationIds)
    ? checkpoint.unresolvedOperationIds
    : null;

  if (!ackIds || ackIds.length > MAX_OFFLINE_CHECKPOINT_IDS) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'checkpoint.acknowledgedOperationIds',
      `acknowledgedOperationIds must be an array of at most ${MAX_OFFLINE_CHECKPOINT_IDS} items.`,
    );
  }
  if (!unresIds || unresIds.length > MAX_OFFLINE_CHECKPOINT_IDS) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'checkpoint.unresolvedOperationIds',
      `unresolvedOperationIds must be an array of at most ${MAX_OFFLINE_CHECKPOINT_IDS} items.`,
    );
  }

  const lastSeq = isSafeNonNegativeInt(checkpoint.lastAcknowledgedSequence)
    ? checkpoint.lastAcknowledgedSequence
    : -1;

  if (ackIds && lastSeq >= 0) {
    const knownById = new Map<string, VanOfflineOperationEnvelope>();
    for (const op of context.knownOperations) {
      knownById.set(op.operationId, op);
    }

    const ackSet = new Set<string>();
    for (const id of ackIds) {
      ackSet.add(String(id));
      const op = knownById.get(String(id));
      if (op && op.status !== 'ACKNOWLEDGED_SERVER_REF') {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.CheckpointSkipsUnresolved,
          'checkpoint.acknowledgedOperationIds',
          `Checkpoint marks non-acknowledged operation '${op.operationId}' (${op.status}) as acknowledged.`,
        );
      }
    }

    for (const op of context.knownOperations) {
      if (
        op.tenantId === context.expectedTenantId &&
        op.deviceId === context.expectedDeviceId &&
        op.sessionId === context.expectedSessionId &&
        op.clientSequenceNumber <= lastSeq &&
        VAN_OFFLINE_UNRESOLVED_STATUSES.has(op.status)
      ) {
        addFinding(
          findings,
          VanOfflineSyncErrorCode.CheckpointSkipsUnresolved,
          'checkpoint.lastAcknowledgedSequence',
          `Checkpoint sequence ${lastSeq} skips unresolved operation '${op.operationId}' at sequence ${op.clientSequenceNumber} (${op.status}).`,
        );
      }
    }
  }

  validateNonClaims(checkpoint.authorityNonClaims, 'checkpoint.authorityNonClaims', findings);

  return finalize(checkpoint as unknown as VanOfflineCheckpointRecord, findings);
}

// ---------------------------------------------------------------------------
// 6. Deterministic Batch Summary Builder
// ---------------------------------------------------------------------------

export function buildOfflineSyncBatchSummary(
  batchId: VanOfflineBatchId,
  tenantId: string,
  operations: readonly VanOfflineOperationEnvelope[],
): VanOfflineSyncResult<VanOfflineSyncBatchSummary> {
  const findings: VanOfflineSyncFinding[] = [];
  if (!isSafeIdentifier(batchId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'batchId',
      'batchId must be a valid safe identifier.',
    );
  }
  if (!isSafeIdentifier(tenantId)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'tenantId',
      'tenantId must be a valid safe identifier.',
    );
  }
  if (!Array.isArray(operations)) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.MalformedInput,
      'operations',
      'operations must be an array.',
    );
    return finalize(null as unknown as VanOfflineSyncBatchSummary, findings);
  }
  if (operations.length > MAX_OFFLINE_BATCH_OPERATIONS) {
    addFinding(
      findings,
      VanOfflineSyncErrorCode.BatchLimitExceeded,
      'operations',
      `Batch size ${operations.length} exceeds limit (${MAX_OFFLINE_BATCH_OPERATIONS}).`,
    );
  }

  const countsByStatus: Record<VanOfflineLifecycleStatus, number> = {
    PENDING: 0,
    QUEUED_LOCAL: 0,
    PROCESSING: 0,
    RETRY_WAIT: 0,
    ACKNOWLEDGED_SERVER_REF: 0,
    FAILED_RETRYABLE: 0,
    FAILED_NON_RETRYABLE: 0,
    CONFLICT_OPEN: 0,
    UNKNOWN_COMMIT_OUTCOME: 0,
    SUPERSEDED: 0,
    EXPIRED: 0,
    CANCELLED: 0,
  };

  const countsByConflictKind: Record<VanOfflineConflictKind, number> = {
    duplicate_operation: 0,
    payload_mutation: 0,
    tenant_mismatch: 0,
    stale_business_reference: 0,
    dependency_failure: 0,
    version_mismatch: 0,
    server_rejection: 0,
    unknown_commit_outcome: 0,
    superseded_operation: 0,
    out_of_order_replay: 0,
    conflicting_authoritative_state: 0,
  };

  let unresolvedCount = 0;
  let openConflictCount = 0;
  let unknownCommitCount = 0;
  let acknowledgedRefCount = 0;
  let highestAcknowledgedSequence = 0;

  for (let i = 0; i < operations.length; i += 1) {
    const op = operations[i];
    if (op.tenantId !== tenantId) {
      addFinding(
        findings,
        VanOfflineSyncErrorCode.TenantMismatch,
        `operations[${i}].tenantId`,
        `Operation '${op.operationId}' tenantId does not match batch tenantId '${tenantId}'.`,
      );
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(countsByStatus, op.status)) {
      const statusKey = op.status as VanOfflineLifecycleStatus;
      countsByStatus[statusKey] += 1;
    }
    if (VAN_OFFLINE_UNRESOLVED_STATUSES.has(op.status)) {
      unresolvedCount += 1;
    }
    if (op.status === 'CONFLICT_OPEN') {
      openConflictCount += 1;
    }
    if (op.status === 'UNKNOWN_COMMIT_OUTCOME') {
      unknownCommitCount += 1;
    }
    if (op.status === 'ACKNOWLEDGED_SERVER_REF') {
      acknowledgedRefCount += 1;
      if (op.clientSequenceNumber > highestAcknowledgedSequence) {
        highestAcknowledgedSequence = op.clientSequenceNumber;
      }
    }
    for (const conflict of op.conflictRefs) {
      if (Object.prototype.hasOwnProperty.call(countsByConflictKind, conflict.kind)) {
        const conflictKey = conflict.kind as VanOfflineConflictKind;
        countsByConflictKind[conflictKey] += 1;
      }
    }
  }

  return finalize(
    Object.freeze({
      contractVersion: VAN_OFFLINE_SYNC_CONTRACT_VERSION,
      batchId,
      tenantId,
      totalOperations: operations.length,
      countsByStatus: Object.freeze(countsByStatus),
      countsByConflictKind: Object.freeze(countsByConflictKind),
      unresolvedCount,
      openConflictCount,
      unknownCommitCount,
      acknowledgedRefCount,
      highestAcknowledgedSequence,
      isDurableSync: false as const,
      isExactlyOnceGuaranteed: false as const,
      hasLiveSynchronization: false as const,
      authorityNonClaims: VAN_OFFLINE_SYNC_NON_CLAIMS,
    }),
    findings,
  );
}
