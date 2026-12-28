/**
 * Adversarial Contract & Controlled Boundary Tests for
 * `server/sales/partialFulfilment.ts` (P6.13).
 *
 * IMPORTANT: These tests verify pure deterministic partial-fulfilment planning,
 * exact BigInt quantity conservation (`Ordered = Fulfilled + Remaining + Cancelled`),
 * backorder tracking, multi-batch/duplicate detection, delivery handover
 * readiness, snapshot verification, and fail-closed execution boundaries ONLY.
 * They are NOT live PostgreSQL ACID tests, post ZERO stock movements, consume
 * ZERO reservations, finalize ZERO invoices, and execute ZERO deliveries.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  type BatchId,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  ReservationStatus,
  type ReservationId,
} from '../src/shared/inventoryReservation.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  SALES_PROVISIONAL_PERMISSIONS,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOrderStatus,
  type SalesPriceSnapshotId,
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
  planOrderFulfilmentAndPicking,
  type ImmutableFulfilmentPlanSnapshot,
} from '../server/sales/orderFulfilment.ts';
import {
  PARTIAL_FULFILMENT_VERSION,
  SalesPartialFulfilmentCoordinator,
  planPartialFulfilmentAndBackorders,
  verifyPartialFulfilmentSnapshot,
  type DeliveryHandoverInput,
  type PartialFulfilmentExecutionPorts,
  type PartialFulfilmentOrderLineInput,
  type PartialFulfilmentPlanningRequest,
  type PriorFulfilmentBatchInput,
} from '../server/sales/partialFulfilment.ts';

const TENANT = 'tenant-alpha';
const OTHER_TENANT = 'tenant-beta';
const PARTY = 'party-1' as PartyId;
const CUST = 'cust-1' as CustomerId;
const OTHER_CUST = 'cust-2' as CustomerId;
const CUST_REL = 'cust-rel-1' as CustomerRelationshipId;
const OUTLET = 'outlet-1' as OutletId;
const WH_1 = 'wh-main' as WarehouseId;
const WH_2 = 'wh-other' as WarehouseId;
const PROD_1 = 'prod-rice' as ProductId;
const PROD_2 = 'prod-sugar' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const UNIT_BOX = 'unit-box' as UnitId;
const ORDER_1 = 'so-1001' as SalesOrderId;
const ORDER_2 = 'so-2002' as SalesOrderId;
const LINE_1 = 'sol-01' as SalesOrderLineId;
const RES_1 = 'res-01' as ReservationId;
const BATCH_A = 'BATCH-A' as BatchId;
const BATCH_B = 'BATCH-B' as BatchId;
const PRICE_SNAP_ID = 'psnap-confirmed-001' as SalesPriceSnapshotId;
const PRICE_DIGEST = 'a'.repeat(64);
const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);
const HASH_3 = '3'.repeat(64);

const EVAL_ISO = '2026-06-15T12:00:00Z';
const ALLOC_ISO = '2026-06-15T11:58:00Z';
const STALE_ALLOC_ISO = '2026-06-15T11:40:00Z';
const FUTURE_ALLOC_ISO = '2026-06-15T12:05:00Z';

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

function buildP612AllocationSnapshot(params: {
  readonly orderStatus?: SalesOrderStatus;
  readonly orderedQty?: bigint;
  readonly alreadyDispatchedQty?: bigint;
  readonly cancelledQty?: bigint;
  readonly batchAvailableQty?: bigint;
  readonly evaluatedAtIso?: string;
} = {}): ImmutableFulfilmentPlanSnapshot {
  const orderedQty = params.orderedQty ?? 10_000n;
  const alreadyDispatchedQty = params.alreadyDispatchedQty ?? 0n;
  const cancelledQty = params.cancelledQty ?? 0n;
  const remaining = orderedQty - alreadyDispatchedQty - cancelledQty;
  const batchQty = params.batchAvailableQty ?? remaining;
  const evalIso = params.evaluatedAtIso ?? ALLOC_ISO;
  const res = planOrderFulfilmentAndPicking({
    planId: 'p612-plan-001',
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: params.orderStatus ?? 'confirmed',
    partyLifecycleStatus: 'active',
    customerLifecycleStatus: 'active',
    fulfilmentWarehouseId: WH_1,
    evaluatedAtIso: evalIso,
    maxInventoryAgeSeconds: 300,
    allowPartialAllocation: true,
    expiryPolicy: {
      businessDate: '2026-06-15',
      boundaryPolicy: ExpiryBoundaryPolicy.OnOrAfter,
      nearExpiryThresholdDays: 30,
      allowNearExpiryAllocation: false,
      requireExpiryDate: true,
    },
    lines: [
      {
        salesOrderLineId: LINE_1,
        tenantId: TENANT,
        warehouseId: WH_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        orderedQty,
        alreadyDispatchedQty,
        cancelledQty,
        reservationId: RES_1,
      },
    ],
    reservations: [
      {
        reservationId: RES_1,
        tenantId: TENANT,
        warehouseId: WH_1,
        salesOrderId: ORDER_1,
        salesOrderLineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        status: ReservationStatus.Active,
        version: 1,
        remainingQty: remaining,
        expiresAtIso: '2026-06-16T12:00:00Z',
      },
    ],
    inventorySnapshot: {
      snapshotId: 'inv-snap-1',
      tenantId: TENANT,
      warehouseId: WH_1,
      capturedAtIso: evalIso,
      isProjectionComplete: true,
      batches: [
        {
          batchId: BATCH_A,
          tenantId: TENANT,
          warehouseId: WH_1,
          productId: PROD_1,
          baseUnitId: UNIT_KG,
          lifecycleStatus: BatchLifecycleStatus.Active,
          expiryDate: '2026-09-01',
          lotReference: 'LOT-001',
          availableQty: batchQty,
        },
      ],
    },
  });
  assert.ok(res.snapshot, 'P6.12 fixture snapshot must be created');
  return res.snapshot;
}

function makeLine(
  overrides: Partial<PartialFulfilmentOrderLineInput> = {},
): PartialFulfilmentOrderLineInput {
  return {
    salesOrderLineId: LINE_1,
    salesOrderId: ORDER_1,
    tenantId: TENANT,
    warehouseId: WH_1,
    productId: PROD_1,
    baseUnitId: UNIT_KG,
    priceSnapshotId: PRICE_SNAP_ID,
    orderedQty: 10_000n,
    alreadyFulfilledQty: 0n,
    cancelledQty: 0n,
    reservationId: RES_1,
    ...overrides,
  };
}

function makeHandover(overrides: Partial<DeliveryHandoverInput> = {}): DeliveryHandoverInput {
  return {
    handoverId: 'hnd-001',
    tenantId: TENANT,
    salesOrderId: ORDER_1,
    customerId: CUST,
    warehouseId: WH_1,
    deliveryOutletId: OUTLET,
    recipientReference: 'recipient-shop-owner',
    transportManifestRef: 'manifest-1001',
    handoverRequestedAtIso: EVAL_ISO,
    ...overrides,
  };
}

function makeRequest(
  overrides: Partial<PartialFulfilmentPlanningRequest> = {},
): PartialFulfilmentPlanningRequest {
  const alloc = overrides.allocationPlanSnapshot ?? buildP612AllocationSnapshot();
  return {
    planId: 'p613-plan-001',
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: 'confirmed',
    partyId: PARTY,
    customerId: CUST,
    customerRelationshipId: CUST_REL,
    partyLifecycleStatus: 'active',
    customerLifecycleStatus: 'active',
    fulfilmentWarehouseId: WH_1,
    confirmedPricingSnapshotId: PRICE_SNAP_ID,
    confirmedPricingSnapshotDigest: PRICE_DIGEST,
    evaluatedAtIso: EVAL_ISO,
    maxAllocationAgeSeconds: 300,
    allowPartialFulfilment: true,
    allocationPlanSnapshot: alloc,
    lines: [makeLine()],
    priorBatches: [],
    proposedBatch: {
      batchRefId: 'fb-001',
      idempotencyKey: 'idem-fb-001',
      requestHashSha256: HASH_1,
      tenantId: TENANT,
      salesOrderId: ORDER_1,
      customerId: CUST,
      warehouseId: WH_1,
      legs: [
        {
          salesOrderLineId: LINE_1,
          productId: PROD_1,
          baseUnitId: UNIT_KG,
          warehouseId: WH_1,
          batchId: BATCH_A,
          reservationId: RES_1,
          pickSequence: 1,
          plannedQty: 10_000n,
        },
      ],
    },
    handover: makeHandover(),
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
        connectionId: 'p613-test-conn',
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

const ALL_BOUND_PORTS: PartialFulfilmentExecutionPorts = Object.freeze({
  stockLedger: { supportsSharedUnitOfWorkTx: true },
  reservation: { supportsSharedUnitOfWorkTx: true },
  salesOrder: { supportsSharedUnitOfWorkTx: true },
  backorder: { supportsSharedUnitOfWorkTx: true },
  idempotency: { supportsSharedUnitOfWorkTx: true },
  auditOutbox: { supportsSharedUnitOfWorkTx: true },
});

const UNBOUND_PORTS: PartialFulfilmentExecutionPorts = Object.freeze({
  stockLedger: { supportsSharedUnitOfWorkTx: false },
  reservation: { supportsSharedUnitOfWorkTx: false },
  salesOrder: { supportsSharedUnitOfWorkTx: true },
  backorder: { supportsSharedUnitOfWorkTx: true },
  idempotency: { supportsSharedUnitOfWorkTx: true },
  auditOutbox: { supportsSharedUnitOfWorkTx: true },
});

// ---------------------------------------------------------------------------
// P6.13-01: Full vs partial fulfilment & exact quantity conservation
// ---------------------------------------------------------------------------
test('P6.13-01: distinguishes full vs partial fulfilment and preserves exact BigInt conservation and pricing snapshot', () => {
  const full = planPartialFulfilmentAndBackorders(makeRequest());
  assert.equal(full.ok, true);
  assert.equal(full.status, 'FULL_FULFILMENT_PLANNED');
  assert.equal(full.snapshot?.quantityScale, QUANTITY_SCALE);
  assert.equal(full.snapshot?.header.confirmedPricingSnapshotId, PRICE_SNAP_ID);
  assert.equal(full.snapshot?.header.confirmedPricingSnapshotDigest, PRICE_DIGEST);
  assert.equal(full.isPricingSnapshotMutated, false);
  assert.equal(full.isStockMovementPosted, false);
  assert.equal(full.isReservationConsumed, false);
  assert.equal(full.isDeliveryPosted, false);
  assert.equal(full.isInvoiceFinalized, false);
  assert.equal(full.backorders.length, 0);
  assert.equal(full.linePlans[0]?.projectedFulfilledQty, 10_000n);
  assert.equal(full.linePlans[0]?.remainingBackorderQty, 0n);
  assert.equal(full.linePlans[0]?.cancelledQty, 0n);
  assert.equal(full.lifecycleAssessment?.proposedToStatus, 'fulfilled');
  assert.equal(full.lifecycleAssessment?.transitionStatus, 'BLOCKED_UNRESOLVED_POLICY');
  assert.equal(verifyPartialFulfilmentSnapshot(full.snapshot).valid, true);

  const partial = planPartialFulfilmentAndBackorders(
    makeRequest({
      proposedBatch: {
        batchRefId: 'fb-part-1',
        idempotencyKey: 'idem-part-1',
        requestHashSha256: HASH_1,
        tenantId: TENANT,
        salesOrderId: ORDER_1,
        customerId: CUST,
        warehouseId: WH_1,
        legs: [
          {
            salesOrderLineId: LINE_1,
            productId: PROD_1,
            baseUnitId: UNIT_KG,
            warehouseId: WH_1,
            batchId: BATCH_A,
            reservationId: RES_1,
            pickSequence: 1,
            plannedQty: 3_750n,
          },
        ],
      },
    }),
  );
  assert.equal(partial.ok, true);
  assert.equal(partial.status, 'PARTIAL_FULFILMENT_PLANNED');
  assert.equal(partial.linePlans[0]?.orderedQty, 10_000n);
  assert.equal(partial.linePlans[0]?.projectedFulfilledQty, 3_750n);
  assert.equal(partial.linePlans[0]?.remainingBackorderQty, 6_250n);
  assert.equal(partial.linePlans[0]?.cancelledQty, 0n);
  assert.equal(partial.backorders.length, 1);
  assert.equal(partial.backorders[0]?.openBackorderQty, 6_250n);
  assert.equal(partial.backorders[0]?.status, 'partially_allocated_backorder');
  assert.equal(partial.lifecycleAssessment?.proposedToStatus, 'partially_fulfilled');
  assert.equal(verifyPartialFulfilmentSnapshot(partial.snapshot).valid, true);
});

// ---------------------------------------------------------------------------
// P6.13-02: Multiple fulfilment batches against one order
// ---------------------------------------------------------------------------
test('P6.13-02: tracks multiple fulfilment batches cleanly to completion with zero lost quantity', () => {
  const priorBatch: PriorFulfilmentBatchInput = {
    batchRefId: 'fb-001',
    idempotencyKey: 'idem-fb-001',
    requestHashSha256: HASH_1,
    tenantId: TENANT,
    salesOrderId: ORDER_1,
    customerId: CUST,
    warehouseId: WH_1,
    allocationPlanSnapshotId: 'p612-old',
    allocationPlanDigest: 'b'.repeat(32),
    commitStatus: 'committed_simulated',
    createdAtIso: '2026-06-15T10:00:00Z',
    legs: [
      {
        salesOrderLineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        warehouseId: WH_1,
        batchId: BATCH_B,
        reservationId: RES_1,
        fulfilledQty: 4_000n,
      },
    ],
  };

  // Batch 2 fulfils 3.500 kg -> 2.500 kg backorder remains (with 1.000 kg explicitly cancelled = 1.500 kg)
  const alloc2 = buildP612AllocationSnapshot({
    orderStatus: 'partially_fulfilled',
    orderedQty: 10_000n,
    alreadyDispatchedQty: 4_000n,
    cancelledQty: 1_000n,
  });
  const batch2 = planPartialFulfilmentAndBackorders(
    makeRequest({
      orderStatus: 'partially_fulfilled',
      allocationPlanSnapshot: alloc2,
      lines: [makeLine({ orderedQty: 10_000n, alreadyFulfilledQty: 4_000n, cancelledQty: 1_000n })],
      priorBatches: [priorBatch],
      proposedBatch: {
        batchRefId: 'fb-002',
        idempotencyKey: 'idem-fb-002',
        requestHashSha256: HASH_2,
        tenantId: TENANT,
        salesOrderId: ORDER_1,
        customerId: CUST,
        warehouseId: WH_1,
        legs: [
          {
            salesOrderLineId: LINE_1,
            productId: PROD_1,
            baseUnitId: UNIT_KG,
            warehouseId: WH_1,
            batchId: BATCH_A,
            reservationId: RES_1,
            pickSequence: 1,
            plannedQty: 3_500n,
          },
        ],
      },
    }),
  );
  assert.equal(batch2.ok, true);
  assert.equal(batch2.status, 'PARTIAL_FULFILMENT_PLANNED');
  assert.equal(batch2.linePlans[0]?.priorFulfilledQty, 4_000n);
  assert.equal(batch2.linePlans[0]?.thisBatchQty, 3_500n);
  assert.equal(batch2.linePlans[0]?.projectedFulfilledQty, 7_500n);
  assert.equal(batch2.linePlans[0]?.cancelledQty, 1_000n);
  assert.equal(batch2.linePlans[0]?.remainingBackorderQty, 1_500n);
  // 7500 + 1500 + 1000 = 10000
  assert.equal(verifyPartialFulfilmentSnapshot(batch2.snapshot).valid, true);
});

// ---------------------------------------------------------------------------
// P6.13-03: Over-fulfilment, negative quantities & broken prior sum
// ---------------------------------------------------------------------------
test('P6.13-03: rejects over-fulfilment, negative quantities, and mismatched prior-batch sums', () => {
  const negLine = planPartialFulfilmentAndBackorders(
    makeRequest({ lines: [makeLine({ alreadyFulfilledQty: -1n })] }),
  );
  assert.equal(negLine.ok, false);
  assert.equal(negLine.diagnostics[0]?.code, 'NEGATIVE_QUANTITY_FORBIDDEN');

  const negLeg = planPartialFulfilmentAndBackorders(
    makeRequest({
      proposedBatch: {
        ...makeRequest().proposedBatch,
        legs: [{ ...makeRequest().proposedBatch.legs[0], plannedQty: -500n }],
      },
    }),
  );
  assert.equal(negLeg.ok, false);
  assert.equal(negLeg.diagnostics[0]?.code, 'NEGATIVE_QUANTITY_FORBIDDEN');

  const badPriorSum = planPartialFulfilmentAndBackorders(
    makeRequest({
      orderStatus: 'partially_fulfilled',
      allocationPlanSnapshot: buildP612AllocationSnapshot({
        orderStatus: 'partially_fulfilled',
        orderedQty: 10_000n,
        alreadyDispatchedQty: 4_000n,
      }),
      lines: [makeLine({ alreadyFulfilledQty: 4_000n })],
      priorBatches: [],
    }),
  );
  assert.equal(badPriorSum.ok, false);
  assert.equal(badPriorSum.diagnostics[0]?.code, 'INVALID_QUANTITY_CONSERVATION');

  const overLine = planPartialFulfilmentAndBackorders(
    makeRequest({ lines: [makeLine({ orderedQty: 5_000n, alreadyFulfilledQty: 4_000n, cancelledQty: 2_000n })] }),
  );
  assert.equal(overLine.ok, false);
  assert.equal(overLine.diagnostics[0]?.code, 'OVER_FULFILMENT_FORBIDDEN');
});

// ---------------------------------------------------------------------------
// P6.13-04: Duplicate batches, duplicate legs, duplicate commands & ambiguous prior
// ---------------------------------------------------------------------------
test('P6.13-04: rejects duplicate batch refs, duplicate legs, duplicate idempotency keys, and ambiguous prior batches', () => {
  const prior: PriorFulfilmentBatchInput = {
    batchRefId: 'fb-001',
    idempotencyKey: 'idem-fb-001',
    requestHashSha256: HASH_1,
    tenantId: TENANT,
    salesOrderId: ORDER_1,
    customerId: CUST,
    warehouseId: WH_1,
    allocationPlanSnapshotId: 'p612-old',
    allocationPlanDigest: 'b'.repeat(32),
    commitStatus: 'committed_simulated',
    createdAtIso: '2026-06-15T10:00:00Z',
    legs: [],
  };

  const dupBatch = planPartialFulfilmentAndBackorders(makeRequest({ priorBatches: [prior] }));
  assert.equal(dupBatch.ok, false);
  assert.equal(dupBatch.diagnostics[0]?.code, 'DUPLICATE_BATCH_REF');

  const dupIdem = planPartialFulfilmentAndBackorders(
    makeRequest({
      priorBatches: [{ ...prior, batchRefId: 'fb-old' }],
    }),
  );
  assert.equal(dupIdem.ok, false);
  assert.equal(dupIdem.diagnostics[0]?.code, 'DUPLICATE_COMMAND_IDEMPOTENCY');

  const ambiguousPrior = planPartialFulfilmentAndBackorders(
    makeRequest({
      priorBatches: [{ ...prior, batchRefId: 'fb-amb', idempotencyKey: 'idem-amb', commitStatus: 'ambiguous_unknown' }],
    }),
  );
  assert.equal(ambiguousPrior.ok, false);
  assert.equal(ambiguousPrior.diagnostics[0]?.code, 'AMBIGUOUS_RETRY_OUTCOME');

  const req = makeRequest();
  const dupLeg = planPartialFulfilmentAndBackorders(
    makeRequest({
      proposedBatch: {
        ...req.proposedBatch,
        legs: [
          { ...req.proposedBatch.legs[0], plannedQty: 5_000n },
          { ...req.proposedBatch.legs[0], plannedQty: 5_000n },
        ],
      },
    }),
  );
  assert.equal(dupLeg.ok, false);
  assert.equal(dupLeg.diagnostics[0]?.code, 'DUPLICATE_BATCH_LEG');
});

// ---------------------------------------------------------------------------
// P6.13-05: Cross-tenant, cross-order, cross-customer & substitutions
// ---------------------------------------------------------------------------
test('P6.13-05: rejects cross-tenant, cross-order, cross-customer, product, unit, and warehouse substitutions', () => {
  const req = makeRequest();

  assert.equal(
    planPartialFulfilmentAndBackorders(
      makeRequest({ proposedBatch: { ...req.proposedBatch, tenantId: OTHER_TENANT } }),
    ).diagnostics[0]?.code,
    'TENANT_MISMATCH',
  );
  assert.equal(
    planPartialFulfilmentAndBackorders(
      makeRequest({ proposedBatch: { ...req.proposedBatch, salesOrderId: ORDER_2 } }),
    ).diagnostics[0]?.code,
    'CUSTOMER_OR_ORDER_IDENTITY_MISMATCH',
  );
  assert.equal(
    planPartialFulfilmentAndBackorders(
      makeRequest({ proposedBatch: { ...req.proposedBatch, customerId: OTHER_CUST } }),
    ).diagnostics[0]?.code,
    'CUSTOMER_OR_ORDER_IDENTITY_MISMATCH',
  );
  assert.equal(
    planPartialFulfilmentAndBackorders(
      makeRequest({
        proposedBatch: {
          ...req.proposedBatch,
          legs: [{ ...req.proposedBatch.legs[0], productId: PROD_2 }],
        },
      }),
    ).diagnostics[0]?.code,
    'PRODUCT_OR_UNIT_SUBSTITUTION_FORBIDDEN',
  );
  assert.equal(
    planPartialFulfilmentAndBackorders(
      makeRequest({
        proposedBatch: {
          ...req.proposedBatch,
          legs: [{ ...req.proposedBatch.legs[0], baseUnitId: UNIT_BOX }],
        },
      }),
    ).diagnostics[0]?.code,
    'PRODUCT_OR_UNIT_SUBSTITUTION_FORBIDDEN',
  );
  assert.equal(
    planPartialFulfilmentAndBackorders(
      makeRequest({
        proposedBatch: {
          ...req.proposedBatch,
          legs: [{ ...req.proposedBatch.legs[0], warehouseId: WH_2 }],
        },
      }),
    ).diagnostics[0]?.code,
    'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN',
  );
});

// ---------------------------------------------------------------------------
// P6.13-06: Stale, future, scope-mismatched & tampered P6.12 snapshot
// ---------------------------------------------------------------------------
test('P6.13-06: rejects stale, future-dated, scope-mismatched, and tampered P6.12 allocation snapshots', () => {
  const stale = planPartialFulfilmentAndBackorders(
    makeRequest({ allocationPlanSnapshot: buildP612AllocationSnapshot({ evaluatedAtIso: STALE_ALLOC_ISO }) }),
  );
  assert.equal(stale.ok, false);
  assert.equal(stale.diagnostics[0]?.code, 'ALLOCATION_SNAPSHOT_STALE');

  const future = planPartialFulfilmentAndBackorders(
    makeRequest({ allocationPlanSnapshot: buildP612AllocationSnapshot({ evaluatedAtIso: FUTURE_ALLOC_ISO }) }),
  );
  assert.equal(future.ok, false);
  assert.equal(future.diagnostics[0]?.code, 'ALLOCATION_SNAPSHOT_STALE');

  const tampered = structuredClone(buildP612AllocationSnapshot()) as unknown as Record<string, unknown>;
  tampered.integrityDigest = 'f'.repeat(32);
  const badSnap = planPartialFulfilmentAndBackorders(
    makeRequest({ allocationPlanSnapshot: tampered as unknown as ImmutableFulfilmentPlanSnapshot }),
  );
  assert.equal(badSnap.ok, false);
  assert.equal(badSnap.diagnostics[0]?.code, 'ALLOCATION_SNAPSHOT_INVALID');

  const scopeMismatch = planPartialFulfilmentAndBackorders(makeRequest({ orderVersion: 99 }));
  assert.equal(scopeMismatch.ok, false);
  assert.equal(scopeMismatch.diagnostics[0]?.code, 'ALLOCATION_SNAPSHOT_SCOPE_MISMATCH');
});

// ---------------------------------------------------------------------------
// P6.13-07: Missing reservation evidence & exceeding P6.12 pick evidence
// ---------------------------------------------------------------------------
test('P6.13-07: rejects missing reservation evidence and batch qty exceeding P6.12 pick evidence', () => {
  const req = makeRequest();
  const missingRes = planPartialFulfilmentAndBackorders(
    makeRequest({
      proposedBatch: {
        ...req.proposedBatch,
        legs: [{ ...req.proposedBatch.legs[0], reservationId: null }],
      },
    }),
  );
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.status, 'BLOCKED_SHORTAGE_OR_EXCEPTION');
  assert.ok(missingRes.diagnostics.some((d) => d.code === 'RESERVATION_MISSING'));

  const partialAlloc = buildP612AllocationSnapshot({ batchAvailableQty: 6_000n });
  const exceedsPick = planPartialFulfilmentAndBackorders(
    makeRequest({
      allocationPlanSnapshot: partialAlloc,
      proposedBatch: {
        ...req.proposedBatch,
        legs: [{ ...req.proposedBatch.legs[0], plannedQty: 8_000n }],
      },
    }),
  );
  assert.equal(exceedsPick.ok, false);
  assert.equal(exceedsPick.status, 'BLOCKED_SHORTAGE_OR_EXCEPTION');
  assert.ok(exceedsPick.diagnostics.some((d) => d.code === 'BATCH_EXCEEDS_ALLOCATION_EVIDENCE'));
});

// ---------------------------------------------------------------------------
// P6.13-08: Terminal, cancelled, pre-confirmed orders & non-active customer
// ---------------------------------------------------------------------------
test('P6.13-08: rejects terminal, cancelled, pre-confirmed orders and non-active customer lifecycles', () => {
  for (const s of ['fulfilled', 'cancelled'] as SalesOrderStatus[]) {
    const res = planPartialFulfilmentAndBackorders(makeRequest({ orderStatus: s }));
    assert.equal(res.ok, false);
    assert.equal(res.diagnostics[0]?.code, 'ORDER_TERMINAL_STATE');
  }
  for (const s of ['draft', 'booked', 'pending_approval'] as SalesOrderStatus[]) {
    const res = planPartialFulfilmentAndBackorders(makeRequest({ orderStatus: s }));
    assert.equal(res.ok, false);
    assert.equal(res.diagnostics[0]?.code, 'ORDER_NOT_ELIGIBLE');
  }
  const heldCustomer = planPartialFulfilmentAndBackorders(
    makeRequest({ customerLifecycleStatus: 'suspended' }),
  );
  assert.equal(heldCustomer.ok, false);
  assert.equal(heldCustomer.diagnostics[0]?.code, 'CUSTOMER_NOT_ELIGIBLE');
});

// ---------------------------------------------------------------------------
// P6.13-09: Backorder consistency & disallowed partial fulfilment
// ---------------------------------------------------------------------------
test('P6.13-09: enforces explicit backorders without silent cancellation and blocks when partial disallowed', () => {
  const req = makeRequest({
    allowPartialFulfilment: false,
    proposedBatch: {
      ...makeRequest().proposedBatch,
      legs: [{ ...makeRequest().proposedBatch.legs[0], plannedQty: 4_000n }],
    },
  });
  const res = planPartialFulfilmentAndBackorders(req);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'BLOCKED_SHORTAGE_OR_EXCEPTION');
  assert.equal(res.linePlans[0]?.cancelledQty, 0n);
  assert.equal(res.linePlans[0]?.remainingBackorderQty, 6_000n);
  assert.ok(res.linePlans[0]?.exceptionCodes.includes('PARTIAL_FULFILMENT_DISALLOWED'));
  assert.equal(res.backorders[0]?.openBackorderQty, 6_000n);
});

// ---------------------------------------------------------------------------
// P6.13-10: Delivery handover readiness & non-implication guarantees
// ---------------------------------------------------------------------------
test('P6.13-10: evaluates delivery handover readiness without implying stock posting or invoice finalization', () => {
  const readyReview = planPartialFulfilmentAndBackorders(makeRequest());
  assert.equal(readyReview.handoverReadiness.status, 'NOT_READY_POLICY_BLOCKED');
  assert.equal(readyReview.handoverReadiness.impliesStockPosting, false);
  assert.equal(readyReview.handoverReadiness.impliesReservationConsumption, false);
  assert.equal(readyReview.handoverReadiness.impliesInvoiceFinalization, false);
  assert.deepEqual(readyReview.handoverReadiness.blockedPolicyGates, ['P6-OD-06', 'P6-OD-09']);

  const missingManifest = planPartialFulfilmentAndBackorders(
    makeRequest({ handover: makeHandover({ transportManifestRef: null }) }),
  );
  assert.equal(missingManifest.handoverReadiness.status, 'NOT_READY_MISSING_EVIDENCE');
  assert.ok(missingManifest.handoverReadiness.missingEvidence.includes('transportManifestRef'));

  const wrongCust = planPartialFulfilmentAndBackorders(
    makeRequest({ handover: makeHandover({ customerId: OTHER_CUST }) }),
  );
  assert.equal(wrongCust.ok, false);
  assert.equal(wrongCust.handoverReadiness.status, 'REJECTED');

  const aiPrincipal: AuthPrincipal = { ...PRINCIPAL, actorKind: ActorKind.AiAgent };
  const aiHandover = planPartialFulfilmentAndBackorders(makeRequest({ principal: aiPrincipal }));
  assert.equal(aiHandover.ok, false);
  assert.equal(aiHandover.diagnostics[0]?.code, 'AI_ACTOR_FORBIDDEN');
  assert.equal(aiHandover.handoverReadiness.status, 'NOT_READY_UNAUTHORIZED');
});

// ---------------------------------------------------------------------------
// P6.13-11: Snapshot integrity & exact conservation verification
// ---------------------------------------------------------------------------
test('P6.13-11: verifyPartialFulfilmentSnapshot rejects tampered digests, forged flags, and broken conservation', () => {
  const planned = planPartialFulfilmentAndBackorders(
    makeRequest({
      proposedBatch: {
        ...makeRequest().proposedBatch,
        legs: [{ ...makeRequest().proposedBatch.legs[0], plannedQty: 4_000n }],
      },
    }),
  );
  assert.ok(planned.snapshot);
  assert.equal(verifyPartialFulfilmentSnapshot(planned.snapshot).valid, true);

  const badVer = { ...structuredClone(planned.snapshot), version: 'p6.00.old' };
  assert.equal(verifyPartialFulfilmentSnapshot(badVer).diagnostics[0]?.code, 'SNAPSHOT_VERSION_UNSUPPORTED');

  const forgedDelivery = { ...structuredClone(planned.snapshot), isDeliveryPosted: true };
  assert.equal(verifyPartialFulfilmentSnapshot(forgedDelivery).valid, false);

  const forgedInvoice = { ...structuredClone(planned.snapshot), isInvoiceFinalized: true };
  assert.equal(verifyPartialFulfilmentSnapshot(forgedInvoice).valid, false);

  const broken = structuredClone(planned.snapshot) as unknown as {
    linePlans: { remainingBackorderQtyScaled: string }[];
  } & Record<string, unknown>;
  broken.linePlans[0].remainingBackorderQtyScaled = '5999';
  const rBroken = verifyPartialFulfilmentSnapshot(broken);
  assert.equal(rBroken.valid, false);
  assert.ok(rBroken.diagnostics.some((d) => d.code === 'SNAPSHOT_RECOMPUTATION_MISMATCH'));
});

// ---------------------------------------------------------------------------
// P6.13-12: Coordinator ALWAYS fails closed with retry/ambiguous handling
// ---------------------------------------------------------------------------
test('P6.13-12: SalesPartialFulfilmentCoordinator fails closed with zero mutations across all gates', async () => {
  const planned = planPartialFulfilmentAndBackorders(makeRequest());
  assert.ok(planned.snapshot);

  const blockedCoord = new SalesPartialFulfilmentCoordinator(
    createBlockedPostgresUnitOfWork(),
    ALL_BOUND_PORTS,
  );
  const rBlocked = await blockedCoord.executePartialFulfilment({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: planned.snapshot,
    idempotencyKey: 'idem-exec-1',
    requestHashSha256: HASH_1,
    ownerRatificationClaim: true,
  });
  assert.equal(rBlocked.ok, false);
  assert.equal(rBlocked.code, 'NO_AUTHORITATIVE_DATABASE');
  assert.equal(rBlocked.mutationsPerformed, false);
  assert.equal(rBlocked.isDeliveryPosted, false);
  assert.equal(rBlocked.isInvoiceFinalized, false);
  assert.deepEqual(
    rBlocked.canonicalLockOrder.map((k) => k.scope),
    ['idempotency', 'sales_order', 'reservation', 'product', 'batch'],
  );

  const unboundCoord = new SalesPartialFulfilmentCoordinator(
    createControlledTestUow(),
    UNBOUND_PORTS,
  );
  const rUnbound = await unboundCoord.executePartialFulfilment({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: planned.snapshot,
    idempotencyKey: 'idem-exec-2',
    requestHashSha256: HASH_2,
  });
  assert.equal(rUnbound.code, 'SHARED_TX_PARTICIPATION_UNAVAILABLE');
  assert.equal(rUnbound.mutationsPerformed, false);

  const boundCoord = new SalesPartialFulfilmentCoordinator(
    createControlledTestUow(),
    ALL_BOUND_PORTS,
  );
  const rPolicy = await boundCoord.executePartialFulfilment({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: planned.snapshot,
    idempotencyKey: 'idem-exec-3',
    requestHashSha256: HASH_3,
    ownerRatificationClaim: true,
  });
  assert.equal(rPolicy.status, 'blocked_unresolved_policy');
  assert.equal(rPolicy.code, 'POLICY_GATE_UNRESOLVED');
  assert.deepEqual(rPolicy.blockedDecisionIds, ['P6-OD-01', 'P6-OD-06', 'P6-OD-09']);
  assert.equal(rPolicy.mutationsPerformed, false);

  const rAmbig = await boundCoord.executePartialFulfilment({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: planned.snapshot,
    idempotencyKey: 'idem-exec-4',
    requestHashSha256: HASH_3,
    knownIdempotencyOutcome: {
      idempotencyKey: 'idem-exec-4',
      requestHashSha256: HASH_3,
      outcome: 'ambiguous_unknown',
    },
  });
  assert.equal(rAmbig.code, 'AMBIGUOUS_RETRY_OUTCOME');
  assert.equal(rAmbig.mutationsPerformed, false);

  const rHashConflict = await boundCoord.executePartialFulfilment({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    planSnapshot: planned.snapshot,
    idempotencyKey: 'idem-exec-5',
    requestHashSha256: HASH_2,
    knownIdempotencyOutcome: {
      idempotencyKey: 'idem-exec-5',
      requestHashSha256: HASH_1,
      outcome: 'committed_simulated',
    },
  });
  assert.equal(rHashConflict.code, 'AMBIGUOUS_RETRY_OUTCOME');
});

// ---------------------------------------------------------------------------
// P6.13-13: Input immutability, hostile objects & static purity scan
// ---------------------------------------------------------------------------
test('P6.13-13: preserves deep-frozen immutability, rejects hostile objects, and passes purity scan', () => {
  const frozenReq = deepFreeze(makeRequest());
  const res = planPartialFulfilmentAndBackorders(frozenReq);
  assert.equal(res.ok, true);
  assert.equal(res.snapshot?.version, PARTIAL_FULFILMENT_VERSION);
  assert.equal(res.snapshot?.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.snapshot), true);

  const circular: Record<string, unknown> = { ...makeRequest() };
  circular.self = circular;
  const circRes = planPartialFulfilmentAndBackorders(
    circular as unknown as PartialFulfilmentPlanningRequest,
  );
  assert.equal(circRes.ok, false);
  assert.equal(circRes.diagnostics[0]?.code, 'UNSAFE_OBJECT_STRUCTURE');

  const srcPath = path.resolve(process.cwd(), 'server/sales/partialFulfilment.ts');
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
    assert.equal(pat.test(source), false, `Forbidden pattern found in partialFulfilment.ts: ${pat}`);
  }
});
