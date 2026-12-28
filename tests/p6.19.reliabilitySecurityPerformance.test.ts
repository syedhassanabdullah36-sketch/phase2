/**
 * P6.19 — Cross-Module Reliability, Security, Performance & Adversarial Testing Suite.
 *
 * Scope & Honesty Boundary:
 * - Exercises REAL cross-module boundaries across P6.02–P6.18 and P6.07 UnitOfWork.
 * - Pure deterministic checks vs. controlled in-memory test doubles are explicitly
 *   labeled in test names. Controlled test doubles do NOT prove live PostgreSQL ACID,
 *   multi-process serialization, durable idempotency, or persisted audit logging.
 * - Zero production posting, zero DB drivers, zero invented performance targets.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import express from 'express';

import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  type BatchId,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, QUANTITY_SCALE } from '../src/shared/constants.ts';
import { MAX_COST_PAISA, SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import {
  ReservationStatus,
  type ReservationId,
} from '../src/shared/inventoryReservation.ts';
import { RoundingMode, asPaisa } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CommercialTermSnapshotId } from '../src/shared/partyCommercialProfileContracts.ts';
import type {
  CustomerId,
  PartyApprovalEvidenceRecord,
  PartyApprovalId,
  PartyId,
} from '../src/shared/partyIdentityContracts.ts';
import { ApprovalLifecycleStatus } from '../src/shared/procurementContracts.ts';
import { asScaledQuantity, parseScaledQuantity } from '../src/shared/quantity.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  evaluateCreditExposure,
  verifyCreditExposureSnapshot,
  type CreditEvaluationRequest,
} from '../src/shared/salesCreditEngine.ts';
import {
  MAX_SALES_ORDER_LINES,
  SALES_PROVISIONAL_PERMISSIONS,
  type CreditNoteId,
  type CreditNoteLineId,
  type CustomerLedgerEntryId,
  type CustomerLedgerEntryRecord,
  type InvoiceId,
  type InvoiceLineId,
  type SaleId,
  type SaleLineId,
  type SalesApprovalEvidenceRef,
  type SalesApprovalRefId,
  type SalesAuditEventId,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOutboxEventId,
  type SalesPriceSnapshotId,
  type SalesReturnId,
  type SalesReturnLineId,
} from '../src/shared/salesOrderContracts.ts';
import {
  calculateSalesPricing,
  verifyPricingSnapshot,
  type ImmutablePricingCalculationSnapshot,
} from '../src/shared/salesPricingEngine.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

import {
  TransactionalUnitOfWork,
  UnitOfWorkError,
  createBlockedPostgresUnitOfWork,
  createCanonicalLockKey,
  type UnitOfWorkConnection,
  type UnitOfWorkDriverAdapter,
} from '../server/db/unitOfWork.ts';
import {
  buildCompensationPlan,
  planOrderCancellation,
  planSalesReturn,
  verifyCompensationPlanSnapshot,
  verifySalesReturnPlanSnapshot,
} from '../server/sales/cancellationReturns.ts';
import {
  evaluateCreditNoteGovernance,
  evaluateInvoiceGovernance,
  verifyInvoiceGovernanceSnapshot,
} from '../server/sales/invoiceGovernance.ts';
import {
  MAX_OFFLINE_LINES,
  MAX_OFFLINE_PAYLOAD_BYTES,
  OFFLINE_SYNC_VERSION,
  OfflineSyncCoordinator,
  computeCanonicalPayloadHash,
  validateOfflineCommandEnvelope,
  type OfflineCommandEnvelope,
  type OfflineSalesCommandPayload,
  type OfflineSyncPersistencePort,
  type OfflineSyncReceipt,
  type RecordOfflineReceiptInput,
  type RecordOfflineReceiptOutcome,
} from '../server/sales/offlineSync.ts';
import {
  AtomicOrderConfirmationCoordinator,
} from '../server/sales/orderConfirmation.ts';
import {
  planOrderFulfilmentAndPicking,
} from '../server/sales/orderFulfilment.ts';
import {
  planPartialFulfilmentAndBackorders,
} from '../server/sales/partialFulfilment.ts';
import {
  MAX_PAGE_SIZE,
  MAX_REPORTING_WINDOW_DAYS,
  buildSalesCommandCentreReadModel,
} from '../server/sales/salesCommandCentre.ts';
import {
  createSalesCommandCentreRouter,
} from '../server/sales/salesCommandCentreRouter.ts';
import {
  ROLE_PERMISSION_MATRIX,
  SALESMAN_WORKFLOW_PERMISSIONS,
  SalesmanWorkflowCoordinator,
  authorizeWorkflowAction,
  createWorkflowApprovalRecord,
  type WorkflowApprovalPort,
} from '../server/sales/salesmanWorkflow.ts';
import {
  SalesStockReservationCoordinator,
} from '../server/sales/stockReservation.ts';

// ---------------------------------------------------------------------------
// Shared Fixtures (Deterministic, Zero Implicit Clocks)
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PARTY_1 = 'party-p619-1' as PartyId;
const CUST_1 = 'cust-p619-1' as CustomerId;
const CUST_REL_1 = 'cust-rel-p619-1' as CustomerRelationshipId;
const OUTLET_1 = 'outlet-p619-1' as OutletId;
const WH_1 = 'wh-main' as WarehouseId;
const PROD_1 = 'prod-rice' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const ORDER_1 = 'so-p619-1001' as SalesOrderId;
const LINE_1 = 'sol-p619-01' as SalesOrderLineId;
const LINE_2 = 'sol-p619-02' as SalesOrderLineId;
const LINE_3 = 'sol-p619-03' as SalesOrderLineId;
const RES_1 = 'res-p619-01' as ReservationId;
const BATCH_A = 'BATCH-A' as BatchId;
const SALE_1 = 'sale-p619-01' as SaleId;
const SALE_LINE_1 = 'salel-p619-01' as SaleLineId;
const INV_1 = 'inv-p619-01' as InvoiceId;
const INV_LINE_1 = 'invl-p619-01' as InvoiceLineId;
const RET_1 = 'ret-p619-01' as SalesReturnId;
const RET_LINE_1 = 'retl-p619-01' as SalesReturnLineId;
const CN_1 = 'cn-p619-01' as CreditNoteId;
const CN_LINE_1 = 'cnl-p619-01' as CreditNoteLineId;
const PRICE_SNAP_ID = 'psnap-p619-1' as SalesPriceSnapshotId;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const NOW_ISO = '2026-06-15T12:00:00Z';
const CAPTURED_ISO = '2026-06-15T11:58:00Z';
const FUTURE_ISO = '2026-06-16T12:00:00Z';

const PRINCIPAL_OWNER: AuthPrincipal = Object.freeze({
  actorId: 'owner-p619-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['distributor_owner'],
  permissions: Object.freeze(
    Array.from(
      new Set([
        ...ROLE_PERMISSION_MATRIX.distributor_owner.allowedPermissions,
        ...Object.values(SALES_PROVISIONAL_PERMISSIONS),
      ]),
    ),
  ),
});

const PRINCIPAL_AI: AuthPrincipal = Object.freeze({
  actorId: 'ai-agent-p619',
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT_A,
  roleIds: ['distributor_owner'],
  permissions: PRINCIPAL_OWNER.permissions,
});

const CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const WH_GRANT_A: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: [WH_1],
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

function buildPricingSnapshot(
  overrides: Partial<Parameters<typeof calculateSalesPricing>[0]> = {},
): ImmutablePricingCalculationSnapshot {
  const res = calculateSalesPricing({
    priceSnapshotId: PRICE_SNAP_ID,
    actor: {
      actorId: PRINCIPAL_OWNER.actorId,
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT_A,
    },
    customer: {
      tenantId: TENANT_A,
      customerRelationshipId: CUST_REL_1,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: NOW_ISO,
      commercialTermSnapshotId: 'cterm-p619-1' as CommercialTermSnapshotId,
    },
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      roundingMode: RoundingMode.HalfUp,
      discountStackingMode: 'ordered_additive',
      orderDiscountBasis: 'after_line_discounts',
    },
    taxMode: 'defer_null_unresolved_p6_od_04',
    lines: [
      {
        salesOrderLineId: LINE_1,
        lineNumber: 1,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        packagingId: null,
        packagingConversionRatio: null,
        orderedQty: asScaledQuantity(10_000n),
        unitListPricePaisa: asPaisa(10_000n),
        priceWindow: { validFromIso: '2026-01-01T00:00:00Z', validUntilIso: '2027-01-01T00:00:00Z' },
        currency: SUPPORTED_COST_CURRENCY,
        lineDiscounts: [],
        eligibleForOrderDiscount: true,
      },
    ],
    orderDiscount: null,
    ...overrides,
  });
  assert.equal(res.ok, true, `Expected pricing ok, got ${JSON.stringify(res.diagnostics)}`);
  if (!res.ok) throw new Error('Pricing snapshot failed');
  return res.snapshot;
}

function makeLedgerEntry(overrides: Partial<CustomerLedgerEntryRecord> = {}): CustomerLedgerEntryRecord {
  return {
    entryId: 'le-p619-1' as CustomerLedgerEntryId,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    sequence: 1n,
    entryType: 'invoice_debit',
    direction: 'debit',
    currency: SUPPORTED_COST_CURRENCY,
    amountPaisa: asPaisa(50_000n),
    sourceDocType: 'invoice',
    sourceDocId: 'inv-prev-1',
    reversalOfEntryId: null,
    policyGateDecisionId: 'P6-OD-02',
    approvalRefId: null,
    idempotencyKey: 'idem-le-p619-1',
    auditRef: {
      auditEventId: 'aud-p619-1' as SalesAuditEventId,
      outboxEventId: 'out-p619-1' as SalesOutboxEventId,
      correlationId: 'corr-p619-1',
      causationId: null,
      actorId: 'acct-p619-1',
      actorKind: ActorKind.HumanUser,
      occurredAtIso: '2026-06-15T10:00:00Z',
      isPersisted: false,
    },
    postedByActorId: 'acct-p619-1',
    postedAtIso: '2026-06-15T10:00:00Z',
    isImmutableAppendOnly: true,
    ...overrides,
  };
}

function buildCreditEval(
  orderExposurePaisa: bigint,
  overrides: Partial<CreditEvaluationRequest> = {},
  evidenceOverrides: Partial<NonNullable<CreditEvaluationRequest['evidence']>> = {},
) {
  return evaluateCreditExposure({
    exposureSnapshotId: 'cexp-p619-1',
    salesOrderId: ORDER_1,
    orderVersion: 1,
    actor: {
      actorId: 'salesman-p619-1',
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT_A,
    },
    evaluatedAtIso: NOW_ISO,
    orderExposurePaisa: asPaisa(orderExposurePaisa),
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      pendingChequeTreatment: 'include_in_exposure',
      unappliedCreditTreatment: 'exclude_pending_policy',
      orderExposureBasis: 'net_before_tax_preview',
      maxEvidenceAgeSeconds: 3600,
      allowOverrideWithValidApproval: false,
    },
    evidence: {
      tenantId: TENANT_A,
      partyId: PARTY_1,
      customerId: CUST_1,
      customerRelationshipId: CUST_REL_1,
      partyLifecycleStatus: 'active',
      customerLifecycleStatus: 'active',
      currency: SUPPORTED_COST_CURRENCY,
      approvedCreditLimitPaisa: asPaisa(200_000n),
      ledgerEntries: [makeLedgerEntry()],
      pendingConfirmedOrderPaisa: asPaisa(0n),
      pendingChequeExposurePaisa: asPaisa(0n),
      unappliedPaymentCreditPaisa: asPaisa(0n),
      otherExposurePaisa: asPaisa(0n),
      cachedArProjectionPaisa: asPaisa(50_000n),
      evidenceCapturedAtIso: '2026-06-15T11:55:00Z',
      isSnapshotComplete: true,
      ...evidenceOverrides,
    },
    ...overrides,
  });
}

function makeApprovalRef(
  subjectType: SalesApprovalEvidenceRef['subjectType'],
  subjectId: string,
  overrides: Partial<SalesApprovalEvidenceRef> = {},
): SalesApprovalEvidenceRef {
  const inner: PartyApprovalEvidenceRecord = {
    approvalId: 'p5-app-p619-1' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType: 'customer_relationship_lifecycle',
    subjectId: CUST_REL_1,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: 'mgr-approver-1',
    submitterActorId: PRINCIPAL_OWNER.actorId,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Approved in P6.19 cross-module test.',
    decidedAtIso: '2026-06-15T11:30:00Z',
    expiresAtIso: FUTURE_ISO,
    payloadHash: HASH_A,
    isPersistedAuditRecord: false,
  };
  return {
    approvalRefId: 's-app-p619-1' as SalesApprovalRefId,
    subjectType,
    subjectId,
    partyApprovalEvidence: inner,
    tenantId: TENANT_A,
    approvedByActorId: 'mgr-approver-1',
    approvedByActorKind: ActorKind.HumanUser,
    submittedByActorId: PRINCIPAL_OWNER.actorId,
    status: 'approved',
    expiresAtIso: FUTURE_ISO,
    ...overrides,
  };
}

function makeOfflinePayload(
  overrides: Partial<OfflineSalesCommandPayload> = {},
): OfflineSalesCommandPayload {
  return {
    lines: [
      {
        salesOrderLineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        requestedQty: 5_000n,
      },
    ],
    notes: 'Offline booking pending server revalidation',
    requestedDeliveryDateIso: '2026-06-20T00:00:00Z',
    amendReason: null,
    ...overrides,
  };
}

function makeOfflineEnvelope(
  overrides: Partial<OfflineCommandEnvelope> = {},
): OfflineCommandEnvelope {
  const payload = overrides.payload ?? makeOfflinePayload();
  return {
    envelopeVersion: OFFLINE_SYNC_VERSION,
    schemaVersion: 'sales.offline.v1',
    commandId: 'cmd-p619-1',
    idempotencyKey: 'idem-p619-off-1',
    deviceId: 'device-field-01',
    deviceSequence: 1,
    correlationId: 'corr-p619-off-1',
    commandType: 'sales_order.create_draft',
    claimedTenantId: TENANT_A,
    claimedActorId: PRINCIPAL_OWNER.actorId,
    claimedActorKind: ActorKind.HumanUser,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    salesOrderId: ORDER_1,
    warehouseId: WH_1,
    currency: SUPPORTED_COST_CURRENCY,
    expectedBusinessVersion: null,
    clientCreatedAtIso: '2026-06-15T11:30:00Z',
    dependencyCommandIds: [],
    payload,
    payloadHash: overrides.payloadHash ?? computeCanonicalPayloadHash(payload),
    syncMetadata: {
      attemptNumber: 1,
      originChannel: 'offline_field',
      appVersion: '1.0.0',
      offlineQueueId: 'queue-p619-1',
    },
    ...overrides,
  };
}

function makeControlledOfflinePersistence(): OfflineSyncPersistencePort {
  const byKey = new Map<string, OfflineSyncReceipt>();
  const byCmdId = new Map<string, OfflineSyncReceipt>();
  const nextSeqByDevice = new Map<string, number>();
  const scopeKey = (tenantId: TenantId, k: string) => `${tenantId}::${k}`;
  return {
    isDurable: true,
    adapterKind: 'controlled_test_double',
    realPostgresVerified: false,
    async lookupReceiptByIdempotencyKey(tenantId, idempotencyKey) {
      return byKey.get(scopeKey(tenantId, idempotencyKey)) ?? null;
    },
    async lookupReceiptByCommandId(tenantId, commandId) {
      return byCmdId.get(scopeKey(tenantId, commandId)) ?? null;
    },
    async getNextExpectedDeviceSequence(tenantId, deviceId) {
      return nextSeqByDevice.get(scopeKey(tenantId, deviceId)) ?? 1;
    },
    async checkDependenciesCommitted(tenantId, depIds) {
      const missingIds = depIds.filter((d) => {
        const rec = byCmdId.get(scopeKey(tenantId, d));
        return !rec || rec.isAmbiguous || rec.outcome !== 'accepted_provisional_staged';
      });
      return { missingIds };
    },
    async getCurrentBusinessVersion() {
      return null;
    },
    async recordReceiptAtomic(input: RecordOfflineReceiptInput): Promise<RecordOfflineReceiptOutcome> {
      const k = scopeKey(input.tenantId, input.receipt.idempotencyKey);
      const existing = byKey.get(k);
      if (existing) {
        if (existing.payloadHash !== input.receipt.payloadHash) {
          return { status: 'payload_conflict', receipt: existing };
        }
        return { status: 'duplicate_existing', receipt: existing };
      }
      byKey.set(k, input.receipt);
      byCmdId.set(scopeKey(input.tenantId, input.receipt.commandId), input.receipt);
      const dk = scopeKey(input.tenantId, input.receipt.deviceId);
      const cur = nextSeqByDevice.get(dk) ?? 1;
      if (input.receipt.deviceSequence === cur) {
        nextSeqByDevice.set(dk, cur + 1);
      }
      return { status: 'recorded', receipt: input.receipt };
    },
  };
}

function makeFulfilmentSnapshot(orderedQty = 10_000n, batchQty = 10_000n) {
  return planOrderFulfilmentAndPicking({
    planId: 'fplan-p619-1',
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    warehouseAccessGrant: WH_GRANT_A,
    targetTenantId: TENANT_A,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: 'confirmed',
    partyLifecycleStatus: 'active',
    customerLifecycleStatus: 'active',
    fulfilmentWarehouseId: WH_1,
    evaluatedAtIso: NOW_ISO,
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
        tenantId: TENANT_A,
        warehouseId: WH_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        orderedQty,
        alreadyDispatchedQty: 0n,
        cancelledQty: 0n,
        reservationId: RES_1,
      },
    ],
    reservations: [
      {
        reservationId: RES_1,
        tenantId: TENANT_A,
        warehouseId: WH_1,
        salesOrderId: ORDER_1,
        salesOrderLineId: LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        status: ReservationStatus.Active,
        version: 1,
        remainingQty: orderedQty,
        expiresAtIso: FUTURE_ISO,
      },
    ],
    inventorySnapshot: {
      snapshotId: 'isnap-p619-1',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      capturedAtIso: CAPTURED_ISO,
      isProjectionComplete: true,
      batches: [
        {
          batchId: BATCH_A,
          tenantId: TENANT_A,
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
}

function makeReturnPlan(pricingSnap: ImmutablePricingCalculationSnapshot) {
  return planSalesReturn({
    planId: 'rplan-p619-1',
    salesReturnId: RET_1,
    idempotencyKey: 'idem-ret-p619-1',
    requestHashSha256: HASH_B,
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    warehouseAccessGrant: WH_GRANT_A,
    targetTenantId: TENANT_A,
    partyId: PARTY_1,
    customerId: CUST_1,
    sourceOrderId: ORDER_1,
    sourceSaleId: SALE_1,
    sourceInvoiceId: INV_1,
    receivingWarehouseId: WH_1,
    currentStatus: 'pending_approval',
    targetStatus: 'approved',
    reasonCode: 'DAMAGED_IN_TRANSIT',
    reasonDetail: 'Part of shipment arrived damaged; remainder inspected.',
    evaluatedAtIso: NOW_ISO,
    originalPricingSnapshot: pricingSnap,
    approvalRef: makeApprovalRef('sales_return_approval', RET_1),
    priorReturns: [],
    lines: [
      {
        salesReturnLineId: RET_LINE_1,
        sourceOrderLineId: LINE_1,
        sourceSaleLineId: SALE_LINE_1,
        sourceInvoiceLineId: INV_LINE_1,
        tenantId: TENANT_A,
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
  });
}

async function callRouter(
  router: express.Router,
  method: string,
  url: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const app = express();
  app.use('/api/sales-command-centre', router);
  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method });
    const body = (await res.json()) as Record<string, unknown>;
    return { status: res.status, body };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// ---------------------------------------------------------------------------
// Section A: 12 Cross-Module Flows (P6.19-01 .. P6.19-12)
// ---------------------------------------------------------------------------

test('P6.19-01 [pure]: Flow 1 — Order booking -> pricing snapshot -> credit evaluation preserves exact BigInt paisa', () => {
  const pricingSnap = buildPricingSnapshot();
  assert.equal(verifyPricingSnapshot(pricingSnap).valid, true);
  assert.equal(pricingSnap.outputs.netBeforeTaxPaisa, '100000');

  const credit = buildCreditEval(BigInt(pricingSnap.outputs.netBeforeTaxPaisa));
  assert.equal(credit.approved, true);
  assert.ok(credit.snapshot);
  assert.equal(verifyCreditExposureSnapshot(credit.snapshot).valid, true);
  assert.equal(credit.snapshot.outputs.baseExposureBeforeOrderPaisa, '50000');
  assert.equal(credit.snapshot.outputs.totalExposureAfterOrderPaisa, '150000');
  assert.equal(credit.snapshot.outputs.availableBeforeOrderPaisa, '150000');
  assert.equal(credit.snapshot.outputs.availableAfterOrderPaisa, '50000');
});

test('P6.19-02 [controlled]: Flow 2 — Credit approval -> order confirmation blocks tampered snapshot before persistence', async () => {
  const pricingSnap = buildPricingSnapshot();
  const credit = buildCreditEval(BigInt(pricingSnap.outputs.netBeforeTaxPaisa));
  assert.ok(credit.snapshot);
  const tamperedCredit = {
    ...credit.snapshot,
    outputs: { ...credit.snapshot.outputs, totalExposureAfterOrderPaisa: '1' },
  };
  const coord = new AtomicOrderConfirmationCoordinator(createBlockedPostgresUnitOfWork(), {} as never);
  const res = await coord.confirmOrderAndCreateInvoice({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    warehouseAccessGrant: WH_GRANT_A,
    targetTenantId: TENANT_A,
    orderId: ORDER_1,
    expectedOrderVersion: 1,
    idempotency: { idempotencyKey: 'idem-conf-1', requestHashSha256: HASH_A },
    correlationId: 'corr-conf-1',
    evaluatedAtIso: NOW_ISO,
    pricingSnapshot: pricingSnap,
    creditSnapshot: tamperedCredit,
    lines: [],
  } as never);
  assert.equal(res.ok, false);
  assert.equal(res.realPostgresVerified, false);
});

test('P6.19-03 [controlled]: Flow 3 — Order confirmation -> stock reservation coordinator fails closed without DB', async () => {
  const resCoord = new SalesStockReservationCoordinator(createBlockedPostgresUnitOfWork(), {} as never);
  const res = await resCoord.reserveForOrder({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    warehouseAccessGrant: WH_GRANT_A,
    targetTenantId: TENANT_A,
    orderId: ORDER_1,
    correlationId: 'corr-res-1',
    idempotencyKey: 'idem-res-1',
    evaluatedAtIso: NOW_ISO,
    lines: [],
  } as never);
  assert.equal(res.ok, false);
  assert.equal(res.realPostgresVerified, false);
});

test('P6.19-04 [pure]: Flow 4 — Reservation -> fulfilment allocation preserves QUANTITY_SCALE=1000', () => {
  const fulfilment = makeFulfilmentSnapshot(10_000n, 10_000n);
  assert.equal(fulfilment.ok, true, JSON.stringify(fulfilment.diagnostics));
  if (!fulfilment.ok || !fulfilment.snapshot) return;
  assert.equal(fulfilment.snapshot.totals.totalPlannedAllocatedQtyScaled, '10000');
  assert.equal(fulfilment.snapshot.totals.totalShortageQtyScaled, '0');
  assert.equal(fulfilment.snapshot.aiAuthorityLevel, AiAuthorityLevel.None);
});

test('P6.19-05 [pure]: Flow 5 — Partial fulfilment -> backorder tracking conserves Ordered = Fulfilled + Backordered + Cancelled', () => {
  const pricingSnap = buildPricingSnapshot();
  const alloc = makeFulfilmentSnapshot(10_000n, 10_000n);
  assert.equal(alloc.ok, true, JSON.stringify(alloc.diagnostics));
  if (!alloc.ok || !alloc.snapshot) return;

  // Cross-module observation OBS-P6.19-01: P6.08 emits prefixed 32-hex digest; P6.13 requires 64-hex.
  const rawMismatch = planPartialFulfilmentAndBackorders({
    planId: 'pfplan-p619-obs',
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    warehouseAccessGrant: WH_GRANT_A,
    targetTenantId: TENANT_A,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: 'confirmed',
    partyId: PARTY_1,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    partyLifecycleStatus: 'active',
    customerLifecycleStatus: 'active',
    fulfilmentWarehouseId: WH_1,
    confirmedPricingSnapshotId: pricingSnap.priceSnapshotId,
    confirmedPricingSnapshotDigest: pricingSnap.integrityDigest,
    evaluatedAtIso: NOW_ISO,
    maxAllocationAgeSeconds: 300,
    allowPartialFulfilment: true,
    allocationPlanSnapshot: alloc.snapshot,
    lines: [
      {
        salesOrderLineId: LINE_1,
        salesOrderId: ORDER_1,
        tenantId: TENANT_A,
        warehouseId: WH_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        priceSnapshotId: PRICE_SNAP_ID,
        orderedQty: 10_000n,
        alreadyFulfilledQty: 0n,
        cancelledQty: 0n,
        reservationId: RES_1,
      },
    ],
    priorBatches: [],
    proposedBatch: {
      batchRefId: 'fb-p619-obs',
      idempotencyKey: 'idem-fb-p619-obs',
      requestHashSha256: HASH_A,
      tenantId: TENANT_A,
      salesOrderId: ORDER_1,
      customerId: CUST_1,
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
          plannedQty: 6_000n,
        },
      ],
    },
    handover: {
      handoverId: 'hnd-p619-obs',
      tenantId: TENANT_A,
      salesOrderId: ORDER_1,
      customerId: CUST_1,
      warehouseId: WH_1,
      deliveryOutletId: OUTLET_1,
      recipientReference: 'recipient-shop-owner',
      transportManifestRef: 'manifest-p619-obs',
      handoverRequestedAtIso: NOW_ISO,
    },
  });
  assert.equal(rawMismatch.ok, false);
  assert.equal(rawMismatch.diagnostics[0]?.code, 'PRICING_SNAPSHOT_MISSING_OR_MISMATCH');

  const partial = planPartialFulfilmentAndBackorders({
    planId: 'pfplan-p619-1',
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    warehouseAccessGrant: WH_GRANT_A,
    targetTenantId: TENANT_A,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: 'confirmed',
    partyId: PARTY_1,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    partyLifecycleStatus: 'active',
    customerLifecycleStatus: 'active',
    fulfilmentWarehouseId: WH_1,
    confirmedPricingSnapshotId: pricingSnap.priceSnapshotId,
    confirmedPricingSnapshotDigest: HASH_A,
    evaluatedAtIso: NOW_ISO,
    maxAllocationAgeSeconds: 300,
    allowPartialFulfilment: true,
    allocationPlanSnapshot: alloc.snapshot,
    lines: [
      {
        salesOrderLineId: LINE_1,
        salesOrderId: ORDER_1,
        tenantId: TENANT_A,
        warehouseId: WH_1,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        priceSnapshotId: PRICE_SNAP_ID,
        orderedQty: 10_000n,
        alreadyFulfilledQty: 0n,
        cancelledQty: 0n,
        reservationId: RES_1,
      },
    ],
    priorBatches: [],
    proposedBatch: {
      batchRefId: 'fb-p619-1',
      idempotencyKey: 'idem-fb-p619-1',
      requestHashSha256: HASH_A,
      tenantId: TENANT_A,
      salesOrderId: ORDER_1,
      customerId: CUST_1,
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
          plannedQty: 6_000n,
        },
      ],
    },
    handover: {
      handoverId: 'hnd-p619-1',
      tenantId: TENANT_A,
      salesOrderId: ORDER_1,
      customerId: CUST_1,
      warehouseId: WH_1,
      deliveryOutletId: OUTLET_1,
      recipientReference: 'recipient-shop-owner',
      transportManifestRef: 'manifest-p619-1',
      handoverRequestedAtIso: NOW_ISO,
    },
  });

  assert.equal(partial.ok, true, JSON.stringify(partial.diagnostics));
  if (!partial.ok || !partial.snapshot) return;
  assert.equal(partial.snapshot.totals.totalOrderedQtyScaled, '10000');
  assert.equal(partial.snapshot.totals.totalThisBatchQtyScaled, '6000');
  assert.equal(partial.snapshot.totals.totalRemainingBackorderQtyScaled, '4000');
});

test('P6.19-06 [pure]: Flow 6 — Order cancellation -> reservation release planning never mutates ledger', () => {
  const pricingSnap = buildPricingSnapshot();
  const res = planOrderCancellation({
    planId: 'cplan-p619-1',
    idempotencyKey: 'idem-canc-p619-1',
    requestHashSha256: HASH_A,
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    warehouseAccessGrant: WH_GRANT_A,
    targetTenantId: TENANT_A,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: 'confirmed',
    partyId: PARTY_1,
    customerId: CUST_1,
    fulfilmentWarehouseId: WH_1,
    confirmedPricingSnapshot: pricingSnap,
    reasonCode: 'CUSTOMER_REQUEST',
    reasonDetail: 'Cancelled before dispatch in P6.19 flow check.',
    evaluatedAtIso: NOW_ISO,
    approvalRef: makeApprovalRef('order_cancellation', ORDER_1),
    priorCancellationKeys: [],
    lines: [
      {
        salesOrderLineId: LINE_1,
        tenantId: TENANT_A,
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
  });
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  if (!res.ok || !res.snapshot) return;
  assert.equal(res.snapshot.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(res.snapshot.totals.totalRequestedCancelQtyScaled, '10000');
  assert.equal(res.snapshot.totals.totalRemainingOpenQtyScaled, '0');
});

test('P6.19-07 [pure]: Flow 7 — Sales return -> compensation planning preserves immutability and links actions', () => {
  const pricingSnap = buildPricingSnapshot();
  const ret = makeReturnPlan(pricingSnap);
  assert.equal(ret.ok, true, JSON.stringify(ret.diagnostics));
  if (!ret.ok || !ret.snapshot) return;
  assert.equal(verifySalesReturnPlanSnapshot(ret.snapshot).valid, true);

  const comp = buildCompensationPlan({
    compensationPlanId: 'comp-p619-1',
    compensationIdempotencyKey: 'idem-comp-p619-1',
    sourceSnapshot: ret.snapshot,
    requiresCreditNoteDraft: true,
    requiresArAdjustment: true,
    requiresRefundEvaluation: true,
    priorCompensationKeys: [],
  });
  assert.equal(comp.ok, true, JSON.stringify(comp.diagnostics));
  if (!comp.ok || !comp.snapshot) return;
  assert.equal(comp.snapshot.deletesPostedRecords, false);
  assert.equal(comp.snapshot.rewritesLedgerEntries, false);
  assert.equal(comp.snapshot.creditNoteImpliesRefund, false);
  assert.equal(verifyCompensationPlanSnapshot(comp.snapshot).valid, true);
});

test('P6.19-08 [pure]: Flow 8 — Authorized return -> credit-note governance links verified P6.14 snapshots and blocks finalization', () => {
  const pricingSnap = buildPricingSnapshot();
  const ret = makeReturnPlan(pricingSnap);
  assert.equal(ret.ok, true);
  if (!ret.ok || !ret.snapshot) return;

  const cn = evaluateCreditNoteGovernance({
    planId: 'cn-plan-p619-1',
    creditNoteId: CN_1,
    idempotencyKey: 'idem-cn-p619-1',
    requestHashSha256: HASH_B,
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    partyId: PARTY_1,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    targetInvoiceId: INV_1,
    targetInvoiceTenantId: TENANT_A,
    targetInvoiceCustomerId: CUST_1,
    targetInvoiceStatus: 'finalized',
    sourceSalesReturnId: RET_1,
    currency: SUPPORTED_COST_CURRENCY,
    currentStatus: 'draft',
    targetStatus: 'issued',
    evaluatedAtIso: NOW_ISO,
    originalPricingSnapshot: pricingSnap,
    authorizedReturnSnapshot: ret.snapshot,
    compensationSnapshot: null,
    taxEvidence: {
      treatment: 'unspecified',
      netBeforeTaxPaisa: 50_000n,
      claimedTaxAmountPaisa: null,
      claimedTotalWithTaxPaisa: null,
      declaredRateBasisRef: null,
    },
    numberingEvidence: {
      requestedSequenceSeriesId: 'cn-series-main',
      requestedFiscalPeriodKey: 'FY2026',
      claimedFinalInvoiceNumber: null,
    },
    approvalRef: makeApprovalRef('credit_note_approval', CN_1),
    priorCommands: [],
    lines: [
      {
        creditNoteLineId: CN_LINE_1,
        sourceInvoiceLineId: INV_LINE_1,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        originalPriceSnapshotId: PRICE_SNAP_ID,
        creditedQty: 5_000n,
        lineNetCreditPaisa: 50_000n,
      },
    ],
  });
  assert.equal(cn.ok, false);
  assert.equal(cn.isCreditNoteIssued, false);
  assert.ok(cn.diagnostics.length > 0);
});

test('P6.19-09 [pure]: Flow 9 — Invoice governance blocks finalization on P6-OD-04/05 even with claimed final number', () => {
  const pricingSnap = buildPricingSnapshot();
  const inv = evaluateInvoiceGovernance({
    planId: 'inv-plan-p619-1',
    invoiceId: INV_1,
    sourceOrderId: ORDER_1,
    sourceOrderStatus: 'confirmed',
    sourceSaleId: SALE_1,
    sourceSaleStatus: 'posted',
    sourceSaleTenantId: TENANT_A,
    sourceSaleCustomerId: CUST_1,
    sourceSaleOrderId: ORDER_1,
    idempotencyKey: 'idem-inv-p619-1',
    requestHashSha256: HASH_A,
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    partyId: PARTY_1,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    currency: SUPPORTED_COST_CURRENCY,
    currentStatus: 'draft',
    targetStatus: 'finalized',
    isInPlaceMutationAttempt: false,
    evaluatedAtIso: NOW_ISO,
    confirmedPricingSnapshot: pricingSnap,
    taxEvidence: {
      treatment: 'exclusive',
      netBeforeTaxPaisa: 100_000n,
      claimedTaxAmountPaisa: 18_000n,
      claimedTotalWithTaxPaisa: 118_000n,
      declaredRateBasisRef: 'CLAIM-ONLY',
    },
    numberingEvidence: {
      requestedSequenceSeriesId: 'series-main',
      requestedFiscalPeriodKey: 'FY2026',
      claimedFinalInvoiceNumber: 'INV-2026-0001',
    },
    approvalRef: makeApprovalRef('invoice_finalization', INV_1),
    priorCommands: [],
    lines: [
      {
        invoiceLineId: INV_LINE_1,
        saleLineId: SALE_LINE_1,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        priceSnapshotId: PRICE_SNAP_ID,
        invoicedQty: 10_000n,
        unitNetPricePaisa: 10_000n,
        lineNetBeforeTaxPaisa: 100_000n,
      },
    ],
  });
  assert.equal(inv.ok, false);
  assert.equal(inv.isInvoiceFinalized, false);
  assert.equal(inv.isTaxComputedAuthoritatively, false);
  assert.equal(inv.isNumberAssigned, false);
  assert.equal(inv.taxEvaluation.policyDecisionId, 'P6-OD-04');
  assert.equal(inv.taxEvaluation.policyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(inv.numberingEvaluation.policyDecisionId, 'P6-OD-05');
  assert.equal(inv.numberingEvaluation.policyStatus, 'UNRESOLVED_POLICY_REQUIRED');
});

test('P6.19-10 [controlled]: Flow 10 — Offline replay detects exact duplicate and rejects hash mismatch conflict', async () => {
  const port = makeControlledOfflinePersistence();
  const coord = new OfflineSyncCoordinator(port, null);
  const env = makeOfflineEnvelope();

  const first = await coord.processOfflineCommand({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    serverReceivedAtIso: NOW_ISO,
    envelope: env,
  });
  assert.equal(first.outcome, 'accepted_provisional_staged');

  const replay = await coord.processOfflineCommand({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    serverReceivedAtIso: NOW_ISO,
    envelope: env,
  });
  assert.equal(replay.outcome, 'duplicate_command');

  const conflict = await coord.processOfflineCommand({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    serverReceivedAtIso: NOW_ISO,
    envelope: makeOfflineEnvelope({
      payload: makeOfflinePayload({ notes: 'Tampered conflict payload' }),
    }),
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.outcome, 'payload_mismatch');
});

test('P6.19-11 [controlled]: Flow 11 — Approval verification -> consequential command authorization with P5 evidence', async () => {
  const consumed = new Set<string>();
  const driver: UnitOfWorkDriverAdapter = {
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection() {
      return {
        connectionId: 'conn-p619-1',
        async begin() {},
        async setLocalTenantId() {},
        async acquireLocks() {},
        async query() { return { rows: [], rowCount: 0 }; },
        async commit() {},
        async rollback() {},
        async release() {},
      };
    },
  };
  const port: WorkflowApprovalPort = {
    isAvailable: true,
    atomicityClaim: 'controlled_test_double_only',
    async isApprovalConsumed(_tx, tenantId, id) { return consumed.has(`${tenantId}:${id}`); },
    async claimApprovalOnce(_tx, tenantId, id) {
      const k = `${tenantId}:${id}`;
      if (consumed.has(k)) return false;
      consumed.add(k);
      return true;
    },
  };
  const approval = createWorkflowApprovalRecord({
    tenantId: TENANT_A,
    approvalId: 'wf-app-p619-11',
    subjectType: 'credit_limit_override',
    subjectId: ORDER_1,
    requestingActorId: 'salesman-p619-1',
    requestingActorKind: ActorKind.HumanUser,
    approvingActorId: PRINCIPAL_OWNER.actorId,
    approvingActorKind: ActorKind.HumanUser,
    requestedAction: 'credit_override_apply',
    policyContext: 'P6-OD-02',
    decisionStatus: 'approved',
    decidedAtIso: NOW_ISO,
    expiresAtIso: FUTURE_ISO,
    reason: 'Verified owner approval',
    evidenceRefs: ['ev-p619-11'],
    partyApprovalEvidence: {
      approvalId: 'p5-app-p619-11' as PartyApprovalId,
      tenantId: TENANT_A,
      subjectType: 'customer_relationship_lifecycle',
      subjectId: CUST_REL_1,
      subjectVersion: 1,
      status: ApprovalLifecycleStatus.Approved,
      approverActorId: PRINCIPAL_OWNER.actorId,
      submitterActorId: 'salesman-p619-1',
      approverActorKind: ActorKind.HumanUser,
      approverPermissionGranted: true,
      decisionReason: 'Verified P5 evidence',
      decidedAtIso: NOW_ISO,
      expiresAtIso: FUTURE_ISO,
      payloadHash: HASH_A,
      isPersistedAuditRecord: false,
    },
  });
  const coord = new SalesmanWorkflowCoordinator(new TransactionalUnitOfWork(driver), port);
  const res = await coord.executeApprovedAction({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    idempotencyKey: 'idem-wf-11',
    correlationId: 'corr-wf-11',
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
    actionName: 'credit_override_apply',
    approval,
    expectedSubjectType: 'credit_limit_override',
    expectedSubjectId: ORDER_1,
    evaluatedAtIso: NOW_ISO,
  });
  assert.equal(res.ok, true);
  assert.equal(res.code, 'EXECUTION_ELIGIBLE_NOT_POSTED');
  assert.equal(res.mutationsPerformed, false);
  assert.equal(res.realPostgresVerified, false);
});

test('P6.19-12 [pure]: Flow 12 — Dashboard projection preserves authoritative ledger/stock provenance and never fabricates zero', () => {
  const res = buildSalesCommandCentreReadModel({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    reportingWindow: {
      fromIso: '2026-06-01T00:00:00Z',
      toIso: '2026-06-30T23:59:59Z',
      asOfIso: NOW_ISO,
      maxDataAgeSeconds: 3600,
    },
    ordersSource: { sourceName: 'orders', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    creditSource: { sourceName: 'credit', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    warehousesSource: { sourceName: 'warehouses', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    invoicesSource: { sourceName: 'invoices', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    syncConflictsSource: { sourceName: 'offline_sync', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    pagination: { page: 1, pageSize: 25 },
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.customerCredit.totalAuthoritativeReceivablesPaisa, null);
  assert.equal(res.readModel.fulfilmentAndInventory.totalPendingReservationQtyScaled, null);
  assert.equal(res.readModel.aiAuthorityLevel, AiAuthorityLevel.None);
});

// ---------------------------------------------------------------------------
// Section B: Financial & Inventory Integrity (P6.19-13 .. P6.19-18)
// ---------------------------------------------------------------------------

test('P6.19-13 [pure]: Largest-remainder order discount allocation conserves exact BigInt paisa across 3 uneven lines', () => {
  const res = calculateSalesPricing({
    priceSnapshotId: 'psnap-lr-1' as SalesPriceSnapshotId,
    actor: { actorId: PRINCIPAL_OWNER.actorId, actorKind: ActorKind.HumanUser, tenantId: TENANT_A },
    customer: {
      tenantId: TENANT_A,
      customerRelationshipId: CUST_REL_1,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: NOW_ISO,
      commercialTermSnapshotId: 'cterm-lr-1' as CommercialTermSnapshotId,
    },
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      roundingMode: RoundingMode.HalfUp,
      discountStackingMode: 'ordered_additive',
      orderDiscountBasis: 'after_line_discounts',
    },
    taxMode: 'defer_null_unresolved_p6_od_04',
    lines: [LINE_1, LINE_2, LINE_3].map((id, idx) => ({
      salesOrderLineId: id,
      lineNumber: idx + 1,
      tenantId: TENANT_A,
      productId: PROD_1,
      baseUnitId: UNIT_KG,
      packagingId: null,
      packagingConversionRatio: null,
      orderedQty: parseScaledQuantity('1.000'),
      unitListPricePaisa: asPaisa(100n),
      priceWindow: { validFromIso: '2026-01-01T00:00:00Z', validUntilIso: '2027-01-01T00:00:00Z' },
      currency: SUPPORTED_COST_CURRENCY,
      lineDiscounts: [],
      eligibleForOrderDiscount: true,
    })),
    orderDiscount: {
      discountId: 'odisc-lr-1',
      kind: 'fixed_paisa',
      priority: 1,
      amountPaisa: asPaisa(10n),
      schemeRefId: null,
    },
  });
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  if (!res.ok) return;
  const allocatedSum = res.snapshot.outputs.lines.reduce(
    (sum, l) => sum + BigInt(l.allocatedOrderDiscountPaisa),
    0n,
  );
  assert.equal(allocatedSum, 10n);
  assert.equal(BigInt(res.snapshot.outputs.netBeforeTaxPaisa), 290n);
});

test('P6.19-14 [pure]: QUANTITY_SCALE=1000 precision maintained with fractional kg quantities', () => {
  const snap = buildPricingSnapshot({
    lines: [
      {
        salesOrderLineId: LINE_1,
        lineNumber: 1,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        packagingId: null,
        packagingConversionRatio: null,
        orderedQty: parseScaledQuantity('1.125'),
        unitListPricePaisa: asPaisa(800n),
        priceWindow: { validFromIso: '2026-01-01T00:00:00Z', validUntilIso: '2027-01-01T00:00:00Z' },
        currency: SUPPORTED_COST_CURRENCY,
        lineDiscounts: [],
        eligibleForOrderDiscount: true,
      },
    ],
  });
  assert.equal(QUANTITY_SCALE, 1000);
  // 1.125 * 800 = 900 exact paisa
  assert.equal(snap.outputs.netBeforeTaxPaisa, '900');
});

test('P6.19-15 [pure]: Explicit zero ledger balance differs cleanly from missing credit-limit evidence', () => {
  const explicitZero = buildCreditEval(10_000n, {}, {
    ledgerEntries: [],
    cachedArProjectionPaisa: asPaisa(0n),
  });
  assert.equal(explicitZero.approved, true, JSON.stringify(explicitZero.diagnostics));
  assert.equal(explicitZero.snapshot?.outputs.baseExposureBeforeOrderPaisa, '0');

  const missingLimit = buildCreditEval(10_000n, {}, {
    approvedCreditLimitPaisa: null,
  });
  assert.equal(missingLimit.approved, false);
});

test('P6.19-16 [pure]: Snapshot tampering detected across pricing, credit, and invoice governance verifiers', () => {
  const pricing = buildPricingSnapshot();
  assert.equal(verifyPricingSnapshot({ ...pricing, integrityDigest: '0'.repeat(32) }).valid, false);

  const credit = buildCreditEval(10_000n);
  assert.ok(credit.snapshot, JSON.stringify(credit.diagnostics));
  assert.equal(
    verifyCreditExposureSnapshot({ ...credit.snapshot, integrityDigest: '0'.repeat(32) }).valid,
    false,
  );

  assert.equal(verifyInvoiceGovernanceSnapshot({ forged: true }).valid, false);
});

test('P6.19-17 [pure]: Rejects negative and overflow boundary financial inputs', () => {
  const negQty = calculateSalesPricing({
    priceSnapshotId: 'psnap-neg-1' as SalesPriceSnapshotId,
    actor: { actorId: PRINCIPAL_OWNER.actorId, actorKind: ActorKind.HumanUser, tenantId: TENANT_A },
    customer: {
      tenantId: TENANT_A,
      customerRelationshipId: CUST_REL_1,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: NOW_ISO,
      commercialTermSnapshotId: 'cterm-neg-1' as CommercialTermSnapshotId,
    },
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      roundingMode: RoundingMode.HalfUp,
      discountStackingMode: 'ordered_additive',
      orderDiscountBasis: 'after_line_discounts',
    },
    taxMode: 'defer_null_unresolved_p6_od_04',
    lines: [
      {
        salesOrderLineId: LINE_1,
        lineNumber: 1,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        packagingId: null,
        packagingConversionRatio: null,
        orderedQty: asScaledQuantity(-1000n),
        unitListPricePaisa: asPaisa(100n),
        priceWindow: { validFromIso: '2026-01-01T00:00:00Z', validUntilIso: '2027-01-01T00:00:00Z' },
        currency: SUPPORTED_COST_CURRENCY,
        lineDiscounts: [],
        eligibleForOrderDiscount: true,
      },
    ],
    orderDiscount: null,
  });
  assert.equal(negQty.ok, false);

  const overflow = calculateSalesPricing({
    priceSnapshotId: 'psnap-ovf-1' as SalesPriceSnapshotId,
    actor: { actorId: PRINCIPAL_OWNER.actorId, actorKind: ActorKind.HumanUser, tenantId: TENANT_A },
    customer: {
      tenantId: TENANT_A,
      customerRelationshipId: CUST_REL_1,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: NOW_ISO,
      commercialTermSnapshotId: 'cterm-ovf-1' as CommercialTermSnapshotId,
    },
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      roundingMode: RoundingMode.HalfUp,
      discountStackingMode: 'ordered_additive',
      orderDiscountBasis: 'after_line_discounts',
    },
    taxMode: 'defer_null_unresolved_p6_od_04',
    lines: [
      {
        salesOrderLineId: LINE_1,
        lineNumber: 1,
        tenantId: TENANT_A,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        packagingId: null,
        packagingConversionRatio: null,
        orderedQty: parseScaledQuantity('2.000'),
        unitListPricePaisa: asPaisa(MAX_COST_PAISA),
        priceWindow: { validFromIso: '2026-01-01T00:00:00Z', validUntilIso: '2027-01-01T00:00:00Z' },
        currency: SUPPORTED_COST_CURRENCY,
        lineDiscounts: [],
        eligibleForOrderDiscount: true,
      },
    ],
    orderDiscount: null,
  });
  assert.equal(overflow.ok, false);
});

test('P6.19-18 [pure]: Rejects non-immutable ledger entry mutation claims in credit exposure evaluation', () => {
  const credit = buildCreditEval(10_000n, {}, {
    ledgerEntries: [makeLedgerEntry({ isImmutableAppendOnly: false as never })],
  });
  assert.equal(credit.approved, false);
});

// ---------------------------------------------------------------------------
// Section C: Security Hardening & P6.19 Defect Regressions (P6.19-19 .. P6.19-24)
// ---------------------------------------------------------------------------

test('P6.19-19 [regression D-P6.19-01]: Command centre router rejects non-canonical pagination query strings and arrays', async () => {
  const router = createSalesCommandCentreRouter({
    resolvePrincipal: async () => PRINCIPAL_OWNER,
  });
  for (const qs of ['page=0x2', 'page=1e1', 'page=%202%20', 'page=+2', 'page=1&page=2', 'pageSize=00', 'pageSize=101']) {
    const res = await callRouter(router, 'GET', `/api/sales-command-centre/orders?${qs}`);
    assert.equal(res.status, 400, `Expected 400 for query "${qs}", got ${res.status}`);
  }
  const okRes = await callRouter(router, 'GET', '/api/sales-command-centre/orders?page=1&pageSize=25');
  assert.equal(okRes.status, 501);
});

test('P6.19-20 [regression D-P6.19-02]: Command centre router rejects case-variant client tenant parameters', async () => {
  const router = createSalesCommandCentreRouter({
    resolvePrincipal: async () => PRINCIPAL_OWNER,
  });
  for (const qs of ['TENANTID=tenant-beta', 'TenantId=tenant-beta', 'tenant_ID=tenant-beta']) {
    const res = await callRouter(router, 'GET', `/api/sales-command-centre/status?${qs}`);
    assert.equal(res.status, 403, `Expected 403 for query "${qs}", got ${res.status}`);
  }
});

test('P6.19-21 [regression D-P6.19-03]: Command centre router and read-model both enforce NO_AI on CoreDistribution reads', async () => {
  const router = createSalesCommandCentreRouter({
    resolvePrincipal: async () => PRINCIPAL_AI,
  });
  const httpRes = await callRouter(router, 'GET', '/api/sales-command-centre/status');
  assert.equal(httpRes.status, 403);

  const modelRes = buildSalesCommandCentreReadModel({
    principal: PRINCIPAL_AI,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    reportingWindow: { fromIso: '2026-06-01T00:00:00Z', toIso: '2026-06-15T23:59:59Z', asOfIso: NOW_ISO, maxDataAgeSeconds: 3600 },
    ordersSource: { sourceName: 'orders', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    creditSource: { sourceName: 'credit', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    warehousesSource: { sourceName: 'warehouses', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    invoicesSource: { sourceName: 'invoices', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    syncConflictsSource: { sourceName: 'offline_sync', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    pagination: { page: 1, pageSize: 25 },
  });
  assert.equal(modelRes.ok, false);
  if (!modelRes.ok) assert.equal(modelRes.error.code, 'AI_ACTOR_FORBIDDEN');
});

test('P6.19-22 [regression D-P6.19-04]: salesmanWorkflow blocks nested proto pollution, getter accessors, and cycles while allowing DAG refs', () => {
  const nestedProto: Record<string, unknown> = { nested: {} };
  Object.defineProperty(nestedProto.nested, '__proto__', { value: { polluted: true }, enumerable: true });
  const protoRes = authorizeWorkflowAction({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
    clientClaims: nestedProto as never,
  });
  assert.equal(protoRes.allowed, false);
  assert.equal(protoRes.code, 'INVALID_INPUT');

  const accessorClaims: Record<string, unknown> = {};
  Object.defineProperty(accessorClaims, 'claimedRole', {
    get() { return 'distributor_owner'; },
    enumerable: true,
  });
  const accRes = authorizeWorkflowAction({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
    clientClaims: accessorClaims as never,
  });
  assert.equal(accRes.allowed, false);
  assert.equal(accRes.code, 'INVALID_INPUT');

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const cycRes = authorizeWorkflowAction({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
    clientClaims: cyclic as never,
  });
  assert.equal(cycRes.allowed, false);
  assert.equal(cycRes.code, 'INVALID_INPUT');

  const sharedPerms = PRINCIPAL_OWNER.permissions;
  const dagRes = authorizeWorkflowAction({
    principal: { ...PRINCIPAL_OWNER, permissions: sharedPerms },
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.ORDER_READ,
    actionName: 'order_read',
    isStateMutating: false,
    clientClaims: { claimedPermissions: sharedPerms },
  });
  assert.equal(dagRes.allowed, true);
});

test('P6.19-23 [pure]: Cross-tenant read-model rejection detects embedded cross-tenant record inside tenant-scoped envelope', () => {
  const res = buildSalesCommandCentreReadModel({
    principal: PRINCIPAL_OWNER,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    reportingWindow: { fromIso: '2026-06-01T00:00:00Z', toIso: '2026-06-15T23:59:59Z', asOfIso: NOW_ISO, maxDataAgeSeconds: 3600 },
    ordersSource: { sourceName: 'orders', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    creditSource: { sourceName: 'credit', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    warehousesSource: {
      sourceName: 'warehouses',
      availability: 'available',
      asOfIso: NOW_ISO,
      completeness: 'complete',
      records: [
        {
          warehouseId: 'wh-rogue',
          tenantId: TENANT_B,
          reservationPendingQtyScaled: 1000n,
          stockLedgerAsOfIso: NOW_ISO,
          stockLedgerAvailableQtyScaled: 5000n,
          isStockLedgerAvailable: true,
        },
      ],
    },
    invoicesSource: { sourceName: 'invoices', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    syncConflictsSource: { sourceName: 'offline_sync', availability: 'unavailable', asOfIso: null, completeness: 'partial', records: [] },
    pagination: { page: 1, pageSize: 25 },
  });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.error.code, 'CROSS_TENANT_RECORD_DETECTED');
});

test('P6.19-24 [controlled]: Read-only command centre router rejects all mutating HTTP verbs with 405', async () => {
  const router = createSalesCommandCentreRouter({
    resolvePrincipal: async () => PRINCIPAL_OWNER,
  });
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await callRouter(router, method, '/api/sales-command-centre/orders');
    assert.equal(res.status, 405, `Expected 405 for ${method}, got ${res.status}`);
  }
});

// ---------------------------------------------------------------------------
// Section D: Concurrency & Failure Injection (P6.19-25 .. P6.19-30)
// ---------------------------------------------------------------------------

test('P6.19-25 [controlled]: Concurrent duplicate approval executions converge to 1 win and 2 replays', async () => {
  const consumed = new Set<string>();
  const driver: UnitOfWorkDriverAdapter = {
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection() {
      return {
        connectionId: 'c-conc',
        async begin() {},
        async setLocalTenantId() {},
        async acquireLocks() {},
        async query() { return { rows: [], rowCount: 0 }; },
        async commit() {},
        async rollback() {},
        async release() {},
      };
    },
  };
  const port: WorkflowApprovalPort = {
    isAvailable: true,
    atomicityClaim: 'controlled_test_double_only',
    async isApprovalConsumed(_tx, t, id) { return consumed.has(`${t}:${id}`); },
    async claimApprovalOnce(_tx, t, id) {
      const k = `${t}:${id}`;
      if (consumed.has(k)) return false;
      consumed.add(k);
      return true;
    },
  };
  const approval = createWorkflowApprovalRecord({
    tenantId: TENANT_A,
    approvalId: 'wf-app-conc-3',
    subjectType: 'credit_limit_override',
    subjectId: ORDER_1,
    requestingActorId: 'salesman-1',
    requestingActorKind: ActorKind.HumanUser,
    approvingActorId: PRINCIPAL_OWNER.actorId,
    approvingActorKind: ActorKind.HumanUser,
    requestedAction: 'credit_override_apply',
    policyContext: 'P6-OD-02',
    decisionStatus: 'approved',
    decidedAtIso: NOW_ISO,
    expiresAtIso: FUTURE_ISO,
    reason: 'Concurrent race test',
    evidenceRefs: ['ev-conc'],
    partyApprovalEvidence: null,
  });
  const coord = new SalesmanWorkflowCoordinator(new TransactionalUnitOfWork(driver), port);
  const outcomes = await Promise.all([1, 2, 3].map((i) =>
    coord.executeApprovedAction({
      principal: PRINCIPAL_OWNER,
      tenantContext: CTX_A,
      targetTenantId: TENANT_A,
      idempotencyKey: `idem-c3-${i}`,
      correlationId: `corr-c3-${i}`,
      requiredPermission: SALESMAN_WORKFLOW_PERMISSIONS.CREDIT_OVERRIDE_APPROVE,
      actionName: 'credit_override_apply',
      approval,
      expectedSubjectType: 'credit_limit_override',
      expectedSubjectId: ORDER_1,
      evaluatedAtIso: NOW_ISO,
    }),
  ));
  assert.equal(outcomes.filter((r) => r.ok).length, 1);
  assert.equal(outcomes.filter((r) => !r.ok && r.code === 'APPROVAL_ALREADY_CONSUMED').length, 2);
});

test('P6.19-26 [controlled]: Concurrent duplicate offline submissions converge to 1 accepted and 1 replay', async () => {
  const port = makeControlledOfflinePersistence();
  const coord = new OfflineSyncCoordinator(port, null);
  const env = makeOfflineEnvelope();
  const [a, b] = await Promise.all([
    coord.processOfflineCommand({ principal: PRINCIPAL_OWNER, tenantContext: CTX_A, serverReceivedAtIso: NOW_ISO, envelope: env }),
    coord.processOfflineCommand({ principal: PRINCIPAL_OWNER, tenantContext: CTX_A, serverReceivedAtIso: NOW_ISO, envelope: env }),
  ]);
  assert.equal([a, b].filter((r) => r.outcome === 'accepted_provisional_staged').length, 1);
  assert.equal([a, b].filter((r) => r.outcome === 'duplicate_command').length, 1);
});

test('P6.19-27 [controlled]: UnitOfWork fails closed on connection acquisition failure', async () => {
  const uow = new TransactionalUnitOfWork({
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection() { throw new Error('ECONNREFUSED simulated'); },
  });
  const res = await uow.runInTransaction(
    {
      tenantContext: CTX_A,
      actorId: PRINCIPAL_OWNER.actorId,
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-fail-acq',
      lockKeys: [createCanonicalLockKey('idempotency', TENANT_A, 'k1')],
    },
    async () => 'should-not-run',
  );
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, 'CONNECTION_ACQUIRE_FAILED');
});

test('P6.19-28 [controlled]: UnitOfWork rolls back and invalidates leaked TxHandle after work failure', async () => {
  let rolledBack = false;
  let leakedHandle: { query: (sql: string) => Promise<unknown> } | null = null;
  const conn: UnitOfWorkConnection = {
    connectionId: 'conn-rb-1',
    async begin() {},
    async setLocalTenantId() {},
    async acquireLocks() {},
    async query() { return { rows: [], rowCount: 0 }; },
    async commit() { throw new Error('Must not commit'); },
    async rollback() { rolledBack = true; },
    async release() {},
  };
  const uow = new TransactionalUnitOfWork({
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection() { return conn; },
  });
  const res = await uow.runInTransaction(
    {
      tenantContext: CTX_A,
      actorId: PRINCIPAL_OWNER.actorId,
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-rb-1',
      lockKeys: [createCanonicalLockKey('sales_order', TENANT_A, ORDER_1)],
    },
    async (tx) => {
      leakedHandle = tx;
      throw new Error('Domain invariant failure');
    },
  );
  assert.equal(res.ok, false);
  assert.equal(rolledBack, true);
  assert.ok(leakedHandle);
  await assert.rejects(() => leakedHandle!.query('SELECT 1'), UnitOfWorkError);
});

test('P6.19-29 [controlled]: UnitOfWork discards connection when rollback fails', async () => {
  let destroyed = false;
  const conn: UnitOfWorkConnection = {
    connectionId: 'conn-rbfail',
    async begin() {},
    async setLocalTenantId() {},
    async acquireLocks() {},
    async query() { return { rows: [], rowCount: 0 }; },
    async commit() {},
    async rollback() { throw new Error('Rollback socket reset'); },
    async release(destroyConnection) { destroyed = destroyConnection; },
  };
  const uow = new TransactionalUnitOfWork({
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection() { return conn; },
  });
  const res = await uow.runInTransaction(
    {
      tenantContext: CTX_A,
      actorId: PRINCIPAL_OWNER.actorId,
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-rbfail',
      lockKeys: [createCanonicalLockKey('sales_order', TENANT_A, ORDER_1)],
    },
    async () => { throw new Error('Primary error'); },
  );
  assert.equal(res.ok, false);
  assert.equal(destroyed, true);
  if (!res.ok) assert.equal(res.connectionDiscarded, true);
});

test('P6.19-30 [controlled]: UnitOfWork never retries ambiguous COMMIT_FAILED and blocked DB simulates restart safety', async () => {
  let commitAttempts = 0;
  let acquireAttempts = 0;
  const conn: UnitOfWorkConnection = {
    connectionId: 'conn-ambig',
    async begin() {},
    async setLocalTenantId() {},
    async acquireLocks() {},
    async query() { return { rows: [], rowCount: 0 }; },
    async commit() {
      commitAttempts += 1;
      const err = new Error('Connection lost during COMMIT') as Error & { code: string };
      err.code = '40001';
      throw err;
    },
    async rollback() {},
    async release() {},
  };
  const uow = new TransactionalUnitOfWork({
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection() {
      acquireAttempts += 1;
      return conn;
    },
  });
  const res = await uow.runInTransaction(
    {
      tenantContext: CTX_A,
      actorId: PRINCIPAL_OWNER.actorId,
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-ambig',
      lockKeys: [createCanonicalLockKey('idempotency', TENANT_A, 'idem-ambig')],
      maxRetries: 3,
    },
    async () => 'ok',
  );
  assert.equal(res.ok, false);
  assert.equal(commitAttempts, 1);
  assert.equal(acquireAttempts, 1);
  if (!res.ok) assert.equal(res.code, 'COMMIT_FAILED');

  const restartRes = await createBlockedPostgresUnitOfWork().runInTransaction(
    {
      tenantContext: CTX_A,
      actorId: PRINCIPAL_OWNER.actorId,
      actorKind: ActorKind.HumanUser,
      correlationId: 'corr-restart',
      lockKeys: [createCanonicalLockKey('idempotency', TENANT_A, 'idem-restart')],
    },
    async () => 'ok',
  );
  assert.equal(restartRes.ok, false);
  if (!restartRes.ok) assert.equal(restartRes.code, 'NO_AUTHORITATIVE_DATABASE');
});

// ---------------------------------------------------------------------------
// Section E: Performance & Resource Safety (P6.19-31 .. P6.19-34)
// ---------------------------------------------------------------------------

test('P6.19-31 [pure]: Enforces documented collection, payload, window, and pagination bounds', () => {
  assert.equal(MAX_SALES_ORDER_LINES, 500);
  assert.equal(MAX_OFFLINE_LINES, 100);
  assert.equal(MAX_OFFLINE_PAYLOAD_BYTES, 16_384);
  assert.equal(MAX_REPORTING_WINDOW_DAYS, 92);
  assert.equal(MAX_PAGE_SIZE, 100);

  const oversizedOffline = makeOfflineEnvelope({
    payload: makeOfflinePayload({
      lines: Array.from({ length: MAX_OFFLINE_LINES + 1 }, (_, i) => ({
        salesOrderLineId: `sol-${i}` as SalesOrderLineId,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        requestedQty: 1_000n,
      })),
    }),
  });
  const offRes = validateOfflineCommandEnvelope(oversizedOffline);
  assert.equal(offRes.valid, false);
});

test('P6.19-32 [pure]: Repeated snapshot verification produces consistent valid outcomes (measured timing)', () => {
  const pricing = buildPricingSnapshot();
  const credit = buildCreditEval(100_000n);
  assert.ok(credit.snapshot, JSON.stringify(credit.diagnostics));

  const iterations = 100;
  const t0 = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    assert.equal(verifyPricingSnapshot(pricing).valid, true);
    assert.equal(verifyCreditExposureSnapshot(credit.snapshot).valid, true);
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs >= 0);
  console.log(`[P6.19-PERF] verified ${iterations} pricing+credit snapshot pairs in ${elapsedMs.toFixed(2)} ms`);
});

test('P6.19-33 [pure]: Large 200-line pricing and 100-line offline validation are deterministic across repeated runs', () => {
  const makeLines = () =>
    Array.from({ length: 200 }, (_, i) => ({
      salesOrderLineId: `sol-perf-${i}` as SalesOrderLineId,
      lineNumber: i + 1,
      tenantId: TENANT_A,
      productId: PROD_1,
      baseUnitId: UNIT_KG,
      packagingId: null,
      packagingConversionRatio: null,
      orderedQty: parseScaledQuantity('2.500'),
      unitListPricePaisa: asPaisa(1000n + BigInt(i)),
      priceWindow: { validFromIso: '2026-01-01T00:00:00Z', validUntilIso: '2027-01-01T00:00:00Z' },
      currency: SUPPORTED_COST_CURRENCY,
      lineDiscounts: [],
      eligibleForOrderDiscount: true,
    }));

  const t0 = performance.now();
  const run1 = buildPricingSnapshot({ lines: makeLines() });
  const run2 = buildPricingSnapshot({ lines: makeLines() });
  const elapsedMs = performance.now() - t0;
  assert.equal(run1.integrityDigest, run2.integrityDigest);
  assert.equal(run1.outputs.netBeforeTaxPaisa, run2.outputs.netBeforeTaxPaisa);
  console.log(`[P6.19-PERF] 200-line pricing x2 deterministic run in ${elapsedMs.toFixed(2)} ms`);

  const env100 = makeOfflineEnvelope({
    payload: makeOfflinePayload({
      lines: Array.from({ length: 100 }, (_, i) => ({
        salesOrderLineId: `sol-off-${i}` as SalesOrderLineId,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        requestedQty: 1_000n,
      })),
    }),
  });
  assert.equal(validateOfflineCommandEnvelope(env100).valid, true);
});

test('P6.19-34 [static hygiene]: Zero forbidden runtime APIs in executable lines across server/sales and src/shared/sales*', () => {
  const files = [
    ...fs.readdirSync('server/sales').filter((f) => f.endsWith('.ts')).map((f) => path.join('server/sales', f)),
    ...fs.readdirSync('src/shared').filter((f) => f.startsWith('sales') && f.endsWith('.ts')).map((f) => path.join('src/shared', f)),
  ];
  const forbidden = [
    /\bprocess\.env\b/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /\beval\s*\(/,
    /\bnew Function\b/,
    /\bDate\.now\b/,
    /\bnew Date\b/,
    /\bMath\.random\b/,
    /\.localeCompare\b/,
    /\bparseFloat\b/,
    /\.toFixed\b/,
  ];
  const hits: string[] = [];
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
      for (const re of forbidden) {
        if (re.test(line)) {
          hits.push(`${file}:${idx + 1}: ${re.source}`);
        }
      }
    });
  }
  assert.deepEqual(hits, []);
});
