/**
 * P9.09 — Mobile Van Sales Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts for the DISTROVA mobile
 * van-sales interaction and order-intent workflow.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Catalogue & Units: `ProductId` (`./catalogue.ts`), `UnitId`, `UnitDimension` (`./catalogueTaxonomy.ts`)
 * - Quantities, Money & Constants: `ScaledQuantity` (`./quantity.ts`), `PaisaAmount` (`./money.ts`),
 *   `SupportedCostCurrency` (`./costEvidenceContracts.ts`), `AiAuthorityLevel`, `DomainId`, `QUANTITY_SCALE`
 * - P3.7.2-B / C2: `VehicleRefId` (`./custodyContracts.ts`), `CapacityDimension` (`./vanLoadPlanningContracts.ts`)
 * - P5 Identity: `PartyId`, `CustomerId` (`./partyIdentityContracts.ts`), `OutletId` (`./outletIdentityContracts.ts`)
 * - P6 Commercial Authorities (reference-only): `SalesOrderId`, `SalesPriceSnapshotId`,
 *   `SalesDiscountSnapshotId`, `SalesTaxSnapshotId` (`./salesOrderContracts.ts`),
 *   `CreditDecisionOutcome` (`./salesCreditEngine.ts`),
 *   `SchemeRuleId`, `SchemeApplicationId` (`./supplierCommercialOfferContracts.ts`)
 * - P8 Offline / Lock Metadata: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`), `DeliveryOfflineOpId` (`./deliveryContracts.ts`)
 * - P9.02 Van Sales: `CustomerVisitId`, `RouteVersionId`, `SalesTerritoryId`, `VanTripId`,
 *   `VanSaleRequestId`, `VanSaleMode`, `AdapterAvailabilityState`, `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`)
 * - P9.03 Fleet: `DriverAssignmentRef`, `SalesmanAssignmentRef`, `FleetActorCategory`
 * - P9.04 Route: `CustomerRefVerificationState`
 * - P9.05 Visit: `OfflineSyncState`
 * - P9.08 Readiness: `PreTripReadinessAssessmentId`, `PreTripReadinessStatus`
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Order intent is strictly DISTINCT from an authoritative P6 `SalesOrderRecord`.
 * - NEVER calculates or authorizes pricing, discounts, schemes, or credit.
 * - NEVER allocates/reserves stock, posts orders, payments, or financials.
 * - Offline operations remain untrusted proposals requiring server revalidation.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { SupportedCostCurrency } from './costEvidenceContracts.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import type { OfflineSyncState } from './customerVisitContracts.ts';
import { DELIVERY_LOCK_SUB_TIER, type DeliveryOfflineOpId } from './deliveryContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type {
  PreTripReadinessAssessmentId,
  PreTripReadinessStatus,
} from './preTripReadinessContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { CustomerRefVerificationState } from './routeTerritoryContracts.ts';
import type { CreditDecisionOutcome } from './salesCreditEngine.ts';
import type {
  SalesDiscountSnapshotId,
  SalesOrderId,
  SalesPriceSnapshotId,
  SalesTaxSnapshotId,
} from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import type { SchemeApplicationId, SchemeRuleId } from './supplierCommercialOfferContracts.ts';
import type { CapacityDimension } from './vanLoadPlanningContracts.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type CustomerVisitId,
  type RouteVersionId,
  type SalesTerritoryId,
  type VanSaleMode,
  type VanSaleRequestId,
  type VanTripId,
} from './vanSalesContracts.ts';
import type {
  DriverAssignmentRef,
  FleetActorCategory,
  SalesmanAssignmentRef,
} from './vehicleFleetContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

// ---------------------------------------------------------------------------
// Version, Caps & Governance Non-Claims
// ---------------------------------------------------------------------------

export const VAN_MOBILE_SALES_CONTRACT_VERSION = 'p9.09.v1' as const;
export const VAN_MOBILE_SALES_QUANTITY_SCALE = QUANTITY_SCALE;
export const VAN_MOBILE_SALES_PRESERVED_DELIVERY_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VAN_MOBILE_SALES_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_MOBILE_SALES_CART_LINES = 500 as const;
export const MAX_MOBILE_SALES_SCHEMES_PER_LINE = 10 as const;
export const MAX_MOBILE_SALES_DEPS = 50 as const;
export const MAX_MOBILE_SALES_REASON_LENGTH = 256 as const;
export const MAX_MOBILE_SALES_REJECTION_REASONS = 50 as const;
export const MAX_QUOTE_AGE_MINUTES_CAP = 1_440 as const; // 24 hours

export const MOBILE_SALES_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.09 validators enforce mobile van-sales session, interaction, order-intent, quotation-reference, and untrusted offline proposal contracts ONLY. Authoritative order creation, pricing/discount/credit authorization, stock reservation, payment posting, and durable offline sync remain blocked by IR-01 / RC-DB-01 / RC-IDEM-01 / MW-GAP-10 / NO_DURABLE_OFFLINE_QUEUE / P6-OD-01..10 / WAREHOUSE_POSTING_DISABLED.' as const;

export const MOBILE_SALES_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  authoritativeOrderCreated: false as const,
  ownsSalesOrOrderAuthority: false as const,
  ownsPricingOrSchemeAuthority: false as const,
  ownsCreditAuthority: false as const,
  ownsCustomerIdentity: false as const,
  ownsStockOrReservations: false as const,
  pricingAuthorized: false as const,
  discountAuthorized: false as const,
  creditAuthorized: false as const,
  stockAllocatedOrReserved: false as const,
  paymentOrFinancialPosted: false as const,
  enablesWarehousePosting: false as const,
  hasCanonicalP5EmployeeId: false as const,
  isLiveGpsBacked: false as const,
  durableOfflineQueueAvailable: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const MOBILE_SALES_PERMISSIONS = Object.freeze({
  SESSION_READ: `${DomainId.CoreDistribution}:van:mobile_sales:read` as PermissionCode,
  SESSION_MANAGE: `${DomainId.CoreDistribution}:van:mobile_sales:session` as PermissionCode,
  INTERACTION_MANAGE: `${DomainId.CoreDistribution}:van:mobile_sales:interaction` as PermissionCode,
  INTENT_SUBMIT: `${DomainId.CoreDistribution}:van:mobile_sales:intent_submit` as PermissionCode,
  OFFLINE_PROPOSE: `${DomainId.CoreDistribution}:van:mobile_sales:offline_propose` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.09-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const mobileSalesSessionIdBrand: unique symbol;
declare const customerSalesInteractionIdBrand: unique symbol;
declare const mobileSalesCartIdBrand: unique symbol;
declare const mobileSalesCartLineIdBrand: unique symbol;
declare const mobileSalesOrderIntentIdBrand: unique symbol;
declare const mobileSalesOperationIdBrand: unique symbol;
declare const customerEligibilityRefIdBrand: unique symbol;
declare const mobileSalesCreditRefIdBrand: unique symbol;
declare const mobileSalesSchemeRefIdBrand: unique symbol;

export type MobileSalesSessionId = string & { readonly [mobileSalesSessionIdBrand]: true };
export type CustomerSalesInteractionId = string & {
  readonly [customerSalesInteractionIdBrand]: true;
};
export type MobileSalesCartId = string & { readonly [mobileSalesCartIdBrand]: true };
export type MobileSalesCartLineId = string & { readonly [mobileSalesCartLineIdBrand]: true };
export type MobileSalesOrderIntentId = string & { readonly [mobileSalesOrderIntentIdBrand]: true };
export type MobileSalesOperationId = string & { readonly [mobileSalesOperationIdBrand]: true };
export type CustomerEligibilityRefId = string & { readonly [customerEligibilityRefIdBrand]: true };
export type MobileSalesCreditRefId = string & { readonly [mobileSalesCreditRefIdBrand]: true };
export type MobileSalesSchemeRefId = string & { readonly [mobileSalesSchemeRefIdBrand]: true };

export const asMobileSalesSessionId = (v: string): MobileSalesSessionId =>
  v as MobileSalesSessionId;
export const asCustomerSalesInteractionId = (v: string): CustomerSalesInteractionId =>
  v as CustomerSalesInteractionId;
export const asMobileSalesCartId = (v: string): MobileSalesCartId => v as MobileSalesCartId;
export const asMobileSalesCartLineId = (v: string): MobileSalesCartLineId =>
  v as MobileSalesCartLineId;
export const asMobileSalesOrderIntentId = (v: string): MobileSalesOrderIntentId =>
  v as MobileSalesOrderIntentId;
export const asMobileSalesOperationId = (v: string): MobileSalesOperationId =>
  v as MobileSalesOperationId;
export const asCustomerEligibilityRefId = (v: string): CustomerEligibilityRefId =>
  v as CustomerEligibilityRefId;
export const asMobileSalesCreditRefId = (v: string): MobileSalesCreditRefId =>
  v as MobileSalesCreditRefId;
export const asMobileSalesSchemeRefId = (v: string): MobileSalesSchemeRefId =>
  v as MobileSalesSchemeRefId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum VanMobileSalesErrorCode {
  MalformedInput = 'VMS_MALFORMED_INPUT',
  HostileInput = 'VMS_HOSTILE_INPUT',
  PayloadOversized = 'VMS_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VMS_INVALID_IDENTIFIER',
  CrossTenantReference = 'VMS_CROSS_TENANT_REFERENCE',
  MissingAuthorityContext = 'VMS_MISSING_AUTHORITY_CONTEXT',
  AuthorityUnavailable = 'VMS_AUTHORITY_UNAVAILABLE',
  MissingReadinessEvidence = 'VMS_MISSING_READINESS_EVIDENCE',
  ReadinessNotReady = 'VMS_READINESS_NOT_READY',
  InvalidVehicleReference = 'VMS_INVALID_VEHICLE_REFERENCE',
  InvalidRouteReference = 'VMS_INVALID_ROUTE_REFERENCE',
  InvalidPersonnelAssignment = 'VMS_INVALID_PERSONNEL_ASSIGNMENT',
  CustomerMismatch = 'VMS_CUSTOMER_MISMATCH',
  CustomerIdentityUnverified = 'VMS_CUSTOMER_IDENTITY_UNVERIFIED',
  CustomerIneligible = 'VMS_CUSTOMER_INELIGIBLE',
  InvalidVisitReference = 'VMS_INVALID_VISIT_REFERENCE',
  SessionMismatch = 'VMS_SESSION_MISMATCH',
  InvalidProduct = 'VMS_INVALID_PRODUCT',
  InvalidQuantity = 'VMS_INVALID_QUANTITY',
  InvalidUnitDimension = 'VMS_INVALID_UNIT_DIMENSION',
  DuplicateCartLine = 'VMS_DUPLICATE_CART_LINE',
  MissingPricingReference = 'VMS_MISSING_PRICING_REFERENCE',
  ExpiredQuotation = 'VMS_EXPIRED_QUOTATION',
  StaleQuotation = 'VMS_STALE_QUOTATION',
  PricingMismatch = 'VMS_PRICING_MISMATCH',
  InvalidSchemeReference = 'VMS_INVALID_SCHEME_REFERENCE',
  InvalidCreditReference = 'VMS_INVALID_CREDIT_REFERENCE',
  CreditBlocked = 'VMS_CREDIT_BLOCKED',
  InvalidCurrency = 'VMS_INVALID_CURRENCY',
  InvalidTimestamp = 'VMS_INVALID_TIMESTAMP',
  InvalidChronology = 'VMS_INVALID_CHRONOLOGY',
  InvalidStatus = 'VMS_INVALID_STATUS',
  InvalidTransition = 'VMS_INVALID_TRANSITION',
  TerminalStateLocked = 'VMS_TERMINAL_STATE_LOCKED',
  ImmutableFieldViolation = 'VMS_IMMUTABLE_FIELD_VIOLATION',
  InvalidVersion = 'VMS_INVALID_VERSION',
  OfflineDependencyViolation = 'VMS_OFFLINE_DEPENDENCY_VIOLATION',
  DuplicateOperationId = 'VMS_DUPLICATE_OPERATION_ID',
  IdempotencyPayloadConflict = 'VMS_IDEMPOTENCY_PAYLOAD_CONFLICT',
  OrderAuthorityForbidden = 'VMS_ORDER_AUTHORITY_FORBIDDEN',
  CommercialAuthorityForbidden = 'VMS_COMMERCIAL_AUTHORITY_FORBIDDEN',
  StockAuthorityForbidden = 'VMS_STOCK_AUTHORITY_FORBIDDEN',
  FinancialPostingForbidden = 'VMS_FINANCIAL_POSTING_FORBIDDEN',
  ClientAuthClaimForbidden = 'VMS_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'VMS_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'VMS_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type MobileSalesSessionStatus =
  | 'DRAFT'
  | 'READY_FOR_SALES'
  | 'ACTIVE'
  | 'PAUSED'
  | 'CLOSED'
  | 'CANCELLED';

export const MOBILE_SALES_SESSION_TERMINAL_STATUSES: ReadonlySet<MobileSalesSessionStatus> =
  new Set(['CLOSED', 'CANCELLED']);

export type CustomerInteractionStatus =
  | 'PLANNED'
  | 'OPEN'
  | 'COMPLETED'
  | 'NO_SALE'
  | 'DEFERRED'
  | 'CANCELLED';

export const CUSTOMER_INTERACTION_TERMINAL_STATUSES: ReadonlySet<CustomerInteractionStatus> =
  new Set(['COMPLETED', 'NO_SALE', 'DEFERRED', 'CANCELLED']);

export type CustomerInteractionOutcome =
  | 'ORDER_INTENT_CAPTURED'
  | 'NO_ORDER'
  | 'CUSTOMER_INELIGIBLE'
  | 'CREDIT_BLOCKED'
  | 'PRICING_UNAVAILABLE'
  | 'CUSTOMER_UNAVAILABLE'
  | 'OTHER';

export type OrderIntentStatus =
  | 'DRAFT'
  | 'VALIDATED_INTENT'
  | 'SUBMITTED_FOR_P6_REVIEW'
  | 'REJECTED'
  | 'EXPIRED'
  | 'CANCELLED';

export const ORDER_INTENT_TERMINAL_STATUSES: ReadonlySet<OrderIntentStatus> = new Set([
  'SUBMITTED_FOR_P6_REVIEW',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
]);

export type CustomerEligibilityStatus = 'eligible' | 'ineligible' | 'hold' | 'unknown';
export type SchemeEligibilityStatus = 'eligible' | 'ineligible' | 'pending_policy' | 'unknown';
export type LineValidationStatus = 'valid_intent' | 'rejected';

export type OfflineMobileSalesOpKind =
  | 'OPEN_SESSION'
  | 'START_INTERACTION'
  | 'ADD_CART_LINE'
  | 'UPDATE_CART_LINE'
  | 'SUBMIT_ORDER_INTENT'
  | 'CLOSE_INTERACTION'
  | 'CLOSE_SESSION';

export type OfflineReconciliationOutcome = 'ACCEPTED_PROPOSAL' | 'CONFLICT_DETECTED' | 'REJECTED';

export type MobileSalesActorCategory = Extract<
  FleetActorCategory,
  'salesman' | 'driver' | 'supervisor' | 'dispatcher' | 'fleet_manager'
>;

export interface MobileSalesTransitionRuleSpec<TStatus extends string> {
  readonly fromStatus: TStatus;
  readonly toStatus: TStatus;
  readonly authorizedActorCategories: readonly MobileSalesActorCategory[];
  readonly requiresReason: boolean;
  readonly isTerminalTarget: boolean;
}

export const MOBILE_SALES_SESSION_TRANSITION_RULES: readonly MobileSalesTransitionRuleSpec<MobileSalesSessionStatus>[] =
  Object.freeze([
    {
      fromStatus: 'DRAFT',
      toStatus: 'READY_FOR_SALES',
      authorizedActorCategories: ['supervisor', 'dispatcher', 'salesman'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DRAFT',
      toStatus: 'CANCELLED',
      authorizedActorCategories: ['supervisor', 'dispatcher', 'salesman'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'READY_FOR_SALES',
      toStatus: 'ACTIVE',
      authorizedActorCategories: ['salesman', 'supervisor', 'dispatcher'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'READY_FOR_SALES',
      toStatus: 'CANCELLED',
      authorizedActorCategories: ['supervisor', 'dispatcher', 'salesman'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'ACTIVE',
      toStatus: 'PAUSED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'ACTIVE',
      toStatus: 'CLOSED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: false,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'PAUSED',
      toStatus: 'ACTIVE',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'PAUSED',
      toStatus: 'CLOSED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: false,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'PAUSED',
      toStatus: 'CANCELLED',
      authorizedActorCategories: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
  ]);

export const MOBILE_SALES_INTERACTION_TRANSITION_RULES: readonly MobileSalesTransitionRuleSpec<CustomerInteractionStatus>[] =
  Object.freeze([
    {
      fromStatus: 'PLANNED',
      toStatus: 'OPEN',
      authorizedActorCategories: ['salesman', 'driver'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'PLANNED',
      toStatus: 'DEFERRED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'PLANNED',
      toStatus: 'CANCELLED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'OPEN',
      toStatus: 'COMPLETED',
      authorizedActorCategories: ['salesman'],
      requiresReason: false,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'OPEN',
      toStatus: 'NO_SALE',
      authorizedActorCategories: ['salesman'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'OPEN',
      toStatus: 'DEFERRED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'OPEN',
      toStatus: 'CANCELLED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
  ]);

export const MOBILE_SALES_INTENT_TRANSITION_RULES: readonly MobileSalesTransitionRuleSpec<OrderIntentStatus>[] =
  Object.freeze([
    {
      fromStatus: 'DRAFT',
      toStatus: 'VALIDATED_INTENT',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DRAFT',
      toStatus: 'REJECTED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DRAFT',
      toStatus: 'EXPIRED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DRAFT',
      toStatus: 'CANCELLED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'VALIDATED_INTENT',
      toStatus: 'SUBMITTED_FOR_P6_REVIEW',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: false,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'VALIDATED_INTENT',
      toStatus: 'REJECTED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'VALIDATED_INTENT',
      toStatus: 'EXPIRED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'VALIDATED_INTENT',
      toStatus: 'CANCELLED',
      authorizedActorCategories: ['salesman', 'supervisor'],
      requiresReason: true,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// Reference Contracts (P9.08, P5, P6)
// ---------------------------------------------------------------------------

export interface ReadinessAssessmentRef {
  readonly assessmentId: PreTripReadinessAssessmentId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly status: PreTripReadinessStatus;
  readonly assessedAtUtc: string;
  readonly authorizesDispatch: false;
}

export interface CustomerEligibilityRef {
  readonly eligibilityRefId: CustomerEligibilityRefId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly status: CustomerEligibilityStatus;
  readonly authoritySource: 'P5_P6_Reference';
  readonly assessedAtUtc: string;
  readonly validUntilUtc: string;
  readonly reasonCode: string | null;
  readonly isAuthoritativeDecision: false;
}

export interface P6PricingQuotationRef {
  readonly priceSnapshotId: SalesPriceSnapshotId;
  readonly taxSnapshotId: SalesTaxSnapshotId | null;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly currency: SupportedCostCurrency;
  /** Referenced unit price in integer paisa (`>= 0n`); never computed by P9.09. */
  readonly quotedUnitPricePaisa: PaisaAmount;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly quoteDigestSha256: string;
  readonly isPolicyRatified: boolean;
  readonly authorizesPricing: false;
}

export interface P6SchemeEligibilityRef {
  readonly schemeRefId: MobileSalesSchemeRefId;
  readonly schemeRuleId: SchemeRuleId | null;
  readonly schemeApplicationId: SchemeApplicationId | null;
  readonly discountSnapshotId: SalesDiscountSnapshotId | null;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly currency: SupportedCostCurrency;
  readonly eligibilityStatus: SchemeEligibilityStatus;
  /** Referenced discount amount in integer paisa (`>= 0n`); never computed by P9.09. */
  readonly referencedDiscountPaisa: PaisaAmount;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly authorizesDiscount: false;
}

export interface P6CreditDecisionRef {
  readonly creditRefId: MobileSalesCreditRefId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly currency: SupportedCostCurrency;
  readonly decisionOutcome: CreditDecisionOutcome;
  /** Referenced exposure amount in integer paisa (`>= 0n`); never computed by P9.09. */
  readonly referencedExposurePaisa: PaisaAmount;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly authorizesCredit: false;
}

// ---------------------------------------------------------------------------
// Core P9.09 Domain Records
// ---------------------------------------------------------------------------

export interface MobileSalesSession {
  readonly contractVersion: typeof VAN_MOBILE_SALES_CONTRACT_VERSION;
  readonly sessionId: MobileSalesSessionId;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly vehicleRefId: VehicleRefId;
  readonly territoryId: SalesTerritoryId;
  readonly routeVersionId: RouteVersionId;
  readonly driverRef: DriverAssignmentRef | null;
  readonly salesmanRef: SalesmanAssignmentRef;
  readonly readinessRef: ReadinessAssessmentRef | null;
  readonly status: MobileSalesSessionStatus;
  readonly statusReason: string | null;
  readonly startedAtUtc: string;
  readonly endedAtUtc: string | null;
  readonly provenanceRef: string;
  readonly version: number;
  readonly authoritativeOrderCreated: false;
  readonly authorizesDispatch: false;
  readonly stockAllocatedOrReserved: false;
  readonly paymentOrFinancialPosted: false;
  readonly providesConcurrencySafety: false;
}

export interface CustomerSalesInteraction {
  readonly contractVersion: typeof VAN_MOBILE_SALES_CONTRACT_VERSION;
  readonly interactionId: CustomerSalesInteractionId;
  readonly tenantId: TenantId;
  readonly sessionId: MobileSalesSessionId;
  readonly visitId: CustomerVisitId;
  readonly routeVersionId: RouteVersionId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly eligibilityRef: CustomerEligibilityRef | null;
  readonly status: CustomerInteractionStatus;
  readonly outcome: CustomerInteractionOutcome | null;
  readonly statusReason: string | null;
  readonly startedAtUtc: string;
  readonly endedAtUtc: string | null;
  readonly version: number;
  readonly authoritativeOrderCreated: false;
  readonly authorizesCommercialTerms: false;
  readonly isLiveGpsBacked: false;
}

export interface MobileSalesCartLine {
  readonly cartLineId: MobileSalesCartLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  readonly capacityDimension: CapacityDimension | null;
  /** Exact `BigInt` scaled quantity (`> 0n`, never float). */
  readonly quantity: ScaledQuantity;
  readonly pricingRef: P6PricingQuotationRef | null;
  readonly schemeRefs: readonly P6SchemeEligibilityRef[];
  readonly lineValidationStatus: LineValidationStatus;
  readonly rejectionReasons: readonly string[];
  /** Canonical duplicate-detection key (e.g., `${productId}::${unitId}`). */
  readonly duplicateLineKey: string;
}

/**
 * Distinct from authoritative P6 `SalesOrderRecord`.
 * Captures intent + references ONLY; cannot post orders, stock, or financials.
 */
export interface MobileSalesOrderIntent {
  readonly contractVersion: typeof VAN_MOBILE_SALES_CONTRACT_VERSION;
  readonly orderIntentId: MobileSalesOrderIntentId;
  readonly cartId: MobileSalesCartId;
  readonly tenantId: TenantId;
  readonly sessionId: MobileSalesSessionId;
  readonly interactionId: CustomerSalesInteractionId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly saleMode: VanSaleMode;
  readonly currency: SupportedCostCurrency;
  readonly creditRef: P6CreditDecisionRef | null;
  readonly lines: readonly MobileSalesCartLine[];
  readonly status: OrderIntentStatus;
  readonly rejectionReasons: readonly string[];
  readonly linkedVanSaleRequestId: VanSaleRequestId | null;
  /** Must remain null at P9.09 — authoritative P6 orders are created only by P6. */
  readonly linkedP6SalesOrderId: SalesOrderId | null;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly version: number;
  readonly isAuthoritativeP6Order: false;
  readonly authoritativeOrderCreated: false;
  readonly pricingAuthorized: false;
  readonly discountAuthorized: false;
  readonly creditAuthorized: false;
  readonly stockAllocatedOrReserved: false;
  readonly paymentOrFinancialPosted: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
}

// ---------------------------------------------------------------------------
// Untrusted Offline Mobile Sales Operation Proposal
// ---------------------------------------------------------------------------

export interface OfflineMobileSalesOperation {
  readonly contractVersion: typeof VAN_MOBILE_SALES_CONTRACT_VERSION;
  readonly clientOperationId: DeliveryOfflineOpId;
  readonly operationId: MobileSalesOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly sessionId: MobileSalesSessionId;
  readonly deviceId: string;
  readonly localTimestampUtc: string;
  readonly dependsOnOperationIds: readonly MobileSalesOperationId[];
  readonly operationKind: OfflineMobileSalesOpKind;
  readonly syncState: OfflineSyncState;
  readonly proposedByActorId: ActorId;
  readonly proposedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly reconciliationOutcome: OfflineReconciliationOutcome | null;
  readonly rejectionReasons: readonly string[];
  readonly serverRevalidationRequired: true;
  readonly untrustedProposal: true;
  readonly authorizesOrder: false;
  readonly authorizesPricing: false;
  readonly authorizesDiscount: false;
  readonly authorizesCredit: false;
  readonly allocatesStock: false;
  readonly postsFinancials: false;
  readonly durableOfflineQueueAvailable: false;
}

// ---------------------------------------------------------------------------
// Authority Availability & Idempotency Records
// ---------------------------------------------------------------------------

export interface MobileSalesAuthorityAvailability {
  readonly identityAuthority: AdapterAvailabilityState;
  readonly customerIdentityAuthority: AdapterAvailabilityState;
  readonly readinessAuthority: AdapterAvailabilityState;
  readonly visitAuthority: AdapterAvailabilityState;
  readonly routeRegistryAuthority: AdapterAvailabilityState;
  readonly catalogueAuthority: AdapterAvailabilityState;
  readonly p6PricingAuthority: AdapterAvailabilityState;
  readonly p6SchemeAuthority: AdapterAvailabilityState;
  readonly p6CreditAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
  readonly offlineQueueAuthority: AdapterAvailabilityState;
}

export interface MobileSalesIdempotencyRecord {
  readonly tenantId: TenantId;
  readonly operationId: MobileSalesOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
}

export interface MobileSalesTransitionRequest<TStatus extends string> {
  readonly contractVersion: typeof VAN_MOBILE_SALES_CONTRACT_VERSION;
  readonly operationId: MobileSalesOperationId;
  readonly idempotencyKey: string;
  readonly requestDigestSha256: string;
  readonly tenantId: TenantId;
  readonly targetEntityId: string;
  readonly expectedVersion: number;
  readonly targetStatus: TStatus;
  readonly reason: string | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByActorCategory: MobileSalesActorCategory;
  readonly requestedAtUtc: string;
}
