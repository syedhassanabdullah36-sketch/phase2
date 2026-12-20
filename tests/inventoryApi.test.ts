import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  ActorKind,
  ApiErrorCode,
  asProductId,
  asUnitId,
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  StockMovementDirection,
  type AuthPrincipal,
  type ProductId,
  type ProductRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { InMemoryStockBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryProjectionRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { StockBalanceProjectionService } from '../server/modules/core-distribution/inventory/projectionService.ts';
import { StockLedgerService } from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const PROD_1 = asProductId('prod-api-1');
const PROD_2 = asProductId('prod-api-2');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');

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
  'Bearer malformed': makePrincipal('bad tenant!', 'user/bad'),
};

interface TestServer {
  readonly baseUrl: string;
  readonly projRepo: InMemoryStockBalanceProjectionRepository;
  readonly close: () => Promise<void>;
}

async function startTestServer(options?: {
  readonly withAuth?: boolean;
  readonly openingAllowed?: readonly ProductLifecycleStatus[];
}): Promise<TestServer> {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const projRepo = new InMemoryStockBalanceProjectionRepository();

  const unitMap = new Map<string, TrustedProductBaseUnitRef>([
    [`${TENANT_A}:${PROD_1}`, { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
    [`${TENANT_A}:${PROD_2}`, { tenantId: TENANT_A, productId: PROD_2, baseUnitId: UNIT_KG, source: 'product_master' }],
    [`${TENANT_B}:${PROD_1}`, { tenantId: TENANT_B, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
  ]);

  const stockLedgerService = new StockLedgerService({
    repository: ledgerRepo,
    baseUnitResolver: {
      async resolveProductBaseUnit(tenantId, productId) {
        return unitMap.get(`${tenantId}:${productId}`) ?? null;
      },
    },
    productRepository: {
      async getById(tenantId, id) {
        return unitMap.has(`${tenantId}:${id}`) ? makeProduct(tenantId, id) : null;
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

  const env = loadServerEnv();
  const app = createApiApp(env, {
    stockLedgerService,
    stockBalanceProjectionService,
    ...(options?.withAuth === false
      ? {}
      : {
          resolvePrincipal: async (req) => {
            const header = req.header('authorization');
            return header ? (TEST_TOKENS[header] ?? null) : null;
          },
        }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    projRepo,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

async function reqJson(
  baseUrl: string,
  method: string,
  path: string,
  options: {
    readonly token?: string;
    readonly idempotencyKey?: string;
    readonly tenantHeader?: string;
    readonly body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = options.token;
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  if (options.tenantHeader !== undefined) headers['X-Tenant-Id'] = options.tenantHeader;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = (await res.json()) as Record<string, any>;
  return { status: res.status, json };
}

test('inventory API: fails closed (401) by default across all routes when auth is unconfigured', async () => {
  const srv = await startTestServer({ withAuth: false });
  try {
    const routes: Array<[string, string, unknown?]> = [
      ['POST', '/api/inventory/receipts', { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] }],
      ['POST', '/api/inventory/issues', { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] }],
      ['POST', '/api/inventory/adjustments', { reason: 'x', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: 'in', quantity: '100' }] }],
      ['POST', '/api/inventory/opening-stock', { reason: 'x', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] }],
      ['POST', '/api/inventory/transactions/tx-1/reverse', { reason: 'x' }],
      ['POST', '/api/inventory/availability-transfers', {}],
      ['GET', '/api/inventory/transactions'],
      ['GET', '/api/inventory/transactions/tx-1'],
      ['GET', '/api/inventory/movements'],
      ['GET', '/api/inventory/movements/mv-1'],
      ['GET', `/api/inventory/balances/${PROD_1}`],
      ['GET', `/api/inventory/availability/${PROD_1}`],
      ['GET', `/api/inventory/reconciliation/${PROD_1}`],
    ];
    for (const [method, path, body] of routes) {
      const { status, json } = await reqJson(srv.baseUrl, method, path, {
        idempotencyKey: 'k-unauth',
        body,
      });
      assert.equal(status, 401, `${method} ${path} must return 401`);
      assert.equal(json.ok, false);
      assert.equal(json.error.code, ApiErrorCode.Unauthorized);
    }
  } finally {
    await srv.close();
  }
});

test('inventory API: full lifecycle, idempotency replay/conflict, reversal, and ledger/projection consistency', async () => {
  const srv = await startTestServer({ openingAllowed: [ProductLifecycleStatus.Active] });
  try {
    // Missing balance returns 404; availability returns exists: false (no fabricated 0)
    const missBal = await reqJson(srv.baseUrl, 'GET', `/api/inventory/balances/${PROD_1}`, {
      token: 'Bearer alpha-full',
    });
    assert.equal(missBal.status, 404);

    const missAvail = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/availability/${PROD_1}?requestedQty=500`,
      { token: 'Bearer alpha-full' },
    );
    assert.equal(missAvail.status, 200);
    assert.equal(missAvail.json.data.exists, false);
    assert.equal(missAvail.json.data.availableQty, null);

    // Opening stock succeeds when explicitly allowed by host policy
    const op = await reqJson(srv.baseUrl, 'POST', '/api/inventory/opening-stock', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'api-op-1',
      body: {
        reason: 'Initial load',
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }],
      },
    });
    assert.equal(op.status, 201);
    assert.equal(op.json.data.projectionSync.status, 'synced');

    // Receipt -> 201 fresh, 200 replay with identical postingId, 409 conflict on different payload
    const rcptBody = {
      referenceId: 'grn-api-1',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3000' }],
    };
    const rcpt = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'api-rcpt-1',
      body: rcptBody,
    });
    assert.equal(rcpt.status, 201);
    assert.equal(rcpt.json.data.replayed, false);
    assert.equal(rcpt.json.data.projectionSync.status, 'synced');

    const replay = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'api-rcpt-1',
      body: rcptBody,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.data.replayed, true);
    assert.equal(replay.json.data.transaction.postingId, rcpt.json.data.transaction.postingId);

    const conflict = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'api-rcpt-1',
      body: {
        referenceId: 'grn-api-1',
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '9000' }],
      },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error.details.inventoryCode, InventoryErrorCode.IdempotencyConflict);

    // Issue + Adjustment
    const iss = await reqJson(srv.baseUrl, 'POST', '/api/inventory/issues', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'api-iss-1',
      body: { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '2000' }] },
    });
    assert.equal(iss.status, 201);

    const adj = await reqJson(srv.baseUrl, 'POST', '/api/inventory/adjustments', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'api-adj-1',
      body: {
        reason: 'Found carton',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            direction: StockMovementDirection.In,
            quantity: '1000',
            bucket: StockBucket.Unavailable,
          },
        ],
      },
    });
    assert.equal(adj.status, 201);

    // Reverse the issue -> full reversal
    const rev = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/transactions/${iss.json.data.transaction.id}/reverse`,
      {
        token: 'Bearer alpha-full',
        idempotencyKey: 'api-rev-1',
        body: { reason: 'Customer cancelled' },
      },
    );
    assert.equal(rev.status, 201);
    assert.equal(rev.json.data.projectionSync.status, 'synced');

    // Duplicate reversal -> 409 ALREADY_REVERSED
    const dupRev = await reqJson(
      srv.baseUrl,
      'POST',
      `/api/inventory/transactions/${iss.json.data.transaction.id}/reverse`,
      {
        token: 'Bearer alpha-full',
        idempotencyKey: 'api-rev-2',
        body: { reason: 'Second attempt' },
      },
    );
    assert.equal(dupRev.status, 409);
    assert.equal(dupRev.json.error.details.inventoryCode, InventoryErrorCode.AlreadyReversed);

    // Verify balance, availability, ledger history, and reconciliation agree exactly
    const bal = await reqJson(srv.baseUrl, 'GET', `/api/inventory/balances/${PROD_1}`, {
      token: 'Bearer alpha-read',
    });
    assert.equal(bal.status, 200);
    assert.equal(bal.json.data.availableQty, '8000'); // 5000 + 3000 - 2000 + 2000
    assert.equal(bal.json.data.unavailableQty, '1000');
    assert.equal(bal.json.data.onHandQty, '9000');

    const avail = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/availability/${PROD_1}?requestedQty=8500`,
      { token: 'Bearer alpha-read' },
    );
    assert.equal(avail.status, 200);
    assert.equal(avail.json.data.exists, true);
    assert.equal(avail.json.data.hasSufficientAvailability, false);
    assert.equal(avail.json.data.shortfallQty, '500');

    const recon = await reqJson(srv.baseUrl, 'GET', `/api/inventory/reconciliation/${PROD_1}`, {
      token: 'Bearer alpha-read',
    });
    assert.equal(recon.status, 200);
    assert.equal(recon.json.data.ok, true);
    assert.equal(recon.json.data.discrepancies.length, 0);

    const txList = await reqJson(srv.baseUrl, 'GET', '/api/inventory/transactions?limit=10', {
      token: 'Bearer alpha-read',
    });
    assert.equal(txList.status, 200);
    assert.equal(txList.json.data.total, 5);

    const txDetail = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/transactions/${rcpt.json.data.transaction.id}`,
      { token: 'Bearer alpha-read' },
    );
    assert.equal(txDetail.status, 200);
    assert.equal(txDetail.json.data.movements.length, 1);

    const mvList = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/movements?productId=${PROD_1}`,
      { token: 'Bearer alpha-read' },
    );
    assert.equal(mvList.status, 200);
    assert.equal(mvList.json.data.total, 5);

    const mvDetail = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/movements/${rcpt.json.data.movements[0].id}`,
      { token: 'Bearer alpha-read' },
    );
    assert.equal(mvDetail.status, 200);
    assert.equal(mvDetail.json.data.quantity, '3000');
  } finally {
    await srv.close();
  }
});

test('inventory API: enforces RBAC, AI block, tenant tampering rejection, malformed DTOs, unsupported routes, and sync fault visibility', async () => {
  const srv = await startTestServer();
  try {
    // Malformed principal -> 401
    const mal = await reqJson(srv.baseUrl, 'GET', '/api/inventory/transactions', {
      token: 'Bearer malformed',
    });
    assert.equal(mal.status, 401);

    // Spoofed/mismatched raw X-Tenant-Id header (including colon token) -> 403
    const hdrSpoof = await reqJson(srv.baseUrl, 'GET', '/api/inventory/transactions', {
      token: 'Bearer alpha-read',
      tenantHeader: 'tenant-beta',
    });
    assert.equal(hdrSpoof.status, 403);
    const hdrColon = await reqJson(srv.baseUrl, 'GET', '/api/inventory/transactions', {
      token: 'Bearer alpha-read',
      tenantHeader: 'tenant-alpha:evil',
    });
    assert.equal(hdrColon.status, 403);

    // Query ?tenantId= rejected (400)
    const qTenant = await reqJson(srv.baseUrl, 'GET', '/api/inventory/transactions?tenantId=tenant-beta', {
      token: 'Bearer alpha-read',
    });
    assert.equal(qTenant.status, 400);

    // Body tenantId rejected (403)
    const bTenant = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'k-body-t',
      body: { tenantId: TENANT_B, lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
    });
    assert.equal(bTenant.status, 403);

    // Unauthorized role (read-only / write-only) -> 403
    const noWrite = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-read',
      idempotencyKey: 'k-nw',
      body: { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
    });
    assert.equal(noWrite.status, 403);

    const noAdjust = await reqJson(srv.baseUrl, 'POST', '/api/inventory/adjustments', {
      token: 'Bearer alpha-write',
      idempotencyKey: 'k-na',
      body: { reason: 'x', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: 'in', quantity: '100' }] },
    });
    assert.equal(noAdjust.status, 403);

    // AI actor blocked on ALL mutations (403)
    for (const [path, body] of [
      ['/api/inventory/receipts', { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] }],
      ['/api/inventory/issues', { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] }],
      ['/api/inventory/adjustments', { reason: 'AI', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: 'in', quantity: '100' }] }],
      ['/api/inventory/opening-stock', { reason: 'AI', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] }],
      ['/api/inventory/transactions/tx-1/reverse', { reason: 'AI' }],
    ] as const) {
      const aiRes = await reqJson(srv.baseUrl, 'POST', path, {
        token: 'Bearer alpha-ai',
        idempotencyKey: `k-ai-${path.replace(/[^a-z]/g, '')}`,
        body,
      });
      assert.equal(aiRes.status, 403, `AI must be blocked on ${path}`);
    }

    // Missing Idempotency-Key -> 400
    const noKey = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      body: { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
    });
    assert.equal(noKey.status, 400);
    assert.equal(noKey.json.error.code, ApiErrorCode.IdempotencyRequired);

    // Unsupported AvailabilityTransfer -> 501 NOT_IMPLEMENTED
    const xfer = await reqJson(srv.baseUrl, 'POST', '/api/inventory/availability-transfers', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'k-xfer',
      body: {},
    });
    assert.equal(xfer.status, 501);
    assert.equal(xfer.json.error.code, ApiErrorCode.NotImplemented);

    // Projection repair route is intentionally NOT exposed (404)
    const repair = await reqJson(srv.baseUrl, 'POST', `/api/inventory/reconciliation/${PROD_1}/repair`, {
      token: 'Bearer alpha-full',
      idempotencyKey: 'k-rep',
      body: { reason: 'should not exist' },
    });
    assert.equal(repair.status, 404);

    // Opening stock blocked under default fail-closed policy (409 PRODUCT_NOT_ELIGIBLE)
    const opBlocked = await reqJson(srv.baseUrl, 'POST', '/api/inventory/opening-stock', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'k-op-def',
      body: { reason: 'Init', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
    });
    assert.equal(opBlocked.status, 409);
    assert.equal(opBlocked.json.error.details.inventoryCode, InventoryErrorCode.ProductNotEligible);

    // Invalid DTOs: numeric float quantity, unknown spoofed field -> 400
    const numQty = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'k-num',
      body: { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: 100 }] },
    });
    assert.equal(numQty.status, 400);

    const extraField = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'k-extra',
      body: { status: 'posted', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
    });
    assert.equal(extraField.status, 400);

    // Tenant isolation: Tenant A receipt invisible to Tenant B
    const aRcpt = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'k-iso-a',
      body: { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '500' }] },
    });
    assert.equal(aRcpt.status, 201);
    const bLookup = await reqJson(
      srv.baseUrl,
      'GET',
      `/api/inventory/transactions/${aRcpt.json.data.transaction.id}`,
      { token: 'Bearer beta-full' },
    );
    assert.equal(bLookup.status, 404);
    const bBal = await reqJson(srv.baseUrl, 'GET', `/api/inventory/balances/${PROD_1}`, {
      token: 'Bearer beta-full',
    });
    assert.equal(bBal.status, 404);

    // Projection sync failure is reported transparently without hiding ledger commit
    srv.projRepo.setFaultHooks({ failAfterMarkerIndex: 0 });
    const syncFail = await reqJson(srv.baseUrl, 'POST', '/api/inventory/receipts', {
      token: 'Bearer alpha-full',
      idempotencyKey: 'k-sync-fail',
      body: { lines: [{ productId: PROD_2, baseUnitId: UNIT_KG, quantity: '1000' }] },
    });
    assert.equal(syncFail.status, 201);
    assert.equal(syncFail.json.data.projectionSync.status, 'failed');
    assert.ok(syncFail.json.data.projectionSync.error);

    // Reconciliation explicitly catches MISSING_PROJECTION
    const reconAfter = await reqJson(srv.baseUrl, 'GET', `/api/inventory/reconciliation/${PROD_2}`, {
      token: 'Bearer alpha-read',
    });
    assert.equal(reconAfter.status, 200);
    assert.equal(reconAfter.json.data.ok, false);
    assert.ok(reconAfter.json.data.discrepancies.some((d: any) => d.code === 'MISSING_PROJECTION'));
  } finally {
    await srv.close();
  }
});
