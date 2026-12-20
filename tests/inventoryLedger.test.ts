import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActorKind,
  asProductId,
  asUnitId,
  DomainId,
  INVENTORY_PERMISSIONS,
  InventoryError,
  InventoryErrorCode,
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
  type TenantId,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import { DomainEventBus } from '../server/events/eventBus.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
  type PostingLifecycleStage,
  type StockLedgerPolicy,
} from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const PROD_1 = asProductId('prod-101');
const PROD_2 = asProductId('prod-102');
const PROD_ARCHIVED = asProductId('prod-archived');
const PROD_DISC = asProductId('prod-disc');
const PROD_DRAFT = asProductId('prod-draft');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');

const ALL_INVENTORY_PERMS = Object.values(INVENTORY_PERMISSIONS);

function makePrincipal(overrides: Partial<AuthPrincipal> = {}): AuthPrincipal {
  return {
    actorId: 'user-manager',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['warehouse_manager'],
    permissions: ALL_INVENTORY_PERMS,
    ...overrides,
  };
}

function makeProductRecord(
  tenantId: TenantId,
  id: ProductId,
  status: ProductLifecycleStatus,
): ProductRecord {
  return {
    id,
    tenantId,
    sku: `SKU-${id}`,
    nameEn: `Product ${id}`,
    nameUr: `پروڈکٹ ${id}`,
    description: null,
    classification: ProductClassification.CoreGoods,
    lifecycleStatus: status,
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

function makeHarness(options?: {
  readonly policy?: StockLedgerPolicy;
  readonly eventBus?: DomainEventBus;
  readonly unitMap?: Map<string, TrustedProductBaseUnitRef | null>;
  readonly productStatusMap?: Map<string, ProductLifecycleStatus>;
  readonly onLifecycleStage?: (stage: PostingLifecycleStage, txId: string) => void;
}) {
  const repo = new InMemoryStockLedgerRepository();
  const unitMap =
    options?.unitMap ??
    new Map<string, TrustedProductBaseUnitRef | null>([
      [`${TENANT_A}:${PROD_1}`, { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
      [`${TENANT_A}:${PROD_2}`, { tenantId: TENANT_A, productId: PROD_2, baseUnitId: UNIT_KG, source: 'product_master' }],
      [`${TENANT_A}:${PROD_ARCHIVED}`, { tenantId: TENANT_A, productId: PROD_ARCHIVED, baseUnitId: UNIT_EA, source: 'product_master' }],
      [`${TENANT_A}:${PROD_DISC}`, { tenantId: TENANT_A, productId: PROD_DISC, baseUnitId: UNIT_EA, source: 'product_master' }],
      [`${TENANT_A}:${PROD_DRAFT}`, { tenantId: TENANT_A, productId: PROD_DRAFT, baseUnitId: UNIT_EA, source: 'product_master' }],
      [`${TENANT_B}:${PROD_1}`, { tenantId: TENANT_B, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
    ]);

  const productStatusMap =
    options?.productStatusMap ??
    new Map<string, ProductLifecycleStatus>([
      [`${TENANT_A}:${PROD_1}`, ProductLifecycleStatus.Active],
      [`${TENANT_A}:${PROD_2}`, ProductLifecycleStatus.Active],
      [`${TENANT_A}:${PROD_ARCHIVED}`, ProductLifecycleStatus.Archived],
      [`${TENANT_A}:${PROD_DISC}`, ProductLifecycleStatus.Discontinued],
      [`${TENANT_A}:${PROD_DRAFT}`, ProductLifecycleStatus.Draft],
      [`${TENANT_B}:${PROD_1}`, ProductLifecycleStatus.Active],
    ]);

  const baseUnitResolver: LedgerBaseUnitResolver = {
    async resolveProductBaseUnit(tenantId, productId) {
      const key = `${tenantId}:${productId}`;
      return unitMap.has(key) ? unitMap.get(key)! : null;
    },
  };

  const productRepository = {
    async getById(tenantId: TenantId, id: ProductId): Promise<ProductRecord | null> {
      const status = productStatusMap.get(`${tenantId}:${id}`);
      if (!status) return null;
      return makeProductRecord(tenantId, id, status);
    },
  };

  let tick = 0;
  const service = new StockLedgerService({
    repository: repo,
    baseUnitResolver,
    productRepository,
    eventBus: options?.eventBus,
    policy: options?.policy,
    clock: () => `2026-12-19T12:00:${String(tick++).padStart(2, '0')}.000Z`,
    onLifecycleStage: options?.onLifecycleStage,
  });

  return { repo, service };
}

async function expectInventoryError(
  fn: () => Promise<unknown>,
  expectedCode: InventoryErrorCode,
): Promise<InventoryError> {
  try {
    await fn();
  } catch (err) {
    assert.ok(err instanceof InventoryError, `Expected InventoryError, got ${String(err)}`);
    assert.equal(
      err.code,
      expectedCode,
      `Expected ${expectedCode}, got ${err.code} (${err.message})`,
    );
    return err;
  }
  assert.fail(`Expected InventoryError(${expectedCode}), but promise resolved.`);
}

test('ledger core: receipt, issue, and adjustment follow Draft -> Validated -> Posted lifecycle', async () => {
  const stages: PostingLifecycleStage[] = [];
  const { service } = makeHarness({
    onLifecycleStage: (stage) => stages.push(stage),
  });
  const principal = makePrincipal();

  const rcpt = await service.postReceipt(
    { principal, idempotencyKey: 'rcpt-1' },
    {
      referenceId: 'grn-01',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '10000' }],
    },
  );
  assert.equal(rcpt.lifecycleStage, 'posted');
  assert.equal(rcpt.replayed, false);
  assert.equal(rcpt.transaction.status, InventoryTransactionStatus.Posted);
  assert.equal(rcpt.movements[0].movementType, StockMovementType.Receipt);
  assert.equal(rcpt.movements[0].direction, StockMovementDirection.In);
  assert.equal(rcpt.movements[0].sequence, '1');
  assert.equal(rcpt.movements[0].balanceBefore, '0');
  assert.equal(rcpt.movements[0].balanceAfter, '10000');
  assert.deepEqual(stages, ['draft', 'validated', 'posted']);

  // Receipt into unavailable bucket
  await service.postReceipt(
    { principal, idempotencyKey: 'rcpt-unavail' },
    {
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '2500', bucket: StockBucket.Unavailable }],
    },
  );

  // Issue from available succeeds
  const issue = await service.postIssue(
    { principal, idempotencyKey: 'iss-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '4000' }] },
  );
  assert.equal(issue.movements[0].balanceBefore, '10000');
  assert.equal(issue.movements[0].balanceAfter, '6000');

  // Issue from unavailable MUST fail closed
  await expectInventoryError(
    () =>
      service.postIssue(
        { principal, idempotencyKey: 'iss-unavail' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100', bucket: StockBucket.Unavailable }] },
      ),
    InventoryErrorCode.InvalidMovementSemantics,
  );

  // Approved adjustment_in and adjustment_out with mandatory reason
  await service.postAdjustment(
    { principal, idempotencyKey: 'adj-in-1' },
    {
      reason: 'Cycle count surplus',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: StockMovementDirection.In, quantity: '1000' }],
    },
  );
  await service.postAdjustment(
    { principal, idempotencyKey: 'adj-out-1' },
    {
      reason: 'Damaged write-off',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: StockMovementDirection.Out, quantity: '500', bucket: StockBucket.Unavailable }],
    },
  );
  // Missing/blank reason rejected
  await expectInventoryError(
    () =>
      service.postAdjustment(
        { principal, idempotencyKey: 'adj-bad' },
        {
          reason: '   ',
          lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: StockMovementDirection.In, quantity: '100' }],
        },
      ),
    InventoryErrorCode.ValidationError,
  );

  const totals = await service.deriveProductBucketTotals({ principal }, PROD_1);
  assert.equal(totals.ok, true);
  assert.equal(totals.availableQty, '7000');
  assert.equal(totals.unavailableQty, '2000');
  assert.equal(totals.onHandQty, '9000');
  assert.equal(totals.movementCount, 5);
});

test('ledger opening stock: fails closed until policy configured, enforces uniqueness & prior movements', async () => {
  const principal = makePrincipal();

  // Default policy: openingStockAllowedStatuses = [] -> fail closed!
  const defaultHarness = makeHarness();
  await expectInventoryError(
    () =>
      defaultHarness.service.postOpeningStock(
        { principal, idempotencyKey: 'op-default' },
        { reason: 'Go-live load', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }] },
      ),
    InventoryErrorCode.ProductNotEligible,
  );

  // Explicitly configured policy allowing active only
  const { service } = makeHarness({
    policy: { openingStockAllowedStatuses: [ProductLifecycleStatus.Active] },
  });

  await expectInventoryError(
    () =>
      service.postOpeningStock(
        { principal, idempotencyKey: 'op-draft' },
        { reason: 'Go-live load', lines: [{ productId: PROD_DRAFT, baseUnitId: UNIT_EA, quantity: '5000' }] },
      ),
    InventoryErrorCode.ProductNotEligible,
  );

  const op = await service.postOpeningStock(
    { principal, idempotencyKey: 'op-1' },
    { reason: 'Initial go-live balance', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }] },
  );
  assert.equal(op.transaction.transactionType, InventoryTransactionType.OpeningStock);

  // Duplicate opening stock rejected
  await expectInventoryError(
    () =>
      service.postOpeningStock(
        { principal, idempotencyKey: 'op-2' },
        { reason: 'Second attempt', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' }] },
      ),
    InventoryErrorCode.OpeningStockAlreadyPosted,
  );

  // Opening stock after prior movement rejected
  await service.postReceipt(
    { principal, idempotencyKey: 'rcpt-p2' },
    { lines: [{ productId: PROD_2, baseUnitId: UNIT_KG, quantity: '2000' }] },
  );
  await expectInventoryError(
    () =>
      service.postOpeningStock(
        { principal, idempotencyKey: 'op-p2' },
        { reason: 'Late opening', lines: [{ productId: PROD_2, baseUnitId: UNIT_KG, quantity: '1000' }] },
      ),
    InventoryErrorCode.OpeningStockAlreadyPosted,
  );
});

test('ledger atomicity & rollback: multi-movement failure and simulated mid-commit faults leave zero partial state', async () => {
  const { repo, service } = makeHarness();
  const principal = makePrincipal();

  // Multi-product atomic receipt succeeds together
  const rcpt = await service.postReceipt(
    { principal, idempotencyKey: 'multi-rcpt' },
    {
      lines: [
        { productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' },
        { productId: PROD_2, baseUnitId: UNIT_KG, quantity: '2000' },
      ],
    },
  );
  assert.equal(rcpt.movements.length, 2);

  // Multi-product issue fails on line 2 -> line 1 MUST NOT commit
  await expectInventoryError(
    () =>
      service.postIssue(
        { principal, idempotencyKey: 'multi-iss-fail' },
        {
          lines: [
            { productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3000' },
            { productId: PROD_2, baseUnitId: UNIT_KG, quantity: '9000' }, // insufficient
          ],
        },
      ),
    InventoryErrorCode.InsufficientStock,
  );

  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_1)).availableQty, '5000');
  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_2)).availableQty, '2000');
  assert.equal((await service.listPostedTransactions({ principal })).total, 1);

  // Simulated mid-commit persistence failure rolls back completely AND retry succeeds
  repo.setFaultHooks({ midCommitAfterMovementIndex: 1 });
  await assert.rejects(
    () =>
      service.postIssue(
        { principal, idempotencyKey: 'multi-iss-retry' },
        {
          lines: [
            { productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' },
            { productId: PROD_2, baseUnitId: UNIT_KG, quantity: '500' },
          ],
        },
      ),
    /Simulated mid-commit persistence failure/,
  );
  assert.equal((await service.listPostedTransactions({ principal })).total, 1);
  assert.equal((await service.listPostedMovements({ principal })).total, 2);

  // Clear fault hook -> same idempotency key is NOT poisoned and succeeds
  repo.setFaultHooks({});
  const retried = await service.postIssue(
    { principal, idempotencyKey: 'multi-iss-retry' },
    {
      lines: [
        { productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' },
        { productId: PROD_2, baseUnitId: UNIT_KG, quantity: '500' },
      ],
    },
  );
  assert.equal(retried.replayed, false);
  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_1)).availableQty, '4000');
  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_2)).availableQty, '1500');
});

test('ledger immutability & draft invisibility: posted history is deeply frozen and never rewritten', async () => {
  const { repo, service } = makeHarness();
  const principal = makePrincipal();

  // Repository exposes no update/delete methods
  assert.equal('update' in repo, false);
  assert.equal('delete' in repo, false);
  assert.equal('remove' in repo, false);

  // Invalid draft never visible in posted queries
  await expectInventoryError(
    () =>
      service.postIssue(
        { principal, idempotencyKey: 'bad-iss' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' }] },
      ),
    InventoryErrorCode.InsufficientStock,
  );
  assert.equal((await service.listPostedTransactions({ principal })).total, 0);
  assert.equal((await service.listPostedMovements({ principal })).total, 0);

  const posted = await service.postReceipt(
    { principal, idempotencyKey: 'imm-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000' }] },
  );
  const fetchedTx = await service.getPostedTransaction({ principal }, posted.transaction.id);
  const fetchedMv = await service.getPostedMovement({ principal }, posted.movements[0].id);
  assert.ok(fetchedTx && fetchedMv);
  assert.equal(Object.isFrozen(fetchedTx), true);
  assert.equal(Object.isFrozen(fetchedTx.movementIds), true);
  assert.equal(Object.isFrozen(fetchedMv), true);
  assert.throws(() => {
    (fetchedMv as { quantity: string }).quantity = '999999';
  }, TypeError);

  // Reversal MUST leave original transaction completely unchanged
  const rev = await service.postReversal(
    { principal, idempotencyKey: 'imm-rev' },
    { originalTransactionId: posted.transaction.id, reason: 'Entry error' },
  );
  const afterRevOrig = await service.getPostedTransaction({ principal }, posted.transaction.id);
  assert.deepEqual(afterRevOrig, fetchedTx);
  assert.equal(afterRevOrig?.reversedByTransactionId, null);
  assert.equal(rev.transaction.reversesTransactionId, posted.transaction.id);
});

test('ledger idempotency: canonical replay, payload conflict, and cross-tenant isolation', async () => {
  const bus = new DomainEventBus();
  let publishedCount = 0;
  bus.register({
    consumerDomain: DomainId.CoreDistribution,
    eventType: 'core.distribution.inventory.receipt_posted',
    handle: async () => {
      publishedCount += 1;
    },
  });
  const { service } = makeHarness({ eventBus: bus });
  const principalA = makePrincipal({ tenantId: TENANT_A });
  const principalB = makePrincipal({ tenantId: TENANT_B });

  const first = await service.postReceipt(
    { principal: principalA, idempotencyKey: 'shared-key-1' },
    {
      referenceId: 'grn-1',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '3000' }],
    },
  );
  // Same key + equivalent payload with reordered keys -> replay
  const replay = await service.postReceipt(
    { principal: principalA, idempotencyKey: 'shared-key-1' },
    {
      lines: [{ quantity: '3000', baseUnitId: UNIT_EA, productId: PROD_1 }],
      referenceId: 'grn-1',
    },
  );
  assert.equal(replay.replayed, true);
  assert.equal(replay.transaction.id, first.transaction.id);
  assert.equal(replay.transaction.postingId, first.transaction.postingId);
  assert.equal(publishedCount, 1);

  // Same key + different payload -> conflict
  await expectInventoryError(
    () =>
      service.postReceipt(
        { principal: principalA, idempotencyKey: 'shared-key-1' },
        {
          referenceId: 'grn-1',
          lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '4000' }],
        },
      ),
    InventoryErrorCode.IdempotencyConflict,
  );

  // Same key under Tenant B is completely isolated
  const tenantBRes = await service.postReceipt(
    { principal: principalB, idempotencyKey: 'shared-key-1' },
    {
      referenceId: 'grn-b',
      lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '7000' }],
    },
  );
  assert.equal(tenantBRes.replayed, false);
  assert.notEqual(tenantBRes.transaction.id, first.transaction.id);
  assert.equal(await service.getPostedTransaction({ principal: principalA }, tenantBRes.transaction.id), null);
  assert.equal(await service.getPostedTransaction({ principal: principalB }, first.transaction.id), null);
});

test('ledger concurrency: duplicate in-flight keys post once; concurrent issues never oversell or deadlock', async () => {
  const { service } = makeHarness();
  const principal = makePrincipal();

  // 5 concurrent identical receipt requests -> strictly 1 commit, 4 replays
  const dupResults = await Promise.all(
    Array.from({ length: 5 }, () =>
      service.postReceipt(
        { principal, idempotencyKey: 'race-idem' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '10000' }] },
      ),
    ),
  );
  const fresh = dupResults.filter((r) => !r.replayed);
  const replays = dupResults.filter((r) => r.replayed);
  assert.equal(fresh.length, 1);
  assert.equal(replays.length, 4);
  for (const r of dupResults) {
    assert.equal(r.transaction.id, fresh[0].transaction.id);
    assert.equal(r.transaction.postingId, fresh[0].transaction.postingId);
  }
  assert.equal((await service.listPostedMovements({ principal })).total, 1);

  // 4 concurrent issues of 4000 against 10000 available -> strictly 2 succeed, 2 fail
  const settledIssues = await Promise.allSettled(
    Array.from({ length: 4 }, (_, i) =>
      service.postIssue(
        { principal, idempotencyKey: `race-iss-${i}` },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '4000' }] },
      ),
    ),
  );
  const succeeded = settledIssues.filter((s) => s.status === 'fulfilled');
  const failed = settledIssues.filter((s) => s.status === 'rejected');
  assert.equal(succeeded.length, 2);
  assert.equal(failed.length, 2);
  for (const f of failed) {
    assert.ok(f.reason instanceof InventoryError);
    assert.equal(f.reason.code, InventoryErrorCode.InsufficientStock);
  }
  const totals = await service.deriveProductBucketTotals({ principal }, PROD_1);
  assert.equal(totals.ok, true);
  assert.equal(totals.availableQty, '2000');

  // Deadlock-free concurrent multi-product operations with reversed line orders ([P1,P2] vs [P2,P1])
  await service.postReceipt(
    { principal, idempotencyKey: 'seed-p2' },
    { lines: [{ productId: PROD_2, baseUnitId: UNIT_KG, quantity: '5000' }] },
  );
  const deadlockCheck = await Promise.all([
    service.postReceipt(
      { principal, idempotencyKey: 'dl-1' },
      {
        lines: [
          { productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' },
          { productId: PROD_2, baseUnitId: UNIT_KG, quantity: '200' },
        ],
      },
    ),
    service.postReceipt(
      { principal, idempotencyKey: 'dl-2' },
      {
        lines: [
          { productId: PROD_2, baseUnitId: UNIT_KG, quantity: '300' },
          { productId: PROD_1, baseUnitId: UNIT_EA, quantity: '400' },
        ],
      },
    ),
  ]);
  assert.equal(deadlockCheck.length, 2);
  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_1)).availableQty, '2500');
  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_2)).availableQty, '5500');
});

test('ledger reversals: full reversal, concurrent duplicate block, reversal-of-reversal block, and insufficient-stock rollback', async () => {
  const { service } = makeHarness();
  const principal = makePrincipal();

  const multiRcpt = await service.postReceipt(
    { principal, idempotencyKey: 'rev-seed' },
    {
      lines: [
        { productId: PROD_1, baseUnitId: UNIT_EA, quantity: '10000' },
        { productId: PROD_2, baseUnitId: UNIT_KG, quantity: '5000' },
      ],
    },
  );
  // Partially consume PROD_1 -> reversing full multiRcpt MUST roll back both legs
  const partialIssue = await service.postIssue(
    { principal, idempotencyKey: 'rev-block-iss' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '6000' }] },
  );
  await expectInventoryError(
    () =>
      service.postReversal(
        { principal, idempotencyKey: 'rev-multi-fail' },
        { originalTransactionId: multiRcpt.transaction.id, reason: 'Try undo consumed GRN' },
      ),
    InventoryErrorCode.InsufficientStock,
  );
  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_2)).availableQty, '5000');

  // Reverse the issue first (concurrent duplicate attempts -> 1 success, 1 ALREADY_REVERSED)
  const raceRevs = await Promise.allSettled([
    service.postReversal(
      { principal, idempotencyKey: 'rev-iss-a' },
      { originalTransactionId: partialIssue.transaction.id, reason: 'Order cancelled' },
    ),
    service.postReversal(
      { principal, idempotencyKey: 'rev-iss-b' },
      { originalTransactionId: partialIssue.transaction.id, reason: 'Order cancelled' },
    ),
  ]);
  const revOk = raceRevs.filter((r) => r.status === 'fulfilled');
  const revErr = raceRevs.filter((r) => r.status === 'rejected');
  assert.equal(revOk.length, 1);
  assert.equal(revErr.length, 1);
  assert.equal((revErr[0].reason as InventoryError).code, InventoryErrorCode.AlreadyReversed);

  const issueReversal = revOk[0].value;
  // Reversal of reversal blocked
  await expectInventoryError(
    () =>
      service.postReversal(
        { principal, idempotencyKey: 'rev-of-rev' },
        { originalTransactionId: issueReversal.transaction.id, reason: 'Try double undo' },
      ),
    InventoryErrorCode.ReversalNotAllowed,
  );

  // Idempotent replay of successful reversal returns original reversal
  const winningKey = issueReversal.transaction.idempotencyKey;
  const revReplay = await service.postReversal(
    { principal, idempotencyKey: winningKey },
    { originalTransactionId: partialIssue.transaction.id, reason: 'Order cancelled' },
  );
  assert.equal(revReplay.replayed, true);
  assert.equal(revReplay.transaction.id, issueReversal.transaction.id);

  // Now PROD_1 is back to 10000 -> full multi-product receipt reversal succeeds atomically
  const fullRev = await service.postReversal(
    { principal, idempotencyKey: 'rev-multi-ok' },
    { originalTransactionId: multiRcpt.transaction.id, reason: 'Reverse duplicate GRN' },
  );
  assert.equal(fullRev.movements.length, 2);
  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_1)).availableQty, '0');
  assert.equal((await service.deriveProductBucketTotals({ principal }, PROD_2)).availableQty, '0');
});

test('ledger validation, BigInt precision, product/base-unit guards, and lifecycle rules', async () => {
  const { service } = makeHarness();
  const principal = makePrincipal();

  // Exact boundary MAX_INVENTORY_SCALED_QUANTITY and overflow rejection
  const maxStr = MAX_INVENTORY_SCALED_QUANTITY.toString();
  await service.postReceipt(
    { principal, idempotencyKey: 'big-1' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: maxStr }] },
  );
  await expectInventoryError(
    () =>
      service.postReceipt(
        { principal, idempotencyKey: 'big-overflow' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1' }] },
      ),
    InventoryErrorCode.QuantityOverflow,
  );

  // Unresolved base unit fails closed
  await expectInventoryError(
    () =>
      service.postReceipt(
        { principal, idempotencyKey: 'no-unit' },
        { lines: [{ productId: asProductId('unknown-prod'), baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.NotFound,
  );

  // Wrong base unit rejected
  await expectInventoryError(
    () =>
      service.postReceipt(
        { principal, idempotencyKey: 'wrong-unit' },
        { lines: [{ productId: PROD_2, baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.BaseUnitMismatch,
  );

  // Archived product rejected
  await expectInventoryError(
    () =>
      service.postReceipt(
        { principal, idempotencyKey: 'arch-rcpt' },
        { lines: [{ productId: PROD_ARCHIVED, baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.ProductNotEligible,
  );

  // Discontinued issue rejected under default fail-closed policy
  await service.postAdjustment(
    { principal, idempotencyKey: 'disc-seed' },
    {
      reason: 'Pre-existing stock',
      lines: [{ productId: PROD_DISC, baseUnitId: UNIT_EA, direction: StockMovementDirection.In, quantity: '500' }],
    },
  );
  await expectInventoryError(
    () =>
      service.postIssue(
        { principal, idempotencyKey: 'disc-iss-blocked' },
        { lines: [{ productId: PROD_DISC, baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.ProductNotEligible,
  );

  // Zero / float / negative quantity rejected
  for (const badQty of ['0', '-500', '1.5']) {
    await expectInventoryError(
      () =>
        service.postReceipt(
          { principal, idempotencyKey: `bad-qty-${badQty}` },
          { lines: [{ productId: PROD_2, baseUnitId: UNIT_KG, quantity: badQty }] },
        ),
      InventoryErrorCode.ValidationError,
    );
  }
});

test('ledger governance & post-commit event safety: AI denied on all mutations, tenant/auth fail closed', async () => {
  const failingBus = new DomainEventBus();
  failingBus.register({
    consumerDomain: DomainId.CoreDistribution,
    eventType: 'core.distribution.inventory.receipt_posted',
    handle: async () => {
      throw new Error('Event handler exploded');
    },
  });
  const { service } = makeHarness({ eventBus: failingBus });

  // Missing principal fails closed
  await expectInventoryError(
    () =>
      service.postReceipt(
        { principal: null, idempotencyKey: 'no-auth' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.ValidationError,
  );

  // Cross-tenant targetTenantId denied
  await expectInventoryError(
    () =>
      service.postReceipt(
        { principal: makePrincipal({ tenantId: TENANT_A }), targetTenantId: TENANT_B, idempotencyKey: 'xt' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.TenantMismatch,
  );

  // AI actor blocked on ALL mutations even with all permissions
  const aiPrincipal = makePrincipal({ actorId: 'ai-agent', actorKind: ActorKind.AiAgent });
  await expectInventoryError(
    () =>
      service.postReceipt(
        { principal: aiPrincipal, idempotencyKey: 'ai-1' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.LifecycleBlocked,
  );
  await expectInventoryError(
    () =>
      service.postIssue(
        { principal: aiPrincipal, idempotencyKey: 'ai-2' },
        { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.LifecycleBlocked,
  );
  await expectInventoryError(
    () =>
      service.postAdjustment(
        { principal: aiPrincipal, idempotencyKey: 'ai-3' },
        { reason: 'AI attempt', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: StockMovementDirection.In, quantity: '100' }] },
      ),
    InventoryErrorCode.LifecycleBlocked,
  );
  await expectInventoryError(
    () =>
      service.postOpeningStock(
        { principal: aiPrincipal, idempotencyKey: 'ai-4' },
        { reason: 'AI attempt', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '100' }] },
      ),
    InventoryErrorCode.LifecycleBlocked,
  );
  await expectInventoryError(
    () =>
      service.postReversal(
        { principal: aiPrincipal, idempotencyKey: 'ai-5' },
        { originalTransactionId: 'tx-nonexistent' as never, reason: 'AI attempt' },
      ),
    InventoryErrorCode.LifecycleBlocked,
  );

  // Missing elevated permission rejected
  const writeOnly = makePrincipal({ permissions: [INVENTORY_PERMISSIONS.READ, INVENTORY_PERMISSIONS.WRITE] });
  await expectInventoryError(
    () =>
      service.postAdjustment(
        { principal: writeOnly, idempotencyKey: 'no-adj' },
        { reason: 'No perm', lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, direction: StockMovementDirection.In, quantity: '100' }] },
      ),
    InventoryErrorCode.LifecycleBlocked,
  );

  // Post-commit event failure does NOT undo committed ledger entry
  const res = await service.postReceipt(
    { principal: makePrincipal(), idempotencyKey: 'evt-fail-ok' },
    { lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' }] },
  );
  assert.equal(res.transaction.status, InventoryTransactionStatus.Posted);
  assert.equal(res.eventPublishError, 'Event handler exploded');
  assert.equal((await service.deriveProductBucketTotals({ principal: makePrincipal() }, PROD_1)).availableQty, '1000');
});
