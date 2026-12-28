/**
 * P7.16 — Offline Warehouse Tasks, Durable Replay & Recovery Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts reusing canonical `src/shared/events.ts`,
 * P7.05 reliability contracts, and P7.06 warehouse task state machines.
 *
 * REPOSITORY TRUTH & STRICT NON-CLAIMS:
 * - NO durable local offline queue (SQLite / IndexedDB) exists in this repository.
 * - NO live PostgreSQL driver, schema, or durable cross-process idempotency table exists.
 * - Offline operations are UNTRUSTED REQUESTS — never authoritative decisions.
 * - Every replay MUST be revalidated server-side against current tenant, warehouse,
 *   actor permissions, SoD requirements, task version/state, and ordering.
 * - P3.3 remains SOLE stock movement authority.
 * - P3.5 remains SOLE reservation authority.
 * - P6 remains SOLE sales/fulfilment demand authority.
 * - Zero direct stock-ledger, reservation, financial, or posting capability.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly unchanged.
 * - Uncertain/interrupted sync outcomes are NEVER converted into success.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { SyncConflictPolicy, SyncOperationState } from './events.ts';
import type { ActorId, AuthPrincipal, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WAREHOUSE_RELIABILITY_BLOCKERS,
  WarehouseSodOperation,
  type WarehouseReliabilityBlocker,
} from './warehouseReliabilityContracts.ts';
import type {
  WarehouseTaskId,
  WarehouseTaskKind,
  WarehouseTaskStatus,
} from './warehouseWorkflowContracts.ts';

export const WAREHOUSE_OFFLINE_CONTRACT_VERSION = 'p7.16.v1' as const;
export const MAX_OFFLINE_REPLAY_BATCH_SIZE = 200 as const;
export const MAX_OFFLINE_ATTEMPTS_CAP = 10 as const;
export const MAX_OFFLINE_PAYLOAD_BYTES = 16_384 as const;
export const MAX_OFFLINE_REASON_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Branded Identifiers
// ---------------------------------------------------------------------------

declare const offlineOperationIdBrand: unique symbol;
declare const offlineQueueItemIdBrand: unique symbol;
declare const offlineSyncBatchIdBrand: unique symbol;

export type OfflineOperationId = string & { readonly [offlineOperationIdBrand]: true };
export type OfflineQueueItemId = string & { readonly [offlineQueueItemIdBrand]: true };
export type OfflineSyncBatchId = string & { readonly [offlineSyncBatchIdBrand]: true };

export function asOfflineOperationId(v: string): OfflineOperationId {
  return v as OfflineOperationId;
}

export function asOfflineQueueItemId(v: string): OfflineQueueItemId {
  return v as OfflineQueueItemId;
}

export function asOfflineSyncBatchId(v: string): OfflineSyncBatchId {
  return v as OfflineSyncBatchId;
}

// ---------------------------------------------------------------------------
// Explicit Non-Claims & Preserved Unresolved Policy Decisions / Blockers
// ---------------------------------------------------------------------------

export const WAREHOUSE_OFFLINE_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  durableLocalQueueImplemented: false as const,
  durableServerIdempotencyImplemented: false as const,
  networkSyncImplemented: false as const,
  realPostgresVerified: false as const,
  realLocalStorageVerified: false as const,
  offlineAuthTrusted: false as const,
  clientStateTrusted: false as const,
  hasDirectStockPostingCapability: false as const,
  hasDirectReservationMutationCapability: false as const,
  hasDirectFinancialMutationCapability: false as const,
  convertsUncertainOutcomeToSuccess: false as const,
  allowsAiOfflineMutations: false as const,
  enablesWarehousePosting: false as const,
  readyForLiveOfflineExecution: false as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_OFFLINE_POLICY_DECISIONS = Object.freeze([
  'P6-OD-09_rbac_and_sod_thresholds',
  'P6-OD-10_offline_staleness_sla',
  'offline_queue_persistence_engine_choice',
  'offline_queue_max_retention_policy',
  'offline_retry_backoff_and_max_attempts_policy',
  'offline_conflict_resolution_authority_policy',
  'RC-DB-01_no_live_postgresql_driver_or_schema',
  'RC-IDEM-01_no_cross_process_durable_idempotency_table',
] as const);

// ---------------------------------------------------------------------------
// Offline Sync Lifecycle State Machine & Canonical Mapping to `events.ts`
// ---------------------------------------------------------------------------

export type OfflineSyncStatus =
  | 'pending'
  | 'syncing'
  | 'acknowledged'
  | 'retryable'
  | 'conflicted'
  | 'rejected'
  | 'reconciliation_required';

export const OFFLINE_SYNC_TERMINALS: ReadonlySet<OfflineSyncStatus> = new Set([
  'acknowledged',
  'rejected',
]);

export const ALLOWED_OFFLINE_SYNC_TRANSITIONS: Readonly<
  Record<OfflineSyncStatus, readonly OfflineSyncStatus[]>
> = Object.freeze({
  pending: Object.freeze(['syncing', 'rejected'] as const),
  syncing: Object.freeze([
    'acknowledged',
    'retryable',
    'conflicted',
    'rejected',
    'reconciliation_required',
  ] as const),
  retryable: Object.freeze(['syncing', 'conflicted', 'rejected'] as const),
  conflicted: Object.freeze(['pending', 'rejected'] as const),
  reconciliation_required: Object.freeze([
    'acknowledged',
    'retryable',
    'conflicted',
    'rejected',
  ] as const),
  acknowledged: Object.freeze([] as const),
  rejected: Object.freeze([] as const),
});

export const OFFLINE_STATUS_TO_SYNC_OPERATION_STATE: Readonly<
  Record<OfflineSyncStatus, SyncOperationState>
> = Object.freeze({
  pending: SyncOperationState.PendingLocal,
  syncing: SyncOperationState.InFlight,
  acknowledged: SyncOperationState.AppliedAuthoritative,
  retryable: SyncOperationState.QueuedForUpload,
  conflicted: SyncOperationState.ConflictManualReview,
  rejected: SyncOperationState.Rejected,
  reconciliation_required: SyncOperationState.ConflictManualReview,
});

export type OfflineTaskOperationKind =
  | 'task_assign'
  | 'task_start'
  | 'task_block'
  | 'task_unblock'
  | 'task_complete'
  | 'task_cancel'
  | 'count_evidence_ref'
  | 'inspection_evidence_ref'
  | 'placement_scan_ref';

export const ALLOWED_OFFLINE_OPERATION_KINDS: ReadonlySet<string> = new Set<OfflineTaskOperationKind>([
  'task_assign',
  'task_start',
  'task_block',
  'task_unblock',
  'task_complete',
  'task_cancel',
  'count_evidence_ref',
  'inspection_evidence_ref',
  'placement_scan_ref',
]);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum OfflineReplayErrorCode {
  MalformedInput = 'WH_OFF_MALFORMED_INPUT',
  HostileInput = 'WH_OFF_HOSTILE_INPUT',
  ForgedOfflineClaim = 'WH_OFF_FORGED_CLIENT_CLAIM',
  PostingBypassForbidden = 'WH_OFF_POSTING_BYPASS_FORBIDDEN',
  UnverifiedTenantContext = 'WH_OFF_UNVERIFIED_TENANT_CONTEXT',
  TenantMismatch = 'WH_OFF_TENANT_MISMATCH',
  WarehouseAccessUnavailable = 'WH_OFF_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_OFF_WAREHOUSE_ACCESS_DENIED',
  ActorMismatch = 'WH_OFF_ACTOR_MISMATCH',
  PermissionDenied = 'WH_OFF_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_OFF_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_OFF_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_OFF_MISSING_APPROVAL_EVIDENCE',
  IllegalSyncTransition = 'WH_OFF_ILLEGAL_SYNC_TRANSITION',
  TerminalStateLocked = 'WH_OFF_TERMINAL_STATE_LOCKED',
  DuplicateOperation = 'WH_OFF_DUPLICATE_OPERATION',
  PayloadConflict = 'WH_OFF_PAYLOAD_CONFLICT',
  OutOfOrderOperation = 'WH_OFF_OUT_OF_ORDER',
  StaleTaskVersion = 'WH_OFF_STALE_TASK_VERSION',
  InvalidTaskTransition = 'WH_OFF_INVALID_TASK_TRANSITION',
  RetryAfterAcknowledgement = 'WH_OFF_RETRY_AFTER_ACK',
  RetryAfterRejection = 'WH_OFF_RETRY_AFTER_REJECT',
  MaxAttemptsExceeded = 'WH_OFF_MAX_ATTEMPTS_EXCEEDED',
  ConcurrentSyncInProgress = 'WH_OFF_CONCURRENT_SYNC',
  ReconciliationRequired = 'WH_OFF_RECONCILIATION_REQUIRED',
  PersistenceUnavailable = 'WH_OFF_PERSISTENCE_UNAVAILABLE',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
}

// ---------------------------------------------------------------------------
// Offline Operation Queue Item & Explicit Adapter Boundary
// ---------------------------------------------------------------------------

export interface OfflineOperationQueueItem {
  readonly queueItemId: OfflineQueueItemId;
  readonly operationId: OfflineOperationId;
  readonly idempotencyKey: string;
  readonly taskId: WarehouseTaskId;
  readonly taskKind: WarehouseTaskKind;
  readonly operationKind: OfflineTaskOperationKind;
  readonly conflictPolicy: SyncConflictPolicy;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  /** Strictly positive monotonic sequence number per `(tenantId, taskId)`. */
  readonly sequenceNumber: number;
  readonly expectedTaskVersion: number;
  readonly targetTaskStatus: WarehouseTaskStatus;
  readonly payloadHashSha256: string;
  /** Untrusted offline request data — NEVER treated as authoritative server state. */
  readonly payload: Readonly<Record<string, unknown>>;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly status: OfflineSyncStatus;
  readonly priorSyncInterrupted: boolean;
  readonly priorOutcomeAmbiguous: boolean;
  readonly sodOperation: WarehouseSodOperation | null;
  readonly initiatorActorId: ActorId | null;
  readonly approvalRefId: string | null;
}

export interface OfflineQueueTaskCursor {
  readonly tenantId: TenantId;
  readonly taskId: WarehouseTaskId;
  readonly lastAppliedSequence: number;
  readonly lastAppliedOperationId: OfflineOperationId | null;
  readonly lastAppliedTaskVersion: number;
}

/**
 * Explicit adapter boundary for any future durable local/server offline queue.
 * No production implementation exists in this repository (`RC-DB-01`, `RC-IDEM-01`).
 */
export interface OfflineQueuePersistencePort {
  readonly adapterKind: string;
  readonly durable: boolean;
  readonly crossProcessSafe: boolean;
  readonly realLocalStorageVerified: false;
  loadTaskSequenceCursor(
    tenantId: TenantId,
    taskId: WarehouseTaskId,
  ): Promise<
    | { readonly status: 'found'; readonly cursor: OfflineQueueTaskCursor }
    | { readonly status: 'not_found' }
    | { readonly status: 'unavailable'; readonly reason: string }
  >;
  loadOperationRecord(
    tenantId: TenantId,
    operationId: OfflineOperationId,
  ): Promise<
    | { readonly status: 'found'; readonly record: OfflineOperationQueueItem }
    | { readonly status: 'not_found' }
    | { readonly status: 'unavailable'; readonly reason: string }
  >;
}

// ---------------------------------------------------------------------------
// Sync Transition & Replay Request / Decision Contracts
// ---------------------------------------------------------------------------

export interface OfflineSyncTransitionRequest {
  readonly operationId: OfflineOperationId;
  readonly from: OfflineSyncStatus;
  readonly to: OfflineSyncStatus;
  readonly hasReconciliationEvidence: boolean;
  readonly reason: string;
}

export interface OfflineSyncTransitionDecision {
  readonly allowed: boolean;
  readonly code: OfflineReplayErrorCode | null;
  readonly reason: string;
  readonly from: OfflineSyncStatus;
  readonly to: OfflineSyncStatus;
  readonly mappedSyncOperationState: SyncOperationState;
  readonly isTerminalTarget: boolean;
}

export interface OfflineSyncReplayRequest {
  readonly item: OfflineOperationQueueItem;
  /** Current server-verified context (NEVER derived from offline item). */
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  /** Current authoritative server task state & version. */
  readonly currentServerTaskStatus: WarehouseTaskStatus;
  readonly currentServerTaskVersion: number;
  readonly replayAttemptedAtUtc: string;
  readonly reconciliationEvidenceRefId?: string | null;
}

export interface OfflineSyncReplayDecision {
  readonly allowed: boolean;
  readonly code: OfflineReplayErrorCode | null;
  readonly reason: string;
  readonly operationId: OfflineOperationId;
  readonly taskId: WarehouseTaskId;
  readonly resultingStatus: OfflineSyncStatus;
  readonly mappedSyncOperationState: SyncOperationState;
  readonly duplicateReplayedSafely: boolean;
  readonly sideEffectsApplied: false;
  readonly autoRetryAllowed: boolean;
  readonly reconciliationRequired: boolean;
  readonly convertedToSuccess: false;
  readonly isAuthoritativeDecision: false;
  readonly durableQueueVerified: boolean;
  readonly durableIdempotencyVerified: boolean;
  readonly postsToStockLedger: false;
  readonly mutatesReservations: false;
  readonly executesFinancialAction: false;
  readonly warehousePostingEnabled: false;
}

export interface OfflineReplayReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_OFFLINE_CONTRACT_VERSION;
  readonly nonClaims: typeof WAREHOUSE_OFFLINE_NON_CLAIMS;
  readonly unresolvedPolicies: typeof UNRESOLVED_OFFLINE_POLICY_DECISIONS;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
  readonly queueAdapterKind: string;
  readonly queueDurable: boolean;
  readonly idempotencyAdapterKind: string;
  readonly idempotencyDurable: boolean;
  readonly idempotencyCrossProcessSafe: boolean;
}

export { WAREHOUSE_RELIABILITY_BLOCKERS };
