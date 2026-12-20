import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  asBatchId,
  asProductId,
  asUnitId,
  BatchLifecycleStatus,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
  InventoryTransactionType,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  StockMovementDirection,
  type AuthPrincipal,
  type BatchId,
  type BatchLinkedMovementRef,
  type ProductBatchRecord,
  type ProductId,
  type ProductRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
  type UnitId,
} from '../src/shared/index.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryProjectionRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { StockBalanceProjectionService } from '../server/modules/core-distribution/inventory/projectionService.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
  type LedgerBatchPolicyResolver,
} from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const PROD_1 = asProductId('prod-batch-001');
const PROD_2 = asProductId('prod-batch-002');
const PROD_UNBATCHED = asProductId('prod-std-001');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');
const BATCH_A1 = asBatchId('bat-a1');
const BATCH_A2 = asBatchId('bat-a2');
const BATCH_A3 = asBatchId('bat-a3');
const BATCH_OTHER_PROD = asBatchId('bat-p2');
const BATCH_OTHER_UNIT = asBatchId('bat-kg');
const BATCH_TENANT_B = asBatchId('bat-tb1');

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
  readonly expiryDate?: string | null;
  readonly status?: BatchLifecycleStatus;
  readonly statusReason?: string | null;
}): ProductBatchRecord {
  const status = params.status ?? BatchLifecycleStatus.Active;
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
      expiryDate: params.expiryDate === undefined ? '2027-06-30' : params.expiryDate,
    },
    lifecycle: {
      status,
      statusReason: params.statusReason ?? null,
      firstReceivedAt: null,
      version: 1,
      updatedAt: '2026-12-19T10:00:00.000Z',
      updatedBy: 'seed',
    },
    createdAt: '2026-12-19T10:00:00.000Z',
    createdBy: 'seed',
  };
}

function sumBatchLegs(legs: readonly BatchLinkedMovementRef[]): {
  available: bigint;
  unavailable: bigint;
} {
  let available = 0n;
  let unavailable = 0n;
  for (const leg of legs) {
    const qty = BigInt(leg.quantity);
    if (leg.bucket === StockBucket.Available) {
      available += leg.direction === StockMovementDirection.In ? qty : -qty;
    } else {
      unavailable += leg.direction === StockMovementDirection.In ? qty : -qty;
    }
  }
  return { available, unavailable };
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

async function makeHarness(options: {
  readonly batchTrackingEnabledProducts?: readonly ProductId[];
  readonly openingStockAllowedStatuses?: readonly ProductLifecycleStatus[];
} = {}) {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const batchRepo = new InMemoryProductBatchRepository({
    policyResolver: () => ({ expiryTrackingRequired: true }),
  });
  const projRepo = new InMemoryStockBalanceProjectionRepository();

  await batchRepo.registerBatch(makeBatchRecord({ id: BATCH_A1, batchNumber: 'LOT-A1' }));
  await batchRepo.registerBatch(makeBatchRecord({ id: BATCH_A2, batchNumber: 'LOT-A2' }));
  await batchRepo.registerBatch(makeBatchRecord({ id: BATCH_A3, batchNumber: 'LOT-A3' }));
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BATCH_OTHER_PROD, productId: PROD_2, baseUnitId: UNIT_KG, batchNumber: 'LOT-P2' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BATCH_OTHER_UNIT, productId: PROD_1, baseUnitId: UNIT_KG, batchNumber: 'LOT-KG' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BATCH_TENANT_B, tenantId: TENANT_B, productId: PROD_1, batchNumber: 'LOT-TB1' }),
  );

  const unitMap = new Map<string, TrustedProductBaseUnitRef>([
    [`${TENANT_A}:${PROD_1}`, { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
    [`${TENANT_A}:${PROD_2}`, { tenantId: TENANT_A, productId: PROD_2, baseUnitId: UNIT_KG, source: 'product_master' }],
    [`${TENANT_A}:${PROD_UNBATCHED}`, { tenantId: TENANT_A, productId: PROD_UNBATCHED, baseUnitId: UNIT_EA, source: 'product_master' }],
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

  const trackedSet = new Set(options.batchTrackingEnabledProducts ?? []);
  const batchPolicyResolver: LedgerBatchPolicyResolver = {
    async resolveBatchPolicy(_tenantId, productId) {
      return {
        batchTrackingEnabled: trackedSet.has(productId),
        expiryTrackingRequired: true,
      };
    },
  };

  let tick = 0;
  const clock = () => `2026-12-19T14:00:${String(tick++).padStart(2, '0')}.000Z`;

  const ledgerService = new StockLedgerService({
    repository: ledgerRepo,
    baseUnitResolver,
    productRepository,
    batchRepository: batchRepo,
    batchPolicyResolver,
    policy: {
      openingStockAllowedStatuses: options.openingStockAllowedStatuses,
    },
    clock,
  });

  const projectionService = new StockBalanceProjectionService({
    ledgerRepository: ledgerRepo,
    projectionRepository: projRepo,
    clock,
  });

  return { ledgerRepo, batchRepo, projRepo, ledgerService, projectionService };
}

test('batch ledger: single/multi-batch legs across receipt, issue, adjustment, and opening stock with exact parent reconciliation', async () => {
  const { ledgerService, projectionService } = await makeHarness({
    openingStockAllowedStatuses: [ProductLifecycleStatus.Active],
  });
  const principal = makePrincipal();

  // Opening stock with split across two batches (> Number.MAX_SAFE_INTEGER = 9007199254740991, within signed 64-bit)
  const openingRes = await ledgerService.postOpeningStock(
    { principal, idempotencyKey: 'bl-open-1' },
    {
      reason: 'Initial batch-tracked stock',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '10000000000000000',
          batchAllocations: [
            { batchId: BATCH_A1, quantity: '6000000000000000' },
            { batchId: BATCH_A2, quantity: '4000000000000000' },
          ],
        },
      ],
    },
  );
  assert.equal(openingRes.movements.length, 1);
  assert.equal(openingRes.batchLegs?.length, 2);
  assert.ok(openingRes.batchLegs!.every((l) => l.movementId === openingRes.movements[0].id));
  assert.ok(openingRes.batchLegs!.every((l) => l.transactionId === openingRes.transaction.id));

  // Receipt into single batch
  const rcptRes = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'bl-rcpt-1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '5000',
          batchAllocations: [{ batchId: BATCH_A3, quantity: '5000' }],
        },
      ],
    },
  );
  assert.equal(rcptRes.batchLegs?.length, 1);
  assert.equal(rcptRes.batchLegs![0].batchId, BATCH_A3);

  // Issue spanning two batches
  const issRes = await ledgerService.postIssue(
    { principal, idempotencyKey: 'bl-iss-1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '3500',
          batchAllocations: [
            { batchId: BATCH_A1, quantity: '2000' },
            { batchId: BATCH_A3, quantity: '1500' },
          ],
        },
      ],
    },
  );
  assert.equal(issRes.batchLegs?.length, 2);

  // Adjustment out against single batch (unavailable bucket receipt first then adjustment out)
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'bl-rcpt-unavail' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '1200',
          bucket: StockBucket.Unavailable,
          batchAllocations: [{ batchId: BATCH_A2, quantity: '1200' }],
        },
      ],
    },
  );
  const adjRes = await ledgerService.postAdjustment(
    { principal, idempotencyKey: 'bl-adj-1' },
    {
      reason: 'Damaged units written off',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          direction: StockMovementDirection.Out,
          bucket: StockBucket.Unavailable,
          quantity: '200',
          batchAllocations: [{ batchId: BATCH_A2, quantity: '200' }],
        },
      ],
    },
  );
  assert.equal(adjRes.batchLegs?.length, 1);
  assert.equal(adjRes.batchLegs![0].bucket, StockBucket.Unavailable);

  // Verify per-batch derived totals from immutable batch legs
  const a1Totals = sumBatchLegs(await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A1));
  const a2Totals = sumBatchLegs(await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A2));
  const a3Totals = sumBatchLegs(await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A3));
  assert.equal(a1Totals.available, 5999999999998000n);
  assert.equal(a2Totals.available, 4000000000000000n);
  assert.equal(a2Totals.unavailable, 1000n);
  assert.equal(a3Totals.available, 3500n);

  // Verify P3.3.4 projection compatibility — zero double-counting!
  const rebuilt = await projectionService.rebuildProductBalance({ principal }, PROD_1);
  assert.ok(rebuilt.balance !== null);
  assert.equal(rebuilt.balance.availableQty, '10000000000001500');
  assert.equal(rebuilt.balance.unavailableQty, '1000');
  assert.equal(rebuilt.balance.onHandQty, '10000000000002500');
  const recon = await projectionService.reconcileProductBalance({ principal }, PROD_1);
  assert.equal(recon.ok, true);
  assert.equal(recon.discrepancies.length, 0);

  // Query by movementId matches exact batch legs
  const byMv = await ledgerService.getBatchLegsByMovementId({ principal }, issRes.movements[0].id);
  assert.equal(byMv.length, 2);
  assert.equal(byMv[0].quantity, '2000');
  assert.equal(byMv[1].quantity, '1500');
});

test('batch ledger: rejects quantity mismatches, empty/duplicate allocations, cross-tenant/product/unit mismatches, and enforces batchTrackingEnabled policy', async () => {
  const { ledgerService } = await makeHarness({
    batchTrackingEnabledProducts: [PROD_1],
  });
  const principal = makePrincipal();

  // Policy-enforced unbatched line fails closed
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'rej-policy' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' }] },
      ),
    InventoryErrorCode.ValidationError,
  );

  // Unbatched product still works identically to P3.3.3
  const unbatchedRes = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'ok-unbatched' },
    { lines: [{ productId: PROD_UNBATCHED, baseUnitId: UNIT_EA, quantity: '2000' }] },
  );
  assert.equal(unbatchedRes.batchLegs?.length, 0);

  // Shortfall sum
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'rej-shortfall' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '5000',
              batchAllocations: [
                { batchId: BATCH_A1, quantity: '2000' },
                { batchId: BATCH_A2, quantity: '2999' },
              ],
            },
          ],
        },
      ),
    InventoryErrorCode.ValidationError,
  );

  // Excess sum
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'rej-excess' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '5000',
              batchAllocations: [{ batchId: BATCH_A1, quantity: '5001' }],
            },
          ],
        },
      ),
    InventoryErrorCode.ValidationError,
  );

  // Empty array
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'rej-empty' },
        {
          lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000', batchAllocations: [] }],
        },
      ),
    InventoryErrorCode.ValidationError,
  );

  // Duplicate batchId in same line
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'rej-dup' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '5000',
              batchAllocations: [
                { batchId: BATCH_A1, quantity: '2500' },
                { batchId: BATCH_A1, quantity: '2500' },
              ],
            },
          ],
        },
      ),
    InventoryErrorCode.ValidationError,
  );

  // Zero / float / negative quantity leg
  for (const badQty of ['0', '-1000', '1.5']) {
    await expectInvErr(
      () =>
        ledgerService.postReceipt(
          { principal, idempotencyKey: `rej-qty-${badQty}` },
          {
            lines: [
              {
                productId: PROD_1,
                baseUnitId: UNIT_EA,
                quantity: '1000',
                batchAllocations: [{ batchId: BATCH_A1, quantity: badQty }],
              },
            ],
          },
        ),
      InventoryErrorCode.ValidationError,
    );
  }

  // Cross-tenant batch lookup fails closed (NotFound inside tenant scope)
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'rej-xtenant' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              batchAllocations: [{ batchId: BATCH_TENANT_B, quantity: '1000' }],
            },
          ],
        },
      ),
    InventoryErrorCode.NotFound,
  );

  // Cross-product batch mismatch
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'rej-xprod' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              batchAllocations: [{ batchId: BATCH_OTHER_PROD, quantity: '1000' }],
            },
          ],
        },
      ),
    InventoryErrorCode.ValidationError,
  );

  // Base unit mismatch
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'rej-unit' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              batchAllocations: [{ batchId: BATCH_OTHER_UNIT, quantity: '1000' }],
            },
          ],
        },
      ),
    InventoryErrorCode.BaseUnitMismatch,
  );
});

test('batch ledger: idempotent replay preserves batch legs with zero duplicates and detects allocation payload conflicts', async () => {
  const { ledgerService } = await makeHarness();
  const principal = makePrincipal();

  const first = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'idem-bat-1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '5000',
          batchAllocations: [
            { batchId: BATCH_A1, quantity: '3000' },
            { batchId: BATCH_A2, quantity: '2000' },
          ],
        },
      ],
    },
  );
  assert.equal(first.replayed, false);
  assert.equal(first.batchLegs?.length, 2);

  const replay = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'idem-bat-1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '5000',
          batchAllocations: [
            { batchId: BATCH_A1, quantity: '3000' },
            { batchId: BATCH_A2, quantity: '2000' },
          ],
        },
      ],
    },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.transaction.id, first.transaction.id);
  assert.deepEqual(replay.batchLegs, first.batchLegs);
  assert.equal((await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A1)).length, 1);

  // Same key, changed batch split -> IDEMPOTENCY_KEY_CONFLICT
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'idem-bat-1' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '5000',
              batchAllocations: [
                { batchId: BATCH_A1, quantity: '2500' },
                { batchId: BATCH_A2, quantity: '2500' },
              ],
            },
          ],
        },
      ),
    InventoryErrorCode.IdempotencyConflict,
  );
});

test('batch ledger: concurrency prevents same-batch over-issue and deadlocks on reversed multi-batch order', async () => {
  const { ledgerService } = await makeHarness();
  const principal = makePrincipal();

  // Seed BATCH_A1 = 10000, BATCH_A2 = 10000
  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'conc-seed' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '20000',
          batchAllocations: [
            { batchId: BATCH_A1, quantity: '10000' },
            { batchId: BATCH_A2, quantity: '10000' },
          ],
        },
      ],
    },
  );

  // 4 concurrent issues of 4000 from BATCH_A1 (total product stock = 20000, but BATCH_A1 only has 10000)
  const race = await Promise.allSettled(
    [1, 2, 3, 4].map((idx) =>
      ledgerService.postIssue(
        { principal, idempotencyKey: `conc-iss-${idx}` },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '4000',
              batchAllocations: [{ batchId: BATCH_A1, quantity: '4000' }],
            },
          ],
        },
      ),
    ),
  );
  const succeeded = race.filter((r) => r.status === 'fulfilled');
  const rejected = race.filter((r) => r.status === 'rejected');
  assert.equal(succeeded.length, 2);
  assert.equal(rejected.length, 2);
  for (const rej of rejected) {
    assert.ok(rej.reason instanceof InventoryError);
    assert.equal(rej.reason.code, InventoryErrorCode.InsufficientStock);
  }
  assert.equal(sumBatchLegs(await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A1)).available, 2000n);

  // Reversed multi-batch ordering must complete cleanly without deadlock
  const multiRace = await Promise.all([
    ledgerService.postIssue(
      { principal, idempotencyKey: 'conc-multi-1' },
      {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '2000',
            batchAllocations: [
              { batchId: BATCH_A1, quantity: '1000' },
              { batchId: BATCH_A2, quantity: '1000' },
            ],
          },
        ],
      },
    ),
    ledgerService.postIssue(
      { principal, idempotencyKey: 'conc-multi-2' },
      {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '2000',
            batchAllocations: [
              { batchId: BATCH_A2, quantity: '1000' },
              { batchId: BATCH_A1, quantity: '1000' },
            ],
          },
        ],
      },
    ),
  ]);
  assert.equal(multiRace.length, 2);
  assert.equal(sumBatchLegs(await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A1)).available, 0n);
  assert.equal(sumBatchLegs(await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A2)).available, 8000n);
});

test('batch ledger: exact reversal preserves batchId/bucket, blocks duplicates & reversal-of-reversal, blocks negative batch reversal, and handles concurrent reversals', async () => {
  const { ledgerService, projectionService } = await makeHarness();
  const principal = makePrincipal();

  const rcpt = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'rev-rcpt-1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '10000',
          batchAllocations: [
            { batchId: BATCH_A1, quantity: '6000' },
            { batchId: BATCH_A2, quantity: '4000' },
          ],
        },
      ],
    },
  );

  const iss = await ledgerService.postIssue(
    { principal, idempotencyKey: 'rev-iss-1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '5000',
          batchAllocations: [{ batchId: BATCH_A1, quantity: '5000' }],
        },
      ],
    },
  );

  // Reversing original receipt while BATCH_A1 only has 1000 remaining must fail closed (would go -5000)
  await expectInvErr(
    () =>
      ledgerService.postReversal(
        { principal, idempotencyKey: 'rev-rcpt-blocked' },
        { originalTransactionId: rcpt.transaction.id, reason: 'Attempt unsafe receipt reversal' },
      ),
    InventoryErrorCode.InsufficientStock,
  );

  // Reverse the issue concurrently twice with distinct keys -> strictly 1 succeeds, 1 ALREADY_REVERSED
  const revRace = await Promise.allSettled([
    ledgerService.postReversal(
      { principal, idempotencyKey: 'rev-iss-race-1' },
      { originalTransactionId: iss.transaction.id, reason: 'Duplicate order cancellation' },
    ),
    ledgerService.postReversal(
      { principal, idempotencyKey: 'rev-iss-race-2' },
      { originalTransactionId: iss.transaction.id, reason: 'Duplicate order cancellation' },
    ),
  ]);
  const revOk = revRace.filter((r) => r.status === 'fulfilled');
  const revErr = revRace.filter((r) => r.status === 'rejected');
  assert.equal(revOk.length, 1);
  assert.equal(revErr.length, 1);
  assert.equal((revErr[0].reason as InventoryError).code, InventoryErrorCode.AlreadyReversed);

  const revResult = revOk[0].value;
  assert.equal(revResult.batchLegs?.length, 1);
  assert.equal(revResult.batchLegs![0].batchId, BATCH_A1);
  assert.equal(revResult.batchLegs![0].reversesBatchId, BATCH_A1);
  assert.equal(revResult.batchLegs![0].reversesMovementId, iss.movements[0].id);
  assert.equal(revResult.batchLegs![0].direction, StockMovementDirection.In);
  assert.equal(revResult.batchLegs![0].quantity, '5000');

  // Reversal-of-reversal rejected
  await expectInvErr(
    () =>
      ledgerService.postReversal(
        { principal, idempotencyKey: 'rev-of-rev' },
        { originalTransactionId: revResult.transaction.id, reason: 'Should fail' },
      ),
    InventoryErrorCode.ReversalNotAllowed,
  );

  // Now reversing original receipt succeeds cleanly because BATCH_A1 has full 6000 again
  const rcptRev = await ledgerService.postReversal(
    { principal, idempotencyKey: 'rev-rcpt-ok' },
    { originalTransactionId: rcpt.transaction.id, reason: 'Return entire receipt' },
  );
  assert.equal(rcptRev.batchLegs?.length, 2);
  assert.equal(sumBatchLegs(await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A1)).available, 0n);
  assert.equal(sumBatchLegs(await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A2)).available, 0n);

  await projectionService.rebuildProductBalance({ principal }, PROD_1);
  const recon = await projectionService.reconcileProductBalance({ principal }, PROD_1);
  assert.equal(recon.ok, true);
  assert.equal(recon.projectionOnHandQty, '0');
});

test('batch ledger: lifecycle restrictions block invalid posting while preserving historical leg traceability', async () => {
  const { batchRepo, ledgerService } = await makeHarness();
  const principal = makePrincipal();

  await ledgerService.postReceipt(
    { principal, idempotencyKey: 'lc-rcpt-1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '5000',
          batchAllocations: [{ batchId: BATCH_A1, quantity: '5000' }],
        },
      ],
    },
  );

  // Quarantine -> blocks issue
  await batchRepo.updateLifecycleStatusOnly({
    tenantId: TENANT_A,
    batchId: BATCH_A1,
    nextStatus: BatchLifecycleStatus.Quarantined,
    reason: 'Quality hold',
    updatedAt: '2026-12-19T14:30:00.000Z',
    updatedBy: 'qa-user',
  });
  await expectInvErr(
    () =>
      ledgerService.postIssue(
        { principal, idempotencyKey: 'lc-iss-quar' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              batchAllocations: [{ batchId: BATCH_A1, quantity: '1000' }],
            },
          ],
        },
      ),
    InventoryErrorCode.LifecycleBlocked,
  );

  // Archive -> blocks receipt & issue, historical legs remain readable
  await batchRepo.updateLifecycleStatusOnly({
    tenantId: TENANT_A,
    batchId: BATCH_A1,
    nextStatus: BatchLifecycleStatus.Archived,
    reason: 'Retired lot',
    updatedAt: '2026-12-19T14:31:00.000Z',
    updatedBy: 'qa-user',
  });
  await expectInvErr(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'lc-rcpt-arch' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '1000',
              batchAllocations: [{ batchId: BATCH_A1, quantity: '1000' }],
            },
          ],
        },
      ),
    InventoryErrorCode.LifecycleBlocked,
  );

  const history = await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A1);
  assert.equal(history.length, 1);
  assert.equal(history[0].quantity, '5000');
});

test('batch ledger: mid-commit batch-leg fault rolls back entire bundle atomically and allows clean retry', async () => {
  const { ledgerRepo, ledgerService } = await makeHarness();
  const principal = makePrincipal();

  ledgerRepo.setFaultHooks({ midCommitAfterBatchLegIndex: 0 });
  await assert.rejects(
    () =>
      ledgerService.postReceipt(
        { principal, idempotencyKey: 'fault-bat-1' },
        {
          lines: [
            {
              productId: PROD_1,
              baseUnitId: UNIT_EA,
              quantity: '5000',
              batchAllocations: [
                { batchId: BATCH_A1, quantity: '3000' },
                { batchId: BATCH_A2, quantity: '2000' },
              ],
            },
          ],
        },
      ),
    /Simulated mid-commit batch-leg persistence failure/i,
  );

  // Zero partial state persisted
  assert.equal((await ledgerService.listPostedTransactions({ principal })).total, 0);
  assert.equal((await ledgerService.listPostedMovements({ principal })).total, 0);
  assert.equal((await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A1)).length, 0);
  assert.equal((await ledgerService.getBatchLegsByBatchId({ principal }, BATCH_A2)).length, 0);

  // Clear fault hook and retry with the exact same idempotency key — succeeds cleanly!
  ledgerRepo.setFaultHooks({});
  const retry = await ledgerService.postReceipt(
    { principal, idempotencyKey: 'fault-bat-1' },
    {
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '5000',
          batchAllocations: [
            { batchId: BATCH_A1, quantity: '3000' },
            { batchId: BATCH_A2, quantity: '2000' },
          ],
        },
      ],
    },
  );
  assert.equal(retry.replayed, false);
  assert.equal(retry.movements[0].sequence, '1');
  assert.equal(retry.batchLegs?.length, 2);
});

test('batch ledger: AvailabilityTransfer remains explicitly blocked', async () => {
  const { ledgerService } = await makeHarness();
  const principal = makePrincipal();

  const internal = ledgerService as unknown as {
    postStandardTransaction: (params: Record<string, unknown>) => Promise<unknown>;
  };
  await expectInvErr(
    () =>
      internal.postStandardTransaction({
        ctx: { principal, idempotencyKey: 'av-xfer-blocked' },
        operation: 'availability_transfer',
        requiredPermission: INVENTORY_PERMISSIONS.WRITE,
        transactionType: InventoryTransactionType.AvailabilityTransfer,
        eventType: 'core.distribution.inventory.availability_transfer_posted',
        referenceType: 'manual',
        referenceId: null,
        reason: 'Must stay blocked',
        rawPayloadForHash: {},
        plannedLines: [],
      }),
    InventoryErrorCode.InvalidMovementSemantics,
  );
});
