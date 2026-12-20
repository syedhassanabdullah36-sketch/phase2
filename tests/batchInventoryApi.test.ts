import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  ActorKind,
  ApiErrorCode,
  asBatchId,
  asProductId,
  asUnitId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  StockMovementDirection,
  type AuthPrincipal,
  type BatchId,
  type ProductBatchRecord,
  type ProductId,
  type ProductRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
  type UnitId,
} from '../src/shared/index.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { BatchBalanceProjectionService } from '../server/modules/core-distribution/inventory/batchProjectionService.ts';
import { InMemoryBatchBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchProjectionRepository.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryProjectionRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { StockBalanceProjectionService } from '../server/modules/core-distribution/inventory/projectionService.ts';
import { StockLedgerService } from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const PROD_1 = asProductId('prod-bapi-1');
const PROD_2 = asProductId('prod-bapi-2');
const UNIT_EA = asUnitId('unit-ea');

const BAT_EARLIER = asBatchId('bat-earlier');
const BAT_TIE_1 = asBatchId('bat-tie-1');
const BAT_TIE_2 = asBatchId('bat-tie-2');
const BAT_EXPIRED = asBatchId('bat-expired');
const BAT_QUAR = asBatchId('bat-quar');
const BAT_NO_EXP = asBatchId('bat-no-exp');
const BAT_TENANT_B = asBatchId('bat-tenant-b');

const ALL_PERMS = Object.values(INVENTORY_PERMISSIONS);

function makePrincipal(
  tenantId: string,
  actorId: string,
  overrides: Partial<AuthPrincipal> = {},
): AuthPrincipal {
  return {
    actorId,
    actorKind: ActorKind.HumanUser,
    tenantId,
    roleIds: ['warehouse_manager'],
    permissions: ALL_PERMS,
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
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    createdBy: 'seed',
    updatedBy: 'seed',
    deactivatedAt: null,
    deactivationReason: null,
  };
}

function makeBatchRecord(params: {
  readonly id: BatchId;
  readonly tenantId?: TenantId;
  readonly productId?: ProductId;
  readonly baseUnitId?: UnitId;
  readonly batchNumber: string;
  readonly expiryDate?: string | null;
  readonly status?: BatchLifecycleStatus;
  readonly statusReason?: string | null;
}): ProductBatchRecord {
  return {
    identity: {
      id: params.id,
      tenantId: params.tenantId ?? TENANT_A,
      productId: params.productId ?? PROD_1,
      baseUnitId: params.baseUnitId ?? UNIT_EA,
      batchNumber: params.batchNumber,
      normalizedBatchNumber: params.batchNumber.toUpperCase(),
      supplierBatchRef: null,
      supplierId: null,
      manufacturingDate: '2026-01-10',
      expiryDate: params.expiryDate === undefined ? '2027-06-30' : params.expiryDate,
    },
    lifecycle: {
      status: params.status ?? BatchLifecycleStatus.Active,
      statusReason: params.statusReason ?? null,
      firstReceivedAt: null,
      version: 1,
      updatedAt: '2026-12-19T10:00:00.000Z',
      updatedBy: 'seed',
    },
    createdAt: '2026-12-19T10:00:00.000Z',
    createdBy: 'seed',
  };
}

const TEST_TOKENS: Readonly<Record<string, AuthPrincipal>> = {
  'Bearer alpha-full': makePrincipal(TENANT_A, 'user-alpha'),
  'Bearer alpha-read': makePrincipal(TENANT_A, 'user-alpha-reader', {
    roleIds: ['viewer'],
    permissions: [INVENTORY_PERMISSIONS.READ],
  }),
  'Bearer alpha-write': makePrincipal(TENANT_A, 'user-alpha-writer', {
    roleIds: ['clerk'],
    permissions: [INVENTORY_PERMISSIONS.READ, INVENTORY_PERMISSIONS.WRITE],
  }),
  'Bearer alpha-ai': makePrincipal(TENANT_A, 'ai-agent-alpha', {
    actorKind: ActorKind.AiAgent,
    roleIds: ['assistant'],
    permissions: ALL_PERMS,
  }),
  'Bearer beta-full': makePrincipal(TENANT_B, 'user-beta'),
};

interface TestServer {
  readonly baseUrl: string;
  readonly ledgerRepo: InMemoryStockLedgerRepository;
  readonly batchRepo: InMemoryProductBatchRepository;
  readonly projRepo: InMemoryStockBalanceProjectionRepository;
  readonly batchProjRepo: InMemoryBatchBalanceProjectionRepository;
  readonly close: () => Promise<void>;
}

async function startTestServer(options?: {
  readonly withAuth?: boolean;
  readonly openingAllowed?: readonly ProductLifecycleStatus[];
}): Promise<TestServer> {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const batchRepo = new InMemoryProductBatchRepository({
    policyResolver: () => ({ expiryTrackingRequired: false }),
  });
  const projRepo = new InMemoryStockBalanceProjectionRepository();
  const batchProjRepo = new InMemoryBatchBalanceProjectionRepository();

  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_EARLIER, batchNumber: 'LOT-EARLIER', expiryDate: '2027-01-15' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_TIE_1, batchNumber: 'LOT-TIE-1', expiryDate: '2027-03-01' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_TIE_2, batchNumber: 'LOT-TIE-2', expiryDate: '2027-03-01' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_EXPIRED, batchNumber: 'LOT-EXPIRED', expiryDate: '2026-12-01' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({
      id: BAT_QUAR,
      batchNumber: 'LOT-QUAR',
      expiryDate: '2027-05-01',
      status: BatchLifecycleStatus.Quarantined,
      statusReason: 'Seeded QA hold for FEFO exclusion verification',
    }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_NO_EXP, batchNumber: 'LOT-NO-EXP', expiryDate: null }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({
      id: BAT_TENANT_B,
      tenantId: TENANT_B,
      productId: PROD_1,
      batchNumber: 'LOT-BETA-1',
      expiryDate: '2027-04-01',
    }),
  );

  const unitMap = new Map<string, TrustedProductBaseUnitRef>([
    [
      `${TENANT_A}:${PROD_1}`,
      { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' },
    ],
    [
      `${TENANT_A}:${PROD_2}`,
      { tenantId: TENANT_A, productId: PROD_2, baseUnitId: UNIT_EA, source: 'product_master' },
    ],
    [
      `${TENANT_B}:${PROD_1}`,
      { tenantId: TENANT_B, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' },
    ],
  ]);

  const products = new Map<string, ProductRecord>([
    [`${TENANT_A}:${PROD_1}`, makeProduct(TENANT_A, PROD_1)],
    [`${TENANT_A}:${PROD_2}`, makeProduct(TENANT_A, PROD_2)],
    [`${TENANT_B}:${PROD_1}`, makeProduct(TENANT_B, PROD_1)],
  ]);

  const stockLedgerService = new StockLedgerService({
    repository: ledgerRepo,
    batchRepository: batchRepo,
    productRepository: {
      async getById(tenantId, id) {
        return products.get(`${tenantId}:${id}`) ?? null;
      },
    },
    baseUnitResolver: {
      async resolveProductBaseUnit(tenantId, productId) {
        return unitMap.get(`${tenantId}:${productId}`) ?? null;
      },
    },
    policy: {
      openingStockAllowedStatuses: options?.openingAllowed ?? [],
    },
  });

  const stockBalanceProjectionService = new StockBalanceProjectionService({
    ledgerRepository: ledgerRepo,
    projectionRepository: projRepo,
  });

  const batchProjectionService = new BatchBalanceProjectionService({
    ledgerRepository: ledgerRepo,
    projectionRepository: batchProjRepo,
    batchRepository: batchRepo,
    productProjectionRepository: projRepo,
  });

  const app = createApiApp(
    loadServerEnv({ NODE_ENV: 'test', PORT: '3000' }),
    {
      stockLedgerService,
      stockBalanceProjectionService,
      batchRepository: batchRepo,
      batchProjectionService,
      ...(options?.withAuth === false
        ? {}
        : {
            resolvePrincipal: (req) => {
              const auth = req.header('authorization');
              return auth ? (TEST_TOKENS[auth] ?? null) : null;
            },
          }),
    },
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind ephemeral HTTP test server.');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    ledgerRepo,
    batchRepo,
    projRepo,
    batchProjRepo,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

interface JsonResponse {
  readonly status: number;
  readonly body: Record<string, any>;
}

async function reqJson(
  baseUrl: string,
  method: string,
  path: string,
  opts: {
    readonly auth?: string;
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
  } = {},
): Promise<JsonResponse> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.auth) headers.Authorization = opts.auth;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const body = (await res.json()) as Record<string, any>;
  return { status: res.status, body };
}

test('P3.4.7 batch/FEFO/expiry routes fail closed (401) when auth resolver is unwired', async () => {
  const srv = await startTestServer({ withAuth: false });
  try {
    const endpoints: Array<[string, string, unknown?]> = [
      ['GET', `/api/inventory/batches?productId=${PROD_1}`],
      ['GET', `/api/inventory/batches/${BAT_EARLIER}`],
      ['GET', `/api/inventory/batches/${BAT_EARLIER}/balance?productId=${PROD_1}`],
      ['GET', `/api/inventory/batches/${BAT_EARLIER}/movements`],
      ['GET', `/api/inventory/batches/${BAT_EARLIER}/reconciliation?productId=${PROD_1}`],
      ['GET', `/api/inventory/transactions/tx-1/batch-legs`],
      ['GET', `/api/inventory/movements/mv-1/batch-legs`],
      ['GET', `/api/inventory/products/${PROD_1}/batch-balances`],
      ['GET', `/api/inventory/products/${PROD_1}/batch-reconciliation`],
      ['POST', `/api/inventory/fefo/plan`, { productId: PROD_1 }],
      ['POST', `/api/inventory/expiry/evaluate`, { productId: PROD_1, batchId: BAT_EARLIER }],
      ['POST', `/api/inventory/expiry/intelligence`, { productId: PROD_1 }],
      ['POST', `/api/inventory/batches/${BAT_EARLIER}/quarantine`, {}],
      ['POST', `/api/inventory/batches/${BAT_EARLIER}/release`, {}],
    ];
    for (const [method, path, body] of endpoints) {
      const res = await reqJson(srv.baseUrl, method, path, { body });
      assert.equal(res.status, 401, `${method} ${path} must return 401 without auth`);
      assert.equal(res.body.error.code, ApiErrorCode.Unauthorized);
    }
  } finally {
    await srv.close();
  }
});

test('P3.4.7 enforces tenant isolation, RBAC, AI read/write governance, and strict validation', async () => {
  const srv = await startTestServer();
  try {
    // ?tenantId= forbidden (400)
    const qTenant = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/batches?productId=${PROD_1}&tenantId=${TENANT_B}`,
      { auth: 'Bearer alpha-full' },
    );
    assert.equal(qTenant.status, 400);

    // Body tenantId forbidden (403)
    const bTenant = await reqJson(srv.baseUrl, 'POST', '/api/inventory/fefo/plan', {
      auth: 'Bearer alpha-full',
      body: {
        tenantId: TENANT_B,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-20',
        policy: { expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter, expiryTrackingRequired: true },
      },
    });
    assert.equal(bTenant.status, 403);
    assert.equal(bTenant.body.error.details.inventoryCode, InventoryErrorCode.TenantMismatch);

    // Raw x-tenant-id mismatch forbidden (403)
    const hTenant = await reqJson(srv.baseUrl, 'GET', `/api/inventory/batches?productId=${PROD_1}`, {
      auth: 'Bearer alpha-full',
      headers: { 'x-tenant-id': 'tenant-beta:bad' },
    });
    assert.equal(hTenant.status, 403);

    // Cross-tenant batch non-disclosure (404)
    const crossBatch = await reqJson(srv.baseUrl, 'GET', `/api/inventory/batches/${BAT_TENANT_B}`, {
      auth: 'Bearer alpha-full',
    });
    assert.equal(crossBatch.status, 404);

    // AI allowed on read-only FEFO & batch queries
    const aiRead = await reqJson(srv.baseUrl, 'GET', `/api/inventory/batches?productId=${PROD_1}`, {
      auth: 'Bearer alpha-ai',
    });
    assert.equal(aiRead.status, 200);

    // AI denied on mutating receipt & blocked quarantine/release
    const aiWrite = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-ai',
      headers: { 'Idempotency-Key': 'idem-ai-1' },
      body: {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1000',
            batchAllocations: [{ batchId: BAT_EARLIER, quantity: '1000' }],
          },
        ],
      },
    });
    assert.equal(aiWrite.status, 403);

    const aiQuar = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/batches/${BAT_EARLIER}/quarantine`,
      { auth: 'Bearer alpha-ai', body: {} },
    );
    assert.equal(aiQuar.status, 403);

    // Insufficient RBAC denied on blocked quarantine/release
    const viewerQuar = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/batches/${BAT_EARLIER}/release`,
      { auth: 'Bearer alpha-read', body: {} },
    );
    assert.equal(viewerQuar.status, 403);

    // Authorized human receives explicit 501 blocked assessment (no workaround)
    const quar501 = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/batches/${BAT_EARLIER}/quarantine`,
      { auth: 'Bearer alpha-full', body: {} },
    );
    assert.equal(quar501.status, 501);
    assert.equal(quar501.body.error.code, ApiErrorCode.NotImplemented);
    assert.equal(quar501.body.error.details.safetyStatus, 'blocked');
    assert.equal(quar501.body.error.details.mutationSupported, false);
    assert.equal(quar501.body.error.details.alternativeWorkaroundPermitted, false);

    const rel501 = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/batches/${BAT_EARLIER}/release`,
      { auth: 'Bearer alpha-full', body: {} },
    );
    assert.equal(rel501.status, 501);

    const avail501 = await reqJson(srv.baseUrl, 'POST', '/api/inventory/availability-transfers', {
      auth: 'Bearer alpha-full',
      body: {},
    });
    assert.equal(avail501.status, 501);

    // No public projection repair or rebuild endpoint exposed
    const repair404 = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/batches/${BAT_EARLIER}/repair`,
      { auth: 'Bearer alpha-full', body: { reason: 'try' } },
    );
    assert.equal(repair404.status, 404);

    // Strict validation on batchAllocations
    const emptyAlloc = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-empty-alloc' },
      body: {
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000', batchAllocations: [] }],
      },
    });
    assert.equal(emptyAlloc.status, 400);

    const badAllocKey = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-bad-key' },
      body: {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1000',
            batchAllocations: [{ batchId: BAT_EARLIER, quantity: '1000', expiryDate: '2099-01-01' }],
          },
        ],
      },
    });
    assert.equal(badAllocKey.status, 400);

    const tenantInAlloc = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-tenant-alloc' },
      body: {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1000',
            batchAllocations: [{ batchId: BAT_EARLIER, quantity: '1000', tenantId: TENANT_B }],
          },
        ],
      },
    });
    assert.equal(tenantInAlloc.status, 403);
  } finally {
    await srv.close();
  }
});

test('P3.4.7 batch receipts, issues, adjustments, idempotency, reversals, traceability, and reconciliation', async () => {
  const srv = await startTestServer({ openingAllowed: [ProductLifecycleStatus.Active] });
  try {
    // 0. Unbatched P3.3 receipt stays backward-compatible (omits batchProjectionSync)
    const unbatched = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-unbatched-p33' },
      body: {
        lines: [{ productId: PROD_2, baseUnitId: UNIT_EA, quantity: '5000' }],
      },
    });
    assert.equal(unbatched.status, 201);
    assert.equal(unbatched.body.data.projectionSync.status, 'synced');
    assert.equal('batchProjectionSync' in unbatched.body.data, false);

    // 1. Policy-gated batched opening stock on PROD_1
    const opening = await reqJson(srv.baseUrl, 'POST', '/api/inventory/opening-stock', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-open-b1' },
      body: {
        reason: 'Initial batch opening',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '10000',
            batchAllocations: [{ batchId: BAT_EARLIER, quantity: '10000' }],
          },
        ],
      },
    });
    assert.equal(opening.status, 201);
    assert.equal(opening.body.data.batchProjectionSync.status, 'synced');

    // 2. Multi-batch split receipt
    const receiptBody = {
      reason: 'Split batch GRN',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '12000',
          batchAllocations: [
            { batchId: BAT_TIE_1, quantity: '5000' },
            { batchId: BAT_TIE_2, quantity: '7000' },
          ],
        },
      ],
    };
    const rcp = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-rcp-split' },
      body: receiptBody,
    });
    assert.equal(rcp.status, 201);
    assert.equal(rcp.body.data.batchLegs.length, 2);
    assert.equal(rcp.body.data.batchProjectionSync.status, 'synced');
    const rcpTxId = rcp.body.data.transaction.id as string;
    const rcpMvId = rcp.body.data.movements[0].id as string;

    // 3. Idempotent replay (200, identical batchLegs, zero duplicates)
    const replay = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-rcp-split' },
      body: receiptBody,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.replayed, true);
    assert.deepEqual(replay.body.data.batchLegs, rcp.body.data.batchLegs);

    // 4. Conflicting idempotency key with altered batch split (409)
    const conflict = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-rcp-split' },
      body: {
        reason: 'Split batch GRN',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '12000',
            batchAllocations: [
              { batchId: BAT_TIE_1, quantity: '6000' },
              { batchId: BAT_TIE_2, quantity: '6000' },
            ],
          },
        ],
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error.details.inventoryCode, InventoryErrorCode.IdempotencyConflict);

    // 5. Batch-linked issue & adjustment
    const issue = await reqJson(srv.baseUrl, 'POST', '/api/inventory/issues', {
      auth: 'Bearer alpha-write',
      headers: { 'Idempotency-Key': 'idem-issue-b1' },
      body: {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '3000',
            batchAllocations: [{ batchId: BAT_EARLIER, quantity: '3000' }],
          },
        ],
      },
    });
    assert.equal(issue.status, 201);
    const issueTxId = issue.body.data.transaction.id as string;

    const adj = await reqJson(srv.baseUrl, 'POST', '/api/inventory/adjustments', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-adj-b1' },
      body: {
        reason: 'Damaged batch count',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1000',
            direction: StockMovementDirection.In,
            bucket: StockBucket.Unavailable,
            batchAllocations: [{ batchId: BAT_TIE_1, quantity: '1000' }],
          },
        ],
      },
    });
    assert.equal(adj.status, 201);

    // 6. Traceability endpoints
    const txLegs = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/transactions/${rcpTxId}/batch-legs`,
      { auth: 'Bearer alpha-read' },
    );
    assert.equal(txLegs.status, 200);
    assert.equal(txLegs.body.data.total, 2);

    const mvLegs = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/movements/${rcpMvId}/batch-legs`,
      { auth: 'Bearer alpha-read' },
    );
    assert.equal(mvLegs.status, 200);
    assert.equal(mvLegs.body.data.total, 2);

    const batchMvs = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/batches/${BAT_EARLIER}/movements`,
      { auth: 'Bearer alpha-read' },
    );
    assert.equal(batchMvs.status, 200);
    assert.equal(batchMvs.body.data.total, 2); // opening + issue

    // 7. Reconcile exact match across batches and product projection
    const singleRec = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/batches/${BAT_TIE_1}/reconciliation?productId=${PROD_1}`,
      { auth: 'Bearer alpha-read' },
    );
    assert.equal(singleRec.status, 200);
    assert.equal(singleRec.body.data.ok, true);
    assert.equal(singleRec.body.data.projectionAvailableQty, '5000');
    assert.equal(singleRec.body.data.projectionUnavailableQty, '1000');

    const aggRec = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/products/${PROD_1}/batch-reconciliation`,
      { auth: 'Bearer alpha-read' },
    );
    assert.equal(aggRec.status, 200);
    assert.equal(aggRec.body.data.ok, true);
    assert.equal(aggRec.body.data.batchSumAvailableQty, '19000');
    assert.equal(aggRec.body.data.batchSumUnavailableQty, '1000');

    // 8. Reversal preserving exact batch links + duplicate/chain rejection
    const rev = await reqJson(srv.baseUrl, 'POST', `/api/inventory/transactions/${issueTxId}/reverse`, {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-rev-issue' },
      body: { reason: 'Customer cancellation' },
    });
    assert.equal(rev.status, 201);
    assert.equal(rev.body.data.batchLegs[0].batchId, BAT_EARLIER);
    assert.equal(rev.body.data.batchLegs[0].reversesBatchId, BAT_EARLIER);
    const revTxId = rev.body.data.transaction.id as string;

    const dupRev = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/transactions/${issueTxId}/reverse`,
      {
        auth: 'Bearer alpha-full',
        headers: { 'Idempotency-Key': 'idem-rev-issue-2' },
        body: { reason: 'Retry' },
      },
    );
    assert.equal(dupRev.status, 409);

    const revOfRev = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/transactions/${revTxId}/reverse`,
      {
        auth: 'Bearer alpha-full',
        headers: { 'Idempotency-Key': 'idem-rev-of-rev' },
        body: { reason: 'Invalid chain' },
      },
    );
    assert.equal(revOfRev.status, 409);

    // Negative batch balance reversal blocked (receipt split -> consume part -> reverse receipt -> 409)
    const consumeTie = await reqJson(srv.baseUrl, 'POST', '/api/inventory/issues', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-consume-tie' },
      body: {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '2000',
            batchAllocations: [{ batchId: BAT_TIE_1, quantity: '2000' }],
          },
        ],
      },
    });
    assert.equal(consumeTie.status, 201);

    const negRev = await reqJson(srv.baseUrl, 'POST', `/api/inventory/transactions/${rcpTxId}/reverse`, {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'idem-rev-neg-rcp' },
      body: { reason: 'Should fail negative batch' },
    });
    assert.equal(negRev.status, 409);
  } finally {
    await srv.close();
  }
});

test('P3.4.7 FEFO plan, expiry evaluation, intelligence report, and honest sync failure', async () => {
  const srv = await startTestServer();
  try {
    // Seed batches in deterministic order: tie-2 FIRST so server tie-break picks tie-2 before tie-1!
    const seed = async (key: string, batchId: BatchId, qty: string) => {
      const res = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
        auth: 'Bearer alpha-full',
        headers: { 'Idempotency-Key': key },
        body: {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: qty,
              batchAllocations: [{ batchId, quantity: qty }],
            },
          ],
        },
      });
      assert.equal(res.status, 201);
    };

    await seed('s-tie-2', BAT_TIE_2, '4000'); // seq 1, exp 2027-03-01
    await seed('s-tie-1', BAT_TIE_1, '4000'); // seq 2, exp 2027-03-01
    await seed('s-earlier', BAT_EARLIER, '3000'); // seq 3, exp 2027-01-15
    await seed('s-expired', BAT_EXPIRED, '2000'); // seq 4, exp 2026-12-01
    await seed('s-quar', BAT_QUAR, '2000'); // seq 5, quarantined
    await seed('s-noexp', BAT_NO_EXP, '2000'); // seq 6, null expiry

    // 1. FEFO plan (read-only, AI allowed, server-derived receipt sequence tie-break, no mutation)
    const fefo = await reqJson(srv.baseUrl, 'POST', '/api/inventory/fefo/plan', {
      auth: 'Bearer alpha-ai',
      body: {
        productId: PROD_1,
        requestedQuantity: '20000',
        baseUnitId: UNIT_EA,
        businessDate: '2026-12-20',
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
        },
      },
    });
    assert.equal(fefo.status, 200);
    assert.equal(fefo.body.data.status, 'insufficient_stock');
    assert.equal(fefo.body.data.isPartialPlan, true);
    assert.equal(fefo.body.data.partialIssueAuthorized, false);
    assert.equal(fefo.body.data.totalAllocatedQty, '11000');
    assert.deepEqual(
      fefo.body.data.allocations.map((a: any) => a.batchId),
      [BAT_EARLIER, BAT_TIE_2, BAT_TIE_1],
    );
    assert.equal(fefo.body.data.excludedBatches.length, 3);

    // Client cannot supply fake receipt sequence or balances (strict key rejection)
    const spoofFefo = await reqJson(srv.baseUrl, 'POST', '/api/inventory/fefo/plan', {
      auth: 'Bearer alpha-read',
      body: {
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-20',
        verifiedReceiptSequence: '1',
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
        },
      },
    });
    assert.equal(spoofFefo.status, 400);

    // Verify FEFO planning did NOT mutate balances or ledger
    const balAfterFefo = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/batches/${BAT_EARLIER}/balance?productId=${PROD_1}`,
      { auth: 'Bearer alpha-read' },
    );
    assert.equal(balAfterFefo.body.data.availableQty, '3000');

    // 2. Expiry validation errors (missing date/timezone, invalid date, missing policyVersion)
    const noDate = await reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/evaluate', {
      auth: 'Bearer alpha-read',
      body: {
        productId: PROD_1,
        batchId: BAT_EXPIRED,
        policy: {
          policyVersion: 'v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
      },
    });
    assert.equal(noDate.status, 400);

    const badDate = await reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/evaluate', {
      auth: 'Bearer alpha-read',
      body: {
        productId: PROD_1,
        batchId: BAT_EXPIRED,
        businessDate: '2026-02-30',
        policy: {
          policyVersion: 'v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
      },
    });
    assert.equal(badDate.status, 400);

    const noPolicyVer = await reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/evaluate', {
      auth: 'Bearer alpha-read',
      body: {
        productId: PROD_1,
        batchId: BAT_EXPIRED,
        businessDate: '2026-12-20',
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
      },
    });
    assert.equal(noPolicyVer.status, 400);

    // 3. Valid expiry evaluation + intelligence report aligned with FEFO exclusions
    const intel = await reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/intelligence', {
      auth: 'Bearer alpha-read',
      body: {
        productId: PROD_1,
        businessDate: '2026-12-20',
        policy: {
          policyVersion: 'v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
      },
    });
    assert.equal(intel.status, 200);
    assert.equal(intel.body.data.nearExpirySummary, null);
    assert.equal(intel.body.data.totals.staleProjectionCount, 0);
    assert.equal(intel.body.data.projectionCompleteness.status, 'complete');
    assert.equal(intel.body.data.projectionCompleteness.isComplete, true);
    assert.equal(intel.body.data.totals.fefoEligibleBatchCount, 3);
    assert.equal(intel.body.data.totals.fefoEligibleAvailableQty, '11000');
    assert.equal(intel.body.data.expired.batchCount, 1);
    assert.equal(intel.body.data.missingExpiry.batchCount, 1);
    assert.equal(intel.body.data.quarantineReleaseSafety.status, 'blocked');

    // 4. Honest non-atomic batch projection sync failure -> ledger committed (201), sync=failed, reconciliation surfaces it
    srv.batchProjRepo.setFaultHooks({ failAfterBalanceWriteBeforeCheckpoint: true });
    const failSync = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 's-sync-fail' },
      body: {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1000',
            batchAllocations: [{ batchId: BAT_EARLIER, quantity: '1000' }],
          },
        ],
      },
    });
    assert.equal(failSync.status, 201);
    assert.equal(failSync.body.data.batchProjectionSync.status, 'failed');
    srv.batchProjRepo.setFaultHooks({});

    const staleEval = await reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/evaluate', {
      auth: 'Bearer alpha-read',
      body: {
        productId: PROD_1,
        batchId: BAT_EARLIER,
        businessDate: '2026-12-20',
        policy: {
          policyVersion: 'v1',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
      },
    });
    assert.equal(staleEval.status, 200);
    assert.equal(staleEval.body.data.projectionReference.isStaleProjection, true);

    const recAfterFail = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/batches/${BAT_EARLIER}/reconciliation?productId=${PROD_1}`,
      { auth: 'Bearer alpha-read' },
    );
    assert.equal(recAfterFail.status, 200);
    assert.equal(recAfterFail.body.data.ok, false);
    assert.ok(
      recAfterFail.body.data.discrepancies.some((d: any) => d.code === 'MISSING_MOVEMENTS'),
      'Expected reconciliation to report MISSING_MOVEMENTS after failed batch projection sync',
    );
  } finally {
    await srv.close();
  }
});

test('P3.4-I4 M01 (F01, F02, F03, F05): exact I2 multi-batch freshness reproduction & reversal tracking', async () => {
  const srv = await startTestServer();
  const policy = {
    policyVersion: 'i4-m01-v1',
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    expiryTrackingRequired: true,
    nearExpiryThresholdDays: null,
  };
  const rcp = (key: string, batchId: BatchId, qty: string) =>
    reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': key },
      body: {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: qty,
            batchAllocations: [{ batchId, quantity: qty }],
          },
        ],
      },
    });
  const evalBatch = (batchId: BatchId) =>
    reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/evaluate', {
      auth: 'Bearer alpha-read',
      body: { productId: PROD_1, batchId, businessDate: '2026-12-20', policy },
    });
  const evalIntel = () =>
    reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/intelligence', {
      auth: 'Bearer alpha-read',
      body: { productId: PROD_1, businessDate: '2026-12-20', policy },
    });

  try {
    // I2 Case (a) / F01 & F03: A (seq 1) and B (seq 2) both synced -> neither is stale
    const r1 = await rcp('i4-m01-a-1', BAT_EARLIER, '1000');
    const r2 = await rcp('i4-m01-b-1', BAT_TIE_1, '2000');
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);

    const caseAEvalA = await evalBatch(BAT_EARLIER);
    const caseAEvalB = await evalBatch(BAT_TIE_1);
    const caseAIntel = await evalIntel();
    assert.equal(caseAEvalA.body.data.projectionReference.lastProcessedSequence, '1');
    assert.equal(caseAEvalA.body.data.projectionReference.latestAuthoritativeBatchSequence, '1');
    assert.equal(caseAEvalA.body.data.projectionReference.isStaleProjection, false);
    assert.deepEqual(caseAEvalA.body.data.factual.dataQualityReasons, []);
    assert.equal(caseAEvalB.body.data.projectionReference.isStaleProjection, false);
    assert.equal(caseAIntel.body.data.totals.staleProjectionCount, 0);
    assert.equal(caseAIntel.body.data.projectionCompleteness.isComplete, true);

    // I2 Case (b) / F02: fail sync on B's seq 3 -> ONLY B is stale, A stays current
    srv.batchProjRepo.setFaultHooks({ beforeCommit: () => { throw new Error('m01 outage B'); } });
    const r3 = await rcp('i4-m01-b-2', BAT_TIE_1, '3000');
    srv.batchProjRepo.setFaultHooks({});
    assert.equal(r3.status, 201);
    assert.equal(r3.body.data.batchProjectionSync.status, 'failed');

    const caseBEvalA = await evalBatch(BAT_EARLIER);
    const caseBEvalB = await evalBatch(BAT_TIE_1);
    const caseBIntel = await evalIntel();
    assert.equal(caseBEvalA.body.data.projectionReference.isStaleProjection, false);
    assert.equal(caseBEvalB.body.data.projectionReference.isStaleProjection, true);
    assert.equal(caseBEvalB.body.data.projectionReference.lastProcessedSequence, '2');
    assert.equal(caseBEvalB.body.data.projectionReference.latestAuthoritativeBatchSequence, '3');
    assert.ok(caseBEvalB.body.data.factual.dataQualityReasons.includes('STALE_PROJECTION_SEQUENCE'));
    assert.equal(caseBIntel.body.data.totals.staleProjectionCount, 1);

    // I2 Case (d) / F01: replay B's seq 3 (caught up at 3), advance A to seq 4 (caught up at 4)
    const replayB = await rcp('i4-m01-b-2', BAT_TIE_1, '3000');
    assert.equal(replayB.status, 200);
    assert.equal(replayB.body.data.batchProjectionSync.status, 'synced');
    const r4 = await rcp('i4-m01-a-2', BAT_EARLIER, '500');
    assert.equal(r4.status, 201);

    const caseDEvalA = await evalBatch(BAT_EARLIER);
    const caseDEvalB = await evalBatch(BAT_TIE_1);
    const caseDIntel = await evalIntel();
    assert.equal(caseDEvalA.body.data.projectionReference.latestAuthoritativeBatchSequence, '4');
    assert.equal(caseDEvalA.body.data.projectionReference.isStaleProjection, false);
    assert.equal(caseDEvalB.body.data.projectionReference.lastProcessedSequence, '3');
    assert.equal(caseDEvalB.body.data.projectionReference.latestAuthoritativeBatchSequence, '3');
    assert.equal(caseDEvalB.body.data.projectionReference.isStaleProjection, false);
    assert.equal(caseDIntel.body.data.totals.staleProjectionCount, 0);

    // F05: Reversal on A (seq 5) with failed sync -> ONLY A is stale; replay restores both current
    const a2TxId = r4.body.data.transaction.id as string;
    srv.batchProjRepo.setFaultHooks({ beforeCommit: () => { throw new Error('m01 reversal outage'); } });
    const revFail = await reqJson(srv.baseUrl, 'POST', `/api/inventory/transactions/${a2TxId}/reverse`, {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'i4-m01-rev-a2' },
      body: { reason: 'F05 reversal freshness check' },
    });
    srv.batchProjRepo.setFaultHooks({});
    assert.equal(revFail.status, 201);
    assert.equal(revFail.body.data.batchProjectionSync.status, 'failed');

    const revEvalAStale = await evalBatch(BAT_EARLIER);
    const revEvalBFresh = await evalBatch(BAT_TIE_1);
    const revIntelStale = await evalIntel();
    assert.equal(revEvalAStale.body.data.projectionReference.isStaleProjection, true);
    assert.equal(revEvalAStale.body.data.projectionReference.latestAuthoritativeBatchSequence, '5');
    assert.equal(revEvalBFresh.body.data.projectionReference.isStaleProjection, false);
    assert.equal(revIntelStale.body.data.totals.staleProjectionCount, 1);

    const revReplay = await reqJson(srv.baseUrl, 'POST', `/api/inventory/transactions/${a2TxId}/reverse`, {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'i4-m01-rev-a2' },
      body: { reason: 'F05 reversal freshness check' },
    });
    assert.equal(revReplay.status, 200);
    assert.equal(revReplay.body.data.batchProjectionSync.status, 'synced');

    const revIntelRestored = await evalIntel();
    assert.equal(revIntelRestored.body.data.totals.staleProjectionCount, 0);
  } finally {
    await srv.close();
  }
});

test('P3.4-I4 M02 (C01-C07): exact I2 unprojected-batch reproduction, non-masking, recovery & reconciliation', async () => {
  const srv = await startTestServer();
  const expiryPolicy = {
    policyVersion: 'i4-m02-v1',
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    expiryTrackingRequired: true,
    nearExpiryThresholdDays: null,
  };
  const fefoPolicy = {
    expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    expiryTrackingRequired: true,
  };
  const rcp = (key: string, batchId: BatchId, qty: string) =>
    reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': key },
      body: {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: qty,
            batchAllocations: [{ batchId, quantity: qty }],
          },
        ],
      },
    });

  try {
    // Seed projected siblings P1=BAT_TIE_1 (2000, 2027-03-01), P2=BAT_TIE_2 (2000, 2027-03-01)
    assert.equal((await rcp('i4-m02-t1', BAT_TIE_1, '2000')).status, 201);
    assert.equal((await rcp('i4-m02-t2', BAT_TIE_2, '2000')).status, 201);

    // Register a legitimately unmoved batch (0 legs, 0 projection) — must NOT trigger incomplete!
    const BAT_UNMOVED = asBatchId('bat-unmoved-zero');
    await srv.batchRepo.registerBatch(
      makeBatchRecord({ id: BAT_UNMOVED, batchNumber: 'LOT-UNMOVED', expiryDate: '2027-08-01' }),
    );

    const fefoBeforeOutage = await reqJson(srv.baseUrl, 'POST', '/api/inventory/fefo/plan', {
      auth: 'Bearer alpha-read',
      body: { productId: PROD_1, baseUnitId: UNIT_EA, requestedQuantity: '3000', businessDate: '2026-12-20', policy: fefoPolicy },
    });
    assert.equal(fefoBeforeOutage.status, 200);
    assert.equal(fefoBeforeOutage.body.data.projectionCompleteness.status, 'complete');
    assert.equal(fefoBeforeOutage.body.data.projectionCompleteness.isComplete, true);
    assert.equal(fefoBeforeOutage.body.data.projectionCompleteness.missingProjectionCount, 0);

    // Commit earlier-expiring BAT_EARLIER (5000, 2027-01-15) while projection sync fails
    srv.batchProjRepo.setFaultHooks({ beforeCommit: () => { throw new Error('m02 outage'); } });
    const unprojReceipt = await rcp('i4-m02-earliest', BAT_EARLIER, '5000');
    srv.batchProjRepo.setFaultHooks({});
    assert.equal(unprojReceipt.status, 201);
    assert.equal(unprojReceipt.body.data.lifecycleStage, 'posted');
    assert.equal(unprojReceipt.body.data.batchProjectionSync.status, 'failed');

    // C01, C02, C04: FEFO plan for 3000 AND 5000 must expose incomplete completeness (never silent complete)
    for (const reqQty of ['3000', '5000']) {
      const plan = await reqJson(srv.baseUrl, 'POST', '/api/inventory/fefo/plan', {
        auth: 'Bearer alpha-read',
        body: { productId: PROD_1, baseUnitId: UNIT_EA, requestedQuantity: reqQty, businessDate: '2026-12-20', policy: fefoPolicy },
      });
      assert.equal(plan.status, 200);
      assert.equal(plan.body.data.partialIssueAuthorized, false);
      assert.equal(plan.body.data.projectionCompleteness.status, 'incomplete_missing_projection');
      assert.equal(plan.body.data.projectionCompleteness.isComplete, false);
      assert.equal(plan.body.data.projectionCompleteness.missingProjectionCount, 1);
      assert.equal(plan.body.data.projectionCompleteness.unprojectedCommittedBatches[0].batchId, BAT_EARLIER);
      assert.equal(plan.body.data.projectionCompleteness.unprojectedCommittedBatches[0].committedLegCount, 1);
      assert.equal(plan.body.data.projectionCompleteness.unprojectedCommittedBatches[0].latestCommittedSequence, '3');
    }

    // C01, C02, C05 + M01/M02 non-masking: expiry intelligence flags incomplete completeness
    // while projected siblings remain NOT stale (staleProjectionCount === 0!)
    const intel = await reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/intelligence', {
      auth: 'Bearer alpha-read',
      body: { productId: PROD_1, businessDate: '2026-12-20', policy: expiryPolicy },
    });
    assert.equal(intel.status, 200);
    assert.equal(intel.body.data.totals.evaluatedBatchCount, 2);
    assert.equal(intel.body.data.totals.totalAvailableQty, '4000');
    assert.equal(intel.body.data.totals.staleProjectionCount, 0);
    assert.equal(intel.body.data.projectionCompleteness.status, 'incomplete_missing_projection');
    assert.equal(intel.body.data.projectionCompleteness.isComplete, false);
    assert.equal(intel.body.data.projectionCompleteness.missingProjectionCount, 1);
    assert.equal(intel.body.data.projectionCompleteness.unprojectedCommittedBatches[0].batchId, BAT_EARLIER);

    // C03: Distinguish nonexistent vs unmoved (0 legs) vs committed unprojected (MISSING_BATCH_PROJECTION)
    const missingProjBal = await reqJson(srv.baseUrl, 'GET', `/api/inventory/batches/${BAT_EARLIER}/balance?productId=${PROD_1}`, { auth: 'Bearer alpha-read' });
    assert.equal(missingProjBal.status, 404);
    assert.equal(missingProjBal.body.error.details.reason, 'MISSING_BATCH_PROJECTION');
    assert.equal(missingProjBal.body.error.details.committedLegCount, 1);

    const missingProjEval = await reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/evaluate', {
      auth: 'Bearer alpha-read',
      body: { productId: PROD_1, batchId: BAT_EARLIER, businessDate: '2026-12-20', policy: expiryPolicy },
    });
    assert.equal(missingProjEval.status, 404);
    assert.equal(missingProjEval.body.error.details.reason, 'MISSING_BATCH_PROJECTION');

    const unmovedBal = await reqJson(srv.baseUrl, 'GET', `/api/inventory/batches/${BAT_UNMOVED}/balance?productId=${PROD_1}`, { auth: 'Bearer alpha-read' });
    assert.equal(unmovedBal.status, 404);
    assert.equal(unmovedBal.body.error.details.reason, 'NO_COMMITTED_MOVEMENTS');

    const unknownBal = await reqJson(srv.baseUrl, 'GET', `/api/inventory/batches/bat-nonexistent/balance?productId=${PROD_1}`, { auth: 'Bearer alpha-read' });
    assert.equal(unknownBal.status, 404);
    assert.equal(unknownBal.body.error.details.reason, undefined);

    // C07: Even a net-zero unprojected batch (receipt + reversal both failed sync) is flagged by reconciliation & completeness
    const BAT_NETZERO = asBatchId('bat-netzero-unproj');
    await srv.batchRepo.registerBatch(
      makeBatchRecord({ id: BAT_NETZERO, batchNumber: 'LOT-NETZERO', expiryDate: '2027-09-01' }),
    );
    srv.batchProjRepo.setFaultHooks({ beforeCommit: () => { throw new Error('netzero outage'); } });
    const nzRcp = await rcp('i4-m02-nz-rcp', BAT_NETZERO, '1000');
    assert.equal(nzRcp.status, 201);
    assert.equal(nzRcp.body.data.batchProjectionSync.status, 'failed');
    const nzRev = await reqJson(srv.baseUrl, 'POST', `/api/inventory/transactions/${nzRcp.body.data.transaction.id}/reverse`, {
      auth: 'Bearer alpha-full',
      headers: { 'Idempotency-Key': 'i4-m02-nz-rev' },
      body: { reason: 'C07 net-zero unprojected batch check' },
    });
    assert.equal(nzRev.status, 201);
    assert.equal(nzRev.body.data.batchProjectionSync.status, 'failed');
    srv.batchProjRepo.setFaultHooks({});

    const rec = await reqJson(srv.baseUrl, 'GET', `/api/inventory/products/${PROD_1}/batch-reconciliation`, { auth: 'Bearer alpha-read' });
    assert.equal(rec.status, 200);
    assert.equal(rec.body.data.ok, false);
    assert.ok(rec.body.data.discrepancies.some((d: any) => d.code === 'MISSING_BATCH_PROJECTION' && d.batchId === BAT_EARLIER));
    assert.ok(rec.body.data.discrepancies.some((d: any) => d.code === 'MISSING_BATCH_PROJECTION' && d.batchId === BAT_NETZERO));

    // C06: Replaying failed receipts restores sync -> completeness returns 'complete', FEFO picks BAT_EARLIER first
    assert.equal((await rcp('i4-m02-earliest', BAT_EARLIER, '5000')).body.data.batchProjectionSync.status, 'synced');
    assert.equal((await rcp('i4-m02-nz-rcp', BAT_NETZERO, '1000')).body.data.batchProjectionSync.status, 'synced');
    assert.equal(
      (
        await reqJson(srv.baseUrl, 'POST', `/api/inventory/transactions/${nzRcp.body.data.transaction.id}/reverse`, {
          auth: 'Bearer alpha-full',
          headers: { 'Idempotency-Key': 'i4-m02-nz-rev' },
          body: { reason: 'C07 net-zero unprojected batch check' },
        })
      ).body.data.batchProjectionSync.status,
      'synced',
    );

    const fefoRestored = await reqJson(srv.baseUrl, 'POST', '/api/inventory/fefo/plan', {
      auth: 'Bearer alpha-read',
      body: { productId: PROD_1, baseUnitId: UNIT_EA, requestedQuantity: '3000', businessDate: '2026-12-20', policy: fefoPolicy },
    });
    assert.equal(fefoRestored.status, 200);
    assert.equal(fefoRestored.body.data.projectionCompleteness.status, 'complete');
    assert.equal(fefoRestored.body.data.projectionCompleteness.isComplete, true);
    assert.equal(fefoRestored.body.data.projectionCompleteness.missingProjectionCount, 0);
    assert.equal(fefoRestored.body.data.allocations[0].batchId, BAT_EARLIER);

    const intelRestored = await reqJson(srv.baseUrl, 'POST', '/api/inventory/expiry/intelligence', {
      auth: 'Bearer alpha-read',
      body: { productId: PROD_1, businessDate: '2026-12-20', policy: expiryPolicy },
    });
    assert.equal(intelRestored.status, 200);
    assert.equal(intelRestored.body.data.projectionCompleteness.isComplete, true);
    assert.equal(intelRestored.body.data.totals.staleProjectionCount, 0);
    assert.equal(intelRestored.body.data.totals.totalAvailableQty, '9000');
  } finally {
    await srv.close();
  }
});
