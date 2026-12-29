/**
 * P9.10 — Pricing, Schemes & Credit Integration Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript integration contracts connecting
 * P9.09 mobile van sales order intents with existing P6 pricing, scheme,
 * discount, and credit/exposure authorities.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Catalogue & Units: `ProductId` (`./catalogue.ts`), `UnitId`, `UnitDimension` (`./catalogueTaxonomy.ts`)
 * - Quantities, Money & Constants: `ScaledQuantity` (`./quantity.ts`), `PaisaAmount` (`./money.ts`),
 *   `SupportedCostCurrency` (`./costEvidenceContracts.ts`), `AiAuthorityLevel`, `DomainId`
 * - P3.7.2-C2: `CapacityDimension` (`./vanLoadPlanningContracts.ts`)
 * - P5 Identity: `PartyId`, `CustomerId` (`./partyIdentityContracts.ts`), `OutletId` (`./outletIdentityContracts.ts`)
 * - P6 Pricing & Credit (reference-only): `DiscountStackingMode`, `PRICING_INTEGRITY_ALGORITHM`,
 *   `SALES_PRICING_ENGINE_VERSION` (`./salesPricingEngine.ts`), `CreditDecisionOutcome`,
 *   `SALES_CREDIT_ENGINE_VERSION` (`./salesCreditEngine.ts`), `SalesApprovalRefId`,
 *   `SalesDiscountSnapshotId`, `SalesPriceSnapshotId`, `SalesTaxSnapshotId` (`./salesOrderContracts.ts`),
 *   `SchemeApplicationId`, `SchemeRuleId` (`./supplierCommercialOfferContracts.ts`)
 * - P8 / P9.02 / P9.04 / P9.09: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`), `AdapterAvailabilityState`,
 *   `VanSaleMode`, `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`), `CustomerRefVerificationState`,
 *   `CustomerSalesInteractionId`, `MobileSalesCartLineId`, `MobileSalesOrderIntentId`, `MobileSalesSessionId`
 * - P7 Authority Map: `WAREHOUSE_AUTHORITY_MAP`
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - P6 remains the ONLY authority for pricing, schemes, discounts, credit, exposure, and orders.
 * - `READY_FOR_P6_REVALIDATION` NEVER means approved order, authorized credit, or posted transaction.
 * - NEVER calculates authoritative prices, decides scheme eligibility, overrides blocked customers,
 *   duplicates Khata/receivable ledgers, allocates stock, or posts financials.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId } from './constants.ts';
import type { SupportedCostCurrency } from './costEvidenceContracts.ts';
import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { CustomerRefVerificationState } from './routeTerritoryContracts.ts';
import type { CreditDecisionOutcome } from './salesCreditEngine.ts';
import type {
  SalesApprovalRefId,
  SalesDiscountSnapshotId,
  SalesPriceSnapshotId,
  SalesTaxSnapshotId,
} from './salesOrderContracts.ts';
import type { DiscountStackingMode } from './salesPricingEngine.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import type { SchemeApplicationId, SchemeRuleId } from './supplierCommercialOfferContracts.ts';
import type { CapacityDimension } from './vanLoadPlanningContracts.ts';
import type {
  CustomerSalesInteractionId,
  MobileSalesCartLineId,
  MobileSalesOrderIntentId,
  MobileSalesSessionId,
} from './vanMobileSalesContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type VanSaleMode,
} from './vanSalesContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

// ---------------------------------------------------------------------------
// Version, Caps & Governance Non-Claims
// ---------------------------------------------------------------------------

export const VAN_COMMERCIAL_INTEGRATION_VERSION = 'p9.10.v1' as const;
export const VAN_COMMERCIAL_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VAN_COMMERCIAL_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_COMMERCIAL_LINES = 500 as const;
export const MAX_COMMERCIAL_SCHEMES_PER_LINE = 10 as const;
export const MAX_COMMERCIAL_EVIDENCE_AGE_MINUTES_CAP = 1_440 as const; // 24 hours
export const MAX_COMMERCIAL_REASON_LENGTH = 256 as const;

export const COMMERCIAL_INTEGRATION_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.10 contracts and validators integrate P9.09 mobile sales intents with P6 pricing, scheme, and credit references ONLY. READY_FOR_P6_REVALIDATION never approves an order, authorizes credit, or posts transactions. Live P6 authority services, policy ratification (P6-OD-01..10), persistence, and concurrency locking remain blocked by IR-01 / RC-DB-01 / RC-IDEM-01 / MW-GAP-10 / WAREHOUSE_POSTING_DISABLED.' as const;

export const VAN_COMMERCIAL_INTEGRATION_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  calculatesAuthoritativePrices: false as const,
  decidesSchemeEligibility: false as const,
  authorizesDiscountOverride: false as const,
  approvesCredit: false as const,
  overridesBlockedCustomer: false as const,
  ownsKhataOrReceivableLedger: false as const,
  createsAuthoritativeOrder: false as const,
  allocatesOrReservesStock: false as const,
  postsPaymentOrFinancials: false as const,
  enablesWarehousePosting: false as const,
  isLiveP6ServiceConnected: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const COMMERCIAL_INTEGRATION_PERMISSIONS = Object.freeze({
  ASSESSMENT_READ: `${DomainId.CoreDistribution}:van:commercial:read` as PermissionCode,
  ASSESSMENT_EVALUATE: `${DomainId.CoreDistribution}:van:commercial:evaluate` as PermissionCode,
  OVERRIDE_REFERENCE: `${DomainId.CoreDistribution}:van:commercial:override_ref` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.10-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const commercialAssessmentIdBrand: unique symbol;
declare const commercialIntegrationOpIdBrand: unique symbol;
declare const pricingRequestRefIdBrand: unique symbol;
declare const creditAssessmentRefIdBrand: unique symbol;
declare const discountQuotationRefIdBrand: unique symbol;
declare const schemeEligibilityEvidenceIdBrand: unique symbol;

export type CommercialAssessmentId = string & { readonly [commercialAssessmentIdBrand]: true };
export type CommercialIntegrationOpId = string & {
  readonly [commercialIntegrationOpIdBrand]: true;
};
export type PricingRequestRefId = string & { readonly [pricingRequestRefIdBrand]: true };
export type CreditAssessmentRefId = string & { readonly [creditAssessmentRefIdBrand]: true };
export type DiscountQuotationRefId = string & { readonly [discountQuotationRefIdBrand]: true };
export type SchemeEligibilityEvidenceId = string & {
  readonly [schemeEligibilityEvidenceIdBrand]: true;
};

export const asCommercialAssessmentId = (v: string): CommercialAssessmentId =>
  v as CommercialAssessmentId;
export const asCommercialIntegrationOpId = (v: string): CommercialIntegrationOpId =>
  v as CommercialIntegrationOpId;
export const asPricingRequestRefId = (v: string): PricingRequestRefId =>
  v as PricingRequestRefId;
export const asCreditAssessmentRefId = (v: string): CreditAssessmentRefId =>
  v as CreditAssessmentRefId;
export const asDiscountQuotationRefId = (v: string): DiscountQuotationRefId =>
  v as DiscountQuotationRefId;
export const asSchemeEligibilityEvidenceId = (v: string): SchemeEligibilityEvidenceId =>
  v as SchemeEligibilityEvidenceId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum VanCommercialIntegrationErrorCode {
  MalformedInput = 'VCI_MALFORMED_INPUT',
  HostileInput = 'VCI_HOSTILE_INPUT',
  PayloadOversized = 'VCI_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VCI_INVALID_IDENTIFIER',
  CrossTenantReference = 'VCI_CROSS_TENANT_REFERENCE',
  CrossSessionEvidenceReuse = 'VCI_CROSS_SESSION_EVIDENCE_REUSE',
  MissingAuthorityContext = 'VCI_MISSING_AUTHORITY_CONTEXT',
  AuthorityUnavailable = 'VCI_AUTHORITY_UNAVAILABLE',
  CustomerMismatch = 'VCI_CUSTOMER_MISMATCH',
  CustomerIdentityUnverified = 'VCI_CUSTOMER_IDENTITY_UNVERIFIED',
  CustomerBlocked = 'VCI_CUSTOMER_BLOCKED',
  InvalidProduct = 'VCI_INVALID_PRODUCT',
  InvalidQuantity = 'VCI_INVALID_QUANTITY',
  InvalidUnitDimension = 'VCI_INVALID_UNIT_DIMENSION',
  InvalidCurrency = 'VCI_INVALID_CURRENCY',
  InvalidMonetaryPrecision = 'VCI_INVALID_MONETARY_PRECISION',
  InvalidDate = 'VCI_INVALID_DATE',
  InvalidTimestamp = 'VCI_INVALID_TIMESTAMP',
  InvalidValidityWindow = 'VCI_INVALID_VALIDITY_WINDOW',
  MissingPricingEvidence = 'VCI_MISSING_PRICING_EVIDENCE',
  InvalidQuotationRef = 'VCI_INVALID_QUOTATION_REF',
  ExpiredQuotation = 'VCI_EXPIRED_QUOTATION',
  StaleQuotation = 'VCI_STALE_QUOTATION',
  PricingMismatch = 'VCI_PRICING_MISMATCH',
  InvalidSchemeRef = 'VCI_INVALID_SCHEME_REF',
  SchemeConflict = 'VCI_SCHEME_CONFLICT',
  SchemeSuperseded = 'VCI_SCHEME_SUPERSEDED',
  UnverifiedSchemeStacking = 'VCI_UNVERIFIED_SCHEME_STACKING',
  UnauthorizedDiscountOverride = 'VCI_UNAUTHORIZED_DISCOUNT_OVERRIDE',
  MissingCreditAssessment = 'VCI_MISSING_CREDIT_ASSESSMENT',
  StaleCreditAssessment = 'VCI_STALE_CREDIT_ASSESSMENT',
  ExpiredCreditAssessment = 'VCI_EXPIRED_CREDIT_ASSESSMENT',
  InvalidCreditRestriction = 'VCI_INVALID_CREDIT_RESTRICTION',
  CreditBlocked = 'VCI_CREDIT_BLOCKED',
  DuplicateOperationId = 'VCI_DUPLICATE_OPERATION_ID',
  IdempotencyPayloadConflict = 'VCI_IDEMPOTENCY_PAYLOAD_CONFLICT',
  CommercialAuthorityForbidden = 'VCI_COMMERCIAL_AUTHORITY_FORBIDDEN',
  OrderAuthorityForbidden = 'VCI_ORDER_AUTHORITY_FORBIDDEN',
  StockAuthorityForbidden = 'VCI_STOCK_AUTHORITY_FORBIDDEN',
  FinancialPostingForbidden = 'VCI_FINANCIAL_POSTING_FORBIDDEN',
  ClientAuthClaimForbidden = 'VCI_CLIENT_AUTH_CLAIM_FORBIDDEN',
  NonClaimBoundaryViolation = 'VCI_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type UnifiedCommercialAssessmentStatus =
  | 'NOT_ASSESSED'
  | 'AUTHORITY_UNAVAILABLE'
  | 'BLOCKED'
  | 'INCOMPLETE'
  | 'READY_FOR_P6_REVALIDATION';

export type CommercialDomainCheckStatus =
  | 'ok'
  | 'incomplete'
  | 'blocked'
  | 'authority_unavailable'
  | 'not_assessed';

export type SchemeIntegrationOutcome =
  | 'eligible'
  | 'ineligible'
  | 'conflicting'
  | 'superseded'
  | 'pending_policy'
  | 'unavailable';

export type CreditRestrictionStatus = 'none' | 'hold' | 'blocked' | 'pending_review' | 'unknown';

// ---------------------------------------------------------------------------
// Pricing Integration Contracts (P6 Reference Only)
// ---------------------------------------------------------------------------

export interface PricingIntegrationRequestRef {
  readonly pricingRequestRefId: PricingRequestRefId;
  readonly tenantId: TenantId;
  readonly sessionId: MobileSalesSessionId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  /** Exact `BigInt` scaled quantity (`> 0n`, never float). */
  readonly quantity: ScaledQuantity;
  readonly effectiveDateIso: string;
  readonly currency: SupportedCostCurrency;
  readonly requestedAtUtc: string;
}

export interface PricingEvidenceRecord {
  readonly requestRef: PricingIntegrationRequestRef;
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly taxSnapshotId: SalesTaxSnapshotId | null;
  /** Exact integer paisa (`>= 0n`, never float). */
  readonly quotedUnitPricePaisa: PaisaAmount;
  readonly p6EngineVersion: string;
  readonly integrityAlgorithm: string;
  readonly quoteDigestSha256: string;
  readonly isPolicyRatified: boolean;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly provenanceRef: string;
  readonly availabilityState: AdapterAvailabilityState;
  readonly rejectionCode: string | null;
  readonly authorizesPricing: false;
  readonly isAuthoritativePriceCalculation: false;
}

// ---------------------------------------------------------------------------
// Scheme & Discount Integration Contracts (P6 Reference Only)
// ---------------------------------------------------------------------------

export interface SchemeIntegrationRef {
  readonly schemeEligibilityId: SchemeEligibilityEvidenceId;
  readonly schemeRuleId: SchemeRuleId | null;
  readonly schemeApplicationId: SchemeApplicationId | null;
  readonly discountSnapshotId: SalesDiscountSnapshotId | null;
  readonly discountQuotationRefId: DiscountQuotationRefId | null;
  readonly tenantId: TenantId;
  readonly sessionId: MobileSalesSessionId;
  readonly productId: ProductId;
  readonly currency: SupportedCostCurrency;
  readonly outcome: SchemeIntegrationOutcome;
  readonly exclusivityGroupKey: string | null;
  readonly stackingMode: DiscountStackingMode | null;
  readonly stackingPolicyVerified: boolean;
  /** Exact integer paisa (`>= 0n`, never float). */
  readonly referencedDiscountPaisa: PaisaAmount;
  readonly overrideRequested: boolean;
  readonly overrideApprovalRefId: SalesApprovalRefId | null;
  readonly overrideApprovedByActorId: ActorId | null;
  readonly rejectionReason: string | null;
  readonly supersededBySchemeEligibilityId: SchemeEligibilityEvidenceId | null;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly provenanceRef: string;
  readonly availabilityState: AdapterAvailabilityState;
  readonly authorizesDiscount: false;
  readonly decidesEligibility: false;
}

// ---------------------------------------------------------------------------
// Credit & Exposure Integration Contracts (P6 Reference Only)
// ---------------------------------------------------------------------------

export interface CreditIntegrationRecord {
  readonly creditAssessmentRefId: CreditAssessmentRefId;
  readonly tenantId: TenantId;
  readonly sessionId: MobileSalesSessionId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly currency: SupportedCostCurrency;
  readonly p6EngineVersion: string;
  readonly decisionOutcome: CreditDecisionOutcome;
  readonly creditLimitRefPaisa: PaisaAmount | null;
  readonly outstandingBalanceObservedPaisa: PaisaAmount | null;
  readonly projectedExposurePaisa: PaisaAmount | null;
  readonly restrictionStatus: CreditRestrictionStatus;
  readonly availabilityState: AdapterAvailabilityState;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly provenanceRef: string;
  readonly authorizesCredit: false;
  readonly overridesBlockedCustomer: false;
  readonly isDuplicateKhataLedger: false;
}

// ---------------------------------------------------------------------------
// Unified Commercial Assessment Contracts
// ---------------------------------------------------------------------------

export interface CommercialLineAssessmentInput {
  readonly cartLineId: MobileSalesCartLineId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly capacityDimension: CapacityDimension | null;
  /** Exact `BigInt` scaled quantity (`> 0n`). */
  readonly quantity: ScaledQuantity;
  readonly pricingEvidence: PricingEvidenceRecord | null;
  readonly schemes: readonly SchemeIntegrationRef[];
}

export interface UnifiedCommercialAssessmentInput {
  readonly contractVersion: typeof VAN_COMMERCIAL_INTEGRATION_VERSION;
  readonly assessmentId: CommercialAssessmentId;
  readonly tenantId: TenantId;
  readonly sessionId: MobileSalesSessionId;
  readonly interactionId: CustomerSalesInteractionId;
  readonly orderIntentId: MobileSalesOrderIntentId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly saleMode: VanSaleMode;
  readonly currency: SupportedCostCurrency;
  readonly effectiveDateIso: string;
  readonly lines: readonly CommercialLineAssessmentInput[];
  readonly creditRecord: CreditIntegrationRecord | null;
  readonly version: number;
  readonly createsAuthoritativeOrder: false;
  readonly allocatesOrReservesStock: false;
  readonly postsPaymentOrFinancials: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
}

export interface CommercialAuthorityAvailability {
  readonly p5CustomerIdentityAuthority: AdapterAvailabilityState;
  readonly p6PricingAuthority: AdapterAvailabilityState;
  readonly p6SchemeAuthority: AdapterAvailabilityState;
  readonly p6CreditAuthority: AdapterAvailabilityState;
  readonly p6PolicyAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
}

export interface CommercialIntegrationIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operationId: CommercialIntegrationOpId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
}
