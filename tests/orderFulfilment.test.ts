/**
 * Adversarial Contract & Controlled Boundary Tests for
 * `server/sales/orderFulfilment.ts` (P6.12).
 *
 * IMPORTANT: These tests verify pure deterministic fulfilment eligibility,
 * FEFO batch allocation planning, picking-list generation, reservation
 * reference validation, snapshot integrity/conservation verification, and
 * fail-closed execution boundaries ONLY. Controlled test doubles are NOT
 * live PostgreSQL ACID tests, post ZERO stock movements, and consume ZERO
 * P3.5 reservations.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  ExpiryClassification,
  type BatchId,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  ReservationStatus,
  type ReservationId,
} from '../src/shared/inventoryReservation.ts';
import {
  SALES_PROVISIONAL_PERMISSIONS,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOrderStatus,
} from '../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';
import {
  TransactionalUnitOfWork,
  createBlockedPostgresUnitOfWork,
  type UnitOfWorkConnection,
  type UnitOfWorkDriverAdapter,
  type UnitOfWorkQueryResult,
} from '../server/db/unitOfWork.ts';
import {
  ORDER_FULFILMENT_VERSION,
  SalesOrderFulfilmentCoordinator,
  planOrderFulfilmentAndPicking,
  verifyFulfilmentPlanSnapshot,
  type FulfilmentBatchStockInput,
  type FulfilmentExecutionPorts,
  type FulfilmentExpiryPolicyInput,
  type FulfilmentOrderLineInput,
  type FulfilmentPlanningRequest,
  type FulfilmentReservationEvidenceInput,
  type ImmutableFulfilmentPlanSnapshot,
} from '../server/sales/orderFulfilment.ts';

const TENANT = 'tenant-alpha';
const OTHER_TENANT = 'tenant-beta';
const WH_1 = 'wh-main' as WarehouseId;
const WH_2 = 'wh-other' as WarehouseId;
const PROD_1 = 'prod-rice' as ProductId;
const PROD_2 = 'prod-sugar' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const UNIT_BOX = 'unit-box' as UnitId;
const ORDER_1 = 'so-1001' as SalesOrderId;
const ORDER_2 = 'so-2002' as SalesOrderId;
const LINE_1 = 'sol-01' as SalesOrderLineId;
const LINE_2 = 'sol-02' as SalesOrderLineId;
const RES_1 = 'res-01' as ReservationId;
const RES_2 = 'res-02' as ReservationId;
const BATCH_A = 'BATCH-A' as BatchId;
const BATCH_B = 'BATCH-B' as BatchId;
const BATCH_C = 'BATCH-C' as BatchId;
const BATCH_EXP = 'BATCH-EXP' as BatchId;
const BATCH_NEAR = 'BATCH-NEAR' as BatchId;
const BATCH_QUAR = 'BATCH-QUAR' as BatchId;
const BATCH_NODATE = 'BATCH-NODATE' as BatchId;

const EVAL_ISO = '2026-06-15T12:00:00Z';
const CAPTURED_ISO = '2026-06-15T11:58:00Z';
const FUTURE_ISO = '2026-06-15T12:05:00Z';
const STALE_ISO = '2026-06-15T11:40:00Z';
const RES_EXPIRES_FUTURE = '2026-06-16T12:00:00Z';
const RES_EXPIRES_PAST = '2026-06-15T11:59:59Z';

const PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'user-dispatch-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT,
  roleIds: ['warehouse_ops'],
  permissions: [SALES_PROVISIONAL_PERMISSIONS.DISPATCH_EXECUTE],
});

const TENANT_CTX: TenantContext = Object.freeze({
  tenantId: TENANT,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_GRANT: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: TENANT,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

const DEFAULT_EXPIRY_POLICY: FulfilmentExpiryPolicyInput = Object.freeze({
  businessDate: '2026-06-15',
  boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
  nearExpiryThresholdDays: 30,
  allowNearExpiryAllocation: false,
  requireExpiryDate: true,
});

function makeLine(overrides: Partial<FulfilmentOrderLineInput> = {}): FulfilmentOrderLineInput {
  return {
    salesOrderLineId: LINE_1,
    tenantId: TENANT,
    warehouseId: WH_1,
    productId: PROD_1,
    baseUnitId: UNIT_KG,
    orderedQty: 10_000n, // 10.000 kg (QUANTITY_SCALE = 1000)
    alreadyDispatchedQty: 0n,
    cancelledQty: 0n,
    reservationId: RES_1,
    ...overrides,
  };
}

function makeRes(
  overrides: Partial<FulfilmentReservationEvidenceInput> = {},
): FulfilmentReservationEvidenceInput {
  return {
    reservationId: RES_1,
    tenantId: TENANT,
    warehouseId: WH_1,
    salesOrderId: ORDER_1,
    salesOrderLineId: LINE_1,
    productId: PROD_1,
    baseUnitId: UNIT_KG,
    status: ReservationStatus.Active,
    version: 1,
    remainingQty: 10_000n,
    expiresAtIso: RES_EXPIRES_FUTURE,
    ...overrides,
  };
}

function makeBatch(overrides: Partial<FulfilmentBatchStockInput> = {}): FulfilmentBatchStockInput {
  return {
    batchId: BATCH_A,
    tenantId: TENANT,
    warehouseId: WH_1,
    productId: PROD_1,
    baseUnitId: UNIT_KG,
    lifecycleStatus: BatchLifecycleStatus.Active,
    expiryDate: '2026-09-01',
    lotReference: 'LOT-001',
    availableQty: 10_000n,
    ...overrides,
  };
}

function makeRequest(overrides: Partial<FulfilmentPlanningRequest> = {}): FulfilmentPlanningRequest {
  return {
    planId: 'plan-001',
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: 'confirmed',
    partyLifecycleStatus: 'active',
    customerLifecycleStatus: 'active',
    fulfilmentWarehouseId: WH_1,
    evaluatedAtIso: EVAL_ISO,
    maxInventoryAgeSeconds: 300,
    allowPartialAllocation: false,
    expiryPolicy: DEFAULT_EXPIRY_POLICY,
    lines: [makeLine()],
    reservations: [makeRes()],
    inventorySnapshot: {
      snapshotId: 'inv-snap-1',
      tenantId: TENANT,
      warehouseId: WH_1,
      capturedAtIso: CAPTURED_ISO,
      isProjectionComplete: true,
      batches: [makeBatch()],
    },
    ...overrides,
  };
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function createControlledTestUow(): TransactionalUnitOfWork {
  const adapter: UnitOfWorkDriverAdapter = {
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection(): Promise<UnitOfWorkConnection> {
      return {
        connectionId: 'fulfil-test-conn',
        async begin() {},
        async setLocalTenantId() {},
        async acquireLocks() {},
        async query<TRow>(): Promise<UnitOfWorkQueryResult<TRow>> {
          return { rows: [], rowCount: 0 };
        },
        async commit() {},
        async rollback() {},
        async release() {},
      };
    },
  };
  return new TransactionalUnitOfWork(adapter);
}

const ALL_BOUND_PORTS: FulfilmentExecutionPorts = Object.freeze({
  stockLedger: { supportsSharedUnitOfWorkTx: true },
  reservation: { supportsSharedUnitOfWorkTx: true },
  salesOrder: { supportsSharedUnitOfWorkTx: true },
  idempotency: { supportsSharedUnitOfWorkTx: true },
  auditOutbox: { supportsSharedUnitOfWorkTx: true },
});

const UNBOUND_PORTS: FulfilmentExecutionPorts = Object.freeze({
  stockLedger: { supportsSharedUnitOfWorkTx: false },
  reservation: { supportsSharedUnitOfWorkTx: false },
  salesOrder: { supportsSharedUnitOfWorkTx: true },
  idempotency: { supportsSharedUnitOfWorkTx: true },
  auditOutbox: { supportsSharedUnitOfWorkTx: true },
});

// ---------------------------------------------------------------------------
// P6.12-01: Eligibility (order status & party/customer lifecycle)
// ---------------------------------------------------------------------------
test('P6.12-01: rejects ineligible order statuses and non-active party/customer lifecycles', () => {
  const disallowedStatuses: SalesOrderStatus[] = [
    'draft',
    'booked',
    'pending_approval',
    'fulfilled',
    'cancelled',
  ];
  for (const status of disallowedStatuses) {
    const res = planOrderFulfilmentAndPicking(makeRequest({ orderStatus: status }));
    assert.equal(res.ok, false);
    assert.equal(res.status, 'REJECTED');
    assert.equal(res.diagnostics[0]?.code, 'ORDER_NOT_ELIGIBLE');
    assert.equal(res.isStockMovementPosted, false);
    assert.equal(res.isReservationConsumed, false);
  }

  // Allowed: 'confirmed' and 'partially_fulfilled'
  const confirmed = planOrderFulfilmentAndPicking(makeRequest({ orderStatus: 'confirmed' }));
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.status, 'FULL_ALLOCATION_PLANNED');

  const partialOrder = planOrderFulfilmentAndPicking(
    makeRequest({
      orderStatus: 'partially_fulfilled',
      lines: [makeLine({ orderedQty: 10_000n, alreadyDispatchedQty: 4_000n })],
      reservations: [makeRes({ remainingQty: 6_000n })],
    }),
  );
  assert.equal(partialOrder.ok, true);
  assert.equal(partialOrder.linePlans[0]?.remainingOrderQty, 6_000n);
  assert.equal(partialOrder.linePlans[0]?.plannedAllocatedQty, 6_000n);

  // Non-active party / customer rejected
  const heldParty = planOrderFulfilmentAndPicking(
    makeRequest({ partyLifecycleStatus: 'restricted_hold' }),
  );
  assert.equal(heldParty.ok, false);
  assert.equal(heldParty.diagnostics[0]?.code, 'CUSTOMER_NOT_ELIGIBLE');

  const blockedCustomer = planOrderFulfilmentAndPicking(
    makeRequest({ customerLifecycleStatus: 'blocked' }),
  );
  assert.equal(blockedCustomer.ok, false);
  assert.equal(blockedCustomer.diagnostics[0]?.code, 'CUSTOMER_NOT_ELIGIBLE');
});

// ---------------------------------------------------------------------------
// P6.12-02: Cross-tenant and cross-warehouse substitution rejection
// ---------------------------------------------------------------------------
test('P6.12-02: rejects cross-tenant and cross-warehouse substitutions across all evidence', () => {
  const crossTenantSnap = planOrderFulfilmentAndPicking(
    makeRequest({
      inventorySnapshot: {
        snapshotId: 'inv-snap-x',
        tenantId: OTHER_TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch()],
      },
    }),
  );
  assert.equal(crossTenantSnap.ok, false);
  assert.equal(crossTenantSnap.diagnostics[0]?.code, 'TENANT_MISMATCH');

  const crossWhSnap = planOrderFulfilmentAndPicking(
    makeRequest({
      inventorySnapshot: {
        snapshotId: 'inv-snap-w',
        tenantId: TENANT,
        warehouseId: WH_2,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ warehouseId: WH_2 })],
      },
    }),
  );
  assert.equal(crossWhSnap.ok, false);
  assert.equal(crossWhSnap.diagnostics[0]?.code, 'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN');

  const crossTenantLine = planOrderFulfilmentAndPicking(
    makeRequest({ lines: [makeLine({ tenantId: OTHER_TENANT })] }),
  );
  assert.equal(crossTenantLine.ok, false);
  assert.equal(crossTenantLine.diagnostics[0]?.code, 'TENANT_MISMATCH');

  const crossWhLine = planOrderFulfilmentAndPicking(
    makeRequest({ lines: [makeLine({ warehouseId: WH_2 })] }),
  );
  assert.equal(crossWhLine.ok, false);
  assert.equal(crossWhLine.diagnostics[0]?.code, 'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN');

  const crossTenantBatch = planOrderFulfilmentAndPicking(
    makeRequest({
      inventorySnapshot: {
        snapshotId: 'inv-snap-b',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ tenantId: OTHER_TENANT })],
      },
    }),
  );
  assert.equal(crossTenantBatch.ok, false);
  assert.equal(crossTenantBatch.diagnostics[0]?.code, 'TENANT_MISMATCH');

  const crossWhBatch = planOrderFulfilmentAndPicking(
    makeRequest({
      inventorySnapshot: {
        snapshotId: 'inv-snap-bw',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ warehouseId: WH_2 })],
      },
    }),
  );
  assert.equal(crossWhBatch.ok, false);
  assert.equal(crossWhBatch.diagnostics[0]?.code, 'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN');

  const crossTenantRes = planOrderFulfilmentAndPicking(
    makeRequest({ reservations: [makeRes({ tenantId: OTHER_TENANT })] }),
  );
  assert.equal(crossTenantRes.ok, false);
  assert.equal(crossTenantRes.diagnostics[0]?.code, 'TENANT_MISMATCH');
});

// ---------------------------------------------------------------------------
// P6.12-03: Exact BigInt allocation & multi-line shared-pool conservation
// ---------------------------------------------------------------------------
test('P6.12-03: enforces exact BigInt allocation and prevents multi-line shared-pool over-allocation', () => {
  // Single batch with 10.500 kg shared between two lines requesting 6.250 kg and 6.250 kg
  const res = planOrderFulfilmentAndPicking(
    makeRequest({
      allowPartialAllocation: true,
      lines: [
        makeLine({ salesOrderLineId: LINE_2, reservationId: RES_2, orderedQty: 6_250n }),
        makeLine({ salesOrderLineId: LINE_1, reservationId: RES_1, orderedQty: 6_250n }),
      ],
      reservations: [
        makeRes({ reservationId: RES_1, salesOrderLineId: LINE_1, remainingQty: 6_250n }),
        makeRes({ reservationId: RES_2, salesOrderLineId: LINE_2, remainingQty: 6_250n }),
      ],
      inventorySnapshot: {
        snapshotId: 'inv-snap-pool',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ batchId: BATCH_A, availableQty: 10_500n })],
      },
    }),
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 'PARTIAL_ALLOCATION_PLANNED');
  assert.equal(res.linePlans[0]?.salesOrderLineId, LINE_1);
  assert.equal(res.linePlans[0]?.plannedAllocatedQty, 6_250n);
  assert.equal(res.linePlans[0]?.shortageQty, 0n);
  assert.equal(res.linePlans[0]?.status, 'FULLY_ALLOCATED');

  assert.equal(res.linePlans[1]?.salesOrderLineId, LINE_2);
  assert.equal(res.linePlans[1]?.plannedAllocatedQty, 4_250n);
  assert.equal(res.linePlans[1]?.shortageQty, 2_000n);
  assert.equal(res.linePlans[1]?.status, 'PARTIALLY_ALLOCATED');

  const totalPicked = res.pickingList.reduce((acc, p) => acc + p.pickQty, 0n);
  assert.equal(totalPicked, 10_500n);
  assert.equal(verifyFulfilmentPlanSnapshot(res.snapshot).valid, true);
});

// ---------------------------------------------------------------------------
// P6.12-04: Duplicate lines, duplicate batches, product/unit mismatch
// ---------------------------------------------------------------------------
test('P6.12-04: rejects duplicate order lines, duplicate batches, and product/unit mismatches', () => {
  const dupLines = planOrderFulfilmentAndPicking(
    makeRequest({
      lines: [makeLine({ salesOrderLineId: LINE_1 }), makeLine({ salesOrderLineId: LINE_1 })],
    }),
  );
  assert.equal(dupLines.ok, false);
  assert.equal(dupLines.diagnostics[0]?.code, 'DUPLICATE_ORDER_LINE');

  const dupBatches = planOrderFulfilmentAndPicking(
    makeRequest({
      inventorySnapshot: {
        snapshotId: 'inv-dup-b',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ batchId: BATCH_A }), makeBatch({ batchId: BATCH_A })],
      },
    }),
  );
  assert.equal(dupBatches.ok, false);
  assert.equal(dupBatches.diagnostics[0]?.code, 'DUPLICATE_BATCH_INPUT');

  const prodMismatch = planOrderFulfilmentAndPicking(
    makeRequest({ reservations: [makeRes({ productId: PROD_2 })] }),
  );
  assert.equal(prodMismatch.ok, false);
  assert.equal(prodMismatch.status, 'NOT_READY_SHORTAGE_OR_BLOCKED');
  assert.ok(prodMismatch.linePlans[0]?.exceptionCodes.includes('PRODUCT_OR_UNIT_MISMATCH'));
  assert.equal(prodMismatch.pickingList.length, 0);

  const unitMismatch = planOrderFulfilmentAndPicking(
    makeRequest({ reservations: [makeRes({ baseUnitId: UNIT_BOX })] }),
  );
  assert.equal(unitMismatch.ok, false);
  assert.ok(unitMismatch.linePlans[0]?.exceptionCodes.includes('PRODUCT_OR_UNIT_MISMATCH'));
  assert.equal(unitMismatch.pickingList.length, 0);
});

// ---------------------------------------------------------------------------
// P6.12-05: FEFO ordering, tie-break, lifecycle/expiry exclusions, missing expiry
// ---------------------------------------------------------------------------
test('P6.12-05: applies FEFO ordering, UTF-16 tie-break, exclusions, and missing-expiry rules', () => {
  const res = planOrderFulfilmentAndPicking(
    makeRequest({
      expiryPolicy: { ...DEFAULT_EXPIRY_POLICY, requireExpiryDate: false },
      lines: [makeLine({ orderedQty: 12_000n })],
      reservations: [makeRes({ remainingQty: 12_000n })],
      inventorySnapshot: {
        snapshotId: 'inv-fefo',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [
          makeBatch({ batchId: BATCH_NODATE, expiryDate: null, availableQty: 5_000n }),
          makeBatch({ batchId: BATCH_C, expiryDate: '2026-10-01', availableQty: 4_000n }),
          makeBatch({ batchId: BATCH_B, expiryDate: '2026-08-01', availableQty: 3_000n }),
          makeBatch({ batchId: BATCH_A, expiryDate: '2026-08-01', availableQty: 4_000n }),
          makeBatch({ batchId: BATCH_EXP, expiryDate: '2026-06-15', availableQty: 9_000n }),
          makeBatch({ batchId: BATCH_NEAR, expiryDate: '2026-07-01', availableQty: 9_000n }),
          makeBatch({
            batchId: BATCH_QUAR,
            expiryDate: '2026-07-20',
            lifecycleStatus: BatchLifecycleStatus.Quarantined,
            availableQty: 9_000n,
          }),
        ],
      },
    }),
  );

  assert.equal(res.ok, true);
  // Pick order: BATCH-A (2026-08-01, 4k) -> BATCH-B (2026-08-01, 3k) -> BATCH-C (2026-10-01, 4k) -> BATCH-NODATE (null, 1k)
  assert.deepEqual(
    res.pickingList.map((p) => ({
      batchId: p.batchId,
      qty: p.pickQty,
      trace: p.lotTraceStatus,
    })),
    [
      { batchId: BATCH_A, qty: 4_000n, trace: 'verified_expiry' },
      { batchId: BATCH_B, qty: 3_000n, trace: 'verified_expiry' },
      { batchId: BATCH_C, qty: 4_000n, trace: 'verified_expiry' },
      { batchId: BATCH_NODATE, qty: 1_000n, trace: 'verified_no_expiry_date' },
    ],
  );
  // Verify missing expiry date is never invented
  assert.equal(res.pickingList[3]?.expiryDate, null);
  assert.equal(res.pickingList[3]?.expiryClassification, ExpiryClassification.NoExpiry);

  const codes = new Set(res.diagnostics.map((d) => d.code));
  assert.ok(codes.has('BATCH_EXPIRED_EXCLUDED'));
  assert.ok(codes.has('BATCH_NEAR_EXPIRY_EXCLUDED'));
  assert.ok(codes.has('BATCH_LIFECYCLE_EXCLUDED'));
  assert.ok(codes.has('MISSING_EXPIRY_EVIDENCE'));

  // requireExpiryDate: true excludes undated batch
  const strictNoDate = planOrderFulfilmentAndPicking(
    makeRequest({
      expiryPolicy: { ...DEFAULT_EXPIRY_POLICY, requireExpiryDate: true },
      allowPartialAllocation: true,
      inventorySnapshot: {
        snapshotId: 'inv-nodate-strict',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ batchId: BATCH_NODATE, expiryDate: null, availableQty: 10_000n })],
      },
    }),
  );
  assert.equal(strictNoDate.pickingList.length, 0);
  assert.equal(strictNoDate.linePlans[0]?.shortageQty, 10_000n);
  assert.ok(strictNoDate.diagnostics.some((d) => d.code === 'MISSING_EXPIRY_EVIDENCE'));

  // Dated batch without expiryPolicy is rejected
  const missingPolicy = planOrderFulfilmentAndPicking(makeRequest({ expiryPolicy: null }));
  assert.equal(missingPolicy.ok, false);
  assert.equal(missingPolicy.diagnostics[0]?.code, 'EXPIRY_POLICY_REQUIRED');

  // allowNearExpiryAllocation: null holds near-expiry batch for review
  const holdNear = planOrderFulfilmentAndPicking(
    makeRequest({
      expiryPolicy: { ...DEFAULT_EXPIRY_POLICY, allowNearExpiryAllocation: null },
      allowPartialAllocation: true,
      inventorySnapshot: {
        snapshotId: 'inv-near-hold',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ batchId: BATCH_NEAR, expiryDate: '2026-07-01', availableQty: 10_000n })],
      },
    }),
  );
  assert.equal(holdNear.pickingList.length, 0);
  assert.ok(holdNear.diagnostics.some((d) => d.code === 'BATCH_NEAR_EXPIRY_HELD_FOR_REVIEW'));
});

// ---------------------------------------------------------------------------
// P6.12-06: Partial allocation vs disallowed shortage
// ---------------------------------------------------------------------------
test('P6.12-06: handles partial allocation, zero allocation, and disallowed shortages while preserving orderedQty', () => {
  const partialAllowed = planOrderFulfilmentAndPicking(
    makeRequest({
      allowPartialAllocation: true,
      inventorySnapshot: {
        snapshotId: 'inv-part',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ availableQty: 3_500n })],
      },
    }),
  );
  assert.equal(partialAllowed.ok, true);
  assert.equal(partialAllowed.status, 'PARTIAL_ALLOCATION_PLANNED');
  assert.equal(partialAllowed.linePlans[0]?.orderedQty, 10_000n);
  assert.equal(partialAllowed.linePlans[0]?.plannedAllocatedQty, 3_500n);
  assert.equal(partialAllowed.linePlans[0]?.shortageQty, 6_500n);
  assert.ok(partialAllowed.linePlans[0]?.exceptionCodes.includes('SHORTAGE_PARTIAL_ALLOCATION'));

  const partialDisallowed = planOrderFulfilmentAndPicking(
    makeRequest({
      allowPartialAllocation: false,
      inventorySnapshot: {
        snapshotId: 'inv-part-no',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [makeBatch({ availableQty: 3_500n })],
      },
    }),
  );
  assert.equal(partialDisallowed.ok, false);
  assert.equal(partialDisallowed.status, 'NOT_READY_SHORTAGE_OR_BLOCKED');
  assert.equal(partialDisallowed.linePlans[0]?.orderedQty, 10_000n);
  assert.ok(partialDisallowed.linePlans[0]?.exceptionCodes.includes('PARTIAL_ALLOCATION_DISALLOWED'));

  const zeroAlloc = planOrderFulfilmentAndPicking(
    makeRequest({
      allowPartialAllocation: true,
      inventorySnapshot: {
        snapshotId: 'inv-zero',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: true,
        batches: [],
      },
    }),
  );
  assert.equal(zeroAlloc.ok, true);
  assert.equal(zeroAlloc.status, 'PARTIAL_ALLOCATION_PLANNED');
  assert.equal(zeroAlloc.linePlans[0]?.status, 'UNALLOCATED');
  assert.ok(zeroAlloc.linePlans[0]?.exceptionCodes.includes('SHORTAGE_ZERO_ALLOCATION'));
});

// ---------------------------------------------------------------------------
// P6.12-07: Reservation reference validation
// ---------------------------------------------------------------------------
test('P6.12-07: rejects missing, scope-mismatched, terminal, expired, and oversized reservations', () => {
  const missing = planOrderFulfilmentAndPicking(makeRequest({ reservations: [] }));
  assert.equal(missing.ok, false);
  assert.ok(missing.linePlans[0]?.exceptionCodes.includes('RESERVATION_MISSING'));

  const scopeMismatch = planOrderFulfilmentAndPicking(
    makeRequest({ reservations: [makeRes({ salesOrderId: ORDER_2 })] }),
  );
  assert.equal(scopeMismatch.ok, false);
  assert.ok(scopeMismatch.linePlans[0]?.exceptionCodes.includes('RESERVATION_SCOPE_MISMATCH'));

  for (const terminal of [
    ReservationStatus.Consumed,
    ReservationStatus.Released,
    ReservationStatus.Cancelled,
    ReservationStatus.Expired,
  ]) {
    const res = planOrderFulfilmentAndPicking(
      makeRequest({ reservations: [makeRes({ status: terminal })] }),
    );
    assert.equal(res.ok, false);
    assert.ok(res.linePlans[0]?.exceptionCodes.includes('RESERVATION_TERMINAL_OR_EXPIRED'));
    assert.equal(res.pickingList.length, 0);
  }

  const timeExpired = planOrderFulfilmentAndPicking(
    makeRequest({ reservations: [makeRes({ expiresAtIso: RES_EXPIRES_PAST })] }),
  );
  assert.equal(timeExpired.ok, false);
  assert.ok(timeExpired.linePlans[0]?.exceptionCodes.includes('RESERVATION_TERMINAL_OR_EXPIRED'));

  const oversized = planOrderFulfilmentAndPicking(
    makeRequest({ reservations: [makeRes({ remainingQty: 12_000n })] }),
  );
  assert.equal(oversized.ok, false);
  assert.ok(oversized.linePlans[0]?.exceptionCodes.includes('RESERVATION_EXCEEDS_ORDER_LINE'));
  assert.equal(oversized.pickingList.length, 0);
});

// ---------------------------------------------------------------------------
// P6.12-08: Stale/future inventory snapshot & incomplete projection
// ---------------------------------------------------------------------------
test('P6.12-08: rejects stale, future-dated, and incomplete inventory projections', () => {
  const stale = planOrderFulfilmentAndPicking(
    makeRequest({
      inventorySnapshot: {
        snapshotId: 'inv-stale',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: STALE_ISO,
        isProjectionComplete: true,
        batches: [makeBatch()],
      },
    }),
  );
  assert.equal(stale.ok, false);
  assert.equal(stale.diagnostics[0]?.code, 'INVENTORY_SNAPSHOT_STALE');

  const future = planOrderFulfilmentAndPicking(
    makeRequest({
      inventorySnapshot: {
        snapshotId: 'inv-future',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: FUTURE_ISO,
        isProjectionComplete: true,
        batches: [makeBatch()],
      },
    }),
  );
  assert.equal(future.ok, false);
  assert.equal(future.diagnostics[0]?.code, 'INVENTORY_SNAPSHOT_STALE');

  const incomplete = planOrderFulfilmentAndPicking(
    makeRequest({
      inventorySnapshot: {
        snapshotId: 'inv-inc',
        tenantId: TENANT,
        warehouseId: WH_1,
        capturedAtIso: CAPTURED_ISO,
        isProjectionComplete: false,
        batches: [makeBatch()],
      },
    }),
  );
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.diagnostics[0]?.code, 'INVENTORY_PROJECTION_INCOMPLETE');
});

// ---------------------------------------------------------------------------
// P6.12-09: Snapshot integrity & BigInt conservation verification
// ---------------------------------------------------------------------------
test('P6.12-09: detects tampered digest, forged flags, unsupported version, and broken conservation', () => {
  const planned = planOrderFulfilmentAndPicking(makeRequest());
  assert.ok(planned.snapshot);
  assert.equal(verifyFulfilmentPlanSnapshot(planned.snapshot).valid, true);

  const tamperedQty = structuredClone(planned.snapshot) as unknown as Record<string, unknown>;
  (tamperedQty.totals as Record<string, unknown>).totalPlannedAllocatedQtyScaled = '999999';
  const r1 = verifyFulfilmentPlanSnapshot(tamperedQty);
  assert.equal(r1.valid, false);
  assert.ok(r1.diagnostics.some((d) => d.code === 'SNAPSHOT_INTEGRITY_MISMATCH'));

  const badVersion = { ...structuredClone(planned.snapshot), version: 'p6.00.legacy' };
  const r2 = verifyFulfilmentPlanSnapshot(badVersion);
  assert.equal(r2.valid, false);
  assert.equal(r2.diagnostics[0]?.code, 'SNAPSHOT_VERSION_UNSUPPORTED');

  const forgedPosted = { ...structuredClone(planned.snapshot), isStockMovementPosted: true };
  assert.equal(verifyFulfilmentPlanSnapshot(forgedPosted).valid, false);

  const forgedConsumed = { ...structuredClone(planned.snapshot), isReservationConsumed: true };
  assert.equal(verifyFulfilmentPlanSnapshot(forgedConsumed).valid, false);

  // Re-digest a snapshot with broken conservation (alloc > rem)
  const broken = structuredClone(planned.snapshot) as unknown as {
    integrityDigest: string;
    linePlans: { plannedAllocatedQtyScaled: string }[];
  } & Record<string, unknown>;
  broken.linePlans[0].plannedAllocatedQtyScaled = '11000';
  // Forge matching digest by copying unsigned recomputation isn't needed to prove verifier flags conservation:
  const rBroken = verifyFulfilmentPlanSnapshot(broken as unknown as ImmutableFulfilmentPlanSnapshot);
  assert.equal(rBroken.valid, false);
  assert.ok(rBroken.diagnostics.some((d) => d.code === 'SNAPSHOT_RECOMPUTATION_MISMATCH'));
});

// ---------------------------------------------------------------------------
// P6.12-10: Coordinator ALWAYS fails closed with canonical P6.05 lock order
// ---------------------------------------------------------------------------
test('P6.12-10: SalesOrderFulfilmentCoordinator fails closed with zero mutations and canonical lock order', async () => {
  const planned = planOrderFulfilmentAndPicking(makeRequest());
  assert.ok(planned.snapshot);

  // (a) Blocked Postgres UoW
  const blockedCoord = new SalesOrderFulfilmentCoordinator(
    createBlockedPostgresUnitOfWork(),
    ALL_BOUND_PORTS,
  );
  const rBlocked = await blockedCoord.executeFulfilmentPlan({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: planned.snapshot,
    idempotencyKey: 'idem-fulfil-1',
    ownerRatificationClaim: true,
  });
  assert.equal(rBlocked.ok, false);
  assert.equal(rBlocked.code, 'NO_AUTHORITATIVE_DATABASE');
  assert.equal(rBlocked.mutationsPerformed, false);
  assert.equal(rBlocked.isStockMovementPosted, false);
  assert.equal(rBlocked.isReservationConsumed, false);
  assert.deepEqual(
    rBlocked.canonicalLockOrder.map((k) => k.scope),
    ['idempotency', 'sales_order', 'reservation', 'product', 'batch'],
  );

  // (b) Controlled test double with unbound shared-TX ports
  const unboundCoord = new SalesOrderFulfilmentCoordinator(
    createControlledTestUow(),
    UNBOUND_PORTS,
  );
  const rUnbound = await unboundCoord.executeFulfilmentPlan({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: planned.snapshot,
    idempotencyKey: 'idem-fulfil-2',
  });
  assert.equal(rUnbound.ok, false);
  assert.equal(rUnbound.code, 'SHARED_TX_PARTICIPATION_UNAVAILABLE');
  assert.equal(rUnbound.mutationsPerformed, false);

  // (c) Controlled test double with all ports bound still fails closed on P6-OD-01/06/09
  const boundCoord = new SalesOrderFulfilmentCoordinator(
    createControlledTestUow(),
    ALL_BOUND_PORTS,
  );
  const rPolicy = await boundCoord.executeFulfilmentPlan({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: planned.snapshot,
    idempotencyKey: 'idem-fulfil-3',
    ownerRatificationClaim: true,
  });
  assert.equal(rPolicy.ok, false);
  assert.equal(rPolicy.status, 'blocked_unresolved_policy');
  assert.equal(rPolicy.code, 'POLICY_GATE_UNRESOLVED');
  assert.deepEqual(rPolicy.blockedDecisionIds, ['P6-OD-01', 'P6-OD-06', 'P6-OD-09']);
  assert.equal(rPolicy.mutationsPerformed, false);
  assert.equal(rPolicy.realPostgresVerified, false);
  assert.equal(rPolicy.isWarehousePostingEnabled, false);
});

// ---------------------------------------------------------------------------
// P6.12-11: AI actor, unverified tenant context, permission, warehouse grant
// ---------------------------------------------------------------------------
test('P6.12-11: enforces NO_AI, verified tenant context, permission, and WarehouseAccessGrant', async () => {
  const aiPrincipal: AuthPrincipal = { ...PRINCIPAL, actorKind: ActorKind.AiAgent };
  const aiPlan = planOrderFulfilmentAndPicking(makeRequest({ principal: aiPrincipal }));
  assert.equal(aiPlan.ok, false);
  assert.equal(aiPlan.diagnostics[0]?.code, 'AI_ACTOR_FORBIDDEN');

  const unverifiedCtx: TenantContext = {
    tenantId: TENANT,
    isolationMode: 'strict_row_scoped',
    source: 'header' as TenantContext['source'],
  };
  const headerPlan = planOrderFulfilmentAndPicking(makeRequest({ tenantContext: unverifiedCtx }));
  assert.equal(headerPlan.ok, false);
  assert.equal(headerPlan.diagnostics[0]?.code, 'UNVERIFIED_TENANT_CONTEXT');

  const noPermPrincipal: AuthPrincipal = { ...PRINCIPAL, permissions: [] };
  const noPermPlan = planOrderFulfilmentAndPicking(makeRequest({ principal: noPermPrincipal }));
  assert.equal(noPermPlan.ok, false);
  assert.equal(noPermPlan.diagnostics[0]?.code, 'PERMISSION_DENIED');

  const deniedWhGrant: WarehouseAccessGrant = { ...WH_GRANT, allowedWarehouseIds: [WH_2] };
  const whDeniedPlan = planOrderFulfilmentAndPicking(
    makeRequest({ warehouseAccessGrant: deniedWhGrant }),
  );
  assert.equal(whDeniedPlan.ok, false);
  assert.equal(whDeniedPlan.diagnostics[0]?.code, 'WAREHOUSE_ACCESS_DENIED');

  // Executor also rejects AI actor & unauthorized warehouse
  const goodPlan = planOrderFulfilmentAndPicking(makeRequest());
  assert.ok(goodPlan.snapshot);
  assert.equal(goodPlan.snapshot.aiAuthorityLevel, AiAuthorityLevel.None);

  const coord = new SalesOrderFulfilmentCoordinator(createControlledTestUow(), ALL_BOUND_PORTS);
  const aiExec = await coord.executeFulfilmentPlan({
    principal: aiPrincipal,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: goodPlan.snapshot,
    idempotencyKey: 'idem-ai',
  });
  assert.equal(aiExec.ok, false);
  assert.equal(aiExec.code, 'AI_ACTOR_FORBIDDEN');
  assert.equal(aiExec.mutationsPerformed, false);

  const whExec = await coord.executeFulfilmentPlan({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: deniedWhGrant,
    targetTenantId: TENANT,
    planSnapshot: goodPlan.snapshot,
    idempotencyKey: 'idem-wh',
  });
  assert.equal(whExec.ok, false);
  assert.equal(whExec.code, 'WAREHOUSE_ACCESS_DENIED');
  assert.equal(whExec.mutationsPerformed, false);
});

// ---------------------------------------------------------------------------
// P6.12-12: Input immutability, hostile object rejection & runtime purity scan
// ---------------------------------------------------------------------------
test('P6.12-12: preserves deep-frozen immutability, rejects hostile objects, and passes purity scan', () => {
  const frozenReq = deepFreeze(makeRequest());
  const res = planOrderFulfilmentAndPicking(frozenReq);
  assert.equal(res.ok, true);
  assert.equal(res.snapshot?.version, ORDER_FULFILMENT_VERSION);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.snapshot), true);

  // Circular reference rejected
  const circular: Record<string, unknown> = { ...makeRequest() };
  circular.self = circular;
  const circRes = planOrderFulfilmentAndPicking(circular as unknown as FulfilmentPlanningRequest);
  assert.equal(circRes.ok, false);
  assert.equal(circRes.diagnostics[0]?.code, 'UNSAFE_OBJECT_STRUCTURE');

  // Static purity scan on server/sales/orderFulfilment.ts
  const srcPath = path.resolve(process.cwd(), 'server/sales/orderFulfilment.ts');
  const source = fs.readFileSync(srcPath, 'utf8');
  const forbiddenPatterns: RegExp[] = [
    /\bDate\.now\s*\(/,
    /\bnew\s+Date\b/,
    /\bMath\.random\s*\(/,
    /\bprocess\.env\b/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /\beval\s*\(/,
    /\bnew\s+Function\b/,
    /\bparseFloat\s*\(/,
    /\.toFixed\s*\(/,
    /\.localeCompare\s*\(/,
  ];
  for (const pat of forbiddenPatterns) {
    assert.equal(pat.test(source), false, `Forbidden pattern found in orderFulfilment.ts: ${pat}`);
  }
});
