import assert from 'node:assert/strict';
import test from 'node:test';

import {
  asBatchId,
  asProductId,
  asUnitId,
  asWarehouseId,
  InventoryReferenceType,
  UNRESOLVED_WAREHOUSE_POLICY_DECISIONS,
  validateCreateWarehouseRequestDto,
  validateInventoryPositionIdentity,
  validateWarehouseAttributionRef,
  validateWarehouseCode,
  validateWarehouseId,
  validateWarehouseIdentity,
  validateWarehouseLifecycleState,
  validateWarehouseLifecycleStatus,
  validateWarehouseRecord,
  WAREHOUSE_PERMISSIONS,
  WarehouseErrorCode,
  WarehouseLifecycleStatus,
  type TenantId,
} from '../src/shared/index.ts';
import {
  asOrderReferenceId,
  asReservationId,
  type ReservationIdentity,
} from '../src/shared/inventoryReservation.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const WH_ID = asWarehouseId('wh-khi-01');
const PROD_1 = asProductId('prod-100');
const BATCH_1 = asBatchId('batch-2027-a');
const UNIT_EA = asUnitId('unit-ea');

test('valid warehouse identity, lifecycle state, record, and request DTO pass structural validation', () => {
  const dtoRes = validateCreateWarehouseRequestDto({
    code: 'Khi-Main-01',
    nameEn: 'Karachi Main Warehouse',
    nameUr: 'کراچی مین گودام',
  });
  assert.equal(dtoRes.valid, true);
  // Verbatim code preservation: no silent uppercase normalization or trimming
  assert.equal(dtoRes.value.code, 'Khi-Main-01');
  assert.equal(Object.isFrozen(dtoRes.value), true);

  const dtoNoUrdu = validateCreateWarehouseRequestDto({
    code: 'LHR-02',
    nameEn: 'Lahore Depot',
  });
  assert.equal(dtoNoUrdu.valid, true);
  assert.equal(dtoNoUrdu.value.nameUr, null);

  const identityRes = validateWarehouseIdentity({
    id: WH_ID,
    tenantId: TENANT_A,
    code: 'Khi-Main-01',
    nameEn: 'Karachi Main Warehouse',
    nameUr: null,
  });
  assert.equal(identityRes.valid, true);
  assert.equal(identityRes.value.id, WH_ID);
  assert.equal(identityRes.value.tenantId, TENANT_A);
  assert.equal(identityRes.value.code, 'Khi-Main-01');

  const lifecycleRes = validateWarehouseLifecycleState({
    status: WarehouseLifecycleStatus.Active,
    statusReason: null,
    version: 1,
    updatedAt: '2026-12-20T06:30:00.000Z',
    updatedBy: 'user-admin',
  });
  assert.equal(lifecycleRes.valid, true);

  const recordRes = validateWarehouseRecord({
    identity: identityRes.value,
    lifecycle: lifecycleRes.value,
    createdAt: '2026-12-20T06:30:00.000Z',
    createdBy: 'user-admin',
  });
  assert.equal(recordRes.valid, true);
  assert.equal(recordRes.value.lifecycle.status, WarehouseLifecycleStatus.Active);
});

test('malformed, incomplete, coerced, and unknown-field warehouse contracts fail closed', () => {
  assert.equal(validateWarehouseId('').valid, false);
  assert.equal(validateWarehouseId(' wh-1').valid, false);
  assert.equal(validateWarehouseId(123).valid, false);

  assert.equal(validateWarehouseCode('').valid, false);
  assert.equal(validateWarehouseCode(' WH-01').valid, false);
  assert.equal(validateWarehouseCode('WH-01 ').valid, false);
  assert.equal(validateWarehouseCode('WH\n01').valid, false);
  assert.equal(validateWarehouseCode(42).valid, false);
  assert.equal(validateWarehouseCode('A'.repeat(65)).valid, false);

  // Client DTO rejects server-controlled fields (tenantId, id, status, version)
  const dtoWithTenant = validateCreateWarehouseRequestDto({
    code: 'WH-01',
    nameEn: 'Main',
    tenantId: TENANT_A,
  });
  assert.equal(dtoWithTenant.valid, false);
  assert.equal(dtoWithTenant.code, WarehouseErrorCode.UnknownField);

  const dtoWithId = validateCreateWarehouseRequestDto({
    id: WH_ID,
    code: 'WH-01',
    nameEn: 'Main',
  });
  assert.equal(dtoWithId.valid, false);
  assert.equal(dtoWithId.code, WarehouseErrorCode.UnknownField);

  assert.equal(validateCreateWarehouseRequestDto(null).valid, false);
  assert.equal(validateCreateWarehouseRequestDto([]).valid, false);

  // Incomplete or unknown fields on internal identity & record
  const badIdentity = validateWarehouseIdentity({
    id: WH_ID,
    tenantId: TENANT_A,
    code: 'WH-01',
    nameEn: 'Main',
    nameUr: null,
    isDefault: true,
  });
  assert.equal(badIdentity.valid, false);
  assert.equal(badIdentity.code, WarehouseErrorCode.UnknownField);

  const missingNameUr = validateWarehouseIdentity({
    id: WH_ID,
    tenantId: TENANT_A,
    code: 'WH-01',
    nameEn: 'Main',
  });
  assert.equal(missingNameUr.valid, false);

  const badVersion = validateWarehouseLifecycleState({
    status: WarehouseLifecycleStatus.Active,
    statusReason: null,
    version: 1.5,
    updatedAt: '2026-12-20T06:30:00.000Z',
    updatedBy: 'user-admin',
  });
  assert.equal(badVersion.valid, false);

  const badTimestamp = validateWarehouseLifecycleState({
    status: WarehouseLifecycleStatus.Inactive,
    statusReason: 'Closed',
    version: 2,
    updatedAt: '2026-12-20',
    updatedBy: 'user-admin',
  });
  assert.equal(badTimestamp.valid, false);
});

test('invalid warehouse lifecycle values are rejected strictly', () => {
  assert.equal(validateWarehouseLifecycleStatus('active').valid, true);
  assert.equal(validateWarehouseLifecycleStatus('inactive').valid, true);

  for (const invalid of ['ACTIVE', 'INACTIVE', 'draft', 'archived', 'deactivating', '', null, 1]) {
    const res = validateWarehouseLifecycleStatus(invalid);
    assert.equal(res.valid, false);
    assert.equal(res.code, WarehouseErrorCode.InvalidStatus);
  }
});

test('discriminated InventoryPositionIdentity enforces batch vs non-batch consistency', () => {
  const batchPos = validateInventoryPositionIdentity({
    trackingMode: 'batch_tracked',
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    productId: PROD_1,
    batchId: BATCH_1,
  });
  assert.equal(batchPos.valid, true);
  assert.equal(batchPos.value.trackingMode, 'batch_tracked');
  assert.equal(batchPos.value.batchId, BATCH_1);

  const nonBatchPos = validateInventoryPositionIdentity({
    trackingMode: 'non_batch',
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    productId: PROD_1,
    batchId: null,
  });
  assert.equal(nonBatchPos.valid, true);
  assert.equal(nonBatchPos.value.trackingMode, 'non_batch');
  assert.equal(nonBatchPos.value.batchId, null);

  // batch_tracked with null or missing batchId fails
  const batchNull = validateInventoryPositionIdentity({
    trackingMode: 'batch_tracked',
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    productId: PROD_1,
    batchId: null,
  });
  assert.equal(batchNull.valid, false);
  assert.equal(batchNull.code, WarehouseErrorCode.BatchIdentityMismatch);

  const batchMissing = validateInventoryPositionIdentity({
    trackingMode: 'batch_tracked',
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    productId: PROD_1,
  });
  assert.equal(batchMissing.valid, false);
  assert.equal(batchMissing.code, WarehouseErrorCode.BatchIdentityMismatch);

  // non_batch with non-null or undefined batchId fails
  const nonBatchWithId = validateInventoryPositionIdentity({
    trackingMode: 'non_batch',
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    productId: PROD_1,
    batchId: BATCH_1,
  });
  assert.equal(nonBatchWithId.valid, false);
  assert.equal(nonBatchWithId.code, WarehouseErrorCode.BatchIdentityMismatch);

  const nonBatchUndef = validateInventoryPositionIdentity({
    trackingMode: 'non_batch',
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    productId: PROD_1,
  });
  assert.equal(nonBatchUndef.valid, false);
  assert.equal(nonBatchUndef.code, WarehouseErrorCode.BatchIdentityMismatch);

  // Invalid tracking mode and unknown field fail
  const badMode = validateInventoryPositionIdentity({
    trackingMode: 'serialized',
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    productId: PROD_1,
    batchId: BATCH_1,
  });
  assert.equal(badMode.valid, false);
  assert.equal(badMode.code, WarehouseErrorCode.InvalidTrackingMode);

  const unknownField = validateInventoryPositionIdentity({
    trackingMode: 'non_batch',
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    productId: PROD_1,
    batchId: null,
    availableQty: '1000',
  });
  assert.equal(unknownField.valid, false);
  assert.equal(unknownField.code, WarehouseErrorCode.UnknownField);
});

test('warehouse attribution ref validates structurally without implying ledger enforcement', () => {
  const validRef = validateWarehouseAttributionRef({
    tenantId: TENANT_A,
    warehouseId: WH_ID,
  });
  assert.equal(validRef.valid, true);
  assert.equal(validRef.value.tenantId, TENANT_A);
  assert.equal(validRef.value.warehouseId, WH_ID);

  assert.equal(validateWarehouseAttributionRef({ tenantId: TENANT_A }).valid, false);
  assert.equal(validateWarehouseAttributionRef({ warehouseId: WH_ID }).valid, false);
  assert.equal(validateWarehouseAttributionRef({ tenantId: '', warehouseId: WH_ID }).valid, false);
  assert.equal(validateWarehouseAttributionRef(null).valid, false);

  const extraField = validateWarehouseAttributionRef({
    tenantId: TENANT_A,
    warehouseId: WH_ID,
    authorized: true,
  });
  assert.equal(extraField.valid, false);
  assert.equal(extraField.code, WarehouseErrorCode.UnknownField);
});

test('compatibility with existing product, batch, and reservation identities plus unresolved policy register', () => {
  const reservationIdentity: ReservationIdentity = {
    id: asReservationId('res-compat-1'),
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    referenceType: InventoryReferenceType.Order,
    referenceId: asOrderReferenceId('ord-compat-1'),
    referenceLineId: 'line-1',
  };

  // Existing reservation identity plugs cleanly alongside InventoryPositionIdentity
  const pos = validateInventoryPositionIdentity({
    trackingMode: 'batch_tracked',
    tenantId: reservationIdentity.tenantId,
    warehouseId: WH_ID,
    productId: reservationIdentity.productId,
    batchId: BATCH_1,
  });
  assert.equal(pos.valid, true);
  assert.equal(pos.value.tenantId, reservationIdentity.tenantId);
  assert.equal(pos.value.productId, reservationIdentity.productId);
  assert.equal(pos.value.batchId, BATCH_1);

  assert.equal(new Set(Object.values(WAREHOUSE_PERMISSIONS)).size, 4);
  assert.equal(UNRESOLVED_WAREHOUSE_POLICY_DECISIONS.length, 7);
});
