import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ActorKind,
  asBatchId,
  asProductId,
  asUnitId,
  BatchLifecycleStatus,
  INVENTORY_PERMISSIONS,
  InventoryReferenceType,
  ProductClassification,
  ProductLifecycleStatus,
  StockBucket,
  StockMovementDirection,
  type AuthPrincipal,
  type BatchId,
  type BatchProjectionCompleteness,
  type InventoryTransactionId,
  type ProductBatchRecord,
  type ProductId,
  type ProductRecord,
  type StockMovementRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import {
  asOrderReferenceId,
  asReservationAllocationId,
  asReservationEventId,
  asReservationId,
  RESERVATION_EVENT_TYPES,
  ReservationAllocationStatus,
  ReservationStatus,
  type ReservationEventRecord,
  type ReservationRecord,
} from '../src/shared/inventoryReservation.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { InMemoryReservationRepository } from '../server/modules/core-distribution/inventory/inMemoryReservationRepository.ts';
import {
  InMemoryReservationLedgerReferenceStore,
  ReservationLedgerCoordinator,
  type ReservationLedgerLinkRecord,
  type ReservationProjectionTrustEvidence,
} from '../server/modules/core-distribution/inventory/reservationLedgerCoordinator.ts';
import { ReservationLifecycleService } from '../server/modules/core-distribution/inventory/reservationLifecycleService.ts';
import {
  reconcileReservationReliability,
  type ReservationReconciliationReport,
} from '../server/modules/core-distribution/inventory/reservationReliability.ts';
import type { ReservationRepository } from '../server/modules/core-distribution/inventory/reservationRepository.ts';
import type { StockLedgerRepository } from '../server/modules/core-distribution/inventory/repository.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
  type LedgerBatchPolicyResolver,
} from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PROD_1 = asProductId('prod-rel-1');
const PROD_2 = asProductId('prod-rel-2');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_1 = asBatchId('bat-r1');
const BATCH_2 = asBatchId('bat-r2');
const ACTOR = 'user-rel-audit';
const HASH_1 = 'a'.repeat(64);
const HASH_2 = 'b'.repeat(64);

const COMPLETE_PROJECTION: BatchProjectionCompleteness = {
  status: 'complete',
  isComplete: true,
  unprojectedCommittedBatches: [],
  missingProjectionCount: 0,
  orphanedLedgerBatchIds: [],
};

const FRESH_TRUST: ReservationProjectionTrustEvidence = {
  projectionCompleteness: COMPLETE_PROJECTION,
  batchFreshness: [
    { batchId: BATCH_1, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '1' },
    { batchId: BATCH_2, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '1' },
  ],
};

function assertReadOnlyInvariants(report: ReservationReconciliationReport) {
  assert.equal(report.mutationPerformed, false);
  assert.equal(report.stockMovementPosted, false);
  assert.equal(report.silentRepairPerformed, false);
  assert.equal(report.productionCommitmentAllowed, false);
  assert.equal(report.productionCommitmentStatus, 'BLOCKED');
  assert.equal(report.recoveryDecision.automaticRecoverySafe, false);
  assert.equal(report.recoveryDecision.mutationPermitted, false);
  assert.equal(report.recoveryDecision.stockMovementPosted, false);
  assert.equal(report.recoveryDecision.reservationMutated, false);
}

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
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: '2026-12-20T08:00:00.000Z',
    createdBy: 'seed',
    updatedBy: 'seed',
    deactivatedAt: null,
    deactivationReason: null,
  };
}

function makeBatch(id: BatchId, batchNumber: string): ProductBatchRecord {
  return {
    identity: {
      id,
      tenantId: TENANT_A,
      productId: PROD_1,
      baseUnitId: UNIT_EA,
      batchNumber,
      normalizedBatchNumber: batchNumber.toUpperCase(),
      supplierBatchRef: null,
      supplierId: null,
      manufacturingDate: '2026-01-01',
      expiryDate: '2027-06-01',
    },
    lifecycle: {
      status: BatchLifecycleStatus.Active,
      statusReason: null,
      firstReceivedAt: null,
      version: 1,
      updatedAt: '2026-12-20T08:00:00.000Z',
      updatedBy: 'seed',
    },
    createdAt: '2026-12-20T08:00:00.000Z',
    createdBy: 'seed',
  };
}

async function setupEnv(options: { receiptQtyB1?: string; receiptQtyB2?: string } = {}) {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const batchRepo = new InMemoryProductBatchRepository({
    policyResolver: () => ({ expiryTrackingRequired: true }),
  });
  const reservationRepo = new InMemoryReservationRepository();
  const refStore = new InMemoryReservationLedgerReferenceStore();
  const lifecycleService = new ReservationLifecycleService(reservationRepo);

  await batchRepo.registerBatch(makeBatch(BATCH_1, 'LOT-R1'));
  await batchRepo.registerBatch(makeBatch(BATCH_2, 'LOT-R2'));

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
  const batchPolicyResolver: LedgerBatchPolicyResolver = {
    resolveBatchPolicy: async () => ({
      batchTrackingEnabled: true,
      expiryTrackingRequired: true,
    }),
  };

  let txSeq = 0;
  let mvSeq = 0;
  let postSeq = 0;
  const stockLedgerService = new StockLedgerService({
    repository: ledgerRepo,
    baseUnitResolver,
    batchRepository: batchRepo,
    batchPolicyResolver,
    productRepository: {
      getById: async (t, p) => (t === TENANT_A && p === PROD_1 ? makeProduct(t, p) : null),
    },
    clock: () => '2026-12-20T08:00:00.000Z',
    generateTransactionId: () => `tx-rel-${++txSeq}` as never,
    generateMovementId: () => `mv-rel-${++mvSeq}` as never,
    generatePostingId: () => `post-rel-${++postSeq}` as never,
  });

  const q1 = options.receiptQtyB1 ?? '10000';
  const q2 = options.receiptQtyB2 ?? '5000';
  const totalReceipt = (BigInt(q1) + BigInt(q2)).toString();
  const seedAllocs = [
    { batchId: BATCH_1, quantity: q1 },
    { batchId: BATCH_2, quantity: q2 },
  ].filter((a) => BigInt(a.quantity) > 0n);

  await stockLedgerService.postReceipt(
    {
      principal: makePrincipal(),
      targetTenantId: TENANT_A,
      idempotencyKey: 'seed-rel-receipt',
      correlationId: 'seed-rel-corr',
      occurredAt: '2026-12-20T08:00:00.000Z',
    },
    {
      referenceType: InventoryReferenceType.Grn,
      referenceId: 'po-rel-seed',
      reason: 'Seed stock',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: totalReceipt,
          bucket: StockBucket.Available,
          batchAllocations: seedAllocs,
        },
      ],
    },
  );

  return { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService };
}

function makeReservationRecord(
  id: string,
  allocations: Array<{ allocId: string; batchId: BatchId; allocatedQty: string; consumedQty?: string; releasedQty?: string; status?: ReservationAllocationStatus }>,
  overrides?: {
    status?: ReservationStatus;
    requestedQty?: string;
    reservedQty?: string;
    consumedQty?: string;
    releasedQty?: string;
    version?: number;
    tenantId?: TenantId;
    productId?: ProductId;
  },
): ReservationRecord {
  const sumAlloc = allocations.reduce((s, a) => s + BigInt(a.allocatedQty), 0n);
  const sumCon = allocations.reduce((s, a) => s + BigInt(a.consumedQty ?? '0'), 0n);
  const sumRel = allocations.reduce((s, a) => s + BigInt(a.releasedQty ?? '0'), 0n);
  const tenantId = overrides?.tenantId ?? TENANT_A;
  const productId = overrides?.productId ?? PROD_1;
  return {
    identity: {
      id: asReservationId(id),
      tenantId,
      productId,
      baseUnitId: UNIT_EA,
      referenceType: InventoryReferenceType.Order,
      referenceId: asOrderReferenceId(`ord-${id}`),
      referenceLineId: 'line-1',
    },
    lifecycle: {
      status: overrides?.status ?? ReservationStatus.Active,
      requestedQty: overrides?.requestedQty ?? sumAlloc.toString(),
      reservedQty: overrides?.reservedQty ?? (sumAlloc - sumCon - sumRel).toString(),
      consumedQty: overrides?.consumedQty ?? sumCon.toString(),
      releasedQty: overrides?.releasedQty ?? sumRel.toString(),
      expiresAt: null,
      version: overrides?.version ?? 1,
      updatedAt: '2026-12-20T08:05:00.000Z',
      updatedBy: ACTOR,
      lastReason: 'Confirmed',
    },
    allocations: allocations.map((a) => ({
      identity: {
        id: asReservationAllocationId(a.allocId),
        reservationId: asReservationId(id),
        tenantId,
        productId,
        batchId: a.batchId,
        baseUnitId: UNIT_EA,
      },
      allocatedQty: a.allocatedQty,
      consumedQty: a.consumedQty ?? '0',
      releasedQty: a.releasedQty ?? '0',
      status: a.status ?? ReservationAllocationStatus.Active,
      version: overrides?.version ?? 1,
    })),
    createdAt: '2026-12-20T08:05:00.000Z',
    createdBy: ACTOR,
  };
}

async function seedReservation(
  reservationRepo: InMemoryReservationRepository,
  id: string,
  allocations: Array<{ allocId: string; batchId: BatchId; allocatedQty: string }>,
) {
  const created = await reservationRepo.createCommitment({
    tenantId: TENANT_A,
    reservation: makeReservationRecord(id, allocations),
    idempotency: {
      tenantId: TENANT_A,
      operation: 'create',
      idempotencyKey: `create-${id}`,
      requestHash: HASH_1,
    },
    planReference: null,
  });
  assert.equal(created.ok, true);
}

function makeFakeReadRepo(
  reservation: ReservationRecord,
  history: readonly ReservationEventRecord[],
  idemMap: Map<string, { event: ReservationEventRecord; requestHash: string; canonicalRequestDigest: string; reservation: ReservationRecord }> = new Map(),
): Pick<ReservationRepository, 'getCommitmentById' | 'getTransitionHistory' | 'getTransitionByIdempotencyKey'> {
  return {
    getCommitmentById: async (t, r) => {
      if (t !== reservation.identity.tenantId || r !== reservation.identity.id) {
        return { ok: false, status: 'not_found', code: 'RESERVATION_NOT_FOUND', message: 'Not found' };
      }
      return {
        ok: true,
        status: 'found',
        data: {
          reservation,
          idempotency: { tenantId: t, operation: 'create', idempotencyKey: 'k-seed', requestHash: HASH_1 },
          planReference: null,
          isInventoryLedgerPosting: false,
        },
      };
    },
    getTransitionHistory: async (t, r) => {
      if (t !== reservation.identity.tenantId || r !== reservation.identity.id) {
        return { ok: false, status: 'not_found', code: 'RESERVATION_NOT_FOUND', message: 'Not found' };
      }
      return { ok: true, status: 'found', data: history };
    },
    getTransitionByIdempotencyKey: async (t, op, key) => {
      const found = idemMap.get(`${t}|${op}|${key}`);
      if (!found) {
        return { ok: false, status: 'not_found', code: 'RESERVATION_NOT_FOUND', message: 'Not found' };
      }
      return {
        ok: true,
        status: 'found',
        data: {
          record: {
            reservation: found.reservation,
            idempotency: { tenantId: t, operation: op, idempotencyKey: key, requestHash: found.requestHash },
            planReference: null,
            isInventoryLedgerPosting: false,
          },
          event: found.event,
          idempotency: { tenantId: t, operation: op, idempotencyKey: key, requestHash: found.requestHash },
          canonicalRequestDigest: found.canonicalRequestDigest,
        },
      };
    },
  };
}

function makeEvent(
  id: string,
  reservationId: string,
  fromStatus: ReservationStatus | null,
  toStatus: ReservationStatus,
  idempotencyKey: string,
  overrides: Partial<ReservationEventRecord> = {},
): ReservationEventRecord {
  return {
    id: asReservationEventId(id),
    reservationId: asReservationId(reservationId),
    tenantId: TENANT_A,
    eventType:
      toStatus === ReservationStatus.Released
        ? RESERVATION_EVENT_TYPES.RELEASED
        : toStatus === ReservationStatus.Cancelled
          ? RESERVATION_EVENT_TYPES.CANCELLED
          : toStatus === ReservationStatus.PartiallyConsumed
            ? RESERVATION_EVENT_TYPES.PARTIALLY_CONSUMED
            : RESERVATION_EVENT_TYPES.CONSUMED,
    fromStatus,
    toStatus,
    reason: 'Transition',
    actorId: ACTOR,
    correlationId: `corr-${id}`,
    idempotencyKey,
    occurredAt: '2026-12-20T09:00:00.000Z',
    ...overrides,
  };
}

test('reservation accounting: untouched v1 active reservation, release, cancellation, and default BLOCKED atomicity gate', async () => {
  const { reservationRepo, lifecycleService } = await setupEnv();
  await seedReservation(reservationRepo, 'res-v1', [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '4000' }]);

  const blockedReport = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-v1'),
    reservationRepository: reservationRepo,
  });
  assertReadOnlyInvariants(blockedReport);
  assert.equal(blockedReport.overallStatus, 'BLOCKED');
  assert.equal(blockedReport.recoveryDecision.action, 'blocked_atomicity_unavailable');
  assert.equal(blockedReport.findings.length, 1);
  assert.equal(blockedReport.findings[0].code, 'ATOMIC_TRANSACTION_UNAVAILABLE');

  // With explicit atomicTransactionAvailable: true in diagnostic test, reports CONSISTENT yet productionCommitmentAllowed remains false
  const consistentReport = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-v1'),
    reservationRepository: reservationRepo,
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(consistentReport);
  assert.equal(consistentReport.overallStatus, 'CONSISTENT');
  assert.equal(consistentReport.recoveryDecision.action, 'no_recovery_required');

  // Release transition leaves consistent history
  const released = await lifecycleService.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-v1'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-rel',
    eventId: asReservationEventId('evt-rel'),
    idempotencyKey: 'idem-rel',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Order edited',
    targetStatus: ReservationStatus.Released,
  });
  assert.equal(released.ok, true);
  const relReport = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-v1'),
    reservationRepository: reservationRepo,
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(relReport);
  assert.equal(relReport.overallStatus, 'CONSISTENT');

  // Cancellation transition leaves consistent history
  await seedReservation(reservationRepo, 'res-cancel', [{ allocId: 'a2', batchId: BATCH_2, allocatedQty: '2000' }]);
  const cancelled = await lifecycleService.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-cancel'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-can',
    eventId: asReservationEventId('evt-can'),
    idempotencyKey: 'idem-can',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Cancelled',
    targetStatus: ReservationStatus.Cancelled,
  });
  assert.equal(cancelled.ok, true);
  const canReport = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-cancel'),
    reservationRepository: reservationRepo,
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(canReport);
  assert.equal(canReport.overallStatus, 'CONSISTENT');
});

test('reservation invariants: detects invalid quantities, negative remaining, duplicate allocation, scope mismatch, and terminal holding qty', async () => {
  // Mismatched lifecycle sum vs allocations
  const badSum = makeReservationRecord(
    'res-badsum',
    [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '4000' }],
    { requestedQty: '5000', reservedQty: '5000' },
  );
  const rSum = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-badsum'),
    reservationRepository: makeFakeReadRepo(badSum, []),
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(rSum);
  assert.equal(rSum.overallStatus, 'INCONSISTENT');
  assert.ok(rSum.findings.some((f) => f.code === 'INVALID_QUANTITY_INVARIANT'));

  // Negative remaining quantity on allocation
  const negRem = makeReservationRecord(
    'res-neg',
    [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '1000', consumedQty: '1200' }],
    { consumedQty: '1200', reservedQty: '-200' },
  );
  const rNeg = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-neg'),
    reservationRepository: makeFakeReadRepo(negRem, []),
    atomicTransactionAvailable: true,
  });
  assert.equal(rNeg.overallStatus, 'INCONSISTENT');
  assert.ok(rNeg.findings.some((f) => f.code === 'INVALID_QUANTITY_INVARIANT' || f.code === 'NEGATIVE_REMAINING_QUANTITY'));

  // Duplicate allocation reference
  const dupAlloc = makeReservationRecord('res-dup', [
    { allocId: 'a1', batchId: BATCH_1, allocatedQty: '1000' },
    { allocId: 'a1', batchId: BATCH_2, allocatedQty: '1000' },
  ]);
  const rDup = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-dup'),
    reservationRepository: makeFakeReadRepo(dupAlloc, []),
    atomicTransactionAvailable: true,
  });
  assert.equal(rDup.overallStatus, 'INCONSISTENT');
  assert.ok(rDup.findings.some((f) => f.code === 'DUPLICATE_ALLOCATION_REFERENCE'));

  // Cross-batch / cross-tenant mismatch inside allocation
  const crossBatch = makeReservationRecord('res-cross', [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '1000' }]);
  const tamperedCross: ReservationRecord = {
    ...crossBatch,
    allocations: [
      {
        ...crossBatch.allocations[0],
        identity: { ...crossBatch.allocations[0].identity, tenantId: TENANT_B },
      },
    ],
  };
  const rCross = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-cross'),
    reservationRepository: makeFakeReadRepo(tamperedCross, []),
    atomicTransactionAvailable: true,
  });
  assert.equal(rCross.overallStatus, 'INCONSISTENT');
  assert.ok(rCross.findings.some((f) => f.code === 'SCOPE_MISMATCH'));

  // Terminal reservation with non-zero remaining quantity
  const termHeld = makeReservationRecord(
    'res-term',
    [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '1000', status: ReservationAllocationStatus.Active }],
    { status: ReservationStatus.Released, reservedQty: '1000', releasedQty: '0', version: 2 },
  );
  const rTerm = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-term'),
    reservationRepository: makeFakeReadRepo(termHeld, [
      makeEvent('e1', 'res-term', ReservationStatus.Active, ReservationStatus.Released, 'k1'),
    ]),
    atomicTransactionAvailable: true,
  });
  assert.equal(rTerm.overallStatus, 'INCONSISTENT');
  assert.ok(rTerm.findings.some((f) => f.code === 'INVALID_LIFECYCLE_STATE'));
});

test('transition history invariants: missing, version mismatch, duplicate id/key, broken chain, illegal transition, unsupported activation, ownership mismatch', async () => {
  const resV2 = makeReservationRecord(
    'res-hist',
    [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '2000', releasedQty: '2000', status: ReservationAllocationStatus.Closed }],
    { status: ReservationStatus.Released, reservedQty: '0', releasedQty: '2000', version: 2 },
  );

  // Missing transition
  const rMiss = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-hist'),
    reservationRepository: makeFakeReadRepo(resV2, []),
    atomicTransactionAvailable: true,
  });
  assert.ok(rMiss.findings.some((f) => f.code === 'HISTORY_MISSING_TRANSITIONS'));

  // Version mismatch (extra event)
  const rExtra = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-hist'),
    reservationRepository: makeFakeReadRepo(resV2, [
      makeEvent('e1', 'res-hist', ReservationStatus.Active, ReservationStatus.PartiallyConsumed, 'k1'),
      makeEvent('e2', 'res-hist', ReservationStatus.PartiallyConsumed, ReservationStatus.Released, 'k2'),
    ]),
    atomicTransactionAvailable: true,
  });
  assert.ok(rExtra.findings.some((f) => f.code === 'HISTORY_VERSION_MISMATCH'));

  // Duplicate event ID & duplicate idempotency key
  const resV3 = makeReservationRecord(
    'res-hist3',
    [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '2000', consumedQty: '2000', status: ReservationAllocationStatus.Closed }],
    { status: ReservationStatus.Consumed, reservedQty: '0', consumedQty: '2000', version: 3 },
  );
  const rDup = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-hist3'),
    reservationRepository: makeFakeReadRepo(resV3, [
      makeEvent('e-dup', 'res-hist3', ReservationStatus.Active, ReservationStatus.PartiallyConsumed, 'k-dup'),
      makeEvent('e-dup', 'res-hist3', ReservationStatus.PartiallyConsumed, ReservationStatus.Consumed, 'k-dup'),
    ]),
    atomicTransactionAvailable: true,
  });
  assert.equal(rDup.overallStatus, 'CONFLICT');
  assert.ok(rDup.findings.some((f) => f.code === 'HISTORY_DUPLICATE_EVENT_ID'));
  assert.ok(rDup.findings.some((f) => f.code === 'HISTORY_DUPLICATE_IDEMPOTENCY_KEY'));

  // Conflicting state chain + illegal transition + unsupported activation + ownership mismatch
  const rBadChain = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-hist3'),
    reservationRepository: makeFakeReadRepo(resV3, [
      makeEvent('e-null', 'res-hist3', null, ReservationStatus.Active, 'k1', { tenantId: TENANT_B }),
      makeEvent('e-ill', 'res-hist3', ReservationStatus.Cancelled, ReservationStatus.Consumed, 'k2'),
    ]),
    atomicTransactionAvailable: true,
  });
  assert.ok(rBadChain.findings.some((f) => f.code === 'UNSUPPORTED_ACTIVATION_EVENT'));
  assert.ok(rBadChain.findings.some((f) => f.code === 'HISTORY_OWNERSHIP_MISMATCH'));
  assert.ok(rBadChain.findings.some((f) => f.code === 'HISTORY_CONFLICTING_STATE_LINK'));
  assert.ok(rBadChain.findings.some((f) => f.code === 'HISTORY_ILLEGAL_TRANSITION'));
});

test('idempotency checks: exact replay, payload conflict, duplicate identity conflict, missing evidence, malformed fingerprint', async () => {
  const { reservationRepo, lifecycleService } = await setupEnv();
  await seedReservation(reservationRepo, 'res-idem', [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '5000' }]);
  const rel = await lifecycleService.releaseReservation({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-idem'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-i1',
    eventId: asReservationEventId('evt-i1'),
    idempotencyKey: 'idem-key-1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Release',
    targetStatus: ReservationStatus.Released,
  });
  assert.equal(rel.ok, true);
  const stored = await reservationRepo.getTransitionByIdempotencyKey(TENANT_A, 'release', 'idem-key-1');
  assert.equal(stored.ok, true);

  // Exact replay verified
  const rOk = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-idem'),
    reservationRepository: reservationRepo,
    idempotencyCheck: {
      operation: 'release',
      idempotencyKey: 'idem-key-1',
      requestHash: HASH_1,
      canonicalRequestDigest: stored.data.canonicalRequestDigest,
    },
    atomicTransactionAvailable: true,
  });
  assert.equal(rOk.overallStatus, 'CONSISTENT');
  assert.ok(rOk.findings.some((f) => f.code === 'IDEMPOTENCY_REPLAY_VERIFIED'));

  // Payload conflict
  const rConflict = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-idem'),
    reservationRepository: reservationRepo,
    idempotencyCheck: {
      operation: 'release',
      idempotencyKey: 'idem-key-1',
      requestHash: HASH_2,
      canonicalRequestDigest: stored.data.canonicalRequestDigest,
    },
    atomicTransactionAvailable: true,
  });
  assert.equal(rConflict.overallStatus, 'CONFLICT');
  assert.ok(rConflict.findings.some((f) => f.code === 'IDEMPOTENCY_PAYLOAD_CONFLICT'));

  // Duplicate identity conflict (same key queried under another reservation)
  await seedReservation(reservationRepo, 'res-other', [{ allocId: 'a2', batchId: BATCH_2, allocatedQty: '1000' }]);
  const rOther = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-other'),
    reservationRepository: reservationRepo,
    idempotencyCheck: {
      operation: 'release',
      idempotencyKey: 'idem-key-1',
      requestHash: HASH_1,
      canonicalRequestDigest: stored.data.canonicalRequestDigest,
    },
    atomicTransactionAvailable: true,
  });
  assert.equal(rOther.overallStatus, 'CONFLICT');
  assert.ok(rOther.findings.some((f) => f.code === 'IDEMPOTENCY_DUPLICATE_IDENTITY_CONFLICT'));

  // Missing evidence
  const rMiss = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-idem'),
    reservationRepository: reservationRepo,
    idempotencyCheck: {
      operation: 'release',
      idempotencyKey: 'idem-does-not-exist',
      requestHash: HASH_1,
      canonicalRequestDigest: HASH_2,
    },
    atomicTransactionAvailable: true,
  });
  assert.equal(rMiss.overallStatus, 'UNVERIFIABLE');
  assert.ok(rMiss.findings.some((f) => f.code === 'IDEMPOTENCY_EVIDENCE_MISSING'));

  // Malformed fingerprint
  const rBadHash = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-idem'),
    reservationRepository: reservationRepo,
    idempotencyCheck: {
      operation: 'release',
      idempotencyKey: 'idem-key-1',
      requestHash: 'NOT-SHA256',
      canonicalRequestDigest: HASH_2,
    },
    atomicTransactionAvailable: true,
  });
  assert.equal(rBadHash.overallStatus, 'CONFLICT');
  assert.ok(rBadHash.findings.some((f) => f.code === 'IDEMPOTENCY_FINGERPRINT_CONFLICT'));
});

test('all 7 failure/crash boundaries and authoritative ledger evidence checks', async () => {
  const { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService } = await setupEnv();
  await seedReservation(reservationRepo, 'res-b5', [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '5000' }]);

  const coordinator = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });

  // Boundary 1: Crash before ledger posting (authoritatively absent)
  const b1 = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    authoritativeLedgerLookup: { status: 'absent', complete: true },
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(b1);
  assert.equal(b1.overallStatus, 'CONSISTENT');
  assert.ok(b1.findings.some((f) => f.code === 'LEDGER_POSTING_ABSENT_AUTHORITATIVE'));

  // Verified rejection case
  const bRej = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    authoritativeLedgerLookup: {
      status: 'rejected',
      complete: true,
      rejectionCode: 'INSUFFICIENT_STOCK',
      reason: 'Ledger rejected insufficient balance.',
    },
    atomicTransactionAvailable: true,
  });
  assert.equal(bRej.overallStatus, 'CONSISTENT');
  assert.ok(bRej.findings.some((f) => f.code === 'LEDGER_POSTING_REJECTED'));

  // Boundary 2: Crash during/immediately after posting with unknown outcome
  const fakeConsumed = makeReservationRecord(
    'res-unknown',
    [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '2000', consumedQty: '2000', status: ReservationAllocationStatus.Closed }],
    { status: ReservationStatus.Consumed, reservedQty: '0', consumedQty: '2000', version: 2 },
  );
  const b2 = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-unknown'),
    reservationRepository: makeFakeReadRepo(fakeConsumed, [
      makeEvent('e-u1', 'res-unknown', ReservationStatus.Active, ReservationStatus.Consumed, 'k-u1'),
    ]),
    stockLedgerRepository: ledgerRepo,
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(b2);
  assert.equal(b2.overallStatus, 'UNVERIFIABLE');
  assert.equal(b2.recoveryDecision.action, 'requires_authoritative_ledger_lookup');
  assert.ok(b2.findings.some((f) => f.code === 'LEDGER_POSTING_OUTCOME_UNKNOWN'));

  // Boundary 3: Crash after confirmed posting before reservation persistence
  let failOnce = true;
  const realLc = new ReservationLifecycleService(reservationRepo);
  const flakyLc = {
    consumeReservation: async (input: Parameters<ReservationLifecycleService['consumeReservation']>[0]) => {
      if (failOnce) {
        failOnce = false;
        return {
          ok: false as const,
          status: 'repository_error' as const,
          code: 'SIMULATED_OUTAGE',
          message: 'Reservation store crashed after ledger commit.',
          isInventoryLedgerPosting: false as const,
          stockMutated: false as const,
        };
      }
      return realLc.consumeReservation(input);
    },
  } as unknown as ReservationLifecycleService;

  const flakyCoord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService: flakyLc,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  const req3 = {
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-b3',
    eventId: asReservationEventId('evt-b3'),
    idempotencyKey: 'idem-b3',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Partial dispatch',
    consumeQty: '3000',
    projectionTrust: FRESH_TRUST,
  };
  const attemptFail = await flakyCoord.coordinateConsumption(req3);
  assert.equal(attemptFail.ok, false);
  assert.equal(attemptFail.status, 'partial_failure_reconciliation_required');

  const b3 = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    ledgerLink: attemptFail.link,
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(b3);
  assert.equal(b3.overallStatus, 'INCONSISTENT');
  assert.equal(b3.recoveryDecision.action, 'requires_manual_reconciliation');
  assert.ok(b3.findings.some((f) => f.code === 'LEDGER_POSTING_VERIFIED'));
  assert.ok(b3.findings.some((f) => f.code === 'LEDGER_POSTED_RESERVATION_UNSYNCED'));

  // Boundary 4: VERSION_CONFLICT after ledger posting
  const conflictLink: ReservationLedgerLinkRecord = {
    ...attemptFail.link,
    status: 'reconciliation_required',
    lastErrorCode: 'VERSION_CONFLICT',
    lastErrorMessage: 'Optimistic version conflict',
  };
  const b4 = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    ledgerLink: conflictLink,
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(b4);
  assert.equal(b4.overallStatus, 'INCONSISTENT');
  assert.equal(b4.recoveryDecision.action, 'requires_manual_reconciliation');
  assert.ok(b4.findings.some((f) => f.code === 'RESERVATION_PERSISTENCE_CONFLICT_AFTER_POSTING'));

  // Boundary 5 & 6: Successful persistence before response delivery + duplicate retry
  const attemptOk = await coordinator.coordinateConsumption(req3);
  assert.equal(attemptOk.ok, true);
  const storedTrans = await reservationRepo.getTransitionByIdempotencyKey(TENANT_A, 'consume', 'idem-b3');
  assert.equal(storedTrans.ok, true);
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 2); // 1 receipt + 1 issue

  const b5 = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    ledgerLink: attemptOk.link,
    idempotencyCheck: {
      operation: 'consume',
      idempotencyKey: 'idem-b3',
      requestHash: HASH_1,
      canonicalRequestDigest: storedTrans.data.canonicalRequestDigest,
    },
    atomicTransactionAvailable: true,
  });
  assertReadOnlyInvariants(b5);
  assert.equal(b5.overallStatus, 'CONSISTENT');
  assert.ok(b5.findings.some((f) => f.code === 'LEDGER_POSTING_VERIFIED'));
  assert.ok(b5.findings.some((f) => f.code === 'COORDINATION_CONSISTENT'));
  assert.ok(b5.findings.some((f) => f.code === 'IDEMPOTENCY_REPLAY_VERIFIED'));

  // Boundary 7: Unavailable / incomplete ledger lookup
  const b7Inc = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    authoritativeLedgerLookup: { status: 'incomplete', complete: false, reason: 'Ledger replica lagging.' },
    atomicTransactionAvailable: true,
  });
  assert.equal(b7Inc.overallStatus, 'UNVERIFIABLE');
  assert.equal(b7Inc.recoveryDecision.action, 'requires_authoritative_ledger_lookup');
  assert.ok(b7Inc.findings.some((f) => f.code === 'LEDGER_LOOKUP_INCOMPLETE'));

  const b7Unavail = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: null,
    ledgerLink: attemptOk.link,
    atomicTransactionAvailable: true,
  });
  assert.equal(b7Unavail.overallStatus, 'UNVERIFIABLE');
  assert.equal(b7Unavail.recoveryDecision.action, 'requires_authoritative_ledger_lookup');
  assert.ok(b7Unavail.findings.some((f) => f.code === 'LEDGER_EVIDENCE_UNAVAILABLE'));

  // Claimed tx ID missing from getPostedTransactionById -> UNVERIFIABLE (never infers absence!)
  const bMissingTx = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    authoritativeLedgerLookup: {
      status: 'found',
      complete: true,
      transactionId: 'tx-ghost' as InventoryTransactionId,
    },
    atomicTransactionAvailable: true,
  });
  assert.equal(bMissingTx.overallStatus, 'UNVERIFIABLE');
  assert.ok(bMissingTx.findings.some((f) => f.code === 'LEDGER_POSTING_OUTCOME_UNKNOWN'));

  // Duplicate movement ID & conflicting movement payload via controlled test double
  const realTx = await ledgerRepo.getPostedTransactionById(TENANT_A, attemptOk.ledgerTransactionId);
  const realMvs = await ledgerRepo.getPostedMovementsByTransactionId(TENANT_A, attemptOk.ledgerTransactionId);
  const realLegs = await ledgerRepo.getBatchLegsByTransactionId(TENANT_A, attemptOk.ledgerTransactionId);
  assert.ok(realTx && realMvs.length === 1);

  const dupMvRepo: Pick<StockLedgerRepository, 'getPostedTransactionById' | 'getPostedMovementsByTransactionId' | 'getBatchLegsByTransactionId'> = {
    getPostedTransactionById: async () => realTx,
    getPostedMovementsByTransactionId: async () => [realMvs[0], realMvs[0]],
    getBatchLegsByTransactionId: async () => realLegs,
  };
  const rDupMv = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: dupMvRepo,
    ledgerLink: attemptOk.link,
    atomicTransactionAvailable: true,
  });
  assert.equal(rDupMv.overallStatus, 'CONFLICT');
  assert.ok(rDupMv.findings.some((f) => f.code === 'LEDGER_DUPLICATE_POSTING_IDENTITY'));

  const wrongDirMv: StockMovementRecord = { ...realMvs[0], direction: StockMovementDirection.In, productId: PROD_2 };
  const badMvRepo: Pick<StockLedgerRepository, 'getPostedTransactionById' | 'getPostedMovementsByTransactionId' | 'getBatchLegsByTransactionId'> = {
    getPostedTransactionById: async () => realTx,
    getPostedMovementsByTransactionId: async () => [wrongDirMv],
    getBatchLegsByTransactionId: async () => [{ ...realLegs[0], quantity: '999' }],
  };
  const rBadMv = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: badMvRepo,
    ledgerLink: attemptOk.link,
    atomicTransactionAvailable: true,
  });
  assert.equal(rBadMv.overallStatus, 'CONFLICT');
  assert.ok(rBadMv.findings.some((f) => f.code === 'LEDGER_CONFLICTING_MOVEMENT_REF'));

  // Cross-tenant link scope mismatch
  const rBadLink = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    ledgerLink: { ...attemptOk.link, tenantId: TENANT_B },
    atomicTransactionAvailable: true,
  });
  assert.equal(rBadLink.overallStatus, 'CONFLICT');
  assert.ok(rBadLink.findings.some((f) => f.code === 'SCOPE_MISMATCH'));

  // I3 MEDIUM-03: Unrelated same-tenant/product/qty issue with mismatched referenceId MUST fail CONFLICT
  const unrelatedIssue = await stockLedgerService.postIssue(
    {
      principal: makePrincipal(),
      targetTenantId: TENANT_A,
      idempotencyKey: 'i3-unrelated-issue',
      correlationId: 'corr-i3-unrel',
      occurredAt: '2026-12-20T10:00:00.000Z',
    },
    {
      referenceType: InventoryReferenceType.Order,
      referenceId: 'ord-DIFFERENT-REF',
      reason: 'Different order',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: '3000',
          bucket: StockBucket.Available,
          batchAllocations: [{ batchId: BATCH_1, quantity: '3000' }],
        },
      ],
    },
  );
  const rWrongRef = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-b5'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    ledgerLink: {
      ...attemptOk.link,
      ledgerTransactionId: unrelatedIssue.transaction.id,
      movementIds: unrelatedIssue.movements.map((m) => m.id),
      batchLegs: unrelatedIssue.batchLegs ?? [],
    },
    atomicTransactionAvailable: true,
  });
  assert.equal(rWrongRef.overallStatus, 'CONFLICT');
  assert.ok(
    rWrongRef.findings.some(
      (f) =>
        f.code === 'LEDGER_CONFLICTING_MOVEMENT_REF' &&
        f.invariant === 'ledger.transaction_reference_matches_reservation',
    ),
  );
});

test('BigInt precision, tenant isolation, input immutability, and deterministic finding IDs', async () => {
  const bigQty = '9007199254740995001';
  const bigPart1 = '5000000000000000001';
  const bigPart2 = '4007199254740995000';
  const { ledgerRepo, batchRepo, reservationRepo, refStore, lifecycleService, stockLedgerService } = await setupEnv({
    receiptQtyB1: bigQty,
    receiptQtyB2: '0',
  });
  await seedReservation(reservationRepo, 'res-big', [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: bigQty }]);

  const coordinator = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });

  const p1 = await coordinator.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: asReservationId('res-big'),
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'c-big-1',
    eventId: asReservationEventId('e-big-1'),
    idempotencyKey: 'k-big-1',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Big part 1',
    consumeQty: bigPart1,
    projectionTrust: FRESH_TRUST,
  });
  assert.equal(p1.ok, true);

  const beforeSnap = await reservationRepo.getCommitmentById(TENANT_A, asReservationId('res-big'));
  assert.equal(beforeSnap.ok, true);
  assert.equal(beforeSnap.data.reservation.lifecycle.reservedQty, bigPart2);

  // Determinism across repeated runs
  const input = {
    tenantId: TENANT_A,
    reservationId: asReservationId('res-big'),
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    ledgerLink: p1.link,
  };
  const r1 = await reconcileReservationReliability(input);
  const r2 = await reconcileReservationReliability(input);
  assertReadOnlyInvariants(r1);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));

  // Verify zero mutation to reservation store
  const afterSnap = await reservationRepo.getCommitmentById(TENANT_A, asReservationId('res-big'));
  assert.deepEqual(afterSnap, beforeSnap);

  // Tenant isolation: TENANT_B cannot inspect TENANT_A reservation
  const crossTenant = await reconcileReservationReliability({
    tenantId: TENANT_B,
    reservationId: asReservationId('res-big'),
    reservationRepository: reservationRepo,
  });
  assertReadOnlyInvariants(crossTenant);
  assert.equal(crossTenant.overallStatus, 'UNVERIFIABLE');
  assert.ok(crossTenant.findings.some((f) => f.code === 'RESERVATION_MISSING'));

  // Invalid scaled quantity string
  const badScaled = makeReservationRecord('res-float', [{ allocId: 'a1', batchId: BATCH_1, allocatedQty: '1000' }], {
    requestedQty: '1000.5',
    reservedQty: '1000.5',
  });
  const rFloat = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: asReservationId('res-float'),
    reservationRepository: makeFakeReadRepo(badScaled, []),
    atomicTransactionAvailable: true,
  });
  assert.equal(rFloat.overallStatus, 'INCONSISTENT');
  assert.ok(rFloat.findings.some((f) => f.code === 'INVALID_QUANTITY_INVARIANT'));
});
