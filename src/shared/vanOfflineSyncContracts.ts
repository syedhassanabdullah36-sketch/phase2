/**
 * P9.15 — Offline Persistence & Synchronization Contracts for DISTROVA Van Sales.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts defining durable-queue-compatible
 * operation envelopes, idempotency keys, dependency-aware replay ordering, explicit
 * conflict classification, checkpoint references, and recovery governance.
 *
 * REUSED CANONICAL AUTHORITIES & BOUNDARIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Platform Constants: `AiAuthorityLevel`, `DomainId` (`./constants.ts`)
 * - Canonical Sync States: `SyncOperationState`, `SyncConflictPolicy` (`./events.ts`)
 * - P7 Authority Map: `WAREHOUSE_AUTHORITY_MAP` (`./warehouseReliabilityContracts.ts`)
 * - P7 Offline Sync Status: `OfflineSyncStatus` (`./warehouseOfflineSyncContracts.ts`)
 * - P8 Delivery Lock & Offline Refs: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`),
 *   `DeliveryOfflineOpId` (`./deliveryContracts.ts`),
 *   `DeliveryOfflineReplayStatus` (`./deliveryOfflineContracts.ts`)
 * - P9.02: `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`), `AdapterAvailabilityState`,
 *   `VanTripId` (`./vanSalesContracts.ts`)
 *
 * VERIFIED INFRASTRUCTURE TRUTH (NON-CLAIMS):
 * - NO durable local offline queue (IndexedDB / SQLite / filesystem) exists in this repo.
 * - NO live PostgreSQL driver, schema, migration, or durable idempotency table exists.
 * - NO live authenticated sync transport, message broker, or background worker exists.
 * - Existing P6.16 (`server/sales/offlineSync.ts`), P7.16 (`warehouseOfflineSyncContracts.ts`),
 *   and P8.16 (`deliveryOfflineContracts.ts`) define pure contracts and fail-closed
 *   unavailable persistence ports only.
 * - Pure contracts NEVER provide durability, exactly-once execution, or live sync.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryOfflineOpId,
} from './deliveryContracts.ts';
import type { DeliveryOfflineReplayStatus } from './deliveryOfflineContracts.ts';
import { SyncConflictPolicy, SyncOperationState } from './events.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type VanTripId,
} from './vanSalesContracts.ts';
import type { OfflineSyncStatus } from './warehouseOfflineSyncContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

export const VAN_OFFLINE_SYNC_CONTRACT_VERSION = 'p9.15.v1' as const;
export const SUPPORTED_VAN_OFFLINE_PAYLOAD_VERSIONS = Object.freeze([1] as const);

export const MAX_OFFLINE_BATCH_OPERATIONS = 200 as const;
export const MAX_OFFLINE_DEPENDENCIES_PER_OP = 32 as const;
export const MAX_OFFLINE_RETRIES_CAP = 10 as const;
export const MAX_OFFLINE_TEXT_LENGTH = 512 as const;
export const MAX_OFFLINE_GRAPH_NODES = 500 as const;
export const MAX_OFFLINE_CHECKPOINT_IDS = 500 as const;
export const MAX_OFFLINE_SEQUENCE_NUMBER = 1_000_000_000 as const;

// ---------------------------------------------------------------------------
// Branded P9.15 Identifiers
// ---------------------------------------------------------------------------

declare const vanOfflineOperationIdBrand: unique symbol;
declare const vanOfflineDeviceIdBrand: unique symbol;
declare const vanOfflineSessionIdBrand: unique symbol;
declare const vanOfflineBatchIdBrand: unique symbol;
declare const vanOfflineCheckpointIdBrand: unique symbol;
declare const vanOfflineConflictIdBrand: unique symbol;
declare const vanOfflineAckIdBrand: unique symbol;

export type VanOfflineOperationId = string & { readonly [vanOfflineOperationIdBrand]: true };
export type VanOfflineDeviceId = string & { readonly [vanOfflineDeviceIdBrand]: true };
export type VanOfflineSessionId = string & { readonly [vanOfflineSessionIdBrand]: true };
export type VanOfflineBatchId = string & { readonly [vanOfflineBatchIdBrand]: true };
export type VanOfflineCheckpointId = string & { readonly [vanOfflineCheckpointIdBrand]: true };
export type VanOfflineConflictId = string & { readonly [vanOfflineConflictIdBrand]: true };
export type VanOfflineAckId = string & { readonly [vanOfflineAckIdBrand]: true };

export const asVanOfflineOperationId = (v: string): VanOfflineOperationId =>
  v as VanOfflineOperationId;
export const asVanOfflineDeviceId = (v: string): VanOfflineDeviceId => v as VanOfflineDeviceId;
export const asVanOfflineSessionId = (v: string): VanOfflineSessionId => v as VanOfflineSessionId;
export const asVanOfflineBatchId = (v: string): VanOfflineBatchId => v as VanOfflineBatchId;
export const asVanOfflineCheckpointId = (v: string): VanOfflineCheckpointId =>
  v as VanOfflineCheckpointId;
export const asVanOfflineConflictId = (v: string): VanOfflineConflictId => v as VanOfflineConflictId;
export const asVanOfflineAckId = (v: string): VanOfflineAckId => v as VanOfflineAckId;

// ---------------------------------------------------------------------------
// Strict Non-Claims & Preserved Authority Boundaries
// ---------------------------------------------------------------------------

export interface VanOfflineSyncNonClaims {
  readonly domainId: DomainId;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly deliveryLockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly proposedVanSalesLockSubTier: typeof VAN_SALES_LOCK_SUB_TIER_PROPOSED;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly soleReservationAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority;
  readonly soleSalesDemandAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority;
  readonly isDurableStorageImplemented: false;
  readonly providesExactlyOnceExecution: false;
  readonly isLiveSynchronization: false;
  readonly authorizesStockMovements: false;
  readonly createsAuthoritativeSalesOrders: false;
  readonly approvesCreditOrDiscounts: false;
  readonly postsReceiptsOrExpenses: false;
  readonly createsAuthoritativeReturns: false;
  readonly approvesDeliveryConfirmations: false;
  readonly bypassesAuthentication: false;
  readonly bypassesServerIdempotency: false;
  readonly treatsClientTimestampAsAuthoritative: false;
  readonly treatsLocalAckAsServerAcceptance: false;
  readonly autoResolvesBusinessConflicts: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
  readonly isPersisted: false;
}

export const VAN_OFFLINE_SYNC_NON_CLAIMS: VanOfflineSyncNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  deliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
  isDurableStorageImplemented: false as const,
  providesExactlyOnceExecution: false as const,
  isLiveSynchronization: false as const,
  authorizesStockMovements: false as const,
  createsAuthoritativeSalesOrders: false as const,
  approvesCreditOrDiscounts: false as const,
  postsReceiptsOrExpenses: false as const,
  createsAuthoritativeReturns: false as const,
  approvesDeliveryConfirmations: false as const,
  bypassesAuthentication: false as const,
  bypassesServerIdempotency: false as const,
  treatsClientTimestampAsAuthoritative: false as const,
  treatsLocalAckAsServerAcceptance: false as const,
  autoResolvesBusinessConflicts: false as const,
  enablesWarehousePosting: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

// ---------------------------------------------------------------------------
// Origin Operation Types (P9 Domain Declarations Only — Zero Authority)
// ---------------------------------------------------------------------------

export const VAN_OFFLINE_OPERATION_TYPES = Object.freeze([
  'vehicle_route_declaration',
  'customer_visit_declaration',
  'van_loading_declaration',
  'van_stock_declaration',
  'mobile_sale_declaration',
  'delivery_confirmation_declaration',
  'cash_collection_declaration',
  'customer_return_declaration',
  'van_expense_declaration',
] as const);

export type VanOfflineOperationType = (typeof VAN_OFFLINE_OPERATION_TYPES)[number];

export const VAN_OFFLINE_OPERATION_TYPE_SET: ReadonlySet<string> = new Set<string>(
  VAN_OFFLINE_OPERATION_TYPES,
);

// ---------------------------------------------------------------------------
// Lifecycle States, Transitions & Canonical Mapping
// ---------------------------------------------------------------------------

export const VAN_OFFLINE_LIFECYCLE_STATUSES = Object.freeze([
  'PENDING',
  'QUEUED_LOCAL',
  'PROCESSING',
  'RETRY_WAIT',
  'ACKNOWLEDGED_SERVER_REF',
  'FAILED_RETRYABLE',
  'FAILED_NON_RETRYABLE',
  'CONFLICT_OPEN',
  'UNKNOWN_COMMIT_OUTCOME',
  'SUPERSEDED',
  'EXPIRED',
  'CANCELLED',
] as const);

export type VanOfflineLifecycleStatus = (typeof VAN_OFFLINE_LIFECYCLE_STATUSES)[number];

export const VAN_OFFLINE_TERMINAL_STATUSES: ReadonlySet<VanOfflineLifecycleStatus> =
  new Set<VanOfflineLifecycleStatus>([
    'ACKNOWLEDGED_SERVER_REF',
    'FAILED_NON_RETRYABLE',
    'SUPERSEDED',
    'EXPIRED',
    'CANCELLED',
  ]);

export const VAN_OFFLINE_UNRESOLVED_STATUSES: ReadonlySet<VanOfflineLifecycleStatus> =
  new Set<VanOfflineLifecycleStatus>([
    'PENDING',
    'QUEUED_LOCAL',
    'PROCESSING',
    'RETRY_WAIT',
    'FAILED_RETRYABLE',
    'CONFLICT_OPEN',
    'UNKNOWN_COMMIT_OUTCOME',
  ]);

export const VAN_OFFLINE_TRANSITION_RULES: Readonly<
  Record<VanOfflineLifecycleStatus, readonly VanOfflineLifecycleStatus[]>
> = Object.freeze({
  PENDING: Object.freeze([
    'QUEUED_LOCAL',
    'PROCESSING',
    'EXPIRED',
    'SUPERSEDED',
    'CANCELLED',
  ] as const),
  QUEUED_LOCAL: Object.freeze([
    'PROCESSING',
    'EXPIRED',
    'SUPERSEDED',
    'CANCELLED',
  ] as const),
  PROCESSING: Object.freeze([
    'ACKNOWLEDGED_SERVER_REF',
    'FAILED_RETRYABLE',
    'FAILED_NON_RETRYABLE',
    'CONFLICT_OPEN',
    'UNKNOWN_COMMIT_OUTCOME',
    'EXPIRED',
  ] as const),
  RETRY_WAIT: Object.freeze([
    'PROCESSING',
    'FAILED_NON_RETRYABLE',
    'EXPIRED',
    'SUPERSEDED',
    'CANCELLED',
  ] as const),
  FAILED_RETRYABLE: Object.freeze([
    'RETRY_WAIT',
    'FAILED_NON_RETRYABLE',
    'EXPIRED',
    'SUPERSEDED',
    'CANCELLED',
  ] as const),
  CONFLICT_OPEN: Object.freeze([
    'SUPERSEDED',
    'FAILED_NON_RETRYABLE',
    'CANCELLED',
    'EXPIRED',
  ] as const),
  UNKNOWN_COMMIT_OUTCOME: Object.freeze([
    'ACKNOWLEDGED_SERVER_REF',
    'CONFLICT_OPEN',
    'FAILED_NON_RETRYABLE',
    'RETRY_WAIT',
  ] as const),
  ACKNOWLEDGED_SERVER_REF: Object.freeze([] as const),
  FAILED_NON_RETRYABLE: Object.freeze([] as const),
  SUPERSEDED: Object.freeze([] as const),
  EXPIRED: Object.freeze([] as const),
  CANCELLED: Object.freeze([] as const),
});

export const VAN_OFFLINE_STATUS_TO_SYNC_STATE: Readonly<
  Record<VanOfflineLifecycleStatus, SyncOperationState>
> = Object.freeze({
  PENDING: SyncOperationState.PendingLocal,
  QUEUED_LOCAL: SyncOperationState.QueuedForUpload,
  PROCESSING: SyncOperationState.InFlight,
  RETRY_WAIT: SyncOperationState.QueuedForUpload,
  ACKNOWLEDGED_SERVER_REF: SyncOperationState.AppliedAuthoritative,
  FAILED_RETRYABLE: SyncOperationState.QueuedForUpload,
  FAILED_NON_RETRYABLE: SyncOperationState.Rejected,
  CONFLICT_OPEN: SyncOperationState.ConflictManualReview,
  UNKNOWN_COMMIT_OUTCOME: SyncOperationState.ConflictManualReview,
  SUPERSEDED: SyncOperationState.Rejected,
  EXPIRED: SyncOperationState.Rejected,
  CANCELLED: SyncOperationState.Rejected,
});

export const VAN_OFFLINE_FAILURE_KINDS = Object.freeze([
  'none',
  'retryable_network_or_transient',
  'non_retryable_validation',
  'non_retryable_auth_or_tenant',
  'non_retryable_policy_rejection',
  'unknown_commit_timeout',
] as const);

export type VanOfflineFailureKind = (typeof VAN_OFFLINE_FAILURE_KINDS)[number];

export const VAN_OFFLINE_NON_RETRYABLE_FAILURE_KINDS: ReadonlySet<VanOfflineFailureKind> =
  new Set<VanOfflineFailureKind>([
    'non_retryable_validation',
    'non_retryable_auth_or_tenant',
    'non_retryable_policy_rejection',
  ]);

// ---------------------------------------------------------------------------
// Conflict Classification (Strictly Separated from Resolution)
// ---------------------------------------------------------------------------

export const VAN_OFFLINE_CONFLICT_KINDS = Object.freeze([
  'duplicate_operation',
  'payload_mutation',
  'tenant_mismatch',
  'stale_business_reference',
  'dependency_failure',
  'version_mismatch',
  'server_rejection',
  'unknown_commit_outcome',
  'superseded_operation',
  'out_of_order_replay',
  'conflicting_authoritative_state',
] as const);

export type VanOfflineConflictKind = (typeof VAN_OFFLINE_CONFLICT_KINDS)[number];

export type VanOfflineConflictResolutionState =
  | 'unresolved'
  | 'pending_server_revalidation'
  | 'escalated';

export type VanOfflineActorRole =
  | 'driver'
  | 'salesman'
  | 'supervisor'
  | 'dispatcher'
  | 'sync_operator'
  | 'auditor';

export const VAN_OFFLINE_ALLOWED_TRANSITION_ROLES: ReadonlySet<VanOfflineActorRole> =
  new Set<VanOfflineActorRole>(['supervisor', 'dispatcher', 'sync_operator']);

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum VanOfflineSyncErrorCode {
  AuthorityUnavailable = 'VAN_OFF_AUTHORITY_UNAVAILABLE',
  MalformedInput = 'VAN_OFF_MALFORMED_INPUT',
  HostileInput = 'VAN_OFF_HOSTILE_INPUT',
  BypassClaimForbidden = 'VAN_OFF_BYPASS_CLAIM_FORBIDDEN',
  NonClaimBoundaryBreach = 'VAN_OFF_NON_CLAIM_BOUNDARY_BREACH',
  AiActorForbidden = 'VAN_OFF_AI_ACTOR_FORBIDDEN',
  TenantMismatch = 'VAN_OFF_TENANT_MISMATCH',
  DeviceMismatch = 'VAN_OFF_DEVICE_MISMATCH',
  SessionMismatch = 'VAN_OFF_SESSION_MISMATCH',
  UnsupportedOperationType = 'VAN_OFF_UNSUPPORTED_OPERATION_TYPE',
  UnsupportedPayloadVersion = 'VAN_OFF_UNSUPPORTED_PAYLOAD_VERSION',
  InvalidIdempotencyKey = 'VAN_OFF_INVALID_IDEMPOTENCY_KEY',
  InvalidDigest = 'VAN_OFF_INVALID_DIGEST',
  DuplicateOperation = 'VAN_OFF_DUPLICATE_OPERATION',
  PayloadMutationConflict = 'VAN_OFF_PAYLOAD_MUTATION_CONFLICT',
  InvalidRetryBounds = 'VAN_OFF_INVALID_RETRY_BOUNDS',
  NonRetryableInRetryWait = 'VAN_OFF_NON_RETRYABLE_IN_RETRY_WAIT',
  SupersededReplayForbidden = 'VAN_OFF_SUPERSEDED_REPLAY_FORBIDDEN',
  UnknownOutcomeTreatedAsSuccess = 'VAN_OFF_UNKNOWN_OUTCOME_AS_SUCCESS',
  InvalidServerAck = 'VAN_OFF_INVALID_SERVER_ACK',
  LocalAckAsServerAcceptance = 'VAN_OFF_LOCAL_ACK_AS_SERVER_ACCEPTANCE',
  ClientTimestampAuthoritative = 'VAN_OFF_CLIENT_TIMESTAMP_AUTHORITATIVE',
  InvalidTimestamp = 'VAN_OFF_INVALID_TIMESTAMP',
  InvalidChronology = 'VAN_OFF_INVALID_CHRONOLOGY',
  OperationExpired = 'VAN_OFF_OPERATION_EXPIRED',
  MissingDependency = 'VAN_OFF_MISSING_DEPENDENCY',
  DependencyCycle = 'VAN_OFF_DEPENDENCY_CYCLE',
  DependencyNotAcknowledged = 'VAN_OFF_DEPENDENCY_NOT_ACKNOWLEDGED',
  CrossTenantDependency = 'VAN_OFF_CROSS_TENANT_DEPENDENCY',
  OutOfOrderReplay = 'VAN_OFF_OUT_OF_ORDER_REPLAY',
  DuplicateSequenceNumber = 'VAN_OFF_DUPLICATE_SEQUENCE_NUMBER',
  InvalidSequenceNumber = 'VAN_OFF_INVALID_SEQUENCE_NUMBER',
  GraphLimitExceeded = 'VAN_OFF_GRAPH_LIMIT_EXCEEDED',
  IllegalTransition = 'VAN_OFF_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'VAN_OFF_TERMINAL_STATE_LOCKED',
  StaleVersion = 'VAN_OFF_STALE_VERSION',
  UnauthorizedTransitionRole = 'VAN_OFF_UNAUTHORIZED_TRANSITION_ROLE',
  MissingTransitionReason = 'VAN_OFF_MISSING_TRANSITION_REASON',
  ConflictAutoResolutionForbidden = 'VAN_OFF_CONFLICT_AUTO_RESOLUTION_FORBIDDEN',
  CheckpointExpired = 'VAN_OFF_CHECKPOINT_EXPIRED',
  CheckpointSkipsUnresolved = 'VAN_OFF_CHECKPOINT_SKIPS_UNRESOLVED',
  CheckpointDurableClaimForbidden = 'VAN_OFF_CHECKPOINT_DURABLE_CLAIM_FORBIDDEN',
  BatchLimitExceeded = 'VAN_OFF_BATCH_LIMIT_EXCEEDED',
}

// ---------------------------------------------------------------------------
// Core Integration & Envelope Contracts
// ---------------------------------------------------------------------------

export interface VanOfflineAuthorityAvailability {
  readonly offlineQueueAdapter: AdapterAvailabilityState;
  readonly idempotencyStoreAdapter: AdapterAvailabilityState;
  readonly syncTransportAdapter: AdapterAvailabilityState;
  readonly serverAuthAdapter: AdapterAvailabilityState;
  readonly checkpointStoreAdapter: AdapterAvailabilityState;
  readonly auditSinkAdapter: AdapterAvailabilityState;
  readonly isOfflineSyncAuthorityReady: false;
  readonly reason: string | null;
}

export interface VanOfflineServerAckRef {
  readonly ackId: VanOfflineAckId;
  readonly operationId: VanOfflineOperationId;
  readonly tenantId: TenantId;
  readonly payloadDigestSha256: string;
  readonly serverSequenceRef: number;
  readonly serverAcknowledgedAtUtc: string;
  readonly serverRevalidated: true;
  readonly isLocalQueueAck: false;
  readonly p8DeliveryOfflineOpId?: DeliveryOfflineOpId | null;
  readonly p8DeliveryReplayStatus?: DeliveryOfflineReplayStatus | null;
  readonly p7WarehouseSyncStatus?: OfflineSyncStatus | null;
}

export interface VanOfflineConflictRecord {
  readonly conflictId: VanOfflineConflictId;
  readonly operationId: VanOfflineOperationId;
  readonly tenantId: TenantId;
  readonly kind: VanOfflineConflictKind;
  readonly conflictPolicy: SyncConflictPolicy;
  readonly resolutionState: VanOfflineConflictResolutionState;
  readonly autoResolved: false;
  readonly detectedAtUtc: string;
  readonly detail: string;
  readonly conflictingOperationId: VanOfflineOperationId | null;
}

export interface VanOfflineOperationEnvelope {
  readonly contractVersion: typeof VAN_OFFLINE_SYNC_CONTRACT_VERSION;
  readonly operationId: VanOfflineOperationId;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly deviceId: VanOfflineDeviceId;
  readonly sessionId: VanOfflineSessionId;
  readonly vanTripId: VanTripId;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly permissionRef: PermissionCode | null;
  readonly operationType: VanOfflineOperationType;
  readonly payloadVersion: number;
  readonly payloadDigestSha256: string;
  readonly clientSequenceNumber: number;
  readonly expectedAggregateVersion: number;
  readonly dependsOnOperationIds: readonly VanOfflineOperationId[];
  readonly clientCreatedAtUtc: string;
  /** Client timestamps and ordering are NEVER authoritative on the server. */
  readonly clientOrderIsAuthoritative: false;
  readonly syncedAtUtc: string | null;
  readonly expiresAtUtc: string;
  readonly status: VanOfflineLifecycleStatus;
  readonly retryCount: number;
  readonly maxRetries: number;
  readonly failureKind: VanOfflineFailureKind;
  readonly supersedesOperationId: VanOfflineOperationId | null;
  readonly serverAckRef: VanOfflineServerAckRef | null;
  readonly conflictRefs: readonly VanOfflineConflictRecord[];
  readonly authorityNonClaims: VanOfflineSyncNonClaims;
  readonly metadata?: Readonly<Record<string, unknown>> | null;
}

export interface VanOfflineCheckpointRecord {
  readonly checkpointId: VanOfflineCheckpointId;
  readonly tenantId: TenantId;
  readonly deviceId: VanOfflineDeviceId;
  readonly sessionId: VanOfflineSessionId;
  readonly lastAcknowledgedSequence: number;
  readonly acknowledgedOperationIds: readonly VanOfflineOperationId[];
  readonly unresolvedOperationIds: readonly VanOfflineOperationId[];
  readonly capturedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly isDurableCheckpoint: false;
  readonly authorityNonClaims: VanOfflineSyncNonClaims;
}

export interface TransitionOfflineOperationRequest {
  readonly operationId: VanOfflineOperationId;
  readonly tenantId: TenantId;
  readonly fromStatus: VanOfflineLifecycleStatus;
  readonly toStatus: VanOfflineLifecycleStatus;
  readonly expectedVersion: number;
  readonly currentVersion: number;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly actorRole: VanOfflineActorRole;
  readonly failureKind: VanOfflineFailureKind;
  readonly hasValidServerAck: boolean;
  readonly transitionAtUtc: string;
  readonly reason: string;
}

export interface VanOfflineSyncBatchSummary {
  readonly contractVersion: typeof VAN_OFFLINE_SYNC_CONTRACT_VERSION;
  readonly batchId: VanOfflineBatchId;
  readonly tenantId: TenantId;
  readonly totalOperations: number;
  readonly countsByStatus: Readonly<Record<VanOfflineLifecycleStatus, number>>;
  readonly countsByConflictKind: Readonly<Record<VanOfflineConflictKind, number>>;
  readonly unresolvedCount: number;
  readonly openConflictCount: number;
  readonly unknownCommitCount: number;
  readonly acknowledgedRefCount: number;
  readonly highestAcknowledgedSequence: number;
  readonly isDurableSync: false;
  readonly isExactlyOnceGuaranteed: false;
  readonly hasLiveSynchronization: false;
  readonly authorityNonClaims: VanOfflineSyncNonClaims;
}
