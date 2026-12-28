/**
 * Controlled Adversarial Interface Tests for `server/sales/stockReservation.ts` (P6.10).
 *
 * IMPORTANT: Every test here uses an in-memory controlled test double
 * (`driverKind: 'controlled_test_double'`). These tests verify fail-closed
 * security, lifecycle, idempotency, lock ordering, and rollback orchestration
 * contracts ONLY. They are NOT real PostgreSQL concurrency tests and do NOT
 * prove live ACID durability or multi-process race safety.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  RESERVATION_PERMISSIONS,
  ReservationStatus,
  type ReservationId,
} from '../src/shared/inventoryReservation.ts';
import { asScaledQuantity, subtractQuantity } from '../src/shared/quantity.ts';
import type { SalesOrderId } from '../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import {
  TransactionalUnitOfWork,
  createBlockedPostgresUnitOfWork,
  type CanonicalLockKey,
  type UnitOfWorkConnection,
  type UnitOfWorkDriverAdapter,
  type UnitOfWorkQueryResult,
} from '../server/db/unitOfWork.ts';
import {
  SalesStockReservationCoordinator,
  type LockedAvailableStockEvidence,
  type LockedReservationSnapshot,
  type ReleaseReservationCommand,
  type ReserveStockForOrderCommand,
  type StockReservationTxPorts,
} from '../server/sales/stockReservation.ts';

const TENANT = 'tenant-1';
const WH_1 = 'wh-1' as WarehouseId;
const WH_2 = 'wh-2' as WarehouseId;
const PROD_1 = 'prod-1' as ProductId;
const UNIT_1 = 'unit-pcs' as UnitId;
const ORDER_1 = 'so-1' as SalesOrderId;
const RES_1 = 'res-1' as ReservationId;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

const PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'user-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT,
  roleIds: ['warehouse_ops'],
  permissions: [RESERVATION_PERMISSIONS.CREATE, RESERVATION_PERMISSIONS.RELEASE],
});

const TENANT_CTX: TenantContext = Object.freeze({
  tenantId: TENANT,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_GRANT: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: TENANT,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

function makeReserveCmd(overrides: Partial<ReserveStockForOrderCommand> = {}): ReserveStockForOrderCommand {
  return {
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    warehouseId: WH_1,
    salesOrderId: ORDER_1,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    reservationId: RES_1,
    idempotencyKey: 'idem-res-1',
    requestHashSha256: HASH_A,
    correlationId: 'corr-1',
    occurredAtIso: '2026-06-15T12:00:00Z',
    executionMode: 'controlled_interface_test_only',
    orderStatus: 'confirmed',
    requestedQty: asScaledQuantity(10_000n),
    batchIds: ['batch-1' as BatchId],
    maxEvidenceAgeSeconds: 300,
    ...overrides,
  };
}

function makeReleaseCmd(overrides: Partial<ReleaseReservationCommand> = {}): ReleaseReservationCommand {
  return {
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    warehouseId: WH_1,
    salesOrderId: ORDER_1,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    reservationId: RES_1,
    idempotencyKey: 'idem-rel-1',
    requestHashSha256: HASH_B,
    correlationId: 'corr-2',
    occurredAtIso: '2026-06-15T12:05:00Z',
    executionMode: 'controlled_interface_test_only',
    expectedVersion: 1,
    releaseQty: asScaledQuantity(4_000n),
    targetStatus: ReservationStatus.Released,
    reason: 'Customer reduced order quantity',
    ...overrides,
  };
}

interface ControlledEnvOptions {
  readonly initialAvailableQty?: bigint;
  readonly stockEvidenceOverride?: Partial<LockedAvailableStockEvidence> | null;
  readonly failLedgerLink?: boolean;
  readonly failCommit?: boolean;
}

function createControlledReservationEnv(options: ControlledEnvOptions = {}) {
  let committedStock = options.initialAvailableQty ?? 10_000n;
  const reservations = new Map<string, LockedReservationSnapshot>();
  const idemStore = new Map<string, { hash: string; ref: string }>();
  const auditEvents: string[] = [];
  const ledgerLinks: { txId: string; direction: string; qty: bigint }[] = [];
  const lockEvents: CanonicalLockKey[][] = [];
  let releaseCalls = 0;

  // Simple async mutex to model serialized row lock acquisition in test double ONLY
  let chain: Promise<void> = Promise.resolve();
  let releaseMutex: (() => void) | null = null;

  // Per-transaction staging buffers (only applied atomically on commit())
  let stagedStockDelta = 0n;
  const stagedRes = new Map<string, LockedReservationSnapshot>();
  const stagedIdem = new Map<string, { hash: string; ref: string }>();
  const stagedLinks: { txId: string; direction: string; qty: bigint }[] = [];
  const stagedAudits: string[] = [];

  const clearStaged = () => {
    stagedStockDelta = 0n;
    stagedRes.clear();
    stagedIdem.clear();
    stagedLinks.length = 0;
    stagedAudits.length = 0;
  };

  const adapter: UnitOfWorkDriverAdapter = {
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection(): Promise<UnitOfWorkConnection> {
      const prev = chain;
      let unlock!: () => void;
      chain = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      await prev;
      releaseMutex = unlock;
      clearStaged();

      return {
        connectionId: 'test-conn',
        async begin() {},
        async setLocalTenantId() {},
        async acquireLocks(locks) {
          lockEvents.push([...locks]);
        },
        async query<TRow>(): Promise<UnitOfWorkQueryResult<TRow>> {
          return { rows: [], rowCount: 0 };
        },
        async commit() {
          if (options.failCommit) {
            clearStaged();
            throw new Error('simulated network drop on COMMIT');
          }
          committedStock += stagedStockDelta;
          for (const [k, v] of stagedRes) reservations.set(k, v);
          for (const [k, v] of stagedIdem) idemStore.set(k, v);
          ledgerLinks.push(...stagedLinks);
          auditEvents.push(...stagedAudits);
          clearStaged();
        },
        async rollback() {
          clearStaged();
        },
        async release() {
          clearStaged();
          releaseCalls += 1;
          if (releaseMutex) {
            const done = releaseMutex;
            releaseMutex = null;
            done();
          }
        },
      };
    },
  };

  const ports: StockReservationTxPorts = {
    idempotency: {
      supportsSharedUnitOfWorkTx: true,
      async checkAndAcquire(tx, input) {
        tx.assertActive(input.tenantId);
        const key = `${input.tenantId}:${input.operation}:${input.idempotencyKey}`;
        const existing = idemStore.get(key);
        if (!existing) return { status: 'new' };
        if (existing.hash !== input.requestHashSha256) return { status: 'conflict' };
        return { status: 'replayed', resultRefId: existing.ref };
      },
      async recordResult(tx, input, resultRefId) {
        tx.assertActive(input.tenantId);
        const key = `${input.tenantId}:${input.operation}:${input.idempotencyKey}`;
        stagedIdem.set(key, { hash: input.requestHashSha256, ref: resultRefId });
      },
    },
    stockReader: {
      supportsSharedUnitOfWorkTx: true,
      async readLockedAvailability(tx, scope) {
        tx.assertActive(scope.tenantId);
        if (options.stockEvidenceOverride === null) return null;
        return {
          tenantId: scope.tenantId,
          warehouseId: scope.warehouseId,
          productId: scope.productId,
          baseUnitId: scope.baseUnitId,
          availableQty: asScaledQuantity(committedStock),
          isProjectionComplete: true,
          capturedAtIso: '2026-06-15T11:59:00Z',
          sourceRef: 'test-double-locked-view',
          ...options.stockEvidenceOverride,
        };
      },
    },
    reservation: {
      supportsSharedUnitOfWorkTx: true,
      async createCommitmentInTx(tx, input) {
        tx.assertActive(input.tenantId);
        const snap: LockedReservationSnapshot = {
          reservationId: input.reservationId,
          tenantId: input.tenantId,
          warehouseId: input.warehouseId,
          salesOrderId: input.salesOrderId,
          productId: input.productId,
          baseUnitId: input.baseUnitId,
          status: ReservationStatus.Active,
          version: 1,
          reservedQty: input.quantity,
          consumedQty: asScaledQuantity(0n),
          releasedQty: asScaledQuantity(0n),
          remainingQty: input.quantity,
        };
        stagedStockDelta = -input.quantity;
        stagedRes.set(input.reservationId, snap);
        return snap;
      },
      async getForUpdateInTx(tx, scope) {
        tx.assertActive(scope.tenantId);
        return reservations.get(scope.reservationId) ?? null;
      },
      async applyReleaseInTx(tx, input) {
        tx.assertActive(input.tenantId);
        const current = reservations.get(input.reservationId)!;
        const updated: LockedReservationSnapshot = {
          ...current,
          status: input.nextStatus,
          version: current.version + 1,
          releasedQty: asScaledQuantity(current.releasedQty + input.releaseQty),
          remainingQty: subtractQuantity(current.remainingQty, input.releaseQty),
        };
        stagedStockDelta = input.releaseQty;
        stagedRes.set(input.reservationId, updated);
        return updated;
      },
    },
    stockLedger: {
      supportsSharedUnitOfWorkTx: true,
      async recordReservationLinkInTx(tx, input) {
        tx.assertActive(input.tenantId);
        if (options.failLedgerLink) {
          throw new Error('simulated ledger write failure');
        }
        stagedLinks.push({ txId: tx.txId, direction: input.direction, qty: input.quantity });
        return { ledgerLinkRefId: `link-${ledgerLinks.length + stagedLinks.length}` };
      },
    },
    auditOutbox: {
      supportsSharedUnitOfWorkTx: true,
      async appendInTx(tx, event) {
        tx.assertActive(event.tenantId);
        stagedAudits.push(`${tx.txId}:${event.eventType}`);
        return { auditRefId: `aud-${auditEvents.length + stagedAudits.length}` };
      },
    },
  };

  const uow = new TransactionalUnitOfWork(adapter);
  const coordinator = new SalesStockReservationCoordinator(uow, ports);

  return {
    uow,
    ports,
    coordinator,
    getCommittedStock: () => committedStock,
    getReservation: (id: string) => reservations.get(id) ?? null,
    setReservation: (snap: LockedReservationSnapshot) => {
      reservations.set(snap.reservationId, snap);
    },
    getLedgerLinks: () => ledgerLinks,
    getAuditEvents: () => auditEvents,
    getLockEvents: () => lockEvents,
    getReleaseCalls: () => releaseCalls,
  };
}

test('P6.10-01: Default blocked PostgreSQL UoW and unresolved P6-OD-01/06 fail closed', async () => {
  const env = createControlledReservationEnv();
  const blocked = new SalesStockReservationCoordinator(createBlockedPostgresUnitOfWork(), env.ports);
  const dbRes = await blocked.reserveForOrder(makeReserveCmd({ executionMode: 'enforce_production_safety' }));
  assert.equal(dbRes.ok, false);
  assert.equal(dbRes.status, 'blocked_no_atomic_transaction');
  assert.equal(dbRes.code, 'NO_AUTHORITATIVE_DATABASE');
  assert.equal(dbRes.realPostgresVerified, false);
  assert.equal(dbRes.isProductionSafe, false);

  const policyRes = await env.coordinator.reserveForOrder(
    makeReserveCmd({ executionMode: 'enforce_production_safety', ownerRatificationClaim: true }),
  );
  assert.equal(policyRes.ok, false);
  assert.equal(policyRes.status, 'blocked_unresolved_policy');
  assert.equal(policyRes.code, 'POLICY_GATE_UNRESOLVED');
  assert.deepEqual(policyRes.blockedDecisionIds, ['P6-OD-01', 'P6-OD-06']);
});

test('P6.10-02: Fails closed when P3.3/P3.5 ports do not support shared UnitOfWork transactions', async () => {
  const env = createControlledReservationEnv();
  const partialPorts: StockReservationTxPorts = {
    ...env.ports,
    stockLedger: null,
  };
  const coord = new SalesStockReservationCoordinator(env.uow, partialPorts);
  const res = await coord.reserveForOrder(makeReserveCmd());
  assert.equal(res.ok, false);
  assert.equal(res.status, 'blocked_no_atomic_transaction');
  assert.equal(res.code, 'SHARED_TX_PARTICIPATION_UNAVAILABLE');
  assert.equal(res.sharedTxParticipants.stockLedgerPortBound, false);
});

test('P6.10-03: Exact-available reserve succeeds in controlled test double with canonical P6.05 lock order', async () => {
  const env = createControlledReservationEnv({ initialAvailableQty: 10_000n });
  const res = await env.coordinator.reserveForOrder(makeReserveCmd({ requestedQty: asScaledQuantity(10_000n) }));
  assert.equal(res.ok, true);
  assert.equal(res.status, 'reserved_test_only');
  assert.equal(res.atomicityClaim, 'controlled_test_double_only');
  assert.equal(res.realPostgresVerified, false);
  assert.equal(res.isProductionSafe, false);
  assert.equal(res.isWarehousePostingEnabled, false);
  assert.equal(env.getCommittedStock(), 0n);
  assert.deepEqual(
    res.orderedLocks.map((l) => l.scope),
    ['idempotency', 'sales_order', 'reservation', 'product', 'batch'],
  );
  assert.equal(env.getLedgerLinks().length, 1);
  assert.equal(env.getAuditEvents().length, 1);
});

test('P6.10-04: Rejects insufficient stock with zero reservation or ledger writes', async () => {
  const env = createControlledReservationEnv({ initialAvailableQty: 9_999n });
  const res = await env.coordinator.reserveForOrder(makeReserveCmd({ requestedQty: asScaledQuantity(10_000n) }));
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INSUFFICIENT_AVAILABLE_STOCK');
  assert.equal(env.getCommittedStock(), 9_999n);
  assert.equal(env.getReservation(RES_1), null);
  assert.equal(env.getLedgerLinks().length, 0);
});

test('P6.10-05: Concurrent reservation attempts against same stock (controlled test double — NOT live PG)', async () => {
  const env = createControlledReservationEnv({ initialAvailableQty: 10_000n });
  const [r1, r2] = await Promise.all([
    env.coordinator.reserveForOrder(
      makeReserveCmd({
        reservationId: 'res-a' as ReservationId,
        idempotencyKey: 'idem-a',
        requestedQty: asScaledQuantity(7_000n),
      }),
    ),
    env.coordinator.reserveForOrder(
      makeReserveCmd({
        reservationId: 'res-b' as ReservationId,
        idempotencyKey: 'idem-b',
        requestedQty: asScaledQuantity(7_000n),
      }),
    ),
  ]);

  const outcomes = [r1, r2];
  assert.equal(outcomes.filter((r) => r.ok).length, 1);
  assert.equal(outcomes.filter((r) => !r.ok && r.code === 'INSUFFICIENT_AVAILABLE_STOCK').length, 1);
  assert.equal(env.getCommittedStock(), 3_000n);
});

test('P6.10-06: Duplicate idempotency key replays identically and rejects hash conflicts', async () => {
  const env = createControlledReservationEnv({ initialAvailableQty: 10_000n });
  const first = await env.coordinator.reserveForOrder(makeReserveCmd());
  assert.equal(first.ok, true);

  const replay = await env.coordinator.reserveForOrder(makeReserveCmd());
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.status, 'replayed');
  assert.equal(env.getLedgerLinks().length, 1);

  const conflict = await env.coordinator.reserveForOrder(
    makeReserveCmd({ requestHashSha256: HASH_B }),
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'IDEMPOTENCY_CONFLICT');
});

test('P6.10-07: Rejects cross-tenant, unverified header tenant, AI actor, and unauthorized warehouse (MW_GAP_10)', async () => {
  const env = createControlledReservationEnv();

  const xt = await env.coordinator.reserveForOrder(makeReserveCmd({ targetTenantId: 'tenant-other' }));
  assert.equal(xt.code, 'TENANT_MISMATCH');

  const unv = await env.coordinator.reserveForOrder(
    makeReserveCmd({ tenantContext: { ...TENANT_CTX, source: 'header_unverified' } }),
  );
  assert.equal(unv.code, 'UNVERIFIED_TENANT_CONTEXT');

  const ai = await env.coordinator.reserveForOrder(
    makeReserveCmd({ principal: { ...PRINCIPAL, actorKind: ActorKind.AiAgent } }),
  );
  assert.equal(ai.code, 'AI_ACTOR_FORBIDDEN');

  const badWh = await env.coordinator.reserveForOrder(makeReserveCmd({ warehouseId: WH_2 }));
  assert.equal(badWh.code, 'WAREHOUSE_ACCESS_DENIED');

  const noGrant = await env.coordinator.reserveForOrder(makeReserveCmd({ warehouseAccessGrant: null }));
  assert.equal(noGrant.code, 'WAREHOUSE_ACCESS_DENIED');

  assert.equal(env.getReleaseCalls(), 0);
});

test('P6.10-08: Rejects stale stock evidence and incomplete projections', async () => {
  const staleEnv = createControlledReservationEnv({
    stockEvidenceOverride: { capturedAtIso: '2026-06-15T11:50:00Z' },
  });
  const stale = await staleEnv.coordinator.reserveForOrder(makeReserveCmd({ maxEvidenceAgeSeconds: 300 }));
  assert.equal(stale.code, 'STALE_STOCK_EVIDENCE');

  const incEnv = createControlledReservationEnv({
    stockEvidenceOverride: { isProjectionComplete: false },
  });
  const inc = await incEnv.coordinator.reserveForOrder(makeReserveCmd());
  assert.equal(inc.code, 'PROJECTION_INCOMPLETE');
});

test('P6.10-09: Rejects non-confirmed orders and terminal reservation releases without double restoration', async () => {
  const env = createControlledReservationEnv({ initialAvailableQty: 10_000n });
  const draft = await env.coordinator.reserveForOrder(makeReserveCmd({ orderStatus: 'draft' }));
  assert.equal(draft.code, 'ORDER_NOT_ELIGIBLE');

  env.setReservation({
    reservationId: RES_1,
    tenantId: TENANT,
    warehouseId: WH_1,
    salesOrderId: ORDER_1,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    status: ReservationStatus.Consumed,
    version: 2,
    reservedQty: asScaledQuantity(10_000n),
    consumedQty: asScaledQuantity(10_000n),
    releasedQty: asScaledQuantity(0n),
    remainingQty: asScaledQuantity(0n),
  });
  const term = await env.coordinator.releaseReservation(makeReleaseCmd({ expectedVersion: 2 }));
  assert.equal(term.code, 'RESERVATION_TERMINAL_STATE');
});

test('P6.10-10: Supports safe partial release and blocks repeated release beyond remaining quantity', async () => {
  const env = createControlledReservationEnv({ initialAvailableQty: 10_000n });
  await env.coordinator.reserveForOrder(makeReserveCmd({ requestedQty: asScaledQuantity(10_000n) }));
  assert.equal(env.getCommittedStock(), 0n);

  const partial = await env.coordinator.releaseReservation(
    makeReleaseCmd({
      expectedVersion: 1,
      releaseQty: asScaledQuantity(4_000n),
      idempotencyKey: 'idem-rel-part-1',
    }),
  );
  assert.equal(partial.ok, true);
  assert.equal(partial.reservation?.remainingQty, 6_000n);
  assert.equal(partial.reservation?.status, ReservationStatus.Active);
  assert.equal(env.getCommittedStock(), 4_000n);

  const overRelease = await env.coordinator.releaseReservation(
    makeReleaseCmd({
      expectedVersion: 2,
      releaseQty: asScaledQuantity(6_001n),
      idempotencyKey: 'idem-rel-over',
    }),
  );
  assert.equal(overRelease.ok, false);
  assert.equal(overRelease.code, 'RELEASE_EXCEEDS_REMAINING');

  const close = await env.coordinator.releaseReservation(
    makeReleaseCmd({
      expectedVersion: 2,
      releaseQty: asScaledQuantity(6_000n),
      idempotencyKey: 'idem-rel-close',
    }),
  );
  assert.equal(close.ok, true);
  assert.equal(close.reservation?.status, ReservationStatus.Released);
  assert.equal(env.getCommittedStock(), 10_000n);

  // Repeated release on now-Released terminal reservation is rejected
  const repeat = await env.coordinator.releaseReservation(
    makeReleaseCmd({
      expectedVersion: 3,
      releaseQty: asScaledQuantity(1_000n),
      idempotencyKey: 'idem-rel-repeat',
    }),
  );
  assert.equal(repeat.ok, false);
  assert.equal(repeat.code, 'RESERVATION_TERMINAL_STATE');
  assert.equal(env.getCommittedStock(), 10_000n);
});

test('P6.10-11: Rolls back cleanly on port failure and reports ambiguous COMMIT_FAILED honestly', async () => {
  const failPortEnv = createControlledReservationEnv({ failLedgerLink: true });
  const rolled = await failPortEnv.coordinator.reserveForOrder(makeReserveCmd());
  assert.equal(rolled.ok, false);
  assert.equal(rolled.code, 'TRANSACTION_ROLLED_BACK');
  assert.equal(failPortEnv.getCommittedStock(), 10_000n);
  assert.equal(failPortEnv.getReservation(RES_1), null);
  assert.equal(failPortEnv.getAuditEvents().length, 0);

  const failCommitEnv = createControlledReservationEnv({ failCommit: true });
  const ambig = await failCommitEnv.coordinator.reserveForOrder(makeReserveCmd());
  assert.equal(ambig.ok, false);
  assert.equal(ambig.code, 'TRANSACTION_COMMIT_AMBIGUOUS');
  assert.equal(ambig.outcomeAmbiguous, true);
  assert.equal(ambig.connectionDiscarded, true);
});
