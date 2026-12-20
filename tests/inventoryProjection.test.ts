import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  asInventoryPostingId,
  asInventoryTransactionId,
  asProductId,
  asStockMovementId,
  asUnitId,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionStatus,
  InventoryTransactionType,
  MAX_INVENTORY_SCALED_QUANTITY,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  StockMovementDirection,
  StockMovementType,
  type AuthPrincipal,
  type ProductId,
  type ProductRecord,
  type StockMovementRecord,
  type StockTransactionRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import { InMemoryStockBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryProjectionRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import {
  PROJECTION_NAME,
  PROJECTION_SCHEMA_VERSION,
} from '../server/modules/core-distribution/inventory/projectionRepository.ts';
import {
  computeMovementBalanceEffect,
  StockBalanceProjectionService,
} from '../server/modules/core-distribution/inventory/projectionService.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
} from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const PROD_1 = asProductId('prod-201');
const PROD_2 = asProductId('prod-202');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');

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

function makeHarness() {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const projRepo = new InMemoryStockBalanceProjectionRepository();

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
  const clock = () => `2026-12-19T13:00:${String(tick++).padStart(2, '0')}.000Z`;

  const ledgerService = new StockLedgerService({
    repository: ledgerRepo,
    baseUnitResolver,
    productRepository,
    clock,
  });

  const projectionService = new StockBalanceProjectionService({
    ledgerRepository: ledgerRepo,
    projectionRepository: projRepo,
    clock,
  });

  return { ledgerRepo, projRepo, ledgerService, projectionService };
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

test('projection calculation: receipt, issue, adjustments, BigInt boundaries, and malformed rejection', async () => {
  const { ledgerService, projectionService } = makeHarness();
  const principal = makePrincipal();

  // Receipt -> available & unavailable
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'c-rcpt-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '10000' }] },
  );
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'c-rcpt-2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3000', bucket: StockBucket.Unavailable }] },
  );
  await ledgerService.postIssue(
    { principal, idempotencyKey: 'c-iss-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '4000' }] },
  );
  await ledgerService.postAdjustment(
    { principal, idempotencyKey: 'c-adj-in' },
    { reason: 'Found unit', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: StockMovementDirection.In, quantity: '1500' }] },
  );
  await ledgerService.postAdjustment(
    { principal, idempotencyKey: 'c-adj-out' },
    { reason: 'Damaged', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: StockMovementDirection.Out, quantity: '500', bucket: StockBucket.Unavailable }] },
  );

  const catchUp = await projectionService.catchUpProductFromLedger({ principal }, PROD_1);
  assert.equal(catchUp.appliedCount, 5);
  assert.equal(catchUp.balance?.availableQty, '7500');
  assert.equal(catchUp.balance?.unavailableQty, '2500');
  assert.equal(catchUp.balance?.onHandQty, '10000');
  assert.equal(catchUp.balance?.lastProcessedSequence, '5');

  // Exact BigInt boundary precision (> Number.MAX_SAFE_INTEGER)
  const maxStr = MAX_INVENTORY_SCALED_QUANTITY.toString();
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'c-big' },
    { lines: [{ productId: PROD_2, baseUnitId: UNIT_KG, quantity: maxStr }] },
  );
  const bigProj = await projectionService.catchUpProductFromLedger({ principal }, PROD_2);
  assert.equal(bigProj.balance?.availableQty, maxStr);
  assert.equal(bigProj.balance?.onHandQty, maxStr);

  // Pure movement-to-balance mapper rejects malformed / inverted directions & missing sequence
  const badMv: StockMovementRecord = {
    id: asStockMovementId('mv-bad'),
    tenantId: TENANT_A,
    transactionId: asInventoryTransactionId('tx-bad'),
    sequence: '1',
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    movementType: StockMovementType.Receipt,
    direction: StockMovementDirection.Out, // inverted!
    quantity: '100',
    bucket: StockBucket.Available,
    balanceBefore: '0',
    balanceAfter: '0',
    packagingTrace: null,
    reversesMovementId: null,
    reason: null,
    referenceType: InventoryReferenceType.Manual,
    referenceId: null,
    actorId: 'u1',
    occurredAt: '2026-12-19T12:00:00.000Z',
    correlationId: 'corr-1',
    idempotencyKey: 'idem-1',
  };
  assert.throws(
    () => computeMovementBalanceEffect(badMv, InventoryTransactionType.Receipt),
    InventoryError,
  );
  assert.throws(
    () =>
      computeMovementBalanceEffect(
        { ...badMv, direction: StockMovementDirection.In, sequence: null },
        InventoryTransactionType.Receipt,
      ),
    InventoryError,
  );
});

test('projection bucket transitions: paired available<->unavailable legs preserve total onHandQty', async () => {
  const { ledgerRepo, projectionService } = makeHarness();
  const principal = makePrincipal();

  // Directly seed posted paired AvailabilityTransfer fixtures into the ledger repository
  // (P3.3.3 StockLedgerService still excludes executing AvailabilityTransfer transactions).
  const seedTx = async (tx: StockTransactionRecord, mvs: StockMovementRecord[], idemKey: string) => {
    await ledgerRepo.runInTransaction(
      [{ scope: 'product', tenantId: TENANT_A, resourceId: PROD_1 }],
      async (session) => {
        await session.commitPostedBundle({
          transaction: tx,
          movements: mvs,
          openingStockScopeKeys: [],
          idempotencyRecord: {
            tenantId: TENANT_A,
            operation: 'fixture_seed',
            idempotencyKey: idemKey,
            scopedKey: JSON.stringify([TENANT_A, 'fixture_seed', idemKey]),
            requestHash: `hash-${idemKey}`,
            transactionId: tx.id,
            postingId: tx.postingId!,
            responsePayloadJson: '{}',
            createdAt: tx.postedAt!,
          },
        });
      },
    );
  };

  const baseMv = {
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    packagingTrace: null,
    reversesMovementId: null,
    reason: 'Bucket transition test',
    referenceType: InventoryReferenceType.Manual,
    referenceId: null,
    actorId: 'user-ops',
    occurredAt: '2026-12-19T12:00:00.000Z',
    correlationId: 'corr-tr',
  };

  await seedTx(
    {
      id: asInventoryTransactionId('tx-s1'),
      tenantId: TENANT_A,
      transactionType: InventoryTransactionType.Receipt,
      status: InventoryTransactionStatus.Posted,
      referenceType: InventoryReferenceType.Grn,
      referenceId: null,
      reason: 'Seed',
      actorId: 'user-ops',
      idempotencyKey: 'k1',
      correlationId: 'corr-tr',
      postingId: asInventoryPostingId('p1'),
      occurredAt: '2026-12-19T12:00:00.000Z',
      postedAt: '2026-12-19T12:00:01.000Z',
      reversesTransactionId: null,
      reversedByTransactionId: null,
      movementIds: [asStockMovementId('mv-s1')],
    },
    [
      {
        ...baseMv,
        id: asStockMovementId('mv-s1'),
        transactionId: asInventoryTransactionId('tx-s1'),
        sequence: '1',
        movementType: StockMovementType.Receipt,
        direction: StockMovementDirection.In,
        quantity: '10000',
        bucket: StockBucket.Available,
        balanceBefore: '0',
        balanceAfter: '10000',
        idempotencyKey: 'k1',
      },
    ],
    'k1',
  );

  // Move 3000 available -> unavailable
  await seedTx(
    {
      id: asInventoryTransactionId('tx-s2'),
      tenantId: TENANT_A,
      transactionType: InventoryTransactionType.AvailabilityTransfer,
      status: InventoryTransactionStatus.Posted,
      referenceType: InventoryReferenceType.Manual,
      referenceId: null,
      reason: 'Hold damaged stock',
      actorId: 'user-ops',
      idempotencyKey: 'k2',
      correlationId: 'corr-tr',
      postingId: asInventoryPostingId('p2'),
      occurredAt: '2026-12-19T12:01:00.000Z',
      postedAt: '2026-12-19T12:01:01.000Z',
      reversesTransactionId: null,
      reversedByTransactionId: null,
      movementIds: [asStockMovementId('mv-s2a'), asStockMovementId('mv-s2b')],
    },
    [
      {
        ...baseMv,
        id: asStockMovementId('mv-s2a'),
        transactionId: asInventoryTransactionId('tx-s2'),
        sequence: '2',
        movementType: StockMovementType.AvailabilityOut,
        direction: StockMovementDirection.Out,
        quantity: '3000',
        bucket: StockBucket.Available,
        balanceBefore: '10000',
        balanceAfter: '7000',
        idempotencyKey: 'k2',
      },
      {
        ...baseMv,
        id: asStockMovementId('mv-s2b'),
        transactionId: asInventoryTransactionId('tx-s2'),
        sequence: '3',
        movementType: StockMovementType.AvailabilityIn,
        direction: StockMovementDirection.In,
        quantity: '3000',
        bucket: StockBucket.Unavailable,
        balanceBefore: '0',
        balanceAfter: '3000',
        idempotencyKey: 'k2',
      },
    ],
    'k2',
  );

  // Move 1200 unavailable -> available
  await seedTx(
    {
      id: asInventoryTransactionId('tx-s3'),
      tenantId: TENANT_A,
      transactionType: InventoryTransactionType.AvailabilityTransfer,
      status: InventoryTransactionStatus.Posted,
      referenceType: InventoryReferenceType.Manual,
      referenceId: null,
      reason: 'Release inspected stock',
      actorId: 'user-ops',
      idempotencyKey: 'k3',
      correlationId: 'corr-tr',
      postingId: asInventoryPostingId('p3'),
      occurredAt: '2026-12-19T12:02:00.000Z',
      postedAt: '2026-12-19T12:02:01.000Z',
      reversesTransactionId: null,
      reversedByTransactionId: null,
      movementIds: [asStockMovementId('mv-s3a'), asStockMovementId('mv-s3b')],
    },
    [
      {
        ...baseMv,
        id: asStockMovementId('mv-s3a'),
        transactionId: asInventoryTransactionId('tx-s3'),
        sequence: '4',
        movementType: StockMovementType.AvailabilityOut,
        direction: StockMovementDirection.Out,
        quantity: '1200',
        bucket: StockBucket.Unavailable,
        balanceBefore: '3000',
        balanceAfter: '1800',
        idempotencyKey: 'k3',
      },
      {
        ...baseMv,
        id: asStockMovementId('mv-s3b'),
        transactionId: asInventoryTransactionId('tx-s3'),
        sequence: '5',
        movementType: StockMovementType.AvailabilityIn,
        direction: StockMovementDirection.In,
        quantity: '1200',
        bucket: StockBucket.Available,
        balanceBefore: '7000',
        balanceAfter: '8200',
        idempotencyKey: 'k3',
      },
    ],
    'k3',
  );

  // Refuse partial cut right between paired transfer legs
  await expectInvErr(
    () => projectionService.rebuildProductBalance({ principal }, PROD_1, { upToSequence: 2n }),
    InventoryErrorCode.InvariantViolation,
  );

  const rebuilt = await projectionService.rebuildProductBalance({ principal }, PROD_1);
  assert.equal(rebuilt.balance?.availableQty, '8200');
  assert.equal(rebuilt.balance?.unavailableQty, '1800');
  assert.equal(rebuilt.balance?.onHandQty, '10000'); // net onHand strictly preserved
  const recon = await projectionService.reconcileProductBalance({ principal }, PROD_1);
  assert.equal(recon.ok, true);
});

test('projection incremental, draft exclusion, duplicate replay, rebuild equivalence, and determinism', async () => {
  const { ledgerService, projectionService } = makeHarness();
  const principal = makePrincipal();

  const r1 = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'inc-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }] },
  );
  const r2 = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'inc-2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '2000', bucket: StockBucket.Unavailable }] },
  );

  // Draft / unposted movement MUST be rejected
  await expectInvErr(
    () =>
      projectionService.processPostedMovement(
        { principal },
        { ...r1.movements[0], id: asStockMovementId('mv-draft'), transactionId: asInventoryTransactionId('tx-unposted') },
      ),
    InventoryErrorCode.InvalidTransactionState,
  );

  // Sequence gap rejected (cannot process seq 2 before seq 1)
  await expectInvErr(
    () => projectionService.processPostedMovement({ principal }, r2.movements[0]),
    InventoryErrorCode.InvariantViolation,
  );

  const a1 = await projectionService.processPostedMovement({ principal }, r1.movements[0]);
  assert.equal(a1.status, 'applied');

  // Replaying same movement skips duplicate safely
  const dup = await projectionService.processPostedMovement({ principal }, r1.movements[0]);
  assert.equal(dup.status, 'duplicate_skipped');
  assert.equal(dup.balance.availableQty, '5000');
  assert.equal(dup.balance.processedMovementCount, 1);

  const a2 = await projectionService.processPostedMovement({ principal }, r2.movements[0]);
  assert.equal(a2.balance.onHandQty, '7000');

  // Full rebuild produces identical quantities and never accumulates prior balance
  const reb1 = await projectionService.rebuildProductBalance({ principal }, PROD_1);
  const reb2 = await projectionService.rebuildProductBalance({ principal }, PROD_1);
  assert.equal(reb1.balance?.availableQty, a2.balance.availableQty);
  assert.equal(reb1.balance?.unavailableQty, a2.balance.unavailableQty);
  assert.equal(reb1.balance?.onHandQty, a2.balance.onHandQty);
  assert.equal(reb2.balance?.availableQty, reb1.balance?.availableQty);
  assert.equal(reb2.balance?.unavailableQty, reb1.balance?.unavailableQty);
  assert.equal(reb2.balance?.onHandQty, reb1.balance?.onHandQty);
  assert.equal(reb2.balance?.processedMovementCount, 2);
});

test('projection recovery, snapshot boundary, and single-process concurrency', async () => {
  const { projRepo, ledgerService, projectionService } = makeHarness();
  const principal = makePrincipal();

  const r1 = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'rec-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '6000' }] },
  );
  await ledgerService.postIssue(
    { principal, idempotencyKey: 'rec-2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '2000' }] },
  );

  // Simulated mid-projection persistence failure MUST NOT advance checkpoint or balance
  projRepo.setFaultHooks({ failAfterMarkerIndex: 0 });
  await assert.rejects(
    () => projectionService.processPostedMovement({ principal }, r1.movements[0]),
    /Simulated mid-projection persistence failure/,
  );
  assert.equal(await projectionService.getProductBalance({ principal }, PROD_1), null);
  assert.equal((await projRepo.getProcessedMovementIds(TENANT_A, PROD_1)).length, 0);

  // Clear fault -> retry succeeds cleanly; concurrent duplicate calls apply strictly once
  projRepo.setFaultHooks({});
  const dupRace = await Promise.all(
    Array.from({ length: 4 }, () =>
      projectionService.processPostedMovement({ principal }, r1.movements[0]),
    ),
  );
  assert.equal(dupRace.filter((r) => r.status === 'applied').length, 1);
  assert.equal(dupRace.filter((r) => r.status === 'duplicate_skipped').length, 3);

  // New posting during bounded rebuild: rebuild upToSequence=1, then catch up advances without double count
  const rebSnap = await projectionService.rebuildProductBalance({ principal }, PROD_1, {
    upToSequence: 1n,
  });
  assert.equal(rebSnap.rebuildRecord.sourceMaxSequence, '1');
  assert.equal(rebSnap.balance?.availableQty, '6000');

  const caughtUp = await projectionService.catchUpProductFromLedger({ principal }, PROD_1);
  assert.equal(caughtUp.appliedCount, 1);
  assert.equal(caughtUp.skippedDuplicateCount, 1);
  assert.equal(caughtUp.balance?.availableQty, '4000');

  // Concurrent catchUp + rebuild serialize cleanly inside single process
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'rec-3' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' }] },
  );
  await Promise.all([
    projectionService.catchUpProductFromLedger({ principal }, PROD_1),
    projectionService.rebuildProductBalance({ principal }, PROD_1),
  ]);
  const finalRecon = await projectionService.reconcileProductBalance({ principal }, PROD_1);
  assert.equal(finalRecon.ok, true);
  assert.equal(finalRecon.projectionAvailableQty, '5000');
});

test('projection reconciliation & explicit repair detect every discrepancy class without silent mutation', async () => {
  const { projRepo, ledgerService, projectionService } = makeHarness();
  const principal = makePrincipal();

  // Missing projection when ledger has movements
  const r1 = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'rc-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }] },
  );
  const missProj = await projectionService.reconcileProductBalance({ principal }, PROD_1);
  assert.equal(missProj.ok, false);
  assert.ok(missProj.discrepancies.some((d) => d.code === 'MISSING_PROJECTION'));
  assert.equal(await projectionService.getProductBalance({ principal }, PROD_1), null); // read-only!

  // Catch up seq 1, then add seq 2 -> stale checkpoint + missing movement
  await projectionService.catchUpProductFromLedger({ principal }, PROD_1);
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'rc-2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '2000', bucket: StockBucket.Unavailable }] },
  );
  const stale = await projectionService.reconcileProductBalance({ principal }, PROD_1);
  assert.equal(stale.ok, false);
  assert.ok(stale.discrepancies.some((d) => d.code === 'MISSING_MOVEMENTS'));
  assert.ok(stale.discrepancies.some((d) => d.code === 'STALE_CHECKPOINT'));

  // Catch up cleanly, then inject corruption via test-only hooks
  await projectionService.catchUpProductFromLedger({ principal }, PROD_1);
  const clean = (await projectionService.getProductBalance({ principal }, PROD_1))!;
  assert.equal((await projectionService.reconcileProductBalance({ principal }, PROD_1)).ok, true);

  projRepo.__testOnlyOverwriteBalance({
    ...clean,
    availableQty: '-100',
    unavailableQty: '1999',
    onHandQty: '9999',
    projectionSchemaVersion: 99,
  });
  projRepo.__testOnlyInjectProcessedMarker({
    tenantId: TENANT_A,
    projectionName: PROJECTION_NAME,
    productId: PROD_1,
    movementId: r1.movements[0].id,
    transactionId: r1.transaction.id,
    sequence: '1',
    processedAt: '2026-12-19T13:10:00.000Z',
  });
  projRepo.__testOnlyInjectProcessedMarker({
    tenantId: TENANT_A,
    projectionName: PROJECTION_NAME,
    productId: PROD_1,
    movementId: asStockMovementId('mv-ghost'),
    transactionId: 'tx-ghost',
    sequence: '99',
    processedAt: '2026-12-19T13:10:00.000Z',
  });

  const corrupted = await projectionService.reconcileProductBalance({ principal }, PROD_1);
  assert.equal(corrupted.ok, false);
  const codes = new Set(corrupted.discrepancies.map((d) => d.code));
  for (const expected of [
    'DUPLICATE_PROCESSING',
    'UNEXPECTED_MOVEMENT',
    'INVALID_NEGATIVE_QUANTITY',
    'BUCKET_MISMATCH_AVAILABLE',
    'BUCKET_MISMATCH_UNAVAILABLE',
    'ON_HAND_MISMATCH',
    'PROJECTION_VERSION_MISMATCH',
  ] as const) {
    assert.ok(codes.has(expected), `Expected discrepancy ${expected}, got ${[...codes].join(', ')}`);
  }

  // Blank repair reason rejected
  await expectInvErr(
    () => projectionService.repairProductBalance({ principal }, PROD_1, '   '),
    InventoryErrorCode.ValidationError,
  );

  // Explicit authorized repair fixes projection cleanly with traceable audit metadata
  const repaired = await projectionService.repairProductBalance(
    { principal },
    PROD_1,
    'Recover from simulated storage corruption',
  );
  assert.equal(repaired.reconciliationBefore.ok, false);
  assert.equal(repaired.reconciliationAfter.ok, true);
  assert.equal(repaired.rebuild.rebuildRecord.repairReason, 'Recover from simulated storage corruption');
  assert.ok(repaired.rebuild.rebuildRecord.repairedFromDiscrepancies.length >= 7);
  assert.equal(repaired.rebuild.balance?.projectionSchemaVersion, PROJECTION_SCHEMA_VERSION);
  assert.equal(repaired.rebuild.balance?.availableQty, '5000');
  assert.equal(repaired.rebuild.balance?.unavailableQty, '2000');
});

test('projection availability queries, zero-balance records, security, and tenant isolation', async () => {
  const { ledgerService, projectionService } = makeHarness();
  const principalA = makePrincipal({ tenantId: TENANT_A });
  const principalB = makePrincipal({ tenantId: TENANT_B });

  // Missing projection -> exists: false, NO fabricated zero defaults
  const missing = await projectionService.getProductAvailability({ principal: principalA }, PROD_1, '500');
  assert.equal(missing.exists, false);
  assert.equal(missing.availableQty, null);
  assert.equal(missing.hasSufficientAvailability, null);

  // Net-zero after receipt + full issue -> real zero-balance record IS preserved
  await ledgerService.postReceipt(
    { principal: principalA, idempotencyKey: 'z-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3000' }] },
  );
  await ledgerService.postIssue(
    { principal: principalA, idempotencyKey: 'z-2' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3000' }] },
  );
  await projectionService.catchUpProductFromLedger({ principal: principalA }, PROD_1);
  const zero = await projectionService.getProductAvailability({ principal: principalA }, PROD_1, '1000');
  assert.equal(zero.exists, true);
  assert.equal(zero.isZeroBalance, true);
  assert.equal(zero.availableQty, '0');
  assert.equal(zero.hasSufficientAvailability, false);
  assert.equal(zero.shortfallQty, '1000');

  // Tenant B cannot see Tenant A balance
  const crossTenant = await projectionService.getProductBalance({ principal: principalB }, PROD_1);
  assert.equal(crossTenant, null);

  // Missing principal fails closed
  await expectInvErr(
    () => projectionService.getProductAvailability({ principal: null }, PROD_1),
    InventoryErrorCode.ValidationError,
  );

  // Cross-tenant targetTenantId rejected
  await expectInvErr(
    () => projectionService.getProductBalance({ principal: principalA, targetTenantId: TENANT_B }, PROD_1),
    InventoryErrorCode.TenantMismatch,
  );

  // AI actor blocked from ALL mutating projection operations
  const ai = makePrincipal({ actorId: 'ai-agent', actorKind: ActorKind.AiAgent });
  const r = await ledgerService.postReceipt(
    { principal: principalA, idempotencyKey: 'ai-seed' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
  );
  await expectInvErr(
    () => projectionService.processPostedMovement({ principal: ai }, r.movements[0]),
    InventoryErrorCode.LifecycleBlocked,
  );
  await expectInvErr(
    () => projectionService.catchUpProductFromLedger({ principal: ai }, PROD_1),
    InventoryErrorCode.LifecycleBlocked,
  );
  await expectInvErr(
    () => projectionService.rebuildProductBalance({ principal: ai }, PROD_1),
    InventoryErrorCode.LifecycleBlocked,
  );
  await expectInvErr(
    () => projectionService.repairProductBalance({ principal: ai }, PROD_1, 'AI attempt'),
    InventoryErrorCode.LifecycleBlocked,
  );
});
