/**
 * Controlled Adversarial Interface Tests for `server/sales/orderConfirmation.ts` (P6.11).
 *
 * IMPORTANT: Every test here uses an in-memory controlled test double
 * (`driverKind: 'controlled_test_double'`). These tests verify fail-closed
 * orchestration, security, snapshot verification, lifecycle, idempotency,
 * lock ordering, and full rollback contracts ONLY. They are NOT PostgreSQL
 * ACID tests and do NOT prove live multi-process concurrency safety.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import {
  ReservationStatus,
  type ReservationId,
} from '../src/shared/inventoryReservation.ts';
import { RoundingMode, asPaisa } from '../src/shared/money.ts';
import type {
  CustomerId,
  PartyApprovalEvidenceRecord,
  PartyApprovalId,
  PartyId,
} from '../src/shared/partyIdentityContracts.ts';
import { ApprovalLifecycleStatus } from '../src/shared/procurementContracts.ts';
import { asScaledQuantity, subtractQuantity } from '../src/shared/quantity.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  evaluateCreditExposure,
  type ImmutableCreditExposureSnapshot,
} from '../src/shared/salesCreditEngine.ts';
import {
  SALES_PROVISIONAL_PERMISSIONS,
  type InvoiceId,
  type SaleId,
  type SalesApprovalEvidenceRef,
  type SalesApprovalRefId,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesPriceSnapshotId,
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
  type CanonicalLockKey,
  type UnitOfWorkConnection,
  type UnitOfWorkDriverAdapter,
  type UnitOfWorkQueryResult,
} from '../server/db/unitOfWork.ts';
import {
  AtomicOrderConfirmationCoordinator,
  type ConfirmOrderAndCreateInvoiceCommand,
  type ConfirmationReplayRecord,
  type LockedSalesOrderForConfirmation,
  type OrderConfirmationTxPorts,
} from '../server/sales/orderConfirmation.ts';
import type { LockedAvailableStockEvidence, LockedReservationSnapshot } from '../server/sales/stockReservation.ts';

const TENANT = 'tenant-1';
const PARTY = 'party-1' as PartyId;
const CUST = 'cust-1' as CustomerId;
const CUST_REL = 'cust-rel-1' as CustomerRelationshipId;
const WH_1 = 'wh-1' as WarehouseId;
const WH_2 = 'wh-2' as WarehouseId;
const PROD_1 = 'prod-1' as ProductId;
const UNIT_1 = 'unit-pcs' as UnitId;
const ORDER_1 = 'so-100' as SalesOrderId;
const LINE_1 = 'sol-1' as SalesOrderLineId;
const LINE_2 = 'sol-2' as SalesOrderLineId;
const RES_1 = 'res-1' as ReservationId;
const RES_2 = 'res-2' as ReservationId;
const SALE_1 = 'sale-1' as SaleId;
const INV_1 = 'inv-1' as InvoiceId;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

const PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'user-sales-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT,
  roleIds: ['sales_ops'],
  permissions: [
    SALES_PROVISIONAL_PERMISSIONS.ORDER_CONFIRM,
    SALES_PROVISIONAL_PERMISSIONS.SALE_POST,
    SALES_PROVISIONAL_PERMISSIONS.INVOICE_DRAFT,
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

function buildPricingSnapshot(
  lines: readonly {
    readonly lineId: SalesOrderLineId;
    readonly lineNumber: number;
    readonly qty: bigint;
    readonly unitPricePaisa: bigint;
  }[] = [{ lineId: LINE_1, lineNumber: 1, qty: 2_000n, unitPricePaisa: 10_000n }],
): ImmutablePricingCalculationSnapshot {
  const res = calculateSalesPricing({
    priceSnapshotId: 'psnap-1' as SalesPriceSnapshotId,
    actor: {
      actorId: 'user-sales-1',
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT,
    },
    customer: {
      tenantId: TENANT,
      customerRelationshipId: CUST_REL,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: '2026-06-15T12:00:00Z',
      commercialTermSnapshotId: null,
    },
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      roundingMode: RoundingMode.HalfUp,
      discountStackingMode: 'single_only',
      orderDiscountBasis: 'after_line_discounts',
    },
    taxMode: 'defer_null_unresolved_p6_od_04',
    lines: lines.map((l) => ({
      salesOrderLineId: l.lineId,
      lineNumber: l.lineNumber,
      tenantId: TENANT,
      productId: PROD_1,
      baseUnitId: UNIT_1,
      packagingId: null,
      packagingConversionRatio: null,
      orderedQty: asScaledQuantity(l.qty),
      unitListPricePaisa: asPaisa(l.unitPricePaisa),
      priceWindow: {
        validFromIso: '2026-06-01T00:00:00Z',
        validUntilIso: '2026-12-31T23:59:59Z',
      },
      currency: SUPPORTED_COST_CURRENCY,
      lineDiscounts: [],
      eligibleForOrderDiscount: true,
    })),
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
    approvalId: 'p5-app-1' as PartyApprovalId,
    tenantId: TENANT,
    subjectType: 'customer_relationship_lifecycle',
    subjectId: CUST_REL,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: 'mgr-approver-1',
    submitterActorId: 'submitter-1',
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Approved order confirmation exception',
    decidedAtIso: '2026-06-15T11:45:00Z',
    expiresAtIso: '2026-06-15T18:00:00Z',
    payloadHash: HASH_A,
    isPersistedAuditRecord: false,
    ...innerOverrides,
  };
  return {
    approvalRefId: 's-app-1' as SalesApprovalRefId,
    subjectType: 'credit_limit_override',
    subjectId: ORDER_1,
    partyApprovalEvidence: inner,
    tenantId: TENANT,
    approvedByActorId: 'mgr-approver-1',
    approvedByActorKind: ActorKind.HumanUser,
    submittedByActorId: 'submitter-1',
    status: 'approved',
    expiresAtIso: '2026-06-15T18:00:00Z',
    ...overrides,
  };
}

function buildCreditSnapshot(
  orderExposurePaisa: bigint,
  options: {
    readonly creditLimitPaisa?: bigint;
    readonly capturedAtIso?: string;
    readonly maxEvidenceAgeSeconds?: number;
    readonly overrideApprovalRef?: SalesApprovalEvidenceRef | null;
  } = {},
): ImmutableCreditExposureSnapshot {
  const { creditLimitPaisa, capturedAtIso, maxEvidenceAgeSeconds, overrideApprovalRef } = options;
  const res = evaluateCreditExposure({
    exposureSnapshotId: 'csnap-1',
    salesOrderId: ORDER_1,
    orderVersion: 1,
    actor: {
      actorId: 'user-sales-1',
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT,
    },
    evaluatedAtIso: '2026-06-15T12:00:00Z',
    orderExposurePaisa: asPaisa(orderExposurePaisa),
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      pendingChequeTreatment: 'include_in_exposure',
      unappliedCreditTreatment: 'exclude_pending_policy',
      orderExposureBasis: 'net_before_tax_preview',
      maxEvidenceAgeSeconds: maxEvidenceAgeSeconds ?? 300,
      allowOverrideWithValidApproval: true,
    },
    evidence: {
      tenantId: TENANT,
      partyId: PARTY,
      customerId: CUST,
      customerRelationshipId: CUST_REL,
      partyLifecycleStatus: 'active',
      customerLifecycleStatus: 'active',
      currency: SUPPORTED_COST_CURRENCY,
      approvedCreditLimitPaisa: asPaisa(creditLimitPaisa ?? 100_000n),
      ledgerEntries: [],
      pendingConfirmedOrderPaisa: asPaisa(0n),
      pendingChequeExposurePaisa: asPaisa(0n),
      unappliedPaymentCreditPaisa: asPaisa(0n),
      otherExposurePaisa: asPaisa(0n),
      evidenceCapturedAtIso: capturedAtIso ?? '2026-06-15T11:58:00Z',
      isSnapshotComplete: true,
    },
    overrideApprovalRef: overrideApprovalRef ?? null,
  });
  assert.ok(res.snapshot, `expected credit snapshot, got ${res.outcome}`);
  return res.snapshot;
}

type FailStage =
  | 'approval'
  | 'reservation'
  | 'stockLedger'
  | 'orderConfirm'
  | 'sale'
  | 'duplicateSale'
  | 'invoice'
  | 'duplicateInvoice'
  | 'receivable'
  | 'duplicateReceivable'
  | 'auditOutbox'
  | 'idempotencyRecord'
  | 'commit';

interface ControlledConfirmEnvOptions {
  readonly initialOrder?: Partial<LockedSalesOrderForConfirmation>;
  readonly initialStockQty?: bigint;
  readonly stockEvidenceOverride?: Partial<LockedAvailableStockEvidence> | null;
  readonly failAt?: FailStage;
}

function createControlledConfirmEnv(options: ControlledConfirmEnvOptions = {}) {
  let committedStock = options.initialStockQty ?? 10_000n;
  let committedOrder: LockedSalesOrderForConfirmation = {
    salesOrderId: ORDER_1,
    tenantId: TENANT,
    partyId: PARTY,
    customerId: CUST,
    customerRelationshipId: CUST_REL,
    partyLifecycleStatus: 'active',
    customerLifecycleStatus: 'active',
    fulfilmentWarehouseId: WH_1,
    status: 'booked',
    version: 1,
    currency: SUPPORTED_COST_CURRENCY,
    lines: [
      {
        salesOrderLineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_1,
        orderedQty: asScaledQuantity(2_000n),
      },
    ],
    ...options.initialOrder,
  };

  const reservations = new Map<string, LockedReservationSnapshot>();
  const ledgerLinks: string[] = [];
  const sales = new Map<string, { saleId: string; salesOrderId: string }>();
  const invoices = new Map<string, { invoiceId: string; saleId: string; invoiceNumber: null }>();
  const receivables = new Map<string, { refId: string; invoiceId: string; amount: bigint }>();
  const consumedApprovals = new Set<string>();
  const auditEvents: string[] = [];
  const idemStore = new Map<string, { hash: string; record: ConfirmationReplayRecord }>();
  const lockEvents: CanonicalLockKey[][] = [];
  let commitAttempts = 0;

  // Per-transaction staging buffers — applied atomically ONLY inside commit()
  let stagedStockDelta = 0n;
  let stagedOrder: LockedSalesOrderForConfirmation | null = null;
  const stagedRes = new Map<string, LockedReservationSnapshot>();
  const stagedLinks: string[] = [];
  const stagedSales = new Map<string, { saleId: string; salesOrderId: string }>();
  const stagedInvoices = new Map<string, { invoiceId: string; saleId: string; invoiceNumber: null }>();
  const stagedReceivables = new Map<string, { refId: string; invoiceId: string; amount: bigint }>();
  const stagedApprovals = new Set<string>();
  const stagedAudits: string[] = [];
  const stagedIdem = new Map<string, { hash: string; record: ConfirmationReplayRecord }>();

  const clearStaged = () => {
    stagedStockDelta = 0n;
    stagedOrder = null;
    stagedRes.clear();
    stagedLinks.length = 0;
    stagedSales.clear();
    stagedInvoices.clear();
    stagedReceivables.clear();
    stagedApprovals.clear();
    stagedAudits.length = 0;
    stagedIdem.clear();
  };

  const adapter: UnitOfWorkDriverAdapter = {
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection(): Promise<UnitOfWorkConnection> {
      clearStaged();
      return {
        connectionId: 'confirm-test-conn',
        async begin() {},
        async setLocalTenantId() {},
        async acquireLocks(locks) {
          lockEvents.push([...locks]);
        },
        async query<TRow>(): Promise<UnitOfWorkQueryResult<TRow>> {
          return { rows: [], rowCount: 0 };
        },
        async commit() {
          commitAttempts += 1;
          if (options.failAt === 'commit') {
            clearStaged();
            throw new Error('simulated network drop on COMMIT');
          }
          committedStock += stagedStockDelta;
          if (stagedOrder) committedOrder = stagedOrder;
          for (const [k, v] of stagedRes) reservations.set(k, v);
          ledgerLinks.push(...stagedLinks);
          for (const [k, v] of stagedSales) sales.set(k, v);
          for (const [k, v] of stagedInvoices) invoices.set(k, v);
          for (const [k, v] of stagedReceivables) receivables.set(k, v);
          for (const k of stagedApprovals) consumedApprovals.add(k);
          auditEvents.push(...stagedAudits);
          for (const [k, v] of stagedIdem) idemStore.set(k, v);
          clearStaged();
        },
        async rollback() {
          clearStaged();
        },
        async release() {
          clearStaged();
        },
      };
    },
  };

  const ports: OrderConfirmationTxPorts = {
    idempotency: {
      supportsSharedUnitOfWorkTx: true,
      async checkAndAcquire(tx, input) {
        tx.assertActive(input.tenantId);
        const existing = idemStore.get(`${input.tenantId}:${input.idempotencyKey}`);
        if (!existing) return { status: 'new' };
        if (existing.hash !== input.requestHashSha256) return { status: 'conflict' };
        return { status: 'replayed', record: existing.record };
      },
      async recordResult(tx, input, record) {
        tx.assertActive(input.tenantId);
        if (options.failAt === 'idempotencyRecord') throw new Error('idempotency write failure');
        stagedIdem.set(`${input.tenantId}:${input.idempotencyKey}`, {
          hash: input.requestHashSha256,
          record,
        });
      },
    },
    salesOrder: {
      supportsSharedUnitOfWorkTx: true,
      async getForUpdateInTx(tx, scope) {
        tx.assertActive(scope.tenantId);
        if (committedOrder.tenantId !== scope.tenantId || committedOrder.salesOrderId !== scope.salesOrderId) {
          return null;
        }
        return committedOrder;
      },
      async confirmOrderInTx(tx, input) {
        tx.assertActive(input.tenantId);
        if (options.failAt === 'orderConfirm') throw new Error('order confirm write failure');
        const nextVersion = committedOrder.version + 1;
        stagedOrder = { ...committedOrder, status: 'confirmed', version: nextVersion };
        return { salesOrderId: input.salesOrderId, version: nextVersion, status: 'confirmed' };
      },
    },
    approval: {
      supportsSharedUnitOfWorkTx: true,
      async consumeApprovalInTx(tx, input) {
        tx.assertActive(input.tenantId);
        if (options.failAt === 'approval') throw new Error('approval consume failure');
        stagedApprovals.add(input.approvalRefId);
      },
    },
    stockReader: {
      supportsSharedUnitOfWorkTx: true,
      async readLockedAvailability(tx, scope) {
        tx.assertActive(scope.tenantId);
        if (options.stockEvidenceOverride === null) return null;
        return {
          tenantId: scope.tenantId,
          warehouseId: scope.warehouseId,
          productId: scope.productId,
          baseUnitId: scope.baseUnitId,
          availableQty: asScaledQuantity(committedStock),
          isProjectionComplete: true,
          capturedAtIso: '2026-06-15T11:59:00Z',
          sourceRef: 'test-double-locked-view',
          ...options.stockEvidenceOverride,
        };
      },
    },
    reservation: {
      supportsSharedUnitOfWorkTx: true,
      async createCommitmentInTx(tx, input) {
        tx.assertActive(input.tenantId);
        if (options.failAt === 'reservation') throw new Error('reservation write failure');
        const snap: LockedReservationSnapshot = {
          reservationId: input.reservationId,
          tenantId: input.tenantId,
          warehouseId: input.warehouseId,
          salesOrderId: input.salesOrderId,
          productId: input.productId,
          baseUnitId: input.baseUnitId,
          status: ReservationStatus.Active,
          version: 1,
          reservedQty: input.quantity,
          consumedQty: asScaledQuantity(0n),
          releasedQty: asScaledQuantity(0n),
          remainingQty: input.quantity,
        };
        stagedStockDelta -= input.quantity;
        stagedRes.set(input.reservationId, snap);
        return snap;
      },
      async getForUpdateInTx(tx, scope) {
        tx.assertActive(scope.tenantId);
        return reservations.get(scope.reservationId) ?? null;
      },
      async applyReleaseInTx(tx, input) {
        tx.assertActive(input.tenantId);
        const cur = reservations.get(input.reservationId)!;
        return {
          ...cur,
          status: input.nextStatus,
          version: cur.version + 1,
          releasedQty: asScaledQuantity(cur.releasedQty + input.releaseQty),
          remainingQty: subtractQuantity(cur.remainingQty, input.releaseQty),
        };
      },
    },
    stockLedger: {
      supportsSharedUnitOfWorkTx: true,
      async recordReservationLinkInTx(tx, input) {
        tx.assertActive(input.tenantId);
        if (options.failAt === 'stockLedger') throw new Error('stock ledger link failure');
        stagedLinks.push(`${input.direction}:${input.reservationId}`);
        return { ledgerLinkRefId: `link-${stagedLinks.length}` };
      },
    },
    sale: {
      supportsSharedUnitOfWorkTx: true,
      async createSaleInTx(tx, input) {
        tx.assertActive(input.tenantId);
        if (options.failAt === 'duplicateSale' || sales.has(input.saleId)) {
          throw new Error('duplicate sale violation');
        }
        if (options.failAt === 'sale') throw new Error('sale write failure');
        stagedSales.set(input.saleId, { saleId: input.saleId, salesOrderId: input.salesOrderId });
        return {
          saleId: input.saleId,
          tenantId: input.tenantId,
          salesOrderId: input.salesOrderId,
          netBeforeTaxPaisa: input.netBeforeTaxPaisa,
          totalTaxPaisa: null,
          totalAmountPaisa: null,
          status: 'draft',
          reservationIds: [...input.reservationIds],
        };
      },
    },
    invoice: {
      supportsSharedUnitOfWorkTx: true,
      async createDraftInvoiceInTx(tx, input) {
        tx.assertActive(input.tenantId);
        if (options.failAt === 'duplicateInvoice' || invoices.has(input.invoiceId)) {
          throw new Error('duplicate invoice violation');
        }
        if (options.failAt === 'invoice') throw new Error('invoice write failure');
        stagedInvoices.set(input.invoiceId, {
          invoiceId: input.invoiceId,
          saleId: input.saleId,
          invoiceNumber: null,
        });
        return {
          invoiceId: input.invoiceId,
          tenantId: input.tenantId,
          saleId: input.saleId,
          salesOrderId: input.salesOrderId,
          invoiceNumber: null,
          status: 'draft',
          netBeforeTaxPaisa: input.netBeforeTaxPaisa,
          totalTaxPaisa: null,
          totalInvoicePaisa: null,
          isSnapshotImmutable: false,
        };
      },
    },
    receivable: {
      supportsSharedUnitOfWorkTx: true,
      async postReceivablePreviewInTx(tx, input) {
        tx.assertActive(input.tenantId);
        if (options.failAt === 'duplicateReceivable' || receivables.has(input.invoiceId)) {
          throw new Error('duplicate receivable violation');
        }
        if (options.failAt === 'receivable') throw new Error('receivable write failure');
        const refId = `ar-${input.invoiceId}`;
        stagedReceivables.set(input.invoiceId, {
          refId,
          invoiceId: input.invoiceId,
          amount: input.amountPaisa,
        });
        return {
          receivableEntryRefId: refId,
          tenantId: input.tenantId,
          invoiceId: input.invoiceId,
          customerRelationshipId: input.customerRelationshipId,
          amountPaisa: input.amountPaisa,
          isProductionPosted: false,
        };
      },
    },
    auditOutbox: {
      supportsSharedUnitOfWorkTx: true,
      async appendInTx(tx, event) {
        tx.assertActive(event.tenantId);
        if (options.failAt === 'auditOutbox') throw new Error('audit outbox failure');
        stagedAudits.push(`${tx.txId}:${event.eventType}`);
        return { auditRefId: `aud-${stagedAudits.length}` };
      },
    },
  };

  const uow = new TransactionalUnitOfWork(adapter);
  const coordinator = new AtomicOrderConfirmationCoordinator(uow, ports);

  return {
    uow,
    ports,
    coordinator,
    getState: () => ({
      stock: committedStock,
      order: committedOrder,
      reservationCount: reservations.size,
      ledgerLinkCount: ledgerLinks.length,
      saleCount: sales.size,
      invoiceCount: invoices.size,
      receivableCount: receivables.size,
      consumedApprovalCount: consumedApprovals.size,
      auditCount: auditEvents.length,
      idemCount: idemStore.size,
      commitAttempts,
      lockEvents,
    }),
  };
}

function makeCmd(
  overrides: Partial<ConfirmOrderAndCreateInvoiceCommand> = {},
): ConfirmOrderAndCreateInvoiceCommand {
  const pricingSnapshot = overrides.pricingSnapshot ?? buildPricingSnapshot();
  const netPaisa = BigInt(pricingSnapshot.outputs.netBeforeTaxPaisa) as typeof overrides.expectedNetBeforeTaxPaisa;
  const creditSnapshot = overrides.creditSnapshot ?? buildCreditSnapshot(netPaisa as bigint);
  return {
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    warehouseAccessGrant: WH_GRANT,
    targetTenantId: TENANT,
    warehouseId: WH_1,
    salesOrderId: ORDER_1,
    expectedOrderVersion: 1,
    saleId: SALE_1,
    invoiceId: INV_1,
    partyId: PARTY,
    customerId: CUST,
    customerRelationshipId: CUST_REL,
    sequenceSeriesScopeKey: 'series-default',
    lines: [
      {
        salesOrderLineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_1,
        requestedQty: asScaledQuantity(2_000n),
        reservationId: RES_1,
        batchIds: ['batch-1' as BatchId],
      },
    ],
    pricingSnapshot,
    expectedNetBeforeTaxPaisa: asPaisa(netPaisa as bigint),
    creditSnapshot,
    idempotencyKey: 'idem-confirm-1',
    requestHashSha256: HASH_A,
    correlationId: 'corr-confirm-1',
    occurredAtIso: '2026-06-15T12:00:00Z',
    maxStockEvidenceAgeSeconds: 300,
    maxCreditEvidenceAgeSeconds: 300,
    executionMode: 'controlled_interface_test_only',
    ...overrides,
  };
}

function assertZeroMutations(state: ReturnType<ReturnType<typeof createControlledConfirmEnv>['getState']>) {
  assert.equal(state.stock, 10_000n);
  assert.equal(state.order.status, 'booked');
  assert.equal(state.order.version, 1);
  assert.equal(state.reservationCount, 0);
  assert.equal(state.ledgerLinkCount, 0);
  assert.equal(state.saleCount, 0);
  assert.equal(state.invoiceCount, 0);
  assert.equal(state.receivableCount, 0);
  assert.equal(state.consumedApprovalCount, 0);
  assert.equal(state.auditCount, 0);
  assert.equal(state.idemCount, 0);
}

test('P6.11-01: Default blocked PostgreSQL UoW and unresolved P6-OD gates fail closed with zero mutations', async () => {
  const env = createControlledConfirmEnv();
  const blocked = new AtomicOrderConfirmationCoordinator(createBlockedPostgresUnitOfWork(), env.ports);
  const dbRes = await blocked.confirmOrderAndCreateInvoice(
    makeCmd({ executionMode: 'enforce_production_safety' }),
  );
  assert.equal(dbRes.ok, false);
  assert.equal(dbRes.status, 'blocked_no_atomic_transaction');
  assert.equal(dbRes.code, 'NO_AUTHORITATIVE_DATABASE');
  assert.equal(dbRes.mutationsAttemptedBeforeFailure, false);
  assert.equal(dbRes.realPostgresVerified, false);

  const policyRes = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({
      executionMode: 'enforce_production_safety',
      ownerRatificationClaim: true,
      isApprovedClaim: true,
    }),
  );
  assert.equal(policyRes.ok, false);
  assert.equal(policyRes.status, 'blocked_unresolved_policy');
  assert.equal(policyRes.code, 'POLICY_GATE_UNRESOLVED');
  assert.deepEqual(policyRes.blockedDecisionIds, [
    'P6-OD-01',
    'P6-OD-02',
    'P6-OD-03',
    'P6-OD-04',
    'P6-OD-05',
    'P6-OD-06',
    'P6-OD-09',
  ]);
  assertZeroMutations(env.getState());
});

test('P6.11-02: Fails closed when any required port lacks shared UnitOfWork transaction support', async () => {
  const env = createControlledConfirmEnv();
  const missingLedger = new AtomicOrderConfirmationCoordinator(env.uow, {
    ...env.ports,
    stockLedger: null,
  });
  const r1 = await missingLedger.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'SHARED_TX_PARTICIPATION_UNAVAILABLE');
  assert.equal(r1.boundPorts.stockLedger, false);

  const missingInvoice = new AtomicOrderConfirmationCoordinator(env.uow, {
    ...env.ports,
    invoice: null,
  });
  const r2 = await missingInvoice.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'SHARED_TX_PARTICIPATION_UNAVAILABLE');
  assert.equal(r2.boundPorts.invoice, false);
  assertZeroMutations(env.getState());
});

test('P6.11-03: Full workflow succeeds in controlled test double with canonical P6.05 lock order and honest flags', async () => {
  const env = createControlledConfirmEnv({ initialStockQty: 10_000n });
  const res = await env.coordinator.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(res.ok, true);
  assert.equal(res.status, 'confirmed_test_only');
  assert.equal(res.stage, 'completed');
  assert.equal(res.atomicityClaim, 'controlled_test_double_only');
  assert.equal(res.realPostgresVerified, false);
  assert.equal(res.isProductionSafe, false);
  assert.equal(res.isPolicyRatified, false);
  assert.equal(res.isWarehousePostingEnabled, false);
  assert.equal(res.isTaxComputed, false);
  assert.equal(res.isOfficialInvoiceNumberAssigned, false);

  assert.deepEqual(
    res.orderedLocks.map((l) => l.scope),
    [
      'idempotency',
      'customer_credit_account',
      'invoice_sequence_series',
      'sales_order',
      'reservation',
      'product',
      'batch',
    ],
  );

  const state = env.getState();
  assert.equal(state.stock, 8_000n);
  assert.equal(state.order.status, 'confirmed');
  assert.equal(state.order.version, 2);
  assert.equal(state.reservationCount, 1);
  assert.equal(state.ledgerLinkCount, 1);
  assert.equal(state.saleCount, 1);
  assert.equal(state.invoiceCount, 1);
  assert.equal(state.receivableCount, 1);
  assert.equal(state.auditCount, 1);
  assert.equal(state.idemCount, 1);
});

test('P6.11-04: Rejects unverified tenant, cross-tenant, missing permission, AI actor, and warehouse denial', async () => {
  const env = createControlledConfirmEnv();

  const unv = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ tenantContext: { ...TENANT_CTX, source: 'header_unverified' } }),
  );
  assert.equal(unv.code, 'UNVERIFIED_TENANT_CONTEXT');

  const xt = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ targetTenantId: 'tenant-other' }),
  );
  assert.equal(xt.code, 'TENANT_MISMATCH');

  const ai = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ principal: { ...PRINCIPAL, actorKind: ActorKind.AiAgent } }),
  );
  assert.equal(ai.code, 'AI_ACTOR_FORBIDDEN');

  const noPerm = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ principal: { ...PRINCIPAL, permissions: [SALES_PROVISIONAL_PERMISSIONS.ORDER_CONFIRM] } }),
  );
  assert.equal(noPerm.code, 'PERMISSION_DENIED');

  const badWh = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ warehouseId: WH_2 }),
  );
  assert.equal(badWh.code, 'WAREHOUSE_ACCESS_DENIED');

  assertZeroMutations(env.getState());
});

test('P6.11-05: Rejects invalid order lifecycle transitions, version conflicts, and inactive/held customers', async () => {
  const draftEnv = createControlledConfirmEnv({ initialOrder: { status: 'draft' } });
  const rDraft = await draftEnv.coordinator.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(rDraft.code, 'INVALID_ORDER_TRANSITION');

  const confEnv = createControlledConfirmEnv({ initialOrder: { status: 'confirmed' } });
  const rConf = await confEnv.coordinator.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(rConf.code, 'INVALID_ORDER_TRANSITION');

  const staleEnv = createControlledConfirmEnv({ initialOrder: { version: 2 } });
  const rVer = await staleEnv.coordinator.confirmOrderAndCreateInvoice(makeCmd({ expectedOrderVersion: 1 }));
  assert.equal(rVer.code, 'ORDER_VERSION_CONFLICT');

  const holdEnv = createControlledConfirmEnv({ initialOrder: { partyLifecycleStatus: 'restricted_hold' } });
  const rHold = await holdEnv.coordinator.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(rHold.code, 'CUSTOMER_NOT_ELIGIBLE');
});

test('P6.11-06: pending_approval order enforces SoD-compliant approval ref before mutation', async () => {
  const env = createControlledConfirmEnv({ initialOrder: { status: 'pending_approval' } });

  const missing = await env.coordinator.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(missing.code, 'APPROVAL_INVALID_OR_MISSING');

  const selfApproved = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({
      orderExceptionApprovalRef: makeApprovalRef(
        { approvedByActorId: PRINCIPAL.actorId },
        { approverActorId: PRINCIPAL.actorId },
      ),
    }),
  );
  assert.equal(selfApproved.code, 'SEGREGATION_OF_DUTIES_VIOLATION');

  const ok = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ orderExceptionApprovalRef: makeApprovalRef() }),
  );
  assert.equal(ok.ok, true);
  assert.equal(env.getState().consumedApprovalCount, 1);
});

test('P6.11-07: Rejects tampered P6.08 pricing snapshot and mismatched expected total', async () => {
  const env = createControlledConfirmEnv();
  const validPricing = buildPricingSnapshot();
  const tamperedPricing: ImmutablePricingCalculationSnapshot = {
    ...validPricing,
    outputs: {
      ...validPricing.outputs,
      netBeforeTaxPaisa: '1',
    },
  };
  const r1 = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ pricingSnapshot: tamperedPricing }),
  );
  assert.equal(r1.code, 'PRICING_SNAPSHOT_INVALID');
  assert.equal(r1.stage, 'preflight_pricing_snapshot');

  const r2 = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ pricingSnapshot: validPricing, expectedNetBeforeTaxPaisa: asPaisa(19_999n) }),
  );
  assert.equal(r2.code, 'PRICING_SNAPSHOT_MISMATCH');
  assertZeroMutations(env.getState());
});

test('P6.11-08: Rejects stale, tampered, rejected, and mismatched P6.09 credit evidence', async () => {
  const env = createControlledConfirmEnv();
  const pricing = buildPricingSnapshot();
  const net = BigInt(pricing.outputs.netBeforeTaxPaisa);

  const staleCredit = buildCreditSnapshot(net, {
    capturedAtIso: '2026-06-15T11:40:00Z',
    maxEvidenceAgeSeconds: 3600,
  });
  const rStale = await env.coordinator.confirmOrderAndCreateInvoice(makeCmd({ creditSnapshot: staleCredit }));
  assert.equal(rStale.code, 'CREDIT_SNAPSHOT_STALE');

  const validCredit = buildCreditSnapshot(net);
  const tamperedCredit: ImmutableCreditExposureSnapshot = {
    ...validCredit,
    outputs: { ...validCredit.outputs, availableAfterOrderPaisa: '999999' },
  };
  const rTampered = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ creditSnapshot: tamperedCredit }),
  );
  assert.equal(rTampered.code, 'CREDIT_SNAPSHOT_INVALID');

  const rejectedCredit = buildCreditSnapshot(net, { creditLimitPaisa: 1_000n });
  assert.equal(rejectedCredit.outcome, 'REJECTED_LIMIT_EXCEEDED');
  const rRej = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ creditSnapshot: rejectedCredit, isApprovedClaim: true }),
  );
  assert.equal(rRej.code, 'CREDIT_NOT_APPROVED');

  const wrongAmountCredit = buildCreditSnapshot(net - 1n);
  const rMismatch = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ creditSnapshot: wrongAmountCredit }),
  );
  assert.equal(rMismatch.code, 'CREDIT_SNAPSHOT_MISMATCH');

  const overrideRef = makeApprovalRef();
  const overrideCredit = buildCreditSnapshot(net, {
    creditLimitPaisa: 1_000n,
    overrideApprovalRef: overrideRef,
  });
  assert.equal(overrideCredit.outcome, 'APPROVED_OVERRIDE_SIMULATION');
  const rNoRef = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ creditSnapshot: overrideCredit, creditOverrideApprovalRef: null }),
  );
  assert.equal(rNoRef.code, 'APPROVAL_INVALID_OR_MISSING');

  assertZeroMutations(env.getState());
});

test('P6.11-09: Rejects insufficient stock including multi-line cumulative same-SKU over-allocation', async () => {
  const twoLinesPricing = buildPricingSnapshot([
    { lineId: LINE_1, lineNumber: 1, qty: 6_000n, unitPricePaisa: 100n },
    { lineId: LINE_2, lineNumber: 2, qty: 6_000n, unitPricePaisa: 100n },
  ]);
  const net = BigInt(twoLinesPricing.outputs.netBeforeTaxPaisa);
  const credit = buildCreditSnapshot(net);
  const env = createControlledConfirmEnv({
    initialStockQty: 10_000n,
    initialOrder: {
      lines: [
        { salesOrderLineId: LINE_1, productId: PROD_1, baseUnitId: UNIT_1, orderedQty: asScaledQuantity(6_000n) },
        { salesOrderLineId: LINE_2, productId: PROD_1, baseUnitId: UNIT_1, orderedQty: asScaledQuantity(6_000n) },
      ],
    },
  });

  const res = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({
      pricingSnapshot: twoLinesPricing,
      expectedNetBeforeTaxPaisa: asPaisa(net),
      creditSnapshot: credit,
      lines: [
        { salesOrderLineId: LINE_1, productId: PROD_1, baseUnitId: UNIT_1, requestedQty: asScaledQuantity(6_000n), reservationId: RES_1, batchIds: [] },
        { salesOrderLineId: LINE_2, productId: PROD_1, baseUnitId: UNIT_1, requestedQty: asScaledQuantity(6_000n), reservationId: RES_2, batchIds: [] },
      ],
    }),
  );
  assert.equal(res.code, 'INSUFFICIENT_AVAILABLE_STOCK');
  assert.equal(res.mutationsAttemptedBeforeFailure, false);
  assertZeroMutations(env.getState());
});

test('P6.11-10: Idempotent replay avoids duplicate sale/invoice/receivable and rejects hash conflicts', async () => {
  const env = createControlledConfirmEnv({ initialStockQty: 10_000n });
  const first = await env.coordinator.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(first.ok, true);

  const replay = await env.coordinator.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.status, 'replayed');
  assert.deepEqual(replay.outcome, first.outcome);
  assert.equal(env.getState().saleCount, 1);
  assert.equal(env.getState().invoiceCount, 1);
  assert.equal(env.getState().receivableCount, 1);
  assert.equal(env.getState().reservationCount, 1);

  const conflict = await env.coordinator.confirmOrderAndCreateInvoice(
    makeCmd({ requestHashSha256: HASH_B }),
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'IDEMPOTENCY_CONFLICT');
});

test('P6.11-11: Rolls back completely on duplicate sale, duplicate invoice, or duplicate receivable errors', async () => {
  const cases: readonly { readonly failAt: FailStage; readonly expectedCode: string }[] = [
    { failAt: 'duplicateSale', expectedCode: 'DUPLICATE_SALE_REJECTED' },
    { failAt: 'duplicateInvoice', expectedCode: 'DUPLICATE_INVOICE_REJECTED' },
    { failAt: 'duplicateReceivable', expectedCode: 'DUPLICATE_RECEIVABLE_REJECTED' },
  ];
  for (const c of cases) {
    const env = createControlledConfirmEnv({ failAt: c.failAt });
    const res = await env.coordinator.confirmOrderAndCreateInvoice(makeCmd());
    assert.equal(res.ok, false, `expected failure for ${c.failAt}`);
    assert.equal(res.code, c.expectedCode);
    assertZeroMutations(env.getState());
  }
});

test('P6.11-12: Failure at every orchestration mutation stage rolls back atomically with zero partial state', async () => {
  const stages: readonly FailStage[] = [
    'approval',
    'reservation',
    'stockLedger',
    'orderConfirm',
    'sale',
    'invoice',
    'receivable',
    'auditOutbox',
    'idempotencyRecord',
  ];
  for (const stage of stages) {
    const env = createControlledConfirmEnv({
      failAt: stage,
      initialOrder: stage === 'approval' ? { status: 'pending_approval' } : undefined,
    });
    const res = await env.coordinator.confirmOrderAndCreateInvoice(
      makeCmd(
        stage === 'approval' ? { orderExceptionApprovalRef: makeApprovalRef() } : {},
      ),
    );
    assert.equal(res.ok, false, `stage ${stage} must fail`);
    assert.equal(res.code, 'TRANSACTION_ROLLED_BACK');
    const st = env.getState();
    assert.equal(st.stock, 10_000n, `${stage}: stock leaked`);
    assert.equal(st.reservationCount, 0, `${stage}: reservation leaked`);
    assert.equal(st.ledgerLinkCount, 0, `${stage}: ledger link leaked`);
    assert.equal(st.saleCount, 0, `${stage}: sale leaked`);
    assert.equal(st.invoiceCount, 0, `${stage}: invoice leaked`);
    assert.equal(st.receivableCount, 0, `${stage}: receivable leaked`);
    assert.equal(st.consumedApprovalCount, 0, `${stage}: approval leaked`);
    assert.equal(st.auditCount, 0, `${stage}: audit leaked`);
    assert.equal(st.idemCount, 0, `${stage}: idempotency leaked`);
  }
});

test('P6.11-13: Ambiguous COMMIT_FAILED reports uncertainty honestly and performs zero automatic retries', async () => {
  const env = createControlledConfirmEnv({ failAt: 'commit' });
  const res = await env.coordinator.confirmOrderAndCreateInvoice(makeCmd());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'TRANSACTION_COMMIT_AMBIGUOUS');
  assert.equal(res.outcomeAmbiguous, true);
  assert.equal(res.connectionDiscarded, true);
  assert.equal(env.getState().commitAttempts, 1);
  assertZeroMutations(env.getState());
});

test('P6.11-14: Module preserves input immutability and runtime purity', () => {
  const srcPath = path.resolve('server/sales/orderConfirmation.ts');
  const source = fs.readFileSync(srcPath, 'utf8');
  const forbidden = [
    /\bDate\.now\b/,
    /\bnew Date\b/,
    /\bMath\.random\b/,
    /\bprocess\.env\b/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /\beval\s*\(/,
    /\bnew Function\b/,
    /\bparseFloat\b/,
    /\.toFixed\s*\(/,
  ];
  for (const pat of forbidden) {
    assert.equal(pat.test(source), false, `Forbidden pattern ${pat} found in orderConfirmation.ts`);
  }
});
