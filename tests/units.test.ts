import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  CATALOGUE_PERMISSIONS,
  DomainId,
  RoundingMode,
  TAXONOMY_EVENT_TYPES,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  UnitDimension,
  type AuthPrincipal,
  type DomainEventEnvelope,
} from '../src/shared/index.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryUnitRepository } from '../server/modules/core-distribution/catalogue/units/inMemoryRepository.ts';
import {
  MAX_RATIONAL_DIGITS,
  UnitService,
  type UnitAuditEventPayload,
  type UnitExecutionContext,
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
  idempotencyKey: string,
  correlationId = 'corr-unit-1',
): UnitExecutionContext {
  return { principal, targetTenantId, correlationId, idempotencyKey };
}

function createHarness(options: { blockArchiveForUnitId?: string } = {}) {
  const repo = new InMemoryUnitRepository();
  const eventBus = new DomainEventBus();
  let seq = 0;
  let tick = Date.parse('2026-12-20T03:00:00.000Z');
  const service = new UnitService({
    repository: repo,
    eventBus,
    clock: () => {
      tick += 1000;
      return new Date(tick);
    },
    idGenerator: () => `u-${++seq}`,
    ...(options.blockArchiveForUnitId
      ? {
          hasActiveReferences: async (_tenant, unitId) => unitId === options.blockArchiveForUnitId,
        }
      : {}),
  });

  const published: DomainEventEnvelope<string, UnitAuditEventPayload>[] = [];
  for (const eventType of [
    TAXONOMY_EVENT_TYPES.UNIT_CREATED,
    TAXONOMY_EVENT_TYPES.UNIT_UPDATED,
    TAXONOMY_EVENT_TYPES.UNIT_DEACTIVATED,
    TAXONOMY_EVENT_TYPES.UNIT_CONVERSION_CREATED,
    TAXONOMY_EVENT_TYPES.UNIT_CONVERSION_DEACTIVATED,
  ]) {
    eventBus.register<UnitAuditEventPayload>({
      consumerDomain: DomainId.ControlReliability,
      eventType,
      handle: (evt) => {
        published.push(evt);
      },
    });
  }

  return { repo, eventBus, service, published };
}

function assertTaxonomyError(err: unknown, expectedCode: TaxonomyErrorCode): boolean {
  assert.ok(err instanceof TaxonomyError, `Expected TaxonomyError, got: ${String(err)}`);
  assert.equal(err.code, expectedCode);
  return true;
}

test('units: CRUD, normalized tenant-unique codes, single base unit per dimension, and tenant isolation', async () => {
  const { service, published } = createHarness();
  const pA = makePrincipal('tenant-alpha', 'user-a');
  const pB = makePrincipal('tenant-beta', 'user-b');

  const gram = await service.createUnit(makeCtx(pA, 'tenant-alpha', 'idem-g'), {
    code: '  g ',
    symbol: 'g',
    nameEn: 'Gram',
    nameUr: 'گرام',
    dimension: UnitDimension.Mass,
    isBaseUnit: true,
    precisionDecimals: 3,
  });
  assert.equal(gram.code, 'G');
  assert.equal(gram.isBaseUnit, true);

  // Duplicate normalized code rejected in same tenant
  await assert.rejects(
    () =>
      service.createUnit(makeCtx(pA, 'tenant-alpha', 'idem-g-dup'), {
        code: 'g',
        symbol: 'gr',
        nameEn: 'Duplicate Gram',
        nameUr: 'ڈپلیکیٹ گرام',
        dimension: UnitDimension.Mass,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateCode),
  );

  // Second active base unit for same (tenant, dimension) rejected
  await assert.rejects(
    () =>
      service.createUnit(makeCtx(pA, 'tenant-alpha', 'idem-kg-base'), {
        code: 'KG',
        symbol: 'kg',
        nameEn: 'Kilogram',
        nameUr: 'کلوگرام',
        dimension: UnitDimension.Mass,
        isBaseUnit: true,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.PrimaryConflict),
  );

  // Base unit in DIFFERENT dimension allowed
  const ml = await service.createUnit(makeCtx(pA, 'tenant-alpha', 'idem-ml'), {
    code: 'ML',
    symbol: 'mL',
    nameEn: 'Milliliter',
    nameUr: 'ملی لیٹر',
    dimension: UnitDimension.Volume,
    isBaseUnit: true,
  });
  assert.equal(ml.dimension, UnitDimension.Volume);

  // Same code and base unit allowed in different tenant
  const betaGram = await service.createUnit(makeCtx(pB, 'tenant-beta', 'idem-bg'), {
    code: 'G',
    symbol: 'g',
    nameEn: 'Beta Gram',
    nameUr: 'بیٹا گرام',
    dimension: UnitDimension.Mass,
    isBaseUnit: true,
  });
  assert.notEqual(betaGram.id, gram.id);

  // Cross-tenant read returns NotFound
  await assert.rejects(
    () => service.getUnit(makeCtx(pB, 'tenant-beta', 'idem-xread'), gram.id),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.NotFound),
  );

  // Update mutable fields works; immutable dimension/isBaseUnit rejected
  const updatedGram = await service.updateUnit(makeCtx(pA, 'tenant-alpha', 'idem-upd-g'), gram.id, {
    expectedVersion: 1,
    nameEn: 'Metric Gram',
  });
  assert.equal(updatedGram.version, 2);
  assert.equal(updatedGram.nameEn, 'Metric Gram');

  await assert.rejects(
    () =>
      service.updateUnit(
        makeCtx(pA, 'tenant-alpha', 'idem-immut'),
        gram.id,
        { expectedVersion: 2, isBaseUnit: false } as unknown as Parameters<
          typeof service.updateUnit
        >[2],
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );

  // Supports all 5 dimensions (count, mass, volume, length, area)
  for (const [code, dim] of [
    ['PCS', UnitDimension.Count],
    ['MM', UnitDimension.Length],
    ['SQCM', UnitDimension.Area],
  ] as const) {
    const u = await service.createUnit(makeCtx(pA, 'tenant-alpha', `idem-${code}`), {
      code,
      symbol: code.toLowerCase(),
      nameEn: code,
      nameUr: code,
      dimension: dim,
      isBaseUnit: true,
    });
    assert.equal(u.dimension, dim);
  }

  assert.ok(published.length >= 6);
});

test('units: enforces RBAC, AI mutation denial, and non-destructive archive blockers', async () => {
  const { service } = createHarness();
  const mgr = makePrincipal('tenant-alpha', 'mgr');
  const reader = makePrincipal('tenant-alpha', 'reader', {
    permissions: [CATALOGUE_PERMISSIONS.READ],
  });
  const ai = makePrincipal('tenant-alpha', 'ai-agent', {
    actorKind: ActorKind.AiAgent,
  });

  await assert.rejects(
    () =>
      service.createUnit(makeCtx(reader, 'tenant-alpha', 'idem-ro'), {
        code: 'PCS',
        symbol: 'pc',
        nameEn: 'Piece',
        nameUr: 'عدد',
        dimension: UnitDimension.Count,
        isBaseUnit: true,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  await assert.rejects(
    () =>
      service.createUnit(makeCtx(ai, 'tenant-alpha', 'idem-ai'), {
        code: 'PCS',
        symbol: 'pc',
        nameEn: 'Piece',
        nameUr: 'عدد',
        dimension: UnitDimension.Count,
        isBaseUnit: true,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  const gram = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-g'), {
    code: 'G',
    symbol: 'g',
    nameEn: 'Gram',
    nameUr: 'گرام',
    dimension: UnitDimension.Mass,
    isBaseUnit: true,
  });
  const kg = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-kg'), {
    code: 'KG',
    symbol: 'kg',
    nameEn: 'Kilogram',
    nameUr: 'کلوگرام',
    dimension: UnitDimension.Mass,
  });
  const conv = await service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-conv'), {
    fromUnitId: kg.id,
    toUnitId: gram.id,
    dimension: UnitDimension.Mass,
    factor: { numerator: '1000', denominator: '1' },
    effectiveFrom: '2026-12-20T00:00:00.000Z',
  });

  // Cannot archive base unit or non-base unit while active conversion references it
  await assert.rejects(
    () =>
      service.archiveUnit(makeCtx(mgr, 'tenant-alpha', 'idem-arch-g'), gram.id, {
        expectedVersion: 1,
        reason: 'Still used',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );
  await assert.rejects(
    () =>
      service.archiveUnit(makeCtx(mgr, 'tenant-alpha', 'idem-arch-kg'), kg.id, {
        expectedVersion: 1,
        reason: 'Still used',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );

  // Archive conversion first, then archive unused unit succeeds
  await service.archiveConversion(makeCtx(mgr, 'tenant-alpha', 'idem-arch-c'), conv.id, {
    expectedVersion: 1,
    reason: 'Retiring conversion',
  });
  const archivedKg = await service.archiveUnit(makeCtx(mgr, 'tenant-alpha', 'idem-arch-kg2'), kg.id, {
    expectedVersion: 1,
    reason: 'No active conversions left',
  });
  assert.equal(archivedKg.lifecycleStatus, TaxonomyLifecycleStatus.Archived);

  // External active reference checker blocks archive
  const refHarness = createHarness({ blockArchiveForUnitId: 'u-1' });
  const refUnit = await refHarness.service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-ref'), {
    code: 'PCS',
    symbol: 'pc',
    nameEn: 'Piece',
    nameUr: 'عدد',
    dimension: UnitDimension.Count,
    isBaseUnit: true,
  });
  await assert.rejects(
    () =>
      refHarness.service.archiveUnit(makeCtx(mgr, 'tenant-alpha', 'idem-ref-arch'), refUnit.id, {
        expectedVersion: 1,
        reason: 'Referenced externally',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.LifecycleBlocked),
  );
});

test('conversions: enforces star topology, rejects duplicates/cycles/mismatches/invalid factors, and supports exact forward/inverse math with single rounding', async () => {
  const { service } = createHarness();
  const mgr = makePrincipal('tenant-alpha', 'mgr');

  const g = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-g'), {
    code: 'G',
    symbol: 'g',
    nameEn: 'Gram',
    nameUr: 'گرام',
    dimension: UnitDimension.Mass,
    isBaseUnit: true,
  });
  const kg = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-kg'), {
    code: 'KG',
    symbol: 'kg',
    nameEn: 'Kilogram',
    nameUr: 'کلوگرام',
    dimension: UnitDimension.Mass,
  });
  const box = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-box'), {
    code: 'BOX-300G',
    symbol: 'bx',
    nameEn: 'Box 300g',
    nameUr: 'ڈبہ 300 گرام',
    dimension: UnitDimension.Mass,
  });
  const thirdUnit = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-third'), {
    code: 'THIRD',
    symbol: 'th',
    nameEn: 'Third Gram',
    nameUr: 'تہائی گرام',
    dimension: UnitDimension.Mass,
  });
  const ml = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-ml'), {
    code: 'ML',
    symbol: 'mL',
    nameEn: 'Milliliter',
    nameUr: 'ملی لیٹر',
    dimension: UnitDimension.Volume,
    isBaseUnit: true,
  });

  // Cross-dimension conversion rejected
  await assert.rejects(
    () =>
      service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-dim'), {
        fromUnitId: kg.id,
        toUnitId: ml.id,
        dimension: UnitDimension.Mass,
        factor: { numerator: '1000', denominator: '1' },
        effectiveFrom: '2026-12-20T00:00:00.000Z',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DimensionMismatch),
  );

  // Unrestricted unit-to-unit edge (non-base target) rejected
  await assert.rejects(
    () =>
      service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-graph'), {
        fromUnitId: box.id,
        toUnitId: kg.id,
        dimension: UnitDimension.Mass,
        factor: { numerator: '3', denominator: '10' },
        effectiveFrom: '2026-12-20T00:00:00.000Z',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );

  // Outgoing conversion from base unit rejected (prevents cycles)
  await assert.rejects(
    () =>
      service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-base-out'), {
        fromUnitId: g.id,
        toUnitId: kg.id,
        dimension: UnitDimension.Mass,
        factor: { numerator: '1', denominator: '1000' },
        effectiveFrom: '2026-12-20T00:00:00.000Z',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );

  // Oversized rational rejected loudly without silent truncation
  await assert.rejects(
    () =>
      service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-huge'), {
        fromUnitId: kg.id,
        toUnitId: g.id,
        dimension: UnitDimension.Mass,
        factor: { numerator: '9'.repeat(MAX_RATIONAL_DIGITS + 1), denominator: '1' },
        effectiveFrom: '2026-12-20T00:00:00.000Z',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );

  // Register valid GCD-normalized direct-to-base conversions
  const kgToG = await service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-kgg'), {
    fromUnitId: kg.id,
    toUnitId: g.id,
    dimension: UnitDimension.Mass,
    factor: { numerator: '2000', denominator: '2' },
    effectiveFrom: '2026-12-20T00:00:00.000Z',
  });
  assert.deepEqual(kgToG.factor, { numerator: '1000', denominator: '1' });

  // Duplicate active conversion rejected
  await assert.rejects(
    () =>
      service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-kgg-dup'), {
        fromUnitId: kg.id,
        toUnitId: g.id,
        dimension: UnitDimension.Mass,
        factor: { numerator: '1000', denominator: '1' },
        effectiveFrom: '2026-12-20T00:00:00.000Z',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.PrimaryConflict),
  );

  await service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-boxg'), {
    fromUnitId: box.id,
    toUnitId: g.id,
    dimension: UnitDimension.Mass,
    factor: { numerator: '300', denominator: '1' },
    effectiveFrom: '2026-12-20T00:00:00.000Z',
  });

  await service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-thirdg'), {
    fromUnitId: thirdUnit.id,
    toUnitId: g.id,
    dimension: UnitDimension.Mass,
    factor: { numerator: '1', denominator: '3' },
    effectiveFrom: '2026-12-20T00:00:00.000Z',
  });

  // Forward: 2.500 kg -> 2500.000 g
  const fwd = await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'idem-r1'), {
    fromUnitId: kg.id,
    toUnitId: g.id,
    quantityDecimal: '2.500',
  });
  assert.equal(fwd.outputDecimal, '2500.000');
  assert.equal(fwd.outputQuantity, '2500000');
  assert.equal(fwd.appliedConversions.length, 1);

  // Inverse: 2500.000 g -> 2.500 kg
  const inv = await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'idem-r2'), {
    fromUnitId: g.id,
    toUnitId: kg.id,
    quantityDecimal: '2500.000',
  });
  assert.equal(inv.outputDecimal, '2.500');
  assert.deepEqual(inv.combinedFactor, { numerator: '1', denominator: '1000' });

  // Multi-hop composed at FULL rational precision via base unit:
  // 1.000 KG -> 3.333 BOX-300G (1000/300 = 10/3)
  const kgToBox = await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'idem-r3'), {
    fromUnitId: kg.id,
    toUnitId: box.id,
    quantityDecimal: '1.000',
    roundingMode: RoundingMode.HalfUp,
  });
  assert.equal(kgToBox.outputDecimal, '3.333');
  assert.deepEqual(kgToBox.combinedFactor, { numerator: '10', denominator: '3' });
  assert.equal(kgToBox.appliedConversions.length, 2);

  // Single-rounding proof: 3.000 THIRD -> 1.000 G (no intermediate 0.333 rounding error!)
  const threeThirds = await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'idem-r4'), {
    fromUnitId: thirdUnit.id,
    toUnitId: g.id,
    quantityDecimal: '3.000',
  });
  assert.equal(threeThirds.outputDecimal, '1.000');

  // Rounding modes on exact tie boundary: 0.001 g -> kg (0.000001) & 1.000 g * 1/2
  const halfUnit = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-half'), {
    code: 'HALF-G',
    symbol: 'hg',
    nameEn: 'Half Gram',
    nameUr: 'آدھا گرام',
    dimension: UnitDimension.Mass,
  });
  await service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-halfg'), {
    fromUnitId: halfUnit.id,
    toUnitId: g.id,
    dimension: UnitDimension.Mass,
    factor: { numerator: '1', denominator: '2' },
    effectiveFrom: '2026-12-20T00:00:00.000Z',
  });

  // Positive tie: 0.001 HALF-G -> 0.0005 G
  assert.equal(
    (
      await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'r-p-hu'), {
        fromUnitId: halfUnit.id,
        toUnitId: g.id,
        quantityDecimal: '0.001',
        roundingMode: RoundingMode.HalfUp,
      })
    ).outputQuantity,
    '1',
  );
  assert.equal(
    (
      await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'r-p-fl'), {
        fromUnitId: halfUnit.id,
        toUnitId: g.id,
        quantityDecimal: '0.001',
        roundingMode: RoundingMode.Floor,
      })
    ).outputQuantity,
    '0',
  );
  assert.equal(
    (
      await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'r-p-tr'), {
        fromUnitId: halfUnit.id,
        toUnitId: g.id,
        quantityDecimal: '0.001',
        roundingMode: RoundingMode.Trunc,
      })
    ).outputQuantity,
    '0',
  );

  // Negative tie: -0.001 HALF-G -> -0.0005 G
  assert.equal(
    (
      await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'r-n-hu'), {
        fromUnitId: halfUnit.id,
        toUnitId: g.id,
        quantityDecimal: '-0.001',
        roundingMode: RoundingMode.HalfUp,
      })
    ).outputQuantity,
    '-1',
  );
  assert.equal(
    (
      await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'r-n-fl'), {
        fromUnitId: halfUnit.id,
        toUnitId: g.id,
        quantityDecimal: '-0.001',
        roundingMode: RoundingMode.Floor,
      })
    ).outputQuantity,
    '-1',
  );
  assert.equal(
    (
      await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'r-n-tr'), {
        fromUnitId: halfUnit.id,
        toUnitId: g.id,
        quantityDecimal: '-0.001',
        roundingMode: RoundingMode.Trunc,
      })
    ).outputQuantity,
    '0',
  );

  // Large BigInt quantity preserved exactly with zero JS Number precision loss
  const large = await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'r-large'), {
    fromUnitId: kg.id,
    toUnitId: g.id,
    quantityScaled: '9007199254740993123',
  });
  assert.equal(large.outputQuantity, '9007199254740993123000');

  // Dimension mismatch at conversion time rejected
  await assert.rejects(
    () =>
      service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'r-dim'), {
        fromUnitId: kg.id,
        toUnitId: ml.id,
        quantityDecimal: '1.000',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DimensionMismatch),
  );
});

test('conversions: preserves immutable historical snapshot reconstruction, enforces idempotency and partial-failure transparency', async () => {
  const { repo, service, eventBus, published } = createHarness();
  const mgr = makePrincipal('tenant-alpha', 'mgr');

  const pcs = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-pcs'), {
    code: 'PCS',
    symbol: 'pc',
    nameEn: 'Piece',
    nameUr: 'عدد',
    dimension: UnitDimension.Count,
    isBaseUnit: true,
  });
  const pack = await service.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-pack'), {
    code: 'PACK',
    symbol: 'pk',
    nameEn: 'Pack',
    nameUr: 'پیک',
    dimension: UnitDimension.Count,
  });

  // Historical v1 conversion: 1 pack = 10 pcs
  const convV1 = await service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-cv1'), {
    fromUnitId: pack.id,
    toUnitId: pcs.id,
    dimension: UnitDimension.Count,
    factor: { numerator: '10', denominator: '1' },
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  });
  const lockedV1 = await service.lockConversion(makeCtx(mgr, 'tenant-alpha', 'idem-lock'), convV1.id, {
    expectedVersion: 1,
  });
  assert.equal(lockedV1.isLocked, true);
  assert.equal(lockedV1.version, 2);

  // Double lock rejected
  await assert.rejects(
    () =>
      service.lockConversion(makeCtx(mgr, 'tenant-alpha', 'idem-lock2'), convV1.id, {
        expectedVersion: 2,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ConversionLocked),
  );

  const histTx = await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'idem-htx'), {
    fromUnitId: pack.id,
    toUnitId: pcs.id,
    quantityDecimal: '5.000',
  });
  assert.equal(histTx.outputDecimal, '50.000');

  // Retire v1 non-destructively and introduce v2: 1 pack = 12 pcs
  await service.archiveConversion(makeCtx(mgr, 'tenant-alpha', 'idem-arch-v1'), convV1.id, {
    expectedVersion: 2,
    reason: 'Pack size changed to 12 starting 2027',
  });
  await service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-cv2'), {
    fromUnitId: pack.id,
    toUnitId: pcs.id,
    dimension: UnitDimension.Count,
    factor: { numerator: '12', denominator: '1' },
    effectiveFrom: '2027-01-01T00:00:00.000Z',
  });

  // New active conversion uses v2 (5 * 12 = 60)
  const currentTx = await service.convertQuantity(makeCtx(mgr, 'tenant-alpha', 'idem-ctx'), {
    fromUnitId: pack.id,
    toUnitId: pcs.id,
    quantityDecimal: '5.000',
  });
  assert.equal(currentTx.outputDecimal, '60.000');

  // Historical reconstruction using captured v1 ID still yields EXACTLY 50.000!
  const reconstructed = await service.reconstructHistoricalConversion(
    makeCtx(mgr, 'tenant-alpha', 'idem-recon'),
    {
      fromUnitId: pack.id,
      toUnitId: pcs.id,
      quantityDecimal: '5.000',
      conversionIds: histTx.appliedConversions.map((c) => c.id),
    },
  );
  assert.equal(reconstructed.outputDecimal, '50.000');
  assert.equal(reconstructed.appliedConversions[0].id, convV1.id);
  assert.equal(reconstructed.appliedConversions[0].lifecycleStatus, TaxonomyLifecycleStatus.Archived);

  // Idempotency replay & conflict
  const eventsBeforeReplay = published.length;
  const replay = await service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-cv1'), {
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    factor: { denominator: '1', numerator: '10' },
    dimension: UnitDimension.Count,
    toUnitId: pcs.id,
    fromUnitId: pack.id,
  });
  assert.equal(replay.id, convV1.id);
  assert.equal(published.length, eventsBeforeReplay);

  await assert.rejects(
    () =>
      service.createConversion(makeCtx(mgr, 'tenant-alpha', 'idem-cv1'), {
        fromUnitId: pack.id,
        toUnitId: pcs.id,
        dimension: UnitDimension.Count,
        factor: { numerator: '24', denominator: '1' },
        effectiveFrom: '2026-01-01T00:00:00.000Z',
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.IdempotencyConflict),
  );

  // Partial-failure transparency: event publish error leaves non-atomic write persisted & uncached
  const failingBus = new DomainEventBus();
  failingBus.register({
    consumerDomain: DomainId.ControlReliability,
    eventType: TAXONOMY_EVENT_TYPES.UNIT_CREATED,
    handle: () => {
      throw new Error('simulated unit event outage');
    },
  });
  const failingService = new UnitService({ repository: repo, eventBus: failingBus });
  await assert.rejects(
    () =>
      failingService.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-u-fail'), {
        code: 'DOZEN',
        symbol: 'dz',
        nameEn: 'Dozen',
        nameUr: 'درجن',
        dimension: UnitDimension.Count,
      }),
    /simulated unit event outage/,
  );
  assert.ok(await repo.getUnitByCode('tenant-alpha', 'DOZEN'));
  await assert.rejects(
    () =>
      failingService.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-u-fail'), {
        code: 'DOZEN',
        symbol: 'dz',
        nameEn: 'Dozen',
        nameUr: 'درجن',
        dimension: UnitDimension.Count,
      }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DuplicateCode),
  );

  // History write failure propagates loudly
  const failingRepo = new InMemoryUnitRepository();
  failingRepo.appendHistory = async () => {
    throw new Error('simulated unit history failure');
  };
  const failingHistSvc = new UnitService({ repository: failingRepo, eventBus });
  await assert.rejects(
    () =>
      failingHistSvc.createUnit(makeCtx(mgr, 'tenant-alpha', 'idem-uh-fail'), {
        code: 'CTN',
        symbol: 'ctn',
        nameEn: 'Carton',
        nameUr: 'کارٹن',
        dimension: UnitDimension.Count,
      }),
    /simulated unit history failure/,
  );
  assert.ok(await failingRepo.getUnitByCode('tenant-alpha', 'CTN'));
});
