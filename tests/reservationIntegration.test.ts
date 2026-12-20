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
  type AuthPrincipal,
  type BatchId,
  type BatchProjectionCompleteness,
  type ProductBatchRecord,
  type ProductId,
  type ProductRecord,
  type TenantId,
  type TrustedProductBaseUnitRef,
} from '../src/shared/index.ts';
import {
  asOrderReferenceId,
  asReservationAllocationId,
  asReservationEventId,
  asReservationId,
  ReservationAllocationStatus,
  ReservationStatus,
} from '../src/shared/inventoryReservation.ts';
import {
  BATCH_PROJECTION_SCHEMA_VERSION,
  type ProjectedBatchBalanceRecord,
} from '../server/modules/core-distribution/inventory/batchProjectionRepository.ts';
import { InMemoryProductBatchRepository } from '../server/modules/core-distribution/inventory/inMemoryBatchRepository.ts';
import { InMemoryStockLedgerRepository } from '../server/modules/core-distribution/inventory/inMemoryRepository.ts';
import { InMemoryReservationRepository } from '../server/modules/core-distribution/inventory/inMemoryReservationRepository.ts';
import { planReservationAllocation } from '../server/modules/core-distribution/inventory/reservationAllocation.ts';
import {
  InMemoryReservationLedgerReferenceStore,
  ReservationLedgerCoordinator,
  type ReservationProjectionTrustEvidence,
} from '../server/modules/core-distribution/inventory/reservationLedgerCoordinator.ts';
import { ReservationLifecycleService } from '../server/modules/core-distribution/inventory/reservationLifecycleService.ts';
import { reconcileReservationReliability } from '../server/modules/core-distribution/inventory/reservationReliability.ts';
import {
  StockLedgerService,
  type LedgerBaseUnitResolver,
  type LedgerBatchPolicyResolver,
} from '../server/modules/core-distribution/inventory/service.ts';

const TENANT_A = 'tenant-int-a' as TenantId;
const TENANT_B = 'tenant-int-b' as TenantId;
const PROD_1 = asProductId('prod-int-1');
const UNIT_EA = asUnitId('unit-ea');
const BATCH_EARLY = asBatchId('bat-early');
const BATCH_LATE = asBatchId('bat-late');
const BATCH_EXPIRING = asBatchId('bat-expiring');
const ACTOR = 'user-int-ops';
const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);
const HASH_3 = '3'.repeat(64);
const HASH_4 = '4'.repeat(64);
const BUSINESS_DATE = '2026-12-20';

const COMPLETE_PROJECTION: BatchProjectionCompleteness = {
  status: 'complete',
  isComplete: true,
  unprojectedCommittedBatches: [],
  missingProjectionCount: 0,
  orphanedLedgerBatchIds: [],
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

function makeBatch(id: BatchId, batchNumber: string, expiryDate: string): ProductBatchRecord {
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
      expiryDate,
    },
    lifecycle: {
      status: BatchLifecycleStatus.Active,
      statusReason: null,
      firstReceivedAt: '2026-12-20T08:00:00.000Z',
      version: 1,
      updatedAt: '2026-12-20T08:00:00.000Z',
      updatedBy: 'seed',
    },
    createdAt: '2026-12-20T08:00:00.000Z',
    createdBy: 'seed',
  };
}

function makeProjection(
  batchId: BatchId,
  availableQty: string,
  lastProcessedSequence: string,
): ProjectedBatchBalanceRecord {
  return {
    tenantId: TENANT_A,
    productId: PROD_1,
    batchId,
    baseUnitId: UNIT_EA,
    onHandQty: availableQty,
    availableQty,
    unavailableQty: '0',
    projectionName: 'batch_balance_projection',
    projectionSchemaVersion: BATCH_PROJECTION_SCHEMA_VERSION,
    lastProcessedSequence,
    lastProcessedMovementId: null,
    lastTransactionId: null,
    processedMovementCount: 1,
    lastRebuildId: null,
    lastRebuildSourceMaxSequence: null,
    lastRepairReason: null,
    version: 1,
    updatedAt: '2026-12-20T08:00:00.000Z',
    updatedBy: 'seed',
  };
}

async function setupIntegrationEnv(qtyEarly: string, qtyLate: string, qtyExpiring = '0') {
  const ledgerRepo = new InMemoryStockLedgerRepository();
  const batchRepo = new InMemoryProductBatchRepository({
    policyResolver: () => ({ expiryTrackingRequired: true }),
  });
  const reservationRepo = new InMemoryReservationRepository();
  const refStore = new InMemoryReservationLedgerReferenceStore();
  const lifecycleService = new ReservationLifecycleService(reservationRepo);

  const batchEarly = makeBatch(BATCH_EARLY, 'LOT-EARLY', '2027-02-01');
  const batchLate = makeBatch(BATCH_LATE, 'LOT-LATE', '2027-09-01');
  // Expires in 10 days from 2026-12-20 -> excluded by P7 default 30-day min shelf life
  const batchExpiring = makeBatch(BATCH_EXPIRING, 'LOT-SOON', '2026-12-30');

  await batchRepo.registerBatch(batchEarly);
  await batchRepo.registerBatch(batchLate);
  await batchRepo.registerBatch(batchExpiring);

  const baseUnitResolver: LedgerBaseUnitResolver = {
    resolveProductBaseUnit: async (tenantId, productId, baseUnitId) => {
      if (tenantId !== TENANT_A || productId !== PROD_1 || baseUnitId !== UNIT_EA) return null;
      return { tenantId, productId, baseUnitId: UNIT_EA, source: 'product_master' } satisfies TrustedProductBaseUnitRef;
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
    generateTransactionId: () => `tx-int-${++txSeq}` as never,
    generateMovementId: () => `mv-int-${++mvSeq}` as never,
    generatePostingId: () => `post-int-${++postSeq}` as never,
  });

  const allocs = [
    { batchId: BATCH_EARLY, quantity: qtyEarly },
    { batchId: BATCH_LATE, quantity: qtyLate },
    { batchId: BATCH_EXPIRING, quantity: qtyExpiring },
  ].filter((a) => BigInt(a.quantity) > 0n);
  const totalReceipt = allocs.reduce((sum, a) => sum + BigInt(a.quantity), 0n).toString();

  await stockLedgerService.postReceipt(
    {
      principal: makePrincipal(),
      targetTenantId: TENANT_A,
      idempotencyKey: 'int-seed-receipt',
      correlationId: 'int-seed-corr',
      occurredAt: '2026-12-20T08:00:00.000Z',
    },
    {
      referenceType: InventoryReferenceType.Grn,
      referenceId: 'grn-int-seed',
      reason: 'Seed physical stock',
      lines: [
        {
          productId: PROD_1,
          baseUnitId: UNIT_EA,
          quantity: totalReceipt,
          bucket: StockBucket.Available,
          batchAllocations: allocs,
        },
      ],
    },
  );

  return {
    ledgerRepo,
    batchRepo,
    reservationRepo,
    refStore,
    lifecycleService,
    stockLedgerService,
    batches: { batchEarly, batchLate, batchExpiring },
  };
}

test('P3.5.8 E2E: plan (FEFO + trust gate) -> persist -> replay -> partial/full consume -> coordinate -> reconcile', async () => {
  const {
    ledgerRepo,
    batchRepo,
    reservationRepo,
    refStore,
    lifecycleService,
    stockLedgerService,
    batches,
  } = await setupIntegrationEnv('4000', '6000', '5000');

  // Step 1-2: Incomplete projection fails closed before planning
  const incompletePlan = planReservationAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    requestedQuantity: '7000',
    businessDate: BUSINESS_DATE,
    availabilityBasis: 'physical_available',
    expiryTrackingRequired: true,
    candidates: [
      {
        batch: batches.batchEarly,
        balance: makeProjection(BATCH_EARLY, '4000', '1'),
        verifiedReceiptSequence: '1',
        latestAuthoritativeBatchSequence: '1',
      },
    ],
    projectionCompleteness: {
      status: 'incomplete_missing_projection',
      isComplete: false,
      unprojectedCommittedBatches: [],
      missingProjectionCount: 1,
      orphanedLedgerBatchIds: [],
    },
  });
  assert.equal(incompletePlan.status, 'incomplete_projection');
  assert.equal(incompletePlan.executionAuthorized, false);
  assert.equal(incompletePlan.mutatedState, false);

  // Step 3: Valid FEFO plan skips near-expiry batch (2026-12-30 < 2027-01-19 P7 cutoff)
  const plan = planReservationAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    requestedQuantity: '7000',
    businessDate: BUSINESS_DATE,
    availabilityBasis: 'physical_available',
    expiryTrackingRequired: true,
    candidates: [
      {
        batch: batches.batchExpiring,
        balance: makeProjection(BATCH_EXPIRING, '5000', '1'),
        verifiedReceiptSequence: '1',
        latestAuthoritativeBatchSequence: '1',
      },
      {
        batch: batches.batchLate,
        balance: makeProjection(BATCH_LATE, '6000', '1'),
        verifiedReceiptSequence: '1',
        latestAuthoritativeBatchSequence: '1',
      },
      {
        batch: batches.batchEarly,
        balance: makeProjection(BATCH_EARLY, '4000', '1'),
        verifiedReceiptSequence: '1',
        latestAuthoritativeBatchSequence: '1',
      },
    ],
    projectionCompleteness: COMPLETE_PROJECTION,
  });
  assert.equal(plan.status, 'allocated');
  assert.equal(plan.executionAuthorized, false);
  assert.equal(plan.mutatedState, false);
  assert.equal(plan.allocations.length, 2);
  assert.equal(plan.allocations[0].batchId, BATCH_EARLY);
  assert.equal(plan.allocations[0].allocatedQty, '4000');
  assert.equal(plan.allocations[1].batchId, BATCH_LATE);
  assert.equal(plan.allocations[1].allocatedQty, '3000');
  assert.equal(plan.excludedBatches.length, 1);
  assert.equal(plan.excludedBatches[0].batchId, BATCH_EXPIRING);

  // Step 4: Persist commitment record derived strictly from FEFO plan + verify replay & conflict
  const resId = asReservationId('res-e2e-1');
  const createInput = {
    tenantId: TENANT_A,
    reservation: {
      identity: {
        id: resId,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        referenceType: InventoryReferenceType.Order,
        referenceId: asOrderReferenceId('ord-e2e-1'),
        referenceLineId: 'line-1',
      },
      lifecycle: {
        status: ReservationStatus.Active,
        requestedQty: plan.totalAllocatedQty,
        reservedQty: plan.totalAllocatedQty,
        consumedQty: '0',
        releasedQty: '0',
        expiresAt: null,
        version: 1,
        updatedAt: '2026-12-20T08:05:00.000Z',
        updatedBy: ACTOR,
        lastReason: 'Order confirmed',
      },
      allocations: plan.allocations.map((line, idx) => ({
        identity: {
          id: asReservationAllocationId(`alloc-e2e-${idx + 1}`),
          reservationId: resId,
          tenantId: TENANT_A,
          productId: PROD_1,
          batchId: line.batchId,
          baseUnitId: UNIT_EA,
        },
        allocatedQty: line.allocatedQty,
        consumedQty: '0',
        releasedQty: '0',
        status: ReservationAllocationStatus.Active,
        version: 1,
      })),
      createdAt: '2026-12-20T08:05:00.000Z',
      createdBy: ACTOR,
    },
    idempotency: {
      tenantId: TENANT_A,
      operation: 'create' as const,
      idempotencyKey: 'create-e2e-1',
      requestHash: HASH_1,
    },
    planReference: {
      planDigest: null,
      businessDate: BUSINESS_DATE,
      effectiveExpiryCutoffDate: plan.effectiveExpiryCutoffDate!,
      planAuthorizesExecution: false as const,
    },
  };
  const created = await reservationRepo.createCommitment(createInput);
  assert.equal(created.ok, true);
  assert.equal(created.status, 'created');
  assert.equal(created.record.isInventoryLedgerPosting, false);

  const replayedCreate = await reservationRepo.createCommitment(createInput);
  assert.equal(replayedCreate.ok, true);
  assert.equal(replayedCreate.status, 'replayed');

  const conflictCreate = await reservationRepo.createCommitment({
    ...createInput,
    idempotency: { ...createInput.idempotency, requestHash: HASH_2 },
  });
  assert.equal(conflictCreate.ok, false);
  assert.equal(conflictCreate.status, 'conflict');

  // Verify no double-subtraction when already_net_of_reservations is declared
  const netPlan = planReservationAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    requestedQuantity: '3000',
    businessDate: BUSINESS_DATE,
    availabilityBasis: 'already_net_of_reservations',
    expiryTrackingRequired: true,
    existingReservations: [created.record.reservation],
    candidates: [
      {
        batch: batches.batchEarly,
        balance: makeProjection(BATCH_EARLY, '0', '1'),
        verifiedReceiptSequence: '1',
        latestAuthoritativeBatchSequence: '1',
      },
      {
        batch: batches.batchLate,
        balance: makeProjection(BATCH_LATE, '3000', '1'),
        verifiedReceiptSequence: '1',
        latestAuthoritativeBatchSequence: '1',
      },
    ],
    projectionCompleteness: COMPLETE_PROJECTION,
  });
  assert.equal(netPlan.status, 'allocated');
  assert.equal(netPlan.allocations[0].batchId, BATCH_LATE);
  assert.equal(netPlan.allocations[0].allocatedQty, '3000');

  // Step 5: Tenant isolation on read
  assert.equal((await reservationRepo.getCommitmentById(TENANT_B, resId)).status, 'not_found');
  assert.equal((await reservationRepo.getCommitmentById(TENANT_A, resId)).status, 'found');

  // Step 6: Unsupported activation does not invent a pre-Active state
  const activation = await lifecycleService.activateReservation({
    tenantId: TENANT_A,
    reservationId: resId,
  });
  assert.equal(activation.ok, false);
  assert.equal(activation.status, 'unsupported_transition');
  assert.equal(activation.code, 'ACTIVATION_PRE_STATE_MISSING');

  // Step 7: Default coordinator fails closed (shared ACID transaction blocker)
  const freshTrust: ReservationProjectionTrustEvidence = {
    projectionCompleteness: COMPLETE_PROJECTION,
    batchFreshness: [
      { batchId: BATCH_EARLY, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '1' },
      { batchId: BATCH_LATE, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '1' },
    ],
  };
  const defaultCoord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
  });
  const blockedConsume = await defaultCoord.coordinateConsumption({
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: resId,
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-blk',
    eventId: asReservationEventId('evt-blk'),
    idempotencyKey: 'idem-blk',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Attempt default dispatch',
    consumeQty: '4000',
    batchAllocations: [{ batchId: BATCH_EARLY, quantity: '4000' }],
    projectionTrust: freshTrust,
  });
  assert.equal(blockedConsume.ok, false);
  assert.equal(blockedConsume.status, 'blocked_no_atomic_transaction');
  assert.equal(blockedConsume.atomicityGuaranteed, false);
  assert.equal(blockedConsume.isProductionSafe, false);
  assert.equal(blockedConsume.stockMutated, false);
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 1);

  // Step 8: Local-only two-step partial + full consumption with replay & conflict
  const localCoord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  const part1Input = {
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: resId,
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-p1',
    eventId: asReservationEventId('evt-p1'),
    idempotencyKey: 'idem-p1',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'Dispatch batch early',
    consumeQty: '4000',
    batchAllocations: [{ batchId: BATCH_EARLY, quantity: '4000' }],
    projectionTrust: freshTrust,
  };
  const p1 = await localCoord.coordinateConsumption(part1Input);
  assert.equal(p1.ok, true);
  assert.equal(p1.atomicityGuaranteed, false);
  assert.equal(p1.isProductionSafe, false);
  assert.equal(p1.reservation.reservation.lifecycle.status, ReservationStatus.PartiallyConsumed);
  assert.equal(p1.reservation.reservation.lifecycle.reservedQty, '3000');

  const p1Replay = await localCoord.coordinateConsumption(part1Input);
  assert.equal(p1Replay.ok, true);
  assert.equal(p1Replay.status, 'replayed');
  assert.equal(p1Replay.ledgerTransactionId, p1.ledgerTransactionId);

  const p1Conflict = await localCoord.coordinateConsumption({
    ...part1Input,
    consumeQty: '2000',
    batchAllocations: [{ batchId: BATCH_EARLY, quantity: '2000' }],
    requestHash: HASH_3,
  });
  assert.equal(p1Conflict.ok, false);
  assert.equal(p1Conflict.status, 'conflict');

  // Optimistic version conflict rejected before posting
  const staleVersion = await localCoord.coordinateConsumption({
    ...part1Input,
    expectedVersion: 1,
    idempotencyKey: 'idem-stale-ver',
    requestHash: HASH_4,
    eventId: asReservationEventId('evt-stale'),
    correlationId: 'corr-stale',
    consumeQty: '3000',
    batchAllocations: [{ batchId: BATCH_LATE, quantity: '3000' }],
  });
  assert.equal(staleVersion.ok, false);
  assert.equal(staleVersion.status, 'conflict');
  assert.equal(staleVersion.code, 'VERSION_CONFLICT');

  // Full consumption of remaining batch (batch seq stays 1 on untouched late batch)
  const p2 = await localCoord.coordinateConsumption({
    ...part1Input,
    expectedVersion: 2,
    idempotencyKey: 'idem-p2',
    requestHash: HASH_4,
    eventId: asReservationEventId('evt-p2'),
    correlationId: 'corr-p2',
    occurredAt: '2026-12-20T10:00:00.000Z',
    reason: 'Dispatch batch late',
    consumeQty: '3000',
    batchAllocations: [{ batchId: BATCH_LATE, quantity: '3000' }],
  });
  assert.equal(p2.ok, true);
  assert.equal(p2.reservation.reservation.lifecycle.status, ReservationStatus.Consumed);
  assert.equal(p2.reservation.reservation.lifecycle.reservedQty, '0');
  assert.equal(p2.reservation.reservation.lifecycle.consumedQty, '7000');

  // Verify ledger has EXACTLY 1 receipt + 2 issues (ZERO duplicates!)
  const allMovements = await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1);
  assert.equal(allMovements.length, 3);

  // Step 9: Terminal-state protection blocks further release/consume
  const postTermRelease = await lifecycleService.releaseReservation({
    tenantId: TENANT_A,
    reservationId: resId,
    expectedVersion: 3,
    actorId: ACTOR,
    correlationId: 'corr-post',
    eventId: asReservationEventId('evt-post'),
    idempotencyKey: 'idem-post',
    requestHash: HASH_1,
    occurredAt: '2026-12-20T11:00:00.000Z',
    reason: 'Too late',
  });
  assert.equal(postTermRelease.ok, false);
  assert.equal(postTermRelease.status, 'terminal_state');

  // Step 10: Reconcile reservation + history + idempotency + ledger read evidence
  const transP2 = await reservationRepo.getTransitionByIdempotencyKey(TENANT_A, 'consume', 'idem-p2');
  assert.equal(transP2.ok, true);

  const reconBlocked = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: resId,
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    ledgerLink: p2.link,
    idempotencyCheck: {
      operation: 'consume',
      idempotencyKey: 'idem-p2',
      requestHash: HASH_4,
      canonicalRequestDigest: transP2.data.canonicalRequestDigest,
    },
  });
  assert.equal(reconBlocked.overallStatus, 'BLOCKED');
  assert.equal(reconBlocked.productionCommitmentAllowed, false);
  assert.equal(reconBlocked.productionCommitmentStatus, 'BLOCKED');
  assert.equal(reconBlocked.mutationPerformed, false);
  assert.equal(reconBlocked.stockMovementPosted, false);
  assert.equal(reconBlocked.silentRepairPerformed, false);
  assert.equal(reconBlocked.recoveryDecision.automaticRecoverySafe, false);
  assert.equal(reconBlocked.recoveryDecision.mutationPermitted, false);
  assert.ok(reconBlocked.findings.some((f) => f.code === 'ATOMIC_TRANSACTION_UNAVAILABLE'));
  assert.ok(reconBlocked.findings.some((f) => f.code === 'LEDGER_POSTING_VERIFIED'));
  assert.ok(reconBlocked.findings.some((f) => f.code === 'COORDINATION_CONSISTENT'));
  assert.ok(reconBlocked.findings.some((f) => f.code === 'IDEMPOTENCY_REPLAY_VERIFIED'));

  // Step 11: Verify StockLedgerRepository still lacks non-transactional getIdempotencyRecord blocker
  assert.equal('getIdempotencyRecord' in ledgerRepo, false);
});

test('P3.5.8 E2E: BigInt precision, post-ledger recovery without duplicate movement, ledger rejection, and unknown outcome', async () => {
  const bigQty = '9007199254740995001';
  const {
    ledgerRepo,
    batchRepo,
    reservationRepo,
    refStore,
    lifecycleService,
    stockLedgerService,
    batches,
  } = await setupIntegrationEnv(bigQty, '0', '0');

  const plan = planReservationAllocation({
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_EA,
    requestedQuantity: bigQty,
    businessDate: BUSINESS_DATE,
    availabilityBasis: 'physical_available',
    expiryTrackingRequired: true,
    candidates: [
      {
        batch: batches.batchEarly,
        balance: makeProjection(BATCH_EARLY, bigQty, '1'),
        verifiedReceiptSequence: '1',
        latestAuthoritativeBatchSequence: '1',
      },
    ],
    projectionCompleteness: COMPLETE_PROJECTION,
  });
  assert.equal(plan.status, 'allocated');
  assert.equal(plan.totalAllocatedQty, bigQty);

  const resId = asReservationId('res-e2e-big');
  const created = await reservationRepo.createCommitment({
    tenantId: TENANT_A,
    reservation: {
      identity: {
        id: resId,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        referenceType: InventoryReferenceType.Order,
        referenceId: asOrderReferenceId('ord-big'),
        referenceLineId: 'line-1',
      },
      lifecycle: {
        status: ReservationStatus.Active,
        requestedQty: bigQty,
        reservedQty: bigQty,
        consumedQty: '0',
        releasedQty: '0',
        expiresAt: null,
        version: 1,
        updatedAt: '2026-12-20T08:05:00.000Z',
        updatedBy: ACTOR,
        lastReason: 'BigInt reservation',
      },
      allocations: [
        {
          identity: {
            id: asReservationAllocationId('alloc-big-1'),
            reservationId: resId,
            tenantId: TENANT_A,
            productId: PROD_1,
            batchId: BATCH_EARLY,
            baseUnitId: UNIT_EA,
          },
          allocatedQty: bigQty,
          consumedQty: '0',
          releasedQty: '0',
          status: ReservationAllocationStatus.Active,
          version: 1,
        },
      ],
      createdAt: '2026-12-20T08:05:00.000Z',
      createdBy: ACTOR,
    },
    idempotency: {
      tenantId: TENANT_A,
      operation: 'create',
      idempotencyKey: 'create-big',
      requestHash: HASH_1,
    },
    planReference: null,
  });
  assert.equal(created.ok, true);

  // Inject post-ledger reservation store failure once, diagnose, then recover with ZERO duplicate movement
  let failOnce = true;
  const flakyLifecycle = {
    consumeReservation: async (input: Parameters<ReservationLifecycleService['consumeReservation']>[0]) => {
      if (failOnce) {
        failOnce = false;
        return {
          ok: false as const,
          status: 'repository_error' as const,
          code: 'SIMULATED_CRASH',
          message: 'Reservation persistence failed after ledger commit.',
          isInventoryLedgerPosting: false as const,
          stockMutated: false as const,
        };
      }
      return lifecycleService.consumeReservation(input);
    },
  } as unknown as ReservationLifecycleService;

  const freshTrust: ReservationProjectionTrustEvidence = {
    projectionCompleteness: COMPLETE_PROJECTION,
    batchFreshness: [
      { batchId: BATCH_EARLY, lastProcessedSequence: '1', latestAuthoritativeBatchSequence: '1' },
    ],
  };
  const coord = new ReservationLedgerCoordinator({
    stockLedgerService,
    reservationRepository: reservationRepo,
    lifecycleService: flakyLifecycle,
    batchRepository: batchRepo,
    stockLedgerRepository: ledgerRepo,
    referenceStore: refStore,
    executionStrategy: 'verified_idempotent_two_step_local_only',
  });
  const req = {
    principal: makePrincipal(),
    tenantId: TENANT_A,
    reservationId: resId,
    expectedVersion: 1,
    actorId: ACTOR,
    correlationId: 'corr-big',
    eventId: asReservationEventId('evt-big'),
    idempotencyKey: 'idem-big',
    requestHash: HASH_2,
    occurredAt: '2026-12-20T09:00:00.000Z',
    reason: 'BigInt dispatch',
    consumeQty: bigQty,
    projectionTrust: freshTrust,
  };

  const failAttempt = await coord.coordinateConsumption(req);
  assert.equal(failAttempt.ok, false);
  assert.equal(failAttempt.status, 'partial_failure_reconciliation_required');
  assert.equal(failAttempt.ledgerPosted, true);
  assert.equal(failAttempt.reservationConsumed, false);

  const diag = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: resId,
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
    ledgerLink: failAttempt.link,
  });
  assert.equal(diag.overallStatus, 'INCONSISTENT');
  assert.equal(diag.recoveryDecision.action, 'requires_manual_reconciliation');
  assert.equal(diag.recoveryDecision.automaticRecoverySafe, false);
  assert.equal(diag.stockMovementPosted, false);
  assert.equal(diag.mutationPerformed, false);

  // Retry completes reservation transition WITHOUT posting a duplicate ledger movement
  const recoverAttempt = await coord.coordinateConsumption(req);
  assert.equal(recoverAttempt.ok, true);
  assert.equal(recoverAttempt.ledgerReplayed, true);
  assert.equal(recoverAttempt.ledgerTransactionId, failAttempt.ledgerTransactionId);
  assert.equal(recoverAttempt.reservation.reservation.lifecycle.consumedQty, bigQty);
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 2);

  // Unknown posting outcome (consumed reservation reconciled with no tx ID or lookup) remains UNVERIFIABLE
  const unknownDiag = await reconcileReservationReliability({
    tenantId: TENANT_A,
    reservationId: resId,
    reservationRepository: reservationRepo,
    stockLedgerRepository: ledgerRepo,
  });
  assert.equal(unknownDiag.overallStatus, 'UNVERIFIABLE');
  assert.equal(unknownDiag.recoveryDecision.action, 'requires_authoritative_ledger_lookup');
  assert.ok(unknownDiag.findings.some((f) => f.code === 'LEDGER_POSTING_OUTCOME_UNKNOWN'));

  // Ledger rejection (unauthorized AI actor) leaves untouched reservation clean
  const resRej = asReservationId('res-e2e-rej');
  await reservationRepo.createCommitment({
    tenantId: TENANT_A,
    reservation: {
      identity: {
        id: resRej,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_EA,
        referenceType: InventoryReferenceType.Order,
        referenceId: asOrderReferenceId('ord-rej'),
        referenceLineId: 'line-1',
      },
      lifecycle: {
        status: ReservationStatus.Active,
        requestedQty: '1000',
        reservedQty: '1000',
        consumedQty: '0',
        releasedQty: '0',
        expiresAt: null,
        version: 1,
        updatedAt: '2026-12-20T08:05:00.000Z',
        updatedBy: ACTOR,
        lastReason: 'Confirmed',
      },
      allocations: [
        {
          identity: {
            id: asReservationAllocationId('alloc-rej-1'),
            reservationId: resRej,
            tenantId: TENANT_A,
            productId: PROD_1,
            batchId: BATCH_EARLY,
            baseUnitId: UNIT_EA,
          },
          allocatedQty: '1000',
          consumedQty: '0',
          releasedQty: '0',
          status: ReservationAllocationStatus.Active,
          version: 1,
        },
      ],
      createdAt: '2026-12-20T08:05:00.000Z',
      createdBy: ACTOR,
    },
    idempotency: {
      tenantId: TENANT_A,
      operation: 'create',
      idempotencyKey: 'create-rej',
      requestHash: HASH_3,
    },
    planReference: null,
  });

  const aiRejected = await coord.coordinateConsumption({
    principal: makePrincipal({ actorKind: ActorKind.AiAgent }),
    tenantId: TENANT_A,
    reservationId: resRej,
    expectedVersion: 1,
    actorId: 'ai-agent',
    correlationId: 'corr-ai-rej',
    eventId: asReservationEventId('evt-ai-rej'),
    idempotencyKey: 'idem-ai-rej',
    requestHash: HASH_4,
    occurredAt: '2026-12-20T10:00:00.000Z',
    reason: 'AI blocked',
    consumeQty: '1000',
    projectionTrust: freshTrust,
  });
  assert.equal(aiRejected.ok, false);
  assert.equal(aiRejected.status, 'unauthorized');
  assert.equal(aiRejected.ledgerPosted, false);
  assert.equal(aiRejected.reservationConsumed, false);
  assert.equal(aiRejected.stockMutated, false);
  assert.equal((await ledgerRepo.getPostedMovementsByProduct(TENANT_A, PROD_1)).length, 2);
});
