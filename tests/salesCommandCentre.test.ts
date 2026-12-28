/**
 * Adversarial Contract, Read-Model & Fail-Closed API Router Tests for
 * P6.17 — Distributor Sales Command Centre & Operational Visibility.
 *
 * IMPORTANT: These tests verify pure read-model aggregation, BigInt precision,
 * UNAVAILABLE vs. empty semantics, reconciliation exceptions, sensitive field
 * stripping, deterministic digests, and fail-closed Express HTTP routes using
 * controlled in-memory fixtures ONLY. They do NOT verify live PostgreSQL or
 * live multi-tenant production auth infrastructure.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';

import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { QUANTITY_SCALE } from '../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import { RoundingMode, asPaisa } from '../src/shared/money.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  evaluateCreditExposure,
  type ImmutableCreditExposureSnapshot,
} from '../src/shared/salesCreditEngine.ts';
import {
  SALES_PROVISIONAL_PERMISSIONS,
  type CustomerLedgerEntryId,
  type SalesAuditEventId,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOutboxEventId,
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
  type TenantId,
} from '../src/shared/security.ts';
import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
  MAX_PAGE_SIZE,
  MAX_REPORTING_WINDOW_DAYS,
  SALES_COMMAND_CENTRE_VERSION,
  buildSalesCommandCentreReadModel,
  type CommandCentreCreditInput,
  type CommandCentreOrderInput,
  type SalesCommandCentreInput,
} from '../server/sales/salesCommandCentre.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const PARTY_1 = 'party-1' as PartyId;
const CUST_1 = 'cust-1' as CustomerId;
const CUST_REL_1 = 'cust-rel-1' as CustomerRelationshipId;
const PROD_1 = 'prod-rice' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const ORDER_1 = 'so-1001' as SalesOrderId;
const LINE_1 = 'sol-01' as SalesOrderLineId;
const SNAP_ID = 'psnap-1' as SalesPriceSnapshotId;

const FROM_ISO = '2026-06-01T00:00:00Z';
const TO_ISO = '2026-06-30T23:59:59Z';
const AS_OF_ISO = '2026-06-15T12:00:00Z';

const PRINCIPAL_A: AuthPrincipal = Object.freeze({
  actorId: 'mgr-ops-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['distributor_manager'],
  permissions: [SALES_PROVISIONAL_PERMISSIONS.ORDER_READ],
});

const NO_PERM_PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'guest-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['viewer'],
  permissions: [],
});

const CTX_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

function buildPricingSnapshot(tenantId: TenantId = TENANT_A): ImmutablePricingCalculationSnapshot {
  const res = calculateSalesPricing({
    priceSnapshotId: SNAP_ID,
    actor: { actorId: 'sales-1', actorKind: ActorKind.HumanUser, tenantId },
    customer: {
      tenantId,
      customerRelationshipId: CUST_REL_1,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: AS_OF_ISO,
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
        tenantId,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        packagingId: null,
        packagingConversionRatio: null,
        orderedQty: asScaledQuantity(10_000n),
        unitListPricePaisa: asPaisa(10_000n),
        priceWindow: { validFromIso: '2026-06-01T00:00:00Z', validUntilIso: '2026-12-31T23:59:59Z' },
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

function buildCreditSnapshot(tenantId: TenantId = TENANT_A): ImmutableCreditExposureSnapshot {
  const res = evaluateCreditExposure({
    exposureSnapshotId: 'cexp-1',
    salesOrderId: ORDER_1,
    orderVersion: 1,
    actor: { actorId: 'sales-1', actorKind: ActorKind.HumanUser, tenantId },
    evaluatedAtIso: AS_OF_ISO,
    orderExposurePaisa: asPaisa(20_000n),
    policyMode: 'explicit_caller_simulation',
    simulationPolicy: {
      pendingChequeTreatment: 'include_in_exposure',
      unappliedCreditTreatment: 'exclude_pending_policy',
      orderExposureBasis: 'net_before_tax_preview',
      maxEvidenceAgeSeconds: 3600,
      allowOverrideWithValidApproval: false,
    },
    evidence: {
      tenantId,
      partyId: PARTY_1,
      customerId: CUST_1,
      customerRelationshipId: CUST_REL_1,
      partyLifecycleStatus: 'active',
      customerLifecycleStatus: 'active',
      currency: SUPPORTED_COST_CURRENCY,
      approvedCreditLimitPaisa: asPaisa(100_000n),
      ledgerEntries: [
        {
          entryId: 'le-1' as CustomerLedgerEntryId,
          tenantId,
          partyId: PARTY_1,
          customerId: CUST_1,
          customerRelationshipId: CUST_REL_1,
          sequence: 1n,
          entryType: 'invoice_debit',
          direction: 'debit',
          currency: SUPPORTED_COST_CURRENCY,
          amountPaisa: asPaisa(50_000n),
          sourceDocType: 'invoice',
          sourceDocId: 'inv-1',
          reversalOfEntryId: null,
          policyGateDecisionId: 'P6-OD-02',
          approvalRefId: null,
          idempotencyKey: 'idem-le-1',
          auditRef: {
            auditEventId: 'aud-1' as SalesAuditEventId,
            outboxEventId: 'out-1' as SalesOutboxEventId,
            correlationId: 'corr-1',
            causationId: null,
            actorId: 'user-ar-1',
            actorKind: ActorKind.HumanUser,
            occurredAtIso: '2026-06-10T10:00:00Z',
            isPersisted: false,
          },
          postedByActorId: 'user-ar-1',
          postedAtIso: '2026-06-10T10:00:00Z',
          isImmutableAppendOnly: true,
        },
      ],
      pendingConfirmedOrderPaisa: asPaisa(10_000n),
      pendingChequeExposurePaisa: asPaisa(0n),
      unappliedPaymentCreditPaisa: asPaisa(0n),
      otherExposurePaisa: asPaisa(0n),
      cachedArProjectionPaisa: asPaisa(50_000n),
      evidenceCapturedAtIso: '2026-06-15T11:50:00Z',
      isSnapshotComplete: true,
    },
  });
  assert.equal(res.approved, true);
  assert.ok(res.snapshot);
  return res.snapshot;
}

function makeOrder(overrides: Partial<CommandCentreOrderInput> = {}): CommandCentreOrderInput {
  return {
    salesOrderId: ORDER_1,
    tenantId: TENANT_A,
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    warehouseId: 'wh-main',
    status: 'confirmed',
    reportedNetTotalPaisa: 100_000n,
    orderDateIso: '2026-06-15T10:00:00Z',
    isDelayedOrBlocked: false,
    pendingDeliveryHandover: false,
    pricingSnapshot: buildPricingSnapshot(),
    lines: [
      {
        lineId: LINE_1,
        productId: PROD_1,
        orderedQtyScaled: 10_000n,
        fulfilledQtyScaled: 6_000n,
        backorderedQtyScaled: 4_000n,
        cancelledQtyScaled: 0n,
        returnedQtyScaled: 0n,
        lineNetPaisa: 100_000n,
      },
    ],
    customerEmail: 'secret@example.com',
    customerPhone: '+92-300-0000000',
    customerCnic: '42101-1234567-1',
    ...overrides,
  };
}

function makeCredit(overrides: Partial<CommandCentreCreditInput> = {}): CommandCentreCreditInput {
  return {
    customerId: CUST_1,
    customerRelationshipId: CUST_REL_1,
    tenantId: TENANT_A,
    customerRestrictedOrHeld: false,
    authoritativeLedgerBalancePaisa: 50_000n,
    dashboardProjectionHintPaisa: 50_000n,
    creditSnapshot: buildCreditSnapshot(),
    evidenceAsOfIso: '2026-06-15T11:55:00Z',
    ...overrides,
  };
}

function makeBaseInput(overrides: Partial<SalesCommandCentreInput> = {}): SalesCommandCentreInput {
  return {
    principal: PRINCIPAL_A,
    tenantContext: CTX_A,
    targetTenantId: TENANT_A,
    reportingWindow: {
      fromIso: FROM_ISO,
      toIso: TO_ISO,
      asOfIso: AS_OF_ISO,
      maxDataAgeSeconds: 3600,
    },
    ordersSource: {
      sourceName: 'orders_fixture',
      availability: 'available',
      asOfIso: '2026-06-15T11:59:00Z',
      completeness: 'complete',
      records: [makeOrder()],
    },
    creditSource: {
      sourceName: 'credit_fixture',
      availability: 'available',
      asOfIso: '2026-06-15T11:55:00Z',
      completeness: 'complete',
      records: [makeCredit()],
    },
    warehousesSource: {
      sourceName: 'warehouses_fixture',
      availability: 'available',
      asOfIso: '2026-06-15T11:58:00Z',
      completeness: 'complete',
      records: [
        {
          warehouseId: 'wh-main',
          tenantId: TENANT_A,
          reservationPendingQtyScaled: 4_000n,
          stockLedgerAsOfIso: '2026-06-15T11:58:00Z',
          stockLedgerAvailableQtyScaled: 25_000n,
          isStockLedgerAvailable: true,
        },
      ],
    },
    invoicesSource: {
      sourceName: 'invoices_fixture',
      availability: 'available',
      asOfIso: '2026-06-15T11:58:00Z',
      completeness: 'complete',
      records: [
        {
          invoiceId: 'inv-1',
          tenantId: TENANT_A,
          salesOrderId: ORDER_1,
          status: 'draft',
          netBeforeTaxPaisa: 100_000n,
          taxPolicyHold: true,
          numberingPolicyHold: true,
        },
      ],
    },
    syncConflictsSource: {
      sourceName: 'offline_sync_fixture',
      availability: 'available',
      asOfIso: '2026-06-15T11:58:00Z',
      completeness: 'complete',
      records: [],
    },
    ...overrides,
  };
}

// 1. Cross-tenant data isolation
test('P6.17-01: rejects cross-tenant records and mismatched tenant context', () => {
  const crossRec = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [makeOrder({ tenantId: TENANT_B })],
      },
    }),
  );
  assert.equal(crossRec.ok, false);
  if (!crossRec.ok) assert.equal(crossRec.error.code, 'CROSS_TENANT_RECORD_DETECTED');

  const crossCtx = buildSalesCommandCentreReadModel(
    makeBaseInput({ targetTenantId: TENANT_B }),
  );
  assert.equal(crossCtx.ok, false);
  if (!crossCtx.ok) assert.equal(crossCtx.error.code, 'TENANT_MISMATCH');
});

// 2. Unauthorized dashboard access
test('P6.17-02: fails closed on header_unverified context and missing ORDER_READ permission', () => {
  const unverified = buildSalesCommandCentreReadModel(
    makeBaseInput({
      tenantContext: { tenantId: TENANT_A, isolationMode: 'strict_row_scoped', source: 'header_unverified' },
    }),
  );
  assert.equal(unverified.ok, false);
  if (!unverified.ok) assert.equal(unverified.error.code, 'UNVERIFIED_TENANT_CONTEXT');

  const denied = buildSalesCommandCentreReadModel(
    makeBaseInput({ principal: NO_PERM_PRINCIPAL }),
  );
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.error.code, 'PERMISSION_DENIED');
});

// 3. Missing source data -> UNAVAILABLE (never zero)
test('P6.17-03: reports missing/null sources as UNAVAILABLE with null metrics, never zero', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: null,
      creditSource: null,
      warehousesSource: null,
      invoicesSource: null,
      syncConflictsSource: null,
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.salesOverview.availability, 'UNAVAILABLE');
  assert.equal(res.readModel.salesOverview.totalSalesNetPaisa, null);
  assert.equal(res.readModel.salesOverview.orderCount, null);
  assert.equal(res.readModel.customerCredit.totalAuthoritativeReceivablesPaisa, null);
  assert.equal(res.readModel.fulfilmentAndInventory.totalPendingReservationQtyScaled, null);
  assert.equal(
    res.readModel.exceptions.items.filter((e) => e.reasonCode === 'SOURCE_UNAVAILABLE').length,
    5,
  );
});

// 4. Stale source data
test('P6.17-04: flags stale source timestamps with DATA_STALE exception', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_fixture',
        availability: 'available',
        asOfIso: '2026-06-15T09:00:00Z',
        completeness: 'complete',
        records: [makeOrder()],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.provenance.orders.freshness, 'stale');
  assert.ok(res.readModel.exceptions.items.some((e) => e.reasonCode === 'DATA_STALE'));
});

// 5. Unknown lifecycle statuses
test('P6.17-05: surfaces unrecognized order and invoice statuses without silent normalization', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [makeOrder({ status: 'mystery_shipped' })],
      },
      invoicesSource: {
        sourceName: 'invoices_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [
          {
            invoiceId: 'inv-weird',
            tenantId: TENANT_A,
            salesOrderId: ORDER_1,
            status: 'unknown_settled',
            netBeforeTaxPaisa: 100_000n,
            taxPolicyHold: false,
            numberingPolicyHold: false,
          },
        ],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.orderOperations.orders?.items[0]?.isValidP6Status, false);
  assert.equal(res.readModel.orderOperations.orders?.items[0]?.status, 'mystery_shipped');
  assert.equal(
    res.readModel.exceptions.items.filter((e) => e.reasonCode === 'UNKNOWN_LIFECYCLE_STATUS').length,
    2,
  );
});

// 6. Inconsistent order totals
test('P6.17-06: detects order total vs line-sum inconsistency', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [makeOrder({ reportedNetTotalPaisa: 999_999n })],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.ok(
    res.readModel.exceptions.items.some(
      (e) => e.reasonCode === 'ORDER_TOTAL_INCONSISTENCY' && e.severity === 'critical',
    ),
  );
});

// 7. BigInt money precision beyond MAX_SAFE_INTEGER
test('P6.17-07: preserves exact BigInt paisa precision beyond Number.MAX_SAFE_INTEGER', () => {
  const bigAmt = 9_007_199_254_740_995n; // > 2^53 - 1
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [
          makeOrder({
            salesOrderId: 'so-big-1' as SalesOrderId,
            reportedNetTotalPaisa: bigAmt,
            lines: [
              {
                lineId: 'l-1',
                productId: PROD_1,
                orderedQtyScaled: 1_000n,
                fulfilledQtyScaled: 1_000n,
                backorderedQtyScaled: 0n,
                cancelledQtyScaled: 0n,
                returnedQtyScaled: 0n,
                lineNetPaisa: bigAmt,
              },
            ],
          }),
          makeOrder({
            salesOrderId: 'so-big-2' as SalesOrderId,
            reportedNetTotalPaisa: 5n,
            lines: [
              {
                lineId: 'l-2',
                productId: PROD_1,
                orderedQtyScaled: 1_000n,
                fulfilledQtyScaled: 1_000n,
                backorderedQtyScaled: 0n,
                cancelledQtyScaled: 0n,
                returnedQtyScaled: 0n,
                lineNetPaisa: 5n,
              },
            ],
          }),
        ],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.salesOverview.totalSalesNetPaisa, '9007199254741000');
});

// 8. Quantity precision at scale 1000
test('P6.17-08: preserves exact scaled quantities at QUANTITY_SCALE = 1000', () => {
  assert.equal(QUANTITY_SCALE, 1000);
  const res = buildSalesCommandCentreReadModel(makeBaseInput());
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.quantityScale, 1000);
  assert.equal(res.readModel.salesOverview.orderedQtyScaled, '10000');
  assert.equal(res.readModel.salesOverview.fulfilledQtyScaled, '6000');
  assert.equal(res.readModel.salesOverview.backorderedQtyScaled, '4000');
});

// 9. Missing pricing snapshots
test('P6.17-09: flags orders missing immutable P6.08 pricing snapshots', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [makeOrder({ pricingSnapshot: null })],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.ok(res.readModel.exceptions.items.some((e) => e.reasonCode === 'PRICING_SNAPSHOT_MISSING'));
});

// 10. Tampered pricing snapshots
test('P6.17-10: detects tampered P6.08 pricing snapshots', () => {
  const snap = buildPricingSnapshot();
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [makeOrder({ pricingSnapshot: { ...snap, integrityDigest: 'f'.repeat(32) } })],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.ok(
    res.readModel.exceptions.items.some(
      (e) => e.reasonCode === 'PRICING_SNAPSHOT_INVALID' && e.severity === 'critical',
    ),
  );
});

// 11. Incomplete, stale & held credit evidence
test('P6.17-11: flags missing, stale, and restricted customer credit evidence', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      creditSource: {
        sourceName: 'credit_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [
          makeCredit({
            customerId: 'cust-missing',
            customerRestrictedOrHeld: true,
            creditSnapshot: null,
          }),
          makeCredit({
            customerId: 'cust-stale',
            evidenceAsOfIso: '2026-06-15T01:00:00Z',
          }),
        ],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.customerCredit.restrictedOrHeldCount, 1);
  assert.equal(res.readModel.customerCredit.customersWithIncompleteEvidence, 2);
  assert.ok(res.readModel.exceptions.items.some((e) => e.reasonCode === 'CREDIT_EVIDENCE_MISSING'));
  assert.ok(res.readModel.exceptions.items.some((e) => e.reasonCode === 'CREDIT_EVIDENCE_STALE'));
  assert.ok(res.readModel.exceptions.items.some((e) => e.reasonCode === 'CUSTOMER_RESTRICTED_OR_HELD'));
});

// 12. Incorrect ledger projection
test('P6.17-12: flags mismatch between dashboard projection hint and authoritative AR ledger', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      creditSource: {
        sourceName: 'credit_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [
          makeCredit({
            authoritativeLedgerBalancePaisa: 50_000n,
            dashboardProjectionHintPaisa: 42_000n,
          }),
        ],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.balancesDerivedFromDashboardAggregates, false);
  assert.equal(res.readModel.customerCredit.totalAuthoritativeReceivablesPaisa, '50000');
  assert.ok(res.readModel.exceptions.items.some((e) => e.reasonCode === 'LEDGER_PROJECTION_MISMATCH'));
});

// 13. Fulfilment reconciliation mismatch
test('P6.17-13: detects fulfilment conservation discrepancy and preserves P3.3 stock authority', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [
          makeOrder({
            lines: [
              {
                lineId: 'sol-bad',
                productId: PROD_1,
                orderedQtyScaled: 10_000n,
                fulfilledQtyScaled: 8_000n,
                backorderedQtyScaled: 5_000n,
                cancelledQtyScaled: 0n,
                returnedQtyScaled: 0n,
                lineNetPaisa: 100_000n,
              },
            ],
          }),
        ],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.stockDerivedFromSalesProjection, false);
  assert.ok(res.readModel.exceptions.items.some((e) => e.reasonCode === 'FULFILMENT_DISCREPANCY'));
});

// 14. Invoice governance holds
test('P6.17-14: surfaces P6-OD-04 and P6-OD-05 invoice governance holds', () => {
  const res = buildSalesCommandCentreReadModel(makeBaseInput());
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.ok(res.readModel.exceptions.items.some((e) => e.reasonCode === 'INVOICE_GOVERNANCE_HOLD'));
  assert.ok(res.readModel.openPolicyGates.includes('P6-OD-04'));
  assert.ok(res.readModel.openPolicyGates.includes('P6-OD-05'));
});

// 15. Offline synchronization conflicts
test('P6.17-15: surfaces P6.16 offline synchronization conflicts as prioritized exceptions', () => {
  const res = buildSalesCommandCentreReadModel(
    makeBaseInput({
      syncConflictsSource: {
        sourceName: 'offline_sync_fixture',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [
          {
            commandId: 'cmd-conflict-1',
            tenantId: TENANT_A,
            salesOrderId: ORDER_1,
            outcome: 'payload_mismatch',
            reasonCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
            serverReceivedAtIso: AS_OF_ISO,
          },
        ],
      },
    }),
  );
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.ok(
    res.readModel.exceptions.items.some(
      (e) =>
        e.reasonCode === 'OFFLINE_SYNC_CONFLICT' &&
        e.severity === 'high' &&
        e.affectedEntityId === 'cmd-conflict-1',
    ),
  );
});

// 16. Pagination and bounded-query limits
test('P6.17-16: rejects unbounded reporting windows and invalid pagination bounds', () => {
  const wideWindow = buildSalesCommandCentreReadModel(
    makeBaseInput({
      reportingWindow: {
        fromIso: '2026-01-01T00:00:00Z',
        toIso: '2026-12-31T00:00:00Z',
        asOfIso: AS_OF_ISO,
        maxDataAgeSeconds: 3600,
      },
    }),
  );
  assert.equal(wideWindow.ok, false);
  if (!wideWindow.ok) {
    assert.equal(wideWindow.error.code, 'INVALID_REPORTING_WINDOW');
    assert.ok(wideWindow.error.message.includes(String(MAX_REPORTING_WINDOW_DAYS)));
  }

  const badPage = buildSalesCommandCentreReadModel(
    makeBaseInput({ pagination: { page: 1, pageSize: MAX_PAGE_SIZE + 1 } }),
  );
  assert.equal(badPage.ok, false);
  if (!badPage.ok) assert.equal(badPage.error.code, 'INVALID_PAGINATION');
});

// 17. Empty datasets vs unavailable datasets
test('P6.17-17: distinguishes empty available datasets (0 / empty) from unavailable datasets (null)', () => {
  const emptyRes = buildSalesCommandCentreReadModel(
    makeBaseInput({
      ordersSource: {
        sourceName: 'orders_empty',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [],
      },
      creditSource: {
        sourceName: 'credit_empty',
        availability: 'available',
        asOfIso: AS_OF_ISO,
        completeness: 'complete',
        records: [],
      },
      invoicesSource: null,
    }),
  );
  assert.equal(emptyRes.ok, true);
  if (!emptyRes.ok) return;
  assert.equal(emptyRes.readModel.provenance.orders.completeness, 'empty');
  assert.equal(emptyRes.readModel.salesOverview.orderCount, 0);
  assert.equal(emptyRes.readModel.salesOverview.totalSalesNetPaisa, '0');
  assert.equal(emptyRes.readModel.provenance.invoices.completeness, 'unavailable');
  assert.equal(emptyRes.readModel.salesOverview.invoiceStatusDistribution, null);
});

// 18. Read-only HTTP API enforcement (401, 403, 405, 501, 200 status)
test('P6.17-18: HTTP API endpoints fail closed and block all mutating verbs', async () => {
  const env = loadServerEnv();
  const unauthApp = createApiApp(env);
  const s1 = http.createServer(unauthApp);
  await new Promise<void>((r) => s1.listen(0, r));
  const p1 = (s1.address() as AddressInfo).port;
  try {
    const r401 = await fetch(`http://127.0.0.1:${p1}/api/sales-command-centre/status`);
    assert.equal(r401.status, 401);

    const r405 = await fetch(`http://127.0.0.1:${p1}/api/sales-command-centre/orders`, {
      method: 'POST',
    });
    assert.equal(r405.status, 405);
  } finally {
    s1.close();
  }

  const authApp = createApiApp(env, {
    resolvePrincipal: async () => PRINCIPAL_A,
  });
  const s2 = http.createServer(authApp);
  await new Promise<void>((r) => s2.listen(0, r));
  const p2 = (s2.address() as AddressInfo).port;
  try {
    const rTenantQuery = await fetch(
      `http://127.0.0.1:${p2}/api/sales-command-centre/status?tenantId=${TENANT_B}`,
    );
    assert.equal(rTenantQuery.status, 403);

    const rStatus = await fetch(`http://127.0.0.1:${p2}/api/sales-command-centre/status`);
    assert.equal(rStatus.status, 200);
    const body = (await rStatus.json()) as {
      ok: boolean;
      data: { isReadOnly: boolean; liveDatabaseBacked: boolean; sources: { orders: string } };
    };
    assert.equal(body.ok, true);
    assert.equal(body.data.isReadOnly, true);
    assert.equal(body.data.liveDatabaseBacked, false);
    assert.equal(body.data.sources.orders, 'UNAVAILABLE');

    const rOverview = await fetch(`http://127.0.0.1:${p2}/api/sales-command-centre/overview`);
    assert.equal(rOverview.status, 501);
  } finally {
    s2.close();
  }
});

// 19. Sensitive field exposure
test('P6.17-19: strips sensitive customer PII fields from all read-model projections', () => {
  const res = buildSalesCommandCentreReadModel(makeBaseInput());
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.readModel.sensitivePiiExposed, false);
  const serialized = JSON.stringify(res.readModel);
  assert.equal(serialized.includes('secret@example.com'), false);
  assert.equal(serialized.includes('+92-300-0000000'), false);
  assert.equal(serialized.includes('42101-1234567-1'), false);
});

// 20. Deterministic repeated results & purity scan
test('P6.17-20: produces identical digests across repeated runs and passes purity scan', () => {
  const r1 = buildSalesCommandCentreReadModel(makeBaseInput());
  const r2 = buildSalesCommandCentreReadModel(makeBaseInput());
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  if (!r1.ok || !r2.ok) return;
  assert.equal(r1.readModel.version, SALES_COMMAND_CENTRE_VERSION);
  assert.equal(r1.readModel.integrityDigest, r2.readModel.integrityDigest);
  assert.equal(r1.readModel.isReadOnly, true);
  assert.equal(r1.readModel.mutationsPerformed, false);
  assert.equal(Object.isFrozen(r1.readModel), true);

  const src = fs.readFileSync(path.resolve('server/sales/salesCommandCentre.ts'), 'utf8');
  assert.doesNotMatch(
    src,
    /\b(?:process\.env|localStorage|sessionStorage|eval\(|new Function|Date\.now|new Date|Math\.random|localeCompare)\b/,
  );
});
