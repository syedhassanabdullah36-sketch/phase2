import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  applyMovementToBalance,
  asInventoryPostingId,
  asInventoryTransactionId,
  asProductId,
  asStockMovementId,
  asUnitId,
  buildInventoryIdempotencyKey,
  buildOpeningStockScopeKey,
  computeOnHandQuantity,
  DEFAULT_NEGATIVE_STOCK_POLICY,
  evaluateGovernanceGuard,
  evaluateInventoryIdempotency,
  formatInventoryQuantityDecimal,
  INVENTORY_EVENT_TYPES,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  MAX_INVENTORY_SCALED_QUANTITY,
  NegativeStockPolicy,
  parseInventoryDecimalQuantity,
  parseInventoryScaledQuantity,
  ProductLifecycleStatus,
  reconcileBalanceFromMovements,
  RoundingMode,
  scaledQuantityFromInteger,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  UnitDimension,
  validateMovementRecord,
  validateMovementSemantics,
  validateOpeningStockEligibility,
  validatePackagingSnapshotForMovement,
  validatePositiveMovementQuantity,
  validateReversalRequest,
  validateStockBalanceRecord,
  validateTransactionRecord,
  validateTransactionWithMovements,
  validateTrustedProductBaseUnit,
  type AuthPrincipal,
  type InventoryPackagingSnapshotRef,
  type InventoryValidationResult,
  type MovementPackagingTrace,
  type StockBalanceRecord,
  type StockMovementRecord,
  type StockTransactionRecord,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import type { PackagingConversionSnapshot } from '../server/modules/core-distribution/catalogue/packaging/service.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const ACTOR_HUMAN = 'user-001';
const PRODUCT_1 = asProductId('prod-001');
const PRODUCT_2 = asProductId('prod-002');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');
const UNIT_BOX = asUnitId('unit-box');
const TX_1 = asInventoryTransactionId('tx-001');
const TX_2 = asInventoryTransactionId('tx-002');
const MV_1 = asStockMovementId('mv-001');
const MV_2 = asStockMovementId('mv-002');
const POST_1 = asInventoryPostingId('post-001');
const TS_1 = '2026-12-19T10:00:00.000Z';
const TS_2 = '2026-12-19T10:05:00.000Z';

function expectFail<T>(result: InventoryValidationResult<T>, expectedCode: InventoryErrorCode): void {
  assert.equal(result.valid, false, `Expected failure (${expectedCode}), got valid=true`);
  if (!result.valid) {
    assert.equal(
      result.code,
      expectedCode,
      `Expected code ${expectedCode}, got ${result.code} (${result.message})`,
    );
  }
}

function makeTx(overrides: Partial<StockTransactionRecord> = {}): StockTransactionRecord {
  return {
    id: TX_1,
    tenantId: TENANT_A,
    transactionType: InventoryTransactionType.Receipt,
    status: InventoryTransactionStatus.Posted,
    referenceType: InventoryReferenceType.Grn,
    referenceId: 'grn-100',
    reason: 'Initial supplier delivery',
    actorId: ACTOR_HUMAN,
    idempotencyKey: 'idem-001',
    correlationId: 'corr-001',
    postingId: POST_1,
    occurredAt: TS_1,
    postedAt: TS_2,
    reversesTransactionId: null,
    reversedByTransactionId: null,
    movementIds: [MV_1],
    ...overrides,
  };
}

function makeMovement(overrides: Partial<StockMovementRecord> = {}): StockMovementRecord {
  return {
    id: MV_1,
    tenantId: TENANT_A,
    transactionId: TX_1,
    sequence: '1',
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    movementType: StockMovementType.Receipt,
    direction: StockMovementDirection.In,
    quantity: '5000',
    bucket: StockBucket.Available,
    balanceBefore: '0',
    balanceAfter: '5000',
    packagingTrace: null,
    reversesMovementId: null,
    reason: 'Initial supplier delivery',
    referenceType: InventoryReferenceType.Grn,
    referenceId: 'grn-100',
    actorId: ACTOR_HUMAN,
    occurredAt: TS_1,
    correlationId: 'corr-001',
    idempotencyKey: 'idem-001',
    ...overrides,
  };
}

function makeBalance(overrides: Partial<StockBalanceRecord> = {}): StockBalanceRecord {
  return {
    tenantId: TENANT_A,
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    availableQty: '5000',
    unavailableQty: '2000',
    onHandQty: '7000',
    openingStockPosted: false,
    openingStockTransactionId: null,
    lastLedgerSequence: '2',
    lastTransactionId: TX_1,
    version: 1,
    updatedAt: TS_2,
    updatedBy: ACTOR_HUMAN,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<InventoryPackagingSnapshotRef> = {}): InventoryPackagingSnapshotRef {
  return {
    snapshotSchemaVersion: 1,
    tenantId: TENANT_A,
    productId: PRODUCT_1,
    packagingId: 'pkg-box-12',
    packagingVersion: 1,
    packagingCode: 'BOX-12',
    unitId: UNIT_BOX,
    unitCode: 'BOX',
    unitSymbol: 'bx',
    unitDimension: UnitDimension.Count,
    baseUnitId: UNIT_EA,
    baseUnitCode: 'EA',
    baseUnitSymbol: 'ea',
    baseUnitDimension: UnitDimension.Count,
    baseQtyPerPackage: { numerator: '12', denominator: '1' },
    capturedAt: TS_1,
    ...overrides,
  };
}

// Type-level compatibility guarantee: server PackagingConversionSnapshot is assignable to browser-safe ref.
const _assertSnapshotCompat = (s: PackagingConversionSnapshot): InventoryPackagingSnapshotRef => s;
void _assertSnapshotCompat;

test('inventory contracts: exports expected defaults, permissions, and event types', () => {
  assert.equal(DEFAULT_NEGATIVE_STOCK_POLICY, NegativeStockPolicy.Deny);
  assert.equal(MAX_INVENTORY_SCALED_QUANTITY, 9_223_372_036_854_775_807n);
  assert.equal(Object.keys(INVENTORY_PERMISSIONS).length, 6);
  assert.equal(Object.keys(INVENTORY_EVENT_TYPES).length, 6);
  const err = new InventoryError(InventoryErrorCode.InsufficientStock, 'Low stock', { available: '0' });
  assert.equal(err.name, 'InventoryError');
  assert.equal(err.code, InventoryErrorCode.InsufficientStock);
  assert.deepEqual(err.details, { available: '0' });
});

test('inventory quantities: exact BigInt precision beyond MAX_SAFE_INTEGER and strict parsing', () => {
  const maxStr = MAX_INVENTORY_SCALED_QUANTITY.toString();
  const maxPlusOneStr = (MAX_INVENTORY_SCALED_QUANTITY + 1n).toString();
  const aboveSafeInt = '9007199254740993000';

  const okBig = parseInventoryScaledQuantity(aboveSafeInt);
  assert.equal(okBig.valid, true);
  if (okBig.valid) assert.equal(okBig.value, 9007199254740993000n);

  const okMax = parseInventoryScaledQuantity(maxStr);
  assert.equal(okMax.valid, true);

  expectFail(parseInventoryScaledQuantity(maxPlusOneStr), InventoryErrorCode.QuantityOverflow);
  expectFail(parseInventoryScaledQuantity(`-${maxPlusOneStr}`, { allowNegative: true }), InventoryErrorCode.QuantityOverflow);

  const badScaledCases: Array<[unknown, InventoryErrorCode, string]> = [
    [1000, InventoryErrorCode.ValidationError, 'raw JS number'],
    [1.5, InventoryErrorCode.ValidationError, 'float number'],
    ['1.5', InventoryErrorCode.ValidationError, 'decimal passed as scaled int'],
    [' 1000', InventoryErrorCode.ValidationError, 'leading space'],
    ['1000 ', InventoryErrorCode.ValidationError, 'trailing space'],
    ['+1000', InventoryErrorCode.ValidationError, 'leading plus'],
    ['', InventoryErrorCode.ValidationError, 'empty string'],
    ['abc', InventoryErrorCode.ValidationError, 'non-numeric'],
    ['-1', InventoryErrorCode.NegativeStockForbidden, 'negative disallowed by default'],
  ];
  for (const [input, code, label] of badScaledCases) {
    expectFail(parseInventoryScaledQuantity(input), code);
    assert.ok(label.length > 0);
  }

  expectFail(validatePositiveMovementQuantity('0'), InventoryErrorCode.ValidationError);
  expectFail(validatePositiveMovementQuantity('-1000'), InventoryErrorCode.ValidationError);
  assert.equal(validatePositiveMovementQuantity('1').valid, true);

  const decOk = parseInventoryDecimalQuantity('12.345');
  assert.equal(decOk.valid, true);
  if (decOk.valid) assert.equal(decOk.value, 12345n);
  expectFail(parseInventoryDecimalQuantity(12.345), InventoryErrorCode.ValidationError);
  expectFail(parseInventoryDecimalQuantity('12.3456'), InventoryErrorCode.ValidationError);
  expectFail(parseInventoryDecimalQuantity(' 12.0'), InventoryErrorCode.ValidationError);
  expectFail(parseInventoryDecimalQuantity(''), InventoryErrorCode.ValidationError);

  assert.equal(formatInventoryQuantityDecimal('9007199254740993005'), '9007199254740993.005');
  assert.throws(() => formatInventoryQuantityDecimal('12.5'), InventoryError);

  // Overflow on sum
  expectFail(
    computeOnHandQuantity(scaledQuantityFromInteger(maxStr), scaledQuantityFromInteger('1')),
    InventoryErrorCode.QuantityOverflow,
  );
});

test('inventory transactions: validates draft vs posted invariants, reasons, reversal refs, and duplicates', () => {
  assert.equal(validateTransactionRecord(makeTx(), TENANT_A).valid, true);
  assert.equal(
    validateTransactionRecord(
      makeTx({
        status: InventoryTransactionStatus.Draft,
        postingId: null,
        postedAt: null,
      }),
      TENANT_A,
    ).valid,
    true,
  );

  // Reason optional on receipt/issue, required on opening/adjustment/availability_transfer/reversal
  assert.equal(validateTransactionRecord(makeTx({ reason: null }), TENANT_A).valid, true);
  for (const txType of [
    InventoryTransactionType.OpeningStock,
    InventoryTransactionType.Adjustment,
    InventoryTransactionType.AvailabilityTransfer,
    InventoryTransactionType.Reversal,
  ]) {
    const tx = makeTx({
      transactionType: txType,
      reason: '   ',
      reversesTransactionId: txType === InventoryTransactionType.Reversal ? TX_2 : null,
    });
    expectFail(validateTransactionRecord(tx, TENANT_A), InventoryErrorCode.ValidationError);
  }

  const invalidCases: Array<[Partial<StockTransactionRecord>, InventoryErrorCode, string]> = [
    [{ tenantId: TENANT_B }, InventoryErrorCode.TenantMismatch, 'cross-tenant tx'],
    [{ status: InventoryTransactionStatus.Draft, postingId: POST_1, postedAt: null }, InventoryErrorCode.InvalidTransactionState, 'draft with postingId'],
    [{ status: InventoryTransactionStatus.Draft, postingId: null, postedAt: TS_2 }, InventoryErrorCode.InvalidTransactionState, 'draft with postedAt'],
    [{ status: InventoryTransactionStatus.Draft, postingId: null, postedAt: null, reversedByTransactionId: TX_2 }, InventoryErrorCode.InvalidTransactionState, 'draft marked reversed'],
    [{ status: InventoryTransactionStatus.Posted, postingId: null }, InventoryErrorCode.InvalidTransactionState, 'posted missing postingId'],
    [{ status: InventoryTransactionStatus.Posted, postedAt: null }, InventoryErrorCode.InvalidTransactionState, 'posted missing postedAt'],
    [{ transactionType: InventoryTransactionType.Reversal, reversesTransactionId: null }, InventoryErrorCode.ReversalNotAllowed, 'reversal missing target'],
    [{ transactionType: InventoryTransactionType.Reversal, reversesTransactionId: TX_1 }, InventoryErrorCode.ReversalNotAllowed, 'self reversal'],
    [{ transactionType: InventoryTransactionType.Receipt, reversesTransactionId: TX_2 }, InventoryErrorCode.InvalidMovementSemantics, 'non-reversal with target'],
    [{ movementIds: [] }, InventoryErrorCode.ValidationError, 'empty movementIds'],
    [{ movementIds: [MV_1, MV_1] }, InventoryErrorCode.InvariantViolation, 'duplicate movementIds'],
    [{ occurredAt: 'not-a-date' }, InventoryErrorCode.ValidationError, 'invalid timestamp'],
    [{ id: asInventoryTransactionId(' tx-001') }, InventoryErrorCode.ValidationError, 'whitespace in id'],
    [{ reason: 'bad\u0000reason' }, InventoryErrorCode.ValidationError, 'control char in reason'],
  ];

  for (const [overrides, code] of invalidCases) {
    expectFail(validateTransactionRecord(makeTx(overrides), TENANT_A), code);
  }
});

test('inventory movement semantics: enforces full (transactionType, movementType, direction, bucket) matrix', () => {
  const validMatrix: Array<[InventoryTransactionType, StockMovementType, StockMovementDirection, StockBucket]> = [
    [InventoryTransactionType.OpeningStock, StockMovementType.OpeningStock, StockMovementDirection.In, StockBucket.Available],
    [InventoryTransactionType.OpeningStock, StockMovementType.OpeningStock, StockMovementDirection.In, StockBucket.Unavailable],
    [InventoryTransactionType.Receipt, StockMovementType.Receipt, StockMovementDirection.In, StockBucket.Available],
    [InventoryTransactionType.Receipt, StockMovementType.Receipt, StockMovementDirection.In, StockBucket.Unavailable],
    [InventoryTransactionType.Issue, StockMovementType.Issue, StockMovementDirection.Out, StockBucket.Available],
    [InventoryTransactionType.Adjustment, StockMovementType.AdjustmentIn, StockMovementDirection.In, StockBucket.Available],
    [InventoryTransactionType.Adjustment, StockMovementType.AdjustmentIn, StockMovementDirection.In, StockBucket.Unavailable],
    [InventoryTransactionType.Adjustment, StockMovementType.AdjustmentOut, StockMovementDirection.Out, StockBucket.Available],
    [InventoryTransactionType.Adjustment, StockMovementType.AdjustmentOut, StockMovementDirection.Out, StockBucket.Unavailable],
    [InventoryTransactionType.AvailabilityTransfer, StockMovementType.AvailabilityOut, StockMovementDirection.Out, StockBucket.Available],
    [InventoryTransactionType.AvailabilityTransfer, StockMovementType.AvailabilityIn, StockMovementDirection.In, StockBucket.Unavailable],
    [InventoryTransactionType.Reversal, StockMovementType.Reversal, StockMovementDirection.In, StockBucket.Available],
    [InventoryTransactionType.Reversal, StockMovementType.Reversal, StockMovementDirection.Out, StockBucket.Unavailable],
  ];
  for (const [txType, mvType, dir, bucket] of validMatrix) {
    assert.equal(validateMovementSemantics(txType, mvType, dir, bucket).valid, true);
  }

  const invalidMatrix: Array<[InventoryTransactionType, StockMovementType, StockMovementDirection, StockBucket]> = [
    [InventoryTransactionType.Issue, StockMovementType.Issue, StockMovementDirection.Out, StockBucket.Unavailable],
    [InventoryTransactionType.Issue, StockMovementType.Issue, StockMovementDirection.In, StockBucket.Available],
    [InventoryTransactionType.Receipt, StockMovementType.Receipt, StockMovementDirection.Out, StockBucket.Available],
    [InventoryTransactionType.OpeningStock, StockMovementType.OpeningStock, StockMovementDirection.Out, StockBucket.Available],
    [InventoryTransactionType.Adjustment, StockMovementType.AdjustmentIn, StockMovementDirection.Out, StockBucket.Available],
    [InventoryTransactionType.Adjustment, StockMovementType.AdjustmentOut, StockMovementDirection.In, StockBucket.Available],
    [InventoryTransactionType.Receipt, StockMovementType.Issue, StockMovementDirection.Out, StockBucket.Available],
    [InventoryTransactionType.AvailabilityTransfer, StockMovementType.AvailabilityIn, StockMovementDirection.Out, StockBucket.Available],
    [InventoryTransactionType.AvailabilityTransfer, StockMovementType.AvailabilityOut, StockMovementDirection.In, StockBucket.Unavailable],
    [InventoryTransactionType.Receipt, StockMovementType.Reversal, StockMovementDirection.Out, StockBucket.Available],
  ];
  for (const [txType, mvType, dir, bucket] of invalidMatrix) {
    expectFail(
      validateMovementSemantics(txType, mvType, dir, bucket),
      InventoryErrorCode.InvalidMovementSemantics,
    );
  }
});

test('inventory movements & availability transfer: enforces paired legs, tenant isolation, and draft/posted rules', () => {
  const draftTx = makeTx({ status: InventoryTransactionStatus.Draft, postingId: null, postedAt: null });
  assert.equal(
    validateMovementRecord(
      makeMovement({ sequence: null, balanceBefore: null, balanceAfter: null }),
      draftTx,
      TENANT_A,
    ).valid,
    true,
  );
  expectFail(
    validateMovementRecord(makeMovement({ sequence: '1' }), draftTx, TENANT_A),
    InventoryErrorCode.InvalidTransactionState,
  );

  // Posted movement checks
  const postedTx = makeTx();
  expectFail(
    validateMovementRecord(makeMovement({ tenantId: TENANT_B }), postedTx, TENANT_A),
    InventoryErrorCode.TenantMismatch,
  );
  expectFail(
    validateMovementRecord(makeMovement({ sequence: '0' }), postedTx, TENANT_A),
    InventoryErrorCode.InvariantViolation,
  );
  expectFail(
    validateMovementRecord(makeMovement({ balanceBefore: '100', balanceAfter: '200', quantity: '500' }), postedTx, TENANT_A),
    InventoryErrorCode.InvariantViolation,
  );
  expectFail(
    validateMovementRecord(makeMovement({ quantity: '0', balanceAfter: '0' }), postedTx, TENANT_A),
    InventoryErrorCode.ValidationError,
  );

  // Valid paired availability transfer (net onHand delta = 0)
  const xferTx = makeTx({
    transactionType: InventoryTransactionType.AvailabilityTransfer,
    referenceType: InventoryReferenceType.Manual,
    reason: 'Quarantine damaged cartons',
    movementIds: [MV_1, MV_2],
  });
  const legOut = makeMovement({
    id: MV_1,
    sequence: '10',
    movementType: StockMovementType.AvailabilityOut,
    direction: StockMovementDirection.Out,
    bucket: StockBucket.Available,
    quantity: '3000',
    balanceBefore: '5000',
    balanceAfter: '2000',
  });
  const legIn = makeMovement({
    id: MV_2,
    sequence: '11',
    movementType: StockMovementType.AvailabilityIn,
    direction: StockMovementDirection.In,
    bucket: StockBucket.Unavailable,
    quantity: '3000',
    balanceBefore: '0',
    balanceAfter: '3000',
  });
  assert.equal(validateTransactionWithMovements(xferTx, [legOut, legIn], TENANT_A).valid, true);

  // Single leg transfer rejected
  expectFail(
    validateTransactionWithMovements(
      makeTx({
        transactionType: InventoryTransactionType.AvailabilityTransfer,
        reason: 'Quarantine',
        movementIds: [MV_1],
      }),
      [legOut],
      TENANT_A,
    ),
    InventoryErrorCode.InvalidMovementSemantics,
  );

  // Unequal magnitudes rejected
  expectFail(
    validateTransactionWithMovements(
      xferTx,
      [legOut, makeMovement({ ...legIn, quantity: '2000', balanceAfter: '2000' })],
      TENANT_A,
    ),
    InventoryErrorCode.InvariantViolation,
  );

  // Same bucket rejected
  expectFail(
    validateTransactionWithMovements(
      xferTx,
      [legOut, makeMovement({ ...legIn, bucket: StockBucket.Available })],
      TENANT_A,
    ),
    InventoryErrorCode.InvalidMovementSemantics,
  );

  // Different product rejected
  expectFail(
    validateTransactionWithMovements(
      xferTx,
      [legOut, makeMovement({ ...legIn, productId: PRODUCT_2 })],
      TENANT_A,
    ),
    InventoryErrorCode.BaseUnitMismatch,
  );

  // Receipt with 2 legs rejected
  expectFail(
    validateTransactionWithMovements(
      makeTx({ movementIds: [MV_1, MV_2] }),
      [makeMovement({ id: MV_1 }), makeMovement({ id: MV_2 })],
      TENANT_A,
    ),
    InventoryErrorCode.InvalidMovementSemantics,
  );
});

test('inventory balance & applyMovementToBalance: enforces onHand invariant and default negative-stock denial', () => {
  assert.equal(validateStockBalanceRecord(makeBalance(), TENANT_A).valid, true);

  expectFail(
    validateStockBalanceRecord(makeBalance({ tenantId: TENANT_B }), TENANT_A),
    InventoryErrorCode.TenantMismatch,
  );
  expectFail(
    validateStockBalanceRecord(makeBalance({ onHandQty: '9999' }), TENANT_A),
    InventoryErrorCode.InvariantViolation,
  );
  expectFail(
    validateStockBalanceRecord(makeBalance({ availableQty: '-1', unavailableQty: '5', onHandQty: '4' }), TENANT_A),
    InventoryErrorCode.NegativeStockForbidden,
  );
  expectFail(
    validateStockBalanceRecord(makeBalance({ version: 0 }), TENANT_A),
    InventoryErrorCode.ValidationError,
  );
  expectFail(
    validateStockBalanceRecord(makeBalance({ openingStockPosted: true, openingStockTransactionId: null }), TENANT_A),
    InventoryErrorCode.InvariantViolation,
  );
  expectFail(
    validateStockBalanceRecord(makeBalance({ openingStockPosted: false, openingStockTransactionId: TX_1 }), TENANT_A),
    InventoryErrorCode.InvariantViolation,
  );

  // Default policy denies negative stock
  expectFail(
    applyMovementToBalance({
      availableQty: scaledQuantityFromInteger('1000'),
      unavailableQty: scaledQuantityFromInteger('500'),
      bucket: StockBucket.Available,
      direction: StockMovementDirection.Out,
      quantity: scaledQuantityFromInteger('1001'),
    }),
    InventoryErrorCode.InsufficientStock,
  );

  // Explicit ALLOW_WITH_PERMISSION placeholder allows calculation
  const allowedNeg = applyMovementToBalance({
    availableQty: scaledQuantityFromInteger('1000'),
    unavailableQty: scaledQuantityFromInteger('500'),
    bucket: StockBucket.Available,
    direction: StockMovementDirection.Out,
    quantity: scaledQuantityFromInteger('1500'),
    negativeStockPolicy: NegativeStockPolicy.AllowWithPermission,
  });
  assert.equal(allowedNeg.valid, true);
  if (allowedNeg.valid) {
    assert.equal(allowedNeg.value.availableAfter, -500n);
    assert.equal(allowedNeg.value.onHandAfter, 0n);
  }
});

test('inventory product/base-unit & packaging trace: fails closed on unresolved or mismatched refs', () => {
  const ref: TrustedProductBaseUnitRef = {
    tenantId: TENANT_A,
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    source: 'balance_anchor',
  };
  const okUnit = validateTrustedProductBaseUnit({
    targetTenantId: TENANT_A,
    productId: PRODUCT_1,
    requestedBaseUnitId: UNIT_EA,
    trustedRef: ref,
  });
  assert.equal(okUnit.valid, true);
  if (okUnit.valid) assert.equal(okUnit.value, UNIT_EA);

  expectFail(
    validateTrustedProductBaseUnit({
      targetTenantId: TENANT_A,
      productId: PRODUCT_1,
      requestedBaseUnitId: UNIT_EA,
      trustedRef: null,
    }),
    InventoryErrorCode.BaseUnitUnresolved,
  );
  expectFail(
    validateTrustedProductBaseUnit({
      targetTenantId: TENANT_B,
      productId: PRODUCT_1,
      requestedBaseUnitId: UNIT_EA,
      trustedRef: ref,
    }),
    InventoryErrorCode.TenantMismatch,
  );
  expectFail(
    validateTrustedProductBaseUnit({
      targetTenantId: TENANT_A,
      productId: PRODUCT_2,
      requestedBaseUnitId: UNIT_EA,
      trustedRef: ref,
    }),
    InventoryErrorCode.BaseUnitMismatch,
  );
  expectFail(
    validateTrustedProductBaseUnit({
      targetTenantId: TENANT_A,
      productId: PRODUCT_1,
      requestedBaseUnitId: UNIT_KG,
      trustedRef: ref,
    }),
    InventoryErrorCode.BaseUnitMismatch,
  );

  // Packaging trace validation
  const validTrace: MovementPackagingTrace = {
    enteredPackagingId: 'pkg-box-12',
    enteredQuantity: '2000',
    enteredRoundingMode: RoundingMode.HalfUp,
    snapshot: makeSnapshot(),
  };
  assert.equal(
    validatePackagingSnapshotForMovement({
      targetTenantId: TENANT_A,
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      trace: validTrace,
    }).valid,
    true,
  );
  expectFail(
    validatePackagingSnapshotForMovement({
      targetTenantId: TENANT_A,
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      trace: { ...validTrace, snapshot: makeSnapshot({ snapshotSchemaVersion: 2 as 1 }) },
    }),
    InventoryErrorCode.ValidationError,
  );
  expectFail(
    validatePackagingSnapshotForMovement({
      targetTenantId: TENANT_B,
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      trace: validTrace,
    }),
    InventoryErrorCode.TenantMismatch,
  );
  expectFail(
    validatePackagingSnapshotForMovement({
      targetTenantId: TENANT_A,
      productId: PRODUCT_2,
      baseUnitId: UNIT_EA,
      trace: validTrace,
    }),
    InventoryErrorCode.ValidationError,
  );
  expectFail(
    validatePackagingSnapshotForMovement({
      targetTenantId: TENANT_A,
      productId: PRODUCT_1,
      baseUnitId: UNIT_KG,
      trace: validTrace,
    }),
    InventoryErrorCode.BaseUnitMismatch,
  );
  expectFail(
    validatePackagingSnapshotForMovement({
      targetTenantId: TENANT_A,
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      trace: { ...validTrace, enteredRoundingMode: 'INVALID' as RoundingMode },
    }),
    InventoryErrorCode.ValidationError,
  );
  expectFail(
    validatePackagingSnapshotForMovement({
      targetTenantId: TENANT_A,
      productId: PRODUCT_1,
      baseUnitId: UNIT_EA,
      trace: { ...validTrace, enteredQuantity: '0' },
    }),
    InventoryErrorCode.ValidationError,
  );
});

test('inventory opening stock: enforces uniqueness scope, prior-movement rejection, and explicit lifecycle policy', () => {
  const scope = { tenantId: TENANT_A, productId: PRODUCT_1, baseUnitId: UNIT_EA };
  const key = buildOpeningStockScopeKey(scope);
  assert.equal(key, JSON.stringify(['opening_stock', TENANT_A, PRODUCT_1]));

  const ok = validateOpeningStockEligibility({
    scope,
    targetTenantId: TENANT_A,
    existingOpeningScopeKeys: new Set(),
    productHasPriorMovements: false,
    productLifecycleStatus: ProductLifecycleStatus.Active,
    allowedStatuses: [ProductLifecycleStatus.Active],
  });
  assert.equal(ok.valid, true);
  if (ok.valid) assert.equal(ok.value, key);

  expectFail(
    validateOpeningStockEligibility({
      scope,
      targetTenantId: TENANT_B,
      existingOpeningScopeKeys: new Set(),
      productHasPriorMovements: false,
      productLifecycleStatus: ProductLifecycleStatus.Active,
      allowedStatuses: [ProductLifecycleStatus.Active],
    }),
    InventoryErrorCode.TenantMismatch,
  );
  expectFail(
    validateOpeningStockEligibility({
      scope,
      targetTenantId: TENANT_A,
      existingOpeningScopeKeys: new Set([key]),
      productHasPriorMovements: false,
      productLifecycleStatus: ProductLifecycleStatus.Active,
      allowedStatuses: [ProductLifecycleStatus.Active],
    }),
    InventoryErrorCode.OpeningStockAlreadyPosted,
  );
  expectFail(
    validateOpeningStockEligibility({
      scope,
      targetTenantId: TENANT_A,
      existingOpeningScopeKeys: new Set(),
      productHasPriorMovements: true,
      productLifecycleStatus: ProductLifecycleStatus.Active,
      allowedStatuses: [ProductLifecycleStatus.Active],
    }),
    InventoryErrorCode.OpeningStockAlreadyPosted,
  );
  expectFail(
    validateOpeningStockEligibility({
      scope,
      targetTenantId: TENANT_A,
      existingOpeningScopeKeys: new Set(),
      productHasPriorMovements: false,
      productLifecycleStatus: ProductLifecycleStatus.Draft,
      allowedStatuses: [ProductLifecycleStatus.Active],
    }),
    InventoryErrorCode.ProductNotEligible,
  );
});

test('inventory reversals: fails closed to exact full reversal with strict state and ownership checks', () => {
  const origTx = makeTx();
  const origMv = makeMovement({ quantity: '5000', direction: StockMovementDirection.In, bucket: StockBucket.Available });

  const baseReq = {
    targetTenantId: TENANT_A,
    originalTransaction: origTx,
    originalMovement: origMv,
    existingReversalTransactionId: null,
    reversalTransactionId: TX_2,
    reversalMovementId: MV_2,
    reversalQuantity: '5000',
    reversalDirection: StockMovementDirection.Out,
    reversalBucket: StockBucket.Available,
    productId: PRODUCT_1,
    baseUnitId: UNIT_EA,
    reason: 'Duplicate GRN posted by mistake',
  };

  assert.equal(validateReversalRequest(baseReq).valid, true);

  // Issue (out) reversed by in
  assert.equal(
    validateReversalRequest({
      ...baseReq,
      originalTransaction: makeTx({ transactionType: InventoryTransactionType.Issue }),
      originalMovement: makeMovement({ movementType: StockMovementType.Issue, direction: StockMovementDirection.Out, balanceBefore: '5000', balanceAfter: '0' }),
      reversalDirection: StockMovementDirection.In,
    }).valid,
    true,
  );

  expectFail(validateReversalRequest({ ...baseReq, originalTransaction: null }), InventoryErrorCode.NotFound);
  expectFail(validateReversalRequest({ ...baseReq, targetTenantId: TENANT_B }), InventoryErrorCode.TenantMismatch);
  expectFail(
    validateReversalRequest({
      ...baseReq,
      originalTransaction: makeTx({ status: InventoryTransactionStatus.Draft, postingId: null, postedAt: null }),
    }),
    InventoryErrorCode.ReversalNotAllowed,
  );
  expectFail(
    validateReversalRequest({
      ...baseReq,
      originalTransaction: makeTx({ transactionType: InventoryTransactionType.Reversal, reversesTransactionId: asInventoryTransactionId('tx-000') }),
    }),
    InventoryErrorCode.ReversalNotAllowed,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, existingReversalTransactionId: TX_2 }),
    InventoryErrorCode.AlreadyReversed,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, originalTransaction: makeTx({ reversedByTransactionId: TX_2 }) }),
    InventoryErrorCode.AlreadyReversed,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, reversalTransactionId: TX_1 }),
    InventoryErrorCode.ReversalNotAllowed,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, reversalMovementId: MV_1 }),
    InventoryErrorCode.ReversalNotAllowed,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, reason: '  ' }),
    InventoryErrorCode.ValidationError,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, productId: PRODUCT_2 }),
    InventoryErrorCode.ValidationError,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, baseUnitId: UNIT_KG }),
    InventoryErrorCode.BaseUnitMismatch,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, reversalBucket: StockBucket.Unavailable }),
    InventoryErrorCode.InvalidMovementSemantics,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, reversalDirection: StockMovementDirection.In }),
    InventoryErrorCode.InvalidMovementSemantics,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, reversalQuantity: '4999' }),
    InventoryErrorCode.PartialReversalNotAllowed,
  );
  expectFail(
    validateReversalRequest({ ...baseReq, reversalQuantity: '5001' }),
    InventoryErrorCode.ReversalQuantityExceeded,
  );
});

test('inventory idempotency: JSON-tuple keys avoid colon collisions and classify new/replay/conflict', () => {
  const k1 = buildInventoryIdempotencyKey('a:b', 'receipt', 'c');
  const k2 = buildInventoryIdempotencyKey('a', 'b:receipt', 'c');
  assert.notEqual(k1, k2);

  const entry = {
    tenantId: TENANT_A,
    operation: 'post_receipt',
    idempotencyKey: 'idem-abc',
    requestHash: 'sha256:deadbeef',
  };
  assert.equal(evaluateInventoryIdempotency(undefined, entry), 'new');
  assert.equal(evaluateInventoryIdempotency(entry, { ...entry }), 'replay');
  assert.equal(
    evaluateInventoryIdempotency(entry, { ...entry, requestHash: 'sha256:cafebabe' }),
    'conflict',
  );
  assert.equal(
    evaluateInventoryIdempotency(entry, { ...entry, operation: 'post_issue' }),
    'conflict',
  );
});

test('inventory reconciliation: rebuilds out-of-order ledger deterministically and detects drift', () => {
  const movements: StockMovementRecord[] = [
    // Deliberately unsorted by sequence
    makeMovement({ id: asStockMovementId('mv-3'), sequence: '3', movementType: StockMovementType.AvailabilityOut, direction: StockMovementDirection.Out, bucket: StockBucket.Available, quantity: '2000' }),
    makeMovement({ id: asStockMovementId('mv-1'), sequence: '1', movementType: StockMovementType.Receipt, direction: StockMovementDirection.In, bucket: StockBucket.Available, quantity: '10000' }),
    makeMovement({ id: asStockMovementId('mv-4'), sequence: '4', movementType: StockMovementType.AvailabilityIn, direction: StockMovementDirection.In, bucket: StockBucket.Unavailable, quantity: '2000' }),
    makeMovement({ id: asStockMovementId('mv-2'), sequence: '2', movementType: StockMovementType.Issue, direction: StockMovementDirection.Out, bucket: StockBucket.Available, quantity: '3000' }),
  ];

  const matching = reconcileBalanceFromMovements(
    movements,
    makeBalance({ availableQty: '5000', unavailableQty: '2000', onHandQty: '7000' }),
  );
  assert.equal(matching.ok, true);
  assert.equal(matching.availableQty, '5000');
  assert.equal(matching.unavailableQty, '2000');
  assert.equal(matching.onHandQty, '7000');
  assert.equal(matching.movementCount, 4);

  const drifted = reconcileBalanceFromMovements(
    movements,
    makeBalance({ availableQty: '6000', unavailableQty: '2000', onHandQty: '8000' }),
  );
  assert.equal(drifted.ok, false);
  assert.equal(drifted.discrepancies.length, 2);

  // Detects negative intermediate stock under default policy
  const negIntermediate = reconcileBalanceFromMovements([
    makeMovement({ id: asStockMovementId('mv-a'), sequence: '1', movementType: StockMovementType.Issue, direction: StockMovementDirection.Out, bucket: StockBucket.Available, quantity: '1000' }),
    makeMovement({ id: asStockMovementId('mv-b'), sequence: '2', movementType: StockMovementType.Receipt, direction: StockMovementDirection.In, bucket: StockBucket.Available, quantity: '5000' }),
  ]);
  assert.equal(negIntermediate.ok, false);
  assert.ok(negIntermediate.discrepancies.some((d) => d.includes('Insufficient')));
});

test('inventory governance separation: AI denied on all mutations, cross-tenant and missing permissions denied', () => {
  const aiPrincipal: AuthPrincipal = {
    actorId: 'ai-agent-01',
    actorKind: ActorKind.AiAgent,
    tenantId: TENANT_A,
    roleIds: ['assistant'],
    permissions: Object.values(INVENTORY_PERMISSIONS),
  };

  for (const perm of [
    INVENTORY_PERMISSIONS.WRITE,
    INVENTORY_PERMISSIONS.ADJUST,
    INVENTORY_PERMISSIONS.OPENING,
    INVENTORY_PERMISSIONS.REVERSE,
    INVENTORY_PERMISSIONS.NEGATIVE_OVERRIDE,
  ]) {
    const res = evaluateGovernanceGuard({
      principal: aiPrincipal,
      targetTenantId: TENANT_A,
      requiredPermission: perm,
      isStateMutating: true,
    });
    assert.equal(res.allowed, false, `AI actor must be denied ${perm}`);
  }

  const aiRead = evaluateGovernanceGuard({
    principal: aiPrincipal,
    targetTenantId: TENANT_A,
    requiredPermission: INVENTORY_PERMISSIONS.READ,
    isStateMutating: false,
  });
  assert.equal(aiRead.allowed, true);

  const humanNoWrite: AuthPrincipal = {
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['viewer'],
    permissions: [INVENTORY_PERMISSIONS.READ],
  };
  assert.equal(
    evaluateGovernanceGuard({
      principal: humanNoWrite,
      targetTenantId: TENANT_A,
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      isStateMutating: true,
    }).allowed,
    false,
  );

  const humanAuthorized: AuthPrincipal = {
    actorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['warehouse_manager'],
    permissions: [INVENTORY_PERMISSIONS.READ, INVENTORY_PERMISSIONS.WRITE, INVENTORY_PERMISSIONS.ADJUST],
  };
  assert.equal(
    evaluateGovernanceGuard({
      principal: humanAuthorized,
      targetTenantId: TENANT_A,
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      isStateMutating: true,
    }).allowed,
    true,
  );
  assert.equal(
    evaluateGovernanceGuard({
      principal: humanAuthorized,
      targetTenantId: TENANT_B,
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      isStateMutating: true,
    }).allowed,
    false,
  );
});
