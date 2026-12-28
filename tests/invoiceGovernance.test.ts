/**
 * Adversarial Contract & Controlled Boundary Tests for
 * `server/sales/invoiceGovernance.ts` (P6.15).
 *
 * IMPORTANT: These tests verify pure deterministic invoice governance,
 * tax-policy boundary checks (`P6-OD-04`), invoice-numbering boundary checks
 * (`P6-OD-05`), credit-note eligibility linked to verified P6.14 sales-return
 * and compensation snapshots, finalized-document immutability, P5 approval /
 * SoD verification, P6.08 pricing snapshot integrity, snapshot recomputation
 * verification, and fail-closed execution boundaries ONLY. Controlled test
 * doubles are NOT live PostgreSQL ACID tests, assign ZERO official invoice
 * numbers, compute ZERO authoritative taxes, file ZERO FBR returns, finalize
 * ZERO invoices, issue ZERO credit notes, and post ZERO ledger entries.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, QUANTITY_SCALE } from '../src/shared/constants.ts';
import {
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from '../src/shared/costEvidenceContracts.ts';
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
  type CreditNoteId,
  type CreditNoteLineId,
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
  buildCompensationPlan,
  planSalesReturn,
  type ImmutableSalesReturnPlanSnapshot,
  type SalesReturnPlanRequest,
} from '../server/sales/cancellationReturns.ts';
import {
  INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM,
  INVOICE_GOVERNANCE_QUANTITY_SCALE,
  INVOICE_GOVERNANCE_VERSION,
  InvoiceDocumentGovernanceCoordinator,
  buildDocumentLockKeys,
  evaluateCreditNoteGovernance,
  evaluateInvoiceGovernance,
  evaluateInvoiceNumberingBoundary,
  evaluateTaxPolicyBoundary,
  verifyCreditNoteGovernanceSnapshot,
  verifyInvoiceGovernanceSnapshot,
  type CreditNoteGovernanceRequest,
  type DocumentExecutionPorts,
  type InvoiceGovernanceRequest,
} from '../server/sales/invoiceGovernance.ts';

const TENANT = 'tenant-alpha';
const OTHER_TENANT = 'tenant-beta';
const PARTY = 'party-1' as PartyId;
const CUST = 'cust-1' as CustomerId;
const OTHER_CUST = 'cust-2' as CustomerId;
const CUST_REL = 'cust-rel-1' as CustomerRelationshipId;
const OTHER_CUST_REL = 'cust-rel-2' as CustomerRelationshipId;
const WH_1 = 'wh-main' as WarehouseId;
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
const INV_LINE_2 = 'invl-02' as InvoiceLineId;
const CN_1 = 'cn-01' as CreditNoteId;
const CN_LINE_1 = 'cnl-01' as CreditNoteLineId;
const RET_1 = 'ret-01' as SalesReturnId;
const RET_LINE_1 = 'retl-01' as SalesReturnLineId;
const BATCH_A = 'BATCH-A' as BatchId;
const PRICE_SNAP_ID = 'psnap-1' as SalesPriceSnapshotId;

const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);
const HASH_3 = '3'.repeat(64);
const EVAL_ISO = '2026-06-15T12:00:00Z';

const PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'user-billing-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT,
  roleIds: ['sales_billing'],
  permissions: [
    SALES_PROVISIONAL_PERMISSIONS.INVOICE_DRAFT,
    SALES_PROVISIONAL_PERMISSIONS.INVOICE_FINALIZE,
    SALES_PROVISIONAL_PERMISSIONS.INVOICE_VOID_DRAFT,
    SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_DRAFT,
    SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPROVE,
    SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPLY,
    SALES_PROVISIONAL_PERMISSIONS.RETURN_REQUEST,
    SALES_PROVISIONAL_PERMISSIONS.RETURN_APPROVE,
    SALES_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_INSPECT,
  ],
});

const AI_PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'ai-billing-bot',
  actorKind: ActorKind.AiAgent,
  tenantId: TENANT,
  roleIds: ['ai_assistant'],
  permissions: [
    SALES_PROVISIONAL_PERMISSIONS.INVOICE_DRAFT,
    SALES_PROVISIONAL_PERMISSIONS.INVOICE_FINALIZE,
    SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_DRAFT,
    SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPROVE,
  ],
});

const NO_PERM_PRINCIPAL: AuthPrincipal = Object.freeze({
  actorId: 'user-viewer-1',
  actorKind: ActorKind.HumanUser,
  tenantId: TENANT,
  roleIds: ['viewer'],
  permissions: [],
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

function buildPricingSnapshot(tenantId = TENANT): ImmutablePricingCalculationSnapshot {
  const res = calculateSalesPricing({
    priceSnapshotId: PRICE_SNAP_ID,
    actor: {
      actorId: 'user-sales-1',
      actorKind: ActorKind.HumanUser,
      tenantId,
    },
    customer: {
      tenantId,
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
        tenantId,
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
    approvalId: 'p5-app-doc-1' as PartyApprovalId,
    tenantId: TENANT,
    subjectType: 'customer_relationship_lifecycle',
    subjectId: CUST_REL,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: 'mgr-approver-1',
    submitterActorId: 'user-billing-1',
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Approved document review',
    decidedAtIso: '2026-06-15T11:45:00Z',
    expiresAtIso: '2026-06-15T18:00:00Z',
    payloadHash: HASH_1,
    isPersistedAuditRecord: false,
    ...innerOverrides,
  };
  return {
    approvalRefId: 's-app-doc-1' as SalesApprovalRefId,
    subjectType: 'credit_note_approval',
    subjectId: CN_1,
    partyApprovalEvidence: inner,
    tenantId: TENANT,
    approvedByActorId: 'mgr-approver-1',
    approvedByActorKind: ActorKind.HumanUser,
    submittedByActorId: 'user-billing-1',
    status: 'approved',
    expiresAtIso: '2026-06-15T18:00:00Z',
    ...overrides,
  };
}

function makeReturnSnapshot(
  pricing: ImmutablePricingCalculationSnapshot = buildPricingSnapshot(),
  overrides: Partial<SalesReturnPlanRequest> = {},
): ImmutableSalesReturnPlanSnapshot {
  const req: SalesReturnPlanRequest = {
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
    reasonDetail: 'Part of shipment damaged in transit.',
    evaluatedAtIso: EVAL_ISO,
    originalPricingSnapshot: pricing,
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
  const res = planSalesReturn(req);
  assert.equal(res.ok, true);
  assert.ok(res.snapshot);
  return res.snapshot;
}

function makeInvoiceReq(
  overrides: Partial<InvoiceGovernanceRequest> = {},
): InvoiceGovernanceRequest {
  return {
    planId: 'inv-plan-1',
    invoiceId: INV_1,
    idempotencyKey: 'idem-inv-1',
    requestHashSha256: HASH_1,
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    targetTenantId: TENANT,
    partyId: PARTY,
    customerId: CUST,
    customerRelationshipId: CUST_REL,
    sourceOrderId: ORDER_1,
    sourceOrderStatus: 'fulfilled',
    sourceSaleId: SALE_1,
    sourceSaleStatus: 'posted',
    sourceSaleTenantId: TENANT,
    sourceSaleCustomerId: CUST,
    sourceSaleOrderId: ORDER_1,
    currency: SUPPORTED_COST_CURRENCY,
    currentStatus: 'draft',
    targetStatus: 'pending_finalization',
    isInPlaceMutationAttempt: false,
    evaluatedAtIso: EVAL_ISO,
    confirmedPricingSnapshot: buildPricingSnapshot(),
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
        tenantId: TENANT,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        priceSnapshotId: PRICE_SNAP_ID,
        invoicedQty: 10_000n,
        unitNetPricePaisa: 10_000n,
        lineNetBeforeTaxPaisa: 100_000n,
      },
    ],
    ...overrides,
  };
}

function makeCreditNoteReq(
  overrides: Partial<CreditNoteGovernanceRequest> = {},
): CreditNoteGovernanceRequest {
  const pricing = overrides.originalPricingSnapshot ?? buildPricingSnapshot();
  const retSnap =
    overrides.authorizedReturnSnapshot !== undefined
      ? overrides.authorizedReturnSnapshot
      : makeReturnSnapshot(pricing);
  return {
    planId: 'cn-plan-1',
    creditNoteId: CN_1,
    idempotencyKey: 'idem-cn-1',
    requestHashSha256: HASH_2,
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    targetTenantId: TENANT,
    partyId: PARTY,
    customerId: CUST,
    customerRelationshipId: CUST_REL,
    targetInvoiceId: INV_1,
    targetInvoiceTenantId: TENANT,
    targetInvoiceCustomerId: CUST,
    targetInvoiceStatus: 'finalized',
    sourceSalesReturnId: RET_1,
    currency: SUPPORTED_COST_CURRENCY,
    currentStatus: 'draft',
    targetStatus: 'pending_approval',
    evaluatedAtIso: EVAL_ISO,
    originalPricingSnapshot: pricing,
    authorizedReturnSnapshot: retSnap,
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
    approvalRef: null,
    priorCommands: [],
    lines: [
      {
        creditNoteLineId: CN_LINE_1,
        sourceInvoiceLineId: INV_LINE_1,
        tenantId: TENANT,
        productId: PROD_1,
        baseUnitId: UNIT_KG,
        originalPriceSnapshotId: PRICE_SNAP_ID,
        creditedQty: 5_000n,
        lineNetCreditPaisa: 50_000n,
      },
    ],
    ...overrides,
  };
}

function createControlledTestUow(): TransactionalUnitOfWork {
  const adapter: UnitOfWorkDriverAdapter = {
    driverKind: 'controlled_test_double',
    realPostgresVerified: false,
    async acquireConnection(): Promise<UnitOfWorkConnection> {
      return {
        connectionId: 'p615-test-conn',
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

const ALL_BOUND_PORTS: DocumentExecutionPorts = Object.freeze({
  invoiceRepository: { supportsSharedUnitOfWorkTx: true },
  sequenceSeries: { supportsSharedUnitOfWorkTx: true },
  arLedger: { supportsSharedUnitOfWorkTx: true },
  creditNoteRepository: { supportsSharedUnitOfWorkTx: true },
  idempotency: { supportsSharedUnitOfWorkTx: true },
  auditOutbox: { supportsSharedUnitOfWorkTx: true },
});

const UNBOUND_PORTS: DocumentExecutionPorts = Object.freeze({
  invoiceRepository: { supportsSharedUnitOfWorkTx: false },
  sequenceSeries: { supportsSharedUnitOfWorkTx: false },
  arLedger: { supportsSharedUnitOfWorkTx: true },
  creditNoteRepository: { supportsSharedUnitOfWorkTx: true },
  idempotency: { supportsSharedUnitOfWorkTx: true },
  auditOutbox: { supportsSharedUnitOfWorkTx: true },
});

// ---------------------------------------------------------------------------
// P6.15-01: Valid invoice draft governance snapshot
// ---------------------------------------------------------------------------
test('P6.15-01: produces immutable draft invoice governance snapshot with policy-blocked non-claims', () => {
  const res = evaluateInvoiceGovernance(makeInvoiceReq());
  assert.equal(res.ok, true);
  assert.equal(res.status, 'ELIGIBLE_DRAFT_POLICY_BLOCKED');
  assert.equal(res.isInvoiceFinalized, false);
  assert.equal(res.isTaxComputedAuthoritatively, false);
  assert.equal(res.isNumberAssigned, false);
  assert.equal(res.isLedgerEntryPosted, false);
  assert.ok(res.snapshot);
  assert.equal(res.snapshot.version, INVOICE_GOVERNANCE_VERSION);
  assert.equal(res.snapshot.integrityAlgorithm, INVOICE_GOVERNANCE_INTEGRITY_ALGORITHM);
  assert.equal(res.snapshot.quantityScale, INVOICE_GOVERNANCE_QUANTITY_SCALE);
  assert.equal(QUANTITY_SCALE, 1000);
  assert.equal(res.snapshot.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(res.snapshot.header.assignedInvoiceNumber, null);
  assert.equal(res.snapshot.header.taxPolicyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(res.snapshot.header.numberingPolicyStatus, 'UNRESOLVED_POLICY_REQUIRED');
  assert.equal(res.snapshot.header.correctionMode, 'linked_credit_note_required');
  assert.equal(res.snapshot.totals.totalInvoicedQtyScaled, '10000');
  assert.equal(res.snapshot.totals.totalNetBeforeTaxPaisa, '100000');
  assert.equal(res.snapshot.totals.totalTaxPaisa, null);
  assert.equal(res.snapshot.totals.grandTotalPaisa, null);
  assert.ok(res.snapshot.blockedPolicyGates.includes('P6-OD-04'));
  assert.ok(res.snapshot.blockedPolicyGates.includes('P6-OD-05'));
  assert.ok(res.snapshot.blockedPolicyGates.includes('P6-OD-09'));
  assert.equal(verifyInvoiceGovernanceSnapshot(res.snapshot).valid, true);
});

// ---------------------------------------------------------------------------
// P6.15-02: Invalid sale / order / customer / currency relationships
// ---------------------------------------------------------------------------
test('P6.15-02: rejects non-posted sales, mismatched order/customer references, and unsupported currency', () => {
  const nonPosted = evaluateInvoiceGovernance(makeInvoiceReq({ sourceSaleStatus: 'draft' }));
  assert.equal(nonPosted.ok, false);
  assert.equal(nonPosted.diagnostics[0]?.code, 'SALE_NOT_POSTED');

  const badCust = evaluateInvoiceGovernance(makeInvoiceReq({ sourceSaleCustomerId: OTHER_CUST }));
  assert.equal(badCust.ok, false);
  assert.equal(badCust.diagnostics[0]?.code, 'IDENTITY_MISMATCH');

  const badOrder = evaluateInvoiceGovernance(makeInvoiceReq({ sourceSaleOrderId: ORDER_2 }));
  assert.equal(badOrder.ok, false);
  assert.equal(badOrder.diagnostics[0]?.code, 'IDENTITY_MISMATCH');

  const badCurr = evaluateInvoiceGovernance(
    makeInvoiceReq({ currency: 'USD' as SupportedCostCurrency }),
  );
  assert.equal(badCurr.ok, false);
  assert.equal(badCurr.diagnostics[0]?.code, 'CURRENCY_UNSUPPORTED');
});

// ---------------------------------------------------------------------------
// P6.15-03: Cross-tenant document substitution
// ---------------------------------------------------------------------------
test('P6.15-03: blocks cross-tenant sale, pricing snapshot, invoice line, credit-note invoice, and return snapshot', () => {
  const saleTenant = evaluateInvoiceGovernance(
    makeInvoiceReq({ sourceSaleTenantId: OTHER_TENANT }),
  );
  assert.equal(saleTenant.ok, false);
  assert.equal(saleTenant.diagnostics[0]?.code, 'TENANT_MISMATCH');

  const snapTenant = evaluateInvoiceGovernance(
    makeInvoiceReq({ confirmedPricingSnapshot: buildPricingSnapshot(OTHER_TENANT) }),
  );
  assert.equal(snapTenant.ok, false);
  assert.equal(snapTenant.diagnostics[0]?.code, 'TENANT_MISMATCH');

  const lineTenant = evaluateInvoiceGovernance(
    makeInvoiceReq({
      lines: [{ ...makeInvoiceReq().lines[0], tenantId: OTHER_TENANT }],
    }),
  );
  assert.equal(lineTenant.ok, false);
  assert.equal(lineTenant.diagnostics[0]?.code, 'TENANT_MISMATCH');

  const cnInvTenant = evaluateCreditNoteGovernance(
    makeCreditNoteReq({ targetInvoiceTenantId: OTHER_TENANT }),
  );
  assert.equal(cnInvTenant.ok, false);
  assert.equal(cnInvTenant.diagnostics[0]?.code, 'TENANT_MISMATCH');

  const cnOtherCust = evaluateCreditNoteGovernance(
    makeCreditNoteReq({ targetInvoiceCustomerId: OTHER_CUST }),
  );
  assert.equal(cnOtherCust.ok, false);
  assert.equal(cnOtherCust.diagnostics[0]?.code, 'IDENTITY_MISMATCH');

  const cnCrossRel = evaluateInvoiceGovernance(
    makeInvoiceReq({ customerRelationshipId: OTHER_CUST_REL }),
  );
  assert.equal(cnCrossRel.ok, false);
  assert.equal(cnCrossRel.diagnostics[0]?.code, 'IDENTITY_MISMATCH');
});

// ---------------------------------------------------------------------------
// P6.15-04: Pricing snapshot tampering & line mismatch
// ---------------------------------------------------------------------------
test('P6.15-04: rejects tampered P6.08 pricing snapshots and mismatched line priceSnapshotId', () => {
  const validPricing = buildPricingSnapshot();
  const tampered: ImmutablePricingCalculationSnapshot = {
    ...validPricing,
    integrityDigest: 'f'.repeat(32),
  };
  const invTampered = evaluateInvoiceGovernance(
    makeInvoiceReq({ confirmedPricingSnapshot: tampered }),
  );
  assert.equal(invTampered.ok, false);
  assert.equal(invTampered.diagnostics[0]?.code, 'PRICING_SNAPSHOT_INVALID_OR_TAMPERED');

  const invLineMismatch = evaluateInvoiceGovernance(
    makeInvoiceReq({
      lines: [
        {
          ...makeInvoiceReq().lines[0],
          priceSnapshotId: 'psnap-wrong' as SalesPriceSnapshotId,
        },
      ],
    }),
  );
  assert.equal(invLineMismatch.ok, false);
  assert.equal(invLineMismatch.diagnostics[0]?.code, 'PRICING_LINE_MISMATCH');

  const validReturnForCn = makeReturnSnapshot(validPricing);
  const cnTampered = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      originalPricingSnapshot: tampered,
      authorizedReturnSnapshot: validReturnForCn,
    }),
  );
  assert.equal(cnTampered.ok, false);
  assert.equal(cnTampered.diagnostics[0]?.code, 'PRICING_SNAPSHOT_INVALID_OR_TAMPERED');
});

// ---------------------------------------------------------------------------
// P6.15-05: Tax & numbering policy boundaries (P6-OD-04 / P6-OD-05)
// ---------------------------------------------------------------------------
test('P6.15-05: enforces tax consistency, rejects zero-tax coercion assumptions and unapproved numbers, blocks finalization', () => {
  const exclMismatch = evaluateTaxPolicyBoundary({
    treatment: 'exclusive',
    netBeforeTaxPaisa: 100_000n,
    claimedTaxAmountPaisa: 18_000n,
    claimedTotalWithTaxPaisa: 115_000n,
    declaredRateBasisRef: null,
    ownerRatificationClaim: true,
  });
  assert.equal(exclMismatch.evidenceConsistent, false);
  assert.equal(exclMismatch.authoritativeTaxAmountPaisa, null);
  assert.equal(exclMismatch.authoritativeGrandTotalPaisa, null);
  assert.equal(exclMismatch.fbrFilingStatus, 'NOT_APPLICABLE_UNVERIFIED');
  assert.ok(exclMismatch.diagnostics.some((d) => d.code === 'TAX_EVIDENCE_CONTRADICTORY'));

  const inclMismatch = evaluateTaxPolicyBoundary({
    treatment: 'inclusive',
    netBeforeTaxPaisa: 100_000n,
    claimedTaxAmountPaisa: 18_000n,
    claimedTotalWithTaxPaisa: 110_000n,
    declaredRateBasisRef: null,
  });
  assert.equal(inclMismatch.evidenceConsistent, false);
  assert.ok(inclMismatch.diagnostics.some((d) => d.code === 'TAX_EVIDENCE_CONTRADICTORY'));

  const unspecifiedWithTax = evaluateTaxPolicyBoundary({
    treatment: 'unspecified',
    netBeforeTaxPaisa: 100_000n,
    claimedTaxAmountPaisa: 5_000n,
    claimedTotalWithTaxPaisa: null,
    declaredRateBasisRef: null,
  });
  assert.equal(unspecifiedWithTax.evidenceConsistent, false);
  assert.ok(unspecifiedWithTax.diagnostics.some((d) => d.code === 'TAX_EVIDENCE_CONTRADICTORY'));

  const zeroCoercion = evaluateTaxPolicyBoundary({
    treatment: 'exclusive',
    netBeforeTaxPaisa: 100_000n,
    claimedTaxAmountPaisa: null,
    claimedTotalWithTaxPaisa: 100_000n,
    declaredRateBasisRef: null,
  });
  assert.equal(zeroCoercion.authoritativeTaxAmountPaisa, null);
  assert.ok(zeroCoercion.diagnostics.some((d) => d.code === 'TAX_COERCION_TO_ZERO_FORBIDDEN'));

  const numEval = evaluateInvoiceNumberingBoundary({
    requestedSequenceSeriesId: 'series-a',
    requestedFiscalPeriodKey: 'FY2026',
    claimedFinalInvoiceNumber: 'INV-2026-0001',
    ownerRatificationClaim: true,
  });
  assert.equal(numEval.assignedDocumentNumber, null);
  assert.equal(numEval.authoritativeFiscalPeriodKey, null);
  assert.equal(numEval.sequencePolicyInvented, false);
  assert.ok(numEval.diagnostics.some((d) => d.code === 'UNAPPROVED_INVOICE_NUMBER_FORBIDDEN'));

  const invWithNum = evaluateInvoiceGovernance(
    makeInvoiceReq({
      numberingEvidence: {
        requestedSequenceSeriesId: 'series-a',
        requestedFiscalPeriodKey: 'FY2026',
        claimedFinalInvoiceNumber: 'INV-2026-0001',
      },
      ownerRatificationClaim: true,
    }),
  );
  assert.equal(invWithNum.ok, false);
  assert.equal(invWithNum.diagnostics[0]?.code, 'UNAPPROVED_INVOICE_NUMBER_FORBIDDEN');

  const finalizeAttempt = evaluateInvoiceGovernance(
    makeInvoiceReq({
      currentStatus: 'pending_finalization',
      targetStatus: 'finalized',
      ownerRatificationClaim: true,
    }),
  );
  assert.equal(finalizeAttempt.ok, false);
  assert.equal(finalizeAttempt.diagnostics[0]?.code, 'TAX_POLICY_UNRESOLVED');
});

// ---------------------------------------------------------------------------
// P6.15-06: Duplicate & ambiguous commands
// ---------------------------------------------------------------------------
test('P6.15-06: rejects duplicate and ambiguous retries for both invoices and credit notes', () => {
  const dupInv = evaluateInvoiceGovernance(
    makeInvoiceReq({
      priorCommands: [
        {
          idempotencyKey: 'idem-inv-1',
          requestHashSha256: HASH_1,
          outcome: 'committed_simulated',
        },
      ],
    }),
  );
  assert.equal(dupInv.ok, false);
  assert.equal(dupInv.diagnostics[0]?.code, 'DUPLICATE_DOCUMENT_COMMAND');

  const ambInv = evaluateInvoiceGovernance(
    makeInvoiceReq({
      priorCommands: [
        {
          idempotencyKey: 'idem-inv-1',
          requestHashSha256: HASH_3,
          outcome: 'committed_simulated',
        },
      ],
    }),
  );
  assert.equal(ambInv.ok, false);
  assert.equal(ambInv.diagnostics[0]?.code, 'AMBIGUOUS_RETRY_OUTCOME');

  const ambCn = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      priorCommands: [
        {
          idempotencyKey: 'idem-cn-1',
          requestHashSha256: HASH_2,
          outcome: 'ambiguous_unknown',
        },
      ],
    }),
  );
  assert.equal(ambCn.ok, false);
  assert.equal(ambCn.diagnostics[0]?.code, 'AMBIGUOUS_RETRY_OUTCOME');

  const dupLine = evaluateInvoiceGovernance(
    makeInvoiceReq({
      lines: [
        makeInvoiceReq().lines[0],
        { ...makeInvoiceReq().lines[0], saleLineId: 'salel-02' as SaleLineId },
      ],
    }),
  );
  assert.equal(dupLine.ok, false);
  assert.equal(dupLine.diagnostics[0]?.code, 'DUPLICATE_LINE_REFERENCE');
});

// ---------------------------------------------------------------------------
// P6.15-07: Partial fulfilment invoice policy gate (P6-OD-06)
// ---------------------------------------------------------------------------
test('P6.15-07: flags unresolved P6-OD-06 when invoicing partially fulfilled orders', () => {
  const partial = evaluateInvoiceGovernance(
    makeInvoiceReq({ sourceOrderStatus: 'partially_fulfilled' }),
  );
  assert.equal(partial.ok, true);
  assert.ok(partial.snapshot?.blockedPolicyGates.includes('P6-OD-06'));
  assert.ok(partial.diagnostics.some((d) => d.code === 'PARTIAL_INVOICE_POLICY_UNRESOLVED'));
});

// ---------------------------------------------------------------------------
// P6.15-08: Credit-note return evidence linkage & quantity bounds
// ---------------------------------------------------------------------------
test('P6.15-08: rejects credit note without verified P6.14 return snapshot, over-credited qty, and issuance targets', () => {
  const noReturn = evaluateCreditNoteGovernance(
    makeCreditNoteReq({ authorizedReturnSnapshot: null }),
  );
  assert.equal(noReturn.ok, false);
  assert.equal(noReturn.diagnostics[0]?.code, 'AUTHORIZED_RETURN_EVIDENCE_REQUIRED');

  const pricing = buildPricingSnapshot();
  const retSnap = makeReturnSnapshot(pricing);
  const tamperedRet: ImmutableSalesReturnPlanSnapshot = {
    ...retSnap,
    integrityDigest: '0'.repeat(32),
  };
  const badRet = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      originalPricingSnapshot: pricing,
      authorizedReturnSnapshot: tamperedRet,
    }),
  );
  assert.equal(badRet.ok, false);
  assert.equal(badRet.diagnostics[0]?.code, 'AUTHORIZED_RETURN_EVIDENCE_REQUIRED');

  const overQty = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      originalPricingSnapshot: pricing,
      authorizedReturnSnapshot: retSnap,
      lines: [
        {
          ...makeCreditNoteReq({ originalPricingSnapshot: pricing, authorizedReturnSnapshot: retSnap }).lines[0],
          creditedQty: 5_001n,
        },
      ],
    }),
  );
  assert.equal(overQty.ok, false);
  assert.equal(overQty.diagnostics[0]?.code, 'CREDITED_QTY_EXCEEDS_RETURN_EVIDENCE');

  const issueAttempt = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      currentStatus: 'pending_approval',
      targetStatus: 'issued',
      approvalRef: makeApprovalRef(),
    }),
  );
  assert.equal(issueAttempt.ok, false);
  assert.equal(issueAttempt.diagnostics[0]?.code, 'POLICY_GATE_UNRESOLVED');
});

// ---------------------------------------------------------------------------
// P6.15-09: Valid credit-note draft linked to P6.14 return + compensation snapshots
// ---------------------------------------------------------------------------
test('P6.15-09: builds verified credit-note draft linked to P6.14 return and compensation snapshots without implying refund', () => {
  const pricing = buildPricingSnapshot();
  const retSnap = makeReturnSnapshot(pricing);
  const compRes = buildCompensationPlan({
    compensationPlanId: 'comp-plan-1',
    compensationIdempotencyKey: 'idem-comp-1',
    sourceSnapshot: retSnap,
    requiresCreditNoteDraft: true,
    requiresArAdjustment: true,
    requiresRefundEvaluation: false,
    priorCompensationKeys: [],
  });
  assert.equal(compRes.ok, true);
  assert.ok(compRes.snapshot);

  const res = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      originalPricingSnapshot: pricing,
      authorizedReturnSnapshot: retSnap,
      compensationSnapshot: compRes.snapshot,
    }),
  );
  assert.equal(res.ok, true);
  assert.equal(res.status, 'ELIGIBLE_DRAFT_POLICY_BLOCKED');
  assert.equal(res.isCreditNoteIssued, false);
  assert.equal(res.impliesRefundAuthorization, false);
  assert.equal(res.isTaxComputedAuthoritatively, false);
  assert.equal(res.isNumberAssigned, false);
  assert.equal(res.originalInvoiceMutated, false);
  assert.ok(res.snapshot);
  assert.equal(res.snapshot.header.sourceReturnSnapshotDigest, retSnap.integrityDigest);
  assert.equal(res.snapshot.header.compensationSnapshotDigest, compRes.snapshot.integrityDigest);
  assert.equal(res.snapshot.header.assignedCreditNoteNumber, null);
  assert.equal(res.snapshot.totals.totalCreditedQtyScaled, '5000');
  assert.equal(res.snapshot.totals.totalNetCreditBeforeTaxPaisa, '50000');
  assert.equal(res.snapshot.totals.totalTaxCreditPaisa, null);
  assert.equal(res.snapshot.totals.totalCreditPaisa, null);
  assert.equal(verifyCreditNoteGovernanceSnapshot(res.snapshot).valid, true);
});

// ---------------------------------------------------------------------------
// P6.15-10: Finalized document immutability & terminal / illegal transitions
// ---------------------------------------------------------------------------
test('P6.15-10: forbids in-place mutation of finalized/paid invoices and rejects terminal or illegal transitions', () => {
  const mutateFinal = evaluateInvoiceGovernance(
    makeInvoiceReq({
      currentStatus: 'finalized',
      targetStatus: 'draft',
      isInPlaceMutationAttempt: true,
    }),
  );
  assert.equal(mutateFinal.ok, false);
  assert.equal(mutateFinal.diagnostics[0]?.code, 'FINALIZED_DOCUMENT_IMMUTABLE');

  const mutatePaid = evaluateInvoiceGovernance(
    makeInvoiceReq({
      currentStatus: 'paid',
      targetStatus: 'voided',
      isInPlaceMutationAttempt: true,
    }),
  );
  assert.equal(mutatePaid.ok, false);
  assert.equal(mutatePaid.diagnostics[0]?.code, 'FINALIZED_DOCUMENT_IMMUTABLE');

  const terminalInv = evaluateInvoiceGovernance(
    makeInvoiceReq({
      currentStatus: 'credited',
      targetStatus: 'voided',
    }),
  );
  assert.equal(terminalInv.ok, false);
  assert.equal(terminalInv.diagnostics[0]?.code, 'INVOICE_TERMINAL_STATE');

  const illegalInv = evaluateInvoiceGovernance(
    makeInvoiceReq({
      currentStatus: 'draft',
      targetStatus: 'paid',
    }),
  );
  assert.equal(illegalInv.ok, false);
  assert.equal(illegalInv.diagnostics[0]?.code, 'ILLEGAL_INVOICE_TRANSITION');

  const terminalCn = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      currentStatus: 'applied',
      targetStatus: 'voided',
    }),
  );
  assert.equal(terminalCn.ok, false);
  assert.equal(terminalCn.diagnostics[0]?.code, 'CREDIT_NOTE_TERMINAL_STATE');
});

// ---------------------------------------------------------------------------
// P6.15-11: P5 approval / SoD / expiry enforcement on credit-note transition
// ---------------------------------------------------------------------------
test('P6.15-11: enforces valid P5 approval, expiry, and segregation of duties on SoD credit-note transitions', () => {
  const missing = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      currentStatus: 'pending_approval',
      targetStatus: 'draft',
      approvalRef: null,
    }),
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.diagnostics[0]?.code, 'APPROVAL_MISSING_OR_INVALID');

  const expired = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      currentStatus: 'pending_approval',
      targetStatus: 'draft',
      approvalRef: makeApprovalRef({ expiresAtIso: '2026-06-15T11:59:59Z' }),
    }),
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.diagnostics[0]?.code, 'APPROVAL_EXPIRED');

  const sodSelf = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      currentStatus: 'pending_approval',
      targetStatus: 'draft',
      approvalRef: makeApprovalRef(
        { approvedByActorId: 'user-billing-1' },
        { approverActorId: 'user-billing-1' },
      ),
    }),
  );
  assert.equal(sodSelf.ok, false);
  assert.equal(sodSelf.diagnostics[0]?.code, 'SEGREGATION_OF_DUTIES_VIOLATION');

  const validApproved = evaluateCreditNoteGovernance(
    makeCreditNoteReq({
      currentStatus: 'pending_approval',
      targetStatus: 'draft',
      approvalRef: makeApprovalRef(),
    }),
  );
  assert.equal(validApproved.ok, true);
  assert.equal(validApproved.snapshot?.header.approvalRefId, 's-app-doc-1');
});

// ---------------------------------------------------------------------------
// P6.15-12: AI actor, unverified tenant context, and missing permission
// ---------------------------------------------------------------------------
test('P6.15-12: rejects AI actors, header tenant contexts, and unauthorized callers', () => {
  const aiInv = evaluateInvoiceGovernance(makeInvoiceReq({ principal: AI_PRINCIPAL }));
  assert.equal(aiInv.ok, false);
  assert.equal(aiInv.diagnostics[0]?.code, 'AI_ACTOR_FORBIDDEN');

  const aiCn = evaluateCreditNoteGovernance(makeCreditNoteReq({ principal: AI_PRINCIPAL }));
  assert.equal(aiCn.ok, false);
  assert.equal(aiCn.diagnostics[0]?.code, 'AI_ACTOR_FORBIDDEN');

  const headerCtx: TenantContext = {
    tenantId: TENANT,
    isolationMode: 'strict_row_scoped',
    source: 'header_unverified',
  };
  const unverified = evaluateInvoiceGovernance(makeInvoiceReq({ tenantContext: headerCtx }));
  assert.equal(unverified.ok, false);
  assert.equal(unverified.diagnostics[0]?.code, 'UNVERIFIED_TENANT_CONTEXT');

  const noPerm = evaluateInvoiceGovernance(makeInvoiceReq({ principal: NO_PERM_PRINCIPAL }));
  assert.equal(noPerm.ok, false);
  assert.equal(noPerm.diagnostics[0]?.code, 'PERMISSION_DENIED');
});

// ---------------------------------------------------------------------------
// P6.15-13: Fail-closed coordinator & canonical lock ordering
// ---------------------------------------------------------------------------
test('P6.15-13: coordinator always fails closed with zero mutations and canonical lock ordering', async () => {
  const invRes = evaluateInvoiceGovernance(makeInvoiceReq());
  assert.equal(invRes.ok, true);
  assert.ok(invRes.snapshot);

  const lockOrder = buildDocumentLockKeys({
    tenantId: TENANT,
    idempotencyKey: 'idem-inv-1',
    customerRelationshipId: CUST_REL,
    sequenceSeriesKey: 'series-main',
    salesOrderId: ORDER_1,
  });
  assert.deepEqual(
    lockOrder.map((k) => k.scope),
    ['idempotency', 'customer_credit_account', 'invoice_sequence_series', 'sales_order'],
  );

  // (a) Unconfigured PostgreSQL UnitOfWork
  const blockedCoord = new InvoiceDocumentGovernanceCoordinator(
    createBlockedPostgresUnitOfWork(),
    ALL_BOUND_PORTS,
  );
  const blockedRes = await blockedCoord.executeDocumentGovernance({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    targetTenantId: TENANT,
    customerRelationshipId: CUST_REL,
    salesOrderId: ORDER_1,
    sequenceSeriesKey: 'series-main',
    snapshot: invRes.snapshot,
    idempotencyKey: 'idem-inv-1',
    requestHashSha256: HASH_1,
    ownerRatificationClaim: true,
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.status, 'blocked_no_atomic_transaction');
  assert.equal(blockedRes.code, 'NO_AUTHORITATIVE_DATABASE');
  assert.equal(blockedRes.mutationsPerformed, false);
  assert.equal(blockedRes.isInvoiceFinalized, false);
  assert.equal(blockedRes.isLedgerEntryPosted, false);
  assert.equal(blockedRes.realPostgresVerified, false);

  // (b) Unbound shared-TX ports
  const unboundCoord = new InvoiceDocumentGovernanceCoordinator(
    createControlledTestUow(),
    UNBOUND_PORTS,
  );
  const unboundRes = await unboundCoord.executeDocumentGovernance({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    targetTenantId: TENANT,
    customerRelationshipId: CUST_REL,
    salesOrderId: ORDER_1,
    sequenceSeriesKey: 'series-main',
    snapshot: invRes.snapshot,
    idempotencyKey: 'idem-inv-1',
    requestHashSha256: HASH_1,
  });
  assert.equal(unboundRes.ok, false);
  assert.equal(unboundRes.code, 'SHARED_TX_PARTICIPATION_UNAVAILABLE');
  assert.equal(unboundRes.mutationsPerformed, false);

  // (c) All ports bound — still blocked behind unresolved P6 policy gates
  const boundCoord = new InvoiceDocumentGovernanceCoordinator(
    createControlledTestUow(),
    ALL_BOUND_PORTS,
  );
  const policyRes = await boundCoord.executeDocumentGovernance({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    targetTenantId: TENANT,
    customerRelationshipId: CUST_REL,
    salesOrderId: ORDER_1,
    sequenceSeriesKey: 'series-main',
    snapshot: invRes.snapshot,
    idempotencyKey: 'idem-inv-1',
    requestHashSha256: HASH_1,
    ownerRatificationClaim: true,
  });
  assert.equal(policyRes.ok, false);
  assert.equal(policyRes.status, 'blocked_unresolved_policy');
  assert.equal(policyRes.code, 'POLICY_GATE_UNRESOLVED');
  assert.ok(policyRes.blockedDecisionIds.includes('P6-OD-04'));
  assert.ok(policyRes.blockedDecisionIds.includes('P6-OD-05'));
  assert.equal(policyRes.mutationsPerformed, false);
  assert.equal(policyRes.isFbrFiled, false);
  assert.equal(policyRes.isTaxComputedAuthoritatively, false);
  assert.deepEqual(
    policyRes.canonicalLockOrder.map((k) => k.scope),
    ['idempotency', 'customer_credit_account', 'invoice_sequence_series', 'sales_order'],
  );

  // (d) Duplicate & ambiguous retry
  const dupRes = await boundCoord.executeDocumentGovernance({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    targetTenantId: TENANT,
    customerRelationshipId: CUST_REL,
    salesOrderId: ORDER_1,
    sequenceSeriesKey: 'series-main',
    snapshot: invRes.snapshot,
    idempotencyKey: 'idem-inv-1',
    requestHashSha256: HASH_1,
    knownIdempotencyOutcome: {
      idempotencyKey: 'idem-inv-1',
      requestHashSha256: HASH_1,
      outcome: 'committed_simulated',
    },
  });
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.code, 'DUPLICATE_DOCUMENT_COMMAND');

  const ambRes = await boundCoord.executeDocumentGovernance({
    principal: PRINCIPAL,
    tenantContext: TENANT_CTX,
    targetTenantId: TENANT,
    customerRelationshipId: CUST_REL,
    salesOrderId: ORDER_1,
    sequenceSeriesKey: 'series-main',
    snapshot: invRes.snapshot,
    idempotencyKey: 'idem-inv-1',
    requestHashSha256: HASH_3,
    knownIdempotencyOutcome: {
      idempotencyKey: 'idem-inv-1',
      requestHashSha256: HASH_1,
      outcome: 'committed_simulated',
    },
  });
  assert.equal(ambRes.ok, false);
  assert.equal(ambRes.code, 'AMBIGUOUS_RETRY_OUTCOME');

  // Verify invoice line uniqueness with INV_LINE_2 in unused-check safety
  assert.notEqual(INV_1, INV_2);
  assert.notEqual(INV_LINE_1, INV_LINE_2);
});

// ---------------------------------------------------------------------------
// P6.15-14: Snapshot tamper detection, deep-frozen immutability & purity scan
// ---------------------------------------------------------------------------
test('P6.15-14: detects tampered/forged snapshots, handles frozen inputs, rejects circular objects, and passes purity scan', () => {
  const invRes = evaluateInvoiceGovernance(deepFreeze(makeInvoiceReq()));
  assert.equal(invRes.ok, true);
  assert.ok(invRes.snapshot);
  assert.equal(Object.isFrozen(invRes.snapshot), true);

  assert.equal(
    verifyInvoiceGovernanceSnapshot({ ...invRes.snapshot, version: 'p6.99.v1' }).valid,
    false,
  );
  assert.equal(
    verifyInvoiceGovernanceSnapshot({ ...invRes.snapshot, isInvoiceFinalized: true }).valid,
    false,
  );
  assert.equal(
    verifyInvoiceGovernanceSnapshot({
      ...invRes.snapshot,
      totals: { ...invRes.snapshot.totals, totalTaxPaisa: '0' },
    }).valid,
    false,
  );
  assert.equal(
    verifyInvoiceGovernanceSnapshot({ ...invRes.snapshot, integrityDigest: 'a'.repeat(32) }).valid,
    false,
  );

  const cnRes = evaluateCreditNoteGovernance(deepFreeze(makeCreditNoteReq()));
  assert.equal(cnRes.ok, true);
  assert.ok(cnRes.snapshot);
  assert.equal(
    verifyCreditNoteGovernanceSnapshot({ ...cnRes.snapshot, impliesRefundAuthorization: true })
      .valid,
    false,
  );
  assert.equal(
    verifyCreditNoteGovernanceSnapshot({
      ...cnRes.snapshot,
      totals: { ...cnRes.snapshot.totals, totalTaxCreditPaisa: '100' },
    }).valid,
    false,
  );

  const cyclic: Record<string, unknown> = { ...makeInvoiceReq() };
  cyclic.self = cyclic;
  const cyclicRes = evaluateInvoiceGovernance(cyclic as unknown as InvoiceGovernanceRequest);
  assert.equal(cyclicRes.ok, false);
  assert.equal(cyclicRes.diagnostics[0]?.code, 'UNSAFE_OBJECT_STRUCTURE');

  const source = fs.readFileSync(
    path.resolve('server/sales/invoiceGovernance.ts'),
    'utf8',
  );
  assert.doesNotMatch(
    source,
    /\b(?:process\.env|localStorage|sessionStorage|eval\(|new Function|Date\.now|new Date|Math\.random|localeCompare)\b/,
  );
});
