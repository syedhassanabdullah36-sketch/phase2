/**
 * Adversarial Contract & Controlled Boundary Tests for
 * `server/sales/cancellationReturns.ts` (P6.14).
 *
 * IMPORTANT: These tests verify pure deterministic cancellation planning,
 * multi-batch sales-return planning, disposition staging safety, linked
 * compensation planning, P5 approval / SoD checks, P6.08 pricing verification,
 * snapshot integrity/conservation verification, and fail-closed execution
 * boundaries ONLY. Controlled test doubles are NOT live PostgreSQL ACID tests,
 * post ZERO stock movements, release ZERO reservations, issue ZERO credit
 * notes, and authorize ZERO refunds.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, QUANTITY_SCALE } from '../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import { StockBucket } from '../src/shared/inventory.ts';
import type { ReservationId } from '../src/shared/inventoryReservation.ts';
import { RoundingMode, asPaisa } from '../src/shared/money.ts';
import type {
  CustomerId,
  PartyApprovalEvidenceRecord,
  PartyApprovalId,
  PartyId,
} from '../src/shared/partyIdentityContracts.ts';
import { ApprovalLifecycleStatus } from '../src/shared/procurementContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  SALES_PROVISIONAL_PERMISSIONS,
  type InvoiceId,
  type InvoiceLineId,
  type SaleId,
  type SaleLineId,
  type SalesApprovalEvidenceRef,
  type SalesApprovalRefId,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesPriceSnapshotId,
  type SalesReturnId,
  type SalesReturnLineId,
} from '../src/shared/salesOrderContracts.ts';
import {
  calculateSalesPricing,
  type ImmutablePricingCalculationSnapshot,
} from '../src/shared/salesPricingEngine.ts';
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
  CANCELLATION_RETURNS_VERSION,
  CancellationReturnCompensationCoordinator,
  buildCompensationPlan,
  planOrderCancellation,
  planSalesReturn,
  verifyCancellationPlanSnapshot,
  verifyCompensationPlanSnapshot,
  verifySalesReturnPlanSnapshot,
  type CompensationExecutionPorts,
  type OrderCancellationRequest,
  type SalesReturnPlanRequest,
} from '../server/sales/cancellationReturns.ts';

const TENANT = 'tenant-alpha';
const OTHER_TENANT = 'tenant-beta';
const PARTY = 'party-1' as PartyId;
const CUST = 'cust-1' as CustomerId;
const OTHER_CUST = 'cust-2' as CustomerId;
const CUST_REL = 'cust-rel-1' as CustomerRelationshipId;
const WH_1 = 'wh-main' as WarehouseId;
const WH_2 = 'wh-other' as WarehouseId;
const PROD_1 = 'prod-rice' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const ORDER_1 = 'so-1001' as SalesOrderId;
const ORDER_2 = 'so-2002' as SalesOrderId;
const LINE_1 = 'sol-01' as SalesOrderLineId;
const SALE_1 = 'sale-01' as SaleId;
const SALE_LINE_1 = 'salel-01' as SaleLineId;
const INV_1 = 'inv-01' as InvoiceId;
const INV_2 = 'inv-02' as InvoiceId;
const INV_LINE_1 = 'invl-01' as InvoiceLineId;
const RET_1 = 'ret-01' as SalesReturnId;
const RET_2 = 'ret-02' as SalesReturnId;
const RET_LINE_1 = 'retl-01' as SalesReturnLineId;
const RES_1 = 'res-01' as ReservationId;
const BATCH_A = 'BATCH-A' as BatchId;
const PRICE_SNAP_ID = 'psnap-1' as SalesPriceSnapshotId;

const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);
const HASH_3 = '3'.repeat(64);
const EVAL_ISO = '2026-06-15T12:00:00Z';

const PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'user-ops-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT,
  roleIds: ['sales_ops'],
  permissions: [
    SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL,
    SALES_PROVISIONAL_PERMISSIONS.RETURN_REQUEST,
    SALES_PROVISIONAL_PERMISSIONS.RETURN_APPROVE,
    SALES_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_INSPECT,
  ],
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

function buildPricingSnapshot(): ImmutablePricingCalculationSnapshot {
  const res = calculateSalesPricing({
    priceSnapshotId: PRICE_SNAP_ID,
    actor: {
      actorId: 'user-sales-1',
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT,
    },
    customer: {
      tenantId: TENANT,
      customerRelationshipId: CUST_REL,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: EVAL_ISO,
      commercialTermSnapshotId: null,
    },
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      roundingMode: RoundingMode.HalfUp,
      discountStackingMode: 'single_only',
      orderDiscountBasis: 'after_line_discounts',
    },
    taxMode: 'defer_null_unresolved_p6_od_04',
    lines: [
      {
        salesOrderLineId: LINE_1,
        lineNumber: 1,
        tenantId: TENANT,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        packagingId: null,
        packagingConversionRatio: null,
        orderedQty: asScaledQuantity(10_000n),
        unitListPricePaisa: asPaisa(10_000n),
        priceWindow: {
          validFromIso: '2026-06-01T00:00:00Z',
          validUntilIso: '2026-12-31T23:59:59Z',
        },
        currency: SUPPORTED_COST_CURRENCY,
        lineDiscounts: [],
        eligibleForOrderDiscount: true,
      },
    ],
    orderDiscount: null,
  });
  assert.equal(res.ok, true);
  return res.snapshot;
}

function makeApprovalRef(
  overrides: Partial<SalesApprovalEvidenceRef> = {},
  innerOverrides: Partial<PartyApprovalEvidenceRecord> = {},
): SalesApprovalEvidenceRef {
  const inner: PartyApprovalEvidenceRecord = {
    approvalId: 'p5-app-cancel-1' as PartyApprovalId,
    tenantId: TENANT,
    subjectType: 'customer_relationship_lifecycle',
    subjectId: CUST_REL,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: 'mgr-approver-1',
    submitterActorId: 'user-ops-1',
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Approved cancellation or return request',
    decidedAtIso: '2026-06-15T11:45:00Z',
    expiresAtIso: '2026-06-15T18:00:00Z',
    payloadHash: HASH_1,
    isPersistedAuditRecord: false,
    ...innerOverrides,
  };
  return {
    approvalRefId: 's-app-1' as SalesApprovalRefId,
    subjectType: 'order_cancellation',
    subjectId: ORDER_1,
    partyApprovalEvidence: inner,
    tenantId: TENANT,
    approvedByActorId: 'mgr-approver-1',
    approvedByActorKind: ActorKind.HumanUser,
    submittedByActorId: 'user-ops-1',
    status: 'approved',
    expiresAtIso: '2026-06-15T18:00:00Z',
    ...overrides,
  };
}

function makeCancelReq(
  overrides: Partial<OrderCancellationRequest> = {},
): OrderCancellationRequest {
  return {
    planId: 'canc-plan-1',
    idempotencyKey: 'idem-canc-1',
    requestHashSha256: HASH_1,
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: 'confirmed',
    partyId: PARTY,
    customerId: CUST,
    fulfilmentWarehouseId: WH_1,
    confirmedPricingSnapshot: buildPricingSnapshot(),
    reasonCode: 'CUSTOMER_REQUEST',
    reasonDetail: 'Customer cancelled remaining items prior to dispatch.',
    evaluatedAtIso: EVAL_ISO,
    approvalRef: makeApprovalRef({ subjectType: 'order_cancellation', subjectId: ORDER_1 }),
    priorCancellationKeys: [],
    lines: [
      {
        salesOrderLineId: LINE_1,
        tenantId: TENANT,
        salesOrderId: ORDER_1,
        warehouseId: WH_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        priceSnapshotId: PRICE_SNAP_ID,
        orderedQty: 10_000n,
        fulfilledQty: 0n,
        alreadyCancelledQty: 0n,
        requestedCancelQty: 10_000n,
        reservationId: RES_1,
      },
    ],
    ...overrides,
  };
}

function makeReturnReq(
  overrides: Partial<SalesReturnPlanRequest> = {},
): SalesReturnPlanRequest {
  return {
    planId: 'ret-plan-1',
    salesReturnId: RET_1,
    idempotencyKey: 'idem-ret-1',
    requestHashSha256: HASH_2,
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    partyId: PARTY,
    customerId: CUST,
    sourceOrderId: ORDER_1,
    sourceSaleId: SALE_1,
    sourceInvoiceId: INV_1,
    receivingWarehouseId: WH_1,
    currentStatus: 'pending_approval',
    targetStatus: 'approved',
    reasonCode: 'DAMAGED_IN_TRANSIT',
    reasonDetail: 'Part of shipment arrived damaged; remainder inspected.',
    evaluatedAtIso: EVAL_ISO,
    originalPricingSnapshot: buildPricingSnapshot(),
    approvalRef: makeApprovalRef({ subjectType: 'sales_return_approval', subjectId: RET_1 }),
    priorReturns: [],
    lines: [
      {
        salesReturnLineId: RET_LINE_1,
        sourceOrderLineId: LINE_1,
        sourceSaleLineId: SALE_LINE_1,
        sourceInvoiceLineId: INV_LINE_1,
        tenantId: TENANT,
        warehouseId: WH_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        batchId: BATCH_A,
        priceSnapshotId: PRICE_SNAP_ID,
        originalFulfilledQty: 10_000n,
        alreadyReturnedQty: 0n,
        requestedReturnQty: 5_000n,
        acceptedResalableQty: 2_000n,
        quarantineQty: 1_000n,
        damagedQty: 1_000n,
        expiredExcludedQty: 500n,
        rejectedQty: 500n,
      },
    ],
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
        connectionId: 'p614-test-conn',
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

const ALL_BOUND_PORTS: CompensationExecutionPorts = Object.freeze({
  stockLedger: { supportsSharedUnitOfWorkTx: true },
  reservation: { supportsSharedUnitOfWorkTx: true },
  salesOrder: { supportsSharedUnitOfWorkTx: true },
  salesReturn: { supportsSharedUnitOfWorkTx: true },
  creditNote: { supportsSharedUnitOfWorkTx: true },
  idempotency: { supportsSharedUnitOfWorkTx: true },
  auditOutbox: { supportsSharedUnitOfWorkTx: true },
});

const UNBOUND_PORTS: CompensationExecutionPorts = Object.freeze({
  stockLedger: { supportsSharedUnitOfWorkTx: false },
  reservation: { supportsSharedUnitOfWorkTx: false },
  salesOrder: { supportsSharedUnitOfWorkTx: true },
  salesReturn: { supportsSharedUnitOfWorkTx: true },
  creditNote: { supportsSharedUnitOfWorkTx: true },
  idempotency: { supportsSharedUnitOfWorkTx: true },
  auditOutbox: { supportsSharedUnitOfWorkTx: true },
});

// ---------------------------------------------------------------------------
// P6.14-01: Pre-confirmation vs post-confirmation & terminal states
// ---------------------------------------------------------------------------
test('P6.14-01: distinguishes pre- and post-confirmation cancellation and rejects terminal states', () => {
  const pre = planOrderCancellation(
    makeCancelReq({
      orderStatus: 'draft',
      confirmedPricingSnapshot: null,
      approvalRef: null,
    }),
  );
  assert.equal(pre.ok, true);
  assert.equal(pre.stage, 'pre_confirmation');
  assert.deepEqual(pre.snapshot?.requiredCompensationActions, []);
  assert.equal(verifyCancellationPlanSnapshot(pre.snapshot).valid, true);

  const post = planOrderCancellation(makeCancelReq({ orderStatus: 'confirmed' }));
  assert.equal(post.ok, true);
  assert.equal(post.stage, 'post_confirmation');
  assert.deepEqual(post.snapshot?.requiredCompensationActions, ['release_p35_reservation_full']);
  assert.equal(post.snapshot?.quantityScale, QUANTITY_SCALE);
  assert.equal(post.isCancellationExecuted, false);
  assert.equal(post.isReservationReleased, false);
  assert.equal(post.isStockMovementPosted, false);
  assert.equal(verifyCancellationPlanSnapshot(post.snapshot).valid, true);

  for (const term of ['fulfilled', 'cancelled'] as const) {
    const res = planOrderCancellation(makeCancelReq({ orderStatus: term }));
    assert.equal(res.ok, false);
    assert.equal(res.diagnostics[0]?.code, 'ORDER_TERMINAL_STATE');
  }
});

// ---------------------------------------------------------------------------
// P6.14-02: Cancellation after partial fulfilment
// ---------------------------------------------------------------------------
test('P6.14-02: cancels only unfulfilled balance after partial fulfilment and preserves dispatched sales', () => {
  const res = planOrderCancellation(
    makeCancelReq({
      orderStatus: 'partially_fulfilled',
      approvalRef: makeApprovalRef({ subjectType: 'partial_fulfilment_closure', subjectId: ORDER_1 }),
      lines: [
        {
          salesOrderLineId: LINE_1,
          tenantId: TENANT,
          salesOrderId: ORDER_1,
          warehouseId: WH_1,
          productId: PROD_1,
          baseUnitId: UNIT_KG,
          priceSnapshotId: PRICE_SNAP_ID,
          orderedQty: 10_000n,
          fulfilledQty: 4_000n,
          alreadyCancelledQty: 0n,
          requestedCancelQty: 6_000n,
          reservationId: RES_1,
        },
      ],
    }),
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.snapshot?.requiredCompensationActions, [
    'release_p35_reservation_unconsumed_only',
    'preserve_dispatched_sales',
  ]);
  assert.equal(res.snapshot?.totals.totalFulfilledQtyScaled, '4000');
  assert.equal(res.snapshot?.totals.totalRequestedCancelQtyScaled, '6000');
  assert.equal(res.snapshot?.totals.totalRemainingOpenQtyScaled, '0');
  assert.equal(verifyCancellationPlanSnapshot(res.snapshot).valid, true);
});

// ---------------------------------------------------------------------------
// P6.14-03: Attempts to cancel fulfilled quantities or negative values
// ---------------------------------------------------------------------------
test('P6.14-03: rejects cancellation overlapping fulfilled quantities or negative quantities', () => {
  const overlap = planOrderCancellation(
    makeCancelReq({
      orderStatus: 'partially_fulfilled',
      approvalRef: makeApprovalRef({ subjectType: 'partial_fulfilment_closure', subjectId: ORDER_1 }),
      lines: [
        {
          salesOrderLineId: LINE_1,
          tenantId: TENANT,
          salesOrderId: ORDER_1,
          warehouseId: WH_1,
          productId: PROD_1,
          baseUnitId: UNIT_KG,
          priceSnapshotId: PRICE_SNAP_ID,
          orderedQty: 10_000n,
          fulfilledQty: 4_000n,
          alreadyCancelledQty: 0n,
          requestedCancelQty: 6_001n,
          reservationId: RES_1,
        },
      ],
    }),
  );
  assert.equal(overlap.ok, false);
  assert.equal(overlap.diagnostics[0]?.code, 'CANCELLATION_OVERLAPS_FULFILLED');

  const neg = planOrderCancellation(
    makeCancelReq({
      lines: [{ ...makeCancelReq().lines[0], requestedCancelQty: -100n }],
    }),
  );
  assert.equal(neg.ok, false);
  assert.equal(neg.diagnostics[0]?.code, 'NEGATIVE_QUANTITY_FORBIDDEN');
});

// ---------------------------------------------------------------------------
// P6.14-04: Repeated cancellation commands & ambiguous retries
// ---------------------------------------------------------------------------
test('P6.14-04: rejects duplicate and ambiguous cancellation commands', () => {
  const dup = planOrderCancellation(
    makeCancelReq({
      priorCancellationKeys: [
        { idempotencyKey: 'idem-canc-1', requestHashSha256: HASH_1, outcome: 'committed_simulated' },
      ],
    }),
  );
  assert.equal(dup.ok, false);
  assert.equal(dup.diagnostics[0]?.code, 'DUPLICATE_CANCELLATION_COMMAND');

  const ambig = planOrderCancellation(
    makeCancelReq({
      priorCancellationKeys: [
        { idempotencyKey: 'idem-canc-1', requestHashSha256: HASH_1, outcome: 'ambiguous_unknown' },
      ],
    }),
  );
  assert.equal(ambig.ok, false);
  assert.equal(ambig.diagnostics[0]?.code, 'AMBIGUOUS_RETRY_OUTCOME');
});

// ---------------------------------------------------------------------------
// P6.14-05 & P6.14-06: Multi-batch returns, exceeding fulfilled, bad disposition
// ---------------------------------------------------------------------------
test('P6.14-05/06: supports multiple partial return batches and rejects over-returns and disposition mismatches', () => {
  const batch2 = planSalesReturn(
    makeReturnReq({
      salesReturnId: RET_2,
      idempotencyKey: 'idem-ret-2',
      requestHashSha256: HASH_3,
      approvalRef: makeApprovalRef({ subjectType: 'sales_return_approval', subjectId: RET_2 }),
      priorReturns: [
        {
          salesReturnId: RET_1,
          idempotencyKey: 'idem-ret-1',
          requestHashSha256: HASH_2,
          tenantId: TENANT,
          sourceOrderId: ORDER_1,
          sourceSaleId: SALE_1,
          sourceInvoiceId: INV_1,
          customerId: CUST,
          status: 'completed',
          lines: [{ sourceSaleLineId: SALE_LINE_1, returnedQty: 5_000n }],
        },
      ],
      lines: [
        {
          ...makeReturnReq().lines[0],
          alreadyReturnedQty: 5_000n,
          requestedReturnQty: 3_000n,
          acceptedResalableQty: 1_500n,
          quarantineQty: 500n,
          damagedQty: 1_000n,
          expiredExcludedQty: 0n,
          rejectedQty: 0n,
        },
      ],
    }),
  );
  assert.equal(batch2.ok, true);
  assert.equal(batch2.snapshot?.linePlans[0]?.remainingReturnableAfterQtyScaled, '2000');
  assert.equal(verifySalesReturnPlanSnapshot(batch2.snapshot).valid, true);

  const overReturn = planSalesReturn(
    makeReturnReq({
      salesReturnId: RET_2,
      idempotencyKey: 'idem-ret-over',
      approvalRef: makeApprovalRef({ subjectType: 'sales_return_approval', subjectId: RET_2 }),
      priorReturns: [
        {
          salesReturnId: RET_1,
          idempotencyKey: 'idem-ret-1',
          requestHashSha256: HASH_2,
          tenantId: TENANT,
          sourceOrderId: ORDER_1,
          sourceSaleId: SALE_1,
          sourceInvoiceId: INV_1,
          customerId: CUST,
          status: 'completed',
          lines: [{ sourceSaleLineId: SALE_LINE_1, returnedQty: 6_000n }],
        },
      ],
      lines: [{ ...makeReturnReq().lines[0], alreadyReturnedQty: 6_000n, requestedReturnQty: 5_000n }],
    }),
  );
  assert.equal(overReturn.ok, false);
  assert.equal(overReturn.diagnostics[0]?.code, 'RETURN_EXCEEDS_FULFILLED');

  const badDisp = planSalesReturn(
    makeReturnReq({
      lines: [{ ...makeReturnReq().lines[0], damagedQty: 999n }],
    }),
  );
  assert.equal(badDisp.ok, false);
  assert.equal(badDisp.diagnostics[0]?.code, 'RETURN_DISPOSITION_SUM_MISMATCH');
});

// ---------------------------------------------------------------------------
// P6.14-07: Cross-tenant/customer/order/invoice/warehouse substitution
// ---------------------------------------------------------------------------
test('P6.14-07: rejects cross-tenant, customer, order, invoice, and warehouse substitutions', () => {
  assert.equal(
    planSalesReturn(
      makeReturnReq({
        priorReturns: [
          {
            salesReturnId: RET_2,
            idempotencyKey: 'idem-x',
            requestHashSha256: HASH_3,
            tenantId: OTHER_TENANT,
            sourceOrderId: ORDER_1,
            sourceSaleId: SALE_1,
            sourceInvoiceId: INV_1,
            customerId: CUST,
            status: 'approved',
            lines: [],
          },
        ],
      }),
    ).diagnostics[0]?.code,
    'TENANT_MISMATCH',
  );

  assert.equal(
    planSalesReturn(
      makeReturnReq({
        priorReturns: [
          {
            salesReturnId: RET_2,
            idempotencyKey: 'idem-x',
            requestHashSha256: HASH_3,
            tenantId: TENANT,
            sourceOrderId: ORDER_2,
            sourceSaleId: SALE_1,
            sourceInvoiceId: INV_1,
            customerId: CUST,
            status: 'approved',
            lines: [],
          },
        ],
      }),
    ).diagnostics[0]?.code,
    'IDENTITY_MISMATCH',
  );

  assert.equal(
    planSalesReturn(
      makeReturnReq({
        priorReturns: [
          {
            salesReturnId: RET_2,
            idempotencyKey: 'idem-x',
            requestHashSha256: HASH_3,
            tenantId: TENANT,
            sourceOrderId: ORDER_1,
            sourceSaleId: SALE_1,
            sourceInvoiceId: INV_2,
            customerId: OTHER_CUST,
            status: 'approved',
            lines: [],
          },
        ],
      }),
    ).diagnostics[0]?.code,
    'IDENTITY_MISMATCH',
  );

  assert.equal(
    planSalesReturn(
      makeReturnReq({ lines: [{ ...makeReturnReq().lines[0], warehouseId: WH_2 }] }),
    ).diagnostics[0]?.code,
    'CROSS_WAREHOUSE_SUBSTITUTION_FORBIDDEN',
  );
});

// ---------------------------------------------------------------------------
// P6.14-08: Missing or tampered pricing evidence
// ---------------------------------------------------------------------------
test('P6.14-08: rejects missing or tampered P6.08 pricing snapshots', () => {
  const noPrice = planOrderCancellation(makeCancelReq({ confirmedPricingSnapshot: null }));
  assert.equal(noPrice.ok, false);
  assert.equal(noPrice.diagnostics[0]?.code, 'PRICING_SNAPSHOT_INVALID_OR_MISSING');

  const tampered = { ...structuredClone(buildPricingSnapshot()), integrityDigest: 'f'.repeat(32) };
  const badRet = planSalesReturn(
    makeReturnReq({
      originalPricingSnapshot: tampered as unknown as ImmutablePricingCalculationSnapshot,
    }),
  );
  assert.equal(badRet.ok, false);
  assert.equal(badRet.diagnostics[0]?.code, 'PRICING_SNAPSHOT_INVALID_OR_MISSING');
});

// ---------------------------------------------------------------------------
// P6.14-09: Missing, expired, invalid, SoD-violating & AI approval evidence
// ---------------------------------------------------------------------------
test('P6.14-09: enforces P5 approval validation, expiry, SoD, NO_AI, and ignores caller booleans', () => {
  const missing = planOrderCancellation(makeCancelReq({ approvalRef: null, ownerApprovalClaim: true }));
  assert.equal(missing.ok, false);
  assert.equal(missing.diagnostics[0]?.code, 'APPROVAL_MISSING_OR_INVALID');

  const expired = planOrderCancellation(
    makeCancelReq({ approvalRef: makeApprovalRef({ expiresAtIso: '2026-06-15T11:00:00Z' }) }),
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.diagnostics[0]?.code, 'APPROVAL_EXPIRED');

  const sod = planOrderCancellation(
    makeCancelReq({
      approvalRef: makeApprovalRef(
        { approvedByActorId: 'user-ops-1' },
        { approverActorId: 'user-ops-1' },
      ),
    }),
  );
  assert.equal(sod.ok, false);
  assert.equal(sod.diagnostics[0]?.code, 'SEGREGATION_OF_DUTIES_VIOLATION');

  const aiPrincipal: AuthPrincipal = { ...PRINCIPAL, actorKind: ActorKind.AiAgent };
  const aiCancel = planOrderCancellation(makeCancelReq({ principal: aiPrincipal }));
  assert.equal(aiCancel.ok, false);
  assert.equal(aiCancel.diagnostics[0]?.code, 'AI_ACTOR_FORBIDDEN');
});

// ---------------------------------------------------------------------------
// P6.14-10 & P6.14-11: Stock safety, credit-note/refund separation, duplicates
// ---------------------------------------------------------------------------
test('P6.14-10/11: stages all returned goods Unavailable, separates credit note & refund, rejects duplicate compensations', () => {
  const ret = planSalesReturn(makeReturnReq());
  assert.equal(ret.ok, true);
  assert.equal(ret.goodsAutomaticallySaleable, false);
  assert.equal(ret.createsCreditNoteAutomatically, false);
  assert.equal(ret.impliesRefundAuthorization, false);
  assert.equal(ret.originalInvoiceMutated, false);
  assert.equal(ret.originalPricingSnapshotMutated, false);
  assert.equal(ret.snapshot?.linePlans[0]?.stagedTargetBucket, StockBucket.Unavailable);
  assert.equal(ret.snapshot?.linePlans[0]?.automaticallyBecomesSaleable, false);

  const comp = buildCompensationPlan({
    compensationPlanId: 'comp-1',
    compensationIdempotencyKey: 'idem-comp-1',
    sourceSnapshot: ret.snapshot!,
    requiresCreditNoteDraft: true,
    requiresArAdjustment: true,
    requiresRefundEvaluation: true,
    priorCompensationKeys: [],
  });
  assert.equal(comp.ok, true);
  assert.equal(comp.snapshot?.deletesPostedRecords, false);
  assert.equal(comp.snapshot?.rewritesLedgerEntries, false);
  assert.equal(comp.snapshot?.creditNoteImpliesRefund, false);
  assert.equal(comp.snapshot?.actions.length, 4);
  assert.equal(verifyCompensationPlanSnapshot(comp.snapshot).valid, true);

  const dupComp = buildCompensationPlan({
    compensationPlanId: 'comp-2',
    compensationIdempotencyKey: 'idem-comp-1',
    sourceSnapshot: ret.snapshot!,
    requiresCreditNoteDraft: false,
    requiresArAdjustment: false,
    requiresRefundEvaluation: false,
    priorCompensationKeys: ['idem-comp-1'],
  });
  assert.equal(dupComp.ok, false);
  assert.equal(dupComp.diagnostics[0]?.code, 'DUPLICATE_COMPENSATION_COMMAND');
});

// ---------------------------------------------------------------------------
// P6.14-12: Snapshot verifiers catch tampering and unsafe claims
// ---------------------------------------------------------------------------
test('P6.14-12: snapshot verifiers catch tampered digests, unsafe buckets, and forged flags', () => {
  const ret = planSalesReturn(makeReturnReq());
  assert.ok(ret.snapshot);

  const unsafeBucket = structuredClone(ret.snapshot) as unknown as {
    linePlans: { stagedTargetBucket: string }[];
  };
  unsafeBucket.linePlans[0].stagedTargetBucket = StockBucket.Available;
  assert.equal(verifySalesReturnPlanSnapshot(unsafeBucket).valid, false);

  const forgedRefund = { ...structuredClone(ret.snapshot), impliesRefundAuthorization: true };
  assert.equal(verifySalesReturnPlanSnapshot(forgedRefund).valid, false);

  const badVer = { ...structuredClone(ret.snapshot), version: 'p6.00.legacy' };
  assert.equal(verifySalesReturnPlanSnapshot(badVer).diagnostics[0]?.code, 'SNAPSHOT_VERSION_UNSUPPORTED');
});

// ---------------------------------------------------------------------------
// P6.14-13: Fail-closed coordinator & canonical P6.05 lock order
// ---------------------------------------------------------------------------
test('P6.14-13: CancellationReturnCompensationCoordinator fails closed with zero mutations across all gates', async () => {
  const ret = planSalesReturn(makeReturnReq());
  assert.ok(ret.snapshot);
  const comp = buildCompensationPlan({
    compensationPlanId: 'comp-exec-1',
    compensationIdempotencyKey: 'idem-comp-exec',
    sourceSnapshot: ret.snapshot,
    requiresCreditNoteDraft: true,
    requiresArAdjustment: true,
    requiresRefundEvaluation: true,
    priorCompensationKeys: [],
  });
  assert.ok(comp.snapshot);

  const blockedCoord = new CancellationReturnCompensationCoordinator(
    createBlockedPostgresUnitOfWork(),
    ALL_BOUND_PORTS,
  );
  const rBlocked = await blockedCoord.executeCompensation({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    salesOrderId: ORDER_1,
    warehouseId: WH_1,
    compensationSnapshot: comp.snapshot,
    idempotencyKey: 'idem-run-1',
    requestHashSha256: HASH_1,
    reservationIds: [RES_1],
    productIds: [PROD_1],
    batchIds: [BATCH_A],
    ownerRatificationClaim: true,
  });
  assert.equal(rBlocked.ok, false);
  assert.equal(rBlocked.code, 'NO_AUTHORITATIVE_DATABASE');
  assert.equal(rBlocked.mutationsPerformed, false);
  assert.equal(rBlocked.isStockMovementPosted, false);
  assert.equal(rBlocked.isCreditNoteIssued, false);
  assert.equal(rBlocked.isRefundAuthorized, false);
  assert.deepEqual(
    rBlocked.canonicalLockOrder.map((k) => k.scope),
    ['idempotency', 'sales_order', 'reservation', 'stock_reversal', 'product', 'batch'],
  );

  const unboundCoord = new CancellationReturnCompensationCoordinator(
    createControlledTestUow(),
    UNBOUND_PORTS,
  );
  const rUnbound = await unboundCoord.executeCompensation({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    salesOrderId: ORDER_1,
    warehouseId: WH_1,
    compensationSnapshot: comp.snapshot,
    idempotencyKey: 'idem-run-2',
    requestHashSha256: HASH_2,
    reservationIds: [RES_1],
    productIds: [PROD_1],
    batchIds: [BATCH_A],
  });
  assert.equal(rUnbound.code, 'SHARED_TX_PARTICIPATION_UNAVAILABLE');
  assert.equal(rUnbound.mutationsPerformed, false);

  const boundCoord = new CancellationReturnCompensationCoordinator(
    createControlledTestUow(),
    ALL_BOUND_PORTS,
  );
  const rPolicy = await boundCoord.executeCompensation({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    salesOrderId: ORDER_1,
    warehouseId: WH_1,
    compensationSnapshot: comp.snapshot,
    idempotencyKey: 'idem-run-3',
    requestHashSha256: HASH_3,
    reservationIds: [RES_1],
    productIds: [PROD_1],
    batchIds: [BATCH_A],
    ownerRatificationClaim: true,
  });
  assert.equal(rPolicy.status, 'blocked_unresolved_policy');
  assert.equal(rPolicy.code, 'POLICY_GATE_UNRESOLVED');
  assert.ok(rPolicy.blockedDecisionIds.includes('P6-OD-07'));
  assert.equal(rPolicy.mutationsPerformed, false);

  const rAmbig = await boundCoord.executeCompensation({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    salesOrderId: ORDER_1,
    warehouseId: WH_1,
    compensationSnapshot: comp.snapshot,
    idempotencyKey: 'idem-run-4',
    requestHashSha256: HASH_3,
    reservationIds: [RES_1],
    productIds: [PROD_1],
    batchIds: [BATCH_A],
    knownIdempotencyOutcome: {
      idempotencyKey: 'idem-run-4',
      requestHashSha256: HASH_3,
      outcome: 'ambiguous_unknown',
    },
  });
  assert.equal(rAmbig.code, 'AMBIGUOUS_RETRY_OUTCOME');
  assert.equal(rAmbig.mutationsPerformed, false);
});

// ---------------------------------------------------------------------------
// P6.14-14: Immutability, hostile input & runtime purity scan
// ---------------------------------------------------------------------------
test('P6.14-14: preserves deep-frozen immutability, rejects hostile objects, and passes purity scan', () => {
  const frozenCancel = deepFreeze(makeCancelReq());
  const cRes = planOrderCancellation(frozenCancel);
  assert.equal(cRes.ok, true);
  assert.equal(cRes.snapshot?.version, CANCELLATION_RETURNS_VERSION);
  assert.equal(cRes.snapshot?.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(Object.isFrozen(cRes), true);
  assert.equal(Object.isFrozen(cRes.snapshot), true);

  const frozenReturn = deepFreeze(makeReturnReq());
  const rRes = planSalesReturn(frozenReturn);
  assert.equal(rRes.ok, true);
  assert.equal(Object.isFrozen(rRes.snapshot), true);

  const circular: Record<string, unknown> = { ...makeCancelReq() };
  circular.self = circular;
  assert.equal(
    planOrderCancellation(circular as unknown as OrderCancellationRequest).diagnostics[0]?.code,
    'UNSAFE_OBJECT_STRUCTURE',
  );

  const srcPath = path.resolve(process.cwd(), 'server/sales/cancellationReturns.ts');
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
    assert.equal(pat.test(source), false, `Forbidden pattern found in cancellationReturns.ts: ${pat}`);
  }
});
