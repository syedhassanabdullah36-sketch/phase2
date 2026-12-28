import assert from 'node:assert/strict';
import test from 'node:test';
import type { BatchId } from '../src/shared/batchInventory.ts';
import type { ProductId } from '../src/shared/catalogue.ts';
import type { PackagingId, UnitId } from '../src/shared/catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from '../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import { getDomainManifest } from '../src/shared/domains.ts';
import type { InventoryTransactionId, StockMovementId } from '../src/shared/inventory.ts';
import { ReservationStatus, type ReservationId } from '../src/shared/inventoryReservation.ts';
import { asPaisa, RoundingMode } from '../src/shared/money.ts';
import type { OutletId } from '../src/shared/outletIdentityContracts.ts';
import type {
  CustomerId,
  PartyApprovalEvidenceRecord,
  PartyApprovalId,
  PartyId,
  PartyProvenanceRecord,
} from '../src/shared/partyIdentityContracts.ts';
import { ApprovalLifecycleStatus } from '../src/shared/procurementContracts.ts';
import { asScaledQuantity } from '../src/shared/quantity.ts';
import type { CustomerRelationshipId } from '../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  P6_OWNER_DECISION_IDS,
  P6_OWNER_DECISION_REGISTER,
  SALES_ORDER_ARCHITECTURE_NON_CLAIMS,
  SALES_ORDER_CONTRACT_VERSION,
  SALES_PROVISIONAL_PERMISSIONS,
  type CreditNoteId,
  type CreditNoteLineId,
  type CreditNoteRecord,
  type CustomerLedgerEntryId,
  type CustomerLedgerEntryRecord,
  type InvoiceId,
  type InvoiceLineId,
  type InvoiceRecord,
  type InvoiceSequenceSeriesId,
  type P6PolicyReference,
  type PaymentAllocationId,
  type PaymentReceiptId,
  type PaymentReceiptRecord,
  type SaleId,
  type SaleLineId,
  type SaleRecord,
  type SalesApprovalEvidenceRef,
  type SalesApprovalRefId,
  type SalesAuditEventId,
  type SalesDiscountSnapshot,
  type SalesDiscountSnapshotId,
  type SalesOrderId,
  type SalesOrderLineId,
  type SalesOrderRecord,
  type SalesOutboxEventId,
  type SalesPriceSnapshot,
  type SalesPriceSnapshotId,
  type SalesReturnId,
  type SalesReturnLineId,
  type SalesReturnRecord,
  type SalesTaxSnapshot,
  type SalesTaxSnapshotId,
} from '../src/shared/salesOrderContracts.ts';
import {
  SALES_ORDER_VALIDATOR_NON_CLAIMS_PARITY_VERIFIED,
  SalesOrderErrorCode,
  evaluateP6PolicyGate,
  validateCreditNoteAuthorizationCommand,
  validateCreditNoteRecord,
  validateCustomerLedgerEntryRecord,
  validateDispatchFulfilmentCommand,
  validateInvoiceFinalizationCommand,
  validateInvoiceRecord,
  validateLifecycleTransition,
  validateOrderConfirmCommand,
  validateOrderSubmitCommand,
  validateP6PolicyGates,
  validatePaymentReceiptRecord,
  validateReturnAuthorizationCommand,
  validateSaleRecord,
  validateSalesAiAuthority,
  validateSalesApprovalEvidenceRef,
  validateSalesOrderRecord,
  validateSalesReturnRecord,
} from '../src/shared/salesOrderValidators.ts';
import {
  ActorKind,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

// ---------------------------------------------------------------------------
// Deterministic Test Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = 'tenant-alpha' as TenantId;
const TENANT_B = 'tenant-beta' as TenantId;
const ACTOR_SUBMITTER = 'actor-sales-rep-01' as ActorId;
const ACTOR_APPROVER = 'actor-manager-02' as ActorId;
const ACTOR_AI = 'actor-ai-bot-01' as ActorId;
const PARTY_1 = 'party-001' as PartyId;
const CUSTOMER_1 = 'cust-001' as CustomerId;
const CUST_REL_1 = 'crel-001' as CustomerRelationshipId;
const OUTLET_1 = 'outlet-001' as OutletId;
const WH_1 = 'wh-main-01' as WarehouseId;
const WH_2 = 'wh-other-02' as WarehouseId;
const PROD_1 = 'prod-001' as ProductId;
const UNIT_1 = 'unit-pcs' as UnitId;
const PKG_1 = 'pkg-ctn' as PackagingId;
const BATCH_1 = 'batch-001' as BatchId;
const ORDER_1 = 'so-2026-0001' as SalesOrderId;
const ORDER_LINE_1 = 'sol-0001' as SalesOrderLineId;
const SALE_1 = 'sale-0001' as SaleId;
const SALE_LINE_1 = 'sl-0001' as SaleLineId;
const INV_1 = 'inv-0001' as InvoiceId;
const INV_LINE_1 = 'il-0001' as InvoiceLineId;
const RET_1 = 'ret-0001' as SalesReturnId;
const RET_LINE_1 = 'retl-0001' as SalesReturnLineId;
const CN_1 = 'cn-0001' as CreditNoteId;
const CN_LINE_1 = 'cnl-0001' as CreditNoteLineId;
const RCPT_1 = 'rcpt-0001' as PaymentReceiptId;
const ALLOC_1 = 'alloc-0001' as PaymentAllocationId;
const RES_1 = 'res-0001' as ReservationId;
const TX_1 = 'itx-0001' as InventoryTransactionId;
const MOV_1 = 'mov-0001' as StockMovementId;
const SEQ_SERIES_1 = 'series-2026-a' as InvoiceSequenceSeriesId;
const PRICE_SNAP_1 = 'psnap-001' as SalesPriceSnapshotId;
const DISC_SNAP_1 = 'dsnap-001' as SalesDiscountSnapshotId;
const TAX_SNAP_1 = 'tsnap-001' as SalesTaxSnapshotId;
const APPROVAL_REF_1 = 'sappr-001' as SalesApprovalRefId;
const VALID_SHA256 = 'a'.repeat(64);
const TS_CREATED = '2026-12-01T10:00:00.000Z';
const TS_UPDATED = '2026-12-01T11:00:00.000Z';
const TS_EXPIRES = '2026-12-31T23:59:59.000Z';
const TS_REF_NOW = '2026-12-15T12:00:00.000Z';

function makeIdempotency() {
  return {
    idempotencyKey: 'idem-0001',
    requestHashSha256: VALID_SHA256,
    originChannel: 'web' as const,
    originOperationId: 'op-0001',
    durableStoreVerified: false as const,
  };
}

function makeAuditRef(actorKind: ActorKind = ActorKind.HumanUser) {
  return {
    auditEventId: 'aud-0001' as SalesAuditEventId,
    outboxEventId: 'out-0001' as SalesOutboxEventId,
    correlationId: 'corr-0001',
    causationId: null,
    actorId: ACTOR_SUBMITTER,
    actorKind,
    occurredAtIso: TS_CREATED,
    isPersisted: false as const,
  };
}

function makeProvenance(): PartyProvenanceRecord {
  return {
    sourceSystem: 'distrova-web',
    sourceRefId: 'src-ref-001',
    createdBy: ACTOR_SUBMITTER,
    createdAtIso: TS_CREATED,
    updatedBy: ACTOR_SUBMITTER,
    updatedAtIso: TS_UPDATED,
    isCallerSuppliedUntrusted: true,
    isPersistedAuditRecord: false,
  };
}

function makePriceSnapshot(overrides?: Partial<SalesPriceSnapshot>): SalesPriceSnapshot {
  return {
    priceSnapshotId: PRICE_SNAP_1,
    tenantId: TENANT_A,
    productId: PROD_1,
    baseUnitId: UNIT_1,
    packagingId: PKG_1,
    packagingConversionRatio: { numerator: '12', denominator: '1' },
    currency: SUPPORTED_COST_CURRENCY,
    unitListPricePaisa: asPaisa(25000n),
    unitNetPricePaisa: asPaisa(24000n),
    commercialTermSnapshotId: null,
    priceOverrideApprovalRefId: null,
    roundingPolicy: {
      mode: RoundingMode.HalfUp,
      policyDecisionId: 'P6-OD-03',
      policyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    },
    capturedAtIso: TS_CREATED,
    snapshotPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    immutableAfterCapture: true,
    ...overrides,
  };
}

function makeDiscountSnapshot(overrides?: Partial<SalesDiscountSnapshot>): SalesDiscountSnapshot {
  return {
    discountSnapshotId: DISC_SNAP_1,
    tenantId: TENANT_A,
    currency: SUPPORTED_COST_CURRENCY,
    lineDiscountPaisa: asPaisa(2000n),
    schemeRefId: null,
    stackingRuleStatus: 'UNRESOLVED_POLICY_REQUIRED',
    approvalRefId: null,
    capturedAtIso: TS_CREATED,
    immutableAfterCapture: true,
    ...overrides,
  };
}

function makeTaxSnapshot(overrides?: Partial<SalesTaxSnapshot>): SalesTaxSnapshot {
  return {
    taxSnapshotId: TAX_SNAP_1,
    tenantId: TENANT_A,
    currency: SUPPORTED_COST_CURRENCY,
    taxAmountPaisa: null,
    taxTreatmentStatus: 'UNRESOLVED_POLICY_REQUIRED',
    fbrFilingStatus: 'NOT_APPLICABLE_UNVERIFIED',
    roundingPolicy: {
      mode: RoundingMode.HalfUp,
      policyDecisionId: 'P6-OD-04',
      policyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    },
    capturedAtIso: TS_CREATED,
    immutableAfterCapture: true,
    ...overrides,
  };
}

function makeExplicitGrant(
  tenantId: TenantId = TENANT_A,
  allowedWarehouseIds: readonly WarehouseId[] = [WH_1],
): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId,
    source: 'server_verified_allowlist',
    allowedWarehouseIds,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function makePrincipal(overrides?: Partial<AuthPrincipal>): AuthPrincipal {
  return {
    actorId: ACTOR_APPROVER,
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['sales-manager'],
    permissions: Object.values(SALES_PROVISIONAL_PERMISSIONS),
    ...overrides,
  };
}

function makeTenantContext(overrides?: Partial<TenantContext>): TenantContext {
  return {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
    ...overrides,
  };
}

function makePartyApproval(overrides?: Partial<PartyApprovalEvidenceRecord>): PartyApprovalEvidenceRecord {
  return {
    approvalId: 'pappr-001' as PartyApprovalId,
    tenantId: TENANT_A,
    subjectType: 'customer_relationship_lifecycle',
    subjectId: ORDER_1,
    subjectVersion: 1,
    status: ApprovalLifecycleStatus.Approved,
    approverActorId: ACTOR_APPROVER,
    submitterActorId: ACTOR_SUBMITTER,
    approverActorKind: ActorKind.HumanUser,
    approverPermissionGranted: true,
    decisionReason: 'Verified exception approval.',
    decidedAtIso: TS_UPDATED,
    expiresAtIso: TS_EXPIRES,
    payloadHash: 'hash_0123456789abcdef',
    isPersistedAuditRecord: false,
    ...overrides,
  };
}

function makeSalesApprovalRef(overrides?: Partial<SalesApprovalEvidenceRef>): SalesApprovalEvidenceRef {
  return {
    approvalRefId: APPROVAL_REF_1,
    subjectType: 'invoice_finalization',
    subjectId: INV_1,
    partyApprovalEvidence: makePartyApproval(),
    tenantId: TENANT_A,
    approvedByActorId: ACTOR_APPROVER,
    approvedByActorKind: ActorKind.HumanUser,
    submittedByActorId: ACTOR_SUBMITTER,
    status: 'approved',
    expiresAtIso: TS_EXPIRES,
    ...overrides,
  };
}

function makeValidOrder(overrides?: Partial<SalesOrderRecord>): SalesOrderRecord {
  return {
    salesOrderId: ORDER_1,
    tenantId: TENANT_A,
    orderNumber: null,
    channel: 'field_booking',
    partyId: PARTY_1,
    customerId: CUSTOMER_1,
    customerRelationshipId: CUST_REL_1,
    customerLifecycleSnapshot: 'active',
    partyLifecycleSnapshot: 'active',
    deliveryOutletId: OUTLET_1,
    fulfilmentWarehouseId: WH_1,
    warehouseAccessGrantRef: makeExplicitGrant(),
    status: 'draft',
    version: 1,
    currency: SUPPORTED_COST_CURRENCY,
    grossSubtotalPaisa: asPaisa(50000n),
    totalDiscountPaisa: asPaisa(2000n),
    netBeforeTaxPaisa: asPaisa(48000n),
    totalTaxPaisa: null,
    grandTotalPaisa: null,
    lines: [
      {
        salesOrderLineId: ORDER_LINE_1,
        salesOrderId: ORDER_1,
        tenantId: TENANT_A,
        lineNumber: 1,
        productId: PROD_1,
        baseUnitId: UNIT_1,
        orderedPackagingId: PKG_1,
        orderedQty: asScaledQuantity(2000n),
        reservedQty: asScaledQuantity(0n),
        dispatchedQty: asScaledQuantity(0n),
        cancelledQty: asScaledQuantity(0n),
        reservationId: null,
        reservationStatusSnapshot: null,
        priceSnapshot: makePriceSnapshot(),
        discountSnapshot: makeDiscountSnapshot(),
        taxSnapshot: makeTaxSnapshot(),
        lineGrossPaisa: asPaisa(50000n),
        lineNetBeforeTaxPaisa: asPaisa(48000n),
        lineTotalPaisa: null,
      },
    ],
    creditCheckStatus: 'UNRESOLVED_POLICY_REQUIRED',
    approvalRefs: [],
    idempotency: makeIdempotency(),
    auditRef: makeAuditRef(),
    provenance: makeProvenance(),
    createdByActorId: ACTOR_SUBMITTER,
    createdAtIso: TS_CREATED,
    updatedByActorId: ACTOR_SUBMITTER,
    updatedAtIso: TS_UPDATED,
    confirmedAtIso: null,
    ...overrides,
  };
}

function makeValidSale(overrides?: Partial<SaleRecord>): SaleRecord {
  return {
    saleId: SALE_1,
    tenantId: TENANT_A,
    sourceOrderId: ORDER_1,
    saleChannel: 'order_fulfilment',
    partyId: PARTY_1,
    customerId: CUSTOMER_1,
    customerRelationshipId: CUST_REL_1,
    warehouseId: WH_1,
    status: 'posted',
    version: 1,
    currency: SUPPORTED_COST_CURRENCY,
    netBeforeTaxPaisa: asPaisa(48000n),
    totalTaxPaisa: null,
    totalAmountPaisa: null,
    stockLedgerTransactionIds: [TX_1],
    lines: [
      {
        saleLineId: SALE_LINE_1,
        saleId: SALE_1,
        tenantId: TENANT_A,
        sourceOrderLineId: ORDER_LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_1,
        batchId: BATCH_1,
        soldQty: asScaledQuantity(2000n),
        returnedQty: asScaledQuantity(0n),
        stockMovementIds: [MOV_1],
        priceSnapshotId: PRICE_SNAP_1,
        discountSnapshotId: DISC_SNAP_1,
        taxSnapshotId: TAX_SNAP_1,
        lineNetBeforeTaxPaisa: asPaisa(48000n),
        lineTotalPaisa: null,
      },
    ],
    idempotency: makeIdempotency(),
    auditRef: makeAuditRef(),
    postedByActorId: ACTOR_APPROVER,
    postedAtIso: TS_UPDATED,
    ...overrides,
  };
}

function makeValidInvoice(overrides?: Partial<InvoiceRecord>): InvoiceRecord {
  return {
    invoiceId: INV_1,
    tenantId: TENANT_A,
    saleId: SALE_1,
    sourceOrderId: ORDER_1,
    sequenceSeriesId: SEQ_SERIES_1,
    fiscalPeriodKey: 'FY2026',
    invoiceNumber: null,
    partyId: PARTY_1,
    customerId: CUSTOMER_1,
    customerRelationshipId: CUST_REL_1,
    billingOutletId: OUTLET_1,
    status: 'pending_finalization',
    version: 1,
    currency: SUPPORTED_COST_CURRENCY,
    grossSubtotalPaisa: asPaisa(50000n),
    totalDiscountPaisa: asPaisa(2000n),
    netBeforeTaxPaisa: asPaisa(48000n),
    totalTaxPaisa: null,
    totalInvoicePaisa: null,
    derivedOpenBalancePaisa: null,
    lines: [
      {
        invoiceLineId: INV_LINE_1,
        invoiceId: INV_1,
        tenantId: TENANT_A,
        saleLineId: SALE_LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_1,
        batchId: BATCH_1,
        invoicedQty: asScaledQuantity(2000n),
        priceSnapshot: makePriceSnapshot(),
        discountSnapshot: makeDiscountSnapshot(),
        taxSnapshot: makeTaxSnapshot(),
        lineNetBeforeTaxPaisa: asPaisa(48000n),
        lineTotalPaisa: null,
      },
    ],
    dueDateIso: '2026-12-31',
    taxComplianceStatus: 'UNRESOLVED_POLICY_REQUIRED',
    approvalRefs: [],
    idempotency: makeIdempotency(),
    auditRef: makeAuditRef(),
    finalizedByActorId: null,
    finalizedAtIso: null,
    isSnapshotImmutable: false,
    ...overrides,
  };
}

function makeValidReturn(overrides?: Partial<SalesReturnRecord>): SalesReturnRecord {
  return {
    salesReturnId: RET_1,
    tenantId: TENANT_A,
    sourceSaleId: SALE_1,
    sourceInvoiceId: INV_1,
    partyId: PARTY_1,
    customerId: CUSTOMER_1,
    receivingWarehouseId: WH_1,
    status: 'pending_approval',
    version: 1,
    reasonCode: 'DAMAGED_IN_TRANSIT',
    returnWindowPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    lines: [
      {
        salesReturnLineId: RET_LINE_1,
        salesReturnId: RET_1,
        tenantId: TENANT_A,
        sourceSaleLineId: SALE_LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_1,
        batchId: BATCH_1,
        requestedReturnQty: asScaledQuantity(1000n),
        receivedReturnQty: asScaledQuantity(0n),
        disposition: null,
        stockMovementIds: [],
      },
    ],
    linkedStockLedgerTxIds: [],
    linkedCreditNoteId: null,
    approvalRefs: [],
    idempotency: makeIdempotency(),
    auditRef: makeAuditRef(),
    requestedByActorId: ACTOR_SUBMITTER,
    requestedAtIso: TS_CREATED,
    completedAtIso: null,
    ...overrides,
  };
}

function makeValidCreditNote(overrides?: Partial<CreditNoteRecord>): CreditNoteRecord {
  return {
    creditNoteId: CN_1,
    tenantId: TENANT_A,
    sequenceSeriesId: SEQ_SERIES_1,
    fiscalPeriodKey: 'FY2026',
    creditNoteNumber: null,
    targetInvoiceId: INV_1,
    sourceSalesReturnId: RET_1,
    partyId: PARTY_1,
    customerId: CUSTOMER_1,
    status: 'pending_approval',
    version: 1,
    currency: SUPPORTED_COST_CURRENCY,
    netCreditBeforeTaxPaisa: asPaisa(24000n),
    taxCreditPaisa: null,
    totalCreditPaisa: null,
    lines: [
      {
        creditNoteLineId: CN_LINE_1,
        creditNoteId: CN_1,
        tenantId: TENANT_A,
        sourceInvoiceLineId: INV_LINE_1,
        productId: PROD_1,
        baseUnitId: UNIT_1,
        creditedQty: asScaledQuantity(1000n),
        originalPriceSnapshotId: PRICE_SNAP_1,
        originalTaxSnapshotId: TAX_SNAP_1,
        lineNetCreditPaisa: asPaisa(24000n),
        lineTotalCreditPaisa: null,
      },
    ],
    approvalRefs: [],
    idempotency: makeIdempotency(),
    auditRef: makeAuditRef(),
    issuedByActorId: null,
    issuedAtIso: null,
    isSnapshotImmutable: false,
    ...overrides,
  };
}

function makeValidReceipt(overrides?: Partial<PaymentReceiptRecord>): PaymentReceiptRecord {
  return {
    paymentReceiptId: RCPT_1,
    tenantId: TENANT_A,
    receiptNumber: 'RC-0001',
    partyId: PARTY_1,
    customerId: CUSTOMER_1,
    customerRelationshipId: CUST_REL_1,
    paymentMethod: 'cash',
    instrumentRef: null,
    status: 'partially_allocated',
    version: 1,
    currency: SUPPORTED_COST_CURRENCY,
    receivedAmountPaisa: asPaisa(50000n),
    allocatedAmountPaisa: asPaisa(30000n),
    unallocatedAmountPaisa: asPaisa(20000n),
    allocations: [
      {
        paymentAllocationId: ALLOC_1,
        paymentReceiptId: RCPT_1,
        tenantId: TENANT_A,
        invoiceId: INV_1,
        allocatedAmountPaisa: asPaisa(30000n),
        allocatedAtIso: TS_UPDATED,
        allocatedByActorId: ACTOR_APPROVER,
        isReversed: false,
      },
    ],
    reversalOfReceiptId: null,
    approvalRefs: [],
    idempotency: makeIdempotency(),
    auditRef: makeAuditRef(),
    recordedByActorId: ACTOR_SUBMITTER,
    recordedAtIso: TS_CREATED,
    postedAtIso: TS_UPDATED,
    ...overrides,
  };
}

function makeValidLedgerEntry(
  overrides?: Partial<CustomerLedgerEntryRecord>,
): CustomerLedgerEntryRecord {
  return {
    entryId: 'cle-0001' as CustomerLedgerEntryId,
    tenantId: TENANT_A,
    partyId: PARTY_1,
    customerId: CUSTOMER_1,
    customerRelationshipId: CUST_REL_1,
    sequence: 1n,
    entryType: 'invoice_debit',
    direction: 'debit',
    currency: SUPPORTED_COST_CURRENCY,
    amountPaisa: asPaisa(48000n),
    sourceDocType: 'invoice',
    sourceDocId: INV_1,
    reversalOfEntryId: null,
    policyGateDecisionId: 'P6-OD-02',
    approvalRefId: null,
    idempotencyKey: 'idem-cle-0001',
    auditRef: makeAuditRef(),
    postedByActorId: ACTOR_APPROVER,
    postedAtIso: TS_UPDATED,
    isImmutableAppendOnly: true,
    ...overrides,
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.getOwnPropertyNames(value)) {
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && desc.get === undefined && desc.set === undefined) {
        deepFreeze(desc.value);
      }
    }
  }
  return value;
}

// ---------------------------------------------------------------------------
// 1. Valid and Invalid Order Entity (+ Other 6 Entity Validators)
// ---------------------------------------------------------------------------

test('1a. valid SalesOrderRecord passes validation with exact non-claims parity', () => {
  const order = makeValidOrder();
  const res = validateSalesOrderRecord(order, {
    expectedTenantId: TENANT_A,
    referenceTimeIso: TS_REF_NOW,
  });
  assert.equal(res.valid, true);
  assert.equal(res.findings.length, 0);
  assert.equal(res.contractVersion, SALES_ORDER_CONTRACT_VERSION);
  assert.equal(res.nonClaims, SALES_ORDER_ARCHITECTURE_NON_CLAIMS);
  assert.equal(SALES_ORDER_VALIDATOR_NON_CLAIMS_PARITY_VERIFIED, true);
});

test('1b. invalid SalesOrderRecord rejects null, unknown field, version 0, and empty lines', () => {
  assert.equal(validateSalesOrderRecord(null).valid, false);
  const bad = {
    ...makeValidOrder({ version: 0, lines: [] }),
    unexpectedField: 'injected',
  };
  const res = validateSalesOrderRecord(bad);
  assert.equal(res.valid, false);
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has(SalesOrderErrorCode.UnknownField));
  assert.ok(codes.has(SalesOrderErrorCode.InvalidVersion));
  assert.ok(codes.has(SalesOrderErrorCode.MissingRequiredField));
});

test('1c. valid Sale, Invoice, SalesReturn, CreditNote, PaymentReceipt, and CustomerLedgerEntry pass', () => {
  assert.equal(validateSaleRecord(makeValidSale(), { expectedTenantId: TENANT_A }).valid, true);
  assert.equal(validateInvoiceRecord(makeValidInvoice(), { expectedTenantId: TENANT_A }).valid, true);
  assert.equal(validateSalesReturnRecord(makeValidReturn(), { expectedTenantId: TENANT_A }).valid, true);
  assert.equal(validateCreditNoteRecord(makeValidCreditNote(), { expectedTenantId: TENANT_A }).valid, true);
  assert.equal(validatePaymentReceiptRecord(makeValidReceipt(), { expectedTenantId: TENANT_A }).valid, true);
  assert.equal(validateCustomerLedgerEntryRecord(makeValidLedgerEntry(), { expectedTenantId: TENANT_A }).valid, true);
});

test('1d. CustomerLedgerEntry rejects wrong direction, non-bigint sequence, and non-append-only flag', () => {
  const bad = makeValidLedgerEntry({
    entryType: 'invoice_debit',
    direction: 'credit',
    sequence: 1 as unknown as bigint,
    isImmutableAppendOnly: false as unknown as true,
  });
  const res = validateCustomerLedgerEntryRecord(bad);
  assert.equal(res.valid, false);
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has(SalesOrderErrorCode.FinancialInvariantViolation));
  assert.ok(codes.has(SalesOrderErrorCode.InvalidVersion));
  assert.ok(codes.has(SalesOrderErrorCode.SnapshotImmutabilityViolation));
});

test('1e. finalized Invoice and issued CreditNote enforce immutability and document numbering', () => {
  const badInv = makeValidInvoice({
    status: 'finalized',
    isSnapshotImmutable: false,
    invoiceNumber: null,
    finalizedByActorId: null,
    finalizedAtIso: null,
  });
  const invRes = validateInvoiceRecord(badInv);
  assert.equal(invRes.valid, false);
  assert.ok(invRes.findings.some((f) => f.code === SalesOrderErrorCode.SnapshotImmutabilityViolation));
  assert.ok(invRes.findings.some((f) => f.code === SalesOrderErrorCode.MissingRequiredEvidence));

  const badCn = makeValidCreditNote({
    status: 'issued',
    isSnapshotImmutable: false,
    creditNoteNumber: null,
  });
  const cnRes = validateCreditNoteRecord(badCn);
  assert.equal(cnRes.valid, false);
  assert.ok(cnRes.findings.some((f) => f.code === SalesOrderErrorCode.SnapshotImmutabilityViolation));
  assert.ok(cnRes.findings.some((f) => f.code === SalesOrderErrorCode.MissingRequiredEvidence));
});

// ---------------------------------------------------------------------------
// 2. Cross-Tenant Reference Mismatch
// ---------------------------------------------------------------------------

test('2. cross-tenant order header, line, snapshot, and warehouse grant mismatches fail closed', () => {
  const order = makeValidOrder({
    lines: [
      {
        ...makeValidOrder().lines[0],
        tenantId: TENANT_B,
        priceSnapshot: makePriceSnapshot({ tenantId: TENANT_B }),
      },
    ],
    warehouseAccessGrantRef: makeExplicitGrant(TENANT_B, [WH_1]),
  });
  const res = validateSalesOrderRecord(order, { expectedTenantId: TENANT_A });
  assert.equal(res.valid, false);
  const tenantMismatches = res.findings.filter((f) => f.code === SalesOrderErrorCode.TenantMismatch);
  assert.ok(tenantMismatches.length >= 3);

  const wrongHeader = validateSalesOrderRecord(makeValidOrder({ tenantId: TENANT_B }), {
    expectedTenantId: TENANT_A,
  });
  assert.equal(wrongHeader.valid, false);
  assert.ok(wrongHeader.findings.some((f) => f.code === SalesOrderErrorCode.TenantMismatch));
});

// ---------------------------------------------------------------------------
// 3. Unknown and Illegal Lifecycle Transitions
// ---------------------------------------------------------------------------

test('3. unknown statuses and illegal transitions are rejected across transition tables', () => {
  const unknownFrom = validateLifecycleTransition({
    entityType: 'sales_order',
    fromStatus: 'invented_state',
    toStatus: 'booked',
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    suppliedEvidenceKeys: ['customer_ref', 'warehouse_ref', 'line_items', 'price_snapshot'],
  });
  assert.equal(unknownFrom.valid, false);
  assert.ok(unknownFrom.findings.some((f) => f.code === SalesOrderErrorCode.InvalidLifecycleState));

  const illegalEdge = validateLifecycleTransition({
    entityType: 'sales_order',
    fromStatus: 'draft',
    toStatus: 'fulfilled',
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    suppliedEvidenceKeys: [],
  });
  assert.equal(illegalEdge.valid, false);
  assert.ok(illegalEdge.findings.some((f) => f.code === SalesOrderErrorCode.IllegalLifecycleTransition));

  const illegalInvoiceSkip = validateLifecycleTransition({
    entityType: 'invoice',
    fromStatus: 'draft',
    toStatus: 'finalized',
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    initiatorActorId: ACTOR_SUBMITTER,
    suppliedEvidenceKeys: ['sequence_series_id', 'fiscal_period_key', 'tax_snapshot_id'],
  });
  assert.equal(illegalInvoiceSkip.valid, false);
  assert.ok(illegalInvoiceSkip.findings.some((f) => f.code === SalesOrderErrorCode.IllegalLifecycleTransition));
});

// ---------------------------------------------------------------------------
// 4. Terminal-State Transition Rejection
// ---------------------------------------------------------------------------

test('4. transitions out of terminal states are rejected for all 6 entities', () => {
  const terminalCases = [
    ['sales_order', 'fulfilled', 'cancelled'],
    ['sales_order', 'cancelled', 'draft'],
    ['sale', 'returned', 'posted'],
    ['sale', 'voided', 'draft'],
    ['invoice', 'credited', 'paid'],
    ['invoice', 'voided', 'draft'],
    ['sales_return', 'completed', 'approved'],
    ['sales_return', 'rejected', 'pending_approval'],
    ['credit_note', 'applied', 'voided'],
    ['credit_note', 'voided', 'draft'],
    ['payment_receipt', 'reversed', 'posted'],
  ] as const;

  for (const [entityType, fromStatus, toStatus] of terminalCases) {
    const res = validateLifecycleTransition({
      entityType,
      fromStatus,
      toStatus,
      principal: makePrincipal(),
      tenantContext: makeTenantContext(),
      targetTenantId: TENANT_A,
      initiatorActorId: ACTOR_SUBMITTER,
      suppliedEvidenceKeys: [],
    });
    assert.equal(res.valid, false, `${entityType}: ${fromStatus} -> ${toStatus} must fail`);
    assert.ok(
      res.findings.some((f) => f.code === SalesOrderErrorCode.TerminalStateTransition),
      `${entityType}: expected TerminalStateTransition`,
    );
  }
});

// ---------------------------------------------------------------------------
// 5. Missing Approval Evidence & SoD Enforcement
// ---------------------------------------------------------------------------

test('5. missing, expired, mismatched, self-approved, and AI approval evidence are rejected', () => {
  // Missing required evidence keys on transition
  const noEvidence = validateLifecycleTransition({
    entityType: 'invoice',
    fromStatus: 'pending_finalization',
    toStatus: 'finalized',
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    initiatorActorId: ACTOR_SUBMITTER,
    suppliedEvidenceKeys: [],
  });
  assert.equal(noEvidence.valid, false);
  assert.ok(noEvidence.findings.some((f) => f.code === SalesOrderErrorCode.MissingRequiredEvidence));

  // Self-approved SoD violation
  const selfApproved = validateSalesApprovalEvidenceRef(
    makeSalesApprovalRef({
      approvedByActorId: ACTOR_SUBMITTER,
      submittedByActorId: ACTOR_SUBMITTER,
    }),
    TENANT_A,
    {
      requiredSubjectType: 'invoice_finalization',
      requiredSubjectId: INV_1,
      requireApprovedStatus: true,
      requireSegregationOfDuties: true,
      referenceTimeIso: TS_REF_NOW,
    },
  );
  assert.equal(selfApproved.valid, false);
  assert.ok(selfApproved.findings.some((f) => f.code === SalesOrderErrorCode.SegregationOfDutiesViolation));

  // Expired approval
  const expired = validateSalesApprovalEvidenceRef(
    makeSalesApprovalRef({ expiresAtIso: '2026-12-02T00:00:00.000Z' }),
    TENANT_A,
    { referenceTimeIso: TS_REF_NOW },
  );
  assert.equal(expired.valid, false);
  assert.ok(expired.findings.some((f) => f.code === SalesOrderErrorCode.ApprovalExpired));

  // Mismatched subjectId & AI approver
  const aiAppr = validateSalesApprovalEvidenceRef(
    makeSalesApprovalRef({
      subjectId: 'inv-other-999',
      approvedByActorKind: ActorKind.AiAgent as unknown as Exclude<ActorKind, ActorKind.AiAgent>,
    }),
    TENANT_A,
    { requiredSubjectId: INV_1 },
  );
  assert.equal(aiAppr.valid, false);
  assert.ok(aiAppr.findings.some((f) => f.code === SalesOrderErrorCode.AiAuthorityForbidden));
  assert.ok(aiAppr.findings.some((f) => f.code === SalesOrderErrorCode.ReferenceMismatch));
});

// ---------------------------------------------------------------------------
// 6. Unresolved Policy Gate Rejection
// ---------------------------------------------------------------------------

test('6. all P6-OD-01..10 gates fail closed even with forged caller ratification claims', () => {
  for (const id of P6_OWNER_DECISION_IDS) {
    assert.equal(P6_OWNER_DECISION_REGISTER[id].status, 'UNRESOLVED_POLICY_REQUIRED');

    const omitted = evaluateP6PolicyGate(id);
    assert.equal(omitted.status, 'UNRESOLVED_POLICY_REQUIRED');
    assert.equal(omitted.decisionId, id);

    const forgedClaim: P6PolicyReference = {
      decisionId: id,
      resolutionState: 'EXPLICIT_CALLER_SUPPLIED',
      value: { allow: true },
      signOffEvidenceRef: 'fake-owner-signoff-001',
      isRatifiedByOwner: true,
    };
    const forged = evaluateP6PolicyGate(id, forgedClaim);
    assert.equal(forged.status, 'UNRESOLVED_POLICY_REQUIRED');
    assert.match(forged.reason, /UNRESOLVED_POLICY_REQUIRED/);
  }

  const batch = validateP6PolicyGates(['P6-OD-01', 'P6-OD-04', 'P6-OD-05']);
  assert.equal(batch.valid, false);
  assert.equal(batch.findings.length, 3);
  assert.ok(batch.findings.every((f) => f.code === SalesOrderErrorCode.UnresolvedPolicyRequired));
});

// ---------------------------------------------------------------------------
// 7. Invalid or Negative Quantity
// ---------------------------------------------------------------------------

test('7. negative, zero, float, and over-allocated ScaledQuantity values fail', () => {
  const base = makeValidOrder();
  const neg = validateSalesOrderRecord({
    ...base,
    lines: [{ ...base.lines[0], orderedQty: asScaledQuantity(-1000n) }],
  });
  assert.equal(neg.valid, false);
  assert.ok(neg.findings.some((f) => f.code === SalesOrderErrorCode.NegativeQuantity));

  const zero = validateSalesOrderRecord({
    ...base,
    lines: [{ ...base.lines[0], orderedQty: asScaledQuantity(0n) }],
  });
  assert.equal(zero.valid, false);
  assert.ok(zero.findings.some((f) => f.code === SalesOrderErrorCode.QuantityInvariantViolation));

  const floatQty = validateSalesOrderRecord({
    ...base,
    lines: [{ ...base.lines[0], orderedQty: 2.5 as unknown as bigint }],
  });
  assert.equal(floatQty.valid, false);
  assert.ok(floatQty.findings.some((f) => f.code === SalesOrderErrorCode.InvalidQuantity));

  const overDispatched = validateSalesOrderRecord({
    ...base,
    lines: [
      {
        ...base.lines[0],
        orderedQty: asScaledQuantity(2000n),
        reservedQty: asScaledQuantity(1000n),
        dispatchedQty: asScaledQuantity(1500n),
      },
    ],
  });
  assert.equal(overDispatched.valid, false);
  assert.ok(overDispatched.findings.some((f) => f.code === SalesOrderErrorCode.QuantityInvariantViolation));
});

// ---------------------------------------------------------------------------
// 8. Invalid Financial Representation
// ---------------------------------------------------------------------------

test('8. float, string, negative, non-PKR, and mismatched BigInt PaisaAmount values fail', () => {
  const base = makeValidOrder();
  const floatMoney = validateSalesOrderRecord({
    ...base,
    grossSubtotalPaisa: 500.5 as unknown as bigint,
  });
  assert.equal(floatMoney.valid, false);
  assert.ok(floatMoney.findings.some((f) => f.code === SalesOrderErrorCode.InvalidMoneyAmount));

  const strMoney = validateSalesOrderRecord({
    ...base,
    totalDiscountPaisa: '2000' as unknown as bigint,
  });
  assert.equal(strMoney.valid, false);
  assert.ok(strMoney.findings.some((f) => f.code === SalesOrderErrorCode.InvalidMoneyAmount));

  const negMoney = validateSalesOrderRecord({
    ...base,
    grossSubtotalPaisa: asPaisa(-100n),
  });
  assert.equal(negMoney.valid, false);
  assert.ok(negMoney.findings.some((f) => f.code === SalesOrderErrorCode.NegativeMoneyAmount));

  const badCurrency = validateSalesOrderRecord({
    ...base,
    currency: 'USD' as unknown as 'PKR',
  });
  assert.equal(badCurrency.valid, false);
  assert.ok(badCurrency.findings.some((f) => f.code === SalesOrderErrorCode.InvalidCurrency));

  const badHeaderSum = validateSalesOrderRecord({
    ...base,
    netBeforeTaxPaisa: asPaisa(49000n),
  });
  assert.equal(badHeaderSum.valid, false);
  assert.ok(badHeaderSum.findings.some((f) => f.code === SalesOrderErrorCode.FinancialInvariantViolation));

  const badGrandTotalWhenTaxNull = validateSalesOrderRecord({
    ...base,
    totalTaxPaisa: null,
    grandTotalPaisa: asPaisa(48000n),
  });
  assert.equal(badGrandTotalWhenTaxNull.valid, false);
  assert.ok(badGrandTotalWhenTaxNull.findings.some((f) => f.code === SalesOrderErrorCode.FinancialInvariantViolation));

  const badReceiptBalance = validatePaymentReceiptRecord(
    makeValidReceipt({ unallocatedAmountPaisa: asPaisa(19999n) }),
  );
  assert.equal(badReceiptBalance.valid, false);
  assert.ok(badReceiptBalance.findings.some((f) => f.code === SalesOrderErrorCode.FinancialInvariantViolation));
});

// ---------------------------------------------------------------------------
// 9. Missing Immutable Price Snapshot
// ---------------------------------------------------------------------------

test('9. missing or mutable price/discount/tax snapshots are rejected', () => {
  const base = makeValidOrder();
  const missingPrice = validateSalesOrderRecord({
    ...base,
    lines: [{ ...base.lines[0], priceSnapshot: null as unknown as SalesPriceSnapshot }],
  });
  assert.equal(missingPrice.valid, false);
  assert.ok(missingPrice.findings.some((f) => f.code === SalesOrderErrorCode.MissingSnapshot));

  const mutablePrice = validateSalesOrderRecord({
    ...base,
    lines: [
      {
        ...base.lines[0],
        priceSnapshot: makePriceSnapshot({ immutableAfterCapture: false as unknown as true }),
      },
    ],
  });
  assert.equal(mutablePrice.valid, false);
  assert.ok(mutablePrice.findings.some((f) => f.code === SalesOrderErrorCode.SnapshotImmutabilityViolation));

  const bypassedPolicyStatus = validateSalesOrderRecord({
    ...base,
    lines: [
      {
        ...base.lines[0],
        taxSnapshot: makeTaxSnapshot({ taxTreatmentStatus: 'APPROVED' as unknown as 'UNRESOLVED_POLICY_REQUIRED' }),
      },
    ],
  });
  assert.equal(bypassedPolicyStatus.valid, false);
  assert.ok(bypassedPolicyStatus.findings.some((f) => f.code === SalesOrderErrorCode.UnresolvedPolicyRequired));
});

// ---------------------------------------------------------------------------
// 10. Duplicate or Mismatched Entity References
// ---------------------------------------------------------------------------

test('10. duplicate line IDs, duplicate lineNumbers, duplicate reservations, and parent ID mismatches fail', () => {
  const base = makeValidOrder();
  const l1 = {
    ...base.lines[0],
    reservationId: RES_1,
    reservationStatusSnapshot: ReservationStatus.Active,
  };
  const l2 = {
    ...base.lines[0],
    salesOrderId: 'so-other-999' as SalesOrderId,
    reservationId: RES_1,
    reservationStatusSnapshot: ReservationStatus.Active,
    priceSnapshot: makePriceSnapshot({ productId: 'prod-wrong' as ProductId }),
  };
  const dupOrder = makeValidOrder({
    grossSubtotalPaisa: asPaisa(100000n),
    totalDiscountPaisa: asPaisa(4000n),
    netBeforeTaxPaisa: asPaisa(96000n),
    lines: [l1, l2],
  });
  const res = validateSalesOrderRecord(dupOrder);
  assert.equal(res.valid, false);
  assert.ok(res.findings.some((f) => f.code === SalesOrderErrorCode.DuplicateReference));
  assert.ok(res.findings.some((f) => f.code === SalesOrderErrorCode.ReferenceMismatch));
});

// ---------------------------------------------------------------------------
// 11. Input Immutability & Hostile Input Safety
// ---------------------------------------------------------------------------

test('11a. deeply frozen inputs validate without throwing or mutating caller state', () => {
  const frozenOrder = deepFreeze(makeValidOrder());
  const snapshotBefore = JSON.stringify(frozenOrder, (_k, v) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
  const res = validateSalesOrderRecord(frozenOrder, { expectedTenantId: TENANT_A });
  assert.equal(res.valid, true);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.findings), true);
  const snapshotAfter = JSON.stringify(frozenOrder, (_k, v) =>
    typeof v === 'bigint' ? v.toString() : v,
  );
  assert.equal(snapshotAfter, snapshotBefore);
});

test('11b. attacker-controlled getters are NEVER invoked; prototype pollution and cycles fail closed', () => {
  let getterInvoked = false;
  const hostile = makeValidOrder() as unknown as Record<string, unknown>;
  Object.defineProperty(hostile, 'evilProp', {
    enumerable: true,
    get() {
      getterInvoked = true;
      throw new Error('BOOM: getter invoked');
    },
  });
  const getterRes = validateSalesOrderRecord(hostile);
  assert.equal(getterInvoked, false);
  assert.equal(getterRes.valid, false);
  assert.ok(getterRes.findings.some((f) => f.code === SalesOrderErrorCode.AccessorPropertyForbidden));

  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  const protoRes = validateSalesOrderRecord(polluted);
  assert.equal(protoRes.valid, false);
  assert.ok(protoRes.findings.some((f) => f.code === SalesOrderErrorCode.PrototypePollutionKey));

  const cyclic: Record<string, unknown> = { a: 1 };
  cyclic.self = cyclic;
  const cycleRes = validateSalesOrderRecord(cyclic);
  assert.equal(cycleRes.valid, false);
  assert.ok(cycleRes.findings.some((f) => f.code === SalesOrderErrorCode.CircularReference));
});

// ---------------------------------------------------------------------------
// 12. Deterministic Repeated Validation Results
// ---------------------------------------------------------------------------

test('12. repeated validation calls produce byte-identical canonical results', () => {
  const invalidOrder = makeValidOrder({
    version: 0,
    currency: 'USD' as unknown as 'PKR',
    netBeforeTaxPaisa: asPaisa(123n),
  });
  const run1 = validateSalesOrderRecord(invalidOrder, {
    expectedTenantId: TENANT_A,
    referenceTimeIso: TS_REF_NOW,
  });
  const run2 = validateSalesOrderRecord(invalidOrder, {
    expectedTenantId: TENANT_A,
    referenceTimeIso: TS_REF_NOW,
  });
  assert.deepEqual(run1, run2);
});

// ---------------------------------------------------------------------------
// 13. AI Authority Remains None (`NO_AI`)
// ---------------------------------------------------------------------------

test('13. CoreDistribution AI authority remains None and AI actors are denied on all checks', () => {
  assert.equal(
    getDomainManifest(DomainId.CoreDistribution).aiGovernance.level,
    AiAuthorityLevel.None,
  );
  assert.equal(SALES_ORDER_ARCHITECTURE_NON_CLAIMS.aiAuthorityLevel, AiAuthorityLevel.None);
  assert.equal(validateSalesAiAuthority(ActorKind.HumanUser).valid, true);

  const aiCheck = validateSalesAiAuthority(ActorKind.AiAgent);
  assert.equal(aiCheck.valid, false);
  assert.ok(aiCheck.findings.some((f) => f.code === SalesOrderErrorCode.AiAuthorityForbidden));

  const aiAudit = validateSalesOrderRecord(makeValidOrder({ auditRef: makeAuditRef(ActorKind.AiAgent) }));
  assert.equal(aiAudit.valid, false);
  assert.ok(aiAudit.findings.some((f) => f.code === SalesOrderErrorCode.AiAuthorityForbidden));

  const aiTransition = validateLifecycleTransition({
    entityType: 'sales_order',
    fromStatus: 'draft',
    toStatus: 'booked',
    principal: makePrincipal({ actorId: ACTOR_AI, actorKind: ActorKind.AiAgent }),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    suppliedEvidenceKeys: ['customer_ref', 'warehouse_ref', 'line_items', 'price_snapshot'],
  });
  assert.equal(aiTransition.valid, false);
  assert.ok(aiTransition.findings.some((f) => f.code === SalesOrderErrorCode.AiAuthorityForbidden));
});

// ---------------------------------------------------------------------------
// 14. Unauthorized Finalization / Dispatch / Order / Return / CreditNote Commands
// ---------------------------------------------------------------------------

test('14a. order submit & confirm commands enforce customer eligibility, warehouse grant, and policy gates', () => {
  const submitRes = validateOrderSubmitCommand({
    order: makeValidOrder({ status: 'draft' }),
    principal: makePrincipal({ permissions: [] }),
    tenantContext: makeTenantContext({ source: 'header_unverified' }),
    targetTenantId: TENANT_A,
  });
  assert.equal(submitRes.valid, false);
  assert.ok(submitRes.findings.some((f) => f.code === SalesOrderErrorCode.TenantContextUnverified));
  assert.ok(submitRes.findings.some((f) => f.code === SalesOrderErrorCode.PermissionDenied));
  assert.ok(submitRes.findings.some((f) => f.code === SalesOrderErrorCode.UnresolvedPolicyRequired));

  const confirmBlocked = validateOrderConfirmCommand({
    order: makeValidOrder({ status: 'pending_approval' }),
    warehouseAccessGrant: makeExplicitGrant(TENANT_A, [WH_2]),
    customerLifecycleStatus: 'blocked',
    partyLifecycleStatus: 'restricted_hold',
    approvalRef: null,
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
  });
  assert.equal(confirmBlocked.valid, false);
  const codes = new Set(confirmBlocked.findings.map((f) => f.code));
  assert.ok(codes.has(SalesOrderErrorCode.CustomerNotEligible));
  assert.ok(codes.has(SalesOrderErrorCode.WarehouseAccessDenied));
  assert.ok(codes.has(SalesOrderErrorCode.InvalidApprovalEvidence));
  assert.ok(codes.has(SalesOrderErrorCode.UnresolvedPolicyRequired));
});

test('14b. unauthorized dispatch command rejects missing permission, unavailable grant, over-dispatch, and unresolved policy', () => {
  const confirmedOrder = makeValidOrder({
    status: 'confirmed',
    confirmedAtIso: TS_UPDATED,
    lines: [
      {
        ...makeValidOrder().lines[0],
        reservedQty: asScaledQuantity(2000n),
        reservationId: RES_1,
        reservationStatusSnapshot: ReservationStatus.Active,
      },
    ],
  });
  const res = validateDispatchFulfilmentCommand({
    order: confirmedOrder,
    warehouseAccessGrant: {
      status: 'unavailable',
      tenantId: TENANT_A,
      source: 'unconfigured',
      allowedWarehouseIds: [],
      isPersisted: false,
      grantsWarehouseAccessByDefault: false,
    },
    fefoBatchPlanRef: null,
    lineDispatches: [
      {
        salesOrderLineId: ORDER_LINE_1,
        dispatchQty: asScaledQuantity(5000n), // exceeds ordered 2000n
        reservationId: null,
      },
    ],
    principal: makePrincipal({ permissions: [SALES_PROVISIONAL_PERMISSIONS.ORDER_READ] }),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
  });
  assert.equal(res.valid, false);
  const codes = new Set(res.findings.map((f) => f.code));
  assert.ok(codes.has(SalesOrderErrorCode.PermissionDenied));
  assert.ok(codes.has(SalesOrderErrorCode.WarehouseAccessDenied));
  assert.ok(codes.has(SalesOrderErrorCode.QuantityInvariantViolation));
  assert.ok(codes.has(SalesOrderErrorCode.MissingRequiredEvidence));
  assert.ok(codes.has(SalesOrderErrorCode.UnresolvedPolicyRequired));
});

test('14c. unauthorized invoice finalization, return authorization, and credit-note authorization fail closed', () => {
  const invRes = validateInvoiceFinalizationCommand({
    invoice: makeValidInvoice(),
    linkedSale: makeValidSale({ status: 'draft' }),
    initiatorActorId: ACTOR_APPROVER, // violates SoD with principal
    approvalRef: null,
    principal: makePrincipal({ permissions: [SALES_PROVISIONAL_PERMISSIONS.INVOICE_READ] }),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
  });
  assert.equal(invRes.valid, false);
  const invCodes = new Set(invRes.findings.map((f) => f.code));
  assert.ok(invCodes.has(SalesOrderErrorCode.PermissionDenied));
  assert.ok(invCodes.has(SalesOrderErrorCode.SegregationOfDutiesViolation));
  assert.ok(invCodes.has(SalesOrderErrorCode.IllegalLifecycleTransition));
  assert.ok(invCodes.has(SalesOrderErrorCode.InvalidApprovalEvidence));
  assert.ok(invCodes.has(SalesOrderErrorCode.UnresolvedPolicyRequired));

  const retRes = validateReturnAuthorizationCommand({
    salesReturn: makeValidReturn(),
    sourceSale: makeValidSale({ status: 'voided' }),
    approvalRef: makeSalesApprovalRef({ subjectType: 'sales_return_approval', subjectId: RET_1 }),
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    referenceTimeIso: TS_REF_NOW,
  });
  assert.equal(retRes.valid, false);
  assert.ok(retRes.findings.some((f) => f.code === SalesOrderErrorCode.IllegalLifecycleTransition));
  assert.ok(retRes.findings.some((f) => f.code === SalesOrderErrorCode.UnresolvedPolicyRequired));

  const cnRes = validateCreditNoteAuthorizationCommand({
    creditNote: makeValidCreditNote(),
    targetInvoice: makeValidInvoice({ status: 'draft' }),
    initiatorActorId: ACTOR_SUBMITTER,
    approvalRef: makeSalesApprovalRef({ subjectType: 'credit_note_approval', subjectId: CN_1 }),
    principal: makePrincipal(),
    tenantContext: makeTenantContext(),
    targetTenantId: TENANT_A,
    referenceTimeIso: TS_REF_NOW,
  });
  assert.equal(cnRes.valid, false);
  assert.ok(cnRes.findings.some((f) => f.code === SalesOrderErrorCode.IllegalLifecycleTransition));
  assert.ok(cnRes.findings.some((f) => f.code === SalesOrderErrorCode.UnresolvedPolicyRequired));
});
