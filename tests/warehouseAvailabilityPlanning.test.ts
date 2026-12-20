import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import {
  ActorKind,
  asBatchId,
  asInventoryPostingId,
  asInventoryTransactionId,
  asOrderReferenceId,
  asProductId,
  asReservationAllocationId,
  asReservationEventId,
  asReservationId,
  asStockMovementId,
  asUnitId,
  asWarehouseId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  RESERVATION_EVENT_TYPES,
  ReservationAllocationStatus,
  ReservationStatus,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  WarehouseLifecycleStatus,
  type AuthPrincipal,
  type BatchLinkedMovementRef,
  type MovementWarehouseAttribution,
  type ProductBatchRecord,
  type ReservationRecord,
  type StockMovementRecord,
  type StockTransactionRecord,
  type TenantId,
  type WarehouseRecord,
} from '../src/shared/index.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { InMemoryReservationRepository } from '../server/modules/core-distribution/inventory/inMemoryReservationRepository.ts';
import { InMemoryWarehouseRepository } from '../server/modules/core-distribution/inventory/inMemoryWarehouseRepository.ts';
import {
  buildWarehouseProjectionPositionKey,
  InMemoryWarehouseStockProjectionStore,
  WarehouseStockProjectionService,
} from '../server/modules/core-distribution/inventory/warehouseProjection.ts';
import {
  InMemoryWarehouseReservationAttributionSource,
  WarehouseAvailabilityPlanningService,
  type ReservationAllocationWarehouseAttribution,
  type WarehousePlanningRequestContext,
} from '../server/modules/core-distribution/inventory/warehouseAvailabilityPlanning.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = asProductId('prod-p366-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_EARLY = asBatchId('batch-early');
const BATCH_LATE = asBatchId('batch-late');
const BATCH_EXPIRED = asBatchId('batch-expired');
const BATCH_QUAR = asBatchId('batch-quarantined');
const BATCH_TIE_A = asBatchId('batch-tie-a');
const BATCH_TIE_B = asBatchId('batch-tie-b');
const WH_1 = asWarehouseId('wh-khi-01');
const WH_2 = asWarehouseId('wh-lhr-02');
const ACTOR = 'user-planner';
const TS = '2026-12-20T07:10:00.000Z';
const BUSINESS_DATE = '2026-12-20';

const ATTR_WH_1: MovementWarehouseAttribution = {
  mode: 'attributed',
  warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 },
};

const ATTR_WH_2: MovementWarehouseAttribution = {
  mode: 'attributed',
  warehouseRef: { tenantId: TENANT_A, warehouseId: WH_2 },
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

function makeCtx(tenantId: TenantId = TENANT_A): WarehousePlanningRequestContext {
  return {
    principal: makePrincipal({ tenantId }),
    targetTenantId: tenantId,
  };
}

function makeWarehouse(
  id: ReturnType<typeof asWarehouseId>,
  code: string,
  tenantId: TenantId = TENANT_A,
): WarehouseRecord {
  return {
    identity: {
      id,
      tenantId,
      code,
      nameEn: `Warehouse ${code}`,
      nameUr: null,
    },
    lifecycle: {
      status: WarehouseLifecycleStatus.Active,
      statusReason: null,
      version: 1,
      updatedAt: TS,
      updatedBy: ACTOR,
    },
    createdAt: TS,
    createdBy: ACTOR,
  };
}

function makeBatch(
  batchId: ReturnType<typeof asBatchId>,
  expiryDate: string | null,
  status: BatchLifecycleStatus = BatchLifecycleStatus.Active,
): ProductBatchRecord {
  const num = batchId.toUpperCase();
  return {
    identity: {
      id: batchId,
      tenantId: TENANT_A,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      batchNumber: num,
      normalizedBatchNumber: num,
      supplierBatchRef: null,
      supplierId: null,
      manufacturingDate: '2026-01-01',
      expiryDate,
    },
    lifecycle: {
      status,
      statusReason: status === BatchLifecycleStatus.Active ? null : 'QA inspection hold',
      firstReceivedAt: TS,
      version: 1,
      updatedAt: TS,
      updatedBy: ACTOR,
    },
    createdAt: TS,
    createdBy: ACTOR,
  };
}

function makeTx(id: string, mvId: string): StockTransactionRecord {
  return {
    id: asInventoryTransactionId(id),
    tenantId: TENANT_A,
    transactionType: InventoryTransactionType.Receipt,
    status: InventoryTransactionStatus.Posted,
    referenceType: InventoryReferenceType.Grn,
    referenceId: `grn-${id}`,
    reason: 'P3.6.6 fixture',
    actorId: ACTOR,
    idempotencyKey: `idem-${id}`,
    correlationId: `corr-${id}`,
    postingId: asInventoryPostingId(`post-${id}`),
    occurredAt: TS,
    postedAt: TS,
    reversesTransactionId: null,
    reversedByTransactionId: null,
    movementIds: [asStockMovementId(mvId)],
  };
}

function makeMovement(opts: {
  readonly id: string;
  readonly txId: string;
  readonly sequence: string;
  readonly quantity: string;
  readonly balanceBefore: string;
  readonly balanceAfter: string;
  readonly bucket?: StockBucket;
  readonly warehouseAttribution?: MovementWarehouseAttribution;
}): StockMovementRecord {
  return {
    id: asStockMovementId(opts.id),
    tenantId: TENANT_A,
    transactionId: asInventoryTransactionId(opts.txId),
    sequence: opts.sequence,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    movementType: StockMovementType.Receipt,
    direction: StockMovementDirection.In,
    quantity: opts.quantity,
    bucket: opts.bucket ?? StockBucket.Available,
    balanceBefore: opts.balanceBefore,
    balanceAfter: opts.balanceAfter,
    packagingTrace: null,
    reversesMovementId: null,
    reason: 'P3.6.6 fixture',
    referenceType: InventoryReferenceType.Grn,
    referenceId: `grn-${opts.txId}`,
    actorId: ACTOR,
    occurredAt: TS,
    correlationId: `corr-${opts.txId}`,
    idempotencyKey: `idem-${opts.txId}`,
    ...(opts.warehouseAttribution !== undefined
      ? { warehouseAttribution: opts.warehouseAttribution }
      : {}),
  };
}

function makeBatchLeg(
  mv: StockMovementRecord,
  batchId: ReturnType<typeof asBatchId>,
  quantity: string,
): BatchLinkedMovementRef {
  return {
    tenantId: mv.tenantId,
    transactionId: mv.transactionId,
    movementId: mv.id,
    productId: mv.productId,
    baseUnitId: mv.baseUnitId,
    batchId,
    quantity,
    direction: mv.direction,
    bucket: mv.bucket,
    reversesMovementId: null,
    reversesBatchId: null,
  };
}

async function commitFixture(
  repo: InMemoryStockLedgerRepository,
  tx: StockTransactionRecord,
  mv: StockMovementRecord,
  legs: readonly BatchLinkedMovementRef[] = [],
): Promise<void> {
  await repo.runInTransaction(
    [{ scope: 'product', tenantId: tx.tenantId, resourceId: mv.productId }],
    async (session) => {
      await session.commitPostedBundle({
        transaction: tx,
        movements: [mv],
        batchLegs: legs.length > 0 ? legs : undefined,
        idempotencyRecord: {
          tenantId: tx.tenantId,
          operation: 'p366_fixture',
          idempotencyKey: tx.idempotencyKey,
          scopedKey: JSON.stringify([tx.tenantId, 'p366_fixture', tx.idempotencyKey]),
          requestHash: crypto.createHash('sha256').update(tx.id).digest('hex'),
          transactionId: tx.id,
          postingId: tx.postingId!,
          responsePayloadJson: '{}',
          createdAt: TS,
        },
        openingStockScopeKeys: [],
      });
    },
  );
}

function makeReservationRecord(opts: {
  readonly id: string;
  readonly allocId: string;
  readonly batchId: ReturnType<typeof asBatchId>;
  readonly qty: string;
  readonly status?: ReservationStatus;
  readonly allocStatus?: ReservationAllocationStatus;
  readonly consumedQty?: string;
  readonly releasedQty?: string;
}): ReservationRecord {
  const status = opts.status ?? ReservationStatus.Active;
  const allocStatus = opts.allocStatus ?? ReservationAllocationStatus.Active;
  const consumedQty = opts.consumedQty ?? '0';
  const releasedQty = opts.releasedQty ?? '0';
  const remaining = (BigInt(opts.qty) - BigInt(consumedQty) - BigInt(releasedQty)).toString();
  const isTerminal =
    status === ReservationStatus.Consumed ||
    status === ReservationStatus.Released ||
    status === ReservationStatus.Cancelled ||
    status === ReservationStatus.Expired;
  return {
    identity: {
      id: asReservationId(opts.id),
      tenantId: TENANT_A,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      referenceType: InventoryReferenceType.Order,
      referenceId: asOrderReferenceId(`ord-${opts.id}`),
      referenceLineId: 'line-1',
    },
    lifecycle: {
      status,
      requestedQty: opts.qty,
      reservedQty: isTerminal ? '0' : remaining,
      consumedQty,
      releasedQty,
      expiresAt: null,
      version: 1,
      updatedAt: TS,
      updatedBy: ACTOR,
      lastReason: 'Order confirmed',
    },
    allocations: [
      {
        identity: {
          id: asReservationAllocationId(opts.allocId),
          reservationId: asReservationId(opts.id),
          tenantId: TENANT_A,
          productId: PROD_1,
          batchId: opts.batchId,
          baseUnitId: UNIT_EA,
        },
        allocatedQty: opts.qty,
        consumedQty,
        releasedQty,
        status: allocStatus,
        version: 1,
      },
    ],
    createdAt: TS,
    createdBy: ACTOR,
  };
}

async function storeReservation(
  repo: InMemoryReservationRepository,
  reservation: ReservationRecord,
): Promise<void> {
  const res = await repo.createCommitment({
    tenantId: reservation.identity.tenantId,
    reservation,
    idempotency: {
      tenantId: reservation.identity.tenantId,
      operation: 'create',
      idempotencyKey: `idem-${reservation.identity.id}`,
      requestHash: crypto.createHash('sha256').update(reservation.identity.id).digest('hex'),
    },
  });
  assert.equal(res.ok, true);
}

async function makeBaseStack(
  attributions: readonly ReservationAllocationWarehouseAttribution[] = [],
  options: { readonly includeReservationRepo?: boolean } = {},
) {
  const warehouseRepo = new InMemoryWarehouseRepository();
  await warehouseRepo.createWarehouse(TENANT_A, makeWarehouse(WH_1, 'KHI-01'));
  await warehouseRepo.createWarehouse(TENANT_A, makeWarehouse(WH_2, 'LHR-02'));

  const ledgerRepo = new InMemoryStockLedgerRepository();
  const projectionStore = new InMemoryWarehouseStockProjectionStore();
  const projectionService = new WarehouseStockProjectionService({
    ledgerRepository: ledgerRepo,
    store: projectionStore,
    clock: () => TS,
    generateRebuildId: () => 'wh-rebuild-p366',
  });
  const batchRepo = new InMemoryProductBatchRepository();
  const reservationRepo =
    options.includeReservationRepo === false ? null : new InMemoryReservationRepository();
  const attributionSource = new InMemoryWarehouseReservationAttributionSource(attributions);

  const service = new WarehouseAvailabilityPlanningService({
    warehouseRepository: warehouseRepo,
    ledgerRepository: ledgerRepo,
    projectionStore,
    projectionService,
    batchRepository: batchRepo,
    reservationRepository: reservationRepo,
    reservationAttributionSource: attributionSource,
  });

  return {
    warehouseRepo,
    ledgerRepo,
    projectionStore,
    projectionService,
    batchRepo,
    reservationRepo,
    service,
  };
}

// ---------------------------------------------------------------------------
// 1. Same product in two warehouses with independent availability
// ---------------------------------------------------------------------------

test('1. same product in two warehouses reports independent availability', async () => {
  const stack = await makeBaseStack();
  const mv1 = makeMovement({
    id: 'mv-1',
    txId: 'tx-1',
    sequence: '1',
    quantity: '5000',
    balanceBefore: '0',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-2',
    txId: 'tx-2',
    sequence: '2',
    quantity: '8000',
    balanceBefore: '5000',
    balanceAfter: '13000',
    warehouseAttribution: ATTR_WH_2,
  });
  const mv3 = makeMovement({
    id: 'mv-3',
    txId: 'tx-3',
    sequence: '3',
    quantity: '1000',
    balanceBefore: '13000',
    balanceAfter: '14000',
    bucket: StockBucket.Unavailable,
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-1', 'mv-1'), mv1);
  await commitFixture(stack.ledgerRepo, makeTx('tx-2', 'mv-2'), mv2);
  await commitFixture(stack.ledgerRepo, makeTx('tx-3', 'mv-3'), mv3);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  const a1 = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  const a2 = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_2,
    productId: PROD_1,
  });

  assert.equal(a1.ok, true);
  assert.equal(a2.ok, true);
  if (a1.ok && a2.ok) {
    assert.equal(a1.totalPhysicalAvailableQty, '5000');
    assert.equal(a1.totalBlockedUnavailableQty, '1000');
    assert.equal(a1.totalPhysicalOnHandQty, '6000');
    assert.equal(a1.totalNetAvailableQty, '5000');
    assert.equal(a1.excludedOtherWarehousePositionCount, 1);

    assert.equal(a2.totalPhysicalAvailableQty, '8000');
    assert.equal(a2.totalBlockedUnavailableQty, '0');
    assert.equal(a2.totalPhysicalOnHandQty, '8000');
    assert.equal(a2.totalNetAvailableQty, '8000');
    assert.equal(a2.excludedOtherWarehousePositionCount, 1);
  }
});

// ---------------------------------------------------------------------------
// 2. Same batch in two warehouses with no quantity leakage
// ---------------------------------------------------------------------------

test('2. same batch in two warehouses never leaks quantities across warehouses', async () => {
  const attrs: ReservationAllocationWarehouseAttribution[] = [
    {
      mode: 'attributed',
      tenantId: TENANT_A,
      warehouseId: WH_2,
      reservationId: asReservationId('res-wh2'),
      allocationId: asReservationAllocationId('alloc-wh2'),
      productId: PROD_1,
      batchId: BATCH_EARLY,
    },
  ];
  const stack = await makeBaseStack(attrs);
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));

  const mv1 = makeMovement({
    id: 'mv-b1',
    txId: 'tx-b1',
    sequence: '1',
    quantity: '4000',
    balanceBefore: '0',
    balanceAfter: '4000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-b2',
    txId: 'tx-b2',
    sequence: '2',
    quantity: '9000',
    balanceBefore: '4000',
    balanceAfter: '13000',
    warehouseAttribution: ATTR_WH_2,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-b1', 'mv-b1'), mv1, [
    makeBatchLeg(mv1, BATCH_EARLY, '4000'),
  ]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-b2', 'mv-b2'), mv2, [
    makeBatchLeg(mv2, BATCH_EARLY, '9000'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);
  await storeReservation(
    stack.reservationRepo!,
    makeReservationRecord({
      id: 'res-wh2',
      allocId: 'alloc-wh2',
      batchId: BATCH_EARLY,
      qty: '6000',
    }),
  );

  const wh1Plan = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '4000',
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
  });
  assert.equal(wh1Plan.ok, true);
  if (wh1Plan.ok) {
    assert.equal(wh1Plan.reservationPlan.status, 'allocated');
    assert.equal(wh1Plan.excludedOtherWarehouseReservationCount, 1);
    assert.equal(wh1Plan.availabilitySnapshot.totalActiveReservedQty, '0');
    assert.equal(wh1Plan.warehouseAllocations[0].allocatedQty, '4000');
    assert.equal(wh1Plan.warehouseAllocations[0].warehouseId, WH_1);
  }

  const wh2Plan = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_2,
    productId: PROD_1,
    requestedQuantity: '4000',
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
  });
  assert.equal(wh2Plan.ok, true);
  if (wh2Plan.ok) {
    assert.equal(wh2Plan.reservationPlan.status, 'insufficient_stock');
    assert.equal(wh2Plan.availabilitySnapshot.totalActiveReservedQty, '6000');
    assert.equal(wh2Plan.availabilitySnapshot.totalNetAvailableQty, '3000');
  }
});

// ---------------------------------------------------------------------------
// 3. Batch versus non-batch inventory
// ---------------------------------------------------------------------------

test('3. batch-tracked and non-batch inventory remain separate in availability and FEFO', async () => {
  const stack = await makeBaseStack();
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));

  const mvNonBatch = makeMovement({
    id: 'mv-nb',
    txId: 'tx-nb',
    sequence: '1',
    quantity: '7000',
    balanceBefore: '0',
    balanceAfter: '7000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mvBatch = makeMovement({
    id: 'mv-bt',
    txId: 'tx-bt',
    sequence: '2',
    quantity: '3000',
    balanceBefore: '7000',
    balanceAfter: '10000',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-nb', 'mv-nb'), mvNonBatch);
  await commitFixture(stack.ledgerRepo, makeTx('tx-bt', 'mv-bt'), mvBatch, [
    makeBatchLeg(mvBatch, BATCH_EARLY, '3000'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  const avail = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  assert.equal(avail.ok, true);
  if (avail.ok) {
    assert.equal(avail.positions.length, 2);
    const nb = avail.positions.find((p) => p.trackingMode === 'non_batch');
    const bt = avail.positions.find((p) => p.trackingMode === 'batch_tracked');
    assert.ok(nb && bt);
    assert.equal(nb.batchId, null);
    assert.equal(nb.physicalAvailableQty, '7000');
    assert.equal(bt.batchId, BATCH_EARLY);
    assert.equal(bt.physicalAvailableQty, '3000');
  }

  // FEFO only considers batch_tracked position (3000), never non_batch (7000)
  const fefo = await stack.service.planWarehouseFefo(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '5000',
    businessDate: BUSINESS_DATE,
    policy: {
      expiryBoundaryPolicy: ExpiryBoundaryPolicy.After,
      expiryTrackingRequired: true,
    },
  });
  assert.equal(fefo.ok, true);
  if (fefo.ok) {
    assert.equal(fefo.fefoPlan.totalAllocatedQty, '3000');
    assert.equal(fefo.fefoPlan.status, 'insufficient_stock');
    assert.equal(fefo.fefoPlan.allocations.length, 1);
    assert.equal(fefo.fefoPlan.allocations[0].batchId, BATCH_EARLY);
  }
});

// ---------------------------------------------------------------------------
// 4. Explicit warehouse selection & authorization boundary
// ---------------------------------------------------------------------------

test('4. missing, unknown, cross-tenant, and untrusted caller-override inputs fail closed', async () => {
  const stack = await makeBaseStack();

  // Missing/blank warehouseId rejected (no default warehouse)
  const missingWh = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: asWarehouseId(''),
    productId: PROD_1,
  });
  assert.equal(missingWh.ok, false);
  if (!missingWh.ok) {
    assert.equal(missingWh.status, 'invalid_input');
  }

  // Unauthenticated principal rejected
  const unauth = await stack.service.getWarehouseAvailability(
    { principal: null, targetTenantId: TENANT_A },
    { warehouseId: WH_1, productId: PROD_1 },
  );
  assert.equal(unauth.ok, false);
  if (!unauth.ok) {
    assert.equal(unauth.status, 'unauthorized');
  }

  // Cross-tenant warehouse ID rejected without revealing existence
  await stack.warehouseRepo.createWarehouse(TENANT_B, makeWarehouse(WH_1, 'KHI-01', TENANT_B));
  const wrongTenant = await stack.service.getWarehouseAvailability(
    { principal: makePrincipal({ tenantId: TENANT_B }), targetTenantId: TENANT_A },
    { warehouseId: WH_1, productId: PROD_1 },
  );
  assert.equal(wrongTenant.ok, false);
  if (!wrongTenant.ok) {
    assert.equal(wrongTenant.status, 'unauthorized');
  }

  const nonexistent = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: asWarehouseId('wh-missing'),
    productId: PROD_1,
  });
  assert.equal(nonexistent.ok, false);
  if (!nonexistent.ok) {
    assert.equal(nonexistent.status, 'warehouse_not_found');
  }

  // Caller-supplied reserved total / freshness / availabilityBasis rejected
  const untrusted = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '1000',
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
    ...({ reservedQty: '0', availabilityBasis: 'already_net_of_reservations' } as object),
  });
  assert.equal(untrusted.ok, false);
  if (!untrusted.ok) {
    assert.equal(untrusted.status, 'invalid_input');
    assert.ok(untrusted.issues.some((i) => i.code === 'UNTRUSTED_CALLER_EVIDENCE_REJECTED'));
  }
});

// ---------------------------------------------------------------------------
// 5. Stale projection rejection
// ---------------------------------------------------------------------------

test('5. stale projection checkpoint is rejected before availability or planning', async () => {
  const stack = await makeBaseStack();
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));

  const mv1 = makeMovement({
    id: 'mv-s1',
    txId: 'tx-s1',
    sequence: '1',
    quantity: '4000',
    balanceBefore: '0',
    balanceAfter: '4000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-s2',
    txId: 'tx-s2',
    sequence: '2',
    quantity: '3000',
    balanceBefore: '4000',
    balanceAfter: '7000',
    warehouseAttribution: ATTR_WH_1,
  });
  const leg1 = makeBatchLeg(mv1, BATCH_EARLY, '4000');
  const leg2 = makeBatchLeg(mv2, BATCH_EARLY, '3000');

  await commitFixture(stack.ledgerRepo, makeTx('tx-s1', 'mv-s1'), mv1, [leg1]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-s2', 'mv-s2'), mv2, [leg2]);

  // Apply only mv1 incrementally so projection lags behind authoritative ledger
  stack.projectionService.applyMovementIncremental(makeCtx(), mv1, [leg1]);

  const avail = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  assert.equal(avail.ok, false);
  if (!avail.ok) {
    assert.equal(avail.status, 'stale_projection');
    assert.ok(avail.issues.some((i) => i.code === 'STALE_CHECKPOINT' || i.code === 'MISSING_MOVEMENTS'));
  }
});

// ---------------------------------------------------------------------------
// 6. Incomplete projection rejection
// ---------------------------------------------------------------------------

test('6. missing or incomplete projection fails closed and never implies zero stock', async () => {
  const stack = await makeBaseStack();
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));

  const mv1 = makeMovement({
    id: 'mv-i1',
    txId: 'tx-i1',
    sequence: '1',
    quantity: '5000',
    balanceBefore: '0',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-i1', 'mv-i1'), mv1, [
    makeBatchLeg(mv1, BATCH_EARLY, '5000'),
  ]);

  // Do NOT rebuild projection -> missing projection
  const res = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, 'incomplete_projection');
    assert.equal(res.issues[0].code, 'INCOMPLETE_PROJECTION');
  }

  // Projection exists only for WH_1 -> querying WH_2 must NOT report zero stock
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);
  const wh2Missing = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_2,
    productId: PROD_1,
  });
  assert.equal(wh2Missing.ok, false);
  if (!wh2Missing.ok) {
    assert.equal(wh2Missing.status, 'incomplete_projection');
    assert.equal(wh2Missing.issues[0].code, 'MISSING_WAREHOUSE_PROJECTION');
  }
});

// ---------------------------------------------------------------------------
// 7. Legacy unassigned inventory exclusion
// ---------------------------------------------------------------------------

test('7. legacy_unassigned inventory is excluded and never assigned to selected warehouse', async () => {
  const stack = await makeBaseStack();
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));

  const mvLegacy = makeMovement({
    id: 'mv-leg',
    txId: 'tx-leg',
    sequence: '1',
    quantity: '9000',
    balanceBefore: '0',
    balanceAfter: '9000',
  });
  const mvWh1 = makeMovement({
    id: 'mv-w1',
    txId: 'tx-w1',
    sequence: '2',
    quantity: '2500',
    balanceBefore: '9000',
    balanceAfter: '11500',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-leg', 'mv-leg'), mvLegacy);
  await commitFixture(stack.ledgerRepo, makeTx('tx-w1', 'mv-w1'), mvWh1, [
    makeBatchLeg(mvWh1, BATCH_EARLY, '2500'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  const avail = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  assert.equal(avail.ok, true);
  if (avail.ok) {
    assert.equal(avail.excludedLegacyPositionCount, 1);
    assert.equal(avail.totalPhysicalAvailableQty, '2500');
    assert.equal(avail.totalNetAvailableQty, '2500');
  }

  const fefo = await stack.service.planWarehouseFefo(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '5000',
    businessDate: BUSINESS_DATE,
    policy: { expiryBoundaryPolicy: ExpiryBoundaryPolicy.After, expiryTrackingRequired: true },
  });
  assert.equal(fefo.ok, true);
  if (fefo.ok) {
    assert.equal(fefo.excludedLegacyPositionCount, 1);
    assert.equal(fefo.fefoPlan.totalAllocatedQty, '2500');
    assert.equal(fefo.fefoPlan.status, 'insufficient_stock');
  }
});

// ---------------------------------------------------------------------------
// 8. Reservation subtraction strictly once
// ---------------------------------------------------------------------------

test('8. active reservations are subtracted strictly once across availability, FEFO, and reservation planning', async () => {
  const attrs: ReservationAllocationWarehouseAttribution[] = [
    {
      mode: 'attributed',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      reservationId: asReservationId('res-active-1'),
      allocationId: asReservationAllocationId('alloc-active-1'),
      productId: PROD_1,
      batchId: BATCH_EARLY,
    },
  ];
  const stack = await makeBaseStack(attrs);
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));

  const mv = makeMovement({
    id: 'mv-once',
    txId: 'tx-once',
    sequence: '1',
    quantity: '10000',
    balanceBefore: '0',
    balanceAfter: '10000',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-once', 'mv-once'), mv, [
    makeBatchLeg(mv, BATCH_EARLY, '10000'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  // Active reservation: create as active (4000), then transition to partially_consumed (1000 consumed -> 3000 active remaining)
  const activeInit = makeReservationRecord({
    id: 'res-active-1',
    allocId: 'alloc-active-1',
    batchId: BATCH_EARLY,
    qty: '4000',
  });
  await storeReservation(stack.reservationRepo!, activeInit);
  const partialNext = makeReservationRecord({
    id: 'res-active-1',
    allocId: 'alloc-active-1',
    batchId: BATCH_EARLY,
    qty: '4000',
    consumedQty: '1000',
    status: ReservationStatus.PartiallyConsumed,
  });
  const partialRes = await stack.reservationRepo!.applyLifecycleTransition({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-active-1'),
    expectedVersion: 1,
    nextReservation: {
      ...partialNext,
      lifecycle: { ...partialNext.lifecycle, version: 2 },
      allocations: partialNext.allocations.map((a) => ({ ...a, version: 2 })),
    },
    event: {
      id: asReservationEventId('evt-res-active-1-pc'),
      tenantId: TENANT_A,
      reservationId: asReservationId('res-active-1'),
      eventType: RESERVATION_EVENT_TYPES.PARTIALLY_CONSUMED,
      fromStatus: ReservationStatus.Active,
      toStatus: ReservationStatus.PartiallyConsumed,
      actorId: ACTOR,
      correlationId: 'corr-pc-1',
      idempotencyKey: 'idem-pc-1',
      reason: 'Partial dispatch fixture',
      occurredAt: TS,
    },
    idempotency: {
      tenantId: TENANT_A,
      operation: 'consume',
      idempotencyKey: 'idem-pc-1',
      requestHash: crypto.createHash('sha256').update('pc-1').digest('hex'),
    },
    canonicalRequestDigest: crypto.createHash('sha256').update('pc-1-canon').digest('hex'),
  });
  assert.equal(partialRes.ok, true);

  // Terminal reservation: create as active (2000), then release cleanly (must NOT be subtracted)
  const termInit = makeReservationRecord({
    id: 'res-term-1',
    allocId: 'alloc-term-1',
    batchId: BATCH_EARLY,
    qty: '2000',
  });
  await storeReservation(stack.reservationRepo!, termInit);
  const termNext = makeReservationRecord({
    id: 'res-term-1',
    allocId: 'alloc-term-1',
    batchId: BATCH_EARLY,
    qty: '2000',
    releasedQty: '2000',
    status: ReservationStatus.Released,
    allocStatus: ReservationAllocationStatus.Closed,
  });
  const relRes = await stack.reservationRepo!.applyLifecycleTransition({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-term-1'),
    expectedVersion: 1,
    nextReservation: {
      ...termNext,
      lifecycle: { ...termNext.lifecycle, version: 2 },
      allocations: termNext.allocations.map((a) => ({ ...a, version: 2 })),
    },
    event: {
      id: asReservationEventId('evt-res-term-1-rel'),
      tenantId: TENANT_A,
      reservationId: asReservationId('res-term-1'),
      eventType: RESERVATION_EVENT_TYPES.RELEASED,
      fromStatus: ReservationStatus.Active,
      toStatus: ReservationStatus.Released,
      actorId: ACTOR,
      correlationId: 'corr-rel-1',
      idempotencyKey: 'idem-rel-1',
      reason: 'Order cancelled fixture',
      occurredAt: TS,
    },
    idempotency: {
      tenantId: TENANT_A,
      operation: 'release',
      idempotencyKey: 'idem-rel-1',
      requestHash: crypto.createHash('sha256').update('rel-1').digest('hex'),
    },
    canonicalRequestDigest: crypto.createHash('sha256').update('rel-1-canon').digest('hex'),
  });
  assert.equal(relRes.ok, true);

  const avail = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  assert.equal(avail.ok, true);
  if (avail.ok) {
    assert.equal(avail.totalPhysicalAvailableQty, '10000');
    assert.equal(avail.totalActiveReservedQty, '3000');
    assert.equal(avail.totalNetAvailableQty, '7000');
    assert.equal(avail.excludedTerminalReservationCount, 1);
    assert.equal(avail.reservationSubtractedOnce, true);
  }

  const resPlan = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '7000',
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
  });
  assert.equal(resPlan.ok, true);
  if (resPlan.ok) {
    // Would FAIL with insufficient_stock if double-subtracted (10000 - 3000 - 3000 = 4000 < 7000)!
    assert.equal(resPlan.reservationPlan.status, 'allocated');
    assert.equal(resPlan.availabilityBasis, 'physical_available');
    assert.equal(resPlan.reservationSubtractedOnce, true);
    assert.equal(resPlan.warehouseAllocations[0].availableBeforeQty, '7000');
    assert.equal(resPlan.warehouseAllocations[0].allocatedQty, '7000');
    assert.equal(resPlan.warehouseAllocations[0].availableAfterPlannedQty, '0');
  }
});

// ---------------------------------------------------------------------------
// 9. Missing authoritative reservation data fails closed
// ---------------------------------------------------------------------------

test('9. missing reservation repository or unattributed active reservation fails closed', async () => {
  // Case A: ReservationRepository unavailable
  const noRepo = await makeBaseStack([], { includeReservationRepo: false });
  const mv = makeMovement({
    id: 'mv-nr',
    txId: 'tx-nr',
    sequence: '1',
    quantity: '5000',
    balanceBefore: '0',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(noRepo.ledgerRepo, makeTx('tx-nr', 'mv-nr'), mv);
  await noRepo.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  const availNoRepo = await noRepo.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  assert.equal(availNoRepo.ok, false);
  if (!availNoRepo.ok) {
    assert.equal(availNoRepo.status, 'unresolved_reservations');
    assert.equal(availNoRepo.issues[0].code, 'RESERVATION_REPOSITORY_UNAVAILABLE');
  }

  // Case B: Active reservation exists without warehouse attribution
  const unattr = await makeBaseStack([]);
  await unattr.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));
  const mvB = makeMovement({
    id: 'mv-ua',
    txId: 'tx-ua',
    sequence: '1',
    quantity: '5000',
    balanceBefore: '0',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(unattr.ledgerRepo, makeTx('tx-ua', 'mv-ua'), mvB, [
    makeBatchLeg(mvB, BATCH_EARLY, '5000'),
  ]);
  await unattr.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);
  await storeReservation(
    unattr.reservationRepo!,
    makeReservationRecord({
      id: 'res-no-wh',
      allocId: 'alloc-no-wh',
      batchId: BATCH_EARLY,
      qty: '1000',
    }),
  );

  const availUnattr = await unattr.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  assert.equal(availUnattr.ok, false);
  if (!availUnattr.ok) {
    assert.equal(availUnattr.status, 'unresolved_reservations');
    assert.equal(availUnattr.issues[0].code, 'RESERVATION_WAREHOUSE_UNRESOLVED');
  }
});

// ---------------------------------------------------------------------------
// 10. FEFO ordering within selected warehouse
// ---------------------------------------------------------------------------

test('10. FEFO orders earliest expiry then receipt sequence within selected warehouse only', async () => {
  const stack = await makeBaseStack();
  await stack.batchRepo.registerBatch(makeBatch(BATCH_LATE, '2027-09-01'));
  await stack.batchRepo.registerBatch(makeBatch(BATCH_TIE_B, '2027-06-01'));
  await stack.batchRepo.registerBatch(makeBatch(BATCH_TIE_A, '2027-06-01'));
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-03-01'));

  const mv1 = makeMovement({
    id: 'mv-f1',
    txId: 'tx-f1',
    sequence: '1',
    quantity: '2000',
    balanceBefore: '0',
    balanceAfter: '2000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-f2',
    txId: 'tx-f2',
    sequence: '2',
    quantity: '2000',
    balanceBefore: '2000',
    balanceAfter: '4000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv3 = makeMovement({
    id: 'mv-f3',
    txId: 'tx-f3',
    sequence: '3',
    quantity: '2000',
    balanceBefore: '4000',
    balanceAfter: '6000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv4 = makeMovement({
    id: 'mv-f4',
    txId: 'tx-f4',
    sequence: '4',
    quantity: '5000',
    balanceBefore: '6000',
    balanceAfter: '11000',
    warehouseAttribution: ATTR_WH_2, // WH_2 earliest expiry must NOT enter WH_1 plan
  });

  await commitFixture(stack.ledgerRepo, makeTx('tx-f1', 'mv-f1'), mv1, [
    makeBatchLeg(mv1, BATCH_LATE, '2000'),
  ]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-f2', 'mv-f2'), mv2, [
    makeBatchLeg(mv2, BATCH_TIE_B, '2000'),
  ]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-f3', 'mv-f3'), mv3, [
    makeBatchLeg(mv3, BATCH_TIE_A, '2000'),
  ]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-f4', 'mv-f4'), mv4, [
    makeBatchLeg(mv4, BATCH_EARLY, '5000'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  const fefo = await stack.service.planWarehouseFefo(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '5000',
    businessDate: BUSINESS_DATE,
    policy: { expiryBoundaryPolicy: ExpiryBoundaryPolicy.After, expiryTrackingRequired: true },
  });

  assert.equal(fefo.ok, true);
  if (fefo.ok) {
    assert.equal(fefo.fefoAuthority, 'p3_4_planFefoAllocation');
    assert.equal(fefo.warehouseSelectionBoundary, 'explicit_caller_selected');
    assert.deepEqual(
      fefo.fefoPlan.allocations.map((a) => a.batchId),
      [BATCH_TIE_B, BATCH_TIE_A, BATCH_LATE], // seq 2 before seq 3 on equal 2027-06-01 expiry
    );
    assert.equal(fefo.fefoPlan.allocations[2].allocatedQty, '1000');
  }
});

// ---------------------------------------------------------------------------
// 11. Expired / quarantined batch eligibility follows P3.4
// ---------------------------------------------------------------------------

test('11. expired and quarantined batches are excluded verbatim by P3.4 planFefoAllocation', async () => {
  const stack = await makeBaseStack();
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EXPIRED, '2026-12-19'));
  await stack.batchRepo.registerBatch(
    makeBatch(BATCH_QUAR, '2027-09-01', BatchLifecycleStatus.Quarantined),
  );
  await stack.batchRepo.registerBatch(makeBatch(BATCH_LATE, '2027-10-01'));

  const mv1 = makeMovement({
    id: 'mv-e1',
    txId: 'tx-e1',
    sequence: '1',
    quantity: '2000',
    balanceBefore: '0',
    balanceAfter: '2000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-e2',
    txId: 'tx-e2',
    sequence: '2',
    quantity: '3000',
    balanceBefore: '2000',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv3 = makeMovement({
    id: 'mv-e3',
    txId: 'tx-e3',
    sequence: '3',
    quantity: '4000',
    balanceBefore: '5000',
    balanceAfter: '9000',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-e1', 'mv-e1'), mv1, [
    makeBatchLeg(mv1, BATCH_EXPIRED, '2000'),
  ]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-e2', 'mv-e2'), mv2, [
    makeBatchLeg(mv2, BATCH_QUAR, '3000'),
  ]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-e3', 'mv-e3'), mv3, [
    makeBatchLeg(mv3, BATCH_LATE, '4000'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  const fefo = await stack.service.planWarehouseFefo(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '3500',
    businessDate: BUSINESS_DATE,
    policy: { expiryBoundaryPolicy: ExpiryBoundaryPolicy.After, expiryTrackingRequired: true },
  });
  assert.equal(fefo.ok, true);
  if (fefo.ok) {
    assert.deepEqual(
      fefo.fefoPlan.allocations.map((a) => a.batchId),
      [BATCH_LATE],
    );
    const expExcl = fefo.fefoPlan.excludedBatches.find((b) => b.batchId === BATCH_EXPIRED);
    const quarExcl = fefo.fefoPlan.excludedBatches.find((b) => b.batchId === BATCH_QUAR);
    assert.ok(expExcl?.reasons.includes('BATCH_EXPIRED'));
    assert.ok(quarExcl?.reasons.includes('BATCH_QUARANTINED'));
  }
});

// ---------------------------------------------------------------------------
// 12. Reservation plans preserve warehouse and batch identity
// ---------------------------------------------------------------------------

test('12. reservation plans preserve explicit tenant, warehouse, product, and batch attribution', async () => {
  const stack = await makeBaseStack();
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));
  await stack.batchRepo.registerBatch(makeBatch(BATCH_LATE, '2027-12-01'));

  const mv1 = makeMovement({
    id: 'mv-p1',
    txId: 'tx-p1',
    sequence: '1',
    quantity: '2500',
    balanceBefore: '0',
    balanceAfter: '2500',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-p2',
    txId: 'tx-p2',
    sequence: '2',
    quantity: '5000',
    balanceBefore: '2500',
    balanceAfter: '7500',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-p1', 'mv-p1'), mv1, [
    makeBatchLeg(mv1, BATCH_EARLY, '2500'),
  ]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-p2', 'mv-p2'), mv2, [
    makeBatchLeg(mv2, BATCH_LATE, '5000'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  const plan = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '4000',
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
    policyConfig: { minShelfLifeDays: 30, partialReservationAllowed: false },
  });

  assert.equal(plan.ok, true);
  if (plan.ok) {
    assert.equal(plan.reservationAuthority, 'p3_5_planReservationAllocation');
    assert.equal(plan.fefoAuthority, 'p3_4_planFefoAllocation');
    assert.equal(plan.executionAuthorized, false);
    assert.equal(plan.mutatedState, false);
    assert.equal(plan.reservationPlan.status, 'allocated');
    assert.equal(plan.warehouseAllocations.length, 2);
    assert.deepEqual(plan.warehouseAllocations[0], {
      tenantId: TENANT_A,
      warehouseId: WH_1,
      productId: PROD_1,
      batchId: BATCH_EARLY,
      batchNumber: BATCH_EARLY.toUpperCase(),
      baseUnitId: UNIT_EA,
      rank: 1,
      expiryDate: '2027-06-01',
      verifiedReceiptSequence: '1',
      availableBeforeQty: '2500',
      allocatedQty: '2500',
      availableAfterPlannedQty: '0',
    });
    assert.equal(plan.warehouseAllocations[1].warehouseId, WH_1);
    assert.equal(plan.warehouseAllocations[1].batchId, BATCH_LATE);
    assert.equal(plan.warehouseAllocations[1].allocatedQty, '1500');
  }
});

// ---------------------------------------------------------------------------
// 13. No cross-warehouse allocation leakage / cross-warehouse split rejected
// ---------------------------------------------------------------------------

test('13. cross-warehouse demand is never auto-split and cross-warehouse reservation fails closed', async () => {
  const attrs: ReservationAllocationWarehouseAttribution[] = [
    {
      mode: 'attributed',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      reservationId: asReservationId('res-split'),
      allocationId: asReservationAllocationId('alloc-s1'),
      productId: PROD_1,
      batchId: BATCH_EARLY,
    },
    {
      mode: 'attributed',
      tenantId: TENANT_A,
      warehouseId: WH_2,
      reservationId: asReservationId('res-split'),
      allocationId: asReservationAllocationId('alloc-s2'),
      productId: PROD_1,
      batchId: BATCH_LATE,
    },
  ];
  const stack = await makeBaseStack(attrs);
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));
  await stack.batchRepo.registerBatch(makeBatch(BATCH_LATE, '2027-09-01'));

  const mv1 = makeMovement({
    id: 'mv-c1',
    txId: 'tx-c1',
    sequence: '1',
    quantity: '3000',
    balanceBefore: '0',
    balanceAfter: '3000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-c2',
    txId: 'tx-c2',
    sequence: '2',
    quantity: '4000',
    balanceBefore: '3000',
    balanceAfter: '7000',
    warehouseAttribution: ATTR_WH_2,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-c1', 'mv-c1'), mv1, [
    makeBatchLeg(mv1, BATCH_EARLY, '3000'),
  ]);
  await commitFixture(stack.ledgerRepo, makeTx('tx-c2', 'mv-c2'), mv2, [
    makeBatchLeg(mv2, BATCH_LATE, '4000'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);

  // Even though WH_1 (3000) + WH_2 (4000) = 7000 >= 5000, WH_1 alone returns insufficient_stock (no auto-split)
  const noSplit = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '5000',
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
  });
  assert.equal(noSplit.ok, true);
  if (noSplit.ok) {
    assert.equal(noSplit.reservationPlan.status, 'insufficient_stock');
    assert.equal(noSplit.warehouseAllocations.length, 0);
  }

  // A reservation spanning both warehouses fails closed
  const splitRes: ReservationRecord = {
    identity: {
      id: asReservationId('res-split'),
      tenantId: TENANT_A,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      referenceType: InventoryReferenceType.Order,
      referenceId: asOrderReferenceId('ord-split'),
      referenceLineId: 'line-1',
    },
    lifecycle: {
      status: ReservationStatus.Active,
      requestedQty: '2000',
      reservedQty: '2000',
      consumedQty: '0',
      releasedQty: '0',
      expiresAt: null,
      version: 1,
      updatedAt: TS,
      updatedBy: ACTOR,
      lastReason: 'Split fixture',
    },
    allocations: [
      {
        identity: {
          id: asReservationAllocationId('alloc-s1'),
          reservationId: asReservationId('res-split'),
          tenantId: TENANT_A,
          productId: PROD_1,
          batchId: BATCH_EARLY,
          baseUnitId: UNIT_EA,
        },
        allocatedQty: '1000',
        consumedQty: '0',
        releasedQty: '0',
        status: ReservationAllocationStatus.Active,
        version: 1,
      },
      {
        identity: {
          id: asReservationAllocationId('alloc-s2'),
          reservationId: asReservationId('res-split'),
          tenantId: TENANT_A,
          productId: PROD_1,
          batchId: BATCH_LATE,
          baseUnitId: UNIT_EA,
        },
        allocatedQty: '1000',
        consumedQty: '0',
        releasedQty: '0',
        status: ReservationAllocationStatus.Active,
        version: 1,
      },
    ],
    createdAt: TS,
    createdBy: ACTOR,
  };
  await storeReservation(stack.reservationRepo!, splitRes);

  const blockedSplit = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  assert.equal(blockedSplit.ok, false);
  if (!blockedSplit.ok) {
    assert.equal(blockedSplit.status, 'unresolved_reservations');
    assert.equal(blockedSplit.issues[0].code, 'CROSS_WAREHOUSE_RESERVATION_SPLIT_UNSUPPORTED');
  }
});

// ---------------------------------------------------------------------------
// 14. Planning operations leave ledger, projections, and reservations unchanged
// ---------------------------------------------------------------------------

test('14. availability, FEFO, and reservation planning never mutate ledger, projections, or reservations', async () => {
  const attrs: ReservationAllocationWarehouseAttribution[] = [
    {
      mode: 'attributed',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      reservationId: asReservationId('res-ro'),
      allocationId: asReservationAllocationId('alloc-ro'),
      productId: PROD_1,
      batchId: BATCH_EARLY,
    },
  ];
  const stack = await makeBaseStack(attrs);
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));

  const mv = makeMovement({
    id: 'mv-ro',
    txId: 'tx-ro',
    sequence: '1',
    quantity: '6000',
    balanceBefore: '0',
    balanceAfter: '6000',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-ro', 'mv-ro'), mv, [
    makeBatchLeg(mv, BATCH_EARLY, '6000'),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);
  await storeReservation(
    stack.reservationRepo!,
    makeReservationRecord({
      id: 'res-ro',
      allocId: 'alloc-ro',
      batchId: BATCH_EARLY,
      qty: '2000',
    }),
  );

  const ledgerBefore = await stack.ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  const projBefore = stack.projectionStore.listPositionsByProduct(TENANT_A, PROD_1);
  const resBefore = await stack.reservationRepo!.listCommitmentsByProduct(TENANT_A, PROD_1);
  assert.equal(resBefore.ok, true);

  const a = await stack.service.getWarehouseAvailability(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
  });
  const f = await stack.service.planWarehouseFefo(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '2500',
    businessDate: BUSINESS_DATE,
    policy: { expiryBoundaryPolicy: ExpiryBoundaryPolicy.After, expiryTrackingRequired: true },
  });
  const r = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: '2500',
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
  });

  assert.equal(a.ok && a.isReadOnly && !a.mutatedState && !a.executionAuthorized, true);
  assert.equal(f.ok && f.isReadOnly && !f.mutatedState && !f.executionAuthorized, true);
  assert.equal(r.ok && r.isReadOnly && !r.mutatedState && !r.executionAuthorized, true);

  const ledgerAfter = await stack.ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  const projAfter = stack.projectionStore.listPositionsByProduct(TENANT_A, PROD_1);
  const resAfter = await stack.reservationRepo!.listCommitmentsByProduct(TENANT_A, PROD_1);

  assert.deepEqual(ledgerAfter, ledgerBefore);
  assert.deepEqual(projAfter, projBefore);
  assert.deepEqual(resAfter, resBefore);
  // Sanity: projection key structure remains intact
  const key = buildWarehouseProjectionPositionKey({
    warehouseScope: 'attributed',
    position: {
      trackingMode: 'batch_tracked',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      productId: PROD_1,
      batchId: BATCH_EARLY,
    },
  });
  assert.equal(stack.projectionStore.getPosition(TENANT_A, key)?.availableQty, '6000');
});

// ---------------------------------------------------------------------------
// 15. Deterministic replay and exact BigInt precision (QUANTITY_SCALE = 1000)
// ---------------------------------------------------------------------------

test('15. deterministic replay preserves exact BigInt scaled quantities beyond IEEE-754 float precision', async () => {
  const attrs: ReservationAllocationWarehouseAttribution[] = [
    {
      mode: 'attributed',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      reservationId: asReservationId('res-big'),
      allocationId: asReservationAllocationId('alloc-big'),
      productId: PROD_1,
      batchId: BATCH_EARLY,
    },
  ];
  const stack = await makeBaseStack(attrs);
  await stack.batchRepo.registerBatch(makeBatch(BATCH_EARLY, '2027-06-01'));

  const bigPhysical = '9007199254740993'; // 2^53 + 1 (loses precision in JS float!)
  const bigReserved = '1000000000000002';
  const bigRequest = '8007199254740991'; // exact physical - reserved

  const mv = makeMovement({
    id: 'mv-big',
    txId: 'tx-big',
    sequence: '1',
    quantity: bigPhysical,
    balanceBefore: '0',
    balanceAfter: bigPhysical,
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(stack.ledgerRepo, makeTx('tx-big', 'mv-big'), mv, [
    makeBatchLeg(mv, BATCH_EARLY, bigPhysical),
  ]);
  await stack.projectionService.rebuildProductFromLedger(makeCtx(), PROD_1);
  await storeReservation(
    stack.reservationRepo!,
    makeReservationRecord({
      id: 'res-big',
      allocId: 'alloc-big',
      batchId: BATCH_EARLY,
      qty: bigReserved,
    }),
  );

  const run1 = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: bigRequest,
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
  });
  const run2 = await stack.service.planWarehouseReservation(makeCtx(), {
    warehouseId: WH_1,
    productId: PROD_1,
    requestedQuantity: bigRequest,
    businessDate: BUSINESS_DATE,
    expiryTrackingRequired: true,
  });

  assert.equal(run1.ok, true);
  assert.equal(run2.ok, true);
  if (run1.ok && run2.ok) {
    assert.deepEqual(run1, run2);
    assert.equal(run1.availabilitySnapshot.totalPhysicalAvailableQty, bigPhysical);
    assert.equal(run1.availabilitySnapshot.totalActiveReservedQty, bigReserved);
    assert.equal(run1.availabilitySnapshot.totalNetAvailableQty, bigRequest);
    assert.equal(run1.reservationPlan.status, 'allocated');
    assert.equal(run1.warehouseAllocations[0].allocatedQty, bigRequest);
    assert.equal(run1.warehouseAllocations[0].availableAfterPlannedQty, '0');
  }
});
