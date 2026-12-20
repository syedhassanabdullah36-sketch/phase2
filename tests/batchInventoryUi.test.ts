import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ActorKind,
  ApiErrorCode,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  INVENTORY_PERMISSIONS,
  InventoryErrorCode,
  InventoryReferenceType,
  InventoryTransactionType,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  StockMovementDirection,
  asBatchId,
  asProductId,
  asUnitId,
  type AuthPrincipal,
  type BatchId,
  type ProductBatchRecord,
  type ProductId,
  type ProductRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
  type UnitId,
} from '../src/shared/index.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import { BatchBalanceProjectionService } from '../server/modules/core-distribution/inventory/batchProjectionService.ts';
import { InMemoryBatchBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchProjectionRepository.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockBalanceProjectionRepository } from '../server/modules/core-distribution/inventory/inMemoryProjectionRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { StockBalanceProjectionService } from '../server/modules/core-distribution/inventory/projectionService.ts';
import { StockLedgerService } from '../server/modules/core-distribution/inventory/service.ts';
import {
  InventoryApiError,
  RequestGuard,
  TenantScopedCache,
  classifyCommittedMutation,
  classifyMutationFailure,
  evaluateBatchExpiryPreview,
  formatInventoryErrorMessage,
  formatScaledInventoryQuantity,
  generateIdempotencyKey,
  getBatchBalance,
  getBatchMovements,
  getBatchReconciliation,
  getBatchRecord,
  getMovementBatchLegs,
  getProductBatchReconciliation,
  getProductExpiryIntelligence,
  getTransactionBatchLegs,
  isInventoryAbortedError,
  listProductBatchBalances,
  listProductBatches,
  planFefoAllocationPreview,
  postInventoryAdjustment,
  postInventoryIssue,
  postInventoryOpeningStock,
  postInventoryReceipt,
  reverseInventoryTransaction,
  validateBusinessDateInput,
  validateDraftBatchAllocationsSum,
} from '../src/services/inventoryClient.ts';
import { CatalogueView } from '../src/components/catalogue/CatalogueView.tsx';
import { InventoryBatchesPanel } from '../src/components/inventory/InventoryBatchesPanel.tsx';
import { InventoryLedgerPanel } from '../src/components/inventory/InventoryLedgerPanel.tsx';
import { InventoryPostingPanel } from '../src/components/inventory/InventoryPostingPanel.tsx';
import { InventoryView } from '../src/components/inventory/InventoryView.tsx';
import {
  BatchProjectionSyncNotice,
  BlockedBatchMutationsNotice,
  MutationOutcomeBanner,
} from '../src/components/inventory/inventoryUiHelpers.tsx';

const TENANT_A = 'tenant-bui-a';
const TENANT_B = 'tenant-bui-b';
const PROD_1 = asProductId('prod-bui-1');
const PROD_UNBATCHED = asProductId('prod-bui-unbatched');
const UNIT_EA = asUnitId('unit-ea');

const BAT_EARLIER = asBatchId('bat-bui-earlier');
const BAT_TIE_1 = asBatchId('bat-bui-tie-1');
const BAT_TIE_2 = asBatchId('bat-bui-tie-2');
const BAT_EXPIRED = asBatchId('bat-bui-expired');
const BAT_QUAR = asBatchId('bat-bui-quar');
const BAT_NO_EXP = asBatchId('bat-bui-no-exp');
const BAT_EMPTY_UNPROJ = asBatchId('bat-bui-unproj');
const BAT_TENANT_B = asBatchId('bat-bui-tenant-b');

const ALL_PERMS = Object.values(INVENTORY_PERMISSIONS);

function makePrincipal(
  tenantId: string,
  actorId: string,
  overrides: Partial<AuthPrincipal> = {},
): AuthPrincipal {
  return {
    actorId,
    actorKind: ActorKind.HumanUser,
    tenantId,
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
      status: params.status ?? BatchLifecycleStatus.Active,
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

const TEST_TOKENS: Readonly<Record<string, AuthPrincipal>> = {
  'Bearer alpha-full': makePrincipal(TENANT_A, 'user-alpha'),
  'Bearer alpha-read': makePrincipal(TENANT_A, 'user-alpha-reader', {
    roleIds: ['viewer'],
    permissions: [INVENTORY_PERMISSIONS.READ],
  }),
  'Bearer alpha-ai': makePrincipal(TENANT_A, 'ai-agent-alpha', {
    actorKind: ActorKind.AiAgent,
    roleIds: ['assistant'],
    permissions: ALL_PERMS,
  }),
  'Bearer beta-full': makePrincipal(TENANT_B, 'user-beta'),
};

async function startTestServer(options?: {
  readonly withAuth?: boolean;
  readonly openingAllowed?: readonly ProductLifecycleStatus[];
}) {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const batchRepo = new InMemoryProductBatchRepository({
    policyResolver: () => ({ expiryTrackingRequired: false }),
  });
  const projRepo = new InMemoryStockBalanceProjectionRepository();
  const batchProjRepo = new InMemoryBatchBalanceProjectionRepository();

  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_EARLIER, batchNumber: 'LOT-EARLIER', expiryDate: '2027-01-15' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_TIE_1, batchNumber: 'LOT-TIE-1', expiryDate: '2027-03-01' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_TIE_2, batchNumber: 'LOT-TIE-2', expiryDate: '2027-03-01' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_EXPIRED, batchNumber: 'LOT-EXPIRED', expiryDate: '2026-12-01' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({
      id: BAT_QUAR,
      batchNumber: 'LOT-QUAR',
      expiryDate: '2027-05-01',
      status: BatchLifecycleStatus.Quarantined,
      statusReason: 'Seeded QA hold',
    }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_NO_EXP, batchNumber: 'LOT-NO-EXP', expiryDate: null }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({ id: BAT_EMPTY_UNPROJ, batchNumber: 'LOT-UNPROJ', expiryDate: '2028-01-01' }),
  );
  await batchRepo.registerBatch(
    makeBatchRecord({
      id: BAT_TENANT_B,
      tenantId: TENANT_B,
      productId: PROD_1,
      batchNumber: 'LOT-BETA-1',
      expiryDate: '2027-04-01',
    }),
  );

  const unitMap = new Map<string, TrustedProductBaseUnitRef>([
    [`${TENANT_A}:${PROD_1}`, { tenantId: TENANT_A, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
    [`${TENANT_A}:${PROD_UNBATCHED}`, { tenantId: TENANT_A, productId: PROD_UNBATCHED, baseUnitId: UNIT_EA, source: 'product_master' }],
    [`${TENANT_B}:${PROD_1}`, { tenantId: TENANT_B, productId: PROD_1, baseUnitId: UNIT_EA, source: 'product_master' }],
  ]);

  const products = new Map<string, ProductRecord>([
    [`${TENANT_A}:${PROD_1}`, makeProduct(TENANT_A, PROD_1)],
    [`${TENANT_A}:${PROD_UNBATCHED}`, makeProduct(TENANT_A, PROD_UNBATCHED)],
    [`${TENANT_B}:${PROD_1}`, makeProduct(TENANT_B, PROD_1)],
  ]);

  const stockLedgerService = new StockLedgerService({
    repository: ledgerRepo,
    batchRepository: batchRepo,
    productRepository: {
      async getById(tenantId, id) {
        return products.get(`${tenantId}:${id}`) ?? null;
      },
    },
    baseUnitResolver: {
      async resolveProductBaseUnit(tenantId, productId) {
        return unitMap.get(`${tenantId}:${productId}`) ?? null;
      },
    },
    policy: {
      openingStockAllowedStatuses: options?.openingAllowed ?? [],
    },
  });

  const stockBalanceProjectionService = new StockBalanceProjectionService({
    ledgerRepository: ledgerRepo,
    projectionRepository: projRepo,
  });

  const batchProjectionService = new BatchBalanceProjectionService({
    ledgerRepository: ledgerRepo,
    projectionRepository: batchProjRepo,
    batchRepository: batchRepo,
    productProjectionRepository: projRepo,
  });

  const app = createApiApp(loadServerEnv({ NODE_ENV: 'test', PORT: '3000' }), {
    stockLedgerService,
    stockBalanceProjectionService,
    batchRepository: batchRepo,
    batchProjectionService,
    ...(options?.withAuth === false
      ? {}
      : {
          resolvePrincipal: async (req) => {
            const header = req.header('authorization');
            return header ? (TEST_TOKENS[header] ?? null) : null;
          },
        }),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    ledgerRepo,
    batchRepo,
    projRepo,
    batchProjRepo,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

test('pre-submit validators: validateDraftBatchAllocationsSum (BigInt) & validateBusinessDateInput', () => {
  // Exact sum beyond Number.MAX_SAFE_INTEGER
  const a = '9007199254740993001';
  const b = '9007199254740993002';
  const exactTotal = '18014398509481986003';
  assert.equal(validateDraftBatchAllocationsSum(exactTotal, [a, b]).valid, true);

  // Off by 1 scaled unit (would be lost if coerced to JS float!)
  const offByOne = '18014398509481986002';
  const mismatch = validateDraftBatchAllocationsSum(offByOne, [a, b]);
  assert.equal(mismatch.valid, false);
  if (!mismatch.valid) {
    assert.match(mismatch.message, /18014398509481986\.003/);
    assert.match(mismatch.message, /18014398509481986\.002/);
  }

  // Empty allocations array is valid (preserves unbatched P3.3 flow)
  assert.equal(validateDraftBatchAllocationsSum('5000', []).valid, true);
  // Zero / negative allocation rejected
  assert.equal(validateDraftBatchAllocationsSum('5000', ['0']).valid, false);
  assert.equal(validateDraftBatchAllocationsSum('5000', ['-1000']).valid, false);

  // Explicit ISO date-only validator (rejects invalid calendar dates & timestamps)
  assert.deepEqual(validateBusinessDateInput('2026-12-20'), { valid: true, date: '2026-12-20' });
  assert.equal(validateBusinessDateInput('2026-02-30').valid, false);
  assert.equal(validateBusinessDateInput('2026-12-20T00:00:00Z').valid, false);
  assert.equal(validateBusinessDateInput('').valid, false);
});

test('6-state mutation outcome classifier covers all P3.4.8 states accurately', () => {
  const baseCommitted = {
    lifecycleStage: 'posted' as const,
    replayed: false,
    transaction: { id: 'tx-1' } as never,
    movements: [],
    eventPublishError: null,
    projectionSync: { status: 'synced' as const, syncedProductIds: [PROD_1], error: null },
  };

  assert.equal(classifyCommittedMutation(baseCommitted).state, 'committed_synced');
  assert.equal(
    classifyCommittedMutation({
      ...baseCommitted,
      batchProjectionSync: { status: 'synced', syncedBatches: [{ productId: PROD_1, batchId: BAT_EARLIER }], error: null },
    }).state,
    'committed_synced',
  );
  assert.equal(
    classifyCommittedMutation({
      ...baseCommitted,
      projectionSync: { status: 'failed', syncedProductIds: [], error: 'timeout' },
    }).state,
    'committed_sync_incomplete',
  );
  assert.equal(
    classifyCommittedMutation({
      ...baseCommitted,
      batchProjectionSync: { status: 'failed', syncedBatches: [], error: 'batch store down' },
    }).state,
    'committed_sync_incomplete',
  );
  assert.equal(
    classifyCommittedMutation({
      ...baseCommitted,
      batchProjectionSync: { status: 'not_configured', syncedBatches: [], error: null },
    }).state,
    'committed_sync_incomplete',
  );

  // Rejected before commit (400, 401, 403, 404, 409, 422, 501)
  for (const status of [400, 401, 403, 404, 409, 422, 501]) {
    const out = classifyMutationFailure(
      new InventoryApiError({
        message: `HTTP ${status}`,
        statusCode: status,
        apiCode: status === 501 ? ApiErrorCode.NotImplemented : ApiErrorCode.BadRequest,
      }),
    );
    assert.equal(out.state, 'rejected_before_commit', `status ${status} must be rejected_before_commit`);
    assert.equal(out.shouldRetainIdempotencyKey, status !== 409);
  }

  // Uncertain outcomes (NETWORK_ERROR, ABORTED, 500) must retain idempotency key
  for (const err of [
    new InventoryApiError({ message: 'offline', statusCode: 0, apiCode: 'NETWORK_ERROR' }),
    new InventoryApiError({ message: 'timeout', statusCode: 0, apiCode: 'ABORTED' }),
    new InventoryApiError({ message: 'crash', statusCode: 500, apiCode: ApiErrorCode.InternalError }),
  ]) {
    const out = classifyMutationFailure(err);
    assert.equal(out.state, 'outcome_unknown');
    assert.equal(out.shouldRetainIdempotencyKey, true);
  }
});

test('batch client integration: BigInt precision, balances, traceability, reconciliation, idempotency, unbatched P3.3 compatibility', async () => {
  const srv = await startTestServer();
  try {
    const optsA = { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-full' } };
    const optsB = { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer beta-full' } };

    // 1. Unbatched P3.3 receipt omits batchProjectionSync & batchAllocations
    const unbatchedPayload = {
      referenceType: InventoryReferenceType.Grn,
      referenceId: 'grn-unbatched',
      lines: [{ productId: PROD_UNBATCHED, baseUnitId: UNIT_EA, quantity: '5000' }],
    };
    assert.equal('batchAllocations' in unbatchedPayload.lines[0], false);
    const unbatchedRes = await postInventoryReceipt(unbatchedPayload, generateIdempotencyKey(), optsA);
    assert.equal(unbatchedRes.data.projectionSync.status, 'synced');
    assert.equal(unbatchedRes.data.batchProjectionSync, undefined);

    // 2. List registered batches & balances (unprojected batch absent from balances list)
    const batchList = await listProductBatches(PROD_1, optsA);
    assert.equal(batchList.data.total, 7);
    const emptyBals = await listProductBatchBalances(PROD_1, optsA);
    assert.equal(emptyBals.data.total, 0);
    await assert.rejects(
      () => getBatchBalance(BAT_EMPTY_UNPROJ, PROD_1, optsA),
      (err: unknown) => err instanceof InventoryApiError && err.statusCode === 404,
    );

    // 3. Batch-aware receipt with BigInt quantities exceeding Number.MAX_SAFE_INTEGER
    const hugeEarlier = '9007199254740993125';
    const recKey = generateIdempotencyKey();
    const rec1 = await postInventoryReceipt(
      {
        referenceType: InventoryReferenceType.Grn,
        referenceId: 'grn-batch-1',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '9007199254740995125',
            bucket: StockBucket.Available,
            batchAllocations: [
              { batchId: BAT_EARLIER, quantity: hugeEarlier },
              { batchId: BAT_EXPIRED, quantity: '2000' },
            ],
          },
        ],
      },
      recKey,
      optsA,
    );
    assert.equal(rec1.data.replayed, false);
    assert.equal(rec1.data.projectionSync.status, 'synced');
    assert.equal(rec1.data.batchProjectionSync?.status, 'synced');
    assert.equal(rec1.data.batchLegs?.length, 2);

    // Exact replay returns replayed: true
    const recReplay = await postInventoryReceipt(
      {
        referenceType: InventoryReferenceType.Grn,
        referenceId: 'grn-batch-1',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '9007199254740995125',
            bucket: StockBucket.Available,
            batchAllocations: [
              { batchId: BAT_EARLIER, quantity: hugeEarlier },
              { batchId: BAT_EXPIRED, quantity: '2000' },
            ],
          },
        ],
      },
      recKey,
      optsA,
    );
    assert.equal(recReplay.data.replayed, true);
    assert.equal(recReplay.data.transaction.postingId, rec1.data.transaction.postingId);

    // Altered batchAllocations with same Idempotency-Key -> 409 IDEMPOTENCY_CONFLICT
    await assert.rejects(
      () =>
        postInventoryReceipt(
          {
            referenceType: InventoryReferenceType.Grn,
            referenceId: 'grn-batch-1',
            lines: [
              {
                productId: PROD_1,
                baseUnitId: UNIT_EA,
                quantity: '9007199254740995125',
                bucket: StockBucket.Available,
                batchAllocations: [
                  { batchId: BAT_EARLIER, quantity: '9007199254740993124' },
                  { batchId: BAT_EXPIRED, quantity: '2001' },
                ],
              },
            ],
          },
          recKey,
          optsA,
        ),
      (err: unknown) =>
        err instanceof InventoryApiError &&
        err.statusCode === 409 &&
        err.inventoryCode === InventoryErrorCode.IdempotencyConflict,
    );

    // Verify exact BigInt preservation on batch record, balance, and display formatter
    const recBatch = await getBatchRecord(BAT_EARLIER, optsA);
    assert.equal(recBatch.data.identity.id, BAT_EARLIER);
    const balEarlier = await getBatchBalance(BAT_EARLIER, PROD_1, optsA);
    assert.equal(balEarlier.data.availableQty, hugeEarlier);
    assert.equal(formatScaledInventoryQuantity(balEarlier.data.availableQty), '9007199254740993.125');

    // Traceability endpoints (note: batch movements omit sequence/postedAt by contract)
    const txLegs = await getTransactionBatchLegs(rec1.data.transaction.id, optsA);
    assert.equal(txLegs.data.total, 2);
    const movLegs = await getMovementBatchLegs(rec1.data.movements[0].id, optsA);
    assert.equal(movLegs.data.total, 2);
    const batMovs = await getBatchMovements(BAT_EARLIER, optsA);
    assert.equal(batMovs.data.total, 1);
    assert.equal('sequence' in batMovs.data.items[0], false);
    assert.equal('postedAt' in batMovs.data.items[0], false);

    // Receive tie-break batches in deterministic order (BAT_TIE_2 received BEFORE BAT_TIE_1)
    await postInventoryReceipt(
      {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '3000',
            batchAllocations: [{ batchId: BAT_TIE_2, quantity: '3000' }],
          },
        ],
      },
      generateIdempotencyKey(),
      optsA,
    );
    await postInventoryReceipt(
      {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '4000',
            batchAllocations: [{ batchId: BAT_TIE_1, quantity: '4000' }],
          },
        ],
      },
      generateIdempotencyKey(),
      optsA,
    );
    await postInventoryReceipt(
      {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1000',
            batchAllocations: [{ batchId: BAT_NO_EXP, quantity: '1000' }],
          },
        ],
      },
      generateIdempotencyKey(),
      optsA,
    );
    await postInventoryAdjustment(
      {
        reason: 'Seeded unavailable quarantined receipt',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1500',
            direction: StockMovementDirection.In,
            bucket: StockBucket.Unavailable,
            batchAllocations: [{ batchId: BAT_QUAR, quantity: '1500' }],
          },
        ],
      },
      generateIdempotencyKey(),
      optsA,
    );

    // Issue and reverse a batch-allocated transaction
    const iss = await postInventoryIssue(
      {
        referenceType: InventoryReferenceType.Order,
        referenceId: 'ord-bat-1',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1000',
            batchAllocations: [{ batchId: BAT_TIE_2, quantity: '1000' }],
          },
        ],
      },
      generateIdempotencyKey(),
      optsA,
    );
    assert.equal(iss.data.batchProjectionSync?.status, 'synced');

    const rev = await reverseInventoryTransaction(
      iss.data.transaction.id,
      { reason: 'Cancel batch issue' },
      generateIdempotencyKey(),
      optsA,
    );
    assert.equal(rev.data.transaction.transactionType, InventoryTransactionType.Reversal);
    assert.equal(rev.data.batchProjectionSync?.status, 'synced');

    // Read-only single-batch & aggregate product reconciliation report ok: true
    const batRecon = await getBatchReconciliation(BAT_TIE_2, PROD_1, optsA);
    assert.equal(batRecon.data.ok, true);
    assert.equal(batRecon.data.discrepancies.length, 0);

    const aggRecon = await getProductBatchReconciliation(PROD_1, optsA);
    assert.equal(aggRecon.data.ok, true);
    assert.equal(aggRecon.data.discrepancies.length, 0);

    // Cross-tenant isolation: Tenant B cannot inspect Tenant A batch
    await assert.rejects(
      () => getBatchRecord(BAT_EARLIER, optsB),
      (err: unknown) => err instanceof InventoryApiError && err.statusCode === 404,
    );
    const betaList = await listProductBatches(PROD_1, optsB);
    assert.equal(betaList.data.total, 1);
    assert.equal(betaList.data.items[0].identity.id, BAT_TENANT_B);
  } finally {
    await srv.close();
  }
});

test('FEFO planning preview & expiry intelligence preserve server authority and unresolved policies', async () => {
  const srv = await startTestServer();
  try {
    const optsA = { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-full' } };

    // Seed batches (BAT_TIE_2 received first, BAT_TIE_1 second, both expiry 2027-03-01)
    await postInventoryReceipt(
      {
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '2000', batchAllocations: [{ batchId: BAT_TIE_2, quantity: '2000' }] }],
      },
      generateIdempotencyKey(),
      optsA,
    );
    await postInventoryReceipt(
      {
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '5000', batchAllocations: [{ batchId: BAT_TIE_1, quantity: '5000' }] }],
      },
      generateIdempotencyKey(),
      optsA,
    );
    await postInventoryReceipt(
      {
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000', batchAllocations: [{ batchId: BAT_EXPIRED, quantity: '1000' }] }],
      },
      generateIdempotencyKey(),
      optsA,
    );
    await postInventoryReceipt(
      {
        lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000', batchAllocations: [{ batchId: BAT_NO_EXP, quantity: '1000' }] }],
      },
      generateIdempotencyKey(),
      optsA,
    );
    await postInventoryAdjustment(
      {
        reason: 'Quarantined unavailable',
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '1500',
            direction: StockMovementDirection.In,
            bucket: StockBucket.Unavailable,
            batchAllocations: [{ batchId: BAT_QUAR, quantity: '1500' }],
          },
        ],
      },
      generateIdempotencyKey(),
      optsA,
    );

    // FEFO preview: request 4.000 -> BAT_TIE_2 (2.000) then BAT_TIE_1 (2.000)
    const fefo = await planFefoAllocationPreview(
      {
        productId: PROD_1,
        requestedQuantity: '4000',
        businessDate: '2026-12-20',
        policy: {
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
        },
      },
      optsA,
    );
    assert.equal(fefo.data.partialIssueAuthorized, false);
    assert.equal(fefo.data.status, 'allocated');
    assert.deepEqual(
      fefo.data.allocations.map((a) => ({ id: a.batchId, qty: a.allocatedQty })),
      [
        { id: BAT_TIE_2, qty: '2000' },
        { id: BAT_TIE_1, qty: '2000' },
      ],
    );
    assert.ok(BigInt(fefo.data.allocations[0].verifiedReceiptSequence) < BigInt(fefo.data.allocations[1].verifiedReceiptSequence));
    const excludedIds = fefo.data.excludedBatches.map((e) => e.batchId);
    assert.ok(excludedIds.includes(BAT_EXPIRED));
    assert.ok(excludedIds.includes(BAT_QUAR));
    assert.ok(excludedIds.includes(BAT_NO_EXP));

    // Expiry intelligence with nearExpiryThresholdDays: null (no invented warning window)
    const intel = await getProductExpiryIntelligence(
      {
        productId: PROD_1,
        businessDate: '2026-12-20',
        policy: {
          policyVersion: 'v-ui-test',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
      },
      optsA,
    );
    assert.equal(intel.data.nearExpirySummary, null);
    assert.equal(intel.data.expired.batchCount, 1);
    assert.equal(intel.data.expired.availableQty, '1000');
    assert.equal(intel.data.missingExpiry.batchCount, 1);
    assert.equal(intel.data.quarantineReleaseSafety.status, 'blocked');
    assert.equal(intel.data.quarantineReleaseSafety.mutationSupported, false);
    assert.equal(intel.data.quarantineReleaseSafety.alternativeWorkaroundPermitted, false);

    // Single-batch evaluation returns SHA-256 digest & unconfigured risk status
    const evalSingle = await evaluateBatchExpiryPreview(
      {
        productId: PROD_1,
        batchId: BAT_TIE_2,
        businessDate: '2026-12-20',
        policy: {
          policyVersion: 'v-ui-test',
          expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
          expiryTrackingRequired: true,
          nearExpiryThresholdDays: null,
        },
      },
      optsA,
    );
    assert.equal(evalSingle.data.riskClassification.status, 'threshold_not_configured');
    assert.match(evalSingle.data.evaluationDigest, /^[a-f0-9]{64}$/);
  } finally {
    await srv.close();
  }
});

test('batchProjectionSync failed after committed ledger: zero auto-retry, stale flag, reconciliation detects discrepancy', async () => {
  const srv = await startTestServer();
  try {
    const origRun = srv.batchProjRepo.runInBatchProjectionTransaction.bind(srv.batchProjRepo);
    srv.batchProjRepo.runInBatchProjectionTransaction = async () => {
      throw new Error('Simulated batch projection outage');
    };

    let fetchCalls = 0;
    const opts = {
      baseUrl: srv.baseUrl,
      headers: { Authorization: 'Bearer alpha-full' },
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        fetchCalls += 1;
        return globalThis.fetch(input, init);
      }) as typeof fetch,
    };

    const res = await postInventoryReceipt(
      {
        lines: [
          {
            productId: PROD_1,
            baseUnitId: UNIT_EA,
            quantity: '3000',
            batchAllocations: [{ batchId: BAT_EARLIER, quantity: '3000' }],
          },
        ],
      },
      generateIdempotencyKey(),
      opts,
    );

    assert.equal(fetchCalls, 1, 'Batched mutations must never auto-retry');
    assert.equal(res.data.lifecycleStage, 'posted');
    assert.equal(res.data.projectionSync.status, 'synced');
    assert.equal(res.data.batchProjectionSync?.status, 'failed');
    assert.equal(classifyCommittedMutation(res.data).state, 'committed_sync_incomplete');

    const syncHtml = renderToStaticMarkup(
      React.createElement(BatchProjectionSyncNotice, {
        batchProjectionSync: res.data.batchProjectionSync!,
      }),
    );
    assert.match(syncHtml, /NOT rolled back/);
    assert.match(syncHtml, /Do not re-post/);

    // Restore batch projection repo and confirm reconciliation flags discrepancy
    srv.batchProjRepo.runInBatchProjectionTransaction = origRun;
    const recon = await getBatchReconciliation(BAT_EARLIER, PROD_1, opts);
    assert.equal(recon.data.ok, false);
    assert.ok(
      recon.data.discrepancies.some(
        (d) => d.code === 'MISSING_BATCH_PROJECTION' || d.code === 'MISSING_MOVEMENTS',
      ),
    );
  } finally {
    await srv.close();
  }
});

test('fail-closed security: 401 unwired auth, 403 RBAC/AI/tenant mismatch, and 501 blocked endpoints', async () => {
  const noAuthSrv = await startTestServer({ withAuth: false });
  try {
    await assert.rejects(
      () => listProductBatches(PROD_1, { baseUrl: noAuthSrv.baseUrl }),
      (err: unknown) => err instanceof InventoryApiError && err.statusCode === 401,
    );
  } finally {
    await noAuthSrv.close();
  }

  const srv = await startTestServer();
  try {
    // Missing write perm -> 403
    await assert.rejects(
      () =>
        postInventoryReceipt(
          {
            lines: [
              {
                productId: PROD_1,
                baseUnitId: UNIT_EA,
                quantity: '1000',
                batchAllocations: [{ batchId: BAT_EARLIER, quantity: '1000' }],
              },
            ],
          },
          generateIdempotencyKey(),
          { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-read' } },
        ),
      (err: unknown) => err instanceof InventoryApiError && err.statusCode === 403,
    );

    // AI actor blocked from opening stock / mutations -> 403
    await assert.rejects(
      () =>
        postInventoryOpeningStock(
          {
            reason: 'AI attempt',
            lines: [{ productId: PROD_1, baseUnitId: UNIT_EA, quantity: '1000' }],
          },
          generateIdempotencyKey(),
          { baseUrl: srv.baseUrl, headers: { Authorization: 'Bearer alpha-ai' } },
        ),
      (err: unknown) => err instanceof InventoryApiError && err.statusCode === 403,
    );

    // Mismatched X-Tenant-Id header -> 403
    await assert.rejects(
      () =>
        listProductBatches(PROD_1, {
          baseUrl: srv.baseUrl,
          headers: { Authorization: 'Bearer alpha-full', 'X-Tenant-Id': TENANT_B },
        }),
      (err: unknown) =>
        err instanceof InventoryApiError &&
        err.statusCode === 403 &&
        err.inventoryCode === InventoryErrorCode.TenantMismatch,
    );

    // Blocked 501 endpoints return NOT_IMPLEMENTED
    for (const path of [
      `/api/inventory/batches/${BAT_QUAR}/quarantine`,
      `/api/inventory/batches/${BAT_QUAR}/release`,
      '/api/inventory/availability-transfers',
    ]) {
      const resp = await fetch(`${srv.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer alpha-full',
          'content-type': 'application/json',
          'idempotency-key': generateIdempotencyKey(),
        },
        body: JSON.stringify({}),
      });
      assert.equal(resp.status, 501, `${path} must return 501 NOT_IMPLEMENTED`);
    }

    // Error formatter sanitizes 422 and 500
    assert.match(
      formatInventoryErrorMessage(
        new InventoryApiError({ message: 'Invalid date', statusCode: 422, apiCode: ApiErrorCode.BadRequest }),
      ),
      /Invalid date/i,
    );
  } finally {
    await srv.close();
  }
});

test('RequestGuard & TenantScopedCache isolate batch context switches', () => {
  const guard = new RequestGuard();
  const tokA = guard.begin();
  assert.equal(tokA.isCurrent(), true);
  guard.reset();
  assert.equal(tokA.isCurrent(), false);
  assert.equal(tokA.signal.aborted, true);
  assert.equal(isInventoryAbortedError(new InventoryApiError({ message: 'aborted', statusCode: 0, apiCode: 'ABORTED' })), true);

  const cache = new TenantScopedCache<string>();
  cache.set(TENANT_A, 'batch-overview:prod-1', 'snapshot-a');
  assert.equal(cache.get(TENANT_A, 'batch-overview:prod-1'), 'snapshot-a');
  assert.equal(cache.get(TENANT_B, 'batch-overview:prod-1'), undefined);
  cache.setContext(TENANT_B);
  assert.equal(cache.get(TENANT_A, 'batch-overview:prod-1'), undefined);
});

test('SSR checks: P3.4.8 Inventory tabs, Batches/FEFO/Expiry, Posting, Ledger, Notices & P3.1/P3.2 Catalogue regression', () => {
  const invHtml = renderToStaticMarkup(
    React.createElement(InventoryView, { contextKey: TENANT_A, initialTab: 'batches' }),
  );
  assert.match(invHtml, /role="tablist"/);
  assert.match(invHtml, /Balances &amp; Reconciliation/);
  assert.match(invHtml, /Ledger &amp; Reversals/);
  assert.match(invHtml, /Batches, FEFO &amp; Expiry/);
  assert.match(invHtml, /Post Movements/);
  assert.match(invHtml, /Unresolved P3\.4\.1 Business Policies Remain Unconfigured/);
  assert.doesNotMatch(invHtml, /<button[^>]*>[^<]*Quarantine/i);
  assert.doesNotMatch(invHtml, /<button[^>]*>[^<]*Release Batch/i);
  assert.doesNotMatch(invHtml, /<button[^>]*>[^<]*Repair Projection/i);
  assert.doesNotMatch(invHtml, /<button[^>]*>[^<]*Availability Transfer/i);

  const batchesHtml = renderToStaticMarkup(
    React.createElement(InventoryBatchesPanel, {
      contextKey: TENANT_A,
      refreshSignal: 0,
      cache: new TenantScopedCache<unknown>(),
      onAuthFailure: () => {},
      onRefreshRequested: () => {},
    }),
  );
  assert.match(batchesHtml, /dir="ltr"/);
  assert.match(batchesHtml, /Expiry Lifecycle &amp; Intelligence \(Read-Only\)/);
  assert.match(batchesHtml, /Quarantine, Release &amp; AvailabilityTransfer Are Blocked \(HTTP 501\)/);

  const postHtml = renderToStaticMarkup(
    React.createElement(InventoryPostingPanel, {
      contextKey: TENANT_A,
      onAuthFailure: () => {},
      onMutationCommitted: () => {},
    }),
  );
  assert.match(postHtml, /Batch Allocations \(optional/);
  assert.match(postHtml, /Not submitted/);

  const ledgerHtml = renderToStaticMarkup(
    React.createElement(InventoryLedgerPanel, {
      contextKey: TENANT_A,
      refreshSignal: 0,
      onAuthFailure: () => {},
      onMutationCommitted: () => {},
    }),
  );
  assert.match(ledgerHtml, /Posted Transactions/);
  assert.match(ledgerHtml, /Posted Movements/);

  // 6-state MutationOutcomeBanner SSR coverage
  for (const state of [
    'not_submitted',
    'pending',
    'rejected_before_commit',
    'committed_synced',
    'committed_sync_incomplete',
    'outcome_unknown',
  ] as const) {
    const html = renderToStaticMarkup(
      React.createElement(MutationOutcomeBanner, { state, detail: `detail-${state}` }),
    );
    assert.match(html, /Transaction Status:/);
  }

  const blockedHtml = renderToStaticMarkup(
    React.createElement(BlockedBatchMutationsNotice, {
      safety: {
        mutationSupported: false,
        status: 'blocked',
        blockers: ['Policy #6 unresolved'],
        requiredApprovals: ['QA Lead'],
        alternativeWorkaroundPermitted: false,
      },
    }),
  );
  assert.match(blockedHtml, /Policy #6 unresolved/);
  assert.match(blockedHtml, /alternativeWorkaroundPermitted:\s*false/);

  // P3.1/P3.2 CatalogueView regression
  const catHtml = renderToStaticMarkup(React.createElement(CatalogueView));
  assert.match(catHtml, /Products/);
  assert.match(catHtml, /Categories/);
  assert.match(catHtml, /Units &amp; Conversions/);
  assert.match(catHtml, /Packaging/);
  assert.match(catHtml, /Barcodes/);
});
