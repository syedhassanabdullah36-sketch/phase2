import assert from 'node:assert/strict';
import test from 'node:test';

import { asBatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { InventoryReferenceType } from '../src/shared/inventory.ts';
import {
  asOrderReferenceId,
  asReservationAllocationId,
  asReservationEventId,
  asReservationId,
  RESERVATION_EVENT_TYPES,
  ReservationAllocationStatus,
  ReservationStatus,
  type ReservationRecord,
} from '../src/shared/inventoryReservation.ts';
import type { ActorId, TenantId } from '../src/shared/security.ts';
import { InMemoryReservationRepository } from '../server/modules/core-distribution/inventory/inMemoryReservationRepository.ts';
import {
  evaluateReservationExpiry,
  ReservationLifecycleService,
  type ReservationLifecycleResult,
} from '../server/modules/core-distribution/inventory/reservationLifecycleService.ts';
import type { ReservationRepository } from '../server/modules/core-distribution/inventory/reservationRepository.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const PRODUCT_1 = 'prod-sugar-1' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const ACTOR_1 = 'actor-dispatch-1' as ActorId;

const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);
const HASH_3 = '3'.repeat(64);

function makeReservation(
  id: string,
  options: {
    tenantId?: TenantId;
    requestedQty?: string;
    expiresAt?: string | null;
    allocations?: Array<{ allocId: string; batchId: string; allocatedQty: string }>;
  } = {},
): ReservationRecord {
  const tenantId = options.tenantId ?? TENANT_A;
  const allocations = options.allocations ?? [
    { allocId: `${id}-a1`, batchId: 'b1', allocatedQty: options.requestedQty ?? '10000' },
  ];
  const total = allocations.reduce((sum, a) => sum + BigInt(a.allocatedQty), 0n).toString();
  return {
    identity: {
      id: asReservationId(id),
      tenantId,
      productId: PRODUCT_1,
      baseUnitId: UNIT_KG,
      referenceType: InventoryReferenceType.Order,
      referenceId: asOrderReferenceId(`ord-${id}`),
      referenceLineId: 'line-1',
    },
    lifecycle: {
      status: ReservationStatus.Active,
      requestedQty: options.requestedQty ?? total,
      reservedQty: options.requestedQty ?? total,
      consumedQty: '0',
      releasedQty: '0',
      expiresAt: options.expiresAt === undefined ? null : options.expiresAt,
      version: 1,
      updatedAt: '2026-12-20T08:00:00.000Z',
      updatedBy: ACTOR_1,
      lastReason: 'Order confirmed',
    },
    allocations: allocations.map((a) => ({
      identity: {
        id: asReservationAllocationId(a.allocId),
        reservationId: asReservationId(id),
        tenantId,
        productId: PRODUCT_1,
        batchId: asBatchId(a.batchId),
        baseUnitId: UNIT_KG,
      },
      allocatedQty: a.allocatedQty,
      consumedQty: '0',
      releasedQty: '0',
      status: ReservationAllocationStatus.Active,
      version: 1,
    })),
    createdAt: '2026-12-20T08:00:00.000Z',
    createdBy: ACTOR_1,
  };
}

async function seedReservation(
  repo: InMemoryReservationRepository,
  id: string,
  options: {
    tenantId?: TenantId;
    requestedQty?: string;
    expiresAt?: string | null;
    allocations?: Array<{ allocId: string; batchId: string; allocatedQty: string }>;
  } = {},
) {
  const tenantId = options.tenantId ?? TENANT_A;
  const created = await repo.createCommitment({
    tenantId,
    reservation: makeReservation(id, options),
    idempotency: {
      tenantId,
      operation: 'create',
      idempotencyKey: `create-${id}`,
      requestHash: HASH_1,
    },
    planReference: null,
  });
  assert.equal(created.ok, true);
  return created.record;
}

function assertNoStockMutation(result: ReservationLifecycleResult): void {
  assert.equal(result.isInventoryLedgerPosting, false);
  assert.equal(result.stockMutated, false);
}

test('activateReservation reports missing P3.5.2 pre-active state honestly without inventing a status', async () => {
  const repo = new InMemoryReservationRepository();
  const service = new ReservationLifecycleService(repo);
  const res = await service.activateReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-act'),
  });
  assertNoStockMutation(res);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'unsupported_transition');
  assert.equal(res.code, 'ACTIVATION_PRE_STATE_MISSING');
});

test('legal transitions: Active -> PartiallyConsumed -> PartiallyConsumed -> Consumed with exact history', async () => {
  const repo = new InMemoryReservationRepository();
  const service = new ReservationLifecycleService(repo);
  await seedReservation(repo, 'r1', { requestedQty: '10000' });

  const c1 = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r1'),
    expectedVersion: 1,
    consumeQty: '3000',
    actorId: ACTOR_1,
    correlationId: 'corr-1',
    eventId: asReservationEventId('evt-1'),
    idempotencyKey: 'idem-c1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Dispatch tranche 1',
  });
  assertNoStockMutation(c1);
  assert.equal(c1.ok, true);
  assert.equal(c1.status, 'transitioned');
  assert.equal(c1.record.reservation.lifecycle.status, ReservationStatus.PartiallyConsumed);
  assert.equal(c1.record.reservation.lifecycle.reservedQty, '7000');
  assert.equal(c1.record.reservation.lifecycle.consumedQty, '3000');
  assert.equal(c1.record.reservation.lifecycle.version, 2);
  assert.equal(c1.event.eventType, RESERVATION_EVENT_TYPES.PARTIALLY_CONSUMED);

  const c2 = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r1'),
    expectedVersion: 2,
    consumeQty: '2000',
    actorId: ACTOR_1,
    correlationId: 'corr-2',
    eventId: asReservationEventId('evt-2'),
    idempotencyKey: 'idem-c2',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T10:00:00.000Z',
    reason: 'Dispatch tranche 2',
  });
  assertNoStockMutation(c2);
  assert.equal(c2.ok, true);
  assert.equal(c2.record.reservation.lifecycle.status, ReservationStatus.PartiallyConsumed);
  assert.equal(c2.record.reservation.lifecycle.reservedQty, '5000');
  assert.equal(c2.record.reservation.lifecycle.consumedQty, '5000');
  assert.equal(c2.record.reservation.lifecycle.version, 3);

  const c3 = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r1'),
    expectedVersion: 3,
    consumeQty: '5000',
    actorId: ACTOR_1,
    correlationId: 'corr-3',
    eventId: asReservationEventId('evt-3'),
    idempotencyKey: 'idem-c3',
    requestHash: HASH_3,
    occurredAt: '2026-12-20T11:00:00.000Z',
    reason: 'Final dispatch',
  });
  assertNoStockMutation(c3);
  assert.equal(c3.ok, true);
  assert.equal(c3.record.reservation.lifecycle.status, ReservationStatus.Consumed);
  assert.equal(c3.record.reservation.lifecycle.reservedQty, '0');
  assert.equal(c3.record.reservation.lifecycle.consumedQty, '10000');
  assert.equal(c3.record.reservation.allocations[0].status, ReservationAllocationStatus.Closed);
  assert.equal(c3.event.eventType, RESERVATION_EVENT_TYPES.CONSUMED);

  const history = await repo.getTransitionHistory(TENANT_A, asReservationId('r1'));
  assert.equal(history.ok, true);
  assert.deepEqual(
    history.data.map((e) => ({ id: e.id, from: e.fromStatus, to: e.toStatus })),
    [
      { id: asReservationEventId('evt-1'), from: ReservationStatus.Active, to: ReservationStatus.PartiallyConsumed },
      { id: asReservationEventId('evt-2'), from: ReservationStatus.PartiallyConsumed, to: ReservationStatus.PartiallyConsumed },
      { id: asReservationEventId('evt-3'), from: ReservationStatus.PartiallyConsumed, to: ReservationStatus.Consumed },
    ],
  );
  assert.throws(() => {
    (history.data[0] as { reason: string }).reason = 'tamper';
  }, TypeError);
});

test('legal transitions: Active -> Consumed, Active -> Released, Active -> Cancelled, PartiallyConsumed -> Released/Cancelled', async () => {
  const repo = new InMemoryReservationRepository();
  const service = new ReservationLifecycleService(repo);
  await seedReservation(repo, 'r-full', { requestedQty: '4000' });
  await seedReservation(repo, 'r-rel', { requestedQty: '4000' });
  await seedReservation(repo, 'r-can', { requestedQty: '4000' });
  await seedReservation(repo, 'r-pc-rel', { requestedQty: '4000' });
  await seedReservation(repo, 'r-pc-can', { requestedQty: '4000' });

  const full = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-full'),
    expectedVersion: 1,
    consumeQty: '4000',
    actorId: ACTOR_1,
    correlationId: 'cf',
    eventId: asReservationEventId('ef'),
    idempotencyKey: 'if',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
  });
  assert.equal(full.ok && full.record.reservation.lifecycle.status, ReservationStatus.Consumed);

  const rel = await service.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-rel'),
    expectedVersion: 1,
    actorId: ACTOR_1,
    correlationId: 'cr',
    eventId: asReservationEventId('er'),
    idempotencyKey: 'ir',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Order put on hold',
  });
  assert.equal(rel.ok && rel.record.reservation.lifecycle.status, ReservationStatus.Released);
  assert.equal(rel.ok && rel.record.reservation.lifecycle.releasedQty, '4000');
  assert.equal(rel.ok && rel.record.reservation.lifecycle.reservedQty, '0');

  const can = await service.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-can'),
    expectedVersion: 1,
    targetStatus: ReservationStatus.Cancelled,
    actorId: ACTOR_1,
    correlationId: 'cc',
    eventId: asReservationEventId('ec'),
    idempotencyKey: 'ic',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Customer cancelled',
  });
  assert.equal(can.ok && can.record.reservation.lifecycle.status, ReservationStatus.Cancelled);
  assert.equal(can.ok && can.event.eventType, RESERVATION_EVENT_TYPES.CANCELLED);

  await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-pc-rel'),
    expectedVersion: 1,
    consumeQty: '1500',
    actorId: ACTOR_1,
    correlationId: 'cp1',
    eventId: asReservationEventId('ep1'),
    idempotencyKey: 'ip1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Partial dispatch',
  });
  const pcRel = await service.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-pc-rel'),
    expectedVersion: 2,
    actorId: ACTOR_1,
    correlationId: 'cp2',
    eventId: asReservationEventId('ep2'),
    idempotencyKey: 'ip2',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T10:00:00.000Z',
    reason: 'Release remainder',
  });
  assert.equal(pcRel.ok && pcRel.record.reservation.lifecycle.status, ReservationStatus.Released);
  assert.equal(pcRel.ok && pcRel.record.reservation.lifecycle.consumedQty, '1500');
  assert.equal(pcRel.ok && pcRel.record.reservation.lifecycle.releasedQty, '2500');
  assert.equal(pcRel.ok && pcRel.record.reservation.lifecycle.reservedQty, '0');

  await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-pc-can'),
    expectedVersion: 1,
    consumeQty: '1000',
    actorId: ACTOR_1,
    correlationId: 'cpc1',
    eventId: asReservationEventId('epc1'),
    idempotencyKey: 'ipc1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Partial dispatch',
  });
  const pcCan = await service.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-pc-can'),
    expectedVersion: 2,
    targetStatus: ReservationStatus.Cancelled,
    actorId: ACTOR_1,
    correlationId: 'cpc2',
    eventId: asReservationEventId('epc2'),
    idempotencyKey: 'ipc2',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T10:00:00.000Z',
    reason: 'Cancel remainder',
  });
  assert.equal(pcCan.ok && pcCan.record.reservation.lifecycle.status, ReservationStatus.Cancelled);
  assert.equal(pcCan.ok && pcCan.record.reservation.lifecycle.consumedQty, '1000');
  assert.equal(pcCan.ok && pcCan.record.reservation.lifecycle.releasedQty, '3000');
});

test('terminal-state protection blocks release, cancel, consume, and expire after terminal transition', async () => {
  const repo = new InMemoryReservationRepository();
  const service = new ReservationLifecycleService(repo);
  await seedReservation(repo, 'r-term', { expiresAt: '2026-12-20T08:30:00.000Z' });

  const released = await service.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-term'),
    expectedVersion: 1,
    actorId: ACTOR_1,
    correlationId: 'c1',
    eventId: asReservationEventId('e1'),
    idempotencyKey: 'k1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Released',
  });
  assert.equal(released.ok, true);

  const relAgain = await service.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-term'),
    expectedVersion: 2,
    actorId: ACTOR_1,
    correlationId: 'c2',
    eventId: asReservationEventId('e2'),
    idempotencyKey: 'k2',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T09:05:00.000Z',
    reason: 'Second release',
  });
  assertNoStockMutation(relAgain);
  assert.equal(relAgain.ok, false);
  assert.equal(relAgain.status, 'terminal_state');

  const conAfter = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-term'),
    expectedVersion: 2,
    consumeQty: '1000',
    actorId: ACTOR_1,
    correlationId: 'c3',
    eventId: asReservationEventId('e3'),
    idempotencyKey: 'k3',
    requestHash: HASH_3,
    occurredAt: '2026-12-20T09:10:00.000Z',
    reason: null,
  });
  assert.equal(conAfter.ok, false);
  assert.equal(conAfter.status, 'terminal_state');

  const expAfter = await service.expireReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-term'),
    expectedVersion: 2,
    businessTimeIso: '2026-12-20T12:00:00.000Z',
    actorId: ACTOR_1,
    correlationId: 'c4',
    eventId: asReservationEventId('e4'),
    idempotencyKey: 'k4',
    requestHash: HASH_3,
    occurredAt: '2026-12-20T12:00:00.000Z',
    reason: 'Try expire terminal',
  });
  assert.equal(expAfter.ok, false);
  assert.equal(expAfter.status, 'terminal_state');
});

test('idempotency replays identical terminal transition and rejects conflicting payload on same key', async () => {
  const repo = new InMemoryReservationRepository();
  const service = new ReservationLifecycleService(repo);
  await seedReservation(repo, 'r-idem', { requestedQty: '5000' });

  const input = {
    tenantId: TENANT_A,
    reservationId: asReservationId('r-idem'),
    expectedVersion: 1,
    actorId: ACTOR_1,
    correlationId: 'corr-idem',
    eventId: asReservationEventId('evt-idem'),
    idempotencyKey: 'idem-release-1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Cancel order',
  };
  const first = await service.releaseReservation(input);
  assert.equal(first.ok && first.status, 'transitioned');

  // Exact replay succeeds even though reservation is now Released v2!
  const replay = await service.releaseReservation(input);
  assertNoStockMutation(replay);
  assert.equal(replay.ok, true);
  assert.equal(replay.status, 'replayed');
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.record, first.ok ? first.record : null);
  assert.deepEqual(replay.event, first.ok ? first.event : null);

  // Same key + different reason (even with spoofed identical requestHash) -> conflict!
  const conflict = await service.releaseReservation({
    ...input,
    reason: 'Different reason',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.code, 'IDEMPOTENCY_CONFLICT');

  // History still has exactly 1 event
  const history = await repo.getTransitionHistory(TENANT_A, asReservationId('r-idem'));
  assert.equal(history.ok && history.data.length, 1);
});

test('multi-batch consumption requires explicit breakdown and rejects over-consumption', async () => {
  const repo = new InMemoryReservationRepository();
  const service = new ReservationLifecycleService(repo);
  await seedReservation(repo, 'r-multi', {
    allocations: [
      { allocId: 'am1', batchId: 'b1', allocatedQty: '3000' },
      { allocId: 'am2', batchId: 'b2', allocatedQty: '4000' },
    ],
  });

  // Omitting breakdown on multi-batch fails closed
  const ambiguous = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-multi'),
    expectedVersion: 1,
    consumeQty: '2000',
    actorId: ACTOR_1,
    correlationId: 'ca',
    eventId: asReservationEventId('ea'),
    idempotencyKey: 'ka',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
  });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.status, 'validation_error');

  // Exceeding single batch remaining qty fails closed
  const batchOver = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-multi'),
    expectedVersion: 1,
    consumeQty: '3500',
    batchAllocations: [{ batchId: asBatchId('b1'), quantity: '3500' }],
    actorId: ACTOR_1,
    correlationId: 'cb',
    eventId: asReservationEventId('eb'),
    idempotencyKey: 'kb',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
  });
  assert.equal(batchOver.ok, false);
  assert.equal(batchOver.status, 'validation_error');

  // Exceeding total remaining qty fails closed
  const totalOver = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-multi'),
    expectedVersion: 1,
    consumeQty: '8000',
    batchAllocations: [
      { batchId: asBatchId('b1'), quantity: '3000' },
      { batchId: asBatchId('b2'), quantity: '5000' },
    ],
    actorId: ACTOR_1,
    correlationId: 'cc',
    eventId: asReservationEventId('ec'),
    idempotencyKey: 'kc',
    requestHash: HASH_3,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
  });
  assert.equal(totalOver.ok, false);
  assert.equal(totalOver.status, 'validation_error');

  // Exact consumption of b1 closes b1 while leaving b2 Active
  const ok = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-multi'),
    expectedVersion: 1,
    consumeQty: '3000',
    batchAllocations: [{ batchId: asBatchId('b1'), quantity: '3000' }],
    actorId: ACTOR_1,
    correlationId: 'cd',
    eventId: asReservationEventId('ed'),
    idempotencyKey: 'kd',
    requestHash: HASH_3,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Ship b1',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.record.reservation.lifecycle.status, ReservationStatus.PartiallyConsumed);
  assert.equal(ok.record.reservation.allocations[0].status, ReservationAllocationStatus.Closed);
  assert.equal(ok.record.reservation.allocations[1].status, ReservationAllocationStatus.Active);
});

test('expiry boundary evaluation is exact and locked P4=TTL_OFF blocks mutating to Expired', async () => {
  const repo = new InMemoryReservationRepository();
  const service = new ReservationLifecycleService(repo);
  const noExp = await seedReservation(repo, 'r-no-exp', { expiresAt: null });
  const withExp = await seedReservation(repo, 'r-exp', { expiresAt: '2026-12-20T12:00:00.000Z' });

  // Pure evaluator boundary checks
  assert.equal(
    evaluateReservationExpiry({
      reservation: noExp.reservation,
      businessTimeIso: '2026-12-20T15:00:00.000Z',
    }).reason,
    'NO_EXPIRY_TIMESTAMP',
  );
  assert.equal(
    evaluateReservationExpiry({
      reservation: withExp.reservation,
      businessTimeIso: '2026-12-20T11:59:59.999Z',
    }).eligible,
    false,
  );
  assert.equal(
    evaluateReservationExpiry({
      reservation: withExp.reservation,
      businessTimeIso: '2026-12-20T12:00:00.000Z',
    }).eligible,
    true,
  );
  assert.equal(
    evaluateReservationExpiry({
      reservation: withExp.reservation,
      businessTimeIso: '2026-12-20T12:00:00.001Z',
    }).policyAllowsAutoExpiry,
    false,
  );

  // Service: before expiry -> not_eligible
  const early = await service.expireReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-exp'),
    expectedVersion: 1,
    businessTimeIso: '2026-12-20T11:59:59.999Z',
    actorId: ACTOR_1,
    correlationId: 'ce1',
    eventId: asReservationEventId('ee1'),
    idempotencyKey: 'ke1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T11:59:59.999Z',
    reason: null,
  });
  assertNoStockMutation(early);
  assert.equal(early.ok, false);
  assert.equal(early.status, 'not_eligible');

  // Service: at exact expiry boundary -> eligible=true, blocked fail-closed by P4 = TTL_OFF
  const blocked = await service.expireReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-exp'),
    expectedVersion: 1,
    businessTimeIso: '2026-12-20T12:00:00.000Z',
    actorId: ACTOR_1,
    correlationId: 'ce2',
    eventId: asReservationEventId('ee2'),
    idempotencyKey: 'ke2',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T12:00:00.000Z',
    reason: null,
  });
  assertNoStockMutation(blocked);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'policy_blocked');
  assert.equal(blocked.expiryEvaluation?.eligible, true);
  assert.equal(blocked.expiryEvaluation?.policyAllowsAutoExpiry, false);

  // Reservation stays Active v1 with empty history
  const read = await repo.getCommitmentById(TENANT_A, asReservationId('r-exp'));
  assert.equal(read.ok && read.data.reservation.lifecycle.status, ReservationStatus.Active);
  assert.equal(read.ok && read.data.reservation.lifecycle.version, 1);
  const hist = await repo.getTransitionHistory(TENANT_A, asReservationId('r-exp'));
  assert.equal(hist.ok && hist.data.length, 0);
});

test('cross-tenant isolation, version conflict, BigInt precision, and repository failure handling', async () => {
  const repo = new InMemoryReservationRepository();
  const service = new ReservationLifecycleService(repo);
  const bigTotal = '9007199254740995001';
  const bigPart = '9007199254740994000';
  const bigRem = '1001';
  await seedReservation(repo, 'r-big', { requestedQty: bigTotal });

  // Cross-tenant attempt returns not_found
  const cross = await service.releaseReservation({
    tenantId: TENANT_B,
    reservationId: asReservationId('r-big'),
    expectedVersion: 1,
    actorId: ACTOR_1,
    correlationId: 'cx',
    eventId: asReservationEventId('ex'),
    idempotencyKey: 'kx',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Cross tenant',
  });
  assert.equal(cross.ok, false);
  assert.equal(cross.status, 'not_found');

  // BigInt partial consume
  const p = await service.consumeReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-big'),
    expectedVersion: 1,
    consumeQty: bigPart,
    actorId: ACTOR_1,
    correlationId: 'cb1',
    eventId: asReservationEventId('eb1'),
    idempotencyKey: 'kb1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
  });
  assert.equal(p.ok, true);
  assert.equal(p.record.reservation.lifecycle.reservedQty, bigRem);
  assert.equal(p.record.reservation.lifecycle.consumedQty, bigPart);

  // Stale expectedVersion -> VERSION_CONFLICT
  const stale = await service.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-big'),
    expectedVersion: 1,
    actorId: ACTOR_1,
    correlationId: 'cstale',
    eventId: asReservationEventId('estale'),
    idempotencyKey: 'kstale',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T10:00:00.000Z',
    reason: 'Stale version',
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 'conflict');
  assert.equal(stale.code, 'VERSION_CONFLICT');

  // Repository failure returns clean repository_error
  const failingRepo: ReservationRepository = {
    createCommitment: async () => { throw new Error('Simulated DB down'); },
    getCommitmentById: async () => { throw new Error('Simulated DB down'); },
    listCommitmentsByProduct: async () => { throw new Error('Simulated DB down'); },
    getTransitionByIdempotencyKey: async () => { throw new Error('Simulated DB down'); },
    applyLifecycleTransition: async () => { throw new Error('Simulated DB down'); },
    getTransitionHistory: async () => { throw new Error('Simulated DB down'); },
  };
  const failService = new ReservationLifecycleService(failingRepo);
  const failed = await failService.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('r-big'),
    expectedVersion: 1,
    actorId: ACTOR_1,
    correlationId: 'cfail',
    eventId: asReservationEventId('efail'),
    idempotencyKey: 'kfail',
    requestHash: HASH_3,
    occurredAt: '2026-12-20T10:00:00.000Z',
    reason: 'Will fail',
  });
  assertNoStockMutation(failed);
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 'repository_error');
  assert.equal(failed.code, 'REPOSITORY_FAILURE');
});
