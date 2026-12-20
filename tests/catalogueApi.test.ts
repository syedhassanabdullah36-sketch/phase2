import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  ActorKind,
  ApiErrorCode,
  CATALOGUE_EVENT_TYPES,
  CATALOGUE_PERMISSIONS,
  CatalogueErrorCode,
  ProductClassification,
  ProductLifecycleStatus,
  type AuthPrincipal,
  type ProductRecord,
} from '../src/shared/index.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { createApiApp } from '../server/app.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryProductRepository } from '../server/modules/core-distribution/catalogue/inMemoryRepository.ts';
import { InMemoryIdempotencyStore } from '../server/modules/core-distribution/catalogue/router.ts';
import { ProductCatalogueService } from '../server/modules/core-distribution/catalogue/service.ts';

function makePrincipal(
  tenantId: string,
  actorId: string,
  overrides: Partial<AuthPrincipal> = {},
): AuthPrincipal {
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
    ...overrides,
  };
}

/**
 * Explicit TEST-ONLY token-to-principal map.
 * Never used in production or app startup.
 */
const TEST_PRINCIPALS: Readonly<Record<string, AuthPrincipal>> = {
  'Bearer test-token-alpha': makePrincipal('tenant-alpha', 'user-alpha'),
  'Bearer test-token-beta': makePrincipal('tenant-beta', 'user-beta'),
  'Bearer test-token-readonly': makePrincipal('tenant-alpha', 'user-reader', {
    permissions: [CATALOGUE_PERMISSIONS.READ],
  }),
  'Bearer test-token-ai': makePrincipal('tenant-alpha', 'ai-advisor', {
    actorKind: ActorKind.AiAgent,
  }),
};

interface TestServer {
  readonly baseUrl: string;
  readonly repository: InMemoryProductRepository;
  readonly service: ProductCatalogueService;
  readonly eventBus: DomainEventBus;
  close(): Promise<void>;
}

async function startTestServer(withTestAuth: boolean): Promise<TestServer> {
  const repository = new InMemoryProductRepository();
  const eventBus = new DomainEventBus();
  let seq = 0;
  let tick = Date.parse('2026-12-20T01:00:00.000Z');
  const service = new ProductCatalogueService({
    repository,
    eventBus,
    clock: () => {
      tick += 1000;
      return new Date(tick);
    },
    idGenerator: () => `api-id-${++seq}`,
  });

  const env = loadServerEnv({ NODE_ENV: 'test', PORT: '3000' });
  const app = createApiApp(env, {
    catalogueService: service,
    catalogueIdempotencyStore: new InMemoryIdempotencyStore(),
    ...(withTestAuth
      ? {
          resolvePrincipal: (req) => {
            const authHeader = req.header('authorization');
            if (!authHeader) {
              return null;
            }
            return TEST_PRINCIPALS[authHeader] ?? null;
          },
        }
      : {}),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    repository,
    service,
    eventBus,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

test('catalogue API: default createApiApp fails closed (401) even with x-tenant-id header', async () => {
  const srv = await startTestServer(false);
  try {
    const getRes = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      headers: { 'x-tenant-id': 'tenant-alpha' },
    });
    assert.equal(getRes.status, 401);
    const getJson = (await getRes.json()) as { ok: boolean; error: { code: string } };
    assert.equal(getJson.ok, false);
    assert.equal(getJson.error.code, ApiErrorCode.Unauthorized);

    const postRes = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tenant-id': 'tenant-alpha',
        'idempotency-key': 'idem-unauth-1',
      },
      body: JSON.stringify({
        sku: 'UNAUTH-01',
        nameEn: 'Unauthorized',
        nameUr: 'غیر مجاز',
      }),
    });
    assert.equal(postRes.status, 401);
  } finally {
    await srv.close();
  }
});

test('catalogue API: create, retrieve, list/filter/paginate, update, deactivate, and preserve history', async () => {
  const srv = await startTestServer(true);
  try {
    // 1. Create product
    const createRes = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-create-1',
        'x-correlation-id': 'corr-api-1',
      },
      body: JSON.stringify({
        sku: '  green tea 100g ',
        nameEn: 'Green Tea 100g',
        nameUr: 'سبز چائے 100 گرام',
        description: 'Classic leaf tea',
        classification: ProductClassification.CoreGoods,
        brandId: 'brand-10',
      }),
    });
    assert.equal(createRes.status, 201);
    const createJson = (await createRes.json()) as {
      ok: boolean;
      data: ProductRecord;
      meta: { tenantId?: string; requestId: string };
    };
    assert.equal(createJson.ok, true);
    assert.equal(createJson.meta.tenantId, 'tenant-alpha');
    assert.equal(createJson.data.sku, 'GREEN-TEA-100G');
    assert.equal(createJson.data.lifecycleStatus, ProductLifecycleStatus.Draft);
    assert.equal(createJson.data.version, 1);

    const productId = createJson.data.id;

    // 2. Retrieve created product
    const getRes = await fetch(`${srv.baseUrl}/api/catalogue/products/${productId}`, {
      headers: { authorization: 'Bearer test-token-alpha' },
    });
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as { ok: boolean; data: ProductRecord };
    assert.equal(getJson.data.id, productId);
    assert.equal(getJson.data.nameUr, 'سبز چائے 100 گرام');

    // 3. List with search, classification filter, and pagination
    const listRes = await fetch(
      `${srv.baseUrl}/api/catalogue/products?search=${encodeURIComponent('سبز')}&classification=core_goods&limit=10&offset=0`,
      { headers: { authorization: 'Bearer test-token-alpha' } },
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      ok: boolean;
      data: { items: ProductRecord[]; total: number; limit: number; offset: number };
    };
    assert.equal(listJson.data.total, 1);
    assert.equal(listJson.data.items[0].id, productId);
    assert.equal(listJson.data.limit, 10);
    assert.equal(listJson.data.offset, 0);

    // 4. Activate (lifecycle transition draft -> active)
    const actRes = await fetch(`${srv.baseUrl}/api/catalogue/products/${productId}`, {
      method: 'PATCH',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-activate-1',
      },
      body: JSON.stringify({
        expectedVersion: 1,
        lifecycleStatus: ProductLifecycleStatus.Active,
      }),
    });
    assert.equal(actRes.status, 200);
    const actJson = (await actRes.json()) as { ok: boolean; data: ProductRecord };
    assert.equal(actJson.data.lifecycleStatus, ProductLifecycleStatus.Active);
    assert.equal(actJson.data.version, 2);

    // 5. Update permitted fields
    const patchRes = await fetch(`${srv.baseUrl}/api/catalogue/products/${productId}`, {
      method: 'PATCH',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-patch-1',
      },
      body: JSON.stringify({
        expectedVersion: 2,
        nameEn: 'Premium Green Tea 100g',
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as { ok: boolean; data: ProductRecord };
    assert.equal(patchJson.data.nameEn, 'Premium Green Tea 100g');
    assert.equal(patchJson.data.version, 3);

    // 6. Non-destructive deactivation
    const deactRes = await fetch(`${srv.baseUrl}/api/catalogue/products/${productId}/deactivate`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-deact-1',
      },
      body: JSON.stringify({
        expectedVersion: 3,
        reason: 'Replaced by new pack size',
      }),
    });
    assert.equal(deactRes.status, 200);
    const deactJson = (await deactRes.json()) as { ok: boolean; data: ProductRecord };
    assert.equal(deactJson.data.lifecycleStatus, ProductLifecycleStatus.Discontinued);
    assert.equal(deactJson.data.deactivationReason, 'Replaced by new pack size');
    assert.equal(deactJson.data.version, 4);

    // 7. Audit/history preserved in repository
    const history = await srv.repository.getHistory('tenant-alpha', productId);
    assert.equal(history.length, 4);
    assert.deepEqual(
      history.map((h) => h.eventType),
      [
        CATALOGUE_EVENT_TYPES.CREATED,
        CATALOGUE_EVENT_TYPES.LIFECYCLE_CHANGED,
        CATALOGUE_EVENT_TYPES.UPDATED,
        CATALOGUE_EVENT_TYPES.DEACTIVATED,
      ],
    );
  } finally {
    await srv.close();
  }
});

test('catalogue API: enforces idempotency replay (same hash) and conflict (different hash)', async () => {
  const srv = await startTestServer(true);
  try {
    const bodyA = {
      sku: 'REPLAY-01',
      nameEn: 'Replay Item',
      nameUr: 'ری پلے شے',
    };

    const first = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-replay-key',
      },
      body: JSON.stringify(bodyA),
    });
    assert.equal(first.status, 201);
    assert.equal(first.headers.get('x-idempotent-replay'), null);
    const firstJson = (await first.json()) as { ok: boolean; data: ProductRecord };

    // Repeat with same key and equivalent payload (different key ordering)
    const replay = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-replay-key',
      },
      body: JSON.stringify({
        nameUr: 'ری پلے شے',
        sku: 'REPLAY-01',
        nameEn: 'Replay Item',
      }),
    });
    assert.equal(replay.status, 201);
    assert.equal(replay.headers.get('x-idempotent-replay'), 'true');
    const replayJson = (await replay.json()) as { ok: boolean; data: ProductRecord };
    assert.equal(replayJson.data.id, firstJson.data.id);

    // Ensure history was NOT duplicated on replay
    const history = await srv.repository.getHistory('tenant-alpha', firstJson.data.id);
    assert.equal(history.length, 1);

    // Reuse same key with DIFFERENT payload -> 409 CONFLICT
    const conflict = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-replay-key',
      },
      body: JSON.stringify({
        sku: 'REPLAY-02',
        nameEn: 'Different Item',
        nameUr: 'مختلف شے',
      }),
    });
    assert.equal(conflict.status, 409);
    const conflictJson = (await conflict.json()) as {
      ok: boolean;
      error: { code: string; details?: { catalogueCode?: string } };
    };
    assert.equal(conflictJson.error.code, ApiErrorCode.Conflict);
    assert.equal(conflictJson.error.details?.catalogueCode, 'IDEMPOTENCY_KEY_CONFLICT');
  } finally {
    await srv.close();
  }
});

test('catalogue API: enforces SKU uniqueness per tenant, cross-tenant rejection, and AI denial', async () => {
  const srv = await startTestServer(true);
  try {
    // Create SKU in alpha
    const a1 = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-sku-a1',
      },
      body: JSON.stringify({ sku: 'SOAP 90G', nameEn: 'Soap 90g', nameUr: 'صابن 90 گرام' }),
    });
    assert.equal(a1.status, 201);
    const prodA = ((await a1.json()) as { data: ProductRecord }).data;

    // Duplicate normalized SKU in alpha -> 409 DUPLICATE_SKU
    const a2 = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-sku-a2',
      },
      body: JSON.stringify({ sku: 'SOAP-90G', nameEn: 'Soap Dup', nameUr: 'صابن' }),
    });
    assert.equal(a2.status, 409);
    const a2Json = (await a2.json()) as { error: { details?: { catalogueCode?: string } } };
    assert.equal(a2Json.error.details?.catalogueCode, CatalogueErrorCode.DuplicateSku);

    // Identical SKU in beta -> 201 allowed
    const b1 = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-beta',
        'content-type': 'application/json',
        'idempotency-key': 'idem-sku-b1',
      },
      body: JSON.stringify({ sku: 'SOAP-90G', nameEn: 'Beta Soap', nameUr: 'بیٹا صابن' }),
    });
    assert.equal(b1.status, 201);

    // Cross-tenant header mismatch -> 403 TENANT_MISMATCH
    const headerSpoof = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      headers: {
        authorization: 'Bearer test-token-beta',
        'x-tenant-id': 'tenant-alpha',
      },
    });
    assert.equal(headerSpoof.status, 403);
    const spoofJson = (await headerSpoof.json()) as { error: { details?: { catalogueCode?: string } } };
    assert.equal(spoofJson.error.details?.catalogueCode, CatalogueErrorCode.TenantMismatch);

    // Cross-tenant read by ID -> 404 (no existence leak across tenants)
    const crossRead = await fetch(`${srv.baseUrl}/api/catalogue/products/${prodA.id}`, {
      headers: { authorization: 'Bearer test-token-beta' },
    });
    assert.equal(crossRead.status, 404);

    // Cross-tenant write by ID -> 404
    const crossWrite = await fetch(`${srv.baseUrl}/api/catalogue/products/${prodA.id}`, {
      method: 'PATCH',
      headers: {
        authorization: 'Bearer test-token-beta',
        'content-type': 'application/json',
        'idempotency-key': 'idem-cross-write',
      },
      body: JSON.stringify({ expectedVersion: 1, nameEn: 'Hijack' }),
    });
    assert.equal(crossWrite.status, 404);

    // AI agent write -> 403 PERMISSION_DENIED
    const aiWrite = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-ai',
        'content-type': 'application/json',
        'idempotency-key': 'idem-ai-write',
      },
      body: JSON.stringify({ sku: 'AI-01', nameEn: 'AI Item', nameUr: 'مصنوعی شے' }),
    });
    assert.equal(aiWrite.status, 403);
    const aiJson = (await aiWrite.json()) as { error: { details?: { catalogueCode?: string } } };
    assert.equal(aiJson.error.details?.catalogueCode, CatalogueErrorCode.PermissionDenied);

    // Read-only user write -> 403 PERMISSION_DENIED
    const roWrite = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-readonly',
        'content-type': 'application/json',
        'idempotency-key': 'idem-ro-write',
      },
      body: JSON.stringify({ sku: 'RO-01', nameEn: 'RO Item', nameUr: 'صرف پڑھنے والی شے' }),
    });
    assert.equal(roWrite.status, 403);
  } finally {
    await srv.close();
  }
});

test('catalogue API: rejects missing/invalid idempotency key, bad payloads, immutable fields, invalid lifecycle, stale version, and malformed queries', async () => {
  const srv = await startTestServer(true);
  try {
    // Missing idempotency key -> 400 IDEMPOTENCY_REQUIRED
    const noIdem = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ sku: 'NOIDEM', nameEn: 'No Idem', nameUr: 'بغیر' }),
    });
    assert.equal(noIdem.status, 400);
    assert.equal(((await noIdem.json()) as { error: { code: string } }).error.code, ApiErrorCode.IdempotencyRequired);

    // Invalid idempotency key format -> 400 IDEMPOTENCY_REQUIRED
    const badIdem = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'bad key with spaces!',
      },
      body: JSON.stringify({ sku: 'BADIDEM', nameEn: 'Bad Idem', nameUr: 'غلط' }),
    });
    assert.equal(badIdem.status, 400);

    // Invalid query limit -> 400 VALIDATION_ERROR
    const badQuery = await fetch(`${srv.baseUrl}/api/catalogue/products?limit=999`, {
      headers: { authorization: 'Bearer test-token-alpha' },
    });
    assert.equal(badQuery.status, 400);
    assert.equal(
      ((await badQuery.json()) as { error: { details?: { catalogueCode?: string } } }).error.details?.catalogueCode,
      CatalogueErrorCode.ValidationError,
    );

    // Invalid payload (missing nameUr) -> 400
    const badPayload = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-bad-payload',
      },
      body: JSON.stringify({ sku: 'BAD-01', nameEn: 'Missing Urdu' }),
    });
    assert.equal(badPayload.status, 400);

    // Seed valid product
    const seedRes = await fetch(`${srv.baseUrl}/api/catalogue/products`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-seed-valid',
      },
      body: JSON.stringify({ sku: 'VAL-01', nameEn: 'Valid Item', nameUr: 'درست شے' }),
    });
    const prod = ((await seedRes.json()) as { data: ProductRecord }).data;

    // Immutable field update -> 400
    const immutRes = await fetch(`${srv.baseUrl}/api/catalogue/products/${prod.id}`, {
      method: 'PATCH',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-immut-1',
      },
      body: JSON.stringify({ expectedVersion: 1, createdBy: 'spoof' }),
    });
    assert.equal(immutRes.status, 400);

    // Invalid lifecycle transition (draft -> discontinued) -> 409
    const badLcRes = await fetch(`${srv.baseUrl}/api/catalogue/products/${prod.id}/deactivate`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-bad-lc',
      },
      body: JSON.stringify({ expectedVersion: 1, reason: 'Invalid early pause' }),
    });
    assert.equal(badLcRes.status, 409);
    assert.equal(
      ((await badLcRes.json()) as { error: { details?: { catalogueCode?: string } } }).error.details?.catalogueCode,
      CatalogueErrorCode.InvalidLifecycleTransition,
    );

    // Stale expectedVersion -> 409
    const staleRes = await fetch(`${srv.baseUrl}/api/catalogue/products/${prod.id}`, {
      method: 'PATCH',
      headers: {
        authorization: 'Bearer test-token-alpha',
        'content-type': 'application/json',
        'idempotency-key': 'idem-stale-ver',
      },
      body: JSON.stringify({ expectedVersion: 99, nameEn: 'Stale Edit' }),
    });
    assert.equal(staleRes.status, 409);
    assert.equal(
      ((await staleRes.json()) as { error: { details?: { catalogueCode?: string } } }).error.details?.catalogueCode,
      CatalogueErrorCode.VersionConflict,
    );
  } finally {
    await srv.close();
  }
});
