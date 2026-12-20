import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  CATALOGUE_PERMISSIONS,
  DomainId,
  ProductClassification,
  ProductLifecycleStatus,
  RoundingMode,
  TAXONOMY_EVENT_TYPES,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  UnitDimension,
  type AuthPrincipal,
  type DomainEventEnvelope,
  type UnitId,
} from '../src/shared/index.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryProductRepository } from '../server/modules/core-distribution/catalogue/inMemoryRepository.ts';
import { ProductCatalogueService } from '../server/modules/core-distribution/catalogue/service.ts';
import { InMemoryProductPackagingRepository } from '../server/modules/core-distribution/catalogue/packaging/inMemoryRepository.ts';
import {
  convertFromPackagingSnapshot,
  createPackagingUnitReferenceChecker,
  PackagingService,
  type PackagingAuditEventPayload,
  type PackagingConversionSnapshot,
  type PackagingExecutionContext,
} from '../server/modules/core-distribution/catalogue/packaging/service.ts';
import { InMemoryUnitRepository } from '../server/modules/core-distribution/catalogue/units/inMemoryRepository.ts';
import {
  MAX_RATIONAL_DIGITS,
  UnitService,
} from '../server/modules/core-distribution/catalogue/units/service.ts';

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
  correlationId = 'corr-pkg-1',
): PackagingExecutionContext {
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

function createHarness(
  options: {
    readonly maxDepth?: number;
    readonly resolveProductBaseUnit?: (
      tenantId: string,
      productId: string,
    ) => Promise<UnitId | null>;
    readonly blockArchiveForPackagingId?: string;
    readonly packagingRepo?: InMemoryProductPackagingRepository;
    readonly eventBus?: DomainEventBus;
  } = {},
) {
  const productRepo = new InMemoryProductRepository();
  const unitRepo = new InMemoryUnitRepository();
  const packagingRepo = options.packagingRepo ?? new InMemoryProductPackagingRepository();
  const eventBus = options.eventBus ?? new DomainEventBus();

  let seq = 0;
  let tick = Date.parse('2026-12-20T04:00:00.000Z');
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
    hasActiveReferences: createPackagingUnitReferenceChecker(packagingRepo),
    clock: nextClock,
    idGenerator: () => `unit-${++seq}`,
  });

  const packagingService = new PackagingService({
    repository: packagingRepo,
    productRepository: productRepo,
    unitRepository: unitRepo,
    eventBus,
    maxDepth: options.maxDepth,
    resolveProductBaseUnit: options.resolveProductBaseUnit,
    clock: nextClock,
    idGenerator: () => `pkg-${++seq}`,
    ...(options.blockArchiveForPackagingId
      ? {
          hasActiveReferences: async (_tenant, pkgId) =>
            pkgId === options.blockArchiveForPackagingId,
        }
      : {}),
  });

  const published: DomainEventEnvelope<string, PackagingAuditEventPayload>[] = [];
  for (const eventType of [
    TAXONOMY_EVENT_TYPES.PACKAGING_CREATED,
    TAXONOMY_EVENT_TYPES.PACKAGING_UPDATED,
    TAXONOMY_EVENT_TYPES.PACKAGING_DEACTIVATED,
  ]) {
    eventBus.register<PackagingAuditEventPayload>({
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
    eventBus,
    productService,
    unitService,
    packagingService,
    published,
  };
}

async function seedStandardTenant(
  h: ReturnType<typeof createHarness>,
  tenantId: string,
  principal: AuthPrincipal,
  suffix = 'a',
) {
  const product = await h.productService.createProduct(
    {
      principal,
      targetTenantId: tenantId,
      correlationId: `corr-seed-${suffix}`,
      idempotencyKey: `idem-prod-${suffix}`,
    },
    {
      sku: `SKU-TEA-${suffix.toUpperCase()}`,
      nameEn: `Black Tea ${suffix}`,
      nameUr: `کالی چائے ${suffix}`,
      classification: ProductClassification.CoreGoods,
    },
  );

  const pcs = await h.unitService.createUnit(
    makeCtx(principal, tenantId, `idem-pcs-${suffix}`),
    {
      code: 'PCS',
      symbol: 'pcs',
      nameEn: 'Piece',
      nameUr: 'عدد',
      dimension: UnitDimension.Count,
      isBaseUnit: true,
      precisionDecimals: 0,
    },
  );

  const packUnit = await h.unitService.createUnit(
    makeCtx(principal, tenantId, `idem-pack-${suffix}`),
    {
      code: 'PACK',
      symbol: 'pk',
      nameEn: 'Pack',
      nameUr: 'پیک',
      dimension: UnitDimension.Count,
      isBaseUnit: false,
      precisionDecimals: 0,
    },
  );

  const cartonUnit = await h.unitService.createUnit(
    makeCtx(principal, tenantId, `idem-ctn-${suffix}`),
    {
      code: 'CTN',
      symbol: 'ctn',
      nameEn: 'Carton',
      nameUr: 'کارٹن',
      dimension: UnitDimension.Count,
      isBaseUnit: false,
      precisionDecimals: 0,
    },
  );

  const kg = await h.unitService.createUnit(
    makeCtx(principal, tenantId, `idem-kg-${suffix}`),
    {
      code: 'KG',
      symbol: 'kg',
      nameEn: 'Kilogram',
      nameUr: 'کلوگرام',
      dimension: UnitDimension.Mass,
      isBaseUnit: true,
      precisionDecimals: 3,
    },
  );

  return { product, pcs, packUnit, cartonUnit, kg };
}

test('packaging: multiple configs per product, direct ratios independent of display parent, and GCD normalization', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const { product, pcs, packUnit, cartonUnit } = await seedStandardTenant(h, 'tenant-alpha', pA);

  const piecePkg = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-pkg-pcs'),
    {
      productId: product.id,
      code: '  single pcs ',
      nameEn: 'Single Piece',
      nameUr: 'ایک عدد',
      unitId: pcs.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '1', denominator: '1' },
      isDefaultSales: true,
    },
  );
  assert.equal(piecePkg.code, 'SINGLE-PCS');
  assert.deepEqual(piecePkg.baseQtyPerPackage, { numerator: '1', denominator: '1' });

  const packPkg = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-pkg-pack'),
    {
      productId: product.id,
      code: 'pack-6',
      nameEn: 'Pack of 6',
      nameUr: '6 عدد کا پیک',
      unitId: packUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '12', denominator: '2' }, // normalizes to 6/1
      parentPackagingId: piecePkg.id,
      isDefaultPurchase: false,
      grossWeightGrams: '650',
      netWeightGrams: '600',
    },
  );
  assert.equal(packPkg.code, 'PACK-6');
  assert.deepEqual(packPkg.baseQtyPerPackage, { numerator: '6', denominator: '1' });

  const cartonPkg = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-pkg-ctn'),
    {
      productId: product.id,
      code: 'ctn-72',
      nameEn: 'Carton of 72',
      nameUr: '72 عدد کا کارٹن',
      unitId: cartonUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '144', denominator: '2' }, // normalizes to 72/1
      parentPackagingId: packPkg.id,
      isDefaultStock: true,
      isDefaultPurchase: true,
    },
  );
  assert.deepEqual(cartonPkg.baseQtyPerPackage, { numerator: '72', denominator: '1' });

  // Direct conversion ignores display parentPackagingId
  const beforeReparent = await h.packagingService.convertPackageToBase(
    makeCtx(pA, 'tenant-alpha'),
    { packagingId: cartonPkg.id, quantityDecimal: '2.5' },
  );
  assert.equal(beforeReparent.outputDecimal, '180.000');
  assert.equal(beforeReparent.outputQuantity, '180000');
  assert.deepEqual(beforeReparent.appliedFactor, { numerator: '72', denominator: '1' });

  // Change display parentPackagingId to null -> conversion remains strictly 72/1
  const reparented = await h.packagingService.updatePackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-reparent-ctn'),
    cartonPkg.id,
    { expectedVersion: 1, parentPackagingId: null },
  );
  assert.equal(reparented.parentPackagingId, null);
  assert.equal(reparented.version, 2);

  const afterReparent = await h.packagingService.convertPackageToBase(
    makeCtx(pA, 'tenant-alpha'),
    { packagingId: cartonPkg.id, quantityDecimal: '2.5' },
  );
  assert.equal(afterReparent.outputDecimal, '180.000');
  assert.deepEqual(afterReparent.appliedFactor, { numerator: '72', denominator: '1' });

  // Reverse conversion: 180 pcs -> 2.5 cartons
  const backToCarton = await h.packagingService.convertBaseToPackage(
    makeCtx(pA, 'tenant-alpha'),
    { packagingId: cartonPkg.id, quantityDecimal: '180' },
  );
  assert.equal(backToCarton.outputDecimal, '2.500');
  assert.deepEqual(backToCarton.appliedFactor, { numerator: '1', denominator: '72' });

  // Events published for create x3 + update x1
  assert.equal(h.published.length, 4);
  assert.equal(h.published[0].eventType, TAXONOMY_EVENT_TYPES.PACKAGING_CREATED);
  assert.equal(h.published[3].eventType, TAXONOMY_EVENT_TYPES.PACKAGING_UPDATED);
});

test('packaging: exact BigInt precision beyond MAX_SAFE_INTEGER and explicit rounding modes', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const { product, pcs, cartonUnit } = await seedStandardTenant(h, 'tenant-alpha', pA);

  // Oversized rational (> MAX_RATIONAL_DIGITS) rejected
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-huge-factor'), {
        productId: product.id,
        code: 'HUGE',
        nameEn: 'Huge',
        nameUr: 'بہت بڑا',
        unitId: cartonUnit.id,
        baseUnitId: pcs.id,
        baseQtyPerPackage: { numerator: '1' + '0'.repeat(MAX_RATIONAL_DIGITS), denominator: '1' },
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );

  // Zero / negative rational rejected
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-zero-factor'), {
        productId: product.id,
        code: 'ZERO',
        nameEn: 'Zero',
        nameUr: 'صفر',
        unitId: cartonUnit.id,
        baseUnitId: pcs.id,
        baseQtyPerPackage: { numerator: '0', denominator: '1' },
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );

  // Large exact prime ratio beyond Number.MAX_SAFE_INTEGER
  const largeFactor = '9007199254740993'; // 2^53 + 1
  const bigPkg = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-big-pkg'),
    {
      productId: product.id,
      code: 'BIG-RATIO',
      nameEn: 'Big Ratio',
      nameUr: 'بڑا تناسب',
      unitId: cartonUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: largeFactor, denominator: '1' },
    },
  );
  const bigConv = await h.packagingService.convertPackageToBase(makeCtx(pA, 'tenant-alpha'), {
    packagingId: bigPkg.id,
    quantityDecimal: '2',
  });
  assert.equal(bigConv.outputDecimal, `${(BigInt(largeFactor) * 2n).toString()}.000`);

  // Fractional rounding comparison: 1 base unit into 3-unit pack -> 1/3 = 0.3333...
  const threePack = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-3pk'),
    {
      productId: product.id,
      code: 'PK-3',
      nameEn: 'Pack of 3',
      nameUr: 'تین کا پیک',
      unitId: cartonUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '3', denominator: '1' },
    },
  );
  // 2 / 3 = 0.6666... -> HalfUp: 0.667, Floor/Trunc: 0.666
  const halfUp = await h.packagingService.convertBaseToPackage(makeCtx(pA, 'tenant-alpha'), {
    packagingId: threePack.id,
    quantityDecimal: '2',
    roundingMode: RoundingMode.HalfUp,
  });
  const floor = await h.packagingService.convertBaseToPackage(makeCtx(pA, 'tenant-alpha'), {
    packagingId: threePack.id,
    quantityDecimal: '2',
    roundingMode: RoundingMode.Floor,
  });
  const trunc = await h.packagingService.convertBaseToPackage(makeCtx(pA, 'tenant-alpha'), {
    packagingId: threePack.id,
    quantityDecimal: '2',
    roundingMode: RoundingMode.Trunc,
  });
  assert.equal(halfUp.outputDecimal, '0.667');
  assert.equal(floor.outputDecimal, '0.666');
  assert.equal(trunc.outputDecimal, '0.666');

  // Negative Floor vs Trunc: -2 / 3 = -0.6666... -> Floor: -0.667, Trunc: -0.666
  const negFloor = await h.packagingService.convertBaseToPackage(makeCtx(pA, 'tenant-alpha'), {
    packagingId: threePack.id,
    quantityScaled: '-2000',
    roundingMode: RoundingMode.Floor,
  });
  const negTrunc = await h.packagingService.convertBaseToPackage(makeCtx(pA, 'tenant-alpha'), {
    packagingId: threePack.id,
    quantityScaled: '-2000',
    roundingMode: RoundingMode.Trunc,
  });
  assert.equal(negFloor.outputDecimal, '-0.667');
  assert.equal(negTrunc.outputDecimal, '-0.666');
});

test('packaging: single immutable product baseUnitId, resolver enforcement, and immutable fields', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const { product, pcs, cartonUnit, kg } = await seedStandardTenant(h, 'tenant-alpha', pA);

  const g = await h.unitService.createUnit(makeCtx(pA, 'tenant-alpha', 'idem-g-mass'), {
    code: 'G',
    symbol: 'g',
    nameEn: 'Gram',
    nameUr: 'گرام',
    dimension: UnitDimension.Mass,
    isBaseUnit: false,
    precisionDecimals: 3,
  });

  // Cross-dimension unitId vs baseUnitId rejected
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-cross-dim'), {
        productId: product.id,
        code: 'BAD-DIM',
        nameEn: 'Bad Dim',
        nameUr: 'غلط جہت',
        unitId: kg.id,
        baseUnitId: pcs.id,
        baseQtyPerPackage: { numerator: '1', denominator: '1' },
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DimensionMismatch),
  );

  // First packaging anchors product base unit to pcs
  const first = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-anchor-1'),
    {
      productId: product.id,
      code: 'PCS-1',
      nameEn: 'Piece',
      nameUr: 'عدد',
      unitId: pcs.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '1', denominator: '1' },
    },
  );

  // Archive first packaging; anchor MUST STILL prevent changing product baseUnitId
  await h.packagingService.archivePackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-arch-anchor-1'),
    first.id,
    { expectedVersion: 1, reason: 'Replacing packaging code' },
  );

  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-anchor-change'), {
        productId: product.id,
        code: 'KG-1',
        nameEn: 'Kilogram',
        nameUr: 'کلوگرام',
        unitId: kg.id,
        baseUnitId: kg.id,
        baseQtyPerPackage: { numerator: '1', denominator: '1' },
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.PrimaryConflict),
  );

  // Creating another packaging with the anchored baseUnitId succeeds
  const second = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-anchor-2'),
    {
      productId: product.id,
      code: 'CTN-12',
      nameEn: 'Carton 12',
      nameUr: 'کارٹن 12',
      unitId: cartonUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '12', denominator: '1' },
    },
  );
  assert.equal(second.baseUnitId, pcs.id);

  // Immutable fields rejected on update
  for (const fieldPatch of [
    { baseQtyPerPackage: { numerator: '24', denominator: '1' } },
    { baseUnitId: kg.id },
    { unitId: pcs.id },
    { productId: product.id },
    { code: 'NEW-CODE' },
    { isLocked: true },
  ]) {
    await assert.rejects(
      () =>
        h.packagingService.updatePackaging(
          makeCtx(pA, 'tenant-alpha', `idem-imm-${Object.keys(fieldPatch)[0]}`),
          second.id,
          { expectedVersion: 1, ...fieldPatch } as never,
        ),
      (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
    );
  }

  // Optional resolveProductBaseUnit hook blocks mismatched base unit even on FIRST packaging
  let resolvedId: UnitId | null = kg.id;
  const hResolved = createHarness({
    resolveProductBaseUnit: async () => resolvedId,
  });
  const seeded = await seedStandardTenant(hResolved, 'tenant-alpha', pA, 'res');
  resolvedId = seeded.kg.id;
  await assert.rejects(
    () =>
      hResolved.packagingService.createPackaging(
        makeCtx(pA, 'tenant-alpha', 'idem-res-mismatch'),
        {
          productId: seeded.product.id,
          code: 'PCS-BAD',
          nameEn: 'Mismatch',
          nameUr: 'تضاد',
          unitId: seeded.pcs.id,
          baseUnitId: seeded.pcs.id,
          baseQtyPerPackage: { numerator: '1', denominator: '1' },
        },
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.PrimaryConflict),
  );
  assert.ok(g.id);
});

test('packaging: code scoping, default-role uniqueness, cross-tenant isolation, and archived product guard', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const pB = makePrincipal('tenant-beta', 'user-b');
  const a1 = await seedStandardTenant(h, 'tenant-alpha', pA, 'a1');
  const a2 = await h.productService.createProduct(
    {
      principal: pA,
      targetTenantId: 'tenant-alpha',
      correlationId: 'corr-a2',
      idempotencyKey: 'idem-prod-a2',
    },
    {
      sku: 'SKU-TEA-A2',
      nameEn: 'Green Tea',
      nameUr: 'سبز چائے',
      classification: ProductClassification.CoreGoods,
    },
  );
  const b1 = await seedStandardTenant(h, 'tenant-beta', pB, 'b1');

  const pkgA1 = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-a1-ctn'),
    {
      productId: a1.product.id,
      code: 'ctn',
      nameEn: 'Carton',
      nameUr: 'کارٹن',
      unitId: a1.cartonUnit.id,
      baseUnitId: a1.pcs.id,
      baseQtyPerPackage: { numerator: '24', denominator: '1' },
      isDefaultStock: true,
      isDefaultSales: true,
      isDefaultPurchase: true,
    },
  );

  // Duplicate normalized code on same product rejected
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-a1-dup'), {
        productId: a1.product.id,
        code: '  CTN ',
        nameEn: 'Dup',
        nameUr: 'نقل',
        unitId: a1.cartonUnit.id,
        baseUnitId: a1.pcs.id,
        baseQtyPerPackage: { numerator: '12', denominator: '1' },
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateCode),
  );

  // Duplicate active default flag on same product rejected
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-a1-def-conflict'), {
        productId: a1.product.id,
        code: 'PK-DEFAULT',
        nameEn: 'Pack Default',
        nameUr: 'پیک',
        unitId: a1.packUnit.id,
        baseUnitId: a1.pcs.id,
        baseQtyPerPackage: { numerator: '6', denominator: '1' },
        isDefaultSales: true,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.PrimaryConflict),
  );

  // Same code "CTN" allowed on a different product in same tenant AND in tenant-beta
  const pkgA2 = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-a2-ctn'),
    {
      productId: a2.id,
      code: 'ctn',
      nameEn: 'Carton A2',
      nameUr: 'کارٹن',
      unitId: a1.cartonUnit.id,
      baseUnitId: a1.pcs.id,
      baseQtyPerPackage: { numerator: '12', denominator: '1' },
    },
  );
  const pkgB1 = await h.packagingService.createPackaging(
    makeCtx(pB, 'tenant-beta', 'idem-b1-ctn'),
    {
      productId: b1.product.id,
      code: 'ctn',
      nameEn: 'Carton B1',
      nameUr: 'کارٹن',
      unitId: b1.cartonUnit.id,
      baseUnitId: b1.pcs.id,
      baseQtyPerPackage: { numerator: '10', denominator: '1' },
    },
  );
  assert.equal(pkgA2.code, 'CTN');
  assert.equal(pkgB1.code, 'CTN');

  // Cross-tenant reads and references fail closed
  await assert.rejects(
    () => h.packagingService.getPackaging(makeCtx(pB, 'tenant-beta'), pkgA1.id),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.NotFound),
  );
  await assert.rejects(
    () => h.packagingService.getPackaging(makeCtx(pA, 'tenant-beta'), pkgB1.id),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.TenantMismatch),
  );
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-cross-unit'), {
        productId: a1.product.id,
        code: 'CROSS',
        nameEn: 'Cross',
        nameUr: 'عبور',
        unitId: b1.cartonUnit.id,
        baseUnitId: a1.pcs.id,
        baseQtyPerPackage: { numerator: '1', denominator: '1' },
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.NotFound),
  );

  // Archived product rejects new packaging
  const archivedProduct = await h.productService.deactivateProduct(
    {
      principal: pA,
      targetTenantId: 'tenant-alpha',
      correlationId: 'corr-arch-a2',
      idempotencyKey: 'idem-arch-a2',
    },
    a2.id,
    { expectedVersion: 1, reason: 'Discontinued SKU', targetStatus: ProductLifecycleStatus.Archived },
  );
  assert.equal(archivedProduct.lifecycleStatus, ProductLifecycleStatus.Archived);
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-arch-prod-pkg'), {
        productId: a2.id,
        code: 'LATE',
        nameEn: 'Late',
        nameUr: 'دیر',
        unitId: a1.packUnit.id,
        baseUnitId: a1.pcs.id,
        baseQtyPerPackage: { numerator: '6', denominator: '1' },
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );
});

test('packaging: display hierarchy cycle, cross-product parent, max depth, and subtree height guards', async () => {
  const h = createHarness({ maxDepth: 2 });
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const { product, pcs, packUnit, cartonUnit } = await seedStandardTenant(h, 'tenant-alpha', pA);
  const otherProduct = await h.productService.createProduct(
    {
      principal: pA,
      targetTenantId: 'tenant-alpha',
      correlationId: 'corr-other',
      idempotencyKey: 'idem-other-prod',
    },
    {
      sku: 'SKU-OTHER',
      nameEn: 'Other',
      nameUr: 'دوسرا',
      classification: ProductClassification.CoreGoods,
    },
  );

  const root = await h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-r'), {
    productId: product.id,
    code: 'L0',
    nameEn: 'Level 0',
    nameUr: 'سطح 0',
    unitId: pcs.id,
    baseUnitId: pcs.id,
    baseQtyPerPackage: { numerator: '1', denominator: '1' },
  });
  const lvl1 = await h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-l1'), {
    productId: product.id,
    code: 'L1',
    nameEn: 'Level 1',
    nameUr: 'سطح 1',
    unitId: packUnit.id,
    baseUnitId: pcs.id,
    baseQtyPerPackage: { numerator: '6', denominator: '1' },
    parentPackagingId: root.id,
  });
  const lvl2 = await h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-l2'), {
    productId: product.id,
    code: 'L2',
    nameEn: 'Level 2',
    nameUr: 'سطح 2',
    unitId: cartonUnit.id,
    baseUnitId: pcs.id,
    baseQtyPerPackage: { numerator: '24', denominator: '1' },
    parentPackagingId: lvl1.id,
  });

  // Depth 3 exceeds maxDepth = 2
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-l3'), {
        productId: product.id,
        code: 'L3',
        nameEn: 'Level 3',
        nameUr: 'سطح 3',
        unitId: cartonUnit.id,
        baseUnitId: pcs.id,
        baseQtyPerPackage: { numerator: '48', denominator: '1' },
        parentPackagingId: lvl2.id,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.MaxDepthExceeded),
  );

  // Self-reference rejected
  await assert.rejects(
    () =>
      h.packagingService.updatePackaging(makeCtx(pA, 'tenant-alpha', 'idem-self'), lvl1.id, {
        expectedVersion: 1,
        parentPackagingId: lvl1.id,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.HierarchyCycle),
  );

  // Ancestor cycle (root -> lvl2) rejected
  await assert.rejects(
    () =>
      h.packagingService.updatePackaging(makeCtx(pA, 'tenant-alpha', 'idem-cycle'), root.id, {
        expectedVersion: 1,
        parentPackagingId: lvl2.id,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.HierarchyCycle),
  );

  // Subtree height check: moving lvl1 (height 1) under another root-depth-1 node pushes lvl2 to depth 3 > 2
  const altRoot = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-alt-r'),
    {
      productId: product.id,
      code: 'ALT0',
      nameEn: 'Alt Root',
      nameUr: 'متبادل',
      unitId: pcs.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '1', denominator: '1' },
    },
  );
  const altL1 = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-alt-l1'),
    {
      productId: product.id,
      code: 'ALT1',
      nameEn: 'Alt L1',
      nameUr: 'متبادل 1',
      unitId: packUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '2', denominator: '1' },
      parentPackagingId: altRoot.id,
    },
  );
  await assert.rejects(
    () =>
      h.packagingService.updatePackaging(makeCtx(pA, 'tenant-alpha', 'idem-subtree-fail'), lvl1.id, {
        expectedVersion: 1,
        parentPackagingId: altL1.id,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.MaxDepthExceeded),
  );

  // Cross-product parent rejected
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-xprod'), {
        productId: otherProduct.id,
        code: 'XP',
        nameEn: 'Cross Product',
        nameUr: 'مختلف مصنوعات',
        unitId: pcs.id,
        baseUnitId: pcs.id,
        baseQtyPerPackage: { numerator: '1', denominator: '1' },
        parentPackagingId: root.id,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );
});

test('packaging: locking, optimistic concurrency, archive blockers, non-cascading archive, and unit reference guard', async () => {
  const blockedIdRef: { id: string } = { id: '' };
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const { product, pcs, packUnit, cartonUnit } = await seedStandardTenant(h, 'tenant-alpha', pA);

  const parent = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-p-parent'),
    {
      productId: product.id,
      code: 'BASE-PK',
      nameEn: 'Base Pack',
      nameUr: 'بنیادی پیک',
      unitId: packUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '6', denominator: '1' },
    },
  );
  const child = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-p-child'),
    {
      productId: product.id,
      code: 'OUTER-CTN',
      nameEn: 'Outer Carton',
      nameUr: 'باہری کارٹن',
      unitId: cartonUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '24', denominator: '1' },
      parentPackagingId: parent.id,
    },
  );

  // UnitService cannot archive packUnit/cartonUnit/pcs while active packaging references them
  await assert.rejects(
    () =>
      h.unitService.archiveUnit(makeCtx(pA, 'tenant-alpha', 'idem-arch-unit-blocked'), cartonUnit.id, {
        expectedVersion: 1,
        reason: 'Trying early archive',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // One-way lock + double-lock rejection
  const locked = await h.packagingService.lockPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-lock-1'),
    child.id,
    { expectedVersion: 1 },
  );
  assert.equal(locked.isLocked, true);
  assert.equal(locked.version, 2);

  await assert.rejects(
    () =>
      h.packagingService.lockPackaging(makeCtx(pA, 'tenant-alpha', 'idem-lock-2'), child.id, {
        expectedVersion: 2,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.PackagingLocked),
  );

  // Version conflict on archive
  await assert.rejects(
    () =>
      h.packagingService.archivePackaging(makeCtx(pA, 'tenant-alpha', 'idem-ver-arch'), child.id, {
        expectedVersion: 1,
        reason: 'Stale version',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.VersionConflict),
  );

  // Parent archive blocked by active child packaging (never cascades)
  await assert.rejects(
    () =>
      h.packagingService.archivePackaging(makeCtx(pA, 'tenant-alpha', 'idem-parent-blk'), parent.id, {
        expectedVersion: 1,
        reason: 'Should fail while child active',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // External active reference checker blocks archive
  blockedIdRef.id = child.id;
  const hBlocked = createHarness({
    blockArchiveForPackagingId: child.id,
    packagingRepo: h.packagingRepo,
  });
  // Direct service test using shared repo fails closed with LIFECYCLE_BLOCKED
  const blockerService = new PackagingService({
    repository: h.packagingRepo,
    productRepository: h.productRepo,
    unitRepository: h.unitRepo,
    eventBus: h.eventBus,
    hasActiveReferences: async (_tenant, pkgId) => pkgId === blockedIdRef.id,
  });
  await assert.rejects(
    () =>
      blockerService.archivePackaging(makeCtx(pA, 'tenant-alpha', 'idem-ext-blk'), child.id, {
        expectedVersion: 2,
        reason: 'Barcode active',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );
  assert.ok(hBlocked);

  // Archiving child succeeds, then archiving parent succeeds (non-destructive)
  const archChild = await h.packagingService.archivePackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-arch-child'),
    child.id,
    { expectedVersion: 2, reason: 'Phase out carton' },
  );
  assert.equal(archChild.lifecycleStatus, TaxonomyLifecycleStatus.Archived);

  // Live conversion on archived packaging rejected
  await assert.rejects(
    () =>
      h.packagingService.convertPackageToBase(makeCtx(pA, 'tenant-alpha'), {
        packagingId: child.id,
        quantityDecimal: '1',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );

  // Re-archive rejected
  await assert.rejects(
    () =>
      h.packagingService.archivePackaging(makeCtx(pA, 'tenant-alpha', 'idem-arch-child-2'), child.id, {
        expectedVersion: 3,
        reason: 'Duplicate archive',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ArchivedReadOnly),
  );

  const archParent = await h.packagingService.archivePackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-arch-parent'),
    parent.id,
    { expectedVersion: 1, reason: 'Phase out pack' },
  );
  assert.equal(archParent.lifecycleStatus, TaxonomyLifecycleStatus.Archived);

  // Now cartonUnit has no active packaging references, so UnitService archive succeeds!
  const archUnit = await h.unitService.archiveUnit(
    makeCtx(pA, 'tenant-alpha', 'idem-arch-unit-ok'),
    cartonUnit.id,
    { expectedVersion: 1, reason: 'No active references left' },
  );
  assert.equal(archUnit.lifecycleStatus, TaxonomyLifecycleStatus.Archived);
});

test('packaging: immutable PackagingConversionSnapshot captures and reconstructs deterministically after update/archive', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const { product, pcs, cartonUnit } = await seedStandardTenant(h, 'tenant-alpha', pA);

  const pkg = await h.packagingService.createPackaging(
    makeCtx(pA, 'tenant-alpha', 'idem-snap-pkg'),
    {
      productId: product.id,
      code: 'CTN-36',
      nameEn: 'Carton 36',
      nameUr: 'کارٹن 36',
      unitId: cartonUnit.id,
      baseUnitId: pcs.id,
      baseQtyPerPackage: { numerator: '36', denominator: '1' },
    },
  );

  const snap: PackagingConversionSnapshot = await h.packagingService.capturePackagingSnapshot(
    makeCtx(pA, 'tenant-alpha'),
    pkg.id,
  );
  assert.equal(snap.snapshotSchemaVersion, 1);
  assert.equal(Object.isFrozen(snap), true);
  assert.equal(Object.isFrozen(snap.baseQtyPerPackage), true);
  assert.equal(snap.packagingCode, 'CTN-36');
  assert.deepEqual(snap.baseQtyPerPackage, { numerator: '36', denominator: '1' });

  // JSON round-trip safe
  const roundTripped = JSON.parse(JSON.stringify(snap)) as PackagingConversionSnapshot;

  // Update metadata and archive the original packaging
  await h.packagingService.updatePackaging(makeCtx(pA, 'tenant-alpha', 'idem-snap-upd'), pkg.id, {
    expectedVersion: 1,
    nameEn: 'Carton 36 Renamed',
  });
  await h.packagingService.archivePackaging(makeCtx(pA, 'tenant-alpha', 'idem-snap-arch'), pkg.id, {
    expectedVersion: 2,
    reason: 'Replaced by new case pack',
  });

  // Pure reconstruction from historical JSON snapshot works with zero repo calls
  const reconstructedToBase = convertFromPackagingSnapshot(roundTripped, {
    direction: 'to_base',
    quantityDecimal: '4',
  });
  assert.equal(reconstructedToBase.outputDecimal, '144.000');
  assert.equal(reconstructedToBase.packagingVersion, 1);

  const reconstructedFromBase = convertFromPackagingSnapshot(roundTripped, {
    direction: 'from_base',
    quantityDecimal: '90',
  });
  assert.equal(reconstructedFromBase.outputDecimal, '2.500');

  // Snapshot capture also works on archived packaging itself (for audit inspection)
  const archivedSnap = await h.packagingService.capturePackagingSnapshot(
    makeCtx(pA, 'tenant-alpha'),
    pkg.id,
  );
  assert.equal(archivedSnap.packagingLifecycleStatus, TaxonomyLifecycleStatus.Archived);
  assert.equal(archivedSnap.packagingVersion, 3);
  assert.deepEqual(archivedSnap.baseQtyPerPackage, { numerator: '36', denominator: '1' });

  // Invalid schema version rejected
  assert.throws(
    () =>
      convertFromPackagingSnapshot(
        { ...roundTripped, snapshotSchemaVersion: 99 as unknown as 1 },
        { direction: 'to_base', quantityDecimal: '1' },
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );
});

test('packaging: idempotency replay/conflict, concurrent duplicate attempts, partial failures, and RBAC/AI guards', async () => {
  const h = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const { product, pcs, cartonUnit } = await seedStandardTenant(h, 'tenant-alpha', pA);

  const baseInput = {
    productId: product.id,
    code: 'CTN-12',
    nameEn: 'Carton 12',
    nameUr: 'کارٹن 12',
    unitId: cartonUnit.id,
    baseUnitId: pcs.id,
    baseQtyPerPackage: { numerator: '12', denominator: '1' },
  };

  // Concurrent identical idempotency key calls resolve to the single created record
  const [r1, r2] = await Promise.all([
    h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-conc-same'), baseInput),
    h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-conc-same'), {
      baseQtyPerPackage: { denominator: '1', numerator: '12' },
      baseUnitId: pcs.id,
      unitId: cartonUnit.id,
      nameUr: 'کارٹن 12',
      nameEn: 'Carton 12',
      code: 'CTN-12',
      productId: product.id,
    }),
  ]);
  assert.equal(r1.id, r2.id);
  assert.equal(h.published.length, 1);

  // Reusing same idempotency key with different payload -> IDEMPOTENCY_KEY_CONFLICT
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-conc-same'), {
        ...baseInput,
        nameEn: 'Modified Name',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.IdempotencyConflict),
  );

  // Concurrent duplicate code with DIFFERENT idempotency keys: exactly one wins, one fails DUPLICATE_CODE
  const race = await Promise.allSettled([
    h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-race-1'), {
      ...baseInput,
      code: 'RACE-PK',
    }),
    h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-race-2'), {
      ...baseInput,
      code: 'race-pk',
    }),
  ]);
  const fulfilled = race.filter((r) => r.status === 'fulfilled');
  const rejected = race.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assertTaxonomyError(rejected[0].reason, TaxonomyErrorCode.DuplicateCode);

  // Partial failure: eventBus.publish throws after write -> persisted, NOT cached in idempotency store
  const failingBus = new DomainEventBus();
  failingBus.register({
    consumerDomain: DomainId.ControlReliability,
    eventType: TAXONOMY_EVENT_TYPES.PACKAGING_CREATED,
    handle: () => {
      throw new Error('simulated event bus failure');
    },
  });
  const failingService = new PackagingService({
    repository: h.packagingRepo,
    productRepository: h.productRepo,
    unitRepository: h.unitRepo,
    eventBus: failingBus,
  });
  await assert.rejects(
    () =>
      failingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-partial-evt'), {
        ...baseInput,
        code: 'PARTIAL-EVT',
      }),
    /simulated event bus failure/,
  );
  const persistedPartial = await h.packagingRepo.getByProductAndCode(
    'tenant-alpha',
    product.id,
    'PARTIAL-EVT',
  );
  assert.ok(persistedPartial, 'Repository write remained persisted on non-atomic event failure');
  // Replaying same key hits DUPLICATE_CODE because failed mutation was NOT cached as completed
  await assert.rejects(
    () =>
      failingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-partial-evt'), {
        ...baseInput,
        code: 'PARTIAL-EVT',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateCode),
  );

  // Partial failure: appendHistory throws -> persisted, NOT cached
  const origAppend = h.packagingRepo.appendHistory.bind(h.packagingRepo);
  h.packagingRepo.appendHistory = async () => {
    throw new Error('simulated history failure');
  };
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', 'idem-partial-hist'), {
        ...baseInput,
        code: 'PARTIAL-HIST',
      }),
    /simulated history failure/,
  );
  h.packagingRepo.appendHistory = origAppend;
  const persistedHistPartial = await h.packagingRepo.getByProductAndCode(
    'tenant-alpha',
    product.id,
    'PARTIAL-HIST',
  );
  assert.ok(persistedHistPartial);

  // AI agent mutation strictly denied; human read-only denied; missing idempotencyKey denied
  const aiPrincipal = makePrincipal('tenant-alpha', 'ai-agent-1', {
    actorKind: ActorKind.AiAgent,
  });
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(aiPrincipal, 'tenant-alpha', 'idem-ai'), {
        ...baseInput,
        code: 'AI-NO',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );
  const readOnly = makePrincipal('tenant-alpha', 'reader-1', {
    permissions: [CATALOGUE_PERMISSIONS.READ],
  });
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(readOnly, 'tenant-alpha', 'idem-ro'), {
        ...baseInput,
        code: 'RO-NO',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );
  await assert.rejects(
    () =>
      h.packagingService.createPackaging(makeCtx(pA, 'tenant-alpha', undefined), {
        ...baseInput,
        code: 'NO-IDEM',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );
});
