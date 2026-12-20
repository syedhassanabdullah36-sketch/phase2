import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertDimensionCompatible,
  assertNoHierarchyCycle,
  BarcodeSymbology,
  computeGtinCheckDigit,
  convertQuantityBetweenUnits,
  convertQuantityExact,
  DomainId,
  gcdBigInt,
  invertRational,
  multiplyRationals,
  normalizeBarcodeValue,
  normalizePositiveRational,
  parsePositiveRational,
  parseScaledQuantity,
  RoundingMode,
  scaledQuantityToString,
  serializeRational,
  TAXONOMY_EVENT_TYPES,
  TaxonomyError,
  TaxonomyErrorCode,
  UnitDimension,
  validateBarcodeCreateInput,
  validateBarcodeFormat,
  validateCategoryCreateInput,
  validateGtinCheckDigit,
  validateNoHierarchyCycle,
  validatePackagingCreateInput,
  validateUnitConversionCreateInput,
  validateUnitCreateInput,
} from '../src/shared/index.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';

function assertTaxonomyError(err: unknown, expectedCode: TaxonomyErrorCode): boolean {
  assert.ok(err instanceof TaxonomyError, `Expected TaxonomyError, got: ${String(err)}`);
  assert.equal(err.code, expectedCode);
  return true;
}

test('taxonomy rational: normalizes with GCD, preserves BigInt beyond safe integer, and serializes as decimal strings', () => {
  assert.equal(gcdBigInt(24n, 36n), 12n);
  assert.equal(gcdBigInt(-24n, 36n), 12n);
  assert.equal(gcdBigInt(0n, 7n), 7n);

  const reduced = normalizePositiveRational(24n, 36n);
  assert.deepEqual(reduced, { numerator: 2n, denominator: 3n });

  const hugeNumerator = 90071992547409931234567890n;
  const hugeDenominator = 30023997515803310411522630n;
  const hugeReduced = normalizePositiveRational(hugeNumerator, hugeDenominator);
  assert.deepEqual(hugeReduced, { numerator: 3n, denominator: 1n });

  const serialized = serializeRational({
    numerator: 9007199254740993n,
    denominator: 2n,
  });
  assert.deepEqual(serialized, {
    numerator: '9007199254740993',
    denominator: '2',
  });

  // Safe JSON round-trip with zero precision loss
  const json = JSON.stringify(serialized);
  const parsed = parsePositiveRational(JSON.parse(json));
  assert.equal(parsed.numerator, 9007199254740993n);
  assert.equal(parsed.denominator, 2n);

  const product = multiplyRationals(
    { numerator: 2n, denominator: 3n },
    { numerator: 9n, denominator: 4n },
  );
  assert.deepEqual(product, { numerator: 3n, denominator: 2n });
  assert.deepEqual(invertRational(product), { numerator: 2n, denominator: 3n });

  // Reject zero, negative, float, scientific notation, whitespace, non-string
  assert.throws(
    () => normalizePositiveRational(0n, 1n),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );
  assert.throws(
    () => normalizePositiveRational(1n, 0n),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );
  assert.throws(
    () => normalizePositiveRational(-2n, 3n),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );
  assert.throws(
    () => parsePositiveRational({ numerator: '1.5', denominator: '1' }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );
  assert.throws(
    () => parsePositiveRational({ numerator: '1e3', denominator: '1' }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );
  assert.throws(
    () => parsePositiveRational({ numerator: '0', denominator: '1' }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );
  assert.throws(
    () => parsePositiveRational({ numerator: 12, denominator: 1 }),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );
});

test('taxonomy conversion: exact ScaledQuantity arithmetic with deterministic rounding boundaries', () => {
  // 2.500 kg -> 2500.000 g
  const kg = parseScaledQuantity('2.500');
  const grams = convertQuantityExact(kg, { numerator: 1000n, denominator: 1n });
  assert.equal(scaledQuantityToString(grams), '2500.000');

  // Exact repeating fraction: 1.000 * 1/3 -> 0.333 (all modes for positive 333.333...)
  const one = parseScaledQuantity('1.000');
  const oneThird = normalizePositiveRational(1n, 3n);
  assert.equal(scaledQuantityToString(convertQuantityExact(one, oneThird, RoundingMode.HalfUp)), '0.333');
  assert.equal(scaledQuantityToString(convertQuantityExact(one, oneThird, RoundingMode.Floor)), '0.333');
  assert.equal(scaledQuantityToString(convertQuantityExact(one, oneThird, RoundingMode.Trunc)), '0.333');

  // Exact half-tie boundary: 0.001 * 1/2 = 0.5 scaled unit
  const minUnit = parseScaledQuantity('0.001');
  const half = normalizePositiveRational(1n, 2n);
  assert.equal(convertQuantityExact(minUnit, half, RoundingMode.HalfUp), 1n);
  assert.equal(convertQuantityExact(minUnit, half, RoundingMode.Floor), 0n);
  assert.equal(convertQuantityExact(minUnit, half, RoundingMode.Trunc), 0n);

  // Negative half-tie boundary: -0.001 * 1/2 = -0.5 scaled unit (symmetric HALF_UP away from zero)
  const negMinUnit = parseScaledQuantity('-0.001');
  assert.equal(convertQuantityExact(negMinUnit, half, RoundingMode.HalfUp), -1n);
  assert.equal(convertQuantityExact(negMinUnit, half, RoundingMode.Floor), -1n);
  assert.equal(convertQuantityExact(negMinUnit, half, RoundingMode.Trunc), 0n);

  // Negative non-tie: -0.001 * 1/3 = -0.333...
  assert.equal(convertQuantityExact(negMinUnit, oneThird, RoundingMode.HalfUp), 0n);
  assert.equal(convertQuantityExact(negMinUnit, oneThird, RoundingMode.Floor), -1n);
  assert.equal(convertQuantityExact(negMinUnit, oneThird, RoundingMode.Trunc), 0n);

  // Zero preserves zero
  assert.equal(convertQuantityExact(parseScaledQuantity('0'), oneThird), 0n);
});

test('taxonomy dimensions: allows matching dimensions and rejects incompatible conversions', () => {
  assert.doesNotThrow(() => assertDimensionCompatible(UnitDimension.Mass, UnitDimension.Mass));

  const converted = convertQuantityBetweenUnits(
    parseScaledQuantity('1.250'),
    UnitDimension.Volume,
    UnitDimension.Volume,
    { numerator: 1000n, denominator: 1n },
  );
  assert.equal(scaledQuantityToString(converted), '1250.000');

  assert.throws(
    () =>
      convertQuantityBetweenUnits(
        parseScaledQuantity('1.000'),
        UnitDimension.Mass,
        UnitDimension.Volume,
        { numerator: 1000n, denominator: 1n },
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.DimensionMismatch),
  );

  assert.throws(
    () => assertDimensionCompatible('temperature' as UnitDimension, UnitDimension.Mass),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );
});

test('taxonomy hierarchy: detects self-reference, direct/indirect cycles, corrupted loops, and max depth', () => {
  const parents = new Map<string, string | null>([
    ['root', null],
    ['child', 'root'],
    ['grandchild', 'child'],
  ]);
  const lookup = (id: string) => parents.get(id) ?? null;

  assert.deepEqual(validateNoHierarchyCycle('root', null, lookup), { valid: true, depth: 0 });
  assert.deepEqual(validateNoHierarchyCycle('new-node', 'grandchild', lookup), {
    valid: true,
    depth: 3,
  });

  // Self-reference
  const selfRes = validateNoHierarchyCycle('child', 'child', lookup);
  assert.equal(selfRes.valid, false);
  if (!selfRes.valid) {
    assert.equal(selfRes.reason, 'self_reference');
  }
  assert.throws(
    () => assertNoHierarchyCycle('child', 'child', lookup),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.HierarchyCycle),
  );

  // Direct 2-node cycle: root -> child (when child -> root)
  const directCycle = validateNoHierarchyCycle('root', 'child', lookup);
  assert.equal(directCycle.valid, false);
  if (!directCycle.valid) {
    assert.equal(directCycle.reason, 'cycle_detected');
  }

  // Indirect 3-node cycle: root -> grandchild
  assert.throws(
    () => assertNoHierarchyCycle('root', 'grandchild', lookup),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.HierarchyCycle),
  );

  // Pre-existing corrupted ancestor loop terminates safely
  const corrupted = new Map<string, string | null>([
    ['a', 'b'],
    ['b', 'a'],
  ]);
  const loopRes = validateNoHierarchyCycle<string>('new', 'a', (id) => corrupted.get(id) ?? null, 10);
  assert.equal(loopRes.valid, false);
  if (!loopRes.valid) {
    assert.equal(loopRes.reason, 'cycle_detected');
  }

  // Max depth enforcement
  assert.throws(
    () => assertNoHierarchyCycle('too-deep', 'grandchild', lookup, 2),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.MaxDepthExceeded),
  );
});

test('taxonomy barcodes: validates GS1 GTIN check digits, preserves leading zeros, and normalizes formats', () => {
  // Known valid GS1 examples across all 4 GTIN symbologies
  assert.equal(computeGtinCheckDigit('9638507'), '4');
  assert.equal(computeGtinCheckDigit('400638133393'), '1');
  assert.equal(computeGtinCheckDigit('03600029145'), '2');
  assert.equal(computeGtinCheckDigit('1001234567890'), '2');

  assert.equal(validateGtinCheckDigit('96385074', BarcodeSymbology.Ean8), true);
  assert.equal(validateGtinCheckDigit('4006381333931', BarcodeSymbology.Ean13), true);
  assert.equal(validateGtinCheckDigit('036000291452', BarcodeSymbology.UpcA), true);
  assert.equal(validateGtinCheckDigit('10012345678902', BarcodeSymbology.Itf14), true);

  // Leading-zero preservation
  const ean13LeadingZeroPayload = '000012345678';
  const ean13LeadingZero = `${ean13LeadingZeroPayload}${computeGtinCheckDigit(ean13LeadingZeroPayload)}`;
  const validatedEan13 = validateBarcodeFormat(`  ${ean13LeadingZero}  `, BarcodeSymbology.Ean13);
  assert.equal(validatedEan13.value, ean13LeadingZero);
  assert.equal(validatedEan13.value.startsWith('0000'), true);
  assert.equal(validatedEan13.value.length, 13);
  assert.equal(validatedEan13.checkDigitVerified, true);

  const upcLeadingZero = validateBarcodeFormat('036000291452', BarcodeSymbology.UpcA);
  assert.equal(upcLeadingZero.value, '036000291452');
  assert.equal(upcLeadingZero.value.startsWith('0'), true);

  // Corrupted check digit rejected with INVALID_CHECK_DIGIT
  assert.throws(
    () => validateBarcodeFormat('4006381333932', BarcodeSymbology.Ean13),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidCheckDigit),
  );
  assert.throws(
    () => validateBarcodeFormat('96385075', BarcodeSymbology.Ean8),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidCheckDigit),
  );
  assert.throws(
    () => validateBarcodeFormat('036000291459', BarcodeSymbology.UpcA),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidCheckDigit),
  );
  assert.throws(
    () => validateBarcodeFormat('10012345678903', BarcodeSymbology.Itf14),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidCheckDigit),
  );

  // Length, non-digit, and control-char rejections
  assert.throws(
    () => normalizeBarcodeValue('12345', BarcodeSymbology.Ean8),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidBarcodeFormat),
  );
  assert.throws(
    () => normalizeBarcodeValue('400638133393A', BarcodeSymbology.Ean13),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidBarcodeFormat),
  );
  assert.throws(
    () => normalizeBarcodeValue('4006381\n333931', BarcodeSymbology.Ean13),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidBarcodeFormat),
  );

  // Non-GTIN symbologies preserve format without claiming check-digit verification
  const code128 = validateBarcodeFormat('  SKU-001-ABC  ', BarcodeSymbology.Code128);
  assert.equal(code128.value, 'SKU-001-ABC');
  assert.equal(code128.checkDigitVerified, false);

  const gs1 = validateBarcodeFormat('(01)04006381333931', BarcodeSymbology.Gs1_128);
  assert.equal(gs1.value, '(01)04006381333931');
  assert.equal(gs1.checkDigitVerified, false);

  const internal = validateBarcodeFormat('  00int_abc-01 ', BarcodeSymbology.Internal);
  assert.equal(internal.value, '00INT_ABC-01');
  assert.equal(internal.checkDigitVerified, false);
});

test('taxonomy validators: enforce tenant match, bilingual names, direct base-unit packaging, and weight bounds', () => {
  const cat = validateCategoryCreateInput(
    {
      code: '  hot drinks ',
      nameEn: 'Hot Drinks',
      nameUr: 'گرم مشروبات',
      parentId: 'cat-beverages',
    },
    'tenant-alpha',
  );
  assert.equal(cat.code, 'HOT-DRINKS');

  assert.throws(
    () =>
      validateCategoryCreateInput(
        { tenantId: 'tenant-beta', code: 'TEA', nameEn: 'Tea', nameUr: 'چائے' },
        'tenant-alpha',
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.TenantMismatch),
  );

  const unit = validateUnitCreateInput(
    {
      code: 'kg',
      symbol: 'kg',
      nameEn: 'Kilogram',
      nameUr: 'کلوگرام',
      dimension: UnitDimension.Mass,
      isBaseUnit: true,
      precisionDecimals: 3,
    },
    'tenant-alpha',
  );
  assert.equal(unit.code, 'KG');

  const conv = validateUnitConversionCreateInput(
    {
      fromUnitId: 'unit-kg',
      toUnitId: 'unit-g',
      dimension: UnitDimension.Mass,
      factor: { numerator: '2000', denominator: '2' },
      effectiveFrom: '2026-12-20T00:00:00.000Z',
    },
    'tenant-alpha',
  );
  assert.deepEqual(conv.factor, { numerator: '1000', denominator: '1' });

  // Same source and target unit rejected
  assert.throws(
    () =>
      validateUnitConversionCreateInput(
        {
          fromUnitId: 'unit-kg',
          toUnitId: 'unit-kg',
          dimension: UnitDimension.Mass,
          factor: { numerator: '1', denominator: '1' },
          effectiveFrom: '2026-12-20T00:00:00.000Z',
        },
        'tenant-alpha',
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.InvalidConversionFactor),
  );

  const pkg = validatePackagingCreateInput(
    {
      productId: 'prod-1',
      code: ' master carton ',
      nameEn: 'Master Carton (24)',
      nameUr: 'ماسٹر کارٹن 24',
      unitId: 'unit-ctn',
      baseUnitId: 'unit-pcs',
      baseQtyPerPackage: { numerator: '48', denominator: '2' },
      parentPackagingId: null,
      grossWeightGrams: '6200',
      netWeightGrams: '5800',
      isDefaultSales: true,
    },
    'tenant-alpha',
  );
  assert.equal(pkg.code, 'MASTER-CARTON');
  assert.deepEqual(pkg.baseQtyPerPackage, { numerator: '24', denominator: '1' });

  // netWeightGrams > grossWeightGrams rejected
  assert.throws(
    () =>
      validatePackagingCreateInput(
        {
          productId: 'prod-1',
          code: 'BOX',
          nameEn: 'Box',
          nameUr: 'ڈبہ',
          unitId: 'unit-box',
          baseUnitId: 'unit-pcs',
          baseQtyPerPackage: { numerator: '12', denominator: '1' },
          grossWeightGrams: '500',
          netWeightGrams: '600',
        },
        'tenant-alpha',
      ),
    (err) => assertTaxonomyError(err, TaxonomyErrorCode.ValidationError),
  );

  const barcode = validateBarcodeCreateInput(
    {
      productId: 'prod-1',
      packagingId: 'pkg-1',
      symbology: BarcodeSymbology.Ean13,
      value: '4006381333931',
      isPrimary: true,
    },
    'tenant-alpha',
  );
  assert.equal(barcode.checkDigitVerified, true);
  assert.equal(barcode.value, '4006381333931');
});

test('eventBus regression: dispatches distinct event types sharing one idempotencyKey and prevents delimiter collisions', async () => {
  const bus = new DomainEventBus();
  const seen: string[] = [];

  for (const eventType of [
    TAXONOMY_EVENT_TYPES.PACKAGING_CREATED,
    TAXONOMY_EVENT_TYPES.BARCODE_REGISTERED,
  ]) {
    bus.register({
      consumerDomain: DomainId.ControlReliability,
      eventType,
      handle: (evt) => {
        seen.push(`${evt.tenantId}|${evt.eventType}|${evt.idempotencyKey}`);
      },
    });
  }

  const base = {
    schemaVersion: 1,
    sourceDomain: DomainId.CoreDistribution,
    actorId: 'user-1',
    occurredAt: '2026-12-20T00:00:00.000Z',
    correlationId: 'corr-1',
    payload: {},
  };

  // Same tenant + same idempotencyKey, DISTINCT eventTypes -> both dispatched
  const r1 = await bus.publish({
    ...base,
    eventId: 'e1',
    tenantId: 'tenant-a',
    eventType: TAXONOMY_EVENT_TYPES.PACKAGING_CREATED,
    idempotencyKey: 'req-1',
  });
  const r2 = await bus.publish({
    ...base,
    eventId: 'e2',
    tenantId: 'tenant-a',
    eventType: TAXONOMY_EVENT_TYPES.BARCODE_REGISTERED,
    idempotencyKey: 'req-1',
  });
  // Exact duplicate -> deduplicated
  const r3 = await bus.publish({
    ...base,
    eventId: 'e3',
    tenantId: 'tenant-a',
    eventType: TAXONOMY_EVENT_TYPES.BARCODE_REGISTERED,
    idempotencyKey: 'req-1',
  });

  // Delimiter collision check with colons inside tenantId/idempotencyKey
  const r4 = await bus.publish({
    ...base,
    eventId: 'e4',
    tenantId: 'tenant:a',
    eventType: TAXONOMY_EVENT_TYPES.PACKAGING_CREATED,
    idempotencyKey: 'b',
  });
  const r5 = await bus.publish({
    ...base,
    eventId: 'e5',
    tenantId: 'tenant',
    eventType: TAXONOMY_EVENT_TYPES.PACKAGING_CREATED,
    idempotencyKey: 'a:b',
  });

  assert.equal(r1.deduplicated, false);
  assert.equal(r2.deduplicated, false);
  assert.equal(r3.deduplicated, true);
  assert.equal(r4.deduplicated, false);
  assert.equal(r5.deduplicated, false);
  assert.equal(seen.length, 4);
});
