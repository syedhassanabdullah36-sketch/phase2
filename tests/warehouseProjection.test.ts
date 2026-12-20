import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

import {
  ActorKind,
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
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  type AuthPrincipal,
  type BatchLinkedMovementRef,
  type MovementWarehouseAttribution,
  type StockMovementRecord,
  type StockTransactionRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import type { StockLedgerRepository } from '../server/modules/core-distribution/inventory/repository.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
} from '../server/modules/core-distribution/inventory/service.ts';
import {
  buildWarehouseProjectionPositionKey,
  evaluateWarehousePositionFreshness,
  InMemoryWarehouseStockProjectionStore,
  WarehouseStockProjectionService,
  type WarehouseProjectionPositionIdentity,
  type WarehouseProjectionRequestContext,
} from '../server/modules/core-distribution/inventory/warehouseProjection.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = asProductId('prod-wh-proj-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('batch-proj-1');
const BATCH_2 = asBatchId('batch-proj-2');
const WH_1 = asWarehouseId('wh-khi-01');
const WH_2 = asWarehouseId('wh-lhr-02');
const ACTOR = 'user-proj-test';
const TS = '2026-12-20T06:55:00.000Z';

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

function makeCtx(tenantId: TenantId = TENANT_A): WarehouseProjectionRequestContext {
  return {
    principal: makePrincipal({ tenantId }),
    targetTenantId: tenantId,
  };
}

function makeTx(
  id: string,
  mvId: string,
  type = InventoryTransactionType.Receipt,
  reversesTransactionId: string | null = null,
): StockTransactionRecord {
  return {
    id: asInventoryTransactionId(id),
    tenantId: TENANT_A,
    transactionType: type,
    status: InventoryTransactionStatus.Posted,
    referenceType: InventoryReferenceType.Grn,
    referenceId: `ref-${id}`,
    reason: 'P3.6.5 fixture',
    actorId: ACTOR,
    idempotencyKey: `idem-${id}`,
    correlationId: `corr-${id}`,
    postingId: asInventoryPostingId(`post-${id}`),
    occurredAt: TS,
    postedAt: TS,
    reversesTransactionId: reversesTransactionId ? asInventoryTransactionId(reversesTransactionId) : null,
    reversedByTransactionId: null,
    movementIds: [asStockMovementId(mvId)],
  };
}

interface MovementFixtureOpts {
  readonly id: string;
  readonly txId: string;
  readonly sequence: string;
  readonly direction?: StockMovementDirection;
  readonly movementType?: StockMovementType;
  readonly bucket?: StockBucket;
  readonly quantity: string;
  readonly balanceBefore: string;
  readonly balanceAfter: string;
  readonly reversesMovementId?: string | null;
  readonly warehouseAttribution?: MovementWarehouseAttribution;
  readonly tenantId?: TenantId;
}

function makeMovement(opts: MovementFixtureOpts): StockMovementRecord {
  return {
    id: asStockMovementId(opts.id),
    tenantId: opts.tenantId ?? TENANT_A,
    transactionId: asInventoryTransactionId(opts.txId),
    sequence: opts.sequence,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    movementType: opts.movementType ?? StockMovementType.Receipt,
    direction: opts.direction ?? StockMovementDirection.In,
    quantity: opts.quantity,
    bucket: opts.bucket ?? StockBucket.Available,
    balanceBefore: opts.balanceBefore,
    balanceAfter: opts.balanceAfter,
    packagingTrace: null,
    reversesMovementId: opts.reversesMovementId ? asStockMovementId(opts.reversesMovementId) : null,
    reason: 'P3.6.5 fixture',
    referenceType: InventoryReferenceType.Grn,
    referenceId: `ref-${opts.txId}`,
    actorId: ACTOR,
    occurredAt: TS,
    correlationId: `corr-${opts.txId}`,
    idempotencyKey: `idem-${opts.txId}`,
    ...(opts.warehouseAttribution !== undefined
      ? { warehouseAttribution: opts.warehouseAttribution }
      : {}),
  };
}

function makeBatchLeg(
  mv: StockMovementRecord,
  batchId: ReturnType<typeof asBatchId>,
  quantity: string,
): BatchLinkedMovementRef {
  return {
    tenantId: mv.tenantId,
    transactionId: mv.transactionId,
    movementId: mv.id,
    productId: mv.productId,
    baseUnitId: mv.baseUnitId,
    batchId,
    quantity,
    direction: mv.direction,
    bucket: mv.bucket,
    reversesMovementId: mv.reversesMovementId,
    reversesBatchId: mv.reversesMovementId ? batchId : null,
  };
}

async function commitFixture(
  repo: InMemoryStockLedgerRepository,
  tx: StockTransactionRecord,
  movements: readonly StockMovementRecord[],
  batchLegs: readonly BatchLinkedMovementRef[] = [],
): Promise<void> {
  await repo.runInTransaction(
    [{ scope: 'product', tenantId: tx.tenantId, resourceId: movements[0].productId }],
    async (session) => {
      await session.commitPostedBundle({
        transaction: tx,
        movements,
        batchLegs: batchLegs.length > 0 ? batchLegs : undefined,
        idempotencyRecord: {
          tenantId: tx.tenantId,
          operation: 'p365_fixture',
          idempotencyKey: tx.idempotencyKey,
          scopedKey: JSON.stringify([tx.tenantId, 'p365_fixture', tx.idempotencyKey]),
          requestHash: crypto.createHash('sha256').update(tx.id).digest('hex'),
          transactionId: tx.id,
          postingId: tx.postingId!,
          responsePayloadJson: '{}',
          createdAt: TS,
        },
        openingStockScopeKeys: [],
      });
    },
  );
}

function makeStack(ledgerRepo = new InMemoryStockLedgerRepository()) {
  const store = new InMemoryWarehouseStockProjectionStore();
  let rebuildCounter = 0;
  const service = new WarehouseStockProjectionService({
    ledgerRepository: ledgerRepo,
    store,
    clock: () => TS,
    generateRebuildId: () => `wh-rebuild-${++rebuildCounter}`,
  });
  return { ledgerRepo, store, service };
}

function makeLedgerService(ledgerRepo: InMemoryStockLedgerRepository) {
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
  return new StockLedgerService({
    repository: ledgerRepo,
    baseUnitResolver,
    policy: { openingStockAllowedStatuses: [ProductLifecycleStatus.Active] },
    clock: () => TS,
    generateTransactionId: () => asInventoryTransactionId(`tx-leg-${++txSeq}`),
    generateMovementId: () => asStockMovementId(`mv-leg-${++mvSeq}`),
    generatePostingId: () => asInventoryPostingId(`post-leg-${++postSeq}`),
  });
}

function attrNonBatchKey(whId: ReturnType<typeof asWarehouseId>): string {
  const id: WarehouseProjectionPositionIdentity = {
    warehouseScope: 'attributed',
    position: {
      trackingMode: 'non_batch',
      tenantId: TENANT_A,
      warehouseId: whId,
      productId: PROD_1,
      batchId: null,
    },
  };
  return buildWarehouseProjectionPositionKey(id);
}

function attrBatchKey(
  whId: ReturnType<typeof asWarehouseId>,
  batchId: ReturnType<typeof asBatchId>,
): string {
  const id: WarehouseProjectionPositionIdentity = {
    warehouseScope: 'attributed',
    position: {
      trackingMode: 'batch_tracked',
      tenantId: TENANT_A,
      warehouseId: whId,
      productId: PROD_1,
      batchId,
    },
  };
  return buildWarehouseProjectionPositionKey(id);
}

function legacyNonBatchKey(): string {
  return buildWarehouseProjectionPositionKey({
    warehouseScope: 'legacy_unassigned',
    trackingMode: 'non_batch',
    tenantId: TENANT_A,
    warehouseId: null,
    productId: PROD_1,
    batchId: null,
  });
}

function legacyBatchKey(batchId: ReturnType<typeof asBatchId>): string {
  return buildWarehouseProjectionPositionKey({
    warehouseScope: 'legacy_unassigned',
    trackingMode: 'batch_tracked',
    tenantId: TENANT_A,
    warehouseId: null,
    productId: PROD_1,
    batchId,
  });
}

// ---------------------------------------------------------------------------
// 1. Same product in multiple warehouses
// ---------------------------------------------------------------------------

test('1. same product in multiple warehouses maintains isolated balances', async () => {
  const { ledgerRepo, store, service } = makeStack();
  assert.equal(store.isNonProductionAdapter, true);

  const mv1 = makeMovement({
    id: 'mv-1',
    txId: 'tx-1',
    sequence: '1',
    quantity: '5000',
    balanceBefore: '0',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-2',
    txId: 'tx-2',
    sequence: '2',
    quantity: '3000',
    balanceBefore: '5000',
    balanceAfter: '8000',
    warehouseAttribution: ATTR_WH_2,
  });
  const mv3 = makeMovement({
    id: 'mv-3',
    txId: 'tx-3',
    sequence: '3',
    direction: StockMovementDirection.Out,
    movementType: StockMovementType.Issue,
    quantity: '2000',
    balanceBefore: '8000',
    balanceAfter: '6000',
    warehouseAttribution: ATTR_WH_1,
  });

  await commitFixture(ledgerRepo, makeTx('tx-1', 'mv-1'), [mv1]);
  await commitFixture(ledgerRepo, makeTx('tx-2', 'mv-2'), [mv2]);
  await commitFixture(ledgerRepo, makeTx('tx-3', 'mv-3', InventoryTransactionType.Issue), [mv3]);

  const rebuilt = await service.rebuildProductFromLedger(makeCtx(), PROD_1);
  assert.equal(rebuilt.positionCount, 2);
  assert.equal(rebuilt.sourceMaxSequence, '3');

  const wh1Pos = store.getPosition(TENANT_A, attrNonBatchKey(WH_1));
  const wh2Pos = store.getPosition(TENANT_A, attrNonBatchKey(WH_2));
  assert.ok(wh1Pos && wh2Pos);
  assert.equal(wh1Pos.availableQty, '3000');
  assert.equal(wh1Pos.onHandQty, '3000');
  assert.equal(wh2Pos.availableQty, '3000');
  assert.equal(wh2Pos.onHandQty, '3000');
  assert.notEqual(wh1Pos.positionKey, wh2Pos.positionKey);

  // Tenant B sees zero positions (strict tenant isolation)
  assert.equal(store.listPositionsByProduct(TENANT_B, PROD_1).length, 0);
});

// ---------------------------------------------------------------------------
// 2. Same batch in multiple warehouses
// ---------------------------------------------------------------------------

test('2. same batch in multiple warehouses never shares a balance', async () => {
  const { ledgerRepo, store, service } = makeStack();

  const mv1 = makeMovement({
    id: 'mv-b1',
    txId: 'tx-b1',
    sequence: '1',
    quantity: '10000',
    balanceBefore: '0',
    balanceAfter: '10000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-b2',
    txId: 'tx-b2',
    sequence: '2',
    quantity: '4000',
    balanceBefore: '10000',
    balanceAfter: '14000',
    warehouseAttribution: ATTR_WH_2,
  });
  const mv3 = makeMovement({
    id: 'mv-b3',
    txId: 'tx-b3',
    sequence: '3',
    direction: StockMovementDirection.Out,
    movementType: StockMovementType.Issue,
    quantity: '1500',
    balanceBefore: '14000',
    balanceAfter: '12500',
    warehouseAttribution: ATTR_WH_2,
  });

  await commitFixture(ledgerRepo, makeTx('tx-b1', 'mv-b1'), [mv1], [makeBatchLeg(mv1, BATCH_1, '10000')]);
  await commitFixture(ledgerRepo, makeTx('tx-b2', 'mv-b2'), [mv2], [makeBatchLeg(mv2, BATCH_1, '4000')]);
  await commitFixture(
    ledgerRepo,
    makeTx('tx-b3', 'mv-b3', InventoryTransactionType.Issue),
    [mv3],
    [makeBatchLeg(mv3, BATCH_1, '1500')],
  );

  await service.rebuildProductFromLedger(makeCtx(), PROD_1);

  const wh1Batch = store.getPosition(TENANT_A, attrBatchKey(WH_1, BATCH_1));
  const wh2Batch = store.getPosition(TENANT_A, attrBatchKey(WH_2, BATCH_1));
  assert.ok(wh1Batch && wh2Batch);
  assert.equal(wh1Batch.availableQty, '10000');
  assert.equal(wh2Batch.availableQty, '2500');
  assert.equal(wh1Batch.identity.warehouseScope, 'attributed');
  assert.equal(wh2Batch.identity.warehouseScope, 'attributed');
  if (wh1Batch.identity.warehouseScope === 'attributed' && wh2Batch.identity.warehouseScope === 'attributed') {
    assert.equal(wh1Batch.identity.position.batchId, BATCH_1);
    assert.equal(wh2Batch.identity.position.batchId, BATCH_1);
    assert.notEqual(wh1Batch.identity.position.warehouseId, wh2Batch.identity.position.warehouseId);
  }
});

// ---------------------------------------------------------------------------
// 3. Batch versus non-batch identity
// ---------------------------------------------------------------------------

test('3. batch-tracked and non-batch positions remain strictly distinct in same warehouse', async () => {
  const { ledgerRepo, store, service } = makeStack();

  const mvNonBatch = makeMovement({
    id: 'mv-nb',
    txId: 'tx-nb',
    sequence: '1',
    quantity: '7000',
    balanceBefore: '0',
    balanceAfter: '7000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mvBatch = makeMovement({
    id: 'mv-bt',
    txId: 'tx-bt',
    sequence: '2',
    quantity: '5000',
    balanceBefore: '7000',
    balanceAfter: '12000',
    warehouseAttribution: ATTR_WH_1,
  });

  await commitFixture(ledgerRepo, makeTx('tx-nb', 'mv-nb'), [mvNonBatch]);
  await commitFixture(
    ledgerRepo,
    makeTx('tx-bt', 'mv-bt'),
    [mvBatch],
    [makeBatchLeg(mvBatch, BATCH_1, '2000'), makeBatchLeg(mvBatch, BATCH_2, '3000')],
  );

  await service.rebuildProductFromLedger(makeCtx(), PROD_1);
  const report = await service.reconcileProductReadOnly(makeCtx(), PROD_1);

  assert.equal(report.ok, true);
  assert.equal(report.nonBatchPositionCount, 1);
  assert.equal(report.batchPositionCount, 2);
  assert.equal(store.getPosition(TENANT_A, attrNonBatchKey(WH_1))?.availableQty, '7000');
  assert.equal(store.getPosition(TENANT_A, attrBatchKey(WH_1, BATCH_1))?.availableQty, '2000');
  assert.equal(store.getPosition(TENANT_A, attrBatchKey(WH_1, BATCH_2))?.availableQty, '3000');
});

// ---------------------------------------------------------------------------
// 4. Legacy unassigned entries
// ---------------------------------------------------------------------------

test('4. legacy unassigned entries (undefined and explicit) stay separate with zero default warehouse', async () => {
  const { ledgerRepo, store, service } = makeStack();

  const mvUndefined = makeMovement({
    id: 'mv-leg-u',
    txId: 'tx-leg-u',
    sequence: '1',
    quantity: '4000',
    balanceBefore: '0',
    balanceAfter: '4000',
  });
  const mvExplicitLegacy = makeMovement({
    id: 'mv-leg-e',
    txId: 'tx-leg-e',
    sequence: '2',
    quantity: '1000',
    balanceBefore: '4000',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_LEGACY,
  });
  const mvLegacyBatch = makeMovement({
    id: 'mv-leg-b',
    txId: 'tx-leg-b',
    sequence: '3',
    quantity: '2500',
    balanceBefore: '5000',
    balanceAfter: '7500',
  });
  const mvWh1 = makeMovement({
    id: 'mv-wh1',
    txId: 'tx-wh1',
    sequence: '4',
    quantity: '9000',
    balanceBefore: '7500',
    balanceAfter: '16500',
    warehouseAttribution: ATTR_WH_1,
  });

  await commitFixture(ledgerRepo, makeTx('tx-leg-u', 'mv-leg-u'), [mvUndefined]);
  await commitFixture(ledgerRepo, makeTx('tx-leg-e', 'mv-leg-e'), [mvExplicitLegacy]);
  await commitFixture(
    ledgerRepo,
    makeTx('tx-leg-b', 'mv-leg-b'),
    [mvLegacyBatch],
    [makeBatchLeg(mvLegacyBatch, BATCH_1, '2500')],
  );
  await commitFixture(ledgerRepo, makeTx('tx-wh1', 'mv-wh1'), [mvWh1]);

  await service.rebuildProductFromLedger(makeCtx(), PROD_1);
  const report = await service.reconcileProductReadOnly(makeCtx(), PROD_1);

  assert.equal(report.ok, true);
  assert.equal(report.attributedPositionCount, 1);
  assert.equal(report.legacyUnassignedPositionCount, 2);

  const legNb = store.getPosition(TENANT_A, legacyNonBatchKey());
  const legBt = store.getPosition(TENANT_A, legacyBatchKey(BATCH_1));
  const wh1Pos = store.getPosition(TENANT_A, attrNonBatchKey(WH_1));
  assert.ok(legNb && legBt && wh1Pos);
  assert.equal(legNb.identity.warehouseScope, 'legacy_unassigned');
  if (legNb.identity.warehouseScope === 'legacy_unassigned') {
    assert.equal(legNb.identity.warehouseId, null);
  }
  assert.equal(legNb.availableQty, '5000');
  assert.equal(legBt.availableQty, '2500');
  assert.equal(wh1Pos.availableQty, '9000');
});

// ---------------------------------------------------------------------------
// 5. Warehouse-preserving reversals
// ---------------------------------------------------------------------------

test('5. reversals must preserve original warehouse identity in incremental apply and reconciliation', async () => {
  const { store, service } = makeStack();

  const mvReceipt = makeMovement({
    id: 'mv-r1',
    txId: 'tx-r1',
    sequence: '1',
    quantity: '5000',
    balanceBefore: '0',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mvBadRev = makeMovement({
    id: 'mv-bad-rev',
    txId: 'tx-bad-rev',
    sequence: '2',
    direction: StockMovementDirection.Out,
    movementType: StockMovementType.Reversal,
    quantity: '5000',
    balanceBefore: '5000',
    balanceAfter: '0',
    reversesMovementId: 'mv-r1',
    warehouseAttribution: ATTR_WH_2,
  });
  const mvGoodRev = makeMovement({
    id: 'mv-good-rev',
    txId: 'tx-good-rev',
    sequence: '2',
    direction: StockMovementDirection.Out,
    movementType: StockMovementType.Reversal,
    quantity: '5000',
    balanceBefore: '5000',
    balanceAfter: '0',
    reversesMovementId: 'mv-r1',
    warehouseAttribution: ATTR_WH_1,
  });

  // Incremental apply accepts original, rejects mismatched warehouse reversal
  service.applyMovementIncremental(makeCtx(), mvReceipt);
  assert.throws(
    () => service.applyMovementIncremental(makeCtx(), mvBadRev),
    (err: unknown) => err instanceof InventoryError && err.code === InventoryErrorCode.WarehouseMismatch,
  );
  // WH_1 untouched, WH_2 not created
  assert.equal(store.getPosition(TENANT_A, attrNonBatchKey(WH_1))?.availableQty, '5000');
  assert.equal(store.getPosition(TENANT_A, attrNonBatchKey(WH_2)), null);

  // Matching warehouse reversal succeeds and nets WH_1 to zero
  service.applyMovementIncremental(makeCtx(), mvGoodRev);
  assert.equal(store.getPosition(TENANT_A, attrNonBatchKey(WH_1))?.availableQty, '0');

  // Reconciliation detects REVERSAL_WAREHOUSE_MISMATCH if ledger contains mismatched reversal
  const badRepo = new InMemoryStockLedgerRepository();
  await commitFixture(badRepo, makeTx('tx-r1', 'mv-r1'), [mvReceipt]);
  await commitFixture(
    badRepo,
    makeTx('tx-bad-rev', 'mv-bad-rev', InventoryTransactionType.Reversal, 'tx-r1'),
    [mvBadRev],
  );
  const badStack = makeStack(badRepo);
  const badReport = await badStack.service.reconcileProductReadOnly(makeCtx(), PROD_1);
  assert.equal(badReport.ok, false);
  assert.ok(badReport.discrepancies.some((d) => d.code === 'REVERSAL_WAREHOUSE_MISMATCH'));
});

// ---------------------------------------------------------------------------
// 6. Idempotent incremental replay
// ---------------------------------------------------------------------------

test('6. identical incremental replay is idempotent without double counting or version bump', () => {
  const { store, service } = makeStack();
  const mv = makeMovement({
    id: 'mv-idem',
    txId: 'tx-idem',
    sequence: '1',
    quantity: '6000',
    balanceBefore: '0',
    balanceAfter: '6000',
    warehouseAttribution: ATTR_WH_1,
  });

  const first = service.applyMovementIncremental(makeCtx(), mv);
  assert.equal(first.applied, 1);
  assert.equal(first.skippedDuplicates, 0);
  const afterFirst = store.getPosition(TENANT_A, attrNonBatchKey(WH_1))!;

  const replay = service.applyMovementIncremental(makeCtx(), mv);
  assert.equal(replay.applied, 0);
  assert.equal(replay.skippedDuplicates, 1);
  const afterReplay = store.getPosition(TENANT_A, attrNonBatchKey(WH_1))!;

  assert.deepEqual(afterReplay, afterFirst);
});

// ---------------------------------------------------------------------------
// 7. Duplicate / conflicting ledger entries
// ---------------------------------------------------------------------------

test('7. conflicting duplicate movements fail closed in incremental apply, rebuild, and reconciliation', async () => {
  const { ledgerRepo, store, service } = makeStack();
  const mvOrig = makeMovement({
    id: 'mv-dup',
    txId: 'tx-dup',
    sequence: '1',
    quantity: '4000',
    balanceBefore: '0',
    balanceAfter: '4000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mvConflicting: StockMovementRecord = { ...mvOrig, quantity: '9999', balanceAfter: '9999' };

  service.applyMovementIncremental(makeCtx(), mvOrig);
  assert.throws(
    () => service.applyMovementIncremental(makeCtx(), mvConflicting),
    (err: unknown) => err instanceof InventoryError && err.code === InventoryErrorCode.IdempotencyConflict,
  );
  // Original state completely unchanged
  assert.equal(store.getPosition(TENANT_A, attrNonBatchKey(WH_1))?.availableQty, '4000');

  // Ledger wrapper returning duplicate movementId triggers CONFLICTING_MOVEMENT_PAYLOAD
  await commitFixture(ledgerRepo, makeTx('tx-dup', 'mv-dup'), [mvOrig]);
  const duplicateRepo: StockLedgerRepository = Object.create(ledgerRepo);
  duplicateRepo.getPostedMovementsByProduct = async () => [mvOrig, mvConflicting];

  const dupService = new WarehouseStockProjectionService({
    ledgerRepository: duplicateRepo,
    store: new InMemoryWarehouseStockProjectionStore(),
    clock: () => TS,
  });

  const rec = await dupService.reconcileProductReadOnly(makeCtx(), PROD_1);
  assert.equal(rec.ok, false);
  assert.ok(rec.discrepancies.some((d) => d.code === 'CONFLICTING_MOVEMENT_PAYLOAD'));

  await assert.rejects(
    () => dupService.rebuildProductFromLedger(makeCtx(), PROD_1),
    (err: unknown) => err instanceof InventoryError && err.code === InventoryErrorCode.InvariantViolation,
  );
});

// ---------------------------------------------------------------------------
// 8. Missing projections and sequence gaps
// ---------------------------------------------------------------------------

test('8. missing projection never implies zero stock and sequence gaps are detected despite high max sequence', async () => {
  const { ledgerRepo, service } = makeStack();

  const mv1 = makeMovement({
    id: 'mv-gap-1',
    txId: 'tx-gap-1',
    sequence: '1',
    quantity: '5000',
    balanceBefore: '0',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv3 = makeMovement({
    id: 'mv-gap-3',
    txId: 'tx-gap-3',
    sequence: '3',
    quantity: '2000',
    balanceBefore: '5000',
    balanceAfter: '7000',
    warehouseAttribution: ATTR_WH_1,
  });

  await commitFixture(ledgerRepo, makeTx('tx-gap-1', 'mv-gap-1'), [mv1]);
  await commitFixture(ledgerRepo, makeTx('tx-gap-3', 'mv-gap-3'), [mv3]);

  const report = await service.reconcileProductReadOnly(makeCtx(), PROD_1);
  assert.equal(report.ok, false);
  assert.equal(report.authoritativeMaxSequence, '3');
  assert.equal(report.completeness.isComplete, false);
  assert.equal(report.completeness.status, 'incomplete_missing_projection');
  assert.equal(report.completeness.sequenceGaps.length, 1);
  assert.equal(report.completeness.sequenceGaps[0].expected, '2');
  assert.equal(report.completeness.sequenceGaps[0].actual, '3');
  assert.ok(report.discrepancies.some((d) => d.code === 'MISSING_PROJECTION'));
  assert.ok(report.discrepancies.some((d) => d.code === 'SEQUENCE_GAP'));

  // Rebuild refuses when ledger contains a sequence gap
  await assert.rejects(
    () => service.rebuildProductFromLedger(makeCtx(), PROD_1),
    (err: unknown) => err instanceof InventoryError && err.code === InventoryErrorCode.InvariantViolation,
  );
});

// ---------------------------------------------------------------------------
// 9. Per-batch completeness and freshness
// ---------------------------------------------------------------------------

test('9. freshness states and per-batch completeness are evaluated separately and accurately', async () => {
  const { ledgerRepo, store, service } = makeStack();
  const keyB1 = attrBatchKey(WH_1, BATCH_1);
  const keyB2 = attrBatchKey(WH_1, BATCH_2);

  // Missing projection
  assert.equal(evaluateWarehousePositionFreshness(keyB1, null, '1').status, 'missing_projection');

  const mv1 = makeMovement({
    id: 'mv-f1',
    txId: 'tx-f1',
    sequence: '1',
    quantity: '3000',
    balanceBefore: '0',
    balanceAfter: '3000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-f2',
    txId: 'tx-f2',
    sequence: '2',
    quantity: '4000',
    balanceBefore: '3000',
    balanceAfter: '7000',
    warehouseAttribution: ATTR_WH_1,
  });
  const leg1 = makeBatchLeg(mv1, BATCH_1, '3000');
  const leg2 = makeBatchLeg(mv2, BATCH_2, '4000');

  await commitFixture(ledgerRepo, makeTx('tx-f1', 'mv-f1'), [mv1], [leg1]);
  await commitFixture(ledgerRepo, makeTx('tx-f2', 'mv-f2'), [mv2], [leg2]);

  // Project only BATCH_1; leave BATCH_2 unprojected
  service.applyMovementIncremental(makeCtx(), mv1, [leg1]);
  const posB1 = store.getPosition(TENANT_A, keyB1)!;

  assert.equal(evaluateWarehousePositionFreshness(keyB1, posB1, '1').status, 'fresh');
  assert.equal(evaluateWarehousePositionFreshness(keyB1, posB1, '2').status, 'stale_behind');
  assert.equal(evaluateWarehousePositionFreshness(keyB1, posB1, 'invalid').status, 'unverifiable');
  assert.equal(
    evaluateWarehousePositionFreshness(keyB1, { ...posB1, lastProcessedSequence: '5' }, '2').status,
    'ahead_conflict',
  );

  const report = await service.reconcileProductReadOnly(makeCtx(), PROD_1);
  assert.equal(report.ok, false);
  assert.equal(report.completeness.batchCompleteness.status, 'incomplete_missing_projection');
  assert.equal(report.completeness.batchCompleteness.isComplete, false);
  assert.equal(report.completeness.batchCompleteness.missingProjectionCount, 1);
  assert.equal(report.completeness.batchCompleteness.unprojectedCommittedBatches[0].batchId, BATCH_2);
  assert.ok(report.completeness.missingPositionKeys.includes(keyB2));
});

// ---------------------------------------------------------------------------
// 10. Incremental versus full-rebuild equivalence
// ---------------------------------------------------------------------------

test('10. incremental apply and full rebuild produce identical balances, counts, and sequences', async () => {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const incStack = makeStack(ledgerRepo);
  const rebStack = makeStack(ledgerRepo);

  const mv1 = makeMovement({
    id: 'mv-eq1',
    txId: 'tx-eq1',
    sequence: '1',
    quantity: '8000',
    balanceBefore: '0',
    balanceAfter: '8000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv2 = makeMovement({
    id: 'mv-eq2',
    txId: 'tx-eq2',
    sequence: '2',
    quantity: '5000',
    balanceBefore: '8000',
    balanceAfter: '13000',
    warehouseAttribution: ATTR_WH_2,
  });
  const mv3 = makeMovement({
    id: 'mv-eq3',
    txId: 'tx-eq3',
    sequence: '3',
    direction: StockMovementDirection.Out,
    movementType: StockMovementType.Issue,
    bucket: StockBucket.Available,
    quantity: '2000',
    balanceBefore: '13000',
    balanceAfter: '11000',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv4 = makeMovement({
    id: 'mv-eq4',
    txId: 'tx-eq4',
    sequence: '4',
    direction: StockMovementDirection.In,
    movementType: StockMovementType.AdjustmentIn,
    bucket: StockBucket.Unavailable,
    quantity: '1500',
    balanceBefore: '11000',
    balanceAfter: '12500',
    warehouseAttribution: ATTR_WH_1,
  });
  const mv5 = makeMovement({
    id: 'mv-eq5',
    txId: 'tx-eq5',
    sequence: '5',
    quantity: '3000',
    balanceBefore: '12500',
    balanceAfter: '15500',
  });

  const batchLeg1 = makeBatchLeg(mv1, BATCH_1, '5000');
  const batchLeg2 = makeBatchLeg(mv1, BATCH_2, '3000');
  const batchLeg3 = makeBatchLeg(mv3, BATCH_1, '2000');

  await commitFixture(ledgerRepo, makeTx('tx-eq1', 'mv-eq1'), [mv1], [batchLeg1, batchLeg2]);
  await commitFixture(ledgerRepo, makeTx('tx-eq2', 'mv-eq2'), [mv2]);
  await commitFixture(ledgerRepo, makeTx('tx-eq3', 'mv-eq3', InventoryTransactionType.Issue), [mv3], [batchLeg3]);
  await commitFixture(ledgerRepo, makeTx('tx-eq4', 'mv-eq4', InventoryTransactionType.Adjustment), [mv4]);
  await commitFixture(ledgerRepo, makeTx('tx-eq5', 'mv-eq5'), [mv5]);

  // Apply incrementally in order
  incStack.service.applyMovementIncremental(makeCtx(), mv1, [batchLeg1, batchLeg2]);
  incStack.service.applyMovementIncremental(makeCtx(), mv2);
  incStack.service.applyMovementIncremental(makeCtx(), mv3, [batchLeg3]);
  incStack.service.applyMovementIncremental(makeCtx(), mv4);
  incStack.service.applyMovementIncremental(makeCtx(), mv5);

  // Full rebuild from ledger
  await rebStack.service.rebuildProductFromLedger(makeCtx(), PROD_1);

  const incPositions = incStack.store.listPositionsByProduct(TENANT_A, PROD_1);
  const rebPositions = rebStack.store.listPositionsByProduct(TENANT_A, PROD_1);
  assert.equal(incPositions.length, rebPositions.length);

  for (let i = 0; i < incPositions.length; i += 1) {
    const a = incPositions[i];
    const b = rebPositions[i];
    assert.equal(a.positionKey, b.positionKey);
    assert.deepEqual(a.identity, b.identity);
    assert.equal(a.availableQty, b.availableQty);
    assert.equal(a.unavailableQty, b.unavailableQty);
    assert.equal(a.onHandQty, b.onHandQty);
    assert.equal(a.processedMovementCount, b.processedMovementCount);
    assert.equal(a.lastProcessedSequence, b.lastProcessedSequence);
    assert.equal(a.lastProcessedMovementId, b.lastProcessedMovementId);
    assert.deepEqual(a.processedSequences, b.processedSequences);
  }
});

// ---------------------------------------------------------------------------
// 11. Read-only reconciliation (no ledger mutation, no silent repair)
// ---------------------------------------------------------------------------

test('11. read-only reconciliation detects drift, negative balance, and ghost positions without mutating state', async () => {
  const { ledgerRepo, store, service } = makeStack();

  const mv = makeMovement({
    id: 'mv-ro',
    txId: 'tx-ro',
    sequence: '1',
    quantity: '5000',
    balanceBefore: '0',
    balanceAfter: '5000',
    warehouseAttribution: ATTR_WH_1,
  });
  await commitFixture(ledgerRepo, makeTx('tx-ro', 'mv-ro'), [mv]);
  await service.rebuildProductFromLedger(makeCtx(), PROD_1);

  const wh1Pos = store.getPosition(TENANT_A, attrNonBatchKey(WH_1))!;
  // Corrupt stored position with negative availableQty & drifted onHandQty
  store.__testOnlyOverwritePosition({
    ...wh1Pos,
    availableQty: '-500',
    onHandQty: '9999',
  });
  // Inject unexpected ghost projection for WH_2
  const ghostKey = attrNonBatchKey(WH_2);
  store.__testOnlyOverwritePosition({
    ...wh1Pos,
    positionKey: ghostKey,
    identity: {
      warehouseScope: 'attributed',
      position: {
        trackingMode: 'non_batch',
        tenantId: TENANT_A,
        warehouseId: WH_2,
        productId: PROD_1,
        batchId: null,
      },
    },
  });

  const beforePositions = store.listPositionsByProduct(TENANT_A, PROD_1);
  const beforeMovements = await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);

  const report = await service.reconcileProductReadOnly(makeCtx(), PROD_1);
  assert.equal(report.isReadOnly, true);
  assert.equal(report.ok, false);
  assert.ok(report.discrepancies.some((d) => d.code === 'NEGATIVE_BALANCE'));
  assert.ok(report.discrepancies.some((d) => d.code === 'BUCKET_MISMATCH_AVAILABLE'));
  assert.ok(report.discrepancies.some((d) => d.code === 'ON_HAND_MISMATCH'));
  assert.ok(report.discrepancies.some((d) => d.code === 'UNEXPECTED_PROJECTION'));

  // Confirm ZERO mutation to either projection store or authoritative ledger
  const afterPositions = store.listPositionsByProduct(TENANT_A, PROD_1);
  const afterMovements = await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  assert.deepEqual(afterPositions, beforePositions);
  assert.deepEqual(afterMovements, beforeMovements);
});

// ---------------------------------------------------------------------------
// 12. Existing P3.3 / P3.4 compatibility & WAREHOUSE_POSTING_DISABLED intact
// ---------------------------------------------------------------------------

test('12. legacy P3.3 StockLedgerService receipts, issues, and reversals rebuild cleanly and WAREHOUSE_POSTING_DISABLED remains enforced', async () => {
  const { ledgerRepo, store, service } = makeStack();
  const ledgerService = makeLedgerService(ledgerRepo);
  const baseCtx = {
    principal: makePrincipal(),
    targetTenantId: TENANT_A,
    correlationId: 'corr-p365-compat',
  };

  // WAREHOUSE_POSTING_DISABLED remains strictly enforced
  await assert.rejects(
    () =>
      ledgerService.postReceipt(
        { ...baseCtx, idempotencyKey: 'idem-wh-blocked' },
        {
          referenceType: InventoryReferenceType.Grn,
          referenceId: 'grn-blocked',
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

  // Legacy P3.3 postings succeed identically
  const receipt = await ledgerService.postReceipt(
    { ...baseCtx, idempotencyKey: 'idem-leg-r1' },
    {
      referenceType: InventoryReferenceType.Grn,
      referenceId: 'grn-leg-1',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '10000' }],
    },
  );
  const issue = await ledgerService.postIssue(
    { ...baseCtx, idempotencyKey: 'idem-leg-i1' },
    {
      referenceType: InventoryReferenceType.Order,
      referenceId: 'disp-leg-1',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3500' }],
    },
  );
  await ledgerService.postReversal(
    { ...baseCtx, idempotencyKey: 'idem-leg-rev1' },
    {
      originalTransactionId: issue.transaction.id,
      reason: 'Reversal compatibility test',
    },
  );

  assert.equal(receipt.movements[0].warehouseAttribution, undefined);

  const rebuilt = await service.rebuildProductFromLedger(makeCtx(), PROD_1);
  assert.equal(rebuilt.positionCount, 1);
  assert.equal(rebuilt.processedMovementCount, 3);

  const report = await service.reconcileProductReadOnly(makeCtx(), PROD_1);
  assert.equal(report.ok, true);
  assert.equal(report.attributedPositionCount, 0);
  assert.equal(report.legacyUnassignedPositionCount, 1);
  assert.equal(store.getPosition(TENANT_A, legacyNonBatchKey())?.availableQty, '10000');
  assert.equal(store.getPosition(TENANT_A, legacyNonBatchKey())?.onHandQty, '10000');
});
