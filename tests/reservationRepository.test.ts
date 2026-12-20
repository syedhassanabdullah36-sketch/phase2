import assert from 'node:assert/strict';
import test from 'node:test';

import {
  asBatchId,
  BatchLifecycleStatus,
  type BatchProjectionCompleteness,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  InventoryReferenceType,
  type InventoryTransactionId,
  type StockMovementId,
} from '../src/shared/inventory.ts';
import {
  asOrderReferenceId,
  asReservationAllocationId,
  asReservationId,
  ReservationAllocationStatus,
  ReservationStatus,
  type ReservationIdempotencyMeta,
  type ReservationRecord,
} from '../src/shared/inventoryReservation.ts';
import type { ActorId, TenantId } from '../src/shared/security.ts';
import {
  BATCH_PROJECTION_NAME,
  BATCH_PROJECTION_SCHEMA_VERSION,
} from '../server/modules/core-distribution/inventory/batchProjectionRepository.ts';
import { InMemoryReservationRepository } from '../server/modules/core-distribution/inventory/inMemoryReservationRepository.ts';
import { planReservationAllocation } from '../server/modules/core-distribution/inventory/reservationAllocation.ts';
import type {
  CreateReservationCommitmentInput,
  ReservationPlanReference,
} from '../server/modules/core-distribution/inventory/reservationRepository.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const PRODUCT_1 = 'prod-oil-1' as ProductId;
const PRODUCT_2 = 'prod-oil-2' as ProductId;
const UNIT_BTL = 'unit-bottle' as UnitId;
const ACTOR_1 = 'actor-ops-1' as ActorId;

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const PLAN_DIGEST_1 = 'c'.repeat(64);

const DEFAULT_PLAN_REF: ReservationPlanReference = {
  planDigest: PLAN_DIGEST_1,
  businessDate: '2026-12-20',
  effectiveExpiryCutoffDate: '2027-01-19',
  planAuthorizesExecution: false,
};

function makeReservation(
  id: string,
  options: {
    tenantId?: TenantId;
    productId?: ProductId;
    baseUnitId?: UnitId;
    requestedQty?: string;
    reservedQty?: string;
    consumedQty?: string;
    releasedQty?: string;
    status?: ReservationStatus;
    version?: number;
    createdAt?: string;
    allocations?: Array<{
      allocId: string;
      batchId: string;
      allocatedQty: string;
      consumedQty?: string;
      releasedQty?: string;
      status?: ReservationAllocationStatus;
      version?: number;
      tenantId?: TenantId;
      productId?: ProductId;
    }>;
  } = {},
): ReservationRecord {
  const tenantId = options.tenantId ?? TENANT_A;
  const productId = options.productId ?? PRODUCT_1;
  const baseUnitId = options.baseUnitId ?? UNIT_BTL;
  const allocations = options.allocations ?? [
    { allocId: `${id}-a1`, batchId: 'batch-1', allocatedQty: options.requestedQty ?? '5000' },
  ];
  const allocSum = allocations.reduce((sum, a) => sum + BigInt(a.allocatedQty), 0n).toString();
  const createdAt = options.createdAt ?? '2026-12-20T08:00:00.000Z';

  return {
    identity: {
      id: asReservationId(id),
      tenantId,
      productId,
      baseUnitId,
      referenceType: InventoryReferenceType.Order,
      referenceId: asOrderReferenceId(`ord-${id}`),
      referenceLineId: 'line-1',
    },
    lifecycle: {
      status: options.status ?? ReservationStatus.Active,
      requestedQty: options.requestedQty ?? allocSum,
      reservedQty: options.reservedQty ?? options.requestedQty ?? allocSum,
      consumedQty: options.consumedQty ?? '0',
      releasedQty: options.releasedQty ?? '0',
      expiresAt: null,
      version: options.version ?? 1,
      updatedAt: createdAt,
      updatedBy: ACTOR_1,
      lastReason: 'Order confirmed',
    },
    allocations: allocations.map((a) => ({
      identity: {
        id: asReservationAllocationId(a.allocId),
        reservationId: asReservationId(id),
        tenantId: a.tenantId ?? tenantId,
        productId: a.productId ?? productId,
        batchId: asBatchId(a.batchId),
        baseUnitId,
      },
      allocatedQty: a.allocatedQty,
      consumedQty: a.consumedQty ?? '0',
      releasedQty: a.releasedQty ?? '0',
      status: a.status ?? ReservationAllocationStatus.Active,
      version: a.version ?? 1,
    })),
    createdAt,
    createdBy: ACTOR_1,
  };
}

function makeIdempotency(
  key: string,
  options: {
    tenantId?: TenantId;
    operation?: ReservationIdempotencyMeta['operation'];
    requestHash?: string;
  } = {},
): ReservationIdempotencyMeta {
  return {
    tenantId: options.tenantId ?? TENANT_A,
    operation: options.operation ?? 'create',
    idempotencyKey: key,
    requestHash: options.requestHash ?? HASH_A,
  };
}

function makeInput(
  id: string,
  key: string,
  overrides: {
    tenantId?: TenantId;
    reservation?: ReservationRecord;
    idempotency?: ReservationIdempotencyMeta;
    planReference?: ReservationPlanReference | null;
  } = {},
): CreateReservationCommitmentInput {
  const tenantId = overrides.tenantId ?? TENANT_A;
  return {
    tenantId,
    reservation: overrides.reservation ?? makeReservation(id, { tenantId }),
    idempotency: overrides.idempotency ?? makeIdempotency(key, { tenantId }),
    planReference: overrides.planReference === undefined ? DEFAULT_PLAN_REF : overrides.planReference,
  };
}

test('create, retrieve, and repeated identical idempotent create replay the original record', async () => {
  const repo = new InMemoryReservationRepository();
  assert.equal(repo.isNonProductionAdapter, true);

  const input = makeInput('res-1', 'idem-res-1');
  const first = await repo.createCommitment(input);
  assert.equal(first.ok, true);
  assert.equal(first.status, 'created');
  assert.equal(first.replayed, false);
  assert.equal(first.record.isInventoryLedgerPosting, false);
  assert.equal(first.record.planReference?.planAuthorizesExecution, false);
  assert.equal(first.record.reservation.identity.id, asReservationId('res-1'));

  const replay = await repo.createCommitment(input);
  assert.equal(replay.ok, true);
  assert.equal(replay.status, 'replayed');
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.record, first.record);

  const read = await repo.getCommitmentById(TENANT_A, asReservationId('res-1'));
  assert.equal(read.ok, true);
  assert.equal(read.status, 'found');
  assert.deepEqual(read.data, first.record);
});

test('same idempotency key with different requestHash or spoofed same hash with different payload returns conflict', async () => {
  const repo = new InMemoryReservationRepository();
  const first = await repo.createCommitment(makeInput('res-1', 'idem-shared'));
  assert.equal(first.ok, true);

  // Different requestHash
  const diffHash = await repo.createCommitment(
    makeInput('res-2', 'idem-shared', {
      idempotency: makeIdempotency('idem-shared', { requestHash: HASH_B }),
    }),
  );
  assert.equal(diffHash.ok, false);
  assert.equal(diffHash.status, 'conflict');
  assert.equal(diffHash.code, 'IDEMPOTENCY_CONFLICT');

  // Same requestHash (spoofed/stale) but modified quantity
  const spoofedHash = await repo.createCommitment(
    makeInput('res-1', 'idem-shared', {
      reservation: makeReservation('res-1', { requestedQty: '9000' }),
      idempotency: makeIdempotency('idem-shared', { requestHash: HASH_A }),
    }),
  );
  assert.equal(spoofedHash.ok, false);
  assert.equal(spoofedHash.status, 'conflict');
  assert.equal(spoofedHash.code, 'IDEMPOTENCY_CONFLICT');

  // Original record stays intact
  const read = await repo.getCommitmentById(TENANT_A, asReservationId('res-1'));
  assert.equal(read.ok, true);
  assert.equal(read.data.reservation.lifecycle.requestedQty, '5000');
});

test('different idempotency keys with duplicate reservation ID returns DUPLICATE_RESERVATION_ID without overwriting', async () => {
  const repo = new InMemoryReservationRepository();
  const first = await repo.createCommitment(
    makeInput('res-dup', 'idem-1', {
      reservation: makeReservation('res-dup', { requestedQty: '3000' }),
    }),
  );
  assert.equal(first.ok, true);

  const second = await repo.createCommitment(
    makeInput('res-dup', 'idem-2', {
      reservation: makeReservation('res-dup', { requestedQty: '9999' }),
      idempotency: makeIdempotency('idem-2', { requestHash: HASH_B }),
    }),
  );
  assert.equal(second.ok, false);
  assert.equal(second.status, 'conflict');
  assert.equal(second.code, 'DUPLICATE_RESERVATION_ID');

  const stored = await repo.getCommitmentById(TENANT_A, asReservationId('res-dup'));
  assert.equal(stored.ok, true);
  assert.equal(stored.data.reservation.lifecycle.requestedQty, '3000');
});

test('cross-tenant isolation allows identical IDs/keys per tenant and blocks cross-tenant reads or writes', async () => {
  const repo = new InMemoryReservationRepository();

  const aCreate = await repo.createCommitment(makeInput('res-shared', 'idem-shared', { tenantId: TENANT_A }));
  const bCreate = await repo.createCommitment(makeInput('res-shared', 'idem-shared', { tenantId: TENANT_B }));
  assert.equal(aCreate.ok, true);
  assert.equal(bCreate.ok, true);

  // Tenant A only record invisible to Tenant B
  await repo.createCommitment(makeInput('res-only-a', 'idem-only-a', { tenantId: TENANT_A }));
  const crossRead = await repo.getCommitmentById(TENANT_B, asReservationId('res-only-a'));
  assert.equal(crossRead.ok, false);
  assert.equal(crossRead.status, 'not_found');

  // Mismatched tenant inside reservation identity or idempotency metadata rejected
  const mismatchIdentity = await repo.createCommitment(
    makeInput('res-bad', 'idem-bad', {
      tenantId: TENANT_A,
      reservation: makeReservation('res-bad', { tenantId: TENANT_B }),
    }),
  );
  assert.equal(mismatchIdentity.ok, false);
  assert.equal(mismatchIdentity.status, 'validation_error');

  const mismatchIdem = await repo.createCommitment(
    makeInput('res-bad2', 'idem-bad2', {
      tenantId: TENANT_A,
      idempotency: makeIdempotency('idem-bad2', { tenantId: TENANT_B }),
    }),
  );
  assert.equal(mismatchIdem.ok, false);
  assert.equal(mismatchIdem.status, 'validation_error');
});

test('product-scoped retrieval returns records strictly within (tenant, product) in deterministic order', async () => {
  const repo = new InMemoryReservationRepository();

  await repo.createCommitment(
    makeInput('res-b', 'idem-b', {
      reservation: makeReservation('res-b', {
        productId: PRODUCT_1,
        createdAt: '2026-12-20T09:00:00.000Z',
      }),
    }),
  );
  await repo.createCommitment(
    makeInput('res-a2', 'idem-a2', {
      reservation: makeReservation('res-a2', {
        productId: PRODUCT_1,
        createdAt: '2026-12-20T08:00:00.000Z',
      }),
    }),
  );
  await repo.createCommitment(
    makeInput('res-a1', 'idem-a1', {
      reservation: makeReservation('res-a1', {
        productId: PRODUCT_1,
        createdAt: '2026-12-20T08:00:00.000Z',
      }),
    }),
  );
  await repo.createCommitment(
    makeInput('res-p2', 'idem-p2', {
      reservation: makeReservation('res-p2', { productId: PRODUCT_2 }),
    }),
  );
  await repo.createCommitment(
    makeInput('res-other-tenant', 'idem-other-tenant', {
      tenantId: TENANT_B,
      reservation: makeReservation('res-other-tenant', {
        tenantId: TENANT_B,
        productId: PRODUCT_1,
      }),
    }),
  );

  const list1 = await repo.listCommitmentsByProduct(TENANT_A, PRODUCT_1);
  const list2 = await repo.listCommitmentsByProduct(TENANT_A, PRODUCT_1);
  assert.equal(list1.ok, true);
  assert.equal(list2.ok, true);
  assert.deepEqual(
    list1.data.map((r) => r.reservation.identity.id),
    [asReservationId('res-a1'), asReservationId('res-a2'), asReservationId('res-b')],
  );
  assert.equal(JSON.stringify(list1), JSON.stringify(list2));

  const empty = await repo.listCommitmentsByProduct(TENANT_A, 'prod-none' as ProductId);
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.data, []);
});

test('duplicate batch allocations, invalid/negative quantities, and non-initial states fail validation', async () => {
  const repo = new InMemoryReservationRepository();

  const dupBatch = await repo.createCommitment(
    makeInput('res-dup-batch', 'idem-dup-batch', {
      reservation: makeReservation('res-dup-batch', {
        requestedQty: '4000',
        allocations: [
          { allocId: 'a1', batchId: 'b1', allocatedQty: '2000' },
          { allocId: 'a2', batchId: 'b1', allocatedQty: '2000' },
        ],
      }),
    }),
  );
  assert.equal(dupBatch.ok, false);
  assert.equal(dupBatch.status, 'validation_error');

  const negQty = await repo.createCommitment(
    makeInput('res-neg', 'idem-neg', {
      reservation: makeReservation('res-neg', {
        requestedQty: '-100',
        reservedQty: '-100',
        allocations: [{ allocId: 'a1', batchId: 'b1', allocatedQty: '-100' }],
      }),
    }),
  );
  assert.equal(negQty.ok, false);
  assert.equal(negQty.status, 'validation_error');

  const zeroQty = await repo.createCommitment(
    makeInput('res-zero', 'idem-zero', {
      reservation: makeReservation('res-zero', {
        requestedQty: '0',
        reservedQty: '0',
        allocations: [{ allocId: 'a1', batchId: 'b1', allocatedQty: '0' }],
      }),
    }),
  );
  assert.equal(zeroQty.ok, false);
  assert.equal(zeroQty.status, 'validation_error');

  const badStatus = await repo.createCommitment(
    makeInput('res-term', 'idem-term', {
      reservation: makeReservation('res-term', { status: ReservationStatus.Released }),
    }),
  );
  assert.equal(badStatus.ok, false);
  assert.equal(badStatus.status, 'validation_error');

  const badPlanAuth = await repo.createCommitment(
    makeInput('res-bad-plan', 'idem-bad-plan', {
      planReference: {
        ...DEFAULT_PLAN_REF,
        planAuthorizesExecution: true as unknown as false,
      },
    }),
  );
  assert.equal(badPlanAuth.ok, false);
  assert.equal(badPlanAuth.status, 'validation_error');

  const wrongOp = await repo.createCommitment(
    makeInput('res-bad-op', 'idem-bad-op', {
      idempotency: makeIdempotency('idem-bad-op', { operation: 'release' }),
    }),
  );
  assert.equal(wrongOp.ok, false);
  assert.equal(wrongOp.status, 'validation_error');
});

test('BigInt precision beyond Number.MAX_SAFE_INTEGER is preserved without loss (and > BIGINT max rejected)', async () => {
  const repo = new InMemoryReservationRepository();
  const qtyA = '8007199254740995000';
  const qtyB = '1000000000000000001';
  const total = '9007199254740995001'; // > Number.MAX_SAFE_INTEGER (9007199254740991), <= 2^63 - 1

  const created = await repo.createCommitment(
    makeInput('res-bigint', 'idem-bigint', {
      reservation: makeReservation('res-bigint', {
        requestedQty: total,
        allocations: [
          { allocId: 'ab1', batchId: 'b1', allocatedQty: qtyA },
          { allocId: 'ab2', batchId: 'b2', allocatedQty: qtyB },
        ],
      }),
    }),
  );
  assert.equal(created.ok, true);
  const read = await repo.getCommitmentById(TENANT_A, asReservationId('res-bigint'));
  assert.equal(read.ok, true);
  assert.equal(read.data.reservation.lifecycle.requestedQty, total);
  assert.equal(read.data.reservation.allocations[0].allocatedQty, qtyA);
  assert.equal(read.data.reservation.allocations[1].allocatedQty, qtyB);
  assert.equal(JSON.parse(JSON.stringify(read.data)).reservation.lifecycle.requestedQty, total);

  // Exceeding signed 64-bit BIGINT max must fail closed
  const overflow = await repo.createCommitment(
    makeInput('res-overflow', 'idem-overflow', {
      reservation: makeReservation('res-overflow', {
        requestedQty: '10007199254740995003',
        allocations: [
          { allocId: 'ao1', batchId: 'b1', allocatedQty: '9007199254740995001' },
          { allocId: 'ao2', batchId: 'b2', allocatedQty: '1000000000000000002' },
        ],
      }),
    }),
  );
  assert.equal(overflow.ok, false);
  assert.equal(overflow.status, 'validation_error');
});

test('mutating returned records or original input objects cannot mutate internal state', async () => {
  const repo = new InMemoryReservationRepository();
  const mutableInput = makeInput('res-immut', 'idem-immut');
  const created = await repo.createCommitment(mutableInput);
  assert.equal(created.ok, true);

  // Attempt mutating original input object
  (mutableInput.reservation.lifecycle as { requestedQty: string }).requestedQty = '1';
  (mutableInput.reservation.allocations as Array<unknown>).push({ fake: true });

  // Attempt mutating returned frozen record
  assert.throws(() => {
    (created.record.reservation.lifecycle as { requestedQty: string }).requestedQty = '999';
  }, TypeError);
  assert.throws(() => {
    (created.record.reservation.allocations as Array<unknown>).pop();
  }, TypeError);
  assert.throws(() => {
    (created.record.planReference as { planAuthorizesExecution: boolean }).planAuthorizesExecution =
      true;
  }, TypeError);

  const reread = await repo.getCommitmentById(TENANT_A, asReservationId('res-immut'));
  assert.equal(reread.ok, true);
  assert.equal(reread.data.reservation.lifecycle.requestedQty, '5000');
  assert.equal(reread.data.reservation.allocations.length, 1);
  assert.equal(reread.data.planReference?.planAuthorizesExecution, false);
});

test('adapter instances are completely isolated', async () => {
  const repo1 = new InMemoryReservationRepository();
  const repo2 = new InMemoryReservationRepository();

  await repo1.createCommitment(makeInput('res-iso', 'idem-iso'));
  const read1 = await repo1.getCommitmentById(TENANT_A, asReservationId('res-iso'));
  const read2 = await repo2.getCommitmentById(TENANT_A, asReservationId('res-iso'));
  assert.equal(read1.ok, true);
  assert.equal(read2.ok, false);
  assert.equal(read2.status, 'not_found');
});

test('compatibility: stored commitment feeds cleanly back into P3.5.3 planReservationAllocation', async () => {
  const repo = new InMemoryReservationRepository();
  const completeProjection: BatchProjectionCompleteness = {
    status: 'complete',
    isComplete: true,
    unprojectedCommittedBatches: [],
    missingProjectionCount: 0,
    orphanedLedgerBatchIds: [],
  };

  const candidates = [
    {
      batch: {
        identity: {
          id: asBatchId('batch-1'),
          tenantId: TENANT_A,
          productId: PRODUCT_1,
          baseUnitId: UNIT_BTL,
          batchNumber: 'LOT-B1',
          normalizedBatchNumber: 'LOT-B1',
          supplierBatchRef: null,
          supplierId: null,
          manufacturingDate: '2026-01-01',
          expiryDate: '2027-06-01',
        },
        lifecycle: {
          status: BatchLifecycleStatus.Active,
          statusReason: null,
          firstReceivedAt: '2026-12-01T00:00:00.000Z',
          version: 1,
          updatedAt: '2026-12-01T00:00:00.000Z',
          updatedBy: ACTOR_1,
        },
        createdAt: '2026-12-01T00:00:00.000Z',
        createdBy: ACTOR_1,
      },
      balance: {
        tenantId: TENANT_A,
        productId: PRODUCT_1,
        batchId: asBatchId('batch-1'),
        baseUnitId: UNIT_BTL,
        availableQty: '10000',
        unavailableQty: '0',
        onHandQty: '10000',
        projectionName: BATCH_PROJECTION_NAME,
        projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
        lastProcessedMovementId: 'mv-1' as StockMovementId,
        lastProcessedSequence: '10',
        lastTransactionId: 'tx-1' as InventoryTransactionId,
        processedMovementCount: 1,
        lastRebuildId: null,
        lastRebuildSourceMaxSequence: null,
        lastRepairReason: null,
        version: 1,
        updatedAt: '2026-12-01T00:00:00.000Z',
        updatedBy: ACTOR_1,
      },
      verifiedReceiptSequence: '10',
      latestAuthoritativeBatchSequence: '10',
    },
  ];

  // Plan #1 for 6000
  const plan1 = planReservationAllocation({
    tenantId: TENANT_A,
    productId: PRODUCT_1,
    baseUnitId: UNIT_BTL,
    requestedQuantity: '6000',
    businessDate: '2026-12-20',
    availabilityBasis: 'physical_available',
    expiryTrackingRequired: true,
    candidates,
    projectionCompleteness: completeProjection,
  });
  assert.equal(plan1.status, 'allocated');

  // Store commitment record for plan #1 (NOT a ledger posting!)
  const stored = await repo.createCommitment(
    makeInput('res-from-plan', 'idem-plan-1', {
      reservation: makeReservation('res-from-plan', {
        requestedQty: plan1.totalAllocatedQty,
        allocations: [
          {
            allocId: 'alloc-plan-1',
            batchId: plan1.allocations[0].batchId,
            allocatedQty: plan1.allocations[0].allocatedQty,
          },
        ],
      }),
      planReference: {
        planDigest: PLAN_DIGEST_1,
        businessDate: plan1.businessDate!,
        effectiveExpiryCutoffDate: plan1.effectiveExpiryCutoffDate!,
        planAuthorizesExecution: false,
      },
    }),
  );
  assert.equal(stored.ok, true);
  assert.equal(stored.record.isInventoryLedgerPosting, false);

  // Plan #2 reads committed reservations from repo: only 4000 remains reservable.
  const list = await repo.listCommitmentsByProduct(TENANT_A, PRODUCT_1);
  assert.equal(list.ok, true);
  const plan2 = planReservationAllocation({
    tenantId: TENANT_A,
    productId: PRODUCT_1,
    baseUnitId: UNIT_BTL,
    requestedQuantity: '5000',
    businessDate: '2026-12-20',
    availabilityBasis: 'physical_available',
    expiryTrackingRequired: true,
    candidates,
    existingReservations: list.data.map((entry) => entry.reservation),
    projectionCompleteness: completeProjection,
  });
  assert.equal(plan2.status, 'insufficient_stock');
  assert.equal(plan2.allocatableQty, '4000');
  assert.equal(plan2.shortfallQty, '1000');
  assert.equal(plan2.executionAuthorized, false);
  assert.equal(plan2.mutatedState, false);
});
