/**
 * P8.16 — Offline Delivery, Durable Replay & Recovery Contracts.
 *
 * Pure, DB-agnostic, immutable contracts defining offline delivery operation
 * envelopes, bounded capture/replay scope, fail-closed infrastructure ports,
 * and 14 history-preserving conflict/recovery playbooks.
 *
 * VERIFIED REPOSITORY INFRASTRUCTURE TRUTH:
 * - NO durable local offline queue (SQLite / IndexedDB) exists in this repo.
 * - `server/db/schema/postgres/index.ts` and `sqlite/index.ts` are empty stubs.
 * - `package.json` contains zero database or durable queue drivers.
 * - NO live server-side unique idempotency table, crash-safe replay checkpoint,
 *   or durable audit outbox exists.
 * - NO live authenticated sync resolver exists (`MW-GAP-10`).
 * - Existing P6.16 (`server/sales/offlineSync.ts`) and P7.16
 *   (`src/shared/warehouseOfflineSyncContracts.ts`) establish pure contracts
 *   and fail-closed unavailable persistence adapters only.
 *
 * STRICT NON-CLAIMS:
 * - Pure replay contracts != durable offline persistence.
 * - In-memory evaluation != crash-safe or cross-process durability.
 * - Offline operations are UNTRUSTED REQUESTS — never authoritative decisions.
 * - Zero inventory/reservation/receipt/Khata/financial posting authority.
 * - Zero client-side identity, role, or approval authority.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'` and `WAREHOUSE_POSTING_DISABLED`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryOfflineOpId,
  type DeliveryTripId,
  type DeliveryTripStopId,
} from './deliveryContracts.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import { SyncConflictPolicy, SyncOperationState } from './events.ts';
import type { AuthPrincipal, TenantContext, TenantId } from './security.ts';

export const DELIVERY_OFFLINE_GOVERNANCE_VERSION = 'p8.16.v1' as const;
export const SUPPORTED_DELIVERY_OFFLINE_SCHEMA_VERSIONS = Object.freeze([
  'delivery.offline.v1',
] as const);
export type SupportedDeliveryOfflineSchemaVersion =
  (typeof SUPPORTED_DELIVERY_OFFLINE_SCHEMA_VERSIONS)[number];

export const SUPPORTED_DELIVERY_DIGEST_ALGORITHMS = Object.freeze(['sha256'] as const);
export type SupportedDeliveryDigestAlgorithm = (typeof SUPPORTED_DELIVERY_DIGEST_ALGORITHMS)[number];

export const MAX_DELIVERY_OFFLINE_BATCH_SIZE = 200 as const;
export const MAX_DELIVERY_OFFLINE_DEPENDENCIES = 32 as const;
export const MAX_DELIVERY_OFFLINE_RETRY_ATTEMPTS = 10 as const;

export const DELIVERY_OFFLINE_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
  durableLocalQueueImplemented: false as const,
  durableServerIdempotencyImplemented: false as const,
  crashSafeCheckpointsImplemented: false as const,
  liveAuthenticatedSyncImplemented: false as const,
  inMemorySimulationIsDurable: false as const,
  realPostgresVerified: false as const,
  realSqliteVerified: false as const,
  clientAuthTrusted: false as const,
  allowsAiOfflineDecisions: false as const,
  mutatesInventoryOrReservations: false as const,
  issuesReceiptOrKhata: false as const,
  approvesFinancialPostings: false as const,
  overridesServerLifecycle: false as const,
  enablesWarehousePosting: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
});

// ---------------------------------------------------------------------------
// Bounded Offline Scope (Allowed Capture Types vs Forbidden Authority Actions)
// ---------------------------------------------------------------------------

export const ALLOWED_DELIVERY_OFFLINE_OPERATION_TYPES = Object.freeze([
  'trip_snapshot_capture',
  'stop_execution_attempt',
  'partial_or_failed_outcome',
  'pod_evidence_metadata',
  'return_declaration',
  'cash_collection_declaration',
  'exception_or_recovery_record',
] as const);

export type DeliveryOfflineOperationType =
  (typeof ALLOWED_DELIVERY_OFFLINE_OPERATION_TYPES)[number];

export const FORBIDDEN_OFFLINE_AUTHORITY_ACTIONS = Object.freeze([
  'assign_or_authorize_driver',
  'transfer_stock_custody',
  'confirm_warehouse_receiving',
  'post_inventory_or_reservation',
  'issue_receipt_or_update_khata',
  'approve_refund_settlement_or_posting',
  'override_server_lifecycle',
] as const);

export type ForbiddenOfflineAuthorityAction = (typeof FORBIDDEN_OFFLINE_AUTHORITY_ACTIONS)[number];

// ---------------------------------------------------------------------------
// Replay Statuses & Canonical Mapping to `src/shared/events.ts`
// ---------------------------------------------------------------------------

export type DeliveryOfflineReplayStatus =
  | 'pending_local'
  | 'queued_for_upload'
  | 'in_flight'
  | 'idempotent_replay'
  | 'accepted_for_server_eval'
  | 'sequence_gap_held'
  | 'dependency_blocked'
  | 'conflicted'
  | 'rejected'
  | 'unresolved_interrupted'
  | 'retry_exhausted';

export const DELIVERY_OFFLINE_STATUS_TO_SYNC_STATE: Readonly<
  Record<DeliveryOfflineReplayStatus, SyncOperationState>
> = Object.freeze({
  pending_local: SyncOperationState.PendingLocal,
  queued_for_upload: SyncOperationState.QueuedForUpload,
  in_flight: SyncOperationState.InFlight,
  idempotent_replay: SyncOperationState.AppliedAuthoritative,
  accepted_for_server_eval: SyncOperationState.InFlight,
  sequence_gap_held: SyncOperationState.ConflictManualReview,
  dependency_blocked: SyncOperationState.ConflictManualReview,
  conflicted: SyncOperationState.ConflictManualReview,
  rejected: SyncOperationState.Rejected,
  unresolved_interrupted: SyncOperationState.ConflictManualReview,
  retry_exhausted: SyncOperationState.ConflictManualReview,
});

export const DELIVERY_OFFLINE_DEFAULT_CONFLICT_POLICY = SyncConflictPolicy.ManualReview;

// ---------------------------------------------------------------------------
// Error Codes & Diagnostics
// ---------------------------------------------------------------------------

export enum DeliveryOfflineErrorCode {
  MalformedEnvelope = 'DLV_OFF_MALFORMED_ENVELOPE',
  CrossTenantMismatch = 'DLV_OFF_CROSS_TENANT_MISMATCH',
  UnsupportedSchemaVersion = 'DLV_OFF_UNSUPPORTED_SCHEMA',
  UnsupportedOperationType = 'DLV_OFF_UNSUPPORTED_OP_TYPE',
  ForbiddenOfflineAction = 'DLV_OFF_FORBIDDEN_AUTHORITY_ACTION',
  UntrustedClientClaim = 'DLV_OFF_UNTRUSTED_CLIENT_CLAIM',
  InvalidDigest = 'DLV_OFF_INVALID_DIGEST',
  DigestMismatch = 'DLV_OFF_DIGEST_MISMATCH',
  DuplicateOperation = 'DLV_OFF_DUPLICATE_OPERATION',
  IdempotencyPayloadConflict = 'DLV_OFF_IDEMPOTENCY_CONFLICT',
  SequenceGap = 'DLV_OFF_SEQUENCE_GAP',
  OutOfOrderSequence = 'DLV_OFF_OUT_OF_ORDER_SEQUENCE',
  StaleTripVersion = 'DLV_OFF_STALE_TRIP_VERSION',
  StaleStopVersion = 'DLV_OFF_STALE_STOP_VERSION',
  MissingParentOperation = 'DLV_OFF_MISSING_PARENT_OP',
  DependencyCycle = 'DLV_OFF_DEPENDENCY_CYCLE',
  ConflictingDeliveryAttempt = 'DLV_OFF_CONFLICTING_ATTEMPT',
  PartialReplayInterrupted = 'DLV_OFF_PARTIAL_REPLAY_INTERRUPTED',
  RetryExhausted = 'DLV_OFF_RETRY_EXHAUSTED',
  BatchLimitExceeded = 'DLV_OFF_BATCH_LIMIT_EXCEEDED',
  ServerUnavailable = 'DLV_OFF_SERVER_UNAVAILABLE',
  AuthUnavailable = 'DLV_OFF_AUTH_UNAVAILABLE',
  PersistenceUnavailable = 'DLV_OFF_PERSISTENCE_UNAVAILABLE',
  AiActorForbidden = 'DLV_OFF_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryBreach = 'DLV_OFF_NON_CLAIM_BOUNDARY_BREACH',
}

export interface DeliveryOfflineIssue {
  readonly code: DeliveryOfflineErrorCode;
  readonly severity: 'error' | 'warning';
  readonly operationId: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Immutable Offline Operation Envelope & Replay Evaluation Contracts
// ---------------------------------------------------------------------------

export interface DeliveryOfflineUntrustedClientClaims {
  readonly assertedActorId?: string;
  readonly assertedTenantId?: string;
  readonly assertedRoleIds?: readonly string[];
  readonly assertedApproved?: boolean;
  readonly bypassAuth?: boolean;
  readonly bypassSod?: boolean;
}

export interface DeliveryOfflineOperationEnvelope {
  readonly operationId: DeliveryOfflineOpId;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly stopId: DeliveryTripStopId | null;
  readonly attemptId: DeliveryAttemptId | null;
  readonly operationType: DeliveryOfflineOperationType | string;
  readonly schemaVersion: SupportedDeliveryOfflineSchemaVersion | string;
  readonly clientSequenceNumber: number;
  readonly expectedAggregateVersion: number;
  readonly capturedAtUtc: string;
  readonly dependsOnOperationIds: readonly DeliveryOfflineOpId[];
  readonly payloadDigest: string;
  readonly digestAlgorithm: SupportedDeliveryDigestAlgorithm | string;
  readonly originalEvidenceRefs: readonly string[];
  readonly replayStatus: DeliveryOfflineReplayStatus;
  readonly recoveryRef: string | null;
  readonly attemptCount: number;
  /** Optional untrusted client claims — ALWAYS rejected if asserting authority. */
  readonly untrustedClientClaims?: DeliveryOfflineUntrustedClientClaims | null;
  /** Optional conflict discriminator for delivery attempt outcome comparison. */
  readonly outcomeFingerprint?: string | null;
}

export interface PriorProcessedOfflineOperationRef {
  readonly operationId: DeliveryOfflineOpId;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly payloadDigest: string;
  readonly digestAlgorithm: string;
  readonly clientSequenceNumber: number;
  readonly stopId: DeliveryTripStopId | null;
  readonly attemptId: DeliveryAttemptId | null;
  readonly outcomeFingerprint: string | null;
}

export interface DeliveryOfflineInfrastructureCapabilities {
  readonly durableClientQueue: boolean;
  readonly atomicOperationInsert: boolean;
  readonly crashSafeReplayCheckpoints: boolean;
  readonly serverUniqueIdempotencyConstraint: boolean;
  readonly tenantScopedReplayTransactions: boolean;
  readonly durableAuditOutbox: boolean;
  readonly authenticatedSyncTransport: boolean;
}

export interface DeliveryOfflineAuthContext {
  readonly serverAvailable: boolean;
  readonly authResolverAvailable: boolean;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
}

export interface EvaluateDeliveryOfflineReplayInput {
  readonly batchId: string;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly currentTripVersion: number;
  readonly currentStopVersions: ReadonlyMap<string, number>;
  readonly startingExpectedSequence: number;
  readonly maxRetryAttempts: number;
  readonly operations: readonly DeliveryOfflineOperationEnvelope[];
  readonly priorProcessedOperations: readonly PriorProcessedOfflineOperationRef[];
  /** Optional server-recomputed digest map for verifying payload integrity. */
  readonly serverVerifiedDigests?: ReadonlyMap<string, string>;
  /** When non-null, simulates interrupted replay at the specified operationId. */
  readonly interruptedAtOperationId: DeliveryOfflineOpId | null;
  readonly infrastructure: DeliveryOfflineInfrastructureCapabilities;
  readonly auth: DeliveryOfflineAuthContext;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

export interface EvaluatedOfflineOperationResult {
  readonly operationId: DeliveryOfflineOpId;
  readonly originalIndex: number;
  readonly clientSequenceNumber: number;
  readonly nextReplayStatus: DeliveryOfflineReplayStatus;
  readonly canonicalSyncState: SyncOperationState;
  readonly idempotentReplay: boolean;
  readonly preservedOriginalHistory: true;
  readonly issues: readonly DeliveryOfflineIssue[];
  readonly recoveryScenario: DeliveryOfflineRecoveryScenario | null;
}

export interface DeliveryOfflineReplayEvaluationResult {
  readonly governanceVersion: typeof DELIVERY_OFFLINE_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED';
  readonly batchId: string;
  readonly allowed: boolean;
  readonly persistenceUnavailable: boolean;
  readonly allDurableCapabilitiesVerified: boolean;
  readonly orderedOperationResults: readonly EvaluatedOfflineOperationResult[];
  readonly preservedOperationOrderIds: readonly DeliveryOfflineOpId[];
  readonly recoveryScenariosTriggered: readonly DeliveryOfflineRecoveryScenario[];
  readonly issues: readonly DeliveryOfflineIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly durableLocalQueueImplemented: false;
  readonly durableServerIdempotencyImplemented: false;
  readonly crashSafeCheckpointsImplemented: false;
  readonly liveAuthenticatedSyncImplemented: false;
  readonly inMemorySimulationIsDurable: false;
  readonly realPostgresVerified: false;
  readonly realSqliteVerified: false;
  readonly clientAuthTrusted: false;
  readonly allowsAiOfflineDecisions: false;
  readonly mutatesInventoryOrReservations: false;
  readonly issuesReceiptOrKhata: false;
  readonly approvesFinancialPostings: false;
  readonly overridesServerLifecycle: false;
  readonly enablesWarehousePosting: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
}

// ---------------------------------------------------------------------------
// Fail-Closed Persistence Port (Zero Fake Durability)
// ---------------------------------------------------------------------------

export interface DeliveryOfflinePersistencePortResult<T> {
  readonly ok: false;
  readonly code: DeliveryOfflineErrorCode.PersistenceUnavailable;
  readonly message: string;
  readonly durable: false;
  readonly value: T | null;
}

export interface DeliveryOfflinePersistencePort {
  readonly isDurable: false;
  readonly capabilities: DeliveryOfflineInfrastructureCapabilities;
  enqueue(
    envelope: DeliveryOfflineOperationEnvelope,
  ): DeliveryOfflinePersistencePortResult<DeliveryOfflineOpId>;
  loadCheckpoint(
    tenantId: TenantId,
    tripId: DeliveryTripId,
  ): DeliveryOfflinePersistencePortResult<number>;
  recordReplayResult(
    result: EvaluatedOfflineOperationResult,
  ): DeliveryOfflinePersistencePortResult<string>;
  checkIdempotency(
    tenantId: TenantId,
    idempotencyKey: string,
  ): DeliveryOfflinePersistencePortResult<PriorProcessedOfflineOperationRef>;
}

/**
 * Default fail-closed adapter reflecting verified repository reality:
 * no SQLite/IndexedDB queue, no PostgreSQL driver, no crash-safe checkpoints,
 * no durable cross-process idempotency table, and no durable audit outbox.
 */
export function createUnavailableDeliveryOfflinePersistencePort(): DeliveryOfflinePersistencePort {
  const unavailableCapabilities: DeliveryOfflineInfrastructureCapabilities = Object.freeze({
    durableClientQueue: false,
    atomicOperationInsert: false,
    crashSafeReplayCheckpoints: false,
    serverUniqueIdempotencyConstraint: false,
    tenantScopedReplayTransactions: false,
    durableAuditOutbox: false,
    authenticatedSyncTransport: false,
  });

  const fail = <T>(op: string): DeliveryOfflinePersistencePortResult<T> =>
    Object.freeze({
      ok: false as const,
      code: DeliveryOfflineErrorCode.PersistenceUnavailable,
      message: `Durable offline persistence unavailable for '${op}'; no SQLite/IndexedDB queue or PostgreSQL schema/driver is implemented.`,
      durable: false as const,
      value: null,
    });

  return Object.freeze({
    isDurable: false as const,
    capabilities: unavailableCapabilities,
    enqueue: () => fail<DeliveryOfflineOpId>('enqueue'),
    loadCheckpoint: () => fail<number>('loadCheckpoint'),
    recordReplayResult: () => fail<string>('recordReplayResult'),
    checkIdempotency: () => fail<PriorProcessedOfflineOperationRef>('checkIdempotency'),
  });
}

// ---------------------------------------------------------------------------
// 14 History-Preserving Conflict & Recovery Playbooks
// ---------------------------------------------------------------------------

export type DeliveryOfflineRecoveryScenario =
  | 'duplicate_replay'
  | 'sequence_gap'
  | 'stale_trip_version'
  | 'stale_stop_version'
  | 'missing_parent_operation'
  | 'dependency_cycle'
  | 'unsupported_schema'
  | 'cross_tenant_operation'
  | 'digest_mismatch'
  | 'conflicting_delivery_attempts'
  | 'partial_replay_interruption'
  | 'server_unavailable'
  | 'authorization_unavailable'
  | 'retry_exhausted';

export interface DeliveryOfflineRecoveryPlaybook {
  readonly scenario: DeliveryOfflineRecoveryScenario;
  readonly preservesOriginalOrderAndHistory: true;
  readonly silentlyDiscardsOrReorders: false;
  readonly convertsUnknownOutcomeToSuccess: false;
  readonly requiresManualOrServerReview: boolean;
  readonly recommendedAction: string;
}

export const DELIVERY_OFFLINE_RECOVERY_PLAYBOOKS: Readonly<
  Record<DeliveryOfflineRecoveryScenario, DeliveryOfflineRecoveryPlaybook>
> = Object.freeze({
  duplicate_replay: Object.freeze({
    scenario: 'duplicate_replay',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: false,
    recommendedAction:
      'Return idempotent_replay when operationId, idempotencyKey, digestAlgorithm, and payloadDigest match; reject conflicting payloads.',
  }),
  sequence_gap: Object.freeze({
    scenario: 'sequence_gap',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Hold operation in sequence_gap_held until missing earlier clientSequenceNumber arrives; never skip silently.',
  }),
  stale_trip_version: Object.freeze({
    scenario: 'stale_trip_version',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Reject stale replay against outdated trip version; fetch current server trip snapshot for human-reviewed conflict resolution.',
  }),
  stale_stop_version: Object.freeze({
    scenario: 'stale_stop_version',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Mark operation conflicted against newer server stop version; preserve client envelope and escalate for manual review.',
  }),
  missing_parent_operation: Object.freeze({
    scenario: 'missing_parent_operation',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Keep operation dependency_blocked until all referenced parent operationIds are received and validated.',
  }),
  dependency_cycle: Object.freeze({
    scenario: 'dependency_cycle',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Reject cyclic dependency graph and mark participating operations conflicted without attempting partial execution.',
  }),
  unsupported_schema: Object.freeze({
    scenario: 'unsupported_schema',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Reject envelopes with unknown schemaVersion permanently while retaining raw history for diagnostics.',
  }),
  cross_tenant_operation: Object.freeze({
    scenario: 'cross_tenant_operation',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Quarantine and permanently reject cross-tenant envelopes; never mix into another tenant replay batch.',
  }),
  digest_mismatch: Object.freeze({
    scenario: 'digest_mismatch',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Reject corrupted or tampered payload digest immediately; require re-capture or forensic audit.',
  }),
  conflicting_delivery_attempts: Object.freeze({
    scenario: 'conflicting_delivery_attempts',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Hold conflicting stop/attempt envelopes in conflicted state for independent supervisor resolution; never overwrite.',
  }),
  partial_replay_interruption: Object.freeze({
    scenario: 'partial_replay_interruption',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Leave interrupted and subsequent operations in unresolved_interrupted state until server checkpoint reconciliation exists.',
  }),
  server_unavailable: Object.freeze({
    scenario: 'server_unavailable',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: false,
    recommendedAction:
      'Keep operations pending_local/queued_for_upload (non-durable without local storage); fail closed without pretending sync succeeded.',
  }),
  authorization_unavailable: Object.freeze({
    scenario: 'authorization_unavailable',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Fail closed until server-verified auth_token context and principal resolver are available; never trust offline claims.',
  }),
  retry_exhausted: Object.freeze({
    scenario: 'retry_exhausted',
    preservesOriginalOrderAndHistory: true,
    silentlyDiscardsOrReorders: false,
    convertsUnknownOutcomeToSuccess: false,
    requiresManualOrServerReview: true,
    recommendedAction:
      'Stop automatic retries at retry_exhausted and route preserved operation history to manual supervisor triage.',
  }),
});

export function getDeliveryOfflineRecoveryPlaybook(
  scenario: DeliveryOfflineRecoveryScenario,
): DeliveryOfflineRecoveryPlaybook {
  return DELIVERY_OFFLINE_RECOVERY_PLAYBOOKS[scenario];
}
