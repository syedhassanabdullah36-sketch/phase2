import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryProductBarcodeRepository } from '../server/modules/core-distribution/catalogue/barcodes/inMemoryRepository.ts';
import {
  BarcodeService,
  createBarcodePackagingReferenceChecker,
} from '../server/modules/core-distribution/catalogue/barcodes/service.ts';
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
import {
  ActorKind,
  ApiErrorCode,
  BarcodeSymbology,
  CATALOGUE_PERMISSIONS,
  computeGtinCheckDigit,
  ProductClassification,
  RoundingMode,
  TaxonomyLifecycleStatus,
  UnitDimension,
  type AuthPrincipal,
  type CategoryId,
  type CategoryRecord,
} from '../src/shared/index.ts';
import { createCatalogueProduct } from '../src/services/catalogueClient.ts';
import {
  archiveCategory,
  archivePackaging,
  archiveUnitConversion,
  convertPackagingFromBase,
  convertPackagingToBase,
  convertUnitQuantity,
  createBarcode,
  createCategory,
  createPackaging,
  createUnit,
  createUnitConversion,
  deactivateBarcode,
  formatTaxonomyErrorMessage,
  generateIdempotencyKey,
  getBarcode,
  getBarcodeHistory,
  getCategory,
  getCategoryHistory,
  getPackagingHistory,
  getPackagingSnapshot,
  getUnitConversionHistory,
  getUnitHistory,
  isAbortedError,
  listBarcodes,
  listCategories,
  listPackaging,
  listUnitConversions,
  listUnits,
  lockPackaging,
  lockUnitConversion,
  lookupBarcode,
  reactivateBarcode,
  reconstructHistoricalUnitConversion,
  RequestGuard,
  TaxonomyApiError,
  TenantScopedCache,
  updateBarcode,
  updateCategory,
  updatePackaging,
  updateUnit,
} from '../src/services/taxonomyClient.ts';
import { CatalogueView } from '../src/components/catalogue/CatalogueView.tsx';
import {
  buildCategoryHierarchyRows,
  formatRationalDisplay,
  InlineConfirmPanel,
  TaxonomyAuthBlockedBanner,
  TaxonomyFeedbackBanner,
  TaxonomyHistorySection,
  UnsavedChangesBanner,
  validatePositiveIntegerString,
  validateStrictBarcodeInput,
} from '../src/components/catalogue/taxonomyUiHelpers.tsx';

function makePrincipal(
  actorId: string,
  tenantId: string,
  permissions: readonly string[],
  actorKind: ActorKind = ActorKind.HumanUser,
): AuthPrincipal {
  return {
    actorId,
    tenantId,
    actorKind,
    roleIds: [],
    permissions: permissions as AuthPrincipal['permissions'],
  };
}

const ALL_CAT_PERMS = Object.values(CATALOGUE_PERMISSIONS);

async function startHarness(options: { withAuth?: boolean } = { withAuth: true }) {
  const principals: Record<string, AuthPrincipal> = {
    'admin-a': makePrincipal('actor-a', 'tenant-a', ALL_CAT_PERMS),
    'reader-a': makePrincipal('reader-a', 'tenant-a', [CATALOGUE_PERMISSIONS.READ]),
    'ai-a': makePrincipal('ai-a', 'tenant-a', ALL_CAT_PERMS, ActorKind.AiAgent),
    'admin-b': makePrincipal('actor-b', 'tenant-b', ALL_CAT_PERMS),
  };

  const productRepo = new InMemoryProductRepository();
  const categoryRepo = new InMemoryCategoryRepository();
  const unitRepo = new InMemoryUnitRepository();
  const packagingRepo = new InMemoryProductPackagingRepository();
  const barcodeRepo = new InMemoryProductBarcodeRepository();
  const eventBus = new DomainEventBus();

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
            const token = req.header('x-test-principal');
            return token ? (principals[token] ?? null) : null;
          },
        }
      : {}),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    opts: (token: string, extraHeaders: Record<string, string> = {}) => ({
      baseUrl,
      headers: { 'x-test-principal': token, ...extraHeaders },
    }),
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

test('P3.2.8 taxonomyClient end-to-end CRUD, exact BigInt rationals, snapshots & strict barcode flows', async () => {
  const h = await startHarness();
  try {
    const aOpts = h.opts('admin-a');
    const bOpts = h.opts('admin-b');

    // 1. Categories CRUD + hierarchy + history + version conflict + idempotency conflict
    const rootCat = await createCategory(
      { code: 'beverages', nameEn: 'Beverages', nameUr: 'مشروبات' },
      generateIdempotencyKey(),
      aOpts,
    );
    const childKey = generateIdempotencyKey();
    const childCat = await createCategory(
      { code: 'tea', nameEn: 'Tea', nameUr: 'چائے', parentId: rootCat.data.id },
      childKey,
      aOpts,
    );
    assert.equal(childCat.data.parentId, rootCat.data.id);

    // Same key with mismatched payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    await assert.rejects(
      () =>
        createCategory(
          { code: 'other', nameEn: 'Other', nameUr: 'دیگر' },
          childKey,
          aOpts,
        ),
      (err: unknown) =>
        err instanceof TaxonomyApiError &&
        err.statusCode === 409 &&
        err.taxonomyCode === 'IDEMPOTENCY_KEY_CONFLICT',
    );

    const catList = await listCategories({ limit: 50 }, aOpts);
    assert.equal(catList.data.total, 2);

    const updatedChild = await updateCategory(
      childCat.data.id,
      { expectedVersion: 1, nameEn: 'Loose Tea' },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(updatedChild.data.version, 2);

    await assert.rejects(
      () =>
        updateCategory(
          childCat.data.id,
          { expectedVersion: 1, nameEn: 'Stale Write' },
          generateIdempotencyKey(),
          aOpts,
        ),
      (err: unknown) =>
        err instanceof TaxonomyApiError &&
        err.statusCode === 409 &&
        err.taxonomyCode === 'VERSION_CONFLICT',
    );

    const catHistory = await getCategoryHistory(childCat.data.id, aOpts);
    assert.equal(catHistory.data.length, 2);

    // Cross-tenant isolation -> 404
    await assert.rejects(
      () => getCategory(childCat.data.id, bOpts),
      (err: unknown) => err instanceof TaxonomyApiError && err.statusCode === 404,
    );

    const archivedChild = await archiveCategory(
      childCat.data.id,
      { expectedVersion: 2, reason: 'Retired' },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(archivedChild.data.lifecycleStatus, TaxonomyLifecycleStatus.Archived);

    // 2. Units & Exact BigInt Rational Conversions (> Number.MAX_SAFE_INTEGER preserved as strings)
    const gramUnit = await createUnit(
      {
        code: 'g',
        symbol: 'g',
        nameEn: 'Gram',
        nameUr: 'گرام',
        dimension: UnitDimension.Mass,
        isBaseUnit: true,
        precisionDecimals: 3,
      },
      generateIdempotencyKey(),
      aOpts,
    );
    const kgUnit = await createUnit(
      {
        code: 'kg',
        symbol: 'kg',
        nameEn: 'Kilogram',
        nameUr: 'کلوگرام',
        dimension: UnitDimension.Mass,
        isBaseUnit: false,
        precisionDecimals: 3,
      },
      generateIdempotencyKey(),
      aOpts,
    );
    const pcsUnit = await createUnit(
      {
        code: 'pcs',
        symbol: 'pcs',
        nameEn: 'Pieces',
        nameUr: 'عدد',
        dimension: UnitDimension.Count,
        isBaseUnit: true,
        precisionDecimals: 0,
      },
      generateIdempotencyKey(),
      aOpts,
    );
    const updatedKg = await updateUnit(
      kgUnit.data.id,
      { expectedVersion: 1, nameEn: 'Kilogram (Metric)' },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(updatedKg.data.version, 2);
    assert.equal((await listUnits({}, aOpts)).data.total, 3);
    assert.equal((await getUnitHistory(kgUnit.data.id, aOpts)).data.length, 2);

    const conv = await createUnitConversion(
      {
        fromUnitId: kgUnit.data.id,
        toUnitId: gramUnit.data.id,
        dimension: UnitDimension.Mass,
        factor: { numerator: '1000', denominator: '1' },
        effectiveFrom: '2026-01-01T00:00:00Z',
      },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal((await listUnitConversions({}, aOpts)).data.total, 1);

    const converted = await convertUnitQuantity(
      {
        fromUnitId: kgUnit.data.id,
        toUnitId: gramUnit.data.id,
        quantityDecimal: '2.500',
        roundingMode: RoundingMode.HalfUp,
      },
      aOpts,
    );
    assert.equal(converted.data.outputDecimal, '2500.000');
    assert.equal(converted.data.combinedFactor.numerator, '1000');
    assert.equal(converted.data.combinedFactor.denominator, '1');

    // Cross-dimension rejection -> 400 DIMENSION_MISMATCH
    await assert.rejects(
      () =>
        convertUnitQuantity(
          {
            fromUnitId: kgUnit.data.id,
            toUnitId: pcsUnit.data.id,
            quantityDecimal: '1',
            roundingMode: RoundingMode.HalfUp,
          },
          aOpts,
        ),
      (err: unknown) =>
        err instanceof TaxonomyApiError &&
        err.statusCode === 400 &&
        err.taxonomyCode === 'DIMENSION_MISMATCH',
    );

    const lockedConv = await lockUnitConversion(
      conv.data.id,
      { expectedVersion: 1 },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(lockedConv.data.isLocked, true);
    const archivedConv = await archiveUnitConversion(
      conv.data.id,
      { expectedVersion: 2, reason: 'Superseded' },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(archivedConv.data.lifecycleStatus, TaxonomyLifecycleStatus.Archived);

    // Historical reconstruction still succeeds using archived conversion ID
    const reconstructed = await reconstructHistoricalUnitConversion(
      {
        fromUnitId: kgUnit.data.id,
        toUnitId: gramUnit.data.id,
        quantityDecimal: '1.250',
        roundingMode: RoundingMode.Floor,
        conversionIds: [conv.data.id],
      },
      aOpts,
    );
    assert.equal(reconstructed.data.outputDecimal, '1250.000');
    assert.equal((await getUnitConversionHistory(conv.data.id, aOpts)).data.length, 3);

    // 3. Product + Packaging + huge exact BigInt ratio + snapshot + direct conversion
    const product = await createCatalogueProduct(
      {
        sku: 'TEA-250G',
        nameEn: 'Black Tea 250g',
        nameUr: 'کالی چائے',
        classification: ProductClassification.CoreGoods,
        categoryId: rootCat.data.id,
      },
      generateIdempotencyKey(),
      aOpts,
    );
    const hugeNumerator = '900719925474099312345'; // well beyond Number.MAX_SAFE_INTEGER
    const pkg = await createPackaging(
      {
        productId: product.data.id,
        code: 'mega-case',
        nameEn: 'Mega Case',
        nameUr: 'بڑا کارٹن',
        unitId: pcsUnit.data.id,
        baseUnitId: pcsUnit.data.id,
        baseQtyPerPackage: { numerator: hugeNumerator, denominator: '1' },
        isDefaultStock: true,
      },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(pkg.data.baseQtyPerPackage.numerator, hugeNumerator);
    assert.equal((await listPackaging({ productId: product.data.id }, aOpts)).data.total, 1);

    const updatedPkg = await updatePackaging(
      pkg.data.id,
      { expectedVersion: 1, nameEn: 'Mega Case v2' },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(updatedPkg.data.version, 2);

    const snap = await getPackagingSnapshot(pkg.data.id, aOpts);
    assert.equal(snap.data.baseQtyPerPackage.numerator, hugeNumerator);

    const toBase = await convertPackagingToBase(
      { packagingId: pkg.data.id, quantityDecimal: '1', roundingMode: RoundingMode.HalfUp },
      aOpts,
    );
    assert.equal(toBase.data.outputDecimal, `${hugeNumerator}.000`);

    const fromBase = await convertPackagingFromBase(
      {
        packagingId: pkg.data.id,
        quantityDecimal: hugeNumerator,
        roundingMode: RoundingMode.HalfUp,
      },
      aOpts,
    );
    assert.equal(fromBase.data.outputDecimal, '1.000');

    // 4. Barcodes: leading-zero preservation, strict lookup, primary update, deactivate, reactivate
    const ean13Body = '001234567890';
    const ean13 = `${ean13Body}${computeGtinCheckDigit(ean13Body)}`;
    const barcode = await createBarcode(
      {
        productId: product.data.id,
        packagingId: pkg.data.id,
        symbology: BarcodeSymbology.Ean13,
        value: ean13,
        isPrimary: true,
      },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(barcode.data.value, ean13);
    assert.equal(barcode.data.value.startsWith('00'), true);

    // Leading-zero exact search
    const listedBc = await listBarcodes({ search: '001234' }, aOpts);
    assert.equal(listedBc.data.total, 1);
    assert.equal(listedBc.data.items[0].value, ean13);

    // Active lookup preserves leading zeros & returns direct BigInt ratio
    const foundActive = await lookupBarcode(BarcodeSymbology.Ean13, ean13, false, aOpts);
    assert('barcode' in foundActive.data);
    assert.equal(foundActive.data.directBaseQtyPerPackage.numerator, hugeNumerator);

    // Packaging archive blocked while active barcode exists -> 409
    await assert.rejects(
      () =>
        archivePackaging(
          pkg.data.id,
          { expectedVersion: 2, reason: 'Try archive' },
          generateIdempotencyKey(),
          aOpts,
        ),
      (err: unknown) => err instanceof TaxonomyApiError && err.statusCode === 409,
    );

    // Whitespace barcode rejected strictly -> 400
    await assert.rejects(
      () =>
        createBarcode(
          {
            productId: product.data.id,
            packagingId: pkg.data.id,
            symbology: BarcodeSymbology.Ean13,
            value: ` ${ean13}`,
          },
          generateIdempotencyKey(),
          aOpts,
        ),
      (err: unknown) =>
        err instanceof TaxonomyApiError &&
        err.statusCode === 400 &&
        err.taxonomyCode === 'INVALID_BARCODE_FORMAT',
    );

    const toggledBc = await updateBarcode(
      barcode.data.id,
      { expectedVersion: 1, isPrimary: false },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(toggledBc.data.isPrimary, false);

    const deactBc = await deactivateBarcode(
      barcode.data.id,
      { expectedVersion: 2, reason: 'Label change' },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(deactBc.data.lifecycleStatus, TaxonomyLifecycleStatus.Archived);

    // Lookup with includeInactive finds deactivated barcode
    const foundInactive = await lookupBarcode(BarcodeSymbology.Ean13, ean13, true, aOpts);
    assert(!('barcode' in foundInactive.data));
    assert.equal(foundInactive.data.value, ean13);

    const reactBc = await reactivateBarcode(
      barcode.data.id,
      { expectedVersion: 3, reason: 'Restored', isPrimary: true },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(reactBc.data.lifecycleStatus, TaxonomyLifecycleStatus.Active);
    assert.equal(reactBc.data.isPrimary, true);
    assert.equal((await getBarcodeHistory(barcode.data.id, aOpts)).data.length, 4);
    assert.equal((await getBarcode(barcode.data.id, aOpts)).data.value, ean13);

    // Lock packaging works cleanly
    const lockedPkg = await lockPackaging(
      pkg.data.id,
      { expectedVersion: 2 },
      generateIdempotencyKey(),
      aOpts,
    );
    assert.equal(lockedPkg.data.isLocked, true);
    assert.equal((await getPackagingHistory(pkg.data.id, aOpts)).data.length, 3);
  } finally {
    await h.close();
  }
});

test('P3.2.8 security, 401/403/500/network error formatting & fail-closed checks', async () => {
  // Default app without auth middleware -> 401
  const unauth = await startHarness({ withAuth: false });
  try {
    await assert.rejects(
      () => listCategories({}, { baseUrl: unauth.baseUrl }),
      (err: unknown) =>
        err instanceof TaxonomyApiError &&
        err.statusCode === 401 &&
        err.apiCode === ApiErrorCode.Unauthorized &&
        formatTaxonomyErrorMessage(err).includes('HTTP 401'),
    );
  } finally {
    await unauth.close();
  }

  const h = await startHarness();
  try {
    // AI actor blocked from mutations -> 403
    await assert.rejects(
      () =>
        createCategory(
          { code: 'ai-cat', nameEn: 'AI', nameUr: 'اے آئی' },
          generateIdempotencyKey(),
          h.opts('ai-a'),
        ),
      (err: unknown) => err instanceof TaxonomyApiError && err.statusCode === 403,
    );

    // Read-only actor blocked from mutations -> 403
    await assert.rejects(
      () =>
        createCategory(
          { code: 'ro-cat', nameEn: 'RO', nameUr: 'صرف' },
          generateIdempotencyKey(),
          h.opts('reader-a'),
        ),
      (err: unknown) => err instanceof TaxonomyApiError && err.statusCode === 403,
    );

    // Spoofed raw x-tenant-id header -> 403 TENANT_MISMATCH
    await assert.rejects(
      () => listCategories({}, h.opts('admin-a', { 'x-tenant-id': 'tenant-b:spoofed' })),
      (err: unknown) =>
        err instanceof TaxonomyApiError &&
        err.statusCode === 403 &&
        err.taxonomyCode === 'TENANT_MISMATCH',
    );
  } finally {
    await h.close();
  }

  // Sanitized 500 error message hides server internals
  const fake500Fetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        ok: false,
        error: { code: ApiErrorCode.InternalError, message: 'Internal failure' },
        meta: { requestId: 'req-500', timestamp: '2026-01-01T00:00:00Z' },
      }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    );
  await assert.rejects(
    () => listCategories({}, { fetchImpl: fake500Fetch }),
    (err: unknown) =>
      err instanceof TaxonomyApiError &&
      err.statusCode === 500 &&
      formatTaxonomyErrorMessage(err) ===
        'The server encountered an internal error. Please try again or contact support.',
  );

  // Network error mapping
  const failingFetch: typeof fetch = async () => {
    throw new TypeError('connection refused');
  };
  await assert.rejects(
    () => listUnits({}, { fetchImpl: failingFetch }),
    (err: unknown) =>
      err instanceof TaxonomyApiError &&
      err.apiCode === 'NETWORK_ERROR' &&
      formatTaxonomyErrorMessage(err).includes('Network error'),
  );
});

test('P3.2.8 RequestGuard cancels stale requests and TenantScopedCache isolates tenants', async () => {
  const guard = new RequestGuard();
  const token1 = guard.begin();
  assert.equal(token1.isCurrent(), true);
  assert.equal(token1.signal.aborted, false);

  // Starting a newer request aborts token1 and marks it stale
  const token2 = guard.begin();
  assert.equal(token1.isCurrent(), false);
  assert.equal(token1.signal.aborted, true);
  assert.equal(token2.isCurrent(), true);

  // Calling reset() on tenant switch aborts token2
  guard.reset();
  assert.equal(token2.isCurrent(), false);
  assert.equal(token2.signal.aborted, true);

  // Aborted fetch resolves to TaxonomyApiError with apiCode === 'ABORTED'
  const abortingFetch: typeof fetch = async () => {
    const err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    throw err;
  };
  await assert.rejects(
    () => listCategories({}, { fetchImpl: abortingFetch, signal: token2.signal }),
    (err: unknown) => isAbortedError(err),
  );

  // TenantScopedCache isolation
  const cache = new TenantScopedCache<string>();
  cache.set('tenant-a:user-1', 'categories:list', 'tenant-a-data');
  assert.equal(cache.get('tenant-a:user-1', 'categories:list'), 'tenant-a-data');
  assert.equal(cache.get('tenant-b:user-2', 'categories:list'), undefined);
  cache.setContext('tenant-b:user-2');
  assert.equal(cache.get('tenant-a:user-1', 'categories:list'), undefined);
});

test('P3.2.8 pure UI helpers & SSR component rendering with ARIA & exact formatting', () => {
  // Hierarchy builder (including cycle resilience)
  const mkCat = (id: string, code: string, parentId: string | null): CategoryRecord => ({
    id: id as CategoryId,
    tenantId: 'tenant-a',
    code,
    nameEn: code,
    nameUr: code,
    description: null,
    parentId: parentId ? (parentId as CategoryId) : null,
    lifecycleStatus: TaxonomyLifecycleStatus.Active,
    version: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdBy: 'actor-a',
    updatedBy: 'actor-a',
    deactivatedAt: null,
    deactivationReason: null,
  });
  const rows = buildCategoryHierarchyRows([
    mkCat('c2', 'TEA', 'c1'),
    mkCat('c1', 'BEV', null),
    mkCat('cycA', 'CYC-A', 'cycB'),
    mkCat('cycB', 'CYC-B', 'cycA'),
  ]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].category.code, 'BEV');
  assert.equal(rows[0].depth, 0);
  assert.equal(rows[1].category.code, 'TEA');
  assert.equal(rows[1].depth, 1);

  // Exact rational formatting without number coercion
  assert.equal(formatRationalDisplay({ numerator: '900719925474099312345', denominator: '1' }), '900719925474099312345');
  assert.equal(formatRationalDisplay({ numerator: '1', denominator: '3' }), '1 / 3');

  // Strict barcode validation
  const validEan13 = `001234567890${computeGtinCheckDigit('001234567890')}`;
  assert.equal(validateStrictBarcodeInput(validEan13, BarcodeSymbology.Ean13).valid, true);
  assert.equal(validateStrictBarcodeInput(` ${validEan13}`, BarcodeSymbology.Ean13).valid, false);
  assert.equal(validateStrictBarcodeInput('0012345678900', BarcodeSymbology.Ean13).valid, false);
  assert.equal(validateStrictBarcodeInput('(01)01234567890128', BarcodeSymbology.Gs1_128).valid, true);
  assert.equal(validateStrictBarcodeInput('01 01234', BarcodeSymbology.Gs1_128).valid, false);
  assert.equal(validatePositiveIntegerString('900719925474099312345', 'Num').valid, true);
  assert.equal(validatePositiveIntegerString('0', 'Num').valid, false);
  assert.equal(validatePositiveIntegerString('1.5', 'Num').valid, false);

  // SSR render checks for all 5 CatalogueView tabs
  for (const tab of ['products', 'categories', 'units', 'packaging', 'barcodes'] as const) {
    const html = renderToStaticMarkup(createElement(() => CatalogueView({ initialTab: tab })));
    assert.match(html, /role="tablist"/);
    assert.match(html, /role="tab"/);
    assert.match(html, /role="tabpanel"/);
    assert.match(html, new RegExp(`id="catalogue-panel-${tab}"`));
  }

  // SSR render checks for shared feedback/confirm/history/unsaved components
  assert.match(
    renderToStaticMarkup(createElement(TaxonomyAuthBlockedBanner, { message: '401', onRetry: () => {} })),
    /role="alert"/,
  );
  assert.match(
    renderToStaticMarkup(
      createElement(TaxonomyFeedbackBanner, {
        successMessage: 'Saved',
        errorMessage: 'Conflict',
        versionConflict: true,
        onReloadLatest: () => {},
      }),
    ),
    /Reload Latest Version/,
  );
  assert.match(
    renderToStaticMarkup(
      createElement(InlineConfirmPanel, {
        title: 'Archive item',
        description: 'Read-only',
        confirmLabel: 'Confirm',
        requireReason: true,
        submitting: false,
        onConfirm: () => {},
        onCancel: () => {},
      }),
    ),
    /for="inline-confirm-reason"/,
  );
  assert.match(
    renderToStaticMarkup(
      createElement(TaxonomyHistorySection, {
        entries: [],
        loading: false,
        error: null,
      }),
    ),
    /No history entries recorded/,
  );
  assert.match(
    renderToStaticMarkup(
      createElement(UnsavedChangesBanner, { onDiscard: () => {}, onKeepEditing: () => {} }),
    ),
    /Discard Changes/,
  );
});
