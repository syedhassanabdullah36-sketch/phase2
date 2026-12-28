/**
 * P7.05 — Shared Transactions, Security, Audit, Idempotency & Reliability Contracts.
 *
 * Pure, DB-agnostic, isomorphic contracts defining the minimum fail-closed
 * infrastructure boundaries required before any future live warehouse operations.
 *
 * REUSED AUTHORITIES (ZERO DUPLICATION):
 * - Security & Governance: `ActorId`, `ActorKind`, `AuthPrincipal`,
 *   `PermissionCode`, `TenantContext`, `TenantId` (`src/shared/security.ts`)
 * - Warehouse Access (`MW-GAP-10`): `WarehouseAccessGrant`
 *   (`src/shared/securityTenantIsolationContracts.ts`)
 * - Warehouse Identity: `WarehouseId` (`src/shared/warehouse.ts`)
 * - Constants: `AiAuthorityLevel`, `DomainId` (`src/shared/constants.ts`)
 * - Transaction Coordinator (server): `TransactionalUnitOfWork` (`server/db/unitOfWork.ts`)
 *
 * STRICT NON-CLAIMS:
 * - Sole stock authority: P3.3 `StockLedgerService`.
 * - Sole reservation authority: P3.5 `ReservationLifecycleService`.
 * - Sole sales fulfilment demand authority: P6 Sales & Order Management.
 * - `WAREHOUSE_POSTING_DISABLED` remains strictly enforced.
 * - No live PostgreSQL adapter, durable idempotency store, persisted audit sink,
 *   transactional outbox worker, or production IdP/RBAC exists in this increment.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { ActorId, ActorKind, AuthPrincipal, PermissionCode, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

export const WAREHOUSE_RELIABILITY_CONTRACT_VERSION = 'p7.05.v1' as const;
export const WAREHOUSE_REQUEST_HASH_ALGORITHM = 'sha256' as const;
export const MAX_RELIABILITY_PAYLOAD_BYTES = 32_768 as const;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128 as const;
export const MAX_AUDIT_SUMMARY_LENGTH = 240 as const;
export const MAX_OUTBOX_ATTEMPTS_LIMIT = 10 as const;

export const WAREHOUSE_AUTHORITY_MAP = Object.freeze({
  soleStockAuthority: 'P3.3_StockLedgerService' as const,
  soleReservationAuthority: 'P3.5_ReservationLifecycleService' as const,
  soleSalesDemandAuthority: 'P6_SalesOrderManagement' as const,
  sharedTransactionCoordinator: 'P6.07_TransactionalUnitOfWork' as const,
  warehousePostingFlag: 'WAREHOUSE_POSTING_DISABLED' as const,
});

export const WAREHOUSE_RELIABILITY_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  realPostgresVerified: false as const,
  durableIdempotencyVerified: false as const,
  crossProcessIdempotencyVerified: false as const,
  durableAuditVerified: false as const,
  durableOutboxVerified: false as const,
  productionAuthVerified: false as const,
  rbacMatrixRatified: false as const,
  warehousePostingEnabled: false as const,
  createsCompetingStockAuthority: false as const,
  createsCompetingTransactionCoordinator: false as const,
});

export const WAREHOUSE_RELIABILITY_BLOCKERS = Object.freeze([
  'RC-DB-01_no_live_postgresql_driver_or_schema',
  'P3_5_HIGH_01_disjoint_stock_and_reservation_transactions',
  'WAREHOUSE_POSTING_DISABLED_production_blockers_a_b_high_01',
  'MW_GAP_10_unwired_server_auth_and_warehouse_access_resolver',
  'RC-IDEM-01_no_cross_process_durable_idempotency_table',
  'NO_PERSISTED_AUDIT_SINK_and_no_transactional_outbox_worker',
  'P6-OD-01_stock_deduction_timing_unresolved',
  'P6-OD-06_partial_fulfilment_and_short_pick_unresolved',
  'P6-OD-07_return_and_quarantine_release_unresolved',
  'P6-OD-09_rbac_matrix_and_sod_thresholds_unresolved',
  'P6-OD-10_offline_staleness_and_conflict_sla_unresolved',
  'P7-OD-01_optional_location_metadata_on_p3_3_movement',
  'P7-OD-02_min_remaining_shelf_life_and_fefo_override',
  'P7-OD-03_cycle_count_variance_approval_thresholds',
] as const);

export type WarehouseReliabilityBlocker = (typeof WAREHOUSE_RELIABILITY_BLOCKERS)[number];

// ---------------------------------------------------------------------------
// Stable Error Codes
// ---------------------------------------------------------------------------

export enum WarehouseReliabilityErrorCode {
  MalformedInput = 'WH_REL_MALFORMED_INPUT',
  HostileInput = 'WH_REL_HOSTILE_INPUT',
  ForgedClientClaim = 'WH_REL_FORGED_CLIENT_CLAIM',
  UnverifiedTenantContext = 'WH_REL_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantDenied = 'WH_REL_CROSS_TENANT_DENIED',
  WarehouseAccessUnavailable = 'WH_REL_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_REL_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_REL_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_REL_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_REL_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_REL_MISSING_APPROVAL_EVIDENCE',
  InvalidIdempotencyKey = 'WH_REL_INVALID_IDEMPOTENCY_KEY',
  IdempotencyPayloadConflict = 'WH_REL_IDEMPOTENCY_PAYLOAD_CONFLICT',
  IdempotencyInProgress = 'WH_REL_IDEMPOTENCY_IN_PROGRESS',
  IdempotencyAmbiguousOutcome = 'WH_REL_IDEMPOTENCY_AMBIGUOUS_OUTCOME',
  SensitiveDataLeakBlocked = 'WH_REL_SENSITIVE_DATA_LEAK_BLOCKED',
  InvalidAuditEvent = 'WH_REL_INVALID_AUDIT_EVENT',
  InvalidOutboxTransition = 'WH_REL_INVALID_OUTBOX_TRANSITION',
  VersionConflict = 'WH_REL_VERSION_CONFLICT',
  InvalidLockScope = 'WH_REL_INVALID_LOCK_SCOPE',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  PersistenceUnavailable = 'WH_REL_PERSISTENCE_UNAVAILABLE',
  CommitAmbiguous = 'WH_REL_COMMIT_AMBIGUOUS',
  TransactionFailed = 'WH_REL_TRANSACTION_FAILED',
}

// ---------------------------------------------------------------------------
// Security, Tenant Isolation & Separation of Duties (SoD) Contracts
// ---------------------------------------------------------------------------

export enum WarehouseSodOperation {
  CycleCountAdjustment = 'cycle_count_adjustment',
  QuarantineRelease = 'quarantine_release',
  QuarantineWriteOff = 'quarantine_write_off',
  FefoOverride = 'fefo_override',
  TransferDiscrepancyClose = 'transfer_discrepancy_close',
}

export const SOD_REQUIRED_OPERATIONS: ReadonlySet<WarehouseSodOperation> = new Set(
  Object.values(WarehouseSodOperation),
);

export interface WarehouseCommandAuthRequest {
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly warehouseId: WarehouseId;
  /** Optional second warehouse for inter-warehouse transfers (both must be authorized). */
  readonly secondaryWarehouseId?: WarehouseId | null;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly requiredPermission: PermissionCode;
  readonly isStateMutating: boolean;
  readonly sodOperation?: WarehouseSodOperation | null;
  /** Actor who created/counted/picked/proposed the underlying record (for SoD). */
  readonly initiatorActorId?: ActorId | null;
  /** Verified server-side approval reference (required for SoD-governed mutations). */
  readonly approvalRefId?: string | null;
  /** Untrusted client payload inspected for forged identity/authority overrides. */
  readonly clientPayload?: unknown;
}

export interface WarehouseCommandAuthResult {
  readonly allowed: boolean;
  readonly code: WarehouseReliabilityErrorCode | null;
  readonly reason: string;
  readonly tenantId: TenantId | null;
  readonly authorizedWarehouseIds: readonly WarehouseId[];
  readonly sodChecked: boolean;
  readonly productionAuthVerified: false;
  readonly rbacMatrixRatified: false;
}

// ---------------------------------------------------------------------------
// Durable Idempotency Contracts
// ---------------------------------------------------------------------------

export type IdempotencyRecordStatus =
  | 'in_progress'
  | 'completed'
  | 'failed_retryable'
  | 'failed_terminal'
  | 'commit_ambiguous';

export interface DurableIdempotencyIdentity {
  readonly tenantId: TenantId;
  readonly operationType: string;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
}

export interface DurableIdempotencyRecord extends DurableIdempotencyIdentity {
  readonly status: IdempotencyRecordStatus;
  readonly operationId: string;
  readonly responseSummaryJson: string | null;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly expiresAtUtc: string;
}

export type IdempotencyDecisionKind =
  | 'new_execution'
  | 'replay_completed'
  | 'conflict_payload_mismatch'
  | 'in_progress_concurrent'
  | 'ambiguous_outcome_reconciliation_required'
  | 'cross_tenant_denied'
  | 'invalid_input'
  | 'persistence_unavailable';

export interface IdempotencyDecision {
  readonly kind: IdempotencyDecisionKind;
  readonly allowExecution: boolean;
  readonly autoRetryAllowed: false;
  readonly reconciliationRequired: boolean;
  readonly code: WarehouseReliabilityErrorCode | null;
  readonly reason: string;
  readonly existingRecord: DurableIdempotencyRecord | null;
}

/**
 * Required database constraints for any future PostgreSQL implementation:
 * - UNIQUE (tenant_id, operation_type, idempotency_key)
 * - CHECK (request_hash_sha256 ~ '^[a-f0-9]{64}$')
 * - Must be inserted/updated INSIDE the exact same ACID transaction as the
 *   domain write, P3.3/P3.5 mutations, audit event, and outbox record.
 */
export interface IdempotencyPersistencePort {
  readonly adapterKind: string;
  readonly durable: boolean;
  readonly crossProcessSafe: boolean;
  readonly realPostgresVerified: false;
  lookup(
    tenantId: TenantId,
    operationType: string,
    idempotencyKey: string,
  ): Promise<
    | { readonly status: 'found'; readonly record: DurableIdempotencyRecord }
    | { readonly status: 'not_found' }
    | { readonly status: 'unavailable'; readonly reason: string }
  >;
}

// ---------------------------------------------------------------------------
// Immutable Audit Event & Transactional Outbox Contracts
// ---------------------------------------------------------------------------

export type WarehouseAuditOutcome =
  | 'allowed'
  | 'denied'
  | 'blocked_mutation'
  | 'committed'
  | 'rolled_back'
  | 'commit_ambiguous';

export interface WarehouseAuditEvent {
  readonly contractVersion: typeof WAREHOUSE_RELIABILITY_CONTRACT_VERSION;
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
  /** Strictly false unless confirmed written to a verified durable append-only sink. */
  readonly durablyRecorded: boolean;
  readonly isTamperEvidentDbBacked: false;
  readonly secretRedactionApplied: true;
}

export interface AuditSinkPort {
  readonly adapterKind: string;
  readonly durable: boolean;
  readonly realPostgresVerified: false;
  append(
    event: WarehouseAuditEvent,
  ): Promise<
    | { readonly ok: true; readonly durablyRecorded: boolean }
    | { readonly ok: false; readonly durablyRecorded: false; readonly reason: string }
  >;
}

export type OutboxDeliveryStatus =
  | 'pending'
  | 'leased'
  | 'published'
  | 'retry_scheduled'
  | 'dead_letter';

export const ALLOWED_OUTBOX_TRANSITIONS: Readonly<
  Record<OutboxDeliveryStatus, readonly OutboxDeliveryStatus[]>
> = Object.freeze({
  pending: Object.freeze(['leased'] as const),
  leased: Object.freeze(['published', 'retry_scheduled', 'dead_letter'] as const),
  retry_scheduled: Object.freeze(['leased', 'dead_letter'] as const),
  published: Object.freeze([] as const),
  dead_letter: Object.freeze([] as const),
});

export interface TransactionalOutboxRecord {
  readonly outboxId: string;
  readonly tenantId: TenantId;
  readonly eventType: string;
  readonly schemaVersion: number;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  readonly payloadDigestSha256: string;
  readonly status: OutboxDeliveryStatus;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly nextAttemptAtUtc: string | null;
  readonly createdAtUtc: string;
  /** Outbox row MUST commit inside the exact same DB transaction as the domain write. */
  readonly requiresSameTxAsDomainWrite: true;
  readonly durablyRecorded: false;
}

export interface TransactionalOutboxPort {
  readonly adapterKind: string;
  readonly durable: boolean;
  readonly realPostgresVerified: false;
  enqueueInSameTransaction(
    record: TransactionalOutboxRecord,
  ): Promise<
    | { readonly ok: true; readonly durablyRecorded: boolean }
    | { readonly ok: false; readonly durablyRecorded: false; readonly reason: string }
  >;
}

// ---------------------------------------------------------------------------
// Concurrency, Optimistic Versioning & Failure Recovery Contracts
// ---------------------------------------------------------------------------

/**
 * Operational warehouse lock scopes anchored strictly relative to P6.07
 * `CanonicalLockScope` (`0: idempotency`, `1: approval`,
 * `2: customer_credit_account`, `3: invoice_sequence_series`,
 * `4: sales_order`, `5: reservation`, `6: stock_reversal | product | batch`).
 *
 * Warehouse operational document locks ALWAYS sort between tier 5
 * (`reservation`) and tier 6 (`stock_reversal | product | batch`) so lock
 * order is globally deadlock-free and never inverts P6.07 or P3.3 tiers.
 */
export type WarehouseOperationalLockScope =
  | 'warehouse_document'
  | 'warehouse_location'
  | 'warehouse_task'
  | 'cycle_count'
  | 'handling_unit';

export type TransactionRecoveryDirective =
  | 'retry_safe_with_fresh_read'
  | 'reconcile_before_resend'
  | 'fail_closed_no_retry';

export interface TransactionRecoveryPlan {
  readonly directive: TransactionRecoveryDirective;
  readonly autoRetryAllowed: boolean;
  readonly reconciliationRequired: boolean;
  readonly code: WarehouseReliabilityErrorCode;
  readonly reason: string;
}

export interface OptimisticVersionCheckResult {
  readonly valid: boolean;
  readonly code: WarehouseReliabilityErrorCode | null;
  readonly expectedVersion: number | null;
  readonly currentVersion: number | null;
  readonly reason: string;
}

export interface WarehouseReliabilityReadinessSnapshot {
  readonly contractVersion: typeof WAREHOUSE_RELIABILITY_CONTRACT_VERSION;
  readonly authorities: typeof WAREHOUSE_AUTHORITY_MAP;
  readonly unitOfWorkDriverKind: string;
  readonly unitOfWorkAtomicityClaim: string;
  readonly idempotencyDurable: boolean;
  readonly idempotencyCrossProcessSafe: boolean;
  readonly auditDurable: boolean;
  readonly outboxDurable: boolean;
  readonly realPostgresVerified: false;
  readonly productionAuthVerified: false;
  readonly rbacMatrixRatified: false;
  readonly warehousePostingEnabled: false;
  readonly readyForProductionWrites: false;
  readonly openBlockers: readonly WarehouseReliabilityBlocker[];
}
