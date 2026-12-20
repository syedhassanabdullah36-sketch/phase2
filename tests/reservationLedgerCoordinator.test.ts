import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ActorKind,
  asBatchId,
  asProductId,
  asUnitId,
  BatchLifecycleStatus,
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  type AuthPrincipal,
  type BatchId,
  type BatchProjectionCompleteness,
  type ProductBatchRecord,
  type ProductId,
  type ProductRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import {
  asOrderReferenceId,
  asReservationAllocationId,
  asReservationEventId,
  asReservationId,
  ReservationAllocationStatus,
  ReservationStatus,
} from '../src/shared/inventoryReservation.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { InMemoryReservationRepository } from '../server/modules/core-distribution/inventory/inMemoryReservationRepository.ts';
import {
  InMemoryReservationLedgerReferenceStore,
  ReservationLedgerCoordinator,
  type ReservationProjectionTrustEvidence,
} from '../server/modules/core-distribution/inventory/reservationLedgerCoordinator.ts';
import { ReservationLifecycleService } from '../server/modules/core-distribution/inventory/reservationLifecycleService.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
  type LedgerBatchPolicyResolver,
} from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = asProductId('prod-coord-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('bat-c1');
const BATCH_2 = asBatchId('bat-c2');
const ACTOR = 'user-dispatch';
const HASH_1 = 'a'.repeat(64);
const HASH_2 = 'b'.repeat(64);
const HASH_3 = 'c'.repeat(64);

const COMPLETE_PROJECTION: BatchProjectionCompleteness = {
  status: 'complete',
  isComplete: true,
  unprojectedCommittedBatches: [],
  missingProjectionCount: 0,
  orphanedLedgerBatchIds: [],
};

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: ACTOR,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['warehouse_manager'],
    permissions: Object.values(INVENTORY_PERMISSIONS),
    ...overrides,
  };
}

function makeProduct(tenantId: TenantId, id: ProductId): ProductRecord {
  return {
    id,
    tenantId,
    sku: `SKU-${id}`,
    nameEn: `Product ${id}`,
    nameUr: `پروڈکٹ ${id}`,
    description: null,
    classification: ProductClassification.CoreGoods,
    lifecycleStatus: ProductLifecycleStatus.Active,
    brandId: null,
    categoryId: null,
    principalId: null,
    supplierId: null,
    version: 1,
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: '2026-12-20T08:00:00.000Z',
    createdBy: 'seed',
    updatedBy: 'seed',
    deactivatedAt: null,
    deactivationReason: null,
  };
}

function makeBatch(id: BatchId, batchNumber: string): ProductBatchRecord {
  return {
    identity: {
      id,
      tenantId: TENANT_A,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      batchNumber,
      normalizedBatchNumber: batchNumber.toUpperCase(),
      supplierBatchRef: null,
      supplierId: null,
      manufacturingDate: '2026-01-01',
      expiryDate: '2027-06-01',
    },
    lifecycle: {
      status: BatchLifecycleStatus.Active,
      statusReason: null,
      firstReceivedAt: null,
      version: 1,
      updatedAt: '2026-12-20T08:00:00.000Z',
      updatedBy: 'seed',
    },
    createdAt: '2026-12-20T08:00:00.000Z',
    createdBy: 'seed',
  };
}

async function setupEnv(options: { receiptQtyB1?: string; receiptQtyB2?: string } = {}) {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const batchRepo = new InMemoryProductBatchRepository({
    policyResolver: () => ({ expiryTrackingRequired: true }),
  });
  const reservationRepo = new InMemoryReservationRepository();
  const refStore = new InMemoryReservationLedgerReferenceStore();
  const lifecycleService = new ReservationLifecycleService(reservationRepo);

  await batchRepo.registerBatch(makeBatch(BATCH_1, 'LOT-C1'));
  await batchRepo.registerBatch(makeBatch(BATCH_2, 'LOT-C2'));

  const baseUnitResolver: LedgerBaseUnitResolver = {
    resolveProductBaseUnit: async (tenantId, productId, baseUnitId) => {
      if (tenantId !== TENANT_A || productId !== PROD_1 || baseUnitId !== UNIT_EA) return null;
      return {
        tenantId,
        productId,
        baseUnitId: UNIT_EA,
        source: 'product_master',
      } satisfies TrustedProductBaseUnitRef;
    },
  };
  const batchPolicyResolver: LedgerBatchPolicyResolver = {
    resolveBatchPolicy: async () => ({
      batchTrackingEnabled: true,
      expiryTrackingRequired: true,
    }),
  };

  let txSeq = 0;
  let mvSeq = 0;
  let postSeq = 0;
  const stockLedgerService = new StockLedgerService({
    repository: ledgerRepo,
    baseUnitResolver,
    batchRepository: batchRepo,
    batchPolicyResolver,
    productRepository: {
      getById: async (t, p) => (t === TENANT_A && p === PROD_1 ? makeProduct(t, p) : null),
    },
    clock: () => '2026-12-20T08:00:00.000Z',
    generateTransactionId: () => `tx-${++txSeq}` as never,
    generateMovementId: () => `mv-${++mvSeq}` as never,
    generatePostingId: () => `post-${++postSeq}` as never,
  });

  // Seed initial physical stock in ledger
  const q1 = options.receiptQtyB1 ?? '10000';
  const q2 = options.receiptQtyB2 ?? '5000';
  const totalReceipt = (BigInt(q1) + BigInt(q2)).toString();
  const seedAllocs = [
    { batchId: BATCH_1, quantity: q1 },
    { batchId: BATCH_2, quantity: q2 },
  ].filter((a) => BigInt(a.quantity) > 0n);
  await stockLedgerService.postReceipt(
    {
      principal: makePrincipal(),
      targetTenantId: TENANT_A,
      idempotencyKey: 'seed-receipt',
      correlationId: 'seed-corr',
      occurredAt: '2026-12-20T08:00:00.000Z',
    },
    {
      referenceType: InventoryReferenceType.Grn,
      referenceId: 'po-seed',
      reason: 'Seed stock',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: totalReceipt,
          bucket: StockBucket.Available,
          batchAllocations: seedAllocs,
        },
      ],
    },
  );

  return { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService };
}

async function seedReservation(
  reservationRepo: InMemoryReservationRepository,
  id: string,
  allocations: Array<{ allocId: string; batchId: BatchId; allocatedQty: string }>,
) {
  const total = allocations.reduce((sum, a) => sum + BigInt(a.allocatedQty), 0n).toString();
  const created = await reservationRepo.createCommitment({
    tenantId: TENANT_A,
    reservation: {
      identity: {
        id: asReservationId(id),
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        referenceType: InventoryReferenceType.Order,
        referenceId: asOrderReferenceId(`ord-${id}`),
        referenceLineId: 'line-1',
      },
      lifecycle: {
        status: ReservationStatus.Active,
        requestedQty: total,
        reservedQty: total,
        consumedQty: '0',
        releasedQty: '0',
        expiresAt: null,
        version: 1,
        updatedAt: '2026-12-20T08:05:00.000Z',
        updatedBy: ACTOR,
        lastReason: 'Confirmed',
      },
      allocations: allocations.map((a) => ({
        identity: {
          id: asReservationAllocationId(a.allocId),
          reservationId: asReservationId(id),
          tenantId: TENANT_A,
          productId: PROD_1,
          batchId: a.batchId,
          baseUnitId: UNIT_EA,
        },
        allocatedQty: a.allocatedQty,
        consumedQty: '0',
        releasedQty: '0',
        status: ReservationAllocationStatus.Active,
        version: 1,
      })),
      createdAt: '2026-12-20T08:05:00.000Z',
      createdBy: ACTOR,
    },
    idempotency: {
      tenantId: TENANT_A,
      operation: 'create',
      idempotencyKey: `create-${id}`,
      requestHash: HASH_1,
    },
    planReference: null,
  });
  assert.equal(created.ok, true);
}

const FRESH_TRUST: ReservationProjectionTrustEvidence = {
  projectionCompleteness: COMPLETE_PROJECTION,
  batchFreshness: [
    { batchId: BATCH_1, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '1' },
    { batchId: BATCH_2, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '1' },
  ],
};

test('default mode fails closed with blocked_no_atomic_transaction and mutates ZERO stock or reservations', async () => {
  const { ledgerRepo, reservationRepo, lifecycleService, stockLedgerService } = await setupEnv();
  await seedReservation(reservationRepo, 'res-default', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '4000' },
  ]);

  const coordinator = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
  });
  const res = await coordinator.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-default'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-1',
    eventId: asReservationEventId('evt-1'),
    idempotencyKey: 'idem-1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Dispatch',
    consumeQty: '4000',
    projectionTrust: FRESH_TRUST,
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, 'blocked_no_atomic_transaction');
  assert.equal(res.code, 'SHARED_TRANSACTION_UNAVAILABLE');
  assert.equal(res.ledgerPosted, false);
  assert.equal(res.reservationConsumed, false);
  assert.equal(res.stockMutated, false);
  assert.equal(res.atomicityGuaranteed, false);
  assert.equal(res.isProductionSafe, false);
  assert.ok(res.missingInfrastructure.length >= 3);

  // Confirm ZERO issue movements posted and reservation untouched
  const mvs = await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  assert.equal(mvs.length, 1); // seed receipt only
  const stored = await reservationRepo.getCommitmentById(TENANT_A, asReservationId('res-default'));
  assert.equal(stored.ok && stored.data.reservation.lifecycle.status, ReservationStatus.Active);
});

test('local non-atomic coordination: partial + full consumption, replay, conflict, and exact ledger totals', async () => {
  const { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService } =
    await setupEnv();
  await seedReservation(reservationRepo, 'res-ok', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '6000' },
  ]);

  const coordinator = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });

  const partialInput = {
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-ok'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-p1',
    eventId: asReservationEventId('evt-p1'),
    idempotencyKey: 'idem-p1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Partial dispatch',
    consumeQty: '2500',
    projectionTrust: FRESH_TRUST,
  };
  const r1 = await coordinator.coordinateConsumption(partialInput);
  assert.equal(r1.ok, true);
  assert.equal(r1.status, 'coordinated');
  assert.equal(r1.atomicityGuaranteed, false);
  assert.equal(r1.isProductionSafe, false);
  assert.equal(r1.reservation.reservation.lifecycle.status, ReservationStatus.PartiallyConsumed);
  assert.equal(r1.reservation.reservation.lifecycle.reservedQty, '3500');
  assert.equal(r1.link.status, 'completed');

  // Exact replay returns original outcome with ZERO duplicate movements
  const replay = await coordinator.coordinateConsumption(partialInput);
  assert.equal(replay.ok, true);
  assert.equal(replay.status, 'replayed');
  assert.equal(replay.replayed, true);
  assert.equal(replay.ledgerReplayed, true);
  assert.equal(replay.ledgerTransactionId, r1.ledgerTransactionId);

  // Conflicting payload on same key fails closed
  const conflict = await coordinator.coordinateConsumption({
    ...partialInput,
    consumeQty: '3000',
    requestHash: HASH_2,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.code, 'IDEMPOTENCY_CONFLICT');

  // Remaining full consumption
  const r2 = await coordinator.coordinateConsumption({
    ...partialInput,
    expectedVersion: 2,
    consumeQty: '3500',
    correlationId: 'corr-p2',
    eventId: asReservationEventId('evt-p2'),
    idempotencyKey: 'idem-p2',
    requestHash: HASH_3,
    occurredAt: '2026-12-20T10:00:00.000Z',
    reason: 'Final dispatch',
    projectionTrust: {
      projectionCompleteness: COMPLETE_PROJECTION,
      batchFreshness: [
        { batchId: BATCH_1, lastProcessedSequence: '2', latestAuthoritativeBatchSequence: '2' },
        { batchId: BATCH_2, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '1' },
      ],
    },
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.reservation.reservation.lifecycle.status, ReservationStatus.Consumed);
  assert.equal(r2.reservation.reservation.lifecycle.reservedQty, '0');

  const mvs = await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  assert.equal(mvs.length, 3); // 1 seed receipt + 2 issues (no duplicate!)
  assert.equal(mvs[1].quantity, '2500');
  assert.equal(mvs[2].quantity, '3500');
});

test('partial failure after ledger posting recovers on retry WITHOUT creating duplicate ledger movements', async () => {
  const { ledgerRepo, batchRepo, reservationRepo, refStore, stockLedgerService } = await setupEnv();
  await seedReservation(reservationRepo, 'res-recover', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '5000' },
  ]);

  let failOnce = true;
  const realLifecycle = new ReservationLifecycleService(reservationRepo);
  const flakyLifecycle = {
    consumeReservation: async (input: Parameters<ReservationLifecycleService['consumeReservation']>[0]) => {
      if (failOnce) {
        failOnce = false;
        return {
          ok: false as const,
          status: 'repository_error' as const,
          code: 'SIMULATED_OUTAGE',
          message: 'Transient reservation store failure after ledger commit.',
          isInventoryLedgerPosting: false as const,
          stockMutated: false as const,
        };
      }
      return realLifecycle.consumeReservation(input);
    },
  } as unknown as ReservationLifecycleService;

  const coordinator = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService: flakyLifecycle,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });

  const req = {
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-recover'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-rec',
    eventId: asReservationEventId('evt-rec'),
    idempotencyKey: 'idem-rec',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Dispatch',
    consumeQty: '5000',
    projectionTrust: FRESH_TRUST,
  };

  // Attempt 1: ledger posts, reservation fails -> reconciliation_required (NEVER falsely consumed!)
  const attempt1 = await coordinator.coordinateConsumption(req);
  assert.equal(attempt1.ok, false);
  assert.equal(attempt1.status, 'partial_failure_reconciliation_required');
  assert.equal(attempt1.ledgerPosted, true);
  assert.equal(attempt1.reservationConsumed, false);
  assert.equal(attempt1.reconciliationRequired, true);
  assert.equal(attempt1.duplicatePostingPrevented, true);

  const storedAfterFail = await reservationRepo.getCommitmentById(TENANT_A, asReservationId('res-recover'));
  assert.equal(storedAfterFail.ok && storedAfterFail.data.reservation.lifecycle.status, ReservationStatus.Active);

  // Attempt 2: resumes strictly at reservation step using stored verified ledger link
  const attempt2 = await coordinator.coordinateConsumption(req);
  assert.equal(attempt2.ok, true);
  assert.equal(attempt2.ledgerReplayed, true);
  assert.equal(attempt2.duplicatePostingPrevented, true);
  assert.equal(attempt2.ledgerTransactionId, attempt1.ledgerTransactionId);
  assert.equal(attempt2.reservation.reservation.lifecycle.status, ReservationStatus.Consumed);

  // CRITICAL: Ledger has EXACTLY 1 receipt + 1 issue (ZERO duplicate movement!)
  const mvs = await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  assert.equal(mvs.length, 2);
});

test('ledger rejection (insufficient stock / AI actor denied) leaves reservation completely untouched', async () => {
  const { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService } =
    await setupEnv({ receiptQtyB1: '1000', receiptQtyB2: '0' });
  // Reservation exceeds real physical ledger stock (1000)
  await seedReservation(reservationRepo, 'res-rej', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '5000' },
  ]);

  const coordinator = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });

  const rejected = await coordinator.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-rej'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-rej',
    eventId: asReservationEventId('evt-rej'),
    idempotencyKey: 'idem-rej',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Too big',
    consumeQty: '5000',
    projectionTrust: FRESH_TRUST,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 'ledger_rejected');
  assert.equal(rejected.ledgerPosted, false);
  assert.equal(rejected.reservationConsumed, false);
  assert.equal(rejected.stockMutated, false);

  const stored = await reservationRepo.getCommitmentById(TENANT_A, asReservationId('res-rej'));
  assert.equal(stored.ok && stored.data.reservation.lifecycle.status, ReservationStatus.Active);
  assert.equal(stored.ok && stored.data.reservation.lifecycle.version, 1);

  const mvs = await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  assert.equal(mvs.length, 1);
});

test('trust gates, version conflicts, tenant/batch mismatches, and BigInt precision fail safely with zero stock mutation', async () => {
  const bigQty = '9007199254740995001';
  const { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService } =
    await setupEnv({ receiptQtyB1: bigQty, receiptQtyB2: '0' });
  await seedReservation(reservationRepo, 'res-big', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: bigQty },
  ]);

  const coordinator = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });

  // Incomplete projection
  const inc = await coordinator.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-big'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'c1',
    eventId: asReservationEventId('e1'),
    idempotencyKey: 'k1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
    consumeQty: bigQty,
    projectionTrust: {
      projectionCompleteness: {
        status: 'incomplete_missing_projection',
        isComplete: false,
        unprojectedCommittedBatches: [],
        missingProjectionCount: 1,
        orphanedLedgerBatchIds: [],
      },
      batchFreshness: FRESH_TRUST.batchFreshness,
    },
  });
  assert.equal(inc.ok, false);
  assert.equal(inc.status, 'incomplete_projection');

  // Stale projection sequence
  const stale = await coordinator.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-big'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'c2',
    eventId: asReservationEventId('e2'),
    idempotencyKey: 'k2',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
    consumeQty: bigQty,
    projectionTrust: {
      projectionCompleteness: COMPLETE_PROJECTION,
      batchFreshness: [
        { batchId: BATCH_1, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '2' },
      ],
    },
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.status, 'stale_projection');

  // Cross-tenant lookup
  const cross = await coordinator.coordinateConsumption({
    principal: makePrincipal({ tenantId: TENANT_B }),
    tenantId: TENANT_B,
    reservationId: asReservationId('res-big'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'c3',
    eventId: asReservationEventId('e3'),
    idempotencyKey: 'k3',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
    consumeQty: bigQty,
    projectionTrust: FRESH_TRUST,
  });
  assert.equal(cross.ok, false);
  assert.equal(cross.status, 'not_found');

  // Batch mismatch
  const badBatch = await coordinator.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-big'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'c4',
    eventId: asReservationEventId('e4'),
    idempotencyKey: 'k4',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
    consumeQty: bigQty,
    batchAllocations: [{ batchId: BATCH_2, quantity: bigQty }],
    projectionTrust: FRESH_TRUST,
  });
  assert.equal(badBatch.ok, false);
  assert.equal(badBatch.status, 'validation_error');

  // Version conflict
  const badVer = await coordinator.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-big'),
    expectedVersion: 9,
    actorId: ACTOR,
    correlationId: 'c5',
    eventId: asReservationEventId('e5'),
    idempotencyKey: 'k5',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: null,
    consumeQty: bigQty,
    projectionTrust: FRESH_TRUST,
  });
  assert.equal(badVer.ok, false);
  assert.equal(badVer.status, 'conflict');

  // Confirm ZERO issue posted during all 5 failed attempts
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 1);

  // Now valid BigInt > Number.MAX_SAFE_INTEGER consumption succeeds cleanly
  const bigOk = await coordinator.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-big'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'c6',
    eventId: asReservationEventId('e6'),
    idempotencyKey: 'k6',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'BigInt dispatch',
    consumeQty: bigQty,
    projectionTrust: FRESH_TRUST,
  });
  assert.equal(bigOk.ok, true);
  assert.equal(bigOk.reservation.reservation.lifecycle.consumedQty, bigQty);
  assert.equal(bigOk.reservation.reservation.lifecycle.reservedQty, '0');
  const mvs = await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  assert.equal(mvs.length, 2);
  assert.equal(mvs[1].quantity, bigQty);
});

test('I3 HIGH-02: default-strategy retry on already-posted link reports ledgerPosted=true without reposting', async () => {
  const { ledgerRepo, batchRepo, reservationRepo, refStore, stockLedgerService } = await setupEnv();
  await seedReservation(reservationRepo, 'res-i3-h2', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '4000' },
  ]);

  let failOnce = true;
  const realLc = new ReservationLifecycleService(reservationRepo);
  const flakyLc = {
    consumeReservation: async (input: Parameters<ReservationLifecycleService['consumeReservation']>[0]) => {
      if (failOnce) {
        failOnce = false;
        return {
          ok: false as const,
          status: 'repository_error' as const,
          code: 'SIMULATED_OUTAGE',
          message: 'Store failed post-ledger.',
          isInventoryLedgerPosting: false as const,
          stockMutated: false as const,
        };
      }
      return realLc.consumeReservation(input);
    },
  } as unknown as ReservationLifecycleService;

  const localCoord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService: flakyLc,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  const req = {
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-i3-h2'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-i3-h2',
    eventId: asReservationEventId('evt-i3-h2'),
    idempotencyKey: 'idem-i3-h2',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Dispatch',
    consumeQty: '4000',
    projectionTrust: FRESH_TRUST,
  };
  const first = await localCoord.coordinateConsumption(req);
  assert.equal(first.ok, false);
  assert.equal(first.status, 'partial_failure_reconciliation_required');
  assert.equal(first.ledgerPosted, true);

  // Default strategy MUST report ledgerPosted=true & reconciliationRequired=true (never false!)
  const defaultCoord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService: realLc,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
  });
  const defaultRetry = await defaultCoord.coordinateConsumption(req);
  assert.equal(defaultRetry.ok, false);
  assert.equal(defaultRetry.status, 'partial_failure_reconciliation_required');
  assert.equal(defaultRetry.ledgerPosted, true);
  assert.equal(defaultRetry.reconciliationRequired, true);
  assert.equal(defaultRetry.duplicatePostingPrevented, true);
  assert.equal(defaultRetry.ledgerTransactionId, first.ledgerTransactionId);
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 2);

  // Local recovery completes cleanly with zero duplicate movement
  const recovered = await localCoord.coordinateConsumption(req);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.ledgerReplayed, true);
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 2);
});

test('I3 MEDIUM-01: consumption rejects expired batch and missing/unavailable batch expiry without posting stock', async () => {
  const { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService } =
    await setupEnv();
  await seedReservation(reservationRepo, 'res-i3-m1', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '3000' },
  ]);

  // Missing batchRepository fails closed
  const noBatchCoord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  const baseReq = {
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-i3-m1'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-i3-m1',
    eventId: asReservationEventId('evt-i3-m1'),
    idempotencyKey: 'idem-i3-m1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Dispatch',
    consumeQty: '3000',
    projectionTrust: FRESH_TRUST,
  };
  const missingRepoRes = await noBatchCoord.coordinateConsumption(baseReq);
  assert.equal(missingRepoRes.ok, false);
  assert.equal(missingRepoRes.status, 'validation_error');
  assert.equal(missingRepoRes.code, 'BATCH_EXPIRY_UNVERIFIABLE');
  assert.equal(missingRepoRes.stockMutated, false);

  // Expired batch (BATCH_1 expiryDate is 2027-06-01) fails closed when business date is 2027-06-02
  const coord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  const expiredRes = await coord.coordinateConsumption({
    ...baseReq,
    occurredAt: '2027-06-02T09:00:00.000Z',
    businessDate: '2027-06-02',
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.status, 'validation_error');
  assert.equal(expiredRes.code, 'BATCH_EXPIRED');
  assert.equal(expiredRes.stockMutated, false);

  // Invalid/null expiry date fails closed
  const nullExpiryCoord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: {
      getBatchById: async (t, b) => {
        const rec = await batchRepo.getBatchById(t, b);
        if (!rec) return null;
        return { ...rec, identity: { ...rec.identity, expiryDate: null } };
      },
    },
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  const nullExpRes = await nullExpiryCoord.coordinateConsumption(baseReq);
  assert.equal(nullExpRes.ok, false);
  assert.equal(nullExpRes.code, 'BATCH_EXPIRY_UNVERIFIABLE');
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 1);

  // Unexpired (exact expiry date boundary 2027-06-01 under ExpiryBoundaryPolicy.After) succeeds
  const validRes = await coord.coordinateConsumption({
    ...baseReq,
    occurredAt: '2027-06-01T09:00:00.000Z',
    businessDate: '2027-06-01',
  });
  assert.equal(validRes.ok, true);
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 2);
});

test('I3 MEDIUM-02: authorization and same-principal check run BEFORE returning replay records', async () => {
  const { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService } =
    await setupEnv();
  await seedReservation(reservationRepo, 'res-i3-m2', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '2000' },
  ]);

  const coord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  const req = {
    principal: makePrincipal({ actorId: 'user-owner' }),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-i3-m2'),
    expectedVersion: 1,
    actorId: 'user-owner',
    correlationId: 'corr-i3-m2',
    eventId: asReservationEventId('evt-i3-m2'),
    idempotencyKey: 'idem-i3-m2',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Dispatch',
    consumeQty: '2000',
    projectionTrust: FRESH_TRUST,
  };
  const first = await coord.coordinateConsumption(req);
  assert.equal(first.ok, true);

  // Original authorized principal replays cleanly
  const replayOk = await coord.coordinateConsumption(req);
  assert.equal(replayOk.ok, true);
  assert.equal(replayOk.status, 'replayed');

  // Unauthenticated (null principal) denied
  const nullAuth = await coord.coordinateConsumption({ ...req, principal: null });
  assert.equal(nullAuth.ok, false);
  assert.equal(nullAuth.status, 'unauthorized');
  assert.equal(nullAuth.code, 'AUTHENTICATION_REQUIRED');

  // Same tenant, DIFFERENT authorized principal denied (no protected record disclosure)
  const diffPrincipal = await coord.coordinateConsumption({
    ...req,
    principal: makePrincipal({ actorId: 'user-other' }),
  });
  assert.equal(diffPrincipal.ok, false);
  assert.equal(diffPrincipal.status, 'unauthorized');
  assert.equal(diffPrincipal.code, 'PRINCIPAL_MISMATCH');

  // Different tenant principal on TENANT_A denied
  const crossTenantPrincipal = await coord.coordinateConsumption({
    ...req,
    principal: makePrincipal({ actorId: 'user-owner', tenantId: TENANT_B }),
  });
  assert.equal(crossTenantPrincipal.ok, false);
  assert.equal(crossTenantPrincipal.status, 'unauthorized');
  assert.equal(crossTenantPrincipal.code, 'AUTHORIZATION_DENIED');

  // AI actor denied before replay lookup
  const aiReplay = await coord.coordinateConsumption({
    ...req,
    principal: makePrincipal({ actorId: 'user-owner', actorKind: ActorKind.AiAgent }),
  });
  assert.equal(aiReplay.ok, false);
  assert.equal(aiReplay.status, 'unauthorized');
});

test('I3 MEDIUM-03: coordinator rejects stale caller-supplied freshness against authoritative ledger', async () => {
  const { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService } =
    await setupEnv();
  await seedReservation(reservationRepo, 'res-i3-m3', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '2000' },
  ]);

  // Advance BATCH_1 authoritative ledger sequence from '1' to '2' via an unrelated issue
  await stockLedgerService.postIssue(
    {
      principal: makePrincipal(),
      targetTenantId: TENANT_A,
      idempotencyKey: 'advance-seq-2',
      correlationId: 'corr-seq-2',
      occurredAt: '2026-12-20T08:30:00.000Z',
    },
    {
      referenceType: InventoryReferenceType.Order,
      referenceId: 'ord-other',
      reason: 'Advance sequence',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '1000',
          bucket: StockBucket.Available,
          batchAllocations: [{ batchId: BATCH_1, quantity: '1000' }],
        },
      ],
    },
  );

  const coord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  // Caller falsely claims sequence '1' when real ledger sequence is '2' -> MUST fail closed!
  const staleRes = await coord.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-i3-m3'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-stale-i3',
    eventId: asReservationEventId('evt-stale-i3'),
    idempotencyKey: 'idem-stale-i3',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Stale claim',
    consumeQty: '2000',
    projectionTrust: FRESH_TRUST,
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.status, 'stale_projection');
  assert.equal(staleRes.code, 'STALE_AUTHORITATIVE_LEDGER_SEQUENCE');
  assert.equal(staleRes.stockMutated, false);
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 2);
});
