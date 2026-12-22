import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';

import {
  ActorKind,
  ApiErrorCode,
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
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  ReservationAllocationStatus,
  ReservationStatus,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  WAREHOUSE_PERMISSIONS,
  WarehouseErrorCode,
  WarehouseLifecycleStatus,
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
import { StockLedgerService } from '../server/modules/core-distribution/inventory/service.ts';
import {
  InMemoryWarehouseReservationAttributionSource,
  WarehouseAvailabilityPlanningService,
  type ReservationAllocationWarehouseAttribution,
} from '../server/modules/core-distribution/inventory/warehouseAvailabilityPlanning.ts';
import {
  buildWarehouseProjectionPositionKey,
  InMemoryWarehouseStockProjectionStore,
  WarehouseStockProjectionService,
} from '../server/modules/core-distribution/inventory/warehouseProjection.ts';
import { WarehouseRegistryService } from '../server/modules/core-distribution/inventory/warehouseRegistryService.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = asProductId('prod-wh-api-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('batch-wh-1');
const BATCH_2 = asBatchId('batch-wh-2');
const WH_A1 = asWarehouseId('wh-alpha-1');
const WH_A2 = asWarehouseId('wh-alpha-2');
const WH_B1 = asWarehouseId('wh-beta-1');
const WH_MISSING = asWarehouseId('wh-nonexistent');
const TS = '2026-12-20T07:30:00.000Z';
const BUSINESS_DATE = '2026-12-20';

const ALL_WH_AND_INV_PERMS = [
  ...Object.values(WAREHOUSE_PERMISSIONS),
  ...Object.values(INVENTORY_PERMISSIONS),
];

function makePrincipal(
  tenantId: TenantId,
  actorId: string,
  overrides: Partial<AuthPrincipal> = {},
): AuthPrincipal {
  return {
    actorId,
    actorKind: ActorKind.HumanUser,
    tenantId,
    roleIds: ['warehouse_manager'],
    permissions: ALL_WH_AND_INV_PERMS,
    ...overrides,
  };
}

function makeWarehouse(
  id: WarehouseId,
  code: string,
  tenantId: TenantId,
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
    reason: 'P3.6.7 fixture',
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
  readonly bucket?: StockBucket;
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
    bucket: opts.bucket ?? StockBucket.Available,
    balanceBefore: opts.balanceBefore,
    balanceAfter: opts.balanceAfter,
    packagingTrace: null,
    reversesMovementId: null,
    reason: 'P3.6.7 fixture',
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
          operation: 'p367_fixture',
          idempotencyKey: tx.idempotencyKey,
          scopedKey: JSON.stringify([tx.tenantId, 'p367_fixture', tx.idempotencyKey]),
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

interface HttpJsonResult {
  readonly status: number;
  readonly body: any;
}

async function httpJson(
  baseUrl: string,
  method: string,
  path: string,
  options: {
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
  } = {},
): Promise<HttpJsonResult> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(options.headers ?? {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const body = await res.json();
  return { status: res.status, body };
}

interface TestHarness {
  readonly baseUrl: string;
  readonly warehouseRepo: InMemoryWarehouseRepository;
  readonly ledgerRepo: InMemoryStockLedgerRepository;
  readonly projectionStore: InMemoryWarehouseStockProjectionStore;
  readonly projectionService: WarehouseStockProjectionService;
  readonly batchRepo: InMemoryProductBatchRepository;
  readonly reservationRepo: InMemoryReservationRepository;
  readonly close: () => Promise<void>;
}

const TEST_TOKENS: Readonly<Record<string, AuthPrincipal>> = {
  'Bearer alpha-full': makePrincipal(TENANT_A, 'user-alpha-full'),
  'Bearer alpha-wh1-only': makePrincipal(TENANT_A, 'user-alpha-wh1'),
  'Bearer alpha-wh-read-only': makePrincipal(TENANT_A, 'user-alpha-wh-read', {
    roleIds: ['viewer'],
    permissions: [WAREHOUSE_PERMISSIONS.READ],
  }),
  'Bearer alpha-inv-read-only': makePrincipal(TENANT_A, 'user-alpha-inv-read', {
    roleIds: ['inventory_viewer'],
    permissions: [INVENTORY_PERMISSIONS.READ],
  }),
  'Bearer alpha-no-perms': makePrincipal(TENANT_A, 'user-alpha-none', {
    roleIds: ['guest'],
    permissions: [],
  }),
  'Bearer alpha-ai': makePrincipal(TENANT_A, 'ai-agent-alpha', {
    actorKind: ActorKind.AiAgent,
    roleIds: ['assistant'],
    permissions: ALL_WH_AND_INV_PERMS,
  }),
  'Bearer beta-full': makePrincipal(TENANT_B, 'user-beta-full'),
  'Bearer malformed': makePrincipal('bad tenant!' as TenantId, 'bad/actor'),
};

const SERVER_SIDE_ACCESS_MAP: Readonly<Record<string, readonly WarehouseId[] | null>> = {
  'user-alpha-full': [WH_A1, WH_A2],
  'user-alpha-wh1': [WH_A1],
  'user-alpha-wh-read': [WH_A1],
  'user-alpha-inv-read': [WH_A1],
  'user-alpha-none': [WH_A1],
  'ai-agent-alpha': [WH_A1],
  // Deliberately include WH_A1 in beta's map to prove repository tenant isolation still blocks cross-tenant reads.
  'user-beta-full': [WH_B1, WH_A1],
};

async function startHarness(options: {
  readonly withAuth?: boolean;
  readonly withWarehouseAccess?: boolean;
  readonly malformedWarehouseAccess?: boolean;
  readonly initialWarehouseStatus?: WarehouseLifecycleStatus;
  readonly seedInventory?: boolean;
  readonly bigIntScenario?: boolean;
} = {}): Promise<TestHarness> {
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

  await warehouseRepo.createWarehouse(TENANT_A, makeWarehouse(WH_A1, 'A-KHI-01', TENANT_A));
  await warehouseRepo.createWarehouse(TENANT_A, makeWarehouse(WH_A2, 'A-LHR-02', TENANT_A));
  await warehouseRepo.createWarehouse(TENANT_B, makeWarehouse(WH_B1, 'B-ISB-01', TENANT_B));

  if (options.seedInventory) {
    await batchRepo.registerBatch(makeBatch(TENANT_A, BATCH_1, '2027-02-15'));
    await batchRepo.registerBatch(makeBatch(TENANT_A, BATCH_2, '2027-06-30'));
    await batchRepo.registerBatch(makeBatch(TENANT_B, BATCH_1, '2027-03-01'));

    const q1 = options.bigIntScenario ? '9007199254740993' : '10000';
    const q2 = '5000';
    const qRes = options.bigIntScenario ? '1000000000000002' : '3000';

    const mv1 = makeMovement({
      tenantId: TENANT_A,
      id: 'mv-a1',
      txId: 'tx-a1',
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
      id: 'mv-a2',
      txId: 'tx-a2',
      sequence: '2',
      quantity: q2,
      balanceBefore: q1,
      balanceAfter: (BigInt(q1) + BigInt(q2)).toString(),
      warehouseAttribution: {
        mode: 'attributed',
        warehouseRef: { tenantId: TENANT_A, warehouseId: WH_A1 },
      },
    });
    const mv3 = makeMovement({
      tenantId: TENANT_A,
      id: 'mv-a3',
      txId: 'tx-a3',
      sequence: '3',
      quantity: '7000',
      balanceBefore: (BigInt(q1) + BigInt(q2)).toString(),
      balanceAfter: (BigInt(q1) + BigInt(q2) + 7000n).toString(),
      warehouseAttribution: {
        mode: 'attributed',
        warehouseRef: { tenantId: TENANT_A, warehouseId: WH_A2 },
      },
    });
    const mvLegacy = makeMovement({
      tenantId: TENANT_A,
      id: 'mv-leg',
      txId: 'tx-leg',
      sequence: '4',
      quantity: '2000',
      balanceBefore: (BigInt(q1) + BigInt(q2) + 7000n).toString(),
      balanceAfter: (BigInt(q1) + BigInt(q2) + 9000n).toString(),
      warehouseAttribution: { mode: 'legacy_unassigned', warehouseRef: null },
    });
    const mvB1 = makeMovement({
      tenantId: TENANT_B,
      id: 'mv-b1',
      txId: 'tx-b1',
      sequence: '1',
      quantity: '4000',
      balanceBefore: '0',
      balanceAfter: '4000',
      warehouseAttribution: {
        mode: 'attributed',
        warehouseRef: { tenantId: TENANT_B, warehouseId: WH_B1 },
      },
    });

    await commitFixture(ledgerRepo, makeTx(TENANT_A, 'tx-a1', 'mv-a1'), mv1, [
      makeBatchLeg(mv1, BATCH_1, q1),
    ]);
    await commitFixture(ledgerRepo, makeTx(TENANT_A, 'tx-a2', 'mv-a2'), mv2, [
      makeBatchLeg(mv2, BATCH_2, q2),
    ]);
    await commitFixture(ledgerRepo, makeTx(TENANT_A, 'tx-a3', 'mv-a3'), mv3, [
      makeBatchLeg(mv3, BATCH_1, '7000'),
    ]);
    await commitFixture(ledgerRepo, makeTx(TENANT_A, 'tx-leg', 'mv-leg'), mvLegacy, [
      makeBatchLeg(mvLegacy, BATCH_1, '2000'),
    ]);
    await commitFixture(ledgerRepo, makeTx(TENANT_B, 'tx-b1', 'mv-b1'), mvB1, [
      makeBatchLeg(mvB1, BATCH_1, '4000'),
    ]);

    await projectionService.rebuildProductFromLedger(
      { principal: makePrincipal(TENANT_A, 'seed-actor'), targetTenantId: TENANT_A },
      PROD_1,
    );
    await projectionService.rebuildProductFromLedger(
      { principal: makePrincipal(TENANT_B, 'seed-actor'), targetTenantId: TENANT_B },
      PROD_1,
    );

    const resA1 = makeActiveReservation(TENANT_A, 'res-a1', 'alloc-a1', BATCH_1, qRes);
    const resA2 = makeActiveReservation(TENANT_A, 'res-a2', 'alloc-a2', BATCH_1, '1000');
    const createA1 = await reservationRepo.createCommitment({
      tenantId: TENANT_A,
      reservation: resA1,
      idempotency: {
        tenantId: TENANT_A,
        operation: 'create',
        idempotencyKey: 'idem-res-a1',
        requestHash: crypto.createHash('sha256').update('res-a1').digest('hex'),
      },
    });
    assert.equal(createA1.ok, true);
    const createA2 = await reservationRepo.createCommitment({
      tenantId: TENANT_A,
      reservation: resA2,
      idempotency: {
        tenantId: TENANT_A,
        operation: 'create',
        idempotencyKey: 'idem-res-a2',
        requestHash: crypto.createHash('sha256').update('res-a2').digest('hex'),
      },
    });
    assert.equal(createA2.ok, true);

    attributions.push(
      {
        mode: 'attributed',
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        reservationId: asReservationId('res-a1'),
        allocationId: asReservationAllocationId('alloc-a1'),
        productId: PROD_1,
        batchId: BATCH_1,
      },
      {
        mode: 'attributed',
        tenantId: TENANT_A,
        warehouseId: WH_A2,
        reservationId: asReservationId('res-a2'),
        allocationId: asReservationAllocationId('alloc-a2'),
        productId: PROD_1,
        batchId: BATCH_1,
      },
    );
  }

  const attributionSource = new InMemoryWarehouseReservationAttributionSource(attributions);
  const planningService = new WarehouseAvailabilityPlanningService({
    warehouseRepository: warehouseRepo,
    ledgerRepository: ledgerRepo,
    projectionStore,
    projectionService,
    batchRepository: batchRepo,
    reservationRepository: reservationRepo,
    reservationAttributionSource: attributionSource,
  });

  const env = loadServerEnv({ NODE_ENV: 'test' });
  const app = createApiApp(env, {
    warehouseRepository: warehouseRepo,
    warehouseRegistryService: new WarehouseRegistryService(warehouseRepo),
    stockLedgerRepository: ledgerRepo,
    warehouseProjectionStore: projectionStore,
    warehouseProjectionService: projectionService,
    warehouseAvailabilityPlanningService: planningService,
    warehouseIdempotencyStore: new InMemoryIdempotencyStore(),
    initialWarehouseStatus: options.initialWarehouseStatus,
    warehouseClock: () => TS,
    resolvePrincipal: options.withAuth
      ? (req) => {
          const authHeader = req.header('authorization');
          return authHeader ? (TEST_TOKENS[authHeader] ?? null) : null;
        }
      : undefined,
    resolveWarehouseAccess: options.withWarehouseAccess
      ? (_req, principal) => {
          if (options.malformedWarehouseAccess) {
            return ['bad warehouse!' as WarehouseId];
          }
          return SERVER_SIDE_ACCESS_MAP[principal.actorId] ?? null;
        }
      : undefined,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    warehouseRepo,
    ledgerRepo,
    projectionStore,
    projectionService,
    batchRepo,
    reservationRepo,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

// ---------------------------------------------------------------------------
// 1. Unauthenticated & Malformed Auth Fail-Closed
// ---------------------------------------------------------------------------

test('unauthenticated requests fail closed with 401 across every warehouse endpoint', async () => {
  const h = await startHarness({ withAuth: false });
  try {
    const calls: readonly [string, string, unknown?][] = [
      ['POST', '/api/warehouses', { code: 'NEW-1', nameEn: 'New WH' }],
      ['GET', '/api/warehouses'],
      ['GET', `/api/warehouses/${WH_A1}`],
      ['GET', `/api/warehouses/${WH_A1}/inventory/positions?productId=${PROD_1}`],
      ['GET', `/api/warehouses/${WH_A1}/inventory/availability/${PROD_1}`],
      [
        'POST',
        `/api/warehouses/${WH_A1}/inventory/fefo/plan`,
        {
          productId: PROD_1,
          requestedQuantity: '1000',
          policy: {
            expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
            expiryTrackingRequired: true,
          },
        },
      ],
      [
        'POST',
        `/api/warehouses/${WH_A1}/inventory/reservations/plan`,
        {
          productId: PROD_1,
          requestedQuantity: '1000',
          expiryTrackingRequired: true,
        },
      ],
    ];
    for (const [method, path, body] of calls) {
      const res = await httpJson(h.baseUrl, method, path, {
        headers: { 'x-tenant-id': TENANT_A, 'idempotency-key': 'k-unauth' },
        body,
      });
      assert.equal(res.status, 401, `${method} ${path} must return 401`);
      assert.equal(res.body.ok, false);
      assert.equal(res.body.error.code, ApiErrorCode.Unauthorized);
    }
  } finally {
    await h.close();
  }
});

test('malformed authentication principal fails closed with 401', async () => {
  const h = await startHarness({ withAuth: true, withWarehouseAccess: true });
  try {
    const res = await httpJson(h.baseUrl, 'GET', '/api/warehouses', {
      headers: { authorization: 'Bearer malformed' },
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, ApiErrorCode.Unauthorized);
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Authenticated Warehouse Creation, Idempotency & Policy Boundaries
// ---------------------------------------------------------------------------

test('POST /api/warehouses creates warehouse with Idempotency-Key, replays safely, rejects conflicts, AI actors, and missing policy', async () => {
  // Without explicit server-configured initialWarehouseStatus -> fails closed 501
  const hNoPolicy = await startHarness({ withAuth: true, withWarehouseAccess: true });
  try {
    const res = await httpJson(hNoPolicy.baseUrl, 'POST', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full', 'idempotency-key': 'wh-no-pol-1' },
      body: { code: 'NEW-01', nameEn: 'New Warehouse' },
    });
    assert.equal(res.status, 501);
    assert.equal(res.body.error.details.warehouseCode, 'INITIAL_WAREHOUSE_STATUS_UNCONFIGURED');
  } finally {
    await hNoPolicy.close();
  }

  // With explicit initialWarehouseStatus
  const h = await startHarness({
    withAuth: true,
    withWarehouseAccess: true,
    initialWarehouseStatus: WarehouseLifecycleStatus.Active,
  });
  try {
    // Missing Idempotency-Key -> 400
    const missingKey = await httpJson(h.baseUrl, 'POST', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full' },
      body: { code: 'NEW-01', nameEn: 'New Warehouse' },
    });
    assert.equal(missingKey.status, 400);
    assert.equal(missingKey.body.error.code, ApiErrorCode.IdempotencyRequired);

    // AI actor permanently denied on mutation -> 403
    const aiAttempt = await httpJson(h.baseUrl, 'POST', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-ai', 'idempotency-key': 'wh-ai-1' },
      body: { code: 'AI-01', nameEn: 'AI Warehouse' },
    });
    assert.equal(aiAttempt.status, 403);

    // Missing CREATE permission -> 403
    const readOnlyAttempt = await httpJson(h.baseUrl, 'POST', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-wh-read-only', 'idempotency-key': 'wh-ro-1' },
      body: { code: 'RO-01', nameEn: 'RO Warehouse' },
    });
    assert.equal(readOnlyAttempt.status, 403);

    // Happy path creation -> 201
    const created = await httpJson(h.baseUrl, 'POST', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full', 'idempotency-key': 'wh-create-1' },
      body: { code: 'KHI-NEW-01', nameEn: 'Karachi Annex', nameUr: 'کراچی گودام' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.ok, true);
    assert.equal(created.body.data.replayed, false);
    assert.equal(created.body.data.warehouse.identity.tenantId, TENANT_A);
    assert.equal(created.body.data.warehouse.identity.code, 'KHI-NEW-01');
    assert.equal(created.body.data.warehouse.lifecycle.status, WarehouseLifecycleStatus.Active);
    assert.equal(created.body.data.warehouse.createdBy, 'user-alpha-full');
    assert.equal(created.body.meta.tenantId, TENANT_A);

    // Exact replay -> 200 with same warehouse ID and replayed: true
    const replayed = await httpJson(h.baseUrl, 'POST', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full', 'idempotency-key': 'wh-create-1' },
      body: { code: 'KHI-NEW-01', nameEn: 'Karachi Annex', nameUr: 'کراچی گودام' },
    });
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.data.replayed, true);
    assert.equal(
      replayed.body.data.warehouse.identity.id,
      created.body.data.warehouse.identity.id,
    );

    // Conflicting replay -> 409 IDEMPOTENCY_CONFLICT
    const conflict = await httpJson(h.baseUrl, 'POST', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full', 'idempotency-key': 'wh-create-1' },
      body: { code: 'DIFFERENT-01', nameEn: 'Different' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error.details.warehouseCode, 'IDEMPOTENCY_CONFLICT');
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Trusted Tenant Context & Unknown/Untrusted Field Rejection
// ---------------------------------------------------------------------------

test('trusted tenant enforcement rejects query tenantId, body tenantId, and mismatched raw x-tenant-id header', async () => {
  const h = await startHarness({
    withAuth: true,
    withWarehouseAccess: true,
    initialWarehouseStatus: WarehouseLifecycleStatus.Active,
  });
  try {
    // Query tenantId -> 400
    const qRes = await httpJson(h.baseUrl, 'GET', `/api/warehouses?tenantId=${TENANT_B}`, {
      headers: { authorization: 'Bearer alpha-full' },
    });
    assert.equal(qRes.status, 400);

    // Body tenantId -> 403
    const bRes = await httpJson(h.baseUrl, 'POST', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full', 'idempotency-key': 'k-tenant-body' },
      body: { code: 'WH-X', nameEn: 'X', tenantId: TENANT_B },
    });
    assert.equal(bRes.status, 403);
    assert.equal(bRes.body.error.details.warehouseCode, 'TENANT_MISMATCH');

    // Mismatched x-tenant-id -> 403
    const hRes = await httpJson(h.baseUrl, 'GET', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full', 'x-tenant-id': TENANT_B },
    });
    assert.equal(hRes.status, 403);

    // Malformed x-tenant-id -> 403
    const hMalformed = await httpJson(h.baseUrl, 'GET', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full', 'x-tenant-id': `${TENANT_A}:evil` },
    });
    assert.equal(hMalformed.status, 403);

    // Server-controlled & unknown fields rejected on creation -> 400
    for (const extra of [
      { id: 'wh-client-supplied' },
      { warehouseId: 'wh-client-supplied' },
      { status: 'active' },
      { version: 1 },
      { unknownField: 'abc' },
    ]) {
      const res = await httpJson(h.baseUrl, 'POST', '/api/warehouses', {
        headers: { authorization: 'Bearer alpha-full', 'idempotency-key': `k-${Object.keys(extra)[0]}` },
        body: { code: 'WH-OK', nameEn: 'Valid Name', ...extra },
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.details.warehouseCode, WarehouseErrorCode.UnknownField);
    }

    // Client-supplied permission/evidence fields rejected on planning endpoints -> 400
    const badFefo = await httpJson(h.baseUrl, 'POST', `/api/warehouses/${WH_A1}/inventory/fefo/plan`, {
      headers: { authorization: 'Bearer alpha-full' },
      body: {
        productId: PROD_1,
        requestedQuantity: '1000',
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
        },
        reservedQty: '0',
      },
    });
    assert.equal(badFefo.status, 400);
    assert.equal(badFefo.body.error.details.warehouseCode, 'UNTRUSTED_CALLER_EVIDENCE_REJECTED');

    const badResPlan = await httpJson(
      h.baseUrl,
      'POST',
      `/api/warehouses/${WH_A1}/inventory/reservations/plan`,
      {
        headers: { authorization: 'Bearer alpha-full' },
        body: {
          productId: PROD_1,
          requestedQuantity: '1000',
          expiryTrackingRequired: true,
          availabilityBasis: 'already_net_of_reservations',
        },
      },
    );
    assert.equal(badResPlan.status, 400);
    assert.equal(badResPlan.body.error.details.warehouseCode, 'UNTRUSTED_CALLER_EVIDENCE_REJECTED');

    const badWarehouseParam = await httpJson(h.baseUrl, 'GET', '/api/warehouses/bad%20id!', {
      headers: { authorization: 'Bearer alpha-full' },
    });
    assert.equal(badWarehouseParam.status, 400);
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Warehouse-Level RBAC, Listing Isolation & Enumeration Prevention
// ---------------------------------------------------------------------------

test('warehouse access resolver fails closed when unavailable or malformed', async () => {
  const hNoResolver = await startHarness({ withAuth: true, withWarehouseAccess: false });
  try {
    const res = await httpJson(hNoResolver.baseUrl, 'GET', '/api/warehouses', {
      headers: { authorization: 'Bearer alpha-full' },
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.details.warehouseCode, 'WAREHOUSE_ACCESS_UNAVAILABLE');
  } finally {
    await hNoResolver.close();
  }

  const hMalformed = await startHarness({
    withAuth: true,
    withWarehouseAccess: true,
    malformedWarehouseAccess: true,
  });
  try {
    const res = await httpJson(hMalformed.baseUrl, 'GET', `/api/warehouses/${WH_A1}`, {
      headers: { authorization: 'Bearer alpha-full' },
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.details.warehouseCode, 'WAREHOUSE_ACCESS_UNAVAILABLE');
  } finally {
    await hMalformed.close();
  }
});

test('warehouse listing isolation, RBAC separation, cross-tenant denial, and non-disclosing 404 enumeration protection', async () => {
  const h = await startHarness({
    withAuth: true,
    withWarehouseAccess: true,
    seedInventory: true,
  });
  try {
    // alpha-wh1-only sees ONLY WH_A1 (not WH_A2, not WH_B1)
    const listWh1 = await httpJson(h.baseUrl, 'GET', '/api/warehouses', {
      headers: {
        authorization: 'Bearer alpha-wh1-only',
        'x-allowed-warehouses': `${WH_A1},${WH_A2},${WH_B1}`, // must be ignored
      },
    });
    assert.equal(listWh1.status, 200);
    assert.equal(listWh1.body.data.total, 1);
    assert.equal(listWh1.body.data.items[0].identity.id, WH_A1);

    // beta-full sees ONLY WH_B1 even though test resolver includes WH_A1 (repo tenant boundary holds)
    const listBeta = await httpJson(h.baseUrl, 'GET', '/api/warehouses', {
      headers: { authorization: 'Bearer beta-full' },
    });
    assert.equal(listBeta.status, 200);
    assert.equal(listBeta.body.data.total, 1);
    assert.equal(listBeta.body.data.items[0].identity.id, WH_B1);

    // Permission separation: WAREHOUSE_PERMISSIONS.READ alone cannot read inventory
    const noInvPerm = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A1}/inventory/positions?productId=${PROD_1}`,
      { headers: { authorization: 'Bearer alpha-wh-read-only' } },
    );
    assert.equal(noInvPerm.status, 403);

    // Permission separation: INVENTORY_PERMISSIONS.READ alone cannot read warehouse registry
    const noWhPerm = await httpJson(h.baseUrl, 'GET', `/api/warehouses/${WH_A1}`, {
      headers: { authorization: 'Bearer alpha-inv-read-only' },
    });
    assert.equal(noWhPerm.status, 403);

    // Enumeration protection: identical 404 envelope for unauthorized same-tenant, cross-tenant, and nonexistent IDs
    const unauthorizedSameTenant = await httpJson(h.baseUrl, 'GET', `/api/warehouses/${WH_A2}`, {
      headers: { authorization: 'Bearer alpha-wh1-only' },
    });
    const crossTenant = await httpJson(h.baseUrl, 'GET', `/api/warehouses/${WH_B1}`, {
      headers: { authorization: 'Bearer alpha-wh1-only' },
    });
    const nonexistent = await httpJson(h.baseUrl, 'GET', `/api/warehouses/${WH_MISSING}`, {
      headers: { authorization: 'Bearer alpha-wh1-only' },
    });

    for (const r of [unauthorizedSameTenant, crossTenant, nonexistent]) {
      assert.equal(r.status, 404);
      assert.equal(r.body.error.code, ApiErrorCode.NotFound);
      assert.equal(r.body.error.message, 'Warehouse not found or inaccessible.');
      assert.equal(r.body.error.details.warehouseCode, 'WAREHOUSE_NOT_FOUND');
    }

    // Same non-disclosing 404 across inventory reads & cross-tenant access even with WH_A1 in beta's resolver list
    const betaCrossTenantInv = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A1}/inventory/availability/${PROD_1}`,
      { headers: { authorization: 'Bearer beta-full' } },
    );
    assert.equal(betaCrossTenantInv.status, 404);
    assert.equal(betaCrossTenantInv.body.error.message, 'Warehouse not found or inaccessible.');

    const wh1ReadsWh2Inv = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A2}/inventory/positions?productId=${PROD_1}`,
      { headers: { authorization: 'Bearer alpha-wh1-only' } },
    );
    assert.equal(wh1ReadsWh2Inv.status, 404);
    assert.equal(wh1ReadsWh2Inv.body.error.message, 'Warehouse not found or inaccessible.');
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Inventory Read Isolation, Freshness, Completeness & BigInt Precision
// ---------------------------------------------------------------------------

test('inventory projection reads isolate warehouses, expose freshness/completeness, and preserve BigInt precision', async () => {
  const h = await startHarness({
    withAuth: true,
    withWarehouseAccess: true,
    seedInventory: true,
    bigIntScenario: true,
  });
  try {
    const posRes = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A1}/inventory/positions?productId=${PROD_1}`,
      { headers: { authorization: 'Bearer alpha-wh1-only' } },
    );
    assert.equal(posRes.status, 200);
    assert.equal(posRes.body.data.isReadOnly, true);
    assert.equal(posRes.body.data.mutatedState, false);
    assert.equal(posRes.body.data.availabilityTrusted, true);
    assert.equal(posRes.body.data.freshnessStatus, 'fresh');
    assert.equal(posRes.body.data.completeness.isComplete, true);
    assert.equal(posRes.body.data.excludedLegacyPositionCount, 1);
    assert.equal(posRes.body.data.positions.length, 2);

    const b1 = posRes.body.data.positions.find(
      (p: any) => p.identity.position.batchId === BATCH_1,
    );
    assert.equal(b1.availableQty, '9007199254740993');
    assert.equal(b1.isTrusted, true);

    // BigInt precision on availability read
    const availRes = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A1}/inventory/availability/${PROD_1}`,
      { headers: { authorization: 'Bearer alpha-wh1-only' } },
    );
    assert.equal(availRes.status, 200);
    assert.equal(availRes.body.data.warehouseId, WH_A1);
    assert.equal(availRes.body.data.reservationSubtractedOnce, true);
    assert.equal(availRes.body.data.executionAuthorized, false);
    assert.equal(availRes.body.data.mutatedState, false);
    const availB1 = availRes.body.data.positions.find((p: any) => p.batchId === BATCH_1);
    assert.equal(availB1.physicalAvailableQty, '9007199254740993');
    assert.equal(availB1.activeReservedQty, '1000000000000002');
    assert.equal(availB1.netAvailableQty, '8007199254740991');

    // Inject stale checkpoint on WH_A1 BATCH_1 AND drift on WH_A2 (WH_A2 positionKey must NOT leak into WH_A1!)
    const wh2PosKey = buildWarehouseProjectionPositionKey({
      warehouseScope: 'attributed',
      position: {
        trackingMode: 'batch_tracked',
        tenantId: TENANT_A,
        warehouseId: WH_A2,
        productId: PROD_1,
        batchId: BATCH_1,
      },
    });
    const wh1Batch2Key = buildWarehouseProjectionPositionKey({
      warehouseScope: 'attributed',
      position: {
        trackingMode: 'batch_tracked',
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        productId: PROD_1,
        batchId: BATCH_2,
      },
    });
    const storedWh1B2 = h.projectionStore.getPosition(TENANT_A, wh1Batch2Key)!;
    h.projectionStore.__testOnlyOverwritePosition({
      ...storedWh1B2,
      lastProcessedSequence: '1',
    });
    const storedWh2 = h.projectionStore.getPosition(TENANT_A, wh2PosKey)!;
    h.projectionStore.__testOnlyOverwritePosition({
      ...storedWh2,
      availableQty: '999',
      onHandQty: '999',
    });

    const stalePosRes = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A1}/inventory/positions?productId=${PROD_1}`,
      { headers: { authorization: 'Bearer alpha-wh1-only' } },
    );
    assert.equal(stalePosRes.status, 200);
    assert.equal(stalePosRes.body.data.availabilityTrusted, false);
    assert.ok(stalePosRes.body.data.discrepancyCount > 0);
    for (const d of stalePosRes.body.data.discrepancies) {
      assert.notEqual(d.positionKey, wh2PosKey, 'must never leak another warehouse positionKey');
    }

    // Stale data must FAIL CLOSED (409) on availability endpoint
    const staleAvail = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A1}/inventory/availability/${PROD_1}`,
      { headers: { authorization: 'Bearer alpha-wh1-only' } },
    );
    assert.equal(staleAvail.status, 409);
    assert.equal(staleAvail.body.error.details.planningStatus, 'stale_projection');
    assert.equal(staleAvail.body.error.details.mutatedState, false);
  } finally {
    await h.close();
  }
});

test('missing warehouse projection never converts to zero stock and blocks availability/planning with 409', async () => {
  const h = await startHarness({ withAuth: true, withWarehouseAccess: true, seedInventory: false });
  try {
    const posRes = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A1}/inventory/positions?productId=${PROD_1}`,
      { headers: { authorization: 'Bearer alpha-wh1-only' } },
    );
    assert.equal(posRes.status, 200);
    assert.equal(posRes.body.data.hasProjectedPositions, false);
    assert.equal(posRes.body.data.availabilityTrusted, false);
    assert.equal(posRes.body.data.freshnessStatus, 'missing_projection');
    assert.deepEqual(posRes.body.data.positions, []);

    const availRes = await httpJson(
      h.baseUrl,
      'GET',
      `/api/warehouses/${WH_A1}/inventory/availability/${PROD_1}`,
      { headers: { authorization: 'Bearer alpha-wh1-only' } },
    );
    assert.equal(availRes.status, 409);
    assert.equal(availRes.body.error.details.planningStatus, 'incomplete_projection');
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Planning Preview Determinism & Zero Persistent Mutation
// ---------------------------------------------------------------------------

test('FEFO and reservation planning previews are deterministic and mutate zero state', async () => {
  const h = await startHarness({ withAuth: true, withWarehouseAccess: true, seedInventory: true });
  try {
    const beforeLedger = await h.ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
    const beforePositions = h.projectionStore.listPositionsByProduct(TENANT_A, PROD_1);
    const beforeReservations = await h.reservationRepo.listCommitmentsByProduct(TENANT_A, PROD_1);

    const fefoBody = {
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      requestedQuantity: '9000',
      businessDate: BUSINESS_DATE,
      policy: {
        expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
        expiryTrackingRequired: true,
      },
    };
    const fefo1 = await httpJson(h.baseUrl, 'POST', `/api/warehouses/${WH_A1}/inventory/fefo/plan`, {
      headers: { authorization: 'Bearer alpha-wh1-only' },
      body: fefoBody,
    });
    const fefo2 = await httpJson(h.baseUrl, 'POST', `/api/warehouses/${WH_A1}/inventory/fefo/plan`, {
      headers: { authorization: 'Bearer alpha-wh1-only' },
      body: fefoBody,
    });
    assert.equal(fefo1.status, 200);
    assert.equal(fefo1.body.data.isReadOnly, true);
    assert.equal(fefo1.body.data.executionAuthorized, false);
    assert.equal(fefo1.body.data.mutatedState, false);
    assert.equal(fefo1.body.data.fefoPlan.allocations[0].batchId, BATCH_1);
    // WH_A1 BATCH_1: 10000 physical - 3000 active reserved = 7000 net; remainder 2000 from BATCH_2.
    assert.equal(fefo1.body.data.fefoPlan.allocations[0].allocatedQty, '7000');
    assert.equal(fefo1.body.data.fefoPlan.allocations[1].batchId, BATCH_2);
    assert.equal(fefo1.body.data.fefoPlan.allocations[1].allocatedQty, '2000');
    assert.deepEqual(fefo1.body.data, fefo2.body.data);

    const resPlan = await httpJson(
      h.baseUrl,
      'POST',
      `/api/warehouses/${WH_A1}/inventory/reservations/plan`,
      {
        headers: { authorization: 'Bearer alpha-wh1-only' },
        body: {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          requestedQuantity: '8000',
          businessDate: BUSINESS_DATE,
          expiryTrackingRequired: true,
        },
      },
    );
    assert.equal(resPlan.status, 200);
    assert.equal(resPlan.body.data.isReadOnly, true);
    assert.equal(resPlan.body.data.executionAuthorized, false);
    assert.equal(resPlan.body.data.mutatedState, false);
    assert.equal(resPlan.body.data.reservationSubtractedOnce, true);
    assert.equal(
      resPlan.body.data.reservationPlan.status,
      'allocated',
      JSON.stringify(resPlan.body.data.reservationPlan),
    );
    assert.equal(resPlan.body.data.warehouseAllocations[0].batchId, BATCH_1);
    assert.equal(resPlan.body.data.warehouseAllocations[0].allocatedQty, '7000');
    assert.equal(resPlan.body.data.warehouseAllocations[1].batchId, BATCH_2);
    assert.equal(resPlan.body.data.warehouseAllocations[1].allocatedQty, '1000');

    const afterLedger = await h.ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
    const afterPositions = h.projectionStore.listPositionsByProduct(TENANT_A, PROD_1);
    const afterReservations = await h.reservationRepo.listCommitmentsByProduct(TENANT_A, PROD_1);
    assert.deepEqual(afterLedger, beforeLedger);
    assert.deepEqual(afterPositions, beforePositions);
    assert.deepEqual(afterReservations, beforeReservations);
  } finally {
    await h.close();
  }
});

// ---------------------------------------------------------------------------
// 7. Blocked Lifecycle, Posting, Reservation, Transfer & Van Routes
// ---------------------------------------------------------------------------

test('deactivation, reactivation, deletion, posting, reservation, transfer, and van routes remain unexposed (404) and WAREHOUSE_POSTING_DISABLED stays active', async () => {
  const h = await startHarness({ withAuth: true, withWarehouseAccess: true, seedInventory: true });
  try {
    const blocked: readonly [string, string][] = [
      ['POST', `/api/warehouses/${WH_A1}/deactivate`],
      ['POST', `/api/warehouses/${WH_A1}/reactivate`],
      ['DELETE', `/api/warehouses/${WH_A1}`],
      ['PATCH', `/api/warehouses/${WH_A1}`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/receipts`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/issues`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/adjustments`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/opening-stock`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/reservations`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/reservations/res-1/activate`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/reservations/res-1/consume`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/reservations/res-1/release`],
      ['POST', `/api/warehouses/${WH_A1}/inventory/reservations/res-1/cancel`],
      ['POST', `/api/warehouses/${WH_A1}/transfers`],
      ['POST', `/api/warehouses/${WH_A1}/van-inventory`],
    ];
    for (const [method, path] of blocked) {
      const res = await httpJson(h.baseUrl, method, path, {
        headers: { authorization: 'Bearer alpha-full', 'idempotency-key': 'k-blocked' },
        body: {},
      });
      assert.equal(res.status, 404, `${method} ${path} must remain unexposed (404)`);
      assert.equal(res.body.error.code, ApiErrorCode.NotFound);
    }

    // Confirm P3.3 StockLedgerService still blocks warehouse-attributed posting.
    const ledgerService = new StockLedgerService({
      repository: h.ledgerRepo,
      baseUnitResolver: {
        async resolveProductBaseUnit(tenantId, productId) {
          return { tenantId, productId, baseUnitId: UNIT_EA, source: 'product_master' };
        },
      },
    });
    await assert.rejects(
      () =>
        ledgerService.postReceipt(
          {
            principal: makePrincipal(TENANT_A, 'user-alpha-full'),
            targetTenantId: TENANT_A,
            idempotencyKey: 'k-wh-post-blocked',
            correlationId: 'corr-blocked',
          },
          {
            lines: [
              {
                productId: PROD_1,
                baseUnitId: UNIT_EA,
                quantity: '1000',
                warehouseAttribution: {
                  mode: 'attributed',
                  warehouseRef: { tenantId: TENANT_A, warehouseId: WH_A1 },
                },
              },
            ],
          },
        ),
      (err: unknown) =>
        err !== null &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code: string }).code === InventoryErrorCode.WarehousePostingDisabled,
    );
  } finally {
    await h.close();
  }
});
