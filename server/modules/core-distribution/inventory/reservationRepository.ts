/**
 * Database-independent ReservationRepository port interface (P3.5.4).
 *
 * SCOPE BOUNDARIES:
 * - Stores validated P3.5.2 reservation commitment records within explicit
 *   tenant scope ONLY.
 * - A stored commitment record is a reservation-domain record — NEVER an
 *   inventory ledger posting, stock movement, or executed stock deduction.
 * - P3.3's immutable stock ledger remains the SOLE authoritative source of
 *   physical stock history and balances.
 * - Exposes create (idempotent), get-by-ID, list-by-product, and (P3.5.5)
 *   optimistic-versioned lifecycle transition persistence, transition
 *   idempotency lookup, and append-only transition history read methods.
 * - NO delete methods, NO stock ledger postings, and NO inventory mutation.
 * - Does NOT claim production DB durability, ACID transactions, distributed
 *   locks, or multi-instance concurrency guarantees.
 *
 * FUTURE POSTGRESQL/DRIZZLE ADAPTER REQUIREMENTS:
 * - PRIMARY KEY (tenant_id, id) on inventory_reservations.
 * - UNIQUE (tenant_id, operation, idempotency_key) on reservation_idempotency_keys.
 * - UNIQUE (tenant_id, id) on reservation_allocations.
 * - UNIQUE (tenant_id, reservation_id, batch_id) on reservation_allocations.
 * - COMPOSITE FK (tenant_id, product_id, batch_id) REFERENCES
 *   product_batches(tenant_id, product_id, id).
 * - CHECK (requested_qty > 0 AND reserved_qty >= 0 AND consumed_qty >= 0 AND released_qty >= 0).
 * - Execute commitment insert, allocation inserts, and idempotency-key insert
 *   inside ONE ACID transaction with Row-Level Security (RLS) tenant claims.
 */

import type { ProductId } from '../../../../src/shared/catalogue.ts';
import type {
  ReservationEventRecord,
  ReservationId,
  ReservationIdempotencyMeta,
  ReservationOperationIntent,
  ReservationRecord,
} from '../../../../src/shared/inventoryReservation.ts';
import type { TenantId } from '../../../../src/shared/security.ts';

/**
 * Optional traceable reference to the originating P3.5.3 allocation plan.
 * Explicitly records `planAuthorizesExecution: false` so a plan snapshot is
 * NEVER treated as proof of an executed stock commitment or ledger posting.
 */
export interface ReservationPlanReference {
  /** Optional lowercase 64-character SHA-256 hex digest of the originating plan. */
  readonly planDigest: string | null;
  /** Explicit ISO-8601 date-only business date (`YYYY-MM-DD`) used during planning. */
  readonly businessDate: string;
  /** Effective P7 cutoff date (`YYYY-MM-DD`) used during planning. */
  readonly effectiveExpiryCutoffDate: string;
  /** Always false: a plan reference never authorizes execution or ledger posting. */
  readonly planAuthorizesExecution: false;
}

/**
 * Stored reservation commitment envelope wrapping the canonical P3.5.2
 * `ReservationRecord` verbatim (zero parallel domain models).
 */
export interface ReservationCommitmentRecord {
  readonly reservation: ReservationRecord;
  readonly idempotency: ReservationIdempotencyMeta;
  readonly planReference: ReservationPlanReference | null;
  /** Explicit invariant: commitment records are NOT inventory ledger postings. */
  readonly isInventoryLedgerPosting: false;
}

export interface CreateReservationCommitmentInput {
  readonly tenantId: TenantId;
  readonly reservation: ReservationRecord;
  readonly idempotency: ReservationIdempotencyMeta;
  readonly planReference?: ReservationPlanReference | null;
}

export type ReservationRepositoryConflictCode =
  | 'DUPLICATE_RESERVATION_ID'
  | 'IDEMPOTENCY_CONFLICT'
  | 'CONFLICTING_ALLOCATION'
  | 'VERSION_CONFLICT'
  | 'DUPLICATE_EVENT_ID';

export interface StoredReservationTransitionRecord {
  readonly record: ReservationCommitmentRecord;
  readonly event: ReservationEventRecord;
  readonly idempotency: ReservationIdempotencyMeta;
  readonly canonicalRequestDigest: string;
}

export interface ApplyReservationLifecycleTransitionInput {
  readonly tenantId: TenantId;
  readonly reservationId: ReservationId;
  readonly expectedVersion: number;
  readonly nextReservation: ReservationRecord;
  readonly event: ReservationEventRecord;
  readonly idempotency: ReservationIdempotencyMeta;
  readonly canonicalRequestDigest: string;
}

export type ApplyReservationLifecycleTransitionResult =
  | {
      readonly ok: true;
      readonly status: 'transitioned';
      readonly replayed: false;
      readonly record: ReservationCommitmentRecord;
      readonly event: ReservationEventRecord;
    }
  | {
      readonly ok: true;
      readonly status: 'replayed';
      readonly replayed: true;
      readonly record: ReservationCommitmentRecord;
      readonly event: ReservationEventRecord;
    }
  | {
      readonly ok: false;
      readonly status: 'not_found';
      readonly code: 'RESERVATION_NOT_FOUND';
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 'validation_error';
      readonly code: string;
      readonly message: string;
      readonly details?: Readonly<Record<string, string | number | boolean | null>>;
    }
  | {
      readonly ok: false;
      readonly status: 'conflict';
      readonly code: ReservationRepositoryConflictCode;
      readonly message: string;
      readonly details?: Readonly<Record<string, string | number | boolean | null>>;
    };

export type CreateReservationCommitmentResult =
  | {
      readonly ok: true;
      readonly status: 'created';
      readonly replayed: false;
      readonly record: ReservationCommitmentRecord;
    }
  | {
      readonly ok: true;
      readonly status: 'replayed';
      readonly replayed: true;
      readonly record: ReservationCommitmentRecord;
    }
  | {
      readonly ok: false;
      readonly status: 'validation_error';
      readonly code: string;
      readonly message: string;
      readonly details?: Readonly<Record<string, string | number | boolean | null>>;
    }
  | {
      readonly ok: false;
      readonly status: 'conflict';
      readonly code: ReservationRepositoryConflictCode;
      readonly message: string;
      readonly details?: Readonly<Record<string, string | number | boolean | null>>;
    };

export type ReservationRepositoryReadResult<TData> =
  | {
      readonly ok: true;
      readonly status: 'found';
      readonly data: TData;
    }
  | {
      readonly ok: false;
      readonly status: 'not_found';
      readonly code: 'RESERVATION_NOT_FOUND';
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 'validation_error';
      readonly code: string;
      readonly message: string;
      readonly details?: Readonly<Record<string, string | number | boolean | null>>;
    };

export interface ReservationRepository {
  /**
   * Validate and store an immutable initial reservation commitment record
   * idempotently within explicit `tenantId` scope.
   *
   * - Same tenant + same idempotency key + identical canonical payload returns
   *   `{ ok: true, status: 'replayed', replayed: true, record }` with the
   *   original stored commitment record.
   * - Same tenant + same idempotency key + different requestHash or payload
   *   returns `{ ok: false, status: 'conflict', code: 'IDEMPOTENCY_CONFLICT' }`.
   * - Different idempotency key + existing reservation ID in the same tenant
   *   returns `{ ok: false, status: 'conflict', code: 'DUPLICATE_RESERVATION_ID' }`.
   * - Never overwrites existing records or mutates inventory stock.
   */
  createCommitment(
    input: CreateReservationCommitmentInput,
  ): Promise<CreateReservationCommitmentResult>;

  /**
   * Retrieve a reservation commitment record strictly within `tenantId` scope.
   * Cross-tenant lookups return `not_found` without revealing existence.
   */
  getCommitmentById(
    tenantId: TenantId,
    reservationId: ReservationId,
  ): Promise<ReservationRepositoryReadResult<ReservationCommitmentRecord>>;

  /**
   * List reservation commitment records strictly within `(tenantId, productId)`
   * scope in deterministic order (`createdAt ASC`, `reservation.identity.id ASC`).
   */
  listCommitmentsByProduct(
    tenantId: TenantId,
    productId: ProductId,
  ): Promise<ReservationRepositoryReadResult<readonly ReservationCommitmentRecord[]>>;

  /**
   * Look up a previously recorded lifecycle transition by tenant-scoped
   * `(operation, idempotencyKey)` tuple for deterministic idempotency replay
   * or conflict detection even after terminal transitions.
   */
  getTransitionByIdempotencyKey(
    tenantId: TenantId,
    operation: ReservationOperationIntent,
    idempotencyKey: string,
  ): Promise<ReservationRepositoryReadResult<StoredReservationTransitionRecord>>;

  /**
   * Atomically (within adapter boundaries) apply an optimistic-versioned
   * reservation-domain lifecycle transition, record its idempotency entry,
   * and append its `ReservationEventRecord` to immutable transition history.
   *
   * NOTE: Future PostgreSQL adapters MUST execute this inside one ACID
   * transaction with `SELECT ... FOR UPDATE`, UNIQUE constraints, and RLS.
   */
  applyLifecycleTransition(
    input: ApplyReservationLifecycleTransitionInput,
  ): Promise<ApplyReservationLifecycleTransitionResult>;

  /**
   * Read the append-only transition history for a reservation strictly within
   * `tenantId` scope. Cross-tenant reads return `not_found`.
   */
  getTransitionHistory(
    tenantId: TenantId,
    reservationId: ReservationId,
  ): Promise<ReservationRepositoryReadResult<readonly ReservationEventRecord[]>>;
}
