/**
 * DISTROVA — P4.6: Pure, Deterministic Purchase Order Contracts, Immutable
 * Revision Models, Approval Governance & Commitment-Intent Boundary.
 *
 * Schema Version: `p4.6.v1`
 *
 * CANONICAL AUTHORITIES REUSED (ZERO DUPLICATION):
 * - `ProductId`, `SupplierId` (`./catalogue.ts`)
 * - `UnitId` (`./catalogueTaxonomy.ts`)
 * - `WarehouseId` (`./warehouse.ts`)
 * - `PaisaAmount` (`./money.ts`)
 * - `ScaledQuantity` (`./quantity.ts`)
 * - `NeutralExactDecimalRate`, `SupportedCostCurrency` (`./costEvidenceContracts.ts`)
 * - `UnresolvedOwnerDecision` (`./costingPolicyArchitecture.ts`)
 * - `PurchaseOrderId`, `PurchaseOrderRevisionId`, `PurchaseOrderLineId`,
 *   `RequisitionId`, `RequisitionLineId`, `ApprovalId`, `SupplierOfferId`,
 *   `PurchaseOrderRecord`, `PurchaseOrderRevisionRecord`, `PurchaseOrderLine`,
 *   `PurchaseRequisitionRecord`, `ApprovalEvidenceRecord`, `ApprovalLifecycleStatus`,
 *   `PurchaseOrderLifecycleStatus`, `CommercialTermsEvidence`,
 *   `ProcurementOwnerDecisionId`, `UnresolvedPolicyInput`,
 *   `PROCUREMENT_INHERITED_OWNER_DECISIONS` (`./procurementContracts.ts`)
 * - `EffectiveDateWindow`, `SuppliedEvidenceProvenance`,
 *   `SupplierProcurementProfileRecord` (`./supplierIdentityContracts.ts`)
 * - `PriceListId`, `PriceListRevisionId`, `SchemeRuleId`,
 *   `SupplierCommercialOfferRecord`, `LeadTimeCommitmentRecord`
 *   (`./supplierCommercialOfferContracts.ts`)
 * - `PlanningRecommendationId` (`./purchasePlanningContracts.ts`)
 * - `TenantId`, `ActorId`, `ActorKind`, `PermissionCode`, `TenantContext`,
 *   `AuthPrincipal` (`./security.ts`)
 * - `WarehouseAccessGrant` (`./securityTenantIsolationContracts.ts`)
 * - `AiAuthorityLevel` (`./constants.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P4.6):
 * - Pure TypeScript contracts, immutable revision snapshots, approval-policy
 *   models, and non-persistent commitment-intent contracts ONLY.
 * - ZERO database, SQL, ORM, migrations, repositories, HTTP APIs, UI, or
 *   supplier dispatch execution.
 * - ZERO financial ledger, GL, AP entry, supplier obligation, persisted
 *   commitment, or stock posting.
 * - ZERO invented approval thresholds, financial limits, delegation rules,
 *   tax, rounding, discount-order, free-goods allocation, or freight allocation.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - `OD-01`–`OD-10` remain `UNRESOLVED_OWNER_SIGN_OFF_REQUIRED` where relevant.
 * - AI actors remain permanently `AdvisoryOnly` and denied approval authority.
 */

import type { ProductId, SupplierId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel } from './constants.ts';
import type {
  NeutralExactDecimalRate,
  SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { UnresolvedOwnerDecision } from './costingPolicyArchitecture.ts';
import type { PaisaAmount } from './money.ts';
import {
  PROCUREMENT_INHERITED_OWNER_DECISIONS,
  type ApprovalEvidenceRecord,
  type ApprovalId,
  type ApprovalLifecycleStatus,
  type CommercialTermsEvidence,
  type ProcurementOwnerDecisionId,
  type PurchaseOrderId,
  type PurchaseOrderLifecycleStatus,
  type PurchaseOrderLine,
  type PurchaseOrderLineId,
  type PurchaseOrderRecord,
  type PurchaseOrderRevisionId,
  type PurchaseOrderRevisionRecord,
  type RequisitionId,
  type RequisitionLineId,
  type UnresolvedPolicyInput,
} from './procurementContracts.ts';
import type { PlanningRecommendationId } from './purchasePlanningContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type {
  ActorId,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type {
  LeadTimeCommitmentRecord,
  PriceListId,
  PriceListRevisionId,
  SchemeRuleId,
  SupplierCommercialOfferRecord,
} from './supplierCommercialOfferContracts.ts';
import type {
  EffectiveDateWindow,
  SuppliedEvidenceProvenance,
  SupplierProcurementProfileRecord,
} from './supplierIdentityContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const PURCHASE_ORDER_CONTRACT_VERSION = 'p4.6.v1' as const;
export const MAX_PO_COLLECTION_SIZE = 500 as const;
export const MAX_PO_TEXT_LENGTH = 512 as const;

export interface PurchaseOrderGovernanceNonClaims {
  readonly isPersisted: false;
  readonly isDatabaseUnique: false;
  readonly isDurableImmutabilityGuaranteed: false;
  readonly isConcurrentApprovalSafe: false;
  readonly isLiveAuthorizationEnforced: false;
  readonly isFinancialLedgerOrGl: false;
  readonly isPersistedCommitment: false;
  readonly isAccountsPayableEntry: false;
  readonly isSupplierObligation: false;
  readonly isExecutablePurchaseAuthorization: false;
  readonly isSupplierDispatchExecuted: false;
  readonly isInventoryAuthority: false;
  readonly isStockPosted: false;
  readonly isValuationOrTaxAuthority: false;
  readonly isSupplierMasterAuthority: false;
  readonly isApprovalExecuted: false;
  readonly isAuditSinkPersisted: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly;
}

export const PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS: PurchaseOrderGovernanceNonClaims =
  Object.freeze({
    isPersisted: false,
    isDatabaseUnique: false,
    isDurableImmutabilityGuaranteed: false,
    isConcurrentApprovalSafe: false,
    isLiveAuthorizationEnforced: false,
    isFinancialLedgerOrGl: false,
    isPersistedCommitment: false,
    isAccountsPayableEntry: false,
    isSupplierObligation: false,
    isExecutablePurchaseAuthorization: false,
    isSupplierDispatchExecuted: false,
    isInventoryAuthority: false,
    isStockPosted: false,
    isValuationOrTaxAuthority: false,
    isSupplierMasterAuthority: false,
    isApprovalExecuted: false,
    isAuditSinkPersisted: false,
    rolePermissionMatrixVerified: false,
    isProductionReady: false,
    aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  });

export const PO_INHERITED_OWNER_DECISIONS: readonly UnresolvedOwnerDecision[] =
  PROCUREMENT_INHERITED_OWNER_DECISIONS;

export const PO_OPEN_BLOCKERS = Object.freeze([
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
  'NO_DURABLE_REVISION_IMMUTABILITY',
  'NO_LIVE_APPROVAL_OR_DISPATCH_EXECUTION',
] as const);

// ---------------------------------------------------------------------------
// Branded P4.6 Identifiers (No Duplicate Canonical IDs)
// ---------------------------------------------------------------------------

declare const commitmentIntentIdBrand: unique symbol;
declare const delegationRefIdBrand: unique symbol;

export type CommitmentIntentId = string & { readonly [commitmentIntentIdBrand]: true };
export type DelegationRefId = string & { readonly [delegationRefIdBrand]: true };

export const asCommitmentIntentId = (v: string): CommitmentIntentId => v as CommitmentIntentId;
export const asDelegationRefId = (v: string): DelegationRefId => v as DelegationRefId;

// ---------------------------------------------------------------------------
// Error Codes, Severity & Result Envelope
// ---------------------------------------------------------------------------

export enum PurchaseOrderGovernanceErrorCode {
  MalformedInput = 'PO_GOV_MALFORMED_INPUT',
  PrototypePollutionKey = 'PO_GOV_PROTOTYPE_POLLUTION_KEY',
  CollectionLimitExceeded = 'PO_GOV_COLLECTION_LIMIT_EXCEEDED',
  TenantMismatch = 'PO_GOV_TENANT_MISMATCH',
  TenantContextUnverified = 'PO_GOV_TENANT_CONTEXT_UNVERIFIED',
  WarehouseMismatch = 'PO_GOV_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'PO_GOV_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'PO_GOV_WAREHOUSE_ACCESS_DENIED',
  DuplicatePurchaseOrder = 'PO_GOV_DUPLICATE_PURCHASE_ORDER',
  DuplicateLineId = 'PO_GOV_DUPLICATE_LINE_ID',
  DuplicateProductLine = 'PO_GOV_DUPLICATE_PRODUCT_LINE',
  DuplicateRevisionId = 'PO_GOV_DUPLICATE_REVISION_ID',
  DuplicateRevisionNumber = 'PO_GOV_DUPLICATE_REVISION_NUMBER',
  ReplayDetected = 'PO_GOV_REPLAY_DETECTED',
  InvalidRevisionSequence = 'PO_GOV_INVALID_REVISION_SEQUENCE',
  BrokenRevisionChain = 'PO_GOV_BROKEN_REVISION_CHAIN',
  HistoricalRevisionMutation = 'PO_GOV_HISTORICAL_REVISION_MUTATION',
  InvalidSupersessionEvidence = 'PO_GOV_INVALID_SUPERSESSION_EVIDENCE',
  InvalidCancellationEvidence = 'PO_GOV_INVALID_CANCELLATION_EVIDENCE',
  IllegalLifecycleTransition = 'PO_GOV_ILLEGAL_LIFECYCLE_TRANSITION',
  SupplierMismatch = 'PO_GOV_SUPPLIER_MISMATCH',
  SupplierIneligible = 'PO_GOV_SUPPLIER_INELIGIBLE',
  ProductMismatch = 'PO_GOV_PRODUCT_MISMATCH',
  UnitMismatch = 'PO_GOV_UNIT_MISMATCH',
  InvalidQuantity = 'PO_GOV_INVALID_QUANTITY',
  QuantityOverflow = 'PO_GOV_QUANTITY_OVERFLOW',
  RequisitionNotApproved = 'PO_GOV_REQUISITION_NOT_APPROVED',
  RequisitionLineMissing = 'PO_GOV_REQUISITION_LINE_MISSING',
  OrderedExceedsRequisition = 'PO_GOV_ORDERED_EXCEEDS_REQUISITION',
  OfferInvalidOrExpired = 'PO_GOV_OFFER_INVALID_OR_EXPIRED',
  OfferPriceListMismatch = 'PO_GOV_OFFER_PRICE_LIST_MISMATCH',
  OfferRateMismatch = 'PO_GOV_OFFER_RATE_MISMATCH',
  MoqNotMet = 'PO_GOV_MOQ_NOT_MET',
  PackMultipleViolation = 'PO_GOV_PACK_MULTIPLE_VIOLATION',
  InvalidDeliveryWindow = 'PO_GOV_INVALID_DELIVERY_WINDOW',
  InvalidMoneyOrCurrency = 'PO_GOV_INVALID_MONEY_OR_CURRENCY',
  CommercialTermsInvalid = 'PO_GOV_COMMERCIAL_TERMS_INVALID',
  UnresolvedOwnerDecision = 'PO_GOV_UNRESOLVED_OWNER_DECISION',
  UnresolvedApprovalPolicy = 'PO_GOV_UNRESOLVED_APPROVAL_POLICY',
  ApprovalMissingForStage = 'PO_GOV_APPROVAL_MISSING_FOR_STAGE',
  ApprovalSubjectMismatch = 'PO_GOV_APPROVAL_SUBJECT_MISMATCH',
  ApprovalPayloadHashMismatch = 'PO_GOV_APPROVAL_PAYLOAD_HASH_MISMATCH',
  ApprovalExpired = 'PO_GOV_APPROVAL_EXPIRED',
  ApprovalRejected = 'PO_GOV_APPROVAL_REJECTED',
  ApprovalConflict = 'PO_GOV_APPROVAL_CONFLICT',
  ApprovalSpoofingSuspected = 'PO_GOV_APPROVAL_SPOOFING_SUSPECTED',
  AiApprovalForbidden = 'PO_GOV_AI_APPROVAL_FORBIDDEN',
  PermissionDenied = 'PO_GOV_PERMISSION_DENIED',
  SegregationOfDutiesViolation = 'PO_GOV_SOD_VIOLATION',
  DelegationInvalid = 'PO_GOV_DELEGATION_INVALID',
  MaterialChangeReapprovalRequired = 'PO_GOV_MATERIAL_CHANGE_REAPPROVAL_REQUIRED',
  CommitmentIntentInvalid = 'PO_GOV_COMMITMENT_INTENT_INVALID',
}

export enum PurchaseOrderGovernanceSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface PurchaseOrderGovernanceFinding {
  readonly code: PurchaseOrderGovernanceErrorCode;
  readonly severity: PurchaseOrderGovernanceSeverity;
  readonly field: string;
  readonly message: string;
  readonly policyRef?: ProcurementOwnerDecisionId | null;
}

export interface PurchaseOrderValidationResult<TValue = true> {
  readonly valid: boolean;
  readonly status: 'VALID' | 'INVALID' | 'UNRESOLVED_POLICY_REQUIRED';
  readonly value: TValue | null;
  readonly findings: readonly PurchaseOrderGovernanceFinding[];
  readonly contractVersion: typeof PURCHASE_ORDER_CONTRACT_VERSION;
  readonly nonClaims: PurchaseOrderGovernanceNonClaims;
}

// ---------------------------------------------------------------------------
// 1. Purchase Order Proposal Contracts (Composes Canonical P4.2–P4.5 Types)
// ---------------------------------------------------------------------------

export interface PurchaseOrderDeliveryWindow {
  readonly destinationWarehouseId: WarehouseId;
  readonly deliveryAddressRef: string;
  readonly expectedDispatchWindow: EffectiveDateWindow;
  readonly expectedDeliveryWindow: EffectiveDateWindow;
  readonly leadTimeRef: LeadTimeCommitmentRecord | null;
}

export interface PurchaseOrderLineProposalRecord {
  /** Canonical P4.2 PO line snapshot (no duplication of core money/qty fields). */
  readonly line: PurchaseOrderLine;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly requisitionId: RequisitionId | null;
  readonly requisitionLineId: RequisitionLineId | null;
  readonly planningRecommendationId: PlanningRecommendationId | null;
  readonly requestedFromRequisitionQty: ScaledQuantity | null;
  readonly excessOverRequisitionOverrideRef: ApprovalId | null;
  readonly priceListId: PriceListId | null;
  readonly priceListRevisionId: PriceListRevisionId | null;
  readonly exactOfferRate: NeutralExactDecimalRate | null;
  readonly offerUnitPricePaisa: PaisaAmount | null;
  readonly schemeRuleRefs: readonly SchemeRuleId[];
  readonly deliveryWindow: PurchaseOrderDeliveryWindow;
  readonly moqOverrideApprovalRef: ApprovalId | null;
}

export interface PurchaseOrderActorContext {
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
}

export interface PurchaseOrderProposalRecord {
  /** Canonical P4.2 purchase order record. */
  readonly po: PurchaseOrderRecord;
  readonly linkedRequisitionIds: readonly RequisitionId[];
  readonly linkedRecommendationIds: readonly PlanningRecommendationId[];
  readonly supplierProfileRef: SupplierProcurementProfileRecord | null;
  readonly deliveryWindow: PurchaseOrderDeliveryWindow;
  readonly destinationRef: string;
  readonly commercialTerms: CommercialTermsEvidence;
  readonly candidateOffersByLineId: Readonly<Record<string, SupplierCommercialOfferRecord>>;
  readonly lineProposals: readonly PurchaseOrderLineProposalRecord[];
  readonly provenance: SuppliedEvidenceProvenance;
  readonly actorContext: PurchaseOrderActorContext;
  readonly isSupplierMasterAuthority: false;
  readonly isPersisted: false;
}

// ---------------------------------------------------------------------------
// 2. Immutable Revision Snapshot & Comparison Contracts
// ---------------------------------------------------------------------------

export type RevisionMaterialityClass =
  | 'MATERIAL'
  | 'NON_MATERIAL'
  | 'UNKNOWN_REQUIRES_REVIEW';

export type RevisionSnapshotStatus =
  | 'draft'
  | 'active'
  | 'superseded'
  | 'cancelled';

export interface RevisionSupersessionEvidence {
  readonly supersededByRevisionId: PurchaseOrderRevisionId;
  readonly supersededByRevisionNumber: number;
  readonly supersededAt: string;
  readonly reason: string;
  readonly recordedBy: ActorId;
}

export interface RevisionCancellationEvidence {
  readonly cancelledAt: string;
  readonly cancelledBy: ActorId;
  readonly reason: string;
  readonly zeroAcceptedGrnProofRef: string | null;
  readonly approvalRef: ApprovalId | null;
}

export interface PurchaseOrderRevisionProposalRecord {
  /** Canonical immutable P4.2 PO revision snapshot. */
  readonly revision: PurchaseOrderRevisionRecord;
  /** Explicit alias/check matching `revision.supersededRevisionId`. */
  readonly previousRevisionId: PurchaseOrderRevisionId | null;
  readonly previousRevisionNumber: number | null;
  readonly revisionStatus: RevisionSnapshotStatus;
  readonly sourceEvidenceRefs: readonly string[];
  readonly lineProposals: readonly PurchaseOrderLineProposalRecord[];
  readonly supersessionEvidence: RevisionSupersessionEvidence | null;
  readonly cancellationEvidence: RevisionCancellationEvidence | null;
  readonly provenance: SuppliedEvidenceProvenance;
  readonly isDurableImmutabilityGuaranteed: false;
}

export type RevisionChangeCategory =
  | 'header_scope'
  | 'supplier_identity'
  | 'currency'
  | 'line_added'
  | 'line_removed'
  | 'line_product_or_unit'
  | 'line_quantity'
  | 'line_price_or_rate'
  | 'line_free_goods'
  | 'line_tax'
  | 'commercial_terms'
  | 'metadata_only';

export interface RevisionChangeFieldRecord {
  readonly fieldPath: string;
  readonly category: RevisionChangeCategory;
  readonly materiality: RevisionMaterialityClass;
  readonly previousValueSummary: string;
  readonly nextValueSummary: string;
  readonly reason: string;
}

export interface RevisionComparisonResult {
  readonly purchaseOrderId: PurchaseOrderId;
  readonly fromRevisionId: PurchaseOrderRevisionId;
  readonly toRevisionId: PurchaseOrderRevisionId;
  readonly fromRevisionNumber: number;
  readonly toRevisionNumber: number;
  readonly overallMateriality: RevisionMaterialityClass;
  readonly requiresReapproval: boolean;
  readonly changes: readonly RevisionChangeFieldRecord[];
  readonly findings: readonly PurchaseOrderGovernanceFinding[];
}

// ---------------------------------------------------------------------------
// 3. Approval Governance & Explicit Policy Contracts
// ---------------------------------------------------------------------------

export interface ApprovalDelegationEvidence {
  readonly delegationRefId: DelegationRefId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId | null;
  readonly delegatorActorId: ActorId;
  readonly delegateActorId: ActorId;
  readonly requiredPermission: PermissionCode;
  readonly currency: SupportedCostCurrency | string;
  readonly maxAmountPaisa: PaisaAmount | null;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly revokedAt: string | null;
  readonly policyAllowsDelegation: boolean;
  readonly signOffEvidenceRef: string | null;
}

export interface ApprovalStagePolicyRule {
  readonly stageId: string;
  readonly stageOrder: number;
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  /** Explicit caller-supplied inclusive lower bound (null = no min threshold). */
  readonly minAmountPaisa: PaisaAmount | null;
  /** Explicit caller-supplied inclusive upper bound (null = unbounded). */
  readonly maxAmountPaisa: PaisaAmount | null;
  readonly currency: SupportedCostCurrency | string;
  readonly allowDelegation: boolean;
  readonly requiredOnMaterialRevision: boolean;
}

/**
 * Approval thresholds, role permissions, delegation support, and material
 * reapproval rules MUST be explicitly supplied by caller policy.
 * ZERO defaults are invented here.
 */
export interface ApprovalGovernancePolicyInput {
  readonly resolutionState:
    | 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED'
    | 'EXPLICIT_CALLER_SUPPLIED';
  readonly policyId: string;
  readonly signOffEvidenceRef: string | null;
  readonly currency: SupportedCostCurrency | string;
  readonly stages: readonly ApprovalStagePolicyRule[];
  readonly requireFullReapprovalOnMaterialChange: boolean | null;
  readonly allowSelfApproval: false;
  readonly maxRevisionChainLength: number | null;
}

export interface StageApprovalEvidenceRecord {
  readonly stageId: string;
  readonly approval: ApprovalEvidenceRecord;
  readonly decisionKind: 'approve' | 'reject' | 'withdraw' | 'expire' | 'supersede';
  readonly delegationRef: ApprovalDelegationEvidence | null;
  readonly isMaterialReapproval: boolean;
  readonly claimedRoleLabelOnly: string | null;
}

export type ApprovalGovernanceOutcome =
  | 'APPROVED_PROPOSAL'
  | 'PENDING_STAGES'
  | 'REJECTED'
  | 'EXPIRED'
  | 'REAPPROVAL_REQUIRED'
  | 'UNRESOLVED_POLICY_REQUIRED'
  | 'DENIED_INVALID_EVIDENCE';

export interface ApprovalGovernanceEvaluationResult {
  readonly outcome: ApprovalGovernanceOutcome;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly revisionId: PurchaseOrderRevisionId;
  readonly revisionNumber: number;
  readonly totalPoAmountPaisa: PaisaAmount;
  readonly currency: SupportedCostCurrency | string;
  readonly requiredStageIds: readonly string[];
  readonly satisfiedStageIds: readonly string[];
  readonly missingStageIds: readonly string[];
  readonly conflictingStageIds: readonly string[];
  readonly reapprovalRequired: boolean;
  readonly rolePermissionMatrixVerified: false;
  readonly isLiveApprovalExecution: false;
  readonly findings: readonly PurchaseOrderGovernanceFinding[];
  readonly contractVersion: typeof PURCHASE_ORDER_CONTRACT_VERSION;
  readonly nonClaims: PurchaseOrderGovernanceNonClaims;
}

// ---------------------------------------------------------------------------
// 4. Non-Persistent Commitment-Intent Boundary Contract
// ---------------------------------------------------------------------------

export type PurchaseOrderCommitmentIntentState =
  | 'draft_proposal'
  | 'submitted_for_approval'
  | 'approved_proposal'
  | 'commitment_ready_proposal'
  | 'cancelled_proposal'
  | 'rejected_proposal';

/**
 * Non-persistent PO commitment-intent model ONLY.
 * Explicitly NOT a financial ledger, GL entry, persisted commitment,
 * supplier obligation, accounts payable entry, or executable authorization.
 */
export interface PurchaseOrderCommitmentIntentRecord {
  readonly commitmentIntentId: CommitmentIntentId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly supplierId: SupplierId;
  readonly purchaseOrderId: PurchaseOrderId;
  readonly revisionId: PurchaseOrderRevisionId;
  readonly revisionNumber: number;
  readonly poStatus: PurchaseOrderLifecycleStatus;
  readonly intentState: PurchaseOrderCommitmentIntentState;
  readonly totalOrderedPaidQty: ScaledQuantity;
  readonly totalFreeGoodsQty: ScaledQuantity;
  readonly totalLineNetPaisa: PaisaAmount;
  readonly currency: SupportedCostCurrency | string;
  readonly sourceApprovalIds: readonly ApprovalId[];
  readonly isFinancialLedgerOrGl: false;
  readonly isPersistedCommitment: false;
  readonly isSupplierObligation: false;
  readonly isAccountsPayableEntry: false;
  readonly isExecutablePurchaseAuthorization: false;
  readonly requiresFuturePersistenceBoundary: true;
  readonly recordedAt: string;
  readonly contractVersion: typeof PURCHASE_ORDER_CONTRACT_VERSION;
  readonly nonClaims: PurchaseOrderGovernanceNonClaims;
}

export type {
  ApprovalEvidenceRecord,
  ApprovalLifecycleStatus,
  PurchaseOrderLineId,
  PurchaseOrderRecord,
  PurchaseOrderRevisionRecord,
  UnresolvedPolicyInput,
};
