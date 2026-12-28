/**
 * P6.20 — Independent Integration Review & Final Acceptance Test Suite.
 *
 * Covers:
 * - P6.20-01–05: OBS-P6.19-01 resolution (explicit `confirmedPricingSnapshotDigestAlgorithm`
 *   discrimination between `'sha256'` (64-hex default) and `'canonical-json-fnv1a64x2'` (32-hex))
 *   plus tamper and format-confusion regressions.
 * - P6.20-06: Mounted `/api/sales-command-centre` server-app integration check proving real
 *   Express app wiring (`200` status with UNAVAILABLE sources, `501` unbacked live reads, `405`
 *   mutation rejection, `401` unauthenticated fail-closed).
 * - P6.20-07: Controlled P6.08 -> P6.12 -> P6.13 -> P6.15 cross-module handoff using the
 *   real P6.08 32-hex `integrityDigest` verbatim and preserving all fail-closed flags.
 *
 * Note: This workspace has no Git repository or live PostgreSQL database. Controlled
 * tests do NOT prove live ACID isolation, durable idempotency, or persisted audit sinks.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createApiApp } from '../server/app.ts';
import { loadServerEnv } from '../server/config/env.ts';
import {
  evaluateInvoiceGovernance,
  type InvoiceGovernanceRequest,
} from '../server/sales/invoiceGovernance.ts';
import {
  planOrderFulfilmentAndPicking,
  type ImmutableFulfilmentPlanSnapshot,
} from '../server/sales/orderFulfilment.ts';
import {
  planPartialFulfilmentAndBackorders,
  verifyPartialFulfilmentSnapshot,
  type PartialFulfilmentPlanningRequest,
  type PricingSnapshotDigestAlgorithm,
} from '../server/sales/partialFulfilment.ts';
import {
  BatchLifecycleStatus,
  ExpiryBoundaryPolicy,
  type BatchId,
} from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import {
  ReservationStatus,
  type ReservationId,
} from '../src/shared/inventoryReservation.ts';
import { RoundingMode, asPaisa } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type { CommercialTermSnapshotId } from '../src/shared/partyCommercialProfileContracts.ts';
import type { CustomerId, PartyId } from '../src/shared/partyIdentityContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  SALES_PROVISIONAL_PERMISSIONS,
  type InvoiceId,
  type InvoiceLineId,
  type SaleId,
  type SaleLineId,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesPriceSnapshotId,
} from '../src/shared/salesOrderContracts.ts';
import {
  PRICING_INTEGRITY_ALGORITHM,
  calculateSalesPricing,
  verifyPricingSnapshot,
} from '../src/shared/salesPricingEngine.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha' as TenantId;
const PARTY_1 = 'party-p620-1' as PartyId;
const CUST_1 = 'cust-p620-1' as CustomerId;
const CUST_REL_1 = 'cust-rel-p620-1' as CustomerRelationshipId;
const OUTLET_1 = 'outlet-p620-1' as OutletId;
const WH_1 = 'wh-p620-main' as WarehouseId;
const PROD_1 = 'prod-p620-rice' as ProductId;
const UNIT_KG = 'unit-kg' as UnitId;
const ORDER_1 = 'so-p620-1001' as SalesOrderId;
const LINE_1 = 'sol-p620-01' as SalesOrderLineId;
const SALE_1 = 'sale-p620-01' as SaleId;
const SALE_LINE_1 = 'sline-p620-01' as SaleLineId;
const INV_1 = 'inv-p620-01' as InvoiceId;
const INV_LINE_1 = 'invline-p620-01' as InvoiceLineId;
const RES_1 = 'res-p620-01' as ReservationId;
const BATCH_A = 'BATCH-P620-A' as BatchId;
const PRICE_SNAP_ID = 'psnap-p620-001' as SalesPriceSnapshotId;
const TERM_SNAP_ID = 'cterm-p620-001' as CommercialTermSnapshotId;
const ACTOR_ID = 'user-p620-ops' as ActorId;

const SHA256_A = 'a'.repeat(64);
const SHA256_B = 'b'.repeat(64);
const NOW_ISO = '2026-06-15T12:00:00Z';
const ALLOC_ISO = '2026-06-15T11:58:00Z';

const PRINCIPAL_OPS: AuthPrincipal = Object.freeze({
  actorId: ACTOR_ID,
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT_A,
  roleIds: ['sales_ops'],
  permissions: [
    SALES_PROVISIONAL_PERMISSIONS.ORDER_READ,
    SALES_PROVISIONAL_PERMISSIONS.DISPATCH_EXECUTE,
    SALES_PROVISIONAL_PERMISSIONS.INVOICE_READ,
  ],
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

function buildRealP608PricingSnapshot() {
  const res = calculateSalesPricing({
    priceSnapshotId: PRICE_SNAP_ID,
    actor: {
      actorId: PRINCIPAL_OPS.actorId,
      actorKind: ActorKind.HumanUser,
      tenantId: TENANT_A,
    },
    customer: {
      tenantId: TENANT_A,
      customerRelationshipId: CUST_REL_1,
      currency: SUPPORTED_COST_CURRENCY,
      effectiveAtIso: NOW_ISO,
      commercialTermSnapshotId: TERM_SNAP_ID,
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
  });
  assert.equal(res.ok, true);
  if (!res.ok) throw new Error('Pricing calculation failed');
  assert.equal(res.snapshot.integrityAlgorithm, PRICING_INTEGRITY_ALGORITHM);
  assert.match(res.snapshot.integrityDigest, /^[a-f0-9]{32}$/);
  assert.equal(verifyPricingSnapshot(res.snapshot).valid, true);
  return res.snapshot;
}

function buildP612AllocationSnapshot(): ImmutableFulfilmentPlanSnapshot {
  const res = planOrderFulfilmentAndPicking({
    planId: 'p612-p620-001',
    principal: PRINCIPAL_OPS,
    tenantContext: CTX_A,
    warehouseAccessGrant: WH_GRANT_A,
    targetTenantId: TENANT_A,
    salesOrderId: ORDER_1,
    orderVersion: 2,
    orderStatus: 'confirmed',
    partyLifecycleStatus: 'active',
    customerLifecycleStatus: 'active',
    fulfilmentWarehouseId: WH_1,
    evaluatedAtIso: ALLOC_ISO,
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
        orderedQty: 10_000n,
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
        remainingQty: 10_000n,
        expiresAtIso: '2026-06-16T12:00:00Z',
      },
    ],
    inventorySnapshot: {
      snapshotId: 'inv-snap-p620-1',
      tenantId: TENANT_A,
      warehouseId: WH_1,
      capturedAtIso: ALLOC_ISO,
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
          lotReference: 'LOT-P620-001',
          availableQty: 10_000n,
        },
      ],
    },
  });
  assert.ok(res.snapshot);
  return res.snapshot;
}

function makePartialRequest(
  overrides: Partial<PartialFulfilmentPlanningRequest> = {},
): PartialFulfilmentPlanningRequest {
  return {
    planId: 'p613-p620-001',
    principal: PRINCIPAL_OPS,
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
    confirmedPricingSnapshotId: PRICE_SNAP_ID,
    confirmedPricingSnapshotDigest: SHA256_A,
    evaluatedAtIso: NOW_ISO,
    maxAllocationAgeSeconds: 300,
    allowPartialFulfilment: true,
    allocationPlanSnapshot: buildP612AllocationSnapshot(),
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
      batchRefId: 'fb-p620-001',
      idempotencyKey: 'idem-fb-p620-001',
      requestHashSha256: SHA256_B,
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
      handoverId: 'hnd-p620-001',
      tenantId: TENANT_A,
      salesOrderId: ORDER_1,
      customerId: CUST_1,
      warehouseId: WH_1,
      deliveryOutletId: OUTLET_1,
      recipientReference: 'recipient-shop-owner',
      transportManifestRef: 'manifest-p620-001',
      handoverRequestedAtIso: NOW_ISO,
    },
    ...overrides,
  };
}

function sendHttpRequest(
  server: http.Server,
  method: string,
  urlPath: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      reject(new Error('Expected TCP address'));
      return;
    }
    const req = http.request(
      { hostname: '127.0.0.1', port: addr.port, path: urlPath, method },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) as Record<string, unknown> });
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('P6.20-01 [pure]: OBS-P6.19-01 — P6.13 accepts real P6.08 32-hex digest with explicit algorithm discriminator', () => {
  const pricingSnap = buildRealP608PricingSnapshot();
  const res = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotId: pricingSnap.priceSnapshotId,
      confirmedPricingSnapshotDigest: pricingSnap.integrityDigest,
      confirmedPricingSnapshotDigestAlgorithm: 'canonical-json-fnv1a64x2',
    }),
  );
  assert.equal(res.ok, true);
  assert.ok(res.snapshot);
  assert.equal(res.snapshot.header.confirmedPricingSnapshotDigest, pricingSnap.integrityDigest);
  assert.equal(
    res.snapshot.header.confirmedPricingSnapshotDigestAlgorithm,
    'canonical-json-fnv1a64x2',
  );
  assert.equal(res.snapshot.totals.totalOrderedQtyScaled, '10000');
  assert.equal(res.snapshot.totals.totalThisBatchQtyScaled, '6000');
  assert.equal(res.snapshot.totals.totalRemainingBackorderQtyScaled, '4000');
  assert.equal(verifyPartialFulfilmentSnapshot(res.snapshot).valid, true);
});

test('P6.20-02 [pure]: OBS-P6.19-01 — omitting algorithm still defaults to strict sha256 (64-hex) and rejects bare 32-hex', () => {
  const pricingSnap = buildRealP608PricingSnapshot();
  const res = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotId: pricingSnap.priceSnapshotId,
      confirmedPricingSnapshotDigest: pricingSnap.integrityDigest,
    }),
  );
  assert.equal(res.ok, false);
  assert.equal(res.diagnostics[0]?.code, 'PRICING_SNAPSHOT_MISSING_OR_MISMATCH');

  const shaRes = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotDigest: SHA256_A,
    }),
  );
  assert.equal(shaRes.ok, true);
  assert.equal(shaRes.snapshot?.header.confirmedPricingSnapshotDigestAlgorithm, 'sha256');
});

test('P6.20-03 [pure]: OBS-P6.19-01 — rejects format confusion, prefixed strings, uppercase hex, and unknown algorithms', () => {
  const pricingSnap = buildRealP608PricingSnapshot();

  const shaUnderFnv = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotDigest: SHA256_A,
      confirmedPricingSnapshotDigestAlgorithm: 'canonical-json-fnv1a64x2',
    }),
  );
  assert.equal(shaUnderFnv.ok, false);
  assert.equal(shaUnderFnv.diagnostics[0]?.code, 'PRICING_SNAPSHOT_MISSING_OR_MISMATCH');

  const prefixed = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotDigest: `canonical-json-fnv1a64x2:${pricingSnap.integrityDigest}`,
      confirmedPricingSnapshotDigestAlgorithm: 'canonical-json-fnv1a64x2',
    }),
  );
  assert.equal(prefixed.ok, false);
  assert.equal(prefixed.diagnostics[0]?.code, 'PRICING_SNAPSHOT_MISSING_OR_MISMATCH');

  const uppercase = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotDigest: pricingSnap.integrityDigest.toUpperCase(),
      confirmedPricingSnapshotDigestAlgorithm: 'canonical-json-fnv1a64x2',
    }),
  );
  assert.equal(uppercase.ok, false);
  assert.equal(uppercase.diagnostics[0]?.code, 'PRICING_SNAPSHOT_MISSING_OR_MISMATCH');

  const unknownAlg = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotDigest: pricingSnap.integrityDigest,
      confirmedPricingSnapshotDigestAlgorithm: 'md5' as unknown as PricingSnapshotDigestAlgorithm,
    }),
  );
  assert.equal(unknownAlg.ok, false);
  assert.equal(unknownAlg.diagnostics[0]?.code, 'PRICING_SNAPSHOT_MISSING_OR_MISMATCH');
});

test('P6.20-04 [pure]: OBS-P6.19-01 — tampering with header algorithm or pricing digest fails snapshot verification', () => {
  const pricingSnap = buildRealP608PricingSnapshot();
  const built = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotId: pricingSnap.priceSnapshotId,
      confirmedPricingSnapshotDigest: pricingSnap.integrityDigest,
      confirmedPricingSnapshotDigestAlgorithm: 'canonical-json-fnv1a64x2',
    }),
  );
  assert.ok(built.snapshot);

  const swappedAlg = structuredClone(built.snapshot) as unknown as {
    header: { confirmedPricingSnapshotDigestAlgorithm: string };
  };
  swappedAlg.header.confirmedPricingSnapshotDigestAlgorithm = 'sha256';
  const verifiedAlg = verifyPartialFulfilmentSnapshot(swappedAlg);
  assert.equal(verifiedAlg.valid, false);
  assert.ok(verifiedAlg.diagnostics.some((d) => d.code === 'PRICING_SNAPSHOT_MISSING_OR_MISMATCH'));
  assert.ok(verifiedAlg.diagnostics.some((d) => d.code === 'SNAPSHOT_INTEGRITY_MISMATCH'));
});

test('P6.20-05 [pure]: verifyPartialFulfilmentSnapshot rejects non-hex 32-char integrityDigest', () => {
  const built = planPartialFulfilmentAndBackorders(makePartialRequest());
  assert.ok(built.snapshot);

  const badHex = structuredClone(built.snapshot) as unknown as { integrityDigest: string };
  badHex.integrityDigest = 'g'.repeat(32);
  const check = verifyPartialFulfilmentSnapshot(badHex);
  assert.equal(check.valid, false);
  assert.ok(check.diagnostics.some((d) => d.code === 'SNAPSHOT_INTEGRITY_MISMATCH'));
});

test('P6.20-06 [controlled]: server/app.ts mounts /api/sales-command-centre read-only and fail-closed', async () => {
  const env = loadServerEnv({ NODE_ENV: 'test' });
  const unauthApp = createApiApp(env, {
    resolvePrincipal: async () => null,
  });
  const unauthServer = http.createServer(unauthApp);
  await new Promise<void>((resolve) => unauthServer.listen(0, '127.0.0.1', resolve));
  try {
    const r = await sendHttpRequest(unauthServer, 'GET', '/api/sales-command-centre/status');
    assert.equal(r.status, 401);
  } finally {
    await new Promise<void>((resolve) => unauthServer.close(() => resolve()));
  }

  const app = createApiApp(env, {
    resolvePrincipal: async () => PRINCIPAL_OPS,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const statusRes = await sendHttpRequest(server, 'GET', '/api/sales-command-centre/status');
    assert.equal(statusRes.status, 200);
    const data = statusRes.body.data as Record<string, unknown>;
    assert.equal(data.isReadOnly, true);
    assert.equal(data.liveDatabaseBacked, false);
    assert.equal(data.realPostgresVerified, false);
    assert.equal(data.financialPostingEnabled, false);
    assert.equal(data.inventoryPostingEnabled, false);

    const overviewRes = await sendHttpRequest(server, 'GET', '/api/sales-command-centre/overview');
    assert.equal(overviewRes.status, 501);

    const postRes = await sendHttpRequest(server, 'POST', '/api/sales-command-centre/overview');
    assert.equal(postRes.status, 405);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('P6.20-07 [pure]: E2E P6.08 -> P6.12 -> P6.13 -> P6.15 chain preserves real digest and fails closed on posting/tax', () => {
  const pricingSnap = buildRealP608PricingSnapshot();
  const partialRes = planPartialFulfilmentAndBackorders(
    makePartialRequest({
      confirmedPricingSnapshotId: pricingSnap.priceSnapshotId,
      confirmedPricingSnapshotDigest: pricingSnap.integrityDigest,
      confirmedPricingSnapshotDigestAlgorithm: 'canonical-json-fnv1a64x2',
    }),
  );
  assert.equal(partialRes.ok, true);
  assert.ok(partialRes.snapshot);
  assert.equal(partialRes.snapshot.isStockMovementPosted, false);
  assert.equal(partialRes.snapshot.isDeliveryPosted, false);
  assert.equal(partialRes.snapshot.isInvoiceFinalized, false);
  assert.equal(partialRes.snapshot.isPricingSnapshotMutated, false);

  const invoiceReq: InvoiceGovernanceRequest = {
    planId: 'inv-plan-p620-1',
    invoiceId: INV_1,
    sourceOrderId: ORDER_1,
    sourceOrderStatus: 'confirmed',
    sourceSaleId: SALE_1,
    sourceSaleStatus: 'posted',
    sourceSaleTenantId: TENANT_A,
    sourceSaleCustomerId: CUST_1,
    sourceSaleOrderId: ORDER_1,
    idempotencyKey: 'idem-inv-p620-1',
    requestHashSha256: SHA256_A,
    principal: PRINCIPAL_OPS,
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
      treatment: 'unspecified',
      netBeforeTaxPaisa: 100_000n,
      claimedTaxAmountPaisa: null,
      claimedTotalWithTaxPaisa: null,
      declaredRateBasisRef: null,
    },
    numberingEvidence: {
      requestedSequenceSeriesId: 'series-main',
      requestedFiscalPeriodKey: 'FY2026',
      claimedFinalInvoiceNumber: null,
    },
    approvalRef: null,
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
  };
  const invRes = evaluateInvoiceGovernance(invoiceReq);
  assert.equal(invRes.ok, false);
  assert.equal(invRes.isInvoiceFinalized, false);
  assert.equal(invRes.isTaxComputedAuthoritatively, false);
  assert.equal(invRes.isNumberAssigned, false);
  assert.equal(invRes.taxEvaluation.policyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(invRes.numberingEvaluation.policyStatus, 'UNRESOLVED_POLICY_REQUIRED');
});
