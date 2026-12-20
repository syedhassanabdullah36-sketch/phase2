import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BATCH_EVENT_TYPES,
  BATCH_PERMISSIONS,
  BatchErrorCode,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  StockBucket,
  StockMovementDirection,
  asBatchId,
  asInventoryTransactionId,
  asProductId,
  asStockMovementId,
  asUnitId,
  buildBatchUniquenessKey,
  compareIsoDateOnly,
  createDefaultFailClosedBatchPolicy,
  deriveExpiryClassification,
  diffIsoDateDays,
  isLeapYear,
  resolveBusinessDateForTimezone,
  validateBatchDatePair,
  validateBatchIdentifierStrict,
  validateBatchIdentityRecord,
  validateBatchLifecycleState,
  validateBatchLinkedMovementCompat,
  validateBatchNumber,
  validateImmutableIdentityUnchanged,
  validateIsoDateOnly,
  validateNoDuplicateBatchIdentity,
  validateProductBatchRecord,
  validateSupplierBatchRef,
  type BatchIdentity,
  type BatchLifecycleState,
  type BatchLinkedMovementRef,
  type ProductBatchRecord,
  type SupplierId,
} from '../src/shared/index.ts';

const TENANT_A = 'tenant-batch-a';
const TENANT_B = 'tenant-batch-b';
const PROD_1 = asProductId('prod-batch-1');
const PROD_2 = asProductId('prod-batch-2');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');
const BATCH_1 = asBatchId('batch-001');

function makeIdentity(overrides: Partial<BatchIdentity> = {}): BatchIdentity {
  return {
    id: BATCH_1,
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchNumber: 'Lot-2026-A01',
    normalizedBatchNumber: 'LOT-2026-A01',
    supplierBatchRef: 'SUP-9901',
    supplierId: 'sup-alpha' as SupplierId,
    manufacturingDate: '2026-01-15',
    expiryDate: '2027-01-14',
    ...overrides,
  };
}

function makeLifecycle(overrides: Partial<BatchLifecycleState> = {}): BatchLifecycleState {
  return {
    status: BatchLifecycleStatus.Active,
    statusReason: null,
    firstReceivedAt: '2026-01-20T09:00:00.000Z',
    version: 1,
    updatedAt: '2026-01-20T09:00:00.000Z',
    updatedBy: 'user-manager',
    ...overrides,
  };
}

test('batch permissions, event types, and fail-closed default policy gate', () => {
  assert.equal(Object.keys(BATCH_PERMISSIONS).length, 7);
  assert.equal(Object.keys(BATCH_EVENT_TYPES).length, 4);

  const policy = createDefaultFailClosedBatchPolicy(TENANT_A, PROD_1);
  assert.equal(policy.batchTrackingEnabled, false);
  assert.equal(policy.expiryTrackingRequired, true);
  assert.equal(policy.allowExpiredIssueOverride, false);
  assert.equal(policy.nearExpiryThresholdDays, null);
  assert.equal(policy.expiryBoundaryPolicy, ExpiryBoundaryPolicy.OnOrAfter);
  assert.equal(policy.allowBatchSplittingOrMerging, false);
  assert.equal(policy.businessTimezone, null);
});

test('batch identifiers & numbers: exact preservation, no numeric coercion, whitespace/Unicode rejection', () => {
  // Valid batch number preserves original casing verbatim while computing normalized key
  const ok = validateBatchNumber('Lot-00123a');
  assert.equal(ok.valid, true);
  if (ok.valid) {
    assert.equal(ok.value.batchNumber, 'Lot-00123a');
    assert.equal(ok.value.normalizedBatchNumber, 'LOT-00123A');
  }

  // Reject numbers (no accidental coercion of leading zeros)
  assert.equal(validateBatchNumber(12345).valid, false);
  assert.equal(validateBatchIdentifierStrict(99, 'batchId').valid, false);
  assert.equal(validateSupplierBatchRef(42).valid, false);

  // Reject empty, leading/trailing spaces, control chars, Unicode lookalikes, zero-width space
  const badNumbers: unknown[] = [
    '',
    ' LOT-1',
    'LOT-1 ',
    '\tLOT-1',
    'LOT-1\n',
    'LOT\u00001',
    'LOT\u200B1', // zero-width space
    'LОT-1', // Cyrillic 'О'
    'LOT-1\u00A0', // non-breaking space
    'A'.repeat(65),
  ];
  for (const bad of badNumbers) {
    const res = validateBatchNumber(bad);
    assert.equal(res.valid, false, `Expected rejection for ${JSON.stringify(bad)}`);
  }

  // Supplier ref allows null/undefined and valid printable ASCII, rejects whitespace edges & Unicode
  assert.equal(validateSupplierBatchRef(null).valid, true);
  assert.equal(validateSupplierBatchRef(undefined).valid, true);
  assert.equal(validateSupplierBatchRef('SUP/2026-01').valid, true);
  assert.equal(validateSupplierBatchRef(' SUP-1').valid, false);
  assert.equal(validateSupplierBatchRef('SUP\u200B1').valid, false);
});

test('tenant/product association boundaries, uniqueness keys, duplicates, and immutability', () => {
  const policy = createDefaultFailClosedBatchPolicy(TENANT_A, PROD_1);
  const idA = makeIdentity();

  assert.equal(validateBatchIdentityRecord(idA, TENANT_A, policy).valid, true);

  // Cross-tenant rejected
  const crossTenant = validateBatchIdentityRecord(idA, TENANT_B, policy);
  assert.equal(crossTenant.valid, false);
  if (!crossTenant.valid) assert.equal(crossTenant.code, BatchErrorCode.TenantMismatch);

  // Mismatched normalizedBatchNumber rejected
  const badNorm = validateBatchIdentityRecord(
    makeIdentity({ normalizedBatchNumber: 'WRONG' }),
    TENANT_A,
    policy,
  );
  assert.equal(badNorm.valid, false);

  // Uniqueness keys are collision-safe JSON tuples and scoped by (tenantId, productId, normalizedBatchNumber)
  const keyA = buildBatchUniquenessKey(TENANT_A, PROD_1, 'LOT-2026-A01');
  const keyB = buildBatchUniquenessKey(TENANT_B, PROD_1, 'LOT-2026-A01');
  const keyOtherProd = buildBatchUniquenessKey(TENANT_A, PROD_2, 'LOT-2026-A01');
  const keyColonSafe = buildBatchUniquenessKey('a:b', asProductId('c'), 'LOT');
  const keyColonSafe2 = buildBatchUniquenessKey('a', asProductId('b:c'), 'LOT');
  assert.notEqual(keyA, keyB);
  assert.notEqual(keyA, keyOtherProd);
  assert.notEqual(keyColonSafe, keyColonSafe2);

  // Case-insensitive duplicate detected as DUPLICATE_BATCH_CODE
  const dupExact = validateNoDuplicateBatchIdentity(
    idA,
    makeIdentity({ id: asBatchId('batch-002'), batchNumber: 'lot-2026-a01', normalizedBatchNumber: 'LOT-2026-A01' }),
  );
  assert.equal(dupExact.valid, false);
  if (!dupExact.valid) assert.equal(dupExact.code, BatchErrorCode.DuplicateBatchCode);

  // Historical reuse with altered expiry date detected as BATCH_IDENTITY_CONFLICT
  const dupConflict = validateNoDuplicateBatchIdentity(
    idA,
    makeIdentity({ id: asBatchId('batch-002'), expiryDate: '2028-01-14' }),
  );
  assert.equal(dupConflict.valid, false);
  if (!dupConflict.valid) assert.equal(dupConflict.code, BatchErrorCode.BatchIdentityConflict);

  // Distinct product allows identical batch number
  const otherProd = validateNoDuplicateBatchIdentity(idA, makeIdentity({ productId: PROD_2 }));
  assert.equal(otherProd.valid, true);

  // Immutable identity check blocks changing batchNumber, expiryDate, manufacturingDate, baseUnitId, etc.
  const immOk = validateImmutableIdentityUnchanged(idA, makeIdentity({ supplierBatchRef: 'SUP-NEW' }));
  assert.equal(immOk.valid, true);
  const immBad = validateImmutableIdentityUnchanged(idA, makeIdentity({ expiryDate: '2027-02-01' }));
  assert.equal(immBad.valid, false);
  if (!immBad.valid) assert.equal(immBad.code, BatchErrorCode.ImmutableIdentityViolation);
});

test('date-only validation: strict YYYY-MM-DD, impossible dates, leap years, and date ordering', () => {
  assert.equal(isLeapYear(2024), true);
  assert.equal(isLeapYear(2000), true);
  assert.equal(isLeapYear(1900), false);
  assert.equal(isLeapYear(2026), false);

  assert.equal(validateIsoDateOnly('2024-02-29', 'date').valid, true);
  assert.equal(validateIsoDateOnly('2000-02-29', 'date').valid, true);

  const badDates = [
    '2026-02-29', // non-leap year
    '1900-02-29', // century non-leap
    '2026-02-30',
    '2026-04-31',
    '2026-13-01',
    '2026-00-10',
    '2026-01-00',
    '2026-1-5',
    '2026-01-15T00:00:00Z', // timestamp rejected
    ' 2026-01-15',
    '2026-01-15 ',
    '2026/01/15',
    0,
  ];
  for (const bad of badDates) {
    assert.equal(validateIsoDateOnly(bad, 'date').valid, false, `Expected reject for ${String(bad)}`);
  }

  assert.equal(compareIsoDateOnly('2026-01-15', '2026-01-15'), 0);
  assert.equal(compareIsoDateOnly('2026-01-14', '2026-01-15'), -1);
  assert.equal(compareIsoDateOnly('2026-01-16', '2026-01-15'), 1);

  // DST-immune integer day difference across spring-forward boundary
  assert.equal(diffIsoDateDays('2026-03-07', '2026-03-09'), 2);
  assert.equal(diffIsoDateDays('2024-02-28', '2024-03-01'), 2);

  // Manufacturing date cannot be later than expiry date
  const badRange = validateBatchDatePair('2027-01-15', '2027-01-14', { expiryTrackingRequired: true });
  assert.equal(badRange.valid, false);
  if (!badRange.valid) assert.equal(badRange.code, BatchErrorCode.InvalidDateRange);

  // Same-day mfg & expiry allowed syntactically
  assert.equal(validateBatchDatePair('2026-06-01', '2026-06-01', { expiryTrackingRequired: true }).valid, true);

  // Fail-closed expiry requirement when policy demands it
  const missingExp = validateBatchDatePair('2026-01-01', null, { expiryTrackingRequired: true });
  assert.equal(missingExp.valid, false);
  if (!missingExp.valid) assert.equal(missingExp.code, BatchErrorCode.ExpiryDateRequired);

  // Non-expiring allowed only when explicitly opted out
  assert.equal(validateBatchDatePair('2026-01-01', null, { expiryTrackingRequired: false }).valid, true);
});

test('timezone-required resolution & explicit expiry-boundary semantics', () => {
  // Missing / empty timezone fails closed (no hardcoded UTC/local fallback)
  const noTz = resolveBusinessDateForTimezone('2026-12-19T23:30:00Z', null);
  assert.equal(noTz.valid, false);
  if (!noTz.valid) assert.equal(noTz.code, BatchErrorCode.TimezoneRequired);

  const emptyTz = resolveBusinessDateForTimezone('2026-12-19T23:30:00Z', '');
  assert.equal(emptyTz.valid, false);
  if (!emptyTz.valid) assert.equal(emptyTz.code, BatchErrorCode.TimezoneRequired);

  const invalidTz = resolveBusinessDateForTimezone('2026-12-19T23:30:00Z', 'Mars/Olympus');
  assert.equal(invalidTz.valid, false);
  if (!invalidTz.valid) assert.equal(invalidTz.code, BatchErrorCode.InvalidTimezone);

  // Same UTC instant produces different calendar dates across explicit IANA timezones
  const utcDate = resolveBusinessDateForTimezone('2026-12-19T23:30:00Z', 'UTC');
  const pktDate = resolveBusinessDateForTimezone('2026-12-19T23:30:00Z', 'Asia/Karachi');
  assert.equal(utcDate.valid, true);
  assert.equal(pktDate.valid, true);
  if (utcDate.valid) assert.equal(utcDate.value, '2026-12-19');
  if (pktDate.valid) assert.equal(pktDate.value, '2026-12-20');

  // Expiry boundary: on_or_after vs after on exact expiryDate
  const onOrAfter = deriveExpiryClassification({
    expiryDate: '2026-12-20',
    businessDate: '2026-12-20',
    boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    nearExpiryThresholdDays: 30,
  });
  assert.equal(onOrAfter.valid, true);
  if (onOrAfter.valid) {
    assert.equal(onOrAfter.value.classification, ExpiryClassification.Expired);
    assert.equal(onOrAfter.value.isExpired, true);
  }

  const afterPolicy = deriveExpiryClassification({
    expiryDate: '2026-12-20',
    businessDate: '2026-12-20',
    boundaryPolicy: ExpiryBoundaryPolicy.After,
    nearExpiryThresholdDays: 30,
  });
  assert.equal(afterPolicy.valid, true);
  if (afterPolicy.valid) {
    assert.equal(afterPolicy.value.classification, ExpiryClassification.NearExpiry);
    assert.equal(afterPolicy.value.isExpired, false);
    assert.equal(afterPolicy.value.daysUntilExpiry, 0);
  }

  // Unconfigured nearExpiryThresholdDays fails closed for non-expired batches
  const unconfigured = deriveExpiryClassification({
    expiryDate: '2027-06-01',
    businessDate: '2026-12-20',
    boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    nearExpiryThresholdDays: null,
  });
  assert.equal(unconfigured.valid, false);
  if (!unconfigured.valid) assert.equal(unconfigured.code, BatchErrorCode.PolicyNotConfigured);

  // Fresh vs near_expiry vs no_expiry
  const near = deriveExpiryClassification({
    expiryDate: '2027-01-10',
    businessDate: '2026-12-20',
    boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    nearExpiryThresholdDays: 30,
  });
  assert.equal(near.valid, true);
  if (near.valid) assert.equal(near.value.classification, ExpiryClassification.NearExpiry);

  const fresh = deriveExpiryClassification({
    expiryDate: '2027-06-01',
    businessDate: '2026-12-20',
    boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    nearExpiryThresholdDays: 30,
  });
  assert.equal(fresh.valid, true);
  if (fresh.valid) assert.equal(fresh.value.classification, ExpiryClassification.Fresh);

  const noExp = deriveExpiryClassification({
    expiryDate: null,
    businessDate: '2026-12-20',
    boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
    nearExpiryThresholdDays: null,
  });
  assert.equal(noExp.valid, true);
  if (noExp.valid) assert.equal(noExp.value.classification, ExpiryClassification.NoExpiry);
});

test('lifecycle/identity separation rejects manual EXPIRED status and enforces reasons', () => {
  // 'expired' cannot be persisted as a manual lifecycle status
  const manualExpired = validateBatchLifecycleState(
    makeLifecycle({ status: 'expired' as unknown as BatchLifecycleStatus }),
  );
  assert.equal(manualExpired.valid, false);
  if (!manualExpired.valid) assert.equal(manualExpired.code, BatchErrorCode.InvalidLifecycleStatus);

  // Quarantine/blocked/archived require non-empty statusReason
  assert.equal(
    validateBatchLifecycleState(makeLifecycle({ status: BatchLifecycleStatus.Quarantined, statusReason: null })).valid,
    false,
  );
  assert.equal(
    validateBatchLifecycleState(makeLifecycle({ status: BatchLifecycleStatus.Quarantined, statusReason: 'Pending QA' })).valid,
    true,
  );

  const record: ProductBatchRecord = {
    identity: makeIdentity(),
    lifecycle: makeLifecycle(),
    createdAt: '2026-01-20T09:00:00.000Z',
    createdBy: 'user-manager',
  };
  assert.equal(
    validateProductBatchRecord(record, TENANT_A, createDefaultFailClosedBatchPolicy(TENANT_A, PROD_1)).valid,
    true,
  );
});

test('future P3.4.3 compatibility with existing P3.3 StockMovementRecord contracts', () => {
  const identity = makeIdentity();
  const txId = asInventoryTransactionId('tx-001');
  const mvId = asStockMovementId('mv-001');
  const revMvId = asStockMovementId('mv-rev-001');

  const movement = {
    id: mvId,
    tenantId: TENANT_A,
    transactionId: txId,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    direction: StockMovementDirection.In,
    bucket: StockBucket.Available,
    quantity: '5000',
    reversesMovementId: null,
  };

  const validRef: BatchLinkedMovementRef = {
    tenantId: TENANT_A,
    transactionId: txId,
    movementId: mvId,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    batchId: BATCH_1,
    quantity: '5000',
    direction: StockMovementDirection.In,
    bucket: StockBucket.Available,
    reversesMovementId: null,
    reversesBatchId: null,
  };

  assert.equal(validateBatchLinkedMovementCompat(movement, identity, validRef, TENANT_A).valid, true);

  // Reject cross-tenant, wrong product, wrong baseUnit, qty mismatch
  assert.equal(validateBatchLinkedMovementCompat(movement, identity, validRef, TENANT_B).valid, false);
  assert.equal(
    validateBatchLinkedMovementCompat(movement, makeIdentity({ productId: PROD_2 }), validRef, TENANT_A).valid,
    false,
  );
  assert.equal(
    validateBatchLinkedMovementCompat(movement, makeIdentity({ baseUnitId: UNIT_KG }), validRef, TENANT_A).valid,
    false,
  );
  assert.equal(
    validateBatchLinkedMovementCompat(movement, identity, { ...validRef, quantity: '4000' }, TENANT_A).valid,
    false,
  );

  // Reversal MUST preserve original reversesMovementId and reversesBatchId
  const revMovement = {
    ...movement,
    id: revMvId,
    direction: StockMovementDirection.Out,
    reversesMovementId: mvId,
  };
  const validRevRef: BatchLinkedMovementRef = {
    ...validRef,
    movementId: revMvId,
    direction: StockMovementDirection.Out,
    reversesMovementId: mvId,
    reversesBatchId: BATCH_1,
  };
  assert.equal(validateBatchLinkedMovementCompat(revMovement, identity, validRevRef, TENANT_A).valid, true);

  const badRevRef: BatchLinkedMovementRef = {
    ...validRevRef,
    reversesBatchId: asBatchId('batch-other'),
  };
  const revFail = validateBatchLinkedMovementCompat(revMovement, identity, badRevRef, TENANT_A);
  assert.equal(revFail.valid, false);
  if (!revFail.valid) assert.equal(revFail.code, BatchErrorCode.ReversalBatchMismatch);
});
