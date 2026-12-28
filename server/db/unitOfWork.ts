/**
 * Driver-agnostic Transactional Unit of Work & canonical lock-ordering foundation (P6.07).
 *
 * IMPORTANT HONESTY & SCOPE BOUNDARY:
 * - Zero live PostgreSQL driver is installed or connected in this workspace (`RC-DB-01`).
 * - This module provides the minimal, deterministic transaction-lifecycle contract,
 *   canonical 7-tier lock ordering (subsuming P3.3 `LedgerLockKey` without modifying P3.3),
 *   re-entrancy/nested-transaction blocking, post-lifecycle autocommit prevention,
 *   tenant-context & NO_AI fail-closed guards, and safe rollback/discard error handling.
 * - Real ACID atomicity, RLS enforcement, `SELECT ... FOR UPDATE`, and crash recovery
 *   are NOT claimed until a real PostgreSQL adapter and integration test suite run
 *   against a live PostgreSQL server.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { ActorKind, type ActorId, type TenantContext, type TenantId } from '../../src/shared/security.ts';
import type { LedgerLockKey } from '../modules/core-distribution/inventory/repository.ts';

/**
 * Canonical 7-tier deadlock-free lock scope registry covering both P6 and P3.3.
 *
 * Sub-rank inside tier 6 preserves P3.3 `LedgerLockKey` ordering exactly:
 *   `idempotency (0)` < `reversal (1)` < `product (2)` < `batch (3)`.
 */
export type CanonicalLockScope =
  | 'idempotency'
  | 'approval'
  | 'customer_credit_account'
  | 'invoice_sequence_series'
  | 'sales_order'
  | 'reservation'
  | 'stock_reversal'
  | 'product'
  | 'batch';

export type CanonicalLockTier = 0 | 1 | 2 | 3 | 4 | 5 | 6;

const LOCK_SCOPE_ORDER: Readonly<Record<CanonicalLockScope, { readonly tier: CanonicalLockTier; readonly subRank: number }>> =
  Object.freeze({
    idempotency: Object.freeze({ tier: 0, subRank: 0 }),
    approval: Object.freeze({ tier: 1, subRank: 0 }),
    customer_credit_account: Object.freeze({ tier: 2, subRank: 0 }),
    invoice_sequence_series: Object.freeze({ tier: 3, subRank: 0 }),
    sales_order: Object.freeze({ tier: 4, subRank: 0 }),
    reservation: Object.freeze({ tier: 5, subRank: 0 }),
    stock_reversal: Object.freeze({ tier: 6, subRank: 0 }),
    product: Object.freeze({ tier: 6, subRank: 1 }),
    batch: Object.freeze({ tier: 6, subRank: 2 }),
  });

export interface CanonicalLockKey {
  readonly tier: CanonicalLockTier;
  readonly scope: CanonicalLockScope;
  readonly tenantId: TenantId;
  readonly resourceId: string;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

function assertValidIdentifier(value: string, label: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new UnitOfWorkError('INVALID_SCOPE_INPUT', `${label} must be a non-empty string.`);
  }
  if (value !== value.trim() || CONTROL_CHAR_PATTERN.test(value)) {
    throw new UnitOfWorkError(
      'INVALID_SCOPE_INPUT',
      `${label} must not contain leading/trailing whitespace or control characters.`,
    );
  }
}

/** Construct a validated canonical lock key with its authoritative tier derived automatically. */
export function createCanonicalLockKey(
  scope: CanonicalLockScope,
  tenantId: TenantId,
  resourceId: string,
): CanonicalLockKey {
  assertValidIdentifier(tenantId, 'tenantId');
  assertValidIdentifier(resourceId, 'resourceId');
  const order = LOCK_SCOPE_ORDER[scope];
  return Object.freeze({
    tier: order.tier,
    scope,
    tenantId,
    resourceId,
  });
}

/**
 * Pure non-invasive adapter projecting a P3.3 `LedgerLockKey` into the unified
 * P6+P3.3 canonical lock order without modifying P3.3 `repository.ts`.
 */
export function mapLedgerLockKeyToCanonical(key: LedgerLockKey): CanonicalLockKey {
  const scope: CanonicalLockScope =
    key.scope === 'idempotency'
      ? 'idempotency'
      : key.scope === 'reversal'
        ? 'stock_reversal'
        : key.scope === 'product'
          ? 'product'
          : 'batch';
  return createCanonicalLockKey(scope, key.tenantId, key.resourceId);
}

/** Deterministic canonical serialization used for total lock acquisition ordering. */
export function buildCanonicalLockKeyString(key: CanonicalLockKey): string {
  const order = LOCK_SCOPE_ORDER[key.scope];
  return `${order.tier}.${order.subRank}:${JSON.stringify([key.scope, key.tenantId, key.resourceId])}`;
}

/** Sort and deduplicate canonical lock keys into a single deadlock-free acquisition order. */
export function sortAndDedupeCanonicalLocks(
  keys: readonly CanonicalLockKey[],
): readonly CanonicalLockKey[] {
  const byCanonical = new Map<string, CanonicalLockKey>();
  for (const key of keys) {
    assertValidIdentifier(key.tenantId, 'lockKey.tenantId');
    assertValidIdentifier(key.resourceId, 'lockKey.resourceId');
    const expectedTier = LOCK_SCOPE_ORDER[key.scope].tier;
    if (key.tier !== expectedTier) {
      throw new UnitOfWorkError(
        'INVALID_LOCK_KEY_TIER',
        `Lock scope "${key.scope}" requires tier ${expectedTier} (received ${key.tier}).`,
      );
    }
    const canonical = buildCanonicalLockKeyString(key);
    if (!byCanonical.has(canonical)) {
      byCanonical.set(canonical, Object.freeze({ ...key }));
    }
  }
  return Object.freeze(
    [...byCanonical.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, key]) => key),
  );
}

export type UnitOfWorkIsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ';

export type UnitOfWorkLifecycleState =
  | 'idle'
  | 'active'
  | 'committed'
  | 'rolled_back'
  | 'failed_rollback'
  | 'released';

export type UnitOfWorkDriverKind =
  | 'unconfigured_postgres'
  | 'controlled_test_double'
  | 'postgres_adapter';

export type UnitOfWorkAtomicityClaim =
  | 'none_no_database'
  | 'controlled_test_double_only'
  | 'driver_backed_unverified_pg';

export type UnitOfWorkErrorCode =
  | 'NO_AUTHORITATIVE_DATABASE'
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'AI_ACTOR_MUTATION_FORBIDDEN'
  | 'INVALID_SCOPE_INPUT'
  | 'INVALID_LOCK_KEY_TIER'
  | 'NESTED_TRANSACTION_FORBIDDEN'
  | 'TRANSACTION_NOT_ACTIVE'
  | 'CROSS_TENANT_HANDLE_ACCESS'
  | 'CONNECTION_ACQUIRE_FAILED'
  | 'BEGIN_FAILED'
  | 'TENANT_SCOPE_FAILED'
  | 'LOCK_ACQUISITION_FAILED'
  | 'COMMIT_FAILED'
  | 'ROLLBACK_FAILED'
  | 'TRANSACTION_WORK_FAILED'
  | 'RETRY_EXHAUSTED';

export interface UnitOfWorkErrorMetadata {
  readonly retryable?: boolean;
  readonly sqlState?: string;
  readonly rollbackErrorMessage?: string;
  readonly connectionDiscarded?: boolean;
  readonly cause?: unknown;
}

export class UnitOfWorkError extends Error {
  readonly code: UnitOfWorkErrorCode;
  readonly retryable: boolean;
  readonly sqlState: string | undefined;
  readonly rollbackErrorMessage: string | undefined;
  readonly connectionDiscarded: boolean;

  constructor(
    code: UnitOfWorkErrorCode,
    message: string,
    metadata: UnitOfWorkErrorMetadata = {},
  ) {
    super(message, metadata.cause !== undefined ? { cause: metadata.cause } : undefined);
    this.name = 'UnitOfWorkError';
    this.code = code;
    this.retryable = metadata.retryable === true;
    this.sqlState = metadata.sqlState;
    this.rollbackErrorMessage = metadata.rollbackErrorMessage;
    this.connectionDiscarded = metadata.connectionDiscarded === true;
  }
}

export interface UnitOfWorkQueryResult<TRow = unknown> {
  readonly rows: readonly TRow[];
  readonly rowCount: number;
}

/**
 * Low-level connection contract implemented by a future PostgreSQL pool client
 * adapter (`pg.PoolClient` / `drizzle`) or by a controlled unit-test double.
 *
 * All SQL execution must use parameterized `values` — never string concatenation
 * of untrusted inputs.
 */
export interface UnitOfWorkConnection {
  readonly connectionId: string;
  begin(isolationLevel: UnitOfWorkIsolationLevel): Promise<void>;
  setLocalTenantId(tenantId: TenantId): Promise<void>;
  acquireLocks(orderedLocks: readonly CanonicalLockKey[]): Promise<void>;
  query<TRow = unknown>(
    parameterizedSql: string,
    values?: readonly unknown[],
  ): Promise<UnitOfWorkQueryResult<TRow>>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(destroyConnection: boolean): Promise<void>;
}

export interface UnitOfWorkDriverAdapter {
  readonly driverKind: UnitOfWorkDriverKind;
  readonly realPostgresVerified: false;
  acquireConnection(correlationId: string): Promise<UnitOfWorkConnection>;
  isRetryableError?(error: unknown): boolean;
}

/**
 * Connection-scoped transaction handle passed into repository/port methods.
 * All methods verify the transaction is still `active` to prevent leaked handles
 * from executing autocommitted queries after commit or rollback.
 */
export interface TxHandle {
  readonly txId: string;
  readonly tenantId: TenantId;
  readonly correlationId: string;
  readonly isolationLevel: UnitOfWorkIsolationLevel;
  readonly driverKind: UnitOfWorkDriverKind;
  readonly realPostgresVerified: false;
  readonly acquiredLocks: readonly CanonicalLockKey[];
  getState(): UnitOfWorkLifecycleState;
  assertActive(expectedTenantId?: TenantId): void;
  query<TRow = unknown>(
    parameterizedSql: string,
    values?: readonly unknown[],
  ): Promise<UnitOfWorkQueryResult<TRow>>;
}

export interface UowTransactionRequest {
  readonly tenantContext: TenantContext;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly correlationId: string;
  readonly lockKeys: readonly CanonicalLockKey[];
  readonly isolationLevel?: UnitOfWorkIsolationLevel;
  readonly maxRetries?: number;
}

export interface UowSuccessResult<T> {
  readonly ok: true;
  readonly value: T;
  readonly txId: string;
  readonly attempts: number;
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly realPostgresVerified: false;
  readonly orderedLocks: readonly CanonicalLockKey[];
}

export interface UowFailureResult {
  readonly ok: false;
  readonly code: UnitOfWorkErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly rolledBack: boolean;
  readonly connectionDiscarded: boolean;
  readonly attempts: number;
  readonly driverKind: UnitOfWorkDriverKind;
  readonly atomicityClaim: UnitOfWorkAtomicityClaim;
  readonly realPostgresVerified: false;
  readonly cause: unknown;
}

export type UnitOfWorkResult<T> = UowSuccessResult<T> | UowFailureResult;

function resolveAtomicityClaim(driverKind: UnitOfWorkDriverKind): UnitOfWorkAtomicityClaim {
  if (driverKind === 'unconfigured_postgres') {
    return 'none_no_database';
  }
  if (driverKind === 'controlled_test_double') {
    return 'controlled_test_double_only';
  }
  return 'driver_backed_unverified_pg';
}

function defaultIsRetryableDriverError(error: unknown): boolean {
  if (error instanceof UnitOfWorkError) {
    return error.retryable;
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code;
    // PostgreSQL serialization_failure (40001) and deadlock_detected (40P01)
    return code === '40001' || code === '40P01';
  }
  return false;
}

function extractSqlState(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0 && code.length <= 16) {
      return code;
    }
  }
  return undefined;
}

function assertAuthorizedRequest(request: UowTransactionRequest): void {
  if (
    !request.tenantContext ||
    request.tenantContext.source !== 'auth_token' ||
    request.tenantContext.isolationMode !== 'strict_row_scoped'
  ) {
    throw new UnitOfWorkError(
      'UNVERIFIED_TENANT_CONTEXT',
      'UnitOfWork requires a server-verified auth_token TenantContext with strict_row_scoped isolation.',
    );
  }
  assertValidIdentifier(request.tenantContext.tenantId, 'tenantContext.tenantId');
  assertValidIdentifier(request.actorId, 'actorId');
  assertValidIdentifier(request.correlationId, 'correlationId');

  if (request.actorKind === ActorKind.AiAgent) {
    throw new UnitOfWorkError(
      'AI_ACTOR_MUTATION_FORBIDDEN',
      'AI actors are prohibited from opening mutating transactional units of work (NO_AI).',
    );
  }

  for (const lock of request.lockKeys) {
    if (lock.tenantId !== request.tenantContext.tenantId) {
      throw new UnitOfWorkError(
        'CROSS_TENANT_HANDLE_ACCESS',
        'Lock key tenantId does not match verified TenantContext.tenantId.',
      );
    }
  }

  if (request.maxRetries !== undefined) {
    if (!Number.isInteger(request.maxRetries) || request.maxRetries < 0 || request.maxRetries > 5) {
      throw new UnitOfWorkError(
        'INVALID_SCOPE_INPUT',
        'maxRetries must be an integer between 0 and 5.',
      );
    }
  }
}

interface ActiveContextMarker {
  readonly txId: string;
  readonly tenantId: TenantId;
}

const MAX_SAFE_TX_COUNTER = Number.MAX_SAFE_INTEGER;

/**
 * Shared driver-agnostic UnitOfWork coordinator.
 *
 * Enforces:
 * 1. Verified `auth_token` TenantContext and `NO_AI` before touching any connection.
 * 2. Single canonical 7-tier lock acquisition order across P6 & P3.3 scopes.
 * 3. No nested independent transactions via `AsyncLocalStorage` re-entrancy guard.
 * 4. Strict connection-scoped transaction handle invalidated immediately on commit/rollback/release.
 * 5. Deterministic `ROLLBACK` + connection release (or discard/destroy if rollback fails).
 * 6. Honest atomicity reporting (`realPostgresVerified: false` until PG integration tests exist).
 */
export class TransactionalUnitOfWork {
  private readonly driver: UnitOfWorkDriverAdapter;
  private readonly activeTxStorage = new AsyncLocalStorage<ActiveContextMarker>();
  private txSequence = 0;

  constructor(driver: UnitOfWorkDriverAdapter) {
    this.driver = driver;
  }

  getDriverKind(): UnitOfWorkDriverKind {
    return this.driver.driverKind;
  }

  getAtomicityClaim(): UnitOfWorkAtomicityClaim {
    return resolveAtomicityClaim(this.driver.driverKind);
  }

  private nextTxId(): string {
    this.txSequence = this.txSequence >= MAX_SAFE_TX_COUNTER ? 1 : this.txSequence + 1;
    return `uow-tx-${this.txSequence}`;
  }

  /**
   * Execute `work` inside a single connection-scoped transaction with canonical
   * lock ordering and fail-closed rollback semantics.
   */
  async runInTransaction<T>(
    request: UowTransactionRequest,
    work: (tx: TxHandle) => Promise<T>,
  ): Promise<UnitOfWorkResult<T>> {
    const driverKind = this.driver.driverKind;
    const atomicityClaim = resolveAtomicityClaim(driverKind);

    // 1. Fail closed immediately on nested independent transactions.
    if (this.activeTxStorage.getStore() !== undefined) {
      return {
        ok: false,
        code: 'NESTED_TRANSACTION_FORBIDDEN',
        message:
          'Nested independent runInTransaction calls are forbidden. Pass the active TxHandle to participating ports instead.',
        retryable: false,
        rolledBack: false,
        connectionDiscarded: false,
        attempts: 0,
        driverKind,
        atomicityClaim,
        realPostgresVerified: false,
        cause: new UnitOfWorkError(
          'NESTED_TRANSACTION_FORBIDDEN',
          'Nested independent transaction attempted inside an active UnitOfWork.',
        ),
      };
    }

    // 2. Validate tenant context, NO_AI, and lock keys before acquiring any connection.
    let orderedLocks: readonly CanonicalLockKey[];
    try {
      assertAuthorizedRequest(request);
      orderedLocks = sortAndDedupeCanonicalLocks(request.lockKeys);
    } catch (error) {
      const uowError =
        error instanceof UnitOfWorkError
          ? error
          : new UnitOfWorkError('INVALID_SCOPE_INPUT', 'Invalid UnitOfWork request.', {
              cause: error,
            });
      return {
        ok: false,
        code: uowError.code,
        message: uowError.message,
        retryable: false,
        rolledBack: false,
        connectionDiscarded: false,
        attempts: 0,
        driverKind,
        atomicityClaim,
        realPostgresVerified: false,
        cause: uowError,
      };
    }

    const isolationLevel: UnitOfWorkIsolationLevel = request.isolationLevel ?? 'READ COMMITTED';
    const maxRetries = request.maxRetries ?? 0;
    const isRetryable = this.driver.isRetryableError ?? defaultIsRetryableDriverError;

    let attempts = 0;
    while (true) {
      attempts += 1;
      const attemptResult = await this.executeSingleAttempt(
        request,
        orderedLocks,
        isolationLevel,
        attempts,
        work,
      );

      if (attemptResult.ok) {
        return attemptResult;
      }

      const canRetry =
        attemptResult.rolledBack &&
        !attemptResult.connectionDiscarded &&
        (attemptResult.retryable || isRetryable(attemptResult.cause));

      if (canRetry && attempts <= maxRetries) {
        continue;
      }

      if (canRetry && maxRetries > 0 && attempts > maxRetries) {
        return {
          ...attemptResult,
          code: 'RETRY_EXHAUSTED',
          message: `Transaction failed after ${attempts} attempts: ${attemptResult.message}`,
          retryable: false,
        };
      }

      return attemptResult;
    }
  }

  private async executeSingleAttempt<T>(
    request: UowTransactionRequest,
    orderedLocks: readonly CanonicalLockKey[],
    isolationLevel: UnitOfWorkIsolationLevel,
    attemptNumber: number,
    work: (tx: TxHandle) => Promise<T>,
  ): Promise<UnitOfWorkResult<T>> {
    const driverKind = this.driver.driverKind;
    const atomicityClaim = resolveAtomicityClaim(driverKind);
    const txId = this.nextTxId();
    const tenantId = request.tenantContext.tenantId;

    let connection: UnitOfWorkConnection | null = null;
    let state: UnitOfWorkLifecycleState = 'idle';
    let transactionStarted = false;
    let rolledBack = false;
    let connectionDiscarded = false;
    let failureCode: UnitOfWorkErrorCode | null = null;
    let failureCause: unknown = null;
    let failureMessage = '';
    let failureRetryable = false;

    const assertActive = (expectedTenantId?: TenantId): void => {
      if (state !== 'active') {
        throw new UnitOfWorkError(
          'TRANSACTION_NOT_ACTIVE',
          `Transaction handle "${txId}" is not active (current state: "${state}").`,
        );
      }
      if (expectedTenantId !== undefined && expectedTenantId !== tenantId) {
        throw new UnitOfWorkError(
          'CROSS_TENANT_HANDLE_ACCESS',
          `Transaction handle "${txId}" is scoped to a different tenant.`,
        );
      }
    };

    try {
      // Acquire connection
      try {
        connection = await this.driver.acquireConnection(request.correlationId);
      } catch (error) {
        const code =
          error instanceof UnitOfWorkError ? error.code : 'CONNECTION_ACQUIRE_FAILED';
        throw new UnitOfWorkError(
          code,
          error instanceof Error ? error.message : 'Failed to acquire database connection.',
          {
            retryable: false,
            sqlState: extractSqlState(error),
            cause: error,
          },
        );
      }

      // BEGIN
      try {
        await connection.begin(isolationLevel);
        transactionStarted = true;
        state = 'active';
      } catch (error) {
        connectionDiscarded = true;
        throw new UnitOfWorkError('BEGIN_FAILED', 'Failed to begin database transaction.', {
          retryable: false,
          sqlState: extractSqlState(error),
          connectionDiscarded: true,
          cause: error,
        });
      }

      // Enforce row-scoped tenant context immediately after BEGIN
      try {
        await connection.setLocalTenantId(tenantId);
      } catch (error) {
        throw new UnitOfWorkError(
          'TENANT_SCOPE_FAILED',
          'Failed to bind tenant isolation scope on transaction connection.',
          {
            retryable: false,
            sqlState: extractSqlState(error),
            cause: error,
          },
        );
      }

      // Acquire canonical locks in deterministic total order before work runs
      if (orderedLocks.length > 0) {
        try {
          await connection.acquireLocks(orderedLocks);
        } catch (error) {
          const isRetryable =
            (this.driver.isRetryableError ?? defaultIsRetryableDriverError)(error);
          throw new UnitOfWorkError(
            'LOCK_ACQUISITION_FAILED',
            'Failed to acquire canonical transaction locks.',
            {
              retryable: isRetryable,
              sqlState: extractSqlState(error),
              cause: error,
            },
          );
        }
      }

      const activeConnection = connection;
      const txHandle: TxHandle = Object.freeze({
        txId,
        tenantId,
        correlationId: request.correlationId,
        isolationLevel,
        driverKind,
        realPostgresVerified: false as const,
        acquiredLocks: orderedLocks,
        getState: () => state,
        assertActive,
        query: async <TRow = unknown>(
          parameterizedSql: string,
          values?: readonly unknown[],
        ): Promise<UnitOfWorkQueryResult<TRow>> => {
          assertActive();
          if (typeof parameterizedSql !== 'string' || parameterizedSql.trim().length === 0) {
            throw new UnitOfWorkError(
              'INVALID_SCOPE_INPUT',
              'Parameterized SQL statement must be a non-empty string.',
            );
          }
          return activeConnection.query<TRow>(parameterizedSql, values);
        },
      });

      let workResult: T;
      try {
        workResult = await this.activeTxStorage.run({ txId, tenantId }, () => work(txHandle));
      } catch (error) {
        const isRetryable =
          (this.driver.isRetryableError ?? defaultIsRetryableDriverError)(error);
        failureCode = error instanceof UnitOfWorkError ? error.code : 'TRANSACTION_WORK_FAILED';
        failureCause = error;
        failureMessage =
          error instanceof Error ? error.message : 'Transaction work failed with non-Error value.';
        failureRetryable = isRetryable;
        throw error;
      }

      // Invalidate handle BEFORE committing so late microtasks inside work cannot reuse it.
      state = 'committed';
      try {
        await connection.commit();
      } catch (error) {
        // Restore non-committed lifecycle and attempt rollback/discard.
        state = 'active';
        connectionDiscarded = true;
        throw new UnitOfWorkError('COMMIT_FAILED', 'Failed to commit database transaction.', {
          retryable: false,
          sqlState: extractSqlState(error),
          connectionDiscarded: true,
          cause: error,
        });
      }

      return {
        ok: true,
        value: workResult,
        txId,
        attempts: attemptNumber,
        driverKind,
        atomicityClaim,
        realPostgresVerified: false,
        orderedLocks,
      };
    } catch (error) {
      if (failureCode === null) {
        if (error instanceof UnitOfWorkError) {
          failureCode = error.code;
          failureMessage = error.message;
          failureRetryable = error.retryable;
          failureCause = error.cause ?? error;
        } else {
          failureCode = 'TRANSACTION_WORK_FAILED';
          failureMessage =
            error instanceof Error ? error.message : 'Transaction failed unexpectedly.';
          failureRetryable =
            (this.driver.isRetryableError ?? defaultIsRetryableDriverError)(error);
          failureCause = error;
        }
      }

      if (connection !== null && transactionStarted) {
        try {
          await connection.rollback();
          rolledBack = true;
          state = 'rolled_back';
        } catch (rollbackError) {
          rolledBack = false;
          connectionDiscarded = true;
          state = 'failed_rollback';
          const rollbackMsg =
            rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
          failureMessage = `${failureMessage} (rollback failed: ${rollbackMsg}; connection discarded)`;
          failureRetryable = false;
        }
      } else if (state === 'active') {
        state = 'rolled_back';
      }

      return {
        ok: false,
        code: failureCode,
        message: failureMessage,
        retryable: failureRetryable,
        rolledBack,
        connectionDiscarded,
        attempts: attemptNumber,
        driverKind,
        atomicityClaim,
        realPostgresVerified: false,
        cause: failureCause,
      };
    } finally {
      state = 'released';
      if (connection !== null) {
        try {
          await connection.release(connectionDiscarded);
        } catch {
          // Never mask the original commit/rollback outcome with a release error;
          // callers already receive connectionDiscarded status when rollback failed.
        }
      }
    }
  }
}

/**
 * Default fail-closed adapter used while no PostgreSQL driver (`pg` / `drizzle-orm`)
 * or server is configured in this workspace (`RC-DB-01`, `PRODUCTION_BLOCKER_A`, `P2.4`).
 */
export class UnavailablePostgresDriverAdapter implements UnitOfWorkDriverAdapter {
  readonly driverKind = 'unconfigured_postgres' as const;
  readonly realPostgresVerified = false as const;

  async acquireConnection(): Promise<UnitOfWorkConnection> {
    throw new UnitOfWorkError(
      'NO_AUTHORITATIVE_DATABASE',
      'Authoritative PostgreSQL driver is not installed or configured (RC-DB-01 / P2.4). Fail-closed: zero writes permitted.',
    );
  }
}

/** Create the default fail-closed UnitOfWork instance while PostgreSQL remains unavailable. */
export function createBlockedPostgresUnitOfWork(): TransactionalUnitOfWork {
  return new TransactionalUnitOfWork(new UnavailablePostgresDriverAdapter());
}
