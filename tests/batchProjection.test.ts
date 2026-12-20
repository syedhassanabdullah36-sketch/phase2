import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  asBatchId,
  asProductId,
  asStockMovementId,
  asUnitId,
  BatchLifecycleStatus,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  StockMovementDirection,
  type AuthPrincipal,
  type BatchId,
  type ProductBatchRecord,
  type ProductId,
  type ProductRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
  type UnitId,
} from '../src/shared/index.ts';
import {
  BATCH_PROJECTION_NAME,
  BATCH_PROJECTION_SCHEMA_VERSION,
} from '../server/modules/core-distribution/inventory/batchProjectionRepository.ts';
import { BatchBalanceProjectionService } from '../server/modules/core-distribution/inventory/batchProjectionService.ts';
import { InMemoryBatchBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchProjectionRepository.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryProjectionRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { StockBalanceProjectionService } from '../server/modules/core-distribution/inventory/projectionService.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
} from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const PROD_1 = asProductId('prod-bp-1');
const PROD_2 = asProductId('prod-bp-2');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');
const BAT_1 = asBatchId('bat-bp-1');
const BAT_2 = asBatchId('bat-bp-2');
const BAT_3 = asBatchId('bat-bp-3');
const BAT_P2 = asBatchId('bat-bp-p2');
const BAT_TB = asBatchId('bat-bp-tb');

const ALL_PERMS = Object.values(INVENTORY_PERMISSIONS);

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: 'user-ops',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['warehouse_manager'],
    permissions: ALL_PERMS,
    ...overrides,
  };
}

function makeProduct(tenantId: TenantId, id: ProductId): ProductRecord {
  return {
    id,
    tenantId,
    sku: `SKU-${id}`,
    nameEn: `Product ${id}`,
    nameUr: `پروڈکٹ ${id}`,
    description: null,
    classification: ProductClassification.CoreGoods,
    lifecycleStatus: ProductLifecycleStatus.Active,
    brandId: null,
    categoryId: null,
    principalId: null,
    supplierId: null,
    version: 1,
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:00:00.000Z',
    createdBy: 'seed',
    updatedBy: 'seed',
    deactivatedAt: null,
    deactivationReason: null,
  };
}

function makeBatchRecord(params: {
  readonly id: BatchId;
  readonly tenantId?: TenantId;
  readonly productId?: ProductId;
  readonly baseUnitId?: UnitId;
  readonly batchNumber: string;
}): ProductBatchRecord {
  return {
    identity: {
      id: params.id,
      tenantId: params.tenantId ?? TENANT_A,
      productId: params.productId ?? PROD_1,
      baseUnitId: params.baseUnitId ?? UNIT_EA,
      batchNumber: params.batchNumber,
      normalizedBatchNumber: params.batchNumber.toUpperCase(),
      supplierBatchRef: null,
      supplierId: null,
      manufacturingDate: '2026-01-10',
      expiryDate: '2027-08-15',
    },
    lifecycle: {
      status: BatchLifecycleStatus.Active,
      statusReason: null,
      firstReceivedAt: null,
      version: 1,
      updatedAt: '2026-12-19T10:00:00.000Z',
      updatedBy: 'seed',
    },
    createdAt: '2026-12-19T10:00:00.000Z',
    createdBy: 'seed',
  };
}

async function expectInvErr(fn: () => Promise<unknown>, code: InventoryErrorCode): Promise<void> {
  try {
    await fn();
  } catch (err) {
    assert.ok(err instanceof InventoryError, `Expected InventoryError, got ${String(err)}`);
    assert.equal(err.code, code, `Expected ${code}, got ${err.code} (${err.message})`);
    return;
  }
  assert.fail(`Expected InventoryError(${code}), but call resolved.`);
}

async function makeHarness() {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const batchRepo = new InMemoryProductBatchRepository({
    policyResolver: () => ({ expiryTrackingRequired: true }),
  });
  const prodProjRepo = new InMemoryStockBalanceProjectionRepository();
  const batchProjRepo = new InMemoryBatchBalanceProjectionRepository();

  await batchRepo.registerBatch(makeBatchRecord({ id: BAT_1, batchNumber: 'LOT-BP-1' }));
  await batchRepo.registerBatch(makeBatchRecord({ id: BAT_2, batchNumber: 'LOT-BP-2' }));
  await batchRepo.registerBatch(makeBatchRecord({ id: BAT_3, batchNumber: 'LOT-BP-3' }));
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_P2, productId: PROD_2, baseUnitId: UNIT_KG, batchNumber: 'LOT-BP-P2' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_TB, tenantId: TENANT_B, productId: PROD_1, batchNumber: 'LOT-BP-TB' }),
  );

  const unitMap = new Map<string, TrustedProductBaseUnitRef>([
    [`${TENANT_A}:${PROD_1}`, { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
    [`${TENANT_A}:${PROD_2}`, { tenantId: TENANT_A, productId: PROD_2, baseUnitId: UNIT_KG, source: 'product_master' }],
    [`${TENANT_B}:${PROD_1}`, { tenantId: TENANT_B, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
  ]);

  const baseUnitResolver: LedgerBaseUnitResolver = {
    async resolveProductBaseUnit(tenantId, productId) {
      return unitMap.get(`${tenantId}:${productId}`) ?? null;
    },
  };

  const productRepository = {
    async getById(tenantId: TenantId, id: ProductId) {
      return unitMap.has(`${tenantId}:${id}`) ? makeProduct(tenantId, id) : null;
    },
  };

  let tick = 0;
  const clock = () => `2026-12-19T15:00:${String(tick++).padStart(2, '0')}.000Z`;

  const ledgerService = new StockLedgerService({
    repository: ledgerRepo,
    baseUnitResolver,
    productRepository,
    batchRepository: batchRepo,
    clock,
  });

  const productProjectionService = new StockBalanceProjectionService({
    ledgerRepository: ledgerRepo,
    projectionRepository: prodProjRepo,
    clock,
  });

  const batchProjectionService = new BatchBalanceProjectionService({
    ledgerRepository: ledgerRepo,
    projectionRepository: batchProjRepo,
    batchRepository: batchRepo,
    productProjectionRepository: prodProjRepo,
    clock,
  });

  return {
    ledgerRepo,
    batchRepo,
    prodProjRepo,
    batchProjRepo,
    ledgerService,
    productProjectionService,
    batchProjectionService,
  };
}

test('batch projection: multi-batch, multi-product, multi-tenant receipts, issues, adjustments, unavailable bucket, reversals, and BigInt precision', async () => {
  const { ledgerService, productProjectionService, batchProjectionService } = await makeHarness();
  const principalA = makePrincipal({ tenantId: TENANT_A });
  const principalB = makePrincipal({ tenantId: TENANT_B });

  // Tenant A, PROD_1: receipt exceeding MAX_SAFE_INTEGER split across BAT_1 & BAT_2
  const r1 = await ledgerService.postReceipt(
    { principal: principalA, idempotencyKey: 'bp-r1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '10000000000000000',
          batchAllocations: [
            { batchId: BAT_1, quantity: '6000000000000000' },
            { batchId: BAT_2, quantity: '4000000000000000' },
          ],
        },
      ],
    },
  );
  // Tenant A, PROD_1: unavailable receipt into BAT_3
  await ledgerService.postReceipt(
    { principal: principalA, idempotencyKey: 'bp-r2' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '2500',
          bucket: StockBucket.Unavailable,
          batchAllocations: [{ batchId: BAT_3, quantity: '2500' }],
        },
      ],
    },
  );
  // Tenant A, PROD_1: multi-batch issue
  const iss = await ledgerService.postIssue(
    { principal: principalA, idempotencyKey: 'bp-i1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '3000',
          batchAllocations: [
            { batchId: BAT_1, quantity: '2000' },
            { batchId: BAT_2, quantity: '1000' },
          ],
        },
      ],
    },
  );
  // Adjustment out against unavailable BAT_3
  await ledgerService.postAdjustment(
    { principal: principalA, idempotencyKey: 'bp-a1' },
    {
      reason: 'Expired sample write-off',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          direction: StockMovementDirection.Out,
          bucket: StockBucket.Unavailable,
          quantity: '500',
          batchAllocations: [{ batchId: BAT_3, quantity: '500' }],
        },
      ],
    },
  );
  // Full reversal of the multi-batch issue
  await ledgerService.postReversal(
    { principal: principalA, idempotencyKey: 'bp-rev1' },
    { originalTransactionId: iss.transaction.id, reason: 'Order cancelled' },
  );

  // Tenant A, PROD_2 & Tenant B, PROD_1 (isolation check)
  await ledgerService.postReceipt(
    { principal: principalA, idempotencyKey: 'bp-p2' },
    { lines: [{ productId: PROD_2, baseUnitId: UNIT_KG, quantity: '7000', batchAllocations: [{ batchId: BAT_P2, quantity: '7000' }] }] },
  );
  await ledgerService.postReceipt(
    { principal: principalB, idempotencyKey: 'bp-tb' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '9000', batchAllocations: [{ batchId: BAT_TB, quantity: '9000' }] }] },
  );

  // Catch up all batch & product projections
  await productProjectionService.catchUpProductFromLedger({ principal: principalA }, PROD_1);
  await batchProjectionService.catchUpBatchFromLedger({ principal: principalA }, PROD_1, BAT_1);
  await batchProjectionService.catchUpBatchFromLedger({ principal: principalA }, PROD_1, BAT_2);
  await batchProjectionService.catchUpBatchFromLedger({ principal: principalA }, PROD_1, BAT_3);
  await batchProjectionService.catchUpBatchFromLedger({ principal: principalA }, PROD_2, BAT_P2);
  await batchProjectionService.catchUpBatchFromLedger({ principal: principalB }, PROD_1, BAT_TB);

  // Verify exact balances (reversal restored BAT_1 & BAT_2 cleanly, zero double-counting)
  const b1 = await batchProjectionService.getBatchBalance({ principal: principalA }, PROD_1, BAT_1);
  const b2 = await batchProjectionService.getBatchBalance({ principal: principalA }, PROD_1, BAT_2);
  const b3 = await batchProjectionService.getBatchBalance({ principal: principalA }, PROD_1, BAT_3);
  assert.equal(b1?.availableQty, '6000000000000000');
  assert.equal(b2?.availableQty, '4000000000000000');
  assert.equal(b3?.availableQty, '0');
  assert.equal(b3?.unavailableQty, '2000');
  assert.equal(b3?.onHandQty, '2000');

  // Tenant B cannot see Tenant A's batch projections
  assert.equal(await batchProjectionService.getBatchBalance({ principal: principalB }, PROD_1, BAT_1), null);
  assert.equal((await batchProjectionService.listBatchBalancesByTenant({ principal: principalB })).length, 1);

  // Aggregate reconciliation: exact match against P3.3 product projection & ledger
  const agg = await batchProjectionService.reconcileProductBatches({ principal: principalA }, PROD_1);
  assert.equal(agg.ok, true);
  assert.equal(agg.discrepancies.length, 0);
  assert.equal(agg.batchSumAvailableQty, agg.productProjectionAvailableQty);
  assert.equal(agg.batchSumUnavailableQty, agg.productProjectionUnavailableQty);
  assert.equal(agg.batchSumOnHandQty, agg.productProjectionOnHandQty);
  assert.equal(agg.unbatchedMovementCount, 0);

  // Replay exact leg manually -> duplicate_skipped with zero balance change
  const replay = await batchProjectionService.processPostedBatchLeg(
    { principal: principalA },
    r1.batchLegs![0],
  );
  assert.equal(replay.status, 'duplicate_skipped');
  assert.equal(replay.balance.availableQty, '6000000000000000');
});

test('batch projection: rejects out-of-order/skipped batch sequence, concurrent duplicate application, and releases locks on error', async () => {
  const { batchProjRepo, ledgerService, batchProjectionService } = await makeHarness();
  const principal = makePrincipal();

  const r1 = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'seq-r1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000', batchAllocations: [{ batchId: BAT_1, quantity: '5000' }] }] },
  );
  // Sequence 2 is BAT_2 only (unrelated to BAT_1)
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'seq-r2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000', batchAllocations: [{ batchId: BAT_2, quantity: '1000' }] }] },
  );
  // Sequence 3 is BAT_1
  const r3 = await ledgerService.postIssue(
    { principal, idempotencyKey: 'seq-r3' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1500', batchAllocations: [{ batchId: BAT_1, quantity: '1500' }] }] },
  );

  // Skipping sequence 1 and trying to apply sequence 3 directly for BAT_1 MUST fail closed
  await expectInvErr(
    () => batchProjectionService.processPostedBatchLeg({ principal }, r3.batchLegs![0]),
    InventoryErrorCode.InvariantViolation,
  );
  assert.equal(await batchProjectionService.getBatchBalance({ principal }, PROD_1, BAT_1), null);
  assert.equal(batchProjRepo.__testOnlyGetActiveLockCount(), 0);

  // Apply sequence 1 concurrently 5 times -> strictly 1 applied, 4 duplicate_skipped, lock count 0
  const race = await Promise.all(
    [1, 2, 3, 4, 5].map(() =>
      batchProjectionService.processPostedBatchLeg({ principal }, r1.batchLegs![0]),
    ),
  );
  assert.equal(race.filter((r) => r.status === 'applied').length, 1);
  assert.equal(race.filter((r) => r.status === 'duplicate_skipped').length, 4);
  assert.equal(batchProjRepo.__testOnlyGetActiveLockCount(), 0);

  // Applying sequence 3 now succeeds cleanly despite sequence 2 belonging to BAT_2 (non-contiguous batch seqs!)
  const applied3 = await batchProjectionService.processPostedBatchLeg({ principal }, r3.batchLegs![0]);
  assert.equal(applied3.status, 'applied');
  assert.equal(applied3.balance.availableQty, '3500');
  assert.equal(applied3.balance.lastProcessedSequence, '3');

  // Re-applying lower sequence 1 is still idempotent duplicate_skipped
  const replay1 = await batchProjectionService.processPostedBatchLeg({ principal }, r1.batchLegs![0]);
  assert.equal(replay1.status, 'duplicate_skipped');
  assert.equal(replay1.balance.availableQty, '3500');
});

test('batch projection: deterministic full rebuild with explicit cutoff, repeat equivalence, and post-cutoff catch-up', async () => {
  const { ledgerService, batchProjectionService } = await makeHarness();
  const principal = makePrincipal();

  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'cut-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '10000', batchAllocations: [{ batchId: BAT_1, quantity: '10000' }] }] },
  );
  await ledgerService.postIssue(
    { principal, idempotencyKey: 'cut-2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3000', batchAllocations: [{ batchId: BAT_1, quantity: '3000' }] }] },
  );
  // Posted AFTER cutoff 2
  await ledgerService.postIssue(
    { principal, idempotencyKey: 'cut-3' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '2000', batchAllocations: [{ batchId: BAT_1, quantity: '2000' }] }] },
  );

  const reb1 = await batchProjectionService.rebuildBatchBalance(
    { principal },
    PROD_1,
    BAT_1,
    { upToSequence: 2n },
  );
  assert.equal(reb1.rebuildRecord.requestedUpToSequence, '2');
  assert.equal(reb1.rebuildRecord.sourceMaxSequence, '2');
  assert.equal(reb1.balance?.availableQty, '7000');
  assert.equal(reb1.balance?.lastProcessedSequence, '2');

  // Repeated rebuild to same cutoff yields identical balance and checkpoint
  const reb2 = await batchProjectionService.rebuildBatchBalance(
    { principal },
    PROD_1,
    BAT_1,
    { upToSequence: 2n },
  );
  assert.equal(reb2.balance?.availableQty, reb1.balance?.availableQty);
  assert.equal(reb2.balance?.lastProcessedSequence, reb1.balance?.lastProcessedSequence);
  assert.equal(reb2.balance?.processedMovementCount, reb1.balance?.processedMovementCount);

  // Incremental catch-up picks up movement 3 cleanly without double-counting 1 & 2
  const caught = await batchProjectionService.catchUpBatchFromLedger({ principal }, PROD_1, BAT_1);
  assert.equal(caught.appliedCount, 1);
  assert.equal(caught.skippedDuplicateCount, 2);
  assert.equal(caught.balance?.availableQty, '5000');
  assert.equal(caught.balance?.lastProcessedSequence, '3');
});

test('batch projection: failure recovery preserves previous verified projection & ledger on incremental and rebuild faults', async () => {
  const { batchProjRepo, ledgerService, batchProjectionService } = await makeHarness();
  const principal = makePrincipal();

  const r1 = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'flt-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000', batchAllocations: [{ batchId: BAT_1, quantity: '5000' }] }] },
  );
  const r2 = await ledgerService.postIssue(
    { principal, idempotencyKey: 'flt-2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '2000', batchAllocations: [{ batchId: BAT_1, quantity: '2000' }] }] },
  );

  await batchProjectionService.processPostedBatchLeg({ principal }, r1.batchLegs![0]);

  // Simulate failure AFTER balance write BEFORE checkpoint/markers commit
  batchProjRepo.setFaultHooks({ failAfterBalanceWriteBeforeCheckpoint: true });
  await assert.rejects(
    () => batchProjectionService.processPostedBatchLeg({ principal }, r2.batchLegs![0]),
    /before checkpoint commit/i,
  );
  assert.equal(batchProjRepo.__testOnlyGetActiveLockCount(), 0);
  const afterIncFail = await batchProjectionService.getBatchBalance({ principal }, PROD_1, BAT_1);
  assert.equal(afterIncFail?.availableQty, '5000');
  assert.equal(afterIncFail?.lastProcessedSequence, '1');

  // Simulate failure during full rebuild -> last verified projection untouched!
  await assert.rejects(
    () => batchProjectionService.rebuildBatchBalance({ principal }, PROD_1, BAT_1),
    /before markers commit/i,
  );
  const afterRebFail = await batchProjectionService.getBatchBalance({ principal }, PROD_1, BAT_1);
  assert.equal(afterRebFail?.availableQty, '5000');
  assert.equal(afterRebFail?.lastProcessedSequence, '1');

  // Clear fault and retry uncertain incremental update -> succeeds cleanly once
  batchProjRepo.setFaultHooks({});
  const retried = await batchProjectionService.processPostedBatchLeg({ principal }, r2.batchLegs![0]);
  assert.equal(retried.status, 'applied');
  assert.equal(retried.balance.availableQty, '3000');

  // Authoritative ledger completely untouched
  assert.equal((await ledgerService.listPostedTransactions({ principal })).total, 2);
});

test('batch projection: reconciliation detects missing/unexpected projections, negative qty, corrupted checkpoint, duplicate marker, aggregate mismatch, and unbatched variance without silent repair', async () => {
  const { batchProjRepo, ledgerService, productProjectionService, batchProjectionService } = await makeHarness();
  const principal = makePrincipal();

  const r1 = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'rec-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '4000', batchAllocations: [{ batchId: BAT_1, quantity: '4000' }] }] },
  );
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'rec-2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000', batchAllocations: [{ batchId: BAT_2, quantity: '1000' }] }] },
  );
  // Unbatched movement on same product -> must surface UNBATCHED_MOVEMENT_VARIANCE & aggregate mismatch
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'rec-unbatched' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '500' }] },
  );

  await productProjectionService.rebuildProductBalance({ principal }, PROD_1);
  await batchProjectionService.catchUpBatchFromLedger({ principal }, PROD_1, BAT_1);
  // Intentionally leave BAT_2 unprojected (MISSING_BATCH_PROJECTION)

  // Inject unexpected batch projection (zero ledger legs)
  batchProjRepo.__testOnlyOverwriteBalance({
    tenantId: TENANT_A,
    productId: PROD_1,
    batchId: BAT_3,
    baseUnitId: UNIT_EA,
    availableQty: '777',
    unavailableQty: '0',
    onHandQty: '777',
    projectionName: BATCH_PROJECTION_NAME,
    projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
    lastProcessedMovementId: null,
    lastProcessedSequence: null,
    lastTransactionId: null,
    processedMovementCount: 0,
    lastRebuildId: null,
    lastRebuildSourceMaxSequence: null,
    lastRepairReason: null,
    version: 1,
    updatedAt: '2026-12-19T15:10:00.000Z',
    updatedBy: 'corrupt',
  });

  // Corrupt BAT_1 with negative qty, bad checkpoint, and duplicate marker
  const goodB1 = (await batchProjectionService.getBatchBalance({ principal }, PROD_1, BAT_1))!;
  batchProjRepo.__testOnlyOverwriteBalance({
    ...goodB1,
    availableQty: '-50',
    onHandQty: '999',
    lastProcessedSequence: 'corrupt-seq',
  });
  batchProjRepo.__testOnlyInjectProcessedMarker({
    tenantId: TENANT_A,
    projectionName: BATCH_PROJECTION_NAME,
    productId: PROD_1,
    batchId: BAT_1,
    movementId: r1.movements[0].id,
    transactionId: r1.transaction.id,
    sequence: r1.movements[0].sequence!,
    processedAt: '2026-12-19T15:10:00.000Z',
  });
  batchProjRepo.__testOnlyInjectProcessedMarker({
    tenantId: TENANT_A,
    projectionName: BATCH_PROJECTION_NAME,
    productId: PROD_1,
    batchId: BAT_1,
    movementId: asStockMovementId('smv-ghost-999'),
    transactionId: r1.transaction.id,
    sequence: '99',
    processedAt: '2026-12-19T15:10:00.000Z',
  });

  // Corrupted checkpoint prevents incremental replay from silently compounding bad state
  await expectInvErr(
    () => batchProjectionService.processPostedBatchLeg({ principal }, r1.batchLegs![0]),
    InventoryErrorCode.InvariantViolation,
  );

  const agg = await batchProjectionService.reconcileProductBatches({ principal }, PROD_1);
  assert.equal(agg.ok, false);
  const codes = new Set(agg.discrepancies.map((d) => d.code));
  assert.ok(codes.has('MISSING_BATCH_PROJECTION'), 'Missing BAT_2 projection');
  assert.ok(codes.has('UNEXPECTED_BATCH_PROJECTION'), 'Unexpected BAT_3 projection');
  assert.ok(codes.has('INVALID_NEGATIVE_QUANTITY'), 'Negative qty on BAT_1');
  assert.ok(codes.has('INVALID_CHECKPOINT'), 'Corrupted checkpoint on BAT_1');
  assert.ok(codes.has('DUPLICATE_PROCESSING'), 'Duplicate marker on BAT_1');
  assert.ok(codes.has('UNEXPECTED_MOVEMENT'), 'Unexpected ghost marker on BAT_1');
  assert.ok(codes.has('BUCKET_MISMATCH_AVAILABLE'), 'Available mismatch on BAT_1');
  assert.ok(codes.has('ON_HAND_MISMATCH'), 'On-hand mismatch on BAT_1');
  assert.ok(codes.has('UNBATCHED_MOVEMENT_VARIANCE'), 'Unbatched movement variance');
  assert.ok(codes.has('AGGREGATE_AVAILABLE_MISMATCH'), 'Aggregate available mismatch');

  // Verify reconciliation was strictly read-only (did not silently fix BAT_1)
  assert.equal((await batchProjectionService.getBatchBalance({ principal }, PROD_1, BAT_1))?.availableQty, '-50');

  // Explicit, authorized, auditable repair fixes BAT_1 cleanly and records discrepancy codes
  const repaired = await batchProjectionService.repairBatchBalance(
    { principal },
    PROD_1,
    BAT_1,
    'Recover from simulated storage corruption',
  );
  assert.equal(repaired.reconciliationBefore.ok, false);
  assert.equal(repaired.reconciliationAfter.ok, true);
  assert.equal(repaired.rebuild.balance?.availableQty, '4000');
  assert.equal(repaired.rebuild.rebuildRecord.repairReason, 'Recover from simulated storage corruption');
  assert.ok(repaired.rebuild.rebuildRecord.repairedFromDiscrepancies.length > 0);
});

test('batch projection: AI actors are strictly denied mutations and P3.3 product projection remains unaffected', async () => {
  const { ledgerService, productProjectionService, batchProjectionService } = await makeHarness();
  const human = makePrincipal();
  const ai = makePrincipal({ actorId: 'ai-agent', actorKind: ActorKind.AiAgent });

  const r1 = await ledgerService.postReceipt(
    { principal: human, idempotencyKey: 'ai-seed' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000', batchAllocations: [{ batchId: BAT_1, quantity: '5000' }] }] },
  );

  await expectInvErr(
    () => batchProjectionService.processPostedBatchLeg({ principal: ai }, r1.batchLegs![0]),
    InventoryErrorCode.LifecycleBlocked,
  );
  await expectInvErr(
    () => batchProjectionService.rebuildBatchBalance({ principal: ai }, PROD_1, BAT_1),
    InventoryErrorCode.LifecycleBlocked,
  );

  // P3.3 product projection still works identically
  const prodRebuilt = await productProjectionService.rebuildProductBalance({ principal: human }, PROD_1);
  assert.equal(prodRebuilt.balance?.onHandQty, '5000');
  const prodRecon = await productProjectionService.reconcileProductBalance({ principal: human }, PROD_1);
  assert.equal(prodRecon.ok, true);
});
