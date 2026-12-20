import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  ActorKind,
  ApiErrorCode,
  BarcodeSymbology,
  CATALOGUE_PERMISSIONS,
  DomainId,
  ProductClassification,
  TAXONOMY_EVENT_TYPES,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  UnitDimension,
  type AuthPrincipal,
  type CategoryRecord,
  type ProductBarcodeRecord,
  type ProductPackagingRecord,
  type ProductRecord,
  type UnitConversionRecord,
  type UnitRecord,
} from '../src/shared/index.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryProductBarcodeRepository } from '../server/modules/core-distribution/catalogue/barcodes/inMemoryRepository.ts';
import { BarcodeService } from '../server/modules/core-distribution/catalogue/barcodes/service.ts';
import { InMemoryCategoryRepository } from '../server/modules/core-distribution/catalogue/categories/inMemoryRepository.ts';
import {
  CategoryService,
  createProductCategoryReferenceChecker,
} from '../server/modules/core-distribution/catalogue/categories/service.ts';
import { InMemoryProductRepository } from '../server/modules/core-distribution/catalogue/inMemoryRepository.ts';
import { InMemoryProductPackagingRepository } from '../server/modules/core-distribution/catalogue/packaging/inMemoryRepository.ts';
import {
  createPackagingUnitReferenceChecker,
  PackagingService,
} from '../server/modules/core-distribution/catalogue/packaging/service.ts';
import { InMemoryIdempotencyStore } from '../server/modules/core-distribution/catalogue/router.ts';
import { ProductCatalogueService } from '../server/modules/core-distribution/catalogue/service.ts';
import { InMemoryUnitRepository } from '../server/modules/core-distribution/catalogue/units/inMemoryRepository.ts';
import { UnitService } from '../server/modules/core-distribution/catalogue/units/service.ts';
import { createBarcodePackagingReferenceChecker } from '../server/modules/core-distribution/catalogue/barcodes/service.ts';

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

const TEST_PRINCIPALS: Readonly<Record<string, AuthPrincipal>> = {
  'Bearer alpha-full': makePrincipal('tenant-alpha', 'user-alpha'),
  'Bearer beta-full': makePrincipal('tenant-beta', 'user-beta'),
  'Bearer alpha-read': makePrincipal('tenant-alpha', 'reader-alpha', {
    permissions: [CATALOGUE_PERMISSIONS.READ],
  }),
  'Bearer alpha-write-no-life': makePrincipal('tenant-alpha', 'writer-alpha', {
    permissions: [CATALOGUE_PERMISSIONS.READ, CATALOGUE_PERMISSIONS.WRITE],
  }),
  'Bearer alpha-ai': makePrincipal('tenant-alpha', 'ai-alpha', {
    actorKind: ActorKind.AiAgent,
  }),
  'Bearer bad-principal': {
    actorId: 'bad actor spaces!',
    actorKind: ActorKind.HumanUser,
    tenantId: 'tenant-alpha',
    roleIds: ['catalogue-manager'],
    permissions: [CATALOGUE_PERMISSIONS.READ],
  },
};

interface ApiErrJson {
  ok: false;
  error: { code: string; message: string; details?: Record<string, unknown> };
  meta: { requestId: string; apiVersion: string; tenantId?: string };
}

interface ApiOkJson<T> {
  ok: true;
  data: T;
  meta: { requestId: string; apiVersion: string; tenantId?: string };
}

async function startServer(options: { withAuth?: boolean; eventBus?: DomainEventBus } = {}) {
  const productRepo = new InMemoryProductRepository();
  const categoryRepo = new InMemoryCategoryRepository();
  const unitRepo = new InMemoryUnitRepository();
  const packagingRepo = new InMemoryProductPackagingRepository();
  const barcodeRepo = new InMemoryProductBarcodeRepository();
  const eventBus = options.eventBus ?? new DomainEventBus();

  let seq = 0;
  let tick = Date.parse('2026-12-20T06:00:00.000Z');
  const nextClock = () => {
    tick += 1000;
    return new Date(tick);
  };

  const catalogueService = new ProductCatalogueService({
    repository: productRepo,
    categoryRepository: categoryRepo,
    eventBus,
    clock: nextClock,
    idGenerator: () => `prod-${++seq}`,
  });
  const categoryService = new CategoryService({
    repository: categoryRepo,
    hasActiveProducts: createProductCategoryReferenceChecker(productRepo),
    eventBus,
    clock: nextClock,
    idGenerator: () => `cat-${++seq}`,
  });
  const unitService = new UnitService({
    repository: unitRepo,
    eventBus,
    hasActiveReferences: createPackagingUnitReferenceChecker(packagingRepo),
    clock: nextClock,
    idGenerator: () => `unit-${++seq}`,
  });
  const packagingService = new PackagingService({
    repository: packagingRepo,
    productRepository: productRepo,
    unitRepository: unitRepo,
    eventBus,
    hasActiveReferences: createBarcodePackagingReferenceChecker(barcodeRepo),
    clock: nextClock,
    idGenerator: () => `pkg-${++seq}`,
  });
  const barcodeService = new BarcodeService({
    repository: barcodeRepo,
    productRepository: productRepo,
    packagingRepository: packagingRepo,
    eventBus,
    clock: nextClock,
    idGenerator: () => `bc-${++seq}`,
  });

  const env = loadServerEnv({ NODE_ENV: 'test', PORT: '3000' });
  const app = createApiApp(env, {
    catalogueService,
    categoryService,
    unitService,
    packagingService,
    barcodeService,
    catalogueIdempotencyStore: new InMemoryIdempotencyStore(),
    ...(options.withAuth
      ? {
          resolvePrincipal: (req) => {
            const auth = req.header('authorization');
            return auth ? (TEST_PRINCIPALS[auth] ?? null) : null;
          },
        }
      : {}),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    productRepo,
    categoryRepo,
    unitRepo,
    packagingRepo,
    barcodeRepo,
    eventBus,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

test('taxonomy API: fails closed (401) by default across all four route groups', async () => {
  const srv = await startServer({ withAuth: false });
  try {
    for (const [method, urlPath] of [
      ['GET', '/api/catalogue/categories'],
      ['POST', '/api/catalogue/categories'],
      ['GET', '/api/catalogue/units'],
      ['POST', '/api/catalogue/units'],
      ['GET', '/api/catalogue/unit-conversions'],
      ['POST', '/api/catalogue/unit-conversions/convert'],
      ['GET', '/api/catalogue/packaging'],
      ['POST', '/api/catalogue/packaging'],
      ['GET', '/api/catalogue/barcodes'],
      ['GET', '/api/catalogue/barcodes/lookup?symbology=EAN13&value=4006381333931'],
      ['POST', '/api/catalogue/barcodes'],
    ] as const) {
      const res = await fetch(`${srv.baseUrl}${urlPath}`, {
        method,
        headers: {
          'x-tenant-id': 'tenant-alpha',
          'content-type': 'application/json',
        },
        ...(method === 'POST' ? { body: JSON.stringify({}) } : {}),
      });
      assert.equal(res.status, 401, `Expected 401 for ${method} ${urlPath}`);
      const json = (await res.json()) as ApiErrJson;
      assert.equal(json.ok, false);
      assert.equal(json.error.code, ApiErrorCode.Unauthorized);
    }
  } finally {
    await srv.close();
  }
});

test('taxonomy API: enforces RBAC, AI denial, header discrepancy safety, tenant tampering rejection, and sanitized errors', async () => {
  const srv = await startServer({ withAuth: true });
  try {
    // Malformed principal -> 401
    const badPrin = await fetch(`${srv.baseUrl}/api/catalogue/categories`, {
      headers: { authorization: 'Bearer bad-principal' },
    });
    assert.equal(badPrin.status, 401);

    // Cross-tenant x-tenant-id header -> 403 TENANT_MISMATCH
    const hdrSpoof = await fetch(`${srv.baseUrl}/api/catalogue/units`, {
      headers: {
        authorization: 'Bearer alpha-full',
        'x-tenant-id': 'tenant-beta',
      },
    });
    assert.equal(hdrSpoof.status, 403);
    assert.equal(((await hdrSpoof.json()) as ApiErrJson).error.details?.taxonomyCode, TaxonomyErrorCode.TenantMismatch);

    // Raw colon-containing x-tenant-id header fails closed (403) instead of being silently ignored
    const colonHdr = await fetch(`${srv.baseUrl}/api/catalogue/barcodes`, {
      headers: {
        authorization: 'Bearer alpha-full',
        'x-tenant-id': 'tenant:spoof',
      },
    });
    assert.equal(colonHdr.status, 403);
    assert.equal(((await colonHdr.json()) as ApiErrJson).error.details?.taxonomyCode, TaxonomyErrorCode.TenantMismatch);

    // Colon-containing idempotency-key rejected by requestContext.ts SAFE_ID_PATTERN -> 400 IDEMPOTENCY_REQUIRED
    const colonIdem = await fetch(`${srv.baseUrl}/api/catalogue/categories`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-full',
        'content-type': 'application/json',
        'idempotency-key': 'req:colon:1',
      },
      body: JSON.stringify({ code: 'CAT1', nameEn: 'Cat', nameUr: 'زمرہ' }),
    });
    assert.equal(colonIdem.status, 400);
    assert.equal(((await colonIdem.json()) as ApiErrJson).error.code, ApiErrorCode.IdempotencyRequired);

    // Query tenantId tampering rejected (400)
    const qryTamper = await fetch(`${srv.baseUrl}/api/catalogue/categories?tenantId=tenant-beta`, {
      headers: { authorization: 'Bearer alpha-full' },
    });
    assert.equal(qryTamper.status, 400);

    // Unknown query param rejected (400)
    const unknownQry = await fetch(`${srv.baseUrl}/api/catalogue/units?unexpected=1`, {
      headers: { authorization: 'Bearer alpha-full' },
    });
    assert.equal(unknownQry.status, 400);

    // Body tenantId tampering rejected (403 TENANT_MISMATCH)
    const bodyTamper = await fetch(`${srv.baseUrl}/api/catalogue/categories`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-full',
        'content-type': 'application/json',
        'idempotency-key': 'idem-body-tamper',
      },
      body: JSON.stringify({
        tenantId: 'tenant-beta',
        code: 'EVIL',
        nameEn: 'Evil',
        nameUr: 'بد',
      }),
    });
    assert.equal(bodyTamper.status, 403);
    assert.equal(((await bodyTamper.json()) as ApiErrJson).error.details?.taxonomyCode, TaxonomyErrorCode.TenantMismatch);

    // Read-only denied on write (403), even without idempotency key
    const roWrite = await fetch(`${srv.baseUrl}/api/catalogue/categories`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-read',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ code: 'NO', nameEn: 'No', nameUr: 'نہیں' }),
    });
    assert.equal(roWrite.status, 403);

    // AI agent denied on mutation (403), allowed on read (200)
    const aiRead = await fetch(`${srv.baseUrl}/api/catalogue/categories`, {
      headers: { authorization: 'Bearer alpha-ai' },
    });
    assert.equal(aiRead.status, 200);
    const aiWrite = await fetch(`${srv.baseUrl}/api/catalogue/barcodes`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-ai',
        'content-type': 'application/json',
        'idempotency-key': 'idem-ai-bc',
      },
      body: JSON.stringify({
        productId: 'p1',
        packagingId: 'pkg1',
        symbology: BarcodeSymbology.Internal,
        value: 'AI-NO',
      }),
    });
    assert.equal(aiWrite.status, 403);

    // Writer without LIFECYCLE denied on archive (403)
    const noLife = await fetch(`${srv.baseUrl}/api/catalogue/categories/cat-x/archive`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-write-no-life',
        'content-type': 'application/json',
        'idempotency-key': 'idem-no-life',
      },
      body: JSON.stringify({ expectedVersion: 1, reason: 'No permission' }),
    });
    assert.equal(noLife.status, 403);

    // Authenticated mutation missing idempotency-key -> 400 IDEMPOTENCY_REQUIRED
    const missingIdem = await fetch(`${srv.baseUrl}/api/catalogue/units`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-full',
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(missingIdem.status, 400);
    assert.equal(((await missingIdem.json()) as ApiErrJson).error.code, ApiErrorCode.IdempotencyRequired);

    // Malformed JSON -> 400 BAD_REQUEST; unknown route -> 404 NOT_FOUND
    const badJson = await fetch(`${srv.baseUrl}/api/catalogue/units`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-full',
        'content-type': 'application/json',
        'idempotency-key': 'idem-bad-json',
      },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);

    const notFound = await fetch(`${srv.baseUrl}/api/catalogue/nonexistent`, {
      headers: { authorization: 'Bearer alpha-full' },
    });
    assert.equal(notFound.status, 404);
  } finally {
    await srv.close();
  }
});

test('taxonomy API: full end-to-end HTTP lifecycle across Categories, Products, Units/Conversions, Packaging, and Barcodes', async () => {
  const srv = await startServer({ withAuth: true });
  try {
    const postJson = async <T>(
      urlPath: string,
      token: string,
      body: unknown,
      idemKey?: string,
    ) => {
      const res = await fetch(`${srv.baseUrl}${urlPath}`, {
        method: 'POST',
        headers: {
          authorization: token,
          'content-type': 'application/json',
          ...(idemKey ? { 'idempotency-key': idemKey } : {}),
        },
        body: JSON.stringify(body),
      });
      return { res, json: (await res.json()) as ApiOkJson<T> | ApiErrJson };
    };
    const patchJson = async <T>(
      urlPath: string,
      token: string,
      body: unknown,
      idemKey: string,
    ) => {
      const res = await fetch(`${srv.baseUrl}${urlPath}`, {
        method: 'PATCH',
        headers: {
          authorization: token,
          'content-type': 'application/json',
          'idempotency-key': idemKey,
        },
        body: JSON.stringify(body),
      });
      return { res, json: (await res.json()) as ApiOkJson<T> | ApiErrJson };
    };
    const getJson = async <T>(urlPath: string, token: string) => {
      const res = await fetch(`${srv.baseUrl}${urlPath}`, {
        headers: { authorization: token },
      });
      return { res, json: (await res.json()) as ApiOkJson<T> | ApiErrJson };
    };

    // 1. Categories + hierarchy + product integration
    const catRoot = await postJson<CategoryRecord>(
      '/api/catalogue/categories',
      'Bearer alpha-full',
      { code: 'beverages', nameEn: 'Beverages', nameUr: 'مشروبات' },
      'idem-cat-root',
    );
    assert.equal(catRoot.res.status, 201);
    assert.equal(catRoot.json.ok, true);
    const rootCatId = (catRoot.json as ApiOkJson<CategoryRecord>).data.id;

    // Idempotent replay returns exact same category ID; different payload returns 409
    const catReplay = await postJson<CategoryRecord>(
      '/api/catalogue/categories',
      'Bearer alpha-full',
      { nameUr: 'مشروبات', nameEn: 'Beverages', code: 'beverages' },
      'idem-cat-root',
    );
    assert.equal(catReplay.res.status, 201);
    assert.equal((catReplay.json as ApiOkJson<CategoryRecord>).data.id, rootCatId);

    const catConflict = await postJson(
      '/api/catalogue/categories',
      'Bearer alpha-full',
      { code: 'beverages', nameEn: 'Changed', nameUr: 'مشروبات' },
      'idem-cat-root',
    );
    assert.equal(catConflict.res.status, 409);
    assert.equal((catConflict.json as ApiErrJson).error.details?.taxonomyCode, TaxonomyErrorCode.IdempotencyConflict);

    const catChild = await postJson<CategoryRecord>(
      '/api/catalogue/categories',
      'Bearer alpha-full',
      { code: 'tea', nameEn: 'Tea', nameUr: 'چائے', parentId: rootCatId },
      'idem-cat-child',
    );
    assert.equal(catChild.res.status, 201);
    const childCatId = (catChild.json as ApiOkJson<CategoryRecord>).data.id;

    // Archiving parent while active child exists -> 409 CONFLICT (domain blocker, NOT 403)
    const archBlocked = await postJson(
      `/api/catalogue/categories/${rootCatId}/archive`,
      'Bearer alpha-full',
      { expectedVersion: 1, reason: 'Try early archive' },
      'idem-cat-arch-blk',
    );
    assert.equal(archBlocked.res.status, 409);

    // P3.1 Product create referencing active child category
    const prod = await postJson<ProductRecord>(
      '/api/catalogue/products',
      'Bearer alpha-full',
      {
        sku: 'TEA-001',
        nameEn: 'Green Tea',
        nameUr: 'سبز چائے',
        classification: ProductClassification.CoreGoods,
        categoryId: childCatId,
      },
      'idem-prod-1',
    );
    assert.equal(prod.res.status, 201);
    const productId = (prod.json as ApiOkJson<ProductRecord>).data.id;

    // Cross-tenant isolation check on category & product
    const betaCat = await getJson(`/api/catalogue/categories/${rootCatId}`, 'Bearer beta-full');
    assert.equal(betaCat.res.status, 404);
    const betaList = await getJson<{ items: CategoryRecord[]; total: number }>(
      '/api/catalogue/categories',
      'Bearer beta-full',
    );
    assert.equal(betaList.res.status, 200);
    assert.equal((betaList.json as ApiOkJson<{ total: number }>).data.total, 0);

    // 2. Units & Exact Conversions
    const pcs = await postJson<UnitRecord>(
      '/api/catalogue/units',
      'Bearer alpha-full',
      {
        code: 'PCS',
        symbol: 'pcs',
        nameEn: 'Piece',
        nameUr: 'عدد',
        dimension: UnitDimension.Count,
        isBaseUnit: true,
        precisionDecimals: 0,
      },
      'idem-u-pcs',
    );
    const ctn = await postJson<UnitRecord>(
      '/api/catalogue/units',
      'Bearer alpha-full',
      {
        code: 'CTN',
        symbol: 'ctn',
        nameEn: 'Carton',
        nameUr: 'کارٹن',
        dimension: UnitDimension.Count,
        isBaseUnit: false,
        precisionDecimals: 0,
      },
      'idem-u-ctn',
    );
    assert.equal(pcs.res.status, 201);
    assert.equal(ctn.res.status, 201);
    const pcsId = (pcs.json as ApiOkJson<UnitRecord>).data.id;
    const ctnId = (ctn.json as ApiOkJson<UnitRecord>).data.id;

    const conv = await postJson<UnitConversionRecord>(
      '/api/catalogue/unit-conversions',
      'Bearer alpha-full',
      {
        fromUnitId: ctnId,
        toUnitId: pcsId,
        dimension: UnitDimension.Count,
        factor: { numerator: '48', denominator: '2' }, // normalizes to 24/1
        effectiveFrom: '2026-12-20T00:00:00.000Z',
      },
      'idem-conv-1',
    );
    assert.equal(conv.res.status, 201);
    const convData = (conv.json as ApiOkJson<UnitConversionRecord>).data;
    assert.deepEqual(convData.factor, { numerator: '24', denominator: '1' });

    // Pure conversion read requires NO idempotency key
    const convCalc = await postJson<{ outputDecimal: string }>(
      '/api/catalogue/unit-conversions/convert',
      'Bearer alpha-read',
      { fromUnitId: ctnId, toUnitId: pcsId, quantityDecimal: '3' },
    );
    assert.equal(convCalc.res.status, 200);
    assert.equal((convCalc.json as ApiOkJson<{ outputDecimal: string }>).data.outputDecimal, '72.000');

    // Lock, archive conversion, then reconstruct historically
    const lockedConv = await postJson<UnitConversionRecord>(
      `/api/catalogue/unit-conversions/${convData.id}/lock`,
      'Bearer alpha-full',
      { expectedVersion: 1 },
      'idem-conv-lock',
    );
    assert.equal(lockedConv.res.status, 200);
    const archConv = await postJson<UnitConversionRecord>(
      `/api/catalogue/unit-conversions/${convData.id}/archive`,
      'Bearer alpha-full',
      { expectedVersion: 2, reason: 'Historical replacement' },
      'idem-conv-arch',
    );
    assert.equal(archConv.res.status, 200);
    const recon = await postJson<{ outputDecimal: string }>(
      '/api/catalogue/unit-conversions/reconstruct',
      'Bearer alpha-read',
      {
        fromUnitId: ctnId,
        toUnitId: pcsId,
        quantityDecimal: '2',
        conversionIds: [convData.id],
      },
    );
    assert.equal(recon.res.status, 200);
    assert.equal((recon.json as ApiOkJson<{ outputDecimal: string }>).data.outputDecimal, '48.000');

    // 3. Packaging + exact conversion + snapshot + cross-domain unit archive guard
    const pkg = await postJson<ProductPackagingRecord>(
      '/api/catalogue/packaging',
      'Bearer alpha-full',
      {
        productId,
        code: 'CTN-24',
        nameEn: 'Carton 24',
        nameUr: 'کارٹن 24',
        unitId: ctnId,
        baseUnitId: pcsId,
        baseQtyPerPackage: { numerator: '48', denominator: '2' },
      },
      'idem-pkg-1',
    );
    assert.equal(pkg.res.status, 201);
    const pkgId = (pkg.json as ApiOkJson<ProductPackagingRecord>).data.id;
    assert.deepEqual((pkg.json as ApiOkJson<ProductPackagingRecord>).data.baseQtyPerPackage, {
      numerator: '24',
      denominator: '1',
    });

    const toBase = await postJson<{ outputDecimal: string }>(
      '/api/catalogue/packaging/convert/to-base',
      'Bearer alpha-read',
      { packagingId: pkgId, quantityDecimal: '1.5' },
    );
    assert.equal(toBase.res.status, 200);
    assert.equal((toBase.json as ApiOkJson<{ outputDecimal: string }>).data.outputDecimal, '36.000');

    const fromBase = await postJson<{ outputDecimal: string }>(
      '/api/catalogue/packaging/convert/from-base',
      'Bearer alpha-read',
      { packagingId: pkgId, quantityDecimal: '36' },
    );
    assert.equal(fromBase.res.status, 200);
    assert.equal((fromBase.json as ApiOkJson<{ outputDecimal: string }>).data.outputDecimal, '1.500');

    const snap = await getJson<{ baseQtyPerPackage: { numerator: string; denominator: string } }>(
      `/api/catalogue/packaging/${pkgId}/snapshot`,
      'Bearer alpha-read',
    );
    assert.equal(snap.res.status, 200);
    assert.deepEqual(
      (snap.json as ApiOkJson<{ baseQtyPerPackage: { numerator: string; denominator: string } }>)
        .data.baseQtyPerPackage,
      { numerator: '24', denominator: '1' },
    );

    // Unit archive blocked by active packaging (409)
    const archUnitBlk = await postJson(
      `/api/catalogue/units/${ctnId}/archive`,
      'Bearer alpha-full',
      { expectedVersion: 1, reason: 'In use by packaging' },
      'idem-unit-arch-blk',
    );
    assert.equal(archUnitBlk.res.status, 409);

    // 4. Barcodes (leading zeros, strict validation, lookup, deactivate, reactivate, packaging guard)
    const badCheck = await postJson(
      '/api/catalogue/barcodes',
      'Bearer alpha-full',
      {
        productId,
        packagingId: pkgId,
        symbology: BarcodeSymbology.Ean13,
        value: '4006381333932',
      },
      'idem-bc-bad-chk',
    );
    assert.equal(badCheck.res.status, 400);
    assert.equal((badCheck.json as ApiErrJson).error.details?.taxonomyCode, TaxonomyErrorCode.InvalidCheckDigit);

    const paddedSpace = await postJson(
      '/api/catalogue/barcodes',
      'Bearer alpha-full',
      {
        productId,
        packagingId: pkgId,
        symbology: BarcodeSymbology.Ean13,
        value: ' 0036000291457',
      },
      'idem-bc-space',
    );
    assert.equal(paddedSpace.res.status, 400);
    assert.equal((paddedSpace.json as ApiErrJson).error.details?.taxonomyCode, TaxonomyErrorCode.InvalidBarcodeFormat);

    // UPC-A & zero-prefixed EAN-13 coexist distinctly
    const upc = await postJson<ProductBarcodeRecord>(
      '/api/catalogue/barcodes',
      'Bearer alpha-full',
      {
        productId,
        packagingId: pkgId,
        symbology: BarcodeSymbology.UpcA,
        value: '036000291452',
        isPrimary: true,
      },
      'idem-bc-upc',
    );
    const ean = await postJson<ProductBarcodeRecord>(
      '/api/catalogue/barcodes',
      'Bearer alpha-full',
      {
        productId,
        packagingId: pkgId,
        symbology: BarcodeSymbology.Ean13,
        value: '0036000291452',
        isPrimary: false,
      },
      'idem-bc-ean',
    );
    assert.equal(upc.res.status, 201);
    assert.equal(ean.res.status, 201);
    const upcId = (upc.json as ApiOkJson<ProductBarcodeRecord>).data.id;
    assert.equal((upc.json as ApiOkJson<ProductBarcodeRecord>).data.value, '036000291452');

    // Duplicate across tenant -> 409 DUPLICATE_BARCODE
    const dupBc = await postJson(
      '/api/catalogue/barcodes',
      'Bearer alpha-full',
      {
        productId,
        packagingId: pkgId,
        symbology: BarcodeSymbology.Code128,
        value: '036000291452',
      },
      'idem-bc-dup',
    );
    assert.equal(dupBc.res.status, 409);
    assert.equal((dupBc.json as ApiErrJson).error.details?.taxonomyCode, TaxonomyErrorCode.DuplicateBarcode);

    // Barcode substring search preserves leading zeros
    const bcList = await getJson<{ items: ProductBarcodeRecord[]; total: number }>(
      '/api/catalogue/barcodes?search=003600',
      'Bearer alpha-read',
    );
    assert.equal(bcList.res.status, 200);
    assert.equal((bcList.json as ApiOkJson<{ total: number }>).data.total, 1);

    // Operational lookup works for active barcode
    const lookupOk = await getJson<{ directBaseQtyPerPackage: { numerator: string; denominator: string } }>(
      '/api/catalogue/barcodes/lookup?symbology=UPCA&value=036000291452',
      'Bearer alpha-read',
    );
    assert.equal(lookupOk.res.status, 200);
    assert.deepEqual(
      (lookupOk.json as ApiOkJson<{ directBaseQtyPerPackage: { numerator: string; denominator: string } }>)
        .data.directBaseQtyPerPackage,
      { numerator: '24', denominator: '1' },
    );

    // Packaging archive blocked by active barcodes (409)
    const archPkgBlk = await postJson(
      `/api/catalogue/packaging/${pkgId}/archive`,
      'Bearer alpha-full',
      { expectedVersion: 1, reason: 'Blocked by barcode' },
      'idem-pkg-arch-blk',
    );
    assert.equal(archPkgBlk.res.status, 409);

    // Update, deactivate, lookup inactive vs includeInactive, reactivate
    const updBc = await patchJson<ProductBarcodeRecord>(
      `/api/catalogue/barcodes/${upcId}`,
      'Bearer alpha-full',
      { expectedVersion: 1, isPrimary: false },
      'idem-bc-upd',
    );
    assert.equal(updBc.res.status, 200);
    assert.equal((updBc.json as ApiOkJson<ProductBarcodeRecord>).data.version, 2);

    // Stale version conflict -> 409 VERSION_CONFLICT
    const staleBc = await patchJson(
      `/api/catalogue/barcodes/${upcId}`,
      'Bearer alpha-full',
      { expectedVersion: 1, isPrimary: true },
      'idem-bc-stale',
    );
    assert.equal(staleBc.res.status, 409);
    assert.equal((staleBc.json as ApiErrJson).error.details?.taxonomyCode, TaxonomyErrorCode.VersionConflict);

    const deactBc = await postJson<ProductBarcodeRecord>(
      `/api/catalogue/barcodes/${upcId}/deactivate`,
      'Bearer alpha-full',
      { expectedVersion: 2, reason: 'Label swap' },
      'idem-bc-deact',
    );
    assert.equal(deactBc.res.status, 200);
    assert.equal(
      (deactBc.json as ApiOkJson<ProductBarcodeRecord>).data.lifecycleStatus,
      TaxonomyLifecycleStatus.Archived,
    );

    const lookupInactive = await getJson(
      '/api/catalogue/barcodes/lookup?symbology=UPCA&value=036000291452',
      'Bearer alpha-read',
    );
    assert.equal(lookupInactive.res.status, 409);

    const lookupIncl = await getJson<ProductBarcodeRecord>(
      '/api/catalogue/barcodes/lookup?symbology=UPCA&value=036000291452&includeInactive=true',
      'Bearer alpha-read',
    );
    assert.equal(lookupIncl.res.status, 200);
    assert.equal((lookupIncl.json as ApiOkJson<ProductBarcodeRecord>).data.id, upcId);

    const reactBc = await postJson<ProductBarcodeRecord>(
      `/api/catalogue/barcodes/${upcId}/reactivate`,
      'Bearer alpha-full',
      { expectedVersion: 3, reason: 'Restored label', isPrimary: true },
      'idem-bc-react',
    );
    assert.equal(reactBc.res.status, 200);
    assert.equal(
      (reactBc.json as ApiOkJson<ProductBarcodeRecord>).data.lifecycleStatus,
      TaxonomyLifecycleStatus.Active,
    );

    const bcHist = await getJson<unknown[]>(
      `/api/catalogue/barcodes/${upcId}/history`,
      'Bearer alpha-read',
    );
    assert.equal(bcHist.res.status, 200);
    assert.equal((bcHist.json as ApiOkJson<unknown[]>).data.length, 4);

    // Cross-tenant lookup reveals nothing (404)
    const betaBc = await getJson(
      '/api/catalogue/barcodes/lookup?symbology=UPCA&value=036000291452',
      'Bearer beta-full',
    );
    assert.equal(betaBc.res.status, 404);
  } finally {
    await srv.close();
  }
});

test('taxonomy API: unexpected internal / partial failure returns sanitized 500 without leaking stack traces', async () => {
  const failingBus = new DomainEventBus();
  failingBus.register({
    consumerDomain: DomainId.ControlReliability,
    eventType: TAXONOMY_EVENT_TYPES.CATEGORY_CREATED,
    handle: () => {
      throw new Error('SECRET_INTERNAL_DATABASE_DETAILS');
    },
  });

  const srv = await startServer({ withAuth: true, eventBus: failingBus });
  try {
    const res = await fetch(`${srv.baseUrl}/api/catalogue/categories`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-full',
        'content-type': 'application/json',
        'idempotency-key': 'idem-part-fail-http',
      },
      body: JSON.stringify({ code: 'FAIL-CAT', nameEn: 'Fail', nameUr: 'ناکام' }),
    });
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.equal(text.includes('SECRET_INTERNAL_DATABASE_DETAILS'), false);
    assert.equal(text.includes('stack'), false);
    const json = JSON.parse(text) as ApiErrJson;
    assert.equal(json.ok, false);
    assert.equal(json.error.code, ApiErrorCode.InternalError);

    // Write remained persisted (non-atomic in-memory), and failed mutation was NOT cached
    const stored = await srv.categoryRepo.getByCode('tenant-alpha', 'FAIL-CAT');
    assert.ok(stored);

    const retry = await fetch(`${srv.baseUrl}/api/catalogue/categories`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer alpha-full',
        'content-type': 'application/json',
        'idempotency-key': 'idem-part-fail-http',
      },
      body: JSON.stringify({ code: 'FAIL-CAT', nameEn: 'Fail', nameUr: 'ناکام' }),
    });
    assert.equal(retry.status, 409); // DUPLICATE_CODE because failed mutation was not cached
  } finally {
    await srv.close();
  }
});
