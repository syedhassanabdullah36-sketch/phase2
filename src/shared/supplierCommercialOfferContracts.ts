/**
 * DISTROVA — P4.4: Pure, Deterministic Supplier Offers, Price Lists, Schemes
 * & Lead-Time Contracts.
 *
 * Schema Version: `p4.4.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `SupplierId`, `ProductId` (`./catalogue.ts`)
 * - `UnitId`, `PackagingId`, `UnitDimension`, `ExactRational`, `SerializedRational` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `PaisaAmount`, `RoundingMode` (`./money.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `SUPPORTED_COST_CURRENCY`, `NeutralExactDecimalRate`, `CostEvidenceAvailabilityState` (`./costEvidenceContracts.ts`)
 * - `ApprovalId`, `SupplierOfferId`, `MoqPackConstraint`, `FreightChargeEvidence`,
 *   `TaxLineEvidence`, `LeadTimeCommitmentEvidence`, `ProcurementOwnerDecisionId`,
 *   `UnresolvedPolicyInput`, `PROCUREMENT_INHERITED_OWNER_DECISIONS` (`./procurementContracts.ts`)
 * - `EffectiveDateWindow`, `SuppliedEvidenceProvenance`, `SupplierProductMappingRecord` (`./supplierIdentityContracts.ts`)
 * - `TenantId`, `ActorId` (`./security.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.4):
 * - Pure contracts and deterministic governance metadata ONLY.
 * - ZERO database, SQL, ORM, migrations, repositories, HTTP APIs, or UI.
 * - ZERO automatic supplier selection, unapproved scheme application, or PO commitment.
 * - ZERO invoice, AP, GL, tax-calculation, or valuation authorities.
 * - ZERO invented stacking, tax-inclusion, discount-order, free-goods allocation,
 *   freight allocation, precision, rounding, or tolerance defaults.
 * - `OD-01`–`OD-10` remain explicitly `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED`.
 */

import type { ProductId, SupplierId } from './catalogue.ts';
import type {
  ExactRational,
  PackagingId,
  SerializedRational,
  UnitDimension,
  UnitId,
} from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import type {
  CostEvidenceAvailabilityState,
  NeutralExactDecimalRate,
  SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type { PaisaAmount, RoundingMode } from './money.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type ApprovalId,
  type FreightChargeEvidence,
  type LeadTimeCommitmentEvidence,
  type MoqPackConstraint,
  type ProcurementOwnerDecisionId,
  type SupplierOfferId,
  type TaxLineEvidence,
  type UnresolvedPolicyInput,
} from './procurementContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { TenantId } from './security.ts';
import type {
  EffectiveDateWindow,
  SuppliedEvidenceProvenance,
  SupplierProductMappingRecord,
} from './supplierIdentityContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const COMMERCIAL_OFFER_CONTRACT_VERSION = 'p4.4.v1' as const;

export const MAX_OFFER_COLLECTION_SIZE = 500 as const;

export interface CommercialOfferNonClaims {
  readonly isPersisted: false;
  readonly isSupplierMasterAuthority: false;
  readonly isOfferExecutionAuthority: false;
  readonly isValuationOrCostingAuthority: false;
  readonly isInvoiceOrApAuthority: false;
  readonly isTaxCalculationAuthority: false;
  readonly isGlAuthority: false;
  readonly isInventoryAuthority: false;
  readonly canSelectSupplierAutomatically: false;
  readonly canApplyUnapprovedScheme: false;
  readonly canCommitPurchaseOrder: false;
  readonly isCalibratedPrediction: false;
  readonly isLiveDeliveryTracking: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const COMMERCIAL_OFFER_NON_CLAIMS: CommercialOfferNonClaims = Object.freeze({
  isPersisted: false,
  isSupplierMasterAuthority: false,
  isOfferExecutionAuthority: false,
  isValuationOrCostingAuthority: false,
  isInvoiceOrApAuthority: false,
  isTaxCalculationAuthority: false,
  isGlAuthority: false,
  isInventoryAuthority: false,
  canSelectSupplierAutomatically: false,
  canApplyUnapprovedScheme: false,
  canCommitPurchaseOrder: false,
  isCalibratedPrediction: false,
  isLiveDeliveryTracking: false,
  rolePermissionMatrixVerified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const COMMERCIAL_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const COMMERCIAL_UNRESOLVED_POLICY_TOPICS = Object.freeze([
  'scheme_stacking_exclusivity',
  'tax_inclusion_exclusion',
  'discount_application_ordering',
  'free_goods_cost_allocation',
  'freight_allocation',
  'unit_cost_precision',
  'rounding_mode',
  'approval_thresholds_and_tolerances',
  'lead_time_day_basis',
] as const);

export type CommercialUnresolvedPolicyTopic =
  (typeof COMMERCIAL_UNRESOLVED_POLICY_TOPICS)[number];

// ---------------------------------------------------------------------------
// Branded P4.4 Document IDs (Reuses SupplierId, ProductId, SupplierOfferId)
// ---------------------------------------------------------------------------

declare const priceListIdBrand: unique symbol;
declare const priceListRevisionIdBrand: unique symbol;
declare const schemeRuleIdBrand: unique symbol;
declare const schemeApplicationIdBrand: unique symbol;
declare const leadTimeEvidenceIdBrand: unique symbol;

export type PriceListId = string & { readonly [priceListIdBrand]: true };
export type PriceListRevisionId = string & { readonly [priceListRevisionIdBrand]: true };
export type SchemeRuleId = string & { readonly [schemeRuleIdBrand]: true };
export type SchemeApplicationId = string & { readonly [schemeApplicationIdBrand]: true };
export type LeadTimeEvidenceId = string & { readonly [leadTimeEvidenceIdBrand]: true };

export const asPriceListId = (v: string): PriceListId => v as PriceListId;
export const asPriceListRevisionId = (v: string): PriceListRevisionId => v as PriceListRevisionId;
export const asSchemeRuleId = (v: string): SchemeRuleId => v as SchemeRuleId;
export const asSchemeApplicationId = (v: string): SchemeApplicationId => v as SchemeApplicationId;
export const asLeadTimeEvidenceId = (v: string): LeadTimeEvidenceId => v as LeadTimeEvidenceId;

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result Envelope
// ---------------------------------------------------------------------------

export enum CommercialOfferErrorCode {
  MalformedInput = 'OFFER_MALFORMED_INPUT',
  PrototypePollutionKey = 'OFFER_PROTOTYPE_POLLUTION_KEY',
  CollectionLimitExceeded = 'OFFER_COLLECTION_LIMIT_EXCEEDED',
  TenantMismatch = 'OFFER_TENANT_MISMATCH',
  TenantContextUnverified = 'OFFER_TENANT_CONTEXT_UNVERIFIED',
  SupplierMismatch = 'OFFER_SUPPLIER_MISMATCH',
  ProductMismatch = 'OFFER_PRODUCT_MISMATCH',
  WarehouseMismatch = 'OFFER_WAREHOUSE_MISMATCH',
  InvalidDateRange = 'OFFER_INVALID_DATE_RANGE',
  OverlappingPriceListPeriod = 'OFFER_OVERLAPPING_PRICE_LIST_PERIOD',
  OfferExpired = 'OFFER_EXPIRED',
  OfferNotYetValid = 'OFFER_NOT_YET_VALID',
  UnsupportedCurrency = 'OFFER_UNSUPPORTED_CURRENCY',
  MissingProvenance = 'OFFER_MISSING_PROVENANCE',
  InvalidPackConversion = 'OFFER_INVALID_PACK_CONVERSION',
  MoqViolation = 'OFFER_MOQ_VIOLATION',
  OrderMultipleViolation = 'OFFER_ORDER_MULTIPLE_VIOLATION',
  InvalidTierBracket = 'OFFER_INVALID_TIER_BRACKET',
  InvalidSchemeThreshold = 'OFFER_INVALID_SCHEME_THRESHOLD',
  FreeGoodsCapExceeded = 'OFFER_FREE_GOODS_CAP_EXCEEDED',
  DuplicateBonusClaim = 'OFFER_DUPLICATE_BONUS_CLAIM',
  SchemeStackingConflict = 'OFFER_SCHEME_STACKING_CONFLICT',
  UnapprovedScheme = 'OFFER_UNAPPROVED_SCHEME',
  FreeGoodsConflatedWithPaid = 'OFFER_FREE_GOODS_CONFLATED_WITH_PAID',
  CommercialComponentMismatch = 'OFFER_COMMERCIAL_COMPONENT_MISMATCH',
  MissingTaxEvidence = 'OFFER_MISSING_TAX_EVIDENCE',
  UnresolvedPolicyRequired = 'OFFER_UNRESOLVED_POLICY_REQUIRED',
  UnresolvedOwnerDecision = 'OFFER_UNRESOLVED_OWNER_DECISION',
  InvalidLeadTimeWindow = 'OFFER_INVALID_LEAD_TIME_WINDOW',
  InvalidLeadTimeRange = 'OFFER_INVALID_LEAD_TIME_RANGE',
  ClaimedPredictionOrTracking = 'OFFER_CLAIMED_PREDICTION_OR_TRACKING',
  QuantityOverflow = 'OFFER_QUANTITY_OVERFLOW',
  InvalidMoneyOrQuantity = 'OFFER_INVALID_MONEY_OR_QUANTITY',
}

export enum CommercialFindingSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface CommercialOfferFinding {
  readonly code: CommercialOfferErrorCode;
  readonly severity: CommercialFindingSeverity;
  readonly field: string;
  readonly message: string;
  readonly policyRef?: ProcurementOwnerDecisionId | CommercialUnresolvedPolicyTopic | null;
}

export interface CommercialValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly status: 'VALID' | 'INVALID' | 'UNRESOLVED_POLICY_REQUIRED';
  readonly value: TValue | null;
  readonly findings: readonly CommercialOfferFinding[];
  readonly contractVersion: typeof COMMERCIAL_OFFER_CONTRACT_VERSION;
  readonly nonClaims: CommercialOfferNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Price Lists & Supplier Commercial Offers
// ---------------------------------------------------------------------------

export type OfferPriceLevel = 'unit' | 'pack' | 'carton' | 'case';

export enum SupplierOfferLifecycleStatus {
  Draft = 'draft',
  Active = 'active',
  Superseded = 'superseded',
  Expired = 'expired',
  Withdrawn = 'withdrawn',
}

export interface OfferLevelPriceEntry {
  readonly level: OfferPriceLevel;
  readonly unitId: UnitId;
  readonly packagingId: PackagingId | null;
  readonly unitDimension: UnitDimension;
  readonly baseQtyPerLevel: ExactRational | SerializedRational;
  readonly exactProductRequired: boolean;
  readonly roundingMode: RoundingMode | null;
  readonly pricePaisa: PaisaAmount | null;
  readonly exactUnitRate: NeutralExactDecimalRate | null;
  readonly currency: SupportedCostCurrency | string;
}

export interface SupplierPriceListRecord {
  readonly priceListId: PriceListId;
  readonly revisionId: PriceListRevisionId;
  readonly revisionNumber: number;
  readonly supersededRevisionId: PriceListRevisionId | null;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly currency: SupportedCostCurrency | string;
  readonly status: SupplierOfferLifecycleStatus;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly provenance: SuppliedEvidenceProvenance;
  readonly isAuthoritativeMaster: false;
}

export interface TieredQuantityPriceBracket {
  readonly minBaseQty: ScaledQuantity;
  readonly maxBaseQty: ScaledQuantity | null;
  readonly unitPricePaisa: PaisaAmount | null;
  readonly exactUnitRate: NeutralExactDecimalRate | null;
  readonly currency: SupportedCostCurrency | string;
}

export interface SupplierCommercialOfferRecord {
  readonly offerId: SupplierOfferId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly productId: ProductId;
  readonly warehouseId: WarehouseId | null;
  readonly baseUnitId: UnitId;
  readonly productMappingRef: SupplierProductMappingRecord | null;
  readonly priceListId: PriceListId;
  readonly priceListRevisionId: PriceListRevisionId;
  readonly currency: SupportedCostCurrency | string;
  readonly levelPrices: readonly OfferLevelPriceEntry[];
  readonly moqConstraint: MoqPackConstraint;
  readonly tierPricing: readonly TieredQuantityPriceBracket[];
  readonly effectiveWindow: EffectiveDateWindow;
  readonly status: SupplierOfferLifecycleStatus;
  readonly provenance: SuppliedEvidenceProvenance;
  readonly fxPolicyRef: UnresolvedPolicyInput<string> | null;
  readonly unitCostPrecisionPolicyRef: UnresolvedPolicyInput<string>;
  readonly isOfferExecutionAuthority: false;
}

// ---------------------------------------------------------------------------
// 2. FMCG Schemes, Free Goods & Stacking Evidence
// ---------------------------------------------------------------------------

export enum SchemeKind {
  BuyXGetY = 'buy_x_get_y',
  BonusStockFlat = 'bonus_stock_flat',
  ThresholdQuantityFree = 'threshold_quantity_free',
  FixedDiscount = 'fixed_discount',
  PercentageDiscount = 'percentage_discount',
  TieredQuantityPrice = 'tiered_quantity_price',
  MixedProductBundle = 'mixed_product_bundle',
}

export interface SchemeStackingPolicyInput {
  readonly resolutionState:
    | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
    | 'EXPLICIT_CALLER_SUPPLIED';
  readonly mode: 'STACKABLE' | 'EXCLUSIVE_SINGLE_MANUAL' | 'GROUP_EXCLUSIVE' | null;
  readonly exclusivityGroupKey: string | null;
  readonly signOffEvidenceRef: string | null;
}

export interface SupplierSchemeRuleRecord {
  readonly schemeRuleId: SchemeRuleId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly eligibleProductIds: readonly ProductId[];
  readonly kind: SchemeKind;
  readonly effectiveWindow: EffectiveDateWindow;
  readonly triggerMinBaseQty: ScaledQuantity;
  readonly freeBaseQtyPerTrigger: ScaledQuantity;
  readonly maxFreeBaseQtyCap: ScaledQuantity | null;
  readonly fixedDiscountPaisa: PaisaAmount | null;
  readonly percentageDiscountRate: NeutralExactDecimalRate | null;
  readonly stackingPolicy: SchemeStackingPolicyInput;
  readonly freeGoodsCostAllocationPolicyRef: UnresolvedPolicyInput<string>;
  readonly approvedByRef: ApprovalId | null;
  readonly provenance: SuppliedEvidenceProvenance;
}

/**
 * Records claimed/evaluated scheme application while strictly separating
 * purchased, free, accepted, and rejected quantities.
 */
export interface SchemeApplicationRecord {
  readonly applicationId: SchemeApplicationId;
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly offerId: SupplierOfferId;
  readonly schemeRuleId: SchemeRuleId;
  readonly productId: ProductId;
  readonly purchasedBaseQty: ScaledQuantity;
  readonly claimedFreeBaseQty: ScaledQuantity;
  readonly acceptedBaseQty: ScaledQuantity;
  readonly rejectedBaseQty: ScaledQuantity;
  readonly discountAmountPaisa: PaisaAmount;
  readonly approvalRef: ApprovalId | null;
  readonly treatsFreeGoodsAsPaidInventory: false;
  readonly costAllocationPolicyRef: UnresolvedPolicyInput<string>;
}

// ---------------------------------------------------------------------------
// 3. Commercial Price Composition (Deterministic Input Contract ONLY)
// ---------------------------------------------------------------------------

export interface OtherChargeEvidence {
  readonly chargeCode: string;
  readonly description: string;
  readonly currency: SupportedCostCurrency | string;
  readonly amountPaisa: PaisaAmount;
  readonly policyRef: UnresolvedPolicyInput<string> | null;
}

export interface CommercialPriceCompositionInput {
  readonly tenantId: TenantId;
  readonly supplierId: SupplierId;
  readonly offerId: SupplierOfferId;
  readonly currency: SupportedCostCurrency | string;
  readonly basePricePaisa: PaisaAmount;
  readonly lineDiscountPaisa: PaisaAmount;
  readonly schemeBenefitPaisa: PaisaAmount;
  readonly freightCharges: readonly FreightChargeEvidence[];
  readonly taxLines: readonly TaxLineEvidence[];
  readonly taxEvidenceState: CostEvidenceAvailabilityState;
  readonly otherCharges: readonly OtherChargeEvidence[];
  readonly expectedPayablePaisa: PaisaAmount | null;
  readonly discountOrderingPolicyRef: UnresolvedPolicyInput<string>;
  readonly taxInclusionPolicyRef: UnresolvedPolicyInput<string>;
  readonly freightAllocationPolicyRef: UnresolvedPolicyInput<string>;
  readonly freeGoodsAllocationPolicyRef: UnresolvedPolicyInput<string>;
  readonly roundingPolicyRef: UnresolvedPolicyInput<RoundingMode>;
  readonly isInvoiceOrGlAuthority: false;
}

export interface CommercialPriceCompositionSummary {
  readonly basePricePaisa: PaisaAmount;
  readonly totalDiscountAndSchemePaisa: PaisaAmount;
  readonly totalFreightPaisa: PaisaAmount;
  readonly totalTaxEvidencePaisa: PaisaAmount;
  readonly totalOtherChargesPaisa: PaisaAmount;
  readonly computedNetTotalPaisa: PaisaAmount;
  readonly varianceVsExpectedPaisa: PaisaAmount | null;
}

// ---------------------------------------------------------------------------
// 4. Lead-Time & Delivery Commitments (Non-Predictive Evidence Only)
// ---------------------------------------------------------------------------

export type LeadTimeDayBasis = 'calendar_days' | 'business_days' | 'unresolved';

export type LeadTimeEvidenceKind =
  | 'supplier_promised'
  | 'historical_observed'
  | 'revised_commitment';

export type LeadTimeCommitmentStatus =
  | 'on_track'
  | 'delayed'
  | 'missed'
  | 'revised'
  | 'unknown';

export interface LeadTimeCommitmentRecord {
  readonly leadTimeEvidenceId: LeadTimeEvidenceId;
  readonly tenantId: TenantId;
  readonly commitmentRef: LeadTimeCommitmentEvidence;
  readonly evidenceKind: LeadTimeEvidenceKind;
  readonly dayBasis: LeadTimeDayBasis;
  readonly dayBasisPolicyRef: UnresolvedPolicyInput<LeadTimeDayBasis>;
  readonly warehouseId: WarehouseId;
  readonly expectedDispatchWindow: EffectiveDateWindow;
  readonly expectedDeliveryWindow: EffectiveDateWindow;
  readonly minDays: number;
  readonly committedDays: number;
  readonly maxDays: number;
  readonly status: LeadTimeCommitmentStatus;
  readonly confidenceState: 'EXPLICIT_LOW' | 'EXPLICIT_MEDIUM' | 'EXPLICIT_HIGH' | 'UNAVAILABLE';
  readonly completenessState: CostEvidenceAvailabilityState;
  readonly revisionReason: string | null;
  readonly provenance: SuppliedEvidenceProvenance;
  readonly isCalibratedPrediction: false;
  readonly isLiveDeliveryTracking: false;
}
