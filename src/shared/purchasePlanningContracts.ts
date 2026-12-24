/**
 * DISTROVA — P4.5: Pure, Deterministic Purchase Planning & Requisition Advisory
 * Bridge Contracts.
 *
 * Schema Version: `p4.5.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `ProductId`, `SupplierId` (`./catalogue.ts`)
 * - `UnitId`, `PackagingId`, `ExactRational`, `SerializedRational`, `UnitDimension` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `PaisaAmount` (`./money.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `CostEvidenceAvailabilityState` (`./costEvidenceContracts.ts`)
 * - `PurchaseRequisitionRecord`, `RequisitionId`, `RequisitionLineId`,
 *   `RequisitionLifecycleStatus`, `SupplierOfferId`, `ProcurementOwnerDecisionId`,
 *   `UnresolvedPolicyInput`, `PROCUREMENT_INHERITED_OWNER_DECISIONS` (`./procurementContracts.ts`)
 * - `SupplierProcurementProfileRecord`, `SuppliedEvidenceProvenance` (`./supplierIdentityContracts.ts`)
 * - `SupplierCommercialOfferRecord`, `LeadTimeCommitmentRecord` (`./supplierCommercialOfferContracts.ts`)
 * - `TenantId`, `ActorId`, `ActorKind`, `TenantContext` (`./security.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 * - P3.8 read-only advisory schema versions (caller-supplied references ONLY):
 *   - `DEMAND_INTELLIGENCE_SCHEMA_VERSION` (`p3.8.3.v1`)
 *   - `STOCK_HEALTH_RISK_SCHEMA_VERSION` (`p3.8.4.v1`)
 *   - `EXPIRY_BATCH_RISK_SCHEMA_VERSION` (`p3.8.5.v1`)
 *   - `DEAD_STOCK_EXCESS_SCHEMA_VERSION` (`p3.8.6.v1`)
 *   - `RECOMMENDATION_ENGINE_SCHEMA_VERSION` (`p3.8.8.v1`)
 *
 * STRICT SCOPE BOUNDARIES (P4.5):
 * - Advisory planning contracts & draft requisition bridge ONLY.
 * - ZERO purchase orders, approval execution, financial commitments, inventory
 *   mutations, live forecasting, DB persistence, APIs, UI, or autonomous AI actions.
 * - ZERO invented reorder thresholds, safety-stock formulas, demand windows,
 *   supplier-selection weights, expiry limits, or budget policies.
 */

import type { ProductId, SupplierId } from './catalogue.ts';
import type {
  ExactRational,
  SerializedRational,
  UnitDimension,
  UnitId,
} from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import type { CostEvidenceAvailabilityState } from './costEvidenceContracts.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import { DEAD_STOCK_EXCESS_SCHEMA_VERSION } from './deadStockExcessIntelligence.ts';
import { DEMAND_INTELLIGENCE_SCHEMA_VERSION } from './demandIntelligence.ts';
import { EXPIRY_BATCH_RISK_SCHEMA_VERSION } from './expiryBatchRisk.ts';
import type { PaisaAmount } from './money.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type ProcurementOwnerDecisionId,
  type PurchaseRequisitionRecord,
  type RequisitionId,
  type SupplierOfferId,
  type UnresolvedPolicyInput,
} from './procurementContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import { RECOMMENDATION_ENGINE_SCHEMA_VERSION } from './recommendationEngine.ts';
import type { ActorId, ActorKind, TenantContext, TenantId } from './security.ts';
import { STOCK_HEALTH_RISK_SCHEMA_VERSION } from './stockHealthRisk.ts';
import type {
  LeadTimeCommitmentRecord,
  SupplierCommercialOfferRecord,
} from './supplierCommercialOfferContracts.ts';
import type {
  SuppliedEvidenceProvenance,
  SupplierProcurementProfileRecord,
} from './supplierIdentityContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, P3.8 Reference Tokens & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const PURCHASE_PLANNING_CONTRACT_VERSION = 'p4.5.v1' as const;
export const MAX_PLANNING_COLLECTION_SIZE = 500 as const;

export const P38_ADVISORY_SOURCE_VERSIONS = Object.freeze({
  demandIntelligence: DEMAND_INTELLIGENCE_SCHEMA_VERSION,
  stockHealthRisk: STOCK_HEALTH_RISK_SCHEMA_VERSION,
  expiryBatchRisk: EXPIRY_BATCH_RISK_SCHEMA_VERSION,
  deadStockExcess: DEAD_STOCK_EXCESS_SCHEMA_VERSION,
  recommendationEngine: RECOMMENDATION_ENGINE_SCHEMA_VERSION,
} as const);

export interface PurchasePlanningNonClaims {
  readonly isPersisted: false;
  readonly isLiveInventoryData: false;
  readonly isLiveDemandForecast: false;
  readonly isCalibratedForecast: false;
  readonly isInventoryAuthority: false;
  readonly isReservationAuthority: false;
  readonly isValuationAuthority: false;
  readonly isApprovedPurchase: false;
  readonly isFinancialCommitment: false;
  readonly canCreatePurchaseOrder: false;
  readonly canExecuteApproval: false;
  readonly canMutateInventory: false;
  readonly canAutoSelectSupplier: false;
  readonly canAutoPromoteToRequisition: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const PURCHASE_PLANNING_NON_CLAIMS: PurchasePlanningNonClaims = Object.freeze({
  isPersisted: false,
  isLiveInventoryData: false,
  isLiveDemandForecast: false,
  isCalibratedForecast: false,
  isInventoryAuthority: false,
  isReservationAuthority: false,
  isValuationAuthority: false,
  isApprovedPurchase: false,
  isFinancialCommitment: false,
  canCreatePurchaseOrder: false,
  canExecuteApproval: false,
  canMutateInventory: false,
  canAutoSelectSupplier: false,
  canAutoPromoteToRequisition: false,
  rolePermissionMatrixVerified: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
});

export const PLANNING_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

// ---------------------------------------------------------------------------
// Branded P4.5 Document IDs
// ---------------------------------------------------------------------------

declare const planningRunIdBrand: unique symbol;
declare const planningRecommendationIdBrand: unique symbol;

export type PlanningRunId = string & { readonly [planningRunIdBrand]: true };
export type PlanningRecommendationId = string & {
  readonly [planningRecommendationIdBrand]: true;
};

export const asPlanningRunId = (v: string): PlanningRunId => v as PlanningRunId;
export const asPlanningRecommendationId = (v: string): PlanningRecommendationId =>
  v as PlanningRecommendationId;

// ---------------------------------------------------------------------------
// Evidence Distinction & Codes
// ---------------------------------------------------------------------------

export type PlanningEvidenceStatus =
  | 'VERIFIED_EVIDENCE'
  | 'ADVISORY_ESTIMATE'
  | 'MISSING_EVIDENCE'
  | 'STALE_EVIDENCE'
  | 'UNAVAILABLE_CAPABILITY';

export enum PlanningReasonCode {
  MalformedInput = 'PLAN_MALFORMED_INPUT',
  PrototypePollutionKey = 'PLAN_PROTOTYPE_POLLUTION_KEY',
  CollectionLimitExceeded = 'PLAN_COLLECTION_LIMIT_EXCEEDED',
  TenantMismatch = 'PLAN_TENANT_MISMATCH',
  TenantContextUnverified = 'PLAN_TENANT_CONTEXT_UNVERIFIED',
  WarehouseMismatch = 'PLAN_WAREHOUSE_MISMATCH',
  ProductMismatch = 'PLAN_PRODUCT_MISMATCH',
  InvalidPeriod = 'PLAN_INVALID_PERIOD',
  InvalidHorizon = 'PLAN_INVALID_HORIZON',
  MissingDemandEvidence = 'PLAN_MISSING_DEMAND_EVIDENCE',
  MissingSupplyEvidence = 'PLAN_MISSING_SUPPLY_EVIDENCE',
  StaleEvidence = 'PLAN_STALE_EVIDENCE',
  UnresolvedPlanningPolicy = 'PLAN_UNRESOLVED_PLANNING_POLICY',
  ContradictorySupplyEvidence = 'PLAN_CONTRADICTORY_SUPPLY_EVIDENCE',
  QuantityOverflow = 'PLAN_QUANTITY_OVERFLOW',
  InvalidQuantity = 'PLAN_INVALID_QUANTITY',
  InvalidPackConversion = 'PLAN_INVALID_PACK_CONVERSION',
  MoqGapWarning = 'PLAN_MOQ_GAP_WARNING',
  PackMultipleAdjustment = 'PLAN_PACK_MULTIPLE_ADJUSTMENT',
  PackMultipleNotMet = 'PLAN_PACK_MULTIPLE_NOT_MET',
  ShortExpiryRiskWarning = 'PLAN_SHORT_EXPIRY_RISK_WARNING',
  OverstockRiskWarning = 'PLAN_OVERSTOCK_RISK_WARNING',
  DeadStockRiskWarning = 'PLAN_DEAD_STOCK_RISK_WARNING',
  OfferExcludedIneligibleSupplier = 'PLAN_OFFER_EXCLUDED_INELIGIBLE_SUPPLIER',
  OfferExcludedInvalidOrExpired = 'PLAN_OFFER_EXCLUDED_INVALID_OR_EXPIRED',
  OffersNotComparable = 'PLAN_OFFERS_NOT_COMPARABLE',
  CostEstimateUnavailable = 'PLAN_COST_ESTIMATE_UNAVAILABLE',
  ZeroDemandNoReplenishment = 'PLAN_ZERO_DEMAND_NO_REPLENISHMENT',
  DuplicateRecommendation = 'PLAN_DUPLICATE_RECOMMENDATION',
  DuplicateRequisitionLine = 'PLAN_DUPLICATE_REQUISITION_LINE',
  UnsupportedRequisitionState = 'PLAN_UNSUPPORTED_REQUISITION_STATE',
  AiPromotionForbidden = 'PLAN_AI_PROMOTION_FORBIDDEN',
  AutoPromotionForbidden = 'PLAN_AUTO_PROMOTION_FORBIDDEN',
  UnresolvedOwnerDecision = 'PLAN_UNRESOLVED_OWNER_DECISION',
}

export enum PlanningSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface PlanningFinding {
  readonly code: PlanningReasonCode;
  readonly severity: PlanningSeverity;
  readonly field: string;
  readonly message: string;
  readonly policyRef?: ProcurementOwnerDecisionId | null;
}

// ---------------------------------------------------------------------------
// Evidence-Driven Planning Input Contracts
// ---------------------------------------------------------------------------

export interface PlanningEvidenceField<TValue> {
  readonly status: PlanningEvidenceStatus;
  readonly value: TValue | null;
  readonly completenessState: CostEvidenceAvailabilityState;
  readonly sourceSystem: string;
  readonly sourceRefId: string;
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  readonly observedDate: string | null;
}

export interface P38AdvisorySignalRef {
  readonly domain:
    | 'demand_intelligence'
    | 'stock_health_risk'
    | 'expiry_batch_risk'
    | 'dead_stock_excess'
    | 'recommendation_engine';
  readonly schemaVersion: string;
  readonly signalRefId: string;
  readonly summaryCode: string;
  readonly isLiveOrCalibrated: false;
}

export interface PlanningSupplyPositionInput {
  /** Authoritative available quantity (already net of reservations in P3.3/P3.5). */
  readonly availableQty: PlanningEvidenceField<ScaledQuantity>;
  /** Separately tracked reserved quantity (informational; never double-subtracted). */
  readonly reservedQty: PlanningEvidenceField<ScaledQuantity>;
  /** Open approved PO quantity (NOT inventory). */
  readonly committedOpenPoQty: PlanningEvidenceField<ScaledQuantity>;
  /** Dispatched ASN quantity in transit (NOT inventory). */
  readonly inboundAsnQty: PlanningEvidenceField<ScaledQuantity>;
}

export interface PlanningRiskEvidenceInput {
  readonly nearestExpiryDays: number | null;
  readonly excessDaysOfSupply: number | null;
  readonly deadStockFlagged: boolean | null;
  readonly p38Signals: readonly P38AdvisorySignalRef[];
}

export interface PlanningPolicyInput {
  readonly resolutionState:
    | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
    | 'EXPLICIT_CALLER_SUPPLIED';
  readonly policyId: string;
  readonly signOffEvidenceRef: string | null;
  readonly reorderPointBaseUnits: ScaledQuantity | null;
  readonly targetStockBaseUnits: ScaledQuantity | null;
  readonly safetyStockBaseUnits: ScaledQuantity | null;
  readonly maxStaleAgeDays: number | null;
  readonly roundUpToPackMultiple: boolean | null;
  readonly minShelfLifeWarningDays: number | null;
  readonly overstockWarningDays: number | null;
  readonly costPrecisionPolicyRef: UnresolvedPolicyInput<string>;
}

export interface PlanningOfferCandidateInput {
  readonly offer: SupplierCommercialOfferRecord;
  readonly supplierProfile: SupplierProcurementProfileRecord | null;
  readonly leadTime: LeadTimeCommitmentRecord | null;
  readonly packConversionFactor: ExactRational | SerializedRational | null;
  readonly packUnitDimension: UnitDimension | null;
}

export interface PurchasePlanningEvaluationInput {
  readonly planningRunId: PlanningRunId;
  readonly recommendationId: PlanningRecommendationId;
  readonly tenantId: TenantId;
  readonly tenantContext: TenantContext | null | undefined;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly businessDate: string;
  readonly demandPeriodStart: string;
  readonly demandPeriodEnd: string;
  readonly horizonDays: number;
  readonly reviewPeriodDays: number;
  readonly supply: PlanningSupplyPositionInput;
  /** Caller-supplied demand observation for the stated period (0n = explicit zero). */
  readonly demandQtyForPeriod: PlanningEvidenceField<ScaledQuantity>;
  readonly risk: PlanningRiskEvidenceInput;
  readonly policy: PlanningPolicyInput;
  readonly candidateOffers: readonly PlanningOfferCandidateInput[];
  readonly provenance: SuppliedEvidenceProvenance;
}

// ---------------------------------------------------------------------------
// Purchase Recommendation Output Contract (Advisory Only)
// ---------------------------------------------------------------------------

export type RecommendationOutcomeStatus =
  | 'RECOMMENDED_ADVISORY'
  | 'NO_REPLENISHMENT_NEEDED'
  | 'UNAVAILABLE_INSUFFICIENT_EVIDENCE'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'INVALID_INPUT';

export interface EligibleSupplierOfferSummary {
  readonly offerId: SupplierOfferId;
  readonly supplierId: SupplierId;
  readonly unitPricePaisa: PaisaAmount | null;
  readonly currency: string;
  readonly committedLeadTimeDays: number | null;
  readonly moqBaseUnits: ScaledQuantity;
  readonly packMultipleBaseUnits: ScaledQuantity;
}

export interface DemandAndSupplyBreakdown {
  readonly availableQty: ScaledQuantity | null;
  readonly reservedQty: ScaledQuantity | null;
  readonly committedOpenPoQty: ScaledQuantity | null;
  readonly inboundAsnQty: ScaledQuantity | null;
  readonly netUsableSupplyQty: ScaledQuantity | null;
  readonly demandQtyForPeriod: ScaledQuantity | null;
  readonly reorderPointBaseUnits: ScaledQuantity | null;
  readonly targetStockBaseUnits: ScaledQuantity | null;
  readonly rawShortfallQty: ScaledQuantity | null;
}

export interface PurchaseRecommendationRecord {
  readonly recommendationId: PlanningRecommendationId;
  readonly planningRunId: PlanningRunId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly status: RecommendationOutcomeStatus;
  readonly suggestedBaseQty: ScaledQuantity | null;
  readonly packAdjustedBaseQty: ScaledQuantity | null;
  readonly packAdjustmentDeltaQty: ScaledQuantity | null;
  readonly breakdown: DemandAndSupplyBreakdown;
  readonly eligibleOffers: readonly EligibleSupplierOfferSummary[];
  readonly excludedOfferReasons: readonly string[];
  readonly comparableMultiSupplierReady: boolean;
  readonly estimatedCommercialAmountPaisa: PaisaAmount | null;
  readonly costEstimateCurrency: string | null;
  readonly costEstimateReason: string | null;
  readonly evidenceCompleteness: {
    readonly verifiedCount: number;
    readonly advisoryCount: number;
    readonly missingOrUnavailableCount: number;
    readonly staleCount: number;
  };
  readonly findings: readonly PlanningFinding[];
  readonly explanation: string;
  readonly provenanceRefs: readonly string[];
  readonly authorityLevel: AiAuthorityLevel.AdvisoryOnly;
  readonly isApprovedPurchase: false;
  readonly isFinancialCommitment: false;
  readonly contractVersion: typeof PURCHASE_PLANNING_CONTRACT_VERSION;
  readonly nonClaims: PurchasePlanningNonClaims;
}

// ---------------------------------------------------------------------------
// Draft Requisition Bridge Contract (Compatible with P4.2 REQUISITION_LIFECYCLE)
// ---------------------------------------------------------------------------

export interface DraftRequisitionBridgeRecord {
  readonly requisition: PurchaseRequisitionRecord;
  readonly requestingActorId: ActorId;
  readonly requestingActorKind: ActorKind;
  readonly requestingContextNote: string;
  readonly reasonEvidenceRefs: readonly string[];
  readonly linkedRecommendationIds: readonly PlanningRecommendationId[];
  readonly linkedOfferRefs: readonly {
    readonly requisitionLineId: string;
    readonly offerId: SupplierOfferId;
    readonly supplierId: SupplierId;
  }[];
  readonly isManualHumanDraft: boolean;
  readonly autoPromotedFromRecommendation: false;
  readonly createsPurchaseOrder: false;
  readonly createsFinancialCommitment: false;
}

export interface DraftRequisitionValidationResult {
  readonly valid: boolean;
  readonly requisitionId: RequisitionId;
  readonly findings: readonly PlanningFinding[];
  readonly contractVersion: typeof PURCHASE_PLANNING_CONTRACT_VERSION;
  readonly nonClaims: PurchasePlanningNonClaims;
}
