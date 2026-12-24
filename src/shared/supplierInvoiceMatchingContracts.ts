/**
 * DISTROVA — P4.11: Pure, Deterministic Supplier Invoice Contracts &
 * Three-Way Matching (`PO <-> GRN Acceptance <-> Supplier Invoice`).
 *
 * Schema Version: `p4.11.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `ProductId`, `SupplierId` (`./catalogue.ts`)
 * - `UnitId` (`./catalogueTaxonomy.ts`)
 * - `PaisaAmount`, `RoundingMode` (`./money.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `NeutralExactDecimalRate`, `SupportedCostCurrency`
 *   (`./costEvidenceContracts.ts`)
 * - `UnresolvedOwnerDecision` (`./costingPolicyArchitecture.ts`)
 * - `SupplierInvoiceId`, `SupplierInvoiceLineId`, `CreditNoteId`,
 *   `PurchaseOrderId`, `PurchaseOrderRevisionId`, `PurchaseOrderLineId`,
 *   `GoodsReceiptId`, `GoodsReceiptLineId`, `AcceptanceDecisionId`,
 *   `ApprovalId`, `TaxLineEvidence`, `FreightChargeEvidence`,
 *   `ThreeWayMatchTolerancePolicy`, `PROCUREMENT_INHERITED_OWNER_DECISIONS`
 *   (`./procurementContracts.ts`)
 * - `SuppliedEvidenceProvenance` (`./supplierIdentityContracts.ts`)
 * - `TenantId`, `ActorId` (`./security.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.11):
 * - Pure contracts, deterministic three-way matching & discrepancy classification ONLY.
 * - Supplier declarations are untrusted evidence, NEVER independently verified facts.
 * - Matching outcome != invoice approval != financial recognition != AP != payment.
 * - ZERO database, SQL, ORM, persistence, global duplicate authority, tax engine,
 *   GL/AP, cost-layer mutation, inventory posting, UI, or API.
 * - ZERO invented tolerances, rounding rules, tax rates, or accounting policies.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - `OD-01`–`OD-10` remain `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`.
 */

import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import type {
  NeutralExactDecimalRate,
  SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type { PaisaAmount, RoundingMode } from './money.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type AcceptanceDecisionId,
  type ApprovalId,
  type CreditNoteId,
  type FreightChargeEvidence,
  type GoodsReceiptId,
  type GoodsReceiptLineId,
  type PurchaseOrderId,
  type PurchaseOrderLineId,
  type PurchaseOrderRevisionId,
  type SupplierInvoiceId,
  type SupplierInvoiceLineId,
  type TaxLineEvidence,
  type ThreeWayMatchTolerancePolicy,
} from './procurementContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, TenantId } from './security.ts';
import type { SuppliedEvidenceProvenance } from './supplierIdentityContracts.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const INVOICE_MATCH_CONTRACT_VERSION = 'p4.11.v1' as const;
export const MAX_INVOICE_COLLECTION_SIZE = 500 as const;

export interface InvoiceMatchNonClaims {
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isGloballyAuthoritativeDuplicateCheck: false;
  readonly isPersistentIdempotencyBacked: false;
  readonly isConcurrencySafe: false;
  readonly isAuthorizationEnforced: false;
  readonly isInvoiceApproved: false;
  readonly isDiscrepancyAutoSettled: false;
  readonly isFinancialRecognition: false;
  readonly isAccountsPayablePosted: false;
  readonly isGeneralLedgerPosted: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isLegalTaxComplianceCertified: false;
  readonly isSupplierPaymentAuthorized: false;
  readonly isCostLayerMutated: false;
  readonly isInventoryPosted: false;
  readonly invokesStockLedgerService: false;
  readonly isSupplierDeclarationVerified: false;
  readonly isAuditSinkPersisted: false;
  readonly warehousePostingEnabled: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const INVOICE_MATCH_NON_CLAIMS: InvoiceMatchNonClaims = Object.freeze({
  isPersisted: false,
  isDatabaseUnique: false,
  isGloballyAuthoritativeDuplicateCheck: false,
  isPersistentIdempotencyBacked: false,
  isConcurrencySafe: false,
  isAuthorizationEnforced: false,
  isInvoiceApproved: false,
  isDiscrepancyAutoSettled: false,
  isFinancialRecognition: false,
  isAccountsPayablePosted: false,
  isGeneralLedgerPosted: false,
  isTaxDeterminationOrAdvice: false,
  isLegalTaxComplianceCertified: false,
  isSupplierPaymentAuthorized: false,
  isCostLayerMutated: false,
  isInventoryPosted: false,
  invokesStockLedgerService: false,
  isSupplierDeclarationVerified: false,
  isAuditSinkPersisted: false,
  warehousePostingEnabled: false,
  rolePermissionMatrixVerified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const INVOICE_MATCH_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const INVOICE_MATCH_OPEN_BLOCKERS = Object.freeze([
  'PRODUCTION_BLOCKER_A_NO_SHARED_POSTGRESQL_ACID',
  'PRODUCTION_BLOCKER_B_NO_PERSISTED_IDEMPOTENCY',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION',
  'P3_5_HIGH_01_UNRESOLVED',
  'P2_4_MIGRATION_RECONCILIATION_HOLD',
  'MASTER_INTEGRATION_I1_I14_HOLD',
  'OD_01_TO_OD_10_UNRESOLVED',
  'ROLE_PERMISSION_MATRIX_UNVERIFIED',
  'NO_PERSISTED_AUDIT_SINK',
  'SUPPLIER_MASTER_AUTHORITY_ABSENT_IN_REPO',
  'NO_INVOICE_PERSISTENCE_SCHEMA',
  'NO_GLOBAL_DUPLICATE_INVOICE_AUTHORITY',
  'NO_ACCOUNTS_PAYABLE_OR_GL',
  'NO_TAX_DETERMINATION_ENGINE',
  'NO_SUPPLIER_PAYMENT_AUTHORIZATION',
] as const);

// ---------------------------------------------------------------------------
// Branded P4.11 Identifiers (Reuses P4.2 Invoice / CreditNote / PO / GRN IDs)
// ---------------------------------------------------------------------------

declare const invoiceMatchRunIdBrand: unique symbol;
declare const invoiceMatchLineIdBrand: unique symbol;
declare const invoiceDiscrepancyIdBrand: unique symbol;
declare const creditNoteEvidenceIdBrand: unique symbol;

export type InvoiceMatchRunId = string & { readonly [invoiceMatchRunIdBrand]: true };
export type InvoiceMatchLineId = string & { readonly [invoiceMatchLineIdBrand]: true };
export type InvoiceDiscrepancyId = string & { readonly [invoiceDiscrepancyIdBrand]: true };
export type CreditNoteEvidenceId = string & { readonly [creditNoteEvidenceIdBrand]: true };

export const asInvoiceMatchRunId = (v: string): InvoiceMatchRunId => v as InvoiceMatchRunId;
export const asInvoiceMatchLineId = (v: string): InvoiceMatchLineId => v as InvoiceMatchLineId;
export const asInvoiceDiscrepancyId = (v: string): InvoiceDiscrepancyId =>
  v as InvoiceDiscrepancyId;
export const asCreditNoteEvidenceId = (v: string): CreditNoteEvidenceId =>
  v as CreditNoteEvidenceId;

// ---------------------------------------------------------------------------
// Error Codes, Discrepancy Classifications, Outcomes & Envelope
// ---------------------------------------------------------------------------

export enum InvoiceMatchErrorCode {
  MalformedInput = 'INV_MATCH_MALFORMED_INPUT',
  PrototypePollutionKey = 'INV_MATCH_PROTOTYPE_POLLUTION_KEY',
  DisallowedPiiField = 'INV_MATCH_DISALLOWED_PII_FIELD',
  CollectionLimitExceeded = 'INV_MATCH_COLLECTION_LIMIT_EXCEEDED',
  TenantMismatch = 'INV_MATCH_TENANT_MISMATCH',
  SupplierIdentityMismatch = 'INV_MATCH_SUPPLIER_IDENTITY_MISMATCH',
  PoRevisionMismatch = 'INV_MATCH_PO_REVISION_MISMATCH',
  CurrencyMismatch = 'INV_MATCH_CURRENCY_MISMATCH',
  InvalidTimestampOrDate = 'INV_MATCH_INVALID_TIMESTAMP_OR_DATE',
  InvalidQuantity = 'INV_MATCH_INVALID_QUANTITY',
  InvalidMonetaryAmount = 'INV_MATCH_INVALID_MONETARY_AMOUNT',
  MonetaryTotalMismatch = 'INV_MATCH_MONETARY_TOTAL_MISMATCH',
  ClaimedAuthorityForbidden = 'INV_MATCH_CLAIMED_AUTHORITY_FORBIDDEN',
  DuplicateInvoiceSuspected = 'INV_MATCH_DUPLICATE_INVOICE_SUSPECTED',
  InvoiceReuseAcrossPoOrGrn = 'INV_MATCH_REUSE_ACROSS_PO_OR_GRN',
  DuplicateCreditNote = 'INV_MATCH_DUPLICATE_CREDIT_NOTE',
  DuplicateCheckLocalOnly = 'INV_MATCH_DUPLICATE_CHECK_LOCAL_ONLY',
  MissingPoOrGrnEvidence = 'INV_MATCH_MISSING_PO_OR_GRN_EVIDENCE',
  MissingInvoiceHistory = 'INV_MATCH_MISSING_INVOICE_HISTORY',
  PolicyUnresolved = 'INV_MATCH_POLICY_UNRESOLVED',
  QuantityOverbilling = 'INV_MATCH_QUANTITY_OVERBILLING',
  QuantityUnderbilling = 'INV_MATCH_QUANTITY_UNDERBILLING',
  UnacceptedGoodsBilled = 'INV_MATCH_UNACCEPTED_GOODS_BILLED',
  PriceVariance = 'INV_MATCH_PRICE_VARIANCE',
  ProductMismatch = 'INV_MATCH_PRODUCT_MISMATCH',
  UomMismatch = 'INV_MATCH_UOM_MISMATCH',
  UnverifiedDiscountFreeGoods = 'INV_MATCH_UNVERIFIED_DISCOUNT_FREE_GOODS',
  FreightTaxDiscrepancy = 'INV_MATCH_FREIGHT_TAX_DISCREPANCY',
  CreditNoteMismatch = 'INV_MATCH_CREDIT_NOTE_MISMATCH',
  DisputedLinePresent = 'INV_MATCH_DISPUTED_LINE_PRESENT',
}

export enum InvoiceMatchSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface InvoiceMatchFinding {
  readonly code: InvoiceMatchErrorCode;
  readonly severity: InvoiceMatchSeverity;
  readonly field: string;
  readonly message: string;
}

export type InvoiceDiscrepancyClassification =
  | 'EXACT_MATCH'
  | 'QUANTITY_OVERBILLING'
  | 'QUANTITY_UNDERBILLING'
  | 'PRICE_VARIANCE'
  | 'PRODUCT_MISMATCH'
  | 'UOM_MISMATCH'
  | 'UNACCEPTED_OR_UNRECEIVED_GOODS_BILLED'
  | 'DUPLICATE_INVOICE_SUSPICION'
  | 'INVOICE_REUSE_ACROSS_PO_OR_GRN'
  | 'UNVERIFIED_DISCOUNT_FREE_GOODS_SCHEME'
  | 'FREIGHT_TAX_DISCREPANCY'
  | 'SUPPLIER_IDENTITY_MISMATCH'
  | 'MISSING_PO_OR_GRN_EVIDENCE'
  | 'CREDIT_NOTE_MISMATCH'
  | 'UNRESOLVED_POLICY_OR_HISTORY';

export type ThreeWayMatchOutcome =
  | 'MATCHED'
  | 'MATCHED_WITH_DISCLOSED_VARIANCE'
  | 'PARTIALLY_MATCHED'
  | 'DISPUTED'
  | 'BLOCKED_MISSING_EVIDENCE'
  | 'DUPLICATE_SUSPECTED'
  | 'UNRESOLVED_POLICY_REQUIRED';

export type InvoiceEvidenceState =
  | 'declared_unverified'
  | 'missing'
  | 'disputed'
  | 'unavailable_history'
  | 'authoritative_supplied';

export type InvoiceMatchValidationStatus =
  | 'VALID'
  | 'INVALID'
  | 'UNAVAILABLE_HISTORY'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'BLOCKED_MISSING_EVIDENCE';

export interface InvoiceMatchValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly status: InvoiceMatchValidationStatus;
  readonly value: TValue | null;
  readonly findings: readonly InvoiceMatchFinding[];
  readonly contractVersion: typeof INVOICE_MATCH_CONTRACT_VERSION;
  readonly nonClaims: InvoiceMatchNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Invoice & Credit-Note Evidence Contracts (Untrusted Supplier Declarations)
// ---------------------------------------------------------------------------

export interface SupplierCreditNoteDeclaration {
  readonly creditNoteEvidenceId: CreditNoteEvidenceId;
  readonly creditNoteId: CreditNoteId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly invoiceId: SupplierInvoiceId;
  readonly rawCreditNoteNumber: string;
  readonly issuedDate: string;
  readonly currency: SupportedCostCurrency | string;
  readonly amountPaisa: PaisaAmount;
  readonly reason: string;
  readonly linkedReturnRef: string | null;
  readonly evidenceState: InvoiceEvidenceState;
  readonly isSettled: false;
  readonly isSupplierDeclarationVerified: false;
}

export interface SupplierInvoiceLineEvidence {
  readonly invoiceLineId: SupplierInvoiceLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId;
  readonly goodsReceiptLineIds: readonly GoodsReceiptLineId[];
  readonly productId: ProductId;
  readonly supplierSku: string | null;
  readonly baseUnitId: UnitId;
  readonly invoicedPaidQty: ScaledQuantity;
  readonly invoicedFreeGoodsQty: ScaledQuantity;
  /** `null` = prior invoiced history unavailable (never assume `0n`). */
  readonly previouslyInvoicedPaidQty: ScaledQuantity | null;
  readonly previouslyInvoicedFreeGoodsQty: ScaledQuantity | null;
  readonly returnedForCreditQty: ScaledQuantity | null;
  readonly declaredUnitRate: NeutralExactDecimalRate;
  readonly offerRef: string | null;
  readonly lineSubtotalPaisa: PaisaAmount;
  readonly declaredDiscountPaisa: PaisaAmount;
  readonly discountSchemeRef: string | null;
  readonly discountVerifiedByPo: boolean;
  readonly freightCharges: readonly FreightChargeEvidence[];
  readonly taxLines: readonly TaxLineEvidence[];
  readonly declaredLineTotalPaisa: PaisaAmount;
  readonly isDisputedLine: boolean;
  readonly evidenceState: InvoiceEvidenceState;
  readonly supportingDocRefs: readonly string[];
}

export interface SupplierInvoiceEvidenceRecord {
  readonly invoiceId: SupplierInvoiceId;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly poRevisionId: PurchaseOrderRevisionId;
  readonly poRevisionNumber: number;
  readonly goodsReceiptIds: readonly GoodsReceiptId[];
  readonly acceptanceDecisionIds: readonly AcceptanceDecisionId[];
  readonly rawInvoiceNumber: string;
  readonly fiscalYear: string;
  readonly invoiceDate: string;
  readonly submittedBy: ActorId;
  readonly submittedAtIso: string;
  readonly currency: SupportedCostCurrency | string;
  readonly declaredSubtotalPaisa: PaisaAmount;
  readonly declaredDiscountPaisa: PaisaAmount;
  readonly declaredFreightPaisa: PaisaAmount;
  readonly declaredTaxPaisa: PaisaAmount;
  readonly declaredGrandTotalPaisa: PaisaAmount;
  readonly lines: readonly SupplierInvoiceLineEvidence[];
  readonly creditNoteDeclarations: readonly SupplierCreditNoteDeclaration[];
  readonly approvalRef: ApprovalId | null;
  readonly evidenceState: InvoiceEvidenceState;
  readonly provenance: SuppliedEvidenceProvenance;
  readonly isSupplierDeclarationVerified: false;
  readonly isInvoiceApproved: false;
  readonly isFinancialRecognition: false;
  readonly isAccountsPayablePosted: false;
  readonly isSupplierPaymentAuthorized: false;
}

// ---------------------------------------------------------------------------
// 2. Match Policy & Three-Way Evaluation Summary Contracts
// ---------------------------------------------------------------------------

export interface InvoiceMatchPolicyRef {
  readonly resolutionState:
    | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
    | 'EXPLICIT_CALLER_SUPPLIED';
  readonly tolerancePolicy: ThreeWayMatchTolerancePolicy | null;
  readonly roundingMode: RoundingMode | null;
  readonly expectedCurrency: SupportedCostCurrency | null;
  readonly requireAuthoritativeInvoiceHistory: boolean;
  readonly signOffEvidenceRef: string | null;
}

export interface ThreeWayMatchLineResult {
  readonly matchLineId: InvoiceMatchLineId;
  readonly invoiceLineId: SupplierInvoiceLineId;
  readonly purchaseOrderLineId: PurchaseOrderLineId;
  readonly productId: ProductId;
  readonly invoicedPaidQty: ScaledQuantity;
  readonly acceptedGrnQty: ScaledQuantity | null;
  readonly invoiceableCapQty: ScaledQuantity | null;
  readonly qtyVarianceBaseUnits: ScaledQuantity | null;
  readonly priceVariancePaisa: PaisaAmount | null;
  readonly classifications: readonly InvoiceDiscrepancyClassification[];
  readonly evidenceState: InvoiceEvidenceState;
}

export interface ThreeWayMatchEvaluationSummary {
  readonly matchRunId: InvoiceMatchRunId;
  readonly invoiceId: SupplierInvoiceId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly poRevisionId: PurchaseOrderRevisionId;
  readonly outcome: ThreeWayMatchOutcome;
  readonly classifications: readonly InvoiceDiscrepancyClassification[];
  readonly lineResults: readonly ThreeWayMatchLineResult[];
  readonly totalInvoicedPaidQty: ScaledQuantity;
  readonly totalDeclaredGrandTotalPaisa: PaisaAmount;
  readonly totalCreditNotePaisa: PaisaAmount;
  readonly netAfterCreditNotesPaisa: PaisaAmount;
  readonly duplicateCheckScope: 'LOCAL_CALLER_SUPPLIED_ONLY';
  readonly isGloballyAuthoritativeDuplicateCheck: false;
  readonly isInvoiceApproved: false;
  readonly isFinancialRecognition: false;
  readonly isAccountsPayablePosted: false;
  readonly isSupplierPaymentAuthorized: false;
  readonly isInventoryPosted: false;
  readonly rolePermissionMatrixVerified: false;
}
