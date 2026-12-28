/**
 * Controlled Unit-Test Suite for `server/db/unitOfWork.ts` (P6.07).
 *
 * IMPORTANT: All tests in this file run against an in-memory controlled test
 * double (`driverKind: 'controlled_test_double'`). They verify lifecycle,
 * ordering, re-entrancy blocking, handle invalidation, and error-handling
 * invariants ONLY. They are NOT real PostgreSQL integration tests and do NOT
 * prove live ACID durability, RLS enforcement, or `SELECT ... FOR UPDATE`.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TransactionalUnitOfWork,
  UnitOfWorkError,
  buildCanonicalLockKeyString,
  createBlockedPostgresUnitOfWork,
  createCanonicalLockKey,
  mapLedgerLockKeyToCanonical,
  sortAndDedupeCanonicalLocks,
  type CanonicalLockKey,
  type TxHandle,
  type UnitOfWorkConnection,
  type UnitOfWorkDriverAdapter,
  type UnitOfWorkIsolationLevel,
  type UnitOfWorkQueryResult,
} from '../server/db/unitOfWork.ts';
import { buildLedgerLockKeyString, type LedgerLockKey } from '../server/modules/core-distribution/inventory/repository.ts';
import { ActorKind, type TenantContext } from '../src/shared/security.ts';

const TENANT_A: TenantContext = Object.freeze({
  tenantId: 'tenant-alpha',
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

interface RecordedEvent {
  readonly connectionId: string;
  readonly event: string;
}

interface FakeDriverOptions {
  readonly failAcquireWith?: Error;
  readonly failBeginWith?: Error;
  readonly failTenantScopeWith?: Error;
  readonly failLocksOnAttempt?: Readonly<Record<number, Error>>;
  readonly failCommitWith?: Error;
  readonly failRollbackWith?: Error;
  readonly failReleaseWith?: Error;
}

function createControlledTestDriver(options: FakeDriverOptions = {}) {
  const events: RecordedEvent[] = [];
  const releasedConnections: { readonly connectionId: string; readonly destroyed: boolean }[] = [];
  let acquireCount = 0;

  const adapter: UnitOfWorkDriverAdapter = {
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection(_correlationId: string): Promise<UnitOfWorkConnection> {
      acquireCount += 1;
      const attempt = acquireCount;
      const connectionId = `conn-${attempt}`;
      events.push({ connectionId, event: 'acquire' });
      if (options.failAcquireWith) {
        throw options.failAcquireWith;
      }

      return {
        connectionId,
        async begin(isolationLevel: UnitOfWorkIsolationLevel): Promise<void> {
          events.push({ connectionId, event: `begin:${isolationLevel}` });
          if (options.failBeginWith) {
            throw options.failBeginWith;
          }
        },
        async setLocalTenantId(tenantId: string): Promise<void> {
          events.push({ connectionId, event: `set_tenant:${tenantId}` });
          if (options.failTenantScopeWith) {
            throw options.failTenantScopeWith;
          }
        },
        async acquireLocks(orderedLocks: readonly CanonicalLockKey[]): Promise<void> {
          events.push({
            connectionId,
            event: `locks:${orderedLocks.map((l) => `${l.tier}:${l.scope}:${l.resourceId}`).join(',')}`,
          });
          const lockErr = options.failLocksOnAttempt?.[attempt];
          if (lockErr) {
            throw lockErr;
          }
        },
        async query<TRow = unknown>(
          parameterizedSql: string,
          values?: readonly unknown[],
        ): Promise<UnitOfWorkQueryResult<TRow>> {
          events.push({
            connectionId,
            event: `query:${parameterizedSql}:${values?.length ?? 0}`,
          });
          return { rows: [], rowCount: 0 };
        },
        async commit(): Promise<void> {
          events.push({ connectionId, event: 'commit' });
          if (options.failCommitWith) {
            throw options.failCommitWith;
          }
        },
        async rollback(): Promise<void> {
          events.push({ connectionId, event: 'rollback' });
          if (options.failRollbackWith) {
            throw options.failRollbackWith;
          }
        },
        async release(destroyConnection: boolean): Promise<void> {
          events.push({ connectionId, event: `release:destroy=${destroyConnection}` });
          releasedConnections.push({ connectionId, destroyed: destroyConnection });
          if (options.failReleaseWith) {
            throw options.failReleaseWith;
          }
        },
      };
    },
  };

  return {
    adapter,
    events,
    releasedConnections,
    getAcquireCount: () => acquireCount,
  };
}

test('P6.07-UOW-01: Executes BEGIN -> tenant scope -> canonical locks -> work -> COMMIT -> release', async () => {
  const driver = createControlledTestDriver();
  const uow = new TransactionalUnitOfWork(driver.adapter);

  let capturedTx: TxHandle | null = null;
  const result = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-1',
      isolationLevel: 'REPEATABLE READ',
      lockKeys: [
        createCanonicalLockKey('batch', TENANT_A.tenantId, 'b-1'),
        createCanonicalLockKey('sales_order', TENANT_A.tenantId, 'so-1'),
        createCanonicalLockKey('idempotency', TENANT_A.tenantId, 'idem-1'),
        createCanonicalLockKey('idempotency', TENANT_A.tenantId, 'idem-1'), // duplicate
      ],
    },
    async (tx) => {
      capturedTx = tx;
      assert.equal(tx.getState(), 'active');
      assert.equal(tx.realPostgresVerified, false);
      tx.assertActive(TENANT_A.tenantId);
      await tx.query('SELECT $1::text', ['ok']);
      return { saved: true };
    },
  );

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value, { saved: true });
    assert.equal(result.attempts, 1);
    assert.equal(result.driverKind, 'controlled_test_double');
    assert.equal(result.atomicityClaim, 'controlled_test_double_only');
    assert.equal(result.realPostgresVerified, false);
    assert.equal(result.orderedLocks.length, 3);
    assert.deepEqual(
      result.orderedLocks.map((l) => l.scope),
      ['idempotency', 'sales_order', 'batch'],
    );
  }

  assert.deepEqual(
    driver.events.map((e) => e.event),
    [
      'acquire',
      'begin:REPEATABLE READ',
      'set_tenant:tenant-alpha',
      'locks:0:idempotency:idem-1,4:sales_order:so-1,6:batch:b-1',
      'query:SELECT $1::text:1',
      'commit',
      'release:destroy=false',
    ],
  );
  assert.deepEqual(driver.releasedConnections, [{ connectionId: 'conn-1', destroyed: false }]);
  assert.ok(capturedTx !== null);
  assert.equal((capturedTx as TxHandle).getState(), 'released');
});

test('P6.07-UOW-02: Rolls back cleanly, propagates original error, and releases connection on work error', async () => {
  const driver = createControlledTestDriver();
  const uow = new TransactionalUnitOfWork(driver.adapter);
  const domainError = new Error('Credit limit exceeded');
  let leakedHandle: TxHandle | null = null;

  const result = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-2',
      lockKeys: [createCanonicalLockKey('sales_order', TENANT_A.tenantId, 'so-2')],
    },
    async (tx) => {
      leakedHandle = tx;
      await tx.query('SELECT 1');
      throw domainError;
    },
  );

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'TRANSACTION_WORK_FAILED');
    assert.equal(result.rolledBack, true);
    assert.equal(result.connectionDiscarded, false);
    assert.equal(result.cause, domainError);
    assert.equal(result.retryable, false);
  }

  assert.deepEqual(
    driver.events.map((e) => e.event),
    [
      'acquire',
      'begin:READ COMMITTED',
      'set_tenant:tenant-alpha',
      'locks:4:sales_order:so-2',
      'query:SELECT 1:0',
      'rollback',
      'release:destroy=false',
    ],
  );
  assert.ok(leakedHandle !== null);
  await assert.rejects(
    async () => (leakedHandle as TxHandle).query('SELECT 2'),
    (err: unknown) => err instanceof UnitOfWorkError && err.code === 'TRANSACTION_NOT_ACTIVE',
  );
});

test('P6.07-UOW-03: Preserves root error and discards poisoned connection when ROLLBACK fails', async () => {
  const driver = createControlledTestDriver({
    failRollbackWith: new Error('socket closed during rollback'),
  });
  const uow = new TransactionalUnitOfWork(driver.adapter);
  const rootError = new Error('domain invariant failed');

  const result = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-3',
      lockKeys: [],
    },
    async () => {
      throw rootError;
    },
  );

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.cause, rootError);
    assert.equal(result.rolledBack, false);
    assert.equal(result.connectionDiscarded, true);
    assert.equal(result.retryable, false);
    assert.match(result.message, /rollback failed/i);
    assert.match(result.message, /connection discarded/i);
  }
  assert.deepEqual(driver.releasedConnections, [{ connectionId: 'conn-1', destroyed: true }]);
});

test('P6.07-UOW-04: Commit failure triggers rollback, discards connection, and never retries ambiguously', async () => {
  const driver = createControlledTestDriver({
    failCommitWith: Object.assign(new Error('network drop during commit'), { code: '40001' }),
  });
  const uow = new TransactionalUnitOfWork(driver.adapter);

  const result = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-4',
      lockKeys: [],
      maxRetries: 3,
    },
    async () => 'should-not-succeed',
  );

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'COMMIT_FAILED');
    assert.equal(result.attempts, 1);
    assert.equal(result.connectionDiscarded, true);
    assert.equal(result.retryable, false);
  }
  assert.equal(driver.getAcquireCount(), 1);
  assert.deepEqual(driver.releasedConnections, [{ connectionId: 'conn-1', destroyed: true }]);
});

test('P6.07-UOW-05: Connection acquisition failure never invokes work or release', async () => {
  const driver = createControlledTestDriver({
    failAcquireWith: new Error('pool exhausted'),
  });
  const uow = new TransactionalUnitOfWork(driver.adapter);
  let workCalled = false;

  const result = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-5',
      lockKeys: [],
    },
    async () => {
      workCalled = true;
      return 1;
    },
  );

  assert.equal(workCalled, false);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'CONNECTION_ACQUIRE_FAILED');
    assert.equal(result.rolledBack, false);
  }
  assert.equal(driver.releasedConnections.length, 0);
});

test('P6.07-UOW-06: Blocks nested independent transactions via AsyncLocalStorage guard', async () => {
  const driver = createControlledTestDriver();
  const uow = new TransactionalUnitOfWork(driver.adapter);

  const outer = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-outer',
      lockKeys: [],
    },
    async () => {
      const inner = await uow.runInTransaction(
        {
          tenantContext: TENANT_A,
          actorId: 'user-1',
          actorKind: ActorKind.HumanUser,
          correlationId: 'corr-inner',
          lockKeys: [],
        },
        async () => 'illegal',
      );
      assert.equal(inner.ok, false);
      if (!inner.ok) {
        assert.equal(inner.code, 'NESTED_TRANSACTION_FORBIDDEN');
        assert.equal(inner.attempts, 0);
      }
      return 'outer-ok';
    },
  );

  assert.equal(outer.ok, true);
  assert.equal(driver.getAcquireCount(), 1);
});

test('P6.07-UOW-07: Rejects leaked TxHandle usage after commit (prevents accidental autocommit)', async () => {
  const driver = createControlledTestDriver();
  const uow = new TransactionalUnitOfWork(driver.adapter);
  let leaked: TxHandle | null = null;

  const res = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-leak',
      lockKeys: [],
    },
    async (tx) => {
      leaked = tx;
      return 'done';
    },
  );

  assert.equal(res.ok, true);
  assert.ok(leaked !== null);
  assert.throws(
    () => (leaked as TxHandle).assertActive(),
    (err: unknown) => err instanceof UnitOfWorkError && err.code === 'TRANSACTION_NOT_ACTIVE',
  );
  await assert.rejects(
    async () => (leaked as TxHandle).query('INSERT INTO forbidden VALUES (1)'),
    (err: unknown) => err instanceof UnitOfWorkError && err.code === 'TRANSACTION_NOT_ACTIVE',
  );
});

test('P6.07-UOW-08: Enforces fail-closed tenant context, cross-tenant locks, and NO_AI before acquiring connection', async () => {
  const driver = createControlledTestDriver();
  const uow = new TransactionalUnitOfWork(driver.adapter);

  const unverifiedTenant = await uow.runInTransaction(
    {
      tenantContext: {
        tenantId: 'tenant-alpha',
        isolationMode: 'strict_row_scoped',
        source: 'header_unverified',
      },
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-unv',
      lockKeys: [],
    },
    async () => true,
  );
  assert.equal(unverifiedTenant.ok, false);
  if (!unverifiedTenant.ok) {
    assert.equal(unverifiedTenant.code, 'UNVERIFIED_TENANT_CONTEXT');
  }

  const aiAttempt = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'agent-1',
      actorKind: ActorKind.AiAgent,
      correlationId: 'corr-ai',
      lockKeys: [],
    },
    async () => true,
  );
  assert.equal(aiAttempt.ok, false);
  if (!aiAttempt.ok) {
    assert.equal(aiAttempt.code, 'AI_ACTOR_MUTATION_FORBIDDEN');
  }

  const crossTenantLock = await uow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-xt',
      lockKeys: [createCanonicalLockKey('sales_order', 'tenant-beta', 'so-9')],
    },
    async () => true,
  );
  assert.equal(crossTenantLock.ok, false);
  if (!crossTenantLock.ok) {
    assert.equal(crossTenantLock.code, 'CROSS_TENANT_HANDLE_ACCESS');
  }

  assert.equal(driver.getAcquireCount(), 0);
});

test('P6.07-UOW-09: Preserves 7-tier canonical lock order and P3.3 LedgerLockKey relative ordering', () => {
  const p3Locks: readonly LedgerLockKey[] = [
    { scope: 'batch', tenantId: 'tenant-alpha', resourceId: 'b1' },
    { scope: 'product', tenantId: 'tenant-alpha', resourceId: 'p1' },
    { scope: 'reversal', tenantId: 'tenant-alpha', resourceId: 'r1' },
    { scope: 'idempotency', tenantId: 'tenant-alpha', resourceId: 'i1' },
  ];

  // Confirm P3.3 original ordering string matches expected relative rank order
  const p3Sorted = [...p3Locks].sort((a, b) =>
    buildLedgerLockKeyString(a) < buildLedgerLockKeyString(b) ? -1 : 1,
  );
  assert.deepEqual(
    p3Sorted.map((l) => l.scope),
    ['idempotency', 'reversal', 'product', 'batch'],
  );

  // Confirm projected canonical ordering preserves P3.3 relative order AND inserts P6 tiers deterministically
  const combined = sortAndDedupeCanonicalLocks([
    ...p3Locks.map(mapLedgerLockKeyToCanonical),
    createCanonicalLockKey('reservation', 'tenant-alpha', 'res1'),
    createCanonicalLockKey('sales_order', 'tenant-alpha', 'so1'),
    createCanonicalLockKey('invoice_sequence_series', 'tenant-alpha', 'inv-fy26'),
    createCanonicalLockKey('customer_credit_account', 'tenant-alpha', 'cust1'),
    createCanonicalLockKey('approval', 'tenant-alpha', 'app1'),
  ]);

  assert.deepEqual(
    combined.map((l) => l.scope),
    [
      'idempotency',
      'approval',
      'customer_credit_account',
      'invoice_sequence_series',
      'sales_order',
      'reservation',
      'stock_reversal',
      'product',
      'batch',
    ],
  );

  // Confirm strict monotonic key strings
  for (let i = 1; i < combined.length; i += 1) {
    assert.ok(
      buildCanonicalLockKeyString(combined[i - 1]) < buildCanonicalLockKeyString(combined[i]),
    );
  }

  // Rejects forged tier mismatch & control characters
  assert.throws(
    () =>
      sortAndDedupeCanonicalLocks([
        { tier: 0, scope: 'batch', tenantId: 'tenant-alpha', resourceId: 'b1' },
      ]),
    (err: unknown) => err instanceof UnitOfWorkError && err.code === 'INVALID_LOCK_KEY_TIER',
  );
  assert.throws(
    () => createCanonicalLockKey('sales_order', 'tenant-alpha', 'bad\0id'),
    (err: unknown) => err instanceof UnitOfWorkError && err.code === 'INVALID_SCOPE_INPUT',
  );
});

test('P6.07-UOW-10: Retries transient SQLSTATE 40001/40P01 up to maxRetries and stops on exhaustion', async () => {
  const serializationError = Object.assign(new Error('could not serialize access'), { code: '40001' });
  const deadlockError = Object.assign(new Error('deadlock detected'), { code: '40P01' });

  const recoveringDriver = createControlledTestDriver({
    failLocksOnAttempt: { 1: serializationError, 2: deadlockError },
  });
  const recoveringUow = new TransactionalUnitOfWork(recoveringDriver.adapter);
  const okRes = await recoveringUow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-retry-ok',
      lockKeys: [createCanonicalLockKey('sales_order', TENANT_A.tenantId, 'so-r1')],
      maxRetries: 2,
    },
    async () => 'recovered',
  );
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.attempts, 3);
    assert.equal(okRes.value, 'recovered');
  }

  const exhaustedDriver = createControlledTestDriver({
    failLocksOnAttempt: { 1: serializationError, 2: serializationError },
  });
  const exhaustedUow = new TransactionalUnitOfWork(exhaustedDriver.adapter);
  const failRes = await exhaustedUow.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-retry-fail',
      lockKeys: [createCanonicalLockKey('sales_order', TENANT_A.tenantId, 'so-r2')],
      maxRetries: 1,
    },
    async () => 'never',
  );
  assert.equal(failRes.ok, false);
  if (!failRes.ok) {
    assert.equal(failRes.code, 'RETRY_EXHAUSTED');
    assert.equal(failRes.attempts, 2);
    assert.equal(failRes.rolledBack, true);
  }
});

test('P6.07-UOW-11: Default blocked PostgreSQL UnitOfWork fails closed with NO_AUTHORITATIVE_DATABASE', async () => {
  const blocked = createBlockedPostgresUnitOfWork();
  assert.equal(blocked.getDriverKind(), 'unconfigured_postgres');
  assert.equal(blocked.getAtomicityClaim(), 'none_no_database');

  const res = await blocked.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-blocked',
      lockKeys: [],
    },
    async () => 'must-not-run',
  );

  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.code, 'NO_AUTHORITATIVE_DATABASE');
    assert.equal(res.atomicityClaim, 'none_no_database');
    assert.equal(res.realPostgresVerified, false);
    assert.equal(res.rolledBack, false);
  }
});

test('P6.07-UOW-12: Release failure does not mask original commit outcome or work error', async () => {
  const driverOk = createControlledTestDriver({
    failReleaseWith: new Error('pool close glitch'),
  });
  const uowOk = new TransactionalUnitOfWork(driverOk.adapter);
  const okRes = await uowOk.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-rel-ok',
      lockKeys: [],
    },
    async () => 42,
  );
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.value, 42);
  }

  const rootError = new Error('original work failure');
  const driverFail = createControlledTestDriver({
    failReleaseWith: new Error('release glitch'),
  });
  const uowFail = new TransactionalUnitOfWork(driverFail.adapter);
  const failRes = await uowFail.runInTransaction(
    {
      tenantContext: TENANT_A,
      actorId: 'user-1',
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-rel-fail',
      lockKeys: [],
    },
    async () => {
      throw rootError;
    },
  );
  assert.equal(failRes.ok, false);
  if (!failRes.ok) {
    assert.equal(failRes.cause, rootError);
  }
});
