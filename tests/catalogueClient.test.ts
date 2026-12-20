import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  ActorKind,
  ApiErrorCode,
  CATALOGUE_PERMISSIONS,
  ProductClassification,
  ProductLifecycleStatus,
  type AuthPrincipal,
} from '../src/shared/index.ts';
import {
  CatalogueApiError,
  createCatalogueProduct,
  deactivateCatalogueProduct,
  formatCatalogueErrorMessage,
  generateIdempotencyKey,
  getCatalogueProduct,
  listCatalogueProducts,
  updateCatalogueProduct,
} from '../src/services/catalogueClient.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { createApiApp } from '../server/app.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryProductRepository } from '../server/modules/core-distribution/catalogue/inMemoryRepository.ts';
import { InMemoryIdempotencyStore } from '../server/modules/core-distribution/catalogue/router.ts';
import { ProductCatalogueService } from '../server/modules/core-distribution/catalogue/service.ts';

function makePrincipal(tenantId: string, actorId: string): AuthPrincipal {
  return {
    actorId,
    actorKind: ActorKind.HumanUser,
    tenantId,
    roleIds: ['catalogue-manager'],
    permissions: [
      CATALOGUE_PERMISSIONS.READ,
      CATALOGUE_PERMISSIONS.WRITE,
      CATALOGUE_PERMISSIONS.LIFECYCLE,
    ],
  };
}

async function createLiveHarness(withAuth: boolean) {
  const repository = new InMemoryProductRepository();
  const eventBus = new DomainEventBus();
  const service = new ProductCatalogueService({ repository, eventBus });
  const env = loadServerEnv({ NODE_ENV: 'test', PORT: '3000' });
  const app = createApiApp(env, {
    catalogueService: service,
    catalogueIdempotencyStore: new InMemoryIdempotencyStore(),
    ...(withAuth
      ? {
          resolvePrincipal: (req) =>
            req.header('authorization') === 'Bearer client-test-alpha'
              ? makePrincipal('tenant-alpha', 'ui-tester')
              : null,
        }
      : {}),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

test('catalogueClient: surfaces fail-closed 401 UNAUTHORIZED cleanly', async () => {
  const harness = await createLiveHarness(false);
  try {
    await assert.rejects(
      () => listCatalogueProducts({ limit: 20, offset: 0 }, { baseUrl: harness.baseUrl }),
      (err) => {
        assert.ok(err instanceof CatalogueApiError);
        assert.equal(err.statusCode, 401);
        assert.equal(err.apiCode, ApiErrorCode.Unauthorized);
        assert.match(formatCatalogueErrorMessage(err), /HTTP 401/);
        return true;
      },
    );
  } finally {
    await harness.close();
  }
});

test('catalogueClient: executes create, search, pagination, edit, version conflict, lifecycle, and error formatting', async () => {
  const harness = await createLiveHarness(true);
  const clientOpts = {
    baseUrl: harness.baseUrl,
    headers: { authorization: 'Bearer client-test-alpha' },
  };

  try {
    // Create 2 products
    const key1 = generateIdempotencyKey();
    const created1 = await createCatalogueProduct(
      {
        sku: 'rice 5kg',
        nameEn: 'Basmati Rice 5kg',
        nameUr: 'باسمتی چاول 5 کلو',
        classification: ProductClassification.CoreGoods,
        brandId: 'brand-rice',
        categoryId: 'cat-grains',
      },
      key1,
      clientOpts,
    );
    assert.equal(created1.data.sku, 'RICE-5KG');
    assert.equal(created1.idempotentReplay, false);

    // Idempotent replay detected via response header
    const replay = await createCatalogueProduct(
      {
        sku: 'rice 5kg',
        nameEn: 'Basmati Rice 5kg',
        nameUr: 'باسمتی چاول 5 کلو',
        classification: ProductClassification.CoreGoods,
        brandId: 'brand-rice',
        categoryId: 'cat-grains',
      },
      key1,
      clientOpts,
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.data.id, created1.data.id);

    await createCatalogueProduct(
      {
        sku: 'oil 1l',
        nameEn: 'Cooking Oil 1L',
        nameUr: 'کوکنگ آئل 1 لیٹر',
        classification: ProductClassification.CoreGoods,
      },
      generateIdempotencyKey(),
      clientOpts,
    );

    // Pagination
    const page1 = await listCatalogueProducts({ limit: 1, offset: 0 }, clientOpts);
    assert.equal(page1.data.total, 2);
    assert.equal(page1.data.items.length, 1);
    const page2 = await listCatalogueProducts({ limit: 1, offset: 1 }, clientOpts);
    assert.equal(page2.data.items.length, 1);
    assert.notEqual(page1.data.items[0].id, page2.data.items[0].id);

    // Search by Urdu text
    const urSearch = await listCatalogueProducts({ search: 'چاول' }, clientOpts);
    assert.equal(urSearch.data.total, 1);
    assert.equal(urSearch.data.items[0].id, created1.data.id);

    // Retrieve & activate
    const fetched = await getCatalogueProduct(created1.data.id, clientOpts);
    assert.equal(fetched.data.version, 1);

    const activated = await updateCatalogueProduct(
      created1.data.id,
      { expectedVersion: 1, lifecycleStatus: ProductLifecycleStatus.Active },
      generateIdempotencyKey(),
      clientOpts,
    );
    assert.equal(activated.data.lifecycleStatus, ProductLifecycleStatus.Active);
    assert.equal(activated.data.version, 2);

    // Stale expectedVersion conflict surfaced clearly
    await assert.rejects(
      () =>
        updateCatalogueProduct(
          created1.data.id,
          { expectedVersion: 1, nameEn: 'Stale Name' },
          generateIdempotencyKey(),
          clientOpts,
        ),
      (err) => {
        assert.ok(err instanceof CatalogueApiError);
        assert.equal(err.statusCode, 409);
        assert.equal(err.catalogueCode, 'VERSION_CONFLICT');
        assert.match(formatCatalogueErrorMessage(err), /stale version/i);
        return true;
      },
    );

    // Non-destructive deactivation
    const discontinued = await deactivateCatalogueProduct(
      created1.data.id,
      {
        expectedVersion: 2,
        targetStatus: ProductLifecycleStatus.Discontinued,
        reason: 'Seasonal pause',
      },
      generateIdempotencyKey(),
      clientOpts,
    );
    assert.equal(discontinued.data.lifecycleStatus, ProductLifecycleStatus.Discontinued);
    assert.equal(discontinued.data.deactivationReason, 'Seasonal pause');
    assert.equal(discontinued.data.version, 3);
  } finally {
    await harness.close();
  }
});
