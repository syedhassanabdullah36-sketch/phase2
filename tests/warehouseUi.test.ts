import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  ActorKind,
  ExpiryBoundaryPolicy,
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  ReservationAllocationStatus,
  ReservationStatus,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  WAREHOUSE_PERMISSIONS,
  WarehouseLifecycleStatus,
  BatchLifecycleStatus,
  asBatchId,
  asInventoryPostingId,
  asInventoryTransactionId,
  asOrderReferenceId,
  asProductId,
  asReservationAllocationId,
  asReservationId,
  asStockMovementId,
  asUnitId,
  asWarehouseId,
  type AuthPrincipal,
  type BatchLinkedMovementRef,
  type MovementWarehouseAttribution,
  type ProductBatchRecord,
  type ReservationRecord,
  type StockMovementRecord,
  type StockTransactionRecord,
  type TenantId,
  type WarehouseId,
  type WarehouseRecord,
} from '../src/shared/index.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { InMemoryIdempotencyStore } from '../server/modules/core-distribution/catalogue/router.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { InMemoryReservationRepository } from '../server/modules/core-distribution/inventory/inMemoryReservationRepository.ts';
import { InMemoryWarehouseRepository } from '../server/modules/core-distribution/inventory/inMemoryWarehouseRepository.ts';
import {
  InMemoryWarehouseReservationAttributionSource,
  WarehouseAvailabilityPlanningService,
  type ReservationAllocationWarehouseAttribution,
} from '../server/modules/core-distribution/inventory/warehouseAvailabilityPlanning.ts';
import {
  InMemoryWarehouseStockProjectionStore,
  WarehouseStockProjectionService,
  buildWarehouseProjectionPositionKey,
} from '../server/modules/core-distribution/inventory/warehouseProjection.ts';
import { WarehouseRegistryService } from '../server/modules/core-distribution/inventory/warehouseRegistryService.ts';
import {
  WarehouseApiError,
  createWarehouse,
  formatWarehouseErrorMessage,
  generateIdempotencyKey,
  getWarehouse,
  getWarehouseAvailability,
  getWarehouseInventoryPositions,
  isWarehouseAbortedError,
  listWarehouses,
  planWarehouseFefo,
  planWarehouseReservation,
} from '../src/services/warehouseClient.ts';
import { WarehousesView } from '../src/components/warehouses/WarehousesView.tsx';
import { WarehouseRegistryPanel } from '../src/components/warehouses/WarehouseRegistryPanel.tsx';
import { WarehouseInventoryPanel } from '../src/components/warehouses/WarehouseInventoryPanel.tsx';
import { WarehousePlanningPanel } from '../src/components/warehouses/WarehousePlanningPanel.tsx';
import {
  WarehouseAuthRequiredBanner,
  WarehouseForbiddenBanner,
  WarehouseNotFoundNotice,
  WarehousePlanningBlockedNotice,
  WarehouseTrustStatusSummary,
  formatWarehouseQuantity,
} from '../src/components/warehouses/warehouseUiHelpers.tsx';

const TENANT_A = 'tenant-whui-alpha' as TenantId;
const TENANT_B = 'tenant-whui-beta' as TenantId;
const PROD_1 = asProductId('prod-whui-1');
const PROD_EMPTY = asProductId('prod-whui-empty');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('batch-whui-1');
const BATCH_2 = asBatchId('batch-whui-2');
const WH_A1 = asWarehouseId('wh-ui-a1');
const WH_A2 = asWarehouseId('wh-ui-a2');
const WH_B1 = asWarehouseId('wh-ui-b1');
const WH_MISSING = asWarehouseId('wh-ui-missing');
const TS = '2026-12-20T08:00:00.000Z';
const BUSINESS_DATE = '2026-12-20';

const ALL_PERMS = [
  ...Object.values(WAREHOUSE_PERMISSIONS),
  ...Object.values(INVENTORY_PERMISSIONS),
];

function makePrincipal(tenantId: TenantId, actorId: string): AuthPrincipal {
  return {
    actorId,
    actorKind: ActorKind.HumanUser,
    tenantId,
    roleIds: ['warehouse_manager'],
    permissions: ALL_PERMS,
  };
}

function makeWarehouse(
  id: WarehouseId,
  code: string,
  tenantId: TenantId,
  nameUr: string | null = 'مرکزی گودام',
): WarehouseRecord {
  return {
    identity: { id, tenantId, code, nameEn: `Warehouse ${code}`, nameUr },
    lifecycle: {
      status: WarehouseLifecycleStatus.Active,
      statusReason: null,
      version: 1,
      updatedAt: TS,
      updatedBy: 'seed-actor',
    },
    createdAt: TS,
    createdBy: 'seed-actor',
  };
}

function makeBatch(
  tenantId: TenantId,
  batchId: ReturnType<typeof asBatchId>,
  expiryDate: string,
): ProductBatchRecord {
  const num = batchId.toUpperCase();
  return {
    identity: {
      id: batchId,
      tenantId,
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
      status: BatchLifecycleStatus.Active,
      statusReason: null,
      firstReceivedAt: TS,
      version: 1,
      updatedAt: TS,
      updatedBy: 'seed-actor',
    },
    createdAt: TS,
    createdBy: 'seed-actor',
  };
}

function makeTx(tenantId: TenantId, id: string, mvId: string): StockTransactionRecord {
  return {
    id: asInventoryTransactionId(id),
    tenantId,
    transactionType: InventoryTransactionType.Receipt,
    status: InventoryTransactionStatus.Posted,
    referenceType: InventoryReferenceType.Grn,
    referenceId: `grn-${id}`,
    reason: 'P3.6.8 UI fixture',
    actorId: 'seed-actor',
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
  readonly tenantId: TenantId;
  readonly id: string;
  readonly txId: string;
  readonly sequence: string;
  readonly quantity: string;
  readonly balanceBefore: string;
  readonly balanceAfter: string;
  readonly warehouseAttribution?: MovementWarehouseAttribution;
}): StockMovementRecord {
  return {
    id: asStockMovementId(opts.id),
    tenantId: opts.tenantId,
    transactionId: asInventoryTransactionId(opts.txId),
    sequence: opts.sequence,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    movementType: StockMovementType.Receipt,
    direction: StockMovementDirection.In,
    quantity: opts.quantity,
    bucket: StockBucket.Available,
    balanceBefore: opts.balanceBefore,
    balanceAfter: opts.balanceAfter,
    packagingTrace: null,
    reversesMovementId: null,
    reason: 'P3.6.8 UI fixture',
    referenceType: InventoryReferenceType.Grn,
    referenceId: `grn-${opts.txId}`,
    actorId: 'seed-actor',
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
        openingStockScopeKeys: [],
        idempotencyRecord: {
          tenantId: tx.tenantId,
          operation: 'p368_fixture',
          idempotencyKey: tx.idempotencyKey,
          scopedKey: JSON.stringify([tx.tenantId, 'p368_fixture', tx.idempotencyKey]),
          requestHash: crypto.createHash('sha256').update(tx.id).digest('hex'),
          transactionId: tx.id,
          postingId: tx.postingId!,
          responsePayloadJson: '{}',
          createdAt: TS,
        },
      });
    },
  );
}

function makeActiveReservation(
  tenantId: TenantId,
  id: string,
  allocId: string,
  batchId: ReturnType<typeof asBatchId>,
  qty: string,
): ReservationRecord {
  return {
    identity: {
      id: asReservationId(id),
      tenantId,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      referenceType: InventoryReferenceType.Order,
      referenceId: asOrderReferenceId(`ord-${id}`),
      referenceLineId: 'line-1',
    },
    lifecycle: {
      status: ReservationStatus.Active,
      requestedQty: qty,
      reservedQty: qty,
      consumedQty: '0',
      releasedQty: '0',
      expiresAt: null,
      version: 1,
      updatedAt: TS,
      updatedBy: 'seed-actor',
      lastReason: 'Order confirmed',
    },
    allocations: [
      {
        identity: {
          id: asReservationAllocationId(allocId),
          reservationId: asReservationId(id),
          tenantId,
          productId: PROD_1,
          batchId,
          baseUnitId: UNIT_EA,
        },
        allocatedQty: qty,
        consumedQty: '0',
        releasedQty: '0',
        status: ReservationAllocationStatus.Active,
        version: 1,
      },
    ],
    createdAt: TS,
    createdBy: 'seed-actor',
  };
}

const TEST_TOKENS: Readonly<Record<string, AuthPrincipal>> = {
  'Bearer alpha-wh1': makePrincipal(TENANT_A, 'actor-alpha-wh1'),
  'Bearer beta-wh1': makePrincipal(TENANT_B, 'actor-beta-wh1'),
};

const ACCESS_MAP: Readonly<Record<string, readonly WarehouseId[]>> = {
  'actor-alpha-wh1': [WH_A1],
  'actor-beta-wh1': [WH_B1],
};

async function startServer(options: {
  readonly withAuth?: boolean;
  readonly withWarehouseAccess?: boolean;
  readonly initialWarehouseStatus?: WarehouseLifecycleStatus;
  readonly seedInventory?: boolean;
} = {}) {
  const warehouseRepo = new InMemoryWarehouseRepository();
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const projectionStore = new InMemoryWarehouseStockProjectionStore();
  const projectionService = new WarehouseStockProjectionService({
    ledgerRepository: ledgerRepo,
    store: projectionStore,
    clock: () => TS,
  });
  const batchRepo = new InMemoryProductBatchRepository();
  const reservationRepo = new InMemoryReservationRepository();
  const attributions: ReservationAllocationWarehouseAttribution[] = [];

  await warehouseRepo.createWarehouse(TENANT_A, makeWarehouse(WH_A1, 'A-KHI-01', TENANT_A, 'کراچی مرکزی'));
  await warehouseRepo.createWarehouse(TENANT_A, makeWarehouse(WH_A2, 'A-LHR-02', TENANT_A, 'لاہور گودام'));
  await warehouseRepo.createWarehouse(TENANT_B, makeWarehouse(WH_B1, 'B-ISB-01', TENANT_B, 'اسلام آباد'));

  if (options.seedInventory) {
    await batchRepo.registerBatch(makeBatch(TENANT_A, BATCH_1, '2027-02-15'));
    await batchRepo.registerBatch(makeBatch(TENANT_A, BATCH_2, '2027-06-30'));

    const q1 = '9007199254740993';
    const q2 = '5000';
    const qRes = '1000000000000002';

    const mv1 = makeMovement({
      tenantId: TENANT_A,
      id: 'mv-ui-1',
      txId: 'tx-ui-1',
      sequence: '1',
      quantity: q1,
      balanceBefore: '0',
      balanceAfter: q1,
      warehouseAttribution: {
        mode: 'attributed',
        warehouseRef: { tenantId: TENANT_A, warehouseId: WH_A1 },
      },
    });
    const mv2 = makeMovement({
      tenantId: TENANT_A,
      id: 'mv-ui-2',
      txId: 'tx-ui-2',
      sequence: '2',
      quantity: q2,
      balanceBefore: q1,
      balanceAfter: (BigInt(q1) + BigInt(q2)).toString(),
      warehouseAttribution: {
        mode: 'attributed',
        warehouseRef: { tenantId: TENANT_A, warehouseId: WH_A1 },
      },
    });
    const mvLegacy = makeMovement({
      tenantId: TENANT_A,
      id: 'mv-ui-legacy',
      txId: 'tx-ui-legacy',
      sequence: '3',
      quantity: '7000',
      balanceBefore: (BigInt(q1) + BigInt(q2)).toString(),
      balanceAfter: (BigInt(q1) + BigInt(q2) + 7000n).toString(),
      // Intentionally unattributed legacy movement
    });

    await commitFixture(ledgerRepo, makeTx(TENANT_A, 'tx-ui-1', 'mv-ui-1'), mv1, [
      makeBatchLeg(mv1, BATCH_1, q1),
    ]);
    await commitFixture(ledgerRepo, makeTx(TENANT_A, 'tx-ui-2', 'mv-ui-2'), mv2, [
      makeBatchLeg(mv2, BATCH_2, q2),
    ]);
    await commitFixture(ledgerRepo, makeTx(TENANT_A, 'tx-ui-legacy', 'mv-ui-legacy'), mvLegacy, [
      makeBatchLeg(mvLegacy, BATCH_1, '7000'),
    ]);

    await projectionService.rebuildProductFromLedger(
      { principal: makePrincipal(TENANT_A, 'seed-actor'), targetTenantId: TENANT_A },
      PROD_1,
    );

    const resA1 = makeActiveReservation(TENANT_A, 'res-ui-1', 'alloc-ui-1', BATCH_1, qRes);
    await reservationRepo.createCommitment({
      tenantId: TENANT_A,
      reservation: resA1,
      idempotency: {
        tenantId: TENANT_A,
        operation: 'create',
        idempotencyKey: 'idem-res-ui-1',
        requestHash: crypto.createHash('sha256').update('res-ui-1').digest('hex'),
      },
    });

    attributions.push({
      mode: 'attributed',
      tenantId: TENANT_A,
      warehouseId: WH_A1,
      reservationId: asReservationId('res-ui-1'),
      allocationId: asReservationAllocationId('alloc-ui-1'),
      productId: PROD_1,
      batchId: BATCH_1,
    });
  }

  const planningService = new WarehouseAvailabilityPlanningService({
    warehouseRepository: warehouseRepo,
    ledgerRepository: ledgerRepo,
    projectionStore,
    projectionService,
    batchRepository: batchRepo,
    reservationRepository: reservationRepo,
    reservationAttributionSource: new InMemoryWarehouseReservationAttributionSource(attributions),
  });

  const app = createApiApp(loadServerEnv({ NODE_ENV: 'test' }), {
    warehouseRepository: warehouseRepo,
    warehouseRegistryService: new WarehouseRegistryService(warehouseRepo),
    stockLedgerRepository: ledgerRepo,
    warehouseProjectionStore: projectionStore,
    warehouseProjectionService: projectionService,
    warehouseAvailabilityPlanningService: planningService,
    warehouseIdempotencyStore: new InMemoryIdempotencyStore(),
    initialWarehouseStatus: options.initialWarehouseStatus,
    warehouseClock: () => TS,
    resolvePrincipal:
      options.withAuth === false
        ? undefined
        : (req) => {
            const h = req.header('authorization');
            return h ? (TEST_TOKENS[h] ?? null) : null;
          },
    resolveWarehouseAccess:
      options.withWarehouseAccess === false
        ? undefined
        : (_req, principal) => ACCESS_MAP[principal.actorId] ?? null,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    projectionStore,
    reservationRepo,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

test('warehouseClient: registry list, detail, create (201, replay 200, conflict 409, unconfigured 501) and zero client tenant/permission headers', async () => {
  const srvUnconfigured = await startServer({ initialWarehouseStatus: undefined });
  try {
    await assert.rejects(
      () =>
        createWarehouse(
          { code: 'WH-NEW-01', nameEn: 'New Depot' },
          generateIdempotencyKey(),
          { baseUrl: srvUnconfigured.baseUrl, headers: { Authorization: 'Bearer alpha-wh1' } },
        ),
      (err: unknown) =>
        err instanceof WarehouseApiError &&
        err.statusCode === 501 &&
        err.warehouseCode === 'INITIAL_WAREHOUSE_STATUS_UNCONFIGURED',
    );
  } finally {
    await srvUnconfigured.close();
  }

  const srv = await startServer({ initialWarehouseStatus: WarehouseLifecycleStatus.Active });
  try {
    const recordedRequests: Array<{ url: string; headers: Headers; body: string | null }> = [];
    const spyingFetch: typeof fetch = async (input, init) => {
      recordedRequests.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? init.body : null,
      });
      return globalThis.fetch(input, init);
    };
    const opts = {
      baseUrl: srv.baseUrl,
      headers: { Authorization: 'Bearer alpha-wh1' },
      fetchImpl: spyingFetch,
    };

    const listed = await listWarehouses(opts);
    assert.equal(listed.data.total, 1);
    assert.equal(listed.data.items[0].identity.id, WH_A1);

    const detail = await getWarehouse(WH_A1, opts);
    assert.equal(detail.data.warehouse.identity.code, 'A-KHI-01');
    assert.equal(detail.data.warehouse.identity.nameUr, 'کراچی مرکزی');

    const key = generateIdempotencyKey();
    const created = await createWarehouse(
      { code: 'WH-NEW-01', nameEn: 'Multan Depot', nameUr: 'ملتان گودام' },
      key,
      opts,
    );
    assert.equal(created.statusCode, 201);
    assert.equal(created.data.replayed, false);
    assert.equal(created.data.warehouse.lifecycle.status, WarehouseLifecycleStatus.Active);

    const replayed = await createWarehouse(
      { code: 'WH-NEW-01', nameEn: 'Multan Depot', nameUr: 'ملتان گودام' },
      key,
      opts,
    );
    assert.equal(replayed.statusCode, 200);
    assert.equal(replayed.data.replayed, true);

    await assert.rejects(
      () => createWarehouse({ code: 'WH-OTHER', nameEn: 'Other' }, key, opts),
      (err: unknown) =>
        err instanceof WarehouseApiError &&
        err.statusCode === 409 &&
        err.warehouseCode === 'IDEMPOTENCY_CONFLICT',
    );

    // Confirm client never sent tenantId header, query param, body field, or permission list
    for (const r of recordedRequests) {
      assert.equal(r.headers.has('x-tenant-id'), false);
      assert.equal(r.url.includes('tenantId'), false);
      if (r.body) {
        const parsed = JSON.parse(r.body) as Record<string, unknown>;
        assert.equal('tenantId' in parsed, false);
        assert.equal('permissions' in parsed, false);
        assert.equal('status' in parsed, false);
      }
    }
  } finally {
    await srv.close();
  }
});

test('warehouseClient: fail-closed 401, 403 WAREHOUSE_ACCESS_UNAVAILABLE, and non-disclosing 404', async () => {
  const srvNoAuth = await startServer({ withAuth: false });
  try {
    await assert.rejects(
      () => listWarehouses({ baseUrl: srvNoAuth.baseUrl }),
      (err: unknown) => err instanceof WarehouseApiError && err.statusCode === 401,
    );
  } finally {
    await srvNoAuth.close();
  }

  const srvNoAccess = await startServer({ withWarehouseAccess: false });
  try {
    await assert.rejects(
      () =>
        listWarehouses({
          baseUrl: srvNoAccess.baseUrl,
          headers: { Authorization: 'Bearer alpha-wh1' },
        }),
      (err: unknown) =>
        err instanceof WarehouseApiError &&
        err.statusCode === 403 &&
        err.warehouseCode === 'WAREHOUSE_ACCESS_UNAVAILABLE',
    );
  } finally {
    await srvNoAccess.close();
  }

  const srv = await startServer();
  try {
    const opts = { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-wh1' } };
    const messages: string[] = [];
    for (const id of [WH_A2, WH_B1, WH_MISSING]) {
      await assert.rejects(
        () => getWarehouse(id, opts),
        (err: unknown) => {
          assert.ok(err instanceof WarehouseApiError);
          assert.equal(err.statusCode, 404);
          messages.push(formatWarehouseErrorMessage(err));
          return true;
        },
      );
    }
    assert.deepEqual(messages, [
      'Warehouse not found or inaccessible.',
      'Warehouse not found or inaccessible.',
      'Warehouse not found or inaccessible.',
    ]);
  } finally {
    await srv.close();
  }
});

test('warehouseClient: positions, legacy separation, exact BigInt planning previews, and 409 blocked on stale data', async () => {
  const srv = await startServer({ seedInventory: true });
  try {
    const opts = { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-wh1' } };

    // 1. Trusted positions with legacy unassigned strictly separated
    const posRes = await getWarehouseInventoryPositions(WH_A1, PROD_1, opts);
    assert.equal(posRes.data.availabilityTrusted, true);
    assert.equal(posRes.data.freshnessStatus, 'fresh');
    assert.equal(posRes.data.completeness.isComplete, true);
    assert.equal(posRes.data.excludedLegacyPositionCount, 1);
    assert.equal(posRes.data.positions.length, 2);
    const b1 = posRes.data.positions.find(
      (p) => p.identity.warehouseScope === 'attributed' && p.identity.position.batchId === BATCH_1,
    );
    assert.ok(b1);
    assert.equal(b1.availableQty, '9007199254740993');
    assert.equal(formatWarehouseQuantity(b1.availableQty), '9007199254740.993');

    // 2. Missing projection NEVER becomes zero stock
    const emptyRes = await getWarehouseInventoryPositions(WH_A1, PROD_EMPTY, opts);
    assert.equal(emptyRes.data.hasProjectedPositions, false);
    assert.equal(emptyRes.data.availabilityTrusted, false);
    assert.equal(emptyRes.data.positions.length, 0);
    assert.equal(emptyRes.data.freshnessStatus, 'missing_projection');

    // 3. Availability snapshot exact BigInt netting: (9007199254740993 + 5000) - 1000000000000002 = 8007199254740991 on BATCH_1
    const avail = await getWarehouseAvailability(WH_A1, PROD_1, opts);
    assert.equal(avail.data.isReadOnly, true);
    assert.equal(avail.data.mutatedState, false);
    assert.equal(avail.data.executionAuthorized, false);
    assert.equal(avail.data.reservationSubtractedOnce, true);
    assert.equal(avail.data.totalPhysicalAvailableQty, '9007199254745993');
    const b1Avail = avail.data.positions.find((p) => p.batchId === BATCH_1);
    assert.ok(b1Avail);
    assert.equal(b1Avail.netAvailableQty, '8007199254740991');
    assert.equal(formatWarehouseQuantity(b1Avail.netAvailableQty), '8007199254740.991');

    // 4. FEFO plan preview (non-persistent)
    const fefo = await planWarehouseFefo(
      WH_A1,
      {
        productId: PROD_1,
        requestedQuantity: '2000',
        businessDate: BUSINESS_DATE,
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
        },
        deductActiveReservations: true,
      },
      opts,
    );
    assert.equal(fefo.data.isReadOnly, true);
    assert.equal(fefo.data.mutatedState, false);
    assert.equal(fefo.data.fefoPlan.partialIssueAuthorized, false);
    assert.equal(fefo.data.fefoPlan.status, 'allocated');
    assert.equal(fefo.data.fefoPlan.allocations[0].batchId, BATCH_1);

    // 5. Reservation plan preview (non-persistent; does not create reservation records)
    const beforeReservations = await srv.reservationRepo.listCommitmentsByProduct(TENANT_A, PROD_1);
    const resPlan = await planWarehouseReservation(
      WH_A1,
      {
        productId: PROD_1,
        requestedQuantity: '3000',
        businessDate: BUSINESS_DATE,
        expiryTrackingRequired: true,
      },
      opts,
    );
    assert.equal(resPlan.data.isReadOnly, true);
    assert.equal(resPlan.data.mutatedState, false);
    assert.equal(resPlan.data.executionAuthorized, false);
    assert.equal(resPlan.data.reservationPlan.status, 'allocated');
    const afterReservations = await srv.reservationRepo.listCommitmentsByProduct(TENANT_A, PROD_1);
    assert.equal(beforeReservations.ok, true);
    assert.equal(afterReservations.ok, true);
    if (beforeReservations.ok && afterReservations.ok) {
      assert.equal(afterReservations.data.length, beforeReservations.data.length);
    }

    // 6. Corrupt BATCH_2 projection checkpoint behind authoritative seq '2' -> stale & 409 blocked
    const b2Key = buildWarehouseProjectionPositionKey({
      warehouseScope: 'attributed',
      position: {
        trackingMode: 'batch_tracked',
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        productId: PROD_1,
        batchId: BATCH_2,
      },
    });
    const storedB2 = srv.projectionStore.getPosition(TENANT_A, b2Key);
    assert.ok(storedB2);
    srv.projectionStore.__testOnlyOverwritePosition({
      ...storedB2,
      lastProcessedSequence: '1',
    });

    const stalePos = await getWarehouseInventoryPositions(WH_A1, PROD_1, opts);
    assert.equal(stalePos.data.availabilityTrusted, false);
    assert.equal(stalePos.data.freshnessStatus, 'mixed');

    await assert.rejects(
      () => getWarehouseAvailability(WH_A1, PROD_1, opts),
      (err: unknown) =>
        err instanceof WarehouseApiError &&
        err.statusCode === 409 &&
        err.planningStatus === 'stale_projection' &&
        err.issueCodes.length > 0,
    );
  } finally {
    await srv.close();
  }
});

test('formatters & error classifier handle all P3.6.8 states cleanly', () => {
  assert.equal(formatWarehouseQuantity('9007199254740993125'), '9007199254740993.125');
  assert.equal(formatWarehouseQuantity(null), '—');
  assert.equal(
    isWarehouseAbortedError(
      new WarehouseApiError({ message: 'cancelled', statusCode: 0, apiCode: 'ABORTED' }),
    ),
    true,
  );
  assert.match(
    formatWarehouseErrorMessage(
      new WarehouseApiError({ message: 'x', statusCode: 401, apiCode: 'UNAUTHORIZED' as never }),
    ),
    /401/,
  );
  assert.match(
    formatWarehouseErrorMessage(
      new WarehouseApiError({
        message: 'x',
        statusCode: 403,
        apiCode: 'FORBIDDEN' as never,
        warehouseCode: 'WAREHOUSE_ACCESS_UNAVAILABLE',
      }),
    ),
    /unavailable on the server/i,
  );
  assert.equal(
    formatWarehouseErrorMessage(
      new WarehouseApiError({ message: 'secret detail', statusCode: 404, apiCode: 'NOT_FOUND' as never }),
    ),
    'Warehouse not found or inaccessible.',
  );
});

test('SSR & accessibility checks: WarehousesView, Registry, Inventory, Planning, Notices & zero excluded controls', () => {
  const sampleWh = makeWarehouse(WH_A1, 'A-KHI-01', TENANT_A, 'کراچی مرکزی');

  const viewHtml = renderToStaticMarkup(
    React.createElement(WarehousesView, { contextKey: TENANT_A, initialTab: 'registry' }),
  );
  assert.match(viewHtml, /role="tablist"/);
  assert.match(viewHtml, /role="tab"/);
  assert.match(viewHtml, /aria-selected="true"/);
  assert.match(viewHtml, /Registry/);
  assert.match(viewHtml, /Inventory Overview/);
  assert.match(viewHtml, /Planning Preview/);
  assert.match(viewHtml, /Read-Only Inventory &amp; Restricted Lifecycle Boundary/);

  // Ensure excluded mutation/lifecycle buttons are NOT present anywhere
  assert.doesNotMatch(viewHtml, /<button[^>]*>[^<]*Deactivate/i);
  assert.doesNotMatch(viewHtml, /<button[^>]*>[^<]*Reactivate/i);
  assert.doesNotMatch(viewHtml, /<button[^>]*>[^<]*Delete/i);
  assert.doesNotMatch(viewHtml, /<button[^>]*>[^<]*Transfer/i);
  assert.doesNotMatch(viewHtml, /<button[^>]*>[^<]*Post Stock/i);
  assert.doesNotMatch(viewHtml, /<button[^>]*>[^<]*Reserve Stock/i);
  assert.doesNotMatch(viewHtml, /<button[^>]*>[^<]*Van Inventory/i);

  const registryHtml = renderToStaticMarkup(
    React.createElement(WarehouseRegistryPanel, {
      contextKey: TENANT_A,
      warehouses: [sampleWh],
      listLoading: false,
      listError: null,
      selectedWarehouseId: WH_A1,
      onRefreshList: () => {},
      onSelectWarehouse: () => {},
      onInspectInventory: () => {},
      onPreviewPlanning: () => {},
      onAuthFailure: () => {},
    }),
  );
  assert.match(registryHtml, /A-KHI-01/);
  assert.match(registryHtml, /dir="rtl"[^>]*>کراچی مرکزی/);
  assert.match(registryHtml, /dir="ltr"/);
  assert.match(registryHtml, /htmlFor|for="warehouse-create-code"/);

  const invHtml = renderToStaticMarkup(
    React.createElement(WarehouseInventoryPanel, {
      contextKey: TENANT_A,
      warehouses: [sampleWh],
      selectedWarehouseId: '',
      onSelectWarehouse: () => {},
      onAuthFailure: () => {},
    }),
  );
  assert.match(invHtml, /Select a warehouse…/);
  assert.match(invHtml, /for="warehouse-inv-product-id"/);

  const planHtml = renderToStaticMarkup(
    React.createElement(WarehousePlanningPanel, {
      contextKey: TENANT_A,
      warehouses: [sampleWh],
      selectedWarehouseId: '',
      onSelectWarehouse: () => {},
      onAuthFailure: () => {},
    }),
  );
  assert.match(planHtml, /Non-Persistent Planning Preview/);
  assert.match(planHtml, /role="radiogroup"/);
  assert.match(planHtml, /Select a warehouse…/);

  // Notices SSR verification
  assert.match(
    renderToStaticMarkup(
      React.createElement(WarehouseAuthRequiredBanner, { message: 'Sign in required', onRetry: () => {} }),
    ),
    /HTTP 401/,
  );
  assert.match(
    renderToStaticMarkup(
      React.createElement(WarehouseForbiddenBanner, {
        message: 'Scope unavailable',
        warehouseCode: 'WAREHOUSE_ACCESS_UNAVAILABLE',
      }),
    ),
    /Scope Unavailable \(HTTP 403\)/,
  );
  assert.match(
    renderToStaticMarkup(React.createElement(WarehouseNotFoundNotice, {})),
    /Warehouse not found or inaccessible\./,
  );
  assert.match(
    renderToStaticMarkup(
      React.createElement(WarehousePlanningBlockedNotice, {
        error: {
          message: 'Projection stale',
          planningStatus: 'stale_projection',
          issueCodes: ['STALE_CHECKPOINT'],
        },
      }),
    ),
    /Planning Preview Blocked \(HTTP 409\)/,
  );
  assert.match(
    renderToStaticMarkup(
      React.createElement(WarehouseTrustStatusSummary, {
        availabilityTrusted: false,
        freshnessStatus: 'missing_projection',
        completenessStatus: 'incomplete_missing_projection',
        hasProjectedPositions: false,
        trustReason: 'No projection exists',
      }),
    ),
    /Unavailable Projection Data/,
  );
  assert.match(
    renderToStaticMarkup(
      React.createElement(WarehouseTrustStatusSummary, {
        availabilityTrusted: true,
        freshnessStatus: 'fresh',
        completenessStatus: 'complete',
        hasProjectedPositions: true,
        trustReason: null,
      }),
    ),
    /Trusted Projection/,
  );
});
