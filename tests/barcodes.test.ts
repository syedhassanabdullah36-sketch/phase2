import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  BarcodeSymbology,
  CATALOGUE_PERMISSIONS,
  computeGtinCheckDigit,
  DomainId,
  ProductClassification,
  ProductLifecycleStatus,
  TAXONOMY_EVENT_TYPES,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  UnitDimension,
  type AuthPrincipal,
  type DomainEventEnvelope,
} from '../src/shared/index.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryProductBarcodeRepository } from '../server/modules/core-distribution/catalogue/barcodes/inMemoryRepository.ts';
import {
  BarcodeService,
  createBarcodePackagingReferenceChecker,
  normalizeAndValidateBarcodeStrict,
  type BarcodeAuditEventPayload,
  type BarcodeExecutionContext,
} from '../server/modules/core-distribution/catalogue/barcodes/service.ts';
import { InMemoryProductRepository } from '../server/modules/core-distribution/catalogue/inMemoryRepository.ts';
import { InMemoryProductPackagingRepository } from '../server/modules/core-distribution/catalogue/packaging/inMemoryRepository.ts';
import { PackagingService } from '../server/modules/core-distribution/catalogue/packaging/service.ts';
import { ProductCatalogueService } from '../server/modules/core-distribution/catalogue/service.ts';
import { InMemoryUnitRepository } from '../server/modules/core-distribution/catalogue/units/inMemoryRepository.ts';
import { UnitService } from '../server/modules/core-distribution/catalogue/units/service.ts';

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

function makeCtx(
  principal: AuthPrincipal,
  targetTenantId: string,
  idempotencyKey?: string,
  correlationId = 'corr-bc-1',
): BarcodeExecutionContext {
  return {
    principal,
    targetTenantId,
    correlationId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  };
}

function assertTaxonomyError(err: unknown, expectedCode: TaxonomyErrorCode): boolean {
  assert.ok(err instanceof TaxonomyError, `Expected TaxonomyError, got: ${String(err)}`);
  assert.equal(err.code, expectedCode);
  return true;
}

function createHarness() {
  const productRepo = new InMemoryProductRepository();
  const unitRepo = new InMemoryUnitRepository();
  const packagingRepo = new InMemoryProductPackagingRepository();
  const barcodeRepo = new InMemoryProductBarcodeRepository();
  const eventBus = new DomainEventBus();

  let seq = 0;
  let tick = Date.parse('2026-12-20T05:00:00.000Z');
  const nextClock = () => {
    tick += 1000;
    return new Date(tick);
  };

  const productService = new ProductCatalogueService({
    repository: productRepo,
    eventBus,
    clock: nextClock,
    idGenerator: () => `prod-${++seq}`,
  });

  const unitService = new UnitService({
    repository: unitRepo,
    eventBus,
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

  const published: DomainEventEnvelope<string, BarcodeAuditEventPayload>[] = [];
  for (const eventType of [
    TAXONOMY_EVENT_TYPES.BARCODE_REGISTERED,
    TAXONOMY_EVENT_TYPES.BARCODE_UPDATED,
    TAXONOMY_EVENT_TYPES.BARCODE_DEACTIVATED,
  ]) {
    eventBus.register<BarcodeAuditEventPayload>({
      consumerDomain: DomainId.ControlReliability,
      eventType,
      handle: (evt) => {
        published.push(evt);
      },
    });
  }

  return {
    productRepo,
    unitRepo,
    packagingRepo,
    barcodeRepo,
    eventBus,
    productService,
    unitService,
    packagingService,
    barcodeService,
    published,
  };
}

async function seedTenantFixtures(
  h: ReturnType<typeof createHarness>,
  tenantId: string,
  principal: AuthPrincipal,
  suffix = 'a',
) {
  const product1 = await h.productService.createProduct(
    {
      principal,
      targetTenantId: tenantId,
      correlationId: `corr-p1-${suffix}`,
      idempotencyKey: `idem-p1-${suffix}`,
    },
    {
      sku: `SKU-ONE-${suffix.toUpperCase()}`,
      nameEn: `Product One ${suffix}`,
      nameUr: `مصنوعات ایک ${suffix}`,
      classification: ProductClassification.CoreGoods,
    },
  );
  const product2 = await h.productService.createProduct(
    {
      principal,
      targetTenantId: tenantId,
      correlationId: `corr-p2-${suffix}`,
      idempotencyKey: `idem-p2-${suffix}`,
    },
    {
      sku: `SKU-TWO-${suffix.toUpperCase()}`,
      nameEn: `Product Two ${suffix}`,
      nameUr: `مصنوعات دو ${suffix}`,
      classification: ProductClassification.CoreGoods,
    },
  );

  const pcs = await h.unitService.createUnit(makeCtx(principal, tenantId, `idem-pcs-${suffix}`), {
    code: 'PCS',
    symbol: 'pcs',
    nameEn: 'Piece',
    nameUr: 'عدد',
    dimension: UnitDimension.Count,
    isBaseUnit: true,
    precisionDecimals: 0,
  });
  const ctn = await h.unitService.createUnit(makeCtx(principal, tenantId, `idem-ctn-${suffix}`), {
    code: 'CTN',
    symbol: 'ctn',
    nameEn: 'Carton',
    nameUr: 'کارٹن',
    dimension: UnitDimension.Count,
    isBaseUnit: false,
    precisionDecimals: 0,
  });

  const pkg1Pcs = await h.packagingService.createPackaging(
    makeCtx(principal, tenantId, `idem-pkg1-pcs-${suffix}`),
    {
      productId: product1.id,
      code: 'PCS-1',
      nameEn: 'Single Piece',
      nameUr: 'ایک عدد',
      unitId: pcs.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '1', denominator: '1' },
    },
  );
  const pkg1Ctn = await h.packagingService.createPackaging(
    makeCtx(principal, tenantId, `idem-pkg1-ctn-${suffix}`),
    {
      productId: product1.id,
      code: 'CTN-24',
      nameEn: 'Carton 24',
      nameUr: 'کارٹن 24',
      unitId: ctn.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '24', denominator: '1' },
    },
  );
  const pkg2Pcs = await h.packagingService.createPackaging(
    makeCtx(principal, tenantId, `idem-pkg2-pcs-${suffix}`),
    {
      productId: product2.id,
      code: 'PCS-1',
      nameEn: 'Single Piece P2',
      nameUr: 'ایک عدد 2',
      unitId: pcs.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '1', denominator: '1' },
    },
  );

  return { product1, product2, pcs, ctn, pkg1Pcs, pkg1Ctn, pkg2Pcs };
}

test('barcodes: strict symbology-specific validation, GS1 Mod-10 check digits, leading zeros, and no silent trimming', () => {
  // Valid GTINs (including leading zeros)
  const ean8 = `0012345${computeGtinCheckDigit('0012345')}`;
  const ean13 = `003600029145${computeGtinCheckDigit('003600029145')}`;
  const upcA = `03600029145${computeGtinCheckDigit('03600029145')}`;
  const itf14 = `0001234567890${computeGtinCheckDigit('0001234567890')}`;

  for (const [val, sym] of [
    [ean8, BarcodeSymbology.Ean8],
    [ean13, BarcodeSymbology.Ean13],
    [upcA, BarcodeSymbology.UpcA],
    [itf14, BarcodeSymbology.Itf14],
  ] as const) {
    const res = normalizeAndValidateBarcodeStrict(val, sym);
    assert.equal(res.value, val);
    assert.equal(res.checkDigitVerified, true);
    assert.equal(res.normalizationApplied, 'none');
    assert.equal(res.value.startsWith('0'), true);
  }

  // Bad check digit rejected for every GTIN symbology
  for (const [bad, sym] of [
    [`0012345${(Number(ean8.slice(-1)) + 1) % 10}`, BarcodeSymbology.Ean8],
    ['4006381333932', BarcodeSymbology.Ean13],
    ['036000291459', BarcodeSymbology.UpcA],
    ['10012345678903', BarcodeSymbology.Itf14],
  ] as const) {
    assert.throws(
      () => normalizeAndValidateBarcodeStrict(bad, sym),
      (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidCheckDigit),
    );
  }

  // Reject silent trimming, non-digits, wrong lengths, and numeric coercion
  for (const [bad, sym] of [
    [` ${ean13}`, BarcodeSymbology.Ean13],
    [`${ean13} `, BarcodeSymbology.Ean13],
    ['4006381-333931', BarcodeSymbology.Ean13],
    ['400638133393', BarcodeSymbology.Ean13], // 12 digits is not EAN-13
    ['0360002914521', BarcodeSymbology.UpcA], // 13 digits is not UPC-A
    ['963850741', BarcodeSymbology.Ean8],
    ['1001234567890', BarcodeSymbology.Itf14],
    [4006381333931, BarcodeSymbology.Ean13], // numeric coercion prohibited
    ['', BarcodeSymbology.Code128],
    [' SKU-01', BarcodeSymbology.Code128], // leading space rejected
    ['SKU-01 ', BarcodeSymbology.Code128], // trailing space rejected
    ['A'.repeat(81), BarcodeSymbology.Code128],
    ['SKU\n01', BarcodeSymbology.Code128],
    ['(01)04006381333931 10ABC', BarcodeSymbology.Gs1_128], // whitespace rejected in GS1-128
    ['0104006381333931\x1d10ABC', BarcodeSymbology.Gs1_128], // control/FNC1 char rejected
    ['A'.repeat(81), BarcodeSymbology.Gs1_128],
    ['ab', BarcodeSymbology.Internal], // min length 3
    ['A'.repeat(65), BarcodeSymbology.Internal], // max length 64
    ['-ABC', BarcodeSymbology.Internal], // must start with alphanumeric
    [' int-01', BarcodeSymbology.Internal], // no silent trimming
    ['int-01 ', BarcodeSymbology.Internal],
    ['int/01', BarcodeSymbology.Internal],
    ['123', 'QR_CODE'], // unsupported symbology
  ] as const) {
    assert.throws(
      () => normalizeAndValidateBarcodeStrict(bad, sym),
      (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidBarcodeFormat),
      `Expected INVALID_BARCODE_FORMAT for ${String(sym)} value=${JSON.stringify(bad)}`,
    );
  }

  // CODE128 & GS1-128 preserve case and internal space (CODE128 only), NO GTIN check-digit
  const c128 = normalizeAndValidateBarcodeStrict('00Abc 123-xy', BarcodeSymbology.Code128);
  assert.equal(c128.value, '00Abc 123-xy');
  assert.equal(c128.checkDigitVerified, false);
  assert.equal(c128.normalizationApplied, 'none');

  const gs1 = normalizeAndValidateBarcodeStrict('(01)04006381333931(10)LotAbc', BarcodeSymbology.Gs1_128);
  assert.equal(gs1.value, '(01)04006381333931(10)LotAbc');
  assert.equal(gs1.checkDigitVerified, false);
  assert.equal(gs1.normalizationApplied, 'none');

  // INTERNAL explicitly uppercases ASCII letters and preserves leading zeros
  const internal = normalizeAndValidateBarcodeStrict('00int_abc-01.x', BarcodeSymbology.Internal);
  assert.equal(internal.value, '00INT_ABC-01.X');
  assert.equal(internal.checkDigitVerified, false);
  assert.equal(internal.normalizationApplied, 'internal_ascii_uppercase');
});

test('barcodes: UPC-A and EAN-13 remain distinct, tenant-wide uniqueness across products/packaging/symbologies/lifecycle', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const pB = makePrincipal('tenant-beta', 'user-b');
  const a = await seedTenantFixtures(h, 'tenant-alpha', pA, 'a');
  const b = await seedTenantFixtures(h, 'tenant-beta', pB, 'b');

  // UPC-A (12 digits) and zero-prefixed EAN-13 (13 digits) coexist as DISTINCT identities
  const upcRec = await h.barcodeService.registerBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-upc'),
    {
      productId: a.product1.id,
      packagingId: a.pkg1Pcs.id,
      symbology: BarcodeSymbology.UpcA,
      value: '036000291452',
      isPrimary: true,
    },
  );
  const eanRec = await h.barcodeService.registerBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-ean'),
    {
      productId: a.product1.id,
      packagingId: a.pkg1Pcs.id,
      symbology: BarcodeSymbology.Ean13,
      value: '0036000291452',
      isPrimary: false,
    },
  );
  assert.notEqual(upcRec.id, eanRec.id);
  assert.notEqual(upcRec.value, eanRec.value);

  // Operational scan lookup returns packaging + direct baseQtyPerPackage
  const lookup = await h.barcodeService.lookupActiveBarcode(
    makeCtx(pA, 'tenant-alpha'),
    '036000291452',
    BarcodeSymbology.UpcA,
  );
  assert.equal(lookup.barcode.id, upcRec.id);
  assert.equal(lookup.productId, a.product1.id);
  assert.deepEqual(lookup.directBaseQtyPerPackage, { numerator: '1', denominator: '1' });

  // Requesting wrong symbology for stored canonical value rejected
  await assert.rejects(
    () =>
      h.barcodeService.getBarcodeByValue(
        makeCtx(pA, 'tenant-alpha'),
        '036000291452',
        BarcodeSymbology.Code128,
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );

  // Duplicate across different product in same tenant rejected
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-dup-prod'), {
        productId: a.product2.id,
        packagingId: a.pkg2Pcs.id,
        symbology: BarcodeSymbology.UpcA,
        value: '036000291452',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateBarcode),
  );

  // Duplicate across different packaging on same product rejected
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-dup-pkg'), {
        productId: a.product1.id,
        packagingId: a.pkg1Ctn.id,
        symbology: BarcodeSymbology.Ean13,
        value: '0036000291452',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateBarcode),
  );

  // Duplicate across different symbology (CODE128 matching EAN13 canonical string) rejected
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-dup-sym'), {
        productId: a.product2.id,
        packagingId: a.pkg2Pcs.id,
        symbology: BarcodeSymbology.Code128,
        value: '0036000291452',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateBarcode),
  );

  // Deactivated barcode CONTINUES reserving its canonical value (cannot recycle/reassign)
  const internalBc = await h.barcodeService.registerBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-int-1'),
    {
      productId: a.product1.id,
      packagingId: a.pkg1Ctn.id,
      symbology: BarcodeSymbology.Internal,
      value: '00int-001',
    },
  );
  assert.equal(internalBc.value, '00INT-001');
  await h.barcodeService.deactivateBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-int-deact'),
    internalBc.id,
    { expectedVersion: 1, reason: 'Retired label' },
  );
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-int-reuse'), {
        productId: a.product2.id,
        packagingId: a.pkg2Pcs.id,
        symbology: BarcodeSymbology.Internal,
        value: '00INT-001',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateBarcode),
  );

  // Same canonical value allowed in a DIFFERENT tenant
  const tenantBRec = await h.barcodeService.registerBarcode(
    makeCtx(pB, 'tenant-beta', 'idem-b-upc'),
    {
      productId: b.product1.id,
      packagingId: b.pkg1Pcs.id,
      symbology: BarcodeSymbology.UpcA,
      value: '036000291452',
      isPrimary: true,
    },
  );
  assert.equal(tenantBRec.tenantId, 'tenant-beta');

  // Cross-tenant reads and packaging/product ownership checks fail closed
  await assert.rejects(
    () => h.barcodeService.getBarcode(makeCtx(pB, 'tenant-beta'), upcRec.id),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.NotFound),
  );
  await assert.rejects(
    () => h.barcodeService.getBarcode(makeCtx(pA, 'tenant-beta'), tenantBRec.id),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.TenantMismatch),
  );
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-mismatch-pkg'), {
        productId: a.product2.id,
        packagingId: a.pkg1Pcs.id, // belongs to product1!
        symbology: BarcodeSymbology.Internal,
        value: 'MISMATCH-01',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );
});

test('barcodes: primary uniqueness, non-promoting deactivation, reactivation conflict checks, and packaging archive guard', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const a = await seedTenantFixtures(h, 'tenant-alpha', pA, 'p');

  const primary1 = await h.barcodeService.registerBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-pr1'),
    {
      productId: a.product1.id,
      packagingId: a.pkg1Pcs.id,
      symbology: BarcodeSymbology.Ean13,
      value: '4006381333931',
      isPrimary: true,
    },
  );

  // Second active primary on same packaging rejected
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-pr2-fail'), {
        productId: a.product1.id,
        packagingId: a.pkg1Pcs.id,
        symbology: BarcodeSymbology.Code128,
        value: 'ALT-PRIMARY-1',
        isPrimary: true,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.PrimaryConflict),
  );

  // Register secondary non-primary barcode on same packaging
  const secondary = await h.barcodeService.registerBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-sec'),
    {
      productId: a.product1.id,
      packagingId: a.pkg1Pcs.id,
      symbology: BarcodeSymbology.Code128,
      value: 'ALT-SECONDARY-1',
      isPrimary: false,
    },
  );

  // PackagingService cannot archive pkg1Pcs while active barcodes reference it
  await assert.rejects(
    () =>
      h.packagingService.archivePackaging(
        makeCtx(pA, 'tenant-alpha', 'idem-arch-pkg-blocked'),
        a.pkg1Pcs.id,
        { expectedVersion: 1, reason: 'Blocked by active barcodes' },
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // Deactivating primary preserves its historical isPrimary flag and does NOT promote secondary
  const deactivatedPrimary = await h.barcodeService.deactivateBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-deact-pr1'),
    primary1.id,
    { expectedVersion: 1, reason: 'Label reprint' },
  );
  assert.equal(deactivatedPrimary.lifecycleStatus, TaxonomyLifecycleStatus.Archived);
  assert.equal(deactivatedPrimary.isPrimary, true); // preserved verbatim for history
  const secondaryCheck = await h.barcodeService.getBarcode(makeCtx(pA, 'tenant-alpha'), secondary.id);
  assert.equal(secondaryCheck.isPrimary, false); // never silently promoted!

  // Inactive barcode rejects metadata updates and operational scan lookups
  await assert.rejects(
    () =>
      h.barcodeService.updateBarcode(makeCtx(pA, 'tenant-alpha', 'idem-upd-arch'), primary1.id, {
        expectedVersion: 2,
        isPrimary: false,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );
  await assert.rejects(
    () =>
      h.barcodeService.lookupActiveBarcode(
        makeCtx(pA, 'tenant-alpha'),
        '4006381333931',
        BarcodeSymbology.Ean13,
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );

  // Explicitly promote secondary to primary
  const promoted = await h.barcodeService.updateBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-promote-sec'),
    secondary.id,
    { expectedVersion: 1, isPrimary: true },
  );
  assert.equal(promoted.isPrimary, true);
  assert.equal(promoted.version, 2);

  // Reactivating old primary with preserved isPrimary=true fails PRIMARY_CONFLICT
  await assert.rejects(
    () =>
      h.barcodeService.reactivateBarcode(
        makeCtx(pA, 'tenant-alpha', 'idem-react-conflict'),
        primary1.id,
        { expectedVersion: 2, reason: 'Restore old label' },
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.PrimaryConflict),
  );

  // Reactivating with explicit isPrimary=false succeeds cleanly
  const reactivated = await h.barcodeService.reactivateBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-react-ok'),
    primary1.id,
    { expectedVersion: 2, reason: 'Restore as secondary', isPrimary: false },
  );
  assert.equal(reactivated.lifecycleStatus, TaxonomyLifecycleStatus.Active);
  assert.equal(reactivated.isPrimary, false);
  assert.equal(reactivated.version, 3);

  // Reactivating already-active barcode rejected
  await assert.rejects(
    () =>
      h.barcodeService.reactivateBarcode(
        makeCtx(pA, 'tenant-alpha', 'idem-react-again'),
        primary1.id,
        { expectedVersion: 3, reason: 'Already active' },
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // Deactivate both barcodes -> PackagingService can now archive pkg1Pcs
  await h.barcodeService.deactivateBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-deact-1'),
    primary1.id,
    { expectedVersion: 3, reason: 'Retiring packaging' },
  );
  await h.barcodeService.deactivateBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-deact-2'),
    secondary.id,
    { expectedVersion: 2, reason: 'Retiring packaging' },
  );
  const archivedPkg = await h.packagingService.archivePackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-arch-pkg-ok'),
    a.pkg1Pcs.id,
    { expectedVersion: 1, reason: 'No active barcodes left' },
  );
  assert.equal(archivedPkg.lifecycleStatus, TaxonomyLifecycleStatus.Archived);

  // Reactivating barcode while its packaging is archived fails closed
  await assert.rejects(
    () =>
      h.barcodeService.reactivateBarcode(
        makeCtx(pA, 'tenant-alpha', 'idem-react-arch-pkg'),
        primary1.id,
        { expectedVersion: 4, reason: 'Should fail on archived packaging' },
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );

  // Archived product rejects new barcode registration
  const archivedProd = await h.productService.deactivateProduct(
    {
      principal: pA,
      targetTenantId: 'tenant-alpha',
      correlationId: 'corr-arch-p2',
      idempotencyKey: 'idem-arch-p2',
    },
    a.product2.id,
    {
      expectedVersion: 1,
      reason: 'Discontinued',
      targetStatus: ProductLifecycleStatus.Archived,
    },
  );
  assert.equal(archivedProd.lifecycleStatus, ProductLifecycleStatus.Archived);
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-arch-prod-bc'), {
        productId: a.product2.id,
        packagingId: a.pkg2Pcs.id,
        symbology: BarcodeSymbology.Internal,
        value: 'DEAD-PROD-1',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );
});

test('barcodes: immutable fields, optimistic concurrency, append-only historical identity reconstruction, and list search', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const a = await seedTenantFixtures(h, 'tenant-alpha', pA, 'hist');

  const bc = await h.barcodeService.registerBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-hist-reg'),
    {
      productId: a.product1.id,
      packagingId: a.pkg1Ctn.id,
      symbology: BarcodeSymbology.Itf14,
      value: '00012345678905',
      isPrimary: false,
    },
  );

  // Immutable identity fields rejected on update
  for (const badPatch of [
    { value: '10012345678902' },
    { symbology: BarcodeSymbology.Code128 },
    { productId: a.product2.id },
    { packagingId: a.pkg1Pcs.id },
    { checkDigitVerified: false },
  ]) {
    await assert.rejects(
      () =>
        h.barcodeService.updateBarcode(
          makeCtx(pA, 'tenant-alpha', `idem-imm-${Object.keys(badPatch)[0]}`),
          bc.id,
          { expectedVersion: 1, isPrimary: true, ...badPatch } as never,
        ),
      (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
    );
  }

  // Update metadata, then deactivate
  await h.barcodeService.updateBarcode(makeCtx(pA, 'tenant-alpha', 'idem-hist-upd'), bc.id, {
    expectedVersion: 1,
    isPrimary: true,
  });

  // Stale expectedVersion rejected
  await assert.rejects(
    () =>
      h.barcodeService.updateBarcode(makeCtx(pA, 'tenant-alpha', 'idem-hist-stale'), bc.id, {
        expectedVersion: 1,
        isPrimary: false,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.VersionConflict),
  );

  // No-op update rejected
  await assert.rejects(
    () =>
      h.barcodeService.updateBarcode(makeCtx(pA, 'tenant-alpha', 'idem-hist-noop'), bc.id, {
        expectedVersion: 2,
        isPrimary: true,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );

  await h.barcodeService.deactivateBarcode(
    makeCtx(pA, 'tenant-alpha', 'idem-hist-deact'),
    bc.id,
    { expectedVersion: 2, reason: 'Superseded' },
  );

  // History preserves original identity & associations verbatim without rewriting
  const history = await h.barcodeService.getBarcodeHistory(makeCtx(pA, 'tenant-alpha'), bc.id);
  assert.equal(history.length, 3);
  assert.equal(history[0].eventType, TAXONOMY_EVENT_TYPES.BARCODE_REGISTERED);
  const regMap = new Map(history[0].changes.map((c) => [c.field, c.nextValue]));
  assert.equal(regMap.get('productId'), a.product1.id);
  assert.equal(regMap.get('packagingId'), a.pkg1Ctn.id);
  assert.equal(regMap.get('symbology'), BarcodeSymbology.Itf14);
  assert.equal(regMap.get('value'), '00012345678905');
  assert.equal(regMap.get('checkDigitVerified'), true);
  assert.equal(regMap.get('isPrimary'), false);
  assert.equal(history[1].eventType, TAXONOMY_EVENT_TYPES.BARCODE_UPDATED);
  assert.equal(history[2].eventType, TAXONOMY_EVENT_TYPES.BARCODE_DEACTIVATED);

  // List search treats barcode values strictly as strings (preserves leading zeros)
  const listed = await h.barcodeService.listBarcodes(makeCtx(pA, 'tenant-alpha'), {
    search: '000123',
  });
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].value, '00012345678905');
});

test('barcodes: idempotency replay/conflict, concurrent races, partial failures, and RBAC/AI guards', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const a = await seedTenantFixtures(h, 'tenant-alpha', pA, 'conc');

  // Same key + same canonical payload (INTERNAL casing + default isPrimary) replays single record
  const [r1, r2] = await Promise.all([
    h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-same-bc'), {
      productId: a.product1.id,
      packagingId: a.pkg1Pcs.id,
      symbology: BarcodeSymbology.Internal,
      value: '00int-same',
    }),
    h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-same-bc'), {
      productId: a.product1.id,
      packagingId: a.pkg1Pcs.id,
      symbology: BarcodeSymbology.Internal,
      value: '00INT-SAME',
      isPrimary: false,
    }),
  ]);
  assert.equal(r1.id, r2.id);
  assert.equal(h.published.length, 1);

  // Same key + different payload -> IDEMPOTENCY_KEY_CONFLICT
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-same-bc'), {
        productId: a.product1.id,
        packagingId: a.pkg1Pcs.id,
        symbology: BarcodeSymbology.Internal,
        value: '00INT-DIFF',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.IdempotencyConflict),
  );

  // Concurrent duplicate registration with DIFFERENT idempotency keys: 1 wins, 1 DUPLICATE_BARCODE
  const dupRace = await Promise.allSettled([
    h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-race-d1'), {
      productId: a.product1.id,
      packagingId: a.pkg1Pcs.id,
      symbology: BarcodeSymbology.Code128,
      value: 'RACE-DUP-VAL',
    }),
    h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-race-d2'), {
      productId: a.product2.id,
      packagingId: a.pkg2Pcs.id,
      symbology: BarcodeSymbology.Code128,
      value: 'RACE-DUP-VAL',
    }),
  ]);
  assert.equal(dupRace.filter((r) => r.status === 'fulfilled').length, 1);
  const dupRejected = dupRace.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  assert.equal(dupRejected.length, 1);
  assertTaxonomyError(dupRejected[0].reason, TaxonomyErrorCode.DuplicateBarcode);

  // Concurrent primary assignment on same packaging: 1 wins, 1 PRIMARY_CONFLICT
  const primaryRace = await Promise.allSettled([
    h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-race-p1'), {
      productId: a.product1.id,
      packagingId: a.pkg1Ctn.id,
      symbology: BarcodeSymbology.Code128,
      value: 'CTN-PRIM-1',
      isPrimary: true,
    }),
    h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-race-p2'), {
      productId: a.product1.id,
      packagingId: a.pkg1Ctn.id,
      symbology: BarcodeSymbology.Code128,
      value: 'CTN-PRIM-2',
      isPrimary: true,
    }),
  ]);
  assert.equal(primaryRace.filter((r) => r.status === 'fulfilled').length, 1);
  const primRejected = primaryRace.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  assert.equal(primRejected.length, 1);
  assertTaxonomyError(primRejected[0].reason, TaxonomyErrorCode.PrimaryConflict);

  // Partial failure: eventBus.publish throws after write -> persisted, NOT cached
  const failingBus = new DomainEventBus();
  failingBus.register({
    consumerDomain: DomainId.ControlReliability,
    eventType: TAXONOMY_EVENT_TYPES.BARCODE_REGISTERED,
    handle: () => {
      throw new Error('simulated barcode event failure');
    },
  });
  const failingService = new BarcodeService({
    repository: h.barcodeRepo,
    productRepository: h.productRepo,
    packagingRepository: h.packagingRepo,
    eventBus: failingBus,
  });
  await assert.rejects(
    () =>
      failingService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-part-evt'), {
        productId: a.product1.id,
        packagingId: a.pkg1Pcs.id,
        symbology: BarcodeSymbology.Code128,
        value: 'PARTIAL-EVT-BC',
      }),
    /simulated barcode event failure/,
  );
  assert.ok(await h.barcodeRepo.getByCanonicalValue('tenant-alpha', 'PARTIAL-EVT-BC'));
  await assert.rejects(
    () =>
      failingService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-part-evt'), {
        productId: a.product1.id,
        packagingId: a.pkg1Pcs.id,
        symbology: BarcodeSymbology.Code128,
        value: 'PARTIAL-EVT-BC',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateBarcode),
  );

  // Partial failure: appendHistory throws after write -> persisted, NOT cached
  const origAppend = h.barcodeRepo.appendHistory.bind(h.barcodeRepo);
  h.barcodeRepo.appendHistory = async () => {
    throw new Error('simulated barcode history failure');
  };
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', 'idem-part-hist'), {
        productId: a.product1.id,
        packagingId: a.pkg1Pcs.id,
        symbology: BarcodeSymbology.Code128,
        value: 'PARTIAL-HIST-BC',
      }),
    /simulated barcode history failure/,
  );
  h.barcodeRepo.appendHistory = origAppend;
  assert.ok(await h.barcodeRepo.getByCanonicalValue('tenant-alpha', 'PARTIAL-HIST-BC'));

  // RBAC & AI mutation denial + missing idempotency key
  const aiPrincipal = makePrincipal('tenant-alpha', 'ai-1', { actorKind: ActorKind.AiAgent });
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(aiPrincipal, 'tenant-alpha', 'idem-ai'), {
        productId: a.product1.id,
        packagingId: a.pkg1Pcs.id,
        symbology: BarcodeSymbology.Internal,
        value: 'AI-BLOCKED',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );
  const readOnly = makePrincipal('tenant-alpha', 'reader-1', {
    permissions: [CATALOGUE_PERMISSIONS.READ],
  });
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(readOnly, 'tenant-alpha', 'idem-ro'), {
        productId: a.product1.id,
        packagingId: a.pkg1Pcs.id,
        symbology: BarcodeSymbology.Internal,
        value: 'RO-BLOCKED',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );
  await assert.rejects(
    () =>
      h.barcodeService.registerBarcode(makeCtx(pA, 'tenant-alpha', undefined), {
        productId: a.product1.id,
        packagingId: a.pkg1Pcs.id,
        symbology: BarcodeSymbology.Internal,
        value: 'NO-IDEM',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );
});
