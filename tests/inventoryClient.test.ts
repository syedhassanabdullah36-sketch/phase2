import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ActorKind,
  ApiErrorCode,
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionType,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  StockMovementDirection,
  asProductId,
  asUnitId,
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
import {
  InventoryApiError,
  RequestGuard,
  TenantScopedCache,
  formatInventoryErrorMessage,
  formatScaledInventoryQuantity,
  generateIdempotencyKey,
  getInventoryAvailability,
  getInventoryBalance,
  getInventoryReconciliation,
  getInventoryTransaction,
  isInventoryAbortedError,
  listInventoryMovements,
  listInventoryTransactions,
  parsePositiveDecimalToScaledString,
  postInventoryAdjustment,
  postInventoryIssue,
  postInventoryOpeningStock,
  postInventoryReceipt,
  reverseInventoryTransaction,
} from '../src/services/inventoryClient.ts';
import { CatalogueView } from '../src/components/catalogue/CatalogueView.tsx';
import { InventoryView } from '../src/components/inventory/InventoryView.tsx';
import { InventoryPostingPanel } from '../src/components/inventory/InventoryPostingPanel.tsx';
import {
  ProjectionSyncNotice,
  StaleDataBanner,
} from '../src/components/inventory/inventoryUiHelpers.tsx';

const TENANT_A = 'tenant-ui-a';
const TENANT_B = 'tenant-ui-b';
const PROD_1 = asProductId('prod-ui-1');
const PROD_2 = asProductId('prod-ui-2');
const UNIT_EA = asUnitId('unit-ea');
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
  'Bearer alpha-ai': makePrincipal(TENANT_A, 'ai-agent-alpha', {
    actorKind: ActorKind.AiAgent,
    roleIds: ['assistant'],
    permissions: ALL_PERMS,
  }),
  'Bearer beta-full': makePrincipal(TENANT_B, 'user-beta'),
};

async function startTestServer(options?: {
  readonly withAuth?: boolean;
  readonly openingAllowed?: readonly ProductLifecycleStatus[];
}) {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const projRepo = new InMemoryStockBalanceProjectionRepository();

  const unitMap = new Map<string, TrustedProductBaseUnitRef>([
    [`${TENANT_A}:${PROD_1}`, { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
    [`${TENANT_A}:${PROD_2}`, { tenantId: TENANT_A, productId: PROD_2, baseUnitId: UNIT_EA, source: 'product_master' }],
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

test('exact quantity serialization & BigInt precision (zero JS floats, safe idempotency keys)', () => {
  // Exceeds Number.MAX_SAFE_INTEGER (9007199254740991)
  const hugeDecimal = '9007199254740993.125';
  const parsedHuge = parsePositiveDecimalToScaledString(hugeDecimal);
  assert.equal(parsedHuge.valid, true);
  if (parsedHuge.valid) {
    assert.equal(parsedHuge.scaled, '9007199254740993125');
    assert.equal(parsedHuge.decimal, '9007199254740993.125');
    assert.equal(formatScaledInventoryQuantity(parsedHuge.scaled), '9007199254740993.125');
  }

  // Reject zero, negative, excess precision, exponents, non-numeric
  assert.equal(parsePositiveDecimalToScaledString('0').valid, false);
  assert.equal(parsePositiveDecimalToScaledString('0.000').valid, false);
  assert.equal(parsePositiveDecimalToScaledString('-1.5').valid, false);
  assert.equal(parsePositiveDecimalToScaledString('+1.5').valid, false);
  assert.equal(parsePositiveDecimalToScaledString('1.2345').valid, false);
  assert.equal(parsePositiveDecimalToScaledString('1e3').valid, false);
  assert.equal(parsePositiveDecimalToScaledString('NaN').valid, false);
  assert.equal(parsePositiveDecimalToScaledString('Infinity').valid, false);

  // Client-generated idempotency keys must avoid ':' for requestContext compatibility
  for (let i = 0; i < 20; i += 1) {
    const key = generateIdempotencyKey();
    assert.match(key, /^[a-zA-Z0-9._-]{1,128}$/);
    assert.equal(key.includes(':'), false);
  }
});

test('balances (exists: false vs real zero), availability shortfall, receipt/issue/adjustment, ledger & reconciliation', async () => {
  const srv = await startTestServer();
  try {
    const optsA = { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-full' } };

    // Absent balance MUST return 404 (not fabricated 0) and availability reports exists: false
    await assert.rejects(
      () => getInventoryBalance(PROD_1, optsA),
      (err: unknown) => err instanceof InventoryApiError && err.statusCode === 404,
    );
    const absentAvail = await getInventoryAvailability(PROD_1, '5000', optsA);
    assert.equal(absentAvail.data.exists, false);
    assert.equal(absentAvail.data.availableQty, null);

    // Post receipt (10.500 units = 10500)
    const recKey = generateIdempotencyKey();
    const rec = await postInventoryReceipt(
      {
        referenceType: InventoryReferenceType.Grn,
        referenceId: 'grn-1',
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '10500', bucket: StockBucket.Available }],
      },
      recKey,
      optsA,
    );
    assert.equal(rec.data.replayed, false);
    assert.equal(rec.data.projectionSync.status, 'synced');

    // Duplicate idempotent replay returns same postingId & replayed: true
    const recReplay = await postInventoryReceipt(
      {
        referenceType: InventoryReferenceType.Grn,
        referenceId: 'grn-1',
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '10500', bucket: StockBucket.Available }],
      },
      recKey,
      optsA,
    );
    assert.equal(recReplay.data.replayed, true);
    assert.equal(recReplay.data.transaction.postingId, rec.data.transaction.postingId);

    // Idempotency key conflict with different payload returns 409
    await assert.rejects(
      () =>
        postInventoryReceipt(
          {
            referenceType: InventoryReferenceType.Grn,
            referenceId: 'grn-1',
            lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '12000', bucket: StockBucket.Available }],
          },
          recKey,
          optsA,
        ),
      (err: unknown) =>
        err instanceof InventoryApiError &&
        err.statusCode === 409 &&
        err.inventoryCode === InventoryErrorCode.IdempotencyConflict,
    );

    // Post issue (4.250) leaving 6.250 available
    await postInventoryIssue(
      {
        referenceType: InventoryReferenceType.Order,
        referenceId: 'ord-1',
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '4250' }],
      },
      generateIdempotencyKey(),
      optsA,
    );

    // Availability check with shortfall: request 8.000 against 6.250 -> shortfall 1.750 (1750)
    const avail = await getInventoryAvailability(PROD_1, '8000', optsA);
    assert.equal(avail.data.exists, true);
    assert.equal(avail.data.availableQty, '6250');
    assert.equal(avail.data.hasSufficientAvailability, false);
    assert.equal(avail.data.shortfallQty, '1750');

    // Adjustment IN to unavailable bucket (2.000)
    await postInventoryAdjustment(
      {
        referenceType: InventoryReferenceType.Count,
        reason: 'Damaged cartons',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '2000',
            direction: StockMovementDirection.In,
            bucket: StockBucket.Unavailable,
          },
        ],
      },
      generateIdempotencyKey(),
      optsA,
    );

    const bal = await getInventoryBalance(PROD_1, optsA);
    assert.equal(bal.data.availableQty, '6250');
    assert.equal(bal.data.unavailableQty, '2000');
    assert.equal(bal.data.onHandQty, '8250');
    assert.equal(avail.data.isZeroBalance, false);

    // Issue exact remaining available (6.250) -> real zero available (unavailable still 2.000)
    const issueAll = await postInventoryIssue(
      {
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '6250' }],
      },
      generateIdempotencyKey(),
      optsA,
    );

    // Reverse that issue -> available back to 6.250
    const rev = await reverseInventoryTransaction(
      issueAll.data.transaction.id,
      { reason: 'Order cancelled before dispatch' },
      generateIdempotencyKey(),
      optsA,
    );
    assert.equal(rev.data.transaction.transactionType, InventoryTransactionType.Reversal);
    assert.equal(rev.data.projectionSync.status, 'synced');

    // Duplicate reversal returns 409 ALREADY_REVERSED
    await assert.rejects(
      () =>
        reverseInventoryTransaction(
          issueAll.data.transaction.id,
          { reason: 'Second attempt' },
          generateIdempotencyKey(),
          optsA,
        ),
      (err: unknown) =>
        err instanceof InventoryApiError &&
        err.statusCode === 409 &&
        err.inventoryCode === InventoryErrorCode.AlreadyReversed,
    );

    // Ledger history + detail + movements filtering
    const txs = await listInventoryTransactions({ limit: 10 }, optsA);
    assert.equal(txs.data.total, 5);
    const detail = await getInventoryTransaction(rev.data.transaction.id, optsA);
    assert.equal(detail.data.movements.length, 1);
    const movs = await listInventoryMovements({ productId: PROD_1, limit: 20 }, optsA);
    assert.equal(movs.data.total, 5);

    // Read-only reconciliation reports ok: true
    const recon = await getInventoryReconciliation(PROD_1, optsA);
    assert.equal(recon.data.ok, true);
    assert.equal(recon.data.discrepancies.length, 0);
    assert.equal(recon.data.ledgerAvailableQty, '6250');

    // Cross-tenant isolation: Tenant B sees no Tenant A balance
    const optsB = { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer beta-full' } };
    const availB = await getInventoryAvailability(PROD_1, undefined, optsB);
    assert.equal(availB.data.exists, false);
  } finally {
    await srv.close();
  }
});

test('opening stock policy restriction (default 409 vs allowed status)', async () => {
  const closedSrv = await startTestServer({ openingAllowed: [] });
  try {
    const opts = { baseUrl: closedSrv.baseUrl, headers: { Authorization: 'Bearer alpha-full' } };
    await assert.rejects(
      () =>
        postInventoryOpeningStock(
          {
            reason: 'Go-live count',
            lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }],
          },
          generateIdempotencyKey(),
          opts,
        ),
      (err: unknown) =>
        err instanceof InventoryApiError &&
        err.statusCode === 409 &&
        err.inventoryCode === InventoryErrorCode.ProductNotEligible,
    );
  } finally {
    await closedSrv.close();
  }

  const openSrv = await startTestServer({ openingAllowed: [ProductLifecycleStatus.Active] });
  try {
    const opts = { baseUrl: openSrv.baseUrl, headers: { Authorization: 'Bearer alpha-full' } };
    const res = await postInventoryOpeningStock(
      {
        reason: 'Go-live count',
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }],
      },
      generateIdempotencyKey(),
      opts,
    );
    assert.equal(res.data.transaction.transactionType, InventoryTransactionType.OpeningStock);
    assert.equal(res.data.projectionSync.status, 'synced');
  } finally {
    await openSrv.close();
  }
});

test('projectionSync failed warning after committed ledger mutation and no auto-retry', async () => {
  const srv = await startTestServer();
  try {
    const origRun = srv.projRepo.runInProjectionTransaction.bind(srv.projRepo);
    srv.projRepo.runInProjectionTransaction = async () => {
      throw new Error('Simulated projection store outage');
    };

    let fetchCalls = 0;
    const opts = {
      baseUrl: srv.baseUrl,
      headers: { Authorization: 'Bearer alpha-full' },
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        fetchCalls += 1;
        return globalThis.fetch(input, init);
      }) as typeof fetch,
    };

    const res = await postInventoryReceipt(
      {
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3000' }],
      },
      generateIdempotencyKey(),
      opts,
    );

    assert.equal(fetchCalls, 1, 'Mutations must not automatically retry');
    assert.equal(res.data.lifecycleStage, 'posted');
    assert.equal(res.data.projectionSync.status, 'failed');
    assert.match(res.data.projectionSync.error ?? '', /outage/i);

    const noticeHtml = renderToStaticMarkup(
      React.createElement(ProjectionSyncNotice, { projectionSync: res.data.projectionSync }),
    );
    assert.match(noticeHtml, /Ledger committed, but balance projection sync failed/i);
    assert.match(noticeHtml, /Do not re-post/i);

    const staleHtml = renderToStaticMarkup(
      React.createElement(StaleDataBanner, {
        reason: 'Projection sync failed.',
        onRefresh: () => {},
      }),
    );
    assert.match(staleHtml, /Displayed data may be stale/i);

    // Restore projection repo and confirm reconciliation detects MISSING_PROJECTION
    srv.projRepo.runInProjectionTransaction = origRun;
    const recon = await getInventoryReconciliation(PROD_1, opts);
    assert.equal(recon.data.ok, false);
    assert.ok(recon.data.discrepancies.some((d) => d.code === 'MISSING_PROJECTION'));
  } finally {
    await srv.close();
  }
});

test('fail-closed 401, 403 (missing perm, AI actor, spoofed colon tenant header), and error sanitization', async () => {
  const noAuthSrv = await startTestServer({ withAuth: false });
  try {
    await assert.rejects(
      () => listInventoryTransactions({}, { baseUrl: noAuthSrv.baseUrl }),
      (err: unknown) => {
        if (!(err instanceof InventoryApiError)) return false;
        assert.equal(err.statusCode, 401);
        assert.equal(err.apiCode, ApiErrorCode.Unauthorized);
        assert.match(formatInventoryErrorMessage(err), /Authentication required/i);
        return true;
      },
    );
  } finally {
    await noAuthSrv.close();
  }

  const srv = await startTestServer();
  try {
    // Missing mutation permission -> 403
    await assert.rejects(
      () =>
        postInventoryReceipt(
          { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' }] },
          generateIdempotencyKey(),
          { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-read' } },
        ),
      (err: unknown) => err instanceof InventoryApiError && err.statusCode === 403,
    );

    // AI actor blocked from stock mutations -> 403
    await assert.rejects(
      () =>
        postInventoryReceipt(
          { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' }] },
          generateIdempotencyKey(),
          { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-ai' } },
        ),
      (err: unknown) => err instanceof InventoryApiError && err.statusCode === 403,
    );

    // Spoofed colon-containing X-Tenant-Id header -> 403 TENANT_MISMATCH
    await assert.rejects(
      () =>
        listInventoryTransactions(
          {},
          {
            baseUrl: srv.baseUrl,
            headers: {
              Authorization: 'Bearer alpha-full',
              'X-Tenant-Id': 'tenant:spoofed',
            },
          },
        ),
      (err: unknown) =>
        err instanceof InventoryApiError &&
        err.statusCode === 403 &&
        err.inventoryCode === InventoryErrorCode.TenantMismatch,
    );

    // Sanitized 500 error never leaks stack traces
    const internalMsg = formatInventoryErrorMessage(
      new InventoryApiError({
        message: 'stack: at foo.ts:12:3',
        statusCode: 500,
        apiCode: ApiErrorCode.InternalError,
      }),
    );
    assert.doesNotMatch(internalMsg, /foo\.ts/);
    assert.match(internalMsg, /internal error/i);
  } finally {
    await srv.close();
  }
});

test('RequestGuard stale-response isolation and TenantScopedCache context purging', () => {
  const guard = new RequestGuard();
  const tokenTenantA = guard.begin();
  assert.equal(tokenTenantA.isCurrent(), true);
  assert.equal(tokenTenantA.signal.aborted, false);

  guard.reset();
  assert.equal(tokenTenantA.isCurrent(), false);
  assert.equal(tokenTenantA.signal.aborted, true);

  const abortErr = new Error('aborted');
  abortErr.name = 'AbortError';
  assert.equal(isInventoryAbortedError(abortErr), true);

  const cache = new TenantScopedCache<string>();
  cache.set(TENANT_A, 'bal:prod-1', '10500');
  assert.equal(cache.get(TENANT_A, 'bal:prod-1'), '10500');
  assert.equal(cache.get(TENANT_B, 'bal:prod-1'), undefined);

  cache.setContext(TENANT_B);
  assert.equal(cache.get(TENANT_A, 'bal:prod-1'), undefined);
});

test('SSR checks: InventoryView omits AvailabilityTransfer/Repair; CatalogueView P3.1/P3.2 tabs remain intact', () => {
  const invHtml = renderToStaticMarkup(
    React.createElement(InventoryView, { contextKey: TENANT_A, initialTab: 'balances' }),
  );
  assert.match(invHtml, /role="tablist"/);
  assert.match(invHtml, /Balances &amp; Reconciliation/);
  assert.match(invHtml, /Ledger &amp; Reversals/);
  assert.match(invHtml, /Post Movements/);
  assert.doesNotMatch(invHtml, /Availability Transfer/i);
  assert.doesNotMatch(invHtml, /Repair Projection/i);
  assert.doesNotMatch(invHtml, /Repair Balance/i);

  const postHtml = renderToStaticMarkup(
    React.createElement(InventoryPostingPanel, {
      contextKey: TENANT_A,
      onAuthFailure: () => {},
      onMutationCommitted: () => {},
    }),
  );
  assert.match(postHtml, /Receipt/);
  assert.match(postHtml, /Issue/);
  assert.match(postHtml, /Adjustment/);
  assert.match(postHtml, /Opening Stock/);
  assert.doesNotMatch(postHtml, /<button[^>]*>[^<]*Availability Transfer/i);

  // Confirm P3.1/P3.2 CatalogueView tabs remain intact
  const catHtml = renderToStaticMarkup(React.createElement(CatalogueView));
  assert.match(catHtml, /Products/);
  assert.match(catHtml, /Categories/);
  assert.match(catHtml, /Units &amp; Conversions/);
  assert.match(catHtml, /Packaging/);
  assert.match(catHtml, /Barcodes/);
});
