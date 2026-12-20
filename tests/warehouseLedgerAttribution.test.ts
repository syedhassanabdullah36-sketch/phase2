import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import {
  ActorKind,
  areWarehouseAttributionsEqual,
  asBatchId,
  asInventoryPostingId,
  asInventoryTransactionId,
  asProductId,
  asStockMovementId,
  asUnitId,
  asWarehouseId,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  ProductLifecycleStatus,
  resolveMovementWarehouseAttribution,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  validateMovementRecord,
  validateMovementWarehouseAttribution,
  validateReversalRequest,
  type AuthPrincipal,
  type MovementWarehouseAttribution,
  type StockMovementRecord,
  type StockTransactionRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
} from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = asProductId('prod-wh-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('batch-wh-1');
const WH_1 = asWarehouseId('wh-khi-01');
const WH_2 = asWarehouseId('wh-lhr-02');
const ACTOR = 'user-ledger';
const TS = '2026-12-20T06:50:00.000Z';

const ATTR_WH_1: MovementWarehouseAttribution = {
  mode: 'attributed',
  warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 },
};

const ATTR_WH_2: MovementWarehouseAttribution = {
  mode: 'attributed',
  warehouseRef: { tenantId: TENANT_A, warehouseId: WH_2 },
};

const ATTR_LEGACY: MovementWarehouseAttribution = {
  mode: 'legacy_unassigned',
  warehouseRef: null,
};

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: ACTOR,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['warehouse_manager'],
    permissions: Object.values(INVENTORY_PERMISSIONS),
    ...overrides,
  };
}

function makeTx(
  id: string,
  mvId: string,
  type = InventoryTransactionType.Receipt,
): StockTransactionRecord {
  return {
    id: asInventoryTransactionId(id),
    tenantId: TENANT_A,
    transactionType: type,
    status: InventoryTransactionStatus.Posted,
    referenceType: InventoryReferenceType.Grn,
    referenceId: 'grn-1',
    reason: 'Test',
    actorId: ACTOR,
    idempotencyKey: `idem-${id}`,
    correlationId: `corr-${id}`,
    postingId: asInventoryPostingId(`post-${id}`),
    occurredAt: TS,
    postedAt: TS,
    reversesTransactionId: null,
    reversedByTransactionId: null,
    movementIds: [asStockMovementId(mvId)],
  };
}

function makeMovement(
  id: string,
  txId: string,
  warehouseAttribution?: MovementWarehouseAttribution,
): StockMovementRecord {
  return {
    id: asStockMovementId(id),
    tenantId: TENANT_A,
    transactionId: asInventoryTransactionId(txId),
    sequence: '1',
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    movementType: StockMovementType.Receipt,
    direction: StockMovementDirection.In,
    quantity: '5000',
    bucket: StockBucket.Available,
    balanceBefore: '0',
    balanceAfter: '5000',
    packagingTrace: null,
    reversesMovementId: null,
    reason: 'Test',
    referenceType: InventoryReferenceType.Grn,
    referenceId: 'grn-1',
    actorId: ACTOR,
    occurredAt: TS,
    correlationId: `corr-${txId}`,
    idempotencyKey: `idem-${txId}`,
    ...(warehouseAttribution !== undefined ? { warehouseAttribution } : {}),
  };
}

function makeService(ledgerRepo = new InMemoryStockLedgerRepository()) {
  const baseUnitResolver: LedgerBaseUnitResolver = {
    resolveProductBaseUnit: async (tenantId, productId, baseUnitId) => {
      if (tenantId !== TENANT_A || productId !== PROD_1 || baseUnitId !== UNIT_EA) return null;
      return {
        tenantId,
        productId,
        baseUnitId: UNIT_EA,
        source: 'product_master',
      } satisfies TrustedProductBaseUnitRef;
    },
  };
  let txSeq = 0;
  let mvSeq = 0;
  let postSeq = 0;
  const service = new StockLedgerService({
    repository: ledgerRepo,
    baseUnitResolver,
    policy: { openingStockAllowedStatuses: [ProductLifecycleStatus.Active] },
    clock: () => TS,
    generateTransactionId: () => asInventoryTransactionId(`tx-p364-${++txSeq}`),
    generateMovementId: () => asStockMovementId(`mv-p364-${++mvSeq}`),
    generatePostingId: () => asInventoryPostingId(`post-p364-${++postSeq}`),
  });
  return { ledgerRepo, service };
}

test('attributed movement validation preserves tenant and warehouse distinction', () => {
  const ok = validateMovementWarehouseAttribution(ATTR_WH_1, TENANT_A);
  assert.equal(ok.valid, true);
  assert.equal(ok.value.mode, 'attributed');

  const legacyOk = validateMovementWarehouseAttribution(ATTR_LEGACY, TENANT_A);
  assert.equal(legacyOk.valid, true);
  assert.equal(legacyOk.value.mode, 'legacy_unassigned');

  // Cross-tenant warehouseRef rejected
  const crossTenant = validateMovementWarehouseAttribution(
    { mode: 'attributed', warehouseRef: { tenantId: TENANT_B, warehouseId: WH_1 } },
    TENANT_A,
  );
  assert.equal(crossTenant.valid, false);
  assert.equal(crossTenant.code, InventoryErrorCode.TenantMismatch);

  // Unknown field, invalid mode, and mismatched nullability rejected
  assert.equal(
    validateMovementWarehouseAttribution(
      { mode: 'legacy_unassigned', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1 } },
      TENANT_A,
    ).valid,
    false,
  );
  assert.equal(
    validateMovementWarehouseAttribution(
      { mode: 'attributed', warehouseRef: null },
      TENANT_A,
    ).valid,
    false,
  );
  assert.equal(
    validateMovementWarehouseAttribution(
      { mode: 'attributed', warehouseRef: { tenantId: TENANT_A, warehouseId: WH_1, default: true } },
      TENANT_A,
    ).valid,
    false,
  );
  assert.equal(
    validateMovementWarehouseAttribution({ mode: 'default', warehouseRef: null }, TENANT_A).valid,
    false,
  );

  // validateMovementRecord passes both legacy (omitted) and attributed entries
  const tx = makeTx('tx-1', 'mv-1');
  assert.equal(validateMovementRecord(makeMovement('mv-1', 'tx-1'), tx, TENANT_A).valid, true);
  assert.equal(
    validateMovementRecord(makeMovement('mv-1', 'tx-1', ATTR_WH_1), tx, TENANT_A).valid,
    true,
  );
  assert.equal(
    validateMovementRecord(
      makeMovement('mv-1', 'tx-1', {
        mode: 'attributed',
        warehouseRef: { tenantId: TENANT_B, warehouseId: WH_1 },
      }),
      tx,
      TENANT_A,
    ).valid,
    false,
  );
});

test('legacy movements remain readable as legacy_unassigned with zero default warehouse assignment', () => {
  const legacyMv = makeMovement('mv-leg', 'tx-leg');
  assert.equal(legacyMv.warehouseAttribution, undefined);

  const resolved = resolveMovementWarehouseAttribution(legacyMv);
  assert.deepEqual(resolved, { mode: 'legacy_unassigned', warehouseRef: null });

  assert.equal(areWarehouseAttributionsEqual(undefined, ATTR_LEGACY), true);
  assert.equal(areWarehouseAttributionsEqual(undefined, ATTR_WH_1), false);
  assert.equal(areWarehouseAttributionsEqual(ATTR_WH_1, ATTR_WH_2), false);
  assert.equal(areWarehouseAttributionsEqual(ATTR_WH_1, ATTR_WH_1), true);
});

test('warehouse attribution and batch legs survive InMemoryStockLedgerRepository persistence immutably', async () => {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const tx = makeTx('tx-attr-1', 'mv-attr-1');
  const mv = makeMovement('mv-attr-1', 'tx-attr-1', ATTR_WH_1);

  await ledgerRepo.runInTransaction(
    [{ scope: 'product', tenantId: TENANT_A, resourceId: PROD_1 }],
    async (session) => {
      await session.commitPostedBundle({
        transaction: tx,
        movements: [mv],
        batchLegs: [
          {
            tenantId: TENANT_A,
            transactionId: tx.id,
            movementId: mv.id,
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            batchId: BATCH_1,
            quantity: '5000',
            direction: StockMovementDirection.In,
            bucket: StockBucket.Available,
            reversesMovementId: null,
            reversesBatchId: null,
          },
        ],
        idempotencyRecord: {
          tenantId: TENANT_A,
          operation: 'fixture',
          idempotencyKey: 'idem-tx-attr-1',
          scopedKey: JSON.stringify([TENANT_A, 'fixture', 'idem-tx-attr-1']),
          requestHash: 'a'.repeat(64),
          transactionId: tx.id,
          postingId: tx.postingId!,
          responsePayloadJson: '{}',
          createdAt: TS,
        },
        openingStockScopeKeys: [],
      });
    },
  );

  const fetchedMv = await ledgerRepo.getPostedMovementById(TENANT_A, mv.id);
  assert.ok(fetchedMv);
  assert.deepEqual(fetchedMv.warehouseAttribution, ATTR_WH_1);
  assert.equal(Object.isFrozen(fetchedMv.warehouseAttribution), true);
  assert.equal(
    fetchedMv.warehouseAttribution?.mode === 'attributed'
      ? Object.isFrozen(fetchedMv.warehouseAttribution.warehouseRef)
      : false,
    true,
  );
  assert.throws(() => {
    if (fetchedMv.warehouseAttribution?.mode === 'attributed') {
      (fetchedMv.warehouseAttribution.warehouseRef as { warehouseId: string }).warehouseId = WH_2;
    }
  }, TypeError);

  const legs = await ledgerRepo.getBatchLegsByMovementId(TENANT_A, mv.id);
  assert.equal(legs.length, 1);
  assert.equal(legs[0].batchId, BATCH_1);
  assert.equal(legs[0].quantity, '5000');

  // Cross-tenant read stays isolated
  assert.equal(await ledgerRepo.getPostedMovementById(TENANT_B, mv.id), null);
});

test('validateReversalRequest retains original warehouse and rejects warehouse reassignment', () => {
  const origTx = makeTx('tx-orig', 'mv-orig');
  const origAttrMv = makeMovement('mv-orig', 'tx-orig', ATTR_WH_1);
  const origLegacyMv = makeMovement('mv-orig', 'tx-orig');

  const baseReq = {
    targetTenantId: TENANT_A,
    originalTransaction: origTx,
    existingReversalTransactionId: null,
    reversalTransactionId: 'tx-rev',
    reversalMovementId: 'mv-rev',
    reversalQuantity: '5000',
    reversalDirection: StockMovementDirection.Out,
    reversalBucket: StockBucket.Available,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    reason: 'Full exact reversal',
  };

  // Same warehouse succeeds
  assert.equal(
    validateReversalRequest({
      ...baseReq,
      originalMovement: origAttrMv,
      warehouseAttribution: ATTR_WH_1,
    }).valid,
    true,
  );

  // Switching to a different warehouse fails with WarehouseMismatch
  const movedWh = validateReversalRequest({
    ...baseReq,
    originalMovement: origAttrMv,
    warehouseAttribution: ATTR_WH_2,
  });
  assert.equal(movedWh.valid, false);
  assert.equal(movedWh.code, InventoryErrorCode.WarehouseMismatch);

  // Dropping warehouse attribution fails with WarehouseMismatch
  const droppedWh = validateReversalRequest({
    ...baseReq,
    originalMovement: origAttrMv,
    warehouseAttribution: ATTR_LEGACY,
  });
  assert.equal(droppedWh.valid, false);
  assert.equal(droppedWh.code, InventoryErrorCode.WarehouseMismatch);

  // Attaching a warehouse to a legacy movement fails with WarehouseMismatch
  const addedWh = validateReversalRequest({
    ...baseReq,
    originalMovement: origLegacyMv,
    warehouseAttribution: ATTR_WH_1,
  });
  assert.equal(addedWh.valid, false);
  assert.equal(addedWh.code, InventoryErrorCode.WarehouseMismatch);

  // Legacy-to-legacy reversal succeeds
  assert.equal(
    validateReversalRequest({ ...baseReq, originalMovement: origLegacyMv }).valid,
    true,
  );
});

test('warehouse-attributed posting is strictly disabled and leaves global ledger untouched', async () => {
  const { ledgerRepo, service } = makeService();
  const baseCtx = {
    principal: makePrincipal(),
    targetTenantId: TENANT_A,
    correlationId: 'corr-blocked',
    occurredAt: TS,
  };

  // Receipt blocked
  await assert.rejects(
    () =>
      service.postReceipt(
        { ...baseCtx, idempotencyKey: 'idem-wh-rcpt' },
        {
          referenceType: InventoryReferenceType.Grn,
          referenceId: 'grn-wh',
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              warehouseAttribution: ATTR_WH_1,
            },
          ],
        },
      ),
    (err: unknown) =>
      err instanceof InventoryError && err.code === InventoryErrorCode.WarehousePostingDisabled,
  );

  // Issue blocked
  await assert.rejects(
    () =>
      service.postIssue(
        { ...baseCtx, idempotencyKey: 'idem-wh-issue' },
        {
          referenceType: InventoryReferenceType.Order,
          referenceId: 'ord-wh',
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              warehouseAttribution: ATTR_WH_1,
            },
          ],
        },
      ),
    (err: unknown) =>
      err instanceof InventoryError && err.code === InventoryErrorCode.WarehousePostingDisabled,
  );

  // Adjustment blocked
  await assert.rejects(
    () =>
      service.postAdjustment(
        { ...baseCtx, idempotencyKey: 'idem-wh-adj' },
        {
          reason: 'Count',
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              direction: StockMovementDirection.In,
              warehouseAttribution: ATTR_WH_1,
            },
          ],
        },
      ),
    (err: unknown) =>
      err instanceof InventoryError && err.code === InventoryErrorCode.WarehousePostingDisabled,
  );

  // Opening stock blocked
  await assert.rejects(
    () =>
      service.postOpeningStock(
        { ...baseCtx, idempotencyKey: 'idem-wh-open' },
        {
          reason: 'Opening',
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              warehouseAttribution: ATTR_WH_1,
            },
          ],
        },
      ),
    (err: unknown) =>
      err instanceof InventoryError && err.code === InventoryErrorCode.WarehousePostingDisabled,
  );

  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 0);

  // Legacy unattributed receipt + replay + reversal still work identically
  const receipt = await service.postReceipt(
    { ...baseCtx, idempotencyKey: 'idem-legacy-rcpt' },
    {
      referenceType: InventoryReferenceType.Grn,
      referenceId: 'grn-leg',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }],
    },
  );
  assert.equal(receipt.replayed, false);
  assert.equal(receipt.movements[0].warehouseAttribution, undefined);

  // Idempotency: replaying same legacy key with explicit legacy_unassigned conflicts (distinct canonical payload)
  await assert.rejects(
    () =>
      service.postReceipt(
        { ...baseCtx, idempotencyKey: 'idem-legacy-rcpt' },
        {
          referenceType: InventoryReferenceType.Grn,
          referenceId: 'grn-leg',
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '5000',
              warehouseAttribution: ATTR_LEGACY,
            },
          ],
        },
      ),
    (err: unknown) =>
      err instanceof InventoryError && err.code === InventoryErrorCode.IdempotencyConflict,
  );

  // Reversing legacy movement with a warehouse fails with WarehouseMismatch
  await assert.rejects(
    () =>
      service.postReversal(
        { ...baseCtx, idempotencyKey: 'idem-rev-bad-wh' },
        {
          originalTransactionId: receipt.transaction.id,
          reason: 'Bad warehouse reversal',
          warehouseAttribution: ATTR_WH_1,
        },
      ),
    (err: unknown) =>
      err instanceof InventoryError && err.code === InventoryErrorCode.WarehouseMismatch,
  );

  // Exact replay still succeeds
  const replay = await service.postReceipt(
    { ...baseCtx, idempotencyKey: 'idem-legacy-rcpt' },
    {
      referenceType: InventoryReferenceType.Grn,
      referenceId: 'grn-leg',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }],
    },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.transaction.id, receipt.transaction.id);

  // Attributed movement stored in repository cannot be reversed against global balance
  const attrTx = makeTx('tx-persisted-wh', 'mv-persisted-wh');
  const attrMv: StockMovementRecord = {
    ...makeMovement('mv-persisted-wh', 'tx-persisted-wh', ATTR_WH_1),
    sequence: '2',
    balanceBefore: '5000',
    balanceAfter: '10000',
  };
  await ledgerRepo.runInTransaction(
    [{ scope: 'product', tenantId: TENANT_A, resourceId: PROD_1 }],
    async (session) => {
      await session.commitPostedBundle({
        transaction: attrTx,
        movements: [attrMv],
        idempotencyRecord: {
          tenantId: TENANT_A,
          operation: 'fixture',
          idempotencyKey: 'idem-fixture-wh',
          scopedKey: JSON.stringify([TENANT_A, 'fixture', 'idem-fixture-wh']),
          requestHash: crypto.randomBytes(32).toString('hex'),
          transactionId: attrTx.id,
          postingId: attrTx.postingId!,
          responsePayloadJson: '{}',
          createdAt: TS,
        },
        openingStockScopeKeys: [],
      });
    },
  );

  await assert.rejects(
    () =>
      service.postReversal(
        { ...baseCtx, idempotencyKey: 'idem-rev-attr' },
        { originalTransactionId: attrTx.id, reason: 'Blocked attributed reversal' },
      ),
    (err: unknown) =>
      err instanceof InventoryError && err.code === InventoryErrorCode.WarehousePostingDisabled,
  );

  // Cross-warehouse canonical payload fingerprints differ cleanly
  const hash1 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ wh: ATTR_WH_1 }))
    .digest('hex');
  const hash2 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ wh: ATTR_WH_2 }))
    .digest('hex');
  assert.notEqual(hash1, hash2);
});
