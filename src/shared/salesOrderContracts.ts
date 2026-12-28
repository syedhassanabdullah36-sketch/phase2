/**
 * DISTROVA — P6.02: Sales, Order, Invoice, Return, Payment & Credit (Khata/AR)
 * Canonical Logical Contracts & Lifecycle Governance.
 *
 * Schema Version: `p6.02.v1`
 * Workstream: WS-A — Sales & Order Architecture
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 * - ZERO competing Customer, Party, Product, Unit, Packaging, Warehouse, Batch,
 *   Stock Movement, or Reservation IDs:
 *     - Customer/Party: P5 `PartyId`, `CustomerId`, `CustomerRelationshipId`,
 *       `CustomerLifecycleStatus`, `PartyLifecycleStatus`, `OutletId`
 *     - Product/Units: Catalogue `ProductId`, `UnitId`, `PackagingId`, `SerializedRational`
 *     - Warehouse/Batch: P3.4/P3.6 `WarehouseId`, `BatchId`
 *     - Stock Ledger: P3.3 `InventoryTransactionId`, `StockMovementId`
 *     - Reservation & Order Ref: P3.5 `ReservationId`, `ReservationStatus`, `OrderReferenceId`
 *       (`SalesOrderId` is a strict type alias of P3.5 `OrderReferenceId` — zero duplication)
 *     - Commercial Terms Ref: P5.12 `CommercialTermSnapshotId`
 *     - Precision: Foundation `PaisaAmount` (BigInt, 100 paisa = 1.00), `RoundingMode`,
 *       `ScaledQuantity` (`QUANTITY_SCALE = 1000`), `SUPPORTED_COST_CURRENCY` (`'PKR'`)
 *     - Security/Governance: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode`,
 *       `TenantContext`, `AuthPrincipal`, `PartyApprovalEvidenceRecord`,
 *       `PartyOwnerDecisionInput`, `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_OPEN_BLOCKERS`
 *
 * STRICT SCOPE BOUNDARIES (P6.02):
 * - Logical contracts, state-transition tables, policy gates, provisional RBAC,
 *   and explicit non-claims ONLY.
 * - ZERO database schemas, Drizzle/SQL definitions, migrations, repositories,
 *   HTTP endpoints, posting services, UI, or durable idempotency claims.
 * - ZERO invented tax, credit, pricing, discount, rounding, invoice-numbering,
 *   return-window, or stock-deduction policies. Every policy-dependent operation
 *   fails closed behind `UNRESOLVED_POLICY_REQUIRED`.
 * - Preserves `AiAuthorityLevel.None` (`NO_AI`) on `DomainId.CoreDistribution`.
 * - Preserves all inherited P2/P3/P4/P5 blockers, `GEN-IND-01`, and `SESSION_15_NOT_READY`.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { PackagingId, SerializedRational, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { InventoryTransactionId, StockMovementId } from './inventory.ts';
import type {
  OrderReferenceId,
  ReservationId,
  ReservationStatus,
} from './inventoryReservation.ts';
import type { PaisaAmount, RoundingMode } from './money.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CommercialTermSnapshotId } from './partyCommercialProfileContracts.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_OPEN_BLOCKERS,
  type CustomerId,
  type PartyApprovalEvidenceRecord,
  type PartyGovernanceNonClaims,
  type PartyId,
  type PartyLifecycleStatus,
  type PartyOwnerDecisionInput,
  type PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type {
  CustomerLifecycleStatus,
  CustomerRelationshipId,
} from './relationshipLifecycleArchitectureContracts.ts';
import type {
  ActorId,
  ActorKind,
  PermissionCode,
  TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// 1. Schema Version, Bounds & Re-exported Canonical References
// ---------------------------------------------------------------------------

export const SALES_ORDER_CONTRACT_VERSION = 'p6.02.v1' as const;

export const MAX_SALES_ORDER_LINES = 500 as const;
export const MAX_RETURN_LINES = 500 as const;
export const MAX_PAYMENT_ALLOCATIONS = 200 as const;
export const MAX_SALES_ID_LENGTH = 128 as const;
export const MAX_SALES_TEXT_LENGTH = 512 as const;

export { SUPPORTED_COST_CURRENCY, PARTY_OPEN_BLOCKERS };

/**
 * Strict reuse of P3.5 `OrderReferenceId` — ZERO competing order identity.
 */
export type SalesOrderId = OrderReferenceId;

// ---------------------------------------------------------------------------
// 2. P6 Branded Identifiers (Strictly P6-Owned Entities Only)
// ---------------------------------------------------------------------------

declare const salesOrderLineIdBrand: unique symbol;
declare const salesPriceSnapshotIdBrand: unique symbol;
declare const salesDiscountSnapshotIdBrand: unique symbol;
declare const salesTaxSnapshotIdBrand: unique symbol;
declare const saleIdBrand: unique symbol;
declare const saleLineIdBrand: unique symbol;
declare const invoiceIdBrand: unique symbol;
declare const invoiceLineIdBrand: unique symbol;
declare const invoiceSequenceSeriesIdBrand: unique symbol;
declare const salesReturnIdBrand: unique symbol;
declare const salesReturnLineIdBrand: unique symbol;
declare const creditNoteIdBrand: unique symbol;
declare const creditNoteLineIdBrand: unique symbol;
declare const paymentReceiptIdBrand: unique symbol;
declare const paymentAllocationIdBrand: unique symbol;
declare const customerLedgerEntryIdBrand: unique symbol;
declare const salesApprovalRefIdBrand: unique symbol;
declare const salesAuditEventIdBrand: unique symbol;
declare const salesOutboxEventIdBrand: unique symbol;

export type SalesOrderLineId = string & { readonly [salesOrderLineIdBrand]: true };
export type SalesPriceSnapshotId = string & { readonly [salesPriceSnapshotIdBrand]: true };
export type SalesDiscountSnapshotId = string & { readonly [salesDiscountSnapshotIdBrand]: true };
export type SalesTaxSnapshotId = string & { readonly [salesTaxSnapshotIdBrand]: true };
export type SaleId = string & { readonly [saleIdBrand]: true };
export type SaleLineId = string & { readonly [saleLineIdBrand]: true };
export type InvoiceId = string & { readonly [invoiceIdBrand]: true };
export type InvoiceLineId = string & { readonly [invoiceLineIdBrand]: true };
export type InvoiceSequenceSeriesId = string & { readonly [invoiceSequenceSeriesIdBrand]: true };
export type SalesReturnId = string & { readonly [salesReturnIdBrand]: true };
export type SalesReturnLineId = string & { readonly [salesReturnLineIdBrand]: true };
export type CreditNoteId = string & { readonly [creditNoteIdBrand]: true };
export type CreditNoteLineId = string & { readonly [creditNoteLineIdBrand]: true };
export type PaymentReceiptId = string & { readonly [paymentReceiptIdBrand]: true };
export type PaymentAllocationId = string & { readonly [paymentAllocationIdBrand]: true };
export type CustomerLedgerEntryId = string & { readonly [customerLedgerEntryIdBrand]: true };
export type SalesApprovalRefId = string & { readonly [salesApprovalRefIdBrand]: true };
export type SalesAuditEventId = string & { readonly [salesAuditEventIdBrand]: true };
export type SalesOutboxEventId = string & { readonly [salesOutboxEventIdBrand]: true };

// ---------------------------------------------------------------------------
// 3. Explicit Non-Claims & Preserved Blockers
// ---------------------------------------------------------------------------

export interface SalesOrderArchitectureNonClaims extends PartyGovernanceNonClaims {
  readonly salesOrderContractVersion: typeof SALES_ORDER_CONTRACT_VERSION;
  readonly isPersisted: false;
  readonly isDatabaseSchemaDefined: false;
  readonly isSharedPostgreSqlAcidAvailable: false;
  readonly isDurableIdempotencyAvailable: false;
  readonly isTransactionalOutboxAvailable: false;
  readonly isAuditSinkPersisted: false;
  readonly isRlsEnforced: false;
  readonly isWarehousePostingEnabled: false;
  readonly isTaxDeterminationEngineImplemented: false;
  readonly isFbrIntegrationImplemented: false;
  readonly isCreditEngineRatified: false;
  readonly isPricingOrSchemePolicyRatified: false;
  readonly isInvoiceNumberingPolicyRatified: false;
  readonly isOfflineSyncQueueDurable: false;
  readonly isSalesPostingExecuted: false;
  readonly isProductionReady: false;
  readonly rolePermissionMatrixVerified: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const SALES_ORDER_ARCHITECTURE_NON_CLAIMS: SalesOrderArchitectureNonClaims = Object.freeze({
  ...PARTY_GOVERNANCE_NON_CLAIMS,
  salesOrderContractVersion: SALES_ORDER_CONTRACT_VERSION,
  isPersisted: false,
  isDatabaseSchemaDefined: false,
  isSharedPostgreSqlAcidAvailable: false,
  isDurableIdempotencyAvailable: false,
  isTransactionalOutboxAvailable: false,
  isAuditSinkPersisted: false,
  isRlsEnforced: false,
  isWarehousePostingEnabled: false,
  isTaxDeterminationEngineImplemented: false,
  isFbrIntegrationImplemented: false,
  isCreditEngineRatified: false,
  isPricingOrSchemePolicyRatified: false,
  isInvoiceNumberingPolicyRatified: false,
  isOfflineSyncQueueDurable: false,
  isSalesPostingExecuted: false,
  isProductionReady: false,
  rolePermissionMatrixVerified: false,
  aiAuthorityLevel: AiAuthorityLevel.None,
});

export const P6_PRESERVED_EXTERNAL_BLOCKERS = Object.freeze([
  ...PARTY_OPEN_BLOCKERS,
  'GEN-IND-01',
  'SESSION_15_NOT_READY',
  'WSB-F05_ADDRESS_MASTER_DEFERRED',
  'WSB-F06_NO_GIT_REPO',
  'PRR-OBS-02',
  'NO_SHARED_SALES_ORDER_DB_SCHEMA',
  'NO_CUSTOMER_PRICING_OR_DISCOUNT_ENGINE',
  'NO_CUSTOMER_CREDIT_OR_KHATA_ENGINE',
  'NO_SALES_RETURN_OR_CREDIT_NOTE_EXECUTION',
] as const);

// ---------------------------------------------------------------------------
// 4. P6 Owner-Decision Register & Fail-Closed Policy Gate
// ---------------------------------------------------------------------------

export type P6OwnerDecisionId =
  | 'P6-OD-01' // Stock deduction trigger (confirmation vs dispatch; P3.5 P1/P9 alignment)
  | 'P6-OD-02' // Credit limits, grace periods, ageing & over-limit overrides (extends P5-OD-04)
  | 'P6-OD-03' // Selling price tiers, discount ceilings & scheme stacking
  | 'P6-OD-04' // GST/FBR applicability, tax-inclusive/exclusive & withholding (extends P5-OD-07)
  | 'P6-OD-05' // Invoice numbering sequence & fiscal-year reset
  | 'P6-OD-06' // Partial fulfilment, backorder & split/partial invoicing (aligns P3.5 P2)
  | 'P6-OD-07' // Sales return window & damaged/restock inspection authorization
  | 'P6-OD-08' // POS cash/credit/mixed settlement & walk-in customer identity
  | 'P6-OD-09' // Sales/pricing/credit/billing/return RBAC & SoD matrix (extends P5-OD-01/OD-10)
  | 'P6-OD-10'; // Offline order acceptance & conflict resolution (aligns SyncConflictPolicy/P5-OD-05)

export const P6_OWNER_DECISION_IDS: readonly P6OwnerDecisionId[] = Object.freeze([
  'P6-OD-01',
  'P6-OD-02',
  'P6-OD-03',
  'P6-OD-04',
  'P6-OD-05',
  'P6-OD-06',
  'P6-OD-07',
  'P6-OD-08',
  'P6-OD-09',
  'P6-OD-10',
]);

export type PolicyGateOutcome =
  | { readonly status: 'ALLOWED'; readonly ratifiedDecisionId: P6OwnerDecisionId; readonly signOffEvidenceRef: string }
  | { readonly status: 'UNRESOLVED_POLICY_REQUIRED'; readonly decisionId: P6OwnerDecisionId; readonly reason: string };

export interface P6OwnerDecisionGateEntry {
  readonly decisionId: P6OwnerDecisionId;
  readonly status: 'UNRESOLVED_POLICY_REQUIRED';
  readonly inheritedReferences: readonly string[];
  readonly domainScope: string;
  readonly failClosedBehavior: string;
  readonly ownerApprovalRequired: true;
}

export const P6_OWNER_DECISION_REGISTER: Readonly<
  Record<P6OwnerDecisionId, P6OwnerDecisionGateEntry>
> = Object.freeze({
  'P6-OD-01': Object.freeze({
    decisionId: 'P6-OD-01',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['P3.5 P1=CONFIRMED_ONLY', 'P3.5 P9=DISPATCH', 'WAREHOUSE_POSTING_DISABLED']),
    domainScope: 'Stock deduction timing (order confirmation reservation vs dispatch ledger issue).',
    failClosedBehavior: 'Blocks live stock deduction and order-to-ledger execution until ratified.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-02': Object.freeze({
    decisionId: 'P6-OD-02',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['P5-OD-04']),
    domainScope: 'Customer credit limits, grace periods, ageing buckets, credit-hold thresholds, and override approval.',
    failClosedBehavior: 'Blocks credit-based order confirmation and over-limit overrides until ratified.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-03': Object.freeze({
    decisionId: 'P6-OD-03',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['OD-01..OD-10', 'P5.12']),
    domainScope: 'Customer selling price tiers, manual price/discount limits, rounding policy, and scheme stacking order.',
    failClosedBehavior: 'Blocks automatic discount/scheme application and unapproved price overrides.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-04': Object.freeze({
    decisionId: 'P6-OD-04',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['P5-OD-07', 'NO_TAX_DETERMINATION_ENGINE', 'OD-06', 'P5-OD-13']),
    domainScope: 'GST/sales-tax/withholding calculation, tax-inclusive vs exclusive pricing, and FBR e-invoicing mandate.',
    failClosedBehavior: 'Blocks automated tax computation and FBR-compliant invoice finalization.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-05': Object.freeze({
    decisionId: 'P6-OD-05',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['NO_INVOICE_PERSISTENCE_SCHEMA', 'NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY']),
    domainScope: 'Invoice/credit-note numbering format, gap-less vs series scope, warehouse/branch prefix, fiscal-year reset.',
    failClosedBehavior: 'Blocks invoice finalization and official document number assignment.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-06': Object.freeze({
    decisionId: 'P6-OD-06',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['P3.5 P2=partialReservationAllowed', 'P3.5 P3=REJECT']),
    domainScope: 'Partial fulfilment, backorders, short-supply closure, and partial/split invoice generation.',
    failClosedBehavior: 'Blocks partial-fulfilment splits and unapproved backorder commitments.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-07': Object.freeze({
    decisionId: 'P6-OD-07',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['P3.9.10', 'P5-OD-03']),
    domainScope: 'Sales return window, damaged/expired vs resalable restock disposition, and refund/credit-note approval.',
    failClosedBehavior: 'Blocks automated restock posting and credit-note issuance on returns.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-08': Object.freeze({
    decisionId: 'P6-OD-08',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['P5-OD-02', 'P5-OD-04']),
    domainScope: 'POS cash/credit/mixed settlement, walk-in customer identity rules, and cash-drawer reconciliation.',
    failClosedBehavior: 'Blocks live POS settlement and anonymous credit sales.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-09': Object.freeze({
    decisionId: 'P6-OD-09',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['P5-OD-01', 'OD-10', 'ROLE_PERMISSION_MATRIX_UNVERIFIED']),
    domainScope: 'Production RBAC role-permission assignments, discount/credit override caps, and SoD rules.',
    failClosedBehavior: 'All provisional P6 permissions remain unverified; mutations fail closed without verified server auth.',
    ownerApprovalRequired: true,
  }),
  'P6-OD-10': Object.freeze({
    decisionId: 'P6-OD-10',
    status: 'UNRESOLVED_POLICY_REQUIRED',
    inheritedReferences: Object.freeze(['P5-OD-05', 'SyncConflictPolicy']),
    domainScope: 'Offline field-order booking acceptance, stale price/stock handling, and conflict-resolution SLA.',
    failClosedBehavior: 'Offline orders stay queued/provisional; never auto-confirm without server-side re-validation.',
    ownerApprovalRequired: true,
  }),
});

export interface P6PolicyReference<TPolicy = unknown>
  extends Omit<PartyOwnerDecisionInput<TPolicy>, 'decisionId'> {
  readonly decisionId: P6OwnerDecisionId;
}

// ---------------------------------------------------------------------------
// 5. Provisional RBAC Permission Codes (Unverified — Pending `P6-OD-09`)
// ---------------------------------------------------------------------------

/**
 * Provisional permission codes pending owner ratification (`P6-OD-09` / `P5-OD-01` / `OD-10`).
 * `rolePermissionMatrixVerified` remains `false`.
 * AI actors (`ActorKind.AiAgent`) are strictly denied ALL mutating permissions (`NO_AI`).
 */
export const SALES_PROVISIONAL_PERMISSIONS = Object.freeze({
  ORDER_READ: `${DomainId.CoreDistribution}:sales:order_read` as PermissionCode,
  ORDER_BOOK: `${DomainId.CoreDistribution}:sales:order_book` as PermissionCode,
  ORDER_CONFIRM: `${DomainId.CoreDistribution}:sales:order_confirm` as PermissionCode,
  ORDER_CANCEL: `${DomainId.CoreDistribution}:sales:order_cancel` as PermissionCode,
  PRICE_OVERRIDE_REQUEST: `${DomainId.CoreDistribution}:sales:price_override_request` as PermissionCode,
  PRICE_OVERRIDE_APPROVE: `${DomainId.CoreDistribution}:sales:price_override_approve` as PermissionCode,
  DISCOUNT_APPROVE: `${DomainId.CoreDistribution}:sales:discount_approve` as PermissionCode,
  CREDIT_EXPOSURE_READ: `${DomainId.CoreDistribution}:credit:exposure_read` as PermissionCode,
  CREDIT_OVERRIDE_APPROVE: `${DomainId.CoreDistribution}:credit:override_approve` as PermissionCode,
  DISPATCH_EXECUTE: `${DomainId.CoreDistribution}:sales:dispatch_execute` as PermissionCode,
  SALE_POST: `${DomainId.CoreDistribution}:sales:sale_post` as PermissionCode,
  INVOICE_READ: `${DomainId.CoreDistribution}:billing:invoice_read` as PermissionCode,
  INVOICE_DRAFT: `${DomainId.CoreDistribution}:billing:invoice_draft` as PermissionCode,
  INVOICE_FINALIZE: `${DomainId.CoreDistribution}:billing:invoice_finalize` as PermissionCode,
  INVOICE_VOID_DRAFT: `${DomainId.CoreDistribution}:billing:invoice_void_draft` as PermissionCode,
  PAYMENT_READ: `${DomainId.CoreDistribution}:payments:receipt_read` as PermissionCode,
  PAYMENT_RECORD: `${DomainId.CoreDistribution}:payments:receipt_record` as PermissionCode,
  PAYMENT_POST: `${DomainId.CoreDistribution}:payments:receipt_post` as PermissionCode,
  PAYMENT_ALLOCATE: `${DomainId.CoreDistribution}:payments:allocation_apply` as PermissionCode,
  PAYMENT_REVERSE: `${DomainId.CoreDistribution}:payments:receipt_reverse` as PermissionCode,
  RETURN_REQUEST: `${DomainId.CoreDistribution}:returns:request` as PermissionCode,
  RETURN_APPROVE: `${DomainId.CoreDistribution}:returns:approve` as PermissionCode,
  RETURN_RECEIVE_INSPECT: `${DomainId.CoreDistribution}:returns:receive_inspect` as PermissionCode,
  CREDIT_NOTE_DRAFT: `${DomainId.CoreDistribution}:billing:credit_note_draft` as PermissionCode,
  CREDIT_NOTE_APPROVE: `${DomainId.CoreDistribution}:billing:credit_note_approve` as PermissionCode,
  CREDIT_NOTE_APPLY: `${DomainId.CoreDistribution}:billing:credit_note_apply` as PermissionCode,
  LEDGER_READ: `${DomainId.CoreDistribution}:credit:ledger_read` as PermissionCode,
} as const);

export type SalesApprovalSubjectType =
  | 'price_override'
  | 'discount_approval'
  | 'credit_limit_override'
  | 'order_cancellation'
  | 'partial_fulfilment_closure'
  | 'invoice_finalization'
  | 'sales_return_approval'
  | 'credit_note_approval'
  | 'payment_reversal';

export interface SalesApprovalEvidenceRef {
  readonly approvalRefId: SalesApprovalRefId;
  readonly subjectType: SalesApprovalSubjectType;
  readonly subjectId: string;
  readonly partyApprovalEvidence: PartyApprovalEvidenceRecord;
  readonly tenantId: TenantId;
  readonly approvedByActorId: ActorId;
  readonly approvedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly submittedByActorId: ActorId; // SoD: approvedByActorId !== submittedByActorId where required
  readonly status: 'approved' | 'rejected' | 'pending' | 'expired';
  readonly expiresAtIso: string | null;
}

// ---------------------------------------------------------------------------
// 6. Common Audit, Idempotency, Outbox & Precision Snapshot Contracts
// ---------------------------------------------------------------------------

export interface SalesIdempotencyEnvelope {
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly originChannel: 'web' | 'pos' | 'offline_field' | 'api_service';
  readonly originOperationId: string;
  readonly durableStoreVerified: false; // PRODUCTION_BLOCKER_B
}

export interface SalesAuditOutboxRef {
  readonly auditEventId: SalesAuditEventId;
  readonly outboxEventId: SalesOutboxEventId;
  readonly correlationId: string;
  readonly causationId: string | null;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly occurredAtIso: string;
  readonly isPersisted: false; // NO_PERSISTED_AUDIT_SINK
}

export interface RoundingPolicyRef {
  readonly mode: RoundingMode;
  readonly policyDecisionId: 'P6-OD-03' | 'P6-OD-04';
  readonly policyStatus: 'UNRESOLVED_POLICY_REQUIRED';
}

export interface SalesPriceSnapshot {
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly packagingConversionRatio: SerializedRational | null;
  readonly currency: SupportedCostCurrency; // 'PKR' — non-PKR blocked behind P5-OD-13/OD-06
  readonly unitListPricePaisa: PaisaAmount;
  readonly unitNetPricePaisa: PaisaAmount;
  readonly commercialTermSnapshotId: CommercialTermSnapshotId | null;
  readonly priceOverrideApprovalRefId: SalesApprovalRefId | null;
  readonly roundingPolicy: RoundingPolicyRef;
  readonly capturedAtIso: string;
  readonly snapshotPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly immutableAfterCapture: true;
}

export interface SalesDiscountSnapshot {
  readonly discountSnapshotId: SalesDiscountSnapshotId;
  readonly tenantId: TenantId;
  readonly currency: SupportedCostCurrency;
  readonly lineDiscountPaisa: PaisaAmount;
  readonly schemeRefId: string | null;
  readonly stackingRuleStatus: 'UNRESOLVED_POLICY_REQUIRED'; // P6-OD-03
  readonly approvalRefId: SalesApprovalRefId | null;
  readonly capturedAtIso: string;
  readonly immutableAfterCapture: true;
}

export interface SalesTaxSnapshot {
  readonly taxSnapshotId: SalesTaxSnapshotId;
  readonly tenantId: TenantId;
  readonly currency: SupportedCostCurrency;
  readonly taxAmountPaisa: PaisaAmount | null; // null while P6-OD-04 is unresolved
  readonly taxTreatmentStatus: 'UNRESOLVED_POLICY_REQUIRED'; // P6-OD-04
  readonly fbrFilingStatus: 'NOT_APPLICABLE_UNVERIFIED';
  readonly roundingPolicy: RoundingPolicyRef;
  readonly capturedAtIso: string;
  readonly immutableAfterCapture: true;
}

// ---------------------------------------------------------------------------
// 7. Canonical Lifecycle Statuses & Formal Transition Tables
// ---------------------------------------------------------------------------

export type SalesOrderStatus =
  | 'draft'
  | 'booked'
  | 'pending_approval'
  | 'confirmed'
  | 'partially_fulfilled'
  | 'fulfilled'
  | 'cancelled';

export type SaleStatus =
  | 'draft'
  | 'posted'
  | 'partially_returned'
  | 'returned'
  | 'voided';

export type InvoiceStatus =
  | 'draft'
  | 'pending_finalization'
  | 'finalized'
  | 'partially_paid'
  | 'paid'
  | 'credited'
  | 'voided';

export type SalesReturnStatus =
  | 'requested'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'received_pending_inspection'
  | 'completed'
  | 'cancelled';

export type CreditNoteStatus =
  | 'draft'
  | 'pending_approval'
  | 'issued'
  | 'applied'
  | 'voided';

export type PaymentReceiptStatus =
  | 'recorded'
  | 'pending_clearance'
  | 'posted'
  | 'partially_allocated'
  | 'allocated'
  | 'reversed';

export interface LifecycleTransitionRule<TStatus extends string> {
  readonly from: TStatus;
  readonly to: TStatus;
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly requiredPolicyGates: readonly P6OwnerDecisionId[];
  readonly requiredEvidence: readonly string[];
  readonly sideEffects: readonly string[];
  readonly compensationRule: string;
}

export const SALES_ORDER_TERMINAL_STATES: readonly SalesOrderStatus[] = Object.freeze([
  'fulfilled',
  'cancelled',
]);

export const SALES_ORDER_TRANSITIONS: readonly LifecycleTransitionRule<SalesOrderStatus>[] =
  Object.freeze([
    {
      from: 'draft',
      to: 'booked',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_BOOK,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-03', 'P6-OD-09', 'P6-OD-10']),
      requiredEvidence: Object.freeze(['customer_ref', 'warehouse_ref', 'line_items', 'price_snapshot']),
      sideEffects: Object.freeze(['freeze_draft_price_snapshot', 'audit_outbox']),
      compensationRule: 'Cancel order before confirmation; zero stock/AR impact.',
    },
    {
      from: 'booked',
      to: 'pending_approval',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_BOOK,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-03', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['exception_reason', 'price_or_credit_snapshot']),
      sideEffects: Object.freeze(['record_approval_request', 'audit_outbox']),
      compensationRule: 'Cancel order; release no stock (none reserved yet).',
    },
    {
      from: 'booked',
      to: 'confirmed',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CONFIRM,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-02', 'P6-OD-03', 'P6-OD-06', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['customer_active_check', 'credit_exposure_check', 'warehouse_access_grant', 'frozen_price_snapshot']),
      sideEffects: Object.freeze(['create_p35_reservation_if_p1', 'lock_order_snapshot', 'audit_outbox']),
      compensationRule: 'Cancel confirmed order to release unconsumed P3.5 reservations.',
    },
    {
      from: 'pending_approval',
      to: 'confirmed',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CONFIRM,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-02', 'P6-OD-03', 'P6-OD-06', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['approved_exception_ref', 'customer_active_check', 'credit_exposure_check', 'warehouse_access_grant']),
      sideEffects: Object.freeze(['create_p35_reservation_if_p1', 'lock_order_snapshot', 'audit_outbox']),
      compensationRule: 'Cancel confirmed order to release unconsumed P3.5 reservations.',
    },
    {
      from: 'confirmed',
      to: 'partially_fulfilled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.DISPATCH_EXECUTE,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-06', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['fefo_batch_plan', 'reservation_id', 'dispatch_qty_lt_ordered']),
      sideEffects: Object.freeze(['post_p33_stock_issue_atomic', 'consume_p35_reservation_partial', 'create_sale_draft_or_post', 'audit_outbox']),
      compensationRule: 'Dispatched qty remains committed; handle returned goods via SalesReturn.',
    },
    {
      from: 'confirmed',
      to: 'fulfilled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.DISPATCH_EXECUTE,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['fefo_batch_plan', 'reservation_id', 'dispatch_qty_eq_ordered']),
      sideEffects: Object.freeze(['post_p33_stock_issue_atomic', 'consume_p35_reservation_full', 'create_sale_draft_or_post', 'audit_outbox']),
      compensationRule: 'Order is terminal; post-dispatch corrections require SalesReturn + CreditNote.',
    },
    {
      from: 'partially_fulfilled',
      to: 'partially_fulfilled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.DISPATCH_EXECUTE,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-06', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['fefo_batch_plan', 'reservation_id', 'remaining_qty_positive']),
      sideEffects: Object.freeze(['post_p33_stock_issue_atomic', 'consume_p35_reservation_partial', 'audit_outbox']),
      compensationRule: 'Dispatched qty remains committed; handle returned goods via SalesReturn.',
    },
    {
      from: 'partially_fulfilled',
      to: 'fulfilled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.DISPATCH_EXECUTE,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-06', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['fefo_batch_plan', 'reservation_id', 'remaining_qty_zero']),
      sideEffects: Object.freeze(['post_p33_stock_issue_atomic', 'consume_p35_reservation_full', 'audit_outbox']),
      compensationRule: 'Order is terminal; post-dispatch corrections require SalesReturn + CreditNote.',
    },
    {
      from: 'draft',
      to: 'cancelled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
      requiredEvidence: Object.freeze(['cancellation_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; create new order if re-requested.',
    },
    {
      from: 'booked',
      to: 'cancelled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
      requiredEvidence: Object.freeze(['cancellation_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; create new order if re-requested.',
    },
    {
      from: 'pending_approval',
      to: 'cancelled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
      requiredEvidence: Object.freeze(['cancellation_reason']),
      sideEffects: Object.freeze(['close_pending_approval', 'audit_outbox']),
      compensationRule: 'Terminal; create new order if re-requested.',
    },
    {
      from: 'confirmed',
      to: 'cancelled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['cancellation_reason', 'cancellation_approval_ref']),
      sideEffects: Object.freeze(['release_p35_reservation_full', 'audit_outbox']),
      compensationRule: 'Terminal; stock reservation released immediately per P3.5 P5.',
    },
    {
      from: 'partially_fulfilled',
      to: 'cancelled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-06', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['cancellation_reason', 'partial_closure_approval_ref']),
      sideEffects: Object.freeze(['release_p35_reservation_unconsumed_only', 'preserve_dispatched_sales', 'audit_outbox']),
      compensationRule: 'Terminal; already-dispatched qty stays committed and billable.',
    },
  ]);

export const SALE_TERMINAL_STATES: readonly SaleStatus[] = Object.freeze(['returned', 'voided']);

export const SALE_TRANSITIONS: readonly LifecycleTransitionRule<SaleStatus>[] = Object.freeze([
  {
    from: 'draft',
    to: 'posted',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.SALE_POST,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-04', 'P6-OD-08', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['linked_order_or_pos_ref', 'stock_ledger_tx_id', 'frozen_financial_snapshot']),
    sideEffects: Object.freeze(['lock_sale_totals', 'link_invoice_draft', 'audit_outbox']),
    compensationRule: 'Never void/delete once posted; compensate via SalesReturn + CreditNote.',
  },
  {
    from: 'draft',
    to: 'voided',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_CANCEL,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
    requiredEvidence: Object.freeze(['void_reason']),
    sideEffects: Object.freeze(['audit_outbox']),
    compensationRule: 'Terminal; unposted draft only.',
  },
  {
    from: 'posted',
    to: 'partially_returned',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_INSPECT,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['completed_sales_return_id', 'returned_qty_lt_sold']),
    sideEffects: Object.freeze(['update_cumulative_returned_qty', 'audit_outbox']),
    compensationRule: 'Additional returns allowed until returned qty equals sold qty.',
  },
  {
    from: 'posted',
    to: 'returned',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_INSPECT,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['completed_sales_return_id', 'returned_qty_eq_sold']),
    sideEffects: Object.freeze(['update_cumulative_returned_qty', 'audit_outbox']),
    compensationRule: 'Terminal; immutable historical record retained.',
  },
  {
    from: 'partially_returned',
    to: 'partially_returned',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_INSPECT,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['completed_sales_return_id', 'remaining_returnable_positive']),
    sideEffects: Object.freeze(['update_cumulative_returned_qty', 'audit_outbox']),
    compensationRule: 'Cumulative returns must never exceed sold qty.',
  },
  {
    from: 'partially_returned',
    to: 'returned',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_INSPECT,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['completed_sales_return_id', 'remaining_returnable_zero']),
    sideEffects: Object.freeze(['update_cumulative_returned_qty', 'audit_outbox']),
    compensationRule: 'Terminal; immutable historical record retained.',
  },
]);

export const INVOICE_TERMINAL_STATES: readonly InvoiceStatus[] = Object.freeze(['credited', 'voided']);

export const INVOICE_TRANSITIONS: readonly LifecycleTransitionRule<InvoiceStatus>[] = Object.freeze([
  {
    from: 'draft',
    to: 'pending_finalization',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.INVOICE_DRAFT,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-04', 'P6-OD-05', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['posted_sale_id', 'frozen_price_discount_tax_snapshots']),
    sideEffects: Object.freeze(['lock_pending_totals', 'audit_outbox']),
    compensationRule: 'Return to draft or void only before finalization number assignment.',
  },
  {
    from: 'draft',
    to: 'voided',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.INVOICE_VOID_DRAFT,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-05', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['void_reason']),
    sideEffects: Object.freeze(['audit_outbox']),
    compensationRule: 'Terminal; unnumbered draft only.',
  },
  {
    from: 'pending_finalization',
    to: 'draft',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.INVOICE_DRAFT,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
    requiredEvidence: Object.freeze(['revision_reason']),
    sideEffects: Object.freeze(['audit_outbox']),
    compensationRule: 'No document number was assigned; safe to revise.',
  },
  {
    from: 'pending_finalization',
    to: 'finalized',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.INVOICE_FINALIZE,
    requiresSegregationOfDuties: true,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-04', 'P6-OD-05', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['sequence_series_id', 'fiscal_period_key', 'tax_snapshot_id']),
    sideEffects: Object.freeze(['assign_unique_invoice_number', 'freeze_invoice_immutable', 'post_ar_debit_ledger_entry', 'audit_outbox']),
    compensationRule: 'Finalized invoices are NEVER edited, voided, or deleted; adjust via CreditNote.',
  },
  {
    from: 'finalized',
    to: 'partially_paid',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_ALLOCATE,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-08', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['posted_payment_allocation_id', 'open_balance_positive']),
    sideEffects: Object.freeze(['update_derived_open_balance', 'audit_outbox']),
    compensationRule: 'Payment reversal re-opens balance via compensating AR debit entry.',
  },
  {
    from: 'finalized',
    to: 'paid',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_ALLOCATE,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-08', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['posted_payment_allocation_id', 'open_balance_zero']),
    sideEffects: Object.freeze(['update_derived_open_balance', 'audit_outbox']),
    compensationRule: 'Payment reversal re-opens balance; post-payment returns use CreditNote.',
  },
  {
    from: 'finalized',
    to: 'credited',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPLY,
    requiresSegregationOfDuties: true,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['applied_credit_note_id', 'full_credit_coverage']),
    sideEffects: Object.freeze(['post_ar_credit_ledger_entry', 'audit_outbox']),
    compensationRule: 'Terminal; immutable audit trail preserved.',
  },
  {
    from: 'partially_paid',
    to: 'partially_paid',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_ALLOCATE,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-08', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['posted_payment_allocation_id', 'open_balance_positive']),
    sideEffects: Object.freeze(['update_derived_open_balance', 'audit_outbox']),
    compensationRule: 'Payment reversal re-opens balance via compensating AR debit entry.',
  },
  {
    from: 'partially_paid',
    to: 'paid',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_ALLOCATE,
    requiresSegregationOfDuties: false,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-08', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['posted_payment_allocation_id', 'open_balance_zero']),
    sideEffects: Object.freeze(['update_derived_open_balance', 'audit_outbox']),
    compensationRule: 'Payment reversal re-opens balance via compensating AR debit entry.',
  },
  {
    from: 'partially_paid',
    to: 'credited',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPLY,
    requiresSegregationOfDuties: true,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['applied_credit_note_id', 'remaining_balance_cleared']),
    sideEffects: Object.freeze(['post_ar_credit_ledger_entry', 'audit_outbox']),
    compensationRule: 'Terminal; excess payment handled as unallocated customer credit.',
  },
  {
    from: 'paid',
    to: 'credited',
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPLY,
    requiresSegregationOfDuties: true,
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
    requiredEvidence: Object.freeze(['applied_credit_note_id', 'full_credit_coverage']),
    sideEffects: Object.freeze(['post_ar_credit_ledger_entry', 'audit_outbox']),
    compensationRule: 'Terminal; refund/credit balance handled via explicit CustomerLedgerEntry.',
  },
]);

export const SALES_RETURN_TERMINAL_STATES: readonly SalesReturnStatus[] = Object.freeze([
  'rejected',
  'completed',
  'cancelled',
]);

export const SALES_RETURN_TRANSITIONS: readonly LifecycleTransitionRule<SalesReturnStatus>[] =
  Object.freeze([
    {
      from: 'requested',
      to: 'pending_approval',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_REQUEST,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['source_sale_or_invoice_id', 'return_reason', 'line_quantities']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Cancel before physical receipt.',
    },
    {
      from: 'requested',
      to: 'cancelled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_REQUEST,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
      requiredEvidence: Object.freeze(['cancellation_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; zero stock/financial impact.',
    },
    {
      from: 'pending_approval',
      to: 'approved',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_APPROVE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['return_approval_ref', 'window_policy_check']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Cancel before receipt if goods are not returned.',
    },
    {
      from: 'pending_approval',
      to: 'rejected',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_APPROVE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['rejection_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; zero stock/financial impact.',
    },
    {
      from: 'pending_approval',
      to: 'cancelled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_REQUEST,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
      requiredEvidence: Object.freeze(['cancellation_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; zero stock/financial impact.',
    },
    {
      from: 'approved',
      to: 'received_pending_inspection',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_INSPECT,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['warehouse_access_grant', 'received_quantities', 'batch_ids']),
      sideEffects: Object.freeze(['record_physical_receipt_quarantine_staging', 'audit_outbox']),
      compensationRule: 'Do not release to sellable stock until inspection disposition completes.',
    },
    {
      from: 'approved',
      to: 'cancelled',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_APPROVE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['cancellation_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; zero stock/financial impact.',
    },
    {
      from: 'received_pending_inspection',
      to: 'completed',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.RETURN_RECEIVE_INSPECT,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['inspection_disposition_per_line', 'p33_stock_tx_id', 'credit_note_draft_ref']),
      sideEffects: Object.freeze(['post_p33_return_movements_by_bucket', 'create_credit_note_draft', 'update_sale_return_status', 'audit_outbox']),
      compensationRule: 'Terminal; immutable return & stock history preserved.',
    },
  ]);

export const CREDIT_NOTE_TERMINAL_STATES: readonly CreditNoteStatus[] = Object.freeze([
  'applied',
  'voided',
]);

export const CREDIT_NOTE_TRANSITIONS: readonly LifecycleTransitionRule<CreditNoteStatus>[] =
  Object.freeze([
    {
      from: 'draft',
      to: 'pending_approval',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_DRAFT,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-04', 'P6-OD-05', 'P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['source_invoice_id', 'sales_return_id_or_reason', 'frozen_tax_snapshot']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Void before issuance if created in error.',
    },
    {
      from: 'draft',
      to: 'voided',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_DRAFT,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
      requiredEvidence: Object.freeze(['void_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; unissued draft only.',
    },
    {
      from: 'pending_approval',
      to: 'draft',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPROVE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
      requiredEvidence: Object.freeze(['revision_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Unnumbered draft safe to revise.',
    },
    {
      from: 'pending_approval',
      to: 'issued',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPROVE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-04', 'P6-OD-05', 'P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['credit_note_approval_ref', 'sequence_series_id', 'fiscal_period_key']),
      sideEffects: Object.freeze(['assign_unique_credit_note_number', 'freeze_credit_note_immutable', 'audit_outbox']),
      compensationRule: 'Issued credit notes are NEVER deleted/voided; offset via debit adjustment.',
    },
    {
      from: 'pending_approval',
      to: 'voided',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPROVE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-09']),
      requiredEvidence: Object.freeze(['void_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; unissued only.',
    },
    {
      from: 'issued',
      to: 'applied',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.CREDIT_NOTE_APPLY,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-07', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['target_invoice_id', 'credit_note_balance_match']),
      sideEffects: Object.freeze(['post_ar_credit_ledger_entry', 'update_invoice_status', 'audit_outbox']),
      compensationRule: 'Terminal; compensating ledger adjustment required to undo.',
    },
  ]);

export const PAYMENT_RECEIPT_TERMINAL_STATES: readonly PaymentReceiptStatus[] = Object.freeze([
  'reversed',
]);

export const PAYMENT_RECEIPT_TRANSITIONS: readonly LifecycleTransitionRule<PaymentReceiptStatus>[] =
  Object.freeze([
    {
      from: 'recorded',
      to: 'pending_clearance',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_RECORD,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['instrument_reference', 'cheque_or_bank_ref']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Mark reversed if instrument bounces/fails clearance.',
    },
    {
      from: 'recorded',
      to: 'posted',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_POST,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['verified_cash_or_transfer_ref']),
      sideEffects: Object.freeze(['post_ar_credit_unallocated_entry', 'audit_outbox']),
      compensationRule: 'Undo strictly via compensating reversal entry.',
    },
    {
      from: 'pending_clearance',
      to: 'posted',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_POST,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['bank_clearance_confirmation']),
      sideEffects: Object.freeze(['post_ar_credit_unallocated_entry', 'audit_outbox']),
      compensationRule: 'Undo strictly via compensating reversal entry.',
    },
    {
      from: 'pending_clearance',
      to: 'reversed',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_REVERSE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['dishonor_or_rejection_ref', 'reversal_reason']),
      sideEffects: Object.freeze(['audit_outbox']),
      compensationRule: 'Terminal; record new receipt if re-presented.',
    },
    {
      from: 'posted',
      to: 'partially_allocated',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_ALLOCATE,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['target_invoice_allocations', 'sum_lt_receipt_amount']),
      sideEffects: Object.freeze(['create_payment_allocation_rows', 'update_invoice_open_balance', 'audit_outbox']),
      compensationRule: 'Reversal re-opens affected invoice balances via compensating AR debits.',
    },
    {
      from: 'posted',
      to: 'allocated',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_ALLOCATE,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['target_invoice_allocations', 'sum_eq_receipt_amount']),
      sideEffects: Object.freeze(['create_payment_allocation_rows', 'update_invoice_open_balance', 'audit_outbox']),
      compensationRule: 'Reversal re-opens affected invoice balances via compensating AR debits.',
    },
    {
      from: 'posted',
      to: 'reversed',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_REVERSE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['reversal_approval_ref', 'reversal_reason']),
      sideEffects: Object.freeze(['post_ar_debit_reversal_entry', 'audit_outbox']),
      compensationRule: 'Terminal; immutable receipt history preserved.',
    },
    {
      from: 'partially_allocated',
      to: 'partially_allocated',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_ALLOCATE,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['target_invoice_allocations', 'unallocated_remaining_positive']),
      sideEffects: Object.freeze(['create_payment_allocation_rows', 'update_invoice_open_balance', 'audit_outbox']),
      compensationRule: 'Reversal re-opens affected invoice balances via compensating AR debits.',
    },
    {
      from: 'partially_allocated',
      to: 'allocated',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_ALLOCATE,
      requiresSegregationOfDuties: false,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['target_invoice_allocations', 'unallocated_remaining_zero']),
      sideEffects: Object.freeze(['create_payment_allocation_rows', 'update_invoice_open_balance', 'audit_outbox']),
      compensationRule: 'Reversal re-opens affected invoice balances via compensating AR debits.',
    },
    {
      from: 'partially_allocated',
      to: 'reversed',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_REVERSE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['reversal_approval_ref', 'reversal_reason']),
      sideEffects: Object.freeze(['reverse_payment_allocations', 'post_ar_debit_reversal_entry', 'reopen_invoices', 'audit_outbox']),
      compensationRule: 'Terminal; immutable receipt history preserved.',
    },
    {
      from: 'allocated',
      to: 'reversed',
      requiredPermission: SALES_PROVISIONAL_PERMISSIONS.PAYMENT_REVERSE,
      requiresSegregationOfDuties: true,
      requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-02', 'P6-OD-08', 'P6-OD-09']),
      requiredEvidence: Object.freeze(['reversal_approval_ref', 'reversal_reason']),
      sideEffects: Object.freeze(['reverse_payment_allocations', 'post_ar_debit_reversal_entry', 'reopen_invoices', 'audit_outbox']),
      compensationRule: 'Terminal; immutable receipt history preserved.',
    },
  ]);

// ---------------------------------------------------------------------------
// 8. Canonical Logical Entities (P6.02 — Pure Contracts, Zero DB/ORM)
// ---------------------------------------------------------------------------

/**
 * 1. SalesOrder — P6 Sales Authority.
 * Reuses P3.5 `OrderReferenceId` as `salesOrderId` (zero competing order ID).
 * Uniqueness target: `(tenantId, salesOrderId)` and `(tenantId, idempotencyKey)`.
 */
export interface SalesOrderRecord {
  readonly salesOrderId: SalesOrderId;
  readonly tenantId: TenantId;
  readonly orderNumber: string | null;
  readonly channel: 'field_booking' | 'pos' | 'office_entry' | 'offline_queued';
  // Canonical P5 customer references (never duplicated customer profile fields)
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly customerLifecycleSnapshot: CustomerLifecycleStatus;
  readonly partyLifecycleSnapshot: PartyLifecycleStatus;
  readonly deliveryOutletId: OutletId | null;
  // Canonical P3.6 warehouse reference
  readonly fulfilmentWarehouseId: WarehouseId;
  readonly warehouseAccessGrantRef: WarehouseAccessGrant | null;
  // Lifecycle & concurrency control
  readonly status: SalesOrderStatus;
  readonly version: number;
  readonly currency: SupportedCostCurrency;
  // Derived summary totals in exact BigInt paisa (recomputed from lines; never float)
  readonly grossSubtotalPaisa: PaisaAmount;
  readonly totalDiscountPaisa: PaisaAmount;
  readonly netBeforeTaxPaisa: PaisaAmount;
  readonly totalTaxPaisa: PaisaAmount | null; // null while P6-OD-04 unresolved
  readonly grandTotalPaisa: PaisaAmount | null; // null while P6-OD-04 unresolved if tax required
  readonly lines: readonly SalesOrderLineRecord[];
  // Approval, idempotency & audit references
  readonly creditCheckStatus: 'NOT_CHECKED' | 'UNRESOLVED_POLICY_REQUIRED' | 'APPROVED_SNAPSHOT';
  readonly approvalRefs: readonly SalesApprovalEvidenceRef[];
  readonly idempotency: SalesIdempotencyEnvelope;
  readonly auditRef: SalesAuditOutboxRef;
  readonly provenance: PartyProvenanceRecord;
  readonly createdByActorId: ActorId;
  readonly createdAtIso: string;
  readonly updatedByActorId: ActorId;
  readonly updatedAtIso: string;
  readonly confirmedAtIso: string | null;
}

/**
 * 2. SalesOrderLine — Owned by SalesOrder.
 * Uniqueness target: `(tenantId, salesOrderId, salesOrderLineId)`.
 */
export interface SalesOrderLineRecord {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly salesOrderId: SalesOrderId;
  readonly tenantId: TenantId;
  readonly lineNumber: number;
  // Canonical Catalogue references
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly orderedPackagingId: PackagingId | null;
  // Exact BigInt fixed-point quantities (QUANTITY_SCALE = 1000)
  readonly orderedQty: ScaledQuantity;
  readonly reservedQty: ScaledQuantity;
  readonly dispatchedQty: ScaledQuantity;
  readonly cancelledQty: ScaledQuantity;
  // Canonical P3.5 reservation link (never duplicates stock balances)
  readonly reservationId: ReservationId | null;
  readonly reservationStatusSnapshot: ReservationStatus | null;
  // Immutable commercial snapshots
  readonly priceSnapshot: SalesPriceSnapshot;
  readonly discountSnapshot: SalesDiscountSnapshot;
  readonly taxSnapshot: SalesTaxSnapshot;
  // Line totals in exact BigInt paisa
  readonly lineGrossPaisa: PaisaAmount;
  readonly lineNetBeforeTaxPaisa: PaisaAmount;
  readonly lineTotalPaisa: PaisaAmount | null; // null if taxSnapshot.taxAmountPaisa is null
}

/**
 * 3. Sale — P6 Billing Authority (distinct from order booking & confirmation).
 * Uniqueness target: `(tenantId, saleId)`.
 */
export interface SaleRecord {
  readonly saleId: SaleId;
  readonly tenantId: TenantId;
  readonly sourceOrderId: SalesOrderId | null; // null allowed for direct POS only after P6-OD-08
  readonly saleChannel: 'order_fulfilment' | 'pos_direct';
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly warehouseId: WarehouseId;
  readonly status: SaleStatus;
  readonly version: number;
  readonly currency: SupportedCostCurrency;
  readonly netBeforeTaxPaisa: PaisaAmount;
  readonly totalTaxPaisa: PaisaAmount | null;
  readonly totalAmountPaisa: PaisaAmount | null;
  readonly stockLedgerTransactionIds: readonly InventoryTransactionId[];
  readonly lines: readonly SaleLineRecord[];
  readonly idempotency: SalesIdempotencyEnvelope;
  readonly auditRef: SalesAuditOutboxRef;
  readonly postedByActorId: ActorId | null;
  readonly postedAtIso: string | null;
}

export interface SaleLineRecord {
  readonly saleLineId: SaleLineId;
  readonly saleId: SaleId;
  readonly tenantId: TenantId;
  readonly sourceOrderLineId: SalesOrderLineId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly soldQty: ScaledQuantity;
  readonly returnedQty: ScaledQuantity;
  readonly stockMovementIds: readonly StockMovementId[];
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly discountSnapshotId: SalesDiscountSnapshotId;
  readonly taxSnapshotId: SalesTaxSnapshotId;
  readonly lineNetBeforeTaxPaisa: PaisaAmount;
  readonly lineTotalPaisa: PaisaAmount | null;
}

/**
 * 4. Invoice — P6 Billing Authority (immutable once `finalized`).
 * Uniqueness target: `(tenantId, invoiceId)` and `(tenantId, sequenceSeriesId, fiscalPeriodKey, invoiceNumber)`.
 */
export interface InvoiceRecord {
  readonly invoiceId: InvoiceId;
  readonly tenantId: TenantId;
  readonly saleId: SaleId;
  readonly sourceOrderId: SalesOrderId | null;
  readonly sequenceSeriesId: InvoiceSequenceSeriesId | null;
  readonly fiscalPeriodKey: string | null;
  readonly invoiceNumber: string | null; // null until finalized under P6-OD-05
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly billingOutletId: OutletId | null;
  readonly status: InvoiceStatus;
  readonly version: number;
  readonly currency: SupportedCostCurrency;
  readonly grossSubtotalPaisa: PaisaAmount;
  readonly totalDiscountPaisa: PaisaAmount;
  readonly netBeforeTaxPaisa: PaisaAmount;
  readonly totalTaxPaisa: PaisaAmount | null;
  readonly totalInvoicePaisa: PaisaAmount | null;
  /** Projection only — authoritative AR balance is derived from immutable CustomerLedgerEntry rows. */
  readonly derivedOpenBalancePaisa: PaisaAmount | null;
  readonly lines: readonly InvoiceLineRecord[];
  readonly dueDateIso: string | null;
  readonly taxComplianceStatus: 'UNRESOLVED_POLICY_REQUIRED'; // P6-OD-04
  readonly approvalRefs: readonly SalesApprovalEvidenceRef[];
  readonly idempotency: SalesIdempotencyEnvelope;
  readonly auditRef: SalesAuditOutboxRef;
  readonly finalizedByActorId: ActorId | null;
  readonly finalizedAtIso: string | null;
  readonly isSnapshotImmutable: boolean; // true once status >= 'finalized'
}

export interface InvoiceLineRecord {
  readonly invoiceLineId: InvoiceLineId;
  readonly invoiceId: InvoiceId;
  readonly tenantId: TenantId;
  readonly saleLineId: SaleLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly invoicedQty: ScaledQuantity;
  readonly priceSnapshot: SalesPriceSnapshot;
  readonly discountSnapshot: SalesDiscountSnapshot;
  readonly taxSnapshot: SalesTaxSnapshot;
  readonly lineNetBeforeTaxPaisa: PaisaAmount;
  readonly lineTotalPaisa: PaisaAmount | null;
}

/**
 * 5. SalesReturn — P6 Returns Authority.
 * Never mutates finalized invoices or past stock movements directly.
 * Uniqueness target: `(tenantId, salesReturnId)`.
 */
export type ReturnStockDisposition = 'resalable' | 'quarantine' | 'damaged' | 'expired_excluded';

export interface SalesReturnRecord {
  readonly salesReturnId: SalesReturnId;
  readonly tenantId: TenantId;
  readonly sourceSaleId: SaleId;
  readonly sourceInvoiceId: InvoiceId | null;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly receivingWarehouseId: WarehouseId;
  readonly status: SalesReturnStatus;
  readonly version: number;
  readonly reasonCode: string;
  readonly returnWindowPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED'; // P6-OD-07
  readonly lines: readonly SalesReturnLineRecord[];
  readonly linkedStockLedgerTxIds: readonly InventoryTransactionId[];
  readonly linkedCreditNoteId: CreditNoteId | null;
  readonly approvalRefs: readonly SalesApprovalEvidenceRef[];
  readonly idempotency: SalesIdempotencyEnvelope;
  readonly auditRef: SalesAuditOutboxRef;
  readonly requestedByActorId: ActorId;
  readonly requestedAtIso: string;
  readonly completedAtIso: string | null;
}

export interface SalesReturnLineRecord {
  readonly salesReturnLineId: SalesReturnLineId;
  readonly salesReturnId: SalesReturnId;
  readonly tenantId: TenantId;
  readonly sourceSaleLineId: SaleLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  readonly requestedReturnQty: ScaledQuantity;
  readonly receivedReturnQty: ScaledQuantity;
  readonly disposition: ReturnStockDisposition | null;
  readonly stockMovementIds: readonly StockMovementId[];
}

/**
 * 6. CreditNote — P6 Billing Authority (immutable once `issued`).
 * Uniqueness target: `(tenantId, creditNoteId)` and `(tenantId, sequenceSeriesId, fiscalPeriodKey, creditNoteNumber)`.
 */
export interface CreditNoteRecord {
  readonly creditNoteId: CreditNoteId;
  readonly tenantId: TenantId;
  readonly sequenceSeriesId: InvoiceSequenceSeriesId | null;
  readonly fiscalPeriodKey: string | null;
  readonly creditNoteNumber: string | null;
  readonly targetInvoiceId: InvoiceId;
  readonly sourceSalesReturnId: SalesReturnId | null;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly status: CreditNoteStatus;
  readonly version: number;
  readonly currency: SupportedCostCurrency;
  readonly netCreditBeforeTaxPaisa: PaisaAmount;
  readonly taxCreditPaisa: PaisaAmount | null;
  readonly totalCreditPaisa: PaisaAmount | null;
  readonly lines: readonly CreditNoteLineRecord[];
  readonly approvalRefs: readonly SalesApprovalEvidenceRef[];
  readonly idempotency: SalesIdempotencyEnvelope;
  readonly auditRef: SalesAuditOutboxRef;
  readonly issuedByActorId: ActorId | null;
  readonly issuedAtIso: string | null;
  readonly isSnapshotImmutable: boolean; // true once status >= 'issued'
}

export interface CreditNoteLineRecord {
  readonly creditNoteLineId: CreditNoteLineId;
  readonly creditNoteId: CreditNoteId;
  readonly tenantId: TenantId;
  readonly sourceInvoiceLineId: InvoiceLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly creditedQty: ScaledQuantity;
  readonly originalPriceSnapshotId: SalesPriceSnapshotId;
  readonly originalTaxSnapshotId: SalesTaxSnapshotId;
  readonly lineNetCreditPaisa: PaisaAmount;
  readonly lineTotalCreditPaisa: PaisaAmount | null;
}

/**
 * 7. PaymentReceipt & PaymentAllocation — P6 Payments Authority.
 * Never deletes posted receipts; corrections occur only via compensating reversal.
 * Uniqueness target: `(tenantId, paymentReceiptId)` and `(tenantId, idempotencyKey)`.
 */
export type PaymentMethod = 'cash' | 'bank_transfer' | 'cheque' | 'digital_wallet' | 'other_unverified';

export interface PaymentReceiptRecord {
  readonly paymentReceiptId: PaymentReceiptId;
  readonly tenantId: TenantId;
  readonly receiptNumber: string | null;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly paymentMethod: PaymentMethod;
  readonly instrumentRef: string | null;
  readonly status: PaymentReceiptStatus;
  readonly version: number;
  readonly currency: SupportedCostCurrency;
  readonly receivedAmountPaisa: PaisaAmount;
  readonly allocatedAmountPaisa: PaisaAmount;
  readonly unallocatedAmountPaisa: PaisaAmount;
  readonly allocations: readonly PaymentAllocationRecord[];
  readonly reversalOfReceiptId: PaymentReceiptId | null;
  readonly approvalRefs: readonly SalesApprovalEvidenceRef[];
  readonly idempotency: SalesIdempotencyEnvelope;
  readonly auditRef: SalesAuditOutboxRef;
  readonly recordedByActorId: ActorId;
  readonly recordedAtIso: string;
  readonly postedAtIso: string | null;
}

export interface PaymentAllocationRecord {
  readonly paymentAllocationId: PaymentAllocationId;
  readonly paymentReceiptId: PaymentReceiptId;
  readonly tenantId: TenantId;
  readonly invoiceId: InvoiceId;
  readonly allocatedAmountPaisa: PaisaAmount;
  readonly allocatedAtIso: string;
  readonly allocatedByActorId: ActorId;
  readonly isReversed: boolean;
}

/**
 * 8. CustomerLedgerEntry (Khata / AR) — P6 Credit/Khata Authority.
 * Append-only, immutable double-entry-ready subledger row.
 * NEVER edited or deleted in place; corrections append a compensating entry.
 * Uniqueness target: `(tenantId, entryId)` and monotonic `(tenantId, customerRelationshipId, sequence)`.
 */
export type CustomerLedgerEntryType =
  | 'invoice_debit'
  | 'credit_note_credit'
  | 'payment_credit'
  | 'payment_reversal_debit'
  | 'opening_balance_debit'
  | 'opening_balance_credit'
  | 'manual_adjustment_debit'
  | 'manual_adjustment_credit';

export type CustomerLedgerSourceDocType =
  | 'invoice'
  | 'credit_note'
  | 'payment_receipt'
  | 'payment_reversal'
  | 'opening_balance'
  | 'approved_adjustment';

export interface CustomerLedgerEntryRecord {
  readonly entryId: CustomerLedgerEntryId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly sequence: bigint; // monotonic per (tenantId, customerRelationshipId)
  readonly entryType: CustomerLedgerEntryType;
  readonly direction: 'debit' | 'credit';
  readonly currency: SupportedCostCurrency;
  readonly amountPaisa: PaisaAmount; // strictly positive magnitude in BigInt paisa
  readonly sourceDocType: CustomerLedgerSourceDocType;
  readonly sourceDocId: string;
  readonly reversalOfEntryId: CustomerLedgerEntryId | null;
  readonly policyGateDecisionId: 'P6-OD-02' | 'P6-OD-05' | 'P6-OD-08';
  readonly approvalRefId: SalesApprovalRefId | null;
  readonly idempotencyKey: string;
  readonly auditRef: SalesAuditOutboxRef;
  readonly postedByActorId: ActorId;
  readonly postedAtIso: string;
  readonly isImmutableAppendOnly: true;
}

// ---------------------------------------------------------------------------
// 9. Transaction-Boundary Specifications (Logical Target Architecture Only)
// ---------------------------------------------------------------------------

export type P6TransactionBoundaryId =
  | 'TX_ORDER_CONFIRMATION'
  | 'TX_DISPATCH_AND_STOCK_CONSUMPTION'
  | 'TX_INVOICE_AND_RECEIVABLE_POSTING';

export interface TransactionBoundarySpec {
  readonly boundaryId: P6TransactionBoundaryId;
  readonly targetInfrastructure: 'SINGLE_POSTGRESQL_ACID_TX_REQUIRED';
  readonly currentRepoStatus: 'NOT_IMPLEMENTED_BLOCKED_BY_RC_DB_01_AND_RC_IDEM_01';
  readonly lockOrder: readonly string[];
  readonly orderedSteps: readonly string[];
  readonly failureRollbackRule: string;
  readonly replayAndCrashRecovery: string;
  readonly requiredPolicyGates: readonly P6OwnerDecisionId[];
}

export const P6_TRANSACTION_BOUNDARIES: readonly TransactionBoundarySpec[] = Object.freeze([
  {
    boundaryId: 'TX_ORDER_CONFIRMATION',
    targetInfrastructure: 'SINGLE_POSTGRESQL_ACID_TX_REQUIRED',
    currentRepoStatus: 'NOT_IMPLEMENTED_BLOCKED_BY_RC_DB_01_AND_RC_IDEM_01',
    lockOrder: Object.freeze([
      '1. idempotency_keys (tenantId, idempotencyKey)',
      '2. customer_relationship / credit_exposure_lock (tenantId, customerRelationshipId)',
      '3. sales_order (tenantId, salesOrderId)',
      '4. product / batch stock locks sorted ascending by (tenantId, warehouseId, productId, batchId)',
      '5. inventory_reservations (tenantId, reservationId)',
    ]),
    orderedSteps: Object.freeze([
      'Verify server-derived AuthPrincipal, tenant match, RBAC permission, NO_AI, and WarehouseAccessGrant.',
      'Check durable idempotency table: exact replay returns stored outcome; payload hash mismatch fails 409.',
      'Lock and validate SalesOrder status (booked | pending_approval) and optimistic version.',
      'Verify Party not on restricted_hold and CustomerLifecycleStatus === active.',
      'Verify credit exposure under P6-OD-02 (or require approved credit_limit_override ref; fail closed if unresolved).',
      'Verify frozen price/discount/tax snapshots and any required override approvals (SoD enforced).',
      'Evaluate P6-OD-01 stock/reservation policy (P3.5 P1=CONFIRMED_ONLY) and atomically create reservation(s) with FEFO batch eligibility.',
      'Transition SalesOrder -> confirmed, increment version, persist immutable audit row and transactional outbox event.',
      'COMMIT atomically (or roll back every lock and mutation on any failure).',
    ]),
    failureRollbackRule: 'Any step failure rolls back the entire transaction; zero partial reservations, order status changes, or outbox rows committed.',
    replayAndCrashRecovery: 'Client retry with identical (tenantId, idempotencyKey) and requestHash returns committed outcome; crash before COMMIT leaves zero side effects.',
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-02', 'P6-OD-03', 'P6-OD-06', 'P6-OD-09']),
  },
  {
    boundaryId: 'TX_DISPATCH_AND_STOCK_CONSUMPTION',
    targetInfrastructure: 'SINGLE_POSTGRESQL_ACID_TX_REQUIRED',
    currentRepoStatus: 'NOT_IMPLEMENTED_BLOCKED_BY_RC_DB_01_AND_RC_IDEM_01',
    lockOrder: Object.freeze([
      '1. idempotency_keys (tenantId, idempotencyKey)',
      '2. sales_order (tenantId, salesOrderId)',
      '3. product / batch stock locks sorted ascending by (tenantId, warehouseId, productId, batchId)',
      '4. inventory_reservations (tenantId, reservationId)',
    ]),
    orderedSteps: Object.freeze([
      'Verify server-derived AuthPrincipal, tenant match, RBAC DISPATCH_EXECUTE, NO_AI, and WarehouseAccessGrant.',
      'Check durable idempotency table (replay/conflict protection).',
      'Lock SalesOrder (confirmed | partially_fulfilled) and verify optimistic version + remaining dispatchable qty.',
      'Lock stock and reservation rows in canonical ascending key order to prevent deadlocks.',
      'Re-verify FEFO batch eligibility, expiry boundary (P3.5 P7), non-negative balance, and projection freshness.',
      'Post authoritative P3.3 StockLedger issue movement(s) inside the same ACID transaction.',
      'Transition P3.5 reservation -> partially_consumed | consumed matching exact dispatched batch legs.',
      'Update SalesOrderLine dispatchedQty, SalesOrder status (partially_fulfilled | fulfilled), create Sale draft/posted link.',
      'Write durable audit row and transactional outbox event; COMMIT atomically.',
    ]),
    failureRollbackRule: 'No stock movement without matching reservation consumption and order fulfilment update; full rollback on error.',
    replayAndCrashRecovery: 'Derived ledger idempotency key + durable idempotency row guarantee single stock deduction even after timeout/crash.',
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-01', 'P6-OD-06', 'P6-OD-09']),
  },
  {
    boundaryId: 'TX_INVOICE_AND_RECEIVABLE_POSTING',
    targetInfrastructure: 'SINGLE_POSTGRESQL_ACID_TX_REQUIRED',
    currentRepoStatus: 'NOT_IMPLEMENTED_BLOCKED_BY_RC_DB_01_AND_RC_IDEM_01',
    lockOrder: Object.freeze([
      '1. idempotency_keys (tenantId, idempotencyKey)',
      '2. invoice_sequence_series (tenantId, sequenceSeriesId, fiscalPeriodKey)',
      '3. customer_relationship / ar_sequence_lock (tenantId, customerRelationshipId)',
      '4. invoice (tenantId, invoiceId)',
    ]),
    orderedSteps: Object.freeze([
      'Verify server-derived AuthPrincipal, tenant match, RBAC INVOICE_FINALIZE + SoD, NO_AI.',
      'Check durable idempotency table (replay/conflict protection).',
      'Lock Invoice (pending_finalization) and verify optimistic version + linked posted Sale.',
      'Enforce P6-OD-04 (tax/GST/FBR snapshot) and P6-OD-05 (numbering series + fiscal period).',
      'Acquire next unique monotonic invoice number inside the same transaction (UNIQUE index guard).',
      'Freeze Invoice snapshots (isSnapshotImmutable = true) and transition status -> finalized.',
      'Append immutable CustomerLedgerEntry (invoice_debit) with exact BigInt paisa total matching Invoice total.',
      'Apply optional atomic payment allocation only if posted receipt exists in the same transaction (P6-OD-08).',
      'Write durable audit row and transactional outbox event; COMMIT atomically.',
    ]),
    failureRollbackRule: 'Any numbering, tax-gate, or AR-ledger failure rolls back invoice finalization completely; finalized invoices are never edited in place.',
    replayAndCrashRecovery: 'Unique constraint on (tenantId, sequenceSeriesId, fiscalPeriodKey, invoiceNumber) + idempotency key prevent duplicate invoices/AR debits.',
    requiredPolicyGates: Object.freeze<readonly P6OwnerDecisionId[]>(['P6-OD-04', 'P6-OD-05', 'P6-OD-08', 'P6-OD-09']),
  },
]);
