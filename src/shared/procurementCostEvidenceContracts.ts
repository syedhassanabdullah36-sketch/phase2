/**
 * DISTROVA — P4.12: Pure, Deterministic Procurement Cost Evidence &
 * P3.9 Valuation Authority Integration Boundary.
 *
 * Schema Version: `p4.12.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `ProductId`, `SupplierId` (`./catalogue.ts`)
 * - `UnitId` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `BatchId` (`./batchInventory.ts`)
 * - `PaisaAmount`, `RoundingMode` (`./money.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY` (`./inventory.ts`)
 * - `COST_EVIDENCE_SCHEMA_VERSION`, `SUPPORTED_COST_CURRENCY`, `MAX_COST_PAISA`,
 *   `CostEvidenceCategory`, `CostEvidenceAvailabilityState`,
 *   `TaxRecoverabilityStatus`, `FreightHandlingComponentKind`,
 *   `DiscountRebateKind`, `DiscountTiming`, `TaxComponentKind`,
 *   `NeutralExactDecimalRate`, `NormalizedPaisaAmount`,
 *   `NormalizedCostEvidenceSnapshot`, `CostEvidenceQualitySummary`,
 *   `SupportedCostCurrency`, `CostEvidenceFinding`
 *   (`./costEvidenceContracts.ts` — P3.9.2)
 * - `LANDED_COST_ALLOCATION_SCHEMA_VERSION`, `EligibleComponentCategory`,
 *   `AllocationBasis`, `ResidualDistributionPolicy`
 *   (`./landedCostAllocation.ts` — P3.9.3)
 * - `COSTING_POLICY_SCHEMA_VERSION`, `UnresolvedOwnerDecision`
 *   (`./costingPolicyArchitecture.ts` — P3.9.4)
 * - `EvidenceCondition` (`./planningContracts.ts`)
 * - `PurchaseOrderId`, `PurchaseOrderRevisionId`, `PurchaseOrderLineId`,
 *   `GoodsReceiptId`, `GoodsReceiptLineId`, `AcceptanceDecisionId`,
 *   `SupplierInvoiceId`, `SupplierInvoiceLineId`, `CreditNoteId`,
 *   `SupplierOfferId`, `PROCUREMENT_INHERITED_OWNER_DECISIONS`
 *   (`./procurementContracts.ts`)
 * - `PriceListId`, `PriceListRevisionId`, `SchemeRuleId`
 *   (`./supplierCommercialOfferContracts.ts`)
 * - `AcceptanceLineDecisionId` (`./grnAcceptanceContracts.ts`)
 * - `InvoiceMatchRunId`, `InvoiceMatchLineId`, `ThreeWayMatchOutcome`,
 *   `InvoiceDiscrepancyClassification`, `InvoiceEvidenceState`
 *   (`./supplierInvoiceMatchingContracts.ts`)
 * - `SuppliedEvidenceProvenance` (`./supplierIdentityContracts.ts`)
 * - `TenantId`, `TenantContext`, `ActorId` (`./security.ts`)
 * - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.12):
 * - Pure evidence bridge contracts, validators, P3.9.2 snapshot candidate
 *   mapping, and append-only correction/reconciliation contracts ONLY.
 * - ZERO valuation calculation, cost-layer creation, landed-cost allocation
 *   execution, unit-cost rounding, COGS/margin, financial recognition, AP/GL,
 *   financial reversals, inventory posting, or `StockLedgerService` invocation.
 * - ZERO resolution of `OD-01`–`OD-10` through implementation assumptions.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - ZERO database, SQL, ORM, persistence, APIs, UI, or config changes.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  CostEvidenceCategory,
  TaxRecoverabilityStatus,
  type CostEvidenceAvailabilityState,
  type CostEvidenceFinding,
  type CostEvidenceQualitySummary,
  type DiscountRebateKind,
  type DiscountTiming,
  type FreightHandlingComponentKind,
  type NeutralExactDecimalRate,
  type NormalizedCostEvidenceSnapshot,
  type SupportedCostCurrency,
  type TaxComponentKind,
} from './costEvidenceContracts.ts';
import {
  COSTING_POLICY_SCHEMA_VERSION,
  type UnresolvedOwnerDecision,
} from './costingPolicyArchitecture.ts';
import type { AcceptanceLineDecisionId } from './grnAcceptanceContracts.ts';
import {
  EligibleComponentCategory,
  LANDED_COST_ALLOCATION_SCHEMA_VERSION,
} from './landedCostAllocation.ts';
import type { PaisaAmount } from './money.ts';
import type { EvidenceCondition } from './planningContracts.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type AcceptanceDecisionId,
  type CreditNoteId,
  type GoodsReceiptId,
  type GoodsReceiptLineId,
  type PurchaseOrderId,
  type PurchaseOrderLineId,
  type PurchaseOrderRevisionId,
  type SupplierInvoiceId,
  type SupplierInvoiceLineId,
  type SupplierOfferId,
} from './procurementContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { ActorId, TenantContext, TenantId } from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type {
  PriceListId,
  PriceListRevisionId,
  SchemeRuleId,
} from './supplierCommercialOfferContracts.ts';
import type { SuppliedEvidenceProvenance } from './supplierIdentityContracts.ts';
import type {
  InvoiceDiscrepancyClassification,
  InvoiceEvidenceState,
  InvoiceMatchRunId,
  ThreeWayMatchOutcome,
} from './supplierInvoiceMatchingContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const PROCUREMENT_COST_EVIDENCE_CONTRACT_VERSION = 'p4.12.v1' as const;
export const MAX_COST_BRIDGE_COLLECTION_SIZE = 200 as const;

export interface ProcurementCostEvidenceNonClaims {
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isPersistentIdempotencyBacked: false;
  readonly isConcurrencySafe: false;
  readonly isAuthorizationEnforced: false;
  readonly isValuationResult: false;
  readonly isCostLayerCreated: false;
  readonly isAllocationPerformed: false;
  readonly isRoundingPerformed: false;
  readonly isUnitCostScaleSelected: false;
  readonly isAccountingPolicyRatified: false;
  readonly costingMethodSelected: null;
  readonly isFreeGoodsValued: false;
  readonly isTaxDeterminationOrAdvice: false;
  readonly isFxConversionPerformed: false;
  readonly isCogsOrMarginCalculation: false;
  readonly isFinancialRecognition: false;
  readonly isFinancialReversalExecuted: false;
  readonly isAccountsPayablePosted: false;
  readonly isGeneralLedgerPosted: false;
  readonly isSupplierPaymentAuthorized: false;
  readonly isInventoryPosted: false;
  readonly isInventoryMovementExecuted: false;
  readonly invokesStockLedgerService: false;
  readonly modifiesP39Authority: false;
  readonly isAuditSinkPersisted: false;
  readonly warehousePostingEnabled: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const PROCUREMENT_COST_EVIDENCE_NON_CLAIMS: ProcurementCostEvidenceNonClaims =
  Object.freeze({
    isPersisted: false,
    isDatabaseUnique: false,
    isPersistentIdempotencyBacked: false,
    isConcurrencySafe: false,
    isAuthorizationEnforced: false,
    isValuationResult: false,
    isCostLayerCreated: false,
    isAllocationPerformed: false,
    isRoundingPerformed: false,
    isUnitCostScaleSelected: false,
    isAccountingPolicyRatified: false,
    costingMethodSelected: null,
    isFreeGoodsValued: false,
    isTaxDeterminationOrAdvice: false,
    isFxConversionPerformed: false,
    isCogsOrMarginCalculation: false,
    isFinancialRecognition: false,
    isFinancialReversalExecuted: false,
    isAccountsPayablePosted: false,
    isGeneralLedgerPosted: false,
    isSupplierPaymentAuthorized: false,
    isInventoryPosted: false,
    isInventoryMovementExecuted: false,
    invokesStockLedgerService: false,
    modifiesP39Authority: false,
    isAuditSinkPersisted: false,
    warehousePostingEnabled: false,
    rolePermissionMatrixVerified: false,
    isProductionReady: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

export const PROCUREMENT_COST_EVIDENCE_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const PROCUREMENT_COST_EVIDENCE_OPEN_BLOCKERS = Object.freeze([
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
  'NO_COST_EVIDENCE_PERSISTENCE_SCHEMA',
  'NO_RATIFIED_COSTING_METHOD_OR_PRECISION_POLICY',
  'NO_COST_LAYER_ENGINE',
  'NO_TAX_DETERMINATION_ENGINE',
  'NO_ACCOUNTS_PAYABLE_OR_GL',
  'NO_SUPPLIER_PAYMENT_AUTHORIZATION',
] as const);

// ---------------------------------------------------------------------------
// Branded P4.12 Identifiers (Zero Duplicate Canonical IDs)
// ---------------------------------------------------------------------------

declare const procurementCostEvidenceIdBrand: unique symbol;
declare const procurementCostComponentIdBrand: unique symbol;
declare const procurementCostCorrectionIdBrand: unique symbol;
declare const costBridgeRunIdBrand: unique symbol;

export type ProcurementCostEvidenceId = string & {
  readonly [procurementCostEvidenceIdBrand]: true;
};
export type ProcurementCostComponentId = string & {
  readonly [procurementCostComponentIdBrand]: true;
};
export type ProcurementCostCorrectionId = string & {
  readonly [procurementCostCorrectionIdBrand]: true;
};
export type CostBridgeRunId = string & {
  readonly [costBridgeRunIdBrand]: true;
};

export const asProcurementCostEvidenceId = (v: string): ProcurementCostEvidenceId =>
  v as ProcurementCostEvidenceId;
export const asProcurementCostComponentId = (v: string): ProcurementCostComponentId =>
  v as ProcurementCostComponentId;
export const asProcurementCostCorrectionId = (v: string): ProcurementCostCorrectionId =>
  v as ProcurementCostCorrectionId;
export const asCostBridgeRunId = (v: string): CostBridgeRunId => v as CostBridgeRunId;

// ---------------------------------------------------------------------------
// Evidence Origin Tiers, Component Classifications & P3.9 Mapping Matrix
// ---------------------------------------------------------------------------

export type ProcurementEvidenceOriginTier =
  | 'supplier_declared'
  | 'physically_observed'
  | 'accepted_grn'
  | 'financially_matched'
  | 'reconciliation_correction';

export enum ProcurementCostComponentClass {
  PurchasePrice = 'PURCHASE_PRICE',
  DiscountOrRebate = 'DISCOUNT_OR_REBATE',
  FreeGoodsEvidence = 'FREE_GOODS_EVIDENCE',
  FreightAndHandling = 'FREIGHT_AND_HANDLING',
  TaxDeclaration = 'TAX_DECLARATION',
  SupplierCreditOrCreditNote = 'SUPPLIER_CREDIT_OR_CREDIT_NOTE',
  UnallocatedOrDisputedCharge = 'UNALLOCATED_OR_DISPUTED_CHARGE',
}

export type CostAccountingTreatmentDecision =
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'CAPITALIZABLE_BY_RATIFIED_POLICY'
  | 'EXPENSE_BY_RATIFIED_POLICY'
  | 'RECOVERABLE_BY_RATIFIED_POLICY'
  | 'EXCLUDED_BY_RATIFIED_POLICY';

export interface P39ComponentSupportMapping {
  readonly componentClass: ProcurementCostComponentClass;
  readonly p392Category: CostEvidenceCategory | null;
  readonly p393EligibleCategory: EligibleComponentCategory | null;
  readonly supportedInP392Snapshot: boolean;
  readonly conditionalPolicyRequired: boolean;
  readonly relatedOwnerDecisionIds: readonly string[];
  readonly boundaryNotes: string;
}

export const COST_COMPONENT_TO_P39_MAPPING: Readonly<
  Record<ProcurementCostComponentClass, P39ComponentSupportMapping>
> = Object.freeze({
  [ProcurementCostComponentClass.PurchasePrice]: Object.freeze({
    componentClass: ProcurementCostComponentClass.PurchasePrice,
    p392Category: CostEvidenceCategory.PurchaseLineCost,
    p393EligibleCategory: null,
    supportedInP392Snapshot: true,
    conditionalPolicyRequired: false,
    relatedOwnerDecisionIds: Object.freeze(['OD-01', 'OD-02', 'OD-03']),
    boundaryNotes:
      'Maps to P3.9.2 purchase_line_cost for accepted & matched paid quantities ONLY; unit rate remains unrounded NeutralExactDecimalRate.',
  }),
  [ProcurementCostComponentClass.DiscountOrRebate]: Object.freeze({
    componentClass: ProcurementCostComponentClass.DiscountOrRebate,
    p392Category: CostEvidenceCategory.TradeDiscountRebate,
    p393EligibleCategory: EligibleComponentCategory.TradeDiscountRebate,
    supportedInP392Snapshot: true,
    conditionalPolicyRequired: true,
    relatedOwnerDecisionIds: Object.freeze(['OD-04', 'OD-05']),
    boundaryNotes:
      'ON_INVOICE PO-verified discounts map to P3.9.2 trade_discount_rebate; off-invoice/rebate/unverified schemes require ratified policy (UNRESOLVED_POLICY_REQUIRED).',
  }),
  [ProcurementCostComponentClass.FreeGoodsEvidence]: Object.freeze({
    componentClass: ProcurementCostComponentClass.FreeGoodsEvidence,
    p392Category: CostEvidenceCategory.FreeGoodsScheme,
    p393EligibleCategory: null,
    supportedInP392Snapshot: true,
    conditionalPolicyRequired: true,
    relatedOwnerDecisionIds: Object.freeze(['OD-05']),
    boundaryNotes:
      'Always emitted with costTreatmentPolicyStatus: UNCONFIGURED_POLICY in P3.9.2. NEVER chooses cost dilution vs zero-cost layer vs rebate.',
  }),
  [ProcurementCostComponentClass.FreightAndHandling]: Object.freeze({
    componentClass: ProcurementCostComponentClass.FreightAndHandling,
    p392Category: CostEvidenceCategory.FreightHandling,
    p393EligibleCategory: EligibleComponentCategory.FreightHandling,
    supportedInP392Snapshot: true,
    conditionalPolicyRequired: true,
    relatedOwnerDecisionIds: Object.freeze(['OD-04']),
    boundaryNotes:
      'Maps to P3.9.2 freight_handling evidence ONLY. Capitalization and P3.9.3 allocation basis/residual policy require ratified OD-04 sign-off.',
  }),
  [ProcurementCostComponentClass.TaxDeclaration]: Object.freeze({
    componentClass: ProcurementCostComponentClass.TaxDeclaration,
    p392Category: CostEvidenceCategory.TaxComponent,
    p393EligibleCategory: EligibleComponentCategory.NonRecoverableTax,
    supportedInP392Snapshot: true,
    conditionalPolicyRequired: true,
    relatedOwnerDecisionIds: Object.freeze(['OD-06']),
    boundaryNotes:
      'Recoverability is NEVER inferred. Only explicitly caller-supplied NON_RECOVERABLE with ratified policy reference may enter P3.9.3 eligibility.',
  }),
  [ProcurementCostComponentClass.SupplierCreditOrCreditNote]: Object.freeze({
    componentClass: ProcurementCostComponentClass.SupplierCreditOrCreditNote,
    p392Category: null,
    p393EligibleCategory: null,
    supportedInP392Snapshot: false,
    conditionalPolicyRequired: true,
    relatedOwnerDecisionIds: Object.freeze(['OD-04', 'OD-07', 'OD-09']),
    boundaryNotes:
      'Unsupported directly in P3.9.2 snapshot schema; preserved as immutable P4.12 reconciliation/correction evidence ONLY.',
  }),
  [ProcurementCostComponentClass.UnallocatedOrDisputedCharge]: Object.freeze({
    componentClass: ProcurementCostComponentClass.UnallocatedOrDisputedCharge,
    p392Category: null,
    p393EligibleCategory: null,
    supportedInP392Snapshot: false,
    conditionalPolicyRequired: true,
    relatedOwnerDecisionIds: Object.freeze(['OD-04', 'OD-08', 'OD-09']),
    boundaryNotes:
      'Strictly excluded from P3.9.2 snapshot inclusion until dispute resolution and ratified allocation policy exist.',
  }),
});

// ---------------------------------------------------------------------------
// Error Codes, Severity, Outcome & Validation Envelope
// ---------------------------------------------------------------------------

export enum CostBridgeErrorCode {
  MalformedInput = 'COST_BRIDGE_MALFORMED_INPUT',
  PrototypePollutionKey = 'COST_BRIDGE_PROTOTYPE_POLLUTION_KEY',
  DisallowedPiiField = 'COST_BRIDGE_DISALLOWED_PII_FIELD',
  CollectionLimitExceeded = 'COST_BRIDGE_COLLECTION_LIMIT_EXCEEDED',
  UntrustedTenantContext = 'COST_BRIDGE_UNTRUSTED_TENANT_CONTEXT',
  TenantMismatch = 'COST_BRIDGE_TENANT_MISMATCH',
  WarehouseMismatch = 'COST_BRIDGE_WAREHOUSE_MISMATCH',
  WarehouseAccessDenied = 'COST_BRIDGE_WAREHOUSE_ACCESS_DENIED',
  SupplierMismatch = 'COST_BRIDGE_SUPPLIER_MISMATCH',
  ProductMismatch = 'COST_BRIDGE_PRODUCT_MISMATCH',
  UnitMismatch = 'COST_BRIDGE_UNIT_MISMATCH',
  BatchMismatch = 'COST_BRIDGE_BATCH_MISMATCH',
  InvalidBatchIdentifier = 'COST_BRIDGE_INVALID_BATCH_IDENTIFIER',
  CurrencyMismatch = 'COST_BRIDGE_CURRENCY_MISMATCH',
  UnsupportedCurrency = 'COST_BRIDGE_UNSUPPORTED_CURRENCY',
  PoRevisionContradiction = 'COST_BRIDGE_PO_REVISION_CONTRADICTION',
  InvoiceGrnMismatch = 'COST_BRIDGE_INVOICE_GRN_MISMATCH',
  DisputedInvoiceTreatedAsMatched = 'COST_BRIDGE_DISPUTED_INVOICE_AS_MATCHED',
  UnacceptedQuantityIncluded = 'COST_BRIDGE_UNACCEPTED_QTY_INCLUDED',
  InvalidQuantityOrOverflow = 'COST_BRIDGE_INVALID_QTY_OR_OVERFLOW',
  InvalidMoneyOrOverflow = 'COST_BRIDGE_INVALID_MONEY_OR_OVERFLOW',
  InvalidDecimalRate = 'COST_BRIDGE_INVALID_DECIMAL_RATE',
  InvalidTimestamp = 'COST_BRIDGE_INVALID_TIMESTAMP',
  MissingAllocationHistory = 'COST_BRIDGE_MISSING_ALLOCATION_HISTORY',
  StalePolicyVersion = 'COST_BRIDGE_STALE_POLICY_VERSION',
  UnresolvedTreatmentPolicy = 'COST_BRIDGE_UNRESOLVED_TREATMENT_POLICY',
  UnsupportedP39Component = 'COST_BRIDGE_UNSUPPORTED_P39_COMPONENT',
  UnknownTaxRecoverability = 'COST_BRIDGE_UNKNOWN_TAX_RECOVERABILITY',
  UnconfiguredFreeGoodsPolicy = 'COST_BRIDGE_UNCONFIGURED_FREE_GOODS_POLICY',
  DuplicateEvidenceOrReplay = 'COST_BRIDGE_DUPLICATE_EVIDENCE_OR_REPLAY',
  InvalidCorrectionChain = 'COST_BRIDGE_INVALID_CORRECTION_CHAIN',
  ClaimedAuthorityForbidden = 'COST_BRIDGE_CLAIMED_AUTHORITY_FORBIDDEN',
  P39SnapshotValidationFailed = 'COST_BRIDGE_P39_SNAPSHOT_FAILED',
}

export enum CostBridgeSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface CostBridgeFinding {
  readonly code: CostBridgeErrorCode;
  readonly severity: CostBridgeSeverity;
  readonly field: string;
  readonly componentId: string | null;
  readonly message: string;
}

export type CostBridgeEligibilityOutcome =
  | 'ELIGIBLE_FOR_P39_EVIDENCE_ONLY'
  | 'PARTIALLY_ELIGIBLE_WITH_EXCLUSIONS'
  | 'BLOCKED_EXCLUDED_EVIDENCE'
  | 'UNAVAILABLE_HISTORY'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'CONTRADICTORY_EVIDENCE';

export type CostBridgeValidationStatus =
  | 'VALID'
  | 'INVALID'
  | 'UNAVAILABLE_HISTORY'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'CONTRADICTORY'
  | 'BLOCKED';

export interface CostBridgeValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly status: CostBridgeValidationStatus;
  readonly value: TValue | null;
  readonly findings: readonly CostBridgeFinding[];
  readonly contractVersion: typeof PROCUREMENT_COST_EVIDENCE_CONTRACT_VERSION;
  readonly nonClaims: ProcurementCostEvidenceNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Policy-Version, Provenance, Traceability & Quantity Basis Contracts
// ---------------------------------------------------------------------------

export interface CostEvidencePolicyVersionRef {
  readonly policyId: string;
  readonly policyVersion: string;
  readonly expectedActivePolicyVersion: string;
  readonly p392SchemaVersion: typeof COST_EVIDENCE_SCHEMA_VERSION;
  readonly p393SchemaVersion: typeof LANDED_COST_ALLOCATION_SCHEMA_VERSION;
  readonly p394SchemaVersion: typeof COSTING_POLICY_SCHEMA_VERSION;
  readonly isRatifiedByOwner: boolean;
  readonly ratificationEvidenceRef: string | null;
  readonly freeGoodsPolicyStatus: 'UNCONFIGURED_POLICY';
  readonly taxRecoverabilityPolicyRef: string | null;
  readonly landedCostCapitalizationPolicyRef: string | null;
  readonly discountAccountingPolicyRef: string | null;
}

export interface CostEvidenceTraceRef {
  readonly purchaseOrderId: PurchaseOrderId;
  readonly poRevisionId: PurchaseOrderRevisionId;
  readonly poRevisionNumber: number;
  readonly poPayloadHash: string;
  readonly purchaseOrderLineId: PurchaseOrderLineId;
  readonly offerRef: SupplierOfferId | null;
  readonly priceListId: PriceListId | null;
  readonly priceListRevisionId: PriceListRevisionId | null;
  readonly schemeRuleId: SchemeRuleId | null;
  readonly goodsReceiptId: GoodsReceiptId;
  readonly goodsReceiptLineId: GoodsReceiptLineId;
  readonly acceptanceDecisionId: AcceptanceDecisionId;
  readonly acceptanceLineDecisionId: AcceptanceLineDecisionId;
  readonly supplierInvoiceId: SupplierInvoiceId;
  readonly supplierInvoiceLineId: SupplierInvoiceLineId;
  readonly matchRunId: InvoiceMatchRunId;
  readonly matchLineId: string;
}

export interface BatchCostQuantityEvidence {
  readonly batchId: BatchId;
  readonly observedBatchRef: string | null;
  readonly acceptedQty: ScaledQuantity;
  readonly freeGoodsQty: ScaledQuantity;
  readonly rejectedQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly isBatchIdentityVerified: boolean;
}

export interface CostQuantityBasisEvidence {
  readonly baseUnitId: UnitId;
  readonly purchasedQty: ScaledQuantity;
  readonly acceptedQty: ScaledQuantity;
  readonly freeGoodsQty: ScaledQuantity;
  readonly rejectedQty: ScaledQuantity;
  readonly damagedQty: ScaledQuantity;
  readonly claimedCostBearingQty: ScaledQuantity;
  readonly isPartialGrn: boolean;
  readonly isPartialInvoice: boolean;
  readonly batchAllocations: readonly BatchCostQuantityEvidence[];
  /** `null` explicitly means allocation history unavailable (never coerced to `0n`). */
  readonly priorAllocatedQty: ScaledQuantity | null;
  readonly allocationHistoryAvailable: boolean;
}

// ---------------------------------------------------------------------------
// 2. Procurement Cost Component & Record Contracts
// ---------------------------------------------------------------------------

export interface ProcurementCostComponentEvidence {
  readonly componentId: ProcurementCostComponentId;
  readonly componentClass: ProcurementCostComponentClass;
  readonly originTier: ProcurementEvidenceOriginTier;
  readonly currency: SupportedCostCurrency | string;
  readonly availability: CostEvidenceAvailabilityState;
  readonly extendedAmountPaisa: PaisaAmount | null;
  readonly unitOrRateDecimal: NeutralExactDecimalRate | null;
  readonly freightKind: FreightHandlingComponentKind | null;
  readonly discountKind: DiscountRebateKind | null;
  readonly discountTiming: DiscountTiming | null;
  readonly discountVerifiedByPo: boolean;
  readonly taxKind: TaxComponentKind | null;
  readonly taxRecoverabilityStatus: TaxRecoverabilityStatus | null;
  readonly schemeRefCode: string | null;
  readonly creditNoteId: CreditNoteId | null;
  readonly isDisputed: boolean;
  readonly treatmentDecision: CostAccountingTreatmentDecision;
  readonly treatmentPolicyRef: string | null;
  readonly supportingDocRef: string;
  readonly condition: EvidenceCondition;
}

export interface ProcurementCostEvidenceRecord {
  readonly evidenceId: ProcurementCostEvidenceId;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly productId: ProductId;
  readonly currency: SupportedCostCurrency | string;
  readonly observedAtIso: string;
  readonly effectiveAtIso: string;
  readonly recordedAtIso: string;
  readonly referenceTimeIso: string;
  readonly maxAgeMs: number | null;
  readonly trace: CostEvidenceTraceRef;
  readonly invoiceMatchOutcome: ThreeWayMatchOutcome;
  readonly invoiceMatchClassifications: readonly InvoiceDiscrepancyClassification[];
  readonly invoiceEvidenceState: InvoiceEvidenceState;
  readonly quantityBasis: CostQuantityBasisEvidence;
  readonly components: readonly ProcurementCostComponentEvidence[];
  readonly policyRef: CostEvidencePolicyVersionRef;
  readonly provenance: SuppliedEvidenceProvenance;
  readonly submittedBy: ActorId;
  readonly isValuationResult: false;
  readonly isCostLayerCreated: false;
  readonly isFinancialRecognition: false;
  readonly isInventoryPosted: false;
}

// ---------------------------------------------------------------------------
// 3. Reconciliation & Append-Only Correction Evidence Contracts
// ---------------------------------------------------------------------------

export type CostCorrectionKind =
  | 'INVOICE_MATCH_CHANGE'
  | 'SUPPLIER_CREDIT_NOTE'
  | 'GRN_ACCEPTANCE_CORRECTION'
  | 'SUPPLIER_PRICE_DISCREPANCY'
  | 'REJECTED_OR_RETURNED_GOODS'
  | 'SUPERSEDED_EVIDENCE'
  | 'RECONCILIATION_DIFFERENCE';

export interface ProcurementCostCorrectionRecord {
  readonly correctionId: ProcurementCostCorrectionId;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly correctionKind: CostCorrectionKind;
  readonly originalEvidenceId: ProcurementCostEvidenceId;
  readonly supersedesEvidenceId: ProcurementCostEvidenceId | null;
  readonly previousComponentId: ProcurementCostComponentId | null;
  readonly previousMatchOutcome: ThreeWayMatchOutcome | null;
  readonly updatedMatchOutcome: ThreeWayMatchOutcome | null;
  readonly creditNoteId: CreditNoteId | null;
  readonly currency: SupportedCostCurrency | string;
  readonly deltaAmountPaisa: PaisaAmount | null;
  readonly deltaQuantity: ScaledQuantity | null;
  readonly reason: string;
  readonly occurredAtIso: string;
  readonly recordedBy: ActorId;
  readonly supportingDocRefs: readonly string[];
  readonly isFinancialReversal: false;
  readonly isInventoryMovement: false;
  readonly isAccountingAdjustment: false;
}

// ---------------------------------------------------------------------------
// 4. Bridge Output, Exclusion & Aggregation Contracts
// ---------------------------------------------------------------------------

export interface ExcludedCostComponentEvidence {
  readonly evidenceId: ProcurementCostEvidenceId;
  readonly componentId: ProcurementCostComponentId;
  readonly componentClass: ProcurementCostComponentClass;
  readonly reasonCode: CostBridgeErrorCode;
  readonly treatmentStatus: CostAccountingTreatmentDecision;
  readonly explanation: string;
}

export interface IncludedCostComponentSummary {
  readonly evidenceId: ProcurementCostEvidenceId;
  readonly componentId: ProcurementCostComponentId;
  readonly componentClass: ProcurementCostComponentClass;
  readonly p392Category: CostEvidenceCategory;
  readonly currency: SupportedCostCurrency;
  readonly extendedAmountPaisa: PaisaAmount | null;
  readonly trace: CostEvidenceTraceRef;
}

export interface RawEligibleMonetaryAggregation {
  readonly currency: SupportedCostCurrency;
  readonly eligiblePurchasePriceTotalPaisa: PaisaAmount;
  readonly eligiblePoVerifiedOnInvoiceDiscountTotalPaisa: PaisaAmount;
  readonly eligibleFreightEvidenceTotalPaisa: PaisaAmount;
  readonly eligibleNonRecoverableTaxEvidenceTotalPaisa: PaisaAmount;
  readonly excludedComponentCount: number;
  readonly freeGoodsQtyNotValued: ScaledQuantity;
  readonly isNetInventoryCost: false;
  readonly isValuationComputed: false;
  readonly isRoundingPerformed: false;
}

export interface ProcurementCostBridgeRequest {
  readonly bridgeRunId: CostBridgeRunId;
  readonly trustedTenantContext: TenantContext;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null;
  readonly records: readonly ProcurementCostEvidenceRecord[];
  readonly corrections: readonly ProcurementCostCorrectionRecord[];
  readonly expectedPoRevisionsByOrder: Readonly<Record<string, PurchaseOrderRevisionId>>;
  readonly expectedActivePolicyVersion: string;
  readonly referenceTimeIso: string;
  readonly maxAgeMs: number | null;
}

export interface ProcurementCostBridgeSummary {
  readonly bridgeRunId: CostBridgeRunId;
  readonly contractVersion: typeof PROCUREMENT_COST_EVIDENCE_CONTRACT_VERSION;
  readonly p392SchemaVersion: typeof COST_EVIDENCE_SCHEMA_VERSION;
  readonly tenantId: TenantId;
  readonly outcome: CostBridgeEligibilityOutcome;
  readonly includedComponents: readonly IncludedCostComponentSummary[];
  readonly excludedComponents: readonly ExcludedCostComponentEvidence[];
  readonly validatedCorrectionCount: number;
  readonly rawAggregation: RawEligibleMonetaryAggregation | null;
  readonly p392Snapshot: NormalizedCostEvidenceSnapshot | null;
  readonly p392Quality: CostEvidenceQualitySummary | null;
  readonly p392Findings: readonly CostEvidenceFinding[];
  readonly unresolvedPolicyComponentIds: readonly ProcurementCostComponentId[];
  readonly duplicateCheckScope: 'LOCAL_CALLER_SUPPLIED_ONLY';
  readonly isGloballyAuthoritativeDuplicateCheck: false;
  readonly isValuationResult: false;
  readonly isCostLayerCreated: false;
  readonly isFinancialRecognition: false;
  readonly isAccountsPayablePosted: false;
  readonly isSupplierPaymentAuthorized: false;
  readonly isInventoryPosted: false;
  readonly modifiesP39Authority: false;
  readonly rolePermissionMatrixVerified: false;
}
