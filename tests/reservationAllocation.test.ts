import assert from 'node:assert/strict';
import test from 'node:test';

import {
  asBatchId,
  BatchLifecycleStatus,
  type BatchProjectionCompleteness,
  type ProductBatchRecord,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import {
  InventoryReferenceType,
  type InventoryTransactionId,
  type StockMovementId,
} from '../src/shared/inventory.ts';
import {
  asOrderReferenceId,
  asReservationAllocationId,
  asReservationId,
  DEFAULT_SMART_WORK_V1_POLICY_CONFIG,
  ReservationAllocationStatus,
  ReservationStatus,
  type ReservationRecord,
} from '../src/shared/inventoryReservation.ts';
import type { ActorId, TenantId } from '../src/shared/security.ts';
import {
  BATCH_PROJECTION_NAME,
  BATCH_PROJECTION_SCHEMA_VERSION,
  type ProjectedBatchBalanceRecord,
} from '../server/modules/core-distribution/inventory/batchProjectionRepository.ts';
import {
  planReservationAllocation,
  type ReservationAllocationPlanResult,
  type ReservationAllocationRequest,
  type ReservationBatchCandidate,
} from '../server/modules/core-distribution/inventory/reservationAllocation.ts';

const TENANT_A = 'tenant-a' as TenantId;
const TENANT_B = 'tenant-b' as TenantId;
const PRODUCT_1 = 'prod-milk-1' as ProductId;
const PRODUCT_2 = 'prod-milk-2' as ProductId;
const UNIT_BOX = 'unit-box' as UnitId;
const UNIT_PCS = 'unit-pcs' as UnitId;
const ACTOR_1 = 'actor-planner-1' as ActorId;

const COMPLETE_PROJECTION: BatchProjectionCompleteness = Object.freeze({
  status: 'complete',
  isComplete: true,
  unprojectedCommittedBatches: Object.freeze([]),
  missingProjectionCount: 0,
  orphanedLedgerBatchIds: Object.freeze([]),
});

function makeBatch(
  id: string,
  overrides: {
    tenantId?: TenantId;
    productId?: ProductId;
    baseUnitId?: UnitId;
    batchNumber?: string;
    expiryDate?: string | null;
    manufacturingDate?: string | null;
    status?: BatchLifecycleStatus;
  } = {},
): ProductBatchRecord {
  const tenantId = overrides.tenantId ?? TENANT_A;
  const productId = overrides.productId ?? PRODUCT_1;
  const baseUnitId = overrides.baseUnitId ?? UNIT_BOX;
  return {
    identity: {
      id: asBatchId(id),
      tenantId,
      productId,
      baseUnitId,
      batchNumber: overrides.batchNumber ?? `LOT-${id.toUpperCase()}`,
      normalizedBatchNumber: (overrides.batchNumber ?? `LOT-${id.toUpperCase()}`).trim().toUpperCase(),
      manufacturingDate: overrides.manufacturingDate ?? '2026-01-01',
      expiryDate: overrides.expiryDate === undefined ? '2027-06-01' : overrides.expiryDate,
      supplierId: null,
      supplierBatchRef: null,
    },
    lifecycle: {
      status: overrides.status ?? BatchLifecycleStatus.Active,
      statusReason: null,
      firstReceivedAt: '2026-12-01T00:00:00.000Z',
      version: 1,
      updatedAt: '2026-12-01T00:00:00.000Z',
      updatedBy: ACTOR_1,
    },
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: ACTOR_1,
  };
}

function makeBalance(
  batchId: string,
  availableQty: string,
  overrides: {
    tenantId?: TenantId;
    productId?: ProductId;
    baseUnitId?: UnitId;
    unavailableQty?: string;
    onHandQty?: string;
    lastProcessedSequence?: string | null;
    projectionSchemaVersion?: number;
  } = {},
): ProjectedBatchBalanceRecord {
  const unavail = overrides.unavailableQty ?? '0';
  const onHand =
    overrides.onHandQty ??
    (() => {
      try {
        return (BigInt(availableQty) + BigInt(unavail)).toString();
      } catch {
        return '0';
      }
    })();
  return {
    tenantId: overrides.tenantId ?? TENANT_A,
    productId: overrides.productId ?? PRODUCT_1,
    batchId: asBatchId(batchId),
    baseUnitId: overrides.baseUnitId ?? UNIT_BOX,
    availableQty,
    unavailableQty: unavail,
    onHandQty: onHand,
    projectionName: BATCH_PROJECTION_NAME,
    projectionSchemaVersion: overrides.projectionSchemaVersion ?? BATCH_PROJECTION_SCHEMA_VERSION,
    lastProcessedMovementId: 'mv-1' as StockMovementId,
    lastProcessedSequence:
      overrides.lastProcessedSequence === undefined ? '10' : overrides.lastProcessedSequence,
    lastTransactionId: 'tx-1' as InventoryTransactionId,
    processedMovementCount: 1,
    lastRebuildId: null,
    lastRebuildSourceMaxSequence: null,
    lastRepairReason: null,
    version: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
    updatedBy: ACTOR_1,
  };
}

function makeCandidate(
  id: string,
  availableQty: string,
  options: {
    expiryDate?: string | null;
    manufacturingDate?: string | null;
    lifecycleStatus?: BatchLifecycleStatus;
    receiptSeq?: string | null;
    checkpointSeq?: string | null;
    authSeq?: string | null | undefined;
    unavailableQty?: string;
    onHandQty?: string;
    tenantId?: TenantId;
    productId?: ProductId;
    baseUnitId?: UnitId;
    projectionSchemaVersion?: number;
  } = {},
): ReservationBatchCandidate {
  return {
    batch: makeBatch(id, {
      tenantId: options.tenantId,
      productId: options.productId,
      baseUnitId: options.baseUnitId,
      expiryDate: options.expiryDate,
      manufacturingDate: options.manufacturingDate,
      status: options.lifecycleStatus,
    }),
    balance: makeBalance(id, availableQty, {
      tenantId: options.tenantId,
      productId: options.productId,
      baseUnitId: options.baseUnitId,
      unavailableQty: options.unavailableQty,
      onHandQty: options.onHandQty,
      lastProcessedSequence:
        options.checkpointSeq === undefined ? '10' : options.checkpointSeq,
      projectionSchemaVersion: options.projectionSchemaVersion,
    }),
    verifiedReceiptSequence: options.receiptSeq === undefined ? '10' : options.receiptSeq,
    latestAuthoritativeBatchSequence:
      options.authSeq === undefined ? '10' : options.authSeq,
  };
}

function makeReservation(
  id: string,
  status: ReservationStatus,
  allocations: Array<{
    allocId: string;
    batchId: string;
    allocatedQty: string;
    consumedQty?: string;
    releasedQty?: string;
    allocStatus?: ReservationAllocationStatus;
    tenantId?: TenantId;
    productId?: ProductId;
    baseUnitId?: UnitId;
  }>,
  overrides: {
    tenantId?: TenantId;
    productId?: ProductId;
    baseUnitId?: UnitId;
    requestedQty?: string;
    reservedQty?: string;
    consumedQty?: string;
    releasedQty?: string;
  } = {},
): ReservationRecord {
  const tenantId = overrides.tenantId ?? TENANT_A;
  const productId = overrides.productId ?? PRODUCT_1;
  const baseUnitId = overrides.baseUnitId ?? UNIT_BOX;
  const isTerminal =
    status === ReservationStatus.Consumed ||
    status === ReservationStatus.Released ||
    status === ReservationStatus.Cancelled ||
    status === ReservationStatus.Expired;

  const allocSum = allocations.reduce((sum, a) => sum + BigInt(a.allocatedQty), 0n);
  const conSum = allocations.reduce((sum, a) => sum + BigInt(a.consumedQty ?? '0'), 0n);
  const relSum = allocations.reduce((sum, a) => sum + BigInt(a.releasedQty ?? '0'), 0n);

  return {
    identity: {
      id: asReservationId(id),
      tenantId,
      productId,
      baseUnitId,
      referenceType: InventoryReferenceType.Order,
      referenceId: asOrderReferenceId(`ord-${id}`),
      referenceLineId: 'line-1',
    },
    lifecycle: {
      status,
      requestedQty: overrides.requestedQty ?? allocSum.toString(),
      reservedQty: overrides.reservedQty ?? (allocSum - conSum - relSum).toString(),
      consumedQty: overrides.consumedQty ?? conSum.toString(),
      releasedQty: overrides.releasedQty ?? relSum.toString(),
      expiresAt: null,
      version: 1,
      updatedAt: '2026-12-10T00:00:00.000Z',
      updatedBy: ACTOR_1,
      lastReason: null,
    },
    allocations: allocations.map((a) => ({
      identity: {
        id: asReservationAllocationId(a.allocId),
        reservationId: asReservationId(id),
        tenantId: a.tenantId ?? tenantId,
        productId: a.productId ?? productId,
        batchId: asBatchId(a.batchId),
        baseUnitId: a.baseUnitId ?? baseUnitId,
      },
      allocatedQty: a.allocatedQty,
      consumedQty: a.consumedQty ?? '0',
      releasedQty: a.releasedQty ?? '0',
      status:
        a.allocStatus ??
        (isTerminal ? ReservationAllocationStatus.Closed : ReservationAllocationStatus.Active),
      version: 1,
    })),
    createdAt: '2026-12-10T00:00:00.000Z',
    createdBy: ACTOR_1,
  };
}

function makeRequest(
  overrides: Partial<ReservationAllocationRequest> = {},
): ReservationAllocationRequest {
  return {
    tenantId: TENANT_A,
    productId: PRODUCT_1,
    baseUnitId: UNIT_BOX,
    requestedQuantity: '5000',
    businessDate: '2026-12-20',
    availabilityBasis: 'physical_available',
    expiryTrackingRequired: true,
    candidates: [makeCandidate('b1', '10000', { expiryDate: '2027-06-01' })],
    projectionCompleteness: COMPLETE_PROJECTION,
    ...overrides,
  };
}

function assertNonExecutingEnvelope(result: ReservationAllocationPlanResult): void {
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.mutatedState, false);
  // Zero leaked bigint values — must serialize cleanly to JSON.
  const serialized = JSON.stringify(result);
  const parsed = JSON.parse(serialized);
  assert.equal(parsed.status, result.status);
  assert.equal(parsed.executionAuthorized, false);
  assert.equal(parsed.mutatedState, false);
}

// ---------------------------------------------------------------------------
// 1. Reservation Accounting & Basis Semantics
// ---------------------------------------------------------------------------

test('0 active reservations allocates directly from physical available stock', () => {
  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: '4000',
      candidates: [makeCandidate('b1', '10000', { expiryDate: '2027-03-01' })],
      existingReservations: [],
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'allocated');
  assert.equal(result.isCompleteAndTrustworthy, true);
  assert.equal(result.partialReservationAuthorized, false);
  assert.equal(result.totalAllocatedQty, '4000');
  assert.equal(result.remainingUnallocatedQty, '0');
  assert.equal(result.allocations.length, 1);
  assert.equal(result.allocations[0].batchId, asBatchId('b1'));
  assert.equal(result.allocations[0].availableBeforeQty, '10000');
  assert.equal(result.allocations[0].availableAfterPlannedQty, '6000');
  assert.equal(result.batchAccounting[0].physicalAvailableQty, '10000');
  assert.equal(result.batchAccounting[0].activeReservedQty, '0');
  assert.equal(result.batchAccounting[0].netReservableQty, '10000');
});

test('single and multiple active reservations on same and multiple batches aggregate accurately', () => {
  const candidates = [
    makeCandidate('b1', '10000', { expiryDate: '2027-02-01', receiptSeq: '10', checkpointSeq: '10', authSeq: '10' }),
    makeCandidate('b2', '8000', { expiryDate: '2027-04-01', receiptSeq: '20', checkpointSeq: '20', authSeq: '20' }),
  ];
  const reservations = [
    makeReservation('r1', ReservationStatus.Active, [
      { allocId: 'a1', batchId: 'b1', allocatedQty: '3000' },
    ]),
    makeReservation('r2', ReservationStatus.Active, [
      { allocId: 'a2', batchId: 'b1', allocatedQty: '4000' },
      { allocId: 'a3', batchId: 'b2', allocatedQty: '2500' },
    ]),
  ];
  // Net: b1 = 10000 - 7000 = 3000, b2 = 8000 - 2500 = 5500. Total net = 8500.
  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: '6000',
      candidates,
      existingReservations: reservations,
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'allocated');
  assert.equal(result.allocations.length, 2);
  assert.deepEqual(
    result.allocations.map((a) => ({ batchId: a.batchId, allocatedQty: a.allocatedQty })),
    [
      { batchId: asBatchId('b1'), allocatedQty: '3000' },
      { batchId: asBatchId('b2'), allocatedQty: '3000' },
    ],
  );
  assert.equal(result.batchAccounting[0].activeReservedQty, '7000');
  assert.equal(result.batchAccounting[0].netReservableQty, '3000');
  assert.equal(result.batchAccounting[1].activeReservedQty, '2500');
  assert.equal(result.batchAccounting[1].netReservableQty, '5500');
  assert.equal(result.activeReservationCount, 2);
  assert.equal(result.excludedTerminalReservationCount, 0);
});

test('terminal reservations are excluded and partially_consumed counts only remaining qty', () => {
  const candidates = [makeCandidate('b1', '10000', { expiryDate: '2027-06-01' })];
  const reservations = [
    makeReservation('r-consumed', ReservationStatus.Consumed, [
      { allocId: 'a1', batchId: 'b1', allocatedQty: '5000', consumedQty: '5000' },
    ]),
    makeReservation('r-released', ReservationStatus.Released, [
      { allocId: 'a2', batchId: 'b1', allocatedQty: '4000', releasedQty: '4000' },
    ]),
    makeReservation('r-cancelled', ReservationStatus.Cancelled, [
      { allocId: 'a3', batchId: 'b1', allocatedQty: '3000', releasedQty: '3000' },
    ]),
    makeReservation('r-expired', ReservationStatus.Expired, [
      { allocId: 'a4', batchId: 'b1', allocatedQty: '2000', releasedQty: '2000' },
    ]),
    makeReservation('r-partial', ReservationStatus.PartiallyConsumed, [
      { allocId: 'a5', batchId: 'b1', allocatedQty: '7000', consumedQty: '4000', releasedQty: '1000' },
    ]),
  ];
  // Remaining active = 7000 - 4000 - 1000 = 2000. Net = 10000 - 2000 = 8000.
  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: '8000',
      candidates,
      existingReservations: reservations,
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'allocated');
  assert.equal(result.excludedTerminalReservationCount, 4);
  assert.equal(result.activeReservationCount, 1);
  assert.equal(result.batchAccounting[0].activeReservedQty, '2000');
  assert.equal(result.batchAccounting[0].netReservableQty, '8000');
});

test('reserved === physical available yields zero remaining and insufficient_stock', () => {
  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: '1000',
      candidates: [makeCandidate('b1', '5000', { expiryDate: '2027-06-01' })],
      existingReservations: [
        makeReservation('r1', ReservationStatus.Active, [
          { allocId: 'a1', batchId: 'b1', allocatedQty: '5000' },
        ]),
      ],
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'insufficient_stock');
  assert.equal(result.isCompleteAndTrustworthy, true);
  assert.equal(result.partialReservationAuthorized, false);
  assert.equal(result.allocatableQty, '0');
  assert.equal(result.shortfallQty, '1000');
});

test('reserved > physical available fails closed as stale_or_unverifiable', () => {
  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: '1000',
      candidates: [makeCandidate('b1', '4000', { expiryDate: '2027-06-01' })],
      existingReservations: [
        makeReservation('r1', ReservationStatus.Active, [
          { allocId: 'a1', batchId: 'b1', allocatedQty: '5000' },
        ]),
      ],
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'stale_or_unverifiable');
  assert.equal(result.isCompleteAndTrustworthy, false);
  assert.ok(result.issues.some((i) => i.code === 'RESERVED_EXCEEDS_AVAILABLE'));
});

test('already_net_of_reservations does NOT double-subtract active reservations', () => {
  const result = planReservationAllocation(
    makeRequest({
      availabilityBasis: 'already_net_of_reservations',
      requestedQuantity: '5000',
      candidates: [makeCandidate('b1', '5000', { expiryDate: '2027-06-01' })],
      existingReservations: [
        makeReservation('r1', ReservationStatus.Active, [
          { allocId: 'a1', batchId: 'b1', allocatedQty: '5000' },
        ]),
      ],
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'allocated');
  assert.equal(result.totalAllocatedQty, '5000');
  assert.equal(result.batchAccounting[0].physicalAvailableQty, null);
  assert.equal(result.batchAccounting[0].upstreamAvailableQty, '5000');
  assert.equal(result.batchAccounting[0].activeReservedQty, '5000');
  assert.equal(result.batchAccounting[0].netReservableQty, '5000');
});

test('duplicate reservation IDs and duplicate allocation IDs across reservations fail invalid_input', () => {
  const dupRes = planReservationAllocation(
    makeRequest({
      existingReservations: [
        makeReservation('r-dup', ReservationStatus.Active, [
          { allocId: 'a1', batchId: 'b1', allocatedQty: '1000' },
        ]),
        makeReservation('r-dup', ReservationStatus.Active, [
          { allocId: 'a2', batchId: 'b1', allocatedQty: '1000' },
        ]),
      ],
    }),
  );
  assertNonExecutingEnvelope(dupRes);
  assert.equal(dupRes.status, 'invalid_input');
  assert.ok(dupRes.issues.some((i) => i.code === 'DUPLICATE_RESERVATION_ID'));

  const dupAlloc = planReservationAllocation(
    makeRequest({
      existingReservations: [
        makeReservation('r1', ReservationStatus.Active, [
          { allocId: 'a-shared', batchId: 'b1', allocatedQty: '1000' },
        ]),
        makeReservation('r2', ReservationStatus.Active, [
          { allocId: 'a-shared', batchId: 'b1', allocatedQty: '1000' },
        ]),
      ],
    }),
  );
  assertNonExecutingEnvelope(dupAlloc);
  assert.equal(dupAlloc.status, 'invalid_input');
  assert.ok(dupAlloc.issues.some((i) => i.code === 'DUPLICATE_ALLOCATION_ID'));
});

test('terminal reservation with lingering active allocation fails invalid_input', () => {
  const result = planReservationAllocation(
    makeRequest({
      existingReservations: [
        makeReservation('r-bad-term', ReservationStatus.Released, [
          {
            allocId: 'a1',
            batchId: 'b1',
            allocatedQty: '1000',
            allocStatus: ReservationAllocationStatus.Active,
          },
        ]),
      ],
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'invalid_input');
  assert.ok(result.issues.some((i) => i.code === 'TERMINAL_RESERVATION_HAS_ACTIVE_ALLOCATION'));
});

// ---------------------------------------------------------------------------
// 2. FEFO Authority Reuse, P7 minShelfLifeDays Boundaries & Tie-Breaking
// ---------------------------------------------------------------------------

test('reuses planFefoAllocation ordering (expiryDate -> verifiedReceiptSequence -> batchId) and exclusions', () => {
  const candidates = [
    makeCandidate('b-late', '5000', { expiryDate: '2027-08-01', receiptSeq: '1', checkpointSeq: '1', authSeq: '1' }),
    makeCandidate('b-tie-z', '2000', { expiryDate: '2027-03-01', receiptSeq: '5', checkpointSeq: '5', authSeq: '5' }),
    makeCandidate('b-tie-a', '2000', { expiryDate: '2027-03-01', receiptSeq: '5', checkpointSeq: '5', authSeq: '5' }),
    makeCandidate('b-tie-early-seq', '2000', { expiryDate: '2027-03-01', receiptSeq: '2', checkpointSeq: '2', authSeq: '2' }),
    makeCandidate('b-quar', '5000', { expiryDate: '2027-02-01', lifecycleStatus: BatchLifecycleStatus.Quarantined }),
    makeCandidate('b-block', '5000', { expiryDate: '2027-02-01', lifecycleStatus: BatchLifecycleStatus.Blocked }),
    makeCandidate('b-arch', '5000', { expiryDate: '2027-02-01', lifecycleStatus: BatchLifecycleStatus.Archived }),
    makeCandidate('b-no-exp', '5000', { expiryDate: null }),
  ];
  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: '7000',
      candidates,
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'allocated');
  assert.deepEqual(
    result.allocations.map((a) => ({ batchId: a.batchId, qty: a.allocatedQty })),
    [
      { batchId: asBatchId('b-tie-early-seq'), qty: '2000' },
      { batchId: asBatchId('b-tie-a'), qty: '2000' },
      { batchId: asBatchId('b-tie-z'), qty: '2000' },
      { batchId: asBatchId('b-late'), qty: '1000' },
    ],
  );
  assert.deepEqual(
    result.excludedBatches.map((e) => ({ id: e.batchId, reasons: e.reasons })),
    [
      { id: asBatchId('b-arch'), reasons: ['BATCH_ARCHIVED'] },
      { id: asBatchId('b-block'), reasons: ['BATCH_BLOCKED'] },
      { id: asBatchId('b-no-exp'), reasons: ['MISSING_EXPIRY_DATE'] },
      { id: asBatchId('b-quar'), reasons: ['BATCH_QUARANTINED'] },
    ],
  );
});

test('P7 minShelfLifeDays (15, 30 default, 60) enforces exact UTC cutoff via planFefoAllocation', () => {
  // businessDate = 2026-12-20
  // +15 days = 2027-01-04
  // +30 days = 2027-01-19
  // +60 days = 2027-02-18
  const candidates = [
    makeCandidate('b-29d', '3000', { expiryDate: '2027-01-18' }),
    makeCandidate('b-30d', '3000', { expiryDate: '2027-01-19' }),
    makeCandidate('b-59d', '3000', { expiryDate: '2027-02-17' }),
    makeCandidate('b-60d', '3000', { expiryDate: '2027-02-18' }),
  ];

  // Default 30 days: b-29d excluded, b-30d eligible
  const defaultRes = planReservationAllocation(
    makeRequest({ requestedQuantity: '3000', businessDate: '2026-12-20', candidates }),
  );
  assert.equal(defaultRes.status, 'allocated');
  assert.equal(defaultRes.effectiveExpiryCutoffDate, '2027-01-19');
  assert.equal(defaultRes.policyConfig?.minShelfLifeDays, 30);
  assert.equal(defaultRes.allocations[0].batchId, asBatchId('b-30d'));
  assert.ok(
    defaultRes.excludedBatches.some(
      (e) => e.batchId === asBatchId('b-29d') && e.reasons.includes('BATCH_EXPIRED'),
    ),
  );

  // 15 days: b-29d IS eligible
  const fifteenRes = planReservationAllocation(
    makeRequest({
      requestedQuantity: '3000',
      businessDate: '2026-12-20',
      policyConfig: { minShelfLifeDays: 15 },
      candidates,
    }),
  );
  assert.equal(fifteenRes.status, 'allocated');
  assert.equal(fifteenRes.effectiveExpiryCutoffDate, '2027-01-04');
  assert.equal(fifteenRes.allocations[0].batchId, asBatchId('b-29d'));

  // 60 days: only b-60d eligible
  const sixtyRes = planReservationAllocation(
    makeRequest({
      requestedQuantity: '3000',
      businessDate: '2026-12-20',
      policyConfig: { minShelfLifeDays: 60 },
      candidates,
    }),
  );
  assert.equal(sixtyRes.status, 'allocated');
  assert.equal(sixtyRes.effectiveExpiryCutoffDate, '2027-02-18');
  assert.equal(sixtyRes.allocations[0].batchId, asBatchId('b-60d'));
  assert.equal(sixtyRes.excludedBatches.length, 3);
});

test('leap-year shelf-life cutoff uses pure Gregorian UTC math', () => {
  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: '1000',
      businessDate: '2024-02-15',
      policyConfig: { minShelfLifeDays: 15 },
      candidates: [
        makeCandidate('b-feb29', '1000', { manufacturingDate: '2024-01-01', expiryDate: '2024-02-29' }),
        makeCandidate('b-mar01', '1000', { manufacturingDate: '2024-01-01', expiryDate: '2024-03-01' }),
      ],
    }),
  );
  assert.equal(result.status, 'allocated');
  assert.equal(result.effectiveExpiryCutoffDate, '2024-03-01');
  assert.equal(result.allocations[0].batchId, asBatchId('b-mar01'));
  assert.ok(result.excludedBatches.some((e) => e.batchId === asBatchId('b-feb29')));
});

test('insufficient eligible stock returns exact shortfall and never authorizes partial reservation', () => {
  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: '9000',
      policyConfig: { partialReservationAllowed: true },
      candidates: [
        makeCandidate('b1', '4000', { expiryDate: '2027-06-01' }),
        makeCandidate('b2', '3000', { expiryDate: '2027-01-01' }), // < 30 days
      ],
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'insufficient_stock');
  assert.equal(result.isCompleteAndTrustworthy, true);
  assert.equal(result.partialReservationAuthorized, false);
  assert.equal(result.allocatableQty, '4000');
  assert.equal(result.shortfallQty, '5000');
});

// ---------------------------------------------------------------------------
// 3. Trust Boundaries: Completeness, Freshness, Ownership & Policy Gates
// ---------------------------------------------------------------------------

test('incomplete or unverified projection fails closed as incomplete_projection', () => {
  const incomplete: BatchProjectionCompleteness = {
    status: 'incomplete_missing_projection',
    isComplete: false,
    unprojectedCommittedBatches: [
      {
        batchId: asBatchId('b-missing'),
        batchNumber: 'LOT-MISS',
        committedLegCount: 1,
        latestCommittedSequence: '12',
      },
    ],
    missingProjectionCount: 1,
    orphanedLedgerBatchIds: [],
  };
  const r1 = planReservationAllocation(makeRequest({ projectionCompleteness: incomplete }));
  assertNonExecutingEnvelope(r1);
  assert.equal(r1.status, 'incomplete_projection');
  assert.equal(r1.isCompleteAndTrustworthy, false);

  const unverified: BatchProjectionCompleteness = {
    status: 'unverified',
    isComplete: false,
    unprojectedCommittedBatches: [],
    missingProjectionCount: 0,
    orphanedLedgerBatchIds: [],
  };
  const r2 = planReservationAllocation(makeRequest({ projectionCompleteness: unverified }));
  assertNonExecutingEnvelope(r2);
  assert.equal(r2.status, 'incomplete_projection');
});

test('per-batch freshness check flags lagging, ahead, missing checkpoint, and unverifiable sequence', () => {
  const lagging = planReservationAllocation(
    makeRequest({ candidates: [makeCandidate('b1', '10000', { checkpointSeq: '9', authSeq: '10' })] }),
  );
  assert.equal(lagging.status, 'stale_or_unverifiable');
  assert.ok(lagging.issues.some((i) => i.code === 'STALE_PROJECTION_SEQUENCE'));

  const ahead = planReservationAllocation(
    makeRequest({ candidates: [makeCandidate('b1', '10000', { checkpointSeq: '11', authSeq: '10' })] }),
  );
  assert.equal(ahead.status, 'stale_or_unverifiable');
  assert.ok(ahead.issues.some((i) => i.code === 'STALE_PROJECTION_SEQUENCE'));

  const missingCheckpoint = planReservationAllocation(
    makeRequest({ candidates: [makeCandidate('b1', '10000', { checkpointSeq: null, authSeq: '10' })] }),
  );
  assert.equal(missingCheckpoint.status, 'stale_or_unverifiable');
  assert.ok(missingCheckpoint.issues.some((i) => i.code === 'MISSING_PROJECTION_CHECKPOINT'));

  const missingAuthSeq = planReservationAllocation(
    makeRequest({ candidates: [makeCandidate('b1', '10000', { checkpointSeq: '10', authSeq: null })] }),
  );
  assert.equal(missingAuthSeq.status, 'stale_or_unverifiable');
  assert.ok(missingAuthSeq.issues.some((i) => i.code === 'UNVERIFIABLE_BATCH_SEQUENCE'));

  // Sibling batch with higher sequence must NOT mark caught-up sibling stale (P3.4-I4 M01).
  const siblings = planReservationAllocation(
    makeRequest({
      requestedQuantity: '5000',
      candidates: [
        makeCandidate('b1', '5000', { expiryDate: '2027-03-01', receiptSeq: '5', checkpointSeq: '5', authSeq: '5' }),
        makeCandidate('b2', '5000', { expiryDate: '2027-04-01', receiptSeq: '12', checkpointSeq: '12', authSeq: '12' }),
      ],
    }),
  );
  assert.equal(siblings.status, 'allocated');
});

test('contradictory onHandQty and schema version mismatch fail stale_or_unverifiable', () => {
  const badOnHand = planReservationAllocation(
    makeRequest({
      candidates: [makeCandidate('b1', '10000', { unavailableQty: '500', onHandQty: '9999' })],
    }),
  );
  assert.equal(badOnHand.status, 'stale_or_unverifiable');
  assert.ok(badOnHand.issues.some((i) => i.code === 'CONTRADICTORY_PROJECTION_BALANCE'));

  const badSchema = planReservationAllocation(
    makeRequest({
      candidates: [makeCandidate('b1', '10000', { projectionSchemaVersion: 99 })],
    }),
  );
  assert.equal(badSchema.status, 'stale_or_unverifiable');
  assert.ok(badSchema.issues.some((i) => i.code === 'PROJECTION_SCHEMA_MISMATCH'));
});

test('missing batch referenced by active reservation or expectedBatchIds fails ownership_mismatch', () => {
  const missingForRes = planReservationAllocation(
    makeRequest({
      candidates: [makeCandidate('b1', '10000')],
      existingReservations: [
        makeReservation('r1', ReservationStatus.Active, [
          { allocId: 'a1', batchId: 'b-missing', allocatedQty: '1000' },
        ]),
      ],
    }),
  );
  assertNonExecutingEnvelope(missingForRes);
  assert.equal(missingForRes.status, 'ownership_mismatch');
  assert.ok(missingForRes.issues.some((i) => i.code === 'MISSING_BATCH_FOR_RESERVATION'));

  const missingExpected = planReservationAllocation(
    makeRequest({
      candidates: [makeCandidate('b1', '10000')],
      expectedBatchIds: [asBatchId('b1'), asBatchId('b-expected-missing')],
    }),
  );
  assert.equal(missingExpected.status, 'ownership_mismatch');
  assert.ok(missingExpected.issues.some((i) => i.code === 'MISSING_EXPECTED_BATCH'));
});

test('tenant, product, and baseUnit mismatches fail ownership_mismatch', () => {
  assert.equal(
    planReservationAllocation(
      makeRequest({ candidates: [makeCandidate('b1', '10000', { tenantId: TENANT_B })] }),
    ).status,
    'ownership_mismatch',
  );
  assert.equal(
    planReservationAllocation(
      makeRequest({ candidates: [makeCandidate('b1', '10000', { productId: PRODUCT_2 })] }),
    ).status,
    'ownership_mismatch',
  );
  assert.equal(
    planReservationAllocation(
      makeRequest({ candidates: [makeCandidate('b1', '10000', { baseUnitId: UNIT_PCS })] }),
    ).status,
    'ownership_mismatch',
  );
  assert.equal(
    planReservationAllocation(
      makeRequest({
        existingReservations: [
          makeReservation(
            'r-cross-tenant',
            ReservationStatus.Active,
            [{ allocId: 'a1', batchId: 'b1', allocatedQty: '1000', tenantId: TENANT_B }],
            { tenantId: TENANT_B },
          ),
        ],
      }),
    ).status,
    'ownership_mismatch',
  );
});

test('policy config rejects floats/invalid days and blocks locked policy override attempts', () => {
  const floatDays = planReservationAllocation(
    makeRequest({ policyConfig: { minShelfLifeDays: 30.5 } }),
  );
  assert.equal(floatDays.status, 'invalid_input');

  const unapprovedDays = planReservationAllocation(
    makeRequest({ policyConfig: { minShelfLifeDays: 45 } }),
  );
  assert.equal(unapprovedDays.status, 'invalid_input');

  const overrideCfg = planReservationAllocation(
    makeRequest({ policyConfig: { expiryBoundaryPolicy: 'on_or_after' } }),
  );
  assertNonExecutingEnvelope(overrideCfg);
  assert.equal(overrideCfg.status, 'policy_blocked');
  assert.ok(overrideCfg.issues.some((i) => i.code === 'POLICY_OVERRIDE_FORBIDDEN'));

  const topLevelOverride = planReservationAllocation(
    makeRequest({
      ...({ approvedPolicies: ['ALL'] } as Record<string, unknown>),
    }),
  );
  assertNonExecutingEnvelope(topLevelOverride);
  assert.equal(topLevelOverride.status, 'policy_blocked');
  assert.ok(topLevelOverride.issues.some((i) => i.code === 'POLICY_OVERRIDE_FORBIDDEN'));

  assert.equal(DEFAULT_SMART_WORK_V1_POLICY_CONFIG.minShelfLifeDays, 30);
});

// ---------------------------------------------------------------------------
// 4. Exact BigInt Precision, Determinism & Immutability
// ---------------------------------------------------------------------------

test('exact BigInt math handles values > Number.MAX_SAFE_INTEGER with zero precision loss', () => {
  const bigAvail = '9007199254740995000'; // > Number.MAX_SAFE_INTEGER
  const bigReserved = '1000000000000000001';
  const bigRequest = '8007199254740994999'; // exact net remaining

  const result = planReservationAllocation(
    makeRequest({
      requestedQuantity: bigRequest,
      candidates: [makeCandidate('b-big', bigAvail, { expiryDate: '2027-06-01' })],
      existingReservations: [
        makeReservation('r-big', ReservationStatus.Active, [
          { allocId: 'a-big', batchId: 'b-big', allocatedQty: bigReserved },
        ]),
      ],
    }),
  );
  assertNonExecutingEnvelope(result);
  assert.equal(result.status, 'allocated');
  assert.equal(result.batchAccounting[0].netReservableQty, bigRequest);
  assert.equal(result.totalAllocatedQty, bigRequest);
  assert.equal(result.allocations[0].availableAfterPlannedQty, '0');
});

test('inputs are never mutated and repeated runs produce byte-identical output', () => {
  const request = makeRequest({
    requestedQuantity: '7000',
    candidates: [
      makeCandidate('b2', '6000', { expiryDate: '2027-05-01', receiptSeq: '2', checkpointSeq: '2', authSeq: '2' }),
      makeCandidate('b1', '5000', { expiryDate: '2027-03-01', receiptSeq: '1', checkpointSeq: '1', authSeq: '1' }),
    ],
    existingReservations: [
      makeReservation('r1', ReservationStatus.Active, [
        { allocId: 'a1', batchId: 'b1', allocatedQty: '2000' },
      ]),
    ],
  });
  const snapshotBefore = JSON.stringify(request);

  const run1 = planReservationAllocation(request);
  const run2 = planReservationAllocation(request);

  assert.equal(JSON.stringify(request), snapshotBefore);
  assert.equal(JSON.stringify(run1), JSON.stringify(run2));
  assertNonExecutingEnvelope(run1);
});

test('invalid quantities and malformed dates fail invalid_input', () => {
  assert.equal(planReservationAllocation(makeRequest({ requestedQuantity: '0' })).status, 'invalid_input');
  assert.equal(planReservationAllocation(makeRequest({ requestedQuantity: '-5' })).status, 'invalid_input');
  assert.equal(planReservationAllocation(makeRequest({ requestedQuantity: '1.5' })).status, 'invalid_input');
  assert.equal(planReservationAllocation(makeRequest({ businessDate: '2026-02-30' })).status, 'invalid_input');
  assert.equal(
    planReservationAllocation(
      makeRequest({ availabilityBasis: 'guess' as unknown as 'physical_available' }),
    ).status,
    'invalid_input',
  );
  assert.equal(
    planReservationAllocation(
      makeRequest({ businessDate: undefined, businessTime: undefined }),
    ).status,
    'invalid_input',
  );
});
