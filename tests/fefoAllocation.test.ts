import assert from 'node:assert/strict';
import test from 'node:test';
import {
  asBatchId,
  asProductId,
  asUnitId,
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  InventoryError,
  InventoryErrorCode,
  type BatchId,
  type ProductBatchRecord,
  type ProductId,
  type TenantId,
  type UnitId,
} from '../src/shared/index.ts';
import {
  BATCH_PROJECTION_NAME,
  BATCH_PROJECTION_SCHEMA_VERSION,
  type ProjectedBatchBalanceRecord,
} from '../server/modules/core-distribution/inventory/batchProjectionRepository.ts';
import {
  planFefoAllocation,
  type FefoBatchCandidate,
} from '../server/modules/core-distribution/inventory/fefoAllocation.ts';

const TENANT_A = 'tenant-alpha';
const TENANT_B = 'tenant-beta';
const PROD_1 = asProductId('prod-fefo-1');
const PROD_2 = asProductId('prod-fefo-2');
const UNIT_EA = asUnitId('unit-ea');
const UNIT_KG = asUnitId('unit-kg');

const DEFAULT_POLICY = {
  expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
  expiryTrackingRequired: true,
} as const;

function makeCandidate(params: {
  readonly id: BatchId;
  readonly batchNumber?: string;
  readonly tenantId?: TenantId;
  readonly productId?: ProductId;
  readonly baseUnitId?: UnitId;
  readonly manufacturingDate?: string | null;
  readonly expiryDate: string | null;
  readonly status?: BatchLifecycleStatus;
  readonly availableQty: string;
  readonly unavailableQty?: string;
  readonly onHandQty?: string;
  readonly verifiedReceiptSequence: string | null;
}): FefoBatchCandidate {
  const tenantId = params.tenantId ?? TENANT_A;
  const productId = params.productId ?? PROD_1;
  const baseUnitId = params.baseUnitId ?? UNIT_EA;
  const unavailableQty = params.unavailableQty ?? '0';
  const onHandQty =
    params.onHandQty ??
    (() => {
      try {
        return (BigInt(params.availableQty) + BigInt(unavailableQty)).toString();
      } catch {
        return '0';
      }
    })();

  const batch: ProductBatchRecord = {
    identity: {
      id: params.id,
      tenantId,
      productId,
      baseUnitId,
      batchNumber: params.batchNumber ?? params.id.toUpperCase(),
      normalizedBatchNumber: (params.batchNumber ?? params.id).toUpperCase(),
      supplierBatchRef: null,
      supplierId: null,
      manufacturingDate: params.manufacturingDate === undefined ? '2026-01-01' : params.manufacturingDate,
      expiryDate: params.expiryDate,
    },
    lifecycle: {
      status: params.status ?? BatchLifecycleStatus.Active,
      statusReason:
        params.status && params.status !== BatchLifecycleStatus.Active ? 'Policy hold' : null,
      firstReceivedAt: null,
      version: 1,
      updatedAt: '2026-12-19T10:00:00.000Z',
      updatedBy: 'seed',
    },
    createdAt: '2026-12-19T10:00:00.000Z',
    createdBy: 'seed',
  };

  const balance: ProjectedBatchBalanceRecord = {
    tenantId,
    productId,
    batchId: params.id,
    baseUnitId,
    availableQty: params.availableQty,
    unavailableQty,
    onHandQty,
    projectionName: BATCH_PROJECTION_NAME,
    projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
    lastProcessedMovementId: null,
    lastProcessedSequence: params.verifiedReceiptSequence,
    lastTransactionId: null,
    processedMovementCount: 1,
    lastRebuildId: null,
    lastRebuildSourceMaxSequence: null,
    lastRepairReason: null,
    version: 1,
    updatedAt: '2026-12-19T10:00:00.000Z',
    updatedBy: 'seed',
  };

  return {
    batch,
    balance,
    verifiedReceiptSequence: params.verifiedReceiptSequence,
  };
}

function expectInvErr(fn: () => unknown, code: InventoryErrorCode): void {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof InventoryError, `Expected InventoryError, got ${String(err)}`);
    assert.equal(err.code, code, `Expected ${code}, got ${err.code} (${err.message})`);
    return;
  }
  assert.fail(`Expected InventoryError(${code}), but call returned.`);
}

test('FEFO: single-batch allocation, multi-batch ordering, and equal-expiry receipt-sequence & batchId tie-breakers', () => {
  const bLate = makeCandidate({
    id: asBatchId('bat-late'),
    expiryDate: '2027-09-01',
    availableQty: '5000',
    verifiedReceiptSequence: '1',
  });
  const bEarlySeq10 = makeCandidate({
    id: asBatchId('bat-early-seq10'),
    expiryDate: '2027-03-15',
    availableQty: '3000',
    verifiedReceiptSequence: '10',
  });
  const bEarlySeq9a = makeCandidate({
    id: asBatchId('bat-early-seq9-b'),
    expiryDate: '2027-03-15',
    availableQty: '2000',
    verifiedReceiptSequence: '9',
  });
  const bEarlySeq9b = makeCandidate({
    id: asBatchId('bat-early-seq9-a'),
    expiryDate: '2027-03-15',
    availableQty: '2000',
    verifiedReceiptSequence: '9',
  });

  // Single-batch exact fit against earliest tie-broken batch (seq 9 < 10, batchId 'a' < 'b')
  const single = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '1500',
    businessDate: '2026-12-19',
    policy: DEFAULT_POLICY,
    candidates: [bLate, bEarlySeq10, bEarlySeq9a, bEarlySeq9b],
  });
  assert.equal(single.status, 'allocated');
  assert.equal(single.isPartialPlan, false);
  assert.equal(single.partialIssueAuthorized, false);
  assert.equal(single.allocations.length, 1);
  assert.equal(single.allocations[0].batchId, 'bat-early-seq9-a');
  assert.equal(single.allocations[0].allocatedQty, '1500');
  assert.equal(single.allocations[0].availableAfterPlannedQty, '500');

  // Multi-batch spanning all 4 in strict FEFO order
  const multi = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '8000',
    businessDate: '2026-12-19',
    policy: DEFAULT_POLICY,
    candidates: [bLate, bEarlySeq10, bEarlySeq9a, bEarlySeq9b],
  });
  assert.equal(multi.status, 'allocated');
  assert.equal(multi.totalAllocatedQty, '8000');
  assert.equal(multi.remainingUnallocatedQty, '0');
  assert.deepEqual(
    multi.allocations.map((a) => ({ id: a.batchId, qty: a.allocatedQty })),
    [
      { id: 'bat-early-seq9-a', qty: '2000' },
      { id: 'bat-early-seq9-b', qty: '2000' },
      { id: 'bat-early-seq10', qty: '3000' },
      { id: 'bat-late', qty: '1000' },
    ],
  );
});

test('FEFO: excludes expired, unavailable-only, quarantined, blocked, archived, and missing-expiry batches with explicit reasons', () => {
  const candidates = [
    makeCandidate({
      id: asBatchId('bat-expired-boundary'),
      expiryDate: '2026-12-19',
      availableQty: '5000',
      verifiedReceiptSequence: '1',
    }),
    makeCandidate({
      id: asBatchId('bat-quarantined'),
      expiryDate: '2027-04-01',
      status: BatchLifecycleStatus.Quarantined,
      availableQty: '5000',
      verifiedReceiptSequence: '2',
    }),
    makeCandidate({
      id: asBatchId('bat-blocked'),
      expiryDate: '2027-04-02',
      status: BatchLifecycleStatus.Blocked,
      availableQty: '5000',
      verifiedReceiptSequence: '3',
    }),
    makeCandidate({
      id: asBatchId('bat-archived'),
      expiryDate: '2027-04-03',
      status: BatchLifecycleStatus.Archived,
      availableQty: '5000',
      verifiedReceiptSequence: '4',
    }),
    makeCandidate({
      id: asBatchId('bat-unavail-only'),
      expiryDate: '2027-04-04',
      availableQty: '0',
      unavailableQty: '5000',
      verifiedReceiptSequence: '5',
    }),
    makeCandidate({
      id: asBatchId('bat-no-expiry'),
      expiryDate: null,
      availableQty: '5000',
      verifiedReceiptSequence: '6',
    }),
    makeCandidate({
      id: asBatchId('bat-valid'),
      expiryDate: '2027-05-01',
      availableQty: '3000',
      unavailableQty: '9000',
      verifiedReceiptSequence: '7',
    }),
  ];

  // Under OnOrAfter boundary, expiryDate === businessDate is EXPIRED
  const plan = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '5000',
    businessDate: '2026-12-19',
    policy: { expiryBoundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter, expiryTrackingRequired: true },
    candidates,
  });

  assert.equal(plan.status, 'insufficient_stock');
  assert.equal(plan.isPartialPlan, true);
  assert.equal(plan.partialIssueAuthorized, false);
  assert.equal(plan.hasShortfall, true);
  assert.equal(plan.totalAllocatedQty, '3000');
  assert.equal(plan.remainingUnallocatedQty, '2000');
  assert.equal(plan.allocations.length, 1);
  assert.equal(plan.allocations[0].batchId, 'bat-valid');

  const reasonsById = new Map(plan.excludedBatches.map((e) => [e.batchId, e.reasons]));
  assert.deepEqual(reasonsById.get(asBatchId('bat-expired-boundary')), ['BATCH_EXPIRED']);
  assert.deepEqual(reasonsById.get(asBatchId('bat-quarantined')), ['BATCH_QUARANTINED']);
  assert.deepEqual(reasonsById.get(asBatchId('bat-blocked')), ['BATCH_BLOCKED']);
  assert.deepEqual(reasonsById.get(asBatchId('bat-archived')), ['BATCH_ARCHIVED']);
  assert.deepEqual(reasonsById.get(asBatchId('bat-unavail-only')), ['UNAVAILABLE_ONLY_STOCK']);
  assert.deepEqual(reasonsById.get(asBatchId('bat-no-expiry')), ['MISSING_EXPIRY_DATE']);

  // Under After boundary, expiryDate === businessDate is valid through end of day
  const afterPlan = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '5000',
    businessDate: '2026-12-19',
    policy: { expiryBoundaryPolicy: ExpiryBoundaryPolicy.After, expiryTrackingRequired: false },
    candidates,
  });
  assert.equal(afterPlan.status, 'allocated');
  assert.equal(afterPlan.allocations[0].batchId, 'bat-expired-boundary');
});

test('FEFO: empty inventory, BigInt precision beyond MAX_SAFE_INTEGER, repeated-input determinism, and input immutability', () => {
  const empty = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '1000',
    businessDate: '2026-12-19',
    policy: DEFAULT_POLICY,
    candidates: [],
  });
  assert.equal(empty.status, 'insufficient_stock');
  assert.equal(empty.isPartialPlan, false);
  assert.equal(empty.partialIssueAuthorized, false);
  assert.equal(empty.totalAllocatedQty, '0');
  assert.equal(empty.remainingUnallocatedQty, '1000');

  const c1 = makeCandidate({
    id: asBatchId('bat-big-1'),
    expiryDate: '2027-06-01',
    availableQty: '6000000000000000',
    verifiedReceiptSequence: '2',
  });
  const c2 = makeCandidate({
    id: asBatchId('bat-big-2'),
    expiryDate: '2027-06-02',
    availableQty: '4000000000000000',
    verifiedReceiptSequence: '3',
  });
  const snapshotBefore = JSON.stringify([c1, c2]);

  const planA = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '10000000000000000',
    businessDate: '2026-12-19',
    policy: DEFAULT_POLICY,
    candidates: [c2, c1],
  });
  const planB = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '10000000000000000',
    businessDate: '2026-12-19',
    policy: DEFAULT_POLICY,
    candidates: [c1, c2],
  });
  assert.deepEqual(planA, planB);
  assert.equal(planA.totalAllocatedQty, '10000000000000000');
  assert.equal(JSON.stringify([c1, c2]), snapshotBefore);
});

test('FEFO: timezone derivation, invalid/missing date/policy, tenant/product/unit mismatch, invalid quantities, and missing tie-breaker fail closed', () => {
  const valid = makeCandidate({
    id: asBatchId('bat-tz'),
    expiryDate: '2026-12-20',
    availableQty: '5000',
    verifiedReceiptSequence: '1',
  });

  // 2026-12-19T22:00:00Z is 2026-12-20 in Asia/Karachi (UTC+5) -> expired under OnOrAfter!
  const karachiPlan = planFefoAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    requestedQuantity: '1000',
    businessTime: { instantIso: '2026-12-19T22:00:00Z', timezone: 'Asia/Karachi' },
    policy: DEFAULT_POLICY,
    candidates: [valid],
  });
  assert.equal(karachiPlan.businessDate, '2026-12-20');
  assert.equal(karachiPlan.status, 'insufficient_stock');
  assert.deepEqual(karachiPlan.excludedBatches[0].reasons, ['BATCH_EXPIRED']);

  // Missing business date & timezone fails closed
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        policy: DEFAULT_POLICY,
        candidates: [valid],
      }),
    InventoryErrorCode.ValidationError,
  );

  // Impossible calendar date
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-02-30',
        policy: DEFAULT_POLICY,
        candidates: [valid],
      }),
    InventoryErrorCode.ValidationError,
  );

  // Timestamp supplied instead of date-only
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-19T00:00:00Z',
        policy: DEFAULT_POLICY,
        candidates: [valid],
      }),
    InventoryErrorCode.ValidationError,
  );

  // Conflicting explicit businessDate and timezone-derived date
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-19',
        businessTime: { instantIso: '2026-12-19T22:00:00Z', timezone: 'Asia/Karachi' },
        policy: DEFAULT_POLICY,
        candidates: [valid],
      }),
    InventoryErrorCode.ValidationError,
  );

  // Zero, negative, decimal requested quantities
  for (const badQty of ['0', '-500', '1.25']) {
    expectInvErr(
      () =>
        planFefoAllocation({
          tenantId: TENANT_A,
          productId: PROD_1,
          requestedQuantity: badQty,
          businessDate: '2026-12-19',
          policy: DEFAULT_POLICY,
          candidates: [valid],
        }),
      InventoryErrorCode.ValidationError,
    );
  }

  // Tenant mismatch
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-19',
        policy: DEFAULT_POLICY,
        candidates: [makeCandidate({ id: asBatchId('bat-tb'), tenantId: TENANT_B, expiryDate: '2027-01-01', availableQty: '1000', verifiedReceiptSequence: '1' })],
      }),
    InventoryErrorCode.TenantMismatch,
  );

  // Product mismatch
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-19',
        policy: DEFAULT_POLICY,
        candidates: [makeCandidate({ id: asBatchId('bat-p2'), productId: PROD_2, baseUnitId: UNIT_KG, expiryDate: '2027-01-01', availableQty: '1000', verifiedReceiptSequence: '1' })],
      }),
    InventoryErrorCode.ValidationError,
  );

  // Missing verifiedReceiptSequence on eligible batch fails closed
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-19',
        policy: DEFAULT_POLICY,
        candidates: [makeCandidate({ id: asBatchId('bat-noseq'), expiryDate: '2027-01-01', availableQty: '1000', verifiedReceiptSequence: null })],
      }),
    InventoryErrorCode.InvariantViolation,
  );

  // Negative projected balance is rejected rather than clamped
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-19',
        policy: DEFAULT_POLICY,
        candidates: [makeCandidate({ id: asBatchId('bat-neg'), expiryDate: '2027-01-01', availableQty: '-100', onHandQty: '-100', verifiedReceiptSequence: '1' })],
      }),
    InventoryErrorCode.NegativeStockForbidden,
  );

  // Manual 'expired' lifecycle status fails closed
  expectInvErr(
    () =>
      planFefoAllocation({
        tenantId: TENANT_A,
        productId: PROD_1,
        requestedQuantity: '1000',
        businessDate: '2026-12-19',
        policy: DEFAULT_POLICY,
        candidates: [
          makeCandidate({
            id: asBatchId('bat-man-exp'),
            expiryDate: '2027-01-01',
            status: 'expired' as BatchLifecycleStatus,
            availableQty: '1000',
            verifiedReceiptSequence: '1',
          }),
        ],
      }),
    InventoryErrorCode.ValidationError,
  );
});
